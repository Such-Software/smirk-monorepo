import { beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { InMemoryStorage, RouteController, SessionStateStore } from '@smirk/core';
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
function presentation(scope = 'original'): { manager: NativeSwapSession; calls: string[]; view: NativeSwapSessionView } {
 const calls: string[] = [], view: NativeSwapSessionView = { scopeKey: scope, revision: 1, closed: false, busy: false, backendLabel: 'Selected backend', backendIdentity32: hash(3), availability: { state: 'ready' }, settlementPreparation:'unavailable',settlementActions:[],backupFile:{phase:'unavailable',platform:null}, taker:null,followerRecovery:null,takerAvailability:'unavailable',offers:[],offerScan:'idle', maker: { phase: 'local', busy: false, listening: false, foregroundSuspended: false, offerEvent: null, connects: [], bids: [], recoveryReplies: [], deliveries: [], recoveryCatalogEnrolled: false, settlementStoreEnrolled: false }, settlement: { state: 'unavailable', reason: 'not-prepared' }, recoveries: { state: 'not-loaded' }, relays: [], proposal: null, notice: null };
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
test('detached action cannot operate on a replaced parent manager', async () => {
 const first = presentation('first'), second = presentation('second');
 show({ ...base(), manager: first.manager, availability: { state: 'ready' } }); await flush(); const old = byTestId(root, 'native-maker-prepare-offer')!;
 show({ ...base(), manager: second.manager, availability: { state: 'ready' } }); await flush(); click(old); await flush();
 assert.ok(!first.calls.includes('prepare')); assert.ok(!second.calls.includes('prepare'));
});
test('Browse states unavailable without discovery; Saved loads only on explicit request', async () => {
 let loads = 0; const props = { ...base(), onLoadRecoveries: async () => { loads++; } }; show(props); await flush();
 click(buttonsByText(root, /^Browse$/)[0]!); await flush(); assert.match(root.textContent, /Taker browsing is unavailable/); assert.equal(loads, 0);
 click(buttonsByText(root, /^Saved swaps$/)[0]!); await flush(); assert.equal(loads, 0); click(byTestId(root, 'native-recovery-refresh')!); await flush(); assert.equal(loads, 1);
 assert.ok(!root.textContent.includes('No recovery records were found'));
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
test('Saved opens only the explicitly selected file and cancels pending custody acquisition on route exit',async()=>{
 await router.navigate('swap/native/saved');const selected=new File([new Uint8Array(40)],'synthetic-recovery.bin');let signal:AbortSignal|undefined,opens=0;
 show({...base(),availability:{state:'ready'},followerRecoveryAvailable:true,onOpenFollowerRecovery:async(file,cancel)=>{assert.equal(file,selected);signal=cancel;opens++;}});await flush();
 assert.equal(opens,0);const file=byTestId(root,'native-saved-open')!;assert(!isDisabled(file));Object.assign(file,{files:[selected]});
 for(const listener of file.listeners.get('change')??[])listener.call(file,{type:'change',currentTarget:file,target:file,defaultPrevented:false,preventDefault(){},stopPropagation(){}});
 await flush();assert.equal(opens,1);assert(signal&&!signal.aborted);click(buttonsByText(root,/^Browse$/)[0]!);await flush();assert(signal.aborted);
});
test('Saved recovery cannot use an old wallet action after manager replacement',async()=>{
 await router.navigate('swap/native/saved');const first=presentation('first'),second=presentation('second');
 const recovery={closed:false,busy:false,foregroundSuspended:false,phase:'restored',metadata:{signedDeposit:{transaction32:hash(50)}},effect:null,messages:[],listening:false};
 Object.assign(first.view,{maker:null,followerRecovery:recovery});Object.assign(second.view,{maker:null,followerRecovery:recovery});
 Object.assign(first.manager,{requestFollowerRecovery(){first.calls.push('claim');}});Object.assign(second.manager,{requestFollowerRecovery(){second.calls.push('claim');}});
 show({...base(),manager:first.manager,availability:{state:'ready'},followerRecoveryAvailable:true});await flush();const old=byTestId(root,'native-saved-dispatch-claim')!;assert(old);
 show({...base(),manager:second.manager,availability:{state:'ready'},followerRecoveryAvailable:true});await flush();click(old);await flush();assert(!first.calls.includes('claim'));assert(!second.calls.includes('claim'));
});
