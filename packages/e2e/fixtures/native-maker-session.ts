/** Fundless original-Session maker I/O qualification. Disposable wallet and loopback only. */
import {initialize} from '../../wasm/src/index';
import {authoritativeChromeStorage} from './authoritative-chrome-storage';
import {generateMnemonicPhrase,api,writeBackendConfig} from '../../core/src/index';
import {bytesToHex,hexToBytes} from '@noble/hashes/utils';
import {sha256} from '@noble/hashes/sha256';
import type {NativeMakerCoordinator} from '../../extension/src/popup/native-maker-coordinator';
const check=(value:unknown,cause:string):void=>{if(!value)throw new Error(cause);};
const wait=async(predicate:()=>boolean,cause:string)=>{const until=performance.now()+15000;while(!predicate()){if(performance.now()>until)throw new Error(cause);await new Promise(resolve=>setTimeout(resolve,5));}};
let phase='initialize',passwordApprovals=0,walletSigns=0,nativeFrees=0;
export const currentPhase=()=>phase;
async function request(path:string,body?:unknown):Promise<unknown>{const response=await fetch(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});check(response.ok,'fixture_route_refused');return response.json();}
async function button(id:string):Promise<void>{await wait(()=>!!document.querySelector(`[data-testid="${id}"]`),'control_missing');document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click();}
async function approved<T>(work:Promise<T>,password:string,control='protocol-stage-confirm'):Promise<T>{
 void work.catch(()=>{});await button(control);await wait(()=>!!document.querySelector('[data-testid="operation-password"]'),'password_control_missing');
 const input=document.querySelector<HTMLInputElement>('[data-testid="operation-password"]')!;input.value=password;input.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(resolve=>setTimeout(resolve,0));passwordApprovals++;await button('operation-password-confirm');return work;
}
const proposal=()=>({protocol_version:'7',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',time_valid:'172800',lock_type:'2',lock_value:'172800',swap_type:'5',message_nets:'nostr',fee_from:'1000',fee_to:'260000000',deadline:String(Math.floor(Date.now()/1000)+172800)});
async function published():Promise<Uint8Array[]>{const events=await request('/fixture/events');check(Array.isArray(events),'fixture_event_shape');return (events as string[]).map(value=>{check(typeof value==='string'&&value.length<=72*1024,'fixture_event_bound');return new TextEncoder().encode(value);});}
async function inject(wires:readonly Uint8Array[]):Promise<void>{await request('/fixture/incoming',{events:wires.map(wire=>new TextDecoder('utf-8',{fatal:true}).decode(wire))});}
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


export async function run(input:{password:string;relay:string}):Promise<{schema:1;properties:string[];passwordApprovals:number;walletSigns:number;platformStorage:{local:'indexeddb-backed-e2e-adapter';session:'memory';privilegedChromeStorage:false}}>{
 check(typeof input.password==='string'&&input.password.length===64,'fixture_password');memoryChrome();
 const {Transaction,Address,OutScript}=await import('@scure/btc-signer');const originalSign=Transaction.prototype.signIdx;
 Transaction.prototype.signIdx=function(...args:Parameters<typeof originalSign>){walletSigns++;return originalSign.apply(this,args);};
 const wasm=await fetch('/smirk_wasm_bg.wasm',{cache:'no-store'});check(wasm.ok,'wallet_artifact');await initialize(await wasm.arrayBuffer());
 const native=await import('@smirk/internal/protocol-owner-wasm');await native.default();
 // The private driver binds this test-only alias to a separate fixture WASM instance.
 // @ts-expect-error no production module or runtime selector exists for this fixture alias.
 const counterparty=await import('@smirk/internal/protocol-owner-counterparty') as {
   default(input:unknown):Promise<unknown>;owned_messaging_discovery():string;
   owned_leader_continuation_connect(wire:Uint8Array,now:bigint):Uint8Array;
   owned_leader_continuation_bid(wire:Uint8Array,now:bigint):Uint8Array[];
   owned_leader_continuation_msg3(frames:Uint8Array[],graph:Uint8Array,destination:Uint8Array,now:bigint):Uint8Array;
 };
 const peerBytes=await fetch('/counterparty_core_bg.wasm',{cache:'no-store'});check(peerBytes.ok,'counterparty_artifact');
 const peerModuleBytes=await peerBytes.arrayBuffer();await counterparty.default({module_or_path:peerModuleBytes});
 // Each legitimate synthetic trade needs its own retained peer, never a reset.
 // @ts-expect-error this second test-only alias has no production runtime selector.
 const counterpartyNext=await import('@smirk/internal/protocol-owner-counterparty-next') as typeof counterparty;
 await counterpartyNext.default({module_or_path:peerModuleBytes});
 const counterparties=[counterparty,counterpartyNext] as const;
 const free=native.PlatformOwnedJournal.prototype.free;
 native.PlatformOwnedJournal.prototype.free=function(){nativeFrees++;return free.call(this);};
 const {storage,walletKeystore}=await import('../../extension/src/popup/singletons');const {ensureSessionSecrets}=await import('../../extension/src/popup/session-signing');
 const {chainProviders}=await import('../../core/src/chain/registry');const {SmirkUtxoProvider,SmirkLwsProvider}=await import('../../core/src/chain/smirk-backend');
 const {createNativeMaker}=await import('../../extension/src/popup/protocol-owner');
 const {SettlementStore,captureNativeRecoveryCatalog}=await import('../../core/src/internal/wallet-authority');
 phase='wallet';const wallet=await walletKeystore.createWallet({mnemonic:generateMnemonicPhrase(),password:input.password,iterations:1000});await ensureSessionSecrets(wallet);
 const config={url:location.origin+'/api/v1',apiStyle:'namespaced' as const,chosenAt:Date.now()};api.setBaseUrl(config.url);api.setWalletApiStyle(config.apiStyle);await writeBackendConfig(storage,config);
 chainProviders.setUtxo('ltc',new SmirkUtxoProvider('ltc',api));chainProviders.setLws('wow',new SmirkLwsProvider('wow',api));await walletKeystore.installLtcSpendLedger(wallet);
 await storage.set('smirk.security.operation-password.v1',{requirePasswordForSends:true,requirePasswordForSigning:false});
 const properties:string[]=[];let maker:NativeMakerCoordinator|undefined;
 const graphForCurrentReservation=async():Promise<string>=>{
   const {LTC_LEDGER_DB}=await import('../../core/src/payments/utxo-spend-ledger');const codec=await walletKeystore.captureLtcLedgerCodec(wallet);
   const envelope=await new Promise<Parameters<typeof codec.open>[0]>((resolve,reject)=>{const open=indexedDB.open(LTC_LEDGER_DB,1);open.onerror=()=>reject(new Error('ledger_open'));open.onsuccess=()=>{const db=open.result,tx=db.transaction('wallets'),read=tx.objectStore('wallets').get(codec.namespace);tx.oncomplete=()=>{db.close();resolve(read.result);};tx.onabort=()=>{db.close();reject(new Error('ledger_read'));};};});
   const rows=codec.open(envelope).operations.filter(operation=>operation.protocol);
   check(rows.length>0,'ledger_reservation_missing');return rows[rows.length-1]!.protocol!.association.graph;
 };
 try{
  for(let trade=0;trade<2;trade++){
   const peer=counterparties[trade]!;
   phase=`trade_${trade}_factory`;await request('/fixture/inventory',{trade});
   maker=await approved(createNativeMaker(proposal(),[input.relay],peer.owned_messaging_discovery()),input.password,'protocol-owner-confirm');
   phase=`trade_${trade}_offer`;await approved(maker.prepareOffer(),input.password,'protocol-messaging-confirm');
   const before=(await published()).length;await approved(maker.publish('offer'),input.password);const offer=(await published())[before]!;check(offer,'offer_not_published');
   const firstDigest=bytesToHex(sha256(offer));await approved(maker.publish('offer'),input.password);check(bytesToHex(sha256((await published())[before+1]!))===firstDigest,'offer_retry_changed');
   maker.listen();await request('/fixture/await-listener');const connect=peer.owned_leader_continuation_connect(offer,BigInt(Math.floor(Date.now()/1000)));await inject([connect]);
   await wait(()=>maker!.view().connects.length===1,'connect_not_authenticated');await maker.stopListening();
   phase=`trade_${trade}_ack`;await approved(maker.answerConnect(maker.view().connects[0]!.digest32),input.password);const ackStart=(await published()).length;
   await approved(maker.publish('ack'),input.password);const ack=(await published())[ackStart]!;check(ack,'ack_not_published');
   maker.listen();await request('/fixture/await-listener');const bid=peer.owned_leader_continuation_bid(ack,BigInt(Math.floor(Date.now()/1000)));
   await inject([bid[4]!,bid[2]!,bid[3]!,bid[1]!,bid[1]!,bid[0]!]);await wait(()=>maker!.view().bids.some(row=>row.state==='complete-unverified'),'bid_not_collected');await maker.stopListening();
   const parent=maker.view().bids[0]!.parentId28;maker.verifyBid(parent);
   phase=`trade_${trade}_leader`;await approved(maker.prepareLeader(parent),input.password,'protocol-leader-confirm');const graph=await graphForCurrentReservation();
   if(trade===0)await approved(maker.enrollRecoveryCatalog(),input.password);else await maker.openExistingRecoveryCatalog();
   phase=`trade_${trade}_accept`;await approved(maker.materializeLeader(),input.password);const acceptStart=(await published()).length;
   await approved(maker.publish('accept'),input.password);const messages=(await published()).slice(acceptStart);check(messages.length===5,'accept_batch_missing');
   check(maker.view().deliveries.filter(row=>row.stage==='accept').every(row=>row.outcome==='submitted'),'accept_batch_not_submitted');
   const target=OutScript.encode(Address({bech32:'ltc',pubKeyHash:48,scriptHash:50,wif:176}).decode(wallet.addresses.ltc)).slice(2);
   const msg3=peer.owned_leader_continuation_msg3(messages,hexToBytes(graph),target,BigInt(Math.floor(Date.now()/1000)));
   maker.listen();await request('/fixture/await-listener');await inject([msg3]);await wait(()=>maker!.view().recoveryReplies.length===1,'msg3_not_authenticated');await maker.stopListening();
   phase=`trade_${trade}_recovery`;await approved(maker.prepareRecovery(maker.view().recoveryReplies[0]!.digest32),input.password);
   if(trade===0)await approved(maker.enrollSettlementStore(),input.password);else await maker.openExistingSettlementStore();
   const policy=JSON.stringify({schema:1,wowDestination:wallet.addresses.wow,wowMaxFee:'1000000000',wowFeePerWeight:'1',wowFeeMask:'1',wowRestoreOrigin:'10',fundingValidUntil:String(Math.floor(Date.now()/1000)+600),wowMinConfirmations:10,ltcLockMinConfirmations:6,ltcReleaseMarginSeconds:3600,refundSpendMinConfirmations:6});
   phase=`trade_${trade}_capsule`;const settlement=await approved(maker.prepareSettlement(policy),input.password,'settlement-approve');
   await approved(settlement.registerWowWatch(),input.password,'settlement-approve');
   await settlement.close();await maker.close();maker=undefined;
   const catalog=await captureNativeRecoveryCatalog(wallet);try{const page=await catalog.list(null,32);check(page.entries.filter(row=>row.phase==='Ready').length>=trade+1,'retained_catalog_missing');}finally{await catalog.close();}
   const store=new SettlementStore(wallet,await walletKeystore.captureSettlementCodec(wallet));try{const summary=await store.readRecoverySummaries();check(summary.state==='ready'&&summary.summaries.filter(row=>row.phase==='Ready').length>=trade+1,'retained_store_missing');}finally{await store.close();}
  }
  properties.push('Two actual shipping-product WASM actors published exact native-issued OFFER/ACK/ACCEPT through real loopback WebSockets with fresh password approvals; retry preserved exact OFFER bytes.');
  properties.push('Second trade used disjoint additional synthetic inputs, opened authenticated nonempty existing catalog/store without enrollment or ledger erasure, and retained both Ready records.');
  phase='backend_aba';maker=await approved(createNativeMaker(proposal(),[input.relay],counterparty.owned_messaging_discovery()),input.password,'protocol-owner-confirm');
  api.setBaseUrl(location.origin+'/different-api');api.setBaseUrl(config.url);let refused=false;try{await maker.prepareOffer();}catch{refused=true;}check(refused,'backend_aba_revived');await maker.close();maker=undefined;
  properties.push('Actual API A-B-A generation refused the same original actor before a new producer.');
  phase='delayed_physical_close';maker=await approved(createNativeMaker(proposal(),[input.relay],counterparty.owned_messaging_discovery()),input.password,'protocol-owner-confirm');
  await approved(maker.prepareOffer(),input.password,'protocol-messaging-confirm');await approved(maker.publish('offer'),input.password);maker.listen();await request('/fixture/await-listener');
  await request('/fixture/pause-close');const beforeFree=nativeFrees;let closed=false;walletKeystore.lock();const closing=maker.close().then(()=>{closed=true;});
  await new Promise(resolve=>setTimeout(resolve,100));check(!closed&&nativeFrees===beforeFree,'physical_close_not_joined');await request('/fixture/release-close');await closing;maker=undefined;
  check(nativeFrees>beforeFree,'native_not_freed_after_terminal');properties.push('Real wallet lock stopped the original owner immediately; native free and close completion waited for actual delayed WebSocket termination.');
  check(walletSigns===0,'wallet_funding_signature');const stats=await request('/fixture/stats') as {fundingPosts:number;refundPosts:number};check(stats.fundingPosts===0&&stats.refundPosts===0,'unexpected_funding');
  phase='complete';return{schema:1,properties,passwordApprovals,walletSigns,platformStorage:{local:'indexeddb-backed-e2e-adapter',session:'memory',privilegedChromeStorage:false}};
 }finally{await maker?.close();walletKeystore.lock();Transaction.prototype.signIdx=originalSign;native.PlatformOwnedJournal.prototype.free=free;}
}
