import { BROWSER_CDP_PORTS } from './browserDiscovery';
import {
  ChromiumBrowserController,
  type ChromiumAdapterDeps,
} from './chromeAutomation';

/**
 * Dedicated Opera Stable & Opera GX automation controllers.
 * Dynamically discovered paths and completely separate user profiles
 * (Opera Stable vs Opera GX Stable — never sharing Chrome profiles).
 */
export class OperaStableAutomationService extends ChromiumBrowserController {
  constructor(deps: ChromiumAdapterDeps = {}) {
    super(
      {
        browser: 'opera',
        processName: 'opera',
        pathExcludePattern: '(?i)Opera GX',
        cdpPort: BROWSER_CDP_PORTS.opera,
      },
      deps,
    );
  }
}

export class OperaGxAutomationService extends ChromiumBrowserController {
  constructor(deps: ChromiumAdapterDeps = {}) {
    super(
      {
        browser: 'opera_gx',
        processName: 'opera',
        pathIncludePattern: '(?i)Opera GX',
        cdpPort: BROWSER_CDP_PORTS.opera_gx,
      },
      deps,
    );
  }
}
