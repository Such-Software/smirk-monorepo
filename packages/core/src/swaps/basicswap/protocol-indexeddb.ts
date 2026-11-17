import { readNativeRestartChild, readNativeRestartChildren, assertNativeRestartCurrent, nativeRestartSignal, type NativeSettlementRestartRef } from './settlement-restore';
import { claimNativeRestoreChild, readNativeRestoreChild, claimNativeRestoreChildren, readNativeRestoreChildren, assertNativeRestoreCurrent, type NativeSettlementRestoreRef } from './settlement-restore';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { WalletKeystore, type PortableFollowerRestoreRef } from '../../keystore';

// This database is deliberately separate from the connection outbox.
export const PROTOCOL_DB = 'smirk-protocol-ciphertext-v1';
export const MAX_PROTOCOL_BYTES = 2 * 1024 * 1024;
const FENCES = 'fences';
const RECORDS = 'records';

export type StoreFailure = 'Conflict' | 'LeaseLost' | 'ConfirmedNotWritten' | 'OutcomeUnknown';
export type StoreCause = 'arguments' | 'busy' | 'revoked' | 'clock' | 'session' | 'unsupported'
  | 'deadline' | 'database' | 'schema' | 'durability' | 'fence' | 'orphan' | 'revision'
  | 'backup_missing' | 'backup_undefined' | 'backup_held' | 'quota' | 'aborted' | 'message' | 'operation' | 'worker';

export class ProtocolStoreError extends Error {
  constructor(readonly kind: StoreFailure, readonly operation: bigint, readonly cause: StoreCause,
    readonly notWritten?: 'NotSubmitted' | 'TerminalAbort') {
    super(`${kind}: ${cause}`);
    this.name = 'ProtocolStoreError';
  }
}

export interface StorageOperation {
  readonly id: bigint;
  submitted: boolean;
}
type Fence = { version: 1; token: Uint8Array; state: 'held' | 'released' };

export function copyBytes(value: unknown, min: number, max = min): Uint8Array {
  if (!(value instanceof Uint8Array) || value.byteLength < min || value.byteLength > max) {
    throw new ProtocolStoreError('ConfirmedNotWritten', 0n, 'arguments', 'NotSubmitted');
  }
  return new Uint8Array(value);
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Observed coordination pair only, never a recovery authorization. */
export interface ProtocolSuccessorSnapshot {
  readonly predecessorFence: Uint8Array;
  readonly predecessorReleased: boolean;
  readonly ciphertext: Uint8Array;
}
/** Exact live owner observation. The held fence is coordination, not source closure. */
export interface ProtocolOwnedBackupSnapshot {
  readonly namespace32: string;
  readonly fence: Readonly<{ version: 1; token32: string; state: 'held' }>;
  readonly ciphertext: Uint8Array;
}
export function copySuccessorSnapshot(value: ProtocolSuccessorSnapshot): ProtocolSuccessorSnapshot {
  if (!value || typeof value !== 'object' || typeof value.predecessorReleased !== 'boolean'
    || Object.keys(value).sort().join(',') !== 'ciphertext,predecessorFence,predecessorReleased') {
    throw new ProtocolStoreError('ConfirmedNotWritten', 0n, 'arguments', 'NotSubmitted');
  }
  const predecessorFence = copyBytes(value.predecessorFence, 32);
  if (!predecessorFence.some(Boolean)) throw new ProtocolStoreError('ConfirmedNotWritten', 0n, 'fence', 'NotSubmitted');
  return { predecessorFence, predecessorReleased: value.predecessorReleased,
    ciphertext: copyBytes(value.ciphertext, 40, MAX_PROTOCOL_BYTES) };
}

function fence(value: unknown, op: StorageOperation): Fence | null {
  if (value === undefined) return null;
  const row = value as Partial<Fence>;
  if (!row || typeof row !== 'object' || Object.keys(row).sort().join(',') !== 'state,token,version'
    || row.version !== 1 || !(row.token instanceof Uint8Array) || row.token.length !== 32
    || !row.token.some(Boolean) || (row.state !== 'held' && row.state !== 'released')) {
    throw new ProtocolStoreError('Conflict', op.id, 'fence');
  }
  return { version: 1, token: new Uint8Array(row.token), state: row.state };
}

function record(value: unknown, op: StorageOperation): Uint8Array | null {
  if (value === undefined) return null;
  try { return copyBytes(value, 40, MAX_PROTOCOL_BYTES); }
  catch { throw new ProtocolStoreError('Conflict', op.id, 'schema'); }
}

/** Host-owned I/O accounting. Caller rejection never retires an open or transaction. */
export class ProtocolDatabase {
  private db: IDBDatabase | undefined;
  private closed = false;
  private revoked = false;
  private readonly pending = new Set<() => void>();
  private readonly waiters = new Set<() => void>();
  private readonly key: string;

  constructor(namespace: Uint8Array, private readonly current: () => void,
    private readonly lost: () => void) {
    this.key = bytesToHex(namespace);
  }

  private track(cancel: () => void): () => void {
    this.pending.add(cancel);
    return () => {
      this.pending.delete(cancel);
      if (this.pending.size === 0) {
        for (const wake of this.waiters) wake();
        this.waiters.clear();
      }
    };
  }

  drain(): Promise<void> {
    if (this.pending.size === 0) return Promise.resolve();
    return new Promise((resolve) => this.waiters.add(resolve));
  }

  revoke(): void {
    this.revoked = true;
    for (const cancel of this.pending) cancel();
  }

  close(): void {
    this.closed = true;
    this.db?.close();
  }

  open(create: boolean, op: StorageOperation): Promise<void> {
    this.current();
    if (this.db && !this.closed) return Promise.resolve();
    if (this.closed || typeof indexedDB === 'undefined') {
      throw new ProtocolStoreError('ConfirmedNotWritten', op.id, 'unsupported', 'NotSubmitted');
    }
    return new Promise((resolve, reject) => {
      let upgrade: IDBTransaction | null = null;
      let failure: ProtocolStoreError | undefined;
      const finish = this.track(() => { try { upgrade?.abort(); } catch { /* Terminal event owns cleanup. */ } });
      let request: IDBOpenDBRequest;
      try { request = indexedDB.open(PROTOCOL_DB, 1); }
      catch { finish(); reject(new ProtocolStoreError('ConfirmedNotWritten', op.id, 'database', 'NotSubmitted')); return; }
      request.onupgradeneeded = () => {
        upgrade = request.transaction;
        if (!upgrade) return;
        const transaction = upgrade;
        const terminal = this.track(() => { try { transaction.abort(); } catch { /* Await terminal. */ } });
        transaction.addEventListener('complete', terminal, { once: true });
        transaction.addEventListener('abort', terminal, { once: true });
        try {
          this.current();
          if (!create || request.result.objectStoreNames.length !== 0 || this.revoked) {
            throw new ProtocolStoreError('Conflict', op.id, 'schema');
          }
          request.result.createObjectStore(FENCES);
          request.result.createObjectStore(RECORDS);
        } catch (error) {
          failure = error instanceof ProtocolStoreError ? error : new ProtocolStoreError('LeaseLost', op.id, 'revoked');
          try { transaction.abort(); } catch { /* The open is still tracked. */ }
        }
      };
      // A blocked request is not terminal and has no general cancellation API.
      request.onblocked = () => { /* The supervisor deadline revokes the caller, not this request. */ };
      request.onerror = () => {
        finish();
        reject(failure ?? new ProtocolStoreError('ConfirmedNotWritten', op.id, 'database', 'TerminalAbort'));
      };
      request.onsuccess = () => {
        const db = request.result;
        try {
          this.current();
          if (this.revoked || this.closed || db.version !== 1 || db.objectStoreNames.length !== 2
            || !db.objectStoreNames.contains(FENCES) || !db.objectStoreNames.contains(RECORDS)) {
            throw new ProtocolStoreError('Conflict', op.id, 'schema');
          }
          this.db = db;
          db.onversionchange = () => { this.lost(); this.close(); };
          db.onclose = () => { this.closed = true; this.lost(); };
          finish();
          resolve();
        } catch (error) {
          db.close(); finish();
          reject(error instanceof ProtocolStoreError ? error : new ProtocolStoreError('OutcomeUnknown', op.id, 'revoked'));
        }
      };
    });
  }

  private transact<T>(op: StorageOperation, mode: IDBTransactionMode,
    body: (tx: IDBTransaction, done: (value: T) => void, fail: (error: ProtocolStoreError) => void) => void,
    cleanup = false): Promise<T> {
    if (!cleanup) this.current();
    const db = this.db;
    if (!db || this.closed) throw new ProtocolStoreError('ConfirmedNotWritten', op.id, 'database', 'NotSubmitted');
    return new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction([FENCES, RECORDS], mode, { durability: 'strict' });
        if (mode === 'readwrite') op.submitted = true;
      }
      catch { reject(new ProtocolStoreError('ConfirmedNotWritten', op.id, 'database', 'NotSubmitted')); return; }
      const terminal = this.track(() => { try { tx.abort(); } catch { /* Completion may already be queued. */ } });
      let result!: T;
      let ready = false;
      let failure: ProtocolStoreError | undefined;
      const fail = (error: ProtocolStoreError): void => {
        failure ??= error;
        try { tx.abort(); } catch { /* Neither this catch nor rejection retires the transaction. */ }
      };
      tx.onabort = () => {
        terminal();
        reject(failure ?? new ProtocolStoreError('ConfirmedNotWritten', op.id, 'aborted', 'TerminalAbort'));
      };
      tx.onerror = () => {
        const cause = tx.error?.name === 'QuotaExceededError' ? 'quota' : 'database';
        failure ??= new ProtocolStoreError('ConfirmedNotWritten', op.id, cause, 'TerminalAbort');
      };
      tx.oncomplete = () => {
        terminal();
        try {
          if (failure || !ready) throw new ProtocolStoreError('OutcomeUnknown', op.id, failure?.cause ?? 'database');
          if (!cleanup) this.current();
          resolve(result);
        } catch (error) {
          reject(new ProtocolStoreError('OutcomeUnknown', op.id,
            error instanceof ProtocolStoreError ? error.cause : 'revoked'));
        }
      };
      if (tx.durability !== 'strict') {
        fail(new ProtocolStoreError('ConfirmedNotWritten', op.id, 'durability', 'TerminalAbort'));
        return;
      }
      try { body(tx, (value) => { result = value; ready = true; }, fail); }
      catch (error) {
        fail(error instanceof ProtocolStoreError ? error : new ProtocolStoreError('ConfirmedNotWritten', op.id,
          error instanceof DOMException && error.name === 'QuotaExceededError' ? 'quota' : 'database', 'TerminalAbort'));
      }
    });
  }

  private pair<T>(op: StorageOperation, mode: IDBTransactionMode,
    apply: (tx: IDBTransaction, savedFence: Fence | null, bytes: Uint8Array | null) => T,
    cleanup = false): Promise<T> {
    return this.transact(op, mode, (tx, done, fail) => {
      const a = tx.objectStore(FENCES).get(this.key);
      const b = tx.objectStore(RECORDS).get(this.key);
      let count = 0;
      const ready = (): void => {
        if (++count !== 2) return;
        try {
          if (!cleanup) this.current();
          done(apply(tx, fence(a.result, op), record(b.result, op)));
        } catch (error) {
          fail(error instanceof ProtocolStoreError ? error : new ProtocolStoreError('ConfirmedNotWritten', op.id,
            error instanceof DOMException && error.name === 'QuotaExceededError' ? 'quota' : 'database', 'TerminalAbort'));
        }
      };
      a.onsuccess = ready;
      b.onsuccess = ready;
    }, cleanup);
  }

  /** Read under the supervisor's existing grant and lock, without an operation ID. */
  snapshotOwnedForBackup(token: Uint8Array): Promise<ProtocolOwnedBackupSnapshot> {
    const op = { id: 0n, submitted: false };
    const expected = copyBytes(token, 32);
    return this.transact(op, 'readonly', (tx, done, fail) => {
      const a = tx.objectStore(FENCES).get(this.key), ak = tx.objectStore(FENCES).getKey(this.key);
      const b = tx.objectStore(RECORDS).get(this.key), bk = tx.objectStore(RECORDS).getKey(this.key);
      let left = 4;
      const ready = () => {
        if (--left) return;
        try {
          this.current();
          if (ak.result === undefined || bk.result === undefined || a.result === undefined || b.result === undefined)
            throw new ProtocolStoreError('Conflict', op.id, 'backup_missing');
          const saved = fence(a.result, op), wire = record(b.result, op);
          if (!saved || !wire || saved.state !== 'held' || !sameBytes(saved.token, expected))
            throw new ProtocolStoreError('Conflict', op.id, 'fence');
          done(Object.freeze({ namespace32: this.key,
            fence: Object.freeze({ version: 1 as const, token32: bytesToHex(saved.token), state: 'held' as const }),
            ciphertext: new Uint8Array(wire) }));
        } catch (error) { fail(error instanceof ProtocolStoreError ? error : new ProtocolStoreError('Conflict', op.id, 'schema')); }
      };
      a.onsuccess = ready; ak.onsuccess = ready; b.onsuccess = ready; bk.onsuccess = ready;
    });
  }

  /** Exact current predecessor inventory without import or fence rotation. */
  static async inspectPortableFollowerCurrent(namespaces: readonly string[], current: () => void): Promise<void> {
    const op = { id: 0n, submitted: false };
    current();
    if (namespaces.length !== 3 || new Set(namespaces).size !== 3 || !globalThis.navigator?.locks)
      throw new ProtocolStoreError('ConfirmedNotWritten', op.id, 'unsupported', 'NotSubmitted');
    const names = [...namespaces].sort();
    const hold = async (index: number, work: () => Promise<void>): Promise<void> => {
      current();
      if (index === names.length) return work();
      await navigator.locks.request(`${PROTOCOL_DB}:${names[index]}`, { mode: 'exclusive', ifAvailable: true }, async lock => {
        if (!lock) throw new ProtocolStoreError('Conflict', op.id, 'busy');
        current(); await hold(index + 1, work); current();
      });
    };
    await hold(0, async () => {
      const db = new ProtocolDatabase(hexToBytes(names[0]!), current, () => {});
      try {
        await db.open(false, op); current();
        await db.transact<void>(op, 'readonly', (tx, done, fail) => {
          for (const name of [FENCES, RECORDS]) {
            const store = tx.objectStore(name);
            if (store.keyPath !== null || store.autoIncrement || store.indexNames.length)
              throw new ProtocolStoreError('Conflict', op.id, 'schema');
          }
          const fk = tx.objectStore(FENCES).getAllKeys(), fv = tx.objectStore(FENCES).getAll();
          const rk = tx.objectStore(RECORDS).getAllKeys(), rv = tx.objectStore(RECORDS).getAll();
          let left = 4;
          const ready = () => {
            if (--left) return;
            try {
              current();
              if (!Array.isArray(fk.result) || !Array.isArray(fv.result) || !Array.isArray(rk.result) || !Array.isArray(rv.result)
                || fk.result.length !== 3 || fv.result.length !== 3 || rk.result.length !== 3 || rv.result.length !== 3
                || names.some((name, index) => fk.result[index] !== name || rk.result[index] !== name))
                throw new ProtocolStoreError('Conflict', op.id, 'orphan');
              for (let index = 0; index < names.length; index++) {
                const saved = fence(fv.result[index], op), bytes = record(rv.result[index], op);
                if (!saved || !bytes || saved.state !== 'released') throw new ProtocolStoreError('Conflict', op.id, 'schema');
              }
              done(undefined);
            } catch (error) { fail(error instanceof ProtocolStoreError ? error : new ProtocolStoreError('Conflict', op.id, 'schema')); }
          };
          for (const request of [fk, fv, rk, rv]) request.onsuccess = ready;
        });
        current();
      } finally { db.revoke(); await db.drain(); db.close(); }
    });
  }

  /** One create-only transaction for the fixed follower predecessor set. */
  static async importPortableFollower(ref: PortableFollowerRestoreRef, signal: AbortSignal): Promise<void> {
    const custody = WalletKeystore.claimPortableFollowerRestore(ref, 'protocol');
    const rows = custody.bundle.protocol;
    const op = { id: 0n, submitted: false };
    const current = () => {
      custody.current();
      if (!(signal instanceof AbortSignal) || signal.aborted) throw new ProtocolStoreError('LeaseLost', op.id, 'revoked');
    };
    current();
    if (!globalThis.navigator?.locks || rows.length !== 3 || new Set(rows.map(row => row.namespace32)).size !== 3)
      throw new ProtocolStoreError('ConfirmedNotWritten', op.id, 'unsupported', 'NotSubmitted');
    const targetTokens = rows.map(row => {
      for (let attempt = 0; attempt < 16; attempt++) {
        const token = crypto.getRandomValues(new Uint8Array(32));
        if (token.some(Boolean) && bytesToHex(token) !== row.fence.token32) return token;
      }
      throw new ProtocolStoreError('ConfirmedNotWritten', op.id, 'fence', 'NotSubmitted');
    });
    if (new Set(targetTokens.map(bytesToHex)).size !== targetTokens.length)
      throw new ProtocolStoreError('ConfirmedNotWritten', op.id, 'fence', 'NotSubmitted');
    const hold = async (index: number, work: () => Promise<void>): Promise<void> => {
      current();
      if (index === rows.length) { await work(); return; }
      await navigator.locks.request(`${PROTOCOL_DB}:${rows[index]!.namespace32}`, { mode: 'exclusive', ifAvailable: true }, async lock => {
        if (!lock) throw new ProtocolStoreError('Conflict', op.id, 'busy');
        current(); await hold(index + 1, work); current();
      });
    };
    try {
      await hold(0, async () => {
        const db = new ProtocolDatabase(hexToBytes(rows[0]!.namespace32), current, () => {});
        try {
          await db.open(true, op); current();
          await db.transact<void>(op, 'readwrite', (tx, done, fail) => {
            for (const name of [FENCES, RECORDS]) {
              const store = tx.objectStore(name);
              if (store.keyPath !== null || store.autoIncrement || store.indexNames.length)
                throw new ProtocolStoreError('Conflict', op.id, 'schema');
            }
            const counts = [tx.objectStore(FENCES).count(), tx.objectStore(RECORDS).count()];
            let left = counts.length;
            const ready = () => {
              if (--left) return;
              try {
                current();
                if (counts.some(request => request.result !== 0)) throw new ProtocolStoreError('Conflict', op.id, 'orphan');
                rows.forEach((row, index) => {
                  tx.objectStore(FENCES).add({ version: 1, token: targetTokens[index]!, state: 'released' } satisfies Fence, row.namespace32);
                  tx.objectStore(RECORDS).add(hexToBytes(row.ciphertextHex), row.namespace32);
                });
                done(undefined);
              } catch (error) { fail(error instanceof ProtocolStoreError ? error : new ProtocolStoreError('OutcomeUnknown', op.id, 'database')); }
            };
            counts.forEach(request => { request.onsuccess = ready; });
          });
          current();
          await db.transact<void>(op, 'readonly', (tx, done, fail) => {
            const fk = tx.objectStore(FENCES).getAllKeys(), fv = tx.objectStore(FENCES).getAll();
            const rk = tx.objectStore(RECORDS).getAllKeys(), rv = tx.objectStore(RECORDS).getAll();
            let left = 4;
            const ready = () => {
              if (--left) return;
              try {
                current();
                const names = rows.map(row => row.namespace32).sort();
                if (!Array.isArray(fk.result) || !Array.isArray(rk.result) || !Array.isArray(fv.result) || !Array.isArray(rv.result)
                  || fk.result.length !== rows.length || rk.result.length !== rows.length
                  || fv.result.length !== rows.length || rv.result.length !== rows.length
                  || names.some((name, index) => fk.result[index] !== name || rk.result[index] !== name))
                  throw new ProtocolStoreError('Conflict', op.id, 'orphan');
                names.forEach((name, index) => {
                  const rowIndex = rows.findIndex(row => row.namespace32 === name);
                  const saved = fence(fv.result[index], op), wire = record(rv.result[index], op);
                  if (!saved || !wire || saved.state !== 'released' || !sameBytes(saved.token, targetTokens[rowIndex]!)
                    || !sameBytes(wire, hexToBytes(rows[rowIndex]!.ciphertextHex)))
                    throw new ProtocolStoreError('Conflict', op.id, 'schema');
                });
                done(undefined);
              } catch (error) { fail(error instanceof ProtocolStoreError ? error : new ProtocolStoreError('Conflict', op.id, 'schema')); }
            };
            for (const request of [fk, fv, rk, rv]) request.onsuccess = ready;
          });
          current();
        } finally { db.revoke(); await db.drain(); db.close(); }
      });
    } finally { targetTokens.forEach(token => token.fill(0)); }
  }

  /** Read a released child under its own lock, without claiming or rotating any fence. */
  async snapshotReleasedForBackup(op: StorageOperation, signal: AbortSignal): Promise<Readonly<{
    namespace32: string; fence: Readonly<{ present: true; value: Readonly<{ version: 1; token32: string; state: 'released' }> }>;
    record: Readonly<{ present: true; ciphertext: Uint8Array }>;
  }>> {
    this.current();
    if (!(signal instanceof AbortSignal) || signal.aborted || !globalThis.navigator?.locks)
      throw new ProtocolStoreError('ConfirmedNotWritten', op.id, 'unsupported', 'NotSubmitted');
    const abort = () => this.revoke();
    signal.addEventListener('abort', abort, { once: true });
    try {
      return await navigator.locks.request(`${PROTOCOL_DB}:${this.key}`, { mode: 'exclusive', ifAvailable: true }, async grant => {
        if (!grant) throw new ProtocolStoreError('Conflict', op.id, 'busy');
        try {
          this.current(); if (signal.aborted) throw new ProtocolStoreError('LeaseLost', op.id, 'revoked');
          await this.open(false, op);
          return await this.transact(op, 'readonly', (tx, done, fail) => {
            const a = tx.objectStore(FENCES).get(this.key), ak = tx.objectStore(FENCES).getKey(this.key);
            const b = tx.objectStore(RECORDS).get(this.key), bk = tx.objectStore(RECORDS).getKey(this.key);
            let left = 4;
            const ready = () => {
              if (--left) return;
              try {
                if (ak.result === undefined || bk.result === undefined) throw new ProtocolStoreError('Conflict', op.id, 'backup_missing');
                if (a.result === undefined || b.result === undefined) throw new ProtocolStoreError('Conflict', op.id, 'backup_undefined');
                const saved = fence(a.result, op), bytes = record(b.result, op);
                if (!saved || !bytes) throw new ProtocolStoreError('Conflict', op.id, 'schema');
                if (saved.state !== 'released') throw new ProtocolStoreError('Conflict', op.id, 'backup_held');
                done(Object.freeze({ namespace32: this.key, fence: Object.freeze({ present: true as const,
                  value: Object.freeze({ version: 1 as const, token32: bytesToHex(saved.token), state: 'released' as const }) }),
                  record: Object.freeze({ present: true as const, ciphertext: new Uint8Array(bytes) }) }));
              } catch (error) { fail(error instanceof ProtocolStoreError ? error : new ProtocolStoreError('Conflict', op.id, 'schema')); }
            };
            a.onsuccess = ready; ak.onsuccess = ready; b.onsuccess = ready; bk.onsuccess = ready;
          });
        } finally { this.revoke(); await this.drain(); this.close(); }
      });
    } finally { signal.removeEventListener('abort', abort); }
  }

  /** Restores the exact released child without taking an authoring lease. */
  async restoreReleasedFromNativeBackup(ref: NativeSettlementRestoreRef, signal: AbortSignal): Promise<void> {
    this.current(); const expected = claimNativeRestoreChild(ref, this.key), op = { id: 0n, submitted: false };
    if (signal.aborted || !globalThis.navigator?.locks) throw new ProtocolStoreError('ConfirmedNotWritten', op.id, 'unsupported', 'NotSubmitted');
    const abort = () => this.revoke(); signal.addEventListener('abort', abort, { once: true });
    try {
      await navigator.locks.request(`${PROTOCOL_DB}:${this.key}`, { mode: 'exclusive', ifAvailable: true }, async lock => {
        if (!lock) throw new ProtocolStoreError('Conflict', op.id, 'busy');
        assertNativeRestoreCurrent(ref); await this.open(true, op); assertNativeRestoreCurrent(ref);
        await this.transact<void>(op, 'readwrite', (tx, done, fail) => {
          for (const name of [FENCES, RECORDS]) { const store = tx.objectStore(name); if (store.keyPath !== null || store.autoIncrement || store.indexNames.length) throw new ProtocolStoreError('Conflict', op.id, 'schema'); }
          let left = 2;
          const empty = (request: IDBRequest<number>) => () => {
            try {
              assertNativeRestoreCurrent(ref);
              if (request.result !== 0) throw new ProtocolStoreError('Conflict', op.id, 'orphan');
              if (--left) return;
              tx.objectStore(FENCES).add({ version: 1, token: hexToBytes(expected.fence.value.token32), state: 'released' } satisfies Fence, this.key);
              tx.objectStore(RECORDS).add(hexToBytes(expected.record.ciphertextHex), this.key); done(undefined);
            } catch (error) { fail(error instanceof ProtocolStoreError ? error : new ProtocolStoreError('LeaseLost', op.id, 'revoked')); }
          };
          for (const name of [FENCES, RECORDS]) { const request = tx.objectStore(name).count(); request.onsuccess = empty(request); }
        });
        assertNativeRestoreCurrent(ref);
      });
      await this.verifyReleasedFromNativeBackup(ref, signal);
    } finally { signal.removeEventListener('abort', abort); }
  }
  async verifyReleasedFromNativeBackup(ref: NativeSettlementRestoreRef, signal: AbortSignal): Promise<void> {
    this.current(); const expected = readNativeRestoreChild(ref, this.key);
    await this.verifyNativeReleased(expected, () => assertNativeRestoreCurrent(ref), signal);
  }
  async verifyReleasedFromRestart(ref: NativeSettlementRestartRef): Promise<void> {
    this.current(); const expected = readNativeRestartChild(ref, this.key), signal = nativeRestartSignal(ref);
    await this.verifyNativeReleased(expected, () => assertNativeRestartCurrent(ref), signal);
  }
  private async verifyNativeReleased(expected: ReturnType<typeof readNativeRestoreChild>, current: () => void, signal: AbortSignal): Promise<void> {
    this.current(); current(); const op = { id: 0n, submitted: false };
    if (signal.aborted || !globalThis.navigator?.locks) throw new ProtocolStoreError('ConfirmedNotWritten', op.id, 'unsupported', 'NotSubmitted');
    const abort = () => this.revoke(); signal.addEventListener('abort', abort, { once: true });
    try {
      await navigator.locks.request(`${PROTOCOL_DB}:${this.key}`, { mode: 'exclusive', ifAvailable: true }, async lock => {
        if (!lock) throw new ProtocolStoreError('Conflict', op.id, 'busy');
        current(); await this.open(false, op); current();
        await this.transact<void>(op, 'readonly', (tx, done, fail) => {
          for (const name of [FENCES, RECORDS]) { const store = tx.objectStore(name); if (store.keyPath !== null || store.autoIncrement || store.indexNames.length) throw new ProtocolStoreError('Conflict', op.id, 'schema'); }
          const saved = tx.objectStore(FENCES).get(this.key), bytes = tx.objectStore(RECORDS).get(this.key);
          const fc = tx.objectStore(FENCES).count(), rc = tx.objectStore(RECORDS).count(); let left = 4;
          const ready = () => { if (--left) return; try {
            current();
            const row = fence(saved.result, op), wire = record(bytes.result, op);
            if (fc.result !== 1 || rc.result !== 1 || !row || !wire || row.state !== 'released'
              || !sameBytes(row.token, hexToBytes(expected.fence.value.token32)) || !sameBytes(wire, hexToBytes(expected.record.ciphertextHex)))
              throw new ProtocolStoreError('Conflict', op.id, 'schema');
            done(undefined);
          } catch (error) { fail(error instanceof ProtocolStoreError ? error : new ProtocolStoreError('LeaseLost', op.id, 'revoked')); } };
          saved.onsuccess = ready; bytes.onsuccess = ready; fc.onsuccess = ready; rc.onsuccess = ready;
        });
        current();
      });
    } finally { signal.removeEventListener('abort', abort); }
  }

  /** V2 only: install the complete fixed child set atomically under all namespace locks. */
  async restoreReleasedManyFromNativeBackup(ref:NativeSettlementRestoreRef,signal:AbortSignal):Promise<void> {
    this.current();const expected=claimNativeRestoreChildren(ref),op={id:0n,submitted:false};
    if(!(signal instanceof AbortSignal)||signal.aborted||!globalThis.navigator?.locks||!expected.length||expected.length>256
      ||expected.some((row,i)=>! /^[0-9a-f]{64}$/.test(row.namespace32)||(i>0&&expected[i-1]!.namespace32>=row.namespace32))
      ||expected[0]!.namespace32!==this.key)throw new ProtocolStoreError('ConfirmedNotWritten',op.id,'arguments','NotSubmitted');
    const abort=()=>this.revoke();signal.addEventListener('abort',abort,{once:true});
    const lock=async(index:number,work:()=>Promise<void>):Promise<void>=>{
      if(index===expected.length)return work();
      await navigator.locks.request(`${PROTOCOL_DB}:${expected[index]!.namespace32}`,{mode:'exclusive',ifAvailable:true},async grant=>{
        if(!grant)throw new ProtocolStoreError('Conflict',op.id,'busy');
        assertNativeRestoreCurrent(ref);if(signal.aborted)throw new ProtocolStoreError('LeaseLost',op.id,'revoked');
        await lock(index+1,work);
      });
    };
    try {
      await lock(0,async()=>{
        assertNativeRestoreCurrent(ref);await this.open(true,op);assertNativeRestoreCurrent(ref);
        await this.transact<void>(op,'readwrite',(tx,done,fail)=>{
          for(const name of [FENCES,RECORDS]){const store=tx.objectStore(name);if(store.keyPath!==null||store.autoIncrement||store.indexNames.length)throw new ProtocolStoreError('Conflict',op.id,'schema');}
          let left=2;
          const empty=(request:IDBRequest<number>)=>()=>{try{
            assertNativeRestoreCurrent(ref);if(request.result!==0)throw new ProtocolStoreError('Conflict',op.id,'orphan');
            if(--left)return;
            for(const child of expected){
              tx.objectStore(FENCES).add({version:1,token:hexToBytes(child.fence.value.token32),state:'released'} satisfies Fence,child.namespace32);
              tx.objectStore(RECORDS).add(hexToBytes(child.record.ciphertextHex),child.namespace32);
            }
            done(undefined);
          }catch(error){fail(error instanceof ProtocolStoreError?error:new ProtocolStoreError('LeaseLost',op.id,'revoked'));}};
          for(const name of [FENCES,RECORDS]){const request=tx.objectStore(name).count();request.onsuccess=empty(request);}
        });
        assertNativeRestoreCurrent(ref);
      });
      await this.verifyReleasedManyFromNativeBackup(ref,signal);
    } finally {signal.removeEventListener('abort',abort);}
  }
  /** V2 readback proves the entire key set, not just the selected child. */
  async verifyReleasedManyFromNativeBackup(ref:NativeSettlementRestoreRef,signal:AbortSignal):Promise<void> {
    return this.verifyReleasedMany(readNativeRestoreChildren(ref),()=>assertNativeRestoreCurrent(ref),signal);
  }
  async verifyReleasedManyFromNativeRestart(ref:NativeSettlementRestartRef):Promise<void> {
    return this.verifyReleasedMany(readNativeRestartChildren(ref),()=>assertNativeRestartCurrent(ref),nativeRestartSignal(ref));
  }
  private async verifyReleasedMany(expected:ReturnType<typeof readNativeRestoreChildren>,current:()=>void,signal:AbortSignal):Promise<void> {
    this.current();const op={id:0n,submitted:false};
    if(!(signal instanceof AbortSignal)||signal.aborted||!globalThis.navigator?.locks||!expected.length||expected.length>256
      ||expected.some((row,i)=>! /^[0-9a-f]{64}$/.test(row.namespace32)||(i>0&&expected[i-1]!.namespace32>=row.namespace32))
      ||expected[0]!.namespace32!==this.key)throw new ProtocolStoreError('ConfirmedNotWritten',op.id,'arguments','NotSubmitted');
    const abort=()=>this.revoke();signal.addEventListener('abort',abort,{once:true});
    const lock=async(index:number,work:()=>Promise<void>):Promise<void>=>{
      if(index===expected.length)return work();
      await navigator.locks.request(`${PROTOCOL_DB}:${expected[index]!.namespace32}`,{mode:'exclusive',ifAvailable:true},async grant=>{
        if(!grant)throw new ProtocolStoreError('Conflict',op.id,'busy');
        current();if(signal.aborted)throw new ProtocolStoreError('LeaseLost',op.id,'revoked');
        await lock(index+1,work);
      });
    };
    try {
      await lock(0,async()=>{
        current();await this.open(false,op);current();
        await this.transact<void>(op,'readonly',(tx,done,fail)=>{
          for(const name of [FENCES,RECORDS]){const store=tx.objectStore(name);if(store.keyPath!==null||store.autoIncrement||store.indexNames.length)throw new ProtocolStoreError('Conflict',op.id,'schema');}
          const keys=[tx.objectStore(FENCES).getAllKeys(),tx.objectStore(RECORDS).getAllKeys()];
          const reads=expected.map(child=>({child,fence:tx.objectStore(FENCES).get(child.namespace32),record:tx.objectStore(RECORDS).get(child.namespace32)}));
          let left=keys.length+reads.length*2;
          const ready=()=>{if(--left)return;try{
            current();const wanted=expected.map(row=>row.namespace32);
            if(keys.some(request=>request.result.length!==wanted.length||request.result.some((key,i)=>key!==wanted[i])))throw new ProtocolStoreError('Conflict',op.id,'orphan');
            for(const row of reads){const actualFence=fence(row.fence.result,op),actualRecord=record(row.record.result,op);
              if(!actualFence||!actualRecord||actualFence.state!=='released'||!sameBytes(actualFence.token,hexToBytes(row.child.fence.value.token32))
                ||!sameBytes(actualRecord,hexToBytes(row.child.record.ciphertextHex)))throw new ProtocolStoreError('Conflict',op.id,'schema');}
            done(undefined);
          }catch(error){fail(error instanceof ProtocolStoreError?error:new ProtocolStoreError('LeaseLost',op.id,'revoked'));}};
          for(const request of keys)request.onsuccess=ready;
          for(const row of reads){row.fence.onsuccess=ready;row.record.onsuccess=ready;}
        });
        current();
      });
    } finally {signal.removeEventListener('abort',abort);}
  }

  /** The fixed recovery supervisor retains the actual namespace lock. */
  snapshotSuccessor(op: StorageOperation): Promise<ProtocolSuccessorSnapshot> {
    return this.pair(op, 'readonly', (_tx, saved, bytes) => {
      if (!saved || !bytes) throw new ProtocolStoreError('Conflict', op.id, 'orphan');
      return { predecessorFence: new Uint8Array(saved.token), predecessorReleased: saved.state === 'released',
        ciphertext: new Uint8Array(bytes) };
    });
  }

  /** One terminal transaction rotates only the observed fence, never ciphertext. */
  rotateSuccessor(op: StorageOperation, snapshot: ProtocolSuccessorSnapshot, nextToken: Uint8Array): Promise<void> {
    const expected = copySuccessorSnapshot(snapshot), token = copyBytes(nextToken, 32);
    if (!token.some(Boolean) || sameBytes(token, expected.predecessorFence)) {
      throw new ProtocolStoreError('ConfirmedNotWritten', op.id, 'fence', 'NotSubmitted');
    }
    return this.pair(op, 'readwrite', (tx, saved, bytes) => {
      if (!saved || !bytes) throw new ProtocolStoreError('Conflict', op.id, 'orphan');
      if (!sameBytes(saved.token, expected.predecessorFence)
        || (saved.state === 'released') !== expected.predecessorReleased) {
        throw new ProtocolStoreError('Conflict', op.id, 'fence');
      }
      if (!sameBytes(bytes, expected.ciphertext)) throw new ProtocolStoreError('Conflict', op.id, 'revision');
      tx.objectStore(FENCES).put({ version: 1, token, state: 'held' } satisfies Fence, this.key);
    });
  }

  readbackSuccessor(op: StorageOperation, token: Uint8Array, snapshot: ProtocolSuccessorSnapshot): Promise<void> {
    const expected = copySuccessorSnapshot(snapshot), own = copyBytes(token, 32);
    return this.pair(op, 'readonly', (_tx, saved, bytes) => {
      this.match(saved, own, op);
      if (!bytes || !sameBytes(bytes, expected.ciphertext)) throw new ProtocolStoreError('Conflict', op.id, 'revision');
    });
  }

  create(op: StorageOperation, token: Uint8Array): Promise<void> {
    return this.pair(op, 'readwrite', (tx, saved, bytes) => {
      if (saved || bytes) throw new ProtocolStoreError('Conflict', op.id, 'orphan');
      tx.objectStore(FENCES).put({ version: 1, token, state: 'held' } satisfies Fence, this.key);
    });
  }

  load(op: StorageOperation, token?: Uint8Array): Promise<Uint8Array | null> {
    return this.pair(op, 'readonly', (_tx, saved, bytes) => {
      if (token) this.match(saved, token, op);
      else if (!saved || !bytes) throw new ProtocolStoreError('Conflict', op.id, 'orphan');
      return bytes;
    });
  }

  replace(op: StorageOperation, token: Uint8Array, expected: Uint8Array | null,
    next: Uint8Array): Promise<Uint8Array> {
    return this.pair(op, 'readwrite', (tx, saved, bytes) => {
      this.match(saved, token, op);
      if ((expected === null) !== (bytes === null)
        || (expected && bytes && !sameBytes(sha256(bytes), expected))) {
        throw new ProtocolStoreError('Conflict', op.id, 'revision');
      }
      const digest = sha256(next);
      tx.objectStore(RECORDS).put(next, this.key);
      return digest;
    });
  }

  private match(saved: Fence | null, token: Uint8Array, op: StorageOperation): void {
    if (!saved || saved.state !== 'held' || !sameBytes(saved.token, token)) {
      throw new ProtocolStoreError('LeaseLost', op.id, 'fence');
    }
  }

  async release(op: StorageOperation, token: Uint8Array | undefined): Promise<void> {
    if (!token) return;
    if (!this.db || this.closed) throw new ProtocolStoreError('OutcomeUnknown', op.id, 'database');
    await this.pair(op, 'readwrite', (tx, saved) => {
      if (!saved) return;
      if (!sameBytes(saved.token, token)) throw new ProtocolStoreError('LeaseLost', op.id, 'fence');
      if (saved.state === 'held') {
        tx.objectStore(FENCES).put({ version: 1, token, state: 'released' } satisfies Fence, this.key);
      }
    }, true);
  }
}
