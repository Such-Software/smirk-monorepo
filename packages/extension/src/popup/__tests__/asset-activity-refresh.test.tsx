import './_chrome-stub';
import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { h, options, render } from 'preact';
import { api, chainProviders, invalidateCapabilities, loadCapabilities, InMemoryStorage, RouteController, SessionStateStore, type UnlockedWallet, type BackendCapabilities } from '@smirk/core';
import { StateProvider } from '@smirk/ui';
import { AssetDetailRoute } from '../routes/asset-detail';
import { walletKeystore } from '../singletons';
import { advanceBackendGeneration } from '../backend-generation';
import { createActivityRefresh } from '../asset-activity-refresh';
import type { WalletSession } from '../types';
import { buttonsByText, byTestId, click, installMiniDom, miniDocument } from '../../../../ui/src/components/__tests__/mini-dom';

const tick = async () => { for (let i = 0; i < 6; i++) await new Promise<void>((r) => setImmediate(r)); };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const hooks = options as { requestAnimationFrame?: (callback: () => void) => void };
let previousFrame: typeof hooks.requestAnimationFrame;
let restoreDom: () => void;
let root: ReturnType<typeof miniDocument.createElement>;
let store: SessionStateStore;
let router: RouteController;
let wallet: UnlockedWallet;
let currentWallet: UnlockedWallet | null;
let generation: number;
let oldUrl: string;
let oldToken: string | null;
let session: WalletSession;
let historyCalls: number;
let reads: () => Promise<ReturnType<typeof response>>;
const response = (height: number, txid = 'aa'.repeat(32)) => ({
  data: { transactions: [{ txid, height, total_received: 2_000, total_sent: 0 }] },
});
function show(currentSession: WalletSession | null = session, shownWallet = wallet, onTipClaim?: () => Promise<{ ok: boolean; confirming?: boolean }>) {
  const child = h(AssetDetailRoute, {
    assetId: 'ltc', wallet: shownWallet, session: currentSession,
    onRefresh: async () => {}, onBack() {}, onSend() {}, onReceive() {}, onTip() {}, resolveIcon: () => undefined,
    ...(onTipClaim ? { onTipClaim } : {}),
  });
  render(h(StateProvider, { store, router, children: child }), root as never);
}
function completion(time: number) {
  session = { ...session, refreshedAt: new Date(time) };
  show();
}
beforeEach(() => {
  restoreDom = installMiniDom();
  previousFrame = hooks.requestAnimationFrame;
  hooks.requestAnimationFrame = (callback) => { setImmediate(callback); };
  root = miniDocument.createElement('div');
  store = new SessionStateStore(new InMemoryStorage());
  router = new RouteController(store);
  wallet = { fingerprint: 'public-fixture', addresses: { ltc: 'public-test-address' }, keys: {} } as UnlockedWallet;
  currentWallet = wallet;
  generation = 1;
  oldUrl = api.getBaseUrl();
  oldToken = api.getAccessToken();
  api.setBaseUrl('https://activity.test.invalid/api/v1');
  api.setAccessToken('synthetic-session');
  invalidateCapabilities();
  mock.method(walletKeystore, 'getUnlocked', () => {
    if (!currentWallet) throw new Error('locked');
    return currentWallet;
  });
  mock.method(walletKeystore, 'captureSessionGeneration', () => generation);
  mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
  historyCalls = 0;
  reads = async () => response(100);
  mock.method(chainProviders.utxo('ltc'), 'getHistory', async () => { historyCalls++; return reads(); });
  session = { bootstrap: { userId: 'public-user', isNew: false }, balances: null, prices: null,
    error: null, refreshing: false, refreshedAt: new Date(1000) };
});
afterEach(async () => {
  render(null, root as never);
  await tick();
  store.destroy();
  mock.restoreAll();
  invalidateCapabilities();
  api.setBaseUrl(oldUrl);
  api.setAccessToken(oldToken);
  if (previousFrame) hooks.requestAnimationFrame = previousFrame;
  else delete hooks.requestAnimationFrame;
  restoreDom();
});

test('wallet refresh completion updates activity without a separate timer or duplicate render read', async () => {
  show(); await tick();
  assert.equal(historyCalls, 1);
  assert.match(root.textContent, /100/);
  show(); await tick();
  assert.equal(historyCalls, 1);
  reads = async () => response(101);
  completion(2000); await tick();
  assert.equal(historyCalls, 2);
  assert.match(root.textContent, /101/);
});

test('overlapping refresh completions coalesce and never overlap history reads', async () => {
  const first = deferred<ReturnType<typeof response>>();
  let active = 0;
  let maxActive = 0;
  reads = async () => {
    active++; maxActive = Math.max(maxActive, active);
    try { return historyCalls === 1 ? await first.promise : response(102); }
    finally { active--; }
  };
  show(); await tick();
  completion(2000); await tick();
  completion(3000); await tick();
  assert.equal(historyCalls, 1);
  first.resolve(response(100)); await tick();
  assert.equal(historyCalls, 2);
  assert.equal(maxActive, 1);
  assert.match(root.textContent, /102/);
});

test('a failed refresh retains the successful rows and offers retry with the observed cause', async () => {
  show(); await tick();
  reads = async () => { throw new Error('fixture history timeout'); };
  completion(2000); await tick();
  assert.match(root.textContent, /aaaaaa/);
  assert.match(byTestId(root, 'asset-detail-history-error')!.textContent, /fixture history timeout/);
  assert.equal(byTestId(root, 'asset-detail-history-empty'), null);
  reads = async () => response(103);
  click(byTestId(root, 'asset-detail-history-retry')!); await tick();
  assert.match(root.textContent, /103/);
  assert.equal(byTestId(root, 'asset-detail-history-error'), null);
});

for (const change of ['lock', 'backend-roundtrip', 'token', 'user', 'unmount'] as const) {
  test(`late history cannot commit or start queued work after ${change}`, async () => {
    const late = deferred<ReturnType<typeof response>>();
    reads = () => late.promise;
    show(); await tick();
    completion(2000); await tick();
    if (change === 'lock') { generation++; currentWallet = null; }
    if (change === 'backend-roundtrip') { advanceBackendGeneration(); advanceBackendGeneration(); }
    if (change === 'token') api.setAccessToken('another-synthetic-session');
    if (change === 'user') {
      reads = async () => response(104, 'bb'.repeat(32));
      show({ ...session, bootstrap: { userId: 'other-user', isNew: false } });
    }
    if (change === 'unmount') render(null, root as never);
    late.resolve(response(999)); await tick();
    assert.doesNotMatch(root.textContent, /999/);
    // A different authenticated user owns its own initial read. No old queued read may follow.
    assert.equal(historyCalls, change === 'user' ? 2 : 1);
  });
}

test('replacing the wallet cannot show the prior wallet response', async () => {
  const late = deferred<ReturnType<typeof response>>();
  reads = () => late.promise;
  show(); await tick();
  const next = { ...wallet, fingerprint: 'other-public-wallet', addresses: { ltc: 'other-public-address' } } as UnlockedWallet;
  currentWallet = next;
  reads = async () => response(105, 'bb'.repeat(32));
  show(session, next); await tick();
  late.resolve(response(999)); await tick();
  assert.match(root.textContent, /bbbbbb/);
  assert.doesNotMatch(root.textContent, /aaaaaa|999/);
});

test('failed tip history keeps the prior tip rows and does not retry after lock', async () => {
  await loadCapabilities({ getBaseUrl: () => api.getBaseUrl(), getCapabilities: async () => ({
    data: { features: { tips: true, prices: false } } as BackendCapabilities,
  }) });
  let fail = false;
  let calls = 0;
  mock.method(api, 'request', async (path: string) => {
    calls++;
    assert.ok(path === '/tips/social/sent' || path === '/tips/social/received');
    if (fail) return { error: 'fixture tip service unavailable', status: 503 };
    return { data: { tips: path.endsWith('/sent') ? [{ id: 'public-tip', asset: 'ltc', amount: '123',
      is_public: true, created_at: '2026-10-21T12:00:00Z', status: 'pending_confirmation',
      funding_confirmations: 0, confirmations_required: 1 }] : [] } };
  });
  show(); await tick();
  assert.match(root.textContent, /public link/);
  fail = true;
  completion(2000); await tick();
  assert.match(root.textContent, /public link/);
  assert.match(byTestId(root, 'asset-detail-history-error')!.textContent, /tip service unavailable/);
  assert.equal(calls, 4);
  generation++; currentWallet = null;
  completion(3000); await tick();
  assert.equal(calls, 4);
});

test('stopped coordinator refuses both late errors and queued follow-up work', async () => {
  const late = deferred<number>();
  const events: unknown[] = [];
  let loads = 0;
  const refresh = createActivityRefresh({ current: () => true, load: () => { loads++; return late.promise; },
    commit: (value) => events.push(value), failed: (error) => events.push(error), busy: () => {} });
  refresh.request(); refresh.request(); refresh.stop();
  late.reject(new Error('late failure')); await tick();
  assert.equal(loads, 1);
  assert.deepEqual(events, []);
});

test('render after an A-B-A backend transition starts a fresh owner and rejects the old response', async () => {
  const late = deferred<ReturnType<typeof response>>();
  reads = () => late.promise;
  show(); await tick();
  advanceBackendGeneration();
  api.setBaseUrl('https://other.test.invalid/api/v1');
  advanceBackendGeneration();
  api.setBaseUrl('https://activity.test.invalid/api/v1');
  reads = async () => response(106, 'bb'.repeat(32));
  show(); await tick();
  assert.equal(historyCalls, 1, 'A changed backend must not start activity reads with retired authentication');
  api.setAccessToken(crypto.randomUUID());
  show(); await tick();
  late.resolve(response(999)); await tick();
  assert.equal(historyCalls, 2);
  assert.match(root.textContent, /bbbbbb/);
  assert.doesNotMatch(root.textContent, /aaaaaa|999/);
});

test('malformed sent or received history preserves the last successful tip rows', async () => {
  await loadCapabilities({ getBaseUrl: () => api.getBaseUrl(), getCapabilities: async () => ({
    data: { features: { tips: true, prices: false } } as BackendCapabilities,
  }) });
  let malformedPath: string | null = null;
  let malformed: unknown;
  mock.method(api, 'request', async (path: string) => {
    if (path === malformedPath) return { data: malformed };
    return { data: { tips: path.endsWith('/sent') ? [{ id: 'public-tip', asset: 'ltc', amount: '123',
      is_public: true, created_at: '2026-10-21T12:00:00Z', status: 'pending_confirmation',
      funding_confirmations: 0, confirmations_required: 1 }] : [] } };
  });
  show(); await tick();
  assert.match(root.textContent, /public link/);
  let time = 2000;
  for (const path of ['/tips/social/sent', '/tips/social/received']) {
    malformedPath = path;
    for (const body of [{}, { tips: null }, { tips: {} }]) {
      malformed = body;
      completion(time++); await tick();
      assert.match(root.textContent, /public link/);
      assert.ok(byTestId(root, 'asset-detail-history-error'));
      assert.equal(byTestId(root, 'asset-detail-history-empty'), null);
    }
  }
});

test('wallet replacement closes an open detail even when the other wallet has the same row ID', async () => {
  show(); await tick();
  click(buttonsByText(root, /aaaaaa/)[0]!); await tick();
  assert.ok(byTestId(root, 'tx-detail-sheet'));
  const next = { ...wallet, fingerprint: 'other-public-wallet' };
  currentWallet = next;
  show(session, next); await tick();
  assert.match(root.textContent, /aaaaaa/);
  assert.equal(byTestId(root, 'tx-detail-sheet'), null);
});

test('fresh tip history carries explicit claimability and preserves unknown counts', async () => {
  await loadCapabilities({ getBaseUrl: () => api.getBaseUrl(), getCapabilities: async () => ({
    data: { features: { tips: true, prices: false } } as BackendCapabilities,
  }) });
  let tip: Record<string, unknown> = { id: 'public-received-tip', asset: 'ltc', amount: '123',
    is_public: true, created_at: new Date().toISOString(), status: 'pending',
    funding_confirmations: 11, confirmations_required: 10, is_claimable: false };
  mock.method(api, 'request', async (path: string) => ({ data: { tips: path.endsWith('/received') ? [tip] : [] } }));
  const claim = async () => ({ ok: true, confirming: true });
  show(session, wallet, claim); await tick();
  assert.equal(buttonsByText(root, /🎁 Claim/).length, 0);
  assert.match(root.textContent, /verifying tip status/);
  tip = { ...tip, is_claimable: true };
  session = { ...session, refreshedAt: new Date(2000) };
  show(session, wallet, claim); await tick();
  assert.ok(buttonsByText(root, /🎁 Claim/)[0]);
  delete tip.funding_confirmations;
  delete tip.confirmations_required;
  session = { ...session, refreshedAt: new Date(3000) };
  show(session, wallet, claim); await tick();
  assert.equal(buttonsByText(root, /🎁 Claim/).length, 0);
  assert.match(root.textContent, /Confirmation status unknown/);
  tip = { ...tip, funding_confirmations: 0, confirmations_required: 0, is_claimable: true };
  session = { ...session, refreshedAt: new Date(4000) };
  show(session, wallet, claim); await tick();
  assert.ok(buttonsByText(root, /🎁 Claim/)[0]);
  assert.match(root.textContent, /No confirmations required/);
  click(buttonsByText(root, /🎁 Claim/)[0]!); await tick();
  assert.match(root.textContent, /Claim sent, confirming/);
  assert.doesNotMatch(root.textContent, /✓ Claimed/);
});
