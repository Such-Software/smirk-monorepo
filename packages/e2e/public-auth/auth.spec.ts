import { openServerPicker } from '../fixtures/onboarding-server.js';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Page, type BrowserContext } from '@playwright/test';
import { test } from '../fixtures/private-test.js';
import { noteStep } from '../fixtures/failure-context.js';
import { PUBLIC_AUTH, backendRequestAllowed, publicRequestAllowed, publicHealthAllowed, publicHttpModesAllowed } from '../fixtures/public-auth-policy.mjs';
import { publicPageInitScript } from '../fixtures/public-auth-page.mjs';
import { createPublicAuthRunGuard, finishPublicAuthBrowser } from '../fixtures/public-auth-run-guard.mjs';
import { launchGuardedPublicRelease } from '../fixtures/public-auth-browser.mjs';
import { claimPublicAuthWorker } from '../fixtures/public-auth-admission.mjs';
import { derivePublicAuthAssets } from '../fixtures/public-auth-assets.mjs';

declare const SocketHandlers: any;
declare const SmirkAuth: any;
const expect = test.expect;

test('released public origin explicit auth denial and account continuity only', async () => {
  let routeRefused = false;
  const lease = await claimPublicAuthWorker({ onLoss: () => { routeRefused = true; } });
  const root = process.env.PUBLIC_AUTH_ROOT!;
  const backend = process.env.PUBLIC_AUTH_BACKEND!;
  const profile = join(root, 'profile');
  if (existsSync(profile)) throw new Error('Public auth requires a new unfunded private profile.');
  const assetProof = derivePublicAuthAssets(process.env.PUBLIC_AUTH_GAME_SOURCE);
  if (!assetProof || assetProof.manifestSha256 !== process.env.PUBLIC_AUTH_ASSETS_SHA256) { lease.fail(); throw new Error('Public auth source asset binding differs.'); }
  const assets: string[] = assetProof.assets;
  const words: string[] = [];
  let password = randomBytes(32).toString('base64url');
  let context: BrowserContext | undefined;
  let game: Page;
  let finishBrowser: (() => Promise<void>) | undefined;
  let provisional: Record<string, unknown> | undefined;
  let controller: Awaited<ReturnType<typeof launchGuardedPublicRelease>> | undefined;
  try {
    noteStep('Launch contained public auth');
    controller = await launchGuardedPublicRelease({ root, executablePath: process.env.PUBLIC_AUTH_CHROMIUM!,
      debugPort: Number(process.env.PUBLIC_AUTH_DEBUG_PORT), backend, proxy: process.env.PUBLIC_AUTH_PROXY! });
    context = controller.context;
    let extensionId = "";
    const runGuard = createPublicAuthRunGuard({
      readDocument: async (frame: any) => frame.evaluate(() => {
        const facts = (window as any).__publicAuthFacts;
        return { installComplete: facts?.installComplete === true, pollingGuard: facts?.pollingGuard === true, unsafe: facts?.unsafe !== false };
      }),
      revoke: () => { routeRefused = true; lease.fail(); },
    });
    const refuseRun = () => { routeRefused = true; try { runGuard.refuse(); } catch { /* Every later admission refuses. */ } };
    finishBrowser = () => finishPublicAuthBrowser({ guard: runGuard, revoke: () => lease.stop(), close: () => controller!.close() });
    await context.exposeBinding('__publicAuthGuardEvent', (source, event) => {
      if (!game || source.page !== game || source.frame !== game.mainFrame()) { refuseRun(); return; }
      try { runGuard.event(source.frame, event); } catch { refuseRun(); }
    });
    await context.route('**/*', async route => {
      const request = route.request();
      const url = request.url();
      try {
        lease.assertLive(); controller!.assertOwner();
        if (routeRefused) throw new Error('Public request guard is revoked.');
        const extensionResource = extensionId && url.startsWith(`chrome-extension://${extensionId}/`) && request.method() === 'GET';
        if (extensionResource) { await route.continue(); return; }
        const frame = request.frame();
        if (backendRequestAllowed(url, request.method(), backend)) {
          const owner = new URL(frame.url());
          if (owner.protocol !== 'chrome-extension:' || owner.host !== extensionId) throw new Error('Backend request has no released extension frame.');
          await route.continue(); return;
        }
        if (!game || frame !== game.mainFrame() || frame.page() !== game) throw new Error('Public request has no owned main frame.');
        const document = request.resourceType() === 'document';
        let epoch;
        if (document) runGuard.admitDocument(frame, url, request.method());
        else epoch = await runGuard.guarded(frame);
        if (!publicRequestAllowed({ url, method: request.method(), type: request.resourceType(), pageGuarded: !document }, assets)) throw new Error('Public route refused.');
        if (!document) runGuard.assertEpoch(epoch);
        if (routeRefused) throw new Error('Public request guard is revoked.');
        await route.continue();
      } catch { refuseRun(); await route.abort('blockedbyclient').catch(() => {}); }
    });
    const workerGuard = controller.guard;
    extensionId = workerGuard.extensionId();
    await workerGuard.ready();
    // The worker request is aborted before transport; the public tunnel is still closed.
    await workerGuard.denyCanary(PUBLIC_AUTH.origin + '/health/ready');
    workerGuard.assertSafe(1); controller.assertOwner();
    const wallet = await context.newPage();
    await wallet.goto(`chrome-extension://${extensionId}/popup.html?ctx=tab`);
    noteStep('Select private backend before fresh wallet');
    await openServerPicker(wallet);
    await wallet.getByTestId('backend-url-input').fill(backend);
    await wallet.getByTestId('backend-connect-btn').click();
    await wallet.getByTestId('backend-use-btn').click();
    expect(await wallet.evaluate(async expected => {
      const data = await chrome.storage.local.get('smirk_backend_v1');
      return data.smirk_backend_v1?.url === expected && data.smirk_backend_v1?.apiStyle === 'namespaced';
    }, backend)).toBe(true);
    workerGuard.assertSafe(1); controller!.assertOwner(); expect(routeRefused).toBe(false);
    await context.addInitScript({ content: publicPageInitScript() });
    await lease.arm(); lease.assertLive();
    game = await context.newPage();
    runGuard.bind(game.mainFrame());
    game.on('framenavigated', frame => {
      try { runGuard.committed(frame, frame.url()); } catch { refuseRun(); }
    });
    game.setDefaultTimeout(20000); game.setDefaultNavigationTimeout(20000);
    noteStep('Public Tavern account entry');
    runGuard.beginNavigation('/tavern');
    await game.goto(PUBLIC_AUTH.origin + '/tavern');
    await runGuard.guarded(game.mainFrame());
    await expect(game.locator('#smirkAccountLink')).toBeVisible();
    runGuard.beginNavigation('/');
    await game.locator('#smirkAccountLink').click();
    await runGuard.guarded(game.mainFrame());
    await expect(game).toHaveURL(PUBLIC_AUTH.origin + '/#smirkAccountSection');
    await game.waitForFunction(() => typeof SocketHandlers !== 'undefined' && SocketHandlers._sessionUserId &&
      localStorage.getItem('wownerogue_token') && typeof (window as any).smirk?.connect === 'function');
    const safe = async (readyButton = false) => {
      lease.assertLive(); workerGuard.assertSafe(1); controller!.assertOwner(); expect(routeRefused).toBe(false);
      await runGuard.guarded(game.mainFrame()); runGuard.assertSafe();
      expect(await game.evaluate(() => {
        const state = (window as any).__publicAuthFacts;
        return state?.connected === true && state.mode === true && state.unsafe === false &&
          state.providerRefusals === 0 && state.socketRefusals === 0;
      })).toBe(true);
      const health = await game.evaluate(async () => {
        const response = await fetch('/health/ready', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000) });
        const reader = response.body?.getReader();
        if (!reader) return null;
        let bytes = 0, raw = '';
        try {
          for (;;) { const part = await reader.read(); if (part.done) break; bytes += part.value.length;
            if (bytes > 32768) return null; raw += new TextDecoder().decode(part.value); }
          return { status: response.status, value: JSON.parse(raw) };
        } catch { return null; } finally { await reader.cancel().catch(() => {}); }
      });
      expect(health !== null && publicHealthAllowed(health.status, health.value)).toBe(true);
      const modes = await game.evaluate(async () => {
        try {
          const response = await fetch('/api/game-modes', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000) });
          const reader = response.body?.getReader();
          if (!reader) return null;
          let bytes = 0, raw = '';
          try {
            for (;;) { const part = await reader.read(); if (part.done) break; bytes += part.value.length;
              if (bytes > 32768) return null; raw += new TextDecoder().decode(part.value); }
            return { status: response.status, value: JSON.parse(raw) };
          } finally { await reader.cancel().catch(() => {}); }
        } catch { return null; }
      });
      expect(modes !== null && publicHttpModesAllowed(modes.status, modes.value)).toBe(true);
      await expect(game.locator('#smirkLoginBtn')).toBeVisible();
      if (readyButton) await expect(game.locator('#smirkLoginBtn')).toBeEnabled();
      await expect(game.locator('#manageAddressButton')).toBeHidden();
    };
    await safe();
    // No public challenge probe: only the normal login button can request/sign auth.
    noteStep('Create fresh unfunded wallet');
    await wallet.getByTestId('onboarding-create-btn').click();
    await expect(wallet.getByTestId('onboarding-create-seed-word-0')).toBeVisible();
    for (let i = 0; i < 12; i++) words.push((await wallet.getByTestId(`onboarding-create-seed-word-${i}`).innerText()).trim().toLowerCase());
    if (words.some(word => !word)) throw new Error('Fresh wallet generation was incomplete.');
    await wallet.locator('input[type="checkbox"]').first().check();
    await wallet.getByTestId('onboarding-create-backed-up-continue').click();
    await expect(wallet.getByTestId('onboarding-create-continue')).toBeVisible();
    for (let i = 0; i < words.length; i++) {
      const input = wallet.getByTestId(`onboarding-verify-word-${i}`);
      if (await input.count()) await input.fill(words[i]!);
    }
    await wallet.getByTestId('onboarding-create-continue').click(); words.fill('');
    await wallet.getByTestId('onboarding-password-input').fill(password);
    await wallet.getByTestId('onboarding-password-confirm-input').fill(password);
    await wallet.getByTestId('onboarding-set-password-submit').click();
    await wallet.getByTestId('onboarding-setup-finish-btn').click({ timeout: 40000 });
    await expect(wallet.getByTestId('bottom-nav')).toBeVisible({ timeout: 40000 });
    let prompts = 0;
    context.on('page', popup => {
      void popup.waitForURL(url => url.protocol === 'chrome-extension:' && url.host === extensionId && url.hash.startsWith('#approval/'), { timeout: 20000 })
        .then(() => { prompts++; }, () => {});
    });
    const nextPopup = () => context!.waitForEvent('page', { timeout: 20000 });
    const click = async () => {
      await safe(true);
      await game.evaluate(() => { (window as any).__publicAuthFacts.armUntil = Date.now() + 90000; });
      const pending = nextPopup(); await game.locator('#smirkLoginBtn').click(); return pending;
    };
    const action = async (pending: Promise<Page> | Page, kind: 'wow' | 'nostr' | 'nip98', approved: boolean, followup = false, navigation = false) => {
      const popup = await pending;
      await popup.waitForURL(url => url.protocol === 'chrome-extension:' && url.host === extensionId && url.hash.startsWith('#approval/'));
      await popup.waitForLoadState('domcontentloaded');
      const unlock = popup.getByTestId('lockscreen-password-input');
      await Promise.race([unlock.waitFor(), popup.getByRole('button', { name: 'Deny', exact: true }).waitFor()]);
      if (await unlock.isVisible()) { await unlock.fill(password); await popup.getByRole('button', { name: 'Unlock', exact: true }).click(); }
      const heading = { wow: 'Connect this site?', nostr: 'Share your Nostr identity?', nip98: 'Sign in with Nostr?' }[kind];
      await expect(popup.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      await expect(popup.getByText(PUBLIC_AUTH.origin, { exact: true })).toBeVisible();
      if (kind === 'wow') await expect(popup.getByText(/^wow$/i)).toBeVisible();
      await safe();
      const next = followup ? nextPopup() : undefined;
      if (navigation) runGuard.beginNavigation('/');
      await popup.getByRole('button', { name: approved ? 'Approve' : 'Deny', exact: true }).click();
      await expect.poll(() => popup.isClosed()).toBe(true); return next;
    };
    const quiet = async () => {
      const before = prompts; await new Promise(resolve => setTimeout(resolve, 750));
      expect(prompts === before && !context!.pages().some(page => page.url().includes('#approval/'))).toBe(true);
    };
    const denied = async () => {
      await game.evaluate(() => { (window as any).__publicAuthFacts.armUntil = 0; });
      await expect(game.locator('#smirkLoginBtn')).toHaveText('Retry Smirk Connect');
      expect(await game.evaluate(() => SmirkAuth._isLinked === false)).toBe(true); await safe(); await quiet();
    };
    const connected = async () => {
      await game.waitForFunction(() => SmirkAuth._isLinked === true);
      await expect(game.locator('#smirkLoginBtn')).toContainText('Smirk connected'); await safe(); await quiet();
    };
    noteStep('Public WOW denial'); await action(click(), 'wow', false); await denied();
    noteStep('Public Nostr denial'); const nostrDeny = await action(click(), 'wow', true, true);
    await action(nostrDeny!, 'nostr', false); await denied();
    noteStep('Public NIP-98 denial'); const signDeny = await action(click(), 'nostr', true, true);
    await action(signDeny!, 'nip98', false); await denied();
    noteStep('Public explicit auth retry'); await action(click(), 'nip98', true); await connected();
    await game.evaluate(() => { sessionStorage.setItem('public-auth-account', String(SocketHandlers._sessionUserId)); });
    noteStep('Public linked reload'); runGuard.beginNavigation('/'); await game.reload();
    await runGuard.guarded(game.mainFrame());
    await game.waitForFunction(() => typeof SmirkAuth !== 'undefined' && SmirkAuth._isLinked === true); await connected();
    expect(await game.evaluate(() => String(SocketHandlers._sessionUserId) === sessionStorage.getItem('public-auth-account'))).toBe(true);
    noteStep('Public anonymous return'); await game.evaluate(() => localStorage.removeItem('wownerogue_token')); runGuard.beginNavigation('/'); await game.reload();
    await runGuard.guarded(game.mainFrame());
    await game.waitForFunction(() => typeof SocketHandlers !== 'undefined' && SocketHandlers._sessionUserId && typeof SmirkAuth !== 'undefined' &&
      SmirkAuth._isLinked === false && localStorage.getItem('wownerogue_token') && String(SocketHandlers._sessionUserId) !== sessionStorage.getItem('public-auth-account'));
    await safe(); await quiet();
    noteStep('Public wallet account adoption');
    const reloaded = game.waitForEvent('framenavigated', { predicate: frame => frame === game.mainFrame() });
    await action(click(), 'nip98', true, false, true); await reloaded; await runGuard.guarded(game.mainFrame()); await connected();
    expect(await game.evaluate(() => String(SocketHandlers._sessionUserId) === sessionStorage.getItem('public-auth-account'))).toBe(true);
    await expect.poll(() => prompts).toBe(7);
    await runGuard.guarded(game.mainFrame()); runGuard.assertSafe();
    workerGuard.assertSafe(1); controller!.assertOwner(); expect(routeRefused).toBe(false);
    provisional = { publicAuthPassed: true, continuityEqual: true,
      explicitPrompts: prompts, workerGuard: workerGuard.summary(), requestGuardPassed: true,
      expectedPublicAccountRetention: true, serverErasurePerformed: false };
  } finally {
    words.fill(''); password = '';
    if (finishBrowser) await finishBrowser();
    else { try { await lease.stop(); } finally { await controller?.close(); } }
    if (!provisional) lease.fail();
    if (routeRefused) throw new Error('Public request guard refused during owned cleanup.');
  }
  if (!provisional) throw new Error('Public auth proof is incomplete.');
  await lease.complete();
  writeFileSync(join(root, 'public-auth-result.json'), JSON.stringify(provisional), { flag: 'wx', mode: 0o600 });
});
