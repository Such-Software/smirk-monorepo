import { test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import ts from 'typescript';
import assert from 'node:assert/strict';
import { confirmAction, showMessage, useActionDialogScope } from '../action-dialog';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { installMiniDom, miniDocument, MiniElement, buttonsByText, click } from '../../../../ui/src/components/__tests__/mini-dom';

function fixture() {
  const restore = installMiniDom(), body = miniDocument.createElement('body');
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['body','activeElement','visibilityState','addEventListener','removeEventListener']) saved.set(key,Object.getOwnPropertyDescriptor(miniDocument,key));
  const documentEvents = new EventTarget(), windowEvents = new EventTarget();
  Object.defineProperties(miniDocument, {
    body:{configurable:true,value:body}, activeElement:{configurable:true,writable:true,value:null},
    visibilityState:{configurable:true,writable:true,value:'visible'},
    addEventListener:{configurable:true,value:documentEvents.addEventListener.bind(documentEvents)},
    removeEventListener:{configurable:true,value:documentEvents.removeEventListener.bind(documentEvents)},
  });
  const oldWindow=Object.getOwnPropertyDescriptor(globalThis,'window'), oldElement=Object.getOwnPropertyDescriptor(globalThis,'HTMLElement');
  Object.defineProperty(globalThis,'window',{configurable:true,value:windowEvents});
  Object.defineProperty(globalThis,'HTMLElement',{configurable:true,value:MiniElement});
  const oldFocus=Object.getOwnPropertyDescriptor(MiniElement.prototype,'focus');
  const oldContains=Object.getOwnPropertyDescriptor(MiniElement.prototype,'contains');
  const oldConnected=Object.getOwnPropertyDescriptor(MiniElement.prototype,'isConnected');
  Object.defineProperty(MiniElement.prototype,'focus',{configurable:true,value:function(this:MiniElement){
    (document as unknown as {activeElement:MiniElement}).activeElement=this;documentEvents.dispatchEvent(new Event('focusin'));
  }});
  Object.defineProperty(MiniElement.prototype,'contains',{configurable:true,value:function(this:MiniElement,node:MiniElement|null){for(let at=node;at;at=at.parentNode as MiniElement|null)if(at===this)return true;return false;}});
  Object.defineProperty(MiniElement.prototype,'isConnected',{configurable:true,get:function(this:MiniElement){for(let at:MiniElement|null=this;at;at=at.parentNode as MiniElement|null)if(at===body)return true;return false;}});
  const prior=miniDocument.createElement('button');body.appendChild(prior);(prior as unknown as HTMLElement).focus();
  const emit=(type:string,key?:string,shiftKey=false)=>{const event=new Event(type,{cancelable:true});Object.assign(event,{key,shiftKey});documentEvents.dispatchEvent(event);return event;};
  const close=()=>{
    for(const [key,value] of saved)value?Object.defineProperty(miniDocument,key,value):delete (miniDocument as unknown as Record<string,unknown>)[key];
    for(const [key,value] of [['focus',oldFocus],['contains',oldContains],['isConnected',oldConnected]] as const)value?Object.defineProperty(MiniElement.prototype,key,value):delete (MiniElement.prototype as unknown as Record<string,unknown>)[key];
    for(const [key,value] of [['window',oldWindow],['HTMLElement',oldElement]] as const)value?Object.defineProperty(globalThis,key,value):delete (globalThis as Record<string,unknown>)[key];
    restore();
  };
  return {body,prior,emit,windowEvents,close};
}

test('self-mounted consent requires explicit Continue and restores focus',async()=>{
 const f=fixture();try{
  let settled=false;const pending=confirmAction('Public synthetic intent\nReview it.').then(value=>{settled=true;return value;});
  await Promise.resolve();assert.equal(settled,false);
  const cancel=buttonsByText(f.body,/^Cancel$/)[0],proceed=buttonsByText(f.body,/^Continue$/)[0];assert(cancel&&proceed);
  assert.equal(document.activeElement,cancel);assert(f.body.textContent.includes('Public synthetic intent'));
  click(proceed);assert.equal(await pending,true);assert.equal(document.activeElement,f.prior);assert.equal(buttonsByText(f.body,/^Continue$/).length,0);
 }finally{f.close();}
});
test('cancellation, concurrency, abort and lifecycle loss never approve',async()=>{
 const f=fixture();try{
  const pending=confirmAction('first');assert.equal(await confirmAction('concurrent'),false);click(buttonsByText(f.body,/^Cancel$/)[0]!);assert.equal(await pending,false);
  const escaped=confirmAction('escape');f.emit('keydown','Escape');assert.equal(await escaped,false);
  const controller=new AbortController(),aborted=confirmAction('abort',controller.signal);controller.abort();assert.equal(await aborted,false);assert.equal(await confirmAction('already aborted',controller.signal),false);
  const hidden=confirmAction('hidden');Object.defineProperty(document,'visibilityState',{configurable:true,writable:true,value:'hidden'});f.emit('visibilitychange');assert.equal(await hidden,false);assert.equal(await confirmAction('not visible'),false);
  Object.defineProperty(document,'visibilityState',{configurable:true,writable:true,value:'visible'});
  const retired=confirmAction('retire');f.windowEvents.dispatchEvent(new Event('pagehide'));assert.equal(await retired,false);
 }finally{f.close();}
});
test('keyboard and focus stay within the modal until it closes',async()=>{
 const f=fixture();try{
  const pending=confirmAction('focus');const cancel=buttonsByText(f.body,/^Cancel$/)[0]!,proceed=buttonsByText(f.body,/^Continue$/)[0]!;
  assert(f.emit('keydown','Tab',true).defaultPrevented);assert.equal(document.activeElement,proceed);
  f.emit('keydown','Tab');assert.equal(document.activeElement,cancel);
  (f.prior as unknown as HTMLElement).focus();assert.equal(document.activeElement,cancel);
  click(cancel);assert.equal(await pending,false);
  (f.prior as unknown as HTMLElement).focus();assert.equal(document.activeElement,f.prior);
  const message=showMessage('public message');assert(buttonsByText(f.body,/^Close$/)[0]);click(buttonsByText(f.body,/^Close$/)[0]!);await message;
 }finally{f.close();}
});

test('caller scope replacement and unmount cancel a pending prompt',async()=>{
 const f=fixture();try{
  const owner=miniDocument.createElement('div');f.body.appendChild(owner);
  let scope!:ReturnType<typeof useActionDialogScope>;
  function Owner({id}:{id:number}){scope=useActionDialogScope(id);return null;}
  await act(()=>{render(h(Owner,{id:1}),owner as unknown as Element);});
  const old=scope,pending=confirmAction('captured owner',old.signal);
  await act(()=>{render(h(Owner,{id:2}),owner as unknown as Element);});
  assert.equal(old.isCurrent(),false);assert.equal(await pending,false);assert.equal(scope.isCurrent(),true);
  const unmount=confirmAction('unmount owner',scope.signal);
  await act(()=>{render(null,owner as unknown as Element);});assert.equal(await unmount,false);assert.equal(scope.isCurrent(),false);
 }finally{f.close();}
});

test('shared popup UI uses in-app consent rather than unsupported native dialog APIs',async()=>{
 const root=new URL('../',import.meta.url),violations:string[]=[];
 async function walk(dir:URL):Promise<void>{
  for(const item of await readdir(dir,{withFileTypes:true})){
   if(item.name==='__tests__')continue;
   const url=new URL(item.name+(item.isDirectory()?'/':''),dir);
   if(item.isDirectory()){await walk(url);continue;}
   if(!/\.tsx?$/.test(item.name))continue;
   const source=ts.createSourceFile(item.name,await readFile(url,'utf8'),ts.ScriptTarget.Latest,true);
   const visit=(node:ts.Node)=>{
    const access=ts.isPropertyAccessExpression(node)?{owner:node.expression,name:node.name.text}
     :ts.isElementAccessExpression(node)&&node.argumentExpression&&ts.isStringLiteral(node.argumentExpression)?{owner:node.expression,name:node.argumentExpression.text}:null;
    if(access&&['confirm','alert'].includes(access.name)&&ts.isIdentifier(access.owner)&&['window','globalThis'].includes(access.owner.text))violations.push(url.pathname);
    ts.forEachChild(node,visit);
   };visit(source);
  }
 }
 await walk(root);assert.deepEqual(violations,[],'desktop popup consent must render an explicit app dialog');
});
