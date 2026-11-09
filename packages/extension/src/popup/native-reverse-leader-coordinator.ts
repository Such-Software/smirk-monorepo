/** Continue an authenticated reverse requester with its genuine native leader owner. */
import type {OwnedSettlementHandle} from './protocol-owner';
import type {NativeReverseLeaderContinuation} from './native-reverse-coordinators';
import {ReverseCoordinatorBase,NativeReverseRefusal,reverseHash,reverseHex,reverseRefuse,type ReversePresentation,type ReverseRelayIo} from './native-reverse-coordinator-base';

export interface NativeReverseLeaderView extends ReversePresentation {
 readonly phase:string;readonly busy:boolean;readonly listening:boolean;readonly foregroundSuspended:boolean;readonly inboxLimited:boolean;
 readonly replies:readonly Readonly<{digest32:string;validUntil:number}>[];
 readonly deliveries:readonly Readonly<{stage:string;eventId:string;outcome:'submitted'|'unknown'}>[];
 readonly recoveryCatalogEnrolled:boolean;readonly settlementStoreEnrolled:boolean;
}

export class NativeReverseLeaderCoordinator extends ReverseCoordinatorBase<OwnedSettlementHandle>{
 readonly #owner:NativeReverseLeaderContinuation;readonly #relays:readonly string[];
 readonly #replies=new Map<string,{wire:Uint8Array;validUntil:number}>();#replyBytes=0;#inspections=0;#ingressBytes=0;#catalog=false;#store=false;
 constructor(owner:NativeReverseLeaderContinuation,io:ReverseRelayIo,presentation:ReversePresentation,relays:readonly string[]){
  if(!owner||!Object.isFrozen(owner)||['preview','materializeLeader','inspectLeaderRecovery','authorizePublication','prepareLeaderRecovery','openExistingRecoveryCatalog','enrollRecoveryCatalog','openExistingSettlementStore','enrollSettlementStore','prepareSettlement','close'].some(name=>{
   const field=Object.getOwnPropertyDescriptor(owner,name);return !field||!Object.hasOwn(field,'value')||typeof field.value!=='function';
  }))throw new NativeReverseRefusal('owner');
  super(owner,io,presentation);this.#owner=owner;this.#relays=Object.freeze([...relays]);this.phase='leader-prepared';
 }
 view():NativeReverseLeaderView{return Object.freeze({...this.presentation,phase:this.phase,busy:this.busy,listening:this.listening,foregroundSuspended:this.suspended,inboxLimited:this.inboxLimited,
  replies:Object.freeze([...this.#replies].map(([digest32,row])=>Object.freeze({digest32,validUntil:row.validUntil}))),deliveries:Object.freeze([...this.deliveries.values()]),
  recoveryCatalogEnrolled:this.#catalog,settlementStoreEnrolled:this.#store});}
 openExistingRecoveryCatalog():Promise<void>{return this.catalog(false);}
 enrollRecoveryCatalog():Promise<void>{return this.catalog(true);}
 private catalog(enroll:boolean):Promise<void>{this.require('leader-prepared','accept-prepared','awaiting-msg3');if(this.#catalog)return Promise.reject(new NativeReverseRefusal('phase'));
  return this.run(async()=>{if(enroll)await this.#owner.enrollRecoveryCatalog();else await this.#owner.openExistingRecoveryCatalog();this.check();this.#catalog=true;});}
 materializeLeader():Promise<void>{this.require('leader-prepared');return this.run(async()=>{
  const result=await this.#owner.materializeLeader();try{this.check();if(result.schema!==1||result.tag!=='leader-committed'||result.fundingReady!==false||!Array.isArray(result.envelopes)||result.envelopes.length!==5)return reverseRefuse('operation');
   for(let i=0;i<result.envelopes.length;i++){const frame=result.envelopes[i]!,now=this.check();
    if(!(frame.wire instanceof Uint8Array)||!frame.wire.length||frame.wire.length>72*1024||!reverseHex(frame.eventId,32)||!reverseHex(frame.id,28)
     ||![frame.expires,frame.validUntil,result.validUntil].every(value=>Number.isSafeInteger(value)&&value>now))return reverseRefuse('bounds');
    this.cache(`accept:${i}`,Object.freeze({wire:new Uint8Array(frame.wire),eventId:frame.eventId,expires:frame.expires,semanticDeadline:Math.min(frame.validUntil,result.validUntil)}));
   }this.phase='accept-prepared';
  }finally{for(const frame of result.envelopes??[])if(frame.wire instanceof Uint8Array)frame.wire.fill(0);}});}
 publishAccept():Promise<void>{this.require('accept-prepared','awaiting-msg3');return this.run(async()=>{
  const frames=[0,1,2,3,4].map(index=>this.frames.get(`accept:${index}`)??reverseRefuse('phase'));
  for(const frame of frames)if(this.check()>=Math.min(frame.expires,frame.semanticDeadline))return reverseRefuse('bounds');
  const copies=frames.map(frame=>Object.freeze({...frame,wire:new Uint8Array(frame.wire)})),hashes=copies.map(frame=>reverseHash(frame.wire));
  try{const results=await this.io.publish(copies);this.check();if(results.length!==copies.length||results.some((row,i)=>row.eventId!==copies[i]!.eventId||!['submitted','unknown'].includes(row.outcome)||reverseHash(copies[i]!.wire)!==hashes[i]))return reverseRefuse('operation');
   for(const row of results)this.deliveries.set(row.eventId,Object.freeze({stage:'accept',eventId:row.eventId,outcome:row.outcome}));this.phase='awaiting-msg3';
  }finally{for(const frame of copies)frame.wire.fill(0);}},false);}
 override listen():void{this.require('awaiting-msg3');super.listen();}
 protected override receiveFrame(wire:Uint8Array):void{
  if(this.phase!=='awaiting-msg3'||this.inboxLimited||!(wire instanceof Uint8Array)||!wire.length||wire.length>72*1024)return;
  if(this.#inspections>=128||this.#ingressBytes+wire.length>4*1024*1024){this.markLimited();return;}this.#inspections++;this.#ingressBytes+=wire.length;const digest32=reverseHash(wire);if(this.#replies.has(digest32))return;
  const candidate=this.#owner.inspectLeaderRecovery(wire),now=this.check();
  if(candidate.schema!==1||candidate.kind!=='msg3'||candidate.digest32!==digest32||!Number.isSafeInteger(candidate.validUntil)||now>=candidate.validUntil||reverseHash(wire)!==digest32)return;
  if(this.#replies.size>=8||this.#replyBytes+wire.length>1024*1024){this.markLimited();return;}
  this.#replies.set(digest32,{wire:new Uint8Array(wire),validUntil:candidate.validUntil});this.#replyBytes+=wire.length;
 }
 prepareRecovery(digest32:string):Promise<void>{this.require('awaiting-msg3');if(this.inboxLimited||!this.#catalog)return Promise.reject(new NativeReverseRefusal('phase'));
  const row=this.#replies.get(digest32);if(!row||reverseHash(row.wire)!==digest32)return Promise.reject(new NativeReverseRefusal('candidate'));
  return this.run(async()=>{const copy=new Uint8Array(row.wire);try{const checked=this.#owner.inspectLeaderRecovery(copy),now=this.check();
   if(checked.schema!==1||checked.kind!=='msg3'||checked.digest32!==digest32||checked.validUntil!==row.validUntil||now>=checked.validUntil||reverseHash(copy)!==digest32)return reverseRefuse('candidate');
   const result=await this.#owner.prepareLeaderRecovery(copy);this.check();
   if(reverseHash(copy)!==digest32||result.schema!==1||result.tag!=='leader-recovery-prepared'||result.fundingReady!==false)return reverseRefuse('operation');this.phase='recovery-prepared';
  }finally{copy.fill(0);}});}
 openExistingSettlementStore():Promise<void>{return this.store(false);}
 enrollSettlementStore():Promise<void>{return this.store(true);}
 private store(enroll:boolean):Promise<void>{this.require('recovery-prepared');if(this.#store)return Promise.reject(new NativeReverseRefusal('phase'));
  return this.run(async()=>{if(enroll)await this.#owner.enrollSettlementStore();else await this.#owner.openExistingSettlementStore();this.check();this.#store=true;});}
 prepareSettlement(maxWowSweepFeeAtoms:string):Promise<void>{this.require('recovery-prepared');if(!this.#catalog||!this.#store||!/^[1-9][0-9]{0,19}$/.test(maxWowSweepFeeAtoms)||BigInt(maxWowSweepFeeAtoms)>0xffffffffffffffffn)return Promise.reject(new NativeReverseRefusal('phase'));
  return this.run(()=>this.retainHandoff(()=>this.#owner.prepareSettlement(maxWowSweepFeeAtoms,this.#relays),value=>Boolean(value&&Object.isFrozen(value)&&typeof Object.getOwnPropertyDescriptor(value,'close')?.value==='function')));}
 protected override clearCandidates():void{for(const row of this.#replies.values())row.wire.fill(0);this.#replies.clear();this.#replyBytes=0;}
}
