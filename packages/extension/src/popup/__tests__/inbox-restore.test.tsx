import './_chrome-stub';
import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { h, options, render } from 'preact';
import { api, admitImportRestore, planImportRestore, revokeRestoreContext,
  type BackendCapabilities, type ImportIntent, type RestoreContext, type UnlockedWallet } from '@smirk/core';
import { StateProvider, type InboxItem, type InboxTipItem } from '@smirk/ui';
import { store, router } from '../singletons';
import { InboxRouter } from '../routes/inbox';
import { buttonsByText, byTestId, click, installMiniDom, miniDocument, type MiniElement } from '../../../../ui/src/components/__tests__/mini-dom';

// Invalid public markers only. No keystore, signer, relay, or real HTTP is used.
const wallet = { fingerprint: 'public-inbox-fixture' } as UnlockedWallet;
const rewind = 'PUBLIC_INVALID_REWIND_MARKER';
const caps = { version: 'fixture', contract_version: 1, features: {},
  chains: { xmr: { enabled: false }, wow: { enabled: false }, grin: { enabled: true, network: 'mainnet' } },
  restore: { policy: 'unlimited', planning: { version: 1, deferred_import: true, date_selection: false } },
} as BackendCapabilities;
const itemBase = { slateId: 'public-slate-fixture', counterpartyUserId: null, amountAtomic: 1n,
  slatepack: 'PUBLIC_INVALID_SLATEPACK', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() };
const items: InboxItem[] = [
  { ...itemBase, kind: 'pending_to_sign', relayId: 'public-sign' },
  { ...itemBase, kind: 'pending_to_finalize', relayId: 'public-finalize' },
];
const tips: InboxTipItem[] = [{ tipId: 'public-tip', assetId: 'ltc', amountAtomic: 1n,
  senderDisplay: 'public fixture', fundingConfirmations: 2, confirmationsRequired: 1, createdAt: new Date().toISOString() }];
let root: MiniElement;
let restoreDom: () => void;
const hookOptions = options as { requestAnimationFrame?: ((cb: () => void) => void) | undefined };
let previousRaf: typeof hookOptions.requestAnimationFrame;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
async function flush() { for (let i = 0; i < 5; i++) await tick(); }

beforeEach(async () => {
  restoreDom = installMiniDom(); root = miniDocument.createElement('div');
  previousRaf = hookOptions.requestAnimationFrame;
  hookOptions.requestAnimationFrame = cb => { setImmediate(cb); };
  await store.update(s => { s.route = { current: 'inbox' }; s.wizards = {}; });
  mock.method(globalThis, 'fetch', async () => { throw new Error('test must not contact any service'); });
  mock.method(api, 'getCapabilities', async () => ({ data: caps }));
  mock.method(api, 'planWalletRestore', async (p: Parameters<typeof api.planWalletRestore>[0]) => ({ data: {
    version: 1, height_unit: 'block-index', backend_url: 'https://public-fixture.invalid/api',
    assets: p.selections.map(s => ({ asset: s.asset, network: 'mainnet', mode: s.mode, policy: 'unlimited',
      tip_height: 100, minimum_start_height: 0, maximum_start_height: 100, saved_start_height: 0,
      effective_start_height: 0, result: 'permitted', blocked_reason: null })),
  } }));
  mock.method(api, 'scanGrin', async () => ({ data: { outputs: [], total_balance: 0, last_pmmr_index: 0 } }));
});
afterEach(async () => {
  render(null, root as unknown as Element); await flush();
  mock.restoreAll(); hookOptions.requestAnimationFrame = previousRaf; restoreDom();
});
async function context(skip: boolean): Promise<RestoreContext> {
  const intent: ImportIntent = { kind: 'import', assets: { xmr: { kind: 'skip' }, wow: { kind: 'skip' },
    grin: skip ? { kind: 'skip' } : { kind: 'height', startHeight: 0 } } };
  const ctx = await planImportRestore(api, wallet, intent, { grinRewindHash: rewind });
  await admitImportRestore(api, wallet, { userId: 'public-user', isNew: false }, ctx, rewind);
  return ctx;
}
async function mount(ctx: RestoreContext, onClaimTip: () => Promise<void> = async () => {}) {
  render(h(StateProvider, { store, router }, h(InboxRouter, { wallet, restoreContext: ctx, userId: 'public-user',
    inbox: { items, loading: false, error: null }, tips, onRefresh: async () => {}, onClaimTip })), root as unknown as Element);
  await flush();
}

test('skipped Grin hides slatepack actions while messages and social tips stay available', async () => {
  let claims = 0; await mount(await context(true), async () => { claims++; });
  assert.equal(byTestId(root, 'inbox-paste-slatepack-btn'), null);
  assert.equal(byTestId(root, 'inbox-grin-cancel-btn'), null);
  assert.equal(buttonsByText(root, /\bSign\b/).length, 0);
  assert.equal(buttonsByText(root, /\bFinalize\b/).length, 0);
  assert.ok(byTestId(root, 'inbox-messages-btn'));
  assert.ok(byTestId(root, 'inbox-paste-tip-link-btn'));
  assert.ok(byTestId(root, 'tip-claimable-row-public-tip'));
  click(buttonsByText(root, /\bClaim\b/)[0]!); await flush(); assert.equal(claims, 1);
});

test('an admitted inbox sign action seeds the selected route without signing or networking', async () => {
  await mount(await context(false));
  assert.ok(byTestId(root, 'inbox-paste-slatepack-btn'));
  click(buttonsByText(root, /\bSign\b/)[0]!); await flush();
  const state = await store.load();
  assert.equal(state.route.current, 'home/receive/grin-incoming');
  assert.equal(state.wizards['grin-paste-incoming']?.fields.relayId, 'public-sign');
});

test('retained sign, finalize, cancel and paste callbacks refuse after context revocation', async () => {
  const ctx = await context(false); await mount(ctx);
  const stale = [buttonsByText(root, /\bSign\b/)[0]!, buttonsByText(root, /\bFinalize\b/)[0]!,
    byTestId(root, 'inbox-grin-cancel-btn')!, byTestId(root, 'inbox-paste-slatepack-btn')!];
  assert.ok(stale.every(Boolean));
  const before = structuredClone(await store.load());
  revokeRestoreContext(ctx);
  // The old callbacks are pressed before a rerender can hide their controls.
  for (const button of stale) click(button);
  await flush();
  assert.deepEqual(await store.load(), before);
  assert.match(root.textContent, /history is not admitted/);
});

test('revocation while a queued store update waits prevents its wizard mutation', async () => {
  const ctx = await context(false); await mount(ctx);
  const original = store.update.bind(store);
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  mock.method(store, 'update', async (...args: Parameters<typeof store.update>) => { await waiting; return original(...args); });
  const before = structuredClone(await store.load());
  click(buttonsByText(root, /\bSign\b/)[0]!);
  revokeRestoreContext(ctx); release(); await flush();
  assert.deepEqual(await store.load(), before);
  assert.match(root.textContent, /history is not admitted/);
});
