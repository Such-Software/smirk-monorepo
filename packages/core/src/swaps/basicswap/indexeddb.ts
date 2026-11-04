import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

export const BASICSWAP_DB = 'smirk-basicswap-connections-v1';
const STORE = 'checkpoints';
export const MAX_CHECKPOINT_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 10_000;

/** Byte contract for swap-core's asynchronous CheckpointStore. */
export interface CheckpointStore {
  load(): Promise<Uint8Array | null>;
  replace(expected: Uint8Array | null, ciphertext: Uint8Array): Promise<void>;
  close(): void;
}

export interface StoreAdmission {
  /** Recheck the same live wallet session before each storage transition. */
  assertCurrent(): void;
  readonly signal: AbortSignal;
}

function checkpoint(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array) || value.length < 40 || value.length > MAX_CHECKPOINT_BYTES) {
    throw new Error('Invalid BasicSwap checkpoint size or encoding.');
  }
  return value;
}

/** Transactional ciphertext storage. No keys, plaintext, fallback or reset path. */
export class IndexedDbCheckpointStore implements CheckpointStore {
  private closed = false;
  private readonly active = new Set<IDBTransaction>();
  private readonly revoke = (): void => this.close();

  private constructor(
    private readonly db: IDBDatabase,
    private readonly key: string,
    private readonly admission: StoreAdmission,
  ) {
    db.onversionchange = this.revoke;
    db.onclose = this.revoke;
    admission.signal.addEventListener('abort', this.revoke, { once: true });
  }

  /** Initialization must be explicit. An absent database refuses recovery. */
  static async open(scope: Uint8Array, admission: StoreAdmission, initialize = false): Promise<IndexedDbCheckpointStore> {
    admission.assertCurrent();
    if (admission.signal.aborted) throw new Error('BasicSwap session was revoked.');
    if (scope.length !== 32) throw new Error('BasicSwap scope must contain 32 bytes.');
    if (typeof indexedDB === 'undefined') throw new Error('IndexedDB is unavailable.');
    const key = bytesToHex(scope);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      let settled = false;
      const request = indexedDB.open(BASICSWAP_DB, 1);
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        admission.signal.removeEventListener('abort', aborted);
        if (error) reject(error);
        else resolve(request.result);
      };
      const aborted = (): void => finish(new Error('BasicSwap storage opening was revoked.'));
      const timer = setTimeout(() => finish(new Error('BasicSwap storage opening timed out.')), TIMEOUT_MS);
      admission.signal.addEventListener('abort', aborted, { once: true });
      request.onblocked = () => finish(new Error('BasicSwap storage opening is blocked by another context.'));
      request.onerror = () => finish(new Error(`BasicSwap storage opening failed: ${request.error?.name ?? 'unknown error'}.`));
      request.onupgradeneeded = () => {
        try {
          admission.assertCurrent();
          if (settled || admission.signal.aborted || !initialize) {
            request.transaction?.abort();
            finish(new Error('BasicSwap storage requires explicit initialization.'));
            return;
          }
          request.result.createObjectStore(STORE);
        } catch {
          request.transaction?.abort();
          finish(new Error('BasicSwap storage initialization was refused.'));
        }
      };
      request.onsuccess = () => {
        try {
          admission.assertCurrent();
          if (settled || admission.signal.aborted || !request.result.objectStoreNames.contains(STORE)) {
            request.result.close();
            finish(new Error('BasicSwap storage is closed or its schema is invalid.'));
          } else finish();
        } catch {
          request.result.close();
          finish(new Error('BasicSwap session was revoked while opening storage.'));
        }
      };
    });
    // A revocation between the open event and this continuation must close it.
    try {
      admission.assertCurrent();
      if (admission.signal.aborted) throw new Error('BasicSwap session was revoked.');
      return new IndexedDbCheckpointStore(db, key, admission);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  private admit(): void {
    this.admission.assertCurrent();
    if (this.closed || this.admission.signal.aborted) throw new Error('BasicSwap storage is closed.');
  }

  private transact<T>(mode: IDBTransactionMode, body: (store: IDBObjectStore, setResult: (value: T) => void, fail: (error: Error) => void) => void): Promise<T> {
    this.admit();
    if (this.active.size >= 8) throw new Error('BasicSwap storage operation limit reached.');
    const transaction = this.db.transaction(STORE, mode, { durability: 'strict' });
    this.active.add(transaction);
    return new Promise<T>((resolve, reject) => {
      let result: T;
      let hasResult = false;
      let failure: Error | undefined;
      const cleanup = (): void => { clearTimeout(timer); this.active.delete(transaction); };
      const fail = (error: Error): void => {
        failure ??= error;
        try { transaction.abort(); } catch { /* Completion may already be queued. */ }
      };
      const timer = setTimeout(() => {
        fail(new Error('BasicSwap storage transaction timed out.'));
        cleanup();
        this.close();
        reject(failure);
      }, TIMEOUT_MS);
      transaction.onabort = () => {
        cleanup();
        reject(failure ?? new Error(`BasicSwap storage transaction aborted: ${transaction.error?.name ?? 'revoked or canceled'}.`));
      };
      transaction.onerror = () => { failure ??= new Error(`BasicSwap storage transaction failed: ${transaction.error?.name ?? 'request error'}.`); };
      transaction.oncomplete = () => {
        cleanup();
        try {
          this.admit();
          if (failure) throw failure;
          if (!hasResult) throw new Error('BasicSwap storage transaction produced no result.');
          resolve(result);
        } catch (error) { reject(error); }
      };
      try {
        if (mode === 'readwrite' && transaction.durability !== 'strict') {
          throw new Error('Strict IndexedDB durability is unavailable.');
        }
        body(transaction.objectStore(STORE), (value) => { result = value; hasResult = true; }, fail);
      } catch (error) { fail(error instanceof Error ? error : new Error('BasicSwap storage operation failed.')); }
    });
  }

  async load(): Promise<Uint8Array | null> {
    return this.transact('readonly', (store, done, fail) => {
      const request = store.get(this.key);
      request.onsuccess = () => {
        try {
          this.admit();
          done(request.result === undefined ? null : checkpoint(request.result).slice());
        } catch (error) { fail(error as Error); }
      };
    });
  }

  async replace(expected: Uint8Array | null, ciphertext: Uint8Array): Promise<void> {
    this.admit();
    if (expected !== null && expected.length !== 32) throw new Error('Invalid BasicSwap checkpoint revision.');
    const revision = expected?.slice() ?? null;
    const next = checkpoint(ciphertext).slice();
    return this.transact('readwrite', (store, done, fail) => {
      const request = store.get(this.key);
      request.onsuccess = () => {
        try {
          this.admit();
          const current: unknown = request.result;
          const matches = current === undefined ? revision === null
            : revision !== null && sha256(checkpoint(current)).every((byte, index) => byte === revision[index]);
          if (!matches) throw new Error('BasicSwap checkpoint changed; reload required.');
          // Hash synchronously inside the active transaction. Awaiting a digest
          // here could commit the read before the conditional replacement.
          store.put(next, this.key);
          done(undefined);
        } catch (error) { fail(error as Error); }
      };
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.admission.signal.removeEventListener('abort', this.revoke);
    for (const transaction of this.active) {
      try { transaction.abort(); } catch { /* The transaction may have committed. */ }
    }
    this.db.close();
  }
}
