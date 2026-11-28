import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InMemoryStorage } from '@smirk/core';
import { emptyNativeSwapDraft, nativeSwapDraft, nativeSwapIntent, readNativeSwapIntent, nativeSwapProposal, nativeSwapRecoveryProposal, nativeReverseMakerProposal, writeNativeSwapIntent, readNativeSwapHandoff } from '../native-swap-intent';
const now = 1800000000000;
const draft = () => ({ ...emptyNativeSwapDraft(), sendLtc: '0.002', receiveWow: '0.02', feeLtc: '1.234', feeWow: '0.0004', relays: ['wss://relay.example.invalid/'] });
const context = { fingerprint: 'public_wallet', backendUrl: 'https://backend.example.invalid/api/v1', apiStyle: 'namespaced', backendChosenAt: now - 1000 };
const intent = () => ({ schema: 1, ...context, expiresAtMs: now + 300000, action: 'draft', savedId: null, draft: draft() });
test('public draft is copied and bounded, without imported authority or hidden fields', () => {
 const source = draft(), copy = nativeSwapDraft(source); source.relays[0] = 'wss://changed.example.invalid/'; assert.notDeepEqual(copy.relays, source.relays); assert.ok(Object.isFrozen(copy));
 for (const value of [{ ...draft(), handle: {} }, { ...draft(), seed: [] }, { ...draft(), sendLtc: '1'.repeat(33) }, { ...draft(), feeLtc: '1e3' }, { ...draft(), relays: ['ws://external.invalid/'] }]) assert.throws(() => nativeSwapDraft(value));
 let getter = false; const accessor = { ...draft() }; Object.defineProperty(accessor, 'sendLtc', { get() { getter = true; return '1'; } }); assert.throws(() => nativeSwapDraft(accessor)); assert.equal(getter, false);
});
test('public handoff binds wallet, backend dialect and saved choice revision and expires without renewal', () => {
 const encoded = JSON.stringify(intent()); assert.equal(readNativeSwapIntent(encoded, context, now).draft.sendLtc, '0.002');
 for (const changed of [{ ...context, fingerprint: 'different' }, { ...context, backendUrl: 'https://other.example.invalid/api/v1' }, { ...context, apiStyle: 'flat' }, { ...context, backendChosenAt: now - 500 }]) assert.throws(() => readNativeSwapIntent(encoded, changed, now));
 assert.throws(() => readNativeSwapIntent(encoded, context, now + 300000)); assert.throws(() => nativeSwapIntent({ ...intent(), expiresAtMs: now + 300001 }, now));
 for (const value of [{ ...intent(), password: 'forbidden-field' }, { ...intent(), action: 'fund-lock' }, { ...intent(), savedId: 'f'.repeat(64) }, { ...intent(), backendUrl: 'https://u:p@backend.example.invalid/api/v1' }]) assert.throws(() => nativeSwapIntent(value, now));
 assert.throws(() => readNativeSwapIntent(' '.repeat(8193), context, now));
});
test('editable fee suggestions leave amounts and relay authority unset; conversions remain exact', () => {
 const initial = emptyNativeSwapDraft(); assert.ok(Number(initial.feeLtc) > 0); assert.ok(Number(initial.feeWow) > 0);
 assert.equal(initial.sendLtc, ''); assert.equal(initial.receiveWow, ''); assert.deepEqual(initial.relays, ['wss://relay.primal.net/', 'wss://nos.lol/', 'wss://relay.damus.io/']); assert.throws(() => nativeSwapProposal(initial, now));
 const proposal = nativeSwapProposal(draft(), now); assert.equal(proposal.protocol_version, '8'); assert.equal(proposal.amount_from, '200000'); assert.equal(proposal.amount_to, '2000000000');
 assert.equal(proposal.fee_from, '1234'); assert.equal(proposal.fee_to, '40000000'); assert.equal(proposal.lock_value, '172800'); assert.equal(proposal.deadline, String(now / 1000 + 1800));
 assert.throws(() => nativeSwapProposal({ ...draft(), feeLtc: '1.2345' }, now)); assert.throws(() => nativeSwapProposal({ ...draft(), feeWow: '0' }, now));
});
test('captured wallet expiry bounds the local deadline and insufficient headroom refuses', () => {
 const expiry = now + 900000; assert.equal(nativeSwapProposal(draft(), now, expiry).deadline, String(expiry / 1000));
 assert.throws(() => nativeSwapProposal(draft(), now, now + 719000)); assert.throws(() => nativeSwapProposal({ ...draft(), offerSeconds: '1800' }, now));
 const proposal = nativeSwapProposal(draft(), now, now + 720000); assert.equal(proposal.deadline, String(now / 1000 + 720));
 assert.throws(() => nativeSwapProposal(draft(), now + 1000, now + 720000));
});

test('public handoff uses one bounded slot and an old token cannot adopt a newer draft', async () => {
 const storage = new InMemoryStorage(), first = crypto.randomUUID(), second = crypto.randomUUID(), wall = Date.now();
 const value = nativeSwapIntent({ ...intent(), expiresAtMs: wall + 300000 }, wall);
 await writeNativeSwapIntent(storage, first, value, wall); await writeNativeSwapIntent(storage, second, value, wall);
 await assert.rejects(readNativeSwapHandoff(storage, first));
 const text = await readNativeSwapHandoff(storage, second); assert.ok(text); assert.equal(readNativeSwapIntent(text, context, wall).fingerprint, context.fingerprint);
 assert.equal(await readNativeSwapHandoff(storage, second), text);
});

test('an interleaved old handoff read cannot erase a newly written public preference', async () => {
 const actual = new InMemoryStorage(), first = crypto.randomUUID(), second = crypto.randomUUID(), wall = Date.now();
 const value = nativeSwapIntent({ ...intent(), expiresAtMs: wall + 300000 }, wall);
 await writeNativeSwapIntent(actual, first, value, wall);
 let release!: () => void, observed!: () => void; const held = new Promise<void>(resolve => { release = resolve; }), reading = new Promise<void>(resolve => { observed = resolve; });
 const delayed = { ...actual, get: async <T>(key: string): Promise<T | null> => { const snapshot = await actual.get<T>(key); observed(); await held; return snapshot; },
 set: actual.set.bind(actual), remove: async () => { throw Error('A public preference reader must not remove storage.'); }, subscribe: actual.subscribe.bind(actual) };
 const old = readNativeSwapHandoff(delayed, first); await reading; await writeNativeSwapIntent(actual, second, value, wall); release(); assert.ok(await old);
 const retained = await readNativeSwapHandoff(actual, second); assert.ok(retained); assert.equal(readNativeSwapIntent(retained, context, wall).fingerprint, context.fingerprint);
});

test('recovery-profile maker and follower deadlines overlap the unchanged native completion budget',()=>{
 const expires=now+4*60*60*1000,maker=nativeSwapRecoveryProposal(draft(),now,expires);
 const followerDeadline=Math.min(Math.floor(expires/1000),Math.floor(now/1000)+172800);
 assert.ok(Math.min(Number(maker.deadline),followerDeadline)-Math.floor(now/1000)>11400);
 assert.equal(maker.lock_value,'172800');assert.equal(Number(maker.deadline),Math.floor(expires/1000));
 assert.equal(Number(nativeSwapProposal(draft(),now,expires).deadline),Math.floor(now/1000)+1800);
 for(const expiry of [undefined,now+11400*1000,now+60*60*1000])assert.throws(()=>nativeSwapRecoveryProposal(draft(),now,expiry));
 assert.equal(expires,now+4*60*60*1000);
});
test('reverse maker terms keep WOW-first amounts and fees with an explicit finite completion window',()=>{
 const proposal=nativeReverseMakerProposal(draft(),now,now+14400*1000);
 assert.equal(proposal.protocol_version,'8');
 assert.equal(proposal.coin_from,'9');assert.equal(proposal.coin_to,'3');assert.equal(proposal.amount_from,'2000000000');assert.equal(proposal.amount_to,'200000');
 assert.equal(proposal.min_bid_amount,proposal.amount_from);assert.equal(proposal.fee_from,'40000000');assert.equal(proposal.fee_to,'1234');
 for(const expiry of [undefined,now+11400*1000])assert.throws(()=>nativeReverseMakerProposal(draft(),now,expiry));
 assert.throws(()=>nativeReverseMakerProposal({...draft(),feeWow:'0'},now,now+14400*1000));
});


test('a saved-index handoff carries no record identity and still binds wallet and backend', () => {
 const saved = nativeSwapIntent({ ...intent(), action: 'saved', savedId: null }, now);
 assert.equal(readNativeSwapIntent(JSON.stringify(saved), context, now).action, 'saved');
 assert.throws(() => readNativeSwapIntent(JSON.stringify(saved), { ...context, fingerprint: 'other' }, now));
 assert.throws(() => readNativeSwapIntent(JSON.stringify(saved), { ...context, backendChosenAt: now - 1 }, now));
});

test("public pair selection uses each coin's decimal units in either offer order", () => {
 for (const utxo of ['btc','ltc'] as const) for (const privacy of ['xmr','wow'] as const) {
  const selected = {...draft(),pair:`${utxo}-${privacy}` as const};
  const forward = nativeSwapProposal(selected,now), reverse = nativeReverseMakerProposal(selected,now,now+86400*1000);
  assert.equal(forward.coin_from,utxo==='btc'?'2':'3');
  assert.equal(forward.coin_to,privacy==='xmr'?'6':'9');
  assert.equal(forward.amount_from,'200000');
  assert.equal(forward.amount_to,privacy==='xmr'?'20000000000':'2000000000');
  assert.equal(forward.fee_to,privacy==='xmr'?'400000000':'40000000');
  assert.equal(reverse.coin_from,forward.coin_to); assert.equal(reverse.coin_to,forward.coin_from);
  assert.equal(reverse.amount_from,forward.amount_to); assert.equal(reverse.amount_to,forward.amount_from);
  assert.equal(reverse.fee_from,forward.fee_to); assert.equal(reverse.fee_to,forward.fee_from);
  assert.equal(nativeSwapDraft(selected).pair,selected.pair);
 }
 assert.equal(Object.hasOwn(nativeSwapDraft(draft()),'pair'),false);
 for(const pair of [null,undefined,'btc-xmr-extra','xmr-btc','btc-btc','ltc-doge'])assert.throws(()=>nativeSwapDraft({...draft(),pair}));
 let invoked=false;const accessor={...draft()};Object.defineProperty(accessor,'pair',{enumerable:true,get(){invoked=true;return 'btc-xmr';}});
 assert.throws(()=>nativeSwapDraft(accessor));assert.equal(invoked,false);
});

test('recovery authoring reserves the selected chain confirmation budget without changing legacy timing',()=>{
 const budgets={'btc-wow':16800,'btc-xmr':13200,'ltc-wow':11400,'ltc-xmr':7800} as const;
 for(const [pair,budget] of Object.entries(budgets)){
  const selected={...draft(),pair:pair as keyof typeof budgets};
  assert.throws(()=>nativeSwapRecoveryProposal(selected,now,now+budget*1000));
  assert.throws(()=>nativeReverseMakerProposal(selected,now,now+budget*1000));
  const valid=nativeSwapRecoveryProposal(selected,now,now+86400*1000);
  assert.equal(Number(valid.deadline),now/1000+budget+3000);
  assert.equal(Number(nativeReverseMakerProposal(selected,now,now+86400*1000).deadline),Number(valid.deadline));
 }
});
test('a Browse handoff carries the paid coin and lands on Browse; a browse intent may not name a saved record', () => {
 const browse = nativeSwapIntent({ ...intent(), action: 'browse', draft: { ...draft(), pay: 'privacy' } }, now);
 assert.equal(browse.action, 'browse'); assert.equal(browse.draft.pay, 'privacy');
 assert.throws(() => nativeSwapIntent({ ...intent(), action: 'browse', savedId: 'f'.repeat(64) }, now));
 assert.throws(() => nativeSwapIntent({ ...intent(), draft: { ...draft(), pay: 'both' } }, now));
});
