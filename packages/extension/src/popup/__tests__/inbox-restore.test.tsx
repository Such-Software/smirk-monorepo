import './_chrome-stub';
import { installSessionWriteLocks } from './session-write-locks';
import { randomBytes } from 'node:crypto';
import { WalletKeystore, InMemoryStorage, generateMnemonicPhrase, SmirkApi, createChainProviders, type GrinSessionSummary } from '@smirk/core';
import { GrinPayInvoiceWizard, GrinPasteIncomingWizard, GrinRequestWizard } from '@smirk/ui';
import { prepareGrinInvoiceWizard, grinRecoveryTarget } from '../grin-flows';
import { GrinSessionController } from '../grin-session-controller';
import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { h, options, render } from 'preact';
import { api, admitImportRestore, planImportRestore, revokeRestoreContext,
  type BackendCapabilities, type ImportIntent, type RestoreContext, type UnlockedWallet } from '@smirk/core';
import { StateProvider, type InboxItem, type InboxTipItem } from '@smirk/ui';
import { store, router } from '../singletons';
import { InboxSession } from '../inbox-session';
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

let restoreLocks: () => Promise<void>;
beforeEach(async () => {
  restoreLocks = installSessionWriteLocks();
  restoreDom = installMiniDom(); root = miniDocument.createElement('div');
  previousRaf = hookOptions.requestAnimationFrame;
  hookOptions.requestAnimationFrame = cb => { setImmediate(cb); };
  await store.update(s => { s.route = { current: 'inbox/grin' }; s.wizards = {}; });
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
  await restoreLocks();
});
async function context(skip: boolean): Promise<RestoreContext> {
  const intent: ImportIntent = { kind: 'import', assets: { xmr: { kind: 'skip' }, wow: { kind: 'skip' },
    grin: skip ? { kind: 'skip' } : { kind: 'height', startHeight: 0 } } };
  const ctx = await planImportRestore(api, wallet, intent, { grinRewindHash: rewind });
  await admitImportRestore(api, wallet, { userId: 'public-user', isNew: false }, ctx, rewind);
  return ctx;
}
async function mount(ctx: RestoreContext, onClaimTip: () => Promise<void> = async () => {}) {
  render(h(StateProvider, { store, router, children: null }, h(InboxRouter, { wallet, restoreContext: ctx, userId: 'public-user',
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
  assert.ok(click(byTestId(root, 'inbox-tips-btn')!)); await flush();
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

test('universal invoice paste retains its selected-input quote before rendered fee approval', async (t) => {
  const owner = new WalletKeystore(new InMemoryStorage());
  const wallet = await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password: randomBytes(32).toString('hex') });
  const client = new SmirkApi('https://public-fixture.invalid');
  const controller = await GrinSessionController.open({ keystore: owner, wallet, client, registry: createChainProviders(client) });
  const summary: GrinSessionSummary & { quoteId: string } = { sessionRef: { namespace: 'public-fixture', slateId: crypto.randomUUID() },
    role: 'responder', flow: 'invoice', phase: 'responder_prepared', amount: 11_000_000_000, fee: 23_000_000,
    armored: '', quoteId: 'public-retained-quote' };
  let quotes = 0;
  const signed: Array<{ sessionRef: unknown; quoteId: string; approvedFee: number }> = [];
  t.mock.method(controller, 'quoteInvoice', async (args: Parameters<GrinSessionController['quoteInvoice']>[0]) => { quotes++; assert.equal(args.armored, 'PUBLIC_I1'); return summary; });
  try {
    const draft = await prepareGrinInvoiceWizard(controller, 'PUBLIC_I1');
    assert.equal(quotes, 1);
    await store.update(state => { state.wizards['grin-pay-invoice'] = draft; });
    render(h(StateProvider, { store, router, children: null }, h(GrinPayInvoiceWizard, { assetId: 'grin',
      onResume: async () => summary, onInspect: async () => { throw new Error('Quote must already be retained'); },
      onSign: async args => { signed.push(args); return { ok: false, error: 'Synthetic signing boundary' }; }, onExit() {},
    })), root as unknown as Element);
    await flush(); await flush();
    assert.match(root.textContent, /0\.023/);
    assert.equal(signed.length, 0);
    assert.ok(click(byTestId(root, 'grin-approve-fee')!));
    await flush(); await flush();
    assert.equal(signed.length, 1);
    assert.deepEqual(signed[0]?.sessionRef, summary.sessionRef);
    assert.equal(signed[0]?.quoteId, summary.quoteId);
    assert.equal(signed[0]?.approvedFee, summary.fee);
  } finally { await controller.close(); owner.lock(); }
});

test('saved responder exchange opens the cached S2 screen without invoking a producer', async () => {
  const summary: GrinSessionSummary = { sessionRef: { namespace: 'public-fixture', slateId: crypto.randomUUID() },
    role: 'responder', flow: 'send', phase: 'reply_committed', amount: 42, fee: 0, armored: 'PUBLIC_CACHED_S2',
    counterparty: { channel: 'backend', relayId: 'public-retained-relay' } };
  const target = grinRecoveryTarget(summary);
  assert.equal(target.route, 'home/receive/grin-incoming');
  await store.update(state => { state.wizards[target.id] = target.wizard; });
  let producers = 0;
  render(h(StateProvider, { store, router, children: null }, h(GrinPasteIncomingWizard, { assetId: 'grin', onResume: async () => summary,
    onSign: async () => { producers++; throw new Error('Cached reply must not be regenerated'); }, onExit() {},
  })), root as unknown as Element);
  await flush(); await flush();
  assert.match(root.textContent, /PUBLIC_CACHED_S2/);
  assert.match(root.textContent, /delivery is not confirmed/);
  assert.doesNotMatch(root.textContent, /Reply posted/);
  assert.equal(producers, 0);
});

test('saved bound response requires explicit continuation without requesting another peer response', async () => {
  const summary: GrinSessionSummary = { sessionRef: { namespace: 'public-fixture', slateId: crypto.randomUUID() },
    role: 'initiator', flow: 'invoice', phase: 'response_bound', amount: 42, fee: 0, armored: 'PUBLIC_I1' };
  const target = grinRecoveryTarget(summary);
  await store.update(state => { state.wizards[target.id] = target.wizard; });
  let continuations = 0, peerFinalizers = 0;
  render(h(StateProvider, { store, router, children: null }, h(GrinRequestWizard, { assetId: 'grin', parseAmount: () => 42n,
    onResume: async () => summary, onBuild: async () => { throw new Error('Saved transcript must not be rebuilt'); },
    onFinalize: async () => { peerFinalizers++; throw new Error('Retained reply must not require another paste'); },
    onContinue: async ref => { assert.deepEqual(ref, summary.sessionRef); continuations++; return { ok: true,
      phase: 'submission_unknown', slate_id: ref.slateId, kernel_excess_hex: 'PUBLIC_KERNEL' }; },
    onCancel: async () => {}, onExit() {},
  })), root as unknown as Element);
  await flush(); await flush();
  assert.equal(continuations, 0);
  assert.equal(byTestId(root, 'grin-response'), null);
  assert.ok(click(byTestId(root, 'grin-continue')!));
  await flush();
  assert.equal(continuations, 1);
  assert.equal(peerFinalizers, 0);
});

test('pending sign-in cannot show restore guidance or stale tip actions', async () => {
  const owner = new InboxSession(() => false, () => {});
  render(h(StateProvider, { store, router, children: null }, h(InboxRouter, { wallet, owner, userId: '',
    inbox: { items, loading: false, error: null }, tips, onRefresh: async () => {}, onClaimTip: async () => {} })), root as unknown as Element);
  await flush();
  assert.ok(byTestId(root, 'inbox-signing-in'));
  assert.doesNotMatch(root.textContent, /restore|Incoming tips appear/i);
  assert.equal(byTestId(root, 'tip-claimable-row-public-tip'), null);
});
