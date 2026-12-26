import { test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import ts from 'typescript';
import assert from 'node:assert/strict';
import { confirmAction, confirmPaymentFee, confirmUnsignedRelease, showMessage, useActionDialogScope } from '../action-dialog';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { miniDocument, buttonsByText, byTestId, click } from '../../../../ui/src/components/__tests__/mini-dom';

import {actionDialogFixture as fixture} from './action-dialog-fixture';

test('payment consent preserves every character and keeps Cancel focused by default', async () => {
 const f = fixture();
 try {
  const message = 'Send 0.00007 BTC to syntheticRecipient\nMaximum network fee: 0.00000282 BTC\nTotal debit: 0.00007282 BTC';
  const pending = confirmPaymentFee(message);
  const cancel = byTestId(f.body, 'action-dialog-cancel')!;
  const send = byTestId(f.body, 'action-dialog-continue')!;
  assert.equal(document.activeElement, cancel);
  assert.equal(send.textContent, 'Send payment');
  assert.ok(f.body.textContent.includes(message));
  for (const button of [cancel, send]) assert.ok(parseFloat(button.style.minHeight) >= 44);
  click(cancel);
  assert.equal(await pending, false);
  assert.equal(document.activeElement, f.prior);
 } finally { f.close(); }
});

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
  const hidden=confirmAction('hidden');Object.defineProperty(document,'visibilityState',{configurable:true,writable:true,value:'hidden'});f.emit('visibilitychange');
  assert.ok(buttonsByText(f.body,/^Continue$/).length===1,'a hidden document must not cancel the dialog');
  Object.defineProperty(document,'visibilityState',{configurable:true,writable:true,value:'visible'});f.emit('visibilitychange');click(buttonsByText(f.body,/^Continue$/)[0]!);assert.equal(await hidden,true);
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

test('unsigned release names the hold and explains when to close the window', async () => {
  const f = fixture();
  try {
    const details = '1 XMR to syntheticRecipient\nMaximum fee: 0.00007 XMR';
    const controller = new AbortController();
    const pending = confirmUnsignedRelease(details, controller.signal);
    const button = byTestId(f.body, 'action-dialog-continue')!;
    assert.equal(button.textContent, 'Release hold');
    assert.equal(document.activeElement, byTestId(f.body, 'action-dialog-cancel'));
    assert.ok(f.body.textContent.includes(details));
    assert.match(f.body.textContent, /Nothing will be sent. Keep this window open/);
    controller.abort();
    assert.equal(await pending, false);
  } finally { f.close(); }
});
