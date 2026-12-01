import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { WowLedgerRefusal } from '@smirk/core/internal/wallet-authority';

async function model(asset: 'wow' | 'xmr' = 'wow') {
  const source = await readFile(new URL('../ordinary-wow-enrollment.ts', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('enrollment.ts', source, ts.ScriptTarget.Latest, true);
  const functions = tree.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === 'enterOrdinaryPrivacySpend');
  assert.equal(functions.length, 1);
  const js = ts.transpileModule(functions.map(fn => fn.getText(tree).replace(/^export /, '')).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const events: string[] = [], wallet = {}, controller = new AbortController(), token = controller.signal;
  const provider = { asset, listOutputs() {}, getRandomOutputs() {}, broadcast() {}, getHistory() {} };
  const api = { getBackendGeneration: () => state.apiGeneration, getBaseUrl: () => 'https://fixture.invalid', getWalletApiStyle: () => 'namespaced',
    getUnspentOuts() {}, getRandomOuts() {}, submitLwsTx() {}, getPrivacyEvidence() {}, getLwsHistory() {}, request() {} };
  const binding = { asset, client: api }, registry = { lws: () => provider };
  const admission = { asset, mode: 'ledger', async close() { events.push('close'); } };
  const state = { missing: true, active: true, generation: 1, epoch: 1, apiGeneration: 1,
    install: async () => {}, enterHook: async () => {}, secondMode: 'ledger', admissionAsset: asset, unsubscribeThrows: false, observedSignal: undefined as AbortSignal | undefined };
  let listener: ((key: string) => void) | undefined; const lifetimes = new Set<AbortSignal>();
  const bindSignal = (signal: AbortSignal, initial = false) => { if (initial) lifetimes.add(signal); else assert.ok(lifetimes.has(signal)); };
  const gate = { async enter(received: unknown, signal: AbortSignal) {
    assert.equal(received, wallet); bindSignal(signal, true); state.observedSignal = signal; events.push('enter'); await state.enterHook();
    if (state.missing) throw new WowLedgerRefusal('ledger_enrollment_required');
    return { ...admission, mode: state.secondMode, asset: state.admissionAsset };
  } };
  const owner = { captureSessionSignal: () => token, captureSessionGeneration: () => state.generation,
    async installPrivacySpendLedger(received: unknown, selected: string, signal: AbortSignal) { assert.equal(received, wallet); assert.equal(selected,asset); bindSignal(signal); events.push('install'); await state.install(); state.missing = false; } };
  const assertSession = (value: unknown) => { if (value !== wallet || !state.active) throw Error('wallet changed'); };
  const storage = { subscribe(fn: (key: string) => void) { listener = fn; return () => { events.push('unsubscribe'); if (state.unsubscribeThrows) throw Error('unsubscribe'); }; } };
  const functionsApi = new Function('assertOperationSession','walletKeystore','WalletKeystore','chainProviders','lwsProviderGeneration','smirkBackendBinding','api','storage','BACKEND_CONFIG_KEY','WowLedgerRefusal','assertPrivacySpendAdmission', js+';return {enterOrdinaryPrivacySpend}')(
    assertSession, owner, { privacySpendGateFor: (value:unknown,selected:string) => {assert.equal(value,wallet);assert.equal(selected,asset);return gate;} }, registry, () => state.epoch, () => binding, api, storage, 'backend', WowLedgerRefusal, (value:typeof admission,received:unknown,selected:string)=>{assert.equal(received,wallet);assert.equal(selected,asset);assert.equal(value.asset,asset);});
  const enter = (value:unknown,signal?:AbortSignal)=>functionsApi.enterOrdinaryPrivacySpend(value,asset,signal);
  return { enter, generic: functionsApi.enterOrdinaryPrivacySpend, wallet, events, state, controller, changed: () => listener?.('backend') };
}

const defer = () => { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; };

test('existing WOW ledger opens without enrollment or password', async () => {
  const f = await model(); f.state.missing = false;
  const admission = await f.enter(f.wallet); assert.equal(admission.mode, 'ledger');
  assert.deepEqual(f.events, ['enter','unsubscribe']); await admission.close();
});

test('first use installs and reopens protected records without an extra prompt', async () => {
  const f = await model(), admission = await f.enter(f.wallet);
  assert.equal(admission.mode, 'ledger'); assert.deepEqual(f.events, ['enter','install','enter','unsubscribe']);
  await admission.close();
});

test('cancellation, wallet or source changes never reach installation', async () => {
  for (const change of ['cancel','wallet','provider','backend'] as const) {
    const f = await model(), held = defer(); f.state.enterHook = () => held.promise;
    const pending = f.enter(f.wallet); await new Promise(resolve => setImmediate(resolve));
    if (change === 'cancel') f.controller.abort(); else if (change === 'wallet') f.state.active = false;
    else if (change === 'provider') f.state.epoch++; else f.changed();
    held.resolve(); await assert.rejects(pending); assert.equal(f.events.includes('install'), false);
    assert.equal(f.events.at(-1), 'unsubscribe');
  }
});

test('refused or partial install is not retried and a bad reopened mode is closed', async () => {
  const f = await model(); f.state.install = async () => { throw Error('synthetic install outcome unknown'); };
  await assert.rejects(f.enter(f.wallet)); assert.deepEqual(f.events, ['enter','install','unsubscribe']);
  const other = await model(); other.state.secondMode = 'legacy';
  await assert.rejects(other.enter(other.wallet)); assert.deepEqual(other.events, ['enter','install','enter','unsubscribe','close']);
});

test('listener retirement failure closes an already acquired admission', async () => {
  const f = await model(); f.state.missing = false; f.state.unsubscribeThrows = true;
  await assert.rejects(f.enter(f.wallet)); assert.ok(f.events.includes('close'));
});

test('concurrent first-use attempts cannot overwrite an installation in progress', async () => {
  const f = await model(), held = defer(); let claimed = false;
  f.state.install = async () => { if (claimed) throw new WowLedgerRefusal('enrollment_already_required'); claimed = true; await held.promise; };
  const first = f.enter(f.wallet), second = f.enter(f.wallet);
  await assert.rejects(second, (error: unknown) => error instanceof WowLedgerRefusal && error.cause === 'enrollment_already_required');
  held.resolve(); const admission = await first; assert.equal(admission.mode, 'ledger'); await admission.close();
});

test('wrong wallets and late source changes never return a retained admission', async () => {
  const foreign = await model(); await assert.rejects(foreign.enter({})); assert.deepEqual(foreign.events, []);
  for (const change of ['abort','backend'] as const) {
    const f = await model(), held = defer(); f.state.missing = false; f.state.enterHook = () => held.promise;
    const pending = f.enter(f.wallet); await new Promise(resolve => setImmediate(resolve));
    if (change === 'abort') f.controller.abort(); else f.changed();
    held.resolve(); await assert.rejects(pending); assert.ok(f.events.includes('close')); assert.ok(f.events.includes('unsubscribe'));
  }

});

test('caller cancellation reaches the first admission and prevents installation', async () => {
  const f=await model(), held=defer(), caller=new AbortController(); f.state.enterHook=()=>held.promise;
  const pending=f.enter(f.wallet,caller.signal); await new Promise(resolve=>setImmediate(resolve));
  caller.abort(); assert.equal(f.state.observedSignal?.aborted,true); held.resolve();
  await assert.rejects(pending); assert.equal(f.events.includes('install'),false); assert.equal(f.events.at(-1),'unsubscribe');
});

test('caller cancellation during a partial installation refuses and does not retry', async () => {
  const f=await model(), held=defer(), caller=new AbortController(); f.state.install=()=>held.promise;
  const pending=f.enter(f.wallet,caller.signal); await new Promise(resolve=>setImmediate(resolve));
  caller.abort(); held.resolve(); await assert.rejects(pending); assert.equal(f.events.filter(event=>event==='install').length,1);
  assert.equal(f.events.at(-1),'unsubscribe');
});

for (const asset of ['wow','xmr'] as const) test(`${asset} enrollment binds selected gate and refuses cross-asset admission`, async()=>{
 const f=await model(asset); const admission=await f.enter(f.wallet);assert.equal(admission.asset,asset);await admission.close();
 const wrong=await model(asset);wrong.state.missing=false;wrong.state.admissionAsset=asset==='wow'?'xmr':'wow';
 await assert.rejects(wrong.enter(wrong.wallet));assert.ok(wrong.events.includes('close'));assert.ok(!wrong.events.includes('install'));
});
test('unsupported privacy asset refuses before gate or confirmation',async()=>{
 const f=await model();await assert.rejects(f.generic(f.wallet,'btc'));assert.deepEqual(f.events,[]);
});
