import type { ScanProgress } from '@smirk/core';

/** Popup-local observations, never a server worker-status or health claim. */
export interface ScanEntry extends ScanProgress {
  assetId: string;
  stale?: boolean;
}
/** Session snapshots and failed refresh carry-overs are not fresh scanner samples. */
export function scanEntryForDisplay(
  assetId: string,
  balance: { scanProgress: Omit<ScanEntry, 'assetId' | 'stale'>; stale?: boolean; error?: string },
  session: { bootstrap: { userId: string }; error: string | null; lastRefreshFailed?: boolean } | null,
): ScanEntry {
  const grin = balance.scanProgress.grin;
  const staleSample = grin ? grin.sampleStale === true : balance.stale === true || balance.error !== undefined;
  return { assetId, ...balance.scanProgress, stale: staleSample
    || !session?.bootstrap.userId || session.error !== null || session.lastRefreshFailed === true };
}
export interface ScanObservation {
  height: number | null;
  since: number;
  advancedAt: number | null;
}
export interface ScanObservations {
  scope: string;
  chains: Record<string, ScanObservation>;
}
/** Only a fresh scanned-height increase records progress. Poll completion is not progress. */
export function observeScanProgress(previous: ScanObservations | null, scope: string, entries: ScanEntry[], now: number): ScanObservations {
  const chains: Record<string, ScanObservation> = {};
  for (const entry of entries) {
    const old = previous?.scope === scope ? previous.chains[entry.assetId] : undefined;
    if (!old) {
      chains[entry.assetId] = { height: entry.stale ? null : entry.scannedHeight, since: now, advancedAt: null };
    } else if (entry.stale) {
      chains[entry.assetId] = old;
    } else if (old.height === null || entry.scannedHeight < old.height
      || (entry.grin?.phase === 'waiting-for-birth' && entry.scannedHeight !== old.height)) {
      // A first fresh sample, restarted scan or newly queued origin sets a baseline.
      chains[entry.assetId] = { height: entry.scannedHeight, since: now, advancedAt: null };
    } else if (entry.scannedHeight > old.height) {
      chains[entry.assetId] = { ...old, height: entry.scannedHeight, advancedAt: now };
    } else {
      chains[entry.assetId] = old;
    }
  }
  return { scope, chains };
}
export function scanProgressStatus(entry: ScanEntry, observation: ScanObservation, now: number) {
  return {
    status: entry.stale ? 'unavailable' : observation.advancedAt === null ? 'waiting' : 'observed-advance',
    seconds: Math.max(0, Math.floor((now - (observation.advancedAt ?? observation.since)) / 1000)),
    remainingBlocks: Math.max(0, entry.blockchainHeight - entry.scannedHeight),
  };
}
