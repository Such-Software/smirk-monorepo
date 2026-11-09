/** Actual bounded relay transport with synthetic sockets, no network or wallet keys. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {finalizeEvent,generateSecretKey} from 'nostr-tools';
import {nativeReverseRequesterTransport,nativeReverseOwnerTransport} from '../native-reverse-transport';
import {NativeReverseMakerCoordinator} from '../native-reverse-coordinators';
const turn=()=>new Promise<void>(yes=>setImmediate(yes));
test('reverse relay adds the authenticated peer filter and drains sockets on suspension',async()=>{
 const previousSocket=Object.getOwnPropertyDescriptor(globalThis,'WebSocket'),previousDocument=Object.getOwnPropertyDescriptor(globalThis,'document'),sockets:Socket[]=[];
 class Socket extends EventTarget{static CONNECTING=0;static OPEN=1;static CLOSING=2;static CLOSED=3;readyState=0;sent:string[]=[];
  constructor(readonly url:string){super();sockets.push(this);}send(value:string){this.sent.push(value);}close(){this.readyState=2;}open(){this.readyState=1;this.dispatchEvent(new Event('open'));}finish(){this.readyState=3;this.dispatchEvent(new Event('close'));}}
 Object.defineProperty(globalThis,'WebSocket',{configurable:true,value:Socket});Object.defineProperty(globalThis,'document',{configurable:true,value:{visibilityState:'visible',hasFocus:()=>true}});
 const abort=new AbortController(),terminals:Promise<void>[]=[];let peer:string|null=null;
 const io=nativeReverseRequesterTransport({signal:abort.signal,historyStart:Math.floor(Date.now()/1000)-60,peerAuthor:()=>peer,assertCurrent(){if(abort.signal.aborted)throw Error('Wallet changed');},trackTerminal(p){terminals.push(p);}},['wss://selected.invalid/']);
 try{assert.equal(sockets.length,0);const first=io.listen(()=>{});sockets[0]!.open();assert.equal(JSON.parse(sockets[0]!.sent[0]!)[2].authors,undefined);
  let finished=false;const suspend=io.suspendForeground().then(()=>{finished=true;});await turn();assert.equal(finished,false);assert.throws(()=>io.resumeForeground());sockets[0]!.finish();await suspend;await first.close();
  peer='12'.repeat(32);io.resumeForeground();const second=io.listen(()=>{});sockets[1]!.open();assert.deepEqual(JSON.parse(sockets[1]!.sent[0]!)[2].authors,[peer]);
  const close=io.close();sockets[1]!.finish();await second.close();await close;await Promise.all(terminals);
 }finally{for(const socket of sockets)socket.finish();await io.close();if(previousSocket)Object.defineProperty(globalThis,'WebSocket',previousSocket);else Reflect.deleteProperty(globalThis,'WebSocket');if(previousDocument)Object.defineProperty(globalThis,'document',previousDocument);else Reflect.deleteProperty(globalThis,'document');}
});
test('invalid authenticated peer and unsafe relay selection refuse before opening a socket',()=>{
 const scope={signal:new AbortController().signal,historyStart:0,peerAuthor:()=>'',assertCurrent(){},trackTerminal(){}};
 assert.throws(()=>nativeReverseRequesterTransport(scope,['ws://external.invalid/']));
 const io=nativeReverseRequesterTransport(scope,['wss://selected.invalid/']);assert.throws(()=>io.listen(()=>{}));void io.close();
});
test('maker publication waits for owner authorization and refuses modified or revoked frames before dialing',async()=>{
 const previousSocket=Object.getOwnPropertyDescriptor(globalThis,'WebSocket'),previousDocument=Object.getOwnPropertyDescriptor(globalThis,'document');let sockets=0;
 class Socket{constructor(){sockets++;throw Error('Unexpected socket');}}
 Object.defineProperty(globalThis,'WebSocket',{configurable:true,value:Socket});Object.defineProperty(globalThis,'document',{configurable:true,value:{visibilityState:'visible',hasFocus:()=>true}});
 try{for(const mode of ['denied','mutated','revoked'] as const){const abort=new AbortController(),now=Math.floor(Date.now()/1000),frame={wire:new Uint8Array([1,2]),eventId:'12'.repeat(32),expires:now+60,semanticDeadline:now+60};let approvals=0,leasesClosed=0;
  const io=nativeReverseOwnerTransport({signal:abort.signal,historyStart:now-1,peerAuthor:()=>null,assertCurrent(){if(abort.signal.aborted)throw Error('Wallet changed');},trackTerminal(){}},['wss://selected.invalid/'],async frames=>{
   approvals++;if(mode==='denied')throw Error('Approval denied');if(mode==='mutated')frames[0]!.wire[0]=3;if(mode==='revoked')abort.abort();return Object.freeze({assertCurrent(){if(abort.signal.aborted)throw Error('Lease revoked');},close(){leasesClosed++;}});
  });
  await assert.rejects(io.publish([frame]));assert.equal(approvals,1);assert.equal(leasesClosed,mode==='denied'?0:1);assert.equal(sockets,0);await io.close();
 }}finally{if(previousSocket)Object.defineProperty(globalThis,'WebSocket',previousSocket);else Reflect.deleteProperty(globalThis,'WebSocket');if(previousDocument)Object.defineProperty(globalThis,'document',previousDocument);else Reflect.deleteProperty(globalThis,'document');}
});
test('publication lease is checked at socket open and retained until physical retirement',async()=>{
 const previousSocket=Object.getOwnPropertyDescriptor(globalThis,'WebSocket'),previousDocument=Object.getOwnPropertyDescriptor(globalThis,'document'),sockets:Socket[]=[];
 class Socket extends EventTarget{static CONNECTING=0;static OPEN=1;static CLOSING=2;static CLOSED=3;readyState=0;sent:string[]=[];
  constructor(readonly url:string){super();sockets.push(this);}send(value:string){this.sent.push(value);}close(){this.readyState=2;}open(){this.readyState=1;this.dispatchEvent(new Event('open'));}finish(){this.readyState=3;this.dispatchEvent(new Event('close'));}}
 Object.defineProperty(globalThis,'WebSocket',{configurable:true,value:Socket});Object.defineProperty(globalThis,'document',{configurable:true,value:{visibilityState:'visible',hasFocus:()=>true}});
 const now=Math.floor(Date.now()/1000),event=finalizeEvent({kind:4859,created_at:now,tags:[['t','bsx'],['expiration',String(now+120)]],content:'public test event'},generateSecretKey());
 let live=true,checks=0,leasesClosed=0;const abort=new AbortController(),io=nativeReverseOwnerTransport({signal:abort.signal,historyStart:now-1,peerAuthor:()=>null,assertCurrent(){},trackTerminal(){}},['wss://selected.invalid/'],async()=>Object.freeze({assertCurrent(){checks++;if(!live)throw Error('Approval expired');},close(){leasesClosed++;}}));
 try{const pending=io.publish([{wire:new TextEncoder().encode(JSON.stringify(event)),eventId:event.id,expires:now+120,semanticDeadline:now+120}]);await turn();assert.equal(sockets.length,1);assert.ok(checks>0);live=false;sockets[0]!.open();await turn();assert.deepEqual(sockets[0]!.sent,[]);assert.equal(leasesClosed,0);sockets[0]!.finish();await assert.rejects(pending);assert.equal(leasesClosed,1);await io.close();
 }finally{for(const socket of sockets)socket.finish();await io.close();if(previousSocket)Object.defineProperty(globalThis,'WebSocket',previousSocket);else Reflect.deleteProperty(globalThis,'WebSocket');if(previousDocument)Object.defineProperty(globalThis,'document',previousDocument);else Reflect.deleteProperty(globalThis,'document');}
});
test('an accessor-backed publication lease is refused without invoking its getter',async()=>{
 const previous=Object.getOwnPropertyDescriptor(globalThis,'document');Object.defineProperty(globalThis,'document',{configurable:true,value:{visibilityState:'visible',hasFocus:()=>true}});
 let called=false;const now=Math.floor(Date.now()/1000),invalid=Object.freeze(Object.defineProperty({assertCurrent(){}},'close',{get(){called=true;throw Error('Unexpected getter');}}));
 const io=nativeReverseOwnerTransport({signal:new AbortController().signal,historyStart:now-1,peerAuthor:()=>null,assertCurrent(){},trackTerminal(){}},['wss://selected.invalid/'],async()=>invalid as never);
 try{await assert.rejects(io.publish([{wire:new Uint8Array([1]),eventId:'12'.repeat(32),expires:now+60,semanticDeadline:now+60}]));assert.equal(called,false);}finally{await io.close();if(previous)Object.defineProperty(globalThis,'document',previous);else Reflect.deleteProperty(globalThis,'document');}
});
test('closing the owner while publication approval is pending retains and retires the late lease',async()=>{
 const previous=Object.getOwnPropertyDescriptor(globalThis,'document');Object.defineProperty(globalThis,'document',{configurable:true,value:{visibilityState:'visible',hasFocus:()=>true}});
 const now=Math.floor(Date.now()/1000),abort=new AbortController();let release!:(lease:any)=>void,closed=0,ownerClosed=0;
 const owner=Object.freeze({observe:()=>({schema:1,origin:'reverse-maker-follower-v1',direction:'wow-for-ltc',protocolRole:'follower',economicAmounts:{ltcAtoms:'1',wowAtoms:'2'},offerAmounts:{coinFrom:'9',coinTo:'3',amountFrom:'2',amountTo:'1'},phase:'local',validUntil:now+600}),transportBinding:()=>({offerEventId32:null,peerAuthor32:null}),
  authorizePublication:()=>new Promise<any>(yes=>{release=yes;}),async configureRecovery(){},async prepareOfferOnce(){return{schema:1,tag:'offer',wire:new Uint8Array([1]),eventId:'12'.repeat(32),transportExpiresAt:now+120,semanticDeadline:now+120,validUntil:now+120,fundingReady:false,responderRetained:false};},
  inspectConnect(){throw Error('unused');},async answerConnectOnce(){throw Error('unused');},inspectIntent(){throw Error('unused');},async acceptIntentOnce(){throw Error('unused');},async close(){ownerClosed++;}}) as any;
 const io=nativeReverseOwnerTransport({signal:abort.signal,historyStart:now-1,peerAuthor:()=>null,assertCurrent(){},trackTerminal(){}},['wss://selected.invalid/'],frames=>owner.authorizePublication(frames));
 const coordinator=new NativeReverseMakerCoordinator(owner,io);
 try{await coordinator.prepareOffer('02'+'11'.repeat(32));const pending=coordinator.publishOffer();await turn();let finished=false;const retirement=coordinator.close().then(()=>{finished=true;});await turn();assert.equal(finished,false);
  release(Object.freeze({assertCurrent(){},close(){closed++;}}));await assert.rejects(pending);await retirement;assert.equal(closed,1);assert.equal(ownerClosed,1);
 }finally{await coordinator.close();if(previous)Object.defineProperty(globalThis,'document',previous);else Reflect.deleteProperty(globalThis,'document');}
});
