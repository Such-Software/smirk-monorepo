import { chromium, type BrowserContext } from '@playwright/test';
import { mkdtempSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { privacyBrowserArgs, type PrivacyProxy } from './startup-privacy-proxy';

let disabledFeatures: Promise<string> | undefined;

/** Preserve this installed Playwright's own controls, adding only the identified
 * Chromium AI Mode client and default-search preconnector. The empty browser also meets the deny proxy. */
async function controlledFeatures(proxy: PrivacyProxy): Promise<string> {
  disabledFeatures ??= (async () => {
    const profile = mkdtempSync(join(tmpdir(), 'smirk-privacy-browser-controls-'));
    chmodSync(profile, 0o700);
    let context: BrowserContext | undefined;
    try {
      context = await chromium.launchPersistentContext(profile, {
        headless: true, channel: 'chromium', args: [...privacyBrowserArgs(proxy), '--enable-automation'],
      });
      const browser = context.browser();
      if (!browser) throw new Error('Privacy browser command-line evidence unavailable.');
      const cdp = await browser.newBrowserCDPSession();
      const { arguments: args } = await cdp.send('Browser.getBrowserCommandLine');
      const defaults = args.filter(arg => arg.startsWith('--disable-features='));
      if (defaults.length !== 1 || !defaults[0]) throw new Error('Privacy browser default feature controls ambiguous.');
      return `${defaults[0]},AimEnabled,PreconnectToSearch`;
    } finally {
      try { await context?.close(); } finally { rmSync(profile, { recursive: true, force: true }); }
    }
  })();
  return disabledFeatures;
}

export async function controlledPrivacyBrowserArgs(proxy: PrivacyProxy, extension?: string) {
  return [...privacyBrowserArgs(proxy, extension), await controlledFeatures(proxy)];
}
