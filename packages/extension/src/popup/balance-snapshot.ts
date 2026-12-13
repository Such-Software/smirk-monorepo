/**
 * Balance snapshot cache: persist the last-seen balances + prices in
 * `chrome.storage.session` so a reopened popup paints instantly instead of
 * flashing zeros while the network refresh runs. BigInt balances are stored as
 * strings (JSON can't carry BigInt) and revived on read. Extracted verbatim from
 * index.tsx; `readBalanceSnapshot`/`writeBalanceSnapshot` are the public API.
 */

import type { Balances, Prices } from '@smirk/core';

import { sessionStorage } from './singletons';

const BALANCE_SNAPSHOT_KEY = 'smirk_balance_snapshot_v3';
const BALANCE_SNAPSHOT_TTL_MS = 10 * 60 * 1000;

interface SerializedAssetBalance {
  confirmed: string;
  pending: string;
  locked?: string;
  error?: string;
  stale?: boolean;
  observedAt?: number;
  scanProgress?: NonNullable<Balances[keyof Balances]['scanProgress']>;
  verifiedSpentInputs?: string[];
}

type SerializedBalances = Record<keyof Balances, SerializedAssetBalance>;

interface SerializedBalanceSnapshotEntry {
  fingerprint: string;
  /** Active backend base URL this snapshot was fetched against. A flat<->namespaced
   *  (or any cross-instance) backend switch keeps the SAME wallet fingerprint, so
   *  keying on fingerprint alone would paint the old backend's numbers against the
   *  new one. Validated on read; a mismatch returns null. Matches the base-URL
   *  keying in `@smirk/core`'s capabilities-cache. */
  backendUrl: string;
  balances: SerializedBalances;
  prices: Prices | null;
  cachedAt: number;
}

function serializeAssetBalance(b: Balances[keyof Balances]): SerializedAssetBalance {
  const out: SerializedAssetBalance = {
    confirmed: b.confirmed.toString(),
    pending: b.pending.toString(),
  };
  if (b.locked !== undefined) out.locked = b.locked.toString();
  if (!b.observedAt && !b.error) out.error = 'Not observed';
  if (b.stale) out.stale = true;
  if (b.observedAt !== undefined) out.observedAt = b.observedAt;
  if (b.error !== undefined) out.error = b.error;
  if (b.scanProgress !== undefined) out.scanProgress = b.scanProgress;
  if (b.verifiedSpentInputs !== undefined) out.verifiedSpentInputs = b.verifiedSpentInputs;
  return out;
}

function deserializeAssetBalance(s: SerializedAssetBalance): Balances[keyof Balances] {
  const out: Balances[keyof Balances] = {
    confirmed: BigInt(s.confirmed),
    pending: BigInt(s.pending),
  };
  if (s.locked !== undefined) out.locked = BigInt(s.locked);
  if (s.stale) out.stale = true;
  if (s.observedAt !== undefined) out.observedAt = s.observedAt;
  if (s.error !== undefined) out.error = s.error;
  if (s.scanProgress !== undefined) {
    out.scanProgress = s.scanProgress.grin
      ? { ...s.scanProgress, grin: { ...s.scanProgress.grin, sampleStale: true } }
      : s.scanProgress;
  }
  if (s.verifiedSpentInputs !== undefined) out.verifiedSpentInputs = s.verifiedSpentInputs;
  return out;
}

export async function readBalanceSnapshot(
  walletFingerprint: string,
  backendUrl: string,
): Promise<{ balances: Balances; prices: Prices | null; cachedAt: number } | null> {
  try {
    const raw = await sessionStorage.get(BALANCE_SNAPSHOT_KEY);
    if (!raw || typeof raw !== 'object') return null;
    const entry = raw as SerializedBalanceSnapshotEntry;
    if (entry.fingerprint !== walletFingerprint) return null;
    // Reject a snapshot fetched against a different backend: the same wallet on a
    // new instance must NOT paint the previous backend's balances.
    if (entry.backendUrl !== backendUrl) return null;
    if (!Number.isFinite(entry.cachedAt) || entry.cachedAt > Date.now() || Date.now() - entry.cachedAt > BALANCE_SNAPSHOT_TTL_MS) return null;
    if (!entry.balances) return null;
    const balances = {
      btc: deserializeAssetBalance(entry.balances.btc),
      ltc: deserializeAssetBalance(entry.balances.ltc),
      xmr: deserializeAssetBalance(entry.balances.xmr),
      wow: deserializeAssetBalance(entry.balances.wow),
      grin: deserializeAssetBalance(entry.balances.grin),
    };
    for (const b of Object.values(balances)) {
      if (!b.error && (!b.observedAt || b.observedAt > Date.now() || Date.now() - b.observedAt > BALANCE_SNAPSHOT_TTL_MS)) {
        // One expired coin must not hide other current observations.
        b.error = 'Balance expired';
        b.confirmed = b.pending = 0n;
        delete b.observedAt;
        delete b.locked;
        delete b.scanProgress;
        delete b.verifiedSpentInputs;
      }
    }
    if (!Object.values(balances).some(b => !b.error && b.observedAt)) return null;
    return {
      balances,
      prices: entry.prices,
      cachedAt: entry.cachedAt,
    };
  } catch (e) {
    console.warn('[smirk] balance snapshot read failed', e);
    return null;
  }
}

export async function writeBalanceSnapshot(
  walletFingerprint: string,
  backendUrl: string,
  balances: Balances,
  prices: Prices | null,
): Promise<void> {
  const entry: SerializedBalanceSnapshotEntry = {
    fingerprint: walletFingerprint,
    backendUrl,
    balances: {
      btc: serializeAssetBalance(balances.btc),
      ltc: serializeAssetBalance(balances.ltc),
      xmr: serializeAssetBalance(balances.xmr),
      wow: serializeAssetBalance(balances.wow),
      grin: serializeAssetBalance(balances.grin),
    },
    prices,
    // Skipped rows have no observation. Never extend a cached value on retry.
    cachedAt: Math.max(0, ...Object.values(balances).map(b => b.observedAt ?? 0)),
  };
  try {
    await sessionStorage.set(BALANCE_SNAPSHOT_KEY, entry);
  } catch (e) {
    console.warn('[smirk] balance snapshot write failed', e);
  }
}

/** Drop the persisted snapshot. Call on a backend switch so the next unlock can't
 *  paint the previous backend's balances (the backend-URL guard on read already
 *  rejects a mismatch; clearing is belt-and-suspenders and frees the slot). */
export async function clearBalanceSnapshot(): Promise<void> {
  try {
    await sessionStorage.remove(BALANCE_SNAPSHOT_KEY);
  } catch {
    /* best-effort */
  }
}
