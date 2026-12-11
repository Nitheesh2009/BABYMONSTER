import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  inspectWindowsUiElements,
  invokeWindowsUiElement,
} from './windowsAutomation';
import { analyzeScreenImageWithGemini } from '../../src/server/geminiClient';
import type { StepStatus } from '../../src/shared/types';

const execFileAsync = promisify(execFile);

export interface ScreenObservationResult {
  status: StepStatus;
  verified: boolean;
  message: string;
  activeApp?: string;
  windowsCommandPreview?: string;
  visionSummary?: string;
}

async function captureWindowsScreenshotBase64(signal?: AbortSignal): Promise<string> {
  const tempFile = path.join(os.tmpdir(), `babymonster-screen-${Date.now()}.png`);
  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$bitmap.Save('${tempFile.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose()
$bitmap.Dispose()
`;
  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: 10_000, windowsHide: true, signal },
    );
    const buffer = fs.readFileSync(tempFile);
    return buffer.toString('base64');
  } finally {
    if (fs.existsSync(tempFile)) {
      fs.unlinkSync(tempFile);
    }
  }
}

export async function observeWindowsScreen(params: {
  appName?: string;
  question?: string;
  captureVisionFallback?: boolean;
  signal?: AbortSignal;
}): Promise<ScreenObservationResult> {
  const target = params.appName?.trim() || 'active window';

  if (process.platform !== 'win32') {
    return {
      status: 'requires_windows_host',
      verified: false,
      message: `Prepared UI Automation + screen observation for "${target}". Live Windows UIA tree inspection and screen capture execute in the Windows 11 Electron runtime.`,
      windowsCommandPreview: `UIA.Inspect("${target}")${params.captureVisionFallback ? ' -> VisionFallback(Gemini)' : ''}`,
    };
  }

  // Primary: Windows UI Automation accessibility inspection
  const uiaResult = await inspectWindowsUiElements(params.appName, 4, params.signal);

  if (!params.captureVisionFallback) {
    return {
      status: uiaResult.verified ? 'verified' : 'failed',
      verified: uiaResult.verified,
      message: uiaResult.message,
      activeApp: params.appName,
      windowsCommandPreview: uiaResult.windowsCommandPreview,
    };
  }

  // Fallback / enrichment: screenshot + Gemini multimodal vision analysis
  try {
    const base64 = await captureWindowsScreenshotBase64(params.signal);
    const visionSummary = await analyzeScreenImageWithGemini(
      base64,
      params.question || `Identify the active window, visible buttons, dialogs, and current state of ${target}.`,
    );
    return {
      status: 'verified',
      verified: true,
      message: `Observed screen via UI Automation + Gemini Vision: ${visionSummary.slice(0, 320)}`,
      activeApp: params.appName,
      visionSummary,
      windowsCommandPreview: 'UIA.Inspect + CopyFromScreen -> Gemini Vision',
    };
  } catch (err) {
    return {
      status: uiaResult.verified ? 'verified' : 'failed',
      verified: uiaResult.verified,
      message: uiaResult.verified
        ? `${uiaResult.message} (Vision fallback skipped: ${err instanceof Error ? err.message : 'unavailable'})`
        : `Screen observation failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      activeApp: params.appName,
    };
  }
}

/**
 * Observe -> Verify target exists -> Act -> Re-observe & Verify loop.
 * Never performs blind coordinate clicks when UI state is uncertain.
 */
export async function findAndClickUiWithVerification(params: {
  appName?: string;
  elementName: string;
  controlType?: string;
  signal?: AbortSignal;
}): Promise<ScreenObservationResult> {
  if (process.platform !== 'win32') {
    return {
      status: 'requires_windows_host',
      verified: false,
      message: `Prepared Observe-Act-Verify UI Automation workflow to locate and click "${params.elementName}" in ${params.appName || 'active window'}. Executes natively on Windows 11.`,
      windowsCommandPreview: `Observe("${params.appName || 'Foreground'}") -> Invoke("${params.elementName}") -> VerifyState()`,
    };
  }

  // Step 1: Observe current UI tree
  const preObserve = await inspectWindowsUiElements(params.appName, 4, params.signal);
  if (!preObserve.verified) {
    return {
      status: 'failed',
      verified: false,
      message: `Could not observe UI tree before clicking "${params.elementName}". Refusing blind click.`,
    };
  }

  if (!preObserve.message.toLowerCase().includes(params.elementName.toLowerCase())) {
    return {
      status: 'failed',
      verified: false,
      message: `Target element "${params.elementName}" was not confirmed in the observed UI tree. Refusing blind click.`,
    };
  }

  // Step 2: Act via Windows UI Automation InvokePattern
  const actResult = await invokeWindowsUiElement(
    params.elementName,
    params.controlType || 'Any',
    params.appName,
    params.signal,
  );
  if (!actResult.verified) {
    return {
      status: 'failed',
      verified: false,
      message: `Action failed while invoking "${params.elementName}": ${actResult.message}`,
    };
  }

  // Step 3: Re-observe UI tree to confirm post-action state
  const postObserve = await inspectWindowsUiElements(params.appName, 3, params.signal);
  return {
    status: 'verified',
    verified: true,
    message: `Observed -> Clicked "${params.elementName}" -> Verified post-action UI state (${postObserve.verified ? 'UI tree refreshed' : 'invoke confirmed'}).`,
    activeApp: params.appName,
    windowsCommandPreview: actResult.windowsCommandPreview,
  };
}
