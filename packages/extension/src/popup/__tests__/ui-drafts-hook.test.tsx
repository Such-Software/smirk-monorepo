import './_chrome-stub';
import test from 'node:test';
import assert from 'node:assert/strict';
import {h,render} from 'preact';
import {act} from 'preact/test-utils';
import {useDraft} from '../ui-drafts-hook';
import type {UiDraftStore} from '../ui-drafts';
import {installMiniDom,miniDocument} from '../../../../ui/src/components/__tests__/mini-dom';

// The hook flushes on blur and pagehide; the mini DOM needs only inert listeners for those.
const g=globalThis as unknown as {window?:unknown};if(!g.window)g.window={addEventListener(){},removeEventListener(){}};
const withDocumentEvents=()=>{const d=(globalThis as unknown as {document:Record<string,unknown>}).document;if(d&&typeof d.addEventListener!=='function'){d.addEventListener=()=>{};d.removeEventListener=()=>{};}if(d&&!('visibilityState' in d))d.visibilityState='visible';};
const flush=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
type Draft={recipient:string;text:string};
const EMPTY:Draft={recipient:'',text:''};
function fakeStore(){
 const pending=new Map<string,(value:unknown)=>void>(),saves:Array<{scope:string;value:unknown}>=[];
 const store={load:(_name:string,scope:string)=>new Promise(resolve=>{pending.set(scope,resolve);}),save:async(_name:string,scope:string,value:unknown)=>{saves.push({scope,value});return true;},remove:async()=>{}}as unknown as UiDraftStore;
 return{store,pending,saves};
}
let api:ReturnType<typeof useDraft<Draft>>|undefined;
function Harness({store,scope}:{store:UiDraftStore;scope:string}){api=useDraft<Draft>(store,'dm-compose',scope,EMPTY);return h('p',null,`${api.value.recipient}|${api.value.text}`);}

test('a late restore never overwrites text the user already typed',async()=>{
 const restore=installMiniDom(),root=miniDocument.createElement('div'),{store,pending}=fakeStore();withDocumentEvents();
 try{
  render(h(Harness,{store,scope:'wallet-a'}),root as never);await flush();
  await act(()=>{api!.set(prev=>({...prev,text:'hello'}));});
  await act(async()=>{pending.get('wallet-a')!({recipient:'npub1old',text:'saved text'});});await flush();
  assert.equal(root.textContent,'|hello');assert.equal(api!.restored,false);
 }finally{render(null,root as never);restore();}
});

test('switching wallets during a pending load cannot restore the previous recipient',async()=>{
 const restore=installMiniDom(),root=miniDocument.createElement('div'),{store,pending,saves}=fakeStore();withDocumentEvents();
 try{
  render(h(Harness,{store,scope:'wallet-a'}),root as never);await flush();
  await act(()=>{api!.set({recipient:'npub1alice',text:'draft for a'});});
  await act(()=>{render(h(Harness,{store,scope:'wallet-b'}),root as never);});await flush();
  assert.equal(root.textContent,'|','the new wallet starts empty');
  assert.ok(saves.every(row=>row.scope==='wallet-a'),'the previous draft is saved only under its own wallet');
  await act(async()=>{pending.get('wallet-a')!({recipient:'npub1alice',text:'draft for a'});});await flush();
  assert.equal(root.textContent,'|');
  await act(async()=>{pending.get('wallet-b')!({recipient:'npub1bob',text:'draft for b'});});await flush();
  assert.equal(root.textContent,'npub1bob|draft for b');
 }finally{render(null,root as never);restore();}
});
