import {captureSendFeeScope,approveExactFee,approveExactFeeWith,type SendFeeScope} from './send-fee-consent';
import {exactCryptonoteFeePlan} from './cryptonote-fee-plan';
import { assertDistinctPrivacySweepSource } from '@smirk/core/internal/wallet-authority';
import { assertUtxoSpendLease,createUtxoSpendPlan,type LtcSpendLease,assertRestoreAssetReady, type RestoreContext } from '@smirk/core';
import { utxoSpendLedger } from './singletons';
import { tipSweepReports, type SweepCheckpoint } from './tip-sweep-reports';
import { authorizeOperation, assertOperationSession } from './operation-auth';
/**
 * Receiver-side tip claim handler.
 *
 * Mirror of `tip-handler.ts` (sender side). The flow:
 *
 *   1. Call `api.claimSocialTip(tipId)`: backend marks the tip as
 *      'claiming' and returns the sender's `encrypted_key` + the
 *      `tip_address` to sweep.
 *   2. Decrypt `encrypted_key` with the key that matches the payload's
 *      suite (see `decryptTargetedPayload`). A versioned envelope names
 *      its own suite; a pre-envelope payload is BTC-key ECIES.
 *   3. Per-asset sweep into the recipient's own wallet address:
 *        BTC/LTC:  raw-key P2WPKH sweep via @scure/btc-signer
 *        XMR/WOW:  RingCT sweep via WASM, using tip's view+spend
 *                  keys to scan + spend the tip-address outputs
 *        Grin:     voucher sweep via WASM (the encrypted payload is
 *                  JSON metadata, not a key)
 *   4. `api.confirmTipSweep(tipId, txid, keyImages)`: reports the sweep.
 *      The backend settles the tip to 'claimed' once the chain bears the
 *      report out. Every XMR/WOW report carries the key image of each tip
 *      output the sweep spent, with a proof only the tip's spend key can
 *      make: the backend settles an XMR/WOW tip on nothing else, so a claim
 *      that cannot be proven is not sent at all. Best-effort: if the report
 *      fails the funds are already swept; user just sees the tip stuck in
 *      'claiming'.
 *
 * **A claim an older wallet sent.** v0.3.0 reported its XMR/WOW sweep by
 * txid alone, which the backend now keeps but never settles on, and stopped
 * the light-wallet server scanning the tip address right after. Reopening
 * such a tip, `/claim` returns the sweep this wallet reported
 * (`reported_sweep_txid`); when it paid this wallet, the claim proves that
 * sweep's key images and reports it again instead of building a second sweep
 * the network would refuse. The user sees "Claim sent, confirming".
 *
 * **Which key decrypts.** Tips used to be encrypted to the recipient's BTC
 * pubkey whatever the asset, on the reasoning that every Smirk wallet has one.
 * Every wallet does, but that put a Grin-only recipient's tip behind a
 * secp256k1 key from a chain they may never use. Each asset now seals to a key
 * of its own, so claiming dispatches on the suite byte the sender wrote.
 *
 * Pre-envelope tips keep working untouched, and telling them apart needs no
 * migration or flag: a legacy payload opens with a compressed secp256k1 point,
 * so its first byte is 0x02 or 0x03, and the envelope version is 0x01. That
 * collision-avoidance is why envelope versions 0x02 and 0x03 can never be used.
 */

import { grinKeySource, grinExtendedKey, grinSlatepackSecret } from './session-signing';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { Transaction, p2wpkh, NETWORK } from '@scure/btc-signer';
import { hex } from '@scure/base';

import {
  api,
  resolveFeeRateOrFallback,
  decryptTipPayload,
  decryptPublicTipPayload,
  decodeUrlFragmentKey,
  bytesToHex,
  hexToBytes,
  randomBytes,
  chainProviders,
  isTipEnvelope,
  parseTipEnvelope,
  fetchDecoyRings,
  decodeGrinVoucher,
  type GrinVoucher,
  openSecp256k1,
  openAge,
  TIP_ASSET_ID,
  TIP_ASSET_SUITE,
  TipSuite,
  type TipSweepKeyImage,
  type UnlockedWallet,
} from '@smirk/core';
import {
  grin as wasmGrin,
  monero as wasmMonero,
  type GrinSweepVoucherParams,
} from '@smirk/wasm';
import {
  grinOverlay,
  grinRewindHashFromMnemonic,
  resolveGrinSpendable,
} from './grin-flows';
import { decryptTipKeyBackup, getTipKeyBackup, getTipKeyBackupAsset } from './tip-key-backup';
import { wasmAgeSealer } from './tip-age-sealer';
import { nip05HomeDomain } from './nip05';

/**
 * Unwrap the `{success, data?, error?}` envelope every monero-namespaced
 * wasm function returns. Mirrors `parseWasmResult` in send-handler.ts:
 * the call boundary type is `string` (JSON), the actual payload lives
 * inside `.data`. Direct `JSON.parse(...).toLowerCase()`-style usage
 * blows up because the parsed value is the envelope object, not the
 * inner payload.
 *
 * Throws with the wasm side's error string on `success === false`,
 * which the catch sites surface as the user-visible claim error.
 */
function parseWasmResult<T>(json: string): T {
  const parsed = JSON.parse(json) as { success: boolean; data?: T; error?: string };
  if (!parsed.success) {
    throw new Error(parsed.error ?? 'wasm call returned success=false with no error');
  }
  if (parsed.data === undefined) {
    throw new Error('wasm call returned success=true with no data');
  }
  return parsed.data;
}

export type ClaimAsset = 'btc' | 'ltc' | 'xmr' | 'wow' | 'grin';

export interface ClaimResult {
  ok: true;
  txid: string;
  /** Which asset was swept. Set by `claimPublicTip` (so the public
   *  paste-link flow can auto-unhide the asset on success) and the
   *  per-asset sweeper helpers. Targeted claims via `claimSocialTip`
   *  already know the asset id from the inbox item; this field is a
   *  best-effort echo for parity. */
  assetId?: ClaimAsset;
  /** Atomic amount swept, in the asset's smallest unit. Optional:
   *  set by `claimPublicTip` so the post-claim toast can show what
   *  the user received without a second fetch. */
  amountAtomic?: bigint;
  /** XMR/WOW tip claims: the key image of each tip output the sweep spent,
   *  with its proof, for the sweep report. Always present on an XMR/WOW tip
   *  claim: one that cannot be proven fails before anything is signed. */
  keyImages?: TipSweepKeyImage[];
  /** The claim was sent earlier (by this wallet, possibly by an older version
   *  of it, without a proof) and is proven now: the funds already moved to
   *  this wallet, and the tip settles once the network confirms. Shown as
   *  "Claim sent, confirming", never as an error. */
  confirming?: boolean;
}
export interface ClaimError {
  ok: false;
  error: string;
  recovery?: 'missing-local-backup' | 'unreadable-local-backup';
}
export type ClaimOutcome = ClaimResult | ClaimError;

/**
 * Top-level orchestrator. Wired to InboxTab's onClaimTip callback:
 * one call per "Claim" tap. The popup adapter is responsible for
 * surfacing the error (or refreshing the balance + inbox on success);
 * this function just runs the steps and reports the outcome.
 */
function restoreClaimRefusal(wallet: UnlockedWallet, context: RestoreContext | undefined, asset: string): string | null {
  if (!context) return null;
  try {
    if (context.fingerprint !== wallet.fingerprint) throw new Error('Restore context belongs to another wallet.');
    assertRestoreAssetReady(context, api, asset);
    return null;
  } catch (error) { return error instanceof Error ? error.message : 'Restore admission is unavailable.'; }
}

type ClaimScope = Readonly<{ signal: AbortSignal; current(): void }>;

export async function claimSocialTip(
  wallet: UnlockedWallet,
  userId: string,
  tipId: string,
  asset: ClaimAsset,
  restoreContext?: RestoreContext,
  documentScope?: ClaimScope,
): Promise<ClaimOutcome> {
  const restoreRefusal = restoreClaimRefusal(wallet, restoreContext, asset);
  if (restoreRefusal) return { ok: false, error: restoreRefusal };
  try {
    documentScope?.current();
    await authorizeOperation('send', wallet, 'Claim this tip into your wallet', documentScope?.signal);
  } catch (failure) {
    return { ok: false, error: failure instanceof Error ? failure.message : 'Password confirmation failed.' };
  }
  // Step 1: backend claim returns encrypted_key + tip_address.
  documentScope?.current();
  const reports = tipSweepReports(wallet, userId);
  const saved = await reports.check(tipId);
  if (saved) return saved;
  const checkpoint: SweepCheckpoint = (txid, images) => reports.prepare(tipId, txid, images);
  documentScope?.current();
  const claim = await api.claimSocialTip(tipId);
  documentScope?.current();
  if (claim.error || !claim.data) {
    return { ok: false, error: claim.error ?? 'Backend rejected claim' };
  }
  const { encrypted_key, tip_address, reported_sweep_txid } = claim.data;
  if (reported_sweep_txid && asset !== 'xmr' && asset !== 'wow')
    return { ok: true, txid: reported_sweep_txid, confirming: true };
  if (!encrypted_key) {
    return { ok: false, error: 'Tip has no encrypted key — cannot decrypt' };
  }
  if (!tip_address) {
    return { ok: false, error: 'Tip has no on-chain address' };
  }

  // Step 2: decrypt the sender's encrypted payload with whichever key its
  // suite calls for.
  let decrypted: Uint8Array;
  try {
    assertOperationSession(wallet);
    decrypted = decryptTargetedPayload(encrypted_key, asset, wallet);
  } catch (e) {
    return {
      ok: false,
      error: `Decryption failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  // Step 3: per-asset sweep.
  let sweep: ClaimOutcome;
  try {
    switch (asset) {
      case 'btc':
      case 'ltc':
        sweep = await sweepUtxoKey(asset, decrypted, tip_address, wallet, { checkpoint, ...(documentScope ? { documentScope } : {}) });
        break;
      case 'xmr':
      case 'wow':
        sweep = await sweepXmrWow(asset, decrypted, tip_address, wallet, tipId, reported_sweep_txid ?? undefined, documentScope, checkpoint);
        break;
      case 'grin':
        sweep = await sweepGrin(decrypted, wallet, userId, restoreContext, documentScope, checkpoint);
        break;
    }
  } catch (e) {
    return {
      ok: false,
      error: `Sweep failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  if (!sweep.ok) return sweep;

  await confirmSavedSweep(reports, tipId, sweep);
  return sweep;
}

/** Save legacy proven sweeps too. A lost reply or wallet switch leaves the
 * original encrypted report for the next matching Inbox session. */
async function confirmSavedSweep(reports: ReturnType<typeof tipSweepReports>, tipId: string, sweep: ClaimResult) {
  try {
    if (sweep.confirming && !await reports.read(tipId)) {
      const submitted = await reports.prepare(tipId, sweep.txid, sweep.keyImages);
      await submitted();
    }
    const saved = await reports.read(tipId);
    if (saved && saved.txid === sweep.txid) return await reports.report(saved);
  } catch { /* Keep the signed receipt for a later poll. */ }
  return null;
}

/**
 * Open a TARGETED tip payload, dispatching on the suite the sender used.
 *
 * Two formats coexist and always will, because migrating them is neither
 * possible (the sender is gone) nor necessary. The discriminator costs one
 * byte and no state: an envelope starts with version `0x01`; a pre-envelope
 * payload starts with a compressed secp256k1 ephemeral point, whose leading
 * byte is `0x02` or `0x03` by definition of the encoding.
 *
 * Throws with a claim-facing message rather than returning a result, because
 * the caller already wraps this in the try/catch that surfaces it.
 */
function decryptTargetedPayload(
  encryptedKeyHex: string,
  asset: ClaimAsset,
  wallet: UnlockedWallet,
): Uint8Array {
  const payload = hexToBytes(encryptedKeyHex);

  if (!isTipEnvelope(payload)) {
    // Pre-envelope: ephemeralPubkey (33-byte compressed secp256k1, 66 hex
    // chars) || ciphertext, always sealed to the recipient's BTC key whatever
    // the asset. Left exactly as it was; anything still in flight must claim.
    return decryptTipPayload(
      encryptedKeyHex.slice(66),
      encryptedKeyHex.slice(0, 66),
      wallet.keys.btc.privateKey,
    );
  }

  const envelope = parseTipEnvelope(payload);

  // The header is authenticated, so a mismatch would fail at decrypt anyway.
  // Checking first turns "authentication failed" into something a person can
  // act on, and catches a backend that handed us the wrong tip's ciphertext.
  if (envelope.asset !== TIP_ASSET_ID[asset]) {
    throw new Error(
      `This payload is not a ${asset.toUpperCase()} tip (it is sealed for a different asset).`,
    );
  }
  if (envelope.suite !== TIP_ASSET_SUITE[asset]) {
    throw new Error(
      `This ${asset.toUpperCase()} tip uses encryption suite ${envelope.suite}, which this wallet does not expect. Update Smirk and try again.`,
    );
  }

  switch (envelope.suite) {
    case TipSuite.Secp256k1Ecies:
      // BTC and LTC each seal to their own key now, so LTC is no longer
      // claimed with the Bitcoin key it never had a reason to borrow.
      return openSecp256k1(envelope, walletSecp256k1Key(asset, wallet));

    case TipSuite.AgeEd25519: {
      // The dedicated encryption subkey, NOT the spend key. Derived at unlock
      // and carried in the session cache, so a warm resume claims fine.
      const enc = asset === 'xmr' || asset === 'wow' ? wallet.keys.enc?.[asset] : undefined;
      if (!enc) {
        throw new Error(
          'This wallet has no encryption key for that asset yet. Lock and unlock Smirk once, then claim again.',
        );
      }
      return openAge(envelope, enc.seed, wasmAgeSealer);
    }

    case TipSuite.AgeSlatepack: {
      // Sealed to the grin1 address, so only the seed behind that address
      // opens it. A session-cache restore drops the mnemonic by design.
      if (!wallet.mnemonic && !wallet.sessionSecrets?.grin) {
        throw new Error(
          'Claiming a Grin tip needs the unlocked wallet. Unlock Smirk and try again.',
        );
      }
      const secretHex = grinSlatepackSecret(grinKeySource(wallet));
      return openAge(envelope, hexToBytes(secretHex), wasmAgeSealer);
    }

    default:
      throw new Error(
        `Unknown tip encryption suite ${envelope.suite}. Update Smirk to claim this tip.`,
      );
  }
}

/** The secp256k1 private key for an asset whose tip suite is ECIES. */
function walletSecp256k1Key(asset: ClaimAsset, wallet: UnlockedWallet): Uint8Array {
  switch (asset) {
    case 'btc':
      return wallet.keys.btc.privateKey;
    case 'ltc':
      return wallet.keys.ltc.privateKey;
    default:
      // Unreachable: the suite check above already established this asset maps
      // to the ECIES suite, and only BTC and LTC do.
      throw new Error(`${asset.toUpperCase()} has no secp256k1 claim key`);
  }
}

/**
 * Decrypt the sender's local recovery backup and sweep into the sender's wallet.
 * Backend clawback status is updated only after a successful sweep submission.
 * The caller controls local backup cleanup.
 *
 * Missing records require the sending device's backup or, for a public tip,
 * the original full share link through the claim flow. The wallet seed cannot
 * recreate the independent random tip key. Storage-read failure is reported
 * separately from an absent record.
 */
export async function clawbackSocialTip(
  wallet: UnlockedWallet,
  userId: string,
  tipId: string,
  restoreContext?: RestoreContext,
): Promise<ClaimOutcome> {
  const { url, generation, style } = {
    url: api.getBaseUrl(), generation: api.getBackendGeneration(), style: api.getWalletApiStyle(),
  };
  const backendCurrent = () => api.getBaseUrl() === url && api.getBackendGeneration() === generation &&
    api.getWalletApiStyle() === style;

  try {
    await authorizeOperation('send', wallet, 'Recover this tip into your wallet');
  } catch (failure) {
    return { ok: false, error: failure instanceof Error ? failure.message : 'Password confirmation failed.' };
  }
  // 1. Look up the local backup. Without it we can't sweep: the
  //    backend never stored the per-tip private key.
  if (restoreContext) {
    try {
      const asset = await getTipKeyBackupAsset(tipId);
      const refusal = restoreClaimRefusal(wallet, restoreContext, asset ?? 'btc');
      if (refusal) return { ok: false, error: refusal };
    } catch { return { ok: false, error: 'The stored tip asset could not be read for restore admission.' }; }
  }
  let backup: Awaited<ReturnType<typeof getTipKeyBackup>>;
  try {
    backup = await getTipKeyBackup(tipId, wallet.keys.btc.privateKey);
  } catch {
    return {
      ok: false,
      recovery: 'unreadable-local-backup',
      error: 'Could not read tip recovery storage on this device. Try again without resetting your wallet.',
    };
  }
  if (!backup) {
    return {
      ok: false,
      recovery: 'missing-local-backup',
      error: 'This device has no recovery backup for this tip. Use the sending device. For a public tip, paste the original full tip link in Inbox. Reimporting the wallet seed will not restore a missing tip key.',
    };
  }

  if (!backendCurrent()) return { ok: false, error: 'The wallet server changed. Review the recovery again.' };
  if (backup.fundingBackendUrl !== undefined && backup.fundingBackendUrl !== url) {
    return { ok: false, error: 'Select the server that created this tip before trying to recover it.' };
  }

  const restoreRefusal = restoreClaimRefusal(wallet, restoreContext, backup.asset);
  if (restoreRefusal) return { ok: false, error: restoreRefusal };

  // 2. Decrypt the stored key material with the wallet's BTC key
  //    (symmetric: see `tip-key-backup.ts::deriveStorageKey`).
  let keyMaterial: Uint8Array;
  try {
    assertOperationSession(wallet);
    keyMaterial = decryptTipKeyBackup(backup, wallet.keys.btc.privateKey);
  } catch (e) {
    return {
      ok: false,
      error: `Failed to decrypt local backup: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  // 3. Per-asset sweep. The recipient-claim sweepers already do
  //    exactly the right thing: sweep `backup.tipAddress` into the
  //    `wallet`'s address. The caller IS the sender, so this puts
  //    the funds back where they came from.
  let sweep: ClaimOutcome;
  try {
    switch (backup.asset) {
      case 'btc':
      case 'ltc':
        sweep = await sweepUtxo(
          backup.asset,
          keyMaterial,
          backup.tipAddress,
          wallet,
        );
        break;
      case 'xmr':
      case 'wow':
        sweep = await sweepXmrWow(
          backup.asset,
          keyMaterial,
          backup.tipAddress,
          wallet,
        );
        break;
      case 'grin':
        sweep = await sweepGrin(keyMaterial, wallet, userId, restoreContext);
        break;
    }
  } catch (e) {
    return {
      ok: false,
      error: `Clawback sweep failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  if (!sweep.ok) return sweep;

  // 4. Best-effort: record the submitted recovery on the original backend.
  //    Submission alone cannot establish wallet receipt or confirmation.
  try {
    assertOperationSession(wallet);
    if (!backendCurrent()) return sweep;
    const r = await api.clawbackSocialTip(tipId);
    if (r.error) {
      console.warn('[clawback] backend mark failed:', r.error);
    }
  } catch (e) {
    console.warn('[clawback] backend mark threw:', e);
  }

  return sweep;
}

/**
 * Claim a public (URL-shared) tip: companion to `claimSocialTip`
 * for the targeted case. The big differences:
 *
 *   - **Tip discovery** is via `getPublicSocialTip(tipId)` (no auth
 *     needed, the URL is the access token) instead of the
 *     authenticated inbox lookup.
 *   - **Decryption** uses the URL fragment key (symmetric AES via
 *     `decryptPublicTipPayload`) instead of recipient-BTC-key ECIES.
 *     The server never sees the fragment key; it lives only in the
 *     URL after `#`.
 *   - **Recipient is the caller**. We sweep to whichever asset the
 *     tip is denominated in on the calling wallet: same `wallet`
 *     argument as the targeted flow.
 *
 * Per-asset sweep + post-confirm steps are identical to the
 * targeted flow (same helpers). Backend `claim_social_tip`
 * idempotency holds for the same claimer too, so retry after a
 * partial-failure works the same way.
 */
export async function claimPublicTip(
  wallet: UnlockedWallet,
  userId: string,
  tipId: string,
  fragmentKeyEncoded: string,
  restoreContext?: RestoreContext,
  beforeEffect?: () => Promise<void>,
  documentScope?: Readonly<{signal:AbortSignal;current():void}>,
): Promise<ClaimOutcome> {
  try {
    documentScope?.current();
    await authorizeOperation('send', wallet, 'Claim this tip into your wallet', documentScope?.signal);
  } catch (failure) {
    return { ok: false, error: failure instanceof Error ? failure.message : 'Password confirmation failed.' };
  }
  // Step 1: fetch tip info (unauthenticated). Confirms the tip
  // exists, exposes asset + tip_address + ciphertext + claimability.
  documentScope?.current();
  const info = await api.getPublicSocialTip(tipId);
  documentScope?.current();
  if (info.status === 404 && isSmirkCashBackend()) {
    if (restoreContext) return { ok: false, error: 'This import is admitted only on the selected server. Review legacy recovery separately before claiming an old-server tip.' };
    // Not on this server: it may be a tip made by a v0.2.x wallet, which only
    // the old Smirk server knows. Claim it there (already authorized above).
    const { claimLegacyTip } = await import('./legacy-tips');
    return claimLegacyTip(wallet, tipId, { fragmentKey: fragmentKeyEncoded, alreadyAuthorized: true, ...(beforeEffect?{beforeEffect}:{}),...(documentScope?{documentScope}:{}) });
  }
  if (info.error || !info.data) {
    return { ok: false, error: info.error ?? 'Public tip not found' };
  }
  const t = info.data;
  const restoreRefusal = restoreClaimRefusal(wallet, restoreContext, t.asset);
  if (restoreRefusal) return { ok: false, error: restoreRefusal };
  if (
    t.funding_confirmations < t.confirmations_required ||
    !t.is_claimable
  ) {
    return {
      ok: false,
      error: `Tip not yet claimable — ${t.funding_confirmations}/${t.confirmations_required} confirmations`,
    };
  }
  // The encrypted_key + tip_address on PublicTipInfo are the values
  // a claimer needs; once claimed by the same user the backend
  // returns them again on retries (idempotent UPDATE).
  if (!t.encrypted_key) {
    return { ok: false, error: 'Tip has no encrypted key — already claimed?' };
  }
  if (!t.tip_address) {
    return { ok: false, error: 'Tip has no on-chain address' };
  }

  // Step 2: decrypt with the URL fragment key. Symmetric: no
  // BTC private-key derivation, just the bytes from after the `#`.
  let decrypted: Uint8Array;
  try {
    const fragmentKey = decodeUrlFragmentKey(fragmentKeyEncoded);
    decrypted = decryptPublicTipPayload(t.encrypted_key, fragmentKey);
  } catch (e) {
    return {
      ok: false,
      error: `Decryption failed (wrong fragment key?): ${
        e instanceof Error ? e.message : String(e)
      }`,
    };
  }

  // Step 3: claim server-side to flip status pending → claiming.
  // Returns the same encrypted_key (we already decrypted it); we
  // only care that the call succeeds. Same idempotency contract as
  // the targeted flow.
  documentScope?.current();
  if(beforeEffect){await beforeEffect();assertOperationSession(wallet);}
  documentScope?.current();
  const reports = tipSweepReports(wallet, userId);
  const saved = await reports.check(tipId);
  if (saved) return saved;
  const checkpoint: SweepCheckpoint = (txid, images) => reports.prepare(tipId, txid, images);
  documentScope?.current();
  const claim = await api.claimSocialTip(tipId);
  documentScope?.current();
  if (claim.error || !claim.data) {
    return { ok: false, error: claim.error ?? 'Backend rejected claim' };
  }
  const earlierSweep = claim.data.reported_sweep_txid ?? undefined;

  // Step 4: per-asset sweep, identical to the targeted flow.
  const asset = t.asset as ClaimAsset;
  if (earlierSweep && asset !== 'xmr' && asset !== 'wow')
    return { ok: true, txid: earlierSweep, confirming: true };
  let sweep: ClaimOutcome;
  try {
    switch (asset) {
      case 'btc':
      case 'ltc':
        documentScope?.current();
        sweep = await sweepUtxoKey(asset, decrypted, t.tip_address, wallet, { checkpoint, ...(documentScope ? { documentScope } : {}) });
        break;
      case 'xmr':
      case 'wow':
        documentScope?.current();
        sweep = await sweepXmrWow(asset, decrypted, t.tip_address, wallet, tipId, earlierSweep, documentScope, checkpoint);
        break;
      case 'grin':
        sweep = await sweepGrin(decrypted, wallet, userId, restoreContext, documentScope, checkpoint);
        break;
    }
  } catch (e) {
    return {
      ok: false,
      error: `Sweep failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  if (!sweep.ok) return sweep;

  // Step 5: report the sweep to the backend. Best-effort with race
  // detection. Public tips can have multiple URL-holders racing: the
  // backend keeps each claimer's report and settles on the one the chain
  // bears out (for XMR/WOW, the transaction that spends the proven key
  // image). If the returned sweep_txid doesn't match ours, the backend
  // kept an earlier report of ours that the chain already showed spending
  // the tip. Surface that to the caller as a distinct outcome so the UI can
  // render "swept by someone else" instead of generic success.
  const conf = await confirmSavedSweep(reports, tipId, sweep);
  if (conf?.sweep_txid && conf.sweep_txid !== sweep.txid) {
    // Race loser: backend already had a different winning sweep_txid.
    // Our own broadcast may still confirm on-chain (mempool race
    // could flip either way), but the backend's view is decided.
    // Per Finding 10 in the v0.3.0 pre-ship audit: the loser's
    // broadcast is already in the mempool; if it wins the
    // network-level race (RBF, miner preference, our tx happens to
    // be in a more profitable block), the funds STILL arrive in
    // their wallet via the normal balance scan. The backend
    // accounting just shows the tip as claimed by someone else.
    // No fund loss either way, so the messaging should reflect
    // that nuance instead of implying a hard failure.
    console.warn(
      '[tip-claim public] race lost — backend winning sweep_txid =',
      conf.sweep_txid,
      'ours =',
      sweep.txid,
      'mempool race may still resolve in our favour',
    );
    return {
      ok: false,
      error:
        'Someone else claimed this tip first on the backend. Your sweep tx is still in the mempool — if it wins the on-chain race the funds will arrive in your wallet on the next refresh. No action needed.',
    };
  }

  // The public record describes the funded tip. Only the sweep knows
  // what the wallet receives after fees, including an earlier proven sweep.
  return {
    ok: true,
    txid: sweep.txid,
    assetId: asset,
    ...(sweep.amountAtomic !== undefined ? { amountAtomic: sweep.amountAtomic } : {}),
    ...(sweep.confirming ? { confirming: true } : {}),
  } satisfies ClaimResult;
}

/**
 * Parse a Smirk public-tip URL (`https://smirk.cash/tip/<id>#<fragment>`)
 * into its tipId + fragmentKey components. Tolerates trailing slashes
 * and a leading `@`/spaces from clipboard paste. Returns `null` if
 * the input doesn't look like a Smirk tip URL.
 *
 * The fragment is returned as the raw base64url-encoded string; the
 * caller passes it straight to `claimPublicTip` which decodes via
 * `decodeUrlFragmentKey`.
 */
export function parseShareUrl(
  raw: string,
): { tipId: string; fragmentKey: string } | null {
  const trimmed = raw.trim().replace(/^@+/, '');
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  // Match `/tip/<uuid>` or `/tip/<uuid>/`, and keep the host check restrictive.
  //
  // The host is used ONLY to extract the tip id and fragment; the claim itself
  // always goes to the backend the user configured, never to this URL's host.
  // The check is therefore anti-confusion, not a trust boundary.
  //
  // It previously listed our domains only, which meant a self-hosted instance's
  // own share links were rejected by its own users' wallets: tips on any
  // federated deployment could not be claimed at all. Accept the configured
  // instance's domain alongside the smirk.cash/such.software links that v0.2.4
  // users still hold.
  const host = url.hostname.toLowerCase();
  const allowLocalhost = import.meta.env.DEV === true;
  const home = nip05HomeDomain().toLowerCase();
  const okHost =
    host === 'smirk.cash' ||
    host.endsWith('.smirk.cash') ||
    host.endsWith('.such.software') ||
    (!!home && (host === home || host.endsWith(`.${home}`))) ||
    (allowLocalhost && (host === 'localhost' || host === '127.0.0.1'));
  if (!okHost) return null;
  const match = url.pathname.match(/^\/tip\/([A-Za-z0-9-]+)\/?$/);
  if (!match || !match[1]) return null;
  const fragment = url.hash.replace(/^#/, '');
  if (!fragment) return null;
  return { tipId: match[1], fragmentKey: fragment };
}

// ============================================================================
// BTC / LTC sweep
// ============================================================================

/**
 * Raw-key P2WPKH sweep. `tipPrivateKey` controls a single P2WPKH
 * address (the tip address); we fetch every UTXO at that address
 * and pack them into one 1-output tx to the recipient's own
 * receive address. Fee comes out of the swept amount.
 *
 * **Why @scure/btc-signer instead of the WASM signer.** The WASM
 * builder/signer is HD-aware and takes a mnemonic + BIP32 path; the
 * tip key isn't HD-derived (it's a fresh ephemeral keypair created
 * per-tip by the sender). Pure-JS signing here keeps the call site
 * honest about what the input is.
 */
async function sweepUtxo(
  asset: 'btc' | 'ltc',
  tipPrivateKey: Uint8Array,
  tipAddress: string,
  wallet: UnlockedWallet,
): Promise<ClaimOutcome> {
  return sweepUtxoKey(asset, tipPrivateKey, tipAddress, wallet);
}

/** What a sweep will move, shown to the user before anything is signed. */
export interface SweepSummary {
  /** Amount that lands in the wallet, atomic units. */
  amountAtomic: bigint;
  /** Network fee, atomic units. */
  feeAtomic: bigint;
  /** Value left behind because it is not settled yet (unconfirmed or still locked), atomic units. */
  unsettledAtomic: bigint;
}

export interface SweepOptions {
  checkpoint?: SweepCheckpoint;
  /**
   * BTC/LTC: leave unconfirmed outputs alone. XMR/WOW: leave outputs younger
   * than the network's unlock window alone. A later sweep picks them up.
   * Tips do not need this (they are only claimable once confirmed).
   */
  settledOnly?: boolean;
  /** Called with the exact amount and fee before signing. Throw to refuse. */
  authorize?: (summary: SweepSummary) => Promise<void>;
  /** Existing native document remains current after its one-shot commit. */
  documentScope?: Readonly<{signal:AbortSignal;current():void}>;
  /**
   * XMR/WOW tip claims: prove, for the tip with this id, the key image of each
   * output the sweep spends (returned as `keyImages` for the sweep report).
   * Nothing is signed when a proof cannot be made: the backend settles an
   * XMR/WOW tip on nothing else.
   */
  proveForTipId?: string;
  /**
   * XMR/WOW tip claims: the sweep this wallet already reported for the tip.
   * When it paid this wallet, its key images are proven and it is returned
   * (`confirming`) instead of building a second sweep.
   */
  earlierSweepTxid?: string;
}

/** A sweep's outcome, with the amounts that actually moved on success. */
export type SweepOutcome =
  | (ClaimResult & { summary: SweepSummary; txKeyHex?: string })
  | ClaimError;

/**
 * Raw-key P2WPKH sweep of every output at `sourceAddress` into this wallet's
 * current receive address. Shared by tip claims and the older-address recovery.
 */
export async function sweepUtxoKey(
  asset: 'btc' | 'ltc',
  tipPrivateKey: Uint8Array,
  tipAddress: string,
  wallet: UnlockedWallet,
  opts: SweepOptions = {},
): Promise<SweepOutcome> {
  const lease=await utxoSpendLedger.begin(wallet,asset);
  try{return await sweepUtxoKeyOwned(asset,tipPrivateKey,tipAddress,wallet,opts,lease);}
  finally{await lease.close();}
}

async function sweepUtxoKeyOwned(asset:'btc'|'ltc',tipPrivateKey:Uint8Array,tipAddress:string,wallet:UnlockedWallet,opts:SweepOptions,lease:LtcSpendLease):Promise<SweepOutcome> {
  assertUtxoSpendLease(lease,wallet,asset);
  const network=asset==='btc'?NETWORK:LTC_NETWORK;
  const payment=p2wpkh(secp256k1.getPublicKey(tipPrivateKey,true),network);
  if(payment.address!==tipAddress)throw Error('The sweep key does not match its source address.');
  const provider=lease.provider;
  const captured=captureSendFeeScope(wallet,asset,opts.documentScope?.signal);
  const feeScope:SendFeeScope={...captured,current(){captured.current();opts.documentScope?.current();}};
  feeScope.current();
  const recipientAddress = wallet.addresses[asset];
  if (!recipientAddress) {
    return { ok: false, error: `No ${asset.toUpperCase()} address in wallet` };
  }

  const utxosResp = await provider.listOutputs(tipAddress);
  if (utxosResp.error || !utxosResp.data) {
    return {
      ok: false,
      error: utxosResp.error ?? 'Failed to fetch UTXOs at tip address',
    };
  }
  const allUtxos = utxosResp.data.utxos.map(row=>({...row}));
  lease.assertCurrent();
  const held=lease.excludedInputs(),eligible=allUtxos.filter(u=>!held.has(`${u.txid}:${u.vout}`));
  const utxos = opts.settledOnly ? eligible.filter((u) => u.height > 0) : eligible;
  const unsettledAtomic = allUtxos
    .filter((u) => !held.has(`${u.txid}:${u.vout}`)&&!utxos.includes(u))
    .reduce((s, u) => s + BigInt(u.value), 0n);
  if (utxos.length === 0) {
    return {
      ok: false,
      error:
        unsettledAtomic > 0n
          ? 'The funds at this address are still confirming. Try again after the next block.'
          : held.size&&allUtxos.some(u=>held.has(`${u.txid}:${u.vout}`))?'These outputs are reserved by another wallet operation. Review saved payments or swaps.':'No UTXOs at tip address, it may already be claimed.',
    };
  }

  // Fee estimate. Use the same `normal` tier the send-handler uses.
  // For a sweep we can size the tx exactly: 1 P2WPKH input vsize ≈
  // 68 vB, 1 output ≈ 31 vB, base overhead ≈ 11 vB → ~110 vB per
  // input + 31 vB header + output for any input count.
  const feeRates = await provider.estimateFee();
  const tiers = feeRates.data?.model === 'rate-estimate' ? feeRates.data : undefined;
  // Relay-floored, degrading to the shared fallback when the estimate is
  // unavailable: an at-floor estimate (1.0 sat/vB) would make the sweep tx
  // "rejected by network rules" (same bug that broke tip funding), and a missing
  // estimate must not strand a claimable tip. See resolveFeeRateOrFallback.
  const feeRate = resolveFeeRateOrFallback(tiers?.normal);
  const estimatedVsize = 11 + 68 * utxos.length + 31;
  const feeSat = Math.max(
    Math.ceil(estimatedVsize * feeRate) + 1, // +1 to clear minrelaytxfee rounding
    estimatedVsize, // floor of 1 sat/vB
  );

  const totalSat = utxos.reduce((s, u) => s + u.value, 0);
  const sweepSat = totalSat - feeSat;
  if(![feeSat,totalSat,sweepSat,...utxos.map(input=>input.value)].every(value=>Number.isSafeInteger(value)&&value>=0))return {ok:false,error:'The selected sweep amounts exceed the supported range.'};
  if (sweepSat <= 0) {
    return {
      ok: false,
      error: `Sweep impossible: total ${totalSat} sat ≤ fee ${feeSat} sat at ${feeRate} sat/vB`,
    };
  }
  // 546 sat P2WPKH dust threshold (per bitcoin core). Below this the
  // tx is policy-invalid and broadcast will reject.
  if (sweepSat < 546) {
    return { ok: false, error: `Sweep amount ${sweepSat} below dust threshold (546)` };
  }
  const summary: SweepSummary = {
    amountAtomic: BigInt(sweepSat),
    feeAtomic: BigInt(feeSat),
    unsettledAtomic,
  };
  const exactPlan=JSON.stringify({asset,tipAddress,recipientAddress,utxos,amount:summary.amountAtomic.toString(),fee:summary.feeAtomic.toString()});
  const details={asset,destination:recipientAddress,amountAtomic:summary.amountAtomic.toString(),maxFeeAtomic:summary.feeAtomic.toString()};
  let approval: Awaited<ReturnType<typeof approveExactFee>>;
  try {
    approval = opts.authorize
      ? await approveExactFeeWith(feeScope, details, exactPlan, async () => { await opts.authorize!(summary); return true; })
      : await approveExactFee(feeScope, details, exactPlan);
  } catch (failure) {
    // Consent refused before signing. Submission failures remain outside this boundary.
    return { ok: false, error: failure instanceof Error ? failure.message : 'Not confirmed.' };
  }

  lease.assertCurrent();
  const operation=lease.mode==='ledger'?await lease.reserve(createUtxoSpendPlan(asset,{inputs:utxos.map(u=>({...u,ownerAddress:tipAddress})),destination:recipientAddress,amount:sweepSat,fee:feeSat,feeRate})):undefined;
  lease.assertCurrent();

  const tx = new Transaction();
  for (const utxo of utxos) {
    tx.addInput({
      txid: utxo.txid,
      index: utxo.vout,
      sequence:0xfffffffd,
      witnessUtxo: { script: payment.script, amount: BigInt(utxo.value) },
    });
  }
  tx.addOutputAddress(recipientAddress, BigInt(sweepSat), network);
  assertOperationSession(wallet);
  approval.consume(JSON.stringify({asset,tipAddress,recipientAddress,utxos,amount:summary.amountAtomic.toString(),fee:summary.feeAtomic.toString()}));
  lease.assertCurrent();
  tx.sign(tipPrivateKey);
  tx.finalize();

  const txHex = hex.encode(tx.extract());
  assertOperationSession(wallet);
  approval.assertCurrent(exactPlan);
  lease.assertCurrent();
  const accepted = await opts.checkpoint?.(tx.id);
  lease.assertCurrent();
  approval.assertCurrent(exactPlan);
  if(operation){
    const submitted=await operation.submit(txHex);
    if(submitted.ok) await accepted?.();
    return submitted.ok?{ok:true,txid:submitted.txid,assetId:asset,amountAtomic:summary.amountAtomic,summary}:{ok:false,error:submitted.error??'The exact signed sweep is retained because submission is uncertain.'};}
  const broadcast = await provider.broadcast(txHex);
  if (broadcast.error || !broadcast.data) {
    return {
      ok: false,
      error: `Broadcast failed: ${broadcast.error ?? 'unknown'}`,
    };
  }
  await accepted?.();
  return { ok: true, txid: broadcast.data.txid, assetId: asset, amountAtomic: summary.amountAtomic, summary };
}

// @scure/btc-signer ships NETWORK = bitcoin mainnet. Litecoin needs
// its own network struct: values from grsbit / litecoin-core.
const LTC_NETWORK = {
  bech32: 'ltc',
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif: 0xb0,
};

// ============================================================================
// XMR / WOW sweep
// ============================================================================

/**
 * Sweep a CryptoNote tip. The decrypted payload is the tip's 32-byte
 * private spend key. We derive the matching view key (Smirk
 * convention: view = sha256(spend); see sender side in
 * `tip-handler.ts::generateXmrWowTipKeys`), scan the tip address
 * for unspent outputs via LWS, then build + sign a RingCT sweep with
 * the WASM signer.
 *
 * Recipient address is the user's own wallet receive address for
 * the asset. The protocol-required 2nd output (RingCT minimum) goes
 * back to the tip address as zero-value padding; fine, the tip
 * address has no further use after this sweep.
 */
async function sweepXmrWow(
  asset: 'xmr' | 'wow',
  tipSpendKey: Uint8Array,
  tipAddress: string,
  wallet: UnlockedWallet,
  /** The claimed tip, whose sweep report gets key-image proofs. Absent for a
   *  clawback, which reports nothing. */
  tipId?: string,
  /** The sweep this wallet already reported for the tip (`/claim`'s
   *  `reported_sweep_txid`). */
  earlierSweepTxid?: string,
  documentScope?: Readonly<{signal:AbortSignal;current():void}>,
  checkpoint?: SweepCheckpoint,
): Promise<ClaimOutcome> {
  // Smirk's tip view key derivation. Matches sender side exactly so
  // the LWS-registered tip address is the same one we now scan.
  const tipViewKey = deriveViewKeyFromSpendKey(tipSpendKey);
  return sweepCryptonoteKeys(asset, tipSpendKey, tipViewKey, tipAddress, wallet, {
    // Keep the sender's tip address scanning after recovery submission.
    deactivateSource: tipId !== undefined,
    ...(checkpoint ? { checkpoint } : {}),
    ...(documentScope?{documentScope}:{}),
    ...(tipId ? { proveForTipId: tipId } : {}),
    ...(tipId && earlierSweepTxid ? { earlierSweepTxid } : {}),
  });
}

/** Blocks before a received Cryptonote output may be spent (consensus unlock window). */
const CRYPTONOTE_UNLOCK_BLOCKS: Record<'xmr' | 'wow', number> = { xmr: 10, wow: 4 };

/**
 * Sweep every unspent output at `tipAddress` (spend and view keys given) into
 * this wallet's current address. Shared by tip claims and the older-address
 * recovery. `deactivateSource` drops the source account from the server after
 * broadcast (tips only: a tip address never receives again; an older wallet
 * address might).
 */
export async function sweepCryptonoteKeys(
  asset: 'xmr' | 'wow',
  tipSpendKey: Uint8Array,
  tipViewKey: Uint8Array,
  tipAddress: string,
  wallet: UnlockedWallet,
  opts: SweepOptions & { deactivateSource?: boolean } = {},
): Promise<SweepOutcome> {
  const captured=captureSendFeeScope(wallet,asset,opts.documentScope?.signal);
  const feeScope:SendFeeScope={...captured,current(){captured.current();opts.documentScope?.current();}};
  feeScope.current();
  if (asset === 'wow'||asset === 'xmr') {
    try { assertDistinctPrivacySweepSource(wallet, tipSpendKey,asset); }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'WOW sweep source validation failed.' }; }
  }
  const recipientAddress = wallet.addresses[asset];
  if (!recipientAddress) {
    return { ok: false, error: `No ${asset.toUpperCase()} address in wallet` };
  }
  const viewKeyHex = bytesToHex(tipViewKey);
  const spendKeyHex = bytesToHex(tipSpendKey);

  // Fetch unspent outputs from LWS at the tip address.
  const unspentResp = await chainProviders.lws(asset).listOutputs(tipAddress, viewKeyHex);
  if (unspentResp.error || !unspentResp.data) {
    return {
      ok: false,
      error: unspentResp.error ?? 'Failed to fetch tip-address outputs',
    };
  }
  const { outputs, per_byte_fee, fee_mask } = unspentResp.data;
  if (outputs.length === 0) {
    return {
      ok: false,
      error: 'No unspent outputs at tip address — may already be claimed',
    };
  }

  // A claim this wallet already sent (an older version reported it without a
  // proof): prove that sweep rather than build a second one of spent outputs.
  if (opts.proveForTipId && opts.earlierSweepTxid) {
    const earlier = await provenEarlierSweep(
      asset,
      opts.earlierSweepTxid,
      outputs,
      viewKeyHex,
      spendKeyHex,
      opts.proveForTipId,
      wallet,
    );
    if (earlier) return earlier;
    if (opts.checkpoint) return { ok: false, error: 'An earlier claim is still unverified. Check Activity before trying again.' };
  }

  // Filter out outputs LWS already flags as spent against the tip's
  // spend key (defensive: a retry of a partial claim could see
  // outputs the server has already noticed got spent).
  type Out = (typeof outputs)[number];
  const spendable: Out[] = [];
  let skippedDueToComputeError = 0;
  for (const out of outputs) {
    let ki: string;
    try {
      const kiJson = wasmMonero.computeKeyImage(
        viewKeyHex,
        spendKeyHex,
        out.tx_pub_key,
        out.index,
      );
      ki = parseWasmResult<string>(kiJson).toLowerCase();
    } catch (e) {
      console.warn('[tip-claim xmr/wow] key-image compute failed; skipping output', e);
      skippedDueToComputeError += 1;
      continue;
    }
    const alreadySpent = out.spend_key_images.some(
      (s) => s.toLowerCase() === ki,
    );
    if (!alreadySpent) spendable.push(out);
  }
  if (spendable.length === 0) {
    // Distinguish "every output threw on key-image compute" (real
    // bug) from "every output was actually spent" (benign retry).
    // Earlier these collapsed into the same misleading "already
    // spent" message even when the actual cause was a wasm-shape
    // mismatch: wasted debug cycles on a non-existent on-chain
    // issue.
    if (skippedDueToComputeError > 0 && skippedDueToComputeError === outputs.length) {
      return {
        ok: false,
        error: `Key-image compute failed for all ${outputs.length} tip outputs — see console for details`,
      };
    }
    return {
      ok: false,
      error: 'All tip outputs already spent on-chain — nothing to sweep',
    };
  }

  // Every XMR/WOW tip sweep report carries its proofs, and they are made
  // before the user is asked or anything is signed: a sweep that cannot be
  // proven would move the funds while the tip stayed unsettled.
  let keyImages: TipSweepKeyImage[] | undefined;
  if (opts.proveForTipId) {
    try {
      keyImages = proveTipKeyImages(viewKeyHex, spendKeyHex, spendable, opts.proveForTipId);
    } catch (e) {
      return {
        ok: false,
        error: `Could not prove this tip's outputs, so nothing was sent: ${
          e instanceof Error ? e.message : String(e)
        }`,
      };
    }
  }

  // Older-address recovery: leave outputs that are not unlocked yet. Signing
  // them would only produce a transaction the network rejects; the next
  // recovery picks them up.
  let unsettledAtomic = 0n;
  if (opts.settledOnly) {
    const tipRes = await chainProviders.lws(asset).getHeight();
    const chainHeight = tipRes.data?.height ?? 0;
    if (!(chainHeight > 0)) {
      return { ok: false, error: 'Could not read the current block height. Try again shortly.' };
    }
    // Unlike the LWS `blockchain_height` (the newest block's height), this
    // reading is the daemon's `get_info.height` via GET /wallet/heights: a
    // block COUNT, one past the newest block, i.e. the height the next block
    // will take. Consensus admits an output once `height + unlock <= count`,
    // which is exactly this test; do not convert it to a tip height here.
    const unlock = CRYPTONOTE_UNLOCK_BLOCKS[asset];
    const settled = spendable.filter((o) => o.height > 0 && chainHeight - o.height >= unlock);
    unsettledAtomic = spendable
      .filter((o) => !settled.includes(o))
      .reduce((s, o) => s + BigInt(o.amount), 0n);
    if (settled.length === 0) {
      return {
        ok: false,
        error: `These ${asset.toUpperCase()} funds are still unlocking (the network requires ${unlock} confirmations). Try again in a few minutes.`,
      };
    }
    spendable.splice(0, spendable.length, ...settled);
  }

  // Sweep: all inputs → recipient. RingCT minimum 2 outputs, so a
  // zero-value padding output to the tip address comes for free
  // from the signer.
  const total = spendable.reduce((s, o) => s + BigInt(o.amount), 0n);
  const feePerByteBig = BigInt(per_byte_fee);
  const feeMaskBig = BigInt(fee_mask);
  const feeJson = wasmMonero.estimateFee(spendable.length, 2, feePerByteBig, feeMaskBig);
  const feeAtomic = BigInt(parseWasmResult<number>(feeJson));
  if (total <= feeAtomic) {
    return {
      ok: false,
      error: 'This balance is too small to cover the network fee. No funds were moved.',
    };
  }
  const sweepAmount = total - feeAtomic;
  // Older-address recovery refuses dust: when the fee would eat as much as it
  // moves, sweeping only burns the user's money.
  if (opts.settledOnly && sweepAmount <= feeAtomic) {
    return {
      ok: false,
      error: `Too little ${asset.toUpperCase()} at this address to be worth moving: the network fee would take as much as it moves.`,
    };
  }
  const summary: SweepSummary = { amountAtomic: sweepAmount, feeAtomic, unsettledAtomic };


  // The sweep uses the same bounded collision recovery as a normal send.
  const ringSize = asset === 'wow' ? 22 : 16;
  const ringsResult = await fetchDecoyRings(
    (count) => chainProviders.lws(asset).getRandomOutputs(count),
    spendable.map((o) => o.global_index),
    ringSize - 1,
  );
  if (!ringsResult.ok) return { ok: false, error: ringsResult.error };
  const rings = ringsResult.rings;

  const inputs = spendable.map((out, i) => ({
    output: {
      amount: out.amount,
      public_key: out.public_key,
      tx_pub_key: out.tx_pub_key,
      index: out.index,
      global_index: out.global_index,
      height: out.height,
      rct: out.rct,
    },
    decoys: rings[i] ?? [],
  }));
  // Decimal string, never `Number()`: a tip funded above 2^53 atomic units
  // would be silently rounded by a JS number and the signer would pay the
  // rounded amount. `TxDestination.amount` deserializes with `de_u64_flex`,
  // which takes a decimal string or a number. Same contract the main send path
  // uses (see send-handler.ts).
  const sweepAmountStr = sweepAmount.toString();

  const params = {
    inputs,
    destinations: [{ address: recipientAddress, amount: sweepAmountStr }],
    change_address: tipAddress, // padding output goes back to tip addr
    fee_per_byte: per_byte_fee,
    fee_mask,
    view_key: viewKeyHex,
    spend_key: spendKeyHex,
    network: 'mainnet',
    coin: asset,
  };

  const quoted=exactCryptonoteFeePlan(params,true);
  summary.amountAtomic=BigInt(quoted.amountAtomic);summary.feeAtomic=BigInt(quoted.feeAtomic);
  const details={asset,destination:recipientAddress,amountAtomic:quoted.amountAtomic,maxFeeAtomic:quoted.feeAtomic};
  let approval: Awaited<ReturnType<typeof approveExactFee>>;
  try {
    approval = opts.authorize
      ? await approveExactFeeWith(feeScope, details, quoted.parametersJson, async () => { await opts.authorize!(summary); return true; })
      : await approveExactFee(feeScope, details, quoted.parametersJson);
  } catch (failure) {
    // Consent refused before signing. Submission failures remain outside this boundary.
    return { ok: false, error: failure instanceof Error ? failure.message : 'Not confirmed.' };
  }
  let signed: { tx_hex: string; tx_hash: string; fee: number; tx_key?: string };
  try {
    assertOperationSession(wallet);
    approval.consume(quoted.parametersJson);
    const signedJson = wasmMonero.signTransaction(quoted.parametersJson);
    signed = parseWasmResult<{ tx_hex: string; tx_hash: string; fee: number; tx_key?: string }>(signedJson);
  } catch (e) {
    return {
      ok: false,
      error: `Sign failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  assertOperationSession(wallet);
  approval.assertCurrent(quoted.parametersJson);
  if(!Number.isSafeInteger(signed.fee)||signed.fee<0||BigInt(signed.fee)>BigInt(quoted.feeAtomic))throw Error('The signed sweep fee differs from the approved plan.');
  const accepted = await opts.checkpoint?.(signed.tx_hash, keyImages);
  approval.assertCurrent(quoted.parametersJson);
  const submit = await chainProviders.lws(asset).broadcast(signed.tx_hex);
  if (submit.error || submit.data?.success !== true) {
    return {
      ok: false,
      error: submit.error ?? 'The server did not acknowledge the sweep. Check your wallet before trying again.',
    };
  }

  await accepted?.();
  // Best-effort LWS cleanup: deactivate the tip address now that
  // it'll never receive again. Server resource hygiene, not safety.
  if (opts.deactivateSource) {
    chainProviders.lws(asset).deactivateAccount(tipAddress).catch((e) => {
      console.warn('[tip-claim xmr/wow] deactivateLws failed', e);
    });
  }

  return {
    ok: true,
    txid: signed.tx_hash,
    assetId: asset,
    amountAtomic: BigInt(quoted.amountAtomic),
    summary: { ...summary, feeAtomic: BigInt(signed.fee) },
    ...(signed.tx_key ? { txKeyHex: signed.tx_key } : {}),
    ...(keyImages ? { keyImages } : {}),
  };
}

/** Most key images one sweep report carries (the backend reads the first 16). */
export const MAX_REPORTED_KEY_IMAGES = 16;

/**
 * The key image of each output a tip sweep spends, with the proof (bound to
 * `tipId`) that it is that output's, for the sweep report. The backend
 * settles an XMR/WOW tip only on such proofs, once the outputs proven spent
 * carry the tip's amount, and never on a ring decoy.
 *
 * Strict: a proof that cannot be made throws, and the caller sends nothing.
 * At most {@link MAX_REPORTED_KEY_IMAGES}, largest outputs first, so dust
 * someone sent to the public tip address never crowds out the funding.
 */
export function proveTipKeyImages(
  viewKeyHex: string,
  spendKeyHex: string,
  outputs: ReadonlyArray<{ tx_pub_key: string; index: number; public_key: string; amount?: string }>,
  tipId: string,
): TipSweepKeyImage[] {
  const atomic = (o: { amount?: string }) => {
    try {
      return BigInt(o.amount ?? '0');
    } catch {
      return 0n;
    }
  };
  const largestFirst = [...outputs]
    .sort((a, b) => {
      const d = atomic(b) - atomic(a);
      return d > 0n ? 1 : d < 0n ? -1 : 0;
    })
    .slice(0, MAX_REPORTED_KEY_IMAGES);
  if (largestFirst.length === 0) throw new Error('no tip outputs to prove');
  return largestFirst.map((out) =>
    parseWasmResult<TipSweepKeyImage>(
      wasmMonero.proveTipKeyImage(
        viewKeyHex,
        spendKeyHex,
        out.tx_pub_key,
        out.index,
        out.public_key,
        tipId,
      ),
    ),
  );
}

/**
 * The sweep this wallet already sent for a tip, proven, when it paid this
 * wallet; `null` otherwise (the caller then sweeps as usual).
 *
 * v0.3.0 reported its sweep by txid alone and stopped the light-wallet server
 * scanning the tip address right after, so the server may still list the tip
 * outputs as unspent: a second sweep would only be refused as a double spend.
 * The backend tells this wallet which sweep it reported; this wallet's own
 * history shows whether that sweep paid it. If so, its key images are proven
 * for the tip outputs and it is reported again, which settles the tip to this
 * wallet once the network confirms.
 */
async function provenEarlierSweep(
  asset: 'xmr' | 'wow',
  txid: string,
  outputs: ReadonlyArray<{ tx_pub_key: string; index: number; public_key: string; amount: string }>,
  tipViewKeyHex: string,
  tipSpendKeyHex: string,
  tipId: string,
  wallet: UnlockedWallet,
): Promise<SweepOutcome | null> {
  const ownAddress = wallet.addresses[asset];
  const ownKeys = wallet.keys?.[asset];
  if (!ownAddress || !ownKeys) return null;
  const history = await chainProviders
    .lws(asset)
    .getHistory(ownAddress, bytesToHex(ownKeys.privateViewKey));
  if (history.error || !history.data) return null;
  const wanted = txid.toLowerCase();
  const paid = history.data.transactions.find((t) => {
    try {
      return t.txid.toLowerCase() === wanted && BigInt(t.total_received) > 0n;
    } catch {
      return false;
    }
  });
  if (!paid) return null;
  let keyImages: TipSweepKeyImage[];
  try {
    keyImages = proveTipKeyImages(tipViewKeyHex, tipSpendKeyHex, outputs, tipId);
  } catch (e) {
    return {
      ok: false,
      error: `Could not prove this tip's outputs, so the claim was not sent: ${
        e instanceof Error ? e.message : String(e)
      }`,
    };
  }
  const received = BigInt(paid.total_received);
  return {
    ok: true,
    txid: wanted,
    assetId: asset,
    amountAtomic: received,
    keyImages,
    confirming: true,
    summary: { amountAtomic: received, feeAtomic: 0n, unsettledAtomic: 0n },
  };
}

/**
 * Derive the tip's private VIEW key from its private SPEND key.
 *
 * Smirk uses `view = scalar_reduce(sha256(spend))`: the SHA-256
 * output is interpreted as a little-endian 256-bit integer and
 * reduced mod the ed25519 group order `ℓ`. The reduced scalar is
 * re-serialized as 32 LE bytes; that's what the sender registers
 * with the LWS daemon at tip-create time (see
 * `tip-handler.ts::generateXmrWowTipKeys`).
 *
 * **Bug repro before this:** earlier this fn just returned
 * `sha256(spend)` unreduced. For sha256 outputs that happen to
 * exceed `ℓ` (~12% of random keys) the unreduced bytes don't match
 * what the daemon has stored, and `get_unspent_outs` 500s instead
 * of returning the tip's UTXO set, leaving recipients unable to
 * claim. Empirically reproduced on two consecutive WOW tips that
 * both had `sha256(spend) > ℓ`.
 */
function deriveViewKeyFromSpendKey(spendKey: Uint8Array): Uint8Array {
  return scalarToBytes(bytesToScalar(sha256(spendKey)));
}

/** A tip address's view key from its spend key (v0.2.x and v0.3 senders alike). */
export const deriveTipViewKey = deriveViewKeyFromSpendKey;

/**
 * Whether the wallet talks to the smirk.cash server, the only one that ever ran
 * v0.2.x. A self-hosted instance has no old Smirk server to fall back to.
 */
function isSmirkCashBackend(): boolean {
  try {
    const host = new URL(api.getBaseUrl()).hostname.toLowerCase();
    return host === 'smirk.cash' || host.endsWith('.smirk.cash');
  } catch {
    return false;
  }
}

// ed25519 group order ℓ = 2^252 + 27742317777372353535851937790883648493.
// Same constant as @smirk/core/hd.ts (kept private there); inlined
// here so this file stays self-contained for the claim primitive.
const ED25519_GROUP_ORDER =
  2n ** 252n + 27742317777372353535851937790883648493n;

/** 32 little-endian bytes → bigint, reduced mod ℓ. */
function bytesToScalar(bytes: Uint8Array): bigint {
  let scalar = 0n;
  for (let i = 0; i < 32; i++) {
    scalar += BigInt(bytes[i]!) << BigInt(8 * i);
  }
  return scalar % ED25519_GROUP_ORDER;
}

/** bigint → 32 little-endian bytes. */
function scalarToBytes(scalar: bigint): Uint8Array {
  const bytes = new Uint8Array(32);
  let remaining = scalar;
  for (let i = 0; i < 32; i++) {
    bytes[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return bytes;
}

// ============================================================================
// Grin sweep
// ============================================================================

/**
 * Sweep a Grin voucher into the recipient's own keychain. Unlike
 * BTC/LTC/XMR/WOW, the decrypted payload is NOT a private key:
 * it's a JSON blob describing a voucher output the sender created
 * (commitment, blinding factor, range-proof, amount). We import that
 * output via `grin.sweepGrinVoucher`, which builds a 1-input /
 * 1-output kernel where the new output is at the recipient's next
 * free Grin path. The wasm result carries both `tx_bytes_hex` (binary
 * wire format) AND `tx_json` (the JSON shape the broadcast endpoint
 * accepts); we forward the latter to the backend unchanged.
 */
async function sweepGrin(
  decryptedJson: Uint8Array,
  wallet: UnlockedWallet,
  userId: string,
  restoreContext?: RestoreContext,
  documentScope?: ClaimScope,
  checkpoint?: SweepCheckpoint,
): Promise<ClaimOutcome> {
  // GRINVCH1, or the legacy untagged shape for anything still in flight.
  // decodeGrinVoucher validates every field it returns, so a voucher that gets
  // past here has spend authority and an exact amount.
  let voucher: GrinVoucher;
  try {
    voucher = decodeGrinVoucher(decryptedJson);
  } catch (e) {
    return {
      ok: false,
      error: `Failed to read the Grin voucher: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  if (!wallet.mnemonic && !wallet.sessionSecrets?.grin) {
    return { ok: false, error: 'Mnemonic unavailable — cannot derive Grin key' };
  }
  const extKey = JSON.parse(grinExtendedKey(grinKeySource(wallet))) as {
    extended_private_key_hex: string;
  };

  // The claimer mints one new output (the swept value); reserve a fresh BIP32
  // child index for it. v3 has no server output store, so the index counter is
  // client-owned in the pending overlay. Seed it from a scan first (recognizes
  // the highest on-chain index) so we never reuse an index and produce a
  // duplicate, unspendable commitment.
  void userId; // v3 is non-custodial: no server output store keyed by user.
  // Use THE shared overlay singleton (not a fresh instance) so this claim's
  // child-index reservation serializes against the always-on ~30s balance
  // reconcile and any concurrent send/receive: a private overlay here would
  // race the reconcile and could rewind the counter (duplicate commitment →
  // fund loss). The overlay's per-storage-key global lock backstops this even so.
  const overlay = grinOverlay;
  try {
    await resolveGrinSpendable({
      wallet,
      mnemonic: grinKeySource(wallet),
      rewindHash: grinRewindHashFromMnemonic(grinKeySource(wallet)),
      overlay,
      restoreContext,
    });
  } catch (e) {
    return {
      ok: false,
      error: `Failed to scan Grin outputs for claim index: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  // ATOMICALLY reserve the claimer output's index (read-and-increment in one
  // serialized step) so a concurrent mint flow can't be handed the same index →
  // duplicate commitment → fund loss. A reserved index that ends up unused (e.g.
  // the sweep build/broadcast fails below) is simply skipped (harmless).
  documentScope?.current();
  const nextChild = await overlay.reserveNextChildIndex();
  documentScope?.current();
  const claimerPath: [number, number, number, number] = [0, 0, nextChild, 0];

  // Grin v5.x fee policy: `(numIn + 21·numOut + 3·numKern) × 500_000`
  // per `grin_core::core::transaction::TransactionBody::weight`. A
  // voucher sweep is always 1 input, 1 output, 1 kernel:
  //   (1 + 21·1 + 3·1) × 500_000 = 12_500_000 nanogrin
  // Earlier this was hard-coded to 4_000_000 (the deprecated
  // legacy formula); node rejects with "Low fee transaction".
  // Mirrors `tip-handler.ts::createGrinTip::calcFee` and
  // `grin-flows.ts::calcGrinFee`.
  const fee = (1 + 21 * 1 + 3 * 1) * 500_000;
  if (voucher.amount <= BigInt(fee)) {
    return {
      ok: false,
      error: `Voucher amount ${voucher.amount} is not above the ${fee} fee, so there is nothing to sweep`,
    };
  }
  // The wasm boundary still takes amounts as JS numbers. The voucher itself
  // carries a u64, so refuse rather than hand wasm a rounded value that builds
  // a commitment which will not balance.
  if (voucher.amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    return {
      ok: false,
      error: 'This voucher is for more Grin than this version can sweep. Update Smirk and try again.',
    };
  }

  const sweepParams: GrinSweepVoucherParams = {
    extended_private_key_hex: extKey.extended_private_key_hex,
    voucher_commitment_hex: voucher.commit,
    voucher_blind_hex: voucher.blind,
    voucher_amount: Number(voucher.amount),
    voucher_features: voucher.features,
    claimer_path: claimerPath,
    fee,
    kernel_offset_hex: wasmGrin.randomSecretNonce(),
    kernel_nonce_hex: wasmGrin.randomSecretNonce(),
    bp_rewind_nonce_hex: wasmGrin.randomSecretNonce(),
    bp_private_nonce_hex: wasmGrin.randomSecretNonce(),
  };

  let result;
  try {
    assertOperationSession(wallet);
    result = wasmGrin.sweepGrinVoucher(sweepParams);
  } catch (e) {
    return {
      ok: false,
      error: `Grin sweep build failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  // Broadcast the sweep tx. Backend reads only `{ tx }` on v3 (no server output
  // store). wasm tx_json is typed `unknown` because the JSON.parse boundary
  // doesn't carry a schema; the wasm side always emits a JSON object
  // (Transaction body); see serialize_voucher_tx_json in
  // crates/grin-ext/src/voucher.rs.
  const sweepSlateId = uuidV4();
  assertOperationSession(wallet);
  documentScope?.current();
  const accepted = await checkpoint?.(result.kernel_excess_hex);
  assertOperationSession(wallet);
  documentScope?.current();
  const broadcast = await chainProviders.grin().broadcast({
    tx: result.tx_json as object,
  });
  if (broadcast.error || !broadcast.data) {
    return {
      ok: false,
      error: `Grin broadcast failed: ${broadcast.error ?? 'unknown'}`,
    };
  }

  await accepted?.();
  // Show the swept value as pending incoming until scan confirms it on chain.
  // The claimer output's index was already reserved atomically above; do NOT
  // bump again here or it would double-advance and skip an index.
  try {
    documentScope?.current();
    assertOperationSession(wallet);
    await overlay.addPending(sweepSlateId, {
    // The overlay carries a display delta as a JS number. Exact here: the
    // MAX_SAFE_INTEGER guard above already refused anything a double cannot
    // represent, so this is the same value the sweep was built with.
    incoming: { commit: result.output.commitment_hex, value: Number(voucher.amount) - fee },
    });
  } catch { /* An expired display scope cannot cancel settlement reporting. */ }

  // Use the kernel excess as the txid for UI display: Grin txs
  // don't have stable txids the way UTXO chains do, but the kernel
  // excess is unique per kernel and is what the explorer indexes on
  // (e.g., https://grincoin.org/kernel/<excess>).
  return { ok: true, txid: result.kernel_excess_hex, assetId: 'grin', amountAtomic: voucher.amount - BigInt(fee) };
}

/** Mint an RFC 4122 v4 UUID. Mirrors `randomBytesHexUuidLike` in
 *  tip-handler.ts: the backend's `broadcast_grin_transaction`
 *  parses `slate_id` as `uuid::Uuid` and rejects anything else. */
function uuidV4(): string {
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
