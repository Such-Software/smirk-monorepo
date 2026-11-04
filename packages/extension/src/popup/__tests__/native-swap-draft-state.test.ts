import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialNativeDraftState, patchNativeDraftState, reconcileNativeDraftState, replaceNativeDraftState, nativeDraftSnapshotCurrent, sameNativeContextOwner, type NativeSwapDraftScope } from '../native-swap-draft-state';
const a: NativeSwapDraftScope = { fingerprint: 'wallet_public', backendUrl: 'https://backend.example.invalid/api/v1', apiStyle: 'namespaced', apiEpoch: 1 };
const b = { ...a, apiEpoch: 3 };
test('synchronous one-field patches preserve consecutive edits and permit bounded partial text', () => {
 let state = initialNativeDraftState(a); state = patchNativeDraftState(state, a, { field: 'sendLtc', value: '0.' }); state = patchNativeDraftState(state, a, { field: 'receiveWow', value: '.02' });
 assert.equal(state.draft.sendLtc, '0.'); assert.equal(state.draft.receiveWow, '.02');
 state = patchNativeDraftState(state, a, { field: 'relays', value: ['wss://'] }); assert.equal(state.draft.relays[0], 'wss://'); assert.ok(Object.isFrozen(state.draft.relays));
 assert.throws(() => patchNativeDraftState(state, a, { field: 'feeLtc', value: '1'.repeat(33) }));
});
test('new scope removes old fields while later same-scope reconciliation preserves fresh edits', () => {
 let state = patchNativeDraftState(initialNativeDraftState(a), a, { field: 'feeLtc', value: '7' });
 state = patchNativeDraftState(state, b, { field: 'sendLtc', value: '0.002' }); state = patchNativeDraftState(state, b, { field: 'receiveWow', value: '0.02' });
 const latest = state; assert.equal(state.draft.feeLtc, ''); assert.equal(reconcileNativeDraftState(state, b), latest); assert.equal(state.draft.sendLtc, '0.002'); assert.equal(state.draft.receiveWow, '0.02');
});
test('captured public handoff or target adoption cannot ignore a changed scope or local revision', () => {
 const before = patchNativeDraftState(initialNativeDraftState(a), a, { field: 'sendLtc', value: '0.002' });
 const edited = patchNativeDraftState(before, a, { field: 'feeLtc', value: '1' }); assert.equal(nativeDraftSnapshotCurrent(edited, before, a), false); assert.equal(nativeDraftSnapshotCurrent(before, before, b), false);
 const adopted = replaceNativeDraftState(before, a, { ...before.draft, receiveWow: '0.02' }); assert.equal(nativeDraftSnapshotCurrent(adopted, before, a), false); assert.equal(adopted.draft.sendLtc, before.draft.sendLtc);
});
test('old private context cannot retire a replacement manager or cold unlock owner', () => {
 const wallet = {}, owner = { ...a, wallet, generation: 2, resolved: true };
 assert.equal(sameNativeContextOwner(owner, { ...owner }), true);
 for (const other of [{ ...owner, wallet: {} }, { ...owner, generation: 3 }, { ...owner, apiEpoch: 3 }, { ...owner, resolved: false }]) assert.equal(sameNativeContextOwner(owner, other), false);
 const cold = { ...owner, wallet: null }; assert.equal(sameNativeContextOwner(cold, { ...cold, apiEpoch: 3 }), false); assert.equal(sameNativeContextOwner(cold, owner), false);
});
