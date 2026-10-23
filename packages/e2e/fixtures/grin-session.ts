/** Fundless browser fixture. Sensitive synthetic values stay inside this page. */
import { generateMnemonicPhrase } from '../../core/src/hd';
import { WalletKeystore, type UnlockedWallet } from '../../core/src/keystore';
import { InMemoryStorage, WebLocalStorage } from '../../core/src/state/platform';
import { GrinSessionStore } from '../../core/src/payments/grin-session-store';
import {
  GRIN_SESSION_DB, GrinSessionRefusal, grinSessionSignedDigest,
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
      contextJson: JSON.stringify({ private: randomHex(32) }), armored: randomHex(64), inputsJson: '[]', ownOutputJson: '{}',
    };
    ref = await store.create({ slateId, flow, original });
  }
  return true;
}
async function lifecycle() {
  const bound = await store.bindResponse(ref, 0, response());
  const retry = await store.bindResponse(ref, 0, bound.response!.slateJson);
  let unsignedRefused = false;
  const backend = { backendUrl: location.origin + '/synthetic-no-post', apiStyle: 'namespaced' as const };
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
  queuedLock = navigator.locks.request(`${GRIN_SESSION_DB}:${ref.namespace}:${ref.slateId}`, { mode: 'exclusive' }, () => { lockAcquired = true; });
  return true;
}
async function lockState() {
  const snapshot = await navigator.locks.query(), name = `${GRIN_SESSION_DB}:${ref.namespace}:${ref.slateId}`;
  return { acquired: lockAcquired, held: snapshot.held?.some(lock => lock.name === name) === true,
    pending: snapshot.pending?.some(lock => lock.name === name) === true };
}
async function finishLock() { await queuedLock; return lockAcquired; }

Object.assign(globalThis, { grinSessionFixture: { boot, lifecycle, namespaces, raceResponse, summary,
  readbackFailure, lockAfterCommit, beginDelayedError, delayedPending, finishDelayedError, queueLock, lockState, finishLock } });
