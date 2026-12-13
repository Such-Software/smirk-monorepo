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
