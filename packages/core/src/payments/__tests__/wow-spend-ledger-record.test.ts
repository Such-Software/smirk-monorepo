import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { concatBytes, hexToBytes } from '@noble/hashes/utils';
import { canonicalJson } from '../../state/session-state';
import { XMR_SPEND_ALGORITHM32, privacyLedgerNamespace, WOW_SPEND_ALGORITHM32, wowLedgerDigest, wowLedgerNamespace, wowSpendPlanDigest, wowSpendPreparationDigest,
  type WowFollowerPurpose, WowLedgerRefusal, assertWowBroadcastTransition, appendWowBroadcastIntent, settleWowBroadcastIntent, wowWalletPublicIdentity, wowSpendContext, validateWowNativeSummary, transitionWowSpendRecord, validateWowLedgerSnapshot,
  type WowSpendPlan, type WowSpendRecord, type WalletWowLedgerSnapshot } from '../wow-spend-ledger-record';
const bytes = (value: string) => new TextEncoder().encode(value), h = (value: string) => wowLedgerDigest(bytes(value));
function fixture() {
  const ring = Array.from({ length: 22 }, (_, index) => ({ globalIndex: String(index), key32: h(`public-key-${index}`), commitment32: h(`public-commitment-${index}`) }));
  const plan: WowSpendPlan = { schema: 1, asset: 'wow', network: 'mainnet', algorithm32: WOW_SPEND_ALGORITHM32, walletPublicSpend32: h('public spend'), walletPublicView32: h('public view'),
    inputs: [{ publicKey32: ring[2]!.key32, transactionPublicKey32: h('public transaction'), outputIndex: 1, globalIndex: '2', amount: '10000', commitment32: ring[2]!.commitment32,
      subaddress: { major: 0, minor: 1 }, keyImage32: h('public image'), source: null, ring }], recipient: { address: 'WW', amount: '9000' },
    change: { address: 'XX', subaddress: { major: 0, minor: 0 } }, feeRate: '1', feeMask: '1', maxFee: '1000', unlockTime: '0', memo: null };
  const row: WowSpendRecord = { id32: h('public operation'), kind: 'OrdinaryWow', phase: 'Reserved', plan, planDigest32: wowSpendPlanDigest(plan), preparation: null, signed: null, observation: null,
    authorityHistory: [{ session32: h('public session'), walletGeneration: 0, providerGeneration: 0, clientGeneration: 0, backendIdentity32: h('public backend'), url: 'https://fixture.invalid', dialect: 'namespaced', fence: h('public fence'), reservationRevision: 1, validUntil: '1999999999' }] };
  const snapshot: WalletWowLedgerSnapshot = { schema: 1, namespace: wowLedgerNamespace(h('public fingerprint')), genesis: h('public genesis'), revision: 1, fence: h('public fence'), operations: [row] };
  const recipe = bytes('public dummy recipe, not native encoding'), wire = bytes('public dummy wire, not a transaction');
  const summary = { schema: 1, algorithm32: plan.algorithm32, namespace32: snapshot.namespace, genesis32: snapshot.genesis, operation32: row.id32, planDigest32: row.planDigest32,
    walletPublicIdentity32: wowWalletPublicIdentity(plan), completeContext32: h('public complete context'), preparationDigest32: wowSpendPreparationDigest(recipe), unsignedDigest32: h('public unsigned'), fee: '500', keyImages32: [plan.inputs[0]!.keyImage32] };
  return { snapshot, row, recipe, wire, summary };
}
test('XMR context binds its type6 ring16 algorithm and rejects WOW headers, rows, preparation and rings', () => {
  const legacy=fixture(), plan:WowSpendPlan={...legacy.row.plan,asset:'xmr',algorithm32:XMR_SPEND_ALGORITHM32,
    inputs:legacy.row.plan.inputs.map(input=>({...input,ring:input.ring.slice(0,16)}))};
  const row:WowSpendRecord={...legacy.row,kind:'OrdinaryXmr',plan,planDigest32:wowSpendPlanDigest(plan)};
  const snapshot:WalletWowLedgerSnapshot={...legacy.snapshot,asset:'xmr',namespace:privacyLedgerNamespace(h('public fingerprint'),'xmr'),operations:[row]};
  const context=JSON.parse(wowSpendContext(snapshot,row));
  assert.equal(context.plan.asset,'xmr'); assert.equal(context.algorithm32,XMR_SPEND_ALGORITHM32);
  assert.equal(context.plan.inputs[0].ring.length,16);
  assert.notEqual(row.planDigest32,legacy.row.planDigest32);
  assert.notEqual(wowWalletPublicIdentity(plan),wowWalletPublicIdentity(legacy.row.plan));
  assert.notEqual(wowSpendPreparationDigest(legacy.recipe,'xmr'),wowSpendPreparationDigest(legacy.recipe));
  assert.throws(()=>validateWowLedgerSnapshot({...snapshot,asset:undefined},snapshot.namespace));
  assert.throws(()=>validateWowLedgerSnapshot({...snapshot,operations:[legacy.row]},snapshot.namespace));
  assert.throws(()=>wowSpendPlanDigest({...plan,algorithm32:WOW_SPEND_ALGORITHM32}));
  assert.throws(()=>wowSpendPlanDigest({...plan,inputs:legacy.row.plan.inputs}));
  const summary={...legacy.summary,algorithm32:XMR_SPEND_ALGORITHM32,namespace32:snapshot.namespace,
    planDigest32:row.planDigest32,walletPublicIdentity32:wowWalletPublicIdentity(plan),preparationDigest32:wowSpendPreparationDigest(legacy.recipe,'xmr')};
  assert.equal(validateWowNativeSummary(JSON.stringify(summary),snapshot,row,legacy.recipe).algorithm32,XMR_SPEND_ALGORITHM32);
  assert.throws(()=>validateWowNativeSummary(JSON.stringify({...summary,preparationDigest32:legacy.summary.preparationDigest32}),snapshot,row,legacy.recipe));
});
test('a swap funding reservation and an ordinary send cannot persist the same input', () => {
  for (const asset of ['xmr', 'wow'] as const) {
    const { snapshot, row } = fixture();
    const plan: WowSpendPlan = asset === 'xmr'
      ? { ...row.plan, asset, algorithm32: XMR_SPEND_ALGORITHM32,
        inputs: row.plan.inputs.map(input => ({ ...input, ring: input.ring.slice(0, 16) })) }
      : row.plan;
    const ordinary: WowSpendRecord = { ...row, kind: asset === 'xmr' ? 'OrdinaryXmr' : 'OrdinaryWow',
      plan, planDigest32: wowSpendPlanDigest(plan) };
    const swap: WowSpendRecord = { ...ordinary, id32: h('distinct swap funding operation'),
      kind: asset === 'xmr' ? 'FollowerXmr' : 'FollowerWow',
      purpose: { schema: 1, bindingDigest32: h('binding'), targetDigest32: h('target'),
        recoveryPolicyDigest32: h('policy'), baseCapsuleDigest32: h('capsule'), queryDigest32: h('query') } };
    const ledger: WalletWowLedgerSnapshot = { ...snapshot, ...(asset === 'xmr' ? { asset } : {}),
      namespace: privacyLedgerNamespace(h('public fingerprint'), asset) };
    assert.equal(validateWowLedgerSnapshot({ ...ledger, operations: [ordinary] }, ledger.namespace).operations.length, 1);
    assert.equal(validateWowLedgerSnapshot({ ...ledger, operations: [swap] }, ledger.namespace).operations.length, 1);
    for (const operations of [[ordinary, swap], [swap, ordinary]]) {
      assert.throws(() => validateWowLedgerSnapshot({ ...ledger, operations }, ledger.namespace),
        error => error instanceof WowLedgerRefusal && error.cause === 'conflicting_holds');
    }
  }
});
test('Core and Rust consume the same public canonical and domain vectors', async () => {
  const vector = JSON.parse(await readFile(new URL('../../../../../crates/smirk-wasm/tests/fixtures/wow-spend-canonical-v1.json', import.meta.url), 'utf8'));
  assert.equal(canonicalJson(vector.contextInput), vector.canonicalContextUtf8);
  assert.equal(canonicalJson(vector.contextInput.plan), vector.canonicalPlanUtf8);
  assert.equal(WOW_SPEND_ALGORITHM32, vector.algorithm32);
  assert.equal(wowLedgerDigest(concatBytes(bytes('Smirk/wallet/WOW/mainnet/spend-plan/v1\0'), bytes(vector.canonicalPlanUtf8))), vector.planDigest32);
  // The shared fixture explicitly contains dummy bindings, not a valid wallet plan.
  assert.equal(wowWalletPublicIdentity(vector.contextInput.plan), wowLedgerDigest(concatBytes(bytes('Smirk/wallet/WOW/mainnet/public-identity/v1\0'),
    hexToBytes(vector.contextInput.plan.walletPublicSpend32), hexToBytes(vector.contextInput.plan.walletPublicView32))));
  assert.equal(wowSpendPreparationDigest(hexToBytes(vector.publicDummyHex)), vector.publicDummyPreparationDigest32);
  assert.equal(wowLedgerDigest(hexToBytes(vector.unsignedDummyHex)), vector.unsignedDigest32);
});
test('context selects only the exact authenticated ordinary record and copies complete plan bindings', () => {
  const { snapshot, row } = fixture(); const context = JSON.parse(wowSpendContext(snapshot, row));
  assert.equal(context.operation32, row.id32); assert.equal(context.namespace32, snapshot.namespace); assert.equal(context.genesis32, snapshot.genesis);
  assert.deepEqual(context.plan, row.plan); assert.equal(context.walletPublicIdentity32, wowWalletPublicIdentity(row.plan));
  assert.throws(() => wowSpendContext(snapshot, { ...row, id32: h('other') }));
  assert.throws(() => wowSpendContext(snapshot, { ...row, plan: { ...row.plan, feeRate: '2' } }));
});
test('native summary binds every context identity and rejects extra fields and malformed fees', () => {
  const { snapshot, row, recipe, summary } = fixture(); assert.ok(Object.isFrozen(validateWowNativeSummary(JSON.stringify(summary), snapshot, row, recipe)));
  for (const key of ['algorithm32', 'namespace32', 'genesis32', 'operation32', 'planDigest32', 'walletPublicIdentity32', 'preparationDigest32'])
    assert.throws(() => validateWowNativeSummary(JSON.stringify({ ...summary, [key]: h('changed') }), snapshot, row, recipe));
  for (const value of [{ ...summary, schema: 2 }, { ...summary, extra: true }, { ...summary, fee: '0500' }, { ...summary, fee: '1001' }, { ...summary, keyImages32: [h('other image')] },
    { ...summary, completeContext32: '00'.repeat(32) }, { ...summary, unsignedDigest32: 'invalid' }])
    assert.throws(() => validateWowNativeSummary(JSON.stringify(value), snapshot, row, recipe));
  assert.throws(() => validateWowNativeSummary(JSON.stringify(summary), snapshot, row, bytes('other recipe')));
});
test('native Signed summary binds exact raw bytes and requires txid fields only in signed mode', () => {
  const { snapshot, row, recipe, wire, summary } = fixture(), signed = { ...summary, txid32: h('public txid'), wireDigest32: wowLedgerDigest(wire) };
  assert.equal(validateWowNativeSummary(JSON.stringify(signed), snapshot, row, recipe, wire).txid32, signed.txid32);
  assert.throws(() => validateWowNativeSummary(JSON.stringify(summary), snapshot, row, recipe, wire));
  assert.throws(() => validateWowNativeSummary(JSON.stringify(signed), snapshot, row, recipe));
  assert.throws(() => validateWowNativeSummary(JSON.stringify(signed), snapshot, row, recipe, bytes('different')));
});
test('Started cannot restart preparation, release a hold, or skip complete preparation', () => {
  const { row } = fixture(), started = transitionWowSpendRecord(row, 'PreparingStarted');
  for (const phase of ['Reserved', 'PreparingStarted', 'ReleasedBeforePreparation', 'SigningStarted', 'Signed'] as const)
    assert.throws(() => transitionWowSpendRecord(started, phase));
  assert.throws(() => transitionWowSpendRecord(started, 'Prepared'));
  assert.equal(transitionWowSpendRecord(row, 'ReleasedBeforePreparation').phase, 'ReleasedBeforePreparation');
});
test('only an interrupted ordinary unsigned preparation can release its hold before signing', () => {
  const { snapshot, row }=fixture(),started=transitionWowSpendRecord(row,'PreparingStarted');
  const released=transitionWowSpendRecord(started,'ReleasedBeforeSigning');
  assert.equal(released.phase,'ReleasedBeforeSigning');assert.equal(released.preparation,null);assert.equal(released.signed,null);
  const another={...row,id32:h('another operation')};
  assert.equal(validateWowLedgerSnapshot({...snapshot,operations:[released,another]},snapshot.namespace).operations.length,2);
  for(const kind of ['ControlledWow','FollowerWow'] as const)
    assert.throws(()=>transitionWowSpendRecord({...started,kind},'ReleasedBeforeSigning'));
  for(const phase of ['Reserved','Signed'] as const)
    assert.throws(()=>transitionWowSpendRecord({...started,phase},'ReleasedBeforeSigning'));
  assert.throws(()=>transitionWowSpendRecord(released,'PreparingStarted'));
  assert.throws(()=>validateWowLedgerSnapshot({...snapshot,operations:[{...released,kind:'ControlledWow'}]},snapshot.namespace));
});
test('a prepared hold that was never signed releases and discards its recipe; a signed one cannot', () => {
  const { snapshot, row, recipe, wire, summary } = fixture();
  const prep = { algorithm32: summary.algorithm32, completeContext32: summary.completeContext32, digest32: summary.preparationDigest32, recipeHex: Buffer.from(recipe).toString('hex'), feeAtoms: summary.fee, keyImages: summary.keyImages32, unsignedDigest32: summary.unsignedDigest32 };
  const prepared = transitionWowSpendRecord(transitionWowSpendRecord(row, 'PreparingStarted'), 'Prepared', prep), signing = transitionWowSpendRecord(prepared, 'SigningStarted');
  for (const held of [prepared, signing]) {
    const released = transitionWowSpendRecord(held, 'ReleasedBeforeSigning');
    assert.equal(released.phase, 'ReleasedBeforeSigning'); assert.equal(released.preparation, null); assert.equal(released.signed, null);
    assert.equal(validateWowLedgerSnapshot({ ...snapshot, operations: [released] }, snapshot.namespace).operations[0]!.phase, 'ReleasedBeforeSigning');
    for (const phase of ['Reserved', 'PreparingStarted', 'Prepared', 'SigningStarted', 'Signed'] as const)
      assert.throws(() => transitionWowSpendRecord(released, phase, prep));
    for (const kind of ['ControlledWow', 'FollowerWow'] as const)
      assert.throws(() => transitionWowSpendRecord({ ...held, kind }, 'ReleasedBeforeSigning'));
  }
  const signedIntent = { wireHex: Buffer.from(wire).toString('hex'), txid: h('public txid'), wireDigest32: wowLedgerDigest(wire), preparationDigest32: prep.digest32, attempts: [] };
  const signed = transitionWowSpendRecord(signing, 'Signed', prep, signedIntent);
  assert.throws(() => transitionWowSpendRecord(signed, 'ReleasedBeforeSigning'));
  assert.throws(() => transitionWowSpendRecord(signing, 'ReleasedBeforeSigning', prep, signedIntent));
});
test('full preparation survives SigningStarted and Signed; terminal states cannot author again', () => {
  const { snapshot, row, recipe, wire, summary } = fixture();
  const prep = { algorithm32: summary.algorithm32, completeContext32: summary.completeContext32, digest32: summary.preparationDigest32, recipeHex: Buffer.from(recipe).toString('hex'), feeAtoms: summary.fee, keyImages: summary.keyImages32, unsignedDigest32: summary.unsignedDigest32 };
  const started = transitionWowSpendRecord(row, 'PreparingStarted'), prepared = transitionWowSpendRecord(started, 'Prepared', prep), signing = transitionWowSpendRecord(prepared, 'SigningStarted');
  assert.equal(signing.preparation, prep);
  const signed = transitionWowSpendRecord(signing, 'Signed', prep, { wireHex: Buffer.from(wire).toString('hex'), txid: h('public txid'), wireDigest32: wowLedgerDigest(wire), preparationDigest32: prep.digest32, attempts: [] });
  assert.equal(validateWowLedgerSnapshot({ ...snapshot, operations: [signed] }, snapshot.namespace).operations[0]!.phase, 'Signed');
  for (const terminal of [signed, transitionWowSpendRecord(row, 'ReleasedBeforePreparation')]) for (const phase of ['Reserved', 'PreparingStarted', 'Prepared', 'SigningStarted', 'Signed', 'ReleasedBeforePreparation'] as const)
    assert.throws(() => transitionWowSpendRecord(terminal, phase));
  assert.throws(() => transitionWowSpendRecord(signing, 'Signed', { ...prep, completeContext32: h('changed context') }, signed.signed));
  const saved = { ...snapshot, operations: [prepared] };
  assert.throws(() => validateWowNativeSummary(JSON.stringify({ ...summary, completeContext32: h('changed') }), saved, prepared, recipe));
});


function broadcastRecord() {
  const f = fixture(), prep = { algorithm32: f.summary.algorithm32, completeContext32: f.summary.completeContext32,
    digest32: f.summary.preparationDigest32, recipeHex: Buffer.from(f.recipe).toString('hex'), feeAtoms: f.summary.fee,
    keyImages: f.summary.keyImages32, unsignedDigest32: f.summary.unsignedDigest32 };
  const row: WowSpendRecord = { ...f.row, phase: 'Signed', preparation: prep,
    signed: { wireHex: Buffer.from(f.wire).toString('hex'), txid: h('public txid'), wireDigest32: wowLedgerDigest(f.wire), preparationDigest32: prep.digest32, attempts: [] } };
  const attempt = { id32: h('attempt'), wireDigest32: row.signed!.wireDigest32, authority: row.authorityHistory[0]!, state: 'intent' as const };
  return { ...f, row, attempt };
}
test('broadcast intent belongs to exact cached wire and retained authority; terminal attempts cannot rearm', () => {
  const { row, attempt, snapshot } = broadcastRecord(), intent = appendWowBroadcastIntent(row, attempt);
  assertWowBroadcastTransition(row, intent);
  assert.equal(validateWowLedgerSnapshot({ ...snapshot, operations: [intent] }, snapshot.namespace).operations[0]!.signed!.attempts[0]!.state, 'intent');
  for (const changed of [{ ...attempt, wireDigest32: h('other wire') }, { ...attempt, authority: { ...attempt.authority, fence: h('other fence') } }, { ...attempt, state: 'submitted' as const }])
    assert.throws(() => appendWowBroadcastIntent(row, changed));
  for (const state of ['submitted', 'unknown'] as const) {
    const terminal = settleWowBroadcastIntent(intent, attempt.id32, state); assertWowBroadcastTransition(intent, terminal);
    assert.deepEqual(settleWowBroadcastIntent(terminal, attempt.id32, state), terminal);
    assert.throws(() => settleWowBroadcastIntent(terminal, attempt.id32, state === 'submitted' ? 'unknown' : 'submitted'));
    assert.throws(() => appendWowBroadcastIntent(terminal, { ...attempt, id32: h('retry') }));
    for (const changed of [{ ...terminal, signed: { ...terminal.signed!, attempts: [] } },
      { ...terminal, signed: { ...terminal.signed!, attempts: [{ ...attempt, state: 'intent' as const }] } },
      { ...terminal, signed: { ...terminal.signed!, wireHex: '00' } },
      { ...terminal, signed: { ...terminal.signed!, attempts: [{ ...terminal.signed!.attempts[0]!, id32: h('replacement') }] } }])
      assert.throws(() => assertWowBroadcastTransition(terminal, changed));
  }
  const foreign = { ...intent, signed: { ...intent.signed!, attempts: [{ ...attempt, authority: { ...attempt.authority, session32: h('foreign') } }] } };
  assert.throws(() => validateWowLedgerSnapshot({ ...snapshot, operations: [foreign] }, snapshot.namespace));
});


test('FollowerWow requires immutable purpose through every persisted phase without changing legacy rows', () => {
  const { snapshot, row } = fixture();
  const purpose:WowFollowerPurpose={schema:1,bindingDigest32:h('binding'),targetDigest32:h('target'),recoveryPolicyDigest32:h('policy'),baseCapsuleDigest32:h('capsule'),queryDigest32:h('query')};
  const follower:WowSpendRecord={...row,kind:'FollowerWow',purpose};
  const read=validateWowLedgerSnapshot({...snapshot,operations:[follower]},snapshot.namespace).operations[0]!;
  assert.deepEqual(read.purpose,purpose);assert.equal(read.kind,'FollowerWow');
  assert.equal(Object.hasOwn(validateWowLedgerSnapshot({...snapshot,operations:[row]},snapshot.namespace).operations[0]!,'purpose'),false);
  for(const changed of [{...follower,purpose:undefined},{...follower,kind:'OrdinaryWow'},{...follower,purpose:{...purpose,schema:2}}, {...row,purpose}])
    assert.throws(()=>validateWowLedgerSnapshot({...snapshot,operations:[changed]},snapshot.namespace));
  let touched=false;const hostile={...follower};Object.defineProperty(hostile,'kind',{get(){touched=true;throw new Error('synthetic accessor');}});
  assert.throws(()=>validateWowLedgerSnapshot({...snapshot,operations:[hostile]},snapshot.namespace));assert.equal(touched,false);
  for(const phase of ['Reserved','PreparingStarted','Prepared','SigningStarted','Signed','ReleasedBeforePreparation'] as const){
    const before={...follower,phase};assertWowBroadcastTransition(before,{...before,authorityHistory:[...before.authorityHistory,{...before.authorityHistory[0]!,reservationRevision:2}]});
    for(const after of [{...before,kind:'OrdinaryWow' as const,purpose:undefined},{...before,purpose:undefined},{...before,purpose:{...purpose,queryDigest32:h('replacement query')}}, {...before,purpose:{...purpose,bindingDigest32:h('replacement binding')}}])
      assert.throws(()=>assertWowBroadcastTransition(before,after));
  }
  const started=transitionWowSpendRecord(follower,'PreparingStarted');assert.deepEqual(started.purpose,purpose);assert.equal(started.kind,'FollowerWow');
  assert.throws(()=>validateWowLedgerSnapshot({...snapshot,operations:[row,{...row,kind:'FollowerWow',purpose}]},snapshot.namespace));
});

test('controlled ordinary rows retain their kind and cannot be read as unclassified sends', () => {
  const { snapshot, row } = fixture(), controlled: WowSpendRecord = { ...row, kind: 'ControlledWow' };
  const state = { ...snapshot, operations: [controlled] };
  assert.equal(validateWowLedgerSnapshot(state, state.namespace).operations[0]!.kind, 'ControlledWow');
  const started = transitionWowSpendRecord(controlled, 'PreparingStarted');
  assert.equal(started.kind, 'ControlledWow');
  assert.throws(() => assertWowBroadcastTransition(controlled, { ...controlled, kind: 'OrdinaryWow' }));
  assert.throws(() => validateWowLedgerSnapshot({ ...state, operations: [{ ...controlled, kind: 'UnrecognizedWow' as never }] }, state.namespace));
});

test('explicit sweep intent is authenticated without changing legacy rows or native contexts', () => {
  const {snapshot,row,recipe,summary}=fixture(),sweep:WowSpendRecord={...row,sweep:true};
  const saved={...snapshot,operations:[sweep]};
  assert.equal(validateWowLedgerSnapshot(saved,snapshot.namespace).operations[0]!.sweep,true);
  assert.equal(wowSpendContext(saved,sweep),wowSpendContext(snapshot,row));
  assert.deepEqual(validateWowLedgerSnapshot(snapshot,snapshot.namespace),snapshot);
  assert.throws(()=>assertWowBroadcastTransition(row,sweep));
  assert.throws(()=>assertWowBroadcastTransition(sweep,row));
  assert.doesNotThrow(()=>assertWowBroadcastTransition(sweep,transitionWowSpendRecord(sweep,'PreparingStarted')));
  for(const value of [false,null,'true'])assert.throws(()=>validateWowLedgerSnapshot({...snapshot,operations:[{...row,sweep:value}]},snapshot.namespace));
  assert.throws(()=>validateWowLedgerSnapshot({...snapshot,operations:[{...sweep,kind:'FollowerWow'}]},snapshot.namespace));
  assert.throws(()=>validateWowNativeSummary(JSON.stringify(summary),saved,sweep,recipe));
  assert.equal(validateWowNativeSummary(JSON.stringify(summary),snapshot,row,recipe).fee,'500');
  assert.equal(validateWowNativeSummary(JSON.stringify({...summary,fee:'1000'}),saved,sweep,recipe).fee,'1000');
  const prep={algorithm32:summary.algorithm32,completeContext32:summary.completeContext32,digest32:summary.preparationDigest32,recipeHex:Buffer.from(recipe).toString('hex'),feeAtoms:'500',keyImages:summary.keyImages32,unsignedDigest32:summary.unsignedDigest32};
  assert.doesNotThrow(()=>validateWowLedgerSnapshot({...snapshot,operations:[{...row,phase:'Prepared',preparation:prep}]},snapshot.namespace));
  assert.throws(()=>validateWowLedgerSnapshot({...saved,operations:[{...sweep,phase:'Prepared',preparation:prep}]},snapshot.namespace));
});
