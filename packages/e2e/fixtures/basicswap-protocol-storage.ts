import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { ProtocolStorageSupervisor, type ProtocolGrant } from '../../core/src/swaps/basicswap/protocol-storage-supervisor';
import { PROTOCOL_DB, ProtocolStoreError } from '../../core/src/swaps/basicswap/protocol-indexeddb';

const namespace = (value: number): Uint8Array => new Uint8Array(32).fill(value);
const ciphertext = (value: number): Uint8Array => new Uint8Array(64).fill(value);
const check = (ok: unknown, why: string): void => { if (!ok) throw new Error(why); };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function refused(promise: Promise<unknown>, kind?: string): Promise<ProtocolStoreError> {
  try { await promise; } catch (error) {
    check(error instanceof ProtocolStoreError, 'Non-protocol failure escaped.');
    if (kind) check((error as ProtocolStoreError).kind === kind, 'Wrong outcome classification.');
    return error as ProtocolStoreError;
  }
  throw new Error('Operation unexpectedly succeeded.');
}
function owner(value: number) {
  const controller = new AbortController();
  let now = 100;
  let admissionCheck = (): void => {};
  const supervisor = new ProtocolStorageSupervisor(namespace(value), {
    signal: controller.signal, validUntil: 10_000, now: () => now,
    assertCurrent() { if (controller.signal.aborted) throw new Error('Synthetic revoked session'); admissionCheck(); },
  });
  return { supervisor, controller, time(value: number) { now = value; },
    onAdmission(check: () => void) { admissionCheck = check; } };
}
async function rawDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(PROTOCOL_DB, 1);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(new Error('Fixture open refused.'));
  });
}
async function raw(value: number, action: (tx: IDBTransaction, key: string) => void): Promise<void> {
  const db = await rawDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['fences', 'records'], 'readwrite', { durability: 'strict' });
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(new Error('Fixture mutation aborted.'));
      action(tx, bytesToHex(namespace(value)));
    });
  } finally { db.close(); }
}
export async function stored(value: number): Promise<{ state: unknown; fence: string | null; digest: string | null }> {
  const db = await rawDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(['fences', 'records']);
      const key = bytesToHex(namespace(value));
      const fence = tx.objectStore('fences').get(key); const record = tx.objectStore('records').get(key);
      tx.oncomplete = () => resolve({ state: fence.result?.state ?? null,
        fence: fence.result?.token instanceof Uint8Array ? bytesToHex(fence.result.token) : null,
        digest: record.result instanceof Uint8Array ? bytesToHex(sha256(record.result)) : null });
      tx.onabort = () => reject(new Error('Fixture read aborted.'));
    });
  } finally { db.close(); }
}
export async function lockAvailable(value: number): Promise<boolean> {
  return await navigator.locks.request(`${PROTOCOL_DB}:${bytesToHex(namespace(value))}`,
    { mode: 'exclusive', ifAvailable: true }, (lock) => lock !== null);
}

/** Delay handler delivery after a real browser terminal event, not a simulated commit. */
function holdTerminal(property: 'oncomplete' | 'onabort') {
  const prototype = IDBTransaction.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, property)!;
  const occurred = deferred<void>(); const release = deferred<void>();
  let captured = false;
  Object.defineProperty(prototype, property, { ...descriptor, set(this: IDBTransaction, callback: (event: Event) => void) {
    if (!captured && this.mode === 'readwrite') {
      captured = true;
      Object.defineProperty(prototype, property, descriptor);
      descriptor.set!.call(this, (event: Event) => { occurred.resolve(); void release.promise.then(() => callback.call(this, event)); });
    } else descriptor.set!.call(this, callback);
  } });
  return { occurred: occurred.promise, release: () => release.resolve(), restore() {
    Object.defineProperty(prototype, property, descriptor); release.resolve();
  } };
}
async function blockTransactions() {
  const db = await rawDatabase();
  let keep = true;
  const tx = db.transaction(['fences', 'records'], 'readwrite', { durability: 'strict' });
  const finished = deferred<void>();
  tx.oncomplete = () => finished.resolve(); tx.onabort = () => finished.resolve();
  const ping = (): void => {
    const request = tx.objectStore('records').get('fixture-blocker');
    request.onsuccess = () => { if (keep) ping(); };
  };
  ping();
  return { async release() { keep = false; await finished.promise; db.close(); } };
}

let held: ReturnType<typeof owner> | undefined;
let heldGrant: ProtocolGrant | undefined;
export async function hold(value: number): Promise<boolean> {
  held = owner(value);
  try { heldGrant = await held.supervisor.acquireCreate(1n); return true; }
  catch { await held.supervisor.quiesceAndRelease(); return false; }
}
export async function releaseHeld(write = false): Promise<void> {
  if (write) await held!.supervisor.compareReplace(heldGrant!, 2n, null, ciphertext(19));
  await held!.supervisor.quiesceAndRelease();
}
let blockerHeld: Awaited<ReturnType<typeof blockTransactions>> | undefined;
export async function startBlocker(): Promise<void> { blockerHeld = await blockTransactions(); }
export async function stopBlocker(): Promise<void> { await blockerHeld!.release(); }
export async function abandonQueuedWrite(): Promise<void> {
  const submitted = deferred<void>(); const original = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function(...args: Parameters<IDBDatabase['transaction']>) {
    const transaction = original.apply(this, args); submitted.resolve(); return transaction;
  };
  try {
    // Deliberately no awaited caller; the supervisor still owns the operation.
    void held!.supervisor.compareReplace(heldGrant!, 2n, null, ciphertext(23)).catch(() => {});
    await submitted.promise;
  } finally { IDBDatabase.prototype.transaction = original; }
}
export async function observe(value: number): Promise<string> {
  const o = owner(value);
  try { return bytesToHex(sha256(await o.supervisor.openObservation(1n))); }
  finally { await o.supervisor.quiesceAndRelease(); }
}
export async function createRefuses(value: number): Promise<void> {
  const o = owner(value);
  await refused(o.supervisor.acquireCreate(1n));
  await o.supervisor.quiesceAndRelease().catch((error) => check(error instanceof ProtocolStoreError, 'Unexpected cleanup failure.'));
}

export async function localChecks(): Promise<string[]> {
  const passed: string[] = [];
  check(isSecureContext && navigator.locks && indexedDB, 'Required browser APIs unavailable.');
  const a = owner(1); const grant = await a.supervisor.acquireCreate(1n);
  check(await a.supervisor.loadUnderGrant(grant, 2n) === null, 'Fresh namespace has a record.');
  const next = ciphertext(2);
  const binding = a.supervisor.binding();
  const pending = a.supervisor.compareReplace(grant, 3n, null, next); next.fill(99);
  const ack = await pending;
  check(ack.operation === 3n && bytesToHex(ack.digest) === bytesToHex(sha256(ciphertext(2)))
    && bytesToHex(ack.epoch) === bytesToHex(binding.epoch) && bytesToHex(ack.namespace) === bytesToHex(binding.namespace)
    && ack.fence.length === 32 && ack.fence.some(Boolean) && bytesToHex(ack.fence) === (await stored(1)).fence,
  'Acknowledgment binding differs.');
  ack.fence.fill(0); ack.namespace.fill(0); ack.epoch.fill(0); ack.digest.fill(0);
  check(bytesToHex(a.supervisor.binding().epoch) === bytesToHex(binding.epoch), 'Acknowledgment alias changed host epoch.');
  check(bytesToHex(await a.supervisor.readbackUnderGrant(grant, 4n)) === bytesToHex(ciphertext(2)), 'Readback differs.');
  await a.supervisor.quiesceAndRelease();
  check((await stored(1)).state === 'released', 'Release did not preserve its marker.');
  await createRefuses(1);
  check(await observe(1) === bytesToHex(sha256(ciphertext(2))), 'Observation differs.');
  passed.push('terminal acknowledgment, owned arguments, exact readback and retained release');

  const abort = owner(2); const abortGrant = await abort.supervisor.acquireCreate(1n);
  await abort.supervisor.compareReplace(abortGrant, 2n, null, ciphertext(3));
  const put = IDBObjectStore.prototype.put;
  let succeeded = false;
  IDBObjectStore.prototype.put = function(...args: Parameters<IDBObjectStore['put']>) {
    const request = put.apply(this, args);
    if (this.name === 'records') request.addEventListener('success', () => { succeeded = true; this.transaction.abort(); });
    return request;
  };
  try { await refused(abort.supervisor.compareReplace(abortGrant, 3n, sha256(ciphertext(3)), ciphertext(4)), 'ConfirmedNotWritten'); }
  finally { IDBObjectStore.prototype.put = put; }
  await abort.supervisor.quiesceAndRelease();
  check(succeeded && (await stored(2)).digest === bytesToHex(sha256(ciphertext(3))), 'Request success was confused with commit.');
  passed.push('real request success followed by real terminal abort');

  for (const [id, fault] of [[3, 'revision'], [4, 'fence'], [5, 'record'], [6, 'grant'], [7, 'operation']] as const) {
    const o = owner(id); const g = await o.supervisor.acquireCreate(1n);
    if (fault === 'fence') await raw(id, (tx, key) => tx.objectStore('fences').put({ version: 1, token: namespace(99), state: 'held' }, key));
    if (fault === 'record') await raw(id, (tx, key) => tx.objectStore('records').put(new Uint8Array(2), key));
    await refused(o.supervisor.compareReplace(fault === 'grant' ? { type: 'protocol-grant' } : g,
      fault === 'operation' ? 1n : 2n, fault === 'revision' ? namespace(33) : null, ciphertext(6)));
    await o.supervisor.quiesceAndRelease().catch(() => {});
    check((await stored(id)).digest !== bytesToHex(sha256(ciphertext(6))), 'Refused mutation wrote ciphertext.');
  }
  passed.push('foreign grants, stale operation/digest/fence and malformed records refuse');

  for (const [id, fault] of [[8, 'durability'], [9, 'quota']] as const) {
    const o = owner(id); const g = await o.supervisor.acquireCreate(1n);
    const transaction = IDBDatabase.prototype.transaction;
    if (fault === 'durability') IDBDatabase.prototype.transaction = function(names, mode) {
      return transaction.call(this, names, mode, { durability: 'relaxed' });
    };
    else IDBObjectStore.prototype.put = function(...args: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'records') throw new DOMException('Injected quota refusal', 'QuotaExceededError');
      return put.apply(this, args);
    };
    try { await refused(o.supervisor.compareReplace(g, 2n, null, ciphertext(8)), 'ConfirmedNotWritten'); }
    finally { IDBDatabase.prototype.transaction = transaction; IDBObjectStore.prototype.put = put; }
    await o.supervisor.quiesceAndRelease(); check((await stored(id)).digest === null, 'Injected refusal wrote ciphertext.');
  }
  passed.push('injected relaxed durability and quota refuse before committed write');

  const late = owner(10); const lg = await late.supervisor.acquireCreate(1n);
  const gate = holdTerminal('oncomplete');
  try {
    const write = refused(late.supervisor.compareReplace(lg, 2n, null, ciphertext(10)), 'OutcomeUnknown');
    await gate.occurred; late.controller.abort(); await write;
    check(!await lockAvailable(10), 'Lock released before terminal handler drain.');
    gate.release(); await late.supervisor.quiesceAndRelease();
    check((await stored(10)).digest === bytesToHex(sha256(ciphertext(10))), 'Committed unknown was treated as rollback.');
    await refused(late.supervisor.loadUnderGrant(lg, 3n));
  } finally { gate.restore(); }
  passed.push('commit before revoke remains unknown and late terminal cannot revive authority');

  const orphan = owner(11); await orphan.supervisor.acquireCreate(1n); await orphan.supervisor.quiesceAndRelease();
  await createRefuses(11);
  const noRecord = owner(11); await refused(noRecord.supervisor.openObservation(1n)); await noRecord.supervisor.quiesceAndRelease();
  passed.push('fence-only tombstone cannot mint a new author or pretend a record exists');

  const clock = owner(12); const cg = await clock.supervisor.acquireCreate(1n);
  const clockGate = holdTerminal('oncomplete');
  try {
    const writing = refused(clock.supervisor.compareReplace(cg, 2n, null, ciphertext(12)), 'OutcomeUnknown');
    await clockGate.occurred; clock.time(99); clockGate.release(); await writing;
    clock.time(101); await refused(clock.supervisor.loadUnderGrant(cg, 3n));
    await clock.supervisor.quiesceAndRelease();
    check((await stored(12)).digest === bytesToHex(sha256(ciphertext(12))), 'Clock refusal erased a real commit.');
  } finally { clockGate.restore(); }
  passed.push('fresh clock check after real commit refuses and cannot reset authority');

  const timeout = owner(13); const tg = await timeout.supervisor.acquireCreate(1n);
  const timeoutGate = holdTerminal('oncomplete');
  try {
    const writing = refused(timeout.supervisor.compareReplace(tg, 2n, null, ciphertext(13)), 'OutcomeUnknown');
    await timeoutGate.occurred;
    const error = await writing;
    check(error.cause === 'deadline', 'Actual operation deadline did not fire.');
    check(!await lockAvailable(13), 'Deadline removed terminal accounting.');
    timeoutGate.release(); await timeout.supervisor.quiesceAndRelease();
    check((await stored(13)).digest === bytesToHex(sha256(ciphertext(13))), 'Deadline inferred rollback.');
  } finally { timeoutGate.restore(); }
  passed.push('actual operation timeout retains the lock until delayed commit delivery drains');

  const reentrant = owner(14); const rg = await reentrant.supervisor.acquireCreate(1n);
  reentrant.onAdmission(() => reentrant.supervisor.revoke());
  let denied = false;
  try { reentrant.supervisor.checkLive(rg); }
  catch (error) { check(error instanceof ProtocolStoreError, 'Reentrant callback leaked an error.'); denied = true; }
  check(denied, 'A callback revoked the host but returned a live grant.');
  reentrant.onAdmission(() => {});
  await refused(reentrant.supervisor.compareReplace(rg, 2n, null, ciphertext(14)));
  await reentrant.supervisor.quiesceAndRelease();
  check((await stored(14)).digest === null, 'Synchronous revocation allowed later authoring.');
  passed.push('synchronous admission revocation refuses an existing grant without revival');
  return passed;
}

let workerStage = 'not_started';
export function workerPhase(): string { return workerStage; }
export async function workerChecks(): Promise<string[]> {
  const o = owner(20); const channel = new MessageChannel();
  o.supervisor.bindWorker(channel.port1);
  const worker = new Worker('/worker.js', { type: 'module' });
  const messages: { kind: string; operation?: bigint }[] = [];
  const waits = new Set<() => void>();
  worker.onmessage = (event) => { messages.push(event.data); for (const wake of waits) wake(); };
  const until = (kind: string, operation?: bigint): Promise<void> => new Promise((resolve) => {
    const poll = (): void => { if (messages.some((m) => m.kind === kind && (operation === undefined || m.operation === operation))) {
      waits.delete(poll); resolve();
    } };
    waits.add(poll); poll();
  });
  workerStage = 'worker_ready';
  worker.postMessage({ kind: 'bind', port: channel.port2, binding: o.supervisor.binding() }, [channel.port2]);
  await until('ready'); workerStage = 'grant_reply';
  worker.postMessage({ kind: 'create' }); await until('reply', 1n);
  const blocker = await blockTransactions();
  const gate = holdTerminal('onabort');
  try {
    // The worker owns only its caller. The host retains the queued IDB transaction.
    const submitted = deferred<void>(); const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(...args: Parameters<IDBDatabase['transaction']>) {
      const result = transaction.apply(this, args); submitted.resolve(); return result;
    };
    workerStage = 'queued_write_submission';
    try { worker.postMessage({ kind: 'write' }); await until('sent', 2n); await submitted.promise; }
    finally { IDBDatabase.prototype.transaction = transaction; }
    o.supervisor.workerTerminated(); worker.terminate();
    check(!await lockAvailable(20), 'Terminating worker released host lock before queued transaction drain.');
    workerStage = 'foreign_blocker_completion';
    await blocker.release();
    workerStage = 'queued_abort_event';
    await gate.occurred;
    check(!await lockAvailable(20), 'Terminating worker released host lock before transaction drain.');
    workerStage = 'terminal_handler_drain';
    gate.release(); await o.supervisor.quiesceAndRelease();
    check((await stored(20)).digest === null, 'Aborted worker write persisted.');
    check(!messages.some((m) => m.kind === 'reply' && m.operation === 2n), 'Terminated worker received success.');
  } finally { gate.restore(); await blocker.release(); worker.terminate(); }

  workerStage = 'message_binding_refusals';
  for (const [id, fault] of [[21, 'duplicate'], [22, 'epoch'], [23, 'namespace'], [24, 'handle']] as const) {
    const second = owner(id); const ports = new MessageChannel(); second.supervisor.bindWorker(ports.port1);
    const binding = second.supervisor.binding(); const reply = deferred<MessageEvent>();
    const replies: MessageEvent[] = [];
    ports.port2.onmessage = (event) => { replies.push(event); reply.resolve(event); }; ports.port2.start();
    try {
      ports.port2.postMessage({ schema: 1, ...binding, operation: 1n, kind: 'create' });
      const created = (await reply.promise).data;
      check(created.schema === 1 && created.operation === 1n
        && bytesToHex(created.epoch) === bytesToHex(binding.epoch)
        && bytesToHex(created.namespace) === bytesToHex(binding.namespace)
        && /^[a-f0-9]{64}$/.test(created.result?.grant), 'Worker grant response binding differs.');
      const request = { schema: 1, ...binding, operation: 2n, kind: 'replace', grant: created.result.grant,
        expected: null, ciphertext: ciphertext(id) };
      if (fault === 'epoch') request.epoch = namespace(99);
      if (fault === 'namespace') request.namespace = namespace(99);
      if (fault === 'handle') request.grant = created.result.grant === 'a'.repeat(64) ? 'b'.repeat(64) : 'a'.repeat(64);
      const priorReplies = replies.length;
      ports.port2.postMessage(fault === 'duplicate'
        ? { schema: 1, ...binding, operation: 1n, kind: 'create' } : request);
      const deadline = performance.now() + 2000;
      while (true) {
        try { second.supervisor.binding(); }
        catch { break; }
        check(performance.now() < deadline, 'Invalid worker request was not processed.');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await refused(second.supervisor.acquireCreate(3n)); await second.supervisor.quiesceAndRelease();
      check((await stored(id)).digest === null, 'Refused worker request wrote data.');
      check(replies.length === priorReplies, 'Refused worker request received a success reply.');
    } finally { ports.port2.close(); await second.supervisor.quiesceAndRelease(); }
  }
  workerStage = 'complete';
  return ['worker termination retains host lock and drains actual queued abort',
    'duplicate operation and foreign epoch, namespace and handle refuse over real MessagePorts'];
}

export async function lateOpen(): Promise<void> {
  const original = IDBFactory.prototype.open;
  const occurred = deferred<void>(); const gate = deferred<void>();
  IDBFactory.prototype.open = function(...args: Parameters<IDBFactory['open']>) {
    const request = original.apply(this, args);
    const descriptor = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess')!;
    Object.defineProperty(request, 'onsuccess', { configurable: true, set(callback: (event: Event) => void) {
      descriptor.set!.call(request, (event: Event) => { occurred.resolve(); void gate.promise.then(() => callback.call(request, event)); });
    } });
    return request;
  };
  const o = owner(30);
  try {
    const acquiring = refused(o.supervisor.acquireCreate(1n), 'ConfirmedNotWritten');
    await occurred.promise; o.controller.abort(); await acquiring;
    check(!await lockAvailable(30), 'Late successful open was removed from accounting.');
    gate.resolve(); await o.supervisor.quiesceAndRelease();
    check(await lockAvailable(30), 'Late open never drained.');
  } finally { gate.resolve(); IDBFactory.prototype.open = original; }
  check((await stored(30)).state === null, 'Canceled open minted a late fence.');
  await refused(o.supervisor.acquireCreate(2n));
  // This is a different, explicitly created instance, not revival or automatic retry.
  const fresh = owner(30); await fresh.supervisor.acquireCreate(1n); await fresh.supervisor.quiesceAndRelease();
}

export async function blockedOpen(): Promise<void> {
  const db = await rawDatabase(); db.onversionchange = () => {};
  const blocked = deferred<void>(); const upgraded = deferred<void>();
  const upgrade = indexedDB.open(PROTOCOL_DB, 2);
  upgrade.onblocked = () => blocked.resolve();
  upgrade.onsuccess = () => { upgrade.result.close(); upgraded.resolve(); };
  await blocked.promise;
  const o = owner(31); const called = deferred<void>(); const open = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function(...args: Parameters<IDBFactory['open']>) {
    const request = open.apply(this, args); called.resolve(); return request;
  };
  try {
    const pending = refused(o.supervisor.acquireCreate(1n), 'ConfirmedNotWritten');
    await called.promise; o.controller.abort(); await pending;
    check(!await lockAvailable(31), 'Blocked open released the lock.');
    db.close(); await upgraded.promise; await o.supervisor.quiesceAndRelease();
    check(await lockAvailable(31), 'Blocked open did not drain after terminal version error.');
  } finally { IDBFactory.prototype.open = open; db.close(); }
}

export async function versionChange(): Promise<void> {
  const o = owner(40); const grant = await o.supervisor.acquireCreate(1n);
  const changed = deferred<void>(); const upgrade = indexedDB.open(PROTOCOL_DB, 2);
  upgrade.onsuccess = () => { upgrade.result.close(); changed.resolve(); };
  upgrade.onerror = () => changed.reject(new Error('Fixture upgrade failed.'));
  await changed.promise;
  await refused(o.supervisor.loadUnderGrant(grant, 2n));
  await refused(o.supervisor.quiesceAndRelease(), 'OutcomeUnknown');
  check(await lockAvailable(40), 'Terminal versionchange kept a phantom lock.');
}
