import { readNativeSwapSourcePolicy } from './native-swap-policy';
import { readNativeReverseSourcePolicy } from './native-reverse-source';
import { currentHistoricalLeaderSupport } from './native-ordinary-leader-source';
import { currentHistoricalFollowerSupport } from './native-ordinary-follower-source';

export type NativeSwapEntry = 'authoring' | 'saved';

/** Presentation only. A wired callback or bundled product does not admit a trade. */
export function readNativeSwapEntry(input: {
  persistent: boolean;
  fullUnlock: boolean;
  hasRetainedSession: boolean;
}): NativeSwapEntry | null {
  // Navigation is not evidence that a saved record exists or that a role is open.
  const retained = 'saved';
  if (!input.persistent || !input.fullUnlock || input.hasRetainedSession) return retained;
  try {
    const source = readNativeSwapSourcePolicy(), reverse = readNativeReverseSourcePolicy();
    if (!source.productAvailable) return retained;
    if (source.makerAuthoring === 'available' || source.takerAuthoring === 'available'
        || reverse.maker || reverse.requester) return 'authoring';
    if (reverse.historicalMaker || reverse.historicalRequester
        || source.historicalRecovery === 'available'
          && (currentHistoricalLeaderSupport() !== null || currentHistoricalFollowerSupport() !== null)) return 'saved';
  } catch { /* Unknown source metadata never advertises a new swap. */ }
  return retained;
}
