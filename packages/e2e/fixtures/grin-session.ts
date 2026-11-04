/** Fundless browser fixture. Sensitive synthetic values stay inside this page. */
import { grin as wasmGrin } from '../../wasm/src';
import { generateMnemonicPhrase } from '../../core/src/hd';
import { WalletKeystore, type UnlockedWallet } from '../../core/src/keystore';
import { GrinSessionController } from '../../extension/src/popup/grin-session-controller';
import { createChromeGrinPendingStore } from '../../extension/src/popup/grin-flows';
import { SmirkApi } from '../../core/src/api';
import { createChainProviders } from '../../core/src/chain/registry';
import { InMemoryStorage, WebLocalStorage } from '../../core/src/state/platform';
import { GrinSessionStore } from '../../core/src/payments/grin-session-store';
import {
  GRIN_SESSION_DB, GRIN_SESSION_DB_VERSION, grinSessionDigest, grinSessionOriginalDigest, grinSessionReplyDigest, grinReservationProjection,
  GrinSessionRefusal, grinSessionSignedDigest, type GrinSessionRecord, type GrinReservationObservation,
  type GrinSessionCodec, type GrinSessionOriginal, type GrinSessionRef,
} from '../../core/src/payments/grin-session';

const randomHex = (length: number) => Array.from(crypto.getRandomValues(new Uint8Array(length)), byte => byte.toString(16).padStart(2, '0')).join('');
const owner = new WalletKeystore(new WebLocalStorage(localStorage));
let wallet: UnlockedWallet, codec: GrinSessionCodec, store: GrinSessionStore;
let password = '', slateId = '', flow: 'send' | 'invoice' = 'send';
let original: GrinSessionOriginal, ref: GrinSessionRef;
const channel = new BroadcastChannel('smirk-fundless-grin-session-fixture');
channel.addEventListener('message', event => {
  if (event.data?.request === true && password) channel.postMessage({ password, slateId, flow });
});
const cause = (error: unknown) => error instanceof GrinSessionRefusal ? error.cause : 'unexpected';
function response(salt = randomHex(16)) {
  return JSON.stringify({ id: slateId, sta: flow === 'send' ? 'S2' : 'I2', synthetic: salt });
}
async function boot(create: boolean, invoice = false) {
  if (create) {
    password = randomHex(32); slateId = crypto.randomUUID(); flow = invoice ? 'invoice' : 'send';
    wallet = await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password });
  } else {
    const shared = await new Promise<{ password: string; slateId: string; flow: 'send' | 'invoice' }>(resolve => {
      const listener = (event: MessageEvent) => {
        if (typeof event.data?.password === 'string') { channel.removeEventListener('message', listener); resolve(event.data); }
      };
      channel.addEventListener('message', listener); channel.postMessage({ request: true });
    });
    password = shared.password; slateId = shared.slateId; flow = shared.flow;
    wallet = await owner.unlock(password);
  }
  codec = await owner.captureGrinSessionCodec(wallet); store = new GrinSessionStore(codec);
  ref = { namespace: codec.namespace, slateId };
  if (create) {
    original = {
      slateJson: JSON.stringify({ id: slateId, sta: flow === 'send' ? 'S1' : 'I1' }),
      contextJson: JSON.stringify({ private: randomHex(32) }), armored: randomHex(64), inputsJson: flow === 'send' ? JSON.stringify([{ path: [0, 0, 1, 0], amount: 100, commitment_hex: '08' + randomHex(32) }]) : '[]', ownOutputJson: flow === 'send' ? JSON.stringify({ commitment_hex: '08' + randomHex(32), amount: 42 }) : 'null',
      counterparty: { channel: 'manual', backendUrl: location.origin, apiStyle: 'flat' },
    };
    ref = await store.create({ slateId, flow, original });
  }
  return true;
}
async function lifecycle() {
  const bound = await store.bindResponse(ref, 0, response());
  const retry = await store.bindResponse(ref, 0, bound.response!.slateJson);
  let unsignedRefused = false;
  const backend = { backendUrl: location.origin, apiStyle: 'flat' as const };
  try { await store.beginSubmission(ref, bound.revision, backend); } catch (error) { unsignedRefused = cause(error) === 'phase'; }
  const exact = {
    txJson: JSON.stringify({ synthetic: randomHex(32), ordered: [2, 1] }), txBytesHex: randomHex(97),
    responseDigest: bound.response!.digest,
    slateJson: JSON.stringify({ id: slateId, sta: flow === 'send' ? 'S3' : 'I3' }), kernelExcessHex: '08' + randomHex(32),
  };
  const signed = { ...exact, digest: grinSessionSignedDigest(exact) };
  const committed = await store.commitSigned(ref, bound.revision, signed);
  const beforeIntent = await store.read(ref);
  const intent = await store.beginSubmission(ref, committed.revision, backend);
  const duplicate = await store.beginSubmission(ref, committed.revision, backend);
  await store.recordSubmissionResult(ref, intent.record.submission!.attemptId, 'submission_unknown');
  const unknown = await store.read(ref);
  const unknownRetry = await store.beginSubmission(ref, committed.revision, backend);
  return {
    sameResponseRetry: retry.revision === bound.revision,
    originalRetained: JSON.stringify(unknown.original) === JSON.stringify(original), unsignedRefused,
    signedBeforeIntent: beforeIntent.phase === 'signed' && !beforeIntent.submission,
    exactBytesAndJson: beforeIntent.signed?.txBytesHex === exact.txBytesHex && beforeIntent.signed.txJson === exact.txJson
      && unknown.signed?.txBytesHex === exact.txBytesHex && unknown.signed.txJson === exact.txJson,
    firstIntent: intent.createdIntent, duplicateSuppressed: !duplicate.createdIntent && !unknownRetry.createdIntent,
    sameAttempt: duplicate.record.submission?.attemptId === intent.record.submission!.attemptId,
    unknownRetained: unknown.phase === 'submission_unknown' && unknownRetry.record.phase === 'submission_unknown',
    initiatorOnly: unknown.role === 'initiator',
  };
}
async function namespaces() {
  const otherOwner = new WalletKeystore(new InMemoryStorage());
  const otherWallet = await otherOwner.createWallet({ mnemonic: generateMnemonicPhrase(), password: randomHex(32) });
  const otherCodec = await otherOwner.captureGrinSessionCodec(otherWallet), otherStore = new GrinSessionStore(otherCodec);
  try {
    const otherOriginal = { ...original, contextJson: JSON.stringify({ private: randomHex(32) }) };
    const otherRef = await otherStore.create({ slateId, flow, original: otherOriginal });
    await store.bindResponse(ref, 0, response());
    const own = await store.read(ref), other = await otherStore.read(otherRef);
    let foreignRefRefused = false;
    try { await otherStore.read(ref); } catch { foreignRefRefused = true; }
    return { differentNamespaces: codec.namespace !== otherCodec.namespace, sameSlateId: own.slateId === other.slateId,
      isolated: own.phase === 'response_bound' && other.phase === 'awaiting_response'
        && other.original.contextJson === otherOriginal.contextJson && own.original.contextJson === original.contextJson,
      foreignRefRefused };
  } finally { await otherStore.close(); await otherOwner.lock(); }
}
async function raceResponse() {
  try { await store.bindResponse(ref, 0, response()); return { bound: true, refused: false }; }
  catch (error) { return { bound: false, refused: ['busy', 'response_changed'].includes(cause(error)) }; }
}
async function summary() {
  const record = await store.read(ref);
  return { bound: record.phase === 'response_bound', responsePresent: !!record.response, originalPresent: !!record.original.contextJson };
}
async function readbackFailure() {
  const transaction = IDBDatabase.prototype.transaction;
  let committed = false, aborted = false;
  IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>) {
    const tx = transaction.apply(this, args);
    if (this.name === GRIN_SESSION_DB) {
      if (tx.mode === 'readwrite') tx.addEventListener('complete', () => { committed = true; });
      else if (committed) { tx.addEventListener('abort', () => { aborted = true; }); tx.abort(); }
    }
    return tx;
  };
  let unknown = false;
  try { await store.bindResponse(ref, 0, response()); }
  catch (error) { unknown = cause(error) === 'outcome_unknown'; }
  finally { IDBDatabase.prototype.transaction = transaction; }
  const record = await store.read(ref);
  return { committed, aborted, unknown, retained: record.phase === 'response_bound' && !!record.response };
}
async function lockAfterCommit() {
  const descriptor = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete')!;
  let nativeCommitted = false, locked = false, lockWork: Promise<void> | undefined;
  Object.defineProperty(IDBTransaction.prototype, 'oncomplete', { ...descriptor,
    set(callback: ((event: Event) => void) | null) {
      const tx = this as IDBTransaction;
      descriptor.set!.call(tx, function (event: Event) {
        if (!locked && tx.db.name === GRIN_SESSION_DB && tx.mode === 'readwrite') {
          nativeCommitted = true; locked = true; lockWork = owner.lock();
        }
        callback?.call(tx, event);
      });
    },
  });
  let unknown = false;
  try { await store.bindResponse(ref, 0, response()); }
  catch (error) { unknown = cause(error) === 'outcome_unknown'; }
  finally { Object.defineProperty(IDBTransaction.prototype, 'oncomplete', descriptor); }
  await lockWork; await store.close();
  wallet = await owner.unlock(password); codec = await owner.captureGrinSessionCodec(wallet); store = new GrinSessionStore(codec);
  const record = await store.read(ref);
  return { nativeCommitted, locked, unknown, freshUnlockRetained: record.phase === 'response_bound' && !!record.response };
}

let delayedRelease: (() => void) | undefined, delayedResult: Promise<boolean>, delayedClose: Promise<void>, nativeAbortDone: Promise<void>;
let closeDone = false, mutationDone = false, nativeAbortSeen = false;
async function beginDelayedError() {
  const put = IDBObjectStore.prototype.put, abort = IDBTransaction.prototype.abort;
  let faultTx: IDBTransaction | undefined, hold = true, abortRequested = false, nativeRequestError = false;
  let signalReady!: () => void, signalAbort!: () => void;
  nativeAbortDone = new Promise<void>(resolve => { signalAbort = resolve; });
  const ready = new Promise<void>(resolve => { signalReady = resolve; });
  IDBTransaction.prototype.abort = function () {
    if (this === faultTx && hold) { abortRequested = true; return; }
    return abort.call(this);
  };
  IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
    if (this.transaction.db.name !== GRIN_SESSION_DB || faultTx) return put.call(this, value, key);
    faultTx = this.transaction;
    faultTx.addEventListener('abort', event => { nativeAbortSeen = event.isTrusted; signalAbort(); });
    // add() on the existing native key produces a real request ConstraintError.
    const request = this.add(value, key);
    request.addEventListener('error', event => {
      nativeRequestError = event.isTrusted && request.error?.name === 'ConstraintError';
      event.preventDefault();
      const keepAlive = () => {
        if (!hold) return;
        const ping = faultTx!.objectStore('records').get('public-fixture-keepalive');
        ping.onsuccess = keepAlive;
      };
      keepAlive(); signalReady();
    });
    return request;
  };
  delayedRelease = () => {
    hold = false; IDBObjectStore.prototype.put = put; IDBTransaction.prototype.abort = abort;
    abort.call(faultTx!);
  };
  delayedResult = store.bindResponse(ref, 0, response()).then(() => false, error => cause(error) === 'storage')
    .finally(() => { mutationDone = true; });
  await ready;
  delayedClose = store.close().then(() => { closeDone = true; });
  return { requestError: nativeRequestError, abortRequested, closePending: !closeDone, mutationPending: !mutationDone, nativeAbortPending: !nativeAbortSeen };
}
function delayedPending() { return { closePending: !closeDone, mutationPending: !mutationDone, nativeAbortPending: !nativeAbortSeen }; }
async function finishDelayedError() {
  delayedRelease!();
  const refused = await delayedResult; await delayedClose; await nativeAbortDone;
  return { refused, closed: closeDone, nativeAbortSeen };
}
let queuedLock: Promise<void>, lockAcquired = false;
function queueLock() {
  queuedLock = navigator.locks.request(`${GRIN_SESSION_DB}:${ref.namespace}:00000000-0000-0000-0000-000000000000`, { mode: 'exclusive' }, () => { lockAcquired = true; });
  return true;
}
async function lockState() {
  const snapshot = await navigator.locks.query(), name = `${GRIN_SESSION_DB}:${ref.namespace}:00000000-0000-0000-0000-000000000000`;
  return { acquired: lockAcquired, held: snapshot.held?.some(lock => lock.name === name) === true,
    pending: snapshot.pending?.some(lock => lock.name === name) === true };
}
async function finishLock() { await queuedLock; return lockAcquired; }


function requestValue<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(new Error('Synthetic native request refused')); });
}
function completed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(new Error('Synthetic native transaction refused')); });
}
function historyRecord(cancelled = false): GrinSessionRecord {
  const id = crypto.randomUUID();
  const original = { slateJson: JSON.stringify({ id, sta: 'S1' }), contextJson: JSON.stringify({ private: randomHex(32) }),
    armored: randomHex(64), inputsJson: JSON.stringify([{ path: [0, 0, 1, 0], amount: 100, commitment_hex: '08' + randomHex(32) }]),
    ownOutputJson: JSON.stringify({ commitment_hex: '08' + randomHex(32), amount: 42 }),
    counterparty: { channel: 'manual' as const, backendUrl: location.origin, apiStyle: 'flat' as const } };
  return { schema: 1, namespace: codec.namespace, slateId: id, genesis: randomHex(32), revision: 0, role: 'initiator', flow: 'send',
    phase: cancelled ? 'cancelled' : 'awaiting_response', original, originalDigest: grinSessionOriginalDigest(original) };
}
async function replaceWithV1(records: GrinSessionRecord[]) {
  await store.close();
  await requestValue(indexedDB.deleteDatabase(GRIN_SESSION_DB));
  const open = indexedDB.open(GRIN_SESSION_DB, 1);
  open.onupgradeneeded = () => open.result.createObjectStore('records');
  const db = await requestValue(open), tx = db.transaction('records', 'readwrite', { durability: 'strict' });
  const before = records.map(record => ({ key: [record.namespace, record.slateId], value: codec.seal(record) }));
  for (const row of before) tx.objectStore('records').put(row.value, row.key);
  await completed(tx); db.close(); store = new GrinSessionStore(codec);
  return before;
}
async function migrationHistory() {
  const active = historyRecord(), rows = [...Array.from({ length: 270 }, () => historyRecord(true)), active];
  const before = await replaceWithV1(rows);
  const holds = await store.listSelectionHolds(1);
  const db = await requestValue(indexedDB.open(GRIN_SESSION_DB, GRIN_SESSION_DB_VERSION));
  const tx = db.transaction('records', 'readonly');
  const after = await Promise.all(before.map(row => requestValue(tx.objectStore('records').get(row.key))));
  await completed(tx);
  const result = { upgraded: db.version === GRIN_SESSION_DB_VERSION && db.objectStoreNames.contains('reservation_authority'),
    historyUnchanged: after.every((value, index) => JSON.stringify(value) === JSON.stringify(before[index]!.value)),
    onlyActive: holds.length === 1 && holds[0]!.sessionRef.slateId === active.slateId,
    namedHistoryRetained: (await store.read({ namespace: codec.namespace, slateId: rows[0]!.slateId })).original.contextJson === rows[0]!.original.contextJson };
  db.close(); return result;
}
function scanObservation(record: GrinSessionRecord): GrinReservationObservation {
  const scanCommits = grinReservationProjection(record).ownOutputs;
  return { backendUrl: location.origin, apiStyle: 'flat', ownerGeneration: 1, backendGeneration: 1, providerGeneration: 1,
    observedAt: Date.now(), scanCommits, scanDigest: grinSessionDigest(JSON.stringify(scanCommits)) };
}
async function capacityRecovery() {
  const rows = Array.from({ length: 257 }, () => historyRecord()); await replaceWithV1(rows);
  let capacityRefused = false;
  try { await store.listSelectionHolds(); } catch (error) { capacityRefused = cause(error) === 'capacity'; }
  const original = rows[0]!, named = { namespace: codec.namespace, slateId: original.slateId };
  const retired = await store.retireObserved(named, original.revision, scanObservation(original));
  let firstBindRefused = false;
  try { await store.bindResponse(named, retired.revision, JSON.stringify({ id: named.slateId, sta: 'S2' })); }
  catch (error) { firstBindRefused = cause(error) === 'phase'; }
  const holds = await store.listSelectionHolds();
  return { capacityRefused, namedRetiredWithoutSelection: !!retired.reservationRetirement,
    selectionRecovered: holds.length === 256 && holds.every(hold => hold.sessionRef.slateId !== named.slateId), firstBindRefused,
    originalRetained: JSON.stringify((await store.read(named)).original) === JSON.stringify(original.original), phaseUnchanged: retired.phase === original.phase };
}
async function missingManifest() {
  await store.listSelectionHolds();
  const db = await requestValue(indexedDB.open(GRIN_SESSION_DB, GRIN_SESSION_DB_VERSION));
  const tx = db.transaction('reservation_authority', 'readwrite', { durability: 'strict' });
  tx.objectStore('reservation_authority').delete([codec.namespace, 'manifest']); await completed(tx); db.close();
  let refused = false;
  try { await store.listSelectionHolds(); } catch (error) { refused = cause(error) === 'storage'; }
  return { refused, namedReadRetained: (await store.read(ref)).slateId === ref.slateId };
}
async function competingReservation() {
  const id = crypto.randomUUID(), original = historyRecord().original;
  original.slateJson = JSON.stringify({ id, sta: 'S1' });
  original.inputsJson = JSON.stringify([{ path: [0, 0, 3, 0], amount: 100, commitment_hex: '08' + grinSessionDigest(slateId + ':reservation-race') }]);
  try { await store.create({ slateId: id, flow: 'send', original }); return { created: true, refused: false }; }
  catch (error) { return { created: false, refused: cause(error) === 'busy' }; }
}
async function reservationCount() { return (await store.listSelectionHolds()).length; }
async function corruptLateMigration() {
  const rows = Array.from({ length: 270 }, () => historyRecord(true)).sort((a, b) => a.slateId.localeCompare(b.slateId));
  await replaceWithV1(rows);
  const db = await requestValue(indexedDB.open(GRIN_SESSION_DB, 1)), tx = db.transaction('records', 'readwrite', { durability: 'strict' });
  const last = rows[rows.length - 1]!, envelope = codec.seal(last); envelope.ciphertext[envelope.ciphertext.length - 1]! ^= 1;
  tx.objectStore('records').put(envelope, [codec.namespace, last.slateId]); await completed(tx); db.close();
  let refused = false;
  try { await store.listSelectionHolds(); } catch (error) { refused = cause(error) === 'authentication'; }
  return { refused };
}

async function abortMembership() {
  const before = await store.listSelectionHolds(), record = historyRecord();
  const put = IDBObjectStore.prototype.put; let nativeAbort = false, injected = false;
  IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
    if (!injected && this.transaction.db.name === GRIN_SESSION_DB && this.name === 'reservation_authority'
      && Array.isArray(key) && key[1] === 'manifest') {
      injected = true; this.transaction.addEventListener('abort', event => { nativeAbort = event.isTrusted; });
      return this.add(value, key);
    }
    return put.call(this, value, key);
  };
  let refused = false;
  try { await store.create({ slateId: record.slateId, flow: record.flow, original: record.original }); }
  catch (error) { refused = cause(error) === 'storage'; }
  finally { IDBObjectStore.prototype.put = put; }
  const absent = await store.find({ namespace: codec.namespace, slateId: record.slateId });
  const after = await store.listSelectionHolds();
  return { injected, nativeAbort, refused, recordAbsent: absent === null,
    authorityUnchanged: JSON.stringify(before) === JSON.stringify(after) };
}

async function cancelledCacheInterruption() {
  const storage = new Map<string, unknown>(); let interruptSet = false;
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { storage: {
    local: { get: async (key: string) => storage.has(key) ? { [key]: structuredClone(storage.get(key)) } : {},
      set: async (values: Record<string, unknown>) => {
        if (interruptSet) { interruptSet = false; throw new Error('Synthetic interruption after durable cancellation'); }
        for (const [key, value] of Object.entries(values)) storage.set(key, structuredClone(value));
      },
      remove: async (key: string) => { storage.delete(key); } }, onChanged: { addListener() {}, removeListener() {} },
  } } });
  const client = new SmirkApi(location.origin), registry = createChainProviders(client);
  const controller = await GrinSessionController.open({ keystore: owner, wallet, client, registry });
  const cache = createChromeGrinPendingStore(), record = await store.read(ref), projection = grinReservationProjection(record);
  const own = JSON.parse(record.original.ownOutputJson) as { commitment_hex: string; amount: number };
  const pending = { nextChildIndex: 11, entries: { [ref.slateId]: { spentCommits: projection.spentCommits, broadcastAt: 1,
    change: { commit: own.commitment_hex, value: own.amount } } } };
  try {
    await cache.save(pending); interruptSet = true;
    let interrupted = false;
    try { await controller.cancelBeforeExposure(ref); } catch { interrupted = true; }
    const cancelled = await store.read(ref), before = await cache.load();
    // The observation endpoint is deliberately unavailable. Recovery of an
    // inactive cache must precede a fresh priced scan or any input authoring.
    try { await controller.withSelection(() => controller.fetchSpendable()); } catch { /* No loopback scan endpoint is installed. */ }
    const cleaned = await cache.load(), retried = await store.cancelBeforeExposure(ref, 0);
    await cache.save({ ...pending, entries: { [ref.slateId]: { ...pending.entries[ref.slateId]!, broadcast: true } } });
    try { await controller.withSelection(() => controller.fetchSpendable()); } catch { /* The same unavailable scan remains closed. */ }
    const broadcastKept = !!(await cache.load()).entries[ref.slateId];
    await cache.save({ ...pending, entries: { [ref.slateId]: { ...pending.entries[ref.slateId]!, spentCommits: ['08' + randomHex(32)] } } });
    let mismatchRefused = false;
    try { await controller.withSelection(() => controller.fetchSpendable()); }
    catch (error) { mismatchRefused = cause(error) === 'authentication'; }
    return { interrupted, durableCancelled: cancelled.phase === 'cancelled', cacheHeldAcrossInterruption: !!before.entries[ref.slateId],
      exactCacheCleaned: !cleaned.entries[ref.slateId], childIndexPreserved: cleaned.nextChildIndex === pending.nextChildIndex,
      idempotent: retried.revision === cancelled.revision, broadcastKept, mismatchRefused };
  } finally { await controller.close(); }
}

async function priorMembershipRefusal() {
  const originalRecord = await store.read(ref);
  const db = await requestValue(indexedDB.open(GRIN_SESSION_DB, GRIN_SESSION_DB_VERSION));
  const read = db.transaction('reservation_authority', 'readonly');
  const before = await requestValue(read.objectStore('reservation_authority').get([codec.namespace, 'manifest'])); await completed(read);
  const changed = structuredClone(originalRecord);
  changed.original.ownOutputJson = JSON.stringify({ commitment_hex: '08' + randomHex(32), amount: 42 });
  changed.originalDigest = grinSessionOriginalDigest(changed.original);
  const inject = db.transaction('records', 'readwrite', { durability: 'strict' });
  inject.objectStore('records').put(codec.seal(changed), [ref.namespace, ref.slateId]); await completed(inject);
  let bindRefused = false, retireRefused = false, ghostCreateRefused = false;
  try { await store.bindResponse(ref, changed.revision, response()); }
  catch (error) { bindRefused = cause(error) === 'authentication'; }
  try { await store.retireObserved(ref, changed.revision, scanObservation(changed)); }
  catch (error) { retireRefused = cause(error) === 'authentication'; }
  const retained = await store.read(ref), misplaced = historyRecord();
  const misplace = db.transaction('records', 'readwrite', { durability: 'strict' });
  misplace.objectStore('records').put(codec.seal(misplaced), [ref.namespace, ref.slateId]); await completed(misplace);
  let misplacedReadRefused = false;
  try { await store.read(ref); } catch (error) { misplacedReadRefused = cause(error) === 'authentication'; }
  const remove = db.transaction('records', 'readwrite', { durability: 'strict' });
  remove.objectStore('records').delete([ref.namespace, ref.slateId]); await completed(remove);
  try { await store.create({ slateId: ref.slateId, flow: originalRecord.flow, original: originalRecord.original }); }
  catch (error) { ghostCreateRefused = cause(error) === 'authentication'; }
  const afterRead = db.transaction('reservation_authority', 'readonly');
  const after = await requestValue(afterRead.objectStore('reservation_authority').get([codec.namespace, 'manifest'])); await completed(afterRead); db.close();
  return { bindRefused, retireRefused, ghostCreateRefused, misplacedReadRefused, noNewRecord: (await store.find(ref)) === null,
    priorRecordNotAdvanced: retained.phase === originalRecord.phase && !retained.response && !retained.reservationRetirement,
    manifestUnchanged: JSON.stringify(before) === JSON.stringify(after) };
}

async function capacityNamedCancellation() {
  const rows = Array.from({ length: 257 }, () => historyRecord());
  rows[rows.length - 1]!.phase = 'legacy_preserved';
  await replaceWithV1(rows);
  let capacityRefused = false, staleRefused = false, legacyRefused = false;
  try { await store.listSelectionHolds(); } catch (error) { capacityRefused = cause(error) === 'capacity'; }
  const prior = rows[0]!, named = { namespace: codec.namespace, slateId: prior.slateId };
  try { await store.cancelBeforeExposure(named, prior.revision + 1); } catch (error) { staleRefused = cause(error) === 'revision'; }
  const legacy = rows[rows.length - 1]!;
  try { await store.cancelBeforeExposure({ namespace: codec.namespace, slateId: legacy.slateId }, legacy.revision); }
  catch (error) { legacyRefused = cause(error) === 'phase'; }
  const unchanged = await store.read(named), cancelled = await store.cancelBeforeExposure(named, prior.revision);
  const db = await requestValue(indexedDB.open(GRIN_SESSION_DB, GRIN_SESSION_DB_VERSION));
  const tx = db.transaction('reservation_authority', 'readonly');
  const checkpoint = codec.openAuthority(await requestValue(tx.objectStore('reservation_authority').get([codec.namespace, 'manifest']))); await completed(tx); db.close();
  const holds = await store.listSelectionHolds(), retried = await store.cancelBeforeExposure(named, prior.revision);
  return { capacityRefused, staleRefused, legacyRefused,
    refusedRecordUnchanged: unchanged.revision === prior.revision && unchanged.phase === prior.phase,
    cancelledWithoutSelection: cancelled.phase === 'cancelled',
    checkpointStillBuilding: checkpoint.state === 'building' && checkpoint.cursor === null && checkpoint.entries.length === 0,
    selectionRecovered: holds.length === 256 && holds.every(hold => hold.sessionRef.slateId !== named.slateId),
    originalRetained: JSON.stringify(cancelled.original) === JSON.stringify(prior.original) && cancelled.genesis === prior.genesis,
    exactRetry: retried.revision === cancelled.revision };
}

function cachedHistoryRecord(index: number, kind: 'signed' | 'unknown' | 'reply' = 'unknown'): GrinSessionRecord {
  const record = historyRecord();
  record.slateId = (index + 1).toString(16).padStart(8, '0') + '-0000-4000-8000-000000000001';
  record.original.slateJson = JSON.stringify({ id: record.slateId, sta: kind === 'reply' ? 'I1' : 'S1' });
  record.original.ownOutputJson = 'null';
  if (kind === 'reply') {
    record.flow = 'invoice'; record.role = 'responder'; record.phase = 'reply_committed'; record.original.contextJson = 'null';
    record.prepared = { inputSlateJson: record.original.slateJson, inputsJson: record.original.inputsJson, outputPath: [0, 0, 2, 0],
      kernelNonceHex: randomHex(32), kernelOffsetHex: randomHex(32), bpRewindNonceHex: randomHex(32), bpPrivateNonceHex: randomHex(32),
      address: 'synthetic-public-address', peerAddress: null, amount: 100, approvedFee: 0 };
    const reply = { slateJson: JSON.stringify({ id: record.slateId, sta: 'I2' }), armored: randomHex(64), contextJson: JSON.stringify({ private: randomHex(32) }),
      ownOutputJson: 'null', kernelExcessHex: '08' + randomHex(32) };
    record.reply = { ...reply, digest: grinSessionReplyDigest(reply) };
  } else {
    record.phase = kind === 'signed' ? 'signed' : 'submission_unknown';
    const response = JSON.stringify({ id: record.slateId, sta: 'S2' });
    record.response = { slateJson: response, digest: grinSessionDigest(response) };
    const signed = { txJson: JSON.stringify({ synthetic_id: record.slateId, public_test: true, ordered: [2, 1] }), txBytesHex: randomHex(97),
      responseDigest: record.response.digest, slateJson: JSON.stringify({ id: record.slateId, sta: 'S3' }), kernelExcessHex: '08' + randomHex(32) };
    record.signed = { ...signed, digest: grinSessionSignedDigest(signed) };
    if (kind === 'unknown') record.submission = { backendUrl: location.origin, apiStyle: 'flat', attemptId: randomHex(32) };
  }
  record.originalDigest = grinSessionOriginalDigest(record.original);
  return record;
}
async function readManifest() {
  const db = await requestValue(indexedDB.open(GRIN_SESSION_DB, GRIN_SESSION_DB_VERSION)), tx = db.transaction('reservation_authority', 'readonly');
  const envelope = await requestValue(tx.objectStore('reservation_authority').get([codec.namespace, 'manifest'])); await completed(tx); db.close();
  return codec.openAuthority(envelope);
}
async function writeManifest(manifest: ReturnType<GrinSessionCodec['openAuthority']>) {
  const db = await requestValue(indexedDB.open(GRIN_SESSION_DB, GRIN_SESSION_DB_VERSION)), tx = db.transaction('reservation_authority', 'readwrite', { durability: 'strict' });
  tx.objectStore('reservation_authority').put(codec.sealAuthority(manifest), [codec.namespace, 'manifest']); await completed(tx); db.close();
}
function syntheticChrome() {
  const storage = new Map<string, unknown>();
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { storage: {
    local: { get: async (key: string) => storage.has(key) ? { [key]: structuredClone(storage.get(key)) } : {},
      set: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) storage.set(key, structuredClone(value)); },
      remove: async (key: string) => { storage.delete(key); } }, onChanged: { addListener() {}, removeListener() {} },
  } } });
}
async function buildingCachedRecovery() {
  const rows = Array.from({ length: 257 }, (_, index) => cachedHistoryRecord(index, index === 0 ? 'signed' : index === 256 ? 'reply' : 'unknown'));
  await replaceWithV1(rows); let selectionBlocked = false;
  try { await store.listSelectionHolds(); } catch (error) { selectionBlocked = cause(error) === 'capacity'; }
  const before = await readManifest(), first = rows[0]!, unknown = rows[1]!, reply = rows[256]!;
  const firstRef = { namespace: codec.namespace, slateId: first.slateId }, unknownRef = { namespace: codec.namespace, slateId: unknown.slateId };
  const backend = { backendUrl: location.origin, apiStyle: 'flat' as const };
  let staleRevisionRefused = false, wrongRouteRefused = false;
  try { await store.beginSubmission(firstRef, first.revision + 1, backend); } catch (error) { staleRevisionRefused = cause(error) === 'revision'; }
  try { await store.beginExactRetry(unknownRef, unknown.revision, { ...backend, backendUrl: location.origin + '/other' }); }
  catch (error) { wrongRouteRefused = cause(error) === 'response_changed'; }
  const fresh = historyRecord();
  const blocked = [
    () => store.bindResponse(firstRef, first.revision, first.response!.slateJson),
    () => store.commitSigned(firstRef, first.revision, first.signed!),
    () => store.prepareResponder({ slateId: reply.slateId, flow: reply.flow, original: reply.original }, reply.prepared!),
    () => store.commitReply({ namespace: codec.namespace, slateId: reply.slateId }, reply.revision, reply.reply!),
    () => store.create({ slateId: fresh.slateId, flow: 'send', original: fresh.original }),
  ];
  let refused = 0;
  for (const produce of blocked) { try { await produce(); } catch (error) { if (cause(error) === 'capacity') refused++; } }
  syntheticChrome();
  const client = new SmirkApi(location.origin), controller = await GrinSessionController.open({ keystore: owner, wallet, client, registry: createChainProviders(client) });
  const producers = ['createSendTransaction', 'createInvoice', 'signInvoice', 'signIncomingSendSlate', 'finalizeSendSlate', 'finalizeInvoice'] as const;
  const originals = producers.map(name => wasmGrin[name]); let producerCalls = 0;
  for (const name of producers) (wasmGrin as unknown as Record<string, unknown>)[name] = () => { producerCalls++; throw new Error('Cached recovery invoked a protocol producer'); };
  try {
    const exposed = await controller.resume({ namespace: codec.namespace, slateId: reply.slateId });
    await controller.retryExact(firstRef); await controller.retryExact(unknownRef);
    const final = await store.read(firstRef), other = await store.read(unknownRef), after = await readManifest();
    const proof = async (record: GrinSessionRecord) => {
      const value = await (await fetch('/broadcast-proof/' + record.slateId)).json() as { digest: string; count: number };
      return value.count === 1 && value.digest === grinSessionDigest(JSON.stringify({ tx: JSON.parse(record.signed!.txJson) }));
    };
    const exactPostBodies = await proof(first) && await proof(unknown);
    client.setBaseUrl(location.origin + '/changed'); client.setBaseUrl(location.origin);
    let staleCustodyRefused = false;
    try { await controller.retryExact(firstRef); } catch (error) { staleCustodyRefused = cause(error) === 'wallet_changed'; }
    return { selectionBlocked, producerTransitionsRefused: refused === blocked.length,
      cachedExposure: exposed.armored === reply.reply!.armored && (await store.read({ namespace: codec.namespace, slateId: reply.slateId })).exposed === true,
      exactPostBodies, exactSignedBytes: final.signed?.txBytesHex === first.signed!.txBytesHex && final.signed.txJson === first.signed!.txJson
        && other.signed?.txBytesHex === unknown.signed!.txBytesHex && other.signed.txJson === unknown.signed!.txJson,
      checkpointPreserved: after.state === 'building' && after.cursor === before.cursor && JSON.stringify(after.entries) === JSON.stringify(before.entries),
      staleRevisionRefused, wrongRouteRefused, staleCustodyRefused, noProducerCalls: producerCalls === 0 };
  } finally {
    for (const [index, name] of producers.entries()) (wasmGrin as unknown as Record<string, unknown>)[name] = originals[index];
    await controller.close();
  }
}
async function buildingCheckpointRefusals() {
  const rows = Array.from({ length: 257 }, (_, index) => { const record = historyRecord(); record.slateId = (index + 1).toString(16).padStart(8, '0') + '-0000-4000-8000-000000000001';
    record.original.slateJson = JSON.stringify({ id: record.slateId, sta: 'S1' }); record.originalDigest = grinSessionOriginalDigest(record.original); return record; });
  await replaceWithV1(rows); try { await store.listSelectionHolds(); } catch { /* The complete active set exceeds capacity. */ }
  const prior = await readManifest(), record = rows[0]!, ref = { namespace: codec.namespace, slateId: record.slateId };
  const corrupt = structuredClone(prior); corrupt.entries[0]!.descriptorDigest = randomHex(32); await writeManifest(corrupt);
  let observationRefused = false, exposureRefused = false, missingVisitedRefused = false;
  try { await store.retireObserved(ref, record.revision, scanObservation(record)); } catch (error) { observationRefused = cause(error) === 'authentication'; }
  try { await store.markExposed(ref, record.revision); } catch (error) { exposureRefused = cause(error) === 'authentication'; }
  const missing = structuredClone(prior); missing.entries.shift(); await writeManifest(missing);
  try { await store.markExposed(ref, record.revision); } catch (error) { missingVisitedRefused = cause(error) === 'authentication'; }
  const after = await store.read(ref), manifest = await readManifest();
  return { observationRefused, exposureRefused, missingVisitedRefused,
    recordUnchanged: JSON.stringify(after) === JSON.stringify(record), checkpointNotHealed: JSON.stringify(manifest) === JSON.stringify(missing) };
}
async function buildingRecoveryFaults() {
  const rows = Array.from({ length: 257 }, (_, index) => cachedHistoryRecord(index, 'signed'));
  await replaceWithV1(rows); try { await store.listSelectionHolds(); } catch { /* Fresh selection stays closed. */ }
  const target = rows[0]!, ref = { namespace: codec.namespace, slateId: target.slateId }, backend = { backendUrl: location.origin, apiStyle: 'flat' as const };
  const put = IDBObjectStore.prototype.put; let injected = false, aborted = false;
  IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
    if (!injected && this.transaction.db.name === GRIN_SESSION_DB && this.name === 'reservation_authority') {
      injected = true; this.transaction.addEventListener('abort', event => { aborted = event.isTrusted; }); return this.add(value, key);
    }
    return put.call(this, value, key);
  };
  try { await store.beginSubmission(ref, target.revision, backend); } catch { /* Native abort retains the old signed record. */ }
  finally { IDBObjectStore.prototype.put = put; }
  const afterAbort = await store.read(ref), descriptor = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete')!;
  let locked = false, lockWork: Promise<void> | undefined, unknown = false, acknowledged = false;
  Object.defineProperty(IDBTransaction.prototype, 'oncomplete', { ...descriptor, set(callback: ((event: Event) => void) | null) {
    const tx = this as IDBTransaction;
    descriptor.set!.call(tx, function (event: Event) {
      if (!locked && tx.db.name === GRIN_SESSION_DB && tx.mode === 'readwrite') { locked = true; lockWork = owner.lock(); }
      callback?.call(tx, event);
    });
  } });
  try { acknowledged = (await store.beginSubmission(ref, target.revision, backend)).createdIntent; }
  catch (error) { unknown = cause(error) === 'outcome_unknown'; }
  finally { Object.defineProperty(IDBTransaction.prototype, 'oncomplete', descriptor); }
  await lockWork; await store.close();
  wallet = await owner.unlock(password); codec = await owner.captureGrinSessionCodec(wallet); store = new GrinSessionStore(codec);
  const recovered = await store.read(ref); let blocked = false;
  try { await store.listSelectionHolds(); } catch (error) { blocked = cause(error) === 'capacity'; }
  return { aborted, noIntentAfterAbort: afterAbort.phase === 'signed' && !afterAbort.submission,
    postcommitRevocationUnknown: unknown, intentRetained: recovered.phase === 'submission_intent' && !!recovered.submission,
    exactSignedBytes: recovered.signed?.txBytesHex === target.signed!.txBytesHex && recovered.signed.txJson === target.signed!.txJson,
    selectionStillBlocked: blocked, noPostAcknowledgement: !acknowledged };
}
Object.assign(globalThis, { grinSessionFixture: { buildingCachedRecovery, buildingCheckpointRefusals, buildingRecoveryFaults, capacityNamedCancellation, priorMembershipRefusal, cancelledCacheInterruption, abortMembership, migrationHistory, capacityRecovery, missingManifest, competingReservation, reservationCount, corruptLateMigration, boot, lifecycle, namespaces, raceResponse, summary,
  readbackFailure, lockAfterCommit, beginDelayedError, delayedPending, finishDelayedError, queueLock, lockState, finishLock } });
