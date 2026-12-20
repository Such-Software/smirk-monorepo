/** Modeled relay and owners exercise coordination, not native or financial authority. */
import {test} from 'node:test';
import {reversePreentryCanceled} from '../native-reverse-preentry-cancel';
import assert from 'node:assert/strict';
import {bytesToHex} from '@noble/hashes/utils';
import {sha256} from '@noble/hashes/sha256';
import {NativeReverseMakerCoordinator,NativeReverseRequesterCoordinator} from '../native-reverse-coordinators';
import type {ReverseRelayIo} from '../native-reverse-coordinator-base';
const hash=(wire:Uint8Array)=>bytesToHex(sha256(wire)),wire=(value:string)=>new TextEncoder().encode(value);
const deferred=<T>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(yes=>{resolve=yes;});return {promise,resolve};};
const view=(maker:boolean)=>({schema:1 as const,origin:maker?'reverse-maker-follower-v1' as const:'reverse-requester-leader-v1' as const,direction:'wow-for-ltc' as const,protocolRole:maker?'follower' as const:'leader' as const,economicAmounts:{ltcAtoms:'200000000',wowAtoms:'300000000000'},offerAmounts:{coinFrom:'9' as const,coinTo:'3' as const,amountFrom:'300000000000',amountTo:'200000000'},phase:'local',validUntil:10000});
function setup(){
 const abort=new AbortController(),connects=new Map<string,unknown>(),intents=new Map<string,unknown>(),acks=new Map<string,unknown>(),parts=new Map<string,unknown>();
 let now=100,receive:(value:Uint8Array)=>void=()=>{},signalSuspension=()=>{},listenerClosed=0,ioClosed=0,makerClosed=0,requesterClosed=0,followerClosed=0,leaderClosed=0;
 let makerHandoff=async()=>follower,requesterHandoff=async()=>leader,listenHook=()=>{},makerView=()=>view(true),inspectConnectOverride:((value:Uint8Array)=>unknown)|undefined;
 const calls={offer:0,answer:0,acceptIntent:0,connect:0,acceptAck:0,intent:0,acceptReverse:0,publishes:[] as string[]};
 const listenerDone=deferred<'closed'>();const listener={done:listenerDone.promise,async close(){listenerClosed++;listenerDone.resolve('closed');}};
 const io:ReverseRelayIo={signal:abort.signal,assertCurrent:()=>now,async publish(frames){calls.publishes.push(Buffer.from(frames[0]!.wire).toString('hex'));return frames.map(frame=>({eventId:frame.eventId,outcome:'submitted' as const,relayAcknowledgements:1}));},listen(fn){receive=fn;listenHook();return listener;},subscribeForegroundSuspension(fn){signalSuspension=fn;return()=>{};},async suspendForeground(){},resumeForeground(){},async close(){ioClosed++;}};
 const messaging=(tag:'offer'|'ack')=>({schema:1 as const,tag,wire:wire(tag),eventId:'ab'.repeat(32),offerEvent:'ab'.repeat(32),requestEvent:null,transcript:null,semanticDeadline:900,transportExpiresAt:800,validUntil:700,fundingReady:false as const,responderRetained:tag==='ack'});
 const followerFrame=(tag:'connect'|'reverse-intent')=>({schema:1 as const,tag,wire:wire(tag),id:'ab'.repeat(28),eventId:'ab'.repeat(32),sent:'100',expires:'800',validUntil:'700',fundingReady:false as const});
 const follower=Object.freeze({async close(){followerClosed++;},materializeBid(){},prepareRefundOnce(){},prepareRecovery(){},prepareWowDeposit(){},broadcastWowDeposit(){}}) as any,leader=Object.freeze({async close(){leaderClosed++;},preview(){},materializeLeader(){},inspectLeaderRecovery(){},authorizePublication(){},prepareLeaderRecovery(){},openExistingRecoveryCatalog(){},enrollRecoveryCatalog(){},openExistingSettlementStore(){},enrollSettlementStore(){},prepareSettlement(){}}) as any;
 const maker=Object.freeze({observe:()=>makerView(),transportBinding:()=>({offerEventId32:null,peerAuthor32:null}),authorizePublication(){},async configureRecovery(){},async prepareOfferOnce(){calls.offer++;return messaging('offer');},inspectConnect(value:Uint8Array){return inspectConnectOverride?inspectConnectOverride(value):connects.get(hash(value));},async answerConnectOnce(){calls.answer++;return messaging('ack');},inspectIntent(value:Uint8Array){return intents.get(hash(value));},async acceptIntentOnce(){calls.acceptIntent++;return makerHandoff();},async close(){makerClosed++;}}) as any;
 const requester=Object.freeze({observe:()=>view(false),transportBinding:()=>({offerEventId32:null,peerAuthor32:null}),async prepareConnectOnce(){calls.connect++;return followerFrame('connect');},inspectAck(value:Uint8Array){return acks.get(hash(value));},async acceptAckOnce(){calls.acceptAck++;return {};},async prepareIntentOnce(){calls.intent++;return followerFrame('reverse-intent');},inspectReverseAcceptFrame(value:Uint8Array){return parts.get(hash(value));},async acceptReverseOnce(){calls.acceptReverse++;return requesterHandoff();},async close(){requesterClosed++;}}) as any;
 const addConnect=(name='connect')=>{const v=wire(name);connects.set(hash(v),{schema:1,kind:'connect',digest32:hash(v),validUntil:700});return v;};
 const addIntent=(name='intent')=>{const v=wire(name);intents.set(hash(v),{digest32:hash(v),bidId28:'cd'.repeat(28),validUntil:700});return v;};
 const addAck=()=>{const v=wire('ack');acks.set(hash(v),{schema:1,kind:'ack',digest32:hash(v),validUntil:'700'});return v;};
 const addPart=(index:number,name=`part${index}`)=>{const v=wire(name);parts.set(hash(v),{digest32:hash(v),parentId28:'ef'.repeat(28),part:index,validUntil:700});return v;};
 return {abort,io,maker,requester,calls,follower,leader,addConnect,addIntent,addAck,addPart,deliver:(v:Uint8Array)=>receive(v),advance:(value:number)=>{now=value;},suspend:()=>signalSuspension(),listenHook:(fn:()=>void)=>{listenHook=fn;},setMakerHandoff:(fn:()=>Promise<any>)=>{makerHandoff=fn;},setRequesterHandoff:(fn:()=>Promise<any>)=>{requesterHandoff=fn;},setMakerView:(fn:()=>any)=>{makerView=fn;},setInspectConnect:(fn:(value:Uint8Array)=>unknown)=>{inspectConnectOverride=fn;},counts:()=>({listenerClosed,ioClosed,makerClosed,requesterClosed,followerClosed,leaderClosed})};
}
async function makerReady(f:ReturnType<typeof setup>){const c=new NativeReverseMakerCoordinator(f.maker,f.io);await c.prepareOffer('02'+'11'.repeat(32));await c.publishOffer();c.listen();f.deliver(f.addConnect());await c.answerConnect(c.view().connects[0]!.digest32);await c.publishAck();return c;}
async function requesterReady(f:ReturnType<typeof setup>){const c=new NativeReverseRequesterCoordinator(f.requester,f.io);await c.prepareConnect();await c.publishConnect();c.listen();f.deliver(f.addAck());await c.acceptAck(c.view().acks[0]!.digest32);await c.prepareIntent();await c.publishIntent();return c;}
test('reverse maker stages authenticated candidates and hands off only after explicit user actions',async()=>{
 const f=setup(),c=await makerReady(f);const candidate=f.addIntent();f.deliver(candidate);candidate.fill(0);assert.equal(f.calls.acceptIntent,0);assert.equal(c.view().intents.length,1);
 await c.acceptIntent(c.view().intents[0]!.digest32);assert.equal(c.view().phase,'handoff-ready');assert.equal(c.takeHandoff(),f.follower);await c.close();assert.equal(f.calls.answer,1);assert.equal(f.calls.acceptIntent,1);assert.equal(f.counts().followerClosed,1);assert.equal(f.counts().makerClosed,1);
});
test('reverse requester buffers unordered authenticated parts; full native acceptance remains explicit',async()=>{
 const f=setup(),c=await requesterReady(f);for(const n of [4,2,0,3,1])f.deliver(f.addPart(n));const group=c.view().accepts[0]!;assert.equal(group.state,'complete-unverified');assert.deepEqual(group.parts,[0,1,2,3,4]);assert.equal(c.view().tradeDeadline,10000);assert.equal(f.calls.acceptReverse,0);
 await c.acceptReverse(group.parentId28);assert.equal(c.takeHandoff(),f.leader);await c.close();assert.equal(f.calls.acceptReverse,1);assert.equal(f.counts().leaderClosed,1);
});
test('incomplete and conflicting response groups cannot enter native acceptance',async()=>{
 const f=setup(),c=await requesterReady(f);f.deliver(f.addPart(0));await assert.rejects(c.acceptReverse('ef'.repeat(28)));for(const n of [1,2,3,4])f.deliver(f.addPart(n));f.deliver(f.addPart(1,'conflict'));
 assert.equal(c.view().accepts[0]!.state,'conflict');await assert.rejects(c.acceptReverse('ef'.repeat(28)));assert.equal(f.calls.acceptReverse,0);await c.close();
});
test('retry sends exact cached bytes and handshake expiry does not shorten trade lifetime',async()=>{
 const f=setup(),c=new NativeReverseMakerCoordinator(f.maker,f.io);await c.prepareOffer('02'+'11'.repeat(32));await c.publishOffer();await c.publishOffer();assert.equal(f.calls.publishes[0],f.calls.publishes[1]);f.advance(701);await assert.rejects(c.publishOffer());assert.equal(f.calls.publishes.length,2);assert.equal(c.view().tradeDeadline,10000);await c.close();
});
test('late native handoff after close is retired and never exposed',async()=>{
 const f=setup(),c=await makerReady(f),hold=deferred<any>();f.setMakerHandoff(()=>hold.promise);f.deliver(f.addIntent());const pending=c.acceptIntent(c.view().intents[0]!.digest32);await new Promise<void>(yes=>setImmediate(yes));let closed=false;const closing=c.close().then(()=>{closed=true;});await new Promise<void>(yes=>setImmediate(yes));assert.equal(closed,false);hold.resolve(f.follower);await assert.rejects(pending);await closing;assert.equal(f.counts().followerClosed,1);assert.throws(()=>c.takeHandoff());
});
test('reentrant close during transfer retains and closes the result instead of exposing it',async()=>{
 const f=setup(),c=await makerReady(f);f.deliver(f.addIntent());await c.acceptIntent(c.view().intents[0]!.digest32);c.subscribe(()=>{if(c.view().phase==='handing-off')void c.close();});assert.throws(()=>c.takeHandoff());await c.close();assert.equal(f.counts().followerClosed,1);
});
test('revocation during listener acquisition drains the returned listener',async()=>{
 const f=setup(),c=new NativeReverseRequesterCoordinator(f.requester,f.io);await c.prepareConnect();await c.publishConnect();f.listenHook(()=>f.abort.abort());assert.throws(()=>c.listen());await c.close();assert.ok(f.counts().listenerClosed>0);assert.equal(c.view().phase,'closed');
});
test('forged metadata and owner mutation of inspected bytes cannot authorize a transition',async()=>{
 const bad=setup();bad.setMakerView(()=>({...view(true),economicAmounts:{ltcAtoms:'1',wowAtoms:'2'}}));assert.throws(()=>new NativeReverseMakerCoordinator(bad.maker,bad.io));
 const f=setup(),c=new NativeReverseMakerCoordinator(f.maker,f.io);await c.prepareOffer('02'+'11'.repeat(32));await c.publishOffer();c.listen();const original=f.addConnect();f.setInspectConnect((value:Uint8Array)=>{value[0]^=1;return {schema:1,kind:'connect',digest32:hash(original),validUntil:700};});f.deliver(original);assert.equal(c.view().connects.length,0);assert.equal(f.calls.answer,0);await c.close();
});

test('invalid relay floods cannot trigger unbounded native inspections',async()=>{
 const f=setup(),c=new NativeReverseMakerCoordinator(f.maker,f.io);await c.prepareOffer('02'+'11'.repeat(32));await c.publishOffer();c.listen();let inspections=0;
 f.setInspectConnect(()=>{inspections++;throw Error('invalid authenticated frame');});for(let i=0;i<200;i++)f.deliver(wire('invalid-'+i));
 assert.ok(inspections>0&&inspections<200);assert.equal(c.view().inboxLimited,true);assert.equal(c.view().connects.length,0);assert.equal(f.calls.answer,0);await c.close();
});
test('late reverse requester continuation is retired after revocation',async()=>{
 const f=setup(),c=await requesterReady(f);for(const n of [0,1,2,3,4])f.deliver(f.addPart(n));const hold=deferred<any>();f.setRequesterHandoff(()=>hold.promise);
 const pending=c.acceptReverse('ef'.repeat(28));await new Promise<void>(yes=>setImmediate(yes));const closing=c.close();hold.resolve(f.leader);await assert.rejects(pending);await closing;assert.equal(f.counts().leaderClosed,1);assert.throws(()=>c.takeHandoff());
});
test('foreground suspension during handoff retires the late child and prevents rearming',async()=>{
 const f=setup(),c=await makerReady(f),hold=deferred<any>();f.setMakerHandoff(()=>hold.promise);f.deliver(f.addIntent());const pending=c.acceptIntent(c.view().intents[0]!.digest32);await new Promise<void>(yes=>setImmediate(yes));f.suspend();hold.resolve(f.follower);await assert.rejects(pending);await c.close();assert.equal(f.counts().followerClosed,1);await assert.rejects(c.resumeForeground());
});
test('reentrant close on the final handoff view never exposes a closed child',async()=>{
 const f=setup(),c=await makerReady(f);f.deliver(f.addIntent());await c.acceptIntent(c.view().intents[0]!.digest32);c.subscribe(()=>{if(c.view().phase==='handed-off')void c.close();});assert.throws(()=>c.takeHandoff());await c.close();assert.equal(f.counts().followerClosed,1);
});
test('a reentrant listener cannot start a native producer',async()=>{
 const f=setup(),c=new NativeReverseMakerCoordinator(f.maker,f.io);c.subscribe(()=>{if(c.view().busy)void c.close();});await assert.rejects(c.prepareOffer('02'+'11'.repeat(32)));await c.close();assert.equal(f.calls.offer,0);
});

test('unknown publication outcome retries the same cached wire without another producer',async()=>{
 const f=setup(),c=new NativeReverseMakerCoordinator(f.maker,f.io);const sent:string[]=[];let first=true;
 f.io.publish=async frames=>{sent.push(Buffer.from(frames[0]!.wire).toString('hex'));const outcome=first?'unknown' as const:'submitted' as const;first=false;return [{eventId:frames[0]!.eventId,outcome,relayAcknowledgements:0}];};
 await c.prepareOffer('02'+'11'.repeat(32));await c.publishOffer();assert.equal(c.view().deliveries[0]!.outcome,'unknown');await c.publishOffer();assert.equal(sent[0],sent[1]);assert.equal(f.calls.offer,1);assert.equal(c.view().deliveries[0]!.outcome,'submitted');await c.close();
});
test('a pending acceptance prevents a second native handoff and is owned until retirement',async()=>{
 const f=setup(),c=await makerReady(f),hold=deferred<any>();f.setMakerHandoff(()=>hold.promise);f.deliver(f.addIntent());const id=c.view().intents[0]!.digest32,pending=c.acceptIntent(id);await new Promise<void>(yes=>setImmediate(yes));
 await assert.rejects(c.acceptIntent(id));assert.equal(f.calls.acceptIntent,1);const closing=c.close();hold.resolve(f.follower);await assert.rejects(pending);await closing;assert.equal(f.counts().followerClosed,1);
});
test('already revoked input is rejected before the coordinator takes ownership',()=>{
 const f=setup();f.abort.abort();assert.throws(()=>new NativeReverseMakerCoordinator(f.maker,f.io));assert.equal(f.counts().makerClosed,0);
});

test('an authenticated intent arriving during ACK publication is buffered until the action completes',async()=>{
 const f=setup(),c=new NativeReverseMakerCoordinator(f.maker,f.io);await c.prepareOffer('02'+'11'.repeat(32));await c.publishOffer();c.listen();f.deliver(f.addConnect());await c.answerConnect(c.view().connects[0]!.digest32);
 const hold=deferred<void>();f.io.publish=async frames=>{await hold.promise;return [{eventId:frames[0]!.eventId,outcome:'submitted' as const,relayAcknowledgements:1}];};
 const publishing=c.publishAck();await new Promise<void>(yes=>setImmediate(yes));const early=f.addIntent();f.deliver(early);early.fill(0);assert.equal(c.view().intents.length,0);assert.equal(f.calls.acceptIntent,0);
 hold.resolve();await publishing;assert.equal(c.view().intents.length,1);assert.equal(f.calls.acceptIntent,0);await c.close();
});

test('an exhausted inbox cannot act on an earlier candidate or silently rearm',async()=>{
 const f=setup(),c=new NativeReverseMakerCoordinator(f.maker,f.io);await c.prepareOffer('02'+'11'.repeat(32));await c.publishOffer();c.listen();f.deliver(f.addConnect());const candidate=c.view().connects[0]!;
 for(let i=0;i<200;i++)f.deliver(wire('invalid-overflow-'+i));assert.equal(c.view().inboxLimited,true);await assert.rejects(c.answerConnect(candidate.digest32));assert.equal(f.calls.answer,0);await c.stopListening();
 c.listen();assert.equal(c.view().inboxLimited,false);assert.equal(c.view().connects.length,0);
 for(let i=0;i<200;i++)f.deliver(wire('invalid-overflow-'+i));
 f.deliver(f.addConnect('fresh'));assert.equal(c.view().connects.length,1);
 assert.equal(c.view().inboxLimited,false);assert.equal(f.calls.answer,0);await c.close();
});
test('a failed relay listener is displayed as unknown rather than a successful scan',async()=>{
 const f=setup();f.io.listen=()=>({done:Promise.reject(Error('unavailable')),async close(){}});const c=new NativeReverseMakerCoordinator(f.maker,f.io);await c.prepareOffer('02'+'11'.repeat(32));await c.publishOffer();c.listen();await new Promise<void>(yes=>setImmediate(yes));assert.equal(c.view().listenOutcome,'unknown');assert.equal(c.view().connects.length,0);await c.close();
});

test('accessor-backed owner methods are rejected without invoking them',()=>{
 const f=setup();let reads=0;const forged=Object.freeze({get observe(){reads++;throw Error('must not run');},prepareOfferOnce(){},inspectConnect(){},answerConnectOnce(){},inspectIntent(){},acceptIntentOnce(){},async close(){}});
 assert.throws(()=>new NativeReverseMakerCoordinator(forged as never,f.io));assert.equal(reads,0);
});
test('an invalid returned handoff is closed and never exposed',async()=>{
 const f=setup(),c=await makerReady(f);let closed=0;const invalid=Object.freeze({async close(){closed++;}});f.setMakerHandoff(async()=>invalid);f.deliver(f.addIntent());await assert.rejects(c.acceptIntent(c.view().intents[0]!.digest32));await c.close();assert.equal(closed,1);assert.throws(()=>c.takeHandoff());
});

test('public reverse intent identity is available only for its submitted exact native frame',async()=>{
 const f=setup(),c=new NativeReverseRequesterCoordinator(f.requester,f.io);await c.prepareConnect();await c.publishConnect();c.listen();f.deliver(f.addAck());
 await c.acceptAck(c.view().acks[0]!.digest32);await c.prepareIntent();assert.equal(c.publicSubmittedIntent(),null);
 f.io.publish=async frames=>frames.map(frame=>({eventId:frame.eventId,outcome:'unknown' as const,relayAcknowledgements:0}));
 await c.publishIntent();assert.equal(c.publicSubmittedIntent(),null);
 f.io.publish=async frames=>frames.map(frame=>({eventId:frame.eventId,outcome:'submitted' as const,relayAcknowledgements:1}));
 await c.publishIntent();assert.deepEqual(c.publicSubmittedIntent(),{id28:'ab'.repeat(28),eventId32:'ab'.repeat(32),frameDigest32:hash(wire('reverse-intent'))});
 const before={...f.calls};c.publicSubmittedIntent();assert.deepEqual(f.calls,before);await c.close();assert.throws(()=>c.publicSubmittedIntent());
});

test('public accepted intent appears only after genuine owner handoff succeeds',async()=>{
 const f=setup(),c=await makerReady(f),input=f.addIntent();f.deliver(input);assert.equal(c.publicAcceptedIntent(),null);
 await c.acceptIntent(c.view().intents[0]!.digest32);assert.deepEqual(c.publicAcceptedIntent(),{id28:'cd'.repeat(28),frameDigest32:hash(input)});
 const before={...f.calls};c.publicAcceptedIntent();assert.deepEqual(f.calls,before);await c.close();assert.throws(()=>c.publicAcceptedIntent());
});


test('pre-entry graph cancel survives foreground suspension and keeps exact response for explicit retry',async()=>{
 const f=setup(),c=await requesterReady(f);for(const n of [0,1,2,3,4])f.deliver(f.addPart(n));
 const before=c.view().accepts[0]!,held=deferred<void>();let attempts=0;
 f.setRequesterHandoff(async()=>{attempts++;if(attempts===1){await held.promise;throw reversePreentryCanceled();}return f.leader;});
 const first=c.acceptReverse(before.parentId28);await new Promise<void>(yes=>setImmediate(yes));f.suspend();held.resolve();await assert.rejects(first,/canceled/);
 await c.resumeForeground();const after=c.view().accepts[0]!;assert.deepEqual(after,before);assert.equal(c.view().phase,'awaiting-accept');assert.equal(f.calls.acceptReverse,1);assert.equal(f.counts().requesterClosed,0);
 await c.acceptReverse(before.parentId28);assert.equal(f.calls.acceptReverse,2);assert.equal(c.takeHandoff(),f.leader);await c.close();
});

test('unknown producer and cleanup-like errors still retire the requester',async()=>{
 for(const error of [new Error('unknown producer outcome'),new Error('Graph review canceled. Resume the swap and review it again.'),{cause:'canceled'},new AggregateError([Error('lease')],'cleanup failed')]){
  const f=setup(),c=await requesterReady(f);for(const n of [0,1,2,3,4])f.deliver(f.addPart(n));f.setRequesterHandoff(async()=>{throw error;});
  await assert.rejects(c.acceptReverse('ef'.repeat(28)));await c.close();assert.equal(f.counts().requesterClosed,1);await assert.rejects(c.resumeForeground());
 }
});


test('a consumed pre-entry marker cannot preserve a second failed transition',async()=>{
 const marker=reversePreentryCanceled();
 for(let n=0;n<2;n++){const f=setup(),c=await requesterReady(f);for(const i of [0,1,2,3,4])f.deliver(f.addPart(i));f.setRequesterHandoff(async()=>{throw marker;});
  await assert.rejects(c.acceptReverse('ef'.repeat(28)));if(n===0){assert.equal(f.counts().requesterClosed,0);await c.close();}else{await c.close();assert.equal(f.counts().requesterClosed,1);await assert.rejects(c.resumeForeground());}}
});

test('reverse maker acquisition follows the signed deadline and expired offers cannot start another socket', async () => {
 const f=setup(), c=new NativeReverseMakerCoordinator(f.maker,f.io), deadlines:(number|undefined)[]=[];
 const listen=f.io.listen;
 f.io.listen=(receive,status,until)=>{deadlines.push(until);return listen(receive,status,until);};
 await c.prepareOffer('02'+'11'.repeat(32));await c.publishOffer();f.advance(200);c.listen();
 assert.equal(c.view().listenUntil,800);assert.equal(c.view().offerExpiresAt,800);assert.deepEqual(deadlines,[800]);
 await c.stopListening();f.advance(800);assert.throws(()=>c.listen());assert.equal(deadlines.length,1);await c.close();
});

test('duplicate relay delivery does not exhaust the reverse maker listener',async()=>{
 const f=setup(),c=new NativeReverseMakerCoordinator(f.maker,f.io);
 await c.prepareOffer('02'+'11'.repeat(32));await c.publishOffer();c.listen();
 const candidate=f.addConnect();
 for(let i=0;i<300;i++){f.deliver(wire('unrelated'));f.deliver(candidate);}
 assert.equal(c.view().connects.length,1);assert.equal(c.view().inboxLimited,false);
 await c.answerConnect(hash(candidate));assert.equal(f.calls.answer,1);await c.close();
});
