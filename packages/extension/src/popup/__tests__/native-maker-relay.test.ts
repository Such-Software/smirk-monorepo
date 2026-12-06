import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { BASICSWAP_DEFAULT_RELAYS } from '@smirk/core';
import { finalizeEvent, generateSecretKey } from 'nostr-tools';
import { NativeMakerRelay, NativeMakerRelayRefusal, nativeMakerRelaySelection } from '../native-maker-relay';
const encoder = new TextEncoder();
const event = (expiration = Math.floor(Date.now() / 1000) + 120, created = Math.floor(Date.now()/1000)) => finalizeEvent({ kind:4859, created_at:created, tags:[['t','bsx'],['expiration',String(expiration)]], content:'disposable relay framing fixture' },generateSecretKey());
const wire = (value:ReturnType<typeof event>) => encoder.encode(JSON.stringify(value));
function scope() {
  const controller=new AbortController(),terminals:Promise<void>[]=[];let checks=0;
  return {controller,terminals,get checks(){return checks;},value:{signal:controller.signal,historyStart:Math.floor(Date.now()/1000)-300,assertCurrent(){checks++;if(controller.signal.aborted)throw new Error('fixture owner canceled');},trackTerminal(terminal:Promise<void>){terminals.push(terminal);}}};
}
class Socket extends EventTarget {
  static CONNECTING=0;static OPEN=1;static CLOSING=2;static CLOSED=3;
  static all:Socket[]=[];static automaticOpen=true;static automaticClose=true;static acknowledge=true;static drop=false;
  readyState=0;sent:string[]=[];
  constructor(readonly url:string){super();Socket.all.push(this);if(Socket.automaticOpen)queueMicrotask(()=>this.open());}
  open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
  send(text:string){assert.equal(this.readyState,Socket.OPEN);this.sent.push(text);const frame=JSON.parse(text);if(frame[0]==='EVENT'){if(Socket.drop)queueMicrotask(()=>this.finishClose());else if(Socket.acknowledge)queueMicrotask(()=>this.message(['OK',frame[1].id,true,'']));}}
  message(value:unknown){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(value)}));}
  close(){this.readyState=2;if(Socket.automaticClose)queueMicrotask(()=>this.finishClose());}
  finishClose(){this.readyState=3;this.dispatchEvent(new Event('close'));}
}
function fake(t:{after(fn:()=>void):void}){const saved=globalThis.WebSocket;Socket.all=[];Socket.automaticOpen=true;Socket.automaticClose=true;Socket.acknowledge=true;Socket.drop=false;globalThis.WebSocket=Socket as unknown as typeof WebSocket;t.after(()=>{globalThis.WebSocket=saved;});}
const tick=()=>delay(0);

test('construction is inert; endpoint admission rejects credentials, aliases and public plaintext',async t=>{
  fake(t);const s=scope(),relay=new NativeMakerRelay(s.value,['wss://relay.example/']);assert.equal(Socket.all.length,0);assert.equal(s.checks,0);
  for(const urls of [['ws://relay.example'],['wss://user:pass@relay.example'],['wss://relay.example?x=1'],['wss://relay.example?'],['wss://relay.example#'],Array(1),['wss://relay.example','wss://relay.example/'],['ws://localhost:1234']])assert.throws(()=>nativeMakerRelaySelection(urls),NativeMakerRelayRefusal);
  assert.deepEqual(nativeMakerRelaySelection(['ws://127.0.0.1:1234']),['ws://127.0.0.1:1234/']);await relay.close();
});
test('an explicit offer publication reaches all five stock relay endpoints', async t => {
  fake(t);
  const owner = scope();
  const relay = new NativeMakerRelay(owner.value, BASICSWAP_DEFAULT_RELAYS);
  assert.equal(Socket.all.length, 0);
  const result = await relay.publish(wire(event()));
  assert.equal(result.relayAcknowledgements, 5);
  assert.deepEqual(Socket.all.map(socket => socket.url), BASICSWAP_DEFAULT_RELAYS);
  assert.throws(() => nativeMakerRelaySelection([...BASICSWAP_DEFAULT_RELAYS, 'wss://overflow.example/']), NativeMakerRelayRefusal);
  await relay.close();
  await Promise.all(owner.terminals);
});

test('lost relay ACK requires explicit retry of the exact signed bytes',async t=>{
  fake(t);const s=scope(),relay=new NativeMakerRelay(s.value,['wss://relay.example']),input=wire(event());Socket.drop=true;
  assert.equal((await relay.publish(input)).outcome,'unknown');assert.equal(Socket.all.length,1);await tick();Socket.drop=false;
  const result=await relay.publish(input);assert.equal(result.outcome,'submitted');assert.equal(result.relayAcknowledgements,1);assert.equal(Socket.all.length,2);
  assert.equal(Socket.all[0]!.sent[0],'["EVENT",'+new TextDecoder().decode(input)+']');assert.equal(Socket.all[0]!.sent[0],Socket.all[1]!.sent[0]);await relay.close();await Promise.all(s.terminals);
});
test('bad signature or oversized input refuses before allocation',async t=>{
  fake(t);const s=scope(),relay=new NativeMakerRelay(s.value,['wss://relay.example']),broken=event();broken.content+='changed';
  await assert.rejects(relay.publish(wire(broken)),NativeMakerRelayRefusal);await assert.rejects(relay.publish(new Uint8Array(72*1024+1)),NativeMakerRelayRefusal);await assert.rejects(relay.publish(1_000_000_000 as unknown as Uint8Array),NativeMakerRelayRefusal);assert.equal(Socket.all.length,0);await relay.close();
});
test('delivery retains terminal ownership and excludes overlapping retry',async t=>{
  fake(t);Socket.automaticClose=false;const s=scope(),relay=new NativeMakerRelay(s.value,['wss://relay.example']),input=wire(event());assert.equal((await relay.publish(input)).outcome,'submitted');
  await assert.rejects(relay.publish(input),e=>e instanceof NativeMakerRelayRefusal&&e.cause==='busy');let retired=false;const closing=relay.close().then(()=>{retired=true;});await tick();assert.equal(retired,false);Socket.all[0]!.finishClose();await closing;assert.equal(retired,true);await Promise.all(s.terminals);await assert.rejects(relay.publish(input),NativeMakerRelayRefusal);
});
test('canceled connection never sends and cleanup waits for actual late close',async t=>{
  fake(t);Socket.automaticOpen=false;Socket.automaticClose=false;const s=scope(),relay=new NativeMakerRelay(s.value,['wss://relay.example']);const publishing=relay.publish(wire(event()));await tick();
  let retired=false;const closing=relay.close().then(()=>{retired=true;});assert.equal((await publishing).outcome,'unknown');await tick();assert.equal(retired,false);Socket.all[0]!.open();assert.equal(Socket.all[0]!.sent.length,0);Socket.all[0]!.finishClose();await closing;assert.equal(retired,true);
});
test('physical open after actual signed expiry refuses broadcast',async t=>{
  fake(t);let now=Date.now();t.mock.method(Date,'now',()=>now);
  const {register}=await import('tsx/esm/api'),loader=register({namespace:'native-relay-expiry-clock'});t.after(async()=>{await loader.unregister();});
  const {NativeMakerRelay:ClockRelay}=await loader.import(new URL('../native-maker-relay.ts',import.meta.url).href,import.meta.url);
  Socket.automaticOpen=false;const s=scope(),relay=new ClockRelay(s.value,['wss://relay.example']),expiration=Math.floor(now/1000)+1;
  try{
    const publishing=relay.publish(wire(event(expiration)));await tick();assert.equal(Socket.all.length,1);
    now=expiration*1000;Socket.all[0]!.open();assert.equal((await publishing).outcome,'unknown');assert.equal(Socket.all[0]!.sent.length,0);
  }finally{await relay.close();await Promise.all(s.terminals);}
});
test('listener verifies event scope but leaves payload deduplication to native authentication',async t=>{
  fake(t);const s=scope(),relay=new NativeMakerRelay(s.value,['wss://relay.example']),original=event(),received:Uint8Array[]=[];const listener=relay.listen(message=>received.push(message.wire),30,original.pubkey);await tick();const socket=Socket.all[0]!,request=JSON.parse(socket.sent[0]!);assert.equal(request[0],'REQ');assert.deepEqual(request[2].authors,[original.pubkey]);assert(!Object.hasOwn(request[2],'#p'));
  socket.message(['EVENT',request[1],event()]);socket.message(['EVENT',request[1],{...original,content:'tampered'}]);socket.message(['EVENT',request[1],original]);socket.message(['EVENT',request[1],original]);assert.equal(received.length,2);assert.deepEqual(received[0],received[1]);s.controller.abort();assert.equal(await listener.done,'closed');await listener.close();await relay.close();socket.message(['EVENT',request[1],original]);assert.equal(received.length,2);
});
test('bounded ingress remains busy until actual listener retirement',async t=>{
  fake(t);Socket.automaticClose=false;const s=scope(),relay=new NativeMakerRelay(s.value,['wss://relay.example']);let received=0;const listener=relay.listen(()=>{received++;});await tick();const socket=Socket.all[0]!,request=JSON.parse(socket.sent[0]!);for(let i=0;i<129;i++)socket.message(['EOSE',request[1]]);assert.equal(await listener.done,'limit');assert.equal(received,0);assert.throws(()=>relay.listen(()=>{}),e=>e instanceof NativeMakerRelayRefusal&&e.cause==='busy');socket.finishClose();await listener.close();await relay.close();
});
test('terminal registration can synchronously revoke the owner without an unowned socket or send',async t=>{
  fake(t);let relay!:NativeMakerRelay;const controller=new AbortController(),terminals:Promise<void>[]=[];
  relay=new NativeMakerRelay({signal:controller.signal,historyStart:Math.floor(Date.now()/1000)-300,assertCurrent(){},trackTerminal(terminal){terminals.push(terminal);void relay.close();}},['wss://relay.example']);
  assert.equal((await relay.publish(wire(event()))).outcome,'unknown');await relay.close();await Promise.all(terminals);assert.equal(Socket.all.length,1);assert.equal(Socket.all[0]!.sent.length,0);
});
test('real loopback exchanges signed events and retires sockets without wallet custody',{timeout:10000},async t=>{
  const {WebSocketServer}=createRequire(import.meta.url)('ws');const server=new WebSocketServer({host:'127.0.0.1',port:0});await new Promise<void>(resolve=>server.once('listening',resolve));const port=(server.address() as {port:number}).port,input=event(),received:string[]=[];
  t.after(async()=>{for(const client of server.clients)client.terminate();await new Promise<void>(resolve=>server.close(()=>resolve()));});
  server.on('connection',(socket:{on(name:string,handler:(bytes:Uint8Array)=>void):void;send(text:string):void})=>{socket.on('message',bytes=>{const frame=JSON.parse(bytes.toString());if(frame[0]==='REQ')socket.send(JSON.stringify(['EVENT',frame[1],input]));if(frame[0]==='EVENT'){received.push(frame[1].id);socket.send(JSON.stringify(['OK',frame[1].id,true,'']));}});});
  const s=scope(),relay=new NativeMakerRelay(s.value,[`ws://127.0.0.1:${port}`]);let delivered!:()=>void;const incoming=new Promise<void>(resolve=>{delivered=resolve;}),listener=relay.listen(message=>{assert.equal(message.eventId,input.id);delivered();});
  try{assert.equal((await relay.publish(wire(input))).outcome,'submitted');await incoming;assert.deepEqual(received,[input.id]);}finally{await listener.close();await relay.close();await Promise.all(s.terminals);await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('explicit later listens retain the phase history floor and collect a still-live older relay event',{timeout:10000},async t=>{
  const {WebSocketServer}=createRequire(import.meta.url)('ws');const server=new WebSocketServer({host:'127.0.0.1',port:0});await new Promise<void>(resolve=>server.once('listening',resolve));
  const now=Math.floor(Date.now()/1000),old=event(now+120,now-120),requests:number[]=[];
  t.after(async()=>{for(const client of server.clients)client.terminate();await new Promise<void>(resolve=>server.close(()=>resolve()));});
  server.on('connection',(socket:{on(name:string,handler:(bytes:Uint8Array)=>void):void;send(text:string):void})=>{socket.on('message',bytes=>{const frame=JSON.parse(bytes.toString());if(frame[0]==='REQ'){requests.push(frame[2].since);if(old.created_at>=frame[2].since)socket.send(JSON.stringify(['EVENT',frame[1],old]));}});});
  const s=scope(),relay=new NativeMakerRelay(s.value,[`ws://127.0.0.1:${(server.address() as {port:number}).port}`]);
  try{for(let index=0;index<2;index++){let deliver!:()=>void;const incoming=new Promise<void>(resolve=>{deliver=resolve;}),listener=relay.listen(message=>{assert.equal(message.eventId,old.id);deliver();});await incoming;await listener.close();}assert.deepEqual(requests,[s.value.historyStart,s.value.historyStart]);assert(requests.every(since=>since<now-60));}finally{await relay.close();}
});

test('only the current relay subscription confirms listening and CLOSED removes it',async t=>{
  fake(t); const s=scope(),relay=new NativeMakerRelay(s.value,['wss://relay.example']);
  const counts:number[]=[];const listener=relay.listen(()=>{},30,undefined,count=>counts.push(count));
  await tick(); const socket=Socket.all[0]!,id=JSON.parse(socket.sent[0]!)[1];
  assert.deepEqual(counts,[]);socket.message(['EOSE','another']);assert.deepEqual(counts,[]);
  socket.message(['EOSE',id]);socket.message(['EOSE',id]);assert.deepEqual(counts,[1]);
  socket.message(['CLOSED',id,'restricted']);assert.equal(await listener.done,'unknown');assert.deepEqual(counts,[1,0]);
  await listener.close();await relay.close();
});

test('the signed deadline clips the relay timer and an expired offer opens no sockets', async t => {
  fake(t);const s=scope(),relay=new NativeMakerRelay(s.value,['wss://relay.example']);
  const until=Math.floor(Date.now()/1000)+1;
  const listener=relay.listen(()=>{},900,undefined,undefined,until);
  assert.equal(await listener.done,'elapsed');await listener.close();
  assert.throws(()=>relay.listen(()=>{},900,undefined,undefined,until),NativeMakerRelayRefusal);
  assert.equal(Socket.all.length,1);await relay.close();
});

test('an offer at the end of five full history pages reaches discovery', async t => {
  fake(t);
  const relay = new NativeMakerRelay(scope().value, BASICSWAP_DEFAULT_RELAYS);
  const received: string[] = [];
  const listener = relay.listen(message => received.push(message.eventId));
  const unrelated = event(), target = event();
  await tick();
  for (const [index, socket] of Socket.all.entries()) {
    const [, subscription, filter] = JSON.parse(socket.sent[0]!);
    assert.equal(filter.limit, 32);
    for (let i = 0; i < 32; i++) {
      socket.message(['EVENT', subscription, index === 4 && i === 31 ? target : unrelated]);
    }
    socket.message(['EOSE', subscription]);
  }
  assert.equal(received.length, 160);
  assert.equal(received.at(-1), target.id);
  await listener.close();
  await relay.close();
});

test('a busy relay cannot stop a healthy peer and partial history has an explicit outcome', async t => {
  fake(t);
  const relay = new NativeMakerRelay(scope().value, BASICSWAP_DEFAULT_RELAYS.slice(0, 2));
  const received: string[] = [];
  const listener = relay.listen(message => received.push(message.eventId), 1);
  await tick();
  const [busy, healthy] = Socket.all;
  const subscription = JSON.parse(busy!.sent[0]!)[1];
  for (let i = 0; i < 129; i++) busy!.message(['EOSE', subscription]);
  const target = event();
  healthy!.message(['EVENT', subscription, target]);
  healthy!.message(['EOSE', subscription]);
  assert.deepEqual(received, [target.id]);
  assert.equal(await listener.done, 'limit');
  await relay.close();
});

test('busy offer inspection drains distinct history before reporting the search outcome', async t => {
  fake(t);
  const relay = new NativeMakerRelay(scope().value, BASICSWAP_DEFAULT_RELAYS);
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const received: string[] = [];
  const listener = relay.listenForOffers(async message => {
    await ready;
    received.push(message.eventId);
  }, 1);
  await tick();
  const history = Array.from({length: 32}, () => event()), target = event();
  for (const [index, socket] of Socket.all.entries()) {
    const subscription = JSON.parse(socket.sent[0]!)[1];
    for (const [i, item] of history.entries()) {
      socket.message(['EVENT', subscription, index === 4 && i === 31 ? target : item]);
    }
    socket.message(['EOSE', subscription]);
  }
  assert.equal(received.length, 0);
  release();
  assert.equal(await listener.done, 'elapsed');
  assert.deepEqual(received, [...history, target].map(item => item.id));
  await relay.close();
});
