/** Pure rules for extending an unlocked session in place for a swap. */
export interface ExpiringCache { readonly expiresAtMs: number }
/** The cache entry with a later expiry, or null when it must be left alone. Never shortens, never invents an entry. */
export function extendedCacheEntry<T extends ExpiringCache>(entry: T | null, expiresAtMs: number): T | null {
  if (!entry || !Number.isFinite(expiresAtMs) || !Number.isFinite(entry.expiresAtMs) || expiresAtMs <= entry.expiresAtMs) return null;
  return { ...entry, expiresAtMs };
}
/*
 * Lock paths that read the session deadline: the window's lock timer (wallet.sessionExpiresAtMs, re-armed on every session-cache change,
 * which rewrites that field from the cache), the session cache itself (restore), background dm-watch and the dapp provider cache.
 * An extension must land in the cache too, or the next cache write would shrink it again.
 */
