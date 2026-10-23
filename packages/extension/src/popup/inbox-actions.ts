/** Inbox actions consume only the actual owner's sealed session and cached reply. */
import type { GrinSessionRef } from '@smirk/core';
import { GrinSessionController, assertGrinController } from './grin-session-controller';
import { walletKeystore } from './singletons';
import { parseRelayRef } from './relay-ref';
import { updateGrinTxStatus } from './grin-tx-journal';

export async function respondToInboxItem(params: {
  controller: GrinSessionController;
  sessionRef: GrinSessionRef;
}): Promise<{ error?: string }> {
  try {
    assertGrinController(params.controller);
    await params.controller.deliverCachedReply(params.sessionRef);
    return {};
  } catch { return { error: 'The cached reply could not be delivered. It remains available for manual transfer.' }; }
}

/** The original session phase decides whether local input holds may be released. */
export async function freeInboxReservedInputs(relayId: string): Promise<void> {
  const ref = parseRelayRef(relayId);
  const controller = await GrinSessionController.open({ keystore: walletKeystore, wallet: walletKeystore.getUnlocked() });
  try { await controller.cancelSlateBeforeExposure(ref.channel === 'nostr' ? ref.slateId : ref.relayId); }
  finally { await controller.close(); }
}

export async function cancelInboxItem(params: {
  relayId: string;
  beforeCancel?: () => Promise<void>;
}): Promise<{ error?: string }> {
  try {
    await params.beforeCancel?.();
    await freeInboxReservedInputs(params.relayId);
    const ref = parseRelayRef(params.relayId);
    await updateGrinTxStatus(ref.channel === 'nostr' ? ref.slateId : ref.relayId, 'cancelled').catch(() => undefined);
    return {};
  } catch { return { error: 'This exchange cannot be cancelled safely. Its saved state and input holds were preserved.' }; }
}
