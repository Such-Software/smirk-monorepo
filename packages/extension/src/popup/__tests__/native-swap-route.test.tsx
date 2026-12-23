import { beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { InMemoryStorage, RouteController, SessionStateStore, nativePairFromAssets } from '@smirk/core';
import { StateProvider } from '@smirk/ui';
import { NativeSwapRoute, type NativeSwapRouteProps } from '../routes/native-swap';
import type { NativeSwapSession, NativeSwapSessionView } from '../native-swap-session';
import { initialNativeDraftState, patchNativeDraftState, sameNativeDraftScope, type NativeSwapDraftScope } from '../native-swap-draft-state';
import { emptyNativeSwapDraft, nativeSwapProposal } from '../native-swap-intent';
import { installMiniDom, miniDocument, byTestId, click, isDisabled, buttonsByText, type MiniElement } from '../../../../ui/src/components/__tests__/mini-dom';
function input(el: MiniElement, value: string) {
 (el as unknown as { value: string }).value=value;
 const event={type:'input',currentTarget:el,target:el,defaultPrevented:false,preventDefault(){},stopPropagation(){}};
 for(const listener of el.listeners.get('input')??[]) listener.call(el,event);
}
const flush = () => act(() => new Promise(resolve => setTimeout(resolve, 0)));
let root: MiniElement, restore: () => void, store: SessionStateStore, router: RouteController;
const hash = (n: number) => n.toString(16).padStart(64, '0');
const draft = () => ({ ...emptyNativeSwapDraft(), sendLtc: '0.002', receiveWow: '0.02', feeLtc: '1', feeWow: '0.0004', relays: ['wss://relay.example.invalid/'] });
const base = (): NativeSwapRouteProps => ({ manager: null, recoveryOpeningAvailable: false, recoveryOpeningReason: 'unavailable', availability: { state: 'unavailable' }, draft: draft(), backendLabel: 'Selected backend', draftScope: { fingerprint: 'synthetic-wallet', backendUrl: 'https://selected.example.invalid', apiStyle: 'namespaced', apiEpoch: 1 }, followerRecoveryAvailable:false,onOpenFollowerRecovery:async()=>{},takerAuthoringAvailable:false,onScanOffers:async()=>{},onDraftPatch() {}, onInitialize: async () => {}, onFullUnlock: async () => {}, onCancelUnlock() {}, onOpenPersistent: async () => {}, onLoadRecoveries: async () => {} });
const show = (props: NativeSwapRouteProps) => act(() => { render(h(StateProvider, { store, router, children: h(NativeSwapRoute, props) }), root as unknown as Element); });
test('draft shows an indicative rate while advanced terms stay editable and no owner starts',async()=>{
 let starts=0;show({...base(),onInitialize:async()=>{starts++;}});await flush();
 assert.match(byTestId(root,'native-draft-rate')!.textContent,/10\.0 WOW per LTC/);
 assert.ok(byTestId(root,'native-draft-feeLtc'));assert.ok(byTestId(root,'native-draft-feeWow'));
 assert.ok(isDisabled(byTestId(root,'native-maker-initialize')!));assert.equal(starts,0);
 show({...base(),draft:{...draft(),sendLtc:'0'}});await flush();assert.match(byTestId(root,'native-draft-rate')!.textContent,/Enter both amounts/);
});
function presentation(scope = 'original'): { manager: NativeSwapSession; calls: string[]; view: NativeSwapSessionView } {
 const calls: string[] = [], view: NativeSwapSessionView = { scopeKey: scope, revision: 1, closed: false, busy: false, backendLabel: 'Selected backend', backendIdentity32: hash(3), availability: { state: 'ready' }, settlementPreparation:'unavailable',settlementActions:[],backupFile:{phase:'unavailable',platform:null}, taker:null,followerRecovery:null,takerAvailability:'unavailable',offers:[],offerScan:'idle',reverseMaker:null,reverseMakerMaxFeeAtoms:null,reverseRequester:null,reverseLeader:null,reverseOffers:[],reverseAvailability:{maker:false,requester:false},captureCase32:null, maker: { phase: 'local', busy: false, listening: false, foregroundSuspended: false, offerEvent: null, connects: [], bids: [], recoveryReplies: [], deliveries: [], recoveryCatalogEnrolled: false, settlementStoreEnrolled: false }, settlement: { state: 'unavailable', reason: 'not-prepared' }, fundedRecovery:null, recoveries: { state: 'not-loaded' }, relays: [], proposal: null, notice: null };
 const manager = { view: () => view, subscribe() { calls.push('subscribe'); return () => { calls.push('unsubscribe'); }; }, close: async () => { calls.push('close'); }, prepareOffer: async () => { calls.push('prepare'); } } as unknown as NativeSwapSession;
 return { manager, calls, view };
}
beforeEach(async () => { restore = installMiniDom(); root = miniDocument.createElement('div'); store = new SessionStateStore(new InMemoryStorage()); router = new RouteController(store); await router.navigate('swap/native/my-offers'); });
afterEach(() => { render(null, root as unknown as Element); restore(); });
test('mount, navigation and remount subscribe only, retaining the same parent manager', async () => {
 const actual = presentation(), props = { ...base(), manager: actual.manager, availability: { state: 'ready' as const } };
 show(props); await flush(); assert.deepEqual(actual.calls, ['subscribe']);
 render(null, root as unknown as Element); assert.deepEqual(actual.calls, ['subscribe', 'unsubscribe']);
 show(props); await flush(); assert.equal(actual.manager.view().scopeKey, 'original'); assert.deepEqual(actual.calls, ['subscribe', 'unsubscribe', 'subscribe']);
 click(byTestId(root, 'native-maker-prepare-offer')!); await flush(); assert.ok(actual.calls.includes('prepare')); assert.ok(!actual.calls.includes('close'));
});
test('scoped and popup availability never initialize from render or a forced disabled click', async () => {
 let initialize = 0, persistent = 0;
 for (const state of ['needs-full-unlock', 'needs-persistent-window', 'unavailable'] as const) {
  show({ ...base(), availability: { state }, onInitialize: async () => { initialize++; }, onOpenPersistent: async () => { persistent++; } });
  const button = byTestId(root, 'native-maker-initialize')!; assert.ok(isDisabled(button)); button.removeAttribute('disabled'); click(button); button.setAttribute('disabled', ''); await flush(); assert.equal(initialize, 0);
 }
 assert.equal(persistent, 0);
 show({ ...base(), availability: { state: 'needs-full-unlock' }, onInitialize: async () => { initialize++; } });
 click(byTestId(root, 'native-maker-unlock')!); await flush(); assert.ok(byTestId(root, 'native-full-unlock')); assert.equal(initialize, 0);
});
test('only the admitted fixed-terms path invokes the distinct no-argument first initializer',async()=>{
 let first=0,ordinary=0;const actual=presentation();Object.assign(actual.view,{maker:null});
 const props={...base(),manager:actual.manager,onInitialize:async()=>{ordinary++;},onInitializeFirst:async function(){assert.equal(arguments.length,0);first++;}};
 show(props);await flush();assert.equal(byTestId(root,'native-first-maker-initialize'),null);
 const proposal=nativeSwapProposal(draft(),Date.now());
 Object.assign(actual.view,{firstMaker:{availability:{state:'ready'},active:false,terms:{proposal,relays:['wss://fixed.example.invalid/'],wowSweepFeeAtoms:'1000'}}});
 show({...props,draft:{...draft(),sendLtc:'999'}});await flush();assert.equal(first,0);assert.equal(ordinary,0);
 assert.equal(byTestId(root,'native-draft-sendLtc'),null);assert(root.textContent.includes('fixed.example.invalid'));
 const button=byTestId(root,'native-first-maker-initialize')!;assert(!isDisabled(button));click(button);await flush();assert.equal(first,1);assert.equal(ordinary,0);
 click(button);Object.assign(actual.view,{revision:2});await flush();assert.equal(first,1);
 const old=byTestId(root,'native-first-maker-initialize')!;show({...props,manager:presentation('replacement').manager});await flush();click(old);await flush();assert.equal(first,1);
});
test('first-case preparation retains the admitted sweep cap instead of an editable draft',async()=>{
 const actual=presentation(),proposal=nativeSwapProposal(draft(),Date.now());let cap:string|undefined;
 Object.assign(actual.view,{proposal,settlementPreparation:'available',maker:{...actual.view.maker!,phase:'recovery-prepared',recoveryCatalogEnrolled:true,settlementStoreEnrolled:true},firstMaker:{availability:{state:'ready'},active:true,terms:{proposal,relays:[],wowSweepFeeAtoms:'1000'}}});
 Object.assign(actual.manager,{async prepareSettlement(value:string){cap=value;}});
 show({...base(),manager:actual.manager});await flush();assert.equal(byTestId(root,'native-maker-sweep-fee'),null);
 const button=byTestId(root,'native-maker-prepare-settlement')!;assert(!isDisabled(button));click(button);await flush();assert.equal(cap,'1000');
});
test('ordinary preparation retains its editable cap through the existing enrollment-guarded control',async()=>{
 const actual=presentation(),proposal=nativeSwapProposal(draft(),Date.now());let cap:string|undefined;
 Object.assign(actual.view,{proposal,settlementPreparation:'available',maker:{...actual.view.maker!,phase:'recovery-prepared',recoveryCatalogEnrolled:true,settlementStoreEnrolled:true}});
 Object.assign(actual.manager,{async prepareSettlement(value:string){cap=value;}});
 show({...base(),manager:actual.manager,availability:{state:'ready'}});await flush();assert(isDisabled(byTestId(root,'native-maker-prepare-settlement')!));
 input(byTestId(root,'native-maker-sweep-fee')!,'0.00000001');await flush();const button=byTestId(root,'native-maker-prepare-settlement')!;assert(!isDisabled(button));click(button);await flush();assert.equal(cap,'1000');
});
test('capture markers expose only a current genuine-owner projection and every busy epoch',async()=>{
 const actual=presentation(),proposal=nativeSwapProposal(draft(),Date.now()),case32=hash(40);
 Object.assign(actual.view,{firstMaker:{availability:{state:'ready'},active:false,terms:{case32,proposal,relays:[],wowSweepFeeAtoms:'1000'}}});
 const props={...base(),manager:actual.manager};show(props);await flush();let surface=byTestId(root,'native-swap-route')!;
 assert.equal(surface.getAttribute('data-native-swap-case'),null);
 Object.assign(actual.view,{firstMaker:{...actual.view.firstMaker,active:true}});show({...props});await flush();surface=byTestId(root,'native-swap-route')!;
 assert.equal(surface.getAttribute('data-native-swap-case'),case32);assert.equal(surface.getAttribute('data-native-swap-revision'),'1');assert.equal(surface.getAttribute('data-native-swap-busy'),'false');
 for(const change of [{busy:true},{busy:false,maker:{...actual.view.maker!,busy:true}}]){
  Object.assign(actual.view,change);show({...props});await flush();assert.equal(byTestId(root,'native-swap-route')!.getAttribute('data-native-swap-busy'),'true');
 }
 Object.assign(actual.view,{notice:'outcome-unknown'});show({...props});await flush();assert.equal(byTestId(root,'native-swap-route')!.getAttribute('data-native-swap-case'),null);
});
test('unknown manager projection has no capture case and remains busy for the recorder',async()=>{
 const actual=presentation();Object.assign(actual.manager,{view(){throw Error('Unknown admission');}});
 show({...base(),manager:actual.manager});await flush();const surface=byTestId(root,'native-swap-route')!;
 assert.equal(surface.getAttribute('data-native-swap-case'),null);assert.equal(surface.getAttribute('data-native-swap-busy'),'true');
});
test('ordinary public case is limited to current idle foreground views and excludes Saved',async()=>{
 const actual=presentation(),case32=hash(71);Object.assign(actual.view,{maker:null,captureCase32:case32});const props={...base(),manager:actual.manager};show(props);await flush();
 let surface=byTestId(root,'native-swap-route')!;assert.equal(surface.getAttribute('data-native-swap-case'),case32);assert.equal(surface.getAttribute('data-native-swap-busy'),'false');
 Object.assign(actual.view,{taker:{busy:false,foregroundSuspended:true}});show({...props});await flush();surface=byTestId(root,'native-swap-route')!;assert.equal(surface.getAttribute('data-native-swap-busy'),'true');
 Object.assign(actual.view,{taker:null,notice:'outcome-unknown'});show({...props});await flush();assert.equal(byTestId(root,'native-swap-route')!.getAttribute('data-native-swap-case'),null);
 Object.assign(actual.view,{notice:null});await router.navigate('swap/native/saved');await flush();assert.equal(byTestId(root,'native-swap-route')!.getAttribute('data-native-swap-case'),null);
});
test('detached action cannot operate on a replaced parent manager', async () => {
 const first = presentation('first'), second = presentation('second');
 show({ ...base(), manager: first.manager, availability: { state: 'ready' } }); await flush(); const old = byTestId(root, 'native-maker-prepare-offer')!;
 show({ ...base(), manager: second.manager, availability: { state: 'ready' } }); await flush(); click(old); await flush();
 assert.ok(!first.calls.includes('prepare')); assert.ok(!second.calls.includes('prepare'));
});
test('Browse states unavailable without discovery; Saved loads only on explicit request', async () => {
 let loads = 0; const props = { ...base(), onLoadRecoveries: async () => { loads++; } }; show(props); await flush();
 click(buttonsByText(root, /^Browse$/)[0]!); await flush(); assert.match(root.textContent, /Offer search is unavailable/); assert.equal(loads, 0);
 click(buttonsByText(root, /^Saved swaps$/)[0]!); await flush(); assert.equal(loads, 0); click(byTestId(root, 'native-recovery-refresh')!); await flush(); assert.equal(loads, 1);
 assert.ok(!root.textContent.includes('No recovery records were found'));
});
test('Saved swaps exposes the private history check only for the selected idle owner',async()=>{
 const actual=presentation();Object.assign(actual.view,{maker:null});
 let inspected=0;
 Object.assign(actual.manager,{async checkPrivateRetainedHistory(relays:readonly string[]){assert.deepEqual(relays,draft().relays);inspected++;}});
 const props={...base(),manager:actual.manager,availability:{state:'ready' as const}};
 await router.navigate('swap/native/saved');show(props);await flush();
 assert.equal(byTestId(root,'native-p8-check-retained-history'),null);
 Object.assign(actual.view,{privateRetainedHistory:{result:null},busy:true});show({...props});await flush();
 assert(isDisabled(byTestId(root,'native-p8-check-retained-history')!));
 assert.equal(inspected,0);
 Object.assign(actual.view,{busy:false});show({...props});await flush();
 click(byTestId(root,'native-p8-check-retained-history')!);await flush();
 assert.equal(inspected,1);
 const result={schema:1,kind:'private-ltc-retained-history-preflight',financialAuthority:false,resourcesRetired:true,
  rows:[{caseId:hash(8),disposition:'confirmed-refund'},{caseId:hash(9),disposition:'retained-unsigned'}]};
 Object.assign(actual.view,{privateRetainedHistory:{result}});show({...props});await flush();
 assert(byTestId(root,'native-p8-retained-history-public-json'));
});
test('Saved history reports a pending rejection across parent renders only within the same wallet and Saved visit', async () => {
 const original = presentation(), other = presentation('other');
 for (const owner of [original, other]) Object.assign(owner.view, {maker: null, privateRetainedHistory: {result: null}});
 let reject!: (error: Error) => void;
 Object.assign(original.manager, {checkPrivateRetainedHistory: () => new Promise<void>((_, no) => {reject = no;})});
 const props = {...base(), manager: original.manager};
 await router.navigate('swap/native/saved'); show(props); await flush();
 const start = async () => {click(byTestId(root, 'native-p8-check-retained-history')!); await flush();};
 const refuse = async (cause = 'storage') => {reject(new Error('private test detail', {cause})); await flush();};
 const alert = () => byTestId(root, 'native-p8-retained-history-refusal');
 await start(); show({...props}); await flush(); await refuse();
 assert.equal(alert()?.getAttribute('data-cause'), 'storage');
 assert(!root.textContent.includes('private test detail'));
 assert.equal(byTestId(root, 'native-p8-retained-history-public-json'), null);

 await start(); await refuse('private test cause');
 assert.equal(alert()?.getAttribute('data-cause'), 'unverified');
 assert(!root.textContent.includes('private test cause'));
 await start(); show({...props, manager: other.manager}); await flush(); await refuse();
 assert.equal(alert(), null);
 show({...props}); await flush(); assert.equal(alert(), null);
 await start(); await router.navigate('swap/native/browse'); await flush();
 await router.navigate('swap/native/saved'); await flush(); await refuse();
 assert.equal(alert(), null);
});
test('Saved history names only bounded native leader refusals from their original record shape', async () => {
 const owner = presentation();
 Object.assign(owner.view, {maker: null, privateRetainedHistory: {result: null}});
 const refusal = {schema: 1, kind: 'Refused', cause: 'leader admission differs', operation: 0n, notWritten: null};
 const cases: [object, string][] = [
  [refusal, 'native-identity'],
  [{...refusal, cause: 'leader preparation expired'}, 'native-clock'],
  [{...refusal, cause: 'leader preparation refused'}, 'native-refused'],
  [{...refusal, kind: 'ConfirmedNotWritten', cause: 'leader storage refused', operation: 1n, notWritten: 'TerminalAbort'}, 'native-storage'],
  [{...refusal, operation: 1n}, 'unverified'],
  [{...refusal, kind: 'Refused', cause: 'leader storage refused'}, 'unverified'],
  [{...refusal, detail: 'private test value'}, 'unverified'],
  [{...refusal, get cause() {throw Error('private test value');}}, 'unverified'],
  [{...refusal, cause: 'private test value'}, 'unverified'],
 ];
 let rejected: object = refusal;
 Object.assign(owner.manager, {checkPrivateRetainedHistory: async () => {throw rejected;}});
 await router.navigate('swap/native/saved'); show({...base(), manager: owner.manager}); await flush();
 for (const [error, label] of cases) {
  rejected = error;
  click(byTestId(root, 'native-p8-check-retained-history')!); await flush();
  assert.equal(byTestId(root, 'native-p8-retained-history-refusal')?.getAttribute('data-cause'), label);
  assert(!root.textContent.includes('private test value'));
  assert.equal(byTestId(root, 'native-p8-retained-history-public-json'), null);
 }
});
test('reverse direction presents WOW-first terms and closed controls do not invoke initialization or discovery',async()=>{
 const actual=presentation();Object.assign(actual.view,{maker:null});let initializes=0,scans=0;
 const props={...base(),manager:actual.manager,reverseMakerAvailable:false,reverseRequesterAvailable:false,onInitializeReverse:async()=>{initializes++;},onScanReverseOffers:async()=>{scans++;}};
 const patches:unknown[]=[];show({...props,onDraftPatch:(_scope:unknown,patch:unknown)=>{patches.push(patch);}});await flush();click(byTestId(root,'native-direction-pay-privacy')!);await flush();assert.deepEqual(patches,[{field:'pay',value:'privacy'}]);
 show({...props,draft:{...props.draft,pay:'privacy'}});await flush();assert.match(root.textContent,/WOW to give/);assert.match(root.textContent,/LTC to receive/);
 const initialize=byTestId(root,'reverse-maker-initialize')!;assert(isDisabled(initialize));initialize.removeAttribute('disabled');click(initialize);await flush();assert.equal(initializes,0);
 // Paying LTC on Browse is the reverse requester; the persisted choice is what the user pays, not a view-local toggle.
 show({...props,draft:{...props.draft,pay:'utxo'}});click(buttonsByText(root,/^Browse$/)[0]!);await flush();const scan=byTestId(root,'reverse-browse-scan')!;assert(isDisabled(scan));scan.removeAttribute('disabled');click(scan);await flush();assert.equal(scans,0);
});
test('reverse draft initialization requires a finite wallet window and an explicit current click',async()=>{
 const actual=presentation();Object.assign(actual.view,{maker:null});let calls=0;const props={...base(),draft:{...base().draft,pay:'privacy' as const},manager:actual.manager,reverseMakerAvailable:true,onInitializeReverse:async()=>{calls++;}};
 show(props);await flush();assert(isDisabled(byTestId(root,'reverse-maker-initialize')!));assert.match(root.textContent,/190 minutes remaining/);
 show({...props,walletExpiryMs:Date.now()+4*60*60*1000});await flush();const initialize=byTestId(root,'reverse-maker-initialize')!;assert(!isDisabled(initialize));click(initialize);await flush();assert.equal(calls,1);
});
test('a remounted route displays the retained reverse owner instead of stranding it behind the default direction',async()=>{
 const actual=presentation();Object.assign(actual.view,{maker:null,reverseAvailability:{maker:true,requester:false},reverseMaker:{phase:'local',busy:false,listening:false,foregroundSuspended:false,inboxLimited:false,listenOutcome:'idle',connects:[],intents:[],deliveries:[],tradeDeadline:Math.floor(Date.now()/1000)+1000,
  economicAmounts:{ltcAtoms:'200000000',wowAtoms:'300000000000'},offerAmounts:{coinFrom:'9',coinTo:'3',amountFrom:'300000000000',amountTo:'200000000'}}});
 show({...base(),manager:actual.manager});await flush();assert.match(root.textContent,/Give 3 WOW and receive 2 LTC/);assert.ok(byTestId(root,'native-reverse-maker-panel'));
 render(null,root as unknown as Element);show({...base(),manager:actual.manager});await flush();assert.ok(byTestId(root,'native-reverse-maker-panel'));
});
test('reverse maker reviews the positive WOW fee before accepting intent and retains it for handoff',async()=>{
 const actual=presentation(),digest=hash(12);let received:unknown;Object.assign(actual.view,{maker:null,reverseAvailability:{maker:true,requester:false},reverseMaker:{phase:'awaiting-intent',busy:false,listening:false,foregroundSuspended:false,inboxLimited:false,listenOutcome:'idle',connects:[],intents:[{digest32:digest,bidId28:'ab'.repeat(28),validUntil:5000}],deliveries:[],tradeDeadline:Math.floor(Date.now()/1000)+1000,
  economicAmounts:{ltcAtoms:'200000000',wowAtoms:'300000000000'},offerAmounts:{coinFrom:'9',coinTo:'3',amountFrom:'300000000000',amountTo:'200000000'}}});
 Object.assign(actual.manager,{async requestReverseMaker(...args:unknown[]){received=args;}});const props={...base(),manager:actual.manager};show(props);await flush();
 assert(!isDisabled(byTestId(root,'reverse-maker-accept-intent')!));input(byTestId(root,'reverse-maker-max-fee')!,'0');await flush();
 assert(isDisabled(byTestId(root,'reverse-maker-accept-intent')!));input(byTestId(root,'reverse-maker-max-fee')!,'0.00000001');await flush();
 const accept=byTestId(root,'reverse-maker-accept-intent')!;assert(!isDisabled(accept));click(accept);await flush();assert.deepEqual(received,['accept-intent',{scopeKey:'original',revision:1},digest,'1000']);
 Object.assign(actual.view,{reverseMakerMaxFeeAtoms:'1000',reverseMaker:{...actual.view.reverseMaker!,phase:'handoff-ready'}});render(null,root as unknown as Element);show(props);await flush();
 assert(isDisabled(byTestId(root,'reverse-maker-max-fee')!));const handoff=byTestId(root,'reverse-maker-take-handoff')!;assert(!isDisabled(handoff));click(handoff);await flush();assert.deepEqual(received,['take-handoff',{scopeKey:'original',revision:1},undefined,'1000']);
});
test('reverse maker continuation remains visibly the WOW-paying follower',async()=>{
 const actual=presentation();Object.assign(actual.view,{maker:null,reverseAvailability:{maker:true,requester:false},reverseMaker:{phase:'handed-off',busy:false,listening:false,foregroundSuspended:false,inboxLimited:false,listenOutcome:'idle',connects:[],intents:[],deliveries:[],tradeDeadline:Math.floor(Date.now()/1000)+1000,
  economicAmounts:{ltcAtoms:'200000000',wowAtoms:'300000000000'},offerAmounts:{coinFrom:'9',coinTo:'3',amountFrom:'300000000000',amountTo:'200000000'}},
  takerAvailability:'available',taker:{phase:'ack-accepted',busy:false,listening:false,foregroundSuspended:false,acks:[],accepts:[],messages:[],deliveries:[],backupFile:{phase:'not-prepared',platform:null},backupVersion:'none',signedDeposit:null,depositOutcome:'none',economic:null,claimCredit:null}});
 show({...base(),manager:actual.manager});await flush();assert.match(root.textContent,/Your offer · Pay WOW and receive LTC/);assert.ok(byTestId(root,'native-taker-prepare-bid'));assert.match(root.textContent,/Prepare maker response/);
});

test('settlement fee input is a draft and cannot activate preparation in the normal source build',async()=>{
 const actual=presentation();Object.assign(actual.view,{proposal:nativeSwapProposal(draft(),Date.now()),maker:{...actual.view.maker!,phase:'recovery-prepared'}});
 const props={...base(),manager:actual.manager,availability:{state:'ready' as const}};show(props);await flush();
 const input=byTestId(root,'native-maker-sweep-fee')!;assert(input);const button=byTestId(root,'native-maker-prepare-settlement')!;
 assert(isDisabled(button));click(button);await flush();assert(!actual.calls.includes('settlement'));
 assert.match(root.textContent,/Maximum total WOW sweep fee/);assert.match(root.textContent,/Settlement preparation is unavailable/);
});

// Mini DOM input dispatch exercises the rendered callback without scheduling a second render.
test('one-field callbacks preserve consecutive inputs and carry their rendered scope', async () => {
 const props=base(), scope=props.draftScope!; let state=initialNativeDraftState(scope);
 const patches: string[]=[];
 show({...props,draft:state.draft,onDraftPatch:(rendered,patch)=>{assert(sameNativeDraftScope(rendered,scope));state=patchNativeDraftState(state,scope,patch);patches.push(patch.field);}}); await flush();
 const send=byTestId(root,'native-draft-sendLtc')!, receive=byTestId(root,'native-draft-receiveWow')!;
 input(send,'0.');
 input(receive,'0.02');
 assert.equal(state.draft.sendLtc,'0.');assert.equal(state.draft.receiveWow,'0.02');assert.deepEqual(patches,['sendLtc','receiveWow']);
});
test('detached old-scope field callback cannot patch a newly selected backend', async () => {
 const props=base(), oldScope=props.draftScope!;let current:NativeSwapDraftScope={...oldScope,apiEpoch:3};let writes=0;
 const callback:NativeSwapRouteProps['onDraftPatch']=(scope)=>{if(sameNativeDraftScope(scope,current))writes++;};
 show({...props,onDraftPatch:callback});await flush();const old=byTestId(root,'native-draft-sendLtc')!;
 input(old,'0.002');assert.equal(writes,0);
 show({...props,draftScope:current,onDraftPatch:callback});await flush();const fresh=byTestId(root,'native-draft-sendLtc')!;
 input(fresh,'0.002');assert.equal(writes,1);
});


test('both settlement views wire explicit foreground resume to the retained manager', async () => {
 for (const section of ['my-offers', 'saved']) {
  await router.navigate('swap/native/' + section);
  const actual = presentation(section);
  Object.assign(actual.manager, { resumeForeground() { actual.calls.push('resume'); } });
  Object.assign(actual.view, {
   maker: { ...actual.view.maker!, phase: 'settlement-ready', foregroundSuspended: true },
   settlement: { state: 'ready', value: {
    schema: 1, tag: 'leader-settlement', session32: hash(1), graphDigest32: hash(2), preparationDigest32: hash(3),
    capsuleDigest32: hash(4), checkpointDigest32: hash(5), unsignedLockTxid: hash(6), checkpointRevision: '2',
    fundingReady: false, fundingObserved: false, watchAcknowledged: true,
    messageExpiresAt: { msg4: '2000000000', msg5: '2000000000' }, fundingValidUntil: '1999999900',
    wowWatchAddress: 'SyntheticJointWowAddress1', wowRestoreOrigin: '10', effects: [],
   } },
  });
  show({ ...base(), manager: actual.manager, availability: { state: 'ready' } }); await flush();
  const resume = byTestId(root, 'native-settlement-resume')!; assert.ok(resume);
  assert.equal(isDisabled(resume), false); assert.ok(!actual.calls.includes('resume'));
  click(resume); await flush(); assert.ok(actual.calls.includes('resume')); assert.ok(!actual.calls.includes('close'));
 }
});


test('both settlement routes preserve synchronous file gestures and reject detached manager callbacks',async()=>{
 let inClick=false;
 for(const section of ['my-offers','saved']){
  await router.navigate('swap/native/'+section);const first=presentation(section);
  Object.assign(first.view,{settlement:{state:'ready',value:{schema:1,tag:'leader-settlement',session32:hash(1),graphDigest32:hash(2),preparationDigest32:hash(3),capsuleDigest32:hash(4),checkpointDigest32:hash(5),unsignedLockTxid:hash(6),checkpointRevision:'2',fundingReady:false,fundingObserved:false,watchAcknowledged:true,messageExpiresAt:{msg4:'2000000000',msg5:'2000000000'},fundingValidUntil:'1999999900',wowWatchAddress:'SyntheticAddress1',wowRestoreOrigin:'10',effects:[]}},backupFile:{phase:'ready-to-save',platform:'browser'}});
  Object.assign(first.manager,{saveReadyBackupFile(){assert(inClick);first.calls.push('file-save');return Promise.resolve();},reopenReadyBackupFile(){assert(inClick);first.calls.push('file-reopen');return Promise.resolve();}});
  const props={...base(),manager:first.manager,availability:{state:'ready' as const}};show(props);await flush();const old=byTestId(root,'native-settlement-backup-save')!;
  inClick=true;click(old);inClick=false;assert(first.calls.includes('file-save'));await flush();
  Object.assign(first.view,{revision:2,backupFile:{phase:'needs-reopen',platform:'browser'}});show({...props});await flush();
  inClick=true;click(byTestId(root,'native-settlement-backup-reopen')!);inClick=false;assert(first.calls.includes('file-reopen'));await flush();
  const replacement=presentation('replacement');show({...props,manager:replacement.manager});await flush();inClick=true;click(old);inClick=false;
  assert.equal(first.calls.filter(value=>value==='file-save').length,1);assert(!replacement.calls.includes('file-save'));
 }
});

test('Browse connects only on explicit scan and detached scan callbacks cannot follow a replaced wallet',async()=>{
 await router.navigate('swap/native/browse');let scans=0;
 const first=presentation('first');Object.assign(first.view,{maker:null,takerAvailability:'available'});
 const props={...base(),manager:first.manager,availability:{state:'ready' as const},takerAuthoringAvailable:true,onScanOffers:async()=>{scans++;}};
 show(props);await flush();assert.equal(scans,0);const old=byTestId(root,'native-taker-scan')!;assert.ok(old,root.textContent);click(old);await flush();assert.equal(scans,1);
 const next=presentation('next');Object.assign(next.view,{maker:null,takerAvailability:'available'});render(null,root as unknown as Element);show({...props,manager:next.manager});await flush();click(old);await flush();assert.equal(scans,1);
});
test('switching Browse pairs retires the previous offer and fee before the new scan starts',async()=>{
 await router.navigate('swap/native/browse');
 const previous=presentation(),next=presentation();
 const stockOffer={digest32:hash(1),eventId32:hash(2),offerId28:'01'.repeat(28),sender33:'02'.repeat(33),validUntil:'2000000000',proposal:nativeSwapProposal(draft(),Date.now())};
 Object.assign(previous.manager,{pair:nativePairFromAssets('ltc','wow'),takeOffer:async()=>{previous.calls.push('take');}});
 Object.assign(previous.view,{maker:null,takerAvailability:'available',offerScan:'elapsed',offers:[stockOffer]});
 Object.assign(next.manager,{pair:nativePairFromAssets('btc','xmr')});
 Object.assign(next.view,{maker:null,takerAvailability:'available'});
 let scan:AbortSignal|undefined;
 const props={...base(),manager:previous.manager,availability:{state:'ready' as const},takerAuthoringAvailable:true,onScanOffers:async(_relays:readonly string[],signal:AbortSignal)=>{scan=signal;}};
 show(props);await flush();
 const oldOffer=byTestId(root,'native-taker-select')!;
 assert.ok(oldOffer);
 input(byTestId(root,'native-taker-fee')!,'0.019');await flush();
 const switched={...props,draft:{...props.draft,pair:'btc-xmr' as const}};
 show(switched);await flush();
 assert.equal(byTestId(root,'native-follower-panel')!.getAttribute('data-native-pair'),'btc-xmr');
 assert.equal(byTestId(root,'native-taker-offer'),null);
 assert.equal(byTestId(root,'native-pair-privacy')!.getAttribute('aria-label'),'You pay');
 assert.equal(byTestId(root,'native-taker-fee')!.getAttribute('value'),'');
 assert.doesNotMatch(root.textContent,/Receive LTC and pay WOW|Search finished/);
 click(oldOffer);await flush();assert.ok(!previous.calls.includes('take'));
 click(byTestId(root,'native-taker-scan')!);await flush();assert.ok(scan);
 show({...switched,manager:next.manager});await flush();assert.equal(scan.aborted,false);
 Object.assign(next.view,{offerScan:'elapsed',offers:[{...stockOffer,digest32:hash(3)}]});
 show({...switched,manager:next.manager});await flush();
 assert.equal(byTestId(root,'native-taker-offer')!.getAttribute('data-native-offer-digest'),hash(3));
});
test('Signed backup gate rejects a forced deposit broadcast click',async()=>{
 await router.navigate('swap/native/browse');const actual=presentation();Object.assign(actual.view,{maker:null,takerAvailability:'available',taker:{phase:'deposit-signed',busy:false,listening:false,foregroundSuspended:false,acks:[],accepts:[],messages:[],deliveries:[],backupFile:{phase:'verified',platform:'browser'},backupVersion:'base',signedDeposit:{operation32:hash(1),txid32:hash(2),feeAtoms:'1'},depositOutcome:'none',economic:null}});
 Object.assign(actual.manager,{requestTaker:async()=>{actual.calls.push('fund');}});show({...base(),manager:actual.manager,availability:{state:'ready'},takerAuthoringAvailable:true});await flush();
 const button=byTestId(root,'native-taker-broadcast-deposit')!;assert.ok(isDisabled(button));button.removeAttribute('disabled');click(button);await flush();assert.ok(!actual.calls.includes('fund'));
});
test('taker file save enters the manager on the original click stack',async()=>{
 await router.navigate('swap/native/browse');const actual=presentation();Object.assign(actual.view,{maker:null,takerAvailability:'available',taker:{phase:'deposit-signed',busy:false,listening:false,foregroundSuspended:false,acks:[],accepts:[],messages:[],deliveries:[],backupFile:{phase:'save',platform:'browser'},backupVersion:'none',signedDeposit:{operation32:hash(1),txid32:hash(2),feeAtoms:'1'},depositOutcome:'none',economic:null}});
 Object.assign(actual.manager,{takerFileGesture:async()=>{actual.calls.push('save-file');}});show({...base(),manager:actual.manager,availability:{state:'ready'},takerAuthoringAvailable:true});await flush();
 click(byTestId(root,'native-taker-save')!);assert.ok(actual.calls.includes('save-file'));await flush();
});

test('leaving Browse aborts a pending explicit discovery request',async()=>{
 await router.navigate('swap/native/browse');const actual=presentation();Object.assign(actual.view,{maker:null,takerAvailability:'available'});
 let observed:AbortSignal|undefined,release!:()=>void;const pending=new Promise<void>(yes=>{release=yes;});
 const props={...base(),manager:actual.manager,availability:{state:'ready' as const},takerAuthoringAvailable:true,onScanOffers:async(_relays:readonly string[],signal:AbortSignal)=>{observed=signal;await pending;signal.throwIfAborted();}};
 show(props);await flush();click(byTestId(root,'native-taker-scan')!);await flush();assert.ok(observed&&!observed.aborted);
 click(buttonsByText(root,/^My offers$/)[0]!);assert.equal(observed.aborted,true);release();await flush();
});

test('first explicit scan survives acquisition of its manager in the same wallet and backend',async()=>{
 await router.navigate('swap/native/browse');let observed:AbortSignal|undefined,release!:()=>void;const pending=new Promise<void>(yes=>{release=yes;});
 const props={...base(),availability:{state:'ready' as const},takerAuthoringAvailable:true,onScanOffers:async(_relays:readonly string[],signal:AbortSignal)=>{observed=signal;await pending;signal.throwIfAborted();}};
 show(props);await flush();click(byTestId(root,'native-taker-scan')!);await flush();assert.ok(observed&&!observed.aborted);
 const actual=presentation();Object.assign(actual.view,{maker:null,takerAvailability:'available'});show({...props,manager:actual.manager});await flush();assert.equal(observed.aborted,false);release();await flush();
});

test('Saved recovery stays local on mount and a forced disabled file input cannot open custody',async()=>{
 await router.navigate('swap/native/saved');let opens=0;show({...base(),onOpenFollowerRecovery:async()=>{opens++;}});await flush();
 const file=byTestId(root,'native-saved-open')!;assert(file);assert(isDisabled(file));
 const synthetic=new File([new Uint8Array(40)],'synthetic-recovery.bin');Object.assign(file,{files:[synthetic]});file.removeAttribute('disabled');
 for(const listener of file.listeners.get('change')??[])listener.call(file,{type:'change',currentTarget:file,target:file,defaultPrevented:false,preventDefault(){},stopPropagation(){}});
 await flush();assert.equal(opens,0);
});

test('saved records precede the optional file restore without starting recovery work', async () => {
 await router.navigate('swap/native/saved'); let reads=0, opens=0;
 show({...base(),onLoadRecoveries:async()=>{reads++;},onOpenFollowerRecovery:async()=>{opens++;}}); await flush();
 const fileSection=byTestId(root,'native-recovery-file-section')!;
 assert(fileSection); assert.equal(fileSection.getAttribute('open'),null);
 const text=root.textContent;
 assert(text.indexOf('Saved swaps on this device')<text.indexOf('Restore from a recovery file'));
 assert.equal(reads,0); assert.equal(opens,0);
 assert.ok(byTestId(root,'native-recovery-refresh'));
});

test('an active file recovery stays expanded with its guarded actions available', async () => {
 await router.navigate('swap/native/saved'); const actual=presentation();
 Object.assign(actual.view,{maker:null,followerRecovery:{pair:nativePairFromAssets('ltc','wow'),closed:false,busy:false,foregroundSuspended:false,phase:'restored',
  metadata:{signedDeposit:{transaction32:hash(50)}},effect:null,messages:[],listening:false}});
 show({...base(),manager:actual.manager,availability:{state:'ready'},followerRecoveryAvailable:true}); await flush();
 assert.notEqual(byTestId(root,'native-recovery-file-section')!.getAttribute('open'),null);
 assert.ok(byTestId(root,'native-saved-dispatch-claim'));
 assert(!isDisabled(byTestId(root,'native-saved-close')!));
 assert.deepEqual(actual.calls,['subscribe']);
});
test('Saved opens only the explicitly selected file and cancels pending custody acquisition on route exit',async()=>{
 await router.navigate('swap/native/saved');const selected=new File([new Uint8Array(40)],'synthetic-recovery.bin');let signal:AbortSignal|undefined,opens=0;
 show({...base(),availability:{state:'ready'},followerRecoveryAvailable:true,onOpenFollowerRecovery:async(file,cancel)=>{assert.equal(file,selected);signal=cancel;opens++;}});await flush();
 assert.equal(opens,0);const file=byTestId(root,'native-saved-open')!;assert(!isDisabled(file));Object.assign(file,{files:[selected]});
 for(const listener of file.listeners.get('change')??[])listener.call(file,{type:'change',currentTarget:file,target:file,defaultPrevented:false,preventDefault(){},stopPropagation(){}});
 await flush();assert.equal(opens,1);assert(signal&&!signal.aborted);click(buttonsByText(root,/^Browse$/)[0]!);await flush();assert(signal.aborted);
});
test('Saved recovery cannot use an old wallet action after manager replacement',async()=>{
 await router.navigate('swap/native/saved');const first=presentation('first'),second=presentation('second');
 const recovery={pair:nativePairFromAssets('ltc','wow'),closed:false,busy:false,foregroundSuspended:false,phase:'restored',metadata:{signedDeposit:{transaction32:hash(50)}},effect:null,messages:[],listening:false};
 Object.assign(first.view,{maker:null,followerRecovery:recovery});Object.assign(second.view,{maker:null,followerRecovery:recovery});
 Object.assign(first.manager,{requestFollowerRecovery(){first.calls.push('claim');}});Object.assign(second.manager,{requestFollowerRecovery(){second.calls.push('claim');}});
 show({...base(),manager:first.manager,availability:{state:'ready'},followerRecoveryAvailable:true});await flush();const old=byTestId(root,'native-saved-dispatch-claim')!;assert(old);
 show({...base(),manager:second.manager,availability:{state:'ready'},followerRecoveryAvailable:true});await flush();click(old);await flush();assert(!first.calls.includes('claim'));assert(!second.calls.includes('claim'));
});

// Inert route collaborator models the reviewed session's owned read and revision rejection.
function publicPresentation() {
 const actual=presentation(), proposal=nativeSwapProposal(draft(),Date.now()), listeners=new Set<(view:NativeSwapSessionView)=>void>();
 const terms={case32:hash(41),proposal,relays:['wss://fixed.example.invalid/'],wowSweepFeeAtoms:'1000'};
 Object.assign(actual.view,{firstMaker:{active:true,availability:{state:'ready'},terms},maker:{...actual.view.maker!,phase:'awaiting-connect',offerEvent:hash(42)}});
 const value={schema:1,kind:'native-first-leader-public-case',case32:terms.case32,network:'mainnet',direction:'LtcForWow',
  campaign32:hash(43),allocationDigest32:hash(44),clientSourceCommit40:'a'.repeat(40),source:{producer:'owned source'},descriptor:{producer:'owned descriptor'},
  offer:{eventId32:hash(42),digest32:hash(45),validUntil:String(Math.floor(Date.now()/1000)+600)},proposal,
  discoveryRecipient33:'02'+'ab'.repeat(32),relayUrls:terms.relays,publication:{eventId32:hash(42),outcome:'submitted',relayAcknowledgements:1},
  financialAuthority:false,stockReceiptVerified:false};
 const emit=()=>{for(const listener of listeners)listener({...actual.view});};
 const update=(patch:Partial<NativeSwapSessionView>)=>{Object.assign(actual.view,patch,{revision:actual.view.revision+1});emit();};
 let exports=0,hold:Promise<void>|undefined;
 Object.assign(actual.manager,{view:()=>({...actual.view}),subscribe(listener:(view:NativeSwapSessionView)=>void){listeners.add(listener);return()=>listeners.delete(listener);},
  async publicStockCase(){assert.equal(arguments.length,0);exports++;update({busy:true});const revision=actual.view.revision;
   try{if(hold)await hold;if(actual.view.revision!==revision)throw Error('The owned read changed.');return value;}
   finally{update({busy:false});}
  }});
 return {...actual,value,update,get exports(){return exports;},hold(){let release!:()=>void;hold=new Promise<void>(resolve=>{release=resolve;});return release;}};
}
async function unlockPublicOffer(actual:ReturnType<typeof publicPresentation>){
 actual.update({firstMaker:{...actual.view.firstMaker!,availability:{state:'needs-full-unlock'}}});await flush();
 click(byTestId(root,'native-maker-unlock')!);await flush();assert(byTestId(root,'native-full-unlock'));
}
function renderedPublicJson(){const area=byTestId(root,'native-public-offer-json');return area?.getAttribute('value')??(area as unknown as {value?:string}|null)?.value;}
function clipboard(writeText:(text:string)=>Promise<void>){
 const original=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard:{writeText}}});
 return()=>{if(original)Object.defineProperty(globalThis,'navigator',original);else Reflect.deleteProperty(globalThis,'navigator');};
}
test('public offer control exports with no arguments and renders the entire producer value at its completed revision',async()=>{
 const actual=publicPresentation();show({...base(),manager:actual.manager});await flush();
 assert.equal(actual.exports,0);assert.equal(renderedPublicJson(),undefined);
 click(byTestId(root,'native-public-offer-show')!);await flush();
 assert.equal(actual.exports,1);assert.deepEqual(JSON.parse(renderedPublicJson()!),actual.value);
 const area=byTestId(root,'native-public-offer-json')!;assert(area.hasAttribute('readonly')||area.hasAttribute('readOnly')||(area as unknown as {readOnly?:boolean}).readOnly===true);
 assert.equal(JSON.parse(renderedPublicJson()!).financialAuthority,false);assert.equal(JSON.parse(renderedPublicJson()!).stockReceiptVerified,false);
 assert(!root.textContent.includes('Public offer details copied.'));
 assert.equal(byTestId(root,'native-swap-route')!.getAttribute('data-native-swap-revision'),String(actual.view.revision));
});
test('public export is unavailable for ordinary, unpublished, busy, suspended, closed and unready sessions',async()=>{
 const changes:Partial<NativeSwapSessionView>[]=[{firstMaker:null},{firstMaker:{...publicPresentation().view.firstMaker!,active:false}},
  {maker:{...publicPresentation().view.maker!,phase:'offer-prepared'}},{busy:true},{maker:{...publicPresentation().view.maker!,busy:true}},
  {maker:{...publicPresentation().view.maker!,foregroundSuspended:true}},{closed:true},{notice:'outcome-unknown'},
  {firstMaker:{...publicPresentation().view.firstMaker!,availability:{state:'needs-full-unlock'}}}];
 for(const patch of changes){
  const actual=publicPresentation();show({...base(),manager:actual.manager});await flush();const detached=byTestId(root,'native-public-offer-show')!;
  actual.update(patch);await flush();assert.equal(byTestId(root,'native-public-offer-show'),null);click(detached);await flush();assert.equal(actual.exports,0);
 }
});
test('late public export results are discarded after owner replacement, navigation, unlock, suspension, close and unmount',async()=>{
 for(const change of ['owner','scope','navigate','navigate-back','unlock','suspend','close','unmount','remount'] as const){
  const actual=publicPresentation(),release=actual.hold(),props={...base(),manager:actual.manager};show(props);await flush();
  click(byTestId(root,'native-public-offer-show')!);await flush();assert.equal(actual.exports,1);
  if(change==='owner')show({...props,manager:publicPresentation().manager});
  if(change==='scope')show({...props,draftScope:{...props.draftScope!,fingerprint:'replacement-wallet'}});
  if(change==='navigate'||change==='navigate-back')click(buttonsByText(root,/^Browse$/)[0]!);
  if(change==='navigate-back'){await flush();click(buttonsByText(root,/^My offers$/)[0]!);}
  if(change==='unlock')await unlockPublicOffer(actual);
  if(change==='suspend')actual.update({maker:{...actual.view.maker!,foregroundSuspended:true}});
  if(change==='close')actual.update({closed:true});
  if(change==='unmount'||change==='remount')render(null,root as unknown as Element);
  if(change==='remount')show(props);
  await flush();release();await flush();assert.equal(renderedPublicJson(),undefined,change);
  render(null,root as unknown as Element);await router.navigate('swap/native/my-offers');
 }
});
test('a revision invalidation rejected by the owned export never prepares public output',async()=>{
 const actual=publicPresentation(),release=actual.hold();show({...base(),manager:actual.manager});await flush();
 click(byTestId(root,'native-public-offer-show')!);await flush();actual.update({});release();await flush();
 assert.equal(renderedPublicJson(),undefined);assert.match(root.textContent,/Public offer details are unavailable/);
});
test('prepared output disappears when its revision, case, scope, phase, foreground or owner changes',async()=>{
 for(const kind of ['revision','case','scope','phase','suspend','close','owner','navigate','unlock'] as const){
  const actual=publicPresentation(),props={...base(),manager:actual.manager};show(props);await flush();click(byTestId(root,'native-public-offer-show')!);await flush();assert(renderedPublicJson());
  if(kind==='revision')actual.update({});
  if(kind==='case')actual.update({firstMaker:{...actual.view.firstMaker!,terms:{...actual.view.firstMaker!.terms,case32:hash(55)}}});
  if(kind==='scope')actual.update({scopeKey:'replacement-scope'});
  if(kind==='phase')actual.update({maker:{...actual.view.maker!,phase:'ack-prepared'}});
  if(kind==='suspend')actual.update({maker:{...actual.view.maker!,foregroundSuspended:true}});
  if(kind==='close')actual.update({closed:true});
  if(kind==='owner')show({...props,manager:publicPresentation().manager});
  if(kind==='navigate')click(buttonsByText(root,/^Browse$/)[0]!);
  if(kind==='unlock')await unlockPublicOffer(actual);
  await flush();assert.equal(renderedPublicJson(),undefined,kind);
  render(null,root as unknown as Element);await router.navigate('swap/native/my-offers');
 }
});
test('public output expires on its own timer and an expired export is discarded',async()=>{
 const actual=publicPresentation(),original=Date.now;let now=original();
 Date.now=()=>now;
 try{
  actual.value.offer.validUntil=String(Math.floor(now/1000)+1);show({...base(),manager:actual.manager});await flush();click(byTestId(root,'native-public-offer-show')!);await flush();assert(renderedPublicJson());
  now+=1001;await act(()=>new Promise(resolve=>setTimeout(resolve,1010)));assert.equal(renderedPublicJson(),undefined);
  click(byTestId(root,'native-public-offer-show')!);await flush();assert.equal(renderedPublicJson(),undefined);
 }finally{Date.now=original;}
});
test('a public export that expires while pending never exposes JSON',async()=>{
 const actual=publicPresentation(),release=actual.hold(),original=Date.now;let now=original();Date.now=()=>now;
 try{
  actual.value.offer.validUntil=String(Math.floor(now/1000)+1);show({...base(),manager:actual.manager});await flush();
  click(byTestId(root,'native-public-offer-show')!);await flush();now+=1001;release();await flush();assert.equal(renderedPublicJson(),undefined);
 }finally{Date.now=original;}
});
test('copy enters the shared clipboard on the original gesture and reports success only after resolution',async()=>{
 const actual=publicPresentation();let inClick=false,copied:string|undefined,resolve!:()=>void;
 const restoreClipboard=clipboard(text=>{assert(inClick);copied=text;return new Promise<void>(done=>{resolve=done;});});
 try{
  show({...base(),manager:actual.manager});await flush();click(byTestId(root,'native-public-offer-show')!);await flush();
  inClick=true;click(byTestId(root,'native-public-offer-copy')!);inClick=false;
  assert.equal(copied,renderedPublicJson());await flush();assert(!root.textContent.includes('Public offer details copied.'));
  resolve();await flush();assert(root.textContent.includes('Public offer details copied.'));
 }finally{restoreClipboard();}
});
test('clipboard failure retains manual read-only JSON without claiming success',async()=>{
 const restoreClipboard=clipboard(async()=>{throw Error('Synthetic clipboard denial');});
 try{
  const actual=publicPresentation();show({...base(),manager:actual.manager});await flush();click(byTestId(root,'native-public-offer-show')!);await flush();const original=renderedPublicJson();
  click(byTestId(root,'native-public-offer-copy')!);await flush();assert.equal(renderedPublicJson(),original);
  assert.match(root.textContent,/copy the read-only public offer details manually/);assert(!root.textContent.includes('Public offer details copied.'));
 }finally{restoreClipboard();}
});
test('stale copy clicks and late clipboard completion cannot claim or copy a changed public offer',async()=>{
 for(const kind of ['revision','owner','navigate','unlock','suspend','close','unmount'] as const){
  let writes=0,resolve!:()=>void;const restoreClipboard=clipboard(async()=>{writes++;await new Promise<void>(done=>{resolve=done;});});
  try{
   const actual=publicPresentation(),props={...base(),manager:actual.manager};show(props);await flush();click(byTestId(root,'native-public-offer-show')!);await flush();
   const old=byTestId(root,'native-public-offer-copy')!;click(old);await flush();assert.equal(writes,1);
   if(kind==='revision')actual.update({});
   if(kind==='owner')show({...props,manager:publicPresentation().manager});
   if(kind==='navigate')click(buttonsByText(root,/^Browse$/)[0]!);
   if(kind==='unlock')await unlockPublicOffer(actual);
   if(kind==='suspend')actual.update({maker:{...actual.view.maker!,foregroundSuspended:true}});
   if(kind==='close')actual.update({closed:true});
   if(kind==='unmount')render(null,root as unknown as Element);
   await flush();click(old);resolve();await flush();assert.equal(writes,1,kind);assert(!root.textContent.includes('Public offer details copied.'));
  }finally{restoreClipboard();render(null,root as unknown as Element);await router.navigate('swap/native/my-offers');}
 }
});

test('follower completion presents verified receipt without a stale pending warning',async()=>{
 await router.navigate('swap/native/browse');const actual=presentation();Object.assign(actual.view,{maker:null,takerAvailability:'available',taker:{phase:'completed',busy:false,listening:false,foregroundSuspended:false,acks:[],accepts:[],messages:[],deliveries:[],backupFile:{phase:'verified',platform:'browser'},backupVersion:'signed',signedDeposit:null,depositOutcome:'submitted',economic:{effect:{kind:'claim',localId:hash(30),outcome:'submitted'}},claimCredit:{state:'verified',transaction32:hash(30),receivedAtoms:'100000000',feeAtoms:'100',confirmations:6,minimumConfirmations:6,chainTrust:'selected-backend-node',chainworkVerified:false,financialAuthority:false}}});
 show({...base(),manager:actual.manager,availability:{state:'ready'},takerAuthoringAvailable:true});await flush();
 assert.match(root.textContent,/LTC received/);assert.match(root.textContent,/Confirmation data comes from the selected backend/);assert(!root.textContent.includes('Verify confirmation before treating the trade as complete.'));
});

test('funded forward follower recovery remains actionable when new taker authoring is closed',async()=>{
 await router.navigate('swap/native/browse');const actual=presentation();Object.assign(actual.view,{maker:null,takerAvailability:'available',taker:{phase:'claim-submitted',busy:false,listening:false,foregroundSuspended:false,acks:[],accepts:[],messages:[],deliveries:[],backupFile:{phase:'verified',platform:'browser'},backupVersion:'signed',signedDeposit:{operation32:hash(1),txid32:hash(2),feeAtoms:'1'},depositOutcome:'submitted',economic:null,claimCredit:null}});
 Object.assign(actual.manager,{requestTaker:async(action:string)=>{actual.calls.push(action);}});
 show({...base(),manager:actual.manager,availability:{state:'ready'},takerAuthoringAvailable:false});await flush();
 const check=byTestId(root,'native-taker-observe-claim-credit')!;assert.ok(check);assert.equal(isDisabled(check),false);click(check);await flush();assert.ok(actual.calls.includes('observe-claim-credit'));
});
test('a signed deposit cannot be broadcast when new taker funding is closed',async()=>{
 await router.navigate('swap/native/browse');const actual=presentation();Object.assign(actual.view,{maker:null,takerAvailability:'available',taker:{phase:'deposit-signed',busy:false,listening:false,foregroundSuspended:false,acks:[],accepts:[],messages:[],deliveries:[],backupFile:{phase:'verified',platform:'browser'},backupVersion:'signed',signedDeposit:{operation32:hash(1),txid32:hash(2),feeAtoms:'1'},depositOutcome:'none',economic:null,claimCredit:null}});
 Object.assign(actual.manager,{requestTaker:async(action:string)=>{actual.calls.push(action);}});
 show({...base(),manager:actual.manager,availability:{state:'ready'},takerAuthoringAvailable:false});await flush();
 const send=byTestId(root,'native-taker-broadcast-deposit')!;assert.ok(send);assert.equal(isDisabled(send),true);click(send);await flush();assert.ok(!actual.calls.includes('broadcast-deposit'));
});

test('view and direction choices show their current state and preserve explicit navigation',async()=>{
 let patches=0;show({...base(),onDraftPatch:()=>{patches++;}});await flush();
 const my=buttonsByText(root,/^My offers$/)[0]!,browse=buttonsByText(root,/^Browse$/)[0]!;
 assert.equal(my.getAttribute('aria-current'),'page');assert.equal(browse.getAttribute('aria-current'),null);
 assert.equal(byTestId(root,'native-pair-utxo')!.getAttribute('aria-label'),'You pay');
 const reverse = byTestId(root,'native-direction-pay-privacy')!;
 assert.equal(reverse.getAttribute('aria-label'),'Reverse trade direction');
 // The direction is part of the persisted draft, so choosing it patches the draft.
 click(reverse);await flush();assert.equal(patches,1);
 show({...base(),draft:{...base().draft,pay:'utxo'},onDraftPatch:()=>{patches++;}});await flush();
 click(buttonsByText(root,/^Browse$/)[0]!);await flush();assert.equal(buttonsByText(root,/^Browse$/)[0]!.getAttribute('aria-current'),'page');
 assert.equal(byTestId(root,'native-pair-utxo')!.getAttribute('aria-label'),'You pay');
 const relays=byTestId(root,'reverse-browse-relays')!;assert.ok(relays);assert.match(root.textContent,/Offer relays/);assert.equal(patches,1);
});

test('cold popup and grace-unlocked saved views guide without reading a catalog',async()=>{
 for(const availability of ['needs-persistent-window','needs-full-unlock'] as const){
  await router.navigate('swap/native/saved');let reads=0;show({...base(),availability:{state:availability},recoveryOpeningReason:availability==='needs-full-unlock'?'full-unlock':'persistent-window',onLoadRecoveries:async()=>{reads++;}});await flush();
  const refresh=byTestId(root,'native-recovery-refresh')!;assert.ok(isDisabled(refresh));click(refresh);await flush();assert.equal(reads,0);
  assert.match(root.textContent,availability==='needs-full-unlock'?/full wallet unlock/i:/persistent wallet surface/i);
 }
});


test('public draft suggestions load once per view scope and are retired before Saved', async () => {
 const signals:AbortSignal[]=[];
 const props={...base(),onLoadDefaults:async(signal:AbortSignal)=>{signals.push(signal);}};
 show(props);await flush();assert.equal(signals.length,1);assert(!signals[0]!.aborted);
 show({...props,draft:{...props.draft,sendLtc:'0.5'}});await flush();assert.equal(signals.length,1);
 click(buttonsByText(root,/^Saved swaps$/)[0]!);await flush();assert(signals[0]!.aborted);assert.equal(signals.length,1);
 render(null,root as unknown as Element);show(props);await flush();assert.equal(signals.length,1);
});

test('an active trade replaces the pair and direction selectors with its fixed terms',async()=>{
 await router.navigate('swap/native/browse');const actual=presentation();
 Object.assign(actual.view,{maker:null,takerAvailability:'available',takerTerms:{digest32:hash(9),payPrivacyAtoms:'22000000000',receiveUtxoAtoms:'220000',offerValidUntil:null,fundingDeadline:null},
  taker:{phase:'awaiting-accept',busy:false,listening:true,foregroundSuspended:false,tradeDeadline:null,acks:[],accepts:[],messages:[],deliveries:[],backupFile:{phase:'not-prepared',platform:null},backupVersion:'none',signedDeposit:null,depositOutcome:'none',economic:null,claimCredit:null,lockWait:null}});
 Object.assign(actual.manager,{pair:nativePairFromAssets('ltc','wow')});
 show({...base(),draft:{...draft(),pair:'btc-xmr',pay:'utxo'},manager:actual.manager,availability:{state:'ready'}});await flush();
 assert.equal(byTestId(root,'native-follower-panel')!.getAttribute('data-native-pair'),'ltc-wow');
 assert.equal(byTestId(root,'native-pair-utxo'),null);assert.equal(byTestId(root,'native-direction-pay-utxo'),null);
 assert.match(byTestId(root,'native-trade-summary')!.textContent,/^You pay 0\.22 WOW · You receive 0\.0022 LTC$/);
});
test('the offer form shows each minimum and blocks review while a total is at or below it',async()=>{
 const ready={...base(),availability:{state:'ready' as const}};
 let starts=0;show({...ready,onInitialize:async()=>{starts++;}});await flush();
 assert.equal(byTestId(root,'native-draft-sendLtc-minimum')!.textContent,'Minimum: more than 0.001 LTC (100,000 sats)');
 assert.equal(byTestId(root,'native-draft-receiveWow-minimum')!.textContent,'Minimum: more than 0.001 WOW');
 assert.match(byTestId(root,'native-draft-peer-minimum')!.textContent,/more than 0\.01 LTC.*more than 1 WOW/);
 assert.equal(byTestId(root,'native-draft-sendLtc-refused'),null);assert.ok(!isDisabled(byTestId(root,'native-maker-initialize')!));
 // The tester report: 100 WOW at 21 sats each asks for 0.000021 LTC in total.
 show({...ready,draft:{...draft(),sendLtc:'0.000021',receiveWow:'100'},onInitialize:async()=>{starts++;}});await flush();
 const refused=byTestId(root,'native-draft-sendLtc-refused')!;
 assert.equal(refused.getAttribute('data-side'),'utxo');
 assert.match(refused.textContent,/The LTC amount is too small\..*The smallest LTC amount for this version is 0\.00100001 LTC \(100,001 sats\)\./);
 assert.equal(byTestId(root,'native-draft-receiveWow-refused'),null);
 assert.match(byTestId(root,'native-draft-rate')!.textContent,/1 WOW = 21 sats/);
 assert.ok(isDisabled(byTestId(root,'native-maker-initialize')!));click(byTestId(root,'native-maker-initialize')!);await flush();assert.equal(starts,0);
 assert.ok(byTestId(root,'native-draft-amounts-needed'));
 // Exactly the minimum is still refused: the stock check is strict.
 show({...ready,draft:{...draft(),sendLtc:'0.001'}});await flush();assert.ok(byTestId(root,'native-draft-sendLtc-refused'));
 show({...ready,draft:{...draft(),sendLtc:'0.00100001'}});await flush();assert.equal(byTestId(root,'native-draft-sendLtc-refused'),null);
 show({...ready,draft:{...draft(),pair:'btc-xmr',receiveWow:'0.0005'}});await flush();
 assert.equal(byTestId(root,'native-draft-sendLtc-minimum')!.textContent,'Minimum: more than 0.001 BTC (100,000 sats)');
 assert.match(byTestId(root,'native-draft-receiveWow-refused')!.textContent,/The XMR amount is too small\./);
});
test('the pay-privacy offer form cannot start with a missing or too-small total',async()=>{
 let starts=0;const ready={...base(),availability:{state:'ready' as const},reverseMakerAvailable:true,walletExpiryMs:Date.now()+24*3600000,onInitializeReverse:async()=>{starts++;}};
 show({...ready,draft:{...draft(),pay:'privacy' as const,sendLtc:'0.0002'}});await flush();
 assert.match(byTestId(root,'native-draft-sendLtc-refused')!.textContent,/The LTC amount is too small\./);
 assert.ok(isDisabled(byTestId(root,'reverse-maker-initialize')!));click(byTestId(root,'reverse-maker-initialize')!);await flush();assert.equal(starts,0);
 assert.match(byTestId(root,'reverse-maker-amounts-needed')!.textContent,/Fix the amount marked above/);
 show({...ready,draft:{...draft(),pay:'privacy' as const,sendLtc:''}});await flush();
 assert.match(byTestId(root,'reverse-maker-amounts-needed')!.textContent,/Enter both amounts/);assert.ok(isDisabled(byTestId(root,'reverse-maker-initialize')!));
 show({...ready,draft:{...draft(),pay:'privacy' as const}});await flush();
 assert.equal(byTestId(root,'reverse-maker-amounts-needed'),null);assert.ok(!isDisabled(byTestId(root,'reverse-maker-initialize')!));
 assert.match(byTestId(root,'native-draft-peer-minimum')!.textContent,/more than 1 WOW/);
 show({...ready,draft:{...draft(),pay:'privacy' as const,sendLtc:'0.01000001',receiveWow:'1.00000000001'}});await flush();
 assert.equal(byTestId(root,'native-draft-peer-minimum'),null);
});

test('paired browser hands the selected second offer to the regular Desktop taker without dispatching a bid',async()=>{
 const {nextLinkedOffer,selectLinkedOffer}=await import('../linked-basicswap-offer');
 const previous=Object.getOwnPropertyDescriptor(globalThis,'chrome');
 Object.defineProperty(globalThis,'chrome',{configurable:true,value:{runtime:{id:'smirk-desktop'}}});
 try{
  await router.navigate('swap/native/browse');
  const owner=presentation(crypto.randomUUID()), props=base(), accepted:string[]=[];
  const offer=(n:number)=>({digest32:hash(n),eventId32:hash(n+2),offerId28:hash(n+4).slice(8),sender33:'02'+hash(n+5),
    validUntil:String(Math.floor(Date.now()/1000)+600),proposal:{coin_from:'3',coin_to:'9',amount_from:'100000',
      amount_to:String(11000000000+n),min_bid_amount:'100000',fee_from:'1000',fee_to:'10000',lock_type:'2',lock_value:'7200'}});
  const pair=nativePairFromAssets('ltc','wow');
  Object.assign(owner.manager,{pair,takeOffer:async(digest:string)=>{accepted.push(digest);}});
  Object.assign(owner.view,{maker:null,takerAvailability:'available',offers:[offer(1),offer(2)],relays:props.draft.relays});
  show({...props,manager:owner.manager,takerAuthoringAvailable:true,draft:{...props.draft,pay:'privacy'}});
  await flush();
  const second=nextLinkedOffer(offer(1).digest32);
  assert.equal(JSON.parse(second).digest,offer(2).digest32);
  act(()=>selectLinkedOffer(second));await flush();
  assert.equal(byTestId(root,'native-taker-offer')!.getAttribute('data-native-offer-digest'),offer(2).digest32);
  assert.deepEqual(accepted,[]);
  click(byTestId(root,'native-taker-select')!);await flush();
  assert.deepEqual(accepted,[offer(2).digest32]);
 }finally{if(previous)Object.defineProperty(globalThis,'chrome',previous);else Reflect.deleteProperty(globalThis,'chrome');}
});

test('a forward maker can review a longer unlock before reviewing the offer', async () => {
 let starts = 0;
 const ready = {...base(), availability: {state: 'ready' as const}, takerAuthoringAvailable: true,
  onExtendUnlock: async () => {}, onInitialize: async () => { starts++; }};
 show({...ready, walletExpiryMs: Date.now() + 60_000});
 await flush();
 assert.ok(isDisabled(byTestId(root, 'native-maker-initialize')!));
 click(byTestId(root, 'native-maker-extend-unlock')!);
 await flush();
 assert.ok(byTestId(root, 'native-full-unlock'));
 assert.equal(starts, 0);
});

test('checking available funds is explicit and cannot start or reserve an offer',async()=>{
 const calls:string[]=[];
 show({...base(),availability:{state:'ready'},checkFunding:async(asset,signal)=>{
   assert.equal(signal.aborted,false);calls.push(asset);return 200000n;
 },onInitialize:async()=>{calls.push('initialized');}});
 await flush();
 assert.deepEqual(calls,[]);
 const button=byTestId(root,'native-funding-check');
 assert.ok(button);
 click(button);await flush();
 assert.deepEqual(calls,['ltc']);
 const info=byTestId(root,'native-funding-preview')!.textContent;
 assert.match(info,/0\.002 LTC/);
 assert.match(info,/network fee/);
});

test('the offer check explains a balance below the peer minimum without requiring an amount',async()=>{
 const props=base();
 show({...props,availability:{state:'ready'},draft:{...props.draft,pair:'btc-xmr',sendLtc:''},
   checkFunding:async()=>12345n});
 await flush();
 click(byTestId(root,'native-funding-check')!);await flush();
 assert.match(byTestId(root,'native-funding-preview')!.textContent,/more than 0\.001 BTC plus the network fee/);
});

test('changing the pair cancels the old availability preview',async()=>{
 let signal:AbortSignal|undefined;
 const props={...base(),availability:{state:'ready' as const},
  checkFunding:async(_asset:'btc'|'ltc',pending:AbortSignal)=>{
    signal=pending;
    return new Promise<bigint>(resolve=>pending.addEventListener('abort',()=>resolve(1n)));
  }};
 show(props);await flush();
 click(byTestId(root,'native-funding-check')!);await flush();
 assert.ok(signal && !signal.aborted);
 show({...props,draft:{...props.draft,pair:'btc-xmr'}});await flush();
 assert.ok(signal.aborted);
 assert.doesNotMatch(root.textContent,/Includes unconfirmed funds/);
});
