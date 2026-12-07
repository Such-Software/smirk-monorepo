/** Foreground maker flow. The original wallet owner constructs this internal coordinator. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { NativeMakerInbox, type NativeMakerInboxSummary } from './native-maker-inbox';
import {makerOfferListenUntil} from './native-maker-relay';
import type { NativeMakerRelayDelivery, NativeMakerRelayListener } from './native-maker-relay';
import type { NativePeerCandidate, OwnedJournalHandle, OwnedMessagingFrame, OwnedSettlementHandle } from './protocol-owner';

export type NativeMakerPublication = 'offer' | 'ack' | 'accept';
export interface NativeMakerCachedFrame {
  readonly wire: Uint8Array;
  readonly eventId: string;
  readonly expires: number;
  readonly semanticDeadline: number;
}
/** Supplied only by the captured wallet Session, never by route state or relay input. */
export interface NativeMakerIo {
  readonly signal: AbortSignal;
  readonly relays: readonly string[];
  assertCurrent(): number;
  publish(stage: NativeMakerPublication, frames: readonly NativeMakerCachedFrame[]): Promise<readonly NativeMakerRelayDelivery[]>;
  listen(onMessage: (wire: Uint8Array) => void, onSubscriptions?: (count:number) => void, until?: number): NativeMakerRelayListener;
  subscribeForegroundSuspension(listener: () => void): () => void;
  suspendForeground(): Promise<void>;
  resumeForeground(): void;
  close(): Promise<void>;
}
export type NativeMakerPhase = 'local' | 'offer-prepared' | 'awaiting-connect' | 'ack-prepared'
  | 'awaiting-bid' | 'leader-prepared' | 'accept-prepared' | 'awaiting-msg3'
  | 'recovery-prepared' | 'settlement-ready' | 'closed';
export interface NativeMakerView {
  readonly phase: NativeMakerPhase;
  readonly busy: boolean;
  readonly listening: boolean;
  readonly foregroundSuspended: boolean;
  readonly offerEvent: string | null;
  readonly offerExpiresAt?: number;
  readonly listenUntil?: number;
  readonly subscribedRelays?: number;
  readonly connects: readonly NativePeerCandidate[];
  readonly bids: readonly NativeMakerInboxSummary[];
  readonly recoveryReplies: readonly NativePeerCandidate[];
  readonly deliveries: readonly Readonly<{ stage: NativeMakerPublication; eventId: string; outcome: 'submitted' | 'unknown' }>[];
  readonly recoveryCatalogEnrolled: boolean;
  readonly settlementStoreEnrolled: boolean;
}
export interface NativeMakerFailureDetail {
  readonly sourceCause: string | null;
  readonly storageKind: 'Refused' | 'Conflict' | 'LeaseLost' | 'ConfirmedNotWritten' | 'OutcomeUnknown' | null;
}
/** Retain closed failure codes without copying error messages, stacks or payloads. */
export function nativeMakerFailureDetail(error: unknown): NativeMakerFailureDetail {
  const own = (value: unknown, key: string): unknown => {
    try { return value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined; }
    catch { return undefined; }
  };
  const causes = new Set(['arguments','wallet','backend','clock','foreground','canceled','password','entropy','capability','artifact','storage','peer','busy',
    'owner','closed','phase','candidate','bounds','operation']);
  const kinds = new Set(['Refused','Conflict','LeaseLost','ConfirmedNotWritten','OutcomeUnknown']);
  const source = own(error, 'cause'), kind = own(own(error, 'storage'), 'kind');
  return Object.freeze({ sourceCause: typeof source === 'string' && causes.has(source) ? source : null,
    storageKind: typeof kind === 'string' && kinds.has(kind) ? kind as NativeMakerFailureDetail['storageKind'] : null });
}
export class NativeMakerCoordinatorRefusal extends Error {
  constructor(readonly cause: 'owner' | 'closed' | 'busy' | 'phase' | 'candidate' | 'bounds' | 'operation' | 'foreground', readonly detail: NativeMakerFailureDetail | null = null) {
    super(`Native maker refused: ${cause}${detail?.sourceCause ? ` (${detail.sourceCause})` : ''}.`);
  }
}
const refuse = (cause: ConstructorParameters<typeof NativeMakerCoordinatorRefusal>[0]): never => {
  throw new NativeMakerCoordinatorRefusal(cause);
};
const digest = (wire: Uint8Array): string => bytesToHex(sha256(wire));
const MAX_FRAME = 72 * 1024;
interface Candidate { readonly receipt: NativePeerCandidate; readonly wire: Uint8Array }

/** No constructor, receive callback or timer performs a protocol transition or sends funds. */
export class NativeMakerCoordinator {
  readonly #owner: OwnedJournalHandle;
  readonly #io: NativeMakerIo;
  readonly #discovery: string;
  readonly #inbox: NativeMakerInbox;
  readonly #connects = new Map<string, Candidate>();
  readonly #replies = new Map<string, Candidate>();
  readonly #cached = new Map<NativeMakerPublication, readonly NativeMakerCachedFrame[]>();
  readonly #deliveries = new Map<string, Readonly<{ stage: NativeMakerPublication; eventId: string; outcome: 'submitted' | 'unknown' }>>();
  readonly #listeners = new Set<(view: NativeMakerView) => void>();
  readonly #operations = new Set<Promise<unknown>>();
  #phase: NativeMakerPhase = 'local';
  #offerEvent: string | null = null;
  #offerExpiresAt: number | undefined;
  #listenUntil: number | undefined;
  #subscribedRelays = 0;
  #peerDeadline: number | undefined;
  #busy = false;
  #receiving = false;
  #emitting = false;
  #catalog = false;
  #store = false;
  #listener: NativeMakerRelayListener | undefined;
  #acquiringListener = false;
  readonly #liveListeners = new Set<NativeMakerRelayListener>();
  readonly #listenerRetirements = new WeakMap<NativeMakerRelayListener, Promise<void>>();
  readonly #queued: Uint8Array[] = [];
  #queuedBytes = 0;
  #cleanupFailed = false;
  #foregroundSuspended = false;
  #suspension: Promise<void> | undefined;
  #foregroundRetired = false;
  #removeForegroundListener: () => void = () => {};
  #settlement: OwnedSettlementHandle | undefined;
  #closing: Promise<void> | undefined;
  readonly #abort = () => { void this.close().catch(() => {}); };

  constructor(owner: OwnedJournalHandle, io: NativeMakerIo, discoveryRecipient: string) {
    const methods = ['prepareOfferOnce', 'answerConnectOnce', 'inspectConnect', 'inspectFollowerMessage',
      'inspectFollowerCandidate', 'inspectLeaderRecovery', 'prepareLeaderOnce', 'materializeLeader',
      'enrollRecoveryCatalog', 'enrollSettlementStore', 'openExistingRecoveryCatalog', 'openExistingSettlementStore',
      'prepareLeaderRecovery', 'prepareMakerSettlement'] as const;
    if (!owner || methods.some(name => typeof owner[name] !== 'function')
      || !/^[0-9a-f]{66}$/.test(discoveryRecipient)) throw new NativeMakerCoordinatorRefusal('owner');
    this.#owner = owner; this.#io = io; this.#discovery = discoveryRecipient;
    this.#inbox = new NativeMakerInbox(owner);
    io.signal.addEventListener('abort', this.#abort, { once: true });
    if (io.signal.aborted) this.#abort();
    else {
      this.#removeForegroundListener = io.subscribeForegroundSuspension(() => {
        void this.suspendForeground().catch(() => { void this.close().catch(() => {}); });
      });
      if (this.#closing) this.#removeForegroundListener();
    }
  }
  #check(): number {
    if (this.#closing || this.#io.signal.aborted) return refuse('closed');
    if (this.#foregroundSuspended) return refuse('foreground');
    const now = this.#io.assertCurrent();
    if (this.#closing || this.#io.signal.aborted || !Number.isSafeInteger(now) || now < 0) return refuse('closed');
    return now;
  }
  #require(...phases: NativeMakerPhase[]): void {
    this.#check(); if (!phases.includes(this.#phase)) refuse('phase');
  }
  #frame(frame: NativeMakerCachedFrame): NativeMakerCachedFrame {
    const now = this.#check();
    if (!(frame.wire instanceof Uint8Array) || !frame.wire.length || frame.wire.length > MAX_FRAME
      || !/^[0-9a-f]{64}$/.test(frame.eventId) || !Number.isSafeInteger(frame.expires)
      || !Number.isSafeInteger(frame.semanticDeadline) || now >= Math.min(frame.expires, frame.semanticDeadline)) return refuse('bounds');
    return Object.freeze({ ...frame, wire: new Uint8Array(frame.wire) });
  }
  #remember(stage: NativeMakerPublication, frames: readonly NativeMakerCachedFrame[]): void {
    if (this.#cached.has(stage) || frames.length !== (stage === 'accept' ? 5 : 1)) return refuse('phase');
    const copies: NativeMakerCachedFrame[] = [];
    try {
      for (const frame of frames) copies.push(this.#frame(frame));
      this.#cached.set(stage, Object.freeze(copies));
    } catch (error) { for (const frame of copies) frame.wire.fill(0); throw error; }
  }
  #message(frame: OwnedMessagingFrame): NativeMakerCachedFrame {
    return { wire: frame.wire, eventId: frame.eventId, expires: frame.transportExpiresAt, semanticDeadline: frame.semanticDeadline };
  }
  #emit(): void {
    if (this.#emitting) return;
    this.#emitting = true;
    try { const view = this.view(); for (const listener of this.#listeners) { try { listener(view); } catch { /* Presentation cannot change the protocol outcome. */ } } }
    finally { this.#emitting = false; }
  }
  #run(operation: (producerStarted: () => void) => Promise<NativeMakerView>): Promise<NativeMakerView>;
  #run(operation: (producerStarted: () => void) => Promise<OwnedSettlementHandle>, result: 'handle'): Promise<OwnedSettlementHandle>;
  #run(operation: (producerStarted: () => void) => Promise<NativeMakerView | OwnedSettlementHandle>, result: 'view' | 'handle' = 'view'): Promise<NativeMakerView | OwnedSettlementHandle> {
    this.#check(); if (this.#busy || this.#receiving || this.#emitting) return Promise.reject(new NativeMakerCoordinatorRefusal('busy'));
    this.#busy = true;
    let invoked = false;
    const pending = Promise.resolve().then(() => {
      this.#check();
      return operation(() => { this.#check(); invoked = true; });
    }).then(value => { this.#check(); return value; }).catch(error => {
      if (invoked) void this.close().catch(() => {});
      throw new NativeMakerCoordinatorRefusal('operation', nativeMakerFailureDetail(error));
    });
    let retirement!: Promise<void>;
    const completed = pending.finally(() => {
      this.#busy = false; this.#drainQueued(); this.#emit();
    }).then(value => {
      // Idle presentation callbacks can revoke custody. Check again before exposing success.
      this.#check(); return result === 'view' ? this.view() : value;
    });
    retirement = completed.then(() => {}, () => {});
    this.#operations.add(retirement);
    void retirement.then(() => { this.#operations.delete(retirement); });
    // Reentrant presentation callbacks can close only after the pending work is owned.
    this.#emit();
    return completed;
  }
  /** Public progress only. Encrypted frames and native handles remain private. */
  view(): NativeMakerView {
    return Object.freeze({ phase: this.#phase, busy: this.#busy, listening: Boolean(this.#listener), foregroundSuspended: this.#foregroundSuspended, offerEvent: this.#offerEvent,
      ...(this.#offerExpiresAt ? {offerExpiresAt:this.#offerExpiresAt} : {}), ...(this.#listener && this.#listenUntil ? {listenUntil:this.#listenUntil} : {}), subscribedRelays:this.#listener ? this.#subscribedRelays : 0,
      connects: Object.freeze([...this.#connects.values()].map(value => value.receipt)),
      bids: this.#closing ? Object.freeze([]) : this.#inbox.summaries(),
      recoveryReplies: Object.freeze([...this.#replies.values()].map(value => value.receipt)),
      deliveries: Object.freeze([...this.#deliveries.values()]), recoveryCatalogEnrolled: this.#catalog, settlementStoreEnrolled: this.#store });
  }
  subscribe(listener: (view: NativeMakerView) => void): () => void {
    this.#check(); this.#listeners.add(listener); return () => { this.#listeners.delete(listener); };
  }
  prepareOffer(): Promise<NativeMakerView> {
    this.#require('local');
    return this.#run(async producerStarted => {
      producerStarted();
      const frame = await this.#owner.prepareOfferOnce!(this.#discovery); this.#check();
      try { this.#remember('offer', [this.#message(frame)]); this.#offerEvent = frame.offerEvent; this.#offerExpiresAt = Math.min(frame.semanticDeadline, frame.transportExpiresAt); this.#phase = 'offer-prepared'; }
      finally { frame.wire.fill(0); }
      return this.view();
    });
  }
  publish(stage: NativeMakerPublication): Promise<NativeMakerView> {
    if (stage === 'offer') this.#require('offer-prepared', 'awaiting-connect');
    else if (stage === 'ack') this.#require('ack-prepared', 'awaiting-bid');
    else if (stage === 'accept') this.#require('accept-prepared', 'awaiting-msg3');
    else return Promise.reject(new NativeMakerCoordinatorRefusal('phase'));
    return this.#run(async () => {
      const frames = this.#cached.get(stage) ?? refuse('phase');
      for (const frame of frames) { const now = this.#check(); if (now >= Math.min(frame.expires, frame.semanticDeadline)) return refuse('bounds'); }
      // The wallet-owned adapter obtains fresh publication approval for these exact cached bytes.
      const result = await this.#io.publish(stage, frames); this.#check();
      if (result.length !== frames.length || result.some((value, index) => value.eventId !== frames[index]!.eventId
        || !['submitted', 'unknown'].includes(value.outcome))) return refuse('operation');
      for (const value of result) this.#deliveries.set(value.eventId, Object.freeze({ stage, eventId: value.eventId, outcome: value.outcome }));
      // An unknown relay acknowledgement can still mean the peer received the message.
      this.#phase = stage === 'offer' ? 'awaiting-connect' : stage === 'ack' ? 'awaiting-bid' : 'awaiting-msg3';
      return this.view();
    });
  }
  #retireListener(listener: NativeMakerRelayListener): Promise<void> {
    const retained = this.#listenerRetirements.get(listener); if (retained) return retained;
    const terminal = Promise.resolve().then(() => listener.close());
    this.#listenerRetirements.set(listener, terminal);
    void terminal.then(() => {}, () => { this.#cleanupFailed = true; }).finally(() => {
      this.#liveListeners.delete(listener);
      if (this.#listener === listener) this.#listener = undefined;
      this.#emit();
    });
    return terminal;
  }
  listen(): NativeMakerView {
    this.#require('awaiting-connect', 'awaiting-bid', 'awaiting-msg3');
    if (this.#listener || this.#acquiringListener || this.#busy || this.#receiving || this.#emitting) return refuse('busy');
    const until = this.#phase === 'awaiting-connect' ? makerOfferListenUntil(this.#offerExpiresAt, this.#check()) : undefined;
    this.#acquiringListener = true;
    let finish!: () => void;
    const acquisition = new Promise<void>(resolve => { finish = resolve; });
    this.#operations.add(acquisition);
    void acquisition.then(() => { this.#operations.delete(acquisition); });
    let listener: NativeMakerRelayListener | undefined;
    try {
      this.#check(); this.#subscribedRelays = 0;
      listener = this.#io.listen(wire => this.#receive(wire), count => {
        if (listener && this.#listener === listener) { this.#subscribedRelays = count; this.#emit(); }
      }, until);
      this.#listenUntil = until;
      this.#liveListeners.add(listener); this.#check(); this.#listener = listener;
      const owned = listener;
      void owned.done.then(() => {}, () => {}).then(() => this.#retireListener(owned)).then(finish, () => { this.#cleanupFailed = true; finish(); });
      this.#emit(); return this.view();
    } catch {
      if (listener) void this.#retireListener(listener).then(finish, () => { this.#cleanupFailed = true; finish(); });
      else finish();
      return refuse('closed');
    } finally { this.#acquiringListener = false; }
  }
  async stopListening(): Promise<NativeMakerView> {
    const listener = this.#listener;
    if (listener) await this.#retireListener(listener);
    this.#emit(); return this.view();
  }
  #drainQueued(): void {
    while (!this.#busy && !this.#closing && !this.#foregroundSuspended && this.#queued.length) {
      const wire = this.#queued.shift()!; this.#queuedBytes -= wire.length;
      try { this.#receive(wire); } finally { wire.fill(0); }
    }
  }
  #receive(wire: Uint8Array): void {
    if (this.#closing || this.#foregroundSuspended || this.#receiving || this.#emitting) return;
    if (this.#busy) {
      try {
        this.#check();
        if (!(wire instanceof Uint8Array) || !wire.length || wire.length > MAX_FRAME
          || this.#queued.length >= 32 || this.#queuedBytes + wire.length > 2 * 1024 * 1024) return;
        const owned = new Uint8Array(wire); this.#queued.push(owned); this.#queuedBytes += owned.length;
      } catch { void this.close().catch(() => {}); }
      return;
    }
    this.#receiving = true;
    try {
      this.#check();
      if (!(wire instanceof Uint8Array) || !wire.length || wire.length > MAX_FRAME) return;
      if (this.#phase === 'awaiting-bid') { this.#inbox.receive(wire); this.#check(); return; }
      const kind = this.#phase === 'awaiting-connect' ? 'connect' : this.#phase === 'awaiting-msg3' ? 'msg3' : undefined;
      if (!kind) return;
      const owned = new Uint8Array(wire); let retained = false;
      try {
        const expected = digest(owned);
        const receipt = kind === 'connect' ? this.#owner.inspectConnect!(owned) : this.#owner.inspectLeaderRecovery!(owned);
        const now = this.#check();
        if (receipt.schema !== 1 || receipt.kind !== kind || receipt.digest32 !== expected
          || !Number.isSafeInteger(receipt.validUntil) || now >= receipt.validUntil || digest(owned) !== expected) return;
        const candidates = kind === 'connect' ? this.#connects : this.#replies;
        if (candidates.has(expected) || candidates.size >= 4) return;
        candidates.set(expected, { wire: owned, receipt: Object.freeze({ ...receipt }) }); retained = true;
      } finally { if (!retained) owned.fill(0); }
    } catch {
      // Unsolicited ciphertext cannot advance the owner. A revoked owner still retires the flow.
      try { this.#check(); } catch { void this.close().catch(() => {}); }
    } finally { this.#receiving = false; this.#emit(); }
  }
  answerConnect(candidate: string): Promise<NativeMakerView> {
    this.#require('awaiting-connect');
    const selected = this.#connects.get(candidate) ?? refuse('candidate');
    return this.#run(async producerStarted => {
      const checked = this.#owner.inspectConnect!(selected.wire); this.#check();
      if (checked.digest32 !== candidate) return refuse('candidate');
      producerStarted();
      const frame = await this.#owner.answerConnectOnce!(selected.wire); this.#check();
      try { this.#remember('ack', [this.#message(frame)]); this.#phase = 'ack-prepared'; }
      finally { frame.wire.fill(0); }
      return this.view();
    });
  }
  verifyBid(parentId28: string): NativeMakerView {
    this.#require('awaiting-bid'); if (this.#busy || this.#receiving || this.#emitting) return refuse('busy');
    this.#receiving = true;
    try { this.#inbox.verify(parentId28); this.#check(); return this.view(); }
    finally { this.#receiving = false; this.#emit(); }
  }
  prepareLeader(parentId28: string): Promise<NativeMakerView> {
    this.#require('awaiting-bid');
    return this.#run(async producerStarted => {
      const bundle = this.#inbox.verifiedBundle(parentId28);
      try { producerStarted(); await this.#owner.prepareLeaderOnce!(bundle.bid, bundle.splits); this.#check(); this.#peerDeadline = bundle.receipt.validUntil; this.#phase = 'leader-prepared'; }
      finally { bundle.bid.fill(0); for (const frame of bundle.splits) frame.fill(0); }
      return this.view();
    });
  }
  openExistingRecoveryCatalog(): Promise<NativeMakerView> {
    this.#require('leader-prepared', 'accept-prepared', 'awaiting-msg3');
    if (this.#catalog) return Promise.reject(new NativeMakerCoordinatorRefusal('phase'));
    return this.#run(async () => { await this.#owner.openExistingRecoveryCatalog!(); this.#check(); this.#catalog = true; return this.view(); });
  }
  enrollRecoveryCatalog(): Promise<NativeMakerView> {
    this.#require('leader-prepared', 'accept-prepared', 'awaiting-msg3');
    if (this.#catalog) return Promise.reject(new NativeMakerCoordinatorRefusal('phase'));
    return this.#run(async () => { await this.#owner.enrollRecoveryCatalog!(); this.#check(); this.#catalog = true; return this.view(); });
  }
  materializeLeader(): Promise<NativeMakerView> {
    this.#require('leader-prepared');
    return this.#run(async producerStarted => {
      producerStarted();
      const result = await this.#owner.materializeLeader!(); this.#check();
      try {
        this.#remember('accept', result.envelopes.map(frame => ({ wire: frame.wire, eventId: frame.eventId,
          expires: frame.expires, semanticDeadline: Math.min(this.#peerDeadline ?? refuse('candidate'), result.validUntil, frame.validUntil) })));
        this.#phase = 'accept-prepared';
      } finally { for (const frame of result.envelopes) frame.wire.fill(0); }
      return this.view();
    });
  }
  prepareRecovery(candidate: string): Promise<NativeMakerView> {
    this.#require('awaiting-msg3'); if (!this.#catalog) return Promise.reject(new NativeMakerCoordinatorRefusal('phase'));
    const selected = this.#replies.get(candidate) ?? refuse('candidate');
    return this.#run(async producerStarted => {
      const checked = this.#owner.inspectLeaderRecovery!(selected.wire); this.#check();
      if (checked.digest32 !== candidate) return refuse('candidate');
      producerStarted();
      await this.#owner.prepareLeaderRecovery!(selected.wire);
      this.#check();
      // MSG3 is the final inbox message. The fee quote drains the session's tracked relay sockets.
      if (this.#listener) await this.#retireListener(this.#listener);
      this.#check();
      this.#phase = 'recovery-prepared';
      return this.view();
    });
  }
  openExistingSettlementStore(): Promise<NativeMakerView> {
    this.#require('recovery-prepared'); if (this.#store) return Promise.reject(new NativeMakerCoordinatorRefusal('phase'));
    return this.#run(async () => { await this.#owner.openExistingSettlementStore!(); this.#check(); this.#store = true; return this.view(); });
  }
  enrollSettlementStore(): Promise<NativeMakerView> {
    this.#require('recovery-prepared'); if (this.#store) return Promise.reject(new NativeMakerCoordinatorRefusal('phase'));
    return this.#run(async () => { await this.#owner.enrollSettlementStore!(); this.#check(); this.#store = true; return this.view(); });
  }
  prepareSettlement(maxWowSweepFeeAtoms: string): Promise<OwnedSettlementHandle> {
    this.#require('recovery-prepared'); if (!this.#store || !this.#catalog) return Promise.reject(new NativeMakerCoordinatorRefusal('phase'));
    return this.#run(async producerStarted => {
      producerStarted();
      const handle = await this.#owner.prepareMakerSettlement!(maxWowSweepFeeAtoms, this.#io.relays);
      this.#settlement = handle; this.#check(); this.#phase = 'settlement-ready'; return handle;
    }, 'handle');
  }
  /** Suspend transport and pending grants, preserving a healthy idle native owner. */
  suspendForeground(): Promise<void> {
    if (this.#closing) return this.#closing;
    if (this.#suspension) return this.#suspension;
    let resolve!: () => void, reject!: (error: unknown) => void;
    this.#foregroundSuspended = true;
    this.#suspension = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    for (const wire of this.#queued) wire.fill(0);
    this.#queued.length = 0; this.#queuedBytes = 0;
    let io: Promise<void>;
    try { io = this.#io.suspendForeground(); }
    catch (error) { reject(error); void this.close().catch(() => {}); return this.#suspension; }
    const listeners = [...this.#liveListeners].map(listener => this.#retireListener(listener));
    const operations = [...this.#operations];
    this.#emit();
    void Promise.allSettled([io, ...listeners, ...operations]).then(results => {
      if (results.some(result => result.status === 'rejected') || this.#cleanupFailed) {
        reject(new NativeMakerCoordinatorRefusal('operation')); void this.close().catch(() => {}); return;
      }
      this.#foregroundRetired = true; resolve(); this.#emit();
    });
    return this.#suspension;
  }
  /** Fresh explicit foreground permission, with no automatic listener or resend. */
  resumeForeground(): NativeMakerView {
    if (this.#closing || this.#io.signal.aborted) return refuse('closed');
    if (!this.#foregroundSuspended || !this.#foregroundRetired || this.#busy || this.#operations.size || this.#liveListeners.size)
      return refuse('busy');
    this.#io.resumeForeground();
    this.#foregroundSuspended = false; this.#suspension = undefined; this.#foregroundRetired = false;
    this.#check(); this.#emit(); this.#check(); return this.view();
  }
  close(): Promise<void> {
    if (this.#closing) return this.#closing;
    let resolve!: () => void, reject!: (cause: unknown) => void;
    this.#closing = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    this.#removeForegroundListener();
    this.#phase = 'closed'; this.#io.signal.removeEventListener('abort', this.#abort);
    this.#inbox.close();
    for (const candidate of [...this.#connects.values(), ...this.#replies.values()]) candidate.wire.fill(0);
    this.#connects.clear(); this.#replies.clear();
    for (const frames of this.#cached.values()) for (const frame of frames) frame.wire.fill(0);
    this.#cached.clear();
    for (const wire of this.#queued) wire.fill(0); this.#queued.length = 0; this.#queuedBytes = 0;
    this.#emit();
    void Promise.allSettled([Promise.resolve().then(() => this.#io.close()), Promise.resolve().then(() => this.#owner.close()),
      ...[...this.#liveListeners].map(listener => this.#retireListener(listener)), ...this.#operations]).then(async results => {
      // A settlement handle can arrive after close began; retirement owns that late handoff.
      try { await this.#settlement?.close(); } catch { throw new NativeMakerCoordinatorRefusal('operation'); }
      this.#listeners.clear();
      const failed = this.#cleanupFailed || results.some(result => result.status === 'rejected');
      if (failed) reject(new NativeMakerCoordinatorRefusal('operation')); else resolve();
    }).catch(() => reject(new NativeMakerCoordinatorRefusal('operation')));
    return this.#closing;
  }
}
