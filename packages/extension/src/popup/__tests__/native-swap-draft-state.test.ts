import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialNativeDraftState, resetNativeDraftState, applyNativeDraftSuggestions, patchNativeDraftState, reconcileNativeDraftState, replaceNativeDraftState, nativeDraftSnapshotCurrent, sameNativeContextOwner, type NativeSwapDraftScope } from '../native-swap-draft-state';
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
 const latest = state; assert.equal(state.draft.feeLtc, initialNativeDraftState(b).draft.feeLtc); assert.equal(reconcileNativeDraftState(state, b), latest); assert.equal(state.draft.sendLtc, '0.002'); assert.equal(state.draft.receiveWow, '0.02');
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


test('late backend suggestions fill untouched settings without overwriting a user-cleared field', () => {
 let state = initialNativeDraftState(a);
 state = patchNativeDraftState(state,a,{field:'sendLtc',value:'0.5'});
 state = applyNativeDraftSuggestions(state,a,{feeLtc:'2',relays:['wss://swap.example.invalid/']});
 assert.equal(state.draft.feeLtc,'2'); assert.equal(state.draft.sendLtc,'0.5'); assert.deepEqual(state.draft.relays,['wss://swap.example.invalid/']);
 state = patchNativeDraftState(state,a,{field:'feeLtc',value:''});
 state = patchNativeDraftState(state,a,{field:'relays',value:[]});
 const edited = state;
 assert.equal(applyNativeDraftSuggestions(state,a,{feeLtc:'3',relays:['wss://other.example.invalid/']}),edited);
 assert.equal(applyNativeDraftSuggestions(state,b,{feeLtc:'9'}),edited);
 assert.equal(edited.draft.feeLtc,''); assert.deepEqual(edited.draft.relays,[]);
});

test('an imported public handoff keeps all its explicit preferences', () => {
 const initial=initialNativeDraftState(a), imported=replaceNativeDraftState(initial,a,{...initial.draft,feeLtc:'1.5',relays:[]});
 assert.equal(applyNativeDraftSuggestions(imported,a,{feeLtc:'3',relays:['wss://swap.example.invalid/']}),imported);
 const changed=reconcileNativeDraftState(imported,b); assert.deepEqual(changed.editedFields,[]);
 assert.equal(applyNativeDraftSuggestions(changed,b,{feeLtc:'3'}).draft.feeLtc,'3');
});

test('an explicit fresh draft can adopt backend suggestions again without retaining prior amounts', () => {
 let state=patchNativeDraftState(initialNativeDraftState(a),a,{field:'sendLtc',value:'0.5'});
 state=patchNativeDraftState(state,a,{field:'relays',value:[]}); const previous=state;
 state=resetNativeDraftState(state,a); assert.equal(state.draft.sendLtc,''); assert(state.revision>previous.revision);
 state=applyNativeDraftSuggestions(state,a,{relays:['wss://swap.example.invalid/']}); assert.deepEqual(state.draft.relays,['wss://swap.example.invalid/']);
});

test('changing a pair clears coin-denominated amounts and rates while retaining explicit relays',()=>{
 let state=patchNativeDraftState(initialNativeDraftState(a),a,{field:'sendLtc',value:'1'});
 state=patchNativeDraftState(state,a,{field:'receiveWow',value:'10'});
 state=patchNativeDraftState(state,a,{field:'relays',value:['wss://swap.example.invalid/']});
 state=patchNativeDraftState(state,a,{field:'feeWow',value:'0.05'});
 const previous=state;
 state=patchNativeDraftState(state,a,{field:'pair',value:'btc-xmr'});
 assert.equal(state.draft.pair,'btc-xmr');assert.equal(state.draft.sendLtc,'');assert.equal(state.draft.receiveWow,'');assert.equal(state.draft.feeWow,'');
 assert.deepEqual(state.draft.relays,previous.draft.relays);assert(state.revision>previous.revision);
 assert.equal(nativeDraftSnapshotCurrent(state,previous,a),false);
 assert.equal(patchNativeDraftState(state,a,{field:'pair',value:'btc-xmr'}),state);
 assert.throws(()=>patchNativeDraftState(state,a,{field:'pair',value:'btc-xmr-extra'}));
 const adopted=replaceNativeDraftState(state,a,state.draft);assert.equal(adopted.draft.pair,'btc-xmr');
 const restored=patchNativeDraftState(adopted,a,{field:'pair',value:'ltc-wow'});assert(Number(restored.draft.feeWow)>0);
});
test('the paid coin persists with the draft, survives a pair change and a restore, and resets with the scope', () => {
 let state = patchNativeDraftState(initialNativeDraftState(a), a, { field: 'pay', value: 'privacy' });
 assert.equal(state.draft.pay, 'privacy'); assert.ok(state.editedFields.includes('pay'));
 state = patchNativeDraftState(state, a, { field: 'pair', value: 'btc-xmr' });
 assert.equal(state.draft.pay, 'privacy'); assert.equal(state.draft.pair, 'btc-xmr');
 const restored = replaceNativeDraftState(initialNativeDraftState(a), a, JSON.parse(JSON.stringify(state.draft)));
 assert.equal(restored.draft.pay, 'privacy');
 assert.throws(() => patchNativeDraftState(state, a, { field: 'pay', value: 'both' }));
 assert.equal(reconcileNativeDraftState(state, b).draft.pay, undefined);
});


test('selecting a pay asset saves the pair and direction together and clears old amounts', () => {
 let state = patchNativeDraftState(initialNativeDraftState(a), a, {field:'sendLtc', value:'3'});
 state = patchNativeDraftState(state, a, {field:'pair', value:'btc-xmr', pay:'privacy'});
 assert.equal(state.draft.pair, 'btc-xmr');
 assert.equal(state.draft.pay, 'privacy');
 assert.notEqual(state.draft.sendLtc, '3');
 assert.ok(state.editedFields.includes('pair'));
 state = patchNativeDraftState(state, a, {field:'pair', value:'btc-xmr', pay:'utxo'});
 assert.equal(state.draft.pay, 'utxo');
});
