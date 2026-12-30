/**
 * Wallet ↔ backend bootstrap flows: auth + balance fetch.
 *
 * Layered above `@smirk/core/api` (raw HTTP client) and
 * `@smirk/core/keystore` (unlocked wallet). Belongs in core because
 * extension and desktop share the flow; the storage and UI shells differ.
 *
 * ## Auth
 *
 * Two-step:
 *   1. `checkRestore(fingerprint, keys)`: does the backend remember
 *      this wallet? If yes, retrieve the previously-stored XMR / WOW
 *      LWS scan start heights so we can resume scanning from the
 *      right block instead of either rescanning from genesis (slow)
 *      or starting from "now" (misses balance).
 *   2. `extensionRegister(...)`: sign the canonical
 *      single-use instance and key descriptor with the derived BTC
 *      private key (Bitcoin message signature, BIP-137-shaped Base64),
 *      submit with all five public keys + fingerprint + the start
 *      heights from step 1. Backend looks up by fingerprint, verifies
 *      the signature, and returns a JWT.
 *
 * The same `extensionRegister` endpoint creates a new user if none
 * exists for that fingerprint (`isNew: true`), so a single call covers
 * both first-run and subsequent unlocks.
 *
 * The access token is cached in-memory only via
 * `globalThis.__smirk_api_token__` (`SmirkApi.setAccessToken`). We do
 * NOT persist the refresh token to `chrome.storage.local`
 * (legacy pattern flagged in the 2026-05-10 audit); re-running this
 * bootstrap on SW restart is cheap and avoids a plaintext-credential
 * surface.
 */

import { requireRestoreState, registeredRestoreState } from './restore-state';
import { buildKeysList, importAuthMode, onboardingWalletBirthday, assertRestoreContext, grinRestoreSelection, type OnboardingIntent, type RestoreContext } from './restore-plan';
import { isNostrIdentityConflict, NOSTR_IDENTITY_CONFLICT } from './nostr-identity-conflict';
import { legacyBtcRotationProof, legacyMergeAllowed } from './legacy-rotation';
import { bytesToHex } from './crypto';
import { walletLoginProof } from './login-proof';
import type { UnlockedWallet } from './keystore';
import type { SmirkApi } from './api';
import { loadCapabilities, capAllowsPrices, pinBackend } from './api';
import { chainProviders, type ChainProviderRegistry, type UtxoAddressRef } from './chain';
import { btcLtcFreshAddrsEnabled } from './utxo-addressbook';
import {
  solvePowChallenge,
  isPowRequiredRejection,
  POW_CHECK_INCOMPLETE,
  requiredRestorePowBits,
  solveRestorePow,
  type AltchaPayload,
  type RestorePowPolicy,
} from './pow';
import type { GrinPendingOverlay } from './payments/grin-pending-overlay';
import { createdGrinScanSelection, loadGrinScanCapabilities, pricedGrinScan, type GrinCreatedOrigin, type GrinScanSelection } from './grin-restore-scan';

/** Grin coinbase maturity: coinbase outputs are unspendable for 1440 blocks. */
const GRIN_COINBASE_MATURITY = 1440;

export interface BootstrapAuthResult {
  userId: string;
  username?: string;
  isNew: boolean;
  /** Fresh check-restore evidence. Missing cached evidence never admits creation. */
  restoreState?: 'new' | 'existing';
  /** Import auth is not scan admission; balance/spend callers need the live context. */
  restorePending?: boolean;
  creationRequested?: true;
  /** LWS scan-start heights echoed by the backend, if known. */
  xmrStartHeight?: number;
  wowStartHeight?: number;
}

/**
 * Build the keys list as the backend expects it.
 *
 * For Cryptonote chains (XMR, WOW), the backend identifies a wallet by
 * its **public spend key**: the half of the address that's tied to
 * the spend authority. The public view key is sent separately because
 * the LWS needs it to scan; but the wallet's identity per the backend
 * is the spend key.
 *
 * Match the legacy `smirk-extension` exactly here, otherwise
 * `checkRestore` returns `keysValid: false` and we silently lose the
 * stored start heights, which is exactly the symptom we just hit.
 */

/**
 * Sign in (or register if first time) the unlocked wallet against the
 * backend, and cache the resulting access token on the API client.
 *
 * **Smirk-only-imports posture.** The wallet only ever creates or
 * imports Smirk-shaped seeds, so the backend is the canonical source of
 * truth for *birthday* (the wallet creation timestamp + LWS start
 * heights). The first registration writes this; every subsequent
 * registration, including re-imports after a clean reinstall, reads
 * it back via `checkRestore`. We never start an XMR/WOW LWS scan from
 * "now" for an existing wallet, which would silently miss historical
 * balance.
 *
 * Explicit imports suppress birthday and scan-height writes during auth. Their
 * selected origins are planned and admitted separately. Ordinary cold unlocks
 * require an existing matching account; only the Create onboarding flow may
 * establish a new birthday.
 *
 * Throws if the backend rejects the signature or the network fails.
 * Caller should surface the error to the user: auth is required for
 * any subsequent balance / tip / signing operation.
 */
/**
 * Optional dependency injection for `bootstrapAuth` callers.
 *
 * `powSolver` lets the host wallet plug in its own PoW pipeline. The
 * extension wires this to a background-service-worker job that
 * survives popup close (so a screenshot or alt-tab during the ~2s
 * solve doesn't kill the registration). The Tauri desktop and
 * future Capacitor builds can keep the inline solver since their
 * popup-style hosts don't have the same lifecycle problem.
 *
 * Resolve with the `altchaSolution` payload to attach (an
 * `altcha-lib` `{ challenge, solution }` envelope) or `null` to
 * proceed without one: the graceful-migration path the backend
 * accepts during the v0.2 → v0.3 window.
 */
export interface BootstrapAuthOptions {
  onboardingIntent?: OnboardingIntent;
  /** Unix seconds retained before an explicit Create first writes the keystore. */
  creationBirthday?: number;
  /** Ordinary unlock must never create this existing keystore on another backend. */
  requireExistingWallet?: boolean;
  /**
   * Host-provided PoW solver. Receives the bound api client and
   * resolves with the `AltchaPayload` envelope (or `null` on soft
   * failure). Defaults to the in-process `solvePowChallenge` when
   * omitted.
   *
   * The typed return is non-negotiable: see `pow.ts::AltchaPayload`
   * comment. A regression here is what caused the 2026-06-11 wallet
   * registration outage (bare Solution sent instead of envelope).
   */
  powSolver?: (api: SmirkApi) => Promise<AltchaPayload | null>;
}

export async function bootstrapAuth(
  api: SmirkApi,
  wallet: UnlockedWallet,
  options: BootstrapAuthOptions = {},
): Promise<BootstrapAuthResult> {
  // This sign-in, and the token it mints, belong to the backend `api` points at
  // now. Checked after every await below and again before the token goes in:
  // the client can be re-pointed while a request is in flight.
  const creationBirthday = onboardingWalletBirthday(options.onboardingIntent, options.creationBirthday, false);
  const pinned = pinBackend(api);
  const keys = buildKeysList(wallet);

  const restore = await requireRestoreState(api, { fingerprint: wallet.fingerprint, keys });
  pinned.assertCurrent();
  if (options.requireExistingWallet && (!restore.exists || restore.keysValid !== true)) throw new Error('This wallet is not registered on the selected server. Review its restore choices before importing.');
  const onboardingIntent = await importAuthMode(api, { fingerprint: wallet.fingerprint, keys }, options.onboardingIntent, restore);
  pinned.assertCurrent();
  const importing = options.onboardingIntent?.kind === 'import';
  const isKnownWallet = restore.exists;
  const xmrStartHeight = isKnownWallet ? restore.xmrStartHeight ?? undefined : undefined;
  const wowStartHeight = isKnownWallet ? restore.wowStartHeight ?? undefined : undefined;

  // For an unknown-fingerprint wallet, stamp the birthday now so the
  // backend can hand it back next time. For a known wallet the backend
  // already has it; ignore on resubmission.
  const walletBirthday = isKnownWallet || importing ? undefined : creationBirthday;

  // ALTCHA proof-of-work.
  //
  // A wallet `checkRestore` does not know always solves: that is the
  // Sybil gate doing its job.
  //
  // A known wallet skips the solve as a FAST PATH, which saves ~3-5s of
  // PBKDF2 on every lock+unlock. It does not mirror the backend's rule.
  // `checkRestore` matches the seed fingerprint, while `extension_register`
  // waives PoW only when the submitted BTC key's `pubkey_hash` is already on
  // file. A pre-v0.3 wallet (a `migrate-legacy` row keyed by its `m/44'`
  // BTC key) is known by fingerprint and not by key, and the rotation and
  // adopt branches enforce PoW as well. So a refusal for want of a solution
  // (`isPowRequiredRejection`) means: solve once and resend, with the same
  // keys and a fresh signature and rotation proof.
  //
  // One adopt is never solved: onto a row registered under an npub, which
  // smirk-backend-core 45b0143 and later refuse with a 409 that no solve can
  // change (`isNostrIdentityConflict`). Older backends asked for PoW there.
  //
  // Host wallets can inject their own solver via `options.powSolver`
  // (the extension passes a background-SW-backed solver so the work
  // survives popup close; see `packages/extension/src/popup/jobs/`).
  const solvePow = options.powSolver ?? solvePowChallenge;

  // The rotation proof goes only to a server that advertises the hardened
  // merge (`legacyMergeAllowed`). Read once, before any signing.
  const rotationAllowed = isKnownWallet && !!wallet.seed && (await legacyMergeAllowed(api));
  pinned.assertCurrent();

  const register = (altchaSolution: AltchaPayload | null) => {
    pinned.assertCurrent();
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = walletLoginProof(pinned.url, timestamp, wallet.fingerprint, keys, wallet.keys.btc.privateKey);
    // A wallet the backend already knows may still be registered under its
    // pre-v0.3 BTC key (`migrate-legacy` rows). Prove control of that key so the
    // backend carries the identity over instead of minting a new one. Needs the
    // seed, which a fresh password unlock (and every import) has, and a server
    // that advertises the hardened merge. The proof binds the timestamp, so it
    // is signed afresh for every attempt.
    const rotation =
      rotationAllowed && wallet.seed
        ? legacyBtcRotationProof(wallet.seed, keys[0]!.publicKey, timestamp, pinned.url)
        : null;
    return api.extensionRegister({
      keys,
      seedFingerprint: wallet.fingerprint,
      ...(onboardingIntent ? { onboardingIntent } : {}),
      signedTimestamp: timestamp,
      signature,
      ...(rotation ?? {}),
      ...(walletBirthday !== undefined ? { walletBirthday } : {}),
      ...(!importing && xmrStartHeight !== undefined ? { xmrStartHeight } : {}),
      ...(!importing && wowStartHeight !== undefined ? { wowStartHeight } : {}),
      ...(altchaSolution !== null ? { altchaSolution } : {}),
    });
  };

  let altchaSolution: AltchaPayload | null = isKnownWallet ? null : await solvePow(api);
  let result = await register(altchaSolution);

  if ((result.error || !result.data) && altchaSolution === null && isPowRequiredRejection(result)) {
    altchaSolution = await solvePow(api);
    if (altchaSolution === null) throw new Error(POW_CHECK_INCOMPLETE);
    result = await register(altchaSolution);
  }

  if (result.error || !result.data) {
    // The seed's account is registered under an npub this wallet did not sign
    // in with. Not PoW-shaped, so the resend above never ran; say what to do
    // instead of echoing the backend's terse refusal.
    if (isNostrIdentityConflict(result)) throw new Error(NOSTR_IDENTITY_CONFLICT);
    throw new Error(result.error ?? 'Auth failed');
  }

  // Only while `api` still points at the backend that minted it.
  pinned.installToken(result.data.accessToken);

  const scanState = await registeredRestoreState(api, { fingerprint: wallet.fingerprint, keys }, restore);
  pinned.assertCurrent();

  // Grin slatepack registration deliberately does NOT happen here.
  // A `wallets` row is what the relay's address-match join
  // (`recipient_address IN (SELECT address FROM wallets WHERE user_id
  // = $1 AND asset = 'grin')`) and address→user lookup match on, but
  // `wallet.addresses.grin` is @smirk/core's legacy `SHA256(master ||
  // "smirk:grin:v1")` derivation, which does NOT match the canonical
  // grin-wallet/Grim address `@smirk/wasm`'s `slatepack_address`
  // produces. Registering the legacy value made senders encrypt to a
  // pubkey the receiver's wasm-derived secret could not decrypt, so
  // every Smirk-to-Smirk Grin send failed with "age decrypt: No
  // matching keys found". The popup registers the canonical address
  // after wasm init (packages/extension/src/popup/index.tsx).

  return {
    userId: result.data.user.id,
    ...(result.data.user.username !== undefined ? { username: result.data.user.username } : {}),
    // Namespaced backend puts is_new at the top level (data.isNew); a flat
    // backend may nest it under user. Read both so onboarding branches correctly.
    isNew: result.data.isNew ?? result.data.user.isNew ?? false,
    restoreState: isKnownWallet ? 'existing' : 'new',
    ...(importing ? { restorePending: true } : {}),
    ...(options.onboardingIntent?.kind === 'create' ? { creationRequested: true as const } : {}),
    ...(scanState.xmrStartHeight != null ? { xmrStartHeight: scanState.xmrStartHeight } : {}),
    ...(scanState.wowStartHeight != null ? { wowStartHeight: scanState.wowStartHeight } : {}),
  };
}

/**
 * Per-asset balance, in atomic units.
 *
 * - `confirmed`: spendable right now (received - locked - server-claimed-spent).
 * - `pending`: known incoming + locked-but-not-yet-spendable + outgoing-in-mempool, lumped.
 * - `error`: per-asset fetch failure; UI can show "—" or a retry.
 *
 * NOTE: For XMR/WOW, the spent-output set returned by the LWS is
 * server-claimed and unverified. A malicious LWS could over-report
 * spent (under-reporting our balance), but cannot under-report spent
 * (over-reporting our balance) without knowing our spend key. The
 * wallet filters `spent_outputs` by recomputing each key image with
 * the spend key when a `verifyKeyImage` implementation is injected
 * (see `FetchBalancesOptions.verifyKeyImage`); without one it falls
 * back to trusting the server's list.
 */
export interface AssetBalance {
  /** Spendable right now: total received − verified spent − locked. */
  confirmed: bigint;
  /**
   * Incoming, not-yet-mineable balance: the server-reported mempool
   * amount. For CryptoNote chains this is purely incoming; outgoing is
   * tracked separately by `pendingOutgoing` and reconciled through
   * `verifiedSpentInputs`.
   */
  pending: bigint;
  /**
   * On-chain but inside the protocol lock window. CryptoNote chains
   * (XMR ≥10 confs to spend, WOW ≥4 confs) expose this so the UI can
   * tell the user "your change is in the chain but not spendable for
   * another N minutes". Optional: UTXO chains and Grin leave this
   * undefined since they don't carry a meaningful lock-window concept
   * in our flow.
   */
  locked?: bigint;
  error?: string;
  /**
   * True when this value is a LAST-KNOWN carry-over: the latest fetch errored,
   * so {@link mergeBalancesKeepLastKnown} kept the previous good value rather
   * than flashing the row to 0. The UI shows a subtle "not fresh" affordance.
   */
  stale?: boolean;
  /** Local time of this observation, preserved when a refresh fails. */
  observedAt?: number;
  /**
   * The server answered that it is still reading this wallet's history. Set
   * with `error`, so a last-known amount is kept, and shown as scanning even
   * when no progress figure could be read.
   */
  syncing?: true;
  /**
   * LWS scan progress for this asset (XMR/WOW/Grin). The
   * displayed balance may be stale until the scanner catches up.
   * Undefined for assets that don't use LWS or when the scan is current.
   */
  scanProgress?: ScanProgress;
  /**
   * Chain-appropriate identifiers of inputs the network now reflects
   * as spent, in the same format as `PendingOutgoingTx.inputs`. For
   * CryptoNote (XMR/WOW) these are the lowercase-hex key images that
   * verified against our spend key (the same computation as the
   * balance verified-spent path; surfacing is free). Consumed by
   * `reconcilePendingOutgoing()` to drop in-flight entries whose
   * inputs are all now reflected as spent. UTXO chains and Grin
   * leave this undefined: BTC/LTC entries reconcile against the
   * backend's tx history (`reconcileUtxoPendingOutgoing`), Grin's
   * via timing age-out.
   */
  verifiedSpentInputs?: string[];
}

/**
 * Verifies a server-reported spent-output by recomputing its key image
 * with the wallet's spend key. Returns the recomputed key image as
 * lowercase hex. Compare against the server's reported `key_image`;
 * mismatch means false positive (the LWS thought an output of yours
 * was spent, but it's actually a decoy in someone else's ring).
 *
 * Without this filter we'd subtract decoys from `total_received` and
 * over-report spend, often showing 0 when the real balance is positive.
 *
 * Injected as a dependency so `@smirk/core` doesn't pull in WASM;
 * each platform shell provides its own verifier (extension uses
 * `@smirk/wasm` directly, mobile may use a native module, etc.).
 */
export type KeyImageVerifier = (params: {
  privateViewKeyHex: string;
  privateSpendKeyHex: string;
  txPubKeyHex: string;
  outputIndex: number;
  /**
   * Subaddress index the output being verified was RECEIVED at. Both omitted
   * (or `(0, 0)`) means the primary address, which is the pre-subaddress call
   * and stays byte-identical. For a subaddress output both MUST be supplied:
   * the subaddress secret is folded into the key offset, so the key image of a
   * subaddress output cannot be reproduced from the primary index.
   *
   * An implementation that cannot honour a non-primary index must THROW rather
   * than fall back to the primary one. A silently-primary answer looks exactly
   * like a decoy mismatch, and the caller would leave a real spend
   * unsubtracted.
   */
  subaddrMajor?: number;
  subaddrMinor?: number;
}) => Promise<string>;

export interface ScanProgress {
  scannedHeight: number;
  blockchainHeight: number;
  /** 0–1; useful directly for a UI progress bar. */
  fraction: number;
  grin?: {
    birthHeight: number;
    phase: 'waiting-for-birth' | 'scanning' | 'awaiting-coverage';
    sampleStale?: true;
  };
}

export type Balances = Record<'btc' | 'ltc' | 'xmr' | 'wow' | 'grin', AssetBalance>;

/** The five wallet assets, in canonical display order. */
export const BALANCE_ASSETS = ['btc', 'ltc', 'xmr', 'wow', 'grin'] as const;

/**
 * Merge a fresh balance set over the last-known one, PREFERRING the last-known
 * value for any asset whose fresh fetch errored. A transient LWS/electrum failure
 * returns a zeroed `{error}` balance; overwriting a good cached value with that
 * makes the row "disappear" (flash to 0, the reported XMR/WOW symptom). Kept
 * values are flagged `stale` so the UI can warn without hiding the number.
 *
 * Precedence per asset: a clean fresh value wins; otherwise the last good value
 * (marked stale); otherwise the fresh errored value (nothing better to show).
 */
export function mergeBalancesKeepLastKnown(
  prev: Balances | null | undefined,
  fresh: Balances,
): Balances {
  if (!prev) return fresh;
  const out = {} as Balances;
  for (const id of BALANCE_ASSETS) {
    out[id] = mergeAssetBalanceKeepLastKnown(prev[id], fresh[id]);
  }
  return out;
}

/** Preserve a last-known amount without discarding a fresh Grin scanner observation. */
export function mergeAssetBalanceKeepLastKnown(
  previous: AssetBalance | undefined,
  fresh: AssetBalance,
): AssetBalance {
  if (!fresh.error || !previous || previous.error) return fresh;
  const priorProgress = previous.scanProgress;
  const progress = fresh.scanProgress ?? (priorProgress?.grin
    ? { ...priorProgress, grin: { ...priorProgress.grin, sampleStale: true as const } }
    : priorProgress);
  return { ...previous, stale: true, ...(progress ? { scanProgress: progress } : {}) };
}

/**
 * Fetch all five asset balances in parallel. For XMR/WOW this also
 * idempotently registers the wallet's view key with the backend's LWS
 * (no-op if already registered, with start heights when available so
 * historical balance is reachable). Returns a partial result if any
 * asset fails; failures are recorded per-asset on `AssetBalance.error`.
 */
export interface FetchBalancesOptions {
  restoreContext?: RestoreContext | undefined;
  loadGrinCreatedOrigin?: (() => Promise<GrinCreatedOrigin | undefined>) | undefined;
  /**
   * The operator's restore pricing, straight from `GET /capabilities.restore`.
   *
   * Needed because a deep rescan is priced: past `pow_free_days` the backend
   * demands a hashcash nonce whose difficulty grows with depth. Without this
   * the grin scan below cannot know what it owes, and a priced backend rejects
   * it with "this restore depth requires an N-bit proof-of-work nonce".
   *
   * Omit it and the scan falls back to letting the backend pick the depth,
   * which is the pre-2026-08-24 behaviour and fails on any priced operator.
   */
  restorePolicy?: RestorePowPolicy | undefined;

  /**
   * The API handle, used to resolve the restore policy when `restorePolicy` was
   * not supplied.
   *
   * A caller holding capabilities in component state cannot be relied on to
   * have them yet: the extension popup loads `/capabilities` asynchronously and
   * fetches balances on the same tick, so the first fetch saw `null` and
   * silently skipped the restore proof-of-work. That put GRIN straight back to
   * "this restore depth requires a 9-bit proof-of-work nonce" in the shipped
   * wallet while the fix tested green everywhere else. `loadCapabilities` is
   * cached, so resolving it here costs nothing after the first call.
   */
  api?: SmirkApi | undefined;

  /**
   * When provided, filter LWS-reported `spent_outputs` by recomputing
   * their key images locally with the wallet's spend key; only the
   * matches are subtracted from `total_received`. Without this the
   * popup over-subtracts (LWS includes decoys-of-your-outputs as
   * candidate spends, since it can't tell with view-key alone).
   *
   * Strongly recommended for XMR/WOW. Without it the displayed balance
   * is a lower bound (sometimes 0 when there are real funds present).
   */
  verifyKeyImage?: KeyImageVerifier;

  /**
   * The chain-provider registry. Defaults to the global `chainProviders`
   * (which targets the Smirk backend). When a server-options config swaps a
   * chain to a direct source (electrum, lws), balance reads for that chain
   * come from there instead. Injectable so tests can supply a mock registry.
   */
  providers?: ChainProviderRegistry;

  /**
   * Optional whitelist of asset ids to actually fetch. When omitted,
   * every supported asset is fetched (legacy behavior). When set,
   * any asset NOT in the list gets a zeroed `AssetBalance` returned
   * and ZERO network round-trips are made for it.
   *
   * Used by `Show/Hide assets` to keep backend round-trips
   * proportional to what the user wants to see; hiding 2-3 assets
   * cuts the popup-open balance-fetch cost by 40-60%.
   *
   * Shape stays stable regardless: `Balances` always has all 5
   * keys, callers that read by id never need to null-check.
   */
  visibleAssetIds?: ReadonlyArray<string>;

  /**
   * Progressive-render callback. Fires *each time* a per-asset
   * balance resolves, before the overall `Promise<Balances>`
   * settles. Lets the UI paint each row as soon as its chain is
   * back, rather than waiting for the slowest chain (often an
   * LWS scan still catching up). Cold-start XMR can lag minutes
   * behind blockchain tip; BTC/LTC/Grin shouldn't wait for it.
   *
   * Fires once per asset. May fire in any order. Failures are
   * delivered through the same callback with the error field on
   * the AssetBalance set (matches the all-or-nothing return path's
   * per-asset error semantics).
   */
  onAssetBalance?: (assetId: keyof Balances, balance: AssetBalance) => void;

  /**
   * The wallet's Grin `rewind_hash` (64-hex view credential). Computed on the
   * host side (which has wasm + the mnemonic) and threaded down so `@smirk/core`
   * stays wasm-free. When absent, the Grin balance is returned zeroed with no
   * network round-trip (never throws); a host that can't derive it (locked, no
   * wasm) simply shows 0 for Grin.
   */
  grinRewindHash?: string;

  /**
   * The client-only Grin pending overlay. Used to (a) subtract just-spent
   * inputs from `confirmed`, and (b) surface unconfirmed change/incoming as
   * `pending`. Reconciled against the fresh scan at fetch time. When absent, the
   * balance is derived from scan alone (no pending/exclusion adjustment).
   */
  grinPending?: GrinPendingOverlay;

  /**
   * Active backend base URL. Folded into the one-time LWS-registration key
   * ({@link registeredLwsAccounts}) alongside `bootstrap.userId` so a backend
   * switch re-registers the account against the NEW instance instead of the
   * old `asset:address` flag suppressing it forever. Optional: absent falls
   * back to `''`, preserving the pre-federation single-backend behavior.
   */
  backendUrl?: string;

  /**
   * Precomputed BTC/LTC scan refs for callers using the legacy client flag.
   * Wallet hosts with capability-based discovery use resolveUtxoAddressRefs.
   */
  utxoAddressRefs?: { btc?: UtxoAddressRef[]; ltc?: UtxoAddressRef[] };

  /** Resolve the wallet's known and discovered address set independently per asset. */
  resolveUtxoAddressRefs?: (asset: 'btc' | 'ltc') => Promise<UtxoAddressRef[] | undefined>;

  /**
   * Report which of the supplied {@link utxoAddressRefs} were observed holding
   * on-chain activity, per asset. The host folds these back into its address
   * book (`recordUtxoActivity`) so both gap windows slide forward: receive
   * indices unlock further fresh addresses, and change indices are discovered
   * on a wallet whose local `changeNext` is 0 (a from-seed restore, a cleared
   * profile, or change created on another device).
   *
   * Supplying it costs one extra multi-address round-trip per UTXO asset,
   * issued in parallel with the balance read, and only when
   * `utxoAddressRefs` is present (so never on the default flag-off path).
   * Best-effort: a failure here never affects the balance.
   */
  onUtxoActivity?: (asset: 'btc' | 'ltc', activeAddresses: string[]) => void | Promise<void>;

  /**
   * Treat a spend record with NO reported subaddress index as SPENT rather than
   * as an unverifiable candidate to skip (XMR/WOW).
   *
   * The host sets this when subaddress receive is enabled, because from that
   * point on the wallet can hold outputs whose key image cannot be reproduced
   * from the primary index. Skipping those leaves already-spent money on the
   * balance permanently; counting them can only under-report, which is the
   * survivable direction.
   *
   * Default OFF, which is exactly today's behavior: an unindexed candidate is
   * verified against the primary index and skipped on mismatch, so ring decoys
   * are not subtracted.
   */
  strictSpentSubaddrIndex?: boolean | Partial<Record<'xmr' | 'wow', boolean>>;
}

export async function fetchAllBalances(
  wallet: UnlockedWallet,
  bootstrap: BootstrapAuthResult,
  options: FetchBalancesOptions = {},
): Promise<Balances> {
  if (bootstrap.restorePending || options.restoreContext) {
    if (!options.restoreContext || !options.api) throw new Error('Import scan admission is pending. Retry the retained restore choices.');
    assertRestoreContext(options.restoreContext, options.api, wallet, options.grinRewindHash);
  }
  // Resolve the restore policy ONCE, preferring what the caller passed but
  // falling back to the cached capabilities. Callers that hold caps in
  // component state race their own first balance fetch; see `api` on
  // FetchBalancesOptions.
  const restorePolicy: RestorePowPolicy | undefined =
    options.restorePolicy ??
    (options.api ? ((await loadCapabilities(options.api))?.restore ?? undefined) : undefined);

  if (options.restoreContext) assertRestoreContext(options.restoreContext, options.api!, wallet, options.grinRewindHash);
  const notRestored = (asset: string): AssetBalance => ({ confirmed: 0n, pending: 0n, error: `${asset.toUpperCase()} was skipped during import. Restore it explicitly before use.` });

  const xmrViewKeyHex = bytesToHex(wallet.keys.xmr.privateViewKey);
  const wowViewKeyHex = bytesToHex(wallet.keys.wow.privateViewKey);
  const xmrSpendKeyHex = bytesToHex(wallet.keys.xmr.privateSpendKey);
  const wowSpendKeyHex = bytesToHex(wallet.keys.wow.privateSpendKey);

  // Visibility gate: skip the network round-trip for any asset the
  // user has hidden in Settings. We still return a zeroed
  // AssetBalance for hidden assets so the shape is stable for
  // consumers: totals math, asset-detail direct-nav, etc. all keep
  // working without per-call branching. See
  // docs/MULTI_ASSET_ARCHITECTURE.md for the long-form rationale.
  const visible = (id: string): boolean =>
    !(options.visibleAssetIds && !options.visibleAssetIds.includes(id));
  const zero: AssetBalance = { confirmed: 0n, pending: 0n };
  const providers = options.providers ?? chainProviders;

  // Wrap each fetch so its callback fires as soon as the underlying
  // promise resolves, independent of the slowest sibling. The
  // outer Promise.all still waits for everything (for the return
  // value), but the UI gets per-asset updates progressively.
  const tap = <K extends keyof Balances>(
    id: K,
    p: Promise<AssetBalance>,
  ): Promise<AssetBalance> =>
    options.onAssetBalance
      ? p.then(
          (b) => {
            if (b !== zero && !b.error && !b.stale) b = { ...b, observedAt: Date.now() };
            options.onAssetBalance!(id, b);
            return b;
          },
          (e) => {
            const err: AssetBalance = {
              confirmed: 0n,
              pending: 0n,
              error: e instanceof Error ? e.message : 'Fetch failed',
            };
            options.onAssetBalance!(id, err);
            return err;
          },
        )
      : p;

  const readUtxoBalance = async (asset: 'btc' | 'ltc'): Promise<AssetBalance> => {
    try {
      const refs = options.resolveUtxoAddressRefs
        ? await options.resolveUtxoAddressRefs(asset)
        : btcLtcFreshAddrsEnabled() ? options.utxoAddressRefs?.[asset] : undefined;
      return await fetchUtxoBalance(providers, asset, wallet.addresses[asset], refs, options.onUtxoActivity);
    } catch (error) {
      return { confirmed: 0n, pending: 0n, error: error instanceof Error ? error.message : 'Address or balance scan failed.' };
    }
  };
  const [btc, ltc, xmr, wow, grin] = await Promise.all([
    tap(
      'btc',
      visible('btc')
        ? readUtxoBalance('btc')
        : Promise.resolve(zero),
    ),
    tap(
      'ltc',
      visible('ltc')
        ? readUtxoBalance('ltc')
        : Promise.resolve(zero),
    ),
    tap(
      'xmr',
      options.restoreContext?.skippedAssets.includes('xmr')
        ? Promise.resolve(notRestored('xmr'))
        : visible('xmr')
        ? fetchLwsBalance(
            providers,
            bootstrap.userId,
            options.backendUrl ?? '',
            'xmr',
            wallet.addresses.xmr,
            xmrViewKeyHex,
            xmrSpendKeyHex,
            options.restoreContext ? undefined : bootstrap.xmrStartHeight,
            options.verifyKeyImage,
            options.strictSpentSubaddrIndex === true || (typeof options.strictSpentSubaddrIndex === 'object' && options.strictSpentSubaddrIndex.xmr === true),
            restorePolicy,
            options.restoreContext?.assets.xmr?.startHeight ?? undefined,
          )
        : Promise.resolve(zero),
    ),
    tap(
      'wow',
      options.restoreContext?.skippedAssets.includes('wow')
        ? Promise.resolve(notRestored('wow'))
        : visible('wow')
        ? fetchLwsBalance(
            providers,
            bootstrap.userId,
            options.backendUrl ?? '',
            'wow',
            wallet.addresses.wow,
            wowViewKeyHex,
            wowSpendKeyHex,
            options.restoreContext ? undefined : bootstrap.wowStartHeight,
            options.verifyKeyImage,
            options.strictSpentSubaddrIndex === true || (typeof options.strictSpentSubaddrIndex === 'object' && options.strictSpentSubaddrIndex.wow === true),
            restorePolicy,
            options.restoreContext?.assets.wow?.startHeight ?? undefined,
          )
        : Promise.resolve(zero),
    ),
    tap(
      'grin',
      options.restoreContext?.skippedAssets.includes('grin')
        ? Promise.resolve(notRestored('grin'))
        : visible('grin') && options.grinRewindHash
        ? options.restoreContext && !options.restoreContext.assets.grin
          ? Promise.resolve({ confirmed: 0n, pending: 0n, error: 'Grin scan history is unknown on this server. Choose a restore-capable server and an explicit height.' })
          : fetchGrinBalance(
            providers,
            options.grinRewindHash,
            options.grinPending,
            restorePolicy,
            options.restoreContext ? grinRestoreSelection(options.restoreContext, options.api!, options.grinRewindHash) : undefined,
            options.restoreContext ? undefined : options.loadGrinCreatedOrigin,
            options.api,
            options.api ? readGrinScanOrigin(options.api, options.grinRewindHash) : undefined,
          )
        : Promise.resolve(zero),
    ),
  ]);

  return { btc, ltc, xmr, wow, grin };
}

async function fetchUtxoBalance(
  providers: ChainProviderRegistry,
  asset: 'btc' | 'ltc',
  address: string,
  refs?: UtxoAddressRef[],
  onUtxoActivity?: (asset: 'btc' | 'ltc', activeAddresses: string[]) => void | Promise<void>,
): Promise<AssetBalance> {
  // A supplied set includes the primary address and all locally known leaves.
  const useMulti = refs !== undefined && refs.length > 0;
  if (!useMulti) {
    const single = await providers.utxo(asset).getBalance(address);
    if (single.error || !single.data) {
      return { confirmed: 0n, pending: 0n, error: single.error ?? 'Network error' };
    }
    return {
      confirmed: BigInt(single.data.confirmed),
      pending: BigInt(single.data.unconfirmed),
    };
  }

  // The aggregate balance is the authoritative number and comes from the
  // balance route; it reports no per-address breakdown, so gap discovery needs
  // the tagged UTXO listing. Issued in parallel so it adds no latency, and it
  // is only requested when the host asked for activity reporting.
  const provider = providers.utxo(asset);
  const addresses = refs!.map((r) => r.address);
  const [result, listing] = await Promise.all([
    provider.getBalanceMulti(addresses),
    onUtxoActivity
      ? // `.then` off a resolved promise so a provider that throws synchronously
        // (or has no batch listing at all) degrades to "no discovery this pass"
        // instead of failing the balance read.
        Promise.resolve()
          .then(() => provider.listOutputsMulti(refs!))
          .catch(() => null)
      : Promise.resolve(null),
  ]);
  if (result.error || !result.data) {
    return { confirmed: 0n, pending: 0n, error: result.error ?? 'Network error' };
  }
  if (onUtxoActivity && listing && !listing.error && listing.data) {
    // Addresses currently holding an output. Best-effort and non-blocking: a
    // failure to widen the gap window must never fail a balance read.
    const active = [...new Set(listing.data.utxos.map((u) => u.address).filter((a): a is string => !!a))];
    if (active.length > 0) {
      try {
        await onUtxoActivity(asset, active);
      } catch (e) {
        console.warn('[smirk] utxo activity report failed', e);
      }
    }
  }
  return {
    confirmed: BigInt(result.data.confirmed),
    pending: BigInt(result.data.unconfirmed),
  };
}

/**
 * Accounts (`backend|userId|asset:address`) already sent to LWS registration
 * this session.
 *
 * LWS registration is one-time account setup, NOT something to repeat on every
 * balance poll. A re-register carrying the fixed wallet birthday makes the
 * backend rescan the account backwards to that birthday and reset its scan
 * cursor: the account then reads a 0 balance, slowly re-backfills, and gets
 * reset again on the next poll, so an old-birthday wallet never catches up. We
 * register at most once per account per session (the backend also treats an
 * existing account's re-registration as a no-op, but we don't rely on that).
 *
 * The key includes the active backend URL + userId (not just `asset:address`)
 * so a backend switch re-registers: the new instance's LWS account is a
 * DIFFERENT account, and an `asset:address`-only flag from the old backend
 * would otherwise suppress its one-time registration forever.
 */
const registeredLwsAccounts = new Set<string>();

async function fetchLwsBalance(
  providers: ChainProviderRegistry,
  userId: string,
  backendUrl: string,
  asset: 'xmr' | 'wow',
  address: string,
  viewKeyHex: string,
  spendKeyHex: string,
  startHeight: number | undefined,
  verifyKeyImage: KeyImageVerifier | undefined,
  strictSpentIndex: boolean,
  restorePolicy?: RestorePowPolicy | undefined,
  admittedStartHeight?: number | undefined,
): Promise<AssetBalance> {
  // A missing historical height is unknown, not permission to create at tip.
  // Read an existing account without mutation unless an explicit durable
  // height admits registration. Other assets remain independent.
  const observeExisting = startHeight === undefined;
  const acctKey = `${backendUrl}|${userId}|${asset}:${address}`;
  if (!observeExisting && !registeredLwsAccounts.has(acctKey)) {
    registeredLwsAccounts.add(acctKey);

    // Registering with a start height IS declaring a restore depth, and an
    // operator prices that depth exactly as it prices a grin rescan: past
    // `pow_free_days` a hashcash nonce is required, bound to
    // `(asset, address, start_height)`. Solve it before registering.
    //
    // xmr/wow have escaped this so far only because they usually register
    // inside the free window. Import a seed older than that and registration is
    // refused; because it is best-effort and the rejection is swallowed just
    // below, the symptom is a balance that reads zero forever with no error at
    // all, which is worse than the loud failure grin gave.
    let restorePowNonce: number | undefined;
    if (startHeight !== undefined && restorePolicy?.pow_days_per_bit) {
      const tipRes = await providers.lws(asset).getHeight();
      const tip = tipRes.data?.height ?? 0;
      if (tip > 0) {
        const bits = requiredRestorePowBits(asset, startHeight, tip, restorePolicy);
        restorePowNonce = await solveRestorePow(asset, address, startHeight, bits);
      }
    }

    const registration = await providers
      .lws(asset)
      .registerAccount(userId, address, viewKeyHex, startHeight, undefined, restorePowNonce)
      .catch((error: unknown) => ({ error: error instanceof Error ? error.message : 'Registration request failed' }));
    if (registration.error || !('data' in registration) || registration.data?.success !== true) {
      registeredLwsAccounts.delete(acctKey);
      return { confirmed: 0n, pending: 0n, error: registration.error ?? 'Scan registration was not confirmed by the backend.' };
    }
  }

  const result = await providers.lws(asset).getBalance(address, viewKeyHex)
    .catch((error: unknown) => ({ error: error instanceof Error ? error.message : 'Balance request failed' }));
  if (observeExisting && (result.error || !('data' in result) || !result.data
    || !Number.isSafeInteger(result.data.start_height) || result.data.start_height < 0)) {
    const cause = result.error ?? 'the backend did not return an existing account with a valid scan start height';
    return { confirmed: 0n, pending: 0n,
      error: `${asset.toUpperCase()} scan coverage is unknown: no saved start height, and ${cause}. No new scan was created.` };
  }
  if (result.error || !('data' in result) || !result.data) {
    return { confirmed: 0n, pending: 0n, error: result.error ?? 'Network error' };
  }

  if (admittedStartHeight !== undefined && (!Number.isSafeInteger(result.data.start_height) || result.data.start_height > admittedStartHeight)) {
    return { confirmed: 0n, pending: 0n, error: `${asset.toUpperCase()} scanner no longer covers the admitted restore origin. Recheck restore admission.` };
  }

  // Balance computation:
  //
  //   verified_spent = sum(spent_outputs where computed key_image == server's key_image)
  //   spendable      = max(0, total_received - verified_spent - locked_balance)
  //   pending        = locked_balance + pending_balance
  //
  // monero-lws cannot distinguish "your output spent by you" from
  // "your output appearing as a decoy in someone else's ring sig" with
  // the view key alone; it reports BOTH as candidate `spent_outputs`.
  // The spend-key-derived key image disambiguates them: if the server's
  // reported key_image matches what WE compute with the spend key, it's
  // a real spend; otherwise it's a decoy false positive.
  //
  // If `verifyKeyImage` isn't injected, fall back to trusting the
  // server's list (over-subtracts and may render 0 when balance is
  // actually positive). Always inject it in production paths.
  const total = BigInt(result.data.total_received);
  const locked = BigInt(result.data.locked_balance);
  const pending = BigInt(result.data.pending_balance);

  let spent = 0n;
  // Capture verified-spent key images for reconciliation. Same loop
  // that decides `spent` populates this: no extra wasm calls. Each
  // entry here is what the server flagged AND our spend key confirms,
  // so it's safe to use as a "spent" signal for pendingOutgoing.
  const verifiedSpentInputs: string[] = [];
  if (verifyKeyImage && result.data.spent_outputs.length > 0) {
    for (const out of result.data.spent_outputs) {
      // The index the output being spent was RECEIVED at. It comes off the
      // spend record, never off the enclosing transaction (that one is the
      // change index). Absent means the backend does not report it at all.
      const sub = out.subaddr_index;
      if (sub === undefined && strictSpentIndex) {
        // FAIL CLOSED. In subaddress mode an unindexed spend record cannot be
        // verified: recomputing against the primary index is guaranteed to
        // mismatch for a subaddress output, and treating that as a decoy is
        // what leaves already-spent money on screen forever (and makes later
        // sends fail for insufficient funds while the balance insists
        // otherwise). Subtracting an unverifiable candidate can only
        // UNDER-report, which is the survivable direction.
        spent += BigInt(out.amount);
        continue;
      }
      try {
        const computed = await verifyKeyImage({
          privateViewKeyHex: viewKeyHex,
          privateSpendKeyHex: spendKeyHex,
          txPubKeyHex: out.tx_pub_key,
          outputIndex: out.out_index,
          // Threaded ONLY when the backend actually reported an index. Omitted
          // otherwise, so a legacy backend's payload produces the exact
          // pre-subaddress call and the flag-off path is unchanged.
          ...(sub ? { subaddrMajor: sub.major, subaddrMinor: sub.minor } : {}),
        });
        if (computed.toLowerCase() === out.key_image.toLowerCase()) {
          spent += BigInt(out.amount);
          verifiedSpentInputs.push(computed.toLowerCase());
        }
        // else: false positive (decoy match). Skip. With the index supplied
        // this is a true decoy: a real spend of a subaddress output recomputes
        // to the reported key image.
      } catch (e) {
        // Failure to verify a single output shouldn't block the whole balance.
        // In strict (subaddress) mode a verifier that cannot compute this
        // output's key image is exactly the case that must not under-subtract,
        // so count it as spent; otherwise keep the historical behavior of
        // leaving it unsubtracted rather than over-subtracting decoys.
        if (strictSpentIndex) spent += BigInt(out.amount);
        console.warn('[smirk] key-image verify failed for one output', e);
      }
    }
  } else {
    // No verifier: legacy fallback (trust server, over-subtract).
    spent = result.data.spent_outputs.reduce(
      (acc, o) => acc + BigInt(o.amount),
      0n,
    );
  }

  const remaining = total - spent;
  const confirmed = remaining - locked;

  // Surface scan progress when LWS is materially behind the chain.
  // Threshold matches the auto-rescan threshold on the backend so we
  // don't flicker progress when LWS is within a few minutes of tip.
  const SCAN_LAG_THRESHOLD_BLOCKS = 5;
  const scannedHeight = result.data.scanned_height;
  const blockchainHeight = result.data.blockchain_height;
  const scanProgress: ScanProgress | undefined =
    blockchainHeight > 0 && scannedHeight + SCAN_LAG_THRESHOLD_BLOCKS < blockchainHeight
      ? {
          scannedHeight,
          blockchainHeight,
          fraction: Math.max(
            0,
            Math.min(
              1,
              (scannedHeight - result.data.start_height) /
                Math.max(1, blockchainHeight - result.data.start_height),
            ),
          ),
        }
      : undefined;

  // Split locked out of pending so the UI can render the two states
  // separately. Pre-Phase-2 they were lumped: "pending" included both
  // mempool incoming AND on-chain-but-locked, which obscured why a
  // user's balance was tied up.
  const lockedClamped = locked < 0n ? 0n : locked;
  return {
    confirmed: confirmed < 0n ? 0n : confirmed,
    pending,
    locked: lockedClamped,
    ...(scanProgress ? { scanProgress } : {}),
    ...(verifiedSpentInputs.length > 0 ? { verifiedSpentInputs } : {}),
  };
}

/** The server's retained scan origin and progress for this Grin wallet, or null when unreadable. */
function readGrinScanOrigin(
  api: Pick<SmirkApi, 'getGrinRestoreOrigin'>,
  rewindHash: string,
): () => Promise<{ startHeight: number; scanHeight: number } | null> {
  return async () => {
    const r = await api.getGrinRestoreOrigin(rewindHash);
    const d = r.data;
    if (!d?.exists || d.start_height === null || !Number.isSafeInteger(d.start_height) || d.start_height < 0) return null;
    // The origin read can race ahead of the reply that reported SCAN_SYNCING.
    // The successful balance scan is still what proves coverage to this client.
    const progress = d.scan_progress_height ?? d.scan_height;
    if (progress === null || !Number.isSafeInteger(progress) || progress < 0) return null;
    return { startHeight: d.start_height, scanHeight: progress };
  };
}

/**
 * Grin balance from `POST /wallet/grin/scan` (the source of truth) + chain tip
 * + the minimal local pending overlay. Grin has NO custodial balance endpoint;
 * we recompute every field from the scanned UTXO set:
 *
 *   confirmed = Σ value of MATURE outputs NOT in the pending-spent overlay
 *   locked    = Σ value of on-chain-but-immature outputs (coinbase inside 1440,
 *               or tip < lock_height)
 *   pending   = Σ overlay change/incoming values not yet visible in the scan
 *
 * Maturity: coinbase matures at `height + 1440`; regular outputs at
 * `max(height, lock_height)`. `scan.total_balance` is deliberately NOT trusted
 * for `confirmed`; it neither splits maturity nor subtracts pending-spent.
 */
async function fetchGrinBalance(
  providers: ChainProviderRegistry,
  rewindHash: string,
  overlay: GrinPendingOverlay | undefined,
  restorePolicy?: RestorePowPolicy | undefined,
  selection?: GrinScanSelection | undefined,
  loadCreatedOrigin?: () => Promise<GrinCreatedOrigin | undefined>,
  api?: SmirkApi,
  readOrigin?: (() => Promise<{ startHeight: number; scanHeight: number } | null>) | undefined,
): Promise<AssetBalance> {
  // Tip first, then the priced scan, through the one helper every grin scan
  // shares (see `grin-restore-scan.ts`).
  //
  // This call used to be `grin.scan({ rewindHash })` with no start height at
  // all, which let the backend choose, and it chooses its deepest permitted
  // scan. On an operator that prices restores (`pow_days_per_bit > 0`) that is
  // the most expensive possible request, so every grin balance read was
  // rejected with "this restore depth requires an N-bit proof-of-work nonce",
  // for every wallet, not only for genuinely old ones. Verified against
  // production on 2026-08-24. The spend path kept the bare call until the
  // v0.3.1 live run, which is why both now go through `pricedGrinScan`.
  const createdOrigin = selection ? undefined : await loadCreatedOrigin?.();
  if (createdOrigin) {
    const caps = api ? await loadGrinScanCapabilities(api) : null;
    selection = createdGrinScanSelection(createdOrigin, caps);
    restorePolicy = caps?.restore;
  }
  const { scan: scanRes, height: heightRes } = await pricedGrinScan(
    providers.grin(),
    rewindHash,
    restorePolicy,
    selection,
  );
  if (scanRes.code === 'SCAN_SYNCING') {
    // The server is still backfilling this wallet's history. That is progress,
    // not a failure: surface it as scan progress (banner plus the fast poll)
    // instead of a bare error that reads as a broken Grin. `error` stays set so
    // a last-known balance is kept rather than overwritten with this zero.
    const height = heightRes.data?.height;
    const tipNow = typeof height === 'number' && Number.isSafeInteger(height) && height >= 0 ? height : null;
    const origin = tipNow !== null && readOrigin ? await readOrigin().catch(() => null) : null;
    let scanProgress: ScanProgress | undefined;
    if (origin && tipNow !== null) {
      const birthHeight = origin.startHeight;
      const waiting = tipNow <= birthHeight || origin.scanHeight <= birthHeight;
      const atTip = !waiting && origin.scanHeight >= tipNow;
      scanProgress = {
        scannedHeight: waiting ? birthHeight : Math.min(origin.scanHeight, tipNow),
        blockchainHeight: tipNow,
        fraction: waiting ? 0 : Math.min(0.99, (origin.scanHeight - birthHeight) / (tipNow - birthHeight)),
        grin: { birthHeight, phase: waiting ? 'waiting-for-birth' : atTip ? 'awaiting-coverage' : 'scanning' },
      };
    }
    return {
      confirmed: 0n,
      pending: 0n,
      error: 'Grin is still scanning your history. Your balance will appear when the scan finishes.',
      syncing: true,
      ...(scanProgress ? { scanProgress } : {}),
    };
  }
  if (scanRes.error || !scanRes.data) {
    return { confirmed: 0n, pending: 0n, error: scanRes.error ?? 'Network error' };
  }
  const outputs = scanRes.data.outputs;
  // Tip is best-effort: without it we can't prove maturity, so treat every
  // on-chain output as still maturing (locked) rather than over-report
  // spendable. tip=0 → nothing counts as mature.
  const tip = heightRes.data?.height ?? 0;

  // Reconcile the overlay against this fresh scan BEFORE reading it, so settled
  // entries stop excluding inputs / inflating pending.
  if (overlay) await overlay.reconcile(outputs);
  const pendingSpent = overlay ? await overlay.selectablePendingSpent() : new Set<string>();

  let confirmed = 0n;
  let locked = 0n;
  for (const o of outputs) {
    const spendableHeight = o.is_coinbase
      ? o.height + GRIN_COINBASE_MATURITY
      : Math.max(o.height, o.lock_height);
    const mature = o.height > 0 && tip >= spendableHeight;
    if (mature) {
      // Just-spent (broadcast, not yet mined) inputs must not read as spendable.
      if (!pendingSpent.has(o.commit)) confirmed += BigInt(o.value);
    } else if (o.height > 0) {
      // On chain but still maturing (coinbase < 1440, or tip < lock_height).
      locked += BigInt(o.value);
    }
    // o.height === 0 shouldn't appear in a confirmed-UTXO scan; ignore.
  }

  // Unconfirmed change/incoming the scan can't see yet → pending.
  const pending = overlay ? BigInt(await overlay.pendingChangeValue(outputs)) : 0n;

  return { confirmed, locked, pending };
}

/**
 * USD prices keyed by asset id. `null` indicates the price feed
 * doesn't have a quote for that asset (e.g. WOW pre-listing).
 */
export type Prices = Record<'btc' | 'ltc' | 'xmr' | 'wow' | 'grin', number | null> & { quotedAt?: number };
export const QUOTE_TTL_MS = 10 * 60_000;

/** Fetch current spot prices in USD. Best-effort: returns nulls on failure.
 *  Opt-in: a backend that advertises no price feed (`features.prices: false`) is
 *  never hit; the wallet shows a clean no-fiat state instead of logging a 404.
 *  Permissive on unknown/legacy caps (preserves old behavior). */
export async function fetchPrices(api: SmirkApi): Promise<Prices> {
  const empty: Prices = { btc: null, ltc: null, xmr: null, wow: null, grin: null };
  if (!capAllowsPrices(await loadCapabilities(api))) return empty;
  const result = await api.getPrices();
  if (result.error || !result.data) {
    return empty;
  }
  // v3 backends nest the quotes under `prices` ({ currency, prices:{...},
  // updated_at }); legacy backends return them flat. Read whichever is present,
  // and coerce to number|null so a missing/opted-out quote is a clean null.
  const data = result.data as Record<string, unknown> & {
    prices?: Record<string, unknown>;
  };
  const now = Date.now();
  if ((data.prices !== undefined || data.currency !== undefined) &&
      (typeof data.currency !== 'string' || data.currency.toLowerCase() !== 'usd')) return empty;
  // A missing observation time cannot establish freshness, even on legacy feeds.
  const quotedAt = typeof data.updated_at === 'string' ? Date.parse(data.updated_at) : NaN;
  if (!Number.isFinite(quotedAt) || quotedAt > now + 60_000 || now - quotedAt > QUOTE_TTL_MS) return empty;
  const src = data.prices ?? data;
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
  return {
    quotedAt,
    btc: num(src.btc),
    ltc: num(src.ltc),
    xmr: num(src.xmr),
    wow: num(src.wow),
    grin: num(src.grin),
  };
}

/**
 * Sum across all assets converted to fiat at current prices. Skips
 * assets whose price is null (no quote available). Atomic-unit math
 * uses `BigInt`, then divides by `10 ** decimals` at the very end;
 * no floating-point on amounts, only on the (price * float) display.
 *
 * Counts confirmed + pending + locked, i.e. "total wealth on chain",
 * not "spendable right now". The locked component matters: a user
 * with 32 WOW change inside the 4-conf lock window has $X of value,
 * just not movable yet, and the headline shouldn't hide that.
 */
export function totalFiat(
  balances: Balances,
  prices: Prices,
  decimalsByAsset: Record<string, number>,
): number {
  return sumBalanceFieldFiat(balances, prices, decimalsByAsset, (b) =>
    b.confirmed + b.pending + (b.locked ?? 0n),
  );
}

/** Fiat sum of the `pending` field across all priced assets. */
export function pendingFiat(
  balances: Balances,
  prices: Prices,
  decimalsByAsset: Record<string, number>,
): number {
  return sumBalanceFieldFiat(balances, prices, decimalsByAsset, (b) => b.pending);
}

/** Fiat sum of the `locked` field across all priced assets. */
export function lockedFiat(
  balances: Balances,
  prices: Prices,
  decimalsByAsset: Record<string, number>,
): number {
  return sumBalanceFieldFiat(balances, prices, decimalsByAsset, (b) => b.locked ?? 0n);
}

function sumBalanceFieldFiat(
  balances: Balances,
  prices: Prices,
  decimalsByAsset: Record<string, number>,
  pick: (b: AssetBalance) => bigint,
): number {
  let total = 0;
  for (const [asset, balance] of Object.entries(balances) as Array<[
    keyof Balances,
    AssetBalance,
  ]>) {
    const price = prices[asset];
    if (price === null) continue;
    const decimals = decimalsByAsset[asset];
    if (decimals === undefined) continue;
    const value = pick(balance);
    if (value === 0n) continue;
    // Convert to a Number at this single boundary. For supported assets
    // the worst case is XMR (12 decimals) which fits well in a double's
    // 53-bit mantissa for any realistic balance.
    const asFloat = Number(value) / 10 ** decimals;
    total += asFloat * price;
  }
  return total;
}
