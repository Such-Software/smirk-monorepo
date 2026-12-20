import {chooseFollowerBackupFolder, supportsFollowerBackupFolder, type FollowerBackupFolder} from '../../../core/dist/swaps/basicswap/follower-backup-folder.js';
import {nativeChainPair} from '@smirk/core';
/** Selected-offer taker flow. Relay input never authorizes a protocol or funding transition. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { NativeFollowerInbox, type NativeFollowerInboxSummary } from './native-follower-inbox';
import { transientEvidenceError, type EvidenceProbe, type ProbeOutcome } from './native-evidence-probe';
import { isForeignRelease, rememberForeignRelease, releaseNotForThisSwap } from './native-foreign-releases';
/** A probe answers a bare state or a state with the observed confirmation count. */
export type EvidenceProbeAnswer=EvidenceProbe|ProbeOutcome;
import type { NativeMakerCachedFrame } from './native-maker-coordinator';
import type { NativeMakerRelayDelivery, NativeMakerRelayListener } from './native-maker-relay';
import { UnrelatedFollowerRelease, type FollowerClaimCredit } from '../../../core/dist/swaps/basicswap/protocol-bridge-host.js';
import { TakerWatchReviewPending } from './native-watch-consent';
import type { OwnedInitialActiveFollowerHandle, NativeFollowerFrame, NativeFollowerEconomicResult, NativeFollowerLtcRequest } from './protocol-owner';
import type {ReversePresentation} from './native-reverse-coordinator-base';

export type NativeFollowerPublication = 'connect' | 'bid' | 'msg3';
export type NativeFollowerPhase = 'selected' | 'connect-prepared' | 'awaiting-ack' | 'ack-accepted' | 'bid-prepared'
  | 'awaiting-accept' | 'msg3-prepared' | 'awaiting-msg4' | 'lock-retained' | 'recovery-ready'
  | 'deposit-signed' | 'deposit-submitted' | 'deposit-unknown' | 'deposit-observed' | 'claim-ready'
  | 'swipe-ready' | 'sweep-prepared' | 'sweep-signed' | 'claim-submitted' | 'completed' | 'recovery-submitted' | 'closed';
export interface NativeFollowerIo {
  readonly signal:AbortSignal; readonly relays:readonly string[]; readonly offerEventId:string;
  assertCurrent():number;
  peerAuthor():string|null;
  pinPeer(author32:string):void;
  publish(frames:readonly NativeMakerCachedFrame[]):Promise<readonly NativeMakerRelayDelivery[]>;
  listen(receive:(wire:Uint8Array)=>void):NativeMakerRelayListener;
  readLtc(request:NativeFollowerLtcRequest):Promise<string>;
  /** Optional preflight: is the privacy-coin deposit evidence readable yet? 'pending' never ends the session. */
  probePrivacyEvidence?(transaction32:string):Promise<EvidenceProbeAnswer>;
  subscribeForegroundSuspension(listener:()=>void):()=>void;
  suspendForeground():Promise<void>;
  resumeForeground():void;
  close():Promise<void>;
}
const REQUIRED_LOCK_CONFIRMATIONS=6;
/** Confirmations of the peer's lock in a validated evidence response: tip minus inclusion height plus one, or 0. */
export function lockConfirmations(raw:string):number{
  try{const value=JSON.parse(raw) as {lock?:{inclusion?:{height?:unknown}|null}|null;tip?:{height?:unknown}};
    const included=value.lock?.inclusion?.height,tip=value.tip?.height;
    if(typeof included!=='string'||typeof tip!=='string'||!/^[0-9]{1,19}$/.test(included)||!/^[0-9]{1,19}$/.test(tip))return 0;
    const count=BigInt(tip)-BigInt(included)+1n;return count>0n&&count<1000000n?Number(count):0;}
  catch{return 0;}
}
export interface NativeFollowerView {
  readonly reminderId?:string;
  readonly phase:NativeFollowerPhase; readonly busy:boolean; readonly listening:boolean; readonly foregroundSuspended:boolean;
  readonly tradeDeadline:number|null;
  readonly acks:readonly Readonly<{digest32:string;validUntil:string}>[];
  readonly accepts:readonly NativeFollowerInboxSummary[];
  readonly messages:readonly Readonly<{digest32:string;stage:'lock'|'claim'}>[];
  readonly deliveries:readonly Readonly<{stage:NativeFollowerPublication;eventId:string;outcome:'submitted'|'unknown'}>[];
  readonly backupFile:Readonly<{phase:string;platform:'browser'|'desktop'|null}>;
  readonly backupVersion:'none'|'base'|'signed';
  readonly backupFolder?: 'off' | 'choosing' | 'enabled' | 'failed';
  readonly signedDeposit:Readonly<{operation32:string;txid32:string|null;feeAtoms:string|null}>|null;
  readonly depositOutcome:'none'|'submitted'|'unknown';
  readonly economic:NativeFollowerEconomicResult|null; readonly claimCredit:FollowerClaimCredit|null;
  /** Set while the peer's lock is not yet confirmed enough to verify. Verification keeps waiting; it never fails on a timer. */
  readonly lockWait:Readonly<{confirmations:number;required:number;attempts:number}>|null;
  /** The phase the session was in when it closed, so presentation can tell an expired request from paused monitoring. */
  readonly closedFrom?:NativeFollowerPhase|null;
  /** Wall-clock ms of the last successful relay or chain check. Presentation only. */
  readonly lastCheckedAt?:number|null;
  /** 'reconnecting' after a relay listener ended without its normal window elapsing. */
  readonly relay?:'idle'|'listening'|'reconnecting';
  /**
   * Set while the deposit is not verifiable yet: mempool 503, a throttled or failed request, or fewer confirmations
   * than native verification needs. Never a failure. `confirmations` is the last observed count, when known.
   */
  readonly depositWait?:Readonly<{attempts:number;confirmations:number|null;reason:'pending'|'unreachable'}>|null;
}
export class NativeFollowerCoordinatorRefusal extends Error {
  constructor(readonly cause:'owner'|'closed'|'phase'|'busy'|'candidate'|'bounds'|'foreground'|'operation'|'retirement'){
    super(`Native taker refused: ${cause}.`);
  }
}
const refuse=(cause:ConstructorParameters<typeof NativeFollowerCoordinatorRefusal>[0]):never=>{throw new NativeFollowerCoordinatorRefusal(cause);};
const hash=(wire:Uint8Array)=>bytesToHex(sha256(wire));
const validDigest=(v:string)=>/^[0-9a-f]{64}$/.test(v);
const future=(v:string,now:number)=>/^[1-9][0-9]{0,15}$/.test(v)&&Number.isSafeInteger(Number(v))&&Number(v)>now;

export class NativeFollowerCoordinator {
  readonly #owner:OwnedInitialActiveFollowerHandle; readonly #io:NativeFollowerIo; readonly #inbox:NativeFollowerInbox;
  #folder: FollowerBackupFolder | undefined;
  readonly #reminderId = crypto.randomUUID();
  #folderStatus: NonNullable<NativeFollowerView['backupFolder']> = 'off';
  readonly #frames=new Map<NativeFollowerPublication,readonly NativeMakerCachedFrame[]>();
  #publicBid:Readonly<{id28:string;eventId32:string;frameDigest32:string}>|undefined;
  readonly #acks=new Map<string,{wire:Uint8Array;validUntil:string}>();
  #claimSession:string|null=null;
  readonly #messages=new Map<string,{wire:Uint8Array;stage:'lock'|'claim'}>();
  readonly #deliveries=new Map<string,{stage:NativeFollowerPublication;eventId:string;outcome:'submitted'|'unknown'}>();
  readonly #listeners=new Set<(view:NativeFollowerView)=>void>(); readonly #jobs=new Set<Promise<unknown>>();
  readonly #retirements=new Set<Promise<void>>(); readonly #dispatched=new Set<string>();
  readonly #queued:Uint8Array[]=[]; readonly #seen=new Set<string>();
  #fundingDeadline:number|null=null;
  #waitingForLock=false;
  #wakeLockWait:(()=>void)|undefined;
  get fundingDeadline():number|null { return this.#fundingDeadline; }
  #phase:NativeFollowerPhase='selected'; #tradeDeadline:number|null=null; #busy=false; #receiving=false; #emitting=false; #suspended=false;
  #queuedBytes=0; #cleanupFailed=false; #acquiring=false; #listener:NativeMakerRelayListener|undefined; #closing:Promise<void>|undefined; #suspension:Promise<void>|undefined;
  #backupVersion:NativeFollowerView['backupVersion']='none'; #signedDeposit:NativeFollowerView['signedDeposit']=null;
  #depositOutcome:NativeFollowerView['depositOutcome']='none'; #economic:NativeFollowerEconomicResult|null=null; #claimCredit:FollowerClaimCredit|null=null; #lockWait:NativeFollowerView['lockWait']=null; #claimObservedAt:number|null=null;
  #closedFrom:NativeFollowerPhase|null=null; #depositWait:Readonly<{attempts:number;confirmations:number|null;reason:'pending'|'unreachable'}>|null=null; #lastCheckedAt:number|null=null; #relayEnded:'elapsed'|'closed'|'unknown'|'limit'|null=null;
  readonly #removeForeground:()=>void; readonly #abort=()=>{void this.close().catch(()=>{});};
  constructor(owner:OwnedInitialActiveFollowerHandle,io:NativeFollowerIo){
    if(!owner||typeof owner.prepareConnectOnce!=='function'||typeof owner.prepareClaim!=='function'||typeof owner.prepareWowDeposit!=='function')throw new NativeFollowerCoordinatorRefusal('owner');
    this.#owner=owner;this.#io=io;this.#inbox=new NativeFollowerInbox(owner);if(validDigest(io.offerEventId))this.#seen.add(io.offerEventId);
    this.#removeForeground=io.subscribeForegroundSuspension(()=>{void this.suspendForeground().catch(()=>{void this.close().catch(()=>{});});});
    io.signal.addEventListener('abort',this.#abort,{once:true});if(io.signal.aborted)this.#abort();
  }
  /** Continue only the reverse maker's already accepted native follower handoff. */
  static fromReverseMakerHandoff(owner:OwnedInitialActiveFollowerHandle,io:NativeFollowerIo,expected:ReversePresentation):NativeFollowerCoordinator {
    if(!owner||!Object.isFrozen(owner))return refuse('owner');
    const observe=Object.getOwnPropertyDescriptor(owner,'observe');
    if(!observe||!Object.hasOwn(observe,'value')||typeof observe.value!=='function')return refuse('owner');
    const metadata=Reflect.apply(observe.value,owner,[]) as Record<string,unknown>;
    if(!metadata||typeof metadata!=='object')return refuse('owner');
    const field=(object:object,name:string):unknown=>{const descriptor=Object.getOwnPropertyDescriptor(object,name);if(!descriptor||!Object.hasOwn(descriptor,'value'))return refuse('owner');return descriptor.value;};
    const economic=field(metadata,'economicAmounts'),offer=field(metadata,'offerAmounts'),session=field(metadata,'session32'),checkpoint=field(metadata,'checkpointDigest32'),until=field(metadata,'validUntil');
    const pair=nativeChainPair(expected.offerAmounts.coinFrom,expected.offerAmounts.coinTo);
    if(pair.utxoFirst)return refuse('owner');
    const direction=`${pair.pair.privacy}-for-${pair.pair.utxo}`;
    const now=io.assertCurrent();
    if(!economic||typeof economic!=='object'||!offer||typeof offer!=='object'
      ||io.signal.aborted||!Number.isSafeInteger(now)||now<0||now>=expected.tradeDeadline||field(metadata,'schema')!==1||field(metadata,'fundingReady')!==false
      ||field(metadata,'origin')!=='reverse-maker-follower-v1'||field(metadata,'direction')!==direction||field(metadata,'protocolRole')!=='follower'
      ||field(metadata,'phase')!=='created'||typeof session!=='string'||!validDigest(session)||!/[1-9a-f]/.test(session)||typeof checkpoint!=='string'||!validDigest(checkpoint)||!/[1-9a-f]/.test(checkpoint)
      ||typeof until!=='string'||!future(until,now)||Number(until)>expected.tradeDeadline||field(economic,'ltcAtoms')!==expected.economicAmounts.ltcAtoms
      ||field(economic,'wowAtoms')!==expected.economicAmounts.wowAtoms||field(offer,'coinFrom')!==expected.offerAmounts.coinFrom||field(offer,'coinTo')!==expected.offerAmounts.coinTo
      ||field(offer,'amountFrom')!==expected.offerAmounts.amountFrom||field(offer,'amountTo')!==expected.offerAmounts.amountTo)return refuse('owner');
    const coordinator=new NativeFollowerCoordinator(owner,io);if(io.signal.aborted){void coordinator.close().catch(()=>{});return refuse('closed');}coordinator.#tradeDeadline=Number(until);coordinator.#phase='ack-accepted';return coordinator;
  }
  #check():number {if(this.#closing||this.#io.signal.aborted)return refuse('closed');if(this.#suspended)return refuse('foreground');
    const now=this.#io.assertCurrent();if(this.#closing||this.#io.signal.aborted||!Number.isSafeInteger(now)||now<0||this.#tradeDeadline!==null&&now>=this.#tradeDeadline)return refuse('closed');return now;}
  #require(...phases:NativeFollowerPhase[]):void{this.#check();if(!phases.includes(this.#phase))refuse('phase');}
  #emit():void{if(this.#emitting)return;this.#emitting=true;try{const view=this.view();for(const listener of this.#listeners)try{listener(view);}catch{/* Presentation does not own outcomes. */}}finally{this.#emitting=false;}}
  #track<T>(job:Promise<T>):Promise<T>{const retirement=job.then(()=>{},()=>{});this.#jobs.add(retirement);void retirement.then(()=>this.#jobs.delete(retirement));return job;}
  #run(operation:()=>Promise<void>,producer=true):Promise<void>{
    this.#check();if(this.#busy||this.#receiving||this.#emitting||this.#acquiring)return Promise.reject(new NativeFollowerCoordinatorRefusal('busy'));this.#busy=true;
    const pending=Promise.resolve().then(()=>{this.#check();return operation();}).then(()=>{this.#check();}).catch(error=>{
      if(this.#suspended && this.#waitingForLock && !this.#closing && !this.#io.signal.aborted) return;
      if(producer && !(this.#phase==='lock-retained' && error instanceof TakerWatchReviewPending))void this.close().catch(()=>{});throw error;
    }).finally(()=>{this.#busy=false;this.#drain();this.#emit();}).then(()=>{if(!this.#suspended || !this.#waitingForLock)this.#check();});
    this.#track(pending);this.#emit();return pending;
  }
  view():NativeFollowerView{
    let file:NativeFollowerView['backupFile']=Object.freeze({phase:this.#closing?'closed':'not-prepared',platform:null});
    if(!this.#closing)try{const value=this.#owner.recoveryBackupFileView();if(!['preparing','save','reopen','verify','verified','closed','not-prepared'].includes(value.phase)||![null,'browser','desktop'].includes(value.platform))return refuse('operation');file=Object.freeze({...value});}catch{file=Object.freeze({phase:'unknown',platform:null});}
    return Object.freeze({phase:this.#phase,busy:this.#busy,listening:Boolean(this.#listener),foregroundSuspended:this.#suspended,tradeDeadline:this.#tradeDeadline,
      acks:Object.freeze([...this.#acks].map(([digest32,value])=>Object.freeze({digest32,validUntil:value.validUntil}))),
      accepts:this.#closing?Object.freeze([]):this.#inbox.summaries(),messages:Object.freeze([...this.#messages].map(([digest32,value])=>Object.freeze({digest32,stage:value.stage}))),
      deliveries:Object.freeze([...this.#deliveries.values()].map(value=>Object.freeze({...value}))),backupFile:file,backupVersion:this.#backupVersion,
      ...(supportsFollowerBackupFolder()?{backupFolder:this.#folderStatus}:{}),
      signedDeposit:this.#signedDeposit,depositOutcome:this.#depositOutcome,economic:this.#economic,claimCredit:this.#claimCredit,lockWait:this.#lockWait,
      reminderId:this.#reminderId,closedFrom:this.#closedFrom,depositWait:this.#depositWait,lastCheckedAt:this.#lastCheckedAt,relay:this.#listener?'listening':this.#relayEnded==='closed'||this.#relayEnded==='unknown'?'reconnecting':'idle'});
  }
  subscribe(listener:(view:NativeFollowerView)=>void):()=>void{this.#check();this.#listeners.add(listener);return()=>{this.#listeners.delete(listener);};}
  /** Public capture identity only, bound to this retained native owner and selected offer transport. */
  captureOfferEvent(offerDigest32:string,eventId32:string):string{
    this.#check();if(!validDigest(offerDigest32)||!/[1-9a-f]/.test(offerDigest32)||!validDigest(eventId32)||!/[1-9a-f]/.test(eventId32)||this.#io.offerEventId!==eventId32)return refuse('owner');
    const first=this.#owner.observe(),phase=first.phase,session=first.session32,checkpoint=first.checkpointDigest32;this.#check();if(first.offerDigest32!==offerDigest32)return refuse('owner');
    const second=this.#owner.observe();this.#check();if(second.offerDigest32!==offerDigest32||second.phase!==phase||second.session32!==session
      ||second.checkpointDigest32!==checkpoint||this.#io.offerEventId!==eventId32)return refuse('owner');return eventId32;
  }
  #remember(stage:NativeFollowerPublication,frames:readonly NativeFollowerFrame[]):void{
    if(this.#frames.has(stage)||frames.length!==(stage==='bid'?5:1))return refuse('phase');
    const copies:NativeMakerCachedFrame[]=[];
    try{for(const frame of frames){const now=this.#check();if(!(frame.wire instanceof Uint8Array)||!frame.wire.length||frame.wire.length>72*1024
      ||!validDigest(frame.eventId)||!future(frame.expires,now)||!future(frame.validUntil,now))return refuse('bounds');
      copies.push(Object.freeze({wire:new Uint8Array(frame.wire),eventId:frame.eventId,expires:Number(frame.expires),semanticDeadline:Number(frame.validUntil)}));}
      this.#frames.set(stage,Object.freeze(copies));
    }catch(error){for(const frame of copies)frame.wire.fill(0);throw error;}
  }
  prepareConnect():Promise<void>{this.#require('selected');return this.#run(async()=>{const frame=await this.#owner.prepareConnectOnce();try{this.#check();this.#remember('connect',[frame]);this.#phase='connect-prepared';}finally{frame.wire.fill(0);}});}
  acceptAck(digest32:string):Promise<void>{this.#require('awaiting-ack');const selected=this.#acks.get(digest32)??refuse('candidate');
    return this.#run(async()=>{const wire=new Uint8Array(selected.wire);try{
      const checked=this.#owner.inspectAck(wire),event=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(wire));
      if(checked.digest32!==digest32||!future(checked.validUntil,this.#check())||hash(wire)!==digest32
        ||typeof event.pubkey!=='string'||!validDigest(event.pubkey)||!/[1-9a-f]/.test(event.pubkey)||this.#io.peerAuthor()!==null)return refuse('candidate');
      const author=event.pubkey;await this.#owner.acceptAckOnce(wire);this.#check();
      if(hash(wire)!==digest32||JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(wire)).pubkey!==author||!future(checked.validUntil,this.#check())||this.#io.peerAuthor()!==null)return refuse('candidate');
      this.#io.pinPeer(author);this.#check();if(this.#io.peerAuthor()!==author)return refuse('candidate');this.#phase='ack-accepted';
    }finally{wire.fill(0);}});}
  prepareBid():Promise<void>{this.#require('ack-accepted');return this.#run(async()=>{const result=await this.#owner.materializeBid();try{this.#check();this.#remember('bid',result.frames);
    const bid=result.frames[0];if(!bid||bid.tag!=='bid'||!/^[0-9a-f]{56}$/.test(bid.id)||!validDigest(bid.eventId))return refuse('owner');
    this.#publicBid=Object.freeze({id28:bid.id,eventId32:bid.eventId,frameDigest32:hash(bid.wire)});this.#phase='bid-prepared';}finally{for(const frame of result.frames)frame.wire.fill(0);}});}
  /** Exact native bid identity, only after the relay reported submission. */
  publicSubmittedBid():Readonly<{id28:string;eventId32:string;frameDigest32:string}>|null{
    this.#check();if(this.#busy||this.#receiving||this.#emitting)return refuse('busy');const bid=this.#publicBid;
    return bid&&this.#deliveries.get(bid.eventId32)?.outcome==='submitted'?bid:null;
  }
  verifyAccept(parentId28:string):void{this.#require('awaiting-accept');if(this.#busy||this.#receiving||this.#emitting)return refuse('busy');this.#receiving=true;try{this.#inbox.verify(parentId28);this.#check();}finally{this.#receiving=false;this.#emit();}}
  prepareMsg3(parentId28:string):Promise<void>{this.#require('awaiting-accept');return this.#run(async()=>{const bundle=this.#inbox.verifiedBundle(parentId28);try{const frame=await this.#owner.prepareRefundOnce(bundle.accept,bundle.splits);try{this.#check();this.#remember('msg3',[frame]);this.#phase='msg3-prepared';}finally{frame.wire.fill(0);}}finally{bundle.accept.fill(0);for(const frame of bundle.splits)frame.fill(0);}});}
  publish(stage:NativeFollowerPublication):Promise<void>{
    if(stage==='connect')this.#require('connect-prepared','awaiting-ack');else if(stage==='bid')this.#require('bid-prepared','awaiting-accept');else if(stage==='msg3')this.#require('msg3-prepared','awaiting-msg4');else return Promise.reject(new NativeFollowerCoordinatorRefusal('phase'));
    return this.#run(async()=>{const frames=this.#frames.get(stage)??refuse('phase');for(const frame of frames)if(this.#check()>=Math.min(frame.expires,frame.semanticDeadline))return refuse('bounds');
      const delivered=await this.#io.publish(frames);this.#check();if(delivered.length!==frames.length||delivered.some((row,i)=>row.eventId!==frames[i]!.eventId||!['submitted','unknown'].includes(row.outcome)))return refuse('operation');
      for(const row of delivered)this.#deliveries.set(row.eventId,{stage,eventId:row.eventId,outcome:row.outcome});
      this.#phase=stage==='connect'?'awaiting-ack':stage==='bid'?'awaiting-accept':'awaiting-msg4';
    },false);
  }
  listen():void{
    this.#check();if(this.#busy||this.#listener||this.#receiving||this.#emitting||this.#acquiring)return refuse('busy');
    if(!['awaiting-ack','awaiting-accept','awaiting-msg4','deposit-submitted','deposit-unknown','deposit-observed'].includes(this.#phase))return refuse('phase');
    this.#acquiring=true;let finish!:()=>void;const acquisition=new Promise<void>(yes=>{finish=yes;});this.#track(acquisition);
    let listener:NativeMakerRelayListener|undefined;
    try{listener=this.#io.listen(wire=>this.#receive(wire));const owned=listener;this.#check();this.#listener=owned;this.#relayEnded=null;this.#checked();
      const retirement=owned.done.then(end=>{if(this.#listener===owned){this.#relayEnded=end;if(end==='elapsed')this.#checked();}return owned.close();},()=>{if(this.#listener===owned)this.#relayEnded='unknown';return owned.close();}).then(()=>{if(this.#listener===owned)this.#listener=undefined;this.#emit();}).catch(()=>{this.#cleanupFailed=true;}).finally(finish);
      this.#retirements.add(retirement);void retirement.finally(()=>this.#retirements.delete(retirement));this.#emit();
    }catch(error){if(listener)void listener.close().then(finish,()=>{this.#cleanupFailed=true;finish();});else finish();throw error;}
    finally{this.#acquiring=false;this.#drain();}
  }
  async stopListening():Promise<void>{const listener=this.#listener;if(listener)await listener.close();if(this.#listener===listener){this.#listener=undefined;this.#relayEnded=null;}this.#emit();}
  #checked():void{this.#lastCheckedAt=Date.now();}
  #drain():void{while(!this.#busy&&!this.#closing&&!this.#suspended&&this.#queued.length){const wire=this.#queued.shift()!;this.#queuedBytes-=wire.length;try{this.#receive(wire);}finally{wire.fill(0);}}}
  #receive(input:Uint8Array):void{
    if(this.#closing||this.#suspended||this.#receiving||this.#emitting)return;
    if(!(input instanceof Uint8Array)||!input.length||input.length>72*1024)return;
    if(this.#busy||this.#acquiring){if(this.#queued.length<16&&this.#queuedBytes+input.length<=1024*1024){const wire=new Uint8Array(input);this.#queued.push(wire);this.#queuedBytes+=wire.length;}return;}
    this.#receiving=true;let owned:Uint8Array|undefined,retained=false;
    try{this.#check();const event=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(input)),peer=this.#io.peerAuthor();if(typeof event.id!=='string'||!validDigest(event.id)||typeof event.pubkey!=='string'||!validDigest(event.pubkey)||peer!==null&&event.pubkey!==peer||this.#seen.has(event.id))return;
      if(this.#phase==='awaiting-accept'){this.#inbox.receive(input);this.#check();this.#seen.add(event.id);return;}
      owned=new Uint8Array(input);const digest32=hash(owned);
      if(this.#phase==='awaiting-ack'){const ack=this.#owner.inspectAck(owned);this.#check();if(ack.digest32!==digest32||!future(ack.validUntil,this.#check())||hash(owned)!==digest32||this.#acks.has(digest32)||this.#acks.size>=4)return;
        this.#acks.set(digest32,{wire:owned,validUntil:ack.validUntil});this.#seen.add(event.id);retained=true;
      }else if(['awaiting-msg4','deposit-submitted','deposit-unknown','deposit-observed'].includes(this.#phase)){
        // Only the selected author's signed transport reaches here. Native MSG4/MSG5 verification occurs on explicit action.
        if(this.#messages.has(digest32)||this.#messages.size>=8||this.#claimSession&&isForeignRelease(this.#claimSession,digest32))return;
        this.#messages.set(digest32,{wire:owned,stage:this.#phase==='awaiting-msg4'?'lock':'claim'});retained=true;
      }
      if(retained)this.#checked();
    }catch{try{this.#check();}catch{void this.close().catch(()=>{});}}
    finally{if(!retained)owned?.fill(0);this.#receiving=false;this.#emit();}
  }
  /**
   * Wait, without a timer of our own, until the peer's lock is on chain with the confirmations the owner requires.
   * A backend that cannot answer yet and a lock that is not yet confirmed enough are both "not arrived yet", never a
   * failure. Real failures (aborts, the trade deadline, malformed evidence) still end the session.
   */
  async #awaitLockEvidence(request:Parameters<NativeFollowerIo['readLtc']>[0]):Promise<string>{
    for(let attempt=1;;attempt++){
      this.#check();
      let raw:string|undefined;
      try{raw=await this.#io.readLtc(request);}
      catch(error){if(!(error instanceof Error)||error.message!=='Native taker evidence is unavailable.')throw error;}
      this.#check();
      const confirmations=raw===undefined?0:lockConfirmations(raw);if(raw!==undefined)this.#checked();
      if(raw!==undefined&&confirmations>=REQUIRED_LOCK_CONFIRMATIONS){this.#lockWait=null;this.#emit();return raw;}
      this.#lockWait=Object.freeze({confirmations,required:REQUIRED_LOCK_CONFIRMATIONS,attempts:attempt});this.#emit();
      if(this.#suspended) this.#check();
      await new Promise<void>(resolve=>{
        const finish=()=>{clearTimeout(timer);this.#io.signal.removeEventListener('abort',finish);this.#wakeLockWait=undefined;resolve();};
        const timer=setTimeout(finish,attempt<4?3000:10000);
        this.#wakeLockWait=finish;
        this.#io.signal.addEventListener('abort',finish,{once:true});
      });
    }
  }
  retainLock(digest32:string):Promise<void>{this.#require('awaiting-msg4');const selected=this.#messages.get(digest32);if(!selected||selected.stage!=='lock')return Promise.reject(new NativeFollowerCoordinatorRefusal('candidate'));
    return this.#run(async()=>{
      await this.#owner.retainLockSpend(selected.wire);this.#check();
      const event=JSON.parse(new TextDecoder().decode(selected.wire));if(validDigest(event.id))this.#seen.add(event.id);
      this.#waitingForLock=true;
      await this.#continueLockWait();
    });
  }
  async #continueLockWait():Promise<void>{
      const raw=await this.#awaitLockEvidence(this.#owner.ltcLockEvidenceRequest());this.#check();
      this.#waitingForLock=false;
      const snapshot=await this.#owner.retainLtcLockEvidenceOnce(raw);this.#check();
      this.#fundingDeadline=snapshot.fundingDeadline;
      for(const value of this.#messages.values())value.wire.fill(0);
      this.#messages.clear();this.#phase='lock-retained';
  }
  prepareRecovery():Promise<void>{this.#require('lock-retained');return this.#run(async()=>{await this.#owner.prepareRecovery();this.#check();this.#phase='recovery-ready';});}
  async setBackupFolder(enable: boolean): Promise<void> {
    this.#check();
    if (this.#busy || this.#folderStatus === 'choosing') return refuse('busy');
    if (!enable) { this.#folder = undefined; this.#folderStatus = 'off'; this.#emit(); return; }
    const previous = this.#folderStatus;
    this.#folderStatus = 'choosing';
    try {
      const selection = chooseFollowerBackupFolder();
      this.#emit();
      const folder = await selection;
      // The operating system's folder dialog can move focus away from the window.
      if (this.#closing || this.#io.signal.aborted) return refuse('closed');
      this.#folder = folder;
      this.#folderStatus = 'enabled';
    } catch (error) {
      this.#folderStatus = this.#closing ? 'off' : previous;
      if (!(error instanceof DOMException && error.name === 'AbortError')) throw error;
    } finally { this.#emit(); }
  }
  prepareFile():Promise<void>{this.#check();if(!['recovery-ready','deposit-signed','deposit-submitted','deposit-unknown','deposit-observed','claim-ready','swipe-ready','sweep-prepared','sweep-signed'].includes(this.#phase))return Promise.reject(new NativeFollowerCoordinatorRefusal('phase'));
    return this.#run(async()=>{await this.#owner.prepareRecoveryBackupFile(this.#folder);this.#check();this.#backupVersion='none';
      if(this.#folder && this.#owner.recoveryBackupFileView().phase==='save'){this.#folder=undefined;this.#folderStatus='failed';}});}
  /** Preserve the browser gesture until the actual file owner has entered its platform method. */
  fileGesture(action:'save'|'reopen'):Promise<void>{
    this.#check();if(this.#busy||this.#emitting)return Promise.reject(new NativeFollowerCoordinatorRefusal('busy'));
    if(this.#owner.recoveryBackupFileView().phase!==(action==='save'?'save':'reopen'))return Promise.reject(new NativeFollowerCoordinatorRefusal('phase'));
    let resolve!:()=>void,reject!:(error:unknown)=>void;const work=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});this.#busy=true;
    const pending=work.then(()=>{this.#check();}).finally(()=>{this.#busy=false;this.#emit();}).then(()=>{this.#check();});this.#track(pending);
    try{const actual=action==='save'?this.#owner.saveRecoveryBackupFile():this.#owner.reopenRecoveryBackupFile();void actual.then(resolve,reject);}catch(error){reject(error);}
    this.#emit();return pending;
  }
  verifyFile():Promise<void>{this.#check();return this.#run(async()=>{await this.#owner.verifyRecoveryBackupFile();this.#check();if(this.#owner.recoveryBackupFileView().phase!=='verified')return refuse('operation');this.#backupVersion=this.#signedDeposit?'signed':'base';if(this.#folderStatus==='failed')this.#folderStatus='off';});}
  prepareDeposit(continueThroughClaim = false):Promise<void>{this.#require('recovery-ready');if(this.#backupVersion!=='base'||this.#owner.recoveryBackupFileView().phase!=='verified')return Promise.reject(new NativeFollowerCoordinatorRefusal('phase'));
    return this.#run(async()=>{const row=await this.#owner.prepareWowDeposit(continueThroughClaim);this.#check();if(row.phase!=='Signed')return refuse('operation');this.#signedDeposit=Object.freeze({operation32:row.operation32,txid32:row.txid32??null,feeAtoms:row.feeAtoms??null});this.#backupVersion='none';this.#phase='deposit-signed';});}
  broadcastDeposit():Promise<void>{this.#require('deposit-signed');if(this.#backupVersion!=='signed'||this.#owner.recoveryBackupFileView().phase!=='verified'||this.#dispatched.has('deposit'))return Promise.reject(new NativeFollowerCoordinatorRefusal('phase'));
    return this.#run(async()=>{
      this.#dispatched.add('deposit');
      // The owner may send before its promise settles, even if it later rejects.
      this.#depositOutcome='unknown';
      this.#phase='deposit-unknown';
      const result=await this.#owner.broadcastWowDeposit();
      this.#check();
      if(result.operation32!==this.#signedDeposit?.operation32||!['submitted','unknown'].includes(result.state))return refuse('operation');
      if(result.state==='submitted'){
        this.#depositOutcome='submitted';
        this.#phase='deposit-submitted';
      }
    });
  }
  reconcileDeposit():Promise<void>{this.#require('deposit-submitted','deposit-unknown');return this.#run(async()=>{const result=await this.#owner.reconcileWowDeposit();this.#check();if(result.operation32!==this.#signedDeposit?.operation32||!['submitted','unknown'].includes(result.state))return refuse('operation');this.#depositOutcome=result.state as 'submitted'|'unknown';this.#phase=result.state==='submitted'?'deposit-submitted':'deposit-unknown';},false);}
  observeDeposit():Promise<void>{this.#require('deposit-submitted','deposit-unknown','deposit-observed');return this.#run(async()=>{
    // A mempool deposit reads as 503 NODE_UNAVAILABLE, and a mined one with fewer than ten confirmations is refused
    // by native verification. Ask first, so "not yet" never reaches the native owner, which would journal it as a
    // refusal and end the session. Only a report with enough confirmations goes on to native verification.
    const waiting=(reason:'pending'|'unreachable',confirmations:number|null)=>{
      this.#depositWait=Object.freeze({attempts:(this.#depositWait?.attempts??0)+1,confirmations:confirmations??this.#depositWait?.confirmations??null,reason});
      if(reason==='pending')this.#checked();this.#emit();};
    const txid=this.#signedDeposit?.txid32;
    if(txid&&this.#io.probePrivacyEvidence){
      let answer:ProbeOutcome;
      try{const raw=await this.#io.probePrivacyEvidence(txid);answer=typeof raw==='string'?{state:raw,confirmations:null}:raw;}
      catch(error){this.#check();if(!transientEvidenceError(error))throw error;answer={state:'unreachable',confirmations:null};}
      this.#check();
      if(answer.state==='pending'||answer.state==='unreachable'){waiting(answer.state,answer.confirmations);return;}
    }
    // Any native refusal, including its own "confirmations insufficient", stops and closes the native owner, so it
    // cannot be treated as not yet here: the session ends honestly and the probe floor above keeps it from happening.
    this.#economic=await this.#owner.observeDeposit();
    this.#check();this.#checked();this.#depositWait=null;this.#phase='deposit-observed';});}
  prepareClaim(digest32:string):Promise<void>{this.#require('deposit-observed');const selected=this.#messages.get(digest32);if(!selected||selected.stage!=='claim')return Promise.reject(new NativeFollowerCoordinatorRefusal('candidate'));
    let session32:string|null=null;try{session32=this.#owner.observe().session32;}catch{/* diagnostics only */}
    return this.#run(async()=>{
      try{this.#economic=await this.#owner.prepareClaim(selected.wire);}
      // A native preview mismatch occurs before approval or mutation. Execution failures still retire the owner.
      catch(error){
        if(error instanceof UnrelatedFollowerRelease){
          this.#check();this.#messages.delete(digest32);selected.wire.fill(0);
          if(session32){this.#claimSession=session32;rememberForeignRelease(session32,digest32);}
          return;
        }
        if(session32&&releaseNotForThisSwap(error))rememberForeignRelease(session32,digest32);
        throw error;
      }
      this.#check();this.#phase='claim-ready';});}
  prepareSwipe():Promise<void>{this.#require('deposit-submitted','deposit-unknown','deposit-observed');return this.#run(async()=>{this.#economic=await this.#owner.prepareSwipe();this.#check();this.#phase='swipe-ready';});}
  prepareSweep():Promise<void>{this.#require('deposit-observed');return this.#run(async()=>{this.#economic=await this.#owner.prepareSweep();this.#check();this.#phase='sweep-prepared';});}
  signSweep():Promise<void>{this.#require('sweep-prepared');return this.#run(async()=>{this.#economic=await this.#owner.signSweep();this.#check();this.#phase='sweep-signed';});}
  dispatch(kind:'claim'|'swipe'|'wow-sweep'):Promise<void>{this.#require(kind==='claim'?'claim-ready':kind==='swipe'?'swipe-ready':'sweep-signed');if(this.#dispatched.has(kind))return Promise.reject(new NativeFollowerCoordinatorRefusal('phase'));
    return this.#run(async()=>{this.#dispatched.add(kind);const result=kind==='claim'?await this.#owner.dispatchClaim():kind==='swipe'?await this.#owner.dispatchSwipe():await this.#owner.dispatchWowSweep();this.#check();if(!result.effect||result.effect.kind!==kind)return refuse('operation');this.#economic=result;this.#phase=kind==='claim'?'claim-submitted':'recovery-submitted';});}
  observeClaimCredit():Promise<void>{this.#require('claim-submitted','completed');return this.#run(async()=>{this.#claimCredit=null;this.#claimObservedAt=null;this.#phase='claim-submitted';this.#emit();this.#check();this.#claimCredit=await this.#owner.observeClaimCredit();const observed=this.#check();this.#checked();this.#phase=this.#claimCredit.state==='verified'?'completed':'claim-submitted';if(this.#claimCredit.state==='verified')this.#claimObservedAt=observed;},false);}
  /** Recent public claim facts only. They cannot grant stock custody or funding. */
  publicForwardClaimObservation(){
    const now=this.#check();if(this.#busy||this.#receiving||this.#emitting||this.#acquiring||this.#phase!=='completed')return refuse('phase');
    const observed=this.#claimObservedAt,credit=this.#claimCredit,effect=this.#economic?.effect,recovery=this.#economic?.metadata,deposit=this.#signedDeposit,bid=this.publicSubmittedBid(),first=this.#owner.observe();
    const valid=(value:unknown):value is string=>typeof value==='string'&&validDigest(value)&&/[1-9a-f]/.test(value);
    if(observed===null||now<observed||now-observed>30||!credit||credit.state!=='verified'||credit.financialAuthority!==false
      ||credit.chainTrust!=='selected-backend-node'||credit.chainworkVerified!==false||credit.minimumConfirmations!==6||credit.confirmations<6
      ||!effect||effect.kind!=='claim'||effect.localId!==credit.transaction32||!valid(effect.wireDigest32)
      ||!deposit||!valid(deposit.txid32)||!bid||first.origin!==undefined||!valid(first.offerDigest32)||!valid(first.session32)||!valid(first.checkpointDigest32)
      ||!recovery||recovery.session32!==first.session32||!valid(recovery.wallet32)||!valid(recovery.graph32)||!valid(recovery.checkpointDigest32)
      ||!valid(recovery.msg4Receipt32)||!recovery.c1||recovery.c1.operation32!==deposit.operation32||!recovery.signedDeposit
      ||recovery.signedDeposit.transaction32!==deposit.txid32||!valid(recovery.signedDeposit.wireDigest32)||this.#depositOutcome==='none')return refuse('owner');
    const second=this.#owner.observe();this.#check();
    if(JSON.stringify(first)!==JSON.stringify(second)||this.#claimCredit!==credit||this.#claimObservedAt!==observed||this.#economic?.effect!==effect
      ||this.#economic?.metadata!==recovery||this.#signedDeposit!==deposit||this.#phase!=='completed'||this.#busy||this.#receiving||this.#emitting||this.#acquiring)return refuse('owner');
    return Object.freeze({schema:1 as const,kind:'forward-follower-claim-observation' as const,session32:first.session32,checkpointDigest32:first.checkpointDigest32,
      offerDigest32:first.offerDigest32,bid,recovery:Object.freeze({wallet32:recovery.wallet32,graph32:recovery.graph32,checkpointDigest32:recovery.checkpointDigest32,msg4Receipt32:recovery.msg4Receipt32,depositWireDigest32:recovery.signedDeposit.wireDigest32}),deposit:Object.freeze({...deposit}),claim:Object.freeze({...credit,wireDigest32:effect.wireDigest32}),observedAt:observed,
      financialAuthority:false as const,stockReceiptVerified:false as const});
  }
  suspendForeground():Promise<void>{if(this.#closing)return this.#closing;if(this.#suspension)return this.#suspension;this.#suspended=true;this.#wakeLockWait?.();this.#claimCredit=null;this.#claimObservedAt=null;if(this.#phase==='completed')this.#phase='claim-submitted';
    for(const wire of this.#queued)wire.fill(0);this.#queued.length=0;this.#queuedBytes=0;
    const pending=Promise.allSettled([Promise.resolve().then(()=>this.#io.suspendForeground()),Promise.resolve().then(()=>this.stopListening()),...this.#jobs]).then(results=>{if(results.some(r=>r.status==='rejected'))return refuse('retirement');});
    this.#suspension=pending;this.#emit();return pending;
  }
  async resumeForeground():Promise<void>{if(this.#closing)return refuse('closed');if(!this.#suspended)return refuse('phase');await this.#suspension;if(this.#busy||this.#jobs.size)return refuse('busy');this.#io.resumeForeground();this.#suspended=false;this.#suspension=undefined;this.#check();this.#emit();
    if(this.#waitingForLock) void this.#run(()=>this.#continueLockWait()).catch(()=>{this.#emit();});
  }
  close():Promise<void>{if(this.#closing)return this.#closing;let resolve!:()=>void,reject!:(error:unknown)=>void;
    this.#closing=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});this.#wakeLockWait?.();this.#folder=undefined;this.#folderStatus='off';this.#closedFrom=this.#phase;this.#phase='closed';this.#removeForeground();this.#io.signal.removeEventListener('abort',this.#abort);
    this.#inbox.close();for(const frame of this.#queued)frame.fill(0);this.#queued.length=0;
    for(const value of this.#acks.values())value.wire.fill(0);for(const value of this.#messages.values())value.wire.fill(0);for(const frames of this.#frames.values())for(const frame of frames)frame.wire.fill(0);
    this.#acks.clear();this.#messages.clear();this.#frames.clear();this.#emit();
    void Promise.allSettled([Promise.resolve().then(()=>this.#io.close()),Promise.resolve().then(()=>this.#owner.close()),...this.#jobs,...this.#retirements]).then(results=>{
      this.#listeners.clear();if(this.#cleanupFailed||results.some(r=>r.status==='rejected'))reject(new NativeFollowerCoordinatorRefusal('retirement'));else resolve();
    });return this.#closing;
  }
}
