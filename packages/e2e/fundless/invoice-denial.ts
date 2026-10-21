import type { BrowserContext, Page } from '@playwright/test';
import { test } from '../fixtures/private-test.js';
import { noteStep } from '../fixtures/failure-context.js';
import { INVOICE } from '../fixtures/fundless-invoice.mjs';

const expect = test.expect;
const invoicePages = new WeakMap<BrowserContext, { opened: number }>();
declare const SocketHandlers: any;
declare const SmirkAuth: any;

export async function openInvoiceGame(context: BrowserContext): Promise<Page> {
  noteStep('Local independent invoice entry');
  const game = await context.newPage();
  game.setDefaultTimeout(15_000); game.setDefaultNavigationTimeout(15_000);
  await game.goto(`${process.env.FUNDLESS_ORIGIN_URL!}/tavern`);
  await expect(game.locator('#smirkAccountLink')).toBeVisible();
  await game.locator('#smirkAccountLink').click();
  await expect(game).toHaveURL(`${process.env.FUNDLESS_ORIGIN_URL!}/#smirkAccountSection`);
  await game.waitForFunction(() => (window as any).socket?.connected && typeof SocketHandlers !== 'undefined' && SocketHandlers._sessionUserId &&
    localStorage.getItem('wownerogue_token') && typeof (window as any).smirk?.requestPayment === 'function');
  expect(await game.evaluate(() => SocketHandlers._smirkEnabled === true && SocketHandlers._paymentsEnabled === true &&
    SocketHandlers._cryptoType === 'WOW' && SocketHandlers._network === 'mainnet' &&
    SocketHandlers._directPayoutsEnabled === false && SocketHandlers._creditsPayoutsEnabled === false)).toBe(true);
  await expect(game.locator('#hosted-by-container a')).toHaveText(INVOICE.name);
  await expect(game.locator('#hosted-by-container a')).toHaveAttribute('href', `${process.env.FUNDLESS_ORIGIN_URL!}/`);
  expect(await game.evaluate(async name => {
    const response = await fetch('/api/disclosures', { signal: AbortSignal.timeout(3000) });
    const policy = await response.json();
    return response.status === 200 && policy.operatedProduct === null && policy.operator?.name === name &&
      policy.service?.paidCreditsEnabled === true && policy.service?.directPaidEntryEnabled === false &&
      policy.service?.anyPayoutsEnabled === false;
  }, INVOICE.name)).toBe(true);
  await expect(game.locator('#manageAddressButton')).toBeHidden();
  await expect(game.locator('#smirkLoginBtn')).toBeVisible();
  return game;
}

async function quiet(context: BrowserContext, expectedPages: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 1000));
  expect(invoicePages.get(context)?.opened === expectedPages &&
    !context.pages().some(page => page.url().includes('#approval/'))).toBe(true);
}

export async function createInvoice(context: BrowserContext, game: Page, linked: boolean): Promise<void> {
  noteStep('Actual local credits checkout');
  const observed = { opened: 0 };
  invoicePages.set(context, observed);
  context.on('page', () => { observed.opened = Math.min(999, observed.opened + 1); });
  await game.locator('#startButton').click();
  await expect(game.locator('#entryChoiceOverlay')).toBeVisible();
  await game.locator('#ecBuy').click();
  await game.locator(`input[name="credit-package"][value="${INVOICE.packageId}"]`).check();
  await game.locator('#buy-credits-btn').click();
  await expect(game.getByRole('heading', { name: 'Review paid-play disclosures', exact: true })).toBeVisible();
  for (const id of ['commerceAge', 'commerceTerms', 'commerceRisk']) await game.locator(`#${id}`).check();
  await game.getByRole('button', { name: 'Acknowledge and continue', exact: true }).click();
  await expect(game.locator('#payment-details')).toBeVisible();
  await game.waitForFunction(() => Boolean(SocketHandlers._activePaymentData?.paymentId));
  expect(await game.evaluate(({ expected, linked }) => {
    const invoice = SocketHandlers._activePaymentData;
    const valid = invoice.asset === 'wow' && invoice.network === 'mainnet' &&
      invoice.humanAmount === expected.human && String(invoice.amount) === expected.atomic &&
      invoice.address === expected.address && invoice.memo === expected.memo &&
      String(invoice.ownerUserId) === String(SocketHandlers._sessionUserId) &&
      invoice.paymentType === 'credits_package' && invoice.productId === expected.packageId &&
      SmirkAuth._isLinked === linked && new Date(invoice.expiresAt).getTime() > Date.now() &&
      (document.querySelector('#payment-address') as HTMLInputElement)?.value === invoice.address &&
      document.querySelector('#payment-amount')?.textContent?.includes(expected.human);
    if (valid) sessionStorage.setItem('fixture-invoice', JSON.stringify([
      String(invoice.paymentId), String(invoice.ownerUserId), String(invoice.amount), invoice.address, invoice.memo, new Date(invoice.expiresAt).toISOString(),
    ]));
    return Boolean(valid);
  }, { expected: INVOICE, linked })).toBe(true);
  if (linked) await expect(game.locator('#smirkPayButton')).toBeVisible();
  else await expect(game.locator('#smirkPayButton')).toHaveCount(0);
  await quiet(context, 0);
}

export async function denyInvoice(context: BrowserContext, game: Page, password: string): Promise<void> {
  noteStep('Exact released WOW invoice denial');
  const existing = new Set(context.pages());
  const pending = context.waitForEvent('page', { timeout: 20_000, predicate: page => !existing.has(page) });
  await game.locator('#smirkPayButton').click();
  const popup = await pending;
  await popup.waitForURL(url => url.hash.startsWith('#approval/'), { timeout: 20_000 });
  const unlock = popup.getByTestId('lockscreen-password-input');
  await Promise.race([unlock.waitFor(), popup.getByRole('button', { name: 'Deny', exact: true }).waitFor()]);
  if (await unlock.isVisible()) {
    await unlock.fill(password); await popup.getByRole('button', { name: 'Unlock', exact: true }).click();
  }
  await expect(popup.getByRole('heading', { name: 'Send WOW?', exact: true })).toBeVisible();
  await expect(popup.getByText(process.env.FUNDLESS_ORIGIN_URL!, { exact: true })).toBeVisible();
  await expect(popup.getByText(`${INVOICE.human} WOW`, { exact: true })).toBeVisible();
  await expect(popup.getByText(INVOICE.address, { exact: true })).toBeVisible();
  await expect(popup.getByText('Memo', { exact: true })).toBeVisible();
  await expect(popup.getByText(INVOICE.memo, { exact: true })).toBeVisible();
  // There is deliberately no payment approval branch in this child.
  await popup.getByRole('button', { name: 'Deny', exact: true }).click();
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(game.locator('#payment-status')).toHaveText('Smirk payment cancelled. No automatic retry will be made.');
  await expect(game.locator('#smirkPayButton')).toBeDisabled();
  await quiet(context, 1);
  const restored = async () => {
    await game.waitForFunction(() => (window as any).socket?.connected && typeof SmirkAuth !== 'undefined' && SmirkAuth._isLinked === true &&
      Boolean(SocketHandlers._activePaymentData?.paymentId));
    expect(await game.evaluate(() => {
      const invoice = SocketHandlers._activePaymentData;
      const same = JSON.stringify([String(invoice.paymentId), String(invoice.ownerUserId), String(invoice.amount), invoice.address, invoice.memo, new Date(invoice.expiresAt).toISOString()]) === sessionStorage.getItem('fixture-invoice');
      const attempts = JSON.parse(localStorage.getItem('wowngeon_smirk_attempts_v1') || '[]');
      return same && String(invoice.ownerUserId) === String(SocketHandlers._sessionUserId) &&
        (document.querySelector('#payment-address') as HTMLInputElement)?.value === invoice.address &&
        document.querySelector('#payment-amount')?.textContent?.includes(invoice.humanAmount) &&
        attempts.length === 1 && attempts[0].paymentId === String(invoice.paymentId) && attempts[0].state === 'cancelled';
    })).toBe(true);
    await expect(game.locator('#smirkPayButton')).toHaveCount(0);
    await expect(game.locator('#payment-status')).toHaveText('Smirk payment cancelled. No automatic retry will be made.');
    await quiet(context, 1);
  };
  noteStep('Pending denied invoice reload');
  await game.reload(); await restored();
  noteStep('Pending denied invoice reconnect');
  await game.evaluate(() => (window as any).socket.disconnect());
  await game.waitForFunction(() => !(window as any).socket.connected);
  await game.evaluate(() => (window as any).socket.connect());
  await restored();
}
