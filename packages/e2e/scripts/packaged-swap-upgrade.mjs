// Run with node --import tsx and two unpacked Chrome builds, oldest first.
// Uses a synthetic saved Trocador order, a new encrypted wallet and an offline relay.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';
import { neventEncode } from 'nostr-tools/nip19';
import { generateMnemonicPhrase } from '../../core/dist/hd.js';
import { createKeystore } from '../../core/dist/keystore.js';
import { DEFAULT_SESSION_STATE } from '../../core/dist/state/session-state.js';
import { assertPrivateCapture, failureSite } from '../capture-policy.mjs';
import { privacyBrowserArgs, startPrivacyProxy } from '../fixtures/startup-privacy-proxy.ts';

assertPrivateCapture();
const packages = process.argv.slice(2);
if (packages.length !== 2) throw new Error('Provide the previous and candidate unpacked extension directories.');

const roomDraft = 'Unsent local room reply';
const base = 'https://127.0.0.1:18443/api/v1';
const relay = 'wss://room.invalid/';
const trade = {
  id: 'fixture-upgrade-local', fromAsset: 'ltc', toAsset: 'btc',
  fromAmountAtomic: '100000000', toAmountEstimateAtomic: '200000',
  depositAddress: 'local-fixture', state: { state: 'pending', reason: 'awaiting_deposit' },
};

function relayFixture() {
  const key = generateSecretKey();
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = (kind, content, tags = []) => finalizeEvent({
    kind, content, tags, created_at: timestamp,
  }, key);
  const note = sign(1, 'Synthetic read-feed note');
  const room = sign(40, JSON.stringify({ name: 'Local release room' }));
  const message = sign(42, 'Synthetic room message', [['e', room.id, relay, 'root']]);
  const link = neventEncode({ id: room.id, relays: [relay], kind: 40, author: room.pubkey });
  const later = sign(42, 'Synthetic unread message', [['e', room.id, relay, 'root']]);
  let published = false, writes = 0;
  const observed = { roomMetadata: 0, roomHistory: 0, roomChecks: 0, checkedUpdate: 0 };
  function accept(socket) {
    if (socket.url() !== relay) return socket.close();
    socket.onMessage(raw => {
      const [command, subscription, ...filters] = JSON.parse(String(raw));
      if (command === 'EVENT') writes++;
      if (command !== 'REQ') return;
      const check = filters.some(f => f.kinds?.includes(42) && f['#e']?.includes(room.id) && f.limit === 16);
      if (filters.some(f => f.kinds?.includes(40))) observed.roomMetadata++;
      if (filters.some(f => f.kinds?.includes(42))) observed.roomHistory++;
      if (check) observed.roomChecks++;
      for (const item of published ? [note, room, message, later] : [note, room, message]) {
        if (filters.some(f => f.kinds?.includes(item.kind) && (!f.ids || f.ids.includes(item.id)) &&
            (!f['#e'] || item.tags.some(([tag,id]) => tag === 'e' && f['#e'].includes(id))) &&
            (f.since === undefined || item.created_at >= f.since))) {
          socket.send(JSON.stringify(['EVENT', subscription, item]));
          if (check && item === later) observed.checkedUpdate++;
        }
      }
      socket.send(JSON.stringify(['EOSE', subscription]));
    });
  }
  return { observed, note, message, link, accept, publishFixture: () => { published = true; }, writes: () => writes };
}

async function checkFeedAndRoom(page, fixture) {
  await page.getByTestId('nav-tab-feed').click();
  await page.getByRole('button', { name: 'Manage feeds' }).click();
  await page.getByLabel('Relay', { exact: true }).selectOption('custom');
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
  // An instance can omit support for a chain. A failed Home render used to leave
  // two shells competing for the viewport after unlocking with that response.
  await expect(page.getByTestId('app-shell-root')).toHaveCount(1);
  await page.getByLabel('Public message').fill(roomDraft);
  await page.getByRole('button', {name: 'Back to messages'}).click();
  const rooms = page.getByRole('region', {name: 'Joined public rooms'});
  const savedRoom = rooms.getByRole('button', {name: /Local release room/});
  await expect(savedRoom).toBeVisible();
  fixture.publishFixture();
  await rooms.getByRole('button', {name: 'Check for updates'}).click();
  await expect(savedRoom).toContainText('Unread activity');
  assert.equal(fixture.observed.roomChecks, 1);
  assert.equal(fixture.observed.checkedUpdate, 1);
  await savedRoom.click();
  await expect(page.getByLabel('Public message')).toHaveValue(roomDraft);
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
    for (const [index, source] of [...packages, packages[1]].entries()) {
      const upgraded = index === 1;
      stage = upgraded ? 'install candidate' : 'install baseline';
      const restarted = index === 2;
      if (upgraded) await rm(extension, { recursive: true });
      if (!restarted) await cp(source, extension, { recursive: true });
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
      if (upgraded || restarted) assert.equal(id, extensionId);
      extensionId = id;
      if (index === 0) {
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
      if (restarted) {
        stage = 'reopen joined room after browser restart';
        // The last route was an explicitly opened room. Cold unlock restores it.
        await expect(page.getByRole('heading', { name: 'Local release room' })).toBeVisible();
        await expect(page.getByLabel('Public message')).toHaveValue(roomDraft);
        await expect(page.getByText(fixture.message.content, { exact: true })).toBeVisible();
        const { roomHistory, roomMetadata } = fixture.observed;
        stage = 'reenter Chat and explicitly select the saved room';
        await page.getByTestId('nav-tab-inbox').click();
        await expect(page.getByRole('tab', { name: 'Chat', selected: true })).toBeVisible();
        const rooms = page.getByRole('region', { name: 'Joined public rooms' });
        const room = rooms.getByRole('button', { name: /Local release room/ });
        await expect(room).toBeVisible();
        // Chat must wait for an explicit room selection before reconnecting.
        assert.equal(fixture.observed.roomHistory, roomHistory);
        assert.equal(fixture.observed.roomMetadata, roomMetadata);
        await room.click();
        await expect(page.getByRole('heading', {name: 'Local release room'})).toBeVisible();
        await expect(page.getByLabel('Public message')).toHaveValue(roomDraft);
        assert.equal(fixture.writes(), 0);
        await context.close();
        context = undefined;
        continue;
      }
      await page.getByTestId('nav-tab-swap').click();
      const displayed = async id => (await page.getByTestId(id).innerText()).trim();
      assert.equal(await displayed('swap-deposit-amount'), '1 LTC');
      assert.equal(await displayed('swap-deposit-receive'), '0.002 BTC');
      assert.equal(await displayed('swap-deposit-address'), trade.depositAddress);
      await page.getByTestId('swap-deposit-open-send').waitFor();
      if (upgraded) {
        stage = 'resume retained Trocador trade from Active swaps';
        await page.getByTestId('swap-wizard-cancel').click();
        const active = page.getByRole('region', {name: 'Active swaps'});
        await active.getByTestId('swap-retained-0-0').click();
        assert.equal(await displayed('swap-deposit-amount'), '1 LTC');
        assert.equal(await displayed('swap-deposit-address'), trade.depositAddress);
        stage = 'read saved feed and public room';
        await checkFeedAndRoom(page, fixture);
      }
      await context.close();
      context = undefined;
    }
    console.log('Package upgrade passed: same wallet and saved Trocador terms, Active swaps, restored read feed, signed room update sharing the prior message timestamp, unsent draft after restart, zero relay writes.');
  } catch (error) {
    // Counts refer only to the offline fixture. Keep browser text, URLs and storage out of reports.
    console.error('Synthetic relay observations', fixture.observed);
    throw new Error('Offline package upgrade failed at ' + stage + ' (' + failureSite(error) + '). Wallet details withheld.');
  } finally {
    try { await context?.close(); } finally {
      try { await proxy.close(); } finally { await rm(dir, { recursive: true, force: true }); }
    }
  }
}
await qualify();
