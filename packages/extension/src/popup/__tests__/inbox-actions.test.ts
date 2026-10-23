/** Inbox actions cannot release holds or send raw caller-provided replies without an owned session. */
import './_chrome-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GrinPendingOverlay, createMemoryGrinPendingStore } from '@smirk/core';
import { freeInboxReservedInputs, cancelInboxItem, respondToInboxItem } from '../inbox-actions';
import { encodeNostrRelayRef } from '../relay-ref';
import { walletKeystore } from '../singletons';
import type { GrinSessionController } from '../grin-session-controller';

const INPUT_COMMIT = '07'.repeat(33);
for (const nostr of [false, true]) {
  test(`locked-owner Inbox cancellation preserves local holds for ${nostr ? 'Nostr' : 'backend'}`, async () => {
    walletKeystore.lock();
    const slateId = crypto.randomUUID();
    const overlay = new GrinPendingOverlay(createMemoryGrinPendingStore());
    await overlay.addPending(slateId, { spentCommits: [INPUT_COMMIT] });
    const relayId = nostr ? encodeNostrRelayRef(slateId, 'ab'.repeat(32)) : slateId;
    await assert.rejects(freeInboxReservedInputs(relayId));
    assert.ok((await overlay.selectablePendingSpent()).has(INPUT_COMMIT));
    const result = await cancelInboxItem({ relayId });
    assert.ok(result.error);
    assert.ok((await overlay.selectablePendingSpent()).has(INPUT_COMMIT));
  });
}
test('declined Inbox cancellation consent does not invoke the owner or transport', async () => {
  let attempts = 0;
  const result = await cancelInboxItem({ relayId: crypto.randomUUID(), beforeCancel: async () => {
    attempts++; throw new Error('Synthetic consent declined');
  } });
  assert.ok(result.error); assert.equal(attempts, 1);
});
test('caller-forged cached reply controller cannot dispatch', async () => {
  let deliveries = 0;
  const forged = { deliverCachedReply: async () => { deliveries++; } } as unknown as GrinSessionController;
  const result = await respondToInboxItem({ controller: forged, sessionRef: { namespace: 'untrusted', slateId: crypto.randomUUID() } });
  assert.ok(result.error); assert.equal(deliveries, 0);
});
