/** Fundless two-profile reverse qualification. Actual native/Core owners, no caller custody. */
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {initializeWithArtifactDigest} from '../../wasm/src/index';
import {generateMnemonicPhrase,api,writeBackendConfig} from '../../core/src/index';
import {authoritativeChromeStorage} from './authoritative-chrome-storage';
import {awaitOwnerConsent} from './basicswap-protocol-owner';
import type {UnlockedWallet} from '../../core/src/keystore';
import type {OwnedReverseMakerHandle,OwnedReverseRequesterHandle,OwnedReverseLeaderContinuation,OwnedInitialActiveFollowerHandle,OwnedLeaderFundingPreview,OwnedLeaderRecovery} from '../../extension/src/popup/protocol-owner';
const check=(value:unknown,cause:string):void=>{if(!value)throw new Error(cause);};
let phase='initialize',password='',epoch=0,role:'maker'|'requester',wallet:UnlockedWallet|undefined;
let maker:OwnedReverseMakerHandle|undefined,requester:OwnedReverseRequesterHandle|undefined,follower:OwnedInitialActiveFollowerHandle|undefined,leader:OwnedReverseLeaderContinuation|undefined;
let preview:OwnedLeaderFundingPreview|undefined,recovery:OwnedLeaderRecovery|undefined;
const owner=()=>import('../../extension/src/popup/protocol-owner');
export const currentPhase=()=>phase;
function fixtureChrome(){
 const listeners=new Set<(changes:Record<string,unknown>,area:string)=>void>();
 const emit=(keys:string[],area:string)=>{const changes=Object.fromEntries(keys.map(key=>[key,{}]));for(const listener of listeners)listener(changes,area);};
 const local=authoritativeChromeStorage('smirk-reverse-qualification-storage-v1',keys=>emit(keys,'local')).area,data=new Map<string,unknown>();
 const session={async get(key:string){return data.has(key)?{[key]:structuredClone(data.get(key))}:{};},async set(values:Record<string,unknown>){for(const[key,value]of Object.entries(values))data.set(key,structuredClone(value));emit(Object.keys(values),'session');},async remove(key:string){data.delete(key);emit([key],'session');}};
 Object.assign(globalThis,{chrome:{runtime:{getURL:()=>new URL('/smirk_wasm_bg.wasm',location.href).href},storage:{local,session,onChanged:{addListener:(listener:never)=>listeners.add(listener),removeListener:(listener:never)=>listeners.delete(listener)}}}});
}
async function click(id:string,signal:AbortSignal){
 const until=performance.now()+15000;
 while(!document.querySelector(`[data-testid="${id}"]`)){signal.throwIfAborted();check(performance.now()<until,'control_missing');await new Promise(resolve=>setTimeout(resolve,5));}
 signal.throwIfAborted();document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click();
}
async function approved<T>(work:Promise<T>,control='protocol-stage-confirm'):Promise<T>{
 await awaitOwnerConsent(work,async signal=>{
  await click(control,signal);const until=performance.now()+15000;
  while(!document.querySelector('[data-testid="operation-password"]')){signal.throwIfAborted();check(performance.now()<until,'password_control_missing');await new Promise(resolve=>setTimeout(resolve,5));}
  const input=document.querySelector<HTMLInputElement>('[data-testid="operation-password"]')!;input.value=password;input.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(resolve=>setTimeout(resolve,0));await click('operation-password-confirm',signal);
 });return work;
}
export async function initializeRole(input:{role:'maker'|'requester';password:string;epoch:number;cold?:boolean}){
 check(!wallet&&['maker','requester'].includes(input.role)&&/^[0-9a-f]{64}$/.test(input.password)&&Number.isSafeInteger(input.epoch),'initialize_arguments');
 role=input.role;password=input.password;epoch=input.epoch;fixtureChrome();
 const response=await fetch('/smirk_wasm_bg.wasm',{cache:'no-store'});check(response.ok,'wallet_artifact');await initializeWithArtifactDigest(await response.arrayBuffer());
 const {walletKeystore,storage}=await import('../../extension/src/popup/singletons');
 wallet=input.cold?await walletKeystore.unlock(password):await walletKeystore.createWallet({mnemonic:generateMnemonicPhrase(),password,iterations:1000});
 wallet.sessionExpiresAtMs=(epoch+172860)*1000;
 const {ensureSessionSecrets}=await import('../../extension/src/popup/session-signing');await ensureSessionSecrets(wallet);
 const config={url:location.origin+'/api/v1',apiStyle:'namespaced' as const,chosenAt:Date.now()};
 if(input.cold){const {readBackendConfig,applyBackendConfig}=await import('../../core/src/api/backend-config');const saved=await readBackendConfig(storage);check(saved?.url===config.url&&saved.apiStyle===config.apiStyle,'cold_backend_changed');applyBackendConfig(saved!);}
 else{api.setBaseUrl(config.url);api.setWalletApiStyle(config.apiStyle);await writeBackendConfig(storage,config);}
 const {chainProviders}=await import('../../core/src/chain/registry'),{SmirkUtxoProvider,SmirkLwsProvider}=await import('../../core/src/chain/smirk-backend');
 chainProviders.setUtxo('ltc',new SmirkUtxoProvider('ltc',api));chainProviders.setLws('wow',new SmirkLwsProvider('wow',api));
 if(!input.cold)await storage.set('smirk.security.operation-password.v1',{requirePasswordForSends:true,requirePasswordForSigning:false});
 phase=input.cold?'cold-initialized':'initialized';return {role,finiteCustody:true,cold:input.cold===true};
}
const proposal=()=>({protocol_version:'8',coin_from:'9',coin_to:'3',amount_from:'50000000000',amount_to:'101000',min_bid_amount:'50000000000',time_valid:'3600',lock_type:'2',lock_value:'172800',swap_type:'5',message_nets:'nostr',fee_from:'260000000',fee_to:'1000',deadline:String(epoch+172800)});
export async function createMaker(relay:string,discovery:string){
 check(role==='maker'&&!maker,'maker_state');phase='maker-create';maker=await approved((await owner()).createNativeReverseMaker(proposal(),[relay],discovery));
 return {metadata:maker.observe(),transport:maker.transportBinding()};
}
export async function makerOffer(discovery:string){check(!!maker,'maker_missing');phase='maker-offer';const frame=await approved(maker!.prepareOfferOnce(discovery));return {wire:Array.from(frame.wire),metadata:maker!.observe(),transport:maker!.transportBinding()};}
export async function createRequester(wire:number[],relay:string){
 check(role==='requester'&&!requester,'requester_state');phase='requester-create';requester=await approved((await owner()).createNativeReverseRequester(new Uint8Array(wire),[relay]));return {metadata:requester.observe(),transport:requester.transportBinding()};
}
export async function requesterConnect(){check(!!requester,'requester_missing');phase='requester-connect';return Array.from((await approved(requester!.prepareConnectOnce())).wire);}
export async function makerAck(wire:number[]){check(!!maker,'maker_missing');phase='maker-ack';maker!.inspectConnect(new Uint8Array(wire));return Array.from((await approved(maker!.answerConnectOnce(new Uint8Array(wire)))).wire);}
export async function requesterAck(wire:number[]){check(!!requester,'requester_missing');phase='requester-ack-inspect';requester!.inspectAck(new Uint8Array(wire));phase='requester-ack-accept';await approved(requester!.acceptAckOnce(new Uint8Array(wire)));phase='requester-ack-view';return {metadata:requester!.observe(),transport:requester!.transportBinding()};}
export async function requesterIntent(){check(!!requester,'requester_missing');phase='requester-intent';const frame=await approved(requester!.prepareIntentOnce());check(frame.tag==='reverse-intent','reverse_intent_kind');return Array.from(frame.wire);}
export async function makerAccept(wire:number[]){
 check(!!maker&&!follower,'maker_state');phase='maker-configure';await approved(maker!.configureRecovery('1000000000'));
 phase='maker-accept';maker!.inspectIntent(new Uint8Array(wire));follower=await approved(maker!.acceptIntentOnce(new Uint8Array(wire)));
 const metadata=follower.observe();check(metadata.origin==='reverse-maker-follower-v1'&&metadata.protocolRole==='follower'&&metadata.direction==='wow-for-ltc'&&metadata.phase==='created'&&metadata.fundingReady===false,'follower_origin');
 phase='maker-reverse-accept';const frames=await approved(follower.materializeBid());check(frames.frames.length===5,'reverse_accept_parts');return {frames:frames.frames.map(frame=>Array.from(frame.wire)),metadata};
}
export async function requesterAccept(frames:number[][]){
 check(!!requester&&!leader&&frames.length===5,'requester_state');phase='requester-accept';const parts=frames.map(frame=>new Uint8Array(frame));
 const inspected=parts.map(part=>requester!.inspectReverseAcceptFrame(part));check(inspected.every((part,index)=>part.part===index&&part.parentId28===inspected[0]!.parentId28),'reverse_accept_association');
 leader=await approved(requester!.acceptReverseOnce(parts[0]!,parts.slice(1)),'protocol-leader-confirm');preview=await leader.preview();check(preview.fundingReady===false&&preview.reservation.operationId.length===64,'unsigned_reservation');
 phase='requester-catalog';await approved(leader.enrollRecoveryCatalog());phase='requester-msg2';const bundle=await approved(leader.materializeLeader());
 check(bundle.session32===preview.session32&&bundle.graphDigest32===preview.graphDigest32&&bundle.fundingReady===false,'leader_graph_binding');
 return {frames:bundle.envelopes.map(frame=>Array.from(frame.wire)),session32:preview.session32,graphDigest32:preview.graphDigest32,operation32:preview.reservation.operationId,planDigest32:preview.reservation.planDigest};
}
export async function makerMsg3(frames:number[][]){check(!!follower&&frames.length===5,'follower_state');phase='maker-msg3';return Array.from((await approved(follower!.prepareRefundOnce(new Uint8Array(frames[0]!),frames.slice(1).map(frame=>new Uint8Array(frame))))).wire);}
export async function requesterPrepare(wire:number[]){
 check(!!leader&&!!preview,'leader_missing');phase='requester-inspect-msg3';leader!.inspectLeaderRecovery(new Uint8Array(wire));phase='requester-prepare-v5';recovery=await approved(leader!.prepareLeaderRecovery(new Uint8Array(wire)));
 phase='requester-list-recovery';const page=await(await owner()).listNativeRecoveryLocators();check(page.entries.length===1&&page.next===null,'recovery_catalog');
 return {recovery,locator:page.entries[0]};
}
/** Authenticated original wallet read only after the runner has closed and reopened the actual profile. */
export async function inspectColdPrepared(locatorId:string){
 check(role==='requester'&&!requester&&!leader,'cold_owner_state');phase='cold-prepared';
 const opened=await approved((await owner()).openHistoricalPrepared(locatorId),'protocol-owner-confirm');
 try{check(opened.fundingReady===false,'historical_funding_refused');return {schema:opened.schema,locatorId:opened.locatorId,session32:opened.session32,graphDigest32:opened.graphDigest32,operation32:opened.operation32,preparedDigest32:opened.preparedDigest32,checkpointRevision:opened.checkpointRevision,checkpointDigest32:opened.checkpointDigest32,fundingReady:false};}finally{await opened.close();}
}
/** Authenticate actual ledger rows without exporting keys, addresses, ciphertext or signed wire. */
export async function inspectUnsignedEffects(){
 check(!!wallet,'wallet_missing');const {walletKeystore}=await import('../../extension/src/popup/singletons');
 const {LTC_LEDGER_DB}=await import('../../core/src/payments/utxo-spend-ledger'),{WOW_LEDGER_DB}=await import('../../core/src/payments/wow-spend-ledger');
 const ltc=await walletKeystore.captureLtcLedgerCodec(wallet!),wow=await walletKeystore.captureWowLedgerCodec(wallet!);
 async function read<T>(name:string,key:string):Promise<T>{return new Promise((resolve,reject)=>{
  const request=indexedDB.open(name);request.onupgradeneeded=()=>{request.transaction!.abort();};request.onerror=()=>reject(new Error('ledger_read_refused'));
  request.onsuccess=()=>{const db=request.result;try{const tx=db.transaction('wallets','readonly'),row=tx.objectStore('wallets').get(key);
   tx.oncomplete=()=>{db.close();if(row.result===undefined)reject(new Error('ledger_missing'));else resolve(row.result as T);};
   tx.onabort=()=>{db.close();reject(new Error('ledger_read_refused'));};}catch{db.close();reject(new Error('ledger_read_refused'));}};
 });}
 const ltcEnvelope=await read<Parameters<typeof ltc.open>[0]>(LTC_LEDGER_DB,ltc.namespace),wowEnvelope=await read<Parameters<typeof wow.open>[0]>(WOW_LEDGER_DB,wow.namespace);
 const ltcState=ltc.open(ltcEnvelope),wowState=wow.open(wowEnvelope);ltc.assertCurrent();wow.assertCurrent();
 check(ltcState.operations.every(row=>row.state==='ReservedUnsigned'&&!row.attempted&&row.wire===null&&row.txid===null&&row.wireDigest===null),'unexpected_ltc_effect');
 check(wowState.operations.length===0,'unexpected_wow_effect');
 const digest=(value:unknown)=>bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))));
 return {ltcEnvelopeDigest32:digest(ltcEnvelope),wowEnvelopeDigest32:digest(wowEnvelope),unsignedLtcReservations:ltcState.operations.length,wowReservations:0,financialAttempts:0,signedTransactions:0};
}
export async function closeRole(){
 phase='closing';const settled=await Promise.allSettled([follower?.close(),leader?.close(),maker?.close(),requester?.close()]);
 const {walletKeystore}=await import('../../extension/src/popup/singletons');await walletKeystore.lock();password='';
 check(settled.every(result=>result.status==='fulfilled'),'role_retirement');phase='closed';return {closed:true};
}
