import type { BrowserContext, Page } from '@playwright/test';
import { test } from '../fixtures/private-test.js';
import { assertApproval } from './approval.js';
import { noteStep } from '../fixtures/failure-context.js';

const expect = test.expect;
// These are real classic-script lexical globals, not properties of window.
declare const SocketHandlers: any;
declare const SmirkAuth: any;

/** The actual game client and its socket own all auth state. Return no identities. */
export async function openGame(context: BrowserContext): Promise<Page> {
  noteStep('Tavern account entry');
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.setDefaultNavigationTimeout(15_000);
  const routes = new Map([
    ['/api/auth/smirk/challenge', 'challenge'], ['/api/auth/smirk/verify', 'verify'], ['/api/auth/smirk/status', 'status'],
  ]);
  const counts = new Map<string, number>();
  page.on('response', response => {
    const url = new URL(response.url());
    const route = url.origin === process.env.FUNDLESS_ORIGIN_URL ? routes.get(url.pathname) : undefined;
    const status = response.status();
    if (!route || !Number.isInteger(status) || status < 100 || status > 599) return;
    const count = Math.min(999, (counts.get(route) ?? 0) + 1); counts.set(route, count);
    noteStep(`Auth ${route} response ${count} HTTP ${status}`);
  });
  await page.goto(`${process.env.FUNDLESS_ORIGIN_URL!}/tavern`);
  await expect(page.locator('#smirkAccountLink')).toBeVisible();
  await page.locator('#smirkAccountLink').click();
  await expect(page).toHaveURL(`${process.env.FUNDLESS_ORIGIN_URL!}/#smirkAccountSection`);
  await page.waitForFunction(() => (window as any).socket?.connected === true);
  await page.waitForFunction(() => typeof (window as any).smirk?.connect === 'function');
  await page.waitForFunction(() => typeof SocketHandlers !== 'undefined' &&
    Boolean(SocketHandlers._sessionUserId) && Boolean(localStorage.getItem('wownerogue_token')));
  await expect(page.locator('#smirkAccountSection')).toBeVisible();
  await expect(page.locator('#smirkLoginBtn')).toBeVisible();
  await expect(page.locator('#manageAddressButton')).toBeHidden();
  expect(await page.evaluate(() => {
    const handler = SocketHandlers;
    return handler._smirkEnabled === true && handler._paymentsEnabled === false &&
      handler._directPayoutsEnabled === false && handler._creditsPayoutsEnabled === false;
  })).toBe(true);
  noteStep('Prewallet challenge probe');
  const challenge = await page.evaluate(async () => {
    const response = await fetch('/api/auth/smirk/challenge', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Session-Token': localStorage.getItem('wownerogue_token') || '' },
      body: JSON.stringify({ socketId: (window as any).socket.id }), signal: AbortSignal.timeout(5000),
    });
    const body = await response.json().catch(() => null);
    return { status: response.status, challengePresent: typeof body?.challenge === 'string' && /^[0-9a-f]{64}$/i.test(body.challenge) };
  });
  noteStep(challenge.challengePresent ? 'Prewallet challenge present' : 'Prewallet challenge absent');
  expect(challenge).toEqual({ status: 200, challengePresent: true });
  return page;
}

export async function qualifyGameLogin(context: BrowserContext, game: Page, password: string): Promise<void> {
  let prompts = 0;
  context.on('page', page => {
    void page.waitForURL(url => url.hash.startsWith('#approval/'), { timeout: 20_000 })
      .then(() => { prompts++; }, () => {});
  });
  const quiet = async () => {
    const before = prompts;
    await new Promise(resolve => setTimeout(resolve, 750));
    expect(prompts === before && !context.pages().some(page => page.url().includes('#approval/'))).toBe(true);
  };
  const nextPopup = () => {
    const existing = new Set(context.pages());
    return context.waitForEvent('page', { timeout: 20_000, predicate: page => !existing.has(page) });
  };
  const approvePopup = async (pending: Promise<Page>, kind: 'wow' | 'nostr' | 'nip98', approve: boolean, followup = false) => {
    const popup = await pending;
    await popup.waitForURL(url => url.hash.startsWith('#approval/'), { timeout: 20_000 });
    await popup.waitForLoadState('domcontentloaded');
    const unlock = popup.getByTestId('lockscreen-password-input');
    await Promise.race([unlock.waitFor(), popup.getByRole('button', { name: 'Deny', exact: true }).waitFor()]);
    if (await unlock.isVisible()) {
      await unlock.fill(password); await popup.getByRole('button', { name: 'Unlock', exact: true }).click();
    }
    await assertApproval(popup, kind);
    // Subscribe before accepting a grant: the next approval can open immediately.
    const next = followup ? nextPopup() : undefined;
    await popup.getByRole('button', { name: approve ? 'Approve' : 'Deny', exact: true }).click();
    await expect.poll(() => popup.isClosed()).toBe(true);
    return { next };
  };
  const click = async () => {
    const popup = nextPopup();
    await game.locator('#smirkLoginBtn').click();
    return { popup };
  };
  const denied = async () => {
    await expect(game.locator('#smirkLoginBtn')).toHaveText('Retry Smirk Connect');
    await expect(game.locator('#smirkLoginBtn')).toBeVisible();
    await expect(game.locator('#smirkLoginBtn')).toBeEnabled();
    expect(await game.evaluate(() => SmirkAuth._isLinked)).toBe(false);
    await quiet();
  };
  const connected = async () => {
    await expect(game.locator('#smirkLoginBtn')).toContainText('Smirk connected');
    await expect(game.locator('#smirkLoginBtn')).toBeVisible();
    await expect(game.locator('#smirkLoginBtn')).toBeEnabled();
  };

  // A declined WOW scope ends the real game click before it issues an auth proof.
  noteStep('WOW scope denial');
  await approvePopup((await click()).popup, 'wow', false); await denied();
  await expect.poll(() => prompts).toBe(1);
  // An explicit retry grants WOW then Nostr, but declines the NIP-98 proof.
  noteStep('WOW scope approval');
  const { next: nostr } = await approvePopup((await click()).popup, 'wow', true, true);
  noteStep('Nostr identity grant');
  const { next: sign } = await approvePopup(nostr!, 'nostr', true, true);
  noteStep('NIP-98 proof denial');
  await approvePopup(sign!, 'nip98', false); await denied();
  await expect.poll(() => prompts).toBe(4);
  // Only a further explicit click approves the game-bound signed proof.
  noteStep('Explicit NIP-98 retry');
  await approvePopup((await click()).popup, 'nip98', true);
  await game.waitForFunction(() => SmirkAuth._isLinked === true);
  await connected();
  await game.evaluate(() => sessionStorage.setItem('fixture-account', String(SocketHandlers._sessionUserId)));
  await quiet(); await expect.poll(() => prompts).toBe(5);

  noteStep('Linked account reload');
  await game.reload();
  await game.waitForFunction(() => (window as any).socket?.connected && typeof SmirkAuth !== 'undefined' && SmirkAuth._isLinked === true);
  await connected();
  expect(await game.evaluate(() => String(SocketHandlers._sessionUserId) === sessionStorage.getItem('fixture-account'))).toBe(true);
  await quiet(); expect(prompts).toBe(5);

  // Lose only this new game bearer. The real route must adopt the wallet's account.
  noteStep('Fresh anonymous return');
  await game.evaluate(() => localStorage.removeItem('wownerogue_token'));
  await game.reload();
  await game.waitForFunction(() => {
    const game = window as any;
    return game.socket?.connected && typeof SocketHandlers !== 'undefined' && SocketHandlers._sessionUserId &&
      typeof SmirkAuth !== 'undefined' && SmirkAuth._isLinked === false && localStorage.getItem('wownerogue_token') &&
      String(SocketHandlers._sessionUserId) !== sessionStorage.getItem('fixture-account');
  });
  await quiet();
  noteStep('Wallet account adoption');
  const reloaded = game.waitForEvent('framenavigated', { predicate: frame => frame === game.mainFrame(), timeout: 20_000 });
  await approvePopup((await click()).popup, 'nip98', true);
  await reloaded;
  await game.waitForFunction(() => (window as any).socket?.connected && typeof SmirkAuth !== 'undefined' && SmirkAuth._isLinked === true);
  await connected();
  expect(await game.evaluate(() => String(SocketHandlers._sessionUserId) === sessionStorage.getItem('fixture-account'))).toBe(true);
  await quiet(); await expect.poll(() => prompts).toBe(6);
  await expect(game.locator('#manageAddressButton')).toBeHidden();
}
