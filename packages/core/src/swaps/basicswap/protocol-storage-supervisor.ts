import { bytesToHex } from '@noble/hashes/utils';
import { MAX_PROTOCOL_BYTES, PROTOCOL_DB, ProtocolDatabase, ProtocolStoreError, copyBytes, sameBytes, copySuccessorSnapshot,
  type StorageOperation, type StoreCause, type ProtocolSuccessorSnapshot, type ProtocolOwnedBackupSnapshot } from './protocol-indexeddb';

const DEADLINE_MS = 10_000;
const MAX_OPERATION = (1n << 64n) - 1n;

export interface ProtocolAdmission {
  readonly signal: AbortSignal;
  readonly validUntil: number;
  now(): number;
  assertCurrent(): void;
}

/** Tokens are meaningful only to their issuing supervisor, never by their shape. */
export interface ProtocolGrant { readonly type: 'protocol-grant' }
/** Private identity within one supervisor, not a writer grant or authentication claim. */
export interface ProtocolSuccessorCandidate { readonly type: 'protocol-successor-candidate' }
export interface ProtocolCommitAck {
  readonly epoch: Uint8Array;
  readonly namespace: Uint8Array;
  readonly fence: Uint8Array;
  readonly operation: bigint;
  readonly digest: Uint8Array;
}

function randomToken(): Uint8Array {
  for (let attempt = 0; attempt < 16; attempt++) {
    const token = crypto.getRandomValues(new Uint8Array(32));
    if (token.some(Boolean)) return token;
  }
  throw new ProtocolStoreError('ConfirmedNotWritten', 0n, 'unsupported', 'NotSubmitted');
}

function validOperation(value: unknown): value is bigint {
  return typeof value === 'bigint' && value > 0n && value <= MAX_OPERATION;
}

type Call = StorageOperation & { reject(error: ProtocolStoreError): void };
type WireRequest = {
  schema: 1; epoch: Uint8Array; namespace: Uint8Array; operation: bigint;
  kind: 'create' | 'load' | 'replace' | 'readback'; grant?: string;
  expected?: Uint8Array | null; ciphertext?: Uint8Array;
};

/** Parse a storage-only envelope; unknown fields cannot become another worker method. */
export function parseStorageRequest(value: unknown): WireRequest {
  const v = value as Partial<WireRequest>;
  const invalid = (): never => { throw new ProtocolStoreError('ConfirmedNotWritten', 0n, 'message', 'NotSubmitted'); };
  if (!v || typeof v !== 'object' || v.schema !== 1 || !validOperation(v.operation)
    || !['create', 'load', 'replace', 'readback'].includes(v.kind ?? '')) return invalid();
  const keys = ['schema', 'epoch', 'namespace', 'operation', 'kind'];
  if (v.kind !== 'create') keys.push('grant');
  if (v.kind === 'replace') keys.push('expected', 'ciphertext');
  if (Object.keys(v).sort().join(',') !== keys.sort().join(',')) return invalid();
  if (v.kind !== 'create' && (typeof v.grant !== 'string' || !/^[a-f0-9]{64}$/.test(v.grant))) return invalid();
  const request: WireRequest = { schema: 1, epoch: copyBytes(v.epoch, 32), namespace: copyBytes(v.namespace, 32),
    operation: v.operation, kind: v.kind as WireRequest['kind'] };
  if (v.kind !== 'create') request.grant = v.grant!;
  if (v.kind === 'replace') {
    request.expected = v.expected === null ? null : copyBytes(v.expected, 32);
    request.ciphertext = copyBytes(v.ciphertext, 40, MAX_PROTOCOL_BYTES);
  }
  return request;
}

/** This host object, not a caller Promise or disposable worker, owns the lock and I/O. */
export class ProtocolStorageSupervisor {
  private readonly namespace: Uint8Array;
  private readonly epoch: Uint8Array;
  private readonly database: ProtocolDatabase;
  private readonly grants = new WeakMap<object, Uint8Array>();
  private lastOperation = 0n;
  private lastClock: number;
  private revoked = false;
  private active: Call | undefined;
  private backupActive = false;
  private readonly jobs = new Set<Promise<unknown>>();
  private lockReady: Promise<void> | undefined;
  private lockFinished: Promise<void> | undefined;
  private releaseLock: (() => void) | undefined;
  private ownsLock = false;
  private token: Uint8Array | undefined;
  private role: 'new' | 'author' | 'observer' | 'recovery-candidate' | 'recovery-acquiring' = 'new';
  private recoveryMode = false;
  private successor: { ref: ProtocolSuccessorCandidate; snapshot: ProtocolSuccessorSnapshot; consumed: boolean } | undefined;
  private cleanup: Promise<void> | undefined;
  private terminalObservation: { promise: Promise<void>; resolve(): void; reject(error: unknown): void } | undefined;
  private port: MessagePort | undefined;
  private workerGrant: ProtocolGrant | undefined;
  private workerHandle: string | undefined;
  private readonly cancel = (): void => this.revoke();

  constructor(namespace: Uint8Array, private readonly admission: ProtocolAdmission) {
    this.namespace = copyBytes(namespace, 32);
    this.epoch = randomToken();
    this.lastClock = this.sampleClock(0n);
    this.database = new ProtocolDatabase(this.namespace, () => this.current(), () => this.revoke());
    this.current();
    admission.signal.addEventListener('abort', this.cancel, { once: true });
  }

  /** Copies only, suitable for a synthetic worker handshake. */
  binding(): { epoch: Uint8Array; namespace: Uint8Array } {
    try { this.current(); } catch (error) { this.revoke(); throw error; }
    return { epoch: new Uint8Array(this.epoch), namespace: new Uint8Array(this.namespace) };
  }

  private sampleClock(operation: bigint): number {
    try { return this.admission.now(); }
    catch { throw new ProtocolStoreError('LeaseLost', operation, 'clock'); }
  }

  private current(): void {
    const id = this.active?.id ?? this.lastOperation;
    if (this.revoked || this.admission.signal.aborted) throw new ProtocolStoreError('LeaseLost', id, 'revoked');
    const now = this.sampleClock(id);
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(this.lastClock) || !Number.isSafeInteger(this.admission.validUntil)
      || now < this.lastClock || now >= this.admission.validUntil) throw new ProtocolStoreError('LeaseLost', id, 'clock');
    this.lastClock = now;
    try { this.admission.assertCurrent(); }
    catch { throw new ProtocolStoreError('LeaseLost', id, 'session'); }
    // Admission callbacks can synchronously revoke this host while returning normally.
    if (this.revoked || this.admission.signal.aborted) throw new ProtocolStoreError('LeaseLost', id, 'revoked');
    if (this.recoveryMode) {
      // The trusted host callback can advance the clock while returning normally.
      const after = this.sampleClock(id);
      if (!Number.isSafeInteger(after) || after < this.lastClock || after >= this.admission.validUntil) {
        throw new ProtocolStoreError('LeaseLost', id, 'clock');
      }
      this.lastClock = after;
    }
  }

  private refuse(cause: StoreCause, operation: bigint): ProtocolStoreError {
    return new ProtocolStoreError('ConfirmedNotWritten', operation, cause, 'NotSubmitted');
  }

  private boundError(error: unknown, call: StorageOperation): ProtocolStoreError {
    if (error instanceof ProtocolStoreError) {
      return new ProtocolStoreError(call.submitted && error.kind === 'LeaseLost' ? 'OutcomeUnknown' : error.kind,
        call.id, error.cause, error.notWritten);
    }
    return new ProtocolStoreError(call.submitted ? 'OutcomeUnknown' : 'ConfirmedNotWritten', call.id,
      call.submitted ? 'database' : 'arguments', call.submitted ? undefined : 'NotSubmitted');
  }

  private run<T>(id: bigint, prepare: () => (op: StorageOperation) => Promise<T>): Promise<T> {
    let work: (op: StorageOperation) => Promise<T>;
    try {
      this.current();
      if (!validOperation(id) || id <= this.lastOperation) throw this.refuse('operation', validOperation(id) ? id : 0n);
      if (this.active || this.backupActive) throw this.refuse('busy', id);
      this.lastOperation = id;
      work = prepare(); // Owned inputs are copied before returning the Promise.
    } catch (error) {
      this.revoke();
      return Promise.reject(this.boundError(error, { id: validOperation(id) ? id : 0n, submitted: false }));
    }
    let settled = false;
    let resolve!: (value: T) => void;
    let reject!: (error: ProtocolStoreError) => void;
    const outward = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    const call: Call = { id, submitted: false, reject(error) {
      if (!settled) { settled = true; reject(error); }
    } };
    this.active = call; // Reservation precedes scheduling and is not owned by the caller.
    const timer = setTimeout(() => this.revoke('deadline'), DEADLINE_MS);
    const job = Promise.resolve().then(async () => {
      this.current();
      const result = await work(call);
      this.current();
      if (!settled) {
        settled = true; clearTimeout(timer);
        if (this.active === call) this.active = undefined;
        resolve(result);
      }
    }).catch((error: unknown) => {
      call.reject(this.boundError(error, call));
      this.revoke();
    }).finally(() => {
      clearTimeout(timer);
      if (this.active === call) this.active = undefined;
      this.jobs.delete(job);
    });
    this.jobs.add(job);
    return outward;
  }

  private async lock(): Promise<void> {
    this.current();
    if (!this.lockReady) {
      if (typeof navigator === 'undefined' || !navigator.locks) throw this.refuse('unsupported', this.lastOperation);
      let ready!: () => void;
      let refused!: (error: ProtocolStoreError) => void;
      this.lockReady = new Promise<void>((resolve, reject) => { ready = resolve; refused = reject; });
      // ifAvailable and signal cannot be combined. Revocation is checked inside the callback.
      try { this.lockFinished = navigator.locks.request(`${PROTOCOL_DB}:${bytesToHex(this.namespace)}`,
        { mode: 'exclusive', ifAvailable: true }, async (lock) => {
          try {
            this.current();
            if (!lock) throw new ProtocolStoreError('Conflict', this.lastOperation, 'busy');
            this.ownsLock = true;
            const hold = new Promise<void>((resolve) => { this.releaseLock = resolve; });
            ready();
            await hold;
          } catch (error) {
            refused(error instanceof ProtocolStoreError ? error : this.refuse('unsupported', this.lastOperation));
          } finally { this.ownsLock = false; }
        }).then(() => undefined, () => { refused(this.refuse('unsupported', this.lastOperation)); }); }
      catch { refused(this.refuse('unsupported', this.lastOperation)); }
    }
    await this.lockReady;
    this.current();
    if (!this.ownsLock) throw new ProtocolStoreError('LeaseLost', this.lastOperation, 'fence');
  }

  /** Only the fixed native recovery host uses this lane. No existing observer can promote. */
  beginSuccessor(id: bigint): Promise<ProtocolSuccessorCandidate> {
    return this.run(id, () => {
      if (this.role !== 'new') throw this.refuse('operation', id);
      this.role = 'recovery-candidate'; this.recoveryMode = true;
      return async op => {
        await this.lock(); this.current();
        await this.database.open(false, op); this.current();
        const snapshot = copySuccessorSnapshot(await this.database.snapshotSuccessor(op)); this.current();
        const ref: ProtocolSuccessorCandidate = Object.freeze({ type: 'protocol-successor-candidate' });
        this.successor = { ref, snapshot, consumed: false };
        return ref;
      };
    });
  }

  successorSnapshot(candidate: ProtocolSuccessorCandidate): ProtocolSuccessorSnapshot {
    try {
      this.current();
      if (!this.ownsLock || this.role !== 'recovery-candidate' || !this.successor
        || this.successor.ref !== candidate || this.successor.consumed) throw this.refuse('operation', this.lastOperation);
      return copySuccessorSnapshot(this.successor.snapshot);
    } catch (error) { this.revoke(); throw error; }
  }

  /** Native authenticates all fixed records before the host consumes its exact candidate. */
  acquireSuccessor(candidate: ProtocolSuccessorCandidate, id: bigint): Promise<ProtocolGrant> {
    return this.run(id, () => {
      const snapshot = this.successorSnapshot(candidate);
      this.successor!.consumed = true; this.role = 'recovery-acquiring';
      return async op => {
        this.current();
        // One token is retained before submission. Any failure poisons this owner.
        this.token = randomToken();
        if (sameBytes(this.token, snapshot.predecessorFence)) throw this.refuse('fence', id);
        await this.database.rotateSuccessor(op, snapshot, this.token); this.current();
        await this.database.readbackSuccessor(op, this.token, snapshot); this.current();
        const grant: ProtocolGrant = Object.freeze({ type: 'protocol-grant' });
        this.role = 'author'; this.grants.set(grant, this.token);
        return grant;
      };
    });
  }

  acquireCreate(id: bigint): Promise<ProtocolGrant> {
    return this.run(id, () => {
      if (this.role !== 'new') throw this.refuse('operation', id);
      this.role = 'author';
      return async (op) => {
        await this.lock(); this.current();
        await this.database.open(true, op); this.current();
        this.token = randomToken(); // Retained even if the fence commit acknowledgment is lost.
        await this.database.create(op, this.token); this.current();
        const grant: ProtocolGrant = Object.freeze({ type: 'protocol-grant' });
        this.grants.set(grant, this.token);
        return grant;
      };
    });
  }

  openObservation(id: bigint): Promise<Uint8Array> {
    return this.run(id, () => {
      if (this.role !== 'new') throw this.refuse('operation', id);
      this.role = 'observer';
      return async (op) => {
        await this.lock(); this.current();
        await this.database.open(false, op); this.current();
        const bytes = await this.database.load(op); this.current();
        if (!bytes) throw new ProtocolStoreError('Conflict', id, 'orphan');
        return bytes;
      };
    });
  }

  private owned(grant: ProtocolGrant): Uint8Array {
    this.current();
    const token = typeof grant === 'object' && grant ? this.grants.get(grant) : undefined;
    if (!token || !this.ownsLock || this.role !== 'author') {
      throw new ProtocolStoreError('LeaseLost', this.lastOperation, 'fence');
    }
    return token;
  }

  /** Copy the owned platform fence; the original opaque grant stays with its host. */
  grantBinding(grant: ProtocolGrant): { epoch: Uint8Array; namespace: Uint8Array; fence: Uint8Array } {
    try {
      const token = this.owned(grant);
      return { epoch: new Uint8Array(this.epoch), namespace: new Uint8Array(this.namespace), fence: new Uint8Array(token) };
    } catch (error) { this.revoke(); throw error; }
  }

  checkLive(grant: ProtocolGrant): void {
    try { this.owned(grant); }
    catch (error) { this.revoke(); throw error; }
  }

  /** Check the identity that captured public evidence, without opening the store or renewing its lease. */
  assertPublicReceiptOwner(grant: ProtocolGrant): void {
    if (this.revoked || this.admission.signal.aborted || !this.ownsLock || this.role !== 'author' || !this.grants.has(grant)) {
      throw new ProtocolStoreError('LeaseLost', this.lastOperation, 'revoked');
    }
  }

  /** Internal read under an existing author grant. No native operation counter is consumed. */
  snapshotOwnedForBackup(grant: ProtocolGrant): Promise<ProtocolOwnedBackupSnapshot> {
    let token: Uint8Array;
    try {
      token = new Uint8Array(this.owned(grant));
      if (this.active || this.backupActive) throw this.refuse('busy', this.lastOperation);
      this.backupActive = true;
    } catch (error) { this.revoke(); return Promise.reject(error); }
    const timer = setTimeout(() => this.revoke('deadline'), DEADLINE_MS);
    const job = Promise.resolve().then(async () => {
      this.owned(grant);
      const value = await this.database.snapshotOwnedForBackup(token);
      this.owned(grant);
      return value;
    }).catch(error => { this.revoke(); throw error; }).finally(() => {
      clearTimeout(timer); token.fill(0); this.backupActive = false; this.jobs.delete(job);
    });
    this.jobs.add(job);
    return job;
  }

  loadUnderGrant(grant: ProtocolGrant, id: bigint): Promise<Uint8Array | null> {
    return this.run(id, () => { const token = this.owned(grant); return (op) => this.database.load(op, token); });
  }

  readbackUnderGrant(grant: ProtocolGrant, id: bigint): Promise<Uint8Array> {
    return this.run(id, () => {
      const token = this.owned(grant);
      return async (op) => {
        const bytes = await this.database.load(op, token); this.current();
        if (!bytes) throw new ProtocolStoreError('Conflict', id, 'orphan');
        return bytes;
      };
    });
  }

  compareReplace(grant: ProtocolGrant, id: bigint, expected: Uint8Array | null,
    ciphertext: Uint8Array): Promise<ProtocolCommitAck> {
    return this.run(id, () => {
      const token = this.owned(grant);
      const previous = expected === null ? null : copyBytes(expected, 32);
      const next = copyBytes(ciphertext, 40, MAX_PROTOCOL_BYTES);
      return async (op) => {
        const digest = await this.database.replace(op, token, previous, next); this.current();
        return { epoch: new Uint8Array(this.epoch), namespace: new Uint8Array(this.namespace),
          fence: new Uint8Array(token), operation: id, digest: new Uint8Array(digest) };
      };
    });
  }

  revoke(cause: StoreCause = 'revoked'): void {
    if (!this.revoked) {
      this.revoked = true;
      const call = this.active;
      call?.reject(call.submitted ? new ProtocolStoreError('OutcomeUnknown', call.id, cause)
        : this.refuse(cause, call.id));
      this.database.revoke();
      this.admission.signal.removeEventListener('abort', this.cancel);
      this.port?.close();
    }
    void this.startCleanup().catch(() => { /* Kept by cleanup for an explicit quiescence result. */ });
  }

  private startCleanup(): Promise<void> {
    if (!this.cleanup) {
      this.cleanup = Promise.resolve().then(async () => {
        // Jobs may be awaiting a blocked open. Rejection never removes that obligation.
        await Promise.allSettled([...this.jobs]);
        try { await this.lockReady; } catch { /* No granted lock. */ }
        await this.database.drain();
        let failure: unknown;
        try { await this.database.release({ id: this.lastOperation, submitted: false }, this.token); }
        catch (error) { failure = error; }
        await this.database.drain();
        this.database.close();
        this.releaseLock?.();
        await this.lockFinished;
        if (failure) throw failure;
      });
      void this.cleanup.then(() => this.terminalObservation?.resolve(), error => this.terminalObservation?.reject(error));
    }
    return this.cleanup;
  }

  /** Internal non-revoking observation; only actual cleanup can settle this promise. */
  observeTerminalCleanup(): Promise<void> {
    if (this.cleanup) return this.cleanup;
    if (!this.terminalObservation) {
      let resolve!: () => void; let reject!: (error: unknown) => void;
      const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
      this.terminalObservation = { promise, resolve, reject };
    }
    return this.terminalObservation.promise;
  }

  quiesceAndRelease(): Promise<void> {
    this.revoke();
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([this.startCleanup(), new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new ProtocolStoreError('OutcomeUnknown', this.lastOperation, 'deadline')), DEADLINE_MS);
    })]).finally(() => clearTimeout(timer));
  }

  /** The host calls workerTerminated before terminating its owned worker. No exit is inferred from silence. */
  bindWorker(port: MessagePort): void {
    try { this.current(); } catch (error) { this.revoke(); throw error; }
    if (this.port || !(port instanceof MessagePort)) { this.revoke('message'); throw this.refuse('message', this.lastOperation); }
    this.port = port;
    port.onmessage = (event: MessageEvent<unknown>) => { void this.workerRequest(event.data); };
    port.onmessageerror = () => this.revoke('message');
    port.start();
  }

  workerTerminated(): void { this.revoke('worker'); }

  private async workerRequest(value: unknown): Promise<void> {
    let request: WireRequest | undefined;
    try {
      request = parseStorageRequest(value);
      if (!sameBytes(request.epoch, this.epoch) || !sameBytes(request.namespace, this.namespace)) {
        throw this.refuse('message', request.operation);
      }
      let result: unknown;
      if (request.kind === 'create') {
        this.workerGrant = await this.acquireCreate(request.operation);
        this.current();
        this.workerHandle = bytesToHex(randomToken());
        result = { grant: this.workerHandle };
      } else {
        if (!this.workerGrant || request.grant !== this.workerHandle) throw this.refuse('message', request.operation);
        if (request.kind === 'replace') {
          result = await this.compareReplace(this.workerGrant, request.operation, request.expected!, request.ciphertext!);
        } else if (request.kind === 'readback') result = await this.readbackUnderGrant(this.workerGrant, request.operation);
        else result = await this.loadUnderGrant(this.workerGrant, request.operation);
        this.current();
      }
      this.port?.postMessage({ schema: 1, ...this.binding(), operation: request.operation, result });
    } catch {
      // No reply is evidence of rollback. The worker/session must treat it as unknown.
      this.revoke('message');
    }
  }
}
