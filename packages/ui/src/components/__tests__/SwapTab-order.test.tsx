import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, options, render as renderDom } from 'preact';
import { installMiniDom, miniDocument, byTestId, click } from './mini-dom';
import { render } from 'preact-render-to-string';
import { InMemoryStorage, RouteController, SessionStateStore } from '@smirk/core';
import { StateProvider } from '../../state/hooks';
import { SwapTab, swapProviderCards, type ProviderHandlers } from '../SwapTab';

const noop = async () => { throw new Error('not in this test'); };
const handlers = (over: Partial<ProviderHandlers> = {}): ProviderHandlers => ({
  fromAssets: [], toAssets: [], onQuote: noop, onConfirm: noop, ...over,
});

test('missing configuration and unfinished routes never become swap choices', () => {
  const cards = swapProviderCards(undefined, undefined);
  assert.ok(!cards.some(c => c.id === 'trocador'), 'Trocador needs configured wallet pairs');
  assert.ok(!cards.some(c => c.id === 'thorchain'), 'THORChain needs a configured route');
  assert.ok(!cards.some(c => c.id === 'p2p_nostr'), 'peer entry needs an admitted handler');
  assert.ok(cards.every(c => c.status === 'active'));
});

test('retired provider is absent even if a consumer still supplies live handlers', () => {
  const cards = swapProviderCards(undefined, handlers({ fromAssets: ['wow'], toAssets: ['btc'] }));
  assert.ok(!cards.some(c => c.id === 'nonlogs'));
});

test('configured Trocador and THORChain become provider choices', () => {
  const cards = swapProviderCards(handlers({ fromAssets: ['btc'], toAssets: ['ltc'] }), undefined, false, false, true);
  assert.ok(cards.some(c => c.id === 'trocador'));
  assert.ok(cards.some(c => c.id === 'thorchain' && c.status === 'active'));
  assert.ok(cards.every(c => c.status === 'active' && !c.badge));
  for (const unavailable of [handlers(), handlers({ offered: false, fromAssets: ['btc'], toAssets: ['ltc'] }), handlers({ fromAssets: ['btc'], toAssets: ['btc'] })]) {
    assert.ok(!swapProviderCards(unavailable, undefined).some(c => c.id === 'thorchain'));
  }
});

test('native discovery remains generic and installed local adapter remains separately available', () => {
  for (const [local, native] of [[false, true], [true, false], [true, true]] as const) {
    const cards = swapProviderCards(undefined, undefined, local, native);
    assert.equal(cards.find(c => c.id === 'p2p_nostr')?.name, 'Peer-to-peer');
    assert.equal(cards.some(c => c.id === 'native_atomic'), local && native);
  }
});

test('chooser contains no branded link-outs or unfinished choices and contacts no third party', () => {
  const store = new SessionStateStore(new InMemoryStorage());
  let checks = 0;
  try {
    const html = render(h(StateProvider, { store, router: new RouteController(store), children: h(SwapTab, {
      fromAssets: [], toAssets: [], resolveBalance: () => null, parseAmount: () => null,
      onTrocadorQuote: noop, onTrocadorConfirm: noop, onOpenSend() {},
      onOpenPeerToPeer: async () => {},
      thorchain: handlers({ discovery: { scope: 'wallet', disclosure: 'This checks the public gateway.',
        async check() { checks++; return { fromAssets: [], toAssets: [], chains: [] }; } } }),
      nonlogs: handlers({ fromAssets: ['wow'], toAssets: ['btc'] }),
    }) }));
    assert.match(html, /data-testid="swap-provider-p2p_nostr"/);
    assert.match(html, /data-testid="swap-provider-thorchain"/);
    assert.doesNotMatch(html, /data-testid="swap-check-thorchain"/);
    assert.doesNotMatch(html, /data-testid="swap-provider-(trocador|nonlogs|serai|native_atomic)"/);
    assert.doesNotMatch(html, /NonLogs|CEXSwap|BasicSwap|coming soon|In development|neroswap\.com/i);
    assert.equal(checks, 0);
  } finally { store.destroy(); }
});

test('peer entry requires an explicit click, coalesces duplicate clicks and retires detached callbacks',async()=>{
 const restore=installMiniDom(),root=miniDocument.createElement('div'),store=new SessionStateStore(new InMemoryStorage()),router=new RouteController(store);
 let calls=0,finish!:()=>void;const pending=new Promise<void>(resolve=>{finish=resolve;});
 try{
  renderDom(h(StateProvider,{store,router,children:h(SwapTab,{fromAssets:[],toAssets:[],resolveBalance:()=>null,parseAmount:()=>null,onTrocadorQuote:noop,onTrocadorConfirm:noop,onOpenSend:()=>{},onOpenPeerToPeer:()=>{calls++;return pending;}})}),root as unknown as Element);
  assert.equal(calls,0);const entry=byTestId(root,'swap-provider-p2p_nostr')!;assert.ok(entry);click(entry);click(entry);await new Promise(resolve=>setTimeout(resolve,0));assert.equal(calls,1);
  finish();await new Promise(resolve=>setTimeout(resolve,0));renderDom(null,root as unknown as Element);click(entry);await new Promise(resolve=>setTimeout(resolve,0));assert.equal(calls,1);
 }finally{renderDom(null,root as unknown as Element);store.destroy();restore();}
});

test('native and local peer routes remain reachable when both handlers are installed', async () => {
  const restore = installMiniDom(), root = miniDocument.createElement('div');
  const store = new SessionStateStore(new InMemoryStorage()), router = new RouteController(store);
  const effects = options as { requestAnimationFrame?: ((fn: () => void) => void) | undefined };
  const previousRaf = effects.requestAnimationFrame;
  effects.requestAnimationFrame = fn => { setImmediate(fn); };
  let nativeCalls = 0, localCalls = 0;
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise<void>(r => setImmediate(r)); };
  try {
    renderDom(h(StateProvider, { store, router, children: h(SwapTab, {
      fromAssets: [], toAssets: [], resolveBalance: () => null, parseAmount: () => null,
      onTrocadorQuote: noop, onTrocadorConfirm: noop, onOpenSend() {},
      onOpenPeerToPeer: async () => { nativeCalls++; },
      localSwaps: { open: async () => { localCalls++; throw new Error('Synthetic case unavailable'); }, command: noop, refresh: noop },
    }) }), root as unknown as Element);
    await settle();
    click(byTestId(root, 'swap-provider-p2p_nostr')!); await settle();
    assert.equal(nativeCalls, 1); assert.equal(localCalls, 0);
    click(byTestId(root, 'swap-provider-native_atomic')!); await settle();
    assert.equal(localCalls, 1);
    assert.ok(byTestId(root, 'local-swap-control'));
    assert.doesNotMatch(root.textContent, /BasicSwap|NonLogs|CEXSwap/i);
  } finally {
    renderDom(null, root as unknown as Element); await settle();
    effects.requestAnimationFrame = previousRaf; store.destroy(); restore();
  }
});

test('saved-only native access is labeled as recovery instead of a new peer swap', () => {
  const saved = swapProviderCards(undefined, undefined, false, true, false, true).find(c => c.id === 'p2p_nostr');
  assert.ok(saved);
  assert.match(saved.name, /find saved/i);
  assert.match(saved.blurb, /status|recovery/i);
  assert.doesNotMatch(saved.blurb, /browse|new trade/i);
});
