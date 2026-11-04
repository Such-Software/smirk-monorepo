/** Actual transport ownership with synthetic sockets. No network or wallet keys are used. */
import test from 'node:test';
import assert from 'node:assert/strict';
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
