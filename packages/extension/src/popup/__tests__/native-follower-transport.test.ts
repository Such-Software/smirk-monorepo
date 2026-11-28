/** Actual transport ownership with synthetic sockets. No network or wallet keys are used. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {finalizeEvent,generateSecretKey} from 'nostr-tools';
import {api,nativePairFromAssets} from '@smirk/core';
import {nativeFollowerTransport} from '../native-follower-transport';
const turn=()=>new Promise<void>(yes=>setImmediate(yes));
test('construction is local and suspension waits for actual socket close before explicit resume',async()=>{
 const oldSocket=Object.getOwnPropertyDescriptor(globalThis,'WebSocket'),oldDocument=Object.getOwnPropertyDescriptor(globalThis,'document');
 const sockets:Socket[]=[];
 class Socket extends EventTarget {static CONNECTING=0;static OPEN=1;static CLOSING=2;static CLOSED=3;readyState=0;
  constructor(readonly url:string){super();sockets.push(this);}send(){throw Error('No fixture message should be sent.');}close(){this.readyState=2;}finish(){this.readyState=3;this.dispatchEvent(new Event('close'));}}
 Object.defineProperty(globalThis,'WebSocket',{configurable:true,value:Socket});Object.defineProperty(globalThis,'document',{configurable:true,value:{visibilityState:'visible',hasFocus:()=>true}});
 const abort=new AbortController(),terminals:Promise<void>[]=[];
 const scope={signal:abort.signal,historyStart:Math.floor(Date.now()/1000)-60,author32:'11'.repeat(32),offerEventId:'22'.repeat(32),assertCurrent(){if(abort.signal.aborted)throw Error('Wallet changed');},trackTerminal(p:Promise<void>){terminals.push(p);}};
 const io=nativeFollowerTransport(scope,['wss://selected.invalid/']);
 try{assert.equal(sockets.length,0);const listener=io.listen(()=>{});assert.equal(sockets.length,1);
  let ended=false;const pending=io.suspendForeground().then(()=>{ended=true;});await turn();assert.equal(ended,false);assert.throws(()=>io.resumeForeground());
  sockets[0]!.finish();await pending;await listener.close();assert.equal(ended,true);await Promise.all(terminals);
  io.resumeForeground();assert.equal(sockets.length,1);const next=io.listen(()=>{});assert.equal(sockets.length,2);const closing=io.close();sockets[1]!.finish();await next.close();await closing;
 }finally{for(const socket of sockets)socket.finish();await io.close();if(oldSocket)Object.defineProperty(globalThis,'WebSocket',oldSocket);else Reflect.deleteProperty(globalThis,'WebSocket');if(oldDocument)Object.defineProperty(globalThis,'document',oldDocument);else Reflect.deleteProperty(globalThis,'document');}
});
test('foreign or credential-bearing relay selections refuse before any socket construction',()=>{
 const scope={signal:new AbortController().signal,historyStart:0,author32:'11'.repeat(32),offerEventId:'22'.repeat(32),assertCurrent(){},trackTerminal(){}};
 for(const relays of [['ws://external.invalid/'],['wss://user:password@selected.invalid/'],[],['wss://selected.invalid/?selection=1']])assert.throws(()=>nativeFollowerTransport(scope,relays));
});

test('pre-ACK relay accepts signed candidates and the same live listener enforces the one-time pinned route',async()=>{
 const oldSocket=Object.getOwnPropertyDescriptor(globalThis,'WebSocket'),oldDocument=Object.getOwnPropertyDescriptor(globalThis,'document'),sockets:Socket[]=[];
 class Socket extends EventTarget{static CONNECTING=0;static OPEN=1;static CLOSING=2;static CLOSED=3;readyState=0;sent:string[]=[];
  constructor(readonly url:string){super();sockets.push(this);}send(value:string){this.sent.push(value);}open(){this.readyState=1;this.dispatchEvent(new Event('open'));}close(){this.readyState=2;}finish(){this.readyState=3;this.dispatchEvent(new Event('close'));}
  receive(value:unknown){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(value)}));}}
 Object.defineProperty(globalThis,'WebSocket',{configurable:true,value:Socket});Object.defineProperty(globalThis,'document',{configurable:true,value:{visibilityState:'visible',hasFocus:()=>true}});
 const now=Math.floor(Date.now()/1000),abort=new AbortController(),terminals:Promise<void>[]=[],seen:string[]=[];
 const io=nativeFollowerTransport({signal:abort.signal,historyStart:now-1,author32:null,offerEventId:'22'.repeat(32),assertCurrent(){},trackTerminal(p){terminals.push(p);}},['wss://selected.invalid/']);
 const event=(content:string)=>finalizeEvent({kind:4859,created_at:now,tags:[['t','bsx'],['expiration',String(now+120)]],content},generateSecretKey());
 const accepted=event('accepted public candidate'),foreign=event('foreign public candidate');
 try{const first=io.listen(wire=>seen.push(JSON.parse(new TextDecoder().decode(wire)).pubkey));sockets[0]!.open();
  const request=JSON.parse(sockets[0]!.sent[0]!);assert.equal(request[2].authors,undefined);const subscription=request[1];
  sockets[0]!.receive(['EVENT',subscription,accepted]);assert.deepEqual(seen,[accepted.pubkey]);
  io.pinPeer(accepted.pubkey);assert.equal(io.peerAuthor(),accepted.pubkey);assert.throws(()=>io.pinPeer(foreign.pubkey));
  sockets[0]!.receive(['EVENT',subscription,foreign]);sockets[0]!.receive(['EVENT',subscription,accepted]);assert.deepEqual(seen,[accepted.pubkey,accepted.pubkey]);
  const firstClose=first.close();sockets[0]!.finish();await firstClose;
  const second=io.listen(()=>{});sockets[1]!.open();assert.deepEqual(JSON.parse(sockets[1]!.sent[0]!)[2].authors,[accepted.pubkey]);
  const closing=io.close();sockets[1]!.finish();await second.close();await closing;await Promise.all(terminals);
 }finally{for(const socket of sockets)socket.finish();await io.close();if(oldSocket)Object.defineProperty(globalThis,'WebSocket',oldSocket);else Reflect.deleteProperty(globalThis,'WebSocket');if(oldDocument)Object.defineProperty(globalThis,'document',oldDocument);else Reflect.deleteProperty(globalThis,'document');}
});

test('peer lock evidence is read from the selected pair\'s UTXO chain, not the legacy LTC route',async()=>{
 const oldDocument=Object.getOwnPropertyDescriptor(globalThis,'document'),oldRequest=Object.getOwnPropertyDescriptor(api,'request'),oldStyle=api.getWalletApiStyle(),paths:string[]=[];
 Object.defineProperty(globalThis,'document',{configurable:true,value:{visibilityState:'visible',hasFocus:()=>true}});
 Object.defineProperty(api,'request',{configurable:true,writable:true,value:async(path:string,options:{boundedRead:{trackTerminal(terminal:Promise<void>):void}})=>{paths.push(path);options.boundedRead.trackTerminal(Promise.resolve());return {error:'synthetic unavailable'};}});
 api.setWalletApiStyle('namespaced');
 const hex=(c:string)=>c.repeat(64),request={lock_txid:hex('1'),refund_txid:hex('2'),claim_txid:hex('3'),lock_script_pubkey:'0020'+hex('4'),refund_script_pubkey:'0020'+hex('5')};
 try{
  for(const [pair,path] of [[nativePairFromAssets('btc','xmr'),'/wallet/utxo/btc_evidence'],[nativePairFromAssets('ltc','wow'),'/wallet/utxo/ltc_evidence'],[undefined,'/wallet/utxo/ltc_evidence']] as const){
   const abort=new AbortController(),terminals:Promise<void>[]=[];
   const io=nativeFollowerTransport({...(pair?{pair}:{}),signal:abort.signal,historyStart:0,author32:'11'.repeat(32),offerEventId:'22'.repeat(32),assertCurrent(){},trackTerminal(p:Promise<void>){terminals.push(p);}},['wss://selected.invalid/']);
   await assert.rejects(io.readLtc(request),/Native taker evidence is unavailable\./);
   assert.equal(paths.at(-1),path);await io.close();await Promise.all(terminals);
  }
 }finally{
  if(oldRequest)Object.defineProperty(api,'request',oldRequest);else Reflect.deleteProperty(api,'request');api.setWalletApiStyle(oldStyle);
  if(oldDocument)Object.defineProperty(globalThis,'document',oldDocument);else Reflect.deleteProperty(globalThis,'document');
 }
});
