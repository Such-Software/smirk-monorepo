import {makerOfferListenUntil} from './native-maker-relay';
import {nativeChainPair,type NativeChainPair,type NativePairDirection,type NativePrivacyAsset,type NativeUtxoAsset} from '@smirk/core';
import {consumeReversePreentryCancel} from './native-reverse-preentry-cancel';
/** Shared lifetime and bounded relay mechanics. No relay callback performs a native transition. */
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import type {NativeMakerCachedFrame} from './native-maker-coordinator';
import type {NativeMakerRelayDelivery,NativeMakerRelayListener} from './native-maker-relay';

export interface ReverseRelayIo {
 readonly signal:AbortSignal;
 assertCurrent():number;
 publish(frames:readonly NativeMakerCachedFrame[]):Promise<readonly NativeMakerRelayDelivery[]>;
 listen(receive:(wire:Uint8Array)=>void,onSubscriptions?:(count:number)=>void,until?:number):NativeMakerRelayListener;
 subscribeForegroundSuspension(listener:()=>void):()=>void;
 suspendForeground():Promise<void>;
 resumeForeground():void;
 close():Promise<void>;
}
export interface ReverseCloseable {close():Promise<void>}
export type ReverseCause='owner'|'closed'|'phase'|'busy'|'candidate'|'bounds'|'foreground'|'canceled'|'operation'|'retirement';
export class NativeReverseRefusal extends Error {constructor(readonly cause:ReverseCause){super(`Native reverse swap refused: ${cause}.`);}}
export const reverseRefuse=(cause:ReverseCause):never=>{throw new NativeReverseRefusal(cause);};
export const reverseHash=(wire:Uint8Array)=>bytesToHex(sha256(wire));
export const reverseHex=(v:unknown,bytes:number):v is string=>typeof v==='string'&&new RegExp(`^[0-9a-f]{${bytes*2}}$`).test(v);
export function reverseTime(value:unknown):number{
 const n=typeof value==='number'?value:typeof value==='string'&&/^[1-9][0-9]{0,15}$/.test(value)?Number(value):NaN;
 if(!Number.isSafeInteger(n)||n<=0)return reverseRefuse('bounds');return n;
}
export function reverseRecord(value:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return reverseRefuse('candidate');
 const fields=Object.getOwnPropertyDescriptors(value);if(Reflect.ownKeys(fields).length!==keys.length||keys.some(k=>!fields[k]||!Object.hasOwn(fields[k]!,'value')))return reverseRefuse('candidate');
 return Object.fromEntries(keys.map(k=>[k,fields[k]!.value]));
}
export interface ReverseAmounts {readonly ltcAtoms:string;readonly wowAtoms:string}
export interface ReverseOfferAmounts {readonly coinFrom:'6'|'9';readonly coinTo:'2'|'3';readonly amountFrom:string;readonly amountTo:string}
export interface ReverseNativeView {
 readonly schema:1;readonly origin:'reverse-maker-follower-v1'|'reverse-requester-leader-v1';readonly direction:Extract<NativePairDirection,`${NativePrivacyAsset}-for-${NativeUtxoAsset}`>;readonly protocolRole:'follower'|'leader';
 readonly economicAmounts:ReverseAmounts;readonly offerAmounts:ReverseOfferAmounts;readonly phase:string;readonly validUntil:number;
}
export interface ReversePresentation {readonly economicAmounts:ReverseAmounts;readonly offerAmounts:ReverseOfferAmounts;readonly tradeDeadline:number}
/** Native display data is copied and checked; it does not create an owner or approve a trade. */
export function reversePresentation(value:ReverseNativeView,origin:ReverseNativeView['origin'],role:ReverseNativeView['protocolRole']):ReversePresentation{
 const row=reverseRecord(value,['schema','origin','direction','protocolRole','economicAmounts','offerAmounts','phase','validUntil']);
 const economic=reverseRecord(row.economicAmounts,['ltcAtoms','wowAtoms']),offer=reverseRecord(row.offerAmounts,['coinFrom','coinTo','amountFrom','amountTo']);
 let pair:Readonly<NativeChainPair>;try{const selected=nativeChainPair(offer.coinFrom,offer.coinTo);if(selected.utxoFirst)return reverseRefuse('owner');pair=selected.pair;}catch{return reverseRefuse('owner');}
 const amount=(v:unknown):v is string=>typeof v==='string'&&/^[1-9][0-9]{0,19}$/.test(v)&&BigInt(v)<=0xffffffffffffffffn;
 if(row.schema!==1||row.origin!==origin||row.direction!==`${pair.privacy}-for-${pair.utxo}`||row.protocolRole!==role||typeof row.phase!=='string'||!row.phase||row.phase.length>64
   ||typeof row.validUntil!=='number'||!amount(economic.ltcAtoms)||!amount(economic.wowAtoms)||offer.coinFrom!==pair.privacyCoinId||offer.coinTo!==pair.utxoCoinId||offer.amountFrom!==economic.wowAtoms||offer.amountTo!==economic.ltcAtoms)return reverseRefuse('owner');
 return Object.freeze({economicAmounts:Object.freeze({ltcAtoms:economic.ltcAtoms,wowAtoms:economic.wowAtoms}),offerAmounts:Object.freeze({coinFrom:pair.privacyCoinId,coinTo:pair.utxoCoinId,amountFrom:economic.wowAtoms,amountTo:economic.ltcAtoms}),tradeDeadline:reverseTime(row.validUntil)});
}
export function copyReverseFrame(input:unknown,tag:string,now:number):NativeMakerCachedFrame{
 if(!input||typeof input!=='object')return reverseRefuse('bounds');
 const fields=Object.getOwnPropertyDescriptors(input),get=(key:string)=>{const v=fields[key];if(!v||!Object.hasOwn(v,'value'))return reverseRefuse('bounds');return v.value;};
 if(get('schema')!==1||get('tag')!==tag||get('fundingReady')!==false)return reverseRefuse('bounds');
 if(tag==='offer'||tag==='ack'){if(get('responderRetained')!==(tag==='ack')||typeof get('transportExpiresAt')!=='number'||typeof get('semanticDeadline')!=='number'||typeof get('validUntil')!=='number')return reverseRefuse('bounds');}
 else if(typeof get('sent')!=='string'||typeof get('expires')!=='string'||typeof get('validUntil')!=='string'||!reverseHex(get('id'),28))return reverseRefuse('bounds');
 const wire=get('wire'),eventId=get('eventId');if(!(wire instanceof Uint8Array)||!wire.length||wire.length>72*1024||!reverseHex(eventId,32))return reverseRefuse('bounds');
 const expires=reverseTime(fields.transportExpiresAt?.value??get('expires'));
 const deadline=reverseTime(fields.semanticDeadline?.value??get('validUntil'));
 const validUntil=reverseTime(get('validUntil'));if(now>=expires||now>=deadline||now>=validUntil)return reverseRefuse('bounds');
 return Object.freeze({wire:new Uint8Array(wire),eventId,expires,semanticDeadline:Math.min(deadline,validUntil)});
}
export abstract class ReverseCoordinatorBase<H extends ReverseCloseable>{
 protected readonly io:ReverseRelayIo;protected readonly presentation:ReversePresentation;
 protected busy=false;protected receiving=false;protected emitting=false;protected suspended=false;protected phase='local';
 protected handoff:H|undefined;protected readonly frames=new Map<string,NativeMakerCachedFrame>();
 protected readonly deliveries=new Map<string,Readonly<{stage:string;eventId:string;outcome:'submitted'|'unknown'}>>();
 readonly #owner:ReverseCloseable;readonly #listeners=new Set<()=>void>();readonly #jobs=new Set<Promise<void>>();readonly #retirements=new Set<Promise<void>>();
 readonly #queued:Uint8Array[]=[];#queuedBytes=0;
 protected subscribedRelays=0;
 protected listenUntil:number|undefined;
 protected offerExpiresAt:number|undefined;
 #listener:NativeMakerRelayListener|undefined;#acquiring=false;#cleanupFailed=false;#inboxLimited=false;#listenOutcome:'idle'|'listening'|'elapsed'|'closed'|'unknown'|'limit'='idle';#closing:Promise<void>|undefined;#suspension:Promise<void>|undefined;#lastNow=0;
 readonly #removeForeground:()=>void;readonly #abort=()=>{void this.close().catch(()=>{});};
 protected constructor(owner:ReverseCloseable,io:ReverseRelayIo,presentation:ReversePresentation){
  if(!owner||typeof owner.close!=='function'||!io||!(io.signal instanceof AbortSignal)||['assertCurrent','publish','listen','subscribeForegroundSuspension','suspendForeground','resumeForeground','close'].some(name=>typeof (io as unknown as Record<string,unknown>)[name]!=='function'))throw new NativeReverseRefusal('owner');
  if(io.signal.aborted)throw new NativeReverseRefusal('closed');
  this.#owner=owner;this.io=io;this.presentation=presentation;
  this.#removeForeground=io.subscribeForegroundSuspension(()=>{void this.suspendForeground().catch(()=>{void this.close().catch(()=>{});});});
  io.signal.addEventListener('abort',this.#abort,{once:true});
  if(io.signal.aborted){io.signal.removeEventListener('abort',this.#abort);this.#removeForeground();throw new NativeReverseRefusal('closed');}
 }
 protected check():number{
  if(this.#closing||this.io.signal.aborted)return reverseRefuse('closed');if(this.suspended)return reverseRefuse('foreground');
  const now=this.io.assertCurrent();if(this.#closing||this.io.signal.aborted||!Number.isSafeInteger(now)||now<0||now<this.#lastNow||now>=this.presentation.tradeDeadline)return reverseRefuse('closed');
  this.#lastNow=now;return now;
 }
 protected require(...phases:string[]):void{this.check();if(!phases.includes(this.phase))reverseRefuse('phase');}
 protected emit():void{if(this.emitting)return;this.emitting=true;try{for(const listener of this.#listeners)try{listener();}catch{/* Observers do not own outcomes. */}}finally{this.emitting=false;}}
 subscribe(listener:()=>void):()=>void{this.check();this.#listeners.add(listener);return()=>this.#listeners.delete(listener);}
 protected track<T>(job:Promise<T>):Promise<T>{const terminal=job.then(()=>{},()=>{});this.#jobs.add(terminal);void terminal.then(()=>this.#jobs.delete(terminal));return job;}
 protected run(work:()=>Promise<void>,producer=true,allowGraphCancel=false):Promise<void>{
  this.check();if(this.busy||this.receiving||this.emitting||this.#acquiring)return Promise.reject(new NativeReverseRefusal('busy'));this.busy=true;
  const pending=Promise.resolve().then(()=>{this.check();return work();}).then(()=>{this.check();}).catch(error=>{if(allowGraphCancel&&consumeReversePreentryCancel(error))throw new NativeReverseRefusal('canceled');if(producer)void this.close().catch(()=>{});throw error;}).finally(()=>{this.busy=false;this.emit();this.#drain();}).then(()=>{this.check();});
  this.track(pending);this.emit();return pending;
 }
 protected cache(stage:string,frame:NativeMakerCachedFrame):void{if(this.frames.has(stage))return reverseRefuse('phase');this.frames.set(stage,frame);}
 protected publishFrame(stage:string,next:string):Promise<void>{
  return this.run(async()=>{const saved=this.frames.get(stage);if(!saved)return reverseRefuse('phase');const now=this.check();if(now>=saved.expires||now>=saved.semanticDeadline)return reverseRefuse('bounds');
   const wire=new Uint8Array(saved.wire),original=reverseHash(wire);try{const results=await this.io.publish([Object.freeze({...saved,wire})]);this.check();
    if(reverseHash(wire)!==original||results.length!==1||results[0]?.eventId!==saved.eventId||!['submitted','unknown'].includes(results[0].outcome))return reverseRefuse('operation');
    this.deliveries.set(stage,Object.freeze({stage,eventId:saved.eventId,outcome:results[0].outcome}));this.phase=next;
   }finally{wire.fill(0);}},false);
 }
 protected receiveFrame(_wire:Uint8Array):void{reverseRefuse('phase');}
 protected beginListen(limited:boolean):void{if(limited)return reverseRefuse('bounds');}
 listen():void{
  this.check();if(this.busy||this.receiving||this.emitting||this.#listener||this.#acquiring)return reverseRefuse('busy');
  const until=this.phase==='awaiting-connect'?makerOfferListenUntil(this.offerExpiresAt,this.check()):undefined;
  this.beginListen(this.#inboxLimited);this.#inboxLimited=false;
  this.#acquiring=true;let done!:()=>void;const acquisition=new Promise<void>(yes=>{done=yes;});this.track(acquisition);let listener:NativeMakerRelayListener|undefined;
  this.subscribedRelays=0;
  try{listener=this.io.listen(wire=>{
    if((listener&&listener!==this.#listener)||this.suspended||this.#closing||this.#inboxLimited||!(wire instanceof Uint8Array)||!wire.length||wire.length>72*1024)return;
    if(this.busy||this.receiving||this.emitting||this.#acquiring){
     if(this.#queued.some(row=>row.length===wire.length&&row.every((byte,index)=>byte===wire[index])))return;
     if(this.#queued.length<16&&this.#queuedBytes+wire.length<=1024*1024){const copy=new Uint8Array(wire);this.#queued.push(copy);this.#queuedBytes+=copy.length;}else this.markLimited();return;}
    this.#deliver(wire);this.#drain();},count=>{if(listener&&this.#listener===listener){this.subscribedRelays=count;this.emit();}},until);
   this.listenUntil=until;
   const owned=listener;this.check();this.#listener=owned;this.#listenOutcome='listening';const terminal=owned.done.then(outcome=>{if(this.#listener!==owned)return;this.#listenOutcome=['elapsed','closed','unknown','limit'].includes(outcome)?outcome:'unknown';if(this.#listenOutcome==='limit')this.markLimited();},()=>{if(this.#listener===owned)this.#listenOutcome='unknown';}).then(()=>owned.close()).then(()=>{if(this.#listener===owned)this.#listener=undefined;this.emit();}).catch(()=>{this.#listenOutcome='unknown';this.#cleanupFailed=true;}).finally(done);
   this.#retirements.add(terminal);void terminal.then(()=>this.#retirements.delete(terminal));this.emit();
  }catch(error){if(listener)void listener.close().then(done,()=>{this.#cleanupFailed=true;done();});else done();throw error;}finally{this.#acquiring=false;this.#drain();}
 }
 #deliver(wire:Uint8Array):void{
  this.receiving=true;try{this.check();this.receiveFrame(wire);this.check();}catch{/* Unsolicited invalid frames do not transition or authorize. */}finally{this.receiving=false;this.emit();}
 }
 #drain():void{while(!this.busy&&!this.receiving&&!this.emitting&&!this.#acquiring&&!this.suspended&&!this.#closing&&this.#queued.length){const wire=this.#queued.shift()!;this.#queuedBytes-=wire.length;try{this.#deliver(wire);}finally{wire.fill(0);}}}
 #clearQueue():void{for(const wire of this.#queued)wire.fill(0);this.#queued.length=0;this.#queuedBytes=0;}
 async stopListening():Promise<void>{this.check();if(this.busy||this.receiving||this.emitting||this.#acquiring)return reverseRefuse('busy');const listener=this.#listener;if(listener)await listener.close();if(this.#listener===listener)this.#listener=undefined;this.check();this.emit();}
 suspendForeground():Promise<void>{if(this.#closing)return this.#closing;if(this.#suspension)return this.#suspension;this.suspended=true;
  this.#clearQueue();const listener=this.#listener;this.#suspension=Promise.allSettled([Promise.resolve().then(()=>this.io.suspendForeground()),...(listener?[Promise.resolve().then(()=>listener.close())]:[]),...this.#jobs]).then(rows=>{if(rows.some(row=>row.status==='rejected'))return reverseRefuse('retirement');});this.emit();return this.#suspension;}
 async resumeForeground():Promise<void>{if(this.#closing)return reverseRefuse('closed');if(!this.suspended)return reverseRefuse('phase');await this.#suspension;
  if(this.busy||this.#jobs.size)return reverseRefuse('busy');this.io.resumeForeground();this.suspended=false;this.#suspension=undefined;this.check();this.emit();}
 protected async retainHandoff(work:()=>Promise<H>,validate:(value:H)=>boolean):Promise<void>{let value:H|undefined;try{value=await work();if(!value||!validate(value))return reverseRefuse('owner');this.check();this.handoff=value;value=undefined;this.phase='handoff-ready';}finally{if(value){const close=Object.getOwnPropertyDescriptor(value,'close');if(!close||!Object.hasOwn(close,'value')||typeof close.value!=='function'){this.#cleanupFailed=true;throw new NativeReverseRefusal('retirement');}try{await Reflect.apply(close.value,value,[]);}catch{this.#cleanupFailed=true;throw new NativeReverseRefusal('retirement');}}}}
 /** Expose the genuine child once. The coordinator retains close ownership until retirement. */
 takeHandoff():H{this.require('handoff-ready');if(this.busy||this.emitting||!this.handoff)return reverseRefuse('phase');const value=this.handoff;this.phase='handing-off';this.emit();this.check();if(this.handoff!==value||this.phase!=='handing-off')return reverseRefuse('closed');this.phase='handed-off';this.emit();this.check();if(this.handoff!==value||this.phase!=='handed-off')return reverseRefuse('closed');return value;}
 protected abstract clearCandidates():void;
 close():Promise<void>{if(this.#closing)return this.#closing;let yes!:()=>void,no!:(error:unknown)=>void;this.#closing=new Promise<void>((resolve,reject)=>{yes=resolve;no=reject;});this.phase='closed';
  const failures:unknown[]=[];try{this.#removeForeground();}catch(error){failures.push(error);}try{this.io.signal.removeEventListener('abort',this.#abort);}catch(error){failures.push(error);}
  this.#clearQueue();this.clearCandidates();for(const frame of this.frames.values())frame.wire.fill(0);this.frames.clear();this.emit();
  const listener=this.#listener;void Promise.allSettled([Promise.resolve().then(()=>this.io.close()),Promise.resolve().then(()=>this.#owner.close()),...(listener?[Promise.resolve().then(()=>listener.close())]:[]),...this.#jobs,...this.#retirements]).then(async results=>{
   const handoff=this.handoff;this.handoff=undefined;if(handoff)try{await handoff.close();}catch(error){failures.push(error);}
   this.#listeners.clear();if(this.#cleanupFailed||failures.length||results.some(row=>row.status==='rejected'))no(new NativeReverseRefusal('retirement'));else yes();
  });return this.#closing;
 }
 protected markLimited():void{if(this.#inboxLimited)return;this.#inboxLimited=true;this.#clearQueue();void Promise.resolve().then(()=>this.emit());}
 protected get inboxLimited():boolean{return this.#inboxLimited;}
 protected get listenOutcome():'idle'|'listening'|'elapsed'|'closed'|'unknown'|'limit'{return this.#listenOutcome;}
 protected get listening():boolean{return Boolean(this.#listener);}
 protected get closed():boolean{return Boolean(this.#closing);}
}
