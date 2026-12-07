import assert from 'node:assert/strict';
import test from 'node:test';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';
import { NativeMakerCoordinator, NativeMakerCoordinatorRefusal, nativeMakerFailureDetail, type NativeMakerIo } from '../native-maker-coordinator';
import type { OwnedJournalHandle, OwnedSettlementHandle } from '../protocol-owner';
const enc = new TextEncoder();
const h = (text: string) => bytesToHex(sha256(enc.encode(text)));
const digest = (wire: Uint8Array) => bytesToHex(sha256(wire));
const candidateDomain = enc.encode('Smirk/native-maker/follower-candidate/v1\0');
const discovery = '03' + h('structural public discovery fixture');
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; };

// These tests exercise coordinator transitions, not native cryptography or settlement.
function fixture() {
  const abort = new AbortController(), calls: Record<string, number> = {}, published: string[][] = [];
  let foregroundObserver: (() => void) | undefined;
  let now = Math.floor(Date.now() / 1000), receiver: ((wire: Uint8Array) => void) | undefined;
  let listenerTerminal: ReturnType<typeof deferred<'closed'>> | undefined;
  const count = (name: string) => { calls[name] = (calls[name] ?? 0) + 1; };
  const wire = (kind: string, sequence?: number) => enc.encode(JSON.stringify({ id: h(kind + (sequence ?? '')), kind, sequence }));
  const receipt = (kind: 'connect' | 'msg3', bytes: Uint8Array) => {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (value.kind !== kind) throw new Error('rejected structural peer');
    return { schema: 1 as const, kind, digest32: digest(bytes), validUntil: now + 3600 };
  };
  const message = (tag: 'offer' | 'ack') => ({ schema: 1, tag, wire: wire(tag), eventId: h(tag), offerEvent: h('offer'),
    semanticDeadline: now + 3600, transportExpiresAt: now + 7200, validUntil: now + 30 });
  const parent = h('structural bid').slice(0, 56);
  const settlement: OwnedSettlementHandle = {
    metadata: () => '{}', registerWowWatch: async () => '', fundLock: async () => ({ ok: false, txid: '' }),
    retryFundingIntent: async () => ({ ok: false, txid: '' }), observeWowDeposit: async () => '', publishMsg4: async () => '',
    releaseMsg5: async () => '', prepareWowSweep: async () => '', publishRecovery: async () => '', close: async () => { count('settlementClose'); },
  };
  const owner = {
    async close() { count('ownerClose'); },
    async prepareOfferOnce(recipient: string) { count('offer'); assert.equal(recipient, discovery); return message('offer'); },
    async answerConnectOnce() { count('ack'); return message('ack'); },
    inspectConnect(bytes: Uint8Array) { count('inspectConnect'); return receipt('connect', bytes); },
    inspectLeaderRecovery(bytes: Uint8Array) { count('inspectMsg3'); return receipt('msg3', bytes); },
    inspectFollowerMessage(bytes: Uint8Array) {
      count('inspectFrame'); const value = JSON.parse(new TextDecoder().decode(bytes));
      if (!['bid', 'split'].includes(value.kind)) throw new Error('rejected structural follower');
      return { kind: value.kind, frameDigest32: digest(bytes), messageId28: value.kind === 'bid' ? parent : h('split' + value.sequence).slice(0, 56),
        bidId28: parent, parentId28: parent, sequence: value.kind === 'bid' ? null : value.sequence, validUntil: now + 3600 };
    },
    inspectFollowerCandidate(bid: Uint8Array, splits: readonly Uint8Array[]) {
      count('inspectCandidate'); return { schema: 1 as const, kind: 'bid' as const,
        digest32: bytesToHex(sha256(concatBytes(candidateDomain, sha256(bid), ...splits.map(frame => sha256(frame))))), validUntil: now + 3600 };
    },
    async prepareLeaderOnce() { count('leader'); return {}; },
    async enrollRecoveryCatalog() { count('catalog'); },
    async openExistingRecoveryCatalog() { count('openCatalog'); },
    async openExistingSettlementStore() { count('openStore'); },
    async materializeLeader() { count('accept'); return { validUntil: now + 3600, envelopes: [0, 1, 2, 3, 4].map(sequence => ({
      wire: wire('accept', sequence), eventId: h('accept' + sequence), expires: now + 7200, validUntil: now + 3600,
    })) }; },
    async prepareLeaderRecovery() { count('recovery'); return {}; },
    async enrollSettlementStore() { count('store'); },
    async prepareMakerSettlement(maximum: string, relays: readonly string[]) { count('settlement'); assert.equal(maximum,'100'); assert.deepEqual(relays, ['wss://selected.example/']); return settlement; },
  } as unknown as OwnedJournalHandle;
  const io: NativeMakerIo = {
    signal: abort.signal, relays: Object.freeze(['wss://selected.example/']),
    assertCurrent() { if (abort.signal.aborted) throw new Error('original owner revoked'); return now; },
    async publish(_stage, frames) { count('publish'); published.push(frames.map(frame => new TextDecoder().decode(frame.wire)));
      return frames.map(frame => ({ eventId: frame.eventId, outcome: 'unknown', relayAcknowledgements: 0 })); },
    listen(next) { count('listen'); receiver = next; listenerTerminal = deferred<'closed'>(); return {
      done: listenerTerminal.promise, async close() { count('listenerClose'); listenerTerminal?.resolve('closed'); receiver = undefined; },
    }; },
    subscribeForegroundSuspension(listener) { foregroundObserver = listener; return () => { foregroundObserver = undefined; }; },
    async suspendForeground() { count('suspend'); foregroundObserver?.(); receiver = undefined; listenerTerminal?.resolve('closed'); },
    resumeForeground() { count('resume'); if (abort.signal.aborted) throw new Error('original owner revoked'); },
    async close() { count('ioClose'); receiver = undefined; listenerTerminal?.resolve('closed'); },
  };
  const coordinator = new NativeMakerCoordinator(owner, io, discovery);
  const deliver = (bytes: Uint8Array) => { assert(receiver); receiver(bytes); };
  const follower = () => { for (const sequence of [4, 2, 3, 1]) deliver(wire('split', sequence)); deliver(wire('bid')); };
  return { coordinator, owner, io, calls, published, abort, wire, parent, deliver, follower, advance: (seconds: number) => { now += seconds; }, settlement };
}
async function connected(f: ReturnType<typeof fixture>) {
  await f.coordinator.prepareOffer(); await f.coordinator.publish('offer'); f.coordinator.listen(); f.deliver(f.wire('connect'));
  const connect = f.coordinator.view().connects[0]!;
  await f.coordinator.answerConnect(connect.digest32); await f.coordinator.stopListening(); await f.coordinator.publish('ack'); f.coordinator.listen();
}
async function recoveryReady(f: ReturnType<typeof fixture>) {
  await connected(f); f.follower(); f.coordinator.verifyBid(f.parent); await f.coordinator.prepareLeader(f.parent);
  await f.coordinator.enrollRecoveryCatalog(); await f.coordinator.materializeLeader(); await f.coordinator.stopListening();
  await f.coordinator.publish('accept'); f.coordinator.listen(); f.deliver(f.wire('msg3'));
  await f.coordinator.prepareRecovery(f.coordinator.view().recoveryReplies[0]!.digest32);
}

test('construction and public progress have no network, signing or protocol transition', async () => {
  const f = fixture(); assert.equal(f.coordinator.view().phase, 'local'); assert.deepEqual(f.calls, {});
  assert.throws(() => f.coordinator.listen(), NativeMakerCoordinatorRefusal);
  assert.throws(() => f.coordinator.prepareLeader(f.parent), NativeMakerCoordinatorRefusal);
  assert.deepEqual(f.calls, {}); await f.coordinator.close();
});
test('unknown delivery retries exact cached bytes without another offer producer call', async () => {
  const f = fixture(); await f.coordinator.prepareOffer(); await f.coordinator.publish('offer'); await f.coordinator.publish('offer');
  assert.equal(f.calls.offer, 1); assert.equal(f.calls.publish, 2); assert.deepEqual(f.published[0], f.published[1]);
  assert.equal(f.coordinator.view().phase, 'awaiting-connect'); assert.equal(f.coordinator.view().deliveries[0]!.outcome, 'unknown'); await f.coordinator.close();
});
test('network input only authenticates and stages candidates; explicit verification remains required', async () => {
  const f = fixture(); await connected(f); f.deliver(f.wire('unexpected')); f.follower();
  assert.equal(f.calls.leader, undefined); assert.equal(f.calls.inspectCandidate, undefined);
  assert.equal(f.coordinator.view().bids[0]!.state, 'complete-unverified');
  await assert.rejects(f.coordinator.prepareLeader(f.parent), NativeMakerCoordinatorRefusal);
  // The unverified bundle refusal occurred before the one-use native producer.
  assert.equal(f.calls.leader, undefined); assert.equal(f.coordinator.view().phase, 'awaiting-bid');
  f.coordinator.verifyBid(f.parent); await f.coordinator.prepareLeader(f.parent); assert.equal(f.calls.leader, 1); await f.coordinator.close();
});
test('maker transitions preserve the captured owner and fixed relays through recovery preparation', async () => {
  const f = fixture(); await recoveryReady(f);
  assert.equal(f.coordinator.view().listening, false);
  assert.equal(f.calls.listenerClose, 3);
  await f.coordinator.enrollSettlementStore();
  const handle = await f.coordinator.prepareSettlement('100'); assert.equal(handle, f.settlement);
  for (const operation of ['offer', 'ack', 'leader', 'catalog', 'accept', 'recovery', 'store', 'settlement']) assert.equal(f.calls[operation], 1);
  assert.equal(f.coordinator.view().phase, 'settlement-ready');
  assert.equal(f.calls.funding, undefined); await f.coordinator.close(); assert.equal(f.calls.settlementClose, 1);
});
test('fresh publication is bounded by actual peer expiry, independently of an earlier exposure grant', async () => {
  const f = fixture(); await connected(f); f.follower(); f.coordinator.verifyBid(f.parent); await f.coordinator.prepareLeader(f.parent);
  await f.coordinator.materializeLeader(); f.advance(31); await f.coordinator.publish('accept');
  assert.equal(f.coordinator.view().phase, 'awaiting-msg3'); assert.equal(f.calls.accept, 1);
  f.advance(3600); await assert.rejects(f.coordinator.publish('accept'), NativeMakerCoordinatorRefusal);
  assert.equal(f.calls.publish, 3); await f.coordinator.close();
});
test('wallet revocation closes the original owner and prevents later relay input or publication', async () => {
  const f = fixture(); await f.coordinator.prepareOffer(); await f.coordinator.publish('offer'); f.coordinator.listen();
  f.abort.abort(); await f.coordinator.close(); assert.equal(f.coordinator.view().phase, 'closed');
  assert.throws(() => f.coordinator.publish('offer'), NativeMakerCoordinatorRefusal); assert.equal(f.calls.ownerClose, 1); assert.equal(f.calls.ioClose, 1);
});
test('close owns a settlement handoff that arrives after retirement began', async () => {
  const f = fixture(); await recoveryReady(f); await f.coordinator.enrollSettlementStore();
  const handoff = deferred<OwnedSettlementHandle>(); f.owner.prepareFundedLeader = async () => handoff.promise;
  const preparing = f.coordinator.prepareSettlement('100'); await Promise.resolve();
  const closing = f.coordinator.close(); handoff.resolve(f.settlement);
  await assert.rejects(preparing, NativeMakerCoordinatorRefusal); await closing;
  assert.equal(f.calls.settlementClose, 1); assert.equal(f.coordinator.view().phase, 'closed');
});


test('a subscriber closing on busy owns the queued operation before any producer call', async () => {
  const f = fixture(); let closing: Promise<void> | undefined;
  f.coordinator.subscribe(view => { if (view.busy && !closing) closing = f.coordinator.close(); });
  await assert.rejects(f.coordinator.prepareOffer(), NativeMakerCoordinatorRefusal);
  await closing; assert.equal(f.calls.offer, undefined); assert.equal(f.calls.ownerClose, 1);
});
test('close drains a listener returned after synchronous revocation during acquisition', async () => {
  const f = fixture(); await f.coordinator.prepareOffer(); await f.coordinator.publish('offer');
  const terminal = deferred<void>(); let closing!: Promise<void>, retired = false, listenerCloses = 0;
  f.io.listen = () => {
    closing = f.coordinator.close().then(() => { retired = true; });
    return { done: terminal.promise.then(() => 'closed' as const), close: async () => { listenerCloses++; await terminal.promise; } };
  };
  assert.throws(() => f.coordinator.listen(), NativeMakerCoordinatorRefusal);
  await Promise.resolve(); await Promise.resolve(); assert.equal(retired, false);
  terminal.resolve(); await closing; assert.equal(retired, true); assert.equal(listenerCloses, 1);
});
test('native Accept semantic expiry is retained independently of the fresh publication grant', async () => {
  const f = fixture(); await connected(f); f.follower(); f.coordinator.verifyBid(f.parent); await f.coordinator.prepareLeader(f.parent);
  const original = f.owner.materializeLeader!;
  f.owner.materializeLeader = async () => {
    const result = await original(); return { ...result, envelopes: result.envelopes.map(frame => ({ ...frame, validUntil: Math.floor(Date.now() / 1000) + 20 })) };
  };
  await f.coordinator.materializeLeader(); f.advance(21);
  await assert.rejects(f.coordinator.publish('accept'), NativeMakerCoordinatorRefusal);
  assert.equal(f.calls.publish, 2); assert.equal(f.calls.accept, 1); await f.coordinator.close();
});
test('early peer replies are bounded and authenticated only after the publication phase commits', async () => {
  const f = fixture(); await f.coordinator.prepareOffer(); await f.coordinator.publish('offer'); f.coordinator.listen();
  f.deliver(f.wire('connect')); await f.coordinator.answerConnect(f.coordinator.view().connects[0]!.digest32);
  const admitted = deferred<void>(), original = f.io.publish;
  f.io.publish = async (stage, frames) => { await admitted.promise; return original(stage, frames); };
  const publishing = f.coordinator.publish('ack'); await Promise.resolve();
  f.follower(); assert.equal(f.calls.inspectFrame, undefined); assert.equal(f.calls.leader, undefined);
  admitted.resolve(); const result = await publishing;
  assert.equal(result.busy, false); assert.equal(result.bids[0]!.state, 'complete-unverified');
  assert.equal(f.coordinator.view().bids[0]!.state, 'complete-unverified'); assert.equal(f.calls.leader, undefined);
  f.coordinator.verifyBid(f.parent); await f.coordinator.prepareLeader(f.parent); assert.equal(f.calls.leader, 1); await f.coordinator.close();
});
test('busy ingress overflow remains bounded without advancing a producer or poisoning the owner', async () => {
  const f = fixture(); await f.coordinator.prepareOffer(); await f.coordinator.publish('offer'); f.coordinator.listen();
  const admitted = deferred<void>(), original = f.io.publish;
  f.io.publish = async (stage, frames) => { await admitted.promise; return original(stage, frames); };
  const retrying = f.coordinator.publish('offer'); await Promise.resolve();
  for (let index = 0; index < 100; index++) f.deliver(f.wire('connect'));
  assert.equal(f.calls.inspectConnect, undefined); admitted.resolve(); await retrying; await Promise.resolve();
  assert(f.calls.inspectConnect! > 0 && f.calls.inspectConnect! <= 32);
  assert.equal(f.coordinator.view().phase, 'awaiting-connect'); assert.equal(f.calls.ack, undefined); await f.coordinator.close();
});
test('existing authenticated recovery stores are opened explicitly without enrollment or healing', async () => {
  const f = fixture(); await connected(f); f.follower(); f.coordinator.verifyBid(f.parent); await f.coordinator.prepareLeader(f.parent);
  const original = f.owner.openExistingRecoveryCatalog!;
  f.owner.openExistingRecoveryCatalog = async () => { throw new Error('structural unavailable catalog'); };
  await assert.rejects(f.coordinator.openExistingRecoveryCatalog(), NativeMakerCoordinatorRefusal);
  assert.equal(f.coordinator.view().phase, 'leader-prepared'); assert.equal(f.coordinator.view().recoveryCatalogEnrolled, false);
  assert.equal(f.calls.catalog, undefined); f.owner.openExistingRecoveryCatalog = original;
  await f.coordinator.openExistingRecoveryCatalog(); await f.coordinator.materializeLeader(); await f.coordinator.stopListening();
  await f.coordinator.publish('accept'); f.coordinator.listen(); f.deliver(f.wire('msg3'));
  await f.coordinator.prepareRecovery(f.coordinator.view().recoveryReplies[0]!.digest32);
  await f.coordinator.openExistingSettlementStore(); await f.coordinator.prepareSettlement('100');
  assert.equal(f.calls.openCatalog, 1); assert.equal(f.calls.openStore, 1); assert.equal(f.calls.catalog, undefined); assert.equal(f.calls.store, undefined);
  await f.coordinator.close();
});


test('a normal awaited operation returns the final idle view', async () => {
  const f = fixture(); const prepared = await f.coordinator.prepareOffer();
  assert.equal(prepared.busy, false); assert.equal(prepared.phase, 'offer-prepared');
  const published = await f.coordinator.publish('offer'); assert.equal(published.busy, false);
  assert.deepEqual(published, f.coordinator.view()); await f.coordinator.close();
});
test('idle callbacks revoking custody prevent late settlement success exposure', async () => {
  const f = fixture(); await recoveryReady(f); await f.coordinator.enrollSettlementStore();
  let closing: Promise<void> | undefined;
  f.coordinator.subscribe(view => { if (!view.busy && view.phase === 'settlement-ready' && !closing) closing = f.coordinator.close(); });
  await assert.rejects(f.coordinator.prepareSettlement('100'), NativeMakerCoordinatorRefusal);
  await closing; assert.equal(f.calls.settlementClose, 1); assert.equal(f.coordinator.view().phase, 'closed');
});

test('foreground suspension retires listeners without replacing the original idle owner', async () => {
  const f = fixture(); await connected(f);
  await f.coordinator.suspendForeground();
  assert.equal(f.coordinator.view().foregroundSuspended, true);
  assert.equal(f.coordinator.view().listening, false);
  assert.equal(f.calls.ownerClose, undefined); assert.equal(f.calls.ack, 1);
  assert.throws(() => f.coordinator.listen(), NativeMakerCoordinatorRefusal);
  const published = f.calls.publish, listens = f.calls.listen;
  f.coordinator.resumeForeground();
  assert.equal(f.coordinator.view().foregroundSuspended, false);
  assert.equal(f.calls.publish, published); assert.equal(f.calls.listen, listens);
  f.coordinator.listen(); assert.equal(f.calls.listen, (listens ?? 0) + 1);
  assert.equal(f.calls.ownerClose, undefined); await f.coordinator.close();
});
test('resume waits for physical retirement and cannot revive a revoked owner', async () => {
  const f = fixture(), held = deferred<void>();
  f.io.suspendForeground = async () => held.promise;
  const retiring = f.coordinator.suspendForeground();
  assert.throws(() => f.coordinator.resumeForeground(), NativeMakerCoordinatorRefusal);
  held.resolve(); await retiring;
  f.abort.abort(); await f.coordinator.close();
  assert.throws(() => f.coordinator.resumeForeground(), NativeMakerCoordinatorRefusal);
});
test('a paused owner drops incoming candidates without poisoning or advancing the protocol', async () => {
  const f = fixture(); await connected(f);
  let receiver!: (wire: Uint8Array) => void;
  const original = f.io.listen;
  f.io.listen = callback => { receiver = callback; return original(callback); };
  await f.coordinator.stopListening(); f.coordinator.listen();
  await f.coordinator.suspendForeground(); receiver(f.wire('unexpected'));
  assert.equal(f.calls.ownerClose, undefined); assert.equal(f.calls.leader, undefined);
  f.coordinator.resumeForeground(); assert.equal(f.coordinator.view().phase, 'awaiting-bid');
  await f.coordinator.close();
});

test('suspending transport consent preserves the cached offer and requires explicit exact retry', async () => {
  const f = fixture(), pending = deferred<readonly never[]>();
  await f.coordinator.prepareOffer();
  const publish = f.io.publish;
  f.io.publish = async () => pending.promise;
  const sending = f.coordinator.publish('offer');
  const refused = assert.rejects(sending, NativeMakerCoordinatorRefusal);
  const suspended = f.coordinator.suspendForeground(); pending.resolve([]);
  await refused; await suspended;
  assert.equal(f.calls.ownerClose, undefined); assert.equal(f.calls.offer, 1);
  f.io.publish = publish; f.coordinator.resumeForeground();
  await f.coordinator.publish('offer'); assert.equal(f.calls.offer, 1);
  assert.equal(f.coordinator.view().phase, 'awaiting-connect');
  await f.coordinator.close();
});

test('a suspension from the actual I/O owner reaches coordinator progress and explicit resume', async () => {
  const f = fixture(); await connected(f);
  await f.io.suspendForeground(); await f.coordinator.suspendForeground();
  assert.equal(f.coordinator.view().foregroundSuspended, true);
  assert.equal(f.calls.ownerClose, undefined);
  f.coordinator.resumeForeground(); assert.equal(f.coordinator.view().foregroundSuspended, false);
  assert.equal(f.coordinator.view().phase, 'awaiting-bid'); await f.coordinator.close();
});


test('operation refusal retains the caught source and storage codes while retiring its owner', async () => {
  const f = fixture();
  f.owner.prepareOfferOnce = async () => { throw { cause: 'storage', storage: { kind: 'OutcomeUnknown' }, message: 'private canary' }; };
  await assert.rejects(f.coordinator.prepareOffer(), error => {
    assert(error instanceof NativeMakerCoordinatorRefusal);
    assert.equal(error.cause, 'operation');
    assert.deepEqual(error.detail, { sourceCause: 'storage', storageKind: 'OutcomeUnknown' });
    assert(!JSON.stringify(error).includes('private canary'));
    return true;
  });
  await f.coordinator.close(); assert.equal(f.calls.ownerClose, 1);
});
test('failure projection does not inspect getters, messages or unrecognized payloads', () => {
  let getters = 0;
  const error = Object.defineProperties({}, {
    cause: { get() { getters++; return 'clock'; } },
    storage: { get() { getters++; return { kind: 'OutcomeUnknown' }; } },
    message: { get() { getters++; return 'private canary'; } },
  });
  assert.deepEqual(nativeMakerFailureDetail(error), { sourceCause: null, storageKind: null });
  assert.equal(getters, 0);
  assert.deepEqual(nativeMakerFailureDetail({ cause: 'private canary', storage: { kind: 'private canary' } }), { sourceCause: null, storageKind: null });
  assert.deepEqual(nativeMakerFailureDetail({ cause: 'clock' }), { sourceCause: 'clock', storageKind: null });
});

test('maker listens use the signed deadline, cap a long offer and restore the default after connection', async () => {
  const f = fixture(), start = f.io.assertCurrent(), deadlines: (number | undefined)[] = [];
  const listen = f.io.listen;
  f.io.listen = (receive, status, until) => { deadlines.push(until); return listen(receive, status, until); };
  await connected(f);
  assert.equal(f.coordinator.view().offerExpiresAt, start + 3600);
  assert.deepEqual(deadlines, [start + 900, undefined]);
  await f.coordinator.close();

  const g = fixture(), end = g.io.assertCurrent() + 3600;
  await g.coordinator.prepareOffer(); await g.coordinator.publish('offer'); g.advance(3000);
  assert.equal(g.coordinator.listen().listenUntil, end);
  await g.coordinator.stopListening(); g.advance(600); assert.throws(() => g.coordinator.listen());
  assert.equal(g.calls.listen, 1); await g.coordinator.close();
});
