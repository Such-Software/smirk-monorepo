/** Routing/state tests use a structural inspector, not native signature or proof evidence. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';
import { NativeMakerInbox, NativeMakerInboxRefusal, type NativeMakerInboxOwner } from '../native-maker-inbox';

const encode = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const hash = (v: Uint8Array) => bytesToHex(sha256(v));
const domain = new TextEncoder().encode('Smirk/native-maker/follower-candidate/v1\0');
const parent = (n: number) => n.toString(16).padStart(56, '0');
const eventId = (n: number) => n.toString(16).padStart(64, '0');
const until = () => Math.floor(Date.now() / 1000) + 3600;
const cause = (expected: string) => (error: unknown) => error instanceof NativeMakerInboxRefusal && error.cause === expected;
function setup() {
  const known = new Map<string, unknown>(), expires = until();
  let inspectCalls = 0, candidateCalls = 0;
  let inspectHook: ((wire: Uint8Array) => void) | undefined, candidateHook: (() => void) | undefined;
  let candidateAlter: ((receipt: Record<string, unknown>) => unknown) | undefined;
  const owner: NativeMakerInboxOwner = {
    inspectFollowerMessage(wire) {
      assert.equal(this, owner); inspectCalls++; inspectHook?.(wire);
      if (!known.has(hash(wire))) throw new Error('Synthetic authentication refusal.');
      return known.get(hash(wire));
    },
    inspectFollowerCandidate(bid, splits) {
      assert.equal(this, owner); candidateCalls++; candidateHook?.();
      const receipt = { schema: 1, kind: 'bid', digest32: bytesToHex(sha256(concatBytes(domain, sha256(bid), ...splits.map(part => sha256(part))))), validUntil: expires };
      return candidateAlter ? candidateAlter(receipt) : receipt;
    },
  } as NativeMakerInboxOwner;
  const inbox = new NativeMakerInbox(owner);
  const add = (p: number, sequence: number | null, id = p * 10 + (sequence ?? 0)) => {
    const wire = encode({ id: eventId(id), content: 'public synthetic encrypted-frame placeholder' });
    const meta = { kind: sequence === null ? 'bid' : 'split', frameDigest32: hash(wire), messageId28: sequence === null ? parent(p) : parent(1000 + id),
      bidId28: parent(p), parentId28: parent(p), sequence, validUntil: expires };
    known.set(hash(wire), meta); return { wire, meta };
  };
  return { inbox, owner, known, add, counts: () => ({ inspectCalls, candidateCalls }),
    inspectHook: (fn?: typeof inspectHook) => { inspectHook = fn; }, candidateHook: (fn?: typeof candidateHook) => { candidateHook = fn; },
    candidateAlter: (fn?: typeof candidateAlter) => { candidateAlter = fn; } };
}
function complete(s: ReturnType<typeof setup>, p = 1) {
  const frames = [s.add(p, null), ...[1, 2, 3, 4].map(sequence => s.add(p, sequence))];
  for (const frame of frames) s.inbox.receive(frame.wire);
  return frames;
}

test('constructor is inert, reordered orphan splits require explicit full validation and copied bundle', () => {
  const s = setup(); assert.deepEqual(s.counts(), { inspectCalls: 0, candidateCalls: 0 });
  const frames = [s.add(1, 4), s.add(1, 2), s.add(1, 1), s.add(1, 3), s.add(1, null)];
  for (const frame of frames.slice(0, 4)) assert.equal(s.inbox.receive(frame.wire).state, 'incomplete');
  assert.equal(s.inbox.receive(frames[4]!.wire).state, 'complete-unverified');
  assert.equal(s.counts().candidateCalls, 0);
  assert.throws(() => s.inbox.verifiedBundle(parent(1)), cause('unverified'));
  const receipt = s.inbox.verify(parent(1)); assert.equal(receipt.kind, 'bid'); assert.ok(Object.isFrozen(receipt));
  assert.equal(s.inbox.summaries()[0]!.state, 'verified');
  const bundle = s.inbox.verifiedBundle(parent(1)); assert.equal(s.counts().candidateCalls, 2);
  assert.deepEqual(bundle.splits.map(wire => JSON.parse(new TextDecoder().decode(wire)).id), [1, 2, 3, 4].map(sequence => eventId(10 + sequence)));
  bundle.bid.fill(0); bundle.splits[0]!.fill(0);
  const fresh = s.inbox.verifiedBundle(parent(1)); assert.deepEqual(fresh.bid, frames[4]!.wire); assert.notEqual(fresh.splits[0]![0], 0);
  s.inbox.close();
});

test('authenticated event/message identity deduplicates alternate JSON order after inspection', () => {
  const s = setup(), frames = complete(s); s.inbox.verify(parent(1));
  const first = frames[0]!, parsed = JSON.parse(new TextDecoder().decode(first.wire));
  const reordered = encode({ content: parsed.content, id: parsed.id });
  s.known.set(hash(reordered), { ...first.meta, frameDigest32: hash(reordered) });
  const before = s.counts(); assert.equal(s.inbox.receive(reordered).state, 'verified');
  assert.equal(s.counts().inspectCalls, before.inspectCalls + 1); assert.equal(s.counts().candidateCalls, before.candidateCalls);
  assert.deepEqual(s.inbox.verifiedBundle(parent(1)).bid, first.wire);
  // A failure is not bypassed merely because an already-authenticated event ID appears.
  s.known.delete(hash(reordered)); const snapshot = s.inbox.summaries();
  assert.throws(() => s.inbox.receive(reordered)); assert.deepEqual(s.inbox.summaries(), snapshot);
  s.inbox.close();
});

test('conflicting authenticated slot keeps the original bytes and blocks full verification', () => {
  const s = setup(), frames = complete(s); s.inbox.verify(parent(1));
  const conflict = s.add(1, 2, 900); assert.equal(s.inbox.receive(conflict.wire).state, 'conflict');
  assert.throws(() => s.inbox.verify(parent(1)), cause('conflict'));
  assert.throws(() => s.inbox.verifiedBundle(parent(1)), cause('conflict'));
  assert.equal(s.inbox.receive(frames[2]!.wire).state, 'conflict');
  assert.equal(s.counts().candidateCalls, 1); s.inbox.close();
});

test('bounds precede copy/inspection and authenticated new parent capacity never evicts retained groups', () => {
  const s = setup();
  for (const input of [new Uint8Array(), new Uint8Array(72 * 1024 + 1), {}]) assert.throws(() => s.inbox.receive(input as Uint8Array), cause('bounds'));
  assert.equal(s.counts().inspectCalls, 0);
  for (let p = 1; p <= 4; p++) complete(s, p);
  const snapshot = s.inbox.summaries(), extra = s.add(5, null), before = s.counts().inspectCalls;
  assert.throws(() => s.inbox.receive(extra.wire), cause('capacity')); assert.equal(s.counts().inspectCalls, before + 1);
  assert.deepEqual(s.inbox.summaries(), snapshot);
  for (let i = 0; i < 40; i++) s.inbox.receive(s.add(1, 1).wire);
  assert.deepEqual(s.inbox.summaries(), snapshot); s.inbox.close();
});

test('closed DTO, digest, event identity, parent and sequence refusals preserve prior state', () => {
  const s = setup(); complete(s); const snapshot = s.inbox.summaries();
  const frame = s.add(2, 1);
  const bad = [
    { ...frame.meta, frameDigest32: '00'.repeat(32) }, { ...frame.meta, kind: 'other' },
    { ...frame.meta, kind: { toString: () => 'bid' } }, { ...frame.meta, sequence: 5 },
    { ...frame.meta, sequence: 0 }, { ...frame.meta, sequence: '1' }, { ...frame.meta, parentId28: parent(3) },
    { ...frame.meta, extra: true }, { ...frame.meta, validUntil: 0 },
    Object.assign(Object.create({ inherited: true }), frame.meta),
    { ...frame.meta, get sequence() { throw new Error('Getter must not be read.'); } },
  ];
  for (const value of bad) { s.known.set(hash(frame.wire), value); assert.throws(() => s.inbox.receive(frame.wire), cause('metadata')); assert.deepEqual(s.inbox.summaries(), snapshot); }
  const invalidEvent = encode({ content: 'no event id' }); s.known.set(hash(invalidEvent), { ...frame.meta, frameDigest32: hash(invalidEvent) });
  assert.throws(() => s.inbox.receive(invalidEvent), cause('metadata')); assert.deepEqual(s.inbox.summaries(), snapshot);
  const bid = s.add(2, null); s.known.set(hash(bid.wire), { ...bid.meta, messageId28: parent(3) });
  assert.throws(() => s.inbox.receive(bid.wire), cause('metadata')); assert.deepEqual(s.inbox.summaries(), snapshot); s.inbox.close();
});

test('malformed full-validation receipt cannot mark verified or release encrypted bundle', () => {
  const s = setup(); complete(s); const snapshot = s.inbox.summaries();
  for (const change of [() => ({}), (v: Record<string, unknown>) => ({ ...v, digest32: '00'.repeat(32) }),
    (v: Record<string, unknown>) => ({ ...v, kind: 'connect' }), (v: Record<string, unknown>) => ({ ...v, validUntil: 0 }),
    (v: Record<string, unknown>) => ({ ...v, admitted: true })]) {
    s.candidateAlter(change); assert.throws(() => s.inbox.verify(parent(1)), cause('metadata')); assert.deepEqual(s.inbox.summaries(), snapshot);
  }
  s.candidateAlter(); s.inbox.verify(parent(1));
  s.candidateHook(() => { throw new Error('Synthetic fresh custody refusal.'); });
  assert.throws(() => s.inbox.verifiedBundle(parent(1))); s.inbox.close();
});

test('reentry, inspector mutation and revocation cannot publish or replace an in-flight candidate', () => {
  const s = setup(), first = s.add(1, null);
  s.inspectHook(() => {
    assert.throws(() => s.inbox.receive(first.wire), cause('busy'));
    assert.throws(() => s.inbox.verify(parent(1)), cause('busy'));
    assert.throws(() => s.inbox.summaries(), cause('busy'));
  });
  s.inbox.receive(first.wire); s.inspectHook(); const snapshot = s.inbox.summaries();
  const other = s.add(2, null); s.inspectHook(wire => wire.fill(0));
  assert.throws(() => s.inbox.receive(other.wire)); assert.deepEqual(s.inbox.summaries(), snapshot);
  s.inspectHook(() => s.inbox.close()); assert.throws(() => s.inbox.receive(other.wire), cause('closed'));
  s.inbox.close(); for (const operation of [() => s.inbox.receive(first.wire), () => s.inbox.verify(parent(1)), () => s.inbox.verifiedBundle(parent(1)), () => s.inbox.summaries()]) assert.throws(operation, cause('closed'));
  const v = setup(); complete(v); v.candidateHook(() => v.inbox.close()); assert.throws(() => v.inbox.verify(parent(1)), cause('closed'));
});

// Retention is observed through the structural inspector's borrowed ciphertext, never a public getter.
test('conflict never replaces first slot and close clears every retained encrypted copy', () => {
  const s = setup(), borrowed: Uint8Array[] = [];
  s.inspectHook(wire => borrowed.push(wire));
  const frame = s.add(1, 1); s.inbox.receive(frame.wire);
  const original = borrowed[0]!; assert.deepEqual(original, frame.wire);
  s.inbox.receive(s.add(1, 1, 999).wire);
  assert.deepEqual(original, frame.wire); assert.ok(borrowed[1]!.every(byte => byte === 0));
  s.inbox.close(); assert.ok(original.every(byte => byte === 0)); assert.notEqual(frame.wire[0], 0);
});
