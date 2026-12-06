import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SmirkApi, type BackendCapabilities, type RestoreAsset, type RestorePlanResponse } from '../api';
import type { UnlockedWallet } from '../keystore';
import { admitCreatedWalletScans, preflightImport, planImportRestore, admitImportRestore, assertRestoreContext, assertRestoreAssetReady,
  grinRestoreSelection, revokeRestoreContext, validateOnboardingIntent, importAuthMode, type ImportIntent } from '../restore-plan';
import { fetchAllBalances } from '../wallet-flow';
import { pricedGrinScan, grinScanParams } from '../grin-restore-scan';

// Deliberately invalid key material. These tests exercise admission, never signing or key derivation.
const noKey = new Uint8Array(32);
const wallet = { fingerprint: 'public-fixture-wallet', addresses: { btc: 'public-btc', ltc: 'public-ltc', xmr: 'public-xmr', wow: 'public-wow', grin: 'public-grin' },
  keys: { btc: { publicKey: noKey }, ltc: { publicKey: noKey }, xmr: { publicSpendKey: noKey, privateViewKey: noKey, privateSpendKey: noKey },
    wow: { publicSpendKey: noKey, privateViewKey: noKey, privateSpendKey: noKey }, grin: { publicKey: noKey } } } as unknown as UnlockedWallet;
const rewind = 'PUBLIC_INVALID_REWIND_MARKER';
const identity = { fingerprint: wallet.fingerprint, keys: [] };
const all = (kind: 'resume' | 'skip' = 'resume'): ImportIntent => ({ kind: 'import', assets: { xmr: { kind }, wow: { kind }, grin: { kind } } });
const explicit = (height = 0): ImportIntent => ({ kind: 'import', assets: { xmr: { kind: 'height', startHeight: height }, wow: { kind: 'height', startHeight: height }, grin: { kind: 'height', startHeight: height } } });
function fixture() {
  const api = new SmirkApi('https://selected.invalid/api');
  let caps = { version: 'fixture', contract_version: 1,
    chains: Object.fromEntries(['btc', 'ltc', 'xmr', 'wow', 'grin'].map(a => [a, { enabled: true, network: 'mainnet' }])),
    features: {}, restore: { policy: 'unlimited', max_depth_days: null, planning: { version: 1, deferred_import: true, date_selection: false } },
  } as BackendCapabilities;
  const calls: Array<{ method: string; asset?: string; height?: number; mode?: string }> = [];
  let known = true;
  api.getCapabilities = async () => ({ data: caps });
  api.checkRestore = async () => { calls.push({ method: 'history' }); return { data: known ? { exists: true, keysValid: true, xmrStartHeight: 0, wowStartHeight: 0 } : { exists: false } }; };
  api.getRestoreLimits = async asset => { calls.push({ method: 'limits', asset }); return { data: { version: 1, asset, network: 'mainnet', height_unit: 'block-index', policy: 'unlimited', tip_height: 100, minimum_start_height: 0, maximum_start_height: 100, date_selection: false } }; };
  api.planWalletRestore = async p => {
    calls.push({ method: 'plan' });
    return { data: { version: 1, height_unit: 'block-index', backend_url: 'https://canonical-alias.invalid/api', assets: p.selections.map(s => ({ asset: s.asset, network: 'mainnet', mode: s.mode, policy: 'unlimited', tip_height: 100, minimum_start_height: 0, maximum_start_height: 100, saved_start_height: s.mode === 'resume' ? 0 : null, effective_start_height: s.start_height ?? 0, result: 'permitted', blocked_reason: null })) } };
  };
  api.registerLws = async (_u, asset, _a, _v, height, _s, _n, mode) => {
    calls.push({ method: 'register', asset, height, mode }); return { data: { success: true, message: '', start_height: height } };
  };
  api.scanGrin = async p => { calls.push({ method: 'scan', asset: 'grin', height: p.startHeight, mode: p.restoreMode }); return { data: { outputs: [], total_balance: 0, last_pmmr_index: 0 } }; };
  return { api, calls, setKnown: (v: boolean) => { known = v; }, legacy: () => { caps = { ...caps, restore: { policy: 'bounded', max_depth_days: 365 } }; }, caps };
}

test('explicit preflight preserves zero, validates every manual bound, and never authenticates or scans', async () => {
  const f = fixture(); f.setKnown(false);
  const accepted = await preflightImport(f.api, identity, explicit());
  assert.equal(accepted.planningSupported, true);
  assert.ok(f.calls.every(c => c.method === 'limits'));
  for (const height of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 101]) {
    await assert.rejects(preflightImport(f.api, identity, explicit(height)));
  }
});
test('unknown resume and legacy manual history refuse before any mutation; legacy Grin never silently admits', async () => {
  const f = fixture(); f.setKnown(false);
  await assert.rejects(preflightImport(f.api, identity, all()), /registered history/);
  f.legacy();
  await assert.rejects(preflightImport(f.api, identity, explicit()), /unknown wallet/);
  f.setKnown(true);
  await assert.rejects(preflightImport(f.api, identity, all()), /Grin/i);
  await assert.rejects(importAuthMode(f.api, identity, all(), { exists: true, keysValid: true }), /Grin/i);
  const legacyResume = all(); legacyResume.assets.grin = { kind: 'skip' };
  await preflightImport(f.api, identity, legacyResume);
  assert.ok(f.calls.every(c => ['limits', 'history'].includes(c.method)));
});
test('a public plan is not admission; all exact scan acknowledgements are required', async () => {
  const f = fixture();
  const ctx = await planImportRestore(f.api, wallet, explicit(), { grinRewindHash: rewind });
  assert.equal(ctx.assets.grin?.startHeight, 0);
  assert.equal(JSON.stringify(ctx).includes(rewind), false);
  assert.equal(JSON.stringify(ctx).includes(wallet.addresses.xmr), false);
  assert.throws(() => assertRestoreContext(ctx, f.api, wallet, rewind), /pending/);
  await assert.rejects(fetchAllBalances(wallet, { userId: 'fixture', isNew: false, restorePending: true }, { api: f.api, restoreContext: ctx, grinRewindHash: rewind }), /pending/);
  assert.ok(f.calls.every(c => c.method === 'plan'));
  await admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, ctx, rewind);
  assertRestoreContext(ctx, f.api, wallet, rewind);
  assert.ok(f.calls.filter(c => c.method !== 'plan').every(c => c.height === 0 && c.mode === 'height'));
  const count = f.calls.length;
  await admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, ctx, rewind);
  assert.equal(f.calls.length, count);
  assert.throws(() => assertRestoreContext(structuredClone(ctx), f.api, wallet, rewind), /session/);
  assert.throws(() => assertRestoreContext(ctx, f.api, { ...wallet, fingerprint: 'other' }, rewind), /wallet/);
  assert.throws(() => grinRestoreSelection(ctx, f.api, 'other-public-marker'), /wallet/);
});
test('privacy planning supplies view credentials only to a server that declares the contract', async () => {
  for (const advertised of [false, true]) {
    const { api, caps } = fixture();
    if (advertised) caps.restore!.planning!.privacy_view_key = true;
    const plan = api.planWalletRestore;
    api.planWalletRestore = async request => {
      assert.deepEqual(request.selections.map(selection => Object.hasOwn(selection, 'view_key')),
        [advertised, advertised, false]);
      return plan(request);
    };
    await planImportRestore(api, wallet, explicit(), { grinRewindHash: rewind });
  }
});
test('partial registration or a mismatched ACK never allows normal scans', async () => {
  for (const ack of [undefined, 1]) {
    const f = fixture();
    const ctx = await planImportRestore(f.api, wallet, explicit(), { grinRewindHash: rewind });
    f.api.registerLws = async (_u, asset) => ({ data: { success: true, message: '', ...(asset === 'xmr' ? { start_height: 0 } : ack !== undefined ? { start_height: ack } : {}) } });
    await assert.rejects(admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, ctx, rewind), /acknowledge/);
    assert.throws(() => assertRestoreContext(ctx, f.api, wallet, rewind), /pending/);
    assert.equal(f.calls.some(c => c.method === 'scan'), false);
  }
});
test('skip all allows BTC/LTC import on a capable server, leaves privacy assets unknown, and sends no privacy request', async () => {
  const f = fixture(); f.setKnown(false);
  await preflightImport(f.api, identity, all('skip'));
  const ctx = await planImportRestore(f.api, wallet, all('skip'));
  await admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, ctx);
  const result = await fetchAllBalances(wallet, { userId: 'fixture', isNew: false, restorePending: true }, {
    api: f.api, restoreContext: ctx, visibleAssetIds: [], restorePolicy: {}, providers: new Proxy({}, { get: () => { throw new Error('network must not run'); } }) as never,
  });
  for (const a of ['xmr', 'wow', 'grin'] as const) {
    assert.match(result[a].error!, /skipped/);
    assert.throws(() => assertRestoreAssetReady(ctx, f.api, a), /not restored/);
  }
  assertRestoreAssetReady(ctx, f.api, 'ltc');
  assert.deepEqual(f.calls, []);
});
test('one selected asset is planned and admitted independently of explicitly skipped assets', async () => {
  const f = fixture(); const intent = all('skip'); intent.assets.wow = { kind: 'height', startHeight: 0 };
  f.setKnown(false); await preflightImport(f.api, identity, intent);
  const ctx = await planImportRestore(f.api, wallet, intent);
  await admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: true }, ctx);
  assert.deepEqual(f.calls.filter(c => c.asset).map(c => c.asset), ['wow', 'wow']);
  assertRestoreAssetReady(ctx, f.api, 'wow');
  assert.throws(() => grinRestoreSelection(ctx, f.api, rewind), /unknown/);
});
test('returning saved origins stay older than a new policy floor; new clamps and narrowed history refuse', async () => {
  const f = fixture(); const original = f.api.planWalletRestore;
  f.api.planWalletRestore = async p => {
    const r = await original(p); for (const row of r.data!.assets) { row.policy = 'bounded'; row.minimum_start_height = 50; } return r;
  };
  const ctx = await planImportRestore(f.api, wallet, all(), { grinRewindHash: rewind });
  assert.equal(ctx.assets.wow?.startHeight, 0);
  await assert.rejects(planImportRestore(f.api, wallet, explicit(), { grinRewindHash: rewind }), /origin/);
  f.api.planWalletRestore = async p => {
    const r = await original(p); for (const row of r.data!.assets) row.saved_start_height = 0; return r;
  };
  await assert.rejects(planImportRestore(f.api, wallet, explicit(50), { grinRewindHash: rewind }), /earlier saved/);
});
test('malformed, duplicate, cross-network, unknown and changed plan responses refuse', async () => {
  const mutations: Array<(r: RestorePlanResponse) => void> = [
    r => { r.assets.push(r.assets[0]!); }, r => { r.assets[1] = r.assets[0]!; },
    r => { r.assets[0]!.network = 'testnet'; }, r => { r.assets[0]!.tip_height = NaN; },
    r => { r.assets[0]!.effective_start_height = null; }, r => { r.assets[0]!.effective_start_height = 1; },
    r => { r.assets[0]!.result = 'blocked'; r.assets[0]!.blocked_reason = 'history_unknown'; },
    r => { r.assets[0]!.asset = 'btc' as RestoreAsset; },
  ];
  for (const mutate of mutations) {
    const f = fixture(); const original = f.api.planWalletRestore;
    f.api.planWalletRestore = async p => { const r = await original(p); mutate(r.data!); return r; };
    await assert.rejects(planImportRestore(f.api, wallet, explicit(), { grinRewindHash: rewind }));
    assert.ok(f.calls.every(c => c.method === 'plan'));
  }
});
test('backend A-B-A and late changes invalidate contexts before the next scan request', async () => {
  const f = fixture(); const ctx = await planImportRestore(f.api, wallet, explicit(), { grinRewindHash: rewind });
  await admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, ctx, rewind);
  const selected = grinRestoreSelection(ctx, f.api, rewind);
  let scans = 0;
  await assert.rejects(pricedGrinScan({ getHeight: async () => {
    f.api.setBaseUrl('https://other.invalid/api'); f.api.setBaseUrl('https://selected.invalid/api'); return { data: { height: 100 } };
  }, scan: async () => { scans++; return { error: 'must not run' }; } }, rewind, {}, selected));
  assert.equal(scans, 0);
  assert.throws(() => assertRestoreContext(ctx, f.api, wallet, rewind));
});
test('Grin selected zero and unlimited zero survive pricing; absent bounds never mean one year', async () => {
  const selected = await grinScanParams(rewind, 100, {}, { startHeight: 0, restoreMode: 'resume' });
  assert.equal(selected?.startHeight, 0); assert.equal(selected?.restoreMode, 'resume');
  assert.equal((await grinScanParams(rewind, 100, { policy: 'unlimited', pow_days_per_bit: 1000, pow_max_bits: 0 }))?.startHeight, 0);
  assert.equal(await grinScanParams(rewind, 100, { pow_days_per_bit: 1 }), null);
  for (const value of [{ kind: 'import', assets: {} }, { ...explicit(), extra: true }, { kind: 'create', assets: {} }]) assert.throws(() => validateOnboardingIntent(value));
});

test('explicit Create acknowledges scanners before caching, while import and ordinary sessions cannot create', async () => {
  const f = fixture();
  for (const boot of [{ userId: 'fixture', isNew: true }, { userId: 'fixture', isNew: true, creationRequested: true as const, restorePending: true }]) {
    await assert.rejects(admitCreatedWalletScans(f.api, wallet, boot, rewind), /explicit Create/);
  }
  assert.deepEqual(f.calls, []);
  f.api.registerLws = async (_u, asset, _a, _v, height, _s, _n, mode) => {
    assert.equal(height, undefined); assert.equal(mode, undefined); f.calls.push({ method: 'create', asset });
    return { data: { success: true, message: '', start_height: 90 } };
  };
  f.api.getLwsBalance = async () => ({ data: { start_height: 90 } } as never);
  await admitCreatedWalletScans(f.api, wallet, { userId: 'fixture', isNew: true, creationRequested: true }, rewind);
  assert.deepEqual(f.calls.map(c => c.asset), ['xmr', 'wow', 'grin']);
  assert.equal(f.calls.at(-1)?.height, undefined);
  f.legacy(); f.calls.length = 0;
  let tip = 100; const retained: Partial<Record<RestoreAsset, number>> = {};
  f.api.getBlockchainHeights = async () => ({ data: { xmr: tip, wow: tip, grin: tip } } as never);
  f.api.registerLws = async (_u, asset, _a, _v, height) => {
    assert.equal(Object.keys(retained).length, 3); assert.equal(height, retained[asset]);
    f.calls.push({ method: 'create', asset, height }); return { data: { success: true, message: '' } };
  };
  const storage = { startHeights: retained, retainStartHeight: async (asset: RestoreAsset, height: number) => { retained[asset] = height; } };
  await admitCreatedWalletScans(f.api, wallet, { userId: 'fixture', isNew: false, creationRequested: true }, rewind, storage);
  assert.equal(f.calls.at(-1)?.height, 100);
  tip = 200;
  await admitCreatedWalletScans(f.api, wallet, { userId: 'fixture', isNew: false, creationRequested: true }, rewind, storage);
  assert.equal(f.calls.at(-1)?.height, 100);
  f.api.getLwsBalance = async () => ({ data: { start_height: 101 } } as never);
  await assert.rejects(admitCreatedWalletScans(f.api, wallet, { userId: 'fixture', isNew: false, creationRequested: true }, rewind, storage), /origin/);
  const count = f.calls.length;
  await assert.rejects(admitCreatedWalletScans(f.api, wallet, { userId: 'fixture', isNew: false, creationRequested: true }, rewind, {
    retainStartHeight: async () => { throw new Error('storage refused'); },
  }), /storage refused/);
  assert.equal(f.calls.length, count);
});
test('unrecognized backend block reasons cannot reflect view material into UI errors', async () => {
  const f = fixture(); const original = f.api.planWalletRestore;
  const publicMarker = 'abcdef'.repeat(10);
  f.api.planWalletRestore = async p => { const r = await original(p); r.data!.assets[0]!.result = 'blocked'; r.data!.assets[0]!.blocked_reason = publicMarker; return r; };
  await assert.rejects(planImportRestore(f.api, wallet, explicit(), { grinRewindHash: rewind }), error => error instanceof Error && !error.message.includes(publicMarker));
});
test('planning-capable ordinary scans do not invent a historical window', async () => {
  const params = await grinScanParams(rewind, 1_000_000, { policy: 'bounded', max_depth_days: 365,
    pow_days_per_bit: 1, planning: { version: 1, deferred_import: true, date_selection: false } });
  assert.deepEqual(params, { rewindHash: rewind, restoreMode: 'resume' });
});

test('an acknowledged CN origin cannot silently narrow on later balance reads', async () => {
  const f = fixture(); const intent = all('skip'); intent.assets.wow = { kind: 'height', startHeight: 0 };
  const ctx = await planImportRestore(f.api, wallet, intent);
  await admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, ctx);
  let observedHeight = 1; let reads = 0;
  const providers = { lws: () => ({ getBalance: async () => { reads++; return { data: { start_height: observedHeight,
    total_received: '7', locked_balance: '0', pending_balance: '0', spent_outputs: [], scanned_height: 100, blockchain_height: 100 } }; },
    registerAccount: async () => { throw new Error('acknowledged import must not re-register'); } }) } as never;
  const options = { api: f.api, restoreContext: ctx, restorePolicy: {}, providers, visibleAssetIds: ['wow'] };
  const narrowed = await fetchAllBalances(wallet, { userId: 'fixture', isNew: false, restorePending: true }, options);
  assert.match(narrowed.wow.error!, /admitted restore origin/);
  observedHeight = 0;
  const covered = await fetchAllBalances(wallet, { userId: 'fixture', isNew: false, restorePending: true }, options);
  assert.equal(covered.wow.error, undefined); assert.equal(covered.wow.confirmed, 7n); assert.equal(reads, 2);
});

test('restore wire preserves explicit zero/mode and limits are public reads only', async t => {
  const client = new SmirkApi('https://fixture.invalid/api'); client.setWalletApiStyle('namespaced');
  const seen: Array<{ path: string; method: string; body: Record<string, unknown> | null }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname + new URL(String(input)).search;
    seen.push({ path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    const body = path.endsWith('/lws/register') ? { ok: true, start_height: 0 } : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  t.after(() => { globalThis.fetch = original; });
  await client.getRestoreLimits('wow');
  await client.planWalletRestore({ selections: [{ asset: 'wow', mode: 'height', scan_key: 'PUBLIC_INVALID_ADDRESS', start_height: 0 }] });
  const acknowledged = await client.registerLws('public-user', 'wow', 'PUBLIC_INVALID_ADDRESS', 'PUBLIC_INVALID_VIEW', 0, undefined, undefined, 'height');
  await client.scanGrin({ rewindHash: 'PUBLIC_INVALID_REWIND', startHeight: 0, restoreMode: 'resume' });
  assert.deepEqual(seen[0], { path: '/api/wallet/restore/limits?asset=wow', method: 'GET', body: null });
  assert.equal((seen[1]!.body!.selections as Array<{ start_height: number }>)[0]!.start_height, 0);
  assert.equal(acknowledged.data?.start_height, 0);
  assert.equal(seen[2]!.body!.restore_mode, 'height'); assert.equal(seen[2]!.body!.start_height, 0);
  assert.equal(seen[3]!.body!.restore_mode, 'resume'); assert.equal(seen[3]!.body!.start_height, 0);
});


test('Grin syncing admits only a durable same-origin ACK confirmed by the pinned authenticated plan', async () => {
  for (const change of ['none', 'no_saved', 'changed_origin', 'changed_backend', 'backend_swap', 'generic_error'] as const) {
    const f = fixture(); const intent = all('skip'); intent.assets.grin = { kind: 'height', startHeight: 0 };
    const ctx = await planImportRestore(f.api, wallet, intent, { grinRewindHash: rewind });
    let followups = 0; const original = f.api.planWalletRestore;
    f.api.scanGrin = async () => ({ error: 'public fixture syncing', code: change === 'generic_error' ? 'UNKNOWN' : 'SCAN_SYNCING' });
    f.api.planWalletRestore = async request => {
      followups++;
      assert.deepEqual(request.selections, [{ asset: 'grin', mode: 'height', scan_key: rewind, start_height: 0 }]);
      const r = await original(request); r.data!.assets[0]!.saved_start_height = 0;
      if (change === 'no_saved') r.data!.assets[0]!.saved_start_height = null;
      if (change === 'changed_origin') r.data!.assets[0]!.saved_start_height = 1;
      if (change === 'changed_backend') r.data!.backend_url = 'https://wrong.invalid/api';
      if (change === 'backend_swap') { f.api.setBaseUrl('https://other.invalid/api'); f.api.setBaseUrl('https://selected.invalid/api'); }
      return r;
    };
    if (change === 'none') {
      await admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, ctx, rewind);
      assertRestoreContext(ctx, f.api, wallet, rewind);
    } else {
      await assert.rejects(admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, ctx, rewind));
      assert.throws(() => assertRestoreContext(ctx, f.api, wallet, rewind));
    }
    assert.equal(followups, change === 'generic_error' ? 0 : 1);
  }
});

test('Create syncing also requires a retained Grin registration, never the error code alone', async () => {
  const f = fixture();
  f.api.registerLws = async () => ({ data: { success: true, message: '', start_height: 0 } });
  f.api.getLwsBalance = async () => ({ data: { start_height: 0 } } as never);
  f.api.scanGrin = async () => ({ error: 'syncing', code: 'SCAN_SYNCING' });
  await admitCreatedWalletScans(f.api, wallet, { userId: 'fixture', isNew: true, creationRequested: true }, rewind);
  f.api.planWalletRestore = async () => ({ error: 'no retained scan' });
  await assert.rejects(admitCreatedWalletScans(f.api, wallet, { userId: 'fixture', isNew: true, creationRequested: true }, rewind), /unconfirmed/);
});


test('revocation invalidates retained admission and in-flight scan follow-up authority', async () => {
  const f = fixture();
  const ctx = await planImportRestore(f.api, wallet, explicit(), { grinRewindHash: rewind });
  await admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, ctx, rewind);
  const selection = grinRestoreSelection(ctx, f.api, rewind);
  revokeRestoreContext(ctx); revokeRestoreContext(ctx);
  assert.throws(() => assertRestoreContext(ctx, f.api, wallet, rewind), /session/);
  assert.throws(() => assertRestoreAssetReady(ctx, f.api, 'grin'), /session/);
  assert.throws(() => selection.assertCurrent(), /session/);
  const before = f.calls.length;
  await assert.rejects(admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, ctx, rewind), /session/);
  assert.equal(f.calls.length, before);

  const onlyGrin = all('skip'); onlyGrin.assets.grin = { kind: 'height', startHeight: 0 };
  const pending = await planImportRestore(f.api, wallet, onlyGrin, { grinRewindHash: rewind });
  let followups = 0;
  f.api.planWalletRestore = async () => { followups++; return { error: 'must not request' }; };
  f.api.scanGrin = async () => { revokeRestoreContext(pending); return { error: 'syncing', code: 'SCAN_SYNCING' }; };
  await assert.rejects(admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, pending, rewind), /session/);
  assert.equal(followups, 0);
});

test('legacy Create retries price the retained origin without replacing it with the later tip', async () => {
  const f = fixture(); f.legacy();
  f.api.getCapabilities = async () => ({ data: { ...f.caps, restore: { policy: 'bounded', max_depth_days: 365,
    pow_free_days: 0, pow_days_per_bit: 1, pow_max_bits: 1 } } });
  f.api.getBlockchainHeights = async () => ({ data: { xmr: 2880, wow: 2880, grin: 2880 } } as never);
  const seen: Array<{ asset: string; height: number | undefined; nonce: number | undefined }> = [];
  f.api.registerLws = async (_u, asset, _a, _v, height, _s, nonce) => {
    seen.push({ asset, height, nonce }); return { data: { success: true, message: '' } };
  };
  f.api.getLwsBalance = async () => ({ data: { start_height: 0 } } as never);
  f.api.scanGrin = async p => { seen.push({ asset: 'grin', height: p.startHeight, nonce: p.restorePowNonce }); return { data: { outputs: [], total_balance: 0, last_pmmr_index: 0 } }; };
  await admitCreatedWalletScans(f.api, wallet, { userId: 'fixture', isNew: false, creationRequested: true }, rewind, {
    startHeights: { xmr: 0, wow: 0, grin: 0 }, retainStartHeight: async () => { throw new Error('must retain original origin'); },
  });
  for (const asset of ['xmr', 'wow', 'grin']) {
    const request = seen.find(row => row.asset === asset)!;
    assert.equal(request.height, 0); assert.ok(Number.isSafeInteger(request.nonce));
  }
});


test('Create session cancellation refuses before capabilities and after an awaited registration', async () => {
  const f = fixture(); let active = false; const effects: string[] = [];
  const assertCurrent = () => { if (!active) throw new Error('public test session superseded'); };
  const original = f.api.getCapabilities;
  f.api.getCapabilities = async () => { effects.push('capabilities'); return original(); };
  const bootstrap = { userId: 'fixture', isNew: false, creationRequested: true };
  await assert.rejects(admitCreatedWalletScans(f.api, wallet, bootstrap, rewind, { assertCurrent }), /superseded/);
  assert.deepEqual(effects, []);
  active = true;
  f.api.registerLws = async (_u, asset) => {
    effects.push(`register:${asset}`); active = false;
    return { data: { success: true, message: '', start_height: 0 } };
  };
  f.api.getLwsBalance = async () => { effects.push('balance'); return { data: { start_height: 0 } } as never; };
  f.api.scanGrin = async () => { effects.push('scan'); return { error: 'must not call' }; };
  await assert.rejects(admitCreatedWalletScans(f.api, wallet, bootstrap, rewind, { assertCurrent }), /superseded/);
  assert.deepEqual(effects, ['capabilities', 'register:xmr']);
});

function retainedOnlyFixture() {
  const f = fixture();
  f.api.getCapabilities = async () => ({ data: { ...f.caps, features: { ...f.caps.features, grin_retained_origin_v2: true },
    restore: { policy: 'bounded', max_depth_days: 365 } } });
  f.api.getGrinRestoreOrigin = async () => { f.calls.push({ method: 'grin-origin' }); return { data: { version: 2, exists: true, start_height: 0, scan_height: 100, scan_generation: 0, completed_scan_generation: 0 } }; };
  f.api.getLwsBalance = async () => ({ data: { start_height: 0 } } as never);
  return f;
}

test('narrow Grin capability restores retained zero history without planner or scan registration', async () => {
  const f = retainedOnlyFixture();
  const context = await planImportRestore(f.api, wallet, all(), { grinRewindHash: rewind });
  assert.equal(context.legacyReadOnly, true);
  assert.equal(context.assets.grin?.startHeight, 0);
  await admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, context, rewind);
  assertRestoreAssetReady(context, f.api, 'grin');
  assert.equal(grinRestoreSelection(context, f.api, rewind).startHeight, 0);
  assert(f.calls.some(call => call.method === 'grin-origin'));
  assert(f.calls.every(call => !['plan', 'scan', 'register'].includes(call.method)));
});

test('missing, inconsistent, or changed retained Grin origins cannot create new history', async () => {
  for (const row of [
    { version: 2, exists: false, start_height: null, scan_height: null, scan_generation: null, completed_scan_generation: null },
    { version: 2, exists: true, start_height: 20, scan_height: 10 },
    { version: 2, exists: true, start_height: null, scan_height: 100, scan_generation: 0, completed_scan_generation: 0 },
    { version: 1, exists: true, start_height: 0, scan_height: 100, scan_generation: 0, completed_scan_generation: 0 },
  ]) {
    const f = retainedOnlyFixture(); f.api.getGrinRestoreOrigin = async () => ({ data: row } as never);
    await assert.rejects(planImportRestore(f.api, wallet, all(), { grinRewindHash: rewind }));
    assert(f.calls.every(call => !['plan', 'scan', 'register'].includes(call.method)));
  }
  const f = retainedOnlyFixture(); const context = await planImportRestore(f.api, wallet, all(), { grinRewindHash: rewind });
  f.api.getGrinRestoreOrigin = async () => ({ data: { version: 2, exists: true, start_height: 1, scan_height: 100, scan_generation: 0, completed_scan_generation: 0 } });
  await assert.rejects(admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, context, rewind));
  assert.throws(() => assertRestoreAssetReady(context, f.api, 'grin'));
  assert(f.calls.every(call => !['plan', 'scan', 'register'].includes(call.method)));
});

test('retained-only capability never enables manual history or bypasses backend lifetime', async () => {
  const f = retainedOnlyFixture();
  await assert.rejects(preflightImport(f.api, identity, explicit(0)));
  f.api.getGrinRestoreOrigin = async () => { f.api.setBaseUrl('https://changed.invalid/api'); return { data: { version: 2, exists: true, start_height: 0, scan_height: 100, scan_generation: 0, completed_scan_generation: 0 } }; };
  await assert.rejects(planImportRestore(f.api, wallet, all(), { grinRewindHash: rewind }));
  assert(f.calls.every(call => !['plan', 'scan', 'register'].includes(call.method)));
});

test('retained origin API keeps view material in authenticated request body, never URL', async () => {
  const api = new SmirkApi('https://selected.invalid/api'); const original = globalThis.fetch;
  const seen: Array<{ url: string; body: unknown; method: unknown }> = [];
  globalThis.fetch = async (url, init) => { seen.push({ url: String(url), body: JSON.parse(String(init?.body)), method: init?.method });
    return new Response(JSON.stringify({ version: 2, exists: false, start_height: null, scan_height: null, scan_generation: null, completed_scan_generation: null }), { status: 200, headers: { 'Content-Type': 'application/json' } }); };
  try { const result = await api.getGrinRestoreOrigin(rewind); assert.equal(result.data?.exists, false); }
  finally { globalThis.fetch = original; }
  assert.equal(seen[0]?.url, 'https://selected.invalid/api/wallet/grin/restore-origin-v2');
  assert.equal(seen[0]?.method, 'POST'); assert.deepEqual(seen[0]?.body, { rewind_hash: rewind });
});


test('failed Grin repair preflight preserves the prior admitted context and immutable choices', async () => {
  const f = retainedOnlyFixture(), original = all(); original.assets.grin = { kind: 'skip' };
  const old = await planImportRestore(f.api, wallet, original, { grinRewindHash: rewind });
  await admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, old, rewind);
  const saved = structuredClone(original);
  f.api.getGrinRestoreOrigin = async () => ({ data: { version: 2, exists: false, start_height: null, scan_height: null, scan_generation: null, completed_scan_generation: null } });
  await assert.rejects(preflightImport(f.api, identity, all(), { verifyRetainedGrin: true, grinRewindHash: rewind }));
  assert.deepEqual(original, saved); assert.equal(old.skippedAssets.includes('grin'), true);
  assertRestoreAssetReady(old, f.api, 'xmr'); assertRestoreAssetReady(old, f.api, 'wow');
  assert(f.calls.every(call => !['plan', 'scan', 'register'].includes(call.method)));
  await assert.rejects(preflightImport(f.api, identity, all(), { verifyRetainedGrin: true }));
});

test('deleted Grin account after planning refuses admission without replacing old scan history', async () => {
  const f = retainedOnlyFixture(); const context = await planImportRestore(f.api, wallet, all(), { grinRewindHash: rewind });
  f.api.getGrinRestoreOrigin = async () => ({ data: { version: 2, exists: false, start_height: null, scan_height: null, scan_generation: null, completed_scan_generation: null } });
  await assert.rejects(admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, context, rewind));
  assert.throws(() => assertRestoreAssetReady(context, f.api, 'grin'));
  assert.equal(context.assets.grin?.startHeight, 0);
  assert(f.calls.every(call => !['plan', 'scan', 'register'].includes(call.method)));
});


test('pending retained Grin history preserves admitted choices and exposes its own pending cause', async () => {
  const f = retainedOnlyFixture(), prior = all(); prior.assets.grin = { kind: 'skip' };
  const context = await planImportRestore(f.api, wallet, prior, { grinRewindHash: rewind });
  await admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, context, rewind);
  const saved = structuredClone(prior);
  f.api.getGrinRestoreOrigin = async () => ({ data: { version: 2, exists: true, start_height: 0, scan_height: 0, scan_generation: 3, completed_scan_generation: -1 } });
  await assert.rejects(preflightImport(f.api, identity, all(), { verifyRetainedGrin: true, grinRewindHash: rewind }), error =>
    error instanceof Error && 'code' in error && error.code === 'GRIN_HISTORY_PENDING');
  assert.deepEqual(prior, saved); assertRestoreAssetReady(context, f.api, 'xmr');
  assert(f.calls.every(call => !['plan', 'scan', 'register'].includes(call.method)));
});

test('Grin admission binds generation and rejects regression while permitting forward scan progress', async () => {
  for (const kind of ['generation', 'regression', 'advance', 'unsafe'] as const) {
    const f = retainedOnlyFixture(); const context = await planImportRestore(f.api, wallet, all(), { grinRewindHash: rewind });
    f.api.getGrinRestoreOrigin = async () => ({ data: { version: 2, exists: true, start_height: 0,
      scan_height: kind === 'regression' ? 99 : 101,
      scan_generation: kind === 'generation' ? 1 : kind === 'unsafe' ? Number.MAX_SAFE_INTEGER + 1 : 0,
      completed_scan_generation: kind === 'generation' ? 1 : kind === 'unsafe' ? Number.MAX_SAFE_INTEGER + 1 : 0 } });
    const admit = admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, context, rewind);
    if (kind === 'advance') { await admit; assertRestoreAssetReady(context, f.api, 'grin'); }
    else { await assert.rejects(admit); assert.throws(() => assertRestoreAssetReady(context, f.api, 'grin')); }
    assert(f.calls.every(call => !['plan', 'scan', 'register'].includes(call.method)));
  }
});

test('legacy Create accepts only an actual same-origin pending Grin registration, never syncing alone', async () => {
  for (const known of [true, false]) {
    const f = retainedOnlyFixture();
    f.api.scanGrin = async () => ({ code: 'SCAN_SYNCING', error: 'public fixture pending' });
    f.api.getGrinRestoreOrigin = async () => ({ data: { version: 2, exists: known, start_height: known ? 0 : null,
      scan_height: known ? 0 : null, scan_generation: known ? 0 : null, completed_scan_generation: known ? -1 : null } });
    const retained = { xmr: 0, wow: 0, grin: 0 };
    const create = admitCreatedWalletScans(f.api, wallet, { userId: 'fixture', isNew: true, creationRequested: true }, rewind,
      { startHeights: retained, retainStartHeight: async () => { throw new Error('must retain original origin'); } });
    if (known) await create; else await assert.rejects(create);
    assert.deepEqual(retained, { xmr: 0, wow: 0, grin: 0 });
  }
});

test('legacy v1 retained-origin advertisement never admits unverified Grin history', async () => {
  const f = retainedOnlyFixture();
  f.api.getCapabilities = async () => ({ data: { ...f.caps, features: { grin_retained_origin: true },
    restore: { policy: 'bounded', max_depth_days: 365 } } } as never);
  await assert.rejects(planImportRestore(f.api, wallet, all(), { grinRewindHash: rewind }));
  assert(f.calls.every(call => !['plan', 'scan', 'register', 'grin-origin'].includes(call.method)));
});


test('only incomplete Grin generations are pending when scan height is below the saved origin', async () => {
  for (const completed of [-1, 1]) {
    const f = retainedOnlyFixture(), prior = all(); prior.assets.grin = { kind: 'skip' };
    const context = await planImportRestore(f.api, wallet, prior, { grinRewindHash: rewind });
    await admitImportRestore(f.api, wallet, { userId: 'fixture', isNew: false }, context, rewind);
    const saved = structuredClone(prior);
    f.api.getGrinRestoreOrigin = async () => ({ data: { version: 2, exists: true, start_height: 20,
      scan_height: 10, scan_generation: 1, completed_scan_generation: completed } });
    await assert.rejects(preflightImport(f.api, identity, all(), { verifyRetainedGrin: true, grinRewindHash: rewind }), error => {
      assert(error instanceof Error);
      const pending = 'code' in error && error.code === 'GRIN_HISTORY_PENDING';
      assert.equal(pending, completed === -1);
      return true;
    });
    assert.deepEqual(prior, saved); assertRestoreAssetReady(context, f.api, 'xmr');
    assert(f.calls.every(call => !['plan', 'scan', 'register'].includes(call.method)));
  }
});

test('legacy Create retains authoritative earlier Grin coverage when another device widened it', async () => {
  const f = retainedOnlyFixture(), kept: number[] = [];
  await admitCreatedWalletScans(f.api, wallet, { userId: 'fixture', isNew: true, creationRequested: true }, rewind, {
    startHeights: { xmr: 0, wow: 0, grin: 5 }, retainStartHeight: async () => {},
    retainAcknowledgedGrinOrigin: async height => { kept.push(height); },
  });
  assert.deepEqual(kept, [0]);
});

test('legacy Create without retained-origin evidence never narrows a known older Grin output', async () => {
  const f = fixture(), kept: number[] = [];
  f.api.getCapabilities = async () => ({ data: { ...f.caps, restore: { policy: 'bounded', max_depth_days: 365 } } });
  f.api.getLwsBalance = async () => ({ data: { start_height: 0 } }) as never;
  f.api.scanGrin = async () => ({ data: { outputs: [{ height: 4 }], total_balance: 0, last_pmmr_index: 0 } }) as never;
  await admitCreatedWalletScans(f.api, wallet, { userId: 'fixture', isNew: false, creationRequested: true }, rewind, {
    startHeights: { xmr: 0, wow: 0, grin: 5 }, retainStartHeight: async () => {},
    retainAcknowledgedGrinOrigin: async height => { kept.push(height); },
  });
  assert.deepEqual(kept, []);
});

test('five-chain server plans XMR and WOW while retaining Grin generation evidence', async () => {
  const { api, calls, caps } = fixture();
  caps.restore!.cryptonote_planning = { ...caps.restore!.planning!, privacy_view_key: true };
  delete caps.restore!.planning;
  caps.features.grin_retained_origin_v2 = true;
  caps.chains.grin.network = null;
  let generation = 1;
  api.getGrinRestoreOrigin = async () => ({ data: { version: 2, exists: true, start_height: 0, scan_height: 100,
    scan_generation: generation, completed_scan_generation: generation } });
  const plan = api.planWalletRestore;
  api.planWalletRestore = async request => {
    assert.deepEqual(request.selections.map(row => row.asset), ['xmr', 'wow']);
    assert.ok(request.selections.every(row => row.view_key));
    return plan(request);
  };
  await assert.rejects(preflightImport(api, identity, explicit()), /Grin/);
  const intent = explicit();
  intent.assets.grin = { kind: 'resume' };
  await preflightImport(api, identity, intent, { verifyRetainedGrin: true, grinRewindHash: rewind });
  const context = await planImportRestore(api, wallet, intent, { grinRewindHash: rewind });
  generation++;
  await assert.rejects(admitImportRestore(api, wallet, { userId: 'fixture', isNew: false }, context, rewind), /origin changed/);
  assert.equal(calls.some(call => call.method === 'scan'), false);
});
