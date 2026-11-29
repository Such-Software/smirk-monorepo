import {nativePairFromAlgorithm, type NativeChainPair} from '../../../core/dist/swaps/basicswap/chain-pair.js';
/** Fresh same-wallet recovery. This controller cannot create an offer or fund a deposit. */
import {MAX_NATIVE_SETTLEMENT_BACKUP_BYTES} from '../../../core/dist/swaps/basicswap/settlement-backup-format.js';
import {render} from 'preact';
import {api,type UnlockedWallet} from '@smirk/core';
import {restoreFollowerRecovery,restoredFollowerOrigin,restoredFollowerPair,restoredFollowerClaimCreditAvailable,UnrelatedFollowerRelease,captureFollowerRecoveryAction,executeFollowerRecoveryAction,observeFollowerClaimCredit,
 type FollowerClaimCredit,type FollowerEconomicAction,type FollowerFundingActionScope,type RestoredFollowerScope} from '../../../core/dist/swaps/basicswap/protocol-bridge-host.js';
import {nativeFollowerRecoveryMetadata,type NativeFollowerRecoveryMetadata} from '../../../core/dist/swaps/basicswap/follower-backup.js';
import type {NativeFollowerBackupCodec,PortableFollowerHistoricalHandle} from '../../../core/dist/keystore.js';
import {walletKeystore} from './singletons';
import {captureReverseHistoricalSource} from './native-reverse-historical-source';
import {authorizeOperation} from './operation-auth';
import {NativeSwapForeground,type NativeSwapForegroundScope} from './native-swap-foreground';
import {NATIVE_PEER_LISTEN_SECONDS,NativeMakerRelay,nativeMakerRelaySelection} from './native-maker-relay';
import {readNativeSwapRecoverySourcePolicy} from './native-swap-policy';
import {bytesToHex} from '@noble/hashes/utils';
import {sha256} from '@noble/hashes/sha256';
import {currentPortableFollowerImportSource} from '../../../core/dist/internal/portable-follower-import-source.js';
import {promptOperationPassword} from './operation-password-dialog';
import {swapApprovalDescription} from './native-swap-approval-copy';
import {operationCanceled,isOperationCanceled} from './operation-cancellation';
import {probePrivacyEvidence} from './native-evidence-probe';
import {isForeignRelease,rememberForeignRelease,releaseNotForThisSwap} from './native-foreign-releases';
export interface NativeFollowerRecoveryScope {readonly signal:AbortSignal;assertCurrent():void;trackTerminal(terminal:Promise<void>):void}
export interface NativeFollowerRecoveryView {
 readonly closed:boolean;readonly busy:boolean;readonly foregroundSuspended:boolean;readonly mode:'same-profile'|'historical-only';
 readonly phase:'restored'|'deposit-verified'|'claim-ready'|'swipe-ready'|'refund-ready'|'sweep-prepared'|'sweep-signed'|'broadcast'|'completed'|'closed';
 readonly pair:Readonly<NativeChainPair>;
 readonly metadata:NativeFollowerRecoveryMetadata;
 readonly effect:Readonly<{kind:'claim'|'swipe'|'wow-sweep'|'refund';wireDigest32:string;localId:string;outcome:'submitted'|'unknown'}>|null;
 readonly receiptOnly?:boolean;
 readonly claimCreditAvailable?:boolean;
 readonly claimCredit:FollowerClaimCredit|null;
 readonly messages:readonly Readonly<{digest32:string}>[];
 readonly listening:boolean;readonly messageScan:'idle'|'listening'|'elapsed'|'closed'|'unknown'|'limit';
 /** Set when the deposit evidence endpoint said "not yet" (mempool 503) or did not answer. Check again later. */
 readonly depositWait?:Readonly<{state:'pending'|'unreachable';checkedAt:number|null;confirmations?:number|null}>|null;
 /** Release messages skipped because they already failed authentication for this swap (another swap's messages). */
 readonly skippedForeign?:number;
}
function recoveryLabels(pair:Readonly<NativeChainPair>):Readonly<Record<FollowerEconomicAction,string>> {
 const privacy=pair.privacyAsset.toUpperCase(), utxo=pair.utxoAsset.toUpperCase();
 return {
 'observe-deposit':`Verify the original ${privacy} payment`,'prepare-claim':`Verify the maker release and prepare the ${utxo} claim`,
 'prepare-swipe':`Check refund conditions and prepare ${utxo} recovery`,'prepare-sweep':`Verify refund conditions and prepare ${privacy} recovery`,
 'sign-sweep':`Sign the exact ${privacy} recovery transaction`,'dispatch-claim':`Broadcast the retained ${utxo} claim`,
 'dispatch-swipe':`Broadcast the retained ${utxo} recovery transaction`,'dispatch-wow-sweep':`Broadcast the retained ${privacy} recovery transaction`,
 'prepare-refund':`Verify the first timelock and retain the original ${utxo} refund`,'dispatch-refund':`Broadcast the original retained ${utxo} refund`,
 'retry-claim':`Rebroadcast the exact retained ${utxo} claim`,'retry-swipe':`Rebroadcast the exact retained ${utxo} recovery`,'retry-wow-sweep':`Rebroadcast the exact retained ${privacy} recovery`,'retry-refund':`Rebroadcast the exact retained ${utxo} refund`,
 };
}
const hash=(wire:Uint8Array)=>bytesToHex(sha256(wire));
const fail=(cause:string):never=>{throw new Error(`Native swap recovery refused: ${cause}.`);};
function json(raw:string,maximum:number):Record<string,unknown>{if(typeof raw!=='string'||new TextEncoder().encode(raw).length>maximum)return fail('encoding');const value:unknown=JSON.parse(raw);if(!value||typeof value!=='object'||Array.isArray(value))return fail('schema');return value as Record<string,unknown>;}

export class NativeFollowerRecoveryController {
 #pair!:Readonly<NativeChainPair>;
 readonly #wallet:UnlockedWallet|undefined;#historical:PortableFollowerHistoricalHandle|undefined;readonly #scope:NativeFollowerRecoveryScope;readonly #foreground:NativeSwapForeground;
 readonly #until:number;readonly #monoUntil:number;readonly #timer:ReturnType<typeof setTimeout>;
 readonly #listeners=new Set<(view:NativeFollowerRecoveryView)=>void>();readonly #jobs=new Set<Promise<void>>();readonly #terminals=new Set<Promise<void>>();
 readonly #messages=new Map<string,Uint8Array>();readonly #messageTimes=new Map<string,number>();readonly #relays=new Set<NativeMakerRelay>();
 readonly #dispatchAttempts=new Set<FollowerEconomicAction>();
 #codec:NativeFollowerBackupCodec|undefined;#handle:Awaited<ReturnType<typeof restoreFollowerRecovery>>|undefined;
 #claimCreditAvailable=false;
 #metadata:NativeFollowerRecoveryMetadata|undefined;#effect:NativeFollowerRecoveryView['effect']=null;#claimCredit:FollowerClaimCredit|null=null;
 #phase:NativeFollowerRecoveryView['phase']='restored';#active:FollowerFundingActionScope|undefined;
 #messageScan:NativeFollowerRecoveryView['messageScan']='idle';#depositWait:Readonly<{state:'pending'|'unreachable';checkedAt:number|null;confirmations:number|null}>|null=null;#skippedForeign=0;#busy=false;#suspended=false;#emitting=false;#listening=false;#closing:Promise<void>|undefined;#opening:Promise<void>|undefined;
 #checkingHistorical=false;
 #reverseSource:Awaited<ReturnType<typeof captureReverseHistoricalSource>>|undefined;
 #lastWall:number;#lastMono:number;#actionTimer:ReturnType<typeof setTimeout>|undefined;readonly #abort=()=>{void this.close().catch(()=>{});};
 private constructor(wallet:UnlockedWallet|undefined,historical:PortableFollowerHistoricalHandle|undefined,scope:NativeFollowerRecoveryScope){
  if(wallet)walletKeystore.assertUnlockedWallet(wallet);else historical?.assertCurrent();this.#wallet=wallet;this.#historical=historical;this.#scope=scope;
  this.#lastWall=Date.now();this.#lastMono=performance.now();
  this.#until=Math.min(Math.floor(this.#lastWall/1000)+3600,wallet?.sessionExpiresAtMs===undefined?Number.MAX_SAFE_INTEGER:Math.floor(wallet.sessionExpiresAtMs/1000),historical?.validUntil??Number.MAX_SAFE_INTEGER);
  this.#monoUntil=this.#lastMono+Math.max(0,this.#until*1000-this.#lastWall);
  this.#foreground=new NativeSwapForeground(()=>this.#check(),()=>{if(typeof document==='undefined'||document.visibilityState!=='visible'||!document.hasFocus())return fail('foreground');});
  this.#timer=setTimeout(this.#abort,Math.max(0,this.#until*1000-this.#lastWall));scope.signal.addEventListener('abort',this.#abort,{once:true});if(scope.signal.aborted)this.#abort();
 }
 static async open(wallet:UnlockedWallet,archive:Uint8Array,scope:NativeFollowerRecoveryScope):Promise<NativeFollowerRecoveryController>{
  if(readNativeSwapRecoverySourcePolicy().followerRecovery!=='available')return fail('unavailable');
  if(!(archive instanceof Uint8Array)||archive.length<40||archive.length>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)return fail('file bounds');
  const controller=new NativeFollowerRecoveryController(wallet,undefined,scope);
  const opening=Promise.resolve().then(async()=>{
   controller.#check();controller.#foreground.assertCurrent();
   controller.#codec=await walletKeystore.captureNativeFollowerBackupCodec(wallet);controller.#check();
   controller.#handle=await restoreFollowerRecovery(wallet,controller.#codec,archive,{
    signal:scope.signal,validUntil:controller.#until,assertCurrent:()=>controller.#check(),
    action:()=>{const current=controller.#active;if(!current)return fail('no active recovery action');current.assertCurrent();return current;},
    transport:Object.freeze({client:api,signal:scope.signal,assertCurrent:()=>controller.#check(),trackTerminal:(terminal:Promise<void>)=>controller.#trackTerminal(terminal)}),
   });
   controller.#check();
   controller.#pair=restoredFollowerPair(controller.#handle.host);
   if(restoredFollowerOrigin(controller.#handle.host)==='reverse-maker-follower-v1'){
    controller.#reverseSource=await captureReverseHistoricalSource(wallet,'maker',restoredFollowerPair(controller.#handle.host));controller.#check();
   }
   controller.#metadata=controller.#handle.metadata;
   controller.#claimCreditAvailable=restoredFollowerClaimCreditAvailable(controller.#handle.host);
  });
  controller.#opening=opening;controller.#track(opening);
  try{await opening;controller.#check();return controller;}
  catch(primary){try{await controller.close();}catch(cleanup){throw new AggregateError([primary,cleanup],'Native recovery opening and retirement failed');}throw primary;}
 }
 static async openPortable(password:string,archive:Uint8Array,mode:'fresh-import'|'historical-reopen',scope:NativeFollowerRecoveryScope):Promise<NativeFollowerRecoveryController>{
  if(readNativeSwapRecoverySourcePolicy().followerRecovery!=='available')return fail('unavailable');
  const pair=nativePairFromAlgorithm(currentPortableFollowerImportSource().algorithmId,'follower-recovery');
  if(!['fresh-import','historical-reopen'].includes(mode)||typeof password!=='string'||!password||password.length>1024
   ||!(archive instanceof Uint8Array)||archive.length<52||archive.length>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)return fail('file or password bounds');
  const controller=new NativeFollowerRecoveryController(undefined,undefined,scope);
  controller.#pair=pair;
  const bridgeScope:RestoredFollowerScope=Object.freeze({signal:scope.signal,validUntil:controller.#until,
   assertCurrent:()=>controller.#check(),action:()=>{controller.#check();if(!controller.#active)return fail('no active recovery action');controller.#active.assertCurrent();return controller.#active;},
   transport:Object.freeze({client:api,signal:scope.signal,assertCurrent:()=>controller.#check(),trackTerminal:(terminal:Promise<void>)=>controller.#trackTerminal(terminal)}),
  });
  const opening=Promise.resolve().then(async()=>{
   controller.#check();controller.#foreground.assertCurrent();
   if(mode==='fresh-import'){
    const imported=await walletKeystore.restorePortableFollowerRecovery(password,archive,bridgeScope);
    await imported.close();controller.#check();
   }
   const historical=await walletKeystore.reopenPortableFollowerRecovery(password,archive,bridgeScope);
   controller.#historical=historical;controller.#metadata=historical.metadata;controller.#check();
  });
  controller.#opening=opening;controller.#track(opening);
  try{await opening;return controller;}
  catch(primary){try{await controller.close();}catch(cleanup){throw new AggregateError([primary,cleanup],'Portable follower opening and retirement failed');}throw primary;}
 }
 #check():void {
  if(this.#closing||this.#scope.signal.aborted)return fail('closed');if(this.#wallet)walletKeystore.assertUnlockedWallet(this.#wallet);
  else if(this.#historical&&!this.#checkingHistorical){this.#checkingHistorical=true;try{this.#historical.assertCurrent();}finally{this.#checkingHistorical=false;}}
  this.#scope.assertCurrent();this.#reverseSource?.check(false);
  const wall=Date.now(),mono=performance.now();if(!Number.isSafeInteger(wall)||wall<this.#lastWall||!Number.isFinite(mono)||mono<this.#lastMono||wall>=this.#until*1000||mono>=this.#monoUntil)return fail('deadline');
  this.#lastWall=wall;this.#lastMono=mono;
 }
 #track<T>(work:Promise<T>):Promise<T>{const done=work.then(()=>{},()=>{});this.#jobs.add(done);void done.then(()=>this.#jobs.delete(done));return work;}
 #trackTerminal(terminal:Promise<void>):void{this.#terminals.add(terminal);this.#scope.trackTerminal(terminal);void terminal.then(()=>this.#terminals.delete(terminal),()=>{void this.close().catch(()=>{});});}
 #emit():void{if(this.#emitting||!this.#metadata)return;this.#emitting=true;try{const view=this.view();for(const listener of this.#listeners)try{listener(view);}catch{/* Presentation cannot authorize recovery. */}}finally{this.#emitting=false;}}
 view():NativeFollowerRecoveryView {if(!this.#metadata)return fail('not opened');return Object.freeze({closed:Boolean(this.#closing),busy:this.#busy,foregroundSuspended:this.#suspended,mode:this.#historical?'historical-only':'same-profile',
  pair:this.#pair,phase:this.#closing?'closed':this.#phase,metadata:this.#metadata,effect:this.#effect,claimCredit:this.#claimCredit,claimCreditAvailable:this.#claimCreditAvailable,receiptOnly:this.#handle?.receiptOnly===true,listening:this.#listening,messageScan:this.#messageScan,depositWait:this.#depositWait,skippedForeign:this.#skippedForeign,messages:Object.freeze([...this.#messages.keys()].sort((a,b)=>(this.#messageTimes.get(b)??0)-(this.#messageTimes.get(a)??0)).map(digest32=>Object.freeze({digest32})))});}
 subscribe(listener:(view:NativeFollowerRecoveryView)=>void):()=>void{this.#check();this.#listeners.add(listener);return()=>{this.#listeners.delete(listener);};}
 #confirm(action:FollowerEconomicAction,epoch:NativeSwapForegroundScope):Promise<void>{
  this.#check();epoch.assertCurrent();const host=document.createElement('div');document.body.appendChild(host);
  return new Promise<void>((resolve,reject)=>{let done=false;const finish=(yes:boolean)=>{if(done)return;done=true;render(null,host);host.remove();epoch.signal.removeEventListener('abort',cancel);
   if(yes){try{this.#check();epoch.assertCurrent();resolve();}catch(error){reject(error);}}else reject(operationCanceled('Swap recovery approval canceled.'));};
   const cancel=()=>finish(false);epoch.signal.addEventListener('abort',cancel,{once:true});if(epoch.signal.aborted){cancel();return;}
   render(<section role="dialog" aria-modal="true" aria-label="Approve swap recovery" style={{position:'fixed',inset:16,zIndex:100001,background:'var(--smirk-bg)',color:'var(--smirk-fg)',padding:20,overflow:'auto'}}>
    <h2>{recoveryLabels(this.#pair)[action]}</h2><p>{swapApprovalDescription(action,this.#pair)}</p>
    <p>Wallet {this.#pair.utxoAsset.toUpperCase()} address: {(this.#historical?.addresses??this.#wallet?.addresses)?.[this.#pair.utxoAsset]}</p><p>Wallet {this.#pair.privacyAsset.toUpperCase()} address: {(this.#historical?.addresses??this.#wallet?.addresses)?.[this.#pair.privacyAsset]}</p>
    <details><summary>Swap details</summary><p>{this.#pair.privacyAsset.toUpperCase()} deposit: {this.#metadata?.signedDeposit?.transaction32??'not signed'}</p></details>
    <button data-testid="native-recovery-cancel" onClick={()=>finish(false)}>Cancel</button><button data-testid="native-recovery-confirm" onClick={()=>finish(true)}>Approve recovery action</button>
   </section>,host);
  });
 }
 #decode(action:FollowerEconomicAction,raw:string,preview:ReturnType<typeof captureFollowerRecoveryAction>['preview']):void {
  let metadata:NativeFollowerRecoveryMetadata,effect:NativeFollowerRecoveryView['effect']=null;
  if(action.startsWith('dispatch-')||action.startsWith('retry-')){
   const value=json(raw,64*1024),keys=['schema','kind','wireDigest32','localId','outcome','metadataJson'];
   if(Object.keys(value).length!==keys.length||keys.some(key=>!Object.hasOwn(value,key))||value.schema!==1||value.kind!==(action.startsWith('retry-')?action.slice(6):action.slice(9))
    ||value.wireDigest32!==preview.wireDigest32||value.localId!==preview.localId||!['submitted','unknown'].includes(String(value.outcome)))return fail('effect association');
   metadata=nativeFollowerRecoveryMetadata(json(value.metadataJson as string,16*1024));
   effect=Object.freeze({kind:value.kind as 'claim'|'swipe'|'wow-sweep'|'refund',wireDigest32:value.wireDigest32 as string,localId:value.localId as string,outcome:value.outcome as 'submitted'|'unknown'});
  }else metadata=nativeFollowerRecoveryMetadata(json(raw,16*1024));
  if(!this.#metadata)return fail('not opened');
  for(const key of ['wallet32','session32','graph32','source32','artifact32','v4Digest32','v4Revision','msg4Receipt32','baseCapsuleDigest32','policyDigest32','watchReceiptDigest32','targetDigest32','originalLtcProof32'] as const)if(metadata[key]!==this.#metadata[key])return fail('metadata association');
  if(BigInt(metadata.revision)<BigInt(this.#metadata.revision)||JSON.stringify(metadata.c1)!==JSON.stringify(this.#metadata.c1)||JSON.stringify(metadata.signedDeposit)!==JSON.stringify(this.#metadata.signedDeposit))return fail('checkpoint association');
  this.#metadata=metadata;this.#effect=effect;
  if(this.#handle&&action==='prepare-claim')this.#claimCreditAvailable=restoredFollowerClaimCreditAvailable(this.#handle.host);
  this.#phase=action==='observe-deposit'?'deposit-verified':action==='prepare-claim'?'claim-ready':action==='prepare-swipe'?'swipe-ready':action==='prepare-refund'?'refund-ready':action==='prepare-sweep'?'sweep-prepared':action==='sign-sweep'?'sweep-signed':'broadcast';
 }
 #waitDeposit(state:'pending'|'unreachable',confirmations:number|null):void{
  this.#depositWait=Object.freeze({state,checkedAt:state==='pending'?Date.now():this.#depositWait?.checkedAt??null,confirmations:confirmations??this.#depositWait?.confirmations??null});
 }
 request(action:FollowerEconomicAction,digest32?:string):Promise<void>{
  this.#check();if(this.#busy||this.#suspended||this.#emitting)return Promise.reject(new Error('Native recovery is busy or suspended.'));
  if(this.#handle?.receiptOnly)return Promise.reject(new Error('This recovery file is open for receipt checks only.'));
  if(!Object.hasOwn(recoveryLabels(this.#pair),action)||(action==='prepare-claim'?typeof digest32!=='string'||!this.#messages.has(digest32):digest32!==undefined))return Promise.reject(new Error('Native recovery action is unavailable.'));
  if(action.startsWith('dispatch-')&&this.#dispatchAttempts.has(action))return Promise.reject(new Error('This recovery transaction already has a dispatch attempt.'));
  if(!this.#handle&&!this.#historical)return fail('not opened');const host=this.#handle?.host;
  const frame=action==='prepare-claim'?new Uint8Array(this.#messages.get(digest32!)!):undefined;
  let prepared:ReturnType<typeof captureFollowerRecoveryAction>|undefined;
  let historicalPrepared:ReturnType<PortableFollowerHistoricalHandle['prepare']>|undefined;
  try {
    if(host) prepared=captureFollowerRecoveryAction(host,action,frame);
    else if(this.#historical && action==='prepare-claim') historicalPrepared=this.#historical.prepare(action,frame);
  } catch(error) {
    if(action!=='prepare-claim'||!digest32||!(error instanceof UnrelatedFollowerRelease))throw error;
    this.#check();this.#foreground.assertCurrent();
    this.#messages.get(digest32)?.fill(0);this.#messages.delete(digest32);this.#messageTimes.delete(digest32);
    if(this.#metadata)rememberForeignRelease(this.#metadata.session32,digest32);
    this.#skippedForeign++;this.#emit();return Promise.resolve();
  } finally {frame?.fill(0);}
  let entered=false;
  this.#busy=true;
  const work=Promise.resolve().then(async()=>{
   this.#check();this.#foreground.assertCurrent();const epoch=this.#foreground.capture();
   if(action==='observe-deposit'){
    // A mempool deposit reads as 503 NODE_UNAVAILABLE; native verification would refuse it and end recovery. Ask first.
    const txid=this.#metadata?.signedDeposit?.transaction32;
    if(typeof txid==='string'){
     const probe=await probePrivacyEvidence({client:api,pair:this.#pair,signal:epoch.signal,assertCurrent:()=>{epoch.assertCurrent();this.#check();},trackTerminal:(terminal:Promise<void>)=>this.#trackTerminal(terminal)},txid);
     epoch.assertCurrent();this.#check();
     if(probe.state==='pending'||probe.state==='unreachable'){this.#waitDeposit(probe.state,probe.confirmations);return;}
    }
    this.#depositWait=null;
   }
   if(action!=='observe-deposit'){await this.#confirm(action,epoch);epoch.assertCurrent();if(this.#wallet)await authorizeOperation('send',this.#wallet,recoveryLabels(this.#pair)[action],epoch.signal);epoch.assertCurrent();}
   this.#check();
   const startAction=():FollowerFundingActionScope=>{
    this.#check();epoch.assertCurrent();const wall=Date.now(),mono=performance.now(),deadline=Math.min(wall+30000,this.#until*1000),monotonicDeadline=mono+deadline-wall;
    let lastWall=wall,lastMono=mono;
    const current:FollowerFundingActionScope=Object.freeze({kind:action,signal:epoch.signal,deadline,monotonicDeadline,assertCurrent:()=>{
     epoch.assertCurrent();this.#check();const now=Date.now(),nowMono=performance.now();
     if(this.#active!==current||!this.#busy||!Number.isSafeInteger(now)||now<lastWall||now>=deadline||!Number.isFinite(nowMono)||nowMono<lastMono||nowMono>=monotonicDeadline)return fail('recovery action expired');
     lastWall=now;lastMono=nowMono;epoch.assertCurrent();
    }});
    this.#active=current;this.#actionTimer=setTimeout(()=>{this.#suspended=true;this.#foreground.suspend();this.#emit();},Math.max(0,deadline-Date.now()));current.assertCurrent();return current;
   };
   if(this.#historical){
    await promptOperationPassword(recoveryLabels(this.#pair)[action],async password=>{
     const current=startAction();
     historicalPrepared??=this.#historical!.prepare(action);
     current.assertCurrent();entered=true;if(action.startsWith('dispatch-'))this.#dispatchAttempts.add(action);
     const raw=await this.#historical!.execute(historicalPrepared.reference,password);current.assertCurrent();
     this.#decode(action,raw,historicalPrepared.preview as unknown as ReturnType<typeof captureFollowerRecoveryAction>['preview']);current.assertCurrent();
    },epoch.signal,false);
   }else if(host&&prepared){const current=startAction();current.assertCurrent();entered=true;if(action.startsWith('dispatch-'))this.#dispatchAttempts.add(action);const raw=await executeFollowerRecoveryAction(host,prepared.reference);current.assertCurrent();this.#decode(action,raw,prepared.preview);current.assertCurrent();}
  });
  this.#track(work);
  const result=work.catch(async primary=>{
   // A native refusal stops and closes the native recovery owner, so the controller closes too. Remember a release
   // message that failed authentication for this swap so a reopened recovery does not offer it again.
   if(action==='prepare-claim'&&digest32&&releaseNotForThisSwap(primary)&&this.#metadata)rememberForeignRelease(this.#metadata.session32,digest32);
   if(action.startsWith('dispatch-')&&!entered&&isOperationCanceled(primary)){
    let current=false;try{this.#check();this.#foreground.assertCurrent();current=true;}catch{/* A stale owner must retire. */}
    if(current)throw primary;
   }
   try{await this.close();}catch(cleanup){throw new AggregateError([primary,cleanup],'Native recovery action and retirement failed');}throw primary;})
   .finally(()=>{frame?.fill(0);clearTimeout(this.#actionTimer);this.#actionTimer=undefined;this.#active=undefined;this.#busy=false;this.#emit();}).then(()=>{this.#check();});
  this.#emit();return result;
 }
 /** The same-profile native recovery owner remains read-only for this observation. */
 observeClaimCredit():Promise<void>{
  this.#check();if(this.#busy||this.#suspended||this.#emitting||!this.#handle||!this.#claimCreditAvailable||this.#historical)return Promise.reject(new Error('This checkpoint has no verifiable claim receipt.'));
  const host=this.#handle.host;this.#busy=true;this.#claimCredit=null;if(this.#phase==='completed')this.#phase='broadcast';
  const work=Promise.resolve().then(async()=>{
   this.#check();this.#foreground.assertCurrent();const epoch=this.#foreground.capture(),wall=Date.now(),mono=performance.now();
   const deadline=Math.min(wall+30000,this.#until*1000),monotonicDeadline=mono+deadline-wall;let lastWall=wall,lastMono=mono;
   const action:FollowerFundingActionScope=Object.freeze({kind:'observe-claim-credit',signal:epoch.signal,deadline,monotonicDeadline,assertCurrent:()=>{
    epoch.assertCurrent();this.#check();const now=Date.now(),nowMono=performance.now();
    if(this.#active!==action||!this.#busy||!Number.isSafeInteger(now)||now<lastWall||now>=deadline||!Number.isFinite(nowMono)||nowMono<lastMono||nowMono>=monotonicDeadline)return fail('claim observation expired');
    lastWall=now;lastMono=nowMono;
   }});
   this.#active=action;this.#actionTimer=setTimeout(()=>{this.#suspended=true;this.#foreground.suspend();this.#emit();},Math.max(0,deadline-Date.now()));
   action.assertCurrent();this.#claimCredit=await observeFollowerClaimCredit(host);action.assertCurrent();
   this.#phase=this.#claimCredit.state==='verified'?'completed':this.#phase==='completed'?'broadcast':this.#phase;
  });
  this.#track(work);const result=work.catch(async primary=>{try{await this.close();}catch(cleanup){throw new AggregateError([primary,cleanup],'Claim observation and retirement failed');}throw primary;})
   .finally(()=>{clearTimeout(this.#actionTimer);this.#actionTimer=undefined;this.#active=undefined;this.#busy=false;this.#emit();});this.#emit();return result;
 }
 addMessage(text:string):void{this.#check();this.#foreground.assertCurrent();if(this.#handle?.receiptOnly||this.#busy||typeof text!=='string')return fail('message unavailable');
  const wire=new TextEncoder().encode(text);let retained=false;
  try{if(!wire.length||wire.length>72*1024)return fail('message bounds');const event=json(text,72*1024);if(typeof event.id!=='string'||!/^[0-9a-f]{64}$/.test(event.id))return fail('message encoding');
   const digest32=hash(wire);if(this.#messages.has(digest32))return;
   // A release that already failed authentication for this swap is not offered again; say how many were skipped.
   if(this.#metadata&&isForeignRelease(this.#metadata.session32,digest32)){this.#skippedForeign++;this.#emit();return;}
   // The relay replays up to two days of history, oldest first, and holds other swaps' releases too. Keep the eight
   // newest so this swap's recent release is never crowded out by older ones, and list the newest first.
   const createdAt=Number.isSafeInteger(event.created_at)?event.created_at as number:0;
   if(this.#messages.size>=8){let oldest:string|undefined;for(const [key,time] of this.#messageTimes)if(oldest===undefined||time<this.#messageTimes.get(oldest)!)oldest=key;
    if(oldest===undefined||this.#messageTimes.get(oldest)!>=createdAt)return fail('message capacity');
    this.#messages.get(oldest)?.fill(0);this.#messages.delete(oldest);this.#messageTimes.delete(oldest);}
   this.#messages.set(digest32,wire);this.#messageTimes.set(digest32,createdAt);retained=true;this.#emit();
  }finally{if(!retained)wire.fill(0);}
 }
 scanMessages(urls:readonly string[]):void{this.#check();this.#foreground.assertCurrent();if(this.#handle?.receiptOnly)return fail('receipt checks only');if(this.#busy||this.#listening)return fail('busy');const relays=nativeMakerRelaySelection(urls),epoch=this.#foreground.capture();
  const relay=new NativeMakerRelay({signal:epoch.signal,historyStart:Math.max(0,Math.floor(Date.now()/1000)-172800),assertCurrent:()=>{epoch.assertCurrent();this.#check();},trackTerminal:terminal=>this.#trackTerminal(terminal)},relays);
  this.#relays.add(relay);
  try{const listener=relay.listen(message=>{try{this.addMessage(new TextDecoder('utf-8',{fatal:true}).decode(message.wire));}catch{/* Unverified ingress cannot authorize a recovery transition. */}},NATIVE_PEER_LISTEN_SECONDS);
   epoch.assertCurrent();this.#check();this.#listening=true;this.#messageScan='listening';
   const terminal=(async()=>{let outcome:NativeFollowerRecoveryView['messageScan']='unknown',primary:unknown;
    try{outcome=await listener.done;}catch(error){primary=error;}
    const cleanup=await Promise.allSettled([listener.close(),relay.close()]);const failures=cleanup.flatMap(row=>row.status==='rejected'?[row.reason]:[]);
    this.#listening=false;this.#messageScan=primary||failures.length?'unknown':outcome;if(!failures.length)this.#relays.delete(relay);this.#emit();
    if(primary||failures.length)throw new AggregateError([...(primary?[primary]:[]),...failures],'Recovery relay outcome or retirement is unknown');
   })();this.#trackTerminal(terminal);this.#emit();
  }catch(primary){this.#messageScan='unknown';const terminal=relay.close().then(()=>{this.#relays.delete(relay);});this.#trackTerminal(terminal);throw primary;}
 }
 async suspendForeground():Promise<void>{if(this.#closing)return this.#closing;this.#suspended=true;this.#claimCredit=null;if(this.#phase==='completed')this.#phase='broadcast';this.#foreground.suspend();
  const results=await Promise.allSettled([...[...this.#relays].map(relay=>relay.close()),...this.#terminals]);if(results.some(row=>row.status==='rejected'))return fail('relay retirement');this.#listening=false;this.#emit();}
 resumeForeground():void{this.#check();if(this.#busy||this.#relays.size||this.#terminals.size)return fail('retirement pending');this.#foreground.resume();this.#suspended=false;this.#emit();}
 close():Promise<void>{if(this.#closing)return this.#closing;let resolve!:()=>void,reject!:(error:unknown)=>void;this.#closing=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
  this.#claimCredit=null;clearTimeout(this.#timer);clearTimeout(this.#actionTimer);this.#foreground.close();this.#scope.signal.removeEventListener('abort',this.#abort);
  for(const wire of this.#messages.values())wire.fill(0);this.#messages.clear();this.#messageTimes.clear();this.#emit();
  void(async()=>{await this.#opening?.catch(()=>{});await Promise.all([...this.#jobs]);
   const results=await Promise.allSettled([this.#handle?this.#handle.close():this.#historical?this.#historical.close():Promise.resolve(),...[...this.#relays].map(relay=>relay.close()),...this.#terminals]);
   const failures=results.flatMap(row=>row.status==='rejected'?[row.reason]:[]);try{this.#codec?.close();}catch(error){failures.push(error);}
   this.#listeners.clear();if(failures.length)throw new AggregateError(failures,'Native recovery retirement failed');
  })().then(resolve,reject);return this.#closing;
 }
}
