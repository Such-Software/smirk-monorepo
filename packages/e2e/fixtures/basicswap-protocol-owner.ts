/** Genuine disposable WalletKeystore + optional Rust owned journal, no delivery. */
import {initialize} from '../../wasm/src/index';
import {authoritativeChromeStorage} from './authoritative-chrome-storage';
import {generateMnemonicPhrase,api,writeBackendConfig} from '../../core/src/index';
import {PROTOCOL_DB} from '../../core/src/swaps/basicswap/protocol-indexeddb';
import {sha256} from '@noble/hashes/sha256';
import {hkdf} from '@noble/hashes/hkdf';
import {bytesToHex,hexToBytes} from '@noble/hashes/utils';
type Owner = typeof import('../../extension/src/popup/protocol-owner');
const check=(v:unknown,message:string):void=>{if(!v)throw new Error(message);};
const wait=async(predicate:()=>boolean,label:string)=>{const end=performance.now()+10000;while(!predicate()){if(performance.now()>=end)throw new Error(label);await new Promise(r=>setTimeout(r,5));}};
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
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
const proposal=()=>({protocol_version:'7',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',time_valid:'3600',lock_type:'2',lock_value:'7680',swap_type:'5',message_nets:'nostr',fee_from:'1000',fee_to:'260000000',deadline:String(Math.floor(Date.now()/1000)+7200)});
async function rejected(work:Promise<unknown>,owner:Owner,cause?:string){try{await work;}catch(error){check(error instanceof owner.ProtocolOwnerRefusal,'Unexpected owner refusal type.');if(cause)check((error as InstanceType<Owner['ProtocolOwnerRefusal']>).cause===cause,'Unexpected owner refusal cause.');return error as InstanceType<Owner['ProtocolOwnerRefusal']>;}throw new Error('Owner operation unexpectedly succeeded.');}
async function button(id:string){await wait(()=>!!document.querySelector(`[data-testid="${id}"]`),'Foreground control unavailable.');const button=document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;button.click();}
async function db():Promise<IDBDatabase>{return await new Promise((yes,no)=>{const r=indexedDB.open(PROTOCOL_DB,1);r.onsuccess=()=>yes(r.result);r.onerror=()=>no(new Error('Fixture database unavailable.'));});}
async function records():Promise<Map<string,string>>{const d=await db();try{return await new Promise((yes,no)=>{const t=d.transaction('records');const keys=t.objectStore('records').getAllKeys(),values=t.objectStore('records').getAll();t.oncomplete=()=>{check(keys.result.length<=16,'Fixture record bound exceeded.');yes(new Map(keys.result.map((k,i)=>[String(k),bytesToHex(sha256(values.result[i] as Uint8Array))])));};t.onabort=()=>no(new Error('Fixture record observation aborted.'));});}finally{d.close();}}
async function changeRecord(key:string,mutate:(raw:Uint8Array)=>Uint8Array):Promise<void>{const d=await db();try{await new Promise<void>((yes,no)=>{const t=d.transaction('records','readwrite',{durability:'strict'}),store=t.objectStore('records'),r=store.get(key);r.onsuccess=()=>store.put(mutate(new Uint8Array(r.result as Uint8Array)),key);t.oncomplete=()=>yes();t.onabort=()=>no(new Error('Fixture mutation aborted.'));});}finally{d.close();}}
async function available(key:string){return await navigator.locks.request(`${PROTOCOL_DB}:${key}`,{mode:'exclusive',ifAvailable:true},lock=>lock!==null);}
function terminal(mode:IDBTransactionMode,nth:number){
 const prototype=IDBTransaction.prototype,original=Object.getOwnPropertyDescriptor(prototype,'oncomplete')!;
 const occurred=deferred(),delivered=deferred();let seen=0;
 Object.defineProperty(prototype,'oncomplete',{...original,set(this:IDBTransaction,callback:(e:Event)=>void){
  if(this.db.name===PROTOCOL_DB&&this.mode===mode&&++seen===nth){Object.defineProperty(prototype,'oncomplete',original);original.set!.call(this,(e:Event)=>{occurred.resolve();void delivered.promise.then(()=>callback.call(this,e));});}
  else original.set!.call(this,callback);
 }});
 return {occurred:occurred.promise,release:delivered.resolve,restore(){Object.defineProperty(prototype,'oncomplete',original);delivered.resolve();}};
}
let phase='not_started';
export const currentPhase=()=>phase;
interface StockPacket {schema:1;digest:string;connect:number[]}
export async function run(stock?:StockPacket):Promise<string[]>{
 memoryChrome();const props:string[]=[];
 const response=await fetch('/smirk_wasm_bg.wasm',{cache:'no-store'});check(response.ok,'Wallet WASM unavailable.');await initialize(await response.arrayBuffer());
 const {storage,walletKeystore}=await import('../../extension/src/popup/singletons');
 let offset=0;const wall=Date.now.bind(Date);Date.now=()=>wall()+offset;
 const owner=await import('../../extension/src/popup/protocol-owner');Date.now=wall;
 const passwordBytes=crypto.getRandomValues(new Uint8Array(32));let password=bytesToHex(passwordBytes);passwordBytes.fill(0);
 try{
  phase='wallet_create';await walletKeystore.createWallet({mnemonic:generateMnemonicPhrase(),password});check(walletKeystore.captureSessionGeneration()===0,'Fresh wallet generation is not zero.');
  await rejected(owner.createOwnedJournal(proposal()),owner,'backend');
  await rejected(owner.createOwnedJournal({...proposal(),destination:'unbound'}),owner,'arguments');
  try{owner.claimOwner({type:'foreground-owner-capability'});throw new Error('Forged capability accepted.');}catch(e){check(e instanceof owner.ProtocolOwnerRefusal,'Forged capability refusal is not typed.');}
  const config={url:'https://backend.example.invalid/api/v1',apiStyle:'namespaced' as const,chosenAt:wall()};api.setBaseUrl(config.url);api.setWalletApiStyle(config.apiStyle);await writeBackendConfig(storage,config);
  props.push('actual fresh wallet generation zero is supported; unresolved backend and caller-labeled approval refuse without outbound calls');
  phase='cancel';let cancel=rejected(owner.createOwnedJournal(proposal()),owner,'canceled');await button('protocol-owner-cancel');await cancel;
  phase='deferred_artifact_focus';const originalFetch=globalThis.fetch,arrived=deferred(),release=deferred();
  globalThis.fetch=async(...args)=>{const request=originalFetch(...args);if(String(args[0]).includes('swap_core_bg.wasm')){arrived.resolve();await release.promise;}return await request;};
  const focus=Object.getOwnPropertyDescriptor(document,'hasFocus');
  try{const denied=rejected(owner.createOwnedJournal(proposal()),owner,'foreground');await button('protocol-owner-confirm');await arrived.promise;
   Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>false});release.resolve();await denied;
  }finally{release.resolve();globalThis.fetch=originalFetch;if(focus)Object.defineProperty(document,'hasFocus',focus);else delete (document as unknown as Record<string,unknown>).hasFocus;}
  props.push('foreground is rechecked after the actual deferred WASM load; cancellation and focus loss mint no author');
  const wasm=await import('@smirk/internal/protocol-owner-wasm') as Awaited<typeof import('@smirk/internal/protocol-owner-wasm')>&{protocol_owner_hkdf_fixture():boolean;protocol_owner_transfer_checks():boolean};
  check(wasm.protocol_owner_hkdf_fixture()&&wasm.protocol_owner_transfer_checks(),'Actual Rust derivation or transfer wipe regression failed.');
  check(bytesToHex(hkdf(sha256,new Uint8Array(22).fill(0x0b),hexToBytes('000102030405060708090a0b0c'),hexToBytes('f0f1f2f3f4f5f6f7f8f9'),32))==='3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf','JS/Rust RFC5869 Extract/Expand differ.');
  phase='password_create';await storage.set('smirk.security.operation-password.v1',{requirePasswordForSends:true,requirePasswordForSigning:false});
  const live=walletKeystore.getUnlocked();const created=owner.createOwnedJournal(proposal());await button('protocol-owner-confirm');
  await wait(()=>!!document.querySelector('[data-testid="operation-password"]'),'Actual password dialog unavailable.');
  const input=document.querySelector<HTMLInputElement>('[data-testid="operation-password"]')!;
  input.value=password+'x';input.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>setTimeout(r,0));await button('operation-password-confirm');
  await wait(()=>!!document.querySelector('[role="alert"]'),'Wrong password was not rejected.');
  check(walletKeystore.getUnlocked()===live,'Password failure replaced live wallet.');
  input.value=password;input.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>setTimeout(r,0));await button('operation-password-confirm');
  const initialized=await created;check(initialized.tag==='initialized'&&initialized.offer===null&&initialized.ack===null&&!initialized.fundingReady,'Initialized journal reported delivery or funds.');
  check(walletKeystore.getUnlocked()===live,'Password approval replaced live wallet.');const descriptor=structuredClone(initialized.descriptor);
  let expectedOffer:string|null=null,expectedAck:string|null=null;
  if(stock){
   phase='messaging';
   const peer=wasm as typeof wasm & {owned_messaging_discovery():string;owned_messaging_peer_request(wire:Uint8Array,now:bigint):Uint8Array;owned_messaging_peer_ack(offer:Uint8Array,ack:Uint8Array,now:bigint):boolean;owned_messaging_fixed_digest(wire:Uint8Array):string};
   check(peer.owned_messaging_fixed_digest(new Uint8Array(stock.connect))===stock.digest,'Native and actual WASM fixed bridge differ.');
   check(typeof initialized.prepareOfferOnce==='function'&&typeof initialized.answerConnectOnce==='function','New messaging artifact methods absent.');
   const preparing=initialized.prepareOfferOnce!(peer.owned_messaging_discovery());await button('protocol-messaging-confirm');
   await wait(()=>!!document.querySelector('[data-testid="operation-password"]'),'Fresh messaging password dialog unavailable.');
   const approval=document.querySelector<HTMLInputElement>('[data-testid="operation-password"]')!;
   approval.value=password;approval.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>setTimeout(r,0));await button('operation-password-confirm');
   const offer=await preparing;
   check(walletKeystore.getUnlocked()===live&&offer.tag==='offer'&&!offer.fundingReady&&!offer.responderRetained,'Offer custody or authority differs.');
   await rejected(initialized.answerConnectOnce!(new Uint8Array([0])),owner,'peer');
   const now=BigInt(Math.floor(wall()/1000));const connect=peer.owned_messaging_peer_request(offer.wire,now);
   const ack=await initialized.answerConnectOnce!(connect);
   check(peer.owned_messaging_peer_ack(offer.wire,ack.wire,now)&&ack.responderRetained&&!ack.fundingReady&&ack.offerEvent===offer.eventId,'Actual retained responder association differs.');
   await rejected(initialized.answerConnectOnce!(connect),owner,'capability');
   expectedOffer=offer.eventId;expectedAck=ack.eventId;
   props.push('actual initialized wallet and original journal prepare one OFFER and matching ACK after fresh consent/password, retain the same responder, preserve an invalid-peer refusal and refuse repeated exposure');
   props.push('actual new-feature WASM fixed scheduler transcript equals native bridge with a pinned-stock CONNECT; no random-wallet byte parity claim');
  }
  await initialized.close();check(await available(descriptor.storeNamespace32),'Completed close retained Web Lock.');
  props.push('real foreground confirmation and existing operation-password policy create only an initialized Rust owned journal with actual OsRng and completed readback');
  phase='observation';walletKeystore.lock();await walletKeystore.unlock(password);
  const observed=await owner.observeOwnedJournal(descriptor);check(observed.tag==='observed'&&observed.offer===expectedOffer&&observed.ack===expectedAck&&!observed.fundingReady,'Authenticated observation changed authority.');
  await rejected(owner.createOwnedJournal(descriptor),owner,'arguments');await rejected(owner.observeOwnedJournal({...descriptor,network:'regtest'}),owner,'arguments');
  await rejected(owner.observeOwnedJournal(undefined),owner,'arguments');
  const before=await records();let original:Uint8Array|undefined;
  await changeRecord(descriptor.storeNamespace32,raw=>{original=new Uint8Array(raw);raw[raw.length-1]!^=1;return raw;});
  try{const error=await rejected(owner.observeOwnedJournal(descriptor),owner,'storage');check(error.storage?.cause==='outbox authentication failed','AEAD refusal cause was flattened.');}finally{await changeRecord(descriptor.storeNamespace32,()=>original!);original?.fill(0);}
  check((await records()).get(descriptor.storeNamespace32)===before.get(descriptor.storeNamespace32),'Restored fixture ciphertext differs.');
  props.push('explicit descriptor plus fresh unlock authenticates unchanged Outbox bytes observation-only; missing, foreign and corrupt records never mint authority');
  phase='entropy';await storage.set('smirk.security.operation-password.v1',{requirePasswordForSends:false,requirePasswordForSigning:false});
  const entropy=crypto.getRandomValues.bind(crypto),prior=await records();
  crypto.getRandomValues=((value:ArrayBufferView|null)=>{if(!value||value.byteLength===24)throw new Error('PRIVATE_CANARY');return entropy(value);}) as typeof crypto.getRandomValues;
  try{const denied=rejected(owner.createOwnedJournal(proposal()),owner,'storage');await button('protocol-owner-confirm');const error=await denied;check(error.storage?.cause==='owner entropy unavailable','Entropy cause was flattened.');}finally{crypto.getRandomValues=entropy;}
  check(JSON.stringify([...await records()])===JSON.stringify([...prior]),'Failed entropy submitted a record.');
  props.push('actual Rust OsRng failure before grant preserves absence of new record and fixed typed cause');
  phase='commit_then_lock';const existing=await records(),gate=terminal('readwrite',2);
  try{const pending=rejected(owner.createOwnedJournal(proposal()),owner,'storage');await button('protocol-owner-confirm');await gate.occurred;
   const committed=await records(),keys=[...committed.keys()].filter(k=>!existing.has(k));check(keys.length===1,'Expected one actual committed new record.');const key=keys[0]!;
   walletKeystore.lock();await pending;check(!await available(key),'Caller cancellation released the host lock before terminal callback.');
   gate.release();
   const end=performance.now()+10000;while(!await available(key)){if(performance.now()>end)throw new Error('Terminal drain did not release lock.');await new Promise(r=>setTimeout(r,5));}
   check((await records()).get(key)===committed.get(key),'Late cleanup changed committed ciphertext.');
  }finally{gate.restore();}
  props.push('wallet lock after actual commit rejects public success and retains Web Lock until the real delayed terminal callback drains');
  await walletKeystore.unlock(password);
  phase='observation_cancel';const readGate=terminal('readonly',1);
  try{const denied=rejected(owner.observeOwnedJournal(descriptor),owner);await readGate.occurred;walletKeystore.lock();readGate.release();await denied;}finally{readGate.restore();}
  props.push('wallet cancellation after observation storage completion cannot return an authenticated stale result');
  await walletKeystore.unlock(password);
  phase='rollback';const denied=rejected(owner.createOwnedJournal(proposal()),owner,'clock');await wait(()=>!!document.querySelector('[data-testid="protocol-owner-confirm"]'),'Rollback prompt unavailable.');offset=-10000;await button('protocol-owner-confirm');await denied;offset=0;
  props.push('guarded wall-clock rollback during foreground confirmation permanently cancels that owner');
  if(stock){
   phase='messaging_revocation';
   const peer=wasm as typeof wasm & {owned_messaging_discovery():string;owned_messaging_peer_request(wire:Uint8Array,now:bigint):Uint8Array};
   const opening=owner.createOwnedJournal(proposal());await button('protocol-owner-confirm');const handle=await opening;
   const preparing=handle.prepareOfferOnce!(peer.owned_messaging_discovery());await button('protocol-messaging-confirm');const offer=await preparing;
   const connect=peer.owned_messaging_peer_request(offer.wire,BigInt(Math.floor(wall()/1000)));
   const gate=terminal('readwrite',1);
   try{const pending=rejected(handle.answerConnectOnce!(connect),owner);await gate.occurred;walletKeystore.lock();await pending;
    check(!await available(handle.descriptor.storeNamespace32),'ACK cancellation released the lock before terminal completion.');gate.release();
    const end=performance.now()+10000;while(!await available(handle.descriptor.storeNamespace32)){if(performance.now()>end)throw new Error('ACK terminal drain exceeded bound.');await new Promise(r=>setTimeout(r,5));}
   }finally{gate.restore();}
   props.push('wallet lock after actual ACK commit suppresses public output and holds the original Web Lock until terminal completion drains');
  }
  phase='complete';return props;
 }finally{offset=0;walletKeystore.lock();password='';}
}

/** Actual disposable custody through Created and durable unsigned reservation only. */
export function runTradeLifetime():Promise<string[]> { return runLeaderPreparation(true); }
let continuationVerification:string|undefined;
export function takeContinuationPublicVerification():string {
 const packet=continuationVerification;continuationVerification=undefined;
 if(!packet||new TextEncoder().encode(packet).length>128*1024)throw new Error('Public verification packet unavailable.');return packet;
}
type ContinuationCase='complete'|'completion-expiry'|'result-expiry'|'provider'|'wallet-lock'|'expired-peer'|'reservation-unknown'|'forged-completion'|'late-completion'|'backend';
export function runLeaderContinuation(mode:ContinuationCase='complete'):Promise<string[]> { return runLeaderPreparation(true,true,mode); }
export async function runLeaderPreparation(trade=false,continuation=false,mode:ContinuationCase='complete'):Promise<string[]> {
 const wall=Date.now.bind(Date),mono=performance.now.bind(performance);let offset=0,monoOffset=0;let frozen:number|undefined;
 if(trade){Date.now=()=>(frozen??wall())+offset;Object.defineProperty(performance,'now',{configurable:true,value:()=>mono()+offset+monoOffset});}
 memoryChrome();const properties:string[]=[];
 const walletBytes=await fetch('/smirk_wasm_bg.wasm',{cache:'no-store'});check(walletBytes.ok,'Wallet WASM unavailable.');await initialize(await walletBytes.arrayBuffer());
 const native=await import('@smirk/internal/protocol-owner-wasm') as Awaited<typeof import('@smirk/internal/protocol-owner-wasm')>&{
  owned_messaging_discovery():string;owned_messaging_peer_request(wire:Uint8Array,now:bigint):Uint8Array;
  owned_messaging_peer_ack(offer:Uint8Array,ack:Uint8Array,now:bigint):boolean;
  owned_leader_peer_bid(offer:Uint8Array,ack:Uint8Array,now:bigint):Uint8Array[];
  owned_leader_continuation_connect(offer:Uint8Array,now:bigint):Uint8Array;
  owned_leader_continuation_bid(ack:Uint8Array,now:bigint):Uint8Array[];
  owned_leader_continuation_msg3(frames:Uint8Array[],graph:Uint8Array,destination:Uint8Array,now:bigint):Uint8Array;
  owned_leader_continuation_public():string;
 };
 await native.default();
 let nativePreparations=0,nativeCompletions=0,nativeMaterializations=0;
 let completionReceiver:InstanceType<typeof native.PlatformOwnedJournal>|undefined,completionReference:object|undefined;
 const nativeComplete=native.PlatformOwnedJournal.prototype.completeInitialLeader,nativeMaterialize=native.PlatformOwnedJournal.prototype.materializeLeader;
 if(continuation){
  native.PlatformOwnedJournal.prototype.completeInitialLeader=function(reference){
   completionReceiver=this;completionReference=reference;
   if(mode==='late-completion')return;
   nativeComplete!.call(this,mode==='forged-completion'?{...reference}:reference);nativeCompletions++;
   if(mode==='completion-expiry')monoOffset+=31000;
  };
  native.PlatformOwnedJournal.prototype.materializeLeader=async function(){
   nativeMaterializations++;const raw=await nativeMaterialize!.call(this) as {envelopes:Array<{wire:number[]}>};
   if(mode==='result-expiry'){
    const wire=raw.envelopes[0]!.wire,original=wire.some;
    Object.defineProperty(wire,'some',{value:function(...args:Parameters<typeof original>){monoOffset+=31000;return original.apply(wire,args);}});
   }
   return raw;
  };
 }
 const nativePrepare=native.PlatformOwnedJournal.prototype.prepareLeaderOnce!,nativeObserve=native.PlatformOwnedJournal.prototype.observeLeaderPreparation!;
 native.PlatformOwnedJournal.prototype.prepareLeaderOnce=async function(...args){nativePreparations++;try{const result=await nativePrepare.apply(this,args);phase='leader_native_committed';return result;}catch(error){phase='leader_native_refusal';throw error;}};
 native.PlatformOwnedJournal.prototype.observeLeaderPreparation=async function(){const result=await nativeObserve.call(this);phase='leader_native_reobserved';return result;};
 const {storage,walletKeystore}=await import('../../extension/src/popup/singletons');
 const {ensureSessionSecrets}=await import('../../extension/src/popup/session-signing');
 const {chainProviders}=await import('../../core/src/chain/registry');
 const {SmirkUtxoProvider}=await import('../../core/src/chain/smirk-backend');
 const {LTC_LEDGER_DB}=await import('../../core/src/payments/utxo-spend-ledger');
 const {bitcoin}=await import('../../wasm/src/index');
 const owner=await import('../../extension/src/popup/protocol-owner');
 const secret=crypto.getRandomValues(new Uint8Array(32));let password=bytesToHex(secret);secret.fill(0);
 let handle:Awaited<ReturnType<typeof owner.createOwnedJournal>>|undefined,signs=0,posts=0;
 const sign=bitcoin.signPsbt;const originalLedgerGet=IDBObjectStore.prototype.get,originalLedgerPut=IDBObjectStore.prototype.put;let reservationApplied=false,reservationReadAborted=false;
 bitcoin.signPsbt=((...args:Parameters<typeof sign>)=>{signs++;return sign(...args);}) as typeof sign;
 async function approvePassword(){
  await wait(()=>!!document.querySelector('[data-testid="operation-password"]'),'Operation password unavailable.');
  const input=document.querySelector<HTMLInputElement>('[data-testid="operation-password"]')!;
  input.value=password;input.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(resolve=>setTimeout(resolve,0));await button('operation-password-confirm');
 }
 try {
  phase='leader_wallet';const wallet=await walletKeystore.createWallet({mnemonic:generateMnemonicPhrase(),password});await ensureSessionSecrets(wallet);
  const config={url:'https://public-fixture.invalid/api/v1',apiStyle:'namespaced' as const,chosenAt:Date.now()};api.setBaseUrl(config.url);api.setWalletApiStyle(config.apiStyle);await writeBackendConfig(storage,config);
  await walletKeystore.installLtcSpendLedger(wallet);
  const provider=new SmirkUtxoProvider('ltc',api),inputTxid=bytesToHex(Uint8Array.from({length:32},(_,index)=>index));
  provider.listOutputs=async address=>({data:{asset:'ltc',address,utxos:[{txid:inputTxid,vout:300,value:200000,height:1},...(trade?[{txid:inputTxid,vout:301,value:200000,height:1},{txid:inputTxid,vout:302,value:200000,height:1}]:[])]}});
  provider.broadcast=async()=>{posts++;throw new Error('Fundless fixture refuses broadcast.');};chainProviders.setUtxo('ltc',provider);
  await storage.set('smirk.security.operation-password.v1',{requirePasswordForSends:true,requirePasswordForSigning:false});
  phase='leader_initialize';const initializing=(trade?owner.createTradeOwnedJournal:owner.createOwnedJournal)(proposal());await button('protocol-owner-confirm');await approvePassword();handle=await initializing;
  check(typeof handle.prepareOfferOnce==='function'&&typeof handle.answerConnectOnce==='function'&&typeof handle.prepareLeaderOnce==='function','Leader fixture artifact absent.');
  phase='leader_offer';const preparing=handle.prepareOfferOnce!(native.owned_messaging_discovery());await button('protocol-messaging-confirm');await approvePassword();const offer=await preparing;
  if(trade&&!continuation){await rejected(handle.answerConnectOnce!(new Uint8Array(72*1024+1)),owner,'peer');check(!document.querySelector('[data-testid="protocol-stage-confirm"]'),'Oversized peer input reached consent.');offset+=31000;}
  phase='leader_connect';const connect=(continuation?native.owned_leader_continuation_connect:native.owned_messaging_peer_request)(offer.wire,BigInt(Math.floor(Date.now()/1000)));const ackWork=handle.answerConnectOnce!(connect);if(trade){await button('protocol-stage-confirm');await approvePassword();}const ack=await ackWork;
  check(native.owned_messaging_peer_ack(offer.wire,ack.wire,BigInt(Math.floor(Date.now()/1000)))&&ack.responderRetained,'Original retained ACK differs.');
  if(trade&&!continuation)offset+=31000;
  phase='leader_bid';const frames=continuation?native.owned_leader_continuation_bid(ack.wire,BigInt(Math.floor(Date.now()/1000))):native.owned_leader_peer_bid(offer.wire,ack.wire,BigInt(Math.floor(Date.now()/1000)));
  check(frames.length===5,'Authenticated Bid split count differs.');
  if(continuation&&mode==='reservation-unknown'){
   const codec=await walletKeystore.captureLtcLedgerCodec(wallet);
   IDBObjectStore.prototype.put=function(...args:Parameters<typeof originalLedgerPut>){
    if(this.transaction.db.name===LTC_LEDGER_DB){const state=codec.open(args[0]);if(state.operations.length>0)reservationApplied=true;}
    return originalLedgerPut.apply(this,args);
   };
   IDBObjectStore.prototype.get=function(...args:Parameters<typeof originalLedgerGet>){
    const request=originalLedgerGet.apply(this,args);
    if(this.transaction.db.name===LTC_LEDGER_DB&&this.transaction.mode==='readonly'&&reservationApplied&&!reservationReadAborted){reservationReadAborted=true;this.transaction.abort();}
    return request;
   };
  }
  phase='leader_create';const building=handle.prepareLeaderOnce!(frames[0]!,frames.slice(1));
  const completionRefusal=continuation&&(mode==='completion-expiry'||mode==='reservation-unknown'||mode==='forged-completion')?rejected(building,owner,mode==='completion-expiry'?'clock':undefined):undefined;
  await button('protocol-leader-confirm');await approvePassword();
  if(completionRefusal){
   await completionRefusal;
   IDBObjectStore.prototype.get=originalLedgerGet;IDBObjectStore.prototype.put=originalLedgerPut;
   if(mode==='reservation-unknown'){
    check(reservationApplied&&reservationReadAborted&&nativeCompletions===0,'Unacknowledged reservation minted completion.');
    await rejected(handle.materializeLeader!(),owner,'capability');check(nativeMaterializations===0,'Unknown reservation reached continuation.');
   }else if(mode==='forged-completion')check(nativeCompletions===0,'Copied labels minted completion.');
   else check(nativeCompletions===1,'Completion seam was not reached.');
   const lease=await walletKeystore.beginLtcSpend(wallet);try{check(lease.excludedInputs().has(`${inputTxid}:300`),'Expired preview lost its input hold.');}finally{await lease.close();}
   check(signs===0&&posts===0,'Expiry dispatched an ordinary spend.');
   properties.push(mode==='reservation-unknown'?'actual applied reservation with aborted readback cannot mint initial completion or producer authority; exact inputs remain held':mode==='forged-completion'?'copied public reservation labels cannot mint original native completion; exact inputs remain held':'clock expiry during genuine synchronous completion suppresses preview and continuation while retaining exact reserved inputs');phase='complete';return properties;
  }
  const preview=await building;
  check(preview.tag==='leader-prepared'&&!preview.fundingReady&&preview.validUntil<=(trade?ack.semanticDeadline:ack.validUntil)&&preview.validUntil>Math.floor(Date.now()/1000),'Original preparation lifetime differs.');
  check(preview.ownerScope32===handle.descriptor.storeNamespace32&&preview.makerApproval32===handle.descriptor.approvalCommitment32,'Retained owner binding differs.');
  check(preview.reservation.walletFingerprint===wallet.fingerprint&&preview.lockVout===0&&!Object.hasOwn(handle,'submit')&&!Object.hasOwn(preview,'submit'),'Public preview exposed funding authority.');
  const codec=await walletKeystore.captureLtcLedgerCodec(wallet),ledger=await new Promise<Parameters<typeof codec.open>[0]>((resolve,reject)=>{
   const request=indexedDB.open(LTC_LEDGER_DB,1);request.onerror=()=>reject(new Error('Ledger observation refused.'));request.onsuccess=()=>{
    const database=request.result,tx=database.transaction('wallets'),read=tx.objectStore('wallets').get(codec.namespace);
    tx.oncomplete=()=>{database.close();resolve(read.result);};tx.onabort=()=>{database.close();reject(new Error('Ledger observation aborted.'));};
   };
  });
  const state=codec.open(ledger),operation=state.operations.find(value=>value.id===preview.reservation.operationId);
  check(operation?.state==='ReservedUnsigned'&&!operation.attempted&&operation.wire===null&&operation.txid===null&&operation.planDigest===preview.reservation.planDigest,'Durable exact unsigned reservation differs.');
  check(operation!.plan.inputs[0]?.txid===inputTxid&&operation!.plan.inputs[0]?.vout===300&&operation!.plan.outputs[0]?.script===bytesToHex(preview.lockOutputScript),'Committed funding plan differs.');
  const committed=await records();check(committed.has(handle.descriptor.storeNamespace32)&&committed.has(preview.storeNamespace32),'Independent original and actor records absent.');
  check(signs===0&&posts===0,'Fundless preparation signed or broadcast.');
  await rejected(handle.prepareLeaderOnce!(frames[0]!,frames.slice(1)),owner,'capability');
  if(continuation){
   check(typeof handle.materializeLeader==='function'&&typeof handle.prepareLeaderRecovery==='function','Closed continuation facade absent.');
   if(mode==='late-completion'){
    let refused=false;try{nativeComplete!.call(completionReceiver!,completionReference!);}catch{refused=true;}
    check(refused&&nativeCompletions===0,'Completion survived the original consumed creation stage.');
    properties.push('genuine Created and acknowledged reservation cannot mint completion after the original consumed creation grant ends');phase='complete';return properties;
   }
   if(mode==='provider'||mode==='wallet-lock'||mode==='backend'){
    if(mode==='provider'){chainProviders.setUtxo('ltc',new SmirkUtxoProvider('ltc',api));chainProviders.setUtxo('ltc',provider);}
    else if(mode==='backend'){api.setBaseUrl(config.url+'/other');api.setBaseUrl(config.url);}
    else await walletKeystore.lock();
    await rejected(handle.materializeLeader!(),owner,mode==='wallet-lock'?'wallet':'backend');
    check(!document.querySelector('[data-testid="protocol-stage-confirm"]')&&nativeMaterializations===0,'Revoked original owner reached consent or a producer.');
    if(mode==='wallet-lock'){await walletKeystore.unlock(password);await rejected(handle.materializeLeader!(),owner,'wallet');}
    properties.push(mode==='provider'?'actual provider A-B-A cannot revive original continuation authority':mode==='backend'?'actual backend A-B-A cannot revive original continuation authority':'actual custody lock revokes the original continuation before consent');phase='complete';return properties;
   }
   if(mode==='expired-peer'){
    const retained=await records();offset=(preview.validUntil*1000-wall())+1000;
    const expired=handle.materializeLeader!();const refused=rejected(expired,owner);await button('protocol-stage-confirm');await approvePassword();await refused;
    check(JSON.stringify(Array.from(await records()))===JSON.stringify(Array.from(retained)),'Expired peer bounds reached a secret Started checkpoint.');
    properties.push('expired original Bid/proof/template admission cannot be renewed by fresh local consent');phase='complete';return properties;
   }
   phase='continuation_wait';const startedWall=wall(),startedMono=mono();
   // The original stage and selection lease expire by actual elapsed time.
   if(mode==='complete')await new Promise(resolve=>setTimeout(resolve,91000));
   if(mode==='complete')check(wall()-startedWall>=90000&&mono()-startedMono>=90000,'Real lease lifetime did not elapse.');
   check(offset===0&&monoOffset===0&&frozen===undefined,'Continuation clocks were modified.');
   const lockState=await navigator.locks.query();check(!lockState.held?.some(v=>v.name===`smirk-ltc-ledger-owner:${codec.namespace}`),'Old selection lease remains held.');
   phase='continuation_materialize';const materializing=handle.materializeLeader!();const resultRefusal=mode==='result-expiry'?rejected(materializing,owner,'clock'):undefined;
   await button('protocol-stage-confirm');await approvePassword();
   if(resultRefusal){
    await resultRefusal;check(nativeMaterializations===1,'Result-copy seam did not reach a committed producer.');
    const lease=await walletKeystore.beginLtcSpend(wallet);try{check(lease.excludedInputs().has(`${inputTxid}:300`),'Expired messages lost their input hold.');}finally{await lease.close();}
    properties.push('monotonic expiry during committed frame copying suppresses all public frames and retains durable inputs');phase='complete';return properties;
   }
   const messages=await materializing;
   check(messages.envelopes.length===5&&messages.graphDigest32===preview.graphDigest32&&messages.session32===preview.session32&&!messages.fundingReady,'Same committed graph differs.');
   const beforeCache=await records();const caching=handle.materializeLeader!();await button('protocol-stage-confirm');await approvePassword();const cached=await caching;
   check(JSON.stringify(cached)===JSON.stringify(messages),'Committed encrypted message cache changed.');
   check(JSON.stringify(Array.from(await records()))===JSON.stringify(Array.from(beforeCache)),'Committed message replay wrote another checkpoint.');
   phase='continuation_msg3';
   const {Address,OutScript}=await import('@scure/btc-signer');
   const destination=OutScript.encode(Address({bech32:'ltc',pubKeyHash:48,scriptHash:50,wif:176}).decode(wallet.addresses.ltc)).slice(2);
   const msg3=native.owned_leader_continuation_msg3(messages.envelopes.map(v=>v.wire),hexToBytes(preview.graphDigest32),destination,BigInt(Math.floor(Date.now()/1000)));
   continuationVerification=native.owned_leader_continuation_public();
   const packet=JSON.parse(continuationVerification) as {graph_digest:string;proof:string;leader:string;lock:string};
   check(packet.graph_digest===preview.graphDigest32&&packet.leader===bytesToHex(preview.kal)
    &&packet.lock===bytesToHex(preview.unsignedLock)&&bytesToHex(sha256(hexToBytes(packet.proof)))===messages.proofDigest32,'Public verification packet belongs to another actor.');
   let stalePacket=false;try{native.owned_leader_continuation_public();stalePacket=true;}catch{}
   check(!stalePacket,'Public peer packet was replayable.');
   phase='continuation_prepare';const preparing=handle.prepareLeaderRecovery!(msg3);await button('protocol-stage-confirm');await approvePassword();const prepared=await preparing;
   check(prepared.graphDigest32===preview.graphDigest32&&prepared.session32===preview.session32&&!prepared.fundingReady,'Prepared owner association differs.');
   const beforePreparedCache=await records();const replaying=handle.prepareLeaderRecovery!(msg3);await button('protocol-stage-confirm');await approvePassword();const replay=await replaying;
   check(JSON.stringify(replay)===JSON.stringify(prepared),'Prepared metadata cache changed.');
   check(JSON.stringify(Array.from(await records()))===JSON.stringify(Array.from(beforePreparedCache)),'Prepared replay wrote another checkpoint.');
   const messageReplay=handle.materializeLeader!();await button('protocol-stage-confirm');await approvePassword();const afterV5=await messageReplay;
   check(JSON.stringify(afterV5.envelopes)===JSON.stringify(messages.envelopes),'V5 cache changed original committed frames.');
   check(nativePreparations===1&&signs===0&&posts===0,'Continuation reconstructed or funded the owner.');
   const lease=await walletKeystore.beginLtcSpend(wallet);
   try{check(lease.excludedInputs().has(`${inputTxid}:300`),'Continuation released the original input hold.');}finally{await lease.close();}
   await rejected(handle.prepareLeaderRecovery!(new Uint8Array(72*1024+1)),owner,'arguments');
   check(!document.querySelector('[data-testid="protocol-stage-confirm"]'),'Oversized MSG3 reached consent.');
   properties.push('real elapsed time exceeds prior action and selection lease, with all original peer/template/proof bounds still live');
   properties.push('same original wallet, messaging owner, AsyncVault, key, graph, namespace and exact reservation reach committed Accept/four splits and V5 Prepared');
   properties.push('fresh scoped action grants guard each producer; exact committed and Prepared cache reads are producer-free and byte-identical');
   properties.push('no Create reconstruction, input release, ordinary-wallet signing API, transaction POST, relay request or funding readiness');
   let repeated=false;try{nativeComplete!.call(completionReceiver!,completionReference!);}catch{repeated=true;}
   check(repeated,'Initial completion was reusable.');
   phase='complete';return properties;
  }
  if(trade)properties.push('fresh ACK and CreateV3 grants work after each prior 30-second handoff stage expired, while original wire admission remains live');
  properties.push('genuine initialized wallet retains the original OFFER/ACK responder through authenticated Bid and four public-proof splits into CreateV3');
  properties.push('actual enrolled exclusive selection lease persists exact complete unsigned plan before copied public preview; no sign or broadcast');
  properties.push(trade?'original wire admission bounds the initial graph projection; a longer immutable cutoff does not refresh prior evidence':'original preparation deadline bounds public graph and independent actor grant; repeated preparation cannot mint authority');
  properties.push('public graph digest '+preview.graphDigest32);
  if(trade){
   phase='trade_adoption';
   const originalId=operation!.id,originalPlan=operation!.planDigest,originalAuthority=JSON.stringify(operation!.authority),originalGraph=preview.graphDigest32;
   const held=await navigator.locks.query();check(!held.held?.some(value=>value.name===`smirk-ltc-ledger-owner:${codec.namespace}`),'Reservation retained the selection lease.');
   offset+=(Math.max(offer.semanticDeadline,offer.transportExpiresAt,ack.semanticDeadline,ack.transportExpiresAt)*1000-Date.now())+2000;
   check(Date.now()>ack.validUntil*1000&&offset>90000,'Old stage and lease did not expire.');
   const adopting=handle.adoptReservedUnsigned!();
   await rejected(handle.adoptReservedUnsigned!(),owner,'busy');
   await button('protocol-stage-confirm');await approvePassword();const adopted=await adopting;
   check(!adopted.fundingReady&&adopted.operationId===originalId&&adopted.planDigest===originalPlan&&adopted.authorityCount===2,'Exact unsigned adoption differs.');
   const db=await new Promise<IDBDatabase>((yes,no)=>{const r=indexedDB.open(LTC_LEDGER_DB,1);r.onsuccess=()=>yes(r.result);r.onerror=()=>no(new Error('Ledger reopen refused.'));});
   const stored=await new Promise<Parameters<typeof codec.open>[0]>((yes,no)=>{const tx=db.transaction('wallets'),r=tx.objectStore('wallets').get(codec.namespace);tx.oncomplete=()=>yes(r.result);tx.onabort=()=>no(new Error('Ledger read aborted.'));});db.close();
   const adoptedState=codec.open(stored),same=adoptedState.operations.find(value=>value.id===originalId);
   check(same?.state==='ReservedUnsigned'&&!same.attempted&&same.wire===null&&same.txid===null&&same.planDigest===originalPlan
     &&JSON.stringify(same.plan)===JSON.stringify(operation!.plan)&&JSON.stringify(same.authority)===originalAuthority
     &&same.protocol?.association.graph===originalGraph&&same.protocol.adoptions.length===1,'Adoption changed original plan, graph or authority.');
   check(signs===0&&posts===0,'Adoption signed or broadcast.');
   properties.push('fresh named consent after original OFFER/ACK/stage and 90-second lease expiry adopts identical unsigned ID, graph, inputs and original authority with appended history');
   properties.push('concurrent unsigned adoption refuses busy; no submit, release, signing or dispatch capability escapes');
   phase='trade_unknown';
   const put=IDBObjectStore.prototype.put,get=IDBObjectStore.prototype.get;let adoptedWrite=false,abortedReadback=false;
   IDBObjectStore.prototype.put=function(value:unknown,...args:Parameters<typeof put> extends [unknown,...infer R]?R:never){
    const request=put.call(this,value,...args);
    if(this.transaction.db.name===LTC_LEDGER_DB&&(value as {revision?:number})?.revision===adoptedState.revision+2)adoptedWrite=true;
    return request;
   };
   IDBObjectStore.prototype.get=function(...args:Parameters<typeof get>){
    const request=get.apply(this,args);
    if(this.transaction.db.name===LTC_LEDGER_DB&&this.transaction.mode==='readonly'&&adoptedWrite&&!abortedReadback){abortedReadback=true;this.transaction.abort();}
    return request;
   };
   try{const uncertain=handle.adoptReservedUnsigned!();await button('protocol-stage-confirm');await approvePassword();await rejected(uncertain,owner);}
   finally{IDBObjectStore.prototype.put=put;IDBObjectStore.prototype.get=get;}
   check(abortedReadback,'Adoption readback fault did not execute.');
   await rejected(handle.adoptReservedUnsigned!(),owner);await handle.close();handle=undefined;
   const observed=await new Promise<Parameters<typeof codec.open>[0]>((yes,no)=>{const r=indexedDB.open(LTC_LEDGER_DB,1);r.onerror=()=>no(new Error('Ledger observation refused.'));r.onsuccess=()=>{const d=r.result,tx=d.transaction('wallets'),row=tx.objectStore('wallets').get(codec.namespace);tx.oncomplete=()=>{d.close();yes(row.result);};tx.onabort=()=>{d.close();no(new Error('Ledger observation aborted.'));};};});
   const uncertainState=codec.open(observed),retained=uncertainState.operations.find(value=>value.id===originalId);
   check(uncertainState.operations.length===adoptedState.operations.length&&retained?.planDigest===originalPlan&&retained.state==='ReservedUnsigned'
    &&retained.wire===null&&!retained.attempted&&retained.protocol?.adoptions.length===2,'Unknown adoption replaced or released original holds.');
   properties.push('actual applied adoption followed by aborted readback exposes no grant, retains the exact original record and refuses replacement or automatic retry');
   phase='trade_backend';
   let opening=owner.createTradeOwnedJournal(proposal());await button('protocol-owner-confirm');await approvePassword();handle=await opening;
   phase='trade_backend_initialized';api.setBaseUrl(config.url+'/other');api.setBaseUrl(config.url);
   await rejected(handle.prepareOfferOnce!(native.owned_messaging_discovery()),owner,'backend');phase='trade_backend_revoked';await handle.close();handle=undefined;
   properties.push('actual backend A-B-A generation change cannot revive an initialized original trade owner');
   phase='trade_provider';
   opening=owner.createTradeOwnedJournal(proposal());await button('protocol-owner-confirm');await approvePassword();handle=await opening;
   chainProviders.setUtxo('ltc',new SmirkUtxoProvider('ltc',api));chainProviders.setUtxo('ltc',provider);
   await rejected(handle.prepareOfferOnce!(native.owned_messaging_discovery()),owner,'backend');check(!document.querySelector('[data-testid="protocol-messaging-confirm"]'),'Replaced provider reached consent.');
   await handle.close();handle=undefined;
   properties.push('genuine provider A-B-A replacement restoring the same object and URL cannot revive the captured registry epoch');
   phase='trade_close_expiry';
   opening=owner.createTradeOwnedJournal(proposal());await button('protocol-owner-confirm');await approvePassword();handle=await opening;
   const closeOfferWork=handle.prepareOfferOnce!(native.owned_messaging_discovery());await button('protocol-messaging-confirm');await approvePassword();const closeOffer=await closeOfferWork;
   const closeAckWork=handle.answerConnectOnce!(native.owned_messaging_peer_request(closeOffer.wire,BigInt(Math.floor(Date.now()/1000))));await button('protocol-stage-confirm');await approvePassword();const closeAck=await closeAckWork;
   const closeFrames=native.owned_leader_peer_bid(closeOffer.wire,closeAck.wire,BigInt(Math.floor(Date.now()/1000)));
   frozen=wall();offset=Math.min(closeOffer.semanticDeadline,closeOffer.transportExpiresAt,closeAck.semanticDeadline,closeAck.transportExpiresAt)*1000-frozen-1000;
   const requestLock=navigator.locks.request.bind(navigator.locks),lockDescriptor=Object.getOwnPropertyDescriptor(navigator.locks,'request');
   const closeArrived=deferred(),closeDelivered=deferred();let closePaused=false,exposed=false;
   Object.defineProperty(navigator.locks,'request',{configurable:true,value:(name:string,options:LockOptions,callback:(lock:Lock|null)=>Promise<unknown>)=>requestLock(name,options,async lock=>{
    const result=await callback(lock);
    if(name===`smirk-ltc-ledger-owner:${codec.namespace}`&&!closePaused){closePaused=true;closeArrived.resolve();await closeDelivered.promise;}
    return result;
   })});
   let closeWork:Promise<unknown>|undefined;
   try{
    closeWork=handle.prepareLeaderOnce!(closeFrames[0]!,closeFrames.slice(1));void closeWork.then(()=>{exposed=true;},()=>{});
    const denied=rejected(closeWork,owner,'clock');await button('protocol-leader-confirm');await approvePassword();await wait(()=>closePaused,'Real selection lease close did not pause.');
    check(!exposed,'Preview escaped before genuine lease close.');
    offset+=2000;closeDelivered.resolve();await denied;
    check(!exposed&&signs===0&&posts===0,'Expired admission escaped after lease close.');
   }finally{closeDelivered.resolve();if(lockDescriptor)Object.defineProperty(navigator.locks,'request',lockDescriptor);else Reflect.deleteProperty(navigator.locks,'request');if(closeWork)await closeWork.catch(()=>undefined);}
   await handle.close();handle=undefined;frozen=undefined;
   const heldAfterClose=await new Promise<Parameters<typeof codec.open>[0]>((yes,no)=>{const r=indexedDB.open(LTC_LEDGER_DB,1);r.onerror=()=>no(new Error('Ledger observation refused.'));r.onsuccess=()=>{const d=r.result,tx=d.transaction('wallets'),row=tx.objectStore('wallets').get(codec.namespace);tx.oncomplete=()=>{d.close();yes(row.result);};tx.onabort=()=>{d.close();no(new Error('Ledger observation aborted.'));};};});
   const afterClose=codec.open(heldAfterClose),heldPlan=afterClose.operations.find(value=>value.plan.inputs.some(input=>input.vout===301));
   check(heldPlan?.state==='ReservedUnsigned'&&!heldPlan.attempted&&heldPlan.wire===null&&heldPlan.protocol?.adoptions.length===0,'Post-close refusal released the committed reservation.');
   properties.push('admission crossing during genuine Web Lock lease-close suppresses the first preview after acknowledged reservation while preserving exact unsigned holds');
   phase='trade_admission';
   opening=owner.createTradeOwnedJournal(proposal());await button('protocol-owner-confirm');await approvePassword();handle=await opening;
   const offerWork=handle.prepareOfferOnce!(native.owned_messaging_discovery());await button('protocol-messaging-confirm');await approvePassword();const expiringOffer=await offerWork;
   const ackWork=handle.answerConnectOnce!(native.owned_messaging_peer_request(expiringOffer.wire,BigInt(Math.floor(Date.now()/1000))));await button('protocol-stage-confirm');await approvePassword();const expiringAck=await ackWork;
   const expiringFrames=native.owned_leader_peer_bid(expiringOffer.wire,expiringAck.wire,BigInt(Math.floor(Date.now()/1000)));
   frozen=wall();offset=Math.min(expiringOffer.semanticDeadline,expiringOffer.transportExpiresAt,expiringAck.semanticDeadline,expiringAck.transportExpiresAt)*1000-frozen-1000;
   const complete=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'oncomplete')!,putRecord=IDBObjectStore.prototype.put,getRecord=IDBObjectStore.prototype.get;
   let siblingKey:IDBValidKey|undefined,paused=false;const reads=new WeakSet<IDBTransaction>(),gate=deferred(),terminalDelivery=deferred();
   IDBObjectStore.prototype.put=function(value:unknown,...args:Parameters<typeof putRecord> extends [unknown,...infer R]?R:never){
    if(this.transaction.db.name===PROTOCOL_DB&&this.name==='records'&&args[0]!==handle!.descriptor.storeNamespace32)siblingKey=args[0];
    return putRecord.call(this,value,...args);
   };
   IDBObjectStore.prototype.get=function(...args:Parameters<typeof getRecord>){
    if(this.transaction.db.name===PROTOCOL_DB&&this.transaction.mode==='readonly'&&this.name==='records'&&siblingKey!==undefined&&args[0]===siblingKey)reads.add(this.transaction);
    return getRecord.apply(this,args);
   };
   Object.defineProperty(IDBTransaction.prototype,'oncomplete',{...complete,set(this:IDBTransaction,callback:(e:Event)=>void){
    complete.set!.call(this,(event:Event)=>{if(reads.has(this)&&!paused){paused=true;gate.resolve();void terminalDelivery.promise.then(()=>callback.call(this,event));}else callback.call(this,event);});
   }});
   let expiry:Promise<unknown>|undefined;
   try{
    expiry=handle.prepareLeaderOnce!(expiringFrames[0]!,expiringFrames.slice(1));const refused=rejected(expiry,owner);
    await button('protocol-leader-confirm');await approvePassword();await wait(()=>paused,'Created readback did not pause.');
    check(offset>90000,'Admission clock did not advance.');offset+=2000;terminalDelivery.resolve();await refused;
   }finally{terminalDelivery.resolve();IDBObjectStore.prototype.put=putRecord;IDBObjectStore.prototype.get=getRecord;Object.defineProperty(IDBTransaction.prototype,'oncomplete',complete);if(expiry)await expiry.catch(()=>undefined);}
   await handle.close();handle=undefined;frozen=undefined;
   properties.push('actual Created readback terminal delivery after original wire admission expiry suppresses preview while the fresh 30-second stage and immutable trade cutoff still permit time');
   phase='trade_monotonic';
   opening=owner.createTradeOwnedJournal(proposal());await button('protocol-owner-confirm');await approvePassword();handle=await opening;
   const monotonicGate=terminal('readwrite',1);let unexpectedOffer=false;
   try{
    const interrupted=handle.prepareOfferOnce!(native.owned_messaging_discovery());void interrupted.then(()=>{unexpectedOffer=true;},()=>{});const denied=rejected(interrupted,owner);
    await button('protocol-messaging-confirm');await approvePassword();await monotonicGate.occurred;
    monoOffset+=31000;monotonicGate.release();await denied;check(!unexpectedOffer,'Expired monotonic stage exposed an offer.');
   }finally{monotonicGate.restore();}
   await handle.close();const expiredStageOwner=handle;handle=undefined;monoOffset-=31000;
   await rejected(expiredStageOwner.answerConnectOnce!(new Uint8Array([1])),owner);
   properties.push('actual applied offer I/O with only monotonic stage expiry exposes no frame and clock restoration cannot revive the consumed owner');
   phase='trade_rollback';
   opening=owner.createTradeOwnedJournal(proposal());await button('protocol-owner-confirm');await approvePassword();handle=await opening;
   offset-=1000;monoOffset+=1000;
   await rejected(handle.prepareOfferOnce!(native.owned_messaging_discovery()),owner,'clock');
   offset+=1000;monoOffset-=1000;
   await rejected(handle.prepareOfferOnce!(native.owned_messaging_discovery()),owner);await handle.close();handle=undefined;
   properties.push('wall rollback with monotonic time preserved revokes the original actor before consent and restoration cannot revive it');
   phase='trade_lock';
   opening=owner.createTradeOwnedJournal(proposal());await button('protocol-owner-confirm');await approvePassword();handle=await opening;
   const locked=handle;await walletKeystore.lock();await locked.close();handle=undefined;
   const unlocked=await walletKeystore.unlock(password);check(unlocked!==wallet&&unlocked.fingerprint===wallet.fingerprint,'Actual wallet did not reopen.');
   await rejected(locked.prepareOfferOnce!(native.owned_messaging_discovery()),owner);
   properties.push('actual custody lock and fresh unlock cannot revive any old trade authoring handle');
  }
  phase='leader_close';if(handle)await handle.close();handle=undefined;
  check(await available(preview.ownerScope32)&&await available(preview.storeNamespace32),'Terminal close retained an original or actor grant.');
  const lockState=await navigator.locks.query();check(!lockState.held?.some(value=>value.name===`smirk-ltc-ledger-owner:${codec.namespace}`),'Terminal close retained wallet selection lease.');
  properties.push('terminal close drains original outbox, sibling actor and enrolled wallet lease; unsigned reservation remains durable');
  if(!trade){
  phase='leader_late_initialize';
  const initializingLate=owner.createOwnedJournal(proposal());await button('protocol-owner-confirm');await approvePassword();handle=await initializingLate;
  const offerLateWork=handle.prepareOfferOnce!(native.owned_messaging_discovery());await button('protocol-messaging-confirm');await approvePassword();const offerLate=await offerLateWork;
  const ackLate=await handle.answerConnectOnce!(native.owned_messaging_peer_request(offerLate.wire,BigInt(Math.floor(Date.now()/1000))));
  const lateFrames=native.owned_leader_peer_bid(offerLate.wire,ackLate.wire,BigInt(Math.floor(Date.now()/1000)));
  const beforeKeys=await records(),beforePreparations=nativePreparations,acquired=deferred(),handoff=deferred();
  const begin=walletKeystore.beginLtcSpend;
  let lateLease:Awaited<ReturnType<typeof begin>>|undefined,preparation:Promise<boolean>|undefined;
  walletKeystore.beginLtcSpend=async function(currentWallet){
   lateLease=await begin.call(this,currentWallet);acquired.resolve();await handoff.promise;return lateLease;
  };
  try {
   phase='leader_late_handoff';
   preparation=handle.prepareLeaderOnce!(lateFrames[0]!,lateFrames.slice(1)).then(()=>false,error=>error instanceof owner.ProtocolOwnerRefusal);
   await acquired.promise;
   check(lateLease?.mode==='ledger','Delayed acquisition did not retain a genuine enrolled lease.');
   let closed=false;const closing=handle.close().then(()=>{closed=true;});
   // Observe Rust owner retirement before checking the remaining ledger handoff.
   await navigator.locks.request(`${PROTOCOL_DB}:${handle.descriptor.storeNamespace32}`,{mode:'exclusive'},()=>true);
   await new Promise(resolve=>setTimeout(resolve,0));
   check(!closed,'Owner close resolved before ledger handoff retired.');
   handoff.resolve();check(await preparation,'Closed owner accepted late ledger acquisition.');await closing;
   check(nativePreparations===beforePreparations&&signs===0&&posts===0,'Late ledger handoff reached a producer or broadcast.');
   const afterKeys=await records();check(beforeKeys.size===afterKeys.size&&[...beforeKeys.keys()].every(key=>afterKeys.has(key)),'Late ledger handoff created a sibling record.');
   const probe=await begin.call(walletKeystore,wallet);try{check(probe.mode==='ledger','Terminal close retained the genuine ledger owner gate.');}finally{await probe.close();}
   let profileReleased=false;try{await walletKeystore.installLtcSpendLedger(wallet);}catch(error){profileReleased=(error as {cause?:string}).cause==='enrollment_already_required';}
   check(profileReleased,'Terminal close retained the genuine shared profile gate.');
   properties.push('owner close waits for an actually acquired late ledger handoff, suppresses preparation and releases genuine owner/profile gates');
   handle=undefined;
  }finally{handoff.resolve();walletKeystore.beginLtcSpend=begin;if(preparation)await preparation;await lateLease?.close();}

  }
  phase='complete';return properties;
 } finally {IDBObjectStore.prototype.get=originalLedgerGet;IDBObjectStore.prototype.put=originalLedgerPut;if(continuation){if(nativeComplete)native.PlatformOwnedJournal.prototype.completeInitialLeader=nativeComplete;if(nativeMaterialize)native.PlatformOwnedJournal.prototype.materializeLeader=nativeMaterialize;}native.PlatformOwnedJournal.prototype.prepareLeaderOnce=nativePrepare;native.PlatformOwnedJournal.prototype.observeLeaderPreparation=nativeObserve;bitcoin.signPsbt=sign;if(handle)await handle.close();await walletKeystore.lock();password='';if(trade){Date.now=wall;Object.defineProperty(performance,'now',{configurable:true,value:mono});}}
}
