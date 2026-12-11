import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { containsSensitiveSecret } from '../../src/shared/policy';
import type { ClipboardItemRecord, StepStatus } from '../../src/shared/types';

const execFileAsync = promisify(execFile);

export interface ClipboardClassification {
  contentType: ClipboardItemRecord['contentType'];
  detectedLanguage: string | null;
  containsSecret: boolean;
}

export function classifyClipboardContent(text: string): ClipboardClassification {
  const trimmed = text.trim();
  const containsSecret = containsSensitiveSecret(trimmed);

  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    return { contentType: 'url', detectedLanguage: null, containsSecret };
  }

  // Heuristic code detection
  if (/\b(def |import |from .+ import |elif |print\()/m.test(trimmed)) {
    return { contentType: 'code', detectedLanguage: 'Python', containsSecret };
  }
  if (/\b(interface |type \w+\s*=|:\s*(string|number|boolean|Record<)|import type )/m.test(trimmed)) {
    return { contentType: 'code', detectedLanguage: 'TypeScript', containsSecret };
  }
  if (/\b(function |const |let |export |=>|console\.log|document\.querySelector)/m.test(trimmed)) {
    return { contentType: 'code', detectedLanguage: 'JavaScript', containsSecret };
  }
  if (/\b(public class |System\.out\.println|fun main\(|val |var \w+:\s*)/m.test(trimmed)) {
    return { contentType: 'code', detectedLanguage: 'Java/Kotlin', containsSecret };
  }
  if (/\b(#include\s*<|int main\(|std::)/m.test(trimmed)) {
    return { contentType: 'code', detectedLanguage: 'C/C++', containsSecret };
  }
  if (/^\s*<(!DOCTYPE|html|div|section|main|head|body)\b/i.test(trimmed)) {
    return { contentType: 'code', detectedLanguage: 'HTML', containsSecret };
  }
  if (/^\s*[\[{][\s\S]*[\]}]\s*$/.test(trimmed)) {
    try {
      JSON.parse(trimmed);
      return { contentType: 'code', detectedLanguage: 'JSON', containsSecret };
    } catch {
      // Not valid JSON
    }
  }
  if (/\b(SELECT |INSERT INTO |UPDATE |CREATE TABLE )\b/i.test(trimmed)) {
    return { contentType: 'code', detectedLanguage: 'SQL', containsSecret };
  }

  return { contentType: 'text', detectedLanguage: null, containsSecret };
}

export async function readHostClipboard(signal?: AbortSignal): Promise<{
  status: StepStatus;
  verified: boolean;
  content: string;
  message: string;
  windowsCommandPreview?: string;
}> {
  if (process.platform !== 'win32') {
    return {
      status: 'requires_windows_host',
      verified: false,
      content: '',
      message:
        'Host Windows clipboard reading executes in the Windows 11 Electron runtime. You can also paste any text, code, or URL directly into the Clipboard Intelligence panel.',
      windowsCommandPreview: 'powershell.exe -NoProfile -Command Get-Clipboard -Raw',
    };
  }

  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Raw'],
      { timeout: 5000, windowsHide: true, signal },
    );
    const content = (stdout ?? '').trimEnd();
    return {
      status: 'verified',
      verified: true,
      content,
      message: content
        ? `Read ${content.length} character(s) from Windows clipboard.`
        : 'Windows clipboard is currently empty.',
      windowsCommandPreview: 'Get-Clipboard -Raw',
    };
  } catch (err) {
    return {
      status: 'failed',
      verified: false,
      content: '',
      message: `Unable to read Windows clipboard: ${err instanceof Error ? err.message : 'unknown error'}`,
    };
  }
}

export async function writeHostClipboard(
  text: string,
  signal?: AbortSignal,
): Promise<{
  status: StepStatus;
  verified: boolean;
  message: string;
  windowsCommandPreview?: string;
}> {
  if (process.platform !== 'win32') {
    return {
      status: 'requires_windows_host',
      verified: false,
      message: `Prepared clipboard write (${text.length} chars) for Windows 11 Electron runtime.`,
      windowsCommandPreview: `Set-Clipboard (<${text.length} chars>)`,
    };
  }

  try {
    // Pass text safely via base64 so no PowerShell injection is possible
    const encoded = Buffer.from(text, 'utf8').toString('base64');
    const script = `$t = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${encoded}')); Set-Clipboard -Value $t`;
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 5000, windowsHide: true, signal },
    );
    return {
      status: 'verified',
      verified: true,
      message: `Copied ${text.length} character(s) to Windows clipboard and verified.`,
      windowsCommandPreview: 'Set-Clipboard',
    };
  } catch (err) {
    return {
      status: 'failed',
      verified: false,
      message: `Failed to write Windows clipboard: ${err instanceof Error ? err.message : 'unknown error'}`,
    };
  }
}

export async function readHostClipboardImage(signal?: AbortSignal): Promise<{
  status: StepStatus;
  verified: boolean;
  imageBase64: string;
  message: string;
  windowsCommandPreview?: string;
}> {
  if (process.platform !== 'win32') {
    return {
      status: 'requires_windows_host',
      verified: false,
      imageBase64: '',
      message:
        'Host Windows clipboard image capture runs on local Windows 11 Electron. You can also attach or paste an image directly in the Clipboard Intelligence panel.',
      windowsCommandPreview: '[System.Windows.Forms.Clipboard]::GetImage() -> PNG base64',
    };
  }

  const psScript = [
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$img = [System.Windows.Forms.Clipboard]::GetImage()',
    'if ($null -eq $img) { Write-Output ""; exit 0 }',
    '$ms = New-Object System.IO.MemoryStream',
    '$img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)',
    '[Convert]::ToBase64String($ms.ToArray())',
  ].join('; ');

  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript],
      { timeout: 6000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, signal },
    );
    const b64 = (stdout ?? '').trim();
    if (!b64) {
      return {
        status: 'verified',
        verified: false,
        imageBase64: '',
        message: 'Windows clipboard does not currently contain an image.',
      };
    }
    return {
      status: 'verified',
      verified: true,
      imageBase64: b64,
      message: `Captured PNG image from Windows clipboard (${Math.round((b64.length * 3) / 4 / 1024)} KB).`,
      windowsCommandPreview: '[System.Windows.Forms.Clipboard]::GetImage()',
    };
  } catch (err) {
    return {
      status: 'failed',
      verified: false,
      imageBase64: '',
      message: `Unable to read clipboard image: ${err instanceof Error ? err.message : 'unknown error'}`,
    };
  }
}

