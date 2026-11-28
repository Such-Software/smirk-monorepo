// Run with node --import tsx and two unpacked Chrome builds, oldest first.
// Uses a synthetic saved Trocador order, a new encrypted wallet and an offline relay.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';
import { neventEncode } from 'nostr-tools/nip19';
import { generateMnemonicPhrase } from '../../core/dist/hd.js';
import { createKeystore } from '../../core/dist/keystore.js';
import { DEFAULT_SESSION_STATE } from '../../core/dist/state/session-state.js';
import { assertPrivateCapture } from '../capture-policy.mjs';
import { privacyBrowserArgs, startPrivacyProxy } from '../fixtures/startup-privacy-proxy.ts';

assertPrivateCapture();
const packages = process.argv.slice(2);
if (packages.length !== 2) throw new Error('Provide the previous and candidate unpacked extension directories.');

const base = 'https://127.0.0.1:18443/api/v1';
const relay = 'wss://room.invalid/';
const trade = {
  id: 'fixture-upgrade-local', fromAsset: 'ltc', toAsset: 'btc',
  fromAmountAtomic: '100000000', toAmountEstimateAtomic: '200000',
  depositAddress: 'local-fixture', state: { state: 'pending', reason: 'awaiting_deposit' },
};

function relayFixture() {
  const key = generateSecretKey();
  const sign = (kind, content, tags = []) => finalizeEvent({
    kind, content, tags, created_at: Math.floor(Date.now() / 1000),
  }, key);
  const note = sign(1, 'Synthetic read-feed note');
  const room = sign(40, JSON.stringify({ name: 'Local release room' }));
  const message = sign(42, 'Synthetic room message', [['e', room.id, relay, 'root']]);
  const link = neventEncode({ id: room.id, relays: [relay], kind: 40, author: room.pubkey });
  let writes = 0;
  function accept(socket) {
    if (socket.url() !== relay) return socket.close();
    socket.onMessage(raw => {
      const [command, subscription, ...filters] = JSON.parse(String(raw));
      if (command === 'EVENT') writes++;
      if (command !== 'REQ') return;
      for (const item of [note, room, message]) {
        if (filters.some(filter => filter.kinds?.includes(item.kind))) {
          socket.send(JSON.stringify(['EVENT', subscription, item]));
        }
      }
      socket.send(JSON.stringify(['EOSE', subscription]));
    });
  }
  return { note, message, link, accept, writes: () => writes };
}

async function checkFeedAndRoom(page, fixture) {
  await page.getByTestId('nav-tab-feed').click();
  await page.getByRole('button', { name: 'Manage read feeds' }).click();
  await page.getByPlaceholder('wss://relay.example').fill(relay);
  await page.getByRole('button', { name: 'Add and read' }).click();
  await page.getByText(fixture.note.content, { exact: true }).waitFor();
  await page.getByTestId('nav-tab-swap').click();
  await page.getByTestId('nav-tab-feed').click();
  await page.getByText(fixture.note.content, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Public room', exact: true }).click();
  await page.getByLabel('Room link').fill(fixture.link);
  await page.getByRole('button', { name: 'Join room', exact: true }).click();
  await page.getByRole('heading', { name: 'Local release room' }).waitFor();
  await page.getByText(fixture.message.content, { exact: true }).waitFor();
  assert.equal(fixture.writes(), 0);
}

async function qualify() {
  const password = randomBytes(32).toString('base64url');
  const key = await createKeystore(generateMnemonicPhrase(), password);
  const fixture = relayFixture();
  const proxy = await startPrivacyProxy();
  const dir = await mkdtemp(join(tmpdir(), 'smirk-package-upgrade-'));
  const extension = join(dir, 'extension'), profile = join(dir, 'profile');
  let context, extensionId, stage = 'install';
  try {
    for (const [index, source] of packages.entries()) {
      const upgraded = index === 1;
      stage = upgraded ? 'install candidate' : 'install baseline';
      if (upgraded) await rm(extension, { recursive: true });
      await cp(source, extension, { recursive: true });
      context = await chromium.launchPersistentContext(profile, {
        headless: true, channel: 'chromium', ignoreDefaultArgs: ['--disable-extensions'],
        args: privacyBrowserArgs(proxy, extension),
      });
      context.setDefaultTimeout(20000);
      await context.route(/^https?:/, route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(base).origin) return route.abort();
        const json = url.pathname.endsWith('/capabilities') ? { contract_version: 1, features: {}, chains: {} } : { data: [] };
        return route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } });
      });
      await context.routeWebSocket(/.*/, fixture.accept);
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
      const id = new URL(worker.url()).host;
      if (upgraded) assert.equal(id, extensionId);
      extensionId = id;
      if (!upgraded) {
        await worker.evaluate(async ({ key, base, trade, state }) => {
          state.wizards['swap-trocador'] = { step: 2, startedAt: Date.now(), fields: { step: 2, inFlight: trade } };
          await chrome.storage.local.set({
            smirk_keystore_v1: key, smirk_backend_v1: { url: base, apiStyle: 'flat', chosenAt: 1 }, 'smirk:popup-state': state,
          });
        }, { key, base, trade, state: structuredClone(DEFAULT_SESSION_STATE) });
      }
      // Each process gets an ephemeral, offline backend session. Only the old
      // installation writes the keystore and order. Both versions must unlock it.
      await worker.evaluate(async ({ base, fingerprint, token }) => {
        await chrome.storage.session.set({ smirk_bootstrap_cache_v1: {
          fingerprint, backendUrl: base, accessToken: token, bootstrap: { userId: 'offline-test' },
          cachedAt: Date.now(), expiresAtMs: Date.now() + 600000,
        } });
      }, { base, fingerprint: key.fingerprint, token: randomBytes(32).toString('hex') });
      stage = 'unlock and reopen order';
      const page = await context.newPage();
      await page.goto('chrome-extension://' + id + '/popup.html?ctx=tab');
      await page.getByTestId('lockscreen-password-input').fill(password);
      await page.getByTestId('lockscreen-unlock-btn').click();
      await page.getByTestId('nav-tab-swap').click();
      const displayed = async id => (await page.getByTestId(id).innerText()).trim();
      assert.equal(await displayed('swap-deposit-amount'), '1 LTC');
      assert.equal(await displayed('swap-deposit-receive'), '0.002 BTC');
      assert.equal(await displayed('swap-deposit-address'), trade.depositAddress);
      await page.getByTestId('swap-deposit-open-send').waitFor();
      if (upgraded) {
        stage = 'read saved feed and public room';
        await checkFeedAndRoom(page, fixture);
      }
      await context.close();
      context = undefined;
    }
    console.log('Package upgrade passed: same wallet and saved Trocador terms, restored read feed, signed public room, zero relay writes.');
  } catch {
    throw new Error('Offline package upgrade failed at ' + stage + '. Wallet details withheld.');
  } finally {
    try { await context?.close(); } finally {
      try { await proxy.close(); } finally { await rm(dir, { recursive: true, force: true }); }
    }
  }
}
await qualify();
