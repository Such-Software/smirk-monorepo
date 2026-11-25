import test from 'node:test';
import assert from 'node:assert/strict';
import { C8_READY_MANIFEST,C8_READY_PAGE,driveC8DiagnosticPage,c8OwnerMayRelease } from './native-c8-ready-diagnostic.mjs';
import { launchC8ReadyDiagnostic } from './native-p8-c8-ready-read.mjs';

test('the standalone graph authorizes no host and has an inert-page network policy',()=>{
 assert(!Object.hasOwn(C8_READY_MANIFEST,'host_permissions'));
 assert(!Object.hasOwn(C8_READY_MANIFEST,'action'));
 assert(!Object.hasOwn(C8_READY_MANIFEST,'content_scripts'));
 assert.match(C8_READY_MANIFEST.content_security_policy.extension_pages,/(?:^|;\s*)connect-src 'self';/);
 assert.equal(C8_READY_MANIFEST.background.service_worker,'background.js');
});

test('an unreviewed digest refuses before acquiring the owner or requesting a carrier',async()=>{
 const never=()=>assert.fail('closed launcher accessed runtime');
 await assert.rejects(launchC8ReadyDiagnostic(null,{acquireOwner:never,readInput:never}),/c8-diagnostic-(?:launch-closed|exact-review)/);
 await assert.rejects(launchC8ReadyDiagnostic(Object.freeze({}),{acquireOwner:never,readInput:never}),/c8-diagnostic-(?:launch-closed|exact-review)/);
});

test('the synthetic page driver denies every socket and all non-origin requests before its one carrier read',async()=>{
 const origin='chrome-extension://'+'a'.repeat(32),steps=[];
 const terminal=Object.freeze({schema:1,kind:'private-c8-native-ready-unfunded',financialAuthority:false});
 const context={
  async route(pattern,handler){
   assert.equal(pattern,'**/*');
   await handler({request:()=>({url:()=> 'https://public.invalid/recovery.html'}),continue:()=>assert.fail('remote route continued'),
    abort:()=>steps.push('blocked-remote')});
   await handler({request:()=>({url:()=> origin+'/recovery.html'}),continue:()=>steps.push('allowed-self'),abort:()=>assert.fail('self blocked')});
  },
  async routeWebSocket(_,handler){await handler({close:()=>steps.push('closed-socket'),connectToServer:()=>assert.fail('socket was connected')});},
  async newPage(){return {
   async goto(url){assert.equal(url,origin+'/'+C8_READY_PAGE);steps.push('ready-page');},
   async bringToFront(){steps.push('foreground');},
   url:()=>origin+'/'+C8_READY_PAGE,
   async evaluateHandle(_,href){
    assert.equal(href,origin+'/'+C8_READY_PAGE);
    return {
     evaluate(run,input){
      return run((deliver,value)=>{
       if(!deliver){assert.equal(value,undefined);steps.push('verified-page');return true;}
       assert.deepEqual(value,{fixture:true});steps.push('result');return terminal;
      },input);
     },
     async dispose(){steps.push('released-handle');},
    };
   },
   async close(){steps.push('page-retired');},
  };},
 };
 const assertCurrent=()=>{};
 assert.equal(await driveC8DiagnosticPage({context,origin,assertCurrent,readInput:async()=>{steps.push('carrier');return {fixture:true};}}),terminal);
 assert.deepEqual(steps,['blocked-remote','allowed-self','closed-socket','ready-page','foreground','verified-page','carrier','verified-page','result','released-handle','page-retired']);
 await assert.rejects(driveC8DiagnosticPage({context,origin:'https://public.invalid',assertCurrent,
  readInput:()=>assert.fail('wrong origin accessed carrier')}));
});


test('wrong page before or after the read never receives the private arguments',async()=>{
 const origin='chrome-extension://'+'a'.repeat(32),href=origin+'/'+C8_READY_PAGE;
 for(const fault of ['before-read','after-read','destroyed-context']){
  let url=href,reads=0,releases=0,retirements=0,probes=0;
  const context={route:async()=>{}, routeWebSocket:async()=>{},newPage:async()=>({
   url:()=>url,goto:async()=>{},bringToFront:async()=>{if(fault==='before-read')url=href+'#foreign';},
   evaluateHandle:async()=>({
    evaluate:async(run,data)=>run((deliver,value)=>{
     if(!deliver){assert.equal(value,undefined);probes++;return true;}
     assert.equal(fault,'destroyed-context');throw Error('execution context destroyed');
    },data),
    dispose:async()=>{releases++;},
   }),
   close:async()=>{retirements++;},
  })};
  await assert.rejects(driveC8DiagnosticPage({context,origin,assertCurrent:()=>{},readInput:async()=>{
   reads++;if(fault==='after-read')url=href+'#foreign';return {synthetic:'fixture'};
  }}));
  assert.equal(reads,Number(fault!=='before-read'));
  assert.equal(releases,Number(fault!=='before-read'));
  assert.equal(probes,fault==='before-read'?0:fault==='after-read'?1:2);
  assert.equal(retirements,1);
 }
});

test('unknown post-input completion keeps the owner even after clean browser retirement',()=>{
 const retired={browserStarted:true,browserRetired:true,inputRequested:true,pageVerified:false};
 assert.equal(c8OwnerMayRelease(retired),false);
 assert.equal(c8OwnerMayRelease({...retired,browserRetired:false,pageVerified:true}),false);
 assert.equal(c8OwnerMayRelease({...retired,pageVerified:true}),true);
 assert.equal(c8OwnerMayRelease({...retired,inputRequested:false}),true);
});
