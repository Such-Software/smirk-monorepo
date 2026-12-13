import {prefetchPublicXmrDecoys} from '../xmr-decoy-prefetch';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

async function sendBranch(
  mode: 'legacy' | 'ledger', outcome: 'submitted' | 'unknown' = 'submitted',
  asset: 'wow' | 'xmr' = 'wow', admittedAsset: 'wow' | 'xmr' = asset,
  decoyPrefetch?: (signal: AbortSignal) => Promise<void>,
) {
  const source = await readFile(new URL('../send-handler.ts', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('send-handler.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const method = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'sendXmrWow');
  assert.ok(method);
  const body = ts.transpileModule(`${method.getText(tree)}; return sendXmrWow`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const events: string[] = [], enteredWallets: unknown[] = [];
  const walletSession = new AbortController();
  const documentScope = new AbortController();
  const admissionSignals: Array<AbortSignal | undefined> = [];
  const api = {
    getWalletApiStyle: () => decoyPrefetch ? 'namespaced' : 'flat',
    async getRandomOuts(asset: string, count: number, options: { signal: AbortSignal; timeoutMs: number }) {
      assert.equal(asset, 'xmr');
      assert.equal(count, 15);
      assert.equal(options.timeoutMs, 60_000);
      events.push('prefetch');
      await decoyPrefetch?.(options.signal);
      return { data: { outputs: [{}] } };
    },
  };
  const admission = { asset:admittedAsset, mode, assertLegacySpend() { events.push('legacy-check'); }, excludedKeyImages() { return new Set(['held']); }, async close() { events.push('close'); } };
  const gate = { async enter(wallet?: unknown) { enteredWallets.push(wallet); events.push('enter'); return admission; }, async reserveOrdinaryWalletSend(_admission: unknown, request: {authorizeFee: (plan: string) => Promise<void>}, controlled?: unknown) {
    events.push('reserve');
    if (!controlled) await request.authorizeFee(JSON.stringify({recipient:{address:'WW',amount:'42'},maxFee:'7',
      inputs:[{keyImage32:'ab'.repeat(32),amount:'65'},{keyImage32:'bc'.repeat(32),amount:'11'}]}));
    return { admission: _admission, reference: {}, amountAtomic: '42' };
  },
    async prepareAndSignExact() { events.push('sign'); return { phase: 'Signed', feeAtoms: '7', txid32: 'tx' }; },
    async broadcastSignedOnce() { events.push('broadcast'); return { state: outcome, txid32: 'tx' }; },
    async broadcastControlledSignedOnce() { events.push('controlled-broadcast'); return { outcome: outcome === 'submitted' ? { ok: true } : { ok: false, error: 'Retained controlled intent is uncertain.' }, broadcast: { state: outcome, txid32: 'tx' } }; },
    async reconcileSignedAttempt() { events.push('reconcile'); return { state: outcome, txid32: 'tx' }; } };
  const send = new Function('prefetchPublicXmrDecoys', 'WalletKeystore', 'enterOrdinaryPrivacySpend', 'assertPrivacySpendAdmission', 'sendXmrWowLegacy', 'recordSendFor', 'WowLedgerRefusal', 'controlledFailure', 'api', 'walletKeystore', 'approveExactFee', body)(prefetchPublicXmrDecoys,
    { privacySpendGateFor: (_wallet:unknown,selected:string) => {assert.equal(selected,asset);return gate;} }, async (wallet: unknown,selected:string,signal?:AbortSignal) => {assert.equal(selected,asset);admissionSignals.push(signal);return gate.enter(wallet);}, (value:unknown,_wallet:unknown,selected:string)=>{assert.equal(value,admission);assert.equal(selected,asset);if(admission.asset!==selected)throw Error('Wrong custody asset.');}, async (...args: unknown[]) => { events.push('legacy-send'); assert.equal((args[4] as Set<string>).has('held'), true); return { ok: true, txid: 'legacy' }; },
    () => events.push('receipt'), Error, () => ({ ok: false, error: 'controlled refusal' }),
    api, { captureSessionSignal: () => walletSession.signal }, async () => ({consume() {}}));
  return {
    send: (...args: unknown[]) => send(...Array.from({ length: 8 }, (_, index) => args[index]), {
      signal: documentScope.signal,
      current() { if (walletSession.signal.aborted) throw Error('Wallet locked.'); },
    }, args[8]),
    events, enteredWallets, walletSession, admissionSignals, documentScope,
  };
}

test('the extracted Send path forwards the same wallet to ordinary admission', async () => {
  const f = await sendBranch('legacy'), wallet = {};
  await f.send(wallet, 'wow', 42n, 'WW', new Set(), false);
  assert.equal(f.enteredWallets.length, 1); assert.equal(f.enteredWallets[0], wallet);
});

test('unenrolled WOW retains the ordinary legacy producer', async () => {
  const f = await sendBranch('legacy');
  const result = await f.send({}, 'wow', 42n, 'WW', new Set(), false);
  assert.equal(result.txid, 'legacy');
  assert.ok(f.events.includes('legacy-send'));
  assert.equal(f.events.includes('reserve'), false);
  assert.equal(f.events.at(-1), 'close');
});

test('enrolled WOW reserves, signs and broadcasts once with a retained operation', async () => {
  const f = await sendBranch('ledger');
  const result = await f.send({}, 'wow', 42n, 'WW', new Set(), false);
  assert.equal(result.ok, true);
  assert.deepEqual(f.events, ['enter', 'reserve', 'sign', 'broadcast', 'receipt', 'close']);
});

test('unknown enrolled WOW outcome reconciles without replacement or legacy send', async () => {
  const f = await sendBranch('ledger', 'unknown');
  const result = await f.send({}, 'wow', 42n, 'WW', new Set(), false);
  assert.equal(result.ok, false);
  assert.equal(result.submissionUnknown, true);
  assert.deepEqual(f.events, ['enter', 'reserve', 'sign', 'broadcast', 'reconcile', 'close']);
});

test('controlled enrolled WOW uses the Core-owned durable checkpoint before a receipt', async () => {
  const f = await sendBranch('ledger');
  const result = await f.send({}, 'wow', 42n, 'WW', new Set(), false, undefined, {});
  assert.equal(result.ok, true);
  assert.deepEqual(f.events, ['enter', 'reserve', 'sign', 'controlled-broadcast', 'receipt', 'close']);
});

test('unknown controlled WOW outcome retains intent and skips a send receipt', async () => {
  const f = await sendBranch('ledger', 'unknown');
  const result = await f.send({}, 'wow', 42n, 'WW', new Set(), false, undefined, {});
  assert.equal(result.ok, false);
  assert.deepEqual(f.events, ['enter', 'reserve', 'sign', 'controlled-broadcast', 'close']);
});
test('ordinary namespaced XMR prepares decoys before starting the spend ledger', async () => {
  const wallet = {};
  const f = await sendBranch('ledger', 'submitted', 'xmr', 'xmr', async signal => {
    assert.equal(signal.aborted, false);
  });
  assert.equal((await f.send(wallet, 'xmr', 42n, 'synthetic', new Set(), false)).ok, true);
  assert.deepEqual(f.events, ['prefetch', 'enter', 'reserve', 'sign', 'broadcast', 'receipt', 'close']);
  assert.equal(f.enteredWallets[0], wallet);
});

test('controlled XMR and ordinary WOW never use the long decoy preparation', async () => {
  for (const asset of ['wow', 'xmr'] as const) {
    const f = await sendBranch('ledger', 'submitted', asset, asset, async () => {
      assert.fail('this send must skip prefetch');
    });
    const controlled = asset === 'xmr' ? {} : undefined;
    assert.equal((await f.send({}, asset, 42n, 'synthetic', new Set(), false, undefined, controlled)).ok, true);
    assert.equal(f.events[0], 'enter');
  }
});

test('locking while preparing XMR decoys prevents spend admission', async () => {
  let start!: (signal: AbortSignal) => void;
  const started = new Promise<AbortSignal>(resolve => { start = resolve; });
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const f = await sendBranch('ledger', 'submitted', 'xmr', 'xmr', async signal => {
    start(signal);
    await finished;
  });
  const payment = f.send({}, 'xmr', 42n, 'synthetic', new Set(), false);
  const signal = await started;
  f.walletSession.abort();
  assert.equal(signal.aborted, true);
  finish();
  await assert.rejects(payment,/Wallet locked/);
  assert.deepEqual(f.events, ['prefetch']);
});

test('privacy spend errors describe the selected coin and how to check its payment', async () => {
  const source=await readFile(new URL('../send-handler.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('send-handler.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const fn=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='send');assert.ok(fn);
  const body=ts.transpileModule(fn.getText(tree).replace(/^export /,'')+'\nreturn send',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  class Refusal extends Error { constructor(readonly cause:string){super(cause);} }
  let refusal = 'operation_capacity';
  const send=new Function('utxoRecipientOutputBytes','utxoSpendLedger','sendAuthorized','WowLedgerRefusal','LtcLedgerRefusal','preflightPrivacyBackendSelection','captureSendFeeScope','PaymentFeeRefusal',body)(()=>null,{},async()=>{throw new Refusal(refusal);},Refusal,Refusal,async()=>{},()=>({current(){}}),class extends Error{});
  const result=await send({}, {fromAssetId:'wow',amountAtomic:1n,toAddress:'WW',feeRateSatPerVb:1,sweep:false});
  assert.equal(result.ok,false);assert.match(result.error,/history.*limit/i);assert.match(result.error,/saved payments.*review/i);
  refusal = 'operation_lifetime_or_module_changed';
  for (const asset of ['xmr','wow']) {
    const failed = await send({}, {fromAssetId:asset,amountAtomic:1n,toAddress:'recipient',feeRateSatPerVb:1,sweep:false});
    assert.equal(failed.ok,false);
    assert.match(failed.error,new RegExp(asset.toUpperCase()+' payment'));
    assert.match(failed.error,/Check Activity/);
    assert.doesNotMatch(failed.error,/operation_lifetime_or_module_changed/);
  }
  refusal = 'enrollment_password_unlock_required';
  for (const asset of ['xmr', 'wow']) {
    const failed = await send({}, {fromAssetId:asset,amountAtomic:1n,toAddress:'recipient',feeRateSatPerVb:1,sweep:false});
    assert.equal(failed.ok, false);
    assert.equal(failed.refusalCode, refusal);
    assert.match(failed.error, /Unlock with your wallet password/);
    assert.match(failed.error, /Review your draft/);
  }
  for (const cause of ['ordinary_inputs_unavailable', 'ordinary_fee_unavailable']) {
    refusal = cause;
    for (const asset of ['xmr', 'wow']) {
      const result = await send({}, {fromAssetId:asset,amountAtomic:1n,toAddress:'recipient',feeRateSatPerVb:1,sweep:false});
      assert.equal(result.ok, false);
      assert.ok(result.error.startsWith('No ' + asset.toUpperCase() + ' was sent.'));
      assert.ok(result.error.includes('balance'));
      assert.ok(!result.error.includes(cause));
    }
  }
  refusal = 'backend_selection_required';
  const missing = await send({}, {fromAssetId:'xmr',amountAtomic:1n,toAddress:'recipient',feeRateSatPerVb:1,sweep:false});
  assert.equal(missing.refusalCode, refusal);
  assert.equal(missing.error, 'Confirm your wallet server before sending XMR.');
  refusal = 'ordinary_operation_unresolved';
  for (const asset of ['xmr', 'wow']) {
    const failed = await send({}, {fromAssetId:asset,amountAtomic:1n,toAddress:'recipient',feeRateSatPerVb:1,sweep:false});
    assert.equal(failed.ok, false);
    assert.equal(failed.refusalCode, refusal);
    assert.ok(failed.error.includes('Review saved ' + asset.toUpperCase() + ' payments'));
    assert.doesNotMatch(failed.error, /ordinary_operation_unresolved/);
    if (asset === 'xmr') assert.doesNotMatch(failed.error, /WOW/);
  }
});
test('desktop LTC effect waits for password and refuses before lease on navigation',async()=>{
 const source=await readFile(new URL('../send-handler.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('send-handler.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const fn=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='send');assert.ok(fn);
 const body=ts.transpileModule(fn.getText(tree).replace(/^export /,'')+'\nreturn send',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const events:string[]=[];let resume!:()=>void;class Refusal extends Error{}
 const send=new Function('utxoRecipientOutputBytes','utxoSpendLedger','sendAuthorized','WowLedgerRefusal','LtcLedgerRefusal','preflightPrivacyBackendSelection','authorizeOperation','assertOperationSession','captureSendFeeScope','PaymentFeeRefusal',body)(
  ()=>1,{async beginForSend(){events.push('lease');return {close:async()=>{}};}},async()=>{events.push('send');return {ok:true};},Refusal,Refusal,async()=>{},async()=>{events.push('password');await new Promise<void>(r=>{resume=r;});},()=>events.push('session'),()=>({current(){}}),class extends Error{});
 const pending=send({}, {fromAssetId:'ltc',amountAtomic:1n,toAddress:'fictional',feeRateSatPerVb:1,sweep:false},new Set(),undefined,{signal:new AbortController().signal,async commit(){events.push('commit');throw Error('navigation');}});
 await Promise.resolve();assert.deepEqual(events,['password']);resume();const result=await pending;assert.equal(result.ok,false);assert.deepEqual(events,['password','session','commit']);
});

for(const asset of ['wow','xmr'] as const) {
 test(`${asset} uses only its own ledger and retained key-image exclusions`,async()=>{
  for(const mode of ['legacy','ledger'] as const){const f=await sendBranch(mode,'submitted',asset);const result=await f.send({},asset,42n,'synthetic',new Set(['pending']),false);assert.equal(result.ok,true);assert.equal(f.events.includes(mode==='ledger'?'reserve':'legacy-send'),true);assert.equal(f.events.at(-1),'close');}
 });
 test(`${asset} refuses substituted custody before reserving or signing`,async()=>{
  const f=await sendBranch('ledger','submitted',asset,asset==='wow'?'xmr':'wow');await assert.rejects(f.send({},asset,42n,'synthetic',new Set(),false),/Wrong custody asset/);assert.deepEqual(f.events,['enter','close']);
 });
}

test('both UTXO dispatches acquire and retire the selected asset lease',async()=>{
 const source=await readFile(new URL('../send-handler.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('send-handler.ts',source,ts.ScriptTarget.Latest,true);
 const fn=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='send');assert.ok(fn);
 const body=ts.transpileModule(fn.getText(tree).replace(/^export /,'')+';return send',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 for(const asset of ['btc','ltc'] as const){const wallet={},events:string[]=[],lease={async close(){events.push('close');}};
 const send=new Function('utxoRecipientOutputBytes','utxoSpendLedger','sendAuthorized','captureSendFeeScope','PaymentFeeRefusal',body)(()=>1,{async beginForSend(owner:unknown,selected:string){assert.equal(owner,wallet);assert.equal(selected,asset);events.push('lease');return lease;}},async(owner:unknown,fields:{fromAssetId:string},_exclude:unknown,_control:unknown,received:unknown)=>{assert.equal(owner,wallet);assert.equal(fields.fromAssetId,asset);assert.equal(received,lease);events.push('send');return {ok:true};},()=>({current(){}}),class extends Error{});
 assert.equal((await send(wallet,{fromAssetId:asset,amountAtomic:1n,toAddress:'synthetic',feeRateSatPerVb:1,sweep:false})).ok,true);assert.deepEqual(events,['lease','send','close']);}
});

test('raw UTXO send refuses missing or wrong custody before consulting its provider',async()=>{
 const source=await readFile(new URL('../send-handler.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('send-handler.ts',source,ts.ScriptTarget.Latest,true);
 const fn=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='sendBtcLtc');assert.ok(fn);
 const body=ts.transpileModule(fn.getText(tree)+';return sendBtcLtc',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 for(const asset of ['btc','ltc'] as const){let providerReads=0,guards=0;const wallet={};
 const send=new Function('assertUtxoSpendLease','chainProviders',body)((_lease:unknown,owner:unknown,selected:string)=>{guards++;assert.equal(owner,wallet);assert.equal(selected,asset);throw Error('Selected custody required.');},{utxo(){providerReads++;throw Error('No provider read allowed.');}});
 await assert.rejects(send(wallet,asset,1n,'synthetic',1,false,new Set(),undefined,undefined,undefined,{current(){}}),/Selected custody required/);assert.equal(guards,1);assert.equal(providerReads,0);}
});

test('enrolled tip funding persists its exact signed ID before one relay attempt and retires on storage failure', async () => {
  for (const reject of [false, true]) {
    const f = await sendBranch('ledger');
    const run = f.send({}, 'wow', 42n, 'WW', new Set(), false, undefined, undefined, async (txid: string) => {
      assert.equal(txid, 'tx');
      assert.ok(f.events.includes('sign'));
      assert.ok(!f.events.includes('broadcast'));
      f.events.push('record-candidate');
      if (reject) throw Error('recovery storage unavailable');
    });
    if (reject) await assert.rejects(run, /recovery storage/);
    else assert.ok((await run).ok);
    assert.ok(f.events.includes('record-candidate'));
    assert.equal(f.events.filter(event => event === 'broadcast').length, reject ? 0 : 1);
    assert.equal(f.events.at(-1), 'close');
  }
});

test('ordinary ledger returns the approved inputs to reconcile a reflected pending debit', async () => {
  const f = await sendBranch('ledger');
  const sent = await f.send({}, 'wow', 42n, 'WW', new Set(), false);
  const { reconcilePendingOutgoing, inFlightInputsTotal } = await import('@smirk/core');
  const row = {asset:'wow', txHash:sent.txid, amount:sent.amountAtomic.toString(), fee:sent.feeAtomic.toString(),
    recipient:'WW', submittedAt:Date.now(), inputs:sent.inputs, inputsTotal:sent.inputsTotalAtomic.toString()};
  assert.deepEqual(row.inputs, ['ab'.repeat(32), 'bc'.repeat(32)]);
  assert.equal(inFlightInputsTotal([row], 'wow'), 76n);
  assert.equal(reconcilePendingOutgoing([row], 'wow', new Set([row.inputs[0]])).length, 1);
  assert.equal(reconcilePendingOutgoing([row], 'wow', new Set(row.inputs)).length, 0);
});

test('canceling the send document reaches privacy spend admission in both assets', async () => {
  for (const asset of ['xmr', 'wow'] as const) {
    const f = await sendBranch('ledger', 'submitted', asset);
    await f.send({}, asset, 42n, 'WW', new Set(), false);
    assert.equal(f.admissionSignals[0], f.documentScope.signal);
  }
});
