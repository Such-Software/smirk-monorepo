import { readNativeSwapSourcePolicy } from './native-swap-policy';
import { readNativeReverseSourcePolicy } from './native-reverse-source';
import { currentHistoricalLeaderSupport } from './native-ordinary-leader-source';
import { currentHistoricalFollowerSupport } from './native-ordinary-follower-source';

import { nativeDraftPair, type NativeSwapDraft } from './native-swap-intent';

export type NativeSwapEntry = 'browse' | 'my-offers' | 'saved';

/** Presentation only. A wired callback or bundled product does not admit a trade. */
export function readNativeSwapEntry(input: {
  persistent: boolean;
  fullUnlock: boolean;
  hasRetainedSession: boolean;
  draft?: NativeSwapDraft;
}): NativeSwapEntry | null {
  // Navigation is not evidence that a saved record exists or that a role is open.
  const retained = 'saved';
  if (!input.persistent || !input.fullUnlock || input.hasRetainedSession) return retained;
  try {
    const draft = input.draft;
    const pair = draft && nativeDraftPair(draft);
    const source = readNativeSwapSourcePolicy(pair), reverse = readNativeReverseSourcePolicy(pair);
    if (!source.productAvailable) return retained;
    const canMake = draft?.pay === 'privacy' ? reverse.maker :
      source.makerAuthoring === 'available' || (!draft?.pay && reverse.maker);
    const canTake = draft?.pay === 'utxo' ? reverse.requester :
      source.takerAuthoring === 'available' || (!draft?.pay && reverse.requester);
    if (canMake && (draft?.sendLtc || draft?.receiveWow)) return 'my-offers';
    if (canTake) return 'browse';
    if (canMake) return 'my-offers';
    // Preserve an explicitly chosen pay coin when its direction is unavailable.
    if (source.takerAuthoring === 'available' || reverse.requester) return 'browse';
    if (source.makerAuthoring === 'available' || reverse.maker) return 'my-offers';
    if (reverse.historicalMaker || reverse.historicalRequester
        || source.historicalRecovery === 'available'
          && (currentHistoricalLeaderSupport() !== null || currentHistoricalFollowerSupport() !== null)) return 'saved';
  } catch { /* Unknown source metadata never advertises a new swap. */ }
  return retained;
}
