/** Fundless genuine wallet/native settlement controller qualification. Loopback only. */
import { initializeWithArtifactDigest } from '../../wasm/src/index';
import { authoritativeChromeStorage } from './authoritative-chrome-storage';
import { api, writeBackendConfig } from '../../core/src/index';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import {creditFixtureBlock} from './native-first-leader-credit-fixture';
import { NativeMakerInbox } from '../../extension/src/popup/native-maker-inbox';
/** Public synthetic inclusion for an actual fixture-submitted native wire; no signature is invented. */
export function submittedCreditEvidence(wire:string,transaction:string,tipHeight:number){
 const inclusion=creditFixtureBlock(100,[transaction]),tip=creditFixtureBlock(tipHeight,[]);
 return {schema_version:1 as const,transaction,transaction_blob:wire,inclusion_height:100,output_indices:[1,2],tip_height:tipHeight,tip_hash:tip.hash,blocks:[inclusion,tip],outputs:[],ring:[]};
}
const check = (value:unknown,cause:string):void => {if(!value)throw new Error(cause);};
const wait=async(predicate:()=>boolean,cause:string)=>{const end=performance.now()+15000;while(!predicate()){if(performance.now()>end)throw new Error(cause);await new Promise(r=>setTimeout(r,5));}};
type TimingOperation='artifact-initialization'|'synthetic-wallet-create'|'wallet-session-signing'|'native-ready-protocol'|'wallet-password-verify'|'native-connect'|'native-bid'|'native-public-inspection'|'native-leader-prepare'|'native-leader-materialize'|'native-ready-prepare'|'settlement-store-enroll'|'native-capsule-prepare';
const timing=(operation:TimingOperation,edge:'begin'|'end')=>console.info('smirk-settlement-timing:'+JSON.stringify({operation,edge,monotonicMs:Math.floor(performance.now())}));
async function measured<T>(operation:TimingOperation,work:()=>Promise<T>):Promise<T>{timing(operation,'begin');try{return await work();}finally{timing(operation,'end');}}
function measuredSync<T>(operation:TimingOperation,work:()=>T):T{timing(operation,'begin');try{return work();}finally{timing(operation,'end');}}
async function fixedPeer(kind:'connect'|'bid'|'msg3'|'claim',input:Record<string,unknown>):Promise<unknown>{
 const surface=globalThis as typeof globalThis&{__smirkContinuationPeer?:(job:Record<string,unknown>)=>Promise<unknown>;__smirkOwnerPhase?:(phase:string)=>Promise<void>};
 check(typeof surface.__smirkContinuationPeer==='function'&&typeof surface.__smirkOwnerPhase==='function','public_peer_unavailable');
 await surface.__smirkOwnerPhase!({connect:'leader_connect',bid:'leader_bid',msg3:'continuation_msg3',claim:'continuation_msg3'}[kind]);
 return surface.__smirkContinuationPeer!({schema:1,id:{connect:1,bid:2,msg3:3,claim:4}[kind],kind,...input});
}
function peerWire(value:unknown):Uint8Array{check(Array.isArray(value)&&value.length>0&&value.length<=72*1024&&value.every(byte=>Number.isInteger(byte)&&byte>=0&&byte<=255),'public_peer_wire');return Uint8Array.from(value as number[]);}
function memoryChrome(){
 const listeners=new Set<(changes:Record<string,unknown>,area:string)=>void>();
 const emit=(keys:string[],name:string)=>{const changes=Object.fromEntries(keys.map(key=>[key,{}]));for(const fn of listeners)fn(changes,name);};
 const local=authoritativeChromeStorage('smirk-owner-fixture-platform-storage-v1',keys=>emit(keys,'local')).area;
 // Session data belongs to this disposable harness context and does not enroll.
 const data=new Map<string,unknown>();
 const session={
  async get(key:string){return data.has(key)?{[key]:structuredClone(data.get(key))}:{};},
  async set(values:Record<string,unknown>){for(const [key,value]of Object.entries(values))data.set(key,structuredClone(value));emit(Object.keys(values),'session');},
  async remove(key:string){data.delete(key);emit([key],'session');},
 };
 Object.assign(globalThis,{chrome:{runtime:{getURL:()=>new URL('/smirk_wasm_bg.wasm',location.href).href},storage:{local,session,onChanged:{addListener:(fn:never)=>listeners.add(fn),removeListener:(fn:never)=>listeners.delete(fn)}}}});
}

/** Instrument actual IDB entry points only during synchronous, authority-free inspection. */
function withoutInspectionEffects<T>(work:()=>T):T {
 const prototype=IDBObjectStore.prototype;
 const descriptors=['put','add','delete','clear'].map(name=>{
  const descriptor=Object.getOwnPropertyDescriptor(prototype,name);if(!descriptor||typeof descriptor.value!=='function')throw new Error('candidate_idb_instrumentation');return{name,descriptor};
 });
 let writes=0;const signed=walletSigns;let result!:T;
 try{
  for(const{name,descriptor}of descriptors)Object.defineProperty(prototype,name,{...descriptor,value:function(this:IDBObjectStore,...args:unknown[]){writes++;return Reflect.apply(descriptor.value,this,args);}});
  result=measuredSync('native-public-inspection',work);
 }finally{for(const{name,descriptor}of descriptors)Object.defineProperty(prototype,name,descriptor);}
 check(writes===0&&walletSigns===signed,'candidate_side_effect');return result;
}
function inspectCandidateWithoutEffects(kind:'connect'|'bid'|'msg3',wires:readonly Uint8Array[],inspect:()=>import('../../extension/src/popup/protocol-owner').NativePeerCandidate,rejects:readonly (()=>unknown)[]):void {
 withoutInspectionEffects(()=>{
  for(const reject of rejects){let refused=false;try{reject();}catch{refused=true;}check(refused,'candidate_bad_accepted');}
  const first=inspect(),second=inspect();
  check(first.schema===1&&first.kind===kind&&/^[0-9a-f]{64}$/.test(first.digest32)&&JSON.stringify(first)===JSON.stringify(second),'candidate_repeat_changed');
  const expiry=Math.min(...wires.map(wire=>{const event=JSON.parse(new TextDecoder().decode(wire)) as {tags:string[][]};const tags=event.tags.filter(tag=>tag[0]==='expiration');check(tags.length===1&&tags[0]!.length===2,'candidate_expiry_source');const value=Number(tags[0]![1]);check(Number.isSafeInteger(value),'candidate_expiry_source');return value;}));
  check(Number.isSafeInteger(first.validUntil)&&first.validUntil>Math.floor(Date.now()/1000)&&first.validUntil<=expiry,'candidate_expiry_widened');
 });
}

let phase='initialize',walletSigns=0,nativeCloses=0,nativeFrees=0;let nativeAcquired=false;let lateAcquisition=false;let acquiredPublic:{session32:string;graphDigest32:string;capsuleDigest32:string}|undefined;
export const currentPhase=()=>phase;
let fundedDiagnostic:(error:unknown)=>unknown=()=>undefined;
export const currentFundedPreparationDiagnostic=(error:unknown)=>fundedDiagnostic(error);
interface PublicCase {schema:1;mode:'ready-only'|'funding-unknown'|'watch-missing-ltc'|'watch-false-wow'|'watch-ltc-404'|'complete-sweep'|'late-funding-headers'|'late-funding-body'|'late-acquisition'|'late-wrapper-expiry'|'stale-preflight-funding';id:string;session32:string;graphDigest32:string;capsuleDigest32:string;properties:string[]}
interface NativeFixture {fixtureWowEvidence(ring:boolean):Uint8Array;fixtureLtcEvidence(height:bigint,refund:Uint8Array,claim:Uint8Array):Uint8Array}
let nativeCase:NativeFixture|undefined;
const empty=new Uint8Array();
async function installPreflightSource(){check(nativeCase,'native_preflight_fixture');const source=JSON.parse(new TextDecoder().decode(nativeCase!.fixtureLtcEvidence(105n,empty,empty)));source.lock=null;source.refund=null;source.claim=null;source.unspent.lock.rows=[];source.unspent.refund.rows=[];await control({ltc:source});}

async function button(id:string){await wait(()=>!!document.querySelector(`[data-testid="${id}"]`),'control_missing');document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click();}
async function approvePassword(password:string){await wait(()=>!!document.querySelector('[data-testid="operation-password"]'),'password_control_missing');const input=document.querySelector<HTMLInputElement>('[data-testid="operation-password"]')!;input.value=password;input.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>setTimeout(r,0));await button('operation-password-confirm');}
async function approved<T>(work:Promise<T>,password:string,control='protocol-stage-confirm',rounds=1,beforeConsent?:()=>Promise<void>):Promise<T>{
 // A refused operation must win over waiting for a control it will never render.
 let rejected!:(error:unknown)=>void;const failure=new Promise<never>((_resolve,reject)=>{rejected=reject;});void failure.catch(()=>{});void work.catch(rejected);
 for(let round=0;round<rounds;round++){await Promise.race([wait(()=>!!document.querySelector(`[data-testid="${control}"]`),'control_missing'),failure]);await beforeConsent?.();await Promise.race([button(control),failure]);await Promise.race([approvePassword(password),failure]);}return work;
}
async function control(body:unknown):Promise<void>{const response=await fetch('/fixture/control',{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'}});check(response.ok,'fixture_control_refused');}
async function stats():Promise<{fundingPosts:number;refundPosts:number;wowPosts:number;wowReads:number;ringReads:number;watchPosts:number;capabilitiesReads:number;ltcReads:number;relayConnections:number;eventsCount:number;wireDigests:string[]}>{const response=await fetch('/fixture/stats');check(response.ok,'fixture_stats_refused');return response.json();}
async function initializeFixture(){memoryChrome();const {Transaction}=await import('@scure/btc-signer');const sign=Transaction.prototype.signIdx;Transaction.prototype.signIdx=function(...args:Parameters<typeof sign>){walletSigns++;return sign.apply(this,args);};const response=await fetch('/smirk_wasm_bg.wasm',{cache:'no-store'});check(response.ok,'wallet_artifact');await initializeWithArtifactDigest(await response.arrayBuffer());const native=await import('@smirk/internal/protocol-owner-wasm') as Awaited<typeof import('@smirk/internal/protocol-owner-wasm')>&{
 owned_messaging_discovery():string;
 owned_leader_funded_peer_claim(msg4:Uint8Array,msg5:Uint8Array,now:bigint):Uint8Array;
 owned_leader_continuation_connect(offer:Uint8Array,now:bigint):Uint8Array;
 owned_leader_continuation_bid(ack:Uint8Array,now:bigint):Uint8Array[];
 owned_leader_continuation_msg3(frames:Uint8Array[],graph:Uint8Array,destination:Uint8Array,now:bigint):Uint8Array;
};await native.default();
 const prepare=native.PlatformOwnedJournal.prototype.prepareFundedLeader!;check(typeof prepare==='function','funded_native_artifact');
 native.PlatformOwnedJournal.prototype.prepareFundedLeader=async function(...args:Parameters<typeof prepare>){const result=await prepare.apply(this,args);nativeCase=result as unknown as NativeFixture;nativeAcquired=true;const metadata=JSON.parse(result.metadata());acquiredPublic={session32:metadata.session32,graphDigest32:metadata.graphDigest32,capsuleDigest32:metadata.capsuleDigest32};if(lateAcquisition){await new Promise(resolve=>setTimeout(resolve,31000));}return result;};
 const nativeClose=native.PlatformLeaderSettlement.prototype.close,nativeFree=native.PlatformLeaderSettlement.prototype.free;native.PlatformLeaderSettlement.prototype.close=function(){nativeCloses++;return nativeClose.call(this);};native.PlatformLeaderSettlement.prototype.free=function(){nativeFrees++;return nativeFree.call(this);};
 const open=native.PlatformLeaderSettlement.open;native.PlatformLeaderSettlement.open=async function(...args:Parameters<typeof open>){const result=await open.apply(this,args);nativeCase=result as unknown as NativeFixture;return result;};
 return native;}
function gate(){let resolve!:()=>void;return{promise:new Promise<void>(r=>{resolve=r;}),resolve:()=>resolve()};}
function delayedFundingDelivery(kind:'headers'|'body'){
 const original=globalThis.fetch,entered=gate(),release=gate();
 globalThis.fetch=(async(...args:Parameters<typeof fetch>)=>{
   const request=args[0],url=typeof request==='string'?request:request instanceof URL?request.href:request.url;
   const response=await original(...args);
   if(!url.endsWith('/wallet/utxo/broadcast'))return response;
   if(kind==='headers'){entered.resolve();await release.promise;return response;}
   const reader=response.body!.getReader();let canceled=false;
   const body=new ReadableStream<Uint8Array>({async pull(controller){try{const value=await reader.read();entered.resolve();await release.promise;if(canceled)return;if(value.done)controller.close();else controller.enqueue(value.value);}catch(error){if(!canceled)controller.error(error);}},
     async cancel(){canceled=true;await release.promise;await reader.cancel();}});
   return new Response(body,{status:response.status,headers:response.headers});
 }) as typeof fetch;
 return{entered:entered.promise,release:release.resolve,restore(){release.resolve();globalThis.fetch=original;}};
}
async function retainedSignedFunding(wallet:import('../../core/src/keystore').UnlockedWallet,keystore:import('../../core/src/keystore').WalletKeystore):Promise<boolean>{
 const {LTC_LEDGER_DB}=await import('../../core/src/payments/utxo-spend-ledger');const codec=await keystore.captureLtcLedgerCodec(wallet);
 const value=await new Promise<Parameters<typeof codec.open>[0]>((yes,no)=>{const open=indexedDB.open(LTC_LEDGER_DB,1);open.onerror=()=>no(new Error('ledger_open'));open.onsuccess=()=>{const db=open.result,tx=db.transaction('wallets'),read=tx.objectStore('wallets').get(codec.namespace);tx.oncomplete=()=>{db.close();yes(read.result);};tx.onabort=()=>{db.close();no(new Error('ledger_read'));};};});
 return codec.open(value).operations.some(op=>op.attempted&&['Unknown','ExactBroadcastIntent','Submitted'].includes(op.state)&&typeof op.wire==='string'&&op.wire.length>0&&typeof op.txid==='string');
}
const proposal=()=>({protocol_version:'8',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',time_valid:'3600',lock_type:'2',lock_value:'172800',swap_type:'5',message_nets:'nostr',fee_from:'1000',fee_to:'260000000',deadline:String(Math.floor(Date.now()/1000)+7200)});
async function savedFileFlow(settlement:import('../../extension/src/popup/protocol-owner').OwnedSettlementHandle,journal:{suspendForeground():Promise<void>;resumeForeground():void},password:string,signal:AbortSignal):Promise<void>{
 let pending=false,reopening=false,blurred=false,pause:Promise<void>|undefined;
 const status=document.createElement('output');status.dataset.testid='settlement-file-state';document.body.append(status);
 const publish=()=>{status.dataset.phase=settlement.readyBackupFileView().phase;status.dataset.pending=String(pending);status.dataset.blur=String(blurred);};
 const blur=(event:Event)=>{if(event.isTrusted&&pending&&reopening){blurred=true;pause??=journal.suspendForeground();void pause.catch(()=>{});publish();}};
 window.addEventListener('blur',blur);
 const action=(name:'save'|'reopen'|'verify')=>new Promise<void>((resolve,reject)=>{
  const node=document.createElement('button');node.type='button';node.dataset.testid='settlement-file-'+name;node.textContent=name;let used=false;
  const finish=(error?:unknown)=>{signal.removeEventListener('abort',abort);node.remove();error===undefined?resolve():reject(error);};
  const abort=()=>finish(new Error('saved_file_canceled'));signal.addEventListener('abort',abort,{once:true});
  node.addEventListener('click',event=>{try{check(event.isTrusted&&!used&&!signal.aborted&&document.hasFocus(),'saved_file_gesture');used=true;node.disabled=true;pending=true;reopening=name==='reopen';if(reopening){pause??=journal.suspendForeground();void pause.catch(()=>{});}publish();
   const work=name==='save'?settlement.saveReadyBackupFile():name==='reopen'?settlement.reopenReadyBackupFile():(async()=>{check(pause,'saved_file_suspension');await pause;journal.resumeForeground();const verifying=settlement.verifyReadyBackupFile();void verifying.catch(()=>{});await approvePassword(password);await verifying;})();
   void work.then(()=>{pending=false;reopening=false;publish();finish();},error=>{pending=false;reopening=false;publish();finish(error);});
  }catch(error){finish(error);}});document.body.append(node);publish();
 });
 try{phase='backup_save';await action('save');phase='backup_reopen';await action('reopen');phase='backup_verify';await action('verify');check(settlement.readyBackupFileView().phase==='verified','saved_file_not_verified');}
 finally{window.removeEventListener('blur',blur);status.remove();await pause;}
}
export async function run(input:{password:string;mode:PublicCase['mode'];relay:string}):Promise<PublicCase>{
 check(typeof input.password==='string'&&input.password.length===64,'fixture_password');lateAcquisition=input.mode==='late-acquisition';const native=await measured('artifact-initialization',initializeFixture);
 const {storage,walletKeystore}=await import('../../extension/src/popup/singletons');
 const verifyPassword=walletKeystore.verifyPassword.bind(walletKeystore);walletKeystore.verifyPassword=(...args:Parameters<typeof verifyPassword>)=>measured('wallet-password-verify',()=>verifyPassword(...args));
 const {chainProviders}=await import('../../core/src/chain/registry');const {SmirkUtxoProvider,SmirkLwsProvider}=await import('../../core/src/chain/smirk-backend');const owner=await import('../../extension/src/popup/protocol-owner');fundedDiagnostic=error=>owner.ProtocolOwnerRefusal.fundedPreparationDiagnostic(error);
 phase='wallet';const lifetime=new AbortController(),creation=await measured('synthetic-wallet-create',()=>walletKeystore.createSyntheticLeaderQualification(input.password,lifetime.signal)),wallet=walletKeystore.getUnlocked()!;check(wallet.sessionSecrets===undefined,'fresh_wallet_scoped_keys');
 const config={url:location.origin+'/api/v1',apiStyle:'namespaced' as const,chosenAt:Date.now()};api.setBaseUrl(config.url);api.setWalletApiStyle(config.apiStyle);await writeBackendConfig(storage,config);
 chainProviders.setUtxo('ltc',new SmirkUtxoProvider('ltc',api));chainProviders.setLws('wow',new SmirkLwsProvider('wow',api));await walletKeystore.installLtcSpendLedger(wallet);
 await storage.set('smirk.security.operation-password.v1',{requirePasswordForSends:true,requirePasswordForSigning:false});
 let journal:Awaited<ReturnType<typeof owner.createSyntheticSettlementQualificationJournal>>|undefined,settlement:import('../../extension/src/popup/protocol-owner').OwnedSettlementHandle|undefined;
 try{
 timing('native-ready-protocol','begin');
 phase='original_owner';journal=await approved(owner.createSyntheticSettlementQualificationJournal(creation,proposal(),[input.relay],lifetime.signal),input.password,'protocol-owner-confirm');
 phase='offer';const offer=await approved(journal.prepareOfferOnce!(native.owned_messaging_discovery()),input.password,'protocol-messaging-confirm');
 phase='connect';const connect=peerWire(await measured('native-connect',()=>fixedPeer('connect',{offer:Array.from(offer.wire),now:String(Math.floor(Date.now()/1000))})));
 if(input.mode==='ready-only'){
  phase='candidate_connect';
  check(typeof journal.inspectConnect==='function','candidate_connect_api_absent');
  inspectCandidateWithoutEffects('connect',[connect],()=>journal!.inspectConnect!(connect),[()=>journal!.inspectConnect!(new Uint8Array([0]))]);
 }
 const ack=await approved(journal.answerConnectOnce!(connect),input.password);
 phase='created';const peerBid=await measured('native-bid',()=>fixedPeer('bid',{ack:Array.from(ack.wire),now:String(Math.floor(Date.now()/1000))}));check(Array.isArray(peerBid)&&peerBid.length===5,'public_peer_bid');const bid=(peerBid as unknown[]).map(peerWire);
 if(input.mode==='ready-only'){
  phase='candidate_bid';
  check(typeof journal.inspectFollowerCandidate==='function','candidate_bid_api_absent');
  const duplicate=bid.slice(1).map(part=>new Uint8Array(part));duplicate[1]=new Uint8Array(duplicate[0]!);
  inspectCandidateWithoutEffects('bid',bid,()=>journal!.inspectFollowerCandidate!(bid[0]!,bid.slice(1)),[
   ()=>journal!.inspectFollowerCandidate!(new Uint8Array([0]),bid.slice(1)),()=>journal!.inspectFollowerCandidate!(bid[0]!,duplicate)]);
 }
 let selectedBid=bid[0]!,selectedSplits:readonly Uint8Array[]=bid.slice(1);
 if(input.mode==='ready-only'){
  phase='follower_message_inbox';check(typeof journal.inspectFollowerMessage==='function','follower_message_api_absent');
  const bundle=withoutInspectionEffects(()=>{
   const inbox=new NativeMakerInbox(journal!);
   try{
    let refused=false;try{inbox.receive(new Uint8Array([0]));}catch{refused=true;}check(refused&&inbox.summaries().length===0,'inbox_bad_frame_retained');
    for(const index of [4,2,3,1]){const state=inbox.receive(bid[index]!);check(state.state==='incomplete'&&!state.hasBid,'inbox_orphan_admitted');}
    const duplicate=inbox.receive(bid[1]!);check(duplicate.state==='incomplete'&&!duplicate.hasBid,'inbox_duplicate_admitted');
    const grouped=inbox.receive(bid[0]!);check(grouped.state==='complete-unverified'&&grouped.hasBid,'inbox_missing_complete');
    const verified=inbox.verify(grouped.parentId28);check(verified.kind==='bid'&&inbox.summaries()[0]?.state==='verified','inbox_not_verified');
    const selected=inbox.verifiedBundle(grouped.parentId28);
    check(bytesToHex(selected.bid)===bytesToHex(bid[0]!)&&selected.splits.every((frame,index)=>bytesToHex(frame)===bytesToHex(bid[index+1]!)),'inbox_wire_retargeted');
    return selected;
   }finally{inbox.close();}
  });
  selectedBid=bundle.bid;selectedSplits=bundle.splits;
 }
 const preview=await measured('native-leader-prepare',()=>approved(journal!.prepareLeaderOnce!(selectedBid,selectedSplits),input.password,'protocol-leader-confirm'));
 phase='catalog';await approved(journal.enrollRecoveryCatalog!(),input.password);
 phase='materialize';const messages=await measured('native-leader-materialize',()=>approved(journal!.materializeLeader!(),input.password));
 const {Address,OutScript}=await import('@scure/btc-signer');const destination=OutScript.encode(Address({bech32:'ltc',pubKeyHash:48,scriptHash:50,wif:176}).decode(wallet.addresses.ltc)).slice(2);
 const msg3=peerWire(await fixedPeer('msg3',{frames:messages.envelopes.map(v=>Array.from(v.wire)),graphDigest32:preview.graphDigest32,destination20:bytesToHex(destination),now:String(Math.floor(Date.now()/1000))}));
 if(input.mode==='ready-only'){
  phase='candidate_msg3';
  check(typeof journal.inspectLeaderRecovery==='function','candidate_msg3_api_absent');
  inspectCandidateWithoutEffects('msg3',[msg3],()=>journal!.inspectLeaderRecovery!(msg3),[()=>journal!.inspectLeaderRecovery!(new Uint8Array([0]))]);
 }
 phase='ready_v5';const prepared=await measured('native-ready-prepare',()=>approved(journal!.prepareLeaderRecovery!(msg3),input.password));check(prepared.fundingReady===false,'ready_authority_widened');
 phase='settlement_enroll';await measured('settlement-store-enroll',()=>approved(journal!.enrollSettlementStore!(),input.password));
 const policy=JSON.stringify({schema:1,wowDestination:wallet.addresses.wow,wowMaxFee:'1000000000',wowFeePerWeight:'1',wowFeeMask:'1',wowRestoreOrigin:'10',fundingValidUntil:String(Math.floor(Date.now()/1000)+600),wowMinConfirmations:10,ltcLockMinConfirmations:6,ltcReleaseMarginSeconds:3600,refundSpendMinConfirmations:6});
 phase='capsule';if(input.mode==='late-wrapper-expiry'){
   const signal=walletKeystore.captureSessionSignal(wallet),captureSignal=walletKeystore.captureSessionSignal.bind(walletKeystore),add=signal.addEventListener;
   const own=Object.getOwnPropertyDescriptor(performance,'now'),mono=performance.now.bind(performance);let offset=0,armed=false,fired=false;
   Object.defineProperty(performance,'now',{configurable:true,value:()=>mono()+offset});
   walletKeystore.captureSessionSignal=((...args:Parameters<typeof captureSignal>)=>{const actual=captureSignal(...args);if(nativeAcquired)armed=true;return actual;}) as typeof walletKeystore.captureSessionSignal;
   signal.addEventListener=function(...args:Parameters<typeof add>){const value=add.apply(this,args);if(armed&&!fired&&args[0]==='abort'){fired=true;offset+=31000;}return value;};
   try{
     let refused=false;try{settlement=await measured('native-capsule-prepare',()=>approved(journal!.prepareFundedLeader!(policy,[input.relay]),input.password,'settlement-approve'));}catch{refused=true;}
     check(refused&&fired&&nativeCloses===1&&nativeFrees===1,'late_wrapper_not_retired_once');
     const ids=await owner.listNativeSettlements();check(ids.length===1&&acquiredPublic,'late_case_missing');await walletKeystore.lock();await new Promise(r=>setTimeout(r,20));check(nativeCloses===1&&nativeFrees===1,'wallet_lock_double_freed_wrapper');check(walletSigns===0&&(await stats()).fundingPosts===0,'late_wrapper_funded');
     phase='complete';return{schema:1,mode:input.mode,id:ids[0]!,...acquiredPublic!,properties:['controlled monotonic expiry at actual wallet-signal listener registration after genuine native return closes/frees the wrapper once; subsequent real wallet lock cannot double free or fund it']};
   }finally{walletKeystore.captureSessionSignal=captureSignal;signal.addEventListener=add;if(own)Object.defineProperty(performance,'now',own);else Reflect.deleteProperty(performance,'now');}
 }
 if(input.mode==='late-acquisition'){
   let refused=false;try{settlement=await measured('native-capsule-prepare',()=>approved(journal!.prepareFundedLeader!(policy,[input.relay]),input.password,'settlement-approve'));}catch{refused=true;}
   check(refused&&acquiredPublic&&nativeCloses>0&&nativeFrees>0,'late_native_exposure_not_retired');check(walletSigns===0&&(await stats()).fundingPosts===0,'late_acquisition_funded');
   const ids=await owner.listNativeSettlements();check(ids.length===1,'late_case_missing');phase='complete';return{schema:1,mode:input.mode,id:ids[0]!,...acquiredPublic!,properties:['actual native capsule acquisition completes, real31second expiry suppresses exposure, and the newly acquired native handle is closed and freed before any wallet signature or POST']};
 }
 settlement=await measured('native-capsule-prepare',()=>approved(journal!.prepareFundedLeader!(policy,[input.relay]),input.password,'settlement-approve'));check(nativeCase,'genuine_native_case');
 timing('native-ready-protocol','end');
 phase='watch_preflight_source';const preflight=JSON.parse(new TextDecoder().decode(nativeCase!.fixtureLtcEvidence(105n,empty,empty)));preflight.lock=null;preflight.refund=null;preflight.claim=null;preflight.unspent.lock.rows=[];preflight.unspent.refund.rows=[];await control({ltc:preflight});
 if(input.mode.startsWith('watch-')){
   const before=JSON.parse(settlement.metadata()) as {session32:string;graphDigest32:string;capsuleDigest32:string};const ids=await owner.listNativeSettlements();check(ids.length===1,'case_discovery');
   await control({capabilityMode:input.mode,ltcUnavailable:input.mode==='watch-ltc-404'});
   phase='watch_refusal';let refused=false;try{await approved(settlement.registerWowWatch(),input.password,'settlement-approve');}catch{refused=true;}check(refused,'watch_preflight_accepted');
   phase='first_funding_refusal';let fundingRefused=false;try{await settlement.fundLock();}catch{fundingRefused=true;}check(fundingRefused,'funding_without_preflight');
   const observed=await stats();check(observed.fundingPosts===0&&walletSigns===0,'failed_preflight_signed_or_posted');if(input.mode!=='watch-ltc-404')check(observed.watchPosts===0,'failed_capability_disclosed_view');check(observed.capabilitiesReads>0,'capability_guard_not_reached');if(input.mode==='watch-ltc-404')check(observed.ltcReads>0,'ltc_guard_not_reached');
   phase='complete';return{schema:1,mode:input.mode,id:ids[0]!,session32:before.session32,graphDigest32:before.graphDigest32,capsuleDigest32:before.capsuleDigest32,
     properties:[input.mode==='watch-ltc-404'?'actual native LTC source404 after privacy-consented watch registration refuses the first funding binding, wallet signature and funding POST':'actual captured capability GET refuses unavailable selected service before joint view disclosure, first wallet signature or funding POST']};
 }
 phase='watch';await approved(settlement.registerWowWatch(),input.password,'settlement-approve');
 const properties=['actual WalletKeystore, ChromeLocalStorage, IndexedDB and original native Ready V5 produce the sealed settlement capsule','separate genuine foreground password approval registers only the joint swap watch before funding'];
 if(input.mode==='ready-only')properties.push('genuine public CONNECT/BID+splits/MSG3 inspection rejects bad traffic then repeats the valid SAME-owner digest with bounded peer expiry, no actual IDB write entry points or wallet funding signatures; original authority then reaches Ready capsule and watch');
 if(input.mode==='ready-only')properties.push('actual same-owner follower frame routing feeds the bounded NativeMakerInbox with reordered orphan splits and duplicates before BID; complete groups remain unverified until explicit full R4 verification, exact copied frames revalidate then feed the original one-use producer without synchronous IDB writes or wallet funding signatures');
 if(input.mode!=='ready-only'){
   phase='backup_prepare';await approved(settlement.prepareReadyBackupFile(),input.password,'settlement-approve');
   await savedFileFlow(settlement,journal,input.password,lifetime.signal);
   check(settlement.readyBackupFileView().phase==='verified'&&walletSigns===0&&(await stats()).fundingPosts===0,'saved_file_not_prefunding');
   properties.push('same original native handle saves and reopens the encrypted recovery file through trusted browser controls and freshly verifies it before funding');
 }
 if(input.mode.startsWith('late-funding-')){
   const ids=await owner.listNativeSettlements(),metadata=JSON.parse(settlement.metadata()) as {session32:string;graphDigest32:string;capsuleDigest32:string};check(ids.length===1,'case_discovery');
   await installPreflightSource();const delayed=delayedFundingDelivery(input.mode==='late-funding-headers'?'headers':'body');let operation:Promise<unknown>|undefined;
   try{
     phase='funding_delivery_pending';operation=approved(settlement.fundLock(),input.password,'settlement-approve');void operation.catch(()=>{});await delayed.entered;
     check((await stats()).fundingPosts===1&&walletSigns===1,'late_funding_not_actual');
     phase='close_waits_funding_terminal';let closed=false;const closing=settlement.close().then(()=>{closed=true;},()=>{closed=true;});
     await new Promise(r=>setTimeout(r,30));check(!closed,'close_retired_live_funding_io');delayed.release();await closing;await operation.catch(()=>{});check(closed,'close_not_terminal');
     check(await retainedSignedFunding(wallet,walletKeystore),'close_lost_signed_intent');check(walletSigns===1&&(await stats()).fundingPosts===1,'close_duplicated_sign_or_post');
     settlement=undefined;phase='complete';return{schema:1,mode:input.mode,id:ids[0]!,session32:metadata.session32,graphDigest32:metadata.graphDigest32,capsuleDigest32:metadata.capsuleDigest32,
       properties:['actual signed loopback funding POST remains owned through injected deferred '+(input.mode==='late-funding-headers'?'fetch resolution':'ReadableStream body cleanup')+'; close waits for terminal cleanup and preserves exact durable intent']};
   }finally{delayed.restore();await operation?.catch(()=>{});}
 }
 if(input.mode==='funding-unknown'){
   phase='funding';await installPreflightSource();await control({fundingUnknown:true});const result=await approved(settlement.fundLock(),input.password,'settlement-approve');check(result.ok===false,'unknown_funding_acknowledged');
   const observed=await stats();check(observed.fundingPosts===1,'funding_post_duplicated');check(walletSigns===1,'funding_sign_count');
   const {LTC_LEDGER_DB}=await import('../../core/src/payments/utxo-spend-ledger');const codec=await walletKeystore.captureLtcLedgerCodec(wallet);
   const ledger=await new Promise<Parameters<typeof codec.open>[0]>((resolve,reject)=>{const open=indexedDB.open(LTC_LEDGER_DB,1);open.onerror=()=>reject(new Error('ledger_open'));open.onsuccess=()=>{const db=open.result,tx=db.transaction('wallets'),read=tx.objectStore('wallets').get(codec.namespace);tx.oncomplete=()=>{db.close();resolve(read.result);};tx.onabort=()=>{db.close();reject(new Error('ledger_read'));};};});
   const state=codec.open(ledger);check(state.operations.some(op=>op.state==='Unknown'&&op.attempted&&typeof op.wire==='string'&&op.wire.length>0),'unknown_exact_wire_missing');
   properties.push('actual reserved native funding plan is signed once, exact bytes are durably retained before one real loopback POST, and ambiguous HTTP leaves Unknown');
 }
 if(input.mode==='stale-preflight-funding'){
   phase='preflight_ages';const start=performance.now(),wall=Date.now();await new Promise(r=>setTimeout(r,31000));check(performance.now()-start>=30000&&Date.now()-wall>=30000,'preflight_did_not_age');
   await installPreflightSource();phase='funding_after_stale_preflight';const funded=await approved(settlement.fundLock(),input.password,'settlement-approve');check(funded.ok===true&&walletSigns===1&&(await stats()).fundingPosts===1,'fresh_postconsent_preflight_not_used');
   properties.push('actual31second old preflight does not block fresh consent while wire/funding deadlines remain live; post-consent watch/native preflight refresh permits one exact funding POST');
 }
 if(input.mode==='complete-sweep'){
   phase='funding';await installPreflightSource();const funded=await approved(settlement.fundLock(),input.password,'settlement-approve');check(funded.ok===true&&walletSigns===1,'funding_not_submitted');
   phase='ltc_confirmed';await control({ltc:JSON.parse(new TextDecoder().decode(nativeCase!.fixtureLtcEvidence(105n,empty,empty)))});
   phase='publish_msg4';const msg4=JSON.parse(await approved(settlement.publishMsg4(),input.password,'settlement-approve')) as {effects?:Array<{kind:string;state:string}>};check(msg4.effects?.some(e=>e.kind==='msg4'&&e.state==='submitted'),'msg4_not_submitted');check((await stats()).relayConnections>0&&(await stats()).eventsCount===1,'msg4_physical_relay_missing');
   phase='wow_deposit';const deposit=JSON.parse(new TextDecoder().decode(nativeCase!.fixtureWowEvidence(false))) as {transaction:string};await control({wow:deposit});
   await approved(settlement.observeWowDeposit(deposit.transaction),input.password,'settlement-approve');
   phase='wow_tip_advance';const advanced=JSON.parse(new TextDecoder().decode(nativeCase!.fixtureWowEvidence(false)));await control({wow:advanced,ltc:JSON.parse(new TextDecoder().decode(nativeCase!.fixtureLtcEvidence(105n,empty,empty)))});
   phase='release_msg5';const msg5=JSON.parse(await approved(settlement.releaseMsg5(),input.password,'settlement-approve')) as {effects?:Array<{kind:string;state:string}>};check(msg5.effects?.some(e=>e.kind==='msg5'&&e.state==='submitted'),'msg5_not_submitted');check((await stats()).eventsCount===2,'msg5_physical_relay_missing');
   const response=await fetch('/fixture/events');check(response.ok,'fixture_events');const events=await response.json() as string[];check(events.length===2,'fixed_msg4_msg5_missing');
   const claim=peerWire(await fixedPeer('claim',{msg4:Array.from(new TextEncoder().encode(events[0]!)),msg5:Array.from(new TextEncoder().encode(events[1]!)),now:String(Math.floor(Date.now()/1000))}));
   phase='claim_source';await control({ltc:JSON.parse(new TextDecoder().decode(nativeCase!.fixtureLtcEvidence(155n,empty,claim))),wow:JSON.parse(new TextDecoder().decode(nativeCase!.fixtureWowEvidence(true))),wowUnknown:true});
   phase='sweep_prepare';await approved(settlement.prepareWowSweep(),input.password,'settlement-approve');
   phase='sweep_unknown';const swept=JSON.parse(await approved(settlement.publishRecovery('wow-sweep'),input.password,'settlement-approve')) as {effects?:Array<{kind:string;state:string}>};check(swept.effects?.some(e=>e.kind==='wow-sweep'&&e.state==='unknown'),'sweep_unknown_missing');
   properties.push('actual signed MSG4/MSG5 traverse selected loopback WebSocket with exact bytes; native accepts advancing WOW tip with retained prior anchor',
     'actual retained follower derives a valid claim, private native extraction prepares and signs the exact22-member WOW sweep, and ambiguous loopback POST leaves its cached signed bytes');
 }
 phase='case_list';const ids=await owner.listNativeSettlements();check(ids.length===1,'case_discovery');const metadata=JSON.parse(settlement.metadata()) as {session32:string;graphDigest32:string;capsuleDigest32:string};
 await settlement.close();settlement=undefined;await journal.close();journal=undefined;await walletKeystore.lock();phase='complete';
 return {schema:1,mode:input.mode,id:ids[0]!,session32:metadata.session32,graphDigest32:metadata.graphDigest32,capsuleDigest32:metadata.capsuleDigest32,properties};
 }finally{lifetime.abort();await settlement?.close().catch(()=>{});await journal?.close().catch(()=>{});await walletKeystore.lock();}
}
export async function reopen(input:{password:string;expected:PublicCase;relay:string}):Promise<string[]>{
 await initializeFixture();const {storage,walletKeystore}=await import('../../extension/src/popup/singletons');const owner=await import('../../extension/src/popup/protocol-owner');
 const {readBackendConfig,applyBackendConfig}=await import('../../core/src/api/backend-config');const saved=await readBackendConfig(storage);check(saved,'saved_backend_missing');applyBackendConfig(saved!);
 phase='cold_unlock';await walletKeystore.unlock(input.password);const ids=await owner.listNativeSettlements();check(ids.includes(input.expected.id),'cold_case_missing');
 let handle:Awaited<ReturnType<typeof owner.openNativeSettlement>>|undefined;
 try{
 phase='cold_open';handle=await approved(owner.openSyntheticHistoricalSettlementQualification(input.expected.id,[input.relay]),input.password,'settlement-approve');
 const metadata=JSON.parse(handle.metadata()) as {session32:string;graphDigest32:string;capsuleDigest32:string};check(metadata.session32===input.expected.session32&&metadata.graphDigest32===input.expected.graphDigest32&&metadata.capsuleDigest32===input.expected.capsuleDigest32,'cold_case_changed');
 let denied=false;try{await handle.fundLock();}catch{denied=true;}check(denied,'cold_funding_reopened');
 const properties=['fresh browser process unlocks the genuine wallet and opens exact Ready capsule from actual IndexedDB without restoring original authoring','cold historical handle refuses initial funding before a new prompt or POST'];
 if(input.expected.mode==='funding-unknown'||input.expected.mode.startsWith('late-funding-')){
   check(nativeCase,'cold_native_fixture');const fresh=JSON.parse(new TextDecoder().decode(nativeCase!.fixtureLtcEvidence(105n,empty,empty)));fresh.lock=null;fresh.refund=null;fresh.claim=null;fresh.unspent.lock.rows=[];fresh.unspent.refund.rows=[];
   await control({ltc:fresh,fundingUnknown:false});phase='cold_exact_funding_retry';const retried=await approved(handle.retryFundingIntent(),input.password,'settlement-approve');check(retried.ok===true,'cold_funding_retry_failed');
   const observed=await stats();check(observed.fundingPosts===2&&walletSigns===0,'cold_retry_signed_or_duplicated');check(observed.wireDigests[0]===observed.wireDigests[1],'cold_funding_wire_changed');
   properties.push('fresh password and selected-service preflight retry only the actual saved signed funding intent after restart, without calling the wallet signer');
 }
 if(input.expected.mode==='funding-unknown'){
   check(nativeCase,'cold_native_fixture');phase='refund_source';await control({ltc:JSON.parse(new TextDecoder().decode(nativeCase!.fixtureLtcEvidence(1253n,empty,empty))),refundUnknown:true});
   phase='refund_unknown';const first=await approved(handle.publishRecovery('refund'),input.password,'settlement-approve');const outcome=JSON.parse(first) as {effects?:Array<{kind:string;state:string}>};check(outcome.effects?.some(e=>e.kind==='refund'&&e.state==='unknown'),'refund_unknown_missing');
   await control({refundUnknown:false});phase='refund_retry';const retried=await approved(handle.publishRecovery('refund',true),input.password,'settlement-approve');check((JSON.parse(retried) as {effects?:Array<{kind:string;state:string}>}).effects?.some(e=>e.kind==='refund'&&e.state==='submitted'),'refund_retry_not_submitted');
   const observed=await stats();check(observed.refundPosts===2,'refund_post_count');check(observed.wireDigests.length>=3&&observed.wireDigests.at(-1)===observed.wireDigests.at(-2),'refund_bytes_changed');
   const known=await fetch('/fixture/last-ltc');check(known.ok,'authorized_refund_source');const authorized=await known.json() as {wire:string};
   await control({ltc:JSON.parse(new TextDecoder().decode(nativeCase!.fixtureLtcEvidence(1259n,hexToBytes(authorized.wire),empty)))});
   phase='refund_spend';const spent=JSON.parse(await approved(handle.publishRecovery('refund-spend'),input.password,'settlement-approve')) as {effects?:Array<{kind:string;state:string}>};check(spent.effects?.some(e=>e.kind==='refund-spend'&&e.state==='submitted'),'refund_spend_not_submitted');check(walletSigns===0,'refund_wallet_signer');
   properties.push('cold fixed LTC refund persists Intent before real loopback POST; explicit fresh-password retry uses exactly the retained signed bytes after Unknown',
     'confirmed authorized refund advances the retained chain anchor and only the separately mature fixed refund-spend is broadcast, without wallet signing');
 }
 if(input.expected.mode==='complete-sweep'){
   await control({wowUnknown:false});phase='cold_sweep_retry';const result=JSON.parse(await approved(handle.publishRecovery('wow-sweep',true),input.password,'settlement-approve')) as {effects?:Array<{kind:string;state:string}>};
   check(result.effects?.some(e=>e.kind==='wow-sweep'&&e.state==='submitted'),'cold_sweep_not_submitted');check(walletSigns===0,'cold_sweep_wallet_signer');
   const observed=await stats();check(observed.wireDigests.at(-1)===observed.wireDigests.at(-2),'cold_sweep_bytes_changed');
   properties.push('cold Ready reopens and explicitly retries only the acknowledged cached WOW sweep bytes under fresh password approval, with no wallet signing or ring sampling');
 }
 if(input.expected.mode==='ready-only'){
   const closedBefore=nativeCloses,freedBefore=nativeFrees;phase='wallet_lock_closes_native';await walletKeystore.lock();await wait(()=>nativeCloses>closedBefore&&nativeFrees>freedBefore,'wallet_lock_native_not_retired');
   properties.push('actual wallet lock aborts the captured native settlement owner and closes/frees its genuine handle');
 }
 phase='complete';return properties;
 }finally{await handle?.close().catch(()=>{});await walletKeystore.lock();}
}

/** Observe a genuine cold funded owner without allowing any persistent or signing effect. */
async function withoutContinuationEffects<T>(work:()=>Promise<T>):Promise<T>{
 const prototype=IDBObjectStore.prototype,descriptors=['put','add','delete','clear'].map(name=>{
   const descriptor=Object.getOwnPropertyDescriptor(prototype,name);check(descriptor&&typeof descriptor.value==='function','cold_funded_idb_instrumentation');return{name,descriptor:descriptor!};
 });
 let writes=0;const signed=walletSigns;
 try{
   for(const{name,descriptor}of descriptors)Object.defineProperty(prototype,name,{...descriptor,value:function(this:IDBObjectStore,...args:unknown[]){writes++;return Reflect.apply(descriptor.value,this,args);}});
   return await work();
 }finally{
   for(const{name,descriptor}of descriptors)Object.defineProperty(prototype,name,descriptor);
   check(writes===0&&walletSigns===signed,'cold_funded_readonly_effect');
 }
}
/** Third process: no original actor, no in-memory native dispatch identity, no stale Ready restore. */
export async function verifySubmittedContinuation(input:{password:string;expected:PublicCase;relay:string}):Promise<string[]>{
 check(input.expected.mode==='complete-sweep','cold_funded_case_mode');
 await initializeFixture();const {storage,walletKeystore}=await import('../../extension/src/popup/singletons');
 const owner=await import('../../extension/src/popup/protocol-owner'),{SettlementStore}=await import('../../core/src/swaps/basicswap/settlement-store');
 const {readBackendConfig,applyBackendConfig}=await import('../../core/src/api/backend-config');
 const saved=await readBackendConfig(storage);check(saved,'saved_backend_missing');applyBackendConfig(saved!);
 phase='cold_funded_unlock';const wallet=await walletKeystore.unlock(input.password);
 const snapshot=async()=>{const codec=await walletKeystore.captureSettlementCodec(wallet),store=new SettlementStore(wallet,codec);try{return JSON.stringify(await store.readCase(input.expected.id));}finally{await store.close();}};
 let handle:Awaited<ReturnType<typeof owner.openNativeFundedSettlement>>|undefined;
 let manager:import('../../extension/src/popup/native-swap-session').NativeSwapSession|undefined;
 let removeView:(()=>void)|undefined;
 try{
   const before=await snapshot(),networkBefore=await stats();
   phase='cold_funded_open';handle=await approved(owner.openSyntheticFundedSettlementQualification(input.expected.id,[input.relay]),input.password,'settlement-approve');
   const current=handle,metadata=current.metadata(),parsed=JSON.parse(metadata);let retainedSweepTransaction='';
   check(parsed.session32===input.expected.session32&&parsed.graphDigest32===input.expected.graphDigest32&&parsed.capsuleDigest32===input.expected.capsuleDigest32,'cold_funded_case_changed');
   const effect=parsed.effects.find((value:{kind:string})=>value.kind==='wow-sweep');
   check(effect&&effect.state==='submitted'&&effect.attempts>0,'cold_funded_sweep_not_submitted');
   check(await snapshot()===before,'cold_funded_open_changed_store');
   phase='cold_funded_readonly';
   await withoutContinuationEffects(async()=>{
     const funding=owner.observeOwnedHistoricalLeaderFunding(current);
     check(funding.canFund===false&&funding.financialAuthority===false&&funding.settlementCaseId32===input.expected.id&&funding.session32===parsed.session32&&funding.graphDigest32===parsed.graphDigest32,'cold_funded_identity');
     check(funding.openedCheckpointDigest32===parsed.checkpointDigest32&&funding.checkpointDigest32===parsed.checkpointDigest32&&funding.capsuleDigest32===parsed.capsuleDigest32,'cold_funded_checkpoint');
     for(let repeat=0;repeat<2;repeat++){
       const claim=await owner.observeOwnedHistoricalLeaderClaim(current);
       check(claim.status==='ready'&&claim.confirmations>=6&&claim.canFund===false&&claim.financialAuthority===false&&claim.nativeVerificationRequired===true,'cold_funded_claim_readiness');
       check(claim.fundingTxid32===funding.fundingTxid32&&claim.session32===funding.session32,'cold_funded_claim_binding');
       const sweep=await owner.observeOwnedHistoricalLeaderSweep(current);
       retainedSweepTransaction=sweep.transaction32;
       check(sweep.kind==='historical-native-wow-sweep'&&sweep.canFund===false&&sweep.financialAuthority===false&&sweep.settlementCaseId32===input.expected.id,'cold_funded_sweep_binding');
       check(sweep.wireDigest32===effect.digest32&&sweep.wireDigest32===networkBefore.wireDigests.at(-1)&&/^[0-9a-f]{64}$/.test(sweep.transaction32)&&!/^0+$/.test(sweep.transaction32),'cold_funded_sweep_wire');
       check(sweep.openedCheckpointDigest32===funding.openedCheckpointDigest32&&sweep.checkpointDigest32===funding.checkpointDigest32&&sweep.capsuleDigest32===funding.capsuleDigest32,'cold_funded_sweep_checkpoint');
       check(current.metadata()===metadata&&await snapshot()===before,'cold_funded_readonly_changed_store');
     }
     for(const action of [()=>current.fundLock(),()=>current.retryFundingIntent()]){
       let denied=false;try{await action();}catch(error){denied=error instanceof owner.ProtocolOwnerRefusal&&error.cause==='capability';}
       check(denied,'cold_funded_funding_authority');
     }
   });
   const networkAfter=await stats();
   for(const name of ['fundingPosts','refundPosts','wowPosts','wowReads','ringReads','watchPosts','relayConnections','eventsCount'] as const)check(networkAfter[name]===networkBefore[name],'cold_funded_network_effect');
   check(JSON.stringify(networkAfter.wireDigests)===JSON.stringify(networkBefore.wireDigests)&&networkAfter.ltcReads===networkBefore.ltcReads+2&&walletSigns===0,'cold_funded_unexpected_io');
   check(!document.querySelector('[data-testid="settlement-approve"]')&&!document.querySelector('[data-testid="operation-password"]'),'cold_funded_unexpected_prompt');
   const closes=nativeCloses,frees=nativeFrees;phase='cold_funded_close';await current.close();handle=undefined;
   check(nativeCloses===closes+1&&nativeFrees===frees+1&&await snapshot()===before,'cold_funded_retirement');
   // Reopen through the explicit synthetic manager registration; ordinary construction stays closed. The loopback source uses the actual native
   // submitted wire, with explicit synthetic inclusion; it never substitutes a signing actor.
   const sweep=await (async()=>{const response=await fetch('/fixture/last-wow');check(response.ok,'cold_funded_wire_source');return response.json() as Promise<{wire:string}>;})();
   const {createSyntheticHistoricalSettlementSession}=await import('../../extension/src/popup/native-swap-session');
   manager=await createSyntheticHistoricalSettlementSession(wallet);await manager.loadRecoveries();
   check(manager.view().recoveries.state==='ready'&&manager.view().fundedRecovery===null,'cold_funded_manager_catalog');
   // Native metadata does not project transaction32 on every effect schema. The genuine
   // observer above supplies it, retained here before closing that owner.
   const txid=retainedSweepTransaction;
   const evidence=(tipHeight:number)=>submittedCreditEvidence(sweep.wire,txid,tipHeight);
   const owned=manager;const beforeManager=await stats();
   const {h,render}=await import('preact'),{NativeSwapRecovery}=await import('../../ui/src/components/NativeSwapRecovery'),{NativeSwapReceivedWow}=await import('../../ui/src/components/NativeSwapReceivedWow');
   const mount=document.createElement('div');document.body.append(mount);let pending:Promise<void>|undefined;
   const start=(work:Promise<void>)=>{pending=work;void work.catch(()=>{});};
   const present=(view:ReturnType<typeof owned.view>)=>render(h('div',{},
     h(NativeSwapRecovery,{result:view.recoveries,currentBackendIdentity32:view.backendIdentity32,canOpen:!view.busy&&!view.fundedRecovery,onRefresh:()=>start(owned.loadRecoveries()),onOpen:()=>{throw Error('cold_funded_wrong_ui_path');},onInspectFunded:id=>start(owned.checkReceivedWow(id,[input.relay]))}),
     view.fundedRecovery?h(NativeSwapReceivedWow,{result:view.fundedRecovery.result,backendLabel:view.backendLabel,busy:view.busy,onCheck:()=>start(owned.checkReceivedWow(input.expected.id,[input.relay])),onClose:()=>start(owned.closeFundedRecovery())}):null),mount);
   const remove=owned.subscribe(present);present(owned.view());
   removeView=()=>{remove();render(null,mount);mount.remove();};
   const inspect=async(testid:string,rounds=1,beforeConsent?:()=>Promise<void>)=>{pending=undefined;await button(testid);check(pending,'cold_funded_ui_action_missing');await approved(pending!,input.password,'settlement-approve',rounds,beforeConsent);};
   await withoutContinuationEffects(async()=>{
     await control({wow:evidence(108)});phase='cold_funded_manager_waiting';
     await inspect(`native-recovery-credit-${input.expected.id}`,2,async()=>{check((await stats()).wowReads===beforeManager.wowReads,'cold_funded_network_before_consent');});
     check(owned.view().fundedRecovery?.result.state==='waiting'&&owned.view().settlement.state==='unavailable'&&!document.querySelector('[data-testid="native-received-wow-verified"]'),'cold_funded_manager_waiting');
     await control({wow:null});phase='cold_funded_manager_unknown';
     await inspect('native-received-wow-check');
     check(owned.view().fundedRecovery?.result.state==='unknown'&&!document.querySelector('[data-testid="native-received-wow-verified"]'),'cold_funded_manager_unknown');
     await control({wow:evidence(109)});phase='cold_funded_manager_verified';
     await inspect('native-received-wow-check');
     const result=owned.view().fundedRecovery?.result;
     check(document.querySelector('[data-testid="native-received-wow-verified"]'),'cold_funded_ui_verified_missing');
     check(result?.state==='verified'&&result.receipt.transaction32===txid&&result.receipt.wireDigest32===effect.digest32&&result.receipt.canFund===false,'cold_funded_manager_credit');
     check(result?.state==='verified'&&BigInt(result.receipt.receivedAtoms)+BigInt(result.receipt.feeAtoms)===BigInt(result.receipt.principalAtoms),'cold_funded_manager_amount');
     const {makerSettlementContext}=await import('../../extension/src/popup/native-maker-settlement-policy'),{nativeSwapSettlementView}=await import('../../extension/src/popup/native-swap-settlement-view');
     const context=makerSettlementContext(owned.view().scopeKey,owned.view().revision,nativeSwapSettlementView(metadata));
     let refused=false;try{await owned.requestSettlement({action:'fund-lock'},context);}catch{refused=true;}
     check(refused&&owned.view().settlement.state==='unavailable','cold_funded_manager_effect_route');
     check(await snapshot()===before&&walletSigns===0,'cold_funded_manager_changed_store');
   });
   const afterManager=await stats();
   for(const name of ['fundingPosts','refundPosts','wowPosts','ringReads','watchPosts','relayConnections','eventsCount','ltcReads'] as const)check(afterManager[name]===beforeManager[name],'cold_funded_manager_effect');
   check(afterManager.wowReads===beforeManager.wowReads+3&&JSON.stringify(afterManager.wireDigests)===JSON.stringify(beforeManager.wireDigests),'cold_funded_manager_io');
   await button('native-received-wow-close');check(pending,'cold_funded_ui_close_missing');await pending;check(owned.view().fundedRecovery===null,'cold_funded_ui_close');
   removeView();removeView=undefined;await owned.close();manager=undefined;check(await snapshot()===before,'cold_funded_manager_retirement');
   await walletKeystore.lock();phase='complete';
   return ['ordinary cold manager checks the actual native submitted wire through explicit read consent, waiting, unknown and verified recipient views without an effect-dispatch handle',
     'third browser process authenticates the submitted native sweep and exact original funded ledger through the genuine funded-only opener',
     'actual cold native claim request and retained sweep identity match the saved capsule, checkpoint and submitted wire without MSG5 retry, signing, sampling or broadcast',
     'repeated read-only observations and refused initial funding/retry leave the authenticated store and effect attempts unchanged, followed by normal native retirement'];
 }finally{removeView?.();await manager?.close();await handle?.close();await walletKeystore.lock();}
}
