/** Public peer report and the local check time, never settlement evidence. */
export interface LocalSwapPeerObservation { state: number; observedAt: number }

// Pinned BasicSwap v0.19.0 BidStates. No upstream free-form text is displayed.
const stages: Readonly<Record<number, string>> = {
  1: 'Bid sent', 2: 'Receiving bid', 3: 'Bid received', 4: 'Receiving acceptance', 5: 'Bid accepted',
  6: 'Swap in progress', 7: 'Swap in progress', 8: 'Protocol completed',
  9: 'Lock transaction reported', 10: 'Preparing spend transaction', 11: 'Second asset lock reported',
  12: 'Lock release reported', 13: 'First asset redemption reported', 14: 'Preparing recovery',
  15: 'Second asset redemption reported', 16: 'Asset recovery reported', 17: 'Refund reported',
  18: 'Compensation reported', 19: 'Swap failed', 20: 'Waiting', 21: 'Timed out',
  22: 'Bid abandoned', 23: 'Engine reported an error', 24: 'Processing paused', 25: 'Bid rejected',
  26: 'Status unknown', 27: 'Exchanging lock signatures', 28: 'Exchanging spend transaction',
  29: 'Bid requested', 30: 'Request accepted', 31: 'Bid expired', 32: 'Waiting for acceptance',
  33: 'Acceptance failed', 34: 'Connection requested', 36: 'Compensation reported',
  37: 'Compensation in progress', 38: 'Recovery in progress', 39: 'Recovery in progress',
};

/** Reject unknown states and invalid/future local timestamps; keep only two public fields. */
export function localSwapPeerObservation(value: unknown, now = Math.floor(Date.now() / 1000)): LocalSwapPeerObservation | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { state, observedAt } = value as Record<string, unknown>;
  if (typeof state !== 'number' || !Number.isSafeInteger(state) || !Object.hasOwn(stages, state)
      || typeof observedAt !== 'number' || !Number.isSafeInteger(observedAt) || observedAt <= 0 || observedAt > 8_640_000_000_000
      || !Number.isSafeInteger(now) || now < 0 || now > 8_640_000_000_000 || observedAt > now) return undefined;
  return { state, observedAt };
}

export function localSwapObservationText(value: unknown, now = Math.floor(Date.now() / 1000)): string {
  const observation = localSwapPeerObservation(value, now);
  return observation
    ? `Peer-reported stage: ${stages[observation.state] ?? 'Status unknown'}. Last checked locally: ${new Date(observation.observedAt * 1000).toISOString()}.`
    : 'No checked peer observation is available.';
}
