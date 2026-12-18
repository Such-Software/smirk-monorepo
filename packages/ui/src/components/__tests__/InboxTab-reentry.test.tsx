import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { byTestId, click, installMiniDom, isDisabled, miniDocument } from './mini-dom';
import { InboxClaims, InboxTab, type InboxTabProps, type InboxTipItem } from '../InboxTab';

const tip: InboxTipItem = { tipId: 'fixture', assetId: 'wow', amountAtomic: 300000000000n,
  senderDisplay: null, fundingConfirmations: 4, confirmationsRequired: 4, createdAt: new Date().toISOString() };

for (const remount of [false, true]) {
  test('a pending tip stays busy through ' + (remount ? 'route remount' : 'a Chat round trip'), async () => {
    const restore = installMiniDom(), root = miniDocument.createElement('div');
    const pending = Promise.withResolvers<void>();
    const claims = new InboxClaims();
    let calls = 0;
    const paint = async (section: InboxTabProps['section']) => {
      render(h(InboxTab, {
        section, ...(remount ? { claims } : {}), onSelect() {}, items: [], tips: [tip],
        onOpenIncomingSign() {}, onOpenIncomingFinalize() {},
        onClaimTip: async () => { calls++; await pending.promise; },
      }), root as unknown as Element);
      await new Promise(resolve => setImmediate(resolve));
    };
    const claim = () => byTestId(root, 'tip-claim-btn')!;
    try {
      await paint('tips');
      click(claim());
      click(claim());
      if (remount) render(null, root as unknown as Element);
      else await paint('messages');
      await paint('tips');
      assert.equal(isDisabled(claim()), true);
      click(claim());
      assert.equal(calls, 1);
      await paint('grin');
      pending.reject(Error('Synthetic refusal'));
      await paint('tips');
      assert.equal(byTestId(root, 'tip-claim-error')!.textContent, 'Synthetic refusal');
      assert.equal(isDisabled(claim()), false);
    } finally {
      pending.resolve();
      render(null, root as unknown as Element);
      restore();
    }
  });
}
