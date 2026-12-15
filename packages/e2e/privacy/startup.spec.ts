import { openServerPicker } from '../fixtures/onboarding-server.js';
import { mkdtempSync, chmodSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '../fixtures/startup-privacy';

// Bounded Chromium HTTP/CONNECT/WebSocket coverage. This is neither a packet
// capture nor a released desktop/native transport or privacy score claim.
test('real install worker, install tab and popup stay offline before server choice', async ({ startup }) => {
  await startup.installTab();
  const popup = await startup.popup();
  await expect(popup.getByTestId('onboarding-create-btn')).toBeVisible();
  await popup.waitForTimeout(5000);
  startup.assertNetwork();
});

test('cold Create handoff opens a welcome tab without a network request', async ({ startup }) => {
  const install = await startup.installTab();
  await install.close();
  const popup = await startup.popup();
  const opened = startup.context.waitForEvent('page');
  await popup.getByTestId('onboarding-create-btn').click();
  const tab = await opened;
  await expect(tab).toHaveURL(/ctx=tab/);
  await expect(tab.getByTestId('onboarding-create-btn')).toBeVisible();
  await tab.waitForTimeout(5000);
  startup.assertNetwork();
});

test('community reveal, prefill and Use stay offline; explicit Check requests only that candidate', async ({ startup }) => {
  const page = await startup.installTab();
  await openServerPicker(page);
  await page.getByTestId('backend-community-toggle').click();
  await page.getByTestId('backend-community-choice').filter({ hasText: 'moon.vote' }).click();
  await expect(page.getByTestId('backend-url-input')).toHaveValue('https://api.moon.vote/api/v1');
  await page.waitForTimeout(1000);
  startup.assertNetwork();
  await page.getByTestId('backend-url-input').fill('https://self-host.startup-canary.invalid/api/v1');
  await page.waitForTimeout(1000);
  startup.assertNetwork();
  await page.getByTestId('backend-community-choice').filter({ hasText: 'moon.vote' }).click();
  startup.permitCapabilities('https://api.moon.vote/api/v1/capabilities');
  await page.getByTestId('backend-connect-btn').click();
  await expect(page.getByTestId('backend-use-btn')).toBeEnabled();
  expect(startup.requests().some(row => row.candidate && row.method === 'GET')).toBe(true);
  await page.getByTestId('backend-use-btn').click();
  await expect(page.getByTestId('onboarding-selected-server')).toContainText('https://api.moon.vote/api/v1');
  await page.waitForTimeout(1000);
  startup.assertNetwork();
});

test('locked browser restart clears entitlement and refuses stale DM polling', async ({ startup }) => {
  await startup.installTab();
  for (const page of startup.context.pages()) await page.close();
  const worker = await startup.worker();
  // Intentionally undecryptable metadata, no seed, signing key or real wallet.
  // The stale cache/watch are public data and cannot authorize an unlock.
  await worker.evaluate(async () => {
    await chrome.storage.session.clear();
    await chrome.storage.local.set({
      smirk_keystore_v1: { version: 1, encryptedMnemonic: 'invalid-public-fixture', salt: '00'.repeat(16),
        iterations: 600000, fingerprint: '11'.repeat(32), createdAt: 1 },
      'smirk:dapp:public-cache:v1': { fingerprint: '11'.repeat(32), addresses: {}, publicKeys: {},
        backendUrl: 'https://locked.startup-canary.invalid/api/v1', unlockedAt: 1 },
      'dm.watch': { npubHex: '22'.repeat(32), fingerprint: '11'.repeat(32),
        backendUrl: 'https://locked.startup-canary.invalid/api/v1', relayUrl: 'wss://locked.startup-canary.invalid' },
    });
    await chrome.alarms.create('dm-poll', { when: Date.now() + 2000 });
  });
  await startup.restart(3000);
  const page = await startup.popup();
  await expect(page.getByTestId('lockscreen-root')).toBeVisible();
  await page.waitForTimeout(5000);
  startup.assertNetwork();
  const restartedWorker = await startup.worker();
  expect(await restartedWorker.evaluate(async () =>
    (await chrome.storage.local.get('smirk:dapp:public-cache:v1'))['smirk:dapp:public-cache:v1'] ?? null,
  )).toBeNull();
  // Startup may re-arm a retained watch before onStartup clears its entitlement.
  // Bring the same synthetic alarm forward to exercise the real pre-beacon
  // guard, without waiting for the ordinary five-minute poll interval.
  await restartedWorker.evaluate(async () => {
    await chrome.alarms.create('dm-poll', { when: Date.now() + 1000 });
  });
  const publicState = () => restartedWorker.evaluate(async () => ({
    watchCleared: (await chrome.storage.local.get('dm.watch'))['dm.watch'] == null,
    cacheCleared: (await chrome.storage.local.get('smirk:dapp:public-cache:v1'))['smirk:dapp:public-cache:v1'] == null,
    alarmCleared: await chrome.alarms.get('dm-poll') == null,
  }));
  await expect.poll(publicState).toEqual({ watchCleared: true, cacheCleared: true, alarmCleared: true });
  startup.assertNetwork();
  const state = await publicState();
  const evidence = mkdtempSync(join(tmpdir(), 'smirk-locked-public-state-'));
  chmodSync(evidence, 0o700);
  writeFileSync(join(evidence, 'lifecycle.json'), JSON.stringify(state) + '\n', { mode: 0o600 });

});
