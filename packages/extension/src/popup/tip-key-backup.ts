/**
 * Encrypted per-tip recovery material in client-local storage.
 *
 * Tip keys are generated independently of the wallet seed. The wallet's BTC
 * key decrypts an existing backup; restoring the seed cannot recreate a missing
 * record. Extension and desktop profiles keep separate local stores, with no
 * automatic cross-device backup synchronization.
 *
 * The backend holds a separately encrypted claim copy. A complete public-tip
 * link, including its fragment, can open that copy while it remains available.
 * A directed tip's recipient-encrypted copy does not provide sender recovery.
 *
 * Key material and public-link fragments stay encrypted at rest. Legacy clear
 * fragments migrate only after authenticating the owning wallet. Funding must
 * await backup persistence. A signed funding candidate remains available for reconciliation.
 */

import { sha256 } from '@noble/hashes/sha256';
import { encrypt, decrypt, bytesToHex, hexToBytes } from '@smirk/core';

import { walletKeystore } from './singletons';

const STORAGE_PREFIX = 'smirk:tip-key-backup:';

/** Asset-tagged record so the recovery flow knows how to interpret
 *  `keyMaterialHex` per chain. */
export interface TipKeyBackup {
  tipId: string;
  asset: 'btc' | 'ltc' | 'xmr' | 'wow' | 'grin';
  /** Address where the funds live (or commitment hex for Grin). */
  tipAddress: string;
  amount: number;
  /** Locally signed funding transaction. Its presence does not establish relay acceptance. */
  fundingTxid?: string;
  fundingBackendUrl?: string;
  createdAt: number;
  isPublic: boolean;
  /** Hex-encoded ciphertext of the per-asset key material. For
   *  BTC/LTC: 32-byte secp256k1 private key. For XMR/WOW: 32-byte
   *  Monero spend key. For Grin: JSON-encoded
   *  GrinVoucherEncryptionData (blind + commitment + proof +
   *  n_child + amount + features). */
  keyCiphertextHex: string;
  /**
   * Hex-encoded ciphertext (same wallet-derived key as
   * `keyCiphertextHex`) of the base64url URL fragment key used to
   * derive the per-tip share URL
   * (`https://smirk.cash/tip/{id}#{fragment}`). Public tips only.
   * Without it the sender can't reconstruct the share URL after
   * popup close: the fragment isn't persisted server-side by design
   * (it's the secret that decrypts the backend's `encrypted_key`
   * payload, must never leave the client). v0.2.4 stored the
   * equivalent in IndexedDB `pendingTips`; v0.3 lost the affordance
   * until 2026-06-04 when the Sent Tips ready-to-share surface
   * needed it. Older backups (pre-2026-06-04) have no fragment at
   * all; those tips can still be clawed back, just no Copy URL.
   */
  urlFragmentCiphertextHex?: string;
  /**
   * The PLAINTEXT fragment. Two meanings, both handled by the read
   * helpers below:
   *   - on a record straight out of storage: a pre-2026-08 backup,
   *     written before the fragment was encrypted at rest (see the
   *     file header). Still readable, and re-written in the
   *     encrypted form on the next read.
   *   - on a record RETURNED by `listTipKeyBackups` /
   *     `getTipKeyBackup`: the decrypted fragment, hydrated in
   *     memory for an unlocked wallet so share-URL call sites keep
   *     reading one field.
   * Never written in this form.
   */
  urlFragmentEncoded?: string;
  /** Unix seconds after which the sender may reclaim (v0.3.1 composer).
   *  Advisory: a tip stays claimable until a reclaim runs. */
  expiresAt?: number;
  /** For a tip delivered to an npub: who it went to, for display. */
  recipientDisplay?: string;
}

/** Derive the symmetric encryption key from the wallet's BTC private
 *  key. Stable across sessions for the same wallet: restoring from
 *  seed recovers the same key. */
function deriveStorageKey(btcPrivateKey: Uint8Array): Uint8Array {
  return sha256(btcPrivateKey);
}

/** The fragment is base64url text; seal it under the same key as the
 *  key material. */
function encryptFragment(fragment: string, storageKey: Uint8Array): string {
  return bytesToHex(encrypt(new TextEncoder().encode(fragment), storageKey));
}

function decryptFragment(ciphertextHex: string, storageKey: Uint8Array): string {
  return new TextDecoder().decode(decrypt(hexToBytes(ciphertextHex), storageKey));
}

/** Storage key of the wallet unlocked RIGHT NOW, or null when locked.
 *  Every read site already runs behind an unlocked wallet, so resolving
 *  the key here keeps their call signatures unchanged; a locked wallet
 *  legitimately gets no fragment back. */
async function activeStorageKey(): Promise<Uint8Array | null> {
  try {
    const state = await walletKeystore.getState();
    if (state.kind !== 'unlocked') return null;
    const btcPrivateKey = state.wallet.keys?.btc?.privateKey;
    return btcPrivateKey ? deriveStorageKey(btcPrivateKey) : null;
  } catch (err) {
    console.warn('[tip-key-backup] failed to read wallet state:', err);
    return null;
  }
}

/** Upgrade a pre-2026-08 record whose fragment sat next to the
 *  ciphertext in cleartext. Best effort: on failure the legacy record
 *  stays as it is and the next read tries again. */
async function rewriteLegacyFragment(
  record: TipKeyBackup,
  storageKey: Uint8Array,
): Promise<void> {
  if (!record.urlFragmentEncoded) return;
  // Only the OWNING wallet may re-key a record. Backups are keyed by
  // tipId, not by wallet, so a re-imported DIFFERENT seed lists the
  // previous wallet's rows too, and re-encrypting one under the wrong
  // key would lose that share URL for good. The key ciphertext is
  // authenticated, so a clean decrypt is the proof.
  try {
    decrypt(hexToBytes(record.keyCiphertextHex), storageKey);
  } catch {
    return;
  }
  try {
    const upgraded: TipKeyBackup = { ...record };
    delete upgraded.urlFragmentEncoded;
    upgraded.urlFragmentCiphertextHex = encryptFragment(
      record.urlFragmentEncoded,
      storageKey,
    );
    await chrome.storage.local.set({
      [`${STORAGE_PREFIX}${record.tipId}`]: upgraded,
    });
  } catch (err) {
    console.warn('[tip-key-backup] failed to re-encrypt a legacy fragment:', err);
  }
}

/** In-memory view of a stored record with `urlFragmentEncoded` filled
 *  in, migrating the legacy plaintext form on the way past. */
async function hydrateFragment(
  record: TipKeyBackup,
  storageKey: Uint8Array | null,
): Promise<TipKeyBackup> {
  if (record.urlFragmentEncoded) {
    // Legacy record: readable as-is, and this read is the "next touch"
    // that upgrades it.
    if (storageKey) await rewriteLegacyFragment(record, storageKey);
    return record;
  }
  if (!record.urlFragmentCiphertextHex || !storageKey) return record;
  try {
    return {
      ...record,
      urlFragmentEncoded: decryptFragment(record.urlFragmentCiphertextHex, storageKey),
    };
  } catch (err) {
    // Wrong seed or tampered storage. The tip is still clawback-able
    // via keyCiphertextHex; only the share URL is unavailable.
    console.warn('[tip-key-backup] failed to decrypt url fragment:', err);
    return record;
  }
}

/** Save and verify the encrypted recovery record before the caller funds a tip.
 *  A rejected or mismatched acknowledgement stops funding. Any written record
 *  stays in place for recovery; this function never removes it on failure. */
export async function storeTipKeyBackup(params: {
  tipId: string;
  asset: TipKeyBackup['asset'];
  tipAddress: string;
  amount: number;
  isPublic: boolean;
  /** Raw per-asset key material, encrypted before storage. */
  keyMaterial: Uint8Array;
  btcPrivateKey: Uint8Array;
  /** For public tips: the URL fragment used to encrypt the backend's
   *  `encrypted_key`. Required to reconstruct the share URL after
   *  popup close. Undefined for directed tips (which use the
   *  recipient's pubkey for encryption: no URL needed). */
  urlFragmentEncoded?: string;
}): Promise<Readonly<TipKeyBackup>> {
  let record: TipKeyBackup;
  try {
    const storageKey = deriveStorageKey(params.btcPrivateKey);
    const ciphertext = encrypt(params.keyMaterial, storageKey);
    record = {
      tipId: params.tipId,
      asset: params.asset,
      tipAddress: params.tipAddress,
      amount: params.amount,
      createdAt: Date.now(),
      isPublic: params.isPublic,
      keyCiphertextHex: bytesToHex(ciphertext),
      ...(params.urlFragmentEncoded
        ? {
            urlFragmentCiphertextHex: encryptFragment(
              params.urlFragmentEncoded,
              storageKey,
            ),
          }
        : {}),
    };
  } catch {
    throw new Error('Could not encrypt the tip recovery backup. Funding stopped.');
  }

  const key = `${STORAGE_PREFIX}${params.tipId}`;
  // Snapshot the primitive values before giving the record to the adapter.
  const expected = Object.entries(record);
  try {
    await chrome.storage.local.set({ [key]: record });
  } catch {
    throw new Error('Could not save the encrypted tip recovery backup. Funding stopped.');
  }

  let saved: unknown;
  try {
    const result = await chrome.storage.local.get(key);
    saved = result[key];
  } catch {
    throw new Error('Could not read back the encrypted tip recovery backup. Funding stopped.');
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)
      || Object.keys(saved).length !== expected.length
      || !expected.every(([field, value]) => Object.prototype.hasOwnProperty.call(saved, field)
        && (saved as Record<string, unknown>)[field] === value)) {
    throw new Error('The saved tip recovery backup did not match. Funding stopped.');
  }
  return Object.freeze(Object.fromEntries(expected) as TipKeyBackup);
}

/** Keep the exact signed candidate beside the verified recovery key before starting a relay request. */
export async function recordTipFundingCandidate(backup: Readonly<TipKeyBackup>, txid: string, backendUrl: string): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(txid)) throw new Error('Invalid signed tip funding transaction ID.');
  const key = STORAGE_PREFIX + backup.tipId;
  const matches = (stored: unknown, expected: Readonly<TipKeyBackup>) =>
    !!stored && typeof stored === 'object' && Object.keys(stored).length === Object.keys(expected).length &&
    Object.entries(expected).every(([name, value]) => (stored as Record<string, unknown>)[name] === value);
  const current = (await chrome.storage.local.get(key))[key];
  if (!matches(current, backup)) throw new Error('The tip recovery record changed before submission.');
  const next = Object.freeze({ ...backup, fundingTxid: txid, fundingBackendUrl: backendUrl });
  await chrome.storage.local.set({ [key]: { ...next } });
  if (!matches((await chrome.storage.local.get(key))[key], next)) {
    throw new Error('Could not verify the signed tip funding record. Submission stopped.');
  }
}

/** Record display metadata (expiry, recipient) on an existing backup. Neither
 *  field is secret. A missing record or a storage failure is ignored, like
 *  every write in this file: the tip itself is already funded. */
export async function annotateTipKeyBackup(
  tipId: string,
  meta: { expiresAt?: number; recipientDisplay?: string },
): Promise<void> {
  try {
    const key = `${STORAGE_PREFIX}${tipId}`;
    const got = (await chrome.storage.local.get(key)) as Record<string, TipKeyBackup | undefined>;
    const record = got[key];
    if (!record) return;
    await chrome.storage.local.set({
      [key]: {
        ...record,
        ...(meta.expiresAt ? { expiresAt: meta.expiresAt } : {}),
        ...(meta.recipientDisplay ? { recipientDisplay: meta.recipientDisplay } : {}),
      },
    });
  } catch (err) {
    console.warn('[tip-key-backup] failed to annotate:', err);
  }
}

/** Erase the recovery material only after its owner has verified final settlement. */
export async function removeTipKeyBackup(tipId: string): Promise<void> {
  try {
    await chrome.storage.local.remove(`${STORAGE_PREFIX}${tipId}`);
  } catch (err) {
    console.warn('[tip-key-backup] failed to remove:', err);
  }
}

/** List all locally-stored tip backups. Used by the Sent Tips UI
 *  to surface orphan drafts (backend lost the row but we have the
 *  key locally) and to reconcile against backend `getSentSocialTips`.
 *  Returned records carry the DECRYPTED `urlFragmentEncoded` when the
 *  wallet is unlocked; pass `btcPrivateKey` to be explicit about which
 *  wallet, otherwise the currently-unlocked one is used. */
export async function listTipKeyBackups(
  btcPrivateKey?: Uint8Array,
): Promise<TipKeyBackup[]> {
  try {
    const all = await chrome.storage.local.get(null);
    const storageKey = btcPrivateKey
      ? deriveStorageKey(btcPrivateKey)
      : await activeStorageKey();
    const out: TipKeyBackup[] = [];
    for (const [k, v] of Object.entries(all)) {
      if (!k.startsWith(STORAGE_PREFIX)) continue;
      out.push(await hydrateFragment(v as TipKeyBackup, storageKey));
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  } catch (err) {
    console.warn('[tip-key-backup] failed to list:', err);
    return [];
  }
}

/** Decrypt a stored backup's key material. Throws on bad key (which
 *  means the user is restoring with a different seed, or the local
 *  storage was tampered with; either way the recovery flow should
 *  surface the failure). */
export function decryptTipKeyBackup(
  backup: TipKeyBackup,
  btcPrivateKey: Uint8Array,
): Uint8Array {
  const storageKey = deriveStorageKey(btcPrivateKey);
  return decrypt(hexToBytes(backup.keyCiphertextHex), storageKey);
}

/** Decrypt a stored backup's share-URL fragment (public tips only).
 *  Returns null when the record has no fragment or it can't be read
 *  with this wallet's key. Call sites holding the unlocked wallet can
 *  use this instead of relying on the hydrated field. */
export function decryptTipKeyBackupFragment(
  backup: TipKeyBackup,
  btcPrivateKey: Uint8Array,
): string | null {
  // Pre-2026-08 record: the fragment is already in the clear.
  if (backup.urlFragmentEncoded) return backup.urlFragmentEncoded;
  if (!backup.urlFragmentCiphertextHex) return null;
  try {
    return decryptFragment(
      backup.urlFragmentCiphertextHex,
      deriveStorageKey(btcPrivateKey),
    );
  } catch (err) {
    console.warn('[tip-key-backup] failed to decrypt url fragment:', err);
    return null;
  }
}

/** Public asset discriminator only. Restore gates call this before any fragment
 * hydration or private-key access. Storage failures propagate as refusals. */
export async function getTipKeyBackupAsset(tipId: string): Promise<TipKeyBackup['asset'] | null> {
  const result = await chrome.storage.local.get(`${STORAGE_PREFIX}${tipId}`);
  const value = result[`${STORAGE_PREFIX}${tipId}`] as { asset?: unknown } | undefined;
  if (!value) return null;
  if (typeof value.asset !== 'string' || !['btc', 'ltc', 'xmr', 'wow', 'grin'].includes(value.asset)) throw new Error('The stored tip asset is invalid.');
  return value.asset as TipKeyBackup['asset'];
}

/** The local recovery store could not be read. */
export class TipKeyBackupReadError extends Error {
  constructor() {
    super('Could not read tip recovery storage on this device. Try again without resetting your wallet.');
    this.name = 'TipKeyBackupReadError';
  }
}

/** Return an existing local backup, null for absence, or a distinct read error.
 *  Restoring a wallet seed does not populate this device's backup store. */
export async function getTipKeyBackup(
  tipId: string,
  btcPrivateKey?: Uint8Array,
): Promise<TipKeyBackup | null> {
  try {
    const result = await chrome.storage.local.get(`${STORAGE_PREFIX}${tipId}`);
    const value = result[`${STORAGE_PREFIX}${tipId}`] as TipKeyBackup | undefined;
    if (!value) return null;
    const storageKey = btcPrivateKey
      ? deriveStorageKey(btcPrivateKey)
      : await activeStorageKey();
    return hydrateFragment(value, storageKey);
  } catch {
    throw new TipKeyBackupReadError();
  }
}

/** Before dedicated voucher proofs, seed scans also found unclaimed tips.
 * Read only public commitments and fail closed if the backup store is unavailable. */
export async function grinVoucherCommitments(): Promise<Set<string>> {
  const records = await chrome.storage.local.get(null);
  const commitments = new Set<string>();
  for (const [key, record] of Object.entries(records)) {
    if (!key.startsWith(STORAGE_PREFIX)) continue;
    const backup = record as Partial<TipKeyBackup> | null;
    if (backup?.asset === 'grin' && typeof backup.tipAddress === 'string')
      commitments.add(backup.tipAddress.toLowerCase());
  }
  return commitments;
}
