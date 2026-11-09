/** Fundless two-profile reverse Session/UI fixture. No native or product owner hooks. */
import {render} from 'preact';
import {useState} from 'preact/hooks';
import {StateProvider} from '@smirk/ui';
import {InMemoryStorage,RouteController,SessionStateStore,generateMnemonicPhrase,api,writeBackendConfig} from '@smirk/core';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {initializeWithArtifactDigest} from '../../wasm/src/index';
import {authoritativeChromeStorage} from './authoritative-chrome-storage';
import {emptyNativeSwapDraft,nativeSwapProposal,nativeSwapRecoveryProposal,nativeReverseMakerProposal} from '../../extension/src/popup/native-swap-intent';
import type {NativeSwapDraftScope} from '../../extension/src/popup/native-swap-draft-state';
import type {NativeSwapSession} from '../../extension/src/popup/native-swap-session';
import type {NativeSwapRoute as RouteComponent} from '../../extension/src/popup/routes/native-swap';
import type {UnlockedWallet} from '@smirk/core';

const check=(value:unknown,cause:string):void=>{if(!value)throw Error(cause)};
let wallet:UnlockedWallet|undefined,manager:NativeSwapSession|undefined,root:HTMLDivElement|undefined;
let Route:typeof RouteComponent,phase='uninitialized',fixtureProjected=false,closeWallet:(()=>Promise<void>)|undefined;
export const currentPhase=()=>phase;
function installChromeStorage(){
 const listeners=new Set<(changes:Record<string,unknown>,area:string)=>void>();
 const emit=(keys:string[],area:string)=>{const changes=Object.fromEntries(keys.map(key=>[key,{}]));for(const listener of listeners)listener(changes,area)};
 const local=authoritativeChromeStorage('smirk-ordinary-reverse-session-ui-v1',keys=>emit(keys,'local')).area,values=new Map<string,unknown>();
 const session={async get(key:string){return values.has(key)?{[key]:structuredClone(values.get(key))}:{}},async set(rows:Record<string,unknown>){for(const[key,value]of Object.entries(rows))values.set(key,structuredClone(value));emit(Object.keys(rows),'session')},async remove(key:string){values.delete(key);emit([key],'session')}};
 Object.assign(globalThis,{chrome:{runtime:{getURL:()=>new URL('/smirk_wasm_bg.wasm',location.href).href},storage:{local,session,onChanged:{addListener:(listener:never)=>listeners.add(listener),removeListener:(listener:never)=>listeners.delete(listener)}}}});
}
function Surface(props:{store:SessionStateStore;router:RouteController;scope:NativeSwapDraftScope;relay:string;reverse:{maker:boolean;requester:boolean};takerAuthoring:boolean;followerRecovery:boolean;historicalRecovery:boolean}){
 const [draft,setDraft]=useState(()=>({...emptyNativeSwapDraft(),relays:[props.relay]})),actual=manager!;
 return <StateProvider store={props.store} router={props.router}><Route manager={actual} availability={actual.view().availability} draft={draft} draftScope={props.scope} backendLabel="Synthetic loopback source"
  walletExpiryMs={wallet!.sessionExpiresAtMs!} recoveryOpeningAvailable={props.historicalRecovery} recoveryOpeningReason="unavailable"
  takerAuthoringAvailable={props.takerAuthoring} followerRecoveryAvailable={props.followerRecovery} reverseMakerAvailable={props.reverse.maker} reverseRequesterAvailable={props.reverse.requester}
  onDraftPatch={(scope,patch)=>{check(scope===props.scope,'draft_scope_changed');setDraft(value=>({...value,[patch.field]:patch.value}))}}
  onInitialize={()=>actual.initializeMaker(props.takerAuthoring?nativeSwapRecoveryProposal(draft,Date.now(),wallet!.sessionExpiresAtMs):nativeSwapProposal(draft,Date.now(),wallet!.sessionExpiresAtMs),draft.relays)}
  onInitializeReverse={()=>{const view=actual.view();return actual.initializeReverseMaker(nativeReverseMakerProposal(draft,Date.now(),wallet!.sessionExpiresAtMs),draft.relays,{scopeKey:view.scopeKey,revision:view.revision});}}
  onLoadRecoveries={()=>actual.loadRecoveries()} onScanOffers={(relays,signal)=>actual.scanOffers(relays,signal)} onScanReverseOffers={(relays,signal)=>actual.scanReverseOffers(relays,signal)}
  onOpenFollowerRecovery={(file,signal)=>actual.openFollowerRecoveryFile(file,signal)} onFullUnlock={async()=>{throw Error('new_full_unlock_not_admitted')}} onCancelUnlock={()=>{}}
  onOpenPersistent={async()=>{throw Error('new_surface_not_admitted')}}/></StateProvider>;
}
export async function initializeRole(input:{role:'maker'|'requester'|'forward-maker';password:string;epoch:number;cold?:boolean}){
 check(!wallet&&!manager&&['maker','requester','forward-maker'].includes(input.role)&&/^[0-9a-f]{64}$/.test(input.password)&&Number.isSafeInteger(input.epoch),'initialize_arguments');
 check(location.protocol==='http:'&&location.hostname==='127.0.0.1'&&Boolean(location.port),'loopback_required');fixtureProjected=input.role==='forward-maker';phase='initializing';installChromeStorage();
 const artifact=await fetch('/smirk_wasm_bg.wasm',{cache:'no-store'});check(artifact.ok,'wallet_artifact');await initializeWithArtifactDigest(await artifact.arrayBuffer());
 const {walletKeystore,storage}=await import('../../extension/src/popup/singletons');closeWallet=()=>walletKeystore.lock();
 wallet=input.cold?await walletKeystore.unlock(input.password):await walletKeystore.createWallet({mnemonic:generateMnemonicPhrase(),password:input.password,iterations:1000});
 wallet.sessionExpiresAtMs=(input.epoch+172860)*1000;const {ensureSessionSecrets}=await import('../../extension/src/popup/session-signing');await ensureSessionSecrets(wallet);
 const config={url:location.origin+'/api/v1',apiStyle:'namespaced' as const,chosenAt:Date.now()};
 if(input.cold){const {readBackendConfig,applyBackendConfig}=await import('../../core/src/api/backend-config');const saved=await readBackendConfig(storage);check(saved?.url===config.url&&saved.apiStyle===config.apiStyle,'cold_backend_changed');applyBackendConfig(saved!);}
 else{api.setBaseUrl(config.url);api.setWalletApiStyle(config.apiStyle);await writeBackendConfig(storage,config);}
 const {chainProviders,SmirkUtxoProvider,SmirkLwsProvider}=await import('@smirk/core');chainProviders.setUtxo('ltc',new SmirkUtxoProvider('ltc',api));chainProviders.setLws('wow',new SmirkLwsProvider('wow',api));
 if(!input.cold){await walletKeystore.installLtcSpendLedger(wallet);await walletKeystore.installWowSpendLedger(wallet);await storage.set('smirk.security.operation-password.v1',{requirePasswordForSends:true,requirePasswordForSigning:false});}
 const {NativeSwapSession}=await import('../../extension/src/popup/native-swap-session');({NativeSwapRoute:Route}=await import('../../extension/src/popup/routes/native-swap'));
 const {readNativeSwapSourcePolicy}=await import('../../extension/src/popup/native-swap-policy'),{readNativeReverseSourcePolicy}=await import('../../extension/src/popup/native-reverse-source');
 const policy=readNativeSwapSourcePolicy(),reverse=readNativeReverseSourcePolicy();manager=new NativeSwapSession(wallet);
 const store=new SessionStateStore(new InMemoryStorage()),router=new RouteController(store);await router.navigate(input.cold?'swap/native/saved':input.role==='maker'||input.role==='forward-maker'?'swap/native/my-offers':'swap/native/browse');
 const scope:NativeSwapDraftScope={fingerprint:wallet.fingerprint,backendUrl:config.url,apiStyle:config.apiStyle,apiEpoch:api.getBackendGeneration()};root=document.createElement('div');document.body.append(root);
 render(<Surface store={store} router={router} scope={scope} relay={location.origin.replace('http:','ws:')+'/relay'} reverse={reverse} takerAuthoring={policy.takerAuthoring==='available'} followerRecovery={policy.followerRecovery==='available'} historicalRecovery={policy.historicalRecovery==='available'}/>,root);
 phase=input.cold?'cold-ready':'ready';return {role:input.role,cold:input.cold===true,sessionUi:true,productInstrumentation:fixtureProjected,nativeProductInstrumentation:false,syntheticChain:true};
}
export function sessionView(){check(!!manager,'session_missing');return manager!.view();}
/** Read-only authenticated ledger facts; keys, addresses and ciphertext do not cross the fixture. */
export async function ledgerFacts(){
 check(!!wallet,'wallet_missing');const {walletKeystore}=await import('../../extension/src/popup/singletons');
 const {LTC_LEDGER_DB}=await import('../../core/src/payments/utxo-spend-ledger'),{WOW_LEDGER_DB}=await import('../../core/src/payments/wow-spend-ledger');
 const ltc=await walletKeystore.captureLtcLedgerCodec(wallet!),wow=await walletKeystore.captureWowLedgerCodec(wallet!);
 async function read<T>(name:string,key:string):Promise<T>{return new Promise((resolve,reject)=>{const request=indexedDB.open(name);request.onupgradeneeded=()=>request.transaction!.abort();request.onerror=()=>reject(Error('ledger_read_refused'));request.onsuccess=()=>{const db=request.result;try{const tx=db.transaction('wallets','readonly'),row=tx.objectStore('wallets').get(key);tx.oncomplete=()=>{db.close();if(row.result===undefined)reject(Error('ledger_missing'));else resolve(row.result as T)};tx.onabort=()=>{db.close();reject(Error('ledger_read_refused'))}}catch{db.close();reject(Error('ledger_read_refused'))}}})}
 const ltcEnvelope=await read<Parameters<typeof ltc.open>[0]>(LTC_LEDGER_DB,ltc.namespace),wowEnvelope=await read<Parameters<typeof wow.open>[0]>(WOW_LEDGER_DB,wow.namespace),ltcState=ltc.open(ltcEnvelope),wowState=wow.open(wowEnvelope);
 ltc.assertCurrent();wow.assertCurrent();check(ltcState.operations.every(row=>row.state==='ReservedUnsigned'&&!row.attempted&&row.wire===null&&row.txid===null&&row.wireDigest===null),'unexpected_ltc_effect');check(wowState.operations.length===0,'unexpected_wow_effect');
 const digest=(value:unknown)=>bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))));return {ltcEnvelopeDigest32:digest(ltcEnvelope),wowEnvelopeDigest32:digest(wowEnvelope),unsignedLtcReservations:ltcState.operations.length,wowReservations:0,financialAttempts:0,signedTransactions:0};
}
export async function closeRole(){phase='closing';await manager?.close();check(!manager||manager.view().closed,'session_close_incomplete');if(root)render(null,root);await closeWallet?.();phase='closed';return {closed:true,productInstrumentation:fixtureProjected,nativeProductInstrumentation:false};}
