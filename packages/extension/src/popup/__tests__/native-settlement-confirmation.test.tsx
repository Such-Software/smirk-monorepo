/** Actual confirmation rendering with synthetic session signals, never native actors. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import ts from 'typescript';
import {render} from 'preact';
import {installMiniDom,miniDocument,byTestId,click,type MiniElement} from '../../../../ui/src/components/__tests__/mini-dom';
const require=createRequire(import.meta.url);
async function harness(){
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='settlementConfirmation');assert.ok(fn);
 const buttonSource=await readFile(new URL('../../../../ui/src/components/Button.tsx',import.meta.url),'utf8');
 const buttonJS=ts.transpileModule(buttonSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,jsxImportSource:'preact'}}).outputText;
 const Button=new Function('require','exports',buttonJS+';return exports.Button;')(require,{});
 const js=ts.transpileModule(`let promptOpen=false;${fn.getText(ast)};return settlementConfirmation;`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,jsxImportSource:'preact'}}).outputText;
 const restore=installMiniDom(),body=miniDocument.createElement('body');(miniDocument as typeof miniDocument & {body:MiniElement}).body=body;
 class Refusal extends Error{constructor(readonly cause:string){super(cause);}}
 const controller=new AbortController();let live=true,checks=0;
 const session={foregroundEpoch:{capture:()=>({signal:controller.signal,assertCurrent(){if(!live||controller.signal.aborted)throw new Refusal('foreground');}})},checkOwner(){checks++;}};
 const start=new Function('require','exports','render','Button','foreground','ProtocolOwnerRefusal','fail',js)(require,{},render,Button,()=>{},Refusal,(cause:string)=>{throw new Refusal(cause);});
 return {body,restore,controller,start:(details:readonly [string,string][]=[['Funding amount','0.0011 LTC'],['Transaction','synthetic-public-transaction']])=>start(session,'Fund P2P swap','Review the exact transaction.',details) as Promise<void>,expire(){live=false;},checks:()=>checks};
}
test('actual settlement confirmation keeps details, themed 44px actions and one bounded detail scroller',async()=>{
 const h=await harness();try{
  const work=h.start();void work.catch(()=>{});await new Promise(resolve=>setImmediate(resolve));
  const approve=byTestId(h.body,'settlement-approve')!,cancel=byTestId(h.body,'settlement-cancel')!,details=byTestId(h.body,'settlement-details')!;
  assert.ok(approve&&cancel&&details);assert.ok(h.body.textContent.includes('0.0011 LTC'));assert.ok(h.body.textContent.includes('synthetic-public-transaction'));
  for(const button of [approve,cancel])assert.ok(parseInt(button.style.height)>=44);
  assert.equal(approve.style.background,'var(--smirk-accent)');assert.equal(approve.style.color,'var(--smirk-accent-fg)');
  assert.equal(details.style.overflowY,'auto');assert.equal(details.style.overscrollBehavior,'contain');
  const panel=details.parentNode as MiniElement;assert.equal(panel.style.overflow,'hidden');assert.equal(panel.style.background,'var(--smirk-bg-elevated, var(--smirk-bg))');
  assert.equal(panel.style.maxHeight,'100%');assert.equal(Number.parseFloat(panel.style.minWidth),0);
  click(approve);await work;assert.equal(h.checks(),2);assert.equal(h.body.childNodes.length,0);
 }finally{h.restore();}
});
test('actual settlement Cancel and foreground abort retain typed refusal and allow a fresh prompt',async()=>{
 for(const mode of ['cancel','abort']){
  const h=await harness();try{const work=h.start();void work.catch(()=>{});
   if(mode==='cancel')click(byTestId(h.body,'settlement-cancel')!);else h.controller.abort();
   await assert.rejects(work,(e:any)=>e.cause==='canceled');assert.equal(h.body.childNodes.length,0);
   if(mode==='cancel'){const retry=h.start();void retry.catch(()=>{});click(byTestId(h.body,'settlement-approve')!);await retry;}
  }finally{h.restore();}
 }
});
test('actual approval still refuses expired scope and concurrent prompt',async()=>{
 const h=await harness();try{const work=h.start();void work.catch(()=>{});await assert.rejects(h.start(),(e:any)=>e.cause==='busy');
  h.expire();click(byTestId(h.body,'settlement-approve')!);await assert.rejects(work,(e:any)=>e.cause==='foreground');assert.equal(h.body.childNodes.length,0);
 }finally{h.restore();}
});
