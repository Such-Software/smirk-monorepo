import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import type { NativePairId } from '@smirk/core';
import { takerFundsMayHaveLeft, takerOutcome } from './native-follower-progress';
import type { NativeSwapSessionView } from './native-swap-session';

const prefix = 'smirk.swap-reminder.v1.';
type View = Pick<NativeSwapSessionView, 'taker' | 'takerTerms' | 'closed'>;
export interface SwapReminder { pair: NativePairId; funded: boolean; recoverable: boolean; expires: number | null }

// Match a verified restored claim to its own reminder without recording the transaction ID.
function depositTag(scope: string, txid: unknown): string | undefined {
  if (typeof txid !== 'string' || !/^[a-f0-9]{64}$/.test(txid)) return;
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(['smirk.swap-reminder.deposit.v1', scope, txid]))));
}

export function clearRecoveredReminder(storage: Storage, scope: string, view: NativeSwapSessionView['followerRecovery']): void {
  if (view?.phase !== 'completed' || view.claimCredit?.state !== 'verified') return;
  const tag = depositTag(scope, view.metadata.signedDeposit?.transaction32);
  if (!tag) return;
  const prefix = scopePrefix(scope);
  for (let i = storage.length - 1; i >= 0; --i) {
    const key = storage.key(i);
    if (key?.startsWith(prefix) && readMarker(storage.getItem(key))?.tag === tag) storage.removeItem(key);
  }
}

function scopePrefix(scope: string): string { return prefix + encodeURIComponent(scope) + '.'; }

// A random local reminder ID distinguishes simultaneous trades without storing protocol IDs.
export function updateSwapReminder(storage: Storage, scope: string, pair: NativePairId, view: View, now: number): void {
  const taker = view.taker;
  if (!taker?.reminderId || taker.phase === 'selected') return;
  const key = scopePrefix(scope) + taker.reminderId;
  const expires = view.takerTerms?.fundingDeadline ?? taker.tradeDeadline;
  const funded = takerFundsMayHaveLeft(taker);
  const outcome = takerOutcome(taker, pair.split('-')[1]!.toUpperCase(), view.closed, now, expires);
  if (outcome.kind === 'complete') { storage.removeItem(key); return; }
  const previous = readMarker(storage.getItem(key));
  if (!funded && !previous?.funded && outcome.kind !== 'in-progress') { storage.removeItem(key); return; }
  const recoverable = funded || !!previous?.recoverable || taker.backupVersion === 'base' || taker.backupVersion === 'signed';
  const tag = previous?.tag ?? depositTag(scope, taker.signedDeposit?.txid32);
  const next = JSON.stringify({pair, recoverable, ...(tag ? {tag} : {}), funded: funded || !!previous?.funded, expires});
  if (next !== storage.getItem(key)) storage.setItem(key, next);
}

function readMarker(text: string | null): (SwapReminder & {tag?:string}) | null {
  if (!text) return null;
  try {
    const row = JSON.parse(text);
    return row && typeof row.pair === 'string' && /^(btc|ltc)-(wow|xmr)$/.test(row.pair)
      && typeof row.recoverable === 'boolean' && typeof row.funded === 'boolean' && (row.expires === null || Number.isSafeInteger(row.expires)) ? row : null;
  } catch { return null; }
}

export function readSwapReminder(storage: Storage, scope: string, now: number): SwapReminder | null {
  const start = scopePrefix(scope);
  let result: SwapReminder | null = null;
  for (let i = storage.length - 1; i >= 0; --i) {
    const key = storage.key(i);
    if (!key?.startsWith(start)) continue;
    const marker = readMarker(storage.getItem(key));
    if (!marker || (!marker.funded && marker.expires !== null && marker.expires <= now)) { storage.removeItem(key); continue; }
    if (!result || marker.funded) result = marker;
  }
  return result;
}

// v0.3.2 kept one wallet-level hint in extension storage. It has no backend or trade ID.
export const LEGACY_SWAP_RESUME_KEY = 'smirk.swap-resume.v1';
export interface LegacySwapReminder { fingerprint: string; pair: string; supportedPair: NativePairId | null; funded: boolean; savedAt: number }

export function legacySwapReminder(value: unknown, fingerprint: string): LegacySwapReminder | null {
  if (!value || typeof value !== 'object' || !/^[a-zA-Z0-9_-]{1,128}$/.test(fingerprint)) return null;
  const row = value as Record<string, unknown>;
  if (row.schema !== 1 || row.fingerprint !== fingerprint || typeof row.pair !== 'string' || !/^[a-z]{3}-[a-z]{3}$/.test(row.pair)
      || typeof row.fundsMayHaveLeft !== 'boolean' || !Number.isSafeInteger(row.savedAt)) return null;
  const pair = row.pair;
  return { fingerprint, pair, supportedPair: /^(btc|ltc)-(wow|xmr)$/.test(pair) ? pair as NativePairId : null,
    funded: row.fundsMayHaveLeft, savedAt: row.savedAt as number };
}

function dismissalKey(marker: LegacySwapReminder) { return 'smirk.swap-reminder.legacy-dismissed.' + marker.fingerprint; }
function dismissalValue(marker: LegacySwapReminder) { return JSON.stringify([marker.pair, marker.savedAt, marker.funded]); }

export function dismissLegacySwapReminder(storage: Storage, marker: LegacySwapReminder): void {
  storage.setItem(dismissalKey(marker), dismissalValue(marker));
}

export async function readLegacySwapReminder(local: Pick<chrome.storage.StorageArea, 'get'>, fingerprint: string, dismissals: Storage): Promise<LegacySwapReminder | null> {
  const rows = await local.get(LEGACY_SWAP_RESUME_KEY);
  const marker = legacySwapReminder(rows[LEGACY_SWAP_RESUME_KEY], fingerprint);
  if (!marker) return null;
  try { if (dismissals.getItem(dismissalKey(marker)) === dismissalValue(marker)) return null; } catch { /* Keep the hint visible. */ }
  return marker;
}
