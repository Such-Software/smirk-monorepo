/** Bounded ACCEPT and split staging under the selected original follower. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import type { NativeFollowerCandidate, NativeFollowerMetadata } from './protocol-owner';

interface LeaderMessage {
  readonly kind: 'accept' | 'split';
  readonly frameDigest32: string;
  readonly messageId28: string;
  readonly bidId28: string;
  readonly parentId28: string;
  readonly sequence: null | 1 | 2 | 3 | 4;
  readonly validUntil: string;
}
/** Structural for typing only. A coordinator must supply the actual captured native owner. */
export interface NativeFollowerInboxOwner {
  observe():NativeFollowerMetadata;
  inspectLeaderMessage?(frame: Uint8Array): unknown;
  inspectAcceptCandidate?(accept: Uint8Array, splits: readonly Uint8Array[]): NativeFollowerCandidate;
}
export interface NativeFollowerInboxSummary {
  readonly parentId28: string;
  readonly state: 'incomplete' | 'complete-unverified' | 'conflict' | 'verified';
  readonly hasAccept: boolean;
  readonly splitSequences: readonly number[];
  readonly validUntil: number;
}
export interface NativeFollowerCandidateBundle {
  readonly accept: Uint8Array;
  readonly splits: readonly Uint8Array[];
  /** Public validation receipt only, never admission or funding authority. */
  readonly receipt: NativeFollowerCandidate;
}
type Cause = 'closed' | 'busy' | 'owner' | 'bounds' | 'metadata' | 'capacity' | 'missing' | 'conflict' | 'unverified';
export class NativeFollowerInboxRefusal extends Error {
  constructor(readonly cause: Cause) { super(`Native follower inbox refused: ${cause}.`); }
}
const refuse = (cause: Cause): never => { throw new NativeFollowerInboxRefusal(cause); };
const MAX_FRAME = 72 * 1024, MAX_GROUPS = 4, MAX_MESSAGES = 32, MAX_BYTES = 4 * 1024 * 1024;
const hex = (v: unknown, bytes: number): v is string => typeof v === 'string' && new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(v);
const digest = (wire: Uint8Array) => bytesToHex(sha256(wire));
const now = Date.now.bind(Date);
const candidateDomain = new TextEncoder().encode('Smirk/native-follower/accept-candidate/v1\0');
const future = (v: unknown): v is string => typeof v==='string' && /^[1-9][0-9]{0,15}$/.test(v) && BigInt(v)<=BigInt(Number.MAX_SAFE_INTEGER) && Number(v)>Math.floor(now()/1000);
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return refuse('metadata');
  const descriptors = Object.getOwnPropertyDescriptors(value), own = Reflect.ownKeys(descriptors);
  if (own.length !== keys.length || own.some(key => typeof key !== 'string' || !keys.includes(key))
    || keys.some(key => !Object.hasOwn(descriptors, key) || !Object.hasOwn(descriptors[key]!, 'value'))) return refuse('metadata');
  const copy: Record<string, unknown> = {};
  for (const key of keys) copy[key] = descriptors[key]!.value;
  return copy;
}
function metadata(value: unknown, expected: string): LeaderMessage {
  const v = record(value, ['kind', 'frameDigest32', 'messageId28', 'bidId28', 'parentId28', 'sequence', 'validUntil']);
  if ((v.kind !== 'accept' && v.kind !== 'split') || v.frameDigest32 !== expected || !hex(v.messageId28, 28)
    || !hex(v.bidId28, 28) || !hex(v.parentId28, 28) || !future(v.validUntil)
    || (v.kind === 'accept' ? v.messageId28 !== v.parentId28 || v.sequence !== null
      : !Number.isInteger(v.sequence) || Number(v.sequence) < 1 || Number(v.sequence) > 4)) return refuse('metadata');
  return Object.freeze({ kind: v.kind, frameDigest32: expected, messageId28: v.messageId28,
    bidId28: v.bidId28, parentId28: v.parentId28, sequence: v.sequence, validUntil: v.validUntil }) as LeaderMessage;
}
export function acceptDigest(session32:string,parts:readonly Uint8Array[]):string {
  if(!hex(session32,32)||parts.length!==5||parts.some(part=>!(part instanceof Uint8Array)||!part.length||part.length>MAX_FRAME))return refuse('metadata');
  return bytesToHex(sha256(concatBytes(candidateDomain,hexToBytes(session32),...parts.map(part=>{
    const prefix=new Uint8Array(8);new DataView(prefix.buffer).setBigUint64(0,BigInt(part.length),false);return concatBytes(prefix,part);
  }))));
}
interface Frame { readonly meta: LeaderMessage; readonly eventId: string; readonly wire: Uint8Array }
interface Group { accept?: Frame; readonly splits: Map<number, Frame>; conflict: boolean; receipt?: NativeFollowerCandidate }

export class NativeFollowerInbox {
  readonly #owner: NativeFollowerInboxOwner;
  readonly #inspect: NonNullable<NativeFollowerInboxOwner['inspectLeaderMessage']>;
  readonly #candidate: NonNullable<NativeFollowerInboxOwner['inspectAcceptCandidate']>;
  readonly #groups = new Map<string, Group>();
  #closed = false;
  #busy = false;
  #bytes = 0;
  #messages = 0;
  constructor(owner: NativeFollowerInboxOwner) {
    if (!owner || typeof owner.observe !== 'function' || typeof owner.inspectLeaderMessage !== 'function' || typeof owner.inspectAcceptCandidate !== 'function') throw new NativeFollowerInboxRefusal('owner');
    this.#owner = owner; this.#inspect = owner.inspectLeaderMessage; this.#candidate = owner.inspectAcceptCandidate;
  }
  #live(): void { if (this.#closed) refuse('closed'); }
  #enter(): void { this.#live(); if (this.#busy) refuse('busy'); this.#busy = true; }
  #summary(parentId28: string, group: Group): NativeFollowerInboxSummary {
    const frames = [...(group.accept ? [group.accept] : []), ...group.splits.values()];
    const complete = Boolean(group.accept) && group.splits.size === 4;
    return Object.freeze({ parentId28, state: group.conflict ? 'conflict'
      : complete ? group.receipt && future(group.receipt.validUntil) ? 'verified' : 'complete-unverified' : 'incomplete',
    hasAccept: Boolean(group.accept), splitSequences: Object.freeze([...group.splits.keys()].sort()),
    validUntil: Math.min(...frames.map(frame => Number(frame.meta.validUntil))) });
  }
  summaries(): readonly NativeFollowerInboxSummary[] {
    this.#live(); if (this.#busy) return refuse('busy');
    return Object.freeze([...this.#groups].map(([parent, group]) => this.#summary(parent, group)));
  }
  receive(input: Uint8Array): NativeFollowerInboxSummary {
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
      const previous = meta.kind === 'accept' ? group?.accept : group?.splits.get(meta.sequence!);
      if (previous) {
        if (previous.eventId !== eventId || previous.meta.messageId28 !== meta.messageId28) {
          group!.conflict = true; delete group!.receipt;
        }
        return this.#summary(meta.parentId28, group!);
      }
      if ((!group && this.#groups.size >= MAX_GROUPS) || this.#messages >= MAX_MESSAGES || this.#bytes + owned.length > MAX_BYTES) return refuse('capacity');
      const next = group ?? { splits: new Map<number, Frame>(), conflict: false };
      const frame = { meta, eventId, wire: owned };
      if (meta.kind === 'accept') next.accept = frame; else next.splits.set(meta.sequence!, frame);
      delete next.receipt; this.#groups.set(meta.parentId28, next); this.#messages++; this.#bytes += owned.length; retained = true;
      return this.#summary(meta.parentId28, next);
    } finally { if (!retained) owned?.fill(0); this.#busy = false; }
  }
  #group(parent: string): Group {
    if (!hex(parent, 28)) return refuse('metadata');
    const group = this.#groups.get(parent); if (!group || !group.accept || group.splits.size !== 4) return refuse('missing');
    if (group.conflict) return refuse('conflict');
    return group;
  }
  #verify(group: Group): NativeFollowerCandidate {
    const accept = new Uint8Array(group.accept!.wire), splits = [1, 2, 3, 4].map(sequence => new Uint8Array(group.splits.get(sequence)!.wire));
    try {
    const session=this.#owner.observe().session32;if(!hex(session,32))return refuse('metadata');
    if([...group.splits.values()].some(frame=>frame.meta.bidId28!==group.accept!.meta.bidId28))return refuse('metadata');
    const expected=acceptDigest(session,[accept,...splits]);
    const until = Math.min(Number(group.accept!.meta.validUntil), ...[...group.splits.values()].map(frame => Number(frame.meta.validUntil)));
      const raw = this.#candidate.call(this.#owner, accept, splits); this.#live();
      if (acceptDigest(session,[accept,...splits]) !== expected || this.#owner.observe().session32!==session) return refuse('metadata');
      const v = record(raw, ['schema', 'kind', 'digest32', 'graphDigest32', 'validUntil']);
      if (v.schema !== 1 || v.kind !== 'accept' || v.digest32 !== expected || !hex(v.graphDigest32,32) || !future(v.validUntil) || Number(v.validUntil) > until) return refuse('metadata');
      const receipt: NativeFollowerCandidate = Object.freeze({ schema: 1, kind: 'accept', digest32: expected, graphDigest32:v.graphDigest32 as string, validUntil: v.validUntil });
      group.receipt = receipt; return receipt;
    } finally { accept.fill(0); for (const part of splits) part.fill(0); }
  }
  verify(parentId28: string): NativeFollowerCandidate {
    this.#enter(); try { return this.#verify(this.#group(parentId28)); } finally { this.#busy = false; }
  }
  /** Trusted coordinator only. Revalidates the full candidate before copying encrypted frames. */
  verifiedBundle(parentId28: string): NativeFollowerCandidateBundle {
    this.#enter();
    try {
      const group = this.#group(parentId28); if (!group.receipt) return refuse('unverified');
      const receipt = this.#verify(group);
      const accept = new Uint8Array(group.accept!.wire), splits = [1, 2, 3, 4].map(sequence => new Uint8Array(group.splits.get(sequence)!.wire));
      if (!future(receipt.validUntil)) { accept.fill(0); for (const part of splits) part.fill(0); return refuse('metadata'); }
      return Object.freeze({ accept, splits: Object.freeze(splits), receipt });
    } finally { this.#busy = false; }
  }
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const group of this.#groups.values()) {
      group.accept?.wire.fill(0); for (const frame of group.splits.values()) frame.wire.fill(0);
      group.splits.clear(); delete group.accept; delete group.receipt;
    }
    this.#groups.clear(); this.#bytes = 0; this.#messages = 0;
  }
}
