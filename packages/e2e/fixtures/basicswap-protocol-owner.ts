/** Genuine disposable WalletKeystore + optional Rust owned journal, no delivery. */
import {initialize} from '../../wasm/src/index';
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
 const area=(name:string)=>{const data=new Map<string,unknown>();return {
  async get(key:string){return {[key]:data.get(key)};},
  async set(values:Record<string,unknown>){for(const [k,v]of Object.entries(values)){const oldValue=data.get(k);data.set(k,structuredClone(v));for(const fn of listeners)fn({[k]:{oldValue,newValue:v}},name);}},
  async remove(key:string){data.delete(key);for(const fn of listeners)fn({[key]:{}},name);},
 };};
 Object.assign(globalThis,{chrome:{storage:{local:area('local'),session:area('session'),onChanged:{addListener:(fn:never)=>listeners.add(fn),removeListener:(fn:never)=>listeners.delete(fn)}}}});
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
  if(this.mode===mode&&++seen===nth){Object.defineProperty(prototype,'oncomplete',original);original.set!.call(this,(e:Event)=>{occurred.resolve();void delivered.promise.then(()=>callback.call(this,e));});}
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
