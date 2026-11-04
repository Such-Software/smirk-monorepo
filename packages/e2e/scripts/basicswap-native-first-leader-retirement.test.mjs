import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

const text=await readFile(new URL('./basicswap-native-first-leader.mjs',import.meta.url),'utf8');
const tree=ts.createSourceFile('runner.mjs',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
function actual(bindings){
 const names=['Refusal','need','causes','nativeFirstLeaderFailure','closeCase','bounded','own','firstFailure','caseFailure'],found=new Map();
 for(const n of tree.statements){
  if((ts.isFunctionDeclaration(n)||ts.isClassDeclaration(n))&&names.includes(n.name?.text))found.set(n.name.text,n.getText(tree).replace(/^export\s+/,''));
  if(ts.isVariableStatement(n))for(const d of n.declarationList.declarations)if(names.includes(d.name.getText(tree)))found.set(d.name.getText(tree),'const '+d.getText(tree)+';');
 }
 assert(names.every(n=>found.has(n)));
 return new Function(...Object.keys(bindings),[...found.values()].join('\n')+';return {closeCase,firstFailure,Refusal,nativeFirstLeaderFailure};')(...Object.values(bindings));
}
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function model(){
 const fixture=deferred(),identity={},failures=new WeakMap(),events=[],timers=new Map();let connected=true;
 const state={pending:new Set(),saved:{profile:identity,value:{profile:'/inert'}},signals:[],stage:'ready-cold-verification',fixtureLoaded:true,page:{},group:{observe:()=>({known:true,present:false})}};
 state.browser={isConnected:()=>connected,newBrowserCDPSession:async()=>({send:async command=>{assert.equal(command,'Browser.close');events.push('browser-close');connected=false;fixture.reject(Error('Context destroyed'));}})};
 const api=actual({performance,failures,profileIdentity:async()=>identity,sameOwnedChromiumProfile:(a,b)=>a===b,verifyPrepared:async()=>{},fixture:()=>{events.push('fixture-close');return fixture.promise;},process:{kill(){assert.fail('No child is owned');}},delay:async()=>{},clearTimeout:id=>timers.delete(id),setTimeout:(fn,ms)=>{const id={};timers.set(id,{fn,ms});return id;}});
 return {api,state,fixture,events,timers,failures};
}
test('actual shutdown joins page-owned retirement before closing its browser',async()=>{
 const f=model(),closing=f.api.closeCase(f.state);await flush();assert.deepEqual(f.events,['fixture-close']);assert.equal(f.api.closeCase(f.state),closing);
 f.fixture.resolve();const receipt=await closing;assert.deepEqual(f.events,['fixture-close','browser-close']);assert(receipt.normalExit&&receipt.terminal&&receipt.profileRetained);assert.equal(f.state.pending.size,0);assert.equal(f.timers.size,0);
});
test('page retirement rejection remains a refusal while browser cleanup completes',async()=>{
 const f=model(),primary=Error('synthetic page cleanup'),closing=f.api.closeCase(f.state);void closing.catch(()=>{});f.fixture.reject(primary);
 await assert.rejects(closing,error=>{const view=f.api.nativeFirstLeaderFailure(error);assert.equal(view.cause,'retirement');assert.equal(view.entryCause,'case-retirement');return true;});
 assert.deepEqual(f.events,['fixture-close','browser-close']);assert(f.state.receipt.terminal);assert.equal(f.state.pending.size,0);
});
test('stalled page retirement is bounded and still closes the owning browser',async()=>{
 const f=model(),closing=f.api.closeCase(f.state);void closing.catch(()=>{});await flush();assert.deepEqual(f.events,['fixture-close']);
 const wait=[...f.timers.values()].find(t=>t.ms===5000);assert(wait);wait.fn();await assert.rejects(closing);assert(f.events.includes('browser-close'));assert(f.state.receipt.terminal);assert.equal(f.state.pending.size,0);
});
test('shutdown retains a prior economic failure instead of relabeling it as cold verification',async()=>{
 const f=model();f.state.stage='economic-fund';const primary=new f.api.Refusal('entry');f.api.firstFailure(f.state,primary);const closing=f.api.closeCase(f.state);void closing.catch(()=>{});f.fixture.resolve();
 await assert.rejects(closing,error=>{assert.deepEqual(f.api.nativeFirstLeaderFailure(error),{cause:'entry',entryCause:'economic-fund'});return true;});assert(f.state.receipt.terminal);
});
