/// <reference path="./protocol-owner-wasm.d.ts" />
/// <reference path="./native-swap-product-config.d.ts" />
import {nativeSwapFees} from './native-swap-fees';
import type {FollowerBackupFolder} from '../../../core/dist/swaps/basicswap/follower-backup-folder.js';
import { extensionPageOk } from '../../../core/dist/internal/extension-page.js';
import {swapApprovalDescription} from './native-swap-approval-copy';
import {readNativeSwapRecoverySourcePolicy} from './native-swap-policy';
import {reversePreentryCanceled} from './native-reverse-preentry-cancel';
import { readLeaderSettlementFundingPhase, bindHistoricalLeaderRecipient, observeHistoricalLeaderSweep, observeHistoricalLeaderFunding, observeHistoricalLeaderClaim, type NativeHistoricalRecipientBinding, clearSettlementWowDiagnostic, takeSettlementWowDiagnostic } from '../../../core/dist/swaps/basicswap/protocol-bridge-host.js';
import { wowEvidenceNativeDiagnostic, type WowEvidenceDiagnostic } from '../../../core/dist/swaps/basicswap/settlement-wow-diagnostic.js';
import {verifyHistoricalNativePrivacyCredit} from '../../../core/dist/swaps/basicswap/native-wow-recipient-credit.js';
import {nativeWowCreditFailure,NATIVE_WOW_RECIPIENT_CONFIRMATIONS} from '@smirk/core/internal/wallet-authority';
import {captureReverseHistoricalSource} from './native-reverse-historical-source';
import {validateSettlementDescriptor} from '../../../core/dist/swaps/basicswap/settlement-record.js';
import { INITIAL_ACTIVE_FOLLOWER_ENABLED } from './native-follower-activation';
import {currentOrdinaryFollowerAdmission,currentHistoricalFollowerSupport} from './native-ordinary-follower-source';
import { ensureOrdinarySwapEnrollment } from './ordinary-swap-enrollment';
import {REVERSE_PRODUCT_SELECTOR} from './native-swap-product-policy';
import {createReverseMakerOwnerCapability,deriveReverseMakerDescriptor,createReverseMakerStageCapability,reverseOwnerChild,retireReverseOwnerCapability,prepareNativeReverseOriginVerifier,createReverseRequesterOwnerCapability,deriveReverseRequesterDescriptor,createReverseLeaderPreparationCapability,type ReverseOwnerCapability} from '../../../core/dist/swaps/basicswap/protocol-reverse-owner.js';
import {currentOrdinaryReverseMakerAdmission,currentHistoricalReverseMakerSupport,currentOrdinaryReverseRequesterAdmission,currentHistoricalReverseRequesterSupport,assertOrdinaryReverseMakerTerms,assertOrdinaryReverseRequesterTerms} from '../../../core/dist/internal/native-ordinary-reverse-admission.js';
import {activePrivateBrowserCandidate,currentPrivateBrowserCandidatePin,assertPrivateBrowserRequesterWallet} from '../../../core/dist/internal/native-private-browser-candidate.js';
import {selectedPrivateC8ReadyHistory} from '../../../core/dist/internal/native-private-c8-history.js';
import {readNativeReverseSourcePolicy} from './native-reverse-source';
import {isActionPopup} from './surface';
import {swapSuspendsOnBlur} from './swap-focus-policy';
import { assertOrdinaryLeaderTerms,ordinaryLeaderArtifactMatches,ordinaryLeaderActionProjection,type OrdinaryLeaderAdmission,type OrdinaryLeaderSupport,type OrdinaryFundingPhase } from './native-ordinary-leader-admission';
import {ORDINARY_LEADER_BUILD_SURFACE,currentOrdinaryLeaderAdmission,currentHistoricalLeaderSupport} from './native-ordinary-leader-source';
import { nativeSwapSettlementView } from './native-swap-settlement-view';
import { makerSettlementRequest } from './native-maker-settlement-policy';
import {privateWowDiscoveryAllowed,wowDepositCandidates,wowDepositDiscoveryBinding,currentWowDepositCandidates} from './native-wow-deposit-discovery';
import {admitAfterPrivateDepositSourceHint,isPrivateDepositSourceHintWaiting} from './native-deposit-source-hint';
import { Button, type NativeSwapSettlementRequest, type NativeSwapSettlementActionName } from '@smirk/ui';
import type { WowSpendAdmission, WowSpendOperationSummary, WowSignedBroadcastSummary } from '../../../core/dist/payments/wow-spend-ledger.js';
import { observeFollowerClaimCredit, refreshFollowerFunding, createNativeFollowerWowFundingBinding, completeFollowerC1Reservation, completeFollowerSignedDeposit,
  captureFollowerRecoveryAction, executeFollowerRecoveryAction, prepareNativeFollowerOriginVerifier, retireNativeFollowerFundingOrigin,
  prepareFollowerRecovery as prepareFixedFollowerRecovery, prepareFollowerRecoveryBackupFile, saveFollowerRecoveryBackupFile,
  reopenFollowerRecoveryBackupFile, verifyFollowerRecoveryBackupFile, closeFollowerRecoveryBackupFile, followerRecoveryBackupFileView,
  type FollowerClaimCredit, type CreatedFollowerTerms, type CreatedLeaderTerms, type FollowerFundingActionScope, type FollowerEconomicAction, type FollowerRecoveryBackupFile } from '../../../core/dist/swaps/basicswap/protocol-bridge-host.js';
import { nativeFollowerBackupSourceFacts, nativeFollowerRecoveryMetadata, type NativeFollowerRecoveryMetadata, type NativeFollowerBackupSource } from '../../../core/dist/swaps/basicswap/follower-backup.js';
import { currentFirstNativeLeaderAdmission, FirstNativeLeaderRefusal, nativeLeaderApprovalCommitment, type FirstNativeLeaderAdmission } from '../../../core/dist/internal/native-first-leader-admission.js';
import { currentFirstDesktopLeaderAdmission } from '../../../core/dist/internal/native-first-desktop-leader-admission.js';
import type { FirstOriginalLeaderAdmission } from '../../../core/dist/internal/first-original-leader-admission.js';
import { currentNativeLeaderFundingQualification, currentSyntheticHistoricalSettlementQualification, assertSyntheticHistoricalSettlementBinding } from '../../../core/dist/internal/native-leader-funding-qualification.js';
import { WalletKeystore, type SyntheticLeaderCreation, type FirstNativeLeaderEnrollment } from '../../../core/dist/keystore.js';
import { assertFirstNativeLeaderOriginal, bindFirstNativeLeaderOriginal, claimFirstNativeLeaderHost, claimSyntheticLeaderQualificationHost } from '../../../core/dist/swaps/basicswap/protocol-bridge-host.js';
/** Foreground-owned native swap journals and settlement operations. */
import { render } from 'preact';
import { readyBackupMetadata, assertBackupMetadataUnchanged, nativeBackupArtifactSource } from './native-settlement-backup-export';
import { TakerWatchReviewPending } from './native-watch-consent';
import { NativeSwapForeground, NativeSwapForegroundRefusal, type NativeSwapForegroundScope } from './native-swap-foreground';
import {NativeMakerIssuedFrames as MakerFrames} from './native-maker-issued-frames';
import { NativeMakerCoordinator, type NativeMakerPublication, type NativeMakerCachedFrame, type NativeMakerIo } from './native-maker-coordinator';
import { NATIVE_PEER_LISTEN_SECONDS, NATIVE_PEER_LISTEN_MAX_SECONDS, NativeMakerRelay, nativeMakerRelaySelection, type NativeMakerRelayListener } from './native-maker-relay';
import { assertFirstMakerConstraints, assertFirstMakerFundingCaps, makerWowTip, makerWowFeeQuote, assertMakerOrigin, makerSweepFeeCap, makerSettlementPolicy, assertMakerInitialFundingAdmission, NativeMakerSettlementPolicyRefusal } from './native-maker-settlement-policy';
import { sha256 } from '@noble/hashes/sha256';
import { hkdf } from '@noble/hashes/hkdf';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { LEGACY_NATIVE_CHAIN_PAIR, nativeOfferAmountsAccepted, nativePairAlgorithm, nativePairCompletionBudgetSeconds, nativeChainPair, nativePairFromDirection, type NativeChainPair, type NativePairDirection, type NativePrivacyAsset, type NativeUtxoAsset, api, chainProviders, ChromeLocalStorage, readEffectiveBackendConfig, BACKEND_CONFIG_KEY, createUtxoSpendPlan, estimateP2wpkhVsize, deriveBip84AccountXpub, deriveBip84KeyAt, type LtcSpendPlan, type LtcSpendLease, type LtcSpendOperation, type UnlockedWallet } from '@smirk/core';
import { Address, OutScript, Transaction, p2wpkh } from '@scure/btc-signer';
import { storage, walletKeystore } from './singletons';
import { ensureSessionSecrets } from './session-signing';
import { SettlementStore, validateSettlementPolicy, createSettlementActionCapability, readHistoricalSettlementPair, openHistoricalLeaderSettlement, openSyntheticHistoricalLeaderSettlement, openCreatedColdHistoricalLeaderSettlement, closeLeaderSettlement, previewLeaderFunding, completeExactFundingRetry, settlementFundingIdentity,
  claimSettlementAction as claimFixedSettlementAction, observeSettlementAction as observeFixedSettlementAction, observeLeaderSettlement,
  captureLeaderReadyBackupExport, consumeLeaderReadyBackupArchive, discardLeaderReadyBackupExport,
  captureLeaderPendingBackupProof,readLeaderPriorBackupCases,requestsCreatedArchiveFile,leaderCreatedRecoveryRequest,claimLeaderCreatedContinuity,beginLeaderCreatedFundingWatch,type LeaderCreatedContinuityData,prepareLeaderCreatedArchiveFile,verifyLeaderCreatedArchiveFile,captureLeaderReadyMultiBackupExport,consumeLeaderReadyMultiBackupArchive,discardLeaderReadyMultiBackupExport,prepareLeaderReadyMultiBackupFile,verifyLeaderReadyMultiBackupFile,beginLeaderMultiFundingWatch,observeHistoricalSettledSources,observeNativeRetainedHistory,inspectNativeRetainedHistoryHolds,closeNativeSettledSourceProof,
  type LeaderReadyMultiBackupExport,type LeaderReadyMultiBackupVerifiedData,type NativePriorCaseProof,type NativeRetainedHistoryRow,
  prepareLeaderReadyBackupFile, saveLeaderReadyBackupFile, reopenLeaderReadyBackupFile, verifyLeaderReadyBackupFile,
  closeLeaderReadyBackupFile, leaderReadyBackupFileView, canonicalJson, NativeSettlementBackupRefusal, type NativeSettlementBackupBundle,
  type LeaderReadyBackupExport, type LeaderReadyBackupFile, type LeaderReadyBackupVerifiedData, type LeaderFundingContinuity,
  beginLeaderFundingWatch, finishLeaderFundingWatch, bindLeaderFundingLease, abandonLeaderFundingContinuity, projectInitialFundingReleaseRefusal, type InitialFundingReleaseRefusal,
  type SettlementAction, type SettlementActionCapability, type SettlementActionGrant, type NativeSettlementHost, type SettlementRecoverySummaryResult,
} from '@smirk/core/internal/wallet-authority';
import {utxoLedgerNetwork,utxoLedgerNamespace} from '../../../core/dist/payments/utxo-spend-ledger.js';
import {utxoAddressAt} from '@smirk/core';
import {leaderOwnership, readLeaderFunding, type LeaderOwnership} from './native-leader-funding';
import { signUtxoSessionTransaction } from './utxo-session-signing';
import { backendScope } from './backend-generation';
import { authorizeOperation, authorizeSwapSettlement } from './operation-auth';
import { automaticSettlementActive } from './automatic-settlement';
import { captureNativeRecoveryCatalog, type NativeRecoveryCatalogAccess, NativeRecoveryRefusal, validateRecoveryDescriptor, type NativeRecoveryLocator, type NativeRecoveryPage, type NativeRecoveryPageCursor, smirkBackendBinding, utxoProviderGeneration, createProtocolBridgeHost, createProtocolLeaderSibling, createProtocolFollowerSibling, type CreatedLeaderBinding, type ProtocolUnsignedRef, type ProtocolUnsignedReceipt, type ProtocolBridgeHost } from '@smirk/core/internal/wallet-authority';
import { LTC_SPEND_LEDGER_INSTALLATION_ENABLED, WOW_SPEND_LEDGER_INSTALLATION_ENABLED, currentForwardFollowerCampaign, type ForwardFollowerCampaign } from '@smirk/core/internal/wallet-authority';

import { settlementBackendIdentity, consumeNativeSettlementRestartProbe, consumeNativeSettlementMultiRestartProbe, confirmNativeSettlementMultiRestartCase, captureNativeOriginalChildProof, closeNativeOriginalChildProof, trackNativeSettlementRestartProbe, verifyNativeSettlementRestartRows, completeNativeSettlementRestart, closeNativeSettlementRestart, lwsProviderGeneration, type NativeSettlementRestartRef, type NativeSettlementRestartProjection } from '@smirk/core/internal/wallet-authority';

type Cause = 'deposit-preparation-stopped' | 'arguments' | 'wallet' | 'backend' | 'clock' | 'foreground' | 'canceled' | 'password' | 'entropy' | 'capability' | 'artifact' | 'storage' | 'peer' | 'busy' | 'retirement';
type SessionFailure = 'unknown'|'clock-read'|'wall-value'|'wall-rollback'|'monotonic-value'|'monotonic-rollback'|'owner-monotonic-expired'|'owner-wall-expired'|'wallet-expired'|'stage-wall-expired'|'stage-monotonic-expired'|'stage-timer-fired'|'owner-timer-fired'|'wallet-signal'|'controller-aborted'|'wallet-generation'|'wallet-identity'|'wallet-check'|'backend'|'foreground';
interface ContinuationDiagnostic {readonly firstSubcause:SessionFailure;readonly cleanupFailed:boolean}
const continuationFailures=new WeakMap<object,{primary:unknown;cleanup:unknown;normalization:unknown;normalizationFailed:boolean;snapshot:ContinuationDiagnostic}>();
type ProtocolEvidenceDiagnostic=WowEvidenceDiagnostic|'wow-evidence-source-confirmations';
const evidenceFailures=new WeakMap<object,ProtocolEvidenceDiagnostic>();
const fundedPreparationFailures=new WeakMap<object,SessionFailure>();
// Only fixed refusal stages cross the private capture boundary.
export type BackupPreparationRefusal = 'owner'|'metadata'|'artifact'|'prior-cases'|'original-ready'|'changed'
  |'approval'|'password'|'authorization'|'archive'|'file'|'retirement';
const backupPreparationFailures=new WeakMap<ProtocolOwnerRefusal,BackupPreparationRefusal>();
export class ProtocolOwnerRefusal extends Error {
  static backupPreparationDiagnostic(value:unknown):BackupPreparationRefusal|undefined{return value instanceof ProtocolOwnerRefusal?backupPreparationFailures.get(value):undefined;}
  static fundedPreparationDiagnostic(value:unknown):SessionFailure|undefined{return value!==null&&typeof value==='object'?fundedPreparationFailures.get(value):undefined;}
  static evidenceDiagnostic(value:unknown):ProtocolEvidenceDiagnostic|undefined{return value!==null&&typeof value==='object'?evidenceFailures.get(value):undefined;}
  static continuationDiagnostic(value:unknown):ContinuationDiagnostic|undefined{return value!==null&&typeof value==='object'?continuationFailures.get(value)?.snapshot:undefined;}
  constructor(readonly cause: Cause, readonly storage?: Readonly<{kind:string;operation:bigint;notWritten:string|null;cause:string}>) { super(`Protocol journal refused: ${storage?.cause ?? cause}.`); }
}
const fail = (cause: Cause): never => { throw new ProtocolOwnerRefusal(cause); };
function refusal(error: unknown): ProtocolOwnerRefusal {
  if (error instanceof ProtocolOwnerRefusal) return error;
  try {
    const v=plain(error,['schema','kind','cause','operation','notWritten']);
    const kinds=['Refused','Conflict','LeaseLost','OutcomeUnknown','ConfirmedNotWritten'];
    const causes=new Set(['leader storage refused','leader preparation expired','leader busy','leader entropy unavailable','leader admission differs','leader preparation refused','leader phase','leader peer bounds','leader live context differs','messaging frame expired','messaging frame bounds','messaging frame encoding','messaging frame expiry','messaging capability','messaging phase','messaging recipient','messaging handoff','messaging frame','messaging peer rejected','messaging busy','approval capability','scoped import','scoped import bounds','claim','claim schema','claim identity','claim encoding','host binding','operation','terminal cleanup',
      'owner revoked','owner live context refused','owner live context differs','owner import already consumed','owner entropy unavailable','owner create unavailable','owner observation differs','owner canceled or changed',
      'owner storage conflict','owner storage lease lost','owner storage not submitted','owner storage terminal abort','owner storage outcome unknown',
      'owner claim bounds refused','owner claim schema refused','owner claim identity refused','owner identity encoding refused','owner integer encoding refused','owner integer overflow',
      'historical initial funding refused','settlement watch required','settlement busy','settlement effect differs',
      'initial trade owner differs','trade stage refused','trade stage already active','trade stage differs',
      'owner proposal missing','owner deadline differs','owner descriptor missing','owner observation identity differs','owner operation refused','owner descriptor bounds refused','owner descriptor schema refused','owner descriptor scope refused','owner descriptor binding refused',
      'MSG3 retained leader route or Bid differs','bound leader messaging expired or differs','fixed MSG4 fixture expired','fixed MSG4 fixture time differs','fixed original Bid differs','follower assembly missing','follower parent already retained','follower parent missing','leader owner admission differs','leader reserved timestamp differs','ordinary follower Bid required','owned ACK associations differ','owned ACK expired','owned ACK missing','owned SMSG identity differs','owned checkpoint missing','owned discovery key invalid','owned discovery length','owned event canonical identity differs','owned event content invalid','owned event decoding failed','owned event expiration differs','owned event signature invalid','owned event signature refused','owned messaging route alias','owned offer TTL overflow','owned offer approval changed or already used','owned offer authoring poisoned','owned offer checkpoint already exists','owned offer checkpoint changed','owned offer creation context differs','owned offer entropy unavailable','owned offer exact readback differs','owned offer exceeds approval deadline','owned offer expired','owned offer key roles differ','owned offer lifetime overflow','owned offer live authority changed','owned offer missing','owned offer readback missing','owned offer record bounds differ','owned offer scalar draw exhausted','owned offer state required','owned offer stored key invalid','owned request does not match offer','owned request sender invalid','owned responder request differs','owned responder route alias','owned route key invalid','owned state scope or lifetime differs','owned taker key invalid','owned taker length','private MSG4 expired','private MSG4 time differs','responder checkpoint changed','responder checkpoint missing','responder owner poisoned','responder pin associations differ','verified follower missing','verified follower receipt differs','verified follower receipt missing','outbox encoding failed or checkpoint exceeds size limit','outbox length overflow','outbox entropy unavailable','outbox encryption failed','invalid outbox checkpoint length','outbox authentication failed','invalid outbox checkpoint',
      'owned state scope or lifetime differs','owned offer creation context differs','owned offer checkpoint already exists','owned offer checkpoint changed','owned offer readback missing','owned offer exact readback differs','owned offer live authority changed','owned offer expired','owned offer authoring poisoned','owned checkpoint missing']);
    for(const cause of ['capacity','unavailable','schema','authority','association','index','identity','encoding','bounds','revision','phase','duplicate','readback','result','randomness','enrollment_exists','durability','quota','database','aborted','unsupported','lock','busy','closed','wallet_changed','wallet_identity','page','page_changed','authentication','catalog_header','unknown'])causes.add(`catalog ${cause}`);
    if(v.schema!==1 || typeof v.kind!=='string' || !kinds.includes(v.kind) || typeof v.cause!=='string' || !causes.has(v.cause)
      || typeof v.operation!=='bigint' || v.operation<0n || v.operation>MAX_U64
      || (v.kind==='ConfirmedNotWritten' ? !['NotSubmitted','TerminalAbort'].includes(v.notWritten as string) : v.notWritten!==null)) return new ProtocolOwnerRefusal('storage');
    return new ProtocolOwnerRefusal('storage',Object.freeze({kind:v.kind,cause:v.cause,operation:v.operation,notWritten:v.notWritten as string|null}));
  } catch { return new ProtocolOwnerRefusal('storage'); }
}
const clock = Date.now.bind(Date);
const MAX_U64 = (1n << 64n) - 1n;
const encoder = new TextEncoder();
const d = (s: string) => encoder.encode(`${s}\0`);
const digits = ['protocol_version','coin_from','coin_to','amount_from','amount_to','min_bid_amount','time_valid','lock_type','lock_value','swap_type','fee_from','fee_to','deadline'] as const;
const proposalKeys = [...digits, 'message_nets'];
export type OwnedJournalProposal = Readonly<Record<typeof digits[number] | 'message_nets', string>>;
export interface JournalDescriptor {
  readonly schema: 1; readonly kdfVersion: 1; readonly codec: 'owned-offer-v2'; readonly network: 'mainnet';
  readonly role: 'leader'; readonly direction: Extract<NativePairDirection, `${NativeUtxoAsset}-for-${NativePrivacyAsset}`>; readonly walletScope32: string; readonly approvalID32: string;
  readonly approvalCommitment32: string; readonly backendIdentity32: string; readonly storeNamespace32: string;
}
interface PublicResult { readonly schema: 1; readonly tag: 'initialized' | 'observed'; readonly descriptor: JournalDescriptor;
  readonly offer: string | null; readonly ack: string | null; readonly fundingReady: false }
const descriptorKeys = ['schema','kdfVersion','codec','network','role','direction','walletScope32','approvalID32','approvalCommitment32','backendIdentity32','storeNamespace32'];
function plain(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![Object.prototype,null].includes(Object.getPrototypeOf(value))) return fail('arguments');
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== keys.length || keys.some(k => !fields[k] || !('value' in fields[k]!))) return fail('arguments');
  return value as Record<string, unknown>;
}
function uint(value: unknown): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value)) return fail('arguments');
  const n = BigInt(value); if (n > MAX_U64) return fail('arguments'); return n;
}
function u64(n: bigint): Uint8Array { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0,n,false); return b; }
function h32(value: unknown): Uint8Array {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) return fail('arguments');
  const b = hexToBytes(value); if (!b.some(v => v !== 0)) return fail('arguments'); return b;
}
/**
 * `peer` marks an offer another wallet published. Smirk authors and takes full fills only, so its own offers keep
 * `min_bid_amount == amount_from`, while a peer's offer may carry any minimum bid up to the amount: stock BasicSwap's
 * form defaults it to 0.001, and a full-amount bid satisfies it (`validateBidAmount`, basicswap.py:4299).
 */
function proposal(value: unknown, peer = false): OwnedJournalProposal {
  const v = plain(value,proposalKeys); const copy = Object.create(null) as Record<string,string>;
  for (const key of digits) { uint(v[key]); copy[key] = v[key] as string; }
  if (v.message_nets !== 'nostr') return fail('arguments'); copy.message_nets = 'nostr';
  const n = (key: typeof digits[number]) => uint(copy[key]);
  const selected = nativeChainPair(copy.coin_from,copy.coin_to);
  if (![7n,8n].includes(n('protocol_version')) || !selected.utxoFirst || (selected.pair.id!=='ltc-wow' && n('protocol_version')!==8n) || !nativeOfferAmountsAccepted(selected.pair,n('amount_from'),n('amount_to'))
    || (peer ? n('min_bid_amount')===0n || n('min_bid_amount')>n('amount_from') : n('min_bid_amount')!==n('amount_from'))
    || n('time_valid')<600n || n('time_valid')>172800n || n('lock_type')!==2n || n('lock_value')<7200n || n('lock_value')>345600n
    || n('swap_type')!==5n || n('fee_from')===0n || n('fee_to')===0n || n('deadline')>8640000000000n) return fail('arguments');
  return Object.freeze(copy) as OwnedJournalProposal;
}
function approval(wallet: Uint8Array,id: Uint8Array,p: OwnedJournalProposal): Uint8Array {
  return hexToBytes(nativeLeaderApprovalCommitment(bytesToHex(wallet),bytesToHex(id),p));
}
function directionTag(value:NativePairDirection):number {
  const names:readonly NativePairDirection[]=['ltc-for-wow','wow-for-ltc','btc-for-xmr','xmr-for-btc','btc-for-wow','wow-for-btc','ltc-for-xmr','xmr-for-ltc'];
  const tag=names.indexOf(value)+1;if(tag===0)return fail('arguments');return tag;
}
function namespace(w: Uint8Array,id: Uint8Array,a: Uint8Array,b: Uint8Array,direction:JournalDescriptor['direction']='ltc-for-wow'): Uint8Array {
  const extra=direction==='ltc-for-wow'?new Uint8Array():concatBytes(d('Smirk/native-pair/v1'),new Uint8Array([directionTag(direction)]));
  return sha256(concatBytes(d('Smirk/native-outbox-namespace/v1'),w,new Uint8Array([1,1,1,2]),extra,id,a,b));
}
function descriptor(value: unknown,wallet?: Uint8Array): JournalDescriptor {
  const v = plain(value,descriptorKeys);
  if (v.schema!==1 || v.kdfVersion!==1 || v.codec!=='owned-offer-v2' || v.network!=='mainnet' || v.role!=='leader' || !nativePairFromDirection(v.direction).utxoFirst) return fail('arguments');
  const w=h32(v.walletScope32), id=h32(v.approvalID32), a=h32(v.approvalCommitment32), b=h32(v.backendIdentity32);
  if ((wallet && bytesToHex(w)!==bytesToHex(wallet)) || bytesToHex(namespace(w,id,a,b,v.direction as JournalDescriptor['direction']))!==v.storeNamespace32) return fail('arguments');
  const copy=Object.freeze(Object.fromEntries(descriptorKeys.map(key=>[key,v[key]]))) as unknown as JournalDescriptor;
  if (encoder.encode(JSON.stringify(copy)).length>1024) return fail('arguments'); return copy;
}
function backendIdentity(url: string,style: string): Uint8Array {
  let parsed: URL; try { parsed=new URL(url); } catch { return fail('backend'); }
  const text=encoder.encode(url);
  if (!['https:','http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || text.length===0 || text.length>2048 || !['namespaced','flat'].includes(style)) return fail('backend');
  const length=new Uint8Array(4);new DataView(length.buffer).setUint32(0,text.length,false);
  return sha256(concatBytes(d('Smirk/native-backend-binding/v1'),length,text,new Uint8Array([style==='namespaced'?1:2])));
}
const tradeOwners=new Map<string,Session>();
let ownerGeneration=0n;
let promptOpen=false;
const issued=new Set<string>();
interface MakerReadGrant {readonly signal:AbortSignal;assertCurrent():number}
interface MakerLeaderAssociation {readonly reference:ProtocolUnsignedRef;readonly session32:string;readonly graphDigest32:string;readonly operation32:string;readonly planDigest32:string;readonly validUntil:number}
interface MakerPolicyState {readonly relays:readonly string[];readonly wowAddress:string;leader?:MakerLeaderAssociation;origin?:Readonly<{tip:number;leader:MakerLeaderAssociation;observedAt:number}>;lastTip?:number}
interface Session {
  readonly pair:Readonly<NativeChainPair>;
  wallet: UnlockedWallet; signal: AbortSignal; controller: AbortController; generation: bigint;
  readonly trade: boolean;readonly walletExpiryMs?:number;makerPolicy?:MakerPolicyState;syntheticLeaderCreation?:SyntheticLeaderCreation;
  captureMakerRead(action:string,binding:string):MakerReadGrant;
  readonly foregroundEpoch:NativeSwapForeground;
  trackTerminal(terminal:Promise<unknown>):void;
  catalog?:NativeRecoveryCatalogAccess;
  catalogCapture?:Promise<NativeRecoveryCatalogAccess>;
  settlementStore?:SettlementStore; settlementTransferred?:boolean; settlementHost?:NativeSettlementHost; settlementRelays?:readonly string[];
  /** Exact ledger references held by this owner until terminal disposal. */
  unsignedHolds: Set<ProtocolUnsignedRef>;
  deadline: number; backend: Uint8Array; check(): number; checkOwner():number; firstFailure():SessionFailure;
  beginMaterialization(binding:string):number; beginStage(action:string, binding:string, maximumDeadline?:number):number; assertStage(action:string,binding:string):number; finishFollowerStage(action:string,binding:string):number; requireStage():number; consumeStage(action:string, binding?:string):number; endStage():void; releaseLedger():Promise<void>; remainingMs():number; narrow(deadline:number):void; dispose(): void; acquireLedger():Promise<LtcSpendLease>; drain():Promise<void>;
}
interface BackupActionBinding {
  readonly host: NativeSettlementHost;
  readonly action: 'export-ready-backup' | 'verify-ready-backup';
  readonly capsule32: string; readonly metadataDigest32: string; readonly sourceDigest32: string;
  assertCurrent(): void;
}
const backupActions = new WeakMap<Session, BackupActionBinding>();
function assertOriginalBackupAction(original: Session, action: BackupActionBinding['action'], capsule32: string, metadataDigest32: string, sourceDigest32: string): number {
  const binding = backupActions.get(original);
  if (!binding || original.settlementHost !== binding.host || binding.action !== action || binding.capsule32 !== capsule32
    || binding.metadataDigest32 !== metadataDigest32 || binding.sourceDigest32 !== sourceDigest32) return fail('capability');
  original.assertStage(action, capsule32); binding.assertCurrent();
  if (backupActions.get(original) !== binding || original.settlementHost !== binding.host) return fail('capability');
  return original.assertStage(action, capsule32);
}
interface FundingActionBinding {
  readonly host:NativeSettlementHost;readonly file:LeaderReadyBackupFile|Awaited<ReturnType<typeof prepareLeaderCreatedArchiveFile>>;readonly verified:LeaderReadyBackupVerifiedData|LeaderReadyMultiBackupVerifiedData|LeaderCreatedContinuityData;readonly capsule32:string;
  readonly mode:'single'|'multi'|'created';readonly takePriorProofs?:()=>readonly NativePriorCaseProof[];
  metadata:ReturnType<typeof readyBackupMetadata>;continuity?:LeaderFundingContinuity;
  assertContext():void;assertCurrent():void;
}
const fundingActions=new WeakMap<Session,FundingActionBinding>();
function assertOriginalFundingAction(original:Session,capsule32:string):number {
  const binding=fundingActions.get(original);
  if(!binding||binding.capsule32!==capsule32||original.settlementHost!==binding.host)return fail('capability');
  original.assertStage('fund-lock',capsule32);binding.assertCurrent();
  if(fundingActions.get(original)!==binding||original.settlementHost!==binding.host)return fail('capability');
  return original.assertStage('fund-lock',capsule32);
}
const backendRefusal=(reason:string):never=>{try{console.warn('[swap-owner] backend refusal: '+reason);}catch{/* diagnostics only */}return fail('backend');};
async function capture(deadline: number | undefined, trade=false, pair:Readonly<NativeChainPair>=LEGACY_NATIVE_CHAIN_PAIR): Promise<Session> {
  let wallet:UnlockedWallet;try{wallet=walletKeystore.getUnlocked();}catch{return fail('wallet');} if (!wallet || !(wallet.seed instanceof Uint8Array) || wallet.seed.length!==64) return fail('wallet');
  const walletExpiryMs=wallet.sessionExpiresAtMs;
  const raw=walletKeystore.captureSessionGeneration(), signal=walletKeystore.captureSessionSignal(wallet), scope=backendScope(api), style=api.getWalletApiStyle();
  if (!Number.isSafeInteger(raw) || raw<0 || ownerGeneration===MAX_U64) return fail('wallet');
  const clientGeneration=trade?api.getBackendGeneration():0;
  let tradeRoute:Readonly<{provider:ReturnType<typeof chainProviders.utxo>;binding:NonNullable<ReturnType<typeof smirkBackendBinding>>;epoch:number}>|undefined;
  const generation=++ownerGeneration, controller=new AbortController(); let last=-1, lastMono=-1, monoUntil=Infinity, until=deadline ?? Number.MAX_SAFE_INTEGER;
  let stage:Readonly<{action:string;binding:string;until:number;monoUntil:number}>|undefined;
  let firstFailure:SessionFailure='unknown';
  const remember=(reason:SessionFailure)=>{if(firstFailure==='unknown')firstFailure=reason;};
  const failed=(cause:Cause,reason:SessionFailure):never=>{remember(reason);return fail(cause);};
  let stageConsumed=false;let stageTimer:ReturnType<typeof setTimeout>|undefined;
  const terminals=new Set<Promise<unknown>>();
  const trackTerminal=(terminal:Promise<unknown>)=>{terminals.add(terminal);void terminal.finally(()=>terminals.delete(terminal)).catch(()=>{});};
  let foregroundEpoch:NativeSwapForeground|undefined;
  // The persistent swap window and desktop keep the live session across blur. Lock, idle lock and close still end it.
  const suspendForeground=()=>{if(!swapSuspendsOnBlur())return;foregroundEpoch?.suspend();};
  const hidden=()=>{if(document.visibilityState!=='visible')suspendForeground();};
  const closeForeground=()=>foregroundEpoch?.close();
  const removeForegroundListeners=()=>{
    if(typeof window!=='undefined')window.removeEventListener?.('blur',suspendForeground);
    if(typeof document!=='undefined')document.removeEventListener?.('visibilitychange',hidden);
    controller.signal.removeEventListener('abort',closeForeground);
  };
  let heldLedger:LtcSpendLease|undefined;
  let ledgerAcquisition:Promise<LtcSpendLease>|undefined;
  const abort=() => {remember('wallet-signal');try{console.warn('[swap-owner] wallet session ended (lock, expiry or switch); the swap session ends');}catch{/* diagnostics only */}controller.abort();};signal.addEventListener('abort',abort,{once:true});
  const unsubscribe=storage.subscribe(key => { if (key===BACKEND_CONFIG_KEY) {remember('backend');try{console.warn('[swap-owner] backend selection changed; the swap session ends');}catch{/* diagnostics only */}controller.abort();} });
  let timer:ReturnType<typeof setTimeout> | undefined;
  const dispose=() => {foregroundEpoch?.close();removeForegroundListeners();if(stageTimer!==undefined)clearTimeout(stageTimer);for(const [key,value] of tradeOwners)if(value.controller===controller)tradeOwners.delete(key);controller.abort();signal.removeEventListener('abort',abort);unsubscribe();if(timer!==undefined)clearTimeout(timer);};
  const check=(stageRequired=true):number => {
    try {
      let now:number;try{now=clock();}catch{return failed('clock','clock-read');}
      const monotonic=performance.now();
      if(!Number.isSafeInteger(now)||now<0)return failed('clock','wall-value');
      if(now<last)return failed('clock','wall-rollback');
      if(!Number.isFinite(monotonic))return failed('clock','monotonic-value');
      if(monotonic<lastMono)return failed('clock','monotonic-rollback');
      if(monotonic>=monoUntil)return failed('clock','owner-monotonic-expired');last=now;lastMono=monotonic;
      if(controller.signal.aborted)return failed('wallet','controller-aborted');
      if(signal.aborted)return failed('wallet','wallet-signal');
      if(walletKeystore.captureSessionSignal(wallet)!==signal)return failed('wallet','wallet-identity');
      if(walletKeystore.captureSessionGeneration()!==raw)return failed('wallet','wallet-generation');
      try{walletKeystore.assertUnlockedWallet(wallet);}catch(error){remember('wallet-check');throw error;}
      if (!scope.current() || api.getWalletApiStyle()!==style) {try{console.warn('[swap-owner] backend refusal: scope or api style changed',{scope:scope.current(),style,now:api.getWalletApiStyle()});}catch{/* diagnostics only */}return failed('backend','backend');}
      if(trade && (api.getBackendGeneration()!==clientGeneration || (tradeRoute &&
        (chainProviders.utxo(pair.utxo)!==tradeRoute.provider || utxoProviderGeneration(chainProviders,pair.utxo)!==tradeRoute.epoch
          || smirkBackendBinding(tradeRoute.provider)!==tradeRoute.binding || tradeRoute.binding.client!==api))))
        {try{console.warn('[swap-owner] backend refusal: trade route or client generation changed');}catch{/* diagnostics only */}return failed('backend','backend');}
      if(Math.floor(now/1000)>=until)return failed('clock','owner-wall-expired');
      if(wallet.sessionExpiresAtMs!==undefined&&(!Number.isSafeInteger(wallet.sessionExpiresAtMs)||now>=wallet.sessionExpiresAtMs))return failed('clock','wallet-expired');
      if(stageRequired)try{foregroundEpoch?.assertCurrent();}catch(error){remember('foreground');throw error;}
      if(stageRequired&&stage&&Math.floor(now/1000)>=stage.until)return failed('clock','stage-wall-expired');
      if(stageRequired&&stage&&monotonic>=stage.monoUntil)return failed('clock','stage-monotonic-expired');
      if (controller.signal.aborted || signal.aborted) return failed('wallet','wallet-signal');return Math.floor(now/1000);
    } catch(error) {controller.abort();if(error instanceof ProtocolOwnerRefusal)throw error;return fail('wallet');}
  };
  function finalFollowerObservation(action:string,binding:string):number {
    try {
      const expected=stage;
      if(!trade||!followerActions.has(action)||!expected||!stageConsumed||expected.action!==action||expected.binding!==binding)return fail('capability');
      check();
      const actualExpiry=wallet.sessionExpiresAtMs;
      let now:number;try{now=clock();}catch{return failed('clock','clock-read');}
      const mono=performance.now();
      if(!Number.isSafeInteger(now)||now<0)return failed('clock','wall-value');
      if(now<last)return failed('clock','wall-rollback');
      if(!Number.isFinite(mono)||mono<0)return failed('clock','monotonic-value');
      if(mono<lastMono)return failed('clock','monotonic-rollback');
      if(Math.floor(now/1000)>=until)return failed('clock','owner-wall-expired');
      if(mono>=monoUntil)return failed('clock','owner-monotonic-expired');
      if(walletExpiryMs!==undefined&&now>=walletExpiryMs)return failed('clock','wallet-expired');
      if(actualExpiry!==undefined&&(!Number.isSafeInteger(actualExpiry)||now>=actualExpiry))return failed('clock','wallet-expired');
      if(Math.floor(now/1000)>=expected.until)return failed('clock','stage-wall-expired');
      if(mono>=expected.monoUntil)return failed('clock','stage-monotonic-expired');
      if(controller.signal.aborted||signal.aborted)return failed('wallet','wallet-signal');
      if(stage!==expected||!stageConsumed)return fail('capability');
      last=now;lastMono=mono;return Math.floor(now/1000);
    }catch(error){controller.abort();if(error instanceof ProtocolOwnerRefusal)throw error;return fail('wallet');}
  }
  foregroundEpoch=new NativeSwapForeground(()=>{check(false);},foreground);
  if(typeof window!=='undefined')window.addEventListener?.('blur',suspendForeground);
  if(typeof document!=='undefined')document.addEventListener?.('visibilitychange',hidden);
  controller.signal.addEventListener('abort',closeForeground,{once:true});
  try {
    const start=check();
    if(deadline===undefined) until=start+30;
    if(trade && wallet.sessionExpiresAtMs!==undefined && until>Math.floor(wallet.sessionExpiresAtMs/1000))return fail('clock');
    if(!trade && wallet.sessionExpiresAtMs!==undefined) until=Math.min(until,Math.floor(wallet.sessionExpiresAtMs/1000));
    monoUntil=lastMono+Math.max(0,until*1000-last);
    check();
    const config=await readEffectiveBackendConfig(storage,{url:scope.url,apiStyle:style});check();
    // No fallback selection or boot side effect. This closed slice needs an
    // explicit saved selection already applied to the actual API singleton.
    if(!config) return backendRefusal('no saved backend selection (smirk_backend_v1 absent)');
    if(config.url!==scope.url || config.apiStyle!==style) return backendRefusal('saved backend '+config.url+'/'+config.apiStyle+' differs from api singleton '+scope.url+'/'+style);
    if(trade){
      const provider=chainProviders.utxo(pair.utxo),binding=smirkBackendBinding(provider),epoch=utxoProviderGeneration(chainProviders,pair.utxo);
      if(provider.asset!==pair.utxo||!binding||binding.asset!==pair.utxo||binding.client!==api||epoch===undefined)return backendRefusal('UTXO provider for '+pair.utxo+' is not the Smirk backend client binding (binding='+(binding?binding.asset:'none')+', sameClient='+String(binding?.client===api)+')');
      tradeRoute=Object.freeze({provider,binding,epoch});check();
    }
    const backend=backendIdentity(config.url,style);
    timer=setTimeout(()=>{remember('owner-timer-fired');try{console.warn('[swap-owner] owner session deadline reached; the session ends',{until});}catch{/* diagnostics only */}controller.abort();},Math.max(0,Math.min(2147483647,until*1000-clock())));
    const unsignedHolds=new Set<ProtocolUnsignedRef>();
    const releaseLedger=async()=>{
      const pending=ledgerAcquisition;await pending?.catch(()=>undefined);
      await heldLedger?.close();
      if(ledgerAcquisition===pending){ledgerAcquisition=undefined;heldLedger=undefined;}
    };
    return {wallet,pair,signal,controller,generation,trade,unsignedHolds,...(walletExpiryMs===undefined?{}:{walletExpiryMs}),foregroundEpoch,trackTerminal,get deadline(){return until;},backend,check,checkOwner:()=>check(false),dispose,
      firstFailure:()=>firstFailure,
      beginStage(action,binding,maximumDeadline){
        if(!trade||stage)return fail('capability');const now=check(false);
        if(maximumDeadline!==undefined&&(!Number.isSafeInteger(maximumDeadline)||maximumDeadline<=now))return fail('clock');
        const stageUntil=Math.min(until,now+30,maximumDeadline??Number.MAX_SAFE_INTEGER);
        stage=Object.freeze({action,binding,until:stageUntil,monoUntil:lastMono+Math.min(30000,stageUntil*1000-last)});
        stageConsumed=false;stageTimer=setTimeout(()=>{remember('stage-timer-fired');controller.abort();},Math.max(0,Math.min(30000,stage.until*1000-last)));
        return stage.until;
      },
      beginMaterialization(binding){
        if(!trade||stage)return fail('capability');const now=check(false);
        stage=Object.freeze({action:'materialize-leader',binding,until:Math.min(until,now+120),monoUntil:lastMono+Math.min(120000,until*1000-last)});
        stageConsumed=false;stageTimer=setTimeout(()=>{remember('stage-timer-fired');controller.abort();},Math.max(0,Math.min(120000,stage.until*1000-last)));
        return stage.until;
      },
      captureMakerRead(action,binding){
        if(!stage||stage.action!==action||stage.binding!==binding)return fail('capability');
        const original=stage,scope=foregroundEpoch!.capture();
        return Object.freeze({signal:scope.signal,assertCurrent(){
          if(stage!==original)return fail('capability');scope.assertCurrent();const now=check();
          if(stage!==original)return fail('capability');scope.assertCurrent();return now;
        }});
      },
      consumeStage(action,binding){
        if(!stage||stageConsumed||stage.action!==action||(binding!==undefined&&stage.binding!==binding))return fail('capability');
        check();stageConsumed=true;return stage.until;
      },
      assertStage(action,binding){
        if(!stage||!stageConsumed||stage.action!==action||stage.binding!==binding)return fail('capability');
        return check();
      },
      finishFollowerStage:finalFollowerObservation,
      requireStage(){if(!trade||!stage)return fail('capability');return check();},
      endStage(){if(stageTimer!==undefined)clearTimeout(stageTimer);stage=undefined;stageConsumed=false;}, releaseLedger,
      remainingMs(){check();return Math.min(until*1000-last,monoUntil-lastMono);},
      acquireLedger(){
        check();if(ledgerAcquisition)return fail('capability');
        // Register the handoff before opening the wallet resource. Close owns
        // its eventual result even when the original authoring owner expires.
        ledgerAcquisition = Promise.resolve().then(async () => {
          check();
          const waiting = new AbortController();
          const cancelWaiting = () => waiting.abort();
          controller.signal.addEventListener('abort', cancelWaiting, { once: true });
          try {
            return await walletKeystore.beginUtxoSpend(wallet, pair.utxo, waiting.signal);
          } finally {
            // Once acquired, the owner still needs the lease for unsigned
            // reservation cleanup. Action authority remains checked by the stage.
            controller.signal.removeEventListener('abort', cancelWaiting);
          }
        }).then(lease => {
          heldLedger = lease;
          check();
          lease.assertCurrent();
          return lease;
        });
        return ledgerAcquisition;
      },
      async drain(){
        let ledgerFailure:unknown;
        // Owner end: free unsigned funding reservations of swaps that never reached a signed lock. Stage-level releases
        // must not do this because a later stage still adopts those reservations. The ledger refuses signed or attempted rows itself.
        // drain also quiesces between live stages, so only a disposed (aborted) owner is terminal.
        try{await releaseLedger();}catch(error){ledgerFailure=error;}
        // Abort may expose a resource acquired late. Join every registration,
        // including those made while an earlier terminal is settling.
        while(terminals.size){const batch=[...terminals];await Promise.allSettled(batch);for(const terminal of batch)terminals.delete(terminal);}
        if(ledgerFailure!==undefined)throw ledgerFailure;
        // The previous lease is tied to the aborted owner. Reacquire only after
        // pending writes have retired. Keep failed references for a later drain.
        if(controller.signal.aborted && unsignedHolds.size){
          const lease=await walletKeystore.beginUtxoSpend(wallet,pair.utxo);
          try{
            for(const reference of unsignedHolds){
              await lease.releaseTerminalProtocolHolds(reference);
              unsignedHolds.delete(reference);
            }
          }finally{await lease.close();}
        }
      },
      narrow(deadline:number){
      const now=check();if(!Number.isSafeInteger(deadline)||deadline<=now||deadline>until)return fail('clock');
      until=deadline;monoUntil=Math.min(monoUntil,lastMono+Math.max(0,until*1000-last));if(timer!==undefined)clearTimeout(timer);
      timer=setTimeout(()=>{remember('owner-timer-fired');controller.abort();},Math.max(0,Math.min(2147483647,until*1000-clock())));check();
    }};
  }catch(error){dispose();
    if(error instanceof ProtocolOwnerRefusal)throw error;
    // An unexpected failure used to surface as a bare 'backend' refusal. Keep the cause in the console (no secrets: name, message, stack).
    try{console.error('[swap-owner] owner creation failed',{name:(error as Error)?.name,message:String((error as Error)?.message??error).slice(0,500),stack:String((error as Error)?.stack??'').slice(0,2000)});}catch{/* logging must not mask the refusal */}
    throw new ProtocolOwnerRefusal('backend');}
}
function configureMakerPolicy(s:Session,relays:readonly string[]):void {
  s.checkOwner();if(s.makerPolicy)return fail('capability');
  s.makerPolicy={relays,wowAddress:s.wallet.addresses[s.pair.privacy]};s.checkOwner();
}
function makerPolicyState(s:Session):MakerPolicyState {
  s.checkOwner();const state=s.makerPolicy;
  if(!state||state.wowAddress!==s.wallet.addresses[s.pair.privacy])return fail('capability');return state;
}
function assertMakerAccept(s:Session):void {
  const state=makerPolicyState(s),leader=state.leader,origin=state.origin;
  if(!leader||!origin||origin.leader!==leader||!state.lastTip)return fail('capability');
  assertMakerOrigin(origin.tip,state.lastTip);if(s.checkOwner()>=leader.validUntil)return fail('clock');
}
async function readMakerWowTip(s:Session,grant:MakerReadGrant):Promise<number> {
  grant.assertCurrent();makerPolicyState(s);
  const response=await api.getBlockchainHeights({signal:grant.signal,timeoutMs:10000,maxResponseBytes:4096,
    assertCurrent:()=>{grant.assertCurrent();makerPolicyState(s);},trackTerminal:terminal=>s.trackTerminal(terminal)});
  grant.assertCurrent();makerPolicyState(s);
  if(response.error||!response.data)throw new NativeMakerSettlementPolicyRefusal('height',response.status,response.code);
  return makerWowTip(response.data[s.pair.privacy]);
}
async function readMakerWowQuote(s:Session,grant:MakerReadGrant):Promise<Readonly<{feePerWeight:string;feeMask:string}>> {
  const state=makerPolicyState(s);grant.assertCurrent();
  const view=s.wallet.keys[s.pair.privacy].privateViewKey;if(!(view instanceof Uint8Array)||view.length!==32||!view.some(Boolean))return fail('wallet');
  const response=await api.getUnspentOuts(s.pair.privacy,state.wowAddress,bytesToHex(view),{signal:grant.signal,timeoutMs:10000,maxResponseBytes:256*1024,
    assertCurrent:()=>{grant.assertCurrent();makerPolicyState(s);},trackTerminal:terminal=>s.trackTerminal(terminal)});
  grant.assertCurrent();makerPolicyState(s);
  if(response.error||!response.data)throw new NativeMakerSettlementPolicyRefusal('fee',response.status,response.code);
  return makerWowFeeQuote(response.data);
}
async function retireSettlementPreparation(s:Session,native:NativeSettlement|undefined,wrapped:OwnedSettlementHandle|undefined):Promise<void> {
  let failed=false;try{s.dispose();}catch{failed=true;}
  const jobs:Promise<unknown>[]=[];
  const attempt=(work:()=>unknown)=>{try{jobs.push(Promise.resolve(work()));}catch(error){jobs.push(Promise.reject(error));}};
  if(wrapped)attempt(()=>wrapped.close());
  else{
    attempt(()=>native?.close());
    attempt(()=>s.settlementHost?closeLeaderSettlement(s.settlementHost):s.settlementStore?.close());
  }
  attempt(()=>s.drain());
  const results=await Promise.allSettled(jobs);failed ||= results.some(result=>result.status==='rejected');
  if(!wrapped&&native){try{native.free();}catch{failed=true;}}
  if(failed)return fail('retirement');
}
function makerPolicyFailure(error:unknown):Error {
  if(error instanceof NativeMakerSettlementPolicyRefusal)return error;
  if(error instanceof NativeSwapForegroundRefusal)return new ProtocolOwnerRefusal('foreground');
  return refusal(error);
}
function retainContinuationFailure(primary:unknown,firstSubcause:SessionFailure,dispose:()=>void):never {
  let cleanup:unknown,cleanupFailed=false;
  try{dispose();}catch(error){cleanupFailed=true;cleanup=error;}
  let failure:Error,normalization:unknown,normalizationFailed=false;
  try{failure=makerPolicyFailure(primary);}catch(error){normalizationFailed=true;normalization=error;failure=new ProtocolOwnerRefusal('storage');}
  continuationFailures.set(failure,{primary,cleanup,normalization,normalizationFailed,snapshot:Object.freeze({firstSubcause,cleanupFailed})});
  throw failure;
}
async function retainFundedPreparationFailure(primary:unknown,firstFailure:()=>SessionFailure,retire:()=>Promise<void>,normalize:(error:unknown)=>Error):Promise<never> {
  const firstSubcause=firstFailure();
  await retire();
  const failure=normalize(primary);
  fundedPreparationFailures.set(failure,firstSubcause);
  throw failure;
}
function foreground():void {
  if (typeof document==='undefined' || document.visibilityState!=='visible' || !document.hasFocus()) fail('foreground');
}
function amount(value:string,places:number):string {
  const padded=value.padStart(places+1,'0');return `${padded.slice(0,-places)}.${padded.slice(-places)}`;
}
function terms(p:OwnedJournalProposal):[string,string][] {
  const pair=nativeChainPair(p.coin_from,p.coin_to).pair,u=pair.utxo.toUpperCase(),q=pair.privacy.toUpperCase();
  return [['You offer',`${amount(p.amount_from,pair.utxoDecimals)} ${u}`],['You request',`${amount(p.amount_to,pair.privacyDecimals)} ${q}`],
    ['Minimum fill',`${amount(p.min_bid_amount,pair.utxoDecimals)} ${u} (full amount)`],['Offer validity',`${p.time_valid} seconds`],
    ['Relative lock duration',`${p.lock_value} seconds`],[`${u} fee rate`,`${amount(p.fee_from,pair.utxoDecimals)} ${u} per 1,000 virtual bytes`],
    [`${q} fee rate`,`${amount(p.fee_to,pair.privacyDecimals)} ${q} per 1,000 bytes`],['Approval deadline',`${new Date(Number(p.deadline)*1000).toISOString()} (UTC)`]];
}
function confirmTerms(p: OwnedJournalProposal,s: Session,ordinaryEnrollment=false): Promise<void> {
  const promptScope=s.foregroundEpoch.capture();
  promptScope.assertCurrent();foreground();s.check();if(promptOpen)return Promise.reject(new ProtocolOwnerRefusal('foreground'));
  promptOpen=true; const host=document.createElement('div');document.body.appendChild(host);
  return new Promise((resolve,reject) => {
    let closed=false;
    const finish=(yes:boolean):void => {
      if(closed)return;closed=true;render(null,host);host.remove();promptOpen=false;promptScope.signal.removeEventListener('abort',cancel);
      if(yes){try{promptScope.assertCurrent();foreground();s.check();resolve();}catch(error){reject(error);}}else reject(new ProtocolOwnerRefusal('canceled'));
    };
    const cancel=()=>finish(false);promptScope.signal.addEventListener('abort',cancel,{once:true});
    render(<section role="dialog" aria-modal="true" aria-label="Approve offer terms" style={{position:'fixed',inset:16,zIndex:100001,background:'#18181b',color:'#fff',padding:20,overflow:'auto'}}>
      <h2>Approve offer terms</h2><p>Initialize a local journal for these terms. No offer will be sent.</p>
      {ordinaryEnrollment&&<p>This also sets up protected {s.pair.utxo.toUpperCase()} and {s.pair.privacy.toUpperCase()} spending records for this wallet. Future {s.pair.privacy.toUpperCase()} payments will use the protected record.</p>}
      <dl>{terms(p).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <details><summary>Technical details</summary><dl>{['protocol_version','coin_from','coin_to','lock_type','swap_type','message_nets'].map(key=><div key={key}><dt>{key}</dt><dd>{p[key as keyof OwnedJournalProposal]}</dd></div>)}</dl></details>
      <button type="button" data-testid="protocol-owner-cancel" onClick={()=>finish(false)}>Cancel</button>
      <button type="button" data-testid="protocol-owner-confirm" onClick={()=>finish(true)}>Confirm terms</button>
    </section>,host);
  });
}
interface Capability { readonly type: 'foreground-owner-capability' }
interface Pending { session:Session; host:ProtocolBridgeHost; claim:string; root:Uint8Array; claimed:boolean }
const pending=new WeakMap<object,Pending>();
/** Fixed Rust import only. A public object shape is never a capability. */
export function claimOwner(capability: unknown): {schema:1;host:ProtocolBridgeHost;claim:string;root:Uint8Array} {
  const state=capability && typeof capability==='object'?pending.get(capability):undefined;
  if(!state || state.claimed)return fail('capability');state.claimed=true;state.session.check();
  const root=new Uint8Array(state.root);state.root.fill(0);
  try {state.session.check();return {schema:1,host:state.host,claim:state.claim,root};}
  catch(error){root.fill(0);throw error;}
}
function mint(s:Session,p:OwnedJournalProposal|undefined,old:JournalDescriptor|undefined):{handle:Capability;descriptor:JournalDescriptor;session32:string;host:ProtocolBridgeHost;wipe():void} {
  s.check();const seed=s.wallet.seed!;
  if(bytesToHex(sha256(sha256(seed)))!==s.wallet.fingerprint)return fail('wallet');
  const w=sha256(concatBytes(d('Smirk/native-wallet-scope/v1'),sha256(sha256(seed)),new Uint8Array([1])));
  const root=hkdf(sha256,seed,w,concatBytes(d('Smirk/native-wallet-root/v1'),w),32);
  try {
    let desc:JournalDescriptor;
    if(p){
      if(issued.size>=64)return fail('capability');
      let id:Uint8Array;try{id=crypto.getRandomValues(new Uint8Array(32));}catch{return fail('entropy');}
      const label=bytesToHex(id);if(!id.some(x=>x!==0)||issued.has(label))return fail('entropy');issued.add(label);
      const pair=nativeChainPair(p.coin_from,p.coin_to).pair,direction=`${pair.utxo}-for-${pair.privacy}` as JournalDescriptor['direction'];
      const a=approval(w,id,p), ns=namespace(w,id,a,s.backend,direction);
      desc=descriptor({schema:1,kdfVersion:1,codec:'owned-offer-v2',network:'mainnet',role:'leader',direction,walletScope32:bytesToHex(w),approvalID32:label,approvalCommitment32:bytesToHex(a),backendIdentity32:bytesToHex(s.backend),storeNamespace32:bytesToHex(ns)},w);
    }else{desc=descriptor(old,w);}
    const session=sha256(concatBytes(d('Smirk/native-owner-session/v1'),w,h32(desc.approvalCommitment32),s.backend,u64(s.generation),u64(BigInt(s.deadline)),new Uint8Array([p?(s.trade?3:1):2])));
    s.check();const host=createProtocolBridgeHost(h32(desc.storeNamespace32),session,s.generation,{signal:s.controller.signal,validUntil:s.deadline,now:()=>s.check(),assertCurrent:()=>{s.check();}});
    if(s.trade)tradeOwners.set(bytesToHex(session),s);
    const claim=JSON.stringify({mode:p?(s.trade?'create-trade':'create'):'observe',walletScope32:desc.walletScope32,approvalId32:desc.approvalID32,backendIdentity32:desc.backendIdentity32,session32:bytesToHex(session),generation:String(s.generation),deadline:String(s.deadline),proposal:p??null,descriptor:p?null:JSON.stringify(desc)});
    const handle:Capability=Object.freeze({type:'foreground-owner-capability'});pending.set(handle,{session:s,host,claim,root,claimed:false});
    return {handle,descriptor:desc,session32:bytesToHex(session),host,wipe(){root.fill(0);pending.delete(handle);}};
  }catch(error){root.fill(0);throw error;}
}
function result(value:unknown,expected:JournalDescriptor,tag:'initialized'|'observed'):PublicResult {
  const v=plain(value,['schema','tag','descriptor','offer','ack','fundingReady']);
  if(v.schema!==1||v.tag!==tag||v.fundingReady!==false||JSON.stringify(descriptor(v.descriptor))!==JSON.stringify(expected))return fail('storage');
  for(const k of ['offer','ack'])if(v[k]!==null&&(typeof v[k]!=='string'||! /^[0-9a-f]{64}$/.test(v[k] as string)))return fail('storage');
  if(tag==='initialized'&&(v.offer!==null||v.ack!==null))return fail('storage');return Object.freeze({...v,descriptor:expected}) as unknown as PublicResult;
}
async function artifact() {
  try {const wasm=await import('@smirk/internal/protocol-owner-wasm');await wasm.default();return wasm;}
  catch{return fail('artifact');}
}
type Actor=InstanceType<(Awaited<ReturnType<typeof artifact>>)['PlatformOwnedJournal']>;
function manage(actor:Pick<Actor,'close'|'free'>,s:Session) {
  let closing:Promise<void>|undefined;
  const abort=()=>{void close().catch(()=>{});};
  function close():Promise<void>{
    if(closing)return closing;
    // Publish before revocation, then join every cleanup before exposing retirement.
    let resolve!:()=>void,reject!:(e:unknown)=>void;
    closing=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
    let failed=false;
    try{s.controller.signal.removeEventListener('abort',abort);}catch{failed=true;}
    try{s.dispose();}catch{failed=true;}
    const terminals:Promise<unknown>[]=[];
    const attempt=(work:()=>unknown)=>{try{terminals.push(Promise.resolve(work()));}catch(error){terminals.push(Promise.reject(error));}};
    attempt(()=>{const first=firstMakerCases.get(s);return first?WalletKeystore.closeFirstNativeLeaderEnrollment(first.enrollment):undefined;});
    attempt(()=>actor.close());
    attempt(()=>s.drain());
    if(!s.settlementTransferred)attempt(()=>s.settlementStore?.close());
    attempt(()=>s.catalogCapture?s.catalogCapture.then(value=>value.close(),()=>undefined):s.catalog?.close());
    void Promise.allSettled(terminals).then(results=>{
      failed ||= results.some(result=>result.status==='rejected');
      try{actor.free();}catch{failed=true;}
      if(failed)reject(new ProtocolOwnerRefusal('retirement'));else resolve();
    });
    return closing;
  }
  s.controller.signal.addEventListener('abort',abort,{once:true});
  if(s.controller.signal.aborted)abort();
  return {close};
}

export interface NativePeerCandidate {
  readonly schema:1;
  readonly kind:'connect'|'bid'|'msg3';
  readonly digest32:string;
  readonly validUntil:number;
}
/** Authenticated routing only. This is not proof or approval of a trade. */
export interface NativeFollowerMessage {
  readonly kind:'bid'|'split';
  readonly frameDigest32:string;
  readonly messageId28:string;
  readonly bidId28:string;
  readonly parentId28:string;
  readonly sequence:null|1|2|3|4;
  readonly validUntil:number;
}
export interface OwnedJournalHandle extends PublicResult {
  close():Promise<void>;
  prepareOfferOnce?(recipient:string):Promise<OwnedMessagingFrame>;
  answerConnectOnce?(wire:Uint8Array):Promise<OwnedMessagingFrame>;
  inspectConnect?(wire:Uint8Array):NativePeerCandidate;
  inspectFollowerCandidate?(bid:Uint8Array,splits:readonly Uint8Array[]):NativePeerCandidate;
  inspectFollowerMessage?(frame:Uint8Array):NativeFollowerMessage;
  inspectLeaderRecovery?(wire:Uint8Array):NativePeerCandidate;
  prepareLeaderOnce?(bid:Uint8Array,splits:readonly Uint8Array[]):Promise<OwnedLeaderFundingPreview>;
  adoptReservedUnsigned?():Promise<ProtocolUnsignedReceipt>;
  materializeLeader?():Promise<OwnedLeaderMessages>;
  prepareLeaderRecovery?(frame:Uint8Array):Promise<OwnedLeaderRecovery>;
  enrollRecoveryCatalog?():Promise<void>;
  openExistingRecoveryCatalog?():Promise<void>;
  openExistingSettlementStore?():Promise<void>;
  enrollSettlementStore?():Promise<void>;
  prepareFundedLeader?(policyJson:string,relayUrls:readonly string[]):Promise<OwnedSettlementHandle>;
  prepareMakerSettlement?(maxWowSweepFeeAtoms:string,relayUrls:readonly string[]):Promise<OwnedSettlementHandle>;
}
export function createOwnedJournal(input:unknown):Promise<OwnedJournalHandle> { return createJournal(input,false); }
/** New initial policy only. Existing narrowed owners cannot be upgraded. */
export function createTradeOwnedJournal(input:unknown):Promise<OwnedJournalHandle> { return createJournal(input,true); }
function makerIo(s:Session,cache:MakerFrames,relays:readonly string[]):NativeMakerIo{
  const operations=new Set<Promise<unknown>>(),publishers=new Set<NativeMakerRelay>(),listeners=new Set<NativeMakerRelayListener>();
  type Publication={readonly stage:NativeMakerPublication;readonly scope:NativeSwapForegroundScope;readonly until:number;readonly monoUntil:number;readonly binding:string;readonly frames:readonly NativeMakerCachedFrame[]};
  let receiver:NativeMakerRelay|undefined,closing:Promise<void>|undefined,publishing=false;
  let suspension:Promise<void>|undefined,retired=false,activePublication:Publication|undefined;
  const current=()=>{s.foregroundEpoch.assertCurrent();if(closing)return fail('canceled');return s.checkOwner();};
  const track=(terminal:Promise<unknown>)=>{s.trackTerminal(terminal);operations.add(terminal);void terminal.finally(()=>operations.delete(terminal)).catch(()=>{});};
  const publicationCurrent=(ticket:Publication)=>{
    ticket.scope.assertCurrent();const now=current(),mono=performance.now();
    if(activePublication!==ticket||!Number.isFinite(mono)||mono>=ticket.monoUntil||now>=ticket.until)return fail('clock');
    if(ticket.stage==='accept')assertMakerAccept(s);
    for(const frame of ticket.frames)if(now>=frame.expires||now>=frame.semanticDeadline)return fail('clock');
  };
  const scope=(publication?:Publication)=>{
    const epoch=publication?.scope??s.foregroundEpoch.capture();
    return {signal:epoch.signal,historyStart:cache.historyStart,
      assertCurrent(){epoch.assertCurrent();current();if(publication)publicationCurrent(publication);},
      trackTerminal(terminal:Promise<void>){track(terminal);}};
  };
  const retireIo=async()=>{
    const results=await Promise.allSettled([...listeners].map(listener=>listener.close()));
    const published=await Promise.allSettled([...publishers].map(relay=>relay.close()));
    await receiver?.close();
    while(operations.size)await Promise.allSettled([...operations]);
    if([...results,...published].some(result=>result.status==='rejected'))return fail('foreground');
    receiver=undefined;
  };
  const io:NativeMakerIo={signal:s.controller.signal,relays,assertCurrent:current,
    subscribeForegroundSuspension(listener){return s.foregroundEpoch.subscribeSuspension(listener);},
    suspendForeground(){
      if(closing)return closing;if(suspension)return suspension;
      let resolve!:()=>void,reject!:(error:unknown)=>void;
      suspension=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
      // Retain the retirement promise before abort callbacks can reenter.
      s.foregroundEpoch.suspend();
      void retireIo().then(()=>{retired=true;resolve();},reject);
      return suspension;
    },
    resumeForeground(){
      if(closing||suspension&&!retired||publishing||operations.size||listeners.size||publishers.size)return fail('busy');
      s.checkOwner();s.foregroundEpoch.resume();suspension=undefined;retired=false;current();
    },
    publish(stage,requested){
      if(publishing||closing||suspension)return Promise.reject(new ProtocolOwnerRefusal('busy'));
      let frames:readonly NativeMakerCachedFrame[],epoch:NativeSwapForegroundScope;
      try{if(stage==='accept')assertMakerAccept(s);epoch=s.foregroundEpoch.capture();frames=cache.take(stage,requested,current());}catch(error){return Promise.reject(error);}
      publishing=true;
      const task=Promise.resolve().then(async()=>{
        const commitments=frames.map(frame=>({eventId:frame.eventId,digest32:bytesToHex(sha256(frame.wire)),expires:frame.expires,semanticDeadline:frame.semanticDeadline}));
        const binding=bytesToHex(sha256(encoder.encode(JSON.stringify({stage,relays,commitments}))));
        let ticket:Publication|undefined,timer:ReturnType<typeof setTimeout>|undefined;
        try{
          if(stage==='offer'){firstMakerPublications.delete(s);ordinaryMakerPublications.delete(s);}
          const publicOffer=stage==='offer'&&firstMakerCases.has(s)?await captureFirstMakerPublicOffer(s,frames):undefined;
          const ordinaryOffer=stage==='offer'&&ordinaryMakerOwners.has(s)?await captureOrdinaryMakerPublicOffer(s,frames):undefined;
          epoch.assertCurrent();current();if(stage==='accept')assertMakerAccept(s);await confirmTradeStage(`Publish the cached ${stage} messages`,s,
            `Send these exact encrypted messages to the selected relays. No transaction is broadcast. Relays: ${relays.join(', ')}. Message commitments: ${JSON.stringify(commitments)}.`,epoch);
          epoch.assertCurrent();current();await authorizeSwapSettlement(s.wallet,`Publish the approved cached ${stage} messages to the selected relays.`,epoch.signal);
          await checkFirstMakerCase(s);epoch.assertCurrent();const now=current();if(stage==='accept')assertMakerAccept(s);cache.take(stage,frames,now);
          ticket=Object.freeze({stage,scope:epoch,binding,frames,until:Math.min(s.deadline,now+30),monoUntil:performance.now()+Math.min(30000,s.deadline*1000-clock())});
          activePublication=ticket;const admitted=ticket;
          timer=setTimeout(()=>{if(activePublication===admitted)void io.suspendForeground().catch(()=>{});},Math.max(0,Math.min(30000,admitted.until*1000-clock())));
          const results=await Promise.all(frames.map(async frame=>{
            await checkFirstMakerCase(s);publicationCurrent(admitted);const relay=new NativeMakerRelay(scope(admitted),relays);publishers.add(relay);
            try{return await relay.publish(frame.wire);}
            finally{const terminal=relay.close();track(terminal);void terminal.finally(()=>publishers.delete(relay)).catch(()=>{});}
          }));
          publicationCurrent(admitted);if(publicOffer)retainFirstMakerPublicOffer(s,publicOffer,results);
          if(ordinaryOffer)retainOrdinaryMakerPublicOffer(s,ordinaryOffer,results);return Object.freeze(results);
        }finally{
          if(timer!==undefined)clearTimeout(timer);
          if(ticket&&activePublication===ticket)activePublication=undefined;
          publishing=false;for(const frame of frames)frame.wire.fill(0);
        }
      });
      track(task);return task;
    },
    listen(onMessage,onSubscriptions,until){
      current();if(suspension)return fail('foreground');receiver??=new NativeMakerRelay(scope(),relays);
      const listener=receiver.listen(message=>{current();onMessage(new Uint8Array(message.wire));current();},until===undefined?NATIVE_PEER_LISTEN_SECONDS:NATIVE_PEER_LISTEN_MAX_SECONDS,undefined,onSubscriptions,until);
      listeners.add(listener);
      void listener.done.finally(()=>{const terminal=listener.close();track(terminal);void terminal.finally(()=>listeners.delete(listener)).catch(()=>{});}).catch(()=>{});
      current();return listener;
    },
    close(){
      if(closing)return closing;
      let resolve!:()=>void,reject!:(error:unknown)=>void;closing=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
      s.foregroundEpoch.close();
      void retireIo().finally(()=>{cache.clear();}).then(resolve,reject);
      return closing;
    },
  };
  s.controller.signal.addEventListener('abort',()=>{void io.close().catch(()=>{});},{once:true});
  return Object.freeze(io);
}

interface FirstMakerCase {
  readonly enrollment:FirstNativeLeaderEnrollment;readonly policy:Readonly<FirstOriginalLeaderAdmission>;
  readonly source:Awaited<ReturnType<typeof settlementBackupArtifact>>;parent?:ProtocolBridgeHost;descriptor?:JournalDescriptor;
}
interface LeaderPresentationSource {
  readonly initial:Readonly<{limits:Readonly<{ltcPrincipalAtoms:string;ltcFundingFeeAtoms:string}>}>|null;
  check(initial:boolean):void;
}
interface OrdinarySourceOwner extends LeaderPresentationSource {
  readonly initial:Readonly<OrdinaryLeaderAdmission>|null;readonly proposal?:OwnedJournalProposal;
  readonly support:Readonly<OrdinaryLeaderSupport>;
  readonly source:Awaited<ReturnType<typeof settlementBackupArtifact>>;
  check(initial:boolean):void;
}
const ordinaryMakerOwners=new WeakMap<Session,OrdinarySourceOwner>();
const ordinaryMakerSessions=new WeakMap<NativeMakerCoordinator,Session>();
interface OrdinaryMakerPublicCandidate {readonly owner:OrdinarySourceOwner;readonly offer:NativeFollowerOffer}
const ordinaryMakerPublications=new WeakMap<Session,OrdinaryMakerPublicCandidate>();
/** Inspect the exact native-created frame before its ordinary relay publication. */
async function captureOrdinaryMakerPublicOffer(s:Session,frames:readonly NativeMakerCachedFrame[]):Promise<OrdinaryMakerPublicCandidate> {
  const owner=ordinaryMakerOwners.get(s);if(!owner?.proposal||!owner.initial||frames.length!==1)return fail('capability');
  owner.check(true);s.checkOwner();const frame=frames[0]!,wire=new Uint8Array(frame.wire);
  try{
    const offer=await inspectNativeFollowerOffer(wire);owner.check(true);s.checkOwner();
    const {deadline:_deadline,...terms}=owner.proposal;
    if(ordinaryMakerOwners.get(s)!==owner||offer.digest32!==bytesToHex(sha256(frame.wire))||offer.eventId32!==frame.eventId
      ||canonicalJson(offer.proposal)!==canonicalJson(terms)||Number(offer.validUntil)>Math.min(frame.expires,frame.semanticDeadline,s.deadline)
      ||Number(offer.validUntil)<=s.checkOwner())return fail('storage');
    return Object.freeze({owner,offer:Object.freeze({...offer,proposal:Object.freeze({...offer.proposal})})});
  }finally{wire.fill(0);}
}
function retainOrdinaryMakerPublicOffer(s:Session,candidate:OrdinaryMakerPublicCandidate,deliveries:readonly import('./native-maker-relay').NativeMakerRelayDelivery[]):void {
  candidate.owner.check(true);s.checkOwner();
  if(ordinaryMakerOwners.get(s)!==candidate.owner||deliveries.length!==1||deliveries[0]!.eventId!==candidate.offer.eventId32
    ||Number(candidate.offer.validUntil)<=s.checkOwner())return fail('storage');
  if(deliveries[0]!.outcome==='submitted')ordinaryMakerPublications.set(s,candidate);
}
/** Public facts from an actual ordinary maker, never a spending or stock receipt grant. */
export async function exportOrdinaryMakerPublicOffer(maker:NativeMakerCoordinator):Promise<Readonly<{offer:NativeFollowerOffer;assertCurrent():void}>> {
  const s=ordinaryMakerSessions.get(maker),candidate=s?ordinaryMakerPublications.get(s):undefined;
  if(!s||!candidate)return fail('capability');
  const check=()=>{const view=maker.view();candidate.owner.check(true);s.checkOwner();
    if(ordinaryMakerSessions.get(maker)!==s||ordinaryMakerOwners.get(s)!==candidate.owner||ordinaryMakerPublications.get(s)!==candidate
      ||view.phase!=='awaiting-connect'||view.busy||view.foregroundSuspended||view.offerEvent!==candidate.offer.eventId32
      ||!view.deliveries.some(row=>row.stage==='offer'&&row.eventId===candidate.offer.eventId32&&row.outcome==='submitted')
      ||Number(candidate.offer.validUntil)<=s.checkOwner())return fail('capability');};
  check();const source=await ordinaryPublicNativeSource();check();source.assertCurrent();
  if(canonicalJson(source.source)!==canonicalJson(candidate.owner.source.value))return fail('artifact');
  const assertCurrent=()=>{check();source.assertCurrent();};assertCurrent();
  return Object.freeze({offer:candidate.offer,assertCurrent});
}

interface OrdinarySettlementOwner {
  readonly original:boolean; readonly source:LeaderPresentationSource;
  phase:OrdinaryFundingPhase|undefined;busy:boolean;
  current():ReturnType<typeof nativeSwapSettlementView>;
  refresh(initialWatchCompleted?:boolean):Promise<void>;
}
const ordinarySettlementOwners=new WeakMap<OwnedSettlementHandle,OrdinarySettlementOwner>();
const historicalSettlementSources=new WeakMap<OwnedSettlementHandle,Readonly<{reverse:boolean;source:LeaderPresentationSource}>>();
function ordinaryLeaderSurface(policy:OrdinaryLeaderSupport):void {
  if(policy.surface==='native-desktop'){const wallet=walletKeystore.getUnlocked();if(!wallet)return fail('wallet');WalletKeystore.assertOrdinaryDesktopContext(wallet,policy,storage);foreground();return;}
  const runtime=typeof chrome==='undefined'?undefined:chrome.runtime;
  if(Object.getPrototypeOf(storage)!==ChromeLocalStorage.prototype||typeof location==='undefined'||!extensionPageOk(policy.extensionId,runtime)||typeof runtime.getManifest!=='function'||runtime.getManifest().manifest_version!==3
    ||typeof window==='undefined'||window.top!==window)return fail('artifact');
  foreground();
}
async function captureOrdinarySource(wallet:UnlockedWallet,initial:Readonly<OrdinaryLeaderAdmission>|null,proposal?:OwnedJournalProposal,pair:Readonly<NativeChainPair>=LEGACY_NATIVE_CHAIN_PAIR):Promise<OrdinarySourceOwner>{
  const support=currentHistoricalLeaderSupport(pair);if(!support)return fail('capability');
  if(support.surface==='native-desktop')await walletKeystore.prepareOrdinaryDesktopContext(wallet);
  const source=await settlementBackupArtifact(pair),backend=backendScope(api),dialect=api.getWalletApiStyle(),signal=walletKeystore.captureSessionSignal(wallet);
  const supportIdentity=canonicalJson(support),initialIdentity=initial?canonicalJson(initial):null;
  const check=(funding:boolean)=>{
    walletKeystore.assertUnlockedWallet(wallet);if(signal.aborted||!backend.current()||api.getWalletApiStyle()!==dialect)return fail('wallet');
    const selected=currentHistoricalLeaderSupport(pair);if(!selected||canonicalJson(selected)!==supportIdentity)return fail('capability');
    ordinaryLeaderSurface(selected);source.assertCurrent();if(!ordinaryLeaderArtifactMatches(selected,source.value))return fail('artifact');
    if(funding){const selectedInitial=currentOrdinaryLeaderAdmission(pair);if(!initial||!selectedInitial||canonicalJson(selectedInitial)!==initialIdentity)return fail('capability');
      ordinaryLeaderSurface(selectedInitial);if(!ordinaryLeaderArtifactMatches(selectedInitial,source.value))return fail('artifact');}
  };
  check(initial!==null);return Object.freeze({initial,support,source,check,...(proposal?{proposal:Object.freeze({...proposal})}:{})});
}
/** Display and execution use the same private registration. Copied handles cannot enter it. */
function leaderSettlementPresentation(owners:WeakMap<OwnedSettlementHandle,OrdinarySettlementOwner>,handle:OwnedSettlementHandle):Readonly<{settlementPreparation:'available'|'unavailable';settlementActions:readonly NativeSwapSettlementActionName[]}>{
  const owner=owners.get(handle);if(!owner)return Object.freeze({settlementPreparation:'unavailable' as const,settlementActions:Object.freeze([])});
  owner.source.check(owner.original&&owner.phase==='ReservedUnsigned');
  if(owner.phase===undefined)return Object.freeze({settlementPreparation:'unavailable' as const,settlementActions:Object.freeze([])});
  const metadata=owner.current();
  const actions=ordinaryLeaderActionProjection(metadata,owner.phase,owner.original,handle.readyBackupFileView().phase==='verified');
  return Object.freeze({settlementPreparation:'available' as const,settlementActions:Object.freeze([...actions,...(actions.includes('observe-wow')&&handle.canDiscoverWowDeposits?.()?['discover-wow' as const]:[])])});
}
/** Display and execution use the same private forward registration. */
export function ordinaryLeaderPresentation(maker:NativeMakerCoordinator|undefined,handle?:OwnedSettlementHandle):ReturnType<typeof leaderSettlementPresentation>{
  if(handle)return leaderSettlementPresentation(ordinarySettlementOwners,handle);
  const session=maker?ordinaryMakerSessions.get(maker):undefined,owner=session?ordinaryMakerOwners.get(session):undefined;
  if(!owner)return Object.freeze({settlementPreparation:'unavailable' as const,settlementActions:Object.freeze([])});
  session!.checkOwner();owner.check(true);return Object.freeze({settlementPreparation:'available' as const,settlementActions:Object.freeze([])});
}
async function refreshLeaderPresentation(owners:WeakMap<OwnedSettlementHandle,OrdinarySettlementOwner>,handle:OwnedSettlementHandle):Promise<void>{
  const owner=owners.get(handle);if(!owner)return;if(owner.busy)return fail('busy');owner.busy=true;
  try{owner.phase=undefined;await owner.refresh();}finally{owner.busy=false;}
}
/** Normal manager dispatch only. This is not an attestation of arbitrary same-bundle JavaScript. */
async function dispatchLeaderSettlement(owners:WeakMap<OwnedSettlementHandle,OrdinarySettlementOwner>,handle:OwnedSettlementHandle,input:NativeSwapSettlementRequest):Promise<boolean>{
  const owner=owners.get(handle);if(!owner||owner.busy)return fail('capability');
  const request=makerSettlementRequest(input),action=request.action==='publish-recovery'?`publish-recovery:${request.kind}` as const:request.action;
  owner.busy=true;
  try{
    owner.phase=undefined;await owner.refresh();owner.source.check(action==='fund-lock');owner.current();
    if(!leaderSettlementPresentation(owners,handle).settlementActions.includes(action))return fail('capability');
    if('retry'in request){const kind=request.action==='publish-recovery'?request.kind:request.action==='publish-msg4'?'msg4':'msg5';
      const effect=owner.current().effects.find(value=>value.kind===kind);if(!effect||request.retry!==(effect.attempts>0)||effect.attempts>0&&!['intent','unknown'].includes(effect.state))return fail('capability');}
    const initialWatch=request.action==='register-wow-watch'&&owner.original&&owner.phase==='ReservedUnsigned'&&!owner.current().watchAcknowledged;
    // While native work is in flight, snapshots must not read busy native metadata.
    owner.phase=undefined;let ok=true;
    switch(request.action){
      case 'discover-wow':await handle.discoverWowDeposits!();break;
      case 'register-wow-watch':await handle.registerWowWatch();break;
      case 'fund-lock':ok=(await handle.fundLock()).ok;break;
      case 'retry-funding-intent':ok=(await handle.retryFundingIntent()).ok;break;
      case 'observe-wow':await handle.observeWowDeposit(request.transaction32);break;
      case 'publish-msg4':await handle.publishMsg4(request.retry);break;
      case 'release-msg5':await handle.releaseMsg5(request.retry);break;
      case 'prepare-wow-sweep':await handle.prepareWowSweep();break;
      case 'publish-recovery':await handle.publishRecovery(request.kind,request.retry);break;
    }
    owner.phase=undefined;await owner.refresh(initialWatch);return ok;
  }catch(error){owner.phase=undefined;throw error;}finally{owner.busy=false;}
}
async function registerOrdinarySettlement(handle:OwnedSettlementHandle,native:NativeSettlement,host:NativeSettlementHost,session:Session,original:boolean):Promise<void>{
  const source=original?ordinaryMakerOwners.get(session):currentHistoricalLeaderSupport(session.pair)?await captureOrdinarySource(session.wallet,null,undefined,session.pair):undefined;
  if(!source)return;
  await registerLeaderSettlementIn(ordinarySettlementOwners,handle,native,host,session,source,original);
}
async function registerLeaderSettlementIn(owners:WeakMap<OwnedSettlementHandle,OrdinarySettlementOwner>,handle:OwnedSettlementHandle,native:NativeSettlement,host:NativeSettlementHost,session:Session,source:LeaderPresentationSource,original:boolean):Promise<void>{
  if(ordinarySettlementOwners.has(handle)||reverseLeaderOwners.settlements.has(handle))return fail('capability');
  session.checkOwner();source.check(original);
  const initial=nativeSwapSettlementView(native.metadata());
  let capsuleDigest32=initial.capsuleDigest32,watchAcknowledged=initial.watchAcknowledged;
  let checkpointDigest32=initial.checkpointDigest32,checkpointRevision=initial.checkpointRevision;
  const read=(initialWatchCompleted=false)=>{
    source.check(false);const value=nativeSwapSettlementView(handle.metadata());
    if(value.session32!==initial.session32||value.graphDigest32!==initial.graphDigest32||value.unsignedLockTxid!==initial.unsignedLockTxid)return fail('storage');
    if(initialWatchCompleted){
      // Native digest gains its immutable origin watch receipt exactly once, before any funding intent.
      if(!original||watchAcknowledged||!value.watchAcknowledged||value.fundingObserved||value.capsuleDigest32===capsuleDigest32
        ||value.checkpointDigest32===checkpointDigest32||BigInt(value.checkpointRevision)<=BigInt(checkpointRevision))return fail('storage');
    }else if(value.capsuleDigest32!==capsuleDigest32)return fail('storage');
    return value;
  };
  const owner:OrdinarySettlementOwner={original,source,phase:undefined,busy:false,current(){return read();},async refresh(initialWatchCompleted=false){
    const before=read(initialWatchCompleted),facts=await readLeaderSettlementFundingPhase(host,native.metadata()),after=read(initialWatchCompleted);
    if(canonicalJson(before)!==canonicalJson(after)||(initialWatchCompleted&&(facts.state!=='ReservedUnsigned'||facts.capsuleDigest32!==null)))return fail('storage');
    // The Core inspection has checked the unchanged descriptor, unsigned ledger and exact stored checkpoint.
    capsuleDigest32=after.capsuleDigest32;watchAcknowledged=after.watchAcknowledged;
    checkpointDigest32=after.checkpointDigest32;checkpointRevision=after.checkpointRevision;owner.phase=facts.state;
  }};
  await owner.refresh();session.checkOwner();source.check(original);
  if(ordinarySettlementOwners.has(handle)||reverseLeaderOwners.settlements.has(handle))return fail('capability');
  owners.set(handle,owner);
}

/** Private registrations are issued only by the genuine reverse requester continuation. */
const reverseLeaderOwners={
  sources:new WeakMap<Session,LeaderPresentationSource>(),
  continuations:new WeakMap<object,Session>(),
  settlements:new WeakMap<OwnedSettlementHandle,OrdinarySettlementOwner>(),
  registerContinuation(owner:object,session:Session,source:LeaderPresentationSource):void{
    if(!owner||typeof owner!=='object'||this.continuations.has(owner)||this.sources.has(session)||ordinaryMakerOwners.has(session))return fail('capability');
    session.checkOwner();source.check(true);if(!source.initial)return fail('capability');
    this.sources.set(session,source);this.continuations.set(owner,session);
  },
  async registerSettlement(handle:OwnedSettlementHandle,native:NativeSettlement,host:NativeSettlementHost,session:Session,source:LeaderPresentationSource):Promise<void>{
    if(this.sources.get(session)!==source)return fail('capability');session.checkOwner();source.check(true);
    await registerLeaderSettlementIn(this.settlements,handle,native,host,session,source,true);
  },
};
export function refreshOrdinaryLeaderPresentation(handle:OwnedSettlementHandle):Promise<void>{return refreshLeaderPresentation(ordinarySettlementOwners,handle);}
export function dispatchOrdinaryLeaderSettlement(handle:OwnedSettlementHandle,input:NativeSwapSettlementRequest):Promise<boolean>{return dispatchLeaderSettlement(ordinarySettlementOwners,handle,input);}
/** Reverse handles never acquire a forward maker registration. */
export function ordinaryReverseLeaderPresentation(continuation:object|undefined,handle?:OwnedSettlementHandle):ReturnType<typeof leaderSettlementPresentation>{
  if(handle)return leaderSettlementPresentation(reverseLeaderOwners.settlements,handle);
  const session=continuation?reverseLeaderOwners.continuations.get(continuation):undefined,source=session?reverseLeaderOwners.sources.get(session):undefined;
  if(!session||!source)return Object.freeze({settlementPreparation:'unavailable' as const,settlementActions:Object.freeze([])});
  session.checkOwner();source.check(true);return Object.freeze({settlementPreparation:'available' as const,settlementActions:Object.freeze([])});
}
export function refreshOrdinaryReverseLeaderPresentation(handle:OwnedSettlementHandle):Promise<void>{return refreshLeaderPresentation(reverseLeaderOwners.settlements,handle);}
export function dispatchOrdinaryReverseLeaderSettlement(handle:OwnedSettlementHandle,input:NativeSwapSettlementRequest):Promise<boolean>{return dispatchLeaderSettlement(reverseLeaderOwners.settlements,handle,input);}
/** Resolve only a private registration made after genuine native historical opening. */
function historicalLeaderMap(handle:OwnedSettlementHandle){
 const saved=historicalSettlementSources.get(handle);if(!saved)return undefined;saved.source.check(false);
 const map=saved.reverse?reverseLeaderOwners.settlements:ordinarySettlementOwners,registered=map.get(handle);
 if(!registered||registered.original||registered.source!==saved.source)return fail('capability');return map;
}
export function historicalLeaderPresentation(handle:OwnedSettlementHandle):ReturnType<typeof leaderSettlementPresentation>{const map=historicalLeaderMap(handle);return map?leaderSettlementPresentation(map,handle):Object.freeze({settlementPreparation:'unavailable' as const,settlementActions:Object.freeze([])});}
export function refreshHistoricalLeaderPresentation(handle:OwnedSettlementHandle):Promise<void>{const map=historicalLeaderMap(handle);return map?refreshLeaderPresentation(map,handle):Promise.resolve();}
export function dispatchHistoricalLeaderSettlement(handle:OwnedSettlementHandle,request:NativeSwapSettlementRequest):Promise<boolean>{const map=historicalLeaderMap(handle);if(!map)return Promise.reject(new ProtocolOwnerRefusal('capability'));return dispatchLeaderSettlement(map,handle,request);}
const firstMakerCases=new WeakMap<Session,FirstMakerCase>();
const firstMakerSessions=new WeakMap<NativeMakerCoordinator,Session>();
export interface FirstNativeLeaderMakerTerms {
  readonly case32:string;
  readonly proposal:OwnedJournalProposal;readonly relays:readonly string[];readonly wowSweepFeeAtoms:string;
  readonly walletFingerprint:string;readonly backendUrl:string;readonly backendDialect:'flat'|'namespaced';readonly backendIdentity32:string;
}
function firstMakerTerms(policy:Readonly<FirstOriginalLeaderAdmission>):FirstNativeLeaderMakerTerms {
  return Object.freeze({case32:policy.case32,proposal:Object.freeze({...policy.proposal}),relays:Object.freeze([...policy.relayUrls]),wowSweepFeeAtoms:policy.fees.wowSweepAtoms,
    walletFingerprint:policy.walletFingerprint,backendUrl:policy.backend.url,backendDialect:policy.backend.dialect,backendIdentity32:policy.backend.identity32});
}
/** Browser-only preview. Enrollment independently proves the same surface. */
function firstMakerBrowserSurface(policy:Readonly<FirstNativeLeaderAdmission>):boolean {
  try{
    const host=typeof chrome==='undefined'?undefined:chrome.runtime;
    return Object.getPrototypeOf(storage)===ChromeLocalStorage.prototype&&typeof location!=='undefined'
      &&extensionPageOk(policy.extensionId,host)
      &&typeof host.getManifest==='function'&&host.getManifest().manifest_version===3;
  }catch{throw new FirstNativeLeaderRefusal('surface');}
}
/** Source-selected public terms only. Unknown or malformed admission remains a refusal. */
export function readFirstNativeLeaderTerms():FirstNativeLeaderMakerTerms|null {
  try{const policy=currentFirstNativeLeaderAdmission();return firstMakerBrowserSurface(policy)?firstMakerTerms(policy):null;}
  catch(error){if(error instanceof FirstNativeLeaderRefusal&&error.cause==='closed')return null;throw error;}
}
/** Desktop preview reads reviewed source only and never acquires native custody. */
export function readFirstDesktopLeaderTerms():FirstNativeLeaderMakerTerms|null {
  try{return firstMakerTerms(currentFirstDesktopLeaderAdmission());}
  catch(error){if(error instanceof FirstNativeLeaderRefusal&&error.cause==='closed')return null;throw error;}
}
const firstMakerSettlements=new WeakMap<OwnedSettlementHandle,{session:Session;check:()=>void}>();
/** Presentation only. Neither copied terms nor action names grant native authority. */
export function firstNativeLeaderMakerPresentation(maker:NativeMakerCoordinator,settlement?:OwnedSettlementHandle):Readonly<{
  terms:FirstNativeLeaderMakerTerms;settlementActions:readonly import('@smirk/ui').NativeSwapSettlementActionName[];
}> {
  const s=maker&&typeof maker==='object'?firstMakerSessions.get(maker):undefined;if(!s)return fail('capability');
  const saved=firstMakerPublicOriginal(s);
  if(settlement!==undefined){
    const owned=firstMakerSettlements.get(settlement);if(!owned||owned.session!==s)return fail('capability');
    owned.check();if(firstMakerPublicOriginal(s)!==saved)return fail('capability');
  }
  return Object.freeze({terms:firstMakerTerms(saved.policy),settlementActions:Object.freeze(settlement===undefined?[]:[
    'register-wow-watch','fund-lock','retry-funding-intent','observe-wow','publish-msg4','release-msg5','prepare-wow-sweep',
    'publish-recovery:refund','publish-recovery:refund-spend','publish-recovery:wow-sweep',
  ] as const)});
}
/** Fixed source-selected entry. No caller case, wallet, source or host is accepted. */
export async function createFirstNativeLeaderMaker(cancelSignal:AbortSignal):Promise<NativeMakerCoordinator> {
  const policy=currentFirstNativeLeaderAdmission();
  if(!(cancelSignal instanceof AbortSignal)||cancelSignal.aborted)return fail('canceled');
  return createNativeMakerOwned(policy.proposal,policy.relayUrls,policy.discoveryRecipient33,cancelSignal,undefined,policy);
}
/** Fixed desktop entry, independently admitted by the native enrollment adapter. */
export async function createFirstDesktopLeaderMaker(cancelSignal:AbortSignal):Promise<NativeMakerCoordinator> {
  const policy=currentFirstDesktopLeaderAdmission();
  if(!(cancelSignal instanceof AbortSignal)||cancelSignal.aborted)return fail('canceled');
  return createNativeMakerOwned(policy.proposal,policy.relayUrls,policy.discoveryRecipient33,cancelSignal,undefined,policy);
}
async function checkFirstMakerCase(s:Session):Promise<void> {
  if(!firstMakerCases.has(s))return;
  const saved=assertFirstMakerCase(s);
  const policy=await WalletKeystore.checkFirstNativeLeaderEnrollment(saved.enrollment,s.wallet,s.controller.signal);
  if(assertFirstMakerCase(s)!==saved||policy!==saved.policy)return fail('capability');
}
function assertFirstMakerCase(s:Session):FirstMakerCase {
  const saved=firstMakerCases.get(s);if(!saved)return fail('capability');
  s.checkOwner();saved.source.assertCurrent();
  if(WalletKeystore.assertFirstNativeLeaderEnrollment(saved.enrollment,s.wallet,s.controller.signal)!==saved.policy)return fail('capability');
  assertFirstMakerConstraints(saved.policy,saved.policy.proposal,api.getBaseUrl(),api.getWalletApiStyle(),saved.policy.relayUrls,s.wallet.fingerprint,s.deadline);
  return saved;
}
export interface FirstNativeLeaderPublicCase {
  readonly schema:1;readonly kind:'native-first-leader-public-case';readonly network:'mainnet';readonly direction:'LtcForWow';
  readonly case32:string;readonly campaign32:string;readonly allocationDigest32:string;readonly clientSourceCommit40:string;
  readonly source:NativeSettlementBackupBundle['source'];readonly descriptor:JournalDescriptor;
  readonly offer:NativeFollowerOffer;readonly proposal:OwnedJournalProposal;readonly discoveryRecipient33:string;
  readonly relayUrls:readonly string[];readonly publication:Readonly<{eventId32:string;outcome:'submitted'|'unknown';relayAcknowledgements:number}>;
  readonly financialAuthority:false;readonly stockReceiptVerified:false;
}
interface FirstMakerPublicCandidate {readonly saved:FirstMakerCase;readonly offer:NativeFollowerOffer;readonly clientSourceCommit40:string}
const firstMakerPublications=new WeakMap<Session,Readonly<{saved:FirstMakerCase;value:FirstNativeLeaderPublicCase}>>();
function firstMakerPublicOriginal(s:Session):FirstMakerCase {
  const saved=assertFirstMakerCase(s);if(!saved.parent||!saved.descriptor)return fail('capability');
  assertFirstNativeLeaderOriginal(saved.parent,saved.enrollment,s.wallet);return saved;
}
async function firstMakerPublicClientSource(s:Session):Promise<string> {
  await checkFirstMakerCase(s);const saved=firstMakerPublicOriginal(s),{configuration}=await import('@smirk/internal/native-swap-product-config');
  await checkFirstMakerCase(s);if(firstMakerPublicOriginal(s)!==saved||!configuration.enabled
    ||configuration.clientSourceCommit40!==saved.policy.clientSourceCommit40)return fail('artifact');
  return configuration.clientSourceCommit40;
}
async function captureFirstMakerPublicOffer(s:Session,frames:readonly NativeMakerCachedFrame[]):Promise<FirstMakerPublicCandidate> {
  const saved=firstMakerPublicOriginal(s);if(frames.length!==1)return fail('storage');
  const frame=frames[0]!,owned=new Uint8Array(frame.wire);
  try{
    const clientSourceCommit40=await firstMakerPublicClientSource(s);if(firstMakerPublicOriginal(s)!==saved)return fail('capability');
    const offer=await inspectNativeFollowerOffer(owned);if(firstMakerPublicOriginal(s)!==saved)return fail('capability');
    const {deadline:_deadline,...terms}=saved.policy.proposal;
    if(offer.digest32!==bytesToHex(sha256(frame.wire))||offer.eventId32!==frame.eventId
      ||canonicalJson(offer.proposal)!==canonicalJson(terms)||Number(offer.validUntil)>Math.min(frame.expires,frame.semanticDeadline,s.deadline)
      ||Number(offer.validUntil)<=s.checkOwner())return fail('storage');
    return Object.freeze({saved,offer,clientSourceCommit40});
  }finally{owned.fill(0);}
}
function copyFirstMakerPublicCase(value:FirstNativeLeaderPublicCase):FirstNativeLeaderPublicCase {
  return Object.freeze({...value,source:Object.freeze({...value.source}),descriptor:Object.freeze({...value.descriptor}),
    offer:Object.freeze({...value.offer,proposal:Object.freeze({...value.offer.proposal})}),proposal:Object.freeze({...value.proposal}),
    relayUrls:Object.freeze([...value.relayUrls]),publication:Object.freeze({...value.publication})});
}
function retainFirstMakerPublicOffer(s:Session,candidate:FirstMakerPublicCandidate,deliveries:readonly import('./native-maker-relay').NativeMakerRelayDelivery[]):void {
  const saved=firstMakerPublicOriginal(s);if(saved!==candidate.saved||!saved.descriptor||deliveries.length!==1)return fail('capability');
  const delivery=deliveries[0]!;
  if(delivery.eventId!==candidate.offer.eventId32||!['submitted','unknown'].includes(delivery.outcome)
    ||!Number.isSafeInteger(delivery.relayAcknowledgements)||delivery.relayAcknowledgements<0||delivery.relayAcknowledgements>saved.policy.relayUrls.length)return fail('storage');
  const value:FirstNativeLeaderPublicCase={schema:1,kind:'native-first-leader-public-case',network:'mainnet',direction:'LtcForWow',
    case32:saved.policy.case32,campaign32:saved.policy.campaign32,allocationDigest32:saved.policy.allocationDigest32,
    clientSourceCommit40:candidate.clientSourceCommit40,source:saved.source.value,descriptor:saved.descriptor,offer:candidate.offer,
    proposal:saved.policy.proposal,discoveryRecipient33:saved.policy.discoveryRecipient33,relayUrls:saved.policy.relayUrls,
    publication:{eventId32:delivery.eventId,outcome:delivery.outcome,relayAcknowledgements:delivery.relayAcknowledgements},financialAuthority:false,stockReceiptVerified:false};
  firstMakerPublications.set(s,Object.freeze({saved,value:copyFirstMakerPublicCase(value)}));
}
/** Readonly public stock review data. Only the actual fixed real-case original maker can export it. */
export async function exportFirstNativeLeaderPublicCase(maker:NativeMakerCoordinator):Promise<FirstNativeLeaderPublicCase> {
  const s=firstMakerSessions.get(maker);if(!s)return fail('capability');
  try{
    const saved=firstMakerPublicOriginal(s),publication=firstMakerPublications.get(s),view=maker.view();
    if(!publication||publication.saved!==saved||view.phase!=='awaiting-connect'||view.busy)return fail('capability');
    const clientSourceCommit40=await firstMakerPublicClientSource(s);
    if(firstMakerSessions.get(maker)!==s||firstMakerPublicOriginal(s)!==saved||firstMakerPublications.get(s)!==publication
      ||clientSourceCommit40!==publication.value.clientSourceCommit40||maker.view().phase!=='awaiting-connect'||maker.view().busy)return fail('capability');
    if(Number(publication.value.offer.validUntil)<=s.checkOwner())return fail('clock');
    return copyFirstMakerPublicCase(publication.value);
  }catch(error){firstMakerPublications.delete(s);throw error;}
}
async function confirmFirstMakerPassword(s:Session,policy:Readonly<FirstOriginalLeaderAdmission>):Promise<FirstNativeLeaderEnrollment> {
  const scope=s.foregroundEpoch.capture();scope.assertCurrent();s.checkOwner();
  const {promptOperationPassword}=await import('./operation-password-dialog');scope.assertCurrent();s.checkOwner();
  let closed=false,enrollment:FirstNativeLeaderEnrollment|undefined,verification:Promise<void>|undefined,caught=false,primary:unknown;
  try{
    await promptOperationPassword('Initialize the confirmed first maker case.',password=>{
      if(closed||verification)return Promise.reject(new ProtocolOwnerRefusal('busy'));
      let resolve!:()=>void,reject!:(error:unknown)=>void;
      const task=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});verification=task;s.trackTerminal(task);void task.catch(()=>{});
      void (async()=>{
        let acquired:FirstNativeLeaderEnrollment|undefined;
        try{
          scope.assertCurrent();s.checkOwner();
          acquired=await (policy.surface==='native-desktop-macos'
            ?walletKeystore.captureFirstDesktopLeaderEnrollment(password,s.controller.signal)
            :walletKeystore.captureFirstNativeLeaderEnrollment(password,s.controller.signal));
          if(closed){await WalletKeystore.closeFirstNativeLeaderEnrollment(acquired);return fail('canceled');}
          scope.assertCurrent();s.checkOwner();
          if(WalletKeystore.assertFirstNativeLeaderEnrollment(acquired,s.wallet,s.controller.signal)!==policy)return fail('capability');
          enrollment=acquired;resolve();
        }catch(error){
          try{if(acquired)await WalletKeystore.closeFirstNativeLeaderEnrollment(acquired);}catch(cleanup){reject(new AggregateError([error,cleanup],'Native maker password verification or retirement refused.'));return;}
          reject(error);
        }
        finally{if(verification===task)verification=undefined;}
      })();return task;
    },scope.signal);
    scope.assertCurrent();s.checkOwner();if(!enrollment)return fail('password');
  }catch(error){caught=true;primary=error;}
  closed=true;const pending=verification;if(pending)await pending.catch(()=>undefined);
  if(caught){
    try{if(enrollment)await WalletKeystore.closeFirstNativeLeaderEnrollment(enrollment);}catch(cleanup){throw new AggregateError([primary,cleanup],'Native maker password confirmation or retirement refused.');}
    throw primary;
  }
  return enrollment!;
}
/** Source-only admission probe runs before inspecting caller-controlled arguments. */
function anyOrdinaryPairSource(role:'leader'|'follower'|'reverse-maker'|'reverse-requester'):boolean {
 if(!LTC_SPEND_LEDGER_INSTALLATION_ENABLED||!WOW_SPEND_LEDGER_INSTALLATION_ENABLED)return false;
 return [['2','6'],['2','9'],['3','6'],['3','9']].some(([from,to])=>{
  const pair=nativeChainPair(from,to).pair;
  if(role==='leader')return Boolean(currentOrdinaryLeaderAdmission(pair)&&currentHistoricalLeaderSupport(pair));
  if(role==='follower')return Boolean(currentOrdinaryFollowerAdmission(pair)&&currentHistoricalFollowerSupport(pair));
  const initial=role==='reverse-maker'?currentOrdinaryReverseMakerAdmission(ORDINARY_LEADER_BUILD_SURFACE,pair):currentOrdinaryReverseRequesterAdmission(ORDINARY_LEADER_BUILD_SURFACE,pair);
  const historical=role==='reverse-maker'?currentHistoricalReverseMakerSupport(ORDINARY_LEADER_BUILD_SURFACE,pair):currentHistoricalReverseRequesterSupport(ORDINARY_LEADER_BUILD_SURFACE,pair);
  return Boolean(initial&&historical&&canonicalJson(initial.source)===canonicalJson(historical.source));
 });
}
export async function createNativeMaker(input:unknown,relayUrls:readonly string[],discoveryRecipient:string,cancelSignal?:AbortSignal):Promise<NativeMakerCoordinator>{
  // Presentation is not authority: refuse before terms prompts, enrollment or journal creation.
  if(!anyOrdinaryPairSource('leader'))return fail('capability');
  const p=proposal(input),pair=nativeChainPair(p.coin_from,p.coin_to).pair;
  const initial=currentOrdinaryLeaderAdmission(pair),historical=currentHistoricalLeaderSupport(pair);
  if(!initial||!historical||!LTC_SPEND_LEDGER_INSTALLATION_ENABLED||!WOW_SPEND_LEDGER_INSTALLATION_ENABLED)return fail('capability');
  if(initial.surface==='persistent-browser-mv3')ordinaryLeaderSurface(initial);if(historical.surface==='persistent-browser-mv3')ordinaryLeaderSurface(historical);
  const wallet=walletKeystore.getUnlocked();if(!wallet)return fail('wallet');
  const source=await captureOrdinarySource(wallet,initial,p,pair);source.check(true);
  assertOrdinaryLeaderTerms(initial,p);
  if(cancelSignal?.aborted)return fail('canceled');
  return createNativeMakerOwned(p,relayUrls,discoveryRecipient,cancelSignal);
}
export async function createSyntheticLeaderQualificationMaker(creation:SyntheticLeaderCreation,input:unknown,relayUrls:readonly string[],discoveryRecipient:string,cancelSignal:AbortSignal):Promise<NativeMakerCoordinator>{
  const configuration=currentNativeLeaderFundingQualification(),wallet=walletKeystore.getUnlocked();
  if(configuration.purpose!=='synthetic-native-leader-postsign')return fail('capability');
  if(!wallet)return fail('wallet');WalletKeystore.assertSyntheticLeaderCreation(creation,walletKeystore,wallet);
  const p=proposal(input),fixed={protocol_version:'8',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',lock_type:'2',lock_value:'172800',swap_type:'5',fee_from:'1000',fee_to:'260000000'};
  for(const[key,value]of Object.entries(fixed))if((p as unknown as Record<string,string>)[key]!==value)return fail('arguments');
  const now=Math.floor(clock()/1000),until=Number(p.deadline),valid=Number(p.time_valid);
  if(p.message_nets!=='nostr'||!Number.isSafeInteger(now)||!Number.isSafeInteger(until)||!Number.isSafeInteger(valid)
    ||valid<720||valid>1200||until-now<840||until-now>1800||valid+120>until-now
    ||wallet.sessionExpiresAtMs!==undefined&&until>Math.floor(wallet.sessionExpiresAtMs/1000))return fail('clock');
  if(api.getBaseUrl()!==configuration.origin+'/api/v1'||api.getWalletApiStyle()!=='namespaced'||relayUrls.length!==1||relayUrls[0]!==configuration.origin.replace('http:','ws:')+'/relay')return fail('backend');
  return createNativeMakerOwned(p,relayUrls,discoveryRecipient,cancelSignal,creation);
}
/** Fixed loopback I/O only, with no synthetic funding-host registration. */
export async function createSyntheticMakerIoQualificationMaker(creation:SyntheticLeaderCreation,input:unknown,relayUrls:readonly string[],discoveryRecipient:string,cancelSignal:AbortSignal):Promise<NativeMakerCoordinator>{
  const configuration=currentNativeLeaderFundingQualification(),wallet=walletKeystore.getUnlocked();
  if(configuration.purpose!=='synthetic-native-maker-io')return fail('capability');
  if(!wallet)return fail('wallet');WalletKeystore.assertSyntheticLeaderCreation(creation,walletKeystore,wallet);
  if(!(cancelSignal instanceof AbortSignal)||cancelSignal.aborted)return fail('canceled');
  const p=proposal(input),fixed={protocol_version:'8',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',time_valid:'172800',lock_type:'2',lock_value:'172800',swap_type:'5',fee_from:'1000',fee_to:'260000000'};
  for(const[key,value]of Object.entries(fixed))if((p as unknown as Record<string,string>)[key]!==value)return fail('arguments');
  const now=Math.floor(clock()/1000),until=Number(p.deadline);
  if(p.message_nets!=='nostr'||!Number.isSafeInteger(now)||!Number.isSafeInteger(until)||until-now<172800||until-now>173100
    ||wallet.sessionExpiresAtMs!==undefined&&until>Math.floor(wallet.sessionExpiresAtMs/1000))return fail('clock');
  if(api.getBaseUrl()!==configuration.origin+'/api/v1'||api.getWalletApiStyle()!=='namespaced'||relayUrls.length!==1||relayUrls[0]!==configuration.origin.replace('http:','ws:')+'/relay')return fail('backend');
  return createNativeMakerOwned(p,relayUrls,discoveryRecipient,cancelSignal,creation);
}
/** Fresh disposable maker for the fixed two-profile follower funding qualification. */
export async function createSyntheticFollowerFundingQualificationMaker(creation:SyntheticLeaderCreation,input:unknown,relayUrls:readonly string[],discoveryRecipient:string,cancelSignal:AbortSignal):Promise<NativeMakerCoordinator>{
  const configuration=currentNativeLeaderFundingQualification(),wallet=walletKeystore.getUnlocked();
  if(configuration.purpose!=='synthetic-native-follower-funding')return fail('capability');
  if(!wallet)return fail('wallet');WalletKeystore.assertSyntheticLeaderCreation(creation,walletKeystore,wallet);
  const p=proposal(input),fixed={protocol_version:'8',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',time_valid:'3600',lock_type:'2',lock_value:'172800',swap_type:'5',fee_from:'1000',fee_to:'260000000'};
  for(const[key,value]of Object.entries(fixed))if((p as unknown as Record<string,string>)[key]!==value)return fail('arguments');
  const now=Math.floor(clock()/1000),until=Number(p.deadline);
  if(p.message_nets!=='nostr'||!Number.isSafeInteger(now)||!Number.isSafeInteger(until)
    ||until-now<172740||until-now>172800||wallet.sessionExpiresAtMs===undefined||until>Math.floor(wallet.sessionExpiresAtMs/1000))return fail('clock');
  if(api.getBaseUrl()!==configuration.origin+'/api/v1'||api.getWalletApiStyle()!=='namespaced'||relayUrls.length!==1||relayUrls[0]!==configuration.origin.replace('http:','ws:')+'/relay')return fail('backend');
  return createNativeMakerOwned(p,relayUrls,discoveryRecipient,cancelSignal,creation);
}
/** Fresh disposable original journal for the exact loopback settlement controller qualification. */
export async function createSyntheticSettlementQualificationJournal(creation:SyntheticLeaderCreation,input:unknown,relayUrls:readonly string[],cancelSignal:AbortSignal):Promise<OwnedJournalHandle & {suspendForeground():Promise<void>;resumeForeground():void}> {
  const configuration=currentNativeLeaderFundingQualification(),wallet=walletKeystore.getUnlocked();
  if(configuration.purpose!=='synthetic-native-settlement-wallet')return fail('capability');
  if(!wallet)return fail('wallet');WalletKeystore.assertSyntheticLeaderCreation(creation,walletKeystore,wallet);
  if(!(cancelSignal instanceof AbortSignal)||cancelSignal.aborted)return fail('canceled');
  const p=proposal(input),fixed={protocol_version:'8',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',time_valid:'3600',lock_type:'2',lock_value:'172800',swap_type:'5',fee_from:'1000',fee_to:'260000000'};
  for(const[key,value]of Object.entries(fixed))if((p as unknown as Record<string,string>)[key]!==value)return fail('arguments');
  const now=Math.floor(clock()/1000),until=Number(p.deadline);
  if(p.message_nets!=='nostr'||until-now<600||until-now>7200||wallet.sessionExpiresAtMs!==undefined&&until>Math.floor(wallet.sessionExpiresAtMs/1000))return fail('clock');
  if(api.getBaseUrl()!==configuration.origin+'/api/v1'||api.getWalletApiStyle()!=='namespaced'||relayUrls.length!==1||relayUrls[0]!==configuration.origin.replace('http:','ws:')+'/relay')return fail('backend');
  let session:Session|undefined,suspension:Promise<void>|undefined,retired=false;
  const journal=await createJournal(p,true,undefined,cancelSignal,undefined,{creation,opened(value){session=value;}});
  const current=()=>{WalletKeystore.assertSyntheticLeaderCreation(creation,walletKeystore,wallet);if(!session||cancelSignal.aborted)return fail('canceled');session.checkOwner();return session;};
  return Object.freeze({...journal,
    suspendForeground(){if(suspension)return suspension;const owned=current();owned.foregroundEpoch.suspend();suspension=owned.drain().then(()=>{current();retired=true;});return suspension;},
    resumeForeground(){const owned=current();if(!suspension||!retired)return fail('busy');foreground();owned.foregroundEpoch.resume();suspension=undefined;retired=false;},
  });
}
async function createNativeMakerOwned(input:unknown,relayUrls:readonly string[],discoveryRecipient:string,cancelSignal?:AbortSignal,synthetic?:SyntheticLeaderCreation,firstCase?:Readonly<FirstOriginalLeaderAdmission>):Promise<NativeMakerCoordinator>{
  if(cancelSignal!==undefined&&!(cancelSignal instanceof AbortSignal))return fail('arguments');
  if(cancelSignal?.aborted)return fail('canceled');
  const relays=nativeMakerRelaySelection(relayUrls);
  if(typeof discoveryRecipient!=='string'||!/^(02|03)[0-9a-f]{64}$/.test(discoveryRecipient))return fail('arguments');
  let coordinator:NativeMakerCoordinator|undefined;
  await createJournal(input,true,(owner,s,cache)=>{
    if(synthetic){WalletKeystore.assertSyntheticLeaderCreation(synthetic,walletKeystore,s.wallet);s.syntheticLeaderCreation=synthetic;}
    configureMakerPolicy(s,relays);
    coordinator=new NativeMakerCoordinator(owner,makerIo(s,cache,relays),discoveryRecipient);
    if(firstCase){assertFirstMakerCase(s);firstMakerSessions.set(coordinator,s);}
    else if(ordinaryMakerOwners.has(s))ordinaryMakerSessions.set(coordinator,s);
  },cancelSignal,firstCase);
  if(cancelSignal?.aborted){await coordinator?.close();return fail('canceled');}
  if(firstCase&&(!coordinator||!firstMakerSessions.has(coordinator)))return fail('capability');
  return coordinator??fail('capability');
}
async function retireJournalInitialization(s:Session,life:ReturnType<typeof manage>|undefined,detach:()=>void,primary:unknown):Promise<void> {
  const failures:unknown[]=[];
  const attempt=(work:()=>void)=>{try{work();}catch(error){failures.push(error);}};
  const retiring:Promise<unknown>[]=[];
  const join=(work:()=>unknown)=>{try{retiring.push(Promise.resolve(work()));}catch(error){failures.push(error);}};
  join(()=>{const first=firstMakerCases.get(s);return first?WalletKeystore.closeFirstNativeLeaderEnrollment(first.enrollment):undefined;});
  attempt(detach);attempt(()=>s.controller.signal.removeEventListener('abort',detach));attempt(()=>s.dispose());
  join(()=>life?life.close():s.drain());
  for(const result of await Promise.allSettled(retiring))if(result.status==='rejected')failures.push(result.reason);
  if(failures.length)throw new AggregateError([primary,...failures],'Native journal initialization or retirement refused.');
}
async function createJournal(input:unknown,trade:boolean,maker?:(owner:OwnedJournalHandle,s:Session,cache:MakerFrames)=>void,cancelSignal?:AbortSignal,firstCase?:Readonly<FirstOriginalLeaderAdmission>,qualification?:{creation:SyntheticLeaderCreation;opened(session:Session):void}):Promise<OwnedJournalHandle> {
  const p=proposal(input), s=await capture(Number(uint(p.deadline)),trade,nativeChainPair(p.coin_from,p.coin_to).pair);let life:ReturnType<typeof manage>|undefined;
  const cancel=()=>s.dispose(),detach=()=>cancelSignal?.removeEventListener('abort',cancel);
  s.controller.signal.addEventListener('abort',detach,{once:true});
  cancelSignal?.addEventListener('abort',cancel,{once:true});
  try {
    if(cancelSignal?.aborted){s.dispose();return fail('canceled');}
    const ordinaryEnrollment=trade&&!firstCase&&LTC_SPEND_LEDGER_INSTALLATION_ENABLED&&WOW_SPEND_LEDGER_INSTALLATION_ENABLED;
    const ordinaryPolicy=ordinaryEnrollment?currentOrdinaryLeaderAdmission(s.pair):null;
    if(ordinaryPolicy)assertOrdinaryLeaderTerms(ordinaryPolicy,p);
    const ordinarySource=ordinaryPolicy?await captureOrdinarySource(s.wallet,ordinaryPolicy,p,s.pair):undefined;
    await confirmTerms(p,s,ordinaryEnrollment);s.check();
    if(firstCase){
      assertFirstMakerConstraints(firstCase,p,api.getBaseUrl(),api.getWalletApiStyle(),firstCase.relayUrls,s.wallet.fingerprint,s.deadline);
      const source=await settlementBackupArtifact(s.pair);s.check();source.assertCurrent();
      if(canonicalJson(source.value)!==canonicalJson(firstCase.source))return fail('artifact');
      const enrollment=await confirmFirstMakerPassword(s,firstCase);
      firstMakerCases.set(s,{enrollment,policy:firstCase,source});
      try{await checkFirstMakerCase(s);await walletKeystore.installLtcSpendLedger(s.wallet);s.check();await checkFirstMakerCase(s);}
      catch(error){try{await WalletKeystore.closeFirstNativeLeaderEnrollment(enrollment);}catch(cleanup){throw new AggregateError([error,cleanup],'Native maker installation or retirement refused.');}throw error;}
    }else{
      try{await authorizeOperation('send',s.wallet,ordinaryEnrollment?`Set up protected ${s.pair.utxo.toUpperCase()} and ${s.pair.privacy.toUpperCase()} spending records and initialize this offer.`:'Initialize a local journal for the confirmed offer terms.',s.foregroundEpoch.capture().signal);}catch{return fail('password');}
      if(ordinaryEnrollment){
        await ensureOrdinarySwapEnrollment(walletKeystore,s.wallet,()=>{foreground();s.checkOwner();},s.pair);
        if(ordinarySource){ordinarySource.check(true);ordinaryMakerOwners.set(s,ordinarySource);s.checkOwner();}
      }
    }
    if(s.trade)s.beginStage('initialize',bytesToHex(sha256(encoder.encode(JSON.stringify(p)))));
    foreground();s.check();await checkFirstMakerCase(s);const wasm=await artifact();foreground();s.check();await checkFirstMakerCase(s);
    const capability=mint(s,p,undefined);let actor:Actor;
    try{actor=new wasm.PlatformOwnedJournal(capability.handle);}finally{capability.wipe();}
    life=manage(actor,s);
    if(trade && actor.recoveryCatalogSupported?.()) {
      s.catalogCapture=captureNativeRecoveryCatalog(s.wallet);
      s.catalog=await s.catalogCapture;s.check();
      if(typeof actor.prepareFundedLeader==='function'){
        const codec=await walletKeystore.captureSettlementCodec(s.wallet);s.check();
        s.settlementStore=new SettlementStore(s.wallet,codec);
      }
    }
    await checkFirstMakerCase(s);const raw=await actor.initialize();s.check();await checkFirstMakerCase(s);const publicResult=result(raw,capability.descriptor,'initialized');s.check();
    if(firstCase){const saved=assertFirstMakerCase(s);bindFirstNativeLeaderOriginal(capability.host,saved.enrollment,s.wallet,capability.descriptor,saved.source.value);saved.parent=capability.host;saved.descriptor=publicResult.descriptor;s.check();await checkFirstMakerCase(s);}
    s.endStage();
    const cache=maker?new MakerFrames():undefined;
    const messaging = typeof actor.prepareOfferOnce==='function' && typeof actor.answerConnectOnce==='function'
      ? messagingMethods(actor,s,p,capability.descriptor,capability.session32,capability.host,cache) : {};
    const owner=Object.freeze({...publicResult,close:life.close,...messaging});
    if(qualification){WalletKeystore.assertSyntheticLeaderCreation(qualification.creation,walletKeystore,s.wallet);s.syntheticLeaderCreation=qualification.creation;qualification.opened(s);}
    maker?.(owner,s,cache!);foreground();s.checkOwner();return owner;
  }catch(error){await retireJournalInitialization(s,life,detach,error);throw refusal(error);}
}
export async function observeOwnedJournal(input:unknown):Promise<PublicResult> {
  const old=descriptor(input),s=await capture(undefined,false,nativePairFromDirection(old.direction).pair);let life:ReturnType<typeof manage>|undefined;
  try {
    const wasm=await artifact();s.check();const capability=mint(s,undefined,old);let actor:Actor;
    try{actor=new wasm.PlatformOwnedJournal(capability.handle);}finally{capability.wipe();}
    life=manage(actor,s);
    const raw=await actor.observe();s.check();const publicResult=result(raw,capability.descriptor,'observed');s.check();return publicResult;
  }catch(error){throw refusal(error);}
  finally{s.dispose();if(life)void life.close().catch(()=>{});}
}

export interface OwnedMessagingFrame {
  readonly schema:1; readonly tag:'offer'|'ack'; readonly wire:Uint8Array; readonly eventId:string;
  readonly offerEvent:string; readonly requestEvent:string|null; readonly transcript:string|null;
  readonly semanticDeadline:number; readonly transportExpiresAt:number; readonly validUntil:number;
  readonly fundingReady:false; readonly responderRetained:boolean;
}
interface PreparationState {
  session:Session; actor:Actor; descriptor:JournalDescriptor; session32:string;
  recipient:string; deadline:number;
}
const preparations=new WeakMap<object,PreparationState>();
/** Fixed Rust import. Only the original handle's foreground preparation can mint this entry. */
export function claimMessagingPreparation(capability:unknown):string {
  const state=capability && typeof capability==='object'?preparations.get(capability):undefined;
  if(!state)return fail('capability');preparations.delete(capability as object);
  foreground();state.session.check();
  if(typeof state.actor.prepareOfferOnce!=='function' || state.session.check()>=state.deadline)return fail('capability');
  return JSON.stringify({schema:1,purpose:"prepare_offer_and_ack",session:state.session32,generation:String(state.session.generation),descriptor:JSON.stringify(state.descriptor),
    approval:state.descriptor.approvalCommitment32,recipient:state.recipient,deadline:String(state.deadline)});
}
function confirmMessaging(recipient:string,p:OwnedJournalProposal,s:Session):Promise<void> {
  const promptScope=s.foregroundEpoch.capture();
  promptScope.assertCurrent();foreground();s.check();if(promptOpen)return Promise.reject(new ProtocolOwnerRefusal('foreground'));
  promptOpen=true;const host=document.createElement('div');document.body.appendChild(host);
  return new Promise((resolve,reject)=>{
    let done=false;
    const finish=(yes:boolean)=>{if(done)return;done=true;render(null,host);host.remove();promptOpen=false;promptScope.signal.removeEventListener('abort',cancel);
      if(yes){try{promptScope.assertCurrent();foreground();s.check();resolve();}catch(error){reject(error);}}else reject(new ProtocolOwnerRefusal('canceled'));};
    const cancel=()=>finish(false);promptScope.signal.addEventListener('abort',cancel,{once:true});
    render(<section role="dialog" aria-modal="true" aria-label="Prepare offer messages" style={{position:'fixed',inset:16,zIndex:100001,background:'#18181b',color:'#fff',padding:20,overflow:'auto'}}>
      <h2>Prepare offer messages</h2><p>Prepare one offer and one reply accepting a matching full-amount request. These messages remain local and will not be sent.</p>
      <dl>{terms(p).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        <div><dt>Discovery recipient public key</dt><dd>{recipient}</dd></div></dl>
      <button type="button" data-testid="protocol-messaging-cancel" onClick={()=>finish(false)}>Cancel</button>
      <button type="button" data-testid="protocol-messaging-confirm" onClick={()=>finish(true)}>Prepare messages</button>
    </section>,host);
  });
}
function messagingFrame(value:unknown,tag:'offer'|'ack',s:Session,until:number):OwnedMessagingFrame {
  const v=plain(value,['schema','tag','wire','eventId','offerEvent','requestEvent','transcript','semanticDeadline','transportExpiresAt','validUntil','fundingReady','responderRetained']);
  if(v.schema!==1 || v.tag!==tag || v.fundingReady!==false || v.responderRetained!==(tag==='ack') || !Array.isArray(v.wire) || v.wire.length===0 || v.wire.length>72*1024
    || v.wire.some((n:unknown)=>!Number.isInteger(n)||Number(n)<0||Number(n)>255))return fail('storage');
  for(const key of ['eventId','offerEvent'])h32(v[key]);
  for(const key of ['requestEvent','transcript'])if(tag==='offer'?v[key]!==null:typeof v[key]!=='string')return fail('storage');else if(v[key]!==null)h32(v[key]);
  for(const key of ['semanticDeadline','transportExpiresAt','validUntil'])if(typeof v[key]!=='number'||!Number.isSafeInteger(v[key])||Number(v[key])<=s.check())return fail('clock');
  if(v.validUntil!==Math.min(until,Number(v.semanticDeadline)) || Number(v.validUntil)>s.deadline)return fail('storage');
  return Object.freeze({...v,wire:new Uint8Array(v.wire)}) as unknown as OwnedMessagingFrame;
}
function messagingMethods(actor:Actor,s:Session,p:OwnedJournalProposal,desc:JournalDescriptor,session32:string,parent:ProtocolBridgeHost,cache?:MakerFrames) {
  let busy=false,prepared=false,answered=false,until=0,leaderUsed=false;
  let continuationReady=false,localMaterialized=false;
  let peerDeadline:number|undefined;
  let retainedLeader:{operation?:LtcSpendOperation;reference?:ProtocolUnsignedRef;preview:OwnedLeaderFundingPreview}|undefined;
  const current=()=>{foreground();const now=s.check();if(!s.trade && until && now>=until){s.dispose();return fail('clock');}return now;};
  const expose=(result:OwnedMessagingFrame)=>{const now=current();if(now>=result.validUntil||now>=result.semanticDeadline||now>=result.transportExpiresAt){s.dispose();return fail('clock');}return result;};
  const inspectPeer=(kind:NativePeerCandidate['kind'],input:Uint8Array,splits?:readonly Uint8Array[],internal=false):NativePeerCandidate=>{
    if(busy&&!internal)return fail('busy');foreground();s.checkOwner();
    if(!(input instanceof Uint8Array)||input.length===0||input.length>72*1024)return fail('arguments');
    const owned=new Uint8Array(input);
    let parts:Uint8Array[]|undefined;
    if(kind==='bid'){
      if(!Array.isArray(splits)||splits.length!==4||splits.some(part=>!(part instanceof Uint8Array)||part.length===0||part.length>72*1024))return fail('arguments');
      parts=splits.map(part=>new Uint8Array(part));
    }
    let raw:unknown;
    try{
      const text=kind==='connect'?actor.inspectConnect?.(owned):kind==='bid'?actor.inspectFollowerCandidate?.(owned,parts!):actor.inspectLeaderRecovery?.(owned);
      if(typeof text!=='string'||text.length>512)return fail('artifact');raw=JSON.parse(text);
    }catch(error){
      const typed=refusal(error);s.checkOwner();
      if(typed.storage?.cause==='messaging peer rejected')return fail('peer');
      throw typed;
    }
    s.checkOwner();const value=plain(raw,['schema','kind','digest32','validUntil']);
    const expected=kind==='bid'?bytesToHex(sha256(concatBytes(d('Smirk/native-maker/follower-candidate/v1'),sha256(owned),...parts!.map(part=>sha256(part))))):bytesToHex(sha256(owned));
    if(value.schema!==1||value.kind!==kind||value.digest32!==expected||typeof value.validUntil!=='number'
      ||!Number.isSafeInteger(value.validUntil)||value.validUntil<=s.checkOwner()||value.validUntil>s.deadline)return fail('storage');
    return Object.freeze({schema:1,kind,digest32:expected,validUntil:value.validUntil});
  };
  const inspectFollowerMessage=(input:Uint8Array):NativeFollowerMessage=>{
    if(busy)return fail('busy');foreground();s.checkOwner();
    if(!(input instanceof Uint8Array)||input.length===0||input.length>72*1024)return fail('arguments');
    const owned=new Uint8Array(input);let raw:unknown;
    try{
      const text=actor.inspectFollowerMessage?.(owned);
      if(typeof text!=='string'||text.length>512)return fail('artifact');raw=JSON.parse(text);
    }catch(error){
      const typed=refusal(error);s.checkOwner();
      if(typed.storage?.cause==='messaging peer rejected')return fail('peer');
      throw typed;
    }
    const now=s.checkOwner(),value=plain(raw,['kind','frameDigest32','messageId28','bidId28','parentId28','sequence','validUntil']);
    const expected=bytesToHex(sha256(owned));
    const id28=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{56}$/.test(value);
    if((value.kind!=='bid'&&value.kind!=='split')||value.frameDigest32!==expected
      ||!id28(value.messageId28)||!id28(value.bidId28)||!id28(value.parentId28)
      ||typeof value.validUntil!=='number'||!Number.isSafeInteger(value.validUntil)||value.validUntil<=now||value.validUntil>s.deadline
      ||value.bidId28!==value.parentId28
      ||(value.kind==='bid'?(value.sequence!==null||value.messageId28!==value.bidId28)
        :!([1,2,3,4] as unknown[]).includes(value.sequence)))return fail('storage');
    return Object.freeze({kind:value.kind,frameDigest32:expected,messageId28:value.messageId28,bidId28:value.bidId28,
      parentId28:value.parentId28,sequence:value.sequence as NativeFollowerMessage['sequence'],validUntil:value.validUntil});
  };
  const candidateMethods={
    ...(typeof actor.inspectConnect==='function'?{inspectConnect:(wire:Uint8Array)=>inspectPeer('connect',wire)}:{}),
    ...(typeof actor.inspectFollowerCandidate==='function'?{inspectFollowerCandidate:(bid:Uint8Array,splits:readonly Uint8Array[])=>inspectPeer('bid',bid,splits)}:{}),
    ...(typeof actor.inspectFollowerMessage==='function'?{inspectFollowerMessage}:{}),
    ...(typeof actor.inspectLeaderRecovery==='function'?{inspectLeaderRecovery:(wire:Uint8Array)=>inspectPeer('msg3',wire)}:{}),
  };
  const prepareOfferOnce=(recipient:string):Promise<OwnedMessagingFrame>=>{
    if(busy)return Promise.reject(new ProtocolOwnerRefusal('busy'));
    if(prepared)return Promise.reject(new ProtocolOwnerRefusal('capability'));
    busy=true;
    return (async()=>{
      try {
        current();if(typeof recipient!=='string'||! /^(02|03)[0-9a-f]{64}$/.test(recipient))return fail('arguments');
        await confirmMessaging(recipient,p,s);current();
        try{await authorizeOperation('send',s.wallet,'Prepare one local offer and one matching reply. No messages will be sent.',s.foregroundEpoch.capture().signal);}catch{return fail('password');}
        await checkFirstMakerCase(s);current();until=s.trade?s.beginStage('offer',recipient):Math.min(s.deadline,s.check()+30,Number(uint(p.deadline)));if(!s.trade)s.narrow(until);
        const capability=Object.freeze({type:'foreground-messaging-preparation'});
        preparations.set(capability,{session:s,actor,descriptor:desc,session32,recipient,deadline:until});
        prepared=true;
        let raw:unknown;try{await checkFirstMakerCase(s);raw=await actor.prepareOfferOnce!(capability);await checkFirstMakerCase(s);}finally{preparations.delete(capability);}
        current();const result=expose(messagingFrame(raw,'offer',s,until));cache?.remember('offer',[{wire:result.wire,eventId:result.eventId,expires:result.transportExpiresAt,semanticDeadline:result.semanticDeadline}]);return result;
      }catch(error){if(prepared)s.dispose();throw refusal(error);}finally{if(s.trade)s.endStage();busy=false;}
    })();
  };
  const answerConnectOnce=(wire:Uint8Array):Promise<OwnedMessagingFrame>=>{
    if(busy)return Promise.reject(new ProtocolOwnerRefusal('busy'));
    if(!prepared||answered)return Promise.reject(new ProtocolOwnerRefusal('capability'));
    busy=true;
    return (async()=>{
      try {
        current();let owned:Uint8Array;
        try{owned=wire instanceof Uint8Array&&wire.length>0&&wire.length<=72*1024?new Uint8Array(wire):new Uint8Array();}catch{owned=new Uint8Array();}
        if(typeof actor.inspectConnect==='function')inspectPeer('connect',owned,undefined,true);
        if(s.trade){
          if(owned.length===0)return fail('arguments');
          await confirmTradeStage('Prepare the matching ACK',s);current();await authorizeOperation('send',s.wallet,'Prepare one matching local ACK.',s.foregroundEpoch.capture().signal);current();until=s.beginStage('ack',bytesToHex(sha256(owned)));
        }
        await checkFirstMakerCase(s);current();const raw=await actor.answerConnectOnce!(owned);await checkFirstMakerCase(s);current();
        const result=expose(messagingFrame(raw,'ack',s,until));answered=true;cache?.remember('ack',[{wire:result.wire,eventId:result.eventId,expires:result.transportExpiresAt,semanticDeadline:result.semanticDeadline}]);return result;
      }catch(error){
        const typed=refusal(error);
        if(typed.storage?.cause==='messaging peer rejected'||typed.cause==='arguments'||typed.cause==='peer'){current();throw new ProtocolOwnerRefusal('peer');}
        s.dispose();throw typed;
      }finally{if(s.trade)s.endStage();busy=false;}
    })();
  };
  const leaderMethods=typeof actor.prepareLeaderOnce==='function'&&typeof actor.observeLeaderPreparation==='function'?{
    prepareLeaderOnce:async(bid:Uint8Array,splits:readonly Uint8Array[]):Promise<OwnedLeaderFundingPreview>=>{
      if(busy)return fail('busy');if(!answered||leaderUsed)return fail('capability');
      if(typeof actor.inspectFollowerCandidate==='function')peerDeadline=inspectPeer('bid',bid,splits).validUntil;
      busy=true;
      let lease:LtcSpendLease|undefined;let stageSucceeded=false;let exposureUntil:number|undefined;let creationBinding:string|undefined;
      const capability=Object.freeze({type:'foreground-leader-preparation'});
      try {
        current();
        if(!(bid instanceof Uint8Array)||bid.length===0||bid.length>72*1024||!Array.isArray(splits)||splits.length!==4||splits.some(frame=>!(frame instanceof Uint8Array)||frame.length===0||frame.length>72*1024))return fail('arguments');
        const ownedBid=new Uint8Array(bid),ownedSplits=splits.map(frame=>new Uint8Array(frame));
        lease=await s.acquireLedger();current();lease.assertCurrent();
        if(lease.mode!=='ledger')return fail('storage');
        const selection=await selectLeaderTemplate(s,p,lease);current();lease.assertCurrent();
        await confirmLeaderTemplate(selection.template,p,s);current();lease.assertCurrent();
        try{await authorizeOperation('send',s.wallet,'Prepare the approved local swap graph. No transaction will be signed or sent.',s.foregroundEpoch.capture().signal);}catch{return fail('password');}
        await checkFirstMakerCase(s);current();lease.assertCurrent();
        creationBinding=templateCommitment(desc.approvalCommitment32,selection.template);if(s.trade)s.beginStage('create-v3',creationBinding);leaderUsed=true;
        const state:LeaderPending={session:s,actor,descriptor:desc,session32,parent,lease,template:selection.template,commitment:templateCommitment(desc.approvalCommitment32,selection.template),claimed:false,ownership:selection.ownership,feeRate:selection.feeRate,amount:p.amount_from};
        leaderPreparations.set(capability,state);
        await checkFirstMakerCase(s);current();lease.assertCurrent();const raw=await actor.prepareLeaderOnce!(capability,ownedBid,ownedSplits);await checkFirstMakerCase(s);current();lease.assertCurrent();
        let createdBinding:CreatedLeaderBinding|undefined;
        let projected=raw;
        if(s.trade){const value=raw as Record<string,unknown>;createdBinding=value.createdBinding as CreatedLeaderBinding;const {createdBinding:_,...publicPart}=value;projected=publicPart;}
        const preview=leaderPreview(projected,state),plan=completeLeaderPlan(preview,selection.template,selection.ownership,uint(p.amount_from),selection.feeRate,s.pair.utxo);
        // An invalid bid must never consume a change leaf. The verified graph
        // remains private until this exact index has been committed.
        await selection.commitChange(()=>{current();lease!.assertCurrent();});
        leaderWallets.set(s,selection.ownership);
        let operation:Pick<LtcSpendOperation,'id'|'planDigest'>;
        if(s.trade){
          const reservation=lease.reserveProtocolUnsigned(createdBinding!);
          s.unsignedHolds.add(reservation.reference);
          // Keep the exact pending identity before its first ledger CAS can settle.
          retainedLeader={reference:reservation.reference,preview:{...preview,reservation:{operationId:reservation.reference.operationId,planDigest:reservation.reference.planDigest,namespace:utxoLedgerNamespace(s.wallet.fingerprint,s.pair.utxo),walletFingerprint:s.wallet.fingerprint}}};
          const committed=await reservation.committed;operation={id:committed.operationId,planDigest:committed.planDigest};
        }else operation=await lease.reserve(plan);
        current();lease.assertCurrent();
        await checkFirstMakerCase(s);current();lease.assertCurrent();const fresh=leaderPreview(await actor.observeLeaderPreparation!(),state);await checkFirstMakerCase(s);current();lease.assertCurrent();
        if(JSON.stringify({...preview,unsignedLock:Array.from(preview.unsignedLock),lockOutputScript:Array.from(preview.lockOutputScript),lockScript:Array.from(preview.lockScript),kal:Array.from(preview.kal)})!==JSON.stringify({...fresh,unsignedLock:Array.from(fresh.unsignedLock),lockOutputScript:Array.from(fresh.lockOutputScript),lockScript:Array.from(fresh.lockScript),kal:Array.from(fresh.kal)}))return fail('storage');
        const result:OwnedLeaderFundingPreview=Object.freeze({...preview,unsignedLock:new Uint8Array(preview.unsignedLock),lockOutputScript:new Uint8Array(preview.lockOutputScript),lockScript:new Uint8Array(preview.lockScript),kal:new Uint8Array(preview.kal),
          reservation:Object.freeze({operationId:operation.id,planDigest:operation.planDigest,namespace:utxoLedgerNamespace(s.wallet.fingerprint,s.pair.utxo),walletFingerprint:s.wallet.fingerprint})});
        retainedLeader={...(s.trade?{reference:retainedLeader?.reference??fail('capability')}:{operation:operation as LtcSpendOperation}),preview:result};current();lease.assertCurrent();if(current()>=result.validUntil)return fail('clock');
        // Only a public copy escapes. The exact actor and ledger operation stay private.
        exposureUntil=result.validUntil;stageSucceeded=true;
        return Object.freeze({...result,unsignedLock:new Uint8Array(result.unsignedLock),lockOutputScript:new Uint8Array(result.lockOutputScript),lockScript:new Uint8Array(result.lockScript),kal:new Uint8Array(result.kal)});
      }catch(error){s.dispose();throw refusal(error);}finally{
        leaderPreparations.delete(capability);
        try{
          if(s.trade){
            try{await s.releaseLedger();}catch(error){if(stageSucceeded){s.dispose();throw refusal(error);}}
            if(stageSucceeded){
              const latest=s.assertStage('create-v3',creationBinding??fail('capability'));
              if(exposureUntil===undefined||latest>=exposureUntil){s.dispose();return fail('clock');}
              if(typeof actor.completeInitialLeader==='function'){
                try{
                  actor.completeInitialLeader(retainedLeader?.reference??fail('capability'));
                  const exposedAt=s.assertStage('create-v3',creationBinding??fail('capability'));
                  if(exposedAt>=exposureUntil){s.dispose();return fail('clock');}
                  continuationReady=true;
                }
                catch(error){s.dispose();throw refusal(error);}
              }
            }
          }
        }finally{if(s.trade)s.endStage();busy=false;}
      }
    },
    ...(s.trade?{adoptReservedUnsigned:async():Promise<ProtocolUnsignedReceipt>=>{
      if(busy)return fail('busy');if(!retainedLeader?.reference)return fail('capability');busy=true;let stageSucceeded=false;
      try{
        foreground();s.checkOwner();await confirmTradeStage('Adopt the identical unsigned reservation',s);s.checkOwner();
        await authorizeOperation('send',s.wallet,'Reacquire only the same unsigned reservation. No transaction is signed or sent.',s.foregroundEpoch.capture().signal);s.checkOwner();
        s.beginStage('adopt-unsigned',retainedLeader.reference.operationId+retainedLeader.preview.graphDigest32);
        s.consumeStage('adopt-unsigned',retainedLeader.reference.operationId+retainedLeader.preview.graphDigest32);
        const lease=await s.acquireLedger();s.requireStage();lease.assertCurrent();if(lease.mode!=='ledger')return fail('storage');
        const receipt=await lease.adoptProtocolUnsigned(retainedLeader.reference);s.requireStage();lease.assertCurrent();
        stageSucceeded=true;return Object.freeze({...receipt,fundingReady:false});
      }catch(error){s.dispose();throw refusal(error);}finally{try{try{await s.releaseLedger();}catch(error){if(stageSucceeded){s.dispose();throw refusal(error);}}if(stageSucceeded)s.requireStage();}finally{s.endStage();busy=false;}}
    }}:{}),
  }:{};
  const continuationBinding=()=>{
    const preview=retainedLeader?.preview??fail('capability');
    return bytesToHex(sha256(concatBytes(d('Smirk/owned-leader/continuation/v1'),
      encoder.encode(preview.session32),encoder.encode(preview.graphDigest32),encoder.encode(preview.reservation.operationId))));
  };
  const continueLeader=async(frame?:Uint8Array):Promise<OwnedLeaderMessages|OwnedLeaderRecovery>=>{
    if(busy)return fail('busy');if(!continuationReady||!retainedLeader?.reference)return fail('capability');
    // Bound and own an untrusted peer input before hashing, consent or native work.
    if(frame!==undefined&&(!(frame instanceof Uint8Array)||frame.length===0||frame.length>72*1024))return fail('arguments');
    const owned=frame===undefined?undefined:new Uint8Array(frame);
    if(owned&&typeof actor.inspectLeaderRecovery==='function')inspectPeer('msg3',owned);
    busy=true;
    try{
      foreground();s.checkOwner();
      const binding=continuationBinding()+(owned?bytesToHex(sha256(owned)):'');
      const foregroundScope=s.foregroundEpoch.capture(),initialMaterialization=!owned&&!localMaterialized;
      const description=owned?undefined:initialMaterialization?`${cache?`Read the selected ${s.pair.privacy.toUpperCase()} height under a 30-second preflight, then `:''}Allow up to 120 seconds for local proof production, retained refund signing and encrypted messages. A fresh 30-second read validates the exact result before release. No relay is contacted. Funding remains disabled.`:'Read the retained encrypted messages under a fresh 30-second stage. No new proof or signature is produced. No relay is contacted. Funding remains disabled.';
      await confirmTradeStage(owned?'Prepare the retained recovery checkpoint':'Prepare the matching Accept and proof messages',s,description,foregroundScope);
      foregroundScope.assertCurrent();s.checkOwner();
      await authorizeOperation('send',s.wallet,owned?'Prepare only the original swap recovery checkpoint. Funding remains disabled.':'Prepare the original swap messages. No relay will be contacted.',foregroundScope.signal);
      foregroundScope.assertCurrent();s.checkOwner();
      const action=owned?'prepare-v5':'materialize-leader';
      let shortStage=false;
      if(!owned&&cache){
        s.beginStage(action,binding);shortStage=true;
        const state=makerPolicyState(s),preview=retainedLeader.preview,reference=retainedLeader.reference;
        const linked=state.leader;
        if(linked&&(linked.reference!==reference||linked.session32!==preview.session32||linked.graphDigest32!==preview.graphDigest32
          ||linked.operation32!==preview.reservation.operationId||linked.planDigest32!==preview.reservation.planDigest))return fail('capability');
        state.leader??=Object.freeze({reference,session32:preview.session32,graphDigest32:preview.graphDigest32,
          operation32:preview.reservation.operationId,planDigest32:preview.reservation.planDigest,validUntil:preview.validUntil});
        const grant=s.captureMakerRead(action,binding),tip=await readMakerWowTip(s,grant);const now=grant.assertCurrent();
        if(state.origin){if(state.origin.leader!==state.leader)return fail('capability');assertMakerOrigin(state.origin.tip,tip,state.lastTip);}
        else state.origin=Object.freeze({tip,leader:state.leader,observedAt:now});
        state.lastTip=tip;grant.assertCurrent();assertMakerAccept(s);
        if(initialMaterialization){s.endStage();shortStage=false;foregroundScope.assertCurrent();s.checkOwner();}
      }
      if(initialMaterialization)s.beginMaterialization(binding);else if(!shortStage)s.beginStage(action,binding);
      await checkFirstMakerCase(s);foregroundScope.assertCurrent();s.checkOwner();
      const result=owned?continuationResult(await actor.prepareLeaderRecovery!(owned),retainedLeader.preview,s.assertStage(action,binding),true)
        :await materializeLeaderResult(s,actor,retainedLeader.preview,binding,foregroundScope,initialMaterialization);
      await checkFirstMakerCase(s);foregroundScope.assertCurrent();
      if(initialMaterialization)localMaterialized=true;
      const exposedAt=s.assertStage(action,binding);
      if(exposedAt>=result.validUntil||exposedAt>=retainedLeader.preview.validUntil
        ||('envelopes' in result&&result.envelopes.some(frame=>exposedAt>=frame.validUntil||exposedAt>=frame.expires)))return fail('clock');
      if('envelopes' in result&&cache){
        if(peerDeadline===undefined)return fail('capability');
        cache.remember('accept',result.envelopes.map(frame=>({wire:frame.wire,eventId:frame.eventId,expires:frame.expires,
          semanticDeadline:Math.min(peerDeadline!,result.validUntil,frame.validUntil)})));
      }
      return result;
    }catch(error){return retainContinuationFailure(error,s.firstFailure(),()=>s.dispose());}
    finally{s.endStage();busy=false;}
  };
  const prepareFundedPolicy=async(policyJson:string,relayUrls:readonly string[]):Promise<OwnedSettlementHandle>=>{
        if(busy||s.settlementTransferred)return fail('busy');busy=true;let capability:object|undefined,acquired:NativeSettlement|undefined,wrapped:OwnedSettlementHandle|undefined;
        try{
          foreground();s.checkOwner();const policy=validateSettlementPolicy(policyJson);
          if(policy.wowDestination!==s.wallet.addresses[s.pair.privacy])return fail('arguments');
          const ordinary=ordinaryMakerOwners.get(s);if(ordinary){ordinary.check(true);if(!ordinary.initial||BigInt(policy.wowMaxFee)>BigInt(ordinary.initial.limits.wowSweepFeeAtoms))return fail('capability');}
          if(cache){const state=makerPolicyState(s);assertMakerAccept(s);
            if(relayUrls!==state.relays||policy.wowRestoreOrigin!==String(state.origin!.tip))return fail('capability');}
          const relays=settlementRelaySelection(relayUrls);
          const preview=settlementPreparationPreview(actor.previewFundedLeader!(policyJson));
          const foregroundScope=s.foregroundEpoch.capture();
          await confirmSettlementPreparation(s,policyJson,relays);foregroundScope.assertCurrent();s.checkOwner();
          await authorizeSwapSettlement(s.wallet,'Prepare this swap and its recovery data. Funding requires a separate approval.',foregroundScope.signal);foregroundScope.assertCurrent();s.checkOwner();ordinary?.check(true);
          await checkFirstMakerCase(s);foregroundScope.assertCurrent();s.checkOwner();s.settlementRelays=relays;s.beginStage('prepare-funded-leader',preview.stageBinding32);
          capability=Object.freeze({type:'foreground-leader-settlement-preparation'});
          settlementPreparations.set(capability,{session:s,policyJson,preview});
          await checkFirstMakerCase(s);acquired=await actor.prepareFundedLeader!(capability);await checkFirstMakerCase(s);s.assertStage('prepare-funded-leader',preview.stageBinding32);
          const host=s.settlementHost??fail('capability');
          await checkFirstMakerCase(s);s.assertStage('prepare-funded-leader',preview.stageBinding32);wrapped=ownedSettlement(acquired,host,s);await registerOrdinarySettlement(wrapped,acquired,host,s,true);
          s.assertStage('prepare-funded-leader',preview.stageBinding32);
          if(s.assertStage('prepare-funded-leader',preview.stageBinding32)>=Number(uint(policy.fundingValidUntil)))return fail('clock');
          s.settlementTransferred=true;acquired=undefined;return wrapped;
        }catch(error){
          return await retainFundedPreparationFailure(error,()=>s.firstFailure(),()=>retireSettlementPreparation(s,acquired,wrapped),cache?makerPolicyFailure:refusal);
        }
        finally{if(capability)settlementPreparations.delete(capability);s.endStage();busy=false;}
      };
  const continuation=s.trade&&typeof actor.completeInitialLeader==='function'&&typeof actor.materializeLeader==='function'&&typeof actor.prepareLeaderRecovery==='function'?{
    ...(s.catalog?{openExistingRecoveryCatalog:async()=>{
      if(busy)return fail('busy');busy=true;
      try{foreground();s.checkOwner();await s.catalog!.list(null,1);foreground();s.checkOwner();}
      finally{busy=false;}
    },enrollRecoveryCatalog:async()=>{
      if(busy)return fail('busy');busy=true;
      try {
        foreground();s.checkOwner();await confirmTradeStage('Enroll local swap recovery storage',s);s.checkOwner();
        await authorizeOperation('send',s.wallet,'Create the local encrypted recovery catalog. This does not enable funding.',s.foregroundEpoch.capture().signal);s.checkOwner();
        const binding=continuationBinding();s.beginStage('enroll-recovery',binding);s.consumeStage('enroll-recovery',binding);
        await s.catalog!.enroll();s.assertStage('enroll-recovery',binding);
      }catch(error){s.dispose();throw error instanceof NativeRecoveryRefusal?error:refusal(error);}
      finally{s.endStage();busy=false;}
    }}:{}),
    ...(s.settlementStore&&typeof actor.prepareFundedLeader==='function'&&typeof actor.previewFundedLeader==='function'?{
      openExistingSettlementStore:async()=>{
        if(busy)return fail('busy');busy=true;
        try{foreground();s.checkOwner();const result=await s.settlementStore!.readRecoverySummaries();foreground();s.checkOwner();
          if(result.state!=='ready')throw new NativeRecoveryRefusal(result.reason==='locked'?'wallet_changed':result.reason==='conflict'?'busy':result.reason==='corrupt'?'authentication':'unavailable');
        }finally{busy=false;}
      },
      enrollSettlementStore:async()=>{
        if(busy)return fail('busy');busy=true;
        try{
          foreground();s.checkOwner();await confirmTradeStage('Create encrypted swap settlement storage',s);s.checkOwner();
          await authorizeOperation('send',s.wallet,'Create the encrypted settlement store. No funds will move.',s.foregroundEpoch.capture().signal);s.checkOwner();
          const binding=continuationBinding();s.beginStage('enroll-settlement',binding);s.consumeStage('enroll-settlement',binding);
          await s.settlementStore!.enroll();s.assertStage('enroll-settlement',binding);
        }finally{s.endStage();busy=false;}
      },
      prepareFundedLeader:(policyJson:string,relayUrls:readonly string[])=>cache?Promise.reject(new ProtocolOwnerRefusal('capability')):prepareFundedPolicy(policyJson,relayUrls),
      ...(cache?{prepareMakerSettlement:async(maxWowSweepFeeAtoms:string,relayUrls:readonly string[]):Promise<OwnedSettlementHandle>=>{
        if(busy||s.settlementTransferred)return fail('busy');
        const state=makerPolicyState(s);assertMakerAccept(s);
        if(relayUrls!==state.relays||!state.leader||!state.origin)return fail('capability');
        const maximum=makerSweepFeeCap(maxWowSweepFeeAtoms,p.amount_to);const first=firstMakerCases.get(s);if(first&&maximum!==assertFirstMakerCase(s).policy.fees.wowSweepAtoms)return fail('arguments');busy=true;let policyJson:string;
        try{
          await s.drain();s.checkOwner();const foregroundScope=s.foregroundEpoch.capture();
          await confirmTradeStage(`Read the ${s.pair.privacy.toUpperCase()} sweep fee quote`,s,
            `Contact the selected ${s.pair.privacy.toUpperCase()} service using this wallet address and private view credential to read fee rates. Owned outputs are not selected or spent. Maximum sweep fee: ${amount(maximum,s.pair.privacyDecimals)} ${s.pair.privacy.toUpperCase()}.`,foregroundScope);
          foregroundScope.assertCurrent();s.checkOwner();
          await authorizeOperation('send',s.wallet,`Read the selected ${s.pair.privacy.toUpperCase()} fee quote for this exact maker swap.`,foregroundScope.signal);
          foregroundScope.assertCurrent();s.checkOwner();
          const binding=bytesToHex(sha256(concatBytes(d('Smirk/native-maker/fee-quote/v1'),encoder.encode(state.leader.session32),encoder.encode(state.leader.graphDigest32),encoder.encode(maximum))));
          s.beginStage('maker-fee-quote',binding);s.consumeStage('maker-fee-quote',binding);
          const grant=s.captureMakerRead('maker-fee-quote',binding),tip=await readMakerWowTip(s,grant);grant.assertCurrent();
          assertMakerOrigin(state.origin.tip,tip,state.lastTip);
          const quote=await readMakerWowQuote(s,grant);const now=grant.assertCurrent();
          policyJson=makerSettlementPolicy({destination:state.wowAddress,maxFeeAtoms:maximum,amountWowAtoms:p.amount_to,
            feePerWeight:quote.feePerWeight,feeMask:quote.feeMask,restoreOrigin:state.origin.tip,currentTip:tip,
            nowSeconds:now,ownerDeadlineSeconds:s.deadline,peerDeadlineSeconds:state.leader.validUntil,
            ...(s.walletExpiryMs===undefined?{}:{originalWalletExpiryMs:s.walletExpiryMs})});
          state.lastTip=tip;grant.assertCurrent();assertMakerAccept(s);
        }catch(error){throw makerPolicyFailure(error);}
        finally{s.endStage();busy=false;}
        return prepareFundedPolicy(policyJson,relayUrls);
      }}:{}),
    }:{}),
    materializeLeader:()=>continueLeader() as Promise<OwnedLeaderMessages>,
    prepareLeaderRecovery:(frame:Uint8Array)=>continueLeader(frame) as Promise<OwnedLeaderRecovery>,
  }:{};
  return {...candidateMethods,prepareOfferOnce,answerConnectOnce,...leaderMethods,...continuation};
}

export interface OwnedLeaderEnvelope {
  readonly wire:Uint8Array; readonly id:string; readonly eventId:string;
  readonly sent:number; readonly expires:number; readonly validUntil:number;
}
interface LeaderContinuationMetadata {
  readonly schema:1; readonly graphDigest32:string; readonly session32:string;
  readonly storeNamespace32:string; readonly checkpointDigest32:string; readonly validUntil:number;
  readonly fundingReady:false;
}
export interface OwnedLeaderMessages extends LeaderContinuationMetadata {
  readonly tag:'leader-committed'; readonly envelopes:readonly OwnedLeaderEnvelope[]; readonly proofDigest32:string;
}
export interface OwnedLeaderRecovery extends LeaderContinuationMetadata {
  readonly tag:'leader-recovery-prepared'; readonly operation32:string; readonly preparedDigest32:string;
}
function continuationResult(value:unknown,preview:OwnedLeaderFundingPreview,now:number,recovery:boolean):OwnedLeaderMessages|OwnedLeaderRecovery {
  const common=['schema','tag','graphDigest32','session32','storeNamespace32','checkpointDigest32','validUntil','fundingReady'];
  const v=plain(value,[...common,...(recovery?['operation32','preparedDigest32']:['envelopes','proofDigest32'])]);
  if(v.schema!==1||v.fundingReady!==false||v.tag!==(recovery?'leader-recovery-prepared':'leader-committed')
    ||v.graphDigest32!==preview.graphDigest32||v.session32!==preview.session32||v.storeNamespace32!==preview.storeNamespace32
    ||typeof v.validUntil!=='number'||!Number.isSafeInteger(v.validUntil)||now>=v.validUntil||now>=preview.validUntil)return fail('clock');
  h32(v.checkpointDigest32);
  if(recovery){h32(v.operation32);h32(v.preparedDigest32);return Object.freeze({...v}) as unknown as OwnedLeaderRecovery;}
  h32(v.proofDigest32);
  if(!Array.isArray(v.envelopes)||v.envelopes.length!==5)return fail('storage');
  const envelopes=v.envelopes.map(raw=>{
    const frame=plain(raw,['wire','id','eventId','sent','expires','validUntil']);
    if(typeof frame.id!=='string'||!/^[0-9a-f]{56}$/.test(frame.id))return fail('storage');h32(frame.eventId);
    for(const key of ['sent','expires','validUntil'])if(typeof frame[key]!=='number'||!Number.isSafeInteger(frame[key]))return fail('storage');
    if(Number(frame.sent)>now||now>=Number(frame.expires)||now>=Number(frame.validUntil))return fail('clock');
    return Object.freeze({...frame,wire:publicBytes(frame.wire,1,72*1024)}) as unknown as OwnedLeaderEnvelope;
  });
  return Object.freeze({...v,envelopes:Object.freeze(envelopes)}) as unknown as OwnedLeaderMessages;
}


/** First local production stays private until the same actor proves its exact committed cache. */
async function materializeLeaderResult(s:Session,actor:Pick<Actor,'materializeLeader'>,preview:OwnedLeaderFundingPreview,binding:string,scope:NativeSwapForegroundScope,initial:boolean):Promise<OwnedLeaderMessages> {
  await checkFirstMakerCase(s);
  const materialize=actor.materializeLeader;if(typeof materialize!=='function')return fail('capability');
  const first=continuationResult(await materialize.call(actor),preview,s.assertStage('materialize-leader',binding),false);
  await checkFirstMakerCase(s);
  if(!('envelopes' in first))return fail('storage');
  scope.assertCurrent();const firstAt=s.assertStage('materialize-leader',binding);
  if(firstAt>=first.validUntil||firstAt>=preview.validUntil||first.envelopes.some(frame=>firstAt>=frame.validUntil||firstAt>=frame.expires))return fail('clock');
  if(!initial)return first;
  s.endStage();scope.assertCurrent();s.checkOwner();
  s.beginStage('materialize-leader',binding);
  await checkFirstMakerCase(s);
  const second=continuationResult(await materialize.call(actor),preview,s.assertStage('materialize-leader',binding),false);
  await checkFirstMakerCase(s);
  if(!('envelopes' in second))return fail('storage');
  const fields=['schema','tag','graphDigest32','session32','storeNamespace32','checkpointDigest32','validUntil','fundingReady','proofDigest32'] as const;
  if(fields.some(key=>first[key]!==second[key])||first.envelopes.length!==second.envelopes.length)return fail('storage');
  for(let i=0;i<first.envelopes.length;i++){
    const a=first.envelopes[i]!,b=second.envelopes[i]!;
    if(a.id!==b.id||a.eventId!==b.eventId||a.sent!==b.sent||a.expires!==b.expires||a.validUntil!==b.validUntil
      ||a.wire.length!==b.wire.length||a.wire.some((byte,index)=>byte!==b.wire[index]))return fail('storage');
  }
  scope.assertCurrent();s.assertStage('materialize-leader',binding);return second;
}

interface LeaderInput { readonly txid:string; readonly vout:number; readonly sequence:number; readonly value:string }
interface LeaderTemplate {
  readonly approvalId32:string; readonly destination20:string; readonly inputs:readonly LeaderInput[];
  readonly change:Readonly<{value:string;script:string}>|null; readonly maxFee:string; readonly deadline:string;
}
interface LeaderPending {
  session:Session; actor:Actor; descriptor:JournalDescriptor; session32:string; parent:ProtocolBridgeHost;
  lease:LtcSpendLease; template:LeaderTemplate; commitment:string; claimed:boolean; sibling?:ProtocolBridgeHost; ownership:LeaderOwnership;feeRate:number;amount:string;
}
// Only the live owner can sign the initial lock. Recovery reuses the exact
// signed transaction, so derivation paths stay out of the public graph and backups.
const leaderWallets = new WeakMap<Session,LeaderOwnership>();
const leaderPreparations=new WeakMap<object,LeaderPending>();
const utxoMaximum=(asset:NativeUtxoAsset)=>asset==='btc'?2100000000000000n:8400000000000000n;
function u32(value:number):Uint8Array { const bytes=new Uint8Array(4);new DataView(bytes.buffer).setUint32(0,value,false);return bytes; }
function templateCommitment(maker:string,template:LeaderTemplate):string {
  const inputs=template.inputs.flatMap(input=>[hexToBytes(input.txid).reverse(),u32(input.vout),u32(input.sequence),u64(uint(input.value))]);
  const outputs:Uint8Array[]=[new Uint8Array([0])];
  if(template.change){const script=hexToBytes(template.change.script);outputs.push(new Uint8Array([1]),u64(uint(template.change.value)),u32(script.length),script);}
  return bytesToHex(sha256(concatBytes(d('Smirk/native-leader/template-approval/v1'),h32(maker),h32(template.approvalId32),hexToBytes(template.destination20),u32(template.inputs.length),...inputs,u32(template.change?2:1),...outputs,u64(uint(template.maxFee)),u64(uint(template.deadline)))));
}
function leaderPending(capability:unknown):LeaderPending {
  const state=capability&&typeof capability==='object'?leaderPreparations.get(capability):undefined;
  if(!state)return fail('capability');foreground();state.session.check();state.lease.assertCurrent();return state;
}
/** Fixed native import only; no caller shape can mint template or ledger authority. */
export function claimLeaderPreparation(capability:unknown):string {
  const state=leaderPending(capability);if(state.claimed)return fail('capability');state.claimed=true;
  const claim=JSON.stringify({schema:1,session:state.session32,generation:String(state.session.generation),descriptor:JSON.stringify(state.descriptor),templateCommitment32:state.commitment,template:state.template});
  if(encoder.encode(claim).length>65536)return fail('arguments');return claim;
}
/** Rust supplies its authenticated session; the namespace is recomputed here. */
export function claimLeaderSibling(capability:unknown,session:string,namespace:string,template:string,deadline:string):ProtocolBridgeHost {
  const state=leaderPending(capability);
  if(!state.claimed||state.sibling||template!==state.commitment)return fail('capability');
  const identity=h32(session),expected=sha256(concatBytes(d('Smirk/protocol-vault/async-namespace/v3'),identity));
  const until=Number(uint(deadline));
  if(namespace!==bytesToHex(expected)||until>state.session.deadline||until>Number(uint(state.template.deadline))||until<=state.session.check())return fail('capability');
  const original=state.session,lease=state.lease;
  const sibling=createProtocolLeaderSibling(state.parent,identity,h32(state.descriptor.approvalCommitment32),h32(template),{
    signal:original.controller.signal,validUntil:until,now:()=>{if(!original.trade)lease.assertCurrent();return original.check();},
    assertCurrent:()=>{original.check();if(!original.trade)lease.assertCurrent();},
  },original.trade?{
    wallet:original.wallet,lease,
    ...(ordinaryMakerOwners.get(original)?.proposal?{ordinaryInitialTerms:{proposal:ordinaryMakerOwners.get(original)!.proposal!,approvalId32:state.descriptor.approvalID32,surface:ORDINARY_LEADER_BUILD_SURFACE}}:{}),
    ...(original.settlementStore?{settlementStore:original.settlementStore,
      captureSettlementRelays:()=>original.settlementRelays??fail('capability'),
      onSettlementOpened:(host:NativeSettlementHost)=>{if(original.settlementHost)return fail('capability');if(original.syntheticLeaderCreation&&currentNativeLeaderFundingQualification().purpose!=='synthetic-native-maker-io')claimSyntheticLeaderQualificationHost(host,original.syntheticLeaderCreation);const first=firstMakerCases.get(original);if(first){assertFirstMakerCase(original);claimFirstNativeLeaderHost(host,first.enrollment);}original.settlementHost=host;},
      assertSettlementAction:(binding:string)=>original.assertStage('prepare-funded-leader',binding),
      assertFundingAction:(binding:string)=>assertOriginalFundingAction(original,binding),
      backupSignal:original.controller.signal,
      assertBackupAction:(action,capsule32,metadataDigest32,sourceDigest32)=>assertOriginalBackupAction(original,action,capsule32,metadataDigest32,sourceDigest32),
    }:{}),
    ...(original.catalog?{recoveryCatalog:original.catalog,assertRecoveryAction:(binding:string)=>original.assertStage('prepare-v5',binding)}:{}),
    inputs:state.template.inputs.map((input,index)=>({txid:input.txid,vout:input.vout,sequence:input.sequence,valueAtoms:input.value,
      ownerScript:state.ownership.coins[index]!.ownerScript})),
    amountAtoms:state.amount,
    change:state.template.change?{script:state.template.change.script,valueAtoms:state.template.change.value}:null,
    maxFeeAtoms:state.template.maxFee,feeRate:state.feeRate,
    assertOwner:()=>{original.checkOwner();},assertAction:()=>original.requireStage(),
    assertInitialAction:()=>original.assertStage('create-v3',state.commitment),
  }:undefined);
  state.sibling=sibling;state.session.check();state.lease.assertCurrent();return sibling;
}
interface NativeLeaderPreview {
  readonly schema:1; readonly tag:'leader-prepared'; readonly unsignedLock:Uint8Array; readonly lockTxid:string; readonly lockVout:0;
  readonly lockOutputScript:Uint8Array; readonly lockScript:Uint8Array; readonly kal:Uint8Array;
  readonly graphDigest32:string; readonly templateCommitment32:string; readonly session32:string; readonly storeNamespace32:string;
  readonly ownerScope32:string; readonly makerApproval32:string; readonly checkpointRevision:string; readonly checkpointDigest32:string;
  readonly validUntil:number; readonly fundingReady:false;
}
export interface OwnedLeaderFundingPreview extends NativeLeaderPreview {
  readonly reservation:Readonly<{operationId:string;planDigest:string;namespace:string;walletFingerprint:string}>;
}
const previewKeys=['schema','tag','unsignedLock','lockTxid','lockVout','lockOutputScript','lockScript','kal','graphDigest32','templateCommitment32','session32','storeNamespace32','ownerScope32','makerApproval32','checkpointRevision','checkpointDigest32','validUntil','fundingReady'];
function publicBytes(value:unknown,min:number,max:number):Uint8Array {
  if(!Array.isArray(value)||value.length<min||value.length>max||value.some(v=>!Number.isInteger(v)||v<0||v>255))return fail('storage');
  return new Uint8Array(value);
}
function leaderPreview(value:unknown,state:Pick<LeaderPending,'session'|'template'|'commitment'>&{readonly descriptor:JournalDescriptor|ReverseLeaderDescriptor}):NativeLeaderPreview {
  const v=plain(value,previewKeys);
  if(v.schema!==1||v.tag!=='leader-prepared'||v.lockVout!==0||v.fundingReady!==false||typeof v.validUntil!=='number'||!Number.isSafeInteger(v.validUntil)||v.validUntil<=state.session.check()
    ||v.validUntil>state.session.deadline||v.validUntil>Number(uint(state.template.deadline)))return fail('storage');
  for(const key of ['lockTxid','graphDigest32','templateCommitment32','session32','storeNamespace32','ownerScope32','makerApproval32','checkpointDigest32'])h32(v[key]);
  if(v.templateCommitment32!==state.commitment||v.ownerScope32!==state.descriptor.storeNamespace32||v.makerApproval32!==state.descriptor.approvalCommitment32)return fail('storage');
  uint(v.checkpointRevision);
  if(v.storeNamespace32!==bytesToHex(sha256(concatBytes(d(state.descriptor.codec==='owned-reverse-request-v1'?'Smirk/reverse-requester-leader/protocol-namespace/v1':'Smirk/protocol-vault/async-namespace/v3'),h32(v.session32)))))return fail('storage');
  const unsignedLock=publicBytes(v.unsignedLock,1,32768),lockOutputScript=publicBytes(v.lockOutputScript,34,34),lockScript=publicBytes(v.lockScript,1,10000),kal=publicBytes(v.kal,33,33);
  if(![2,3].includes(kal[0]!)||lockOutputScript[0]!==0||lockOutputScript[1]!==32||bytesToHex(sha256(lockScript))!==bytesToHex(lockOutputScript.subarray(2)))return fail('storage');
  return Object.freeze({...v,unsignedLock,lockOutputScript,lockScript,kal}) as unknown as NativeLeaderPreview;
}
function completeLeaderPlan(preview:NativeLeaderPreview,template:LeaderTemplate,ownership:LeaderOwnership,amount:bigint,feeRate:number,asset:NativeUtxoAsset):LtcSpendPlan {
  let tx:Transaction;
  try{tx=Transaction.fromRaw(preview.unsignedLock);}catch{return fail('storage');}
  const unsigned=tx.unsignedTx;
  const txid=bytesToHex(sha256(sha256(unsigned)).reverse());
  if(bytesToHex(unsigned)!==bytesToHex(preview.unsignedLock)||tx.version!==2||tx.lockTime!==0||txid!==preview.lockTxid||tx.inputsLength!==template.inputs.length||tx.outputsLength!==(template.change?2:1))return fail('storage');
  for(let index=0;index<template.inputs.length;index++){
    const actual=tx.getInput(index),expected=template.inputs[index]!;
    if(!actual.txid||bytesToHex(actual.txid)!==expected.txid||actual.index!==expected.vout||actual.sequence!==0xfffffffd||(actual.finalScriptSig?.length??0)!==0||(actual.finalScriptWitness?.length??0)!==0)return fail('storage');
  }
  const output=tx.getOutput(0);
  if(output.amount!==amount||!output.script||bytesToHex(output.script)!==bytesToHex(preview.lockOutputScript))return fail('storage');
  if(template.change){const change=tx.getOutput(1);if(change.amount!==uint(template.change.value)||!change.script||bytesToHex(change.script)!==template.change.script)return fail('storage');}
  const destination=Address(utxoLedgerNetwork(asset)).encode(OutScript.decode(preview.lockOutputScript));
  return createUtxoSpendPlan(asset,{inputs:template.inputs.map((input,index)=>({txid:input.txid,vout:input.vout,value:Number(uint(input.value)),ownerAddress:ownership.coins[index]!.address,sequence:input.sequence})),destination,amount:Number(amount),
    ...(template.change?{changeAddress:ownership.changeAddress,change:Number(uint(template.change.value))}:{}),fee:Number(uint(template.maxFee)),feeRate});
}
async function selectLeaderTemplate(s:Session,p:OwnedJournalProposal,lease:LtcSpendLease) {
  return selectLtcLeaderTemplate(s,p.amount_from,p.fee_from,lease);
}
async function selectLtcLeaderTemplate(s:Session,amountAtoms:string,feeRateAtoms:string,lease:LtcSpendLease) {
  s.check();lease.assertCurrent();
  if(lease.asset!==s.pair.utxo)return fail('wallet');
  const address=s.wallet.addresses[s.pair.utxo],script=OutScript.encode(Address(utxoLedgerNetwork(s.pair.utxo)).decode(address)),maximum=utxoMaximum(s.pair.utxo);
  if(script.length!==22||script[0]!==0||script[1]!==20)return fail('arguments');
  const {coins:candidates,scan}=await readLeaderFunding(s.wallet,lease,s.controller.signal,()=>s.check(),()=>s.remainingMs());
  const amount=uint(amountAtoms),rate=uint(feeRateAtoms);
  if(rate===0n||rate>BigInt(Number.MAX_SAFE_INTEGER))return fail('arguments');
  const selected:LeaderInput[]=[];let total=0n,fee=0n,change=0n;
  for(const input of candidates){
    selected.push(Object.freeze({txid:input.txid,vout:input.vout,sequence:0xfffffffd,value:String(input.value)}));total+=BigInt(input.value);if(total>maximum)return fail('arguments');
    // Include SegWit marker/flag, worst-case witnesses and CompactSize counts.
    fee=(BigInt(estimateP2wpkhVsize(selected.length,[43,31]))*rate+999n)/1000n;
    if(total>=amount+fee){change=total-amount-fee;if(change<546n){change=0n;fee=total-amount;}break;}
  }
  if(selected.length===0||total<amount+fee)return fail('arguments');
  const first=firstMakerCases.get(s);if(first)assertFirstMakerFundingCaps(assertFirstMakerCase(s).policy,amount.toString(),fee.toString());
  const id=crypto.getRandomValues(new Uint8Array(32));if(!id.some(Boolean))return fail('entropy');
  const {ownership,commitChange}=await leaderOwnership(s.pair.utxo,address,candidates.slice(0,selected.length),scan,change>0n);
  s.check();lease.assertCurrent();
  const changeScript=OutScript.encode(Address(utxoLedgerNetwork(s.pair.utxo)).decode(ownership.changeAddress));
  const template=Object.freeze({approvalId32:bytesToHex(id),destination20:bytesToHex(script.subarray(2)),inputs:Object.freeze(selected),change:change>0n?Object.freeze({value:String(change),script:bytesToHex(changeScript)}):null,maxFee:String(fee),deadline:String(s.deadline)});
  return {template,feeRate:Number(rate)/1000,ownership,commitChange};
}
function confirmLeaderTemplate(template:LeaderTemplate,p:OwnedJournalProposal,s:Session):Promise<void> {
  return confirmLtcLeaderTemplate(template,p.amount_from,p.fee_from,s);
}
function confirmLtcLeaderTemplate(template:LeaderTemplate,amountAtoms:string,feeRateAtoms:string,s:Session):Promise<void> {
  const promptScope=s.foregroundEpoch.capture();
  promptScope.assertCurrent();foreground();s.check();if(promptOpen)return Promise.reject(new ProtocolOwnerRefusal('foreground'));
  promptOpen=true;const host=document.createElement('div');document.body.appendChild(host);
  return new Promise((resolve,reject)=>{
    let done=false;
    const finish=(yes:boolean)=>{if(done)return;done=true;render(null,host);host.remove();promptOpen=false;promptScope.signal.removeEventListener('abort',cancel);
      if(yes){try{promptScope.assertCurrent();foreground();s.check();resolve();}catch(error){reject(error);}}else reject(new ProtocolOwnerRefusal('canceled'));};
    const cancel=()=>finish(false);promptScope.signal.addEventListener('abort',cancel,{once:true});
    render(<div style={{position:'fixed',inset:0,zIndex:100001,display:'flex',alignItems:'center',justifyContent:'center',padding:12,boxSizing:'border-box',background:'rgba(0,0,0,0.55)'}}>
      <section role="dialog" aria-modal="true" aria-label="Prepare local swap graph" style={{boxSizing:'border-box',width:'100%',maxWidth:560,maxHeight:'100%',overflowY:'auto',padding:20,borderRadius:12,background:'var(--smirk-bg-elevated, var(--smirk-bg))',color:'var(--smirk-fg)',border:'1px solid var(--smirk-border-strong, var(--smirk-border))',overflowWrap:'anywhere'}}>
      <h2>Prepare local swap graph</h2><p>Reserve these wallet inputs and prepare the public swap graph. No transaction will be signed or sent.</p>
      <dl><dt>Swap amount</dt><dd>{amount(amountAtoms,s.pair.utxoDecimals)} {s.pair.utxo.toUpperCase()}</dd><dt>Maximum funding fee</dt><dd>{amount(template.maxFee,s.pair.utxoDecimals)} {s.pair.utxo.toUpperCase()}</dd>
        <dt>Wallet change</dt><dd>{template.change?amount(template.change.value,s.pair.utxoDecimals):'0'} {s.pair.utxo.toUpperCase()}</dd><dt>Refund address</dt><dd>{s.wallet.addresses[s.pair.utxo]}</dd>
        {template.change&&<><dt>Change address</dt><dd>{Address(utxoLedgerNetwork(s.pair.utxo)).encode(OutScript.decode(hexToBytes(template.change.script)))}</dd></>}<dt>Funding fee rate</dt><dd>{Number(uint(feeRateAtoms))/1000} sat/vB</dd><dt>Deadline</dt><dd>{new Date(Number(template.deadline)*1000).toISOString()}</dd></dl>
      <details><summary>Selected inputs</summary><ol>{template.inputs.map(input=><li>{input.txid}:{input.vout}, {amount(input.value,s.pair.utxoDecimals)} {s.pair.utxo.toUpperCase()}</li>)}</ol></details>
      <div style={{display:'flex',flexWrap:'wrap',gap:8}}><button type="button" data-testid="protocol-leader-cancel" style={{minHeight:44,padding:'10px 16px',borderRadius:10,border:'1px solid var(--smirk-border-strong, var(--smirk-border))',background:'transparent',color:'var(--smirk-fg)',font:'inherit',fontWeight:600,cursor:'pointer'}} onClick={()=>finish(false)}>Cancel</button>
      <button type="button" data-testid="protocol-leader-confirm" style={{minHeight:44,padding:'10px 16px',borderRadius:10,border:'1px solid var(--smirk-accent)',background:'var(--smirk-accent)',color:'var(--smirk-accent-fg)',font:'inherit',fontWeight:600,cursor:'pointer'}} onClick={()=>finish(true)}>Prepare graph</button></div>
    </section></div>,host);
  });
}

async function confirmTradeStage(label:string,s:Session,description?:string,scope?:NativeSwapForegroundScope,terms?:ReadonlyArray<readonly [string,string]>):Promise<void>{
  const promptScope=scope??s.foregroundEpoch.capture();
  promptScope.assertCurrent();foreground();s.checkOwner();if(promptOpen)return fail('busy');promptOpen=true;
  const root=document.createElement('div');root.className='modal-root';document.body.appendChild(root);
  try{await new Promise<void>((resolve,reject)=>{
    const abort=()=>reject(new ProtocolOwnerRefusal('canceled'));promptScope.signal.addEventListener('abort',abort,{once:true});
    const finish=(accepted:boolean)=>{promptScope.signal.removeEventListener('abort',abort);if(accepted)resolve();else reject(new ProtocolOwnerRefusal('canceled'));};
    render(<div style={{position:'fixed',inset:0,zIndex:100001,display:'flex',alignItems:'center',justifyContent:'center',padding:12,boxSizing:'border-box',background:'rgba(0,0,0,0.55)'}}>
      <section role="dialog" aria-modal="true" aria-label="Native trade stage" style={{boxSizing:'border-box',width:'100%',maxWidth:560,maxHeight:'100%',overflowY:'auto',padding:20,borderRadius:12,background:'var(--smirk-bg-elevated, var(--smirk-bg))',color:'var(--smirk-fg)',border:'1px solid var(--smirk-border-strong, var(--smirk-border))',overflowWrap:'anywhere'}}><h2>{label}</h2><p>{description??'Approve this one step on this device. The approval lasts up to 30 seconds.'}</p>
      {terms && <details><summary>Offer details</summary><dl>{terms.map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl></details>}
      <div style={{display:'flex',flexWrap:'wrap',gap:8}}><button type="button" data-testid="protocol-stage-cancel" style={{minHeight:44,padding:'10px 16px',borderRadius:10,border:'1px solid var(--smirk-border-strong, var(--smirk-border))',background:'transparent',color:'var(--smirk-fg)',font:'inherit',fontWeight:600,cursor:'pointer'}} onClick={()=>finish(false)}>Cancel</button><button type="button" data-testid="protocol-stage-confirm" style={{minHeight:44,padding:'10px 16px',borderRadius:10,border:'1px solid var(--smirk-accent)',background:'var(--smirk-accent)',color:'var(--smirk-accent-fg)',font:'inherit',fontWeight:600,cursor:'pointer'}} onClick={()=>finish(true)}>Approve</button></div></section></div>,root);
  });promptScope.assertCurrent();foreground();s.checkOwner();}finally{render(null,root);root.remove();promptOpen=false;}
}

/** Fixed native import. The named grant is private, live, and consumed before work. */
export function claimTradeStage(session:string,action:string,binding?:string):string{
  const owner=tradeOwners.get(session);if(!owner)return fail('capability');
  const deadline=owner.consumeStage(action,binding||undefined);
  return JSON.stringify({session,generation:String(owner.generation),action,deadline:String(deadline)});
}

interface HistoricalClaim {
  readonly wallet:UnlockedWallet; readonly descriptor:string; readonly acknowledgement:string;
  readonly root:Uint8Array; readonly walletScope32:string; readonly host:ProtocolBridgeHost;
  readonly deadline:number; readonly generation:bigint; check():number;
}
const historicalClaims=new WeakMap<object,HistoricalClaim>();
/** Fixed native import, consumed once. The root transfer is wiped on all exits. */
export function claimHistoricalPrepared(capability:unknown) {
  if(!capability||typeof capability!=='object')return fail('capability');
  const value=historicalClaims.get(capability);
  if(!value)return fail('capability');historicalClaims.delete(capability);value.check();
  const root=new Uint8Array(value.root);value.root.fill(0);
  try{value.check();return {host:value.host,root,descriptor:value.descriptor,acknowledgement:value.acknowledgement,
    walletScope32:value.walletScope32,deadline:String(value.deadline),generation:String(value.generation)};}
  catch(error){root.fill(0);throw error;}
}
export interface HistoricalPreparedMetadata {
  readonly schema:1; readonly locatorId:string; readonly session32:string; readonly graphDigest32:string;
  readonly operation32:string; readonly preparedDigest32:string; readonly checkpointRevision:string;
  readonly checkpointDigest32:string; readonly fundingReady:false;
}
export interface HistoricalPreparedHandle extends HistoricalPreparedMetadata { close():Promise<void> }
/** Fresh full custody and clocks only. Original backend identity remains a historical fact. */
async function recoveryObservation() {
  const wallet=walletKeystore.getUnlocked();walletKeystore.assertUnlockedWallet(wallet);
  const signal=walletKeystore.captureSessionSignal(wallet),generation=walletKeystore.captureSessionGeneration();
  const apiGeneration=api.getBackendGeneration(),controller=new AbortController();
  const originalExpiry=wallet.sessionExpiresAtMs;
  if(originalExpiry!==undefined&&!Number.isSafeInteger(originalExpiry))return fail('clock');
  const until=Math.min(clock()+30000,originalExpiry??Infinity),startMono=performance.now();let last=-1,lastMono=-1;
  const abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,Math.max(0,until-clock()));
  let closed=false;let catalog:NativeRecoveryCatalogAccess|undefined;
  const retireCatalog=()=>{void catalog?.close().catch(()=>{});};
  controller.signal.addEventListener('abort',retireCatalog,{once:true});
  const check=()=>{
    const now=clock(),mono=performance.now();
    if(closed||controller.signal.aborted||signal.aborted||!Number.isSafeInteger(now)||now<last||now>=until
      ||!Number.isFinite(mono)||mono<lastMono||mono<startMono||mono-startMono>=30000)return fail('clock');
    last=now;lastMono=mono;
    walletKeystore.assertUnlockedWallet(wallet);
    if(walletKeystore.captureSessionSignal(wallet)!==signal||walletKeystore.captureSessionGeneration()!==generation)return fail('wallet');
    if(api.getBackendGeneration()!==apiGeneration)return fail('backend');
    return Math.floor(now/1000);
  };
  const close=()=>{closed=true;clearTimeout(timer);signal.removeEventListener('abort',abort);controller.abort();};
  try{check();await ensureSessionSecrets(wallet);check();
    catalog=await captureNativeRecoveryCatalog(wallet);check();
    return {wallet,signal:controller.signal,generation,deadline:Math.floor(until/1000),check,close,catalog};
  }catch(error){close();await catalog?.close();throw error;}
}
/** Bounded wallet-wide observation. Missing enrollment is unavailable, never an empty list. */
export async function listNativeRecoveryLocators(cursor:NativeRecoveryPageCursor|null=null,limit=32):Promise<NativeRecoveryPage> {
  const observation=await recoveryObservation();
  try{foreground();observation.check();const result=await observation.catalog.list(cursor,limit);observation.check();return result;}
  finally{observation.close();await observation.catalog.close();}
}
/** Named Ready-only read. No authoring actor, new admission, ledger lease or transport is created. */
export async function openHistoricalPrepared(locatorId:string):Promise<HistoricalPreparedHandle> {
  h32(locatorId);const observation=await recoveryObservation();let native:InstanceType<Awaited<ReturnType<typeof artifact>>['PlatformHistoricalPrepared']>|undefined;
  let host:ProtocolBridgeHost|undefined,capability:object|undefined,closing:Promise<void>|undefined;
  const close=()=>{
    if(closing)return closing;
    let resolve!:()=>void,reject!:(error:unknown)=>void;
    closing=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
    observation.close();
    const terminal=Promise.resolve().then(()=>native?.close()).finally(()=>native?.free());
    void Promise.allSettled([terminal,observation.catalog.close()]).then(results=>{
      const failed=results.find(v=>v.status==='rejected');if(failed?.status==='rejected')reject(failed.reason);else resolve();
    });
    return closing;
  };
  try{
    foreground();observation.check();
    if(!(observation.wallet.seed instanceof Uint8Array)||observation.wallet.seed.length!==64)return fail('wallet');
    const row=await observation.catalog.read(locatorId);observation.check();
    if(row.phase!=='Ready'||!row.prepared)throw new NativeRecoveryRefusal('pending');
    const descriptor=validateRecoveryDescriptor(row.descriptor);
    await confirmRecoveryRead(observation.check,observation.signal);observation.check();
    await authorizeOperation('send',observation.wallet,'Inspect the saved prepared swap. This cannot fund, sign or submit a transaction.',observation.signal);observation.check();
    const wasm=await artifact();observation.check();
    if(typeof wasm.PlatformHistoricalPrepared?.open!=='function')return fail('artifact');
    const walletScope=sha256(concatBytes(d('Smirk/native-wallet-scope/v1'),h32(observation.wallet.fingerprint),new Uint8Array([1])));
    if(descriptor.session.walletScope32!==bytesToHex(walletScope))return fail('wallet');
    const seed=observation.wallet.seed;
    if(bytesToHex(sha256(sha256(seed)))!==observation.wallet.fingerprint)return fail('wallet');
    const root=hkdf(sha256,seed,walletScope,concatBytes(d('Smirk/native-wallet-root/v1'),walletScope),32);
    try{
      host=createProtocolBridgeHost(h32(descriptor.protocolNamespace32),h32(descriptor.session32),BigInt(observation.generation),{
        signal:observation.signal,validUntil:observation.deadline,now:observation.check,assertCurrent:()=>{observation.check();},
      });
      capability=Object.freeze({type:'historical-prepared-observation'});
      historicalClaims.set(capability,{wallet:observation.wallet,descriptor:row.descriptor,acknowledgement:JSON.stringify(row.prepared),root,
        walletScope32:bytesToHex(walletScope),host,deadline:observation.deadline,generation:BigInt(observation.generation),check:observation.check});
      const pending=wasm.PlatformHistoricalPrepared.open(capability);
      // Root import is synchronous; custody revocation still owns the eventual read result and drain.
      native=await pending;observation.check();
    }finally{root.fill(0);if(capability)historicalClaims.delete(capability);}
    const current=await observation.catalog.read(locatorId);observation.check();
    if(current.phase!=='Ready'||current.descriptor!==row.descriptor||JSON.stringify(current.prepared)!==JSON.stringify(row.prepared))throw new NativeRecoveryRefusal('association');
    const metadata=historicalMetadata(JSON.parse(native.metadata()),current);observation.check();
    const revoke=()=>{void close().catch(()=>{});};observation.signal.addEventListener('abort',revoke,{once:true});
    const result=Object.freeze({...metadata,close:async()=>{observation.signal.removeEventListener('abort',revoke);await close();}});
    observation.check();return result;
  }catch(error){await close();throw error instanceof NativeRecoveryRefusal?error:refusal(error);}
}
function historicalMetadata(value:unknown,row:NativeRecoveryLocator):HistoricalPreparedMetadata {
  const v=plain(value,['schema','locatorId','session32','graphDigest32','operation32','preparedDigest32','checkpointRevision','checkpointDigest32','fundingReady']);
  const ack=row.prepared;if(!ack||v.schema!==1||v.fundingReady!==false||v.locatorId!==row.id)return fail('storage');
  for(const key of ['session32','graphDigest32','operation32','preparedDigest32','checkpointDigest32'])if(v[key]!==ack[key as keyof typeof ack])return fail('storage');
  if(v.checkpointRevision!==ack.checkpointRevision)return fail('storage');
  return Object.freeze({...v}) as unknown as HistoricalPreparedMetadata;
}
async function confirmRecoveryRead(check:()=>number,signal:AbortSignal):Promise<void>{
  check();if(promptOpen)return fail('busy');promptOpen=true;
  const host=document.createElement('div');document.body.appendChild(host);
  try{await new Promise<void>((resolve,reject)=>{
    const abort=()=>finish(false);
    let finished=false;
    const finish=(allow:boolean)=>{if(finished)return;finished=true;signal.removeEventListener('abort',abort);render(null,host);try{check();allow?resolve():reject(new ProtocolOwnerRefusal('canceled'));}catch(error){reject(error);}};
    signal.addEventListener('abort',abort,{once:true});if(signal.aborted){finish(false);return;}
    render(<div role="dialog" aria-label="Inspect saved swap"><p>Inspect the retained prepared checkpoint. Funding remains disabled.</p>
      <button data-testid="protocol-owner-cancel" onClick={()=>finish(false)}>Cancel</button>
      <button data-testid="protocol-owner-confirm" onClick={()=>finish(true)}>Inspect saved swap</button></div>,host);
  });}finally{promptOpen=false;render(null,host);host.remove();}
}

interface SettlementPreparationPreview {
  schema:1; session32:string; readyAcknowledgementDigest32:string; policyDigest32:string; stageBinding32:string;
}
function settlementPreparationPreview(text:string):SettlementPreparationPreview {
  if(typeof text!=='string'||text.length>4096)return fail('storage');
  const value=plain(JSON.parse(text),['schema','session32','readyAcknowledgementDigest32','policyDigest32','stageBinding32']);
  if(value.schema!==1)return fail('storage');
  for(const field of ['session32','readyAcknowledgementDigest32','policyDigest32','stageBinding32'])h32(value[field]);
  return Object.freeze({...value}) as unknown as SettlementPreparationPreview;
}
const settlementPreparations=new WeakMap<object,{session:Session;policyJson:string;preview:SettlementPreparationPreview}>();
/** Fixed native import, consumed once by the original Ready owner. */
export function claimLeaderSettlementPreparation(capability:unknown) {
  const pending=capability&&typeof capability==='object'?settlementPreparations.get(capability):undefined;
  if(!pending)return fail('capability');settlementPreparations.delete(capability as object);
  foreground();pending.session.checkOwner();
  return Object.freeze({...pending.preview,policyJson:pending.policyJson});
}
/** Fixed native imports share the canonical Core capability registry. */
export function claimSettlementAction(host:NativeSettlementHost,capability:SettlementActionCapability,action:string,binding:string) {
  return claimFixedSettlementAction(host,capability,action,binding);
}
export function observeSettlementAction(grant:SettlementActionGrant) {return observeFixedSettlementAction(grant);}
function settlementRelaySelection(input:readonly string[]):readonly string[] {
  if(!Array.isArray(input)||input.length<1||input.length>5||new Set(input).size!==input.length)return fail('arguments');
  const result=input.map(raw=>{
    if(typeof raw!=='string'||raw.length>2048)return fail('arguments');
    let url:URL;try{url=new URL(raw);}catch{return fail('arguments');}
    if(url.username||url.password||url.hash||url.search||!['wss:','ws:'].includes(url.protocol)
      ||(url.protocol==='ws:'&&!['127.0.0.1','[::1]'].includes(url.hostname)))return fail('arguments');
    return url.href;
  });return Object.freeze(result);
}
async function settlementConfirmation(session:Session,label:string,description:string,details:readonly [string,string][]):Promise<void> {
  const promptScope=session.foregroundEpoch.capture();
  promptScope.assertCurrent();foreground();session.checkOwner();if(promptOpen)return fail('busy');promptOpen=true;
  const host=document.createElement('div');host.className='modal-root';document.body.appendChild(host);
  try{
    await new Promise<void>((resolve,reject)=>{
      let finished=false;
      const finish=(yes:boolean)=>{if(finished)return;finished=true;promptScope.signal.removeEventListener('abort',abort);
        if(yes)resolve();else reject(new ProtocolOwnerRefusal('canceled'));};
      const abort=()=>finish(false);promptScope.signal.addEventListener('abort',abort,{once:true});
      render(<div style={{position:'fixed',inset:0,zIndex:100001,display:'flex',alignItems:'center',justifyContent:'center',padding:12,boxSizing:'border-box',background:'rgba(0,0,0,0.55)'}}>
        <section role="dialog" aria-modal="true" aria-label={label} style={{boxSizing:'border-box',width:'100%',maxWidth:560,maxHeight:'100%',minWidth:0,minHeight:0,display:'flex',flexDirection:'column',overflow:'hidden',borderRadius:12,background:'var(--smirk-bg-elevated, var(--smirk-bg))',color:'var(--smirk-fg)',border:'1px solid var(--smirk-border-strong, var(--smirk-border))'}}>
          <div data-testid="settlement-details" style={{padding:20,minHeight:0,overflowY:'auto',overscrollBehavior:'contain',overflowWrap:'anywhere'}}>
            <h2>{label}</h2><p>{description}</p><dl>{details.map(([key,value])=><div key={key}><dt>{key}</dt><dd style={{margin:'4px 0 12px',overflowWrap:'anywhere'}}>{value}</dd></div>)}</dl>
          </div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(2, minmax(0, 1fr))',gap:8,padding:12,flexShrink:0,borderTop:'1px solid var(--smirk-border-strong, var(--smirk-border))'}}>
            <Button variant="secondary" testid="settlement-cancel" onClick={()=>finish(false)}>Cancel</Button>
            <Button testid="settlement-approve" onClick={()=>finish(true)}>Approve</Button>
          </div>
        </section>
      </div>,host);
    });promptScope.assertCurrent();foreground();session.checkOwner();
  }finally{render(null,host);host.remove();promptOpen=false;}
}
function confirmSettlementPreparation(session:Session,policyJson:string,relays:readonly string[]) {
  const policy=validateSettlementPolicy(policyJson);
  return settlementConfirmation(session,'Prepare P2P swap',
    'Prepare the swap and encrypted recovery data. Your selected server will receive the joint swap view key and can observe that swap. Spending keys stay on this device. Funding requires a separate approval.',
    [[`${session.pair.privacy.toUpperCase()} destination`,policy.wowDestination],[`Maximum ${session.pair.privacy.toUpperCase()} sweep fee`,`${amount(policy.wowMaxFee,session.pair.privacyDecimals)} ${session.pair.privacy.toUpperCase()}`],
      ['Confirmations',`6 ${session.pair.utxo.toUpperCase()} and 10 ${session.pair.privacy.toUpperCase()}`],['Offer relays',relays.join(', ')]]);
}
/** Reads only the admitted native configuration and actual initialized wallet-module evidence. */
async function settlementBackupArtifact(pair:Readonly<NativeChainPair>=LEGACY_NATIVE_CHAIN_PAIR):Promise<Readonly<{value:NativeSettlementBackupBundle['source'];assertCurrent():void}>> {
  const [{configuration},wallet]=await Promise.all([import('@smirk/internal/native-swap-product-config'),import('@smirk/wasm')]);
  const read=()=>{
    if(!configuration.enabled)return fail('artifact');
    const proof=wallet.walletWasmArtifactDigest();
    if(proof.state!=='ready')return fail('artifact');
    return nativeBackupArtifactSource(configuration.metadata,proof.digest32,pair);
  };
  const value=read(),identity=canonicalJson(value);
  return Object.freeze({value,assertCurrent(){if(canonicalJson(read())!==identity)return fail('artifact');}});
}
/** Read-only evidence of the loaded native product. This grants no trade authority. */
export async function ordinaryPublicNativeSource(pair:Readonly<NativeChainPair>=LEGACY_NATIVE_CHAIN_PAIR) {
  const source=await settlementBackupArtifact(pair),{configuration}=await import('@smirk/internal/native-swap-product-config');
  if(!configuration.enabled)return fail('artifact');
  const commit=configuration.clientSourceCommit40;
  if(typeof commit!=='string'||!/^[0-9a-f]{40}$/.test(commit)||!/[1-9a-f]/.test(commit))return fail('artifact');
  const assertCurrent=()=>{source.assertCurrent();if(!configuration.enabled||configuration.clientSourceCommit40!==commit)return fail('artifact');};
  assertCurrent();return Object.freeze({source:Object.freeze({...source.value,algorithmId:nativePairAlgorithm(pair,'leader-settlement')}),clientSourceCommit40:commit,assertCurrent});
}
type NativeSettlement=InstanceType<(Awaited<ReturnType<typeof artifact>>)['PlatformLeaderSettlement']>;
export interface OwnedSettlementHandle {
  metadata():string;
  registerWowWatch():Promise<string>;
  canDiscoverWowDeposits?():boolean;
  discoverWowDeposits?():Promise<string>;
  wowDepositCandidates?():readonly string[];
  clearWowDepositCandidates?():void;
  exportReadyBackup():Promise<Uint8Array>;
  prepareReadyBackupFile():Promise<void>;
  saveReadyBackupFile():Promise<void>;
  reopenReadyBackupFile():Promise<void>;
  verifyReadyBackupFile():Promise<void>;
  createdColdChallenge?():ReturnType<typeof leaderCreatedRecoveryRequest>;
  acceptCreatedColdReadback?(tag:string):Promise<void>;
  readyBackupFileView():Readonly<{phase:'unavailable'|'not-prepared'|'ready-to-save'|'needs-reopen'|'pending-verification'|'verifying'|'preserved'|'verified'|'failed'|'closed';platform:'browser'|'desktop'|null}>;
  fundLock():Promise<{ok:boolean;txid:string;error?:string}>;
  retryFundingIntent():Promise<{ok:boolean;txid:string;error?:string}>;
  observeWowDeposit(transaction:string):Promise<string>;
  publishMsg4(retry?:boolean):Promise<string>;
  releaseMsg5(retry?:boolean):Promise<string>;
  prepareWowSweep():Promise<string>;
  publishRecovery(kind:'refund'|'refund-spend'|'wow-sweep',retry?:boolean):Promise<string>;
  close():Promise<void>;
}
/** Only this owner can turn a genuine retained native handle into a credit observation. */
export type NativeFundedRecipientView =
 | Readonly<{state:'waiting';reason:'confirmations';observedConfirmations:number;minimumConfirmations:number}>
 | Readonly<{state:'unknown';reason:'evidence-unavailable'|'verification-refused'}>
 | Readonly<{state:'verified';receipt:ReturnType<typeof verifyHistoricalNativePrivacyCredit>}>;
const historicalRecipientObservers=new WeakMap<OwnedSettlementHandle,()=>Promise<NativeFundedRecipientView>>();
export function observeOwnedHistoricalRecipient(handle:OwnedSettlementHandle):Promise<NativeFundedRecipientView>{
 const observe=historicalRecipientObservers.get(handle);if(!observe)return Promise.reject(new ProtocolOwnerRefusal('capability'));const source=historicalSettlementSources.get(handle)?.source;source?.check(false);return observe().then(result=>{source?.check(false);return result;});
}
const historicalLeaderClaimObservers=new WeakMap<OwnedSettlementHandle,()=>ReturnType<typeof observeHistoricalLeaderClaim>>();
export function observeOwnedHistoricalLeaderClaim(handle:OwnedSettlementHandle){const observe=historicalLeaderClaimObservers.get(handle);if(!observe)return fail('capability');return observe();}
const historicalLeaderFundingObservers=new WeakMap<OwnedSettlementHandle,()=>ReturnType<typeof observeHistoricalLeaderFunding>>();
export function observeOwnedHistoricalLeaderFunding(handle:OwnedSettlementHandle){const observe=historicalLeaderFundingObservers.get(handle);if(!observe)return fail('capability');return observe();}
const historicalLeaderSweepObservers=new WeakMap<OwnedSettlementHandle,()=>ReturnType<typeof observeHistoricalLeaderSweep>>();
export function observeOwnedHistoricalLeaderSweep(handle:OwnedSettlementHandle){const observe=historicalLeaderSweepObservers.get(handle);if(!observe)return fail('capability');return observe();}
export type OriginalFundingContinuityQualification=Readonly<InitialFundingReleaseRefusal&{ownerRetired:true}>;
interface FundingQualificationOwner {
  claim():void;
  run(configuration:typeof import('@smirk/internal/ready-backup-continuity-qualification')['configuration']):Promise<Readonly<InitialFundingReleaseRefusal>>;
  close():Promise<void>;
}
const fundingQualificationOwners=new WeakMap<OwnedSettlementHandle,FundingQualificationOwner>();
async function finishFundingQualification(owner:FundingQualificationOwner,caught:boolean,primary:unknown):Promise<OriginalFundingContinuityQualification> {
  let result:Readonly<InitialFundingReleaseRefusal>|undefined;
  if(!caught)try{
    const {configuration}=await import('@smirk/internal/ready-backup-continuity-qualification');
    if(!configuration.enabled||configuration.purpose!=='synthetic-ready-saved-file-continuity')return fail('capability');
    result=await owner.run(configuration);
  }catch(error){caught=true;primary=error;}
  const cleanup:unknown[]=[];try{await owner.close();}catch(error){cleanup.push(error);}
  if(cleanup.length)throw new AggregateError([...(caught?[primary]:[]),...cleanup],'Fundless continuity or retirement refused.');
  if(caught)throw primary;if(!result)return fail('capability');return Object.freeze({...result,ownerRetired:true});
}
/** Fixed build-only exercise on one genuine original handle. It grants no spending authority. */
export function qualifyOriginalFundingContinuity(handle:OwnedSettlementHandle):Promise<OriginalFundingContinuityQualification> {
  const owner=handle&&typeof handle==='object'?fundingQualificationOwners.get(handle):undefined;
  if(!owner)return Promise.reject(new ProtocolOwnerRefusal('capability'));
  fundingQualificationOwners.delete(handle);let caught=false,primary:unknown;
  try{owner.claim();}catch(error){caught=true;primary=error;}
  // The tracked task settles before close joins the actual operation set.
  return finishFundingQualification(owner,caught,primary);
}
interface SettlementMetadata {session32:string;capsuleDigest32:string;graphDigest32:string;unsignedLockTxid:string;watchAcknowledged:boolean;
  messageExpiresAt:{msg4:string;msg5:string};fundingValidUntil:string;wowWatchAddress:string;wowRestoreOrigin:string}
function settlementMetadata(text:string):SettlementMetadata {
  if(typeof text!=='string'||text.length>64*1024)return fail('storage');
  const value=JSON.parse(text) as Record<string,unknown>;
  if(!value||value.schema!==1||value.tag!=='leader-settlement'||typeof value.watchAcknowledged!=='boolean')return fail('storage');
  for(const field of ['session32','capsuleDigest32','graphDigest32','unsignedLockTxid'])h32(value[field]);
  const expiry=plain(value.messageExpiresAt,['msg4','msg5']);
  for(const time of [expiry.msg4,expiry.msg5,value.fundingValidUntil])if(uint(time)>8640000000000n||uint(time)===0n)return fail('storage');
  if(uint(value.wowRestoreOrigin)===0n||typeof value.wowWatchAddress!=='string'||value.wowWatchAddress.length>256||!/^[A-Za-z0-9]+$/.test(value.wowWatchAddress))return fail('storage');
  return value as unknown as SettlementMetadata;
}
function ownedSettlement(native:NativeSettlement,host:NativeSettlementHost,original:Session,canFund=true,cancelSignal?:AbortSignal,historicalRecipient?:NativeHistoricalRecipientBinding,historicalSource?:LeaderPresentationSource):OwnedSettlementHandle {
  const expected=settlementMetadata(native.metadata());let busy=false,closed=false,retirementFailed=false,qualificationSpent=false,closing:Promise<void>|undefined;
  let discovered:Readonly<{binding:string;ids:readonly string[]}>|undefined;
  const discoveryBinding=()=>wowDepositDiscoveryBinding(JSON.parse(native.metadata()),observeLeaderSettlement(host));
  const operations=new Set<Promise<unknown>>(),activeSessions=new Set<Session>();
  type PreservedFile=Awaited<ReturnType<typeof prepareLeaderCreatedArchiveFile>>;
  let createdFile:PreservedFile|undefined;
  let backupFile:LeaderReadyBackupFile|undefined,verifiedBackup:LeaderReadyBackupVerifiedData|LeaderReadyMultiBackupVerifiedData|LeaderCreatedContinuityData|undefined,backupMode:'single'|'multi'|'created'|undefined,backupFailed=false;
  // Register ownership before invoking a file action, preserving the current user gesture.
  const ownImmediate=<T,>(work:()=>Promise<T>):Promise<T>=>{
    let resolve!:(value:T)=>void,reject!:(error:unknown)=>void;
    const task=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});operations.add(task);
    const settled=()=>{operations.delete(task);if(retirementFailed)void closeOwned().catch(()=>{retirementFailed=true;});};
    void task.then(settled,settled);
    try{if(qualificationSpent)return fail('capability');if(retirementFailed)return fail('retirement');if(closed)return fail('wallet');void work().then(resolve,reject);}catch(error){reject(error);}
    return task;
  };
  const own=<T,>(work:()=>Promise<T>,qualification=false):Promise<T>=>{
    const task=Promise.resolve().then(()=>{if(qualificationSpent&&!qualification)return fail('capability');if(retirementFailed)return fail('retirement');if(closed)return fail('wallet');return work();});
    const settled=()=>{
      operations.delete(task);
      // Retirement cannot join the export task until that task has settled.
      if(retirementFailed)void closeOwned().catch(()=>{retirementFailed=true;});
    };
    operations.add(task);void task.then(settled,settled);return task;
  };
  const current=()=>{
    if(retirementFailed)return fail('retirement');
    if(closed)return fail('wallet');walletKeystore.assertUnlockedWallet(original.wallet);historicalSource?.check(false);
    const value=settlementMetadata(native.metadata());
    if(value.session32!==expected.session32||value.graphDigest32!==expected.graphDigest32)return fail('storage');
    return value;
  };
  const run=async(action:SettlementAction,execute:(cap:SettlementActionCapability,readScope:Readonly<{signal:AbortSignal;assertCurrent():void;trackTerminal(terminal:Promise<void>):void}>)=>Promise<string>,input?:string,retryBroadcast=false):Promise<string>=>{
    if(busy||closed)return fail('busy');if(action!=='discover-wow')discovered=undefined;busy=true;let session:Session|undefined;
    const automatic=automaticSettlementActive(action);
    try{
      current();foreground();
      session=await capture(Math.floor(original.wallet.sessionExpiresAtMs!==undefined?original.wallet.sessionExpiresAtMs/1000:clock()/1000+600),true,original.pair);
      activeSessions.add(session);if(closed||session.wallet!==original.wallet)return fail('wallet');
      const value=plain(JSON.parse(native.previewAction(action,input)),['schema','session32','capsuleDigest32','action','bindingDigest32','fundingReady']);
      if(value.schema!==1||value.session32!==expected.session32||value.action!==action||value.fundingReady!==false)return fail('storage');
      const binding=bytesToHex(h32(value.bindingDigest32));
      const labels:Partial<Record<SettlementAction,string>>={'discover-wow':`Find unverified ${session.pair.privacy.toUpperCase()} deposit candidates`,'register-wow-watch':'Register swap monitoring','publish-msg4':'Send swap funding proof',
        'release-msg5':'Authorize the swap claim','observe-wow':`Check the ${session.pair.privacy.toUpperCase()} deposit`,'prepare-wow-sweep':`Prepare the ${session.pair.privacy.toUpperCase()} claim`,
        'publish-wow-sweep':`Send the ${session.pair.privacy.toUpperCase()} claim`,'publish-refund':`Send the ${session.pair.utxo.toUpperCase()} refund`,'publish-refund-spend':`Complete the ${session.pair.utxo.toUpperCase()} refund`};
      if(automatic&&!(session.wallet.seed instanceof Uint8Array))return fail('wallet');
      if(!automatic)await settlementConfirmation(session,labels[action]??'Continue P2P swap',
        retryBroadcast ? swapApprovalDescription(action==='publish-wow-sweep'?'retry-wow-sweep':'retry-refund',session.pair) :
        action==='publish-refund' ? swapApprovalDescription('dispatch-refund',session.pair) :
        action==='publish-refund-spend' ? `Submit the signed transaction to the ${session.pair.utxo.toUpperCase()} network to spend the refund output.` :
        action==='publish-wow-sweep' ? `Submit the signed claim to the ${session.pair.privacy.toUpperCase()} network to collect the swap payment.` :
        action==='release-msg5'?`Authorize the counterparty claim after checking both chains. Keep this wallet available to claim the ${session.pair.privacy.toUpperCase()} payment.`:'Approve this action for the selected swap.',
        [['Swap',expected.session32],['Backend',api.getBaseUrl()]]);
      if(!automatic)await authorizeSwapSettlement(session.wallet,labels[action]??'Continue the selected P2P swap.',session.foregroundEpoch.capture().signal);session.checkOwner();
      session.beginStage(action,binding);session.consumeStage(action,binding);
      const active=session;
      const capability=createSettlementActionCapability(host,action,binding,()=>{foreground();active.assertStage(action,binding);},active.controller.signal);
      await checkFirstMakerCase(original);current();active.assertStage(action,binding);
      const foregroundRead=active.foregroundEpoch.capture();
      const readScope=Object.freeze({signal:AbortSignal.any([active.controller.signal,foregroundRead.signal]),
        assertCurrent:()=>{foregroundRead.assertCurrent();foreground();current();active.assertStage(action,binding);},
        trackTerminal:(terminal:Promise<void>)=>active.trackTerminal(terminal)});
      clearSettlementWowDiagnostic(host);const result=await execute(capability,readScope);await checkFirstMakerCase(original);current();active.assertStage(action,binding);return result;
    }catch(error){const diagnostic:ProtocolEvidenceDiagnostic|undefined=isPrivateDepositSourceHintWaiting(error)?'wow-evidence-source-confirmations':takeSettlementWowDiagnostic(host)??wowEvidenceNativeDiagnostic(error);const normalized=refusal(error);if(diagnostic)evidenceFailures.set(normalized,diagnostic);throw normalized;}
    finally{
      let failed=false;try{session?.endStage();}catch{failed=true;}try{session?.dispose();}catch{failed=true;}
      try{await session?.drain();}catch{failed=true;}finally{if(session)activeSessions.delete(session);busy=false;}
      if(failed){retirementFailed=true;return fail('retirement');}
    }
  };
  const refreshForFunding=async(session:Session,capsule:string,initial?:FundingActionBinding)=>{
    const watch=plain(JSON.parse(native.previewAction('register-wow-watch')),['schema','session32','capsuleDigest32','action','bindingDigest32','fundingReady']);
    if(watch.schema!==1||watch.session32!==expected.session32||watch.capsuleDigest32!==capsule||watch.action!=='register-wow-watch')return fail('storage');
    const capability=createSettlementActionCapability(host,'register-wow-watch',bytesToHex(h32(watch.bindingDigest32)),
      ()=>{foreground();session.assertStage('fund-lock',capsule);initial?.assertContext();},session.controller.signal);
    if(initial)initial.continuity=initial.mode==='created'
      ?await beginLeaderCreatedFundingWatch(host,initial.verified as LeaderCreatedContinuityData,capability,initial.takePriorProofs?.()??fail('capability'))
      :initial.mode==='multi'
      ?await beginLeaderMultiFundingWatch(host,initial.verified as LeaderReadyMultiBackupVerifiedData,capability,initial.takePriorProofs?.()??fail('capability'))
      :await beginLeaderFundingWatch(host,initial.verified as LeaderReadyBackupVerifiedData,capability);
    await native.registerWowWatch(capability);session.assertStage('fund-lock',capsule);
    if(initial){initial.metadata=readyBackupMetadata(native.metadata());await finishLeaderFundingWatch(initial.continuity!,native.metadata());initial.assertCurrent();}
  };
  function closeOwned():Promise<void>{
    if(closing)return closing;
    let resolve!:()=>void,reject!:(error:unknown)=>void;
    closing=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
    closed=true;discovered=undefined;verifiedBackup=undefined;fundingActions.delete(original);let failed=false;
    const synchronous=(work:()=>void)=>{try{work();}catch{failed=true;}};
    synchronous(()=>walletSignal.removeEventListener('abort',onWalletLock));
    synchronous(()=>cancelSignal?.removeEventListener('abort',onWalletLock));
    synchronous(()=>backupActions.delete(original));
    synchronous(()=>original.dispose());for(const session of activeSessions)synchronous(()=>session.dispose());
    const cleanup:Promise<unknown>[]=[];
    const attempt=(work:()=>unknown)=>{try{cleanup.push(Promise.resolve(work()));}catch(error){cleanup.push(Promise.reject(error));}};
    attempt(()=>{const first=firstMakerCases.get(original);return first?WalletKeystore.closeFirstNativeLeaderEnrollment(first.enrollment):undefined;});
    attempt(()=>native.close());attempt(()=>original.releaseLedger());
    for(const session of activeSessions)attempt(()=>session.releaseLedger());
    if(backupFile)attempt(()=>closeLeaderReadyBackupFile(backupFile!));
    if(createdFile)attempt(()=>createdFile!.close());
    attempt(()=>closeLeaderSettlement(host));
    void (async()=>{
      const results=await Promise.allSettled([...cleanup,...operations]);
      failed ||= results.slice(0,cleanup.length).some(result=>result.status==='rejected');
      const late:Promise<unknown>[]=[];
      const drain=(session:Session)=>{try{late.push(Promise.resolve(session.drain()));}catch(error){late.push(Promise.reject(error));}};
      drain(original);for(const session of activeSessions)drain(session);
      const drained=await Promise.allSettled(late);failed ||= retirementFailed||drained.some(result=>result.status==='rejected');
      try{native.free();}catch{failed=true;}
      if(failed)return fail('retirement');
    })().then(resolve,reject);
    return closing;
  }

  const failBackupFile=async(primary:unknown,diagnostic?:BackupPreparationRefusal,gesture=false):Promise<never>=>{
    backupFailed=true;verifiedBackup=undefined;const normalized=refusal(primary);
    if(primary instanceof AggregateError)retirementFailed=true;
    try{if(backupFile)await closeLeaderReadyBackupFile(backupFile);if(createdFile)await createdFile.close();}
    catch{
      retirementFailed=true;const error=new ProtocolOwnerRefusal('retirement');
      Object.defineProperty(error,'primaryCause',{value:normalized.cause,enumerable:true});
      backupPreparationFailures.set(error,'retirement');throw error;
    }
    // The dismissed or mismatched file is never reusable. Starting again
    // requires a fresh export, current ownership and a new exact readback.
    if(gesture&&!closed&&!retirementFailed){
      original.checkOwner();
      backupFile=undefined;createdFile=undefined;backupMode=undefined;backupFailed=false;
    }
    if(diagnostic&&!backupPreparationFailures.has(normalized))backupPreparationFailures.set(normalized,diagnostic);
    throw normalized;
  };
  const fileAction=(work:()=>Promise<unknown>):Promise<void>=>ownImmediate(async()=>{
    if(busy)return fail('busy');if(!canFund||(!backupFile&&!createdFile))return fail('capability');original.checkOwner();busy=true;
    try{await work();if(closed)return fail('wallet');original.checkOwner();}
    catch(error){return await failBackupFile(error,undefined,true);}
    finally{busy=false;}
  });
  const backupStage=async(action:BackupActionBinding['action'],work:(codec:Awaited<ReturnType<typeof walletKeystore.captureNativeSettlementBackupCodec>>,source:NativeSettlementBackupBundle['source'],text:string,prior:readonly string[],check:()=>void,signal:AbortSignal)=>Promise<void>):Promise<()=>void>=>{
    let codec:Awaited<ReturnType<typeof walletKeystore.captureNativeSettlementBackupCodec>>|undefined;
    let staged=false,stageUntil:number|undefined,stageMono:number|undefined,primary:ProtocolOwnerRefusal|undefined,cleanupFailed=false;
    let finalCheck:(()=>void)|undefined;
    let stage:BackupPreparationRefusal='owner';
    try{
      current();foreground();original.checkOwner();if(original.settlementHost!==host)return fail('capability');
      if(!(original.wallet.seed instanceof Uint8Array)||original.wallet.seed.length!==64)return fail('wallet');
      stage='metadata';
      const text=native.metadata(),initial=readyBackupMetadata(text),scope=original.foregroundEpoch.capture();
      stage='artifact';
      const source=await settlementBackupArtifact(original.pair);
      const check=()=>{
        current();scope.assertCurrent();foreground();original.checkOwner();source.assertCurrent();
        assertBackupMetadataUnchanged(initial,native.metadata());
        if(stageUntil!==undefined&&(clock()>=stageUntil*1000||stageMono===undefined||performance.now()-stageMono>=30000))return fail('clock');
        if(staged)original.assertStage(action,initial.capsuleDigest32);
      };
      check();stage='prior-cases';
      const prior=await readLeaderPriorBackupCases(host);check();
      if(action==='export-ready-backup'){
        stage='approval';
        await settlementConfirmation(original,'Save swap recovery backup',
          'Create an encrypted recovery file for this swap. Keep it private and retain it until the swap finishes. Funding requires a separate approval.'+(prior.length?' We’ll check your saved swaps with your selected wallet server before preparing another swap.':''),
          [['Swap',initial.session32],['Funding transaction',initial.unsignedLockTxid],['Backend',api.getBaseUrl()]]);check();
      }
      stage='password';
      await authorizeSwapSettlement(original.wallet,action==='export-ready-backup'?'Create the encrypted recovery backup for this swap.':('Verify the saved recovery file for this swap.'+(prior.length?' Check saved swaps with the selected wallet server.':'')),scope.signal);check();
      stage='authorization';
      stageMono=performance.now();stageUntil=original.beginStage(action,initial.capsuleDigest32);staged=true;
      original.consumeStage(action,initial.capsuleDigest32);check();
      await original.releaseLedger();check();await original.drain();check();
      codec=await walletKeystore.captureNativeSettlementBackupCodec(original.wallet);check();codec.assertCurrent();
      if(backupActions.has(original))return fail('busy');
      const digest=(value:unknown)=>bytesToHex(sha256(encoder.encode(canonicalJson(value))));
      backupActions.set(original,Object.freeze({host,action,capsule32:initial.capsuleDigest32,metadataDigest32:digest(initial),sourceDigest32:digest(source.value),assertCurrent:check}));
      stage='archive';
      await work(codec,source.value,text,prior,check,scope.signal);check();codec.assertCurrent();finalCheck=check;
    }catch(error){
      if(error instanceof AggregateError){retirementFailed=true;primary=new ProtocolOwnerRefusal('retirement');stage='retirement';}
      else {
        primary=refusal(error);
        if(error instanceof NativeSettlementBackupRefusal){
          if(error.cause==='original_ready_required')stage='original-ready';
          if(error.cause==='changed')stage='changed';
        }
      }
    }
    finally{
      backupActions.delete(original);
      try{codec?.close();}catch{cleanupFailed=true;}
      if(!primary&&!cleanupFailed)try{finalCheck?.();}catch(error){primary=refusal(error);}
      try{if(staged)original.endStage();}catch{cleanupFailed=true;}staged=false;
      if(!primary&&!cleanupFailed)try{finalCheck?.();}catch(error){primary=refusal(error);}
    }
    if(cleanupFailed){
      retirementFailed=true;const error=new ProtocolOwnerRefusal('retirement');
      if(primary)Object.defineProperty(error,'primaryCause',{value:primary.cause,enumerable:true});
      backupPreparationFailures.set(error,'retirement');throw error;
    }
    if(primary){backupPreparationFailures.set(primary,stage);throw primary;}
    return finalCheck??fail('storage');
  };

  const withInitialFunding=async<T,>(qualification:boolean,proceed:(operation:ReturnType<LtcSpendLease['reserveProtocolFunding']>)=>Promise<T>,denied:(projection:Readonly<InitialFundingReleaseRefusal>)=>T):Promise<T>=>{
      if(busy||closed)return fail('busy');if(!canFund||!verifiedBackup||!backupMode||(backupMode==='created'?createdFile?.view().phase!=='preserved':!backupFile||leaderReadyBackupFileView(backupFile).phase!=='verified'))return fail('capability');busy=true;
      let action:FundingActionBinding|undefined,priorHolder:Awaited<ReturnType<typeof capturePriorSettledProofs>>|undefined,result!:T,denial:Readonly<InitialFundingReleaseRefusal>|undefined,primaryCaught=false,primary:unknown;
      try{
        const file=backupMode==='created'?createdFile!:backupFile!,verified=verifiedBackup,mode=backupMode;const source=await settlementBackupArtifact(original.pair);source.assertCurrent();original.checkOwner();
        const metadata=current(),funding=previewLeaderFunding(host);foreground();const now=BigInt(original.checkOwner());
        const beforeStage=()=>{if(closed||(mode==='created'?createdFile:backupFile)!==file||verifiedBackup!==verified)return fail('capability');source.assertCurrent();original.checkOwner();foreground();};
        const prior=await readLeaderPriorBackupCases(host);beforeStage();
        if((mode!=='single')!==Boolean(prior.length))return fail('capability');
        if(!metadata.watchAcknowledged)return fail('capability');
        if(now>=uint(metadata.fundingValidUntil)||now>=uint(metadata.messageExpiresAt.msg4)||now>=uint(metadata.messageExpiresAt.msg5))return fail('clock');
        await settlementConfirmation(original,qualification?'Check saved-file continuity':'Fund P2P swap',qualification?'Check the saved recovery file and current swap state. No transaction will be signed or sent.':`Send ${original.pair.utxo.toUpperCase()} to the agreed swap lock. Keep this wallet open and available until the swap completes or the refund is recovered.`+(prior.length?' We’ll check your saved swaps with your selected wallet server before preparing another swap.':''),
          [[`${original.pair.utxo.toUpperCase()} amount`,`${amount(funding.amountAtoms,original.pair.utxoDecimals)} ${original.pair.utxo.toUpperCase()}`],['Funding fee',`${amount(funding.feeAtoms,original.pair.utxoDecimals)} ${original.pair.utxo.toUpperCase()}`],
            ['Wallet change',`${amount(funding.changeAtoms,original.pair.utxoDecimals)} ${original.pair.utxo.toUpperCase()}`],['Funding transaction',funding.lockTxid],
            ['Fund before',new Date(Number(metadata.fundingValidUntil)*1000).toISOString()],
            ['Claim message expires',new Date(Number(metadata.messageExpiresAt.msg5)*1000).toISOString()],
            ['Monitored swap address',metadata.wowWatchAddress],['Backend',api.getBaseUrl()]]);beforeStage();
        await authorizeSwapSettlement(original.wallet,qualification?'Check saved-file continuity without signing or sending.':`Fund the approved ${original.pair.utxo.toUpperCase()}/${original.pair.privacy.toUpperCase()} swap.`,original.foregroundEpoch.capture().signal);beforeStage();
        if(!qualification&&ordinaryMakerOwners.has(original))ordinaryMakerOwners.get(original)!.check(true);
        original.beginStage('fund-lock',metadata.capsuleDigest32);original.consumeStage('fund-lock',metadata.capsuleDigest32);
        const scope=original.foregroundEpoch.capture();
        action={host,file,verified,mode,...(mode!=='single'?{takePriorProofs:()=>priorHolder?.transfer()??fail('capability')}:{}),capsule32:metadata.capsuleDigest32,metadata:readyBackupMetadata(native.metadata()),assertContext:()=>{
          if(closed||backupFailed||(mode==='created'?createdFile:backupFile)!==file||verifiedBackup!==verified||fundingActions.get(original)!==action)return fail('capability');
          original.checkOwner();scope.assertCurrent();foreground();original.assertStage('fund-lock',metadata.capsuleDigest32);source.assertCurrent();
          if(fundingActions.get(original)!==action||(mode==='created'?createdFile:backupFile)!==file||verifiedBackup!==verified)return fail('capability');
        },assertCurrent:()=>{action!.assertContext();assertBackupMetadataUnchanged(action!.metadata,native.metadata());action!.assertContext();}};
        if(fundingActions.has(original))return fail('busy');fundingActions.set(original,action);action.assertCurrent();
        // Fresh full unlocks with no session cache still need scoped LTC signer keys.
        await ensureSessionSecrets(original.wallet);action.assertCurrent();
        const refreshedPrior=await readLeaderPriorBackupCases(host);action.assertCurrent();
        if(canonicalJson(refreshedPrior)!==canonicalJson(prior))return fail('capability');
        if(mode!=='single'){priorHolder=await capturePriorSettledProofs(refreshedPrior,()=>original.settlementRelays??fail('capability'),action.assertContext,scope.signal,host);action.assertCurrent();}
        await refreshForFunding(original,metadata.capsuleDigest32,action);action.assertCurrent();
        const lease=await original.acquireLedger();original.assertStage('fund-lock',metadata.capsuleDigest32);lease.assertCurrent();
        if(lease.mode!=='ledger'||!action.continuity)return fail('storage');
        await bindLeaderFundingLease(action.continuity,lease);action.assertCurrent();
        native.assertFundingWindow();
        let operation:ReturnType<LtcSpendLease['reserveProtocolFunding']>|undefined;
        try{operation=lease.reserveProtocolFunding(native.takeFundingBinding() as never);}catch(error){
          const projection=qualification?projectInitialFundingReleaseRefusal(error):undefined;
          if(!projection)throw error;primaryCaught=true;primary=error;denial=projection;
        }
        if(!denial){result=await proceed(operation!);original.assertStage('fund-lock',metadata.capsuleDigest32);}
      }catch(error){primaryCaught=true;primary=error;}
      const cleanup:unknown[]=[];
      for(const retire of [()=>fundingActions.delete(original),()=>{if(action?.continuity)abandonLeaderFundingContinuity(action.continuity);},()=>priorHolder?.close(),()=>original.releaseLedger(),()=>original.endStage()])
        try{await retire();}catch(error){cleanup.push(error);}
      busy=false;
      if(cleanup.length){retirementFailed=true;throw new AggregateError([...(primaryCaught?[primary]:[]),...cleanup],'Initial funding check or retirement refused.');}
      if(denial)return denied(denial);if(primaryCaught)throw qualification?primary:refusal(primary);return result;
  };
  const withPriorProofs=async<T,>(ids:readonly string[],check:()=>void,signal:AbortSignal,work:(holder:Awaited<ReturnType<typeof capturePriorSettledProofs>>)=>Promise<T>):Promise<T>=>{
    const holder=await capturePriorSettledProofs(ids,()=>original.settlementRelays??fail('capability'),check,signal,host);let value:T|undefined,primary:unknown,failed=false;
    try{value=await work(holder);}catch(error){failed=true;primary=error;}
    try{await holder.close();}catch(cleanup){throw new AggregateError([...(failed?[primary]:[]),cleanup],'Prior settlement retirement refused');}
    if(failed)throw primary;return value as T;
  };
  const walletSignal=walletKeystore.captureSessionSignal(original.wallet);
  const onWalletLock=()=>{void closeOwned().catch(()=>{});};
  if(walletSignal.aborted)return fail('wallet');
  walletSignal.addEventListener('abort',onWalletLock,{once:true});
  cancelSignal?.addEventListener('abort',onWalletLock,{once:true});
  if(cancelSignal?.aborted)onWalletLock();
  const handle:OwnedSettlementHandle=Object.freeze({
    metadata:()=>{if(qualificationSpent)return fail('capability');current();return native.metadata();},
    canDiscoverWowDeposits:()=>{
      current();return privateWowDiscoveryAllowed(activePrivateBrowserCandidate(),ORDINARY_LEADER_BUILD_SURFACE,
        original.wallet.fingerprint,original.pair.utxo,original.pair.privacy,reverseLeaderOwners.settlements.has(handle));
    },
    clearWowDepositCandidates:()=>{discovered=undefined;},
    wowDepositCandidates:()=>{
      try{
        current();if(!handle.canDiscoverWowDeposits!()){discovered=undefined;return Object.freeze([]);}
        const binding=discoveryBinding(),ids=currentWowDepositCandidates(discovered,binding);
        if(discovered?.binding!==binding)discovered=undefined;return ids;
      }catch(error){discovered=undefined;throw error;}
    },
    discoverWowDeposits:()=>own(async()=>{
      discovered=undefined;
      if(!handle.canDiscoverWowDeposits!())return fail('capability');
      const binding=discoveryBinding(),before=current(),beforeRaw=JSON.parse(native.metadata()) as Record<string,unknown>;
      const preparation=bytesToHex(h32(beforeRaw.preparationDigest32)),checkpoint=bytesToHex(h32(beforeRaw.checkpointDigest32));
      const result=await run('discover-wow',cap=>native.discoverWowDeposits(cap));
      const after=current();
      const afterRaw=JSON.parse(native.metadata()) as Record<string,unknown>;
      if(!handle.canDiscoverWowDeposits!()||after.capsuleDigest32!==before.capsuleDigest32
        ||afterRaw.preparationDigest32!==preparation||afterRaw.checkpointDigest32!==checkpoint)return fail('storage');
      if(discoveryBinding()!==binding)return fail('storage');
      discovered=Object.freeze({binding,ids:wowDepositCandidates(JSON.parse(result),preparation)});return result;
    }),
    registerWowWatch:()=>own(()=>run('register-wow-watch',cap=>native.registerWowWatch(cap))),
    /** Both export routes use the same original-host capture and fresh action boundary. */
    exportReadyBackup:()=>own(async()=>{
      if(busy||closed)return fail('busy');if(!canFund)return fail('capability');busy=true;
      let single:LeaderReadyBackupExport|undefined,multi:LeaderReadyMultiBackupExport|undefined;
      try{
        const check=await backupStage('export-ready-backup',async(codec,source,text,prior,current,signal)=>{
          if(prior.length)await withPriorProofs(prior,current,signal,async owner=>{multi=await captureLeaderReadyMultiBackupExport(host,codec,source,text,owner.transfer());});
          else single=await captureLeaderReadyBackupExport(host,codec,source,text);
        });check();
        if(multi)return consumeLeaderReadyMultiBackupArchive(multi);if(single)return consumeLeaderReadyBackupArchive(single);return fail('storage');
      }finally{if(single)discardLeaderReadyBackupExport(single);if(multi)discardLeaderReadyMultiBackupExport(multi);busy=false;}
    }),
    prepareReadyBackupFile:()=>own(async()=>{
      if(busy||closed)return fail('busy');if(!canFund||backupFailed||retirementFailed||backupFile||createdFile)return fail('capability');busy=true;
      let single:LeaderReadyBackupExport|undefined,multi:LeaderReadyMultiBackupExport|undefined;
      try{
        const check=await backupStage('export-ready-backup',async(codec,source,text,prior,current,signal)=>{
          if(requestsCreatedArchiveFile())await withPriorProofs(prior,current,signal,async owner=>{
            createdFile=await prepareLeaderCreatedArchiveFile(host,codec,source,text,owner.transfer());
          });
          else if(prior.length)await withPriorProofs(prior,current,signal,async owner=>{multi=await captureLeaderReadyMultiBackupExport(host,codec,source,text,owner.transfer());});
          else single=await captureLeaderReadyBackupExport(host,codec,source,text);
        });check();
        const preserved=createdFile as PreservedFile|undefined;
        if(preserved){if(closed){await preserved.close();return fail('wallet');}original.checkOwner();return;}
        if(multi){backupFile=await prepareLeaderReadyMultiBackupFile(host,multi);backupMode='multi';}
        else if(single){backupFile=await prepareLeaderReadyBackupFile(host,single);backupMode='single';}else return fail('storage');
        if(closed){await closeLeaderReadyBackupFile(backupFile);return fail('wallet');}original.checkOwner();
      }catch(error){return await failBackupFile(error,'file');}
      finally{if(single)discardLeaderReadyBackupExport(single);if(multi)discardLeaderReadyMultiBackupExport(multi);busy=false;}
    }),
    saveReadyBackupFile:()=>fileAction(()=>createdFile?createdFile.save():saveLeaderReadyBackupFile(backupFile!)),
    reopenReadyBackupFile:()=>fileAction(()=>createdFile?createdFile.reopen():reopenLeaderReadyBackupFile(backupFile!)),
    verifyReadyBackupFile:()=>own(async()=>{
      if(busy||closed)return fail('busy');if(!canFund||(!backupFile&&!createdFile))return fail('capability');busy=true;
      try{let verified:LeaderReadyBackupVerifiedData|LeaderReadyMultiBackupVerifiedData|undefined;
        const check=await backupStage('verify-ready-backup',async(codec,source,text,prior,current,signal)=>{
          if(createdFile)await withPriorProofs(prior,current,signal,async owner=>{
            await verifyLeaderCreatedArchiveFile(host,createdFile!,codec,source,text,owner.transfer());
          });
          else if(backupMode==='multi'&&prior.length)await withPriorProofs(prior,current,signal,async owner=>{verified=await verifyLeaderReadyMultiBackupFile(host,backupFile!,codec,source,text,owner.transfer());});
          else if(backupMode==='single'&&!prior.length)verified=await verifyLeaderReadyBackupFile(host,backupFile!,codec,source,text);
          else return fail('capability');
        });check();if(createdFile)return;if(!verified)return fail('capability');verifiedBackup=verified;}
      catch(error){return await failBackupFile(error);}
      finally{busy=false;}
    }),
    createdColdChallenge:()=>{
      if(busy||closed||!createdFile||!canFund||verifiedBackup)return fail('capability');
      original.checkOwner();return leaderCreatedRecoveryRequest(host,createdFile);
    },
    acceptCreatedColdReadback:(tag:string)=>own(async()=>{
      if(busy||closed||!createdFile||!canFund||verifiedBackup)return fail('capability');busy=true;
      const file=createdFile;
      try{
        const codec=await walletKeystore.captureNativeSettlementBackupCodec(original.wallet);
        let proof:LeaderCreatedContinuityData;
        try{original.checkOwner();proof=claimLeaderCreatedContinuity(host,file,codec,tag);}
        finally{codec.close();}
        if(closed||createdFile!==file)return fail('capability');original.checkOwner();verifiedBackup=proof;backupMode='created';
      }finally{busy=false;}
    }),
    readyBackupFileView:()=>{
      if(closed)return Object.freeze({phase:'closed',platform:null});
      if(retirementFailed||backupFailed)return Object.freeze({phase:'failed',platform:null});
      if(!canFund)return Object.freeze({phase:'unavailable',platform:null});
      if(createdFile){
        const view=createdFile.view();
        return view.phase==='preserved'&&verifiedBackup&&backupMode==='created'?Object.freeze({...view,phase:'verified' as const}):view;
      }
      return backupFile?leaderReadyBackupFileView(backupFile):Object.freeze({phase:'not-prepared',platform:null});
    },

    observeWowDeposit:(transaction:string)=>{h32(transaction);return own(()=>run('observe-wow',async(cap,scope)=>{
      if(!handle.canDiscoverWowDeposits!())return native.admitObservedWowDeposit(cap,transaction);
      const before=native.metadata();
      return admitAfterPrivateDepositSourceHint({privacy:original.pair.privacy,transaction,signal:scope.signal,
        assertCurrent:()=>{scope.assertCurrent();if(native.metadata()!==before)return fail('storage');},
        trackTerminal:scope.trackTerminal,read:(asset,request,options)=>api.getPrivacyEvidence(asset,request,options)},
        ()=>native.admitObservedWowDeposit(cap,transaction));
    },transaction));},
    publishMsg4:(retry=false)=>own(()=>run('publish-msg4',cap=>native.publishCachedMsg4(cap,retry))),
    releaseMsg5:(retry=false)=>own(()=>run('release-msg5',cap=>native.releaseCachedMsg5(cap,retry))),
    prepareWowSweep:()=>own(()=>run('prepare-wow-sweep',cap=>native.observeClaimAndPrepareWowSweep(cap))),
    publishRecovery:(kind:'refund'|'refund-spend'|'wow-sweep',retry=false)=>{
      const action:Record<typeof kind,SettlementAction>={refund:'publish-refund','refund-spend':'publish-refund-spend','wow-sweep':'publish-wow-sweep'};
      return own(()=>run(action[kind],cap=>native.dispatchPreparedRecovery(cap,kind,retry),undefined,retry));
    },
    fundLock:()=>own(async()=>{
      if(original.makerPolicy&&!original.syntheticLeaderCreation){if(firstMakerCases.has(original))assertFirstMakerCase(original);else{
        const owner=ordinarySettlementOwners.get(handle)??reverseLeaderOwners.settlements.get(handle);if(!owner?.original||!owner.source.initial)return assertMakerInitialFundingAdmission();
        owner.source.check(true);await owner.refresh();if(owner.phase!=='ReservedUnsigned')return fail('capability');
        const funding=previewLeaderFunding(host),limits=owner.source.initial.limits;
        if(BigInt(funding.amountAtoms)>BigInt(limits.ltcPrincipalAtoms)||BigInt(funding.feeAtoms)>BigInt(limits.ltcFundingFeeAtoms))return fail('capability');
      }}
      return withInitialFunding(false,operation=>operation.signAndSubmit(plan=>{native.assertFundingWindow();return signSettlementFundingPlan(original.wallet,plan,leaderWallets.get(original)??fail('wallet'));}),()=>fail('capability'));
    }),
    retryFundingIntent:()=>own(async()=>{
      if(historicalRecipient)return fail('capability');
      if(busy||closed)return fail('busy');busy=true;let session:Session|undefined;
      try{
        const metadata=current(),identity=settlementFundingIdentity(host);foreground();
        session=await capture(Math.floor(original.wallet.sessionExpiresAtMs!==undefined?original.wallet.sessionExpiresAtMs/1000:clock()/1000+600),true,original.pair);
        activeSessions.add(session);if(closed||session.wallet!==original.wallet)return fail('wallet');
        await settlementConfirmation(session,'Retry saved funding transaction',
          'Rebroadcast only the previously signed transaction, with the same inputs, amount and fee. This cannot fund an unsigned reservation.',
          [['Funding transaction',identity.unsignedLockTxid],['Fund before',new Date(Number(metadata.fundingValidUntil)*1000).toISOString()],
            ['Monitored swap address',metadata.wowWatchAddress],['Backend',api.getBaseUrl()]]);
        await authorizeSwapSettlement(session.wallet,'Retry only the saved funding transaction.',session.foregroundEpoch.capture().signal);session.checkOwner();
        session.beginStage('fund-lock',metadata.capsuleDigest32);session.consumeStage('fund-lock',metadata.capsuleDigest32);
        await refreshForFunding(session,metadata.capsuleDigest32);
        const active=session,capability=createSettlementActionCapability(host,'fund-lock',metadata.capsuleDigest32,
          ()=>{foreground();active.assertStage('fund-lock',metadata.capsuleDigest32);},active.controller.signal);
        const grant=claimFixedSettlementAction(host,capability,'fund-lock',metadata.capsuleDigest32);
        const binding=await completeExactFundingRetry(host,grant,native.previewExactFundingRetry());active.assertStage('fund-lock',metadata.capsuleDigest32);
        const lease=await active.acquireLedger();active.assertStage('fund-lock',metadata.capsuleDigest32);lease.assertCurrent();
        native.previewExactFundingRetry();const operation=lease.reserveProtocolFundingRetry(binding);
        const result=await operation.submitExact();active.assertStage('fund-lock',metadata.capsuleDigest32);return result;
      }catch(error){throw refusal(error);}
      finally{try{await session?.releaseLedger();}finally{session?.endStage();session?.dispose();if(session)activeSessions.delete(session);busy=false;}}
    }),
    close:closeOwned,
  });
  if(canFund&&original.makerPolicy)fundingQualificationOwners.set(handle,{
    claim(){qualificationSpent=true;if(busy||closed||backupFailed||!backupFile||!verifiedBackup||leaderReadyBackupFileView(backupFile).phase!=='verified')return fail('capability');},
    run:configuration=>own(async()=>{
      if(!configuration.enabled||configuration.purpose!=='synthetic-ready-saved-file-continuity')return fail('capability');
      const selected=await import('@smirk/internal/native-swap-product-config');original.checkOwner();
      const source=await settlementBackupArtifact(original.pair);
      original.checkOwner();source.assertCurrent();
      if(typeof window==='undefined'||window.top!==window||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(window.location.origin)
        ||api.getBaseUrl()!==window.location.origin+'/api/v1')return fail('backend');
      if(!selected.configuration.enabled||canonicalJson(selected.configuration.metadata)!==canonicalJson(configuration.product)
        ||configuration.walletWasmDigest32!==source.value.walletWasmDigest32)return fail('artifact');
      h32(configuration.walletJavaScriptDigest32);source.assertCurrent();original.checkOwner();
      return withInitialFunding(true,()=>fail('capability'),projection=>projection);
    },true),close:closeOwned,
  });
  if(historicalRecipient)historicalRecipientObservers.set(handle,()=>own(async()=>{
    if(busy)return fail('busy');busy=true;let session:Session|undefined;
    try{
      current();foreground();
      session=await capture(Math.floor(original.wallet.sessionExpiresAtMs!==undefined?original.wallet.sessionExpiresAtMs/1000:clock()/1000+600),true,original.pair);
      activeSessions.add(session);if(closed||session.wallet!==original.wallet)return fail('wallet');
      const active=session,scope=active.foregroundEpoch.capture();
      const check=()=>{current();foreground();active.checkOwner();scope.assertCurrent();};
      const identity=await observeHistoricalLeaderSweep(historicalRecipient,native.metadata());check();
      const privacy=identity.asset??'wow';if(privacy!==active.pair.privacy)return fail('storage');
      const symbol=privacy.toUpperCase();
      await settlementConfirmation(active,`Check received ${symbol}`,
        `Ask the selected backend for this saved ${symbol} transaction and verify its recipient and amount locally. This does not sign or send a transaction.`,
        [['Swap',expected.session32],['Backend',api.getBaseUrl()]]);
      await authorizeSwapSettlement(active.wallet,`Read chain evidence for the saved ${symbol} payment. No transaction will be signed or sent.`,scope.signal);check();
      const unchanged=async()=>{check();const latest=await observeHistoricalLeaderSweep(historicalRecipient,native.metadata());check();
        if(canonicalJson(latest)!==canonicalJson(identity))return fail('storage');};
      await unchanged();
      const response=await api.getPrivacyEvidence(privacy,{transaction:identity.transaction32},{signal:scope.signal,timeoutMs:10000,maxResponseBytes:8*1024*1024,
        assertCurrent:check,trackTerminal:terminal=>active.trackTerminal(terminal)});
      await unchanged();
      if(response.error||!response.data)return Object.freeze({state:'unknown' as const,reason:'evidence-unavailable' as const});
      try{
        const receipt=verifyHistoricalNativePrivacyCredit(identity,response.data,active.wallet.keys[privacy]);check();await unchanged();
        return Object.freeze({state:'verified' as const,receipt});
      }catch(error){check();const cause=nativeWowCreditFailure(error);if(!cause)throw error;
        return cause==='credit-confirmation-floor'?Object.freeze({state:'waiting' as const,reason:'confirmations' as const,observedConfirmations:response.data.tip_height-response.data.inclusion_height+1,minimumConfirmations:NATIVE_WOW_RECIPIENT_CONFIRMATIONS}):Object.freeze({state:'unknown' as const,reason:'verification-refused' as const});}
    }finally{
      let failed=false;try{session?.dispose();}catch{failed=true;}try{await session?.drain();}catch{failed=true;}
      finally{if(session)activeSessions.delete(session);busy=false;}if(failed){retirementFailed=true;return fail('retirement');}
    }
  }));
  if(historicalRecipient){historicalLeaderClaimObservers.set(handle,()=>own(async()=>{if(busy)return fail('busy');current();foreground();return observeHistoricalLeaderClaim(historicalRecipient,native.metadata());}));historicalLeaderSweepObservers.set(handle,()=>{current();return observeHistoricalLeaderSweep(historicalRecipient,native.metadata());});historicalLeaderFundingObservers.set(handle,()=>{current();return observeHistoricalLeaderFunding(historicalRecipient,native.metadata());});}
  if(canFund&&firstMakerCases.has(original))firstMakerSettlements.set(handle,{session:original,check:()=>{
    if(qualificationSpent||original.settlementHost!==host)return fail('capability');
    firstMakerPublicOriginal(original);current();firstMakerPublicOriginal(original);
  }});
  return handle;
}
function signSettlementFundingPlan(wallet:UnlockedWallet,plan:LtcSpendPlan,ownership:LeaderOwnership):string {
  const asset=plan.asset??'ltc',network=utxoLedgerNetwork(asset),address=wallet.addresses[asset];
  const lock=plan.outputs[0];if(!lock||plan.outputs.length>2||plan.version!==2||plan.lockTime!==0)return fail('arguments');
  const scriptOf=(owner:string)=>bytesToHex(OutScript.encode(Address(network).decode(owner)));
  if(ownership.coins.length!==plan.inputs.length)return fail('arguments');
  const inputs=plan.inputs.map((input,index)=>{
    const coin=ownership.coins[index];
    if(!coin || coin.txid!==input.txid || coin.vout!==input.vout || String(coin.value)!==input.valueAtoms ||
        coin.ownerScript!==input.ownerScript || input.ownerScript!==scriptOf(coin.address) ||
        input.sequence!==0xfffffffd)return fail('arguments');
    return {txid:coin.txid,vout:coin.vout,value:coin.value,masterPath:coin.masterPath,ownerAddress:coin.address};
  });
  const change=plan.outputs[1],index=ownership.changeIndex;
  const changeAddress=index===undefined ? address : utxoAddressAt(asset,wallet.keys[asset].accountXpub!,1,index);
  if(ownership.changeAddress!==changeAddress||(!change && index!==undefined)||
      (change && change.script!==scriptOf(changeAddress)))return fail('arguments');
  const recipient=Address(network).encode(OutScript.decode(hexToBytes(lock.script)));
  return signUtxoSessionTransaction({wallet,asset,
    inputs,recipientAddress:recipient,recipientSat:Number(lock.valueAtoms),changeAddress,
    changeSat:change?Number(change.valueAtoms):0,feeSat:Number(plan.feeAtoms)});
}

const historicalSettlements=new WeakMap<object,{session:Session;host:NativeSettlementHost;descriptor:string;wallet32:string;root:Uint8Array}>();
/** Fresh root custody derives only the fixed settlement protector, never an authoring actor. */
export function claimHistoricalSettlement(capability:unknown) {
  const saved=capability&&typeof capability==='object'?historicalSettlements.get(capability):undefined;
  if(!saved)return fail('capability');historicalSettlements.delete(capability as object);
  foreground();saved.session.checkOwner();const root=new Uint8Array(saved.root);saved.root.fill(0);
  try{saved.session.checkOwner();return {host:saved.host,descriptor:saved.descriptor,walletScope32:saved.wallet32,root};}
  catch(error){root.fill(0);throw error;}
}
/** Discovery reads authenticated local IDs and does not enroll or contact a service. */
export async function listNativeSettlements():Promise<readonly string[]> {
  foreground();const wallet=walletKeystore.getUnlocked(),codec=await walletKeystore.captureSettlementCodec(wallet);
  const store=new SettlementStore(wallet,codec);
  try{return await store.list();}finally{await store.close();}
}
/** Explicit readonly discovery. Closing the store precedes exposure of public metadata. */
export async function listNativeSettlementSummaries(cancelSignal?:AbortSignal):Promise<SettlementRecoverySummaryResult> {
  foreground();
  if(cancelSignal!==undefined&&!(cancelSignal instanceof AbortSignal))return fail('arguments');
  if(cancelSignal?.aborted)return fail('canceled');
  let wallet:UnlockedWallet;
  try{wallet=walletKeystore.getUnlocked();}catch{return Object.freeze({state:'unknown',reason:'locked'});}
  let codec:Awaited<ReturnType<typeof walletKeystore.captureSettlementCodec>>|undefined;
  let result:SettlementRecoverySummaryResult;
  try{
    codec=await walletKeystore.captureSettlementCodec(wallet);
    if(cancelSignal?.aborted)return fail('canceled');
    const store=new SettlementStore(wallet,codec);let closing:Promise<void>|undefined;
    const close=()=>{
      if(closing)return closing;
      let resolve!:()=>void,reject!:(error:unknown)=>void;closing=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
      try{Promise.resolve(store.close()).then(resolve,reject);}catch(error){reject(error);}
      void closing.catch(()=>{});return closing;
    };
    const cancel=()=>{void close();};cancelSignal?.addEventListener('abort',cancel,{once:true});
    try{
      if(cancelSignal?.aborted){cancel();return fail('canceled');}
      result=await store.readRecoverySummaries();
    }finally{
      cancelSignal?.removeEventListener('abort',cancel);
      try{await close();}catch{return fail('retirement');}
    }
  }catch(error){
    if(error instanceof ProtocolOwnerRefusal&&error.cause==='retirement')throw error;
    if(cancelSignal?.aborted)return fail('canceled');
    try{if(walletKeystore.getUnlocked()!==wallet||codec?.signal.aborted)return Object.freeze({state:'unknown',reason:'locked'});}
    catch{return Object.freeze({state:'unknown',reason:'locked'});}
    // Diagnostics only: the refusal class and cause say why local records could not be listed. No record content.
    try{console.warn('[swap-owner] recovery summaries unavailable', error instanceof ProtocolOwnerRefusal ? error.cause : 'local storage read failed');}catch{/* diagnostics only */}
    return Object.freeze({state:'unknown',reason:'unavailable'});
  }
  if(cancelSignal?.aborted)return fail('canceled');foreground();
  try{codec.assertCurrent();if(walletKeystore.getUnlocked()!==wallet)return Object.freeze({state:'unknown',reason:'locked'});}
  catch{return Object.freeze({state:'unknown',reason:'locked'});}
  return result;
}
/** The historical handle resumes cached fixed effects; initial funding remains unavailable. */
export function openNativeSettlement(id:string,relayUrls:readonly string[],cancelSignal?:AbortSignal):Promise<OwnedSettlementHandle> {
  return openNativeSettlementOwned(id,relayUrls,cancelSignal,false);
}
/** Funded continuation only. The returned handle cannot create or rebroadcast funding. */
export function openNativeFundedSettlement(id:string,relayUrls:readonly string[],cancelSignal?:AbortSignal):Promise<OwnedSettlementHandle> {
  return openNativeSettlementOwned(id,relayUrls,cancelSignal,true);
}
/** The private Alice case keeps one genuine funded historical owner for normal
 * continuation and read-only claim/recipient observations. It cannot fund. */
export function openPrivateAliceP8FundedContinuation(id:string,relayUrls:readonly string[],pair:Readonly<NativeChainPair>,cancelSignal?:AbortSignal):Promise<OwnedSettlementHandle> {
  const pin=activePrivateBrowserCandidate();
  if(!pin||ORDINARY_LEADER_BUILD_SURFACE!=='browser'||isActionPopup()
    ||!((pair.utxo==='ltc'&&pair.privacy==='wow')||(pair.utxo==='btc'&&pair.privacy==='xmr'))
    ||pin.initial.source.algorithmId!==nativePairAlgorithm(pair,'reverse-settlement')||!readNativeReverseSourcePolicy(pair).historicalRequester)return fail('capability');
  const wallet=walletKeystore.getUnlocked();walletKeystore.assertUnlockedWallet(wallet);
  if(wallet.fingerprint!==pin.walletFingerprint)return fail('wallet');
  return openNativeSettlementOwned(id,relayUrls,cancelSignal,true,undefined,undefined,true);
}
/** Distinct synthetic custody, never an ordinary extension enrollment. */
async function captureSyntheticSettlementHistoricalSource(wallet:UnlockedWallet,id:string,relays:readonly string[]):Promise<LeaderPresentationSource>{
  const configuration=currentSyntheticHistoricalSettlementQualification();
  if(id!==configuration.historicalId32)return fail('capability');
  const signal=walletKeystore.captureSessionSignal(wallet),backend=backendScope(api),dialect=api.getWalletApiStyle();
  const source=await settlementBackupArtifact();
  const check=(funding:boolean)=>{
    if(funding)return fail('capability');
    walletKeystore.assertUnlockedWallet(wallet);
    if(signal.aborted||!backend.current()||api.getWalletApiStyle()!==dialect||dialect!=='namespaced'
      ||api.getBaseUrl()!==configuration.origin+'/api/v1'||currentSyntheticHistoricalSettlementQualification()!==configuration
      ||relays.length!==1||relays[0]!==configuration.origin.replace('http:','ws:')+'/relay')return fail('capability');
    foreground();source.assertCurrent();assertSyntheticHistoricalSettlementBinding(id,source.value);
  };
  check(false);return Object.freeze({initial:null,check});
}
/** A manager factory can capture this scope; callers never supply an opener or policy. */
export async function captureSyntheticSettlementHistoricalSession(wallet:UnlockedWallet):Promise<Readonly<{id:string;check():void}>>{
  const configuration=currentSyntheticHistoricalSettlementQualification();
  const source=await captureSyntheticSettlementHistoricalSource(wallet,configuration.historicalId32,Object.freeze([configuration.origin.replace('http:','ws:')+'/relay']));
  return Object.freeze({id:configuration.historicalId32,check:()=>source.check(false)});
}
async function openSyntheticSettlementQualification(id:string,relayUrls:readonly string[],cancelSignal:AbortSignal|undefined,funded:boolean):Promise<OwnedSettlementHandle>{
  if(cancelSignal!==undefined&&!(cancelSignal instanceof AbortSignal))return fail('arguments');
  if(cancelSignal?.aborted)return fail('canceled');
  currentSyntheticHistoricalSettlementQualification();h32(id);
  const wallet=walletKeystore.getUnlocked(),relays=settlementRelaySelection(relayUrls);
  const source=await captureSyntheticSettlementHistoricalSource(wallet,id,relays);
  return openNativeSettlementOwned(id,relays,cancelSignal,funded,undefined,source);
}
export function openSyntheticHistoricalSettlementQualification(id:string,relays:readonly string[],signal?:AbortSignal):Promise<OwnedSettlementHandle>{
  return openSyntheticSettlementQualification(id,relays,signal,false);
}
export function openSyntheticFundedSettlementQualification(id:string,relays:readonly string[],signal?:AbortSignal):Promise<OwnedSettlementHandle>{
  return openSyntheticSettlementQualification(id,relays,signal,true);
}
type OriginalInputInspection = Readonly<{
  unsignedLockTxid: string;
  unsignedLockWireSha256: string;
  originalInputSha256: string;
  assertCurrent(): void;
}>;
type OriginalInputInspectionResult = Readonly<{ originalInputMatched: true }>;

function selectedOriginalInputReceipt(): string | null { return selectedRetainedHistory()?.originalInputReceipt ?? null; }
export async function inspectPrivateOriginalLtcInput(relays:readonly string[],signal:AbortSignal):Promise<OriginalInputInspectionResult> {
  const selection=selectedRetainedHistory();
  const raw=selectedOriginalInputReceipt();
  if(!selection||raw===null)
    return fail('capability');
  if(!(signal instanceof AbortSignal)||signal.aborted)return fail('canceled');
  const observed=JSON.parse(raw);
  const pin=activePrivateBrowserCandidate();
  if(!pin||pin.evidenceSha256!==selection.evidenceSha256||
    ORDINARY_LEADER_BUILD_SURFACE!=='browser'||isActionPopup()||
    pin.initial.source.algorithmId!==nativePairAlgorithm(LEGACY_NATIVE_CHAIN_PAIR,'reverse-settlement'))
    return fail('capability');
  const wallet=walletKeystore.getUnlocked();
  const current=()=>{
    foreground();walletKeystore.assertUnlockedWallet(wallet);
    if(signal.aborted||walletKeystore.getUnlocked()!==wallet||wallet.fingerprint!==pin.walletFingerprint||
      activePrivateBrowserCandidate()!==pin)return fail('wallet');
  };
  current();
  const catalog=await listNativeSettlementSummaries(signal);current();
  if(catalog.state!=='ready')return fail('storage');
  const matches=catalog.summaries.filter(row=>row.unsignedLockTxid===observed.unsignedLockTxid);
  if(matches.length!==1||matches[0]!.id!==selection.unsignedCaseId||matches[0]!.phase!=='Ready'||
    matches[0]!.backendIdentity32!==settlementBackendIdentity(api.getBaseUrl(),api.getWalletApiStyle()))return fail('storage');
  return openNativeSettlementOwned(matches[0]!.id,relays,signal,false,undefined,undefined,false,
    Object.freeze({unsignedLockTxid:observed.unsignedLockTxid,unsignedLockWireSha256:observed.unsignedLockWireSha256,
      originalInputSha256:observed.originalInputSha256,assertCurrent:current}));
}
type RetainedHistorySelection = Readonly<{evidenceSha256:string; refundCaseId:string; unsignedCaseId:string; originalInputReceipt:string;createdPacket?:string;createdRecoveryOnly?:boolean;createdColdNetwork?:boolean;
  c8InputReceipt?:string;c8InputReceiptSha256?:string}>;
declare global {interface ImportMeta {readonly __SMIRK_PRIVATE_LTC_RETAINED_HISTORY__?: RetainedHistorySelection | null}}

const retainedHistorySelection=import.meta.__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__ ?? null;
const admittedRetainedHistory=(()=>{
  if(!retainedHistorySelection)return null;
  const {evidenceSha256,refundCaseId,unsignedCaseId,originalInputReceipt}=retainedHistorySelection;
  if(typeof originalInputReceipt!=='string'||originalInputReceipt.length>4096||
    bytesToHex(sha256(new TextEncoder().encode(originalInputReceipt)))!=='94a3737bf991b511d70b8e8d9ce3b92535ec99b22b24a26cc04b24d5ac0a6e5c')return null;
  const createdPacket=retainedHistorySelection.createdPacket;
  if(createdPacket!==undefined&&(typeof createdPacket!=='string'||createdPacket.length>4096||
    bytesToHex(sha256(new TextEncoder().encode(createdPacket)))!=='b83e6e17011458a493172b6c7abf79822e013984b185f1e72f17cd30b4e8ce81'))return null;
  const c8InputReceipt=retainedHistorySelection.c8InputReceipt,c8InputReceiptSha256=retainedHistorySelection.c8InputReceiptSha256;
  if((c8InputReceipt!==undefined||c8InputReceiptSha256!==undefined)&&(typeof c8InputReceipt!=='string'||c8InputReceipt.length>4096||
    bytesToHex(sha256(new TextEncoder().encode(c8InputReceipt)))!==c8InputReceiptSha256))return null;
  return Object.freeze({evidenceSha256,refundCaseId,unsignedCaseId,originalInputReceipt,...(createdPacket===undefined?{}:{createdPacket}),
    ...(c8InputReceipt===undefined?{}:{c8InputReceipt,c8InputReceiptSha256})});
})();
/** Only the dedicated historical build, with its live requester define absent. */
export function coldCreatedWalletCurrent(fingerprint:string):void {
  const row=retainedHistorySelection;
  const pin=row&&currentPrivateBrowserCandidatePin(row.evidenceSha256);
  if(!row||row.createdRecoveryOnly!==true||row.createdColdNetwork!==true||!admittedRetainedHistory?.createdPacket||!pin||activePrivateBrowserCandidate()!==null||
    pin.walletFingerprint!==fingerprint||pin.initial.source.algorithmId!=='BasicSwap/LTC-WOW/reverse-settlement/v1'||
    api.getBaseUrl()!=='https://api.smirk.cash/api/v1'||api.getWalletApiStyle()!=='namespaced')return fail('capability');
}
function selectedRetainedHistory(): RetainedHistorySelection | null { return admittedRetainedHistory; }
function retainedHistoryForCase(id:string,cold=false) {
  const selection = selectedRetainedHistory();
  if (!selection) return null;
  if (id !== selection.refundCaseId && id !== selection.unsignedCaseId && !selection.c8InputReceipt) return null;
  const wallet = walletKeystore.getUnlocked();
  const c8 = selection.c8InputReceipt ? selectedPrivateC8ReadyHistory(wallet.fingerprint) : null;
  if (selection.c8InputReceipt && !c8) return fail('capability');
  if (id !== selection.refundCaseId && id !== selection.unsignedCaseId && id !== c8?.c8CaseId) return null;
  if(cold)coldCreatedWalletCurrent(wallet.fingerprint);
  const selectedPin=()=>cold?currentPrivateBrowserCandidatePin(selection.evidenceSha256):activePrivateBrowserCandidate();
  const pin=selectedPin();
  if (!pin || selection.refundCaseId === selection.unsignedCaseId || pin.evidenceSha256 !== selection.evidenceSha256
    || ORDINARY_LEADER_BUILD_SURFACE !== 'browser' || isActionPopup()
    || pin.initial.source.algorithmId !== nativePairAlgorithm(LEGACY_NATIVE_CHAIN_PAIR,'reverse-settlement')) return fail('capability');
  const assertCurrent = () => {
    foreground();walletKeystore.assertUnlockedWallet(wallet);
    if(cold)coldCreatedWalletCurrent(wallet.fingerprint);
    if (selectedPin() !== pin || walletKeystore.getUnlocked() !== wallet || wallet.fingerprint !== pin.walletFingerprint)
      return fail('wallet');
  };
  assertCurrent();
  if (id === selection.refundCaseId) return Object.freeze({ selection: Object.freeze({disposition:'confirmed-refund' as const}), assertCurrent });
  const receipt = id === c8?.c8CaseId ? selection.c8InputReceipt : selectedOriginalInputReceipt();
  if (typeof receipt !== 'string') return fail('capability');
  return Object.freeze({ selection: Object.freeze({disposition:'retained-unsigned' as const,receipt}), assertCurrent });
}

const historicalProofHandles=new WeakMap<OwnedSettlementHandle,{native:NativeSettlement;host:NativeSettlementHost;recipient:NativeHistoricalRecipientBinding}>();
type RetainedHistoryOwner = Readonly<{native:NativeSettlement;host:NativeSettlementHost;close():Promise<void>}>;
function openNativeSettlementOwned(id:string,relayUrls:readonly string[],cancelSignal:AbortSignal,fundedRecipient:false,proofAccess:()=>void):Promise<RetainedHistoryOwner>;
function openNativeSettlementOwned(id:string,relayUrls:readonly string[],cancelSignal:AbortSignal|undefined,fundedRecipient:boolean,proofAccess?:()=>void,syntheticSource?:LeaderPresentationSource,privateAliceContinuation?:boolean):Promise<OwnedSettlementHandle>;
function openNativeSettlementOwned(id:string,relayUrls:readonly string[],cancelSignal:AbortSignal,fundedRecipient:false,proofAccess:undefined,syntheticSource:undefined,privateAliceContinuation:false,inspection:OriginalInputInspection):Promise<OriginalInputInspectionResult>;
async function openNativeSettlementOwned(id:string,relayUrls:readonly string[],cancelSignal:AbortSignal|undefined,fundedRecipient:boolean,proofAccess?:()=>void,syntheticSource?:LeaderPresentationSource,privateAliceContinuation=false,inspection?:OriginalInputInspection):Promise<OwnedSettlementHandle|OriginalInputInspectionResult|RetainedHistoryOwner> {
  if(cancelSignal!==undefined&&!(cancelSignal instanceof AbortSignal))return fail('arguments');
  if(cancelSignal?.aborted)return fail('canceled');
  if(syntheticSource)syntheticSource.check(false);
  else if(readNativeSwapRecoverySourcePolicy().historicalRecovery!=='available')return fail('capability');
  h32(id);const relays=settlementRelaySelection(relayUrls);
  const retainedOnly=!fundedRecipient&&proofAccess!==undefined;
  const privatePin=privateAliceContinuation?activePrivateBrowserCandidate():null;
  if(privateAliceContinuation&&(!privatePin||!fundedRecipient||proofAccess||syntheticSource||ORDINARY_LEADER_BUILD_SURFACE!=='browser'||isActionPopup()))return fail('capability');
  const wallet=walletKeystore.getUnlocked();
  if(privateAliceContinuation&&wallet.fingerprint!==privatePin!.walletFingerprint)return fail('wallet');
  // Consent owns a wallet lifetime before local recovery data or a chain provider is opened.
  let session=await capture(Math.floor(wallet.sessionExpiresAtMs!==undefined?wallet.sessionExpiresAtMs/1000:clock()/1000+600),false);
  let store:SettlementStore|undefined,host:NativeSettlementHost|undefined,capability:object|undefined,native:NativeSettlement|undefined,handle:OwnedSettlementHandle|undefined;
  let cancellationDrain:Promise<void>|undefined;
  const cancel=()=>{
    session.dispose();
    if(host)cancellationDrain=closeLeaderSettlement(host);
    else if(store)cancellationDrain=store.close();
    void cancellationDrain?.catch(()=>{});
  };
  const detach=()=>cancelSignal?.removeEventListener('abort',cancel);
  cancelSignal?.addEventListener('abort',cancel,{once:true});
  let retired:Promise<void>|undefined;
  const retire=()=>retired??=(async()=>{
    detach();session.dispose();
    const nativeDrain=handle?handle.close():(async()=>{if(native){try{await native.close();}finally{native.free();}}})();
    const results=await Promise.allSettled([nativeDrain,host?closeLeaderSettlement(host):store?.close(),cancellationDrain]);
    if(results.some(result=>result.status==='rejected'))return fail('retirement');
    if(inspection||retainedOnly)await session.drain();
  })();
  try{
    if(cancelSignal?.aborted){cancel();return fail('canceled');}
    foreground();session.checkOwner();
    if(proofAccess){if(retainedOnly&&!retainedHistoryForCase(id))return fail('capability');proofAccess();}
    else {await settlementConfirmation(session,inspection?'Inspect saved P2P swap':'Resume saved P2P swap',
      inspection?'Compare this unsigned Litecoin swap with the recorded input.':'Open encrypted recovery data for this swap. Each claim or refund requires a separate approval.',
      [['Saved swap',id],['Backend',api.getBaseUrl()],['Offer relays',relays.join(', ')]]);
      if(inspection)inspection.assertCurrent();
      else await authorizeSwapSettlement(wallet,'Open the saved P2P swap recovery data.',session.foregroundEpoch.capture().signal);}
    session.checkOwner();proofAccess?.();
    const codec=await walletKeystore.captureSettlementCodec(wallet);session.checkOwner();store=new SettlementStore(wallet,codec);
    const pair=await readHistoricalSettlementPair(wallet,store,id);session.checkOwner();
    if(privateAliceContinuation&&(!((pair.utxo==='ltc'&&pair.privacy==='wow')||(pair.utxo==='btc'&&pair.privacy==='xmr'))
      ||privatePin!.initial.source.algorithmId!==nativePairAlgorithm(pair,'reverse-settlement')||activePrivateBrowserCandidate()!==privatePin))return fail('capability');
    session.dispose();await session.drain();
    if(cancelSignal?.aborted||walletKeystore.getUnlocked()!==wallet)return fail('canceled');
    session=await capture(Math.floor(wallet.sessionExpiresAtMs!==undefined?wallet.sessionExpiresAtMs/1000:clock()/1000+600),true,pair);
    if(cancelSignal?.aborted){session.dispose();return fail('canceled');}session.checkOwner();
    const opening=syntheticSource?await openSyntheticHistoricalLeaderSettlement(wallet,store,id,relays):await openHistoricalLeaderSettlement(wallet,store,id,relays);host=opening.host;session.checkOwner();
    const seed=wallet.seed;if(!(seed instanceof Uint8Array)||seed.length!==64||bytesToHex(sha256(sha256(seed)))!==wallet.fingerprint)return fail('wallet');
    const scope=h32(opening.wallet32),root=hkdf(sha256,seed,scope,concatBytes(d('Smirk/native-wallet-root/v1'),scope),32);
    try{
      const wasm=await artifact();session.checkOwner();
      capability=Object.freeze({type:'historical-fixed-settlement'});
      historicalSettlements.set(capability,{session,host,descriptor:opening.descriptor,wallet32:opening.wallet32,root});
      native=await wasm.PlatformLeaderSettlement.open(capability);session.checkOwner();
    }finally{root.fill(0);if(capability)historicalSettlements.delete(capability);}
    if(inspection){
      inspection.assertCurrent();
      if(session.pair.id!==LEGACY_NATIVE_CHAIN_PAIR.id)return fail('capability');
      const phase=await readLeaderSettlementFundingPhase(host,native.metadata(),inspection);
      inspection.assertCurrent();session.checkOwner();
      if(phase.state!=='ReservedUnsigned'||phase.originalInputMatched!==true)return fail('storage');
      await retire();inspection.assertCurrent();
      return Object.freeze({originalInputMatched:true});
    }
    if (retainedOnly) {
      proofAccess!();session.checkOwner();
      // This private branch exposes proof and retirement only.
      return Object.freeze({native,host,close:retire});
    }
    proofAccess?.();const recipient=fundedRecipient?await bindHistoricalLeaderRecipient(host,native.metadata(),()=>({metadata:native!.metadata(),request:native!.ltcEvidenceRequest()}),()=>({metadata:native!.metadata(),identity:native!.retainedWowSweep()})):undefined;session.checkOwner();
    // The descriptor is authenticated by both the retained store and the native capsule opener above.
    const recovery=validateRecoveryDescriptor(validateSettlementDescriptor(opening.descriptor).recoveryDescriptorJson);
    if(nativePairFromDirection(JSON.parse(recovery.ownerDescriptorJson).direction).pair.id!==session.pair.id)return fail('storage');
    const historicalSource=syntheticSource??(recovery.schema===2?await captureReverseHistoricalSource(wallet,'requester',session.pair):undefined);session.checkOwner();
    if(privateAliceContinuation&&(!historicalSource||recovery.schema!==2||activePrivateBrowserCandidate()!==privatePin))return fail('capability');
    handle=ownedSettlement(native,host,session,false,cancelSignal,recipient,historicalSource);
    if(syntheticSource){
      historicalSettlementSources.set(handle,Object.freeze({reverse:false,source:syntheticSource}));
    }else if(historicalSource){
      if(!fundedRecipient||privateAliceContinuation)await registerLeaderSettlementIn(reverseLeaderOwners.settlements,handle,native,host,session,historicalSource,false);
      historicalSettlementSources.set(handle,Object.freeze({reverse:true,source:historicalSource}));
    }else if(!fundedRecipient){
      await registerOrdinarySettlement(handle,native,host,session,false);
      const registered=ordinarySettlementOwners.get(handle);if(registered)historicalSettlementSources.set(handle,Object.freeze({reverse:false,source:registered.source}));
    }
    if(proofAccess){proofAccess();if(!recipient)return fail('capability');historicalProofHandles.set(handle,{native,host,recipient});}
    if(cancelSignal?.aborted){await handle.close();return fail('canceled');}
    detach();session.dispose();return handle;
  }catch(error){
    await retire();
    throw refusal(error);
  }
}


// A timed-out retirement remains owned and blocks further prior-case observations.
const unknownPriorRetirements=new Set<Promise<unknown>>();let priorRetirementUnknown=false;
/** Private to an already approved backup or funding stage; no actor opens on page load. */
async function capturePriorSettledProofs(ids:readonly string[],relaySource:()=>readonly string[],check:()=>void,signal:AbortSignal,host?:NativeSettlementHost):Promise<{proofs:readonly NativePriorCaseProof[];transfer():readonly NativePriorCaseProof[];close():Promise<void>}> {
 if(priorRetirementUnknown)return fail('retirement');
 const retention=selectedRetainedHistory();
 if(retention&&(!ids.includes(retention.refundCaseId)||!ids.includes(retention.unsignedCaseId)))return fail('capability');
 if(retention?.c8InputReceipt){
   const c8=selectedPrivateC8ReadyHistory(walletKeystore.getUnlocked().fingerprint);
   if(!c8||ids.length!==3||!ids.includes(c8.c8CaseId))return fail('capability');
 }
 check();if(signal.aborted)return fail('canceled');const relays=settlementRelaySelection(relaySource());
 const current=()=>{check();if(signal.aborted)return fail('canceled');const live=settlementRelaySelection(relaySource());if(live.length!==relays.length||live.some((url,index)=>url!==relays[index]))return fail('capability');check();if(signal.aborted)return fail('canceled');};current();
 const handles:Readonly<{close():Promise<void>}>[]=[],proofs:NativePriorCaseProof[]=[];let transferred=false,closed=false;
 const close=async()=>{if(closed)return;closed=true;const errors:unknown[]=[];
  if(!transferred)for(const proof of proofs)try{closeNativeSettledSourceProof(proof);}catch(error){errors.push(error);}
  const pending=Promise.allSettled(handles.map(handle=>Promise.resolve().then(()=>handle.close())));unknownPriorRetirements.add(pending);
  void pending.then(()=>unknownPriorRetirements.delete(pending),()=>unknownPriorRetirements.delete(pending));
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{const results=await Promise.race([pending,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('Prior settlement retirement unknown')),10_000);})]);
    for(const result of results)if(result.status==='rejected')errors.push(result.reason);
  }catch(error){priorRetirementUnknown=true;errors.push(error);}finally{if(timer!==undefined)clearTimeout(timer);}
  if(errors.length){priorRetirementUnknown=true;throw new AggregateError(errors,'Prior settlement retirement refused');}};
 try{
  for (const id of ids) {
   current();
   if(id.startsWith('pending:')||id.startsWith('prepared:')){
    if(!host||retention)return fail('capability');
    proofs.push(await captureLeaderPendingBackupProof(host,id.startsWith('pending:')?id.slice(8):id,{signal,assertCurrent:current}));
    current();continue;
   }
   const history=retainedHistoryForCase(id);
   const assertCurrent=()=>{current();history?.assertCurrent();};
   if (history) {
    const retained=await openNativeSettlementOwned(id,relays,signal,false,assertCurrent);handles.push(retained);assertCurrent();
    proofs.push(await observeNativeRetainedHistory(retained.host,retained.native,history.selection,{signal,assertCurrent}));
   } else {
    const handle=await openNativeSettlementOwned(id,relays,signal,true,assertCurrent);handles.push(handle);assertCurrent();
    const saved=historicalProofHandles.get(handle);if(!saved)return fail('capability');
    proofs.push(await observeHistoricalSettledSources(saved.recipient,saved.host,saved.native,{signal,assertCurrent}));
   }
   assertCurrent();
  }
  return Object.freeze({proofs:Object.freeze(proofs),transfer(){if(transferred||closed)return fail('capability');current();transferred=true;return proofs;},close});
 }catch(error){try{await close();}catch(cleanup){throw new AggregateError([error,cleanup],'Prior settlement observation or retirement failed.');}throw error;}
}

export interface PrivateRetainedHistoryResult {
  readonly schema:1;
  readonly kind:'private-ltc-retained-history-preflight'|'private-ltc-created-history-observation';
  readonly createdCheckpointObserved?:true;
  readonly rows:readonly Readonly<NativeRetainedHistoryRow>[];
  readonly resourcesRetired:true;
  readonly financialAuthority:false;
}

export function privateRetainedHistoryPreflightAvailable():boolean {
  const selection=selectedRetainedHistory();
  if(!selection)return false;
  try{return !!retainedHistoryForCase(selection.refundCaseId)&&!!retainedHistoryForCase(selection.unsignedCaseId);}
  catch{return false;}
}

/** Explicit Alice-only inspection. The output contains no native proof handle or profile data. */
export async function inspectPrivateRetainedHistory(relays:readonly string[],signal:AbortSignal):Promise<PrivateRetainedHistoryResult> {
  const selection=selectedRetainedHistory();
  if(!selection)return fail('capability');
  if(!(signal instanceof AbortSignal)||signal.aborted)return fail('canceled');
  const refund=retainedHistoryForCase(selection.refundCaseId),unsigned=retainedHistoryForCase(selection.unsignedCaseId);
  if(!refund||refund.selection.disposition!=='confirmed-refund'||!unsigned||unsigned.selection.disposition!=='retained-unsigned')
    return fail('capability');
  const wallet=walletKeystore.getUnlocked(),backend=settlementBackendIdentity(api.getBaseUrl(),api.getWalletApiStyle());
  const c8=selection.c8InputReceipt?selectedPrivateC8ReadyHistory(wallet.fingerprint):null;
  const c8Owner=c8?retainedHistoryForCase(c8.c8CaseId):null;
  if(selection.c8InputReceipt&&c8Owner?.selection.disposition!=='retained-unsigned')return fail('capability');
  const backendGeneration=api.getBackendGeneration(),ids=Object.freeze([selection.refundCaseId,selection.unsignedCaseId,
    ...(c8?[c8.c8CaseId]:[])]);
  const current=()=>{
    if(signal.aborted)return fail('canceled');
    refund.assertCurrent();unsigned.assertCurrent();c8Owner?.assertCurrent();
    if(walletKeystore.getUnlocked()!==wallet||api.getBackendGeneration()!==backendGeneration
      ||settlementBackendIdentity(api.getBaseUrl(),api.getWalletApiStyle())!==backend)return fail('backend');
  };
  current();
  const catalog=await listNativeSettlementSummaries(signal);current();
  if(catalog.state!=='ready'||ids.some(id=>catalog.summaries.filter(row=>row.id===id&&row.phase==='Ready'&&row.backendIdentity32===backend).length!==1))
    return fail('storage');

  const holder=await capturePriorSettledProofs(ids,()=>relays,current,signal);
  let result:readonly Readonly<NativeRetainedHistoryRow>[]|undefined,primary:unknown,failed=false;
  try {
    current();
    result=await inspectNativeRetainedHistoryHolds(wallet,holder.proofs,{signal,assertCurrent:current,...(selection.createdPacket===undefined?{}:{createdPacket:selection.createdPacket})});current();
  } catch(error) {failed=true;primary=error;}
  try {await holder.close();}
  catch(error){throw new AggregateError([...(failed?[primary]:[]),error],'Private history preflight retirement refused');}
  if(failed)throw primary;
  current();
  if(!result||result.length!==ids.length||result[0]?.caseId!==ids[0]||result[0]?.disposition!=='confirmed-refund'
    ||result[1]?.caseId!==ids[1]||result[1]?.disposition!=='retained-unsigned'
    ||(c8&&(result[2]?.caseId!==c8.c8CaseId||result[2]?.disposition!=='retained-unsigned')))return fail('storage');
  if(selection.createdPacket!==undefined)return Object.freeze({schema:1,kind:'private-ltc-created-history-observation',createdCheckpointObserved:true,
    rows:result,resourcesRetired:true,financialAuthority:false});
  return Object.freeze({schema:1,kind:'private-ltc-retained-history-preflight',rows:result,resourcesRetired:true,financialAuthority:false});
}

// Closed native constants only. Arbitrary messages, stacks and input payloads never escape.
const followerNativeCauses=new Set<string>([
  // Fixed reverse native diagnostics, never a caller-provided message.
  "reverse MSG3 linked owner differs","reverse MSG4 lifetime differs","reverse MSG5 lifetime differs",
  "reverse accept inspection kind differs","reverse accept inspection phase or bounds differ","reverse accept phase or bounds differ",
  "reverse connection delivery admission differs","reverse connection delivery reservation missing",
  "reverse connection delivery readback differs","reverse connection delivery owner changed",
  "reverse connection missing","reverse descriptor bounds refused","reverse descriptor canonical encoding differs",
  "reverse descriptor encoding refused","reverse descriptor namespace differs","reverse descriptor role or identity differs",
  "reverse descriptor schema refused","reverse discovery clock refused","reverse follower destination shape",
  "reverse follower intent expired","reverse follower intent terms differ","reverse follower key invalid",
  "reverse follower messaging expired","reverse follower messaging poisoned","reverse follower messaging roles differ",
  "reverse follower origin refused","reverse follower original record differs","reverse follower owner context differs",
  "reverse follower proof frame phase or bounds differ","reverse follower proof payload differs","reverse follower refund envelope time differs",
  "reverse follower requires authenticated intent","reverse follower requires linked leader accept","reverse follower sibling refused",
  "reverse follower view share refused","reverse frame projection","reverse graph refused",
  "reverse initial owner generation differs","reverse initial policy identity refused","reverse initial policy lifetime differs",
  "reverse initial policy owner differs","reverse intent already consumed","reverse intent already retained",
  "reverse intent clock differs","reverse intent clock overflow","reverse intent exact readback differs",
  "reverse intent inspection bounds or phase differ","reverse intent phase or bounds differ","reverse intent readback missing",
  "reverse intent retained frame unavailable","reverse intent validity is too short","reverse leader custody",
  "reverse leader finish clock differs","reverse leader graph owner differs","reverse leader handoff expired",
  "reverse leader live session differs","reverse leader messaging key invalid","reverse leader origin already consumed or missing",
  "reverse leader origin refused","reverse leader preparation binding differs","reverse leader preparation claim",
  "reverse leader preparation schema","reverse leader projection","reverse leader proof parent differs",
  "reverse leader proof payload differs","reverse leader proof time differs","reverse leader requires authenticated intent accept",
  "reverse leader route key invalid","reverse leader sibling refused","reverse leader template differs",
  "reverse maker busy or closed","reverse maker cannot adopt a peer offer","reverse maker capability refused",
  "reverse maker destination encoding","reverse maker destination missing","reverse maker discovery recipient differs",
  "reverse maker follower approval required","reverse maker inspection active","reverse maker offer already attempted",
  "reverse maker offer phase differs","reverse maker offer required","reverse maker operation cancelled",
  "reverse maker original offer missing","reverse maker original policy consumed","reverse maker responder phase differs",
  "reverse maker responder required","reverse maker root retired","reverse maker schema",
  "reverse messaging key invalid","reverse offer approval bounds refused","reverse offer peer key",
  "reverse original binding required","reverse original claim bounds refused","reverse original claim identity differs",
  "reverse original claim schema refused","reverse original initial policy required","reverse original offer bounds or encoding",
  "reverse original offer bytes differ","reverse original offer differs","reverse original offer digest missing",
  "reverse original offer economics differ","reverse original offer encoding","reverse original offer missing",
  "reverse original owner binding differs","reverse own intent missing","reverse owned ACK missing",
  "reverse owned offer missing","reverse owner backend identity missing","reverse peer key invalid",
  "reverse proof envelope time differs","reverse proof split shape","reverse protocol handoff session differs",
  "reverse protocol protector role differs","reverse recovery ACK missing","reverse recovery authenticated owner differs",
  "reverse recovery checkpoint changed","reverse recovery checkpoint missing","reverse recovery offer missing",
  "reverse recovery original messaging differs","reverse recovery owner bytes differ","reverse recovery owner canonical bytes differ",
  "reverse recovery owner encoding","reverse requester ACK required","reverse requester approval codec differs",
  "reverse requester busy or closed","reverse requester cannot adopt follower destination","reverse requester capability refused",
  "reverse requester checkpoint uncertain","reverse requester claim encoding","reverse requester cleanup",
  "reverse requester connect already attempted","reverse requester connect phase","reverse requester connect required",
  "reverse requester connection missing","reverse requester custody","reverse requester inspection active",
  "reverse requester intent required","reverse requester key length","reverse requester leader approval required",
  "reverse requester live owner changed","reverse requester operation cancelled","reverse requester original admission expired",
  "reverse requester original policy consumed","reverse requester phase","reverse requester pin differs",
  "reverse requester requires intent accept","reverse requester retained route changed","reverse requester root retired",
  "reverse requester root transfer identity","reverse requester root transfer shared","reverse requester schema",
  "reverse responder cannot create requester connection","reverse responder checkpoint changed","reverse responder checkpoint missing",
  "reverse responder origin required","reverse responder pin associations differ","reverse route key invalid",
  "reverse template refused",
  'initial active follower identity differs','initial active follower policy differs',
  'initial active follower clock overflow','initial active follower cutoff is not later',
  "ACK does not match pending route","ACK does not match stored request","ACK parties or lifetime differ from request","Accept differs from canonical refund graph",
  "B2 committed key differs","B2 domain or protocol invalid","B2 length invalid","B2 message",
  "B2 missing message","B2 missing recipient","CSV delay has disabled, reserved, or zero bits","CSV seconds exceed BIP68 range",
  "CSV seconds overflow","DLEAG secret production is unavailable","DLEAG verification failed","Edwards point invalid",
  "MSG3 Bid length","MSG3 DER invalid","MSG3 DER noncanonical","MSG3 adaptor length",
  "MSG3 bound or kind","MSG3 clock regressed or expired","MSG3 length overflow","MSG3 missing Bid",
  "MSG3 noncanonical encoding","MSG3 noncanonical length","MSG3 plain signature shape","MSG3 retained leader route or Bid differs",
  "MSG3 trailing fields","MSG3 truncated field","MSG3 truncated length","MSG3 unique canonical fields required",
  "MSG4 Bid length","MSG4 bound or kind","MSG4 claim invalid","MSG4 claim noncanonical or witnessed",
  "MSG4 compact high S","MSG4 compact invalid","MSG4 field bound","MSG4 length overflow",
  "MSG4 noncanonical encoding","MSG4 noncanonical length","MSG4 overflow","MSG4 trailing fields",
  "MSG4 truncated field","MSG4 truncated length","MSG4 unique fields required","MSG5 Bid length",
  "MSG5 Started session differs","MSG5 canonical encoding","MSG5 canonical fixed encoding","MSG5 fixed field bounds",
  "OtVES verification failed","SMSG authentication failed","SMSG expiration overflow","SMSG work budget exhausted",
  "SMSG work is incomplete","accepted proof expired","accepted refund role key or context differs","adaptor secret production is unavailable",
  "announced route key did not sign the event","bound leader messaging expired or differs","checked follower route expired","checked follower route transcript differs",
  "checked request binding missing","checked request differs from authenticated offer","checked request readback differs","checked responder transcript differs",
  "ciphertext length overflow","claim fee overflow","claim share outside Ed25519 domain","clock overflow",
  "compact plain nonce bundle refused","completed scalar invalid","completed signature verification failed","connection length overflow",
  "connection message expired","connection serialization failed","custody share range refused","custody workspace allocation failed",
  "duplicate expiration tag","duplicate field","duplicate negotiation field","duplicate swap lock output",
  "effect already has a different reported receipt","effect journal aggregate byte limit exceeded","effect journal aggregate length overflow","effect journal already exists",
  "effect journal checkpoint is missing","effect journal entry limit reached","effect slot already has different kind or bytes","effect slot is missing",
  "event exceeds size limit","event expired","event identifier mismatch","event serialization failed",
  "event signature verification failed","event signing failed","event timestamp is in the future","expected offer",
  "expected offer revocation","extracted share does not match recipient","fee arithmetic overflow","fee exceeds output value",
  "fee leaves dust or zero output","fee rate outside graph bounds","field is not an integer","field is not bytes",
  "field length overflow","fixed MSG4 fixture expired","fixed MSG4 fixture time differs","fixed original Bid differs",
  "fixed release owner unavailable","fixture handshake CAS","follower ACK bounds","follower ACK expired",
  "follower Bid or Split required","follower active stage missing","follower assembly missing","follower busy",
  "follower busy or closed","follower candidate bounds or phase differ","follower candidate differs from the approved offer","follower candidate digest refused",
  "follower claim bounds refused","follower claim identity refused","follower claim operation refused","follower claim schema refused",
  "follower connection already committed","follower connection expired","follower connection missing","follower connection readback differs",
  "follower connection work exhausted","follower deadline expired","follower delivery reservation missing","follower descriptor encoding refused",
  "follower destination encoding refused","follower destination refused","follower discovery clock refused","follower fee policy refused",
  "follower field refused","follower frame bounds","follower frame projection refused","follower frame type",
  "follower integer encoding refused","follower integer overflow","follower integer refused","follower intent already consumed",
  "follower intent consumed","follower message bounds or phase differ","follower message deadline overflow","follower messaging role alias",
  "follower object refused","follower offer bounds","follower offer encoding refused","follower offer missing",
  "follower offer projection deadline","follower offer projection expired","follower offer projection refused","follower operation cancelled",
  "follower operation terminal","follower original association differs","follower original clock differs","follower original custody differs",
  "follower original offer differs","follower original offer missing","follower owner capability refused","follower owner revoked",
  "follower owner schema","follower parent already retained","follower parent missing","follower peer key refused",
  "follower phase refused","follower projection deadline refused","follower projection encoding refused","follower projection expired",
  "follower public encoding refused","follower readback differs","follower request missing","follower requires a leader Accept",
  "follower root transfer bounds","follower root transfer identity","follower root transfer refused","follower schema bounds",
  "follower schema refused","follower session clock regressed","follower split count","follower split routing differs",
  "follower split sequence differs","follower split size differs","follower split type","follower stage already active",
  "follower stage binding differs","follower stage capability refused","follower stage clock overflow","follower stage differs or expired",
  "follower stage receipt refused","follower stage schema","follower stage scope refused","follower storage conflict",
  "follower storage lease lost","follower storage not submitted","follower storage outcome unknown","follower storage terminal abort",
  "follower stored messaging key refused","follower text bounds","follower text refused","graph signature hash construction failed",
  "inconsistent outbox session","inconsistent target height","initial trade owner differs","invalid DLEAG Ed public key length",
  "invalid DLEAG proof length","invalid DLEAG secp public key length","invalid ECDSA signature","invalid Litecoin HRP",
  "invalid MAC key","invalid OtVES ciphertext length","invalid OtVES encryption public key length","invalid OtVES message length",
  "invalid OtVES signing public key length","invalid SMSG lifetime","invalid boolean","invalid cache capacity",
  "invalid ciphertext length","invalid ciphertext padding","invalid compressed recoverable signature","invalid connection data",
  "invalid connection request type or key echo","invalid encryption parameters","invalid ephemeral key","invalid event JSON",
  "invalid event base64","invalid event key","invalid event signature","invalid field UTF-8",
  "invalid follower public key","invalid hex length or encoding","invalid leader public key","invalid local route key",
  "invalid messaging address","invalid messaging signing key","invalid negotiated signing public key","invalid offer amounts",
  "invalid offer lifetime or lock declaration","invalid or expired follower session context","invalid outgoing event encoding","invalid recovery identifier",
  "invalid refund DER signature","invalid refund signing key","invalid revocation lifetime","invalid revocation signing key",
  "invalid revoked offer identifier","invalid route signing key","invalid sender key","invalid session messaging key",
  "invalid session route signer","invalid stored messaging key","invalid stored peer identity","invalid stored route key",
  "invalid supplied lock encoding","invalid work batch size","invalid work key","leader live context differs",
  "leader owner admission differs","leader peer bounds","leader reserved timestamp differs","lock spend B2 context",
  "lock spend B2 length","lock spend B2 missing","lock spend original KAL differs","lock spend plain nonce bundle",
  "lock target address encoding failed","lock target address outside encoding bounds","lock target requires P2WSH script","message expiration overflow",
  "message network declaration too long","messaging and route keys must be distinct","messaging capability","messaging entropy did not produce a valid scalar",
  "messaging entropy unavailable","messaging frame bounds","messaging frame encoding","messaging frame expiry",
  "messaging peer bounds","messaging phase","messaging recipient","missing BasicSwap broadcast tag",
  "missing message kind","missing negotiation kind","missing or invalid expiration","negotiated CSV delays use different modes",
  "negotiated message cannot be a proof parent","negotiated proof parent differs from assembly","negotiation assembled proof length differs","negotiation bid deadline overflow",
  "negotiation byte field is empty or exceeds limit","negotiation clock overflow","negotiation direction or message link differs","negotiation field length overflow",
  "negotiation fixed field has wrong length","negotiation initial deadline overflow","negotiation initial terms expired","negotiation kind cannot be a proof parent",
  "negotiation network is not UTF-8","negotiation payload exceeds limit","negotiation proof assembly clock regressed","negotiation proof assembly expired",
  "negotiation proof assembly is incomplete","negotiation proof expects a split","negotiation proof parent expired","negotiation proof prefix has wrong length",
  "negotiation split equivocation","negotiation split sequence is outside profile","negotiation split subtype or chunk length differs","negotiation varint overflow",
  "negotiation view share has wrong length","noncanonical negotiated signing public key","noncanonical supplied lock encoding","noncanonical varint",
  "nonce inverse invalid","nonce sampling exhausted","nonce sign collision","nonminimal negotiation varint",
  "observation clock moved backwards","observed inverse invalid","offer cache is full","offer expiration overflow",
  "offer expired","ordinary follower Bid required","ordinary maker approval required","ordinary native follower approval required",
  "ordinary stock follower offer required","original follower offer differs","original follower owner differs","outbox already exists",
  "outbox checkpoint cannot be read","outbox checkpoint changed; reload required","outbox checkpoint exceeds size limit","outbox checkpoint is missing",
  "outbox checkpoint read failed","outbox checkpoint rename failed","outbox checkpoint sync failed","outbox checkpoint write failed",
  "outbox clock moved backwards","outbox directory cannot be resolved","outbox directory is unavailable","outbox directory sync failed",
  "outbox file metadata is unavailable","outbox is already open or locking is unavailable","outbox lock cannot be opened","outbox pending file cannot be opened",
  "outbox requires a private mode-0700 directory","outbox session is missing","outbox session limit exceeded","outbox session limit reached",
  "outbox write failed; reload required","outgoing connection binding is missing","outgoing connection is not currently valid","outgoing event exceeds size limit",
  "outgoing message expired or future-dated","owned ACK associations differ","owned ACK expired","owned ACK missing",
  "owned SMSG identity differs","owned checkpoint missing","owned discovery key invalid","owned discovery length",
  "owned event canonical identity differs","owned event content invalid","owned event decoding failed","owned event expiration differs",
  "owned event signature invalid","owned event signature refused","owned messaging route alias","owned offer TTL overflow",
  "owned offer approval bounds refused","owned offer approval changed or already used","owned offer authoring poisoned","owned offer cannot use legacy outbox authoring",
  "owned offer checkpoint already exists","owned offer checkpoint changed","owned offer creation context differs","owned offer entropy unavailable",
  "owned offer exact readback differs","owned offer exceeds approval deadline","owned offer expired","owned offer key roles differ",
  "owned offer lifetime overflow","owned offer live authority changed","owned offer missing","owned offer readback missing",
  "owned offer record bounds differ","owned offer scalar draw exhausted","owned offer state required","owned offer stored key invalid",
  "owned request does not match offer","owned request sender invalid","owned responder request differs","owned responder route alias",
  "owned route key invalid","owned state scope or lifetime differs","owned taker key invalid","owned taker length",
  "owner claim bounds refused","owner claim identity refused","owner claim schema refused","owner create unavailable",
  "owner deadline differs","owner descriptor binding refused","owner descriptor bounds refused","owner descriptor encoding refused",
  "owner descriptor missing","owner descriptor schema refused","owner descriptor scope refused","owner entropy unavailable",
  "owner identity encoding refused","owner import already consumed","owner integer encoding refused","owner integer overflow",
  "owner live context differs","owner live context refused","owner observation differs","owner observation identity differs",
  "owner operation refused","owner proposal missing","owner revoked","payload exceeds size limit",
  "payload length mismatch","payload length overflow","point identity","point invalid",
  "point length invalid","point noncanonical","prebid admission differs","private MSG4 expired",
  "private MSG4 time differs","private MSG5 expired","private MSG5 time differs","protocol connection is pinned",
  "protocol connection keys cannot be exported","protocol messaging identity changed","protocol messaging pin expired or changed","protocol outbox checkpoint missing",
  "protocol outbox readback differs","protocol outbox state differs","protocol pin transcript differs","public transcript shape invalid",
  "publication envelope lifetime differs from offer","recipient established share differs","recipient inverse invalid","recovery completion recipient differs",
  "recovery journal cannot author new intents","recovery recipient shape","recovery share canonical","recovery share shape",
  "recovery signer shape","refund B2 role or purpose differs","refund admission requires Accept or subtype-2 Split","refund authenticated proof expired",
  "refund bundle nonce sign collision","refund committed parent binding differs","refund envelope time differs","refund exact graph differs",
  "refund leader signature invalid","refund original KAF differs","refund plain signature failed","refund plain signature invalid",
  "refund requires Accept","refund signature is noncanonical or high S","refund signature requires SIGHASH_ALL","refund signature verification failed",
  "refund signing attempt already consumed","refund signing clock regressed or expired","refund signing failed","relay receipt precedes delivery reservation",
  "reported height outside ending tip","reported receipt effect identity differs","request does not match active route","request does not match live offer",
  "request recipient or lifetime differs from offer","request sender length","reserved protocol timestamp differs","responder checkpoint changed",
  "responder checkpoint missing","responder owner poisoned","responder pin associations differ","retained leader statement context",
  "revocation cache is full","revocation expiration overflow","revocation expired","revocation maker or lifetime differs from offer",
  "revocation signer differs from sender","rho zero","role public keys must differ","route signing key changed during preparation",
  "scalar length invalid","scalar noncanonical","scalar zero","secp point invalid",
  "secp point noncanonical","sender key hash mismatch","sender signature recovery failed","session derivation failed",
  "session entropy must not be zero","session keys differ from prepared connection","session signing key derivation exhausted","signature DER invalid",
  "signature requires SIGHASH_ALL","signature rho or encoding differs","signature signer invalid","stale route key replacement",
  "statement Accept differs from validated graph","statement authenticated graph keys differ","statement authenticated proof expired","statement clock outside admitted session",
  "statement deadline overflow","statement follower destination must be hash160","statement follower parent differs","statement graph length overflow",
  "statement initial negotiation direction differs","statement leader key invalid","statement refund signature invalid","statement refund signature noncanonical",
  "statement refund signature requires SIGHASH_ALL","statement refund signature verification failed","statement requires authenticated Accept","statement requires protocol seven",
  "stock ciphertext length invalid","stock discovery context refused","stock forbidden point","stock message reduces to zero",
  "stock public equation failed","stored lock spend nonce points differ","stored messaging key invalid","stored peer key invalid",
  "stored refund B2 associations differ","stored refund role or deadline differs","stored route key invalid","supplied lock has null or duplicate input",
  "supplied lock input or output count outside bounds","supplied lock output sum overflow","supplied lock outputs exceed Litecoin range","supplied lock requires empty input scriptSig",
  "supplied lock requires version 2 and zero locktime","supplied lock transaction exceeds size bound","swap amount outside Litecoin range or dust bound","swap lock output amount mismatch",
  "swap lock output missing","swap output index overflow","trade stage already active","trade stage differs",
  "trade stage refused","transaction size overflow","truncated SMSG header","truncated field",
  "truncated negotiation field","truncated negotiation varint","truncated varint","two scriptless assets are unsupported",
  "unconfirmed history height is positive","unconfirmed output height must be zero","unexpected offer proof data","unsupported SMSG version or flags",
  "unsupported connection network","unsupported event kind","unsupported message kind","unsupported message kind or field",
  "unsupported negotiation kind","unsupported negotiation kind or field","unsupported offer pair","unsupported offer protocol",
  "unsupported or truncated SMSG payload format","unsupported outgoing connection size or lifetime","unsupported outgoing offer declaration","varint overflow",
  "vault checkpoint exceeds bound","vault checkpoint missing","vault checkpoint operation invalid","vault checkpoint public key differs",
  "vault checkpoint role key invalid","vault checkpoint session invalid","vault checkpoint version unsupported","vault committed checkpoint missing",
  "vault committed checkpoint readback differs","vault committed identity differs","vault create requires absent checkpoint","vault handle poisoned; observation only",
  "vault key entropy unavailable","vault key generation exhausted","vault messaging key invalid","vault messaging key noncanonical",
  "vault operation clock invalid","vault operation slots exceed role matrix","vault retained revision changed","vault revision overflow",
  "vault route invalid","vault session expired","vault session identity invalid","vault writer fence changed",
  "vault writer fence invalid","verified follower missing","verified follower receipt differs","verified follower receipt missing",
  "wrong field wire type","wrong negotiation field wire type",
]);
class NativeFollowerRefusal extends ProtocolOwnerRefusal {
  constructor(readonly nativeKind:'Refused'|'OutcomeUnknown',readonly nativeCause:string){
    super(nativeKind==='OutcomeUnknown'?'storage':'peer');this.message='Native follower refused: '+nativeCause+'.';
  }
}
function followerRead<T>(work:()=>T):T {
  try{return work();}catch(error){throw followerRefusal(error);}
}
function followerRefusal(error:unknown):ProtocolOwnerRefusal {
  if(error instanceof NativeSwapForegroundRefusal)return new ProtocolOwnerRefusal('foreground');
  if(error instanceof ProtocolOwnerRefusal)return error;
  try{
    const v=plain(error,['kind','cause']);
    if((v.kind==='Refused'||v.kind==='OutcomeUnknown')&&typeof v.cause==='string'&&followerNativeCauses.has(v.cause))
      return new NativeFollowerRefusal(v.kind,v.cause);
  }catch{/* Unknown shapes carry no trusted diagnostic. */}
  try{
    const v=plain(error,['schema','kind','cause','operation','notWritten']);
    if(v.schema===1&&typeof v.kind==='string'&&['Refused','Conflict','LeaseLost','OutcomeUnknown','ConfirmedNotWritten'].includes(v.kind)
      &&typeof v.cause==='string'&&v.cause.startsWith('reverse ')&&followerNativeCauses.has(v.cause)
      &&typeof v.operation==='bigint'&&v.operation>=0n&&v.operation<(1n<<64n)
      &&(v.kind==='ConfirmedNotWritten'?v.notWritten==='NotSubmitted'||v.notWritten==='TerminalAbort':v.notWritten===null))
      return new ProtocolOwnerRefusal('storage',Object.freeze({kind:v.kind,cause:v.cause,operation:v.operation,notWritten:v.notWritten as string|null}));
  }catch{/* Native leader envelopes retain only the same fixed reverse causes. */}
  return new ProtocolOwnerRefusal('artifact');
}

// F1 has its own fixed capabilities, no financial or historical authoring methods.
export { INITIAL_ACTIVE_FOLLOWER_ENABLED } from './native-follower-activation';
const FOLLOWER_COMPLETION_SECONDS = 11400;
type FollowerAction='prepare-connect'|'prepare-bid'|'materialize-bid'|'prepare-msg3'|'retain-msg4'|'retain-ltc-evidence'|'prepare-recovery';
type FollowerDescriptor=(Omit<JournalDescriptor,'codec'|'role'>&{readonly codec:'owned-request-v1'|'owned-request-active-v1';readonly role:'follower'})
  |(Omit<JournalDescriptor,'codec'|'role'|'direction'>&{readonly codec:'owned-reverse-offer-v1';readonly role:'follower';readonly direction:Extract<NativePairDirection,`${NativePrivacyAsset}-for-${NativeUtxoAsset}`>});
type FollowerActor=InstanceType<typeof import('@smirk/internal/protocol-owner-wasm').PlatformOwnedFollower>;
export interface NativeFollowerOffer {
  readonly schema:1;readonly kind:'offer';readonly digest32:string;readonly eventId32:string;readonly offerId28:string;
  readonly sender33:string;readonly route32:string;readonly validUntil:string;readonly proposal:Omit<OwnedJournalProposal,'deadline'>;
}
export interface NativeFollowerMetadata {
  readonly schema:1;readonly phase:'initialized'|'connect'|'created'|'bid'|'msg3';readonly descriptor:string;
  readonly offerDigest32:string;readonly session32:string|null;readonly checkpointDigest32:string|null;
  readonly validUntil:string;readonly fundingReady:false;readonly prepareConnectBinding32:string|null;readonly materializeBidBinding32:string|null;
  readonly origin?:'reverse-maker-follower-v1';readonly direction?:'wow-for-ltc';readonly protocolRole?:'follower';
  readonly offerEventId32?:string;readonly peerAuthor32?:string;
  readonly economicAmounts?:Readonly<{ltcAtoms:string;wowAtoms:string}>;
  readonly offerAmounts?:Readonly<{coinFrom:'6'|'9';coinTo:'2'|'3';amountFrom:string;amountTo:string}>;
}
export interface NativeFollowerFrame {
  readonly schema:1;readonly tag:'connect'|'bid'|'split'|'msg3';readonly wire:Uint8Array;readonly id:string;
  readonly eventId:string;readonly sent:string;readonly expires:string;readonly validUntil:string;readonly fundingReady:false;
}
export interface NativeFollowerAck {readonly schema:1;readonly kind:'ack';readonly digest32:string;readonly validUntil:string}
export interface NativeFollowerCandidate {readonly schema:1;readonly kind:'accept';readonly digest32:string;readonly graphDigest32:string;readonly validUntil:string}
export interface NativeLeaderMessage extends Omit<NativeFollowerMessage,'kind'|'validUntil'> {readonly kind:'accept'|'split';readonly validUntil:string}
export interface OwnedFollowerHandle {
  observe():NativeFollowerMetadata;
  prepareConnectOnce():Promise<NativeFollowerFrame>;
  inspectAck(wire:Uint8Array):NativeFollowerAck;
  acceptAckOnce(wire:Uint8Array):Promise<NativeFollowerMetadata>;
  materializeBid():Promise<Readonly<{schema:1;tag:'bid-bundle';frames:readonly NativeFollowerFrame[];fundingReady:false}>>;
  inspectLeaderMessage(wire:Uint8Array):NativeLeaderMessage;
  inspectAcceptCandidate(accept:Uint8Array,splits:readonly Uint8Array[]):NativeFollowerCandidate;
  prepareRefundOnce(accept:Uint8Array,splits:readonly Uint8Array[]):Promise<NativeFollowerFrame>;
  close():Promise<void>;
}
export interface NativeFollowerLockSpendReceipt {
  readonly schema:1;readonly kind:'verified-msg4';readonly session32:string;readonly graph32:string;
  readonly bidId28:string;readonly acceptId28:string;readonly msg3Id28:string;readonly messageId28:string;
  readonly eventId32:string;readonly frameDigest32:string;readonly receiptDigest32:string;readonly validUntil:string;readonly fundingReady:false;
}
export interface NativeFollowerLtcRequest {
  readonly lock_txid:string;readonly lock_script_pubkey:string;readonly refund_txid:string;readonly refund_script_pubkey:string;readonly claim_txid:string;
}
export interface NativeFollowerLtcSnapshot {
  readonly schema:1;readonly kind:'follower-ltc-lock-snapshot';readonly session32:string;readonly graph32:string;readonly msg4Receipt32:string;
  readonly receiptDigest32:string;readonly requestDigest32:string;readonly targetDigest32:string;readonly wowAddress:string;
  readonly amountAtoms:string;readonly feeRateCeiling:string;readonly sourceId32:string;readonly tipHeight:string;readonly tipHash32:string;
  readonly observedAt:string;readonly validUntil:string;readonly fundingDeadline:number;readonly fundingReady:false;readonly requiresFreshEvidence:true;
}
export interface NativeFollowerEconomicResult {
  readonly metadata:NativeFollowerRecoveryMetadata;
  readonly effect:Readonly<{kind:'claim'|'swipe'|'wow-sweep';wireDigest32:string;localId:string;outcome:'submitted'|'unknown'}>|null;
}
export interface OwnedInitialActiveFollowerHandle extends OwnedFollowerHandle {
  retainLockSpend(wire:Uint8Array):Promise<NativeFollowerLockSpendReceipt>;
  ltcLockEvidenceRequest():NativeFollowerLtcRequest;
  retainLtcLockEvidenceOnce(raw:string):Promise<NativeFollowerLtcSnapshot>;
  configureRecovery(maxFeeAtoms:string):Promise<void>;
  prepareRecovery():Promise<void>;
  prepareWowDeposit(continueThroughClaim?:boolean):Promise<WowSpendOperationSummary>;
  broadcastWowDeposit():Promise<WowSignedBroadcastSummary>;
  reconcileWowDeposit():Promise<WowSignedBroadcastSummary>;
  observeDeposit():Promise<NativeFollowerEconomicResult>;
  observeClaimCredit():Promise<FollowerClaimCredit>;
  prepareClaim(msg5:Uint8Array):Promise<NativeFollowerEconomicResult>;
  prepareSwipe():Promise<NativeFollowerEconomicResult>;
  prepareSweep():Promise<NativeFollowerEconomicResult>;
  signSweep():Promise<NativeFollowerEconomicResult>;
  dispatchClaim():Promise<NativeFollowerEconomicResult>;
  dispatchSwipe():Promise<NativeFollowerEconomicResult>;
  dispatchWowSweep():Promise<NativeFollowerEconomicResult>;
  prepareRecoveryBackupFile(folder?: FollowerBackupFolder):Promise<void>;
  saveRecoveryBackupFile():Promise<void>;
  reopenRecoveryBackupFile():Promise<void>;
  verifyRecoveryBackupFile():Promise<void>;
  recoveryBackupFileView():Readonly<{phase:string;platform:'browser'|'desktop'|null}>;
}
interface FollowerMsg3Exposure {readonly input32:string;readonly binding32:string;readonly until:number}
interface FollowerStage {
  readonly owner:FollowerOwner;readonly action:FollowerAction;readonly binding:string;readonly deadline:number;
  readonly foreground:NativeSwapForegroundScope;claimed:boolean;
}
interface FollowerOwner {
  reviewedBidPreparation?: Readonly<{foreground:NativeSwapForegroundScope; remaining:Set<FollowerAction>}>;
  /** In-memory approval attached only to the fresh ordinary forward offer's original native owner. */
  watchConsent?: Readonly<{offerDigest32:string;ownerSession32:string;backend:NonNullable<ReturnType<typeof api.captureAuthenticatedBackend>>}>;
  approvedFunding?: Readonly<{terms:CreatedFollowerTerms;operation32:string;receiveAddress:string}>;
  readonly session:Session;readonly ownerSession32:string;readonly descriptor:FollowerDescriptor;readonly intent32?:string;
  readonly reverse?:Readonly<{proposal:OwnedJournalProposal;offerEventId32:string;peerAuthor32:string;stageCapability(inner:object):object}>;
  bindRecoveryTerms?:(native:FollowerActor)=>CreatedFollowerTerms;
  readonly parent:ProtocolBridgeHost;readonly claim:string;readonly root:Uint8Array;readonly offerDigest32:string;
  readonly factoryForeground:NativeSwapForegroundScope;readonly initialActive:boolean;claimed:boolean;busy:boolean;active?:FollowerStage;
  msg3Exposed?:FollowerMsg3Exposure;snapshotExposed:boolean;
  sibling?:ProtocolBridgeHost;protocolSession32?:string;
  recoveryTerms?:CreatedFollowerTerms;recoveryAction?:FollowerFundingActionScope;recoveryFile?:FollowerRecoveryBackupFile;
  recoveryHost?:ProtocolBridgeHost;
  wowDepositOperation32?:string;wowDepositSigned?:boolean;wowDepositBroadcastStarted?:boolean;
  campaign?:Readonly<{assertCurrent():void;maxWowFeeAtoms:string}>;
}
const followerOwners=new WeakMap<object,FollowerOwner>(),followerParents=new WeakMap<ProtocolBridgeHost,FollowerOwner>();
const followerStages=new WeakMap<object,FollowerStage>(),followerScopes=new WeakMap<object,FollowerStage>();
const recoveryClaims=new WeakMap<FollowerOwner,(digest:string)=>object>();
const followerActions=new Set<string>(['prepare-connect','prepare-bid','materialize-bid','prepare-msg3','retain-msg4','retain-ltc-evidence','prepare-recovery']);
function followerHex(value:unknown,bytes:number):string {
  if(typeof value!=='string'||value.length!==bytes*2||!/^[0-9a-f]+$/.test(value))return fail('arguments');return value;
}
function followerWire(value:unknown):Uint8Array {
  if(!(value instanceof Uint8Array)||value.length===0||value.length>72*1024
    ||typeof SharedArrayBuffer!=='undefined'&&value.buffer instanceof SharedArrayBuffer)return fail('arguments');
  return new Uint8Array(value);
}
function followerParts(accept:unknown,splits:readonly Uint8Array[]):readonly Uint8Array[] {
  if(!Array.isArray(splits)||splits.length!==4)return fail('arguments');const fields=Object.getOwnPropertyDescriptors(splits);
  if(Reflect.ownKeys(fields).length!==5||[0,1,2,3].some(n=>!fields[n]||!Object.hasOwn(fields[n]!,'value')))return fail('arguments');
  return [followerWire(accept),...splits.map(followerWire)];
}
function followerJson(text:unknown,maximum=1024*1024):unknown {
  if(typeof text!=='string'||text.length>maximum||encoder.encode(text).length>maximum)return fail('artifact');
  try{return JSON.parse(text);}catch{return fail('artifact');}
}
function followerDeadline(value:unknown):number {
  const n=uint(value);if(n>BigInt(Number.MAX_SAFE_INTEGER))return fail('clock');return Number(n);
}
function checkFollowerStage(stage:FollowerStage):number {
  const state=stage.owner;if(state.active!==stage||!stage.claimed||!state.busy)return fail('capability');
  if(['prepare-connect','prepare-bid','materialize-bid','prepare-msg3','prepare-recovery'].includes(stage.action))state.campaign?.assertCurrent();
  stage.foreground.assertCurrent();const now=state.session.assertStage(stage.action,stage.binding);
  if(now>=stage.deadline)return fail('clock');stage.foreground.assertCurrent();
  if(state.active!==stage)return fail('capability');
  const final=state.session.finishFollowerStage(stage.action,stage.binding);
  if(final<now||final>=stage.deadline||state.active!==stage)return fail('clock');return final;
}
function followerExpose<T>(value:T,s:Session,stage?:FollowerStage,firstUntil?:number,firstSnapshot=false):T {
  let cutoff=BigInt(s.deadline);
  const inspect=(v:unknown):void=>{
    if(!v||typeof v!=='object')return;
    const row=v as Record<string,unknown>;
    for(const key of ['validUntil','expires'])if(row[key]!==undefined){const n=uint(row[key]);if(n<cutoff)cutoff=n;}
    if(Array.isArray(row.frames))for(const frame of row.frames)inspect(frame);
  };
  inspect(value);const now=stage?checkFollowerStage(stage):s.checkOwner();
  if(BigInt(now)>=cutoff||firstUntil!==undefined&&now>=firstUntil
    ||firstSnapshot&&BigInt(now)+BigInt(nativePairCompletionBudgetSeconds(s.pair))>=cutoff)return fail('clock');return value;
}
/** Fixed consumed native import; copied labels cannot import an original owner. */
function claimFollowerConstruction(capability:unknown,initialActive:boolean) {
  const state=capability&&typeof capability==='object'?followerOwners.get(capability):undefined;
  if(!state||state.claimed||state.initialActive!==initialActive)return fail('capability');state.claimed=true;
  state.factoryForeground.assertCurrent();state.session.checkOwner();state.campaign?.assertCurrent();
  const root=new Uint8Array(state.root);state.root.fill(0);
  try{state.factoryForeground.assertCurrent();state.session.checkOwner();state.campaign?.assertCurrent();return {schema:1,claim:state.claim,host:state.parent,root};}
  catch(error){root.fill(0);throw error;}
}
export function claimFollowerOwner(capability:unknown) {return claimFollowerConstruction(capability,false);}
export function claimInitialActiveFollowerOwner(capability:unknown) {return claimFollowerConstruction(capability,true);}
export function claimFollowerStage(capability:unknown,action:string,inputDigest32:string) {
  const stage=capability&&typeof capability==='object'?followerStages.get(capability):undefined;
  if(!stage||stage.claimed||!followerActions.has(action)||stage.action!==action||stage.binding!==inputDigest32
    ||stage.owner.active!==stage)return fail('capability');
  stage.foreground.assertCurrent();
  if(stage.owner.session.consumeStage(stage.action,stage.binding)!==stage.deadline)return fail('capability');
  stage.claimed=true;checkFollowerStage(stage);
  const scope=Object.freeze({type:'native-follower-stage-scope'});followerScopes.set(scope,stage);
  const claim=JSON.stringify({schema:1,session32:stage.owner.ownerSession32,generation:String(stage.owner.session.generation),
    descriptor:JSON.stringify(stage.owner.descriptor),action:stage.action,inputDigest32:stage.binding,deadline:String(stage.deadline)});
  checkFollowerStage(stage);return {schema:1,claim,scope};
}
export function observeFollowerStage(scope:unknown) {
  const stage=scope&&typeof scope==='object'?followerScopes.get(scope):undefined;if(!stage)return fail('capability');
  checkFollowerStage(stage);const mono=performance.now();
  if(!Number.isFinite(mono)||mono<0||Math.floor(mono)>Number.MAX_SAFE_INTEGER)return fail('clock');
  const now=checkFollowerStage(stage);
  return {schema:1,session32:stage.owner.ownerSession32,generation:stage.owner.session.generation,action:stage.action,
    inputDigest32:stage.binding,now:BigInt(now),monotonicMs:BigInt(Math.floor(mono)),deadline:BigInt(stage.deadline)};
}
export function claimFollowerSibling(parent:ProtocolBridgeHost,session32:string,namespace32:string,intent32:string,deadline:string,origin?:unknown):ProtocolBridgeHost {
  let ownedOrigin=false;try {
  const state=parent&&typeof parent==='object'?followerParents.get(parent):undefined;
  if(!state||!state.claimed||state.sibling||!state.active||state.active.action!=='prepare-bid'||intent32!==state.intent32)return fail('capability');
  if(state.initialActive){if(origin===undefined)return fail('capability');ownedOrigin=true;}else if(origin!==undefined)return fail('capability');
  checkFollowerStage(state.active);
  const identity=h32(session32),expected=sha256(concatBytes(d('Smirk/protocol-vault/async-namespace/v2'),identity)),until=uint(deadline);
  if(bytesToHex(expected)!==namespace32||until>BigInt(state.session.deadline)||until<=BigInt(state.session.checkOwner()))return fail('capability');
  const sibling=createProtocolFollowerSibling(parent,identity,h32(intent32),until,state.initialActive?state.recoveryTerms:undefined,origin);
  state.sibling=sibling;state.protocolSession32=session32;checkFollowerStage(state.active);return sibling;
  } finally { if(ownedOrigin)retireNativeFollowerFundingOrigin(origin); }
}
function parseFollowerOffer(value:unknown,wire:Uint8Array):NativeFollowerOffer {
  const v=plain(value,['schema','kind','digest32','eventId32','offerId28','sender33','route32','validUntil','proposal']);
  if(v.schema!==1||v.kind!=='offer'||v.digest32!==bytesToHex(sha256(wire)))return fail('artifact');
  for(const key of ['digest32','eventId32','route32'])h32(v[key]);followerHex(v.offerId28,28);followerHex(v.sender33,33);
  const until=followerDeadline(v.validUntil),decoded=plain(v.proposal,proposalKeys.filter(key=>key!=='deadline'));
  const p=proposal({...decoded,deadline:String(until)},true),first=clock();
  if(!Number.isSafeInteger(first)||first<0||until<=Math.floor(first/1000))return fail('clock');
  const {deadline:_deadline,...publicTerms}=p;
  const copy:NativeFollowerOffer=Object.freeze({schema:1,kind:'offer',digest32:v.digest32,eventId32:v.eventId32 as string,offerId28:v.offerId28 as string,
    sender33:v.sender33 as string,route32:v.route32 as string,validUntil:v.validUntil as string,proposal:Object.freeze(publicTerms)});
  const final=clock();if(!Number.isSafeInteger(final)||final<first||Math.floor(final/1000)>=until)return fail('clock');return copy;
}
export async function inspectNativeFollowerOffer(input:Uint8Array):Promise<NativeFollowerOffer> {
  const wire=followerWire(input),wasm=await artifact();if(typeof wasm.PlatformOwnedFollower!=='function')return fail('artifact');
  return followerRead(()=>parseFollowerOffer(followerJson(wasm.PlatformOwnedFollower!.inspectOffer(wire)),wire));
}
function followerBinding(s:Session,p:OwnedJournalProposal,offer:NativeFollowerOffer,wire:Uint8Array,destination:Uint8Array,initialActive=false,assertSource:()=>void=()=>{}):FollowerOwner {
  s.checkOwner();assertSource();const seed=s.wallet.seed!;
  if(!(seed instanceof Uint8Array)||seed.length!==64||bytesToHex(sha256(sha256(seed)))!==s.wallet.fingerprint)return fail('wallet');
  const wallet=sha256(concatBytes(d('Smirk/native-wallet-scope/v1'),sha256(sha256(seed)),new Uint8Array([1])));
  if(issued.size>=64)return fail('capability');let id:Uint8Array;try{id=crypto.getRandomValues(new Uint8Array(32));}catch{return fail('entropy');}
  const idHex=bytesToHex(id);if(!id.some(Boolean)||issued.has(idHex))return fail('entropy');issued.add(idHex);
  const originalIntent=sha256(concatBytes(d('Smirk/native-follower/local-approval/v1'),wallet,id,destination,u64(BigInt(s.deadline)),
    ...(['protocol_version','coin_from','coin_to','amount_from','amount_to','min_bid_amount','time_valid','lock_type','lock_value','swap_type'] as const).map(k=>u64(uint(p[k]))),
    u64(BigInt(encoder.encode(p.message_nets).length)),encoder.encode(p.message_nets)));
  // Fix the source session before the policy that binds that session.
  const sourceSession=initialActive?sha256(concatBytes(d('Smirk/native-active-follower/source-session/v1'),wallet,id,s.backend,
    u64(s.generation),u64(BigInt(s.deadline)),h32(offer.digest32))):undefined;
  const activePolicy=sourceSession?sha256(concatBytes(d('Smirk/native-follower/initial-active-policy/v1'),originalIntent,s.backend,
    sourceSession,h32(offer.digest32),u64(s.generation),u64(BigInt(s.deadline)),u64(uint(p.fee_from)),u64(uint(p.fee_to)))):undefined;
  const intent=activePolicy?sha256(concatBytes(d('Smirk/native-follower/initial-active-intent/v1'),originalIntent,activePolicy)):originalIntent;
  const approved=sha256(concatBytes(d(initialActive?'Smirk/native-active-follower/owner-approval/v1':'Smirk/native-follower/owner-approval/v1'),intent,h32(offer.digest32),u64(uint(p.fee_from)),u64(uint(p.fee_to))));
  const ns=sha256(concatBytes(d(initialActive?'Smirk/native-active-follower-outbox-namespace/v1':'Smirk/native-follower-outbox-namespace/v1'),wallet,id,approved,s.backend));
  const desc:FollowerDescriptor=Object.freeze({schema:1,kdfVersion:1,codec:initialActive?'owned-request-active-v1':'owned-request-v1',network:'mainnet',role:'follower',direction:`${nativeChainPair(p.coin_from,p.coin_to).pair.utxo}-for-${nativeChainPair(p.coin_from,p.coin_to).pair.privacy}`,
    walletScope32:bytesToHex(wallet),approvalID32:idHex,approvalCommitment32:bytesToHex(approved),backendIdentity32:bytesToHex(s.backend),storeNamespace32:bytesToHex(ns)});
  const identity=sourceSession??sha256(concatBytes(d('Smirk/native-follower/owner-session/v1'),wallet,id,approved,s.backend,u64(s.generation),u64(BigInt(s.deadline))));
  const parent=createProtocolBridgeHost(ns,identity,s.generation,{signal:s.controller.signal,validUntil:s.deadline,now:()=>s.checkOwner(),assertCurrent:()=>{s.checkOwner();assertSource();}});
  const claim=JSON.stringify({schema:1,mode:'create-request',walletScope32:desc.walletScope32,approvalId32:idHex,backendIdentity32:desc.backendIdentity32,
    session32:bytesToHex(identity),generation:String(s.generation),deadline:String(s.deadline),offerDigest32:offer.digest32,offerWireHex:bytesToHex(wire),destination20:bytesToHex(destination),proposal:p});
  if(encoder.encode(claim).length>160*1024)return fail('arguments');
  const root=hkdf(sha256,seed,wallet,concatBytes(d('Smirk/native-wallet-root/v1'),wallet),32);
  const state:FollowerOwner={session:s,ownerSession32:bytesToHex(identity),descriptor:desc,intent32:bytesToHex(intent),parent,claim,root,
    offerDigest32:offer.digest32,factoryForeground:s.foregroundEpoch.capture(),initialActive,claimed:false,busy:false,snapshotExposed:false};
  followerParents.set(parent,state);return state;
}
function followerMetadata(text:unknown,state:FollowerOwner):NativeFollowerMetadata {
  const reverse=state.reverse;
  const v=plain(followerJson(text),['schema','phase','descriptor','offerDigest32','session32','checkpointDigest32','validUntil','fundingReady','prepareConnectBinding32','materializeBidBinding32',
    ...(reverse?['origin','direction','protocolRole','economicAmounts','offerAmounts','offerEventId32','peerAuthor32']:[])]);
  if(reverse){
    const economic=plain(v.economicAmounts,['ltcAtoms','wowAtoms']),offered=plain(v.offerAmounts,['coinFrom','coinTo','amountFrom','amountTo']);
    if(v.origin!=='reverse-maker-follower-v1'||v.direction!==state.descriptor.direction||v.protocolRole!=='follower'||v.prepareConnectBinding32!==null
      ||v.offerEventId32!==reverse.offerEventId32||v.peerAuthor32!==reverse.peerAuthor32
      ||economic.ltcAtoms!==reverse.proposal.amount_to||economic.wowAtoms!==reverse.proposal.amount_from
      ||offered.coinFrom!==reverse.proposal.coin_from||offered.coinTo!==reverse.proposal.coin_to||offered.amountFrom!==reverse.proposal.amount_from||offered.amountTo!==reverse.proposal.amount_to)return fail('artifact');
    Object.freeze(economic);Object.freeze(offered);
  }
  if(v.schema!==1||!['initialized','connect','created','bid','msg3'].includes(String(v.phase))||v.fundingReady!==false
    ||v.descriptor!==JSON.stringify(state.descriptor)||v.offerDigest32!==state.offerDigest32)return fail('artifact');
  const created=['created','bid','msg3'].includes(String(v.phase));
  if(created?(v.session32!==state.protocolSession32||typeof v.session32!=='string'||v.checkpointDigest32===null):(v.session32!==null||v.checkpointDigest32!==null))return fail('artifact');
  for(const key of ['checkpointDigest32','materializeBidBinding32'])if(v[key]!==null)h32(v[key]);if(!reverse)h32(v.prepareConnectBinding32);
  if(followerDeadline(v.validUntil)>state.session.deadline)return fail('artifact');
  return followerExpose(Object.freeze({...v}) as unknown as NativeFollowerMetadata,state.session);
}
function followerFrame(value:unknown,tag:NativeFollowerFrame['tag'],s:Session):NativeFollowerFrame;
function followerFrame(value:unknown,tag:'reverse-intent',s:Session):NativeReverseIntentFrame;
function followerFrame(value:unknown,tag:NativeFollowerFrame['tag']|'reverse-intent',s:Session):NativeFollowerFrame|NativeReverseIntentFrame {
  const v=plain(typeof value==='string'?followerJson(value):value,['schema','tag','wire','id','eventId','sent','expires','validUntil','fundingReady']);
  if(v.schema!==1||v.tag!==tag||v.fundingReady!==false||!Array.isArray(v.wire)||v.wire.length===0||v.wire.length>72*1024)return fail('artifact');
  const fields=Object.getOwnPropertyDescriptors(v.wire);if(Reflect.ownKeys(fields).length!==v.wire.length+1)return fail('artifact');
  for(let n=0;n<v.wire.length;n++)if(!fields[n]||!Object.hasOwn(fields[n]!,'value')||!Number.isInteger(v.wire[n])||v.wire[n]<0||v.wire[n]>255)return fail('artifact');
  followerHex(v.id,28);h32(v.eventId);const sent=followerDeadline(v.sent),expires=followerDeadline(v.expires),until=followerDeadline(v.validUntil);
  const wire=new Uint8Array(v.wire);
  const event=followerJson(new TextDecoder('utf-8',{fatal:true}).decode(wire),72*1024);
  if(!event||typeof event!=='object'||Array.isArray(event)||(event as Record<string,unknown>).id!==v.eventId)return fail('artifact');
  if(sent>s.checkOwner()||until>expires||until>s.deadline)return fail('clock');
  return followerExpose(Object.freeze({schema:1,tag,wire,id:v.id as string,eventId:v.eventId as string,
    sent:v.sent as string,expires:v.expires as string,validUntil:v.validUntil as string,fundingReady:false}),s);
}
function followerCandidate(text:unknown,kind:'ack'|'accept',s:Session):NativeFollowerAck|NativeFollowerCandidate {
  const v=plain(followerJson(text),kind==='ack'?['schema','kind','digest32','validUntil']:['schema','kind','digest32','graphDigest32','validUntil']);
  if(v.schema!==1||v.kind!==kind)return fail('artifact');h32(v.digest32);if(kind==='accept')h32(v.graphDigest32);
  if(followerDeadline(v.validUntil)>s.deadline)return fail('artifact');
  return followerExpose(Object.freeze({...v}) as unknown as NativeFollowerAck|NativeFollowerCandidate,s);
}
function initialActiveFollowerCutoff(wallet:UnlockedWallet,sampled:number,completionSeconds=FOLLOWER_COMPLETION_SECONDS):number {
  const expiry=wallet.sessionExpiresAtMs;
  if(!Number.isSafeInteger(sampled)||sampled<0||!Number.isSafeInteger(expiry)||expiry===undefined||expiry<=sampled)return fail('clock');
  const now=Math.floor(sampled/1000),cutoff=Math.min(Math.floor(expiry/1000),now+172800);
  if(!Number.isSafeInteger(cutoff)||cutoff-now<=completionSeconds)return fail('clock');return cutoff;
}
/** Recheck the exact protocol UI adapter under the wallet-owned desktop context. */
function assertFollowerDesktopSession(wallet:UnlockedWallet,identity:string,pair:Readonly<NativeChainPair>=LEGACY_NATIVE_CHAIN_PAIR):void {
  const support=currentHistoricalFollowerSupport(pair);
  if(!support||support.surface!=='desktop'||canonicalJson(support)!==identity)return fail('capability');
  WalletKeystore.assertOrdinaryFollowerDesktopContext(wallet,support,storage);
}
function followerPartsDigest(parts:readonly Uint8Array[]):string {
  return bytesToHex(sha256(concatBytes(...parts.map(part=>concatBytes(u64(BigInt(part.length)),part)))));
}
const followerFailures=new WeakMap<object,Readonly<{primary:unknown;cleanup:readonly unknown[]}>>();
function throwFollowerFailure(primary:unknown,cleanup:readonly unknown[],depositPreparationStopped=false):never {
  let error:ProtocolOwnerRefusal;try{error=followerRefusal(primary);}catch{error=new ProtocolOwnerRefusal('artifact');}
  if(depositPreparationStopped)error=new ProtocolOwnerRefusal('deposit-preparation-stopped');
  followerFailures.set(error,Object.freeze({primary,cleanup:Object.freeze([...cleanup])}));
  // Preserve only the fixed refusal needed to recognize unrelated relay traffic.
  try{if(primary && typeof primary==='object' && Object.getOwnPropertyDescriptor(primary,'cause')?.value==='SMSG authentication failed')Object.defineProperty(error,'diagnosticCause',{value:'SMSG authentication failed',enumerable:false});
    console.warn('[swap-owner] follower owner failure',error instanceof NativeFollowerRefusal ? error.nativeCause : error.cause, cleanup.length);
  }catch{/* diagnostics only */}
  throw error;
}
/** The reverse leader tail reuses the native leader engine and its fixed catalog diagnostics. */
function throwReverseLeaderFailure(primary:unknown,cleanup:readonly unknown[]):never {
  let error:Error;
  try{
    const leader=makerPolicyFailure(primary);
    error=leader instanceof ProtocolOwnerRefusal&&!leader.storage&&!(primary instanceof ProtocolOwnerRefusal)
      ?followerRefusal(primary):leader;
  }catch{error=new ProtocolOwnerRefusal('artifact');}
  followerFailures.set(error,Object.freeze({primary,cleanup:Object.freeze([...cleanup])}));throw error;
}
interface ForwardFollowerCampaignContext {readonly relayUrls:readonly string[];readonly maxWowFeeAtoms:string}
function copyForwardCampaignContext(context:ForwardFollowerCampaignContext):ForwardFollowerCampaignContext {
  if(!context||typeof context!=='object'||Object.getPrototypeOf(context)!==Object.prototype)return fail('arguments');
  const fields=Object.getOwnPropertyDescriptors(context);
  if(Reflect.ownKeys(fields).length!==2||!fields.relayUrls||!Object.hasOwn(fields.relayUrls,'value')||!fields.maxWowFeeAtoms||!Object.hasOwn(fields.maxWowFeeAtoms,'value'))return fail('arguments');
  const value=fields.relayUrls.value;if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype)return fail('arguments');
  const descriptors=Object.getOwnPropertyDescriptors(value) as unknown as Record<string,PropertyDescriptor>,count=descriptors.length?.value;
  if(!Number.isSafeInteger(count)||count<1||count>3||Reflect.ownKeys(descriptors).length!==count+1)return fail('arguments');
  const relays:string[]=[];for(let i=0;i<count;i++){const item=descriptors[String(i)];if(!item||!Object.hasOwn(item,'value')||typeof item.value!=='string')return fail('arguments');relays.push(item.value);}
  if(typeof fields.maxWowFeeAtoms.value!=='string')return fail('arguments');
  return Object.freeze({relayUrls:Object.freeze(relays),maxWowFeeAtoms:fields.maxWowFeeAtoms.value});
}
function forwardCampaignCheck(policy:Readonly<ForwardFollowerCampaign>,wallet:UnlockedWallet,offer:NativeFollowerOffer,context:ForwardFollowerCampaignContext):void {
  if(currentForwardFollowerCampaign()!==policy||wallet.fingerprint!==policy.walletFingerprint||api.getBaseUrl()!==policy.backend.url
    ||api.getWalletApiStyle()!==policy.backend.dialect||!context||typeof context!=='object'||Object.getPrototypeOf(context)!==Object.prototype)return fail('capability');
  const fields=Object.getOwnPropertyDescriptors(context);
  if(Reflect.ownKeys(fields).length!==2||!fields.relayUrls||!Object.hasOwn(fields.relayUrls,'value')||!fields.maxWowFeeAtoms||!Object.hasOwn(fields.maxWowFeeAtoms,'value'))return fail('arguments');
  const relays=fields.relayUrls.value,fee=fields.maxWowFeeAtoms.value;
  if(!Array.isArray(relays)||Object.getPrototypeOf(relays)!==Array.prototype)return fail('arguments');
  const descriptors=Object.getOwnPropertyDescriptors(relays) as unknown as Record<string,PropertyDescriptor>,count=descriptors.length?.value;
  if(count!==policy.relayUrls.length||Reflect.ownKeys(descriptors).length!==count+1)return fail('arguments');
  for(let i=0;i<count;i++)if(!descriptors[String(i)]||!Object.hasOwn(descriptors[String(i)]!,'value')||descriptors[String(i)]!.value!==policy.relayUrls[i])return fail('arguments');
  if(typeof fee!=='string'||!/^[1-9][0-9]{0,19}$/.test(fee)||BigInt(fee)>BigInt(policy.limits.wowDepositFeeAtoms)
    ||offer.proposal.protocol_version!=='7'||offer.proposal.coin_from!=='3'||offer.proposal.coin_to!=='9'||offer.proposal.swap_type!=='5'
    ||uint(offer.proposal.amount_from)>BigInt(policy.limits.ltcPrincipalAtoms)||uint(offer.proposal.amount_to)>BigInt(policy.limits.wowPrincipalAtoms))return fail('arguments');
}
async function enrollForwardCampaign(s:Session,check:()=>void):Promise<void> {
  const scope=s.foregroundEpoch.capture();scope.assertCurrent();s.checkOwner();check();
  const {promptOperationPassword}=await import('./operation-password-dialog');scope.assertCurrent();s.checkOwner();check();
  const controller=new AbortController(),signal=AbortSignal.any([scope.signal,controller.signal]);
  let closed=false,done=false,pending:Promise<void>|undefined;
  try{
    await promptOperationPassword('This private test may set up protected spending records. Regular WOW payments are unavailable in this build after enrollment. Native swap deposit and recovery remain available.',password=>{
      if(closed||pending||done)return Promise.reject(new ProtocolOwnerRefusal('busy'));
      const task=Promise.resolve().then(async()=>{scope.assertCurrent();s.checkOwner();check();
        await walletKeystore.enrollForwardFollowerCampaign(s.wallet,password,signal);scope.assertCurrent();s.checkOwner();check();done=true;});
      pending=task;s.trackTerminal(task);void task.finally(()=>{if(pending===task)pending=undefined;}).catch(()=>{});return task;
    },signal);
    scope.assertCurrent();s.checkOwner();check();if(!done)return fail('password');
  } finally {closed=true;controller.abort();if(pending)await pending.catch(()=>undefined);}
}

/** One actual prototype Session and requester; its construction remains unchanged. */
export async function createOwnedFollower(input:Uint8Array,cancelSignal?:AbortSignal):Promise<OwnedFollowerHandle> {
  return createFollower(input,cancelSignal,false);
}
/** Fresh original construction only; activation requires separately reviewed source. */
export async function createInitialActiveOwnedFollower(input:Uint8Array,cancelSignal?:AbortSignal,context?:ForwardFollowerCampaignContext):Promise<OwnedInitialActiveFollowerHandle> {
  const campaign=currentForwardFollowerCampaign();
  if((!INITIAL_ACTIVE_FOLLOWER_ENABLED&&!campaign)||!anyOrdinaryPairSource('follower'))return fail('capability');
  if(campaign&&!context)return fail('capability');
  const captured=campaign?copyForwardCampaignContext(context!):context;
  return createFollower(input,cancelSignal,true,campaign??undefined,captured);
}
async function createFollower(input:Uint8Array,cancelSignal:AbortSignal|undefined,initialActive:boolean,campaign?:Readonly<ForwardFollowerCampaign>,context?:ForwardFollowerCampaignContext):Promise<OwnedInitialActiveFollowerHandle> {
  if(cancelSignal!==undefined&&!(cancelSignal instanceof AbortSignal))return fail('arguments');
  const wire=followerWire(input);if(cancelSignal?.aborted)return fail('canceled');
  const capturedWallet=initialActive?walletKeystore.getUnlocked():undefined;
  const activeSample=initialActive?clock():undefined;

  const capturedExpiry=capturedWallet?.sessionExpiresAtMs;
  // Reject lifetimes too short for every supported pair before loading the artifact.
  if(capturedWallet)initialActiveFollowerCutoff(capturedWallet,activeSample!,Math.min(...[['2','6'],['2','9'],['3','6'],['3','9']].map(([from,to])=>nativePairCompletionBudgetSeconds(nativeChainPair(from,to).pair))));
  const wasm=await artifact();if(typeof wasm.PlatformOwnedFollower!=='function'||initialActive&&typeof wasm.PlatformOwnedFollower.createInitialActive!=='function')return fail('artifact');
  if(initialActive)await prepareNativeFollowerOriginVerifier();
  const offer=followerRead(()=>parseFollowerOffer(followerJson(wasm.PlatformOwnedFollower!.inspectOffer(wire)),wire));
  const pair=nativeChainPair(offer.proposal.coin_from,offer.proposal.coin_to).pair,budget=nativePairCompletionBudgetSeconds(pair);
  const activeCutoff=capturedWallet?initialActiveFollowerCutoff(capturedWallet,activeSample!,budget):undefined;
  const wallet=walletKeystore.getUnlocked();walletKeystore.assertUnlockedWallet(wallet);
  if(!(wallet.seed instanceof Uint8Array)||wallet.seed.length!==64||capturedWallet&&capturedWallet!==wallet)return fail('wallet');
  if(campaign)forwardCampaignCheck(campaign,wallet,offer,context!);
  let desktopIdentity:string|undefined;
  if(initialActive){const support=currentHistoricalFollowerSupport(pair),initial=currentOrdinaryFollowerAdmission(pair);if(!support||!initial)return fail('capability');
    if(support.surface==='desktop'){desktopIdentity=canonicalJson(support);await walletKeystore.prepareOrdinaryFollowerDesktopContext(wallet);assertFollowerDesktopSession(wallet,desktopIdentity,pair);}
    walletKeystore.assertUnlockedWallet(wallet);if(walletKeystore.getUnlocked()!==wallet)return fail('wallet');}
  const assertFollowerSource=()=>{if(desktopIdentity!==undefined)assertFollowerDesktopSession(wallet,desktopIdentity,pair);};
  const sampled=clock();if(!Number.isSafeInteger(sampled)||sampled<0)return fail('clock');const originalTtl=wallet.sessionExpiresAtMs;
  if(originalTtl!==undefined&&(!Number.isSafeInteger(originalTtl)||originalTtl<=sampled))return fail('clock');
  if(initialActive&&(originalTtl!==capturedExpiry||sampled<activeSample!||activeCutoff!-Math.floor(sampled/1000)<=budget))return fail('clock');
  const cutoff=activeCutoff??Math.min(Math.floor(sampled/1000)+600,followerDeadline(offer.validUntil),originalTtl===undefined?Number.MAX_SAFE_INTEGER:Math.floor(originalTtl/1000));
  const s=await capture(cutoff,true,nativeChainPair(offer.proposal.coin_from,offer.proposal.coin_to).pair);let life:ReturnType<typeof manage>|undefined,actor:FollowerActor|undefined,state:FollowerOwner|undefined;
  const cancel=()=>s.dispose();
  const detach=()=>cancelSignal?.removeEventListener('abort',cancel);
  try{
    cancelSignal?.addEventListener('abort',cancel,{once:true});
    s.controller.signal.addEventListener('abort',detach,{once:true});
    if(cancelSignal?.aborted||s.wallet!==wallet)return fail('canceled');assertFollowerSource();
    const captured=clock();if(!Number.isSafeInteger(captured)||captured<sampled||s.checkOwner()<Math.floor(sampled/1000))return fail('clock');
    const key=deriveBip84KeyAt(deriveBip84AccountXpub(wallet.seed,s.pair.utxo==='btc'?0:2),0,0);if(key.privateKey!==undefined)return fail('wallet');
    const target=p2wpkh(key.publicKey,utxoLedgerNetwork(s.pair.utxo));
    if(target.address!==wallet.addresses[s.pair.utxo]||target.script.length!==22||target.script[0]!==0||target.script[1]!==20)return fail('wallet');
    const p=proposal({...offer.proposal,deadline:String(cutoff)},true);
    if(initialActive&&(s.walletExpiryMs!==capturedExpiry||s.deadline-s.checkOwner()<=budget))return fail('clock');
    const bidReview = initialActive && !campaign ? s.foregroundEpoch.capture() : undefined;
    const watchBackend = bidReview ? api.captureAuthenticatedBackend() : null;
    const utxo = pair.utxo.toUpperCase(), privacy = pair.privacy.toUpperCase();
    const fees = nativeSwapFees(p.amount_from, p.fee_from);
    if (!fees) return fail('arguments');
    const reviewRows: ReadonlyArray<readonly [string,string]> = [
      [`${utxo} fee rate`,`${p.fee_from} sat/kvB`],
      [`${privacy} fee rate`,`${p.fee_to} atoms/kvB`],
      [`${utxo} return address`,target.address],
      ['Approval expires',new Date(cutoff*1000).toISOString()],
    ];
    const mechanics = bidReview ? ' While the wallet stays in focus, it can prepare the connection request, verify the maker’s reply and build your bid. You will review recovery and funding separately.'
      : initialActive ? ' You will review recovery and funding separately.' : ' Prepare the connection request, bid and recovery message on this device.';
    const enrollment = campaign ? ` This private test may set up protected ${utxo} and ${privacy} spending records. Regular ${privacy} payments are unavailable in this build after enrollment. Native swap deposit and recovery remain available.`
      : initialActive && LTC_SPEND_LEDGER_INSTALLATION_ENABLED && WOW_SPEND_LEDGER_INSTALLATION_ENABLED ? ` This also sets up protected spending records. Future ${privacy} payments will use the protected record.` : '';
    const details = `You pay ${amount(p.amount_to,pair.privacyDecimals)} ${privacy} and receive ${amount(fees.netAtoms,pair.utxoDecimals)} ${utxo} after a ${amount(fees.claimAtoms,pair.utxoDecimals)} ${utxo} claim fee at ${p.fee_from} sat/kvB.${mechanics}${enrollment}`;
    const watchDisclosure = watchBackend
      ? ` Allow ${watchBackend.url} to use this swap’s joint view key to see its ${privacy} deposits after the peer locks funds.`
      : '';
    await confirmTradeStage(`Review this ${utxo} offer`,s,details+watchDisclosure,bidReview,reviewRows);
    const campaignCurrent=()=>{if(campaign){foreground();s.checkOwner();forwardCampaignCheck(campaign,s.wallet,offer,context!);}};
    if(campaign){campaignCurrent();await enrollForwardCampaign(s,campaignCurrent);campaignCurrent();}
    else {
      await authorizeOperation('send',s.wallet,initialActive&&LTC_SPEND_LEDGER_INSTALLATION_ENABLED&&WOW_SPEND_LEDGER_INSTALLATION_ENABLED?
        `Set up protected ${s.pair.utxo.toUpperCase()} and ${s.pair.privacy.toUpperCase()} spending records and prepare this swap.`:'Prepare your bid for this offer.',s.foregroundEpoch.capture().signal);
      if(initialActive && LTC_SPEND_LEDGER_INSTALLATION_ENABLED && WOW_SPEND_LEDGER_INSTALLATION_ENABLED){
        await ensureOrdinarySwapEnrollment(walletKeystore,s.wallet,()=>{foreground();s.checkOwner();assertFollowerSource();},s.pair);
      }
    }
    foreground();s.checkOwner();assertFollowerSource();campaignCurrent();if(clock()>=Number(uint(offer.validUntil))*1000)return fail('clock');
    state=followerBinding(s,p,offer,wire,new Uint8Array(target.script.slice(2)),initialActive,assertFollowerSource);
    if (bidReview) {
      bidReview.assertCurrent();
      state.reviewedBidPreparation = {foreground:bidReview, remaining:new Set(['prepare-connect','prepare-bid','materialize-bid'])};
    }
    if (watchBackend) {
      if (!watchBackend.current()) return fail('backend');
      state.watchConsent=Object.freeze({offerDigest32:state.offerDigest32,ownerSession32:state.ownerSession32,backend:watchBackend});
    }
    if(campaign)state.campaign=Object.freeze({assertCurrent:campaignCurrent,maxWowFeeAtoms:context!.maxWowFeeAtoms});
    const capability=Object.freeze({type:'foreground-follower-owner-capability'});followerOwners.set(capability,state);
    try{actor=initialActive?wasm.PlatformOwnedFollower.createInitialActive(capability):new wasm.PlatformOwnedFollower(capability);}finally{state.root.fill(0);followerOwners.delete(capability);}
    life=manage(actor,s);return followerOwnedHandle(actor,state,life,p,wallet);
  }catch(error){
    const cleanup:unknown[]=[];
    try{detach();}catch(failure){cleanup.push(failure);}
    if(life){try{await life.close();}catch(failure){cleanup.push(failure);}}
    else{
      try{s.dispose();}catch(failure){cleanup.push(failure);}
      if(actor){try{await actor.close();}catch(failure){cleanup.push(failure);}try{actor.free();}catch(failure){cleanup.push(failure);}}
    }
    return throwFollowerFailure(error,cleanup);
  }
  finally{if(state)state.root.fill(0);}
}


async function configureFollowerRecovery(current:FollowerOwner,p:OwnedJournalProposal,wallet:UnlockedWallet,close:()=>Promise<void>,maxFeeAtoms:string,native?:FollowerActor):Promise<void>{
      const s=current.session;
      if(!current.initialActive||current.busy||current.sibling||current.recoveryTerms||current.bindRecoveryTerms)return fail('capability');
      current.campaign?.assertCurrent();if(current.campaign&&current.campaign.maxWowFeeAtoms!==maxFeeAtoms)return fail('arguments');
      const wowAmount=current.reverse?p.amount_from:p.amount_to,wowFeeRate=current.reverse?p.fee_from:p.fee_to;
      const maximum=makerSweepFeeCap(maxFeeAtoms,wowAmount),wowDestination=s.wallet.addresses[s.pair.privacy];current.busy=true;let staged=false;
      try{
        foreground();s.foregroundEpoch.resume();const scope=s.foregroundEpoch.capture();
        await confirmTradeStage('Prepare swap recovery',s,`Maximum ${s.pair.privacy.toUpperCase()} fee ${amount(maximum,s.pair.privacyDecimals)} ${s.pair.privacy.toUpperCase()}. Refunds return to ${wowDestination}. To check its fee, ${api.getBaseUrl()} receives your ${s.pair.privacy.toUpperCase()} wallet address and private view key and can see incoming payments.`,scope);
        await authorizeOperation('send',s.wallet,'Prepare the recovery policy for this exact swap.',scope.signal);scope.assertCurrent();s.checkOwner();
        s.beginStage('configure-recovery',current.offerDigest32);staged=true;s.consumeStage('configure-recovery',current.offerDigest32);
        const grant=s.captureMakerRead('configure-recovery',current.offerDigest32),check=()=>{grant.assertCurrent();scope.assertCurrent();s.checkOwner();current.campaign?.assertCurrent();if(s.wallet.addresses[s.pair.privacy]!==wowDestination)return fail('wallet');};
        const options={signal:grant.signal,timeoutMs:10000,maxResponseBytes:256*1024,assertCurrent:check,trackTerminal:(terminal:Promise<void>)=>s.trackTerminal(terminal)};
        check();const height=await api.getBlockchainHeights({...options,maxResponseBytes:4096});check();
        if(height.error||!height.data){try{console.error('[swap-owner] recovery setup: block heights request failed',String(JSON.stringify(height.error??'no data')).slice(0,300));}catch{/* diagnostics only */}return fail('backend');}const origin=makerWowTip(height.data[s.pair.privacy]);
        const view=s.wallet.keys[s.pair.privacy].privateViewKey;if(!(view instanceof Uint8Array)||view.length!==32||!view.some(Boolean))return fail('wallet');
        const response=await api.getUnspentOuts(s.pair.privacy,wowDestination,bytesToHex(view),options);check();
        if(response.error||!response.data){try{console.error('[swap-owner] recovery setup: unspent outputs request failed',String(JSON.stringify(response.error??'no data')).slice(0,300));}catch{/* diagnostics only */}return fail('backend');}const quote=makerWowFeeQuote(response.data);
        if(BigInt(quote.feePerWeight)*1000n>uint(wowFeeRate))return fail('arguments');
        const artifact=await settlementBackupArtifact(s.pair);check();artifact.assertCurrent();
        const source:NativeFollowerBackupSource=Object.freeze({...artifact.value,algorithmId:nativePairAlgorithm(s.pair,'follower-recovery')});
        const facts=nativeFollowerBackupSourceFacts(source);
        const policyJson='{"source":'+JSON.stringify([...h32(facts.source32)])+',"artifact":'+JSON.stringify([...h32(facts.artifact32)])+
          ',"wallet":'+JSON.stringify([...h32(current.descriptor.walletScope32)])+',"wow_destination":'+JSON.stringify(wowDestination)+
          ',"per_weight":'+quote.feePerWeight+',"mask":'+quote.feeMask+',"max_fee":'+maximum+',"restore_origin":'+String(origin)+'}';
        let bound:FollowerActor|undefined;
        const bind=(actor:FollowerActor):CreatedFollowerTerms=>{
        if(bound||current.recoveryTerms)return fail('capability');s.checkOwner();artifact.assertCurrent();bound=actor;
        const terms:CreatedFollowerTerms=Object.freeze({surface:ORDINARY_LEADER_BUILD_SURFACE,wallet:s.wallet,walletScope32:current.descriptor.walletScope32,gate:WalletKeystore.privacySpendGateFor(s.wallet,s.pair.privacy),source,native:actor,
          transport:Object.freeze({pair:s.pair,client:api,signal:s.controller.signal,assertCurrent(){s.checkOwner();artifact.assertCurrent();},trackTerminal:(terminal:Promise<void>)=>s.trackTerminal(terminal)}),
          policyJson,negotiatedFeeRateCeiling:wowFeeRate,maxFee:maximum,feeMask:quote.feeMask,
          assertOwner(){s.checkOwner();artifact.assertCurrent();if(current.recoveryTerms!==terms||s.wallet!==wallet||!current.initialActive)return fail('capability');},
          action(){const action=current.recoveryAction;if(!action)return fail('capability');action.assertCurrent();return action;},
          claimRecoveryAction(digest:string){const claim=recoveryClaims.get(current);if(!claim)return fail('capability');return claim(digest);},
          captureBackupCodec(){return walletKeystore.captureNativeFollowerBackupCodec(s.wallet);}});
        current.recoveryTerms=terms;return terms;};
        check();if(native)bind(native);else current.bindRecoveryTerms=bind;
      }catch(error){const cleanup:unknown[]=[];try{await close();}catch(failure){cleanup.push(failure);}return throwFollowerFailure(error,cleanup);}
      finally{if(staged)s.endStage();current.busy=false;}
    }

/** Shared execution wrapper; both callers must already own the genuine native actor and Core child. */
function followerOwnedHandle(native:FollowerActor,current:FollowerOwner,managed:ReturnType<typeof manage>,p:OwnedJournalProposal,wallet:UnlockedWallet):OwnedInitialActiveFollowerHandle {
    const s=current.session,observe=()=>followerRead(()=>followerMetadata(native.observe(),current));observe();
    async function run<T>(action:FollowerAction,binding:string,label:string,work:(cap:object)=>Promise<string>,copy:(raw:string)=>T,msg3?:FollowerMsg3Exposure):Promise<T>{
      if(current.busy||s.controller.signal.aborted)return fail('busy');
      if(['prepare-connect','prepare-bid','materialize-bid','prepare-msg3','prepare-recovery'].includes(action))current.campaign?.assertCurrent();
      current.busy=true;let entered=false;
      try{
        await s.drain();s.checkOwner();foreground();s.foregroundEpoch.resume();const scope=s.foregroundEpoch.capture();
        const reviewed = current.reviewedBidPreparation;
        if (!reviewed || reviewed.foreground.signal !== scope.signal || !reviewed.remaining.delete(action)) {
          await confirmTradeStage(label,s,undefined,scope);
        }
        scope.assertCurrent();
        await authorizeOperation('send',s.wallet,label,scope.signal);scope.assertCurrent();s.checkOwner();
        const stage:FollowerStage={owner:current,action,binding,deadline:s.beginStage(action,binding),foreground:scope,claimed:false};current.active=stage;
        const cap=Object.freeze({type:'foreground-follower-stage-capability'});followerStages.set(cap,stage);entered=true;
        try{const raw=await work(current.reverse?current.reverse.stageCapability(cap):cap),copied=copy(raw);
          const result=followerExpose(copied,s,stage,msg3&&!current.msg3Exposed?msg3.until:undefined,action==='retain-ltc-evidence'&&!current.snapshotExposed);
          if(msg3)current.msg3Exposed??=msg3;
          if(action==='retain-ltc-evidence')current.snapshotExposed=true;
          return result;
        }finally{followerStages.delete(cap);}
      }catch(error){
        const cleanup:unknown[]=[];if(entered){try{await managed.close();}catch(failure){cleanup.push(failure);}}
        return throwFollowerFailure(error,cleanup);
      }
      finally{delete current.active;s.endStage();current.busy=false;}
    }
    async function recoveryAction<T>(kind:FollowerFundingActionScope['kind'],label:string,work:()=>Promise<T>,description?:string,authorization:'spend'|'observe'='spend',newBroadcast=false):Promise<T>{
      if(!current.initialActive||!current.recoveryTerms||current.busy||s.controller.signal.aborted
        ||authorization==='observe'&&!['observe-deposit','observe-claim-credit'].includes(kind))return fail('capability');
      let watch = kind === 'prepare-recovery' ? current.watchConsent : undefined;
      const checkWatchOwner = () => {
        if (watch && (current.watchConsent !== watch || current.reverse || current.campaign ||
            current.ownerSession32 !== watch.ownerSession32 || current.offerDigest32 !== watch.offerDigest32 ||
            !watch.backend.sameDestination())) return fail('capability');
      };
      const checkWatch = () => {
        checkWatchOwner();
        if (watch && !watch.backend.current()) return fail('backend');
      };
      current.busy=true;let capability:object|undefined,staged=false,preparingDeposit=false;
      let reviewingWatch=false;
      try{
        await s.drain();s.checkOwner();foreground();s.foregroundEpoch.resume();const scope=s.foregroundEpoch.capture();
        if(authorization==='spend'){
          const approved = current.approvedFunding;
          const coveredAction = (kind === 'broadcast-wow' && newBroadcast)
            || kind === 'prepare-claim' || kind === 'dispatch-claim';
          const checkApproval = () => {
            if (approved && coveredAction && (approved.terms !== current.recoveryTerms
              || approved.operation32 !== current.wowDepositOperation32
              || approved.receiveAddress !== s.wallet.addresses[s.pair.utxo])) return fail('capability');
          };
          checkApproval();
          checkWatchOwner();
          if (watch && !watch.backend.current()) {
            // A credential refresh can occur while the peer lock confirms. Only explicit
            // consent can attach this original offer to the new authenticated session.
            reviewingWatch=true;
            const refreshed=api.captureAuthenticatedBackend();
            if (!refreshed || refreshed.url!==watch.backend.url) return fail('backend');
            await confirmTradeStage('Review swap deposit access',s,
              `Your sign-in changed. Allow ${refreshed.url} to use this swap’s joint view key to see its ${s.pair.privacy.toUpperCase()} deposits?`,scope);
            scope.assertCurrent();s.checkOwner();checkWatchOwner();
            if (!refreshed.current()) return fail('backend');
            watch=Object.freeze({...watch,backend:refreshed});
            current.watchConsent=watch;
            reviewingWatch=false;
          }
          checkWatch();
          if (!watch && (!approved || !coveredAction)) await confirmTradeStage(label,s,description,scope);
          scope.assertCurrent();
          await authorizeOperation('send',s.wallet,label,scope.signal);scope.assertCurrent();
          checkApproval();
        }
        s.checkOwner();
        const wall=clock(),mono=performance.now();
        if(!Number.isSafeInteger(wall)||!Number.isFinite(mono)||mono<0)return fail('clock');
        const deadline=Math.min(wall+30000,s.deadline*1000),monotonicDeadline=mono+Math.max(0,deadline-wall);
        let lastWall=wall,lastMono=mono;
        const action: FollowerFundingActionScope=Object.freeze({kind,signal:scope.signal,deadline,monotonicDeadline,assertCurrent(){
          if(current.recoveryAction!==action||!current.busy)return fail('capability');scope.assertCurrent();s.checkOwner();
          if(kind==='fund-wow'||newBroadcast)current.campaign?.assertCurrent();
          const nextWall=clock(),nextMono=performance.now();
          if(!Number.isSafeInteger(nextWall)||nextWall<lastWall||nextWall>=deadline||!Number.isFinite(nextMono)||nextMono<lastMono||nextMono>=monotonicDeadline)return fail('clock');
          lastWall=nextWall;lastMono=nextMono;scope.assertCurrent();
          checkWatch();
          if(current.recoveryAction!==action||!current.busy||s.controller.signal.aborted)return fail('capability');
        }});
        current.recoveryAction=action;
        const claim=(digest:string):object=>{
          action.assertCurrent();if(kind!=='prepare-recovery'||capability||current.active)return fail('capability');h32(digest);
          const deadline=s.beginStage('prepare-recovery',digest,Math.floor(action.deadline/1000));staged=true;
          const stage:FollowerStage={owner:current,action:'prepare-recovery',binding:digest,deadline,foreground:scope,claimed:false};
          current.active=stage;capability=Object.freeze({type:'foreground-follower-stage-capability'});followerStages.set(capability,stage);return current.reverse?current.reverse.stageCapability(capability):capability;
        };
        recoveryClaims.set(current,claim);action.assertCurrent();preparingDeposit=kind==='fund-wow';const result=await work();action.assertCurrent();return result;
      }catch(error){
        // No native recovery work has started while re-reviewing refreshed credentials.
        if(reviewingWatch)throw new TakerWatchReviewPending();
        const cleanup:unknown[]=[];try{await managed.close();}catch(failure){cleanup.push(failure);}return throwFollowerFailure(error,cleanup,preparingDeposit);
      }
      finally{if(capability)followerStages.delete(capability);recoveryClaims.delete(current);delete current.active;delete current.recoveryAction;if(staged)s.endStage();current.busy=false;}
    }
    async function economicAction(action:FollowerEconomicAction,label:string,frame?:Uint8Array):Promise<NativeFollowerEconomicResult>{
      if(!current.initialActive||!current.sibling||!current.recoveryHost||current.busy||s.controller.signal.aborted)return fail('capability');
      // Capture native facts before consent, while the original native owner is available.
      const sibling=current.sibling,owned=frame===undefined?undefined:followerWire(frame);
      let prepared:ReturnType<typeof captureFollowerRecoveryAction>;
      try{prepared=captureFollowerRecoveryAction(sibling,action,owned);}finally{owned?.fill(0);}
      return recoveryAction(action,label,async()=>{
        const raw=await executeFollowerRecoveryAction(sibling,prepared.reference);
        let metadata:NativeFollowerRecoveryMetadata,effect:NativeFollowerEconomicResult['effect']=null;
        if(action.startsWith('dispatch-')){
          const value=plain(followerJson(raw,64*1024),['schema','kind','wireDigest32','localId','outcome','metadataJson']);
          if(value.schema!==1||value.kind!==action.slice('dispatch-'.length)||!['submitted','unknown'].includes(String(value.outcome))
            ||value.wireDigest32!==prepared.preview.wireDigest32||value.localId!==prepared.preview.localId)return fail('artifact');
          metadata=nativeFollowerRecoveryMetadata(followerJson(value.metadataJson,16*1024));
          effect=Object.freeze({kind:value.kind as 'claim'|'swipe'|'wow-sweep',wireDigest32:followerHex(value.wireDigest32,32),localId:followerHex(value.localId,32),outcome:value.outcome as 'submitted'|'unknown'});
        }else metadata=nativeFollowerRecoveryMetadata(followerJson(raw,16*1024));
        if(metadata.wallet32!==current.descriptor.walletScope32||metadata.session32!==current.protocolSession32)return fail('artifact');
        return Object.freeze({metadata,effect});
      },swapApprovalDescription(action,s.pair),action==='observe-deposit'?'observe':'spend');
    }
    function withFollowerWowAdmission<T>(work:(admission:WowSpendAdmission)=>Promise<T>):Promise<T>{
      const action=current.recoveryAction;if(!action)return Promise.reject(new ProtocolOwnerRefusal('capability'));
      const task=Promise.resolve().then(async()=>{
        let admission:WowSpendAdmission|undefined,result:T|undefined,failed=false,primary:unknown;
        const cleanup:unknown[]=[];
        try{
          action.assertCurrent();if(current.recoveryAction!==action)return fail('capability');
          const remaining = Math.max(0, Math.floor(Math.min(
            action.deadline - clock(), action.monotonicDeadline - performance.now(),
          )));
          const signal = AbortSignal.any([s.controller.signal, action.signal, AbortSignal.timeout(remaining)]);
          admission = await walletKeystore.beginPrivacySpend(s.wallet, s.pair.privacy, signal);
          action.assertCurrent();if(current.recoveryAction!==action)return fail('capability');
          result=await work(admission);action.assertCurrent();
        }catch(error){failed=true;primary=error;}
        finally{if(admission)try{await admission.close();}catch(error){cleanup.push(error);}}
        if(failed){if(cleanup.length)return throwFollowerFailure(primary,cleanup);throw primary;}
        if(cleanup.length)return throwFollowerFailure(new ProtocolOwnerRefusal('retirement'),cleanup);
        return result as T;
      });
      // Original controller close owns a late acquisition and its complete retirement.
      s.trackTerminal(task);return task;
    }
    function prepareWowDeposit(continueThroughClaim = false):Promise<WowSpendOperationSummary>{
      if(!current.initialActive||!current.sibling||!current.recoveryHost||current.wowDepositOperation32)return Promise.reject(new ProtocolOwnerRefusal('capability'));
      const terms = current.recoveryTerms;
      const receiveAddress = continueThroughClaim ? s.wallet.addresses[s.pair.utxo] : undefined;
      if (continueThroughClaim && (!terms || !receiveAddress)) return Promise.reject(new ProtocolOwnerRefusal('wallet'));
      const privacy = s.pair.privacy.toUpperCase(), utxo = s.pair.utxo.toUpperCase();
      const description = continueThroughClaim && terms
        ? `Pay ${amount(current.reverse ? p.amount_from : p.amount_to,s.pair.privacyDecimals)} ${privacy}. Maximum deposit fee ${amount(terms.maxFee,s.pair.privacyDecimals)} ${privacy}. After the signed recovery file is verified, broadcast this deposit and claim the agreed ${amount(current.reverse ? p.amount_to : p.amount_from,s.pair.utxoDecimals)} ${utxo} to ${receiveAddress}. Your wallet password settings still apply.`
        : swapApprovalDescription('sign-deposit',s.pair);
      return recoveryAction('fund-wow',continueThroughClaim ? 'Approve funding and claim' : `Prepare the exact ${privacy} swap deposit`,async()=>{
        const sibling=current.sibling!;await refreshFollowerFunding(sibling);
        return withFollowerWowAdmission(async admission=>{
          const gate=WalletKeystore.privacySpendGateFor(s.wallet,s.pair.privacy),binding=createNativeFollowerWowFundingBinding(sibling,admission);
          const reserved=await gate.reserveFollower(admission,binding);
          current.wowDepositOperation32=reserved.summary.operation32;
          await completeFollowerC1Reservation(sibling,admission,reserved.reference);
          const signed=await gate.prepareFollowerAndSignExact(admission,reserved.reference,binding);
          await completeFollowerSignedDeposit(sibling,admission,reserved.reference);
          current.wowDepositSigned=true;
          if (continueThroughClaim && terms && receiveAddress && signed.operation32 === current.wowDepositOperation32) {
            current.approvedFunding = Object.freeze({terms, operation32:signed.operation32, receiveAddress});
          }
          return signed;
        });
      },description);
    }
    function broadcastWowDeposit():Promise<WowSignedBroadcastSummary>{
      if(!current.initialActive||!current.sibling||!current.recoveryHost||!current.wowDepositOperation32||!current.wowDepositSigned||current.wowDepositBroadcastStarted)return Promise.reject(new ProtocolOwnerRefusal('capability'));
      return recoveryAction('broadcast-wow',`Broadcast the retained ${s.pair.privacy.toUpperCase()} swap deposit`,async()=>{
        const sibling=current.sibling!;await refreshFollowerFunding(sibling);
        return withFollowerWowAdmission(async admission=>{
          const gate=WalletKeystore.privacySpendGateFor(s.wallet,s.pair.privacy),binding=createNativeFollowerWowFundingBinding(sibling,admission);
          const reference=await gate.resumeFollower(admission,binding,current.wowDepositOperation32!);
          current.wowDepositBroadcastStarted=true;
          return gate.broadcastFollowerSignedOnce(admission,reference,binding);
        });
      },swapApprovalDescription('send-deposit',s.pair),'spend',true);
    }
    function reconcileWowDeposit():Promise<WowSignedBroadcastSummary>{
      if(!current.initialActive||!current.sibling||!current.recoveryHost||!current.wowDepositOperation32)return Promise.reject(new ProtocolOwnerRefusal('capability'));
      return recoveryAction('broadcast-wow',`Check the retained ${s.pair.privacy.toUpperCase()} deposit outcome without resubmitting`,async()=>{
        const sibling=current.sibling!;await refreshFollowerFunding(sibling);
        return withFollowerWowAdmission(async admission=>{
          const gate=WalletKeystore.privacySpendGateFor(s.wallet,s.pair.privacy),binding=createNativeFollowerWowFundingBinding(sibling,admission);
          const reference=await gate.resumeFollower(admission,binding,current.wowDepositOperation32!);
          return gate.reconcileFollowerSignedAttempt(admission,reference,binding);
        });
      },swapApprovalDescription('check-deposit-outcome',s.pair));
    }
    const configureRecovery=(maximum:string):Promise<void>=>{
      if(current.reverse){s.checkOwner();if(current.busy||!current.recoveryTerms||current.recoveryTerms.maxFee!==maximum)return Promise.reject(new ProtocolOwnerRefusal('capability'));current.recoveryTerms.assertOwner();return Promise.resolve();}
      return configureFollowerRecovery(current,p,wallet,()=>managed.close(),maximum,native);};
    const ack=(value:Uint8Array)=>followerRead(()=>followerCandidate(native.inspectAck(value),'ack',s) as NativeFollowerAck);
    const candidate=(parts:readonly Uint8Array[])=>followerRead(()=>followerCandidate(native.inspectAcceptCandidate(parts[0]!,parts.slice(1)),'accept',s) as NativeFollowerCandidate);
    const handle=Object.freeze({
      observe,
      prepareConnectOnce(){const m=observe();if(!m.prepareConnectBinding32)return Promise.reject(new ProtocolOwnerRefusal('capability'));return run('prepare-connect',m.prepareConnectBinding32,'Prepare your connection request',cap=>native.prepareConnectOnce(cap),raw=>followerFrame(raw,'connect',s));},
      inspectAck(value:Uint8Array){return ack(followerWire(value));},
      acceptAckOnce(value:Uint8Array){const owned=followerWire(value),checked=ack(owned);return run('prepare-bid',checked.digest32,'Verify the maker’s reply and start your bid',cap=>native.acceptAckOnce(cap,owned),()=>observe());},
      materializeBid(){const m=observe();if(!m.materializeBidBinding32)return Promise.reject(new ProtocolOwnerRefusal('capability'));
        return run('materialize-bid',m.materializeBidBinding32,'Prepare your bid and its proofs',cap=>native.materializeBid(cap),raw=>{
          const v=plain(followerJson(raw),['schema','tag','frames','fundingReady']);
          if(v.schema!==1||v.tag!=='bid-bundle'||v.fundingReady!==false||!Array.isArray(v.frames)||v.frames.length!==5)return fail('artifact');
          const frames=v.frames.map((frame,index)=>followerFrame(frame,index===0?'bid':'split',s));
          return Object.freeze({schema:1 as const,tag:'bid-bundle' as const,frames:Object.freeze(frames),fundingReady:false as const});
        });},
      inspectLeaderMessage(value:Uint8Array){return followerRead(()=>{
        const owned=followerWire(value),v=plain(followerJson(native.inspectLeaderMessage(owned)),['kind','frameDigest32','messageId28','bidId28','parentId28','sequence','validUntil']);
        if(!['accept','split'].includes(String(v.kind))||(v.kind==='accept'?v.sequence!==null:!Number.isInteger(v.sequence)||Number(v.sequence)<1||Number(v.sequence)>4)
          ||v.frameDigest32!==bytesToHex(sha256(owned)))return fail('artifact');
        h32(v.frameDigest32);for(const key of ['messageId28','bidId28','parentId28'])followerHex(v[key],28);
        return followerExpose(Object.freeze({...v}) as unknown as NativeLeaderMessage,s);
      });},
      inspectAcceptCandidate(accept:Uint8Array,splits:readonly Uint8Array[]){return candidate(followerParts(accept,splits));},
      prepareRefundOnce(accept:Uint8Array,splits:readonly Uint8Array[]){const parts=followerParts(accept,splits),input32=followerPartsDigest(parts);
        let msg3=current.msg3Exposed;
        if(msg3){if(msg3.input32!==input32)return Promise.reject(new ProtocolOwnerRefusal('peer'));}
        else{const checked=candidate(parts);msg3={input32,binding32:checked.digest32,until:followerDeadline(checked.validUntil)};}
        return run('prepare-msg3',msg3.binding32,'Prepare the matching recovery transaction',cap=>native.prepareRefundOnce(cap,parts[0]!,parts.slice(1)),raw=>followerFrame(raw,'msg3',s),msg3);},
      retainLockSpend(value:Uint8Array){if(!current.initialActive)return Promise.reject(new ProtocolOwnerRefusal('capability'));
        const wire=followerWire(value);return run('retain-msg4',bytesToHex(sha256(wire)),'Verify the matching lock transaction',cap=>native.retainLockSpend(cap,wire),raw=>followerLockSpend(raw,current));},
      ltcLockEvidenceRequest(){if(!current.initialActive||current.busy)return fail('capability');
        return followerRead(()=>followerLtcRequest(native.ltcLockEvidenceRequest(),s));},
      retainLtcLockEvidenceOnce(raw:string){if(!current.initialActive)return Promise.reject(new ProtocolOwnerRefusal('capability'));
        if(typeof raw!=='string'||raw.length===0||raw.length>256*1024||encoder.encode(raw).length>256*1024)return Promise.reject(new ProtocolOwnerRefusal('arguments'));
        return run('retain-ltc-evidence',bytesToHex(sha256(encoder.encode(raw))),`Verify the historical ${s.pair.utxo.toUpperCase()} observation`,cap=>native.retainLtcLockEvidenceOnce(cap,raw),text=>followerLtcSnapshot(text,current));},
      configureRecovery,prepareWowDeposit,broadcastWowDeposit,reconcileWowDeposit,
      observeDeposit(){return economicAction('observe-deposit',`Check the ${s.pair.privacy.toUpperCase()} swap deposit`);},
      observeClaimCredit(){return recoveryAction('observe-claim-credit',`Check received ${s.pair.utxo.toUpperCase()}`,()=>observeFollowerClaimCredit(current.sibling!),undefined,'observe');},
      prepareClaim(msg5:Uint8Array){return economicAction('prepare-claim',`Prepare the ${s.pair.utxo.toUpperCase()} swap claim`,msg5);},
      prepareSwipe(){return economicAction('prepare-swipe',`Prepare the ${s.pair.utxo.toUpperCase()} recovery transaction`);},
      prepareSweep(){return economicAction('prepare-sweep',`Prepare the ${s.pair.privacy.toUpperCase()} recovery transaction`);},
      signSweep(){return economicAction('sign-sweep',`Sign the exact ${s.pair.privacy.toUpperCase()} recovery transaction`);},
      dispatchClaim(){return economicAction('dispatch-claim',`Broadcast the retained ${s.pair.utxo.toUpperCase()} swap claim`);},
      dispatchSwipe(){return economicAction('dispatch-swipe',`Broadcast the retained ${s.pair.utxo.toUpperCase()} recovery transaction`);},
      dispatchWowSweep(){return economicAction('dispatch-wow-sweep',`Broadcast the retained ${s.pair.privacy.toUpperCase()} recovery transaction`);},
      prepareRecovery(){return recoveryAction('prepare-recovery','Prepare the swap recovery checkpoint',async()=>{
        if(!current.sibling||current.recoveryHost)return fail('capability');
        const prepared=await prepareFixedFollowerRecovery(current.sibling);current.recoveryHost=prepared.host;
      },"Your selected backend will receive this swap's joint view key to scan its deposit. Spending keys stay on this device. Funding requires separate approval.");},
      // The second save is intentional: after signing, the file must also hold the signed deposit so it can claim or refund.
      prepareRecoveryBackupFile(folder?: FollowerBackupFolder){const updated=current.wowDepositSigned===true;return recoveryAction('export-recovery-backup',updated?'Save the updated swap recovery':'Save encrypted swap recovery',async()=>{
        if(!current.sibling||!current.recoveryHost)return fail('capability');
        if(current.recoveryFile){if(followerRecoveryBackupFileView(current.recoveryFile).phase!=='verified')return fail('capability');await closeFollowerRecoveryBackupFile(current.recoveryFile);delete current.recoveryFile;}
        current.recoveryFile=await prepareFollowerRecoveryBackupFile(current.sibling,folder);
      },updated?`This second copy adds your signed ${s.pair.privacy.toUpperCase()} deposit, so the file can claim or refund once the lock is sent. Keep this copy. It replaces the first.`:undefined);},
      async saveRecoveryBackupFile(){if(!current.recoveryFile)return fail('capability');await saveFollowerRecoveryBackupFile(current.recoveryFile);},
      async reopenRecoveryBackupFile(){if(!current.recoveryFile)return fail('capability');await reopenFollowerRecoveryBackupFile(current.recoveryFile);},
      verifyRecoveryBackupFile(){return recoveryAction('verify-recovery-backup','Verify encrypted swap recovery',async()=>{
        if(!current.sibling||!current.recoveryFile)return fail('capability');await verifyFollowerRecoveryBackupFile(current.sibling,current.recoveryFile);
      });},
      recoveryBackupFileView(){return current.recoveryFile?followerRecoveryBackupFileView(current.recoveryFile):Object.freeze({phase:'not-prepared',platform:null});},
      close:async()=>{const results=await Promise.allSettled([current.recoveryFile?closeFollowerRecoveryBackupFile(current.recoveryFile):Promise.resolve(),managed.close()]);if(results.some(result=>result.status==='rejected'))return fail('retirement');},
    });
    current.factoryForeground.assertCurrent();s.checkOwner();return handle;
}


type ReverseLeaderDescriptor=Omit<JournalDescriptor,'codec'|'direction'>&Readonly<{codec:'owned-reverse-request-v1';direction:Extract<NativePairDirection,`${NativePrivacyAsset}-for-${NativeUtxoAsset}`>}>;
export type NativeReverseMakerProposal=OwnedJournalProposal&Readonly<{protocol_version:'8';coin_from:'6'|'9';coin_to:'2'|'3';swap_type:'5';lock_type:'2';message_nets:'nostr'}>;
export interface NativeReverseOwnerView {
 readonly schema:1;readonly origin:'reverse-maker-follower-v1'|'reverse-requester-leader-v1';readonly direction:Extract<NativePairDirection,`${NativePrivacyAsset}-for-${NativeUtxoAsset}`>;readonly protocolRole:'follower'|'leader';
 readonly economicAmounts:Readonly<{ltcAtoms:string;wowAtoms:string}>;readonly offerAmounts:Readonly<{coinFrom:'6'|'9';coinTo:'2'|'3';amountFrom:string;amountTo:string}>;
 readonly phase:string;readonly validUntil:number;
}
export interface ReversePublicationLease {assertCurrent():void;close():void}
export interface OwnedReverseMakerHandle {
 observe():NativeReverseOwnerView;transportBinding():Readonly<{offerEventId32:string|null;peerAuthor32:string|null}>;
 authorizePublication(frames:readonly NativeMakerCachedFrame[]):Promise<Readonly<ReversePublicationLease>>;
 prepareOfferOnce(recipient:string):Promise<OwnedMessagingFrame>;inspectConnect(wire:Uint8Array):NativePeerCandidate;
 answerConnectOnce(wire:Uint8Array):Promise<OwnedMessagingFrame>;configureRecovery(maxWowFeeAtoms:string):Promise<void>;
 inspectIntent(wire:Uint8Array):Readonly<{digest32:string;bidId28:string;validUntil:number}>;
 acceptIntentOnce(wire:Uint8Array):Promise<OwnedInitialActiveFollowerHandle>;close():Promise<void>;
}
export interface NativeReverseOffer extends Omit<NativeFollowerOffer,'proposal'> {readonly proposal:Omit<NativeReverseMakerProposal,'deadline'>}
function reverseProposal(input:unknown,peer=false):NativeReverseMakerProposal {
 const row=plain(input,proposalKeys),copy=Object.fromEntries(proposalKeys.map(key=>[key,row[key]]));
 for(const key of digits)uint(copy[key]);
 const selected=nativeChainPair(copy.coin_from,copy.coin_to);
 if(copy.protocol_version!=='8'||selected.utxoFirst||copy.swap_type!=='5'||copy.lock_type!=='2'||copy.message_nets!=='nostr'
  ||!nativeOfferAmountsAccepted(selected.pair,uint(copy.amount_to),uint(copy.amount_from))
  ||(peer?uint(copy.min_bid_amount)===0n||uint(copy.min_bid_amount)>uint(copy.amount_from):copy.min_bid_amount!==copy.amount_from)||uint(copy.time_valid)<600n||uint(copy.time_valid)>172800n||uint(copy.lock_value)<7200n||uint(copy.lock_value)>345600n
  ||uint(copy.fee_from)===0n||uint(copy.fee_to)===0n||uint(copy.deadline)>8640000000000n)return fail('arguments');
 return Object.freeze(copy) as NativeReverseMakerProposal;
}
function reverseView(raw:unknown,p:NativeReverseMakerProposal,s:Session,participant:'maker'|'requester'):NativeReverseOwnerView {
 const row=plain(followerJson(raw,4096),['schema','origin','direction','protocolRole','economicAmounts','offerAmounts','phase','validUntil']);
 const economic=plain(row.economicAmounts,['ltcAtoms','wowAtoms']),offered=plain(row.offerAmounts,['coinFrom','coinTo','amountFrom','amountTo']);
 if(row.schema!==1||row.origin!==(participant==='maker'?'reverse-maker-follower-v1':'reverse-requester-leader-v1')||row.direction!==`${nativeChainPair(p.coin_from,p.coin_to).pair.privacy}-for-${nativeChainPair(p.coin_from,p.coin_to).pair.utxo}`
  ||row.protocolRole!==(participant==='maker'?'follower':'leader')||economic.ltcAtoms!==p.amount_to||economic.wowAtoms!==p.amount_from
  ||offered.coinFrom!==p.coin_from||offered.coinTo!==p.coin_to||offered.amountFrom!==p.amount_from||offered.amountTo!==p.amount_to
  ||typeof row.phase!=='string'||!(participant==='maker'?['fresh','offered','acknowledged','handed-off']:['fresh','connected','acknowledged','handed-off']).includes(row.phase))return fail('artifact');
 const until=followerDeadline(row.validUntil);if(until!==s.deadline||s.checkOwner()>=until)return fail('clock');
 return Object.freeze({...row,economicAmounts:Object.freeze({...economic}),offerAmounts:Object.freeze({...offered}),validUntil:until}) as unknown as NativeReverseOwnerView;
}
function reverseTransport(raw:unknown,s:Session):Readonly<{offerEventId32:string|null;peerAuthor32:string|null}> {
 const row=plain(followerJson(raw,1024),['offerEventId32','peerAuthor32']);for(const key of ['offerEventId32','peerAuthor32'])if(row[key]!==null)h32(row[key]);
 s.checkOwner();return Object.freeze({...row}) as Readonly<{offerEventId32:string|null;peerAuthor32:string|null}>;
}
/** Inspect only through the selected native reverse codec. No owner or funding admission is created. */
export async function inspectNativeReverseOffer(input:Uint8Array):Promise<NativeReverseOffer> {
 const wire=followerWire(input),wasm=await artifact();if(typeof wasm.PlatformReverseRequester?.inspectOffer!=='function')return fail('artifact');
 const row=plain(followerJson(wasm.PlatformReverseRequester.inspectOffer(wire)),['schema','kind','digest32','eventId32','offerId28','sender33','route32','validUntil','proposal']);
 if(row.schema!==1||row.kind!=='offer'||row.digest32!==bytesToHex(sha256(wire)))return fail('artifact');
 for(const key of ['digest32','eventId32','route32'])h32(row[key]);followerHex(row.offerId28,28);followerHex(row.sender33,33);
 const until=followerDeadline(row.validUntil),decoded=plain(row.proposal,proposalKeys.filter(key=>key!=='deadline'));
 const p=reverseProposal({...decoded,deadline:String(until)},true),{deadline:_deadline,...proposal}=p;
 const now=clock();if(!Number.isSafeInteger(now)||now<0||Math.floor(now/1000)>=until)return fail('clock');
 return Object.freeze({...row,proposal:Object.freeze(proposal)}) as unknown as NativeReverseOffer;
}
function reverseSelected(participant:'maker'|'requester',pair:Readonly<NativeChainPair>=LEGACY_NATIVE_CHAIN_PAIR) {
 const surface=ORDINARY_LEADER_BUILD_SURFACE;
 const initial=participant==='maker'?currentOrdinaryReverseMakerAdmission(surface,pair):currentOrdinaryReverseRequesterAdmission(surface,pair);
 const historical=participant==='maker'?currentHistoricalReverseMakerSupport(surface,pair):currentHistoricalReverseRequesterSupport(surface,pair);
 if(!initial||!historical||canonicalJson(initial.source)!==canonicalJson(historical.source)
  ||!LTC_SPEND_LEDGER_INSTALLATION_ENABLED||!WOW_SPEND_LEDGER_INSTALLATION_ENABLED)return fail('capability');
 return Object.freeze({surface,pair,initial,historical});
}
async function reverseSource(participant:'maker'|'requester',selected:ReturnType<typeof reverseSelected>,wallet:UnlockedWallet) {
 const source=await settlementBackupArtifact(selected.pair),identity=canonicalJson(selected.historical),{configuration}=await import('@smirk/internal/native-swap-product-config');
 if(!configuration.enabled||configuration.metadata.selector!==REVERSE_PRODUCT_SELECTOR)return fail('artifact');
 if(selected.surface==='desktop'){
  if(participant==='maker')await walletKeystore.prepareOrdinaryReverseMakerDesktopContext(wallet);else await walletKeystore.prepareOrdinaryReverseRequesterDesktopContext(wallet);
 }
 const current=()=>{
  walletKeystore.assertUnlockedWallet(wallet);source.assertCurrent();
  const policy=participant==='maker'?currentHistoricalReverseMakerSupport(selected.surface,selected.pair):currentHistoricalReverseRequesterSupport(selected.surface,selected.pair);
  if(!policy||canonicalJson(policy)!==identity||['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'].some(key=>policy.source[key as keyof typeof policy.source]!==source.value[key as keyof typeof source.value]))return fail('artifact');
  if(policy.surface==='desktop'){
   if(participant==='maker')WalletKeystore.assertOrdinaryReverseMakerDesktopContext(wallet,policy,storage);else WalletKeystore.assertOrdinaryReverseRequesterDesktopContext(wallet,policy,storage);
  }else if(typeof location==='undefined'||!extensionPageOk(policy.extensionId,chrome.runtime)
   ||chrome.runtime.getManifest().manifest_version!==3||typeof window==='undefined'||window.top!==window)return fail('artifact');
 };
 current();return Object.freeze({source,current});
}
function reverseWalletIdentity(s:Session) {
 const seed=s.wallet.seed;if(!(seed instanceof Uint8Array)||seed.length!==64||bytesToHex(sha256(sha256(seed)))!==s.wallet.fingerprint)return fail('wallet');
 const wallet=sha256(concatBytes(d('Smirk/native-wallet-scope/v1'),sha256(sha256(seed)),new Uint8Array([1])));
 if(issued.size>=64)return fail('capability');let id:Uint8Array;try{id=crypto.getRandomValues(new Uint8Array(32));}catch{return fail('entropy');}
 const approvalID32=bytesToHex(id);if(!id.some(Boolean)||issued.has(approvalID32))return fail('entropy');issued.add(approvalID32);
 const session32=bytesToHex(sha256(concatBytes(d('Smirk/native-reverse-owner/session/v1'),wallet,id,s.backend,u64(s.generation),u64(BigInt(s.deadline)))));
 const key=deriveBip84KeyAt(deriveBip84AccountXpub(seed,s.pair.utxo==='btc'?0:2),0,0);if(key.privateKey!==undefined)return fail('wallet');const target=p2wpkh(key.publicKey,utxoLedgerNetwork(s.pair.utxo));
 if(target.address!==s.wallet.addresses[s.pair.utxo]||target.script.length!==22||target.script[0]!==0||target.script[1]!==20)return fail('wallet');
 return Object.freeze({walletScope32:bytesToHex(wallet),approvalID32,session32,destination20:bytesToHex(target.script.slice(2)),
  root:hkdf(sha256,seed,wallet,concatBytes(d('Smirk/native-wallet-root/v1'),wallet),32)});
}
/** Exact issued frames and a short live owner lease, separate from preparation and spending consent. */
function reversePublication(s:Session,relays:readonly string[],current:()=>void) {
 const cache=new MakerFrames();let stage:NativeMakerPublication|undefined,active:Readonly<ReversePublicationLease>|undefined,pending=false;
 const clear=()=>{active?.close();cache.clear();};s.controller.signal.addEventListener('abort',clear,{once:true});
 return Object.freeze({assertIdle(){current();if(pending||active)return fail('busy');},remember(next:NativeMakerPublication,frames:readonly NativeMakerCachedFrame[]){current();if(pending||active)return fail('busy');cache.remember(next,frames);stage=next;},
  async authorize(frames:readonly NativeMakerCachedFrame[]):Promise<Readonly<ReversePublicationLease>>{
   current();if(pending||active||!stage)return fail('busy');pending=true;let retained:readonly NativeMakerCachedFrame[]=[];
   try{
    const selected=stage;const scope=s.foregroundEpoch.capture();retained=cache.take(selected,frames,s.checkOwner());
    const commitments=retained.map(frame=>({eventId:frame.eventId,digest32:bytesToHex(sha256(frame.wire)),expires:frame.expires,semanticDeadline:frame.semanticDeadline}));
    await confirmTradeStage(`Publish the cached ${selected} messages`,s,`Send these exact encrypted messages to the selected relays. No transaction is broadcast. Relays: ${relays.join(', ')}. Message commitments: ${JSON.stringify(commitments)}.`,scope);
    scope.assertCurrent();current();await authorizeSwapSettlement(s.wallet,`Publish the approved cached ${selected} messages to the selected relays.`,scope.signal);
    scope.assertCurrent();current();for(const copy of cache.take(selected,retained,s.checkOwner()))copy.wire.fill(0);
    const wall=clock(),mono=performance.now(),until=Math.min(wall+30000,s.deadline*1000,...retained.map(frame=>Math.min(frame.expires,frame.semanticDeadline)*1000));
    if(!Number.isSafeInteger(wall)||!Number.isFinite(mono)||mono<0||until<=wall)return fail('clock');
    let closed=false,lastWall=wall,lastMono=mono;const timer=setTimeout(()=>lease.close(),until-wall);
    const lease:Readonly<ReversePublicationLease>=Object.freeze({assertCurrent(){
     if(closed||active!==lease)return fail('capability');scope.assertCurrent();current();const now=clock(),tick=performance.now();
     if(!Number.isSafeInteger(now)||now<lastWall||now>=until||!Number.isFinite(tick)||tick<lastMono||tick-mono>=until-wall)return fail('clock');lastWall=now;lastMono=tick;
     for(const copy of cache.take(selected,retained,s.checkOwner()))copy.wire.fill(0);
    },close(){if(closed)return;closed=true;clearTimeout(timer);if(active===lease)active=undefined;for(const frame of retained)frame.wire.fill(0);}});
    active=lease;lease.assertCurrent();return lease;
   }catch(error){active?.close();for(const frame of retained)frame.wire.fill(0);throw error;}finally{pending=false;}
  },clear});
}


/** Normal reverse maker. Closed source selection is checked before wallet prompts, enrollment or entropy. */
export async function createNativeReverseMaker(input:unknown,relayUrls:readonly string[],discoveryRecipient:string,cancelSignal?:AbortSignal):Promise<OwnedReverseMakerHandle> {
 if(!anyOrdinaryPairSource('reverse-maker'))return fail('capability');
 const p=reverseProposal(input),selected=reverseSelected('maker',nativeChainPair(p.coin_from,p.coin_to).pair),relays=nativeMakerRelaySelection(relayUrls);
 if(typeof discoveryRecipient!=='string'||!/^(02|03)[0-9a-f]{64}$/.test(discoveryRecipient)||cancelSignal!==undefined&&!(cancelSignal instanceof AbortSignal))return fail('arguments');
 if(cancelSignal?.aborted)return fail('canceled');assertOrdinaryReverseMakerTerms(selected.initial,p,selected.initial.limits.wowDepositFeeAtoms);
 const wallet=walletKeystore.getUnlocked();walletKeystore.assertUnlockedWallet(wallet);
 const source=await reverseSource('maker',selected,wallet);source.current();
 const s=await capture(followerDeadline(p.deadline),true,nativeChainPair(p.coin_from,p.coin_to).pair);let cap:ReverseOwnerCapability|undefined,native:import('@smirk/internal/protocol-owner-wasm').PlatformReverseMaker|undefined;
 let managed:ReturnType<typeof manage>|undefined,childManaged:ReturnType<typeof manage>|undefined,root:Uint8Array|undefined,child:OwnedInitialActiveFollowerHandle|undefined,childNative:FollowerActor|undefined,closing:Promise<void>|undefined;
 let follower:FollowerOwner|undefined,busy=false,stage:Readonly<{inner:object;scope:NativeSwapForegroundScope;action:string;binding:string;deadline:number}>|undefined,claimed=false;
 const scopes=new WeakMap<object,NonNullable<typeof stage>>();let offerDigest32:string|undefined;
 const current=()=>{s.checkOwner();source.current();if(s.wallet!==wallet)return fail('wallet');};
 const close=():Promise<void>=>{
  if(closing)return closing;
  let resolve!:()=>void,reject!:(e:unknown)=>void;closing=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
  cancelSignal?.removeEventListener('abort',abort);s.controller.signal.removeEventListener('abort',abort);s.dispose();root?.fill(0);
  const work:Promise<unknown>[]=[];const add=(fn:()=>unknown)=>{try{work.push(Promise.resolve(fn()));}catch(error){work.push(Promise.reject(error));}};
  if(child)add(()=>child!.close());else if(childManaged)add(()=>childManaged!.close());else if(childNative)add(async()=>{const failures:unknown[]=[];try{await childNative!.close();}catch(error){failures.push(error);}try{childNative!.free();}catch(error){failures.push(error);}if(failures.length)throw new AggregateError(failures,'Reverse follower retirement failed.');});if(managed)add(()=>managed!.close());else if(native)add(async()=>{const failures:unknown[]=[];try{await native!.close();}catch(error){failures.push(error);}try{native!.free();}catch(error){failures.push(error);}if(failures.length)throw new AggregateError(failures,'Reverse native owner retirement failed.');});
  if(cap)add(()=>retireReverseOwnerCapability(cap!));add(()=>s.drain());
  void Promise.allSettled(work).then(results=>{if(results.some(row=>row.status==='rejected'))reject(new ProtocolOwnerRefusal('retirement'));else resolve();});return closing;
 };
 const abort=()=>{void close().catch(()=>{});};s.controller.signal.addEventListener('abort',abort,{once:true});cancelSignal?.addEventListener('abort',abort,{once:true});
 try{
  if(cancelSignal?.aborted||s.wallet!==wallet)return fail('canceled');current();
  const fees = nativeSwapFees(p.amount_to, p.fee_to);
  if (!fees) return fail('arguments');
  await confirmTradeStage(`Approve offering ${s.pair.privacy.toUpperCase()} for ${s.pair.utxo.toUpperCase()}`,s,`Give ${amount(p.amount_from,s.pair.privacyDecimals)} ${s.pair.privacy.toUpperCase()} and receive ${amount(fees.netAtoms,s.pair.utxoDecimals)} ${s.pair.utxo.toUpperCase()} after a ${amount(fees.claimAtoms,s.pair.utxoDecimals)} ${s.pair.utxo.toUpperCase()} claim fee at ${p.fee_to} sat/kvB. Maximum ${s.pair.privacy.toUpperCase()} deposit fee ${amount(selected.initial.limits.wowDepositFeeAtoms,s.pair.privacyDecimals)} ${s.pair.privacy.toUpperCase()}. Preparing and publishing messages does not fund this trade.`);
  await authorizeOperation('send',wallet,`Prepare this exact ${s.pair.privacy.toUpperCase()} offer and protected swap records.`,s.foregroundEpoch.capture().signal);current();
  await ensureOrdinarySwapEnrollment(walletKeystore,wallet,current,s.pair);current();
  const wasm=await artifact();if(typeof wasm.PlatformReverseMaker?.fromOwner!=='function')return fail('artifact');await prepareNativeReverseOriginVerifier();current();
  const identity=reverseWalletIdentity(s);root=identity.root;
  const claim=JSON.stringify({schema:1,mode:'create-reverse-maker',walletScope32:identity.walletScope32,approvalID32:identity.approvalID32,backendIdentity32:bytesToHex(s.backend),session32:identity.session32,generation:String(s.generation),deadline:String(s.deadline),proposal:p,destination20:identity.destination20,offerWireHex:null,offerDigest32:null});
  const desc=deriveReverseMakerDescriptor(claim),descriptor=JSON.stringify(desc),parent=createProtocolBridgeHost(h32(desc.storeNamespace32),h32(identity.session32),s.generation,{signal:s.controller.signal,validUntil:s.deadline,now:()=>s.checkOwner(),assertCurrent:current});
  const checkStage=(expected:NonNullable<typeof stage>)=>{
   if(stage!==expected||!busy||!claimed)return fail('capability');expected.scope.assertCurrent();current();
   const now=s.assertStage(expected.action,expected.binding);if(now>=expected.deadline)return fail('clock');return now;
  };
  cap=createReverseMakerOwnerCapability({wallet,surface:selected.surface,claim,host:parent,root,assertCurrent:current,
   claimStage(inner,action,binding){
    const childStage=inner&&typeof inner==='object'?followerStages.get(inner):undefined;
    if(childStage){if(!follower||childStage.owner!==follower||!child)return fail('capability');const result=claimFollowerStage(inner,action,binding);return {...result,schema:1 as const};}
    const active=stage;if(!active||active.inner!==inner||active.action!==action||active.binding!==binding||claimed)return fail('capability');
    active.scope.assertCurrent();current();if(s.consumeStage(action,binding)!==active.deadline)return fail('capability');claimed=true;checkStage(active);
    const scope=Object.freeze({type:'reverse-maker-observation'});scopes.set(scope,active);
    return {schema:1,claim:JSON.stringify({schema:1,session32:identity.session32,generation:String(s.generation),descriptor,action,inputDigest32:binding,deadline:String(active.deadline)}),scope};},
   observeStage(scope){
    const childScope=scope&&typeof scope==='object'?followerScopes.get(scope):undefined;
    if(childScope){if(!follower||childScope.owner!==follower||!child)return fail('capability');return observeFollowerStage(scope);}
    const active=scope&&typeof scope==='object'?scopes.get(scope):undefined;if(!active)return fail('capability');
    const now=checkStage(active),mono=performance.now();if(!Number.isFinite(mono)||mono<0||mono>Number.MAX_SAFE_INTEGER)return fail('clock');
    return {schema:1,session32:identity.session32,generation:s.generation,action:active.action,inputDigest32:active.binding,now:BigInt(now),monotonicMs:BigInt(Math.floor(mono)),deadline:BigInt(active.deadline)};},
   followerTerms(actor){if(childNative||!follower||!follower.bindRecoveryTerms||stage?.action!=='accept-reverse-intent'||!claimed)return fail('capability');
    childNative=actor as FollowerActor;return follower.bindRecoveryTerms(childNative);}});
  try{native=wasm.PlatformReverseMaker.fromOwner(cap);}finally{root.fill(0);}
  managed=manage(native,s);current();
  const actor=native,ownerCap=cap;
  const observe=()=>{current();if(busy)return fail('busy');return reverseView(actor.observe(),p,s,'maker');};
  const binding=()=>{current();if(busy)return fail('busy');return reverseTransport(actor.transportBinding(),s);};
  const publication=reversePublication(s,relays,()=>{current();if(busy)return fail('busy');});
  const candidate=(input:Uint8Array,kind:'connect'|'intent')=>{
   current();if(busy)return fail('busy');const wire=followerWire(input),raw=kind==='connect'?actor.inspectConnect(wire):actor.inspectIntent(wire);
   const value=plain(followerJson(raw,1024),kind==='connect'?['schema','kind','digest32','validUntil']:['digest32','bidId28','validUntil']);
   if(value.digest32!==bytesToHex(sha256(wire))||kind==='connect'&&(value.schema!==1||value.kind!=='connect'))return fail('peer');
   const until=followerDeadline(value.validUntil);if(until>s.deadline||s.checkOwner()>=until)return fail('clock');if(kind==='intent')followerHex(value.bidId28,28);
   current();return Object.freeze({...value,digest32:String(value.digest32),validUntil:until});
  };
  async function run<T>(action:string,digest:string,label:string,work:(stage:object)=>Promise<unknown>,copy:(value:unknown)=>T):Promise<T>{
   current();if(busy)return fail('busy');publication.assertIdle();busy=true;let entered=false;
   try{
    await s.drain();current();foreground();s.foregroundEpoch.resume();const scope=s.foregroundEpoch.capture();
    await confirmTradeStage(label,s,undefined,scope);scope.assertCurrent();await authorizeOperation('send',wallet,label,scope.signal);scope.assertCurrent();current();
    const inner=Object.freeze({type:'reverse-maker-stage'}),deadline=s.beginStage(action,digest);stage={inner,scope,action,binding:digest,deadline};claimed=false;
    const scoped=createReverseMakerStageCapability(ownerCap,inner);entered=true;const raw=await work(scoped);scope.assertCurrent();checkStage(stage);const result=copy(raw);scope.assertCurrent();current();return result;
   }catch(error){const cleanup:unknown[]=[];if(entered)try{await close();}catch(failure){cleanup.push(failure);}return throwFollowerFailure(error,cleanup);}
   finally{stage=undefined;claimed=false;s.endStage();busy=false;}
  }
  const handle:OwnedReverseMakerHandle=Object.freeze({observe,transportBinding:binding,authorizePublication:publication.authorize,
   prepareOfferOnce(recipient:string){if(recipient!==discoveryRecipient)return Promise.reject(new ProtocolOwnerRefusal('arguments'));
    return run('prepare-offer',bytesToHex(sha256(encoder.encode(recipient))),`Prepare the exact ${s.pair.privacy.toUpperCase()} offer`,cap=>actor.prepareOfferOnce(cap,recipient),raw=>{
     // Publication cache is filled after the native stage has returned, with its exact bytes.
     const value=plain(typeof raw==='string'?followerJson(raw):raw,['schema','tag','wire','eventId','offerEvent','requestEvent','transcript','semanticDeadline','transportExpiresAt','validUntil','fundingReady','responderRetained']);
     const normalized={...value,semanticDeadline:followerDeadline(value.semanticDeadline),transportExpiresAt:followerDeadline(value.transportExpiresAt),validUntil:followerDeadline(value.validUntil)};
     const result=messagingFrame(normalized,'offer',s,s.deadline);offerDigest32=bytesToHex(sha256(result.wire));return result;
    }).then(result=>{publication.remember('offer',[{wire:result.wire,eventId:result.eventId,expires:result.transportExpiresAt,semanticDeadline:result.semanticDeadline}]);return result;});},
   inspectConnect(wire:Uint8Array){return candidate(wire,'connect') as unknown as NativePeerCandidate;},
   answerConnectOnce(input:Uint8Array){const wire=followerWire(input),checked=candidate(wire,'connect');
    return run('answer-connect',String(checked.digest32),'Accept this exact reverse connection',cap=>actor.answerConnectOnce(cap,wire),raw=>{
     const value=plain(typeof raw==='string'?followerJson(raw):raw,['schema','tag','wire','eventId','offerEvent','requestEvent','transcript','semanticDeadline','transportExpiresAt','validUntil','fundingReady','responderRetained']);
     return messagingFrame({...value,semanticDeadline:followerDeadline(value.semanticDeadline),transportExpiresAt:followerDeadline(value.transportExpiresAt),validUntil:followerDeadline(value.validUntil)},'ack',s,s.deadline);
    }).then(result=>{publication.remember('ack',[{wire:result.wire,eventId:result.eventId,expires:result.transportExpiresAt,semanticDeadline:result.semanticDeadline}]);return result;});},
   async configureRecovery(maximum:string){
    current();if(busy||follower)return fail('capability');const m=observe(),transport=binding();
    if(m.phase!=='acknowledged'||!offerDigest32||!transport.offerEventId32||!transport.peerAuthor32)return fail('capability');
    assertOrdinaryReverseMakerTerms(selected.initial,p,maximum);
    follower={session:s,ownerSession32:identity.session32,descriptor:desc as unknown as FollowerDescriptor,parent,claim,root:new Uint8Array(0),offerDigest32,
     factoryForeground:s.foregroundEpoch.capture(),initialActive:true,claimed:true,busy:false,snapshotExposed:false,reverse:Object.freeze({proposal:p,offerEventId32:transport.offerEventId32,peerAuthor32:transport.peerAuthor32,stageCapability:(inner:object)=>createReverseMakerStageCapability(ownerCap,inner)})};
    busy=true;try{await configureFollowerRecovery(follower,p,wallet,close,maximum);current();}finally{busy=false;}
   },
   inspectIntent(input:Uint8Array){return candidate(input,'intent') as unknown as Readonly<{digest32:string;bidId28:string;validUntil:number}>;},
   acceptIntentOnce(input:Uint8Array){const wire=followerWire(input),checked=candidate(wire,'intent');
    if(!follower?.bindRecoveryTerms||child)return Promise.reject(new ProtocolOwnerRefusal('capability'));
    return run('accept-reverse-intent',String(checked.digest32),'Accept this exact reverse swap intent',cap=>actor.acceptIntentOnce(cap,wire),raw=>{
     if(!childNative||raw!==childNative)return fail('capability');const owned=childNative,state=follower!;state.sibling=reverseOwnerChild(ownerCap);
     const metadata=followerJson(owned.observe()) as Record<string,unknown>;h32(metadata.session32);state.protocolSession32=metadata.session32 as string;
     childManaged=manage(owned,s);child=followerOwnedHandle(owned,state,childManaged,p,wallet);child.observe();return child;
    });},close});
  // The native phase, source and captured session must all survive construction.
  handle.observe();current();return handle;
 }catch(error){const cleanup:unknown[]=[];try{await close();}catch(failure){cleanup.push(failure);}return throwFollowerFailure(error,cleanup);}
 finally{root?.fill(0);if(closing)cancelSignal?.removeEventListener('abort',abort);}
}


export interface OwnedReverseLeaderContinuation {
 preview():Promise<OwnedLeaderFundingPreview>;materializeLeader():Promise<OwnedLeaderMessages>;
 inspectLeaderRecovery(wire:Uint8Array):NativePeerCandidate;
 authorizePublication(frames:readonly NativeMakerCachedFrame[]):Promise<Readonly<ReversePublicationLease>>;
 prepareLeaderRecovery(wire:Uint8Array):Promise<OwnedLeaderRecovery>;
 openExistingRecoveryCatalog():Promise<void>;enrollRecoveryCatalog():Promise<void>;
 openExistingSettlementStore():Promise<void>;enrollSettlementStore():Promise<void>;
 prepareSettlement(maxWowSweepFeeAtoms:string,relayUrls:readonly string[]):Promise<OwnedSettlementHandle>;close():Promise<void>;
}
export type NativeReverseIntentFrame=Omit<NativeFollowerFrame,'tag'>&Readonly<{tag:'reverse-intent'}>;
export interface OwnedReverseRequesterHandle {
 observe():NativeReverseOwnerView;transportBinding():Readonly<{offerEventId32:string|null;peerAuthor32:string|null}>;
 prepareConnectOnce():Promise<NativeFollowerFrame>;inspectAck(wire:Uint8Array):NativeFollowerAck;acceptAckOnce(wire:Uint8Array):Promise<void>;
 prepareIntentOnce():Promise<NativeReverseIntentFrame>;
 inspectReverseAcceptFrame(wire:Uint8Array):Readonly<{digest32:string;parentId28:string;part:0|1|2|3|4;validUntil:number}>;
 acceptReverseOnce(parentWire:Uint8Array,splits:readonly Uint8Array[]):Promise<OwnedReverseLeaderContinuation>;close():Promise<void>;
}
interface ReverseLeaderPending {
 readonly session:Session;readonly descriptor:ReverseLeaderDescriptor;readonly template:LeaderTemplate;readonly commitment:string;
 readonly lease:LtcSpendLease;readonly ownership:LeaderOwnership;readonly feeRate:number;readonly amount:string;readonly claim:string;readonly stageBinding:string;
 readonly capability:object;claimed:boolean;actor?:import('@smirk/internal/protocol-owner-wasm').PlatformReverseLeader;
}
/** A normal requester keeps the verified WOW-first offer and gives LTC through its distinct native origin. */
export async function createNativeReverseRequester(input:Uint8Array,relayUrls:readonly string[],cancelSignal?:AbortSignal):Promise<OwnedReverseRequesterHandle> {
 if(!anyOrdinaryPairSource('reverse-requester'))return fail('capability');
 const wire=followerWire(input),offer=await inspectNativeReverseOffer(wire),selected=reverseSelected('requester',nativeChainPair(offer.proposal.coin_from,offer.proposal.coin_to).pair),relays=nativeMakerRelaySelection(relayUrls);
 if(cancelSignal!==undefined&&!(cancelSignal instanceof AbortSignal))return fail('arguments');if(cancelSignal?.aborted)return fail('canceled');
 const wallet=walletKeystore.getUnlocked();walletKeystore.assertUnlockedWallet(wallet);
 if(ORDINARY_LEADER_BUILD_SURFACE==='browser')assertPrivateBrowserRequesterWallet(wallet.fingerprint);
 const source=await reverseSource('requester',selected,wallet);source.current();
 const cutoff=initialActiveFollowerCutoff(wallet,clock(),nativePairCompletionBudgetSeconds(selected.pair)),p=reverseProposal({...offer.proposal,deadline:String(cutoff)},true);
 assertOrdinaryReverseRequesterTerms(selected.initial,p,selected.initial.limits.ltcFundingFeeAtoms);
 const s=await capture(cutoff,true,nativeChainPair(p.coin_from,p.coin_to).pair);let cap:ReverseOwnerCapability|undefined,native:import('@smirk/internal/protocol-owner-wasm').PlatformReverseRequester|undefined;
 let managed:ReturnType<typeof manage>|undefined,childManaged:ReturnType<typeof manage>|undefined,root:Uint8Array|undefined,child:OwnedReverseLeaderContinuation|undefined,childNative:import('@smirk/internal/protocol-owner-wasm').PlatformReverseLeader|undefined;
 let closing:Promise<void>|undefined,busy=false,pending:ReverseLeaderPending|undefined,initialReference:ProtocolUnsignedRef|undefined;
 const current=()=>{s.checkOwner();source.current();if(s.wallet!==wallet)return fail('wallet');};
 const initialCurrent=()=>{current();const next=currentOrdinaryReverseRequesterAdmission(selected.surface,selected.pair);if(!next||canonicalJson(next)!==canonicalJson(selected.initial))return fail('capability');};
 const sourceOwner=Object.freeze({initial:selected.initial,check(funding:boolean){if(funding)initialCurrent();else current();}});
 const close=():Promise<void>=>{
  if(closing)return closing;let resolve!:()=>void,reject!:(e:unknown)=>void;closing=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
  cancelSignal?.removeEventListener('abort',abort);s.controller.signal.removeEventListener('abort',abort);s.dispose();root?.fill(0);
  const work:Promise<unknown>[]=[];const add=(fn:()=>unknown)=>{try{work.push(Promise.resolve(fn()));}catch(error){work.push(Promise.reject(error));}};
  if(child)add(()=>child!.close());else if(childManaged)add(()=>childManaged!.close());else if(childNative)add(async()=>{const failures:unknown[]=[];try{await childNative!.close();}catch(error){failures.push(error);}try{childNative!.free();}catch(error){failures.push(error);}if(failures.length)throw new AggregateError(failures,'Reverse leader retirement failed.');});
  if(managed)add(()=>managed!.close());else if(native)add(async()=>{const failures:unknown[]=[];try{await native!.close();}catch(error){failures.push(error);}try{native!.free();}catch(error){failures.push(error);}if(failures.length)throw new AggregateError(failures,'Reverse requester retirement failed.');});
  if(cap)add(()=>retireReverseOwnerCapability(cap!));add(()=>s.drain());
  void Promise.allSettled(work).then(results=>{if(results.some(row=>row.status==='rejected'))reject(new ProtocolOwnerRefusal('retirement'));else resolve();});return closing;
 };
 const abort=()=>{void close().catch(()=>{});};s.controller.signal.addEventListener('abort',abort,{once:true});cancelSignal?.addEventListener('abort',abort,{once:true});
 try{
  if(cancelSignal?.aborted||s.wallet!==wallet)return fail('canceled');initialCurrent();
  const fees = nativeSwapFees(p.amount_to, p.fee_to);
  if (!fees) return fail('arguments');
  await confirmTradeStage(`Approve taking this ${s.pair.privacy.toUpperCase()} offer`,s,`Give ${amount(p.amount_to,s.pair.utxoDecimals)} ${s.pair.utxo.toUpperCase()} and receive ${amount(p.amount_from,s.pair.privacyDecimals)} ${s.pair.privacy.toUpperCase()}. Maximum ${s.pair.utxo.toUpperCase()} funding fee ${amount(selected.initial.limits.ltcFundingFeeAtoms,s.pair.utxoDecimals)} ${s.pair.utxo.toUpperCase()}. A two-step refund costs ${amount(fees.refundPathAtoms,s.pair.utxoDecimals)} ${s.pair.utxo.toUpperCase()} at ${p.fee_to} sat/kvB. Inputs and the exact funding fee require separate review before reservation.`);
  await authorizeOperation('send',wallet,'Prepare this exact swap and protected spending records.',s.foregroundEpoch.capture().signal);initialCurrent();
  await ensureOrdinarySwapEnrollment(walletKeystore,wallet,initialCurrent,s.pair);initialCurrent();
  const wasm=await artifact();if(typeof wasm.PlatformReverseRequester?.fromOwner!=='function')return fail('artifact');await prepareNativeReverseOriginVerifier();initialCurrent();
  const identity=reverseWalletIdentity(s);root=identity.root;
  const claim=JSON.stringify({schema:1,mode:'create-reverse-requester',walletScope32:identity.walletScope32,approvalID32:identity.approvalID32,backendIdentity32:bytesToHex(s.backend),session32:identity.session32,generation:String(s.generation),deadline:String(s.deadline),proposal:p,destination20:null,offerWireHex:bytesToHex(wire),offerDigest32:offer.digest32});
  const desc=deriveReverseRequesterDescriptor(claim) as unknown as ReverseLeaderDescriptor;
  const parent=createProtocolBridgeHost(h32(desc.storeNamespace32),h32(identity.session32),s.generation,{signal:s.controller.signal,validUntil:s.deadline,now:()=>s.checkOwner(),assertCurrent:current});
  cap=createReverseRequesterOwnerCapability({wallet,surface:selected.surface,claim,host:parent,root,assertCurrent:current,
   claimTradeStage(action,binding){current();const deadline=s.consumeStage(action,binding);return JSON.stringify({session:identity.session32,generation:String(s.generation),action,deadline:String(deadline)});},
   claimLeaderPreparation(inner){const state=pending;if(!state||state.claimed||inner!==state.capability||!busy)return fail('capability');initialCurrent();state.lease.assertCurrent();state.claimed=true;return state.claim;},
   leaderTerms(actor,template32,deadline){const state=pending;if(!state||!state.claimed||!busy||state.actor||state.commitment!==template32||uint(deadline)>BigInt(s.deadline)||uint(deadline)<=BigInt(s.checkOwner()))return fail('capability');
    initialCurrent();state.lease.assertCurrent();state.actor=actor as import('@smirk/internal/protocol-owner-wasm').PlatformReverseLeader;childNative=state.actor;
    const terms:CreatedLeaderTerms={wallet,lease:state.lease,inputs:state.template.inputs.map((input,index)=>({txid:input.txid,vout:input.vout,sequence:input.sequence,valueAtoms:input.value,ownerScript:state.ownership.coins[index]!.ownerScript})),
     amountAtoms:p.amount_to,change:state.template.change?{script:state.template.change.script,valueAtoms:state.template.change.value}:null,maxFeeAtoms:state.template.maxFee,feeRate:state.feeRate,
     assertOwner:current,assertAction:()=>s.requireStage(),assertInitialAction:()=>s.assertStage('create-v3',state.stageBinding),
     recoveryCatalog:s.catalog??fail('capability'),assertRecoveryAction:binding=>s.assertStage('prepare-v5',binding),
     settlementStore:s.settlementStore??fail('capability'),captureSettlementRelays:()=>s.settlementRelays??fail('capability'),
     onSettlementOpened(host){current();if(s.settlementHost)return fail('capability');s.settlementHost=host;},
     assertSettlementAction:binding=>s.assertStage('prepare-funded-leader',binding),assertFundingAction:binding=>assertOriginalFundingAction(s,binding),
     backupSignal:s.controller.signal,assertBackupAction:(action,capsule,metadata,source)=>assertOriginalBackupAction(s,action,capsule,metadata,source)};
    return terms;}});
  try{native=wasm.PlatformReverseRequester.fromOwner(cap);}finally{root.fill(0);}
  managed=manage(native,s);current();s.catalogCapture=captureNativeRecoveryCatalog(wallet);s.catalog=await s.catalogCapture;current();
  const codec=await walletKeystore.captureSettlementCodec(wallet);s.settlementStore=new SettlementStore(wallet,codec);current();
  const actor=native,ownerCap=cap;
  const observe=()=>{current();if(busy)return fail('busy');return reverseView(actor.observe(),p,s,'requester');};
  const binding=()=>{current();if(busy)return fail('busy');return reverseTransport(actor.transportBinding(),s);};
  const inspectAck=(input:Uint8Array)=>{current();if(busy)return fail('busy');const owned=followerWire(input);return followerCandidate(actor.inspectAck(owned),'ack',s) as NativeFollowerAck;};
  const inspectPart=(input:Uint8Array)=>{
   current();if(busy)return fail('busy');const owned=followerWire(input),row=plain(followerJson(actor.inspectReverseAcceptFrame(owned),1024),['digest32','parentId28','part','validUntil']);
   if(row.digest32!==bytesToHex(sha256(owned))||!Number.isInteger(row.part)||Number(row.part)<0||Number(row.part)>4)return fail('peer');followerHex(row.parentId28,28);
   const until=followerDeadline(row.validUntil);if(until>s.deadline||until<=s.checkOwner())return fail('clock');
   return Object.freeze({digest32:String(row.digest32),parentId28:String(row.parentId28),part:row.part as 0|1|2|3|4,validUntil:until});
  };
  async function run<T>(action:string,digest:string,label:string,work:()=>Promise<unknown>,copy:(value:unknown)=>T):Promise<T>{
   current();if(busy)return fail('busy');busy=true;let entered=false;
   try{await s.drain();current();foreground();s.foregroundEpoch.resume();const scope=s.foregroundEpoch.capture();
    await confirmTradeStage(label,s,undefined,scope);scope.assertCurrent();await authorizeOperation('send',wallet,label,scope.signal);scope.assertCurrent();current();
    s.beginStage(action,digest);entered=true;const raw=await work();scope.assertCurrent();s.assertStage(action,digest);const result=copy(raw);current();return result;
   }catch(error){const cleanup:unknown[]=[];if(entered)try{await close();}catch(failure){cleanup.push(failure);}return throwFollowerFailure(error,cleanup);}
   finally{s.endStage();busy=false;}
  }
  const handle:OwnedReverseRequesterHandle=Object.freeze({observe,transportBinding:binding,
   prepareConnectOnce(){return run('prepare-connect',offer.digest32,'Prepare this reverse connection',()=>actor.prepareConnectOnce(),raw=>followerFrame(raw,'connect',s));},inspectAck,
   acceptAckOnce(input:Uint8Array){const owned=followerWire(input),ack=inspectAck(owned);return run('accept-ack',ack.digest32,'Accept this exact reverse connection',()=>actor.acceptAckOnce(owned),()=>undefined);},
   prepareIntentOnce(){return run('prepare-reverse-intent',offer.digest32,'Prepare this exact reverse swap intent',()=>actor.prepareIntentOnce(),raw=>followerFrame(raw,'reverse-intent',s) as NativeReverseIntentFrame);},
   inspectReverseAcceptFrame:inspectPart,
   async acceptReverseOnce(parentWire:Uint8Array,splits:readonly Uint8Array[]):Promise<OwnedReverseLeaderContinuation>{
    current();if(busy||child||pending)return fail('busy');const parts=followerParts(parentWire,splits),views=parts.map(inspectPart),first=views[0]!;
    if(first.part!==0||views.some((part,index)=>part.part!==index||part.parentId28!==first.parentId28))return fail('peer');busy=true;let entered=false,graphCanceled=false;
    try{
     await s.drain();initialCurrent();foreground();s.foregroundEpoch.resume();const scope=s.foregroundEpoch.capture();
     const lease=await s.acquireLedger();scope.assertCurrent();initialCurrent();lease.assertCurrent();if(lease.mode!=='ledger')return fail('storage');
     const selection=await selectLtcLeaderTemplate(s,p.amount_to,p.fee_to,lease);scope.assertCurrent();initialCurrent();lease.assertCurrent();
     assertOrdinaryReverseRequesterTerms(selected.initial,p,selection.template.maxFee);
     try{await confirmLtcLeaderTemplate(selection.template,p.amount_to,p.fee_to,s);}catch(error){if(error instanceof ProtocolOwnerRefusal&&error.cause==='canceled')graphCanceled=true;throw error;}
     scope.assertCurrent();initialCurrent();lease.assertCurrent();
     await authorizeOperation('send',wallet,`Reserve only these exact ${s.pair.utxo.toUpperCase()} inputs and prepare the reverse swap graph. No transaction is signed or sent.`,scope.signal);scope.assertCurrent();initialCurrent();lease.assertCurrent();
     const commitment=templateCommitment(desc.approvalCommitment32,selection.template),text=JSON.stringify({schema:1,session:identity.session32,generation:String(s.generation),descriptor:JSON.stringify(desc),templateCommitment32:commitment,template:selection.template});
     const stageBinding=bytesToHex(sha256(encoder.encode(text))),inner=Object.freeze({type:'reverse-leader-preparation'});
     pending={session:s,descriptor:desc,template:selection.template,commitment,lease,ownership:selection.ownership,feeRate:selection.feeRate,amount:p.amount_to,claim:text,stageBinding,capability:inner,claimed:false};
     s.beginStage('create-v3',stageBinding);entered=true;const scoped=createReverseLeaderPreparationCapability(ownerCap,inner);
     const result=plain(await actor.acceptReverseOnce(scoped,parts[0]!,parts.slice(1)),['actor','preview']);scope.assertCurrent();initialCurrent();lease.assertCurrent();
     if(!pending.claimed||!pending.actor||result.actor!==pending.actor)return fail('capability');childNative=pending.actor;reverseOwnerChild(ownerCap);
     const raw=plain(result.preview,[...previewKeys,'createdBinding']),{createdBinding,...publicPart}=raw;
     const preview=leaderPreview(publicPart,pending);completeLeaderPlan(preview,selection.template,selection.ownership,uint(p.amount_to),selection.feeRate,s.pair.utxo);
     await selection.commitChange(()=>{scope.assertCurrent();initialCurrent();lease.assertCurrent();});
     leaderWallets.set(s,selection.ownership);
     const reservation=lease.reserveProtocolUnsigned(createdBinding as CreatedLeaderBinding);initialReference=reservation.reference;s.unsignedHolds.add(initialReference);const committed=await reservation.committed;
     scope.assertCurrent();initialCurrent();lease.assertCurrent();const readback=leaderPreview(await childNative.preview(),pending);
     if(canonicalJson({...preview,unsignedLock:[...preview.unsignedLock],lockOutputScript:[...preview.lockOutputScript],lockScript:[...preview.lockScript],kal:[...preview.kal]})!==canonicalJson({...readback,unsignedLock:[...readback.unsignedLock],lockOutputScript:[...readback.lockOutputScript],lockScript:[...readback.lockScript],kal:[...readback.kal]}))return fail('storage');
     const retained:OwnedLeaderFundingPreview=Object.freeze({...preview,reservation:Object.freeze({operationId:committed.operationId,planDigest:committed.planDigest,namespace:utxoLedgerNamespace(wallet.fingerprint,s.pair.utxo),walletFingerprint:wallet.fingerprint})});
     await s.releaseLedger();scope.assertCurrent();s.assertStage('create-v3',stageBinding);initialCurrent();childNative.completeInitialLeader(initialReference);s.assertStage('create-v3',stageBinding);
     childManaged=manage(childNative,s);child=reverseLeaderContinuation(childNative,s,p,retained,initialReference,relays,sourceOwner,current,close,childManaged);current();return child;
    }catch(error){const cleanup:unknown[]=[];if(entered)try{await close();}catch(failure){cleanup.push(failure);}if(!graphCanceled||entered||pending||child||childNative||initialReference)return throwFollowerFailure(error,cleanup);}
    finally{for(const part of parts)part.fill(0);try{await s.releaseLedger();}catch(error){const cleanup:unknown[]=[];try{await close();}catch(failure){cleanup.push(failure);}throw new AggregateError([error,...cleanup],'Reverse leader input lease retirement failed.');}finally{s.endStage();busy=false;}}
    initialCurrent();if(pending||child||childNative||initialReference)return fail('capability');throw reversePreentryCanceled();
   },close});handle.observe();current();return handle;
 }catch(error){const cleanup:unknown[]=[];try{await close();}catch(failure){cleanup.push(failure);}return throwFollowerFailure(error,cleanup);}
 finally{root?.fill(0);}
}


/** Only the genuine requester handoff calls this constructor; it never fabricates a maker journal. */
function reverseLeaderContinuation(native:import('@smirk/internal/protocol-owner-wasm').PlatformReverseLeader,s:Session,p:NativeReverseMakerProposal,
 preview:OwnedLeaderFundingPreview,reference:ProtocolUnsignedRef,relays:readonly string[],
 source:Readonly<{initial:ReturnType<typeof reverseSelected>['initial'];check(initial:boolean):void}>,assertParent:()=>void,retireParent:()=>Promise<void>,managed:ReturnType<typeof manage>):OwnedReverseLeaderContinuation {
 let busy=false,closed=false,closing:Promise<void>|undefined,materialized=false,recovered=false,settlement:OwnedSettlementHandle|undefined;
 configureMakerPolicy(s,relays);
 const current=()=>{if(closed)return fail('canceled');assertParent();source.check(false);s.checkOwner();};
 const publication=reversePublication(s,relays,()=>{current();if(busy)return fail('busy');});
 const binding=()=>bytesToHex(sha256(concatBytes(d('Smirk/owned-leader/continuation/v1'),encoder.encode(preview.session32),encoder.encode(preview.graphDigest32),encoder.encode(preview.reservation.operationId))));
 const copyPreview=():OwnedLeaderFundingPreview=>Object.freeze({...preview,unsignedLock:new Uint8Array(preview.unsignedLock),lockOutputScript:new Uint8Array(preview.lockOutputScript),lockScript:new Uint8Array(preview.lockScript),kal:new Uint8Array(preview.kal)});
 const inspect=(input:Uint8Array):NativePeerCandidate=>{
  current();if(busy||!materialized)return fail('capability');const wire=followerWire(input),row=plain(followerJson(native.inspectLeaderRecovery(wire),1024),['schema','kind','digest32','validUntil']);
  if(row.schema!==1||row.kind!=='msg3'||row.digest32!==bytesToHex(sha256(wire)))return fail('peer');
  const until=typeof row.validUntil==='number'?row.validUntil:followerDeadline(row.validUntil);
  if(!Number.isSafeInteger(until)||until<=s.checkOwner()||until>preview.validUntil)return fail('clock');current();
  return Object.freeze({schema:1,kind:'msg3',digest32:String(row.digest32),validUntil:until});
 };
 const failOwned=async(error:unknown):Promise<never>=>{const cleanup:unknown[]=[];try{await retireParent();}catch(failure){cleanup.push(failure);}return throwReverseLeaderFailure(error,cleanup);};
 async function continued(input?:Uint8Array):Promise<OwnedLeaderMessages|OwnedLeaderRecovery>{
  current();if(busy||recovered)return fail('busy');publication.assertIdle();const wire=input===undefined?undefined:followerWire(input);if(wire)inspect(wire);busy=true;
  const action=wire?'prepare-v5':'materialize-leader',digest=binding()+(wire?bytesToHex(sha256(wire)):'');
  try{
   await s.drain();current();foreground();s.foregroundEpoch.resume();const scope=s.foregroundEpoch.capture();
   await confirmTradeStage(wire?'Prepare the retained reverse recovery checkpoint':'Prepare the exact reverse swap messages',s,wire?undefined:`Read the selected ${s.pair.privacy.toUpperCase()} height, then prepare the retained proof and recovery messages locally. No relay is contacted and no funding transaction is signed.`,scope);
   scope.assertCurrent();current();await authorizeOperation('send',s.wallet,wire?'Prepare only this original recovery checkpoint.':'Prepare only the original reverse swap messages.',scope.signal);scope.assertCurrent();current();
   if(!wire){
    s.beginStage(action,digest);const state=makerPolicyState(s);
    if(state.leader&&(state.leader.reference!==reference||state.leader.session32!==preview.session32||state.leader.graphDigest32!==preview.graphDigest32))return fail('capability');
    state.leader??=Object.freeze({reference,session32:preview.session32,graphDigest32:preview.graphDigest32,operation32:reference.operationId,planDigest32:reference.planDigest,validUntil:preview.validUntil});
    const grant=s.captureMakerRead(action,digest),tip=await readMakerWowTip(s,grant),now=grant.assertCurrent();
    if(state.origin){if(state.origin.leader!==state.leader)return fail('capability');assertMakerOrigin(state.origin.tip,tip,state.lastTip);}
    else state.origin=Object.freeze({tip,leader:state.leader,observedAt:now});state.lastTip=tip;grant.assertCurrent();assertMakerAccept(s);
    s.endStage();scope.assertCurrent();current();
   }
   if(!wire&&!materialized)s.beginMaterialization(digest);else s.beginStage(action,digest);
   const result=wire?continuationResult(await native.prepareLeaderRecovery(wire),preview,s.assertStage(action,digest),true)
    :await materializeLeaderResult(s,native,preview,digest,scope,!materialized);
   scope.assertCurrent();current();const now=s.assertStage(action,digest);
   if(now>=result.validUntil||now>=preview.validUntil||'envelopes'in result&&result.envelopes.some(frame=>now>=frame.expires||now>=frame.validUntil))return fail('clock');
   if(wire)recovered=true;else materialized=true;return result;
  }catch(error){return failOwned(error);}finally{wire?.fill(0);s.endStage();busy=false;}
 }
 async function catalog(enroll:boolean):Promise<void>{
  current();if(busy||!s.catalog)return fail('capability');busy=true;
  try{
   if(!enroll){await s.catalog.list(null,1);current();return;}
   await confirmTradeStage('Enroll local swap recovery storage',s);current();await authorizeOperation('send',s.wallet,'Create the encrypted recovery catalog. This does not fund the swap.',s.foregroundEpoch.capture().signal);current();
   const digest=binding();s.beginStage('enroll-recovery',digest);s.consumeStage('enroll-recovery',digest);await s.catalog.enroll();s.assertStage('enroll-recovery',digest);current();
  }catch(error){return failOwned(error);}finally{s.endStage();busy=false;}
 }
 async function store(enroll:boolean):Promise<void>{
  current();if(busy||!recovered||!s.settlementStore)return fail('capability');busy=true;
  try{
   if(!enroll){const result=await s.settlementStore.readRecoverySummaries();current();if(result.state!=='ready')return fail('storage');return;}
   await confirmTradeStage('Create encrypted swap settlement storage',s);current();await authorizeOperation('send',s.wallet,'Create encrypted storage for this swap. No funds move.',s.foregroundEpoch.capture().signal);current();
   const digest=binding();s.beginStage('enroll-settlement',digest);s.consumeStage('enroll-settlement',digest);await s.settlementStore.enroll();s.assertStage('enroll-settlement',digest);current();
  }catch(error){return failOwned(error);}finally{s.endStage();busy=false;}
 }
 const handle:OwnedReverseLeaderContinuation=Object.freeze({
  async preview(){current();if(busy||materialized)return fail('capability');return copyPreview();},
  async materializeLeader(){const result=await continued();if(!('envelopes'in result))return fail('artifact');
   publication.remember('accept',result.envelopes.map(frame=>({wire:frame.wire,eventId:frame.eventId,expires:frame.expires,semanticDeadline:Math.min(result.validUntil,frame.validUntil)})));return result;},
  inspectLeaderRecovery:inspect,authorizePublication:publication.authorize,
  async prepareLeaderRecovery(wire:Uint8Array){const result=await continued(wire);if('envelopes'in result)return fail('artifact');return result;},
  openExistingRecoveryCatalog:()=>catalog(false),enrollRecoveryCatalog:()=>catalog(true),openExistingSettlementStore:()=>store(false),enrollSettlementStore:()=>store(true),
  async prepareSettlement(maximum:string,requestedRelays:readonly string[]):Promise<OwnedSettlementHandle>{
   current();source.check(true);if(busy||!recovered||settlement||s.settlementTransferred)return fail('capability');
   if(canonicalJson(settlementRelaySelection(requestedRelays))!==canonicalJson(relays))return fail('arguments');
   const fee=makerSweepFeeCap(maximum,p.amount_from);if(uint(fee)>uint(source.initial.limits.wowSweepFeeAtoms))return fail('capability');
   const policy=makerPolicyState(s);assertMakerAccept(s);if(!policy.origin||!policy.leader)return fail('capability');busy=true;
   let capability:object|undefined,acquired:NativeSettlement|undefined,wrapped:OwnedSettlementHandle|undefined;
   try{
    await s.drain();current();const scope=s.foregroundEpoch.capture();
    await confirmTradeStage(`Read the ${s.pair.privacy.toUpperCase()} sweep fee quote`,s,`Contact the selected ${s.pair.privacy.toUpperCase()} service with this wallet address and private view credential to read the fee rate. No owned output is selected or spent. Maximum sweep fee: ${amount(fee,s.pair.privacyDecimals)} ${s.pair.privacy.toUpperCase()}.`,scope);
    scope.assertCurrent();current();await authorizeOperation('send',s.wallet,`Read the ${s.pair.privacy.toUpperCase()} fee quote for this exact reverse swap.`,scope.signal);scope.assertCurrent();current();
    const digest=bytesToHex(sha256(concatBytes(d('Smirk/native-maker/fee-quote/v1'),encoder.encode(preview.session32),encoder.encode(preview.graphDigest32),encoder.encode(fee))));
    s.beginStage('maker-fee-quote',digest);s.consumeStage('maker-fee-quote',digest);
    const grant=s.captureMakerRead('maker-fee-quote',digest),tip=await readMakerWowTip(s,grant);grant.assertCurrent();assertMakerOrigin(policy.origin.tip,tip,policy.lastTip);
    const quote=await readMakerWowQuote(s,grant),now=grant.assertCurrent();
    const policyJson=makerSettlementPolicy({destination:policy.wowAddress,maxFeeAtoms:fee,amountWowAtoms:p.amount_from,feePerWeight:quote.feePerWeight,feeMask:quote.feeMask,restoreOrigin:policy.origin.tip,currentTip:tip,
     nowSeconds:now,ownerDeadlineSeconds:s.deadline,peerDeadlineSeconds:preview.validUntil,...(s.walletExpiryMs===undefined?{}:{originalWalletExpiryMs:s.walletExpiryMs})});policy.lastTip=tip;grant.assertCurrent();s.endStage();
    current();source.check(true);const prepared=settlementPreparationPreview(native.previewFundedLeader(policyJson));
    await confirmSettlementPreparation(s,policyJson,relays);scope.assertCurrent();current();
    await authorizeSwapSettlement(s.wallet,'Prepare this reverse swap and recovery data. Funding requires separate approval.',scope.signal);scope.assertCurrent();current();source.check(true);
    s.settlementRelays=relays;s.beginStage('prepare-funded-leader',prepared.stageBinding32);capability=Object.freeze({type:'foreground-leader-settlement-preparation'});
    settlementPreparations.set(capability,{session:s,policyJson,preview:prepared});acquired=await native.prepareFundedLeader(capability) as NativeSettlement;
    scope.assertCurrent();current();s.assertStage('prepare-funded-leader',prepared.stageBinding32);const host=s.settlementHost??fail('capability');
    wrapped=ownedSettlement(acquired,host,s);await reverseLeaderOwners.registerSettlement(wrapped,acquired,host,s,source);
    scope.assertCurrent();current();if(s.assertStage('prepare-funded-leader',prepared.stageBinding32)>=Number(uint(validateSettlementPolicy(policyJson).fundingValidUntil)))return fail('clock');
    settlement=wrapped;s.settlementTransferred=true;acquired=undefined;return wrapped;
   }catch(error){const cleanup:unknown[]=[];try{await retireSettlementPreparation(s,acquired,wrapped);}catch(failure){cleanup.push(failure);}try{await retireParent();}catch(failure){cleanup.push(failure);}return throwFollowerFailure(error,cleanup);}
   finally{if(capability)settlementPreparations.delete(capability);s.endStage();busy=false;}
  },
  close(){
   if(closing)return closing;
   // Revocation may synchronously close the parent and reenter this child.
   let resolve!:()=>void,reject!:(error:unknown)=>void;closing=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});closed=true;
   const work:Promise<unknown>[]=[];const add=(run:()=>unknown)=>{try{work.push(Promise.resolve(run()));}catch(error){work.push(Promise.reject(error));}};
   add(()=>publication.clear());add(()=>settlement?.close());add(()=>managed.close());
   void Promise.allSettled(work).then(results=>{const failures=results.flatMap(row=>row.status==='rejected'?[row.reason]:[]);
    if(failures.length)reject(new AggregateError(failures,'Reverse continuation retirement failed.'));else resolve();});return closing;
  }
 });
 reverseLeaderOwners.registerContinuation(handle,s,source);current();return handle;
}

export interface NativeSettlementRestartProbeResult {
  readonly schema:1;readonly state:'historical-readonly-verified';readonly caseId:string;
  readonly archiveDigest32:string;readonly metadataDigest32:string;
  readonly initialFundingBindingRefused:true;readonly fundingWindowRefused:true;readonly resourcesRetired:true;
}
/** The exact historical refusal is required; arbitrary errors do not prove a closed funding path. */
function requireHistoricalFundingRefusal(native:NativeSettlement,kind:'binding'|'window'):void {
  let rejected=false;
  try{if(kind==='binding')native.takeFundingBinding();else native.assertFundingWindow();}
  catch(error){const checked=refusal(error);rejected=checked.cause==='storage'&&checked.storage?.kind==='Refused'
    &&checked.storage.cause==='historical initial funding refused'&&checked.storage.operation===0n&&checked.storage.notWritten===null;}
  if(!rejected)return fail('capability');
}
/** Dedicated read-only probe. No ordinary opener/action handle, relay, chain read or signer is used. */
export async function probeNativeSettlementRestart(ref:NativeSettlementRestartRef):Promise<NativeSettlementRestartProbeResult> {
  const wallet=walletKeystore.getUnlocked();walletKeystore.assertUnlockedWallet(wallet);
  let projection:NativeSettlementRestartProjection;
  try{projection=consumeNativeSettlementRestartProbe(ref,walletKeystore,wallet);}catch{return fail('capability');}
  try{
  const signal=walletKeystore.captureSessionSignal(wallet),generation=walletKeystore.captureSessionGeneration(),expiry=wallet.sessionExpiresAtMs;
  const url=api.getBaseUrl(),style=api.getWalletApiStyle(),epoch=api.getBackendGeneration();
  const ltc=chainProviders.utxo('ltc'),wow=chainProviders.lws('wow'),ltcBinding=smirkBackendBinding(ltc),wowBinding=smirkBackendBinding(wow);
  const ltcEpoch=utxoProviderGeneration(chainProviders,'ltc'),wowEpoch=lwsProviderGeneration(chainProviders,'wow');
  const startWall=clock(),startMono=performance.now();let lastWall=startWall,lastMono=startMono,deadline=Math.min(startWall+30000,expiry??Infinity);
  let source:Awaited<ReturnType<typeof settlementBackupArtifact>>|undefined;
  const current=()=>{
    const now=clock(),mono=performance.now();foreground();walletKeystore.assertUnlockedWallet(wallet);
    if(signal.aborted||walletKeystore.getUnlocked()!==wallet||walletKeystore.captureSessionSignal(wallet)!==signal||walletKeystore.captureSessionGeneration()!==generation)return fail('wallet');
    if(!Number.isSafeInteger(startWall)||startWall<0||!Number.isSafeInteger(now)||now<lastWall||now>=deadline||!Number.isFinite(startMono)||startMono<0||!Number.isFinite(mono)||mono<lastMono||mono-startMono>=deadline-startWall)return fail('clock');
    lastWall=now;lastMono=mono;
    if(style!=='namespaced'||api.getBaseUrl()!==url||api.getWalletApiStyle()!==style||api.getBackendGeneration()!==epoch
      ||chainProviders.utxo('ltc')!==ltc||chainProviders.lws('wow')!==wow||ltcEpoch===undefined||wowEpoch===undefined
      ||utxoProviderGeneration(chainProviders,'ltc')!==ltcEpoch||lwsProviderGeneration(chainProviders,'wow')!==wowEpoch
      ||!ltcBinding||!wowBinding||smirkBackendBinding(ltc)!==ltcBinding||smirkBackendBinding(wow)!==wowBinding
      ||ltcBinding.client!==api||wowBinding.client!==api||ltcBinding.asset!=='ltc'||wowBinding.asset!=='wow')return fail('backend');
    source?.assertCurrent();return Math.floor(now/1000);
  };
  let registered=false;
  const task=Promise.resolve().then(async()=>{
    if(!registered)return fail('capability');
    let session:Session|undefined,store:SettlementStore|undefined,host:NativeSettlementHost|undefined,capability:object|undefined,native:NativeSettlement|undefined;
    let result:NativeSettlementRestartProbeResult|undefined,failure:unknown;
    try{
      current();
      const expected=readyBackupMetadata(JSON.stringify(projection.metadata));
      session=await capture(undefined,true);deadline=Math.min(deadline,session.deadline*1000);current();session.checkOwner();
      source=await settlementBackupArtifact();current();
      if(canonicalJson(source.value)!==canonicalJson(projection.source))return fail('artifact');
      const codec=await walletKeystore.captureSettlementCodec(wallet);current();session.checkOwner();store=new SettlementStore(wallet,codec);
      const opening=await openHistoricalLeaderSettlement(wallet,store,projection.caseId,Object.freeze([]));host=opening.host;current();session.checkOwner();
      const seed=wallet.seed;if(!(seed instanceof Uint8Array)||seed.length!==64||bytesToHex(sha256(sha256(seed)))!==wallet.fingerprint)return fail('wallet');
      const scope=h32(opening.wallet32),root=hkdf(sha256,seed,scope,concatBytes(d('Smirk/native-wallet-root/v1'),scope),32);
      try{
        const wasm=await artifact();current();session.checkOwner();
        capability=Object.freeze({type:'historical-readonly-restart'});
        historicalSettlements.set(capability,{session,host,descriptor:opening.descriptor,wallet32:opening.wallet32,root});
        native=await wasm.PlatformLeaderSettlement.open(capability);current();session.checkOwner();
      }finally{root.fill(0);if(capability)historicalSettlements.delete(capability);}
      assertBackupMetadataUnchanged(expected,native.metadata());current();
      requireHistoricalFundingRefusal(native,'binding');current();
      requireHistoricalFundingRefusal(native,'window');current();
      assertBackupMetadataUnchanged(expected,native.metadata());current();
      result=Object.freeze({schema:1,state:'historical-readonly-verified',caseId:projection.caseId,archiveDigest32:projection.archiveDigest32,
        metadataDigest32:projection.metadataDigest32,initialFundingBindingRefused:true,fundingWindowRefused:true,resourcesRetired:true});
    }catch(error){failure=error;}
    const retired=await Promise.allSettled([Promise.resolve().then(()=>native?.close()),Promise.resolve().then(()=>host?closeLeaderSettlement(host):undefined),
      Promise.resolve().then(()=>store?.close()),Promise.resolve().then(()=>session?.dispose()),Promise.resolve().then(()=>session?.drain())]);
    const cleanup=retired.flatMap(value=>value.status==='rejected'?[value.reason]:[]);
    try{native?.free();}catch(error){cleanup.push(error);}
    if(cleanup.length)failure=new AggregateError([...(failure?[failure]:[]),...cleanup],'Native historical probe or retirement failed.');
    if(failure)throw failure;
    if(!result)return fail('storage');
    current();
    // Fresh readonly instances after the historical store has retired, same profile lease.
    await verifyNativeSettlementRestartRows(ref);current();
    return result;
  });
  let result:NativeSettlementRestartProbeResult|undefined,failure:unknown;
  try{trackNativeSettlementRestartProbe(ref,walletKeystore,wallet,task);registered=true;result=await task;}
  catch(error){failure=error;if(!registered)await Promise.allSettled([task]);}
  try{if(failure)await closeNativeSettlementRestart(ref);else await completeNativeSettlementRestart(ref);}
  catch(error){failure=new AggregateError([...(failure?[failure]:[]),error],'Native historical probe or restart retirement failed.');
    try{await closeNativeSettlementRestart(ref);}catch(cleanup){failure=new AggregateError([failure,cleanup],'Native historical probe or restart retirement failed.');}}
  if(failure)throw failure;
  current();
  if(!result)return fail('storage');return result;
  }catch(error){
    try{await closeNativeSettlementRestart(ref);}catch(cleanup){throw new AggregateError([error,cleanup],'Native historical probe setup or retirement failed.');}
    throw error;
  }
}

export async function probeNativeSettlementMultiRestart(ref:NativeSettlementRestartRef):Promise<NativeSettlementRestartProbeResult> {
  const wallet=walletKeystore.getUnlocked();walletKeystore.assertUnlockedWallet(wallet);
  let projection:ReturnType<typeof consumeNativeSettlementMultiRestartProbe>;
  try{projection=consumeNativeSettlementMultiRestartProbe(ref,walletKeystore,wallet);if(!projection)return fail('capability');}catch{return fail('capability');}
  try{
  const signal=walletKeystore.captureSessionSignal(wallet),generation=walletKeystore.captureSessionGeneration(),expiry=wallet.sessionExpiresAtMs;
  const url=api.getBaseUrl(),style=api.getWalletApiStyle(),epoch=api.getBackendGeneration();
  const providerChecks=new Map<string,()=>void>();
  const bindPair=(pair:Readonly<NativeChainPair>)=>{
    for(const kind of ['utxo','privacy'] as const){
      const asset=kind==='utxo'?pair.utxoAsset:pair.privacyAsset;
      if(providerChecks.has(asset))continue;
      const provider=kind==='utxo'?chainProviders.utxo(pair.utxoAsset):chainProviders.lws(pair.privacyAsset);
      const binding=smirkBackendBinding(provider);
      const providerEpoch=kind==='utxo'?utxoProviderGeneration(chainProviders,pair.utxoAsset):lwsProviderGeneration(chainProviders,pair.privacyAsset);
      const check=()=>{
        const selected=kind==='utxo'?chainProviders.utxo(pair.utxoAsset):chainProviders.lws(pair.privacyAsset);
        const selectedEpoch=kind==='utxo'?utxoProviderGeneration(chainProviders,pair.utxoAsset):lwsProviderGeneration(chainProviders,pair.privacyAsset);
        if(selected!==provider||provider.asset!==asset||providerEpoch===undefined||selectedEpoch!==providerEpoch||!binding||smirkBackendBinding(provider)!==binding||binding.client!==api||binding.asset!==asset)return fail('backend');
      };
      check();providerChecks.set(asset,check);
    }
  };
  const startWall=clock(),startMono=performance.now();let lastWall=startWall,lastMono=startMono,deadline=Math.min(startWall+30000,expiry??Infinity);
  let source:Awaited<ReturnType<typeof settlementBackupArtifact>>|undefined;
  const current=()=>{
    const now=clock(),mono=performance.now();foreground();walletKeystore.assertUnlockedWallet(wallet);
    if(signal.aborted||walletKeystore.getUnlocked()!==wallet||walletKeystore.captureSessionSignal(wallet)!==signal||walletKeystore.captureSessionGeneration()!==generation)return fail('wallet');
    if(!Number.isSafeInteger(startWall)||startWall<0||!Number.isSafeInteger(now)||now<lastWall||now>=deadline||!Number.isFinite(startMono)||startMono<0||!Number.isFinite(mono)||mono<lastMono||mono-startMono>=deadline-startWall)return fail('clock');
    lastWall=now;lastMono=mono;
    if(style!=='namespaced'||api.getBaseUrl()!==url||api.getWalletApiStyle()!==style||api.getBackendGeneration()!==epoch)return fail('backend');
    for(const check of providerChecks.values())check();
    source?.assertCurrent();return Math.floor(now/1000);
  };
  let registered=false;
  const task=Promise.resolve().then(async()=>{
    if(!registered)return fail('capability');
    let session:Session|undefined,store:SettlementStore|undefined,host:NativeSettlementHost|undefined,capability:object|undefined,native:NativeSettlement|undefined;
    let result:NativeSettlementRestartProbeResult|undefined,failure:unknown,failed=false,proof:Awaited<ReturnType<typeof captureNativeOriginalChildProof>>|undefined;
    let historyProof:Awaited<ReturnType<typeof observeNativeRetainedHistory>>|undefined;
    try{
      current();
      if(!projection)return fail('capability');
      const selected=projection;
      session=await capture(undefined,false);deadline=Math.min(deadline,session.deadline*1000);current();session.checkOwner();
      source=await settlementBackupArtifact();current();
      if(canonicalJson(source.value)!==canonicalJson(selected.source))return fail('artifact');
      const retainedCases=new Set<string>();
      const requiredRetention=selected.retainedHistoryArchive?selectedRetainedHistory():null;
      if(selected.retainedHistoryArchive&&!requiredRetention)return fail('capability');
      const c8Retention=requiredRetention?.c8InputReceipt?selectedPrivateC8ReadyHistory(wallet.fingerprint):null;
      if(requiredRetention?.c8InputReceipt&&!c8Retention)return fail('capability');
      let selectedResult:NativeSettlementRestartProbeResult|undefined;
      while(projection){
        const row=projection;
        let caseFailure:unknown,caseFailed=false;
        try{
          const codec=await walletKeystore.captureSettlementCodec(wallet);current();if(!session)throw new ProtocolOwnerRefusal('capability');session.checkOwner();store=new SettlementStore(wallet,codec);
          const pair=await readHistoricalSettlementPair(wallet,store,row.caseId);current();session?.checkOwner();
          if(session){await session.dispose();await session.drain();session=undefined;}current();
          bindPair(pair);current();session=await capture(undefined,true,pair);deadline=Math.min(deadline,session.deadline*1000);current();session.checkOwner();
          const opening=row.createdColdVerification===true
            ?await openCreatedColdHistoricalLeaderSettlement(walletKeystore,ref,wallet,store,row.caseId)
            :await openHistoricalLeaderSettlement(wallet,store,row.caseId,Object.freeze([]));
          host=opening.host;current();session.checkOwner();
          const seed=wallet.seed;if(!(seed instanceof Uint8Array)||seed.length!==64||bytesToHex(sha256(sha256(seed)))!==wallet.fingerprint)return fail('wallet');
          const scope=h32(opening.wallet32),root=hkdf(sha256,seed,scope,concatBytes(d('Smirk/native-wallet-root/v1'),scope),32);
          try{
            const wasm=await artifact();current();session.checkOwner();
            capability=Object.freeze({type:'historical-readonly-restart'});
            historicalSettlements.set(capability,{session,host,descriptor:opening.descriptor,wallet32:opening.wallet32,root});
            native=await wasm.PlatformLeaderSettlement.open(capability);current();session.checkOwner();
          }finally{root.fill(0);if(capability)historicalSettlements.delete(capability);capability=undefined;}
          if(row.selected)assertBackupMetadataUnchanged(readyBackupMetadata(JSON.stringify(row.metadata)),native.metadata());
          requireHistoricalFundingRefusal(native,'binding');current();requireHistoricalFundingRefusal(native,'window');current();
          const requiresHistory=requiredRetention&&(row.caseId===requiredRetention.refundCaseId||row.caseId===requiredRetention.unsignedCaseId
            ||row.caseId===c8Retention?.c8CaseId);
          if (row.history || requiresHistory) {
            const retained=retainedHistoryForCase(row.caseId,row.createdColdVerification===true);
            if(!retained||retained.selection.disposition!==row.history?.disposition)return fail('capability');
            historyProof=await observeNativeRetainedHistory(host,native,retained.selection,{signal,assertCurrent:()=>{current();retained.assertCurrent();}});
            current();confirmNativeSettlementMultiRestartCase(ref,walletKeystore,wallet,historyProof);current();
            retainedCases.add(row.caseId);
          } else {
            proof=await captureNativeOriginalChildProof(host,native);current();
            confirmNativeSettlementMultiRestartCase(ref,walletKeystore,wallet,proof);current();
          }
          if(row.selected)selectedResult=Object.freeze({schema:1,state:'historical-readonly-verified',caseId:row.caseId,
            archiveDigest32:row.archiveDigest32,metadataDigest32:row.metadataDigest32,initialFundingBindingRefused:true,fundingWindowRefused:true,resourcesRetired:true});
        }catch(error){caseFailed=true;caseFailure=error;}
        const caseCleanup:unknown[]=[];
        try{if(historyProof){closeNativeSettledSourceProof(historyProof);historyProof=undefined;}}catch(error){caseCleanup.push(error);}
        try{if(proof){closeNativeOriginalChildProof(proof);proof=undefined;}}catch(error){caseCleanup.push(error);}
        let nativeClosed=!native;
        try{if(native){await native.close();nativeClosed=true;}}catch(error){caseCleanup.push(error);}
        try{if(native&&nativeClosed){native.free();native=undefined;}}catch(error){caseCleanup.push(error);}
        try{if(host){await closeLeaderSettlement(host);host=undefined;}}catch(error){caseCleanup.push(error);}
        try{if(store){await store.close();store=undefined;}}catch(error){caseCleanup.push(error);}
        if(caseCleanup.length)throw new AggregateError([...(caseFailed?[caseFailure]:[]),...caseCleanup],'Native historical case or retirement failed.');
        if(caseFailed)throw caseFailure;
        current();projection=consumeNativeSettlementMultiRestartProbe(ref,walletKeystore,wallet);
      }
      if(!selectedResult||(requiredRetention&&(!retainedCases.has(requiredRetention.refundCaseId)||!retainedCases.has(requiredRetention.unsignedCaseId)))
        ||(c8Retention&&!retainedCases.has(c8Retention.c8CaseId)))return fail('storage');
      result=selectedResult;
    }catch(error){failed=true;failure=error;}
    const retired=await Promise.allSettled([Promise.resolve().then(()=>{if(proof)closeNativeOriginalChildProof(proof);}),
      Promise.resolve().then(()=>native?.close()),Promise.resolve().then(()=>host?closeLeaderSettlement(host):undefined),
      Promise.resolve().then(()=>store?.close()),Promise.resolve().then(()=>session?.dispose()),Promise.resolve().then(()=>session?.drain()),Promise.resolve().then(()=>{if(historyProof)closeNativeSettledSourceProof(historyProof);})]);
    const cleanup=retired.flatMap(value=>value.status==='rejected'?[value.reason]:[]);
    if(retired[1].status==='fulfilled')try{native?.free();}catch(error){cleanup.push(error);}
    if(cleanup.length){failure=new AggregateError([...(failed?[failure]:[]),...cleanup],'Native historical probe or retirement failed.');failed=true;}
    if(failed)throw failure;
    if(!result)return fail('storage');
    current();
    // Fresh readonly instances after the historical store has retired, same profile lease.
    await verifyNativeSettlementRestartRows(ref);current();
    return result;
  });
  let result:NativeSettlementRestartProbeResult|undefined,failure:unknown,failed=false;
  try{trackNativeSettlementRestartProbe(ref,walletKeystore,wallet,task);registered=true;result=await task;}
  catch(error){failed=true;failure=error;if(!registered)await Promise.allSettled([task]);}
  try{if(failed)await closeNativeSettlementRestart(ref);else await completeNativeSettlementRestart(ref);}
  catch(error){failure=new AggregateError([...(failed?[failure]:[]),error],'Native historical probe or restart retirement failed.');failed=true;
    try{await closeNativeSettlementRestart(ref);}catch(cleanup){failure=new AggregateError([failure,cleanup],'Native historical probe or restart retirement failed.');}}
  if(failed)throw failure;
  current();
  if(!result)return fail('storage');return result;
  }catch(error){
    try{await closeNativeSettlementRestart(ref);}catch(cleanup){throw new AggregateError([error,cleanup],'Native historical probe setup or retirement failed.');}
    throw error;
  }
}

function followerLockSpend(text:unknown,state:FollowerOwner):NativeFollowerLockSpendReceipt {
  const v=plain(followerJson(text),['schema','kind','session32','graph32','bidId28','acceptId28','msg3Id28','messageId28','eventId32','frameDigest32','receiptDigest32','validUntil','fundingReady']);
  if(v.schema!==1||v.kind!=='verified-msg4'||v.fundingReady!==false||v.session32!==state.protocolSession32)return fail('artifact');
  for(const key of ['session32','graph32','eventId32','frameDigest32','receiptDigest32'])h32(v[key]);
  for(const key of ['bidId28','acceptId28','msg3Id28','messageId28'])followerHex(v[key],28);
  if(followerDeadline(v.validUntil)>state.session.deadline)return fail('artifact');
  return followerExpose(Object.freeze({...v}) as unknown as NativeFollowerLockSpendReceipt,state.session);
}
function followerLtcRequest(text:unknown,s:Session):NativeFollowerLtcRequest {
  const v=plain(followerJson(text),['lock_txid','lock_script_pubkey','refund_txid','refund_script_pubkey','claim_txid']);
  for(const key of ['lock_txid','refund_txid','claim_txid'])h32(v[key]);
  for(const key of ['lock_script_pubkey','refund_script_pubkey'])if(typeof v[key]!=='string'||!/^([0-9a-f]{2}){1,10000}$/.test(v[key]))return fail('artifact');
  return followerExpose(Object.freeze({...v}) as unknown as NativeFollowerLtcRequest,s);
}
function followerLtcSnapshot(text:unknown,state:FollowerOwner):NativeFollowerLtcSnapshot {
  const v=plain(followerJson(text),['schema','kind','session32','graph32','msg4Receipt32','receiptDigest32','requestDigest32','targetDigest32','wowAddress','amountAtoms','feeRateCeiling','sourceId32','tipHeight','tipHash32','observedAt','validUntil','fundingReady','requiresFreshEvidence']);
  if(v.schema!==1||v.kind!=='follower-ltc-lock-snapshot'||v.fundingReady!==false||v.requiresFreshEvidence!==true||v.session32!==state.protocolSession32)return fail('artifact');
  for(const key of ['session32','graph32','msg4Receipt32','receiptDigest32','requestDigest32','targetDigest32','sourceId32','tipHash32'])h32(v[key]);
  for(const key of ['amountAtoms','feeRateCeiling','tipHeight','observedAt','validUntil'])uint(v[key]);
  if(uint(v.amountAtoms)===0n||uint(v.feeRateCeiling)===0n||typeof v.wowAddress!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{95,110}$/.test(v.wowAddress))return fail('artifact');
  const validUntil=followerDeadline(v.validUntil);
  if(validUntil>state.session.deadline)return fail('artifact');
  if(followerDeadline(v.observedAt)>state.session.checkOwner())return fail('clock');
  // The native recovery capsule derives its exclusive first-exposure cutoff from this verified MSG4 expiry.
  const fundingDeadline=validUntil-nativePairCompletionBudgetSeconds(state.session.pair);
  return followerExpose(Object.freeze({...v,fundingDeadline}) as unknown as NativeFollowerLtcSnapshot,state.session);
}
