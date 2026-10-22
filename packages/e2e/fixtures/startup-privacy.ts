import { chromium, expect, type BrowserContext, type Worker } from '@playwright/test';
import { test as base } from './private-test';
import { qualifyStartupPrivacyRecorder } from './startup-privacy-canary';
import { controlledPrivacyBrowserArgs } from './startup-privacy-browser';
import { preparePrivacyProfile, createPrivacyNewTabExtension, startPrivacyProxy, publicNetworkAttempt, createCapabilitiesPermit, type NetworkAttempt } from './startup-privacy-proxy';
import { mkdtempSync, chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(process.env.EXTENSION_DIST ?? join(here, '../../extension/dist'));
const local = (url: string) => /^(chrome-extension:|about:|data:|blob:|chrome:)/.test(url);
interface PublicRequest { origin: string; method: string; candidate: boolean; sensitive: boolean; body: boolean }

/** No app pages are created by the normal online fixture or global setup. */
export async function launchStartupPrivacyBrowser(extensionDist = dist) {
  if (!existsSync(join(extensionDist, 'manifest.json'))) throw new Error('Build the current topic extension before the startup privacy lane.');
  const profile = mkdtempSync(join(tmpdir(), 'smirk-startup-privacy-'));
  chmodSync(profile, 0o700);
  preparePrivacyProfile(profile);
  const newTabControl = createPrivacyNewTabExtension();
  const proxy = await startPrivacyProxy();
  let context: BrowserContext;
  let appStartIndex = 0;
  let appConnectionStart = 0;
  let ambient: NetworkAttempt[] = [];
  let browserVersion = 'unknown';
  const permit = createCapabilitiesPermit();
  let requestOverflow = false;
  const requests: PublicRequest[] = [];
  const websockets: string[] = [];
  const start = async (coldInstall: boolean) => {
    const args = await controlledPrivacyBrowserArgs(proxy, `${newTabControl.path},${extensionDist}`);
    // Load the new extension only after all Playwright listeners exist. The
    // proxy already records the process-start ambient window independently.
    const next = await chromium.launchPersistentContext(profile, {
      headless: true, channel: 'chromium',
      args: coldInstall ? [...args.filter(arg => !arg.startsWith('--load-extension=')
        && !arg.startsWith('--disable-extensions-except=')), `--load-extension=${newTabControl.path}`, '--enable-unsafe-extension-debugging'] : args,
      ignoreDefaultArgs: ['--disable-extensions'],
    });
    browserVersion = next.browser()?.version() ?? 'unknown';
    try {
      next.on('request', req => {
        if (local(req.url())) return;
        if (requests.length >= 1000) { requestOverflow = true; return; }
        const headers = req.headers();
        requests.push({ origin: publicNetworkAttempt('http', req.method(), req.url()).origin,
          method: req.method(), candidate: permit.matches(req.url()),
          sensitive: Object.keys(headers).some(name => /^(authorization|cookie|x-api-key)$/i.test(name)),
          body: req.postDataBuffer() !== null });
      });
      // A service-worker request that bypasses Playwright routes still meets the
      // deny-only proxy. Unknown/unattributed browser traffic remains a failure.
      await next.route(/^https?:/, async route => {
        const req = route.request();
        if (permit.consume(req.url(), req.method(), req.headers(), req.postDataBuffer() !== null)) {
          await route.fulfill({ json: { contract_version: 1,
            chains: { btc: { enabled: true }, ltc: { enabled: true }, xmr: { enabled: true }, wow: { enabled: true }, grin: { enabled: true } },
            features: { nostr_relay: false }, restore: { policy: 'create-only' } },
            headers: { 'access-control-allow-origin': '*' } });
        } else await route.abort('blockedbyclient');
      });
      await next.routeWebSocket(/.*/, socket => {
        if (websockets.length >= 1000) requestOverflow = true;
        else websockets.push(publicNetworkAttempt('websocket', 'GET', socket.url()).origin);
        socket.close();
      });
      if (coldInstall) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        ambient = proxy.snapshot();
        appStartIndex = ambient.length;
        appConnectionStart = proxy.connectionCount();
        const browser = next.browser();
        if (!browser) throw new Error('Startup privacy browser CDP unavailable.');
        const cdp = await browser.newBrowserCDPSession();
        // Keep the loading session owned by this context until browser shutdown.
        await cdp.send('Extensions.loadUnpacked', { path: extensionDist });
      }
      return next;
    } catch (error) { await next.close(); throw error; }
  };
  try { context = await start(true); } catch (error) {
    try { await proxy.close(); } finally { rmSync(profile, { recursive: true, force: true }); newTabControl.close(); }
    throw error;
  }
  const worker = async (): Promise<Worker> => context.serviceWorkers()[0]
    ?? await context.waitForEvent('serviceworker', { timeout: 15_000 });
  const assertNetwork = () => {
    proxy.assertBounded();
    expect(requestOverflow, 'bounded startup attempt inventory').toBe(false);
    expect(proxy.connectionCount() - appConnectionStart, 'even an unattributed proxy TCP connection is an attempt').toBe(0);
    expect(proxy.snapshot().slice(appStartIndex), 'all app-window proxied calls, including unattributed browser calls, must stay absent').toEqual([]);
    expect(websockets, 'no WebSocket call before wallet consent').toEqual([]);
    expect(requests.every(req => req.candidate && req.method === 'GET' && !req.sensitive && !req.body), 'only the explicitly checked candidate capabilities may be requested').toBe(true);
    expect(requests.filter(req => req.candidate).length, 'explicit consent grants only its finite capabilities budget').toBeLessThanOrEqual(permit.budget());
  };
  return {
    get context() { return context; },
    worker,
    async popup() {
      const sw = await worker();
      const page = await context.newPage();
      await page.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
      return page;
    },
    async installTab() {
      await worker();
      const isInstall = (url: string) => url.startsWith('chrome-extension://') && url.includes('ctx=tab');
      await expect.poll(() => context.pages().some(page => isInstall(page.url()))).toBe(true);
      const page = context.pages().find(page => isInstall(page.url()));
      if (!page) throw new Error('Real extension install tab unavailable.');
      await expect(page.getByTestId('onboarding-create-btn')).toBeVisible();
      return page;
    },
    /** Exact public candidate, armed only immediately before the explicit click. */
    permitCapabilities(url: string) { permit.arm(url); },
    /** Import may retry capabilities only for the backend already selected in
     * this disposable profile. Each response still comes from an offline route. */
    async permitOnboardingCapabilities(url: string) {
      const sw = await worker();
      const selected = await sw.evaluate(async () => {
        const stored = (await chrome.storage.local.get('smirk_backend_v1')).smirk_backend_v1;
        return typeof stored?.url === 'string' && typeof stored?.chosenAt === 'number'
          && Number.isFinite(stored.chosenAt) && stored.chosenAt > 0 ? stored.url : null;
      });
      if (!selected || url !== `${selected.replace(/\/+$/, '')}/capabilities`) {
        throw new Error('Privacy onboarding capabilities must match the selected backend.');
      }
      permit.arm(url, 'selected-backend-onboarding');
    },
    requests: () => requests.map(row => ({ ...row })),
    ambient: () => ambient.map(row => ({ ...row })),
    recording: () => ({ schema: 1, extensionDist, browserVersion, newTabControl: 'permissionless static local New Tab, installed from process startup', controlledBrowserServices: 'Browser network-time queries disabled in new profile; GCM and Gaia service URLs are non-network; identified AimEnabled and PreconnectToSearch are added to installed Playwright default disabled features; extension canaries required', capturedAt: new Date().toISOString(),
      scope: 'controlled Chromium HTTP CONNECT WebSocket, not DNS UDP native desktop or a privacy score',
      ambientBrowserBeforeInstall: ambient.map(row => ({ ...row })),
      appWindowProxy: proxy.snapshot().slice(appStartIndex),
      proxyConnectionsDuringApp: proxy.connectionCount() - appConnectionStart,
      contextRequests: requests.map(row => ({ ...row })), websockets: [...websockets],
      bounded: !requestOverflow && proxy.isBounded(), upstreamForwarding: false, walletSecrets: false }),
    assertNetwork,
    async restart(whileClosedMs = 0) {
      // The installed worker can start before launch returns on restart. Do
      // not subtract any ambient traffic from this locked-start window.
      await context.close();
      if (whileClosedMs > 0) await new Promise(resolve => setTimeout(resolve, whileClosedMs));
      context = await start(false);
    },
    async close() {
      try { await context.close(); } finally {
        try { await proxy.close(); } finally { rmSync(profile, { recursive: true, force: true }); newTabControl.close(); }
      }
    },
  };
}
export type StartupPrivacyBrowser = Awaited<ReturnType<typeof launchStartupPrivacyBrowser>>;

export const test = base.extend<{ startup: StartupPrivacyBrowser }, { recorderQualified: true }>({
  recorderQualified: [async ({}, use) => {
    await qualifyStartupPrivacyRecorder('process-start');
    await qualifyStartupPrivacyRecorder('after-listeners');
    await use(true);
  }, { scope: 'worker' }],
  startup: async ({ recorderQualified }, use) => {
    if (!recorderQualified) throw new Error('Startup recorder was not qualified.');
    const browser = await launchStartupPrivacyBrowser();
    try { await use(browser); } finally {
      try { await browser.close(); } finally {
        const evidence = mkdtempSync(join(tmpdir(), 'smirk-startup-privacy-evidence-'));
        chmodSync(evidence, 0o700);
        writeFileSync(join(evidence, 'network-shapes.json'), JSON.stringify(browser.recording(), null, 2) + '\n', { mode: 0o600 });
        browser.assertNetwork();
      }
    }
  },
});
export { expect };
