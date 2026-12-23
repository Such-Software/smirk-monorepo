import assert from 'node:assert/strict';
import test from 'node:test';
import {api} from '@smirk/core';
import {actionDialogFixture} from './action-dialog-fixture';
import {click, MiniElement, miniDocument} from '../../../../ui/src/components/__tests__/mini-dom';
import {prepareSwapXmrDecoys} from '../xmr-decoy-prefetch';

function dialogFixture() {
  const ui = actionDialogFixture();
  let opens = 0;
  Object.defineProperty(miniDocument,'hasFocus',{configurable:true,value:()=>true});
  Object.defineProperty(MiniElement.prototype,'showModal',{configurable:true,value:()=>{opens++;}});
  return { ...ui, opens:()=>opens, cleanup(){
    Reflect.deleteProperty(MiniElement.prototype,'showModal');
    Reflect.deleteProperty(miniDocument,'hasFocus');
    ui.close();
  }};
}
type DecoyClient = Pick<typeof api,'getRandomOuts'>;
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(yes=>{resolve=yes;});
  return {promise,resolve};
}

test('the swap waits for exactly one public Monero bucket and its transport to finish before review',async()=>{
  const ui=dialogFixture(), terminal=deferred();
  let calls=0, approved=false;
  const client:DecoyClient={async getRandomOuts(asset,count,options){
    calls++;assert.equal(asset,'xmr');assert.equal(count,15);assert.equal(options?.timeoutMs,60_000);
    assert.equal(options.maxResponseBytes,1024*1024);assert.equal(ui.opens(),1);
    assert.deepEqual(Object.keys(options).sort(),['assertCurrent','maxResponseBytes','signal','timeoutMs','trackTerminal']);
    options.trackTerminal?.(terminal.promise);
    return {data:{outputs:[{global_index:1,public_key:'fixture',rct:'fixture'}]}};
  }};
  try{
    const pending=prepareSwapXmrDecoys(client,new AbortController().signal,()=>{}).then(()=>{approved=true;});
    await Promise.resolve();assert.equal(approved,false);
    terminal.resolve();await pending;
    assert.equal(approved,true);assert.equal(calls,1);
    assert.ok(!ui.body.childNodes.some(n=>n instanceof MiniElement&&n.localName==='dialog'));
  }finally{terminal.resolve();ui.cleanup();}
});

test('cancel, changing wallet/backend, losing focus or a cold backend cannot proceed to approval',async()=>{
 for(const cause of ['cancel','backend','wallet','blur','unavailable'] as const){
  const ui=dialogFixture(),wait=deferred(),owner=new AbortController();
  let current=true,calls=0,requestSignal:AbortSignal|undefined;
  const client:DecoyClient={async getRandomOuts(_asset,_count,options){
    calls++;requestSignal=options?.signal;await wait.promise;
    return {data:{outputs:cause==='unavailable'?[]:[{global_index:1,public_key:'fixture',rct:'fixture'}]}};
  }};
  try{
    let approvals=0;
    const pending=prepareSwapXmrDecoys(client,owner.signal,()=>{if(!current)throw Error('backend changed');}).then(()=>{approvals++;});
    const dialog=ui.body.childNodes.find(n=>n instanceof MiniElement&&n.localName==='dialog') as MiniElement;
    assert.ok(dialog);
    if(cause==='cancel')click(dialog.childNodes.find(n=>n instanceof MiniElement&&n.localName==='button') as MiniElement);
    if(cause==='wallet')owner.abort();
    if(cause==='blur')ui.windowEvents.dispatchEvent(new Event('blur'));
    if(cause==='backend')current=false;
    if(cause==='cancel'||cause==='wallet'||cause==='blur')assert.equal(requestSignal?.aborted,true);
    wait.resolve();await assert.rejects(pending);assert.equal(approvals,0);assert.equal(calls,1);
  }finally{wait.resolve();ui.cleanup();}
 }
});

test('ordinary warmup remembers only success in the same wallet and backend, never a swap', async () => {
  const {prefetchPublicXmrDecoys} = await import('../xmr-decoy-prefetch');
  const owner = new AbortController();
  let generation = 1, calls = 0;
  const client = {
    getBackendGeneration: () => generation,
    getRandomOuts: async () => ({data:{outputs:++calls > 1 ? [{}] : []}}),
  } as unknown as Parameters<typeof prefetchPublicXmrDecoys>[0];
  const attempt = () => prefetchPublicXmrDecoys(client, new AbortController().signal, ()=>{}, undefined, owner.signal);
  assert.equal(await attempt(),false);
  assert.equal(await attempt(),true);
  assert.equal(await attempt(),true);
  assert.equal(calls,2);
  await prefetchPublicXmrDecoys(client,owner.signal,()=>{});
  assert.equal(calls,3);
  generation++;
  assert.equal(await attempt(),true);
  assert.equal(calls,4);
  owner.abort();
  await assert.rejects(attempt);
});
