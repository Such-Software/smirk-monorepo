import { TakerWatchReviewPending } from '../native-watch-consent';
/** Coordinator properties use modeled native handles and relay terminals, not cryptographic authority. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {NativeFollowerCoordinator,type NativeFollowerIo} from '../native-follower-coordinator';
import {UnrelatedFollowerRelease} from '../../../../core/dist/swaps/basicswap/protocol-bridge-host.js';
import {acceptDigest} from '../native-follower-inbox';
import type {OwnedInitialActiveFollowerHandle} from '../protocol-owner';
const enc=new TextEncoder(),hash=(v:Uint8Array)=>bytesToHex(sha256(v)),h=(text:string)=>hash(enc.encode(text));
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(yes=>{resolve=yes;});return {promise,resolve};}
function fixture(){const abort=new AbortController(),calls:Record<string,number>={},sent:Uint8Array[][]=[];
 let now=Math.floor(Date.now()/1000),file='not-prepared',peer:string|null=null,receiver:((wire:Uint8Array)=>void)|undefined,suspension:(()=>void)|undefined;
 let currentListener:{done:Promise<'closed'>;close():Promise<void>}|undefined,listenHook:(()=>void)|undefined;
 const parent=h('accept').slice(0,56),bid=h('bid').slice(0,56),session=h('session'),known=new Map<string,any>();
 const count=(key:string)=>{calls[key]=(calls[key]??0)+1;};let holdDeposit:ReturnType<typeof deferred>|undefined;
 const frame=(kind:string,sequence?:number)=>{const wire=enc.encode(JSON.stringify({id:h(kind+String(sequence)),pubkey:h('ack-route'),kind,sequence}));return {schema:1,tag:kind,wire,id:h('id'+kind).slice(0,56),eventId:JSON.parse(new TextDecoder().decode(wire)).id,sent:String(now),expires:String(now+7200),validUntil:String(now+20000),fundingReady:false};};
 const acceptance=(sequence:number|null,id=sequence===null?'accept':'split'+sequence)=>{const wire=enc.encode(JSON.stringify({id:h(id),pubkey:h('ack-route'),kind:sequence===null?'accept':'split',sequence}));known.set(hash(wire),{kind:sequence===null?'accept':'split',frameDigest32:hash(wire),messageId28:sequence===null?parent:h(id).slice(0,56),bidId28:bid,parentId28:parent,sequence,validUntil:String(now+20000)});return wire;};
 const economic=(kind?:'claim'|'swipe'|'wow-sweep')=>({metadata:{schema:1},effect:kind?{kind,wireDigest32:h('wire'+kind),localId:h('tx'+kind),outcome:'unknown'}:null});
 const owner={
  observe:()=>({session32:session,validUntil:String(now+20000)}),async close(){count('close');},
  async prepareConnectOnce(){count('connect');return frame('connect');},
  inspectAck(wire:Uint8Array){count('inspectAck');const value=JSON.parse(new TextDecoder().decode(wire));if(value.kind!=='ack')throw Error('Wrong acknowledgement');return{schema:1,kind:'ack',digest32:hash(wire),validUntil:String(now+20000)};},
  async acceptAckOnce(){count('ack');},async materializeBid(){count('bid');return{frames:[frame('bid'),...[1,2,3,4].map(n=>frame('split',n))]};},
  inspectLeaderMessage(wire:Uint8Array){count('inspectAccept');const value=known.get(hash(wire));if(!value)throw Error('Unknown leader frame');return value;},
  inspectAcceptCandidate(accept:Uint8Array,splits:readonly Uint8Array[]){count('verifyAccept');return{schema:1,kind:'accept',digest32:acceptDigest(session,[accept,...splits]),graphDigest32:h('graph'),validUntil:String(now+20000)};},
  async prepareRefundOnce(){count('msg3');return frame('msg3');},async retainLockSpend(wire:Uint8Array){count('msg4');if(JSON.parse(new TextDecoder().decode(wire)).kind!=='msg4')throw Error('Wrong maker lock');},
  ltcLockEvidenceRequest:()=>({}),async retainLtcLockEvidenceOnce(){count('ltc');return {fundingDeadline:now+8000};},async configureRecovery(){count('configure');},async prepareRecovery(){count('recovery');},
  recoveryBackupFileView:()=>({phase:file,platform:file==='not-prepared'?null:'browser'}),async prepareRecoveryBackupFile(folder?:object){count('file');file=folder?'verify':'save';},
  async saveRecoveryBackupFile(){count('save');file='reopen';},async reopenRecoveryBackupFile(){count('reopen');file='verify';},async verifyRecoveryBackupFile(){count('verifyFile');file='verified';},
  async prepareWowDeposit(){count('signDeposit');await holdDeposit?.promise;return{operation32:h('operation'),phase:'Signed',txid32:h('deposit'),feeAtoms:'50'};},
  async broadcastWowDeposit(){count('postDeposit');return {operation32:h('operation'),state:'unknown'};},async reconcileWowDeposit(){count('reconcile');return{operation32:h('operation'),state:'unknown'};},
  async observeDeposit(){count('observe');return economic();},async prepareClaim(wire:Uint8Array){count('prepareClaim');if(JSON.parse(new TextDecoder().decode(wire)).kind!=='msg5')throw Error('Wrong native release');return economic();},
  async prepareSwipe(){return economic();},async prepareSweep(){return economic();},async signSweep(){return economic();},
  async dispatchClaim(){count('dispatchClaim');return economic('claim');},async dispatchSwipe(){return economic('swipe');},async dispatchWowSweep(){return economic('wow-sweep');},
 } as unknown as OwnedInitialActiveFollowerHandle;
 const io:NativeFollowerIo={signal:abort.signal,relays:['wss://selected.invalid/'],offerEventId:h('offer'),
  assertCurrent(){if(abort.signal.aborted)throw Error('Wallet changed');return now;},peerAuthor:()=>peer,pinPeer(value){if(peer!==null)throw Error('Peer already selected');peer=value;count('pinPeer');},
  async publish(frames){count('publish');sent.push(frames.map(row=>new Uint8Array(row.wire)));return frames.map(row=>({eventId:row.eventId,outcome:'unknown',relayAcknowledgements:0}));},
  listen(next){count('listen');receiver=next;const done=deferred();const listener={done:done.promise.then(()=>'closed' as const),async close(){count('listenerClose');done.resolve();receiver=undefined;}};currentListener=listener;listenHook?.();return listener;},
  async readLtc(){count('readLtc');return '{"tip":{"height":"100"},"lock":{"inclusion":{"height":"95"}}}';},subscribeForegroundSuspension(listener){suspension=listener;return()=>{suspension=undefined;};},
  async suspendForeground(){count('suspend');suspension?.();await currentListener?.close();},resumeForeground(){count('resume');},async close(){count('ioClose');await currentListener?.close();},
 };
 const coordinator=new NativeFollowerCoordinator(owner,io);
 return {coordinator,owner,io,abort,calls,sent,parent,frame,acceptance,peer:()=>peer,deliver(wire:Uint8Array){assert(receiver);receiver(wire);},advance:(seconds:number)=>{now+=seconds;},listenHook:(hook:()=>void)=>{listenHook=hook;},holdDeposit(){holdDeposit=deferred();return holdDeposit;}};
}
async function accepted(f:ReturnType<typeof fixture>){await f.coordinator.prepareConnect();await f.coordinator.publish('connect');f.coordinator.listen();f.deliver(f.frame('ack').wire);await f.coordinator.acceptAck(f.coordinator.view().acks[0]!.digest32);await f.coordinator.prepareBid();await f.coordinator.publish('bid');for(const n of [4,2,null,1,3])f.deliver(f.acceptance(n));f.coordinator.verifyAccept(f.parent);await f.coordinator.prepareMsg3(f.parent);await f.coordinator.publish('msg3');}
test('a refreshed watch review can be retried on the retained lock without publishing another bid',async()=>{
 const f=fixture();
 await accepted(f);
 f.deliver(f.frame('msg4').wire);
 await f.coordinator.retainLock(f.coordinator.view().messages.find(row=>row.stage==='lock')!.digest32);
 const original=f.owner.prepareRecovery.bind(f.owner);
 let approved=false;
 f.owner.prepareRecovery=async()=>{if(!approved)throw new TakerWatchReviewPending();await original();};
 await assert.rejects(f.coordinator.prepareRecovery(),TakerWatchReviewPending);
 assert.equal(f.coordinator.view().phase,'lock-retained');
 approved=true;await f.coordinator.prepareRecovery();
 assert.equal(f.coordinator.view().phase,'recovery-ready');
 await f.coordinator.close();
});
test('a fresh follower learns the funding cutoff only after retaining the verified peer lock', async()=>{
 const f=fixture();
 await accepted(f);
 assert.equal(f.coordinator.fundingDeadline,null);
 f.deliver(f.frame('msg4').wire);
 assert.equal(f.coordinator.fundingDeadline,null);
 const digest=f.coordinator.view().messages.find(row=>row.stage==='lock')!.digest32;
 await f.coordinator.retainLock(digest);
 assert.equal(f.coordinator.fundingDeadline,f.io.assertCurrent()+8000);
 await f.coordinator.close();
});
async function ready(f:ReturnType<typeof fixture>){await accepted(f);f.deliver(f.frame('msg4').wire);await f.coordinator.retainLock(f.coordinator.view().messages.find(row=>row.stage==='lock')!.digest32);await f.coordinator.prepareRecovery();}
async function backup(f:ReturnType<typeof fixture>){await f.coordinator.prepareFile();const saving=f.coordinator.fileGesture('save');assert.ok(f.calls.save);await saving;await f.coordinator.fileGesture('reopen');await f.coordinator.verifyFile();}
test('constructing, viewing and subscribing perform no message production, network or funding operation',async()=>{const f=fixture();assert.equal(f.coordinator.view().phase,'selected');const remove=f.coordinator.subscribe(()=>{});remove();assert.deepEqual(f.calls,{});assert.throws(()=>f.coordinator.listen());await f.coordinator.close();});
test('public capture identity requires the retained native offer digest and selected event to agree',async()=>{
 const f=fixture(),digest=h('verified-offer'),event=f.io.offerEventId;f.owner.observe=()=>({schema:1,phase:'initialized',descriptor:'fixture',offerDigest32:digest,session32:null,checkpointDigest32:null,validUntil:'10000',fundingReady:false,prepareConnectBinding32:h('binding'),materializeBidBinding32:null});
 assert.equal(f.coordinator.captureOfferEvent(digest,event),event);assert.throws(()=>f.coordinator.captureOfferEvent(h('other'),event));assert.throws(()=>f.coordinator.captureOfferEvent(digest,h('other')));
 let reads=0;const original=f.owner.observe;f.owner.observe=()=>({...original(),phase:++reads===1?'initialized':'created'});assert.throws(()=>f.coordinator.captureOfferEvent(digest,event));
 await f.coordinator.close();assert.throws(()=>f.coordinator.captureOfferEvent(digest,event));
});
test('reverse handoff starts at the existing follower proof step only for matching native metadata',async()=>{
 const f=fixture(),now=f.io.assertCurrent(),deadline=now+300000,childDeadline=now+20000;
 const presentation={tradeDeadline:deadline,economicAmounts:{ltcAtoms:'100',wowAtoms:'200'},offerAmounts:{coinFrom:'9' as const,coinTo:'3' as const,amountFrom:'200',amountTo:'100'}};
 const native={schema:1,phase:'created',origin:'reverse-maker-follower-v1',direction:'wow-for-ltc',protocolRole:'follower',session32:h('reverse-session'),checkpointDigest32:h('reverse-checkpoint'),validUntil:String(childDeadline),fundingReady:false,economicAmounts:presentation.economicAmounts,offerAmounts:presentation.offerAmounts};
 for(const changed of [{origin:'forward-requester-v1'},{phase:'initialized'},{session32:null},{session32:'0'.repeat(64)},{checkpointDigest32:'0'.repeat(64)},{direction:'ltc-for-wow'},{protocolRole:'leader'},{validUntil:String(deadline+1)},{validUntil:String(now)},{economicAmounts:{ltcAtoms:'101',wowAtoms:'200'}}]){
  const owner=Object.freeze({...f.owner,observe:()=>({...native,...changed})});
  assert.throws(()=>NativeFollowerCoordinator.fromReverseMakerHandoff(owner,f.io,presentation));
 }
 const owner=Object.freeze({...f.owner,observe:()=>native});
 const next=NativeFollowerCoordinator.fromReverseMakerHandoff(owner,f.io,presentation);
 assert.equal(next.view().phase,'ack-accepted');assert.equal(next.view().tradeDeadline,childDeadline);assert.equal(presentation.tradeDeadline,deadline);assert.equal(f.calls.connect,undefined);assert.equal(f.calls.bid,undefined);
 await next.prepareBid();await next.publish('bid');assert.equal(next.view().phase,'awaiting-accept');assert.equal(f.calls.bid,1);assert.equal(f.calls.connect,undefined);f.advance(childDeadline-now);assert.throws(()=>next.listen());await next.close();await f.coordinator.close();
});
test('only the explicitly accepted native ACK pins the maker route and later foreign authors are ignored',async()=>{
 const f=fixture();await f.coordinator.prepareConnect();await f.coordinator.publish('connect');f.coordinator.listen();
 const ack=f.frame('ack').wire;f.deliver(ack);const digest=f.coordinator.view().acks[0]!.digest32;
 assert.equal(f.peer(),null);await f.coordinator.acceptAck(digest);assert.equal(f.peer(),h('ack-route'));assert.equal(f.calls.pinPeer,1);
 await f.coordinator.prepareBid();await f.coordinator.publish('bid');const valid=f.acceptance(null),foreign=JSON.parse(new TextDecoder().decode(valid));foreign.pubkey=h('other-route');
 f.deliver(enc.encode(JSON.stringify(foreign)));assert.equal(f.calls.inspectAccept,undefined);f.deliver(valid);assert.equal(f.calls.inspectAccept,1);
 await f.coordinator.close();
});
test('failed, changed or revoked native ACK acceptance never pins a route',async()=>{
 for(const mode of ['failed','changed','revoked','expired'] as const){const f=fixture();await f.coordinator.prepareConnect();await f.coordinator.publish('connect');f.coordinator.listen();f.deliver(f.frame('ack').wire);
  const digest=f.coordinator.view().acks[0]!.digest32,gate=deferred();
  f.owner.acceptAckOnce=async wire=>{if(mode==='failed')throw Error('Native rejection');if(mode==='changed'){wire[0]^=1;return;}await gate.promise;};
  const pending=f.coordinator.acceptAck(digest);if(mode==='revoked'||mode==='expired'){await new Promise<void>(yes=>setImmediate(yes));if(mode==='revoked')f.abort.abort();else f.advance(20000);gate.resolve();}
  await assert.rejects(pending);assert.equal(f.peer(),null);assert.equal(f.calls.pinPeer,undefined);await f.coordinator.close();
 }
});
test('exact cached messages may be resent after an unknown relay acknowledgement without a new producer',async()=>{const f=fixture();await f.coordinator.prepareConnect();await f.coordinator.publish('connect');await f.coordinator.publish('connect');assert.equal(f.calls.connect,1);assert.equal(f.calls.publish,2);assert.deepEqual(f.sent[0],f.sent[1]);await f.coordinator.close();});
test('maker messages are staged without automatic signing or transaction submission',async()=>{const f=fixture();await accepted(f);f.deliver(f.frame('msg4').wire);assert.equal(f.coordinator.view().phase,'awaiting-msg4');assert.equal(f.calls.msg4,undefined);assert.equal(f.calls.postDeposit,undefined);await f.coordinator.close();});
test('verified base and updated Signed files gate the one-shot deposit and unknown remains non-retryable',async()=>{const f=fixture();await ready(f);assert.throws(()=>f.coordinator.broadcastDeposit());await assert.rejects(f.coordinator.prepareDeposit());await backup(f);assert.equal(f.coordinator.view().backupVersion,'base');await f.coordinator.prepareDeposit();assert.equal(f.coordinator.view().backupVersion,'none');await assert.rejects(f.coordinator.broadcastDeposit());await backup(f);assert.equal(f.coordinator.view().backupVersion,'signed');await f.coordinator.broadcastDeposit();assert.equal(f.coordinator.view().phase,'deposit-unknown');assert.throws(()=>f.coordinator.broadcastDeposit());await f.coordinator.reconcileDeposit();assert.equal(f.calls.postDeposit,1);assert.equal(f.calls.signDeposit,1);assert.equal(f.calls.reconcile,1);await f.coordinator.close();});
test('losing the reply after deposit dispatch preserves uncertainty when monitoring closes',async()=>{
 const f=fixture();
 await ready(f);await backup(f);await f.coordinator.prepareDeposit();await backup(f);
 const send=f.owner.broadcastWowDeposit.bind(f.owner);
 f.owner.broadcastWowDeposit=async()=>{await send();throw Error('Reply lost');};
 await assert.rejects(f.coordinator.broadcastDeposit(),/Reply lost/);
 await f.coordinator.close();
 const view=f.coordinator.view();
 assert.equal(view.closedFrom,'deposit-unknown');
 assert.equal(view.depositOutcome,'unknown');
 assert.throws(()=>f.coordinator.broadcastDeposit());
 assert.equal(f.calls.postDeposit,1);
});
test('MSG5 is passed to actual native claim preparation only on explicit selection and unknown claim is retained',async()=>{const f=fixture();await ready(f);await backup(f);await f.coordinator.prepareDeposit();await backup(f);await f.coordinator.broadcastDeposit();await f.coordinator.observeDeposit();f.deliver(f.frame('msg5').wire);assert.equal(f.calls.prepareClaim,undefined);const message=f.coordinator.view().messages.find(row=>row.stage==='claim')!;await f.coordinator.prepareClaim(message.digest32);await f.coordinator.dispatch('claim');assert.equal(f.calls.dispatchClaim,1);assert.equal(f.coordinator.view().economic?.effect?.outcome,'unknown');assert.throws(()=>f.coordinator.dispatch('claim'));await f.coordinator.close();});
test('expired cached frames never reach the relay publisher',async()=>{const f=fixture();await f.coordinator.prepareConnect();f.advance(7201);await assert.rejects(f.coordinator.publish('connect'));assert.equal(f.calls.publish,undefined);await f.coordinator.close();});
test('close owns a late signing result and suppresses its exposure',async()=>{const f=fixture();await ready(f);await backup(f);const gate=f.holdDeposit();const preparing=f.coordinator.prepareDeposit();await new Promise<void>(yes=>setImmediate(yes));let ended=false;const close=f.coordinator.close().then(()=>{ended=true;});await new Promise<void>(yes=>setImmediate(yes));assert.equal(ended,false);gate.resolve();await assert.rejects(preparing);await close;assert.equal(f.coordinator.view().signedDeposit,null);assert.equal(f.calls.postDeposit,undefined);});
test('listener acquisition during wallet revocation is retained and drained',async()=>{const f=fixture();await f.coordinator.prepareConnect();await f.coordinator.publish('connect');f.listenHook(()=>f.abort.abort());assert.throws(()=>f.coordinator.listen());await f.coordinator.close();assert.ok(f.calls.listenerClose);assert.equal(f.coordinator.view().phase,'closed');});
test('a reentrant presentation close cannot start the queued native producer',async()=>{const f=fixture();f.coordinator.subscribe(view=>{if(view.busy)void f.coordinator.close();});await assert.rejects(f.coordinator.prepareConnect());await f.coordinator.close();assert.equal(f.calls.connect,undefined);});

test('unreadable file health stays unknown and cannot authorize a deposit',async()=>{
 const f=fixture();await ready(f);await backup(f);const original=f.owner.recoveryBackupFileView;
 f.owner.recoveryBackupFileView=()=>{throw Error('File health unavailable');};assert.equal(f.coordinator.view().backupFile.phase,'unknown');
 assert.throws(()=>f.coordinator.prepareDeposit());assert.equal(f.calls.signDeposit,undefined);f.owner.recoveryBackupFileView=original;await f.coordinator.close();
});

test('claim completion requires explicit verified observation and downgrades when later evidence is unknown',async()=>{
 const f=fixture();await ready(f);await backup(f);await f.coordinator.prepareDeposit();await backup(f);await f.coordinator.broadcastDeposit();await f.coordinator.observeDeposit();f.deliver(f.frame('msg5').wire);
 const message=f.coordinator.view().messages.find(row=>row.stage==='claim')!;await f.coordinator.prepareClaim(message.digest32);await f.coordinator.dispatch('claim');
 assert.equal(f.coordinator.view().phase,'claim-submitted');assert.equal(f.coordinator.view().claimCredit,null);
 let checks=0;f.owner.observeClaimCredit=async()=>{checks++;return checks===1?{state:'waiting',transaction32:h('txclaim'),receivedAtoms:'100',feeAtoms:'1',confirmations:1,minimumConfirmations:6,chainTrust:'selected-backend-node',chainworkVerified:false,financialAuthority:false}:checks===2?{state:'verified',transaction32:h('txclaim'),receivedAtoms:'100',feeAtoms:'1',confirmations:6,minimumConfirmations:6,chainTrust:'selected-backend-node',chainworkVerified:false,financialAuthority:false}:{state:'unknown',reason:'evidence-unavailable'};};
 await f.coordinator.observeClaimCredit();assert.equal(f.coordinator.view().phase,'claim-submitted');
 await f.coordinator.observeClaimCredit();assert.equal(f.coordinator.view().phase,'completed');
 await f.coordinator.observeClaimCredit();assert.equal(f.coordinator.view().phase,'claim-submitted');assert.equal(f.coordinator.view().claimCredit?.state,'unknown');
 assert.equal(f.calls.dispatchClaim,1);assert.equal(f.calls.postDeposit,1);await f.coordinator.close();
});

test('public bid identity stays absent for unknown delivery and uses the exact submitted native frame',async()=>{
 const f=fixture();await f.coordinator.prepareConnect();await f.coordinator.publish('connect');f.coordinator.listen();f.deliver(f.frame('ack').wire);
 await f.coordinator.acceptAck(f.coordinator.view().acks[0]!.digest32);await f.coordinator.prepareBid();assert.equal(f.coordinator.publicSubmittedBid(),null);
 await f.coordinator.publish('bid');assert.equal(f.coordinator.publicSubmittedBid(),null);
 f.io.publish=async frames=>frames.map(frame=>({eventId:frame.eventId,outcome:'submitted' as const,relayAcknowledgements:1}));
 await f.coordinator.publish('bid');const facts=f.coordinator.publicSubmittedBid();assert.equal(facts?.id28,h('idbid').slice(0,56));assert.equal(facts?.eventId32,f.frame('bid').eventId);
 const before={...f.calls};f.coordinator.publicSubmittedBid();assert.deepEqual(f.calls,before);await f.coordinator.close();assert.throws(()=>f.coordinator.publicSubmittedBid());
});

test('public forward claim observation uses a recent actual owner result and never dispatches',async()=>{
 const f=fixture(),offer=h('verified-offer'),session=h('session'),checkpoint=h('checkpoint');
 f.io.publish=async frames=>frames.map(frame=>({eventId:frame.eventId,outcome:'submitted' as const,relayAcknowledgements:1}));
 f.owner.observe=()=>({schema:1,phase:'msg3',descriptor:'fixture',offerDigest32:offer,session32:session,checkpointDigest32:checkpoint,validUntil:'9999999999',fundingReady:false,prepareConnectBinding32:null,materializeBidBinding32:null});
 f.owner.dispatchClaim=async()=>({metadata:{session32:session,wallet32:h('wallet'),graph32:h('graph'),checkpointDigest32:h('recovery-checkpoint'),msg4Receipt32:h('msg4'),c1:{operation32:h('operation')},signedDeposit:{transaction32:h('deposit'),wireDigest32:h('deposit-wire')}} as any,effect:{kind:'claim',wireDigest32:h('claim-wire'),localId:h('txclaim'),outcome:'unknown'}});
 f.owner.observeClaimCredit=async()=>({state:'verified',transaction32:h('txclaim'),receivedAtoms:'100',feeAtoms:'1',confirmations:6,minimumConfirmations:6,chainTrust:'selected-backend-node',chainworkVerified:false,financialAuthority:false});
 await ready(f);await backup(f);await f.coordinator.prepareDeposit();await backup(f);await f.coordinator.broadcastDeposit();await f.coordinator.observeDeposit();f.deliver(f.frame('msg5').wire);
 await f.coordinator.prepareClaim(f.coordinator.view().messages.find(row=>row.stage==='claim')!.digest32);await f.coordinator.dispatch('claim');
 assert.throws(()=>f.coordinator.publicForwardClaimObservation());await f.coordinator.observeClaimCredit();const before={...f.calls};
 const result=f.coordinator.publicForwardClaimObservation();assert.equal(result.session32,session);assert.equal(result.offerDigest32,offer);
 assert.equal(result.claim.transaction32,h('txclaim'));assert.equal(result.claim.wireDigest32,h('claim-wire'));assert.equal(result.financialAuthority,false);assert.equal(result.stockReceiptVerified,false);
 assert.deepEqual(f.calls,before);assert(Object.isFrozen(result));
 const observe=f.owner.observe;f.owner.observe=()=>({...observe(),session32:h('foreign-session')});assert.throws(()=>f.coordinator.publicForwardClaimObservation());f.owner.observe=observe;
 const metadata=f.coordinator.view().economic!.metadata as any;const deposit=metadata.signedDeposit.transaction32;metadata.signedDeposit.transaction32=h('foreign-deposit');assert.throws(()=>f.coordinator.publicForwardClaimObservation());metadata.signedDeposit.transaction32=deposit;
 let reads=0;f.owner.observe=()=>({...observe(),checkpointDigest32:++reads===1?checkpoint:h('changed-checkpoint')});assert.throws(()=>f.coordinator.publicForwardClaimObservation());f.owner.observe=observe;
 f.advance(31);assert.throws(()=>f.coordinator.publicForwardClaimObservation());
 await f.coordinator.observeClaimCredit();assert.equal(f.coordinator.publicForwardClaimObservation().claim.state,'verified');
 f.owner.observeClaimCredit=async()=>({state:'unknown',reason:'evidence-unavailable'});await f.coordinator.observeClaimCredit();assert.throws(()=>f.coordinator.publicForwardClaimObservation());
 await f.coordinator.close();assert.throws(()=>f.coordinator.publicForwardClaimObservation());
});

test('new-pair reverse handoffs retain their original coin IDs and reject legacy or crossed metadata',async()=>{
 for(const [coinFrom,coinTo,direction] of [['6','2','xmr-for-btc'],['9','2','wow-for-btc'],['6','3','xmr-for-ltc']] as const){
  const f=fixture(),now=f.io.assertCurrent(),presentation={tradeDeadline:now+300000,economicAmounts:{ltcAtoms:'100',wowAtoms:'200'},offerAmounts:{coinFrom,coinTo,amountFrom:'200',amountTo:'100'}};
  const metadata={schema:1,phase:'created',origin:'reverse-maker-follower-v1',direction,protocolRole:'follower',session32:h('selected-session'),checkpointDigest32:h('selected-checkpoint'),validUntil:String(now+20000),fundingReady:false,economicAmounts:presentation.economicAmounts,offerAmounts:presentation.offerAmounts};
  for(const change of [{direction:'wow-for-ltc'},{offerAmounts:{...presentation.offerAmounts,coinFrom:coinTo,coinTo:coinFrom}},{offerAmounts:{...presentation.offerAmounts,coinFrom:'9',coinTo:'3'}}]){
   assert.throws(()=>NativeFollowerCoordinator.fromReverseMakerHandoff(Object.freeze({...f.owner,observe:()=>({...metadata,...change})}),f.io,presentation));
  }
  const next=NativeFollowerCoordinator.fromReverseMakerHandoff(Object.freeze({...f.owner,observe:()=>metadata}),f.io,presentation);
  assert.equal(next.view().phase,'ack-accepted');assert.equal(f.calls.connect,undefined);assert.equal(f.calls.bid,undefined);
  await next.close();await f.coordinator.close();
 }
});

test('verifying the peer lock waits for the backend and for confirmations instead of ending the session',async()=>{
 const f=fixture();await accepted(f);f.deliver(f.frame('msg4').wire);
 const script:(string|Error)[]=[Error('Native taker evidence is unavailable.'),
  '{"tip":{"height":"100"},"lock":null}',
  '{"tip":{"height":"100"},"lock":{"inclusion":{"height":"98"}}}',
  '{"tip":{"height":"100"},"lock":{"inclusion":{"height":"95"}}}'] as never;
 const reads:number[]=[];
 f.io.readLtc=async()=>{reads.push(reads.length);const next=script.shift();if(next===undefined)throw Error('script exhausted');if(next instanceof Error)throw next;return next;};
 const waits:(number|undefined)[]=[];f.coordinator.subscribe(view=>{waits.push(view.lockWait?.confirmations);});
 const digest=f.coordinator.view().messages.find(row=>row.stage==='lock')!.digest32;
 const realSetTimeout=globalThis.setTimeout;(globalThis as {setTimeout:unknown}).setTimeout=((fn:()=>void)=>realSetTimeout(fn,0)) as never;
 try{await f.coordinator.retainLock(digest);}finally{(globalThis as {setTimeout:unknown}).setTimeout=realSetTimeout;}
 assert.equal(reads.length,4);
 assert.equal(f.coordinator.view().phase,'lock-retained');
 assert.equal(f.coordinator.view().lockWait,null);
 assert.ok(waits.includes(0)&&waits.includes(3));
});

test('a fifteen-minute wait for the peer lock (simulated clock) keeps the session alive and ends with verification',async()=>{
 const f=fixture();await accepted(f);f.deliver(f.frame('msg4').wire);
 let simulated=0,reads=0;
 f.io.readLtc=async()=>{reads++;
  if(simulated<15*60)throw Error('Native taker evidence is unavailable.');
  return '{"tip":{"height":"100"},"lock":{"inclusion":{"height":"95"}}}';};
 const realSetTimeout=globalThis.setTimeout;
 (globalThis as {setTimeout:unknown}).setTimeout=((fn:()=>void,delay:number)=>{simulated+=delay/1000;f.advance(delay/1000);return realSetTimeout(fn,0);}) as never;
 try{await f.coordinator.retainLock(f.coordinator.view().messages.find(row=>row.stage==='lock')!.digest32);}
 finally{(globalThis as {setTimeout:unknown}).setTimeout=realSetTimeout;}
 assert.ok(simulated>=15*60,'the clock advanced at least fifteen minutes');
 assert.ok(reads>40,'many reads, none fatal');
 assert.equal(f.coordinator.view().phase,'lock-retained');
 assert.equal(f.coordinator.view().lockWait,null);
});

test('a selected folder removes both file gestures but both verifications still gate funding', async t => {
 const initialWindow = Object.getOwnPropertyDescriptor(globalThis,'window');
 const initialActivation = Object.getOwnPropertyDescriptor(navigator,'userActivation');
 Object.defineProperty(globalThis,'window',{configurable:true,value:{location:{protocol:'chrome-extension:'},showDirectoryPicker:async()=>({})}});
 Object.defineProperty(navigator,'userActivation',{configurable:true,value:{isActive:true}});
 t.after(()=>{
   if(initialWindow)Object.defineProperty(globalThis,'window',initialWindow);else Reflect.deleteProperty(globalThis,'window');
   if(initialActivation)Object.defineProperty(navigator,'userActivation',initialActivation);else Reflect.deleteProperty(navigator,'userActivation');
 });
 const f=fixture();await ready(f);await f.coordinator.setBackupFolder(true);
 assert.equal(f.coordinator.view().backupFolder,'enabled');
 await f.coordinator.prepareFile();await assert.rejects(f.coordinator.prepareDeposit());
 await f.coordinator.verifyFile();await f.coordinator.prepareDeposit();await f.coordinator.prepareFile();
 await assert.rejects(f.coordinator.broadcastDeposit());await f.coordinator.verifyFile();await f.coordinator.broadcastDeposit();
 assert.equal(f.calls.save,undefined);assert.equal(f.calls.reopen,undefined);assert.equal(f.calls.verifyFile,2);
 await f.coordinator.close();assert.equal(f.coordinator.view().backupFolder,'off');
 const next=fixture();assert.equal(next.coordinator.view().backupFolder,'off');
 await ready(next);await next.coordinator.setBackupFolder(true);
 const manual=next.owner.prepareRecoveryBackupFile;
 next.owner.prepareRecoveryBackupFile=()=>manual();
 await next.coordinator.prepareFile();assert.equal(next.coordinator.view().backupFolder,'failed');
 await assert.rejects(next.coordinator.prepareDeposit());await next.coordinator.fileGesture('save');await next.coordinator.fileGesture('reopen');
 await next.coordinator.verifyFile();assert.equal(next.coordinator.view().backupFolder,'off');await next.coordinator.prepareDeposit();
 await next.coordinator.close();
});

test('a mempool deposit (evidence 503 five times) keeps polling and then progresses, without ending the session',async()=>{
 const f=fixture();await ready(f);await backup(f);await f.coordinator.prepareDeposit();await backup(f);await f.coordinator.broadcastDeposit();
 const script=['pending','pending','unreachable','pending','pending','ready'] as const,probes:string[]=[];
 f.io.probePrivacyEvidence=async txid=>{probes.push(txid);const next=script[probes.length-1];if(!next)throw Error('script exhausted');return next;};
 for(let i=0;i<5;i++){
  await f.coordinator.observeDeposit();
  const view=f.coordinator.view();
  assert.equal(view.phase,'deposit-unknown');assert.equal(view.depositWait?.attempts,i+1);
  assert.equal(f.calls.observe,undefined,'the native owner never sees a not-yet answer');
 }
 assert.ok(f.coordinator.view().lastCheckedAt,'a backend that answered not yet still counts as checked');
 await f.coordinator.observeDeposit();
 assert.equal(f.coordinator.view().phase,'deposit-observed');assert.equal(f.coordinator.view().depositWait,null);
 assert.equal(f.calls.observe,1);assert.equal(f.calls.close,undefined);
 assert.deepEqual(new Set(probes),new Set([f.coordinator.view().signedDeposit!.txid32]));
});

test('a mined deposit below ten confirmations and a throttled read keep the session waiting; only ten confirmations reach the owner',async()=>{
 const f=fixture();await ready(f);await backup(f);await f.coordinator.prepareDeposit();await backup(f);await f.coordinator.broadcastDeposit();
 const answers:unknown[]=[{state:'pending',confirmations:3},'throw-throttled',{state:'unreachable',confirmations:null},{state:'pending',confirmations:9},{state:'ready',confirmations:10}];
 f.io.probePrivacyEvidence=async()=>{const next=answers.shift();if(next==='throw-throttled')throw new TypeError('Failed to fetch: Request throttled');return next as never;};
 let ownerCalls=0;const real=(f.owner as any).observeDeposit;
 (f.owner as any).observeDeposit=async()=>{ownerCalls++;return real();};
 await f.coordinator.observeDeposit();assert.equal(f.coordinator.view().depositWait?.confirmations,3);assert.equal(ownerCalls,0);
 await f.coordinator.observeDeposit();assert.equal(f.coordinator.view().depositWait?.reason,'unreachable');assert.equal(f.coordinator.view().depositWait?.confirmations,3);
 await f.coordinator.observeDeposit();assert.equal(f.coordinator.view().phase,'deposit-unknown');
 await f.coordinator.observeDeposit();assert.equal(ownerCalls,0,'nine confirmations never reach native verification');assert.equal(f.coordinator.view().depositWait?.confirmations,9);
 assert.notEqual(f.coordinator.view().phase,'closed');assert.equal(f.calls.close,undefined);
 await f.coordinator.observeDeposit();assert.equal(ownerCalls,1);assert.equal(f.coordinator.view().phase,'deposit-observed');assert.equal(f.coordinator.view().depositWait,null);
});

test('a native refusal closes the owner, so the session ends honestly instead of pretending to wait',async()=>{
 const f=fixture();await ready(f);await backup(f);await f.coordinator.prepareDeposit();await backup(f);await f.coordinator.broadcastDeposit();
 f.io.probePrivacyEvidence=async()=>({state:'ready',confirmations:12});
 (f.owner as any).observeDeposit=async()=>{throw Object.assign(new Error('Protocol journal refused: artifact.'),{diagnosticCause:'WOW deposit confirmations insufficient'});};
 await assert.rejects(f.coordinator.observeDeposit());assert.equal(f.coordinator.view().phase,'closed');
});

test('live funded follower drops an unrelated native preview then prepares the correct release on the same owner', async () => {
 const f=fixture();await ready(f);await backup(f);await f.coordinator.prepareDeposit();await backup(f);
 await f.coordinator.broadcastDeposit();await f.coordinator.observeDeposit();
 const foreign=f.frame('foreign-release').wire, actual=f.frame('msg5').wire;
 const prepare=f.owner.prepareClaim;
 f.owner.prepareClaim=async(wire:Uint8Array)=>{if(hash(wire)===hash(foreign))throw new UnrelatedFollowerRelease();return prepare(wire);};
 f.deliver(foreign);await f.coordinator.prepareClaim(hash(foreign));
 assert.equal(f.coordinator.view().phase,'deposit-observed');assert.equal(f.calls.close,undefined);
 f.deliver(foreign);assert.equal(f.coordinator.view().messages.length,0);
 f.deliver(actual);await f.coordinator.prepareClaim(hash(actual));
 assert.equal(f.coordinator.view().phase,'claim-ready');assert.equal(f.calls.dispatchClaim,undefined);
 await f.coordinator.close();
});

test('switching windows pauses the confirmation wait and resumes without retaining the peer message twice',async()=>{
 const f=fixture();await accepted(f);f.deliver(f.frame('msg4').wire);
 const digest=f.coordinator.view().messages.find(row=>row.stage==='lock')!.digest32;
 let reads=0;
 f.io.readLtc=async()=>++reads===1?'{"tip":{"height":"100"},"lock":null}':'{"tip":{"height":"101"},"lock":{"inclusion":{"height":"95"}}}';
 const started=Promise.withResolvers<void>();
 const completed=Promise.withResolvers<void>();
 f.coordinator.subscribe(view=>{if(view.lockWait)started.resolve();if(view.phase==='lock-retained')completed.resolve();});
 const pending=f.coordinator.retainLock(digest);
 await started.promise;
 await f.coordinator.suspendForeground();await pending;
 assert.equal(f.coordinator.view().foregroundSuspended,true);
 await f.coordinator.resumeForeground();await completed.promise;
 assert.equal(reads,2);
 await f.coordinator.close();
});
