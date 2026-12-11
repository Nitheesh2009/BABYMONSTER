import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolveSafeWorkspacePath } from '../shared/policy';
import type { DiscoveredProject, FileBackupRecord } from '../shared/types';
import { WorkspaceFileService } from './fileService';

const execFileAsync = promisify(execFile);

const BACKUP_DIR_NAME = '.babymonster_backups';
const BACKUP_INDEX_FILE = 'index.json';

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  '.py': 'Python',
  '.c': 'C',
  '.h': 'C/C++',
  '.cpp': 'C++',
  '.cc': 'C++',
  '.hpp': 'C++',
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.kts': 'Kotlin',
  '.js': 'JavaScript',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.jsx': 'React (JSX)',
  '.ts': 'TypeScript',
  '.tsx': 'React (TSX)',
  '.html': 'HTML',
  '.css': 'CSS',
  '.scss': 'CSS',
};

const IGNORED_DIRS = new Set([
  BACKUP_DIR_NAME,
  'node_modules',
  '.git',
  'dist',
  'build',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
]);

export interface ProjectInspectionResult {
  project: DiscoveredProject;
  files: string[];
  configFiles: string[];
  summary: string;
}

export interface BackupModifyResult {
  success: boolean;
  verified: boolean;
  relativePath: string;
  backup: FileBackupRecord | null;
  message: string;
}

export interface ProjectTestRunResult {
  success: boolean;
  verified: boolean;
  runner: string;
  exitCode: number;
  durationMs: number;
  stdout: string;
  stderr: string;
  message: string;
}

export class CodingAgentService {
  private readonly fileService: WorkspaceFileService;

  constructor(fileService: WorkspaceFileService) {
    this.fileService = fileService;
  }

  private get backupRoot(): string {
    return path.join(this.fileService.workspaceRoot, BACKUP_DIR_NAME);
  }

  private get backupIndexPath(): string {
    return path.join(this.backupRoot, BACKUP_INDEX_FILE);
  }

  private assertContainedRealPath(targetPath: string): void {
    const realBase = fs.realpathSync(this.fileService.workspaceRoot);
    let probe = targetPath;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    const realProbe = fs.realpathSync(probe);
    if (realProbe !== realBase && !realProbe.startsWith(realBase + path.sep)) {
      throw new Error('Resolved symlink escapes approved workspace directory.');
    }
  }

  private loadBackupIndex(): FileBackupRecord[] {
    if (!fs.existsSync(this.backupIndexPath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.backupIndexPath, 'utf8')) as FileBackupRecord[];
      return Array.isArray(parsed)
        ? parsed.filter((entry) => {
            const abs = path.join(this.fileService.workspaceRoot, entry.backupPath);
            return fs.existsSync(abs);
          })
        : [];
    } catch {
      return [];
    }
  }

  private saveBackupIndex(records: FileBackupRecord[]): void {
    fs.mkdirSync(this.backupRoot, { recursive: true });
    fs.writeFileSync(this.backupIndexPath, JSON.stringify(records.slice(0, 60), null, 2), 'utf8');
  }

  private scanProjectDirectory(dirPath: string, projectName: string): {
    project: DiscoveredProject;
    files: string[];
    configFiles: string[];
  } | null {
    const languages = new Set<string>();
    const files: string[] = [];
    const configFiles: string[] = [];
    const entryFiles: string[] = [];
    let hasTests = false;
    let latestMtime = 0;

    const walk = (current: string, depth: number) => {
      if (depth > 4 || files.length >= 200) return;
      const entries = fs.readdirSync(current, { withFileTypes: true });
      for (const entry of entries) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        const full = path.join(current, entry.name);
        const stat = fs.statSync(full);
        if (stat.mtimeMs > latestMtime) latestMtime = stat.mtimeMs;

        if (entry.isDirectory()) {
          if (entry.name.toLowerCase() === 'tests' || entry.name.toLowerCase() === '__tests__') {
            hasTests = true;
          }
          walk(full, depth + 1);
          continue;
        }

        const relFromProject = path.relative(dirPath, full).replace(/\\/g, '/');
        files.push(relFromProject);
        const ext = path.extname(entry.name).toLowerCase();
        const lang = EXTENSION_LANGUAGE_MAP[ext];
        if (lang) languages.add(lang);

        const lower = entry.name.toLowerCase();
        if (
          lower === 'package.json' ||
          lower === 'pyproject.toml' ||
          lower === 'requirements.txt' ||
          lower === 'tsconfig.json' ||
          lower === 'pom.xml' ||
          lower === 'build.gradle' ||
          lower === 'build.gradle.kts' ||
          lower === 'cmakelists.txt' ||
          lower === 'makefile'
        ) {
          configFiles.push(relFromProject);
        }

        if (
          lower.startsWith('test_') ||
          lower.endsWith('_test.py') ||
          lower.includes('.test.') ||
          lower.includes('.spec.')
        ) {
          hasTests = true;
        }

        if (
          entryFiles.length < 5 &&
          (lower === 'main.py' ||
            lower === 'app.py' ||
            lower === 'index.ts' ||
            lower === 'index.js' ||
            lower === 'app.tsx' ||
            lower === 'main.cpp' ||
            lower === 'main.c' ||
            lower === 'main.java' ||
            lower === 'main.kt' ||
            lower === 'index.html' ||
            Boolean(lang))
        ) {
          entryFiles.push(relFromProject);
        }
      }
    };

    if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
      return null;
    }

    walk(dirPath, 0);
    if (languages.size === 0 && configFiles.length === 0) {
      return null;
    }

    // Check React in package.json if present
    const pkgPath = path.join(dirPath, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkgText = fs.readFileSync(pkgPath, 'utf8');
        if (pkgText.includes('"react"')) {
          languages.add('React');
        }
      } catch {
        // Ignore malformed package.json
      }
    }

    let detectedTestRunner: string | null = null;
    if (languages.has('Python') && hasTests) {
      detectedTestRunner = 'python3 -m unittest';
    } else if (
      (languages.has('JavaScript') || languages.has('TypeScript') || languages.has('React (TSX)')) &&
      hasTests
    ) {
      detectedTestRunner = 'node --test';
    } else if (configFiles.includes('tsconfig.json')) {
      detectedTestRunner = 'tsc --noEmit';
    }

    const relProject = path.relative(this.fileService.workspaceRoot, dirPath).replace(/\\/g, '/') || '.';
    return {
      project: {
        name: projectName,
        relativePath: relProject,
        languages: Array.from(languages),
        fileCount: files.length,
        hasTests,
        detectedTestRunner,
        entryFiles,
        updatedAt: latestMtime > 0 ? new Date(latestMtime).toISOString() : new Date().toISOString(),
      },
      files,
      configFiles,
    };
  }

  public discoverProjects(): DiscoveredProject[] {
    const root = this.fileService.workspaceRoot;
    if (!fs.existsSync(root)) return [];

    const discovered: DiscoveredProject[] = [];
    const entries = fs.readdirSync(root, { withFileTypes: true });
    let rootHasCodeFiles = false;

    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (entry.isDirectory()) {
        const scanned = this.scanProjectDirectory(path.join(root, entry.name), entry.name);
        if (scanned) {
          discovered.push(scanned.project);
        }
      } else {
        const ext = path.extname(entry.name).toLowerCase();
        if (EXTENSION_LANGUAGE_MAP[ext]) {
          rootHasCodeFiles = true;
        }
      }
    }

    if (rootHasCodeFiles && discovered.length === 0) {
      const rootScan = this.scanProjectDirectory(root, 'Workspace Root');
      if (rootScan) discovered.push(rootScan.project);
    }

    return discovered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public inspectProject(projectPath: string): ProjectInspectionResult {
    const resolved = resolveSafeWorkspacePath(this.fileService.workspaceRoot, projectPath || '.');
    this.assertContainedRealPath(resolved);
    const name = path.basename(resolved) || 'Workspace';
    const scanned = this.scanProjectDirectory(resolved, name);
    if (!scanned) {
      throw new Error(`No recognizable coding project found at "${projectPath}".`);
    }
    const { project, files, configFiles } = scanned;
    const summary = [
      `Inspected "${project.name}" (${project.relativePath}): ${project.fileCount} file(s).`,
      `Languages: ${project.languages.join(', ') || 'Unknown'}.`,
      `Entry files: ${project.entryFiles.slice(0, 5).join(', ') || 'none'}.`,
      `Configs: ${configFiles.join(', ') || 'none'}.`,
      `Tests detected: ${project.hasTests ? `yes (${project.detectedTestRunner ?? 'manual'})` : 'none'}.`,
    ].join(' ');
    return { project, files, configFiles, summary };
  }

  public modifyFileWithBackup(
    filePath: string,
    content: string,
    reason?: string,
  ): BackupModifyResult {
    const resolved = resolveSafeWorkspacePath(this.fileService.workspaceRoot, filePath);
    this.assertContainedRealPath(resolved);
    const rel = path.relative(this.fileService.workspaceRoot, resolved).replace(/\\/g, '/');

    let backupRecord: FileBackupRecord | null = null;
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      fs.mkdirSync(this.backupRoot, { recursive: true });
      const id = `bak-${crypto.randomUUID().slice(0, 8)}`;
      const safeName = rel.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-60);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupFileName = `${stamp}_${id}_${safeName}`;
      const backupAbs = path.join(this.backupRoot, backupFileName);
      const prevContent = fs.readFileSync(resolved);
      fs.writeFileSync(backupAbs, prevContent);

      backupRecord = {
        id,
        originalPath: rel,
        backupPath: `${BACKUP_DIR_NAME}/${backupFileName}`,
        createdAt: new Date().toISOString(),
        sizeBytes: prevContent.byteLength,
      };
      const index = this.loadBackupIndex();
      index.unshift(backupRecord);
      this.saveBackupIndex(index);
    }

    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, content, 'utf8');
    const readBack = fs.readFileSync(resolved, 'utf8');
    const verified = readBack === content;

    return {
      success: verified,
      verified,
      relativePath: rel,
      backup: backupRecord,
      message: verified
        ? backupRecord
          ? `Backed up "${rel}" (${backupRecord.id}) and verified updated file (${Buffer.byteLength(content, 'utf8')} bytes)${reason ? ` — ${reason}` : ''}.`
          : `Created and verified "${rel}" (${Buffer.byteLength(content, 'utf8')} bytes)${reason ? ` — ${reason}` : ''}.`
        : `Failed to verify write for "${rel}".`,
    };
  }

  public listBackups(): FileBackupRecord[] {
    return this.loadBackupIndex();
  }

  public restoreBackup(backupId: string): { success: boolean; verified: boolean; message: string; restoredPath?: string } {
    const index = this.loadBackupIndex();
    const record = index.find((b) => b.id === backupId);
    if (!record) {
      return { success: false, verified: false, message: `Backup "${backupId}" was not found.` };
    }

    const backupAbs = resolveSafeWorkspacePath(this.fileService.workspaceRoot, record.backupPath);
    const targetAbs = resolveSafeWorkspacePath(this.fileService.workspaceRoot, record.originalPath);
    this.assertContainedRealPath(backupAbs);
    this.assertContainedRealPath(targetAbs);

    if (!fs.existsSync(backupAbs)) {
      return { success: false, verified: false, message: `Backup file for "${backupId}" is missing on disk.` };
    }

    const content = fs.readFileSync(backupAbs);
    fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
    fs.writeFileSync(targetAbs, content);
    const verified = fs.readFileSync(targetAbs).equals(content);

    return {
      success: verified,
      verified,
      restoredPath: record.originalPath,
      message: verified
        ? `Restored "${record.originalPath}" from backup ${record.id} and verified bytes on disk.`
        : `Restore verification failed for "${record.originalPath}".`,
    };
  }

  public async runProjectTests(
    projectPath: string,
    requestedRunner: 'auto' | 'python_unittest' | 'pytest' | 'node_test' | 'npm_test' | 'tsc' = 'auto',
  ): Promise<ProjectTestRunResult> {
    const resolved = resolveSafeWorkspacePath(this.fileService.workspaceRoot, projectPath || '.');
    this.assertContainedRealPath(resolved);

    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return {
        success: false,
        verified: false,
        runner: 'none',
        exitCode: 1,
        durationMs: 0,
        stdout: '',
        stderr: '',
        message: `Project directory "${projectPath}" does not exist inside workspace.`,
      };
    }

    const scanned = this.scanProjectDirectory(resolved, path.basename(resolved));
    let cmd = '';
    let args: string[] = [];
    let runnerLabel = '';

    const pickRunner = (): boolean => {
      if (requestedRunner === 'python_unittest') {
        cmd = 'python3';
        args = ['-m', 'unittest', 'discover', '-v'];
        runnerLabel = 'python3 -m unittest discover -v';
        return true;
      }
      if (requestedRunner === 'pytest') {
        cmd = 'pytest';
        args = ['-q'];
        runnerLabel = 'pytest -q';
        return true;
      }
      if (requestedRunner === 'node_test') {
        const jsTests = (scanned?.files ?? []).filter(
          (f) => f.endsWith('.test.js') || f.endsWith('.test.mjs') || f.endsWith('.test.cjs'),
        );
        cmd = 'node';
        args = jsTests.length > 0 ? ['--test', ...jsTests.slice(0, 20)] : ['--test'];
        runnerLabel = 'node --test';
        return true;
      }
      if (requestedRunner === 'npm_test') {
        cmd = 'npm';
        args = ['test'];
        runnerLabel = 'npm test';
        return true;
      }
      if (requestedRunner === 'tsc') {
        cmd = 'npx';
        args = ['--no-install', 'tsc', '--noEmit'];
        runnerLabel = 'tsc --noEmit';
        return true;
      }

      // Auto-detect safe allowlisted runner
      if (scanned?.project.languages.includes('Python')) {
        cmd = 'python3';
        args = ['-m', 'unittest', 'discover', '-v'];
        runnerLabel = 'python3 -m unittest discover -v';
        return true;
      }
      const detectedJsTests = (scanned?.files ?? []).filter(
        (f) => f.endsWith('.test.js') || f.endsWith('.test.mjs') || f.endsWith('.test.cjs'),
      );
      if (detectedJsTests.length > 0) {
        cmd = 'node';
        args = ['--test', ...detectedJsTests.slice(0, 20)];
        runnerLabel = 'node --test';
        return true;
      }
      if (scanned?.configFiles.includes('tsconfig.json')) {
        cmd = 'npx';
        args = ['--no-install', 'tsc', '--noEmit'];
        runnerLabel = 'tsc --noEmit';
        return true;
      }
      if (scanned?.files.some((f) => f.endsWith('.py'))) {
        cmd = 'python3';
        args = ['-m', 'py_compile', ...scanned.files.filter((f) => f.endsWith('.py')).slice(0, 10)];
        runnerLabel = 'python3 -m py_compile';
        return true;
      }
      if (scanned?.files.some((f) => f.endsWith('.js') || f.endsWith('.mjs'))) {
        const targetJs = scanned.files.find((f) => f.endsWith('.js') || f.endsWith('.mjs'))!;
        cmd = 'node';
        args = ['--check', targetJs];
        runnerLabel = `node --check ${targetJs}`;
        return true;
      }
      return false;
    };

    if (!pickRunner()) {
      return {
        success: false,
        verified: false,
        runner: 'none',
        exitCode: 1,
        durationMs: 0,
        stdout: '',
        stderr: '',
        message: `No supported allowlisted test or syntax runner detected for "${projectPath}".`,
      };
    }

    const start = Date.now();
    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    try {
      const { stdout, stderr } = await execFileAsync(cmd, args, {
        cwd: resolved,
        env: childEnv,
        timeout: 20_000,
        maxBuffer: 512 * 1024,
        windowsHide: true,
      });
      const durationMs = Date.now() - start;
      const out = (stdout ?? '').trim().slice(0, 3000);
      const err = (stderr ?? '').trim().slice(0, 1500);
      return {
        success: true,
        verified: true,
        runner: runnerLabel,
        exitCode: 0,
        durationMs,
        stdout: out,
        stderr: err,
        message: `Verified via "${runnerLabel}" in ${durationMs}ms (exit 0).`,
      };
    } catch (error) {
      const durationMs = Date.now() - start;
      const errObj = error as { code?: number | string; stdout?: string; stderr?: string; message?: string };
      const stdout = String(errObj.stdout ?? '').trim().slice(0, 2000);
      const stderr = String(errObj.stderr ?? errObj.message ?? '').trim().slice(0, 2000);
      const exitCode = typeof errObj.code === 'number' ? errObj.code : 1;
      return {
        success: false,
        verified: false,
        runner: runnerLabel,
        exitCode,
        durationMs,
        stdout,
        stderr,
        message: `Test runner "${runnerLabel}" failed (exit ${exitCode}): ${(stderr || stdout || 'Check test output').slice(0, 240)}`,
      };
    }
  }
}
