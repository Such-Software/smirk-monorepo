import { beforeEach,afterEach,test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { h,render } from 'preact';
import { useEffect,useRef,useState } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { formatAmountWithTicker } from '@smirk/ui';
import { WowLedgerRefusal } from '@smirk/core/internal/wallet-authority';
import ts from 'typescript';
import { installMiniDom,miniDocument,byTestId,click,type MiniElement } from '../../../../ui/src/components/__tests__/mini-dom';

let root:MiniElement,restore:()=>void,previousWindow:PropertyDescriptor|undefined;
const flush=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
beforeEach(()=>{restore=installMiniDom();root=miniDocument.createElement('div');Object.assign(miniDocument,{visibilityState:'visible',addEventListener(){},removeEventListener(){}});previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window');Object.defineProperty(globalThis,'window',{configurable:true,value:{confirm:()=>{throw Error('Browser-native confirmation must not be used.');}}});});
afterEach(()=>{render(null,root as unknown as Element);restore();if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);else Reflect.deleteProperty(globalThis,'window');});
async function panel(read:Function,action:Function,confirm:Function=async()=>true){
 const source=await readFile(new URL('../wow-payment-recovery-panel.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('panel.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const fn=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='WowPaymentRecoveryPanel');assert.ok(fn);
 const code=ts.transpileModule(fn.getText(tree).replace(/^export /,'')+'\nreturn WowPaymentRecoveryPanel',{compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React,jsxFactory:'h'}}).outputText;
 return new Function('h','useEffect','useRef','useState','formatAmountWithTicker','readWowRecovery','actOnWowRecovery','WowLedgerRefusal','confirmAction','confirmUnsignedRelease',code)(h,useEffect,useRef,useState,formatAmountWithTicker,read,action,WowLedgerRefusal,confirm,confirm);
}
const row={operation32:'1'.repeat(64),planDigest32:'2'.repeat(64),kind:'OrdinaryWow',phase:'Signed',recipient:'WW',amountAtomic:'100000000000',maxFeeAtomic:'1000',feeAtomic:'500',transaction32:'3'.repeat(64),attempt:'none'};
test('rendered panel reads only on gesture and requires a separate confirmation to submit',async()=>{
 let reads=0,actions=0,allow=false;const wallet={};
 const Panel=await panel(async()=>{reads++;return [row];},async()=>{actions++;return null;},async()=>allow);
 act(()=>render(h(Panel,{wallet}),root as unknown as Element));await flush();assert.equal(reads,0);assert.equal(actions,0);
 click(byTestId(root,'wow-recovery-read')!);await flush();assert.equal(reads,1);assert.ok(root.textContent.includes('1 WOW'));
 click(byTestId(root,'wow-recovery-broadcast')!);await flush();assert.equal(actions,0);
 allow=true;click(byTestId(root,'wow-recovery-broadcast')!);await flush();assert.equal(actions,1);assert.equal(reads,2);
});
test('late reads for a replaced wallet are not rendered',async()=>{
 let finish!:(rows:unknown[])=>void;const Panel=await panel(()=>new Promise(resolve=>{finish=resolve;}),async()=>null),first={},second={};
 act(()=>render(h(Panel,{wallet:first}),root as unknown as Element));await flush();click(byTestId(root,'wow-recovery-read')!);await flush();
 act(()=>render(h(Panel,{wallet:second}),root as unknown as Element));finish([row]);await flush();assert.equal(byTestId(root,'wow-recovery-broadcast'),null);
});
test('a replacement wallet can read before an aborted old request finishes',async()=>{
 let finish!:(rows:unknown[])=>void,reads=0,oldSignal:AbortSignal|undefined;
 const first={},second={},newRow={...row,operation32:'5'.repeat(64),recipient:'new wallet'};
 const Panel=await panel(async(wallet:unknown,signal:AbortSignal)=>{reads++;if(wallet===first){oldSignal=signal;return new Promise(resolve=>{finish=resolve;});}return [newRow];},async()=>null);
 act(()=>render(h(Panel,{wallet:first}),root as unknown as Element));await flush();click(byTestId(root,'wow-recovery-read')!);await flush();
 act(()=>render(h(Panel,{wallet:second}),root as unknown as Element));await flush();assert.equal(oldSignal?.aborted,true);
 click(byTestId(root,'wow-recovery-read')!);await flush();assert.equal(reads,2);assert.ok(root.textContent.includes('new wallet'));
 finish([row]);await flush();assert.ok(root.textContent.includes('new wallet'));assert.ok(!root.textContent.includes('to WW'));
});
test('returning to the page can read again without waiting on an aborted hidden request',async()=>{
 let finish!:(rows:unknown[])=>void,reads=0,signal:AbortSignal|undefined,visibility!:()=>void;
 Object.assign(miniDocument,{addEventListener(type:string,listener:()=>void){if(type==='visibilitychange')visibility=listener;}});
 const wallet={},fresh={...row,recipient:'fresh result'},Panel=await panel(async(_wallet:unknown,next:AbortSignal)=>{reads++;if(reads===1){signal=next;return new Promise(resolve=>{finish=resolve;});}return [fresh];},async()=>null);
 act(()=>render(h(Panel,{wallet}),root as unknown as Element));await flush();click(byTestId(root,'wow-recovery-read')!);await flush();
 Object.assign(miniDocument,{visibilityState:'hidden'});visibility();await flush();assert.equal(signal?.aborted,true);
 Object.assign(miniDocument,{visibilityState:'visible'});click(byTestId(root,'wow-recovery-read')!);await flush();assert.equal(reads,2);assert.ok(root.textContent.includes('fresh result'));
 finish([row]);await flush();assert.ok(root.textContent.includes('fresh result'));
});
test('detached controls and a hidden page cannot start a payment action',async()=>{
 let actions=0,confirmations=0;const wallet={},other={};
 const Panel=await panel(async()=>[row],async()=>{actions++;return null;},async()=>{confirmations++;return true;});act(()=>render(h(Panel,{wallet}),root as unknown as Element));await flush();
 click(byTestId(root,'wow-recovery-read')!);await flush();const old=byTestId(root,'wow-recovery-broadcast')!;
 Object.assign(miniDocument,{visibilityState:'hidden'});click(old);await flush();assert.equal(confirmations,0);assert.equal(actions,0);
 Object.assign(miniDocument,{visibilityState:'visible'});act(()=>render(h(Panel,{wallet:other}),root as unknown as Element));await flush();click(old);await flush();assert.equal(confirmations,0);assert.equal(actions,0);
});

test('pending consent blocks duplicate actions and reads until an explicit answer',async()=>{
 let reads=0,actions=0,questions=0,answer!:(value:boolean)=>void;
 const wallet={},Panel=await panel(async()=>{reads++;return [row];},async()=>{actions++;return null;},()=>{questions++;return new Promise<boolean>(resolve=>{answer=resolve;});});
 act(()=>render(h(Panel,{wallet}),root as unknown as Element));await flush();click(byTestId(root,'wow-recovery-read')!);await flush();
 const control=byTestId(root,'wow-recovery-broadcast')!;click(control);await flush();click(control);click(byTestId(root,'wow-recovery-read')!);await flush();
 assert.equal(questions,1);assert.equal(reads,1);assert.equal(actions,0);
 answer(true);await flush();assert.equal(actions,1);assert.equal(reads,2);
});

test('late consent after a wallet replacement cannot start recovery',async()=>{
 let actions=0,answer!:(value:boolean)=>void,signal:AbortSignal|undefined;
 const first={},second={},Panel=await panel(async()=>[row],async()=>{actions++;return null;},(_question:string,next:AbortSignal)=>{signal=next;return new Promise<boolean>(resolve=>{answer=resolve;});});
 act(()=>render(h(Panel,{wallet:first}),root as unknown as Element));await flush();click(byTestId(root,'wow-recovery-read')!);await flush();click(byTestId(root,'wow-recovery-broadcast')!);await flush();
 act(()=>render(h(Panel,{wallet:second}),root as unknown as Element));await flush();assert.equal(signal?.aborted,true);
 assert.equal(byTestId(root,'wow-recovery-broadcast'),null);click(byTestId(root,'wow-recovery-read')!);await flush();assert.ok(byTestId(root,'wow-recovery-broadcast'));
 answer(true);await flush();assert.equal(actions,0);
});

test('late consent on a hidden page or after unmount cannot start recovery',async()=>{
 for(const leave of ['hidden','unmount']){
  let actions=0,answer!:(value:boolean)=>void,signal:AbortSignal|undefined;
  const wallet={},Panel=await panel(async()=>[row],async()=>{actions++;return null;},(_question:string,next:AbortSignal)=>{signal=next;return new Promise<boolean>(resolve=>{answer=resolve;});});
  Object.assign(miniDocument,{visibilityState:'visible'});act(()=>render(h(Panel,{wallet}),root as unknown as Element));await flush();click(byTestId(root,'wow-recovery-read')!);await flush();click(byTestId(root,'wow-recovery-broadcast')!);await flush();
  if(leave==='hidden')Object.assign(miniDocument,{visibilityState:'hidden'});
  else{act(()=>render(null,root as unknown as Element));await flush();assert.equal(signal?.aborted,true);}
  answer(true);await flush();assert.equal(actions,0);render(null,root as unknown as Element);
 }
});

test('a detached control for a replaced saved row cannot ask for consent',async()=>{
 let reads=0,questions=0,actions=0;
 const wallet={},Panel=await panel(async()=>{reads++;return [reads===1?row:{...row,operation32:'4'.repeat(64)}];},async()=>{actions++;return null;},async()=>{questions++;return true;});
 act(()=>render(h(Panel,{wallet}),root as unknown as Element));await flush();click(byTestId(root,'wow-recovery-read')!);await flush();const old=byTestId(root,'wow-recovery-broadcast')!;
 click(byTestId(root,'wow-recovery-read')!);await flush();click(old);await flush();assert.equal(questions,0);assert.equal(actions,0);
});

test('read-only recovery distinguishes a never-enrolled wallet from damaged or missing enrolled state',async()=>{
 for(const [cause,expected] of [['ledger_enrollment_required','have not been set up'],['enrollment_missing','Payment recovery is unavailable']] as const){
  const Panel=await panel(async()=>{throw new WowLedgerRefusal(cause);},async()=>{throw Error('unexpected action');});
  act(()=>render(h(Panel,{wallet:{}}),root as unknown as Element));await flush();click(byTestId(root,'wow-recovery-read')!);await flush();
  assert.ok(root.textContent.includes(expected));assert.equal(byTestId(root,'wow-recovery-broadcast'),null);
  render(null,root as unknown as Element);
 }
});

test('XMR panel forwards its selected asset and cancellation never submits',async()=>{
 const wallet={},xmr={...row,kind:'OrdinaryXmr',amountAtomic:'1000000000000'};let reads=0,actions=0,allow=false;
 const Panel=await panel(async(value:unknown,_signal:AbortSignal,_page:number,asset:string)=>{assert.equal(value,wallet);assert.equal(asset,'xmr');reads++;return [xmr];},
 async(value:unknown,saved:unknown,action:string,_signal:AbortSignal,asset:string)=>{assert.equal(value,wallet);assert.equal(saved,xmr);assert.equal(asset,'xmr');assert.equal(action,'broadcast');actions++;},async()=>allow);
 act(()=>render(h(Panel,{wallet,asset:'xmr'}),root as unknown as Element));await flush();assert.equal(reads,0);
 click(byTestId(root,'xmr-recovery-read')!);await flush();assert.ok(root.textContent.includes('1 XMR'));assert.equal(byTestId(root,'wow-recovery-read'),null);
 click(byTestId(root,'xmr-recovery-broadcast')!);await flush();assert.equal(actions,0);
 allow=true;click(byTestId(root,'xmr-recovery-broadcast')!);await flush();assert.equal(actions,1);assert.equal(reads,2);
});
test('asset replacement aborts pending consent and does not expose other-asset actions',async()=>{
 let answer!:(value:boolean)=>void,signal:AbortSignal|undefined,actions=0;
 const wallet={},Panel=await panel(async()=>[row],async()=>{actions++;},(_question:string,next:AbortSignal)=>{signal=next;return new Promise<boolean>(resolve=>{answer=resolve;});});
 act(()=>render(h(Panel,{wallet,asset:'wow'}),root as unknown as Element));await flush();click(byTestId(root,'wow-recovery-read')!);await flush();
 const old=byTestId(root,'wow-recovery-broadcast')!;click(old);await flush();
 act(()=>render(h(Panel,{wallet,asset:'xmr'}),root as unknown as Element));await flush();assert.equal(signal?.aborted,true);
 answer(true);await flush();click(old);await flush();assert.equal(actions,0);
 click(byTestId(root,'xmr-recovery-read')!);await flush();assert.equal(byTestId(root,'xmr-recovery-broadcast'),null);assert.equal(byTestId(root,'xmr-recovery-sign'),null);
});
test('late WOW read cannot replace the current XMR snapshot',async()=>{
 let finish!:(rows:unknown[])=>void,oldSignal:AbortSignal|undefined;
 const wallet={},xmr={...row,kind:'OrdinaryXmr',recipient:'selected XMR',amountAtomic:'1000000000000'};
 const Panel=await panel(async(_wallet:unknown,signal:AbortSignal,_page:number,asset:string)=>{if(asset==='wow'){oldSignal=signal;return new Promise(resolve=>{finish=resolve;});}return [xmr];},async()=>null);
 act(()=>render(h(Panel,{wallet,asset:'wow'}),root as unknown as Element));await flush();click(byTestId(root,'wow-recovery-read')!);await flush();
 act(()=>render(h(Panel,{wallet,asset:'xmr'}),root as unknown as Element));await flush();assert.equal(oldSignal?.aborted,true);
 click(byTestId(root,'xmr-recovery-read')!);await flush();finish([row]);await flush();assert.ok(root.textContent.includes('selected XMR'));assert.ok(!root.textContent.includes('to WW'));
});

for (const asset of ['xmr','wow'] as const) {
  test(asset + ' reports release only after the exact interrupted record disappears', async () => {
    const interrupted = {...row,kind:asset==='xmr'?'OrdinaryXmr':'OrdinaryWow',phase:'PreparingStarted',
      feeAtomic:null,transaction32:null};
    let saved = [interrupted], released = 0;
    const Panel = await panel(async()=>saved, async (_wallet:unknown, item:unknown, action:string)=>{
      assert.equal(item,interrupted);
      assert.equal(action,'release');
      return null;
    });
    act(()=>render(h(Panel,{wallet:{},asset,onReleased:()=>released++}),root as unknown as Element));
    await flush();
    click(byTestId(root,asset+'-recovery-read')!);
    await flush();
    click(byTestId(root,asset+'-recovery-release')!);
    await flush();
    assert.match(root.textContent,/Release could not be verified/);
    assert.equal(released,0);
    saved = [];
    click(byTestId(root,asset+'-recovery-release')!);
    await flush();
    assert.match(root.textContent,/payment released. Nothing was sent/);
    assert.equal(released,1);
    assert.equal(byTestId(root,asset+'-recovery-release'),null);
  });
}

test('tip recovery never signs or relays a saved recipient, even when the transaction is unknown', async () => {
  const calls: string[] = [];
  const saved = [
    { ...row, phase: 'Reserved', transaction32: null },
    { ...row, operation32: '4'.repeat(64) },
    { ...row, operation32: '5'.repeat(64), attempt: 'unknown' },
  ];
  const Panel = await panel(async () => saved, async (_wallet: unknown, _row: unknown, action: string) => {
    calls.push(action);
    return 'unknown';
  });
  act(() => render(h(Panel, { wallet: {}, tipReview: true }), root as unknown as Element));
  await flush();
  click(byTestId(root, 'wow-recovery-read')!);
  await flush();
  for (const action of ['sign', 'broadcast', 'retry']) assert.equal(byTestId(root, 'wow-recovery-' + action), null);
  assert.ok(byTestId(root, 'wow-recovery-release'));
  click(byTestId(root, 'wow-recovery-check')!);
  await flush();
  assert.deepEqual(calls, ['check']);
});

for (const phase of ['Prepared', 'SigningStarted'] as const) {
  test('a ' + phase + ' payment that was never signed offers release, in Send and in tip review', async () => {
    const unsigned = { ...row, phase, transaction32: null };
    for (const tipReview of [false, true]) {
      const Panel = await panel(async () => [unsigned], async () => null);
      act(() => render(h(Panel, { wallet: {}, tipReview }), root as unknown as Element));
      await flush();
      click(byTestId(root, 'wow-recovery-read')!);
      await flush();
      assert.ok(byTestId(root, 'wow-recovery-release'));
      assert.equal(byTestId(root, 'wow-recovery-broadcast'), null);
      if (tipReview) {
        assert.equal(byTestId(root, 'wow-recovery-sign'), null);
        assert.ok(root.textContent.includes('never signed'));
      }
      act(() => render(null, root as unknown as Element));
    }
  });
}
test('a signed payment never offers release', async () => {
  const Panel = await panel(async () => [row, { ...row, operation32: '6'.repeat(64), attempt: 'unknown' }], async () => null);
  act(() => render(h(Panel, { wallet: {} }), root as unknown as Element));
  await flush();
  click(byTestId(root, 'wow-recovery-read')!);
  await flush();
  assert.equal(byTestId(root, 'wow-recovery-release'), null);
});

for (const asset of ['xmr', 'wow'] as const) {
  test(asset + ' failed read after release never claims success or repeats the action', async () => {
    const interrupted = { ...row, kind: asset === 'xmr' ? 'OrdinaryXmr' : 'OrdinaryWow',
      phase: 'PreparingStarted', feeAtomic: null, transaction32: null };
    let reads = 0, actions = 0, released = 0;
    const Panel = await panel(async () => {
      if (++reads === 1) return [interrupted];
      if (reads === 2) throw Error('storage unavailable after commit');
      return [];
    }, async (_wallet: unknown, item: unknown, action: string) => {
      assert.equal(item, interrupted);
      assert.equal(action, 'release');
      actions++;
      return null;
    });
    act(() => render(h(Panel, { wallet: {}, asset, onReleased: () => released++ }), root as unknown as Element));
    await flush();
    const check = () => click(byTestId(root, asset + '-recovery-read')!);
    check();
    await flush();
    click(byTestId(root, asset + '-recovery-release')!);
    await flush();
    assert.equal(actions, 1);
    assert.equal(released, 0);
    assert.match(root.textContent, /Release status unknown. Check saved payments again/);
    assert.doesNotMatch(root.textContent, /payment released/);
    assert.equal(byTestId(root, asset + '-recovery-release'), null);
    check();
    await flush();
    assert.equal(reads, 3);
    assert.equal(actions, 1);
    assert.equal(released, 0);
    assert.match(root.textContent, /No ordinary .* payments were found/);
  });
}

test('hiding the popup during release asks for a fresh check and ignores late success', async () => {
  let visibility!: () => void, done!: () => void, releases = 0, calls = 0;
  Object.assign(miniDocument, { addEventListener(type: string, listener: () => void) {
    if (type === 'visibilitychange') visibility = listener;
  } });
  const held = { ...row, phase: 'Reserved', feeAtomic: null, transaction32: null };
  const Panel = await panel(async () => calls ? [] : [held], async () => {
    calls++;
    await new Promise<void>(resolve => { done = resolve; });
    return null;
  });
  act(() => render(h(Panel, {wallet: {}, onReleased: () => releases++}), root as unknown as Element));
  await flush();
  click(byTestId(root, 'wow-recovery-read')!);
  await flush();
  click(byTestId(root, 'wow-recovery-release')!);
  await flush();
  assert.match(root.textContent, /Releasing/);
  Object.assign(miniDocument, {visibilityState: 'hidden'});
  visibility();
  await flush();
  Object.assign(miniDocument, {visibilityState: 'visible'});
  done();
  await flush();
  assert.match(root.textContent, /Release status unknown. Check saved payments again/);
  assert.equal(releases, 0);
  click(byTestId(root, 'wow-recovery-read')!);
  await flush();
  assert.match(root.textContent, /No ordinary WOW payments/);
  assert.equal(calls, 1);
});
