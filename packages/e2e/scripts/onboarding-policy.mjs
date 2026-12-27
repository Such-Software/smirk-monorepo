// No credentials or recovery words. A dead proxy backs up route interception.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { assertPrivateCapture, failureSite } from '../capture-policy.mjs';

assertPrivateCapture();
const ext = resolve(process.env.EXTENSION_DIST || fileURLToPath(new URL('../../extension/dist', import.meta.url)));
const profile = await mkdtemp(join(tmpdir(), 'smirk-policy-'));
let ctx;
try {
  ctx = await chromium.launchPersistentContext(profile, {
    executablePath: chromium.executablePath(), headless: true, viewport: { width: 380, height: 600 },
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext,
      '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=<-loopback>', '--disable-background-networking'],
  });
  const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
  const first = Promise.withResolvers();
  const retry = Promise.withResolvers();
  let reads = 0, unexpected = 0, errors = 0;
  await ctx.route(/^https?:/, async route => {
    const request = route.request();
    if (request.method() !== 'GET' || request.url() !== 'https://api.smirk.cash/api/v1/capabilities'
      || request.postDataBuffer() !== null || Object.keys(await request.allHeaders())
        .some(name => /^(authorization|cookie|x-api-key)$/i.test(name))) {
      unexpected++;
      return route.abort();
    }
    const headers = { 'access-control-allow-origin': '*' };
    switch (++reads) {
      case 1: await first.promise; return route.abort('namenotresolved');
      case 2: return route.fulfill({ status: 503, headers, json: {} });
      case 3: return route.abort('timedout');
      case 4: return route.fulfill({ headers, json: { unexpected: true } });
      case 5:
        await retry.promise;
        return route.fulfill({ headers, json: {
          contract_version: 1, chains: { btc: { enabled: true } }, features: {},
          registration: { invite_required: true, pow_required: true, payment_required: false },
        } });
      default: return route.abort();
    }
  });
  const page = await ctx.newPage();
  page.on('pageerror', () => { errors++; });
  await page.goto(new URL('popup.html?ctx=popup', worker.url()).href);
  const start = page.getByTestId('onboarding-import-btn');
  const policy = page.getByTestId('onboarding-policy');
  const check = page.getByTestId('onboarding-retry-policy');
  const next = page.getByTestId('onboarding-import-warning-continue');
  await expect(start).toBeEnabled();
  assert.equal(reads, 0);
  await start.click();
  await expect.poll(() => reads).toBe(1);
  await expect(policy.getByRole('status')).toContainText('api.smirk.cash');
  await expect(check).toHaveCount(0);
  await expect(next).toHaveCount(0);
  first.resolve();
  await expect(policy.getByRole('alert')).toContainText('api.smirk.cash', { timeout: 20000 });
  assert.equal(reads, 4);
  await expect(next).toHaveCount(0);
  await check.click();
  await expect.poll(() => reads).toBe(5);
  await expect(policy.getByRole('status')).toBeVisible();
  await expect(check).toHaveCount(0);
  retry.resolve();
  await expect(next).toBeEnabled();
  await expect(policy).toHaveCount(0);
  await expect(page.getByTestId('onboarding-import-word-0')).toHaveCount(0);
  assert.deepEqual({ reads, unexpected, errors }, { reads: 5, unexpected: 0, errors: 0 });
  console.log('Packaged Import passed delay, DNS failure, 503, timeout, invalid policy and same-server retry.');
} catch (error) {
  console.error('Packaged onboarding failed at', failureSite(error) ?? 'setup');
  process.exitCode = 1;
} finally {
  await ctx?.close();
  await rm(profile, { recursive: true, force: true });
}
