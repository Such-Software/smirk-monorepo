import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { WowLedgerRefusal } from '@smirk/core/internal/wallet-authority';

async function model() {
  const source = await readFile(new URL('../ordinary-wow-enrollment.ts', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('enrollment.ts', source, ts.ScriptTarget.Latest, true);
  const fn = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'enterOrdinaryWowSpend');
  assert.ok(fn && ts.isFunctionDeclaration(fn));
  const js = ts.transpileModule(fn.getText(tree).replace(/^export /, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const events: string[] = [], wallet = {}, controller = new AbortController(), token = controller.signal;
  const provider = { asset: 'wow', listOutputs() {}, getRandomOutputs() {}, broadcast() {}, getHistory() {} };
  const api = { getBackendGeneration: () => state.apiGeneration, getBaseUrl: () => 'https://fixture.invalid', getWalletApiStyle: () => 'namespaced',
    getUnspentOuts() {}, getRandomOuts() {}, submitLwsTx() {}, getWowEvidence() {}, getLwsHistory() {}, request() {} };
  const binding = { asset: 'wow', client: api }, registry = { lws: () => provider };
  const admission = { mode: 'ledger', async close() { events.push('close'); } };
  const state = { missing: true, active: true, generation: 1, epoch: 1, apiGeneration: 1,
    authorize: async () => {}, install: async () => {}, enterHook: async () => {}, secondMode: 'ledger', unsubscribeThrows: false, observedSignal: undefined as AbortSignal | undefined };
  let listener: ((key: string) => void) | undefined; const lifetimes = new Set<AbortSignal>();
  const bindSignal = (signal: AbortSignal, initial = false) => { if (initial) lifetimes.add(signal); else assert.ok(lifetimes.has(signal)); };
  const gate = { async enter(received: unknown, signal: AbortSignal) {
    assert.equal(received, wallet); bindSignal(signal, true); events.push('enter'); await state.enterHook();
    if (state.missing) throw new WowLedgerRefusal('ledger_enrollment_required');
    return { ...admission, mode: state.secondMode };
  } };
  const owner = { captureSessionSignal: () => token, captureSessionGeneration: () => state.generation,
    async installWowSpendLedger(received: unknown, signal: AbortSignal) { assert.equal(received, wallet); bindSignal(signal); events.push('install'); await state.install(); state.missing = false; } };
  const assertSession = (value: unknown) => { if (value !== wallet || !state.active) throw Error('wallet changed'); };
  const storage = { subscribe(fn: (key: string) => void) { listener = fn; return () => { events.push('unsubscribe'); if (state.unsubscribeThrows) throw Error('unsubscribe'); }; } };
  const authorize = async (value: unknown, signal: AbortSignal) => { assert.equal(value, wallet); bindSignal(signal); state.observedSignal=signal; events.push('authorize'); await state.authorize(); };
  class ConfirmationRefusal extends Error { constructor(cause: unknown) { super('confirmation unavailable', { cause }); } }
  const enter = new Function('assertOperationSession','walletKeystore','WalletKeystore','chainProviders','lwsProviderGeneration','smirkBackendBinding','api','storage','BACKEND_CONFIG_KEY','authorizeWowLedgerEnrollment','WowLedgerRefusal','WowEnrollmentConfirmationRefusal', js+';return enterOrdinaryWowSpend')(
    assertSession, owner, { wowSpendGateFor: () => gate }, registry, () => state.epoch, () => binding, api, storage, 'backend', authorize, WowLedgerRefusal, ConfirmationRefusal);
  return { enter, wallet, events, state, controller, changed: () => listener?.('backend') };
}

const defer = () => { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; };

test('existing WOW ledger opens without enrollment or password', async () => {
  const f = await model(); f.state.missing = false;
  const admission = await f.enter(f.wallet); assert.equal(admission.mode, 'ledger');
  assert.deepEqual(f.events, ['enter','unsubscribe']); await admission.close();
});

test('first use confirms before installation and opens only the real ledger afterward', async () => {
  const f = await model(), admission = await f.enter(f.wallet);
  assert.equal(admission.mode, 'ledger'); assert.deepEqual(f.events, ['enter','authorize','install','enter','unsubscribe']);
  await admission.close();
});

test('cancellation, wallet or source changes never reach installation', async () => {
  for (const change of ['cancel','wallet','provider','backend'] as const) {
    const f = await model(), held = defer(); f.state.authorize = () => held.promise;
    const pending = f.enter(f.wallet); await new Promise(resolve => setImmediate(resolve));
    if (change === 'cancel') f.controller.abort(); else if (change === 'wallet') f.state.active = false;
    else if (change === 'provider') f.state.epoch++; else f.changed();
    held.resolve(); await assert.rejects(pending); assert.equal(f.events.includes('install'), false);
    assert.equal(f.events.at(-1), 'unsubscribe');
  }
});

test('refused or partial install is not retried and a bad reopened mode is closed', async () => {
  const f = await model(); f.state.install = async () => { throw Error('synthetic install outcome unknown'); };
  await assert.rejects(f.enter(f.wallet)); assert.deepEqual(f.events, ['enter','authorize','install','unsubscribe']);
  const other = await model(); other.state.secondMode = 'legacy';
  await assert.rejects(other.enter(other.wallet)); assert.deepEqual(other.events, ['enter','authorize','install','enter','unsubscribe','close']);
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

test('first-use authorization forces a wallet password for the stated protected-record change', async () => {
  const source = await readFile(new URL('../operation-auth.ts', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('operation-auth.ts', source, ts.ScriptTarget.Latest, true);
  const fn = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'authorizeWowLedgerEnrollment');
  assert.ok(fn && ts.isFunctionDeclaration(fn));
  const js = ts.transpileModule(fn.getText(tree).replace(/^export /, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const wallet = {}, signal = new AbortController().signal; let observed: unknown[] = [];
  const authorize = new Function('confirmPassword', js + ';return authorizeWowLedgerEnrollment')((...args: unknown[]) => { observed = args; return Promise.resolve(); });
  await authorize(wallet, signal);
  assert.equal(observed[0], wallet); assert.equal(observed[1], 'send'); assert.equal(typeof observed[2], 'string'); assert.ok(observed[2].trim().length > 0);
  assert.equal(observed[3], true); assert.equal(observed[4], signal);
});

test('wrong wallets and late source changes never return a retained admission', async () => {
  const foreign = await model(); await assert.rejects(foreign.enter({})); assert.deepEqual(foreign.events, []);
  for (const change of ['abort','backend'] as const) {
    const f = await model(), held = defer(); f.state.missing = false; f.state.enterHook = () => held.promise;
    const pending = f.enter(f.wallet); await new Promise(resolve => setImmediate(resolve));
    if (change === 'abort') f.controller.abort(); else f.changed();
    held.resolve(); await assert.rejects(pending); assert.ok(f.events.includes('close')); assert.ok(f.events.includes('unsubscribe'));
  }
  const denied = await model(); denied.state.authorize = async () => { throw Error('confirmation canceled'); };
  await assert.rejects(denied.enter(denied.wallet), (error: unknown) => error instanceof Error && error.cause instanceof Error && error.cause.message === 'confirmation canceled');
  assert.equal(denied.events.includes('install'), false);
});

test('caller cancellation reaches confirmation and prevents installation', async () => {
  const f=await model(), held=defer(), caller=new AbortController(); f.state.authorize=()=>held.promise;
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
