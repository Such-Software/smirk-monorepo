import test from 'node:test';
import assert from 'node:assert/strict';
import { C8_READY_MANIFEST,C8_READY_PAGE,driveC8DiagnosticPage,launchC8ReadyDiagnostic } from './native-c8-ready-diagnostic.mjs';

test('the standalone graph authorizes no host and has an inert-page network policy',()=>{
 assert(!Object.hasOwn(C8_READY_MANIFEST,'host_permissions'));
 assert(!Object.hasOwn(C8_READY_MANIFEST,'action'));
 assert(!Object.hasOwn(C8_READY_MANIFEST,'content_scripts'));
 assert.match(C8_READY_MANIFEST.content_security_policy.extension_pages,/(?:^|;\s*)connect-src 'self';/);
 assert.equal(C8_READY_MANIFEST.background.service_worker,'background.js');
});

test('the checked-in launcher refuses before acquiring owner or requesting any carrier',async()=>{
 const never=()=>assert.fail('closed launcher accessed runtime');
 await assert.rejects(launchC8ReadyDiagnostic(null,{acquireOwner:never,readInput:never}),/closed/);
 await assert.rejects(launchC8ReadyDiagnostic(Object.freeze({}),{acquireOwner:never,readInput:never}),/closed/);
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
   async evaluate(_,input){assert.deepEqual(input,{fixture:true});steps.push('result');return terminal;},
   async close(){steps.push('page-retired');},
  };},
 };
 const assertCurrent=()=>{};
 assert.equal(await driveC8DiagnosticPage({context,origin,assertCurrent,readInput:async()=>{steps.push('carrier');return {fixture:true};}}),terminal);
 assert.deepEqual(steps,['blocked-remote','allowed-self','closed-socket','ready-page','foreground','carrier','result','page-retired']);
 await assert.rejects(driveC8DiagnosticPage({context,origin:'https://public.invalid',assertCurrent,
  readInput:()=>assert.fail('wrong origin accessed carrier')}));
});
