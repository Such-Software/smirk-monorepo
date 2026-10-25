import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { initialize } from '@smirk/wasm';
import { ensureSessionSecrets } from '../../../../extension/src/popup/session-signing';
import { WalletKeystore, restoreUnlockedFromCache, serializeForSessionCache, reviveForSessionCache } from '../../keystore';
import { generateMnemonicPhrase } from '../../hd';
import { ChromeLocalStorage, InMemoryStorage, type PlatformStorage } from '../../state/platform';
import { api } from '../../api';
import { writeBackendConfig } from '../../api/backend-config';
import { chainProviders } from '../../chain/registry';
import { SmirkLwsProvider } from '../../chain/smirk-backend';
import { WOW_SPEND_LEDGER_INSTALLATION_ENABLED, WalletWowSpendGate, assertDistinctWowSweepSource, assertWowSpendAdmission, wowLedgerLatchKey } from '../wow-spend-ledger';
import { validateWowSpendPlan, wowSpendPlanDigest, WOW_SPEND_ALGORITHM32, wowSpendPreparationDigest, validateWowLedgerSnapshot, wowLedgerDigest, wowLedgerNamespace, WowLedgerRefusal,
  type WalletWowLedgerSnapshot, type WowSpendPlan, type WowSpendRecord } from '../wow-spend-ledger-record';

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
  const wallet = await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password: randomBytes(24).toString('hex') });
  return { storage, owner, wallet };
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
    assert.equal(WOW_SPEND_LEDGER_INSTALLATION_ENABLED, false);
    await assert.rejects(owner.installWowSpendLedger(wallet), error => error instanceof WowLedgerRefusal && error.cause === 'installation_closed');
    await assert.rejects(owner.beginWowSpend(wallet));
  } finally { await owner.lock(); }
});

/** Synthetic terminal-only IDB/lock adapters. These do not qualify browser durability. */
function syntheticAbsence() {
  const originals = { navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'), indexedDB: Object.getOwnPropertyDescriptor(globalThis, 'indexedDB') };
  let dbProbes = 0, created = 0, held = 0;
  let existingRow: unknown, rowPresent = false;
  const database = { version: 1, objectStoreNames: { length: 1, contains: (name: string) => name === 'wallets' }, close() {},
    onversionchange: null,
    transaction: () => {
      let reads = 0;
      const tx = { oncomplete: null as null | (() => void), onerror: null, onabort: null, objectStore: () => {
        const read = (result: unknown) => {
          reads++;
          const request = { result: structuredClone(result), onsuccess: null as null | (() => void) };
          queueMicrotask(() => { request.onsuccess?.(); reads--; if (reads === 0) queueMicrotask(() => tx.oncomplete?.()); }); return request;
        };
        return { get: () => read(existingRow), getKey: (key: string) => read(rowPresent ? key : undefined) };
      } }; return tx;
    },
  };
  const locks = { request: async (_name: string, options: { signal: AbortSignal }, callback: (lock: object) => Promise<void>) => {
    if (options.signal.aborted) throw new DOMException('Revoked', 'AbortError');
    held++; try { await callback({}); } finally { held--; }
  } };
  const idb = { open: () => {
    dbProbes++;
    const request = { result: database, onsuccess: null as null | (() => void), error: null as DOMException | null, transaction: { abort: () => {
      created--; queueMicrotask(() => { request.error = new DOMException('Creation aborted', 'AbortError'); request.onerror?.(); });
    } }, onupgradeneeded: null as null | ((event: { oldVersion: number }) => void), onerror: null as null | (() => void) };
    queueMicrotask(() => { if (rowPresent) request.onsuccess?.(); else { created++; request.onupgradeneeded?.({ oldVersion: 0 }); } }); return request;
  } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: idb });
  return { existing: (row: unknown) => { existingRow = row; rowPresent = true; }, probes: () => dbProbes, created: () => created, held: () => held,
    restore: () => { for (const key of ['navigator', 'indexedDB'] as const) { const descriptor = originals[key]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } } };
}
test('legacy admission requires positive terminal IDB absence and binds the exact SDK route epoch', async () => {
  const env = syntheticAbsence(), { owner, wallet, storage } = await fixture();
  const original = chainProviders.lws('wow');
  try {
    await writeBackendConfig(storage, { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() });
    const admission = await owner.beginWowSpend(wallet);
    assert.equal(admission.mode, 'legacy'); assert.ok(env.probes() > 0); assert.equal(env.created(), 0); assert.ok(env.held() > 0);
    admission.assertLegacySpend(); assertWowSpendAdmission(admission, wallet);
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
      async get(key) { const result: Record<string, unknown> = {}; for (const name of typeof key === 'string' ? [key] : key) if (values.has(name)) result[name] = structuredClone(values.get(name)); return result; },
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
  const env = syntheticAbsence(), { owner, wallet, storage } = await fixture();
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
    await storage.remove('smirk_backend_v1');
    await assert.rejects(owner.beginWowSpend(wallet));
    assert.equal(env.held(), 0);
  } finally { await owner.lock(); env.restore(); }
});

test('new ordinary producers stay closed before plan getters, custody extraction or storage writes', async () => {
  const env = syntheticAbsence(), { owner, wallet, storage } = await fixture(persistentFixtureStorage());
  try {
    await writeBackendConfig(storage, { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() });
    const codec = await owner.captureWowLedgerCodec(wallet), state = { ...snapshot([record()]), namespace: codec.namespace };
    env.existing(codec.seal(state));
    await storage.set(wowLedgerLatchKey(wallet.fingerprint), { schema: 1, fingerprint: wallet.fingerprint, namespace: codec.namespace, genesis: state.genesis, state: 'Enrolled' });
    const admission = await owner.beginWowSpend(wallet), gate = WalletKeystore.wowSpendGateFor(wallet); let observed = false;
    const inaccessiblePlan = new Proxy({} as WowSpendPlan, { get() { observed = true; throw new Error('Public test getter'); }, ownKeys() { observed = true; return []; } });
    const ref = Object.freeze({ type: 'wow-spend-operation' as const, operation32: h('operation') });
    try {
      for (const action of [() => gate.reserveOrdinary(admission, inaccessiblePlan), () => gate.resumeOrdinary(admission, h('operation')),
        () => gate.prepareAndSignExact(admission, ref), () => gate.releaseBeforePreparation(admission, ref),
        () => gate.reserveOrdinary({ ...admission }, inaccessiblePlan)])
        assert.throws(action, error => error instanceof WowLedgerRefusal && error.cause === 'ordinary_operation_source_closed');
      assert.equal(observed, false); assert.equal(env.held(), 2);
      assert.ok(admission.excludedKeyImages().has(state.operations[0]!.plan.inputs[0]!.keyImage32));
      assert.equal(codec.open(codec.seal(state)).operations[0]!.phase, 'Reserved');
    } finally { await admission.close(); }
    assert.equal(env.held(), 0);
  } finally { await owner.lock(); env.restore(); }
});
