/**
 * The premium invoice the user was last sent to pay, remembered per wallet.
 *
 * Opening the checkout opens a tab, and opening a tab closes the popup. Without
 * this, the invoice id existed only in the popup's memory, so coming back after
 * paying left nothing to redeem: the user had paid and the wallet had forgotten
 * what for. The backend keeps a paid invoice redeemable until used, so all the
 * wallet has to do is remember which one.
 *
 * Bound to the wallet fingerprint for the same reason the send journal is: an
 * invoice is bound server-side to the account that minted it, and another seed
 * on this browser profile could not redeem it anyway.
 */

import type { PendingPremiumInvoice } from '@smirk/core';

const KEY = 'smirk_premium_pending_v1';

function scoped(fingerprint: string): string {
  return `${KEY}:${fingerprint}`;
}

/** Only an absent record means no invoice. Never erase on a failed read. */
export async function loadPendingPremium(
  fingerprint: string | undefined,
): Promise<PendingPremiumInvoice | null> {
  if (!fingerprint) throw new Error('Wallet unavailable.');
  const key = scoped(fingerprint);
  const v = (await chrome.storage.local.get(key))[key] as PendingPremiumInvoice | undefined;
  if (v === undefined) return null;
  if (!v || typeof v.invoiceId !== 'string' || !v.invoiceId || typeof v.apiBase !== 'string' ||
      typeof v.payTo !== 'string' || !Number.isSafeInteger(v.createdAt) ||
      (v.payOptions !== undefined && !Array.isArray(v.payOptions))) throw new Error('Unreadable invoice.');
  return v;
}

async function withInvoiceLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  // Serialize popup and tab mutations where Web Locks are available.
  return globalThis.navigator?.locks ? navigator.locks.request(key, action) : action();
}

export async function savePendingPremium(
  fingerprint: string | undefined,
  pending: PendingPremiumInvoice,
): Promise<void> {
  if (!fingerprint) throw new Error('Wallet unavailable.');
  const key = scoped(fingerprint);
  await withInvoiceLock(key, async () => {
    if (await loadPendingPremium(fingerprint)) throw new Error('Review your existing invoice first.');
    await chrome.storage.local.set({ [key]: pending });
    const saved = await loadPendingPremium(fingerprint);
    if (saved?.invoiceId !== pending.invoiceId || saved.apiBase !== pending.apiBase ||
        saved.createdAt !== pending.createdAt || saved.payTo !== pending.payTo) throw new Error('Invoice save failed.');
  });
}

/** Only Forget Wallet may remove without an exact invoice match. */
export async function clearPendingPremium(
  fingerprint: string | undefined, expected?: PendingPremiumInvoice,
): Promise<void> {
  if (!fingerprint) return;
  const key = scoped(fingerprint);
  await withInvoiceLock(key, async () => {
    if (expected) {
      const saved = await loadPendingPremium(fingerprint);
      if (saved?.invoiceId !== expected.invoiceId || saved.apiBase !== expected.apiBase ||
          saved.createdAt !== expected.createdAt) throw new Error('Invoice changed.');
    }
    await chrome.storage.local.remove(key);
    if (await loadPendingPremium(fingerprint)) throw new Error('Invoice removal failed.');
  });
}
