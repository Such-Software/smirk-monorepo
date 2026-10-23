import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { PROTOCOL_DB } from '../../core/src/swaps/basicswap/protocol-indexeddb';
import type { createProtocolBridgeHost, ProtocolBridgeHost } from '../../core/src/swaps/basicswap/protocol-bridge-host';

type PublicResult = { schema: number; tag: string; digest?: string; keyDigest?: string; operationDigests?: string[]; fundingReady: false };
type PublicState = { schema: number; status: string; entropyDraws: number; fenceDigest: string | null; fundingReady: false };
interface Actor {
  create(): Promise<PublicResult>; reserve(): Promise<PublicResult>; materialize(): Promise<PublicResult>;
  cancel(): void; quiesce(): Promise<PublicResult>; free(): void; drop_unpolled(): boolean; public_state(): PublicState;
}
/** These bindings are supplied only by the fixed runner's actual generated WASM module. */
export interface BridgeModule {
  ProtocolVaultBridgeFixture: new (host: ProtocolBridgeHost, variant: number) => Actor;
  protocol_bridge_fixture_namespace(variant: number): Uint8Array;
  protocol_bridge_decoder_checks(): boolean;
  protocol_bridge_fixture_observe(host: ProtocolBridgeHost, variant: number): Promise<PublicResult>;
}
const check = (value: unknown, why: string): void => { if (!value) throw new Error(why); };
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(yes => { resolve = yes; });
  return { promise, resolve };
}
async function refused(promise: Promise<unknown>, kind?: string): Promise<{ kind: string; notWritten: string | null }> {
  try { await promise; } catch (error) {
    const value = error as { kind?: unknown; notWritten?: unknown };
    check(value && ['OutcomeUnknown', 'ConfirmedNotWritten', 'LeaseLost', 'Conflict', 'Refused'].includes(String(value.kind)), 'Non-typed bridge refusal.');
    if (kind) check(value.kind === kind, 'Wrong bridge refusal classification.');
    return value as { kind: string; notWritten: string | null };
  }
  throw new Error('Bridge operation unexpectedly succeeded.');
}

/** Same-realm synthetic actor only. No wallet, user consent or production worker. */
export function bind(wasm: BridgeModule, factory: typeof createProtocolBridgeHost) {
  const namespace = (variant: number): Uint8Array => new Uint8Array(wasm.protocol_bridge_fixture_namespace(variant));
  function owner(variant: number, generation = 1n) {
    const controller = new AbortController(); let time = 100; let admission = (): void => {};
    const ns = namespace(variant);
    const host = factory(ns, ns, generation, { signal: controller.signal, validUntil: 1000,
      now: () => time, assertCurrent() { admission(); } });
    const actor = new wasm.ProtocolVaultBridgeFixture(host, variant);
    return { actor, host, controller, time(value: number) { time = value; }, onAdmission(fn: () => void) { admission = fn; } };
  }
  async function dispose(value: ReturnType<typeof owner>, unknown = false): Promise<void> {
    try { await value.actor.quiesce(); }
    catch (error) { if (!unknown) throw error; check((error as { kind?: string }).kind === 'OutcomeUnknown', 'Unexpected cleanup refusal.'); }
    finally { value.actor.free(); }
  }
  async function database(): Promise<IDBDatabase> {
    return await new Promise((resolve, reject) => {
      const request = indexedDB.open(PROTOCOL_DB, 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('Synthetic database unavailable.'));
    });
  }
  async function stored(variant: number): Promise<{ state: unknown; fenceDigest: string | null; digest: string | null }> {
    const db = await database();
    try { return await new Promise((resolve, reject) => {
      const tx = db.transaction(['fences', 'records']); const key = bytesToHex(namespace(variant));
      const fence = tx.objectStore('fences').get(key); const record = tx.objectStore('records').get(key);
      tx.oncomplete = () => resolve({ state: fence.result?.state ?? null,
        fenceDigest: fence.result?.token instanceof Uint8Array ? bytesToHex(sha256(fence.result.token)) : null,
        digest: record.result instanceof Uint8Array ? bytesToHex(sha256(record.result)) : null });
      tx.onabort = () => reject(new Error('Synthetic snapshot aborted.'));
    }); } finally { db.close(); }
  }
  async function mutate(variant: number, action: (tx: IDBTransaction, key: string) => void): Promise<void> {
    const db = await database();
    try { await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['fences', 'records'], 'readwrite', { durability: 'strict' });
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(new Error('Synthetic mutation aborted.'));
      action(tx, bytesToHex(namespace(variant)));
    }); } finally { db.close(); }
  }
  async function available(variant: number): Promise<boolean> {
    return await navigator.locks.request(`${PROTOCOL_DB}:${bytesToHex(namespace(variant))}`,
      { mode: 'exclusive', ifAvailable: true }, lock => lock !== null);
  }
  function terminal(property: 'oncomplete' | 'onabort', anyMode = false) {
    const prototype = IDBTransaction.prototype; const original = Object.getOwnPropertyDescriptor(prototype, property)!;
    const occurred = deferred(); const delivered = deferred(); let captured = false;
    Object.defineProperty(prototype, property, { ...original, set(this: IDBTransaction, callback: (event: Event) => void) {
      if (!captured && (anyMode || this.mode === 'readwrite')) {
        captured = true; Object.defineProperty(prototype, property, original);
        original.set!.call(this, (event: Event) => { occurred.resolve(); void delivered.promise.then(() => callback.call(this, event)); });
      } else original.set!.call(this, callback);
    } });
    return { occurred: occurred.promise, release: delivered.resolve, restore() {
      Object.defineProperty(prototype, property, original); delivered.resolve();
    } };
  }
  async function blocker() {
    const db = await database(); let keep = true;
    const tx = db.transaction(['fences', 'records'], 'readwrite', { durability: 'strict' }); const done = deferred();
    tx.oncomplete = done.resolve; tx.onabort = done.resolve;
    const ping = (): void => { const request = tx.objectStore('records').get('synthetic-blocker'); request.onsuccess = () => { if (keep) ping(); }; };
    ping();
    return { async release() { keep = false; await done.promise; db.close(); } };
  }
  async function observe(variant: number): Promise<PublicResult> {
    const ns = namespace(variant);
    const host = factory(ns, ns, 1n, { signal: new AbortController().signal, validUntil: 1000, now: () => 100, assertCurrent() {} });
    return await wasm.protocol_bridge_fixture_observe(host, variant);
  }
  async function createRefuses(variant: number): Promise<void> {
    const candidate = owner(variant);
    try { await refused(candidate.actor.create()); } finally { await dispose(candidate, true); }
  }
  let phase = 'not_started';
  async function localChecks(): Promise<string[]> {
    const properties: string[] = [];
    check(isSecureContext && navigator.locks && indexedDB, 'Required browser storage APIs unavailable.');
    check(wasm.protocol_bridge_decoder_checks(), 'Actual WASM receipt/BigInt/copy decoder checks failed.');
    properties.push('actual Rust receipt decoder rejects foreign and malformed bindings with lossless u64');

    phase = 'create_reserve_materialize';
    const first = owner(1, (1n << 64n) - 1n);
    check(first.actor.drop_unpolled() && first.actor.public_state().entropyDraws === 0, 'Never-polled reservation performed nonce or key work.');
    const creating = first.actor.create();
    check(first.actor.public_state().status === 'reserved', 'Rust did not reserve before returning the Promise.');
    await refused(first.actor.create(), 'Refused');
    const created = await creating;
    check(created.tag === 'created' && !created.fundingReady, 'Unexpected creation projection.');
    check(first.actor.public_state().fenceDigest === (await stored(1)).fenceDigest, 'Rust generated a different platform fence.');
    await first.actor.reserve(); const materialized = await first.actor.materialize();
    await dispose(first); const observation = await observe(1);
    check(observation.keyDigest === created.digest && observation.operationDigests?.includes(materialized.digest!), 'Rust AEAD observation differs from exact public results.');
    check((await stored(1)).state === 'released', 'Completed cleanup removed the fence marker.');
    await createRefuses(1);
    properties.push('real Rust create/reserve/materialize uses exact JS fence, CAS and authenticated independent readback');

    phase = 'readback_refusals';
    for (const [variant, missing] of [[2, false], [3, true]] as const) {
      const candidate = owner(variant); const get = IDBObjectStore.prototype.get; const put = IDBObjectStore.prototype.put;
      const result = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'result')!; let wrote = false; let altered = false;
      IDBObjectStore.prototype.put = function(...args: Parameters<IDBObjectStore['put']>) {
        const request = put.apply(this, args);
        if (this.name === 'records') request.addEventListener('success', () => { wrote = true; });
        return request;
      };
      IDBObjectStore.prototype.get = function(...args: Parameters<IDBObjectStore['get']>) {
        const request = get.apply(this, args);
        if (this.name === 'records' && wrote) Object.defineProperty(request, 'result', { configurable: true, get() {
          const actual = result.get!.call(request); altered = true;
          if (missing) return undefined;
          const copy = new Uint8Array(actual); copy[copy.length - 1] ^= 1; return copy;
        } });
        return request;
      };
      try { await refused(candidate.actor.create()); }
      finally { IDBObjectStore.prototype.get = get; IDBObjectStore.prototype.put = put; }
      check(wrote && altered && candidate.actor.public_state().status === 'poisoned', 'Readback refusal did not poison the real Rust actor.');
      await dispose(candidate); check((await observe(variant)).tag === 'observed', 'Injected readback changed real committed bytes.');
    }
    properties.push('injected missing or altered readback withholds Rust descriptor despite actual committed ciphertext');

    phase = 'terminal_abort';
    const abort = owner(4); await abort.actor.create(); const previous = (await stored(4)).digest;
    const put = IDBObjectStore.prototype.put; let requestSucceeded = false;
    IDBObjectStore.prototype.put = function(...args: Parameters<IDBObjectStore['put']>) {
      const request = put.apply(this, args);
      if (this.name === 'records') request.addEventListener('success', () => { requestSucceeded = true; this.transaction.abort(); });
      return request;
    };
    try { check((await refused(abort.actor.reserve(), 'ConfirmedNotWritten')).notWritten === 'TerminalAbort', 'Real abort lost its terminal distinction.'); }
    finally { IDBObjectStore.prototype.put = put; }
    await dispose(abort); check(requestSucceeded && (await stored(4)).digest === previous, 'Request success was mistaken for commit.');
    properties.push('real request success then terminal abort preserves previous authenticated checkpoint');

    phase = 'commit_then_revoke';
    for (const [variant, fault] of [[5, 'clock'], [6, 'session'], [7, 'expiry'], [8, 'abort']] as const) {
      const candidate = owner(variant); await candidate.actor.create(); const before = (await stored(variant)).digest;
      const gate = terminal('oncomplete');
      try {
        const denied = refused(candidate.actor.reserve(), 'OutcomeUnknown');
        await gate.occurred;
        if (fault === 'clock') candidate.time(99);
        if (fault === 'session') candidate.onAdmission(() => { throw new Error('PRIVATE_CANARY'); });
        if (fault === 'expiry') candidate.time(1000);
        if (fault === 'abort') { candidate.controller.abort(); await denied; }
        check(!await available(variant), 'Committed operation released the lock before handler delivery.');
        gate.release(); await denied;
        candidate.time(100); candidate.onAdmission(() => {});
        await refused(candidate.actor.reserve()); await dispose(candidate);
        check((await stored(variant)).digest !== before, 'Unknown commit was treated as rollback.');
      } finally { gate.restore(); }
    }
    properties.push('fresh clock, expiry, session and abort checks after real commit withhold output and never revive Rust');

    phase = 'queued_cancel';
    for (const [variant, free] of [[9, false], [10, true]] as const) {
      const candidate = owner(variant); await candidate.actor.create(); const before = (await stored(variant)).digest;
      const blocked = await blocker(); const gate = terminal('onabort', true); const submitted = deferred();
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function(...args: Parameters<IDBDatabase['transaction']>) {
        const tx = transaction.apply(this, args); submitted.resolve(); return tx;
      };
      try {
        const denied = refused(candidate.actor.reserve(), 'LeaseLost'); await submitted.promise;
        IDBDatabase.prototype.transaction = transaction;
        if (free) candidate.actor.free(); else candidate.actor.cancel();
        await denied; check(!await available(variant), 'Dropped Rust caller released queued storage lock.');
        // Firefox may defer the queued abort event until the preceding transaction finishes.
        await blocked.release(); await gate.occurred;
        check(!await available(variant), 'Lock was released before queued abort delivery.');
        gate.release();
        if (!free) await dispose(candidate);
        else {
          const end = performance.now() + 2000;
          while (!await available(variant)) { check(performance.now() < end, 'Abandoned host failed to drain.'); await new Promise(resolve => setTimeout(resolve, 5)); }
        }
        check((await stored(variant)).digest === before, 'Canceled queued read/write changed checkpoint.');
      } finally { IDBDatabase.prototype.transaction = transaction; gate.restore(); await blocked.release(); }
    }
    properties.push('cancel and free drop real Rust awaits while host owns queued abort and WebLock through terminal drain');

    phase = 'ignored_promise';
    const ignored = owner(11); await ignored.actor.create(); const ignoredGate = terminal('oncomplete');
    try {
      const pending = ignored.actor.reserve(); await ignoredGate.occurred;
      check(!await available(11), 'Ignoring a Promise released the lock.');
      ignoredGate.release(); check((await pending).tag === 'reserved', 'Ignoring a Promise was presented as cancellation.');
      await dispose(ignored);
    } finally { ignoredGate.restore(); }
    properties.push('ignored JS Promise is distinct from explicit Rust cancellation');

    phase = 'cleanup_timeout';
    const timeout = owner(16); await timeout.actor.create(); const timeoutBefore = (await stored(16)).digest;
    const timeoutGate = terminal('oncomplete');
    try {
      const pending = refused(timeout.actor.reserve(), 'LeaseLost'); await timeoutGate.occurred;
      await refused(timeout.actor.quiesce(), 'OutcomeUnknown'); await pending;
      check(!await available(16), 'Outward cleanup timeout removed real terminal accounting.');
      timeoutGate.release();
      const end = performance.now() + 2000;
      while (!await available(16)) { check(performance.now() < end, 'Abandoned timed-out host failed to drain.'); await new Promise(resolve => setTimeout(resolve, 5)); }
      check((await stored(16)).digest !== timeoutBefore, 'Timed-out cleanup inferred rollback of committed bytes.');
    } finally { timeoutGate.restore(); timeout.actor.free(); }
    properties.push('actual cleanup timeout retains lock and later terminal delivery drains without a second caller');

    phase = 'quota_durability_fence';
    for (const [variant, fault] of [[12, 'quota'], [13, 'durability'], [14, 'fence']] as const) {
      const candidate = owner(variant); await candidate.actor.create(); const before = (await stored(variant)).digest;
      const transaction = IDBDatabase.prototype.transaction;
      if (fault === 'quota') IDBObjectStore.prototype.put = function(...args: Parameters<IDBObjectStore['put']>) {
        if (this.name === 'records') throw new DOMException('Injected synthetic quota refusal', 'QuotaExceededError');
        return put.apply(this, args);
      };
      if (fault === 'durability') IDBDatabase.prototype.transaction = function(names, mode) { return transaction.call(this, names, mode, { durability: 'relaxed' }); };
      if (fault === 'fence') await mutate(variant, (tx, key) => tx.objectStore('fences').put({ version: 1, token: new Uint8Array(32).fill(99), state: 'held' }, key));
      try { await refused(candidate.actor.reserve()); }
      finally { IDBObjectStore.prototype.put = put; IDBDatabase.prototype.transaction = transaction; }
      await dispose(candidate, fault === 'fence'); check((await stored(variant)).digest === before, 'Refused storage fault changed checkpoint.');
    }
    properties.push('injected quota/durability and actual changed fence refuse the real Rust persistence path');

    phase = 'bigint_orphan_reentrancy';
    const high = owner(193, (1n << 64n) - 1n); await high.actor.create(); await high.actor.reserve(); await dispose(high);
    const overflow = owner(194); await refused(overflow.actor.create()); await dispose(overflow);
    check((await stored(194)).state === 'released' && (await stored(194)).digest === null, 'u64 overflow did not retain an orphan fence.');
    await createRefuses(194); await refused(observe(194));
    const reentrant = owner(15); await reentrant.actor.create(); const draws = reentrant.actor.public_state().entropyDraws;
    reentrant.onAdmission(() => reentrant.actor.cancel()); await refused(reentrant.actor.reserve());
    check(!reentrant.actor.drop_unpolled() && reentrant.actor.public_state().status === 'revoked'
      && reentrant.actor.public_state().entropyDraws === draws, 'Synchronous revocation revived reservation or entropy.');
    reentrant.onAdmission(() => {}); await dispose(reentrant);
    properties.push('actual high BigInt operations, overflow tombstone and reentrant cancellation remain closed');
    phase = 'complete';
    return properties;
  }
  let held: ReturnType<typeof owner> | undefined;
  async function hold(variant: number): Promise<boolean> {
    held = owner(variant);
    try { await held.actor.create(); return true; }
    catch { await dispose(held); return false; }
  }
  async function releaseHeld(): Promise<void> { check(held, 'No held synthetic actor.'); await dispose(held!); held = undefined; }
  async function lateOpen(): Promise<void> {
    const original = IDBFactory.prototype.open; const occurred = deferred(); const delivery = deferred();
    IDBFactory.prototype.open = function(...args: Parameters<IDBFactory['open']>) {
      const request = original.apply(this, args); const descriptor = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess')!;
      Object.defineProperty(request, 'onsuccess', { configurable: true, set(callback: (event: Event) => void) {
        descriptor.set!.call(request, (event: Event) => { occurred.resolve(); void delivery.promise.then(() => callback.call(request, event)); });
      } }); return request;
    };
    const candidate = owner(70);
    try {
      const denied = refused(candidate.actor.create(), 'LeaseLost'); await occurred.promise; candidate.actor.cancel(); await denied;
      check(!await available(70), 'Canceled late open escaped terminal accounting.');
      delivery.resolve(); await dispose(candidate); check(await available(70), 'Late open failed to drain.');
    } finally { IDBFactory.prototype.open = original; delivery.resolve(); }
    check((await stored(70)).state === null, 'Canceled open created a late tombstone.');
    // A distinct explicit actor can create after proven no submitted fence transaction.
    const fresh = owner(70); await fresh.actor.create(); await dispose(fresh);
  }
  async function blockedOpen(): Promise<void> {
    const db = await database(); db.onversionchange = () => {};
    const blocked = deferred(); const done = deferred(); const upgrade = indexedDB.open(PROTOCOL_DB, 2);
    upgrade.onblocked = blocked.resolve; upgrade.onsuccess = () => { upgrade.result.close(); done.resolve(); }; await blocked.promise;
    const original = IDBFactory.prototype.open; const called = deferred();
    IDBFactory.prototype.open = function(...args: Parameters<IDBFactory['open']>) { const request = original.apply(this, args); called.resolve(); return request; };
    const candidate = owner(71);
    try {
      const denied = refused(candidate.actor.create(), 'LeaseLost'); await called.promise; candidate.actor.cancel(); await denied;
      check(!await available(71), 'Blocked open released the actual host lock.');
      db.close(); await done.promise; await dispose(candidate); check(await available(71), 'Terminal blocked-open failure did not drain.');
    } finally { IDBFactory.prototype.open = original; db.close(); }
  }
  return { localChecks, phase: () => phase, hold, releaseHeld, stored, observe, createRefuses, lateOpen, blockedOpen };
}
