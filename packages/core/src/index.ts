/**
 * @smirk/core: wallet core library.
 *
 * Shared TypeScript code consumed by the browser extension, mobile app,
 * and desktop app. Houses:
 *
 * - **API client**: full-fat client for the Smirk backend
 *   (`auth`, `keys`, `tips`, `social`, `wallet/utxo`, `wallet/lws`,
 *   `grin/relay`, `prices`).
 * - **Crypto**: local seed encryption (PBKDF2 + XChaCha20-Poly1305),
 *   tip envelope encryption (secp256k1 ECDH), Bitcoin message signing
 *   (BIP-137).
 * - **Shared types**: asset enums, tip and key shapes used at the API
 *   surface.
 *
 * Chain-specific transaction crypto lives in `@smirk/wasm` (Rust).
 * `@smirk/core` deliberately doesn't import any wasm module: it stays
 * importable from any context (browser, service worker, Node, Deno).
 *
 * The wallet shells (`@smirk/extension`, `@smirk/mobile`, etc.)
 * compose `@smirk/core` + `@smirk/wasm` + their own UI layer.
 */

/**
 * Reported by the extension background worker in its version response. Kept in
 * step with this package's `package.json` version by hand: `scripts/bump-version.mjs`
 * does not rewrite it.
 */
export const CORE_PACKAGE_VERSION = '0.3.3';

// API client
export * from './api';

// Chain-data plane (provider seam over the API; default = the backend)
export * from './chain';

// Nostr identity (seed-derived npub, NIP-06; the identity-plane foundation)
export * from './nostr';

// Payment transport seam (interactive Grin over backend relay OR Nostr gift-wrap)
export * from './payments/slatepack-channel';
export * from './payments/nostr-channel-io';
export * from './payments/paylink';
export * from './payments/channels';
export * from './payments/npub-tips';
export * from './payments/grin-pending-overlay';

// v0.2 -> v0.3 migration (detect / decrypt legacy seed / legacy BTC-LTC keys)
export * from './migration';

// Legacy cleanup fund-safety warn-block (gate before deleting the walletState beacon)
export * from './legacy-cleanup';
export * from './legacy-rotation';
export * from './login-proof';
// Funds at older Smirk addresses (v1/v2 XMR/WOW, m/44' BTC/LTC): discovery only
export * from './legacy-recovery';

// Messaging plane (NIP-17 encrypted DMs over the relay, via a swappable seam)
export * from './messaging';

// Crypto
export * from './crypto';
export * from './tip-envelope';
export * from './grin-voucher';
export * from './decoy-ring';

// Address derivation + validation
export * from './address';

// BTC/LTC relay-fee floor (shared by every broadcast path)
export * from './fees';
export { estimateP2wpkhVsize } from './payments/utxo-size';

// HD wallet derivation
export * from './hd';

// BTC/LTC BIP84 gap-limit address book
export { GAP_LIMIT, nextRestorableChange, ENABLE_BTCLTC_FRESH_ADDRS_DEFAULT, btcLtcFreshAddrsEnabled, GapLimitError, UtxoAddressBook, bip84MasterPath, utxoAddressAt, buildUtxoScanRefs, discoverUtxoAddresses, parseBip84MasterPath, recordUtxoActivity } from './utxo-addressbook';
export type { UtxoAddressBookState, UtxoBookAsset } from './utxo-addressbook';

// Wallet keystore: encrypted-at-rest seed + unlock state machine
export * from './keystore';

// Bootstrap flows: auth + balances (combines keystore with the API client)
export * from './wallet-flow';
export { ethereumAddress, parseEthereumAccount, ethTokens, type EthToken } from './ethereum';
export { ethereumPayments, formatEth, type EthPayment, type EthReview } from "./ethereum-payment";
export * from './restore-state';
export * from './restore-plan';
export * from './nostr-identity-conflict';

// Anti-abuse client-side helpers (ALTCHA proof-of-work for wallet creation)
export * from './pow';
// The priced Grin scan shared by the balance read and every spend-side scan
export * from './grin-restore-scan';

// Buying premium: plan and payment-method labels, pending invoice lifetime
export * from './premium-purchase';

// Popup state, route persistence, wizard scaffold
export * from './state';

// Shared types
export * from './types';

// Bounded wallet LTC spend interface. Installation policy and constructors stay internal.
export { createUtxoSpendPlan, createLtcSpendPlan, validateSignedLtcPlan, assertUtxoSpendLease, assertLtcSpendLease, LtcLedgerRefusal } from './payments/utxo-spend-ledger';
export type { LtcSpendPlan, LtcSpendLease, LtcSpendOperation } from './payments/utxo-spend-ledger';

// UI receives locators and public exchange summaries, never sealed record payloads.
export type { GrinSessionRef, GrinSessionSummary } from './payments/grin-session';

export { currentFirstDesktopLeaderAdmission, type FirstDesktopLeaderAdmission } from './internal/native-first-desktop-leader-admission';
export type { FirstOriginalLeaderAdmission } from './internal/first-original-leader-admission';

export {nativeSwapDeadlineObservation,swapReminderState,changedSwapAnchor,SWAP_REMINDER_MAX_AGE_MS,nativeRefundTiming,nextAutoRecoveryAction} from "./swaps/basicswap/deadline-observation";
export { BASICSWAP_DEFAULT_RELAYS, BASICSWAP_MAX_RELAYS } from './swaps/basicswap/relay-presets';
export { nativePairCompletionBudgetSeconds, nativePairMinimumFundingCsvSeconds, nativeChainPair, nativePairFromAssets, nativePairFromDirection, nativePairAlgorithm, nativePairFromAlgorithm, LEGACY_NATIVE_CHAIN_PAIR, NativeChainPairRefusal } from './swaps/basicswap/chain-pair';
export { BASICSWAP_MIN_AMOUNT_ATOMS, BASICSWAP_DECIMALS, NATIVE_MAX_UTXO_ATOMS, NATIVE_MAX_PRIVACY_ATOMS, basicSwapMinAmountAtoms, basicSwapSmallestAmountAtoms, swapAmountText, swapAmountLabel, swapMinimumHint, swapPeerMinimumHint, nativeOfferAmountIssues, nativeOfferAmountsAccepted } from './swaps/basicswap/offer-amount-limits';
export type { BasicSwapFloorAsset, SwapAmountSide, SwapAmountIssue } from './swaps/basicswap/offer-amount-limits';
export type { NativeChainPair, NativeUtxoAsset, NativePrivacyAsset, NativePairId, NativePairDirection, NativePairRole } from './swaps/basicswap/chain-pair';
export type {NativeSwapDeadlineObservation,SwapReminderState,SwapReminderClock,NativeRefundTiming,NativeAutoRecoveryAction} from "./swaps/basicswap/deadline-observation";

export { inspectEigenBitcoinGraph, readEigenBitcoinSpend, verifyEigenBitcoinSpend } from './payments/eigen-bitcoin-observation';
export { signedEigenBitcoinLocks } from './payments/utxo-spend-ledger';
export { readEigenBitcoinCoins, reserveEigenBitcoinLock } from './payments/eigen-btc-funding';
