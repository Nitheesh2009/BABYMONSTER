import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { resolveSafeWorkspacePath } from '../shared/policy';
import type { WorkspaceFileEntry } from '../shared/types';

export interface FileOperationResult {
  success: boolean;
  verified: boolean;
  message: string;
  data?: unknown;
}

export class WorkspaceFileService {
  public readonly workspaceRoot: string;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    fs.mkdirSync(this.workspaceRoot, { recursive: true });
  }

  private assertContainedRealPath(targetPath: string): void {
    const realBase = fs.realpathSync(this.workspaceRoot);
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

  public createFolder(folderPath: string): FileOperationResult {
    const resolved = resolveSafeWorkspacePath(this.workspaceRoot, folderPath);
    this.assertContainedRealPath(resolved);
    fs.mkdirSync(resolved, { recursive: true });
    const exists = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
    const rel = path.relative(this.workspaceRoot, resolved) || '.';
    return {
      success: exists,
      verified: exists,
      message: exists
        ? `Created and verified folder "${rel}" inside workspace.`
        : `Failed to verify folder "${rel}".`,
      data: { relativePath: rel, absolutePath: resolved },
    };
  }

  public createFile(filePath: string, content: string, overwrite = false): FileOperationResult {
    const resolved = resolveSafeWorkspacePath(this.workspaceRoot, filePath);
    this.assertContainedRealPath(resolved);

    if (fs.existsSync(resolved) && !overwrite) {
      return {
        success: false,
        verified: false,
        message: `File "${filePath}" already exists. Explicit overwrite confirmation is required.`,
      };
    }

    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, content, 'utf8');

    const stat = fs.statSync(resolved);
    const verifiedContent = fs.readFileSync(resolved, 'utf8');
    const verified = verifiedContent === content;
    const rel = path.relative(this.workspaceRoot, resolved);

    return {
      success: verified,
      verified,
      message: verified
        ? `Created and verified file "${rel}" (${stat.size} bytes).`
        : `File "${rel}" write could not be verified.`,
      data: { relativePath: rel, sizeBytes: stat.size },
    };
  }

  public readFile(filePath: string): FileOperationResult {
    const resolved = resolveSafeWorkspacePath(this.workspaceRoot, filePath);
    this.assertContainedRealPath(resolved);

    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      return {
        success: false,
        verified: false,
        message: `File "${filePath}" does not exist in workspace.`,
      };
    }

    const content = fs.readFileSync(resolved, 'utf8');
    const rel = path.relative(this.workspaceRoot, resolved);
    return {
      success: true,
      verified: true,
      message: `Read "${rel}" (${content.length} characters).`,
      data: { relativePath: rel, content },
    };
  }

  public extractDocumentText(filePath: string): FileOperationResult {
    const resolved = resolveSafeWorkspacePath(this.workspaceRoot, filePath);
    this.assertContainedRealPath(resolved);

    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      return {
        success: false,
        verified: false,
        message: `Document "${filePath}" does not exist in workspace.`,
      };
    }

    const stat = fs.statSync(resolved);
    if (stat.size > 10 * 1024 * 1024) {
      return {
        success: false,
        verified: false,
        message: `Document "${filePath}" exceeds the 10 MB safe inspection limit.`,
      };
    }

    const ext = path.extname(resolved).toLowerCase();
    const rel = path.relative(this.workspaceRoot, resolved);

    if (ext === '.pdf') {
      const buf = fs.readFileSync(resolved);
      const chunks: string[] = [];

      const extractPdfStrings = (source: string) => {
        const matches = source.match(/\((?:\\.|[^\\()]){2,300}\)\s*(?:Tj|TJ)?/g) ?? [];
        for (const m of matches) {
          const inner = m
            .replace(/\)\s*(?:Tj|TJ)?$/, '')
            .slice(1)
            .replace(/\\n/g, '\n')
            .replace(/\\r/g, ' ')
            .replace(/\\t/g, ' ')
            .replace(/\\\(/g, '(')
            .replace(/\\\)/g, ')')
            .replace(/\\\\/g, '\\')
            .trim();
          if (inner.length >= 2 && /[a-zA-Z0-9]/.test(inner)) {
            chunks.push(inner);
          }
        }
      };

      const latin1 = buf.toString('latin1');
      extractPdfStrings(latin1);

      // Also attempt bounded FlateDecode stream inflation for compressed PDF text streams
      const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
      let match: RegExpExecArray | null;
      let streamCount = 0;
      while ((match = streamRegex.exec(latin1)) !== null && streamCount < 40) {
        streamCount += 1;
        const rawStream = Buffer.from(match[1], 'latin1');
        if (rawStream.length > 2 * 1024 * 1024) continue;
        try {
          const inflated = zlib.inflateSync(rawStream);
          extractPdfStrings(inflated.toString('latin1'));
        } catch {
          // Non-Flate or image stream — skip safely
        }
      }

      const extracted = chunks.join(' ').replace(/\s+/g, ' ').trim().slice(0, 24000);
      if (!extracted) {
        return {
          success: false,
          verified: false,
          message: `PDF "${rel}" contains no extractable text layer (it may be a scanned image PDF).`,
        };
      }
      return {
        success: true,
        verified: true,
        message: `Extracted ${extracted.length} characters from PDF "${rel}".`,
        data: { relativePath: rel, format: 'pdf', content: extracted },
      };
    }

    const content = fs.readFileSync(resolved, 'utf8').slice(0, 24000);
    return {
      success: true,
      verified: true,
      message: `Extracted ${content.length} characters from "${rel}".`,
      data: { relativePath: rel, format: ext.replace('.', '') || 'text', content },
    };
  }

  public listFolder(folderPath = '.'): FileOperationResult {
    const resolved = resolveSafeWorkspacePath(this.workspaceRoot, folderPath);
    this.assertContainedRealPath(resolved);

    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return {
        success: false,
        verified: false,
        message: `Folder "${folderPath}" does not exist in workspace.`,
      };
    }

    const entries = fs.readdirSync(resolved, { withFileTypes: true }).map((entry) => {
      const full = path.join(resolved, entry.name);
      const stat = fs.statSync(full);
      return {
        relativePath: path.relative(this.workspaceRoot, full),
        name: entry.name,
        type: entry.isDirectory() ? 'directory' : 'file',
        sizeBytes: entry.isDirectory() ? 0 : stat.size,
        updatedAt: stat.mtime.toISOString(),
      } satisfies WorkspaceFileEntry;
    });

    const rel = path.relative(this.workspaceRoot, resolved) || '.';
    return {
      success: true,
      verified: true,
      message: `Listed ${entries.length} item(s) in "${rel}".`,
      data: entries,
    };
  }

  public searchFiles(query: string, folderPath = '.'): FileOperationResult {
    const resolved = resolveSafeWorkspacePath(this.workspaceRoot, folderPath);
    this.assertContainedRealPath(resolved);
    const needle = query.toLowerCase();
    const matches: WorkspaceFileEntry[] = [];

    const walk = (dir: string, depth: number) => {
      if (depth > 5 || matches.length >= 50) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.babymonster_backups' || entry.name === 'node_modules' || entry.name === '.git') {
          continue;
        }
        const full = path.join(dir, entry.name);
        const stat = fs.statSync(full);
        const rel = path.relative(this.workspaceRoot, full);
        if (entry.name.toLowerCase().includes(needle) || rel.toLowerCase().includes(needle)) {
          matches.push({
            relativePath: rel,
            name: entry.name,
            type: entry.isDirectory() ? 'directory' : 'file',
            sizeBytes: entry.isDirectory() ? 0 : stat.size,
            updatedAt: stat.mtime.toISOString(),
          });
        }
        if (entry.isDirectory()) {
          walk(full, depth + 1);
        }
      }
    };

    if (fs.existsSync(resolved)) {
      walk(resolved, 0);
    }

    return {
      success: true,
      verified: true,
      message: `Found ${matches.length} workspace match(es) for "${query}".`,
      data: matches,
    };
  }

  public renameFile(sourcePath: string, targetPath: string, overwrite = false): FileOperationResult {
    const src = resolveSafeWorkspacePath(this.workspaceRoot, sourcePath);
    const dst = resolveSafeWorkspacePath(this.workspaceRoot, targetPath);
    this.assertContainedRealPath(src);
    this.assertContainedRealPath(dst);

    if (!fs.existsSync(src)) {
      return { success: false, verified: false, message: `Source "${sourcePath}" was not found.` };
    }
    if (fs.existsSync(dst) && !overwrite) {
      return {
        success: false,
        verified: false,
        message: `Destination "${targetPath}" already exists. Explicit confirmation required.`,
      };
    }

    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(src, dst);
    const verified = fs.existsSync(dst) && !fs.existsSync(src);
    return {
      success: verified,
      verified,
      message: verified
        ? `Renamed "${sourcePath}" to "${targetPath}" and verified on disk.`
        : `Rename verification failed for "${targetPath}".`,
    };
  }

  public deleteFile(filePath: string): FileOperationResult {
    const resolved = resolveSafeWorkspacePath(this.workspaceRoot, filePath);
    this.assertContainedRealPath(resolved);

    if (!fs.existsSync(resolved)) {
      return { success: false, verified: false, message: `Path "${filePath}" does not exist.` };
    }

    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
      fs.rmSync(resolved, { recursive: true, force: false });
    } else {
      fs.unlinkSync(resolved);
    }

    const verified = !fs.existsSync(resolved);
    return {
      success: verified,
      verified,
      message: verified
        ? `Deleted "${filePath}" after explicit confirmation and verified removal.`
        : `Failed to verify deletion of "${filePath}".`,
    };
  }

  public listAllWorkspaceEntries(maxEntries = 100): WorkspaceFileEntry[] {
    const results: WorkspaceFileEntry[] = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 4 || results.length >= maxEntries) return;
      const items = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of items) {
        if (entry.name === '.babymonster_backups' || entry.name === 'node_modules' || entry.name === '.git') {
          continue;
        }
        if (results.length >= maxEntries) break;
        const full = path.join(dir, entry.name);
        const stat = fs.statSync(full);
        results.push({
          relativePath: path.relative(this.workspaceRoot, full),
          name: entry.name,
          type: entry.isDirectory() ? 'directory' : 'file',
          sizeBytes: entry.isDirectory() ? 0 : stat.size,
          updatedAt: stat.mtime.toISOString(),
        });
        if (entry.isDirectory()) {
          walk(full, depth + 1);
        }
      }
    };
    walk(this.workspaceRoot, 0);
    return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
}
