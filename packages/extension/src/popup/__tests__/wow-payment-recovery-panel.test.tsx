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
beforeEach(()=>{restore=installMiniDom();root=miniDocument.createElement('div');Object.assign(miniDocument,{visibilityState:'visible',addEventListener(){},removeEventListener(){}});previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window');Object.defineProperty(globalThis,'window',{configurable:true,value:{confirm:()=>true}});});
afterEach(()=>{render(null,root as unknown as Element);restore();if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);else Reflect.deleteProperty(globalThis,'window');});
async function panel(read:Function,action:Function){
 const source=await readFile(new URL('../wow-payment-recovery-panel.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('panel.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const fn=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='WowPaymentRecoveryPanel');assert.ok(fn);
 const code=ts.transpileModule(fn.getText(tree).replace(/^export /,'')+'\nreturn WowPaymentRecoveryPanel',{compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React,jsxFactory:'h'}}).outputText;
 return new Function('h','useEffect','useRef','useState','formatAmountWithTicker','readWowRecovery','actOnWowRecovery','WowLedgerRefusal',code)(h,useEffect,useRef,useState,formatAmountWithTicker,read,action,WowLedgerRefusal);
}
const row={operation32:'1'.repeat(64),planDigest32:'2'.repeat(64),kind:'OrdinaryWow',phase:'Signed',recipient:'WW',amountAtomic:'100000000000',maxFeeAtomic:'1000',feeAtomic:'500',transaction32:'3'.repeat(64),attempt:'none'};
test('rendered panel reads only on gesture and requires a separate confirmation to submit',async()=>{
 let reads=0,actions=0,allow=false;const wallet={};(globalThis as any).window.confirm=()=>allow;
 const Panel=await panel(async()=>{reads++;return [row];},async()=>{actions++;return null;});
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
test('detached controls and a hidden page cannot start a payment action',async()=>{
 let actions=0,confirmations=0;const wallet={},other={};(globalThis as any).window.confirm=()=>{confirmations++;return true;};
 const Panel=await panel(async()=>[row],async()=>{actions++;return null;});act(()=>render(h(Panel,{wallet}),root as unknown as Element));await flush();
 click(byTestId(root,'wow-recovery-read')!);await flush();const old=byTestId(root,'wow-recovery-broadcast')!;
 Object.assign(miniDocument,{visibilityState:'hidden'});click(old);await flush();assert.equal(confirmations,0);assert.equal(actions,0);
 Object.assign(miniDocument,{visibilityState:'visible'});act(()=>render(h(Panel,{wallet:other}),root as unknown as Element));await flush();click(old);await flush();assert.equal(confirmations,0);assert.equal(actions,0);
});

test('read-only recovery distinguishes a never-enrolled wallet from damaged or missing enrolled state',async()=>{
 for(const [cause,expected] of [['ledger_enrollment_required','have not been set up'],['enrollment_missing','Payment recovery is unavailable']] as const){
  const Panel=await panel(async()=>{throw new WowLedgerRefusal(cause);},async()=>{throw Error('unexpected action');});
  act(()=>render(h(Panel,{wallet:{}}),root as unknown as Element));await flush();click(byTestId(root,'wow-recovery-read')!);await flush();
  assert.ok(root.textContent.includes(expected));assert.equal(byTestId(root,'wow-recovery-broadcast'),null);
  render(null,root as unknown as Element);
 }
});
