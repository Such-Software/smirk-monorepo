import { atViewport } from './at-viewport';
import { registerNativeThemeCases } from './native-theme-cases';
import {registerWalletGateCases} from './wallet-gate-cases';
import { test, expect, type Page, type Route } from '@playwright/test';
import { build, type Metafile } from 'esbuild';
import { closedPrivateNativeModule } from '../fixtures/closed-private-native-module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'test-results', 'onboarding-server-harness');
const pageFile = join(outDir, 'index.html');
const root = join(here, '../../..');
let bundleGraph: Metafile;
const DEFAULT = 'https://api.smirk.cash/api/v1';
const COMMUNITY = 'https://api.moon.vote/api/v1';
const caps = {
  contract_version: 1, chains: { btc: { enabled: true }, wow: { enabled: true } },
  features: { nostr_relay: false }, restore: { policy: 'create-only' },
};

test.beforeAll(async () => {
  mkdirSync(outDir, { recursive: true });
  const bundle = await build({
    entryPoints: [join(here, 'onboarding-server-harness.tsx')], bundle: true,
    format: 'iife', platform: 'browser', target: 'es2020', jsx: 'automatic', jsxImportSource: 'preact',
    outfile: join(outDir, 'harness.js'), logLevel: 'silent', metafile: true,
    plugins: [closedPrivateNativeModule(root)],
  });
  bundleGraph = bundle.metafile!;
  writeFileSync(join(outDir, 'popup.css'), readFileSync(join(here, '../../extension/src/popup/styles.css')));
  writeFileSync(pageFile, '<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="popup.css"></head><body><div id="root" style="height:100%;overflow:auto"></div><script src="harness.js"></script></body></html>');
});

test('onboarding bundle keeps native product admission closed without unresolved private imports', () => {
  const inputs = Object.keys(bundleGraph.inputs);
  expect(inputs.some(path => path.endsWith('/native-swap-product-loader.ts'))).toBe(true);
  expect(inputs.some(path => path.endsWith(':native-product-disabled'))).toBe(true);
  expect(inputs.some(path => path.endsWith('/core/dist/index.js'))).toBe(true);
  for (const output of Object.values(bundleGraph.outputs))
    expect(output.imports.filter(entry => entry.path.startsWith('@smirk/internal/'))).toEqual([]);
});

async function open(page: Page, query = '') {
  const requests: string[] = [];
  await page.route(/^https?:/, async route => {
    requests.push(`${route.request().method()} ${route.request().url()}`);
    if (route.request().method() !== 'GET' || !route.request().url().endsWith('/capabilities')) {
      await route.abort(); return;
    }
    await route.fulfill({ json: caps, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.goto(pathToFileURL(pageFile).href + query);
  await expect(page.getByTestId('onboarding-server-choice')).toBeVisible();
  return requests;
}

async function chooseCommunity(page: Page) {
  await page.getByTestId('onboarding-choose-backend').click();
  await page.getByTestId('backend-community-toggle').click();
  await page.getByTestId('backend-community-choice').filter({ hasText: 'moon.vote' }).click();
}

for (const viewport of [{ width: 380, height: 600 }, { width: 1018, height: 723 }]) {
  atViewport(viewport, `server choices before Create and Import at ${viewport.width}px, community browsing is network-free`, async ({ page }) => {
    const requests = await open(page);
    await expect(page.getByTestId('onboarding-selected-server')).toContainText(DEFAULT);
    await expect(page.getByTestId('onboarding-create-btn')).toBeInViewport();
    await expect(page.getByTestId('onboarding-import-btn')).toBeInViewport();
    await page.getByTestId('onboarding-choose-backend').click();
    await expect(page.getByTestId('backend-community-list')).toHaveCount(0);
    await page.getByTestId('backend-community-toggle').click();
    await page.getByTestId('backend-community-choice').filter({ hasText: 'moon.vote' }).click();
    await expect(page.getByTestId('backend-url-input')).toHaveValue(COMMUNITY);
    expect(requests).toEqual([]);
    expect(await page.evaluate(() => window.__onboardingActions)).toEqual([]);
    await page.getByTestId('backend-connect-btn').click();
    await expect(page.getByTestId('backend-use-btn')).toBeEnabled();
    await expect(page.getByTestId('backend-restore-warning')).toBeVisible();
    expect(requests).toEqual([`GET ${COMMUNITY}/capabilities`]);
    expect(await page.evaluate(() => window.__onboardingActions)).toEqual([]);
    await page.getByTestId('backend-use-btn').click();
    await expect(page.getByTestId('onboarding-selected-server')).toContainText(COMMUNITY);
    await page.getByTestId('onboarding-import-btn').click();
    await expect(page.getByTestId('backend-restore-warning')).toBeVisible();
    expect(await page.evaluate(() => window.__onboardingActions)).toEqual([`use:${COMMUNITY}`, `begin:${COMMUNITY}`]);
    expect(requests).toEqual([`GET ${COMMUNITY}/capabilities`]);
    expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('unavailable local settings prevent onboarding; explicit retry stays network-free', async ({ page }) => {
  const requests = await open(page, '?unresolved');
  for (const id of ['onboarding-create-btn', 'onboarding-import-btn', 'onboarding-choose-backend']) await expect(page.getByTestId(id)).toBeDisabled();
  await expect(page.getByTestId('onboarding-server-error')).toBeVisible();
  await page.getByTestId('onboarding-server-retry').click();
  await expect(page.getByTestId('onboarding-create-btn')).toBeEnabled();
  await page.getByTestId('onboarding-create-btn').click();
  expect(await page.evaluate(() => window.__onboardingActions)).toEqual(['retry-local-settings', `create:${DEFAULT}`]);
  expect(requests).toEqual([]);
});

test('server choice stays locked during wallet setup or pending payment', async ({ page }) => {
  const requests = await open(page, '?locked');
  await expect(page.getByTestId('onboarding-server-locked')).toBeVisible();
  await expect(page.getByTestId('onboarding-choose-backend')).toBeDisabled();
  expect(requests).toEqual([]);
});

test('failed persistence retains the current server and reports the failure', async ({ page }) => {
  await open(page, '?write-failure');
  await chooseCommunity(page);
  await page.getByTestId('backend-connect-btn').click();
  await page.getByTestId('backend-use-btn').click();
  await expect(page.getByRole('alert')).toContainText('could not be saved');
  await expect(page.getByTestId('backend-current')).toContainText(DEFAULT);
  expect(await page.evaluate(() => window.__onboardingActions)).toEqual([]);
});

test('an edited URL cancels a pending check and cannot use its stale result', async ({ page }) => {
  await open(page);
  await chooseCommunity(page);
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  await page.route(`${COMMUNITY}/capabilities`, async (route: Route) => {
    entered(); await waiting;
    await route.fulfill({ json: caps, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.getByTestId('backend-connect-btn').click();
  await started;
  await page.getByTestId('backend-url-input').fill('http://localhost:8080');
  const received = page.waitForResponse(`${COMMUNITY}/capabilities`);
  finish();
  await received;
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByTestId('backend-connect-btn')).toBeEnabled();
  await expect(page.getByTestId('backend-use-btn')).toHaveCount(0);
  await page.getByTestId('backend-connect-btn').click();
  await expect(page.getByTestId('backend-use-btn')).toBeEnabled();
  await page.getByTestId('backend-use-btn').click();
  await expect(page.getByTestId('onboarding-selected-server')).toContainText('http://localhost:8080/api/v1');
  expect(await page.evaluate(() => window.__onboardingActions)).toEqual(['use:http://localhost:8080/api/v1']);
});

test('editing a successful check removes permission to use the old result', async ({ page }) => {
  await open(page);
  await chooseCommunity(page);
  await page.getByTestId('backend-connect-btn').click();
  await expect(page.getByTestId('backend-use-btn')).toBeEnabled();
  await page.getByTestId('backend-url-input').fill('https://selfhost.example');
  await expect(page.getByTestId('backend-use-btn')).toHaveCount(0);
  await page.getByTestId('backend-connect-btn').click();
  await page.getByTestId('backend-use-btn').click();
  await page.getByTestId('onboarding-create-btn').click();
  expect(await page.evaluate(() => window.__onboardingActions)).toEqual(['use:https://selfhost.example/api/v1', 'create:https://selfhost.example/api/v1']);
});

registerWalletGateCases();

registerNativeThemeCases();

for (const viewport of [{width: 320, height: 560}, {width: 380, height: 600}, {width: 1018, height: 723}]) {
  atViewport(viewport, `import checks the selected server before words at ${viewport.width}px`, async ({ page }) => {
    const requests = await open(page, '?policy-failure');
    await chooseCommunity(page);
    await page.getByTestId('backend-connect-btn').click();
    await page.getByTestId('backend-use-btn').click();
    await page.getByTestId('onboarding-import-btn').click();
    const notice = page.getByTestId('onboarding-policy');
    await expect(notice.getByRole('alert')).toContainText('api.moon.vote');
    await expect(page.getByTestId('onboarding-import-warning-continue')).toHaveCount(0);
    await expect(page.getByTestId('onboarding-import-word-0')).toHaveCount(0);
    const retry = page.getByTestId('onboarding-retry-policy');
    await expect(retry).toBeInViewport();
    await retry.click();
    await expect(notice.getByRole('status')).toContainText('api.moon.vote');
    await expect(retry).toHaveCount(0);
    expect(await notice.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(requests).toEqual([`GET ${COMMUNITY}/capabilities`]);
    expect(await page.evaluate(() => window.__onboardingActions)).toEqual([`use:${COMMUNITY}`, `begin:${COMMUNITY}`, 'retry']);
  });

  atViewport(viewport, `phrase sizes fit at ${viewport.width}px`, async ({page}) => {
    const start = () => page.goto(pathToFileURL(pageFile).href + '?phrase');
    const fits = async () => {
      const overflow = await page.locator('main').evaluate(el => [
        el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth,
      ]);
      expect.soft(overflow).toEqual([0, 0]);
    };
    await page.goto(pathToFileURL(pageFile).href + '?phrase&policy-failure');
    const size = page.getByTestId('phrase-size');
    await expect(size).toHaveValue('12');
    await size.selectOption('24');
    await page.getByTestId('onboarding-create-btn').click();
    await expect(page.getByTestId('onboarding-create-seed-word-11')).toBeVisible();
    await expect(page.getByTestId('onboarding-create-backed-up-continue')).toHaveCount(0);
    await fits();
    await page.getByTestId('phrase-next').click();
    await expect(page.getByTestId('onboarding-create-seed-word-23')).toBeVisible();
    await expect(page.getByTestId('onboarding-create-backed-up-continue')).toBeDisabled();
    await fits();

    await page.getByRole('checkbox').check();
    await page.getByTestId('onboarding-create-backed-up-continue').click();
    const challenge = page.locator('[data-testid^="onboarding-verify-word-"]');
    await expect(challenge).toHaveCount(3);
    const indices = await challenge.evaluateAll(inputs => inputs.map(input => Number(input.getAttribute('data-testid')!.split('-').pop())));
    expect(indices.some(index => index < 12)).toBe(true);
    expect(indices.some(index => index >= 12)).toBe(true);
    await fits();

    // Autofill can dispatch several input events in the same turn.
    await challenge.evaluateAll(inputs => {
      for (const input of inputs) {
        (input as HTMLInputElement).value = 'practice';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await page.getByTestId('onboarding-create-continue').click();
    await expect(page.getByTestId('onboarding-password-input')).toBeVisible();

    // An unresolved registration gate cannot submit, including via Enter.
    const password = page.getByTestId('onboarding-password-input');
    const confirm = page.getByTestId('onboarding-password-confirm-input');
    await password.fill('test-only');
    await confirm.fill('test-only');
    await confirm.press('Enter');
    await expect(page.getByTestId('onboarding-set-password-submit')).toHaveCount(0);
    await expect(page.getByTestId('onboarding-retry-policy')).toBeVisible();
    await page.getByTestId('onboarding-retry-policy').click();
    await confirm.press('Enter');
    await expect(page.getByTestId('onboarding-policy').getByRole('status')).toBeVisible();
    await expect(password).toHaveValue('test-only');
    expect(await page.evaluate(() => window.__onboardingActions)).toEqual(['retry']);

    // Public all-zero BIP39 test vectors. No mnemonic leaves the browser.
    for (const length of [12, 24]) {
      await start();
      await page.getByTestId('onboarding-import-btn').click();
      await page.getByTestId('onboarding-import-warning-continue').click();
      await page.getByTestId('onboarding-import-word-0').evaluate((el, n) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', 'abandon '.repeat(n - 1) + (n === 12 ? 'about' : 'art'));
        // Firefox ignores the constructor's clipboardData on synthetic paste.
        const paste = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(paste, 'clipboardData', { value: clipboardData });
        el.dispatchEvent(paste);
      }, length);
      await expect(size).toHaveValue(String(length));
      await fits();
      await page.getByTestId('onboarding-import-continue').click();
      if (length === 24) {
        await expect(page.getByTestId('onboarding-import-word-23')).toHaveValue('art');
        await fits();
        await page.getByTestId('onboarding-import-continue').click();
      }
      await expect(page.getByTestId('import-restore-step')).toBeVisible();
    }
  });
}
