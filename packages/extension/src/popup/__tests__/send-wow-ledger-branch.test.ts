import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

async function sendBranch(mode: 'legacy' | 'ledger', outcome: 'submitted' | 'unknown' = 'submitted') {
  const source = await readFile(new URL('../send-handler.ts', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('send-handler.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const method = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'sendXmrWow');
  assert.ok(method);
  const body = ts.transpileModule(`${method.getText(tree)}; return sendXmrWow`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const events: string[] = [], enteredWallets: unknown[] = [];
  const admission = { mode, assertLegacySpend() { events.push('legacy-check'); }, excludedKeyImages() { return new Set(['held']); }, async close() { events.push('close'); } };
  const gate = { async enter(wallet?: unknown) { enteredWallets.push(wallet); events.push('enter'); return admission; }, async reserveOrdinaryWalletSend() { events.push('reserve'); return { reference: {}, amountAtomic: '42' }; },
    async prepareAndSignExact() { events.push('sign'); return { phase: 'Signed', feeAtoms: '7', txid32: 'tx' }; },
    async broadcastSignedOnce() { events.push('broadcast'); return { state: outcome, txid32: 'tx' }; },
    async broadcastControlledSignedOnce() { events.push('controlled-broadcast'); return { outcome: outcome === 'submitted' ? { ok: true } : { ok: false, error: 'Retained controlled intent is uncertain.' }, broadcast: { state: outcome, txid32: 'tx' } }; },
    async reconcileSignedAttempt() { events.push('reconcile'); return { state: outcome, txid32: 'tx' }; } };
  const send = new Function('WalletKeystore', 'enterOrdinaryWowSpend', 'sendXmrWowLegacy', 'recordSendFor', 'WowLedgerRefusal', 'controlledFailure', body)(
    { wowSpendGateFor: () => gate }, async (wallet: unknown) => gate.enter(wallet), async (...args: unknown[]) => { events.push('legacy-send'); assert.equal((args[4] as Set<string>).has('held'), true); return { ok: true, txid: 'legacy' }; },
    () => events.push('receipt'), Error, () => ({ ok: false, error: 'controlled refusal' }));
  return { send:(...args:unknown[])=>send(...Array.from({length:8},(_,index)=>args[index]),{current(){}}), events, enteredWallets };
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
test('a full WOW ledger reports the history limit and preserves review of saved payments', async () => {
  const source=await readFile(new URL('../send-handler.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('send-handler.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const fn=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='send');assert.ok(fn);
  const body=ts.transpileModule(fn.getText(tree).replace(/^export /,'')+'\nreturn send',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  class Refusal extends Error { constructor(readonly cause:string){super(cause);} }
  const send=new Function('utxoRecipientOutputBytes','ltcSpendLedger','sendAuthorized','WowLedgerRefusal','LtcLedgerRefusal','preflightWowBackendSelection','captureSendFeeScope','PaymentFeeRefusal',body)(()=>null,{},async()=>{throw new Refusal('operation_capacity');},Refusal,Refusal,async()=>{},()=>({current(){}}),class extends Error{});
  const result=await send({}, {fromAssetId:'wow',amountAtomic:1n,toAddress:'WW',feeRateSatPerVb:1,sweep:false});
  assert.equal(result.ok,false);assert.match(result.error,/history.*limit/i);assert.match(result.error,/saved payments.*review/i);
});
test('desktop LTC effect waits for password and refuses before lease on navigation',async()=>{
 const source=await readFile(new URL('../send-handler.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('send-handler.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const fn=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='send');assert.ok(fn);
 const body=ts.transpileModule(fn.getText(tree).replace(/^export /,'')+'\nreturn send',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const events:string[]=[];let resume!:()=>void;class Refusal extends Error{}
 const send=new Function('utxoRecipientOutputBytes','ltcSpendLedger','sendAuthorized','WowLedgerRefusal','LtcLedgerRefusal','preflightWowBackendSelection','authorizeOperation','assertOperationSession','captureSendFeeScope','PaymentFeeRefusal',body)(
  ()=>1,{async begin(){events.push('lease');return {close:async()=>{}};}},async()=>{events.push('send');return {ok:true};},Refusal,Refusal,async()=>{},async()=>{events.push('password');await new Promise<void>(r=>{resume=r;});},()=>events.push('session'),()=>({current(){}}),class extends Error{});
 const pending=send({}, {fromAssetId:'ltc',amountAtomic:1n,toAddress:'fictional',feeRateSatPerVb:1,sweep:false},new Set(),undefined,{signal:new AbortController().signal,async commit(){events.push('commit');throw Error('navigation');}});
 await Promise.resolve();assert.deepEqual(events,['password']);resume();const result=await pending;assert.equal(result.ok,false);assert.deepEqual(events,['password','session','commit']);
});
