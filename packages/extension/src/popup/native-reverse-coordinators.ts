/** Separate native reverse maker/follower and requester/leader pre-handoff flows. */
import type {NativePeerCandidate,OwnedMessagingFrame,OwnedInitialActiveFollowerHandle,NativeFollowerFrame,NativeFollowerAck,OwnedLeaderFundingPreview,OwnedLeaderMessages,OwnedLeaderRecovery,OwnedSettlementHandle} from './protocol-owner';
import type {NativeMakerCachedFrame} from './native-maker-coordinator';
import {ReverseCoordinatorBase,NativeReverseRefusal,copyReverseFrame,reverseHash,reverseHex,reversePresentation,reverseRecord,reverseRefuse,reverseTime,type ReverseNativeView,type ReversePresentation,type ReverseRelayIo,type ReverseCloseable} from './native-reverse-coordinator-base';

export interface ReversePublicationLease {assertCurrent():void;close():void}
export type NativeReverseIntentFrame=Omit<NativeFollowerFrame,'tag'>&{readonly tag:'reverse-intent'};
export interface NativeReverseMakerOwner extends ReverseCloseable {
 observe():ReverseNativeView;
 transportBinding():Readonly<{offerEventId32:string|null;peerAuthor32:string|null}>;
 authorizePublication(frames:readonly NativeMakerCachedFrame[]):Promise<Readonly<ReversePublicationLease>>;
 prepareOfferOnce(recipient:string):Promise<OwnedMessagingFrame>;
 configureRecovery(maxWowFeeAtoms:string):Promise<void>;
 inspectConnect(wire:Uint8Array):NativePeerCandidate;
 answerConnectOnce(wire:Uint8Array):Promise<OwnedMessagingFrame>;
 inspectIntent(wire:Uint8Array):Readonly<{digest32:string;bidId28:string;validUntil:number}>;
 acceptIntentOnce(wire:Uint8Array):Promise<OwnedInitialActiveFollowerHandle>;
}
export interface NativeReverseLeaderContinuation extends ReverseCloseable {
 preview():Promise<OwnedLeaderFundingPreview>;
 materializeLeader():Promise<OwnedLeaderMessages>;
 inspectLeaderRecovery(wire:Uint8Array):NativePeerCandidate;
 authorizePublication(frames:readonly NativeMakerCachedFrame[]):Promise<Readonly<ReversePublicationLease>>;
 prepareLeaderRecovery(wire:Uint8Array):Promise<OwnedLeaderRecovery>;
 openExistingRecoveryCatalog():Promise<void>;enrollRecoveryCatalog():Promise<void>;
 openExistingSettlementStore():Promise<void>;enrollSettlementStore():Promise<void>;
 prepareSettlement(maxWowSweepFeeAtoms:string,relayUrls:readonly string[]):Promise<OwnedSettlementHandle>;
}
export interface NativeReverseRequesterOwner extends ReverseCloseable {
 observe():ReverseNativeView;
 transportBinding():Readonly<{offerEventId32:string|null;peerAuthor32:string|null}>;
 prepareConnectOnce():Promise<NativeFollowerFrame>;
 inspectAck(wire:Uint8Array):NativeFollowerAck;
 acceptAckOnce(wire:Uint8Array):Promise<unknown>;
 prepareIntentOnce():Promise<NativeReverseIntentFrame>;
 inspectReverseAcceptFrame(wire:Uint8Array):Readonly<{digest32:string;parentId28:string;part:0|1|2|3|4;validUntil:number}>;
 acceptReverseOnce(parentWire:Uint8Array,splits:readonly Uint8Array[]):Promise<NativeReverseLeaderContinuation>;
}
interface Candidate {readonly digest32:string;readonly validUntil:number;readonly wire:Uint8Array}
interface Intent extends Candidate {readonly bidId28:string}
interface Part extends Candidate {readonly parentId28:string;readonly part:0|1|2|3|4}
interface Group {readonly parts:Map<number,Part>;conflict:boolean}
export interface NativeReverseMakerView extends ReversePresentation {
 readonly offerExpiresAt?: number; readonly listenUntil?:number; readonly subscribedRelays?: number;
 readonly phase:string;readonly busy:boolean;readonly listening:boolean;readonly foregroundSuspended:boolean;readonly inboxLimited:boolean;readonly listenOutcome:'idle'|'listening'|'elapsed'|'closed'|'unknown'|'limit';
 readonly connects:readonly Readonly<{digest32:string;validUntil:number}>[];
 readonly intents:readonly Readonly<{digest32:string;bidId28:string;validUntil:number}>[];
 readonly deliveries:readonly Readonly<{stage:string;eventId:string;outcome:'submitted'|'unknown'}>[];
}
export interface NativeReverseRequesterView extends ReversePresentation {
 readonly phase:string;readonly busy:boolean;readonly listening:boolean;readonly foregroundSuspended:boolean;readonly inboxLimited:boolean;readonly listenOutcome:'idle'|'listening'|'elapsed'|'closed'|'unknown'|'limit';
 readonly acks:readonly Readonly<{digest32:string;validUntil:number}>[];
 readonly accepts:readonly Readonly<{parentId28:string;parts:readonly number[];state:'incomplete'|'complete-unverified'|'conflict';validUntil:number}>[];
 readonly deliveries:readonly Readonly<{stage:string;eventId:string;outcome:'submitted'|'unknown'}>[];
}
const methodsPresent=(value:unknown,names:readonly string[]):boolean=>{
 try{return Boolean(value&&typeof value==='object'&&Object.isFrozen(value)&&names.every(name=>{const field=Object.getOwnPropertyDescriptor(value,name);return field&&Object.hasOwn(field,'value')&&typeof field.value==='function';}));}catch{return false;}
};
const followerHandoffMethods=['close','materializeBid','prepareRefundOnce','prepareRecovery','prepareWowDeposit','broadcastWowDeposit'] as const;
const leaderHandoffMethods=['close','preview','materializeLeader','inspectLeaderRecovery','authorizePublication','prepareLeaderRecovery','openExistingRecoveryCatalog','enrollRecoveryCatalog','openExistingSettlementStore','enrollSettlementStore','prepareSettlement'] as const;
function input(wire:Uint8Array):Uint8Array{if(!(wire instanceof Uint8Array)||!wire.length||wire.length>72*1024)return reverseRefuse('bounds');return new Uint8Array(wire);}
function connection(raw:unknown,digest32:string,now:number):Candidate{
 const value=reverseRecord(raw,['schema','kind','digest32','validUntil']);const until=reverseTime(value.validUntil);
 if(value.schema!==1||value.kind!=='connect'||typeof value.validUntil!=='number'||value.digest32!==digest32||now>=until)return reverseRefuse('candidate');
 return {digest32,validUntil:until,wire:new Uint8Array()};
}
function intent(raw:unknown,digest32:string,now:number):Omit<Intent,'wire'>{
 const value=reverseRecord(raw,['digest32','bidId28','validUntil']),until=reverseTime(value.validUntil);
 if(typeof value.validUntil!=='number'||value.digest32!==digest32||!reverseHex(value.bidId28,28)||now>=until)return reverseRefuse('candidate');return {digest32,bidId28:value.bidId28,validUntil:until};
}
function ack(raw:unknown,digest32:string,now:number):Omit<Candidate,'wire'>{
 const value=reverseRecord(raw,['schema','kind','digest32','validUntil']),until=reverseTime(value.validUntil);
 if(value.schema!==1||value.kind!=='ack'||typeof value.validUntil!=='string'||value.digest32!==digest32||now>=until)return reverseRefuse('candidate');return {digest32,validUntil:until};
}
function part(raw:unknown,digest32:string,now:number):Omit<Part,'wire'>{
 const value=reverseRecord(raw,['digest32','parentId28','part','validUntil']),until=reverseTime(value.validUntil);
 if(typeof value.validUntil!=='number'||value.digest32!==digest32||!reverseHex(value.parentId28,28)||!Number.isInteger(value.part)||Number(value.part)<0||Number(value.part)>4||now>=until)return reverseRefuse('candidate');
 return {digest32,parentId28:value.parentId28,part:value.part as Part['part'],validUntil:until};
}

/** Produces only the native reverse follower handoff. Incoming frames remain candidates. */
export class NativeReverseMakerCoordinator extends ReverseCoordinatorBase<OwnedInitialActiveFollowerHandle>{
 #acceptedIntent:Readonly<{id28:string;frameDigest32:string}>|undefined;
 readonly #owner:NativeReverseMakerOwner;readonly #connects=new Map<string,Candidate>();readonly #intents=new Map<string,Intent>();#bytes=0;#inspections=0;#ingressBytes=0;
 constructor(owner:NativeReverseMakerOwner,io:ReverseRelayIo){
  if(!methodsPresent(owner,['observe','transportBinding','authorizePublication','prepareOfferOnce','configureRecovery','inspectConnect','answerConnectOnce','inspectIntent','acceptIntentOnce','close']))throw new NativeReverseRefusal('owner');
  super(owner,io,reversePresentation(owner.observe(),'reverse-maker-follower-v1','follower'));this.#owner=owner;
 }
 view():NativeReverseMakerView{return Object.freeze({...(this.offerExpiresAt?{offerExpiresAt:this.offerExpiresAt}:{}),...(this.listening&&this.listenUntil?{listenUntil:this.listenUntil}:{}),subscribedRelays:this.listening?this.subscribedRelays:0,...this.presentation,phase:this.phase,busy:this.busy,listening:this.listening,foregroundSuspended:this.suspended,inboxLimited:this.inboxLimited,listenOutcome:this.listenOutcome,
  connects:Object.freeze([...this.#connects.values()].map(({digest32,validUntil})=>Object.freeze({digest32,validUntil}))),
  intents:Object.freeze([...this.#intents.values()].map(({digest32,bidId28,validUntil})=>Object.freeze({digest32,bidId28,validUntil}))),deliveries:Object.freeze([...this.deliveries.values()])});}
 /** Read back the exact owner-produced, submitted public offer, without exposing its wire. */
 async publicSubmittedOffer():Promise<import('./protocol-owner').NativeReverseOffer>{
  this.check();if(this.busy||this.receiving||this.emitting)return reverseRefuse('busy');
  const saved=this.frames.get('offer'),delivery=this.deliveries.get('offer');
  if(!saved||!delivery||delivery.outcome!=='submitted'||delivery.eventId!==saved.eventId||this.check()>=Math.min(saved.expires,saved.semanticDeadline))return reverseRefuse('phase');
  const wire=new Uint8Array(saved.wire),digest=reverseHash(wire);
  try{const {inspectNativeReverseOffer}=await import('./protocol-owner'),offer=await inspectNativeReverseOffer(wire);this.check();
   if(this.busy||this.receiving||this.emitting||this.frames.get('offer')!==saved||this.deliveries.get('offer')!==delivery
     ||this.check()>=Math.min(saved.expires,saved.semanticDeadline)||reverseHash(wire)!==digest||reverseHash(saved.wire)!==digest||offer.digest32!==digest||offer.eventId32!==saved.eventId)return reverseRefuse('owner');
   return offer;
  }finally{wire.fill(0);}
 }
 prepareOffer(recipient:string):Promise<void>{this.require('local');if(typeof recipient!=='string'||!/^[0-9a-f]{66}$/.test(recipient))return Promise.reject(new NativeReverseRefusal('bounds'));
  return this.run(async()=>{const frame=await this.#owner.prepareOfferOnce(recipient);try{this.check();this.cache('offer',copyReverseFrame(frame,'offer',this.check()));this.offerExpiresAt=Math.min(frame.semanticDeadline,frame.transportExpiresAt);this.phase='offer-prepared';}finally{frame.wire.fill(0);}});}
 publishOffer():Promise<void>{this.require('offer-prepared','awaiting-connect');return this.publishFrame('offer','awaiting-connect');}
 override listen():void{this.require('awaiting-connect','awaiting-intent');super.listen();}
 readonly #rejected=new Set<string>();
 #inspectionPhase='';
 protected override beginListen(limited:boolean):void{
  // Only an explicit listen after stopping an exhausted subscription can
  // rearm it. Discard the incomplete candidate set and inspect again.
  if(limited)this.clearCandidates();
  this.#inspections=0;this.#ingressBytes=0;
 }
 protected override receiveFrame(raw:Uint8Array):void{
  if(!['awaiting-connect','awaiting-intent'].includes(this.phase))return;
  if(!(raw instanceof Uint8Array)||!raw.length||raw.length>72*1024)return;
  if(this.#inspectionPhase!==this.phase){
   this.#inspectionPhase=this.phase;this.#rejected.clear();this.#inspections=0;this.#ingressBytes=0;
  }
  const digest32=reverseHash(raw);
  if(this.#rejected.has(digest32)||this.#connects.has(digest32)||this.#intents.has(digest32))return;
  if(this.#inspections>=128||this.#ingressBytes+raw.length>4*1024*1024){this.markLimited();return;}
  this.#inspections++;this.#ingressBytes+=raw.length;
  const wire=input(raw);let retained=false;
  try{const now=this.check();
   if(this.phase==='awaiting-connect'){const row=connection(this.#owner.inspectConnect(wire),digest32,now);this.check();if(reverseHash(wire)!==digest32)return reverseRefuse('candidate');
    if(!this.#connects.has(digest32)){if(this.#connects.size>=8||this.#bytes+wire.length>1024*1024){this.markLimited();return;}this.#connects.set(digest32,{...row,wire});this.#bytes+=wire.length;retained=true;}}
   else{const row=intent(this.#owner.inspectIntent(wire),digest32,now);this.check();if(reverseHash(wire)!==digest32)return reverseRefuse('candidate');
    if(!this.#intents.has(digest32)){if(this.#intents.size>=8||this.#bytes+wire.length>1024*1024){this.markLimited();return;}this.#intents.set(digest32,{...row,wire});this.#bytes+=wire.length;retained=true;}}
  }catch(error){
   // Keep a bounded digest cache so relay history replay does not immediately
   // consume the next listen. Never retain invalid wire data.
   if(this.#rejected.size>=256)this.#rejected.delete(this.#rejected.values().next().value!);
   this.#rejected.add(digest32);throw error;
  }finally{if(!retained)wire.fill(0);}
 }
 answerConnect(digest32:string):Promise<void>{this.require('awaiting-connect');if(this.inboxLimited)return Promise.reject(new NativeReverseRefusal('bounds'));const row=this.#connects.get(digest32);if(!row)return Promise.reject(new NativeReverseRefusal('candidate'));
  return this.run(async()=>{const wire=new Uint8Array(row.wire);try{connection(this.#owner.inspectConnect(wire),digest32,this.check());if(reverseHash(wire)!==digest32)return reverseRefuse('candidate');const frame=await this.#owner.answerConnectOnce(wire);
   try{this.check();this.cache('ack',copyReverseFrame(frame,'ack',this.check()));this.phase='ack-prepared';}finally{frame.wire.fill(0);}}finally{wire.fill(0);}});}
 publishAck():Promise<void>{this.require('ack-prepared','awaiting-intent');return this.publishFrame('ack','awaiting-intent');}
 acceptIntent(digest32:string):Promise<void>{this.require('awaiting-intent');if(this.inboxLimited)return Promise.reject(new NativeReverseRefusal('bounds'));const row=this.#intents.get(digest32);if(!row)return Promise.reject(new NativeReverseRefusal('candidate'));
  return this.run(async()=>{const wire=new Uint8Array(row.wire);try{const checked=intent(this.#owner.inspectIntent(wire),digest32,this.check());if(checked.bidId28!==row.bidId28||reverseHash(wire)!==digest32)return reverseRefuse('candidate');
   await this.retainHandoff(()=>this.#owner.acceptIntentOnce(wire),value=>methodsPresent(value,followerHandoffMethods));
   if(reverseHash(wire)!==digest32)return reverseRefuse('candidate');this.#acceptedIntent=Object.freeze({id28:checked.bidId28,frameDigest32:digest32});}finally{wire.fill(0);}});}
 publicAcceptedIntent():Readonly<{id28:string;frameDigest32:string}>|null{
  this.check();if(this.busy||this.receiving||this.emitting)return reverseRefuse('busy');return this.#acceptedIntent??null;
 }
 protected override clearCandidates():void{for(const row of this.#connects.values())row.wire.fill(0);for(const row of this.#intents.values())row.wire.fill(0);this.#connects.clear();this.#intents.clear();this.#bytes=0;}
}

/** Produces only the native reverse leader continuation after explicit full acceptance. */
export class NativeReverseRequesterCoordinator extends ReverseCoordinatorBase<NativeReverseLeaderContinuation>{
 #publicIntent:Readonly<{id28:string;eventId32:string;frameDigest32:string}>|undefined;
 readonly #owner:NativeReverseRequesterOwner;readonly #acks=new Map<string,Candidate>();readonly #groups=new Map<string,Group>();#bytes=0;#parts=0;#inspections=0;#ingressBytes=0;
 constructor(owner:NativeReverseRequesterOwner,io:ReverseRelayIo){
  if(!methodsPresent(owner,['observe','transportBinding','prepareConnectOnce','inspectAck','acceptAckOnce','prepareIntentOnce','inspectReverseAcceptFrame','acceptReverseOnce','close']))throw new NativeReverseRefusal('owner');
  super(owner,io,reversePresentation(owner.observe(),'reverse-requester-leader-v1','leader'));this.#owner=owner;
 }
 view():NativeReverseRequesterView{return Object.freeze({...this.presentation,phase:this.phase,busy:this.busy,listening:this.listening,foregroundSuspended:this.suspended,inboxLimited:this.inboxLimited,listenOutcome:this.listenOutcome,
  acks:Object.freeze([...this.#acks.values()].map(({digest32,validUntil})=>Object.freeze({digest32,validUntil}))),
  accepts:Object.freeze([...this.#groups].map(([parentId28,group])=>Object.freeze({parentId28,parts:Object.freeze([...group.parts.keys()].sort((a,b)=>a-b)),state:group.conflict?'conflict' as const:group.parts.size===5?'complete-unverified' as const:'incomplete' as const,validUntil:Math.min(...[...group.parts.values()].map(v=>v.validUntil))}))),deliveries:Object.freeze([...this.deliveries.values()])});}
 prepareConnect():Promise<void>{this.require('local');return this.run(async()=>{const frame=await this.#owner.prepareConnectOnce();try{this.check();this.cache('connect',copyReverseFrame(frame,'connect',this.check()));this.phase='connect-prepared';}finally{frame.wire.fill(0);}});}
 publishConnect():Promise<void>{this.require('connect-prepared','awaiting-ack');return this.publishFrame('connect','awaiting-ack');}
 override listen():void{this.require('awaiting-ack','awaiting-accept');super.listen();}
 protected override receiveFrame(raw:Uint8Array):void{
  if(!['awaiting-ack','awaiting-accept'].includes(this.phase))return;
  if(!(raw instanceof Uint8Array)||!raw.length||raw.length>72*1024)return;if(this.#inspections>=128||this.#ingressBytes+raw.length>4*1024*1024){this.markLimited();return;}this.#inspections++;this.#ingressBytes+=raw.length;const wire=input(raw);let retained=false;
  try{const digest32=reverseHash(wire),now=this.check();
   if(this.phase==='awaiting-ack'){const row=ack(this.#owner.inspectAck(wire),digest32,now);this.check();if(reverseHash(wire)!==digest32)return reverseRefuse('candidate');
    if(!this.#acks.has(digest32)){if(this.#acks.size>=8||this.#bytes+wire.length>1536*1024){this.markLimited();return;}this.#acks.set(digest32,{...row,wire});this.#bytes+=wire.length;retained=true;}}
   else{const row=part(this.#owner.inspectReverseAcceptFrame(wire),digest32,now);this.check();if(reverseHash(wire)!==digest32)return reverseRefuse('candidate');
    const group=this.#groups.get(row.parentId28),existing=group?.parts.get(row.part);if(existing){if(existing.digest32!==digest32)group!.conflict=true;return;}
    if((!group&&this.#groups.size>=4)||this.#parts>=20||this.#bytes+wire.length>1536*1024){this.markLimited();return;}
    const target=group??{parts:new Map<number,Part>(),conflict:false};target.parts.set(row.part,{...row,wire});this.#groups.set(row.parentId28,target);this.#parts++;this.#bytes+=wire.length;retained=true;}
  }finally{if(!retained)wire.fill(0);}
 }
 acceptAck(digest32:string):Promise<void>{this.require('awaiting-ack');if(this.inboxLimited)return Promise.reject(new NativeReverseRefusal('bounds'));const row=this.#acks.get(digest32);if(!row)return Promise.reject(new NativeReverseRefusal('candidate'));
  return this.run(async()=>{const wire=new Uint8Array(row.wire);try{ack(this.#owner.inspectAck(wire),digest32,this.check());if(reverseHash(wire)!==digest32)return reverseRefuse('candidate');await this.#owner.acceptAckOnce(wire);this.check();this.phase='ack-accepted';}finally{wire.fill(0);}});}
 prepareIntent():Promise<void>{this.require('ack-accepted');return this.run(async()=>{const frame=await this.#owner.prepareIntentOnce();try{this.check();this.cache('intent',copyReverseFrame(frame,'reverse-intent',this.check()));
  this.#publicIntent=Object.freeze({id28:frame.id,eventId32:frame.eventId,frameDigest32:reverseHash(frame.wire)});this.phase='intent-prepared';}finally{frame.wire.fill(0);}});}
 publicSubmittedIntent():Readonly<{id28:string;eventId32:string;frameDigest32:string}>|null{
  this.check();if(this.busy||this.receiving||this.emitting)return reverseRefuse('busy');const intent=this.#publicIntent,delivery=this.deliveries.get('intent');
  return intent&&delivery?.outcome==='submitted'&&delivery.eventId===intent.eventId32?intent:null;
 }
 publishIntent():Promise<void>{this.require('intent-prepared','awaiting-accept');return this.publishFrame('intent','awaiting-accept');}
 acceptReverse(parentId28:string):Promise<void>{this.require('awaiting-accept');if(this.inboxLimited)return Promise.reject(new NativeReverseRefusal('bounds'));const group=this.#groups.get(parentId28);if(!group||group.conflict||group.parts.size!==5)return Promise.reject(new NativeReverseRefusal('candidate'));
  return this.run(async()=>{const copies=[0,1,2,3,4].map(index=>new Uint8Array(group.parts.get(index)!.wire));try{
   for(let index=0;index<copies.length;index++){const row=part(this.#owner.inspectReverseAcceptFrame(copies[index]!),reverseHash(copies[index]!),this.check());
    if(row.parentId28!==parentId28||row.part!==index||row.digest32!==group.parts.get(index)!.digest32)return reverseRefuse('candidate');}
   await this.retainHandoff(()=>this.#owner.acceptReverseOnce(copies[0]!,Object.freeze(copies.slice(1))),value=>methodsPresent(value,leaderHandoffMethods));
  }finally{for(const wire of copies)wire.fill(0);}},true,true);}
 protected override clearCandidates():void{for(const row of this.#acks.values())row.wire.fill(0);for(const group of this.#groups.values())for(const row of group.parts.values())row.wire.fill(0);this.#acks.clear();this.#groups.clear();this.#bytes=0;this.#parts=0;}
}
