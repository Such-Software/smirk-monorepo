import { test, expect, type StartupPrivacyBrowser } from '../fixtures/startup-privacy';
import { entropyToMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

const BASE = 'https://127.0.0.1:18443/api/v1';
const CAPS = BASE + '/capabilities';
const chains = Object.fromEntries(['btc', 'ltc', 'xmr', 'wow', 'grin'].map(asset => [asset, { enabled: true }]));
const modern = { contract_version: 1, chains, features: { nostr_relay: false }, restore: {
  policy: 'create-only', planning: { version: 1, deferred_import: true, date_selection: false },
  assets: { xmr: { policy: 'existing-only' }, wow: { policy: 'bounded', max_depth_days: 365 }, grin: { policy: 'unlimited' } },
} };
const legacy = { contract_version: 1, chains, features: { nostr_relay: false }, restore: { policy: 'create-only' } };

async function assertNoWallet(startup: StartupPrivacyBrowser, capabilitiesIntercepts: () => number, expectedRequests = 1) {
  expect(capabilitiesIntercepts(), 'exact consented capabilities count').toBe(expectedRequests);
  const worker = await startup.worker();
  expect(await worker.evaluate(async () => (await chrome.storage.local.get('smirk_keystore_v1')).smirk_keystore_v1 === undefined)).toBe(true);
  startup.assertNetwork();
}

async function enterRestoreReview(startup: StartupPrivacyBrowser, caps: object, status = 200) {
  await startup.installTab();
  const worker = await startup.worker();
  // Public selection only. No keystore, auth/session, address or seed state.
  await worker.evaluate(async url => {
    await chrome.storage.local.set({ smirk_backend_v1: { url, apiStyle: 'flat', chosenAt: 1 } });
    await chrome.storage.session.clear();
  }, BASE);
  for (const page of startup.context.pages()) await page.close();
  await startup.restart();
  const page = await startup.popup();
  await expect(page.getByTestId('onboarding-selected-server')).toContainText(BASE);
  startup.assertNetwork();
  const expectedRequests = status === 503 ? 4 : 1;
  if (status === 503) await startup.permitOnboardingCapabilities(CAPS);
  else startup.permitCapabilities(CAPS);
  let capabilitiesInterceptCount = 0;
  const capabilitiesIntercepts = () => capabilitiesInterceptCount;
  await page.route(CAPS, async route => {
    capabilitiesInterceptCount += 1;
    const req = route.request();
    expect(req.method()).toBe('GET');
    expect(req.postDataBuffer()).toBeNull();
    expect(Object.keys(req.headers()).some(name => /^(authorization|cookie|x-api-key)$/i.test(name))).toBe(false);
    // Fulfilled in memory. No TLS server or proxy upstream is contacted.
    await route.fulfill({ status, json: caps, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.getByTestId('onboarding-import-btn').click();
  if (status === 200) {
    const summary = caps === legacy ? 'import-restore-policy-legacy-warning' : 'import-policy-wow';
    await expect(page.getByTestId(summary)).toBeVisible();
  } else {
    const notice = page.getByTestId('onboarding-policy');
    await expect(notice.getByRole('status')).toContainText('127.0.0.1:18443');
    await expect(page.getByTestId('onboarding-retry-policy')).toHaveCount(0);
    await expect(notice.getByRole('alert')).toContainText('127.0.0.1:18443');
    await assertNoWallet(startup, capabilitiesIntercepts, expectedRequests);
    return { page, capabilitiesIntercepts };
  }
  await page.getByTestId('onboarding-import-warning-continue').click();
  // Published zero-entropy checksum vector, not an owner phrase. Only the
  // local mnemonic validator runs; password submission is never reached.
  const words = entropyToMnemonic(new Uint8Array(16), wordlist).split(' ');
  for (let i = 0; i < words.length; i++) await page.getByTestId(`onboarding-import-word-${i}`).fill(words[i]!);
  await page.getByTestId('onboarding-import-continue').click();
  await expect(page.getByTestId('import-restore-step')).toBeVisible();
  await expect.poll(capabilitiesIntercepts).toBe(expectedRequests);
  await assertNoWallet(startup, capabilitiesIntercepts, expectedRequests);
  return { page, capabilitiesIntercepts };
}

test('packaged restore review enforces advertised per-asset choices locally', async ({ startup }) => {
  const { page, capabilitiesIntercepts } = await enterRestoreReview(startup, modern);
  await expect(page.getByTestId('restore-mode-xmr').locator('option[value="height"]')).toBeDisabled();
  await page.locator('summary').filter({ hasText: 'About scan history' }).click();
  await expect(page.getByTestId('import-policy-wow')).toBeVisible();
  await expect(page.getByTestId('import-policy-wow')).toContainText('365');
  await expect(page.getByTestId('restore-date-unavailable')).toBeVisible();
  await page.getByTestId('restore-mode-wow').selectOption('height');
  for (const value of ['', '-1', '1.5', '1e5', '9007199254740992']) {
    await page.getByTestId('restore-height-wow').fill(value);
    await page.getByTestId('import-restore-continue').click();
    await expect(page.getByTestId('import-restore-error')).toBeVisible();
    await assertNoWallet(startup, capabilitiesIntercepts);
  }
  await page.getByTestId('restore-height-wow').fill('800000');
  await page.getByTestId('restore-mode-grin').selectOption('height');
  await page.getByTestId('restore-genesis-grin').click();
  await expect(page.getByTestId('restore-height-grin')).toHaveValue('0');
  await page.getByTestId('import-restore-continue').click();
  await expect(page.getByTestId('onboarding-password-input')).toBeVisible();
  // Stop before typing a password or clicking the final import button.
  await assertNoWallet(startup, capabilitiesIntercepts);
});

test('packaged legacy policy blocks custom heights and unverified Grin resume', async ({ startup }) => {
  const { page, capabilitiesIntercepts } = await enterRestoreReview(startup, legacy);
  await expect(page.getByTestId('import-restore-legacy-warning')).toBeVisible();
  for (const asset of ['xmr', 'wow', 'grin']) await expect(page.getByTestId(`restore-mode-${asset}`).locator('option[value="height"]')).toBeDisabled();
  await page.getByTestId('import-restore-continue').click();
  await expect(page.getByTestId('import-restore-error')).toBeVisible();
  await page.getByTestId('restore-mode-grin').selectOption('skip');
  await page.getByTestId('import-restore-continue').click();
  await expect(page.getByTestId('onboarding-password-input')).toBeVisible();
  await assertNoWallet(startup, capabilitiesIntercepts);
});

test('packaged unavailable policy stays closed before any wallet creation', async ({ startup }) => {
  const { page, capabilitiesIntercepts } = await enterRestoreReview(startup, { error: 'offline public fixture' }, 503);
  const assertClosed = async () => {
    await expect(page.getByTestId('onboarding-retry-policy')).toBeVisible();
    await expect(page.getByTestId('onboarding-retry-policy')).toBeEnabled();
    await expect(page.getByTestId('onboarding-import-warning-continue')).toHaveCount(0);
    await expect(page.getByTestId('onboarding-import-word-0')).toHaveCount(0);
    await expect(page.locator('[data-testid^="restore-mode-"]')).toHaveCount(0);
    await expect(page.getByTestId('import-restore-continue')).toHaveCount(0);
    await assertNoWallet(startup, capabilitiesIntercepts, 4);
  };
  await assertClosed();
  // Wait longer than the longest automatic retry delay (2400 ms).
  await page.waitForTimeout(3000);
  await assertClosed();
});
