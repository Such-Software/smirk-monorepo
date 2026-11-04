/** Bounded encrypted candidate staging. The coordinator supplies its original native owner. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';
import type { NativePeerCandidate } from './protocol-owner';

interface FollowerMessage {
  readonly kind: 'bid' | 'split';
  readonly frameDigest32: string;
  readonly messageId28: string;
  readonly bidId28: string;
  readonly parentId28: string;
  readonly sequence: null | 1 | 2 | 3 | 4;
  readonly validUntil: number;
}
/** Structural for typing only. A coordinator must supply the actual captured native owner. */
export interface NativeMakerInboxOwner {
  inspectFollowerMessage?(frame: Uint8Array): unknown;
  inspectFollowerCandidate?(bid: Uint8Array, splits: readonly Uint8Array[]): NativePeerCandidate;
}
export interface NativeMakerInboxSummary {
  readonly parentId28: string;
  readonly state: 'incomplete' | 'complete-unverified' | 'conflict' | 'verified';
  readonly hasBid: boolean;
  readonly splitSequences: readonly number[];
  readonly validUntil: number;
}
export interface NativeMakerCandidateBundle {
  readonly bid: Uint8Array;
  readonly splits: readonly Uint8Array[];
  /** Public validation receipt only, never admission or funding authority. */
  readonly receipt: NativePeerCandidate;
}
type Cause = 'closed' | 'busy' | 'owner' | 'bounds' | 'metadata' | 'capacity' | 'missing' | 'conflict' | 'unverified';
export class NativeMakerInboxRefusal extends Error {
  constructor(readonly cause: Cause) { super(`Native maker inbox refused: ${cause}.`); }
}
const refuse = (cause: Cause): never => { throw new NativeMakerInboxRefusal(cause); };
const MAX_FRAME = 72 * 1024, MAX_GROUPS = 4, MAX_MESSAGES = 32, MAX_BYTES = 4 * 1024 * 1024;
const hex = (v: unknown, bytes: number): v is string => typeof v === 'string' && new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(v);
const digest = (wire: Uint8Array) => bytesToHex(sha256(wire));
const now = Date.now.bind(Date);
const candidateDomain = new TextEncoder().encode('Smirk/native-maker/follower-candidate/v1\0');
const future = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > Math.floor(now() / 1000);
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return refuse('metadata');
  const descriptors = Object.getOwnPropertyDescriptors(value), own = Reflect.ownKeys(descriptors);
  if (own.length !== keys.length || own.some(key => typeof key !== 'string' || !keys.includes(key))
    || keys.some(key => !Object.hasOwn(descriptors, key) || !Object.hasOwn(descriptors[key]!, 'value'))) return refuse('metadata');
  const copy: Record<string, unknown> = {};
  for (const key of keys) copy[key] = descriptors[key]!.value;
  return copy;
}
function metadata(value: unknown, expected: string): FollowerMessage {
  const v = record(value, ['kind', 'frameDigest32', 'messageId28', 'bidId28', 'parentId28', 'sequence', 'validUntil']);
  if ((v.kind !== 'bid' && v.kind !== 'split') || v.frameDigest32 !== expected || !hex(v.messageId28, 28)
    || !hex(v.bidId28, 28) || !hex(v.parentId28, 28) || v.bidId28 !== v.parentId28 || !future(v.validUntil)
    || (v.kind === 'bid' ? v.messageId28 !== v.bidId28 || v.sequence !== null
      : !Number.isInteger(v.sequence) || Number(v.sequence) < 1 || Number(v.sequence) > 4)) return refuse('metadata');
  return Object.freeze({ kind: v.kind, frameDigest32: expected, messageId28: v.messageId28,
    bidId28: v.bidId28, parentId28: v.parentId28, sequence: v.sequence, validUntil: v.validUntil }) as FollowerMessage;
}
interface Frame { readonly meta: FollowerMessage; readonly eventId: string; readonly wire: Uint8Array }
interface Group { bid?: Frame; readonly splits: Map<number, Frame>; conflict: boolean; receipt?: NativePeerCandidate }

export class NativeMakerInbox {
  readonly #owner: NativeMakerInboxOwner;
  readonly #inspect: NonNullable<NativeMakerInboxOwner['inspectFollowerMessage']>;
  readonly #candidate: NonNullable<NativeMakerInboxOwner['inspectFollowerCandidate']>;
  readonly #groups = new Map<string, Group>();
  #closed = false;
  #busy = false;
  #bytes = 0;
  #messages = 0;
  constructor(owner: NativeMakerInboxOwner) {
    if (!owner || typeof owner.inspectFollowerMessage !== 'function' || typeof owner.inspectFollowerCandidate !== 'function') throw new NativeMakerInboxRefusal('owner');
    this.#owner = owner; this.#inspect = owner.inspectFollowerMessage; this.#candidate = owner.inspectFollowerCandidate;
  }
  #live(): void { if (this.#closed) refuse('closed'); }
  #enter(): void { this.#live(); if (this.#busy) refuse('busy'); this.#busy = true; }
  #summary(parentId28: string, group: Group): NativeMakerInboxSummary {
    const frames = [...(group.bid ? [group.bid] : []), ...group.splits.values()];
    const complete = Boolean(group.bid) && group.splits.size === 4;
    return Object.freeze({ parentId28, state: group.conflict ? 'conflict'
      : complete ? group.receipt && future(group.receipt.validUntil) ? 'verified' : 'complete-unverified' : 'incomplete',
    hasBid: Boolean(group.bid), splitSequences: Object.freeze([...group.splits.keys()].sort()),
    validUntil: Math.min(...frames.map(frame => frame.meta.validUntil)) });
  }
  summaries(): readonly NativeMakerInboxSummary[] {
    this.#live(); if (this.#busy) return refuse('busy');
    return Object.freeze([...this.#groups].map(([parent, group]) => this.#summary(parent, group)));
  }
  receive(input: Uint8Array): NativeMakerInboxSummary {
    this.#enter(); let owned: Uint8Array | undefined, retained = false;
    try {
      if (!(input instanceof Uint8Array) || input.byteLength === 0 || input.byteLength > MAX_FRAME) return refuse('bounds');
      owned = new Uint8Array(input); const expected = digest(owned);
      // Authentication and exact-wire binding precede JSON inspection, deduplication and grouping.
      const raw = this.#inspect.call(this.#owner, owned); this.#live();
      const meta = metadata(raw, expected);
      if (digest(owned) !== expected) return refuse('metadata');
      let event: unknown;
      try { event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(owned)); }
      catch { return refuse('metadata'); }
      if (!event || typeof event !== 'object' || Array.isArray(event) || !Object.hasOwn(event, 'id')) return refuse('metadata');
      const eventId = Object.getOwnPropertyDescriptor(event, 'id')?.value;
      if (!hex(eventId, 32)) return refuse('metadata');
      const group = this.#groups.get(meta.parentId28);
      const previous = meta.kind === 'bid' ? group?.bid : group?.splits.get(meta.sequence!);
      if (previous) {
        if (previous.eventId !== eventId || previous.meta.messageId28 !== meta.messageId28) {
          group!.conflict = true; delete group!.receipt;
        }
        return this.#summary(meta.parentId28, group!);
      }
      if ((!group && this.#groups.size >= MAX_GROUPS) || this.#messages >= MAX_MESSAGES || this.#bytes + owned.length > MAX_BYTES) return refuse('capacity');
      const next = group ?? { splits: new Map<number, Frame>(), conflict: false };
      const frame = { meta, eventId, wire: owned };
      if (meta.kind === 'bid') next.bid = frame; else next.splits.set(meta.sequence!, frame);
      delete next.receipt; this.#groups.set(meta.parentId28, next); this.#messages++; this.#bytes += owned.length; retained = true;
      return this.#summary(meta.parentId28, next);
    } finally { if (!retained) owned?.fill(0); this.#busy = false; }
  }
  #group(parent: string): Group {
    if (!hex(parent, 28)) return refuse('metadata');
    const group = this.#groups.get(parent); if (!group || !group.bid || group.splits.size !== 4) return refuse('missing');
    if (group.conflict) return refuse('conflict');
    return group;
  }
  #verify(group: Group): NativePeerCandidate {
    const bid = new Uint8Array(group.bid!.wire), splits = [1, 2, 3, 4].map(sequence => new Uint8Array(group.splits.get(sequence)!.wire));
    const expected = bytesToHex(sha256(concatBytes(candidateDomain, sha256(bid), ...splits.map(frame => sha256(frame)))));
    const until = Math.min(group.bid!.meta.validUntil, ...[...group.splits.values()].map(frame => frame.meta.validUntil));
    try {
      const raw = this.#candidate.call(this.#owner, bid, splits); this.#live();
      if (bytesToHex(sha256(concatBytes(candidateDomain, sha256(bid), ...splits.map(frame => sha256(frame))))) !== expected) return refuse('metadata');
      const v = record(raw, ['schema', 'kind', 'digest32', 'validUntil']);
      if (v.schema !== 1 || v.kind !== 'bid' || v.digest32 !== expected || !future(v.validUntil) || v.validUntil > until) return refuse('metadata');
      const receipt: NativePeerCandidate = Object.freeze({ schema: 1, kind: 'bid', digest32: expected, validUntil: v.validUntil });
      group.receipt = receipt; return receipt;
    } finally { bid.fill(0); for (const part of splits) part.fill(0); }
  }
  verify(parentId28: string): NativePeerCandidate {
    this.#enter(); try { return this.#verify(this.#group(parentId28)); } finally { this.#busy = false; }
  }
  /** Trusted coordinator only. Revalidates the full candidate before copying encrypted frames. */
  verifiedBundle(parentId28: string): NativeMakerCandidateBundle {
    this.#enter();
    try {
      const group = this.#group(parentId28); if (!group.receipt) return refuse('unverified');
      const receipt = this.#verify(group);
      const bid = new Uint8Array(group.bid!.wire), splits = [1, 2, 3, 4].map(sequence => new Uint8Array(group.splits.get(sequence)!.wire));
      if (!future(receipt.validUntil)) { bid.fill(0); for (const part of splits) part.fill(0); return refuse('metadata'); }
      return Object.freeze({ bid, splits: Object.freeze(splits), receipt });
    } finally { this.#busy = false; }
  }
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const group of this.#groups.values()) {
      group.bid?.wire.fill(0); for (const frame of group.splits.values()) frame.wire.fill(0);
      group.splits.clear(); delete group.bid; delete group.receipt;
    }
    this.#groups.clear(); this.#bytes = 0; this.#messages = 0;
  }
}
