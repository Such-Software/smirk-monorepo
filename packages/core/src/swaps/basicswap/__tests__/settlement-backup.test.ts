import assert from 'node:assert/strict';
import test from 'node:test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { Transaction } from '@scure/btc-signer';
import { WalletKeystore } from '../../../keystore';
import { profileWriteLocks } from '../../../__tests__/profile-write-locks';
import { NativeRecoveryCatalog } from '../protocol-recovery-catalog';
import { SettlementStore } from '../settlement-store';
import { ProtocolDatabase, PROTOCOL_DB, ProtocolStoreError } from '../protocol-indexeddb';
import { NATIVE_RECOVERY_DB } from '../protocol-recovery';
import { SETTLEMENT_DB } from '../settlement-record';
import { LTC_LEDGER_DB, WALLET_SPEND_PROFILE_LOCK, assessBtcUnreservedPrimary, ltcLedgerLatchKey, utxoLedgerDatabase, utxoLedgerLatchKey } from '../../../payments/utxo-spend-ledger';
import { ChromeLocalStorage, type PlatformStorage, InMemoryStorage } from '../../../state/platform';
import { canonicalJson } from '../../../state/session-state';
import { validateLtcSpendPlan } from '../../../payments/utxo-spend-ledger';
import { NativeRecoveryRefusal, nativeRecoveryLocatorId, nativeRecoveryEnvelopeDigest } from '../protocol-recovery';
import { settlementCaseId, settlementEnvelopeDigest } from '../settlement-record';
import { NATIVE_SETTLEMENT_BACKUP_ALGORITHM, assertBackupComponentsUnchanged, decodeBackupBody, decodeNativeBackup, encodeBackupBody,
  encodeNativeBackup, serializeBackupEnvelope, validateNativeSettlementBackupBundle } from '../settlement-backup';
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from '../settlement-backup-format';

const h = (n: number) => n.toString(16).padStart(64, '0');
const enc = new TextEncoder();
const digest = (value: Uint8Array) => bytesToHex(sha256(value));
const jd = (value: unknown) => digest(enc.encode(JSON.stringify(value)));
const cd = (value: unknown) => digest(enc.encode(canonicalJson(value)));
const refused = (error: unknown) => { assert.ok(error instanceof Error); assert.ok(!error.message.includes('PRIVATE_CANARY')); return true; };

/** Synthetic public bindings and opaque child bytes, not a native capsule or a completed backup proof. */
async function fixture(storage: PlatformStorage = new InMemoryStorage()) {
  const ks = new WalletKeystore(storage);
  const wallet = await ks.createWallet({ mnemonic: generateMnemonic(wordlist), password: crypto.randomUUID(), iterations: 1000 });
  const lc = await ks.captureLtcLedgerCodec(wallet), cc = await ks.captureNativeRecoveryCatalogCodec(wallet);
  const sc = await ks.captureSettlementCodec(wallet), codec = await ks.captureNativeSettlementBackupCodec(wallet);
  const scope = digest(concatBytes(enc.encode('Smirk/native-wallet-scope/v1\0'), hexToBytes(wallet.fingerprint), new Uint8Array([1])));
  const session = h(11), graph = h(12), namespace = digest(concatBytes(enc.encode('Smirk/protocol-vault/async-namespace/v3\0'), hexToBytes(session)));
  const plan = validateLtcSpendPlan({ schema: 1, version: 2, lockTime: 0,
    inputs: [{ txid: h(17), vout: 0, valueAtoms: '1100', ownerScript: '0014' + h(18).slice(0, 40), sequence: 0xfffffffd }],
    outputs: [{ script: '0020' + h(19), valueAtoms: '1000' }], amountAtoms: '1000', feeAtoms: '100', feeRate: 1 });
  const tx = new Transaction({ version: 2, lockTime: 0, allowUnknownOutputs: true });
  tx.addInput({ txid: h(17), index: 0, sequence: 0xfffffffd }); tx.addOutput({ script: hexToBytes(plan.outputs[0]!.script), amount: 1000n });
  const unsignedTxid = bytesToHex(sha256(sha256(tx.unsignedTx)).reverse());
  const authority = { session: h(20), generation: 0, providerGeneration: 0, clientGeneration: 0, url: 'http://127.0.0.1:12345',
    dialect: 'namespaced' as const, fence: h(21), reservationRevision: 1, validUntil: 2000000000000 };
  const association = { ownerScope: h(13), makerApproval: h(14), session, graph, template: h(16), namespace, checkpoint: h(22), checkpointRevision: '1' };
  const protocol = { association, adoptions: [] }, op = h(23), planDigest = jd(plan), history = jd({ authority, protocol });
  const ownerDescriptorJson = JSON.stringify({ schema: 1, kdfVersion: 1, codec: 'owned-offer-v2', network: 'mainnet', role: 'leader', direction: 'ltc-for-wow',
    walletScope32: scope, approvalID32: h(24), approvalCommitment32: h(14), backendIdentity32: h(15), storeNamespace32: h(13) });
  const descriptor = JSON.stringify({ schema: 1, ownerDescriptorJson,
    session: { walletScope32: scope, scope32: h(25), offerId28: '01'.repeat(28), leaderMessaging33: '02' + h(26), followerMessaging33: '03' + h(27),
      leaderRoute32: h(28), followerRoute32: h(29), deadline: '2000000000' }, publicContextJson: '{}', session32: session, protocolNamespace32: namespace,
    graphDigest32: graph, templateCommitment32: h(16), peerViewCommitment32: h(30), createdCheckpointDigest32: h(22), createdCheckpointRevision: '1',
    sourceV3Digest32: h(31), sourceV3Revision: '1', msg3Digest32: h(32), reservation: { operationId: op, planDigest, authorityHistory: history } });
  const locatorId = nativeRecoveryLocatorId(descriptor);
  const ack = { schema: 1, locatorId, descriptorDigest32: digest(enc.encode(descriptor)), session32: session, protocolNamespace32: namespace,
    graphDigest32: graph, msg3Digest32: h(32), sourceV3Digest32: h(31), operation32: h(33), intent32: h(34), preparedDigest32: h(35),
    checkpointRevision: '2', checkpointDigest32: h(36) };
  const ch = { schema: 1 as const, namespace: cc.namespace, genesis: h(37), revision: 1 };
  const locator = cc.seal({ ...ch, kind: 'locator', id: locatorId, revision: 2, phase: 'Ready', descriptor, descriptorDigest32: ack.descriptorDigest32, prepared: ack });
  const ca = cc.seal({ ...ch, kind: 'anchor', id: 'anchor', fingerprint: wallet.fingerprint });
  const ci = cc.seal({ ...ch, kind: 'index', id: 'index', entries: [{ id: locatorId, descriptorDigest32: ack.descriptorDigest32,
    revision: 2, envelopeDigest32: nativeRecoveryEnvelopeDigest(locator) }] });
  const policy = JSON.stringify({ schema: 1, wowDestination: 'W'.repeat(97), wowMaxFee: '1000', wowFeePerWeight: '100', wowFeeMask: '10', wowRestoreOrigin: '10',
    fundingValidUntil: '2000000000', wowMinConfirmations: 10, ltcLockMinConfirmations: 6, ltcReleaseMarginSeconds: 3600, refundSpendMinConfirmations: 6 });
  const sd = JSON.stringify({ schema: 1, session32: session, graphDigest32: graph, sourceV5Digest32: ack.checkpointDigest32, readyLocatorId: locatorId,
    readyPreparedDigest32: ack.preparedDigest32, settlementNamespace32: h(38), readyAcknowledgementDigest32: jd(ack), reservationOperation32: op,
    planDigest32: planDigest, authorityHistory32: history, backendIdentity32: h(15), unsignedLockTxid: unsignedTxid, policyJson: policy,
    policyDigest32: digest(enc.encode(policy)), recoveryDescriptorJson: descriptor, recoveryDescriptorDigest32: digest(enc.encode(descriptor)) });
  const caseId = settlementCaseId(sc.namespace, sd), inner = crypto.getRandomValues(new Uint8Array(80));
  const sh = { schema: 1 as const, namespace: sc.namespace, genesis: h(39), revision: 1 };
  const record = sc.seal({ ...sh, kind: 'case', id: caseId, revision: 2, descriptor: sd, phase: 'Ready', capsule: { ciphertextHex: bytesToHex(inner), digest32: digest(inner) } });
  const sa = sc.seal({ ...sh, kind: 'anchor', id: 'anchor', fingerprint: wallet.fingerprint });
  const si = sc.seal({ ...sh, kind: 'index', id: 'index', entries: [{ id: caseId, envelopeDigest32: settlementEnvelopeDigest(record), byteLength: record.ciphertext.length }] });
  const state = { schema: 1 as const, namespace: lc.namespace, genesis: h(40), revision: 1, fence: h(41), operations: [{ authority, protocol,
    id: op, state: 'ReservedUnsigned' as const, plan, planDigest, attempted: false, wire: null, txid: null, wireDigest: null }] };
  const { ciphertext, ...lh } = lc.seal(state);
  const latch = { schema: 1, fingerprint: wallet.fingerprint, namespace: lc.namespace, genesis: state.genesis, state: 'Enrolled' };
  const book = { version: 1, usedReceiveHigh: -1, receiveHigh: 0, changeNext: 0, changeUsedHigh: -1 }, child = crypto.getRandomValues(new Uint8Array(80));
  const bundle = validateNativeSettlementBackupBundle({ schema: 1, kind: 'ready-maker-backup', fingerprint: wallet.fingerprint,
    selected: { caseId, descriptorJson: sd, descriptorDigest32: digest(enc.encode(sd)), locatorId, protocolNamespace32: namespace },
    source: { sourceCommit40: '01'.repeat(20), nativeInputsDigest32: h(42), productWasmDigest32: h(43), productGlueDigest32: h(44), walletWasmDigest32: h(45), algorithmId: NATIVE_SETTLEMENT_BACKUP_ALGORITHM },
    nativeMetadata: { schema: 1, tag: 'leader-settlement', session32: session, graphDigest32: graph, preparationDigest32: h(46), capsuleDigest32: h(47),
      checkpointDigest32: digest(inner), checkpointRevision: '1', unsignedLockTxid: unsignedTxid, fundingReady: false, fundingObserved: false, watchAcknowledged: false,
      messageExpiresAt: { msg4: '2000000000', msg5: '2000000000' }, fundingValidUntil: '2000000000', wowWatchAddress: 'W'.repeat(97), wowRestoreOrigin: '10',
      effects: ['msg4', 'msg5', 'refund', 'refund-spend'].map((kind, n) => ({ kind, digest32: h(50 + n), attempts: 0, state: 'prepared' })) },
    components: { ltc: { namespace32: lc.namespace, ledger: { ...lh, ciphertextHex: bytesToHex(ciphertext) },
      latch: { present: true, value: latch, digest32: cd(latch) }, addressBook: { present: true, value: book, digest32: cd(book) } },
      catalog: { namespace32: cc.namespace, anchor: serializeBackupEnvelope(ca), index: serializeBackupEnvelope(ci), locators: [serializeBackupEnvelope(locator)] },
      settlement: { namespace32: sc.namespace, anchor: serializeBackupEnvelope(sa), index: serializeBackupEnvelope(si), cases: [serializeBackupEnvelope(record)] },
      child: { namespace32: namespace, fence: { present: true, value: { version: 1, token32: h(60), state: 'released' } }, record: { present: true, ciphertextHex: bytesToHex(child), digest32: digest(child) } } } });
  return { ks, wallet, storage, codec, bundle, lc, state, cc, sc, ca, ci, locator, sa, si, record, child, namespace, locatorId, caseId, close() { codec.close(); ks.lock(); } };
}

test('fixed archive primitive authenticates encrypted encodings without claiming native recovery or funding', async () => {
  const f = await fixture();
  try {
    const a = f.codec.seal(f.bundle), b = f.codec.seal(f.bundle);
    assert.notDeepEqual(a, b); assert.deepEqual(f.codec.open(a), f.bundle); assert.ok(a.length <= MAX_NATIVE_SETTLEMENT_BACKUP_BYTES);
    assert.equal(decodeNativeBackup(a).header.encryptedKeystoreJson, canonicalJson(await f.storage.get('smirk_keystore_v1')));
    assert.equal(f.codec.open(a).nativeMetadata.watchAcknowledged, false);
    assert.ok(!Object.hasOwn(f.codec, 'fundingBinding')); assert.ok(!Object.hasOwn(f.codec, 'captureCompleteArchive'));
  } finally { f.close(); }
});

test('closed schema requires actual effect fields and refuses accessors before invoking them', async () => {
  const f = await fixture();
  try {
    for (const value of [{ ...f.bundle, source: { ...f.bundle.source, extra: true } },
      { ...f.bundle, nativeMetadata: { ...f.bundle.nativeMetadata, effects: [] } },
      { ...f.bundle, selected: { ...f.bundle.selected, locatorId: h(99) } }]) assert.throws(() => f.codec.seal(value as never), refused);
    let touched = false; const value = { ...f.bundle, get fingerprint() { touched = true; throw new Error('PRIVATE_CANARY'); } };
    assert.throws(() => f.codec.seal(value), refused); assert.equal(touched, false);
  } finally { f.close(); }
});

test('wrong wallet, altered ciphertext/header and omitted authenticated hold refuse', async () => {
  const f = await fixture(), other = await fixture();
  try {
    const wire = f.codec.seal(f.bundle), changed = new Uint8Array(wire); changed[changed.length - 1]! ^= 1;
    assert.throws(() => f.codec.open(changed), refused); assert.throws(() => other.codec.open(wire), refused);
    const { header, ciphertext } = decodeNativeBackup(wire);
    assert.throws(() => f.codec.open(encodeNativeBackup({ ...header, encryptedKeystoreDigest32: h(98) }, ciphertext)), refused);
    const altered = JSON.parse(JSON.stringify(f.bundle)); altered.components.ltc.ledger.genesis = h(97);
    assert.throws(() => f.codec.seal(altered), refused);
    const sealed = f.lc.seal({ ...f.state, operations: [] }), { ciphertext: c, ...rest } = sealed;
    const missing = { ...f.bundle, components: { ...f.bundle.components, ltc: { ...f.bundle.components.ltc, ledger: { ...rest, ciphertextHex: bytesToHex(c) } } } };
    assert.throws(() => f.codec.seal(missing), refused);
  } finally { f.close(); other.close(); }
});

test('duplicate keys, noncanonical/trailing data and full encoded aggregate overflow refuse', async () => {
  const f = await fixture();
  try {
    const body = encodeBackupBody(f.bundle), text = new TextDecoder().decode(body); assert.deepEqual(decodeBackupBody(body), f.bundle);
    for (const bytes of [enc.encode('{"schema":1,' + text.slice(1)), enc.encode(text + ' '), enc.encode(text + '{}')]) assert.throws(() => decodeBackupBody(bytes), refused);
    assert.throws(() => f.codec.open(concatBytes(f.codec.seal(f.bundle), new Uint8Array([0]))), refused);
    assert.throws(() => decodeNativeBackup(new Uint8Array(MAX_NATIVE_SETTLEMENT_BACKUP_BYTES + 1)), refused);
    assert.throws(() => f.codec.seal({ ...f.bundle, source: { ...f.bundle.source, nativeInputsDigest32: '0'.repeat(MAX_NATIVE_SETTLEMENT_BACKUP_BYTES + 1) } }), refused);
  } finally { f.close(); }
});


const turn = () => new Promise<void>(resolve => setImmediate(resolve));
/** Event model only. It executes actual readers/codecs, not browser IDB durability. */
function readerModel(f: Awaited<ReturnType<typeof fixture>>) {
  type Row = { key: unknown; value: unknown };
  const databases = new Map<string, Record<string, Row[]>>([
    [NATIVE_RECOVERY_DB, { authority: [{ key: [f.cc.namespace, 'anchor'], value: f.ca }, { key: [f.cc.namespace, 'index'], value: f.ci }],
      locators: [{ key: [f.cc.namespace, f.locatorId], value: f.locator }] }],
    [SETTLEMENT_DB, { authority: [{ key: `${f.sc.namespace}:anchor`, value: f.sa }, { key: `${f.sc.namespace}:index`, value: f.si }],
      cases: [{ key: `${f.sc.namespace}:${f.caseId}`, value: f.record }] }],
    [LTC_LEDGER_DB, { wallets: [{ key: f.lc.namespace, value: f.lc.seal(f.state) }] }],
    [PROTOCOL_DB, { fences: [{ key: f.namespace, value: { version: 1, token: hexToBytes(h(60)), state: 'released' } }],
      records: [{ key: f.namespace, value: f.child }] }],
  ]);
  const releaseFailures = new Set<string>();
  const held = new Set<string>(), modes: string[] = [], waiting: (() => void)[] = [];
  let hold = false, writes = 0, closes = 0;
  const resets: (() => void)[] = [];
  const install = (name: string, value: unknown) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    resets.push(() => { if (old) Object.defineProperty(globalThis, name, old); else Reflect.deleteProperty(globalThis, name); });
  };
  const equal = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
  const contains = (key: unknown, range: { lower?: unknown } | undefined) => !range ||
    (Array.isArray(range.lower) ? Array.isArray(key) && key[0] === range.lower[0] : typeof key === 'string' && typeof range.lower === 'string' && key.startsWith(range.lower));
  install('IDBKeyRange', { bound(lower: unknown, upper: unknown) { return { lower, upper }; } });
  install('navigator', { locks: { async request(name: string, _options: unknown, body: (grant: object | null) => Promise<unknown>) {
    if (held.has(name)) return body(null);
    held.add(name); try { return await body({}); } finally { held.delete(name); if (releaseFailures.has(name)) throw new Error('PRIVATE_CANARY'); }
  } } });
  install('indexedDB', { open(name: string) {
    const request: any = {};
    setImmediate(() => {
      const stores = databases.get(name);
      if (!stores) { request.error = new DOMException('missing', 'NotFoundError'); request.onerror?.(); return; }
      request.result = { version: 1, objectStoreNames: { length: Object.keys(stores).length, contains: (key: string) => key in stores },
        close() { closes++; }, onversionchange: null, onclose: null,
        transaction(_names: unknown, mode: string) {
          modes.push(mode); assert.equal(mode, 'readonly');
          let pending = 0, scheduled = false, aborted = false;
          const tx: any = { durability: 'strict', error: null, onabort: null, oncomplete: null, onerror: null,
            addEventListener() {}, abort() { aborted = true; setImmediate(() => tx.onabort?.()); },
            objectStore(store: string) {
              const data = stores[store]!;
              const complete = () => {
                if (pending || scheduled || aborted) return;
                scheduled = true;
                const finish = () => { if (!aborted) tx.oncomplete?.(); };
                if (hold) waiting.push(finish); else setImmediate(finish);
              };
              const read = (result: unknown) => {
                const r: any = {}; pending++;
                setImmediate(() => { if (aborted) return; r.result = result; r.onsuccess?.(); pending--; complete(); }); return r;
              };
              return { keyPath: null, autoIncrement: false, indexNames: { length: 0 },
                get(key: unknown) { return read(data.find(row => equal(row.key, key))?.value); },
                getKey(key: unknown) { return read(data.find(row => equal(row.key, key))?.key); },
                getAllKeys(range: unknown) { return read(data.filter(row => contains(row.key, range as never)).map(row => row.key)); },
                openCursor(range: unknown) {
                  const rows = data.filter(row => contains(row.key, range as never)).sort((a, b) => canonicalJson(a.key).localeCompare(canonicalJson(b.key)));
                  const r: any = {}; let n = 0; pending++;
                  const next = () => setImmediate(() => {
                    if (aborted) return;
                    const row = rows[n++];
                    r.result = row ? { ...row, continue: next } : null; r.onsuccess?.();
                    if (!row) { pending--; complete(); }
                  }); next(); return r;
                },
                put() { writes++; throw new Error('unexpected write'); }, add() { writes++; throw new Error('unexpected write'); },
              };
            },
          };
          return tx;
        },
      };
      request.onsuccess?.();
    });
    return request;
  } });
  return { databases, held, modes, releaseFailures, writes: () => writes, closes: () => closes, hold() { hold = true; },
    waiting: () => waiting.length, release() { hold = false; for (const done of waiting.splice(0)) done(); },
    restore() { for (const reset of resets.reverse()) reset(); } };
}

test('actual authenticated snapshot readers wait for readonly terminal and retain every ciphertext row', async () => {
  const f = await fixture(), model = readerModel(f), catalog = new NativeRecoveryCatalog(f.wallet, f.cc), store = new SettlementStore(f.wallet, f.sc);
  try {
    const a = await catalog.snapshotCiphertextsForBackup(), b = await store.snapshotCiphertextsForBackup();
    assert.equal(a.locators[0]!.id, f.locatorId); assert.deepEqual(a.locators[0]!.ciphertext, f.locator.ciphertext);
    assert.deepEqual(b.cases[0]!.ciphertext, f.record.ciphertext);
    model.hold(); const db = new ProtocolDatabase(hexToBytes(f.namespace), () => {}, () => {}), abort = new AbortController();
    let exposed = false; const reading = db.snapshotReleasedForBackup({ id: 1n, submitted: false }, abort.signal).then(value => { exposed = true; return value; });
    while (!model.waiting()) await turn();
    assert.equal(exposed, false); assert.ok(model.held.has(`${PROTOCOL_DB}:${f.namespace}`));
    model.release(); const child = await reading;
    assert.deepEqual(child.record.ciphertext, f.child); assert.equal(child.fence.value.state, 'released');
    assert.equal(model.writes(), 0); assert.ok(model.modes.every(mode => mode === 'readonly')); assert.equal(model.held.size, 0);
  } finally { model.release(); await catalog.close(); await store.close(); model.restore(); f.close(); }
});

test('stable orphan keys and present-undefined or held child records refuse without writes', async () => {
  const f = await fixture(), model = readerModel(f), catalog = new NativeRecoveryCatalog(f.wallet, f.cc), store = new SettlementStore(f.wallet, f.sc);
  try {
    model.databases.get(NATIVE_RECOVERY_DB)!.locators!.push({ key: [f.cc.namespace, 1], value: f.locator });
    await assert.rejects(catalog.snapshotCiphertextsForBackup(), refused);
    model.databases.get(SETTLEMENT_DB)!.authority!.push({ key: `${f.sc.namespace}:orphan`, value: f.sa });
    await assert.rejects(store.snapshotCiphertextsForBackup(), refused);
    const records = model.databases.get(PROTOCOL_DB)!.records!, fences = model.databases.get(PROTOCOL_DB)!.fences!;
    const read = () => new ProtocolDatabase(hexToBytes(f.namespace), () => {}, () => {}).snapshotReleasedForBackup({ id: 1n, submitted: false }, new AbortController().signal);
    records[0]!.value = undefined;
    await assert.rejects(read(), error => error instanceof ProtocolStoreError && error.cause === 'backup_undefined');
    records.splice(0);
    await assert.rejects(read(), error => error instanceof ProtocolStoreError && error.cause === 'backup_missing');
    records.push({ key: f.namespace, value: f.child }); (fences[0]!.value as { state: string }).state = 'held';
    await assert.rejects(read(), error => error instanceof ProtocolStoreError && error.cause === 'backup_held');
    assert.equal(model.writes(), 0); assert.equal(model.held.size, 0);
  } finally { await catalog.close(); await store.close(); model.restore(); f.close(); }
});


function persistentStorageModel() {
  // Chrome API event surface is unit-only. This is not a persistent profile or installation proof.
  const values = new Map<string, unknown>(), listeners = new Set<(changes: object, area: string) => void>();
  const storage = new ChromeLocalStorage({ storage: { local: {
    async get(key: string) { return values.has(key) ? { [key]: values.get(key) } : {}; },
    async set(rows: Record<string, unknown>) { for (const [key, value] of Object.entries(rows)) { values.set(key, value); for (const listener of listeners) listener({ [key]: {} }, 'local'); } },
    async remove(key: string) { values.delete(key); },
  }, onChanged: { addListener(listener: any) { listeners.add(listener); }, removeListener(listener: any) { listeners.delete(listener); } } } } as never);
  return storage;
}

test('fixed actual-wallet inventory session holds profile exclusion through terminal read and close without fence writes', async t => {
  profileWriteLocks(t);
  const storage = persistentStorageModel();
  const f = await fixture(storage), model = readerModel(f);
  let session: Awaited<ReturnType<ReturnType<typeof WalletKeystore.ltcSpendGateFor>['openBackupSnapshot']>> | undefined;
  try {
    await storage.set(ltcLedgerLatchKey(f.wallet.fingerprint), f.bundle.components.ltc.latch.value);
    await storage.set(`smirk:utxo-addressbook:v1:${f.wallet.fingerprint}:ltc`, f.bundle.components.ltc.addressBook.value);
    session = await WalletKeystore.ltcSpendGateFor(f.wallet).openBackupSnapshot(f.wallet);
    assert.ok(model.held.has(WALLET_SPEND_PROFILE_LOCK));
    const first = await session.read(), second = await session.read();
    assert.deepEqual(first.ledger, second.ledger); assert.equal(first.ledger.fence, f.state.fence);
    model.hold(); const pending = assert.rejects(session.read(), refused);
    while (!model.waiting()) await turn();
    let retired = false; const close = session.close().then(() => { retired = true; });
    await turn(); assert.equal(retired, false); assert.ok(model.held.has(WALLET_SPEND_PROFILE_LOCK));
    model.release(); await pending; await close;
    assert.equal(retired, true); assert.equal(model.writes(), 0); assert.equal(model.held.size, 0);
    assert.ok(model.modes.every(mode => mode === 'readonly'));
  } finally { model.release(); await session?.close(); model.restore(); f.close(); }
});


test('the production double-collection predicate rejects stable-looking encrypted revisions and changed child bytes', async () => {
  const f = await fixture();
  try {
    const first = f.bundle.components;
    assertBackupComponentsUnchanged(first, first, f.wallet.fingerprint);
    const sealed = f.lc.seal({ ...f.state, revision: 2, fence: h(90) }), { ciphertext, ...header } = sealed;
    const second = { ...first, ltc: { ...first.ltc, ledger: { ...header, ciphertextHex: bytesToHex(ciphertext) } } };
    assert.throws(() => assertBackupComponentsUnchanged(first, second, f.wallet.fingerprint), refused);
    const child = crypto.getRandomValues(new Uint8Array(80));
    assert.throws(() => assertBackupComponentsUnchanged(first, { ...first, child: { ...first.child,
      record: { present: true, ciphertextHex: bytesToHex(child), digest32: digest(child) } } }, f.wallet.fingerprint), refused);
  } finally { f.close(); }
});


test('readonly inventory cleanup reports lock retirement failure without exposing a successful close', async t => {
  profileWriteLocks(t);
  const storage = persistentStorageModel(), f = await fixture(storage), model = readerModel(f);
  let session: Awaited<ReturnType<ReturnType<typeof WalletKeystore.ltcSpendGateFor>['openBackupSnapshot']>> | undefined;
  try {
    await storage.set(ltcLedgerLatchKey(f.wallet.fingerprint), f.bundle.components.ltc.latch.value);
    await storage.set(`smirk:utxo-addressbook:v1:${f.wallet.fingerprint}:ltc`, f.bundle.components.ltc.addressBook.value);
    session = await WalletKeystore.ltcSpendGateFor(f.wallet).openBackupSnapshot(f.wallet);
    await session.read(); model.releaseFailures.add(WALLET_SPEND_PROFILE_LOCK);
    const closing = session.close(); assert.equal(session.close(), closing);
    await assert.rejects(closing, refused); assert.equal(model.held.size, 0); assert.equal(model.writes(), 0);
    assert.throws(() => session!.assertCurrent());
  } finally { model.release(); await session?.close().catch(() => {}); model.restore(); f.close(); }
});


test('backup catalog authority distinguishes absent and present-undefined within the same terminal transaction', async () => {
  const f = await fixture(), model = readerModel(f), catalog = new NativeRecoveryCatalog(f.wallet, f.cc);
  const stores = model.databases.get(NATIVE_RECOVERY_DB)!, original = stores.authority!;
  try {
    for (const id of ['anchor', 'index']) {
      const backup: string[] = [], ordinary: string[] = [];
      for (const mode of ['missing', 'undefined']) {
        stores.authority = mode === 'missing' ? original.filter(row => (row.key as string[])[1] !== id)
          : original.map(row => (row.key as string[])[1] === id ? { ...row, value: undefined } : row);
        await assert.rejects(catalog.snapshotCiphertextsForBackup(), error => { assert.ok(error instanceof NativeRecoveryRefusal); backup.push(error.cause); return true; });
        await assert.rejects(catalog.list(), error => { assert.ok(error instanceof NativeRecoveryRefusal); ordinary.push(error.cause); return true; });
      }
      assert.notEqual(backup[0], backup[1], 'backup preserves actual key presence');
      assert.equal(ordinary[0], ordinary[1], 'ordinary catalog semantics remain unchanged');
    }
    assert.equal(model.writes(), 0); assert.equal(model.held.size, 0);
  } finally { await catalog.close(); model.restore(); f.close(); }
});


test('backup codec admission requires the actual capture and exact wallet without reading counterfeit properties', async () => {
  const first = await fixture(), other = await fixture();
  try {
    WalletKeystore.assertNativeSettlementBackupCodec(first.codec, first.wallet);
    assert.throws(() => WalletKeystore.assertNativeSettlementBackupCodec(first.codec, other.wallet), refused);
    assert.throws(() => WalletKeystore.assertNativeSettlementBackupCodec({ ...first.codec }, first.wallet), refused);
    let touched = false;
    const counterfeit = Object.create(null);
    for (const name of ['fingerprint', 'signal', 'assertCurrent', 'open', 'seal', 'close']) {
      Object.defineProperty(counterfeit, name, { get() { touched = true; throw new Error('PRIVATE_CANARY'); } });
    }
    assert.throws(() => WalletKeystore.assertNativeSettlementBackupCodec(counterfeit, first.wallet), refused);
    assert.equal(touched, false);
    first.codec.close();
    assert.throws(() => WalletKeystore.assertNativeSettlementBackupCodec(first.codec, first.wallet), refused);
  } finally { first.close(); other.close(); }
});

test('backup codec admission cannot survive lock and same-fingerprint replacement unlock', async () => {
  const owner = new WalletKeystore(new InMemoryStorage()), password = crypto.randomUUID();
  const wallet = await owner.createWallet({ mnemonic: generateMnemonic(wordlist), password, iterations: 1000 });
  const codec = await owner.captureNativeSettlementBackupCodec(wallet);
  try {
    WalletKeystore.assertNativeSettlementBackupCodec(codec, wallet);
    owner.lock();
    assert.throws(() => WalletKeystore.assertNativeSettlementBackupCodec(codec, wallet), refused);
    const replacement = await owner.unlock(password);
    assert.equal(replacement.fingerprint, wallet.fingerprint);
    assert.notEqual(replacement, wallet);
    assert.throws(() => WalletKeystore.assertNativeSettlementBackupCodec(codec, replacement), refused);
    const current = await owner.captureNativeSettlementBackupCodec(replacement);
    try { WalletKeystore.assertNativeSettlementBackupCodec(current, replacement); }
    finally { current.close(); }
  } finally { codec.close(); owner.lock(); }
});

test('backup codec retirement failure remains a refusal at the private identity boundary', async () => {
  class RetireFailureStorage extends InMemoryStorage {
    failRetirement = false;
    override subscribe(listener: (key: string) => void): () => void {
      const detach = super.subscribe(listener);
      return () => { detach(); if (this.failRetirement) throw new Error('PRIVATE_CANARY'); };
    }
  }
  const storage = new RetireFailureStorage(), owner = new WalletKeystore(storage);
  const wallet = await owner.createWallet({ mnemonic: generateMnemonic(wordlist), password: crypto.randomUUID(), iterations: 1000 });
  const codec = await owner.captureNativeSettlementBackupCodec(wallet);
  try {
    WalletKeystore.assertNativeSettlementBackupCodec(codec, wallet);
    storage.failRetirement = true;
    assert.throws(() => codec.close(), refused);
    assert.throws(() => WalletKeystore.assertNativeSettlementBackupCodec(codec, wallet), refused);
  } finally { storage.failRetirement = false; owner.lock(); }
});


test('complete native backup authenticates ordinary history pages alongside the unchanged protocol reservation',async()=>{
 const f=await fixture();
 try{
  const {archiveLtcLedgerRows,validateLtcLedgerSnapshot,allLtcLedgerRows}=await import('../../../payments/utxo-spend-ledger');
  const {encodeSpendLedgerBackup,decodeSpendLedgerBackup}=await import('../../../payments/spend-ledger-backup');
  const {protocol:_protocol,...ordinary}=f.state.operations[0]!;
  const released={...ordinary,id:h(700),state:'ReleasedBeforeIntent' as const,attempted:false,wire:null,txid:null,wireDigest:null};
  const state=archiveLtcLedgerRows(validateLtcLedgerSnapshot({...f.state,operations:[...f.state.operations,released]},f.lc.namespace));
  const ledger=encodeSpendLedgerBackup(f.lc.seal(state));
  const value={version:1 as const,usedReceiveHigh:998,receiveHigh:999,changeUsedHigh:4094,changeNext:4096};
  const addressBook={present:true as const,value,digest32:cd(value)};
  const bundle={...f.bundle,components:{...f.bundle.components,ltc:{...f.bundle.components.ltc,ledger,addressBook}}};
  const encoded=f.codec.seal(bundle),restored=f.codec.open(encoded);
  assert.deepEqual(restored.components.ltc.ledger,ledger);
  assert.deepEqual(restored.components.ltc.addressBook,addressBook);
  assert.equal(allLtcLedgerRows(f.lc.open(decodeSpendLedgerBackup(restored.components.ltc.ledger))).length,f.state.operations.length+1);
  const omitted={...bundle,components:{...bundle.components,ltc:{...bundle.components.ltc,ledger:{...ledger,history:[]}}}};
  assert.throws(()=>f.codec.seal(omitted));
 }finally{f.close();}
});

test('authenticated BTC availability excludes prior and held inputs without writing the ledger', async t => {
  profileWriteLocks(t);
  const storage = persistentStorageModel(), f = await fixture(storage), model = readerModel(f);
  const gate = WalletKeystore.utxoSpendGateFor(f.wallet, 'btc');
  let snapshot: Awaited<ReturnType<typeof gate.openBackupSnapshot>> | undefined;
  try {
    const codec = await f.ks.captureUtxoLedgerCodec(f.wallet, 'btc');
    const original = f.state.operations[0]!;
    const plan = validateLtcSpendPlan({ ...original.plan, asset: 'btc' });
    const state = { ...f.state, asset: 'btc' as const, namespace: codec.namespace,
      operations: [{ ...original, plan, planDigest: jd(plan) }] };
    const sealed = codec.seal(state);
    model.databases.set(utxoLedgerDatabase('btc'), { wallets: [{ key: codec.namespace, value: sealed }] });
    await storage.set(utxoLedgerLatchKey(f.wallet.fingerprint, 'btc'), {
      ...f.bundle.components.ltc.latch.value, namespace: codec.namespace,
    });
    await storage.set(`smirk:utxo-addressbook:v1:${f.wallet.fingerprint}:btc`, f.bundle.components.ltc.addressBook.value);

    snapshot = await gate.openBackupSnapshot(f.wallet);
    const inventory = await snapshot.read();
    const address = f.wallet.addresses.btc;
    const held = { txid: plan.inputs[0]!.txid, vout: 0, value: 1100, height: 990 };
    const retained = { txid: h(200), vout: 1, value: 120_000, height: 991 };
    const available = { txid: h(201), vout: 0, value: 130_000, height: 992 };
    const unconfirmed = { txid: h(202), vout: 0, value: 200_000, height: 0 };
    const retainedInputs = [held, retained].map(({ txid, vout }) => ({ txid, vout }));
    const listing = { asset: 'btc', address, utxos: [held, retained, available, unconfirmed] };
    const observation = { listing, heightBefore: 1000, heightAfter: 1000, retainedInputs };
    assert.deepEqual(assessBtcUnreservedPrimary(inventory, f.wallet, observation), {
      confirmedPrimaryAtoms: 251_100, availableConfirmedPrimaryAtoms: 130_000, availableCount: 1,
      retainedCount: 2, retainedListedCount: 2, retainedHeldCount: 1, heldListedCount: 1, financialAuthority: false,
    });
    for (const patch of [
      { heightAfter: 1001 },
      { listing: { ...listing, asset: 'ltc' } },
      { listing: { ...listing, address: 'different' } },
      { listing: { ...listing, utxos: [...listing.utxos, available] } },
      { listing: { ...listing, utxos: [{ ...available, height: 1001 }] } },
      { listing: { ...listing, utxos: [{ ...available, address: 'different' }] } },
      { retainedInputs: [retained, retained] },
      { retainedInputs: [] },
    ]) assert.throws(() => assessBtcUnreservedPrimary(inventory, f.wallet, { ...observation, ...patch }), refused);
    assert.throws(() => assessBtcUnreservedPrimary({ ...inventory }, f.wallet, observation), refused);
    assert.throws(() => assessBtcUnreservedPrimary(inventory, { ...f.wallet }, observation), refused);
    await snapshot.close();
    assert.throws(() => assessBtcUnreservedPrimary(inventory, f.wallet, observation), refused);
    assert.equal(model.writes(), 0);
    assert.ok(model.modes.length && model.modes.every(mode => mode === 'readonly'));
    assert.equal(model.held.size, 0);
  } finally { await snapshot?.close(); model.restore(); f.close(); }
});
