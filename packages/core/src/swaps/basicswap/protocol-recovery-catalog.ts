import { readNativeRestartCatalog, assertNativeRestartCurrent, type NativeSettlementRestartRef } from './settlement-restore';
import { claimNativeRestoreCatalog, readNativeRestoreCatalog, assertNativeRestoreCurrent, type NativeSettlementRestoreRef } from './settlement-restore';
import { canonicalJson } from '../../state/session-state';
import { serializeBackupEnvelope } from './settlement-backup';
/** Internal catalog I/O only. The private native host owns producer/acknowledgement admission. */
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from './settlement-backup-format';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { WalletKeystore, type UnlockedWallet } from '../../keystore';
import {
  NATIVE_RECOVERY_DB, MAX_RECOVERY_ENTRIES, MAX_RECOVERY_PAGE,
  NativeRecoveryRefusal, recoveryFail, recoveryHash, recoveryRevision, recoveryDigest, recoveryObject,
  nativeRecoveryNamespace, nativeRecoveryLocatorId, nativeRecoveryEnvelopeDigest,
  validateRecoveryDescriptor, validateRecoveryEnvelope, validateRecoveryRecord, validatePreparedAcknowledgement,
  type NativeRecoveryCatalogCodec, type NativeRecoveryEnvelope, type NativeRecoveryAnchor,
  type NativeRecoveryIndex, type NativeRecoveryLocator, type NativePreparedAcknowledgement,
} from './protocol-recovery';

const AUTHORITY = 'authority', LOCATORS = 'locators';
const encoder = new TextEncoder();
type RawSnapshot = { anchor: unknown; index: unknown; rows: Array<{ key: IDBValidKey; value: unknown }> };
type Snapshot = { anchor: NativeRecoveryAnchor; index: NativeRecoveryIndex;
  anchorEnvelope: NativeRecoveryEnvelope; indexEnvelope: NativeRecoveryEnvelope;
  envelopes: Map<string, NativeRecoveryEnvelope>; locators: Map<string, NativeRecoveryLocator> };
export interface NativeRecoveryPageCursor { readonly revision: number; readonly indexDigest32: string; readonly after: string }
export interface NativeRecoveryPage {
  readonly entries: readonly NativeRecoveryLocator[];
  readonly next: NativeRecoveryPageCursor | null;
}
function equalEnvelope(a: NativeRecoveryEnvelope, b: NativeRecoveryEnvelope): boolean {
  return a.schema === b.schema && a.kind === b.kind && a.namespace === b.namespace && a.genesis === b.genesis
    && a.id === b.id && a.revision === b.revision && a.ciphertext.length === b.ciphertext.length
    && a.ciphertext.every((value, index) => value === b.ciphertext[index]);
}
function nextRevision(value: number): number {
  if (value >= Number.MAX_SAFE_INTEGER) return recoveryFail('revision');
  return recoveryRevision(value + 1);
}

/** No public package export. Construction requires the exact actual-wallet codec brand. */
export class NativeRecoveryCatalog {
  private closed = false;
  private closing: Promise<void> | undefined;
  private readonly transactions = new Set<IDBTransaction>();
  private readonly connections = new Set<IDBDatabase>();
  private readonly jobs = new Set<Promise<unknown>>();
  private readonly revoked = () => { void this.close().catch(() => {}); };

  constructor(private readonly wallet: UnlockedWallet, private readonly codec: NativeRecoveryCatalogCodec) {
    try { WalletKeystore.assertNativeRecoveryCatalogCodec(codec, wallet); }
    catch { recoveryFail('wallet_identity'); }
    if (nativeRecoveryNamespace(codec.fingerprint) !== codec.namespace) recoveryFail('wallet_identity');
    this.current();
    codec.signal.addEventListener('abort', this.revoked, { once: true });
  }
  private current(): void {
    if (this.closed || this.codec.signal.aborted) recoveryFail('closed');
    try { this.codec.assertCurrent(); }
    catch { recoveryFail('wallet_changed'); }
    if (this.closed || this.codec.signal.aborted) recoveryFail('closed');
  }
  /** Resolves only after actual opens and native transactions retire and Web Locks release. */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    let yes!: () => void, no!: (error: unknown) => void;
    this.closing = new Promise<void>((resolve, reject) => { yes = resolve; no = reject; });
    this.closed = true;
    const failures: unknown[] = [];
    try { this.codec.signal.removeEventListener('abort', this.revoked); } catch (error) { failures.push(error); }
    for (const tx of this.transactions) { try { tx.abort(); } catch { /* An abort invocation is not a terminal event. Jobs retain the transaction. */ } }
    for (const db of this.connections) { try { db.close(); } catch (error) { failures.push(error); } }
    void Promise.allSettled([...this.jobs]).then(() => {
      if (failures.length) no(new AggregateError(failures, 'Native recovery storage retirement failed.')); else yes();
    });
    return this.closing;
  }
  private open(create: boolean): Promise<IDBDatabase> {
    this.current();
    return new Promise((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try { request = indexedDB.open(NATIVE_RECOVERY_DB, 1); }
      catch { reject(new NativeRecoveryRefusal('database', 'ConfirmedNotWritten')); return; }
      let failure: unknown;
      let upgradeTerminal: Promise<void> = Promise.resolve();
      request.onupgradeneeded = () => {
        const tx = request.transaction;
        if (!tx) { failure = new NativeRecoveryRefusal('schema'); return; }
        this.transactions.add(tx);
        upgradeTerminal = new Promise(done => {
          const retire = () => { this.transactions.delete(tx); done(); };
          tx.addEventListener('complete', retire, { once: true });
          tx.addEventListener('abort', retire, { once: true });
        });
        try {
          this.current();
          const db = request.result;
          if (!create || db.objectStoreNames.length !== 0) recoveryFail('unavailable');
          db.createObjectStore(AUTHORITY); db.createObjectStore(LOCATORS);
        } catch (error) { failure = error; try { tx.abort(); } catch { /* Keep open and upgrade tracked. */ } }
      };
      request.onblocked = () => { /* No timeout or caller rejection retires this native request. */ };
      request.onerror = () => { void upgradeTerminal.then(() => reject(failure ?? new NativeRecoveryRefusal('database', 'ConfirmedNotWritten'))); };
      request.onsuccess = () => {
        const db = request.result;
        void upgradeTerminal.then(() => {
          try {
            this.current();
            if (db.version !== 1 || db.objectStoreNames.length !== 2 || !db.objectStoreNames.contains(AUTHORITY)
              || !db.objectStoreNames.contains(LOCATORS)) recoveryFail('schema');
            this.connections.add(db);
            db.onversionchange = () => { void this.close().catch(() => {}); };
            db.onclose = () => { this.connections.delete(db); void this.close().catch(() => {}); };
            resolve(db);
          } catch (error) { db.close(); reject(error); }
        });
      };
    });
  }
  private async locked<T>(create: boolean, work: (db: IDBDatabase) => Promise<T>, committed: () => boolean = () => false): Promise<T> {
    this.current();
    if (typeof indexedDB === 'undefined' || typeof navigator === 'undefined' || !navigator.locks
      || typeof navigator.locks.request !== 'function' || typeof IDBKeyRange === 'undefined') recoveryFail('unsupported');
    let task: Promise<Promise<T>>;
    try { task = navigator.locks.request(`${NATIVE_RECOVERY_DB}:${this.codec.namespace}`, { mode: 'exclusive', ifAvailable: true }, async lock => {
      if (!lock) return recoveryFail('busy');
      this.current();
      const db = await this.open(create);
      try { const result = await work(db); this.current(); return result; }
      finally { this.connections.delete(db); db.close(); }
    }); } catch { return recoveryFail('lock', 'ConfirmedNotWritten'); }
    this.jobs.add(task);
    try { const result = await task; this.current(); return result; }
    catch (error) {
      if (committed()) throw new NativeRecoveryRefusal(error instanceof NativeRecoveryRefusal ? error.cause : 'readback', 'OutcomeUnknown');
      if (error instanceof NativeRecoveryRefusal) throw error;
      throw new NativeRecoveryRefusal('database', 'ConfirmedNotWritten');
    } finally { this.jobs.delete(task); }
  }
  private transaction<T>(db: IDBDatabase, mode: IDBTransactionMode,
    body: (tx: IDBTransaction, done: (value: T) => void, guard: (action: () => void) => () => void) => void,
    committed: () => void = () => undefined): Promise<T> {
    this.current();
    return new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try { tx = db.transaction([AUTHORITY, LOCATORS], mode, { durability: 'strict' }); }
      catch { reject(new NativeRecoveryRefusal('database', 'ConfirmedNotWritten')); return; }
      this.transactions.add(tx);
      let value!: T, ready = false, failure: NativeRecoveryRefusal | undefined;
      const fail = (error: unknown) => {
        failure ??= error instanceof NativeRecoveryRefusal ? error : new NativeRecoveryRefusal('database');
        try { tx.abort(); } catch { /* Neither this catch nor a request error is terminal. */ }
      };
      tx.onerror = () => { failure ??= new NativeRecoveryRefusal(tx.error?.name === 'QuotaExceededError' ? 'quota' : 'database'); };
      tx.onabort = () => { this.transactions.delete(tx); reject(new NativeRecoveryRefusal(failure?.cause ?? 'aborted',
        failure?.outcome === 'Conflict' ? 'Conflict' : 'ConfirmedNotWritten', failure?.outcome === 'Conflict' ? undefined : 'TerminalAbort')); };
      tx.oncomplete = () => {
        this.transactions.delete(tx);
        if (mode === 'readwrite') committed();
        try {
          this.current();
          if (failure || !ready) throw new NativeRecoveryRefusal(failure?.cause ?? 'result', mode === 'readwrite' ? 'OutcomeUnknown' : 'Refused');
          resolve(value);
        } catch (error) { reject(error); }
      };
      try {
        if (mode === 'readwrite' && tx.durability !== 'strict') recoveryFail('durability');
        for (const name of [AUTHORITY, LOCATORS]) {
          const store = tx.objectStore(name);
          if (store.keyPath !== null || store.autoIncrement || store.indexNames.length !== 0) recoveryFail('schema');
        }
        const guard = (action: () => void) => () => { try { this.current(); action(); } catch (error) { fail(error); } };
        body(tx, result => { value = result; ready = true; }, guard);
      } catch (error) { fail(error); }
    });
  }
  private key(id: string): IDBValidKey { return [this.codec.namespace, id]; }
  private range(): IDBKeyRange { return IDBKeyRange.bound([this.codec.namespace], [this.codec.namespace + '\u0000'], false, true); }
  private snapshot(tx: IDBTransaction, done: (raw: RawSnapshot) => void, guard: (action: () => void) => () => void, maximumBytes?: number, maximumBackupRows=1): void {
    const raw: RawSnapshot = { anchor: undefined, index: undefined, rows: [] };
    const authorityKeys = new Set<string>();
    let left = 4, bytes = 0;
    const account = (value: unknown) => {
      if (maximumBytes === undefined || value === undefined) return;
      const ciphertext = value && typeof value === 'object' ? (value as { ciphertext?: unknown }).ciphertext : undefined;
      if (!(ciphertext instanceof Uint8Array)) return recoveryFail('backup_envelope');
      bytes += ciphertext.byteLength;
      if (bytes > maximumBytes) recoveryFail('backup_capacity');
    };
    const ready = () => {
      if (--left !== 0) return;
      if (maximumBytes !== undefined) for (const field of ['anchor', 'index'] as const) {
        if (!authorityKeys.has(field)) return recoveryFail(`backup_missing_${field}`);
        if (raw[field] === undefined) return recoveryFail(`backup_undefined_${field}`);
      }
      done(raw);
    };
    const authority = tx.objectStore(AUTHORITY);
    const anchor = authority.get(this.key('anchor')), index = authority.get(this.key('index'));
    anchor.onsuccess = guard(() => { account(anchor.result); raw.anchor = anchor.result; ready(); });
    index.onsuccess = guard(() => {
      account(index.result);
      if (maximumBytes !== undefined && index.result !== undefined) {
        const decoded = this.codec.open(validateRecoveryEnvelope(index.result, this.codec.namespace));
        if (decoded.kind !== 'index') return recoveryFail('backup_index');
        if (decoded.entries.length > maximumBackupRows) return recoveryFail('backup_additional_case');
      }
      raw.index = index.result; ready();
    });
    const authorityCursor = authority.openCursor(this.range());
    let authorityRows = 0;
    authorityCursor.onsuccess = guard(() => {
      const row = authorityCursor.result;
      if (!row) { ready(); return; }
      if (++authorityRows > 2 || !Array.isArray(row.key) || row.key.length !== 2 || row.key[0] !== this.codec.namespace
        || !['anchor', 'index'].includes(String(row.key[1]))) return recoveryFail('authority');
      if (maximumBytes !== undefined) {
        if (typeof row.key[1] !== 'string') return recoveryFail('backup_authority_key');
        authorityKeys.add(row.key[1]);
      }
      row.continue();
    });
    const cursor = tx.objectStore(LOCATORS).openCursor(this.range());
    cursor.onsuccess = guard(() => {
      const row = cursor.result;
      if (!row) { ready(); return; }
      if (raw.rows.length >= (maximumBytes === undefined ? MAX_RECOVERY_ENTRIES : maximumBackupRows)) recoveryFail('capacity');
      account(row.value); raw.rows.push({ key: row.key, value: row.value }); row.continue();
    });
  }
  private authenticated(raw: RawSnapshot): Snapshot {
    if (raw.anchor === undefined || raw.index === undefined) return recoveryFail('unavailable');
    const anchorEnvelope = validateRecoveryEnvelope(raw.anchor, this.codec.namespace);
    const indexEnvelope = validateRecoveryEnvelope(raw.index, this.codec.namespace);
    const anchor = validateRecoveryRecord(this.codec.open(anchorEnvelope), this.codec.namespace);
    const index = validateRecoveryRecord(this.codec.open(indexEnvelope), this.codec.namespace);
    if (anchor.kind !== 'anchor' || index.kind !== 'index' || anchor.fingerprint !== this.codec.fingerprint
      || anchor.genesis !== index.genesis) return recoveryFail('authority');
    const envelopes = new Map<string, NativeRecoveryEnvelope>(), locators = new Map<string, NativeRecoveryLocator>();
    for (const row of raw.rows) {
      if (!Array.isArray(row.key) || row.key.length !== 2 || row.key[0] !== this.codec.namespace) return recoveryFail('identity');
      const id = recoveryHash(row.key[1]);
      if (envelopes.has(id)) return recoveryFail('index');
      const envelope = validateRecoveryEnvelope(row.value, this.codec.namespace);
      const locator = validateRecoveryRecord(this.codec.open(envelope), this.codec.namespace);
      if (locator.kind !== 'locator' || envelope.id !== id || locator.id !== id || locator.genesis !== anchor.genesis)
        return recoveryFail('association');
      const indexed = index.entries.find(entry => entry.id === id);
      if (!indexed || indexed.revision !== locator.revision || indexed.descriptorDigest32 !== locator.descriptorDigest32
        || indexed.envelopeDigest32 !== nativeRecoveryEnvelopeDigest(envelope)) return recoveryFail('index');
      envelopes.set(id, envelope); locators.set(id, locator);
    }
    if (locators.size !== index.entries.length) return recoveryFail('index');
    this.current();
    return { anchor, index, anchorEnvelope, indexEnvelope, envelopes, locators };
  }
  private readSnapshot(db: IDBDatabase): Promise<Snapshot> {
    return this.transaction(db, 'readonly', (tx, done, guard) => this.snapshot(tx, raw => done(this.authenticated(raw)), guard));
  }
  /** Exact create-only restoration, not enrollment or a new authority anchor. */
  async restoreNativeBackupRows(ref: NativeSettlementRestoreRef): Promise<void> {
    this.current(); const expected = claimNativeRestoreCatalog(ref, this.wallet, this.codec.namespace);
    const envelopes = [expected.anchor, expected.index, ...expected.locators].map(row => {
      const { ciphertextHex, ...header } = row;
      return validateRecoveryEnvelope({ ...header, ciphertext: hexToBytes(ciphertextHex) }, this.codec.namespace);
    });
    let committed = false;
    await this.locked(true, async db => {
      await this.transaction<void>(db, 'readwrite', (tx, done, guard) => {
        let left = 2;
        const empty = (request: IDBRequest<number>) => guard(() => {
          if (request.result !== 0) recoveryFail('restore_occupied', 'Conflict');
          if (--left) return;
          assertNativeRestoreCurrent(ref);
          for (const row of envelopes) tx.objectStore(row.kind === 'anchor' || row.kind === 'index' ? AUTHORITY : LOCATORS).add(row, this.key(row.id));
          done(undefined);
        });
        for (const name of [AUTHORITY, LOCATORS]) { const count = tx.objectStore(name).count(); count.onsuccess = empty(count); }
      }, () => { committed = true; });
    }, () => committed);
    await this.verifyNativeBackupRows(ref);
  }
  async verifyNativeBackupRows(ref: NativeSettlementRestoreRef): Promise<void> {
    const expected = readNativeRestoreCatalog(ref, this.wallet, this.codec.namespace);
    await this.verifyNativeRows(expected, () => assertNativeRestoreCurrent(ref));
  }
  async verifyNativeRestartRows(ref: NativeSettlementRestartRef): Promise<void> {
    const expected = readNativeRestartCatalog(ref, this.wallet, this.codec.namespace);
    await this.verifyNativeRows(expected, () => assertNativeRestartCurrent(ref));
  }
  private async verifyNativeRows(expected: ReturnType<typeof readNativeRestoreCatalog>, current: () => void): Promise<void> {
    await this.locked(false, db => this.transaction<void>(db, 'readonly', (tx, done, guard) => {
      const authority = tx.objectStore(AUTHORITY).count(), rows = tx.objectStore(LOCATORS).count(); let left = 2;
      const complete = guard(() => { if (--left) return; current(); if (authority.result !== 2 || rows.result !== expected.locators.length) recoveryFail('restore_key_set', 'Conflict'); done(undefined); });
      authority.onsuccess = complete; rows.onsuccess = complete;
    }));
    const actual = expected.locators.length>1?await this.snapshotCiphertextsForMultiBackup():await this.snapshotCiphertextsForBackup(); current();
    const serialized = { namespace32: this.codec.namespace, anchor: serializeBackupEnvelope(actual.anchor),
      index: serializeBackupEnvelope(actual.index), locators: actual.locators.map(serializeBackupEnvelope) };
    if (canonicalJson(serialized) !== canonicalJson(expected)) recoveryFail('restore_readback', 'OutcomeUnknown');
  }
  /** Complete authenticated ciphertext only. This is not a completed backup or an admission. */
  async snapshotCiphertextsForBackup(): Promise<Readonly<{ anchor: NativeRecoveryEnvelope;
    index: NativeRecoveryEnvelope; locators: readonly NativeRecoveryEnvelope[] }>> {
    return this.locked(false, async db => {
      const value = await this.transaction<Snapshot>(db, 'readonly', (tx, done, guard) =>
        this.snapshot(tx, raw => done(this.authenticated(raw)), guard, MAX_NATIVE_SETTLEMENT_BACKUP_BYTES));
      return Object.freeze({ anchor: validateRecoveryEnvelope(value.anchorEnvelope, this.codec.namespace),
        index: validateRecoveryEnvelope(value.indexEnvelope, this.codec.namespace),
        locators: Object.freeze(value.index.entries.map(row => validateRecoveryEnvelope(value.envelopes.get(row.id), this.codec.namespace))) });
    });
  }
  /** Bounded complete V2 ciphertext set; no restore or spending authority. */
  async snapshotCiphertextsForMultiBackup(): Promise<Readonly<{ anchor: NativeRecoveryEnvelope;
    index: NativeRecoveryEnvelope; locators: readonly NativeRecoveryEnvelope[] }>> {
    return this.locked(false,async db=>{
      const value=await this.transaction<Snapshot>(db,'readonly',(tx,done,guard)=>
        this.snapshot(tx,raw=>done(this.authenticated(raw)),guard,MAX_NATIVE_SETTLEMENT_BACKUP_BYTES,MAX_RECOVERY_ENTRIES));
      return Object.freeze({anchor:validateRecoveryEnvelope(value.anchorEnvelope,this.codec.namespace),
        index:validateRecoveryEnvelope(value.indexEnvelope,this.codec.namespace),
        locators:Object.freeze(value.index.entries.map(row=>validateRecoveryEnvelope(value.envelopes.get(row.id),this.codec.namespace)))});
    });
  }
  /** Explicit create-only enrollment. A missing authority is never recreated by reads or writes. */
  async enroll(): Promise<void> {
    let committed = false;
    await this.locked(true, async db => {
      const expected = await this.transaction<{ anchor: NativeRecoveryEnvelope; index: NativeRecoveryEnvelope }>(db, 'readwrite', (tx, done, guard) => {
        this.snapshot(tx, raw => {
          if (raw.anchor !== undefined || raw.index !== undefined || raw.rows.length) recoveryFail('enrollment_exists', 'Conflict');
          let genesis = '';
          for (let i = 0; i < 16 && !genesis; i++) {
            const bytes = crypto.getRandomValues(new Uint8Array(32));
            if (bytes.some(Boolean)) genesis = bytesToHex(bytes);
          }
          if (!genesis) recoveryFail('randomness');
          const header = { schema: 1 as const, namespace: this.codec.namespace, genesis, revision: 1 };
          const anchor = this.codec.seal({ ...header, kind: 'anchor', id: 'anchor', fingerprint: this.codec.fingerprint });
          const index = this.codec.seal({ ...header, kind: 'index', id: 'index', entries: [] });
          tx.objectStore(AUTHORITY).add(anchor, this.key('anchor')); tx.objectStore(AUTHORITY).add(index, this.key('index'));
          done({ anchor, index });
        }, guard);
      }, () => { committed = true; });
      const observed = await this.readSnapshot(db);
      if (!equalEnvelope(expected.anchor, observed.anchorEnvelope) || !equalEnvelope(expected.index, observed.indexEnvelope)) recoveryFail('readback');
    }, () => committed);
  }
  async assertCapacity(): Promise<void> {
    await this.locked(false, async db => {
      if ((await this.readSnapshot(db)).index.entries.length >= MAX_RECOVERY_ENTRIES) recoveryFail('capacity');
    });
  }
  /** Call only after the private host consumes a genuine same-actor descriptor capability. */
  async registerPending(descriptor: string): Promise<NativeRecoveryLocator> {
    validateRecoveryDescriptor(descriptor);
    const id = nativeRecoveryLocatorId(descriptor), digest = recoveryDigest(encoder.encode(descriptor));
    return this.mutate(id, snapshot => {
      if (snapshot.locators.has(id)) return recoveryFail('duplicate', 'Conflict');
      if (snapshot.index.entries.length >= MAX_RECOVERY_ENTRIES) return recoveryFail('capacity');
      return { schema: 1, kind: 'locator', namespace: this.codec.namespace, genesis: snapshot.anchor.genesis,
        id, revision: 1, phase: 'Pending', descriptor, descriptorDigest32: digest, prepared: null };
    });
  }
  /** Call only after consuming a genuine terminal Prepared acknowledgement from the same native actor. */
  async completeReady(id: string, acknowledgement: NativePreparedAcknowledgement): Promise<NativeRecoveryLocator> {
    recoveryHash(id);
    // Copy closed metadata before the first asynchronous boundary.
    const copied = { ...recoveryObject(acknowledgement, ['schema', 'locatorId', 'descriptorDigest32', 'session32',
      'protocolNamespace32', 'graphDigest32', 'msg3Digest32', 'sourceV3Digest32', 'operation32', 'intent32',
      'preparedDigest32', 'checkpointRevision', 'checkpointDigest32']) } as unknown as NativePreparedAcknowledgement;
    return this.mutate(id, snapshot => {
      const current = snapshot.locators.get(id);
      if (!current || current.phase !== 'Pending') return recoveryFail('phase', 'Conflict');
      const prepared = validatePreparedAcknowledgement(copied, current.descriptor);
      return { ...current, phase: 'Ready', revision: 2, prepared };
    });
  }
  private async mutate(id: string, change: (snapshot: Snapshot) => NativeRecoveryLocator): Promise<NativeRecoveryLocator> {
    let committed = false;
    return this.locked(false, async db => {
      const expected = await this.transaction<{ anchor: NativeRecoveryEnvelope; index: NativeRecoveryEnvelope; locator: NativeRecoveryEnvelope }>(db, 'readwrite', (tx, done, guard) => {
        this.snapshot(tx, raw => {
          const snapshot = this.authenticated(raw), value = change(snapshot);
          const locator = this.codec.seal(value);
          const entries = snapshot.index.entries.filter(entry => entry.id !== id).concat({ id,
            descriptorDigest32: value.descriptorDigest32, revision: value.revision,
            envelopeDigest32: nativeRecoveryEnvelopeDigest(locator) }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
          const index = this.codec.seal({ ...snapshot.index, revision: nextRevision(snapshot.index.revision), entries });
          tx.objectStore(LOCATORS).put(locator, this.key(id)); tx.objectStore(AUTHORITY).put(index, this.key('index'));
          done({ anchor: snapshot.anchorEnvelope, index, locator });
        }, guard);
      }, () => { committed = true; });
      const observed = await this.readSnapshot(db), locator = observed.envelopes.get(id);
      if (!locator || !equalEnvelope(expected.anchor, observed.anchorEnvelope) || !equalEnvelope(expected.index, observed.indexEnvelope)
        || !equalEnvelope(expected.locator, locator)) recoveryFail('readback');
      return observed.locators.get(id)!;
    }, () => committed);
  }
  async read(id: string): Promise<NativeRecoveryLocator> {
    recoveryHash(id);
    return this.locked(false, async db => {
      const row = (await this.readSnapshot(db)).locators.get(id);
      if (!row) return recoveryFail('unavailable');
      return row;
    });
  }
  /** Pagination is bound to the exact authenticated index; concurrent mutation refuses rather than skipping rows. */
  async list(cursor: NativeRecoveryPageCursor | null = null, limit = MAX_RECOVERY_PAGE): Promise<NativeRecoveryPage> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_RECOVERY_PAGE) recoveryFail('page');
    if (cursor !== null) {
      recoveryObject(cursor, ['revision', 'indexDigest32', 'after']);
      recoveryRevision(cursor.revision); recoveryHash(cursor.indexDigest32); recoveryHash(cursor.after);
    }
    const captured = cursor === null ? null : { ...cursor };
    return this.locked(false, async db => {
      const snapshot = await this.readSnapshot(db), digest = nativeRecoveryEnvelopeDigest(snapshot.indexEnvelope);
      if (captured && (captured.revision !== snapshot.index.revision || captured.indexDigest32 !== digest)) recoveryFail('page_changed', 'Conflict');
      const offset = captured ? snapshot.index.entries.findIndex(entry => entry.id === captured.after) + 1 : 0;
      if (captured && offset === 0) recoveryFail('page_changed', 'Conflict');
      const selected = snapshot.index.entries.slice(offset, offset + limit);
      const last = selected[selected.length - 1];
      return Object.freeze({ entries: Object.freeze(selected.map(entry => snapshot.locators.get(entry.id)!)),
        next: last && offset + selected.length < snapshot.index.entries.length
          ? Object.freeze({ revision: snapshot.index.revision, indexDigest32: digest, after: last.id }) : null });
    });
  }
}
