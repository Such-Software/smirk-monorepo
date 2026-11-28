/**
 * A reminder that survives a wallet lock and a browser restart: this wallet had a taker swap that was not finished.
 * It holds no amounts, keys, transaction IDs or swap identifiers, only the wallet fingerprint, the pair and whether
 * our coin may already be locked. It grants nothing. Resuming reloads the swap from its recovery file, and the
 * recovery view re-checks chain evidence before it offers any money action.
 */
import { takerFundsMayHaveLeft, takerOutcome } from './native-follower-progress';
import type { NativeFollowerView } from './native-follower-coordinator';

export const SWAP_RESUME_KEY = 'smirk.swap-resume.v1';
export interface SwapResumeMarker { readonly schema: 1; readonly fingerprint: string; readonly pair: string; readonly fundsMayHaveLeft: boolean; readonly savedAt: number }
export interface SwapResumeStorage { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void>; remove(key: string): Promise<void> }
export function chromeSwapResumeStorage(): SwapResumeStorage | null {
  const local = (globalThis as { chrome?: typeof chrome }).chrome?.storage?.local;
  if (!local) return null;
  return { async get(key) { return (await local.get(key))[key]; }, async set(key, value) { await local.set({ [key]: value }); }, async remove(key) { await local.remove(key); } };
}
function parse(value: unknown): SwapResumeMarker | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (row.schema !== 1 || typeof row.fingerprint !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(row.fingerprint) || typeof row.pair !== 'string' || !/^[a-z]{3}-[a-z]{3}$/.test(row.pair)
    || typeof row.fundsMayHaveLeft !== 'boolean' || !Number.isSafeInteger(row.savedAt)) return null;
  return Object.freeze({ schema: 1, fingerprint: row.fingerprint, pair: row.pair, fundsMayHaveLeft: row.fundsMayHaveLeft, savedAt: row.savedAt as number });
}
export type ResumeDecision = 'keep' | 'clear' | 'none';
/**
 * What the live taker means for the reminder. A swap that never left the wallet and stopped needs none; a finished
 * swap clears it; anything that may hold our coin keeps it until the swap completes.
 */
export function resumeDecision(taker: NativeFollowerView | null, q: string, closed: boolean, nowSec: number, deadlineSec: number | null): ResumeDecision {
  if (!taker) return 'none';
  const outcome = takerOutcome(taker, q, closed, nowSec, deadlineSec);
  if (outcome.kind === 'complete') return 'clear';
  if (!takerFundsMayHaveLeft(taker) && outcome.kind !== 'in-progress') return 'clear';
  return taker.phase === 'selected' ? 'none' : 'keep';
}
export async function writeSwapResume(storage: SwapResumeStorage, fingerprint: string, pair: string, fundsMayHaveLeft: boolean, now = Date.now()): Promise<void> {
  const previous = parse(await storage.get(SWAP_RESUME_KEY));
  // Once our coin may be locked the reminder never weakens, even if a later view no longer shows the deposit.
  await storage.set(SWAP_RESUME_KEY, { schema: 1, fingerprint, pair, fundsMayHaveLeft: fundsMayHaveLeft || Boolean(previous && previous.fingerprint === fingerprint && previous.fundsMayHaveLeft), savedAt: now });
}
export async function readSwapResume(storage: SwapResumeStorage, fingerprint: string): Promise<SwapResumeMarker | null> {
  const marker = parse(await storage.get(SWAP_RESUME_KEY));
  return marker && marker.fingerprint === fingerprint ? marker : null;
}
export async function clearSwapResume(storage: SwapResumeStorage, fingerprint: string): Promise<void> {
  const marker = parse(await storage.get(SWAP_RESUME_KEY));
  if (marker && marker.fingerprint === fingerprint) await storage.remove(SWAP_RESUME_KEY);
}
