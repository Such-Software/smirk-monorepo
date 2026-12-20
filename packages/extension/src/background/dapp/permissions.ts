/**
 * `OriginPermissionStore` backed by `chrome.storage.local`. Each
 * origin gets its own key so concurrent reads/writes don't fight
 * over a single JSON blob.
 *
 * **MV3 storage semantics.** `chrome.storage.local` survives SW
 * eviction (unlike in-memory Maps), so granted permissions persist
 * across browser restarts. Quota is 10 MiB total; each permission
 * record is ~200 bytes, supports ~50k origins before that matters.
 */

import { sameGrant } from '@such-software/smirk-dapp-api';
import type {
  OriginPermission,
  OriginPermissionStore,
} from '@such-software/smirk-dapp-api';

const WALLET_EPOCH = 'smirk:dapp:wallet-epoch';
const KEY_PREFIX = 'smirk:dapp:origin:';

function keyFor(origin: string): string {
  return `${KEY_PREFIX}${origin}`;
}

// The popup, settings and MV3 worker share a storage area but run in
// different contexts. Serialize the read/write pair with revocation.
let pending: Promise<unknown> = Promise.resolve();
async function exclusive<T>(work: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks) return await navigator.locks.request(WALLET_EPOCH, work);
  // Single-context shims with no Web Locks API.
  const next = pending.then(work, work);
  pending = next;
  return next;
}

export async function grantEpoch(): Promise<number> {
  const value = (await chrome.storage.local.get(WALLET_EPOCH))[WALLET_EPOCH];
  if (value === undefined) return 0;
  if (!Number.isSafeInteger(value) || value < 0) throw Error('Wallet grant history is unavailable.');
  return value;
}

/** Revoke even malformed grants and invalidate approvals awaiting user input. */
export async function clearWalletGrants(): Promise<void> {
  await exclusive(async () => {
    const keys = Object.keys(await chrome.storage.local.get(null)).filter(key => key.startsWith(KEY_PREFIX));
    await chrome.storage.local.set({ [WALLET_EPOCH]: (await grantEpoch()) + 1 });
    if (keys.length) await chrome.storage.local.remove(keys);
  });
}

export function chromeStoragePermissionStore(epoch?: number): OriginPermissionStore {
  async function checkWallet(): Promise<void> {
    if (epoch !== undefined && epoch !== await grantEpoch()) throw Error('Wallet permissions changed.');
  }
  return {
    async get(origin) {
      await checkWallet();
      const key = keyFor(origin);
      const result = await chrome.storage.local.get(key);
      return (result[key] as OriginPermission | undefined) ?? null;
    },

    async set(perm) {
      await exclusive(async () => {
        const existing = await this.get(perm.origin);
        const merged = existing ? { ...perm, grantedAt: existing.grantedAt } : perm;
        await chrome.storage.local.set({ [keyFor(perm.origin)]: merged });
      });
    },

    async replaceIfCurrent(expected, next) {
      return exclusive(async () => {
        const current = await this.get(next.origin);
        if (!sameGrant(current, expected)) return false;
        const lastUsedAt = Math.max(current?.lastUsedAt ?? 0, next.lastUsedAt);
        await chrome.storage.local.set({ [keyFor(next.origin)]: { ...next, lastUsedAt } });
        return true;
      });
    },

    async remove(origin) {
      await exclusive(async () => { await checkWallet(); await chrome.storage.local.remove(keyFor(origin)); });
    },

    async list() {
      const all = await chrome.storage.local.get(null);
      const out: OriginPermission[] = [];
      for (const [k, v] of Object.entries(all)) {
        if (!k.startsWith(KEY_PREFIX)) continue;
        // Settings renders this list, so one corrupt value under the
        // prefix must not take the whole screen down with it.
        if (!v || typeof v !== 'object') continue;
        if (typeof (v as OriginPermission).origin !== 'string') continue;
        out.push(v as OriginPermission);
      }
      // Most-recently-used first: matches the Settings UI's expected
      // sort order without forcing every caller to re-sort.
      out.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
      return out;
    },
  };
}
