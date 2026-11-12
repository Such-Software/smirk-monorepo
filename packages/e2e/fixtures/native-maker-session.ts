/** Fundless original-Session maker I/O qualification. Disposable wallet and loopback only. */
import {initialize} from '../../wasm/src/index';
import {authoritativeChromeStorage} from './authoritative-chrome-storage';
import {api,writeBackendConfig} from '../../core/src/index';
import {bytesToHex} from '@noble/hashes/utils';
import {sha256} from '@noble/hashes/sha256';
import type {NativeMakerCoordinator} from '../../extension/src/popup/native-maker-coordinator';
const check=(value:unknown,cause:string):void=>{if(!value)throw new Error(cause);};
const wait=async(predicate:()=>boolean,cause:string)=>{const until=performance.now()+15000;while(!predicate()){if(performance.now()>until)throw new Error(cause);await new Promise(resolve=>setTimeout(resolve,5));}};
let phase='initialize',passwordApprovals=0,walletSigns=0,nativeFrees=0,nativeInitializations=0,nativeOfferPreparations=0,browserSocketCloses=0,trustedDomBlurs=0;
export const currentPhase=()=>phase;
async function request(path:string,body?:unknown):Promise<unknown>{const response=await fetch(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});check(response.ok,'fixture_route_refused');return response.json();}
async function button(id:string):Promise<void>{await wait(()=>!!document.querySelector(`[data-testid="${id}"]`),'control_missing');document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click();}
async function approved<T>(work:Promise<T>,password:string,controls:string|readonly string[]='protocol-stage-confirm'):Promise<T>{
 let rejected!:(error:unknown)=>void;const failure=new Promise<never>((_resolve,reject)=>{rejected=reject;});void failure.catch(()=>{});void work.catch(rejected);
 for(const control of typeof controls==='string'?[controls]:controls){
  await Promise.race([button(control),failure]);await Promise.race([wait(()=>!!document.querySelector('[data-testid="operation-password"]'),'password_control_missing'),failure]);
  const input=document.querySelector<HTMLInputElement>('[data-testid="operation-password"]')!;input.value=password;input.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(resolve=>setTimeout(resolve,0));passwordApprovals++;await Promise.race([button('operation-password-confirm'),failure]);
 }
 return work;
}
// Five minutes cover approval and local preparation without changing offer validity.
export const makerSessionProposal=(now=Math.floor(Date.now()/1000))=>({protocol_version:'8',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',time_valid:'172800',lock_type:'2',lock_value:'172800',swap_type:'5',message_nets:'nostr',fee_from:'1000',fee_to:'260000000',deadline:String(now+172800+300)});
/** A returned owner is never a closed-gate success, even if its retirement fails. */
export async function requireClosedMakerFactory(factory:()=>Promise<{close():Promise<void>}>):Promise<void>{
 let exposed=false,rejected=false;
 try{const owner=await factory();exposed=true;await owner.close();}catch{rejected=true;}
 check(rejected&&!exposed,'public_factory_not_closed');
}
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


export async function run(input:{password:string;relay:string}):Promise<{schema:1;properties:string[];passwordApprovals:number;walletSigns:number;platformStorage:{local:'indexeddb-backed-e2e-adapter';session:'memory';privilegedChromeStorage:false};nativeLifecycle:{initializations:number;offerPreparations:number;frees:number;trustedDomBlurs:number;browserSocketCloses:number}}>{
 check(typeof input.password==='string'&&input.password.length===64,'fixture_password');memoryChrome();
 const {Transaction,Address,OutScript}=await import('@scure/btc-signer');const originalSign=Transaction.prototype.signIdx;
 Transaction.prototype.signIdx=function(...args:Parameters<typeof originalSign>){walletSigns++;return originalSign.apply(this,args);};
 const wasm=await fetch('/smirk_wasm_bg.wasm',{cache:'no-store'});check(wasm.ok,'wallet_artifact');await initialize(await wasm.arrayBuffer());
 const native=await import('@smirk/internal/protocol-owner-wasm');await native.default();
 // The private driver binds this test-only alias to a separate fixture WASM instance.
 // @ts-expect-error no production module or runtime selector exists for this fixture alias.
 const counterparty=await import('@smirk/internal/protocol-owner-counterparty') as {
   default(input:unknown):Promise<unknown>;owned_messaging_discovery():string;
 };
 const peerBytes=await fetch('/counterparty_core_bg.wasm',{cache:'no-store'});check(peerBytes.ok,'counterparty_artifact');
 const peerModuleBytes=await peerBytes.arrayBuffer();await counterparty.default({module_or_path:peerModuleBytes});
 // Each trade uses its own owned Node public peer. Genuine leader work stays here.
 const peerWire=(value:unknown):Uint8Array=>{check(Array.isArray(value)&&value.length>0&&value.length<=72*1024&&value.every(byte=>Number.isInteger(byte)&&byte>=0&&byte<=255),'fixture_event_shape');return Uint8Array.from(value as number[]);};
 const peerJob=async(trade:number,kind:'connect'|'bid'|'msg3',input:Record<string,unknown>):Promise<unknown>=>{
  check(trade===0||trade===1,'fixture_event_shape');
  const surface=globalThis as typeof globalThis&{__smirkContinuationPeer?:(job:Record<string,unknown>)=>Promise<unknown>;__smirkContinuationPeerNext?:(job:Record<string,unknown>)=>Promise<unknown>;__smirkOwnerPhase?:(phase:string)=>Promise<void>};
  const binding=trade===0?surface.__smirkContinuationPeer:surface.__smirkContinuationPeerNext;
  check(typeof binding==='function'&&typeof surface.__smirkOwnerPhase==='function','fixture_event_shape');
  await surface.__smirkOwnerPhase!({connect:'leader_connect',bid:'leader_bid',msg3:'continuation_msg3'}[kind]);
  return binding!({schema:1,id:{connect:1,bid:2,msg3:3}[kind],kind,...input});
 };
 const free=native.PlatformOwnedJournal.prototype.free;
 native.PlatformOwnedJournal.prototype.free=function(){nativeFrees++;return free.call(this);};
 const initializeOwner=native.PlatformOwnedJournal.prototype.initialize,prepareOffer=native.PlatformOwnedJournal.prototype.prepareOfferOnce!;
 native.PlatformOwnedJournal.prototype.initialize=function(...args:Parameters<typeof initializeOwner>){nativeInitializations++;return initializeOwner.apply(this,args);};
 native.PlatformOwnedJournal.prototype.prepareOfferOnce=function(...args:Parameters<typeof prepareOffer>){nativeOfferPreparations++;return prepareOffer.apply(this,args);};
 const addSocket=WebSocket.prototype.addEventListener,ownSocketAdd=Object.getOwnPropertyDescriptor(WebSocket.prototype,'addEventListener'),observedSockets=new Set<WebSocket>(),closedSockets=new WeakSet<WebSocket>();
 WebSocket.prototype.addEventListener=function(...args:Parameters<typeof addSocket>){
  if(args[0]==='close'&&this.url===input.relay&&!observedSockets.has(this)){observedSockets.add(this);addSocket.call(this,'close',()=>{browserSocketCloses++;closedSockets.add(this);},{once:true});}
  return addSocket.apply(this,args);
 };
 const observeBlur=(event:Event)=>{if(event.isTrusted)trustedDomBlurs++;};window.addEventListener('blur',observeBlur);

 const {storage,walletKeystore}=await import('../../extension/src/popup/singletons');const {ensureSessionSecrets}=await import('../../extension/src/popup/session-signing');
 const {chainProviders}=await import('../../core/src/chain/registry');const {SmirkUtxoProvider,SmirkLwsProvider}=await import('../../core/src/chain/smirk-backend');
 const {createNativeMaker,createSyntheticMakerIoQualificationMaker}=await import('../../extension/src/popup/protocol-owner');
 const {SettlementStore,captureNativeRecoveryCatalog}=await import('../../core/src/internal/wallet-authority');
 phase='public_factory_closed';await requireClosedMakerFactory(()=>createNativeMaker(makerSessionProposal(),[input.relay],counterparty.owned_messaging_discovery()));
 check(!document.querySelector('[data-testid="protocol-owner-confirm"]')&&!document.querySelector('[data-testid="operation-password"]')&&nativeInitializations===0&&nativeFrees===0&&nativeOfferPreparations===0,'public_factory_not_closed');
 const qualificationLife=new AbortController();phase='wallet';const creation=await walletKeystore.createSyntheticLeaderQualification(input.password,qualificationLife.signal),wallet=walletKeystore.getUnlocked();check(wallet,'fixture_wallet_missing');if(!wallet)throw Error('fixture_wallet_missing');await ensureSessionSecrets(wallet);
 const createMaker=(signal:AbortSignal=new AbortController().signal,now=Math.floor(Date.now()/1000))=>createSyntheticMakerIoQualificationMaker(creation,makerSessionProposal(now),[input.relay],counterparty.owned_messaging_discovery(),signal);
 const config={url:location.origin+'/api/v1',apiStyle:'namespaced' as const,chosenAt:Date.now()};api.setBaseUrl(config.url);api.setWalletApiStyle(config.apiStyle);await writeBackendConfig(storage,config);
 chainProviders.setUtxo('ltc',new SmirkUtxoProvider('ltc',api));chainProviders.setLws('wow',new SmirkLwsProvider('wow',api));await walletKeystore.installLtcSpendLedger(wallet);
 await storage.set('smirk.security.operation-password.v1',{requirePasswordForSends:true,requirePasswordForSigning:false});
 const properties:string[]=['Default-closed public maker factory refused before prompts, native initialization or free; subsequent I/O uses the fixed synthetic creation-token constructor, not ordinary activation.'];let maker:NativeMakerCoordinator|undefined;
 const originalWalletGeneration=walletKeystore.captureSessionGeneration();
 const sameWallet=()=>{check(walletKeystore.getUnlocked()===wallet&&walletKeystore.captureSessionGeneration()===originalWalletGeneration,'foreground_wallet_replaced');};
 const sameOriginalActor=(initializations:number,preparations:number)=>{sameWallet();check(nativeInitializations===initializations&&nativeOfferPreparations===preparations&&nativeFrees===0,'foreground_original_actor_replaced');};
 const cancelInitialFactory=async(stage:'terms'|'password')=>{
  phase=`factory_cancel_${stage}`;const signal=new AbortController();let refused=false,exposed=false;
  const work=createMaker(signal.signal);const failure=work.then(()=>new Promise<never>(()=>{}),error=>Promise.reject(error));void failure.catch(()=>{});
  const starting=work.then(async value=>{exposed=true;await value.close();},()=>{refused=true;});
  await Promise.race([wait(()=>!!document.querySelector('[data-testid="protocol-owner-confirm"]'),'factory_terms_missing'),failure]);
  if(stage==='password'){await button('protocol-owner-confirm');await Promise.race([wait(()=>!!document.querySelector('[data-testid="operation-password"]'),'factory_password_missing'),failure]);}
  signal.abort();await wait(()=>refused||exposed,'factory_cancel_not_settled');await starting;
  check(refused&&!exposed&&nativeInitializations===0&&nativeOfferPreparations===0&&nativeFrees===0,'factory_cancel_exposed_actor');sameWallet();
  check(!document.querySelector('[data-testid="protocol-owner-confirm"]')&&!document.querySelector('[data-testid="operation-password"]'),'factory_cancel_prompt_retained');
 };
 const foregroundPublicationChecks=async(actor:NativeMakerCoordinator,digest:string)=>{
  const initialized=nativeInitializations,prepared=nativeOfferPreparations,offerId=actor.view().offerEvent;
  const before=(await published()).length,blurred=trustedDomBlurs;phase='foreground_publication_password';let refused=false,submitted=false;
  const publication=actor.publish('offer').then(()=>{submitted=true;},()=>{refused=true;});
  await button('protocol-stage-confirm');await wait(()=>!!document.querySelector('[data-testid="operation-password"]'),'foreground_password_missing');
  try{
   await request('/fixture/foreground-away');await wait(()=>!document.hasFocus()&&trustedDomBlurs>blurred,'foreground_dom_blur_missing');
   await wait(()=>actor.view().foregroundSuspended,'foreground_pause_missing');await wait(()=>refused||submitted,'foreground_password_not_canceled');await publication;
   check(refused&&!submitted&&!document.querySelector('[data-testid="operation-password"]'),'foreground_password_not_canceled');
   check((await published()).length===before,'foreground_canceled_publication_sent');sameOriginalActor(initialized,prepared);
  }finally{const cancel=document.querySelector<HTMLButtonElement>('[data-testid="operation-password-cancel"]');cancel?.click();await request('/fixture/foreground-back');}
  await wait(()=>document.hasFocus(),'foreground_focus_not_restored');check(actor.view().foregroundSuspended,'foreground_focus_resumed_automatically');
  const focused=(await request('/fixture/stats')) as {relayConnections:number};await new Promise(resolve=>setTimeout(resolve,50));
  check((await published()).length===before&&((await request('/fixture/stats')) as {relayConnections:number}).relayConnections===focused.relayConnections,'foreground_focus_started_io');
  actor.resumeForeground();sameOriginalActor(initialized,prepared);check(actor.view().offerEvent===offerId,'foreground_offer_identity_changed');
  check((await published()).length===before,'foreground_resume_sent_without_approval');
  await approved(actor.publish('offer'),input.password);check(bytesToHex(sha256((await published()).at(-1)!))===digest,'foreground_cached_retry_changed');sameOriginalActor(initialized,prepared);
  properties.push('Actual trusted DOM blur canceled a pending publication password with no extra physical send, native initialization, offer preparation or wallet generation change; focus alone did not restart I/O, explicit resume required fresh approval and exact cached retry.');
 };
 const foregroundListenerChecks=async(actor:NativeMakerCoordinator,digest:string)=>{
  const initialized=nativeInitializations,prepared=nativeOfferPreparations,blurred=trustedDomBlurs;phase='foreground_listener_terminal';
  const targets=[...observedSockets].filter(socket=>socket.readyState===WebSocket.OPEN);check(targets.length>0,'foreground_selected_listener_missing');
  await request('/fixture/pause-close');try{
   await request('/fixture/foreground-away');await wait(()=>!document.hasFocus()&&trustedDomBlurs>blurred,'foreground_dom_blur_missing');await wait(()=>actor.view().foregroundSuspended,'foreground_pause_missing');
   await request('/fixture/foreground-back');await wait(()=>document.hasFocus(),'foreground_focus_not_restored');check(actor.view().foregroundSuspended,'foreground_focus_resumed_automatically');
   let blocked=false;try{actor.resumeForeground();}catch{blocked=true;}check(blocked&&targets.every(socket=>!closedSockets.has(socket)),'foreground_resume_before_terminal');sameOriginalActor(initialized,prepared);
  }finally{await request('/fixture/release-close');await request('/fixture/foreground-back');}
  await wait(()=>targets.every(socket=>closedSockets.has(socket)),'foreground_browser_close_missing');await new Promise(resolve=>setTimeout(resolve,0));
  check(actor.view().foregroundSuspended,'foreground_focus_resumed_automatically');sameOriginalActor(initialized,prepared);
  const before=(await published()).length;actor.resumeForeground();check((await published()).length===before,'foreground_resume_sent_without_approval');
  await approved(actor.publish('offer'),input.password);check(bytesToHex(sha256((await published()).at(-1)!))===digest,'foreground_cached_retry_changed');sameOriginalActor(initialized,prepared);
  properties.push('Actual DOM blur retired an unproxied selected listener; a real node TCP receive hold prevented resume and native free until the browser close event. The same original actor resumed explicitly, retried identical cached bytes under fresh password approval, and continued to Ready.');
 };

 const graphForCurrentReservation=async():Promise<string>=>{
   const {LTC_LEDGER_DB}=await import('../../core/src/payments/utxo-spend-ledger');const codec=await walletKeystore.captureLtcLedgerCodec(wallet);
   const envelope=await new Promise<Parameters<typeof codec.open>[0]>((resolve,reject)=>{const open=indexedDB.open(LTC_LEDGER_DB,1);open.onerror=()=>reject(new Error('ledger_open'));open.onsuccess=()=>{const db=open.result,tx=db.transaction('wallets'),read=tx.objectStore('wallets').get(codec.namespace);tx.oncomplete=()=>{db.close();resolve(read.result);};tx.onabort=()=>{db.close();reject(new Error('ledger_read'));};};});
   const rows=codec.open(envelope).operations.filter(operation=>operation.protocol);
   check(rows.length>0,'ledger_reservation_missing');return rows[rows.length-1]!.protocol!.association.graph;
 };
 try{
  await cancelInitialFactory('terms');await cancelInitialFactory('password');properties.push('Actual initial factory AbortSignal cancellation at real terms and password prompts exposed no native initialization or offer preparation, left the same wallet/generation, and removed the prompts.');
  for(let trade=0;trade<2;trade++){
   phase=`trade_${trade}_factory`;await request('/fixture/inventory',{trade});
   const proposedAt=Math.floor(Date.now()/1000);
   maker=await approved(createMaker(undefined,proposedAt),input.password,'protocol-owner-confirm');
   // Offer creation must survive approval crossing a wall-clock second.
   await wait(()=>Math.floor(Date.now()/1000)>proposedAt,'offer_clock_boundary_missing');
   phase=`trade_${trade}_offer`;await approved(maker.prepareOffer(),input.password,'protocol-messaging-confirm');
   const before=(await published()).length;await approved(maker.publish('offer'),input.password);const offer=(await published())[before]!;check(offer,'offer_not_published');
   const firstDigest=bytesToHex(sha256(offer));await approved(maker.publish('offer'),input.password);check(bytesToHex(sha256((await published())[before+1]!))===firstDigest,'offer_retry_changed');
   if(trade===0)await foregroundPublicationChecks(maker,firstDigest);
   if(trade===0){maker.listen();await request('/fixture/await-listener');await foregroundListenerChecks(maker,firstDigest);}
   const connect=peerWire(await peerJob(trade,'connect',{offer:Array.from(offer),now:String(Math.floor(Date.now()/1000))}));
   maker.listen();await request('/fixture/await-listener');await inject([connect]);
   await wait(()=>maker!.view().connects.length===1,'connect_not_authenticated');await maker.stopListening();
   phase=`trade_${trade}_ack`;await approved(maker.answerConnect(maker.view().connects[0]!.digest32),input.password);const ackStart=(await published()).length;
   await approved(maker.publish('ack'),input.password);const ack=(await published())[ackStart]!;check(ack,'ack_not_published');
   const publicBid=await peerJob(trade,'bid',{ack:Array.from(ack),now:String(Math.floor(Date.now()/1000))});check(Array.isArray(publicBid)&&publicBid.length===5,'fixture_event_shape');const bid=(publicBid as unknown[]).map(peerWire);
   maker.listen();await request('/fixture/await-listener');await inject([bid[4]!,bid[2]!,bid[3]!,bid[1]!,bid[1]!,bid[0]!]);await wait(()=>maker!.view().bids.some(row=>row.state==='complete-unverified'),'bid_not_collected');await maker.stopListening();
   const parent=maker.view().bids[0]!.parentId28;maker.verifyBid(parent);
   phase=`trade_${trade}_leader`;await approved(maker.prepareLeader(parent),input.password,'protocol-leader-confirm');const graph=await graphForCurrentReservation();
   if(trade===0)await approved(maker.enrollRecoveryCatalog(),input.password);else await maker.openExistingRecoveryCatalog();
   phase=`trade_${trade}_accept`;await approved(maker.materializeLeader(),input.password);const acceptStart=(await published()).length;
   await approved(maker.publish('accept'),input.password);const messages=(await published()).slice(acceptStart);check(messages.length===5,'accept_batch_missing');
   check(maker.view().deliveries.filter(row=>row.stage==='accept').every(row=>row.outcome==='submitted'),'accept_batch_not_submitted');
   const target=OutScript.encode(Address({bech32:'ltc',pubKeyHash:48,scriptHash:50,wif:176}).decode(wallet.addresses.ltc)).slice(2);
   const msg3=peerWire(await peerJob(trade,'msg3',{frames:messages.map(wire=>Array.from(wire)),graphDigest32:graph,destination20:bytesToHex(target),now:String(Math.floor(Date.now()/1000))}));
   maker.listen();await request('/fixture/await-listener');await inject([msg3]);await wait(()=>maker!.view().recoveryReplies.length===1,'msg3_not_authenticated');await maker.stopListening();
   phase=`trade_${trade}_recovery`;await approved(maker.prepareRecovery(maker.view().recoveryReplies[0]!.digest32),input.password);
   if(trade===0)await approved(maker.enrollSettlementStore(),input.password);else await maker.openExistingSettlementStore();
   phase=`trade_${trade}_capsule`;const settlement=await approved(maker.prepareSettlement('1000000000'),input.password,['protocol-stage-confirm','settlement-approve']);
   await approved(settlement.registerWowWatch(),input.password,'settlement-approve');
   await settlement.close();await maker.close();maker=undefined;
   const catalog=await captureNativeRecoveryCatalog(wallet);try{const page=await catalog.list(null,32);check(page.entries.filter(row=>row.phase==='Ready').length>=trade+1,'retained_catalog_missing');}finally{await catalog.close();}
   const store=new SettlementStore(wallet,await walletKeystore.captureSettlementCodec(wallet));try{const summary=await store.readRecoverySummaries();check(summary.state==='ready'&&summary.summaries.filter(row=>row.phase==='Ready').length>=trade+1,'retained_store_missing');}finally{await store.close();}
  }
  properties.push('Both original makers prepared and published their full-validity offers after a deliberate wall-clock second crossing; the native approval deadline guard remained active.');
  properties.push('Two actual shipping-product WASM actors published exact native-issued OFFER/ACK/ACCEPT through real loopback WebSockets with fresh password approvals; retry preserved exact OFFER bytes.');
  properties.push('Second trade used disjoint additional synthetic inputs, opened authenticated nonempty existing catalog/store without enrollment or ledger erasure, and retained both Ready records.');
  phase='backend_aba';maker=await approved(createMaker(),input.password,'protocol-owner-confirm');
  api.setBaseUrl(location.origin+'/different-api');api.setBaseUrl(config.url);let refused=false;try{await maker.prepareOffer();}catch{refused=true;}check(refused,'backend_aba_revived');await maker.close();maker=undefined;
  properties.push('Actual API A-B-A generation refused the same original actor before a new producer.');
  phase='delayed_physical_close';maker=await approved(createMaker(),input.password,'protocol-owner-confirm');
  await approved(maker.prepareOffer(),input.password,'protocol-messaging-confirm');await approved(maker.publish('offer'),input.password);maker.listen();await request('/fixture/await-listener');
  await request('/fixture/pause-close');const beforeFree=nativeFrees;let closed=false;walletKeystore.lock();const closing=maker.close().then(()=>{closed=true;});
  await new Promise(resolve=>setTimeout(resolve,100));check(!closed&&nativeFrees===beforeFree,'physical_close_not_joined');await request('/fixture/release-close');await closing;maker=undefined;
  check(nativeFrees>beforeFree,'native_not_freed_after_terminal');properties.push('Real wallet lock stopped the original owner immediately; native free and close completion waited for actual delayed WebSocket termination.');
  check(walletSigns===0,'wallet_funding_signature');const stats=await request('/fixture/stats') as {fundingPosts:number;refundPosts:number};check(stats.fundingPosts===0&&stats.refundPosts===0,'unexpected_funding');
  phase='complete';return{schema:1,properties,passwordApprovals,walletSigns,platformStorage:{local:'indexeddb-backed-e2e-adapter',session:'memory',privilegedChromeStorage:false},nativeLifecycle:{initializations:nativeInitializations,offerPreparations:nativeOfferPreparations,frees:nativeFrees,trustedDomBlurs,browserSocketCloses}};
 }finally{await maker?.close();qualificationLife.abort();walletKeystore.lock();Transaction.prototype.signIdx=originalSign;native.PlatformOwnedJournal.prototype.free=free;native.PlatformOwnedJournal.prototype.initialize=initializeOwner;native.PlatformOwnedJournal.prototype.prepareOfferOnce=prepareOffer;window.removeEventListener('blur',observeBlur);if(ownSocketAdd)Object.defineProperty(WebSocket.prototype,'addEventListener',ownSocketAdd);else delete (WebSocket.prototype as unknown as Record<string,unknown>).addEventListener;}
}
