import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { admitControlledSend, controlledFeePlanDigest, assertAdmittedSendOwner, preparedSend, submitControlled, type AdmittedSend, type DurableSendSink } from '../send-broadcast-checkpoint';
import { privacySpendKind, WOW_LEDGER_MAX_OPERATIONS, WOW_LEDGER_MAX_PREPARATION, WOW_LEDGER_MAX_WIRE, allWowLedgerRows, WowLedgerRefusal, wowLedgerDigest } from '../wow-spend-ledger-record';

import { canonicalJson } from '../../state/session-state';
import { assertOrdinaryLedgerBudget } from '../spend-ledger-backup';

function compileAssetClosure(...args:string[]){ const body=args.pop()!; return (...values:unknown[])=>new Function(...args,'privacySpendKind',body)(...values,privacySpendKind); }
const h = (value: string) => wowLedgerDigest(new TextEncoder().encode(value));
async function sourcePart(name: string, method = false): Promise<string> {
  const source = await readFile(new URL('../wow-spend-ledger.ts', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('ledger.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const cls = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'WalletWowSpendGate');
  assert.ok(cls && ts.isClassDeclaration(cls));
  const found = method ? cls.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(tree) === name)
    : tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(found);
  return ts.transpileModule(method ? `class Probe {${found.getText(tree)}}; return Probe` : `${found.getText(tree)}; return ${name}`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

async function harness(skipFeePlan=false) {
  const events: string[] = [];
  const wallet = { fingerprint: h('wallet'), addresses: { wow: 'WW' } };
  let changed = false, prepare: DurableSendSink['prepare'] = async statement => {
    events.push('prepare'); return { status: 'fresh', admissionId: statement.admissionId, txid: statement.txid, wireSha256: statement.wireSha256 };
  };
  let outcome: 'submitted' | 'unknown' = 'submitted', outcomeAck = true;
  const sink: DurableSendSink = {
    async authorizeFeePlan(context,plan){return {status:'authorized',admissionId:'synthetic-admission',operationId:context.review.operationId,planSha256:controlledFeePlanDigest(plan)};},
    async admit(context) { events.push('admit'); return { status: 'fresh', admissionId: 'synthetic-admission', operationId: context.review.operationId, contextSha256: context.contextSha256 }; },
    prepare: statement => prepare(statement),
    async recordOutcome(statement, state) { events.push(`outcome:${state}`); if (!outcomeAck) throw Error('synthetic sink unavailable');
      return { status: 'durable', admissionId: statement.admissionId, txid: statement.txid, wireSha256: statement.wireSha256 }; },
  };
  const controlled = admitControlledSend({ mode: 'durable-required', review: { caseId: 'synthetic-case', reviewId: 'synthetic-review',
    operationId: 'synthetic-operation', walletFingerprint: wallet.fingerprint, backendUrl: 'https://fixture.invalid', validUntil: Date.now() + 60000 }, sink },
    wallet.fingerprint, 'https://fixture.invalid', () => { if (changed) throw Error('changed wallet or backend'); },
    { asset: 'wow', sourceAddress: 'WW', destination: 'XX', requestedAmountAtomic: '9000', sweep: false });
  await controlled.admit();
  if(!skipFeePlan)await controlled.authorizeFeePlan({asset:'wow',sourceAddress:'WW',destination:'XX',amountAtomic:'9000',maxFeeAtomic:'5000',inputIds:[h('input')],sweep:false});
  const ref = Object.freeze({ type: 'wow-spend-operation', operation32: h('operation') });
  const wireHex = 'deadbeef', row = { kind: 'ControlledWow', phase: 'Signed', plan: { asset:'wow', recipient: { address: 'XX', amount: '9000' },
    inputs: [{ keyImage32: h('input') }] }, preparation: { feeAtoms: '500' }, signed: { wireHex, wireDigest32: wowLedgerDigest(new Uint8Array([0xde,0xad,0xbe,0xef])), txid: h('tx'), attempts: [] as Array<{state:string}> } };
  const session = { gate:{asset:'wow'}, wallet, busy: false, poisoned: false, tasks: new Set<Promise<unknown>>(), admission: { async close() {} }, current() { if (changed) throw new WowLedgerRefusal('wallet_changed'); } };
  const fail = (cause: string): never => { throw new WowLedgerRefusal(cause); };
  const controlledRefs = new WeakMap<object, unknown>([[ref, controlled]]);
  const controlledClaims = new WeakMap<object, unknown>([[controlled, { session, reference: ref, state: 'reserved' }]]);
  const assertControlledWow = compileAssetClosure('assertAdmittedSendOwner', 'api', 'fail', await sourcePart('assertControlledWow'))(
    assertAdmittedSendOwner, { getBaseUrl: () => 'https://fixture.invalid' }, fail);
  const assertControlledReference = compileAssetClosure('controlledClaims', 'controlledRefs', 'fail', await sourcePart('assertControlledReference'))(
    controlledClaims, controlledRefs, fail);
  const queueOperation = compileAssetClosure('WowLedgerRefusal', await sourcePart('queueOperation'))(WowLedgerRefusal);
  const summary = () => ({ state: row.signed.attempts.at(-1)?.state ?? 'unattempted', txid32: row.signed.txid });
  const Probe = compileAssetClosure('controlledRefs', 'ordinaryOperationRow', 'assertControlledWow', 'assertControlledReference', 'queueOperation', 'preparedSend', 'submitControlled',
    'broadcastCachedSigned', 'signedBroadcastSummary', 'operationRow', 'fail', await sourcePart('broadcastControlledSignedOnce', true))(
      controlledRefs, () => row, assertControlledWow, assertControlledReference, queueOperation, preparedSend, submitControlled,
      async () => { events.push('broadcast'); row.signed.attempts.push({ state: outcome }); return summary(); }, summary, () => row, fail);
  const probe = new Probe(); probe.asset='wow'; probe.operationSession = () => session;
  return { events, sink, controlled, ref, row, probe, setPrepare(value: DurableSendSink['prepare']) { prepare = value; },
    setOutcome(value: 'submitted' | 'unknown') { outcome = value; }, refuseOutcome() { outcomeAck = false; }, change() { changed = true; } };
}

async function reservationHarness(controlled: AdmittedSend) {
  const fail = (cause: string): never => { throw new WowLedgerRefusal(cause); };
  const session = { gate:{asset:'wow'}, wallet: { fingerprint: controlled.context.walletFingerprint, addresses: { wow: controlled.context.sourceAddress } },
    snapshot: { revision: 0, operations: [] as Array<{ id32: string; phase: string }> }, confirmedOrdinary: new Set<string>(), busy: false, current() {},
    controlledBindings: new Map(), authority: () => ({}) };
  const plan = { asset:'wow', recipient: { address: controlled.context.destination, amount: controlled.context.requestedAmountAtomic }, maxFee:'5000', inputs: [{keyImage32:h('input')}] };
  const controlledClaims = new WeakMap<object, unknown>(), controlledRefs = new WeakMap<object, unknown>();
  const controlledQueryPermit = Symbol('query'), events: string[] = [];
  const assertControlledWow = compileAssetClosure('assertAdmittedSendOwner', 'api', 'fail', await sourcePart('assertControlledWow'))(
    assertAdmittedSendOwner, { getBaseUrl: () => controlled.context.backendUrl }, fail);
  const assertControlledReference = compileAssetClosure('controlledClaims', 'controlledRefs', 'fail', await sourcePart('assertControlledReference'))(
    controlledClaims, controlledRefs, fail);
  const ordinaryWowStorageBudget = compileAssetClosure('WOW_LEDGER_MAX_PREPARATION', 'WOW_LEDGER_MAX_WIRE', 'canonicalJson', 'assertOrdinaryLedgerBudget', 'fail', await sourcePart('ordinaryWowStorageBudget'))(
    WOW_LEDGER_MAX_PREPARATION, WOW_LEDGER_MAX_WIRE, canonicalJson, assertOrdinaryLedgerBudget, fail);
  let id = 0;
  const Reserve = compileAssetClosure('controlledClaims', 'controlledRefs', 'controlledQueryPermit', 'assertAdmittedSendOwner', 'assertControlledWow',
    'assertControlledReference', 'validateWowSpendPlan', 'WOW_LEDGER_MAX_OPERATIONS', 'qualifiedAdmission', 'assertNoUnresolvedOrdinary',
    'assertLocalOrdinaryOwnership', 'exactOrdinarySweepPlans', 'randomId', 'operationRef', 'queueOperation', 'rotateOperationFence', 'wowSpendPlanDigest',
    'persistOperationSnapshot', 'operationSummary', 'operationRow', 'fail', 'ordinaryWowStorageBudget', await sourcePart('reserveOrdinary', true))(
      controlledClaims, controlledRefs, controlledQueryPermit, assertAdmittedSendOwner, assertControlledWow, assertControlledReference,
      (value: unknown) => value, WOW_LEDGER_MAX_OPERATIONS, () => true, () => {}, () => {}, new WeakSet(), () => h(`operation-${++id}`),
      (_session: unknown, operation32: string) => Object.freeze({ type: 'wow-spend-operation', operation32 }),
      (_session: unknown, work: () => Promise<unknown>) => Promise.resolve().then(work), async () => {}, () => h('plan'),
      async (_session: unknown, next: typeof session.snapshot) => { events.push('reserved'); session.snapshot = next; },
      (row: { phase: string }) => ({ phase: row.phase }),
      (_session: unknown, reference: { operation32: string }) => session.snapshot.operations.find(row => row.id32 === reference.operation32), fail, ordinaryWowStorageBudget);
  const reserve = new Reserve(); reserve.asset='wow'; reserve.operationSession = () => session;
  const refresh = compileAssetClosure('observeOrdinaryInclusion', 'observeOrdinaryConflict', await sourcePart('refreshObservedOrdinary'))(
    () => { throw Error('unexpected inclusion read'); }, () => { throw Error('unexpected conflict read'); });
  const Query = compileAssetClosure('controlledClaims', 'controlledQueryPermit', 'assertControlledWow', 'queryOrdinaryPlan',
    'WOW_LEDGER_MAX_OPERATIONS', 'refreshObservedOrdinary', 'assertNoUnresolvedOrdinary', 'fail', await sourcePart('reserveOrdinaryWalletSend', true))(
      controlledClaims, controlledQueryPermit, assertControlledWow, async () => { events.push('query'); return plan; },
      WOW_LEDGER_MAX_OPERATIONS, refresh, () => {}, fail);
  const query = new Query(); query.asset='wow'; query.operationSession = () => session; query.reserveOrdinary = reserve.reserveOrdinary.bind(reserve);
  const request = { recipient: controlled.context.destination, amountAtomic: controlled.context.requestedAmountAtomic,
    sweep: false, excludedKeyImages: new Set<string>() };
  return { reserve, query, request, plan, events, session };
}

test('controlled WOW waits for durable prepare before the retained wire can broadcast', async () => {
  const f = await harness();
  let release!: () => void;
  f.setPrepare(statement => new Promise(resolve => { f.events.push('prepare-held');
    assert.equal(statement.signedWire, f.row.signed.wireHex);
    release = () => resolve({ status: 'fresh', admissionId: statement.admissionId, txid: statement.txid, wireSha256: statement.wireSha256 });
  }));
  const pending = f.probe.broadcastControlledSignedOnce({}, f.ref, f.controlled);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.events.includes('broadcast'), false);
  release();
  const result = await pending;
  assert.equal(result.outcome.ok, true);
  assert.deepEqual(f.events, ['admit', 'prepare-held', 'broadcast', 'outcome:submitted']);
});

test('refused durable prepare and changed session leave the signed WOW wire unbroadcast', async () => {
  const refused = await harness();
  refused.setPrepare(async statement => ({ status: 'fresh', admissionId: 'wrong', txid: statement.txid, wireSha256: statement.wireSha256 }));
  const denied = await refused.probe.broadcastControlledSignedOnce({}, refused.ref, refused.controlled);
  assert.equal(denied.outcome.ok, false);
  assert.equal(refused.events.includes('broadcast'), false);
  const changed = await harness();
  changed.setPrepare(async statement => { changed.change(); return { status: 'fresh', admissionId: statement.admissionId, txid: statement.txid, wireSha256: statement.wireSha256 }; });
  const expired = await changed.probe.broadcastControlledSignedOnce({}, changed.ref, changed.controlled);
  assert.equal(expired.outcome.ok, false);
  assert.equal(changed.events.includes('broadcast'), false);
});

test('unknown controlled WOW outcome records durable uncertainty without another broadcast', async () => {
  const f = await harness(); f.setOutcome('unknown');
  const result = await f.probe.broadcastControlledSignedOnce({}, f.ref, f.controlled);
  assert.equal(result.outcome.ok, false);
  assert.equal(result.broadcast.state, 'unknown');
  assert.deepEqual(f.events, ['admit', 'prepare', 'broadcast', 'outcome:unknown']);
  const again = await f.probe.broadcastControlledSignedOnce({}, f.ref, f.controlled);
  assert.equal(again.outcome.ok, false);
  assert.equal(f.events.filter(event => event === 'broadcast').length, 1);
});

test('controlled WOW cannot report success when the broadcast outcome is not durable', async () => {
  const f = await harness(); f.refuseOutcome();
  const result = await f.probe.broadcastControlledSignedOnce({}, f.ref, f.controlled);
  assert.equal(result.outcome.ok, false);
  assert.deepEqual(f.events, ['admit', 'prepare', 'broadcast', 'outcome:submitted']);
  const again = await f.probe.broadcastControlledSignedOnce({}, f.ref, f.controlled);
  assert.equal(again.outcome.ok, false);
  assert.equal(f.events.filter(event => event === 'broadcast').length, 1);
});

test('a submitted admission cannot query or reserve a second controlled WOW operation', async () => {
  const f = await harness(true), r = await reservationHarness(f.controlled);
  await r.query.reserveOrdinaryWalletSend({}, r.request, f.controlled);
  assert.equal((await f.probe.broadcastControlledSignedOnce({}, f.ref, f.controlled)).outcome.ok, true);
  await assert.rejects(r.query.reserveOrdinaryWalletSend({}, r.request, f.controlled), error =>
    error instanceof WowLedgerRefusal && error.cause === 'controlled_reference_required');
  assert.throws(() => r.reserve.reserveOrdinary({}, r.plan, f.controlled), error =>
    error instanceof WowLedgerRefusal && error.cause === 'controlled_reference_required');
  assert.deepEqual(r.events, ['query', 'reserved']);
});

test('a refused durable prepare retains the admission claim before any second query', async () => {
  const f = await harness(true), r = await reservationHarness(f.controlled);
  await r.query.reserveOrdinaryWalletSend({}, r.request, f.controlled);
  f.setPrepare(async statement => ({ status: 'fresh', admissionId: 'wrong', txid: statement.txid, wireSha256: statement.wireSha256 }));
  assert.equal((await f.probe.broadcastControlledSignedOnce({}, f.ref, f.controlled)).outcome.ok, false);
  await assert.rejects(r.query.reserveOrdinaryWalletSend({}, r.request, f.controlled), error =>
    error instanceof WowLedgerRefusal && error.cause === 'controlled_reference_required');
  assert.throws(() => r.reserve.reserveOrdinary({}, r.plan, f.controlled), error =>
    error instanceof WowLedgerRefusal && error.cause === 'controlled_reference_required');
  assert.deepEqual(r.events, ['query', 'reserved']);
});

test('a second reference cannot reach controlled WOW signing with the claimed admission', async () => {
  const f = await harness(), fail = (cause: string): never => { throw new WowLedgerRefusal(cause); };
  const session = {}, other = Object.freeze({ type: 'wow-spend-operation', operation32: h('other-operation') });
  const controlledRefs = new WeakMap<object, unknown>([[f.ref, f.controlled], [other, f.controlled]]);
  const controlledClaims = new WeakMap<object, unknown>([[f.controlled, { session, reference: f.ref, state: 'reserved' }]]);
  const assertControlledReference = compileAssetClosure('controlledClaims', 'controlledRefs', 'fail', await sourcePart('assertControlledReference'))(
    controlledClaims, controlledRefs, fail);
  const Prepare = compileAssetClosure('ordinaryOperationRow', 'controlledRefs', 'assertControlledReference', 'assertControlledWow',
    'queueOperation', 'prepareSignOperation', 'fail', await sourcePart('prepareAndSignExact', true))(
      () => f.row, controlledRefs, assertControlledReference, () => {},
      () => { throw Error('second reference entered queue'); }, () => { throw Error('second reference reached signing'); }, fail);
  const gate = new Prepare(); gate.operationSession = () => session;
  assert.throws(() => gate.prepareAndSignExact({}, other), error =>
    error instanceof WowLedgerRefusal && error.cause === 'controlled_reference_required');
});

test('generic WOW broadcast and copied controlled references cannot bypass the sink', async () => {
  const f = await harness(), fail = (cause: string): never => { throw new WowLedgerRefusal(cause); };
  const Generic = compileAssetClosure('ordinaryOperationRow', 'queueOperation', 'broadcastCachedSigned', 'fail', await sourcePart('broadcastSignedOnce', true))(
    () => f.row, () => { throw Error('unexpected queue'); }, () => { throw Error('unexpected broadcast'); }, fail);
  const generic = new Generic(); generic.operationSession = () => ({});
  assert.throws(() => generic.broadcastSignedOnce({}, f.ref), error => error instanceof WowLedgerRefusal && error.cause === 'controlled_reference_required');
  assert.throws(() => f.probe.broadcastControlledSignedOnce({}, { ...f.ref }, f.controlled), error => error instanceof WowLedgerRefusal && error.cause === 'controlled_reference_required');
  assert.deepEqual(f.events, ['admit']);
});

test('a reopened controlled WOW reference can reconcile but cannot submit again', async () => {
  const f = await harness(), fail = (cause: string): never => { throw new WowLedgerRefusal(cause); };
  const route = { url: 'https://fixture.invalid', dialect: 'lws', backendIdentity32: h('backend') };
  const session = { snapshot: { revision: 1, operations: [{ ...f.row, id32: f.ref.operation32, authorityHistory: [route] }] },
    authority: () => route };
  const Resume = compileAssetClosure('allWowLedgerRows', 'queueOperation', 'rotateOperationFence', 'persistOperationRow', 'operationRef', 'fail', await sourcePart('resumeOrdinary', true))(
    allWowLedgerRows, (_session: unknown, work: () => Promise<unknown>) => work(), async () => {}, async () => {},
    (_session: unknown, id: string) => Object.freeze({ type: 'wow-spend-operation', operation32: id }), fail);
  const resumed = new Resume(); resumed.asset='wow'; resumed.operationSession = () => session;
  const reference = await resumed.resumeOrdinary({}, f.ref.operation32);
  assert.notEqual(reference, f.ref);
  assert.throws(() => f.probe.broadcastControlledSignedOnce({}, reference, f.controlled), error =>
    error instanceof WowLedgerRefusal && error.cause === 'controlled_reference_required');
  assert.deepEqual(f.events, ['admit']);
});

test('reopened signed WOW permits validation without restoring sign authority', async () => {
  const f = await harness(), fail = (cause: string): never => { throw new WowLedgerRefusal(cause); };
  const nativeOperation = compileAssetClosure('followerRow', 'fail', 'assertControlledWow', 'wowSpendContext', 'walletPrivacySpend',
    'qualificationBoundary', 'qualificationWallets', 'wowLedgerDigest', 'qualificationRefuse', await sourcePart('nativeOperation'))(
      () => {}, fail, () => { throw Error('reopened validation requested admission'); }, () => ({}),
      { forAsset:(asset:unknown)=>{assert.equal(asset,'wow');return { validatePreparation: () => 'checked', validateSigned: () => 'checked' };} }, () => {}, new WeakMap(), h, fail);
  const session = { gate:{asset:'wow'}, current() {}, snapshot: {}, controlledBindings: new Map(), wallet: {
    keys: { wow: { privateViewKey: new Uint8Array(32), privateSpendKey: new Uint8Array(32) } } } };
  assert.equal(nativeOperation(session, 'validate-preparation', f.row, new Uint8Array(1)), 'checked');
  assert.equal(nativeOperation(session, 'validate-signed', f.row, new Uint8Array(1), new Uint8Array(1)), 'checked');
  assert.throws(() => nativeOperation(session, 'sign', f.row, new Uint8Array(1)), error =>
    error instanceof WowLedgerRefusal && error.cause === 'controlled_reference_required');
});

test('unresolved ordinary and controlled WOW rows both hold the wallet', async () => {
  const fail = (cause: string): never => { throw new WowLedgerRefusal(cause); };
  const assertNoUnresolvedOrdinary = compileAssetClosure('fail', await sourcePart('assertNoUnresolvedOrdinary'))(fail);
  for (const kind of ['OrdinaryWow', 'ControlledWow']) {
    const session = { current() {}, snapshot: { operations: [{ kind, plan:{asset:'wow'}, phase: 'Signed', signed: { attempts: [{ state: 'unknown' }] } }] } };
    assert.throws(() => assertNoUnresolvedOrdinary(session), error => error instanceof WowLedgerRefusal && error.cause === 'ordinary_operation_unresolved');
    session.snapshot.operations[0]!.signed.attempts[0]!.state = 'submitted';
    assert.doesNotThrow(() => assertNoUnresolvedOrdinary(session));
  }
});


test('controlled WOW reservation retains the real storage budget before queue or write', async () => {
  const f = await harness(true), r = await reservationHarness(f.controlled);
  r.session.snapshot.operations.push({ id32: h('pending-operation'), phase: 'Reserved' });
  assert.throws(() => r.reserve.reserveOrdinary({}, r.plan, f.controlled), error =>
    error instanceof WowLedgerRefusal && error.cause === 'history_capacity');
  assert.deepEqual(r.events, []);
  assert.equal(r.session.snapshot.operations.length, 1);
});

test('maker checkpoint consumes the retained XMR draft without relay and clears transient proof bytes even on failure', async () => {
  const reference = {}, control = { assertCurrent() {} }, walletKeys = new Uint8Array(32).fill(5);
  const session = { wallet: { keys: { xmr: { privateViewKey: walletKeys, privateSpendKey: walletKeys } } }, current() {} };
  const row = { kind: 'ControlledXmr', phase: 'Signed', plan: { recipient: { address: 'recipient', amount: '100' } },
    signed: { attempts: [] as string[], txid: h('xmr'), wireHex: '0102' }, preparation: { recipeHex: '03', feeAtoms: '4' } };
  const proof = new Uint8Array(32).fill(7);
  let calls = 0;
  const Probe = compileAssetClosure('ordinaryOperationRow', 'queueOperation', 'assertControlledReference', 'assertControlledWow',
    'validateCachedSigned', 'hexToBytes', 'walletPrivacySpend', 'wowSpendContext', 'fail', await sourcePart('checkpointControlledXmrDraft', true))(
      () => row, (_session: unknown, job: () => Promise<void>) => job(), () => {}, () => {},
      () => {}, (input: string) => Uint8Array.from(Buffer.from(input, 'hex')),
      { recoverXmrTransferProof() { calls++; return proof; } }, () => ({}), (cause: string) => { throw Error(cause); });
  const gate = new Probe(); gate.asset = 'xmr'; gate.operationSession = () => session;
  let retainedWire: Uint8Array | undefined;
  await assert.rejects(gate.checkpointControlledXmrDraft({}, reference, control, async (txid: string, wire: Uint8Array, key: Uint8Array, fee: string) => {
    assert.equal(txid, row.signed.txid); assert.equal(fee, '4');
    assert.deepEqual([...wire], [1, 2]); assert.equal(key[0], 7);
    retainedWire = wire;
    throw Error('checkpoint unavailable');
  }), /checkpoint unavailable/);
  assert.deepEqual([...(retainedWire ?? [])], [0, 0]); assert.ok(proof.every(byte => byte === 0));
  assert.ok(walletKeys.every(byte => byte === 5)); assert.deepEqual(row.signed.attempts, []);
  row.signed.attempts.push('unknown');
  await assert.rejects(gate.checkpointControlledXmrDraft({}, reference, control, () => assert.fail()), /controlled_reference_required/);
  assert.equal(calls, 1);
});
