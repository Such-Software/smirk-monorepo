import assert from 'node:assert/strict';
import test from 'node:test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { registerHooks } from 'node:module';
import ts from 'typescript';

// Project one reviewed source selector into this isolated process. Shipping source stays null.
registerHooks({ load(url, context, nextLoad) {
  const result = nextLoad(url, context);
  if (url.endsWith('/swaps/basicswap/protocol-bridge-host.ts')) {
    let source = String(result.source);
    const tree = ts.createSourceFile(url, source, ts.ScriptTarget.ES2022, true);
    const names = new Set(['restoreFollowerRecovery', 'captureFollowerRecoveryAction', 'executeFollowerRecoveryAction']);
    const functions = tree.statements.filter((statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && !!statement.name && names.has(statement.name.text));
    assert.equal(functions.length, names.size);
    for (const statement of functions.sort((a, b) => b.getStart(tree) - a.getStart(tree))) {
      const name = statement.name!.text, operation = name === 'restoreFollowerRecovery' ? 'restore'
        : name === 'captureFollowerRecoveryAction' ? 'capture' : 'execute';
      const prefix = operation === 'restore' || operation === 'execute' ? 'async function' : 'function';
      source = source.slice(0, statement.getStart(tree)) + `${prefix} ${name}(...args) { return globalThis.__smirkPortableFollowerBridge.${operation}(...args); }`
        + source.slice(statement.end);
    }
    return { ...result, source };
  }
  if (!url.endsWith('/internal/portable-follower-import-source.ts')) return result;
  const source = String(result.source);
  const selected = `Object.freeze({sourceCommit40:'${'01'.repeat(20)}',nativeInputsDigest32:'${'3'.padStart(64, '0')}',productWasmDigest32:'${'4'.padStart(64, '0')}',productGlueDigest32:'${'5'.padStart(64, '0')}',walletWasmDigest32:'${'6'.padStart(64, '0')}',algorithmId:'BasicSwap/LTC-WOW/follower-recovery/v1'})`;
  const replacement = source.replace(/(portableFollowerImportSource\s*=\s*)null/, `$1${selected}`);
  assert.notEqual(replacement, source, 'the test projection must replace the source-owned closed selector');
  return { ...result, source: replacement };
} });

const { WalletKeystore, restoreUnlockedFromCache } = await import('../../../keystore');
const { api } = await import('../../../api');
const { BACKEND_CONFIG_KEY } = await import('../../../api/backend-config');
const { ChromeLocalStorage, InMemoryStorage } = await import('../../../state/platform');
const { canonicalJson } = await import('../../../state/session-state');
const { PROTOCOL_DB, ProtocolDatabase } = await import('../protocol-indexeddb');
const { WOW_LEDGER_DB, wowLedgerLatchKey } = await import('../../../payments/wow-spend-ledger');
const { NATIVE_FOLLOWER_BACKUP_ALGORITHM, nativeFollowerBackupSourceFacts,
  nativeFollowerPurposeDigest, validateNativeFollowerBackupBundle } = await import('../follower-backup');
const { WOW_SPEND_ALGORITHM32, wowLedgerDigest, wowSpendPlanDigest, wowSpendPreparationDigest } = await import('../../../payments/wow-spend-ledger-record');

const h = (n: number) => n.toString(16).padStart(64, '0');
const digest = (value: Uint8Array) => bytesToHex(sha256(value));
const enc = new TextEncoder();
const scope = (signal: AbortSignal) => ({ signal, validUntil: Math.floor(Date.now() / 1000) + 3600,
  transport: { client: api, signal, assertCurrent() {}, trackTerminal() {} }, assertCurrent() {}, action() { throw Error('historical action unavailable'); } }) as never;

async function archiveFixture(mode: 'pre-c1' | 'signed-c1' = 'pre-c1') {
  const source = new WalletKeystore(new InMemoryStorage()), password = crypto.randomUUID();
  const wallet = await source.createWallet({ mnemonic: generateMnemonic(wordlist), password, iterations: 1000 });
  const ledger = await source.captureWowLedgerCodec(wallet);
  const purpose = { schema: 1, bindingDigest32: h(70), targetDigest32: h(14), recoveryPolicyDigest32: h(12),
    baseCapsuleDigest32: h(11), queryDigest32: h(71) };
  const ring = Array.from({ length: 22 }, (_, index) => ({ globalIndex: String(index), key32: h(100 + index), commitment32: h(130 + index) }));
  const plan = { schema: 1, asset: 'wow', network: 'mainnet', algorithm32: WOW_SPEND_ALGORITHM32,
    walletPublicSpend32: h(160), walletPublicView32: h(161),
    inputs: [{ publicKey32: ring[3]!.key32, transactionPublicKey32: h(162), outputIndex: 0, globalIndex: '3', amount: '10000',
      commitment32: ring[3]!.commitment32, subaddress: { major: 0, minor: 1 }, keyImage32: h(163), source: null, ring }],
    recipient: { address: 'WW', amount: '9000' }, change: { address: 'XX', subaddress: { major: 0, minor: 0 } },
    feeRate: '1', feeMask: '1', maxFee: '5000', unlockTime: '0', memo: null };
  const recipe = new Uint8Array(32).fill(0x12), wire = new Uint8Array(32).fill(0x34);
  const preparation = { algorithm32: WOW_SPEND_ALGORITHM32, completeContext32: h(164), digest32: wowSpendPreparationDigest(recipe),
    recipeHex: bytesToHex(recipe), feeAtoms: '500', keyImages: [h(163)], unsignedDigest32: h(165) };
  const wireDigest32 = wowLedgerDigest(wire), transaction32 = h(166), operation32 = h(167), planDigest32 = wowSpendPlanDigest(plan as never);
  const authority = { session32: h(168), walletGeneration: 0, providerGeneration: 0, clientGeneration: 0, backendIdentity32: h(169),
    url: 'https://fixture.invalid/api/v1', dialect: 'namespaced', fence: h(170), reservationRevision: 1, validUntil: '1999999999' };
  const signed = { wireHex: bytesToHex(wire), txid: transaction32, wireDigest32, preparationDigest32: preparation.digest32,
    attempts: [{ id32: h(171), wireDigest32, authority, state: 'unknown' }] };
  const operations = mode === 'signed-c1' ? [{ id32: operation32, kind: 'FollowerWow', purpose, phase: 'Signed', plan,
    planDigest32, authorityHistory: [authority], preparation, signed, observation: null }] : [];
  const state = { schema: 1 as const, namespace: ledger.namespace, genesis: h(1), revision: 1, fence: h(2), operations };
  const envelope = ledger.seal(state as never), checkpoint = crypto.getRandomValues(new Uint8Array(80));
  const sourceFacts = { sourceCommit40: '01'.repeat(20), nativeInputsDigest32: h(3), productWasmDigest32: h(4),
    productGlueDigest32: h(5), walletWasmDigest32: h(6), algorithmId: NATIVE_FOLLOWER_BACKUP_ALGORITHM };
  const facts = nativeFollowerBackupSourceFacts(sourceFacts);
  const wallet32 = digest(concatBytes(enc.encode('Smirk/native-wallet-scope/v1\0'), hexToBytes(wallet.fingerprint), new Uint8Array([1])));
  const locator = { wallet32, scope32: h(16), session32: h(7), capsule32: h(11), namespace32: h(17) };
  const original = digest(concatBytes(enc.encode('Smirk/protocol-vault/async-namespace/v2\0'), hexToBytes(locator.session32)));
  const metadata = { schema: 1, kind: 'follower-recovery', wallet32, session32: locator.session32, graph32: h(8), ...facts,
    v4Digest32: h(9), v4Revision: '4', msg4Receipt32: h(10), baseCapsuleDigest32: locator.capsule32,
    checkpointDigest32: digest(checkpoint), revision: '1', policyDigest32: h(12), watchReceiptDigest32: h(13),
    targetDigest32: h(14), originalLtcProof32: h(15),
    c1: mode === 'signed-c1' ? { operation32, planDigest32, purposeDigest32: nativeFollowerPurposeDigest(purpose) } : null,
    signedDeposit: mode === 'signed-c1' ? { transaction32, wireDigest32 } : null };
  const protocol = [
    { role: 'outbox', namespace32: locator.scope32, fence: { version: 1, token32: h(51), state: 'held' }, ciphertextHex: 'ab'.repeat(48) },
    { role: 'original', namespace32: original, fence: { version: 1, token32: h(52), state: 'held' }, ciphertextHex: 'cd'.repeat(48) },
    { role: 'recovery', namespace32: locator.namespace32, fence: { version: 1, token32: h(53), state: 'held' }, ciphertextHex: bytesToHex(checkpoint) },
  ];
  const bundle = validateNativeFollowerBackupBundle({ schema: 2, kind: 'native-follower-backup', fingerprint: wallet.fingerprint,
    source: sourceFacts, native: { schema: 1, locatorJson: canonicalJson(locator), checkpointHex: bytesToHex(checkpoint), metadataJson: canonicalJson(metadata) },
    wow: { ledger: { schema: 1, namespace: envelope.namespace, genesis: envelope.genesis, revision: envelope.revision,
      fence: envelope.fence, ciphertextHex: bytesToHex(envelope.ciphertext) },
      latch: { schema: 1, fingerprint: wallet.fingerprint, namespace: envelope.namespace, genesis: envelope.genesis, state: 'Enrolled' } },
    protocol, backend: { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle() } });
  const codec = await source.captureNativeFollowerBackupCodec(wallet), archive = codec.seal(bundle);
  const scoped = restoreUnlockedFromCache({ keys: structuredClone(wallet.keys), addresses: structuredClone(wallet.addresses),
    fingerprint: wallet.fingerprint, ...(wallet.sessionSecrets ? { sessionSecrets: structuredClone(wallet.sessionSecrets) } : {}) });
  codec.close(); await source.lock();
  return { archive, password, bundle, scoped };
}

type Row = { key: string; value: unknown };
function profileModel(abortOnLatch: AbortController) {
  const values = new Map<string, unknown>(), listeners = new Set<(changes: object, area: string) => void>();
  const databases = new Map<string, Map<string, Map<string, unknown>>>(), held = new Set<string>();
  const storage = new ChromeLocalStorage({ storage: { local: {
    async get(key: string | null) {
      if (key === null) return Object.fromEntries(values);
      const found = values.has(key) ? { [key]: values.get(key) } : {};
      if (key.startsWith('smirk_wow_spend_required_v1:') && values.has(key)) abortOnLatch.abort();
      return found;
    },
    async set(rows: Record<string, unknown>) { for (const [key, value] of Object.entries(rows)) {
      values.set(key, value); for (const listener of listeners) listener({ [key]: {} }, 'local');
    } },
    async remove(key: string) { values.delete(key); },
  }, onChanged: { addListener(listener: any) { listeners.add(listener); }, removeListener(listener: any) { listeners.delete(listener); } } } } as never);
  const previous = { navigator: globalThis.navigator, indexedDB: globalThis.indexedDB,
    localStorage: globalThis.localStorage, sessionStorage: globalThis.sessionStorage };
  const request = <T>(work: () => T, tx: any) => {
    const result: any = { result: undefined, onsuccess: undefined, onerror: undefined };
    tx.pending++;
    setImmediate(() => {
      if (tx.aborted) return;
      try { result.result = work(); result.onsuccess?.(); }
      catch (error) { tx.error = error; result.onerror?.(); tx.onerror?.({ target: { error } }); tx.abort(); }
      tx.pending--; tx.finish();
    });
    return result as IDBRequest<T>;
  };
  const dbFor = (name: string, stores: Map<string, Map<string, unknown>>) => {
    const db: any = { version: 1, onversionchange: null, onclose: null, close() {},
      get objectStoreNames() { return { length: stores.size, contains: (key: string) => stores.has(key) }; },
      createObjectStore(key: string) { stores.set(key, new Map()); return {}; },
      transaction(names: string | string[], mode: IDBTransactionMode, options?: { durability?: string }) {
        const selected = Array.isArray(names) ? names : [names];
        const tx: any = { durability: options?.durability ?? 'default', mode, pending: 0, aborted: false,
          oncomplete: null, onabort: null, onerror: null, error: null,
          abort() { if (tx.aborted) return; tx.aborted = true; setImmediate(() => tx.onabort?.()); },
          finish() { if (tx.pending === 0 && !tx.aborted) setImmediate(() => { if (!tx.aborted && tx.pending === 0) tx.oncomplete?.(); }); },
          objectStore(key: string) {
            assert.ok(selected.includes(key)); const rows = stores.get(key); assert.ok(rows);
            return { keyPath: null, autoIncrement: false, indexNames: { length: 0 },
              count: () => request(() => rows.size, tx),
              get: (id: string) => request(() => rows.get(id), tx),
              getKey: (id: string) => request(() => rows.has(id) ? id : undefined, tx),
              getAllKeys: () => request(() => [...rows.keys()].sort(), tx),
              getAll: () => request(() => [...rows.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value), tx),
              add(value: unknown, id: string) { if (rows.has(id)) throw Error('occupied'); rows.set(id, structuredClone(value)); return request(() => id, tx); },
              openKeyCursor() {
                const keys = [...rows.keys()].sort(), cursor: any = { result: null, onsuccess: null }; let index = 0;
                tx.pending++;
                const next = () => setImmediate(() => { if (tx.aborted) return;
                  const key = keys[index++]; cursor.result = key === undefined ? null : { key, continue: next }; cursor.onsuccess?.();
                  if (key === undefined) { tx.pending--; tx.finish(); }
                }); next(); return cursor;
              },
            };
          },
        }; return tx;
      },
    };
    void name; return db;
  };
  const indexedDB = { async databases() { return [...databases.keys()].map(name => ({ name, version: 1 })); },
    open(name: string) {
      const result: any = { result: undefined, transaction: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      setImmediate(() => {
        let stores = databases.get(name), fresh = !stores;
        if (!stores) { stores = new Map(); databases.set(name, stores); }
        const db = dbFor(name, stores); result.result = db;
        if (fresh) {
          const listeners = new Map<string, (() => void)[]>();
          result.transaction = { abort() { result.onerror?.(); }, addEventListener(kind: string, callback: () => void) {
            listeners.set(kind, [...(listeners.get(kind) ?? []), callback]);
          } };
          result.onupgradeneeded?.({ oldVersion: 0 });
          for (const callback of listeners.get('complete') ?? []) callback();
        }
        result.onsuccess?.();
      });
      return result;
    } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { async request(name: string, options: unknown, callback: (grant: object | null) => Promise<unknown>) {
    void options; if (held.has(name)) return callback(null);
    held.add(name); try { return await callback({ name }); } finally { held.delete(name); }
  } } } });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: indexedDB });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { length: 0 } });
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { length: 0 } });
  return { storage, values, databases, held, restore() { for (const [key, value] of Object.entries(previous))
    Object.defineProperty(globalThis, key, { configurable: true, value }); } };
}

function holdNextPasswordDerivation() {
  const actualCrypto = globalThis.crypto, actualSubtle = actualCrypto.subtle;
  let enter!: () => void, release!: () => void, once = false;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const subtle = new Proxy(actualSubtle, { get(target, key) {
    if (key === 'deriveBits') return async (...args: Parameters<SubtleCrypto['deriveBits']>) => {
      if (!once) { once = true; enter(); await held; }
      return target.deriveBits(...args);
    };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: new Proxy(actualCrypto, {
    get(target, key) { if (key === 'subtle') return subtle;
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; },
  }) });
  return { entered, release, restore() { release(); Object.defineProperty(globalThis, 'crypto', { configurable: true, value: actualCrypto }); } };
}

test('authenticated portable staging writes exact three rows and retains quarantine when native admission is canceled', async () => {
  const fixture = await archiveFixture(), abort = new AbortController(), model = profileModel(abort);
  try {
    const owner = new WalletKeystore(model.storage);
    await assert.rejects(owner.restorePortableFollowerRecovery(fixture.password, fixture.archive,
      scope(abort.signal)));
    const protocol = model.databases.get(PROTOCOL_DB);
    assert.ok(protocol);
    const records = protocol.get('records'), fences = protocol.get('fences');
    assert.ok(records && fences);
    assert.deepEqual([...records.keys()].sort(), fixture.bundle.protocol!.map(row => row.namespace32).sort());
    for (const row of fixture.bundle.protocol!) {
      assert.deepEqual(records.get(row.namespace32), hexToBytes(row.ciphertextHex));
      const local = fences.get(row.namespace32) as { token: Uint8Array; state: string };
      assert.equal(local.state, 'released'); assert.notEqual(bytesToHex(local.token), row.fence.token32);
    }
    const wow = model.databases.get(WOW_LEDGER_DB)?.get('wallets'); assert.ok(wow);
    assert.deepEqual([...wow.keys()], [fixture.bundle.wow.ledger.namespace]);
    assert.ok(model.values.has(wowLedgerLatchKey(fixture.bundle.fingerprint)));
    assert.equal((model.values.get('smirk_follower_recovery_only_v1') as { state: string }).state, 'quarantined');
    assert.throws(() => owner.getUnlocked());
    const restarted = new WalletKeystore(model.storage);
    assert.equal((await restarted.getState()).kind, 'locked');
    await assert.rejects(restarted.unlock(fixture.password));
    assert.equal(restarted.admitRestoredSession(fixture.scoped, restarted.captureSessionGeneration(), fixture.bundle.fingerprint, true), null);
    const beforeRetry = [...records].map(([key, value]) => [key, bytesToHex(value as Uint8Array)]);
    await assert.rejects(new WalletKeystore(model.storage).restorePortableFollowerRecovery(fixture.password, fixture.archive,
      scope(new AbortController().signal)));
    assert.deepEqual([...records].map(([key, value]) => [key, bytesToHex(value as Uint8Array)]), beforeRetry);
    assert.equal(model.held.size, 0);
  } finally { model.restore(); }
});

test('occupied portable target refuses before staging any component', async () => {
  const fixture = await archiveFixture(), abort = new AbortController(), model = profileModel(abort);
  try {
    model.values.set('existing-preference', true);
    const owner = new WalletKeystore(model.storage);
    await assert.rejects(owner.restorePortableFollowerRecovery(fixture.password, fixture.archive,
      scope(abort.signal)));
    assert.deepEqual([...model.values.keys()], ['existing-preference']);
    assert.equal(model.databases.size, 0);
  } finally { model.restore(); }
});

test('archive corruption refuses before the first target write', async () => {
  const fixture = await archiveFixture(), abort = new AbortController(), model = profileModel(abort);
  try {
    const archive = new Uint8Array(fixture.archive); archive[archive.length - 1]! ^= 1;
    await assert.rejects(new WalletKeystore(model.storage).restorePortableFollowerRecovery(fixture.password, archive,
      scope(abort.signal)));
    assert.equal(model.values.size, 0); assert.equal(model.databases.size, 0);
  } finally { model.restore(); }
});

test('unknown header write leaves the durable quarantine and refuses ordinary restart', async () => {
  const fixture = await archiveFixture(), abort = new AbortController(), model = profileModel(abort);
  const write = model.storage.set.bind(model.storage);
  (model.storage as any).set = async (key: string, value: unknown) => {
    await write(key, value); if (key === 'smirk_keystore_v1') throw Error('modeled unknown header outcome');
  };
  try {
    await assert.rejects(new WalletKeystore(model.storage).restorePortableFollowerRecovery(fixture.password, fixture.archive,
      scope(abort.signal)));
    assert.equal((model.values.get('smirk_follower_recovery_only_v1') as { state: string }).state, 'quarantined');
    assert.equal(model.databases.size, 0);
    await assert.rejects(new WalletKeystore(model.storage).unlock(fixture.password));
  } finally { model.restore(); }
});

test('an occupied protocol row appearing after inventory cannot be replaced', async () => {
  const fixture = await archiveFixture(), abort = new AbortController(), model = profileModel(abort);
  const row = fixture.bundle.protocol![0]!, existing = new Uint8Array(64).fill(0x55);
  model.databases.set(PROTOCOL_DB, new Map([
    ['fences', new Map([[row.namespace32, { version: 1, token: hexToBytes(h(75)), state: 'released' }]])],
    ['records', new Map([[row.namespace32, existing]])],
  ]));
  const indexedDB = globalThis.indexedDB;
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open: indexedDB.open.bind(indexedDB), databases: async () => [],
  } });
  try {
    await assert.rejects(new WalletKeystore(model.storage).restorePortableFollowerRecovery(fixture.password, fixture.archive,
      scope(abort.signal)));
    assert.deepEqual(model.databases.get(PROTOCOL_DB)?.get('records')?.get(row.namespace32), existing);
    assert.equal((model.values.get('smirk_follower_recovery_only_v1') as { state: string }).state, 'quarantined');
    assert.equal(model.databases.has(WOW_LEDGER_DB), false);
  } finally { model.restore(); }
});

test('live protocol owner observation reads the exact held pair without a write', async () => {
  const abort = new AbortController(), model = profileModel(abort), namespace = h(61), token = hexToBytes(h(62));
  const fences = new Map<string, unknown>([[namespace, { version: 1, token, state: 'held' }]]);
  const records = new Map<string, unknown>([[namespace, new Uint8Array(64).fill(9)]]);
  model.databases.set(PROTOCOL_DB, new Map([['fences', fences], ['records', records]]));
  const db = new ProtocolDatabase(hexToBytes(namespace), () => {}, () => {}), op = { id: 0n, submitted: false };
  try {
    await db.open(false, op);
    const snapshot = await db.snapshotOwnedForBackup(token);
    assert.equal(snapshot.fence.state, 'held'); assert.equal(snapshot.fence.token32, h(62));
    assert.deepEqual(snapshot.ciphertext, records.get(namespace)); assert.equal(op.submitted, false);
    await assert.rejects(db.snapshotOwnedForBackup(hexToBytes(h(63))));
    assert.deepEqual(records.get(namespace), new Uint8Array(64).fill(9));
  } finally { db.revoke(); await db.drain(); db.close(); model.restore(); }
});

test('pre-C1 and signed-C1 archives on two fresh targets remain follower-only with exact encrypted history', async () => {
  for (const mode of ['pre-c1', 'signed-c1'] as const) {
    const fixture = await archiveFixture(mode), targetFences: string[][] = [];
    for (let target = 0; target < 2; target++) {
      const abort = new AbortController(), model = profileModel(abort);
      try {
        const owner = new WalletKeystore(model.storage);
        await assert.rejects(owner.restorePortableFollowerRecovery(fixture.password, fixture.archive,
          scope(abort.signal)));
        const rows = model.databases.get(PROTOCOL_DB)?.get('records'), fences = model.databases.get(PROTOCOL_DB)?.get('fences');
        assert.ok(rows && fences);
        targetFences.push(fixture.bundle.protocol!.map(row => bytesToHex((fences.get(row.namespace32) as { token: Uint8Array }).token)));
        for (const row of fixture.bundle.protocol!) assert.deepEqual(rows.get(row.namespace32), hexToBytes(row.ciphertextHex));
        const wow = model.databases.get(WOW_LEDGER_DB)?.get('wallets')?.get(fixture.bundle.wow.ledger.namespace) as { ciphertext: Uint8Array };
        assert.deepEqual(wow.ciphertext, hexToBytes(fixture.bundle.wow.ledger.ciphertextHex));
        await assert.rejects(new WalletKeystore(model.storage).unlock(fixture.password));
        await assert.rejects(new WalletKeystore(model.storage).createWallet({ mnemonic: generateMnemonic(wordlist), password: crypto.randomUUID() }));
        await assert.rejects(owner.beginWowSpend({} as never));
      } finally { model.restore(); }
    }
    assert.notDeepEqual(targetFences[0], targetFences[1]);
  }
});

test('held ordinary derivation cannot write over imported custody on the same or another owner', async () => {
  for (const sameOwner of [true, false]) {
    const fixture = await archiveFixture(), abort = new AbortController(), model = profileModel(abort);
    const actualCrypto = globalThis.crypto, actualSubtle = actualCrypto.subtle;
    let enter!: () => void, release!: () => void, once = false;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const subtle = new Proxy(actualSubtle, { get(target, key) {
      if (key === 'deriveBits') return async (...args: Parameters<SubtleCrypto['deriveBits']>) => {
        if (!once) { once = true; enter(); await held; }
        return target.deriveBits(...args);
      };
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: new Proxy(actualCrypto, {
      get(target, key) { if (key === 'subtle') return subtle;
        const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; },
    }) });
    try {
      const owner = new WalletKeystore(model.storage), importer = sameOwner ? owner : new WalletKeystore(model.storage);
      const pending = owner.createWallet({ mnemonic: generateMnemonic(wordlist), password: crypto.randomUUID(), iterations: 1000 });
      await entered;
      await assert.rejects(importer.restorePortableFollowerRecovery(fixture.password, fixture.archive, scope(abort.signal)));
      release(); await assert.rejects(pending);
      assert.equal((model.values.get('smirk_keystore_v1') as { fingerprint: string }).fingerprint, fixture.bundle.fingerprint);
      assert.equal((model.values.get('smirk_follower_recovery_only_v1') as { state: string }).state, 'quarantined');
      assert.equal(model.held.size, 0);
    } finally {
      release(); Object.defineProperty(globalThis, 'crypto', { configurable: true, value: actualCrypto }); model.restore();
    }
  }
});

test('import close and new owner reopen use current rows without reimporting archived ciphertext', async () => {
  const fixture = await archiveFixture('signed-c1'), abort = new AbortController(), model = profileModel(new AbortController());
  const bridgeGlobal = globalThis as typeof globalThis & { __smirkPortableFollowerBridge?: Record<string, (...args: any[]) => any> };
  let opens = 0, executions = 0, retirements = 0;
  let activeBridgeScope: { assertCurrent(): void; validUntil: number } | undefined;
  let holdNative: Promise<void> | undefined, nativeEntered: (() => void) | undefined;
  const currentCheckpoint = new Uint8Array(96).fill(0x29), recovery = fixture.bundle.protocol![2]!;
  bridgeGlobal.__smirkPortableFollowerBridge = {
    async restore(_wallet: unknown, codec: { open(bytes: Uint8Array): unknown }, archive: Uint8Array,
      bridgeScope: { assertCurrent(): void; validUntil: number }) {
      assert.deepEqual(codec.open(archive), fixture.bundle);
      activeBridgeScope = bridgeScope;
      opens++;
      const records = model.databases.get(PROTOCOL_DB)?.get('records'); assert.ok(records);
      if (opens === 1) records.set(recovery.namespace32, currentCheckpoint);
      const actual = records.get(recovery.namespace32) as Uint8Array;
      return { host: Object.freeze({ type: 'protocol-bridge-host' }),
        metadata: Object.freeze({ ...JSON.parse(fixture.bundle.native.metadataJson), checkpointDigest32: digest(actual), revision: String(opens + 1) }),
        async close() { retirements++; } };
    },
    capture(_host: unknown, action: string) { return { reference: Object.freeze({}), preview: Object.freeze({ action }) }; },
    async execute() { executions++; activeBridgeScope?.assertCurrent(); nativeEntered?.();
      if (holdNative) await holdNative;
      activeBridgeScope?.assertCurrent(); return 'modeled historical action'; },
  };
  try {
    const importer = new WalletKeystore(model.storage);
    const first = await importer.restorePortableFollowerRecovery(fixture.password, fixture.archive, scope(abort.signal));
    await first.close();
    const marker = model.values.get('smirk_follower_recovery_only_v1') as { state: string; archiveDigest32: string };
    assert.equal(marker.state, 'historical-only');
    assert.deepEqual(model.databases.get(PROTOCOL_DB)?.get('records')?.get(recovery.namespace32), currentCheckpoint);
    model.values.set('smirk_follower_recovery_only_v1', { ...marker, state: 'quarantined' });
    await assert.rejects(new WalletKeystore(model.storage).reopenPortableFollowerRecovery(fixture.password, fixture.archive,
      scope(new AbortController().signal)));
    model.values.set('smirk_follower_recovery_only_v1', { ...marker, archiveDigest32: h(199) });
    await assert.rejects(new WalletKeystore(model.storage).reopenPortableFollowerRecovery(fixture.password, fixture.archive,
      scope(new AbortController().signal)));
    model.values.set('smirk_follower_recovery_only_v1', marker);
    const records = model.databases.get(PROTOCOL_DB)!.get('records')!;
    const successor = records.get(recovery.namespace32);
    records.delete(recovery.namespace32);
    await assert.rejects(new WalletKeystore(model.storage).reopenPortableFollowerRecovery(fixture.password, fixture.archive,
      scope(new AbortController().signal)));
    records.set(recovery.namespace32, successor);
    const header = model.values.get('smirk_keystore_v1');
    model.values.set('smirk_keystore_v1', { ...(header as object), createdAt: 0 });
    await assert.rejects(new WalletKeystore(model.storage).reopenPortableFollowerRecovery(fixture.password, fixture.archive,
      scope(new AbortController().signal)));
    model.values.set('smirk_keystore_v1', header);
    const backend = model.values.get(BACKEND_CONFIG_KEY);
    model.values.set(BACKEND_CONFIG_KEY, { ...(backend as object), url: 'https://other.invalid' });
    await assert.rejects(new WalletKeystore(model.storage).reopenPortableFollowerRecovery(fixture.password, fixture.archive,
      scope(new AbortController().signal)));
    model.values.set(BACKEND_CONFIG_KEY, backend);
    const wow = model.databases.get(WOW_LEDGER_DB)!.get('wallets')!, envelope = wow.get(fixture.bundle.wow.ledger.namespace) as { ciphertext: Uint8Array };
    wow.set(fixture.bundle.wow.ledger.namespace, { ...envelope, ciphertext: new Uint8Array(envelope.ciphertext.length) });
    await assert.rejects(new WalletKeystore(model.storage).reopenPortableFollowerRecovery(fixture.password, fixture.archive,
      scope(new AbortController().signal)));
    wow.set(fixture.bundle.wow.ledger.namespace, envelope);
    const owner = new WalletKeystore(model.storage), openSignal = new AbortController();
    const historical = await owner.reopenPortableFollowerRecovery(fixture.password, fixture.archive, scope(openSignal.signal));
    assert.equal(historical.metadata.checkpointDigest32, digest(currentCheckpoint));
    assert.ok(historical.addresses.ltc);
    assert.ok(!Object.hasOwn(historical, 'wallet') && !Object.hasOwn(historical, 'codec') && !Object.hasOwn(historical, 'host'));
    assert.throws(() => owner.getUnlocked());
    await assert.rejects(owner.verifyPassword(fixture.password));
    await assert.rejects(owner.beginWowSpend({} as never));
    const before = [...model.databases.get(PROTOCOL_DB)!.get('records')!].map(([name, row]) => [name, bytesToHex(row as Uint8Array)]);
    await assert.rejects(new WalletKeystore(model.storage).reopenPortableFollowerRecovery(fixture.password, fixture.archive,
      scope(new AbortController().signal)));
    const wrong = historical.prepare('prepare-sweep');
    await assert.rejects(historical.execute(wrong.reference, 'wrong-password'));
    await assert.rejects(historical.execute(wrong.reference, fixture.password));
    const prepared = historical.prepare('prepare-sweep');
    assert.equal(await historical.execute(prepared.reference, fixture.password), 'modeled historical action');
    assert.equal(executions, 1);
    assert.deepEqual([...model.databases.get(PROTOCOL_DB)!.get('records')!].map(([name, row]) => [name, bytesToHex(row as Uint8Array)]), before);
    const passwordGate = holdNextPasswordDerivation();
    try {
      const heldAction = historical.prepare('prepare-sweep');
      const pending = historical.execute(heldAction.reference, fixture.password); void pending.catch(() => {});
      await passwordGate.entered;
      let closeSettled = false;
      const closing = historical.close().finally(() => { closeSettled = true; });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(closeSettled, false);
      assert.ok(model.held.size > 0);
      passwordGate.release(); await assert.rejects(pending); await closing;
      assert.equal(closeSettled, true);
    } finally { passwordGate.restore(); }
    await historical.close();
    assert.throws(() => owner.getUnlocked());
    const canceled = new AbortController();
    const later = await new WalletKeystore(model.storage).reopenPortableFollowerRecovery(fixture.password, fixture.archive, scope(canceled.signal));
    assert.equal(activeBridgeScope?.validUntil, later.validUntil);
    let releaseNative!: () => void, enteredNative!: () => void;
    holdNative = new Promise<void>(resolve => { releaseNative = resolve; });
    const nativeStarted = new Promise<void>(resolve => { enteredNative = resolve; });
    nativeEntered = enteredNative;
    const nativeAction = later.prepare('prepare-sweep');
    const nativePending = later.execute(nativeAction.reference, fixture.password); void nativePending.catch(() => {});
    await nativeStarted;
    await model.storage.set('smirk_follower_recovery_only_v1', { ...marker, state: 'quarantined' });
    assert.throws(() => activeBridgeScope?.assertCurrent());
    canceled.abort();
    let nativeCloseSettled = false;
    const nativeClosing = later.close().finally(() => { nativeCloseSettled = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nativeCloseSettled, false);
    releaseNative(); await assert.rejects(nativePending); await nativeClosing;
    holdNative = undefined; nativeEntered = undefined;
    assert.throws(() => later.prepare('prepare-sweep'));
    model.values.set('smirk_follower_recovery_only_v1', marker);
    const originalTimeout = globalThis.setTimeout;
    Object.defineProperty(globalThis, 'setTimeout', { configurable: true,
      value: ((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) =>
        originalTimeout(callback, typeof delay === 'number' && delay > 3_500_000 ? 1 : delay, ...args)) as typeof setTimeout });
    try {
      const timed = await new WalletKeystore(model.storage).reopenPortableFollowerRecovery(fixture.password, fixture.archive,
        scope(new AbortController().signal));
      await new Promise(resolve => originalTimeout(resolve, 10));
      assert.throws(() => timed.prepare('prepare-sweep'));
      await timed.close();
    } finally { Object.defineProperty(globalThis, 'setTimeout', { configurable: true, value: originalTimeout }); }
    assert.ok(opens > 1); assert.equal(retirements, opens); assert.equal(model.held.size, 0);
  } finally { delete bridgeGlobal.__smirkPortableFollowerBridge; model.restore(); }
});
