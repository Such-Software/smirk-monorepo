import './_chrome-stub';
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { h, options, render } from 'preact';
import { legacyCheckRecordKey, type LegacyFinding, type UnlockedWallet } from '@smirk/core';
import { storage } from '../singletons';
import { LegacyFundsRoute } from '../routes/legacy-funds';
import { legacyReminderKey, legacyReminderHidden, readLegacyReminders } from '../legacy-funds-reminders';
import { byTestId, click, installMiniDom, miniDocument } from '../../../../ui/src/components/__tests__/mini-dom';

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

test('older-address screen dismisses and restores dust reminders while retaining the move action', async () => {
  const restore = installMiniDom();
  const hooks = options as { requestAnimationFrame?: (callback: () => void) => void };
  const previousRaf = hooks.requestAnimationFrame;
  hooks.requestAnimationFrame = callback => { setImmediate(callback); };
  const root = miniDocument.createElement('div');
  const wallet = { fingerprint: 'legacy-reminder-ui-wallet', mnemonic: 'synthetic-placeholder', addresses: {} } as UnlockedWallet;
  const finding = { asset: 'wow', address: 'older-wow', source: 'm44', state: 'funds', spendableAtomic: '892863000', pendingAtomic: '0' } as LegacyFinding;
  const record = { checkedAt: Date.now(), mode: 'probe', findings: [finding] };
  await storage.set(legacyCheckRecordKey(wallet.fingerprint), record);
  try {
    render(h(LegacyFundsRoute, { wallet, session: null, onRefresh: async () => {}, onBack: () => {} }), root as never);
    await settle();
    assert.ok(byTestId(root, 'legacy-move-wow'));
    assert.ok(click(byTestId(root, 'legacy-reminder-dismiss-wow')!));
    await settle();
    assert.equal(legacyReminderHidden(finding, await readLegacyReminders(wallet.fingerprint)), true);
    assert.ok(byTestId(root, 'legacy-move-wow'));
    assert.ok(byTestId(root, 'legacy-finding-wow'));
    assert.deepEqual(await storage.get(legacyCheckRecordKey(wallet.fingerprint)), record);
    assert.ok(click(byTestId(root, 'legacy-reminder-restore-wow')!));
    await settle();
    assert.equal(legacyReminderHidden(finding, await readLegacyReminders(wallet.fingerprint)), false);
    assert.ok(byTestId(root, 'legacy-reminder-tomorrow-wow'));
    assert.ok(click(byTestId(root, 'legacy-reminder-tomorrow-wow')!));
    await settle();
    assert.equal(legacyReminderHidden(finding, await readLegacyReminders(wallet.fingerprint)), true);
    assert.equal(legacyReminderHidden(finding, await readLegacyReminders(wallet.fingerprint), Date.now() + 86400001), false);
  } finally {
    render(null, root as never);
    hooks.requestAnimationFrame = previousRaf;
    restore();
  }
});

test('a delayed preference read from the previous wallet cannot change the current wallet screen', async () => {
  const restore = installMiniDom();
  const hooks = options as { requestAnimationFrame?: (callback: () => void) => void };
  const previousRaf = hooks.requestAnimationFrame;
  hooks.requestAnimationFrame = callback => { setImmediate(callback); };
  const root = miniDocument.createElement('div');
  const wallet = { fingerprint: 'slow-wallet', mnemonic: 'synthetic-placeholder', addresses: {} } as UnlockedWallet;
  const nextWallet = { ...wallet, fingerprint: 'current-wallet' };
  const finding = { asset: 'wow', address: 'older-wow', source: 'm44', state: 'funds', spendableAtomic: '892863000', pendingAtomic: '0' } as LegacyFinding;
  for (const w of [wallet, nextWallet]) await storage.set(legacyCheckRecordKey(w.fingerprint), { checkedAt: Date.now(), mode: 'probe', findings: [finding] });
  let finish!: (value: unknown) => void;
  const original = storage.get.bind(storage);
  const interception = mock.method(storage, 'get', ((key: string) => key === legacyReminderKey(wallet.fingerprint) ? new Promise(resolve => { finish = resolve; }) : original(key)) as typeof storage.get);
  const mount = (w: UnlockedWallet) => render(h(LegacyFundsRoute, { wallet: w, session: null, onRefresh: async () => {}, onBack: () => {} }), root as never);
  try {
    mount(wallet); await settle();
    assert.ok(finish);
    mount(nextWallet); await settle();
    finish({ 'wow:older-wow': { until: null } }); await settle();
    assert.ok(byTestId(root, 'legacy-reminder-dismiss-wow'));
    assert.equal(byTestId(root, 'legacy-reminder-restore-wow'), null);
  } finally {
    interception.mock.restore();
    render(null, root as never);
    hooks.requestAnimationFrame = previousRaf;
    restore();
  }
});
