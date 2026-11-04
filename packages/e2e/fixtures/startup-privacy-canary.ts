import { chromium } from '@playwright/test';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preparePrivacyProfile, createPrivacyNewTabExtension, startPrivacyProxy, type NetworkAttempt } from './startup-privacy-proxy';
import { controlledPrivacyBrowserArgs } from './startup-privacy-browser';

/** Public synthetic extension used to prove that a silent recorder is a failure. */
export function createStartupCanaryExtension() {
  const extension = mkdtempSync(join(tmpdir(), 'smirk-privacy-canary-'));
  chmodSync(extension, 0o700);
  const dial = (host: string) => `fetch('http://${host}/public-canary').catch(()=>{}); const socket=new WebSocket('ws://${host}/public-canary'); socket.onerror=()=>{};`;
  writeFileSync(join(extension, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Fundless startup recorder canary', version: '1.0',
    host_permissions: ['http://*.startup-canary.invalid/*', 'https://accounts.google.com/*', 'https://www.google.com/*'], background: { service_worker: 'background.js' } }), { mode: 0o600 });
  writeFileSync(join(extension, 'background.js'), `${dial('worker.startup-canary.invalid')}\nfetch('https://accounts.google.com/smirk-public-canary', {credentials:'omit'}).catch(()=>{});fetch('https://www.google.com/smirk-public-canary', {credentials:'omit'}).catch(()=>{});\nchrome.runtime.onInstalled.addListener(()=>chrome.tabs.create({url:chrome.runtime.getURL('install.html')}));`, { mode: 0o600 });
  writeFileSync(join(extension, 'install.html'), '<!doctype html><script src="install.js"></script>', { mode: 0o600 });
  writeFileSync(join(extension, 'install.js'), dial('install.startup-canary.invalid'), { mode: 0o600 });
  return { path: extension, close: () => rmSync(extension, { recursive: true, force: true }) };
}

/** Real MV3 startup traffic. No wallet or forwarded upstream connection. */
export async function qualifyStartupPrivacyRecorder(mode: 'process-start' | 'after-listeners' = 'process-start'): Promise<NetworkAttempt[]> {
  const canary = createStartupCanaryExtension();
  const extension = canary.path;
  const profile = mkdtempSync(join(tmpdir(), 'smirk-privacy-canary-profile-'));
  chmodSync(profile, 0o700);
  preparePrivacyProfile(profile);
  const newTabControl = createPrivacyNewTabExtension();
  const proxy = await startPrivacyProxy();
  let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  try {
    const args = await controlledPrivacyBrowserArgs(proxy, `${newTabControl.path},${extension}`);
    context = await chromium.launchPersistentContext(profile, {
      headless: true, channel: 'chromium',
      args: mode === 'process-start' ? args : [...args.filter(arg => !arg.startsWith('--load-extension=')
        && !arg.startsWith('--disable-extensions-except=')), `--load-extension=${newTabControl.path}`, '--enable-unsafe-extension-debugging'],
      ignoreDefaultArgs: ['--disable-extensions'],
    });
    if (mode === 'after-listeners') {
      const browser = context.browser();
      if (!browser) throw new Error('Canary browser CDP unavailable.');
      const cdp = await browser.newBrowserCDPSession();
      // Keep the loading session owned by this context until browser shutdown.
      await cdp.send('Extensions.loadUnpacked', { path: extension });
    }
    const deadline = Date.now() + 15_000;
    const witnessed = () => ['worker', 'install'].every(surface => {
      const rows = proxy.snapshot();
      return rows.some(row => row.transport === 'http' && row.origin === `http://${surface}.startup-canary.invalid`)
        && rows.some(row => (row.transport === 'websocket' && row.origin === `ws://${surface}.startup-canary.invalid`)
          || (row.transport === 'connect' && row.origin === `https://${surface}.startup-canary.invalid:80`));
    });
    while (!witnessed() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    proxy.assertBounded();
    if (!witnessed()) throw new Error('Startup recorder missing required witnesses: ' + JSON.stringify(proxy.snapshot()));
    // Evidence exists before a fixture can yield to any real-app test.
    return proxy.snapshot();
  } finally {
    const evidence = mkdtempSync(join(tmpdir(), 'smirk-startup-canary-evidence-'));
    chmodSync(evidence, 0o700);
    writeFileSync(join(evidence, 'canary-shapes.json'), JSON.stringify({ mode,
      attempts: proxy.snapshot(), bounded: proxy.isBounded(), workers: context?.serviceWorkers().length ?? 0,
      extensionPages: context?.pages().filter(page => page.url().startsWith('chrome-extension:')).length ?? 0,
    }, null, 2) + '\n', { mode: 0o600 });
    try { await context?.close(); } finally {
      try { await proxy.close(); } finally {
        rmSync(profile, { recursive: true, force: true }); canary.close(); newTabControl.close();
      }
    }
  }
}
