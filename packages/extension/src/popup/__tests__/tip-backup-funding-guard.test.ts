import '../../../../core/src/__tests__/closed-native-source-fixture.mjs';
import './_chrome-stub';
import {installFeeConsentDom} from './fee-consent-dom';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type {UnlockedWallet} from '@smirk/core';
const {api,chainProviders,decodeUrlFragmentKey,decryptPublicTipPayload,generateMnemonicPhrase} = await import('@smirk/core');
const {monero} = await import('@smirk/wasm');
const {dispatchSocialTip} = await import('../tip-handler');
const {walletKeystore} = await import('../singletons');
const {prepareSyntheticWowSpendFixture} = await import('./_wow-spend-fixture');
import type {TipKeyBackup} from '../tip-key-backup';
const {decryptTipKeyBackup,decryptTipKeyBackupFragment,storeTipKeyBackup} = await import('../tip-key-backup');

const PREFIX = 'smirk:tip-key-backup:';
const BTC_KEY = new Uint8Array(32).fill(7);
const MATERIAL = new Uint8Array(32).fill(3);
const FRAGMENT = 'c3ludGhldGljLXJlY292ZXJ5LWZyYWdtZW50';

interface StorageFault {
  write?: 'reject' | 'uncertain';
  read?: 'reject' | 'missing';
  change?: (record: Record<string, unknown>) => void;
  mutateWrite?: boolean;
  waitForRead?: () => Promise<void>;
}

function memoryStorage(t: TestContext, fault: StorageFault = {}) {
  const records = new Map<string, unknown>();
  const events: string[] = [];
  const removals: string[] = [];
  const originalGet = chrome.storage.local.get.bind(chrome.storage.local);
  const originalSet = chrome.storage.local.set.bind(chrome.storage.local);
  const originalRemove = chrome.storage.local.remove.bind(chrome.storage.local);
  t.mock.method(chrome.storage.local, 'set', async (items: Record<string, unknown>) => {
    const other = Object.fromEntries(Object.entries(items).filter(([key]) => !key.startsWith(PREFIX)));
    if (Object.keys(other).length > 0) await originalSet(other);
    for (const [key, value] of Object.entries(items)) {
      if (key.startsWith(PREFIX)) {
        events.push('write');
        if (fault.write === 'reject') throw new Error('synthetic storage write refusal');
        if (fault.mutateWrite) (value as Record<string, unknown>).amount = 1;
      }
      records.set(key, structuredClone(value));
      if (key.startsWith(PREFIX) && fault.write === 'uncertain') throw new Error('synthetic acknowledgement loss');
    }
  });
  t.mock.method(chrome.storage.local, 'get', async (keys?: string | string[] | null) => {
    const result = await originalGet(keys);
    for (const key of keys == null ? records.keys() : Array.isArray(keys) ? keys : [keys]) {
      if (key.startsWith(PREFIX)) {
        delete result[key];
        events.push('read');
        await fault.waitForRead?.();
        if (fault.read === 'reject') throw new Error('synthetic storage read refusal');
        if (fault.read === 'missing') continue;
      }
      if (records.has(key)) {
        const value = structuredClone(records.get(key));
        if (key.startsWith(PREFIX) && fault.change) fault.change(value as Record<string, unknown>);
        result[key] = value;
      }
    }
    return result;
  });
  t.mock.method(chrome.storage.local, 'remove', async (keys: string | string[]) => {
    const other = (Array.isArray(keys) ? keys : [keys]).filter((key) => !key.startsWith(PREFIX));
    if (other.length > 0) await originalRemove(other);
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      removals.push(key);
      records.delete(key);
    }
  });
  return { records, events, removals };
}

function storeFixture() {
  return storeTipKeyBackup({
    tipId: 'synthetic-tip', asset: 'wow', tipAddress: 'synthetic-tip-address',
    amount: 300_000_000_000, isPublic: true,
    keyMaterial: MATERIAL, btcPrivateKey: BTC_KEY, urlFragmentEncoded: FRAGMENT,
  });
}

for (const [label, fault] of [
  ['write rejected', { write: 'reject' }],
  ['write acknowledgement lost', { write: 'uncertain' }],
  ['read rejected', { read: 'reject' }],
  ['read missing', { read: 'missing' }],
] as const) {
  test(`backup refuses when ${label}, without deleting retained recovery data`, async (t) => {
    const storage = memoryStorage(t, fault);
    await assert.rejects(storeFixture());
    assert.deepEqual(storage.removals, []);
    assert.equal(storage.records.has(`${PREFIX}synthetic-tip`), fault.write !== 'reject');
  });
}

for (const field of [
  'tipId', 'asset', 'tipAddress', 'amount', 'createdAt', 'isPublic',
  'keyCiphertextHex', 'urlFragmentCiphertextHex',
]) {
  test(`backup refuses a changed persisted ${field}`, async (t) => {
    const storage = memoryStorage(t, { change: (record) => { record[field] = 'changed'; } });
    await assert.rejects(storeFixture());
    assert.deepEqual(storage.removals, []);
  });
}

test('readback must have the exact encrypted record, with no lost or added fields', async (t) => {
  for (const change of [
    (record: Record<string, unknown>) => { delete record.keyCiphertextHex; },
    (record: Record<string, unknown>) => { record.urlFragmentEncoded = FRAGMENT; },
  ]) {
    await t.test('mismatched shape refuses', async (sub) => {
      memoryStorage(sub, { change });
      await assert.rejects(storeFixture());
    });
  }
});

test('an adapter cannot mutate the write argument and make changed data pass readback', async (t) => {
  memoryStorage(t, { mutateWrite: true });
  await assert.rejects(storeFixture());
});

test('reordered serialized fields preserve the exact encrypted recovery material', async (t) => {
  const storage = memoryStorage(t, { change: (record) => {
    const entries = Object.entries(record).reverse();
    for (const key of Object.keys(record)) delete record[key];
    Object.assign(record, Object.fromEntries(entries));
  } });
  await storeFixture();
  const record = storage.records.get(`${PREFIX}synthetic-tip`) as TipKeyBackup;
  assert.deepEqual(decryptTipKeyBackup(record, BTC_KEY), MATERIAL);
  assert.equal(decryptTipKeyBackupFragment(record, BTC_KEY), FRAGMENT);
  assert.equal(record.urlFragmentEncoded, undefined);
  assert.ok(!JSON.stringify(record).includes(FRAGMENT));
  assert.deepEqual(storage.events, ['write', 'read']);
});

async function wowDispatcher(t: TestContext, fault: StorageFault = {}) {
  await prepareSyntheticWowSpendFixture(t);
  await walletKeystore.destroy();
  const wallet = await walletKeystore.createWallet({ mnemonic: generateMnemonicPhrase(), password: crypto.randomUUID(), iterations: 1_000 });
  const storage = memoryStorage(t, fault);
  const effects = { drafts: 0, signatures: 0, broadcasts: 0, funded: 0, canceled: 0, notifications: 0, inputReads: 0 };
  let backendCiphertext = '';
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network access in synthetic fixture'); });
  t.mock.method(api, 'createSocialTip', async (request: { encrypted_key: string }) => {
    effects.drafts += 1;
    backendCiphertext = request.encrypted_key;
    return { status: 200, data: { tip_id: 'synthetic-tip' } };
  });
  t.mock.method(api, 'attachSocialTipFunding', async () => {
    effects.funded += 1;
    return { status: 200, data: { ok: true } };
  });
  t.mock.method(api, 'cancelSocialTip', async () => {
    effects.canceled += 1;
    return { status: 200, data: { ok: true } };
  });
  t.mock.method(monero, 'computeKeyImage', () => JSON.stringify({ success: true, data: 'synthetic-key-image' }));
  t.mock.method(monero, 'estimateFee', () => JSON.stringify({ success: true, data: 1_000_000 }));
  t.mock.method(monero, 'quoteTransaction', (json: string) => {
    const params = JSON.parse(json);
    return JSON.stringify({ success: true, data: { fee_atomic: '1000000', recipient_atomic: String(params.destinations[0].amount), input_atomic: params.inputs.reduce((sum: bigint, input: {output: {amount: string}}) => sum + BigInt(input.output.amount), 0n).toString() } });
  });
  t.mock.method(monero, 'signTransaction', (json: string) => {
    assert.equal(JSON.parse(json).max_fee, '1000000');
    effects.signatures += 1;
    return JSON.stringify({ success: true, data: { tx_hex: '00', tx_hash: 'synthetic-txid', fee: 1_000_000 } });
  });
  const lws = chainProviders.lws('wow');
  t.mock.method(lws, 'listOutputs', async () => {
      effects.inputReads += 1;
      return { status: 200, data: { outputs: [{
        amount: '5000000000000', public_key: 'synthetic-output', tx_pub_key: 'synthetic-txpub',
        index: 0, global_index: 1000, height: 100, rct: 'synthetic-rct', spend_key_images: [],
      }], per_byte_fee: 10, fee_mask: 10000 } };
    });
  t.mock.method(lws, 'getRandomOutputs', async (count: number) => {
      return { status: 200, data: { outputs: Array.from({ length: count }, (_, i) => ({
        global_index: 9000 + i, public_key: `synthetic-decoy-${i}`, rct: 'synthetic-rct',
      })) } };
    });
  t.mock.method(lws, 'broadcast', async () => {
      effects.broadcasts += 1;
      return { status: 200, data: { success: true, status: 'ok' } };
    });
  wallet.addresses.wow = 'synthetic-sender-address';
  return {
    storage, effects, wallet, btcPrivateKey: wallet.keys.btc.privateKey, ciphertext: () => backendCiphertext,
    dispatch: () => dispatchSocialTip({
      wallet, senderUserId: 'synthetic-sender',
      fields: { assetId: 'wow', amountAtomic: 300_000_000_000n, isPublic: true,
        platform: 'smirk', username: '', senderAnonymous: false },
      onBroadcast: () => { effects.notifications += 1; },
    }),
  };
}

for (const [label, fault] of [
  ['write rejection', { write: 'reject' }],
  ['uncertain write', { write: 'uncertain' }],
  ['read rejection', { read: 'reject' }],
  ['missing readback', { read: 'missing' }],
  ['changed ciphertext', { change: (record: Record<string, unknown>) => { record.keyCiphertextHex = '00'; } }],
] as const) {
  test(`WOW dispatcher stops before signing or funding after ${label}`, async (t) => {
    const f = await wowDispatcher(t, fault);
    const result = await f.dispatch();
    assert.equal(result.ok, false);
    assert.deepEqual(f.effects, { drafts: 1, signatures: 0, broadcasts: 0, funded: 0, canceled: 0, notifications: 0, inputReads: 0 });
    assert.deepEqual(f.storage.removals, []);
    assert.equal(f.storage.records.has(`${PREFIX}synthetic-tip`), fault.write !== 'reject');
  });
}

test('WOW funding waits for matching readback, then retains decryptable recovery material', async (t) => {
  const feeUi = installFeeConsentDom(); t.after(() => feeUi.close());
  let approvals = 0;
  let release!: () => void;
  let reached!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const readStarted = new Promise<void>((resolve) => { reached = resolve; });
  const f = await wowDispatcher(t, { waitForRead: async () => { reached(); await pending; } });
  const dispatch = f.dispatch();
  await readStarted;
  assert.deepEqual(f.effects, { drafts: 1, signatures: 0, broadcasts: 0, funded: 0, canceled: 0, notifications: 0, inputReads: 0 });
  feeUi.beforeContinue(() => { approvals++; assert.equal(f.effects.signatures, 0); assert.equal(f.effects.broadcasts, 0); assert.ok(f.storage.records.has(`${PREFIX}synthetic-tip`)); assert.match(document.body.textContent ?? '', /Maximum network fee/); });
  release();
  const result = await dispatch;
  assert.equal(approvals, 1);
  assert.equal(result.ok, true);
  assert.deepEqual(f.effects, { drafts: 1, signatures: 1, broadcasts: 1, funded: 1, canceled: 0, notifications: 1, inputReads: 1 });
  const record = f.storage.records.get(`${PREFIX}synthetic-tip`) as TipKeyBackup;
  const fragment = decryptTipKeyBackupFragment(record, f.btcPrivateKey);
  assert.ok(fragment);
  assert.deepEqual(decryptTipKeyBackup(record, f.btcPrivateKey), decryptPublicTipPayload(f.ciphertext(), decodeUrlFragmentKey(fragment)));
  assert.equal(record.urlFragmentEncoded, undefined);
});
