/** Fixed wallet-shell internals. Re-export the canonical core objects without another authority instance. */
export { grinProviderGeneration, utxoProviderGeneration } from '../chain/registry';
export { smirkBackendBinding } from '../chain/smirk-backend';
export { slatepackChannelBinding } from '../payments/slatepack-channel';
export { canonicalJson } from '../state/session-state';
export type { BoundedReadOptions } from '../api/client';
export { GrinSessionStore } from '../payments/grin-session-store';
export {
  GrinSessionRefusal, grinObservationRetires, grinReservationProjection, grinSessionSummary, grinSessionSignedDigest,
  grinSessionReplyDigest, grinSessionDigest,
} from '../payments/grin-session';
export type {
  GrinSessionCodec, GrinSessionOriginal, GrinSessionRef, GrinSessionRecord,
  GrinSessionSummary, GrinResponderPreparation, GrinReservationObservation,
} from '../payments/grin-session';
export { createProtocolBridgeHost, createProtocolLeaderSibling, createProtocolFollowerSibling } from '../swaps/basicswap/protocol-bridge-host';
export type { ProtocolBridgeHost } from '../swaps/basicswap/protocol-bridge-host';
export { ltcLedgerNamespace, LTC_SPEND_LEDGER_INSTALLATION_ENABLED } from '../payments/utxo-spend-ledger';

export type { CreatedLeaderBinding, CreatedLeaderTerms } from '../swaps/basicswap/protocol-bridge-host';
export type { ProtocolUnsignedRef, ProtocolUnsignedReceipt } from '../payments/utxo-spend-ledger';

export { captureNativeRecoveryCatalog } from '../swaps/basicswap/protocol-bridge-host';
export type { NativeRecoveryCatalogAccess } from '../swaps/basicswap/protocol-bridge-host';
export type { NativeRecoveryPage, NativeRecoveryPageCursor } from '../swaps/basicswap/protocol-recovery-catalog';
export { NativeRecoveryRefusal, validateRecoveryDescriptor, nativeRecoveryLocatorId } from '../swaps/basicswap/protocol-recovery';
export type { NativeRecoveryLocator, NativeRecoveryDescriptor } from '../swaps/basicswap/protocol-recovery';
export { SettlementStore } from '../swaps/basicswap/settlement-store';
export type { SettlementRecoverySummary, SettlementRecoverySummaryResult } from '../swaps/basicswap/settlement-store';
export { validateSettlementPolicy, validateSettlementDescriptor, SettlementRefusal } from '../swaps/basicswap/settlement-record';
export { createSettlementActionCapability, claimSettlementAction, observeSettlementAction,
  openLeaderSettlement, observeLeaderSettlement, revokeLeaderSettlement, closeLeaderSettlement,
  loadLeaderSettlement, readbackLeaderSettlement, compareReplaceLeaderSettlement, completeLeaderSettlement,
} from '../swaps/basicswap/protocol-bridge-host';
export type { NativeSettlementHost, SettlementAction, SettlementActionCapability, SettlementActionGrant,
  NativePreparedFundingBinding } from '../swaps/basicswap/protocol-bridge-host';
export { readHistoricalSettlementPair, openHistoricalLeaderSettlement, openSyntheticHistoricalLeaderSettlement, openCreatedColdHistoricalLeaderSettlement, registerSettlementWowWatch, discoverSettlementWowDeposits, observeSettlementLtc,
  readSettlementWowEvidence, dispatchSettlementEffect } from '../swaps/basicswap/protocol-bridge-host';
export { previewLeaderFunding } from '../swaps/basicswap/protocol-bridge-host';

export {completeExactFundingRetry,settlementFundingIdentity} from '../swaps/basicswap/protocol-bridge-host';
export type {NativeExactFundingRetryBinding} from '../swaps/basicswap/protocol-bridge-host';

export { settlementBackendIdentity } from '../swaps/basicswap/settlement-runtime';

export { WOW_SPEND_LEDGER_INSTALLATION_ENABLED, assertPrivacySpendAdmission, assertDistinctPrivacySweepSource, assertDistinctWowSweepSource } from '../payments/wow-spend-ledger';
export type { WowSpendAdmission } from '../payments/wow-spend-ledger';
export { WowLedgerRefusal } from '../payments/wow-spend-ledger-record';

export { collectLeaderSettlementBackupComponents, leaderSettlementBackupSnapshot } from '../swaps/basicswap/protocol-bridge-host';
export { backupMetadata, validateNativeSettlementBackupBundle, NATIVE_SETTLEMENT_BACKUP_ALGORITHM, NativeSettlementBackupRefusal } from '../swaps/basicswap/settlement-backup';
export type { NativeSettlementBackupBundle, NativeSettlementBackupMetadata } from '../swaps/basicswap/settlement-backup';

// Readonly restart verification only. Import authority and decoded components stay private.
export { consumeNativeSettlementRestartProbe, consumeNativeSettlementMultiRestartProbe, confirmNativeSettlementMultiRestartCase, trackNativeSettlementRestartProbe,
  verifyNativeSettlementRestartRows, completeNativeSettlementRestart, closeNativeSettlementRestart } from '../swaps/basicswap/settlement-restore';
export type { NativeSettlementRestartRef, NativeSettlementRestartProjection } from '../swaps/basicswap/settlement-restore';
export {captureNativeOriginalChildProof,closeNativeOriginalChildProof} from '../swaps/basicswap/protocol-bridge-host';
export { lwsProviderGeneration } from '../chain/registry';

// Fixed dedicated recovery entry uses this canonical compiled Core route only.
export { restoreNativeSettlement } from '../swaps/basicswap/settlement-restore';
export type { NativeSettlementRestoreExpected } from '../swaps/basicswap/settlement-restore';

// Original-host recovery file data only. These references do not authorize funding.
export { captureLeaderReadyBackupExport, consumeLeaderReadyBackupArchive, discardLeaderReadyBackupExport,
  prepareLeaderReadyBackupFile, saveLeaderReadyBackupFile, reopenLeaderReadyBackupFile,
  verifyLeaderReadyBackupFile, leaderReadyBackupFileView, closeLeaderReadyBackupFile } from '../swaps/basicswap/protocol-bridge-host';
export type { LeaderReadyBackupExport, LeaderReadyBackupFile, LeaderReadyBackupVerifiedData } from '../swaps/basicswap/protocol-bridge-host';

// Fixed original-controller funding continuity; release admission remains independently closed.
export {beginLeaderFundingWatch,finishLeaderFundingWatch,bindLeaderFundingLease,abandonLeaderFundingContinuity} from '../swaps/basicswap/protocol-bridge-host';
export type {LeaderFundingContinuity} from '../swaps/basicswap/protocol-bridge-host';

// Readonly final-denial diagnostics, with no release or spending authority.
export {projectInitialFundingReleaseRefusal} from '../swaps/basicswap/protocol-bridge-host';
export type {InitialFundingReleaseRefusal} from '../swaps/basicswap/protocol-bridge-host';

// Pure recipient verification; the wallet owner supplies authenticated native identity and RAM-only keys.
export {verifyHistoricalNativeWowCredit,nativeWowCreditFailure,NATIVE_WOW_RECIPIENT_CONFIRMATIONS} from '../swaps/basicswap/native-wow-recipient-credit';

export { currentForwardFollowerCampaign, type ForwardFollowerCampaign } from './native-forward-follower-campaign';

export {captureLeaderPendingBackupProof,readLeaderPriorBackupCases,requestsCreatedArchiveFile,leaderCreatedRecoveryRequest,claimLeaderCreatedContinuity,beginLeaderCreatedFundingWatch,type LeaderCreatedContinuityData,prepareLeaderCreatedArchiveFile,verifyLeaderCreatedArchiveFile,captureLeaderReadyMultiBackupExport,consumeLeaderReadyMultiBackupArchive,discardLeaderReadyMultiBackupExport,prepareLeaderReadyMultiBackupFile,verifyLeaderReadyMultiBackupFile,beginLeaderMultiFundingWatch,observeHistoricalSettledSources,observeNativeRetainedHistory,inspectNativeRetainedHistoryHolds,closeNativeSettledSourceProof} from '../swaps/basicswap/protocol-bridge-host';
export type {LeaderReadyMultiBackupExport,LeaderReadyMultiBackupVerifiedData,NativeSettledSourceProof,NativeRetainedHistoryProof,NativeRetainedHistoryRow,NativePriorCaseProof} from '../swaps/basicswap/protocol-bridge-host';

export { WALLET_SPEND_PROFILE_LOCK } from '../payments/utxo-spend-ledger';
