import { bytesToHex } from '@noble/hashes/utils';
import {
  GRIN_SESSION_DB, GRIN_SESSION_DB_VERSION, MAX_GRIN_ACTIVE_RESERVATIONS, MAX_GRIN_RESERVATION_INPUTS,
  grinReservationProjection, grinObservationRetires, grinReservationCapacity, validateGrinAuthority, validateGrinObservation,
  type GrinReservationAuthority, type GrinReservationEntry, type GrinReservationObservation, GrinSessionRefusal, grinSessionDigest, grinSessionOriginalDigest,
  validateGrinSessionRef, validateGrinSessionRecord, grinSessionSummary,
  type GrinSessionCodec, type GrinSessionEnvelope, type GrinSessionOriginal,
  type GrinSessionRecord, type GrinSessionRef, type GrinSessionSigned,
  type GrinSubmission, type GrinResponderPreparation, type GrinSessionReply, type GrinSessionSummary,
} from './grin-session';

const RECORDS = 'records';
const AUTHORITY = 'reservation_authority';
const AUTHORITY_REF = '00000000-0000-0000-0000-000000000000';
type Initial = { slateId: string; flow: 'send' | 'invoice'; original: GrinSessionOriginal; legacy?: true };
type Mutation = (current: GrinSessionRecord | null) => { record: GrinSessionRecord; write: boolean };
type RecoveryTransition =
  | { kind: 'expose'; revision: number }
  | { kind: 'beginSubmission' | 'exactRetry'; revision: number; backend: Pick<GrinSubmission, 'backendUrl' | 'apiStyle'> }
  | { kind: 'submissionResult'; attemptId: string; result: 'submitted' | 'submission_unknown' };
type RecoveryChange = { record: GrinSessionRecord; write: boolean; createdIntent: boolean };
function equalEnvelope(a: GrinSessionEnvelope, b: GrinSessionEnvelope): boolean {
  return a.schema === b.schema && a.namespace === b.namespace && a.slateId === b.slateId
    && a.genesis === b.genesis && a.revision === b.revision
    && a.ciphertext.length === b.ciphertext.length && a.ciphertext.every((v, i) => v === b.ciphertext[i]);
}
function next(current: GrinSessionRecord, expectedRevision: number): GrinSessionRecord {
  if (current.revision !== expectedRevision || !Number.isSafeInteger(expectedRevision) || expectedRevision >= Number.MAX_SAFE_INTEGER)
    throw new GrinSessionRefusal('revision');
  return { ...current, revision: current.revision + 1 };
}

/** Local CAS and locking do not establish freshness after a restored profile. */
export class GrinSessionStore {
  private closed = false;
  private readonly transactions = new Set<IDBTransaction>();
  private readonly connections = new Set<IDBDatabase>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly revoked = () => { void this.close(); };

  constructor(private readonly codec: GrinSessionCodec) {
    codec.assertCurrent();
    codec.signal.addEventListener('abort', this.revoked, { once: true });
  }
  private current(): void {
    if (this.closed) throw new GrinSessionRefusal('closed');
    this.codec.assertCurrent();
  }
  private async open(): Promise<IDBDatabase> {
    this.current();
    if (typeof indexedDB === 'undefined') throw new GrinSessionRefusal('unsupported');
    return await new Promise((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try { request = indexedDB.open(GRIN_SESSION_DB, GRIN_SESSION_DB_VERSION); }
      catch { reject(new GrinSessionRefusal('storage')); return; }
      let failure: unknown;
      request.onupgradeneeded = () => {
        try {
          this.current();
          const db = request.result;
          if (db.objectStoreNames.length === 0) db.createObjectStore(RECORDS);
          else if (db.objectStoreNames.length !== 1 || !db.objectStoreNames.contains(RECORDS)) throw new GrinSessionRefusal('schema');
          db.createObjectStore(AUTHORITY);
        } catch (error) { failure = error; request.transaction?.abort(); }
      };
      request.onerror = () => reject(failure ?? new GrinSessionRefusal('storage'));
      request.onblocked = () => { /* The open is not terminal; late completion still owns cleanup. */ };
      request.onsuccess = () => {
        const db = request.result;
        try {
          this.current();
          if (db.version !== GRIN_SESSION_DB_VERSION || db.objectStoreNames.length !== 2 || !db.objectStoreNames.contains(RECORDS) || !db.objectStoreNames.contains(AUTHORITY))
            throw new GrinSessionRefusal('schema');
          this.connections.add(db);
          db.onversionchange = () => { void this.close(); };
          db.onclose = () => { this.connections.delete(db); void this.close(); };
          resolve(db);
        } catch (error) { db.close(); reject(error); }
      };
    });
  }
  private async locked<T>(ref: GrinSessionRef, work: (db: IDBDatabase) => Promise<T>): Promise<T> {
    this.current(); validateGrinSessionRef(ref, this.codec.namespace);
    if (typeof navigator === 'undefined' || !navigator.locks || typeof indexedDB === 'undefined')
      throw new GrinSessionRefusal('unsupported');
    const task = navigator.locks.request(`${GRIN_SESSION_DB}:${ref.namespace}:${ref.slateId}`, { mode: 'exclusive', ifAvailable: true }, async lock => {
      if (!lock) throw new GrinSessionRefusal('busy');
      this.current();
      const db = await this.open();
      try { const result = await work(db); this.current(); return result; }
      finally { this.connections.delete(db); db.close(); }
    });
    this.pending.add(task);
    try { return await task; }
    finally { this.pending.delete(task); }
  }
  private transact<T>(db: IDBDatabase, mode: IDBTransactionMode, body: (store: IDBObjectStore, done: (value: T) => void, guard: (action: () => void) => () => void) => void, committed?: () => void, withAuthority = false): Promise<T> {
    this.current();
    return new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try { tx = db.transaction(withAuthority ? [RECORDS, AUTHORITY] : RECORDS, mode, { durability: 'strict' }); }
      catch { reject(new GrinSessionRefusal('storage')); return; }
      this.transactions.add(tx);
      let value!: T, ready = false, failure: unknown;
      const fail = (error: unknown) => {
        failure ??= error instanceof GrinSessionRefusal ? error : new GrinSessionRefusal('storage');
        try { tx.abort(); } catch { /* A native terminal event retires the operation. */ }
      };
      tx.onabort = () => { this.transactions.delete(tx); reject(failure ?? new GrinSessionRefusal('storage')); };
      tx.onerror = () => { failure ??= new GrinSessionRefusal('storage'); };
      tx.oncomplete = () => {
        this.transactions.delete(tx);
        committed?.();
        try { this.current(); if (failure) throw failure; if (!ready) throw new GrinSessionRefusal('outcome_unknown'); resolve(value); }
        catch (error) { reject(error); }
      };
      try {
        if (mode === 'readwrite' && tx.durability !== 'strict') {
          fail(new GrinSessionRefusal('unsupported'));
          return;
        }
        const store = tx.objectStore(RECORDS);
        const guard = (action: () => void) => () => { try { this.current(); action(); } catch (error) { fail(error); } };
        body(store, result => { value = result; ready = true; }, guard);
      } catch (error) { fail(error); }
    });
  }
  private readEnvelope(db: IDBDatabase, ref: GrinSessionRef): Promise<GrinSessionEnvelope | null> {
    return this.transact(db, 'readonly', (store, done, guard) => {
      const request = store.get([ref.namespace, ref.slateId]);
      request.onsuccess = guard(() => {
        const envelope = request.result === undefined ? null : request.result as GrinSessionEnvelope;
        if (envelope && (envelope.namespace !== ref.namespace || envelope.slateId !== ref.slateId)) throw new GrinSessionRefusal('authentication');
        done(envelope);
      });
    });
  }
  private authorityRef(): GrinSessionRef { return { namespace: this.codec.namespace, slateId: AUTHORITY_REF }; }
  private ownerRange(after?: string | null): IDBKeyRange {
    return IDBKeyRange.bound(after ? [this.codec.namespace, after] : [this.codec.namespace], [this.codec.namespace + '\0'], !!after, true);
  }
  private readAuthority(records: IDBObjectStore, guard: (action: () => void) => () => void,
    done: (manifest: GrinReservationAuthority | null) => void): void {
    const authority = records.transaction.objectStore(AUTHORITY);
    const anchor = authority.get([this.codec.namespace, 'anchor']), manifest = authority.get([this.codec.namespace, 'manifest']);
    let left = 2;
    const read = guard(() => {
      if (--left) return;
      if (anchor.result === undefined && manifest.result === undefined) { done(null); return; }
      if (anchor.result === undefined || manifest.result === undefined) {
        const error = new GrinSessionRefusal('storage');
        error.message = `Grin reservation authority: enrolled owner ${anchor.result === undefined ? 'anchor' : 'manifest'} is missing`;
        throw error;
      }
      const a = this.codec.openAuthority(anchor.result), m = this.codec.openAuthority(manifest.result);
      if (a.kind !== 'anchor' || m.kind !== 'manifest' || a.genesis !== m.genesis) throw new GrinSessionRefusal('authentication');
      done(m);
    });
    anchor.onsuccess = read; manifest.onsuccess = read;
  }
  private newAuthority(records: IDBObjectStore): GrinReservationAuthority {
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    const manifest: GrinReservationAuthority = { schema: 1, namespace: this.codec.namespace, genesis: bytesToHex(nonce),
      revision: 0, kind: 'manifest', state: 'building', cursor: null, entries: [] };
    nonce.fill(0);
    const anchor = { ...manifest, kind: 'anchor' as const };
    records.transaction.objectStore(AUTHORITY).put(this.codec.sealAuthority(anchor), [this.codec.namespace, 'anchor']);
    return manifest;
  }
  private putAuthority(records: IDBObjectStore, manifest: GrinReservationAuthority): void {
    records.transaction.objectStore(AUTHORITY).put(this.codec.sealAuthority(validateGrinAuthority(manifest, this.codec.namespace)), [this.codec.namespace, 'manifest']);
  }
  private advanceAuthority(manifest: GrinReservationAuthority): GrinReservationAuthority {
    if (manifest.revision >= Number.MAX_SAFE_INTEGER) throw new GrinSessionRefusal('revision');
    return { ...manifest, revision: manifest.revision + 1 };
  }
  private entry(record: GrinSessionRecord): GrinReservationEntry {
    return { slateId: record.slateId, genesis: record.genesis, originalDigest: record.originalDigest,
      descriptorDigest: grinReservationProjection(record).digest, inputCount: grinReservationProjection(record).spentCommits.length };
  }
  private assertPriorMembership(manifest: GrinReservationAuthority, ref: GrinSessionRef, record: GrinSessionRecord | null): void {
    if (record && record.slateId !== ref.slateId) throw new GrinSessionRefusal('authentication');
    const entry = manifest.entries.find(entry => entry.slateId === ref.slateId);
    if (!record) {
      if (entry) throw new GrinSessionRefusal('authentication');
      return;
    }
    const required = grinReservationProjection(record).required;
    const visited = manifest.state === 'ready' || (manifest.cursor !== null && ref.slateId <= manifest.cursor);
    if (entry ? !required || JSON.stringify(entry) !== JSON.stringify(this.entry(record)) : required && visited)
      throw new GrinSessionRefusal('authentication');
  }
  private updateMembership(manifest: GrinReservationAuthority, record: GrinSessionRecord): GrinReservationAuthority {
    const entries = manifest.entries.filter(entry => entry.slateId !== record.slateId);
    if (grinReservationProjection(record).required) entries.push(this.entry(record));
    entries.sort((a, b) => a.slateId.localeCompare(b.slateId));
    return validateGrinAuthority({ ...this.advanceAuthority(manifest), entries }, this.codec.namespace);
  }
  private validateMembers(records: IDBObjectStore, manifest: GrinReservationAuthority,
    guard: (action: () => void) => () => void, done: () => void, replacement?: GrinSessionRecord): void {
    let remaining = manifest.entries.length;
    const commits = new Set<string>();
    if (!remaining) { done(); return; }
    for (const entry of manifest.entries) {
      const accept = (record: GrinSessionRecord) => {
        const projection = grinReservationProjection(record);
        if (!projection.required || JSON.stringify(this.entry(record)) !== JSON.stringify(entry)) throw new GrinSessionRefusal('authentication');
        for (const commit of projection.spentCommits) {
          if (commits.has(commit)) throw new GrinSessionRefusal('busy');
          commits.add(commit);
        }
        if (--remaining === 0) done();
      };
      if (replacement?.slateId === entry.slateId) { accept(replacement); continue; }
      const request = records.get([this.codec.namespace, entry.slateId]);
      request.onsuccess = guard(() => {
        if (request.result === undefined) throw new GrinSessionRefusal('storage');
        accept(this.codec.open(request.result));
      });
    }
  }
  /** The owner authority lock precedes every records+authority write. */
  private async initializeAuthority(db: IDBDatabase): Promise<void> {
    const existing = await this.transact<boolean>(db, 'readonly', (records, done, guard) => {
      this.readAuthority(records, guard, manifest => done(manifest?.state === 'ready'));
    }, undefined, true);
    if (existing) return;
    for (;;) {
      const ready = await this.transact<boolean>(db, 'readwrite', (records, done, guard) => {
        this.readAuthority(records, guard, existing => {
          const manifest = existing ?? this.newAuthority(records);
          if (manifest.state === 'ready') { done(true); return; }
          let visited = 0;
          const request = records.openCursor(this.ownerRange(manifest.cursor));
          request.onsuccess = guard(() => {
            const cursor = request.result;
            if (!cursor) {
              this.putAuthority(records, { ...this.advanceAuthority(manifest), state: 'ready' }); done(true); return;
            }
            const key = cursor.key;
            if (!Array.isArray(key) || key.length !== 2 || key[0] !== this.codec.namespace) throw new GrinSessionRefusal('schema');
            const ref = validateGrinSessionRef({ namespace: key[0], slateId: key[1] }, this.codec.namespace);
            const record = this.codec.open(cursor.value);
            if (record.slateId !== ref.slateId) throw new GrinSessionRefusal('authentication');
            const projection = grinReservationProjection(record);
            if (record.reservationRetirement && record.reservationRetirement.authorityGenesis !== manifest.genesis)
              throw new GrinSessionRefusal('authentication');
            if (projection.required) manifest.entries.push(this.entry(record));
            manifest.entries.sort((a, b) => a.slateId.localeCompare(b.slateId));
            manifest.cursor = ref.slateId;
            validateGrinAuthority(manifest, this.codec.namespace);
            if (++visited === 32) { this.putAuthority(records, this.advanceAuthority(manifest)); done(false); }
            else cursor.continue();
          });
        });
      }, undefined, true);
      if (ready) return;
    }
  }
  private async mutate(ref: GrinSessionRef, mutation: Mutation): Promise<GrinSessionRecord> {
    validateGrinSessionRef(ref, this.codec.namespace);
    let writeCommitted = false;
    try { return await this.locked(this.authorityRef(), async db => {
      await this.initializeAuthority(db);
      const committed = await this.transact<{ record: GrinSessionRecord; envelope: GrinSessionEnvelope; manifest: GrinReservationAuthority }>(db, 'readwrite', (records, done, guard) => {
        this.readAuthority(records, guard, manifest => {
          if (!manifest || manifest.state !== 'ready') throw new GrinSessionRefusal('storage');
          const request = records.get([ref.namespace, ref.slateId]);
          request.onsuccess = guard(() => {
            const prior = request.result === undefined ? null : this.codec.open(request.result as GrinSessionEnvelope);
            this.assertPriorMembership(manifest, ref, prior);
            const change = mutation(prior);
            const record = validateGrinSessionRecord(change.record, this.codec.namespace);
            if (record.slateId !== ref.slateId) throw new GrinSessionRefusal('schema');
            const envelope = change.write ? this.codec.seal(record) : request.result as GrinSessionEnvelope;
            const updated = change.write ? this.updateMembership(manifest, record) : manifest;
            this.validateMembers(records, updated, guard, () => {
              if (change.write) { records.put(envelope, [ref.namespace, ref.slateId]); this.putAuthority(records, updated); }
              done({ record, envelope, manifest: updated });
            }, record);
          });
        });
      }, () => { writeCommitted = true; }, true);
      try {
        return await this.transact<GrinSessionRecord>(db, 'readonly', (records, done, guard) => {
          this.readAuthority(records, guard, manifest => {
            if (!manifest || JSON.stringify(manifest) !== JSON.stringify(committed.manifest)) throw new GrinSessionRefusal('revision');
            const request = records.get([ref.namespace, ref.slateId]);
            request.onsuccess = guard(() => {
              if (!request.result || !equalEnvelope(committed.envelope, request.result)) throw new GrinSessionRefusal('revision');
              done(this.codec.open(request.result));
            });
          });
        }, undefined, true);
      } catch (error) { throw new GrinSessionRefusal('outcome_unknown', error instanceof GrinSessionRefusal ? error.cause : 'storage'); }
    }); } catch (error) {
      if (writeCommitted && !(error instanceof GrinSessionRefusal && error.cause === 'outcome_unknown'))
        throw new GrinSessionRefusal('outcome_unknown', error instanceof GrinSessionRefusal ? error.cause : 'storage');
      throw error;
    }
  }
  async create(initial: Initial): Promise<GrinSessionRef> {
    this.current();
    const ref = validateGrinSessionRef({ namespace: this.codec.namespace, slateId: initial.slateId }, this.codec.namespace);
    const original = structuredClone(initial.original), digest = grinSessionOriginalDigest(original);
    const record = await this.mutate(ref, current => {
      if (current) {
        if (current.role !== 'initiator' || current.flow !== initial.flow || current.originalDigest !== digest
          || (initial.legacy && current.phase !== 'legacy_preserved')) throw new GrinSessionRefusal('response_changed');
        return { record: current, write: false };
      }
      const nonce = crypto.getRandomValues(new Uint8Array(32));
      try {
        return { record: { schema: 1, ...ref, genesis: bytesToHex(nonce), revision: 0, flow: initial.flow, role: 'initiator', phase: initial.legacy ? 'legacy_preserved' : 'awaiting_response', original, originalDigest: digest }, write: true };
      } finally { nonce.fill(0); }
    });
    return { namespace: record.namespace, slateId: record.slateId };
  }
  async prepareResponder(initial: Initial, preparation: GrinResponderPreparation): Promise<GrinSessionRef> {
    this.current();
    const ref = validateGrinSessionRef({ namespace: this.codec.namespace, slateId: initial.slateId }, this.codec.namespace);
    const original = structuredClone(initial.original), prepared = structuredClone(preparation);
    const digest = grinSessionOriginalDigest(original);
    const record = await this.mutate(ref, current => {
      if (current) {
        if (current.role !== 'responder' || current.flow !== initial.flow || current.originalDigest !== digest
          || JSON.stringify(current.prepared) !== JSON.stringify(prepared)) throw new GrinSessionRefusal('response_changed');
        return { record: current, write: false };
      }
      const nonce = crypto.getRandomValues(new Uint8Array(32));
      try { return { record: { schema: 1, ...ref, genesis: bytesToHex(nonce), revision: 0,
        flow: initial.flow, role: 'responder', phase: 'responder_prepared', original,
        originalDigest: digest, prepared }, write: true }; }
      finally { nonce.fill(0); }
    });
    return { namespace: record.namespace, slateId: record.slateId };
  }
  async commitReply(ref: GrinSessionRef, revision: number, reply: GrinSessionReply): Promise<GrinSessionRecord> {
    const frozen = structuredClone(reply);
    return await this.mutate(ref, current => {
      if (!current || current.role !== 'responder') throw new GrinSessionRefusal('phase');
      if (current.reply) {
        if (JSON.stringify(current.reply) !== JSON.stringify(frozen)) throw new GrinSessionRefusal('response_changed');
        return { record: current, write: false };
      }
      if (current.reservationRetirement || current.phase !== 'responder_prepared') throw new GrinSessionRefusal('phase');
      return { record: { ...next(current, revision), phase: 'reply_committed', reply: frozen }, write: true };
    });
  }
  async markExposed(ref: GrinSessionRef, revision: number): Promise<GrinSessionRecord> {
    return (await this.recoverNamed(ref, { kind: 'expose', revision })).record;
  }
  /** Closed recovery transitions cannot author or replace protocol material. */
  private recoveryChange(current: GrinSessionRecord, transition: RecoveryTransition): RecoveryChange {
    const unchanged = { record: current, write: false, createdIntent: false };
    if (transition.kind === 'expose') {
      if (!['awaiting_response', 'reply_committed'].includes(current.phase)) throw new GrinSessionRefusal('phase');
      if (current.exposed) return unchanged;
      return { record: { ...next(current, transition.revision), exposed: true }, write: true, createdIntent: false };
    }
    if (transition.kind === 'submissionResult') {
      if (!current.submission || current.submission.attemptId !== transition.attemptId) throw new GrinSessionRefusal('phase');
      if (current.phase === 'submitted' || current.phase === transition.result) return unchanged;
      if (!['submission_intent', 'submission_unknown'].includes(current.phase)) throw new GrinSessionRefusal('phase');
      return { record: { ...next(current, current.revision), phase: transition.result }, write: true, createdIntent: false };
    }
    if (!current.signed) throw new GrinSessionRefusal('phase');
    const backend = transition.backend, saved = current.original.counterparty;
    if ((saved?.backendUrl !== undefined && saved.backendUrl !== backend.backendUrl)
      || (saved?.apiStyle !== undefined && saved.apiStyle !== backend.apiStyle)
      || (current.submission && (current.submission.backendUrl !== backend.backendUrl || current.submission.apiStyle !== backend.apiStyle)))
      throw new GrinSessionRefusal('response_changed');
    if (transition.kind === 'beginSubmission') {
      if (current.submission) return unchanged;
      if (current.phase !== 'signed') throw new GrinSessionRefusal('phase');
    } else {
      if (!current.submission) throw new GrinSessionRefusal('phase');
      if (current.phase === 'submission_intent') return unchanged;
      if (current.phase !== 'submission_unknown') throw new GrinSessionRefusal('phase');
    }
    const updated = next(current, transition.revision), attemptId = crypto.getRandomValues(new Uint8Array(32));
    try { return { record: { ...updated, phase: 'submission_intent', submission: { ...backend, attemptId: bytesToHex(attemptId) } }, write: true, createdIntent: true }; }
    finally { attemptId.fill(0); }
  }
  private async recoverNamed(ref: GrinSessionRef, transition: RecoveryTransition): Promise<{ record: GrinSessionRecord; createdIntent: boolean }> {
    validateGrinSessionRef(ref, this.codec.namespace);
    const requestTransition = structuredClone(transition);
    let committed = false;
    try { return await this.locked(this.authorityRef(), async db => {
      const result = await this.transact<{ change: RecoveryChange; manifest: GrinReservationAuthority }>(db, 'readwrite', (records, done, guard) => {
        this.readAuthority(records, guard, existing => {
          let manifest = existing ?? this.newAuthority(records);
          if (!existing) this.putAuthority(records, manifest);
          const request = records.get([ref.namespace, ref.slateId]);
          request.onsuccess = guard(() => {
            const current = request.result === undefined ? null : this.codec.open(request.result);
            this.assertPriorMembership(manifest, ref, current);
            if (!current) throw new GrinSessionRefusal('storage');
            const change = this.recoveryChange(current, requestTransition);
            const record = validateGrinSessionRecord(change.record, this.codec.namespace);
            const identity = (value: GrinSessionRecord) => [value.namespace, value.slateId, value.genesis, value.flow, value.role,
              value.originalDigest, value.original, value.prepared, value.reply, value.response, value.signed, value.reservationRetirement];
            if (JSON.stringify(identity(record)) !== JSON.stringify(identity(current))
              || grinReservationProjection(record).digest !== grinReservationProjection(current).digest)
              throw new GrinSessionRefusal('authentication');
            if (change.write) {
              manifest = this.advanceAuthority(manifest);
              records.put(this.codec.seal(record), [ref.namespace, ref.slateId]); this.putAuthority(records, manifest);
            }
            done({ change: { ...change, record }, manifest });
          });
        });
      }, () => { committed = true; }, true);
      return await this.transact<{ record: GrinSessionRecord; createdIntent: boolean }>(db, 'readonly', (records, done, guard) => {
        this.readAuthority(records, guard, manifest => {
          if (!manifest || JSON.stringify(manifest) !== JSON.stringify(result.manifest)) throw new GrinSessionRefusal('revision');
          const request = records.get([ref.namespace, ref.slateId]);
          request.onsuccess = guard(() => {
            const record = this.codec.open(request.result);
            if (JSON.stringify(record) !== JSON.stringify(result.change.record)) throw new GrinSessionRefusal('revision');
            done({ record, createdIntent: result.change.createdIntent });
          });
        });
      }, undefined, true);
    }); } catch (error) {
      if (committed) throw new GrinSessionRefusal('outcome_unknown', error instanceof GrinSessionRefusal ? error.cause : 'storage');
      throw error;
    }
  }
  private cancellation(current: GrinSessionRecord, revision: number): { record: GrinSessionRecord; write: boolean } {
    if (!Number.isSafeInteger(revision) || revision < 0) throw new GrinSessionRefusal('revision');
    if (current.phase === 'cancelled') {
      if (revision !== current.revision && revision !== current.revision - 1) throw new GrinSessionRefusal('revision');
      return { record: current, write: false };
    }
    if (current.reservationRetirement || (current.role === 'responder' && current.exposed)
      || !['awaiting_response', 'responder_prepared'].includes(current.phase)) throw new GrinSessionRefusal('phase');
    return { record: { ...next(current, revision), phase: 'cancelled' }, write: true };
  }
  /** Named no-new-nonce cancellation can restart an incomplete migration. */
  async cancelBeforeExposure(ref: GrinSessionRef, revision: number): Promise<GrinSessionRecord> {
    validateGrinSessionRef(ref, this.codec.namespace);
    let committed = false;
    try { return await this.locked(this.authorityRef(), async db => {
      const result = await this.transact<{ record: GrinSessionRecord; manifest: GrinReservationAuthority }>(db, 'readwrite', (records, done, guard) => {
        this.readAuthority(records, guard, existing => {
          let manifest = existing ?? this.newAuthority(records);
          if (!existing) this.putAuthority(records, manifest);
          const request = records.get([ref.namespace, ref.slateId]);
          request.onsuccess = guard(() => {
            const current = request.result === undefined ? null : this.codec.open(request.result);
            this.assertPriorMembership(manifest, ref, current);
            if (!current) throw new GrinSessionRefusal('storage');
            const change = this.cancellation(current, revision);
            const record = validateGrinSessionRecord(change.record, this.codec.namespace);
            if (change.write) {
              manifest = manifest.state === 'ready' ? this.updateMembership(manifest, record)
                : { ...this.advanceAuthority(manifest), cursor: null, entries: [] };
              records.put(this.codec.seal(record), [ref.namespace, ref.slateId]); this.putAuthority(records, manifest);
            }
            done({ record, manifest });
          });
        });
      }, () => { committed = true; }, true);
      return await this.transact<GrinSessionRecord>(db, 'readonly', (records, done, guard) => {
        this.readAuthority(records, guard, manifest => {
          if (!manifest || JSON.stringify(manifest) !== JSON.stringify(result.manifest)) throw new GrinSessionRefusal('revision');
          const request = records.get([ref.namespace, ref.slateId]);
          request.onsuccess = guard(() => {
            const record = this.codec.open(request.result);
            if (JSON.stringify(record) !== JSON.stringify(result.record)) throw new GrinSessionRefusal('revision');
            done(record);
          });
        });
      }, undefined, true);
    }); } catch (error) {
      if (committed) throw new GrinSessionRefusal('outcome_unknown', error instanceof GrinSessionRefusal ? error.cause : 'storage');
      throw error;
    }
  }
  /** Complete active authority only; original history is retained without a total-history cap. */
  async listSelectionHolds(limit = MAX_GRIN_ACTIVE_RESERVATIONS): Promise<readonly { sessionRef: GrinSessionRef; spentCommits: readonly string[] }[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_GRIN_ACTIVE_RESERVATIONS) throw new GrinSessionRefusal('arguments');
    return await this.locked(this.authorityRef(), async db => {
      await this.initializeAuthority(db);
      return await this.transact(db, 'readonly', (records, done, guard) => {
        this.readAuthority(records, guard, manifest => {
          if (!manifest || manifest.state !== 'ready') throw new GrinSessionRefusal('storage');
          if (manifest.entries.length > limit) grinReservationCapacity('active record bound exceeded');
          const holds: { sessionRef: GrinSessionRef; spentCommits: string[] }[] = [], seen = new Set<string>();
          let remaining = manifest.entries.length;
          if (!remaining) { done(holds); return; }
          for (const entry of manifest.entries) {
            const request = records.get([this.codec.namespace, entry.slateId]);
            request.onsuccess = guard(() => {
              if (request.result === undefined) throw new GrinSessionRefusal('storage');
              const record = this.codec.open(request.result), projection = grinReservationProjection(record);
              if (!projection.required || JSON.stringify(this.entry(record)) !== JSON.stringify(entry)) throw new GrinSessionRefusal('authentication');
              for (const commit of projection.spentCommits) {
                if (seen.has(commit)) throw new GrinSessionRefusal('busy');
                seen.add(commit);
                if (seen.size > MAX_GRIN_RESERVATION_INPUTS) grinReservationCapacity('active input commitment bound exceeded');
              }
              holds.push({ sessionRef: { namespace: record.namespace, slateId: record.slateId }, spentCommits: projection.spentCommits });
              if (--remaining === 0) done(holds);
            });
          }
        });
      }, undefined, true);
    });
  }
  /** Observation-only named recovery is available even when migration exceeds capacity. */
  async retireObserved(ref: GrinSessionRef, revision: number, input: GrinReservationObservation): Promise<GrinSessionRecord> {
    validateGrinSessionRef(ref, this.codec.namespace);
    const observation = validateGrinObservation(input);
    let committed = false;
    try { return await this.locked(this.authorityRef(), async db => {
      const result = await this.transact<{ record: GrinSessionRecord; manifest: GrinReservationAuthority }>(db, 'readwrite', (records, done, guard) => {
        this.readAuthority(records, guard, existing => {
          let manifest = existing ?? this.newAuthority(records);
          if (!existing) this.putAuthority(records, manifest);
          const request = records.get([ref.namespace, ref.slateId]);
          request.onsuccess = guard(() => {
            const current = request.result === undefined ? null : this.codec.open(request.result);
            this.assertPriorMembership(manifest, ref, current);
            if (!current) throw new GrinSessionRefusal('storage');
            if (current.reservationRetirement) {
              if (current.reservationRetirement.authorityGenesis !== manifest.genesis) throw new GrinSessionRefusal('authentication');
              done({ record: current, manifest }); return;
            }
            const projection = grinReservationProjection(current);
            if (!projection.required || !grinObservationRetires(current, observation)) throw new GrinSessionRefusal('phase');
            manifest = manifest.state === 'ready' ? this.updateMembership(manifest, { ...current, phase: 'cancelled' })
              : { ...this.advanceAuthority(manifest), cursor: null, entries: [] };
            const record = validateGrinSessionRecord({ ...next(current, revision), reservationRetirement: {
              descriptorDigest: projection.digest, authorityGenesis: manifest.genesis, authorityRevision: manifest.revision, observation,
            } }, this.codec.namespace);
            records.put(this.codec.seal(record), [ref.namespace, ref.slateId]); this.putAuthority(records, manifest);
            done({ record, manifest });
          });
        });
      }, () => { committed = true; }, true);
      return await this.transact<GrinSessionRecord>(db, 'readonly', (records, done, guard) => {
        this.readAuthority(records, guard, manifest => {
          if (!manifest || JSON.stringify(manifest) !== JSON.stringify(result.manifest)) throw new GrinSessionRefusal('revision');
          const request = records.get([ref.namespace, ref.slateId]);
          request.onsuccess = guard(() => {
            const record = this.codec.open(request.result);
            if (JSON.stringify(record) !== JSON.stringify(result.record)) throw new GrinSessionRefusal('revision');
            done(record);
          });
        });
      }, undefined, true);
    }); } catch (error) {
      if (committed) throw new GrinSessionRefusal('outcome_unknown', error instanceof GrinSessionRefusal ? error.cause : 'storage');
      throw error;
    }
  }
  async listSummaries(limit = 20, after?: GrinSessionRef): Promise<GrinSessionSummary[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 32) throw new GrinSessionRefusal('arguments');
    if (after) validateGrinSessionRef(after, this.codec.namespace);
    const ref = { namespace: this.codec.namespace, slateId: '00000000-0000-0000-0000-000000000000' };
    return await this.locked(ref, db => this.transact(db, 'readonly', (store, done, guard) => {
      const summaries: GrinSessionSummary[] = [];
      const request = store.openCursor(IDBKeyRange.bound(after ? [ref.namespace, after.slateId] : [ref.namespace], [ref.namespace, '\uffff'], after !== undefined));
      request.onsuccess = guard(() => {
        const cursor = request.result;
        if (!cursor || summaries.length >= limit) { done(summaries); return; }
        summaries.push(grinSessionSummary(this.codec.open(cursor.value as GrinSessionEnvelope)));
        cursor.continue();
      });
    }));
  }
  async find(ref: GrinSessionRef): Promise<GrinSessionRecord | null> {
    return await this.locked(ref, async db => {
      const envelope = await this.readEnvelope(db, ref);
      return envelope ? this.codec.open(envelope) : null;
    });
  }
  async read(ref: GrinSessionRef): Promise<GrinSessionRecord> {
    return await this.locked(ref, async db => {
      const envelope = await this.readEnvelope(db, ref);
      if (!envelope) throw new GrinSessionRefusal('storage');
      return this.codec.open(envelope);
    });
  }
  /** The controller must complete the Rust validation-only preflight before this call. */
  async bindResponse(ref: GrinSessionRef, expectedRevision: number, validatedSlateJson: string): Promise<GrinSessionRecord> {
    return await this.mutate(ref, current => {
      if (!current) throw new GrinSessionRefusal('storage');
      if (current.response) {
        if (current.response.slateJson !== validatedSlateJson) throw new GrinSessionRefusal('response_changed');
        return { record: current, write: false };
      }
      if (current.reservationRetirement || current.phase !== 'awaiting_response') throw new GrinSessionRefusal('phase');
      return { record: { ...next(current, expectedRevision), phase: 'response_bound', response: { slateJson: validatedSlateJson, digest: grinSessionDigest(validatedSlateJson) } }, write: true };
    });
  }
  async commitSigned(ref: GrinSessionRef, expectedRevision: number, signed: GrinSessionSigned): Promise<GrinSessionRecord> {
    const frozen = structuredClone(signed);
    return await this.mutate(ref, current => {
      if (!current) throw new GrinSessionRefusal('storage');
      if (current.signed) {
        if (current.signed.digest !== frozen.digest || current.signed.txBytesHex !== frozen.txBytesHex || current.signed.responseDigest !== frozen.responseDigest || current.signed.txJson !== frozen.txJson || current.signed.slateJson !== frozen.slateJson || current.signed.kernelExcessHex !== frozen.kernelExcessHex)
          throw new GrinSessionRefusal('response_changed');
        return { record: current, write: false };
      }
      if (current.reservationRetirement || current.phase !== 'response_bound') throw new GrinSessionRefusal('phase');
      return { record: { ...next(current, expectedRevision), phase: 'signed', signed: frozen }, write: true };
    });
  }
  async beginSubmission(ref: GrinSessionRef, expectedRevision: number, capturedBackend: Pick<GrinSubmission, 'backendUrl' | 'apiStyle'>): Promise<{ record: GrinSessionRecord; createdIntent: boolean }> {
    return await this.recoverNamed(ref, { kind: 'beginSubmission', revision: expectedRevision, backend: capturedBackend });
  }
  /** A fresh user action may retry only the exact durable transaction. */
  async beginExactRetry(ref: GrinSessionRef, revision: number, capturedBackend: Pick<GrinSubmission, 'backendUrl' | 'apiStyle'>): Promise<{ record: GrinSessionRecord; createdIntent: boolean }> {
    return await this.recoverNamed(ref, { kind: 'exactRetry', revision, backend: capturedBackend });
  }
  async recordSubmissionResult(ref: GrinSessionRef, attemptId: string, result: 'submitted' | 'submission_unknown'): Promise<GrinSessionRecord> {
    if (result !== 'submitted' && result !== 'submission_unknown') throw new GrinSessionRefusal('arguments');
    return (await this.recoverNamed(ref, { kind: 'submissionResult', attemptId, result })).record;
  }
  async close(): Promise<void> {
    this.closed = true;
    this.codec.signal.removeEventListener('abort', this.revoked);
    for (const tx of this.transactions) { try { tx.abort(); } catch { /* Await the native terminal event. */ } }
    await Promise.allSettled([...this.pending]);
    for (const db of this.connections) db.close();
    this.connections.clear();
  }
}
