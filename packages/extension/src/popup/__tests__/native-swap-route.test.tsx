import { beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { InMemoryStorage, RouteController, SessionStateStore } from '@smirk/core';
import { StateProvider } from '@smirk/ui';
import { NativeSwapRoute, type NativeSwapRouteProps } from '../routes/native-swap';
import type { NativeSwapSession, NativeSwapSessionView } from '../native-swap-session';
import { emptyNativeSwapDraft, nativeSwapProposal } from '../native-swap-intent';
import { installMiniDom, miniDocument, byTestId, click, isDisabled, buttonsByText, type MiniElement } from '../../../../ui/src/components/__tests__/mini-dom';
const flush = () => new Promise(resolve => setTimeout(resolve, 50));
let root: MiniElement, restore: () => void, store: SessionStateStore, router: RouteController;
const hash = (n: number) => n.toString(16).padStart(64, '0');
const draft = () => ({ ...emptyNativeSwapDraft(), sendLtc: '0.002', receiveWow: '0.02', feeLtc: '1', feeWow: '0.0004', relays: ['wss://relay.example.invalid/'] });
const base = (): NativeSwapRouteProps => ({ manager: null, recoveryOpeningAvailable: false, recoveryOpeningReason: 'unavailable', availability: { state: 'unavailable' }, draft: draft(), backendLabel: 'Selected backend', onDraftChange() {}, onInitialize: async () => {}, onFullUnlock: async () => {}, onCancelUnlock() {}, onOpenPersistent: async () => {}, onLoadRecoveries: async () => {} });
const show = (props: NativeSwapRouteProps) => render(h(StateProvider, { store, router, children: h(NativeSwapRoute, props) }), root as unknown as Element);
function presentation(scope = 'original'): { manager: NativeSwapSession; calls: string[]; view: NativeSwapSessionView } {
 const calls: string[] = [], view: NativeSwapSessionView = { scopeKey: scope, revision: 1, closed: false, busy: false, backendLabel: 'Selected backend', backendIdentity32: hash(3), availability: { state: 'ready' }, settlementPreparation:'unavailable',settlementActions:[], maker: { phase: 'local', busy: false, listening: false, foregroundSuspended: false, offerEvent: null, connects: [], bids: [], recoveryReplies: [], deliveries: [], recoveryCatalogEnrolled: false, settlementStoreEnrolled: false }, settlement: { state: 'unavailable', reason: 'not-prepared' }, recoveries: { state: 'not-loaded' }, relays: [], proposal: null, notice: null };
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
