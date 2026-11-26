import './_chrome-stub';
import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { h, options, render } from 'preact';
import { api, loadCapabilities, invalidateCapabilities, type UnlockedWallet } from '@smirk/core';
import { SentTipsRoute } from '../routes/sent-tips';
import { walletKeystore } from '../singletons';
import { advanceBackendGeneration } from '../backend-generation';
import type { TipKeyBackup } from '../tip-key-backup';
import type { WalletSession } from '../types';
import { byTestId, click, installMiniDom, miniDocument, type MiniElement } from '../../../../ui/src/components/__tests__/mini-dom';

const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };
const wallet = { fingerprint: 'public-test-wallet', keys: {}, addresses: {} } as UnlockedWallet;
const otherWallet = { ...wallet, fingerprint: 'other-public-test-wallet' } as UnlockedWallet;
const session = { bootstrap: { userId: 'public-test-user' } } as WalletSession;
const tip = (confs: number, id = 'tip-1') => ({ id, asset: 'xmr', amount: 1_000_000_000_000, recipient_platform: null, recipient_username: null, is_public: true, status: confs >= 10 ? 'pending' : 'pending_confirmation', created_at: '2026-10-21T12:00:00Z', funding_confirmations: confs, confirmations_required: 10, is_claimable: confs >= 10 });
let root: MiniElement;
let doc: EventTarget & { visibilityState: string };
let win: EventTarget;
let restore: () => void;
let currentWallet: UnlockedWallet | null;
let requests: Array<{ resolve: (value: unknown) => void }>;
let metadataReads: number;
let localBackups: Record<string, TipKeyBackup>;
let restoreRequest: () => void;
const hookOptions = options as { requestAnimationFrame?: (callback: () => void) => void };
let previousRaf: typeof hookOptions.requestAnimationFrame;
let previousWindow: unknown;
let previousFetch: typeof fetch;
let previousBase: string;

beforeEach(async (t) => {
  restore = installMiniDom();
  doc = Object.assign(new EventTarget(), { visibilityState: 'visible' }); win = new EventTarget();
  const base = { ...miniDocument, addEventListener: doc.addEventListener.bind(doc), removeEventListener: doc.removeEventListener.bind(doc) };
  Object.defineProperty(base, 'visibilityState', { get: () => doc.visibilityState });
  (globalThis as { document?: unknown }).document = base;
  previousWindow = (globalThis as { window?: unknown }).window; (globalThis as { window?: unknown }).window = win;
  (chrome as unknown as { runtime: unknown }).runtime = { getURL: (path: string) => path };
  previousRaf = hookOptions.requestAnimationFrame; hookOptions.requestAnimationFrame = (callback) => { setImmediate(callback); };
  previousFetch = fetch; globalThis.fetch = (() => { throw new Error('Unexpected network request in fundless test'); }) as typeof fetch;
  currentWallet = wallet; requests = []; metadataReads = 0;
  localBackups = {};
  t.mock.method(walletKeystore, 'getUnlocked', () => { if (!currentWallet) throw new Error('Wallet locked'); return currentWallet; });
  t.mock.method(walletKeystore, 'getState', async () => ({ kind: 'unlocked', wallet: currentWallet }) as never);
  t.mock.method(chrome.storage.local, 'get', (async () => { metadataReads++; return { ...localBackups }; }) as never);
  const requestMock = t.mock.method(api, 'request', (async (path: string, init?: RequestInit) => {
    assert.equal(path, '/tips/social/sent'); assert.equal(init?.method, 'GET');
    return new Promise((resolve) => requests.push({ resolve }));
  }) as never);
  restoreRequest = () => requestMock.mock.restore();
  previousBase = api.getBaseUrl(); api.setBaseUrl('https://backend.example/api/v1'); api.setAccessToken('synthetic-session');
  invalidateCapabilities();
  await loadCapabilities({ getBaseUrl: () => api.getBaseUrl(), getCapabilities: async () => ({ data: { features: { tips: true } } as never }) });
  root = miniDocument.createElement('div');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100_000 });
});
afterEach(async () => {
  render(null, root as never); await settle(); mock.timers.reset(); mock.restoreAll();
  hookOptions.requestAnimationFrame = previousRaf; restore(); (globalThis as { window?: unknown }).window = previousWindow;
  globalThis.fetch = previousFetch; api.setAccessToken(null); api.setBaseUrl(previousBase); invalidateCapabilities();
});
const mount = (w = wallet, s: WalletSession | null = session) => render(h(SentTipsRoute, { wallet: w, session: s, onBack: () => {}, onRefresh: async () => {} }), root as never);
const respond = async (index: number, confs: number, id?: string) => { requests[index]!.resolve({ data: { tips: [tip(confs, id)] } }); await settle(); };

for (const acknowledged of [true, false]) {
  test(`WOW draft cancellation preserves recovery custody when acknowledgment is ${acknowledged}`, async (t) => {
    const draft = { ...tip(0), asset: 'wow', status: 'draft' };
    const key = `smirk:tip-key-backup:${draft.id}`;
    const backup: TipKeyBackup = {
      tipId: draft.id, asset: 'wow', tipAddress: 'synthetic-tip-address', amount: draft.amount,
      createdAt: Date.parse(draft.created_at), isPublic: true, keyCiphertextHex: '00',
    };
    localBackups[key] = backup;
    const remove = t.mock.method(chrome.storage.local, 'remove', (async (id: string) => { delete localBackups[id]; }) as never);
    const cancel = t.mock.method(api, 'cancelSocialTip', async (id: string) => {
      assert.equal(id, draft.id);
      return { data: { ok: acknowledged }, status: 200 };
    });

    mount(); await settle();
    requests[0]!.resolve({ data: { tips: [draft] } }); await settle();
    assert.ok(click(byTestId(root, 'sent-tip-toggle')!)); await settle();
    assert.match(byTestId(root, 'tip-detail-timeline')!.textContent, /funding status unknown/i);
    const cancelButton = byTestId(root, 'sent-tip-discard-btn')!;
    assert.match(cancelButton.textContent, /cancel.*recovery/i);
    assert.equal(byTestId(root, 'sent-tip-clawback-btn'), null, 'an unconfirmed draft cannot sweep');

    assert.ok(click(cancelButton)); await settle();
    assert.equal(cancel.mock.callCount(), 1);
    assert.equal(remove.mock.callCount(), 0);
    assert.equal(localBackups[key], backup);
    assert.ok(byTestId(root, `sent-tip-card-${draft.id}`), 'the row remains visible during the status refresh');
    const message = byTestId(root, 'sent-tip-row-message')!.textContent;
    assert.match(message, acknowledged ? /draft canceled.*separate recovery/i : /did not confirm cancellation/i);
    assert.doesNotMatch(message, /reclaimed|returned/i);

    requests[1]!.resolve({ data: { tips: [{ ...draft, status: acknowledged ? 'cancelled' : 'draft' }] } });
    await settle();
    const recovery = byTestId(root, 'sent-tip-clawback-btn');
    if (acknowledged) {
      assert.match(recovery?.textContent ?? '', /recover tip funds/i);
      assert.equal(byTestId(root, 'sent-tip-discard-btn'), null);
    } else {
      assert.equal(recovery, null);
      assert.ok(byTestId(root, 'sent-tip-discard-btn'));
    }
    assert.equal(localBackups[key], backup);
  });
}

test('a draft with a signed funding candidate records the txid instead of canceling', async (t) => {
  const draft = { ...tip(0), asset: 'wow', status: 'draft' };
  const txid = 'ab'.repeat(32);
  const key = `smirk:tip-key-backup:${draft.id}`;
  localBackups[key] = {
    tipId: draft.id, asset: 'wow', tipAddress: 'synthetic-tip-address', amount: draft.amount,
    createdAt: Date.parse(draft.created_at), isPublic: true, keyCiphertextHex: '00', fundingTxid: txid,
  };
  const cancel = t.mock.method(api, 'cancelSocialTip', async () => ({ data: { ok: true }, status: 200 }));
  let attachOk = false;
  const attach = t.mock.method(api, 'attachSocialTipFunding', (async (id: string, funded: string) => {
    assert.equal(id, draft.id); assert.equal(funded, txid);
    return attachOk ? { data: { tip_id: id, status: 'pending_confirmation' }, status: 200 } : { error: 'down', status: 503 };
  }) as never);

  mount(); await settle();
  requests[0]!.resolve({ data: { tips: [draft] } }); await settle();
  assert.ok(attach.mock.callCount() >= 1, 'the candidate is recorded without waiting for a cancel');
  assert.ok(click(byTestId(root, 'sent-tip-toggle')!)); await settle();
  assert.ok(click(byTestId(root, 'sent-tip-discard-btn')!)); await settle();
  assert.equal(cancel.mock.callCount(), 0, 'cancel is refused while the funding is unrecorded');
  assert.match(byTestId(root, 'sent-tip-row-message')!.textContent, /signed funding transaction/i);

  attachOk = true;
  assert.ok(click(byTestId(root, 'sent-tip-discard-btn')!)); await settle();
  assert.equal(cancel.mock.callCount(), 0);
  assert.match(byTestId(root, 'sent-tip-row-message')!.textContent, /already funded.*Cancel and reclaim/i);
  assert.equal(localBackups[key]?.fundingTxid, txid);
});

test('visible polling updates the row and open detail without reloading metadata', async (t) => {
  mount(); await settle(); await respond(0, 5);
  assert.ok(click(byTestId(root, 'sent-tip-toggle')!)); await settle();
  assert.match(byTestId(root, 'tip-detail-timeline')!.textContent, /Confirming.*5\/10/);
  const reads = metadataReads;
  t.mock.timers.tick(30_000); await settle(); await respond(1, 7);
  assert.match(byTestId(root, 'tip-detail-timeline')!.textContent, /Confirming.*7\/10/);
  assert.equal(metadataReads, reads, 'status tick does not read Nostr history or key backups');
  t.mock.timers.tick(30_000); await settle(); await respond(2, 10);
  assert.match(byTestId(root, 'tip-detail-timeline')!.textContent, /Confirmed.*10\/10.*Ready to claim/);
  assert.equal(byTestId(root, 'sent-tip-status-badge')!.textContent, 'Pending claim');
});

test('status failure keeps last-known rows with a visible cause', async (t) => {
  mount(); await settle(); await respond(0, 5);
  t.mock.timers.tick(30_000); await settle(); requests[1]!.resolve({ error: 'Backend temporarily unavailable', status: 503 }); await settle();
  assert.ok(byTestId(root, 'sent-tip-card-tip-1')); assert.match(root.textContent, /Backend temporarily unavailable/);
  assert.match(root.textContent, /5\/10/);
});

test('focus resumes hidden polling and a locked wallet cannot poll or commit', async (t) => {
  mount(); await settle(); await respond(0, 5);
  doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(60_000); await settle(); assert.equal(requests.length, 1);
  doc.visibilityState = 'visible'; doc.dispatchEvent(new Event('visibilitychange')); await settle(); assert.equal(requests.length, 2);
  currentWallet = null; await respond(1, 10);
  t.mock.timers.tick(60_000); win.dispatchEvent(new Event('focus')); await settle();
  assert.equal(requests.length, 2); assert.match(root.textContent, /5\/10/);
});

test('backend generation changes discard a pending response including A to B to A', async (t) => {
  mount(); await settle(); advanceBackendGeneration(); api.setBaseUrl('https://other.example/api/v1'); api.setBaseUrl('https://backend.example/api/v1');
  await respond(0, 10); t.mock.timers.tick(60_000); win.dispatchEvent(new Event('focus')); await settle();
  assert.equal(requests.length, 1); assert.equal(byTestId(root, 'sent-tip-card-tip-1'), null);
});

test('wallet/user replacement ignores an older out-of-order response', async () => {
  mount(); await settle(); currentWallet = otherWallet;
  mount(otherWallet, { bootstrap: { userId: 'other-public-user' } } as WalletSession); await settle();
  await respond(1, 7, 'new-tip'); await respond(0, 10, 'old-tip');
  assert.ok(byTestId(root, 'sent-tip-card-new-tip')); assert.equal(byTestId(root, 'sent-tip-card-old-tip'), null);
});

test('no authenticated session means no status or metadata outbound work', async (t) => {
  mount(wallet, null); await settle(); t.mock.timers.tick(120_000); win.dispatchEvent(new Event('focus')); await settle();
  assert.equal(requests.length, 0); assert.equal(metadataReads, 0);
});

test('a failed real client status GET never retries after lock', async (t) => {
  restoreRequest();
  let sent = 0;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    sent++;
    assert.equal(init?.method, 'GET');
    return new Response(JSON.stringify({ error: 'temporary status outage' }), { status: 503 });
  }) as typeof fetch;
  mount(); await settle();
  assert.match(root.textContent, /temporary status outage/);
  currentWallet = null; t.mock.timers.tick(60_000); await settle();
  assert.equal(sent, 1, 'neither API retries nor the visible timer send after lock');
});

test('a removed route has no focus listener, future request or late row', async (t) => {
  mount(); await settle(); render(null, root as never); await settle();
  await respond(0, 10); t.mock.timers.tick(60_000); win.dispatchEvent(new Event('focus')); await settle();
  assert.equal(requests.length, 1); assert.equal(root.textContent, '');
});

test('11/10 agrees collapsed and open while backend verification remains pending', async (t) => {
  mount(); await settle();
  requests[0]!.resolve({ data: { tips: [{ ...tip(11), status: 'pending_confirmation', is_claimable: false }] } }); await settle();
  assert.equal(byTestId(root, 'sent-tip-status-badge')!.textContent, 'Verifying tip');
  assert.match(root.textContent, /Funding confirmations: 11\/10/);
  click(byTestId(root, 'sent-tip-toggle')!); await settle();
  const timeline = byTestId(root, 'tip-detail-timeline')!;
  assert.match(timeline.textContent, /Confirmed.*11\/10.*Verifying tip status/);
  const current = () => byTestId(root, 'tip-detail-timeline')!.childNodes.find((node) => (node as MiniElement).getAttribute?.('aria-current') === 'step');
  assert.match(current()!.textContent, /Verifying tip status/);
  t.mock.timers.tick(30_000); await settle(); await respond(1, 11);
  assert.equal(byTestId(root, 'sent-tip-status-badge')!.textContent, 'Pending claim');
  assert.match(current()!.textContent, /Ready to claim/);
  assert.match(byTestId(root, 'tip-detail-timeline')!.textContent, /11\/10/);
  click(byTestId(root, 'tip-detail-close')!); await settle();
  assert.match(root.textContent, /Funding confirmations: 11\/10/);
});

test('unknown requirement or status never renders a ready current step', async (t) => {
  mount(); await settle();
  requests[0]!.resolve({ data: { tips: [{ ...tip(11), confirmations_required: null }] } }); await settle();
  assert.equal(byTestId(root, 'sent-tip-status-badge')!.textContent, 'Confirmation unknown');
  click(byTestId(root, 'sent-tip-toggle')!); await settle();
  assert.match(byTestId(root, 'tip-detail-timeline')!.textContent, /Confirmation status unknown.*11\/unknown/);
  t.mock.timers.tick(30_000); await settle();
  requests[1]!.resolve({ data: { tips: [{ ...tip(11), status: 'unrecognized' }] } }); await settle();
  const current = byTestId(root, 'tip-detail-timeline')!.childNodes.find((node) => (node as MiniElement).getAttribute?.('aria-current') === 'step');
  assert.match(current!.textContent, /Tip status unavailable/);
  assert.doesNotMatch(current!.textContent, /Ready to claim/);
});

test('zero threshold is ready only with explicit backend verification', async (t) => {
  mount(); await settle();
  requests[0]!.resolve({ data: { tips: [{ ...tip(0), status: 'pending', confirmations_required: 0, is_claimable: true }] } }); await settle();
  assert.equal(byTestId(root, 'sent-tip-status-badge')!.textContent, 'Pending claim');
  assert.match(root.textContent, /Funding confirmations: 0\/0/);
  click(byTestId(root, 'sent-tip-toggle')!); await settle();
  assert.match(byTestId(root, 'tip-detail-timeline')!.textContent, /No confirmations required.*0\/0/);
  const current = () => byTestId(root, 'tip-detail-timeline')!.childNodes.find((node) => (node as MiniElement).getAttribute?.('aria-current') === 'step');
  assert.match(current()!.textContent, /Ready to claim/);
  t.mock.timers.tick(30_000); await settle();
  requests[1]!.resolve({ data: { tips: [{ ...tip(0), status: 'pending', confirmations_required: 0, is_claimable: false }] } }); await settle();
  assert.equal(byTestId(root, 'sent-tip-status-badge')!.textContent, 'Verifying tip');
  assert.match(current()!.textContent, /Verifying tip status/);
});
