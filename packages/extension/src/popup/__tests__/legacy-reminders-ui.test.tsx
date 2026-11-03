import './_chrome-stub';
import test from 'node:test';
import assert from 'node:assert/strict';
import { h, options, render } from 'preact';
import { legacyCheckRecordKey, type LegacyFinding, type UnlockedWallet } from '@smirk/core';
import { storage } from '../singletons';
import { LegacyFundsRoute } from '../routes/legacy-funds';
import { legacyReminderHidden, readLegacyReminders } from '../legacy-funds-reminders';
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
