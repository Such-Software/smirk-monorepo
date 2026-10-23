import { bytesToHex } from '@noble/hashes/utils';
import {
  GRIN_SESSION_DB, GrinSessionRefusal, grinSessionDigest, grinSessionOriginalDigest,
  validateGrinSessionRef, validateGrinSessionRecord, grinSessionSummary,
  type GrinSessionCodec, type GrinSessionEnvelope, type GrinSessionOriginal,
  type GrinSessionRecord, type GrinSessionRef, type GrinSessionSigned,
  type GrinSubmission, type GrinResponderPreparation, type GrinSessionReply, type GrinSessionSummary,
} from './grin-session';

const RECORDS = 'records';
type Initial = { slateId: string; flow: 'send' | 'invoice'; original: GrinSessionOriginal; legacy?: true };
type Mutation = (current: GrinSessionRecord | null) => { record: GrinSessionRecord; write: boolean };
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
      try { request = indexedDB.open(GRIN_SESSION_DB, 1); }
      catch { reject(new GrinSessionRefusal('storage')); return; }
      let failure: unknown;
      request.onupgradeneeded = () => {
        try {
          this.current();
          if (request.result.objectStoreNames.length !== 0) throw new GrinSessionRefusal('schema');
          request.result.createObjectStore(RECORDS);
        } catch (error) { failure = error; request.transaction?.abort(); }
      };
      request.onerror = () => reject(failure ?? new GrinSessionRefusal('storage'));
      request.onblocked = () => { /* The open is not terminal; late completion still owns cleanup. */ };
      request.onsuccess = () => {
        const db = request.result;
        try {
          this.current();
          if (db.version !== 1 || db.objectStoreNames.length !== 1 || !db.objectStoreNames.contains(RECORDS))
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
  private transact<T>(db: IDBDatabase, mode: IDBTransactionMode, body: (store: IDBObjectStore, done: (value: T) => void, guard: (action: () => void) => () => void) => void, committed?: () => void): Promise<T> {
    this.current();
    return new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try { tx = db.transaction(RECORDS, mode, { durability: 'strict' }); }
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
      request.onsuccess = guard(() => done(request.result === undefined ? null : request.result as GrinSessionEnvelope));
    });
  }
  private async mutate(ref: GrinSessionRef, mutation: Mutation): Promise<GrinSessionRecord> {
    let writeCommitted = false;
    try { return await this.locked(ref, async db => {
      const committed = await this.transact<{ record: GrinSessionRecord; envelope: GrinSessionEnvelope }>(db, 'readwrite', (store, done, guard) => {
        const request = store.get([ref.namespace, ref.slateId]);
        request.onsuccess = guard(() => {
          const prior = request.result === undefined ? null : this.codec.open(request.result as GrinSessionEnvelope);
          const change = mutation(prior);
          const record = validateGrinSessionRecord(change.record, this.codec.namespace);
          if (record.slateId !== ref.slateId) throw new GrinSessionRefusal('schema');
          const envelope = change.write ? this.codec.seal(record) : request.result as GrinSessionEnvelope;
          if (change.write) store.put(envelope, [ref.namespace, ref.slateId]);
          done({ record, envelope });
        });
      }, () => { writeCommitted = true; });
      try {
        const readback = await this.readEnvelope(db, ref);
        if (!readback) throw new GrinSessionRefusal('storage');
        const record = this.codec.open(readback);
        if (!equalEnvelope(committed.envelope, readback)) throw new GrinSessionRefusal('revision');
        return record;
      } catch (error) {
        throw new GrinSessionRefusal('outcome_unknown', error instanceof GrinSessionRefusal ? error.cause : 'storage');
      }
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
      if (current.phase !== 'responder_prepared') throw new GrinSessionRefusal('phase');
      return { record: { ...next(current, revision), phase: 'reply_committed', reply: frozen }, write: true };
    });
  }
  async markExposed(ref: GrinSessionRef, revision: number): Promise<GrinSessionRecord> {
    return await this.mutate(ref, current => {
      if (!current || !['awaiting_response', 'reply_committed'].includes(current.phase)) throw new GrinSessionRefusal('phase');
      if (current.exposed) return { record: current, write: false };
      return { record: { ...next(current, revision), exposed: true }, write: true };
    });
  }
  async cancelBeforeExposure(ref: GrinSessionRef, revision: number): Promise<GrinSessionRecord> {
    return await this.mutate(ref, current => {
      if (!current || (current.role === 'responder' && current.exposed) || !['awaiting_response', 'responder_prepared'].includes(current.phase))
        throw new GrinSessionRefusal('phase');
      return { record: { ...next(current, revision), phase: 'cancelled' }, write: true };
    });
  }
  /**
   * Recover input holds from every authenticated owner-history record. The bound
   * counts all owner records, including cancelled and nonholding records; this
   * method neither pages a partial result nor prunes history.
   */
  async listSelectionHolds(limit = 256): Promise<readonly { sessionRef: GrinSessionRef; spentCommits: readonly string[] }[]> {
    this.current();
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 256) throw new GrinSessionRefusal('arguments');
    const ref = { namespace: this.codec.namespace, slateId: '00000000-0000-0000-0000-000000000000' };
    return await this.locked(ref, db => this.transact(db, 'readonly', (store, done, guard) => {
      const holds: { sessionRef: GrinSessionRef; spentCommits: string[] }[] = [];
      let visited = 0;
      // The prefix range includes every suffix type, so malformed keys within
      // this namespace refuse rather than hiding beyond the valid UUID range.
      const request = store.openCursor(IDBKeyRange.bound([ref.namespace], [ref.namespace + '\0'], false, true));
      request.onsuccess = guard(() => {
        const cursor = request.result;
        if (!cursor) { done(holds); return; }
        const key = cursor.key;
        if (!Array.isArray(key) || key.length !== 2 || key[0] !== ref.namespace)
          throw new GrinSessionRefusal('schema');
        const sessionRef = validateGrinSessionRef({ namespace: key[0], slateId: key[1] }, ref.namespace);
        const record = validateGrinSessionRecord(this.codec.open(cursor.value as GrinSessionEnvelope), ref.namespace);
        if (record.slateId !== sessionRef.slateId) throw new GrinSessionRefusal('schema');
        if (++visited > limit) {
          const error = new GrinSessionRefusal('capacity');
          error.message = `Grin exchange: owner history exceeds the ${limit}-record selection-hold enumeration bound`;
          throw error;
        }
        const inputs: unknown = JSON.parse(record.original.inputsJson);
        if (!Array.isArray(inputs)) throw new GrinSessionRefusal('schema');
        const spentCommits: string[] = [], seen = new Set<string>();
        for (const input of inputs) {
          if (!input || typeof input !== 'object' || Array.isArray(input)
            || typeof input.commitment_hex !== 'string' || !/^[0-9a-f]{66}$/.test(input.commitment_hex)
            || seen.has(input.commitment_hex) || !Number.isSafeInteger(input.amount) || input.amount <= 0
            || (Object.hasOwn(input, 'is_coinbase') && typeof input.is_coinbase !== 'boolean') || !Array.isArray(input.path) || input.path.length !== 4
            || input.path.some((index: unknown) => !Number.isSafeInteger(index) || Number(index) < 0 || Number(index) > 0xffffffff))
            throw new GrinSessionRefusal('schema');
          seen.add(input.commitment_hex); spentCommits.push(input.commitment_hex);
        }
        const selectionRequired = record.phase !== 'cancelled'
          && ((record.role === 'initiator' && record.flow === 'send')
            || (record.role === 'responder' && record.flow === 'invoice'));
        if (selectionRequired) {
          if (spentCommits.length === 0) throw new GrinSessionRefusal('schema');
          holds.push({ sessionRef, spentCommits });
        }
        cursor.continue();
      });
    }));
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
      if (current.phase !== 'awaiting_response') throw new GrinSessionRefusal('phase');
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
      if (current.phase !== 'response_bound') throw new GrinSessionRefusal('phase');
      return { record: { ...next(current, expectedRevision), phase: 'signed', signed: frozen }, write: true };
    });
  }
  async beginSubmission(ref: GrinSessionRef, expectedRevision: number, capturedBackend: Pick<GrinSubmission, 'backendUrl' | 'apiStyle'>): Promise<{ record: GrinSessionRecord; createdIntent: boolean }> {
    const backend = structuredClone(capturedBackend);
    let createdIntent = false;
    const record = await this.mutate(ref, current => {
      if (!current) throw new GrinSessionRefusal('storage');
      if (current.submission) {
        if (current.submission.backendUrl !== backend.backendUrl || current.submission.apiStyle !== backend.apiStyle)
          throw new GrinSessionRefusal('response_changed');
        return { record: current, write: false };
      }
      if (current.phase !== 'signed') throw new GrinSessionRefusal('phase');
      const nonce = crypto.getRandomValues(new Uint8Array(32));
      createdIntent = true;
      try { return { record: { ...next(current, expectedRevision), phase: 'submission_intent', submission: { ...backend, attemptId: bytesToHex(nonce) } }, write: true }; }
      finally { nonce.fill(0); }
    });
    return { record, createdIntent };
  }
  /** A fresh user action may retry only the exact durable transaction. */
  async beginExactRetry(ref: GrinSessionRef, revision: number, capturedBackend: Pick<GrinSubmission, 'backendUrl' | 'apiStyle'>): Promise<{ record: GrinSessionRecord; createdIntent: boolean }> {
    const backend = structuredClone(capturedBackend);
    let createdIntent = false;
    const record = await this.mutate(ref, current => {
      if (!current?.signed || !current.submission) throw new GrinSessionRefusal('phase');
      if (current.phase === 'submission_intent') return { record: current, write: false };
      if (current.phase !== 'submission_unknown') throw new GrinSessionRefusal('phase');
      const nonce = crypto.getRandomValues(new Uint8Array(32));
      try {
        createdIntent = true;
        return { record: { ...next(current, revision), phase: 'submission_intent', submission: {
          ...backend, attemptId: bytesToHex(nonce),
        } }, write: true };
      } finally { nonce.fill(0); }
    });
    return { record, createdIntent };
  }
  async recordSubmissionResult(ref: GrinSessionRef, attemptId: string, result: 'submitted' | 'submission_unknown'): Promise<GrinSessionRecord> {
    if (result !== 'submitted' && result !== 'submission_unknown') throw new GrinSessionRefusal('arguments');
    return await this.mutate(ref, current => {
      if (!current?.submission || current.submission.attemptId !== attemptId) throw new GrinSessionRefusal('phase');
      if (current.phase === 'submitted' || current.phase === result) return { record: current, write: false };
      if (current.phase !== 'submission_intent' && current.phase !== 'submission_unknown') throw new GrinSessionRefusal('phase');
      return { record: { ...next(current, current.revision), phase: result }, write: true };
    });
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
