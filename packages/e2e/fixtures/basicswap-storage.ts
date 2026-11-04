import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { BASICSWAP_DB, IndexedDbCheckpointStore, MAX_CHECKPOINT_BYTES } from '../../core/src/swaps/basicswap/indexeddb';

let store: IndexedDbCheckpointStore;
let controller: AbortController;
let scope: Uint8Array;
const fixtureBytes = (value: number): Uint8Array => new Uint8Array(64).fill(value);
const check = (ok: boolean, reason: string): void => { if (!ok) throw new Error(reason); };
async function refused(operation: () => Promise<unknown>): Promise<void> {
  try { await operation(); } catch { return; }
  throw new Error('Operation unexpectedly succeeded.');
}
async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(BASICSWAP_DB, 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Fixture database open failed.'));
  });
}
async function rawWrite(value: unknown): Promise<void> {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('checkpoints', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error('Fixture write aborted.'));
      tx.objectStore('checkpoints').put(value, bytesToHex(scope));
    });
  } finally { db.close(); }
}

export async function open(namespace: number, initialize = false): Promise<void> {
  store?.close();
  controller = new AbortController();
  scope = new Uint8Array(32).fill(namespace);
  store = await IndexedDbCheckpointStore.open(scope, {
    signal: controller.signal,
    assertCurrent() { if (controller.signal.aborted) throw new Error('Fixture session revoked.'); },
  }, initialize);
}
export async function revision(): Promise<string | null> {
  const value = await store.load();
  return value === null ? null : bytesToHex(sha256(value));
}
export function expectedRevision(value: number): string { return bytesToHex(sha256(fixtureBytes(value))); }
export async function replace(expected: string | null, value: number): Promise<boolean> {
  try { await store.replace(expected === null ? null : hexToBytes(expected), fixtureBytes(value)); return true; }
  catch { return false; }
}
export function close(): void { store.close(); }

export async function localChecks(): Promise<string[]> {
  const results: string[] = [];
  const passed = (property: string): void => { results.push(property); console.info(`storage-check: ${property}`); };
  await refused(() => open(1));
  passed('missing database refuses recovery');
  await open(1, true);
  check(await revision() === null, 'Fresh scope is not empty.');
  check(await replace(null, 1), 'Initial checkpoint failed.');
  check(!await replace(null, 2), 'Initialization overwrote existing state.');
  check(!await replace(expectedRevision(2), 3), 'Stale revision was accepted.');
  check(await revision() === expectedRevision(1), 'Refused write changed state.');
  passed('initialization and stale revision');

  const next = fixtureBytes(2);
  const expected = hexToBytes(expectedRevision(1));
  const writing = store.replace(expected, next);
  next.fill(7); expected.fill(7);
  await writing;
  check(await revision() === expectedRevision(2), 'Caller mutation changed an admitted write.');
  passed('write arguments are snapshotted');

  const originalPut = IDBObjectStore.prototype.put;
  let requestSucceeded = false;
  IDBObjectStore.prototype.put = function(...args: Parameters<IDBObjectStore['put']>) {
    const request = originalPut.apply(this, args);
    request.addEventListener('success', () => { requestSucceeded = true; this.transaction.abort(); });
    return request;
  };
  try { await refused(() => store.replace(hexToBytes(expectedRevision(2)), fixtureBytes(3))); }
  finally { IDBObjectStore.prototype.put = originalPut; }
  check(requestSucceeded && await revision() === expectedRevision(2), 'Aborted put was reported or stored as committed.');
  passed('request success followed by transaction abort');

  IDBObjectStore.prototype.put = function() { throw new DOMException('Fixture quota refusal', 'QuotaExceededError'); };
  try { await refused(() => store.replace(hexToBytes(expectedRevision(2)), fixtureBytes(3))); }
  finally { IDBObjectStore.prototype.put = originalPut; }
  check(await revision() === expectedRevision(2), 'Quota refusal changed the checkpoint.');
  passed('quota refusal preserves state');

  await refused(() => store.replace(null, new Uint8Array(MAX_CHECKPOINT_BYTES + 1)));
  await refused(() => store.replace(new Uint8Array(31), fixtureBytes(3)));
  await rawWrite(new Uint8Array(3));
  await refused(() => store.load());
  await refused(() => store.replace(null, fixtureBytes(3)));
  passed('size bounds and corrupt checkpoint refusal');

  await open(2);
  check(await revision() === null, 'Separate scope inherited another checkpoint.');
  check(await replace(null, 4), 'Second scope initialization failed.');
  passed('scope isolation');

  const originalTransaction = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function(names, mode) {
    return originalTransaction.call(this, names, mode, { durability: 'relaxed' });
  };
  try { await refused(() => store.replace(hexToBytes(expectedRevision(4)), fixtureBytes(5))); }
  finally { IDBDatabase.prototype.transaction = originalTransaction; }
  check(await revision() === expectedRevision(4), 'Relaxed durability was admitted.');
  passed('strict durability required');

  const db = await database();
  let keepAlive = true;
  const blocker = db.transaction('checkpoints', 'readwrite');
  const done = new Promise<void>((resolve) => { blocker.oncomplete = () => resolve(); });
  const ping = (): void => {
    const request = blocker.objectStore('checkpoints').get('fixture-blocker');
    request.onsuccess = () => { if (keepAlive) ping(); };
  };
  ping();
  const pending = Array.from({ length: 9 }, () => store.replace(hexToBytes(expectedRevision(4)), fixtureBytes(6)));
  const outcomes = Promise.allSettled(pending);
  controller.abort();
  keepAlive = false;
  await done;
  check((await outcomes).every((result) => result.status === 'rejected'), 'Revoked queued write succeeded.');
  db.close();
  await refused(() => store.load());
  await open(2);
  check(await revision() === expectedRevision(4), 'Revocation changed state.');
  passed('revocation aborts queued operations');

  store.close();
  await refused(() => store.load());
  await open(2);
  check(await revision() === expectedRevision(4), 'Reopen lost committed state.');
  passed('closed connection refusal and reopen');
  return results;
}

export async function versionChange(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(BASICSWAP_DB, 2);
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(new Error('Fixture schema upgrade failed.'));
    request.onblocked = () => reject(new Error('Store failed to close on version change.'));
  });
  await refused(() => store.load());
  await refused(() => open(2));
}
