/// <reference path="./internal/native-first-leader-platform.d.ts" />
/// <reference path="./internal/native-ordinary-leader-platform.d.ts" />
import {createdColdTag,verifyCreatedColdTag,readCreatedColdChallenge,type CreatedColdChallenge} from './swaps/basicswap/settlement-created-continuity';
import {decodeSpendLedgerBackup} from './payments/spend-ledger-backup';
import { nativePairFromAlgorithm, type NativePrivacyAsset, type NativeUtxoAsset } from './swaps/basicswap/chain-pair';
import type { DesktopRuntimeIdentity } from './internal/native-ordinary-platform-types';
import { currentFirstDesktopLeaderAdmission, firstDesktopLeaderRequiresLedger, type FirstDesktopLeaderAdmission } from './internal/native-first-desktop-leader-admission';
import type { FirstOriginalLeaderAdmission } from './internal/first-original-leader-admission';
import { currentFirstNativeLeaderAdmission, firstNativeLeaderRequiresLedger, FirstNativeLeaderRefusal, type FirstNativeLeaderAdmission } from './internal/native-first-leader-admission';
import { currentNativeLeaderFundingQualification, type NativeLeaderFundingQualification } from './internal/native-leader-funding-qualification';
import { currentPortableFollowerImportSource } from './internal/portable-follower-import-source';
import { canonicalJson } from './state/session-state';
import {currentHistoricalReverseMakerSupport,currentHistoricalReverseRequesterSupport,type OrdinaryReverseSupport} from './internal/native-ordinary-reverse-admission';
import { currentHistoricalLeaderSupport,type OrdinaryLeaderSupport } from './internal/native-ordinary-leader-admission';
import { currentHistoricalFollowerSupport,type OrdinaryFollowerSupport } from './internal/native-ordinary-follower-admission';
import { currentForwardFollowerCampaign } from './internal/native-forward-follower-campaign';
/**
 * Wallet keystore: encrypted seed storage + unlock state machine.
 *
 * The keystore is the single source of truth for "does this user have a
 * wallet, and is it unlocked?" Layer above HD derivation, layer below the
 * UI. Platform-agnostic: persistent encrypted state goes through a
 * `PlatformStorage`, in-memory unlocked state lives on the `WalletKeystore`
 * instance.
 *
 * Threat model and design choices:
 *
 * - **On-disk keystore is always encrypted.** The seed is encrypted
 *   under a PBKDF2-stretched password using XChaCha20-Poly1305 before
 *   being written to `storage.local`. No exceptions, no fallback,
 *   no plaintext on-disk path.
 * - **Grace-period sessions use scoped signing keys.** No mnemonic, BIP39 seed
 *   or BIP32 master root is cached. BTC/LTC account nodes, Grin spend keys and
 *   Nostr/app-specific roots preserve normal operations during the chosen TTL.
 *   These are spend authority in memory-backed session storage, cleared by
 *   explicit lock, expiry or browser shutdown. Incomplete older caches require
 *   one password unlock before the new format can be written.
 * - PBKDF2 iterations default to `PBKDF2_ITERATIONS` (600_000).
 * - Decrypted secret buffers (seed bytes) are zeroed on `lock()` /
 *   `destroy()` before being released for GC. JS strings (the
 *   mnemonic) are unfixable; we drop the reference and accept that
 *   a heap snapshot mid-flight could observe it.
 *
 * @example
 * ```ts
 * import { ChromeLocalStorage, WalletKeystore, generateMnemonicPhrase } from '@smirk/core';
 *
 * const ks = new WalletKeystore(new ChromeLocalStorage());
 *
 * // First-time setup:
 * await ks.createWallet({ mnemonic: generateMnemonicPhrase(), password: 'hunter2' });
 *
 * // Later, after SW restart:
 * const state = await ks.getState();
 * if (state.kind === 'locked') {
 *   const wallet = await ks.unlock('hunter2');
 *   // wallet.addresses.btc → "bc1q…"
 * }
 * ```
 */

import {
  PBKDF2_ITERATIONS,
  bytesToHex,
  decrypt,
  deriveKeyFromPassword,
  encrypt,
  hexToBytes,
  randomBytes,
} from './crypto';
import {
  generateMnemonicPhrase,
  type DerivedKeys,
  computeSeedFingerprint,
  deriveAllKeys,
  isValidMnemonic,
  mnemonicToSeed,
} from './hd';
import {
  btcAddress,
  grinSlatpackAddress,
  ltcAddress,
  wowAddress,
  xmrAddress,
} from './address';
import { NativeSettlementBackupRefusal, backupFail, backupEncryptedKeystore, backupHeader, backupAad, nativeSettlementBackupDirection,
  encodeNativeBackup, decodeNativeBackup, encodeBackupBody, decodeBackupBody, authenticateNativeBackupBundle,
  encodeBackupBodyV2, decodeBackupBodyV2, inspectNativeSettlementBackupBundleV2, encodeBackupBodyV3, decodeBackupBodyV3, inspectNativeSettlementBackupBundleV3, encodeBackupBodyV4, decodeBackupBodyV4, inspectNativeSettlementBackupBundleV4, inspectNativeSettlementCreatedArchive, openNativeCreatedArchiveFile, roundTripNativeCreatedArchiveFile, type NativeSettlementCreatedArchive,type NativeSettlementMultiBackupBundle,
  type NativeSettlementBackupBundle } from './swaps/basicswap/settlement-backup';
import { NativeFollowerBackupRefusal, followerBackupFail, nativeFollowerBackupHeader, nativeFollowerBackupAad,
  encodeNativeFollowerBackup, decodeNativeFollowerBackup, encodeNativeFollowerBackupBody, decodeNativeFollowerBackupBody,
  authenticateNativeFollowerBackupBundle, type NativeFollowerBackupBundle } from './swaps/basicswap/follower-backup';
import { captureNativeSettlementRestore, captureNativeSettlementMultiRestore, nativeRestoreCompletion, assertNativeRestoreImported,
  authenticateNativeSettlementRestart, authenticateNativeSettlementMultiRestart, authenticateCreatedArchiveRestart, finishCreatedArchiveRehearsal, consumeCompletedCreatedChallenge, nativeSettlementRestartExpected, assertNativeSettlementRestartCompleted,
  type NativeSettlementRestartRef, type NativeSettlementRestoreExpected, type NativeSettlementRestoreRef } from './swaps/basicswap/settlement-restore';
import { ChromeLocalStorage, capturedChromeLocalStorageMatches } from './state/platform';
import { WALLET_SPEND_PROFILE_LOCK } from './payments/utxo-spend-ledger';
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES, sameNativeBackupStorageRecord } from './swaps/basicswap/settlement-backup-format';
import { HDKey } from '@scure/bip32';
import type { NostrSessionRoots } from './nostr/session-roots';
import type { PlatformStorage } from './state/platform';

import { sha256 } from '@noble/hashes/sha256';
import { hkdf } from '@noble/hashes/hkdf';
import { requireNostrKeySource } from './nostr/session-roots';
import { deriveAppEncryptionKey } from './nostr/app-enc';
import { encryptWithAad, decryptWithAad } from './crypto';
import { WalletLtcSpendGate, LtcLedgerRefusal, utxoLedgerNamespace, utxoLedgerAsset, utxoRecordAsset, utxoAssetHeader, ltcLedgerAad, validateLtcLedgerEnvelope, validateLtcLedgerSnapshot,
  type LtcSpendLease, type WalletLtcLedgerSnapshot, type WalletLtcLedgerEnvelope } from './payments/utxo-spend-ledger';

import { GrinSessionRefusal, grinSessionNamespace, grinSessionAad, grinAuthorityAad, validateGrinAuthority, validateGrinAuthorityEnvelope, type GrinReservationAuthority, type GrinAuthorityEnvelope, validateGrinSessionRecord, validateGrinSessionEnvelope, type GrinSessionCodec, type GrinSessionRecord, type GrinSessionEnvelope } from './payments/grin-session';

import { NativeRecoveryRefusal, nativeRecoveryNamespace, nativeRecoveryAad, validateRecoveryRecord, validateRecoveryEnvelope,
  type NativeRecoveryCatalogCodec, type NativeRecoveryRecord, type NativeRecoveryEnvelope } from './swaps/basicswap/protocol-recovery';
const nativeRecoveryCodecs = new WeakMap<NativeRecoveryCatalogCodec, UnlockedWallet>();
import { SettlementRefusal, settlementNamespace, settlementAad, validateSettlementRecord, validateSettlementEnvelope,
  validateSettlementDescriptor, type SettlementCodec, type SettlementRecord, type SettlementEnvelope } from './swaps/basicswap/settlement-record';
const settlementCodecs = new WeakMap<SettlementCodec, UnlockedWallet>();
import { readBackendConfig, BACKEND_CONFIG_KEY } from './api/backend-config';
import { api } from './api';

export interface WalletLtcLedgerCodec {
  readonly asset?: NativeUtxoAsset;
  readonly fingerprint:string; readonly namespace:string;
  assertCurrent():void;
  seal(value:WalletLtcLedgerSnapshot):WalletLtcLedgerEnvelope;
  open(value:WalletLtcLedgerEnvelope):WalletLtcLedgerSnapshot;
}
import { WalletWowSpendGate, type WowSpendAdmission } from './payments/wow-spend-ledger';
import { restorePortableFollowerWow } from './payments/wow-spend-ledger';
import { ProtocolDatabase } from './swaps/basicswap/protocol-indexeddb';
import type { RestoredFollowerScope, ProtocolBridgeHost, FollowerEconomicAction, FollowerRecoveryPreparedAction } from './swaps/basicswap/protocol-bridge-host';
import type { NativeFollowerRecoveryMetadata } from './swaps/basicswap/follower-backup';
import { WowLedgerRefusal, wowLedgerNamespace, privacyLedgerNamespace, privacyLedgerAsset, privacyRecordAsset, privacyAssetHeader, wowLedgerAad, validateWowLedgerEnvelope, validateWowLedgerSnapshot,
  type WalletWowLedgerEnvelope, type WalletWowLedgerSnapshot } from './payments/wow-spend-ledger-record';
export interface WalletWowLedgerCodec {
  readonly asset?: NativePrivacyAsset;
  readonly fingerprint: string;
  readonly namespace: string;
  assertCurrent(): void;
  seal(value: WalletWowLedgerSnapshot): WalletWowLedgerEnvelope;
  open(value: WalletWowLedgerEnvelope): WalletWowLedgerSnapshot;
}
/** Each encrypted page retains the previous byte bound; the head authenticates their exact order. */
function sealWowLedgerPages(input: WalletWowLedgerSnapshot, key: Uint8Array, current: () => void,
  pages: Map<string, WalletWowLedgerEnvelope>): WalletWowLedgerEnvelope {
  current(); const state = validateWowLedgerSnapshot(input, input.namespace);
  const history = state.history?.map(page => {
    current(); const id = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(page))));
    let encrypted = pages.get(id);
    if (!encrypted) { encrypted = sealWowLedgerPages(page, key, current, pages); pages.set(id, encrypted); }
    return encrypted;
  });
  const header = { ...privacyAssetHeader(privacyRecordAsset(state)), schema: (history ? 2 : 1) as 1 | 2, namespace: state.namespace, genesis: state.genesis,
    revision: state.revision, fence: state.fence, ...(history ? { history } : {}) };
  const bytes = new TextEncoder().encode(JSON.stringify({ ...state, ...(history ? { history: [] } : {}) }));
  try { current(); return validateWowLedgerEnvelope({ ...header, ciphertext: encryptWithAad(bytes, key, wowLedgerAad(header)) }, state.namespace); }
  finally { bytes.fill(0); }
}
function openWowLedgerPages(input: WalletWowLedgerEnvelope, key: Uint8Array, current: () => void,
  pages: Map<string, WalletWowLedgerEnvelope>): WalletWowLedgerSnapshot {
  current(); const envelope = validateWowLedgerEnvelope(input, input.namespace);
  const bytes = decryptWithAad(envelope.ciphertext, key, wowLedgerAad(envelope));
  try {
    const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (envelope.schema === 2) {
      if (raw.schema !== 3 || !Array.isArray(raw.history) || raw.history.length !== 0) throw new WowLedgerRefusal('history_header');
      raw.history = envelope.history!.map(page => {
        current(); const state = openWowLedgerPages(page, key, current, pages);
        pages.set(bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(state)))), page);
        return state;
      });
    } else if (raw.schema === 3) throw new WowLedgerRefusal('history_header');
    const state = validateWowLedgerSnapshot(raw, envelope.namespace);
    if (privacyRecordAsset(state)!==privacyRecordAsset(envelope) || state.genesis !== envelope.genesis || state.revision !== envelope.revision || state.fence !== envelope.fence)
      throw new WowLedgerRefusal('ledger_header');
    current(); return state;
  } finally { bytes.fill(0); }
}
/** Each encrypted page retains the previous byte bound; the head authenticates their exact order. */
function sealLtcLedgerPages(input: WalletLtcLedgerSnapshot, key: Uint8Array, current: () => void,
  pages: Map<string, WalletLtcLedgerEnvelope>): WalletLtcLedgerEnvelope {
  current(); const state = validateLtcLedgerSnapshot(input, input.namespace);
  const history = state.history?.map(page => {
    current(); const id = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(page))));
    let encrypted = pages.get(id);
    if (!encrypted) { encrypted = sealLtcLedgerPages(page, key, current, pages); pages.set(id, encrypted); }
    return encrypted;
  });
  const header = { ...utxoAssetHeader(utxoRecordAsset(state)), schema: (history ? 2 : 1) as 1 | 2, namespace: state.namespace, genesis: state.genesis,
    revision: state.revision, fence: state.fence, ...(history ? { history } : {}) };
  const bytes = new TextEncoder().encode(JSON.stringify({ ...state, ...(history ? { history: [] } : {}) }));
  try { current(); return validateLtcLedgerEnvelope({ ...header, ciphertext: encryptWithAad(bytes, key, ltcLedgerAad(header)) }, state.namespace); }
  finally { bytes.fill(0); }
}
function openLtcLedgerPages(input: WalletLtcLedgerEnvelope, key: Uint8Array, current: () => void,
  pages: Map<string, WalletLtcLedgerEnvelope>): WalletLtcLedgerSnapshot {
  current(); const envelope = validateLtcLedgerEnvelope(input, input.namespace);
  const bytes = decryptWithAad(envelope.ciphertext, key, ltcLedgerAad(envelope));
  try {
    const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (envelope.schema === 2) {
      if (raw.schema !== 2 || !Array.isArray(raw.history) || raw.history.length !== 0) throw new LtcLedgerRefusal('history_header');
      raw.history = envelope.history!.map(page => {
        current(); const state = openLtcLedgerPages(page, key, current, pages);
        pages.set(bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(state)))), page);
        return state;
      });
    } else if (raw.schema === 2) throw new LtcLedgerRefusal('history_header');
    const state = validateLtcLedgerSnapshot(raw, envelope.namespace);
    if (utxoRecordAsset(state)!==utxoRecordAsset(envelope) || state.genesis !== envelope.genesis || state.revision !== envelope.revision || state.fence !== envelope.fence)
      throw new LtcLedgerRefusal('ledger_header');
    current(); return state;
  } finally { bytes.fill(0); }
}
const wowLedgerCodecs = new WeakMap<WalletWowLedgerCodec, UnlockedWallet>();
const ltcWalletOwners=new WeakMap<UnlockedWallet,WalletKeystore>();
interface ForwardCampaignEnrollment {readonly owner:WalletKeystore;readonly storage:PlatformStorage;readonly wallet:UnlockedWallet;readonly current:()=>void;readonly signal:AbortSignal;readonly used:Set<'ltc'|'wow'>}
const forwardCampaignEnrollments=new WeakMap<UnlockedWallet,ForwardCampaignEnrollment>();
const forwardCampaignAttempts=new WeakSet<WalletKeystore>();
type OrdinaryDesktopContext={readonly owner:WalletKeystore;current():Readonly<DesktopRuntimeIdentity>;close():void};
const ordinaryDesktopContexts=new WeakMap<UnlockedWallet,OrdinaryDesktopContext>();
const ordinaryDesktopAcquisitions=new WeakMap<UnlockedWallet,Promise<void>>();
const ordinaryFollowerDesktopContexts=new WeakMap<UnlockedWallet,OrdinaryDesktopContext>();
const ordinaryFollowerDesktopAcquisitions=new WeakMap<UnlockedWallet,Promise<void>>();
type ReverseDesktopParticipant='maker'|'requester';
const reverseDesktopContexts={maker:new WeakMap<UnlockedWallet,OrdinaryDesktopContext>(),requester:new WeakMap<UnlockedWallet,OrdinaryDesktopContext>()};
const reverseDesktopAcquisitions={maker:new WeakMap<UnlockedWallet,Promise<void>>(),requester:new WeakMap<UnlockedWallet,Promise<void>>()};
const reverseDesktopSupport=(participant:ReverseDesktopParticipant)=>participant==='maker'?currentHistoricalReverseMakerSupport('desktop'):currentHistoricalReverseRequesterSupport('desktop');

/** Fixed encrypted archive primitive only. Never a completed-backup or funding admission. */
export interface NativeSettlementBackupCodec {
  readonly fingerprint: string;
  readonly signal: AbortSignal;
  assertCurrent(): void;
  seal(bundle: NativeSettlementBackupBundle): Uint8Array;
  open(archive: Uint8Array): NativeSettlementBackupBundle;
  identifyVersion(archive:Uint8Array):1|2|3|4;
  /** V2 data only; does not authenticate child-to-native-capsule identity or grant restore. */
  sealMulti(bundle:NativeSettlementMultiBackupBundle):Uint8Array;
  inspectCreatedReadyRows(bundle:NativeSettlementCreatedArchive):ReturnType<typeof inspectNativeSettlementCreatedArchive>;
  attestCompletedCreatedRestart(ref:NativeSettlementRestartRef):string;
  verifyCompletedCreatedRestart(challenge:CreatedColdChallenge,tag:string):void;
  openPreservedCreatedFile(archive:Uint8Array):Promise<NativeSettlementCreatedArchive>;
  preserveCreatedArchive(bundle:NativeSettlementCreatedArchive):Promise<Uint8Array>;
  openMulti(archive:Uint8Array):NativeSettlementMultiBackupBundle;
  inspectMulti(bundle:NativeSettlementMultiBackupBundle):ReturnType<typeof inspectNativeSettlementBackupBundleV2>;
  close(): void;
}
// Only the actual capture below registers a codec. Consumers never trust copied methods.
const nativeSettlementBackupCodecs = new WeakMap<NativeSettlementBackupCodec, {
  wallet: UnlockedWallet; assertCurrent(): void;
}>();
/** Fixed follower archive primitive. It cannot authorize an initial deposit or a recovery effect. */
export interface NativeFollowerBackupCodec {
  readonly generation:number;
  authenticate(bundle:NativeFollowerBackupBundle):void;
  readonly fingerprint: string; readonly signal: AbortSignal;
  assertCurrent(): void;
  seal(bundle: NativeFollowerBackupBundle): Uint8Array;
  open(archive: Uint8Array): NativeFollowerBackupBundle;
  close(): void;
}
const nativeFollowerBackupCodecs = new WeakMap<NativeFollowerBackupCodec, { wallet: UnlockedWallet; assertCurrent(): void }>();
export interface NativeSettlementRestoreTarget { readonly type: 'native-settlement-restore-target' }
/** Issued only after password, archive, ledger, and pristine-profile checks. */
export interface PortableFollowerRestoreRef { readonly type: 'portable-follower-restore' }
type PortableFollowerRestoreState = {
  owner: WalletKeystore; storage: PlatformStorage; wallet: UnlockedWallet;
  bundle: NativeFollowerBackupBundle & { protocol: NonNullable<NativeFollowerBackupBundle['protocol']>; backend: NonNullable<NativeFollowerBackupBundle['backend']> };
  current(): void; claimed: Set<'protocol' | 'wow'>;
};
const portableFollowerRestoreRefs = new WeakMap<PortableFollowerRestoreRef, PortableFollowerRestoreState>();
const FOLLOWER_ONLY_MARKER = 'smirk_follower_recovery_only_v1';
const FOLLOWER_HISTORICAL_OPEN_LOCK = 'smirk_follower_historical_open_v1';
export interface PortableFollowerHistoricalHandle {
  readonly addresses: Readonly<WalletAddresses>;
  readonly metadata: NativeFollowerRecoveryMetadata;
  readonly validUntil: number;
  assertCurrent(): void;
  prepare(action: FollowerEconomicAction, frame?: Uint8Array): Readonly<{ reference: object; preview: Readonly<Record<string, unknown>> }>;
  execute(reference: object, password: string): Promise<string>;
  close(): Promise<void>;
}
async function authenticatePortableFollowerArchive(password: string, archive: Uint8Array): Promise<Readonly<{
  wallet: UnlockedWallet; bundle: PortableFollowerRestoreState['bundle']; headerJson: string; archiveDigest32: string;
}>> {
  const decoded = decodeNativeFollowerBackup(archive), header = decoded.header;
  if (header.schema !== 2 || typeof password !== 'string') return followerBackupFail('portable_archive_required');
  const wallet = await unlockKeystore(JSON.parse(header.encryptedKeystoreJson) as EncryptedKeystore, password);
  let accepted = false;
  try {
    if (!(wallet.seed instanceof Uint8Array) || wallet.seed.length !== 64
      || bytesToHex(sha256(sha256(wallet.seed))) !== header.fingerprint || wallet.fingerprint !== header.fingerprint)
      return followerBackupFail('wallet_identity');
    const use = <T>(context: string, network: string, salt: Uint8Array, info: string, operation: (key: Uint8Array) => T): T => {
      const app = deriveAppEncryptionKey(requireNostrKeySource(wallet), context, network);
      let key: Uint8Array | undefined;
      try {
        key = hkdf(sha256, app.privateKey, salt, new TextEncoder().encode(info), 32);
        return operation(key);
      } finally { key?.fill(0); app.privateKey.fill(0); }
    };
    const plain = use('\0Smirk/internal/native-follower-backup/v1', 'BasicSwap/LTC-WOW/mainnet/follower', hexToBytes(wallet.fingerprint),
      'Smirk/wallet/BasicSwap/LTC-WOW/mainnet/follower-backup-key/v1\0', key => {
        try { return decryptWithAad(decoded.ciphertext, key, nativeFollowerBackupAad(header)); }
        catch { return followerBackupFail('authentication'); }
      });
    let bundle: NativeFollowerBackupBundle;
    try { bundle = decodeNativeFollowerBackupBody(plain); }
    finally { plain.fill(0); }
    if (bundle.schema !== 2 || !bundle.protocol || !bundle.backend || bundle.fingerprint !== wallet.fingerprint)
      return followerBackupFail('portable_archive_required');
    const namespace = wowLedgerNamespace(wallet.fingerprint);
    authenticateNativeFollowerBackupBundle(bundle, {
      fingerprint: wallet.fingerprint, namespace, assertCurrent() {},
      seal() { return followerBackupFail('restore_read_only'); },
      open: input => use('\0Smirk/internal/wallet-ledger/v1', 'WOW/mainnet', hexToBytes(namespace),
        'Smirk/wallet/WOW/mainnet/spend-ledger-key/v1\0', key => {
          try { return openWowLedgerPages(validateWowLedgerEnvelope(input, namespace), key, () => {}, new Map()); }
          catch { return followerBackupFail('ledger_authentication'); }
        }),
    });
    accepted = true;
    return Object.freeze({ wallet, bundle: bundle as PortableFollowerRestoreState['bundle'],
      headerJson: header.encryptedKeystoreJson, archiveDigest32: bytesToHex(sha256(archive)) });
  } finally { if (!accepted) clearUnlockedWallet(wallet); }
}
const RESTORE_MARKER = 'smirk_native_settlement_quarantine_v1';
const RESTORE_LIFETIME_MS = 300000;
interface RestoreTargetState {
 owner: WalletKeystore; storage: PlatformStorage; archive: Uint8Array; archiveDigest: string; headerJson: string;
 generation: number; resources: AbortSignal; input: AbortSignal; wallet: UnlockedWallet | null;
 controller: AbortController; phase: 'staging' | 'staged' | 'admitted' | 'installing' | 'bound' | 'closed'; prepareUsed?: boolean; captureToken?: object; admission?: NativeUnlockAdmission;
 current(): void; expose(): void; close(completed?: boolean): Promise<void>; pending: Set<Promise<unknown>>;
}
const nativeRestoreTargets = new WeakMap<NativeSettlementRestoreTarget, RestoreTargetState>();
export interface NativeSettlementRestartLease { readonly type: 'native-settlement-restart-lease' }
interface RestartLeaseState {
 owner: WalletKeystore; storage: PlatformStorage; wallet: UnlockedWallet; archive: Uint8Array; archiveDigest: string;
 controller: AbortController; pending: Set<Promise<unknown>>; nonce?: object; closed: boolean;
 current(): void; expose(): void; readLocal(): Promise<void>; close(completed?: boolean): Promise<void>;
}
const nativeRestartLeases = new WeakMap<NativeSettlementRestartLease, RestartLeaseState>();
export interface NativeUnlockAdmission { readonly type: 'native-unlock-admission' }
export class NativeUnlockRefusal extends Error {
  constructor(readonly cause: 'admission' | 'canceled' | 'session' | 'backend' | 'clock') {
    super(`Wallet unlock refused: ${cause}.`);
  }
}
interface NativeUnlockState {
  readonly owner: WalletKeystore;
  readonly wallet: UnlockedWallet | null;
  readonly generation: number;
  readonly restoreTarget?: NativeSettlementRestoreTarget;
  assertBeforeInstall(): void;
  assertSource(): void;
  close(): void;
}
const nativeUnlockAdmissions = new WeakMap<NativeUnlockAdmission, NativeUnlockState>();

const KEYSTORE_KEY = 'smirk_keystore_v1';

/** Current keystore on-disk format version. Bump on schema changes. */
export const KEYSTORE_VERSION = 1;

/**
 * Serialized, password-encrypted keystore. Safe to write to disk:
 * disclosure of this object alone does NOT compromise the wallet
 * (attacker still needs the password and at least 600_000 PBKDF2
 * iterations of guessing).
 *
 * All byte fields are hex-encoded so the whole struct round-trips
 * through `JSON.stringify` cleanly.
 */
export interface EncryptedKeystore {
  version: number;
  /** XChaCha20-Poly1305 ciphertext of the BIP39 mnemonic (UTF-8 bytes). */
  encryptedMnemonic: string;
  /** PBKDF2 salt. 16 bytes. */
  salt: string;
  /** PBKDF2 iteration count. */
  iterations: number;
  /** SHA-256(SHA-256(seed)): 64 hex chars. Identifies the wallet across
   *  re-imports without exposing the seed. Used by backend dedupe. */
  fingerprint: string;
  /** Wallet creation timestamp (ms since epoch). */
  createdAt: number;
}

/** Retained legacy ciphertext stays inside password encryption, never in session objects. */
const retainedLegacyCiphertexts = new WeakMap<UnlockedWallet, string>();
const LEGACY_SEED_FIELDS = ['encryptedSeed', 'encryptedBip39Seed', 'seedSalt', 'pbkdf2Iterations', 'derivationVersion'] as const;
function legacyCiphertextCapsule(value: unknown): string | undefined {
  if (value === null || value === undefined) return;
  if (typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype)
    throw new Error('Retained legacy wallet could not be read.');
  const row = value as Record<string, unknown>;
  if (!Object.hasOwn(row, 'encryptedSeed') && !Object.hasOwn(row, 'encryptedBip39Seed')) return;
  const capsule: Record<string, unknown> = {};
  for (const field of LEGACY_SEED_FIELDS) if (Object.hasOwn(row, field)) {
    const descriptor = Object.getOwnPropertyDescriptor(row, field);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new Error('Retained legacy wallet field is unreadable.');
    capsule[field] = descriptor.value;
  }
  for (const field of ['encryptedSeed', 'encryptedBip39Seed', 'seedSalt'])
    if (Object.hasOwn(capsule, field) && (typeof capsule[field] !== 'string' || !/^(?:[0-9a-f]{2})+$/.test(capsule[field] as string)))
      throw new Error('Retained legacy ciphertext is malformed.');
  if (Object.hasOwn(capsule, 'pbkdf2Iterations') && (typeof capsule.pbkdf2Iterations !== 'number' || !Number.isSafeInteger(capsule.pbkdf2Iterations) || capsule.pbkdf2Iterations < 1)
    || Object.hasOwn(capsule, 'derivationVersion') && (typeof capsule.derivationVersion !== 'number' || ![1, 2, 3].includes(capsule.derivationVersion)))
    throw new Error('Retained legacy derivation metadata is malformed.');
  return canonicalJson(capsule);
}
function checkedLegacyCapsule(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 2008) throw new Error('Retained legacy ciphertext exceeds the backup envelope.');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error('Retained legacy ciphertext is malformed.'); }
  const checked = legacyCiphertextCapsule(parsed);
  if (checked !== raw) throw new Error('Retained legacy ciphertext changed.');
  return checked;
}

/** Per-asset address strings derived from the unlocked seed. */
export interface WalletAddresses {
  btc: string;
  ltc: string;
  xmr: string;
  wow: string;
  grin: string;
}

/** BTC or LTC signing authority restricted to the BIP84 account subtree. */
export interface UtxoSessionAccount {
  privateKey: Uint8Array;
  chainCode: Uint8Array;
}

export interface GrinSessionKeys {
  extendedPrivateKey: Uint8Array;
  legacyExtendedPrivateKey: Uint8Array;
  slatepackSecret: Uint8Array;
  slatepackAddress: string;
  rewindHash: string;
}

/** Scoped operation authority; never a recovery phrase, seed or master root. */
export interface SessionSecrets {
  btc: UtxoSessionAccount;
  ltc: UtxoSessionAccount;
  grin: GrinSessionKeys;
  nostr: NostrSessionRoots;
}

/** Live wallet material. Only scoped session secrets may enter ephemeral storage. */
export interface UnlockedWallet {
  /** BIP39 phrase, present after a fresh password unlock. Removed on lock. */
  mnemonic?: string;
  /** BIP39 seed bytes, present after a fresh password unlock. Zeroed on lock. */
  seed?: Uint8Array;
  /** Present on complete grace-period sessions, derived once at password unlock. */
  sessionSecrets?: SessionSecrets;
  /** Absolute expiry of a grace-period session, never extended by restore. */
  sessionExpiresAtMs?: number;
  /** Per-asset derived keys (see `DerivedKeys` in `./hd`). */
  keys: DerivedKeys;
  /** Per-asset receive addresses. */
  addresses: WalletAddresses;
  /** Same fingerprint as the keystore, useful for sanity checks. */
  fingerprint: string;
}

export type WalletState =
  | { kind: 'empty' }
  | { kind: 'locked'; keystore: EncryptedKeystore }
  | { kind: 'unlocked'; keystore: EncryptedKeystore; wallet: UnlockedWallet };

/** Thrown by `unlock()` when the password is wrong. */
export class InvalidPasswordError extends Error {
  constructor() {
    super('Invalid password');
    this.name = 'InvalidPasswordError';
  }
}

/** Thrown when an operation requires an unlocked wallet but none is loaded. */
export class WalletLockedError extends Error {
  constructor() {
    super('Wallet is locked');
    this.name = 'WalletLockedError';
  }
}

// ============================================================================
// Pure functions (testable without storage)
// ============================================================================

/**
 * Create a new encrypted keystore from a mnemonic + password.
 *
 * Validates the mnemonic, derives a PBKDF2 key from the password with
 * a fresh random salt, encrypts the mnemonic bytes under that key with
 * XChaCha20-Poly1305, and returns a serializable struct.
 */
export async function createKeystore(
  mnemonic: string,
  password: string,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<EncryptedKeystore> {
  return createKeystoreMaterial(mnemonic, password, iterations);
}
async function createKeystoreMaterial(mnemonic: string, password: string, iterations: number, legacyCiphertext?: string): Promise<EncryptedKeystore> {
  if (!isValidMnemonic(mnemonic)) {
    throw new Error('Invalid mnemonic');
  }
  if (!password) {
    throw new Error('Password must be non-empty');
  }

  const salt = randomBytes(16);
  const key = await deriveKeyFromPassword(password, salt, iterations);
  try {
    const plain = legacyCiphertext === undefined ? mnemonic : canonicalJson({ kind: 'smirk-wallet-secrets-v1', mnemonic, legacyCiphertext: checkedLegacyCapsule(legacyCiphertext) });
    const mnemonicBytes = new TextEncoder().encode(plain);
    if (legacyCiphertext !== undefined && (mnemonicBytes.length + 40) * 2 > 4096)
      throw new Error('Retained legacy ciphertext exceeds the backup envelope.');
    const ciphertext = encrypt(mnemonicBytes, key);
    mnemonicBytes.fill(0);
    return {
      version: KEYSTORE_VERSION,
      encryptedMnemonic: bytesToHex(ciphertext),
      salt: bytesToHex(salt),
      iterations,
      fingerprint: computeSeedFingerprint(mnemonic),
      createdAt: Date.now(),
    };
  } finally {
    key.fill(0);
  }
}

/**
 * Decrypt a keystore with a password and derive the full unlocked
 * wallet (seed, per-asset keys, addresses).
 *
 * Throws `InvalidPasswordError` on wrong password (XChaCha20-Poly1305
 * tag failure during decryption). Throws `Error` with a different
 * message if the keystore is malformed (corrupt ciphertext, version
 * mismatch).
 */
export async function unlockKeystore(
  keystore: EncryptedKeystore,
  password: string,
): Promise<UnlockedWallet> {
  if (keystore.version !== KEYSTORE_VERSION) {
    throw new Error(`Unsupported keystore version ${keystore.version}`);
  }

  const salt = hexToBytes(keystore.salt);
  const key = await deriveKeyFromPassword(password, salt, keystore.iterations);
  try {
    let mnemonicBytes: Uint8Array;
    try {
      mnemonicBytes = decrypt(hexToBytes(keystore.encryptedMnemonic), key);
    } catch {
      // The AEAD tag check failed: wrong password (or tampered
      // ciphertext). Constant-time inside `decrypt`; we don't
      // distinguish the two cases.
      throw new InvalidPasswordError();
    }
    try {
      const plain = new TextDecoder().decode(mnemonicBytes);
      let mnemonic = plain, legacyCiphertext: string | undefined;
      if (plain.startsWith('{')) {
        let payload: Record<string, unknown>;
        try { payload = JSON.parse(plain); } catch { throw new Error('Encrypted wallet payload is malformed.'); }
        if (!payload || Object.keys(payload).sort().join('|') !== 'kind|legacyCiphertext|mnemonic' || payload.kind !== 'smirk-wallet-secrets-v1' || typeof payload.mnemonic !== 'string')
          throw new Error('Encrypted wallet payload is unsupported.');
        mnemonic = payload.mnemonic; legacyCiphertext = checkedLegacyCapsule(payload.legacyCiphertext);
      }
      if (!isValidMnemonic(mnemonic) || computeSeedFingerprint(mnemonic) !== keystore.fingerprint)
        throw new Error('Encrypted wallet identity does not match.');
      const seed = mnemonicToSeed(mnemonic);
      const keys = deriveAllKeys(mnemonic, '', 3);
      const addresses = deriveAddresses(keys);
      const wallet: UnlockedWallet = {mnemonic, seed, keys, addresses, fingerprint: keystore.fingerprint};
      if (legacyCiphertext !== undefined) retainedLegacyCiphertexts.set(wallet, legacyCiphertext);
      return wallet;
    } finally {
      mnemonicBytes.fill(0);
    }
  } finally {
    key.fill(0);
  }
}

/** Compute the public receive address for each supported asset. */
export function deriveAddresses(keys: DerivedKeys): WalletAddresses {
  return {
    btc: btcAddress(keys.btc.publicKey),
    ltc: ltcAddress(keys.ltc.publicKey),
    xmr: xmrAddress(keys.xmr.publicSpendKey, keys.xmr.publicViewKey),
    wow: wowAddress(keys.wow.publicSpendKey, keys.wow.publicViewKey),
    grin: grinSlatpackAddress(keys.grin.publicKey),
  };
}

/**
 * Reconstruct session material without ever recovering a phrase or seed.
 * Incomplete snapshots cannot establish WalletKeystore's unlocked state.
 */
export function restoreUnlockedFromCache(args: {
  keys: DerivedKeys;
  addresses: WalletAddresses;
  fingerprint: string;
  sessionSecrets?: SessionSecrets;
  sessionExpiresAtMs?: number;
}): UnlockedWallet {
  return {
    keys: args.keys,
    addresses: args.addresses,
    fingerprint: args.fingerprint,
    ...(args.sessionSecrets ? { sessionSecrets: args.sessionSecrets } : {}),
    ...(args.sessionExpiresAtMs !== undefined ? { sessionExpiresAtMs: args.sessionExpiresAtMs } : {}),
    // A session restores only scoped keys, never mnemonic or seed.
  };
}

/**
 * Hard upper bound on the grace-period duration. Twenty-four hours. The
 * pre-2026-06-13 "Never" sentinel (`MAX_SAFE_INTEGER`) and the
 * negative-int "Never" convention are gone; any stored preference
 * that exceeds the cap clamps to the cap on read, so legacy v0.2.4
 * users self-heal without a migration script.
 */
export const AUTO_LOCK_MAX_MINUTES = 24 * 60;

/**
 * Normalise an arbitrary stored `autoLockMinutes` value into the
 * `[0, AUTO_LOCK_MAX_MINUTES]` band. Negative values (the legacy
 * "Never" convention) clamp to the cap; `MAX_SAFE_INTEGER` clamps
 * to the cap; non-finite or NaN values fall back to 0 (lock on window close).
 */
export function clampAutoLockMinutes(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  if (raw <= 0) return raw < 0 ? AUTO_LOCK_MAX_MINUTES : 0;
  if (raw > AUTO_LOCK_MAX_MINUTES) return AUTO_LOCK_MAX_MINUTES;
  return Math.floor(raw);
}

/** In-memory grace-period cache. Version 3 requires complete scoped keys. */
export const SESSION_CACHE_KEY = 'smirk_unlocked_session_cache';

/**
 * On-the-wire shape of a complete v3 session-cache payload. The brand field
 * `_noMnemonic` is a compile-time + runtime safeguard: any future
 * commit that accidentally adds a `mnemonic` field would need to
 * remove the brand, which would surface in code review.
 */
export interface SessionCachePayload {
  readonly version: 3;
  readonly _noMnemonic: true;
  readonly fingerprint: string;
  readonly keys: DerivedKeys;
  readonly addresses: WalletAddresses;
  readonly sessionSecrets: SessionSecrets;
  /** Lock event current when this cache was admitted. */
  readonly lockId: string | null;
  /** A handoff retains the original grace-period expiry; null means window-only. */
  readonly sessionExpiresAtMs?: number | null;
  /** Unix ms when this cache becomes invalid. Finite: no Infinity / "never". */
  readonly expiresAtMs: number;
}

/**
 * Parse a raw payload from `chrome.storage.session` into a
 * `SessionCachePayload`. Returns `null` for any of:
 *   - v1 phrase caches or incomplete v2 leaf-key caches
 *   - missing or wrong `version`
 *   - missing `_noMnemonic` brand
 *   - any top-level mnemonic or BIP39 seed field
 *   - missing, malformed or foreign scoped signing roots
 *   - structural mismatch
 * Callers should drop the stored entry on `null` so the user
 * re-enters the password once.
 */
export function parseSessionCache(raw: unknown): SessionCachePayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if ('mnemonic' in r || 'seed' in r) return null;
  if (r.version !== 3) return null;
  if (r._noMnemonic !== true) return null;
  if (typeof r.fingerprint !== 'string') return null;
  if (r.lockId !== null && typeof r.lockId !== 'string') return null;
  if (!sessionSecretsUsable(r.sessionSecrets, r.fingerprint)) return null;
  if (r.sessionExpiresAtMs !== undefined && r.sessionExpiresAtMs !== null
    && (typeof r.sessionExpiresAtMs !== 'number' || !Number.isFinite(r.sessionExpiresAtMs))) return null;
  if (typeof r.expiresAtMs !== 'number' || !Number.isFinite(r.expiresAtMs)) {
    return null;
  }
  if (!r.keys || typeof r.keys !== 'object') return null;
  if (!r.addresses || typeof r.addresses !== 'object') return null;
  // Validate each asset is actually present. A corrupted {keys:{}, addresses:{}}
  // would otherwise pass and crash downstream on keys.btc.publicKey etc.
  const keys = r.keys as Record<string, unknown>;
  const addresses = r.addresses as Record<string, unknown>;
  for (const asset of ['btc', 'ltc', 'xmr', 'wow', 'grin'] as const) {
    if (!keys[asset] || typeof keys[asset] !== 'object') return null;
    if (typeof addresses[asset] !== 'string') return null;
  }
  // The cached nostr identity keypair (account 0) rides inside `keys` but has
  // no `addresses` entry, so it is validated on its own: presence + object
  // shape. A pre-nostr v2 cache (written before this field existed) is
  // rejected here and self-heals with a single re-unlock.
  if (!keys.nostr || typeof keys.nostr !== 'object') return null;
  // Money gate G10: the BTC/LTC gap-limit fresh-address feature derives
  // receive/change addresses on a warm session from the account xpub
  // (`keys.btc.accountXpub` / `keys.ltc.accountXpub`). A pre-xpub cache
  // (written before this field existed) lacks it; rather than crash later
  // when the address book asks for the xpub, reject the whole cache here so
  // the wallet re-derives everything from a single fresh password unlock.
  // The unlock path (`unlockKeystore` → `deriveAllKeys(_, _, 3)`) always
  // populates the xpub, so a freshly-written cache always passes.
  for (const asset of ['btc', 'ltc'] as const) {
    const k = keys[asset] as Record<string, unknown> | undefined;
    if (!k || typeof k.accountXpub !== 'string' || k.accountXpub.length === 0) {
      return null;
    }
  }
  return r as unknown as SessionCachePayload;
}

/**
 * `chrome.storage.session` (like JSON) does NOT preserve `Uint8Array`: a stored
 * key comes back as a plain numeric-keyed object, so downstream signing throws
 * "private key must be hex string or Uint8Array" and an auto-unlock (session
 * cache) restore fails even though the user never had to sign in. These two
 * helpers make the round-trip lossless: every `Uint8Array` is written as
 * `{ __u8: <hex> }` (a plain string, which every storage backend preserves) and
 * revived back on read.
 */
export function serializeForSessionCache(value: unknown): unknown {
  if (value instanceof Uint8Array) return { __u8: bytesToHex(value) };
  if (Array.isArray(value)) return value.map(serializeForSessionCache);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = serializeForSessionCache(v);
    }
    return out;
  }
  return value;
}

/**
 * Inverse of {@link serializeForSessionCache}. Revives `{ __u8: hex }` to a
 * `Uint8Array`, AND recovers a `Uint8Array` that a prior (pre-fix) write,
 * or the raw storage layer, flattened into a `{0:..,1:..}` numeric-keyed
 * object, so an already-broken cache self-heals instead of stranding the user.
 */
export function reviveForSessionCache(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reviveForSessionCache);
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (typeof o.__u8 === 'string') return hexToBytes(o.__u8);
    const ks = Object.keys(o);
    if (
      ks.length > 0 &&
      ks.every((k, i) => k === String(i)) &&
      Object.values(o).every(
        (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255,
      )
    ) {
      return Uint8Array.from(Object.values(o) as number[]);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) out[k] = reviveForSessionCache(v);
    return out;
  }
  return value;
}

/** Require usable byte material for every supported signing and encryption key. */
export function derivedKeysUsable(keys: DerivedKeys | undefined): boolean {
  const bytes = (u: unknown, length: number): boolean =>
    u instanceof Uint8Array && u.length === length && u.some((byte) => byte !== 0);
  if (!keys) return false;
  for (const asset of ['btc', 'ltc'] as const) {
    if (!bytes(keys[asset]?.privateKey, 32) || !bytes(keys[asset]?.publicKey, 33)) return false;
  }
  for (const asset of ['xmr', 'wow'] as const) {
    const key = keys[asset];
    if (!key || !bytes(key.privateSpendKey, 32) || !bytes(key.privateViewKey, 32)
      || !bytes(key.publicSpendKey, 32) || !bytes(key.publicViewKey, 32)) return false;
  }
  for (const asset of ['grin', 'nostr'] as const) {
    if (!bytes(keys[asset]?.privateKey, 32) || !bytes(keys[asset]?.publicKey, 32)) return false;
  }
  return bytes(keys.enc?.xmr.seed, 32) && bytes(keys.enc?.xmr.publicKey, 32)
    && bytes(keys.enc?.wow.seed, 32) && bytes(keys.enc?.wow.publicKey, 32);
}

// ============================================================================
// Stateful wrapper
// ============================================================================

/**
 * Wraps a `PlatformStorage` with the wallet state machine.
 *
 * Lifecycle:
 * - `empty`     : no keystore on disk yet (fresh install).
 * - `locked`    : keystore present, password not entered this session.
 * - `unlocked`  : password entered, keys + addresses available.
 *
 * Transitions:
 * - `createWallet` :  empty/locked → unlocked
 * - `unlock`       :  locked → unlocked
 * - `lock`         :  unlocked → locked  (keys zeroed, dropped from memory)
 * - `destroy`      :  any → empty  (also zeroes in-memory state)
 *
 * A new wallet-window instance starts locked. Restarting a background worker
 * does not affect an existing window's in-memory keystore.
 */
/** Opaque origin proof for a newly generated synthetic wallet, never a funding grant. */
export interface SyntheticLeaderCreation { readonly type: 'synthetic-leader-creation' }
interface SyntheticLeaderCreationState {
  readonly owner: WalletKeystore; readonly storage: PlatformStorage;
  readonly configuration: Readonly<NativeLeaderFundingQualification>; readonly signal: AbortSignal;
  wallet?: UnlockedWallet; generation: number; resources: AbortSignal;
  revoked: boolean; installationUsed: boolean; host?: object; fundingUsed: boolean;
  detach?: () => void; cleanup: unknown[]; trace: ('signer-entered'|'intent-readback'|'post-entered'|'outcome-readback')[];
}
const syntheticLeaderCreations = new WeakMap<SyntheticLeaderCreation,SyntheticLeaderCreationState>();
const syntheticLeaderWallets = new WeakMap<UnlockedWallet,SyntheticLeaderCreationState>();
const syntheticLeaderAttempts = new WeakSet<SyntheticLeaderCreationState>();
function revokeSyntheticLeaderCreation(state:SyntheticLeaderCreationState):void {
  state.revoked=true;const detach=state.detach;delete state.detach;
  try{detach?.();}catch(error){state.cleanup.push(error);}
}
function syntheticLeaderCurrent(state: SyntheticLeaderCreationState): UnlockedWallet {
  const wallet=state.wallet;
  try {
    if(state.revoked||state.cleanup.length||state.signal.aborted||!wallet||state.configuration!==currentNativeLeaderFundingQualification()
      || state.owner.captureSessionGeneration()!==state.generation||state.owner.captureSessionSignal(wallet)!==state.resources) throw new Error('Synthetic leader creation is stale.');
    state.owner.assertUnlockedWallet(wallet);return wallet;
  } catch(error) {revokeSyntheticLeaderCreation(state);throw error;}
}
/** An operation password enrolls only this existing live wallet, never a restored grant. */
export interface FirstNativeLeaderEnrollment { readonly type: 'first-native-leader-enrollment' }
interface FirstNativeLeaderEnrollmentState {
  readonly owner: WalletKeystore; readonly storage: PlatformStorage; readonly wallet: UnlockedWallet;
  readonly signal: AbortSignal;
  readonly started: number; readonly startedMono: number; last: number; lastMono: number;
  readonly assertOwned: () => void;
  revoked: boolean; installationUsed: boolean; installed: boolean; original?: object; host?: object; funding?: object;
  detach?: () => void; cleanup: unknown[];
}
interface FirstDesktopEnrollmentState {
  readonly platform:typeof import('@smirk/internal/native-first-leader-platform'); readonly assertHeader:()=>Promise<void>;
  capturing:boolean; nativeRef?:object; acquiring?:Promise<object>; closePromise?:Promise<void>;
}
type FirstOriginalLeaderEnrollmentState = FirstNativeLeaderEnrollmentState & (
  {readonly surface:'browser';readonly policy:Readonly<FirstNativeLeaderAdmission>;readonly desktop?:never}
  |{readonly surface:'desktop';readonly policy:Readonly<FirstDesktopLeaderAdmission>;readonly desktop:FirstDesktopEnrollmentState}
);
const firstNativeLeaderEnrollments = new WeakMap<FirstNativeLeaderEnrollment, FirstOriginalLeaderEnrollmentState>();
const firstNativeLeaderWallets = new WeakMap<UnlockedWallet, FirstOriginalLeaderEnrollmentState>();
const firstNativeLeaderAttempts = new WeakSet<WalletKeystore>();
function revokeFirstNativeLeaderEnrollment(state: FirstOriginalLeaderEnrollmentState): void {
  state.revoked=true;const detach=state.detach;delete state.detach;try{detach?.();}catch(error){state.cleanup.push(error);}
  const desktop=state.desktop;
  if(desktop&&!desktop.closePromise){
    desktop.closePromise=Promise.resolve().then(async()=>{
      let reference=desktop.nativeRef;
      if(!reference&&desktop.acquiring)reference=await desktop.acquiring;
      if(reference)await desktop.platform.closeNativeFirstLeaderEnrollment(reference);
      if(state.cleanup.length)throw new AggregateError(state.cleanup,'Desktop enrollment listener retirement failed.');
      if(!desktop.capturing)firstNativeLeaderAttempts.delete(state.owner);
    }).catch(error=>{state.cleanup.push(error);throw error;});
    void desktop.closePromise.catch(()=>{});
  }
}
function firstNativeLeaderCurrent(state: FirstOriginalLeaderEnrollmentState): void {
  try {
    if (state.revoked || state.cleanup.length || state.signal.aborted || (state.desktop?currentFirstDesktopLeaderAdmission():currentFirstNativeLeaderAdmission()) !== state.policy) throw new FirstNativeLeaderRefusal('wallet');
    state.assertOwned();
    if(state.revoked||state.cleanup.length||state.signal.aborted)throw new FirstNativeLeaderRefusal('wallet');
    const now=Date.now(),mono=performance.now();
    if (!Number.isSafeInteger(now) || now < state.last || !Number.isFinite(mono) || mono < state.lastMono
      || !state.original && (now-state.started>=30000 || mono-state.startedMono>=30000)) throw new FirstNativeLeaderRefusal('lifetime');
    state.last=now;state.lastMono=mono;
  } catch(error) {revokeFirstNativeLeaderEnrollment(state);throw error;}
}
function firstNativeLeaderSurface(storage: PlatformStorage, policy: Readonly<FirstNativeLeaderAdmission>): void {
  const host=(globalThis as {chrome?:{runtime?:{id?:unknown;getManifest?:()=>{manifest_version?:unknown}}}}).chrome?.runtime;
  if (Object.getPrototypeOf(storage)!==ChromeLocalStorage.prototype || typeof location==='undefined'
    || location.protocol!=='chrome-extension:' || location.hostname!==policy.extensionId || host?.id!==policy.extensionId
    || typeof host.getManifest!=='function' || host.getManifest().manifest_version!==3) throw new FirstNativeLeaderRefusal('surface');
}

export class WalletKeystore {
  private syntheticLeaderOrigin = false;
  private cached: UnlockedWallet | null = null;
  private lockGeneration = 0;
  private sessionResources = new AbortController();
  private ltcLedger: WalletLtcSpendGate | undefined;
  private btcLedger: WalletLtcSpendGate | undefined;
  private wowLedger: WalletWowSpendGate | undefined;
  private xmrLedger: WalletWowSpendGate | undefined;
  private nativeRestoreTarget: NativeSettlementRestoreTarget | undefined;
  private nativeRestartActive = false;
  private followerOnly = false;
  private followerWallet: UnlockedWallet | null = null;
  private sessionAdmissionReady = false;
  private sessionAdmissionFingerprint: string | null = null;

  constructor(private storage: PlatformStorage) {}

  /** Fresh profile, authenticated v2 archive, then fixed historical native recovery. */
  async restorePortableFollowerRecovery(password: string, input: Uint8Array, scope: RestoredFollowerScope): Promise<Readonly<{
    host: ProtocolBridgeHost; metadata: NativeFollowerRecoveryMetadata; close(): Promise<void>;
  }>> {
    const selectedSource = currentPortableFollowerImportSource();
    if (this.cached !== null || this.nativeRestoreTarget || this.nativeRestartActive || this.followerOnly
      || Object.getPrototypeOf(this.storage) !== ChromeLocalStorage.prototype
      || !(input instanceof Uint8Array) || input.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES
      || !(scope?.signal instanceof AbortSignal) || scope.signal.aborted
      || !Number.isSafeInteger(scope.validUntil) || scope.validUntil <= Math.floor(Date.now() / 1000)
      || scope.transport?.client !== api || scope.transport.signal !== scope.signal
      || typeof scope.assertCurrent !== 'function' || typeof scope.action !== 'function'
      || typeof scope.transport.assertCurrent !== 'function' || typeof scope.transport.trackTerminal !== 'function')
      return followerBackupFail('restore_admission');
    const archive = new Uint8Array(input);
    let opened: Awaited<ReturnType<typeof authenticatePortableFollowerArchive>> | undefined;
    let codec: NativeFollowerBackupCodec | undefined;
    let restored: { host: ProtocolBridgeHost; metadata: NativeFollowerRecoveryMetadata; close(): Promise<void> } | undefined;
    let installed = false;
    const generation = this.lockGeneration, resources = this.sessionResources.signal;
    try {
      opened = await authenticatePortableFollowerArchive(password, archive);
      const { wallet, bundle, headerJson, archiveDigest32 } = opened;
      if (canonicalJson(bundle.source) !== canonicalJson(selectedSource)) return followerBackupFail('portable_source_mismatch');
      if (bundle.backend.url !== api.getBaseUrl() || bundle.backend.apiStyle !== api.getWalletApiStyle())
        return followerBackupFail('backend_source');
      const backendEpoch = api.getBackendGeneration(), backendUrl = api.getBaseUrl(),
        backendStyle = api.getWalletApiStyle(), backendRequest = api.request;
      const current = () => {
        scope.assertCurrent(); scope.transport.assertCurrent();
        if (scope.signal.aborted || this.lockGeneration !== generation || this.sessionResources.signal !== resources || resources.aborted
          || api.getBackendGeneration() !== backendEpoch || api.getBaseUrl() !== backendUrl
          || api.getWalletApiStyle() !== backendStyle || api.request !== backendRequest
          || (installed ? this.cached !== wallet || !this.followerOnly : this.cached !== null)) return followerBackupFail('restore_revoked');
      };
      current();
      if (!globalThis.navigator?.locks || typeof globalThis.indexedDB?.databases !== 'function')
        return followerBackupFail('restore_inventory_unsupported');
      await navigator.locks.request(WALLET_SPEND_PROFILE_LOCK, { mode: 'exclusive', ifAvailable: true }, async lock => {
        if (!lock) return followerBackupFail('restore_profile_busy');
        current(); await (this.storage as ChromeLocalStorage).assertEmpty(); current();
        const databases = await indexedDB.databases(); current();
        if (!Array.isArray(databases) || databases.length !== 0) return followerBackupFail('restore_database_unknown_or_occupied');
        for (const storage of [globalThis.localStorage, globalThis.sessionStorage])
          if (!storage || !Number.isSafeInteger(storage.length) || storage.length !== 0)
            return followerBackupFail('restore_origin_storage_unknown_or_occupied');
        const marker = { schema: 1, state: 'quarantined', archiveDigest32,
          encryptedKeystoreDigest32: bytesToHex(sha256(new TextEncoder().encode(headerJson))) };
        await this.storage.set(FOLLOWER_ONLY_MARKER, marker); current();
        const staged = await this.storage.readPresence?.(FOLLOWER_ONLY_MARKER); current();
        if (!staged?.present || !sameNativeBackupStorageRecord(staged.value, marker)) return followerBackupFail('restore_marker_readback');
        await this.storage.set(KEYSTORE_KEY, JSON.parse(headerJson)); current();
        const headerBack = await this.storage.readPresence?.(KEYSTORE_KEY); current();
        if (!headerBack?.present || backupEncryptedKeystore(headerBack.value) !== headerJson) return followerBackupFail('restore_header_readback');
        const backend = { url: bundle.backend.url, apiStyle: bundle.backend.apiStyle, chosenAt: Date.now() };
        await this.storage.set(BACKEND_CONFIG_KEY, backend); current();
        const backendBack = await this.storage.readPresence?.(BACKEND_CONFIG_KEY); current();
        if (!backendBack?.present || !sameNativeBackupStorageRecord(backendBack.value, backend)) return followerBackupFail('restore_backend_readback');
        this.followerOnly = true; this.followerWallet = wallet; this.sessionAdmissionReady = false; this.sessionAdmissionFingerprint = null;
        this.cached = wallet; ltcWalletOwners.set(wallet, this); installed = true; current();
        const ref: PortableFollowerRestoreRef = Object.freeze({ type: 'portable-follower-restore' });
        portableFollowerRestoreRefs.set(ref, { owner: this, storage: this.storage, wallet, bundle, current,
          claimed: new Set() });
        try {
          await ProtocolDatabase.importPortableFollower(ref, scope.signal); current();
          await restorePortableFollowerWow(ref, scope.signal); current();
        } finally { portableFollowerRestoreRefs.delete(ref); }
      });
      current();
      codec = await this.captureNativeFollowerBackupCodec(wallet); current();
      const bridge = await import('./swaps/basicswap/protocol-bridge-host');
      restored = await bridge.restoreFollowerRecovery(wallet, codec, archive, scope); current();
      const finalMarker = { schema: 1, state: 'historical-only', archiveDigest32 };
      await this.storage.set(FOLLOWER_ONLY_MARKER, finalMarker); current();
      const finalBack = await this.storage.readPresence?.(FOLLOWER_ONLY_MARKER); current();
      if (!finalBack?.present || !sameNativeBackupStorageRecord(finalBack.value, finalMarker)) return followerBackupFail('restore_marker_readback');
      const retained = restored;
      return Object.freeze({ host: retained.host, metadata: retained.metadata,
        close: async () => { try { await retained.close(); }
          finally { try { codec?.close(); } finally { await this.lock(); } } } });
    } catch (error) {
      const cleanup: unknown[] = [];
      try { await restored?.close(); } catch (failure) { cleanup.push(failure); }
      try { codec?.close(); } catch (failure) { cleanup.push(failure); }
      try { if (installed) await this.lock(); else if (opened) clearUnlockedWallet(opened.wallet); }
      catch (failure) { cleanup.push(failure); }
      if (cleanup.length) throw new AggregateError([error, ...cleanup], 'Portable follower restore and retirement failed.');
      throw error;
    } finally { archive.fill(0); }
  }

  /** Reopen only already imported historical custody. No archived row is written again. */
  async reopenPortableFollowerRecovery(password: string, input: Uint8Array, scope: RestoredFollowerScope): Promise<PortableFollowerHistoricalHandle> {
    const selectedSource = currentPortableFollowerImportSource();
    if (this.cached !== null || this.nativeRestoreTarget || this.nativeRestartActive
      || Object.getPrototypeOf(this.storage) !== ChromeLocalStorage.prototype
      || !(input instanceof Uint8Array) || input.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES
      || !(scope?.signal instanceof AbortSignal) || scope.signal.aborted
      || !Number.isSafeInteger(scope.validUntil) || scope.validUntil <= Math.floor(Date.now() / 1000)
      || scope.transport?.client !== api || scope.transport.signal !== scope.signal
      || typeof scope.assertCurrent !== 'function' || typeof scope.action !== 'function'
      || typeof scope.transport.assertCurrent !== 'function' || typeof scope.transport.trackTerminal !== 'function'
      || !globalThis.navigator?.locks || typeof this.storage.readPresence !== 'function')
      return followerBackupFail('reopen_admission');
    const archive = new Uint8Array(input);
    return new Promise<PortableFollowerHistoricalHandle>((resolve, reject) => {
      let release!: () => void;
      const retained = new Promise<void>(done => { release = done; });
      let published = false;
      let leaseTerminal: Promise<unknown> | undefined;
      leaseTerminal = navigator.locks.request(FOLLOWER_HISTORICAL_OPEN_LOCK, { mode: 'exclusive', ifAvailable: true }, async grant => {
        if (!grant) { reject(new NativeFollowerBackupRefusal('reopen_busy')); archive.fill(0); return; }
        let opened: Awaited<ReturnType<typeof authenticatePortableFollowerArchive>> | undefined;
        let codec: NativeFollowerBackupCodec | undefined;
        let restored: Awaited<ReturnType<typeof import('./swaps/basicswap/protocol-bridge-host')['restoreFollowerRecovery']>> | undefined;
        let installed = false, closed = false, revoked = false;
        let unsubscribe: (() => void) | undefined, detachAbort: (() => void) | undefined;
        let expiryTimer: ReturnType<typeof setTimeout> | undefined;
        const actionTerminals = new Set<Promise<void>>();
        const generation = this.lockGeneration, resources = this.sessionResources.signal;
        const transport = scope.transport, signal = scope.signal, validUntil = scope.validUntil;
        const assertScope = scope.assertCurrent, actionScope = scope.action;
        const assertTransport = transport.assertCurrent, trackTerminal = transport.trackTerminal;
        const started = Date.now(), monotonic = performance.now(), deadline = Math.min(scope.validUntil, Math.floor(started / 1000) + 3600);
        let lastWall = started, lastMono = monotonic;
        const current = () => {
          if (scope.transport !== transport || scope.signal !== signal || scope.validUntil !== validUntil
            || scope.assertCurrent !== assertScope || scope.action !== actionScope
            || transport.assertCurrent !== assertTransport || transport.trackTerminal !== trackTerminal
            || transport.signal !== scope.signal || transport.client !== api) return followerBackupFail('reopen_scope_changed');
          assertScope.call(scope); assertTransport.call(transport);
          const now = Date.now(), mono = performance.now();
          if (closed || revoked || scope.signal.aborted || resources.aborted || this.lockGeneration !== generation
            || this.sessionResources.signal !== resources || (installed ? this.cached !== opened?.wallet || !this.followerOnly : this.cached !== null)
            || !Number.isSafeInteger(now) || now < lastWall || !Number.isFinite(mono) || mono < lastMono
            || now >= deadline * 1000 || mono - monotonic >= deadline * 1000 - started)
            return followerBackupFail('reopen_revoked');
          lastWall = now; lastMono = mono;
        };
        let closing: Promise<void> | undefined;
        const close = (): Promise<void> => closing ??= (async () => {
          closed = true;
          const cleanup: unknown[] = [];
          if (expiryTimer !== undefined) clearTimeout(expiryTimer);
          const retirement = restored ? Promise.resolve().then(() => restored?.close()) : undefined;
          const terminals = await Promise.allSettled([...(retirement ? [retirement] : []), ...actionTerminals]);
          cleanup.push(...terminals.flatMap(result => result.status === 'rejected' ? [result.reason] : []));
          try { codec?.close(); } catch (error) { cleanup.push(error); }
          try { unsubscribe?.(); } catch (error) { cleanup.push(error); }
          try { detachAbort?.(); } catch (error) { cleanup.push(error); }
          try { if (installed) await this.lock(); else if (opened) clearUnlockedWallet(opened.wallet); }
          catch (error) { cleanup.push(error); }
          release();
          if (cleanup.length) throw new AggregateError(cleanup, 'Historical follower retirement failed.');
        })();
        let primary: unknown;
        try {
          current(); opened = await authenticatePortableFollowerArchive(password, archive); current();
          const { wallet, bundle, headerJson, archiveDigest32 } = opened;
          if (canonicalJson(bundle.source) !== canonicalJson(selectedSource)) return followerBackupFail('portable_source_mismatch');
          if (bundle.backend.url !== api.getBaseUrl() || bundle.backend.apiStyle !== api.getWalletApiStyle())
            return followerBackupFail('backend_source');
          const backendEpoch = api.getBackendGeneration(), backendUrl = api.getBaseUrl(), backendStyle = api.getWalletApiStyle(), backendRequest = api.request;
          const priorCurrent = current;
          const checked = () => { priorCurrent();
            if (api.getBackendGeneration() !== backendEpoch || api.getBaseUrl() !== backendUrl
              || api.getWalletApiStyle() !== backendStyle || api.request !== backendRequest) return followerBackupFail('backend_source');
          };
          const bridgeScope: RestoredFollowerScope = Object.freeze({ signal, validUntil: deadline,
            transport: Object.freeze({ client: api, signal,
              assertCurrent() { checked(); },
              trackTerminal(terminal: Promise<void>) { trackTerminal.call(transport, terminal); checked(); },
            }),
            assertCurrent: checked,
            action() { checked(); const action = actionScope.call(scope); checked(); return action; },
          });
          unsubscribe = this.storage.subscribe(key => { if ([FOLLOWER_ONLY_MARKER, KEYSTORE_KEY, BACKEND_CONFIG_KEY].includes(key)) revoked = true; });
          if (typeof unsubscribe !== 'function') return followerBackupFail('reopen_subscription');
          await navigator.locks.request(WALLET_SPEND_PROFILE_LOCK, { mode: 'exclusive', ifAvailable: true }, async profile => {
            if (!profile) return followerBackupFail('reopen_profile_busy');
            checked();
            const marker = await this.storage.readPresence!(FOLLOWER_ONLY_MARKER); checked();
            if (!marker.present || !sameNativeBackupStorageRecord(marker.value, { schema: 1, state: 'historical-only', archiveDigest32 }))
              return followerBackupFail('reopen_marker');
            const header = await this.storage.readPresence!(KEYSTORE_KEY); checked();
            if (!header.present || backupEncryptedKeystore(header.value) !== headerJson) return followerBackupFail('reopen_header');
            const backend = await readBackendConfig(this.storage); checked();
            if (!backend || backend.url !== bundle.backend.url || backend.apiStyle !== bundle.backend.apiStyle)
              return followerBackupFail('reopen_backend');
            this.followerOnly = true; this.followerWallet = wallet;
            this.sessionAdmissionReady = false; this.sessionAdmissionFingerprint = null;
            this.cached = wallet; ltcWalletOwners.set(wallet, this); installed = true; checked();
            await ProtocolDatabase.inspectPortableFollowerCurrent(bundle.protocol.map(row => row.namespace32), checked);
            checked();
          });
          checked();
          await WalletKeystore.wowSpendGateFor(wallet).captureFollowerBackupSnapshot(wallet); checked();
          codec = await this.captureNativeFollowerBackupCodec(wallet); checked();
          const bridge = await import('./swaps/basicswap/protocol-bridge-host');
          restored = await bridge.restoreFollowerRecovery(wallet, codec, archive, bridgeScope); checked();
          const actions = new WeakMap<object, { reference: FollowerRecoveryPreparedAction; used: boolean }>();
          const result: PortableFollowerHistoricalHandle = Object.freeze({
            addresses: Object.freeze({ ...wallet.addresses }), metadata: restored.metadata, validUntil: deadline,
            assertCurrent: checked,
            prepare: (action: FollowerEconomicAction, frame?: Uint8Array) => {
              checked(); const prepared = bridge.captureFollowerRecoveryAction(restored!.host, action, frame); checked();
              const reference = Object.freeze({ type: 'historical-follower-action' });
              actions.set(reference, { reference: prepared.reference, used: false });
              return Object.freeze({ reference, preview: prepared.preview as unknown as Readonly<Record<string, unknown>> });
            },
            execute: (reference: object, operationPassword: string) => {
              try {
                checked(); const prepared = reference && typeof reference === 'object' ? actions.get(reference) : undefined;
                if (!prepared || prepared.used || typeof operationPassword !== 'string' || !operationPassword || operationPassword.length > 1024)
                  return Promise.reject(new NativeFollowerBackupRefusal('historical_action'));
                prepared.used = true;
                const job = Promise.resolve().then(async () => {
                  checked();
                  const marker = await this.storage.readPresence!(FOLLOWER_ONLY_MARKER); checked();
                  if (!marker.present || !sameNativeBackupStorageRecord(marker.value, { schema: 1, state: 'historical-only', archiveDigest32 }))
                    return followerBackupFail('reopen_marker');
                  const saved = await this.storage.readPresence!(KEYSTORE_KEY); checked();
                  if (!saved.present || backupEncryptedKeystore(saved.value) !== headerJson) return followerBackupFail('reopen_header');
                  const backend = await readBackendConfig(this.storage); checked();
                  if (!backend || backend.url !== bundle.backend.url || backend.apiStyle !== bundle.backend.apiStyle)
                    return followerBackupFail('reopen_backend');
                  const temporary = await unlockKeystore(saved.value as EncryptedKeystore, operationPassword);
                  try { if (temporary.fingerprint !== wallet.fingerprint) return followerBackupFail('wallet_identity'); checked(); }
                  finally { clearUnlockedWallet(temporary); }
                  checked(); return bridge.executeFollowerRecoveryAction(restored!.host, prepared.reference);
                });
                const terminal = job.then(() => {}, () => {});
                actionTerminals.add(terminal);
                void terminal.then(() => actionTerminals.delete(terminal));
                return job;
              } catch (error) { return Promise.reject(error); }
            }, close: async () => { try { await close(); } finally { await leaseTerminal; } },
          });
          const onAbort = () => { void result.close().catch(() => {}); };
          scope.signal.addEventListener('abort', onAbort, { once: true });
          detachAbort = () => scope.signal.removeEventListener('abort', onAbort);
          expiryTimer = setTimeout(() => { void result.close().catch(() => {}); }, Math.max(0, deadline * 1000 - Date.now()));
          checked(); archive.fill(0); published = true; resolve(result);
          await retained;
        } catch (error) { primary = error; }
        finally { archive.fill(0); if (!published) {
          try { await close(); } catch (cleanup) { primary = new AggregateError([primary, cleanup], 'Historical follower reopen and retirement failed.'); }
          reject(primary ?? new NativeFollowerBackupRefusal('reopen_unknown'));
        } }
      }).catch(error => { if (!published) reject(error); });
    });
  }

  static isPortableFollowerOnly(wallet: UnlockedWallet): boolean {
    const owner = ltcWalletOwners.get(wallet);
    return !!owner?.followerOnly && owner.cached === wallet;
  }

  /** Internal import custody: caller objects and copied labels never authorize writes. */
  static claimPortableFollowerRestore(ref: PortableFollowerRestoreRef, component: 'protocol' | 'wow'): Readonly<{
    storage: PlatformStorage; bundle: PortableFollowerRestoreState['bundle']; current(): void;
  }> {
    const state = ref && typeof ref === 'object' ? portableFollowerRestoreRefs.get(ref) : undefined;
    if (!state || state.claimed.has(component)) return followerBackupFail('restore_reference');
    state.current(); state.claimed.add(component);
    return Object.freeze({ storage: state.storage, bundle: state.bundle, current: state.current });
  }

  static wowSpendGateFor(wallet: UnlockedWallet): WalletWowSpendGate { return this.privacySpendGateFor(wallet,'wow'); }
  static privacySpendGateFor(wallet: UnlockedWallet, asset:NativePrivacyAsset): WalletWowSpendGate {
    privacyLedgerAsset(asset);
    const owner = ltcWalletOwners.get(wallet);
    if (!owner) throw new WowLedgerRefusal('custodian_admission_required');
    owner.assertUnlockedWallet(wallet);
    return asset==='wow' ? owner.wowLedger ??= new WalletWowSpendGate(owner, owner.storage,asset) : owner.xmrLedger ??= new WalletWowSpendGate(owner, owner.storage,asset);
  }

  static assertWowLedgerCodec(codec: WalletWowLedgerCodec, wallet: UnlockedWallet): void {
    if (wowLedgerCodecs.get(codec) !== wallet) throw new WowLedgerRefusal('custodian_admission_required');
    const owner = ltcWalletOwners.get(wallet);
    if (!owner) throw new WowLedgerRefusal('custodian_admission_required');
    owner.assertUnlockedWallet(wallet);
    codec.assertCurrent();
  }

  /** Password-confirmed installation for the fixed forward campaign wallet only. */
  async enrollForwardFollowerCampaign(wallet:UnlockedWallet,password:string,signal:AbortSignal):Promise<void> {
    const policy=currentForwardFollowerCampaign();
    if(!policy||typeof password!=='string'||!password.length||password.length>1024||!(signal instanceof AbortSignal)||signal.aborted
      ||forwardCampaignAttempts.has(this)||this.syntheticLeaderOrigin||this.followerOnly||this.nativeRestoreTarget||this.nativeRestartActive)
      throw new Error('Forward campaign enrollment refused.');
    const storage=this.storage,generation=this.lockGeneration,resources=this.sessionResources.signal,expiry=wallet.sessionExpiresAtMs;
    const started=Date.now(),startedMono=performance.now(),backendGeneration=api.getBackendGeneration();
    if(!Number.isSafeInteger(started)||!Number.isFinite(startedMono)||startedMono<0||expiry!==undefined&&(!Number.isSafeInteger(expiry)||expiry<=started))throw new Error('Forward campaign clock refused.');
    forwardCampaignAttempts.add(this);
    let bridge:typeof import('./swaps/basicswap/protocol-bridge-host');
    try{bridge=await import('./swaps/basicswap/protocol-bridge-host');}catch(error){forwardCampaignAttempts.delete(this);throw error;}
    const duration=Math.max(1,Math.min(120000,policy.expiresAtMs-started,expiry===undefined?120000:expiry-started));
    const operationSignal=AbortSignal.any([signal,resources,AbortSignal.timeout(duration)]);
    let last=started,lastMono=startedMono,revoked=false,detach:(()=>void)|undefined,attempted=false,completed=false,failed=false,primary:unknown;
    const current=()=>{
      const now=Date.now(),mono=performance.now(),chrome=(globalThis as {chrome?:{runtime?:{id?:unknown;getManifest?:()=>{manifest_version?:unknown}};storage?:{local?:object;onChanged?:object}}}).chrome,host=chrome?.runtime;
      if(revoked||operationSignal.aborted||signal.aborted||resources.aborted||this.storage!==storage||this.cached!==wallet||ltcWalletOwners.get(wallet)!==this
        ||this.lockGeneration!==generation||this.sessionResources.signal!==resources||wallet.fingerprint!==policy.walletFingerprint||wallet.sessionExpiresAtMs!==expiry
        ||WalletKeystore.firstNativeLeaderRequiresLedger(wallet)
        ||!chrome?.storage?.local||!chrome.storage.onChanged||!capturedChromeLocalStorageMatches(storage,chrome.storage.local,chrome.storage.onChanged)
        ||typeof location==='undefined'||location.protocol!=='chrome-extension:'
        ||location.hostname!==policy.extensionId||host?.id!==policy.extensionId||host.getManifest?.().manifest_version!==3
        ||typeof window==='undefined'||window.top!==window||currentForwardFollowerCampaign()!==policy
        ||api.getBaseUrl()!==policy.backend.url||api.getWalletApiStyle()!==policy.backend.dialect||api.getBackendGeneration()!==backendGeneration
        ||!Number.isSafeInteger(now)||now<last||now>=policy.expiresAtMs||!Number.isFinite(mono)||mono<lastMono||mono-startedMono>=120000
        ||now-started>=120000)throw new Error('Forward campaign enrollment changed.');
      this.assertUnlockedWallet(wallet);bridge.assertForwardFollowerCampaignProduct(policy);last=now;lastMono=mono;
    };
    try {
      current();detach=storage.subscribe(key=>{if(key===KEYSTORE_KEY)revoked=true;});current();
      const before=await this.loadKeystore();current();if(!before||before.fingerprint!==wallet.fingerprint)throw new Error('Forward campaign wallet refused.');
      const header=canonicalJson(before);await this.verifyPassword(password,wallet);current();
      const after=await this.loadKeystore();current();if(!after||canonicalJson(after)!==header)throw new Error('Forward campaign wallet changed.');
      const state:ForwardCampaignEnrollment={owner:this,storage,wallet,current,signal:operationSignal,used:new Set()};forwardCampaignEnrollments.set(wallet,state);
      const inspect=async(chain:'ltc'|'wow'):Promise<'ledger'|'legacy'>=>{
        let lease:Awaited<ReturnType<WalletKeystore['beginLtcSpend']>>|Awaited<ReturnType<WalletKeystore['beginWowSpend']>>;
        try{lease=chain==='ltc'?await this.beginLtcSpend(wallet,operationSignal):await this.beginWowSpend(wallet,operationSignal);}
        catch(error){if(chain==='wow'&&error instanceof WowLedgerRefusal&&error.cause==='ledger_enrollment_required'){current();return 'legacy';}throw error;}
        let mode:'ledger'|'legacy'|undefined,failed=false,primary:unknown;
        try{current();lease.assertCurrent();mode=lease.mode;}catch(error){failed=true;primary=error;}
        try{await lease.close();}catch(cleanup){throw failed?new AggregateError([primary,cleanup],'Forward campaign ledger inspection and retirement failed.'):cleanup;}
        if(failed)throw primary;current();if(mode!=='ledger'&&mode!=='legacy')throw new Error('Forward campaign ledger mode unavailable.');return mode;
      };
      const ltcMissing=await inspect('ltc')==='legacy',wowMissing=await inspect('wow')==='legacy';current();
      if(ltcMissing){attempted=true;await this.installLtcSpendLedger(wallet);current();}
      if(wowMissing){attempted=true;await this.installWowSpendLedger(wallet);current();}
      if(await inspect('ltc')!=='ledger')throw new Error('Forward campaign LTC ledger unavailable.');
      if(await inspect('wow')!=='ledger')throw new Error('Forward campaign WOW ledger unavailable.');current();completed=true;
    } catch(error){failed=true;primary=error;}
    finally {
      revoked=true;forwardCampaignEnrollments.delete(wallet);
      let cleanup:unknown,cleanupFailed=false;try{detach?.();}catch(error){cleanupFailed=true;cleanup=error;}
      if(!attempted&&!completed&&!cleanupFailed)forwardCampaignAttempts.delete(this);
      if(cleanupFailed)throw failed?new AggregateError([primary,cleanup],'Forward campaign enrollment and retirement failed.'):cleanup;
    }
    if(failed)throw primary;
  }

  static consumeForwardCampaignInstallation(wallet:UnlockedWallet,owner:WalletKeystore,storage:PlatformStorage,chain:'ltc'|'wow'):boolean {
    const state=forwardCampaignEnrollments.get(wallet);if(!state)return false;
    if(state.owner!==owner||state.storage!==storage||state.used.has(chain))throw new Error('Forward campaign installation refused.');
    state.current();state.used.add(chain);return true;
  }
  static forwardCampaignInstallationSignal(wallet:UnlockedWallet,owner:WalletKeystore,storage:PlatformStorage,chain:'ltc'|'wow'):AbortSignal {
    WalletKeystore.assertForwardCampaignInstallation(wallet,owner,storage,chain);return forwardCampaignEnrollments.get(wallet)!.signal;
  }
  static assertForwardCampaignInstallation(wallet:UnlockedWallet,owner:WalletKeystore,storage:PlatformStorage,chain:'ltc'|'wow'):void {
    const state=forwardCampaignEnrollments.get(wallet);
    if(!state||state.owner!==owner||state.storage!==storage||!state.used.has(chain))throw new Error('Forward campaign installation revoked.');state.current();
  }

  beginWowSpend(wallet: UnlockedWallet, cancelSignal?:AbortSignal): Promise<WowSpendAdmission> { return this.beginPrivacySpend(wallet,'wow',cancelSignal); }
  beginPrivacySpend(wallet: UnlockedWallet,asset:NativePrivacyAsset,cancelSignal?:AbortSignal): Promise<WowSpendAdmission> {
    privacyLedgerAsset(asset);
    if (this.followerOnly) return Promise.reject(new WowLedgerRefusal('follower_recovery_only'));
    this.assertUnlockedWallet(wallet);
    if (ltcWalletOwners.get(wallet) !== this) throw new WowLedgerRefusal('custodian_admission_required');
    return WalletKeystore.privacySpendGateFor(wallet,asset).enter(wallet,cancelSignal);
  }

  installWowSpendLedger(wallet: UnlockedWallet, cancelSignal?: AbortSignal): Promise<void> { return this.installPrivacySpendLedger(wallet,'wow',cancelSignal); }
  installPrivacySpendLedger(wallet: UnlockedWallet,asset:NativePrivacyAsset,cancelSignal?:AbortSignal): Promise<void> {
    privacyLedgerAsset(asset);
    if (this.followerOnly) return Promise.reject(new WowLedgerRefusal('follower_recovery_only'));
    this.assertUnlockedWallet(wallet);
    return WalletKeystore.privacySpendGateFor(wallet,asset).install(wallet, cancelSignal);
  }

  /** Wallet-bound WOW encryption. Prepared recipes remain inside the sealed ledger. */
  captureWowLedgerCodec(wallet: UnlockedWallet): Promise<WalletWowLedgerCodec> { return this.capturePrivacyLedgerCodec(wallet,'wow'); }
  async capturePrivacyLedgerCodec(wallet:UnlockedWallet,asset:NativePrivacyAsset):Promise<WalletWowLedgerCodec> {
    privacyLedgerAsset(asset);
    this.assertUnlockedWallet(wallet);
    const fingerprint = wallet.fingerprint, namespace = privacyLedgerNamespace(fingerprint,asset);
    const generation = this.lockGeneration, signal = this.captureSessionSignal(wallet), expiry = wallet.sessionExpiresAtMs;
    const started = Date.now(), startedMono = performance.now();
    let last = started, lastMono = startedMono, revoked = false;
    const check = () => {
      try {
        this.assertUnlockedWallet(wallet);
        const now = Date.now(), mono = performance.now();
        if (revoked || signal.aborted || this.sessionResources.signal !== signal || this.lockGeneration !== generation
          || ltcWalletOwners.get(wallet) !== this || wallet.fingerprint !== fingerprint
          || !Number.isSafeInteger(now) || now < last || !Number.isFinite(mono) || mono < lastMono
          || (expiry !== undefined && (!Number.isSafeInteger(expiry) || now >= expiry || mono - startedMono >= expiry - started)))
          throw new WowLedgerRefusal('wallet_changed');
        last = now; lastMono = mono;
      } catch (error) { revoked = true; throw error; }
    };
    check();
    const stored = await this.loadKeystore(); check();
    if (!stored || stored.fingerprint !== fingerprint) throw new WowLedgerRefusal('wallet_identity');
    if (wallet.seed instanceof Uint8Array) {
      if (wallet.seed.length !== 64 || bytesToHex(sha256(sha256(wallet.seed))) !== fingerprint) throw new WowLedgerRefusal('wallet_identity');
    } else if (wallet.mnemonic) {
      const seed = mnemonicToSeed(wallet.mnemonic);
      try { if (bytesToHex(sha256(sha256(seed))) !== fingerprint) throw new WowLedgerRefusal('wallet_identity'); }
      finally { seed.fill(0); }
    } else if (wallet.sessionSecrets?.nostr.fingerprint !== fingerprint) throw new WowLedgerRefusal('wallet_identity');
    const use = <T>(operation: (key: Uint8Array) => T): T => {
      check();
      const app = deriveAppEncryptionKey(requireNostrKeySource(wallet), '\0Smirk/internal/wallet-ledger/v1', `${asset.toUpperCase()}/mainnet`);
      let key: Uint8Array | undefined;
      try {
        key = hkdf(sha256, app.privateKey, hexToBytes(namespace), new TextEncoder().encode(`Smirk/wallet/${asset.toUpperCase()}/mainnet/spend-ledger-key/v1\0`), 32);
        const result = operation(key); check(); return result;
      } finally { key?.fill(0); app.privateKey.fill(0); }
    };
    const pages = new Map<string, WalletWowLedgerEnvelope>();
    const codec: WalletWowLedgerCodec = Object.freeze({ asset, fingerprint, namespace, assertCurrent: check,
      seal: (input: WalletWowLedgerSnapshot) => { if(privacyRecordAsset(input)!==asset)throw new WowLedgerRefusal('asset_scope'); return use(key => sealWowLedgerPages(validateWowLedgerSnapshot(input, namespace), key, check, pages)); },
      open: (input: WalletWowLedgerEnvelope) => { if(privacyRecordAsset(input)!==asset)throw new WowLedgerRefusal('asset_scope'); return use(key => openWowLedgerPages(validateWowLedgerEnvelope(input, namespace), key, check, pages)); },
    });
    wowLedgerCodecs.set(codec, wallet);
    return codec;
  }

  static ltcSpendGateFor(wallet: UnlockedWallet): WalletLtcSpendGate { return this.utxoSpendGateFor(wallet,'ltc'); }
  static utxoSpendGateFor(wallet: UnlockedWallet,asset:NativeUtxoAsset): WalletLtcSpendGate {
    utxoLedgerAsset(asset);
    const owner = ltcWalletOwners.get(wallet);
    if (!owner)
      throw new LtcLedgerRefusal('custodian_admission_required');
    owner.assertUnlockedWallet(wallet);
    return asset==='ltc' ? owner.ltcLedger ??= new WalletLtcSpendGate(owner,owner.storage,asset) : owner.btcLedger ??= new WalletLtcSpendGate(owner,owner.storage,asset);
  }

  beginLtcSpend(wallet: UnlockedWallet,cancelSignal?:AbortSignal):Promise<LtcSpendLease> { return this.beginUtxoSpend(wallet,'ltc',cancelSignal); }
  beginUtxoSpend(wallet:UnlockedWallet,asset:NativeUtxoAsset,cancelSignal?:AbortSignal):Promise<LtcSpendLease> {
    utxoLedgerAsset(asset);
    if (this.followerOnly) return Promise.reject(new LtcLedgerRefusal('follower_recovery_only'));
    this.assertUnlockedWallet(wallet);
    if (ltcWalletOwners.get(wallet) !== this)
      throw new LtcLedgerRefusal('custodian_admission_required');
    return WalletKeystore.utxoSpendGateFor(wallet,asset).enter(wallet,cancelSignal);
  }

  installLtcSpendLedger(wallet:UnlockedWallet):Promise<void> { return this.installUtxoSpendLedger(wallet,'ltc'); }
  installUtxoSpendLedger(wallet:UnlockedWallet,asset:NativeUtxoAsset):Promise<void> {
    utxoLedgerAsset(asset);
    if (this.followerOnly) return Promise.reject(new LtcLedgerRefusal('follower_recovery_only'));
    this.assertUnlockedWallet(wallet);
    return WalletKeystore.utxoSpendGateFor(wallet,asset).install(wallet);
  }

  /** Fixed-purpose seal/open only. Neither raw roots nor symmetric keys escape. */
  captureLtcLedgerCodec(wallet:UnlockedWallet):Promise<WalletLtcLedgerCodec> { return this.captureUtxoLedgerCodec(wallet,'ltc'); }
  async captureUtxoLedgerCodec(wallet:UnlockedWallet,asset:NativeUtxoAsset):Promise<WalletLtcLedgerCodec> {
    utxoLedgerAsset(asset);
    this.assertUnlockedWallet(wallet);
    const fingerprint = wallet.fingerprint, namespace = utxoLedgerNamespace(fingerprint,asset), generation = this.lockGeneration, signal = this.captureSessionSignal(wallet);
    const check = () => {
      this.assertUnlockedWallet(wallet);
      if (signal.aborted || this.sessionResources.signal !== signal || this.lockGeneration !== generation || wallet.fingerprint !== fingerprint) {
        throw new LtcLedgerRefusal('wallet_changed');
      }
    };
    const stored = await this.loadKeystore();
    check();
    if (!stored || stored.fingerprint !== fingerprint)
      throw new LtcLedgerRefusal('wallet_identity');
    if (wallet.seed instanceof Uint8Array) {
      if (wallet.seed.length !== 64 || bytesToHex(sha256(sha256(wallet.seed))) !== fingerprint)
        throw new LtcLedgerRefusal('wallet_identity');
    }
    else if (wallet.mnemonic) {
      const seed = mnemonicToSeed(wallet.mnemonic);
      try {
        if (bytesToHex(sha256(sha256(seed))) !== fingerprint)
          throw new LtcLedgerRefusal('wallet_identity');
      }
      finally {
        seed.fill(0);
      }
    }
    else if (wallet.sessionSecrets?.nostr.fingerprint !== fingerprint)
      throw new LtcLedgerRefusal('wallet_identity');
    const use = <T>(operation: (key: Uint8Array) => T): T => {
      check();
      const app = deriveAppEncryptionKey(requireNostrKeySource(wallet), '\0Smirk/internal/wallet-ledger/v1', `${asset.toUpperCase()}/mainnet`);
      let key: Uint8Array | undefined;
      try {
        key = hkdf(sha256, app.privateKey, hexToBytes(namespace), new TextEncoder().encode(`Smirk/wallet/${asset.toUpperCase()}/mainnet/spend-ledger-key/v1\0`), 32);
        const result = operation(key);
        check();
        return result;
      }
      finally {
        key?.fill(0);
        app.privateKey.fill(0);
      }
    };
    const pages = new Map<string, WalletLtcLedgerEnvelope>();
    return Object.freeze({ asset, fingerprint, namespace, assertCurrent: check,
      seal: (input: WalletLtcLedgerSnapshot) => { if(utxoRecordAsset(input)!==asset)throw new LtcLedgerRefusal('asset_scope'); return use(key => sealLtcLedgerPages(validateLtcLedgerSnapshot(input, namespace), key, check, pages)); },
      open: (input: WalletLtcLedgerEnvelope) => { if(utxoRecordAsset(input)!==asset)throw new LtcLedgerRefusal('asset_scope'); return use(key => openLtcLedgerPages(validateLtcLedgerEnvelope(input, namespace), key, check, pages)); },
    });
  }

  /** Provisional encrypted-header staging only, on a new quarantined persistent target. */
  async stageNativeSettlementRestoreHeader(input: Uint8Array, diskDigest32: string, signal: AbortSignal): Promise<NativeSettlementRestoreTarget> {
    if (this.cached !== null || this.nativeRestoreTarget || Object.getPrototypeOf(this.storage) !== ChromeLocalStorage.prototype
      || !(signal instanceof AbortSignal) || signal.aborted || !(input instanceof Uint8Array) || input.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES
      || typeof diskDigest32 !== 'string' || !/^[0-9a-f]{64}$/.test(diskDigest32)) return backupFail('restore_stage_admission');
    const archive = new Uint8Array(input);
    if (bytesToHex(sha256(archive)) !== diskDigest32) { archive.fill(0); return backupFail('restore_archive_digest'); }
    let decoded: ReturnType<typeof decodeNativeBackup>;
    try { decoded = decodeNativeBackup(archive); } catch (error) { archive.fill(0); throw error; }
    const { header } = decoded;
    const generation = this.lockGeneration, resources = this.sessionResources.signal, wall = Date.now(), mono = performance.now();
    let lastWall = wall, lastMono = mono, timer: ReturnType<typeof setTimeout> | undefined;
    let release: (() => void) | undefined, lockTerminal: Promise<unknown> | undefined, detach: (() => void) | undefined;
    let closing: Promise<void> | undefined, retirementFailure = false, abortAttached = false, externalRevoked = false, normalRetirement = false;
    const retirementErrors: unknown[] = [];
    const recordRetirement = (error: unknown) => { retirementFailure = true; retirementErrors.push(error); };
    let finishSetup!: () => void; const setupTerminal = new Promise<void>(resolve => { finishSetup = resolve; });
    const pending = new Set<Promise<unknown>>([setupTerminal]);
    const target: NativeSettlementRestoreTarget = Object.freeze({ type: 'native-settlement-restore-target' });
    const observeLifetime = () => {
        const now = Date.now(), currentMono = performance.now();
        if (externalRevoked || retirementFailure || signal.aborted || this.lockGeneration !== generation
          || !Number.isSafeInteger(now) || !Number.isSafeInteger(wall) || wall < 0 || now < 0 || now < lastWall || now - wall >= RESTORE_LIFETIME_MS
          || !Number.isFinite(mono) || mono < 0 || !Number.isFinite(currentMono) || currentMono < 0 || currentMono < lastMono || currentMono - mono >= RESTORE_LIFETIME_MS)
          return backupFail('restore_target_revoked');
        lastWall = now; lastMono = currentMono;
    };
    const state: RestoreTargetState = { owner: this, storage: this.storage, archive, archiveDigest: diskDigest32,
      headerJson: header.encryptedKeystoreJson, generation, resources, input: signal, wallet: null, controller: new AbortController(), phase: 'staging', pending,
      current: () => {
        if (state.phase === 'closed') return backupFail('restore_target_revoked');
        observeLifetime();
        if (state.phase === 'bound') {
          if (!state.wallet || this.cached !== state.wallet || this.sessionResources.signal !== state.resources || state.resources.aborted) return backupFail('restore_target_wallet');
          this.assertUnlockedWallet(state.wallet);
        } else if (state.phase !== 'installing' && (this.cached !== null || this.sessionResources.signal !== resources || resources.aborted)) return backupFail('restore_target_cold');
      },
      expose: () => {
        observeLifetime();
        if (!normalRetirement || !closing || !state.wallet || this.cached !== state.wallet || this.lockGeneration !== generation
          || this.sessionResources.signal !== state.resources || state.resources.aborted) return backupFail('restore_exposure_revoked');
        this.assertUnlockedWallet(state.wallet);
      },
      close: (completed = false) => {
        if (!completed) externalRevoked = true;
        if (closing) return closing;
        let yes!: () => void, no!: (error: unknown) => void;
        closing = new Promise<void>((resolve, reject) => { yes = resolve; no = reject; });
        normalRetirement = completed; state.phase = 'closed';
        const oldDetach = detach, attached = abortAttached; detach = undefined; abortAttached = false;
        try { state.controller.abort(); } catch (error) { recordRetirement(error); }
        try { if (timer) clearTimeout(timer); } catch (error) { recordRetirement(error); }
        try { if (attached) signal.removeEventListener('abort', abort); } catch (error) { recordRetirement(error); }
        try { oldDetach?.(); } catch (error) { recordRetirement(error); }
        const admission = state.admission && nativeUnlockAdmissions.get(state.admission);
        if (admission) { nativeUnlockAdmissions.delete(state.admission!); try { admission.close(); } catch (error) { recordRetirement(error); } }
        void (async () => {
          const tasks = await Promise.allSettled([...pending]); void tasks;
          try { release?.(); } catch (error) { recordRetirement(error); }
          const locks = await Promise.allSettled(lockTerminal ? [lockTerminal] : []);
          for (const result of locks) if (result.status === 'rejected') recordRetirement(result.reason);
          try { archive.fill(0); } catch (error) { recordRetirement(error); }
          if (retirementErrors.length) throw new AggregateError(retirementErrors, 'Native restore target retirement failed.');
        })().then(yes, no);
        return closing;
      } };
    const abort = () => { void state.close().catch(error => { recordRetirement(error); }); };
    nativeRestoreTargets.set(target, state); this.nativeRestoreTarget = target;
    const run = async <T>(work: () => Promise<T>): Promise<T> => { const job = Promise.resolve().then(() => { state.current(); return work(); }); pending.add(job); try { const value = await job; state.current(); return value; } finally { pending.delete(job); } };
    try {
      timer = setTimeout(abort, RESTORE_LIFETIME_MS);
      abortAttached = true;
      try { signal.addEventListener('abort', abort, { once: true }); }
      finally { if (state.phase === 'closed') { try { signal.removeEventListener('abort', abort); } catch (error) { recordRetirement(error); } } }
      state.current();
      if (!globalThis.navigator?.locks || typeof globalThis.indexedDB?.databases !== 'function') return backupFail('restore_inventory_unsupported');
      let ready!: () => void, refuse!: (error: unknown) => void;
      const granted = new Promise<void>((yes, no) => { ready = yes; refuse = no; });
      const held = new Promise<void>(yes => { release = yes; });
      lockTerminal = Promise.resolve().then(() => { state.current(); return navigator.locks.request(WALLET_SPEND_PROFILE_LOCK, { mode: 'exclusive', ifAvailable: true }, async lock => {
        if (!lock || state.phase === 'closed') return backupFail('restore_profile_busy');
        ready(); await held;
      }); });
      void lockTerminal.catch(refuse); await run(() => granted);
      await run(() => (this.storage as ChromeLocalStorage).assertEmpty());
      const inventory = await run(() => indexedDB.databases());
      if (!Array.isArray(inventory) || inventory.length !== 0 || Reflect.ownKeys(inventory).length !== 1) return backupFail('restore_database_unknown_or_occupied');
      for (const storage of [globalThis.localStorage, globalThis.sessionStorage]) {
        if (!storage || !Number.isSafeInteger(storage.length) || storage.length !== 0) return backupFail('restore_origin_storage_unknown_or_occupied');
      }
      await run(() => this.storage.set(RESTORE_MARKER, { schema: 1, state: 'quarantined', archiveDigest32: diskDigest32, encryptedKeystoreDigest32: header.encryptedKeystoreDigest32 }));
      const prior = await run(() => this.storage.readPresence!(KEYSTORE_KEY)); if (prior.present) return backupFail('restore_keystore_occupied');
      await run(() => this.storage.set(KEYSTORE_KEY, JSON.parse(header.encryptedKeystoreJson)));
      const back = await run(() => this.storage.readPresence!(KEYSTORE_KEY));
      if (!back.present || backupEncryptedKeystore(back.value) !== header.encryptedKeystoreJson) return backupFail('restore_header_readback');
      // Delayed self-notification may conservatively revoke. No notification is ignored.
      const acquiredDetach = this.storage.subscribe(key => { if (key === KEYSTORE_KEY) abort(); });
      if (typeof acquiredDetach !== 'function') return backupFail('restore_observer');
      if (state.phase === 'closed') { try { acquiredDetach(); } catch (error) { recordRetirement(error); } } else detach = acquiredDetach;
      state.current(); state.phase = 'staged'; return target;
    } catch (error) {
      pending.delete(setupTerminal); finishSetup();
      try { await state.close(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Native restore staging or retirement failed.'); }
      throw error;
    } finally { pending.delete(setupTerminal); finishSetup(); }
  }
  static assertNativeSettlementRestoreTarget(owner: WalletKeystore, wallet: UnlockedWallet, target: NativeSettlementRestoreTarget, digest: string): void {
    const state = nativeRestoreTargets.get(target);
    if (!state || state.owner !== owner || state.wallet !== wallet || state.phase !== 'bound' || state.archiveDigest !== digest) return backupFail('restore_target_identity');
    state.current();
  }
  /** One private named-delegation nonce, not a caller label or a write permit. */
  static consumeNativeSettlementRestoreCapture(owner: WalletKeystore, wallet: UnlockedWallet, target: NativeSettlementRestoreTarget, digest: string, token: object): void {
    WalletKeystore.assertNativeSettlementRestoreTarget(owner, wallet, target, digest);
    const state = nativeRestoreTargets.get(target)!;
    if (!state.prepareUsed || state.captureToken !== token) return backupFail('restore_capture_identity');
    delete state.captureToken;
  }
  static assertNativeSettlementRestoreStorage(target: NativeSettlementRestoreTarget, storage: PlatformStorage): void {
    const state = nativeRestoreTargets.get(target); if (!state || state.storage !== storage || state.phase !== 'bound') return backupFail('restore_storage_identity'); state.current();
  }
  /** Revocation only, fixed restore target, never a wallet or signing capability. */
  static nativeSettlementRestoreSignal(target: NativeSettlementRestoreTarget): AbortSignal {
    const state = nativeRestoreTargets.get(target); if (!state || state.phase !== 'bound') return backupFail('restore_target_identity'); state.current(); return state.controller.signal;
  }
  static trackNativeSettlementRestoreTarget(owner: WalletKeystore, target: NativeSettlementRestoreTarget, terminal: Promise<unknown>): void {
    const state = nativeRestoreTargets.get(target); if (!state || state.owner !== owner || state.phase !== 'bound') return backupFail('restore_target_identity');
    state.current(); state.pending.add(terminal); void terminal.then(() => state.pending.delete(terminal), () => state.pending.delete(terminal));
  }
  async prepareNativeSettlementRestore(wallet: UnlockedWallet, target: NativeSettlementRestoreTarget, expected: NativeSettlementRestoreExpected): Promise<NativeSettlementRestoreRef> {
    const state = nativeRestoreTargets.get(target);
    if (!state || state.owner !== this) return backupFail('restore_target_identity');
    WalletKeystore.assertNativeSettlementRestoreTarget(this, wallet, target, state.archiveDigest);
    if (state.prepareUsed) return backupFail('restore_prepare_repeated');
    state.prepareUsed = true;
    const token = Object.freeze({}); state.captureToken = token;
    const job = Promise.resolve().then(() => captureNativeSettlementRestore(this, wallet, target, state.archive, expected, token));
    state.pending.add(job);
    try { return await job; }
    catch (error) {
      state.pending.delete(job);
      try { await state.close(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Native restore authentication or retirement failed.'); }
      throw error;
    } finally { state.pending.delete(job); }
  }
  /** V2 import remains quarantined pending historical verification of every case. */
  async prepareNativeSettlementMultiRestore(wallet:UnlockedWallet,target:NativeSettlementRestoreTarget,expected:NativeSettlementRestoreExpected):Promise<NativeSettlementRestoreRef> {
    return this.prepareMultiRestoreVersion(wallet,target,expected,false);
  }
  async prepareCreatedArchiveRehearsal(wallet:UnlockedWallet,target:NativeSettlementRestoreTarget,expected:NativeSettlementRestoreExpected) {
    return this.prepareMultiRestoreVersion(wallet,target,expected,true);
  }
  private async prepareMultiRestoreVersion(wallet:UnlockedWallet,target:NativeSettlementRestoreTarget,
    expected:NativeSettlementRestoreExpected,createdRehearsal:boolean):Promise<NativeSettlementRestoreRef> {
    const state=nativeRestoreTargets.get(target);
    if(!state||state.owner!==this)return backupFail('restore_target_identity');
    WalletKeystore.assertNativeSettlementRestoreTarget(this,wallet,target,state.archiveDigest);
    if(state.prepareUsed)return backupFail('restore_prepare_repeated');
    state.prepareUsed=true;const token=Object.freeze({});state.captureToken=token;
    const job=Promise.resolve().then(()=>captureNativeSettlementMultiRestore(this,wallet,target,state.archive,expected,token,createdRehearsal));
    state.pending.add(job);
    try{return await job;}catch(error){state.pending.delete(job);
      try{await state.close();}catch(cleanup){throw new AggregateError([error,cleanup],'Native restore authentication or retirement failed.');}
      throw error;
    }finally{state.pending.delete(job);}
  }
  async completeNativeSettlementRestoreTarget(target: NativeSettlementRestoreTarget, ref: NativeSettlementRestoreRef): Promise<void> {
    const state = nativeRestoreTargets.get(target); if (!state || state.owner !== this) return backupFail('restore_target_identity'); state.current();
    const value = nativeRestoreCompletion(ref, this, target);
    const prior = await this.storage.readPresence!(BACKEND_CONFIG_KEY); state.current(); if (prior.present) return backupFail('restore_backend_occupied');
    const expected = { url: value.backendUrl, apiStyle: value.apiStyle, chosenAt: Date.now() };
    await this.storage.set(BACKEND_CONFIG_KEY, expected); state.current();
    const back = await this.storage.readPresence!(BACKEND_CONFIG_KEY); state.current();
    if (!back.present || !sameNativeBackupStorageRecord(back.value, expected)) return backupFail('restore_backend_readback');
    await this.storage.set(RESTORE_MARKER, { schema: 1, state: 'imported-awaiting-historical-verification', archiveDigest32: state.archiveDigest, caseId: value.caseId }); state.current();
    const marker = await this.storage.readPresence!(RESTORE_MARKER); state.current();
    if (!marker.present || !sameNativeBackupStorageRecord(marker.value, { schema: 1, state: 'imported-awaiting-historical-verification', archiveDigest32: state.archiveDigest, caseId: value.caseId })) return backupFail('restore_marker_readback');
  }
  async closeNativeSettlementRestoreAfterImport(target: NativeSettlementRestoreTarget, ref: NativeSettlementRestoreRef): Promise<void> {
    const state = nativeRestoreTargets.get(target); if (!state || state.owner !== this) return backupFail('restore_target_identity');
    assertNativeRestoreImported(ref, this, target); state.current();
    await state.close(true); state.expose();
  }
  closeNativeSettlementRestoreTarget(target: NativeSettlementRestoreTarget): Promise<void> {
    const state = nativeRestoreTargets.get(target); if (!state || state.owner !== this) return Promise.reject(new NativeSettlementBackupRefusal('restore_target_identity'));
    return state.close();
  }

  /** New read-only lifetime over a previously imported quarantine. Never an R0 import ref. */
  captureNativeSettlementRestart(wallet:UnlockedWallet,input:Uint8Array,diskDigest32:string,
    expectedInput:NativeSettlementRestoreExpected,signal:AbortSignal):Promise<NativeSettlementRestartRef> {
    return this.captureNativeSettlementRestartVersion(wallet,input,diskDigest32,expectedInput,signal,false);
  }
  captureNativeSettlementMultiRestart(wallet:UnlockedWallet,input:Uint8Array,diskDigest32:string,
    expectedInput:NativeSettlementRestoreExpected,signal:AbortSignal):Promise<NativeSettlementRestartRef> {
    return this.captureNativeSettlementRestartVersion(wallet,input,diskDigest32,expectedInput,signal,true);
  }
  async reopenCreatedArchiveRehearsal(wallet:UnlockedWallet,archive:Uint8Array,diskDigest32:string,
    expected:NativeSettlementRestoreExpected,signal:AbortSignal) {
    const ref=await this.captureNativeSettlementRestartVersion(wallet,archive,diskDigest32,expected,signal,'created-rehearsal');
    return finishCreatedArchiveRehearsal(ref,this,wallet);
  }
  captureCreatedArchiveContinuityRestart(wallet:UnlockedWallet,archive:Uint8Array,diskDigest32:string,
    expected:NativeSettlementRestoreExpected,signal:AbortSignal,challenge:CreatedColdChallenge):Promise<NativeSettlementRestartRef> {
    const request=readCreatedColdChallenge(challenge);
    if(request.file32!==diskDigest32)return backupFail('created_challenge');
    return this.captureNativeSettlementRestartVersion(wallet,archive,diskDigest32,expected,signal,'created-rehearsal',request);
  }
  private async captureNativeSettlementRestartVersion(wallet: UnlockedWallet, input: Uint8Array, diskDigest32: string,
    expectedInput: NativeSettlementRestoreExpected, signal: AbortSignal,multi:boolean|'created-rehearsal',challenge?:CreatedColdChallenge): Promise<NativeSettlementRestartRef> {
    this.assertUnlockedWallet(wallet);
    if (this.nativeRestartActive || Object.getPrototypeOf(this.storage) !== ChromeLocalStorage.prototype
      || !(wallet.seed instanceof Uint8Array) || wallet.seed.length !== 64 || bytesToHex(sha256(sha256(wallet.seed))) !== wallet.fingerprint
      || !(signal instanceof AbortSignal) || signal.aborted || !(input instanceof Uint8Array) || input.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES
      || typeof diskDigest32 !== 'string' || !/^[0-9a-f]{64}$/.test(diskDigest32)) return backupFail('restart_admission');
    const expected = nativeSettlementRestartExpected(expectedInput), archive = new Uint8Array(input);
    if (bytesToHex(sha256(archive)) !== diskDigest32) { archive.fill(0); return backupFail('restart_archive_digest'); }
    let decoded: ReturnType<typeof decodeNativeBackup>;
    try { decoded = decodeNativeBackup(archive); } catch (error) { archive.fill(0); throw error; }
    if (decoded.header.fingerprint !== wallet.fingerprint) { archive.fill(0); return backupFail('restart_wallet_identity'); }
    const headerJson = decoded.header.encryptedKeystoreJson, generation = this.lockGeneration, resources = this.captureSessionSignal(wallet);
    const originalExpiry = wallet.sessionExpiresAtMs, startWall = Date.now(), startMono = performance.now();
    const apiEpoch = api.getBackendGeneration(), url = api.getBaseUrl(), style = api.getWalletApiStyle();
    let lastWall = startWall, lastMono = startMono, backendJson: string | undefined;
    let closing: Promise<void> | undefined, externalRevoked = false, completedClose = false, timer: ReturnType<typeof setTimeout> | undefined;
    let walletAttached = false, inputAttached = false, detach: (() => void) | undefined, detachApi: (() => void) | undefined;
    let release: (() => void) | undefined, lockTerminal: Promise<unknown> | undefined;
    let finishSetup!: () => void; const setup = new Promise<void>(resolve => { finishSetup = resolve; });
    const pending = new Set<Promise<unknown>>([setup]), failures: unknown[] = [];
    const lease: NativeSettlementRestartLease = Object.freeze({ type: 'native-settlement-restart-lease' });
    const observe = () => {
      try {
      const now = Date.now(), mono = performance.now();
      this.assertUnlockedWallet(wallet);
      if (externalRevoked || failures.length || signal.aborted || resources.aborted || this.cached !== wallet || this.lockGeneration !== generation
        || this.sessionResources.signal !== resources || api.getBackendGeneration() !== apiEpoch || api.getBaseUrl() !== url || api.getWalletApiStyle() !== style
        || url !== expected.backendUrl || style !== expected.apiStyle || !Number.isSafeInteger(startWall) || startWall < 0 || !Number.isSafeInteger(now) || now < lastWall
        || now - startWall >= RESTORE_LIFETIME_MS || !Number.isFinite(startMono) || startMono < 0 || !Number.isFinite(mono) || mono < lastMono
        || mono - startMono >= RESTORE_LIFETIME_MS || (originalExpiry !== undefined && (!Number.isSafeInteger(originalExpiry) || now >= originalExpiry || mono - startMono >= originalExpiry - startWall)))
        return backupFail('restart_revoked');
      lastWall = now; lastMono = mono;
      } catch (error) {
        externalRevoked = true;
        // Retirement owns pending work; observation must never await its own drain.
        void state.close().catch(() => {});
        throw error;
      }
    };
    const plainFields = (raw: unknown, keys: readonly string[]) => {
      if (!raw || typeof raw !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) return backupFail('restart_local_schema');
      const fields = Object.getOwnPropertyDescriptors(raw);
      if (Reflect.ownKeys(raw).length !== keys.length || keys.some(key => !fields[key] || !('value' in fields[key]!))) return backupFail('restart_local_schema');
      return Object.fromEntries(keys.map(key => [key, fields[key]!.value]));
    };
    const state: RestartLeaseState = { owner: this, storage: this.storage, wallet, archive, archiveDigest: diskDigest32,
      controller: new AbortController(), pending, closed: false,
      current: () => { if (state.closed) return backupFail('restart_closed'); observe(); },
      expose: () => { observe(); if (!completedClose || !state.closed) return backupFail('restart_not_completed'); },
      readLocal: async () => {
        state.current();
        if (typeof this.storage.readPresence !== 'function') return backupFail('restart_presence');
        const header = await this.storage.readPresence(KEYSTORE_KEY); state.current();
        if (!header.present || backupEncryptedKeystore(header.value) !== headerJson) return backupFail('restart_header');
        const markerRaw = await this.storage.readPresence(RESTORE_MARKER); state.current();
        if (!markerRaw.present) return backupFail('restart_marker_missing');
        const marker = plainFields(markerRaw.value, ['schema', 'state', 'archiveDigest32', 'caseId']);
        if (marker.schema !== 1 || marker.state !== 'imported-awaiting-historical-verification' || marker.archiveDigest32 !== diskDigest32 || marker.caseId !== expected.caseId) return backupFail('restart_marker');
        const backendRaw = await this.storage.readPresence(BACKEND_CONFIG_KEY); state.current();
        if (!backendRaw.present) return backupFail('restart_backend_missing');
        const backend = plainFields(backendRaw.value, ['url', 'apiStyle', 'chosenAt']);
        if (backend.url !== expected.backendUrl || backend.apiStyle !== expected.apiStyle || !Number.isSafeInteger(backend.chosenAt) || (backend.chosenAt as number) < 0) return backupFail('restart_backend');
        const currentJson = canonicalJson(backend);
        if (backendJson !== undefined && backendJson !== currentJson) return backupFail('restart_backend_changed');
        backendJson = currentJson;
      },
      close: (completed = false) => {
        if (!completed) externalRevoked = true;
        if (closing) return closing;
        let yes!: () => void, no!: (error: unknown) => void;
        closing = new Promise<void>((resolve, reject) => { yes = resolve; no = reject; });
        state.closed = true; completedClose = completed;
        const oldDetach = detach, oldApi = detachApi, inputWasAttached = inputAttached, walletWasAttached = walletAttached;
        detach = undefined; detachApi = undefined; inputAttached = false; walletAttached = false;
        for (const work of [() => state.controller.abort(), () => { if (timer) clearTimeout(timer); },
          () => { if (inputWasAttached) signal.removeEventListener('abort', abort); }, () => { if (walletWasAttached) resources.removeEventListener('abort', abort); },
          () => oldDetach?.(), () => oldApi?.()]) { try { work(); } catch (error) { failures.push(error); } }
        void (async () => {
          await Promise.allSettled([...pending]);
          try { release?.(); } catch (error) { failures.push(error); }
          const locks = await Promise.allSettled(lockTerminal ? [lockTerminal] : []);
          for (const lock of locks) if (lock.status === 'rejected') failures.push(lock.reason);
          try { archive.fill(0); } catch (error) { failures.push(error); }
          this.nativeRestartActive = false;
          if (failures.length) throw new AggregateError(failures, 'Native settlement restart retirement failed.');
        })().then(yes, no);
        return closing;
      } };
    const abort = () => { void state.close().catch(() => {}); };
    nativeRestartLeases.set(lease, state); this.nativeRestartActive = true;
    const run = async <T>(work: () => Promise<T>): Promise<T> => {
      const task = Promise.resolve().then(() => { state.current(); return work(); }); pending.add(task);
      try { const result = await task; state.current(); return result; } finally { pending.delete(task); }
    };
    try {
      timer = setTimeout(abort, RESTORE_LIFETIME_MS);
      inputAttached = true;
      try { signal.addEventListener('abort', abort, { once: true }); }
      finally { if (state.closed) { try { signal.removeEventListener('abort', abort); } catch (error) { failures.push(error); } } }
      walletAttached = true;
      try { resources.addEventListener('abort', abort, { once: true }); }
      finally { if (state.closed) { try { resources.removeEventListener('abort', abort); } catch (error) { failures.push(error); } } }
      state.current();
      const acquired = this.storage.subscribe(abort);
      if (typeof acquired !== 'function') return backupFail('restart_observer');
      if (state.closed) { try { acquired(); } catch (error) { failures.push(error); } } else detach = acquired;
      state.current();
      const acquiredApi = api.subscribeBackendChanges(abort);
      if (typeof acquiredApi !== 'function') return backupFail('restart_observer');
      if (state.closed) { try { acquiredApi(); } catch (error) { failures.push(error); } } else detachApi = acquiredApi;
      state.current();
      if (!globalThis.navigator?.locks) return backupFail('restart_locks');
      let ready!: () => void, refuse!: (error: unknown) => void;
      const granted = new Promise<void>((yes, no) => { ready = yes; refuse = no; }), held = new Promise<void>(resolve => { release = resolve; });
      lockTerminal = Promise.resolve().then(() => { state.current(); return navigator.locks.request(WALLET_SPEND_PROFILE_LOCK, { mode: 'exclusive', ifAvailable: true }, async lock => {
        if (!lock || state.closed) return backupFail('restart_profile_busy'); ready(); await held;
      }); });
      void lockTerminal.catch(refuse); await run(() => granted);
      await run(state.readLocal);
      const nonce = Object.freeze({}); state.nonce = nonce;
      const ref = await run(() => multi==='created-rehearsal'?authenticateCreatedArchiveRestart(this,wallet,lease,archive,expected,nonce,challenge):
        (multi?authenticateNativeSettlementMultiRestart:authenticateNativeSettlementRestart)(this,wallet,lease,archive,expected,nonce));
      state.current(); return ref;
    } catch (error) {
      pending.delete(setup); finishSetup();
      try { await state.close(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Native settlement restart capture or retirement failed.'); }
      throw error;
    } finally { pending.delete(setup); finishSetup(); }
  }
  static assertNativeSettlementRestartLease(owner: WalletKeystore, wallet: UnlockedWallet, lease: NativeSettlementRestartLease, digest: string): void {
    const state = nativeRestartLeases.get(lease);
    if (!state || state.owner !== owner || state.wallet !== wallet || state.archiveDigest !== digest) return backupFail('restart_lease_identity'); state.current();
  }
  static consumeNativeSettlementRestartCapture(owner: WalletKeystore, wallet: UnlockedWallet, lease: NativeSettlementRestartLease, digest: string, nonce: object): void {
    WalletKeystore.assertNativeSettlementRestartLease(owner, wallet, lease, digest);
    const state = nativeRestartLeases.get(lease)!; if (state.nonce !== nonce) return backupFail('restart_capture_identity'); delete state.nonce;
  }
  static assertNativeSettlementRestartStorage(lease: NativeSettlementRestartLease, storage: PlatformStorage): void {
    const state = nativeRestartLeases.get(lease); if (!state || state.storage !== storage) return backupFail('restart_storage_identity'); state.current();
  }
  static nativeSettlementRestartSignal(lease: NativeSettlementRestartLease): AbortSignal {
    const state = nativeRestartLeases.get(lease); if (!state) return backupFail('restart_lease_identity'); state.current(); return state.controller.signal;
  }
  static trackNativeSettlementRestartLease(owner: WalletKeystore, lease: NativeSettlementRestartLease, task: Promise<unknown>): void {
    const state = nativeRestartLeases.get(lease); if (!state || state.owner !== owner) return backupFail('restart_lease_identity'); state.current();
    state.pending.add(task); void task.then(() => state.pending.delete(task), () => state.pending.delete(task));
  }
  async verifyNativeSettlementRestartLocal(lease: NativeSettlementRestartLease): Promise<void> {
    const state = nativeRestartLeases.get(lease); if (!state || state.owner !== this) return backupFail('restart_lease_identity'); await state.readLocal(); state.current();
  }
  async completeNativeSettlementRestartLease(lease: NativeSettlementRestartLease, ref: NativeSettlementRestartRef): Promise<void> {
    const state = nativeRestartLeases.get(lease); if (!state || state.owner !== this) return backupFail('restart_lease_identity');
    assertNativeSettlementRestartCompleted(ref, this, lease); state.current(); await state.close(true); state.expose();
  }
  closeNativeSettlementRestartLease(lease: NativeSettlementRestartLease): Promise<void> {
    const state = nativeRestartLeases.get(lease); if (!state || state.owner !== this) return Promise.reject(new NativeSettlementBackupRefusal('restart_lease_identity')); return state.close();
  }

  /** Separate fixed backup purpose, full actual seed custody only, with immutable two-clock TTL. */
  async captureNativeSettlementBackupCodec(wallet: UnlockedWallet): Promise<NativeSettlementBackupCodec> {
    this.assertUnlockedWallet(wallet);
    const fingerprint = wallet.fingerprint, generation = this.lockGeneration, signal = this.captureSessionSignal(wallet);
    const expiry = wallet.sessionExpiresAtMs, initialWall = Date.now(), initialMono = performance.now();
    let lastWall = -1, lastMono = -1, closed = false, retired = false, retirementFailed = false;
    let abortAttached = false, unsubscribe: (() => void) | undefined;
    const close = () => {
      closed = true;
      const detach = unsubscribe, attached = abortAttached;
      unsubscribe = undefined; abortAttached = false;
      if (!retired) {
        retired = true;
        try { if (attached) signal.removeEventListener('abort', stop); } catch { retirementFailed = true; }
        try { detach?.(); } catch { retirementFailed = true; }
      }
      if (retirementFailed) return backupFail('retirement');
    };
    const stop = () => { try { close(); } catch { /* Retained retirement failure is exposed by close/assertCurrent. */ } };
    const check = () => {
      if (retirementFailed) return backupFail('retirement');
      this.assertUnlockedWallet(wallet);
      const now = Date.now(), mono = performance.now();
      if (closed || signal.aborted || this.sessionResources.signal !== signal || this.lockGeneration !== generation
        || wallet.fingerprint !== fingerprint || !(wallet.seed instanceof Uint8Array) || wallet.seed.length !== 64
        || bytesToHex(sha256(sha256(wallet.seed))) !== fingerprint || !Number.isSafeInteger(initialWall)
        || !Number.isFinite(initialMono) || !Number.isSafeInteger(now) || now < 0 || now < lastWall
        || !Number.isFinite(mono) || mono < 0 || mono < lastMono
        || (expiry !== undefined && (!Number.isSafeInteger(expiry) || now >= expiry || mono - initialMono >= expiry - initialWall)))
        return backupFail('wallet_changed');
      lastWall = now; lastMono = mono;
    };
    try {
      check(); abortAttached = true;
      signal.addEventListener('abort', stop, { once: true });
      const acquired = this.storage.subscribe(key => { if (key === KEYSTORE_KEY) stop(); });
      if (typeof acquired !== 'function') { retirementFailed = true; return backupFail('retirement'); }
      if (closed) {
        // A synchronous subscription callback can retire before its detach handle is returned.
        try { acquired(); } catch { retirementFailed = true; }
        if (retirementFailed) return backupFail('retirement');
        return backupFail('wallet_changed');
      }
      unsubscribe = acquired; check();
      if (typeof this.storage.readPresence !== 'function') return backupFail('keystore_presence');
      const presence = await this.storage.readPresence(KEYSTORE_KEY); check();
      if (!presence.present) return backupFail('keystore_missing');
      if (!Object.hasOwn(presence, 'value') || presence.value === undefined) return backupFail('keystore_undefined');
      const encryptedKeystoreJson = backupEncryptedKeystore(presence.value);
      if ((presence.value as EncryptedKeystore).fingerprint !== fingerprint) return backupFail('wallet_identity');
      const ltc = await this.captureUtxoLedgerCodec(wallet,'ltc'); check();
      const btc = await this.captureUtxoLedgerCodec(wallet,'btc'); check();
      const ledgerFor = (bundle:NativeSettlementBackupBundle|NativeSettlementMultiBackupBundle) => nativePairFromAlgorithm(bundle.source.algorithmId,'leader-settlement').utxoAsset==='ltc'?ltc:btc;
      const catalog = await this.captureNativeRecoveryCatalogCodec(wallet); check();
      const settlement = await this.captureSettlementCodec(wallet); check();
      const inspectMulti=(bundle:NativeSettlementMultiBackupBundle)=>bundle.schema===4
        ?inspectNativeSettlementBackupBundleV4(bundle,{ltc,btc},catalog,settlement):bundle.schema===3
        ?inspectNativeSettlementBackupBundleV3(bundle,{ltc,btc},catalog,settlement)
        :inspectNativeSettlementBackupBundleV2(bundle,ledgerFor(bundle),catalog,settlement);
      const decodeMulti=(bytes:Uint8Array):NativeSettlementMultiBackupBundle=>{
        let schema:unknown;try{schema=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)).schema;}catch{return backupFail('encoding');}
        return schema===4?decodeBackupBodyV4(bytes):schema===3?decodeBackupBodyV3(bytes):decodeBackupBodyV2(bytes);
      };
      const use = <T>(operation: (key: Uint8Array) => T): T => {
        check();
        const app = deriveAppEncryptionKey(requireNostrKeySource(wallet), '\0Smirk/internal/native-settlement-backup/v1', 'BasicSwap/LTC-WOW/mainnet/leader');
        let key: Uint8Array | undefined;
        try {
          key = hkdf(sha256, app.privateKey, hexToBytes(fingerprint),
            new TextEncoder().encode('Smirk/wallet/BasicSwap/LTC-WOW/mainnet/settlement-backup-key/v1\0'), 32);
          const result = operation(key); check(); return result;
        } finally { key?.fill(0); app.privateKey.fill(0); }
      };
      const codec: NativeSettlementBackupCodec = Object.freeze({ fingerprint, signal, assertCurrent: check, close,
        seal: (input: NativeSettlementBackupBundle) => {
          check();
          const body = encodeBackupBody(input);
          try {
            const bundle = decodeBackupBody(body);
            if (bundle.fingerprint !== fingerprint) return backupFail('wallet_identity');
            authenticateNativeBackupBundle(bundle, ledgerFor(bundle), catalog, settlement); check();
            // Header always comes from the actual captured encrypted wallet record, never caller data.
            const header = backupHeader(fingerprint, encryptedKeystoreJson, body.length + 40,nativeSettlementBackupDirection(bundle)), aad = backupAad(header);
            if (12 + aad.length + header.ciphertextBytes > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return backupFail('capacity');
            return use(key => encodeNativeBackup(header, encryptWithAad(body, key, aad)));
          } finally { body.fill(0); }
        },
        identifyVersion: (archive:Uint8Array) => {
          check();const {header,ciphertext}=decodeNativeBackup(archive);
          if(header.fingerprint!==fingerprint)return backupFail('wallet_identity');
          return use(key=>{
            let bytes:Uint8Array;
            try{bytes=decryptWithAad(ciphertext,key,backupAad(header));}catch{return backupFail('authentication');}
            try{
              let raw:unknown;try{raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{return backupFail('encoding');}
              const version=raw&&typeof raw==='object'&&!Array.isArray(raw)?(raw as {schema?:unknown}).schema:undefined;
              if(version===1){const bundle=decodeBackupBody(bytes);if(bundle.fingerprint!==fingerprint)return backupFail('wallet_identity');
                authenticateNativeBackupBundle(bundle,ledgerFor(bundle),catalog,settlement);if(header.direction!==nativeSettlementBackupDirection(bundle))return backupFail('direction');check();return 1 as const;}
              if(version===2){const bundle=decodeBackupBodyV2(bytes);if(bundle.fingerprint!==fingerprint)return backupFail('wallet_identity');
                inspectNativeSettlementBackupBundleV2(bundle,ledgerFor(bundle),catalog,settlement);if(header.direction!==nativeSettlementBackupDirection(bundle))return backupFail('direction');check();return 2 as const;}
              if(version===3){const bundle=decodeBackupBodyV3(bytes);if(bundle.fingerprint!==fingerprint)return backupFail('wallet_identity');
                inspectMulti(bundle);if(header.direction!==nativeSettlementBackupDirection(bundle))return backupFail('direction');check();return 3 as const;}
              if(version===4){const bundle=decodeBackupBodyV4(bytes);if(bundle.fingerprint!==fingerprint)return backupFail('wallet_identity');
                inspectMulti(bundle);if(header.direction!==nativeSettlementBackupDirection(bundle))return backupFail('direction');check();return 4 as const;}
              return backupFail('schema');
            }finally{bytes.fill(0);}
          });
        },
        inspectMulti: (bundle:NativeSettlementMultiBackupBundle) => {check();const result=inspectMulti(bundle);check();return result;},
        inspectCreatedReadyRows:(bundle:NativeSettlementCreatedArchive)=>{
          check();const rows=inspectNativeSettlementCreatedArchive(bundle,{ltc,btc},catalog,settlement);check();return rows;
        },
        attestCompletedCreatedRestart:(ref:NativeSettlementRestartRef)=>{
          check();const challenge=consumeCompletedCreatedChallenge(ref,wallet);
          return use(key=>{const tag=createdColdTag(key,challenge);try{return bytesToHex(tag);}finally{tag.fill(0);}});
        },
        verifyCompletedCreatedRestart:(challenge:CreatedColdChallenge,tag:string)=>{
          check();use(key=>verifyCreatedColdTag(key,challenge,tag));
        },
        openPreservedCreatedFile:async(archive:Uint8Array)=>{
          check();
          const {assertCreatedArchiveSelection,verifyArchivedCreatedChild}=await import('./swaps/basicswap/protocol-bridge-host');
          assertCreatedArchiveSelection();check();
          const {readCreatedArchiveOperation,validateLtcLedgerEnvelope}=await import('./payments/utxo-spend-ledger');
          check();
          const bundle=use(key=>openNativeCreatedArchiveFile(archive,fingerprint,key,{ltc,btc},catalog,settlement));
          const entry=bundle.ledgers.find(row=>row.asset==='ltc');
          if(!entry||entry.inventory.namespace32!==ltc.namespace)return backupFail('ledger_asset');
          const ledger=ltc.open(validateLtcLedgerEnvelope(decodeSpendLedgerBackup(entry.inventory.ledger),ltc.namespace));
          const saved=bundle.preserved;
          const association=readCreatedArchiveOperation(ledger,saved.operation32,saved.planDigest32,validateSettlementDescriptor(bundle.selected.descriptorJson).backendIdentity32);
          const ciphertext=hexToBytes(saved.child.record.ciphertextHex);
          try{await verifyArchivedCreatedChild(wallet,association,ciphertext,check);check();return bundle;}
          finally{ciphertext.fill(0);}
        },
        preserveCreatedArchive:async(input:NativeSettlementCreatedArchive)=>{
          check();
          const {withNativeCreatedArchiveSource}=await import('./swaps/basicswap/protocol-bridge-host');check();
          return withNativeCreatedArchiveSource(wallet,input,signal,check,
            bundle=>use(key=>roundTripNativeCreatedArchiveFile(bundle,fingerprint,encryptedKeystoreJson,key,{ltc,btc},catalog,settlement)));
        },
        sealMulti: (input:NativeSettlementMultiBackupBundle) => {
          check();const body=input.schema===4?encodeBackupBodyV4(input):input.schema===3?encodeBackupBodyV3(input):encodeBackupBodyV2(input);
          try {
            const bundle=decodeMulti(body);
            if(bundle.fingerprint!==fingerprint)return backupFail('wallet_identity');
            inspectMulti(bundle);check();
            const header=backupHeader(fingerprint,encryptedKeystoreJson,body.length+40,nativeSettlementBackupDirection(bundle)),aad=backupAad(header);
            if(12+aad.length+header.ciphertextBytes>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)return backupFail('capacity');
            return use(key=>encodeNativeBackup(header,encryptWithAad(body,key,aad)));
          } finally {body.fill(0);}
        },
        openMulti: (archive:Uint8Array) => {
          check();const {header,ciphertext}=decodeNativeBackup(archive);
          if(header.fingerprint!==fingerprint)return backupFail('wallet_identity');
          return use(key=>{
            let bytes:Uint8Array;
            try{bytes=decryptWithAad(ciphertext,key,backupAad(header));}catch{return backupFail('authentication');}
            try{
              const bundle=decodeMulti(bytes);
              if(bundle.fingerprint!==fingerprint)return backupFail('wallet_identity');
              inspectMulti(bundle);
              if(header.direction!==nativeSettlementBackupDirection(bundle))return backupFail('direction');
              check();return bundle;
            }finally{bytes.fill(0);}
          });
        },
        open: (archive: Uint8Array) => {
          check();
          const { header, ciphertext } = decodeNativeBackup(archive);
          if (header.fingerprint !== fingerprint) return backupFail('wallet_identity');
          return use(key => {
            let bytes: Uint8Array;
            try { bytes = decryptWithAad(ciphertext, key, backupAad(header)); }
            catch { return backupFail('authentication'); }
            try {
              const bundle = decodeBackupBody(bytes);
              if (bundle.fingerprint !== fingerprint) return backupFail('wallet_identity');
              authenticateNativeBackupBundle(bundle, ledgerFor(bundle), catalog, settlement);
              if(header.direction!==nativeSettlementBackupDirection(bundle))return backupFail('direction');
              check(); return bundle;
            } finally { bytes.fill(0); }
          });
        },
      });
      nativeSettlementBackupCodecs.set(codec, { wallet, assertCurrent: check });
      return codec;
    } catch (error) {
      try { close(); } catch { return backupFail('retirement'); }
      if (error instanceof NativeSettlementBackupRefusal) throw error;
      return backupFail('capture');
    }
  }

  /** Actual wallet codec identity only. This does not establish a saved backup or funding admission. */
  static assertNativeSettlementBackupCodec(codec: NativeSettlementBackupCodec, wallet: UnlockedWallet): void {
    const actual = nativeSettlementBackupCodecs.get(codec);
    if (!actual || actual.wallet !== wallet) return backupFail('wallet_identity');
    actual.assertCurrent();
  }

  /** Separate fixed backup purpose, full actual seed custody only, with immutable two-clock TTL. */
  async captureNativeFollowerBackupCodec(wallet: UnlockedWallet): Promise<NativeFollowerBackupCodec> {
    this.assertUnlockedWallet(wallet);
    const fingerprint = wallet.fingerprint, generation = this.lockGeneration, signal = this.captureSessionSignal(wallet);
    const expiry = wallet.sessionExpiresAtMs, initialWall = Date.now(), initialMono = performance.now();
    let lastWall = initialWall, lastMono = initialMono, closed = false, retired = false, retirementFailed = false;
    let abortAttached = false, unsubscribe: (() => void) | undefined;
    const close = () => {
      closed = true;
      const detach = unsubscribe, attached = abortAttached;
      unsubscribe = undefined; abortAttached = false;
      if (!retired) {
        retired = true;
        try { if (attached) signal.removeEventListener('abort', stop); } catch { retirementFailed = true; }
        try { detach?.(); } catch { retirementFailed = true; }
      }
      if (retirementFailed) return followerBackupFail('retirement');
    };
    const stop = () => { try { close(); } catch { /* Retained retirement failure is exposed by close/assertCurrent. */ } };
    const check = () => {
      if (retirementFailed) return followerBackupFail('retirement');
      try { this.assertUnlockedWallet(wallet); } catch { stop(); return followerBackupFail('wallet_changed'); }
      const now = Date.now(), mono = performance.now();
      if (closed || signal.aborted || this.sessionResources.signal !== signal || this.lockGeneration !== generation
        || wallet.fingerprint !== fingerprint || !(wallet.seed instanceof Uint8Array) || wallet.seed.length !== 64
        || bytesToHex(sha256(sha256(wallet.seed))) !== fingerprint || !Number.isSafeInteger(initialWall)
        || !Number.isFinite(initialMono) || !Number.isSafeInteger(now) || now < 0 || now < lastWall
        || !Number.isFinite(mono) || mono < 0 || mono < lastMono
        || (expiry !== undefined && (!Number.isSafeInteger(expiry) || now >= expiry || mono - initialMono >= expiry - initialWall)))
        { stop(); return followerBackupFail('wallet_changed'); }
      lastWall = now; lastMono = mono;
    };
    try {
      check(); abortAttached = true;
      signal.addEventListener('abort', stop, { once: true });
      const acquired = this.storage.subscribe(key => { if (key === KEYSTORE_KEY) stop(); });
      if (typeof acquired !== 'function') { retirementFailed = true; return followerBackupFail('retirement'); }
      if (closed) {
        // A synchronous subscription callback can retire before its detach handle is returned.
        try { acquired(); } catch { retirementFailed = true; }
        if (retirementFailed) return followerBackupFail('retirement');
        return followerBackupFail('wallet_changed');
      }
      unsubscribe = acquired; check();
      if (typeof this.storage.readPresence !== 'function') return followerBackupFail('keystore_presence');
      const presence = await this.storage.readPresence(KEYSTORE_KEY); check();
      if (!presence.present) return followerBackupFail('keystore_missing');
      if (!Object.hasOwn(presence, 'value') || presence.value === undefined) return followerBackupFail('keystore_undefined');
      const encryptedKeystoreJson = backupEncryptedKeystore(presence.value);
      if ((presence.value as EncryptedKeystore).fingerprint !== fingerprint) return followerBackupFail('wallet_identity');
      const wow = await this.capturePrivacyLedgerCodec(wallet,'wow'); check();
      const xmr = await this.capturePrivacyLedgerCodec(wallet,'xmr'); check();
      const ledgerFor=(bundle:NativeFollowerBackupBundle)=>nativePairFromAlgorithm(bundle.source.algorithmId,'follower-recovery').privacyAsset==='wow'?wow:xmr;
      const use = <T>(operation: (key: Uint8Array) => T): T => {
        check();
        const app = deriveAppEncryptionKey(requireNostrKeySource(wallet), '\0Smirk/internal/native-follower-backup/v1', 'BasicSwap/LTC-WOW/mainnet/follower');
        let key: Uint8Array | undefined;
        try {
          key = hkdf(sha256, app.privateKey, hexToBytes(fingerprint),
            new TextEncoder().encode('Smirk/wallet/BasicSwap/LTC-WOW/mainnet/follower-backup-key/v1\0'), 32);
          const result = operation(key); check(); return result;
        } finally { key?.fill(0); app.privateKey.fill(0); }
      };
      const codec: NativeFollowerBackupCodec = Object.freeze({ fingerprint, generation, signal, assertCurrent: check, close,
        authenticate(bundle:NativeFollowerBackupBundle){check();authenticateNativeFollowerBackupBundle(bundle,ledgerFor(bundle));check();},
        seal: (input: NativeFollowerBackupBundle) => {
          check();
          const body = encodeNativeFollowerBackupBody(input);
          try {
            const bundle = decodeNativeFollowerBackupBody(body);
            if (bundle.fingerprint !== fingerprint) return followerBackupFail('wallet_identity');
            authenticateNativeFollowerBackupBundle(bundle, ledgerFor(bundle)); check();
            // Header always comes from the actual captured encrypted wallet record, never caller data.
            const header = nativeFollowerBackupHeader(fingerprint, encryptedKeystoreJson, body.length + 40, bundle.schema), aad = nativeFollowerBackupAad(header);
            if (12 + aad.length + header.ciphertextBytes > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return followerBackupFail('capacity');
            return use(key => encodeNativeFollowerBackup(header, encryptWithAad(body, key, aad)));
          } finally { body.fill(0); }
        },
        open: (archive: Uint8Array) => {
          check();
          const { header, ciphertext } = decodeNativeFollowerBackup(archive);
          if (header.fingerprint !== fingerprint) return followerBackupFail('wallet_identity');
          return use(key => {
            let bytes: Uint8Array;
            try { bytes = decryptWithAad(ciphertext, key, nativeFollowerBackupAad(header)); }
            catch { return followerBackupFail('authentication'); }
            try {
              const bundle = decodeNativeFollowerBackupBody(bytes);
              if (bundle.fingerprint !== fingerprint || bundle.schema !== header.schema) return followerBackupFail('wallet_identity');
              authenticateNativeFollowerBackupBundle(bundle, ledgerFor(bundle)); check(); return bundle;
            } finally { bytes.fill(0); }
          });
        },
      });
      nativeFollowerBackupCodecs.set(codec, { wallet, assertCurrent: check });
      return codec;
    } catch (error) {
      const primary = error instanceof NativeFollowerBackupRefusal ? error : new NativeFollowerBackupRefusal('capture');
      try { close(); } catch (cleanup) {
        throw new AggregateError([primary, cleanup instanceof NativeFollowerBackupRefusal ? cleanup : new NativeFollowerBackupRefusal('retirement')],
          'Follower archive capture and retirement failed.');
      }
      throw primary;
    }
  }

  /** Actual wallet codec identity only. This does not establish a saved backup or funding admission. */
  static assertNativeFollowerBackupCodec(codec: NativeFollowerBackupCodec, wallet: UnlockedWallet): void {
    const actual = nativeFollowerBackupCodecs.get(codec);
    if (!actual || actual.wallet !== wallet) return followerBackupFail('wallet_identity');
    actual.assertCurrent();
  }

  /** Fixed catalog purpose. Native protocol roots and producer material are not returned. */
  async captureNativeRecoveryCatalogCodec(wallet: UnlockedWallet): Promise<NativeRecoveryCatalogCodec> {
    this.assertUnlockedWallet(wallet);
    const fingerprint = wallet.fingerprint, namespace = nativeRecoveryNamespace(fingerprint);
    const generation = this.lockGeneration, signal = this.captureSessionSignal(wallet), originalExpiry = wallet.sessionExpiresAtMs;
    const check = () => {
      try { this.assertUnlockedWallet(wallet); } catch { throw new NativeRecoveryRefusal('wallet_changed'); }
      if (signal.aborted || this.sessionResources.signal !== signal || this.lockGeneration !== generation
        || wallet.fingerprint !== fingerprint || (originalExpiry !== undefined
          && (!Number.isSafeInteger(originalExpiry) || Date.now() >= originalExpiry))) throw new NativeRecoveryRefusal('wallet_changed');
    };
    const stored = await this.loadKeystore(); check();
    if (!stored || stored.fingerprint !== fingerprint) throw new NativeRecoveryRefusal('wallet_identity');
    if (wallet.seed instanceof Uint8Array) {
      if (wallet.seed.length !== 64 || bytesToHex(sha256(sha256(wallet.seed))) !== fingerprint)
        throw new NativeRecoveryRefusal('wallet_identity');
    } else if (wallet.mnemonic) {
      const seed = mnemonicToSeed(wallet.mnemonic);
      try { if (bytesToHex(sha256(sha256(seed))) !== fingerprint) throw new NativeRecoveryRefusal('wallet_identity'); }
      finally { seed.fill(0); }
    } else if (wallet.sessionSecrets?.nostr.fingerprint !== fingerprint) throw new NativeRecoveryRefusal('wallet_identity');
    const use = <T>(operation: (key: Uint8Array) => T): T => {
      check();
      const app = deriveAppEncryptionKey(requireNostrKeySource(wallet), '\0Smirk/internal/native-recovery-catalog/v1', 'BasicSwap/LTC-WOW/mainnet');
      let key: Uint8Array | undefined;
      try {
        key = hkdf(sha256, app.privateKey, hexToBytes(namespace),
          new TextEncoder().encode('Smirk/wallet/BasicSwap/LTC-WOW/mainnet/recovery-catalog-key/v1\0'), 32);
        const result = operation(key); check(); return result;
      } finally { key?.fill(0); app.privateKey.fill(0); }
    };
    const codec: NativeRecoveryCatalogCodec = Object.freeze({ fingerprint, namespace, signal, assertCurrent: check,
      seal: (input: NativeRecoveryRecord) => use(key => {
        const state = validateRecoveryRecord(input, namespace);
        const header = { schema: state.schema, kind: state.kind, namespace, genesis: state.genesis, id: state.id, revision: state.revision };
        const bytes = new TextEncoder().encode(JSON.stringify(state));
        try { return { ...header, ciphertext: encryptWithAad(bytes, key, nativeRecoveryAad(header)) }; }
        finally { bytes.fill(0); }
      }),
      open: (input: NativeRecoveryEnvelope) => use(key => {
        const envelope = validateRecoveryEnvelope(input, namespace);
        let bytes: Uint8Array;
        try { bytes = decryptWithAad(envelope.ciphertext, key, nativeRecoveryAad(envelope)); }
        catch { throw new NativeRecoveryRefusal('authentication'); }
        try {
          let raw: unknown;
          try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
          catch { throw new NativeRecoveryRefusal('encoding'); }
          const state = validateRecoveryRecord(raw, namespace);
          if (state.kind !== envelope.kind || state.genesis !== envelope.genesis || state.id !== envelope.id || state.revision !== envelope.revision)
            throw new NativeRecoveryRefusal('catalog_header');
          return state;
        } finally { bytes.fill(0); }
      }),
    });
    nativeRecoveryCodecs.set(codec, wallet);
    return codec;
  }

  /** Fixed actual-wallet catalog capture for the internal native bridge. */
  static async nativeRecoveryCatalogCodecFor(wallet: UnlockedWallet): Promise<NativeRecoveryCatalogCodec> {
    const owner = ltcWalletOwners.get(wallet);
    if (!owner) throw new NativeRecoveryRefusal('wallet_identity');
    owner.assertUnlockedWallet(wallet);
    return owner.captureNativeRecoveryCatalogCodec(wallet);
  }

  static assertNativeRecoveryCatalogCodec(codec: NativeRecoveryCatalogCodec, wallet: UnlockedWallet): void {
    if (nativeRecoveryCodecs.get(codec) !== wallet) throw new NativeRecoveryRefusal('wallet_identity');
    codec.assertCurrent();
  }

  /** Fixed settlement-store purpose; neither the derived key nor native capsule plaintext escapes. */
  async captureSettlementCodec(wallet: UnlockedWallet): Promise<SettlementCodec> {
    this.assertUnlockedWallet(wallet);
    const fingerprint = wallet.fingerprint, namespace = settlementNamespace(fingerprint);
    const generation = this.lockGeneration, signal = this.captureSessionSignal(wallet), originalExpiry = wallet.sessionExpiresAtMs;
    const check = () => {
      try { this.assertUnlockedWallet(wallet); } catch { throw new SettlementRefusal('wallet_changed'); }
      if (signal.aborted || this.sessionResources.signal !== signal || this.lockGeneration !== generation
        || wallet.fingerprint !== fingerprint || (originalExpiry !== undefined
          && (!Number.isSafeInteger(originalExpiry) || Date.now() >= originalExpiry))) throw new SettlementRefusal('wallet_changed');
    };
    const stored = await this.loadKeystore(); check();
    if (!stored || stored.fingerprint !== fingerprint) throw new SettlementRefusal('wallet_identity');
    if (wallet.seed instanceof Uint8Array) {
      if (wallet.seed.length !== 64 || bytesToHex(sha256(sha256(wallet.seed))) !== fingerprint)
        throw new SettlementRefusal('wallet_identity');
    } else if (wallet.mnemonic) {
      const seed = mnemonicToSeed(wallet.mnemonic);
      try { if (bytesToHex(sha256(sha256(seed))) !== fingerprint) throw new SettlementRefusal('wallet_identity'); }
      finally { seed.fill(0); }
    } else if (wallet.sessionSecrets?.nostr.fingerprint !== fingerprint) throw new SettlementRefusal('wallet_identity');
    const use = <T>(operation: (key: Uint8Array) => T): T => {
      check();
      const app = deriveAppEncryptionKey(requireNostrKeySource(wallet), '\0Smirk/internal/native-settlement/v1', 'BasicSwap/LTC-WOW/mainnet');
      let key: Uint8Array | undefined;
      try {
        key = hkdf(sha256, app.privateKey, hexToBytes(namespace),
          new TextEncoder().encode('Smirk/wallet/BasicSwap/LTC-WOW/mainnet/settlement-store-key/v1\0'), 32);
        const result = operation(key); check(); return result;
      } finally { key?.fill(0); app.privateKey.fill(0); }
    };
    const codec: SettlementCodec = Object.freeze({ fingerprint, namespace, signal, generation, assertCurrent: check,
      readBackendSelection: async () => { check(); const config = await readBackendConfig(this.storage); check(); return config; },
      subscribeBackendSelection: (listener: () => void) => { check(); return this.storage.subscribe(key => { if (key === BACKEND_CONFIG_KEY) listener(); }); },
      seal: (input: SettlementRecord) => use(key => {
        const value = validateSettlementRecord(input, namespace);
        const header = { schema: value.schema, kind: value.kind, namespace, genesis: value.genesis, id: value.id, revision: value.revision };
        const bytes = new TextEncoder().encode(JSON.stringify(value));
        try { return { ...header, ciphertext: encryptWithAad(bytes, key, settlementAad(header)) }; }
        finally { bytes.fill(0); }
      }),
      open: (input: SettlementEnvelope) => use(key => {
        const envelope = validateSettlementEnvelope(input, namespace);
        let bytes: Uint8Array;
        try { bytes = decryptWithAad(envelope.ciphertext, key, settlementAad(envelope)); }
        catch { throw new SettlementRefusal('authentication'); }
        try {
          let raw: unknown;
          try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
          catch { throw new SettlementRefusal('encoding'); }
          const value = validateSettlementRecord(raw, namespace);
          if (value.kind !== envelope.kind || value.genesis !== envelope.genesis || value.id !== envelope.id || value.revision !== envelope.revision)
            throw new SettlementRefusal('header');
          return value;
        } finally { bytes.fill(0); }
      }),
    });
    settlementCodecs.set(codec, wallet);
    return codec;
  }

  static async settlementCodecFor(wallet: UnlockedWallet): Promise<SettlementCodec> {
    const owner = ltcWalletOwners.get(wallet);
    if (!owner) throw new SettlementRefusal('wallet_identity');
    owner.assertUnlockedWallet(wallet);
    return owner.captureSettlementCodec(wallet);
  }

  static assertSettlementCodec(codec: SettlementCodec, wallet: UnlockedWallet): void {
    if (settlementCodecs.get(codec) !== wallet) throw new SettlementRefusal('wallet_identity');
    codec.assertCurrent();
  }

  /** Fixed Grin exchange purpose. Signing material stays in sealed session records. */
  async captureGrinSessionCodec(wallet: UnlockedWallet): Promise<GrinSessionCodec> {
    this.assertUnlockedWallet(wallet);
    const fingerprint = wallet.fingerprint, namespace = grinSessionNamespace(fingerprint);
    const generation = this.lockGeneration, signal = this.captureSessionSignal(wallet);
    const check = () => {
      this.assertUnlockedWallet(wallet);
      if (signal.aborted || this.sessionResources.signal !== signal || this.lockGeneration !== generation || wallet.fingerprint !== fingerprint)
        throw new GrinSessionRefusal('wallet_changed');
    };
    const stored = await this.loadKeystore(); check();
    if (!stored || stored.fingerprint !== fingerprint) throw new GrinSessionRefusal('wallet_identity');
    if (wallet.seed instanceof Uint8Array) {
      if (wallet.seed.length !== 64 || bytesToHex(sha256(sha256(wallet.seed))) !== fingerprint)
        throw new GrinSessionRefusal('wallet_identity');
    } else if (wallet.mnemonic) {
      const seed = mnemonicToSeed(wallet.mnemonic);
      try { if (bytesToHex(sha256(sha256(seed))) !== fingerprint) throw new GrinSessionRefusal('wallet_identity'); }
      finally { seed.fill(0); }
    } else if (wallet.sessionSecrets?.nostr.fingerprint !== fingerprint) throw new GrinSessionRefusal('wallet_identity');
    const use = <T>(operation: (key: Uint8Array) => T): T => {
      check();
      const app = deriveAppEncryptionKey(requireNostrKeySource(wallet), '\0Smirk/internal/grin-exchange/v1', 'GRIN/mainnet');
      let key: Uint8Array | undefined;
      try {
        key = hkdf(sha256, app.privateKey, hexToBytes(namespace), new TextEncoder().encode('Smirk/wallet/GRIN/mainnet/exchange-key/v1\0'), 32);
        const result = operation(key); check(); return result;
      } finally { key?.fill(0); app.privateKey.fill(0); }
    };
    return Object.freeze({ fingerprint, namespace, signal, assertCurrent: check,
      sealAuthority: (input: GrinReservationAuthority) => use(key => {
        const authority = validateGrinAuthority(input, namespace);
        const header = { schema: 1 as const, namespace, kind: authority.kind, genesis: authority.genesis, revision: authority.revision };
        const bytes = new TextEncoder().encode(JSON.stringify(authority));
        try { return { ...header, ciphertext: encryptWithAad(bytes, key, grinAuthorityAad(header)) }; }
        finally { bytes.fill(0); }
      }),
      openAuthority: (input: GrinAuthorityEnvelope) => use(key => {
        const envelope = validateGrinAuthorityEnvelope(input, namespace);
        let bytes: Uint8Array;
        try { bytes = decryptWithAad(envelope.ciphertext, key, grinAuthorityAad(envelope)); }
        catch { throw new GrinSessionRefusal('authentication'); }
        try {
          let raw: unknown;
          try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
          catch { throw new GrinSessionRefusal('schema'); }
          const authority = validateGrinAuthority(raw, namespace);
          if (authority.kind !== envelope.kind || authority.genesis !== envelope.genesis || authority.revision !== envelope.revision)
            throw new GrinSessionRefusal('authentication');
          return authority;
        } finally { bytes.fill(0); }
      }),
      seal: (input: GrinSessionRecord) => use(key => {
        const record = validateGrinSessionRecord(input, namespace);
        const header = { schema: 1 as const, namespace, slateId: record.slateId, genesis: record.genesis, revision: record.revision };
        const bytes = new TextEncoder().encode(JSON.stringify(record));
        try { return { ...header, ciphertext: encryptWithAad(bytes, key, grinSessionAad(header)) }; }
        finally { bytes.fill(0); }
      }),
      open: (input: GrinSessionEnvelope) => use(key => {
        const envelope = validateGrinSessionEnvelope(input, namespace);
        let bytes: Uint8Array;
        try { bytes = decryptWithAad(envelope.ciphertext, key, grinSessionAad(envelope)); }
        catch { throw new GrinSessionRefusal('authentication'); }
        try {
          let raw: unknown;
          try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
          catch { throw new GrinSessionRefusal('schema'); }
          const record = validateGrinSessionRecord(raw, namespace);
          if (record.slateId !== envelope.slateId || record.genesis !== envelope.genesis || record.revision !== envelope.revision)
            throw new GrinSessionRefusal('authentication');
          return record;
        } finally { bytes.fill(0); }
      }),
    });
  }

  /** Runtime/storage identity only. This does not admit signing, funding or package authenticity. */
  async prepareOrdinaryDesktopContext(wallet:UnlockedWallet):Promise<void>{
    this.assertUnlockedWallet(wallet);
    if(ltcWalletOwners.get(wallet)!==this)throw new Error('Ordinary desktop wallet custody refused.');
    const pending=ordinaryDesktopAcquisitions.get(wallet);if(pending)return pending;
    const work=this.captureOrdinaryDesktopContext(wallet);ordinaryDesktopAcquisitions.set(wallet,work);
    try{await work;}finally{if(ordinaryDesktopAcquisitions.get(wallet)===work)ordinaryDesktopAcquisitions.delete(wallet);}
  }
  private async captureOrdinaryDesktopContext(wallet:UnlockedWallet):Promise<void>{
    const support=currentHistoricalLeaderSupport('desktop');
    if(!support||support.surface!=='native-desktop')throw new Error('Ordinary desktop source support is closed.');
    this.assertUnlockedWallet(wallet);
    if(ltcWalletOwners.get(wallet)!==this||Object.getPrototypeOf(this.storage)!==ChromeLocalStorage.prototype)throw new Error('Ordinary desktop wallet custody refused.');
    const existing=ordinaryDesktopContexts.get(wallet);
    if(existing){try{existing.current();return;}catch(error){try{existing.close();}catch(cleanup){throw new AggregateError([error,cleanup],'Ordinary desktop context retirement refused.');}throw error;}}
    const storage=this.storage,signal=this.captureSessionSignal(wallet),generation=this.lockGeneration;
    const identity=canonicalJson(support),platform=await import('@smirk/internal/native-ordinary-leader-platform');
    let reference:object|undefined,detach:(()=>void)|undefined,state:OrdinaryDesktopContext|undefined,closed=false;
    const close=()=>{
      if(state&&ordinaryDesktopContexts.get(wallet)===state)ordinaryDesktopContexts.delete(wallet);
      if(closed)return;closed=true;const failures:unknown[]=[];
      try{detach?.();}catch(error){failures.push(error);}
      try{if(reference)platform.closeOrdinaryLeaderStorage(reference);}catch(error){failures.push(error);}
      if(failures.length)throw new AggregateError(failures,'Ordinary desktop context retirement refused.');
    };
    const current=()=>{
      this.assertUnlockedWallet(wallet);
      const selected=currentHistoricalLeaderSupport('desktop');
      if(closed||signal.aborted||this.storage!==storage||this.lockGeneration!==generation||this.captureSessionSignal(wallet)!==signal
        ||ltcWalletOwners.get(wallet)!==this||!selected||selected.surface!=='native-desktop'||canonicalJson(selected)!==identity||!reference)throw new Error('Ordinary desktop context changed.');
      const value=platform.readOrdinaryLeaderStorage(reference,storage);
      if(value.appIdentifier!==selected.appIdentifier||value.appVersion!==selected.appVersion||value.windowLabel!==selected.windowLabel||!selected.bundleTypes.includes(value.bundleType))throw new Error('Ordinary desktop runtime differs from source support.');
      return value;
    };
    try{
      await platform.initializeOrdinaryLeaderPlatform();this.assertUnlockedWallet(wallet);
      if(signal.aborted||generation!==this.lockGeneration||this.storage!==storage||this.captureSessionSignal(wallet)!==signal)throw new Error('Ordinary desktop context acquisition was revoked.');
      reference=platform.captureOrdinaryLeaderStorage(storage,signal);
      const unsubscribe=storage.subscribe(key=>{if(key===KEYSTORE_KEY)close();});
      detach=()=>{const failures:unknown[]=[];try{unsubscribe();}catch(error){failures.push(error);}try{signal.removeEventListener('abort',close);}catch(error){failures.push(error);}if(failures.length)throw new AggregateError(failures,'Ordinary desktop context listener retirement refused.');};
      signal.addEventListener('abort',close,{once:true});current();
      state={owner:this,current,close};ordinaryDesktopContexts.set(wallet,state);current();
    }catch(error){try{close();}catch(cleanup){throw new AggregateError([error,cleanup],'Ordinary desktop context retirement refused.');}throw error;}
  }

  /** The Core consumer rechecks its own wallet-bound context; caller labels never create one. */
  static assertOrdinaryDesktopContext(wallet:UnlockedWallet,policy:OrdinaryLeaderSupport,storage?:PlatformStorage):Readonly<DesktopRuntimeIdentity>{
    const state=ordinaryDesktopContexts.get(wallet);
    if(!state||ltcWalletOwners.get(wallet)!==state.owner||policy.surface!=='native-desktop')throw new Error('Ordinary desktop context is unavailable.');
    if(storage!==undefined&&state.owner.storage!==storage)throw new Error('Ordinary desktop session uses a different storage adapter.');
    try{
      const value=state.current();
      if(value.appIdentifier!==policy.appIdentifier||value.appVersion!==policy.appVersion||value.windowLabel!==policy.windowLabel||!policy.bundleTypes.includes(value.bundleType))throw new Error('Ordinary desktop runtime differs from admission.');
      return value;
    }catch(error){try{state.close();}catch(cleanup){throw new AggregateError([error,cleanup],'Ordinary desktop context retirement refused.');}throw error;}
  }

  /** Runtime/storage identity only. This does not admit signing, funding or package authenticity. */
  async prepareOrdinaryFollowerDesktopContext(wallet:UnlockedWallet):Promise<void>{
    this.assertUnlockedWallet(wallet);
    if(ltcWalletOwners.get(wallet)!==this)throw new Error('Ordinary follower desktop wallet custody refused.');
    const pending=ordinaryFollowerDesktopAcquisitions.get(wallet);if(pending)return pending;
    const work=this.captureOrdinaryFollowerDesktopContext(wallet);ordinaryFollowerDesktopAcquisitions.set(wallet,work);
    try{await work;}finally{if(ordinaryFollowerDesktopAcquisitions.get(wallet)===work)ordinaryFollowerDesktopAcquisitions.delete(wallet);}
  }
  private async captureOrdinaryFollowerDesktopContext(wallet:UnlockedWallet):Promise<void>{
    const support=currentHistoricalFollowerSupport('desktop');
    if(!support||support.surface!=='desktop')throw new Error('Ordinary follower desktop source support is closed.');
    this.assertUnlockedWallet(wallet);
    if(ltcWalletOwners.get(wallet)!==this||Object.getPrototypeOf(this.storage)!==ChromeLocalStorage.prototype)throw new Error('Ordinary follower desktop wallet custody refused.');
    const existing=ordinaryFollowerDesktopContexts.get(wallet);
    if(existing){try{existing.current();return;}catch(error){try{existing.close();}catch(cleanup){throw new AggregateError([error,cleanup],'Ordinary follower desktop context retirement refused.');}throw error;}}
    const storage=this.storage,signal=this.captureSessionSignal(wallet),generation=this.lockGeneration;
    const identity=canonicalJson(support),platform=await import('@smirk/internal/native-ordinary-leader-platform');
    let reference:object|undefined,detach:(()=>void)|undefined,state:OrdinaryDesktopContext|undefined,closed=false;
    const close=()=>{
      if(state&&ordinaryFollowerDesktopContexts.get(wallet)===state)ordinaryFollowerDesktopContexts.delete(wallet);
      if(closed)return;closed=true;const failures:unknown[]=[];
      try{detach?.();}catch(error){failures.push(error);}
      try{if(reference)platform.closeOrdinaryLeaderStorage(reference);}catch(error){failures.push(error);}
      if(failures.length)throw new AggregateError(failures,'Ordinary follower desktop context retirement refused.');
    };
    const current=()=>{
      this.assertUnlockedWallet(wallet);
      const selected=currentHistoricalFollowerSupport('desktop');
      if(closed||signal.aborted||this.storage!==storage||this.lockGeneration!==generation||this.captureSessionSignal(wallet)!==signal
        ||ltcWalletOwners.get(wallet)!==this||!selected||selected.surface!=='desktop'||canonicalJson(selected)!==identity||!reference)throw new Error('Ordinary follower desktop context changed.');
      const value=platform.readOrdinaryLeaderStorage(reference,storage);
      if(value.appIdentifier!==selected.appIdentifier||value.appVersion!==selected.appVersion||value.windowLabel!==selected.windowLabel||!selected.bundleTypes.includes(value.bundleType))throw new Error('Ordinary follower desktop runtime differs from source support.');
      return value;
    };
    try{
      await platform.initializeOrdinaryLeaderPlatform();this.assertUnlockedWallet(wallet);
      if(signal.aborted||generation!==this.lockGeneration||this.storage!==storage||this.captureSessionSignal(wallet)!==signal)throw new Error('Ordinary follower desktop context acquisition was revoked.');
      reference=platform.captureOrdinaryLeaderStorage(storage,signal);
      const unsubscribe=storage.subscribe(key=>{if(key===KEYSTORE_KEY)close();});
      detach=()=>{const failures:unknown[]=[];try{unsubscribe();}catch(error){failures.push(error);}try{signal.removeEventListener('abort',close);}catch(error){failures.push(error);}if(failures.length)throw new AggregateError(failures,'Ordinary follower desktop context listener retirement refused.');};
      signal.addEventListener('abort',close,{once:true});current();
      state={owner:this,current,close};ordinaryFollowerDesktopContexts.set(wallet,state);current();
    }catch(error){try{close();}catch(cleanup){throw new AggregateError([error,cleanup],'Ordinary follower desktop context retirement refused.');}throw error;}
  }

  /** The Core consumer rechecks its own wallet-bound context; caller labels never create one. */
  static assertOrdinaryFollowerDesktopContext(wallet:UnlockedWallet,policy:OrdinaryFollowerSupport,storage?:PlatformStorage):Readonly<DesktopRuntimeIdentity>{
    const state=ordinaryFollowerDesktopContexts.get(wallet);
    if(!state||ltcWalletOwners.get(wallet)!==state.owner||policy.surface!=='desktop')throw new Error('Ordinary follower desktop context is unavailable.');
    if(storage!==undefined&&state.owner.storage!==storage)throw new Error('Ordinary follower desktop session uses a different storage adapter.');
    try{
      const value=state.current();
      if(value.appIdentifier!==policy.appIdentifier||value.appVersion!==policy.appVersion||value.windowLabel!==policy.windowLabel||!policy.bundleTypes.includes(value.bundleType))throw new Error('Ordinary follower desktop runtime differs from admission.');
      return value;
    }catch(error){try{state.close();}catch(cleanup){throw new AggregateError([error,cleanup],'Ordinary follower desktop context retirement refused.');}throw error;}
  }

  async prepareOrdinaryReverseMakerDesktopContext(wallet:UnlockedWallet):Promise<void>{return this.prepareOrdinaryReverseDesktopContext(wallet,'maker');}
  async prepareOrdinaryReverseRequesterDesktopContext(wallet:UnlockedWallet):Promise<void>{return this.prepareOrdinaryReverseDesktopContext(wallet,'requester');}
  private async prepareOrdinaryReverseDesktopContext(wallet:UnlockedWallet,participant:ReverseDesktopParticipant):Promise<void>{
    this.assertUnlockedWallet(wallet);
    if(ltcWalletOwners.get(wallet)!==this)throw new Error('Ordinary reverse desktop wallet custody refused.');
    const acquisitions=reverseDesktopAcquisitions[participant],pending=acquisitions.get(wallet);if(pending)return pending;
    const work=this.captureOrdinaryReverseDesktopContext(wallet,participant);acquisitions.set(wallet,work);
    try{await work;}finally{if(acquisitions.get(wallet)===work)acquisitions.delete(wallet);}
  }
  private async captureOrdinaryReverseDesktopContext(wallet:UnlockedWallet,participant:ReverseDesktopParticipant):Promise<void>{
    const contexts=reverseDesktopContexts[participant],support=reverseDesktopSupport(participant);
    if(!support||support.surface!=='desktop')throw new Error('Ordinary reverse desktop source support is closed.');
    this.assertUnlockedWallet(wallet);
    if(ltcWalletOwners.get(wallet)!==this||Object.getPrototypeOf(this.storage)!==ChromeLocalStorage.prototype)throw new Error('Ordinary reverse desktop wallet custody refused.');
    const existing=contexts.get(wallet);
    if(existing){try{existing.current();return;}catch(error){try{existing.close();}catch(cleanup){throw new AggregateError([error,cleanup],'Ordinary reverse desktop context retirement refused.');}throw error;}}
    const storage=this.storage,signal=this.captureSessionSignal(wallet),generation=this.lockGeneration;
    const identity=canonicalJson(support),platform=await import('@smirk/internal/native-ordinary-leader-platform');
    let reference:object|undefined,detach:(()=>void)|undefined,state:OrdinaryDesktopContext|undefined,closed=false;
    const close=()=>{
      if(state&&contexts.get(wallet)===state)contexts.delete(wallet);
      if(closed)return;closed=true;const failures:unknown[]=[];
      try{detach?.();}catch(error){failures.push(error);}
      try{if(reference)platform.closeOrdinaryLeaderStorage(reference);}catch(error){failures.push(error);}
      if(failures.length)throw new AggregateError(failures,'Ordinary reverse desktop context retirement refused.');
    };
    const current=()=>{
      this.assertUnlockedWallet(wallet);
      const selected=reverseDesktopSupport(participant);
      if(closed||signal.aborted||this.storage!==storage||this.lockGeneration!==generation||this.captureSessionSignal(wallet)!==signal
        ||ltcWalletOwners.get(wallet)!==this||!selected||selected.surface!=='desktop'||canonicalJson(selected)!==identity||!reference)throw new Error('Ordinary reverse desktop context changed.');
      const value=platform.readOrdinaryLeaderStorage(reference,storage);
      if(value.appIdentifier!==selected.appIdentifier||value.appVersion!==selected.appVersion||value.windowLabel!==selected.windowLabel||!selected.bundleTypes.includes(value.bundleType))throw new Error('Ordinary reverse desktop runtime differs from source support.');
      return value;
    };
    try{
      await platform.initializeOrdinaryLeaderPlatform();this.assertUnlockedWallet(wallet);
      if(signal.aborted||generation!==this.lockGeneration||this.storage!==storage||this.captureSessionSignal(wallet)!==signal)throw new Error('Ordinary reverse desktop context acquisition was revoked.');
      reference=platform.captureOrdinaryLeaderStorage(storage,signal);
      const unsubscribe=storage.subscribe(key=>{if(key===KEYSTORE_KEY)close();});
      detach=()=>{const failures:unknown[]=[];try{unsubscribe();}catch(error){failures.push(error);}try{signal.removeEventListener('abort',close);}catch(error){failures.push(error);}if(failures.length)throw new AggregateError(failures,'Ordinary reverse desktop context listener retirement refused.');};
      signal.addEventListener('abort',close,{once:true});current();
      state={owner:this,current,close};contexts.set(wallet,state);current();
    }catch(error){try{close();}catch(cleanup){throw new AggregateError([error,cleanup],'Ordinary reverse desktop context retirement refused.');}throw error;}
  }

  /** The Core consumer rechecks its own wallet-bound context; caller labels never create one. */
  private static assertOrdinaryReverseDesktopContext(wallet:UnlockedWallet,policy:OrdinaryReverseSupport,participant:ReverseDesktopParticipant,storage?:PlatformStorage):Readonly<DesktopRuntimeIdentity>{
    const state=reverseDesktopContexts[participant].get(wallet);
    if(!state||ltcWalletOwners.get(wallet)!==state.owner||policy.surface!=='desktop'||!policy.purpose.endsWith('-'+participant))throw new Error('Ordinary reverse desktop context is unavailable.');
    if(storage!==undefined&&state.owner.storage!==storage)throw new Error('Ordinary reverse desktop session uses a different storage adapter.');
    try{
      const value=state.current();
      if(value.appIdentifier!==policy.appIdentifier||value.appVersion!==policy.appVersion||value.windowLabel!==policy.windowLabel||!policy.bundleTypes.includes(value.bundleType))throw new Error('Ordinary reverse desktop runtime differs from admission.');
      return value;
    }catch(error){try{state.close();}catch(cleanup){throw new AggregateError([error,cleanup],'Ordinary reverse desktop context retirement refused.');}throw error;}
  }

  static assertOrdinaryReverseMakerDesktopContext(wallet:UnlockedWallet,policy:OrdinaryReverseSupport,storage?:PlatformStorage):Readonly<DesktopRuntimeIdentity>{return WalletKeystore.assertOrdinaryReverseDesktopContext(wallet,policy,'maker',storage);}
  static assertOrdinaryReverseRequesterDesktopContext(wallet:UnlockedWallet,policy:OrdinaryReverseSupport,storage?:PlatformStorage):Readonly<DesktopRuntimeIdentity>{return WalletKeystore.assertOrdinaryReverseDesktopContext(wallet,policy,'requester',storage);}

  /** Resource leases belong to this exact live session and end on revocation. */
  captureSessionSignal(expectedWallet: UnlockedWallet): AbortSignal {
    this.assertUnlockedWallet(expectedWallet);
    return this.sessionResources.signal;
  }

  private revokeSessionResources(): AbortSignal {
    const previous = this.sessionResources;
    // Listeners cannot acquire another lease for the session being revoked.
    if (this.cached) clearUnlockedWallet(this.cached);
    this.cached = null;
    const next = new AbortController();
    this.sessionResources = next;
    previous.abort();
    return next.signal;
  }

  /** Capture before asynchronous session reads so a later lock invalidates them. */
  captureSessionGeneration(): number {
    return this.lockGeneration;
  }

  /** Admit detached scoped material without any await between validation and use. */
  admitRestoredSession(wallet: UnlockedWallet, generation: number, fingerprint: string, epochCurrent: boolean): UnlockedWallet | null {
    if (!this.sessionAdmissionReady || this.sessionAdmissionFingerprint !== fingerprint || this.followerOnly || !epochCurrent || this.cached
      || generation !== this.lockGeneration || wallet.fingerprint !== fingerprint
      || wallet.mnemonic !== undefined || wallet.seed !== undefined
      || !hasCompleteSigningMaterial(wallet)
      || (wallet.sessionExpiresAtMs !== undefined
        && (!Number.isFinite(wallet.sessionExpiresAtMs) || Date.now() >= wallet.sessionExpiresAtMs))) {
      if (wallet !== this.cached) clearUnlockedWallet(wallet);
      return null;
    }
    this.revokeSessionResources();
    if (generation !== this.lockGeneration) {
      clearUnlockedWallet(wallet);
      return null;
    }
    this.cached = wallet;
    ltcWalletOwners.set(wallet, this);
    return wallet;
  }

  /** Read the keystore from storage and combine with in-memory state. */
  async getState(): Promise<WalletState> {
    if ((await this.storage.readPresence?.(FOLLOWER_ONLY_MARKER))?.present) {
      this.followerOnly = true; this.sessionAdmissionReady = false; this.sessionAdmissionFingerprint = null;
      const staged = await this.loadKeystore();
      return staged ? { kind: 'locked', keystore: staged } : { kind: 'empty' };
    }
    const keystore = await this.loadKeystore();
    if (!keystore) {
      this.sessionAdmissionReady = false; this.sessionAdmissionFingerprint = null;
      await this.lock();
      return { kind: 'empty' };
    }
    if ((await this.storage.readPresence?.(FOLLOWER_ONLY_MARKER))?.present) {
      this.followerOnly = true; this.sessionAdmissionReady = false; this.sessionAdmissionFingerprint = null;
      return { kind: 'locked', keystore };
    }
    if (this.followerOnly) return { kind: 'locked', keystore };
    if (!this.followerOnly) { this.sessionAdmissionReady = true; this.sessionAdmissionFingerprint = keystore.fingerprint; }
    if (this.cached && (
      !hasCompleteSigningMaterial(this.cached) || this.cached.fingerprint !== keystore.fingerprint
      || (this.cached.sessionExpiresAtMs !== undefined && Date.now() >= this.cached.sessionExpiresAtMs)
    )) await this.lock();
    if (this.cached) return { kind: 'unlocked', keystore, wallet: this.cached };
    return { kind: 'locked', keystore };
  }

  /**
   * Encrypt the supplied mnemonic under `password` and persist. Leaves
   * the wallet in the `unlocked` state.
   *
   * If a keystore already exists, this throws: the caller must
   * `destroy()` first to confirm the user really wants to replace it.
   */
  async createWallet(args: {
    mnemonic: string;
    password: string;
    iterations?: number;
  }): Promise<UnlockedWallet> {
    return this.createWalletMaterial(args);
  }
  private async createWalletMaterial(args: {mnemonic:string;password:string;iterations?:number}, synthetic?:SyntheticLeaderCreationState):Promise<UnlockedWallet> {
    if (this.followerOnly || (await this.storage.readPresence?.(FOLLOWER_ONLY_MARKER))?.present)
      return followerBackupFail('follower_recovery_only');
    const expectedWallet=this.cached,expectedResources=this.sessionResources.signal;
    const checkSynthetic=(resources=expectedResources)=>{
      if(synthetic&&(!syntheticLeaderAttempts.has(synthetic)||synthetic.owner!==this||synthetic.storage!==this.storage
        || synthetic.revoked||synthetic.signal.aborted||this.cached!==expectedWallet||expectedWallet!==null
        ||this.lockGeneration!==synthetic.generation||this.sessionResources.signal!==resources
        ||synthetic.configuration!==currentNativeLeaderFundingQualification())) throw new Error('Synthetic wallet creation changed.');
    };
    checkSynthetic();
    const generation = this.lockGeneration;
    const existing = await this.loadKeystore();checkSynthetic();
    if (existing) {
      throw new Error(
        'A wallet already exists in this storage. Destroy it first.',
      );
    }
    const keystore = await createKeystore(
      args.mnemonic,
      args.password,
      args.iterations ?? PBKDF2_ITERATIONS,
    );
    const writeAndAdmit = async ():Promise<UnlockedWallet> => {
      checkSynthetic();
      if (this.followerOnly || (await this.storage.readPresence?.(FOLLOWER_ONLY_MARKER))?.present)
        return followerBackupFail('follower_recovery_only');
      const present = await this.storage.readPresence?.(KEYSTORE_KEY);
      if (present?.present || await this.loadKeystore()) throw new Error('A wallet already exists in this storage. Destroy it first.');
      checkSynthetic();
      if (this.cached !== expectedWallet || generation !== this.lockGeneration || this.sessionResources.signal !== expectedResources)
        throw new WalletLockedError();
      await this.storage.set(KEYSTORE_KEY, keystore);checkSynthetic();
      const wallet = await unlockKeystore(keystore, args.password);
      try {checkSynthetic();if(synthetic){const actual=await this.loadKeystore();checkSynthetic();if(canonicalJson(actual)!==canonicalJson(keystore))throw new Error('Synthetic keystore readback changed.');}}
      catch(error){clearUnlockedWallet(wallet);throw error;}
      if (generation !== this.lockGeneration) { clearUnlockedWallet(wallet); throw new WalletLockedError(); }
      let resources:AbortSignal;
      try {checkSynthetic();resources=this.revokeSessionResources();checkSynthetic(resources);}
      catch(error){clearUnlockedWallet(wallet);throw error;}
      if (generation !== this.lockGeneration) { clearUnlockedWallet(wallet); throw new WalletLockedError(); }
      this.cached = wallet;
      this.sessionAdmissionReady = true;
      this.sessionAdmissionFingerprint = wallet.fingerprint;
      ltcWalletOwners.set(wallet, this);
      if(synthetic){synthetic.wallet=wallet;synthetic.resources=resources;syntheticLeaderWallets.set(wallet,synthetic);syntheticLeaderCurrent(synthetic);}
      return wallet;
    };
    if (Object.getPrototypeOf(this.storage) === ChromeLocalStorage.prototype) {
      if (!globalThis.navigator?.locks) return followerBackupFail('create_profile_lock_unavailable');
      return navigator.locks.request(WALLET_SPEND_PROFILE_LOCK, { mode: 'exclusive', ifAvailable: true }, lock => {
        if (!lock) return followerBackupFail('create_profile_busy');
        return writeAndAdmit();
      });
    }
    return writeAndAdmit();
  }

  /** Fixed real-case password verification; ordinary create/unlock never enrolls. */
  async captureFirstNativeLeaderEnrollment(password:string,ownerSignal:AbortSignal):Promise<FirstNativeLeaderEnrollment> {
    const policy=currentFirstNativeLeaderAdmission();
    if(typeof password!=='string'||password.length===0||password.length>1024||!(ownerSignal instanceof AbortSignal)||ownerSignal.aborted)throw new FirstNativeLeaderRefusal('wallet');
    const wallet=this.getUnlocked(),storage=this.storage,generation=this.lockGeneration,resources=this.sessionResources.signal;
    const expiry=wallet.sessionExpiresAtMs,fingerprint=wallet.fingerprint,started=Date.now(),startedMono=performance.now();
    if(ltcWalletOwners.get(wallet)!==this||fingerprint!==policy.walletFingerprint||this.syntheticLeaderOrigin||syntheticLeaderWallets.has(wallet)
      ||this.nativeRestoreTarget||this.nativeRestartActive||firstNativeLeaderWallets.has(wallet)||firstNativeLeaderAttempts.has(this))throw new FirstNativeLeaderRefusal('wallet');
    firstNativeLeaderSurface(storage,policy);
    const state:FirstOriginalLeaderEnrollmentState={surface:'browser',owner:this,storage,wallet,policy,signal:ownerSignal,started,startedMono,last:started,lastMono:startedMono,
      revoked:false,installationUsed:false,installed:false,cleanup:[],assertOwned:()=>{
        if(this.storage!==storage||this.cached!==wallet||this.lockGeneration!==generation||this.sessionResources.signal!==resources||resources.aborted
          ||ltcWalletOwners.get(wallet)!==this||wallet.fingerprint!==fingerprint||wallet.sessionExpiresAtMs!==expiry)throw new FirstNativeLeaderRefusal('wallet');
        this.assertUnlockedWallet(wallet);firstNativeLeaderSurface(storage,policy);
      }};
    firstNativeLeaderAttempts.add(this);
    const detaches:(()=>void)[]=[];
    const ownDetach=(detach:()=>void)=>{if(state.revoked){try{detach();}catch(error){state.cleanup.push(error);}}else detaches.push(detach);};
    state.detach=()=>{for(const detach of detaches.splice(0))try{detach();}catch(error){state.cleanup.push(error);}};
    const revoke=()=>revokeFirstNativeLeaderEnrollment(state);
    let caught=false,primary:unknown,reference:FirstNativeLeaderEnrollment|undefined;
    try{
      ownDetach(()=>ownerSignal.removeEventListener('abort',revoke));ownerSignal.addEventListener('abort',revoke,{once:true});
      ownDetach(()=>resources.removeEventListener('abort',revoke));resources.addEventListener('abort',revoke,{once:true});
      ownDetach(storage.subscribe(key=>{if(key===KEYSTORE_KEY)revoke();}));firstNativeLeaderCurrent(state);
      const before=await this.loadKeystore();firstNativeLeaderCurrent(state);
      if(!before||before.fingerprint!==fingerprint)throw new FirstNativeLeaderRefusal('storage');
      const digest=bytesToHex(sha256(new TextEncoder().encode(canonicalJson(before))));
      await this.verifyPassword(password,wallet);firstNativeLeaderCurrent(state);
      const after=await this.loadKeystore();firstNativeLeaderCurrent(state);
      if(!after||bytesToHex(sha256(new TextEncoder().encode(canonicalJson(after))))!==digest)throw new FirstNativeLeaderRefusal('storage');
      reference=Object.freeze({type:'first-native-leader-enrollment'});firstNativeLeaderEnrollments.set(reference,state);firstNativeLeaderWallets.set(wallet,state);
      firstNativeLeaderCurrent(state);
    }catch(error){caught=true;primary=error;revokeFirstNativeLeaderEnrollment(state);}
    finally{firstNativeLeaderAttempts.delete(this);}
    if(caught||state.cleanup.length)throw state.cleanup.length?new AggregateError([...(caught?[primary]:[]),...state.cleanup],'First maker enrollment or retirement refused.'):primary;
    return reference!;
  }
  /** Original desktop custody is bound to the actual storage adapter and native lease. */
  async captureFirstDesktopLeaderEnrollment(password:string,ownerSignal:AbortSignal):Promise<FirstNativeLeaderEnrollment> {
    const policy=currentFirstDesktopLeaderAdmission();
    if(typeof password!=='string'||!password.length||password.length>1024||!(ownerSignal instanceof AbortSignal)||ownerSignal.aborted)throw new FirstNativeLeaderRefusal('wallet');
    const wallet=this.getUnlocked(),storage=this.storage,generation=this.lockGeneration,resources=this.sessionResources.signal;
    const expiry=wallet.sessionExpiresAtMs,fingerprint=wallet.fingerprint,started=Date.now(),startedMono=performance.now();
    if(ltcWalletOwners.get(wallet)!==this||fingerprint!==policy.walletFingerprint||this.syntheticLeaderOrigin||syntheticLeaderWallets.has(wallet)
      ||this.followerOnly||this.followerWallet||this.nativeRestoreTarget||this.nativeRestartActive||firstNativeLeaderWallets.has(wallet)||firstNativeLeaderAttempts.has(this)
      ||Object.getPrototypeOf(storage)!==ChromeLocalStorage.prototype)throw new FirstNativeLeaderRefusal('wallet');
    firstNativeLeaderAttempts.add(this);
    let state:FirstOriginalLeaderEnrollmentState|undefined;
    try {
      const platform=await import('@smirk/internal/native-first-leader-platform');
      platform.assertNativeFirstLeaderStorage(storage);
      const current=():void=>{
        if(this.storage!==storage||this.cached!==wallet||this.lockGeneration!==generation||this.sessionResources.signal!==resources||resources.aborted
          ||ltcWalletOwners.get(wallet)!==this||wallet.fingerprint!==fingerprint||wallet.sessionExpiresAtMs!==expiry)throw new FirstNativeLeaderRefusal('wallet');
        this.assertUnlockedWallet(wallet);platform.assertNativeFirstLeaderStorage(storage);
      };
      const assertHeader=async():Promise<void>=>{
        const header=await this.loadKeystore();
        if(!header||header.fingerprint!==fingerprint||bytesToHex(sha256(new TextEncoder().encode(canonicalJson(header))))!==policy.encryptedHeaderDigest32)throw new FirstNativeLeaderRefusal('storage');
      };
      state={surface:'desktop',owner:this,storage,wallet,policy,signal:ownerSignal,started,startedMono,last:started,lastMono:startedMono,
        revoked:false,installationUsed:false,installed:false,cleanup:[],assertOwned:current,desktop:{platform,assertHeader,capturing:true}};
      const retained=state,detaches:(()=>void)[]=[];
      state.detach=()=>{for(const detach of detaches.splice(0))try{detach();}catch(error){retained.cleanup.push(error);}};
      const ownDetach=(detach:()=>void)=>{if(retained.revoked){try{detach();}catch(error){retained.cleanup.push(error);}}else detaches.push(detach);};
      const revoke=()=>revokeFirstNativeLeaderEnrollment(retained);
      ownDetach(()=>ownerSignal.removeEventListener('abort',revoke));ownerSignal.addEventListener('abort',revoke,{once:true});
      ownDetach(()=>resources.removeEventListener('abort',revoke));resources.addEventListener('abort',revoke,{once:true});
      ownDetach(storage.subscribe(key=>{if(key===KEYSTORE_KEY)revoke();}));firstNativeLeaderCurrent(state);
      await assertHeader();firstNativeLeaderCurrent(state);
      await this.verifyPassword(password,wallet);firstNativeLeaderCurrent(state);
      await assertHeader();firstNativeLeaderCurrent(state);
      state.desktop!.acquiring=Promise.resolve().then(()=>{firstNativeLeaderCurrent(retained);return platform.beginNativeFirstLeaderEnrollment({walletFingerprint:fingerprint,encryptedHeaderDigest:policy.encryptedHeaderDigest32},ownerSignal);});
      const nativeRef=await state.desktop!.acquiring;
      if(!nativeRef||typeof nativeRef!=='object')throw new FirstNativeLeaderRefusal('association');
      state.desktop!.nativeRef=nativeRef;firstNativeLeaderCurrent(state);
      await assertHeader();firstNativeLeaderCurrent(state);
      await platform.checkNativeFirstLeaderEnrollment(nativeRef);firstNativeLeaderCurrent(state);
      await assertHeader();firstNativeLeaderCurrent(state);
      const reference=Object.freeze({type:'first-native-leader-enrollment'} as const);
      firstNativeLeaderEnrollments.set(reference,state);firstNativeLeaderWallets.set(wallet,state);
      firstNativeLeaderCurrent(state);state.desktop!.capturing=false;return reference;
    } catch(error) {
      if(!state){firstNativeLeaderAttempts.delete(this);throw error;}
      state.desktop!.capturing=false;revokeFirstNativeLeaderEnrollment(state);
      try{await state.desktop?.closePromise;if(!state.cleanup.length)firstNativeLeaderAttempts.delete(this);}catch{ /* The retained cleanup list owns terminal failures. */ }
      if(state.cleanup.length)throw new AggregateError([error,...state.cleanup],'Desktop enrollment or retirement refused.');
      throw error;
    }
  }
  static firstNativeLeaderRequiresLedger(wallet:UnlockedWallet):boolean {return firstNativeLeaderRequiresLedger(wallet.fingerprint)||firstDesktopLeaderRequiresLedger(wallet.fingerprint);}
  static assertFirstNativeLeaderEnrollment(reference:FirstNativeLeaderEnrollment,wallet:UnlockedWallet,signal?:AbortSignal):Readonly<FirstOriginalLeaderAdmission> {
    const state=reference&&typeof reference==='object'?firstNativeLeaderEnrollments.get(reference):undefined;
    if(!state||state.wallet!==wallet||signal!==undefined&&state.signal!==signal)throw new FirstNativeLeaderRefusal('association');
    firstNativeLeaderCurrent(state);return state.policy;
  }
  /** Desktop callers must await native freshness at every effect boundary. */
  static async checkFirstNativeLeaderEnrollment(reference:FirstNativeLeaderEnrollment,wallet:UnlockedWallet,signal?:AbortSignal):Promise<Readonly<FirstOriginalLeaderAdmission>> {
    const state=reference&&typeof reference==='object'?firstNativeLeaderEnrollments.get(reference):undefined;
    if(!state||state.wallet!==wallet||signal!==undefined&&state.signal!==signal)throw new FirstNativeLeaderRefusal('association');
    try{
      const policy=WalletKeystore.assertFirstNativeLeaderEnrollment(reference,wallet,signal);
      if(state.desktop){
        const desktop=state.desktop;if(!desktop.nativeRef)throw new FirstNativeLeaderRefusal('association');
        await desktop.assertHeader();firstNativeLeaderCurrent(state);
        await desktop.platform.checkNativeFirstLeaderEnrollment(desktop.nativeRef);firstNativeLeaderCurrent(state);
        await desktop.assertHeader();firstNativeLeaderCurrent(state);
      }
      return policy;
    }catch(error){
      revokeFirstNativeLeaderEnrollment(state);
      try{await state.desktop?.closePromise;}catch{ /* Terminal errors remain attached to the enrollment. */ }
      if(state.cleanup.length)throw new AggregateError([error,...state.cleanup],'First maker check or retirement refused.');throw error;
    }
  }
  static async closeFirstNativeLeaderEnrollment(reference:FirstNativeLeaderEnrollment):Promise<void> {
    const state=reference&&typeof reference==='object'?firstNativeLeaderEnrollments.get(reference):undefined;
    if(!state)throw new FirstNativeLeaderRefusal('association');
    revokeFirstNativeLeaderEnrollment(state);await state.desktop?.closePromise;
    if(state.cleanup.length)throw new AggregateError(state.cleanup,'First maker enrollment retirement refused.');
  }
  static consumeFirstNativeLeaderInstallation(wallet:UnlockedWallet,owner:WalletKeystore,storage:PlatformStorage):void {
    const state=firstNativeLeaderWallets.get(wallet);
    if(!state||state.owner!==owner||state.storage!==storage||state.installationUsed||state.installed)throw new FirstNativeLeaderRefusal('installation');
    firstNativeLeaderCurrent(state);state.installationUsed=true;
  }
  static assertFirstNativeLeaderInstallation(wallet:UnlockedWallet,owner:WalletKeystore,storage:PlatformStorage):void {
    const state=firstNativeLeaderWallets.get(wallet);
    if(!state||state.owner!==owner||state.storage!==storage||!state.installationUsed||state.installed||state.original)throw new FirstNativeLeaderRefusal('installation');
    firstNativeLeaderCurrent(state);
  }
  static firstNativeLeaderInstallationSignal(wallet:UnlockedWallet,owner:WalletKeystore,storage:PlatformStorage):AbortSignal {
    WalletKeystore.assertFirstNativeLeaderInstallation(wallet,owner,storage);return firstNativeLeaderWallets.get(wallet)!.signal;
  }
  static completeFirstNativeLeaderInstallation(wallet:UnlockedWallet,owner:WalletKeystore,storage:PlatformStorage):void {
    WalletKeystore.assertFirstNativeLeaderInstallation(wallet,owner,storage);firstNativeLeaderWallets.get(wallet)!.installed=true;
  }
  static bindFirstNativeLeaderOriginal(reference:FirstNativeLeaderEnrollment,wallet:UnlockedWallet,signal:AbortSignal,parent:object):void {
    WalletKeystore.assertFirstNativeLeaderEnrollment(reference,wallet,signal);const state=firstNativeLeaderEnrollments.get(reference)!;
    if(!state.installed||!state.installationUsed||state.original)throw new FirstNativeLeaderRefusal('association');state.original=parent;
  }
  static claimFirstNativeLeaderHost(reference:FirstNativeLeaderEnrollment,wallet:UnlockedWallet,parent:object,host:object):void {
    WalletKeystore.assertFirstNativeLeaderEnrollment(reference,wallet);const state=firstNativeLeaderEnrollments.get(reference)!;
    if(state.original!==parent||state.host||!state.installed)throw new FirstNativeLeaderRefusal('association');state.host=host;
  }
  static assertFirstNativeLeaderHost(reference:FirstNativeLeaderEnrollment,wallet:UnlockedWallet,parent:object,host:object):Readonly<FirstOriginalLeaderAdmission> {
    const policy=WalletKeystore.assertFirstNativeLeaderEnrollment(reference,wallet),state=firstNativeLeaderEnrollments.get(reference)!;
    if(state.original!==parent||state.host!==host||!state.installed)throw new FirstNativeLeaderRefusal('association');return policy;
  }
  static consumeFirstNativeLeaderFunding(reference:FirstNativeLeaderEnrollment,wallet:UnlockedWallet,parent:object,host:object,attempt:object):void {
    WalletKeystore.assertFirstNativeLeaderHost(reference,wallet,parent,host);const state=firstNativeLeaderEnrollments.get(reference)!;
    if(state.funding)throw new FirstNativeLeaderRefusal('funding');state.funding=attempt;
  }
  static assertFirstNativeLeaderFunding(reference:FirstNativeLeaderEnrollment,wallet:UnlockedWallet,parent:object,host:object,attempt:object):void {
    WalletKeystore.assertFirstNativeLeaderHost(reference,wallet,parent,host);if(firstNativeLeaderEnrollments.get(reference)!.funding!==attempt)throw new FirstNativeLeaderRefusal('funding');
  }
  static revokeFirstNativeLeaderEnrollment(reference:FirstNativeLeaderEnrollment):void {
    const state=reference&&typeof reference==='object'?firstNativeLeaderEnrollments.get(reference):undefined;if(state)revokeFirstNativeLeaderEnrollment(state);
  }
  static revokeFirstNativeLeaderWallet(wallet:UnlockedWallet):void {const state=firstNativeLeaderWallets.get(wallet);if(state)revokeFirstNativeLeaderEnrollment(state);}

  /** Generates fresh synthetic custody only in the fixed qualification build. */
  async createSyntheticLeaderQualification(password:string,signal:AbortSignal):Promise<SyntheticLeaderCreation> {
    const configuration=currentNativeLeaderFundingQualification();
    if(typeof password!=='string'||password.length<16||password.length>128||!(signal instanceof AbortSignal)||signal.aborted
      ||this.cached!==null||Object.getPrototypeOf(this.storage)!==ChromeLocalStorage.prototype)throw new Error('Synthetic creation input refused.');
    const generation=this.lockGeneration,resources=this.sessionResources.signal;
    await (this.storage as ChromeLocalStorage).assertEmpty();
    if(signal.aborted||this.cached!==null||this.lockGeneration!==generation||this.sessionResources.signal!==resources)throw new Error('Synthetic creation target changed.');
    this.syntheticLeaderOrigin=true;
    const state:SyntheticLeaderCreationState={owner:this,storage:this.storage,configuration,signal,generation,resources,revoked:false,installationUsed:false,fundingUsed:false,cleanup:[],trace:[]};
    const abort=()=>revokeSyntheticLeaderCreation(state);signal.addEventListener('abort',abort,{once:true});syntheticLeaderAttempts.add(state);
    let primary:unknown,caught=false,result:SyntheticLeaderCreation|undefined;
    try{
      if(signal.aborted)abort();
      await this.createWalletMaterial({mnemonic:generateMnemonicPhrase(),password},state);syntheticLeaderCurrent(state);
      const revoke=()=>revokeSyntheticLeaderCreation(state);state.resources.addEventListener('abort',revoke,{once:true});
      let unsubscribe:(()=>void)|undefined;
      state.detach=()=>{for(const detach of [()=>signal.removeEventListener('abort',abort),()=>state.resources.removeEventListener('abort',revoke),()=>{const actual=unsubscribe;unsubscribe=undefined;actual?.();}])try{detach();}catch(error){state.cleanup.push(error);}};
      unsubscribe=this.storage.subscribe(key=>{if(key===KEYSTORE_KEY)revokeSyntheticLeaderCreation(state);});
      if(state.revoked){const actual=unsubscribe;unsubscribe=undefined;try{actual();}catch(error){state.cleanup.push(error);}}
      syntheticLeaderCurrent(state);
      const reference:SyntheticLeaderCreation=Object.freeze({type:'synthetic-leader-creation'});syntheticLeaderCreations.set(reference,state);result=reference;
    }catch(error){caught=true;primary=error;}
    finally{syntheticLeaderAttempts.delete(state);if(caught){revokeSyntheticLeaderCreation(state);try{signal.removeEventListener('abort',abort);}catch(error){state.cleanup.push(error);}}}
    if(caught||state.cleanup.length)throw state.cleanup.length?new AggregateError([...(caught?[primary]:[]),...state.cleanup],'Synthetic wallet creation or retirement refused.'):primary;
    return result!;
  }

  static assertSyntheticLeaderCreation(reference:SyntheticLeaderCreation,owner:WalletKeystore,wallet:UnlockedWallet):void {
    const state=reference&&typeof reference==='object'?syntheticLeaderCreations.get(reference):undefined;
    if(!state||state.owner!==owner||syntheticLeaderCurrent(state)!==wallet)throw new Error('Synthetic leader creation reference refused.');
  }
  static consumeSyntheticLeaderInstallation(wallet:UnlockedWallet,owner:WalletKeystore,storage:PlatformStorage):void {
    const state=syntheticLeaderWallets.get(wallet);
    if(!state||state.owner!==owner||state.storage!==storage||state.installationUsed||syntheticLeaderCurrent(state)!==wallet)throw new Error('Synthetic ledger installation refused.');
    state.installationUsed=true;
  }
  static claimSyntheticLeaderHost(reference:SyntheticLeaderCreation,wallet:UnlockedWallet,host:object):void {
    const state=syntheticLeaderCreations.get(reference);
    if(!state||state.configuration.purpose==='synthetic-native-maker-io'||syntheticLeaderCurrent(state)!==wallet||!state.installationUsed||state.host)throw new Error('Synthetic leader host refused.');
    state.host=host;
  }
  static observeSyntheticLeaderFunding(wallet:UnlockedWallet,label:'signer-entered'|'intent-readback'|'post-entered'|'outcome-readback'):void {
    const state=syntheticLeaderWallets.get(wallet);if(!state)return;
    syntheticLeaderCurrent(state);if(!state.fundingUsed||state.trace.length>=16)throw new Error('Synthetic funding observation refused.');
    state.trace.push(label);
  }
  static syntheticLeaderFundingObservation(reference:SyntheticLeaderCreation,owner:WalletKeystore,wallet:UnlockedWallet):readonly string[] {
    WalletKeystore.assertSyntheticLeaderCreation(reference,owner,wallet);
    return Object.freeze([...syntheticLeaderCreations.get(reference)!.trace]);
  }
  static revokeSyntheticLeaderQualification(wallet:UnlockedWallet):void {
    const state=syntheticLeaderWallets.get(wallet);if(state)revokeSyntheticLeaderCreation(state);
  }
  static assertSyntheticLeaderFunding(reference:SyntheticLeaderCreation,wallet:UnlockedWallet,host:object):Readonly<NativeLeaderFundingQualification> {
    const state=syntheticLeaderCreations.get(reference);
    if(!state||state.configuration.purpose==='synthetic-native-maker-io'||syntheticLeaderCurrent(state)!==wallet||state.host!==host||!state.fundingUsed)throw new Error('Synthetic leader funding is not claimed.');
    return state.configuration;
  }
  static consumeSyntheticLeaderFunding(reference:SyntheticLeaderCreation,wallet:UnlockedWallet,host:object):Readonly<NativeLeaderFundingQualification> {
    const state=syntheticLeaderCreations.get(reference);
    if(!state||state.configuration.purpose==='synthetic-native-maker-io'||syntheticLeaderCurrent(state)!==wallet||state.host!==host||state.fundingUsed)throw new Error('Synthetic leader funding refused.');
    state.fundingUsed=true;return state.configuration;
  }

  /** One explicit native unlock attempt, bound to the original session and backend. */
  captureNativeUnlockAdmission(signal: AbortSignal): NativeUnlockAdmission {
    if (!(signal instanceof AbortSignal) || signal.aborted) throw new NativeUnlockRefusal('canceled');
    const expectedWallet = this.cached;
    if (expectedWallet) this.assertUnlockedWallet(expectedWallet);
    const generation = this.lockGeneration, resources = this.sessionResources.signal;
    const backendEpoch = api.getBackendGeneration(), url = api.getBaseUrl(), style = api.getWalletApiStyle();
    const started = Date.now(), monoStarted = performance.now(), originalExpiry = expectedWallet?.sessionExpiresAtMs;
    let last = started, monoLast = monoStarted, closed = false, revoked = false;
    if (!Number.isSafeInteger(generation) || !Number.isSafeInteger(backendEpoch)
      || !Number.isSafeInteger(started) || started < 0 || !Number.isFinite(monoStarted)
      || (originalExpiry !== undefined && (!Number.isSafeInteger(originalExpiry) || originalExpiry <= started)))
      throw new NativeUnlockRefusal('clock');
    const unsubscribe = this.storage.subscribe(key => { if (key === KEYSTORE_KEY || key === BACKEND_CONFIG_KEY) revoked = true; });
    const abort = () => { revoked = true; close(); };
    const timer = setTimeout(abort, 30000);
    const close = () => {
      if (closed) return; closed = true; clearTimeout(timer);
      try { unsubscribe(); } finally { signal.removeEventListener('abort', abort); }
    };
    signal.addEventListener('abort', abort, { once: true });
    const assertSource = () => {
      if (revoked || signal.aborted) throw new NativeUnlockRefusal('canceled');
      const now = Date.now(), mono = performance.now();
      if (!Number.isSafeInteger(now) || now < last || now - started >= 30000 || !Number.isFinite(mono) || mono < monoLast
        || mono - monoStarted >= 30000 || (originalExpiry !== undefined && (now >= originalExpiry || mono - monoStarted >= originalExpiry - started))) {
        revoked = true; throw new NativeUnlockRefusal('clock');
      }
      last = now; monoLast = mono;
      if (api.getBackendGeneration() !== backendEpoch || api.getBaseUrl() !== url || api.getWalletApiStyle() !== style) {
        revoked = true; throw new NativeUnlockRefusal('backend');
      }
      if (generation !== this.lockGeneration) { revoked = true; throw new NativeUnlockRefusal('session'); }
    };
    const assertBeforeInstall = () => {
      assertSource();
      if (this.cached !== expectedWallet || this.sessionResources.signal !== resources || resources.aborted) {
        revoked = true; throw new NativeUnlockRefusal('session');
      }
      if (expectedWallet) this.assertUnlockedWallet(expectedWallet);
    };
    try {
      assertBeforeInstall();
      const admission: NativeUnlockAdmission = Object.freeze({ type: 'native-unlock-admission' });
      const restoreTarget = this.nativeRestoreTarget, staged = restoreTarget && nativeRestoreTargets.get(restoreTarget);
      if (staged && staged.phase !== 'closed') {
        staged.current();
        if (expectedWallet !== null || staged.phase !== 'staged' || staged.input !== signal || staged.resources !== resources || staged.generation !== generation) return backupFail('restore_unlock_admission');
        staged.phase = 'admitted'; staged.admission = admission;
      }
      nativeUnlockAdmissions.set(admission, { owner: this, wallet: expectedWallet, generation, assertBeforeInstall, assertSource, close,
        ...(staged && staged.phase === 'admitted' ? { restoreTarget } : {}) });
      return admission;
    } catch (error) {
      const target = this.nativeRestoreTarget && nativeRestoreTargets.get(this.nativeRestoreTarget);
      if (target && target.phase !== 'closed') void target.close().catch(() => { /* Shared close retains the retirement failure. */ });
      try { close(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Native unlock admission or retirement failed.'); }
      throw error;
    }
  }

  /** Refuse stale decrypted material before it can replace a newer wallet session. */
  async unlockForNative(password: string, admission: NativeUnlockAdmission): Promise<UnlockedWallet> {
    const state = admission && typeof admission === 'object' ? nativeUnlockAdmissions.get(admission) : undefined;
    if (!state || state.owner !== this) throw new NativeUnlockRefusal('admission');
    nativeUnlockAdmissions.delete(admission);
    let wallet: UnlockedWallet | undefined, installed = false;
    const restore = state.restoreTarget && nativeRestoreTargets.get(state.restoreTarget);
    let finishRestoreUnlock: (() => void) | undefined;
    let restoreUnlockTerminal: Promise<void> | undefined;
    if (restore) { restoreUnlockTerminal = new Promise<void>(resolve => { finishRestoreUnlock = resolve; }); restore.pending.add(restoreUnlockTerminal); }
    try {
      if (restore && (restore.phase !== 'admitted' || restore.admission !== admission)) return backupFail('restore_unlock_admission');
      restore?.current();
      state.assertBeforeInstall();
      const stored = await this.loadKeystore(); state.assertBeforeInstall();
      if (this.followerOnly || (await this.storage.readPresence?.(FOLLOWER_ONLY_MARKER))?.present)
        return followerBackupFail('follower_recovery_only');
      if (!stored || state.wallet && stored.fingerprint !== state.wallet.fingerprint) throw new NativeUnlockRefusal('session');
      wallet = await unlockKeystore(stored, password); state.assertBeforeInstall();
      // Observer retirement must succeed before changing the live wallet.
      state.close(); state.assertBeforeInstall();
      if (restore) { restore.current(); restore.phase = 'installing'; }
      const nextResources = this.revokeSessionResources();
      state.assertSource();
      // Abort listeners run synchronously and may install or lock another session.
      if (this.cached !== null || this.sessionResources.signal !== nextResources || nextResources.aborted
        || this.lockGeneration !== state.generation) throw new NativeUnlockRefusal('session');
      this.cached = wallet; ltcWalletOwners.set(wallet, this); installed = true;
      this.sessionAdmissionReady = true;
      this.sessionAdmissionFingerprint = wallet.fingerprint;
      if (restore) {
        if (restore.phase !== 'installing' || restore.admission !== admission || restore.input.aborted || this.lockGeneration !== restore.generation || this.cached !== wallet || this.sessionResources.signal !== nextResources || nextResources.aborted) return backupFail('restore_unlock_transition');
        restore.wallet = wallet; restore.resources = nextResources; restore.phase = 'bound'; restore.current();
      }
      return wallet;
    } finally {
      try { state.close(); }
      finally {
        if (wallet && !installed) clearUnlockedWallet(wallet);
        if (restore && restoreUnlockTerminal) { restore.pending.delete(restoreUnlockTerminal); finishRestoreUnlock!(); }
        if (restore && restore.phase !== 'bound') await restore.close();
      }
    }
  }

  /** Decrypt the on-disk keystore and cache the result in memory. */
  async unlock(password: string): Promise<UnlockedWallet> {
    const generation = this.lockGeneration;
    if (this.followerOnly || (await this.storage.readPresence?.(FOLLOWER_ONLY_MARKER))?.present)
      return followerBackupFail('follower_recovery_only');
    if (generation !== this.lockGeneration) throw new WalletLockedError();
    const keystore = await this.loadKeystore();
    if (!keystore) {
      throw new Error('No wallet to unlock — create one first.');
    }
    const wallet = await unlockKeystore(keystore, password);
    if ((await this.storage.readPresence?.(FOLLOWER_ONLY_MARKER))?.present) {
      clearUnlockedWallet(wallet); return followerBackupFail('follower_recovery_only');
    }
    if (generation !== this.lockGeneration) {
      clearUnlockedWallet(wallet);
      throw new WalletLockedError();
    }
    this.revokeSessionResources();
    if (generation !== this.lockGeneration) {
      clearUnlockedWallet(wallet);
      throw new WalletLockedError();
    }
    this.cached = wallet;
    this.sessionAdmissionReady = true;
    this.sessionAdmissionFingerprint = wallet.fingerprint;
    ltcWalletOwners.set(wallet, this);
    return wallet;
  }

  /** Verify an operation password without changing the live wallet or deadline. */
  async verifyPassword(password: string, expectedWallet: UnlockedWallet = this.getUnlocked()): Promise<void> {
    if (this.followerOnly) return followerBackupFail('follower_recovery_only');
    this.assertUnlockedWallet(expectedWallet);
    const generation = this.lockGeneration;
    const keystore = await this.loadKeystore();
    if (!keystore || keystore.fingerprint !== expectedWallet.fingerprint) throw new WalletLockedError();
    const temporary = await unlockKeystore(keystore, password);
    try {
      if (generation !== this.lockGeneration) throw new WalletLockedError();
      this.assertUnlockedWallet(expectedWallet);
    } finally {
      clearUnlockedWallet(temporary);
    }
  }

  /** Reveal only to the current session, without replacing it or renewing its expiry. */
  async readRecoveryPhrase(password: string, expectedWallet: UnlockedWallet = this.getUnlocked()): Promise<string> {
    if (this.followerOnly) return followerBackupFail('follower_recovery_only');
    this.assertUnlockedWallet(expectedWallet);
    const generation = this.lockGeneration;
    const keystore = await this.loadKeystore();
    if (!keystore || keystore.fingerprint !== expectedWallet.fingerprint) throw new WalletLockedError();
    const temporary = await unlockKeystore(keystore, password);
    try {
      if (generation !== this.lockGeneration) throw new WalletLockedError();
      this.assertUnlockedWallet(expectedWallet);
      if (!temporary.mnemonic) throw new Error('The encrypted wallet did not contain a recovery phrase.');
      return temporary.mnemonic;
    } finally {
      clearUnlockedWallet(temporary);
    }
  }

  /** An approval belongs to this exact live session, never a later unlock. */
  assertUnlockedWallet(expectedWallet: UnlockedWallet): void {
    if (this.followerOnly) {
      if (this.cached !== expectedWallet || this.followerWallet !== expectedWallet || !hasCompleteSigningMaterial(expectedWallet)
        || (expectedWallet.sessionExpiresAtMs !== undefined && Date.now() >= expectedWallet.sessionExpiresAtMs)) throw new WalletLockedError();
      return;
    }
    if (this.getUnlocked() !== expectedWallet) throw new WalletLockedError();
  }

  /**
   * Drop the cached unlocked state. The on-disk keystore stays.
   * Zeroes the seed buffer before releasing.
   */
  async lock(): Promise<void> {
    this.lockGeneration += 1;
    if (this.cached) clearUnlockedWallet(this.cached);
    this.cached = null;
    this.followerWallet = null;
    this.revokeSessionResources();
  }

  /** Wipe the keystore entirely. Use for "forget wallet" / re-import. */
  async destroy(): Promise<void> {
    if (this.followerOnly || (await this.storage.readPresence?.(FOLLOWER_ONLY_MARKER))?.present)
      return followerBackupFail('follower_recovery_only');
    if (Object.getPrototypeOf(this.storage) === ChromeLocalStorage.prototype) {
      if (!globalThis.navigator?.locks) throw new Error('Forgetting this wallet requires the wallet profile lock.');
      return navigator.locks.request(WALLET_SPEND_PROFILE_LOCK, {mode:'exclusive',ifAvailable:true}, async lock => {
        if (!lock) throw new Error('The wallet profile is busy. Try forgetting the wallet again.');
        if (this.followerOnly || (await this.storage.readPresence?.(FOLLOWER_ONLY_MARKER))?.present)
          return followerBackupFail('follower_recovery_only');
        await this.lock();
        await this.storage.remove(KEYSTORE_KEY);
      });
    }
    await this.lock();
    await this.storage.remove(KEYSTORE_KEY);
  }

  /**
   * Rotate the password protecting the keystore. Decrypts with the
   * current password (verifying it via the AEAD tag), re-encrypts
   * the same mnemonic under a freshly-derived key from the new
   * password + a NEW salt, and writes the new ciphertext to storage.
   *
   * Throws `InvalidPasswordError` on wrong current password (same
   * as `unlock`), so callers can render the same "wrong password"
   * UX. Throws if no wallet exists.
   *
   * Before the keystore write, failures leave the old envelope intact.
   * A write/readback failure may mean the new password already took effect;
   * retain both passwords until a fresh unlock confirms the durable envelope.
   * Legacy ciphertext is retired only after the new encrypted capsule is read
   * back and unlocked. A later retirement failure preserves recoverable v3
   * custody and can be retried without discarding the legacy beacon.
   *
   * Leaves the in-memory cached wallet alone: the unlocked
   * `UnlockedWallet` doesn't depend on the encryption key, only on
   * the underlying mnemonic. Subsequent `unlock()` calls require
   * the new password.
   *
   * Iterations default to `PBKDF2_ITERATIONS` (600_000) for the new
   * keystore; the rotation is also the path forward for legacy
   * v0.2.x wallets that were created at 100_000 iterations, if we
   * ever wire an opportunistic re-encrypt on first unlock.
   */
  async changePassword(args: {
    currentPassword: string;
    newPassword: string;
    iterations?: number;
  }): Promise<void> {
    if (Object.getPrototypeOf(this.storage) === ChromeLocalStorage.prototype) {
      if (!globalThis.navigator?.locks) throw new Error('Password rotation requires the wallet profile lock.');
      return navigator.locks.request(WALLET_SPEND_PROFILE_LOCK, {mode: 'exclusive', ifAvailable: true}, lock => {
        if (!lock) throw new Error('The wallet profile is busy. Try password rotation again.');
        return this.changePasswordMaterial(args);
      });
    }
    return this.changePasswordMaterial(args);
  }
  private async changePasswordMaterial(args: {currentPassword: string; newPassword: string; iterations?: number}): Promise<void> {
    const generation = this.lockGeneration, cached = this.cached;
    const current = () => {if (generation !== this.lockGeneration || cached !== this.cached) throw new WalletLockedError();};
    const keystore = await this.loadKeystore(); current();
    if (!keystore) {
      throw new Error('No wallet to change password on — create one first.');
    }
    if (!args.newPassword) {
      throw new Error('New password must be non-empty');
    }
    // Verify current password by decrypting (throws InvalidPasswordError
    // on AEAD mismatch). We discard the decrypted wallet: the caller
    // doesn't need it; in-memory state stays whatever it was.
    const legacy = await this.storage.get<Record<string, unknown>>('walletState'); current();
    const legacyBefore = canonicalJson(legacy);
    const unlocked = await unlockKeystore(keystore, args.currentPassword);
    let writeAttempted = false;
    try {
    current();
    // Sanity: `unlockKeystore` is the fresh-unlock path and must
    // populate `mnemonic` + `seed`. The optional-on-the-type marker
    // exists for the session-cache restore path; we never hit that
    // here. Throwing turns an invariant violation into a clear
    // error instead of a `String(undefined)` keystore corruption.
    if (!unlocked.mnemonic || !unlocked.seed) {
      throw new Error(
        'changePassword: unlockKeystore returned a wallet without mnemonic/seed (invariant violation)',
      );
    }
      const savedCapsule = retainedLegacyCiphertexts.get(unlocked), topCapsule = legacyCiphertextCapsule(legacy);
      if (savedCapsule !== undefined && topCapsule !== undefined && savedCapsule !== topCapsule)
        throw new Error('A different retained legacy ciphertext needs separate recovery. Nothing was replaced.');
      const capsule = savedCapsule ?? topCapsule;
      const next = await createKeystoreMaterial(unlocked.mnemonic, args.newPassword, args.iterations ?? PBKDF2_ITERATIONS, capsule); current();
      // Preserve creation timestamp + fingerprint so backend dedupe
      // and birthday-restore behaviour don't shift just because the
      // user rotated their password. Only the encryption envelope
      // changes.
      const preserved: EncryptedKeystore = {
        ...next,
        fingerprint: keystore.fingerprint,
        createdAt: keystore.createdAt,
      };
      if (canonicalJson(await this.loadKeystore()) !== canonicalJson(keystore) || canonicalJson(await this.storage.get('walletState')) !== legacyBefore)
        throw new Error('Wallet storage changed before password rotation.');
      current(); writeAttempted = true; await this.storage.set(KEYSTORE_KEY, preserved); current();
      const back = await this.loadKeystore(); current();
      if (canonicalJson(back) !== canonicalJson(preserved)) throw new Error('Password rotation needs an exact encrypted-wallet readback.');
      const proof = await unlockKeystore(back!, args.newPassword);
      try {
        current();
        if (proof.mnemonic !== unlocked.mnemonic || proof.fingerprint !== unlocked.fingerprint || retainedLegacyCiphertexts.get(proof) !== capsule)
          throw new Error('Password rotation did not retain the exact wallet and legacy ciphertext.');
        if (topCapsule !== undefined) {
          if (canonicalJson(await this.loadKeystore()) !== canonicalJson(preserved) || canonicalJson(await this.storage.get('walletState')) !== legacyBefore)
            throw new Error('Wallet storage changed before legacy ciphertext retirement.');
          current(); const beacon = {...legacy}; delete beacon.encryptedSeed; delete beacon.encryptedBip39Seed;
          await this.storage.set('walletState', beacon); current();
          if (canonicalJson(await this.storage.get('walletState')) !== canonicalJson(beacon) || canonicalJson(await this.loadKeystore()) !== canonicalJson(preserved))
            throw new Error('Legacy ciphertext retirement needs an exact readback.');
          current();
        }
      } finally { clearUnlockedWallet(proof); }
    } catch (error) {
      if (writeAttempted) throw new Error('The wallet write or readback could not be confirmed. Keep both your current and new passwords until a fresh unlock confirms which password works. Do not remove your legacy recovery data.', {cause: error});
      throw error;
    } finally {
      // Zero the temporarily-decrypted seed bytes even on the
      // success path: we held a plaintext seed for the duration
      // of the rotation, and it should not outlive this call.
      clearUnlockedWallet(unlocked);
    }
  }

  /** Get the cached unlocked wallet, or throw `WalletLockedError`. */
  getUnlocked(): UnlockedWallet {
    if (this.followerOnly) throw new WalletLockedError();
    if (!this.cached || !hasCompleteSigningMaterial(this.cached)
      || (this.cached.sessionExpiresAtMs !== undefined && Date.now() >= this.cached.sessionExpiresAtMs)) {
      if (this.cached) clearUnlockedWallet(this.cached);
      this.cached = null;
      this.revokeSessionResources();
      throw new WalletLockedError();
    }
    return this.cached;
  }

  private async loadKeystore(): Promise<EncryptedKeystore | null> {
    const raw = await this.storage.get(KEYSTORE_KEY);
    if (!raw) return null;
    if (
      typeof raw !== 'object' ||
      raw === null ||
      typeof (raw as { version?: unknown }).version !== 'number'
    ) {
      throw new Error('Stored keystore is malformed.');
    }
    return raw as EncryptedKeystore;
  }
}

// The BIP39 predicate is pure for an immutable string. Mutable authority is checked separately.
const validatedWalletMnemonics = new WeakMap<UnlockedWallet, string>();
function walletMnemonicValid(wallet: UnlockedWallet): boolean {
  const mnemonic = wallet.mnemonic;
  if (typeof mnemonic !== 'string') {
    validatedWalletMnemonics.delete(wallet);
    return false;
  }
  if (validatedWalletMnemonics.get(wallet) === mnemonic) return true;
  validatedWalletMnemonics.delete(wallet);
  if (!isValidMnemonic(mnemonic)) return false;
  validatedWalletMnemonics.set(wallet, mnemonic);
  return true;
}

/** Complete authority for advertised operations, fresh or restored. */
export function hasCompleteSigningMaterial(wallet: UnlockedWallet): boolean {
  if (!derivedKeysUsable(wallet.keys)) {
    validatedWalletMnemonics.delete(wallet);
    return false;
  }
  if (walletMnemonicValid(wallet)
    && wallet.seed instanceof Uint8Array && wallet.seed.length === 64
    && wallet.seed.some((byte) => byte !== 0)) return true;
  return sessionSecretsUsable(wallet.sessionSecrets, wallet.fingerprint);
}

/** Reject truncated roots and any BIP32 root outside its intended subtree. */
export function sessionSecretsUsable(raw: unknown, fingerprint: string): raw is SessionSecrets {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as SessionSecrets;
  const bytes = (v: unknown, length: number): boolean =>
    v instanceof Uint8Array && v.length === length && v.some((byte) => byte !== 0);
  for (const asset of ['btc', 'ltc'] as const) {
    if (!bytes(s[asset]?.privateKey, 32) || !bytes(s[asset]?.chainCode, 32)) return false;
  }
  if (!bytes(s.grin?.extendedPrivateKey, 64) || !bytes(s.grin?.legacyExtendedPrivateKey, 64)
    || !bytes(s.grin?.slatepackSecret, 32) || typeof s.grin?.slatepackAddress !== 'string'
    || !s.grin.slatepackAddress.startsWith('grin1') || !/^[0-9a-f]{64}$/.test(s.grin.rewindHash)) return false;
  if (!s.nostr || s.nostr.fingerprint !== fingerprint || !bytes(s.nostr.vaultKey, 32)) return false;
  try {
    for (const [root, index] of [
      [s.nostr.identityRoot, 1237], [s.nostr.originRoot, 4], [s.nostr.appEncryptionRoot, 3],
    ] as const) {
      const node = HDKey.fromExtendedKey(root);
      if (!node.privateKey || node.depth !== 2 || node.index !== 0x80000000 + index) return false;
      node.wipePrivateData();
    }
  } catch { return false; }
  return true;
}

/** Revoke shared wallet references as well as the keystore's own reference. */
function clearUnlockedWallet(wallet: UnlockedWallet): void {
  retainedLegacyCiphertexts.delete(wallet);
  validatedWalletMnemonics.delete(wallet);
  wallet.seed?.fill(0);
  delete wallet.seed;
  delete wallet.mnemonic;
  zeroKeysIfPossible(wallet.keys);
  if (wallet.sessionSecrets) {
    const secrets = wallet.sessionSecrets;
    for (const bytes of [
      secrets.btc?.privateKey, secrets.btc?.chainCode,
      secrets.ltc?.privateKey, secrets.ltc?.chainCode,
      secrets.grin?.extendedPrivateKey, secrets.grin?.legacyExtendedPrivateKey,
      secrets.grin?.slatepackSecret, secrets.nostr?.vaultKey,
    ]) {
      if (bytes instanceof Uint8Array) bytes.fill(0);
    }
    if (secrets.nostr) {
      secrets.nostr.identityRoot = '';
      secrets.nostr.originRoot = '';
      secrets.nostr.appEncryptionRoot = '';
    }
    delete wallet.sessionSecrets;
  }
  delete wallet.sessionExpiresAtMs;
}

function zeroKeysIfPossible(keys: DerivedKeys): void {
  const tryFill = (b: Uint8Array | undefined): void => {
    if (b) {
      try {
        b.fill(0);
      } catch {
        /* immutable typed array: best effort only */
      }
    }
  };
  tryFill(keys.btc?.privateKey);
  tryFill(keys.ltc?.privateKey);
  tryFill(keys.xmr?.privateSpendKey);
  tryFill(keys.xmr?.privateViewKey);
  tryFill(keys.wow?.privateSpendKey);
  tryFill(keys.wow?.privateViewKey);
  tryFill(keys.grin?.privateKey);
  tryFill(keys.nostr?.privateKey);
  tryFill(keys.nostr?.publicKey);
  tryFill(keys.enc?.xmr.seed);
  tryFill(keys.enc?.wow.seed);
}
