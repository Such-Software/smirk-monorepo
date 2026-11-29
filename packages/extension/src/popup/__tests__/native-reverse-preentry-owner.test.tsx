import {LEGACY_NATIVE_CHAIN_PAIR} from '@smirk/core';
/** Executes the actual graph dialog and owner method with synthetic dependencies only. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import ts from 'typescript';
import {render} from 'preact';
import {installMiniDom,miniDocument,byTestId,click,type MiniElement} from '../../../../ui/src/components/__tests__/mini-dom';
import {consumeReversePreentryCancel,reversePreentryCanceled} from '../native-reverse-preentry-cancel';
const require=createRequire(import.meta.url);
async function harness(releaseFails=false){
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const dialog=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='confirmLtcLeaderTemplate');assert.ok(dialog);
 let method:ts.MethodDeclaration|undefined;const visit=(n:ts.Node)=>{if(ts.isMethodDeclaration(n)&&n.name.getText(ast)==='acceptReverseOnce')method=n;ts.forEachChild(n,visit);};visit(ast);assert.ok(method);
 const code=`let promptOpen=false,busy=false,entered=false,pending,child,childNative,initialReference; ${dialog.getText(ast)}; const handle={${method.getText(ast)}}; return handle;`;
 const js=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,jsxImportSource:'preact'}}).outputText;
 const restore=installMiniDom(),body=miniDocument.createElement('body');(miniDocument as typeof miniDocument & {body:MiniElement}).body=body;
 const ac=new AbortController();let releases=0,reserves=0,native=0,expired=false;
 class Refusal extends Error{constructor(readonly cause:string){super(cause);}}
 const scope={signal:ac.signal,assertCurrent(){if(ac.signal.aborted)throw Error('scope');}};
 const lease={mode:'ledger',assertCurrent(){},reserveProtocolUnsigned(){reserves++;}};
 const s={pair:LEGACY_NATIVE_CHAIN_PAIR,wallet:{addresses:{ltc:'synthetic'}},foregroundEpoch:{resume(){},capture(){return scope;}},check(){},checkOwner(){},async drain(){},async acquireLedger(){return lease;},async releaseLedger(){releases++;if(releaseFails)throw Error('release failed');},endStage(){}};
 const deps={render,foreground(){},ProtocolOwnerRefusal:Refusal,fail:(x:string)=>{throw new Refusal(x);},current(){},initialCurrent(){if(expired)throw Error('owner expired');},authorizeOperation:async()=>{throw Error('authorization refused');},wallet:{},followerParts:()=>[new Uint8Array([1]),new Uint8Array([2])],inspectPart:(_:unknown)=>({part:0,parentId28:'x'}),s,selectLtcLeaderTemplate:async()=>({template:{inputs:[],maxFee:'1',change:null,deadline:'1000'},address:'x',feeRate:1}),p:{amount_to:'1',fee_to:'1'},assertOrdinaryReverseRequesterTerms(){},selected:{initial:{}},amount:()=> '1',uint:()=>1n,throwFollowerFailure:(e:unknown)=>{throw e;},close:async()=>{},reversePreentryCanceled};
 let part=0;deps.inspectPart=()=>({part:part++,parentId28:'x'});
 const names=Object.keys(deps),handle=new Function('require','exports',...names,js)(require,{},...Object.values(deps));
 return {handle,ac,body,restore,expire:()=>{expired=true;},counts:()=>({releases,reserves,native})};
}
test('actual owner graph dialog abort retires lease before a proven pre-entry cancellation',async()=>{
 const x=await harness();try{const work=x.handle.acceptReverseOnce(new Uint8Array([1]),[]);void work.catch(()=>{});await new Promise(resolve=>setImmediate(resolve));const button=byTestId(x.body,'protocol-leader-confirm');assert.ok(button);assert.ok(parseInt(button.style.minHeight)>=44);assert.equal(button.style.background,'var(--smirk-accent)');x.ac.abort();let caught:unknown;try{await work;}catch(error){caught=error;}assert.equal(consumeReversePreentryCancel(caught),true);assert.equal(consumeReversePreentryCancel(caught),false);assert.deepEqual(x.counts(),{releases:1,reserves:0,native:0});assert.equal(x.body.childNodes.length,0);}finally{x.restore();}
});
test('actual owner lease retirement failure never produces the safe cancellation marker',async()=>{
 const x=await harness(true);try{const work=x.handle.acceptReverseOnce(new Uint8Array([1]),[]);void work.catch(()=>{});await new Promise(resolve=>setImmediate(resolve));x.ac.abort();let caught:unknown;try{await work;}catch(error){caught=error;}assert.ok(caught instanceof AggregateError);assert.equal(consumeReversePreentryCancel(caught),false);assert.equal(x.counts().reserves,0);}finally{x.restore();}
});


test('expired owner cannot issue proof after graph dialog abort',async()=>{
 const x=await harness();try{const work=x.handle.acceptReverseOnce(new Uint8Array([1]),[]);void work.catch(()=>{});await new Promise(resolve=>setImmediate(resolve));x.expire();x.ac.abort();let caught:unknown;try{await work;}catch(error){caught=error;}assert.equal(consumeReversePreentryCancel(caught),false);assert.equal(x.counts().releases,1);}finally{x.restore();}
});

test('authorization refusal after graph approval cannot issue pre-entry cancel proof',async()=>{
 const x=await harness();try{const work=x.handle.acceptReverseOnce(new Uint8Array([1]),[]);void work.catch(()=>{});await new Promise(resolve=>setImmediate(resolve));click(byTestId(x.body,'protocol-leader-confirm')!);let caught:unknown;try{await work;}catch(error){caught=error;}assert.equal(consumeReversePreentryCancel(caught),false);assert.equal(x.counts().releases,1);}finally{x.restore();}
});


test('actual trade-stage approval renders theme-aware usable controls and cancels cleanly',async()=>{
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='confirmTradeStage');assert.ok(fn);
 const js=ts.transpileModule(`let promptOpen=false;${fn.getText(ast)};return confirmTradeStage;`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,jsxImportSource:'preact'}}).outputText;
 const restore=installMiniDom(),body=miniDocument.createElement('body');(miniDocument as typeof miniDocument & {body:MiniElement}).body=body;
 class Refusal extends Error{constructor(readonly cause:string){super(cause);}}
 const ac=new AbortController(),scope={signal:ac.signal,assertCurrent(){}},session={foregroundEpoch:{capture:()=>scope},checkOwner(){}};
 try{const start=new Function('require','exports','render','foreground','ProtocolOwnerRefusal','fail',js)(require,{},render,()=>{},Refusal,(cause:string)=>{throw new Refusal(cause);});
  const work=start('Review this BTC offer',session,'You pay 0.1535 XMR and receive 0.0011 BTC.',scope,[['BTC fee rate','1000 sat/kvB'],['BTC return address','test address']]);void work.catch(()=>{});await new Promise(resolve=>setImmediate(resolve));
  assert.match(body.textContent,/You pay 0.1535 XMR and receive 0.0011 BTC/);
  assert.match(body.textContent,/Offer details.*BTC fee rate.*1000 sat\/kvB.*BTC return address.*test address/);
  const approve=byTestId(body,'protocol-stage-confirm')!,cancel=byTestId(body,'protocol-stage-cancel')!;
  assert.ok(parseInt(approve.style.minHeight)>=44);assert.ok(parseInt(cancel.style.minHeight)>=44);assert.equal(approve.style.background,'var(--smirk-accent)');
  click(cancel);await assert.rejects(work);assert.equal(body.childNodes.length,0);
 }finally{restore();}
});
