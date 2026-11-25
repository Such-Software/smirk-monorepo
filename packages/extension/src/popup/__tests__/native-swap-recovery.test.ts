/** Recovery discovery uses genuine wallet custody; storage seams exercise wrapper ordering. */
import './_chrome-stub';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { initialize } from '@smirk/wasm';
import { generateMnemonicPhrase } from '@smirk/core';
import { SettlementStore, type SettlementRecoverySummaryResult } from '@smirk/core/internal/wallet-authority';
import { walletKeystore } from '../singletons';
import { listNativeSettlementSummaries, ProtocolOwnerRefusal } from '../protocol-owner';

const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalFetch = globalThis.fetch;
let outbound = 0;
const unknown = (reason: 'unavailable' | 'conflict' | 'corrupt' | 'locked'): SettlementRecoverySummaryResult =>
  Object.freeze({ state: 'unknown', reason });
const ready: SettlementRecoverySummaryResult = Object.freeze({ state: 'ready', summaries: Object.freeze([
  Object.freeze({ id: '11'.repeat(32), phase: 'Ready' as const, backendIdentity32: '22'.repeat(32),
    unsignedLockTxid: '33'.repeat(32), fundingValidUntil: '2000000000' }),
]) });
const foreground = (visible = true) => Object.defineProperty(globalThis, 'document', { configurable: true,
  value: { visibilityState: visible ? 'visible' : 'hidden', hasFocus: () => visible } });
async function unlock() {
  await walletKeystore.destroy();
  return walletKeystore.createWallet({ mnemonic: generateMnemonicPhrase(), password: crypto.randomUUID(), iterations: 1000 });
}
before(async () => {
  foreground();
  globalThis.fetch = async () => { outbound++; throw new Error('Unexpected recovery network request.'); };
  await initialize(await readFile(new URL('../../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm', import.meta.url)));
});
after(() => {
  walletKeystore.lock(); globalThis.fetch = originalFetch;
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else Reflect.deleteProperty(globalThis, 'document');
  assert.equal(outbound, 0);
});

test('missing storage reports unknown without enrollment, native work or a service call', async context => {
  await unlock();
  context.mock.method(SettlementStore.prototype, 'enroll', async () => { assert.fail('Discovery must not enroll.'); });
  const result = await listNativeSettlementSummaries();
  assert.deepEqual(result, unknown('unavailable'));
});

test('public summaries are returned only after the actual store closes', async context => {
  await unlock();
  let closed = false, reading = false;
  const close = SettlementStore.prototype.close;
  context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async function(this: SettlementStore) {
    this.assertCurrent(); reading = true; return ready;
  });
  context.mock.method(SettlementStore.prototype, 'close', async function(this: SettlementStore) {
    assert.equal(reading, true); await close.call(this); closed = true;
  });
  const result = await listNativeSettlementSummaries();
  assert.equal(closed, true); assert.equal(result, ready);
});

test('authenticated unknown outcomes are preserved rather than converted into empty history', async context => {
  await unlock();
  for (const reason of ['unavailable', 'conflict', 'corrupt', 'locked'] as const) {
    const result = unknown(reason);
    const mock = context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async () => result);
    assert.equal(await listNativeSettlementSummaries(), result); mock.mock.restore();
  }
});

test('wallet lock while the store drains prevents a stale successful result', async context => {
  await unlock();
  const close = SettlementStore.prototype.close;
  let release!: () => void, entered!: () => void;
  const enteredClose = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async () => ready);
  context.mock.method(SettlementStore.prototype, 'close', async function(this: SettlementStore) {
    entered(); await held; await close.call(this);
  });
  const pending = listNativeSettlementSummaries(); await enteredClose;
  walletKeystore.lock(); release();
  assert.deepEqual(await pending, unknown('locked'));
});

test('loss of foreground before summary exposure refuses without returning metadata', async context => {
  await unlock();
  const close = SettlementStore.prototype.close;
  context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async () => ready);
  context.mock.method(SettlementStore.prototype, 'close', async function(this: SettlementStore) {
    await close.call(this); foreground(false);
  });
  try {
    await assert.rejects(listNativeSettlementSummaries(), error => {
      assert.ok(error instanceof ProtocolOwnerRefusal); assert.equal(error.cause, 'foreground'); return true;
    });
  } finally { foreground(); }
});

test('locked wallet remains unknown and does not open a store', async context => {
  walletKeystore.lock();
  context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async () => { assert.fail('Locked discovery must not read.'); });
  assert.deepEqual(await listNativeSettlementSummaries(), unknown('locked'));
});

test('manager cancellation closes the real summary store before refusing a late ready result', async context => {
  await unlock(); const controller = new AbortController();
  let started!: () => void, release!: () => void, closed = false;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const close = SettlementStore.prototype.close;
  context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async () => { started(); await held; return ready; });
  context.mock.method(SettlementStore.prototype, 'close', async function(this: SettlementStore) {
    await close.call(this); closed = true; release();
  });
  const pending = listNativeSettlementSummaries(controller.signal);
  const refused = assert.rejects(pending, error => { assert(error instanceof ProtocolOwnerRefusal); assert.equal(error.cause, 'canceled'); return true; });
  await reading; controller.abort(); await refused; assert.equal(closed, true);
});
test('a failed store retirement is reported rather than downgraded to unavailable history', async context => {
  await unlock(); let store!: SettlementStore;
  const close = SettlementStore.prototype.close;
  context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async function(this: SettlementStore) { store = this; return ready; });
  context.mock.method(SettlementStore.prototype, 'close', async () => { throw new Error('Synthetic resource retirement failure.'); });
  try {
    await assert.rejects(listNativeSettlementSummaries(), error => { assert(error instanceof ProtocolOwnerRefusal); assert.equal(error.cause, 'retirement'); return true; });
  } finally { await close.call(store); }
});

test('standalone retained history exposes only exact proof dispositions after resource retirement', async () => {
  const ts=(await import('typescript')).default;
  const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8');
  const tree=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const name='inspectPrivateRetainedHistory';
  const entry=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert(entry);
  const code=ts.transpileModule(entry.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  for(const fault of ['none','created','closed','missing-row','binding','cleanup','revoked'] as const) {
    const wallet={},refundCaseId='f'.repeat(64),unsignedCaseId='e'.repeat(64),backend='same-backend';
    const signal=new AbortController().signal,relays=Object.freeze(['wss://relay.example']);
    const expected=[{caseId:refundCaseId,disposition:'confirmed-refund'},{caseId:unsignedCaseId,disposition:'retained-unsigned'}];
    const bindings={
      selectedRetainedHistory:()=>fault==='closed'?null:{refundCaseId,unsignedCaseId,...(fault==='created'?{createdPacket:'selected'}:{})},
      retainedHistoryForCase:(id:string)=>({selection:{disposition:id===refundCaseId?'confirmed-refund':'retained-unsigned'},assertCurrent(){}}),
      walletKeystore:{getUnlocked:()=>wallet},api:{getBaseUrl:()=>backend,getWalletApiStyle:()=> 'namespaced',getBackendGeneration:()=>version},
      settlementBackendIdentity:()=>backend,
      async listNativeSettlementSummaries(actual:AbortSignal) {
        reads++;assert.equal(actual,signal);
        return {state:'ready',summaries:[{id:refundCaseId,phase:'Ready',backendIdentity32:backend},
          ...(fault==='missing-row'?[]:[{id:unsignedCaseId,phase:'Ready',backendIdentity32:backend}])]};
      },
      async capturePriorSettledProofs(ids:string[],currentRelays:()=>readonly string[],check:()=>void,actual:AbortSignal) {
        opens++;assert.deepEqual(ids,[refundCaseId,unsignedCaseId]);assert.equal(currentRelays(),relays);assert.equal(actual,signal);check();
        return {proofs:Object.freeze([{},{}]),async close(){closes++;if(fault==='cleanup')throw Error('close');
          if(fault==='revoked')version++;}};
      },
      async inspectNativeRetainedHistoryHolds(actual:object,proofs:readonly object[],continuity:{signal:AbortSignal;assertCurrent():void}) {
        assert.equal(actual,wallet);assert.equal(proofs.length,2);assert.equal(continuity.signal,signal);continuity.assertCurrent();
        return fault==='binding'?[expected[1],expected[0]]:expected;
      },
      fail:(why:string)=>{throw Error(why);},
    };
    let reads=0,opens=0,closes=0,version=1;
    const inspect=new Function(...Object.keys(bindings),code+';return '+name+';')(...Object.values(bindings));
    if(fault==='none')assert.deepEqual(await inspect(relays,signal),{schema:1,kind:'private-ltc-retained-history-preflight',
      rows:expected,resourcesRetired:true,financialAuthority:false});
    else if(fault==='created')assert.deepEqual(await inspect(relays,signal),{schema:1,kind:'private-ltc-created-history-observation',
      createdCheckpointObserved:true,rows:expected,resourcesRetired:true,financialAuthority:false});
    else await assert.rejects(inspect(relays,signal));
    assert.equal(reads,fault==='closed'?0:1);
    assert.equal(opens,fault==='closed'||fault==='missing-row'?0:1);
    assert.equal(closes,opens);
  }
});
