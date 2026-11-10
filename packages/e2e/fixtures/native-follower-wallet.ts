/** Two genuine disposable controller owners. No real chain or caller custody. */
import { initializeWithArtifactDigest } from '../../wasm/src/index';
import { authoritativeChromeStorage } from './authoritative-chrome-storage';
import { portableChromeStorage } from './portable-chrome-storage';
import { awaitOwnerConsent } from './basicswap-protocol-owner';
import { generateMnemonicPhrase, api, writeBackendConfig } from '../../core/src/index';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { ed25519 } from '@noble/curves/ed25519';
import type { UnlockedWallet } from '../../core/src/keystore';
import type { OwnedSettlementHandle, OwnedInitialActiveFollowerHandle } from '../../extension/src/popup/protocol-owner';
const check=(value:unknown,cause:string):void=>{if(!value)throw new Error(cause)};
let phase='initialize',password='',role:'leader'|'follower',epoch=0,wallet:UnlockedWallet;
let journal:Awaited<ReturnType<typeof import('../../extension/src/popup/protocol-owner').createTradeOwnedJournal>>|undefined,settlement:OwnedSettlementHandle|undefined,follower:OwnedInitialActiveFollowerHandle|undefined;
let maker:import('../../extension/src/popup/native-maker-coordinator').NativeMakerCoordinator|undefined,creation:import('../../core/src/keystore').SyntheticLeaderCreation|undefined;
const qualificationLife=new AbortController();let relayUrl='';
let fileInteraction:Promise<void>|undefined;
let nativeCase:{fixtureLtcEvidence(height:bigint,refund:Uint8Array,claim:Uint8Array):Uint8Array;fixtureWowTransactionEvidence(transaction:Uint8Array,ring:boolean):Uint8Array}|undefined;
let coldManager:import('../../extension/src/popup/native-swap-session').NativeSwapSession|undefined;
let coldOpening:Promise<void>|undefined;
let portableController:import('../../extension/src/popup/native-follower-recovery-controller').NativeFollowerRecoveryController|undefined;
let portableOpening:Promise<unknown>|undefined,portableRoot:HTMLDivElement|undefined;
let portableUnmount:(()=>void)|undefined;
let portableLocalArea:ReturnType<typeof portableChromeStorage>['area']|undefined;
let coldNativeConstructed=false;
let sourceOutput:ReturnType<typeof publicOutputFixture>|undefined;
let walletFailure:unknown;
export const walletFailureCause=()=>{try{return walletFailure&&typeof walletFailure==='object'?Object.getOwnPropertyDescriptor(walletFailure,'cause')?.value:undefined}catch{return undefined}};
let nativeCloses=0,nativeFrees=0,wowNamespace='',signingStartedWrites=0,ledgerObserverFailed=false;let restoreLedgerObserver:(()=>void)|undefined;
let heldWatch:{entered:Promise<void>;release:()=>void;restore:()=>void}|undefined;
const costs=new Map<string,{calls:number;totalMs:number;maxMs:number}>();
function cost(name:string,start:number){const elapsed=Math.max(0,Math.floor(performance.now()-start)),row=costs.get(name)??{calls:0,totalMs:0,maxMs:0};row.calls=Math.min(4096,row.calls+1);row.totalMs=Math.min(2000000,row.totalMs+Math.min(240000,elapsed));row.maxMs=Math.max(row.maxMs,Math.min(240000,elapsed));costs.set(name,row);}
export const costObservation=()=>Object.fromEntries(costs);
function observeNativeCosts(prototype:Record<string,unknown>,names:readonly string[]){if(Object.isFrozen(prototype))return;for(const name of names){const original=prototype[name];if(typeof original!=='function')continue;prototype[name]=function(this:unknown,...args:unknown[]){const start=performance.now();try{return Reflect.apply(original,this,args)}finally{cost(name,start)}}}}
function observeWalletGate(gate:import('../../core/src/payments/wow-spend-ledger').WalletWowSpendGate){
 for(const [name,label]of [['reserveFollower','follower_reserve'],['prepareFollowerAndSignExact','follower_sign']] as const){const original=gate[name];Object.defineProperty(gate,name,{configurable:true,enumerable:true,writable:true,value:function(this:unknown,...args:unknown[]){phase=label;const start=performance.now();try{const result=Reflect.apply(original,this,args) as Promise<unknown>;return result.catch((error:unknown)=>{walletFailure=error;phase=label+'_refused';throw error;}).finally(()=>cost(name,start));}catch(error){cost(name,start);walletFailure=error;phase=label+'_refused';throw error;}}});}
}
function observeColdRestore(Recovery:{restore:(...args:any[])=>Promise<unknown>}){
 if(Object.isFrozen(Recovery))return;
 const restore=Recovery.restore;Recovery.restore=function(this:unknown,...args:unknown[]){
  phase='cold_native_restore';const result=Reflect.apply(restore,this,args) as Promise<unknown>;
  return result.then(value=>{coldNativeConstructed=true;phase='cold_native_restore_returned';return value},error=>{phase='cold_native_restore_refused';throw error});
 };
}
function observeCleanup(classes:readonly unknown[]){for(const value of classes){if(typeof value!=='function')continue;const prototype=value.prototype as Record<string,unknown>;if(Object.isFrozen(prototype))continue;for(const name of ['close','free']){const original=prototype[name];if(typeof original!=='function')continue;prototype[name]=function(this:unknown,...args:unknown[]){if(name==='close')nativeCloses++;else nativeFrees++;return Reflect.apply(original,this,args)}}}}
/** Fixture-only delegation is installed before the production seal; no arguments leave the page. */
(globalThis as typeof globalThis & {__smirkFollowerFixtureInvoke?:(owner:string,name:string,method:Function,receiver:unknown,args:unknown[])=>unknown}).__smirkFollowerFixtureInvoke=
 (owner,name,method,receiver,args)=>{
  if(name==='close')nativeCloses++;if(name==='free')nativeFrees++;
  const start=performance.now();
  try{
   if(owner==='recovery'&&name==='restore'){phase='cold_native_restore';const result=Reflect.apply(method,receiver,args) as Promise<unknown>;
    return result.then(value=>{coldNativeConstructed=true;phase='cold_native_restore_returned';return value},error=>{phase='cold_native_restore_refused';throw error});}
   if(nativeErrorObservationInstalled&&owner==='recovery'&&['previewAction','prepareClaim'].includes(name))return observedNativeErrorCall(method,receiver,args);
   return Reflect.apply(method,receiver,args);
  }finally{if(owner==='recovery'&&['fundingCurrent','fundingMetadata','metadata'].includes(name))cost(name,start);}
 };
export const currentPhase=()=>phase;
function memoryChrome(portable=false){
 const listeners=new Set<(changes:Record<string,unknown>,area:string)=>void>();
 const emit=(keys:string[],area:string)=>{const changes=Object.fromEntries(keys.map(key=>[key,{}]));for(const listener of listeners)listener(changes,area)};
 const local=portable?portableChromeStorage(localStorage,keys=>emit(keys,'local')).area:authoritativeChromeStorage('smirk-follower-qualification-storage-v1',keys=>emit(keys,'local')).area;
 const data=new Map<string,unknown>(),session={async get(key:string){return data.has(key)?{[key]:structuredClone(data.get(key))}:{}},async set(values:Record<string,unknown>){for(const[k,v]of Object.entries(values))data.set(k,structuredClone(v));emit(Object.keys(values),'session')},async remove(key:string){data.delete(key);emit([key],'session')}};
 if(portable)portableLocalArea=local;
 Object.assign(globalThis,{chrome:{runtime:{getURL:()=>new URL('/smirk_wasm_bg.wasm',location.href).href},storage:{local,session,onChanged:{addListener:(f:never)=>listeners.add(f),removeListener:(f:never)=>listeners.delete(f)}}}});
}
async function button(id:string,signal?:AbortSignal){const end=performance.now()+15000;while(!document.querySelector(`[data-testid="${id}"]`)){signal?.throwIfAborted();check(performance.now()<end,'control_missing');await new Promise(r=>setTimeout(r,5))}signal?.throwIfAborted();document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click()}
async function approved<T>(work:Promise<T>,control:string|readonly string[]='protocol-stage-confirm'):Promise<T>{
 await awaitOwnerConsent(work,async signal=>{for(const selected of typeof control==='string'?[control]:control){await button(selected,signal);await buttonWaitPassword(signal)}});return work;
}
async function buttonWaitPassword(signal:AbortSignal){const end=performance.now()+15000;while(!document.querySelector('[data-testid="operation-password"]')){signal.throwIfAborted();check(performance.now()<end,'password_control_missing');await new Promise(r=>setTimeout(r,5))}
 const input=document.querySelector<HTMLInputElement>('[data-testid="operation-password"]')!;input.value=password;input.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>setTimeout(r,0));await button('operation-password-confirm',signal)}
function startFileInteraction(work:()=>Promise<void>){
 check(!fileInteraction,'file_interaction_busy');const pending=work();fileInteraction=pending;
 void pending.catch(()=>{phase='file_failed'});
}
export async function finishFileInteraction(){
 const pending=fileInteraction;check(!!pending,'file_interaction_missing');
 try{await pending;check(fileInteraction===pending,'file_interaction_changed')}
 finally{if(fileInteraction===pending)fileInteraction=undefined}
 return {finished:true};
}
async function control(body:unknown){const r=await fetch('/fixture/control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});check(r.ok,'fixture_control')}
const proposal=()=>({protocol_version:'8',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',time_valid:'3600',lock_type:'2',lock_value:'172800',swap_type:'5',message_nets:'nostr',fee_from:'1000',fee_to:'260000000',deadline:String(epoch+172800)});
/** Public sender construction only. Receiver secrets are never needed or copied here. */
function publicOutputFixture(publicSpend:string,publicView:string){
 const P=ed25519.ExtendedPoint,L=ed25519.CURVE.n,G=P.BASE,H=P.fromHex('8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94');
 const le=(v:Uint8Array)=>{let n=0n;for(let i=v.length-1;i>=0;i--)n=n*256n+BigInt(v[i]!);return n};
 const bytes=(n:bigint)=>{const v=new Uint8Array(32);for(let i=0;i<32;i++){v[i]=Number(n&255n);n>>=8n}return v};
 const random=()=>{const v=crypto.getRandomValues(new Uint8Array(64));try{return le(v)%L||1n}finally{v.fill(0)}};
 const hs=(v:Uint8Array)=>le(keccak_256(v))%L;
 const r=random(),R=G.multiply(r),shared=hs(concatBytes(P.fromHex(publicView).multiply(8n*r%L).toRawBytes(),new Uint8Array([0])));
 const key=P.fromHex(publicSpend).add(G.multiply(shared)),mask=hs(concatBytes(new TextEncoder().encode('commitment_mask'),bytes(shared))),amount=1000000000000n;
 const real={amount:String(amount),public_key:key.toHex(),tx_pub_key:R.toHex(),index:0,global_index:7,height:1,rct:G.multiply(mask).add(H.multiply(amount)).toHex(),spend_key_images:[],subaddr_index:{major:0,minor:0}};
 const decoys=Array.from({length:42},(_,i)=>({global_index:i<7?i:i+1,public_key:G.multiply(random()).toHex(),rct:G.multiply(random()).add(H.multiply(3000000n)).toHex()}));
 return {unspent:{outputs:[real],per_byte_fee:1,fee_mask:1},random:{amount_outs:[{amount:'0',outputs:decoys.slice(0,21)},{amount:'0',outputs:decoys.slice(21)}]}};
}
export async function initializeRole(input:{role:'leader'|'follower';password:string;epoch:number}){
 check(!wallet&&['leader','follower'].includes(input.role)&&/^[0-9a-f]{64}$/.test(input.password)&&Number.isSafeInteger(input.epoch),'initialize_arguments');
 role=input.role;password=input.password;epoch=input.epoch;memoryChrome();
 const response=await fetch('/smirk_wasm_bg.wasm',{cache:'no-store'});check(response.ok,'wallet_artifact');await initializeWithArtifactDigest(await response.arrayBuffer());
 const {walletKeystore,storage}=await import('../../extension/src/popup/singletons');
 if(role==='leader'){creation=await walletKeystore.createSyntheticLeaderQualification(password,qualificationLife.signal);wallet=walletKeystore.getUnlocked();}else wallet=await walletKeystore.createWallet({mnemonic:generateMnemonicPhrase(),password,iterations:1000});
 wallet.sessionExpiresAtMs=(epoch+172860)*1000;
 const {ensureSessionSecrets}=await import('../../extension/src/popup/session-signing');await ensureSessionSecrets(wallet);
 const config={url:location.origin+'/api/v1',apiStyle:'namespaced' as const,chosenAt:Date.now()};api.setBaseUrl(config.url);api.setWalletApiStyle(config.apiStyle);await writeBackendConfig(storage,config);
 const {chainProviders}=await import('../../core/src/chain/registry'),{SmirkUtxoProvider,SmirkLwsProvider}=await import('../../core/src/chain/smirk-backend');
 chainProviders.setUtxo('ltc',new SmirkUtxoProvider('ltc',api));chainProviders.setLws('wow',new SmirkLwsProvider('wow',api));
 await walletKeystore.installLtcSpendLedger(wallet);if(role==='follower')await walletKeystore.installWowSpendLedger(wallet);
 await storage.set('smirk.security.operation-password.v1',{requirePasswordForSends:true,requirePasswordForSigning:false});
 if(role==='leader'){
  const native=await import('@smirk/internal/protocol-owner-wasm');await native.default();
  observeCleanup([native.PlatformOwnedJournal,native.PlatformLeaderSettlement]);
  const prepare=native.PlatformOwnedJournal.prototype.prepareFundedLeader!;
  native.PlatformOwnedJournal.prototype.prepareFundedLeader=async function(...args:Parameters<typeof prepare>){phase='leader_native_capsule';try{const result=await prepare.apply(this,args);nativeCase=result as unknown as typeof nativeCase;phase='leader_capsule_returned';return result}catch(error){phase='leader_capsule_refused';throw error}};
 }else{const {loadProduct}=await import('@smirk/internal/native-swap-product-config');const native=await loadProduct();observeCleanup([native.PlatformOwnedFollower,native.PlatformFollowerRecovery,native.PlatformFollowerRecoveryIssued]);const Recovery=native.PlatformFollowerRecovery;check(typeof Recovery==='function','recovery_class_missing');if(!Recovery)throw new Error('recovery_class_missing');observeNativeCosts(Recovery.prototype as unknown as Record<string,unknown>,['fundingCurrent','fundingMetadata','metadata']);const {monero}=await import('../../wasm/src/index');observeNativeCosts(monero,['deriveOutputKeyImage']);observeNativeCosts(ed25519.ExtendedPoint.prototype,['isTorsionFree']);
 const {WalletKeystore}=await import('../../core/src/keystore'),gate=WalletKeystore.wowSpendGateFor(wallet);
 observeWalletGate(gate);
const ledgerCodec=await walletKeystore.captureWowLedgerCodec(wallet);wowNamespace=ledgerCodec.namespace;const originalPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,...args:Parameters<typeof originalPut> extends [unknown,...infer R]?R:never){if(this.transaction.db.name==='smirk-wallet-wow-spend-ledger-v1'&&this.name==='wallets'){try{const row=ledgerCodec.open(value);if(row.operations.some(operation=>operation.phase==='SigningStarted'))signingStartedWrites++}catch{ledgerObserverFailed=true}}return Reflect.apply(originalPut,this,[value,...args])};restoreLedgerObserver=()=>{IDBObjectStore.prototype.put=originalPut};sourceOutput=publicOutputFixture(bytesToHex(wallet.keys.wow.publicSpendKey),bytesToHex(wallet.keys.wow.publicViewKey));await control({wowUnspent:sourceOutput.unspent,wowRandom:sourceOutput.random})}
 const save=document.createElement('button');save.id='qualification-file-save';save.textContent='Save encrypted recovery';save.addEventListener('click',()=>{check(role==='leader'?!!settlement:!!follower,'file_owner_missing');startFileInteraction(()=>role==='leader'?settlement!.saveReadyBackupFile():follower!.saveRecoveryBackupFile())});document.body.append(save);
 const reopen=document.createElement('button');reopen.id='qualification-file-reopen';reopen.textContent='Reopen encrypted recovery';reopen.addEventListener('click',()=>{check(role==='leader'?!!settlement:!!follower,'file_owner_missing');startFileInteraction(()=>role==='leader'?settlement!.reopenReadyBackupFile():follower!.reopenRecoveryBackupFile())});document.body.append(reopen);
 phase='initialized';return {role,finiteCustody:true};
}
async function resumeMaker(){check(!!maker,'leader_state');if(maker!.view().foregroundSuspended){await maker!.suspendForeground();maker!.resumeForeground();}}
async function waitMaker(predicate:()=>boolean){const end=performance.now()+15000;while(!predicate()){check(performance.now()<end,'maker_peer_missing');await new Promise(r=>setTimeout(r,5));}}
/** Copies authenticated public peer bytes through the actual loopback relay listener. */
async function relayPeer(wire:readonly number[]){
 const event=JSON.parse(new TextDecoder().decode(new Uint8Array(wire)));check(event.kind===4859,'peer_relay_event');
 await new Promise<void>((yes,no)=>{const socket=new WebSocket(relayUrl);let acknowledged=false;const timer=setTimeout(()=>socket.close(),10000);
  socket.addEventListener('open',()=>socket.send(JSON.stringify(['EVENT',event])));
  socket.addEventListener('message',message=>{try{const value=JSON.parse(String(message.data));if(value[0]==='OK'&&value[1]===event.id&&value[2]===true){acknowledged=true;socket.close();}}catch{socket.close();}});
  socket.addEventListener('error',()=>socket.close());socket.addEventListener('close',()=>{clearTimeout(timer);if(acknowledged)yes();else no(new Error('peer_relay_refused'));},{once:true});
 });
}
export async function leaderOffer(relay:string){check(role==='leader'&&!maker&&!!creation,'leader_state');relayUrl=relay;phase='leader_create';const owner=await import('../../extension/src/popup/protocol-owner'),{NATIVE_SWAP_DISCOVERY_RECIPIENT}=await import('../../extension/src/popup/native-swap-policy');
 maker=await approved(owner.createSyntheticFollowerFundingQualificationMaker(creation!,proposal(),[relayUrl],NATIVE_SWAP_DISCOVERY_RECIPIENT,qualificationLife.signal),'protocol-owner-confirm');
 phase='leader_offer';await approved(maker.prepareOffer(),'protocol-messaging-confirm');await approved(maker.publish('offer'),'protocol-stage-confirm');return {published:true};}
export async function followerConnect(offer:number[]){check(role==='follower'&&!follower,'follower_state');phase='follower_create';const owner=await import('../../extension/src/popup/protocol-owner');follower=await approved(owner.createInitialActiveOwnedFollower(new Uint8Array(offer)));const observed=follower.observe();check(BigInt(observed.validUntil)-BigInt(Math.floor(Date.now()/1000))>11400n,'follower_headroom');phase='follower_configure';await approved(follower.configureRecovery('1000000000'));phase='follower_connect';return Array.from((await approved(follower.prepareConnectOnce())).wire)}
export async function leaderAck(connect:number[]){await resumeMaker();phase='leader_ack';maker!.listen();await relayPeer(connect);await waitMaker(()=>maker!.view().connects.length===1);await maker!.stopListening();await approved(maker!.answerConnect(maker!.view().connects[0]!.digest32));await approved(maker!.publish('ack'));return {published:true};}
export async function followerBid(ack:number[]){check(!!follower,'follower_state');phase='follower_ack';await approved(follower!.acceptAckOnce(new Uint8Array(ack)));phase='follower_bid';return (await approved(follower!.materializeBid())).frames.map(frame=>Array.from(frame.wire))}
export async function leaderAccept(frames:number[][]){check(frames.length===5,'leader_state');await resumeMaker();phase='leader_prepare';maker!.listen();for(const wire of frames)await relayPeer(wire);await waitMaker(()=>maker!.view().bids.length===1&&maker!.view().bids[0]!.state==='complete-unverified');await maker!.stopListening();const bid=maker!.view().bids[0]!.parentId28;maker!.verifyBid(bid);await approved(maker!.prepareLeader(bid),'protocol-leader-confirm');phase='leader_catalog';await approved(maker!.enrollRecoveryCatalog());phase='leader_materialize';await approved(maker!.materializeLeader());await approved(maker!.publish('accept'));return {published:true};}
export async function followerMsg3(frames:number[][]){check(!!follower&&frames.length===5,'follower_state');phase='follower_msg3';return Array.from((await approved(follower!.prepareRefundOnce(new Uint8Array(frames[0]!),frames.slice(1).map(frame=>new Uint8Array(frame))))).wire)}
export async function leaderCapsule(msg3:number[],relay:string){check(!!maker&&!settlement&&relay===relayUrl,'leader_state');await resumeMaker();phase='leader_recovery';maker!.listen();await relayPeer(msg3);await waitMaker(()=>maker!.view().recoveryReplies.length===1);await maker!.stopListening();await approved(maker!.prepareRecovery(maker!.view().recoveryReplies[0]!.digest32));phase='leader_store';await approved(maker!.enrollSettlementStore());
 phase='leader_capsule';settlement=await approved(maker!.prepareSettlement('1000000000'),['protocol-stage-confirm','settlement-approve']);check(!!nativeCase,'leader_fixture_evidence');
 const source=JSON.parse(new TextDecoder().decode(nativeCase!.fixtureLtcEvidence(105n,new Uint8Array(),new Uint8Array())));source.lock=null;source.refund=null;source.claim=null;source.unspent.lock.rows=[];source.unspent.refund.rows=[];source.refund_spend=null;source.swipe=null;await control({ltc:source});
 phase='leader_watch';await approved(settlement.registerWowWatch(),'settlement-approve');return {ready:true};
}
/** Session/UI qualification consumes actual cached relay events, without peer reinjection. */
export async function leaderAckFromRelay(){await resumeMaker();phase='leader_ack';maker!.listen();await waitMaker(()=>maker!.view().connects.length===1);await maker!.stopListening();await approved(maker!.answerConnect(maker!.view().connects[0]!.digest32));await approved(maker!.publish('ack'));return {published:true};}
export async function leaderAcceptFromRelay(){await resumeMaker();phase='leader_prepare';maker!.listen();await waitMaker(()=>maker!.view().bids.length===1&&maker!.view().bids[0]!.state==='complete-unverified');await maker!.stopListening();const bid=maker!.view().bids[0]!.parentId28;maker!.verifyBid(bid);await approved(maker!.prepareLeader(bid),'protocol-leader-confirm');phase='leader_catalog';await approved(maker!.enrollRecoveryCatalog());phase='leader_materialize';await approved(maker!.materializeLeader());await approved(maker!.publish('accept'));return {published:true};}
export async function leaderCapsuleFromRelay(relay:string){check(!!maker&&!settlement&&relay===relayUrl,'leader_state');await resumeMaker();phase='leader_recovery';maker!.listen();await waitMaker(()=>maker!.view().recoveryReplies.length===1);await maker!.stopListening();await approved(maker!.prepareRecovery(maker!.view().recoveryReplies[0]!.digest32));phase='leader_store';await approved(maker!.enrollSettlementStore());
 phase='leader_capsule';settlement=await approved(maker!.prepareSettlement('1000000000'),['protocol-stage-confirm','settlement-approve']);check(!!nativeCase,'leader_fixture_evidence');
 const source=JSON.parse(new TextDecoder().decode(nativeCase!.fixtureLtcEvidence(105n,new Uint8Array(),new Uint8Array())));source.lock=null;source.refund=null;source.claim=null;source.unspent.lock.rows=[];source.unspent.refund.rows=[];source.refund_spend=null;source.swipe=null;await control({ltc:source});
 phase='leader_watch';await approved(settlement.registerWowWatch(),'settlement-approve');return {ready:true};}
export async function leaderFund(){check(!!settlement&&!!nativeCase,'leader_state');await resumeMaker();phase='leader_fund';const funded=await approved(settlement!.fundLock(),'settlement-approve');check(funded.ok,'leader_funding_refused');
 const full=JSON.parse(new TextDecoder().decode(nativeCase!.fixtureLtcEvidence(105n,new Uint8Array(),new Uint8Array())));full.refund_spend=null;full.swipe=null;await control({ltc:full});phase='leader_msg4';await approved(settlement!.publishMsg4(),'settlement-approve');return {funded:true};
}
export async function followerRetain(msg4:number[]){check(!!follower,'follower_state');phase='follower_msg4';await approved(follower!.retainLockSpend(new Uint8Array(msg4)));phase='follower_ltc';const request=follower!.ltcLockEvidenceRequest();const response=await fetch('/api/v1/wallet/utxo/ltc_evidence',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)});check(response.ok,'ltc_fixture_source');await approved(follower!.retainLtcLockEvidenceOnce(JSON.stringify(await response.json())));return {retained:true}}
export async function followerRecovery(){check(!!follower,'follower_state');phase='follower_recovery';await approved(follower!.prepareRecovery());return {prepared:true}}
export async function prepareFile(){check(role==='leader'?!!settlement:!!follower,'file_owner_missing');phase='file_prepare';if(role==='leader')await approved(settlement!.prepareReadyBackupFile(),'settlement-approve');else await approved(follower!.prepareRecoveryBackupFile());phase='file_ready';return fileView()}
export async function fileView(){return role==='leader'?settlement!.readyBackupFileView():follower!.recoveryBackupFileView()}
export async function verifyFile(){phase='file_verify';if(role==='leader'){const work=settlement!.verifyReadyBackupFile();await awaitOwnerConsent(work,buttonWaitPassword);await work;}else await approved(follower!.verifyRecoveryBackupFile());phase='file_verified';return fileView()}
export async function prepareDeposit(){costs.clear();phase='follower_deposit';const result=await approved(follower!.prepareWowDeposit());check(result.phase==='Signed','deposit_not_signed');phase='follower_signed';return result}
export async function broadcastDeposit(){phase='follower_broadcast';const result=await approved(follower!.broadcastWowDeposit());phase='follower_broadcast_done';return result}
export async function reconcileDeposit(){phase='follower_reconcile';return approved(follower!.reconcileWowDeposit())}
export async function rejectRepeatBroadcast(){let refused=false;try{await follower!.broadcastWowDeposit()}catch{refused=true}check(refused,'broadcast_repeated');return {refused:true}}
export async function ledgerFacts(){const {walletKeystore}=await import('../../extension/src/popup/singletons'),{WOW_LEDGER_DB}=await import('../../core/src/payments/wow-spend-ledger');const codec=await walletKeystore.captureWowLedgerCodec(wallet);
 const envelope=await new Promise<Parameters<typeof codec.open>[0]>((yes,no)=>{const open=indexedDB.open(WOW_LEDGER_DB,1);open.onerror=()=>no(new Error('ledger_open'));open.onupgradeneeded=()=>open.transaction?.abort();open.onsuccess=()=>{const db=open.result,tx=db.transaction('wallets'),get=tx.objectStore('wallets').get(codec.namespace);let value:Parameters<typeof codec.open>[0];get.onsuccess=()=>{value=get.result};tx.oncomplete=()=>{db.close();yes(value)};tx.onabort=()=>{db.close();no(new Error('ledger_read'))}}});
 const state=codec.open(envelope);check(!ledgerObserverFailed,'ledger_observer');return {revision:state.revision,signingStartedWrites,rows:state.operations.map(row=>({operation32:row.id32,kind:row.kind,phase:row.phase,planDigest32:row.planDigest32,purpose:row.purpose??null,recipient:row.plan.recipient,feeRate:row.plan.feeRate,maxFee:row.plan.maxFee,transaction32:row.signed?.txid??null,wireDigest32:row.signed?.wireDigest32??null,attempts:row.signed?.attempts.map(a=>({id32:a.id32,state:a.state,wireDigest32:a.wireDigest32}))??[]}))}}
export async function cancelOwner(){phase='follower_cancel';const {walletKeystore}=await import('../../extension/src/popup/singletons');await walletKeystore.lock();return {canceled:true}}
export async function closeRole(){
 phase='closing';if(portableRoot)document.querySelector<HTMLButtonElement>('[data-testid="native-saved-close"],[data-testid="native-saved-cancel-opening"]')?.click();const pending=await Promise.allSettled([follower?.close(),settlement?.close(),journal?.close(),maker?.close(),coldManager?.close(),portableController?.close(),portableOpening]);let failed=false,primary:unknown;
 for(const result of pending)if(result.status==='rejected'&&!failed){failed=true;primary=result.reason}
 const {walletKeystore}=await import('../../extension/src/popup/singletons');
 try{await portableController?.close();portableUnmount?.()}catch(error){if(!failed){failed=true;primary=error}}
 try{await walletKeystore.lock()}catch(error){if(!failed){failed=true;primary=error}}
 password='';try{restoreLedgerObserver?.()}catch(error){if(!failed){failed=true;primary=error}}
 if(failed)throw primary;phase='closed';return {closed:true,nativeConstructed:!!(follower||settlement||journal||maker)||coldNativeConstructed,nativeCloses,nativeFrees};
}


export function holdFollowerWatchTerminal(){
 check(role==='follower'&&!heldWatch,'watch_hold_state');const original=globalThis.fetch;
 let entered!:()=>void,release!:()=>void;const arrival=new Promise<void>(yes=>entered=yes),gate=new Promise<void>(yes=>release=yes);
 globalThis.fetch=(async(...args:Parameters<typeof fetch>)=>{
  const input=args[0],url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
  const response=await original(...args);if(!url.endsWith('/wallet/lws/wow_watch'))return response;
  check(!!response.body,'watch_response_body');const reader=response.body!.getReader();let canceled=false;
  const body=new ReadableStream<Uint8Array>({async pull(controller){try{const value=await reader.read();entered();await gate;if(canceled)return;if(value.done)controller.close();else controller.enqueue(value.value)}catch(error){if(!canceled)controller.error(error)}},async cancel(){canceled=true;await gate;await reader.cancel()}});
  return new Response(body,{status:response.status,headers:response.headers});
 }) as typeof fetch;
 heldWatch={entered:arrival,release,restore(){globalThis.fetch=original;release()}};return {held:true};
}
export async function watchTerminalEntered(){check(!!heldWatch,'watch_hold_state');await heldWatch!.entered;return {entered:true}}
export function releaseWatchTerminal(){check(!!heldWatch,'watch_hold_state');heldWatch!.restore();return {released:true}}
export async function ledgerEnvelopeFacts(){check(!!wowNamespace,'ledger_namespace');const {WOW_LEDGER_DB}=await import('../../core/src/payments/wow-spend-ledger');
 const value=await new Promise<{ciphertext:Uint8Array;revision:number}>((yes,no)=>{const open=indexedDB.open(WOW_LEDGER_DB,1);open.onerror=()=>no(new Error('ledger_open'));open.onupgradeneeded=()=>open.transaction?.abort();open.onsuccess=()=>{const db=open.result,tx=db.transaction('wallets'),get=tx.objectStore('wallets').get(wowNamespace);tx.oncomplete=()=>{db.close();yes(get.result)};tx.onabort=()=>{db.close();no(new Error('ledger_read'))}}});
 check(value?.ciphertext instanceof Uint8Array,'ledger_ciphertext');return {ciphertextDigest32:bytesToHex(sha256(value.ciphertext)),revision:value.revision};
}

export async function retireRole(){heldWatch?.restore();return closeRole()}


/** Exact public C1 bytes, never a separately generated deposit. */
export async function leaderExactWowSource(transaction:number[],ring=false){
 check(role==='leader'&&!!nativeCase&&transaction.length>0&&transaction.length<=1000000,'exact_wow_source');
 const raw=new Uint8Array(transaction);const evidence=JSON.parse(new TextDecoder().decode(nativeCase!.fixtureWowTransactionEvidence(raw,ring)));
 check(evidence.transaction_blob===bytesToHex(raw),'exact_wow_source_wire');await control({wow:evidence});return {transaction32:evidence.transaction};
}
export async function leaderObserveDeposit(transaction:string){phase='leader_observe_wow';await resumeMaker();await approved(settlement!.observeWowDeposit(transaction),'settlement-approve');return {observed:true};}
export async function leaderRelease(){phase='leader_release_msg5';await resumeMaker();const raw=await approved(settlement!.releaseMsg5(),'settlement-approve');const metadata=JSON.parse(raw);check(metadata.effects?.some((effect:{kind:string;state:string})=>effect.kind==='msg5'&&effect.state==='submitted'),'msg5_not_submitted');return {released:true};}
export async function followerObserveDeposit(){phase='follower_observe_wow';const result=await follower!.observeDeposit();return {metadata:result.metadata};}
export async function followerRejectBadRelease(valid:number[]){
 phase='follower_bad_release';const event=JSON.parse(new TextDecoder().decode(new Uint8Array(valid)));check(typeof event.sig==='string'&&/^[0-9a-f]{128}$/.test(event.sig),'bad_release_source');
 event.sig=(event.sig[0]==='0'?'1':'0')+event.sig.slice(1);const bad=new TextEncoder().encode(JSON.stringify(event));
 let refused=false;try{await approved(follower!.prepareClaim(bad));}catch{refused=true;}finally{bad.fill(0);}
 check(refused,'bad_release_accepted');await follower!.close();return {refused:true};
}
export async function followerClaim(valid:number[]){phase='follower_claim_prepare';const prepared=await approved(follower!.prepareClaim(new Uint8Array(valid)));phase='follower_claim_dispatch';const dispatched=await approved(follower!.dispatchClaim());check(dispatched.effect?.kind==='claim','claim_effect_missing');return {prepared:prepared.metadata,dispatched};}
export async function leaderClaimSource(claim:number[],transaction:number[]){
 phase='leader_claim_source';check(!!nativeCase&&claim.length>0&&claim.length<=100000,'claim_source');
 const ltc=JSON.parse(new TextDecoder().decode(nativeCase!.fixtureLtcEvidence(155n,new Uint8Array(),new Uint8Array(claim))));await control({ltc});
 await leaderExactWowSource(transaction,true);return {installed:true};
}
export async function leaderRedeem(){phase='leader_wow_redeem';await resumeMaker();await approved(settlement!.prepareWowSweep(),'settlement-approve');
 const raw=await approved(settlement!.publishRecovery('wow-sweep'),'settlement-approve'),metadata=JSON.parse(raw);
 const effect=metadata.effects?.find((row:{kind:string})=>row.kind==='wow-sweep');check(effect&&effect.state==='submitted','wow_redemption_missing');return {effect};
}
/** Ciphertext-only observation excludes fence retirement, plaintext and private keys. */
export async function protocolCiphertextFacts(){
 const {PROTOCOL_DB}=await import('../../core/src/swaps/basicswap/protocol-indexeddb');
 return new Promise<{rows:string[]}>((yes,no)=>{const request=indexedDB.open(PROTOCOL_DB,1);request.onerror=()=>no(new Error('protocol_observation_open'));request.onupgradeneeded=()=>request.transaction?.abort();
 request.onsuccess=()=>{const db=request.result,tx=db.transaction('records'),get=tx.objectStore('records').getAll();tx.oncomplete=()=>{try{check(get.result.every((value:unknown)=>value instanceof Uint8Array),'protocol_observation_rows');yes({rows:get.result.map((value:Uint8Array)=>bytesToHex(sha256(value))).sort()});}catch(error){no(error)}finally{db.close()}};tx.onabort=()=>{db.close();no(new Error('protocol_observation_read'))};};});
}
export async function initializeColdFollower(input:{password:string;epoch:number}){
 check(!wallet&&/^[0-9a-f]{64}$/.test(input.password)&&Number.isSafeInteger(input.epoch),'cold_initialize_arguments');role='follower';password=input.password;epoch=input.epoch;memoryChrome();
 const response=await fetch('/smirk_wasm_bg.wasm',{cache:'no-store'});check(response.ok,'wallet_artifact');await initializeWithArtifactDigest(await response.arrayBuffer());
 const {walletKeystore,storage}=await import('../../extension/src/popup/singletons');wallet=await walletKeystore.unlock(password);wallet.sessionExpiresAtMs=(epoch+3600)*1000;
 const {readBackendConfig,applyBackendConfig}=await import('../../core/src/api/backend-config');const saved=await readBackendConfig(storage);check(!!saved,'cold_backend_missing');applyBackendConfig(saved!);
 const {chainProviders}=await import('../../core/src/chain/registry'),{SmirkUtxoProvider,SmirkLwsProvider}=await import('../../core/src/chain/smirk-backend');chainProviders.setUtxo('ltc',new SmirkUtxoProvider('ltc',api));chainProviders.setLws('wow',new SmirkLwsProvider('wow',api));
 const {ensureSessionSecrets}=await import('../../extension/src/popup/session-signing');await ensureSessionSecrets(wallet);
 const {loadProduct}=await import('@smirk/internal/native-swap-product-config');const native=await loadProduct();observeCleanup([native.PlatformFollowerRecovery]);check(typeof native.PlatformFollowerRecovery==='function','cold_recovery_class_missing');observeColdRestore(native.PlatformFollowerRecovery!);
 const {NativeSwapSession}=await import('../../extension/src/popup/native-swap-session');coldManager=new NativeSwapSession(wallet);
 const file=document.createElement('input');file.type='file';file.id='qualification-cold-file';file.addEventListener('change',()=>{const selected=file.files?.[0];check(!!selected&&!coldOpening,'cold_file_selection');phase='cold_file_open';coldOpening=coldManager!.openFollowerRecoveryFile(selected!,qualificationLife.signal);void coldOpening.catch(()=>{});});document.body.append(file);
 phase='cold_initialized';return {initialized:true};
}
export async function coldOpenComplete(){check(!!coldOpening,'cold_file_missing');await coldOpening;const view=coldManager!.view();check(!!view.followerRecovery&&!view.taker&&!view.maker,'cold_recovery_owner');phase='cold_file_opened';return {metadata:view.followerRecovery!.metadata};}
export async function coldPrepareClaim(valid:number[]){
 phase='cold_claim_prepare';const text=new TextDecoder('utf-8',{fatal:true}).decode(new Uint8Array(valid));let view=coldManager!.view();coldManager!.followerRecoveryMessage(text,{scopeKey:view.scopeKey,revision:view.revision});view=coldManager!.view();
 const digest32=bytesToHex(sha256(new TextEncoder().encode(text)));check(view.followerRecovery?.messages.some(row=>row.digest32===digest32),'cold_release_staging');
 await approved(coldManager!.requestFollowerRecovery('prepare-claim',{scopeKey:view.scopeKey,revision:view.revision},digest32),'native-recovery-confirm');return {metadata:coldManager!.view().followerRecovery!.metadata};
}
export async function coldDispatchClaim(){phase='cold_claim_dispatch';const view=coldManager!.view();await approved(coldManager!.requestFollowerRecovery('dispatch-claim',{scopeKey:view.scopeKey,revision:view.revision}),'native-recovery-confirm');const result=coldManager!.view().followerRecovery!;check(result.effect?.kind==='claim','cold_claim_effect');return {metadata:result.metadata,effect:result.effect};}
export async function coldRejectFunding(){check(!!coldManager,'cold_owner_missing');let refused=false;const view=coldManager!.view();try{await coldManager!.takeOffer('0'.repeat(64),'1',{scopeKey:view.scopeKey,revision:view.revision});}catch{refused=true;}check(refused,'cold_funding_reopened');return {refused:true};}
export async function rejectRepeatClaim(cold:boolean){
 phase='follower_repeat_claim';let refused=false;
 try{if(cold){const view=coldManager!.view();await approved(coldManager!.requestFollowerRecovery('dispatch-claim',{scopeKey:view.scopeKey,revision:view.revision}),'native-recovery-confirm');}else await approved(follower!.dispatchClaim());}catch{refused=true;}
 check(refused,'claim_dispatch_repeated');return {refused:true};
}

export async function leaderRepeatSweep(){phase='leader_repeat_sweep';await resumeMaker();let refused=false;try{await approved(settlement!.publishRecovery('wow-sweep'),'settlement-approve');}catch{refused=true;}return {refused};}

/** Fresh target uses no wallet creation, unlock, ledger install or inventory filtering. */
export async function initializePortableFollower(input:{password:string;epoch:number}){
 check(!wallet&&!portableRoot&&/^[0-9a-f]{64}$/.test(input.password)&&Number.isSafeInteger(input.epoch),'portable_initialize_arguments');
 role='follower';password=input.password;epoch=input.epoch;memoryChrome(true);
 const response=await fetch('/smirk_wasm_bg.wasm',{cache:'no-store'});check(response.ok,'wallet_artifact');await initializeWithArtifactDigest(await response.arrayBuffer());
 api.setBaseUrl(location.origin+'/api/v1');api.setWalletApiStyle('namespaced');
 const {chainProviders}=await import('../../core/src/chain/registry'),{SmirkUtxoProvider,SmirkLwsProvider}=await import('../../core/src/chain/smirk-backend');
 chainProviders.setUtxo('ltc',new SmirkUtxoProvider('ltc',api));chainProviders.setLws('wow',new SmirkLwsProvider('wow',api));
 const {loadProduct}=await import('@smirk/internal/native-swap-product-config');const native=await loadProduct();observeCleanup([native.PlatformFollowerRecovery]);observeColdRestore(native.PlatformFollowerRecovery!);
 const {NativeFollowerRecoveryController}=await import('../../extension/src/popup/native-follower-recovery-controller');
 const open=NativeFollowerRecoveryController.openPortable;
 NativeFollowerRecoveryController.openPortable=function(...args:Parameters<typeof open>){
  phase='portable_open';const pending=Reflect.apply(open,this,args);portableOpening=pending;
  return pending.then(value=>{portableController=value;portableOpening=undefined;phase='portable_opened';return value;},error=>{walletFailure=error;portableOpening=undefined;phase='portable_open_refused';throw error;});
 };
 const {h,render}=await import('preact'),{PortableFollowerRecoveryEntry}=await import('../../extension/src/popup/portable-follower-recovery-entry');
 portableRoot=document.createElement('div');document.body.append(portableRoot);render(h(PortableFollowerRecoveryEntry,{backendReady:Promise.resolve()}),portableRoot);portableUnmount=()=>render(null,portableRoot!);
 return {initialized:true,privilegedChromeStorage:false};
}
export async function portableOpenComplete(){
 const end=performance.now()+60000;while(!portableController){if(walletFailure)throw walletFailure;check(performance.now()<end,'portable_open_deadline');await new Promise(yes=>setTimeout(yes,10));}
 const view=portableController.view();check(!view.closed&&!view.busy,'portable_open_state');return {metadata:view.metadata};
}
export async function portableProfileFacts(){
 check(!!portableLocalArea,'portable_storage_missing');const values=await portableLocalArea!.get(null);
 return {chromeKeys:Object.keys(values).length,databases:(await indexedDB.databases()).length,localKeys:localStorage.length,sessionKeys:sessionStorage.length};
}
export async function portableRejectFunding(){
 const {walletKeystore}=await import('../../extension/src/popup/singletons');let refused=0;
 for(const work of [()=>walletKeystore.beginLtcSpend(undefined as never),()=>walletKeystore.beginWowSpend(undefined as never),()=>walletKeystore.installLtcSpendLedger(undefined as never),()=>walletKeystore.installWowSpendLedger(undefined as never)]){
  try{await work();}catch(error){check(!!error&&typeof error==='object'&&Object.getOwnPropertyDescriptor(error,'cause')?.value==='follower_recovery_only','portable_funding_wrong_cause');refused++;}
 }
 let ordinaryUnlock=false;try{walletKeystore.getUnlocked();}catch{ordinaryUnlock=true;}
 check(refused===4&&ordinaryUnlock,'portable_funding_opened');return {ordinaryFundingRefused:true,ordinaryWalletUnavailable:true};
}
export async function portableApproveAction(){
 check(!!portableController,'portable_owner_missing');await button('native-recovery-confirm',qualificationLife.signal);await buttonWaitPassword(qualificationLife.signal);
 const end=performance.now()+60000;while(portableController!.view().busy){check(performance.now()<end,'portable_action_deadline');await new Promise(yes=>setTimeout(yes,10));}
 const view=portableController!.view();check(!view.closed,'portable_action_closed');return {metadata:view.metadata,effect:view.effect,phase:view.phase};
}
export async function portableCloseComplete(){check(!!portableController,'portable_owner_missing');await portableController!.close();check(portableController!.view().closed,'portable_close_unknown');return {closed:true,nativeCloses,nativeFrees};}
export async function portableRejectRepeatClaim(){
 check(!!portableController,'portable_owner_missing');let refused=false;try{await approved(portableController!.request('dispatch-claim'),'native-recovery-confirm');}catch{refused=true;}check(refused,'portable_claim_repeated');return {refused:true};
}

/** Closed diagnostic labels only. This callback grants no storage or native authority. */
export function observeCapturePhase(label:string){
 check(['portable_capture_metadata','portable_capture_archive','portable_capture_authenticate','portable_capture_outbox','portable_capture_original','portable_capture_recovery','portable_capture_wow','portable_capture_validate'].includes(label),'capture_observation_label');phase=label;
 const record=(globalThis as unknown as {_recordFollowerCaptureStage?:(label:string)=>Promise<void>})._recordFollowerCaptureStage;
 if(record)void record(label).catch(()=>{});
}

let nativeErrorObservationInstalled=false,nativeErrorCalls=0,nativeErrorRefusals=0,nativeErrorCaught=false,nativeErrorPrimary:unknown;
function observeNativeErrorResult(value:unknown){
 if(typeof value!=='string')return;
 try{const row=JSON.parse(value);if(row&&typeof row==='object'&&Object.hasOwn(row,'kind')&&['Refused','OutcomeUnknown'].includes(row.kind))nativeErrorRefusals++;}catch{}
}
/** Preserve receiver, arguments, result and even a falsy thrown value. */
function observedNativeErrorCall(original:Function,receiver:unknown,args:unknown[]){
 nativeErrorCalls++;
 const failed=(error:unknown):never=>{nativeErrorRefusals++;if(!nativeErrorCaught){nativeErrorCaught=true;nativeErrorPrimary=error;}throw error;};
 try{const result=Reflect.apply(original,receiver,args);
  if(result instanceof Promise)return result.then(value=>{observeNativeErrorResult(value);return value;},failed);
  observeNativeErrorResult(result);return result;
 }catch(error){return failed(error);}
}
export async function installNativeErrorObservation(){
 check(role==='follower'&&!nativeErrorObservationInstalled&&!!follower,'native_error_observation_state');nativeErrorObservationInstalled=true;
 const {loadProduct}=await import('@smirk/internal/native-swap-product-config'),native=await loadProduct();
 const prototype=native.PlatformFollowerRecovery!.prototype as unknown as Record<string,unknown>;
 if(Object.isFrozen(prototype))return {installed:true};
 for(const name of ['previewAction','prepareClaim']){const original=prototype[name];check(typeof original==='function','native_error_method_missing');prototype[name]=function(this:unknown,...args:unknown[]){return observedNativeErrorCall(original as Function,this,args);};}
 return {installed:true};
}
export function nativeErrorFacts(){check(nativeErrorObservationInstalled,'native_error_observation_state');return {calls:nativeErrorCalls,refusals:nativeErrorRefusals};}
