// The normal suite must exercise the shipped wallet. The companion test runs
// the same cases in its own Node process with the legacy closed policy.
const closedFixture = process.env.SMIRK_TEST_CLOSED_WOW === '1'
  ? await import('./closed-wow-installation-fixture.mjs') : null;
import {closedLedgerInstall} from '../../__tests__/ordinary-source-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
// The test-only policy, when requested, loads before the application graph.
const {initializeWithArtifactDigest:initialize} = await import('@smirk/wasm');
const {ensureSessionSecrets} = await import('../../../../extension/src/popup/session-signing');
const {WalletKeystore,restoreUnlockedFromCache,serializeForSessionCache,reviveForSessionCache} = await import('../../keystore');
const {generateMnemonicPhrase} = await import('../../hd');
import type {PlatformStorage} from '../../state/platform';
const {ChromeLocalStorage,InMemoryStorage} = await import('../../state/platform');
const {api} = await import('../../api');
const {writeBackendConfig} = await import('../../api/backend-config');
const {chainProviders} = await import('../../chain/registry');
const {createWalletLwsMethods} = await import('../../api/wallet-lws');
const {canonicalJson} = await import('../../state/session-state');
import { hexToBytes } from '@noble/hashes/utils';
const {SmirkLwsProvider} = await import('../../chain/smirk-backend');
const {WalletWowSpendGate,assertDistinctPrivacySweepSource,assertDistinctWowSweepSource,assertPrivacySpendAdmission,assertWowSpendAdmission,wowLedgerLatchKey} = await import('../wow-spend-ledger');
import type {WalletWowLedgerSnapshot,WowSpendPlan,WowSpendRecord} from '../wow-spend-ledger-record';
const {privacySpendKind,validateWowSpendPlan,wowSpendPlanDigest,WOW_SPEND_ALGORITHM32,WOW_LEDGER_MAX_OPERATIONS,wowSpendPreparationDigest,validateWowLedgerSnapshot,wowLedgerDigest,wowLedgerNamespace,WowLedgerRefusal,appendWowBroadcastIntent,settleWowBroadcastIntent,assertWowBroadcastTransition,validateWowNativeSummary,wowWalletPublicIdentity} = await import('../wow-spend-ledger-record');

// Bind the actual selected-asset record owner in every extracted source closure.
function sourceFunction(...parts:string[]) {
  const compiled=new Function('privacySpendKind',...parts);
  return function(this:unknown,...args:unknown[]){return compiled.call(this,privacySpendKind,...args);};
}

test(closedFixture ? 'fixed producer data closes the actual module and rejects nonliteral or ambiguous input' : 'ordinary installation is enabled in the shipping graph', async context=>{
  if (!closedFixture) {
    const {WOW_SPEND_LEDGER_INSTALLATION_ENABLED} = await import('../wow-spend-ledger-policy');
    assert.equal(WOW_SPEND_LEDGER_INSTALLATION_ENABLED, true);
    return;
  }
  const {closeWowProducerData,wowProducerProjection} = closedFixture;
  const observed=wowProducerProjection();assert.ok(observed);assert.equal(observed.output,false);assert.equal(observed.otherBytesPreserved,true);
  context.diagnostic(JSON.stringify(observed));
  for(const literal of ['false','true']){const source='const before=1; const WOW_ORDINARY_OPERATION_PRODUCER_ENABLED='+literal+'; class Genuine {}';const result=closeWowProducerData(source);assert.equal(result.input,literal==='true');assert.equal(result.source,'const before=1; const WOW_ORDINARY_OPERATION_PRODUCER_ENABLED=false; class Genuine {}');}
  for(const source of ['const other=false;','const WOW_ORDINARY_OPERATION_PRODUCER_ENABLED=false; const WOW_ORDINARY_OPERATION_PRODUCER_ENABLED=true;','const WOW_ORDINARY_OPERATION_PRODUCER_ENABLED=Boolean(false);','function hidden(){const WOW_ORDINARY_OPERATION_PRODUCER_ENABLED=false;}','let WOW_ORDINARY_OPERATION_PRODUCER_ENABLED=false;'])assert.throws(()=>closeWowProducerData(source));
});

const h = (label: string): string => wowLedgerDigest(new TextEncoder().encode(label));
function plan(): WowSpendPlan {
  const ring = Array.from({ length: 22 }, (_, index) => ({ globalIndex: String(index), key32: h(`output:${index}`), commitment32: h(`commitment:${index}`) }));
  return { schema: 1, asset: 'wow', network: 'mainnet', algorithm32: WOW_SPEND_ALGORITHM32, walletPublicSpend32: h('wallet-public-spend'), walletPublicView32: h('wallet-public-view'),
    inputs: [{ publicKey32: ring[3]!.key32, transactionPublicKey32: h('transaction-public-key'), outputIndex: 0, globalIndex: '3', amount: '10000',
      commitment32: ring[3]!.commitment32, subaddress: { major: 0, minor: 1 }, keyImage32: h('key-image'), source: null, ring }],
    recipient: { address: 'WW', amount: '9000' }, change: { address: 'XX', subaddress: { major: 0, minor: 0 } }, feeRate: '1', feeMask: '1', maxFee: '5000', unlockTime: '0', memo: null };
}
function record(): WowSpendRecord {
  const p = plan();
  return { id32: h('operation'), kind: 'OrdinaryWow', phase: 'Reserved', plan: p, planDigest32: wowSpendPlanDigest(p), preparation: null, signed: null, observation: null,
    authorityHistory: [{ session32: h('session'), walletGeneration: 0, providerGeneration: 0, clientGeneration: 0, backendIdentity32: h('backend'),
      url: 'https://fixture.invalid/api/v1', dialect: 'namespaced', fence: h('lease-fence'), reservationRevision: 1, validUntil: '1999999999' }] };
}
function snapshot(operations: WowSpendRecord[] = []): WalletWowLedgerSnapshot {
  return { schema: 1, namespace: wowLedgerNamespace(h('fingerprint')), genesis: h('genesis'), revision: 1, fence: h('fence'), operations };
}
const copy = <T>(value: T): T => structuredClone(value);
function valid(value: WalletWowLedgerSnapshot): WalletWowLedgerSnapshot { return validateWowLedgerSnapshot(value, value.namespace); }

test('structural records copy input data and bind all selected ring and fee parameters', () => {
  const p = plan(), accepted = validateWowSpendPlan(p), digest = wowSpendPlanDigest(p);
  assert.notEqual(accepted.inputs, p.inputs);
  for (const mutate of [
    (value: WowSpendPlan) => { (value.recipient as { amount: string }).amount = '8999'; },
    (value: WowSpendPlan) => { (value as { maxFee: string }).maxFee = '6000'; },
    (value: WowSpendPlan) => { (value.inputs[0]!.ring[0] as { key32: string }).key32 = h('other-ring-key'); },
  ]) { const changed = copy(p); mutate(changed); assert.notEqual(wowSpendPlanDigest(changed), digest); }
  // A fee ceiling may exceed the eventual input change; the actual prepared fee must fit.
  assert.equal(accepted.maxFee, '5000');
});
test('malformed amounts, duplicate outputs, unsorted rings and mismatched real members refuse', () => {
  const variants: unknown[] = [ { ...plan(), recipient: { ...plan().recipient, amount: '09000' } }, { ...plan(), recipient: { ...plan().recipient, amount: '18446744073709551616' } }, { ...plan(), unlockTime: '1' },
    { ...plan(), inputs: [plan().inputs[0], plan().inputs[0]] }, { ...plan(), feeMask: '0' }, { ...plan(), asset: 'xmr' },
    { ...plan(), inputs: [{ ...plan().inputs[0], publicKey32: h('wrong-real-key') }] },
    { ...plan(), inputs: [{ ...plan().inputs[0], ring: [...plan().inputs[0]!.ring].reverse() }] },
    { ...plan(), inputs: [{ ...plan().inputs[0], outputIndex: Number.MAX_SAFE_INTEGER }] } ];
  for (const value of variants) assert.throws(() => validateWowSpendPlan(value), WowLedgerRefusal);
});
test('accessors, symbols, sparse arrays and unknown fields cannot enter encrypted records', () => {
  let invoked = false;
  const p = { ...plan() }; Object.defineProperty(p.recipient, 'amount', { get() { invoked = true; return '9000'; } });
  assert.throws(() => validateWowSpendPlan(p)); assert.equal(invoked, false);
  assert.throws(() => validateWowSpendPlan({ ...plan(), [Symbol('extra')]: true }));
  assert.throws(() => validateWowSpendPlan({ ...plan(), debug: true }));
  const sparse = copy(plan()); delete (sparse.inputs[0]!.ring as unknown[])[0];
  assert.throws(() => validateWowSpendPlan(sparse));
});
test('all post-preparation phases retain their key images; only positive early release removes a hold', () => {
  const first = record(), second = { ...record(), id32: h('second-operation') };
  assert.throws(() => valid(snapshot([first, second])));
  assert.equal(valid(snapshot([{ ...first, phase: 'ReleasedBeforePreparation' }, second])).operations.length, 2);
  for (const phase of ['PreparingStarted', 'Prepared', 'SigningStarted', 'Signed'] as const) {
    const changed = { ...first, phase };
    assert.throws(() => valid(snapshot([changed, second])));
  }
});
test('prepared recipe digest, actual fee, phase and exact signed bytes are bound', () => {
  const recipeHex = '12'.repeat(32), wireHex = '34'.repeat(32), p = record();
  const preparation = { algorithm32: p.plan.algorithm32, completeContext32: h('context'), recipeHex,
    digest32: wowSpendPreparationDigest(new Uint8Array(32).fill(0x12)), feeAtoms: '500', keyImages: [p.plan.inputs[0]!.keyImage32], unsignedDigest32: h('unsigned') };
  const prepared: WowSpendRecord = { ...p, phase: 'Prepared', preparation };
  assert.ok(valid(snapshot([prepared])));
  assert.throws(() => valid(snapshot([{ ...prepared, preparation: { ...preparation, feeAtoms: '1001' } }])));
  assert.throws(() => valid(snapshot([{ ...prepared, preparation: { ...preparation, recipeHex: '56'.repeat(32) } }])));
  const signed: WowSpendRecord = { ...prepared, phase: 'Signed', signed: { wireHex, txid: h('txid'), wireDigest32: wowLedgerDigest(new Uint8Array(32).fill(0x34)), preparationDigest32: preparation.digest32, attempts: [] } };
  assert.ok(valid(snapshot([signed])));
  assert.throws(() => valid(snapshot([{ ...signed, signed: { ...signed.signed!, wireHex: '78'.repeat(32) } }])));
  assert.throws(() => valid(snapshot([{ ...signed, phase: 'SigningStarted' }])));
  assert.throws(() => valid(snapshot([{ ...prepared, kind: 'NativeFollowerFunding' } as unknown as WowSpendRecord])));
});
async function fixture(storage: PlatformStorage = new InMemoryStorage()) {
  const owner = new WalletKeystore(storage);
  const password = randomBytes(24).toString('hex');
  const wallet = await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password });
  assert.ok(WalletKeystore.wowSpendGateFor(wallet) instanceof WalletWowSpendGate);
  return { storage, owner, wallet, password };
}
test('genuine custody authenticates the complete envelope and rejects copied codecs or wallets', async () => {
  const { owner, wallet } = await fixture();
  try {
    const codec = await owner.captureWowLedgerCodec(wallet), state = { ...snapshot(), namespace: codec.namespace }, sealed = codec.seal(state);
    assert.deepEqual(codec.open(sealed), state);
    WalletKeystore.assertWowLedgerCodec(codec, wallet);
    assert.throws(() => WalletKeystore.assertWowLedgerCodec({ ...codec }, wallet));
    await assert.rejects(owner.captureWowLedgerCodec({ ...wallet }));
    await assert.rejects(new WalletWowSpendGate(owner, new InMemoryStorage()).enter(wallet));
    for (const altered of [{ ...sealed, genesis: h('other') }, { ...sealed, revision: 2 }, { ...sealed, fence: h('other-fence') },
      { ...sealed, namespace: h('other-namespace') }, { ...sealed, ciphertext: new Uint8Array(sealed.ciphertext).fill(0) }]) assert.throws(() => codec.open(altered));
    await owner.lock(); assert.throws(() => codec.open(sealed));
  } finally { await owner.lock(); }
});
test('captured session expiration cannot be extended by modifying the wallet cache', async () => {
  const { owner, wallet } = await fixture(), originalNow = Date.now;
  try {
    const initial = originalNow(); wallet.sessionExpiresAtMs = initial + 60000;
    const codec = await owner.captureWowLedgerCodec(wallet);
    wallet.sessionExpiresAtMs = initial + 120000;
    Date.now = () => initial + 60001;
    assert.throws(() => codec.assertCurrent());
    Date.now = originalNow;
    assert.throws(() => codec.assertCurrent(), 'expired custody stays revoked');
  } finally { Date.now = originalNow; await owner.lock(); }
});
test('enrollment and missing browser storage stay closed', async () => {
  const { owner, wallet } = await fixture();
  try {
    const install=await closedLedgerInstall('wow',{WalletKeystore,qualifiedWallet:()=>false,fail:(cause:string)=>{throw new WowLedgerRefusal(cause as never);}});
    let touched=false;
    const storage=new Proxy({}, {get(){touched=true;throw Error('Unexpected storage access');}});
    await assert.rejects(install.call({owner,storage},wallet), error => error instanceof WowLedgerRefusal && error.cause === 'installation_closed');
    assert.equal(touched,false);
    await assert.rejects(owner.beginWowSpend(wallet));
  } finally { await owner.lock(); }
});

/** Synthetic terminal-only IDB/lock adapters. These do not qualify browser durability. */
function syntheticAbsence(systemLocks?: LockManager) {
  const originals = { navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'), indexedDB: Object.getOwnPropertyDescriptor(globalThis, 'indexedDB') };
  let dbProbes = 0, created = 0, held = 0;
  let existingRow: unknown, rowPresent = false;
  const database = { version: 1, objectStoreNames: { length: 1, contains: (name: string) => name === 'wallets' }, close() {},
    onversionchange: null,
    transaction: () => {
      let reads = 0;
      const tx = { durability:'strict', abort(){ queueMicrotask(()=>tx.onabort?.()); }, oncomplete: null as null | (() => void), onerror: null, onabort: null as null | (() => void), objectStore: () => {
        const read = (result: unknown) => {
          reads++;
          const request = { result: structuredClone(result), onsuccess: null as null | (() => void) };
          queueMicrotask(() => { request.onsuccess?.(); reads--; if (reads === 0) queueMicrotask(() => tx.oncomplete?.()); }); return request;
        };
        return { get: () => read(existingRow), getKey: (key: string) => read(rowPresent ? key : undefined), put: (value: unknown) => { existingRow = structuredClone(value); rowPresent = true; } };
      } }; return tx;
    },
  };
  const locks = { request: async <T>(_name: string, options: { signal?: AbortSignal }, callback: (lock: object) => Promise<T>) => {
    if (options.signal?.aborted) throw new DOMException('Revoked', 'AbortError');
    held++; try { return await callback({}); } finally { held--; }
  } };
  const idb = { open: () => {
    dbProbes++;
    const request = { result: database, onsuccess: null as null | (() => void), error: null as DOMException | null, transaction: { abort: () => {
      created--; queueMicrotask(() => { request.error = new DOMException('Creation aborted', 'AbortError'); request.onerror?.(); });
    } }, onupgradeneeded: null as null | ((event: { oldVersion: number }) => void), onerror: null as null | (() => void) };
    queueMicrotask(() => { if (rowPresent) request.onsuccess?.(); else { created++; request.onupgradeneeded?.({ oldVersion: 0 }); } }); return request;
  } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: systemLocks ?? locks } });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: idb });
  return { existing: (row: unknown) => { existingRow = row; rowPresent = true; }, probes: () => dbProbes, created: () => created, held: () => held,
    restore: () => { for (const key of ['navigator', 'indexedDB'] as const) { const descriptor = originals[key]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } } };
}
async function activeFixture(env: ReturnType<typeof syntheticAbsence>) {
  if (closedFixture) return fixture();
  const f = await fixture(persistentFixtureStorage());
  const codec = await f.owner.captureWowLedgerCodec(f.wallet);
  const state = {...snapshot(), namespace: codec.namespace};
  env.existing(codec.seal(state));
  await f.storage.set(wowLedgerLatchKey(f.wallet.fingerprint), {schema:1, fingerprint:f.wallet.fingerprint, namespace:codec.namespace, genesis:state.genesis, state:'Enrolled'});
  return f;
}

test('legacy admission requires positive terminal IDB absence and binds the exact SDK route epoch', async () => {
  const env = syntheticAbsence(), { owner, wallet, storage } = await fixture();
  const original = chainProviders.lws('wow');
  try {
    await writeBackendConfig(storage, { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() });
    if (!closedFixture) {
      await assert.rejects(owner.beginWowSpend(wallet), e => e instanceof WowLedgerRefusal && e.cause === 'ledger_enrollment_required');
      assert.equal(env.held(), 0);
      return;
    }
    const admission = await owner.beginWowSpend(wallet);
    assert.equal(admission.mode, 'legacy'); assert.ok(env.probes() > 0); assert.equal(env.created(), 0); assert.ok(env.held() > 0);
    admission.assertLegacySpend(); assertWowSpendAdmission(admission, wallet);
    assert.equal(assertPrivacySpendAdmission(admission,wallet,'wow'),admission);assert.throws(()=>assertPrivacySpendAdmission(admission,wallet,'xmr'));
    assert.throws(() => assertWowSpendAdmission({ ...admission }, wallet));
    chainProviders.setLws('wow', new SmirkLwsProvider('wow', api)); chainProviders.setLws('wow', original);
    assert.throws(() => admission.assertCurrent());
    await admission.close(); assert.equal(env.held(), 0); assert.throws(() => admission.assertCurrent());
  } finally { chainProviders.setLws('wow', original); await owner.lock(); env.restore(); }
});
test('malformed enrollment cannot fall back to legacy or create a fresh database', async () => {
  const env = syntheticAbsence(), { owner, wallet, storage } = await fixture();
  try {
    await writeBackendConfig(storage, { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() });
    await storage.set(wowLedgerLatchKey(wallet.fingerprint), null);
    await assert.rejects(owner.beginWowSpend(wallet));
    assert.equal(env.created(), 0); assert.equal(env.held(), 0);
    await storage.remove(wowLedgerLatchKey(wallet.fingerprint));
    await assert.rejects(owner.beginWowSpend(wallet), 'same-realm required latch survives deleted marker');
  } finally { await owner.lock(); env.restore(); }
});

test('generic sweep source derives its identity and refuses scalar aliases of current wallet funds', async () => {
  const { owner, wallet } = await fixture();
  try {
    assert.throws(() => assertDistinctWowSweepSource(wallet, wallet.keys.wow.privateSpendKey));
    const order = (1n << 252n) + 27742317777372353535851937790883648493n;
    let scalar = 0n;
    for (let index = 31; index >= 0; index--) scalar = (scalar << 8n) | BigInt(wallet.keys.wow.privateSpendKey[index]!);
    scalar += order;
    const alias = new Uint8Array(32);
    for (let index = 0; index < 32; index++) { alias[index] = Number(scalar & 255n); scalar >>= 8n; }
    try { assert.throws(() => assertDistinctWowSweepSource(wallet, alias)); }
    finally { alias.fill(0); }
    assert.doesNotThrow(() => assertDistinctWowSweepSource(wallet, new Uint8Array(32).fill(1)));
    assert.throws(() => assertDistinctWowSweepSource({ ...wallet }, new Uint8Array(32).fill(1)));
    assert.throws(() => assertDistinctWowSweepSource(wallet, new Uint8Array(32)));
  } finally { await owner.lock(); }
});

function persistentFixtureStorage(): ChromeLocalStorage {
  const values = new Map<string, unknown>();
  const listeners = new Set<(changes: Record<string, { newValue?: unknown }>, area: string) => void>();
  return new ChromeLocalStorage({ storage: {
    local: {
      async get(key) { const result: Record<string, unknown> = {}; for (const name of typeof key === 'string' ? [key] : key ?? [...values.keys()]) if (values.has(name)) result[name] = structuredClone(values.get(name)); return result; },
      async set(items) { for (const [key, value] of Object.entries(items)) { values.set(key, structuredClone(value)); for (const listener of listeners) listener({ [key]: { newValue: value } }, 'local'); } },
      async remove(keys) { for (const key of typeof keys === 'string' ? [keys] : keys) { values.delete(key); for (const listener of listeners) listener({ [key]: {} }, 'local'); } },
    },
    onChanged: { addListener: listener => { listeners.add(listener); }, removeListener: listener => { listeners.delete(listener); } },
  } });
}
test('an authenticated enrolled snapshot retains holds and refuses the legacy transaction producer', async () => {
  const env = syntheticAbsence(), { owner, wallet, storage } = await fixture(persistentFixtureStorage());
  try {
    await writeBackendConfig(storage, { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() });
    const codec = await owner.captureWowLedgerCodec(wallet), state = { ...snapshot([record()]), namespace: codec.namespace };
    env.existing(codec.seal(state));
    await storage.set(wowLedgerLatchKey(wallet.fingerprint), { schema: 1, fingerprint: wallet.fingerprint, namespace: codec.namespace, genesis: state.genesis, state: 'Enrolled' });
    const admission = await owner.beginWowSpend(wallet);
    try {
      assert.equal(admission.mode, 'ledger');
      assert.ok(admission.excludedKeyImages().has(state.operations[0]!.plan.inputs[0]!.keyImage32));
      assert.throws(() => admission.assertLegacySpend(), error => error instanceof WowLedgerRefusal && error.cause === 'fixed_wallet_producer_unavailable');
      const excluded = admission.excludedKeyImages() as Set<string>; excluded.clear();
      assert.ok(admission.excludedKeyImages().has(state.operations[0]!.plan.inputs[0]!.keyImage32));
    } finally { await admission.close(); }
    assert.equal(env.held(), 0);
  } finally { await owner.lock(); env.restore(); }
});
test('a stored snapshot without its enrollment marker is an orphan, never legacy absence', async () => {
  const env = syntheticAbsence(), { owner, wallet, storage } = await fixture(persistentFixtureStorage());
  try {
    await writeBackendConfig(storage, { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() });
    const codec = await owner.captureWowLedgerCodec(wallet); env.existing(codec.seal({ ...snapshot(), namespace: codec.namespace }));
    await assert.rejects(owner.beginWowSpend(wallet), error => error instanceof WowLedgerRefusal && error.cause === 'orphan_ledger');
    assert.equal(env.held(), 0);
  } finally { await owner.lock(); env.restore(); }
});
test('WOW ledger custody survives a genuine scoped-session round trip without retaining the phrase', async () => {
  const { owner, wallet } = await fixture();
  const runtime = globalThis as unknown as { chrome?: unknown }, previous = runtime.chrome;
  try {
    const full = await owner.captureWowLedgerCodec(wallet), state = { ...snapshot(), namespace: full.namespace }, sealed = full.seal(state);
    await initialize(await readFile(new URL('../../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm', import.meta.url)));
    runtime.chrome = { runtime: { getURL: () => 'https://fixture.invalid/wallet.wasm' } };
    await ensureSessionSecrets(wallet);
    const cache = reviveForSessionCache(serializeForSessionCache({ keys: wallet.keys, addresses: wallet.addresses, fingerprint: wallet.fingerprint, sessionSecrets: wallet.sessionSecrets })) as Parameters<typeof restoreUnlockedFromCache>[0];
    await owner.lock();
    const restored = restoreUnlockedFromCache(cache);
    owner.admitRestoredSession(restored, owner.captureSessionGeneration(), restored.fingerprint, true);
    assert.equal(restored.mnemonic, undefined); assert.equal(restored.seed, undefined);
    const scoped = await owner.captureWowLedgerCodec(restored);
    assert.deepEqual(scoped.open(sealed), state);
    await owner.lock(); assert.throws(() => scoped.open(sealed));
  } finally { runtime.chrome = previous; await owner.lock(); }
});

test('a present undefined IDB value is malformed storage, not evidence of an absent ledger', async () => {
  const env = syntheticAbsence(), { owner, wallet, storage } = await fixture(persistentFixtureStorage());
  try {
    await writeBackendConfig(storage, { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() });
    env.existing(undefined);
    await assert.rejects(owner.beginWowSpend(wallet), WowLedgerRefusal);
    env.existing(undefined);
    await assert.rejects(owner.beginWowSpend(wallet), error => error instanceof WowLedgerRefusal && error.cause === 'enrollment_missing');
    assert.equal(env.created(), 0); assert.equal(env.held(), 0);
  } finally { await owner.lock(); env.restore(); }
});

test('observer retirement failure still drains database and both admission locks', async t => {
  const env = syntheticAbsence(), { owner, wallet, storage } = await activeFixture(env);
  const subscribe = storage.subscribe.bind(storage);
  t.mock.method(storage, 'subscribe', (listener: (key: string) => void) => {
    const stop = subscribe(listener);
    return () => { stop(); throw new Error('Synthetic observer retirement failure.'); };
  });
  try {
    await writeBackendConfig(storage, { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() });
    const admission = await owner.beginWowSpend(wallet), closing = admission.close();
    assert.ok(admission.close() === closing);
    await assert.rejects(closing, error => error instanceof WowLedgerRefusal && error.cause === 'observer_retirement_failed');
    assert.equal(env.held(), 0); assert.throws(() => admission.assertCurrent());
    // A profile with no saved selection runs on the default backend (the live client is on it), so it is admitted.
    await storage.remove('smirk_backend_v1');
    const defaulted = await owner.beginWowSpend(wallet);
    await assert.rejects(defaulted.close(), error => error instanceof WowLedgerRefusal && error.cause === 'observer_retirement_failed');
    assert.equal(env.held(), 0);
  } finally { await owner.lock(); env.restore(); }
});

test(closedFixture ? 'new ordinary producers stay closed before plan getters, custody extraction or storage writes' : 'shipped ordinary producer reopens an actual held unsigned payment', async () => {
  await initialize(await readFile(new URL('../../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm',import.meta.url)));
  const env = syntheticAbsence(), { owner, wallet, storage } = await fixture(persistentFixtureStorage());
  try {
    await writeBackendConfig(storage, { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() });
    const codec = await owner.captureWowLedgerCodec(wallet), state = { ...snapshot([record()]), namespace: codec.namespace };
    // A retired session on this same backend may have a legacy identity digest.
    Object.assign(state.operations[0]!.authorityHistory[0]!, {url: api.getBaseUrl(), dialect: api.getWalletApiStyle()});
    env.existing(codec.seal(state));
    await storage.set(wowLedgerLatchKey(wallet.fingerprint), { schema: 1, fingerprint: wallet.fingerprint, namespace: codec.namespace, genesis: state.genesis, state: 'Enrolled' });
    const admission = await owner.beginWowSpend(wallet), gate = WalletKeystore.wowSpendGateFor(wallet); let observed = false;
    const inaccessiblePlan = new Proxy({} as WowSpendPlan, { get() { observed = true; throw new Error('Public test getter'); }, ownKeys() { observed = true; return []; } });
    const ref = Object.freeze({ type: 'wow-spend-operation' as const, operation32: h('operation') });
    try {
      if (!closedFixture) {
        const [held] = gate.listOrdinaryRecovery(admission);
        assert.equal(held?.phase, 'Reserved');
        assert.equal(held?.operation32, ref.operation32);
        await assert.rejects(gate.checkOrdinaryAvailability(admission),
          error => error instanceof WowLedgerRefusal && error.cause === 'ordinary_operation_unresolved');
        assert.deepEqual(gate.listOrdinaryRecovery(admission), [held], 'preflight must preserve the reservation');
        const image = state.operations[0]!.plan.inputs[0]!.keyImage32;
        assert.ok(admission.excludedKeyImages().has(image));
        await gate.releaseUnsignedOrdinary(admission, held!);
        await gate.checkOrdinaryAvailability(admission);
        assert.deepEqual(gate.listOrdinaryRecovery(admission), []);
        await admission.close();
        assert.equal(env.held(), 0);
        // Reopen from encrypted storage. A stale UI must not be able to replay
        // the release, and the original input must be selectable again.
        const reopened = await owner.beginWowSpend(wallet);
        try {
          assert.deepEqual(gate.listOrdinaryRecovery(reopened), []);
          assert.equal(reopened.excludedKeyImages().has(image), false);
          await assert.rejects(gate.releaseUnsignedOrdinary(reopened, held!),
            error => error instanceof WowLedgerRefusal && error.cause === 'ledger_snapshot_changed');
          await assert.rejects(gate.checkOrdinaryAvailability(reopened),
            error => error instanceof WowLedgerRefusal && error.cause === 'admission_revoked');
        } finally { await reopened.close(); }
        assert.equal(env.held(), 0);
        const fresh = await owner.beginWowSpend(wallet);
        try {
          await gate.checkOrdinaryAvailability(fresh);
          assert.equal(fresh.excludedKeyImages().has(image), false);
        } finally { await fresh.close(); }
        assert.equal(env.held(), 0);
        return;
      }
      for (const action of [() => gate.listOrdinaryRecovery(admission), () => gate.reserveOrdinary(admission, inaccessiblePlan), () => gate.resumeOrdinary(admission, h('operation')),
        () => gate.prepareAndSignExact(admission, ref), () => gate.releaseBeforePreparation(admission, ref), () => gate.releaseInterruptedPreparation(admission, ref),
        () => gate.broadcastSignedOnce(admission, ref), () => gate.reconcileSignedAttempt(admission, ref),
        () => gate.reserveOrdinary({ ...admission }, inaccessiblePlan)])
        assert.throws(action, error => error instanceof WowLedgerRefusal && error.cause === 'ordinary_operation_source_closed');
      await assert.rejects(gate.reserveOrdinaryWalletSend(admission, new Proxy({} as never, { get() { observed = true; throw Error('request getter'); } })),
        error => error instanceof WowLedgerRefusal && error.cause === 'ordinary_operation_source_closed');
      assert.equal(observed, false); assert.equal(env.held(), 2);
      assert.ok(admission.excludedKeyImages().has(state.operations[0]!.plan.inputs[0]!.keyImage32));
      assert.equal(codec.open(codec.seal(state)).operations[0]!.phase, 'Reserved');
    } finally { await admission.close(); }
    assert.equal(env.held(), 0);
  } finally { await owner.lock(); env.restore(); }
});

test('ordinary recovery summaries expose bounded active and historical rows without private payloads', async () => {
  const ts = await import('typescript'), source = await readFile(new URL('../wow-spend-ledger.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('ledger.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const cls = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'WalletWowSpendGate');
  assert.ok(cls && ts.isClassDeclaration(cls));
  const method = cls.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(ast) === 'listOrdinaryRecovery'); assert.ok(method);
  const code = ts.transpileModule(`class Probe {${method.getText(ast)}}; return Probe`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const Probe = sourceFunction(code)(), probe = new Probe(), admission = {};
  const first = record(), signed = { ...record(), id32: h('signed'), phase: 'Signed', preparation: { feeAtoms: '500', recipeHex: 'secret-recipe' },
    signed: { txid: h('signed-tx'), wireHex: 'private-wire', attempts: [{ state: 'unknown' }] } };
  let live = true, checks = 0; const session = { snapshot: { operations: [first, signed, { ...first, kind: 'FollowerWow' },
    { ...first, phase: 'ReleasedBeforePreparation' }, { ...signed, id32:h('submitted'), signed: { ...signed.signed, attempts: [{ state: 'submitted' }] } }] },
    current() { checks++; if (!live) throw Error('stale'); } };
  probe.operationSession = (value: unknown) => { assert.equal(value, admission); return session; };
  const rows = probe.listOrdinaryRecovery(admission); assert.deepEqual(rows.map((row: {operation32:string})=>row.operation32),[first.id32,signed.id32,h('submitted')]); assert.ok(Object.isFrozen(rows) && rows.every(Object.isFrozen));
  assert.equal(rows[0].operation32, first.id32); assert.equal(rows[1].transaction32, signed.signed.txid); assert.equal(rows[1].attempt, 'unknown');
  assert.ok(!JSON.stringify(rows).includes('secret-recipe')); assert.ok(!JSON.stringify(rows).includes('private-wire'));
  assert.ok(!JSON.stringify(rows).includes(first.plan.inputs[0]!.keyImage32)); assert.ok(checks >= 2);
  live = false; assert.throws(() => probe.listOrdinaryRecovery(admission), /stale/);
});

test('fixed ordinary producer refuses unresolved intent before a fresh source query', async () => {
  const ts = await import('typescript');
  const text = await readFile(new URL('../wow-spend-ledger.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('ledger.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const cls = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'WalletWowSpendGate');
  assert.ok(cls && ts.isClassDeclaration(cls));
  const method = cls.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(ast) === 'reserveOrdinaryWalletSend');
  assert.ok(method);
  const code = ts.transpileModule(`class Probe {${method.getText(ast)}}; return Probe`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let queries = 0, reservations = 0;
  const fail = (cause: string): never => { throw new WowLedgerRefusal(cause); };
  const unresolved = await c1Private('assertNoUnresolvedOrdinary', { fail });
  const refresh = await c1Private('refreshObservedOrdinary', { observeOrdinaryInclusion: () => { throw Error('unexpected confirmation read'); } });
  const Probe = sourceFunction('queryOrdinaryPlan', 'fail', 'assertNoUnresolvedOrdinary', 'refreshObservedOrdinary', 'WOW_LEDGER_MAX_OPERATIONS', code)(async () => { queries++; return plan(); }, fail, unresolved, refresh, WOW_LEDGER_MAX_OPERATIONS);
  const probe = new Probe();
  const session = { busy: false, confirmedOrdinary: new Set<string>(), snapshot: { operations: [{ ...record(), kind: 'OrdinaryWow', phase: 'Signed', signed: { attempts: [{ state: 'unknown' }] } }] }, current() {}, reviewNeedsRenewal: () => false };
  probe.operationSession = () => session;
  probe.reserveOrdinary = () => { reservations++; return { reference: {}, committed: Promise.resolve({ phase: 'Reserved' }) }; };
  const request = { recipient: 'WW', amountAtomic: '1000', sweep: false, excludedKeyImages: new Set<string>(), authorizeFee:async()=>{} };
  await assert.rejects(probe.reserveOrdinaryWalletSend({}, request), error => error instanceof WowLedgerRefusal && error.cause === 'ordinary_operation_unresolved');
  assert.equal(queries, 0); assert.equal(reservations, 0);
  session.snapshot.operations = [];
  const reserved = await probe.reserveOrdinaryWalletSend({}, request);
  assert.equal(queries, 1); assert.equal(reservations, 1);
  assert.equal(reserved.amountAtomic, plan().recipient.amount);
  await probe.reserveOrdinaryWalletSend({}, { ...request, amountAtomic: '0', sweep: true });
  assert.equal(queries, 2);
  session.snapshot.operations=Array.from({length:WOW_LEDGER_MAX_OPERATIONS},()=>({...record(),kind:'OrdinaryWow',phase:'Signed',signed:{attempts:[{state:'unknown'}]}}));
  await assert.rejects(probe.reserveOrdinaryWalletSend({},request),error=>error instanceof WowLedgerRefusal&&error.cause==='ordinary_operation_unresolved');
  assert.equal(queries,2);
});

test('slow ordinary fee review replans at most once with identical tender and no durable retry', async () => {
  const ts = await import('typescript'), text = await readFile(new URL('../wow-spend-ledger.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('ledger.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const cls = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'WalletWowSpendGate');
  assert.ok(cls && ts.isClassDeclaration(cls));
  const method = cls.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(ast) === 'reserveOrdinaryWalletSend');
  assert.ok(method);
  const code = ts.transpileModule(`class Probe {${method.getText(ast)}}; return Probe`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const fail = (cause: string): never => { throw new WowLedgerRefusal(cause); };
  const unresolved = await c1Private('assertNoUnresolvedOrdinary', { fail });
  const refresh = await c1Private('refreshObservedOrdinary', { observeOrdinaryInclusion: () => assert.fail('unexpected confirmation read') });
  const terms = await c1Private('ordinaryReviewTerms', {});
  for (const asset of ['wow', 'xmr'] as const) {
    for (const scenario of ['unchanged', 'sweep', 'almost-expired', 'fee', 'amount', 'input', 'source', 'cancel', 'replan-expired', 'commit-unknown'] as const) {
      const events: string[] = [], wallet = {}, cancellation = new AbortController();
      const first = { close: async () => { events.push('close original'); } };
      const renewed = { close: async () => { events.push('close renewed'); } };
      let elapsed = 0;
      const flag = () => { if (cancellation.signal.aborted) fail('admission_revoked'); };
      const session = { busy: false, confirmedOrdinary: new Set(), snapshot: { operations: [] }, wallet,
        signal: cancellation.signal, reviewBinding: ['source'], reviewNeedsRenewal() { flag(); return elapsed >= 15_000; },
        current() { flag(); if (elapsed >= 30_000) fail('operation_lifetime_or_module_changed'); } };
      const next = { ...session, reviewBinding: [scenario === 'source' ? 'changed' : 'source'],
        current() { flag(); if (scenario === 'replan-expired' && elapsed >= 61_000) fail('operation_lifetime_or_module_changed'); } };
      const original = plan();
      const Probe = sourceFunction('queryOrdinaryPlan', 'ordinaryReviewTerms', 'fail', 'assertNoUnresolvedOrdinary', 'refreshObservedOrdinary', 'WOW_LEDGER_MAX_OPERATIONS', code)(
        async (lease: unknown) => {
          events.push('plan');
          if (lease === session) return original;
          elapsed = 61_000;
          return { ...original, maxFee: scenario === 'fee' ? '11' : scenario === 'sweep' ? '5001' : original.maxFee,
            recipient: { ...original.recipient, amount: scenario === 'amount' ? '2000' : scenario === 'sweep' ? '8999' : original.recipient.amount },
            inputs: original.inputs.map(input => ({ ...input, keyImage32: scenario === 'input' ? 'bc'.repeat(32) : input.keyImage32,
              ring: [...input.ring].reverse() })) };
        }, terms, fail, unresolved, refresh, WOW_LEDGER_MAX_OPERATIONS);
      const probe = new Probe();
      probe.asset = asset;
      probe.operationSession = (admission: unknown) => admission === first ? session : next;
      probe.enter = async (owner: unknown, signal: unknown) => {
        assert.equal(owner, wallet); assert.equal(signal, cancellation.signal);
        events.push('enter renewed'); return renewed;
      };
      probe.reserveOrdinary = (admission: unknown, reservedPlan: unknown) => {
        if (scenario === 'sweep') assert.equal(reservedPlan, original);
        assert.equal(admission, renewed);
        events.push('reserve');
        return { reference: {}, committed: scenario === 'commit-unknown'
          ? Promise.reject(new WowLedgerRefusal('database_write_unknown')) : Promise.resolve({ phase: 'Reserved' }) };
      };
      const pending = probe.reserveOrdinaryWalletSend(first, { recipient: 'WW', amountAtomic: '1000', sweep: scenario === 'sweep',
        excludedKeyImages: new Set(), authorizeFee: async () => {
          events.push('review');
          elapsed = scenario === 'almost-expired' ? 29_000 : 31_000;
          if (scenario === 'cancel') cancellation.abort();
          return () => { events.push('consume'); };
        } });
      if (scenario === 'unchanged' || scenario === 'sweep' || scenario === 'almost-expired') {
        assert.equal((await pending).admission, renewed);
        assert.deepEqual(events, ['plan', 'review', 'close original', 'enter renewed', 'plan', 'consume', 'reserve']);
        continue;
      }
      const cause = { cancel: 'admission_revoked', source: 'ordinary_fee_review_source_changed',
        'replan-expired': 'operation_lifetime_or_module_changed', 'commit-unknown': 'database_write_unknown' }[scenario]
        ?? 'ordinary_fee_plan_changed';
      await assert.rejects(pending, (error: unknown) => error instanceof WowLedgerRefusal && error.cause === cause);
      assert.equal(events.filter(event => event === 'review').length, 1);
      assert.equal(events.filter(event => event === 'enter renewed').length, scenario === 'cancel' ? 0 : 1);
      assert.equal(events.filter(event => event === 'reserve').length, scenario === 'commit-unknown' ? 1 : 0);
      assert.equal(events.filter(event => event === 'consume').length, scenario === 'commit-unknown' ? 1 : 0);
      if (scenario !== 'cancel') assert.equal(events.at(-1), 'close renewed');
    }
  }
});

test('held ordinary queries cannot reserve after another send becomes Reserved or SignedUnknown', async () => {
  const ts = await import('typescript'), source = await readFile(new URL('../wow-spend-ledger.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('ledger.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const cls = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'WalletWowSpendGate');
  assert.ok(cls && ts.isClassDeclaration(cls));
  const method = cls.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(ast) === 'reserveOrdinaryWalletSend');
  assert.ok(method);
  const code = ts.transpileModule(`class Probe {${method.getText(ast)}}; return Probe`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const fail = (cause: string): never => { throw new WowLedgerRefusal(cause); };
  const unresolved = await c1Private('assertNoUnresolvedOrdinary', { fail });
  for (const phase of ['Reserved', 'SignedUnknown', 'same-turn'] as const) {
    const held: Array<() => void> = [], session = { busy: false, confirmedOrdinary: new Set<string>(), snapshot: { operations: [] as Array<{kind:string;phase:string;signed?:{attempts:Array<{state:string}>}}> }, current() {}, reviewNeedsRenewal: () => false };
    let finishCommit!: () => void, reservations = 0;
    const refresh = await c1Private('refreshObservedOrdinary', { observeOrdinaryInclusion: () => { throw Error('unexpected confirmation read'); } });
    const Probe = sourceFunction('queryOrdinaryPlan', 'fail', 'assertNoUnresolvedOrdinary', 'refreshObservedOrdinary', 'WOW_LEDGER_MAX_OPERATIONS', code)(
      () => new Promise<WowSpendPlan>(resolve => { held.push(() => resolve(plan())); }), fail, unresolved, refresh, WOW_LEDGER_MAX_OPERATIONS);
    const probe = new Probe(); probe.operationSession = () => session;
    probe.reserveOrdinary = () => {
      reservations++; session.busy = true;
      const committed = new Promise(resolve => { finishCommit = () => {
        session.snapshot.operations.push(phase === 'SignedUnknown'
          ? { ...record(), kind: 'OrdinaryWow', phase: 'Signed', signed: { attempts: [{ state: 'unknown' }] } }
          : { ...record(), kind: 'OrdinaryWow', phase: 'Reserved' });
        session.busy = false; resolve({ phase: 'Reserved' });
      }; });
      return { reference: {}, committed };
    };
    const request = { recipient: 'WW', amountAtomic: '1000', sweep: false, excludedKeyImages: new Set<string>(), authorizeFee:async()=>{} };
    const first = probe.reserveOrdinaryWalletSend({}, request), second = probe.reserveOrdinaryWalletSend({}, request);
    await Promise.resolve(); assert.equal(held.length, 2);
    held[0]!();
    if (phase === 'same-turn') held[1]!();
    for(let turn=0;turn<10&&reservations===0;turn++)await Promise.resolve();
    assert.equal(reservations, 1);
    if (phase !== 'same-turn') { finishCommit(); await first; held[1]!(); }
    await assert.rejects(second, error => error instanceof WowLedgerRefusal && error.cause === 'ordinary_operation_unresolved');
    if (phase === 'same-turn') { finishCommit(); await first; }
    assert.equal(reservations, 1);
  }
});

test('ordinary reservation checks latest durable state after its awaited fence', async () => {
  const ts = await import('typescript'), source = await readFile(new URL('../wow-spend-ledger.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('ledger.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const cls = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'WalletWowSpendGate');
  assert.ok(cls && ts.isClassDeclaration(cls));
  const method = cls.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(ast) === 'reserveOrdinary');
  assert.ok(method);
  const code = ts.transpileModule(`class Probe {${method.getText(ast)}}; return Probe`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const fail = (cause: string): never => { throw new WowLedgerRefusal(cause); };
  const unresolved = await c1Private('assertNoUnresolvedOrdinary', { fail });
  const queue = await c1Private('queueOperation', { WowLedgerRefusal });
  let release!: () => void, writes = 0;
  const held = new Promise<void>(resolve => { release = resolve; });
  const Probe = sourceFunction('validateWowSpendPlan', 'assertLocalOrdinaryOwnership', 'qualifiedAdmission', 'assertNoUnresolvedOrdinary',
    'exactOrdinarySweepPlans', 'randomId', 'operationRef', 'queueOperation', 'rotateOperationFence', 'wowSpendPlanDigest', 'persistOperationSnapshot', 'operationSummary', 'operationRow', 'WOW_LEDGER_MAX_OPERATIONS', 'fail', 'ordinaryWowStorageBudget', code)(
      (value:unknown) => value, () => {}, () => false, unresolved, new WeakSet(), () => h('new-operation'), () => ({}), queue,
      () => held, () => h('plan-digest'), async () => { writes++; }, () => ({}), () => ({}), 256, fail, await c1Private('ordinaryWowStorageBudget', {fail}));
  const session = { busy: false, poisoned: false, current() {}, tasks: new Set<Promise<unknown>>(), admission: { async close() {} },
    snapshot: { operations: [] as Array<{kind:string;phase:string}>, revision: 1 }, authority() { return {}; } };
  const probe = new Probe(); probe.operationSession = () => session;
  const reserved = probe.reserveOrdinary({}, plan());
  await Promise.resolve();
  session.snapshot.operations.push({ ...record(), kind: 'OrdinaryWow', phase: 'Reserved' });
  release();
  await assert.rejects(reserved.committed, error => error instanceof WowLedgerRefusal && error.cause === 'ordinary_operation_unresolved');
  assert.equal(writes, 0);
});

test('replacing the fee estimator during an output read refuses before ordinary reservation', async () => {
  const ts = await import('typescript'), source = await readFile(new URL('../wow-spend-ledger.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('ledger.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const cls = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'WalletWowSpendGate');
  assert.ok(cls && ts.isClassDeclaration(cls));
  const enter = cls.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(ast) === 'enter');
  const send = cls.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(ast) === 'reserveOrdinaryWalletSend');
  assert.ok(enter && send);
  const declaration = (name: string) => {
    let found: import('typescript').VariableDeclaration | undefined;
    const visit = (node: import('typescript').Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) found = node;
      ts.forEachChild(node, visit);
    };
    visit(enter); assert.ok(found?.initializer); return found.initializer.getText(ast);
  };
  const fail = (cause: string): never => { throw new WowLedgerRefusal(cause); };
  const methods = { prepare() {}, validatePreparation() {}, signExact() {}, validateSigned() {} };
  const monero = { deriveOutputKeyImage() {}, estimateFee() {} };
  const wallet = { addresses: { wow: 'WW' } };
  const began = Date.now(), beganMono = performance.now(), owner = { captureSessionGeneration: () => 1 };
  const currentCode = ts.transpileModule(`const capturedModule=walletWasmArtifactDigest(),moduleMethods=${declaration('moduleMethods')};let revoked=false;const operationCurrent=${declaration('operationCurrent')};return operationCurrent`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const current = sourceFunction('walletPrivacySpend', 'monero', 'walletWasmArtifactDigest', 'current', 'qualificationWallets', 'qualificationCurrent',
    'canonicalJson', 'wallet', 'fail', 'began', 'beganMono', 'generation', 'last', 'lastMono', 'validUntil', currentCode)
    .call({ owner,asset:'wow' }, {forAsset(asset:string){assert.equal(asset,'wow');return methods;}}, monero, () => ({ state: 'ready' }), () => {}, new WeakMap(), () => {}, canonicalJson,
      wallet, fail, began, beganMono, 1, began, beganMono, began + 30000);
  const own = await c1Private('ownWowBoundedIo', { WowLedgerRefusal });
  const query = await c1Private('ordinaryQuery', { ownWowBoundedIo: own, fail });
  let release!: () => void, reservations = 0, queried = false;
  const held = new Promise(resolve => { release = () => resolve({ data: { outputs: [], per_byte_fee: 1, fee_mask: 1 } }); });
  const provider = {};
  const session = { gate:{asset:'wow'}, current, busy: false, confirmedOrdinary: new Set<string>(), snapshot: { operations: [] }, tasks: new Set<Promise<unknown>>(), signal: new AbortController().signal,
    deadline: began + 30000, monotonicDeadline: beganMono + 30000, provider, wallet,
    listOutputs: (_address:string,_view:string,options:{trackTerminal:(promise:Promise<unknown>)=>void}) => { queried=true; options.trackTerminal(held.then(() => {})); return held; },
    getRandomOutputs: async () => { throw Error('unexpected decoy read'); } };
  const sendCode = ts.transpileModule(`class Probe {${send.getText(ast)}}; return Probe`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const unresolved = await c1Private('assertNoUnresolvedOrdinary', { fail });
  const refresh = await c1Private('refreshObservedOrdinary', { observeOrdinaryInclusion: () => { throw Error('unexpected confirmation read'); } });
  const Probe = sourceFunction('queryOrdinaryPlan', 'fail', 'assertNoUnresolvedOrdinary', 'refreshObservedOrdinary', 'WOW_LEDGER_MAX_OPERATIONS', sendCode)(
    async () => { await query(session, 'outputs', 'view', 0); return plan(); }, fail, unresolved, refresh, WOW_LEDGER_MAX_OPERATIONS);
  const probe = new Probe(); probe.operationSession = () => session;
  probe.reserveOrdinary = () => { reservations++; return { reference: {}, committed: Promise.resolve({ phase: 'Reserved' }) }; };
  const pending = probe.reserveOrdinaryWalletSend({}, { recipient: 'WW', amountAtomic: '1000', sweep: false, excludedKeyImages: new Set(), authorizeFee:async()=>{} });
  await Promise.resolve(); assert.equal(queried, true); monero.estimateFee = () => 'replaced'; release();
  await assert.rejects(pending, error => error instanceof WowLedgerRefusal && error.cause === 'operation_lifetime_or_module_changed');
  assert.equal(reservations, 0);
});


// These source-bound models exercise private guards only, never qualification custody.
async function c1Private(name: string, dependencies: Record<string, unknown>): Promise<(...args: unknown[]) => unknown> {
  dependencies = { allWowLedgerRows: (await import('../wow-spend-ledger-record')).allWowLedgerRows, canonicalJson, WOW_LEDGER_MAX_PREPARATION: 4*1024*1024, WOW_LEDGER_MAX_WIRE: 1_000_000, assertOrdinaryLedgerBudget: (await import('../spend-ledger-backup')).assertOrdinaryLedgerBudget, ...dependencies };

  const ts = await import('typescript'), source = await readFile(new URL('../wow-spend-ledger.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('owner.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const node = ast.statements.find(value => ts.isFunctionDeclaration(value) && value.name?.text === name);
  assert.ok(node && ts.isFunctionDeclaration(node));
  const js = ts.transpileModule(node.getText(ast).replace(/^export /, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  return sourceFunction(...Object.keys(dependencies), js + '; return ' + name)(...Object.values(dependencies)) as (...args: unknown[]) => unknown;
}
test('C1 shipping entry is closed before platform, wallet, codec or native access', async () => {
  const { createWowOrdinaryLedgerQualification, resumeWowOrdinaryLedgerQualification, wowOrdinaryLedgerQualificationFailure } = await import('../wow-spend-ledger');
  for (const [index, invoke] of [() => createWowOrdinaryLedgerQualification('public-inert-password', new AbortController().signal),
    () => resumeWowOrdinaryLedgerQualification('public-inert-password', {} as never, new AbortController().signal)].entries()) {
    await assert.rejects(invoke(), error => wowOrdinaryLedgerQualificationFailure(error).cause === (index === 0 ? 'qualification_closed' : 'qualification_attempt'));
  }
  for (const value of [new Error('PRIVATE_CANARY'), undefined, false, { get cause() { throw new Error('PRIVATE_CANARY'); } }])
    assert.deepEqual(wowOrdinaryLedgerQualificationFailure(value), { cause: 'qualification_failed' });
});
test('C1 restart association requires every original field and never evaluates accessors', async () => {
  const refuse = () => { throw new Error('fixed-refusal'); };
  const check = await c1Private('assertQualificationAssociation', { qualificationRefuse: refuse });
  const association = { schema: 1, build32: h('build'), wallet32: h('wallet'), namespace32: h('namespace'), genesis32: h('genesis'),
    fixture32: h('complete-nonchain-fixture'), rows32: h('all-original-authenticated-rows'), interruptedWire32: h('interrupted-wire') };
  check(association, { ...association });
  for (const key of Object.keys(association)) {
    const changed = { ...association, [key]: 'different' }; assert.throws(() => check(association, changed));
    const missing = { ...association }; delete (missing as Record<string, unknown>)[key]; assert.throws(() => check(association, missing));
  }
  let invoked = false;
  const accessor = { ...association }; Object.defineProperty(accessor, 'rows32', { get() { invoked = true; return association.rows32; } });
  assert.throws(() => check(association, accessor)); assert.equal(invoked, false);
  assert.throws(() => check(association, { ...association, extraAuthenticatedRow: true }));
});
test('C1 full fixture association rejects missing, changed, extra and chain-backed rows', async () => {
  const cases = ['released','reserved','preparing','prepare-returned','prepared','sign-returned','signed-readback','primary','subaddress'];
  const phases = ['ReleasedBeforePreparation','Reserved','PreparingStarted','PreparingStarted','Prepared','SigningStarted','Signed','Signed','Signed'];
  const check = await c1Private('qualificationAssociation', { QUALIFICATION_CASES: cases, QUALIFICATION_PHASES: phases,
    qualificationRefuse: () => { throw new Error('fixed-refusal'); }, wowLedgerDigest, canonicalJson: (v: unknown) => JSON.stringify(v) });
  const q = { module: 'inert-build', wallet: { fingerprint: h('wallet') }, interruptedWire32: h('wire') };
  const state = { namespace: h('namespace'), genesis: h('genesis'), operations: cases.map((_,i) => ({ ...record(), id32: h(String(i)), phase: phases[i],
    plan: { ...plan(), inputs: [{ ...plan().inputs[0], subaddress: { major: 0, minor: i === 8 ? 1 : 0 } }] } })) };
  const first = check(q, state); assert.ok(first);
  for (const changed of [{ ...state, operations: state.operations.slice(1) }, { ...state, operations: [...state.operations, state.operations[0]] },
    { ...state, operations: state.operations.map((row,i) => i ? row : { ...row, phase: 'Signed' }) },
    { ...state, operations: state.operations.map((row,i) => i ? row : { ...row, plan: { ...row.plan, inputs: [{ ...row.plan.inputs[0], source: { height: 1 } }] } }) }])
    assert.throws(() => check(q, changed));
  const mutated = structuredClone(state); (mutated.operations[0]!.authorityHistory[0]! as { fence: string }).fence = h('changed');
  assert.notDeepEqual(check(q, mutated), first);
});
test('C1 private wallet brand cannot be copied, or used on another gate', async () => {
  const originals = new WeakMap<object, unknown>(), gate = {}, wallet = {}, owner = { gate };
  let observed = 0;
  const check = await c1Private('qualifiedWallet', { qualificationWallets: originals, qualificationCurrent: (value: unknown) => { assert.equal(value, owner); observed++; } });
  assert.equal(check(gate, wallet), false); originals.set(wallet, owner);
  assert.equal(check({}, wallet), false); assert.equal(check(gate, { ...wallet }), false);
  assert.equal(check(gate, wallet), true); assert.equal(observed, 1);
});
test('C1 durable fault is one-use and cannot observe another wallet', async () => {
  const wallets = new WeakMap<object, unknown>(), faults = new WeakSet<object>(), wallet = {}, events: unknown[] = [];
  const q = { case: 'primary', events, began: performance.now(), fault: 'readback:Prepared', faultObserved: false };
  const boundary = await c1Private('qualificationBoundary', { qualificationWallets: wallets, qualificationFaults: faults,
    qualificationCurrent: () => {}, qualificationRefuse: () => { throw new Error('fixed-refusal'); }, WowLedgerRefusal });
  boundary({ wallet }, 'readback', { phase: 'Prepared' }); assert.equal(events.length, 0);
  wallets.set(wallet, q);
  assert.throws(() => boundary({ wallet }, 'readback', { phase: 'Prepared' }), error => faults.has(error as object));
  assert.equal(q.fault, null); assert.equal(q.faultObserved, true);
  boundary({ wallet }, 'readback', { phase: 'Prepared' }); assert.equal(events.length, 2);
});

test('C1 actual orchestration finalizer joins every cleanup and preserves an undefined primary', async () => {
  const errors = new WeakMap<object, string>(), order: string[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  class ModelOwner { async lock() { order.push('custody-close'); await held; throw null; } }
  const run = await c1Private('runQualification', {
    qualificationAttempted: false, qualificationBuild: () => 'inert-build', qualificationPlatform: () => ({}),
    qualificationRefuse: () => { throw new Error('fixed-refusal'); }, ChromeLocalStorage: class {}, WalletKeystore: ModelOwner,
    lock: async () => ({ close: async () => { order.push('profile-close'); throw false; } }), WALLET_SPEND_PROFILE_LOCK: 'inert-profile',
    qualificationInventory: async () => { throw undefined; }, qualificationErrors: errors,
    wowOrdinaryLedgerQualificationFailure: () => ({ cause: 'qualification_failed' }),
  });
  let settled = false;
  const pending = (run('public-inert-password', new AbortController().signal, true) as Promise<unknown>).finally(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ['profile-close','custody-close']); assert.equal(settled, false);
  release(); await assert.rejects(pending, error => {
    assert.ok(error instanceof AggregateError); assert.deepEqual(error.errors, [undefined,false,null]);
    assert.equal(errors.get(error), 'qualification_failed'); return true;
  });
});


async function c1ExpectedCatch(cause: string) {
  const ts = await import('typescript'), source = await readFile(new URL('../wow-spend-ledger.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('owner.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let clause: import('typescript').CatchClause | undefined;
  const walk = (node: import('typescript').Node) => {
    if (ts.isCatchClause(node)) {
      let matched = false;
      const find = (n: import('typescript').Node) => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'expectedQualificationLedgerRefusal'
          && n.arguments[1] && ts.isStringLiteral(n.arguments[1]) && n.arguments[1].text === cause) matched = true;
        ts.forEachChild(n, find);
      }; find(node.block);
      if (matched) { assert.equal(clause, undefined); clause = node; }
    }
    ts.forEachChild(node, walk);
  }; walk(ast); assert.ok(clause);
  const canonical = await c1Private('canonicalQualificationLedgerCause', { WowLedgerRefusal });
  const expected = await c1Private('expectedQualificationLedgerRefusal', { canonicalQualificationLedgerCause: canonical });
  const js = ts.transpileModule('function run(input: unknown, row: {phase:string}) { let refused=false; try { throw input; } '
    + (clause as import('typescript').CatchClause).getText(ast) + '; return refused; }', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  return sourceFunction('expectedQualificationLedgerRefusal', js + '; return run;')(expected) as (value: unknown, row: {phase:string}) => boolean;
}
test('C1 actual expected-refusal catches preserve unexpected and hostile first values through retirement', async () => {
  const { wowOrdinaryLedgerQualificationFailure } = await import('../wow-spend-ledger');
  const inspectionFailure = new Error('PRIVATE_CANARY'); let accessorCalls = 0;
  const hostile = new Proxy({}, { getPrototypeOf() { throw inspectionFailure; } });
  const accessor = new WowLedgerRefusal('revision_conflict'); Object.defineProperty(accessor,'cause',{get(){accessorCalls++;throw inspectionFailure;}});
  for (const cause of ['revision_conflict','preparation_not_replayable']) {
    const inspect = await c1ExpectedCatch(cause);
    assert.equal(inspect(new WowLedgerRefusal(cause), {phase:'PreparingStarted'}), true);
    const wrong = new WowLedgerRefusal('operation_lifetime_or_module_changed');
    for (const primary of [wrong, new Error('PRIVATE_CANARY'), undefined,false,null,0,hostile,accessor]) {
      const errors = new WeakMap<object,string>(), cleanup = new WowLedgerRefusal('wallet_changed');
      class ModelOwner { async lock() { throw cleanup; } }
      const run = await c1Private('runQualification', {
        qualificationAttempted: false, qualificationBuild: () => 'inert-build', qualificationPlatform: () => ({}),
        qualificationRefuse: () => { throw new Error('fixed-refusal'); }, ChromeLocalStorage: class {}, WalletKeystore: ModelOwner,
        lock: async () => ({close:async()=>{throw false;}}), WALLET_SPEND_PROFILE_LOCK:'inert-profile',
        qualificationInventory:async()=>{inspect(primary,{phase:'PreparingStarted'});throw new Error('unexpected expected-match');},
        qualificationErrors: errors, wowOrdinaryLedgerQualificationFailure,
      });
      await assert.rejects(run('public-inert-password', new AbortController().signal, true) as Promise<unknown>, error => {
        assert.ok(error instanceof AggregateError); assert.equal(error.errors[0],primary);assert.equal(error.errors[1],false);assert.equal(error.errors[2],cleanup);
        assert.equal(errors.get(error),primary===wrong?'operation_lifetime_or_module_changed':'qualification_failed');return true;
      });
    }
  }
  assert.equal(accessorCalls,0);
});
test('C1 consuming derivation hash wipes owned input and returned digest on every path', async () => {
  const original = Uint8Array.from([1,2,3]), owned = new Uint8Array(original), digest = Uint8Array.from([7,8,9]);
  const consume = await c1Private('consumeQualificationHash',{keccak_256:(input:Uint8Array)=>{assert.equal(input,owned);return digest;},ed25519:{CURVE:{n:13n}}});
  assert.equal(typeof consume(owned),'bigint');assert.deepEqual([...owned],[0,0,0]);assert.deepEqual([...digest],[0,0,0]);assert.deepEqual([...original],[1,2,3]);
  for (const conversion of [false,true]) {
    const input = Uint8Array.from([4,5]), output = Uint8Array.from([6,7]); let caught=false, actual:unknown;
    const fail = await c1Private('consumeQualificationHash',{keccak_256:()=>{if(!conversion)throw undefined;return output;},
      ed25519:{CURVE:{n:13n}},BigInt:()=>{throw false;}});
    try{fail(input);}catch(error){caught=true;actual=error;}
    assert.equal(caught,true);assert.equal(actual,conversion?false:undefined);assert.ok(input.every(byte=>byte===0));
    if(conversion)assert.ok(output.every(byte=>byte===0));
  }
});
test('C1 own compiled canonical guard projection is finite and does not inspect foreign error payloads', async () => {
  const compiled = await import('../../../dist/payments/wow-spend-ledger.js');
  const { WowLedgerRefusal: Canonical } = await import('../../../dist/payments/wow-spend-ledger-record.js');
  for (const cause of ['revision_conflict','operation_lifetime_or_module_changed','exact_readback_required','native_summary_binding','database_write_unknown:QuotaExceededError'])
    assert.deepEqual(compiled.wowOrdinaryLedgerQualificationFailure(new Canonical(cause)),{cause});
  let invoked=false;const accessor=new Canonical('wallet_changed');Object.defineProperty(accessor,'cause',{get(){invoked=true;throw new Error('PRIVATE_CANARY');}});
  const unknown=[new WowLedgerRefusal('wallet_changed'),new Error('PRIVATE_CANARY'),{...new Canonical('wallet_changed')},accessor,
    new Canonical('PRIVATE_CANARY'),new Canonical('database_read:PRIVATE_CANARY'),new Proxy({}, {getPrototypeOf(){throw new Error('PRIVATE_CANARY');}}),undefined,false,null];
  for(const error of unknown)assert.deepEqual(compiled.wowOrdinaryLedgerQualificationFailure(error),{cause:'qualification_failed'});
  assert.equal(invoked,false);
});


const broadcastDeferred = () => { let resolve!: (value?: never) => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; };
async function cachedBroadcastModel() {
  const base = record(), digest = h('signed public wire');
  let row = { ...base, phase: 'Signed', signed: { wireHex: 'abcd', txid: h('local txid'), wireDigest32: digest, preparationDigest32: h('recipe'), attempts: [] }, observation: null } as unknown as WowSpendRecord;
  const ref = {}, state = { revision: 1 }, controller = new AbortController(), events: string[] = []; let current = true;
  const session = { snapshot: state, provider: {}, signal: controller.signal, deadline: Date.now() + 30000, monotonicDeadline: performance.now() + 30000,
    tasks: new Set<Promise<void>>(), current() { if (!current) throw new WowLedgerRefusal('admission_revoked'); },
    authority(revision: number) { return { ...base.authorityHistory[0]!, reservationRevision: revision }; },
    broadcast: async function(wire: string, options: { assertCurrent(): void; timeoutMs: number; maxResponseBytes: number; trackTerminal(value: Promise<void>): void }) {
      assert.equal(this, session.provider); assert.equal(wire, row.signed!.wireHex); options.assertCurrent();
      assert.ok(options.timeoutMs > 0 && options.timeoutMs <= 10000); assert.equal(options.maxResponseBytes, 4096);
      options.trackTerminal(Promise.resolve()); events.push('post'); return { data: { success: true, status: 'OK' } };
    } };
  const persist = async (_session: unknown, next: WowSpendRecord) => { assertWowBroadcastTransition(row, next); row = next; state.revision++; events.push(next.signed!.attempts.at(-1)!.state); };
  const dependencies = { operationRow: (_session: unknown, value: unknown) => { assert.equal(value, ref); return row; }, validateCachedSigned: () => { events.push('validate'); },
    ownWowBoundedIo: await c1Private('ownWowBoundedIo', { WowLedgerRefusal }), followerRow: await c1Private('followerRow', {}),
    appendWowBroadcastIntent, settleWowBroadcastIntent, randomId: () => h('fixed attempt'), persistOperationRow: persist,
    fail: (cause: string) => { throw new WowLedgerRefusal(cause); }, signedBroadcastSummary: await c1Private('signedBroadcastSummary', { fail: (cause: string) => { throw new WowLedgerRefusal(cause); } }) };
  return { session, ref, events, dependencies, row: () => row, revoke: () => { current = false; controller.abort(); } };
}
test('actual cached broadcast body waits durable intent, submits only exact wire once and cannot retry', async () => {
  const f = await cachedBroadcastModel(), barrier = broadcastDeferred(), real = f.dependencies.persistOperationRow;
  const run = await c1Private('broadcastCachedSigned', { ...f.dependencies, persistOperationRow: async (...args: Parameters<typeof real>) => { await barrier.promise; return real(...args); } });
  const pending = run(f.session, f.ref) as Promise<{ state: string }>; await new Promise(yes => setImmediate(yes));
  assert.deepEqual(f.events, ['validate']); barrier.resolve(); const result = await pending;
  assert.equal(result.state, 'submitted'); assert.deepEqual(f.events, ['validate', 'intent', 'post', 'submitted']);
  await assert.rejects(run(f.session, f.ref) as Promise<unknown>); assert.equal(f.events.filter(e => e === 'post').length, 1);
});
test('actual cached broadcast treats noncanonical acknowledgements as unknown and retains intent on post failure', async () => {
  for (const response of [{ data: { success: true, status: 'MAYBE' } }, { data: { success: false, status: 'OK' } }, { error: 'synthetic failure', data: { success: true, status: 'OK' } }, {}]) {
    const f = await cachedBroadcastModel(); f.session.broadcast = async (_wire, options) => { options.trackTerminal(Promise.resolve()); return response as never; };
    const run = await c1Private('broadcastCachedSigned', f.dependencies), out = await run(f.session, f.ref) as { state: string };
    assert.equal(out.state, 'unknown'); assert.equal(f.row().signed!.attempts.at(-1)!.state, 'unknown');
  }
  for (const primary of [undefined, false, new WowLedgerRefusal('synthetic transport')]) {
    const f = await cachedBroadcastModel(); f.session.broadcast = async (_wire, options) => { options.trackTerminal(Promise.resolve()); throw primary; };
    const run = await c1Private('broadcastCachedSigned', f.dependencies); let caught = false;
    try { await run(f.session, f.ref); } catch (error) { caught = true; assert.equal(error, primary); }
    assert.ok(caught); assert.equal(f.row().signed!.attempts.at(-1)!.state, 'intent');
  }
});
test('actual broadcast retains transport terminal and first primary with independent cleanup failure', async () => {
  const f = await cachedBroadcastModel(), terminal = broadcastDeferred(), primary = Object.freeze({ source: 'synthetic' }), cleanup = false;
  f.session.broadcast = async (_wire, options) => { (options as unknown as { trackTerminal(value: Promise<void>): void }).trackTerminal(terminal.promise); throw primary; };
  const rejected = terminal.promise.then(() => { throw cleanup; });
  f.session.broadcast = async (_wire, options) => { (options as unknown as { trackTerminal(value: Promise<void>): void }).trackTerminal(rejected); throw primary; };
  const run = await c1Private('broadcastCachedSigned', f.dependencies); let settled = false;
  const pending = (run(f.session, f.ref) as Promise<unknown>).finally(() => { settled = true; });
  await new Promise(yes => setImmediate(yes)); assert.equal(settled, false); assert.equal(f.session.tasks.size, 1);
  terminal.resolve(); await assert.rejects(pending, error => { assert.ok(error instanceof AggregateError); assert.deepEqual(error.errors, [primary, cleanup]); return true; });
  assert.ok(f.session.tasks.size > 0, 'rejected terminal cannot prove clean ownership retirement'); assert.equal(f.row().signed!.attempts.at(-1)!.state, 'intent');
});
test('revocation before dispatch and post-ack persistence failure never expose durable submitted', async () => {
  const f = await cachedBroadcastModel(), real = f.dependencies.persistOperationRow;
  const run = await c1Private('broadcastCachedSigned', { ...f.dependencies, persistOperationRow: async (...args: Parameters<typeof real>) => { await real(...args); f.revoke(); } });
  await assert.rejects(run(f.session, f.ref) as Promise<unknown>); assert.ok(!f.events.includes('post')); assert.equal(f.row().signed!.attempts.at(-1)!.state, 'intent');
  const g = await cachedBroadcastModel(), persist = g.dependencies.persistOperationRow;
  const run2 = await c1Private('broadcastCachedSigned', { ...g.dependencies, persistOperationRow: async (_session: unknown, next: WowSpendRecord) => {
    if (next.signed!.attempts.at(-1)!.state === 'submitted') throw new WowLedgerRefusal('database_write_unknown'); return persist(_session, next);
  } });
  await assert.rejects(run2(g.session, g.ref) as Promise<unknown>); assert.equal(g.events.filter(e => e === 'post').length, 1); assert.equal(g.row().signed!.attempts.at(-1)!.state, 'intent');
});


test('actual reconcile body converges recovered intent locally and never calls transport', async () => {
  const f = await cachedBroadcastModel(), terminal = new Error('synthetic lost acknowledgement');
  f.session.broadcast = async (_wire, options) => { options.trackTerminal(Promise.resolve()); throw terminal; };
  const send = await c1Private('broadcastCachedSigned', f.dependencies); await assert.rejects(send(f.session, f.ref) as Promise<unknown>, error => error === terminal);
  f.session.broadcast = async () => { throw new Error('reconcile must not send'); };
  const reconcile = await c1Private('reconcileCachedSigned', f.dependencies);
  const first = await reconcile(f.session, f.ref), events = [...f.events], second = await reconcile(f.session, f.ref);
  assert.deepEqual(first, second); assert.deepEqual(f.events, [...events, 'validate']); assert.equal(f.row().signed!.attempts.at(-1)!.state, 'unknown');
});
test('actual queue serializes cached send, close retains it and a failed task never joins its own close', async () => {
  const f = await cachedBroadcastModel(), response = broadcastDeferred(); let closed = false, retired = false;
  const owner = Object.assign(f.session, { busy: false, poisoned: false, admission: { close() { closed = true; return Promise.resolve().then(async () => { await Promise.allSettled([...f.session.tasks]); retired = true; }); } } });
  const queue = await c1Private('queueOperation', { WowLedgerRefusal }), send = await c1Private('broadcastCachedSigned', f.dependencies);
  f.session.broadcast = async (_wire, options) => { options.trackTerminal(response.promise); await response.promise; throw false; };
  const pending = queue(owner, () => send(owner, f.ref)) as Promise<unknown>; await new Promise(yes => setImmediate(yes));
  await assert.rejects(queue(owner, () => { throw new Error('concurrent call'); }) as Promise<unknown>); assert.equal(retired, false);
  response.resolve(); let caught = false;try { await pending; } catch (error) { caught = true; assert.equal(error, false); }
  assert.ok(caught); await new Promise(yes => setImmediate(yes)); assert.equal(closed, true); assert.equal(retired, true); assert.equal(owner.tasks.size, 0);
});
test('actual provider and submit normalizer use only retained wire and fixed bounded options', async () => {
  const f = await cachedBroadcastModel(), calls: Array<{ endpoint: string; body: unknown }> = [];
  const client = { getWalletApiStyle: () => 'namespaced', async request(endpoint: string, init: { body: string; boundedRead: { assertCurrent(): void; timeoutMs: number; maxResponseBytes: number; trackTerminal(value: Promise<void>): void } }) {
    const read=init.boundedRead;read.trackTerminal(Promise.resolve());read.assertCurrent();assert.ok(read.timeoutMs <= 10000);assert.equal(read.maxResponseBytes,4096);calls.push({endpoint,body:JSON.parse(init.body)});return {data:{ok:true}};
  } };
  const methods = createWalletLwsMethods(client as never), provider = new SmirkLwsProvider('wow', { submitLwsTx: methods.submitLwsTx } as never);
  f.session.provider = provider;f.session.broadcast = provider.broadcast;
  const run = await c1Private('broadcastCachedSigned', f.dependencies), result = await run(f.session,f.ref) as {state:string};
  assert.equal(result.state,'submitted');assert.equal(calls.length,1);assert.deepEqual(calls[0]!.body,{asset:'wow',tx_hex:'abcd'});
  assert.ok(!JSON.stringify(result).includes('abcd'));assert.equal(f.row().signed!.attempts.length,1);
});
test('cached native validation uses fixed complete summaries without prepare or signing and wipes temporary buffers', async () => {
  const base = record(), recipe = new TextEncoder().encode('public dummy recipe'), wire = new TextEncoder().encode('public dummy wire');
  const state = snapshot([base]), summary = { schema:1, algorithm32:base.plan.algorithm32, namespace32:state.namespace,genesis32:state.genesis,operation32:base.id32,
    planDigest32:base.planDigest32,walletPublicIdentity32:wowWalletPublicIdentity(base.plan),completeContext32:h('context'),preparationDigest32:wowSpendPreparationDigest(recipe),unsignedDigest32:h('unsigned'),fee:'500',keyImages32:[base.plan.inputs[0]!.keyImage32] };
  const preparation = {algorithm32:summary.algorithm32,completeContext32:summary.completeContext32,digest32:summary.preparationDigest32,recipeHex:Buffer.from(recipe).toString('hex'),feeAtoms:summary.fee,keyImages:summary.keyImages32,unsignedDigest32:summary.unsignedDigest32};
  const row:WowSpendRecord = {...base,phase:'Signed',preparation,signed:{wireHex:Buffer.from(wire).toString('hex'),txid:h('txid'),wireDigest32:wowLedgerDigest(wire),preparationDigest32:preparation.digest32,attempts:[]}};
  for(const changed of [null,'txid32','wireDigest32','fee','completeContext32']){
    const calls:string[]=[],buffers:Uint8Array[]=[];
    const validate=await c1Private('validateCachedSigned',{hexToBytes,validateWowNativeSummary,
      fail:(cause:string)=>{throw new WowLedgerRefusal(cause);},nativeOperation:(_session:unknown,kind:string,_row:unknown,raw:Uint8Array,signed?:Uint8Array)=>{
        calls.push(kind);buffers.push(raw);if(signed)buffers.push(signed);const data=kind==='validate-signed'?{...summary,txid32:row.signed!.txid,wireDigest32:row.signed!.wireDigest32}:{...summary};
        if(changed&&kind==='validate-signed')Reflect.set(data,changed,changed==='fee'?'501':h('changed'));return JSON.stringify(data);
      }});
    const invoke=()=>validate({snapshot:{...state,operations:[row]},current(){}},row);
    if(changed)assert.throws(invoke);else invoke();
    assert.deepEqual(calls,['validate-preparation','validate-signed']);assert.ok(buffers.every(value=>value.every(byte=>byte===0)));
  }
});


test('actual intent persistence body holds POST behind both CAS and exact readback', async () => {
  const f = await cachedBroadcastModel(), cas = broadcastDeferred(), readback = broadcastDeferred();let candidate: unknown;
  const owner = Object.assign(f.session, { wallet: {}, codec: { namespace:h('namespace'), seal:(value:unknown)=>structuredClone(value),open:(value:unknown)=>structuredClone(value) },
    envelope: {original:true},excluded:new Set<string>(),database:{async compareReplace(_namespace:unknown,_old:unknown,next:unknown){f.events.push('cas');await cas.promise;candidate=next;},async read(){f.events.push('readback');await readback.promise;return candidate;}} });
  // Storage-event model only: real persistence control flow, synthetic codec and database.
  owner.snapshot=Object.assign(owner.snapshot,{operations:[f.row()]});
  const persist=await c1Private('persistOperationSnapshot',{validateWowLedgerSnapshot:(value:unknown)=>value,assertWowBroadcastTransition,
    qualificationWallets:new WeakMap(),qualificationBoundary:()=>{},equalEnvelope:(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b),canonicalJson,
    fail:(cause:string)=>{throw new WowLedgerRefusal(cause);}});
  const actualPersistRow=await c1Private('persistOperationRow',{persistOperationSnapshot:persist,followerRow:await c1Private('followerRow',{})});
  const run=await c1Private('broadcastCachedSigned',{...f.dependencies,operationRow:()=>owner.snapshot.operations[0],persistOperationRow:actualPersistRow});
  const pending=run(owner,f.ref) as Promise<unknown>;await new Promise(yes=>setImmediate(yes));assert.ok(f.events.includes('cas'));assert.ok(!f.events.includes('post'));
  cas.resolve();await new Promise(yes=>setImmediate(yes));assert.ok(f.events.includes('readback'));assert.ok(!f.events.includes('post'));
  readback.resolve();await pending;assert.equal(f.events.filter(e=>e==='post').length,1);
});


test('fixed broadcast timeout clamps original lifetime and unqualified flat acknowledgement remains unknown', async () => {
  const f = await cachedBroadcastModel(); f.session.deadline=Date.now()+30000;f.session.monotonicDeadline=performance.now()+250;
  f.session.broadcast=async (_wire,options)=>{options.trackTerminal(Promise.resolve());assert.ok(options.timeoutMs>0&&options.timeoutMs<=250);return {data:{success:true,status:'OK'}};};
  const send=await c1Private('broadcastCachedSigned',f.dependencies);await send(f.session,f.ref);
  const g=await cachedBroadcastModel();g.session.deadline=Date.now()-1;
  const expired=await c1Private('broadcastCachedSigned',g.dependencies);await assert.rejects(expired(g.session,g.ref) as Promise<unknown>);assert.ok(!g.events.includes('post'));
  const flat=await cachedBroadcastModel(),authority=flat.session.authority;
  flat.session.authority=(revision:number)=>({...authority(revision),dialect:'flat' as never});
  const unqualified=await c1Private('broadcastCachedSigned',flat.dependencies);const result=await unqualified(flat.session,flat.ref) as {state:string};assert.equal(result.state,'unknown');
});


test('follower backup snapshot authenticates the enrolled ciphertext, draws no authority ID and joins owner locks', async () => {
  const env = syntheticAbsence(), { owner, wallet, storage } = await fixture(persistentFixtureStorage());
  const random = crypto.getRandomValues;
  try {
    await writeBackendConfig(storage, { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() });
    const codec = await owner.captureWowLedgerCodec(wallet), state = { ...snapshot([record()]), namespace: codec.namespace }, sealed = codec.seal(state);
    env.existing(sealed);
    await storage.set(wowLedgerLatchKey(wallet.fingerprint), { schema: 1, fingerprint: wallet.fingerprint, namespace: codec.namespace, genesis: state.genesis, state: 'Enrolled' });
    crypto.getRandomValues = (() => { throw new Error('unexpected snapshot RNG'); }) as typeof random;
    const saved = await WalletKeystore.wowSpendGateFor(wallet).captureFollowerBackupSnapshot(wallet);
    assert.equal(env.held(), 0, 'snapshot is exposed only after admission retirement');
    assert.equal(saved.ledger.ciphertextHex, Buffer.from(sealed.ciphertext).toString('hex'));
    assert.equal(saved.ledger.revision, state.revision); assert.equal(saved.ledger.fence, state.fence);
    assert.equal(saved.latch.state, 'Enrolled');
    assert.equal(env.created(), 0);
    assert.throws(() => Object.assign(saved.ledger, { revision: 99 }));
    await assert.rejects(WalletKeystore.wowSpendGateFor(wallet).captureFollowerBackupSnapshot({ ...wallet }));
    assert.equal(env.held(), 0);
  } finally { crypto.getRandomValues = random; await owner.lock(); env.restore(); }
});
test('follower backup snapshot refuses missing enrollment and tampered ciphertext without retaining locks', async () => {
  const env = syntheticAbsence(), { owner, wallet, storage } = await fixture(persistentFixtureStorage());
  try {
    await writeBackendConfig(storage, { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() });
    const gate = WalletKeystore.wowSpendGateFor(wallet);
    await assert.rejects(gate.captureFollowerBackupSnapshot(wallet)); assert.equal(env.held(), 0);
    const codec = await owner.captureWowLedgerCodec(wallet), state = { ...snapshot(), namespace: codec.namespace }, sealed = codec.seal(state);
    env.existing({ ...sealed, ciphertext: new Uint8Array(sealed.ciphertext).fill(0) });
    await storage.set(wowLedgerLatchKey(wallet.fingerprint), { schema: 1, fingerprint: wallet.fingerprint, namespace: codec.namespace, genesis: state.genesis, state: 'Enrolled' });
    await assert.rejects(gate.captureFollowerBackupSnapshot(wallet)); assert.equal(env.held(), 0);
  } finally { await owner.lock(); env.restore(); }
});


test('actual read-only snapshot body joins failed retirement and retains a falsy primary separately',async()=>{
  const ts=await import('typescript');
  const text=await readFile(new URL('../wow-spend-ledger.ts',import.meta.url),'utf8'),ast=ts.createSourceFile('ledger.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const cls=ast.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='WalletWowSpendGate');assert.ok(cls&&ts.isClassDeclaration(cls));
  const method=cls.members.find(n=>ts.isMethodDeclaration(n)&&n.name.getText(ast)==='captureFollowerBackupSnapshot');assert.ok(method);
  const js=ts.transpileModule('class Probe {'+method.getText(ast)+'}; return Probe',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  let release!:()=>void;const hold=new Promise<void>(yes=>{release=yes});let retired=false;
  const admission={mode:'ledger',async close(){await hold;retired=true;throw new Error('retirement')}};
  const Probe=sourceFunction('sessions',js)({get(){throw undefined}});
  const probe=new Probe();probe.enter=async()=>admission;
  let settled=false;const pending=probe.captureFollowerBackupSnapshot({});void pending.then(()=>settled=true,()=>settled=true);
  await Promise.resolve();await Promise.resolve();assert.equal(settled,false);release();
  await assert.rejects(pending,(error:unknown)=>{assert.ok(error instanceof AggregateError);assert.equal(error.errors[0],undefined);assert.equal(error.errors[1].message,'retirement');return true});
  assert.equal(retired,true);
});

test('external cancellation revokes the genuine WOW admission and releases its locks', async () => {
  const env=syntheticAbsence(),{owner,wallet,storage}=await activeFixture(env),controller=new AbortController();
  try {
    await writeBackendConfig(storage,{url:api.getBaseUrl(),apiStyle:api.getWalletApiStyle(),chosenAt:Date.now()});
    const admission=await owner.beginWowSpend(wallet,controller.signal);admission.assertCurrent();controller.abort();
    assert.throws(()=>admission.assertCurrent());await admission.close();assert.equal(env.held(),0);owner.assertUnlockedWallet(wallet);
  } finally {await owner.lock();env.restore();}
});
test('ordinary confirmation reads the exact authenticated wire and requires tracked transport retirement', async () => {
  const { firstNativeCreditFixture } = await import('../../../../e2e/fixtures/native-first-leader-credit-fixture');
  const { verifyWowOrdinaryInclusion } = await import('../wow-ordinary-inclusion');
  const f=firstNativeCreditFixture({stockDummy:true}), row={...record(),phase:'Signed',signed:{txid:f.identity.transaction32,wireDigest32:f.identity.wireDigest32,wireHex:f.evidence.transaction_blob}};
  const own=await c1Private('ownWowBoundedIo',{WowLedgerRefusal});let validated=0,called=0,tracked=true;
  const api={async getWowEvidence(input:any,options:any){called++;assert.equal(input.transaction,row.signed.txid);if(tracked)options.trackTerminal(Promise.resolve());return {data:f.evidence};}};
  const observe=await c1Private('observeOrdinaryInclusion',{validateCachedSigned:()=>{validated++;},fail:(cause:string)=>{throw new WowLedgerRefusal(cause);},ownWowBoundedIo:own,api,verifyWowOrdinaryInclusion});
  const session={gate:{asset:'wow'},current(){},signal:new AbortController().signal,deadline:Date.now()+30000,monotonicDeadline:performance.now()+30000,tasks:new Set<Promise<unknown>>()};
  const result=await observe(session,row) as {sourceAnchor32:string};assert.equal(result.sourceAnchor32,f.evidence.tip_hash);assert.equal(validated,1);assert.equal(called,1);assert.equal(session.tasks.size,0);
  tracked=false;await assert.rejects(observe(session,row),/WOW confirmation read retirement failed/);assert.equal(session.tasks.size,1);
});

test('a payment verified once stays settled when the source can no longer prove it', async () => {
  // A pruned node drops full transaction bytes after about 5,500 blocks. Proving an old
  // payment again on every send then failed forever and blocked all later payments.
  const fail=(cause:string):never=>{throw new WowLedgerRefusal(cause);};let reads=0;
  const refresh=await c1Private('refreshObservedOrdinary',{observeOrdinaryInclusion:async()=>{reads++;return null;},observeOrdinaryConflict:async()=>{reads++;return null;}});
  const unresolved=await c1Private('assertNoUnresolvedOrdinary',{fail});
  const refused=(error:unknown)=>error instanceof WowLedgerRefusal&&error.cause==='ordinary_operation_unresolved';
  for(const observation of [{kind:'confirmed-own'},{kind:'conflicting-spend',transaction32:h('conflicting transaction')}]){
    const row={...record(),phase:'Signed',signed:{attempts:[{state:'unknown'}]},observation};
    const session={current(){},confirmedOrdinary:new Set<string>(),snapshot:{operations:[row]}};
    assert.doesNotThrow(()=>unresolved(session));
    await refresh(session);assert.equal(reads,0,'admission makes no evidence reads');assert.doesNotThrow(()=>unresolved(session));
  }
  // Without a saved observation an uncertain submission still blocks the next payment.
  for(const state of ['unknown','intent'] as const){
    const session={current(){},confirmedOrdinary:new Set<string>(),snapshot:{operations:[{...record(),phase:'Signed',signed:{attempts:[{state}]},observation:null}]}};
    await refresh(session);assert.throws(()=>unresolved(session),refused);
  }
  const unsigned={current(){},confirmedOrdinary:new Set<string>(),snapshot:{operations:[{...record(),phase:'Prepared'}]}};
  assert.throws(()=>unresolved(unsigned),refused);
});

test('ordinary confirmation records only authenticated exact observations, after durable persistence', async () => {
  const ts=await import('typescript'),source=await readFile(new URL('../wow-spend-ledger.ts',import.meta.url),'utf8');
  const ast=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),cls=ast.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='WalletWowSpendGate');
  assert.ok(cls&&ts.isClassDeclaration(cls));const method=cls.members.find(node=>ts.isMethodDeclaration(node)&&node.name.getText(ast)==='observeOrdinarySigned');assert.ok(method);
  const code=ts.transpileModule(`class Probe {${method.getText(ast)}}; return Probe`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const fail=(cause:string):never=>{throw new WowLedgerRefusal(cause);},queue=await c1Private('queueOperation',{WowLedgerRefusal});
  let saved:any={...record(),phase:'Signed',signed:{txid:h('signed'),attempts:[{state:'unknown'}]}},valid=true,conflict=false,release!:()=>void,writes=0;
  const held=new Promise<void>(resolve=>{release=resolve;});
  const session={current(){},snapshot:{operations:[saved]},busy:false,poisoned:false,confirmedOrdinary:new Set<string>(),tasks:new Set<Promise<unknown>>(),admission:{async close(){}}};
  const Gate=sourceFunction('ordinaryOperationRow','fail','queueOperation','reconcileCachedSigned','observeOrdinaryInclusion','ordinaryConflictCandidates','observeOrdinaryConflict','persistOperationRow',code)(
    ()=>saved,fail,queue,()=>{throw Error('unexpected intent');},async()=>valid?{sourceAnchor32:h('anchor'),confirmations:10}:null,
    async()=>conflict?[h('conflict')]:[],async()=>({transaction32:h('conflict'),sourceAnchor32:h('anchor'),confirmations:10,keyImages32:[saved.plan.inputs[0].keyImage32]}),
    async (_session:unknown,next:unknown)=>{writes++;await held;saved=next;});
  const gate=new Gate();gate.operationSession=()=>session;const pending=gate.observeOrdinarySigned({},{});
  await Promise.resolve();await Promise.resolve();assert.equal(session.confirmedOrdinary.size,0);release();
  assert.equal((await pending).state,'confirmed');assert.equal(saved.observation.transaction32,saved.signed.txid);assert.equal(session.confirmedOrdinary.has(saved.id32),true);assert.equal(writes,1);
  valid=false;assert.equal((await gate.observeOrdinarySigned({},{})).state,'unknown');assert.equal(session.confirmedOrdinary.has(saved.id32),false);assert.equal(writes,1);
  conflict=true;assert.equal((await gate.observeOrdinarySigned({},{})).state,'conflicted');assert.equal(saved.observation.kind,'conflicting-spend');assert.equal(writes,2);
  saved={...saved,kind:'ControlledWow'};assert.equal((await gate.observeOrdinarySigned({},{})).state,'conflicted');
  saved={...saved,kind:'FollowerWow'};assert.throws(()=>gate.observeOrdinarySigned({},{}),error=>error instanceof WowLedgerRefusal&&error.cause==='operation_phase');
});
test('interrupted preparation keeps its hold until the exact unsigned release is persisted', async () => {
  const ts=await import('typescript'),source=await readFile(new URL('../wow-spend-ledger.ts',import.meta.url),'utf8');
  const ast=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),cls=ast.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='WalletWowSpendGate');
  assert.ok(cls&&ts.isClassDeclaration(cls));const method=cls.members.find(node=>ts.isMethodDeclaration(node)&&node.name.getText(ast)==='releaseInterruptedPreparation');assert.ok(method);
  const code=ts.transpileModule(`class Probe {${method.getText(ast)}}; return Probe`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const fail=(cause:string):never=>{throw new WowLedgerRefusal(cause);},queue=await c1Private('queueOperation',{WowLedgerRefusal});let row:WowSpendRecord={...record(),phase:'PreparingStarted'},release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;}),session={current(){},busy:false,poisoned:false,tasks:new Set<Promise<unknown>>(),admission:{async close(){}}};
  const transition=(await import('../wow-spend-ledger-record')).transitionWowSpendRecord;
  const Gate=sourceFunction('ordinaryOperationRow','queueOperation','operationRow','fail','persistOperationRow','transitionWowSpendRecord',code)(
    ()=>row,queue,()=>row,fail,async (_session:unknown,next:WowSpendRecord)=>{await held;row=next;},transition);
  const gate=new Gate();gate.operationSession=()=>session;const pending=gate.releaseInterruptedPreparation({},{});await Promise.resolve();
  assert.equal(row.phase,'PreparingStarted');await assert.rejects(gate.releaseInterruptedPreparation({},{}));release();await pending;assert.equal(row.phase,'ReleasedBeforeSigning');
  row={...record(),kind:'ControlledWow',phase:'PreparingStarted'};await assert.rejects(gate.releaseInterruptedPreparation({},{}),error=>error instanceof WowLedgerRefusal&&error.cause==='release_after_preparation');
});
test('an unsigned hold releases in every phase before signing and a signed payment never does', async () => {
  const ts=await import('typescript'),source=await readFile(new URL('../wow-spend-ledger.ts',import.meta.url),'utf8');
  const ast=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),cls=ast.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='WalletWowSpendGate');
  assert.ok(cls&&ts.isClassDeclaration(cls));const method=cls.members.find(node=>ts.isMethodDeclaration(node)&&node.name.getText(ast)==='releaseUnsignedOrdinary');assert.ok(method);
  const code=ts.transpileModule(`class Probe {${method.getText(ast)}}; return Probe`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const fail=(cause:string):never=>{throw new WowLedgerRefusal(cause);},queue=await c1Private('queueOperation',{WowLedgerRefusal});
  const transition=(await import('../wow-spend-ledger-record')).transitionWowSpendRecord,route={url:'https://wallet.example',dialect:'namespaced'};
  const preparation={digest32:h('recipe')} as unknown as NonNullable<WowSpendRecord['preparation']>,signed={txid:h('txid'),attempts:[]} as unknown as NonNullable<WowSpendRecord['signed']>;
  const setup=(row:WowSpendRecord)=>{
    const events:string[]=[],session={current(){},busy:false,poisoned:false,tasks:new Set<Promise<unknown>>(),admission:{async close(){}},
      snapshot:{revision:7,operations:[{...row,authorityHistory:[route]}]},authority:()=>route};
    const Gate=sourceFunction('queueOperation','fail','rotateOperationFence','persistOperationRow','transitionWowSpendRecord',code)(
      queue,fail,async()=>{events.push('fence');},async(_session:unknown,next:WowSpendRecord)=>{events.push('persist');session.snapshot.operations=[next as never];},transition);
    const gate=new Gate();gate.operationSession=()=>session;gate.asset='wow';
    const saved=session.snapshot.operations[0]!;
    return {gate,session,events,expected:{operation32:saved.id32,planDigest32:saved.planDigest32,phase:saved.phase,kind:saved.kind}};
  };
  for(const [phase,prepared,released] of [['Reserved',null,'ReleasedBeforePreparation'],['PreparingStarted',null,'ReleasedBeforeSigning'],
    ['Prepared',preparation,'ReleasedBeforeSigning'],['SigningStarted',preparation,'ReleasedBeforeSigning']] as const){
    const f=setup({...record(),phase,preparation:prepared});await f.gate.releaseUnsignedOrdinary({},f.expected);
    const row=f.session.snapshot.operations[0] as unknown as WowSpendRecord;
    assert.equal(row.phase,released);assert.equal(row.preparation,null,'the unsigned recipe is discarded');assert.equal(row.signed,null);
    assert.deepEqual(f.events,['fence','persist']);
  }
  const refused=(error:unknown)=>error instanceof WowLedgerRefusal&&error.cause==='release_after_preparation';
  for(const row of [{...record(),phase:'Signed' as const,preparation,signed},{...record(),phase:'SigningStarted' as const,preparation,signed},
    {...record(),kind:'ControlledWow' as const,phase:'Prepared' as const,preparation}]){
    const f=setup(row);await assert.rejects(f.gate.releaseUnsignedOrdinary({},f.expected),refused);assert.deepEqual(f.events,[]);
    assert.equal((f.session.snapshot.operations[0] as unknown as WowSpendRecord).phase,row.phase);
  }
  const stale=setup({...record(),phase:'Prepared',preparation});
  await assert.rejects(stale.gate.releaseUnsignedOrdinary({},{...stale.expected,phase:'Reserved'}),error=>error instanceof WowLedgerRefusal&&error.cause==='ledger_snapshot_changed');
  const moved=setup({...record(),phase:'Prepared',preparation});moved.session.authority=()=>({...route,url:'https://other.example'});
  await assert.rejects(moved.gate.releaseUnsignedOrdinary({},moved.expected),error=>error instanceof WowLedgerRefusal&&error.cause==='original_operation_route');assert.deepEqual(moved.events,[]);
});
test('history is only a candidate hint; conflict needs exact parsed wire, held image and source block', async () => {
  const {creditFixtureBlock}=await import('../../../../e2e/fixtures/native-first-leader-credit-fixture');
  const {verifyWowOrdinaryConflict}=await import('../wow-ordinary-conflict');
  const vector=JSON.parse(await readFile(new URL('../../../../e2e/fixtures/wow-ordinary-conflict-native-vector.json',import.meta.url),'utf8'));
  const inclusion=creditFixtureBlock(100,[vector.transaction32]),tip=creditFixtureBlock(109,[h('tip entry')]);
  let evidence:any={schema_version:1,transaction:vector.transaction32,transaction_blob:vector.wireHex,inclusion_height:100,output_indices:[],tip_height:109,tip_hash:tip.hash,blocks:[inclusion,tip],outputs:[],ring:[]};
  const row:any={...record(),phase:'Signed',signed:{txid:h('different own tx')},plan:{...plan(),inputs:[{...plan().inputs[0],keyImage32:vector.keyImages32[0]}]}};
  const own=await c1Private('ownWowBoundedIo',{WowLedgerRefusal}),fail=(cause:string):never=>{throw new WowLedgerRefusal(cause);};let reads=0;
  const history=async (_address:string,_view:string,options:any)=>{options.trackTerminal(Promise.resolve());return {data:{asset:'wow',transactions:[{txid:vector.transaction32,spent_outputs:[{key_image:vector.keyImages32[0]}]}]}};};
  const session={gate:{asset:'wow'},current(){},provider:{},getHistory:history,wallet:{addresses:{wow:'public'},keys:{wow:{privateViewKey:new Uint8Array(32).fill(7)}}},
    signal:new AbortController().signal,deadline:Date.now()+30000,monotonicDeadline:performance.now()+30000,tasks:new Set<Promise<unknown>>()};
  const candidates=await c1Private('ordinaryConflictCandidates',{ownWowBoundedIo:own,bytesToHex:(await import('@noble/hashes/utils')).bytesToHex,fail});
  assert.deepEqual(await candidates(session,row),[vector.transaction32]);
  const observe=await c1Private('observeOrdinaryConflict',{validateCachedSigned:()=>{},fail,ownWowBoundedIo:own,api:{async getWowEvidence(_request:any,options:any){reads++;options.trackTerminal(Promise.resolve());return {data:evidence};}},verifyWowOrdinaryConflict});
  const proof=await observe(session,row,vector.transaction32) as {transaction32:string};assert.equal(proof.transaction32,vector.transaction32);assert.equal(reads,1);
  evidence={...evidence,transaction_blob:evidence.transaction_blob+'00'};assert.equal(await observe(session,row,vector.transaction32),null);
  assert.equal(session.tasks.size,0);
});
test('a full retained ledger still permits reopening its original signed row', async () => {
  const ts=await import('typescript'),source=await readFile(new URL('../wow-spend-ledger.ts',import.meta.url),'utf8');
  const ast=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),cls=ast.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='WalletWowSpendGate');
  assert.ok(cls&&ts.isClassDeclaration(cls));const method=cls.members.find(node=>ts.isMethodDeclaration(node)&&node.name.getText(ast)==='resumeOrdinary');assert.ok(method);
  const code=ts.transpileModule(`class Probe {${method.getText(ast)}}; return Probe`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const row={...record(),phase:'Signed'},authority=row.authorityHistory[0]!,session={current(){},snapshot:{schema:2,operations:[row,...Array.from({length:WOW_LEDGER_MAX_OPERATIONS-1},(_,i)=>({...record(),id32:h('full-'+i),phase:'ReleasedBeforePreparation'}))],revision:1},authority:()=>authority};
  let writes=0;const fail=(cause:string):never=>{throw new WowLedgerRefusal(cause);};
  const Gate=sourceFunction('allWowLedgerRows','queueOperation','rotateOperationFence','persistOperationRow','operationRef','fail',code)((await import('../wow-spend-ledger-record')).allWowLedgerRows,
    (_session:unknown,work:()=>Promise<unknown>)=>work(),async()=>{},async()=>{writes++;},(_session:unknown,id:string)=>({id}),fail);
  const gate=new Gate();gate.asset='wow';gate.operationSession=()=>session;assert.equal((await gate.resumeOrdinary({},row.id32)).id,row.id32);assert.equal(writes,0);
});
test('WOW owner revokes when the selected evidence, history or underlying request method changes', async t => {
  const env=syntheticAbsence(),{owner,wallet,storage}=await activeFixture(env);
  try {
    await writeBackendConfig(storage,{url:api.getBaseUrl(),apiStyle:api.getWalletApiStyle(),chosenAt:Date.now()});
    for(const name of ['getWowEvidence','getLwsHistory','request'] as const){
      const admission=await owner.beginWowSpend(wallet),original=api[name];
      const replacement=t.mock.method(api,name,async()=>({error:'public synthetic replacement'}));
      try{assert.throws(()=>admission.assertCurrent(),error=>error instanceof WowLedgerRefusal&&error.cause==='routing_changed');}
      finally{replacement.mock.restore();await admission.close();}
      assert.equal(api[name],original);
    }
  }finally{await owner.lock();env.restore();}
});


test('C1 actual orchestration releases its inventory lock for genuine creator and rechecks the created profile', async () => {
  const order: string[] = []; let held = false; const wallet = { fingerprint: 'fictional-fingerprint' };
  class ModelOwner {
    async createWallet() { assert.equal(held, false); order.push('create'); return wallet; }
    async getState() { order.push('state'); return {kind:'unlocked',wallet,keystore:{fingerprint:wallet.fingerprint}}; }
    async lock() { order.push('wallet-close'); }
    static wowSpendGateFor() { throw new Error('stop-after-inventory'); }
  }
  const lock = async () => { assert.equal(held,false);held=true;order.push('acquire');return {close:async()=>{assert.equal(held,true);held=false;order.push('release');}}; };
  const run = await c1Private('runQualification', {
    qualificationAttempted:false,qualificationBuild:()=> 'inert-build',
    qualificationPlatform:()=>({storage:{local:{get:async()=>({'smirk_keystore_v1':{}})},session:{get:async()=>({})}}}),
    qualificationRefuse:()=>{throw new Error('refused');},ChromeLocalStorage:class {},WalletKeystore:ModelOwner,lock,
    WALLET_SPEND_PROFILE_LOCK:'inert-profile',qualificationInventory:async()=>{assert.equal(held,true);order.push('empty-inventory');},
    localStorage:{length:0},sessionStorage:{length:0},indexedDB:{databases:async()=>[]},generateMnemonicPhrase:()=> 'fictional',
    qualificationErrors:new WeakMap(),qualificationWallets:new WeakMap(),wowOrdinaryLedgerQualificationFailure:()=>({cause:'qualification_failed'}),
  });
  await assert.rejects(run('public-inert-password',new AbortController().signal,true) as Promise<unknown>,/stop-after-inventory/);
  assert.deepEqual(order,['acquire','empty-inventory','release','create','acquire','state','release','wallet-close']);
  assert.equal(held,false);
});

test('C1 post-creation inventory refuses competing profile data, replaced wallet and unknown database', async () => {
  for (const variant of ['extra-local','session','database','wallet','fingerprint']) {
    let held = false, creatorReached = false, finalGateReached = false; const wallet = {fingerprint:'fictional'};
    class ModelOwner {
      async createWallet() { assert.equal(held,false);creatorReached=true;return wallet; }
      async getState() { return {kind:'unlocked',wallet:variant==='wallet'?{}:wallet,keystore:{fingerprint:variant==='fingerprint'?'different':wallet.fingerprint}}; }
      async lock() {}
      static wowSpendGateFor() { finalGateReached=true;throw new Error('unexpected'); }
    }
    const run = await c1Private('runQualification', {
      qualificationAttempted:false,qualificationBuild:()=> 'inert-build',
      qualificationPlatform:()=>({storage:{local:{get:async()=>variant==='extra-local'?{'smirk_keystore_v1':{},extra:true}:{'smirk_keystore_v1':{}}},session:{get:async()=>variant==='session'?{extra:true}:{}}}}),
      qualificationRefuse:()=>{throw new Error('inventory-refused');},ChromeLocalStorage:class {},WalletKeystore:ModelOwner,
      lock:async()=>{assert.equal(held,false);held=true;return {close:async()=>{held=false;}};},WALLET_SPEND_PROFILE_LOCK:'inert-profile',
      qualificationInventory:async()=>{},localStorage:{length:0},sessionStorage:{length:0},indexedDB:{databases:async()=>variant==='database'?[{name:'other'}]:[]},
      generateMnemonicPhrase:()=> 'fictional',qualificationErrors:new WeakMap(),qualificationWallets:new WeakMap(),wowOrdinaryLedgerQualificationFailure:()=>({cause:'qualification_failed'}),
    });
    await assert.rejects(run('public-inert-password',new AbortController().signal,true) as Promise<unknown>,/inventory-refused/);
    assert.equal(creatorReached,true);assert.equal(finalGateReached,false);assert.equal(held,false);
  }
});

function signedRecoveryRecord():WowSpendRecord {
 const base=record(), recipeHex='12'.repeat(32),wireHex='34'.repeat(32);
 const preparation={algorithm32:base.plan.algorithm32,completeContext32:h('context'),recipeHex,digest32:wowSpendPreparationDigest(new Uint8Array(32).fill(0x12)),feeAtoms:'500',keyImages:[base.plan.inputs[0]!.keyImage32],unsignedDigest32:h('unsigned')};
 const wireDigest32=wowLedgerDigest(new Uint8Array(32).fill(0x34));
 return {...base,phase:'Signed',preparation,signed:{wireHex,txid:h('txid'),wireDigest32,preparationDigest32:preparation.digest32,attempts:[{id32:h('attempt'),wireDigest32,authority:base.authorityHistory[0]!,state:'unknown'}]}};
}
test('encrypted V1 migration preserves exact signed row, context and namespace while refusing downgrade',async()=>{
 const {wowRetryAnchor,wowSpendContext}=await import('../wow-spend-ledger-record');const {owner,wallet}=await fixture();
 try{const codec=await owner.captureWowLedgerCodec(wallet),row=signedRecoveryRecord(),v1={...snapshot([row]),namespace:codec.namespace};
  const sealed=codec.seal(v1),opened=codec.open(sealed),v2={...opened,schema:2 as const,revision:opened.revision+1};
  const migrated=codec.open(codec.seal(v2));assert.equal(migrated.schema,2);assert.equal(migrated.namespace,opened.namespace);assert.equal(migrated.genesis,opened.genesis);assert.deepEqual(migrated.operations,opened.operations);
  assert.equal(wowSpendContext(opened,opened.operations[0]!),wowSpendContext(migrated,migrated.operations[0]!));
  const retry={count:1,previous32:wowRetryAnchor(row),id32:h('retry'),wireDigest32:row.signed!.wireDigest32,authority:{...row.authorityHistory[0]!,reservationRevision:2},state:'intent' as const};
  const upgraded={...migrated,operations:[{...row,retry}]};assert.deepEqual(codec.open(codec.seal(upgraded)),upgraded);
  assert.throws(()=>validateWowLedgerSnapshot({...upgraded,schema:1},codec.namespace));
 }finally{await owner.lock();}
});
test('authenticated V2 migration rejects a stale V1 compare-and-replace',async()=>{
 const {owner,wallet}=await fixture();
 try {
  const codec=await owner.captureWowLedgerCodec(wallet),v1={...snapshot([signedRecoveryRecord()]),namespace:codec.namespace};
  const original=codec.seal(v1);let stored=original;
  const equal=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
  const database={async compareReplace(_namespace:unknown,expected:unknown,next:typeof original){if(!equal(stored,expected))throw new Error('synthetic CAS conflict');stored=next;},async read(){return stored;}};
  const makeSession=()=>({wallet,codec,database,envelope:original,snapshot:v1,excluded:new Set<string>(),current(){}});
  const persist=await c1Private('persistOperationSnapshot',{validateWowLedgerSnapshot,assertWowBroadcastTransition,qualificationWallets:new WeakMap(),qualificationBoundary:()=>{},equalEnvelope:equal,canonicalJson,fail:(cause:string)=>{throw new WowLedgerRefusal(cause);}});
  const first=makeSession(),stale=makeSession(),v2={...v1,schema:2 as const,revision:v1.revision+1};
  await persist(first,v2);assert.equal(codec.open(stored).schema,2);
  const committed=stored;await assert.rejects(persist(stale,{...v1,revision:v1.revision+1}) as Promise<unknown>);assert.deepEqual(stored,committed);
  const {wowRetryAnchor}=await import('../wow-spend-ledger-record');const row=v2.operations[0]!;
  const retry={count:1,previous32:wowRetryAnchor(row),id32:h('retry cas'),wireDigest32:row.signed!.wireDigest32,authority:{...row.authorityHistory[0]!,fence:v2.fence,reservationRevision:v2.revision+1},state:'intent' as const};
  const retryState={...v2,revision:v2.revision+1,operations:[{...row,retry}]};
  await assert.rejects(persist(first,{...retryState,operations:[{...row,retry:{...retry,authority:{...retry.authority,fence:h('wrong fence')}}}]}) as Promise<unknown>);
  assert.deepEqual(stored,committed);await persist(first,retryState);assert.equal(codec.open(stored).operations[0]!.retry?.state,'intent');
 } finally {await owner.lock();}
});
test('retry checkpoints preserve the legacy row and advance beyond legacy attempt and authority caps',async()=>{
 const {wowRetryAnchor,wowRetryDigest}=await import('../wow-spend-ledger-record');const original=signedRecoveryRecord();let row:WowSpendRecord=original;
 for(let i=1;i<=40;i++){
  const next:WowSpendRecord={...row,retry:{count:i,previous32:row.retry?wowRetryDigest(row.retry):wowRetryAnchor(row),id32:h('retry '+i),wireDigest32:original.signed!.wireDigest32,authority:original.authorityHistory[0]!,state:'intent'}};
  assert.doesNotThrow(()=>assertWowBroadcastTransition(row,next));assert.ok(valid({...snapshot([next]),schema:2}));
  const settled={...next,retry:{...next.retry!,state:'unknown' as const}};assertWowBroadcastTransition(next,settled);row=settled;
 }
 assert.deepEqual(row.signed,original.signed);assert.deepEqual(row.authorityHistory,original.authorityHistory);assert.equal(row.retry!.count,40);
 const invalid=[{...row,retry:{...row.retry!,count:42}},{...row,retry:{...row.retry!,previous32:h('forged')}},{...row,retry:{...row.retry!,id32:row.retry!.id32,count:41,previous32:wowRetryDigest(row.retry!)}}];
 for(const candidate of invalid)assert.throws(()=>assertWowBroadcastTransition(row,candidate));
 assert.throws(()=>valid({...snapshot([{...row,retry:{...row.retry!,wireDigest32:h('different')}}]),schema:2}));
 assert.throws(()=>valid({...snapshot([{...row,kind:'ControlledWow'}]),schema:2}));
});

/** Actual retry method with modeled storage/transport and an already signed synthetic row. */
async function retryModel(){
 const {wowRetryAnchor,wowRetryDigest}=await import('../wow-spend-ledger-record'),f=await cachedBroadcastModel();
 const initial=f.row(),authority=initial.authorityHistory[0]!,wireDigest32=initial.signed!.wireDigest32;
 let row:WowSpendRecord=appendWowBroadcastIntent({...initial,authorityHistory:[...initial.authorityHistory,authority]}, {id32:h('first intent'),wireDigest32,authority,state:'intent'});
 row=settleWowBroadcastIntent(row,h('first intent'),'unknown');
 const session=Object.assign(f.session,{snapshot:{schema:2,revision:2},current:f.session.current});let nextId=0;
 const events:string[]=[],posts:string[]=[];
 const persist=async(_s:unknown,next:WowSpendRecord)=>{assertWowBroadcastTransition(row,next);row=next;session.snapshot.revision++;events.push('write:'+next.retry?.state);};
 session.broadcast=async function(value,options){events.push('post');posts.push(value);options.trackTerminal(Promise.resolve());return {data:{success:false,status:'unknown'}} as never;};
 const source=await readFile(new URL('../wow-spend-ledger.ts',import.meta.url),'utf8'),ts=await import('typescript'),ast=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),cls=ast.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='WalletWowSpendGate');
 assert.ok(cls&&ts.isClassDeclaration(cls));const method=cls.members.find(n=>ts.isMethodDeclaration(n)&&n.name.getText(ast)==='retryOrdinarySigned');assert.ok(method);
 const code=ts.transpileModule(`class Probe {${method.getText(ast)}}; return Probe`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const deps={ordinaryOperationRow:()=>row,validateCachedSigned:()=>events.push('validate'),queueOperation:(_:unknown,work:()=>Promise<unknown>)=>work(),fail:(cause:string)=>{throw new WowLedgerRefusal(cause);},WowLedgerRefusal,wowRetryAnchor,wowRetryDigest,randomId:()=>h('retry '+ ++nextId),persistOperationRow:persist,ownWowBoundedIo:f.dependencies.ownWowBoundedIo,signedBroadcastSummary:f.dependencies.signedBroadcastSummary};
 const Gate=sourceFunction(...Object.keys(deps),code)(...Object.values(deps)),gate=new Gate();gate.operationSession=()=>session;
 return {f,gate,session,events,posts,get row(){return row;},set row(next:WowSpendRecord){row=next;}};
}
test('actual retry persists intent before each exact-wire post, including more than eight uncertain outcomes',async()=>{
 const m=await retryModel(),original=m.row.signed!.wireHex,initialAttempts=copy(m.row.signed!.attempts);
 for(let i=1;i<=12;i++){const before=m.events.length;const out=await m.gate.retryOrdinarySigned({},{});assert.equal(out.state,'unknown');const events=m.events.slice(before);assert.ok(events.indexOf('write:intent')>=0);assert.ok(events.indexOf('write:intent')<events.indexOf('post'));assert.ok(events.indexOf('post')<events.indexOf('write:unknown'));assert.equal(m.posts.at(-1),original);assert.equal(m.row.retry!.count,i);}
 assert.deepEqual(m.row.signed!.attempts,initialAttempts);assert.equal(m.posts.length,12);
});
test('retry timeout, stale routing and nonordinary scope refuse unsafe dispatch',async()=>{
 const m=await retryModel();m.session.broadcast=async (_wire,options)=>{options.trackTerminal(Promise.resolve());throw Error('synthetic timeout');};await assert.rejects(m.gate.retryOrdinarySigned({},{}));assert.equal(m.row.retry?.state,'intent');
 const before=m.events.filter(event=>event.startsWith('write:')).length;m.session.authority=(revision:number)=>({...record().authorityHistory[0]!,url:'https://other.invalid/',reservationRevision:revision});await assert.rejects(m.gate.retryOrdinarySigned({},{}));assert.equal(m.events.filter(event=>event.startsWith('write:')).length,before);
 m.row={...m.row,kind:'ControlledWow'};await assert.rejects(m.gate.retryOrdinarySigned({},{}));assert.equal(m.events.filter(event=>event.startsWith('write:')).length,before);
});
test('owner revocation after durable intent prevents the retry post',async()=>{
 const m=await retryModel();const current=m.session.current;
 m.session.current=()=>{if(m.events.includes('write:intent'))throw new Error('synthetic owner revoked');current();};
 await assert.rejects(m.gate.retryOrdinarySigned({},{}));assert.equal(m.row.retry?.state,'intent');assert.equal(m.posts.length,0);
});


test('WOW encrypted history exceeds the old lifetime row count and authenticates every complete backup page',async()=>{
  const {archiveWowLedgerRows,allWowLedgerRows}=await import('../wow-spend-ledger-record');
  const backup=await import('../spend-ledger-backup');
  const owner=new WalletKeystore(new InMemoryStorage()),wallet=await owner.createWallet({mnemonic:generateMnemonicPhrase(),password:randomBytes(24).toString('hex')});
  try{
    const codec=await owner.captureWowLedgerCodec(wallet);
    const legacy:WalletWowLedgerSnapshot={schema:1,namespace:codec.namespace,genesis:h('history-genesis'),revision:1,fence:h('history-fence'),operations:Array.from({length:WOW_LEDGER_MAX_OPERATIONS},(_,i)=>({...record(),id32:h('released-'+i),phase:'ReleasedBeforePreparation'}))};
    const old=codec.seal(legacy), archived=archiveWowLedgerRows(codec.open(old));
    const next=validateWowLedgerSnapshot({...archived,revision:archived.revision+1,operations:[{...record(),id32:h('next-generation')}]},codec.namespace);
    const envelope=codec.seal(next), opened=codec.open(envelope);
    assert.ok(allWowLedgerRows(opened).length>WOW_LEDGER_MAX_OPERATIONS);
    assert.deepEqual(opened.history![0]!.operations,legacy.operations);assert.equal(opened.operations.length,1);
    const encoded=backup.encodeSpendLedgerBackup(envelope),restored=backup.decodeSpendLedgerBackup(backup.validateSpendLedgerBackup(encoded,codec.namespace,32*1024*1024+28,cause=>{throw Error(cause);}));
    assert.deepEqual(codec.open(restored),opened);
    assert.throws(()=>codec.open({...envelope,history:[]}));
    const changed=structuredClone(envelope);changed.history![0]!.ciphertext[0]^=1;assert.throws(()=>codec.open(changed));
    assert.deepEqual(codec.open(old),legacy);
    const resealed=codec.seal({...opened,revision:opened.revision+1});
    assert.deepEqual(resealed.history,envelope.history);
  }finally{await owner.lock();}
});

test('ordinary resource admission accounts for future signature bytes before any signer',async()=>{
  const {assertOrdinaryLedgerBudget,ORDINARY_LEDGER_ENCODED_BUDGET}=await import('../spend-ledger-backup');
  const refuse=(cause:string):never=>{throw new WowLedgerRefusal(cause);};
  assert.doesNotThrow(()=>assertOrdinaryLedgerBudget(1024,1024,1,refuse));
  assert.throws(()=>assertOrdinaryLedgerBudget(ORDINARY_LEDGER_ENCODED_BUDGET/2,1,0,refuse));
  assert.throws(()=>assertOrdinaryLedgerBudget(1,ORDINARY_LEDGER_ENCODED_BUDGET,0,refuse));
});


test('actual WOW capacity owner persists all released history atomically, withholds advancement after uncertain readback, and never deletes unknown rows',async()=>{
  const records=await import('../wow-spend-ledger-record');
  const owner=new WalletKeystore(new InMemoryStorage()),wallet=await owner.createWallet({mnemonic:generateMnemonicPhrase(),password:randomBytes(24).toString('hex')});
  try{
    const codec=await owner.captureWowLedgerCodec(wallet);
    const legacy=validateWowLedgerSnapshot({schema:2,namespace:codec.namespace,genesis:h('owner-genesis'),revision:1,fence:h('owner-fence'),operations:Array.from({length:256},(_,i)=>({...record(),id32:h('owner-release-'+i),phase:'ReleasedBeforePreparation'}))},codec.namespace);
    const digest=async(value:any)=>{const {concatBytes}=await import('@noble/hashes/utils');return wowLedgerDigest(concatBytes(records.wowLedgerAad(value),value.ciphertext));};
    let stored=codec.seal(legacy), stale=false, writes=0, observations=0;
    const session:any={current(){},snapshot:legacy,envelope:stored,codec,wallet,excluded:new Set(),database:{async compareReplace(_namespace:string,expected:any,next:any){assert.equal(await digest(expected),await digest(stored));stored=next;writes++;},async read(){return stale?codec.seal(legacy):stored;}}};
    const fail=(cause:string):never=>{throw new WowLedgerRefusal(cause);};
    const persist=await c1Private('persistOperationSnapshot',{validateWowLedgerSnapshot,assertWowBroadcastTransition,qualificationWallets:new WeakMap(),qualificationBoundary(){},equalEnvelope:(a:any,b:any)=>JSON.stringify(a)===JSON.stringify(b),fail});
    const space=await c1Private('makeOrdinaryHistorySpace',{WOW_LEDGER_MAX_OPERATIONS,archiveWowLedgerRows:records.archiveWowLedgerRows,observeOrdinaryInclusion:async()=>{observations++;throw Error('Released rows require no network');},persistOperationSnapshot:persist,fail});
    stale=true;await assert.rejects(space(session),error=>error instanceof WowLedgerRefusal&&error.cause==='exact_readback_required');
    assert.equal(session.snapshot,legacy);assert.equal(writes,1);assert.equal(observations,0);
    const recovered=codec.open(stored);assert.equal(records.allWowLedgerRows(recovered).length,legacy.operations.length);assert.equal(recovered.operations.length,0);
    // A crash after durable CAS retains the complete new head and page. A stale writer cannot overwrite it.
    await assert.rejects(session.database.compareReplace(codec.namespace,session.envelope,codec.seal({...legacy,revision:2})));
    session.snapshot=recovered;session.envelope=stored;stale=false;
    const reserved={...record(),id32:h('after-reopen')};
    await persist(session,{...recovered,revision:recovered.revision+1,operations:[reserved]});
    assert.equal(records.allWowLedgerRows(codec.open(stored)).length,257);
    assert.ok(session.excluded.has(reserved.plan.inputs[0]!.keyImage32));
    const changed=structuredClone(session.snapshot);changed.history[0].operations[0].id32=h('replacement');
    await assert.rejects(persist(session,{...changed,revision:changed.revision+1}),error=>error instanceof WowLedgerRefusal&&error.cause==='history_changed');
  }finally{await owner.lock();}
});


for (const result of ['submitted','unknown'] as const) test(`WOW owner archives only revalidated ${result} wire and retains exclusions after a reorg`,async()=>{
 const records=await import('../wow-spend-ledger-record'),owner=new WalletKeystore(new InMemoryStorage()),wallet=await owner.createWallet({mnemonic:generateMnemonicPhrase(),password:randomBytes(24).toString('hex')});
 try{
  const codec=await owner.captureWowLedgerCodec(wallet),recipe=new TextEncoder().encode('public inert recipe'),wire=new TextEncoder().encode('public inert exact wire');
  const signedRow=(id:string,image:string,state:'submitted'|'unknown'):WowSpendRecord=>{
   const base=record(),p={...base.plan,inputs:base.plan.inputs.map(input=>({...input,keyImage32:h(image)}))},preparation={algorithm32:p.algorithm32,completeContext32:h('complete-'+id),digest32:wowSpendPreparationDigest(recipe),recipeHex:Buffer.from(recipe).toString('hex'),feeAtoms:'500',keyImages:[h(image)],unsignedDigest32:h('unsigned-'+id)};
   return {...base,id32:h(id),plan:p,planDigest32:wowSpendPlanDigest(p),phase:'Signed',preparation,signed:{wireHex:Buffer.from(wire).toString('hex'),txid:h('tx-'+id),wireDigest32:wowLedgerDigest(wire),preparationDigest32:preparation.digest32,attempts:[{id32:h('attempt-'+id),wireDigest32:wowLedgerDigest(wire),authority:base.authorityHistory[0]!,state}]}};
  };
  const submitted=signedRow('submitted-row','spent-key',result),unknown=signedRow('unknown-row','unknown-key','unknown');
  const initial=validateWowLedgerSnapshot({schema:2,namespace:codec.namespace,genesis:h('signed-genesis'),revision:1,fence:h('signed-fence'),operations:[submitted,unknown]},codec.namespace);
  let stored=codec.seal(initial),observations=0,writes=0;
  const session:any={current(){},snapshot:initial,envelope:stored,codec,wallet,confirmedOrdinary:new Set(),excluded:new Set(),database:{async compareReplace(_namespace:string,expected:any,next:any){assert.deepEqual(expected,stored);stored=next;writes++;},async read(){return stored;}}};
  const fail=(cause:string):never=>{throw new WowLedgerRefusal(cause);};
  const persist=await c1Private('persistOperationSnapshot',{validateWowLedgerSnapshot,assertWowBroadcastTransition,qualificationWallets:new WeakMap(),qualificationBoundary(){},equalEnvelope:(a:any,b:any)=>JSON.stringify(a)===JSON.stringify(b),fail});
  const persistRow=await c1Private('persistOperationRow',{persistOperationSnapshot:persist,followerRow:await c1Private('followerRow',{})});
  const space=await c1Private('makeOrdinaryHistorySpace',{WOW_LEDGER_MAX_OPERATIONS,archiveWowLedgerRows:records.archiveWowLedgerRows,observeOrdinaryInclusion:async(_session:unknown,row:WowSpendRecord)=>{observations++;assert.equal(row.id32,submitted.id32);return {sourceAnchor32:h('source-block'),confirmations:10};},persistOperationRow:persistRow,persistOperationSnapshot:persist,fail});
  await space(session);assert.equal(observations,1);assert.equal(writes,2);
  assert.deepEqual(session.snapshot.operations,[unknown]);
  const historical=session.snapshot.history[0].operations[0];assert.deepEqual(historical.signed,submitted.signed);
  assert.ok(session.excluded.has(h('spent-key'))&&session.excluded.has(h('unknown-key')));
  const before=structuredClone(stored),ts=await import('typescript'),source=await readFile(new URL('../wow-spend-ledger.ts',import.meta.url),'utf8'),ast=ts.createSourceFile('owner.ts',source,ts.ScriptTarget.Latest,true);
  const cls=ast.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='WalletWowSpendGate');assert.ok(cls&&ts.isClassDeclaration(cls));
  const method=cls.members.find(node=>ts.isMethodDeclaration(node)&&node.name.getText(ast)==='observeOrdinarySigned');assert.ok(method);
  const code=ts.transpileModule('class Probe {'+method.getText(ast)+'};return Probe;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const Gate=sourceFunction('ordinaryOperationRow','fail','queueOperation','observeOrdinaryInclusion','ordinaryConflictCandidates','persistOperationRow',code)(()=>historical,fail,(_s:unknown,work:()=>unknown)=>work(),async()=>null,async()=>[],()=>{throw Error('Historical pages are immutable');});
  const gate=new Gate();gate.operationSession=()=>session;
  assert.equal((await gate.observeOrdinarySigned({},{})).state,'unknown');assert.deepEqual(stored,before);
  assert.ok(session.excluded.has(h('spent-key')));assert.equal(historical.signed.wireHex,submitted.signed!.wireHex);
 }finally{await owner.lock();}
});


test('new-growth quota leaves an oversized legacy signed ledger readable with its exact recovery bytes',async()=>{
 const owner=new WalletKeystore(new InMemoryStorage()),wallet=await owner.createWallet({mnemonic:generateMnemonicPhrase(),password:randomBytes(24).toString('hex')});
 try{
  const codec=await owner.captureWowLedgerCodec(wallet),recipe=new Uint8Array(4*1024*1024).fill(7),wire=new Uint8Array([1,2,3]);
  const rows=Array.from({length:2},(_,i)=>{
   const base=record(),p={...base.plan,inputs:base.plan.inputs.map(input=>({...input,keyImage32:h('legacy-image-'+i)}))};
   const preparation={algorithm32:p.algorithm32,completeContext32:h('legacy-context-'+i),digest32:wowSpendPreparationDigest(recipe),recipeHex:Buffer.from(recipe).toString('hex'),feeAtoms:'500',keyImages:[h('legacy-image-'+i)],unsignedDigest32:h('legacy-unsigned-'+i)};
   return {...base,id32:h('legacy-signed-'+i),phase:'Signed' as const,plan:p,planDigest32:wowSpendPlanDigest(p),preparation,signed:{wireHex:'010203',txid:h('legacy-tx-'+i),wireDigest32:wowLedgerDigest(wire),preparationDigest32:preparation.digest32,attempts:[{id32:h('legacy-attempt-'+i),wireDigest32:wowLedgerDigest(wire),authority:base.authorityHistory[0]!,state:'unknown' as const}]}};
  });
  const legacy=validateWowLedgerSnapshot({schema:2,namespace:codec.namespace,genesis:h('large-genesis'),revision:1,fence:h('large-fence'),operations:rows},codec.namespace);
  const encrypted=codec.seal(legacy),opened=codec.open(encrypted);
  assert.equal(opened.schema,2);assert.equal(opened.operations[0]!.signed!.wireHex,'010203');assert.equal(opened.operations[1]!.preparation!.digest32,rows[1]!.preparation.digest32);
  const budget=await c1Private('ordinaryWowStorageBudget',{fail:(cause:string):never=>{throw new WowLedgerRefusal(cause);}});
  assert.throws(()=>budget(opened,plan()),error=>error instanceof WowLedgerRefusal&&error.cause==='history_capacity');
  assert.equal(codec.open(encrypted).operations[0]!.signed!.wireHex,'010203');
  recipe.fill(0);
 }finally{await owner.lock();}
});

test('selected privacy sweep refuses either current wallet key and scalar aliases before unmanaged signing',async()=>{
 const {owner,wallet}=await fixture();try{for(const asset of ['wow','xmr'] as const){
  assert.throws(()=>assertDistinctPrivacySweepSource(wallet,wallet.keys[asset].privateSpendKey,asset));
  const {ed25519}=await import('@noble/curves/ed25519');let scalar=0n;for(let i=31;i>=0;i--)scalar=(scalar<<8n)|BigInt(wallet.keys[asset].privateSpendKey[i]!);scalar+=ed25519.CURVE.n;
  const alias=new Uint8Array(32);for(let i=0;i<32;i++){alias[i]=Number(scalar&255n);scalar>>=8n;}
  try{assert.throws(()=>assertDistinctPrivacySweepSource(wallet,alias,asset));}finally{alias.fill(0);}
  assert.doesNotThrow(()=>assertDistinctPrivacySweepSource(wallet,new Uint8Array(32).fill(1),asset));
 }}finally{await owner.lock();}
});

test('actual XMR admission preserves enrolled holds and refuses both legacy signing and WOW substitution',async()=>{
 await initialize(await readFile(new URL('../../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm',import.meta.url)));
 const env=syntheticAbsence(),{owner,wallet,storage}=await fixture(persistentFixtureStorage());
 try{
  const {XMR_SPEND_ALGORITHM32}=await import('../wow-spend-ledger-record'),{privacyLedgerLatchKey}=await import('../wow-spend-ledger');
  await writeBackendConfig(storage,{url:api.getBaseUrl(),apiStyle:api.getWalletApiStyle(),chosenAt:Date.now()});
  const original=record(),selected=validateWowSpendPlan({...original.plan,asset:'xmr',algorithm32:XMR_SPEND_ALGORITHM32,inputs:original.plan.inputs.map(input=>({...input,ring:input.ring.slice(0,16)}))});
  const row:WowSpendRecord={...original,kind:'OrdinaryXmr',plan:selected,planDigest32:wowSpendPlanDigest(selected)};
  const codec=await owner.capturePrivacyLedgerCodec(wallet,'xmr'),state={...snapshot([row]),asset:'xmr' as const,namespace:codec.namespace};
  env.existing(codec.seal(state));await storage.set(privacyLedgerLatchKey(wallet.fingerprint,'xmr'),{schema:1,fingerprint:wallet.fingerprint,namespace:codec.namespace,genesis:state.genesis,state:'Enrolled'});
  const admission=await owner.beginPrivacySpend(wallet,'xmr');try{
   assert.equal(assertPrivacySpendAdmission(admission,wallet,'xmr'),admission);assert.equal(admission.mode,'ledger');
   assert(admission.excludedKeyImages().has(selected.inputs[0]!.keyImage32));assert.throws(()=>admission.assertLegacySpend());
   assert.throws(()=>assertPrivacySpendAdmission(admission,wallet,'wow'));assert.throws(()=>assertPrivacySpendAdmission({...admission},wallet,'xmr'));
  }finally{await admission.close();}assert.equal(env.held(),0);
 }finally{await owner.lock();env.restore();}
});


test('independent owners serialize privacy admission and reopen ordinary and swap holds together', async context => {
  const locks = navigator.locks;
  if (!locks) return context.skip('This test requires native Node Web Locks.');
  await initialize(await readFile(new URL('../../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm', import.meta.url)));
  const { XMR_SPEND_ALGORITHM32 } = await import('../wow-spend-ledger-record');
  const { privacyLedgerLatchKey } = await import('../wow-spend-ledger');
  for (const asset of ['xmr', 'wow'] as const) {
    const env = syntheticAbsence(locks);
    const { owner, wallet, storage, password } = await fixture(persistentFixtureStorage());
    const secondOwner = new WalletKeystore(storage);
    let first: Awaited<ReturnType<InstanceType<typeof WalletKeystore>['beginPrivacySpend']>> | undefined;
    let pending: ReturnType<InstanceType<typeof WalletKeystore>['beginPrivacySpend']> | undefined;
    const waiting = new AbortController();
    try {
      await writeBackendConfig(storage, {url:api.getBaseUrl(), apiStyle:api.getWalletApiStyle(), chosenAt:Date.now()});
      const operation = record();
      const row = (label: string, role: 'Ordinary' | 'Follower'): WowSpendRecord => {
        const selected = validateWowSpendPlan({
          ...operation.plan, asset, algorithm32: asset === 'xmr' ? XMR_SPEND_ALGORITHM32 : WOW_SPEND_ALGORITHM32,
          inputs: operation.plan.inputs.map(input => ({...input, keyImage32:h(label + ' image'), ring:input.ring.slice(0, asset === 'xmr' ? 16 : 22)})),
        });
        const purpose = role === 'Follower' ? {schema:1 as const, bindingDigest32:h(label + ' binding'), targetDigest32:h(label + ' target'),
          recoveryPolicyDigest32:h(label + ' policy'), baseCapsuleDigest32:h(label + ' capsule'), queryDigest32:h(label + ' query')} : undefined;
        return {...operation, id32:h(label), plan:selected, planDigest32:wowSpendPlanDigest(selected), kind:privacySpendKind(asset,role), ...(purpose ? {purpose} : {})};
      };
      const ordinary = row('ordinary reserved', 'Ordinary');
      Object.assign(ordinary.authorityHistory[0]!, {url: api.getBaseUrl(), dialect: api.getWalletApiStyle()});
      const canceled = {...row('ordinary released', 'Ordinary'), phase:'ReleasedBeforePreparation' as const};
      const swap = row('first swap', 'Follower'), nextSwap = row('second swap', 'Follower');
      const recipe = new Uint8Array(32).fill(0x12), wire = new Uint8Array(32).fill(0x34);
      const preparation = {algorithm32:swap.plan.algorithm32, completeContext32:h('prep context'), recipeHex:'12'.repeat(32),
        digest32:wowSpendPreparationDigest(recipe,asset), feeAtoms:'500', keyImages:[swap.plan.inputs[0]!.keyImage32], unsignedDigest32:h('prep wire')};
      const signed: WowSpendRecord = {...swap, phase:'Signed', preparation, signed:{wireHex:'34'.repeat(32), txid:h('deposit txid'),
        wireDigest32:wowLedgerDigest(wire), preparationDigest32:preparation.digest32, attempts:[]}};
      const attempt = {id32:h('unknown deposit attempt'), wireDigest32:signed.signed!.wireDigest32, authority:signed.authorityHistory[0]!, state:'intent' as const};
      const unknown = settleWowBroadcastIntent(appendWowBroadcastIntent(signed,attempt),attempt.id32,'unknown');
      const codec = await owner.capturePrivacyLedgerCodec(wallet,asset);
      // A previously acknowledged, observed payment is still history and
      // its input stays excluded, even after another window releases a hold.
      const paid = row('earlier payment', 'Ordinary');
      const keyImages = [paid.plan.inputs[0]!.keyImage32];
      const txid = h('earlier tx');
      const earlier: WowSpendRecord = {
        ...paid, phase: 'Signed', preparation: { ...preparation, keyImages },
        signed: { ...signed.signed!, txid, attempts: [{
          ...attempt, id32: h('earlier attempt'), authority: paid.authorityHistory[0]!, state: 'submitted',
        }] },
        observation: { kind: 'confirmed-own', transaction32: txid, sourceAnchor32: h('previous block'), keyImages },
      };
      const state = {...snapshot([earlier,ordinary,canceled,unknown,nextSwap]), ...(asset === 'xmr' ? {asset} : {}), namespace:codec.namespace};
      const conflict = {...nextSwap, plan:unknown.plan, planDigest32:unknown.planDigest32};
      assert.throws(() => codec.seal({...state, operations:[ordinary,canceled,unknown,conflict]}), /conflicting_holds/);
      assert.throws(() => codec.seal({...state, operations:[{...ordinary,plan:nextSwap.plan,planDigest32:nextSwap.planDigest32},canceled,unknown,nextSwap]}), /conflicting_holds/);
      env.existing(codec.seal(state));
      await storage.set(privacyLedgerLatchKey(wallet.fingerprint,asset), {schema:1, fingerprint:wallet.fingerprint, namespace:codec.namespace, genesis:state.genesis, state:'Enrolled'});
      const reopenedWallet = await secondOwner.unlock(password);
      assert.equal(reopenedWallet.fingerprint, wallet.fingerprint);
      first = await owner.beginPrivacySpend(wallet,asset);
      const expected = new Set([earlier,ordinary,unknown,nextSwap].map(value => value.plan.inputs[0]!.keyImage32));
      assert.deepEqual(first.excludedKeyImages(),expected);
      pending = secondOwner.beginPrivacySpend(reopenedWallet,asset,waiting.signal);
      void pending.catch(()=>{});
      const name = 'smirk-wow-ledger-owner:' + codec.namespace;
      for (let attempt = 0; attempt < 20; attempt++) {
        if ((await locks.query()).pending?.some(entry => entry.name === name)) break;
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      assert.ok((await locks.query()).pending?.some(entry => entry.name === name), 'second wallet custody waits for the same asset namespace');
      waiting.abort();
      await assert.rejects(pending);
      assert.ok((await locks.query()).held?.some(entry => entry.name === name), 'cancellation cannot retire the other owner');
      await first.close();
      first = undefined;
      const reopened = await secondOwner.beginPrivacySpend(reopenedWallet,asset);
      try {
        assert.deepEqual(reopened.excludedKeyImages(), expected);
        const gate = WalletKeystore.privacySpendGateFor(reopenedWallet, asset);
        if (closedFixture) {
          assert.throws(() => gate.listOrdinaryRecovery(reopened), /ordinary_operation_source_closed/);
          assert.throws(() => gate.releaseUnsignedOrdinary(reopened, {} as never), /ordinary_operation_source_closed/);
          assert.deepEqual(reopened.excludedKeyImages(), expected);
          continue;
        }
        const held = gate.listOrdinaryRecovery(reopened).find(item => item.operation32 === ordinary.id32);
        assert.equal(held?.operation32, ordinary.id32);
        await gate.releaseUnsignedOrdinary(reopened, held!);
      } finally { await reopened.close(); }
      // The original owner must see the other window's release. Neither
      // pending swap can lose its own input, including the uncertain deposit.
      first = await owner.beginPrivacySpend(wallet, asset);
      assert.deepEqual(first.excludedKeyImages(), new Set([earlier, unknown, nextSwap].map(r => r.plan.inputs[0]!.keyImage32)));
      const gate = WalletKeystore.privacySpendGateFor(wallet, asset);
      assert.deepEqual(gate.listOrdinaryRecovery(first).map(item => [item.operation32, item.attempt]),
        [[earlier.id32, 'confirmed']]);
      await gate.checkOrdinaryAvailability(first);
    } finally {
      waiting.abort();
      await first?.close();
      await pending?.then(admission=>admission.close(),()=>{});
      await secondOwner.lock();
      await owner.lock();
      env.restore();
    }
  }
});

test('saved payment history needs no evidence reads; an unobserved unknown send still blocks', async () => {
  const reads: string[] = [];
  const refresh = await c1Private('refreshObservedOrdinary', {
    observeOrdinaryInclusion: async (_session: unknown, row: WowSpendRecord) => { reads.push(row.id32); return null; },
  });
  const check = await c1Private('assertNoUnresolvedOrdinary', { fail: (reason: string) => { throw Error(reason); } });
  for (const asset of ['wow', 'xmr'] as const) {
    const payment = (id: number, state: 'submitted' | 'unknown', observed = true) => ({
      ...record(), id32: h(asset + id), kind: privacySpendKind(asset, 'Ordinary'),
      plan: { ...plan(), asset }, phase: 'Signed', observation: observed ? { kind: 'confirmed-own' } : null,
      signed: { attempts: [{ state }] },
    });
    const accepted = Array.from({length: 20}, (_, i) => payment(i, 'submitted'));
    const retry = { ...payment(20, 'unknown'), retry: { state: 'submitted' } };
    const observed = payment(21, 'unknown');
    const session = { current() {}, confirmedOrdinary: new Set<string>(),
      snapshot: { operations: [...accepted, retry, observed] } };
    await refresh(session);
    assert.deepEqual(reads, []);
    check(session);
    session.snapshot.operations.push(payment(22, 'unknown', false));
    await refresh(session);
    assert.deepEqual(reads, []);
    assert.throws(() => check(session), /ordinary_operation_unresolved/);
  }
});
