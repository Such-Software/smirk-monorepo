import '../../../../core/src/__tests__/closed-native-source-fixture.mjs';
import './_chrome-stub';
import {installFeeConsentDom} from './fee-consent-dom';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type {UnlockedWallet} from '@smirk/core';
const {api,chainProviders,decodeUrlFragmentKey,decryptPublicTipPayload,generateMnemonicPhrase} = await import('@smirk/core');
import {readFile} from 'node:fs/promises';
const {monero, initialize} = await import('@smirk/wasm');
await initialize(await readFile(new URL('../../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm', import.meta.url)));
const {dispatchSocialTip} = await import('../tip-handler');
const {walletKeystore} = await import('../singletons');
const {prepareSyntheticPrivacySpendFixture} = await import('./_wow-spend-fixture');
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

async function wowDispatcher(t: TestContext, fault: StorageFault = {}, coin: 'wow' | 'xmr' = 'wow') {
  await prepareSyntheticPrivacySpendFixture(t, [coin]);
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
    return { status: 200, data: { tip_id: 'synthetic-tip', status: 'pending_confirmation', share_url: null } };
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
    return JSON.stringify({ success: true, data: { tx_hex: '00', tx_hash: 'a'.repeat(64), fee: 1_000_000 } });
  });
  const lws = chainProviders.lws(coin);
  t.mock.method(lws, 'registerAccount', async () => ({data:{success:true,message:'registered'}}));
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
  wallet.addresses[coin] = 'synthetic-sender-address';
  return {
    storage, effects, wallet, btcPrivateKey: wallet.keys.btc.privateKey, ciphertext: () => backendCiphertext,
    dispatch: (notify?: () => void) => dispatchSocialTip({
      wallet, senderUserId: 'synthetic-sender',
      fields: { assetId: coin, amountAtomic: 300_000_000_000n, isPublic: true,
        platform: 'smirk', username: '', senderAnonymous: false },
      onBroadcast: () => { effects.notifications += 1; notify?.(); },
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

for (const coin of ['wow','xmr'] as const)
test(coin + ' funding waits for matching readback, then retains decryptable recovery material', async (t) => {
  const feeUi = installFeeConsentDom(); t.after(() => feeUi.close());
  let approvals = 0;
  let release!: () => void;
  let reached!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const readStarted = new Promise<void>((resolve) => { reached = resolve; });
  const f = await wowDispatcher(t, { waitForRead: async () => { reached(); await pending; } }, coin);
  const dispatch = f.dispatch();
  await Promise.race([readStarted, dispatch.then(r => assert.fail(r.ok ? "funded before readback" : r.error))]);
  assert.deepEqual(f.effects, { drafts: 1, signatures: 0, broadcasts: 0, funded: 0, canceled: 0, notifications: 0, inputReads: 0 });
  feeUi.beforeContinue(() => { approvals++; assert.equal(f.effects.signatures, 0); assert.equal(f.effects.broadcasts, 0); assert.ok(f.storage.records.has(`${PREFIX}synthetic-tip`)); assert.match(document.body.textContent ?? '', /Maximum network fee/); });
  release();
  const result = await dispatch;
  assert.equal(result.ok, true, result.ok ? undefined : result.error);
  assert.equal(approvals, 1);
  assert.deepEqual(f.effects, { drafts: 1, signatures: 1, broadcasts: 1, funded: 1, canceled: 0, notifications: 1, inputReads: 1 });
  const record = f.storage.records.get(`${PREFIX}synthetic-tip`) as TipKeyBackup;
  const fragment = decryptTipKeyBackupFragment(record, f.btcPrivateKey);
  assert.ok(fragment);
  assert.deepEqual(decryptTipKeyBackup(record, f.btcPrivateKey), decryptPublicTipPayload(f.ciphertext(), decodeUrlFragmentKey(fragment)));
  assert.equal(record.urlFragmentEncoded, undefined);
});

test('funding requires positive scan registration for the same new tip address, without a historical scan', async (t) => {
  for (const failure of [{data:{success:false}}, {error:'scan unavailable'}, {data:{}}]) {
    await t.test('registration refusal leaves the tip backup and sends nothing', async sub => {
      const f = await wowDispatcher(sub);
      let calls = 0;
      sub.mock.method(chainProviders.lws('wow'), 'registerAccount', async (...args: unknown[]) => {
        calls++;
        const backup = f.storage.records.get(PREFIX+'synthetic-tip') as TipKeyBackup;
        assert.equal(args[0], 'synthetic-sender');
        assert.equal(args[1], backup.tipAddress);
        assert.match(String(args[2]), /^[0-9a-f]{64}$/);
        assert.equal(args.length, 3);
        return failure;
      });
      const outcome = await f.dispatch();
      assert.equal(outcome.ok, false);
      assert.equal(calls, 1);
      assert.equal(f.effects.signatures, 0);
      assert.equal(f.effects.broadcasts, 0);
      assert.equal(f.storage.removals.length, 0);
    });
  }
});

test('a lost relay acknowledgment retains the signed funding candidate and never cancels the draft', async t => {
  const feeUi=installFeeConsentDom(); t.after(()=>feeUi.close());
  const f=await wowDispatcher(t);
  let submits=0;
  t.mock.method(chainProviders.lws('wow'), 'broadcast', async () => {
    submits++;
    const saved=f.storage.records.get(PREFIX+'synthetic-tip') as TipKeyBackup;
    assert.equal(saved.fundingTxid,'a'.repeat(64));
    assert.equal(saved.fundingBackendUrl,api.getBaseUrl());
    return { error:'synthetic lost relay acknowledgment' };
  });
  const outcome=await f.dispatch();
  assert.ok(!outcome.ok && outcome.recoveryTipId==='synthetic-tip');
  assert.equal(submits,1);
  assert.equal(f.effects.canceled,0);
  assert.equal(f.effects.funded,0);
  assert.equal(f.storage.removals.length,0);
});

test('a tip that fails before signing never blocks the next tip, and its draft is kept when holds cannot be read', async t => {
  // This fixture has no saved payment records, so the wallet cannot prove that nothing is
  // held for the tip address. It then leaves the draft for review instead of canceling it.
  // The release path with saved records is covered in wow-payment-recovery.test.ts.
  const feeUi=installFeeConsentDom(); t.after(()=>feeUi.close());
  const f=await wowDispatcher(t);
  t.mock.method(monero, 'signTransaction', () => JSON.stringify({ success: false, error: 'synthetic signing failure' }));
  const failed=await f.dispatch();
  assert.ok(!failed.ok && !failed.recoveryTipId, 'nothing was signed, so there is nothing to recover');
  assert.equal(f.effects.broadcasts,0);
  assert.equal(f.effects.funded,0);
  assert.equal(f.effects.canceled,0);
  t.mock.method(monero, 'signTransaction', () => JSON.stringify({ success: true, data: { tx_hex: '00', tx_hash: 'a'.repeat(64), fee: 1_000_000 } }));
  const next=await f.dispatch();
  assert.equal(next.ok,true);
  assert.equal(f.effects.broadcasts,1);
  assert.equal(f.effects.funded,1);
});

test('a changed funding candidate readback stops before any relay call', async t => {
  const feeUi=installFeeConsentDom(); t.after(()=>feeUi.close());
  const f=await wowDispatcher(t,{change:row=>{if(row.fundingTxid)delete row.fundingTxid;}});
  const outcome=await f.dispatch();
  assert.ok(!outcome.ok && outcome.recoveryTipId==='synthetic-tip');
  assert.equal(f.effects.broadcasts,0);
  assert.equal(f.effects.canceled,0);
});

test('a failed pending display write still attaches the original transaction once', async t => {
  const feeUi=installFeeConsentDom(); t.after(()=>feeUi.close());
  const f=await wowDispatcher(t);
  const outcome=await f.dispatch(()=>{throw Error('synthetic display storage failure');});
  assert.ok(outcome.ok);
  assert.equal(f.effects.broadcasts,1);
  assert.equal(f.effects.funded,1);
  assert.equal(f.effects.notifications,1);
  assert.equal(f.effects.canceled,0);
});

test('unacknowledged attachments retry the same pair, retain recovery and never fund a second tip', async t => {
  const feeUi=installFeeConsentDom(); t.after(()=>feeUi.close());
  const f=await wowDispatcher(t);
  const attaches: unknown[][]=[];
  t.mock.method(api,'attachSocialTipFunding',async(id: string,txid: string)=>{
    attaches.push([id,txid]);
    return {data:{tip_id:'a different tip',status:'pending_confirmation'}};
  });
  const outcome=await f.dispatch();
  assert.ok(!outcome.ok && outcome.recoveryTipId==='synthetic-tip');
  assert.ok(attaches.length>1);
  for(const [id,txid] of attaches)assert.deepEqual([id,txid],['synthetic-tip','a'.repeat(64)]);
  assert.equal(f.effects.drafts,1);
  assert.equal(f.effects.signatures,1);
  assert.equal(f.effects.broadcasts,1);
  assert.equal(f.effects.canceled,0);
  assert.ok(f.storage.records.has(PREFIX+'synthetic-tip'));
});

test('changing backends during scan registration blocks all signing and funding', async t => {
  const f = await wowDispatcher(t);
  let generation = api.getBackendGeneration();
  t.mock.method(api, 'getBackendGeneration', () => generation);
  t.mock.method(chainProviders.lws('wow'), 'registerAccount', async () => {
    generation++;
    return {data:{success:true, message:'registered'}};
  });
  assert.equal((await f.dispatch()).ok, false);
  assert.equal(f.effects.signatures, 0);
  assert.equal(f.effects.broadcasts, 0);
  assert.equal(f.effects.funded, 0);
  assert.ok(f.storage.records.has(PREFIX+'synthetic-tip'));
});

for (const asset of ['btc', 'ltc'] as const) {
  test(asset + ' tip refuses a server change during draft creation, even at the same URL', async t => {
    await prepareSyntheticPrivacySpendFixture(t, []);
    await walletKeystore.destroy();
    const wallet = await walletKeystore.createWallet({
      mnemonic: generateMnemonicPhrase(), password: crypto.randomUUID(), iterations: 1000,
    });
    t.after(() => walletKeystore.destroy());
    let generation = api.getBackendGeneration();
    t.mock.method(api, 'getBackendGeneration', () => generation);
    const draft = t.mock.method(api, 'createSocialTip', async () => {
      generation++;
      return { status: 200, data: { tip_id: 'stale-tip' } };
    });
    const estimate = t.mock.method(chainProviders.utxo(asset), 'estimateFee', async () => {
      throw Error('Reached changed server');
    });
    const cancel = t.mock.method(api, 'cancelSocialTip', async () => {
      throw Error('Cannot cancel on a different server');
    });
    const outcome = await dispatchSocialTip({
      wallet, senderUserId: 'fixture',
      fields: { assetId: asset, amountAtomic: 20000n, isPublic: true,
        platform: 'smirk', username: '', senderAnonymous: false },
    });
    assert.equal(outcome.ok, false);
    assert.equal(draft.mock.callCount(), 1);
    assert.equal(estimate.mock.callCount(), 0);
    assert.equal(cancel.mock.callCount(), 0);
  });
}

test('Grin voucher claim reports the net value recovered from the signed output', async t => {
  const { createPublicTipPayload, encodeGrinVoucher, generateUrlFragmentKey } = await import('@smirk/core');
  const { grin } = await import('@smirk/wasm');
  const { claimPublicTip } = await import('../tip-claim-handler');
  const { setGrinOverlayScope } = await import('../grin-flows');
  const { grinExtendedKey, grinKeySource } = await import('../session-signing');
  await prepareSyntheticPrivacySpendFixture(t, []);
  await walletKeystore.destroy();
  const wallet = await walletKeystore.createWallet({
    mnemonic: generateMnemonicPhrase(), password: crypto.randomUUID(), iterations: 1000,
  });
  setGrinOverlayScope(wallet.fingerprint);
  t.after(async () => { setGrinOverlayScope(null); await walletKeystore.destroy(); });
  const amount = 1_000_000_000n;
  const blind = grin.randomSecretNonce();
  const commit = grin.pedersenCommit(amount, blind);
  const proof = grin.bulletProofCreate(amount, blind, grin.randomSecretNonce(), grin.randomSecretNonce());
  const fragment = generateUrlFragmentKey();
  const encrypted = createPublicTipPayload(encodeGrinVoucher({ amount, blind, commit, proof, features: 0 }), fragment.bytes);
  const id = crypto.randomUUID();
  t.mock.method(globalThis, 'fetch', async () => { throw Error('Unexpected network request'); });
  t.mock.method(api, 'getCapabilities', async () => ({ status: 200, data: { restore: {} } }));
  t.mock.method(api, 'getPublicSocialTip', async () => ({ status: 200, data: {
    id, asset: 'grin', amount: Number(amount), status: 'pending', is_public: true,
    tip_address: commit, encrypted_key: encrypted, funding_confirmations: 10,
    confirmations_required: 1, is_claimable: true,
  } }));
  t.mock.method(api, 'claimSocialTip', async () => ({ status: 200, data: { success: true } }));
  t.mock.method(api, 'confirmTipSweep', async (_id: string, txid: string) =>
    ({ status: 200, data: { sweep_txid: txid, status: 'claiming' } }));
  const provider = chainProviders.grin();
  t.mock.method(provider, 'scan', async () =>
    ({ status: 200, data: { outputs: [], total_balance: 0, last_pmmr_index: 0 } }));
  t.mock.method(provider, 'getHeight', async () => ({ status: 200, data: { height: 100 } }));
  let recovered: bigint | undefined;
  const broadcast = t.mock.method(provider, 'broadcast', async ({ tx }: { tx: object }) => {
    const body = (tx as { body: { outputs: {commit:string; proof:string}[] } }).body;
    assert.equal(body.outputs.length, 1);
    const output = body.outputs[0]!;
    assert.ok(grin.bulletProofVerify(output.commit, output.proof));
    const ext = JSON.parse(grinExtendedKey(grinKeySource(wallet)));
    const decoded = JSON.parse(grin.recoverOutput(ext.extended_private_key_hex, output.commit, output.proof));
    recovered = BigInt(decoded.value);
    return { status: 200, data: { success: true } };
  });
  const result = await claimPublicTip(wallet, 'fixture', id, fragment.encoded);
  assert.ok(result.ok, result.ok ? undefined : result.error);
  assert.equal(broadcast.mock.callCount(), 1);
  assert.equal(recovered, amount - 12_500_000n);
  assert.equal(result.amountAtomic, recovered);
});
