import { openServerPicker } from '../fixtures/onboarding-server.js';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type BrowserContext } from '@playwright/test';
import { test } from '../fixtures/private-test.js';
import { openGame, qualifyGameLogin } from './game-login.js';
import { assertApproval } from './approval.js';

const expect = test.expect;

test('released prewallet backend choice and explicit fresh permission qualification', async () => {
  const root = process.env.FUNDLESS_ROOT!;
  const profile = join(root, 'profile');
  if (existsSync(profile)) throw new Error('The disposable profile must not already exist.');
  const executablePath = process.env.FUNDLESS_CHROMIUM;
  if (!executablePath) throw new Error('The pinned Chromium executable must be selected by fixture admission.');
  let context: BrowserContext | undefined;
  let password = randomBytes(32).toString('base64url');
  const words: string[] = [];
  let stage = 'launch contained release';
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: true, executablePath,
      proxy: { server: process.env.FUNDLESS_PROXY_URL! },
      args: [
        `--disable-extensions-except=${join(root, 'extension')}`, `--load-extension=${join(root, 'extension')}`,
        '--no-sandbox', '--disable-quic', '--proxy-bypass-list=<-loopback>',
        '--disable-breakpad', '--disable-crash-reporter', '--disable-logging', '--disable-background-networking',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      ],
    });
    let [worker] = context.serviceWorkers();
    worker ??= await context.waitForEvent('serviceworker');
    stage = 'check release worker access before onboarding';
    const workerNetwork = await worker.evaluate(async origin => {
      const local = (await fetch(origin, { cache: 'no-store' })).ok;
      let externalDenied = false;
      try { externalDenied = !(await fetch('http://192.0.2.1:18080/fixture-canary')).ok; }
      catch { externalDenied = true; }
      return { local, externalDenied };
    }, process.env.FUNDLESS_ORIGIN_URL!);
    expect(workerNetwork).toEqual({ local: true, externalDenied: true });
    const extensionId = new URL(worker.url()).host;
    const wallet = await context.newPage();
    await wallet.goto(`chrome-extension://${extensionId}/popup.html?ctx=tab`);
    stage = 'select disposable backend before wallet creation';
    await openServerPicker(wallet);
    await wallet.getByTestId('backend-url-input').fill(process.env.FUNDLESS_BACKEND_URL!);
    await wallet.getByTestId('backend-connect-btn').click();
    await wallet.getByTestId('backend-use-btn').click();
    const local = await wallet.evaluate(async expected => {
      const data = await chrome.storage.local.get('smirk_backend_v1');
      return data.smirk_backend_v1?.url === expected && data.smirk_backend_v1?.apiStyle === 'namespaced';
    }, process.env.FUNDLESS_BACKEND_URL!);
    if (!local) throw new Error('Runtime backend selection was not applied.');
    // Default stage ends before any wallet, key generation or registration.
    if (process.env.FUNDLESS_STAGE === 'browser-check') return;
    const withGame = ['game-login', 'game-browser-check'].includes(process.env.FUNDLESS_STAGE ?? '');
    if (withGame) stage = 'check real Tavern to lobby account entry before wallet creation';
    const game = withGame ? await openGame(context) : undefined;
    if (process.env.FUNDLESS_STAGE === 'game-browser-check') return;
    if (!['permissions', 'game-login'].includes(process.env.FUNDLESS_STAGE ?? '')) throw new Error('An explicit qualification stage is required.');
    stage = 'create and verify a newly generated unfunded wallet';
    await wallet.getByTestId('onboarding-create-btn').click();
    await expect(wallet.getByTestId('onboarding-create-seed-word-0')).toBeVisible();
    for (let i = 0; i < 12; i++) words.push((await wallet.getByTestId(`onboarding-create-seed-word-${i}`).innerText()).trim().toLowerCase());
    if (words.some(word => !word)) throw new Error('Fresh generation is incomplete.');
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
    await wallet.getByTestId('onboarding-setup-finish-btn').click({ timeout: 40_000 });
    await expect(wallet.getByTestId('bottom-nav')).toBeVisible({ timeout: 40_000 });
    if (game) {
      stage = 'exercise real Wowngeon login and wallet account continuity';
      await qualifyGameLogin(context, game, password);
      return;
    }
    stage = 'exercise explicit permission denial and approval';
    const origin = await context.newPage();
    await origin.goto(process.env.FUNDLESS_ORIGIN_URL!);
    await origin.waitForFunction(() => typeof (window as any).smirk?.getNostrPublicKey === 'function');
    let prompts = 0;
    // page can be about:blank at creation; observe its later committed URL.
    context.on('page', page => {
      void page.waitForURL(url => url.hash.startsWith('#approval/'), { timeout: 20_000 })
        .then(() => { prompts++; }, () => {});
    });
    const quiet = async () => {
      const before = prompts;
      await new Promise(resolve => setTimeout(resolve, 750));
      const unexpected = prompts !== before || context!.pages().some(page => page.url().includes('#approval/'));
      expect(unexpected).toBe(false);
    };
    const action = async (kind: 'nostr' | 'wow', approve: boolean) => {
      const existing = new Set(context!.pages());
      const pending = context!.waitForEvent('page', { timeout: 20_000, predicate: page => !existing.has(page) });
      await origin.locator(`#${kind}`).click();
      const popup = await pending;
      await popup.waitForURL(url => url.hash.startsWith('#approval/'), { timeout: 20_000 });
      await popup.waitForLoadState('domcontentloaded');
      const unlock = popup.getByTestId('lockscreen-password-input');
      await Promise.race([unlock.waitFor(), popup.getByRole('button', { name: 'Deny', exact: true }).waitFor()]);
      if (await unlock.isVisible()) {
        await unlock.fill(password); await popup.getByRole('button', { name: 'Unlock', exact: true }).click();
      }
      await assertApproval(popup, kind);
      await popup.getByRole('button', { name: approve ? 'Approve' : 'Deny', exact: true }).click();
      await expect.poll(() => popup.isClosed()).toBe(true);
      await origin.waitForFunction(() => (window as any).fixtureResult !== null);
      const result = await origin.evaluate(() => (window as any).fixtureResult);
      if (approve) expect(result).toEqual({ approved: true, hasWow: kind === 'wow', sameIdentity: true, localBackend: true });
      else expect(result).toEqual({ approved: false, denied: true });
    };
    await action('nostr', false); await expect.poll(() => prompts).toBe(1); await quiet();
    await action('nostr', true); await expect.poll(() => prompts).toBe(2);
    await action('wow', false); await expect.poll(() => prompts).toBe(3); await quiet();
    // Nostr grant remains usable after WOW denial, with no additional prompt.
    await origin.locator('#nostr').click();
    await origin.waitForFunction(() => (window as any).fixtureResult?.approved === true);
    expect(await origin.evaluate(() => (window as any).fixtureResult.sameIdentity)).toBe(true);
    expect(await origin.evaluate(() => (window as any).fixtureResult.hasWow)).toBe(false);
    expect(prompts).toBe(3);
    await action('wow', true); await expect.poll(() => prompts).toBe(4);
    stage = 'return without unsolicited prompts';
    await origin.reload();
    await origin.waitForFunction(() => typeof (window as any).smirk?.connect === 'function');
    await quiet();
    await origin.locator('#wow').click();
    await origin.waitForFunction(() => (window as any).fixtureResult?.approved === true);
    expect(await origin.evaluate(() => (window as any).fixtureResult)).toEqual({ approved: true, hasWow: true, sameIdentity: true, localBackend: true });
    expect(prompts).toBe(4);
    await quiet();
  } catch (cause) { throw new Error(`Fundless permission qualification failed during: ${stage}`, { cause }); }
  finally {
    words.fill(''); password = '';
    await context?.close();
  }
});
