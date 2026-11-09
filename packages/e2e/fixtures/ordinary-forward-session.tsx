/** Fundless loopback follower UI. Product owners and native methods stay untouched. */
import {render} from 'preact';
import {useState} from 'preact/hooks';
import {StateProvider} from '@smirk/ui';
import {InMemoryStorage, RouteController, SessionStateStore, generateMnemonicPhrase, api, writeBackendConfig} from '@smirk/core';
import {initializeWithArtifactDigest} from '../../wasm/src/index';
import {authoritativeChromeStorage} from './authoritative-chrome-storage';
import type {NativeSwapSession} from '../../extension/src/popup/native-swap-session';
import type {NativeSwapRoute as RouteComponent} from '../../extension/src/popup/routes/native-swap';
import {emptyNativeSwapDraft, nativeSwapRecoveryProposal} from '../../extension/src/popup/native-swap-intent';
import type {NativeSwapDraftScope} from '../../extension/src/popup/native-swap-draft-state';
import type {NativeSwapSourcePolicy} from '../../extension/src/popup/native-swap-policy';
import type {UnlockedWallet} from '@smirk/core';
import {bytesToHex, concatBytes} from '@noble/hashes/utils';
import {keccak_256} from '@noble/hashes/sha3';
import {ed25519} from '@noble/curves/ed25519';

const check=(value:unknown,cause:string):void=>{if(!value)throw new Error(cause)};
let wallet:UnlockedWallet|undefined, manager:NativeSwapSession|undefined, root:HTMLDivElement|undefined;
let phase='uninitialized', NativeSwapRoute:typeof RouteComponent, policy:NativeSwapSourcePolicy;
let closeWallet:(()=>Promise<void>)|undefined;
export const currentPhase=()=>phase;

function installChromeStorage(){
 const listeners=new Set<(changes:Record<string,unknown>,area:string)=>void>();
 const emit=(keys:string[],area:string)=>{const changes=Object.fromEntries(keys.map(key=>[key,{}]));for(const listener of listeners)listener(changes,area)};
 const local=authoritativeChromeStorage('smirk-ordinary-follower-session-ui-v1',keys=>emit(keys,'local')).area;
 const values=new Map<string,unknown>();
 const session={async get(key:string){return values.has(key)?{[key]:structuredClone(values.get(key))}:{}},
  async set(rows:Record<string,unknown>){for(const[key,value]of Object.entries(rows))values.set(key,structuredClone(value));emit(Object.keys(rows),'session')},
  async remove(key:string){values.delete(key);emit([key],'session')}};
 Object.assign(globalThis,{chrome:{runtime:{getURL:()=>new URL('/smirk_wasm_bg.wasm',location.href).href},
  storage:{local,session,onChanged:{addListener:(listener:never)=>listeners.add(listener),removeListener:(listener:never)=>listeners.delete(listener)}}}});
}

/** A public sender supplies a disposable output using receiver public keys only. */
function publicOutputFixture(publicSpend:string,publicView:string){
 const P=ed25519.ExtendedPoint,L=ed25519.CURVE.n,G=P.BASE,H=P.fromHex('8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94');
 const le=(value:Uint8Array)=>{let n=0n;for(let i=value.length-1;i>=0;i--)n=n*256n+BigInt(value[i]!);return n};
 const bytes=(n:bigint)=>{const value=new Uint8Array(32);for(let i=0;i<32;i++){value[i]=Number(n&255n);n>>=8n}return value};
 const random=()=>{const value=crypto.getRandomValues(new Uint8Array(64));try{return le(value)%L||1n}finally{value.fill(0)}};
 const hs=(value:Uint8Array)=>le(keccak_256(value))%L;
 const scalar=random(),publicKey=G.multiply(scalar),shared=hs(concatBytes(P.fromHex(publicView).multiply(8n*scalar%L).toRawBytes(),new Uint8Array([0])));
 const key=P.fromHex(publicSpend).add(G.multiply(shared)),mask=hs(concatBytes(new TextEncoder().encode('commitment_mask'),bytes(shared))),amount=1000000000000n;
 const owned={amount:String(amount),public_key:key.toHex(),tx_pub_key:publicKey.toHex(),index:0,global_index:7,height:1,
  rct:G.multiply(mask).add(H.multiply(amount)).toHex(),spend_key_images:[],subaddr_index:{major:0,minor:0}};
 const decoys=Array.from({length:42},(_,i)=>({global_index:i<7?i:i+1,public_key:G.multiply(random()).toHex(),rct:G.multiply(random()).add(H.multiply(3000000n)).toHex()}));
 return {unspent:{outputs:[owned],per_byte_fee:1,fee_mask:1},random:{amount_outs:[{amount:'0',outputs:decoys.slice(0,21)},{amount:'0',outputs:decoys.slice(21)}]}};
}

function Surface(props:{store:SessionStateStore;router:RouteController;scope:NativeSwapDraftScope;relay:string}){
 const [draft,setDraft]=useState(()=>({...emptyNativeSwapDraft(),relays:[props.relay]}));
 const actual=manager!;
 return <StateProvider store={props.store} router={props.router}><NativeSwapRoute manager={actual}
  availability={actual.view().availability} draft={draft} draftScope={props.scope} backendLabel="Synthetic loopback source"
  walletExpiryMs={wallet!.sessionExpiresAtMs!} recoveryOpeningAvailable={false} recoveryOpeningReason="unavailable"
  takerAuthoringAvailable={policy.takerAuthoring==='available'}
  followerRecoveryAvailable={policy.followerRecovery==='available'}
  onDraftPatch={(scope,patch)=>{check(scope===props.scope,'draft_scope_changed');setDraft(value=>({...value,[patch.field]:patch.value}))}}
  onInitialize={()=>actual.initializeMaker(nativeSwapRecoveryProposal(draft,Date.now(),wallet!.sessionExpiresAtMs),draft.relays)}
  onLoadRecoveries={()=>actual.loadRecoveries()} onScanOffers={(relays,signal)=>actual.scanOffers(relays,signal)}
  onOpenFollowerRecovery={(file,signal)=>actual.openFollowerRecoveryFile(file,signal)}
  onFullUnlock={async()=>{throw new Error('new_full_unlock_not_admitted')}} onCancelUnlock={()=>{}}
  onOpenPersistent={async()=>{throw new Error('new_surface_not_admitted')}}/></StateProvider>;
}

export async function initializeRole(input:{role:'follower';password:string;epoch:number}){
 check(!wallet&&!manager&&input.role==='follower'&&/^[0-9a-f]{64}$/.test(input.password)&&Number.isSafeInteger(input.epoch),'initialize_arguments');
 check(location.protocol==='http:'&&location.hostname==='127.0.0.1'&&Boolean(location.port),'loopback_required');
 phase='initializing';installChromeStorage();
 const artifact=await fetch('/smirk_wasm_bg.wasm',{cache:'no-store'});check(artifact.ok,'wallet_artifact');
 await initializeWithArtifactDigest(await artifact.arrayBuffer());
 const {walletKeystore,storage}=await import('../../extension/src/popup/singletons');
 closeWallet=()=>walletKeystore.lock();
 wallet=await walletKeystore.createWallet({mnemonic:generateMnemonicPhrase(),password:input.password,iterations:1000});
 wallet.sessionExpiresAtMs=(input.epoch+172860)*1000;
 const {ensureSessionSecrets}=await import('../../extension/src/popup/session-signing');await ensureSessionSecrets(wallet);
 const config={url:location.origin+'/api/v1',apiStyle:'namespaced' as const,chosenAt:Date.now()};
 api.setBaseUrl(config.url);api.setWalletApiStyle(config.apiStyle);await writeBackendConfig(storage,config);
 const {chainProviders,SmirkUtxoProvider,SmirkLwsProvider}=await import('@smirk/core');
 chainProviders.setUtxo('ltc',new SmirkUtxoProvider('ltc',api));chainProviders.setLws('wow',new SmirkLwsProvider('wow',api));
 await walletKeystore.installLtcSpendLedger(wallet);await walletKeystore.installWowSpendLedger(wallet);
 await storage.set('smirk.security.operation-password.v1',{requirePasswordForSends:true,requirePasswordForSigning:false});
 const outputs=publicOutputFixture(bytesToHex(wallet.keys.wow.publicSpendKey),bytesToHex(wallet.keys.wow.publicViewKey));
 const controlled=await fetch('/fixture/control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({wowUnspent:outputs.unspent,wowRandom:outputs.random})});check(controlled.ok,'public_output_source');
 const {NativeSwapSession}=await import('../../extension/src/popup/native-swap-session');
 ({NativeSwapRoute}=await import('../../extension/src/popup/routes/native-swap'));
 const {readNativeSwapSourcePolicy}=await import('../../extension/src/popup/native-swap-policy');policy=readNativeSwapSourcePolicy();
 manager=new NativeSwapSession(wallet);
 const store=new SessionStateStore(new InMemoryStorage()),router=new RouteController(store);await router.navigate('swap/native/browse');
 const scope:NativeSwapDraftScope={fingerprint:wallet.fingerprint,backendUrl:config.url,apiStyle:config.apiStyle,apiEpoch:api.getBackendGeneration()};
 root=document.createElement('div');document.body.append(root);
 render(<Surface store={store} router={router} scope={scope} relay={location.origin.replace('http:','ws:')+'/relay'}/>,root);
 phase='ready';return {role:'follower',sessionUi:true,productInstrumentation:false,syntheticChain:true};
}

/** Only the real session's public view crosses the fixture boundary. */
export function sessionView(){check(!!manager,'session_missing');return manager!.view()}
export async function followerClaimObservation(){check(!!manager,'session_missing');return manager!.publicOrdinaryFollowerClaimObservation()}
export function fileView(){const value=sessionView().taker?.backupFile;check(!!value,'file_missing');return {...value,phase:value!.phase==='verify'?'pending-verification':value!.phase}}

/** Read-only ledger association at the actual backend POST boundary, with no write hooks. */
export async function ledgerFacts(){
 check(!!wallet,'wallet_missing');const {walletKeystore}=await import('../../extension/src/popup/singletons');
 const {WOW_LEDGER_DB}=await import('../../core/src/payments/wow-spend-ledger');
 const codec=await walletKeystore.captureWowLedgerCodec(wallet!);
 const envelope=await new Promise<unknown>((resolve,reject)=>{const request=indexedDB.open(WOW_LEDGER_DB,1);request.onerror=()=>reject(new Error('ledger_open'));
  request.onupgradeneeded=()=>request.transaction?.abort();request.onsuccess=()=>{const db=request.result,tx=db.transaction('wallets','readonly'),get=tx.objectStore('wallets').get(codec.namespace);get.onerror=()=>reject(new Error('ledger_read'));get.onsuccess=()=>resolve(get.result);tx.oncomplete=()=>db.close();};});
 const state=codec.open(envelope as never);
 return {revision:state.revision,signingStartedWrites:null,observation:'read-only-no-write-instrumentation',rows:state.operations.map(row=>({operation32:row.id32,kind:row.kind,phase:row.phase,
  planDigest32:row.planDigest32,purpose:row.purpose??null,recipient:row.plan.recipient,feeRate:row.plan.feeRate,maxFee:row.plan.maxFee,
  transaction32:row.signed?.txid??null,wireDigest32:row.signed?.wireDigest32??null,
  attempts:row.signed?.attempts.map(attempt=>({id32:attempt.id32,state:attempt.state,wireDigest32:attempt.wireDigest32}))??[]}))};
}

export async function closeRole(){phase='closing';await manager?.close();check(!manager||manager.view().closed,'session_close_incomplete');if(root)render(null,root);await closeWallet?.();phase='closed';return {closed:true,productInstrumentation:false,nativeLifecycleCountersAvailable:false}}
export const retireRole=closeRole;

// No timing, wallet/native delegation or storage-write hooks are installed.
export const walletFailureCause=()=>undefined;
export const costObservation=()=>({});
