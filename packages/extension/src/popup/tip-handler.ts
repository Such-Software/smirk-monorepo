import { grinOverlay, calcGrinFee, resolveGrinFee } from './grin-flows';
import { GrinSessionController, grinBroadcastAccepted } from './grin-session-controller';
import { walletKeystore } from './singletons';
/**
 * Tip-handler: orchestrates the per-asset funding tx + backend POST
 * for social tipping.
 *
 * Flow (per asset):
 *   1. Generate a fresh tip keypair locally (never derived from the
 *      sender's wallet: single-use, throwaway).
 *   2. Compute the tip address from the fresh keypair.
 *   3. Build + sign + broadcast a tx funding that address with the
 *      tip amount. Sender's wallet pays the network fee.
 *   4. Encrypt the tip's private key with a random 32-byte claim key
 *      (XChaCha20-Poly1305). claim_key_hash = sha256(claim_key) lets
 *      the backend authenticate claimers without seeing the key.
 *   5. POST /api/v1/social/tip with funding_txid + encrypted_key +
 *      tip_address + metadata.
 *   6. Hand over the claim key:
 *        - Link tip: in the share URL's fragment. Whoever holds the
 *          link can claim.
 *        - Person tip (v0.3.1): inside a NIP-17 gift wrap addressed to
 *          the recipient's npub (see `@smirk/core` npub-tips). Only
 *          that npub can read the key. The backend sees an ordinary
 *          link tip and never learns the recipient.
 *
 * The v0.2.4 targeted path (ECDH to the recipient's BTC pubkey, then a
 * bot notification) is retired from the composer; the code below still
 * honours `isPublic: false` so a caller that sets it keeps working, and
 * tips already sent that way stay claimable (tip-claim-handler.ts).
 *
 * All five assets are wired. BTC/LTC and XMR/WOW fund a freshly
 * generated single-use keypair and derive the tip address from it;
 * Grin funds a single-party voucher output instead, since it has no
 * address to pay.
 */

import { grinKeySource, grinExtendedKey, grinLegacyExtendedKey } from './session-signing';
import { sha256 } from '@noble/hashes/sha256';
import { ed25519 } from '@noble/curves/ed25519';
import type { UnlockedWallet, GrinPendingOverlay } from '@smirk/core';
import { deliverPersonTipOutcome, type DeliverPersonTip } from './tip-person';
import {
  api,
  chainProviders,
  btcAddress,
  ltcAddress,
  xmrAddress,
  wowAddress,
  bytesToHex,
  hexToBytes,
  createPublicTipPayload,
  generatePrivateKey,
  generateUrlFragmentKey,
  getPublicKey,
  randomBytes,
  resolveFeeRateOrFallback,
  smirkBackendBinding,
  WalletKeystore,
} from '@smirk/core';
import type { TipPlatform, TipSubmitFields, TipSubmitOutcome } from '@smirk/ui';
import { grin as wasmGrin } from '@smirk/wasm';
import {
  TIP_ASSET_SUITE,
  TIP_TARGET_KEY_TYPE,
  TipSuite,
  encodeGrinVoucher,
  sealAge,
  sealSecp256k1,
  tipHeader,
  type AssetType,
} from '@smirk/core';
import { captureSendFeeScope } from './send-fee-consent';
import { send } from './send-handler';
import { WowLedgerRefusal } from '@smirk/core/internal/wallet-authority';
import type { RestoreContext } from '@smirk/core';
import { recordGrinTx } from './grin-tx-journal';
import { annotateTipKeyBackup, recordTipFundingCandidate, storeTipKeyBackup } from './tip-key-backup';
import { wasmAgeSealer } from './tip-age-sealer';
import { authorizeOperation, assertOperationSession } from './operation-auth';

/**
 * Retry `api.attachSocialTipFunding` with exponential backoff.
 * Critical: the on-chain broadcast has already happened by the time
 * we call this, so a transient network glitch on the attach
 * round-trip would otherwise orphan the funding from the backend's
 * view (tip stays as draft with no `funding_txid`, doesn't appear
 * in Sent Tips). Server-side dedupes on `(tip_id, funding_txid)` so
 * retries are safe to issue.
 *
 * Three attempts at 1s, 3s, 9s: total worst-case ~13s before surfacing
 * to the user. If all attempts fail the on-chain funds are still
 * recoverable: the local backup carries the tip key so the user can
 * clawback via the on-chain sweep path, but the tip won't appear in
 * Sent Tips until the attach eventually succeeds.
 */
async function attachFundingWithRetry(
  tipId: string,
  txid: string,
  binding?: { readonly signal: AbortSignal; current(): void },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const delays = [1_000, 3_000, 9_000];
  let lastErr: string | undefined;
  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, delays[attempt - 1]!));
    }
    try {
      binding?.current();
      const r = binding
        ? await api.attachSocialTipFunding(tipId, txid, { signal: binding.signal, assertCurrent: binding.current, timeoutMs: 10_000, maxResponseBytes: 16_384 })
        : await api.attachSocialTipFunding(tipId, txid);
      binding?.current();
      if (!r.error && r.data && (!binding || (r.data.tip_id === tipId &&
          (r.data.status === 'pending_confirmation' || r.data.status === 'pending')))) return { ok: true };
      lastErr = r.error ?? 'unknown';
      console.warn(
        `[tip] attach_funding attempt ${attempt + 1}/${delays.length} failed: ${lastErr}`,
      );
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
      console.warn(
        `[tip] attach_funding attempt ${attempt + 1}/${delays.length} threw: ${lastErr}`,
      );
    }
  }
  return {
    ok: false,
    error: lastErr ?? 'attach_funding failed after retries',
  };
}

/** Broadcast metadata the shell needs to record a `pendingOutgoing`
 *  entry for instant balance feedback. Shape matches
 *  `PendingOutgoingTx` in @smirk/core. Fired immediately after a
 *  successful on-chain broadcast, BEFORE the backend attach-funding
 *  call, so even if attach fails the sender sees the deduction. */
export interface TipBroadcastEvent {
  assetId: string;
  txid: string;
  amountAtomic: bigint;
  feeAtomic: bigint;
  recipient: string;
  inputs?: string[];
  inputsTotalAtomic?: bigint;
  /** Backend tip id: included so the resulting `pendingOutgoing`
   *  entry can carry `context: {kind:'tip-fund', tipId}` and the
   *  per-asset Activity row can tap-route to the tip detail. */
  tipId: string;
}

/**
 * Top-level dispatcher. Branches by asset, delegates to per-asset
 * orchestrator. Catches per-asset errors and surfaces them in the
 * TipSubmitOutcome shape the TipMaker expects.
 */
export async function dispatchSocialTip(args: {
  wallet: UnlockedWallet;
  /** Backend user UUID for the sender: required for any /social
   *  endpoint that ties tips to the authenticated user. */
  senderUserId: string;
  fields: TipSubmitFields;
  /** Shell-provided sink for broadcast metadata. Called once per
   *  successful on-chain broadcast so the popup can write a
   *  `pendingOutgoing` entry: sender's balance reflects the
   *  deduction immediately instead of waiting for LWS / Electrum to
   *  reflect. Matches v0.2.4 `addPendingTx` behavior for XMR/WOW
   *  (which the v0.3 port silently dropped). */
  onBroadcast?: (e: TipBroadcastEvent) => void | Promise<void>;
  /** Grin pending overlay (client output state), required for a Grin tip:
   *  scan-based input selection + child-index reservation. */
  grinPending?: GrinPendingOverlay;
  /** Grin view-only rewind hash: required for a Grin tip's scan. */
  grinRewindHash?: string;
  restoreContext?: RestoreContext | undefined;
  /** Deliver a person tip's claim key in a gift wrap. Required when
   *  `fields.recipient` is set; the shell owns the active Nostr identity. */
  deliverPersonTip?: DeliverPersonTip;
}): Promise<TipSubmitOutcome> {
  const outcome = await fundSocialTip(args);
  if (!outcome.ok) return outcome;
  await annotateTipKeyBackup(outcome.tipId, {
    ...(args.fields.expiresAt ? { expiresAt: args.fields.expiresAt } : {}),
    ...(args.fields.recipient ? { recipientDisplay: args.fields.recipient.display } : {}),
  });
  if (!args.fields.recipient) return outcome;
  return deliverPersonTipOutcome(outcome, args.fields, args.deliverPersonTip);
}

async function fundSocialTip(args: {
  wallet: UnlockedWallet;
  senderUserId: string;
  fields: TipSubmitFields;
  onBroadcast?: (e: TipBroadcastEvent) => void | Promise<void>;
  grinPending?: GrinPendingOverlay;
  grinRewindHash?: string;
  restoreContext?: RestoreContext | undefined;
}): Promise<TipSubmitOutcome> {
  const { wallet, fields, onBroadcast } = args;

  // MAX_SAFE_INTEGER guard (2026-06-13 tip audit should-fix #2).
  // `api.createSocialTip` serializes `amount` as a JS Number, i.e.
  // a u53. WOW (11 decimals) hits 2^53-1 at ~90,071 WOW per tip,
  // realistic for whale/channel-raid tips. On-chain broadcast uses
  // the original bigint (correct), but the backend stores the
  // ROUNDED number as `tip.amount`, so the verifier then compares
  // observed-vs-declared against the wrong target and mis-branches
  // Verified vs Short. Recipient inbox + share URL display the
  // rounded value too: silent precision loss with no user signal.
  //
  // Hard early-return BEFORE any broadcast so the user can split
  // into smaller tips. v0.3.1 structural fix: switch
  // CreateSocialTipRequest.amount to a decimal-string + i64 parse
  // on the Rust side.
  const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
  if (fields.amountAtomic > MAX_SAFE) {
    return {
      ok: false,
      error: 'Amount too large — split into smaller tips. (Tip atomic-amounts are currently capped at 2^53-1; the limit will be lifted in v0.3.1.)',
    };
  }

  try {
    if (fields.assetId === 'btc' || fields.assetId === 'ltc') {
      return await createBtcLtcTip(wallet, fields, onBroadcast);
    }
    if (fields.assetId === 'xmr' || fields.assetId === 'wow') {
      return await createXmrWowTip(wallet, args.senderUserId, fields, onBroadcast);
    }
    if (fields.assetId === 'grin') {
      await authorizeOperation('send', wallet, 'Send a Grin tip');
      // Grin tracks in-flight balance via the client pending overlay (recorded
      // inside createGrinTip after broadcast), not via pendingOutgoing. No
      // onBroadcast wiring needed.
      if (!args.grinPending || !args.grinRewindHash) {
        return { ok: false, error: 'Grin tipping unavailable — wallet not ready (no scan credential)' };
      }
      return await createGrinTip(wallet, args.senderUserId, fields, {
        overlay: args.grinPending,
        rewindHash: args.grinRewindHash,
        restoreContext: args.restoreContext,
      });
    }
    return {
      ok: false,
      error: `Tipping not supported for ${fields.assetId}`,
    };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

// ============================================================================
// BTC / LTC
// ============================================================================

async function createBtcLtcTip(
  wallet: UnlockedWallet,
  fields: TipSubmitFields,
  onBroadcast?: (e: TipBroadcastEvent) => void | Promise<void>,
): Promise<TipSubmitOutcome> {
  const asset = fields.assetId as 'btc' | 'ltc';

  // 1. Resolve the recipient's key FOR THIS ASSET if the tip is targeted.
  // Previously this was always the BTC key, whatever was being sent.
  let recipientTipKeyHex: string | undefined;
  if (!fields.isPublic) {
    const lookup = await lookupRecipientTipKey(fields.platform, fields.username, asset);
    if (!lookup.ok) return { ok: false, error: lookup.error };
    recipientTipKeyHex = lookup.targetKeyHex;
  }

  // 2. Generate fresh tip keypair.
  const tipPrivateKey = generatePrivateKey();
  const tipPubkey = getPublicKey(tipPrivateKey, true);
  const tipAddress = asset === 'btc' ? btcAddress(tipPubkey) : ltcAddress(tipPubkey);

  // 3. Encrypt the tip private key.
  const { encryptedKey, claimKeyHash, urlFragmentEncoded } = encryptTipKey({
    keyMaterial: tipPrivateKey,
    isPublic: fields.isPublic,
    asset,
    recipientTipKeyHex,
  });

  // 4. Two-phase create, phase 1: persist the encrypted key + address
  //    on the backend BEFORE any on-chain action. If the user closes
  //    the popup or hits a network failure between here and broadcast
  //    (step 6), nothing happened on-chain so there's nothing to
  //    recover. The draft sits server-side and can be cancelled
  //    explicitly via `api.cancelSocialTip(tip_id)` (we do that on
  //    broadcast failure below).
  const draft = await api.createSocialTip({
    ...(fields.isPublic ? {} : { platform: fields.platform, username: fields.username }),
    asset,
    amount: Number(fields.amountAtomic),
    is_public: fields.isPublic,
    encrypted_key: encryptedKey,
    ...(claimKeyHash ? { claim_key_hash: claimKeyHash } : {}),
    tip_address: tipAddress,
    // NO funding_txid: backend creates status='draft'.
    sender_anonymous: fields.senderAnonymous,
  });
  if (draft.error || !draft.data) {
    return {
      ok: false,
      error: `Failed to register tip with backend: ${draft.error ?? 'unknown'}. No on-chain action was taken.`,
    };
  }
  const tipId = draft.data.tip_id;

  // 4a. Third-layer backup: encrypt the tip private key with the
  //     wallet's BTC key and stash in chrome.storage.local. The
  //     backend is already backed up off-host (daily full + 6-hourly
  //     db-only); this covers the failure modes those snapshots can't
  //     (corruption between snapshots, user offline during incident,
  //     cross-device migration via seed re-import). See tip-key-backup.ts.
  const backup = await storeTipKeyBackup({
    tipId,
    asset,
    tipAddress,
    amount: Number(fields.amountAtomic),
    isPublic: fields.isPublic,
    keyMaterial: tipPrivateKey,
    btcPrivateKey: wallet.keys.btc.privateKey,
    ...(urlFragmentEncoded ? { urlFragmentEncoded } : {}),
  });

  // 5. Estimate fee. We use the `normal` tier; users wanting custom
  //    fee control should use Send (not Tip).
  // A fee-estimate outage must not strand the tip: fall back to a safe floored
  // rate instead of aborting (and orphaning the draft). Fund safety is intact
  // either way, since the tx is built + broadcast below only after this resolves.
  const feeRates = await chainProviders.utxo(asset).estimateFee();
  const estimatedNormal =
    !feeRates.error && feeRates.data?.model === 'rate-estimate' ? feeRates.data.normal : null;
  const feeRateSatPerVb = resolveFeeRateOrFallback(estimatedNormal);

  // A candidate survives an interrupted relay call. Only a known
  // pre-submission failure is safe to cancel and re-arm.
  let candidate: string | undefined;
  const backendUrl = api.getBaseUrl();
  const uncertain = (): TipSubmitOutcome => ({ ok: false, recoveryTipId: tipId,
    error: 'Funding could not be confirmed. Review this tip in Sent Tips before making another payment.' });
  let sendResult: Awaited<ReturnType<typeof send>>;
  try {
    sendResult = await send(wallet, {
      fromAssetId: asset,
      amountAtomic: fields.amountAtomic,
      toAddress: tipAddress,
      feeRateSatPerVb,
      sweep: false,
      beforeBroadcast: async txid => {
        if (api.getBaseUrl() !== backendUrl) throw new Error('The tip server changed before submission.');
        await recordTipFundingCandidate(backup, txid, backendUrl);
        candidate = txid;
      },
    });
  } catch (error) {
    if (candidate) return uncertain();
    throw error;
  }
  if (!sendResult.ok) {
    if (candidate || sendResult.submissionUnknown) return uncertain();
    await api.cancelSocialTip(tipId).catch(() => undefined);
    return { ok: false, error: sendResult.error };
  }
  if (!candidate || candidate !== sendResult.txid || api.getBaseUrl() !== backendUrl) return uncertain();

  // 6a. Fire onBroadcast so the shell records a pendingOutgoing entry
  //     BEFORE we try to attach-funding. Even if attach-funding fails,
  //     the sender's balance reflects the deduction immediately.
  if (onBroadcast) {
    try { await onBroadcast({
      assetId: asset,
      txid: sendResult.txid,
      amountAtomic: fields.amountAtomic,
      feeAtomic: sendResult.feeAtomic ?? 0n,
      recipient: tipAddress,
      tipId,
      ...(sendResult.inputs ? { inputs: sendResult.inputs } : {}),
      ...(sendResult.inputsTotalAtomic !== undefined
        ? { inputsTotalAtomic: sendResult.inputsTotalAtomic }
        : {}),
    }); } catch { /* Display failures must not interrupt attachment. */ }
  }

  // 7. Phase 2: attach the broadcast txid to the draft. Retryable
  //    server-side (dedupe on tip_id+funding_txid), so transient
  //    network errors here recover automatically via the retry
  //    helper. If all retries fail the funds are on-chain and the
  //    key is in the local backup, so the user clawback path is available.
  const attach = await attachFundingWithRetry(tipId, sendResult.txid).catch(() => null);
  if (!attach?.ok) return uncertain();

  return {
    ok: true,
    tipId,
    // BTC/LTC have 0-conf so share URL is available immediately for
    // public tips. Targeted tips don't surface a share URL (the bot
    // DMs the recipient instead).
    shareUrl: fields.isPublic
      ? buildShareUrl(tipId, urlFragmentEncoded, draft.data?.share_url)
      : null,
    shareUrlPending: false,
  };
}

/**
 * Resolve the key a tip for `asset` should be encrypted to.
 *
 * This used to return the recipient's BTC pubkey for every asset, on the
 * reasoning that every Smirk wallet has one. It does, but it is the wrong key:
 * a Grin-only or Monero-only recipient had their tip locked behind a secp256k1
 * key from a chain they may never use, and Litecoin was encrypted to the
 * Bitcoin key while having a perfectly good registered key of its own.
 *
 * Now each asset resolves its OWN key from the same lookup call, per
 * `TIP_TARGET_KEY_TYPE`. There is deliberately no fallback to the BTC key when
 * the per-asset one is missing: that fallback IS the bug, and reintroducing it
 * silently would put us straight back here. A missing key fails the send with
 * an asset-named error and the public-link path stays available.
 *
 * The backend answers with two maps. `tip_keys` is the authoritative one: it
 * already applies `TIP_TARGET_KEY_TYPE` server-side, so for XMR and WOW it
 * carries the encryption subkey rather than the spend key. `public_keys` is the
 * identity map, and it is only safe to read for assets whose tip target IS the
 * identity key. A backend predating `tip_keys` therefore still sends BTC, LTC
 * and Grin tips, and declines Cryptonote ones, which is correct: such a backend
 * has no encryption subkey to hand out.
 */
async function lookupRecipientTipKey(
  platform: TipPlatform,
  username: string,
  asset: AssetType,
  controller?: GrinSessionController,
): Promise<{ ok: true; targetKeyHex: string } | { ok: false; error: string }> {
  const r = controller ? await controller.lookupVoucherRecipient(platform, username) :
    platform === 'smirk'
      ? await api.lookupSmirkName(username)
      : await api.lookupSocial(platform, username);
  if (r.error || !r.data) {
    return {
      ok: false,
      error: r.error ?? `Failed to look up recipient @${username} on ${platform}`,
    };
  }
  if (!r.data.registered) {
    return {
      ok: false,
      error: `@${username} isn't a Smirk user yet, so they'd have nothing to claim with. Switch to a public tip and share the link?`,
    };
  }
  const key =
    r.data.tip_keys?.[asset] ??
    (TIP_TARGET_KEY_TYPE[asset] === 'enc' ? null : r.data.public_keys?.[asset]);
  if (!key) {
    const upper = asset.toUpperCase();
    return {
      ok: false,
      error: `@${username} hasn't published a ${upper} tip key yet, so a targeted ${upper} tip can't be encrypted to them. Ask them to unlock their wallet once, or send a public link instead.`,
    };
  }
  return { ok: true, targetKeyHex: key };
}

/**
 * Encrypt arbitrary tip-key material (bytes) for either targeted (to the
 * recipient's key FOR THIS ASSET) or public (URL-fragment-key) tips.
 *
 * The public path is unchanged: `ciphertext(hex)`, fragment key in the URL.
 *
 * The targeted path now emits the versioned envelope from
 * `@smirk/core`'s `tip-envelope`, which carries the suite and asset in three
 * authenticated header bytes and encrypts to a key belonging to the asset being
 * sent. A pre-envelope payload starts with a compressed secp256k1 point, so the
 * claim side tells them apart on the first byte with no migration.
 *
 * `keyMaterial` is whatever the asset's claim flow needs to decrypt:
 *   - BTC/LTC: 32-byte secp256k1 private key
 *   - XMR/WOW: 32-byte ed25519 spend key (view key re-derived from it)
 *   - Grin: a GRINVCH1 voucher (blind + commit + proof + amount);
 *     recipient sweeps the voucher commitment.
 */
function encryptTipKey(args: {
  keyMaterial: Uint8Array;
  isPublic: boolean;
  asset: AssetType;
  recipientTipKeyHex: string | undefined;
}): {
  encryptedKey: string;
  claimKeyHash: string | undefined;
  urlFragmentEncoded: string | undefined;
} {
  if (args.isPublic) {
    const urlFragmentKey = generateUrlFragmentKey();
    const encryptedKey = createPublicTipPayload(args.keyMaterial, urlFragmentKey.bytes);
    return {
      encryptedKey,
      claimKeyHash: bytesToHex(sha256(urlFragmentKey.bytes)),
      urlFragmentEncoded: urlFragmentKey.encoded,
    };
  }

  if (!args.recipientTipKeyHex) {
    throw new Error(`Targeted ${args.asset} tip is missing the recipient key`);
  }
  const header = tipHeader(args.asset);
  const suite = TIP_ASSET_SUITE[args.asset];

  let envelope: Uint8Array;
  if (suite === TipSuite.Secp256k1Ecies) {
    envelope = sealSecp256k1(args.keyMaterial, hexToBytes(args.recipientTipKeyHex), header);
  } else if (suite === TipSuite.AgeSlatepack) {
    // grin publishes a bech32 grin1 address, not raw key bytes. Decoding it via
    // wasm rather than a regex is what validates the checksum.
    const pubkeyHex = wasmGrin.slatepackAddressToPubkeyHex(args.recipientTipKeyHex);
    envelope = sealAge(args.keyMaterial, hexToBytes(pubkeyHex), header, wasmAgeSealer);
  } else {
    envelope = sealAge(args.keyMaterial, hexToBytes(args.recipientTipKeyHex), header, wasmAgeSealer);
  }

  return {
    encryptedKey: bytesToHex(envelope),
    claimKeyHash: undefined,
    urlFragmentEncoded: undefined,
  };
}

// ============================================================================
// XMR / WOW
// ============================================================================
//
// Sender generates a fresh primary keypair (random 32-byte spend seed
// reduced to an ed25519 scalar; view key = sha256(spend) reduced).
// Recipient claims by importing the spend key, which gives them full
// authority over that single-tip wallet. View key is also shared with
// the backend so its LWS can monitor for funding confirmations.

async function createXmrWowTip(
  wallet: UnlockedWallet,
  senderUserId: string,
  fields: TipSubmitFields,
  onBroadcast?: (e: TipBroadcastEvent) => void | Promise<void>,
): Promise<TipSubmitOutcome> {
  const asset = fields.assetId as 'xmr' | 'wow';

  const signal = walletKeystore.captureSessionSignal(wallet);
  const scope = captureSendFeeScope(wallet, asset, signal);
  const provider = chainProviders.lws(asset);
  const binding = smirkBackendBinding(provider);
  const registerAccount = provider.registerAccount;
  if (!senderUserId || binding?.client !== api || binding.asset !== asset) {
    return { ok: false, error: 'Select the wallet backend for tip address scanning before sending.' };
  }
  const backendUrl = api.getBaseUrl();
  // A server draft and a wallet reservation have independent lifetimes. Check the
  // current wallet before creating another draft. Never hold the gate across tip I/O.
  const blocked = (): TipSubmitOutcome => ({
    ok: false, reviewPayment: asset,
    error: `Review the saved ${asset.toUpperCase()} payment in this wallet. Canceling a tip draft does not release it.`,
  });
  const gate = WalletKeystore.privacySpendGateFor(wallet, asset);
  try {
    const admission = await gate.enter(wallet, signal).catch(error => {
      // First use has no ledger. Normal send enrollment and admission still apply.
      if (error instanceof WowLedgerRefusal && error.cause === 'ledger_enrollment_required') return null;
      throw error;
    });
    if (admission) {
      try {
        if (admission.mode === 'ledger') await gate.checkOrdinaryAvailability(admission);
      } finally { await admission.close(); }
    }
  } catch (error) {
    if (error instanceof WowLedgerRefusal && error.cause === 'ordinary_operation_unresolved') return blocked();
    return { ok: false, error: 'Could not check saved payments. Unlock the same wallet and check its server.' };
  }
  scope.current();
  // 1. Resolve recipient BTC pubkey for targeted-tip ECIES.
  let recipientTipKeyHex: string | undefined;
  if (!fields.isPublic) {
    const lookup = await lookupRecipientTipKey(fields.platform, fields.username, asset);
    if (!lookup.ok) return { ok: false, error: lookup.error };
    recipientTipKeyHex = lookup.targetKeyHex;
  }

  // 2. Generate fresh tip keypair (spend + view + addresses).
  const tipKeys = generateXmrWowTipKeys(asset);

  // 3. Encrypt the spend key.
  const { encryptedKey, claimKeyHash, urlFragmentEncoded } = encryptTipKey({
    keyMaterial: tipKeys.spendKey,
    isPublic: fields.isPublic,
    asset,
    recipientTipKeyHex,
  });

  // 4. Phase 1: persist the encrypted key + tip_address + view_key on
  //    the backend BEFORE we broadcast. If the popup closes or the
  //    network fails between here and broadcast (step 6), no on-chain
  //    action has happened. Persist the recovery key before registering the scanner.
  scope.current();
  const draft = await api.createSocialTip({
    ...(fields.isPublic ? {} : { platform: fields.platform, username: fields.username }),
    asset,
    amount: Number(fields.amountAtomic),
    is_public: fields.isPublic,
    encrypted_key: encryptedKey,
    ...(claimKeyHash ? { claim_key_hash: claimKeyHash } : {}),
    tip_address: tipKeys.address,
    tip_view_key: bytesToHex(tipKeys.viewKey),
    // NO funding_txid: backend creates status='draft'.
    sender_anonymous: fields.senderAnonymous,
  });
  if (draft.error || !draft.data) {
    return {
      ok: false,
      error: `Failed to register tip with backend: ${draft.error ?? 'unknown'}. No on-chain action was taken.`,
    };
  }
  const tipId = draft.data.tip_id;

  // 4a. Third-layer backup of the spend key (encrypted with
  //     wallet.keys.btc.privateKey). See tip-key-backup.ts header.
  const backup = await storeTipKeyBackup({
    tipId,
    asset,
    tipAddress: tipKeys.address,
    amount: Number(fields.amountAtomic),
    isPublic: fields.isPublic,
    keyMaterial: tipKeys.spendKey,
    btcPrivateKey: wallet.keys.btc.privateKey,
    ...(urlFragmentEncoded ? { urlFragmentEncoded } : {}),
  });

  // This fresh address must be scanned from before its funding block. The provider
  // normalizes namespaced {ok:true} and flat {success:true} to success:true.
  scope.current();
  if (provider.registerAccount !== registerAccount) throw new Error('The tip scan provider changed. Funding stopped.');
  const registration = await registerAccount.call(provider, senderUserId, tipKeys.address, bytesToHex(tipKeys.viewKey));
  scope.current();
  if (registration.error || registration.data?.success !== true) {
    return { ok: false, error: 'The wallet backend did not confirm scanning for the new tip address. No funding was submitted.' };
  }

  let candidateTxid: string | undefined;
  const uncertain = (): TipSubmitOutcome => ({ ok: false, recoveryTipId: tipId,
    error: 'Funding could not be confirmed. Review this tip in Sent Tips before making another payment.' });
  let sendResult: Awaited<ReturnType<typeof send>>;
  try {
    sendResult = await send(wallet, {
      fromAssetId: asset,
      amountAtomic: fields.amountAtomic,
      toAddress: tipKeys.address,
      feeRateSatPerVb: 0,
      sweep: false,
      beforePrivacyBroadcast: async txid => {
        candidateTxid = txid;
        scope.current();
        await recordTipFundingCandidate(backup, txid, backendUrl);
        scope.current();
      },
    });
  } catch (error) {
    if (candidateTxid) return uncertain();
    throw error;
  }
  if (!sendResult.ok || !candidateTxid || sendResult.txid !== candidateTxid) {
    if (candidateTxid || sendResult.ok) return uncertain();
    if (sendResult.refusalCode === 'ordinary_operation_unresolved') return blocked();
    return { ok: false, error: sendResult.error };
  }

  // Start the idempotent attachment independently of the optional balance display.
  const attachment = attachFundingWithRetry(tipId, sendResult.txid, { current: scope.current, signal });
  if (onBroadcast) {
    try {
      scope.current();
      await onBroadcast({
        assetId: asset,
        txid: sendResult.txid,
        amountAtomic: fields.amountAtomic,
        feeAtomic: sendResult.feeAtomic ?? 0n,
        recipient: tipKeys.address,
        tipId,
        ...(sendResult.inputs ? { inputs: sendResult.inputs } : {}),
        ...(sendResult.inputsTotalAtomic !== undefined
          ? { inputsTotalAtomic: sendResult.inputsTotalAtomic }
          : {}),
      });
    } catch {
      // A display-cache failure cannot undo the broadcast or prevent attaching this txid.
    }
  }

  // 7. Retry only the attachment of the same tip and signed transaction.
  const attach = await attachment;
  if (!attach.ok) {
    return {
      ok: false,
      recoveryTipId: tipId,
      error: 'Funding was submitted. The backend has not confirmed the tip record. Review this tip in Sent Tips before making another payment.',
    };
  }

  // XMR/WOW need confirmations before the share URL is live; v0.2.4
  // sets requirements per-asset (XMR ≥10, WOW ≥4). Recipient gets the
  // share URL once funding_confirmations ≥ confirmations_required.
  return {
    ok: true,
    tipId,
    shareUrl: fields.isPublic
      ? buildShareUrl(tipId, urlFragmentEncoded, draft.data?.share_url)
      : null,
    // Public tips need to wait for confirmations before the URL is
    // usable from the recipient side (claim flow reads on-chain
    // commitment). Surface as pending so the success screen reads
    // correctly.
    shareUrlPending: fields.isPublic,
  };
}

/**
 * Generate a fresh XMR/WOW primary keypair for a tip. Mirrors v0.2.4's
 * generateXmrWowTipKeys in smirk-extension/src/background/social/crypto.ts.
 *
 * View key is deterministically derived from the spend key
 * (Hs(spend) reduced mod ℓ, the Monero standard) so the recipient only
 * needs the spend key to recover both halves.
 */
function generateXmrWowTipKeys(asset: 'xmr' | 'wow'): {
  spendKey: Uint8Array;
  viewKey: Uint8Array;
  publicSpendKey: Uint8Array;
  publicViewKey: Uint8Array;
  address: string;
} {
  const spendSeed = randomBytes(32);
  const spendScalar = bytesToScalar(spendSeed);
  const spendKey = scalarToBytes(spendScalar);

  const viewSeed = sha256(spendKey);
  const viewScalar = bytesToScalar(viewSeed);
  const viewKey = scalarToBytes(viewScalar);

  const publicSpendKey = ed25519.ExtendedPoint.BASE.multiply(spendScalar).toRawBytes();
  const publicViewKey = ed25519.ExtendedPoint.BASE.multiply(viewScalar).toRawBytes();
  const address =
    asset === 'xmr'
      ? xmrAddress(publicSpendKey, publicViewKey)
      : wowAddress(publicSpendKey, publicViewKey);
  return { spendKey, viewKey, publicSpendKey, publicViewKey, address };
}

/** Reduce 32 little-endian bytes to a valid ed25519 scalar (mod ℓ). */
function bytesToScalar(bytes: Uint8Array): bigint {
  let scalar = 0n;
  for (let i = 0; i < 32; i++) {
    scalar += BigInt(bytes[i]!) << BigInt(8 * i);
  }
  const L = 2n ** 252n + 27742317777372353535851937790883648493n;
  return scalar % L;
}

/** Pack a scalar back to 32 little-endian bytes. */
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
// Grin (voucher pattern)
// ============================================================================
//
// Sender builds a single-party voucher tx (createGrinVoucher in
// crates/grin-ext/src/voucher.rs, committed 588ee2c). The voucher output's
// secret blinding factor, commitment, range proof and amount are encoded as
// GRINVCH1 and encrypted to the recipient. Claimer decrypts →
// sweep_grin_voucher → spends the commitment into their own keychain
// non-interactively. See `@smirk/core`'s grin-voucher for the format.

async function createGrinTip(
  wallet: UnlockedWallet,
  senderUserId: string,
  fields: TipSubmitFields,
  deps: { overlay: GrinPendingOverlay; rewindHash: string; restoreContext?: RestoreContext | undefined },
): Promise<TipSubmitOutcome> {
  if (deps.overlay !== grinOverlay) return { ok: false, error: 'Grin funding requires the wallet pending store.' };
  if (!wallet.mnemonic && !wallet.sessionSecrets?.grin) {
    return { ok: false, error: 'Wallet not unlocked' };
  }
  void senderUserId; // v3 is non-custodial: scan (rewindHash) identifies outputs.

  const controller = await GrinSessionController.open({ keystore: walletKeystore, wallet });
  let recoveryTipId: string | undefined;
  try {
  // 1. Resolve the recipient's GRIN key for targeted tips: their canonical
  //    grin1 slatepack address, which is what the backend publishes for grin.
  let recipientTipKeyHex: string | undefined;
  if (!fields.isPublic) {
    const lookup = await lookupRecipientTipKey(fields.platform, fields.username, 'grin', controller);
    if (!lookup.ok) return { ok: false, error: lookup.error };
    recipientTipKeyHex = lookup.targetKeyHex;
  }

  const prepared = await controller.withSelection(async () => {
  // 2. Scan for spendable Grin inputs (each already carries its identified BIP32
  //    path) and pick inputs to cover voucher_amount + fee. Same greedy-with-fee
  //    scheme as startGrinSend in grin-flows.ts.
  let spendableSet;
  try {
    spendableSet = await controller.fetchSpendable(deps.restoreContext);
  } catch (e) {
    return { ok: false as const, error: e instanceof Error ? e.message : 'Failed to scan Grin outputs' };
  }
  if (spendableSet.outputs.length === 0) {
    return { ok: false as const, error: 'No spendable Grin outputs' };
  }
  const sortedDesc = [...spendableSet.outputs].sort((a, b) => b.amount - a.amount);

  const voucherAmount = Number(fields.amountAtomic);
  const selected: typeof sortedDesc = [];
  let totalSelected = 0;
  for (const output of sortedDesc) {
    selected.push(output);
    totalSelected += output.amount;
    if (!Number.isSafeInteger(totalSelected)) return { ok: false as const, error: 'Grin input total exceeds the safe range.' };
    if (totalSelected - voucherAmount >= calcGrinFee(selected.length, 1, 1)) break;
  }
  if (totalSelected - voucherAmount < calcGrinFee(selected.length, 1, 1)) {
    return { ok: false as const, error: 'Insufficient Grin to cover the voucher and fee.' };
  }
  const { fee, hasChange } = resolveGrinFee(totalSelected, voucherAmount, selected.length);

  // 3. ATOMICALLY reserve BIP32 child indices for the voucher (+ change) outputs.
  //    Each reserveNextChildIndex() reads-and-increments the persisted counter in
  //    one serialized step, so two concurrent mint flows can never be handed the
  //    same index (reuse = duplicate Pedersen commitment = fund loss). The old
  //    read-now (nextChild) / bump-later pattern raced across the awaits below.
  const voucherChild = await deps.overlay.reserveNextChildIndex();
  const voucherPath: [number, number, number, number] = [0, 0, voucherChild, 0];
  const changeChild = hasChange ? await deps.overlay.reserveNextChildIndex() : undefined;
  const changePath: [number, number, number, number] | undefined =
    changeChild !== undefined ? [0, 0, changeChild, 0] : undefined;
  const changeAmount = hasChange ? totalSelected - voucherAmount - fee : 0;

  // 4. Derive extended private key from mnemonic (v3 + legacy fallback so a
  //    recovered legacy/Grim depth-3 input can be tipped).
  const extKey = JSON.parse(grinExtendedKey(grinKeySource(wallet))) as {
    extended_private_key_hex: string;
  };
  const legacyExtKeyHex = grinLegacyExtendedKey(grinKeySource(wallet));

  // 5. Build the single-party voucher transaction.
  assertOperationSession(wallet);
  const voucherResult = wasmGrin.createGrinVoucher({
    extended_private_key_hex: extKey.extended_private_key_hex,
    legacy_extended_private_key_hex: legacyExtKeyHex,
    // Inputs already carry their identified BIP32 path from the scan resolver.
    inputs: selected,
    voucher_amount: voucherAmount,
    fee,
    voucher_path: voucherPath,
    ...(changePath && changeAmount > 0
      ? { change: { path: changePath, amount: changeAmount } }
      : {}),
    kernel_offset_hex: wasmGrin.randomSecretNonce(),
    kernel_nonce_hex: wasmGrin.randomSecretNonce(),
    bp_rewind_nonce_hex: wasmGrin.randomSecretNonce(),
    bp_private_nonce_hex: wasmGrin.randomSecretNonce(),
    change_bp_rewind_nonce_hex: wasmGrin.randomSecretNonce(),
    change_bp_private_nonce_hex: wasmGrin.randomSecretNonce(),
  });

  const slateId = randomBytesHexUuidLike();
  controller.assertCurrent();
  // 6. Encrypt the voucher BEFORE broadcast so the encrypted payload is durable
  //    on the backend before any on-chain action. Without this blob the funds
  //    are unsweepable even by the sender: the blinding factor is the spend
  //    authority for a Pedersen commitment and exists nowhere else.
  //
  //    The sender's BIP32 child index used to ride along here. Sweeping never
  //    read it, and it tells the recipient which output of the sender's wallet
  //    paid them, so it is gone.
  const voucherDataBytes = encodeGrinVoucher({
    commit: voucherResult.voucher.commitment_hex,
    proof: voucherResult.voucher.proof_hex,
    features: 0,
    blind: voucherResult.voucher.blinding_factor_hex,
    amount: BigInt(voucherResult.voucher.amount),
  });
  const { encryptedKey, claimKeyHash, urlFragmentEncoded } = encryptTipKey({
    keyMaterial: voucherDataBytes,
    isPublic: fields.isPublic,
    asset: 'grin',
    recipientTipKeyHex,
  });

  // 7. Phase 1: persist the encrypted voucher data on the backend
  //    BEFORE broadcasting. If any subsequent step fails (broadcast,
  //    attach-funding), the voucher data is safe server-side and the
  //    sender can recover via the asset-detail tip row → Clawback once the funding
  //    is either attached or the draft is cancelled.
  const draft = await controller.createVoucherDraft({
    ...(fields.isPublic ? {} : { platform: fields.platform, username: fields.username }),
    asset: 'grin',
    amount: voucherAmount,
    is_public: fields.isPublic,
    encrypted_key: encryptedKey,
    ...(claimKeyHash ? { claim_key_hash: claimKeyHash } : {}),
    tip_address: voucherResult.voucher.commitment_hex,
    // NO funding_txid: backend creates status='draft'.
    grin_commitment: voucherResult.voucher.commitment_hex,
    sender_anonymous: fields.senderAnonymous,
  });
  if (draft.error || !draft.data) {
    return {
      ok: false as const,
      error: `Failed to register voucher with backend: ${draft.error ?? 'unknown'}. No on-chain action was taken.`,
    };
  }
  const tipId = draft.data.tip_id;

  // 7a. Third-layer backup: encrypt the full voucher JSON bundle
  //     (blind + commitment + proof + n_child + amount + features)
  //     with the wallet's BTC key and stash locally. For Grin the
  //     "spend key" is the blinding factor; without all of these
  //     fields the recipient can't sweep, so we store the whole bundle.
  await storeTipKeyBackup({
    tipId,
    asset: 'grin',
    tipAddress: voucherResult.voucher.commitment_hex,
    amount: voucherAmount,
    isPublic: fields.isPublic,
    keyMaterial: voucherDataBytes,
    btcPrivateKey: wallet.keys.btc.privateKey,
    ...(urlFragmentEncoded ? { urlFragmentEncoded } : {}),
  });

  // 8. Broadcast the voucher tx via the backend's broadcast endpoint (reads only
  //    `{ tx }` on v3: no server output store to record into).
  // Grin node's `/v2/foreign push_transaction` accepts the JSON Transaction body
  // (offset + body{inputs, outputs, kernels}), NOT a hex-encoded wire blob.
  // `voucherResult.tx_json` is the canonical shape, emitted by
  // `crates/grin-ext/src/voucher.rs::serialize_voucher_tx_json`.
  // Keep selection exclusive through draft and backup. Commit the hold
  // once, immediately before dispatch. Change is visible only on acceptance.
  controller.assertCurrent();
  const origin = controller.savedRoute();
  await deps.overlay.addPending(slateId, {
    spentCommits: selected.map(input => input.commitment_hex), broadcast: true,
  });
  recoveryTipId = tipId;
  controller.assertCurrent();
  return { ok: true as const, slateId, voucherResult, voucherAmount, fee, tipId, origin, urlFragmentEncoded, shareUrl: draft.data.share_url };
  });
  if (!prepared.ok) return prepared;
  const { slateId, voucherResult, voucherAmount, fee, tipId, origin, urlFragmentEncoded, shareUrl } = prepared;
  controller.assertCurrent();
  const broadcast = await controller.broadcastVoucher(voucherResult.tx_json as object);
  controller.assertCurrent();
  if (!grinBroadcastAccepted(broadcast)) {
    return { ok: false, recoveryTipId: tipId, error: 'Grin submission is uncertain. Check Sent Tips before sending again.' };
  }
  if (voucherResult.change) {
    await deps.overlay.addPending(slateId, {
      change: { commit: voucherResult.change.commitment_hex, value: voucherResult.change.amount },
    });
  }

  // Best-effort tx-journal: a tip is an outgoing send. Record it finalized with
  // its on-chain kernel excess (display-only; NEVER gates money).
  void recordGrinTx({
    slateId,
    direction: 'send',
    amountNanogrin: voucherAmount,
    fee,
    counterparty: fields.isPublic ? 'public link' : `@${fields.username}`,
    status: 'finalized',
    kernelExcess: voucherResult.kernel_excess_hex,
    origin,
    createdAt: Date.now(),
  }, wallet.fingerprint).catch(() => undefined);

  // 10. Phase 2: attach the slate_id (acts as the funding identifier
  //     for Grin since the kernel commit IS the on-chain identity).
  //     One bounded attempt; failure preserves the funded voucher backup.
  const attach = await controller.attachVoucherFunding(tipId, slateId);
  if (attach.error || !attach.data) {
    return {
      ok: false, recoveryTipId: tipId,
      error: `Voucher broadcast (slate ${slateId}) but couldn't attach funding to backend tip ${tipId} on this attempt: ${attach.error ?? 'unknown'}. Open this asset on Home → tap the tip to Clawback.`,
    };
  }

  // Grin needs ~10 confirmations before share URL is live.
  return {
    ok: true,
    tipId,
    shareUrl: fields.isPublic
      ? buildShareUrl(tipId, urlFragmentEncoded, shareUrl)
      : null,
    shareUrlPending: fields.isPublic,
  };
  } catch {
    return { ok: false, ...(recoveryTipId ? { recoveryTipId } : {}), error: 'Grin funding was interrupted. Retained input holds and any encrypted voucher backup were preserved; inspect the funding state before another payment.' };
  } finally { await controller.close(); }
}

/** Generate a UUID-shaped hex string. Voucher txs need a slate_id for
 *  backend bookkeeping (the tx isn't slate-shaped; the kernel excess
 *  is the on-chain identifier). */
function randomBytesHexUuidLike(): string {
  const bytes = randomBytes(16);
  // Set version (4) and variant bits per RFC 4122.
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Compose the claim URL for a public tip. The URL fragment carries
 * the symmetric key, which never reaches the server: only the
 * claimer (who has the URL) can decrypt.
 *
 * Format matches the existing claim.smirk.cash landing page that
 * v0.2.4 users have been clicking; keeps cross-version compat.
 */
function buildShareUrl(
  tipId: string,
  urlFragmentEncoded: string | undefined,
  backendShareUrl?: string | null,
): string | null {
  if (!urlFragmentEncoded) return null;
  // The backend already builds this from its own `TIP_SHARE_BASE`
  // (`api/tips.rs` `share_url`) and returns it on the create response. Prefer it:
  // hardcoding smirk.cash meant a self-hosted instance produced links pointing
  // at OUR landing page for a tip only THEIR backend can settle, so the claim
  // simply failed. Fall back to the constant only when the operator has not set
  // a share base, which keeps existing smirk.cash links working.
  if (backendShareUrl) {
    return `${backendShareUrl.replace(/\/$/, '')}#${urlFragmentEncoded}`;
  }
  return `https://smirk.cash/tip/${tipId}#${urlFragmentEncoded}`;
}
