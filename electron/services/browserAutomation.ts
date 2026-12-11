import type { SupportedBrowserId } from '../../src/shared/types';
import { BrowserAutomationManager } from './browserAutomationManager';
import type { AutomationExecutionResult } from './windowsAutomation';

const sharedBrowserManager = new BrowserAutomationManager();

/**
 * Multi-browser navigation helper supporting Chrome, Opera, Opera GX, and Edge.
 * Delegates to BrowserAutomationManager so user profiles are preserved and URLs are validated.
 */
export async function executeBrowserNavigate(
  browserName: SupportedBrowserId,
  url: string,
  signal?: AbortSignal,
): Promise<AutomationExecutionResult> {
  const res = await sharedBrowserManager.execute(
    {
      browser: browserName,
      operation: 'open_tabs',
      urls: [url],
      reuseExistingWindow: true,
    },
    signal,
  );
  return {
    success: res.success,
    verified: res.verified,
    activeApp: res.activeApp,
    message: res.message,
    data: { urls: res.openedUrls, tabs: res.tabs },
    windowsCommandPreview: res.windowsCommandPreview,
  };
}

export async function executeBrowserSearch(
  browserName: SupportedBrowserId,
  query: string,
  _openFirstResult = true,
  signal?: AbortSignal,
): Promise<AutomationExecutionResult> {
  const res = await sharedBrowserManager.execute(
    {
      browser: browserName,
      operation: 'search',
      query,
      reuseExistingWindow: true,
    },
    signal,
  );
  return {
    success: res.success,
    verified: res.verified,
    activeApp: res.activeApp,
    message: res.message,
    data: { urls: res.openedUrls, tabs: res.tabs },
    windowsCommandPreview: res.windowsCommandPreview,
  };
}
