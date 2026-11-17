import { readNativeRestartSettlement, assertNativeRestartCurrent, type NativeSettlementRestartRef } from './settlement-restore';
import { claimNativeRestoreSettlement, readNativeRestoreSettlement, assertNativeRestoreCurrent, type NativeSettlementRestoreRef } from './settlement-restore';
import { canonicalJson } from '../../state/session-state';
import { serializeBackupEnvelope } from './settlement-backup';
/** Fixed-purpose IndexedDB storage for encrypted native settlement capsules. */
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from './settlement-backup-format';
import { WalletKeystore, type UnlockedWallet } from '../../keystore';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  SETTLEMENT_DB, MAX_SETTLEMENT_CASES, MAX_SETTLEMENT_CAPSULE,
  SettlementRefusal, settlementFail, settlementHash, settlementRevision,
  settlementDigest, settlementCaseId, settlementNamespace, settlementEnvelopeDigest,
  validateSettlementDescriptor, validateSettlementEnvelope, validateSettlementPolicy,
  type SettlementCodec, type SettlementEnvelope, type SettlementAnchor,
  type SettlementIndex, type SettlementCase,
} from './settlement-record';

const AUTHORITY = 'authority', CASES = 'cases';
const MAX_WALLET_BYTES = 32 * 1024 * 1024;
type Snapshot = { anchor: SettlementAnchor; index: SettlementIndex; indexEnvelope: SettlementEnvelope;
  record: SettlementCase | null; envelope: SettlementEnvelope | null };
const equal = (a: SettlementEnvelope, b: SettlementEnvelope) => settlementEnvelopeDigest(a) === settlementEnvelopeDigest(b);
const increment = (n: number) => settlementRevision(n + 1);

/** Authenticated local metadata only. Ready does not establish funding or settlement. */
export interface SettlementRecoverySummary {
  readonly id: string;
  readonly phase: 'Pending' | 'Ready';
  readonly backendIdentity32: string;
  readonly unsignedLockTxid: string;
  readonly fundingValidUntil: string;
}
export type SettlementRecoverySummaryResult =
  | Readonly<{ state: 'ready'; summaries: readonly Readonly<SettlementRecoverySummary>[] }>
  | Readonly<{ state: 'unknown'; reason: 'unavailable' | 'conflict' | 'corrupt' | 'locked' }>;

/** Internal shell consumer only. The genuine wallet codec is required even for inspection. */
export class SettlementStore {
  private closed = false;
  private closing: Promise<void> | undefined;
  private readonly transactions = new Set<IDBTransaction>();
  private readonly connections = new Set<IDBDatabase>();
  private readonly jobs = new Set<Promise<unknown>>();
  private readonly revoked = () => { void this.close().catch(() => {}); };

  constructor(private readonly wallet: UnlockedWallet, private readonly codec: SettlementCodec) {
    WalletKeystore.assertSettlementCodec(codec, wallet);
    if (settlementNamespace(codec.fingerprint) !== codec.namespace) settlementFail('wallet_identity');
    this.current(); codec.signal.addEventListener('abort', this.revoked, { once: true });
  }
  private current(): void {
    if (this.closed || this.codec.signal.aborted) settlementFail('closed');
    try { this.codec.assertCurrent(); } catch { settlementFail('wallet_changed'); }
    if (this.closed || this.codec.signal.aborted) settlementFail('closed');
  }
  assertCurrent(): void { this.current(); }
  get signal(): AbortSignal { return this.codec.signal; }
  get generation(): number { return this.codec.generation; }
  readBackendSelection() { this.current(); return this.codec.readBackendSelection(); }
  subscribeBackendSelection(listener: () => void): () => void {
    this.current(); return this.codec.subscribeBackendSelection(listener);
  }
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
      try { request = indexedDB.open(SETTLEMENT_DB, 1); }
      catch { reject(new SettlementRefusal('database', 'ConfirmedNotWritten', 'NotSubmitted')); return; }
      let failure: unknown, terminal: Promise<void> = Promise.resolve();
      request.onupgradeneeded = () => {
        const tx = request.transaction;
        if (!tx) { failure = new SettlementRefusal('schema'); return; }
        this.transactions.add(tx);
        terminal = new Promise(done => {
          const retire = () => { this.transactions.delete(tx); done(); };
          tx.addEventListener('complete', retire, { once: true }); tx.addEventListener('abort', retire, { once: true });
        });
        try {
          this.current(); const db = request.result;
          if (!create || db.objectStoreNames.length !== 0) settlementFail('unavailable');
          db.createObjectStore(AUTHORITY); db.createObjectStore(CASES);
        } catch (error) { failure = error; try { tx.abort(); } catch { /* Keep the native upgrade tracked. */ } }
      };
      request.onblocked = () => { /* A blocked native open remains owned until its terminal event. */ };
      request.onerror = () => { void terminal.then(() => reject(failure ?? new SettlementRefusal('database', 'ConfirmedNotWritten', 'NotSubmitted'))); };
      request.onsuccess = () => { const db = request.result; void terminal.then(() => {
        try {
          this.current();
          if (db.version !== 1 || db.objectStoreNames.length !== 2 || !db.objectStoreNames.contains(AUTHORITY)
            || !db.objectStoreNames.contains(CASES)) settlementFail('schema');
          this.connections.add(db); db.onversionchange = () => { void this.close().catch(() => {}); };
          db.onclose = () => { this.connections.delete(db); void this.close().catch(() => {}); }; resolve(db);
        } catch (error) { db.close(); reject(error); }
      }); };
    });
  }
  private async locked<T>(create: boolean, body: (db: IDBDatabase) => Promise<T>, committed = () => false): Promise<T> {
    this.current();
    if (typeof indexedDB === 'undefined' || typeof navigator === 'undefined' || !navigator.locks
      || typeof navigator.locks.request !== 'function' || typeof IDBKeyRange === 'undefined') settlementFail('unsupported');
    const task = navigator.locks.request(`${SETTLEMENT_DB}:${this.codec.namespace}`, { mode: 'exclusive', ifAvailable: true }, async lock => {
      if (!lock) return settlementFail('busy');
      this.current(); const db = await this.open(create);
      try { const value = await body(db); this.current(); return value; }
      finally { this.connections.delete(db); db.close(); }
    });
    this.jobs.add(task);
    try { const value = await task; this.current(); return value; }
    catch (error) {
      if (committed()) throw new SettlementRefusal(error instanceof SettlementRefusal ? error.cause : 'readback', 'OutcomeUnknown');
      if (error instanceof SettlementRefusal) throw error;
      throw new SettlementRefusal('database', 'ConfirmedNotWritten', 'NotSubmitted');
    } finally { this.jobs.delete(task); }
  }
  private transaction<T>(db: IDBDatabase, mode: IDBTransactionMode,
    body: (tx: IDBTransaction, done: (value: T) => void, guard: (action: () => void) => () => void) => void,
    committed = () => undefined): Promise<T> {
    this.current();
    return new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try { tx = db.transaction([AUTHORITY, CASES], mode, { durability: 'strict' }); }
      catch { reject(new SettlementRefusal('database', 'ConfirmedNotWritten', 'NotSubmitted')); return; }
      this.transactions.add(tx);
      let result!: T, ready = false, failure: SettlementRefusal | undefined;
      const abort = (error: unknown) => {
        failure ??= error instanceof SettlementRefusal ? error : new SettlementRefusal('database');
        try { tx.abort(); } catch { /* Invocation does not retire the native transaction. */ }
      };
      tx.onerror = () => { failure ??= new SettlementRefusal(tx.error?.name === 'QuotaExceededError' ? 'quota' : 'database'); };
      tx.onabort = () => {
        this.transactions.delete(tx);
        reject(new SettlementRefusal(failure?.cause ?? 'aborted', failure?.outcome === 'Conflict' ? 'Conflict' : 'ConfirmedNotWritten',
          failure?.outcome === 'Conflict' ? undefined : 'TerminalAbort'));
      };
      tx.oncomplete = () => {
        this.transactions.delete(tx); if (mode === 'readwrite') committed();
        try {
          this.current();
          if (failure || !ready) throw new SettlementRefusal(failure?.cause ?? 'result', mode === 'readwrite' ? 'OutcomeUnknown' : 'Refused');
          resolve(result);
        } catch (error) { reject(error); }
      };
      try {
        if (mode === 'readwrite' && tx.durability !== 'strict') settlementFail('durability');
        for (const name of [AUTHORITY, CASES]) {
          const store = tx.objectStore(name);
          if (store.keyPath !== null || store.autoIncrement || store.indexNames.length !== 0) settlementFail('schema');
        }
        const guard = (action: () => void) => () => { try { this.current(); action(); } catch (error) { abort(error); } };
        body(tx, value => { result = value; ready = true; }, guard);
      } catch (error) { abort(error); }
    });
  }
  private read(tx: IDBTransaction, done: (value: Snapshot | null) => void, guard: (action: () => void) => () => void,
    id?: string, enrollment = false): void {
    const ns = this.codec.namespace, store = tx.objectStore(AUTHORITY);
    const anchor = store.get(`${ns}:anchor`), index = store.get(`${ns}:index`);
    const keys = tx.objectStore(CASES).getAllKeys(IDBKeyRange.bound(`${ns}:`, `${ns};`, false, true), MAX_SETTLEMENT_CASES + 1);
    const record = id ? tx.objectStore(CASES).get(`${ns}:${id}`) : null;
    let pending = record ? 4 : 3;
    const complete = guard(() => {
      if (--pending !== 0) return;
      if (anchor.result === undefined && index.result === undefined && enrollment && keys.result.length === 0) { done(null); return; }
      if (anchor.result === undefined || index.result === undefined) settlementFail('authority_missing');
      const aEnvelope = validateSettlementEnvelope(anchor.result, ns), iEnvelope = validateSettlementEnvelope(index.result, ns);
      const a = this.codec.open(aEnvelope), i = this.codec.open(iEnvelope);
      if (a.kind !== 'anchor' || i.kind !== 'index' || a.genesis !== i.genesis || a.fingerprint !== this.codec.fingerprint)
        settlementFail('authority');
      const expectedKeys = i.entries.map(entry => `${ns}:${entry.id}`);
      if (keys.result.length !== expectedKeys.length || keys.result.some((key, n) => key !== expectedKeys[n])) settlementFail('index_presence');
      if (i.entries.reduce((sum, entry) => sum + entry.byteLength, 0) > MAX_WALLET_BYTES) settlementFail('capacity');
      let value: SettlementCase | null = null, envelope: SettlementEnvelope | null = null;
      if (id) {
        const entry = i.entries.find(entry => entry.id === id);
        if (!!entry !== (record!.result !== undefined)) settlementFail('index_presence');
        if (entry) {
          envelope = validateSettlementEnvelope(record!.result, ns);
          if (envelope.ciphertext.length !== entry.byteLength || settlementEnvelopeDigest(envelope) !== entry.envelopeDigest32)
            settlementFail('index_digest');
          const decoded = this.codec.open(envelope);
          if (decoded.kind !== 'case' || decoded.id !== id || decoded.genesis !== a.genesis) settlementFail('case_identity');
          value = decoded;
        }
      }
      done({ anchor: a, index: i, indexEnvelope: iEnvelope, record: value, envelope });
    });
    anchor.onsuccess = complete; index.onsuccess = complete; keys.onsuccess = complete;
    if (record) record.onsuccess = complete;
  }
  private readSnapshot(db: IDBDatabase, id?: string): Promise<Snapshot> {
    return this.transaction<Snapshot>(db, 'readonly', (tx, done, guard) => {
      this.read(tx, value => { if (!value) settlementFail('authority_missing'); done(value); }, guard, id);
    });
  }
  /** Exact create-only restoration, not enrollment or a new authority anchor. */
  async restoreNativeBackupRows(ref: NativeSettlementRestoreRef): Promise<void> {
    this.current(); const expected = claimNativeRestoreSettlement(ref, this.wallet, this.codec.namespace);
    const envelopes = [expected.anchor, expected.index, ...expected.cases].map(row => {
      const { ciphertextHex, ...header } = row;
      return validateSettlementEnvelope({ ...header, ciphertext: hexToBytes(ciphertextHex) }, this.codec.namespace);
    });
    let committed = false;
    await this.locked(true, async db => {
      await this.transaction<void>(db, 'readwrite', (tx, done, guard) => {
        let left = 2;
        const empty = (request: IDBRequest<number>) => guard(() => {
          if (request.result !== 0) { throw new SettlementRefusal('restore_occupied', 'Conflict'); };
          if (--left) return;
          assertNativeRestoreCurrent(ref);
          for (const row of envelopes) tx.objectStore(row.kind === 'anchor' || row.kind === 'index' ? AUTHORITY : CASES).add(row, `${this.codec.namespace}:${row.id}`);
          done(undefined);
        });
        for (const name of [AUTHORITY, CASES]) { const count = tx.objectStore(name).count(); count.onsuccess = empty(count); }
      }, () => { committed = true; });
    }, () => committed);
    await this.verifyNativeBackupRows(ref);
  }
  async verifyNativeBackupRows(ref: NativeSettlementRestoreRef): Promise<void> {
    const expected = readNativeRestoreSettlement(ref, this.wallet, this.codec.namespace);
    await this.verifyNativeRows(expected, () => assertNativeRestoreCurrent(ref));
  }
  async verifyNativeRestartRows(ref: NativeSettlementRestartRef): Promise<void> {
    const expected = readNativeRestartSettlement(ref, this.wallet, this.codec.namespace);
    await this.verifyNativeRows(expected, () => assertNativeRestartCurrent(ref));
  }
  private async verifyNativeRows(expected: ReturnType<typeof readNativeRestoreSettlement>, current: () => void): Promise<void> {
    await this.locked(false, db => this.transaction<void>(db, 'readonly', (tx, done, guard) => {
      const authority = tx.objectStore(AUTHORITY).count(), rows = tx.objectStore(CASES).count(); let left = 2;
      const complete = guard(() => { if (--left) return; current(); if (authority.result !== 2 || rows.result !== expected.cases.length) { throw new SettlementRefusal('restore_key_set', 'Conflict'); }; done(undefined); });
      authority.onsuccess = complete; rows.onsuccess = complete;
    }));
    const actual = expected.cases.length>1?await this.snapshotCiphertextsForMultiBackup():await this.snapshotCiphertextsForBackup(); current();
    const serialized = { namespace32: this.codec.namespace, anchor: serializeBackupEnvelope(actual.anchor),
      index: serializeBackupEnvelope(actual.index), cases: actual.cases.map(serializeBackupEnvelope) };
    if (canonicalJson(serialized) !== canonicalJson(expected)) { throw new SettlementRefusal('restore_readback', 'OutcomeUnknown'); };
  }
  /** One terminal read authenticates the entire namespace, including authority key presence. */
  async snapshotCiphertextsForBackup(): Promise<Readonly<{ anchor: SettlementEnvelope;
    index: SettlementEnvelope; cases: readonly SettlementEnvelope[] }>> {
    return this.snapshotCiphertextsBounded(1);
  }
  /** Bounded complete V2 ciphertext set; no restore or spending authority. */
  async snapshotCiphertextsForMultiBackup(): Promise<Readonly<{ anchor: SettlementEnvelope;
    index: SettlementEnvelope; cases: readonly SettlementEnvelope[] }>> {
    return this.snapshotCiphertextsBounded(MAX_SETTLEMENT_CASES);
  }
  private async snapshotCiphertextsBounded(maximumCases:number):Promise<Readonly<{ anchor:SettlementEnvelope;
    index:SettlementEnvelope;cases:readonly SettlementEnvelope[] }>> {
    return this.locked(false, db => this.transaction(db, 'readonly', (tx, done, guard) => {
      const ns = this.codec.namespace;
      let authorityDone = false, casesDone = false, bytes = 0;
      const authority = new Map<string, unknown>(), rows = new Map<string, unknown>();
      const complete = () => {
        if (!authorityDone || !casesDone) return;
        if (!authority.has('anchor') || !authority.has('index')) settlementFail('backup_missing_authority');
        if (authority.get('anchor') === undefined || authority.get('index') === undefined) settlementFail('backup_undefined_authority');
        const anchor = validateSettlementEnvelope(authority.get('anchor'), ns);
        const index = validateSettlementEnvelope(authority.get('index'), ns);
        const a = this.codec.open(anchor), i = this.codec.open(index);
        if (a.kind !== 'anchor' || i.kind !== 'index' || a.fingerprint !== this.codec.fingerprint || a.genesis !== i.genesis)
          settlementFail('authority');
        if (rows.size !== i.entries.length || i.entries.reduce((n, row) => n + row.byteLength, 0) > MAX_WALLET_BYTES)
          settlementFail('backup_index');
        const cases = i.entries.map(entry => {
          if (!rows.has(entry.id)) settlementFail('backup_missing_case');
          if (rows.get(entry.id) === undefined) settlementFail('backup_undefined_case');
          const envelope = validateSettlementEnvelope(rows.get(entry.id), ns), value = this.codec.open(envelope);
          if (envelope.id !== entry.id || envelope.ciphertext.length !== entry.byteLength
            || settlementEnvelopeDigest(envelope) !== entry.envelopeDigest32 || value.kind !== 'case'
            || value.id !== entry.id || value.genesis !== a.genesis) settlementFail('backup_index');
          return envelope;
        });
        done(Object.freeze({ anchor, index, cases: Object.freeze(cases) }));
      };
      const range = IDBKeyRange.bound(`${ns}:`, `${ns};`, false, true);
      const read = (name: string, target: Map<string, unknown>, maximum: number, authorityStore: boolean) => {
        const request = tx.objectStore(name).openCursor(range);
        request.onsuccess = guard(() => {
          const row = request.result;
          if (!row) { if (authorityStore) authorityDone = true; else casesDone = true; complete(); return; }
          if (typeof row.key !== 'string' || !row.key.startsWith(`${ns}:`) || target.size >= maximum)
            settlementFail('backup_key_set');
          const id = row.key.slice(ns.length + 1);
          if ((authorityStore ? !['anchor', 'index'].includes(id) : !/^[0-9a-f]{64}$/.test(id)) || target.has(id))
            settlementFail('backup_key_set');
          const raw = row.value;
          if (raw !== undefined) {
            if (!raw || !(raw.ciphertext instanceof Uint8Array)) settlementFail('backup_envelope');
            bytes += raw.ciphertext.byteLength;
            if (bytes > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) settlementFail('backup_capacity');
          }
          if (authorityStore && id === 'index' && raw !== undefined) {
            const decoded = this.codec.open(validateSettlementEnvelope(raw, ns));
            if (decoded.kind !== 'index') settlementFail('backup_index');
            if (decoded.entries.length > maximumCases) settlementFail('backup_additional_case');
          }
          target.set(id, raw); row.continue();
        });
      };
      read(AUTHORITY, authority, 2, true); read(CASES, rows, maximumCases, false);
    }));
  }
  /** Explicit creation only. No observation path creates authority or repairs missing rows. */
  async enroll(): Promise<void> {
    let committed = false;
    await this.locked(true, async db => {
      const expected = await this.transaction<{ anchor: SettlementEnvelope; index: SettlementEnvelope }>(db, 'readwrite', (tx, done, guard) => {
        this.read(tx, current => {
          if (current) settlementFail('already_enrolled');
          const genesis = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
          const header = { schema: 1 as const, namespace: this.codec.namespace, genesis, revision: 1 };
          const anchor = this.codec.seal({ ...header, kind: 'anchor', id: 'anchor', fingerprint: this.codec.fingerprint });
          const index = this.codec.seal({ ...header, kind: 'index', id: 'index', entries: [] });
          const store = tx.objectStore(AUTHORITY);
          store.add(anchor, `${this.codec.namespace}:anchor`); store.add(index, `${this.codec.namespace}:index`); done({ anchor, index });
        }, guard, undefined, true);
      }, () => { committed = true; });
      const snapshot = await this.readSnapshot(db);
      if (snapshot.anchor.genesis !== expected.anchor.genesis || !equal(snapshot.indexEnvelope, expected.index)) settlementFail('readback');
    }, () => committed);
  }
  private async mutate(id: string, change: (snapshot: Snapshot) => SettlementCase): Promise<SettlementCase> {
    let committed = false;
    return this.locked(false, async db => {
      const expected = await this.transaction<SettlementEnvelope>(db, 'readwrite', (tx, done, guard) => {
        this.read(tx, snapshot => {
          if (!snapshot) settlementFail('authority_missing');
          const record = change(snapshot), envelope = this.codec.seal(record);
          const entries = [...snapshot.index.entries.filter(entry => entry.id !== id),
            { id, envelopeDigest32: settlementEnvelopeDigest(envelope), byteLength: envelope.ciphertext.length }].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
          if (entries.length > MAX_SETTLEMENT_CASES || entries.reduce((sum, entry) => sum + entry.byteLength, 0) > MAX_WALLET_BYTES)
            settlementFail('capacity');
          const index = this.codec.seal({ ...snapshot.index, revision: increment(snapshot.index.revision), entries });
          tx.objectStore(CASES).put(envelope, `${this.codec.namespace}:${id}`);
          tx.objectStore(AUTHORITY).put(index, `${this.codec.namespace}:index`); done(envelope);
        }, guard, id);
      }, () => { committed = true; });
      const readback = await this.readSnapshot(db, id);
      if (!readback.record || !readback.envelope || !equal(readback.envelope, expected)) settlementFail('readback');
      return readback.record;
    }, () => committed);
  }
  async registerPending(descriptor: string): Promise<SettlementCase> {
    this.current(); validateSettlementDescriptor(descriptor);
    const id = settlementCaseId(this.codec.namespace, descriptor);
    return this.mutate(id, snapshot => {
      if (snapshot.record) throw new SettlementRefusal('case_exists', 'Conflict');
      return { schema: 1, kind: 'case', namespace: this.codec.namespace, genesis: snapshot.anchor.genesis,
        id, revision: 1, descriptor, phase: 'Pending', capsule: null };
    });
  }
  async compareReplace(id: string, expectedRevision: number, expectedCiphertextDigest32: string | null, ciphertext: Uint8Array): Promise<SettlementCase> {
    this.current(); settlementHash(id); settlementRevision(expectedRevision);
    if (expectedCiphertextDigest32 !== null) settlementHash(expectedCiphertextDigest32);
    if (!(ciphertext instanceof Uint8Array) || ciphertext.length < 40 || ciphertext.length > MAX_SETTLEMENT_CAPSULE)
      return Promise.reject(new SettlementRefusal('capsule_bounds'));
    const retained = new Uint8Array(ciphertext), next = { ciphertextHex: bytesToHex(retained), digest32: settlementDigest(retained) };
    return this.mutate(id, snapshot => {
      const current = snapshot.record;
      if (!current || current.revision !== expectedRevision || (current.capsule?.digest32 ?? null) !== expectedCiphertextDigest32)
        throw new SettlementRefusal('revision', 'Conflict');
      return { ...current, revision: increment(current.revision), phase: 'Ready', capsule: next };
    });
  }
  async readCase(id: string): Promise<SettlementCase> {
    this.current(); settlementHash(id);
    const record = await this.observeCase(id);
    if (!record) settlementFail('case_missing');
    return record;
  }
  /** Null means a positively absent index entry and key under authenticated authority. */
  async observeCase(id: string): Promise<SettlementCase | null> {
    this.current(); settlementHash(id);
    return this.locked(false, async db => (await this.readSnapshot(db, id)).record);
  }
  /** One authenticated readonly snapshot. No capsule or execution authority leaves this method. */
  async readRecoverySummaries(): Promise<SettlementRecoverySummaryResult> {
    try {
      this.current();
      const summaries = await this.locked(false, db => this.transaction<readonly Readonly<SettlementRecoverySummary>[]>(db, 'readonly', (tx, done, guard) => {
        this.read(tx, snapshot => {
          if (!snapshot) settlementFail('authority_missing');
          const entries = snapshot.index.entries, rows: Readonly<SettlementRecoverySummary>[] = [];
          const cursor = tx.objectStore(CASES).openCursor(IDBKeyRange.bound(`${this.codec.namespace}:`, `${this.codec.namespace};`, false, true));
          cursor.onsuccess = guard(() => {
            const row = cursor.result;
            if (!row) {
              if (rows.length !== entries.length) settlementFail('index_presence');
              done(Object.freeze(rows)); return;
            }
            const expected = entries[rows.length];
            if (!expected || row.key !== `${this.codec.namespace}:${expected.id}`) settlementFail('index_presence');
            const envelope = validateSettlementEnvelope(row.value, this.codec.namespace);
            if (envelope.ciphertext.length !== expected.byteLength || settlementEnvelopeDigest(envelope) !== expected.envelopeDigest32)
              settlementFail('index_digest');
            const record = this.codec.open(envelope);
            if (record.kind !== 'case' || record.id !== expected.id || record.genesis !== snapshot.anchor.genesis)
              settlementFail('case_identity');
            const descriptor = validateSettlementDescriptor(record.descriptor), policy = validateSettlementPolicy(descriptor.policyJson);
            rows.push(Object.freeze({ id: record.id, phase: record.phase, backendIdentity32: descriptor.backendIdentity32,
              unsignedLockTxid: descriptor.unsignedLockTxid, fundingValidUntil: policy.fundingValidUntil }));
            row.continue();
          });
        }, guard);
      }));
      this.current(); return Object.freeze({ state: 'ready', summaries });
    } catch (error) {
      // Inspection has no write outcome. A failed read must never become an empty catalog.
      const cause = error instanceof SettlementRefusal ? error.cause : 'database';
      const reason = this.closed || this.codec.signal.aborted || ['closed', 'wallet_changed'].includes(cause) ? 'locked'
        : error instanceof SettlementRefusal && (error.outcome === 'Conflict' || cause === 'busy') ? 'conflict'
        : ['unsupported', 'unavailable', 'authority_missing', 'database', 'aborted', 'quota'].includes(cause) ? 'unavailable' : 'corrupt';
      return Object.freeze({ state: 'unknown', reason });
    }
  }
  /** Discovery returns retained identities only; native decoding supplies trusted progress. */
  async list(): Promise<readonly string[]> {
    this.current(); return this.locked(false, async db => Object.freeze((await this.readSnapshot(db)).index.entries.map(entry => entry.id)));
  }
}
