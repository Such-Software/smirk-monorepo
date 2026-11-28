import {beforeEach,afterEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {h,render} from 'preact';
import {NativeSwapMaker,type NativeSwapMakerProps,type NativeSwapMakerView,type NativeSwapMakerBid} from '../NativeSwapMaker';
import {installMiniDom,miniDocument,byTestId,click,isDisabled,type MiniElement} from './mini-dom';
const hash=(n:number,size=64)=>n.toString(16).padStart(size,'0');
const view=(phase:NativeSwapMakerView['phase'],extra:Partial<NativeSwapMakerView>={}):NativeSwapMakerView=>({phase,busy:false,listening:false,foregroundSuspended:false,offerEvent:null,connects:[],bids:[],recoveryReplies:[],deliveries:[],recoveryCatalogEnrolled:false,settlementStoreEnrolled:false,...extra});
const bid=(state:NativeSwapMakerBid['state'],n=1):NativeSwapMakerBid=>({parentId28:hash(n,56),state,hasBid:true,splitSequences:[1,2,3,4],validUntil:Math.floor(Date.now()/1000)+600});
const gate=()=>{let resolve!:()=>void,reject!:(error:unknown)=>void;return{promise:new Promise<void>((yes,no)=>{resolve=yes;reject=no;}),resolve:()=>resolve(),reject};};
const flush=()=>new Promise(resolve=>setTimeout(resolve,0));
let root:MiniElement,restore:()=>void;
const base:NativeSwapMakerProps={scopeKey:'original-wallet/backend/case',revision:1,availability:{state:'ready'},view:null,terms:[{label:'You offer',value:'0.00101 LTC'},{label:'You request',value:'0.5 WOW'}],relays:['wss://relay.example.invalid'],backendLabel:'Chosen backend'};
const show=(extra:Partial<NativeSwapMakerProps>={})=>render(h(NativeSwapMaker,{...base,...extra}),root as unknown as Element);
const element=(id:string)=>{const found=byTestId(root,'native-maker-'+id);assert.ok(found);return found;};
beforeEach(()=>{restore=installMiniDom();root=miniDocument.createElement('div');});
afterEach(()=>{render(null,root as unknown as Element);restore();});
test('default unavailability and mounting never start an owner or invoke a callback',async()=>{
 let calls=0;show({availability:undefined,actions:{onInitialize:()=>{calls++;}}});const initialize=element('initialize');assert.ok(isDisabled(initialize));initialize.removeAttribute('disabled');click(initialize);await flush();assert.equal(calls,0);assert.match(root.textContent,/Creating offers is not available/);
});
test('full unlock and persistent surface are explicit navigation, never initialization',async()=>{
 let unlock=0,persistent=0,initialize=0;const actions={onInitialize:()=>{initialize++;},onRequestFullUnlock:()=>{unlock++;},onOpenPersistentSurface:()=>{persistent++;}};
 show({availability:{state:'needs-full-unlock'},actions});assert.equal(unlock,0);click(element('unlock'));await flush();assert.equal(unlock,1);assert.equal(initialize,0);
 show({revision:2,availability:{state:'needs-persistent-window'},actions});click(element('persistent'));await flush();assert.equal(persistent,1);assert.equal(initialize,0);
});
test('a synchronous latch blocks double click and resolution never advances another stage',async()=>{
 let preparations=0,publishes=0;const pending=gate();show({view:view('local'),actions:{onPrepareOffer:()=>{preparations++;return pending.promise;},onPublishOffer:()=>{publishes++;}}});const prepare=element('prepare-offer');click(prepare);click(prepare);await flush();assert.equal(preparations,1);assert.equal(publishes,0);prepare.removeAttribute('disabled');click(prepare);assert.equal(preparations,1);pending.resolve();await flush();assert.equal(publishes,0);
});
test('relay unknown means exact cached retry, never peer acceptance or another one-use prepare',async()=>{
 let retries=0,prepares=0;show({view:view('awaiting-connect',{deliveries:[{stage:'offer',eventId:hash(1),outcome:'unknown'}]}),actions:{onPublishOffer:()=>{retries++;},onPrepareOffer:()=>{prepares++;}}});assert.match(element('publish-offer').textContent,/Retry exact/);assert.match(root.textContent,/not peer acceptance, funding or completion/);click(element('publish-offer'));await flush();assert.equal(retries,1);assert.equal(prepares,0);assert.equal(byTestId(root,'native-maker-prepare-offer'),null);
 show({revision:2,view:view('awaiting-connect',{deliveries:[{stage:'offer',eventId:hash(1),outcome:'submitted'}]})});assert.match(root.textContent,/Relay acknowledged/);assert.ok(!root.textContent.includes('Swap completed'));
});
test('complete bid requires explicit verification before separate verified-only selection',async()=>{
 const row=bid('complete-unverified'),verified:string[]=[],selected:string[]=[];const actions={onVerifyBid:(id:string)=>{verified.push(id);},onSelectVerifiedBid:(id:string)=>{selected.push(id);}};
 show({view:view('awaiting-bid',{bids:[row]}),actions});const select=element('select-'+row.parentId28);assert.ok(isDisabled(select));select.removeAttribute('disabled');click(select);await flush();assert.deepEqual(selected,[]);click(element('verify-'+row.parentId28));await flush();assert.deepEqual(verified,[row.parentId28]);assert.deepEqual(selected,[]);
 show({revision:2,view:view('awaiting-bid',{bids:[{...row,state:'verified'}]}),actions});assert.deepEqual(selected,[]);click(element('select-'+row.parentId28));await flush();assert.deepEqual(selected,[row.parentId28]);
});
test('conflicting and malformed verified metadata never expose usable selection',async()=>{
 let selections=0;const row=bid('conflict');show({view:view('awaiting-bid',{bids:[row]}),actions:{onSelectVerifiedBid:()=>{selections++;}}});const choose=element('select-'+row.parentId28);choose.removeAttribute('disabled');click(choose);await flush();assert.equal(selections,0);
 show({revision:2,view:view('awaiting-bid',{bids:[{...row,state:'verified',splitSequences:[1,1,3,4]}]})});assert.match(root.textContent,/status is invalid/);assert.equal(byTestId(root,'native-maker-select-'+row.parentId28),null);
});
test('existing-open and explicit-create remain separate, with no automatic continuation',async()=>{
 const calls:string[]=[];const actions={onOpenExistingCatalog:()=>{calls.push('open-catalog');},onCreateCatalog:()=>{calls.push('create-catalog');},onMaterializeAccept:()=>{calls.push('accept');},onOpenExistingStore:()=>{calls.push('open-store');},onCreateStore:()=>{calls.push('create-store');},onPrepareSettlement:()=>{calls.push('settlement');}};
 show({view:view('leader-prepared'),actions});assert.ok(isDisabled(element('materialize-accept')));click(element('open-catalog'));await flush();assert.deepEqual(calls,['open-catalog']);click(element('create-catalog'));await flush();assert.deepEqual(calls,['open-catalog','create-catalog']);
 show({revision:2,view:view('recovery-prepared',{recoveryCatalogEnrolled:true}),actions});assert.ok(isDisabled(element('prepare-settlement')));click(element('open-store'));await flush();assert.deepEqual(calls,['open-catalog','create-catalog','open-store']);click(element('create-store'));await flush();assert.deepEqual(calls,['open-catalog','create-catalog','open-store','create-store']);
});
test('detached candidate handlers refuse after revision or scope replacement',async()=>{
 const selections:string[]=[],first=bid('verified',1),next=bid('verified',2);const actions={onSelectVerifiedBid:(id:string)=>{selections.push(id);}};
 show({view:view('awaiting-bid',{bids:[first]}),actions});const old=element('select-'+first.parentId28);show({revision:2,view:view('awaiting-bid',{bids:[next]}),actions});click(old);await flush();assert.deepEqual(selections,[]);
 const replaced=element('select-'+next.parentId28);show({scopeKey:'different-wallet/case',revision:1,view:view('awaiting-bid',{bids:[first]}),actions});click(replaced);await flush();assert.deepEqual(selections,[]);click(element('select-'+first.parentId28));await flush();assert.deepEqual(selections,[first.parentId28]);
});
test('late old rejection cannot expose payload or clear a new scope pending latch',async()=>{
 const old=gate(),next=gate();let calls=0;show({view:view('local'),actions:{onPrepareOffer:()=>old.promise}});click(element('prepare-offer'));await flush();show({scopeKey:'new-wallet/case',revision:1,view:view('local'),actions:{onPrepareOffer:()=>{calls++;return next.promise;}}});click(element('prepare-offer'));await flush();assert.equal(calls,1);old.reject(new Error('PRIVATE_PAYLOAD_CANARY'));await flush();assert.ok(!root.textContent.includes('PRIVATE_PAYLOAD_CANARY'));assert.ok(!root.textContent.includes('outcome is unknown'));const button=element('prepare-offer');button.removeAttribute('disabled');click(button);await flush();assert.equal(calls,1);next.resolve();await flush();
});
test('closing a busy view and unmounting never stop or release its original owner',async()=>{
 const pending=gate();let closes=0,stops=0;show({view:view('local'),actions:{onPrepareOffer:()=>pending.promise,onCloseView:()=>{closes++;},onStopLocalOffer:()=>{stops++;}}});click(element('prepare-offer'));await flush();click(element('close-view'));await flush();assert.equal(closes,1);assert.equal(stops,0);const old=element('close-view');render(null,root as unknown as Element);click(old);await flush();assert.equal(closes,1);assert.equal(stops,0);pending.resolve();await flush();
});
test('foreground suspension requires explicit resume and blocks publication, even forced clicks',async()=>{
 let resumes=0,publishes=0,stops=0;show({view:view('awaiting-connect',{foregroundSuspended:true,listening:true}),actions:{onResumeForeground:()=>{resumes++;},onPublishOffer:()=>{publishes++;},onStopListening:()=>{stops++;}}});assert.match(root.textContent,/Swap messaging paused/);const publish=element('publish-offer');assert.ok(isDisabled(publish));publish.removeAttribute('disabled');click(publish);await flush();assert.equal(publishes,0);assert.equal(resumes,0);click(element('resume'));await flush();assert.equal(resumes,1);assert.equal(publishes,0);click(element('stop-listening'));await flush();assert.equal(stops,1);
});

test('scope or revision replacement before the queued callback creates zero old actions',async()=>{
 let calls=0;for(const changed of [{revision:2},{scopeKey:'replacement/case'}]){
  show({scopeKey:'source/case',revision:1,view:view('local'),actions:{onPrepareOffer:()=>{calls++;}}});click(element('prepare-offer'));
  show({...changed,view:view('local')});await flush();assert.equal(calls,0);
 }
});
test('Close view remains independent of a pending Stop and a different scope cannot inherit its latch',async()=>{
 const stop=gate();let closes=0,resumes=0;const actions={onStopListening:()=>stop.promise,onCloseView:()=>{closes++;},onResumeForeground:()=>{resumes++;}};
 show({view:view('awaiting-connect',{busy:true,listening:true,foregroundSuspended:true}),actions});const resume=element('resume');resume.removeAttribute('disabled');click(resume);await flush();assert.equal(resumes,0);
 click(element('stop-listening'));await flush();click(element('close-view'));await flush();assert.equal(closes,1);
 show({scopeKey:'another/case',view:view('local'),actions});click(element('close-view'));await flush();assert.equal(closes,2);stop.resolve();await flush();
});

test('queued eligibility loss cancels an old action even if the parent reuses its scope and revision',async()=>{
 let calls=0;for(const changed of [{availability:{state:'unavailable' as const}},{availability:{state:'needs-full-unlock' as const}},{view:view('offer-prepared')}]){
  show({scopeKey:'same/case',revision:1,view:view('local'),actions:{onPrepareOffer:()=>{calls++;}}});click(element('prepare-offer'));
  show({scopeKey:'same/case',revision:1,view:view('local'),...changed});await flush();assert.equal(calls,0);
 }
});

test('long public identifiers wrap inside the surface and retain full technical details',()=>{
 const row=bid('verified');show({view:view('awaiting-bid',{bids:[row]})});
 const surface=byTestId(root,'native-swap-maker')!;assert.equal(surface.style.overflowWrap,'anywhere');assert.equal(Number.parseFloat(surface.style.minWidth),0);assert.equal(surface.style.maxWidth,'100%');
 assert.ok(root.textContent.includes(row.parentId28));assert.match(root.textContent,/Bid ID:/);
});

test('publication, live subscriptions, peer discovery and expiry have independent evidence',()=>{
 const offer={stage:'offer' as const,eventId:hash(1),outcome:'submitted' as const};
 const status=()=>byTestId(root,'maker-offer-status')!.textContent;
 show({view:view('awaiting-connect',{deliveries:[offer]})});
 assert.match(status(),/relay acknowledged/i);assert.match(status(),/Listening is off/);assert.match(root.textContent,/Peers need a shared BasicSwap Nostr relay/);
 show({view:view('awaiting-connect',{listening:true,subscribedRelays:0})});
 assert.match(status(),/publication unconfirmed/);assert.match(status(),/confirm the subscription/);
 show({view:view('awaiting-connect',{listening:true,subscribedRelays:2,deliveries:[offer]})});assert.match(status(),/Listening on 2 relays/);
 show({view:view('awaiting-connect',{listening:true,subscribedRelays:2,foregroundSuspended:true})});assert.match(status(),/Messaging paused/);
 show({view:view('awaiting-connect',{offerExpiresAt:Math.floor(Date.now()/1000)-1,deliveries:[offer]})});assert.match(status(),/Offer expired/);
});

test('long offers show the bound for the current listen and avoid a redundant deadline for shorter offers', () => {
 const now=Math.floor(Date.now()/1000), listenUntil=now+900;
 show({view:view('awaiting-connect',{listening:true,subscribedRelays:1,offerExpiresAt:now+1800,listenUntil})});
 assert.match(root.textContent,/Listening ends at/);
 show({view:view('awaiting-connect',{listening:true,subscribedRelays:1,offerExpiresAt:now+600,listenUntil:now+600})});
 assert.doesNotMatch(root.textContent,/Listening ends at/);
});
