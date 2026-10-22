import { expect, type BrowserContext, type Page } from '@playwright/test';
import { test as base } from '../fixtures/private-test';
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { LocalSwapHarness } from './harness';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '../test-results/local-swaps-harness');
const pageUrl = pathToFileURL(join(out, 'index.html')).href;
const offer = '56'.repeat(28), bid = '78'.repeat(28);
const test = base.extend<{ localPage: Page }>({
  localPage: async ({ browser }, use) => {
    const context: BrowserContext = await browser.newContext({ serviceWorkers: 'block' });
    let http = 0, ws = 0;
    try {
      // Installed before ANY page. Nothing is forwarded, including positive controls.
      await context.route(/^https?:/, async route => { http++; await route.abort('blockedbyclient'); });
      await context.routeWebSocket(/.*/, socket => { ws++; socket.close(); });
      const canary = await context.newPage();
      await canary.evaluate(async () => {
        await fetch('https://local-swap-canary.invalid/denied').catch(() => undefined);
        await new Promise<void>(resolve => {
          const socket = new WebSocket('wss://local-swap-canary.invalid/denied');
          socket.onclose = () => resolve(); socket.onerror = () => resolve();
        });
      });
      await expect.poll(() => http).toBe(1);
      await expect.poll(() => ws).toBe(1);
      await canary.close();
      const baseline = { http, ws };
      const page = await context.newPage();
      try { await use(page); }
      finally { expect({ http, ws }, 'the app window must not attempt HTTP or WebSocket traffic').toEqual(baseline); }
    } finally { await context.close(); }
  },
});

test.beforeAll(async () => {
  mkdirSync(out, { recursive: true });
  await build({ entryPoints: [join(here, 'harness.tsx')], bundle: true, format: 'iife', platform: 'browser', target: 'es2022',
    jsx: 'automatic', jsxImportSource: 'preact', outfile: join(out, 'harness.js'), logLevel: 'silent' });
  writeFileSync(join(out, 'popup.css'), readFileSync(join(here, '../../extension/src/popup/styles.css')));
  writeFileSync(join(out, 'index.html'), '<!doctype html><html lang="en"><head><meta charset="UTF-8"><link rel="stylesheet" href="popup.css"></head><body><div id="root"></div><script src="harness.js"></script></body></html>');
});
async function boot(page: Page, query = '') {
  await page.goto(pageUrl + query);
  await page.waitForFunction(() => window.__localSwapMounted);
}
async function calls(page: Page, command?: string) {
  return page.evaluate(name => window.__localSwapHarness.calls().filter(call => !name || call.command === name), command);
}
async function control(page: Page, method: 'next', value: Parameters<LocalSwapHarness['next']>[0]): Promise<void>;
async function control(page: Page, method: 'scope', value: Parameters<LocalSwapHarness['scope']>[0]): Promise<void>;
async function control(page: Page, method: 'report', value: Parameters<LocalSwapHarness['report']>[0]): Promise<void>;
async function control(page: Page, method: 'lock', value: boolean): Promise<void>;
async function control(page: Page, method: 'release' | 'restart'): Promise<void>;
async function control(page: Page, method: keyof Omit<LocalSwapHarness, 'calls'>, value?: unknown) {
  await page.evaluate(({ method, value }) => {
    const harness = window.__localSwapHarness;
    if (method === 'next') harness.next(value as Parameters<LocalSwapHarness['next']>[0]);
    else if (method === 'scope') harness.scope(value as Parameters<LocalSwapHarness['scope']>[0]);
    else if (method === 'report') harness.report(value as Parameters<LocalSwapHarness['report']>[0]);
    else if (method === 'lock') harness.lock(value as boolean);
    else if (method === 'release') harness.release();
    else if (method === 'restart') harness.restart();
  }, { method, value });
}
const open = async (page: Page) => {
  await page.getByText('Peer-to-peer', { exact: true }).click();
  await expect(page.getByTestId('local-swap-review')).toBeVisible();
};
const authorize = async (page: Page) => {
  await page.getByTestId('local-swap-consent').check();
  await page.getByTestId('local-swap-authorize').click();
};

test('unavailable native capability neither opens a case nor changes other provider availability', async ({ localPage: page }) => {
  await boot(page, '?unavailable');
  await expect(page.getByTestId('local-swap-control')).toHaveCount(0);
  expect((await calls(page)).map(call => call.command)).toEqual(['smirk_local_swap_available']);
  await expect(page.getByText('Trocador', { exact: true })).toBeVisible();
});

test('maker publication and exact bid acceptance need separate live consent through the real bridge', async ({ localPage: page }) => {
  await boot(page);
  expect(await calls(page, 'smirk_local_swap_open')).toHaveLength(0);
  await open(page);
  await expect(page.getByTestId('local-swap-selected-fees')).toContainText('500 LTC atomic units/kB');
  await expect(page.getByTestId('local-swap-selected-fees')).toContainText('500000 WOW atomic units/kB');
  await expect(page.getByTestId('local-swap-authorize')).toBeDisabled();
  await authorize(page);
  await expect(page.getByTestId('local-swap-offer')).toContainText(offer);
  await expect(page.getByTestId('local-swap-consent')).not.toBeChecked();
  await page.getByTestId('local-swap-identifier').fill(bid);
  await expect(page.getByTestId('local-swap-authorize')).toBeDisabled();
  await page.getByTestId('local-swap-consent').check();
  await page.getByTestId('local-swap-identifier').fill('90'.repeat(28));
  await expect(page.getByTestId('local-swap-consent')).not.toBeChecked();
  await expect(page.getByTestId('local-swap-authorize')).toBeDisabled();
  await page.getByTestId('local-swap-identifier').fill(bid);
  await authorize(page);
  await expect(page.getByTestId('local-swap-bid')).toContainText(bid);
  await page.getByTestId('local-swap-refresh').click();
  await expect(page.getByTestId('local-swap-observation')).toContainText('Last checked locally:');
  const observation = await page.getByTestId('local-swap-observation').innerText();
  const commands = await calls(page, 'smirk_local_swap_command');
  expect(commands.map(call => call.args)).toEqual([
    { binding: { caseId: '12'.repeat(32), reviewId: '34'.repeat(32) }, operation: 'publish' },
    { binding: { caseId: '12'.repeat(32), reviewId: '34'.repeat(32) }, operation: 'accept', id: bid },
  ]);
  await page.getByTestId('local-swap-close').click();
  await open(page);
  await expect(page.getByTestId('local-swap-bid')).toContainText(bid);
  await expect(page.getByTestId('local-swap-observation')).toHaveText(observation);
  await page.getByTestId('local-swap-close').click(); await control(page, 'restart'); await open(page);
  await expect(page.getByTestId('local-swap-observation')).toContainText('No checked peer observation');
  expect(await calls(page, 'smirk_local_swap_command')).toHaveLength(commands.length);
});

test('taker sends only the reviewed exact offer and terminal peer reports remain unverified', async ({ localPage: page }) => {
  await boot(page, '?side=taker'); await open(page);
  await page.getByTestId('local-swap-identifier').fill(offer); await authorize(page);
  await expect(page.getByTestId('local-swap-bid')).toContainText(bid);
  expect((await calls(page, 'smirk_local_swap_command'))[0]?.args?.id).toBe(offer);
  for (const report of ['settled', 'refunded', 'compensated'] as const) {
    await control(page, 'report', report);
    await page.getByTestId('local-swap-refresh').click();
    await expect(page.getByTestId('local-swap-progress')).toContainText('peer reports');
  }
  await control(page, 'report', 'settled'); await page.getByTestId('local-swap-refresh').click();
  await expect(page.getByTestId('local-swap-progress')).toContainText('Independent confirmation and balance reconciliation are pending');
  await expect(page.getByTestId('local-swap-observation')).toContainText('Peer-reported stage: Protocol completed');
});

test('an unknown take remains quarantined after close and recovery-only reopen without guessing a bid', async ({ localPage: page }) => {
  await boot(page, '?side=taker'); await open(page);
  await page.getByTestId('local-swap-identifier').fill(offer); await control(page, 'next', 'refuse'); await authorize(page);
  await expect(page.getByTestId('local-swap-error')).toBeVisible();
  await expect(page.getByTestId('local-swap-authorize')).toBeDisabled();
  await expect(page.getByTestId('local-swap-refresh')).toBeDisabled();
  await expect(page.getByTestId('local-swap-unknown-bid')).toBeVisible();
  expect(await calls(page, 'smirk_local_swap_refresh')).toHaveLength(0);
  await page.getByTestId('local-swap-close').click(); await control(page, 'restart'); await open(page);
  await expect(page.getByTestId('local-swap-recovery')).toBeVisible();
  await expect(page.getByTestId('local-swap-review')).toContainText('12'.repeat(32));
  await expect(page.getByTestId('local-swap-authorize')).toBeDisabled();
  await expect(page.getByTestId('local-swap-refresh')).toBeDisabled();
  await expect(page.getByTestId('local-swap-unknown-bid')).toBeVisible();
  expect(await calls(page, 'smirk_local_swap_refresh')).toHaveLength(0);
  expect(await calls(page, 'smirk_local_swap_command')).toHaveLength(1);
  await expect(page.getByTestId('local-swap-bid')).toHaveCount(0);
});

for (const replacement of ['wallet', 'backend', 'same'] as const) test(`late command reply cannot replace ${replacement} owner or its consent`, async ({ localPage: page }) => {
  await boot(page); await open(page); await control(page, 'next', 'hold'); await authorize(page);
  await page.waitForFunction(() => window.__localSwapHarness.pendingReply());
  await control(page, 'scope', replacement);
  await expect(page.getByTestId('local-swap-review')).toContainText('ab'.repeat(32));
  await control(page, 'release');
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByTestId('local-swap-review')).toContainText('ab'.repeat(32));
  await expect(page.getByTestId('local-swap-consent')).not.toBeChecked();
  expect(await calls(page, 'smirk_local_swap_command')).toHaveLength(1);
});

test('failed manual refresh keeps last-known report; lock unmounts and never refreshes in the background', async ({ localPage: page }) => {
  await boot(page, '?side=taker'); await open(page);
  await page.getByTestId('local-swap-identifier').fill(offer); await authorize(page);
  await control(page, 'report', 'settled'); await page.getByTestId('local-swap-refresh').click();
  await expect(page.getByTestId('local-swap-progress')).toContainText('peer reports settlement');
  const lastChecked = await page.getByTestId('local-swap-observation').innerText();
  await control(page, 'next', 'refuse'); await page.getByTestId('local-swap-refresh').click();
  await expect(page.getByTestId('local-swap-error')).toBeVisible();
  await expect(page.getByTestId('local-swap-progress')).toContainText('peer reports settlement');
  await expect(page.getByTestId('local-swap-progress')).toContainText('Last known report:');
  await expect(page.getByTestId('local-swap-observation')).toHaveText(lastChecked);
  const before = await calls(page);
  await control(page, 'lock', true); await expect(page.getByTestId('fixture-locked')).toBeVisible();
  await page.waitForTimeout(1200); // Cross the component's one-second expiry-clock interval.
  expect(await calls(page)).toEqual(before);
  await control(page, 'lock', false); await open(page);
  await expect(page.getByTestId('local-swap-bid')).toContainText(bid);
  expect(await calls(page, 'smirk_local_swap_command')).toHaveLength(1);
});

for (const operation of ['open', 'refresh'] as const) test(`late ${operation} reply cannot replace the reopened wallet review`, async ({ localPage: page }) => {
  await boot(page, '?side=taker');
  if (operation === 'refresh') {
    await open(page); await page.getByTestId('local-swap-identifier').fill(offer); await authorize(page);
    await expect(page.getByTestId('local-swap-bid')).toContainText(bid);
  }
  await control(page, 'next', 'hold');
  if (operation === 'open') await page.getByTestId('swap-provider-p2p_nostr').click();
  else await page.getByTestId('local-swap-refresh').click();
  await page.waitForFunction(() => window.__localSwapHarness.pendingReply());
  await control(page, 'scope', 'wallet');
  await expect(page.getByTestId('local-swap-review')).toContainText('ab'.repeat(32));
  await control(page, 'release');
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByTestId('local-swap-review')).toContainText('public-fixture-other-wallet');
  await expect(page.getByTestId('local-swap-review')).toContainText('ab'.repeat(32));
  expect(await calls(page, 'smirk_local_swap_command')).toHaveLength(operation === 'open' ? 0 : 1);
});
