/// <reference path="./protocol-owner-wasm.d.ts" />
import { BASICSWAP_MAX_RELAYS } from './relay-presets';
import { extensionPageOk } from '../../internal/extension-page';
import {activePrivateBrowserCandidate,currentPrivateBrowserCandidatePin,type PrivateBrowserCandidatePin} from '../../internal/native-private-browser-candidate';
import { matchesCreatedReadyHistory, selectedPrivateC8ReadyHistory } from '../../internal/native-private-c8-history';
import {nativeChainPair,nativePairFromAssets,nativePairFromDirection,nativePairFromAlgorithm,nativePairAlgorithm,LEGACY_NATIVE_CHAIN_PAIR,type NativeChainPair,type NativeUtxoAsset} from './chain-pair';
import {validateLtcLedgerEnvelope,utxoAssetHeader} from '../../payments/utxo-spend-ledger';
import {currentSyntheticHistoricalSettlementQualification,assertSyntheticHistoricalSettlementBinding} from '../../internal/native-leader-funding-qualification';
import {assertNativeHistoricalProduct,assertNativeSavedFollowerProduct,currentNativeHistoricalProduct,NativeHistoricalProductRefusal,sameNativeHistoricalTuple} from '../../internal/native-historical-product';
import { encodeSpendLedgerBackup, decodeSpendLedgerBackup, spendLedgerEnvelopeBytes } from '../../payments/spend-ledger-backup';
import {walletWasmArtifactDigest} from '@smirk/wasm';
import {consumeReverseFollowerOriginal,assertReverseFollowerOriginal,consumeReverseLeaderOriginal,reverseLeaderOriginalFacts,reverseLeaderOriginalOfferDigest,bindReverseLeaderContinuity,type ReverseFollowerOriginalBinding,type ReverseLeaderOriginalBinding} from './protocol-reverse-owner';
import {currentOrdinaryFollowerAdmission,currentHistoricalFollowerSupport,assertOrdinaryFollowerTerms,type OrdinaryFollowerAdmission,type OrdinaryFollowerSupport,type OrdinaryFollowerSurface} from '../../internal/native-ordinary-follower-admission';
import type {ForwardFollowerCampaign} from '../../internal/native-forward-follower-campaign';
import {currentOrdinaryLeaderAdmission,assertOrdinaryLeaderTerms,ordinaryLeaderArtifactMatches,ordinaryLeaderProposal,type OrdinaryLeaderProposal,type OrdinaryLeaderAdmission} from '../../internal/native-ordinary-leader-admission';
import type { WowEvidenceDiagnostic } from './settlement-wow-diagnostic';
import { assertOwnedOperation, assertWowSpendAdmission, type WowSpendAdmission, type WowSpendOperationRef, type WowOwnedOperationView } from '../../payments/wow-spend-ledger';
import { nativeFollowerRecoveryLocator, nativeFollowerOriginalNamespace, nativeFollowerRecoveryMetadata, nativeFollowerPurposeDigest, nativeFollowerBackupSourceFacts, validateNativeFollowerBackupBundle, validateCurrentFollowerCheckpointBundle, type NativeFollowerBackupSource, type NativeFollowerRecoveryMetadata, type NativeFollowerBackupBundle } from './follower-backup';
import { privacySpendKind, type WowFollowerPurpose } from '../../payments/wow-spend-ledger-record';
import type { ProtocolSuccessorCandidate } from './protocol-storage-supervisor';
import { nativeLeaderApprovalCommitment, assertFirstNativeLeaderPlan } from '../../internal/native-first-leader-admission';
import type { FirstOriginalLeaderAdmission } from '../../internal/first-original-leader-admission';
import { api } from '../../api';
import { ProtocolDatabase } from './protocol-indexeddb';
import { canonicalJson } from '../../state/session-state';
import { type OriginalLtcInputIdentity, leaderSettlementFundingPhase, historicalSettlementFunding, assertLtcBackupInventoryUnfunded, assertLtcMultiBackupInventoryUnfunded, assertUtxoSettledBackupInventory,readUtxoFundingLeaseAssetInventory, claimLtcFundingLeaseContinuity, claimLtcMultiFundingLeaseContinuity, assertLtcFundingLeaseContinuity, consumeLtcFundingLeaseContinuity, readLtcFundingLeaseInventory, ltcLedgerAad, type LtcFundingLeaseContinuity, type LtcBackupSnapshotSession } from '../../payments/utxo-spend-ledger';
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from './settlement-backup-format';
import {claimCreatedColdRestartCase,type NativeSettlementRestartRef} from './settlement-restore';
import { NativeSettlementBackupRefusal, backupFail, backupMetadata, backupComponents, assertBackupComponentsUnchanged, serializeBackupEnvelope, validateNativeSettlementBackupBundle, validateNativeSettlementBackupBundleV2, validateNativeSettlementBackupBundleV3, validateNativeSettlementBackupBundleV4, validateNativeSettlementCreatedArchive,type NativeSettlementCreatedArchive,type NativeRetainedHistory, type NativeSettlementBackupBundle, type NativeSettlementMultiBackupBundle, type NativeSettlementBackupBundleV3, type NativeSettlementBackupMetadata, type NativeSettlementBackupComponents } from './settlement-backup';
import { writeFollowerBackupFolder, type FollowerBackupFolder } from './follower-backup-folder';
import { createReadyBackupFileFlow, saveReadyBackupFile, reopenReadyBackupFile, consumeReadyBackupFileReadback, closeReadyBackupFileFlow, readyBackupFilePlatform, type ReadyBackupFileFlow, type ReadyBackupFileProof } from './settlement-backup-file-flow';
import { sha256 } from '@noble/hashes/sha256';
import { hkdf } from '@noble/hashes/hkdf';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { MAX_PROTOCOL_BYTES, ProtocolStoreError, copyBytes, sameBytes,
  type StoreCause, type StoreFailure } from './protocol-indexeddb';
import { Transaction } from '@scure/btc-signer';
import { readLtcCreatedArchiveRow,readPreservedCreatedAssociation,readLtcPreReadyAssociation,assertLtcSpendLease, consumeProtocolUnsignedCompletion, validateLtcSpendPlan, type LtcSpendLease, type LtcSpendPlan, type LtcPlanInput, type ProtocolReservationAssociation, type ProtocolUnsignedRef } from '../../payments/utxo-spend-ledger';
import { WalletKeystore, type UnlockedWallet, type NativeSettlementBackupCodec, type NativeFollowerBackupCodec, type SyntheticLeaderCreation, type FirstNativeLeaderEnrollment } from '../../keystore';
import { NativeRecoveryCatalog, type NativeRecoveryPage, type NativeRecoveryPageCursor } from './protocol-recovery-catalog';
import { nativeRecoveryLocatorId, validateRecoveryDescriptor, validatePreparedAcknowledgement, type NativePreparedAcknowledgement, type NativeRecoveryLocator } from './protocol-recovery';
import { ProtocolStorageSupervisor, type ProtocolAdmission, type ProtocolGrant } from './protocol-storage-supervisor';
import { SettlementStore } from './settlement-store';
import { SettlementRuntime, settlementBackendIdentity } from './settlement-runtime';
import { readSettlementLtcEvidence as transportLtc, registerSettlementWowWatch as transportWatch,
  discoverSettlementWowDeposits as transportDiscoverWow, readSettlementWowEvidence as transportWow, readSettlementWowSweepEvidence as transportWowSweep, sampleSettlementWowRingIndices, settlementWowEvidenceFailure, dispatchSettlementWire, broadcastSettlementLtc, broadcastSettlementWow,
  type SettlementTransportScope, type LtcEvidenceRequest, type SettlementDispatchKind,
} from './settlement-transport';
import { MAX_SETTLEMENT_CAPSULE, settlementDigest, settlementHash, settlementObject, validateSettlementDescriptor, validateSettlementPolicy, type SettlementDescriptor } from './settlement-record';

/** The shell can enroll or observe. Only the fixed native handoffs can mutate locator facts. */
export interface NativeRecoveryCatalogAccess {
  enroll():Promise<void>;
  read(id:string):Promise<NativeRecoveryLocator>;
  list(cursor?:NativeRecoveryPageCursor|null,limit?:number):Promise<NativeRecoveryPage>;
  close():Promise<void>;
}
const recoveryCatalogs = new WeakMap<NativeRecoveryCatalogAccess, {wallet:UnlockedWallet;store:NativeRecoveryCatalog}>();
export async function captureNativeRecoveryCatalog(wallet:UnlockedWallet):Promise<NativeRecoveryCatalogAccess> {
  const codec=await WalletKeystore.nativeRecoveryCatalogCodecFor(wallet);
  const store=new NativeRecoveryCatalog(wallet,codec);
  const access=Object.freeze({enroll:()=>store.enroll(),read:(id:string)=>store.read(id),
    list:(cursor:NativeRecoveryPageCursor|null=null,limit=32)=>store.list(cursor,limit),close:()=>store.close()});
  recoveryCatalogs.set(access,{wallet,store});return access;
}
function recoveryStore(access:NativeRecoveryCatalogAccess,wallet:UnlockedWallet):NativeRecoveryCatalog {
  const value=recoveryCatalogs.get(access);if(!value||value.wallet!==wallet)throw refused();return value.store;
}

const MAX_U64 = (1n << 64n) - 1n;
const causes = new Set<StoreCause>(['arguments', 'busy', 'revoked', 'clock', 'session', 'unsupported',
  'deadline', 'database', 'schema', 'durability', 'fence', 'orphan', 'revision', 'quota', 'aborted',
  'message', 'operation', 'worker']);
const kinds = new Set<StoreFailure>(['Conflict', 'LeaseLost', 'ConfirmedNotWritten', 'OutcomeUnknown']);

/** Only the original object is meaningful; its properties carry no capability. */
export interface ProtocolBridgeHost { readonly type: 'protocol-bridge-host' }
interface State {
  readonly supervisor: ProtocolStorageSupervisor;
  host?:ProtocolBridgeHost;
  readonly admission: ProtocolAdmission;
  stopped: boolean;
  leader?: { parent: State; approval: Uint8Array; plan: Uint8Array; trade?: CreatedLeaderTerms };
  follower?: { parent: State; intent: Uint8Array; sourceReadback: Uint8Array; terms?: CreatedFollowerTerms };
  followerRecovery?: FollowerRecoveryState;
  restoredFollower?: RestoredFollowerState;
  recoveryGroup?: { original: State; handedOff?: boolean };
  successor?: { candidate: ProtocolSuccessorCandidate; operation: bigint };
  followerChild?: State;
  leaderChild?: State;
  committedDigest?: Uint8Array;
  readbackDigest?: Uint8Array;
  createdCompleted?: boolean;
  createdAssociation?: ProtocolReservationAssociation;
  createdPlan?: LtcSpendPlan;
  createdLockTxid?: string;
  settlementOpened?: boolean;
  createdValidUntil?: number;
  initialCompletion?: boolean;
  reservation?: Readonly<{ operationId:string; planDigest:string; authorityHistory:string }>;
  recoveryDescriptor?: string;
  recoveryReady?: NativePreparedAcknowledgement;
  recoveryReadyAcknowledged?: boolean;
  readonly epoch: Uint8Array;
  readonly namespace: Uint8Array;
  readonly session: Uint8Array;
  readonly generation: bigint;
  readonly deadline: bigint;
  now: number;
  claimed: boolean;
  lastOperation: bigint;
  grant?: ProtocolGrant;
  fence: Uint8Array | null;
  retirement?: Promise<void>;
  followerCleanup?: Promise<void>;
  restoredFollowerCleanup?: () => Promise<void>;
  followerJobs?: Set<Promise<unknown>>;
}
/** Only the fixed original controller supplies these immutable selection facts. */
export interface CreatedLeaderTerms {
  readonly reverseOriginal?:ReverseLeaderOriginalBinding;
  readonly ordinaryInitialTerms?:Readonly<{proposal:OrdinaryLeaderProposal;approvalId32:string;surface?:'browser'|'desktop'}>;
  readonly wallet: UnlockedWallet;
  readonly lease: LtcSpendLease;
  readonly inputs: readonly LtcPlanInput[];
  readonly amountAtoms: string;
  readonly change: Readonly<{ script: string; valueAtoms: string }> | null;
  readonly maxFeeAtoms: string;
  readonly feeRate: number;
  assertOwner(): void;
  assertAction(): number;
  assertInitialAction?(): number;
  readonly recoveryCatalog?: NativeRecoveryCatalogAccess;
  readonly settlementStore?: SettlementStore;
  captureSettlementRelays?():readonly string[];
  onSettlementOpened?(host: NativeSettlementHost): void;
  assertSettlementAction?(binding: string): number;
  assertFundingAction?(binding: string): number;
  assertRecoveryAction?(binding:string): number;
  readonly backupSignal?: AbortSignal;
  assertBackupAction?(action: 'export-ready-backup' | 'verify-ready-backup', capsule32: string, metadataDigest32: string, sourceDigest32: string): number;
}
export interface CreatedLeaderBinding { readonly type: 'committed-created-leader' }
interface CreatedBindingState {
  lease: LtcSpendLease;
  plan: LtcSpendPlan;
  association: ProtocolReservationAssociation;
  assertOwner(): void;
  assertAction(): void;
}
const createdBindings = new WeakMap<CreatedLeaderBinding, CreatedBindingState>();
/** Relative core consumer only, not a package export or a mint. */
export function consumeCreatedLeaderBinding(binding: CreatedLeaderBinding, lease: LtcSpendLease): CreatedBindingState {
  const state = createdBindings.get(binding);
  if (!state || state.lease !== lease) throw refused();
  state.assertOwner(); state.assertAction(); lease.assertCurrent();
  createdBindings.delete(binding);
  return state;
}
const hosts = new WeakMap<object, State>();
// Caller/WASM reachability is not the terminal-I/O lifetime. A timed-out drain
// remains retained; only an actual successful supervisor cleanup removes it.
const retained = new Set<State>();

function u64(value: unknown, zero = false): value is bigint {
  return typeof value === 'bigint' && value >= (zero ? 0n : 1n) && value <= MAX_U64;
}
function refused(operation = 0n): ProtocolStoreError {
  return new ProtocolStoreError('ConfirmedNotWritten', operation, 'arguments', 'NotSubmitted');
}
function owner(host: unknown, claimed = true): State {
  const state = typeof host === 'object' && host !== null ? hosts.get(host) : undefined;
  if (!state || (claimed && !state.claimed)) throw refused();
  return state;
}
function common(state: State, operation: bigint, tag: string) {
  return { schema: 1, tag, epoch: new Uint8Array(state.epoch), namespace: new Uint8Array(state.namespace),
    operation, fence: state.fence === null ? null : new Uint8Array(state.fence) };
}
function errorReceipt(state: State, operation: bigint, error: unknown, invoked: boolean) {
  let kind: StoreFailure = invoked ? 'OutcomeUnknown' : 'ConfirmedNotWritten';
  let cause: StoreCause = invoked ? 'database' : 'arguments';
  let notWritten: 'NotSubmitted' | 'TerminalAbort' | null = invoked ? null : 'NotSubmitted';
  if (error instanceof ProtocolStoreError && error.operation === operation && kinds.has(error.kind) && causes.has(error.cause)) {
    const consistent = error.kind === 'ConfirmedNotWritten'
      ? error.notWritten === 'NotSubmitted' || error.notWritten === 'TerminalAbort'
      : error.notWritten === undefined;
    if (consistent) {
      kind = invoked && error.kind === 'LeaseLost' ? 'OutcomeUnknown' : error.kind;
      cause = error.cause;
      notWritten = kind === 'ConfirmedNotWritten' ? error.notWritten! : null;
    }
  }
  return Object.freeze({ ...common(state, operation, 'error'), kind, cause, notWritten });
}
function observeRetirement(state: State): void {
  if (state.retirement) return;
  state.retirement = state.supervisor.observeTerminalCleanup().then(async () => {
    // A terminal store can be released by an admission callback. Seal the host's
    // complete cleanup before deciding that its retained ownership can end.
    stop(state);
    await state.followerCleanup;
  });
  void state.retirement.then(() => retained.delete(state), () => {
    // A failed terminal release remains unknown and retained, never inferred successful.
  });
}
async function drain(state: State): Promise<void> {
  stop(state);
  const results = await Promise.allSettled([state.supervisor.quiesceAndRelease(), state.followerCleanup,
    ...(state.followerChild?[drain(state.followerChild)]:[]),...(state.leaderChild?[drain(state.leaderChild)]:[])]);
  const failures=results.flatMap(result=>result.status==='rejected'?[result.reason]:[]);
  if(failures.length)throw new AggregateError(failures,'Protocol owner retirement failed.');
}
function stop(state: State): void {
  if (state.stopped) return;
  state.stopped = true;retained.add(state);
  // Publish the once-only obligation before child and supervisor callbacks can
  // reenter this host. Its native and SDK work runs after synchronous revocation.
  state.followerCleanup = Promise.resolve().then(async () => {
    const recovery = state.followerRecovery;
    const resources = recovery ? [...recovery.resources].map(file => closeFollowerFileState(file)) : [];
    if (recovery) resources.push(Promise.resolve().then(() => recovery.native.close()).then(() => {}));
    if (state.restoredFollowerCleanup) resources.push(state.restoredFollowerCleanup());
    const results = await Promise.allSettled(resources);
    await Promise.allSettled([...(state.followerJobs ?? [])]);
    let freeFailed = false;
    if (recovery) try { recovery.native.free(); } catch { freeFailed = true; }
    if (freeFailed || results.some(result => result.status === 'rejected')) throw refused();
  });
  void state.followerCleanup.catch(() => {});
  if (state.followerChild) stop(state.followerChild);
  if (state.leaderChild) stop(state.leaderChild);
  const recovery = state.followerRecovery;
  if (recovery) stop(owner(recovery.host, false));
  state.supervisor.revoke();
  observeRetirement(state);
}
function bound(state: State, namespace: unknown, fence?: unknown): ProtocolGrant | undefined {
  if (!sameBytes(copyBytes(namespace, 32), state.namespace)) throw refused(state.lastOperation);
  if (fence !== undefined && (!state.grant || !state.fence || !sameBytes(copyBytes(fence, 32), state.fence))) {
    throw new ProtocolStoreError('LeaseLost', state.lastOperation, 'fence');
  }
  return state.grant;
}

/** Internal fixture constructor. No database names, storage callbacks or wallet keys. */
export function createProtocolBridgeHost(namespace: Uint8Array, session: Uint8Array, generation: bigint,
  admission: ProtocolAdmission): ProtocolBridgeHost {
  try {
    const ns = copyBytes(namespace, 32); const identity = copyBytes(session, 32);
    if (!u64(generation, true) || !Number.isSafeInteger(admission.validUntil) || admission.validUntil <= 0) throw refused();
    const sample = { now: 0 };
    const supervisor = new ProtocolStorageSupervisor(ns, {
      signal: admission.signal, validUntil: admission.validUntil,
      now() { const value = admission.now(); sample.now = value; return value; },
      assertCurrent() { admission.assertCurrent(); },
    });
    const binding = supervisor.binding();
    const state: State = { supervisor, admission, stopped: false, epoch: binding.epoch, namespace: ns, session: identity, generation,
      deadline: BigInt(admission.validUntil), get now() { return sample.now; }, set now(value) { sample.now = value; },
      claimed: false, lastOperation: 0n, fence: null };
    const host: ProtocolBridgeHost = Object.freeze({ type: 'protocol-bridge-host' });
    state.host=host;hosts.set(host, state);
    return host;
  } catch { throw refused(); }
}

/** Public identity readback only. This never claims a store or creates an admission. */
export function protocolReverseParentIdentity(host:ProtocolBridgeHost,claimed:boolean):Readonly<{namespace32:string;session32:string;generation:string;deadline:string;now:number}>{
  const state=owner(host,claimed);state.admission.assertCurrent();
  if(state.stopped||state.admission.signal.aborted)throw refused();
  if(claimed){if(!state.grant||!state.committedDigest||!state.readbackDigest||!sameBytes(state.committedDigest,state.readbackDigest))throw refused();state.supervisor.checkLive(state.grant);}
  const now=state.admission.now();state.admission.assertCurrent();
  if(state.stopped||state.admission.signal.aborted||!Number.isSafeInteger(now)||now<0||BigInt(now)>=state.deadline)throw refused();
  if(claimed)state.supervisor.checkLive(state.grant!);
  return Object.freeze({namespace32:bytesToHex(state.namespace),session32:bytesToHex(state.session),generation:state.generation.toString(),deadline:state.deadline.toString(),now});
}

export function claimHost(host: ProtocolBridgeHost) {
  const state = owner(host, false);
  if (state.claimed) { stop(state); throw refused(); }
  state.claimed = true; retained.add(state); observeRetirement(state);
  try {
    state.supervisor.binding();
    return Object.freeze({ ...common(state, 0n, 'binding'), session: new Uint8Array(state.session),
      generation: state.generation, deadline: state.deadline, now: BigInt(state.now) });
  } catch { stop(state); throw new ProtocolStoreError('LeaseLost', 0n, 'session'); }
}
export function liveSnapshot(host: ProtocolBridgeHost) {
  const state = owner(host);
  try {
    state.supervisor.binding();
    return Object.freeze({ ...common(state, 0n, 'snapshot'), session: new Uint8Array(state.session),
      generation: state.generation, deadline: state.deadline, now: BigInt(state.now) });
  } catch { stop(state); throw new ProtocolStoreError('LeaseLost', state.lastOperation, 'session'); }
}
async function invoke<T extends ReturnType<typeof common>>(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array,
  prepare: (state: State) => () => Promise<T>) {
  const state = owner(host);
  let invoked = false;
  try {
    if (!u64(operation) || operation <= state.lastOperation) throw refused(u64(operation) ? operation : 0n);
    state.lastOperation = operation;
    bound(state, namespace);
    const work = prepare(state); // Own copies before the first await and host I/O.
    await checkFirstOriginalState(state);bound(state,namespace);
    invoked = true;
    const result=await work();await checkFirstOriginalState(state);bound(state,namespace);return result;
  } catch (error) {
    stop(state);
    return errorReceipt(state, u64(operation) ? operation : 0n, error, invoked);
  }
}
export function acquireCreate(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array) {
  return invoke(host, operation, namespace, state => async () => {
    const grant = await state.supervisor.acquireCreate(operation);
    const binding = state.supervisor.grantBinding(grant);
    state.grant = grant; state.fence = copyBytes(binding.fence, 32);
    return Object.freeze(common(state, operation, 'acquired'));
  });
}
export function openObservation(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array) {
  return invoke(host, operation, namespace, state => async () => {
    const ciphertext = copyBytes(await state.supervisor.openObservation(operation), 40, MAX_PROTOCOL_BYTES);
    return Object.freeze({ ...common(state, operation, 'observed'), ciphertext });
  });
}
export function loadUnderGrant(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array, fence: Uint8Array) {
  return invoke(host, operation, namespace, state => {
    const grant = bound(state, namespace, fence)!;
    return async () => {
      const bytes = await state.supervisor.loadUnderGrant(grant, operation);
      return Object.freeze({ ...common(state, operation, 'loaded'),
        ciphertext: bytes === null ? null : copyBytes(bytes, 40, MAX_PROTOCOL_BYTES) });
    };
  });
}
export function readbackUnderGrant(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array, fence: Uint8Array) {
  return invoke(host, operation, namespace, state => {
    const grant = bound(state, namespace, fence)!;
    return async () => {
      const ciphertext = copyBytes(await state.supervisor.readbackUnderGrant(grant, operation), 40, MAX_PROTOCOL_BYTES);
      const digest = sha256(ciphertext);
      if (state.committedDigest && sameBytes(digest, state.committedDigest)) state.readbackDigest = digest;
      return Object.freeze({ ...common(state, operation, 'readback'), ciphertext });
    };
  });
}
export function compareReplace(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array, fence: Uint8Array,
  expected: Uint8Array | null, ciphertext: Uint8Array) {
  return invoke(host, operation, namespace, state => {
    const grant = bound(state, namespace, fence)!;
    const previous = expected === null ? null : copyBytes(expected, 32);
    const next = copyBytes(ciphertext, 40, MAX_PROTOCOL_BYTES);
    return async () => {
      const ack = await state.supervisor.compareReplace(grant, operation, previous, next);
      if (ack.operation !== operation || !sameBytes(ack.epoch, state.epoch) || !sameBytes(ack.namespace, state.namespace)
        || !state.fence || !sameBytes(ack.fence, state.fence)) throw new ProtocolStoreError('OutcomeUnknown', operation, 'fence');
      state.committedDigest = copyBytes(ack.digest, 32); delete state.readbackDigest;
      return Object.freeze({ ...common(state, operation, 'committed'), digest: copyBytes(ack.digest, 32) });
    };
  });
}
export function checkLive(host: ProtocolBridgeHost, namespace: Uint8Array, fence: Uint8Array) {
  const state = owner(host);
  try {
    state.supervisor.checkLive(bound(state, namespace, fence)!);
    return Object.freeze(common(state, 0n, 'live'));
  } catch { stop(state); throw new ProtocolStoreError('LeaseLost', state.lastOperation, 'fence'); }
}
export function revoke(host: ProtocolBridgeHost): void { stop(owner(host)); }
export async function quiesceAndRelease(host: ProtocolBridgeHost, operation: bigint) {
  const state = owner(host);
  if (!u64(operation, true) || operation !== state.lastOperation) {
    stop(state); return errorReceipt(state, u64(operation, true) ? operation : 0n, undefined, true);
  }
  // This callback is awaited by the active native operation. Joining its own
  // outer follower job here would make native error retirement cyclic.
  stop(state);
  try { await state.supervisor.quiesceAndRelease(); return Object.freeze(common(state, operation, 'released')); }
  catch (error) { return errorReceipt(state, operation, error, true); }
}

/** Retirement only, including an allocated child whose native import never returned. */
export function retireProtocolReverseOwner(host:ProtocolBridgeHost):Promise<void>{
  const state=owner(host,false);stop(state);return drain(state);
}

/** Fixed controller continuation. The original claimed outbox grant is mandatory. */
export function createProtocolLeaderSibling(parentHost: ProtocolBridgeHost, session: Uint8Array, approval: Uint8Array,
  plan: Uint8Array, admission: ProtocolAdmission, trade?: CreatedLeaderTerms): ProtocolBridgeHost {
  const parent = owner(parentHost);let childState:State|undefined;
  try {
    if (!parent.grant || parent.stopped || parent.leader || parent.leaderChild || parent.followerChild) throw refused();
    parent.supervisor.checkLive(parent.grant);
    const identity = copyBytes(session, 32), maker = copyBytes(approval, 32), template = copyBytes(plan, 32);
    if (!identity.some(Boolean) || !maker.some(Boolean) || !template.some(Boolean) || admission.validUntil > Number(parent.deadline)) throw refused();
    const namespace = sha256(concatBytes(new TextEncoder().encode(trade?.reverseOriginal?'Smirk/reverse-requester-leader/protocol-namespace/v1\0':'Smirk/protocol-vault/async-namespace/v3\0'), identity));
    const child = createProtocolBridgeHost(namespace, identity, parent.generation, admission);
    const state = owner(child, false);childState=state;parent.leaderChild=state;
    if (trade) {
      assertLtcSpendLease(trade.lease, trade.wallet);
      if (trade.lease.mode !== 'ledger') throw refused();
      trade.assertOwner(); trade.assertAction();
    }
    state.leader = { parent, approval: maker, plan: template, ...(trade ? { trade: Object.freeze({ ...trade,
      inputs: Object.freeze(trade.inputs.map(input => Object.freeze({ ...input }))),
      change: trade.change ? Object.freeze({ ...trade.change }) : null,
      ...(trade.ordinaryInitialTerms?{ordinaryInitialTerms:Object.freeze({proposal:ordinaryLeaderProposal(trade.ordinaryInitialTerms.proposal),approvalId32:settlementHash(trade.ordinaryInitialTerms.approvalId32),surface:trade.ordinaryInitialTerms.surface??'browser'})}:{}) }) } : {}) };
    if(state.leader.trade?.reverseOriginal){
      const value=state.leader.trade;if(value.ordinaryInitialTerms)throw refused();
      consumeReverseLeaderOriginal(value.reverseOriginal!,parentHost,value.wallet,bytesToHex(state.session),bytesToHex(maker),bytesToHex(template),state.deadline.toString(),value.amountAtoms,value.maxFeeAtoms);
    }
    if(state.leader.trade?.ordinaryInitialTerms)captureOrdinaryLeaderWitness(state);
    parent.supervisor.checkLive(parent.grant);
    if (parent.stopped || parent.admission.signal.aborted) { stop(state); throw refused(); }
    return child;
  } catch (error) { if(childState)stop(childState);stop(parent);throw error; }
}
/** Fixed original requester continuation. Admission comes only from its actual parent. */
export function createProtocolFollowerSibling(parentHost: ProtocolBridgeHost, session: Uint8Array,
  intentCommitment: Uint8Array, deadline: bigint, terms?: CreatedFollowerTerms, origin?:unknown): ProtocolBridgeHost {
  const parent = owner(parentHost);
  let childState: State | undefined;
  const current = () => {
    if (parent.stopped || parent.admission.signal.aborted || !parent.grant) throw refused();
    parent.supervisor.checkLive(parent.grant);
    parent.admission.assertCurrent();
    if (parent.stopped || parent.admission.signal.aborted) throw refused();
  };
  try {
    current();
    if (parent.follower || parent.followerChild || parent.leader || parent.leaderChild || !parent.committedDigest || !parent.readbackDigest
      || !sameBytes(parent.committedDigest, parent.readbackDigest) || !u64(deadline)
      || deadline > parent.deadline || deadline > BigInt(Number.MAX_SAFE_INTEGER)) throw refused();
    const identity = copyBytes(session, 32), intent = copyBytes(intentCommitment, 32);
    if (!identity.some(Boolean) || !intent.some(Boolean) || BigInt(parent.admission.now()) >= deadline) throw refused();
    const namespace = sha256(concatBytes(new TextEncoder().encode(terms?.reverseOriginal?'Smirk/reverse-maker-follower/protocol-namespace/v1\0':'Smirk/protocol-vault/async-namespace/v2\0'), identity));
    const child = createProtocolBridgeHost(namespace, identity, parent.generation, {
      signal: parent.admission.signal, validUntil: Number(deadline),
      now() { current(); return parent.admission.now(); },
      assertCurrent: current,
    });
    childState = owner(child, false);
    childState.follower = { parent, intent, sourceReadback: new Uint8Array(parent.readbackDigest), ...(terms ? { terms: retainFollowerTerms(terms) } : {}) };
    if (terms) {
      if(terms.reverseOriginal){if(origin!==undefined)throw refused();consumeReverseFollowerOriginal(terms.reverseOriginal,parentHost,terms.native,terms.wallet,bytesToHex(childState.session),childState.deadline.toString(),terms.source,terms.maxFee,terms.negotiatedFeeRateCeiling);}
      else captureOrdinaryFollowerWitness(childState,origin,parentHost);
      terms.assertOwner();if(WalletKeystore.privacySpendGateFor(terms.wallet,nativePairFromAlgorithm(terms.source.algorithmId,'follower-recovery').privacyAsset)!==terms.gate)throw refused();
    }
    else if(origin!==undefined)throw refused();
    current();
    parent.followerChild = childState;
    return child;
  } catch (error) {
    if (childState) stop(childState);
    stop(parent);
    throw error;
  }
}
/** One final sampled time supplies both owner and plan observations. */
export function leaderSnapshot(host: ProtocolBridgeHost) {
  const state = owner(host), linked = state.leader;
  try {
    if (!linked || !linked.parent.grant) throw refused();
    linked.parent.supervisor.checkLive(linked.parent.grant);
    if (state.grant) state.supervisor.checkLive(state.grant); else state.supervisor.binding();
    if (state.stopped || linked.parent.stopped || state.admission.signal.aborted || linked.parent.admission.signal.aborted) throw refused();
    return Object.freeze({ ...common(state, 0n, 'leader'), session: new Uint8Array(state.session), generation: state.generation,
      deadline: state.deadline, now: BigInt(state.now), ownerScope: new Uint8Array(linked.parent.namespace),
      ownerApproval: new Uint8Array(linked.approval), planCommitment: new Uint8Array(linked.plan) });
  } catch (error) { stop(state); if (linked) stop(linked.parent); throw error; }
}

/** Fixed WASM completion import. The original controller never receives a label minter. */
export function completeLeaderCreated(host: ProtocolBridgeHost, value: unknown): CreatedLeaderBinding {
  const state = owner(host), linked = state.leader, terms = linked?.trade;
  if (!linked || !terms || state.createdCompleted || !state.fence || !state.grant || !state.readbackDigest
    || !state.committedDigest || !sameBytes(state.readbackDigest, state.committedDigest)) throw refused();
  terms.assertOwner(); const now = terms.assertAction(); assertLtcSpendLease(terms.lease, terms.wallet);
  leaderSnapshot(host);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw refused();
  const p = value as Record<string, unknown>;
  const hash = (key: string): string => {
    const v = p[key]; if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v)) throw refused(); return v;
  };
  if (p.schema !== 1 || p.tag !== 'leader-prepared' || p.fundingReady !== false || p.lockVout !== 0
    || hash('session32') !== bytesToHex(state.session) || hash('storeNamespace32') !== bytesToHex(state.namespace)
    || hash('ownerScope32') !== bytesToHex(linked.parent.namespace) || hash('makerApproval32') !== bytesToHex(linked.approval)
    || hash('templateCommitment32') !== bytesToHex(linked.plan) || hash('checkpointDigest32') !== bytesToHex(state.readbackDigest)
    || typeof p.checkpointRevision !== 'string' || (!/^[1-9][0-9]{0,19}$/.test(p.checkpointRevision) || BigInt(p.checkpointRevision) > (1n << 64n)-1n)
    || typeof p.validUntil !== 'number' || !Number.isSafeInteger(p.validUntil) || now >= p.validUntil
    || p.validUntil > Number(state.deadline)) throw refused();
  const raw = p.unsignedLock;
  if (!Array.isArray(raw) || raw.length < 10 || raw.length > 32768 || raw.some(v => !Number.isInteger(v) || v < 0 || v > 255)) throw refused();
  const wire = Uint8Array.from(raw), tx = Transaction.fromRaw(wire, { allowUnknownOutputs: true });
  if (tx.version !== 2 || tx.lockTime !== 0 || bytesToHex(tx.unsignedTx) !== bytesToHex(wire)
    || tx.inputsLength !== terms.inputs.length || tx.outputsLength !== (terms.change ? 2 : 1)) throw refused();
  for (let n = 0; n < terms.inputs.length; n++) {
    const actual = tx.getInput(n), expected = terms.inputs[n]!;
    if (!actual.txid || bytesToHex(actual.txid) !== expected.txid || actual.index !== expected.vout || actual.sequence !== expected.sequence
      || (actual.finalScriptSig?.length ?? 0) !== 0 || (actual.finalScriptWitness?.length ?? 0) !== 0) throw refused();
  }
  const outputs = Array.from({ length: tx.outputsLength }, (_, n) => {
    const output = tx.getOutput(n); if (!output.script || output.amount === undefined) throw refused();
    return { script: bytesToHex(output.script), valueAtoms: String(output.amount) };
  });
  if (!/^0020[0-9a-f]{64}$/.test(outputs[0]!.script) || outputs[0]!.valueAtoms !== terms.amountAtoms
    || (terms.change && (outputs[1]!.script !== terms.change.script || outputs[1]!.valueAtoms !== terms.change.valueAtoms))) throw refused();
  const plan = validateLtcSpendPlan({ ...utxoAssetHeader(terms.lease.asset), schema: 1, version: 2, lockTime: 0, inputs: terms.inputs, outputs,
    amountAtoms: terms.amountAtoms, feeAtoms: terms.maxFeeAtoms, feeRate: terms.feeRate });
  const association: ProtocolReservationAssociation = Object.freeze({ ownerScope: hash('ownerScope32'), makerApproval: hash('makerApproval32'),
    session: hash('session32'), graph: hash('graphDigest32'), template: hash('templateCommitment32'), namespace: hash('storeNamespace32'),
    checkpoint: hash('checkpointDigest32'), checkpointRevision: p.checkpointRevision });
  terms.assertOwner(); terms.assertAction(); terms.lease.assertCurrent();
  state.createdCompleted = true;
  state.createdAssociation = association;
  state.createdPlan = plan;
  state.createdLockTxid = bytesToHex(sha256(sha256(wire)).reverse());
  state.createdValidUntil = p.validUntil;
  const binding: CreatedLeaderBinding = Object.freeze({ type: 'committed-created-leader' });
  createdBindings.set(binding, { lease: terms.lease, plan, association, assertOwner: terms.assertOwner,
    assertAction: () => { terms.assertAction(); } });
  return binding;
}

/** Fixed native import at the original first-preview completion boundary. */
export function completeLeaderInitialAdmission(host: ProtocolBridgeHost, reference: ProtocolUnsignedRef): string {
  const state = owner(host), linked = state.leader, terms = linked?.trade, association = state.createdAssociation;
  if (!linked || !terms?.assertInitialAction || !association || !state.createdCompleted || state.initialCompletion
    || !state.grant || !state.fence || !state.readbackDigest || !state.committedDigest
    || !sameBytes(state.readbackDigest, state.committedDigest)
    || association.checkpoint !== bytesToHex(state.readbackDigest)) throw refused();
  terms.assertOwner(); terms.assertInitialAction(); leaderSnapshot(host);
  const reservation = consumeProtocolUnsignedCompletion(reference, terms.wallet, association);
  const now = terms.assertInitialAction(); terms.assertOwner(); leaderSnapshot(host);
  if(state.createdValidUntil===undefined||now>=state.createdValidUntil)throw refused();
  state.initialCompletion = true;
  state.reservation = Object.freeze({ ...reservation });
  return JSON.stringify({ schema: 1, ...association, ...reservation, fence: bytesToHex(state.fence), now });
}

function recoveryAction(state: State, msg3: string): void {
  const terms = state.leader?.trade, association = state.createdAssociation, reservation = state.reservation;
  if (!terms?.assertRecoveryAction || !terms.recoveryCatalog || !association || !reservation || !state.initialCompletion
    || !state.grant || !state.fence || state.stopped) throw refused();
  const base = bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/owned-leader/continuation/v1\0'),
    new TextEncoder().encode(association.session), new TextEncoder().encode(association.graph), new TextEncoder().encode(reservation.operationId))));
  terms.assertOwner(); terms.assertRecoveryAction(base + msg3); leaderSnapshot(stateHost(state));
}
// State objects never leave this module. Reverse lookup is used only by fixed native completions.
const recoveryHosts = new WeakMap<State, ProtocolBridgeHost>();
function stateHost(state: State): ProtocolBridgeHost { const host = recoveryHosts.get(state); if (!host) throw refused(); return host; }

/** Fixed native pre-V5 handoff. Metadata alone cannot select an unrelated owner or reservation. */
export async function registerLeaderRecovery(host: ProtocolBridgeHost, text: string): Promise<string> {
  const state = owner(host), terms = state.leader?.trade, association = state.createdAssociation, reservation = state.reservation;
  recoveryHosts.set(state, host);
  if (!terms?.recoveryCatalog || !association || !reservation || state.recoveryDescriptor || !state.readbackDigest
    || !state.committedDigest || !sameBytes(state.readbackDigest, state.committedDigest)) throw refused();
  const d = validateRecoveryDescriptor(text), original = JSON.parse(d.ownerDescriptorJson) as Record<string, unknown>;
  const walletScope = bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),
    Uint8Array.from(terms.wallet.fingerprint.match(/../g)!.map(v=>parseInt(v,16))), new Uint8Array([1]))));
  if (d.session.walletScope32 !== walletScope || original.storeNamespace32 !== association.ownerScope
    || original.approvalCommitment32 !== association.makerApproval || d.session32 !== association.session
    || d.protocolNamespace32 !== association.namespace || d.graphDigest32 !== association.graph
    || d.templateCommitment32 !== association.template || d.createdCheckpointDigest32 !== association.checkpoint
    || d.createdCheckpointRevision !== association.checkpointRevision || d.sourceV3Digest32 !== bytesToHex(state.readbackDigest)
    || Object.keys(reservation).some(key=>d.reservation[key as keyof typeof reservation]!==reservation[key as keyof typeof reservation])) throw refused();
  recoveryAction(state, d.msg3Digest32);
  // Retain the exact association before scheduling CAS. Unknown registration cannot allocate a replacement.
  state.recoveryDescriptor = text;
  await checkFirstOriginalState(state);recoveryAction(state,d.msg3Digest32);
  const row = await recoveryStore(terms.recoveryCatalog,terms.wallet).registerPending(text);
  await checkFirstOriginalState(state);
  recoveryAction(state, d.msg3Digest32);
  if (row.phase !== 'Pending' || row.descriptor !== text || row.id !== nativeRecoveryLocatorId(text)) throw refused();
  return row.id;
}
/** Fixed native Prepared completion after exact protocol terminal readback. */
export async function completeLeaderRecovery(host: ProtocolBridgeHost, text: string): Promise<string> {
  const state = owner(host), terms = state.leader?.trade, descriptor = state.recoveryDescriptor;
  if (!terms?.recoveryCatalog || !descriptor || state.recoveryReady || !state.readbackDigest || !state.committedDigest
    || !sameBytes(state.readbackDigest, state.committedDigest) || text.length > 4096) throw refused();
  const acknowledgement = validatePreparedAcknowledgement(JSON.parse(text), descriptor);
  recoveryAction(state, acknowledgement.msg3Digest32);
  if (acknowledgement.checkpointDigest32 !== bytesToHex(state.readbackDigest)) throw refused();
  state.recoveryReady = acknowledgement;
  await checkFirstOriginalState(state);recoveryAction(state,acknowledgement.msg3Digest32);
  const row = await recoveryStore(terms.recoveryCatalog,terms.wallet).completeReady(acknowledgement.locatorId, acknowledgement);
  await checkFirstOriginalState(state);
  recoveryAction(state, acknowledgement.msg3Digest32);
  if (row.phase !== 'Ready' || row.descriptor !== descriptor || !row.prepared || Object.keys(acknowledgement).some(key=>row.prepared![key as keyof NativePreparedAcknowledgement]!==acknowledgement[key as keyof NativePreparedAcknowledgement])) throw refused();
  state.recoveryReadyAcknowledged = true;
  return row.id;
}

/** Opaque native storage owner. Public fields carry no storage or spending authority. */
export interface NativeSettlementHost { readonly type: 'native-leader-settlement-host' }
export interface NativePreparedFundingBinding { readonly type: 'native-prepared-funding' }
export interface NativeExactFundingRetryBinding {readonly type:'native-exact-funding-retry'}
export interface NativeSettlementAcknowledgement {
  readonly schema: 1; readonly tag: 'leader-settlement-prepared';
  readonly session32: string; readonly graphDigest32: string;
  readonly reservationOperation32: string; readonly planDigest32: string; readonly authorityHistory32: string;
  readonly sourceV5Digest32: string; readonly readyPreparedDigest32: string; readonly v6PreparedDigest32: string;
  readonly preparationDigest32: string; readonly originWatchReceiptDigest32: string;
  readonly capsuleDigest32: string; readonly checkpointDigest32: string; readonly checkpointRevision: string;
  readonly unsignedLockTxid: string; readonly watchReceiptDigest32: string; readonly ltcPreflightDigest32: string;
}
/** Components came from an original host and two coherent reads, not a completed archive. */
export interface NativeSettlementBackupComponentRef { readonly type: 'native-settlement-backup-components' }
interface SettlementHostState {
  readonly original?: State;
  readonly historicalCurrent?:()=>void;
  readonly runtime: SettlementRuntime;
  readonly wallet32: string;
  readonly relayUrls: readonly string[];
  readonly wallet: UnlockedWallet;
  readonly store: SettlementStore;
  readonly id: string;
  readonly descriptorJson: string;
  readonly descriptor: SettlementDescriptor;
  closed: boolean;
  closing?: Promise<void>;
  committed?: string;
  readback?: string;
  revision?: number;
  watchReceiptDigest32?: string;
  preparationDigest32?: string;
  originWatchReceiptDigest32?: string;
  watchCurrent?: () => void;
  capabilitiesCurrent?: () => void;
  ltcPreflightCurrent?: () => void;
  ltcPreflightDigest32?: string;
  completed: boolean;
  fundingBinding?: NativePreparedFundingBinding;
  fundingContinuity?:FundingContinuityState;
  readonly backupAction?: CreatedLeaderTerms['assertBackupAction'];
  readonly backupSignal?: AbortSignal;
  readonly backupOwner?: () => void;
  backupResources?: Set<LeaderBackupResource>;
  backupJobs?: Set<Promise<unknown>>;
  backupAbort?: () => void;
}
function settlementPair(state:Pick<SettlementHostState,'descriptor'>):Readonly<NativeChainPair>{
 const recovery=validateRecoveryDescriptor(state.descriptor.recoveryDescriptorJson);return nativePairFromDirection(JSON.parse(recovery.ownerDescriptorJson).direction).pair;
}
const settlementHosts = new WeakMap<NativeSettlementHost, SettlementHostState>();
interface FirstNativeLeaderOriginal {
  readonly enrollment:FirstNativeLeaderEnrollment;readonly wallet:UnlockedWallet;readonly parent:State;
  readonly policy:Readonly<FirstOriginalLeaderAdmission>;readonly descriptor:Readonly<Record<string,unknown>>;
  readonly source:NativeSettlementBackupBundle['source'];continuity?:FundingContinuityState;
}
interface OrdinaryLeaderWitness {
  readonly policy:Readonly<OrdinaryLeaderAdmission>;readonly proposal:OrdinaryLeaderProposal;readonly approvalId32:string;
  readonly parent:State;readonly wallet:UnlockedWallet;readonly source:NativeSettlementBackupBundle['source'];continuity?:FundingContinuityState;
}
const ordinaryLeaderWitnesses=new WeakMap<State,OrdinaryLeaderWitness>();
const ordinaryBuiltProduct=(import.meta as ImportMeta&{readonly __SMIRK_ORDINARY_LEADER_NATIVE_PRODUCT__?:unknown}).__SMIRK_ORDINARY_LEADER_NATIVE_PRODUCT__;
function nativeProductIdentity(){
 const value=settlementObject(ordinaryBuiltProduct,['surface','sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32']);
 if(value.surface!=='browser'&&value.surface!=='desktop'||typeof value.sourceCommit40!=='string'||!/^[a-f0-9]{40}$/.test(value.sourceCommit40)||!/[1-9a-f]/.test(value.sourceCommit40)
  ||['nativeInputsDigest32','productWasmDigest32','productGlueDigest32'].some(key=>typeof value[key]!=='string'||!/^[a-f0-9]{64}$/.test(value[key] as string)||!/[1-9a-f]/.test(value[key] as string)))throw refused();return value;
}
function nativeProductSurface():'browser'|'desktop'{return nativeProductIdentity().surface as 'browser'|'desktop';}
function nativeProductTuple(){const v=nativeProductIdentity();return {sourceCommit40:v.sourceCommit40,nativeInputsDigest32:v.nativeInputsDigest32,productWasmDigest32:v.productWasmDigest32,productGlueDigest32:v.productGlueDigest32};}
function ordinaryLoadedSource(policy:Readonly<OrdinaryLeaderAdmission>,wallet?:UnlockedWallet):NativeSettlementBackupBundle['source']{
  const tuple=nativeProductTuple();
  const walletArtifact=walletWasmArtifactDigest();
  if(walletArtifact.state!=='ready')throw refused();
  const source=Object.freeze({...tuple,walletWasmDigest32:walletArtifact.digest32,algorithmId:policy.source.algorithmId}) as unknown as NativeSettlementBackupBundle['source'];
  if(!ordinaryLeaderArtifactMatches(policy,source))throw refused();
  if(policy.surface==='native-desktop'){if(!wallet)throw refused();WalletKeystore.assertOrdinaryDesktopContext(wallet,policy);return source;}
  const browser=(globalThis as typeof globalThis&{chrome?:{runtime?:{id?:string;getManifest?():{manifest_version?:number}}}}).chrome?.runtime;
  if(typeof location==='undefined'||!extensionPageOk(policy.extensionId,browser)||browser.getManifest?.().manifest_version!==3||typeof window==='undefined'||window.top!==window)throw refused();
  return source;
}
/** Called only while creating a genuine ledger-backed native child; data cannot create a witness. */
function captureOrdinaryLeaderWitness(state:State):void{
  const terms=state.leader?.trade,selection=terms?.ordinaryInitialTerms,policy=selection?currentOrdinaryLeaderAdmission(selection.surface,nativeChainPair(selection.proposal.coin_from,selection.proposal.coin_to).pair):null;
  if(!policy||!terms||!selection||!state.leader||ordinaryLeaderWitnesses.has(state))throw refused();
  const source=ordinaryLoadedSource(policy,terms.wallet);assertOrdinaryLeaderTerms(policy,selection.proposal);assertLtcSpendLease(terms.lease,terms.wallet);
  const scope=bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(terms.wallet.fingerprint),new Uint8Array([1]))));
  if(bytesToHex(state.leader.approval)!==nativeLeaderApprovalCommitment(scope,selection.approvalId32,selection.proposal)
    ||state.leader.parent.deadline!==BigInt(selection.proposal.deadline)||terms.amountAtoms!==selection.proposal.amount_from)throw refused();
  ordinaryLeaderWitnesses.set(state,{policy,proposal:selection.proposal,approvalId32:selection.approvalId32,parent:state.leader.parent,wallet:terms.wallet,source});
}
function assertOrdinaryInitialRelease(saved:FundingContinuityState,witness:OrdinaryLeaderWitness):void{
  const policy=currentOrdinaryLeaderAdmission(witness.policy.surface==='native-desktop'?'desktop':'browser',nativeChainPair(witness.proposal.coin_from,witness.proposal.coin_to).pair),original=saved.state.original,terms=original?.leader?.trade,plan=original?.createdPlan;
  if(!policy||canonicalJson(policy)!==canonicalJson(witness.policy)||!original||ordinaryLeaderWitnesses.get(original)!==witness
    ||!terms||terms.wallet!==witness.wallet||saved.state.wallet!==witness.wallet||original.leader?.parent!==witness.parent||!plan
    ||!saved.facts.file.flow||readyBackupFilePlatform(saved.facts.file.flow)!==(witness.policy.surface==='native-desktop'?'desktop':'browser')
    ||canonicalJson(saved.facts.stamp.source)!==canonicalJson(witness.source)||witness.continuity&&witness.continuity!==saved)throw refused();
  if(canonicalJson(ordinaryLoadedSource(policy,witness.wallet))!==canonicalJson(witness.source))throw refused();assertOrdinaryLeaderTerms(policy,witness.proposal);
  const descriptor=JSON.parse(validateRecoveryDescriptor(saved.state.descriptor.recoveryDescriptorJson).ownerDescriptorJson) as Record<string,unknown>;
  const scope=bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(witness.wallet.fingerprint),new Uint8Array([1]))));
  if(descriptor.network!=='mainnet'||descriptor.role!=='leader'||descriptor.direction!==`${nativeChainPair(witness.proposal.coin_from,witness.proposal.coin_to).pair.utxoAsset}-for-${nativeChainPair(witness.proposal.coin_from,witness.proposal.coin_to).pair.privacyAsset}`||descriptor.codec!=='owned-offer-v2'
    ||descriptor.walletScope32!==scope||descriptor.storeNamespace32!==bytesToHex(witness.parent.namespace)||descriptor.approvalID32!==witness.approvalId32
    ||descriptor.approvalCommitment32!==nativeLeaderApprovalCommitment(scope,witness.approvalId32,witness.proposal)
    ||descriptor.backendIdentity32!==saved.state.descriptor.backendIdentity32||plan.amountAtoms!==witness.proposal.amount_from
    ||BigInt(plan.feeAtoms)>BigInt(policy.limits.ltcFundingFeeAtoms)||BigInt(validateSettlementPolicy(saved.state.descriptor.policyJson).wowMaxFee)>BigInt(policy.limits.wowSweepFeeAtoms))throw refused();
  witness.continuity=saved;
}
/** Reverse requester admission uses its own original witness and WOW-first descriptor. */
function assertReverseInitialRelease(saved:FundingContinuityState,reference:ReverseLeaderOriginalBinding):void{
  const original=saved.state.original,trade=original?.leader?.trade,parent=original?.leader?.parent,plan=original?.createdPlan;
  if(!original||!trade||!parent||!parent.host||!plan||trade.reverseOriginal!==reference||trade.wallet!==saved.state.wallet||!saved.facts.file.flow)throw refused();
  const witness=reverseLeaderOriginalFacts(reference,parent.host,trade.wallet,true),source={...witness.source,algorithmId:nativePairAlgorithm(nativeChainPair(witness.proposal.coin_from,witness.proposal.coin_to).pair,'leader-settlement')};
  if(readyBackupFilePlatform(saved.facts.file.flow)!==witness.surface||canonicalJson(saved.facts.stamp.source)!==canonicalJson(source))throw refused();
  const descriptor=JSON.parse(validateRecoveryDescriptor(saved.state.descriptor.recoveryDescriptorJson).ownerDescriptorJson) as Record<string,unknown>;
  if(canonicalJson(descriptor)!==canonicalJson(witness.descriptor)||descriptor.network!=='mainnet'||descriptor.role!=='leader'||descriptor.direction!==`${nativeChainPair(witness.proposal.coin_from,witness.proposal.coin_to).pair.privacyAsset}-for-${nativeChainPair(witness.proposal.coin_from,witness.proposal.coin_to).pair.utxoAsset}`||descriptor.codec!=='owned-reverse-request-v1'
    ||descriptor.backendIdentity32!==saved.state.descriptor.backendIdentity32||plan.amountAtoms!==witness.proposal.amount_to
    ||BigInt(plan.feeAtoms)>BigInt(witness.policy.limits.ltcFundingFeeAtoms)||BigInt(validateSettlementPolicy(saved.state.descriptor.policyJson).wowMaxFee)>BigInt(witness.policy.limits.wowSweepFeeAtoms))throw refused();
  bindReverseLeaderContinuity(reference,saved);
}
const firstNativeLeaderOriginals=new WeakMap<State,FirstNativeLeaderOriginal>();
const firstNativeLeaderHosts=new WeakMap<SettlementHostState,FirstNativeLeaderOriginal>();
/** Only an initialized actual original host can bind a password-verified enrollment. */
export function bindFirstNativeLeaderOriginal(host:ProtocolBridgeHost,enrollment:FirstNativeLeaderEnrollment,wallet:UnlockedWallet,
  descriptor:unknown,source:NativeSettlementBackupBundle['source']):void {
  const parent=owner(host);
  if(parent.stopped||parent.leader||parent.follower||!parent.grant||firstNativeLeaderOriginals.has(parent)
    ||!parent.committedDigest||!parent.readbackDigest||!sameBytes(parent.committedDigest,parent.readbackDigest))throw refused();
  parent.supervisor.checkLive(parent.grant);parent.admission.assertCurrent();
  const policy=WalletKeystore.assertFirstNativeLeaderEnrollment(enrollment,wallet,parent.admission.signal);
  const v=Object.freeze({...settlementObject(descriptor,['schema','kdfVersion','codec','network','role','direction','walletScope32','approvalID32','approvalCommitment32','backendIdentity32','storeNamespace32'])});
  const sourceCopy=Object.freeze({...settlementObject(source,['sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId'])}) as unknown as NativeSettlementBackupBundle['source'];
  const scope=bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(wallet.fingerprint),new Uint8Array([1]))));
  if(v.schema!==1||v.kdfVersion!==1||v.codec!=='owned-offer-v2'||v.network!=='mainnet'||v.role!=='leader'||v.direction!=='ltc-for-wow'
    ||parent.deadline!==BigInt(policy.proposal.deadline)||v.walletScope32!==scope||v.storeNamespace32!==bytesToHex(parent.namespace)||v.backendIdentity32!==policy.backend.identity32
    ||v.approvalCommitment32!==nativeLeaderApprovalCommitment(scope,settlementHash(v.approvalID32),policy.proposal)
    ||canonicalJson(sourceCopy)!==canonicalJson(policy.source)||api.getBaseUrl()!==policy.backend.url||api.getWalletApiStyle()!==policy.backend.dialect)throw refused();
  WalletKeystore.bindFirstNativeLeaderOriginal(enrollment,wallet,parent.admission.signal,parent);
  firstNativeLeaderOriginals.set(parent,{enrollment,wallet,parent,policy,descriptor:Object.freeze({...v}),source:sourceCopy});
}
/** Read-only original association check; no permit, profile or funding data is returned. */
export function assertFirstNativeLeaderOriginal(host:ProtocolBridgeHost,enrollment:FirstNativeLeaderEnrollment,wallet:UnlockedWallet):void {
  const parent=owner(host),saved=firstNativeLeaderOriginals.get(parent);
  if(!saved||saved.enrollment!==enrollment||saved.wallet!==wallet||parent.stopped)throw refused();
  parent.admission.assertCurrent();
  if(WalletKeystore.assertFirstNativeLeaderEnrollment(enrollment,wallet,parent.admission.signal)!==saved.policy
    ||api.getBaseUrl()!==saved.policy.backend.url||api.getWalletApiStyle()!==saved.policy.backend.dialect)throw refused();
}
function firstOriginalForState(state:State):FirstNativeLeaderOriginal|undefined {
  return firstNativeLeaderOriginals.get(state.leader?.parent??state);
}
async function checkFirstOriginalState(state:State):Promise<void> {
  const parent=state.leader?.parent??state,saved=firstOriginalForState(state);
  if(!saved)return;
  const current=()=>{
    if(state.stopped||parent.stopped||firstOriginalForState(state)!==saved||firstNativeLeaderOriginals.get(parent)!==saved)throw refused();
    parent.admission.assertCurrent();state.admission.assertCurrent();
    if(WalletKeystore.assertFirstNativeLeaderEnrollment(saved.enrollment,saved.wallet,parent.admission.signal)!==saved.policy)throw refused();
  };
  current();
  const policy=await WalletKeystore.checkFirstNativeLeaderEnrollment(saved.enrollment,saved.wallet,parent.admission.signal);
  current();if(policy!==saved.policy)throw refused();
}
async function checkFirstSettlementState(state:SettlementHostState):Promise<void> {
  const saved=firstNativeLeaderHosts.get(state);
  if(!saved){if(state.original)await checkFirstOriginalState(state.original);return;}
  const current=()=>{
    settlementOwnerFromState(state);
    if(firstNativeLeaderHosts.get(state)!==saved||state.original?.leader?.parent!==saved.parent
      ||firstNativeLeaderOriginals.get(saved.parent)!==saved
      ||WalletKeystore.assertFirstNativeLeaderHost(saved.enrollment,state.wallet,saved.parent,state)!==saved.policy)throw refused();
  };
  current();await checkFirstOriginalState(state.original!);current();
}
/** The actual descendant registry, never a descriptor, supplies the parent association. */
export function claimFirstNativeLeaderHost(host:NativeSettlementHost,enrollment:FirstNativeLeaderEnrollment):void {
  const state=settlementOwner(host),original=state.original,terms=original?.leader?.trade;
  const saved=original?.leader?firstNativeLeaderOriginals.get(original.leader.parent):undefined;
  if(!saved||!original||!terms||saved.enrollment!==enrollment||saved.wallet!==state.wallet||terms.wallet!==saved.wallet
    ||state.completed||firstNativeLeaderHosts.has(state)||!original.createdPlan||!original.reservation
    ||bytesToHex(original.leader!.approval)!==saved.descriptor.approvalCommitment32
    ||original.createdPlan.feeRate!==Number(saved.policy.proposal.fee_from)/1000
    ||state.descriptor.backendIdentity32!==saved.descriptor.backendIdentity32
    ||canonicalJson(JSON.parse(validateRecoveryDescriptor(state.descriptor.recoveryDescriptorJson).ownerDescriptorJson))!==canonicalJson(saved.descriptor))throw refused();
  assertFirstNativeLeaderPlan(saved.policy,original.createdPlan);
  if(canonicalJson(state.relayUrls)!==canonicalJson(saved.policy.relayUrls)
    ||validateSettlementPolicy(state.descriptor.policyJson).wowMaxFee!==saved.policy.fees.wowSweepAtoms)throw refused();
  WalletKeystore.claimFirstNativeLeaderHost(enrollment,state.wallet,saved.parent,state);
  firstNativeLeaderHosts.set(state,saved);
}
const syntheticLeaderHosts=new WeakMap<NativeSettlementHost,{creation:SyntheticLeaderCreation;continuity?:FundingContinuityState}>();
/** Actual Core host registration must precede this private source qualification claim. */
export function claimSyntheticLeaderQualificationHost(host:NativeSettlementHost,creation:SyntheticLeaderCreation):void {
  const state=settlementOwner(host);
  if(!state.original||state.completed||syntheticLeaderHosts.has(host))throw refused();
  WalletKeystore.claimSyntheticLeaderHost(creation,state.wallet,host);
  syntheticLeaderHosts.set(host,{creation});
}

const fundingBindings = new WeakMap<NativePreparedFundingBinding, {
  state: SettlementHostState; acknowledgement: NativeSettlementAcknowledgement;
}>();
function settlementOwner(host: NativeSettlementHost): SettlementHostState {
  const state = host && typeof host === 'object' ? settlementHosts.get(host) : undefined;
  if (!state || state.closed) throw refused();
  state.historicalCurrent?.();
  WalletKeystore.utxoSpendGateFor(state.wallet,settlementPair(state).utxoAsset); state.store.assertCurrent(); state.runtime.assertCurrent();
  return state;
}
function settlementStageBinding(descriptor: SettlementDescriptor): string {
  return bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-leader/funded-preparation/v1\0'),
    hexToBytes(descriptor.session32), hexToBytes(descriptor.readyAcknowledgementDigest32),
    hexToBytes(descriptor.policyDigest32), hexToBytes(descriptor.reservationOperation32))));
}
/** Fixed native entry. Pending is acknowledged before the native V6 or release producer runs. */
export async function openLeaderSettlement(host: ProtocolBridgeHost, descriptorJson: string): Promise<NativeSettlementHost> {
  await checkFirstOriginalState(owner(host));
  const original = owner(host), terms = original.leader?.trade, ready = original.recoveryReady;
  const association = original.createdAssociation, reservation = original.reservation;
  if (!terms?.settlementStore || !terms.assertSettlementAction || !terms.captureSettlementRelays || !ready || !original.recoveryReadyAcknowledged
    || !original.recoveryDescriptor || !association || !reservation || !original.createdPlan || !original.createdLockTxid
    || original.settlementOpened || original.stopped) throw refused();
  const backupAction = terms.assertBackupAction, backupSignal = terms.backupSignal;
  const descriptor = validateSettlementDescriptor(descriptorJson), policy = validateSettlementPolicy(descriptor.policyJson);
  const recovery = validateRecoveryDescriptor(original.recoveryDescriptor);
  const ownerDescriptor = JSON.parse(recovery.ownerDescriptorJson) as { backendIdentity32: string; walletScope32: string; direction: string };
  const { pair } = nativePairFromDirection(ownerDescriptor.direction);
  const readyDigest = settlementDigest(new TextEncoder().encode(JSON.stringify(ready)));
  if (descriptor.recoveryDescriptorJson !== original.recoveryDescriptor || descriptor.session32 !== association.session
    || descriptor.graphDigest32 !== association.graph || descriptor.sourceV5Digest32 !== ready.checkpointDigest32
    || descriptor.readyPreparedDigest32 !== ready.preparedDigest32 || descriptor.readyLocatorId !== ready.locatorId
    || descriptor.readyAcknowledgementDigest32 !== readyDigest || descriptor.reservationOperation32 !== reservation.operationId
    || descriptor.planDigest32 !== reservation.planDigest || descriptor.authorityHistory32 !== reservation.authorityHistory
    || descriptor.backendIdentity32 !== ownerDescriptor.backendIdentity32 || descriptor.unsignedLockTxid !== original.createdLockTxid
    || policy.wowDestination !== terms.wallet.addresses[pair.privacyAsset]) throw refused();
  await checkFirstOriginalState(original);terms.assertOwner(); terms.assertSettlementAction(settlementStageBinding(descriptor));
  const relayUrls=settlementRelaySnapshot(terms.captureSettlementRelays());
  // A failed or uncertain first registration cannot allocate another live producer owner.
  original.settlementOpened = true;
  const runtime = await SettlementRuntime.capture(terms.settlementStore, descriptor.backendIdentity32, pair);
  let record: Awaited<ReturnType<SettlementStore['registerPending']>>;
  try { record = await terms.settlementStore.registerPending(descriptorJson); }
  catch (error) { await runtime.close(); throw error; }
  try {
    await checkFirstOriginalState(original);terms.assertOwner(); terms.assertSettlementAction(settlementStageBinding(descriptor));
    if (record.phase !== 'Pending' || record.capsule !== null || record.descriptor !== descriptorJson || record.revision !== 1) throw refused();
    const opaque: NativeSettlementHost = Object.freeze({ type: 'native-leader-settlement-host' });
    settlementHosts.set(opaque, { original, runtime, wallet32: settlementHash(ownerDescriptor.walletScope32),
      relayUrls, wallet: terms.wallet, store: terms.settlementStore, id: record.id,
      descriptorJson, descriptor, closed: false, revision: record.revision, completed: false,
      backupOwner: terms.assertOwner.bind(terms),
      ...(backupAction ? { backupAction: backupAction.bind(terms) } : {}),
      ...(backupSignal instanceof AbortSignal ? {backupSignal} : {}) });
    terms.onSettlementOpened?.(opaque);
    await checkFirstSettlementState(settlementOwner(opaque));return opaque;
  } catch (error) { await runtime.close(); throw error; }
}
export interface NativeSettlementSnapshot {
  readonly phase: 'Pending' | 'Ready'; readonly revision: string;
  readonly ciphertext: Uint8Array | null; readonly digest32: string | null;
}
async function settlementSnapshot(host: NativeSettlementHost, readback: boolean): Promise<NativeSettlementSnapshot> {
  const state = settlementOwner(host), continuity=state.fundingContinuity;
  if(readback&&continuity){try{fundingContinuityOwner(continuity);if(continuity.phase!=='cas-committed'||continuity.readbacks++!==0)throw refused();}catch(error){continuity.failed=true;throw error;}}
  await checkFirstSettlementState(state);settlementOwner(host);
  const record = await state.store.readCase(state.id);
  await checkFirstSettlementState(state);settlementOwner(host);if(continuity)fundingContinuityOwner(continuity);
  if (record.descriptor !== state.descriptorJson) throw refused();
  state.revision = record.revision;
  if (readback) { if (record.capsule) state.readback = record.capsule.digest32; else delete state.readback;
    if(continuity){if(record.revision!==continuity.facts.stamp.revision+1||state.readback!==state.committed){continuity.failed=true;throw refused();}continuity.phase='readback';}
  }
  return Object.freeze({ phase: record.phase, revision: String(record.revision),
    ciphertext: record.capsule ? hexToBytes(record.capsule.ciphertextHex) : null,
    digest32: record.capsule?.digest32 ?? null });
}
export function loadLeaderSettlement(host: NativeSettlementHost): Promise<NativeSettlementSnapshot> {
  return settlementSnapshot(host, false);
}
export function readbackLeaderSettlement(host: NativeSettlementHost): Promise<NativeSettlementSnapshot> {
  return settlementSnapshot(host, true);
}
function settlementSafeRevision(value: unknown): number {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,15}$/.test(value)) throw refused();
  const result = Number(value); if (!Number.isSafeInteger(result)) throw refused(); return result;
}
/** Fixed native CAS. The wallet index and encrypted case update in one strict native transaction. */
export async function compareReplaceLeaderSettlement(host: NativeSettlementHost, expectedRevision: string,
  expectedDigest32: string | null, nextRevision: string, ciphertext: Uint8Array): Promise<void> {
  const state = settlementOwner(host), active=state.fundingContinuity;
  try{
  const expected = settlementSafeRevision(expectedRevision), next = settlementSafeRevision(nextRevision);
  if (next !== expected + 1 || state.revision !== expected) throw refused();
  if (expectedDigest32 !== null) settlementHash(expectedDigest32);
  const owned = copyBytes(ciphertext, 40, MAX_SETTLEMENT_CAPSULE);
  await checkFirstSettlementState(state);settlementOwner(host);
  const continuity=await beginFundingWatchCas(state,expected,next,expectedDigest32);
  await checkFirstSettlementState(state);settlementOwner(host);
  let record: Awaited<ReturnType<SettlementStore['compareReplace']>>;
  try { record = await state.store.compareReplace(state.id, expected, expectedDigest32, owned); }
  catch (error) { if(continuity)continuity.failed=true;state.closed = true; throw error; }
  await checkFirstSettlementState(state);settlementOwner(host);
  if (record.phase !== 'Ready' || record.revision !== next || !record.capsule
    || record.capsule.digest32 !== settlementDigest(owned) || record.descriptor !== state.descriptorJson) throw refused();
  state.committed = record.capsule.digest32;
  delete state.readback;
  state.revision = record.revision;
  if(continuity)await finishFundingWatchCas(continuity,next);
  }catch(error){if(active)active.failed=true;throw error;}
}
/** Native completion alone never replaces the fixed positive watch-transport receipt. */
async function checkedSettlementAcknowledgement(host: NativeSettlementHost, text: string): Promise<NativeSettlementAcknowledgement> {
  const state = settlementOwner(host);
  if ( !state.watchReceiptDigest32 || !state.watchCurrent || !state.capabilitiesCurrent || !state.ltcPreflightCurrent
    || !state.committed || state.readback !== state.committed || text.length > 8192) throw refused();
  let parsed: unknown; try { parsed = JSON.parse(text); } catch { throw refused(); }
  const value = settlementObject(parsed, ['schema', 'tag', 'session32', 'graphDigest32', 'reservationOperation32', 'planDigest32',
    'authorityHistory32', 'sourceV5Digest32', 'readyPreparedDigest32', 'v6PreparedDigest32', 'preparationDigest32', 'originWatchReceiptDigest32', 'capsuleDigest32',
    'checkpointDigest32', 'checkpointRevision', 'unsignedLockTxid', 'watchReceiptDigest32', 'ltcPreflightDigest32']);
  if (value.schema !== 1 || value.tag !== 'leader-settlement-prepared') throw refused();
  for (const key of Object.keys(value)) if (key.endsWith('32') || key === 'unsignedLockTxid') settlementHash(value[key]);
  const descriptor = state.descriptor;
  for (const key of ['session32', 'graphDigest32', 'reservationOperation32', 'planDigest32', 'authorityHistory32',
    'sourceV5Digest32', 'readyPreparedDigest32', 'unsignedLockTxid'] as const) if (value[key] !== descriptor[key]) throw refused();
  const origin = bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-leader/funding-origin/v1\0'),
    hexToBytes(settlementHash(value.preparationDigest32)), hexToBytes(settlementHash(value.originWatchReceiptDigest32)))));
  if (value.preparationDigest32 !== state.preparationDigest32 || (state.original && value.originWatchReceiptDigest32 !== state.originWatchReceiptDigest32)
    || value.capsuleDigest32 !== origin) throw refused();
  if (value.ltcPreflightDigest32 !== state.ltcPreflightDigest32 || value.checkpointDigest32 !== state.readback || value.watchReceiptDigest32 !== state.watchReceiptDigest32
    || settlementSafeRevision(value.checkpointRevision) !== state.revision) throw refused();
  state.watchCurrent(); state.capabilitiesCurrent(); state.ltcPreflightCurrent();
  const record = await state.store.readCase(state.id); settlementOwner(host); state.watchCurrent(); state.capabilitiesCurrent(); state.ltcPreflightCurrent();
  if (record.phase !== 'Ready' || record.capsule?.digest32 !== state.readback || record.revision !== state.revision) throw refused();
  return Object.freeze({ ...value }) as unknown as NativeSettlementAcknowledgement;
}
export async function completeLeaderSettlement(host:NativeSettlementHost,text:string):Promise<NativePreparedFundingBinding> {
  const state=settlementOwner(host);
  if(!state.original?.leader?.trade?.assertFundingAction)throw refused();
  const continuity=state.fundingContinuity;
  if(continuity){try{fundingContinuityOwner(continuity);if(continuity.phase!=='readback'||continuity.completions++!==0)throw refused();}catch(error){continuity.failed=true;throw error;}}
  await checkFirstSettlementState(state);settlementOwner(host);
  const acknowledgement=await checkedSettlementAcknowledgement(host,text);await checkFirstSettlementState(state);settlementOwner(host);if(continuity)fundingContinuityOwner(continuity);
  const binding: NativePreparedFundingBinding = Object.freeze({ type: 'native-prepared-funding' });
  if(state.fundingBinding)fundingBindings.delete(state.fundingBinding);
  fundingBindings.set(binding, { state, acknowledgement }); state.fundingBinding=binding; state.completed = true;
  if(continuity){continuity.binding=binding;continuity.acknowledgement=acknowledgement;continuity.phase='completed';}
  return binding;
}
/** Fixed ledger consumer only. The private native binding does not bypass fresh funding consent. */
export function consumeNativeFundingBinding(binding: NativePreparedFundingBinding, lease: LtcSpendLease): Readonly<{
  operationId:string;planDigest:string;authorityHistory:string;association:ProtocolReservationAssociation;
  plan:LtcSpendPlan;unsignedLockTxid:string;capsuleDigest32:string;continuity:LtcFundingLeaseContinuity;assertCurrent():void;refreshNative():Promise<void>;
}> {
  const saved=binding&&typeof binding==='object'?fundingBindings.get(binding):undefined;if(!saved)throw refused();
  const {state,acknowledgement}=saved,continuity=state.fundingContinuity;
  fundingBindings.delete(binding);
  // A normal Ready/watch completion is not a backup admission.
  const ready=continuity?.phase==='ready';if(continuity)continuity.phase='consumed';
  if(!continuity||!ready||continuity.binding!==binding||state.fundingBinding!==binding
    ||continuity.lease!==lease||!continuity.leaseProof){if(continuity)continuity.failed=true;throw refused();}
  const terms=state.original?.leader?.trade,plan=state.original?.createdPlan,association=state.original?.createdAssociation;
  try{
    if(!terms?.assertFundingAction||!plan||!association)throw refused();
    consumeLtcFundingLeaseContinuity(continuity.leaseProof,lease);
    const validateCurrent=()=>{
      fundingContinuityOwner(continuity,true);
      assertLtcSpendLease(lease,state.wallet);assertLtcFundingLeaseContinuity(continuity.leaseProof!,lease);
      if(continuity.phase!=='consumed'||state.fundingBinding!==binding||continuity.acknowledgement!==acknowledgement
        ||state.readback!==acknowledgement.checkpointDigest32||String(state.revision)!==acknowledgement.checkpointRevision
        ||state.watchCurrent!==continuity.watchCurrent||state.capabilitiesCurrent!==continuity.capabilitiesCurrent
        ||state.ltcPreflightCurrent!==continuity.ltcPreflightCurrent||!state.watchCurrent||!state.capabilitiesCurrent||!state.ltcPreflightCurrent)throw refused();
      state.watchCurrent();state.capabilitiesCurrent();state.ltcPreflightCurrent();
    };
    const assertCurrent=()=>{validateCurrent();assertInitialFundingRelease(continuity);};
    validateCurrent();
    try{assertInitialFundingRelease(continuity);}catch(error){
      if(error&&typeof error==='object'&&initialFundingReleaseDenials.has(error))initialFundingReleaseRefusals.set(error,Object.freeze({
        kind:'fundless-continuity-boundary',stage:'release-table',continuityValidated:true,bindingConsumed:true,releaseGranted:false}));
      throw error;
    }
    return Object.freeze({operationId:acknowledgement.reservationOperation32,planDigest:acknowledgement.planDigest32,
      authorityHistory:acknowledgement.authorityHistory32,association,plan,unsignedLockTxid:acknowledgement.unsignedLockTxid,
      capsuleDigest32:acknowledgement.capsuleDigest32,continuity:continuity.leaseProof,assertCurrent,
      refreshNative:async()=>{assertCurrent();await checkFirstSettlementState(state);assertCurrent();}});
  }catch(error){continuity.failed=true;throw error;}
}
function settlementOwnerFromState(state: SettlementHostState): void {
  if (state.closed) throw refused();
  state.historicalCurrent?.();
  WalletKeystore.utxoSpendGateFor(state.wallet,settlementPair(state).utxoAsset); state.store.assertCurrent(); state.runtime.assertCurrent();
}
function closeSettlementState(state: Pick<SettlementHostState, 'closed' | 'closing' | 'runtime' | 'store' | 'backupResources' | 'backupJobs' | 'backupAbort'>): Promise<void> {
  if (state.closing) return state.closing;
  let yes!: () => void, no!: (error: unknown) => void;
  state.closing = new Promise<void>((resolve, reject) => { yes = resolve; no = reject; });
  state.closed = true;
  const failures: unknown[] = [], retiring: Promise<unknown>[] = [];
  const attempt = (work: () => unknown) => { try { retiring.push(Promise.resolve(work())); } catch (error) { retiring.push(Promise.reject(error)); } };
  const abort = state.backupAbort; delete state.backupAbort;
  if (abort) attempt(() => state.runtime.signal.removeEventListener('abort', abort));
  try { state.runtime.revoke(); } catch (error) { failures.push(error); }
  for (const resource of state.backupResources ?? []) attempt(() => resource.close());
  attempt(() => state.runtime.close()); attempt(() => state.store.close());
  // Backup jobs are not runtime transport IO, so a job never waits for itself through runtime.close.
  void Promise.allSettled([...retiring, ...(state.backupJobs ?? [])]).then(results => {
    for (const result of results) if (result.status === 'rejected') failures.push(result.reason);
    if (failures.length) no(new AggregateError(failures, 'Native settlement host operation or retirement failed.'));
    else yes();
  });
  return state.closing;
}
const leaderSettlementClosings=new WeakMap<NativeSettlementHost,Promise<void>>();
export function closeLeaderSettlement(host: NativeSettlementHost): Promise<void> {
  const existing=leaderSettlementClosings.get(host);if(existing)return existing;
  const state = settlementHosts.get(host); if (!state) return Promise.reject(refused());
  let resolve!:()=>void,reject!:(error:unknown)=>void;
  const closing=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});leaderSettlementClosings.set(host,closing);
  const work:Promise<unknown>[]=[];
  const attempt=(run:()=>unknown)=>{try{work.push(Promise.resolve(run()));}catch(error){work.push(Promise.reject(error));}};
  attempt(()=>{const saved=firstNativeLeaderHosts.get(state);return saved?WalletKeystore.closeFirstNativeLeaderEnrollment(saved.enrollment):undefined;});
  attempt(()=>closeSettlementState(state));
  void Promise.allSettled(work).then(results=>{const failures=results.filter(result=>result.status==='rejected');
    if(failures.length)reject(new AggregateError(failures.map(result=>result.reason),'Native original settlement retirement refused.'));else resolve();});
  return closing;
}

export type SettlementAction = 'discover-wow' | 'register-wow-watch' | 'fund-lock' | 'publish-msg4' | 'observe-wow'
  | 'release-msg5' | 'observe-claim' | 'prepare-wow-sweep' | 'publish-wow-sweep' | 'publish-refund' | 'publish-refund-spend';
const settlementActions = new Set<SettlementAction>(['discover-wow','register-wow-watch', 'fund-lock', 'publish-msg4', 'observe-wow',
  'release-msg5', 'observe-claim', 'prepare-wow-sweep', 'publish-wow-sweep', 'publish-refund', 'publish-refund-spend']);
interface ActionConsent {
  state: SettlementHostState; action: SettlementAction; binding: string; deadline: bigint; monotonicDeadline: bigint;
  assertConsent(): void;
  signal: AbortSignal;
}
export interface SettlementActionCapability { readonly type: 'native-settlement-action-capability' }
export interface SettlementActionGrant { readonly type: 'native-settlement-action-grant' }
const actionConsents = new WeakMap<SettlementActionCapability, ActionConsent>();
const actionGrants = new WeakMap<SettlementActionGrant, ActionConsent>();
/** Wallet-shell internal only, after foreground confirmation and password authorization. */
export function createSettlementActionCapability(host: NativeSettlementHost, action: SettlementAction, bindingDigest32: string,
  assertConsent: () => void, signal: AbortSignal): SettlementActionCapability {
  const state = settlementOwner(host); settlementHash(bindingDigest32);
  if (!settlementActions.has(action) || !(signal instanceof AbortSignal) || signal.aborted || state.runtime.hasPendingIo()) throw refused();
  assertConsent(); const observed = state.runtime.observe(); assertConsent();
  const capability: SettlementActionCapability = Object.freeze({ type: 'native-settlement-action-capability' });
  actionConsents.set(capability, { state, action, binding: bindingDigest32, deadline: observed.now + 30n,
    monotonicDeadline: observed.monotonicMs + 30_000n, assertConsent, signal });
  return capability;
}
/** Native fixed import. Structurally similar objects never carry consent. */
export function claimSettlementAction(host: NativeSettlementHost, capability: SettlementActionCapability,
  action: string, bindingDigest32: string): SettlementActionGrant {
  const state = settlementOwner(host), consent = capability && typeof capability === 'object' ? actionConsents.get(capability) : undefined;
  if (!consent || consent.state !== state || consent.action !== action || consent.binding !== bindingDigest32) {if(state.fundingContinuity)state.fundingContinuity.failed=true;throw refused();}
  actionConsents.delete(capability); checkSettlementConsent(consent);
  const grant: SettlementActionGrant = Object.freeze({ type: 'native-settlement-action-grant' });
  claimFundingWatch(state,capability,consent,grant);actionGrants.set(grant, consent); return grant;
}
function checkSettlementConsent(consent: ActionConsent) {
  settlementOwnerFromState(consent.state); if (consent.signal.aborted) throw refused(); consent.assertConsent();
  const value = consent.state.runtime.observe();
  if (value.now >= consent.deadline || value.monotonicMs >= consent.monotonicDeadline) throw refused();
  consent.assertConsent(); return value;
}
function settlementGrant(host: NativeSettlementHost, grant: SettlementActionGrant, allowed: readonly SettlementAction[]): ActionConsent {
  const state = settlementOwner(host), consent = grant && typeof grant === 'object' ? actionGrants.get(grant) : undefined;
  if (!consent || consent.state !== state || !allowed.includes(consent.action)) {if(state.fundingContinuity)state.fundingContinuity.failed=true;throw refused();}
  const continuity=state.fundingContinuity;if(continuity&&continuity.grant!==grant){continuity.failed=true;throw refused();}
  checkSettlementConsent(consent); return consent;
}
export function observeSettlementAction(grant: SettlementActionGrant) {
  const consent = grant && typeof grant === 'object' ? actionGrants.get(grant) : undefined;
  if (!consent) throw refused(); const now = checkSettlementConsent(consent), state = consent.state;
  return Object.freeze({ ...now, generation: BigInt(state.store.generation), wallet32: state.wallet32,
    session32: state.descriptor.session32, backend32: state.descriptor.backendIdentity32, deadline: consent.deadline });
}
export function observeLeaderSettlement(host: NativeSettlementHost) {
  const state = settlementOwner(host);
  return Object.freeze({ ...state.runtime.observe(), generation: BigInt(state.store.generation), wallet32: state.wallet32,
    session32: state.descriptor.session32, backend32: state.descriptor.backendIdentity32, active: true });
}
export function revokeLeaderSettlement(host: NativeSettlementHost): void {
  const state = settlementHosts.get(host); if (!state) throw refused();
  state.closed = true; state.runtime.revoke();
}

const settlementTransportOwners=new WeakMap<SettlementTransportScope,Readonly<{host:NativeSettlementHost;grant:SettlementActionGrant;actions:readonly SettlementAction[]}>>();
/** Transport-only refresh. The actual private scope registry supplies every authority input. */
export async function refreshSettlementTransportNative(scope:SettlementTransportScope):Promise<void> {
  const saved=settlementTransportOwners.get(scope);
  if(!saved)return;
  const state=settlementGrant(saved.host,saved.grant,saved.actions).state;
  await checkFirstSettlementState(state);
  if(settlementTransportOwners.get(scope)!==saved||settlementGrant(saved.host,saved.grant,saved.actions).state!==state)throw refused();
}
function settlementTransport(host: NativeSettlementHost, grant: SettlementActionGrant, actions: readonly SettlementAction[]): SettlementTransportScope {
  const consent = settlementGrant(host, grant, actions), runtime = consent.state.runtime;
  const scope=Object.freeze({ pair:settlementPair(consent.state), client: runtime.client, signal: AbortSignal.any([runtime.signal, consent.signal]),
    assertCurrent: () => { settlementGrant(host, grant, actions); },
    trackTerminal: (terminal: Promise<void>) => runtime.trackTerminal(terminal) });
  settlementTransportOwners.set(scope,Object.freeze({host,grant,actions:Object.freeze([...actions])}));return scope;
}
/** The joint view credential is used only for the selected operator's fixed watch route. */
export async function registerSettlementWowWatch(host: NativeSettlementHost, grant: SettlementActionGrant, address: string,
  view: Uint8Array, origin: string, preparationDigest32: string): Promise<string> {
  const state = settlementOwner(host), scope = settlementTransport(host, grant, ['register-wow-watch']);
  fundingWatchCall(state,grant,'watch');
  const policy = validateSettlementPolicy(state.descriptor.policyJson);
  await requireSettlementCapabilities(state,scope);scope.assertCurrent();
  if (origin !== policy.wowRestoreOrigin || !Number.isSafeInteger(Number(origin)) || !address || address.length > 256
    || !(view instanceof Uint8Array) || view.length !== 32) throw refused();
  settlementHash(preparationDigest32);
  if (state.preparationDigest32 && state.preparationDigest32 !== preparationDigest32) throw refused();
  const result = await transportWatch(scope, { preparation_digest: preparationDigest32, address,
    joint_view_key: new Uint8Array(view), restore_origin: Number(origin) });
  scope.assertCurrent(); const receipt = result.data;
  if (result.error || !receipt || receipt.start_height > Number(origin) || receipt.scanned_height < Number(origin)) throw refused();
  const text = JSON.stringify({ schema: 1, preparationDigest32, address, restoreOrigin: origin,
    startHeight: String(receipt.start_height), scannedHeight: String(receipt.scanned_height), tipHash: receipt.tip_hash });
  const digest = settlementDigest(new TextEncoder().encode(text));
  state.preparationDigest32 = preparationDigest32;
  state.originWatchReceiptDigest32 ??= digest;
  state.watchReceiptDigest32 = digest;
  const acknowledged = state.runtime.observe();
  state.watchCurrent = () => {
    settlementOwnerFromState(state);
    const current = state.runtime.observe();
    if (current.now - acknowledged.now >= 120n || current.monotonicMs - acknowledged.monotonicMs >= 120_000n) throw refused();
  };
  state.watchCurrent();completeFundingWatchCall(state,grant,'watch'); return text;
}
/** Fresh native credential transfer; no watch registration, funding continuity, or CAS. */
export async function discoverSettlementWowDeposits(host:NativeSettlementHost,grant:SettlementActionGrant,address:string,
  view:Uint8Array,origin:string,preparationDigest32:string):Promise<string> {
  try {
    const state=settlementOwner(host),scope=settlementTransport(host,grant,['discover-wow']);
    const policy=validateSettlementPolicy(state.descriptor.policyJson);
    if(origin!==policy.wowRestoreOrigin||!Number.isSafeInteger(Number(origin))
      ||!(view instanceof Uint8Array)||view.length!==32
      ||(state.preparationDigest32!==undefined&&state.preparationDigest32!==preparationDigest32))throw refused();
    settlementHash(preparationDigest32);
    await requireSettlementCapabilities(state,scope);scope.assertCurrent();
    const result=await transportDiscoverWow(scope,{preparation_digest:preparationDigest32,address,
      joint_view_key:new Uint8Array(view),restore_origin:Number(origin)});
    scope.assertCurrent();if(result.error||!result.data)throw refused();
    return JSON.stringify(result.data);
  }finally{if(view instanceof Uint8Array)view.fill(0);}
}
export async function observeSettlementLtc(host: NativeSettlementHost, grant: SettlementActionGrant, requestJson: string): Promise<string> {
  fundingWatchCall(settlementOwner(host),grant,'ltc');
  const scope = settlementTransport(host, grant, ['register-wow-watch', 'fund-lock', 'publish-msg4', 'release-msg5', 'observe-claim', 'prepare-wow-sweep', 'publish-refund', 'publish-refund-spend']);
  if (typeof requestJson !== 'string' || requestJson.length > 4096) throw refused();
  let request: unknown; try { request = JSON.parse(requestJson); } catch { throw refused(); }
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw refused();
  const response = await transportLtc(scope, request as LtcEvidenceRequest); scope.assertCurrent();
  if (response.error || !response.data) throw refused();
  const text=JSON.stringify(response.data),consent=settlementGrant(host,grant,['register-wow-watch','fund-lock','publish-msg4','release-msg5','observe-claim','prepare-wow-sweep','publish-refund','publish-refund-spend']);
  if(consent.action==='release-msg5'&&historicalRecipientHosts.has(consent.state)){
    const captured=request as LtcEvidenceRequest;
    if(captured.lock_txid!==consent.state.descriptor.unsignedLockTxid)throw refused();
    historicalClaimRequests.set(consent.state,Object.freeze({request:Object.freeze({...captured}),source32:response.data.source_id}));
  }
  if(consent.action==='register-wow-watch'||consent.action==='fund-lock'){
    const state=consent.state;state.ltcPreflightDigest32=settlementDigest(new TextEncoder().encode(text));
    state.ltcPreflightCurrent=freshSettlementReceipt(state,30n);
    completeFundingWatchCall(state,grant,'ltc');
  }
  return text;
}
// The native bridge flattens storage errors. Retain the caught transport category privately for its owning action.
const settlementWowDiagnostics = new WeakMap<NativeSettlementHost, WowEvidenceDiagnostic>();
export function clearSettlementWowDiagnostic(host: NativeSettlementHost): void {
  if (!settlementHosts.has(host)) throw refused(); settlementWowDiagnostics.delete(host);
}
export function takeSettlementWowDiagnostic(host: NativeSettlementHost): WowEvidenceDiagnostic | undefined {
  const value = settlementWowDiagnostics.get(host); settlementWowDiagnostics.delete(host); return value;
}
/** Ring sampling uses the selected operator's existing weighted sampler only before durable native preparation. */
export async function readSettlementWowEvidence(host: NativeSettlementHost, grant: SettlementActionGrant,
  transaction: string, realIndex: string | null, priorHeight: string | null): Promise<string> {
  settlementHash(transaction);
  const scope = settlementTransport(host, grant, realIndex === null ? ['observe-wow', 'release-msg5'] : ['prepare-wow-sweep']);
  if(priorHeight!==null&&(typeof priorHeight!=='string'||!/^[1-9][0-9]{0,15}$/.test(priorHeight)||!Number.isSafeInteger(Number(priorHeight))))throw refused();
  const request={ transaction, ...(priorHeight===null?{}:{prior_tip_height:Number(priorHeight)}) };
  if(realIndex!==null&&(typeof realIndex!=='string'||!/^(0|[1-9][0-9]{0,15})$/.test(realIndex)||!Number.isSafeInteger(Number(realIndex))))throw refused();
  const response=realIndex===null?await transportWow(scope,request):await transportWowSweep(scope,request,Number(realIndex));scope.assertCurrent();
  if (response.error || !response.data) {
    settlementWowDiagnostics.set(host, settlementWowEvidenceFailure(response) ?? 'wow-evidence-schema'); throw refused();
  }
  return JSON.stringify(response.data);
}
export async function dispatchSettlementEffect(host: NativeSettlementHost, grant: SettlementActionGrant, kind: string,
  wire: Uint8Array, localId: string) {
  const actions: Record<SettlementDispatchKind, SettlementAction> = { msg4: 'publish-msg4', msg5: 'release-msg5',
    refund: 'publish-refund', 'refund-spend': 'publish-refund-spend', 'wow-sweep': 'publish-wow-sweep' };
  if (!Object.hasOwn(actions, kind)) throw refused();
  const state = settlementOwner(host), selected = kind as SettlementDispatchKind;
  const scope = settlementTransport(host, grant, [actions[selected]]);
  await refreshSettlementTransportNative(scope);scope.assertCurrent();
  const signed=selected==='wow-sweep'&&historicalRecipientHosts.has(state)?Object.freeze({transaction32:settlementHash(localId),wireDigest32:settlementDigest(wire)}):undefined;
  if(signed){const previous=historicalSweepAttempts.get(state)??historicalSweepDispatches.get(state);
    if(previous&&(previous.transaction32!==signed.transaction32||previous.wireDigest32!==signed.wireDigest32))throw refused();
    historicalSweepAttempts.set(state,signed);}
  const result=await dispatchSettlementWire(scope, selected, wire, localId, state.relayUrls);scope.assertCurrent();
  if(signed&&result.outcome==='submitted')historicalSweepDispatches.set(state,signed);
  return result;
}

const historicalSweepDispatches=new WeakMap<SettlementHostState,Readonly<{transaction32:string;wireDigest32:string}>>();
/** An opaque recipient-proof association, never initial funding or retry authority. */
export interface NativeHistoricalRecipientBinding { readonly type:'native-historical-recipient' }
interface HistoricalRecipientFacts {
  readonly state:SettlementHostState;readonly funding:ReturnType<typeof historicalSettlementFunding>;
  readonly principalAtoms:string;readonly destination:string;readonly maxFeeAtoms:string;
  readonly descriptorDigest32:string;readonly openedCheckpointDigest32:string;
  readonly claimRequest:(()=>Readonly<{metadata:string;request:string}>)|undefined;
  readonly sweepIdentity:(()=>Readonly<{metadata:string;identity:string}>)|undefined;
}
const historicalRecipients=new WeakMap<NativeHistoricalRecipientBinding,HistoricalRecipientFacts>();
const historicalRecipientHosts=new WeakMap<SettlementHostState,NativeHistoricalRecipientBinding>();
const historicalClaimRequests=new WeakMap<SettlementHostState,Readonly<{request:Readonly<LtcEvidenceRequest>;source32:string}>>();
const historicalSweepAttempts=new WeakMap<SettlementHostState,Readonly<{transaction32:string;wireDigest32:string}>>();
function historicalRecipientMetadata(state:SettlementHostState,text:string) {
  if(typeof text!=='string'||text.length>64*1024)throw refused();
  const metadata=backupMetadata(JSON.parse(text));
  if(!metadata.fundingObserved||!metadata.watchAcknowledged||metadata.session32!==state.descriptor.session32
    ||metadata.graphDigest32!==state.descriptor.graphDigest32||metadata.unsignedLockTxid!==state.descriptor.unsignedLockTxid
    ||metadata.checkpointDigest32!==state.readback||state.readback!==state.committed
    ||metadata.checkpointRevision!==String(state.revision))throw refused();
  return metadata;
}
/** Internal trusted-owner boundary, not an independent attestation of caller-supplied callbacks.
 * The extension owner captures its genuine native actor after authenticated opening.
 * Core verifies durable envelope, descriptor and funding bindings; it cannot authenticate JS code.
 * This observation binding never grants signing, funding, retry or reservation-release authority.
 */
export async function bindHistoricalLeaderRecipient(host:NativeSettlementHost,nativeMetadata:string,claimRequest?:()=>Readonly<{metadata:string;request:string}>,sweepIdentity?:()=>Readonly<{metadata:string;identity:string}>):Promise<NativeHistoricalRecipientBinding> {
  const state=settlementOwner(host);
  if(state.original||historicalRecipientHosts.has(state))throw refused();
  const metadata=historicalRecipientMetadata(state,nativeMetadata),descriptor=state.descriptor;
  const checkpoint=state.readback,revision=state.revision;
  const current=()=>{if(settlementOwner(host)!==state||state.readback!==checkpoint||state.committed!==checkpoint||state.revision!==revision)throw refused();};
  const policy=validateSettlementPolicy(descriptor.policyJson),recovery=validateRecoveryDescriptor(descriptor.recoveryDescriptorJson);
  const context=JSON.parse(recovery.publicContextJson),numbers=context?.maker?.numbers,pair=settlementPair(state);
  if(!Array.isArray(numbers)||numbers.length!==10||numbers.some(v=>!Number.isSafeInteger(v)||v<0)
    ||numbers[1]!==Number(pair.utxoCoinId)||numbers[2]!==Number(pair.privacyCoinId)||numbers[3]<=0||numbers[4]<=0
    ||typeof state.wallet.addresses[pair.privacyAsset]!=='string'||policy.wowDestination!==state.wallet.addresses[pair.privacyAsset])throw refused();
  let snapshot:LtcBackupSnapshotSession|undefined,primary:unknown,failed=false,result:HistoricalRecipientFacts|undefined;
  try{
    snapshot=await WalletKeystore.utxoSpendGateFor(state.wallet,settlementPair(state).utxoAsset).openBackupSnapshot(state.wallet);current();
    const funding=historicalSettlementFunding(await snapshot.read(),descriptor);current();
    if(funding.capsuleDigest32!==metadata.capsuleDigest32||funding.amountAtoms!==String(numbers[3]))throw refused();
    const record=await state.store.readCase(state.id);current();
    if(record.descriptor!==state.descriptorJson||record.phase!=='Ready'||record.revision!==revision||record.capsule?.digest32!==checkpoint)throw refused();
    const again=historicalSettlementFunding(await snapshot.read(),descriptor);current();
    if(canonicalJson(again)!==canonicalJson(funding))throw refused();
    result=Object.freeze({state,funding,principalAtoms:String(numbers[4]),destination:policy.wowDestination,maxFeeAtoms:policy.wowMaxFee,
      descriptorDigest32:settlementDigest(new TextEncoder().encode(state.descriptorJson)),openedCheckpointDigest32:checkpoint!,claimRequest,sweepIdentity});
  }catch(error){failed=true;primary=error;}
  try{await snapshot?.close();}catch(cleanup){throw new AggregateError([...(failed?[primary]:[]),cleanup],'Historical recipient snapshot retirement failed.');}
  if(failed)throw primary;current();
  const binding:NativeHistoricalRecipientBinding=Object.freeze({type:'native-historical-recipient'});
  historicalRecipients.set(binding,result!);historicalRecipientHosts.set(state,binding);return binding;
}
/** Read-only identity of a genuine funded historical opening, before any continuation effect. */
export function observeHistoricalLeaderFunding(binding:NativeHistoricalRecipientBinding,nativeMetadata:string) {
 const saved=binding&&typeof binding==='object'?historicalRecipients.get(binding):undefined;if(!saved)throw refused();
 const {state,funding}=saved;settlementOwnerFromState(state);
 if(historicalRecipientHosts.get(state)!==binding||state.original)throw refused();
 const metadata=historicalRecipientMetadata(state,nativeMetadata),recovery=validateRecoveryDescriptor(state.descriptor.recoveryDescriptorJson);
 if(metadata.capsuleDigest32!==funding.capsuleDigest32)throw refused();
 return Object.freeze({schema:1 as const,kind:'historical-native-funded-session' as const,settlementCaseId32:state.id,
  descriptorDigest32:saved.descriptorDigest32,openedCheckpointDigest32:saved.openedCheckpointDigest32,checkpointDigest32:state.readback!,
  session32:state.descriptor.session32,graphDigest32:state.descriptor.graphDigest32,sourceV5Digest32:state.descriptor.sourceV5Digest32,
  backendIdentity32:state.descriptor.backendIdentity32,offerId28:recovery.session.offerId28,ownerDescriptorJson:recovery.ownerDescriptorJson,
  ...funding,principalAtoms:saved.principalAtoms,maxFeeAtoms:saved.maxFeeAtoms,canFund:false as const,financialAuthority:false as const});
}

/** Read-only selected-source readiness. It never substitutes for native claim verification or grants preparation. */
export async function observeHistoricalLeaderClaim(binding:NativeHistoricalRecipientBinding,nativeMetadata:string) {
  const saved=binding&&typeof binding==='object'?historicalRecipients.get(binding):undefined;if(!saved)throw refused();
  const {state,funding}=saved;settlementOwnerFromState(state);
  if(historicalRecipientHosts.get(state)!==binding||state.original)throw refused();
  const metadata=historicalRecipientMetadata(state,nativeMetadata);
  if(metadata.capsuleDigest32!==funding.capsuleDigest32||!metadata.effects.some(e=>e.kind==='msg5'&&['submitted','confirmed'].includes(e.state)&&e.attempts>0))throw refused();
  const checkpoint=state.readback,revision=state.revision,captured=historicalClaimRequests.get(state);
  const current=()=>{settlementOwnerFromState(state);if(state.readback!==checkpoint||state.committed!==checkpoint||state.revision!==revision||historicalClaimRequests.get(state)!==captured)throw refused();};
  let request=captured?.request;
  const result=(status:'ready'|'waiting'|'unknown',cause:string,confirmations=0)=>Object.freeze({schema:1 as const,kind:'historical-native-ltc-claim-readiness' as const,status,cause,
    session32:state.descriptor.session32,fundingTxid32:funding.fundingTxid32,claimTxid32:request?.claim_txid??null,confirmations,
    nativeVerificationRequired:true as const,canFund:false as const,financialAuthority:false as const});
  if(saved.claimRequest){
    const native=saved.claimRequest();current();
    historicalRecipientMetadata(state,native.metadata);
    if(typeof native.request!=='string'||native.request.length>4096)throw refused();
    const parsed=JSON.parse(native.request) as LtcEvidenceRequest;
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||parsed.lock_txid!==funding.fundingTxid32)throw refused();
    if(captured&&['lock_txid','lock_script_pubkey','refund_txid','refund_script_pubkey','claim_txid'].some(key=>parsed[key as keyof LtcEvidenceRequest]!==captured.request[key as keyof LtcEvidenceRequest]))throw refused();
    request=Object.freeze({...parsed});
  }
  if(!request)return result('unknown','request-unavailable');
  const scope:SettlementTransportScope={pair:settlementPair(state),client:state.runtime.client,signal:state.runtime.signal,assertCurrent:current,trackTerminal:terminal=>state.runtime.trackTerminal(terminal)};
  const response=await transportLtc(scope,request);current();
  const record=await state.store.readCase(state.id);current();
  if(record.phase!=='Ready'||record.descriptor!==state.descriptorJson||record.revision!==revision||record.capsule?.digest32!==checkpoint)throw refused();
  if(response.error||!response.data)return result('unknown','evidence-unavailable');
  const evidence=response.data;if(captured&&evidence.source_id!==captured.source32)throw refused();
  if(!captured)historicalClaimRequests.set(state,Object.freeze({request,source32:evidence.source_id}));
  const claim=evidence.claim;if(!claim)return result('waiting','claim-unobserved');
  if(claim.transaction!==request.claim_txid||Transaction.fromRaw(hexToBytes(claim.raw),{allowUnknownInputs:true,allowUnknownOutputs:true}).id!==request.claim_txid)throw refused();
  if(!claim.inclusion)return result('waiting','claim-unmined');
  const height=BigInt(claim.inclusion.height),tip=BigInt(evidence.tip.height);
  if(height<=0n||tip<height)return result('unknown','inclusion-unknown');
  const count=tip-height+1n,confirmations=Number(count>BigInt(Number.MAX_SAFE_INTEGER)?BigInt(Number.MAX_SAFE_INTEGER):count);
  return confirmations>=6?result('ready','claim-observed',confirmations):result('waiting','claim-confirmations',confirmations);
}

/** Rechecks the current authenticated capsule and returns only the native-dispatched signed sweep identity. */
export async function observeHistoricalLeaderSweep(binding:NativeHistoricalRecipientBinding,nativeMetadata:string) {
  const saved=binding&&typeof binding==='object'?historicalRecipients.get(binding):undefined;if(!saved)throw refused();
  const {state,funding}=saved;settlementOwnerFromState(state);
  if(historicalRecipientHosts.get(state)!==binding||state.original)throw refused();
  const metadata=historicalRecipientMetadata(state,nativeMetadata),dispatched=historicalSweepDispatches.get(state);
  const effect=metadata.effects.find(effect=>effect.kind==='wow-sweep');
  if(metadata.capsuleDigest32!==funding.capsuleDigest32||!effect||!['submitted','confirmed'].includes(effect.state)||effect.attempts<=0)throw refused();
  let signed=dispatched;
  if(saved.sweepIdentity){
    const native=saved.sweepIdentity();settlementOwnerFromState(state);
    if(native.metadata!==nativeMetadata||typeof native.identity!=='string'||native.identity.length>4096)throw refused();
    const retained=JSON.parse(native.identity);
    if(!retained||retained.schema!==1||retained.kind!=='retained-wow-sweep'
      ||retained.session32!==metadata.session32||retained.graphDigest32!==metadata.graphDigest32
      ||retained.capsuleDigest32!==metadata.capsuleDigest32||retained.checkpointDigest32!==metadata.checkpointDigest32
      ||retained.checkpointRevision!==metadata.checkpointRevision||retained.state!==effect.state||retained.attempts!==effect.attempts
      ||retained.wireDigest32!==effect.digest32||typeof retained.transaction32!=='string'||!/^[0-9a-f]{64}$/.test(retained.transaction32)
      ||/^0{64}$/.test(retained.transaction32))throw refused();
    signed=Object.freeze({transaction32:retained.transaction32 as string,wireDigest32:retained.wireDigest32 as string});
    if(dispatched&&(dispatched.transaction32!==signed.transaction32||dispatched.wireDigest32!==signed.wireDigest32))throw refused();
  }
  if(!signed||signed.wireDigest32!==effect.digest32)throw refused();
  const checkpoint=state.readback,revision=state.revision;
  const record=await state.store.readCase(state.id);settlementOwnerFromState(state);
  if(state.readback!==checkpoint||state.committed!==checkpoint||state.revision!==revision||record.phase!=='Ready'||record.descriptor!==state.descriptorJson
    ||record.revision!==revision||record.capsule?.digest32!==checkpoint)throw refused();
  return Object.freeze({schema:1 as const,kind:'historical-native-wow-sweep' as const,...(settlementPair(state).privacyAsset==='xmr'?{asset:'xmr' as const}:{}),settlementCaseId32:state.id,
    descriptorDigest32:saved.descriptorDigest32,openedCheckpointDigest32:saved.openedCheckpointDigest32,
    checkpointDigest32:checkpoint!,session32:state.descriptor.session32,graphDigest32:state.descriptor.graphDigest32,
    sourceV5Digest32:state.descriptor.sourceV5Digest32,backendIdentity32:state.descriptor.backendIdentity32,
    ...funding,...signed,destination:saved.destination,principalAtoms:saved.principalAtoms,maxFeeAtoms:saved.maxFeeAtoms,
    canFund:false as const,financialAuthority:false as const});
}

/** Opaque identity from an actual live historical actor, never a funding permit. */
export interface NativeOriginalChildProof { readonly type:'native-original-child-proof' }
const nativeOriginalChildProofs=new WeakMap<NativeOriginalChildProof,{state:SettlementHostState;facts:Readonly<Record<string,unknown>>;current():void}>();
export async function captureNativeOriginalChildProof(host:NativeSettlementHost,
  actor:unknown):Promise<NativeOriginalChildProof> {
  const state=settlementOwner(host);if(state.original)throw refused();
  const product=await import('@smirk/internal/protocol-owner-wasm');await product.default();
  if(!(actor instanceof product.PlatformLeaderSettlement)||!Object.isFrozen(product.PlatformLeaderSettlement)
    ||!Object.isFrozen(product.PlatformLeaderSettlement.prototype))throw refused();
  const proto=product.PlatformLeaderSettlement.prototype,metadata=proto.metadata,identity=proto.originalChildIdentity;
  if(typeof metadata!=='function'||typeof identity!=='function')throw refused();
  const checkpoint=state.readback,revision=state.revision,initial=metadata.call(actor);
  const current=()=>{settlementOwnerFromState(state);state.runtime.assertCurrent();
    if(settlementOwner(host)!==state||state.readback!==checkpoint||state.committed!==checkpoint||state.revision!==revision
      ||proto.metadata!==metadata||proto.originalChildIdentity!==identity||metadata.call(actor)!==initial)throw refused();};
  current();const facts=Object.freeze(settlementObject(JSON.parse(identity.call(actor,host)),['schema','kind','wallet32','session32',
    'protocolNamespace32','capsuleDigest32','checkpointDigest32','checkpointRevision','originalChildDigest32','financialAuthority']));
  const recovery=validateRecoveryDescriptor(state.descriptor.recoveryDescriptorJson);
  if(facts.schema!==1||facts.kind!=='native-original-child'||facts.wallet32!==state.wallet32||facts.session32!==state.descriptor.session32
    ||facts.protocolNamespace32!==recovery.protocolNamespace32||facts.checkpointDigest32!==checkpoint||facts.checkpointRevision!==String(revision)
    ||typeof facts.capsuleDigest32!=='string'||! /^[0-9a-f]{64}$/.test(facts.capsuleDigest32)
    ||typeof facts.originalChildDigest32!=='string'||! /^[0-9a-f]{64}$/.test(facts.originalChildDigest32)||facts.financialAuthority!==false)throw refused();
  current();const proof:NativeOriginalChildProof=Object.freeze({type:'native-original-child-proof'});
  nativeOriginalChildProofs.set(proof,{state,facts,current});return proof;
}
export function assertNativeOriginalChildProof(proof:NativeOriginalChildProof,wallet:UnlockedWallet,expected:Readonly<{
  caseId:string;namespace32:string;checkpointDigest32:string;originalChildDigest32:string;
}>):void {
  const saved=proof&&typeof proof==='object'?nativeOriginalChildProofs.get(proof):undefined;
  if(!saved||saved.state.wallet!==wallet)throw refused();saved.current();
  if(saved.state.id!==expected.caseId||saved.facts.protocolNamespace32!==expected.namespace32
    ||saved.facts.checkpointDigest32!==expected.checkpointDigest32
    ||saved.facts.originalChildDigest32!==expected.originalChildDigest32)throw refused();
  saved.current();
}
export function closeNativeOriginalChildProof(proof:NativeOriginalChildProof):void {
  if(!proof||typeof proof!=='object'||!nativeOriginalChildProofs.delete(proof))throw refused();
}

/** Opaque, short-lived source observation. It does not release an input or authorize funding. */
export interface NativeSettledSourceProof { readonly type:'native-settled-source-proof' }
interface NativeSettledSourceState {
  readonly state:Pick<SettlementHostState,'id'|'wallet'|'descriptor'|'descriptorJson'|'revision'|'store'>;
  readonly pending?:true;
  readonly preparedOnly?:NativeRecoveryLocator;
  readonly facts:Readonly<Record<string,unknown>>;
  readonly history?: NativeRetainedHistory;
  current():void; free():void;
}
export interface NativeRetainedHistoryProof { readonly type:'native-retained-history-proof' }
interface NativePendingCaseProof { readonly type:'native-pending-case-proof' }
export type NativePriorCaseProof = NativeSettledSourceProof | NativeRetainedHistoryProof | NativePendingCaseProof;
const settledSourceProofs=new WeakMap<NativePriorCaseProof,NativeSettledSourceState>();
const settledSourceIoUnknown=new WeakSet<SettlementHostState>();
/** The host fetches both frames from its captured transport; callers cannot supply evidence. */
export async function observeHistoricalSettledSources(binding:NativeHistoricalRecipientBinding,host:NativeSettlementHost,
  actor:unknown,
  continuity?:Readonly<{signal:AbortSignal;assertCurrent():void}>):Promise<NativeSettledSourceProof> {
  if(continuity&&(!(continuity.signal instanceof AbortSignal)||typeof continuity.assertCurrent!=='function'||continuity.signal.aborted))throw refused();
  const saved=binding&&typeof binding==='object'?historicalRecipients.get(binding):undefined;
  if(!saved||settlementOwner(host)!==saved.state||saved.state.original||historicalRecipientHosts.get(saved.state)!==binding
    ||settledSourceIoUnknown.has(saved.state)||saved.state.runtime.hasPendingIo())throw refused();
  const state=saved.state,product=await import('@smirk/internal/protocol-owner-wasm');
  await product.default();
  if(!(actor instanceof product.PlatformLeaderSettlement)||typeof product.PlatformSettledSources!=='function'
    ||!Object.isFrozen(product.PlatformLeaderSettlement)||!Object.isFrozen(product.PlatformLeaderSettlement.prototype)
    ||!Object.isFrozen(product.PlatformSettledSources)||!Object.isFrozen(product.PlatformSettledSources.prototype))throw refused();
  const proto=product.PlatformLeaderSettlement.prototype,proofProto=product.PlatformSettledSources.prototype;
  const metadata=proto.metadata,ltcRequest=proto.ltcEvidenceRequest,wowRequest=proto.sweepInclusionRequest,
    verify=proto.observeSettledSources,inspect=proofProto.inspect;
  if([metadata,ltcRequest,wowRequest,verify,inspect].some(method=>typeof method!=='function'))throw refused();
  const checkpoint=state.readback,revision=state.revision,initialMetadata=metadata.call(actor);
  const current=()=>{continuity?.assertCurrent();if(continuity?.signal.aborted)throw refused();settlementOwnerFromState(state);state.runtime.assertCurrent();
    if(settlementOwner(host)!==state||state.readback!==checkpoint||state.committed!==checkpoint||state.revision!==revision
      ||proto.metadata!==metadata||proto.ltcEvidenceRequest!==ltcRequest||proto.sweepInclusionRequest!==wowRequest
      ||proto.observeSettledSources!==verify||proofProto.inspect!==inspect||metadata.call(actor)!==initialMetadata)throw refused();};
  current();const initial=historicalRecipientMetadata(state,initialMetadata);
  if(initial.capsuleDigest32!==saved.funding.capsuleDigest32)throw refused();
  const ltc=JSON.parse(ltcRequest.call(actor)) as LtcEvidenceRequest;
  if(!ltc||typeof ltc!=='object'||ltc.lock_txid!==saved.funding.fundingTxid32)throw refused();
  const wow=settlementObject(JSON.parse(wowRequest.call(actor)),['transaction','prior_tip_height']);
  if(typeof wow.transaction!=='string'||! /^[0-9a-f]{64}$/.test(wow.transaction)
    ||!Number.isSafeInteger(wow.prior_tip_height)||Number(wow.prior_tip_height)<=0)throw refused();
  const terminals:Promise<void>[]=[];
  const scope:SettlementTransportScope={pair:settlementPair(state),client:state.runtime.client,signal:continuity?AbortSignal.any([state.runtime.signal,continuity.signal]):state.runtime.signal,
    assertCurrent:current,trackTerminal:terminal=>{terminals.push(terminal);state.runtime.trackTerminal(terminal);}};
  let ltcReply:Awaited<ReturnType<typeof transportLtc>>,wowReply:Awaited<ReturnType<typeof transportWow>>;
  try {
    ltcReply=await transportLtc(scope,ltc);current();
    wowReply=await transportWow(scope,{transaction:wow.transaction,prior_tip_height:Number(wow.prior_tip_height)});current();
    if(ltcReply.error||!ltcReply.data||wowReply.error||!wowReply.data||terminals.length===0)throw refused();
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      const retired=await Promise.race([Promise.allSettled(terminals),new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(refused()),10_000);
      })]);
      if(retired.some(result=>result.status!=='fulfilled'))throw refused();
    } finally {if(timer!==undefined)clearTimeout(timer);}
    current();if(state.runtime.hasPendingIo())throw refused();
  } catch(error) {settledSourceIoUnknown.add(state);throw error;}
  const native=verify.call(actor,host,JSON.stringify(ltcReply.data),JSON.stringify(wowReply.data));
  try {
    if(!(native instanceof product.PlatformSettledSources))throw refused();
    const fields=['schema','kind','wallet32','protocolNamespace32','session32','graphDigest32','reservationOperation32',
      'planDigest32','authorityHistory32','capsuleDigest32','checkpointDigest32','checkpointRevision','originalChildDigest32','fundingWireDigest32',
      'fundingTxid32','claimTxid32','ltcSource32','ltcTipHeight','ltcTipHash32','ltcEvidenceDigest32',
      'wowTransaction32','wowEvidenceDigest32','wowTipHeight','wowTipHash32','chainTrust','chainworkVerified','financialAuthority'];
    const facts=Object.freeze(settlementObject(JSON.parse(inspect.call(native)),fields));
    if(facts.schema!==1||facts.kind!=='native-settled-sources'||facts.wallet32!==state.wallet32
      ||facts.protocolNamespace32!==validateRecoveryDescriptor(state.descriptor.recoveryDescriptorJson).protocolNamespace32
      ||facts.session32!==state.descriptor.session32||facts.graphDigest32!==state.descriptor.graphDigest32
      ||facts.reservationOperation32!==saved.funding.operation32||facts.planDigest32!==saved.funding.planDigest32
      ||facts.authorityHistory32!==saved.funding.authorityHistory32||facts.capsuleDigest32!==saved.funding.capsuleDigest32
      ||facts.checkpointDigest32!==checkpoint||facts.checkpointRevision!==String(revision)
      ||facts.fundingTxid32!==saved.funding.fundingTxid32||facts.fundingWireDigest32!==saved.funding.fundingWireDigest32
      ||facts.ltcSource32!==ltcReply.data.source_id||facts.wowTransaction32!==wow.transaction
      ||facts.chainTrust!=='selected-backend-node'||facts.chainworkVerified!==false||facts.financialAuthority!==false)throw refused();
    current();const wall=Date.now(),mono=performance.now();
    const assertCurrent=()=>{current();const w=Date.now(),m=performance.now();
      if(!Number.isFinite(w)||!Number.isFinite(m)||w<wall||m<mono||w-wall>=30_000||m-mono>=30_000
        ||canonicalJson(settlementObject(JSON.parse(inspect.call(native)),fields))!==canonicalJson(facts))throw refused();};
    const proof:NativeSettledSourceProof=Object.freeze({type:'native-settled-source-proof'});
    settledSourceProofs.set(proof,{state,facts,current:assertCurrent,free:()=>proofProto.free.call(native)});return proof;
  } catch(error){
    if(native instanceof product.PlatformSettledSources){
      try{proofProto.free.call(native);}catch(cleanup){throw new AggregateError([error,cleanup],'Settlement observation retirement refused');}
    }
    throw error;
  }
}

/** Fixed consumer check only; a copied label or serialized projection cannot pass. */
export function assertNativeSettledSourceProof(proof:NativeSettledSourceProof,wallet:UnlockedWallet,expected:Readonly<{
  operation32:string;planDigest32:string;authorityHistory32:string;session32:string;graphDigest32:string;
  protocolNamespace32:string;fundingTxid32:string;fundingWireDigest32:string;
}>):void {
  const saved=proof&&typeof proof==='object'?settledSourceProofs.get(proof):undefined;
  if(!saved||saved.history||saved.pending||saved.state.wallet!==wallet)throw refused();
  saved.current();
  const f=saved.facts;
  if(f.reservationOperation32!==expected.operation32||f.planDigest32!==expected.planDigest32
    ||f.authorityHistory32!==expected.authorityHistory32||f.session32!==expected.session32
    ||f.graphDigest32!==expected.graphDigest32||f.protocolNamespace32!==expected.protocolNamespace32
    ||f.fundingTxid32!==expected.fundingTxid32||f.fundingWireDigest32!==expected.fundingWireDigest32)throw refused();
  saved.current();
}

/** Retire the opaque observation after its owning admission finishes or refuses. */
export function closeNativeSettledSourceProof(proof:NativePriorCaseProof):void {
  const saved=proof&&typeof proof==='object'?settledSourceProofs.get(proof):undefined;
  if(!saved)throw refused();
  settledSourceProofs.delete(proof);saved.free();
}

/** Independent retained input observation; its bytes are fixed before this owner is opened. */
const originalLtcInputReceiptSha256 = '94a3737bf991b511d70b8e8d9ce3b92535ec99b22b24a26cc04b24d5ac0a6e5c';

export async function observeNativeRetainedHistory(host: NativeSettlementHost, actor: unknown,
  selection: Readonly<{disposition:'confirmed-refund'} | {disposition:'retained-unsigned'; receipt:string}>,
  continuity: Readonly<{signal:AbortSignal;assertCurrent():void}>): Promise<NativeRetainedHistoryProof> {
  const state = settlementOwner(host);
  if (state.original || settlementPair(state) !== LEGACY_NATIVE_CHAIN_PAIR ||
    !(continuity.signal instanceof AbortSignal) || typeof continuity.assertCurrent !== 'function') throw refused();
  const checkpoint = state.readback, revision = state.revision;
  const current = () => {
    continuity.assertCurrent();
    if (continuity.signal.aborted || settlementOwner(host) !== state || state.readback !== checkpoint
      || state.committed !== checkpoint || revision !== state.revision) throw refused();
    state.runtime.assertCurrent();
  };
  current();
  const identity = await captureNativeOriginalChildProof(host, actor);
  const original = nativeOriginalChildProofs.get(identity)!;
  const authorized = () => { current(); original.current(); };
  try {
    authorized();
    let history: NativeRetainedHistory;
    if (selection.disposition === 'retained-unsigned') {
      const receipt = selection.receipt;
      const selected = selectedPrivateC8ReadyHistory(state.wallet.fingerprint);
      const c8 = selected?.c8CaseId === state.id ? selected : null;
      if (typeof receipt !== 'string' || receipt.length > 4096
        || settlementDigest(new TextEncoder().encode(receipt)) !== (c8?.inputReceiptSha256 ?? originalLtcInputReceiptSha256)) throw refused();
      const { unsignedLockTxid, unsignedLockWireSha256, originalInputSha256 } = JSON.parse(receipt) as OriginalLtcInputIdentity;
      if (unsignedLockTxid !== state.descriptor.unsignedLockTxid || ![unsignedLockTxid,unsignedLockWireSha256,originalInputSha256]
        .every(value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value))) throw refused();
      if (c8 && (c8.original.unsignedLockTxid !== unsignedLockTxid || c8.original.unsignedLockWireSha256 !== unsignedLockWireSha256
        || c8.original.originalInputSha256 !== originalInputSha256)) throw refused();
      history = Object.freeze({caseId:state.id,disposition:'retained-unsigned',
        original:Object.freeze({unsignedLockTxid,unsignedLockWireSha256,originalInputSha256})});
    } else if (selection.disposition === 'confirmed-refund') {
      const product = await import('@smirk/internal/protocol-owner-wasm');
      await product.default(); authorized();
      if (!(actor instanceof product.PlatformLeaderSettlement)) throw refused();
      const proto = product.PlatformLeaderSettlement.prototype;
      const lookup = proto.refundHistoryRequest, verify = proto.observeRefundHistory;
      if (typeof lookup !== 'function' || typeof verify !== 'function' || settledSourceIoUnknown.has(state)
        || state.runtime.hasPendingIo()) throw refused();
      const request = JSON.parse(lookup.call(actor, host)) as LtcEvidenceRequest;
      if (!request || request.lock_txid !== state.descriptor.unsignedLockTxid || !request.refund_spend_txid || !request.swipe_txid)
        throw refused();
      const pending:Promise<void>[] = [];
      let reply: Awaited<ReturnType<typeof transportLtc>>;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        reply = await transportLtc({pair:settlementPair(state),client:state.runtime.client,
          signal:AbortSignal.any([state.runtime.signal,continuity.signal]),assertCurrent:authorized,
          trackTerminal:terminal=>{pending.push(terminal);state.runtime.trackTerminal(terminal);}},request);
        authorized();
        if (reply.error || !reply.data || !pending.length) throw refused();
        const retired = await Promise.race([Promise.allSettled(pending),new Promise<never>((_,reject)=>{
          timer=setTimeout(()=>reject(refused()),10_000);
        })]);
        if (retired.some(result=>result.status!=='fulfilled') || state.runtime.hasPendingIo()) throw refused();
        authorized();
      } catch (error) { settledSourceIoUnknown.add(state); throw error; }
      finally { if (timer !== undefined) clearTimeout(timer); }
      const facts = settlementObject(JSON.parse(verify.call(actor,host,JSON.stringify(reply.data))),
        ['schema','kind','wallet32','session32','graphDigest32','protocolNamespace32','reservationOperation32','planDigest32',
          'authorityHistory32','capsuleDigest32','originalChildDigest32','fundingWireDigest32','checkpointDigest32','checkpointRevision',
          'fundingTxid32','refundTxid32','refundSpendTxid32','ltcSource32','ltcTipHeight','ltcTipHash32','ltcEvidenceDigest32',
          'chainTrust','chainworkVerified','financialAuthority']);
      const descriptor = state.descriptor, child = original.facts;
      if (facts.schema !== 1 || facts.kind !== 'native-confirmed-ltc-refund-spend' || facts.wallet32 !== state.wallet32
        || facts.session32 !== descriptor.session32 || facts.graphDigest32 !== descriptor.graphDigest32
        || facts.protocolNamespace32 !== child.protocolNamespace32 || facts.reservationOperation32 !== descriptor.reservationOperation32
        || facts.planDigest32 !== descriptor.planDigest32 || facts.authorityHistory32 !== descriptor.authorityHistory32
        || facts.capsuleDigest32 !== child.capsuleDigest32 || facts.originalChildDigest32 !== child.originalChildDigest32
        || facts.checkpointDigest32 !== checkpoint || facts.checkpointRevision !== String(revision)
        || facts.fundingTxid32 !== descriptor.unsignedLockTxid || facts.refundTxid32 !== request.refund_txid
        || facts.refundSpendTxid32 !== request.refund_spend_txid || facts.ltcSource32 !== reply.data.source_id
        || facts.financialAuthority !== false || facts.chainTrust !== 'selected-backend-node' || facts.chainworkVerified !== false
        || typeof facts.fundingWireDigest32 !== 'string' || !/^[0-9a-f]{64}$/.test(facts.fundingWireDigest32)) throw refused();
      history = Object.freeze({caseId:state.id,disposition:'confirmed-refund',capsuleDigest32:String(facts.capsuleDigest32),
        fundingWireDigest32:facts.fundingWireDigest32,refundSpendTxid32:request.refund_spend_txid});
    } else throw refused();
    const wall = Date.now(), mono = performance.now();
    const fresh = () => {
      authorized();const nextWall=Date.now(),nextMono=performance.now();
      if (![wall,mono,nextWall,nextMono].every(Number.isFinite) || nextWall < wall || nextMono < mono
        || nextWall-wall >= 30_000 || nextMono-mono >= 30_000) throw refused();
    };
    fresh();
    const proof: NativeRetainedHistoryProof = Object.freeze({type:'native-retained-history-proof'});
    settledSourceProofs.set(proof,{state,facts:original.facts,history,current:fresh,free:()=>closeNativeOriginalChildProof(identity)});
    return proof;
  } catch (error) {
    try { closeNativeOriginalChildProof(identity); }
    catch (cleanup) { throw new AggregateError([error,cleanup],'Retained history observation retirement refused'); }
    throw error;
  }
}

/** Check the proof against the current authenticated ledger row before preserving it. */
export function assertNativeRetainedHistoryProof(proof: NativeRetainedHistoryProof, wallet: UnlockedWallet,
  expected: Readonly<{operation32:string;planDigest32:string;session32:string;graphDigest32:string;protocolNamespace32:string}>): Readonly<{
    descriptor: SettlementDescriptor; history: NativeRetainedHistory;
  }> {
  const saved = settledSourceProofs.get(proof);
  if (!saved?.history || saved.state.wallet !== wallet) throw refused();
  saved.current();const descriptor=saved.state.descriptor;
  if (descriptor.reservationOperation32!==expected.operation32||descriptor.planDigest32!==expected.planDigest32
    ||descriptor.session32!==expected.session32||descriptor.graphDigest32!==expected.graphDigest32
    ||saved.facts.protocolNamespace32!==expected.protocolNamespace32) throw refused();
  saved.current();return Object.freeze({descriptor,history:saved.history});
}

export function assertNativeRestartHistory(proof: NativeRetainedHistoryProof, wallet: UnlockedWallet, expected: Readonly<{
  caseId:string; namespace32:string; checkpointDigest32:string; originalChildDigest32:string; history:NativeRetainedHistory;
}>): void {
  const saved=settledSourceProofs.get(proof);
  if (!saved?.history || saved.state.wallet!==wallet) throw refused();
  saved.current();
  if (saved.state.id!==expected.caseId || saved.facts.protocolNamespace32!==expected.namespace32
    ||saved.facts.checkpointDigest32!==expected.checkpointDigest32||saved.facts.originalChildDigest32!==expected.originalChildDigest32
    ||canonicalJson(saved.history)!==canonicalJson(expected.history)) throw refused();
  saved.current();
}

// Private one-use opener. A copied object or caller policy cannot enter it.
const createdColdHistoricalOpeners=new WeakMap<object,Readonly<{
 wallet:UnlockedWallet;store:SettlementStore;id:string;current:()=>void;
}>>();

/** Only the challenged V5 restart may open this quarantined historical actor. */
export async function openCreatedColdHistoricalLeaderSettlement(owner:WalletKeystore,ref:NativeSettlementRestartRef,
 wallet:UnlockedWallet,store:SettlementStore,id:string):ReturnType<typeof openHistoricalLeaderSettlement> {
 const selected=()=>{
  const value=(import.meta as ImportMeta & {__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__?:{
   createdRecoveryOnly?:boolean;createdColdNetwork?:boolean;evidenceSha256:string;
  }}).__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__;
  const pin=value&&currentPrivateBrowserCandidatePin(value.evidenceSha256);
  if(!value||value.createdRecoveryOnly!==true||value.createdColdNetwork!==true||!pin||
   activePrivateBrowserCandidate()!==null||pin.walletFingerprint!==wallet.fingerprint||
   pin.initial.source.algorithmId!==nativePairAlgorithm(LEGACY_NATIVE_CHAIN_PAIR,'reverse-settlement')||nativeProductSurface()!=='browser'||
   api.getBaseUrl()!=='https://api.smirk.cash/api/v1'||api.getWalletApiStyle()!=='namespaced')throw refused();
  selectedCreatedArchivePacket();
  return pin;
 };
 const pin=selected(),leaseCurrent=claimCreatedColdRestartCase(ref,owner,wallet,id);
 const current=()=>{
  leaseCurrent();
  if(selected()!==pin)throw refused();
  assertCreatedColdHistoricalTuple(pin,followerProductSource(LEGACY_NATIVE_CHAIN_PAIR));
 };
 current();
 const token=Object.freeze({});
 createdColdHistoricalOpeners.set(token,{wallet,store,id,current});
 try{return await openHistoricalLeaderSettlement(wallet,store,id,Object.freeze([]),undefined,token);}
 finally{createdColdHistoricalOpeners.delete(token);}
}

const syntheticHistoricalOpeners=new WeakMap<object,Readonly<{wallet:UnlockedWallet;store:SettlementStore;id:string;relays:readonly string[];current:()=>void}>>();
/** Closed synthetic controller only, bound to its original case and actual loaded tuple. */
export async function openSyntheticHistoricalLeaderSettlement(wallet:UnlockedWallet,store:SettlementStore,id:string,relayUrls:readonly string[]):ReturnType<typeof openHistoricalLeaderSettlement>{
  const configuration=currentSyntheticHistoricalSettlementQualification(),relays=Object.freeze([...relayUrls]);
  const current=()=>{
    if(nativeProductSurface()!=='browser'||currentSyntheticHistoricalSettlementQualification()!==configuration
      ||api.getBaseUrl()!==configuration.origin+'/api/v1'||api.getWalletApiStyle()!=='namespaced'
      ||relays.length!==1||relays[0]!==configuration.origin.replace('http:','ws:')+'/relay')throw refused();
    assertSyntheticHistoricalSettlementBinding(id,followerProductSource());
  };
  current();const token=Object.freeze({type:'synthetic-historical-settlement-opener'});
  syntheticHistoricalOpeners.set(token,{wallet,store,id,relays,current});
  try{return await openHistoricalLeaderSettlement(wallet,store,id,relays,token);}
  finally{syntheticHistoricalOpeners.delete(token);}
}
/** Authenticated selection data only. Opening the owner repeats all admission and current checks. */
export async function readHistoricalSettlementPair(wallet:UnlockedWallet,store:SettlementStore,id:string):Promise<Readonly<NativeChainPair>> {
 store.assertCurrent();settlementHash(id);const record=await store.readCase(id);store.assertCurrent();
 if(record.phase!=='Ready'||!record.capsule)throw refused();
 const descriptor=validateSettlementDescriptor(record.descriptor),recovery=validateRecoveryDescriptor(descriptor.recoveryDescriptorJson);
 const original=JSON.parse(recovery.ownerDescriptorJson);
 const wallet32=settlementDigest(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(wallet.fingerprint),new Uint8Array([1])));
 if(original.walletScope32!==wallet32||descriptor.session32!==recovery.session32||descriptor.graphDigest32!==recovery.graphDigest32||descriptor.backendIdentity32!==original.backendIdentity32)throw refused();
 const pair=nativePairFromDirection(original.direction).pair;WalletKeystore.utxoSpendGateFor(wallet,pair.utxoAsset);store.assertCurrent();return pair;
}
/** Opens authenticated Ready storage only. It cannot recreate a protocol author or mint funding authority. */
export async function openHistoricalLeaderSettlement(wallet: UnlockedWallet, store: SettlementStore, id: string,
  relayUrls: readonly string[], syntheticToken?:object,createdColdToken?:object): Promise<Readonly<{host: NativeSettlementHost; descriptor: string; wallet32: string}>> {
  const synthetic=syntheticToken===undefined?undefined:syntheticHistoricalOpeners.get(syntheticToken);
  if(syntheticToken!==undefined){
    if(!synthetic||synthetic.wallet!==wallet||synthetic.store!==store||synthetic.id!==id||synthetic.relays!==relayUrls)throw refused();
    syntheticHistoricalOpeners.delete(syntheticToken);synthetic.current();
  }
  const createdCold=createdColdToken===undefined?undefined:createdColdHistoricalOpeners.get(createdColdToken);
  if(createdColdToken!==undefined){
    if(synthetic||!createdCold||createdCold.wallet!==wallet||createdCold.store!==store||createdCold.id!==id||relayUrls.length!==0)throw refused();
    createdColdHistoricalOpeners.delete(createdColdToken);createdCold.current();
  }
  store.assertCurrent(); settlementHash(id);
  const record = await store.readCase(id); store.assertCurrent();
  if (record.phase !== 'Ready' || !record.capsule) throw refused();
  const descriptor = validateSettlementDescriptor(record.descriptor), recovery = validateRecoveryDescriptor(descriptor.recoveryDescriptorJson);
  const pair=nativePairFromDirection(JSON.parse(recovery.ownerDescriptorJson).direction).pair;
  const loaded=followerProductSource(pair);
  const createdColdReverse=createdCold!==undefined&&recovery.schema===2&&pair===LEGACY_NATIVE_CHAIN_PAIR;
  if(!synthetic&&!createdColdReverse&&!currentNativeHistoricalProduct(recovery.schema===2?'reverse-requester':'leader',nativeProductSurface(),loaded,pair))throw new NativeHistoricalProductRefusal();
  const historicalCurrent=()=>{
    createdCold?.current();
    if(createdColdReverse)return;
    if(synthetic){
      synthetic.current();if(recovery.schema!==1||pair!==LEGACY_NATIVE_CHAIN_PAIR)throw refused();
      assertSyntheticHistoricalSettlementBinding(id,followerProductSource(),descriptor);
    }else assertNativeHistoricalProduct(recovery.schema===2?'reverse-requester':'leader',nativeProductSurface(),loaded,followerProductSource(pair),pair);
  };
  historicalCurrent();
  WalletKeystore.utxoSpendGateFor(wallet,pair.utxoAsset);
  const owner = JSON.parse(recovery.ownerDescriptorJson) as { walletScope32: string; backendIdentity32: string };
  const wallet32 = settlementDigest(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),
    hexToBytes(wallet.fingerprint), new Uint8Array([1])));
  if (owner.walletScope32 !== wallet32 || descriptor.session32 !== recovery.session32 || descriptor.graphDigest32 !== recovery.graphDigest32
    || descriptor.backendIdentity32 !== owner.backendIdentity32) throw refused();
  const runtime = await SettlementRuntime.capture(store, descriptor.backendIdentity32, pair);
  try {
    const readback = await store.readCase(id); runtime.assertCurrent();
    if (readback.descriptor !== record.descriptor || readback.phase !== 'Ready' || readback.revision !== record.revision
      || readback.capsule?.digest32 !== record.capsule.digest32) throw refused();
    historicalCurrent();
    const host: NativeSettlementHost = Object.freeze({ type: 'native-leader-settlement-host' });
    settlementHosts.set(host, { runtime, historicalCurrent, wallet32, wallet, store, id, descriptorJson: record.descriptor, descriptor,
      relayUrls: Object.freeze([...relayUrls]), closed: false, revision: record.revision,
      committed: record.capsule.digest32, readback: record.capsule.digest32, completed: false });
    return Object.freeze({host, descriptor: record.descriptor, wallet32});
  } catch (error) { await runtime.close(); throw error; }
}

/** Public confirmation details are derived from the retained original plan, never supplied labels. */
export function previewLeaderFunding(host: NativeSettlementHost) {
  const state=settlementOwner(host), plan=state.original?.createdPlan;
  if(!plan||state.original?.createdLockTxid!==state.descriptor.unsignedLockTxid)throw refused();
  const checked=validateLtcSpendPlan(plan);
  return Object.freeze({amountAtoms:checked.amountAtoms,feeAtoms:checked.feeAtoms,
    changeAtoms:checked.outputs[1]?.valueAtoms??'0',lockTxid:state.descriptor.unsignedLockTxid,
    validUntil:validateSettlementPolicy(state.descriptor.policyJson).fundingValidUntil});
}

function freshSettlementReceipt(state:SettlementHostState,seconds:bigint):()=>void {
  const start=state.runtime.observe();
  return ()=>{
    settlementOwnerFromState(state);const now=state.runtime.observe();
    if(now.now-start.now>=seconds||now.monotonicMs-start.monotonicMs>=seconds*1000n)throw refused();
  };
}
async function requireSettlementCapabilities(state:SettlementHostState,scope:SettlementTransportScope):Promise<void> {
  await refreshSettlementTransportNative(scope);scope.assertCurrent();
  const result=await scope.client.request<unknown>('/capabilities',{method:'GET',redirect:'error',cache:'no-store',
    boundedRead:{signal:scope.signal,timeoutMs:10000,maxResponseBytes:65536,assertCurrent:()=>scope.assertCurrent(),
      trackTerminal:terminal=>scope.trackTerminal(terminal)}});
  scope.assertCurrent();
  const pair=settlementPair(state),data=result.data as {features?:Record<string,unknown>}|undefined;
  if(result.error||data?.features?.[`native_${pair.privacyAsset}_evidence`]!==true||data.features[`native_${pair.utxoAsset}_evidence`]!==true)throw refused();
  state.capabilitiesCurrent=freshSettlementReceipt(state,30n);
}

const exactFundingRetries=new WeakMap<NativeExactFundingRetryBinding,{state:SettlementHostState;consent:ActionConsent;acknowledgement:NativeSettlementAcknowledgement}>();
/** An authenticated capsule plus fresh consent can request only an already signed ledger intent. */
export async function completeExactFundingRetry(host:NativeSettlementHost,grant:SettlementActionGrant,text:string):Promise<NativeExactFundingRetryBinding> {
  const consent=settlementGrant(host,grant,['fund-lock']);
  const acknowledgement=await checkedSettlementAcknowledgement(host,text);
  checkSettlementConsent(consent);
  if(consent.binding!==acknowledgement.capsuleDigest32)throw refused();
  const binding:NativeExactFundingRetryBinding=Object.freeze({type:'native-exact-funding-retry'});
  exactFundingRetries.set(binding,{state:consent.state,consent,acknowledgement});return binding;
}
/** Fixed ledger consumer; no created plan, unsigned reservation upgrade, or signer is restored. */
export function consumeExactFundingRetry(binding:NativeExactFundingRetryBinding,lease:LtcSpendLease) {
  const saved=binding&&typeof binding==='object'?exactFundingRetries.get(binding):undefined;
  if(!saved)throw refused();exactFundingRetries.delete(binding);
  const {state,acknowledgement:ack,consent}=saved;
  const recovery=validateRecoveryDescriptor(state.descriptor.recoveryDescriptorJson);
  const owner=JSON.parse(recovery.ownerDescriptorJson) as {storeNamespace32:string;approvalCommitment32:string};
  const association:ProtocolReservationAssociation=Object.freeze({ownerScope:owner.storeNamespace32,makerApproval:owner.approvalCommitment32,
    session:recovery.session32,graph:recovery.graphDigest32,template:recovery.templateCommitment32,namespace:recovery.protocolNamespace32,
    checkpoint:recovery.createdCheckpointDigest32,checkpointRevision:recovery.createdCheckpointRevision});
  const assertCurrent=()=>{
    const now=checkSettlementConsent(consent);assertLtcSpendLease(lease,state.wallet);
    if(lease.mode!=='ledger'||now.now>=BigInt(validateSettlementPolicy(state.descriptor.policyJson).fundingValidUntil)
      ||state.readback!==ack.checkpointDigest32||String(state.revision)!==ack.checkpointRevision
      ||state.ltcPreflightDigest32!==ack.ltcPreflightDigest32||!state.watchCurrent||!state.capabilitiesCurrent||!state.ltcPreflightCurrent)throw refused();
    state.watchCurrent();state.capabilitiesCurrent();state.ltcPreflightCurrent();
  };
  assertCurrent();
  return Object.freeze({operationId:ack.reservationOperation32,planDigest:ack.planDigest32,authorityHistory:ack.authorityHistory32,
    association,unsignedLockTxid:ack.unsignedLockTxid,capsuleDigest32:ack.capsuleDigest32,assertCurrent,
    refreshNative:async()=>{assertCurrent();await checkFirstSettlementState(state);assertCurrent();}});
}
/** Read-only, owned ledger and current capsule association for ordinary recovery presentation. */
export async function readLeaderSettlementFundingPhase(host:NativeSettlementHost,nativeMetadata:string,original?: Readonly<OriginalLtcInputIdentity>) {
  if(typeof nativeMetadata!=='string'||nativeMetadata.length>64*1024)throw refused();
  const expected = original === undefined ? undefined : Object.freeze({
    unsignedLockTxid: original.unsignedLockTxid,
    unsignedLockWireSha256: original.unsignedLockWireSha256,
    originalInputSha256: original.originalInputSha256,
  });
  const state=settlementOwner(host),descriptor=state.descriptor,metadata=backupMetadata(JSON.parse(nativeMetadata));
  if(metadata.session32!==descriptor.session32||metadata.graphDigest32!==descriptor.graphDigest32||metadata.unsignedLockTxid!==descriptor.unsignedLockTxid
    ||metadata.checkpointDigest32!==state.readback||metadata.checkpointRevision!==String(state.revision))throw refused();
  const revision=state.revision,checkpoint=state.readback;
  const current=()=>{if(settlementOwner(host)!==state||state.revision!==revision||state.readback!==checkpoint||state.committed!==checkpoint)throw refused();state.runtime.observe();};
  let snapshot:LtcBackupSnapshotSession|undefined,primary:unknown,caught=false,result:ReturnType<typeof leaderSettlementFundingPhase>|undefined;
  try{
    current();snapshot=await WalletKeystore.utxoSpendGateFor(state.wallet,settlementPair(state).utxoAsset).openBackupSnapshot(state.wallet);current();
    result=leaderSettlementFundingPhase(await snapshot.read(),descriptor,expected);current();
    if(result.capsuleDigest32!==null&&result.capsuleDigest32!==metadata.capsuleDigest32)throw refused();
    const record=await state.store.readCase(state.id);current();
    if(record.phase!=='Ready'||record.descriptor!==state.descriptorJson||record.revision!==revision||record.capsule?.digest32!==checkpoint)throw refused();
    const again=leaderSettlementFundingPhase(await snapshot.read(),descriptor,expected);current();if(canonicalJson(again)!==canonicalJson(result))throw refused();
  }catch(error){caught=true;primary=error;}
  try{await snapshot?.close();}catch(error){throw new AggregateError([...(caught?[primary]:[]),error],'Ordinary settlement inspection retirement refused.');}
  if(caught)throw primary;current();return result!;
}
export function settlementFundingIdentity(host:NativeSettlementHost):Readonly<{unsignedLockTxid:string}> {
  return Object.freeze({unsignedLockTxid:settlementOwner(host).descriptor.unsignedLockTxid});
}

function settlementRelaySnapshot(input:readonly string[]):readonly string[] {
  if(!Array.isArray(input)||input.length<1||input.length>BASICSWAP_MAX_RELAYS)throw refused();
  const result=input.map(text=>{
    if(typeof text!=='string'||text.length>2048)throw refused();
    let url:URL;try{url=new URL(text);}catch{throw refused();}
    if(url.username||url.password||url.search||url.hash||!['wss:','ws:'].includes(url.protocol)
      ||(url.protocol==='ws:'&&!['127.0.0.1','[::1]'].includes(url.hostname)))throw refused();
    return url.href;
  });
  if(new Set(result).size!==result.length)throw refused();return Object.freeze(result);
}


const backupComponentRefs = new WeakMap<NativeSettlementBackupComponentRef, {
  host: NativeSettlementHost; checkpoint: string; originalV6: Uint8Array; components: NativeSettlementBackupComponents;
}>();
/** Both lanes use fixed real readers. The funding lane reuses its already-held lease. */
async function collectLeaderBackupPass(host:NativeSettlementHost,state:SettlementHostState,checkpoint:string,originalV6:Uint8Array,
  ownership:Readonly<{snapshot:LtcBackupSnapshotSession}>|Readonly<{funding:LtcFundingLeaseContinuity}>):Promise<NativeSettlementBackupComponents> {
  const original=state.original,terms=original?.leader?.trade;
  if(!original||!terms?.recoveryCatalog)return backupFail('original_ready_required');
  const descriptor=validateSettlementDescriptor(state.descriptorJson),recovery=validateRecoveryDescriptor(descriptor.recoveryDescriptorJson);
  const catalog=recoveryStore(terms.recoveryCatalog,state.wallet);
  const current=()=>{
    if(settlementOwner(host)!==state||state.readback!==checkpoint||state.committed!==checkpoint||state.runtime.hasPendingIo()
      ||!original.readbackDigest||!original.committedDigest||!sameBytes(original.readbackDigest,originalV6)||!sameBytes(original.committedDigest,originalV6))return backupFail('changed');
    state.backupOwner?.();state.runtime.observe();
  };
  const inventoryCurrent=()=>{'snapshot'in ownership?ownership.snapshot.assertCurrent():assertFundingInventoryOwner(state,ownership.funding);};
  const inventoryRead=()=> 'snapshot'in ownership?ownership.snapshot.read():readLtcFundingLeaseInventory(ownership.funding);
      current(); inventoryCurrent();
      const ltc = await inventoryRead(); current();
      assertLtcBackupInventoryUnfunded(ltc, descriptor);
      const catalogRows = await catalog.snapshotCiphertextsForBackup(); current();
      if (catalogRows.locators.length !== 1 || catalogRows.locators[0]!.id !== descriptor.readyLocatorId) return backupFail('additional_catalog_case');
      const locator = await catalog.read(descriptor.readyLocatorId); current();
      if (locator.phase !== 'Ready' || locator.descriptor !== original.recoveryDescriptor || !locator.prepared
        || canonicalJson(locator.prepared) !== canonicalJson(original.recoveryReady)) return backupFail('catalog_association');
      const settlementRows = await state.store.snapshotCiphertextsForBackup(); current();
      if (settlementRows.cases.length !== 1 || settlementRows.cases[0]!.id !== state.id) return backupFail('additional_settlement_case');
      const selected = await state.store.readCase(state.id); current();
      if (selected.phase !== 'Ready' || selected.descriptor !== state.descriptorJson || !selected.capsule || selected.capsule.digest32 !== checkpoint)
        return backupFail('settlement_association');
      const database = new ProtocolDatabase(hexToBytes(recovery.protocolNamespace32), current, () => { /* The reader never mints a live protocol grant. */ });
      let child: Awaited<ReturnType<ProtocolDatabase['snapshotReleasedForBackup']>>;
      try { child = await database.snapshotReleasedForBackup({ id: 1n, submitted: false }, state.runtime.signal); }
      finally { database.revoke(); await database.drain(); database.close(); }
      current(); inventoryCurrent();
      if (!sameBytes(sha256(child.record.ciphertext), originalV6)) return backupFail('original_child_digest');
      const allRows = [ltc.ledger, catalogRows.anchor, catalogRows.index, ...catalogRows.locators,
        settlementRows.anchor, settlementRows.index, ...settlementRows.cases];
      const bytes = allRows.reduce((n, row) => n + row.ciphertext.length, child.record.ciphertext.length) + spendLedgerEnvelopeBytes(ltc.ledger) - ltc.ledger.ciphertext.length;
      if (!Number.isSafeInteger(bytes) || bytes * 2 > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return backupFail('capacity');
      const digestObject = (value: unknown) => bytesToHex(sha256(new TextEncoder().encode(canonicalJson(value))));
      return backupComponents({ ltc: { namespace32: ltc.namespace32, ledger: encodeSpendLedgerBackup(ltc.ledger),
          latch: { ...ltc.latch, digest32: digestObject(ltc.latch.value) }, addressBook: { ...ltc.addressBook, digest32: digestObject(ltc.addressBook.value) } },
        catalog: { namespace32: catalogRows.anchor.namespace, anchor: serializeBackupEnvelope(catalogRows.anchor),
          index: serializeBackupEnvelope(catalogRows.index), locators: catalogRows.locators.map(serializeBackupEnvelope) },
        settlement: { namespace32: settlementRows.anchor.namespace, anchor: serializeBackupEnvelope(settlementRows.anchor),
          index: serializeBackupEnvelope(settlementRows.index), cases: settlementRows.cases.map(serializeBackupEnvelope) },
        child: { namespace32: child.namespace32, fence: child.fence,
          record: { present: true, ciphertextHex: bytesToHex(child.record.ciphertext), digest32: bytesToHex(sha256(child.record.ciphertext)) } } }, state.wallet.fingerprint,settlementPair(state));
}
interface NativeMultiBackupPass {
  readonly components:NativeSettlementBackupComponents;
  readonly ledgers?:NativeSettlementBackupBundleV3['ledgers'];
  readonly history?: readonly NativeRetainedHistory[];
  readonly preserved?:NativeSettlementCreatedArchive['preserved'];
  readonly children:readonly Readonly<{child:NativeSettlementBackupComponents['child'];originalChildDigest32:string}>[];
}
function sameMultiBackupHistory(snapshot:NativeMultiBackupPass,bundle:NativeSettlementMultiBackupBundle|NativeSettlementCreatedArchive):boolean {
  return canonicalJson(snapshot.history??[])===canonicalJson(bundle.schema===4||bundle.schema===5?bundle.history:[])
    &&(bundle.schema===5?!!snapshot.preserved&&canonicalJson(snapshot.preserved)===canonicalJson(bundle.preserved):!snapshot.preserved);
}
function proofsForAsset(proofs:readonly NativePriorCaseProof[],wallet:UnlockedWallet,asset:NativeUtxoAsset):readonly NativePriorCaseProof[]{
 return proofs.filter(proof=>{const value=settledSourceProofs.get(proof);if(!value||value.state.wallet!==wallet)throw refused();value.current();return settlementPair(value.state).utxoAsset===asset;});
}
/** Read one released child through the same fenced snapshot used by backup. */
async function readRetainedBackupChild(namespace32:string,digest32:string,current:()=>void,signal:AbortSignal) {
  const database=new ProtocolDatabase(hexToBytes(namespace32),current,()=>{});
  let child:Awaited<ReturnType<ProtocolDatabase['snapshotReleasedForBackup']>>|undefined,primary:unknown,failed=false;
  try{child=await database.snapshotReleasedForBackup({id:1n,submitted:false},signal);}
  catch(error){failed=true;primary=error;}
  const cleanup:unknown[]=[];
  for(const close of [()=>database.revoke(),()=>database.drain(),()=>database.close()]){
    try{await close();}catch(error){cleanup.push(error);}
  }
  if(cleanup.length)throw new AggregateError([...(failed?[primary]:[]),...cleanup],'Multi-case child retirement refused');
  if(failed)throw primary;
  current();
  if(!child||child.namespace32!==namespace32||bytesToHex(sha256(child.record.ciphertext))!==digest32)
    return backupFail('original_child_digest');
  return child;
}

export interface NativeRetainedHistoryRow {
  readonly caseId:string;
  readonly disposition:NativeRetainedHistory['disposition'];
}

const createdHistoryClaims=new WeakMap<object,Readonly<{
  root:Uint8Array; walletScope32:string; backendIdentity32:string; association:Readonly<ProtocolReservationAssociation>;
  ciphertext:Uint8Array; bidIdSha256:string; offerEventSha256:string; current():void;
}>>();

/** One-use native import. Only the fixed history reader can mint its capability. */
export function claimHistoricalCreated(capability:object) {
  const input=createdHistoryClaims.get(capability);
  if(!input)return backupFail('original_child_digest');
  createdHistoryClaims.delete(capability);
  input.current();
  return input;
}

function assertCreatedColdHistoricalTuple(pin:Readonly<PrivateBrowserCandidatePin>,loaded:unknown):void {
  const support=pin.historical;
  if(support.surface!=='browser'||support.purpose!=='historical-reverse-requester'||
    support.source.algorithmId!==nativePairAlgorithm(LEGACY_NATIVE_CHAIN_PAIR,'reverse-settlement')||
    !sameNativeHistoricalTuple(support.source,loaded))throw new NativeHistoricalProductRefusal();
}

async function inspectReleasedCreated(wallet:UnlockedWallet,row:Readonly<ProtocolReservationAssociation>,
 ciphertext:Uint8Array,packet:string,current:()=>void,archivedFile=false):Promise<void> {
  const active=activePrivateBrowserCandidate();
  const selection=(import.meta as ImportMeta & {__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__?:{
    createdPacket?:string;evidenceSha256:string;createdRecoveryOnly?:boolean;
  }}).__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__;
  const cold=archivedFile&&selection?.createdRecoveryOnly===true;
  const pin=cold?currentPrivateBrowserCandidatePin(selection.evidenceSha256):active;
  const check=()=>{
    current();
    if(!pin||(cold?activePrivateBrowserCandidate()!==null:activePrivateBrowserCandidate()!==pin)||pin.walletFingerprint!==wallet.fingerprint||nativeProductSurface()!=='browser'
      ||pin.initial.source.algorithmId!=='BasicSwap/LTC-WOW/reverse-settlement/v1'
      ||!selection||selection.createdPacket!==packet||selection.evidenceSha256!==pin.evidenceSha256)
      return backupFail('additional_settlement_case');
    const loaded=followerProductSource(LEGACY_NATIVE_CHAIN_PAIR);
    // The dedicated cold build has no live candidate. Use only its exact private historical tuple.
    if(cold)assertCreatedColdHistoricalTuple(pin,loaded);
    else assertNativeHistoricalProduct('reverse-requester','browser',pin.historical.source,loaded,LEGACY_NATIVE_CHAIN_PAIR);
  };
  check();
  if(typeof packet!=='string'||packet.length>4096||bytesToHex(sha256(new TextEncoder().encode(packet)))!==
    'b83e6e17011458a493172b6c7abf79822e013984b185f1e72f17cd30b4e8ce81')return backupFail('additional_settlement_case');
  const evidence=JSON.parse(packet) as {bidIdSha256:string;offerEventSha256:string};
  const product=await import('@smirk/internal/protocol-owner-wasm');
  await product.default();check();
  if(typeof product.PlatformHistoricalPrepared?.inspectCreated!=='function')return backupFail('original_child_digest');
  const seed=wallet.seed;
  if(!(seed instanceof Uint8Array)||seed.length!==64||bytesToHex(sha256(sha256(seed)))!==wallet.fingerprint)
    return backupFail('additional_settlement_case');
  const enc=new TextEncoder();
  const scope=sha256(concatBytes(enc.encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(wallet.fingerprint),Uint8Array.of(1)));
  const root=hkdf(sha256,seed,scope,concatBytes(enc.encode('Smirk/native-wallet-root/v1\0'),scope),32);
  const capability=Object.freeze({});
  try {
    createdHistoryClaims.set(capability,{root,walletScope32:bytesToHex(scope),
      backendIdentity32:settlementBackendIdentity(api.getBaseUrl(),api.getWalletApiStyle()),association:row,ciphertext,
      bidIdSha256:evidence.bidIdSha256,offerEventSha256:evidence.offerEventSha256,current:check});
    if(product.PlatformHistoricalPrepared.inspectCreated(capability)!==true||createdHistoryClaims.has(capability))
      return backupFail('original_child_digest');
    check();
  }finally{createdHistoryClaims.delete(capability);root.fill(0);}
}

function selectedCreatedArchivePacket():string {
  const selected=(import.meta as ImportMeta & {__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__?:{
    createdPacket?:string; createdArchivePacketSha256?:string;
  }}).__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__;
  const packet=selected?.createdPacket;
  if(selected?.createdArchivePacketSha256!=='b83e6e17011458a493172b6c7abf79822e013984b185f1e72f17cd30b4e8ce81'
    ||typeof packet!=='string'||packet.length>4096||bytesToHex(sha256(new TextEncoder().encode(packet)))!==selected.createdArchivePacketSha256)
    return backupFail('created_archive_closed');
  return packet;
}

export function assertCreatedArchiveSelection():void { selectedCreatedArchivePacket(); }

/** The decoded file's original hold and opaque native child are independently authenticated. */
export async function verifyArchivedCreatedChild(wallet:UnlockedWallet,row:Readonly<ProtocolReservationAssociation>,
 ciphertext:Uint8Array,current:()=>void):Promise<void> {
  await inspectReleasedCreated(wallet,row,ciphertext,selectedCreatedArchivePacket(),current,true);
}

/** A private archive copy requires a separately selected build and the current original child.
 * Nothing returned here can release a hold or authorize a backup used by funding. */
export async function withNativeCreatedArchiveSource(wallet:UnlockedWallet,input:NativeSettlementCreatedArchive,signal:AbortSignal,
 current:()=>void,copy:(bundle:NativeSettlementCreatedArchive)=>Uint8Array):Promise<Uint8Array> {
  const packet=selectedCreatedArchivePacket();
  const check=()=>{current();if(signal.aborted)return backupFail('changed');};check();
  const bundle=validateNativeSettlementCreatedArchive(input);
  if(bundle.fingerprint!==wallet.fingerprint)return backupFail('wallet_identity');
  const snapshot=await WalletKeystore.utxoSpendGateFor(wallet,'ltc').openBackupSnapshot(wallet);
  let result:Uint8Array|undefined,failed=false,primary:unknown;
  try{
    const observe=async()=>{
      check();const currentLedger=await snapshot.read();check();
      if(backupLtcEnvelopeDigest(encodeSpendLedgerBackup(currentLedger.ledger))!==backupLtcEnvelopeDigest(bundle.components.ltc.ledger))
        return backupFail('changed_between_passes');
      const saved=bundle.preserved,assoc=readPreservedCreatedAssociation(currentLedger,wallet,saved.operation32,saved.planDigest32);
      if(assoc.session!==saved.session32||assoc.graph!==saved.graphDigest32||assoc.namespace!==saved.child.namespace32||
        assoc.checkpoint!==saved.child.record.digest32)return backupFail('created_ledger');
      const child=await readRetainedBackupChild(assoc.namespace,assoc.checkpoint,check,signal);
      try{
        if(child.fence.value.token32!==saved.child.fence.value.token32)return backupFail('changed_between_passes');
        await inspectReleasedCreated(wallet,assoc,child.record.ciphertext,packet,check);check();
      }finally{child.record.ciphertext.fill(0);}
    };
    await observe();result=copy(bundle);await observe();
  }catch(error){failed=true;primary=error;}
  try{await snapshot.close();}catch(error){
    result?.fill(0);if(failed)throw new AggregateError([primary,error],'Private archive copy and retirement failed');
    throw error;
  }
  if(failed){result?.fill(0);throw primary;}
  try{check();if(!result)return backupFail('changed');return result;}catch(error){result?.fill(0);throw error;}
}

/** Read and retire the exact held inventory. Native proof handles stay with their owner. */
export async function inspectNativeRetainedHistoryHolds(wallet:UnlockedWallet,proofs:readonly NativePriorCaseProof[],
  continuity:Readonly<{signal:AbortSignal;assertCurrent():void;
    createdPacket?:string}>):Promise<readonly Readonly<NativeRetainedHistoryRow>[]> {
  const c8=selectedPrivateC8ReadyHistory(wallet.fingerprint);
  if(!Array.isArray(proofs)||proofs.length!==(c8?3:2)||!continuity||!(continuity.signal instanceof AbortSignal)
    ||typeof continuity.assertCurrent!=='function'||(c8&&continuity.createdPacket===undefined))return backupFail('arguments');
  const descriptors=Object.getOwnPropertyDescriptors(proofs);
  const keys=Array.from({length:proofs.length},(_,index)=>String(index));
  if(Reflect.ownKeys(proofs).length!==keys.length+1||keys.some(key=>!descriptors[key]||!Object.hasOwn(descriptors[key]!,'value')))
    return backupFail('arguments');
  const owned=keys.map(key=>descriptors[key]!.value as NativePriorCaseProof);
  const matching=owned.map(proof=>{
    const saved=settledSourceProofs.get(proof);
    if(!saved?.history||saved.state.wallet!==wallet||settlementPair(saved.state)!==LEGACY_NATIVE_CHAIN_PAIR)
      return backupFail('additional_settlement_case');
    const {caseId,disposition}=saved.history;
    return {saved,row:Object.freeze({caseId,disposition})};
  });
  if(new Set(matching.map(({row})=>row.caseId)).size!==matching.length||
    !matchesCreatedReadyHistory(matching.map(({saved})=>saved.history!),c8))
    return backupFail('additional_settlement_case');
  const current=()=>{
    continuity.assertCurrent();
    if(continuity.signal.aborted) return backupFail('changed');
    for(const {saved} of matching)saved.current();
  };

  let snapshot:LtcBackupSnapshotSession|undefined,primary:unknown,failed=false;
  try {
    current();
    snapshot=await WalletKeystore.utxoSpendGateFor(wallet,'ltc').openBackupSnapshot(wallet);current();
    const before=await snapshot.read();current();
    const checkHolds=async(inventory:typeof before)=>{
      if(continuity.createdPacket===undefined){assertUtxoSettledBackupInventory(inventory,wallet,owned);current();return;}
      const row=readLtcPreReadyAssociation(inventory,wallet,owned);current();
      const child=await readRetainedBackupChild(row.namespace,row.checkpoint,current,continuity.signal);
      try{current();await inspectReleasedCreated(wallet,row,child.record.ciphertext,continuity.createdPacket,current);current();}
      finally{child.record.ciphertext.fill(0);}
    };
    await checkHolds(before);current();
    for(const {saved} of matching){
      const {protocolNamespace32,originalChildDigest32}=saved.facts;
      if(typeof protocolNamespace32!=='string'||typeof originalChildDigest32!=='string')return backupFail('original_child_digest');
      const child=await readRetainedBackupChild(protocolNamespace32,originalChildDigest32,current,continuity.signal);
      child.record.ciphertext.fill(0);current();
      const state=saved.state,record=await state.store.readCase(state.id);current();
      if(record.id!==state.id||record.phase!=='Ready'||record.descriptor!==state.descriptorJson
        ||record.capsule?.digest32!==saved.facts.checkpointDigest32||record.revision!==state.revision)
        return backupFail('settlement_association');
    }
    const after=await snapshot.read();current();
    await checkHolds(after);current();
    if(backupLtcEnvelopeDigest(encodeSpendLedgerBackup(before.ledger))!==backupLtcEnvelopeDigest(encodeSpendLedgerBackup(after.ledger)))
      return backupFail('changed_between_passes');
  } catch(error) {primary=error;failed=true;}
  try {await snapshot?.close();}
  catch(error){throw new AggregateError([...(failed?[primary]:[]),error],'History inventory retirement refused');}
  if(failed)throw primary;
  current();
  return Object.freeze(matching.map(({row})=>row));
}

/** Source-only V2 collector. It does not alter existing backup, signing, or funding admission. */
async function collectLeaderMultiBackupPass(host:NativeSettlementHost,state:SettlementHostState,checkpoint:string,originalV6:Uint8Array,
  snapshot:LtcBackupSnapshotSession|Readonly<{funding:LtcFundingLeaseContinuity}>,proofs:readonly NativePriorCaseProof[],preserveCreated=false):Promise<NativeMultiBackupPass> {
  const original=state.original,terms=original?.leader?.trade;
  if(!original||!terms?.recoveryCatalog)return backupFail('original_ready_required');
  const descriptor=validateSettlementDescriptor(state.descriptorJson),catalog=recoveryStore(terms.recoveryCatalog,state.wallet);
  const proofStates=proofs.map(proof=>{const saved=settledSourceProofs.get(proof);if(!saved||saved.state.wallet!==state.wallet)return backupFail('additional_settlement_case');return saved;});
  const current=()=>{
    if(settlementOwner(host)!==state||state.readback!==checkpoint||state.committed!==checkpoint||state.runtime.hasPendingIo()
      ||!original.readbackDigest||!original.committedDigest||!sameBytes(original.readbackDigest,originalV6)||!sameBytes(original.committedDigest,originalV6))return backupFail('changed');
    state.backupOwner?.();state.runtime.observe();
    if('funding' in snapshot)assertFundingInventoryOwner(state,snapshot.funding);else snapshot.assertCurrent();
    for(const proof of proofStates)proof.current();
  };
  current();const ltc=await ('funding' in snapshot?readLtcFundingLeaseInventory(snapshot.funding):snapshot.read());current();
  let preserved:NativeSettlementCreatedArchive['preserved']|undefined;
  if(preserveCreated){
    const packet=selectedCreatedArchivePacket();
    if(('funding' in snapshot&&state.fundingContinuity?.facts.schema!==5)||settlementPair(state)!==LEGACY_NATIVE_CHAIN_PAIR)return backupFail('created_archive_closed');
    const row=readLtcCreatedArchiveRow(ltc,state.wallet,proofs,descriptor),association=row.association;
    const child=await readRetainedBackupChild(association.namespace,association.checkpoint,current,state.runtime.signal);
    try{
      await inspectReleasedCreated(state.wallet,association,child.record.ciphertext,packet,current);current();
      preserved=Object.freeze({packetSha256:bytesToHex(sha256(new TextEncoder().encode(packet))),operation32:row.operation32,
        planDigest32:row.planDigest32,session32:association.session,graphDigest32:association.graph,
        child:{namespace32:child.namespace32,fence:child.fence,record:{present:true as const,digest32:association.checkpoint,ciphertextHex:bytesToHex(child.record.ciphertext)}}});
    }finally{child.record.ciphertext.fill(0);}
  }else assertLtcMultiBackupInventoryUnfunded(ltc,descriptor,state.wallet,proofsForAsset(proofs,state.wallet,settlementPair(state).utxoAsset));
  const catalogRows=await catalog.snapshotCiphertextsForMultiBackup();current();
  const settlementRows=await state.store.snapshotCiphertextsForMultiBackup();current();
  const preparedOnly=proofStates.filter(proof=>proof.preparedOnly);
  if(catalogRows.locators.length!==settlementRows.cases.length+preparedOnly.length||catalogRows.locators.length!==proofStates.length+1)return backupFail('additional_settlement_case');
  const children:NativeMultiBackupPass['children'][number][]=[],used=new Set<NativeSettledSourceState>(),usedLocators=new Set<string>();
  let selectedChild:NativeSettlementBackupComponents['child']|undefined;
  const digestObject=(value:unknown)=>bytesToHex(sha256(new TextEncoder().encode(canonicalJson(value))));
  for(const envelope of settlementRows.cases){
    const record=await state.store.readCase(envelope.id);current();
    const saved=record.id===state.id?undefined:proofStates.find(proof=>proof.state.id===record.id);
    if(record.id!==envelope.id)return backupFail('settlement_association');
    if(record.id===state.id){
      if(record.phase!=='Ready'||record.descriptor!==state.descriptorJson||record.capsule?.digest32!==checkpoint)return backupFail('settlement_association');
    } else {
      if(!saved||used.has(saved)||saved.state.descriptorJson!==record.descriptor)return backupFail('settlement_association');
      if(saved.pending){
        if(record.phase!=='Pending'||record.revision!==1||record.capsule!==null||preserveCreated)return backupFail('pending_association');
      } else if(record.phase!=='Ready'||!record.capsule||saved.facts.checkpointDigest32!==record.capsule.digest32)return backupFail('settlement_association');
    }
    const caseDescriptor=validateSettlementDescriptor(record.descriptor),recovery=validateRecoveryDescriptor(caseDescriptor.recoveryDescriptorJson);

    const locator=await catalog.read(caseDescriptor.readyLocatorId);current();
    if(usedLocators.has(locator.id)||!catalogRows.locators.some(row=>row.id===locator.id))return backupFail('catalog_association');
    usedLocators.add(locator.id);
    if(locator.phase!=='Ready'||locator.descriptor!==caseDescriptor.recoveryDescriptorJson||!locator.prepared
      ||locator.prepared.checkpointDigest32!==caseDescriptor.sourceV5Digest32||locator.prepared.preparedDigest32!==caseDescriptor.readyPreparedDigest32
      ||bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(locator.prepared))))!==caseDescriptor.readyAcknowledgementDigest32)return backupFail('catalog_association');
    const expected=record.id===state.id?bytesToHex(originalV6):saved!.facts.originalChildDigest32;
    if(saved?.pending&&expected!==caseDescriptor.sourceV5Digest32)return backupFail('pending_association');
    if(typeof expected!=='string'||! /^[0-9a-f]{64}$/.test(expected))return backupFail('original_child_digest');
    const child=await readRetainedBackupChild(recovery.protocolNamespace32,expected,current,state.runtime.signal);
    const value=Object.freeze({namespace32:child.namespace32,fence:Object.freeze({present:true as const,value:Object.freeze({...child.fence.value})}),
      record:Object.freeze({present:true as const,ciphertextHex:bytesToHex(child.record.ciphertext),digest32:expected})});
    children.push(Object.freeze({child:value,originalChildDigest32:expected}));
    if(record.id===state.id)selectedChild=value;else used.add(saved!);
  }
  for(const saved of preparedOnly){
    const locator=await catalog.read(saved.preparedOnly!.id);current();
    if(preserveCreated||usedLocators.has(locator.id)||!catalogRows.locators.some(row=>row.id===locator.id)
      ||!locator.prepared||locator.phase!=='Ready'||canonicalJson(locator)!==canonicalJson(saved.preparedOnly))return backupFail('catalog_association');
    const recovery=validateRecoveryDescriptor(locator.descriptor),expected=locator.prepared.checkpointDigest32;
    const child=await readRetainedBackupChild(recovery.protocolNamespace32,expected,current,state.runtime.signal);
    children.push(Object.freeze({child:{namespace32:child.namespace32,fence:child.fence,
      record:{present:true as const,ciphertextHex:bytesToHex(child.record.ciphertext),digest32:expected}},originalChildDigest32:expected}));
    usedLocators.add(locator.id);used.add(saved);
  }
  if(!selectedChild||used.size!==proofStates.length||usedLocators.size!==catalogRows.locators.length)return backupFail('association');
  const allRows=[ltc.ledger,catalogRows.anchor,catalogRows.index,...catalogRows.locators,settlementRows.anchor,settlementRows.index,...settlementRows.cases];
  const bytes=allRows.reduce((n,row)=>n+row.ciphertext.length,children.reduce((n,row)=>n+row.child.record.ciphertextHex.length/2,0))
    +spendLedgerEnvelopeBytes(ltc.ledger)-ltc.ledger.ciphertext.length;
  if(!Number.isSafeInteger(bytes)||bytes*2>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)return backupFail('capacity');
  const history = proofStates.flatMap(proof => proof.history ? [proof.history] : []).sort((first,second)=>first.caseId.localeCompare(second.caseId));
  const mixed=proofStates.some(proof=>settlementPair(proof.state).id!==settlementPair(state).id);
  const extraInventories:Awaited<ReturnType<LtcBackupSnapshotSession['read']>>[]=[];
  if(mixed){
    const assets=new Set(proofStates.map(proof=>settlementPair(proof.state).utxoAsset));assets.delete(settlementPair(state).utxoAsset);
    for(const asset of [...assets].sort()){
      const inventory=await ('funding' in snapshot?readUtxoFundingLeaseAssetInventory(snapshot.funding,asset):snapshot.readAsset(asset));current();
      assertUtxoSettledBackupInventory(inventory,state.wallet,proofsForAsset(proofs,state.wallet,asset));extraInventories.push(inventory);
    }
  }
  const totalBytes=bytes+(preserved?preserved.child.record.ciphertextHex.length/2:0)+extraInventories.reduce((sum,row)=>sum+spendLedgerEnvelopeBytes(row.ledger),0);
  if(!Number.isSafeInteger(totalBytes)||totalBytes*2>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)return backupFail('capacity');
  const components=backupComponents({ltc:{namespace32:ltc.namespace32,ledger:encodeSpendLedgerBackup(ltc.ledger),
      latch:{...ltc.latch,digest32:digestObject(ltc.latch.value)},addressBook:{...ltc.addressBook,digest32:digestObject(ltc.addressBook.value)}},
    catalog:{namespace32:catalogRows.anchor.namespace,anchor:serializeBackupEnvelope(catalogRows.anchor),index:serializeBackupEnvelope(catalogRows.index),locators:catalogRows.locators.map(serializeBackupEnvelope)},
    settlement:{namespace32:settlementRows.anchor.namespace,anchor:serializeBackupEnvelope(settlementRows.anchor),index:serializeBackupEnvelope(settlementRows.index),cases:settlementRows.cases.map(serializeBackupEnvelope)},child:selectedChild},state.wallet.fingerprint,settlementPair(state));
  children.sort((a,b)=>a.child.namespace32<b.child.namespace32?-1:a.child.namespace32>b.child.namespace32?1:0);current();
  const ledgers=mixed||history.length?[{asset:settlementPair(state).utxoAsset,inventory:components.ltc},...extraInventories.map(row=>({asset:row.ledger.asset??'ltc' as NativeUtxoAsset,
    inventory:backupComponents({...components,ltc:{namespace32:row.namespace32,ledger:encodeSpendLedgerBackup(row.ledger),latch:{...row.latch,digest32:digestObject(row.latch.value)},addressBook:{...row.addressBook,digest32:digestObject(row.addressBook.value)}}},state.wallet.fingerprint,nativePairFromAssets(row.ledger.asset??'ltc','wow')).ltc}))].sort((a,b)=>a.asset.localeCompare(b.asset)):undefined;
  return Object.freeze({components,children:Object.freeze(children),...(preserved?{preserved}:{}),...(ledgers?{ledgers:Object.freeze(ledgers)}:{}),...(history.length?{history:Object.freeze(history)}:{})});
}

/** Opaque V2 ciphertext snapshot; it is not funding or restore authority. */
export interface NativeSettlementMultiBackupRef { readonly type:'native-settlement-multicase-components' }
const multiBackupRefs=new WeakMap<NativeSettlementMultiBackupRef,{host:NativeSettlementHost;checkpoint:string;originalV6:Uint8Array;pass:NativeMultiBackupPass;proofs:readonly NativePriorCaseProof[]}>();
async function collectLeaderSettlementMultiBackupComponents(host:NativeSettlementHost,
  proofs:readonly NativePriorCaseProof[],preserveCreated=false):Promise<NativeSettlementMultiBackupRef> {
  if(!Array.isArray(proofs)||proofs.length>256)return backupFail('arguments');
  const descriptors=Object.getOwnPropertyDescriptors(proofs);
  if(Reflect.ownKeys(proofs).length!==proofs.length+1||Array.from({length:proofs.length},(_,i)=>i).some(i=>!descriptors[i]||!Object.hasOwn(descriptors[i]!, 'value')))return backupFail('arguments');
  const copied=Array.from({length:proofs.length},(_,i)=>descriptors[i]!.value as NativePriorCaseProof),owned=[...new Set(copied)];let inventory:LtcBackupSnapshotSession|undefined,primary:unknown,failed=false,result:NativeSettlementMultiBackupRef|undefined;
  try {
    const state=settlementOwner(host),original=state.original,terms=original?.leader?.trade;
    if(owned.length!==copied.length||!original||!terms?.recoveryCatalog||!original.recoveryReadyAcknowledged||!original.recoveryReady
      ||!original.initialCompletion||!original.reservation||!original.recoveryDescriptor||!original.readbackDigest||!original.committedDigest
      ||!sameBytes(original.readbackDigest,original.committedDigest)||!state.readback||state.readback!==state.committed||state.runtime.hasPendingIo())return backupFail('original_ready_required');
    const checkpoint=state.readback,originalV6=new Uint8Array(original.readbackDigest),descriptor=validateSettlementDescriptor(state.descriptorJson),recovery=validateRecoveryDescriptor(original.recoveryDescriptor);
    if(bytesToHex(original.namespace)!==recovery.protocolNamespace32||descriptor.recoveryDescriptorJson!==original.recoveryDescriptor
      ||descriptor.readyLocatorId!==original.recoveryReady.locatorId||descriptor.sourceV5Digest32!==original.recoveryReady.checkpointDigest32
      ||descriptor.readyPreparedDigest32!==original.recoveryReady.preparedDigest32||descriptor.reservationOperation32!==original.reservation.operationId
      ||descriptor.planDigest32!==original.reservation.planDigest||descriptor.authorityHistory32!==original.reservation.authorityHistory)return backupFail('original_association');
    inventory=await WalletKeystore.utxoSpendGateFor(state.wallet,settlementPair(state).utxoAsset).openBackupSnapshot(state.wallet);
    const first=await collectLeaderMultiBackupPass(host,state,checkpoint,originalV6,inventory,owned,preserveCreated);
    const second=await collectLeaderMultiBackupPass(host,state,checkpoint,originalV6,inventory,owned,preserveCreated);
    if(canonicalJson(first)!==canonicalJson(second))return backupFail('changed_between_passes');
    const ref:NativeSettlementMultiBackupRef=Object.freeze({type:'native-settlement-multicase-components'});
    multiBackupRefs.set(ref,{host,checkpoint,originalV6,pass:first,proofs:owned});result=ref;
  } catch(error){failed=true;primary=error;}
  const cleanup:unknown[]=[];
  try{await inventory?.close();}catch(error){cleanup.push(error);}
  if(failed||cleanup.length)for(const proof of owned){if(settledSourceProofs.has(proof)){try{closeNativeSettledSourceProof(proof);}catch(error){cleanup.push(error);}}}
  if(cleanup.length)throw new AggregateError([...(failed?[primary]:[]),...cleanup],'Multi-case backup retirement refused');
  if(failed)throw primary;
  return result!;
}
/** Rechecks the current selected owner before exposing ciphertext-only components. */
function leaderSettlementMultiBackupSnapshot(ref:NativeSettlementMultiBackupRef):NativeMultiBackupPass&Readonly<{
  selected:NativeSettlementBackupBundle['selected'];
}> {
  const saved=multiBackupRefs.get(ref);if(!saved)return backupFail('components_required');
  const state=settlementOwner(saved.host),original=state.original;
  if(!original||state.readback!==saved.checkpoint||state.committed!==saved.checkpoint||!original.readbackDigest||!original.committedDigest
    ||!sameBytes(original.readbackDigest,saved.originalV6)||!sameBytes(original.committedDigest,saved.originalV6))return backupFail('changed');
  state.runtime.observe();for(const proof of saved.proofs){const owned=settledSourceProofs.get(proof);if(!owned)return backupFail('additional_settlement_case');owned.current();}
  const descriptorJson=state.descriptorJson,descriptor=validateSettlementDescriptor(descriptorJson);
  const recovery=validateRecoveryDescriptor(descriptor.recoveryDescriptorJson);
  const selected=Object.freeze({caseId:state.id,descriptorJson,descriptorDigest32:bytesToHex(sha256(new TextEncoder().encode(descriptorJson))),
    locatorId:descriptor.readyLocatorId,protocolNamespace32:recovery.protocolNamespace32});
  if(settlementOwner(saved.host)!==state||state.readback!==saved.checkpoint||state.committed!==saved.checkpoint)return backupFail('changed');
  return Object.freeze({selected,...saved.pass});
}

function closeLeaderSettlementMultiBackupRef(ref:NativeSettlementMultiBackupRef):void {
  const saved=multiBackupRefs.get(ref);if(!saved)return;
  multiBackupRefs.delete(ref);const failures:unknown[]=[];
  for(const proof of saved.proofs)if(settledSourceProofs.has(proof)){try{closeNativeSettledSourceProof(proof);}catch(error){failures.push(error);}}
  if(failures.length)throw new AggregateError(failures,'Multi-case proof retirement refused');
}

/** Fixed prefunding capture. No caller descriptor, metadata, namespace or historical host selects the case. */
export async function collectLeaderSettlementBackupComponents(host: NativeSettlementHost): Promise<NativeSettlementBackupComponentRef> {
  const state = settlementOwner(host), original = state.original, terms = original?.leader?.trade;
  if (!original || !terms?.recoveryCatalog || !original.recoveryReadyAcknowledged || !original.recoveryReady
    || !original.initialCompletion || !original.reservation || !original.recoveryDescriptor
    || !original.readbackDigest || !original.committedDigest || !sameBytes(original.readbackDigest, original.committedDigest) || !state.readback
    || state.readback !== state.committed || state.runtime.hasPendingIo()) return backupFail('original_ready_required');
  const checkpoint = state.readback, descriptor = validateSettlementDescriptor(state.descriptorJson);
  const recovery = validateRecoveryDescriptor(original.recoveryDescriptor);
  const originalV6 = new Uint8Array(original.readbackDigest);
  if (bytesToHex(original.namespace) !== recovery.protocolNamespace32) return backupFail('original_child_namespace');
  if (descriptor.recoveryDescriptorJson !== original.recoveryDescriptor || descriptor.readyLocatorId !== original.recoveryReady.locatorId
    || descriptor.sourceV5Digest32 !== original.recoveryReady.checkpointDigest32
    || descriptor.readyPreparedDigest32 !== original.recoveryReady.preparedDigest32
    || descriptor.reservationOperation32 !== original.reservation.operationId || descriptor.planDigest32 !== original.reservation.planDigest
    || descriptor.authorityHistory32 !== original.reservation.authorityHistory) return backupFail('original_association');
  const current = () => {
    if (settlementOwner(host) !== state || state.readback !== checkpoint || state.committed !== checkpoint || state.runtime.hasPendingIo()
      || !original.readbackDigest || !original.committedDigest || !sameBytes(original.readbackDigest, originalV6) || !sameBytes(original.committedDigest, originalV6))
      return backupFail('changed');
    state.runtime.observe();
  };
  current();
  let inventory: LtcBackupSnapshotSession | undefined;
  try {
    inventory = await WalletKeystore.utxoSpendGateFor(state.wallet,settlementPair(state).utxoAsset).openBackupSnapshot(state.wallet); current();
    const collect=()=>collectLeaderBackupPass(host,state,checkpoint,originalV6,{snapshot:inventory!});
    const first = await collect(); current();
    const second = await collect(); current();
    assertBackupComponentsUnchanged(first, second, state.wallet.fingerprint,settlementPair(state));
    await inventory.close(); current();
    const reference: NativeSettlementBackupComponentRef = Object.freeze({ type: 'native-settlement-backup-components' });
    backupComponentRefs.set(reference, { host, checkpoint, originalV6, components: first });
    return reference;
  } catch (error) {
    try { await inventory?.close(); } catch { return backupFail('retirement'); }
    throw error;
  }
}
/** Relative fixed controller consumer only. These are ciphertext components, never native effects or an admission. */
export function leaderSettlementBackupSnapshot(reference: NativeSettlementBackupComponentRef): Readonly<{
  selected: Readonly<{ caseId: string; descriptorJson: string; descriptorDigest32: string; locatorId: string; protocolNamespace32: string }>;
  components: NativeSettlementBackupComponents;
}> {
  const saved = backupComponentRefs.get(reference);
  if (!saved) return backupFail('components_required');
  const current = () => {
    const state = settlementOwner(saved.host);
    if (!state.original || state.readback !== saved.checkpoint || state.committed !== saved.checkpoint
      || !state.original.readbackDigest || !state.original.committedDigest
      || !sameBytes(state.original.readbackDigest, saved.originalV6) || !sameBytes(state.original.committedDigest, saved.originalV6)) return backupFail('changed');
    state.runtime.observe(); return state;
  };
  const state = current(), descriptorJson = state.descriptorJson, descriptor = validateSettlementDescriptor(descriptorJson);
  const recovery = validateRecoveryDescriptor(descriptor.recoveryDescriptorJson);
  const components = backupComponents(saved.components, state.wallet.fingerprint,settlementPair(state));
  const selected = Object.freeze({ caseId: state.id, descriptorJson, descriptorDigest32: bytesToHex(sha256(new TextEncoder().encode(descriptorJson))),
    locatorId: descriptor.readyLocatorId, protocolNamespace32: recovery.protocolNamespace32 });
  if (current() !== state || state.descriptorJson !== descriptorJson) return backupFail('changed');
  return Object.freeze({ selected, components });
}
/** Ciphertext-only compatibility projection, with the same genuine-reference checks. */
export function leaderSettlementBackupComponents(reference: NativeSettlementBackupComponentRef): NativeSettlementBackupComponents {
  return leaderSettlementBackupSnapshot(reference).components;
}


/** Data provenance only. No export/file/verified reference is a funding or restore admission. */
export interface LeaderReadyBackupExport { readonly type: 'leader-ready-backup-export' }
export interface LeaderReadyBackupFile { readonly type: 'leader-ready-backup-file' }
export interface LeaderReadyBackupVerifiedData { readonly type: 'leader-ready-backup-verified-data' }
interface LeaderBackupResource { close(): Promise<void> }
type BackupSource = NativeSettlementBackupBundle['source'];
type BackupStamp = {
  host: NativeSettlementHost; state: SettlementHostState; checkpoint: string; revision: number; originalV6: string;
  metadata: NativeSettlementBackupMetadata; source: BackupSource; metadataDigest: string; sourceDigest: string;
};
type BackupExport = LeaderBackupResource & { stamp: BackupStamp; bundle: NativeSettlementBackupBundle; archive?: Uint8Array; claimed: boolean };
type BackupFilePhase = 'ready-to-save' | 'needs-reopen' | 'pending-verification' | 'verifying' | 'verified' | 'failed' | 'closed';
type BackupFile = LeaderBackupResource & {
  stamp: BackupStamp; bundle?: NativeSettlementBackupBundle|NativeSettlementMultiBackupBundle; controller: AbortController; flow?: ReadyBackupFileFlow; proof?: ReadyBackupFileProof;
  ownerSignal?: AbortSignal; ownerAbort?: () => void; ownerAttached?: boolean; verifiedResource?: LeaderBackupResource;
  phase: BackupFilePhase; closed: boolean; closing?: Promise<void>; setup: Promise<void>; jobs: Set<Promise<unknown>>; failures: unknown[];
};
const leaderBackupExports = new WeakMap<LeaderReadyBackupExport, BackupExport>();
const leaderBackupFiles = new WeakMap<LeaderReadyBackupFile, BackupFile>();
interface VerifiedBackupFacts {
  host:NativeSettlementHost;stamp:BackupStamp;file:BackupFile|CreatedClaimFile;claimed:boolean;createdProof?:LeaderCreatedContinuityData;
  schema:1|2|3|4|5;multiBundle?:NativeSettlementMultiBackupBundle|NativeSettlementCreatedArchive;selected:NativeSettlementBackupBundle['selected'];components:ReturnType<typeof backupComponentFacts>;
  ltcEnvelopeDigest32:string;acknowledgement:NativeSettlementAcknowledgement;
}
const leaderBackupVerified = new WeakMap<LeaderReadyBackupVerifiedData,VerifiedBackupFacts>();
function backupComponentFacts(components:NativeSettlementBackupComponents) {
  const envelope=<T extends {ciphertextHex:string;history?:readonly {ciphertextHex:string}[]}>(value:T)=>{
    const {ciphertextHex,history,...header}=value;return Object.freeze({...header,...(history?{history:history.map(page=>{const {ciphertextHex,...head}=page;return {...head,bytes:ciphertextHex.length/2,ciphertextDigest32:bytesToHex(sha256(hexToBytes(ciphertextHex)))}})}:{}),bytes:ciphertextHex.length/2,ciphertextDigest32:bytesToHex(sha256(hexToBytes(ciphertextHex)))});
  };
  return Object.freeze({ltc:Object.freeze({...components.ltc,ledger:envelope(components.ltc.ledger)}),
    catalog:Object.freeze({namespace32:components.catalog.namespace32,anchor:envelope(components.catalog.anchor),index:envelope(components.catalog.index),locators:Object.freeze(components.catalog.locators.map(envelope))}),
    settlement:Object.freeze({namespace32:components.settlement.namespace32,anchor:envelope(components.settlement.anchor),index:envelope(components.settlement.index),cases:Object.freeze(components.settlement.cases.map(envelope))}),
    child:Object.freeze({...components.child,record:Object.freeze({present:true as const,digest32:components.child.record.digest32,bytes:components.child.record.ciphertextHex.length/2})})});
}
function backupLtcEnvelopeDigest(ledger:NativeSettlementBackupComponents['ltc']['ledger']):string {
  const value=validateLtcLedgerEnvelope(decodeSpendLedgerBackup(ledger),ledger.namespace);return bytesToHex(sha256(concatBytes(ltcLedgerAad(value),value.ciphertext)));
}
const backupDataDigest = (value: unknown): string => bytesToHex(sha256(new TextEncoder().encode(canonicalJson(value))));
function readyBackupSource(input: BackupSource): BackupSource {
  const value = settlementObject(input, ['sourceCommit40', 'nativeInputsDigest32', 'productWasmDigest32', 'productGlueDigest32', 'walletWasmDigest32', 'algorithmId']);
  if (typeof value.sourceCommit40 !== 'string' || !/^[0-9a-f]{40}$/.test(value.sourceCommit40) ) return backupFail('source');
  try{nativePairFromAlgorithm(value.algorithmId,'leader-settlement');}catch{return backupFail('source');}
  return Object.freeze({ sourceCommit40: value.sourceCommit40, nativeInputsDigest32: settlementHash(value.nativeInputsDigest32),
    productWasmDigest32: settlementHash(value.productWasmDigest32), productGlueDigest32: settlementHash(value.productGlueDigest32),
    walletWasmDigest32: settlementHash(value.walletWasmDigest32), algorithmId: value.algorithmId as string });
}
function readyBackupNativeMetadata(text: string): NativeSettlementBackupMetadata {
  if (typeof text !== 'string' || text.length < 1 || text.length > 64 * 1024) return backupFail('metadata');
  let input: unknown; try { input = JSON.parse(text); } catch { return backupFail('metadata'); }
  const metadata = backupMetadata(input);
  if (!metadata.watchAcknowledged || metadata.fundingObserved || metadata.effects.some(row => row.kind === 'wow-sweep' || row.state !== 'prepared' || row.attempts !== 0)) return backupFail('metadata');
  return metadata;
}
/** Pure data relation. The caller must obtain acknowledgement from the actual private host map. */
function assertReadyBackupMetadataBinding(metadata: NativeSettlementBackupMetadata, descriptor: SettlementDescriptor,
  checkpoint: string, revision: number, acknowledgement: NativeSettlementAcknowledgement): void {
  const policy = validateSettlementPolicy(descriptor.policyJson);
  const capsule = bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-leader/funding-origin/v1\0'),
    hexToBytes(acknowledgement.preparationDigest32), hexToBytes(acknowledgement.originWatchReceiptDigest32))));
  if (metadata.session32 !== descriptor.session32 || metadata.graphDigest32 !== descriptor.graphDigest32
    || metadata.unsignedLockTxid !== descriptor.unsignedLockTxid || metadata.fundingValidUntil !== policy.fundingValidUntil
    || metadata.wowRestoreOrigin !== policy.wowRestoreOrigin || metadata.checkpointDigest32 !== checkpoint
    || metadata.checkpointRevision !== String(revision) || metadata.preparationDigest32 !== acknowledgement.preparationDigest32
    || metadata.capsuleDigest32 !== capsule || acknowledgement.capsuleDigest32 !== capsule
    || acknowledgement.checkpointDigest32 !== checkpoint || acknowledgement.checkpointRevision !== String(revision)) return backupFail('original_association');
  for (const key of ['session32', 'graphDigest32', 'reservationOperation32', 'planDigest32', 'authorityHistory32', 'sourceV5Digest32', 'readyPreparedDigest32', 'unsignedLockTxid'] as const)
    if (acknowledgement[key] !== descriptor[key]) return backupFail('original_association');
}
function readyBackupOwner(host: NativeSettlementHost, stamp?: BackupStamp): SettlementHostState {
  const state = settlementOwner(host), original = state.original;
  if (!original || !state.backupOwner || !state.backupAction || original.leader?.trade?.wallet !== state.wallet
    || !original.initialCompletion || !original.readbackDigest || !original.committedDigest
    || !sameBytes(original.readbackDigest, original.committedDigest) || !state.completed || !state.readback || state.readback !== state.committed
    || state.revision === undefined) return backupFail('original_ready_required');
  state.backupOwner(); state.runtime.observe();
  if (stamp && (state !== stamp.state || state.readback !== stamp.checkpoint || state.revision !== stamp.revision
    || bytesToHex(original.readbackDigest) !== stamp.originalV6 || bytesToHex(original.committedDigest) !== stamp.originalV6)) return backupFail('changed');
  if (state.closed) return backupFail('closed'); return state;
}
function registerBackupLifetime(host: NativeSettlementHost, state: SettlementHostState): void {
  state.backupResources ??= new Set(); state.backupJobs ??= new Set();
  if (!state.backupAbort) {
    const abort = () => { void closeLeaderSettlement(host).catch(() => {}); }; state.backupAbort = abort;
    try { state.runtime.signal.addEventListener('abort', abort, { once: true }); }
    catch (error) {
      delete state.backupAbort;
      try { state.runtime.signal.removeEventListener('abort', abort); }
      catch (cleanup) { throw new AggregateError([error, cleanup], 'Backup lifetime setup and retirement failed.'); }
      throw error;
    }
  }
  readyBackupOwner(host);
}
function backupJob<T>(state: SettlementHostState, work: () => Promise<T>): Promise<T> {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const pending = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  state.backupJobs ??= new Set(); state.backupJobs.add(pending);
  void pending.then(() => state.backupJobs!.delete(pending), () => state.backupJobs!.delete(pending));
  try { void work().then(resolve, reject); } catch (error) { reject(error); } return pending;
}
function backupStamp(host: NativeSettlementHost, state: SettlementHostState, source: BackupSource, text: string): BackupStamp {
  const saved = state.fundingBinding && fundingBindings.get(state.fundingBinding);
  if (!saved || saved.state !== state || !state.preparationDigest32 || !state.originWatchReceiptDigest32
    || saved.acknowledgement.preparationDigest32 !== state.preparationDigest32
    || saved.acknowledgement.originWatchReceiptDigest32 !== state.originWatchReceiptDigest32) return backupFail('original_ready_required');
  const metadata = readyBackupNativeMetadata(text), actualSource = readyBackupSource(source);
  assertReadyBackupMetadataBinding(metadata, state.descriptor, state.readback!, state.revision!, saved.acknowledgement);
  return { host, state, checkpoint: state.readback!, revision: state.revision!, originalV6: bytesToHex(state.original!.readbackDigest!),
    metadata, source: actualSource, metadataDigest: backupDataDigest(metadata), sourceDigest: backupDataDigest(actualSource) };
}
function backupAction(stamp: BackupStamp, codec: NativeSettlementBackupCodec, action: 'export-ready-backup' | 'verify-ready-backup',
  started?: Readonly<{ now: bigint; monotonicMs: bigint }>): Readonly<{ now: bigint; monotonicMs: bigint }> {
  const state = readyBackupOwner(stamp.host, stamp);
  WalletKeystore.assertNativeSettlementBackupCodec(codec, state.wallet);
  const now = state.backupAction!(action, stamp.metadata.capsuleDigest32, stamp.metadataDigest, stamp.sourceDigest);
  const observed = state.runtime.observe();
  if (!Number.isSafeInteger(now) || now < 0 || BigInt(now) >= BigInt(stamp.metadata.fundingValidUntil)
    || started && (observed.now - started.now >= 30n || observed.monotonicMs - started.monotonicMs >= 30_000n)) return backupFail('clock');
  readyBackupOwner(stamp.host, stamp); WalletKeystore.assertNativeSettlementBackupCodec(codec, state.wallet); return observed;
}
/** Original host only. The canonical action callback independently observes the actual native and artifact state. */
export function captureLeaderReadyBackupExport(host: NativeSettlementHost, codec: NativeSettlementBackupCodec,
  source: BackupSource, nativeMetadataText: string): Promise<LeaderReadyBackupExport> {
  const state = readyBackupOwner(host);
  // Authenticate the actual codec stamp before touching codec properties or caller data.
  WalletKeystore.assertNativeSettlementBackupCodec(codec, state.wallet); registerBackupLifetime(host, state);
  return backupJob(state, async () => {
    let archive: Uint8Array | undefined;
    try {
      const stamp = backupStamp(host, state, source, nativeMetadataText), started = backupAction(stamp, codec, 'export-ready-backup');
      const components = await collectLeaderSettlementBackupComponents(host); backupAction(stamp, codec, 'export-ready-backup', started);
      const snapshot = leaderSettlementBackupSnapshot(components);
      const bundle = validateNativeSettlementBackupBundle({ schema: 1, kind: 'ready-maker-backup', fingerprint: state.wallet.fingerprint,
        selected: snapshot.selected, source: stamp.source, nativeMetadata: stamp.metadata, components: snapshot.components });
      archive = codec.seal(bundle); backupAction(stamp, codec, 'export-ready-backup', started);
      const reference: LeaderReadyBackupExport = Object.freeze({ type: 'leader-ready-backup-export' });
      const saved: BackupExport = { stamp, bundle, archive, claimed: false, close: async () => discardLeaderReadyBackupExport(reference) };
      backupAction(stamp, codec, 'export-ready-backup', started);
      leaderBackupExports.set(reference, saved); state.backupResources!.add(saved); archive = undefined; return reference;
    } finally { archive?.fill(0); }
  });
}
/** Fixed prior-case discovery for the original owner. This is data only, never terminal evidence. */
export async function readLeaderPriorBackupCases(host:NativeSettlementHost):Promise<readonly string[]> {
 const state=readyBackupOwner(host),checkpoint=state.readback,revision=state.revision;
 const current=()=>{if(readyBackupOwner(host)!==state||state.readback!==checkpoint||state.revision!==revision)return backupFail('changed');};
 current();const result=await state.store.readRecoverySummaries();current();
 if(result.state!=='ready'||result.summaries.length<1||result.summaries.length>256)return backupFail('additional_settlement_case');
 const seen=new Set<string>(),prior:string[]=[];let selected=0;
 for(const row of result.summaries){
  if(row.backendIdentity32!==state.descriptor.backendIdentity32||seen.has(row.id))return backupFail('additional_settlement_case');
  seen.add(row.id);
  if(row.id===state.id){
    if(row.phase!=='Ready')return backupFail('original_ready_required');
    selected++;
  }else if(row.phase==='Ready')prior.push(row.id);
  else if(row.phase==='Pending')prior.push('pending:'+row.id);
  else return backupFail('additional_settlement_case');
 }
 if(selected!==1)return backupFail('additional_settlement_case');
 const access=state.original?.leader?.trade?.recoveryCatalog;
 if(!access)return backupFail('original_ready_required');
 const catalog=await recoveryStore(access,state.wallet).snapshotCiphertextsForMultiBackup();current();
 if(catalog.locators.length<seen.size||catalog.locators.length>256)return backupFail('catalog_association');
 if(catalog.locators.length>seen.size){
  const extra=new Set(catalog.locators.map(row=>row.id));
  for(const id of seen){
   const record=await state.store.readCase(id);current();
   if(record.id!==id||!extra.delete(validateSettlementDescriptor(record.descriptor).readyLocatorId))return backupFail('catalog_association');
  }
  for(const id of extra)prior.push('prepared:'+id);
 }
 prior.sort();current();return Object.freeze(prior);
}
/** Prior Pending rows have no settlement capsule. Preserve the prepared
 * checkpoint only if the authenticated locator and released child still
 * match exactly. No funding, release or settled-state proof is issued. */
export async function captureLeaderPendingBackupProof(host:NativeSettlementHost,id:string,
  continuity:Readonly<{signal:AbortSignal;assertCurrent():void}>):Promise<NativePriorCaseProof> {
  const owner=readyBackupOwner(host);
  const current=()=>{
    continuity.assertCurrent();
    if(continuity.signal.aborted||settlementOwner(host)!==owner||owner.closed)throw refused();
    owner.runtime.assertCurrent();
  };
  current();
  if(id.startsWith('prepared:')){
    const access=owner.original?.leader?.trade?.recoveryCatalog;
    if(!access)return backupFail('original_ready_required');
    const locatorId=id.slice(9);settlementHash(locatorId);
    const locator=await recoveryStore(access,owner.wallet).read(locatorId);current();
    const recovery=validateRecoveryDescriptor(locator.descriptor),original=JSON.parse(recovery.ownerDescriptorJson);
    if(locator.id!==locatorId||locator.phase!=='Ready'||locator.revision!==2||!locator.prepared
      ||locator.id!==nativeRecoveryLocatorId(locator.descriptor)||recovery.session.walletScope32!==owner.wallet32
      ||original.backendIdentity32!==owner.descriptor.backendIdentity32||nativePairFromDirection(original.direction).pair.id!==settlementPair(owner).id)
      return backupFail('pending_association');
    const proof:NativePendingCaseProof=Object.freeze({type:'native-pending-case-proof'});
    settledSourceProofs.set(proof,{state:owner,pending:true,preparedOnly:locator,current,free(){},
      facts:{protocolNamespace32:recovery.protocolNamespace32,originalChildDigest32:locator.prepared.checkpointDigest32}});
    return proof;
  }
  settlementHash(id);
  const record=await owner.store.readCase(id);current();
  if(id===owner.id||record.id!==id||record.phase!=='Pending'||record.revision!==1||record.capsule!==null)
    return backupFail('pending_association');
  const descriptor=validateSettlementDescriptor(record.descriptor);
  const recovery=validateRecoveryDescriptor(descriptor.recoveryDescriptorJson);
  const original=JSON.parse(recovery.ownerDescriptorJson);
  if(recovery.session.walletScope32!==owner.wallet32||descriptor.backendIdentity32!==owner.descriptor.backendIdentity32
    ||descriptor.backendIdentity32!==original.backendIdentity32||descriptor.session32!==recovery.session32
    ||descriptor.graphDigest32!==recovery.graphDigest32||descriptor.readyLocatorId!==nativeRecoveryLocatorId(descriptor.recoveryDescriptorJson)
    ||descriptor.reservationOperation32!==recovery.reservation.operationId||descriptor.planDigest32!==recovery.reservation.planDigest
    ||descriptor.authorityHistory32!==recovery.reservation.authorityHistory)return backupFail('pending_association');
  const proof:NativePendingCaseProof=Object.freeze({type:'native-pending-case-proof'});
  const state={id,wallet:owner.wallet,descriptor,descriptorJson:record.descriptor,revision:1,store:owner.store};
  current();
  settledSourceProofs.set(proof,{state,pending:true,current,free(){},
    facts:{protocolNamespace32:recovery.protocolNamespace32,originalChildDigest32:descriptor.sourceV5Digest32}});
  return proof;
}

export function pendingBackupDescriptor(proof:NativePriorCaseProof,wallet:UnlockedWallet):SettlementDescriptor|NativeRecoveryLocator {
  const saved=settledSourceProofs.get(proof);
  if(!saved?.pending||saved.state.wallet!==wallet)throw refused();
  saved.current();
  return saved.preparedOnly??saved.state.descriptor;
}

/** Explicit private preservation selection. Malformed supplied evidence fails inside the owning action. */
export function requestsCreatedArchiveFile():boolean {
  return (import.meta as ImportMeta & {__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__?:{createdArchivePacketSha256?:string}})
    .__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__?.createdArchivePacketSha256!==undefined;
}

type CreatedBackupFile=Awaited<ReturnType<typeof import('./settlement-created-file').prepareCreatedArchiveFile>>;

type CreatedClaimFile=ReturnType<CreatedBackupFile['claimColdReadback']>;
export interface LeaderCreatedContinuityData {readonly type:'leader-created-cold-continuity'}
const createdArchiveFiles=new WeakMap<CreatedBackupFile,NativeSettlementHost>();
const createdArchiveOrigins=new WeakMap<CreatedBackupFile,{host:NativeSettlementHost;stamp:BackupStamp;bundle:NativeSettlementCreatedArchive}>();
const createdArchiveClaims=new WeakMap<LeaderCreatedContinuityData,{host:NativeSettlementHost;stamp:BackupStamp;bundle:NativeSettlementCreatedArchive;file:CreatedClaimFile;claimed:boolean}>();
/** Private file request from the original authenticated source. The cold target verifies every field against the file. */
export function leaderCreatedRecoveryRequest(host:NativeSettlementHost,file:CreatedBackupFile) {
 const origin=createdArchiveOrigins.get(file);
 if(!origin||origin.host!==host)throw refused();
 const state=readyBackupOwner(host,origin.stamp),backendUrl=api.getBaseUrl(),apiStyle=api.getWalletApiStyle();
 if(backendUrl!=='https://api.smirk.cash/api/v1'||apiStyle!=='namespaced'||
   settlementBackendIdentity(backendUrl,apiStyle)!==state.descriptor.backendIdentity32)throw refused();
 const expected=Object.freeze({caseId:origin.bundle.selected.caseId,descriptorDigest32:origin.bundle.selected.descriptorDigest32,
   metadataDigest32:origin.stamp.metadataDigest,source:Object.freeze({...origin.stamp.source}),backendUrl,apiStyle});
 return Object.freeze({...file.challenge(),expected});
}
export function claimLeaderCreatedContinuity(host:NativeSettlementHost,file:CreatedBackupFile,codec:NativeSettlementBackupCodec,tag:string):LeaderCreatedContinuityData {
 const origin=createdArchiveOrigins.get(file);
 if(!origin||origin.host!==host||file.view().phase!=='preserved')throw refused();
 const state=readyBackupOwner(host,origin.stamp);WalletKeystore.assertNativeSettlementBackupCodec(codec,state.wallet);
 createdArchiveOrigins.delete(file);
 const verified=file.claimColdReadback(codec,tag);
 const proof:LeaderCreatedContinuityData=Object.freeze({type:'leader-created-cold-continuity'});
 createdArchiveClaims.set(proof,{...origin,file:verified,claimed:false});return proof;
}
/** The held ledger asks its actual claiming host for the exact original row to recheck. */
export function createdFundingPredecessor(proof:LeaderCreatedContinuityData,wallet:UnlockedWallet,descriptor:SettlementDescriptor) {
 const origin=createdArchiveClaims.get(proof),continuity=origin?.stamp.state.fundingContinuity;
 if(!origin||!origin.claimed||origin.file.closed||origin.file.ownerSignal.aborted||origin.stamp.state.wallet!==wallet||
   !continuity||continuity.failed||continuity.facts.createdProof!==proof||continuity.state.descriptor!==descriptor||
   origin.bundle.selected.caseId!==continuity.state.id)return backupFail('created_cold_readback');
 return origin.bundle.preserved;
}

async function withLeaderCreatedArchive<T>(host:NativeSettlementHost,codec:NativeSettlementBackupCodec,source:BackupSource,
 text:string,proofs:readonly NativePriorCaseProof[],action:'export-ready-backup'|'verify-ready-backup',
 use:(bundle:NativeSettlementCreatedArchive,state:SettlementHostState,stamp:BackupStamp)=>Promise<T>):Promise<T> {
  let ref:NativeSettlementMultiBackupRef|undefined;
  try{
    assertCreatedArchiveSelection();
    const state=readyBackupOwner(host),stamp=backupStamp(host,state,source,text);
    const started=backupAction(stamp,codec,action);
    ref=await collectLeaderSettlementMultiBackupComponents(host,proofs,true);
    const snap=leaderSettlementMultiBackupSnapshot(ref);
    if(!snap.preserved||!snap.ledgers||!snap.history)return backupFail('created_ledger');
    const bundle=validateNativeSettlementCreatedArchive({schema:5,kind:'ready-maker-preserved-created-backup',fingerprint:state.wallet.fingerprint,
      source:stamp.source,nativeMetadata:stamp.metadata,...snap});
    backupAction(stamp,codec,action,started);
    const result=await use(bundle,state,stamp);
    backupAction(stamp,codec,action,started);
    return result;
  }finally{
    if(ref)closeLeaderSettlementMultiBackupRef(ref);
    else for(const proof of new Set(proofs))if(settledSourceProofs.has(proof))closeNativeSettledSourceProof(proof);
  }
}

export async function prepareLeaderCreatedArchiveFile(host:NativeSettlementHost,codec:NativeSettlementBackupCodec,
 source:BackupSource,text:string,proofs:readonly NativePriorCaseProof[]) {
  let file:CreatedBackupFile|undefined;
  try{const prepared=await withLeaderCreatedArchive(host,codec,source,text,proofs,'export-ready-backup',async(bundle,state,stamp)=>{
    const {prepareCreatedArchiveFile}=await import('./settlement-created-file');
    const signal=state.backupSignal;
    if(!(signal instanceof AbortSignal)||signal.aborted)return backupFail('closed');
    file=await prepareCreatedArchiveFile(state.wallet,codec,bundle,signal,()=>{readyBackupOwner(host,stamp);});return file;
  });
    createdArchiveFiles.set(prepared,host);return prepared;
  }catch(error){await file?.close();throw error;}
}

export async function verifyLeaderCreatedArchiveFile(host:NativeSettlementHost,file:CreatedBackupFile,codec:NativeSettlementBackupCodec,
 source:BackupSource,text:string,proofs:readonly NativePriorCaseProof[]) {
  const result=await withLeaderCreatedArchive(host,codec,source,text,proofs,'verify-ready-backup',async(bundle,_state,stamp)=>{
    if(createdArchiveFiles.get(file)!==host)throw refused();
    createdArchiveFiles.delete(file);
    const receipt=await file.verify(codec,bundle);return {receipt,bundle,stamp};
  });
  readyBackupOwner(host,result.stamp);createdArchiveOrigins.set(file,{host,stamp:result.stamp,bundle:result.bundle});return result.receipt;
}

/** Separate V2 export: ciphertext only, never a verified backup or funding admission. */
export interface LeaderReadyMultiBackupExport { readonly type:'leader-ready-multicase-backup-export' }
const leaderMultiBackupExports=new WeakMap<LeaderReadyMultiBackupExport,{stamp:BackupStamp;bundle:NativeSettlementMultiBackupBundle;archive:Uint8Array;close():Promise<void>}>();
export function captureLeaderReadyMultiBackupExport(host:NativeSettlementHost,codec:NativeSettlementBackupCodec,
  source:BackupSource,nativeMetadataText:string,proofs:readonly NativePriorCaseProof[]):Promise<LeaderReadyMultiBackupExport> {
  if(!Array.isArray(proofs)||proofs.length>256)return Promise.reject(new NativeSettlementBackupRefusal('arguments'));
  const descriptors=Object.getOwnPropertyDescriptors(proofs);
  if(Reflect.ownKeys(proofs).length!==proofs.length+1||Array.from({length:proofs.length},(_,i)=>i).some(i=>!descriptors[i]||!Object.hasOwn(descriptors[i]!,'value')))
    return Promise.reject(new NativeSettlementBackupRefusal('arguments'));
  const owned=Array.from({length:proofs.length},(_,i)=>descriptors[i]!.value as NativePriorCaseProof);
  let state:SettlementHostState;
  try{state=readyBackupOwner(host);WalletKeystore.assertNativeSettlementBackupCodec(codec,state.wallet);registerBackupLifetime(host,state);}
  catch(error){
    const cleanup:unknown[]=[];
    for(const proof of new Set(owned))if(settledSourceProofs.has(proof)){try{closeNativeSettledSourceProof(proof);}catch(failure){cleanup.push(failure);}}
    return Promise.reject(cleanup.length?new AggregateError([error,...cleanup],'Multi-case export retirement refused'):error);
  }
  return backupJob(state,async()=>{
    let archive:Uint8Array|undefined,ref:NativeSettlementMultiBackupRef|undefined,primary:unknown,failed=false,result:LeaderReadyMultiBackupExport|undefined;
    try{
      const stamp=backupStamp(host,state,source,nativeMetadataText),started=backupAction(stamp,codec,'export-ready-backup');
      ref=await collectLeaderSettlementMultiBackupComponents(host,owned);backupAction(stamp,codec,'export-ready-backup',started);
      const snapshot=leaderSettlementMultiBackupSnapshot(ref);
      const common={fingerprint:state.wallet.fingerprint,selected:snapshot.selected,source:stamp.source,nativeMetadata:stamp.metadata,components:snapshot.components,children:snapshot.children};
      const bundle=snapshot.history?validateNativeSettlementBackupBundleV4({...common,schema:4,kind:'ready-maker-retained-history-backup',ledgers:snapshot.ledgers,history:snapshot.history})
        :snapshot.ledgers?validateNativeSettlementBackupBundleV3({...common,schema:3,kind:'ready-maker-mixed-pair-backup',ledgers:snapshot.ledgers}):validateNativeSettlementBackupBundleV2({...common,schema:2,kind:'ready-maker-multicase-backup'});
      archive=codec.sealMulti(bundle);backupAction(stamp,codec,'export-ready-backup',started);
      leaderSettlementMultiBackupSnapshot(ref);
      const reference:LeaderReadyMultiBackupExport=Object.freeze({type:'leader-ready-multicase-backup-export'});
      const saved={stamp,bundle,archive,close:async()=>discardLeaderReadyMultiBackupExport(reference)};
      leaderMultiBackupExports.set(reference,saved);state.backupResources!.add(saved);archive=undefined;result=reference;
    }catch(error){failed=true;primary=error;}
    archive?.fill(0);const cleanup:unknown[]=[];
    if(ref){try{closeLeaderSettlementMultiBackupRef(ref);}catch(error){cleanup.push(error);}}
    for(const proof of new Set(owned))if(settledSourceProofs.has(proof)){try{closeNativeSettledSourceProof(proof);}catch(error){cleanup.push(error);}}
    if(cleanup.length){
      if(result){try{discardLeaderReadyMultiBackupExport(result);}catch(error){cleanup.push(error);}}
      throw new AggregateError([...(failed?[primary]:[]),...cleanup],'Multi-case export retirement refused');
    }
    if(failed)throw primary;return result!;
  });
}
export function consumeLeaderReadyMultiBackupArchive(reference:LeaderReadyMultiBackupExport):Uint8Array {
  const saved=leaderMultiBackupExports.get(reference);if(!saved)return backupFail('export_required');
  readyBackupOwner(saved.stamp.host,saved.stamp);leaderMultiBackupExports.delete(reference);
  saved.stamp.state.backupResources?.delete(saved);return saved.archive;
}
export function discardLeaderReadyMultiBackupExport(reference:LeaderReadyMultiBackupExport):void {
  const saved=leaderMultiBackupExports.get(reference);if(!saved)return;
  leaderMultiBackupExports.delete(reference);saved.archive.fill(0);saved.stamp.state.backupResources?.delete(saved);
}

export function consumeLeaderReadyBackupArchive(reference: LeaderReadyBackupExport): Uint8Array {
  const saved = leaderBackupExports.get(reference); if (!saved || saved.claimed || !saved.archive) return backupFail('export_required');
  readyBackupOwner(saved.stamp.host, saved.stamp); saved.claimed = true; leaderBackupExports.delete(reference);
  const bytes = saved.archive; delete saved.archive; saved.stamp.state.backupResources?.delete(saved); return bytes;
}
export function discardLeaderReadyBackupExport(reference: LeaderReadyBackupExport): void {
  const saved = leaderBackupExports.get(reference); if (!saved) return;
  leaderBackupExports.delete(reference); saved.claimed = true; saved.archive?.fill(0); delete saved.archive; saved.stamp.state.backupResources?.delete(saved);
}
function backupFile(reference: LeaderReadyBackupFile, live = true): BackupFile {
  const file = leaderBackupFiles.get(reference); if (!file) return backupFail('file_required');
  if (live) { if (file.closed || file.phase === 'failed') return backupFail('closed'); readyBackupOwner(file.stamp.host, file.stamp); }
  return file;
}
/** The signal is captured with the canonical original terms, never supplied by a file action. */
function attachBackupFileOwner(file: BackupFile, signal: AbortSignal | undefined): AbortSignal {
  if (!(signal instanceof AbortSignal) || signal.aborted) return backupFail('closed');
  file.ownerSignal = signal;
  file.ownerAbort = () => { void closeBackupFile(file).catch(() => {}); };
  file.ownerAttached = true; signal.addEventListener('abort', file.ownerAbort, {once: true});
  if (signal.aborted) { file.ownerAbort(); return backupFail('closed'); }
  return AbortSignal.any([file.controller.signal, signal]);
}
export function prepareLeaderReadyBackupFile(host: NativeSettlementHost, reference: LeaderReadyBackupExport): Promise<LeaderReadyBackupFile> {
  const saved = leaderBackupExports.get(reference);
  if (!saved || saved.claimed || !saved.archive || saved.stamp.host !== host) return backupFail('export_required');
  const state = readyBackupOwner(host, saved.stamp);
  saved.claimed = true; leaderBackupExports.delete(reference); state.backupResources?.delete(saved);
  const archive = saved.archive; delete saved.archive;
  const fileRef: LeaderReadyBackupFile = Object.freeze({ type: 'leader-ready-backup-file' });
  let setup!: () => void;
  const file: BackupFile = { stamp: saved.stamp, bundle: saved.bundle, controller: new AbortController(), phase: 'ready-to-save', closed: false,
    setup: new Promise<void>(yes => { setup = yes; }), jobs: new Set(), failures: [], close: () => closeLeaderReadyBackupFile(fileRef) };
  leaderBackupFiles.set(fileRef, file); state.backupResources!.add(file);
  return backupJob(state, async () => {
    let caught = false, primary: unknown;
    try { const signal = attachBackupFileOwner(file, state.backupSignal);
      file.flow = await createReadyBackupFileFlow(archive, signal); backupFile(fileRef); }
    catch (error) { caught = true; primary = error; }
    finally { archive.fill(0); setup(); }
    if (caught) {
      try { await closeLeaderReadyBackupFile(fileRef); } catch (cleanup) { throw new AggregateError([primary, cleanup], 'Backup file preparation and retirement failed.'); }
      throw primary;
    }
    return fileRef;
  });
}
/** The same owned file flow, restricted to an actual V2 export. No funding capability is minted. */
export function prepareLeaderReadyMultiBackupFile(host:NativeSettlementHost,reference:LeaderReadyMultiBackupExport):Promise<LeaderReadyBackupFile> {
 const saved=leaderMultiBackupExports.get(reference);if(!saved||saved.stamp.host!==host)return Promise.reject(new NativeSettlementBackupRefusal('export_required'));
 const state=readyBackupOwner(host,saved.stamp);leaderMultiBackupExports.delete(reference);state.backupResources?.delete(saved);
 const archive=saved.archive,fileRef:LeaderReadyBackupFile=Object.freeze({type:'leader-ready-backup-file'});let setup!:()=>void;
 const file:BackupFile={stamp:saved.stamp,bundle:saved.bundle,controller:new AbortController(),phase:'ready-to-save',closed:false,
  setup:new Promise<void>(yes=>{setup=yes;}),jobs:new Set(),failures:[],close:()=>closeLeaderReadyBackupFile(fileRef)};
 leaderBackupFiles.set(fileRef,file);state.backupResources!.add(file);
 return backupJob(state,async()=>{
  let primary:unknown,failed=false;
  try{const signal=attachBackupFileOwner(file,state.backupSignal);file.flow=await createReadyBackupFileFlow(archive,signal);backupFile(fileRef);}
  catch(error){failed=true;primary=error;}finally{archive.fill(0);setup();}
  if(failed){try{await closeLeaderReadyBackupFile(fileRef);}catch(cleanup){throw new AggregateError([primary,cleanup],'Backup file preparation and retirement failed.');}throw primary;}
  return fileRef;
 });
}
function backupFileJob<T>(file: BackupFile, work: () => Promise<T>, gesture = false): Promise<T> {
  if (file.jobs.size) return backupFail('busy');
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const pending = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); file.jobs.add(pending);
  void pending.then(() => file.jobs.delete(pending), error => {
    file.jobs.delete(pending);
    // The gesture promise already reports a canceled picker or wrong file.
    // Retire this flow. Only independent cleanup or verification failures
    // should also poison the owner when it closes the failed file.
    if (!gesture || file.closed || error instanceof AggregateError) file.failures.push(error);
    if (!file.closed) file.phase = 'failed';
  });
  void backupJob(file.stamp.state, work).then(resolve, reject); return pending;
}
export function saveLeaderReadyBackupFile(reference: LeaderReadyBackupFile): Promise<'needs-reopen' | 'pending-verification'> {
  const file = backupFile(reference); if (file.phase !== 'ready-to-save' || !file.flow) return backupFail('busy');
  return backupFileJob(file, async () => {
    const proof = await saveReadyBackupFile(file.flow!); backupFile(reference);
    if (proof) { file.proof = proof; file.phase = 'pending-verification'; } else file.phase = 'needs-reopen'; return file.phase;
  }, true);
}
export function reopenLeaderReadyBackupFile(reference: LeaderReadyBackupFile): Promise<void> {
  const file = backupFile(reference); if (file.phase !== 'needs-reopen' || !file.flow) return backupFail('busy');
  return backupFileJob(file, async () => { const proof = await reopenReadyBackupFile(file.flow!); backupFile(reference); file.proof = proof; file.phase = 'pending-verification'; }, true);
}
export function verifyLeaderReadyBackupFile(host: NativeSettlementHost, reference: LeaderReadyBackupFile, codec: NativeSettlementBackupCodec,
  source: BackupSource, nativeMetadataText: string): Promise<LeaderReadyBackupVerifiedData> {
  const file = backupFile(reference); if (file.stamp.host !== host || file.phase !== 'pending-verification' || !file.flow || !file.proof) return backupFail('file_required');
  const state = readyBackupOwner(host, file.stamp); WalletKeystore.assertNativeSettlementBackupCodec(codec, state.wallet);
  return backupFileJob(file, async () => {
    let bytes: Uint8Array | undefined;
    try {
      const stamp = backupStamp(host, state, source, nativeMetadataText);
      if (stamp.metadataDigest !== file.stamp.metadataDigest || stamp.sourceDigest !== file.stamp.sourceDigest) return backupFail('changed');
      const started = backupAction(stamp, codec, 'verify-ready-backup');
      const proof = file.proof!; delete file.proof; file.phase = 'verifying';
      bytes = consumeReadyBackupFileReadback(file.flow!, proof);
      const bundle = codec.open(bytes); backupAction(stamp, codec, 'verify-ready-backup', started);
      if (!file.bundle || canonicalJson(bundle) !== canonicalJson(file.bundle)) return backupFail('changed');
      const fresh = await collectLeaderSettlementBackupComponents(host); backupAction(stamp, codec, 'verify-ready-backup', started);
      const snapshot = leaderSettlementBackupSnapshot(fresh);
      if (canonicalJson(snapshot.selected) !== canonicalJson(bundle.selected) || canonicalJson(snapshot.components) !== canonicalJson(bundle.components)) return backupFail('changed');
      backupAction(stamp, codec, 'verify-ready-backup', started); backupFile(reference);
      const verified: LeaderReadyBackupVerifiedData = Object.freeze({ type: 'leader-ready-backup-verified-data' });
      leaderBackupVerified.set(verified,{host,stamp,file,claimed:false,schema:1,selected:bundle.selected,components:backupComponentFacts(bundle.components),ltcEnvelopeDigest32:backupLtcEnvelopeDigest(bundle.components.ltc.ledger),acknowledgement:fundingBindings.get(state.fundingBinding!)!.acknowledgement});
      const resource: LeaderBackupResource = { close: async () => { leaderBackupVerified.delete(verified); state.backupResources?.delete(resource); } };
      state.backupResources!.add(resource); file.verifiedResource = resource; file.phase = 'verified'; return verified;
    } finally { bytes?.fill(0); }
  });
}
/** V2 file readback evidence. It is not a funding admission or a persisted terminal proof. */
export interface LeaderReadyMultiBackupVerifiedData { readonly type:'leader-ready-multicase-backup-verified-data' }
const leaderMultiBackupVerified=new WeakMap<LeaderReadyMultiBackupVerifiedData,{host:NativeSettlementHost;file:BackupFile;stamp:BackupStamp;bundle:NativeSettlementMultiBackupBundle;claimed:boolean}>();
export function verifyLeaderReadyMultiBackupFile(host:NativeSettlementHost,reference:LeaderReadyBackupFile,codec:NativeSettlementBackupCodec,
 source:BackupSource,nativeMetadataText:string,proofs:readonly NativePriorCaseProof[]):Promise<LeaderReadyMultiBackupVerifiedData> {
 if(!Array.isArray(proofs)||proofs.length>256)return Promise.reject(new NativeSettlementBackupRefusal('arguments'));
 const descriptors=Object.getOwnPropertyDescriptors(proofs);
 if(Reflect.ownKeys(proofs).length!==proofs.length+1||Array.from({length:proofs.length},(_,i)=>i).some(i=>!descriptors[i]||!Object.hasOwn(descriptors[i]!,'value')))
  return Promise.reject(new NativeSettlementBackupRefusal('arguments'));
 const owned=Array.from({length:proofs.length},(_,i)=>descriptors[i]!.value as NativePriorCaseProof);
 if(new Set(owned).size!==owned.length)return Promise.reject(new NativeSettlementBackupRefusal('arguments'));
 let file:BackupFile,state:SettlementHostState;
 try{file=backupFile(reference);if(file.stamp.host!==host||file.phase!=='pending-verification'||!file.flow||!file.proof||(!file.bundle||file.bundle.schema===1))return backupFail('file_required');
  state=readyBackupOwner(host,file.stamp);WalletKeystore.assertNativeSettlementBackupCodec(codec,state.wallet);}
 catch(error){const cleanup:unknown[]=[];for(const proof of owned)if(settledSourceProofs.has(proof))try{closeNativeSettledSourceProof(proof);}catch(failure){cleanup.push(failure);}
  return Promise.reject(cleanup.length?new AggregateError([error,...cleanup],'Multi-case verification retirement refused'):error);}
 try{return backupFileJob(file,async()=>{
  let bytes:Uint8Array|undefined,components:NativeSettlementMultiBackupRef|undefined,primary:unknown,failed=false,result:LeaderReadyMultiBackupVerifiedData|undefined;
  try{
   const stamp=backupStamp(host,state,source,nativeMetadataText);
   if(stamp.metadataDigest!==file.stamp.metadataDigest||stamp.sourceDigest!==file.stamp.sourceDigest)return backupFail('changed');
   const started=backupAction(stamp,codec,'verify-ready-backup'),fileProof=file.proof!;delete file.proof;file.phase='verifying';
   bytes=consumeReadyBackupFileReadback(file.flow!,fileProof);const bundle=codec.openMulti(bytes);backupAction(stamp,codec,'verify-ready-backup',started);
   if(!file.bundle||canonicalJson(bundle)!==canonicalJson(file.bundle))return backupFail('changed');
   components=await collectLeaderSettlementMultiBackupComponents(host,owned);backupAction(stamp,codec,'verify-ready-backup',started);
   const snapshot=leaderSettlementMultiBackupSnapshot(components);
   if(canonicalJson(snapshot.selected)!==canonicalJson(bundle.selected)||canonicalJson(snapshot.components)!==canonicalJson(bundle.components)
      ||canonicalJson(snapshot.children)!==canonicalJson(bundle.children)||!sameMultiBackupHistory(snapshot,bundle)
      ||('ledgers' in bundle&&canonicalJson(snapshot.ledgers)!==canonicalJson(bundle.ledgers)))return backupFail('changed');
   backupAction(stamp,codec,'verify-ready-backup',started);backupFile(reference);
   const verified:LeaderReadyMultiBackupVerifiedData=Object.freeze({type:'leader-ready-multicase-backup-verified-data'});
   leaderMultiBackupVerified.set(verified,{host,file,stamp,bundle,claimed:false});
   const resource:LeaderBackupResource={close:async()=>{leaderMultiBackupVerified.delete(verified);state.backupResources?.delete(resource);}};
   state.backupResources!.add(resource);file.verifiedResource=resource;file.phase='verified';result=verified;
  }catch(error){failed=true;primary=error;}
  bytes?.fill(0);const cleanup:unknown[]=[];
  if(components)try{closeLeaderSettlementMultiBackupRef(components);}catch(error){cleanup.push(error);}
  for(const proof of owned)if(settledSourceProofs.has(proof))try{closeNativeSettledSourceProof(proof);}catch(error){cleanup.push(error);}
  if(cleanup.length){if(result){leaderMultiBackupVerified.delete(result);file.phase='failed';}throw new AggregateError([...(failed?[primary]:[]),...cleanup],'Multi-case verification retirement refused');}
  if(failed)throw primary;return result!;
 });}catch(error){const cleanup:unknown[]=[];for(const proof of owned)if(settledSourceProofs.has(proof))try{closeNativeSettledSourceProof(proof);}catch(failure){cleanup.push(failure);}
  return Promise.reject(cleanup.length?new AggregateError([error,...cleanup],'Multi-case verification retirement refused'):error);}
}
/** Presentation only. Neither phase nor platform is readiness or financial authority. */
export function leaderReadyBackupFileView(reference: LeaderReadyBackupFile): Readonly<{ phase: BackupFilePhase; platform: 'browser' | 'desktop' | null }> {
  const file = backupFile(reference, false); return Object.freeze({ phase: file.phase, platform: file.flow ? readyBackupFilePlatform(file.flow) : null });
}
function closeBackupFile(file: BackupFile): Promise<void> {
  if (file.closing) return file.closing;
  let resolve!: () => void, reject!: (error: unknown) => void;
  file.closing = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); file.closed = true; file.phase = 'closed';
  const cleanup: unknown[] = [];
  try { if (file.ownerAttached && file.ownerSignal && file.ownerAbort) {file.ownerAttached = false; file.ownerSignal.removeEventListener('abort', file.ownerAbort);} } catch (error) {cleanup.push(error);}
  try { file.controller.abort(); } catch (error) { cleanup.push(error); }
  void (async () => {
    await file.setup;
    await Promise.allSettled([...file.jobs]);
    if (file.flow) try { await closeReadyBackupFileFlow(file.flow); } catch (error) { cleanup.push(error); }
    if (file.verifiedResource) try { await file.verifiedResource.close(); } catch (error) {cleanup.push(error);}
    delete file.verifiedResource; delete file.proof; delete file.bundle; file.stamp.state.backupResources?.delete(file);
    if (file.failures.length || cleanup.length) throw new AggregateError([...file.failures, ...cleanup], 'Backup file operation or retirement failed.');
  })().then(resolve, reject); return file.closing;
}

export function closeLeaderReadyBackupFile(reference: LeaderReadyBackupFile): Promise<void> {
  const file = leaderBackupFiles.get(reference); if (!file) return Promise.reject(new NativeSettlementBackupRefusal('file_required'));
  return closeBackupFile(file);
}

/** Private continuity only. No public value can qualify a source/storage release tuple. */
export interface LeaderFundingContinuity { readonly type:'leader-funding-continuity' }
interface FundingContinuityState {
  readonly host:NativeSettlementHost;readonly state:SettlementHostState;readonly verified:LeaderReadyBackupVerifiedData;
  readonly facts:VerifiedBackupFacts;readonly capability:SettlementActionCapability;readonly consent:ActionConsent;
  readonly priorProofs?:readonly NativePriorCaseProof[];priorResource?:LeaderBackupResource;
  phase:'beginning'|'watching'|'cas-started'|'cas-committed'|'readback'|'completed'|'finished'|'ready'|'consumed'|'abandoned';
  failed:boolean;grant?:SettlementActionGrant;watchComplete?:boolean;ltcComplete?:boolean;watchReceiptDigest32?:string;ltcPreflightDigest32?:string;watchCalls:number;ltcCalls:number;casCalls:number;readbacks:number;completions:number;
  successor?:VerifiedBackupFacts['components']['settlement'];acknowledgement?:NativeSettlementAcknowledgement;binding?:NativePreparedFundingBinding;
  lease?:LtcSpendLease;leaseProof?:LtcFundingLeaseContinuity;
  watchCurrent?:()=>void;capabilitiesCurrent?:()=>void;ltcPreflightCurrent?:()=>void;
}
const fundingContinuities=new WeakMap<LeaderFundingContinuity,FundingContinuityState>();
// Every future row requires explicit source, artifact and actual storage-platform release evidence.
const initialFundingReleases:readonly Readonly<({schema:1|2|4}|{schema:5;offerWireDigest32:string})&{algorithm:string;sourceDigest32:string;surface:'browser'|'desktop'}>[] = [
  {
    schema: 5,
    algorithm: 'BasicSwap/LTC-WOW/leader-settlement/v1',
    sourceDigest32: '4e89002704355187e4d71ab1c645f9f4ae03f0a6dec306a5e4688e36d97c2f05',
    surface: 'browser',
    offerWireDigest32: '216563a36fbc471fd3318427e2c1c667a58e4db59d8311db4c9a86c5612962c8',
  },
];
export interface InitialFundingReleaseRefusal {
  readonly kind:'fundless-continuity-boundary';readonly stage:'release-table';readonly continuityValidated:true;readonly bindingConsumed:true;readonly releaseGranted:false;
}
const initialFundingReleaseDenials=new WeakSet<object>();
const initialFundingReleaseRefusals=new WeakMap<object,Readonly<InitialFundingReleaseRefusal>>();
/** Diagnostic data only, from the exact final consumer denial. No error fields are inspected. */
export function projectInitialFundingReleaseRefusal(error:unknown):Readonly<InitialFundingReleaseRefusal>|undefined {
  return error&&typeof error==='object'?initialFundingReleaseRefusals.get(error):undefined;
}

function assertCreatedFundingRelease(stamp:BackupStamp,file:CreatedClaimFile):void {
 const leader=stamp.state.original?.leader,reverse=leader?.trade?.reverseOriginal;
 if(file.closed||file.ownerSignal.aborted||readyBackupFilePlatform(file.flow)!=='browser'||!leader?.parent.host||!reverse)throw refused();
 const offer=reverseLeaderOriginalOfferDigest(reverse,leader.parent.host,stamp.state.wallet);
 const history=selectedPrivateC8ReadyHistory(stamp.state.wallet.fingerprint);
 // A four-history actor can fund only the wire selected for that exact private build.
 if(history&&(!history.fundingOfferWireDigest32||!/^(?!0{64}$)[0-9a-f]{64}$/.test(history.fundingOfferWireDigest32)
   ||activePrivateBrowserCandidate()?.evidenceSha256!==history.evidenceSha256))throw refused();
 const predecessor='216563a36fbc471fd3318427e2c1c667a58e4db59d8311db4c9a86c5612962c8';
 if(!initialFundingReleases.some(row=>row.schema===5&&row.algorithm===stamp.source.algorithmId
   &&row.sourceDigest32===stamp.sourceDigest&&row.surface==='browser'&&(history
     ? row.offerWireDigest32===predecessor&&offer!==predecessor&&history.fundingOfferWireDigest32===offer
     : row.offerWireDigest32===offer)))throw refused();
}
function assertInitialFundingRelease(saved:FundingContinuityState):void {
  if(saved.facts.schema===5){
    const origin=saved.facts.createdProof&&createdArchiveClaims.get(saved.facts.createdProof);
    if(!origin||origin.file!==saved.facts.file||origin.host!==saved.host)throw refused();
    assertCreatedFundingRelease(origin.stamp,origin.file);
  }
  const qualified=syntheticLeaderHosts.get(saved.facts.host);
  if(qualified){
    if(qualified.continuity&&qualified.continuity!==saved)throw refused();
    const configuration=qualified.continuity
      ?WalletKeystore.assertSyntheticLeaderFunding(qualified.creation,saved.state.wallet,saved.facts.host)
      :WalletKeystore.consumeSyntheticLeaderFunding(qualified.creation,saved.state.wallet,saved.facts.host);
    const source=saved.facts.stamp.source;
    if(source.nativeInputsDigest32!==configuration.nativeSourceDigest32||source.productWasmDigest32!==configuration.productWasmDigest32
      ||source.productGlueDigest32!==configuration.productGlueDigest32||source.walletWasmDigest32!==configuration.walletWasmDigest32
      ||api.getBaseUrl()!==configuration.origin+'/api/v1'||api.getWalletApiStyle()!=='namespaced'
      ||saved.state.relayUrls.length!==1||saved.state.relayUrls[0]!==configuration.origin.replace('http:','ws:')+'/relay'
      ||!saved.state.original)throw refused();
    qualified.continuity=saved;return;
  }

  const reverse=saved.state.original?.leader?.trade?.reverseOriginal;
  if(reverse){if(firstNativeLeaderHosts.has(saved.state))throw refused();assertReverseInitialRelease(saved,reverse);return;}
  const ordinary=saved.state.original?ordinaryLeaderWitnesses.get(saved.state.original):undefined;
  if(ordinary){if(firstNativeLeaderHosts.has(saved.state))throw refused();assertOrdinaryInitialRelease(saved,ordinary);return;}
  const real=firstNativeLeaderHosts.get(saved.state);
  if(real){
    const original=saved.state.original;
    const policy=WalletKeystore.assertFirstNativeLeaderHost(real.enrollment,saved.state.wallet,real.parent,saved.state);
    if(policy!==real.policy||!original?.createdPlan
      ||firstNativeLeaderOriginals.get(original.leader!.parent)!==real||canonicalJson(saved.facts.stamp.source)!==canonicalJson(real.source)
      ||api.getBaseUrl()!==policy.backend.url||api.getWalletApiStyle()!==policy.backend.dialect
      ||saved.state.descriptor.backendIdentity32!==policy.backend.identity32)throw refused();
    assertFirstNativeLeaderPlan(policy,original.createdPlan);
    if(real.continuity){if(real.continuity!==saved)throw refused();WalletKeystore.assertFirstNativeLeaderFunding(real.enrollment,saved.state.wallet,real.parent,saved.state,saved);}
    else{WalletKeystore.consumeFirstNativeLeaderFunding(real.enrollment,saved.state.wallet,real.parent,saved.state,saved);real.continuity=saved;}
  }
  const surface=saved.facts.file.flow?readyBackupFilePlatform(saved.facts.file.flow):null;
  if(!initialFundingReleases.some(row=>row.schema===saved.facts.schema&&row.algorithm===saved.facts.stamp.source.algorithmId
    &&row.sourceDigest32===saved.facts.stamp.sourceDigest&&row.surface===surface)){const error=refused();initialFundingReleaseDenials.add(error);throw error;}
  if(!real||surface!==(real.policy.surface==='native-desktop-macos'?'desktop':'browser'))throw refused();
}
function fundingContinuityOwner(saved:FundingContinuityState,action=false):void {
  const {state,facts}=saved,original=state.original,terms=original?.leader?.trade;
  if(saved.failed||saved.phase==='abandoned'||(facts.schema!==1&&facts.schema!==2&&facts.schema!==3&&facts.schema!==4&&facts.schema!==5)||(facts.schema!==1&&(!facts.multiBundle||!saved.priorProofs))
    ||state.fundingContinuity!==saved||leaderBackupVerified.get(saved.verified)!==facts
    ||facts.file.closed||('controller' in facts.file?(facts.file.phase!=='verified'||facts.file.controller.signal.aborted):facts.schema!==5)||facts.file.ownerSignal?.aborted||!facts.claimed
    ||!original||!terms?.assertFundingAction||terms.wallet!==state.wallet||facts.stamp.state!==state
    ||!original.readbackDigest||!original.committedDigest||bytesToHex(original.readbackDigest)!==facts.stamp.originalV6
    ||bytesToHex(original.committedDigest)!==facts.stamp.originalV6||state.descriptorJson!==facts.selected.descriptorJson)throw refused();
  settlementOwnerFromState(state);state.backupOwner?.();checkSettlementConsent(saved.consent);
  for(const proof of saved.priorProofs??[]){const source=settledSourceProofs.get(proof);if(!source||source.state.wallet!==state.wallet)throw refused();source.current();}
  if(action){const now=terms.assertFundingAction(facts.stamp.metadata.capsuleDigest32);
    if(!Number.isSafeInteger(now)||now<0||BigInt(now)>=BigInt(facts.stamp.metadata.fundingValidUntil))throw refused();}
  if(state.fundingContinuity!==saved||facts.file.closed||facts.file.ownerSignal?.aborted)throw refused();
}
function fundingContinuity(reference:LeaderFundingContinuity):FundingContinuityState {
  const saved=reference&&typeof reference==='object'?fundingContinuities.get(reference):undefined;if(!saved)throw refused();fundingContinuityOwner(saved);return saved;
}
function assertFundingInventoryOwner(state:SettlementHostState,proof:LtcFundingLeaseContinuity):void {
  const saved=state.fundingContinuity;if(!saved||saved.leaseProof!==proof||!saved.lease)throw refused();
  fundingContinuityOwner(saved,true);assertLtcFundingLeaseContinuity(proof,saved.lease);
}
/** Claims the genuine verified file before its first await. A failed path cannot rearm it. */
export function beginLeaderFundingWatch(host:NativeSettlementHost,verified:LeaderReadyBackupVerifiedData,capability:SettlementActionCapability):Promise<LeaderFundingContinuity> {
  const facts=verified&&typeof verified==='object'?leaderBackupVerified.get(verified):undefined;
  if(!facts||facts.host!==host||facts.claimed||facts.file.closed||facts.file.ownerSignal?.aborted)throw refused();facts.claimed=true;
  const state=readyBackupOwner(host,facts.stamp),consent=capability&&typeof capability==='object'?actionConsents.get(capability):undefined;
  if(state.fundingContinuity||!consent||consent.state!==state||consent.action!=='register-wow-watch')throw refused();
  const reference:LeaderFundingContinuity=Object.freeze({type:'leader-funding-continuity'});
  const saved:FundingContinuityState={host,state,verified,facts,capability,consent,phase:'beginning',failed:false,watchCalls:0,ltcCalls:0,casCalls:0,readbacks:0,completions:0};
  fundingContinuities.set(reference,saved);state.fundingContinuity=saved;
  return backupJob(state,async()=>{
    try{fundingContinuityOwner(saved,true);
      const components=await collectLeaderSettlementBackupComponents(host);fundingContinuityOwner(saved,true);
      const snapshot=leaderSettlementBackupSnapshot(components);
      if(canonicalJson(snapshot.selected)!==canonicalJson(facts.selected)||canonicalJson(backupComponentFacts(snapshot.components))!==canonicalJson(facts.components))throw refused();
      saved.phase='watching';fundingContinuityOwner(saved,true);return reference;
    }catch(error){saved.failed=true;if(state.fundingContinuity===saved)delete state.fundingContinuity;throw error;}
  });
}
/** V2 is claimed only with newly observed live proofs after the saved-file interaction. */
export function beginLeaderMultiFundingWatch(host:NativeSettlementHost,verified:LeaderReadyMultiBackupVerifiedData,
 capability:SettlementActionCapability,proofs:readonly NativePriorCaseProof[]):Promise<LeaderFundingContinuity> {
 return beginMultiFundingWatch(host,verified,capability,proofs,false);
}
export function beginLeaderCreatedFundingWatch(host:NativeSettlementHost,verified:LeaderCreatedContinuityData,
 capability:SettlementActionCapability,proofs:readonly NativePriorCaseProof[]):Promise<LeaderFundingContinuity> {
 return beginMultiFundingWatch(host,verified,capability,proofs,true);
}
function beginMultiFundingWatch(host:NativeSettlementHost,verified:LeaderReadyMultiBackupVerifiedData|LeaderCreatedContinuityData,
 capability:SettlementActionCapability,proofs:readonly NativePriorCaseProof[],created:boolean):Promise<LeaderFundingContinuity>{
 if(!Array.isArray(proofs)||proofs.length>256)return Promise.reject(new NativeSettlementBackupRefusal('arguments'));
 const descriptors=Object.getOwnPropertyDescriptors(proofs);
 if(Reflect.ownKeys(proofs).length!==proofs.length+1||Array.from({length:proofs.length},(_,i)=>i).some(i=>!descriptors[i]||!Object.hasOwn(descriptors[i]!,'value')))
  return Promise.reject(new NativeSettlementBackupRefusal('arguments'));
 const owned=Object.freeze(Array.from({length:proofs.length},(_,i)=>descriptors[i]!.value as NativePriorCaseProof));
 if(new Set(owned).size!==owned.length)return Promise.reject(new NativeSettlementBackupRefusal('arguments'));
 let saved:FundingContinuityState|undefined,reference:LeaderFundingContinuity|undefined;
 try{
  const createdClaim=created?createdArchiveClaims.get(verified as LeaderCreatedContinuityData):undefined;
  const multi=created?createdClaim:leaderMultiBackupVerified.get(verified as LeaderReadyMultiBackupVerifiedData);
  if(!multi||multi.host!==host||multi.claimed||multi.file.closed||('phase'in multi.file&&multi.file.phase!=='verified')||multi.file.ownerSignal?.aborted)throw refused();
  if(createdClaim)assertCreatedFundingRelease(createdClaim.stamp,createdClaim.file);
  const state=readyBackupOwner(host,multi.stamp),consent=capability&&typeof capability==='object'?actionConsents.get(capability):undefined;
  if(state.fundingContinuity||!consent||consent.state!==state||consent.action!=='register-wow-watch'||!state.fundingBinding)throw refused();
  multi.claimed=true;const internal:LeaderReadyBackupVerifiedData=Object.freeze({type:'leader-ready-backup-verified-data'});
  const facts:VerifiedBackupFacts={host,stamp:multi.stamp,file:multi.file,claimed:true,schema:multi.bundle.schema,multiBundle:multi.bundle,...(createdClaim?{createdProof:verified as LeaderCreatedContinuityData}:{}),selected:multi.bundle.selected,
   components:backupComponentFacts(multi.bundle.components),ltcEnvelopeDigest32:backupLtcEnvelopeDigest(multi.bundle.components.ltc.ledger),
   acknowledgement:fundingBindings.get(state.fundingBinding)!.acknowledgement};
  leaderBackupVerified.set(internal,facts);reference=Object.freeze({type:'leader-funding-continuity'});
  saved={host,state,verified:internal,facts,capability,consent,priorProofs:owned,phase:'beginning',failed:false,watchCalls:0,ltcCalls:0,casCalls:0,readbacks:0,completions:0};
  fundingContinuities.set(reference,saved);state.fundingContinuity=saved;
  const proofOwner=saved;const resource:LeaderBackupResource={close:async()=>retireMultiFundingProofs(proofOwner)};
  saved.priorResource=resource;state.backupResources!.add(resource);
 }catch(error){const cleanup:unknown[]=[];
  if(saved){saved.failed=true;if(saved.state.fundingContinuity===saved)delete saved.state.fundingContinuity;
   try{retireMultiFundingProofs(saved);}catch(failure){cleanup.push(failure);}}
  for(const proof of owned)if(settledSourceProofs.has(proof))try{closeNativeSettledSourceProof(proof);}catch(failure){cleanup.push(failure);}
  return Promise.reject(cleanup.length?new AggregateError([error,...cleanup],'Multi-case funding proof retirement refused'):error);}
 const value=saved!,ref=reference!;
 return backupJob(value.state,async()=>{
  let inventory:LtcBackupSnapshotSession|undefined,primary:unknown,failed=false;
  try{
   fundingContinuityOwner(value,true);inventory=await WalletKeystore.utxoSpendGateFor(value.state.wallet,settlementPair(value.state).utxoAsset).openBackupSnapshot(value.state.wallet);
   const original=hexToBytes(value.facts.stamp.originalV6),checkpoint=value.state.readback!;
   const first=await collectLeaderMultiBackupPass(host,value.state,checkpoint,original,inventory,owned,value.facts.schema===5);fundingContinuityOwner(value,true);
   const second=await collectLeaderMultiBackupPass(host,value.state,checkpoint,original,inventory,owned,value.facts.schema===5);fundingContinuityOwner(value,true);
   const bundle=value.facts.multiBundle!;
   if(canonicalJson(first)!==canonicalJson(second)||canonicalJson(first.components)!==canonicalJson(bundle.components)||canonicalJson(first.children)!==canonicalJson(bundle.children)||('ledgers' in bundle&&canonicalJson(first.ledgers)!==canonicalJson(bundle.ledgers))||!sameMultiBackupHistory(first,bundle))throw refused();
   value.phase='watching';fundingContinuityOwner(value,true);
  }catch(error){failed=true;primary=error;}
  const cleanup:unknown[]=[];try{await inventory?.close();}catch(error){cleanup.push(error);}
  if(failed||cleanup.length){value.failed=true;if(value.state.fundingContinuity===value)delete value.state.fundingContinuity;
   try{retireMultiFundingProofs(value);}catch(error){cleanup.push(error);}}
  if(cleanup.length)throw new AggregateError([...(failed?[primary]:[]),...cleanup],'Multi-case funding admission retirement refused');
  if(failed)throw primary;return ref;
 });
}
function claimFundingWatch(state:SettlementHostState,capability:SettlementActionCapability,consent:ActionConsent,grant:SettlementActionGrant):void {
  const saved=state.fundingContinuity;if(!saved)return;
  try{fundingContinuityOwner(saved);
    if(saved.phase!=='watching'||saved.capability!==capability||saved.consent!==consent||saved.grant||consent.action!=='register-wow-watch')throw refused();saved.grant=grant;
  }catch(error){saved.failed=true;throw error;}
}
function fundingWatchCall(state:SettlementHostState,grant:SettlementActionGrant,kind:'watch'|'ltc'):void {
  const saved=state.fundingContinuity;if(!saved)return;
  try{fundingContinuityOwner(saved);
    if(saved.phase!=='watching'||saved.grant!==grant)throw refused();
    if(kind==='watch'){if(saved.watchCalls++!==0)throw refused();}
    else if(saved.watchCalls!==1||!saved.watchComplete||saved.ltcCalls++!==0)throw refused();
  }catch(error){saved.failed=true;throw error;}
}
function completeFundingWatchCall(state:SettlementHostState,grant:SettlementActionGrant,kind:'watch'|'ltc'):void {
  const saved=state.fundingContinuity;if(!saved)return;
  try{fundingContinuityOwner(saved);if(saved.phase!=='watching'||saved.grant!==grant)throw refused();
    if(kind==='watch'){
      if(saved.watchComplete||saved.watchCalls!==1||!state.watchCurrent||!state.capabilitiesCurrent||!state.watchReceiptDigest32)throw refused();
      saved.watchComplete=true;saved.watchCurrent=state.watchCurrent;saved.capabilitiesCurrent=state.capabilitiesCurrent;saved.watchReceiptDigest32=state.watchReceiptDigest32;
    }else{
      if(saved.ltcComplete||!saved.watchComplete||saved.ltcCalls!==1||!state.ltcPreflightCurrent||!state.ltcPreflightDigest32)throw refused();
      saved.ltcComplete=true;saved.ltcPreflightCurrent=state.ltcPreflightCurrent;saved.ltcPreflightDigest32=state.ltcPreflightDigest32;
    }
  }catch(error){saved.failed=true;throw error;}
}
async function beginFundingWatchCas(state:SettlementHostState,expected:number,next:number,digest32:string|null):Promise<FundingContinuityState|undefined> {
  const saved=state.fundingContinuity;if(!saved)return;
  try{fundingContinuityOwner(saved);
    if(saved.phase!=='watching'||!saved.grant||!saved.watchComplete||!saved.ltcComplete||saved.watchCalls!==1||saved.ltcCalls!==1||saved.casCalls++!==0
      ||expected!==saved.facts.stamp.revision||next!==expected+1||digest32!==saved.facts.stamp.checkpoint)throw refused();
    saved.phase='cas-started';const rows=await (saved.facts.schema!==1?state.store.snapshotCiphertextsForMultiBackup():state.store.snapshotCiphertextsForBackup());fundingContinuityOwner(saved);
    if(canonicalJson(settlementComponentFacts(rows))!==canonicalJson(saved.facts.components.settlement))throw refused();
    return saved;
  }catch(error){saved.failed=true;throw error;}
}
function settlementComponentFacts(rows:Awaited<ReturnType<SettlementStore['snapshotCiphertextsForBackup']>>) {
  const envelope=(value:Parameters<typeof serializeBackupEnvelope>[0])=>{
    const {ciphertextHex,...header}=serializeBackupEnvelope(value);return Object.freeze({...header,bytes:ciphertextHex.length/2,ciphertextDigest32:bytesToHex(sha256(hexToBytes(ciphertextHex)))});
  };
  return Object.freeze({namespace32:rows.anchor.namespace,anchor:envelope(rows.anchor),index:envelope(rows.index),cases:Object.freeze(rows.cases.map(envelope))});
}
async function finishFundingWatchCas(saved:FundingContinuityState,next:number):Promise<void> {
  try{fundingContinuityOwner(saved);
    const rows=await (saved.facts.schema!==1?saved.state.store.snapshotCiphertextsForMultiBackup():saved.state.store.snapshotCiphertextsForBackup());fundingContinuityOwner(saved);const actual=settlementComponentFacts(rows),prior=saved.facts.components.settlement;
    const selected=actual.cases.filter(row=>row.id===saved.state.id),oldSelected=prior.cases.filter(row=>row.id===saved.state.id);
    const unchanged=(rows:typeof actual.cases)=>rows.filter(row=>row.id!==saved.state.id);
    if(saved.phase!=='cas-started'||actual.namespace32!==prior.namespace32||canonicalJson(actual.anchor)!==canonicalJson(prior.anchor)
      ||actual.index.revision!==prior.index.revision+1||actual.index.genesis!==prior.index.genesis||actual.index.namespace!==prior.index.namespace
      ||actual.index.schema!==prior.index.schema||actual.index.id!==prior.index.id||actual.index.kind!==prior.index.kind
      ||(saved.facts.schema===1&&(actual.cases.length!==1||prior.cases.length!==1))
      ||selected.length!==1||oldSelected.length!==1||actual.cases.length!==prior.cases.length||selected[0]!.revision!==next
      ||selected[0]!.schema!==oldSelected[0]!.schema||selected[0]!.kind!==oldSelected[0]!.kind
      ||selected[0]!.namespace!==oldSelected[0]!.namespace||selected[0]!.genesis!==oldSelected[0]!.genesis
      ||canonicalJson(unchanged(actual.cases))!==canonicalJson(unchanged(prior.cases)))throw refused();
    saved.successor=actual;saved.phase='cas-committed';
  }catch(error){saved.failed=true;throw error;}
}
/** Runs only after the same native Watch returned, retaining an observed successor beside the file stamp. */
export function finishLeaderFundingWatch(reference:LeaderFundingContinuity,text:string):Promise<void> {
  const saved=fundingContinuity(reference);
  return backupJob(saved.state,async()=>{
    try{fundingContinuityOwner(saved,true);const {state,facts}=saved;
      if(saved.phase!=='completed'||!saved.watchComplete||!saved.ltcComplete||saved.watchCalls!==1||saved.ltcCalls!==1||saved.casCalls!==1||saved.readbacks!==1||saved.completions!==1
        ||!saved.successor||!saved.binding||state.fundingBinding!==saved.binding||!saved.acknowledgement||!state.watchCurrent||!state.capabilitiesCurrent||!state.ltcPreflightCurrent
        ||state.watchReceiptDigest32!==saved.watchReceiptDigest32||state.ltcPreflightDigest32!==saved.ltcPreflightDigest32
        ||state.watchCurrent!==saved.watchCurrent||state.capabilitiesCurrent!==saved.capabilitiesCurrent||state.ltcPreflightCurrent!==saved.ltcPreflightCurrent)throw refused();
      const metadata=readyBackupNativeMetadata(text),expected={...facts.stamp.metadata,checkpointDigest32:state.readback,checkpointRevision:String(state.revision)};
      if(canonicalJson(metadata)!==canonicalJson(expected))throw refused();
      assertReadyBackupMetadataBinding(metadata,state.descriptor,state.readback!,state.revision!,saved.acknowledgement);
      const expectedAck={...facts.acknowledgement,checkpointDigest32:state.readback,checkpointRevision:String(state.revision),watchReceiptDigest32:state.watchReceiptDigest32,ltcPreflightDigest32:state.ltcPreflightDigest32};
      if(canonicalJson(saved.acknowledgement)!==canonicalJson(expectedAck))throw refused();
      saved.watchCurrent=state.watchCurrent;saved.capabilitiesCurrent=state.capabilitiesCurrent;saved.ltcPreflightCurrent=state.ltcPreflightCurrent;
      saved.phase='finished';fundingContinuityOwner(saved,true);
    }catch(error){saved.failed=true;throw error;}
  });
}
export function bindLeaderFundingLease(reference:LeaderFundingContinuity,lease:LtcSpendLease):Promise<void> {
  const saved=fundingContinuity(reference);
  return backupJob(saved.state,async()=>{
    try{fundingContinuityOwner(saved,true);if(saved.phase!=='finished'||saved.lease||saved.leaseProof||!saved.successor)throw refused();
      saved.lease=lease;saved.leaseProof=saved.facts.schema!==1
        ?claimLtcMultiFundingLeaseContinuity(lease,saved.state.wallet,saved.facts.ltcEnvelopeDigest32,saved.state.descriptor,proofsForAsset(saved.priorProofs??[],saved.state.wallet,settlementPair(saved.state).utxoAsset),saved.facts.createdProof)
        :claimLtcFundingLeaseContinuity(lease,saved.state.wallet,saved.facts.ltcEnvelopeDigest32,saved.state.descriptor);
      const originalV6=hexToBytes(saved.facts.stamp.originalV6),checkpoint=saved.state.readback!;
      if(saved.facts.schema!==1){
        if(!saved.priorProofs||!saved.facts.multiBundle)throw refused();
        const first=await collectLeaderMultiBackupPass(saved.host,saved.state,checkpoint,originalV6,{funding:saved.leaseProof},saved.priorProofs,saved.facts.schema===5);fundingContinuityOwner(saved,true);
        const second=await collectLeaderMultiBackupPass(saved.host,saved.state,checkpoint,originalV6,{funding:saved.leaseProof},saved.priorProofs,saved.facts.schema===5);fundingContinuityOwner(saved,true);
        const facts=backupComponentFacts(first.components),expected={...saved.facts.components,ltc:{...saved.facts.components.ltc,ledger:facts.ltc.ledger},settlement:saved.successor};
        if(canonicalJson(first)!==canonicalJson(second)||canonicalJson(facts)!==canonicalJson(expected)
          ||canonicalJson(first.children)!==canonicalJson(saved.facts.multiBundle.children)
          ||('ledgers' in saved.facts.multiBundle&&canonicalJson(first.ledgers?.filter(row=>row.asset!==settlementPair(saved.state).utxoAsset))!==canonicalJson(saved.facts.multiBundle.ledgers.filter(row=>row.asset!==settlementPair(saved.state).utxoAsset)))||!sameMultiBackupHistory(first,saved.facts.multiBundle))throw refused();
      }else{
        const first=backupComponentFacts(await collectLeaderBackupPass(saved.host,saved.state,checkpoint,originalV6,{funding:saved.leaseProof}));fundingContinuityOwner(saved,true);
        const second=backupComponentFacts(await collectLeaderBackupPass(saved.host,saved.state,checkpoint,originalV6,{funding:saved.leaseProof}));fundingContinuityOwner(saved,true);
        const expected={...saved.facts.components,ltc:{...saved.facts.components.ltc,ledger:first.ltc.ledger},settlement:saved.successor};
        if(canonicalJson(first)!==canonicalJson(second)||canonicalJson(first)!==canonicalJson(expected))throw refused();
      }
      assertLtcFundingLeaseContinuity(saved.leaseProof,lease);saved.phase='ready';fundingContinuityOwner(saved,true);
    }catch(error){saved.failed=true;throw error;}
  });
}
function retireMultiFundingProofs(saved:FundingContinuityState):void {
 if(saved.facts.schema===1)return;
 const resource=saved.priorResource;delete saved.priorResource;if(resource)saved.state.backupResources?.delete(resource);
 leaderBackupVerified.delete(saved.verified);const errors:unknown[]=[];
 for(const proof of saved.priorProofs??[])if(settledSourceProofs.has(proof))try{closeNativeSettledSourceProof(proof);}catch(error){errors.push(error);}
 if(errors.length)throw new AggregateError(errors,'Multi-case funding proof retirement refused');
}
export function abandonLeaderFundingContinuity(reference:LeaderFundingContinuity):void {
  const saved=reference&&typeof reference==='object'?fundingContinuities.get(reference):undefined;if(!saved)return;
  saved.failed=true;saved.phase='abandoned';if(saved.state.fundingContinuity===saved)delete saved.state.fundingContinuity;
  retireMultiFundingProofs(saved);
}


/** Fixed lexical original-controller port, never public options or restored funding authority. */
export type FollowerEconomicAction = 'observe-deposit'|'prepare-claim'|'prepare-swipe'|'prepare-sweep'|'sign-sweep'|'dispatch-claim'|'dispatch-swipe'|'dispatch-wow-sweep'|'prepare-refund'|'dispatch-refund'|'retry-claim'|'retry-swipe'|'retry-wow-sweep'|'retry-refund';
export interface FollowerFundingActionScope {
  readonly signal: AbortSignal; readonly deadline: number; readonly monotonicDeadline: number;
  readonly kind: 'prepare-recovery' | 'fund-wow' | 'broadcast-wow' | 'export-recovery-backup' | 'verify-recovery-backup' | 'observe-claim-credit' | FollowerEconomicAction;
  assertCurrent(): void;
}
export interface FollowerRecoveryNative {
  previewAction?(action:string, frame?:Uint8Array):string;
  ltcRequest?():string;
  observeClaimCredit?(raw:string):string;
  observeDeposit?(capability:unknown):Promise<string>;
  prepareClaim?(capability:unknown,frame:Uint8Array):Promise<string>;
  prepareSwipe?(capability:unknown):Promise<string>;
  prepareRefund?(capability:unknown):Promise<string>;
  prepareSweep?(capability:unknown):Promise<string>;
  signSweep?(capability:unknown):Promise<string>;
  dispatchPreparedRecovery?(capability:unknown,kind:string):Promise<string>;
  close(): Promise<unknown>;
  free(): void;
  metadata(): string;
  authenticateArchive(locatorJson: string, checkpoint: Uint8Array): Promise<string>;
  archive(): Readonly<{ schema: 1; locatorJson: string; checkpoint: Uint8Array; metadataJson: string }> | Promise<Readonly<{ schema: 1; locatorJson: string; checkpoint: Uint8Array; metadataJson: string }>>;
  fundingLtcRequest(): string;
  recheckFunding(rawLtc: string): Promise<unknown>;
  fundingCurrent(): unknown;
  fundingMetadata(): string;
  reserveOnce(reservationJson: string): Promise<unknown>;
  signedDepositOnce(depositJson: string): Promise<unknown>;
}
export interface FollowerRecoveryIssuedNative {
  free():void;
  locator(): string;
  create(host: ProtocolBridgeHost): Promise<FollowerRecoveryNative>;
}
export interface FollowerOriginalNative {
  recoveryPreparation(policyJson: string): string;
  recoveryLtcRequest(): string;
  recoveryWatchRequest(policyJson: string): Promise<string>;
  issueRecovery(capability: unknown, policyJson: string, ackJson: string, rawLtc: string): Promise<FollowerRecoveryIssuedNative>;
}
export interface CreatedFollowerTerms {
  readonly reverseOriginal?:ReverseFollowerOriginalBinding;
  readonly surface:OrdinaryFollowerSurface;
  readonly wallet: UnlockedWallet;
  readonly walletScope32: string;
  readonly gate: import('../../payments/wow-spend-ledger').WalletWowSpendGate;
  readonly source: NativeFollowerBackupSource;
  readonly native: FollowerOriginalNative;
  readonly transport: SettlementTransportScope;
  readonly policyJson: string;
  readonly negotiatedFeeRateCeiling: string; readonly maxFee: string; readonly feeMask: string;
  assertOwner(): void;
  action(): FollowerFundingActionScope;
  claimRecoveryAction(inputDigest32: string): unknown;
  captureBackupCodec(): Promise<NativeFollowerBackupCodec>;
}
interface FollowerEconomicRecoveryState {
  readonly original: State; readonly host: ProtocolBridgeHost; readonly native: FollowerRecoveryNative;
  readonly base: NativeFollowerRecoveryMetadata; signed?: string; busy: boolean;
}
interface FollowerRecoveryState extends FollowerEconomicRecoveryState {
  readonly preparation: Readonly<{ digest: string; address: string; amount: string; origin: number }>;
  readonly resources: Set<FollowerBackupFileState>;
  readonly purpose: Omit<WowFollowerPurpose, 'queryDigest32'>;
  row?: Readonly<WowOwnedOperationView>;
  reserved?: string; archive?: string; attempt?: string;
}
interface FollowerPreparation {
  readonly action: FollowerFundingActionScope;
  readonly policy: string;
  readonly request: Readonly<{ digest: string; address: string; amount: string; origin: number }>;
  acknowledged?: string;
}
const followerPreparations = new WeakMap<State, FollowerPreparation>();
const followerTermPins = new WeakMap<CreatedFollowerTerms, () => void>();
const followerActionPins = new WeakMap<FollowerFundingActionScope, { readonly scope: Readonly<FollowerFundingActionScope>; failed: boolean; wall: number; mono: number }>();
function retainFollowerTerms(input: CreatedFollowerTerms): CreatedFollowerTerms {
  for (const rate of [input.negotiatedFeeRateCeiling,input.maxFee,input.feeMask])
    if (!/^[1-9][0-9]{0,19}$/.test(rate) || BigInt(rate) > MAX_U64) throw refused();
  if (input.transport.client !== api || input.transport.signal.aborted || input.policyJson.length > 16384) throw refused();
  nativeFollowerBackupSourceFacts(input.source);
  const pair=nativePairFromAlgorithm(input.source.algorithmId,'follower-recovery');
  if((input.transport.pair??LEGACY_NATIVE_CHAIN_PAIR).id!==pair.id||input.gate.asset!==pair.privacyAsset)throw refused();
  if(!followerOriginVerifier)throw refused();followerOriginVerifier.owner(input.native);
  if (input.walletScope32 !== bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'), hexToBytes(input.wallet.fingerprint), new Uint8Array([1]))))) throw refused();
  const value = Object.freeze({ ...input, source: Object.freeze({ ...input.source }) });
  const nativeMethods = [value.native.recoveryPreparation,value.native.recoveryLtcRequest,value.native.recoveryWatchRequest,value.native.issueRecovery];
  const client = value.transport.client, generation = client.getBackendGeneration(), url = client.getBaseUrl(), dialect = client.getWalletApiStyle();
  const request = client.request;
  followerTermPins.set(value, () => {
    if (client !== api || client.getBackendGeneration() !== generation || client.getBaseUrl() !== url || client.getWalletApiStyle() !== dialect
      || client.request !== request || nativeMethods.some((fn,index) => fn !== [value.native.recoveryPreparation,value.native.recoveryLtcRequest,value.native.recoveryWatchRequest,value.native.issueRecovery][index])) throw refused();
    if((value.transport.pair??LEGACY_NATIVE_CHAIN_PAIR).id!==pair.id)throw refused();
    value.transport.assertCurrent();
  }); return value;
}

type FollowerOriginVerifier=Readonly<{consume(origin:unknown,actor:unknown,parent:unknown):string;retire(origin:unknown):void;owner(actor:unknown):void;issued(issued:unknown):void;recovery(recovery:unknown):void}>;
let followerOriginVerifier:FollowerOriginVerifier|undefined;
/** Initialize only the fixed product module; no caller can supply a verifier. */
export async function prepareNativeFollowerOriginVerifier():Promise<void>{
  const product=await import('@smirk/internal/protocol-owner-wasm');await product.default();
  if(typeof product.consumeFollowerFundingOrigin!=='function'||typeof product.retireFollowerFundingOrigin!=='function'||typeof product.assertNativeFollowerOriginal!=='function'||typeof product.assertNativeFollowerIssued!=='function'||typeof product.assertNativeFollowerRecovery!=='function')throw refused();
  followerOriginVerifier??=Object.freeze({consume:product.consumeFollowerFundingOrigin,retire:product.retireFollowerFundingOrigin,owner:product.assertNativeFollowerOriginal,issued:product.assertNativeFollowerIssued,recovery:product.assertNativeFollowerRecovery});
}
/** The owning callback always retires its native one-use wrapper, including refusal. */
export function retireNativeFollowerFundingOrigin(origin:unknown):void{
  if(origin===undefined)return;if(!followerOriginVerifier)throw refused();followerOriginVerifier.retire(origin);
}
type OrdinaryFollowerWitness=Readonly<{initial:Readonly<OrdinaryFollowerAdmission>;historical:Readonly<OrdinaryFollowerSupport>;wallet:UnlockedWallet;source:NativeFollowerBackupSource}>;
const ordinaryFollowerWitnesses=new WeakMap<State,OrdinaryFollowerWitness>();
function followerRuntime(policy:OrdinaryFollowerSupport,wallet:UnlockedWallet):void{
  if(policy.surface==='desktop'){WalletKeystore.assertOrdinaryFollowerDesktopContext(wallet,policy);return;}
  const browser=(globalThis as typeof globalThis&{chrome?:{runtime?:{id?:string;getManifest?():{manifest_version?:number}}}}).chrome?.runtime;
  if(typeof location==='undefined'||!extensionPageOk(policy.extensionId,browser)||browser.getManifest?.().manifest_version!==3||typeof window==='undefined'||window.top!==window)throw refused();
}
function followerProductSource(pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR):NativeFollowerBackupSource{
  const tuple=nativeProductTuple();
  const wallet=walletWasmArtifactDigest();if(wallet.state!=='ready')throw refused();
  return Object.freeze({...tuple,walletWasmDigest32:wallet.digest32,algorithmId:nativePairAlgorithm(pair,'follower-recovery')}) as unknown as NativeFollowerBackupSource;
}
/** Binds campaign enrollment to the same genuine product identity as the follower bridge. */
export function assertForwardFollowerCampaignProduct(policy:Readonly<ForwardFollowerCampaign>):void {
  const source=followerProductSource(),{sourceCommit40,...content}=source;
  if(!/^[0-9a-f]{40}$/.test(sourceCommit40)||!/[1-9a-f]/.test(sourceCommit40)||canonicalJson(content)!==canonicalJson(policy.source))throw refused();
}
function followerBackendIdentity():string{
  const url=api.getBaseUrl(),style=api.getWalletApiStyle();let parsed:URL;try{parsed=new URL(url);}catch{throw refused();}
  const text=new TextEncoder().encode(url),length=new Uint8Array(4);
  if(!['https:','http:'].includes(parsed.protocol)||parsed.username||parsed.password||parsed.search||parsed.hash||!text.length||text.length>2048||!['namespaced','flat'].includes(style))throw refused();
  new DataView(length.buffer).setUint32(0,text.length,false);
  return bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-backend-binding/v1\0'),length,text,new Uint8Array([style==='namespaced'?1:2]))));
}
function followerU64(value:unknown):Uint8Array{
  if(typeof value!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(value)||BigInt(value)>MAX_U64)throw refused();
  const bytes=new Uint8Array(8);new DataView(bytes.buffer).setBigUint64(0,BigInt(value),false);return bytes;
}
function captureOrdinaryFollowerWitness(state:State,origin:unknown,parentHost:ProtocolBridgeHost):void{
  const linked=state.follower,terms=linked?.terms,verify=followerOriginVerifier;
  if(!linked||!terms||!verify||!origin||ordinaryFollowerWitnesses.has(state))throw refused();
  const initial=currentOrdinaryFollowerAdmission(terms.surface,nativePairFromAlgorithm(terms.source.algorithmId,'follower-recovery')),historical=currentHistoricalFollowerSupport(terms.surface,nativePairFromAlgorithm(terms.source.algorithmId,'follower-recovery'));
  if(!initial||!historical||canonicalJson(initial.source)!==canonicalJson(historical.source))throw refused();
  followerRuntime(initial,terms.wallet);followerRuntime(historical,terms.wallet);
  const source=followerProductSource(nativePairFromAlgorithm(terms.source.algorithmId,'follower-recovery'));
  const {sourceCommit40,...content}=source;
  if(!/^[0-9a-f]{40}$/.test(sourceCommit40)||!/[1-9a-f]/.test(sourceCommit40)||canonicalJson(content)!==canonicalJson(initial.source)||canonicalJson(terms.source)!==canonicalJson(source))throw refused();
  const raw=verify.consume(origin,terms.native,parentHost);if(typeof raw!=='string'||raw.length>4096)throw refused();
  const facts=settlementObject(JSON.parse(raw),['schema','kind','codec','wallet32','approvalId32','approval32','backend32','parentNamespace32','parentSession32','childSession32','intent32','activePolicy32','offerDigest32','generation','deadline','protocol_version','coin_from','coin_to','swap_type','amount_from','amount_to','fee_from','fee_to']);
  const wallet=bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(terms.wallet.fingerprint),new Uint8Array([1]))));
  for(const key of ['wallet32','approvalId32','approval32','backend32','parentNamespace32','parentSession32','childSession32','intent32','activePolicy32','offerDigest32'])followerHash(facts[key]);
  if(facts.schema!==1||facts.kind!=='forward-requester'||facts.codec!=='owned-request-active-v1'||facts.wallet32!==wallet||terms.walletScope32!==wallet
    ||facts.backend32!==followerBackendIdentity()||facts.parentNamespace32!==bytesToHex(linked.parent.namespace)||facts.parentSession32!==bytesToHex(linked.parent.session)
    ||facts.childSession32!==bytesToHex(state.session)||facts.intent32!==bytesToHex(linked.intent)||facts.generation!==state.generation.toString()
    ||facts.deadline!==state.deadline.toString()||facts.fee_to!==terms.negotiatedFeeRateCeiling)throw refused();
  const approval=bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-active-follower/owner-approval/v1\0'),hexToBytes(String(facts.intent32)),hexToBytes(String(facts.offerDigest32)),followerU64(facts.fee_from),followerU64(facts.fee_to))));
  const namespace=bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-active-follower-outbox-namespace/v1\0'),hexToBytes(wallet),hexToBytes(String(facts.approvalId32)),hexToBytes(approval),hexToBytes(String(facts.backend32)))));
  if(facts.approval32!==approval||facts.parentNamespace32!==namespace)throw refused();
  assertOrdinaryFollowerTerms(initial,facts as Record<string,string>,terms.maxFee);
  ordinaryFollowerWitnesses.set(state,Object.freeze({initial,historical,wallet:terms.wallet,source}));
}
function assertOrdinaryFollowerWitness(state:State):void{
  const reverse=state.follower?.terms;if(reverse?.reverseOriginal){assertReverseFollowerOriginal(reverse.reverseOriginal,reverse.wallet,reverse.source,false);return;}
  const witness=ordinaryFollowerWitnesses.get(state),terms=state.follower?.terms;if(!witness||!terms||terms.wallet!==witness.wallet)throw refused();
  const historical=currentHistoricalFollowerSupport(terms.surface,nativePairFromAlgorithm(terms.source.algorithmId,'follower-recovery'));
  if(!historical||canonicalJson(historical)!==canonicalJson(witness.historical)||canonicalJson(followerProductSource(nativePairFromAlgorithm(terms.source.algorithmId,'follower-recovery')))!==canonicalJson(witness.source))throw refused();
  followerRuntime(historical,witness.wallet);
}
function assertOrdinaryFollowerInitial(state:State):void{
  const reverse=state.follower?.terms;if(reverse?.reverseOriginal){assertReverseFollowerOriginal(reverse.reverseOriginal,reverse.wallet,reverse.source,true);return;}
  const witness=ordinaryFollowerWitnesses.get(state),terms=state.follower?.terms;if(!witness||!terms)throw refused();
  const initial=currentOrdinaryFollowerAdmission(terms.surface,nativePairFromAlgorithm(terms.source.algorithmId,'follower-recovery'));
  if(!initial||canonicalJson(initial)!==canonicalJson(witness.initial))throw refused();
  followerRuntime(initial,witness.wallet);
}

export interface NativeFollowerWowFundingBinding { readonly type: 'native-follower-wow-funding' }
export type NativeFollowerWowFundingPhase = 'query' | 'reserve' | 'prepare' | 'sign' | 'broadcast' | 'reconcile';
interface FollowerFundingBindingState {
  readonly recovery: FollowerRecoveryState; readonly wallet: UnlockedWallet; readonly admission: WowSpendAdmission;
  readonly action: FollowerFundingActionScope; readonly purpose: Omit<WowFollowerPurpose, 'queryDigest32'>;
  reference?: WowSpendOperationRef; query?: string;
}
const followerFundingBindings = new WeakMap<NativeFollowerWowFundingBinding, FollowerFundingBindingState>();
function followerHash(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value) || !/[1-9a-f]/.test(value)) throw refused(); return value;
}
function followerJson(value: string): Record<string, unknown> {
  if (typeof value !== 'string' || value.length > 16384) throw refused();
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw refused(); return parsed as Record<string, unknown>;
}
function followerTerms(state: State): CreatedFollowerTerms {
  const linked = state.follower, terms = linked?.terms;
  if (!linked || !terms || !state.claimed || !state.grant || !linked.parent.grant || state.stopped || linked.parent.stopped) throw refused();
  linked.parent.supervisor.checkLive(linked.parent.grant); state.supervisor.checkLive(state.grant);
  if (!linked.parent.committedDigest || !linked.parent.readbackDigest || !sameBytes(linked.sourceReadback, linked.parent.readbackDigest)
    || !sameBytes(linked.parent.committedDigest, linked.parent.readbackDigest) || !state.committedDigest || !state.readbackDigest
    || !sameBytes(state.committedDigest, state.readbackDigest)) throw refused();
  assertOrdinaryFollowerWitness(state);
  const pin = followerTermPins.get(terms); if (!pin) throw refused(); pin(); terms.assertOwner(); state.admission.assertCurrent();
  pin();
  if (state.admission.signal.aborted || linked.parent.admission.signal.aborted || WalletKeystore.privacySpendGateFor(terms.wallet,nativePairFromAlgorithm(terms.source.algorithmId,'follower-recovery').privacyAsset) !== terms.gate) throw refused();
  return terms;
}
function followerAction(state: State, action: FollowerFundingActionScope): CreatedFollowerTerms {
  let pin = followerActionPins.get(action);
  if (!pin) { pin = { scope: Object.freeze({ ...action }), failed: false, wall: Date.now(), mono: performance.now() }; followerActionPins.set(action,pin); }
  const saved = pin;
  try {
    const terms = followerTerms(state), scope = saved.scope;
    if(scope.kind==='fund-wow')assertOrdinaryFollowerInitial(state);
    const same = () => { if (saved.failed || action.signal !== scope.signal || action.deadline !== scope.deadline || action.monotonicDeadline !== scope.monotonicDeadline
      || action.kind !== scope.kind || action.assertCurrent !== scope.assertCurrent || terms.action() !== action) throw refused(); };
    same();
    if (!(scope.signal instanceof AbortSignal) || scope.signal.aborted || !Number.isSafeInteger(scope.deadline) || !Number.isFinite(scope.monotonicDeadline)) throw refused();
    scope.assertCurrent(); same(); followerTerms(state); same();
    const wall = Date.now(), mono = performance.now();
    if (!Number.isSafeInteger(wall) || wall < saved.wall || !Number.isFinite(mono) || mono < saved.mono
      || wall >= scope.deadline || mono >= scope.monotonicDeadline || scope.signal.aborted) throw refused();
    saved.wall = wall; saved.mono = mono; return terms;
  } catch (error) { saved.failed = true; throw error; }
}

function recoveryMetadata(state: FollowerRecoveryState, read: () => string = () => state.native.metadata()): NativeFollowerRecoveryMetadata {
  const terms = followerTerms(state.original), meta = nativeFollowerRecoveryMetadata(followerJson(read()));
  const child = owner(state.host), facts = nativeFollowerBackupSourceFacts(terms.source), base = state.base;
  if (!child.grant || child.recoveryGroup?.original !== state.original || !child.committedDigest || !child.readbackDigest
    || !sameBytes(child.committedDigest,child.readbackDigest) || meta.checkpointDigest32 !== bytesToHex(child.readbackDigest)) throw refused();
  child.supervisor.checkLive(child.grant); child.admission.assertCurrent();
  if (meta.wallet32 !== terms.walletScope32 || meta.session32 !== bytesToHex(state.original.session)
    || meta.source32 !== facts.source32 || meta.artifact32 !== facts.artifact32
    || ['graph32', 'v4Digest32', 'v4Revision', 'msg4Receipt32', 'baseCapsuleDigest32', 'policyDigest32', 'watchReceiptDigest32', 'targetDigest32'].some(key => meta[key as keyof NativeFollowerRecoveryMetadata] !== base[key as keyof NativeFollowerRecoveryMetadata])) throw refused();
  return meta;
}
function actualRecovery(host: ProtocolBridgeHost): FollowerRecoveryState {
  const original = owner(host), recovery = original.followerRecovery;
  if (!recovery || recovery.original !== original) throw refused(); followerTerms(original); return recovery;
}
function followerInputDigest(parts: readonly string[]): string {
  const fields = parts.map(part => { const bytes = new TextEncoder().encode(part), prefix = new Uint8Array(8); new DataView(prefix.buffer).setBigUint64(0, BigInt(bytes.length), false); return concatBytes(prefix, bytes); });
  return bytesToHex(sha256(concatBytes(...fields)));
}
/** The consumed native issuance wrapper is retired after every create attempt. */
async function consumeFollowerRecoveryIssued<T>(issue:()=>Promise<FollowerRecoveryIssuedNative>,use:(issued:FollowerRecoveryIssuedNative)=>Promise<T>):Promise<T> {
  let issued:FollowerRecoveryIssuedNative|undefined,result:T|undefined,verified=false,failed=false,primary:unknown;
  const cleanup:unknown[]=[];
  try{issued=await issue();if(!followerOriginVerifier)throw refused();followerOriginVerifier.issued(issued);verified=true;result=await use(issued);}catch(error){failed=true;primary=error;}
  if(issued&&verified)try{issued.free();}catch(error){cleanup.push(error);}
  if(failed){if(cleanup.length)throw new AggregateError([primary,...cleanup],'Follower issuance and retirement failed');throw primary;}
  if(cleanup.length)throw new AggregateError(cleanup,'Follower issuance retirement failed');
  return result as T;
}
/** The preparation is retained before native entry, so native callbacks never reenter the actor. */
async function prepareFollowerRecoveryWork(host: ProtocolBridgeHost): Promise<Readonly<{ host: ProtocolBridgeHost; metadata: NativeFollowerRecoveryMetadata }>> {
  const state = owner(host), terms = followerTerms(state), action = terms.action(); followerAction(state, action);
  if (action.kind !== 'prepare-recovery' || state.followerRecovery || followerPreparations.has(state)) throw refused();
  const raw = followerJson(terms.native.recoveryPreparation(terms.policyJson));
  const request = Object.freeze({ digest: followerHash(raw.preparationDigest32), address: String(raw.address), amount: String(raw.amountAtoms), origin: typeof raw.restoreOrigin === 'string' && /^(0|[1-9][0-9]*)$/.test(raw.restoreOrigin) && BigInt(raw.restoreOrigin) <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(raw.restoreOrigin) : NaN });
  if (!request.address || !/^[1-9][0-9]*$/.test(request.amount) || !Number.isSafeInteger(request.origin) || request.origin < 0) throw refused();
  const prepared: FollowerPreparation = { action, policy: terms.policyJson, request }; followerPreparations.set(state, prepared);
  let recoveryHost: ProtocolBridgeHost | undefined, acquiredNative: FollowerRecoveryNative | undefined;
  try {
    const ack = await terms.native.recoveryWatchRequest(prepared.policy); followerAction(state, action);
    if (!prepared.acknowledged || canonicalJson(followerJson(ack)) !== prepared.acknowledged) throw refused();
    const rawLtc = await observeFollowerRecoveryLtc(host, terms.native.recoveryLtcRequest()); followerAction(state, action);
    const capability = terms.claimRecoveryAction(followerInputDigest([prepared.policy, ack, rawLtc])); followerAction(state, action);
    const native = await consumeFollowerRecoveryIssued(
      () => terms.native.issueRecovery(capability, prepared.policy, ack, rawLtc),
      async issued => {
        followerAction(state, action);
        recoveryHost = createOriginalFollowerRecoveryHost(host, issued.locator());
        const created = await issued.create(recoveryHost);if(!followerOriginVerifier)throw refused();followerOriginVerifier.recovery(created);acquiredNative = created; followerAction(state, action);
        return created;
      });
    if(!recoveryHost)throw refused();
    const meta = nativeFollowerRecoveryMetadata(followerJson(native.metadata())), facts = nativeFollowerBackupSourceFacts(terms.source);
    if (meta.wallet32 !== terms.walletScope32 || meta.session32 !== bytesToHex(state.session)
      || meta.source32 !== facts.source32 || meta.artifact32 !== facts.artifact32 || meta.c1 || meta.signedDeposit) throw refused();
    const child = owner(recoveryHost);
    if (!child.grant || !child.committedDigest || !child.readbackDigest || !sameBytes(child.committedDigest, child.readbackDigest)
      || meta.checkpointDigest32 !== bytesToHex(child.readbackDigest)) throw refused();
    const purpose = Object.freeze({ schema: 1 as const, bindingDigest32: followerInputDigest([bytesToHex(state.epoch), meta.baseCapsuleDigest32, meta.policyDigest32]),
      targetDigest32: meta.targetDigest32, recoveryPolicyDigest32: meta.policyDigest32, baseCapsuleDigest32: meta.baseCapsuleDigest32 });
    state.followerRecovery = { original: state, host: recoveryHost, native, preparation: request, base: meta, resources: new Set(), purpose, busy: false };
    followerAction(state, action); return Object.freeze({ host: recoveryHost, metadata: meta });
  } catch (error) {
    if (recoveryHost) stop(owner(recoveryHost, false)); stop(state);
    const cleanup: unknown[] = [];
    if (acquiredNative && !state.followerRecovery) {
      try { await acquiredNative.close(); } catch (failure) { cleanup.push(failure); }
      try { acquiredNative.free(); } catch (failure) { cleanup.push(failure); }
    }
    if (cleanup.length) throw new AggregateError([error,...cleanup], 'Follower recovery creation and retirement failed');
    throw error;
  }
  finally { followerPreparations.delete(state); }
}
export function createOriginalFollowerRecoveryHost(host: ProtocolBridgeHost, locatorJson: string): ProtocolBridgeHost {
  const original = owner(host), terms = followerTerms(original), prepared = followerPreparations.get(original);
  if (!prepared || original.recoveryGroup) throw refused(); followerAction(original, prepared.action);
  const locator = nativeFollowerRecoveryLocator(followerJson(locatorJson)), namespace = hexToBytes(followerHash(locator.namespace32));
  if(nativeFollowerOriginalNamespace(locator)!==bytesToHex(original.namespace))throw refused();
  if (locator.wallet32 !== terms.walletScope32 || locator.session32 !== bytesToHex(original.session)
    || locator.scope32 !== bytesToHex(original.follower!.parent.namespace)) throw refused();
  followerHash(locator.capsule32);
  const now = original.admission.now(); followerAction(original, prepared.action);
  const finalNow = original.admission.now();
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(finalNow) || finalNow < now) throw refused();
  const deadline = Math.min(Number(original.deadline), finalNow + 3600);
  if (!Number.isSafeInteger(deadline) || deadline <= finalNow) throw refused();
  const child = createProtocolBridgeHost(namespace, original.session, original.generation, {
    signal: original.admission.signal, validUntil: deadline,
    now: () => original.admission.now(), assertCurrent: () => { followerTerms(original); },
  }), state = owner(child, false);
  state.recoveryGroup = { original }; original.recoveryGroup = { original }; original.follower!.parent.recoveryGroup = { original };
  return child;
}
/** One actual original-issued native create may claim this fixed linked store deadline. */
export function claimOriginalFollowerRecoveryHost(sibling: ProtocolBridgeHost, recoveryHost: ProtocolBridgeHost): bigint {
  const original = owner(sibling), child = owner(recoveryHost, false), group = child.recoveryGroup;
  followerTerms(original);
  if (!group || group.original !== original || group.handedOff || child.claimed || child.stopped
    || !sameBytes(child.session, original.session) || child.generation !== original.generation
    || child.deadline > original.deadline || child.deadline <= BigInt(original.admission.now())) throw refused();
  group.handedOff = true; return child.deadline;
}
function ownFollowerWatchTerminals(state: State, trackParent: (terminal: Promise<void>) => void) {
  let release!: () => void;
  const ownership = new Promise<void>(resolve => { release = resolve; });
  state.followerJobs ??= new Set(); state.followerJobs.add(ownership);
  trackParent(ownership);
  const terminals = new Set<Promise<void>>();
  return {
    trackTerminal(terminal: Promise<void>) {
      terminals.add(terminal); void terminal.catch(() => {}); trackParent(terminal);
    },
    async finish(): Promise<boolean> {
      if (!terminals.size) return false;
      const results = await Promise.allSettled([...terminals]);
      // No terminal proof or a rejected proof stays retained as unknown ownership.
      if (results.some(result => result.status === 'rejected')) return false;
      state.followerJobs!.delete(ownership); release(); return true;
    },
  };
}
function followerWatchRefusal(state: State): ProtocolStoreError {
  return new ProtocolStoreError('OutcomeUnknown', state.lastOperation, 'worker');
}
async function registerFollowerRecoveryWatchWork(host: ProtocolBridgeHost, requestJson: string, suppliedView: Uint8Array): Promise<string> {
  let ownedView: Uint8Array | undefined;
  try {
    ownedView = copyBytes(suppliedView, 32); const state = owner(host), prepared = followerPreparations.get(state);
    if (!prepared) throw refused(); const terms = followerAction(state, prepared.action), request = followerJson(requestJson);
    if (request.schema !== 1 || request.preparationDigest32 !== prepared.request.digest || request.address !== prepared.request.address || request.restoreOrigin !== String(prepared.request.origin)) throw refused();
    const terminals = ownFollowerWatchTerminals(state, terminal => terms.transport.trackTerminal(terminal));
    let failed = false, primary: ProtocolStoreError | undefined;
    let response: Awaited<ReturnType<typeof transportWatch>> | undefined;
    try {
      response = await transportWatch({ ...terms.transport,
        trackTerminal: terminal => terminals.trackTerminal(terminal),
        assertCurrent() { followerAction(state, prepared.action); terms.transport.assertCurrent(); } }, {
        preparation_digest: prepared.request.digest, address: prepared.request.address, restore_origin: prepared.request.origin, joint_view_key: ownedView });
      if (response.error || !response.data) { failed = true; primary = followerWatchRefusal(state); }
    } catch { failed = true; primary = followerWatchRefusal(state); }
    finally { ownedView.fill(0); suppliedView.fill(0); }
    const terminal = await terminals.finish();
    if (!terminal) {
      const cleanup = followerWatchRefusal(state);
      throw new AggregateError([...(failed ? [primary] : []),cleanup], 'Follower Watch terminal ownership unknown');
    }
    if (failed) throw primary;
    followerAction(state, prepared.action);
    if (!response?.data) throw followerWatchRefusal(state);
    prepared.acknowledged = canonicalJson(response.data); return JSON.stringify(response.data);
  } finally { ownedView?.fill(0); if (suppliedView instanceof Uint8Array) suppliedView.fill(0); }
}
export function registerFollowerRecoveryWatch(host: ProtocolBridgeHost, requestJson: string, suppliedView: Uint8Array): Promise<string> {
  return ownedFollowerJob(owner(host), () => registerFollowerRecoveryWatchWork(host,requestJson,suppliedView));
}

export async function observeFollowerRecoveryLtc(host: ProtocolBridgeHost, requestJson: string): Promise<string> {
  const state = owner(host), terms = followerTerms(state), action = terms.action(); followerAction(state, action);
  const result = await transportLtc({ ...terms.transport, assertCurrent() { followerAction(state, action); terms.transport.assertCurrent(); } }, followerJson(requestJson) as unknown as LtcEvidenceRequest);
  followerAction(state, action); if (result.error || !result.data) throw refused(); return JSON.stringify(result.data);
}
/** Recovery candidates are original-group objects, not caller-selected database names. */
export function beginSuccessor(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array) {
  return invoke(host, operation, namespace, state => {
    if (!state.recoveryGroup || state.grant || state.successor) throw refused(operation);
    return async () => {
      const candidate = await state.supervisor.beginSuccessor(operation), snapshot = state.supervisor.successorSnapshot(candidate);
      state.successor = { candidate, operation };
      return Object.freeze({ ...common(state, operation, 'successor-observed'), fence: null, predecessorFence: copyBytes(snapshot.predecessorFence, 32), predecessorReleased: snapshot.predecessorReleased, ciphertext: copyBytes(snapshot.ciphertext, 40, MAX_PROTOCOL_BYTES) });
    };
  });
}
export function acquireSuccessor(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array, candidateOperation: bigint,
  predecessorFence: Uint8Array, predecessorReleased: boolean, ciphertextDigest32: Uint8Array) {
  return invoke(host, operation, namespace, state => {
    const saved = state.successor;
    if (!state.recoveryGroup || !saved || saved.operation !== candidateOperation) throw refused(operation);
    const snapshot = state.supervisor.successorSnapshot(saved.candidate);
    if (!sameBytes(snapshot.predecessorFence, copyBytes(predecessorFence, 32)) || snapshot.predecessorReleased !== predecessorReleased
      || !sameBytes(sha256(snapshot.ciphertext), copyBytes(ciphertextDigest32, 32))) throw refused(operation);
    return async () => {
      const grant = await state.supervisor.acquireSuccessor(saved.candidate, operation), binding = state.supervisor.grantBinding(grant);
      state.grant = grant; state.fence = copyBytes(binding.fence, 32); delete state.successor;
      state.supervisor.checkLive(grant);
      const ciphertext = copyBytes(snapshot.ciphertext, 40, MAX_PROTOCOL_BYTES);
      state.committedDigest = sha256(ciphertext); state.readbackDigest = new Uint8Array(state.committedDigest);
      return Object.freeze({ ...common(state, operation, 'successor-acquired'), ciphertext });
    };
  });
}
export function createNativeFollowerWowFundingBinding(host: ProtocolBridgeHost, admission: WowSpendAdmission): NativeFollowerWowFundingBinding {
  const recovery = actualRecovery(host), terms = followerTerms(recovery.original), action = terms.action(); followerAction(recovery.original, action);
  if (!recovery.archive || !['fund-wow', 'broadcast-wow'].includes(action.kind)) throw refused();
  assertWowSpendAdmission(admission, terms.wallet); if (admission.mode !== 'ledger') throw refused();
  recovery.native.fundingCurrent(); followerAction(recovery.original, action); recoveryMetadata(recovery);
  const binding = Object.freeze({ type: 'native-follower-wow-funding' as const });
  followerFundingBindings.set(binding, { recovery, wallet: terms.wallet, admission, action, purpose: recovery.purpose }); return binding;
}
function actualFollowerBinding(binding: NativeFollowerWowFundingBinding, wallet: UnlockedWallet, admission: WowSpendAdmission): FollowerFundingBindingState {
  const state = followerFundingBindings.get(binding);
  if (!state || state.wallet !== wallet || state.admission !== admission) throw refused();
  assertWowSpendAdmission(admission, wallet); followerAction(state.recovery.original, state.action); return state;
}
function validateFollowerRow(state: FollowerFundingBindingState, row: Readonly<WowOwnedOperationView>, query: string): void {
  const terms = followerTerms(state.recovery.original);
  const asset = nativePairFromAlgorithm(terms.source.algorithmId, 'follower-recovery').privacyAsset;
  if (terms.gate.asset !== asset || row.kind !== privacySpendKind(asset, 'Follower')
    || row.walletFingerprint !== state.wallet.fingerprint || !row.purpose
    || canonicalJson(row.purpose) !== canonicalJson({ ...state.purpose, queryDigest32: followerHash(query) })
    || row.recipient.address !== state.recovery.preparation.address || row.recipient.amount !== state.recovery.preparation.amount
    || row.maxFee !== terms.maxFee || row.feeMask !== terms.feeMask || BigInt(row.feeRate) * 1000n > BigInt(terms.negotiatedFeeRateCeiling)) throw refused();
  const old = state.recovery.row;
  if (old && (old.operation32 !== row.operation32 || old.planDigest32 !== row.planDigest32 || canonicalJson(old.purpose) !== canonicalJson(row.purpose)
    || old.namespace32 !== row.namespace32 || old.genesis32 !== row.genesis32 || canonicalJson(old.recipient) !== canonicalJson(row.recipient)
    || old.feeRate !== row.feeRate || old.feeMask !== row.feeMask || old.maxFee !== row.maxFee)) throw refused();
}
export function associateNativeFollowerWowFundingOperation(binding: NativeFollowerWowFundingBinding, wallet: UnlockedWallet, admission: WowSpendAdmission,
  reference: WowSpendOperationRef, queryDigest32: string): void {
  const state = actualFollowerBinding(binding, wallet, admission), row = assertOwnedOperation(wallet, admission, reference);
  validateFollowerRow(state, row, queryDigest32);
  if (!state.recovery.row && row.phase !== 'Reserved') throw refused();
  if (state.reference && state.reference !== reference) throw refused();
  state.reference = reference; state.query = queryDigest32; state.recovery.row = row;
  followerAction(state.recovery.original, state.action);
}
export function assertNativeFollowerWowFundingBinding(binding: NativeFollowerWowFundingBinding, wallet: UnlockedWallet, admission: WowSpendAdmission,
  reference: WowSpendOperationRef | null, phase: NativeFollowerWowFundingPhase) {
  const state = actualFollowerBinding(binding, wallet, admission), recovery = state.recovery;
  if (!['query','reserve','prepare','sign','broadcast','reconcile'].includes(phase)) throw refused();
  if (phase === 'broadcast' ? state.action.kind !== 'broadcast-wow' : ['query','reserve','prepare','sign'].includes(phase) && state.action.kind !== 'fund-wow') throw refused();
  let row: Readonly<WowOwnedOperationView> | undefined;
  if (reference) {
    if (state.reference !== reference || !state.query) throw refused();
    row = assertOwnedOperation(wallet, admission, reference); validateFollowerRow(state, row, state.query);
    if (row.phase === 'ReleasedBeforePreparation' || (phase === 'reserve' && row.phase !== 'Reserved')) throw refused();
    if (row.attempts.length > 1 || row.attempts.some(attempt => attempt.wireDigest32 !== row!.wireDigest32)) throw refused();
    if (row.attempts[0]) { if (recovery.attempt && recovery.attempt !== row.attempts[0].id32) throw refused(); recovery.attempt = row.attempts[0].id32; }
    if (['prepare','sign'].includes(phase) && recovery.reserved !== row.operation32) throw refused();
    if (phase === 'sign' && !['Prepared','SigningStarted','Signed'].includes(row.phase)) throw refused();
    if (phase === 'broadcast' && (!row.txid32 || !row.wireDigest32 || row.phase !== 'Signed' || recovery.signed !== row.wireDigest32 || recovery.archive !== row.wireDigest32)) throw refused();
  } else if (!['query','reserve','reconcile'].includes(phase) || (phase === 'reconcile' ? !recovery.row : !!recovery.row)) throw refused();
  recoveryMetadata(recovery, () => recovery.native.fundingMetadata()); followerAction(recovery.original, state.action);
  const terms = followerTerms(recovery.original);
  return Object.freeze({ signal: state.action.signal, deadline: state.action.deadline, monotonicDeadline: state.action.monotonicDeadline,
    target: Object.freeze({ address: recovery.preparation.address, amount: recovery.preparation.amount, feeRateCeiling: terms.negotiatedFeeRateCeiling, maxFee: terms.maxFee }), purpose: state.purpose });
}
async function completeFollowerC1ReservationWork(host: ProtocolBridgeHost, admission: WowSpendAdmission, reference: WowSpendOperationRef): Promise<void> {
  const recovery = actualRecovery(host), terms = followerTerms(recovery.original), action = terms.action(), row = assertOwnedOperation(terms.wallet, admission, reference);
  followerAction(recovery.original, action);
  if (recovery.busy || recovery.reserved || row.phase !== 'Reserved' || !recovery.row || canonicalJson(row.purpose) !== canonicalJson(recovery.row.purpose) || row.operation32 !== recovery.row.operation32) throw refused();
  recovery.busy = true;
  try {
    await recovery.native.reserveOnce(JSON.stringify({ operation32: row.operation32, planDigest32: row.planDigest32, purposeDigest32: nativeFollowerPurposeDigest(row.purpose) }));
    admission.assertCurrent(); followerAction(recovery.original, action);
    const meta = recoveryMetadata(recovery);
    if (!meta.c1 || meta.c1.operation32 !== row.operation32 || meta.c1.planDigest32 !== row.planDigest32 || meta.c1.purposeDigest32 !== nativeFollowerPurposeDigest(row.purpose)) throw refused();
    const current = assertOwnedOperation(terms.wallet, admission, reference);
    if (current.operation32 !== row.operation32 || current.planDigest32 !== row.planDigest32 || canonicalJson(current.purpose) !== canonicalJson(row.purpose) || current.phase !== 'Reserved') throw refused();
    recovery.reserved = row.operation32;
  } catch (error) { stop(recovery.original); throw error; } finally { recovery.busy = false; }
}
async function completeFollowerSignedDepositWork(host: ProtocolBridgeHost, admission: WowSpendAdmission, reference: WowSpendOperationRef): Promise<void> {
  const recovery = actualRecovery(host), terms = followerTerms(recovery.original), action = terms.action(), row = assertOwnedOperation(terms.wallet, admission, reference);
  followerAction(recovery.original, action);
  if (recovery.busy || recovery.signed || row.phase !== 'Signed' || !row.txid32 || !row.wireDigest32 || recovery.reserved !== row.operation32) throw refused();
  recovery.busy = true;
  try {
    await recovery.native.signedDepositOnce(JSON.stringify({ transaction32: row.txid32, wireDigest32: row.wireDigest32 }));
    admission.assertCurrent(); followerAction(recovery.original, action);
    const meta = recoveryMetadata(recovery);
    if (!meta.signedDeposit || meta.signedDeposit.transaction32 !== row.txid32 || meta.signedDeposit.wireDigest32 !== row.wireDigest32) throw refused();
    const current = assertOwnedOperation(terms.wallet, admission, reference);
    if (current.operation32 !== row.operation32 || current.planDigest32 !== row.planDigest32 || canonicalJson(current.purpose) !== canonicalJson(row.purpose)
      || current.phase !== 'Signed' || current.txid32 !== row.txid32 || current.wireDigest32 !== row.wireDigest32) throw refused();
    recovery.signed = row.wireDigest32;
  } catch (error) { stop(recovery.original); throw error; } finally { recovery.busy = false; }
}


async function refreshFollowerFundingWork(host: ProtocolBridgeHost): Promise<void> {
  const recovery = actualRecovery(host), terms = followerTerms(recovery.original), action = terms.action(); followerAction(recovery.original, action);
  if (recovery.busy || !['fund-wow','broadcast-wow'].includes(action.kind)) throw refused();
  recovery.busy = true;
  try {
    const request = recovery.native.fundingLtcRequest(); followerAction(recovery.original, action);
    const raw = await observeFollowerRecoveryLtc(host, request); followerAction(recovery.original, action);
    await recovery.native.recheckFunding(raw); followerAction(recovery.original, action);
    recovery.native.fundingCurrent(); recoveryMetadata(recovery); followerAction(recovery.original, action);
  } catch (error) { stop(recovery.original); throw error; } finally { recovery.busy = false; }
}
export interface FollowerRecoveryBackupFile { readonly type: 'follower-recovery-backup-file' }
interface FollowerBackupFileState {
  readonly recovery: FollowerRecoveryState; readonly bundle: NativeFollowerBackupBundle; readonly controller: AbortController;
  readonly signal: AbortSignal; readonly abort: () => void;
  setup?: Promise<void>;
  folderReadback?: Uint8Array;
  flow?: ReadyBackupFileFlow; proof?: ReadyBackupFileProof; phase: 'preparing' | 'save' | 'reopen' | 'verify' | 'verified' | 'closed';
  pending?: Promise<unknown>; closing?: Promise<void>;
}
const followerBackupFiles = new WeakMap<FollowerRecoveryBackupFile, FollowerBackupFileState>();
function followerFile(reference: FollowerRecoveryBackupFile): FollowerBackupFileState {
  const file = followerBackupFiles.get(reference);
  if (!file || file.phase === 'closed' || file.signal.aborted || file.controller.signal.aborted) throw refused();
  followerTerms(file.recovery.original); return file;
}
async function collectFollowerBackup(recovery: FollowerRecoveryState): Promise<NativeFollowerBackupBundle> {
  const terms = followerTerms(recovery.original), action = terms.action(); followerAction(recovery.original, action);
  const states = [recovery.original.follower!.parent, recovery.original, owner(recovery.host)];
  const roles = ['outbox', 'original', 'recovery'] as const;
  const capture = async (): Promise<NativeFollowerBackupBundle> => {
    const before = recoveryMetadata(recovery), archive = await recovery.native.archive();
    try {
      followerAction(recovery.original, action);
      if (archive.schema !== 1 || !(archive.checkpoint instanceof Uint8Array) || archive.checkpoint.length > MAX_PROTOCOL_BYTES
        || archive.checkpoint.length < 40 || canonicalJson(nativeFollowerRecoveryMetadata(followerJson(archive.metadataJson))) !== canonicalJson(before)) throw refused();
      const authenticated = await recovery.native.authenticateArchive(archive.locatorJson, archive.checkpoint); followerAction(recovery.original, action);
      if (canonicalJson(nativeFollowerRecoveryMetadata(followerJson(authenticated))) !== canonicalJson(before)) throw refused();
      const protocol = [];
      for (let index = 0; index < states.length; index++) {
        const state = states[index]!;
        if (!state.grant || !state.committedDigest || !state.readbackDigest || !sameBytes(state.committedDigest, state.readbackDigest)) throw refused();
        const row = await state.supervisor.snapshotOwnedForBackup(state.grant); followerAction(recovery.original, action);
        try {
          if (row.namespace32 !== bytesToHex(state.namespace) || bytesToHex(sha256(row.ciphertext)) !== bytesToHex(state.readbackDigest)) throw refused();
          protocol.push({ role: roles[index], namespace32: row.namespace32, fence: row.fence, ciphertextHex: bytesToHex(row.ciphertext) });
        } finally { row.ciphertext.fill(0); }
      }
      const wow = await terms.gate.captureFollowerBackupSnapshot(terms.wallet); followerAction(recovery.original, action);
      if (canonicalJson(recoveryMetadata(recovery)) !== canonicalJson(before)) throw refused();
      return validateNativeFollowerBackupBundle({ schema: 2, kind: 'native-follower-backup', fingerprint: terms.wallet.fingerprint, source: terms.source,
        native: { schema: 1, locatorJson: archive.locatorJson, checkpointHex: bytesToHex(archive.checkpoint), metadataJson: archive.metadataJson }, wow, protocol,
        backend: { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle() } });
    } finally { if (archive.checkpoint instanceof Uint8Array) archive.checkpoint.fill(0); }
  };
  const first = await capture();
  const second = await capture();
  if (canonicalJson(first) !== canonicalJson(second)) throw refused();
  return second;
}
function followerFileJob<T>(file: FollowerBackupFileState, work: () => Promise<T>): Promise<T> {
  if (file.pending || file.phase === 'closed') throw refused();
  const job = Promise.resolve().then(work); file.pending = job;
  void job.then(() => { if (file.pending === job) delete file.pending; }, () => { if (file.pending === job) delete file.pending; void closeFollowerFileState(file).catch(() => {}); });
  return job;
}
function closeFollowerFileState(file: FollowerBackupFileState): Promise<void> {
  if (file.closing) return file.closing;
  let yes!: () => void, no!: (error: unknown) => void;
  file.closing = new Promise<void>((resolve,reject) => { yes = resolve; no = reject; });
  file.phase = 'closed'; const failures: unknown[] = [];
  try { file.signal.removeEventListener('abort', file.abort); } catch (error) { failures.push(error); }
  try { file.controller.abort(); } catch (error) { failures.push(error); }
  void (async () => {
    await file.setup;
    await file.pending?.catch(() => {});
    if (file.flow) try { await closeReadyBackupFileFlow(file.flow); } catch (error) { failures.push(error); }
    file.folderReadback?.fill(0); delete file.folderReadback;
    delete file.proof;
    if (failures.length) throw new AggregateError(failures, 'Follower file retirement failed');
    file.recovery.resources.delete(file);
  })().then(yes,no); return file.closing;
}
async function prepareFollowerRecoveryBackupFileWork(host: ProtocolBridgeHost, folder?: FollowerBackupFolder): Promise<FollowerRecoveryBackupFile> {
  const recovery = actualRecovery(host), terms = followerTerms(recovery.original), action = terms.action(); followerAction(recovery.original, action);
  if (action.kind !== 'export-recovery-backup' || recovery.busy || recovery.resources.size) throw refused();
  recovery.busy = true;
  let codec: NativeFollowerBackupCodec | undefined, bytes: Uint8Array | undefined, file: FollowerBackupFileState | undefined;
  let failed = false, primary: unknown; const cleanup: unknown[] = [];
  let reference: FollowerRecoveryBackupFile | undefined, setupDone: (() => void) | undefined;
  try {
    const bundle = await collectFollowerBackup(recovery); followerAction(recovery.original, action);
    codec = await terms.captureBackupCodec(); followerAction(recovery.original, action);
    WalletKeystore.assertNativeFollowerBackupCodec(codec, terms.wallet); bytes = codec.seal(bundle); followerAction(recovery.original, action);
    const controller = new AbortController(); reference = Object.freeze({ type: 'follower-recovery-backup-file' as const });
    const signal = recovery.original.admission.signal;
    file = { recovery, bundle, controller, signal, setup: new Promise<void>(resolve => { setupDone = resolve; }), phase: 'preparing', abort: () => { if (file) void closeFollowerFileState(file).catch(() => {}); } };
    recovery.resources.add(file); followerBackupFiles.set(reference, file); signal.addEventListener('abort', file.abort, { once: true });
    const fileSignal = AbortSignal.any([signal, controller.signal]);
    file.flow = await createReadyBackupFileFlow(bytes, fileSignal);
    followerAction(recovery.original, action); followerFile(reference);
    if (folder && readyBackupFilePlatform(file.flow) === 'browser') {
      try { file.folderReadback = await writeFollowerBackupFolder(folder, bytes, fileSignal); }
      catch { fileSignal.throwIfAborted(); } // Manual save and reopen remain available on a folder error.
    }
    followerAction(recovery.original, action); followerFile(reference);
    file.phase = file.folderReadback ? 'verify' : 'save';
  } catch (error) { failed = true; primary = error; }
  finally {
    setupDone?.(); bytes?.fill(0); try { codec?.close(); } catch (error) { cleanup.push(error); }
    recovery.busy = false;
  }
  if (failed || cleanup.length) {
    if (file) try { await closeFollowerFileState(file); } catch (error) { cleanup.push(error); }
    if (failed) { if (cleanup.length) throw new AggregateError([primary,...cleanup], 'Follower archive and retirement failed'); throw primary; }
    throw new AggregateError(cleanup, 'Follower archive retirement failed');
  }
  if (!reference) throw refused(); followerAction(recovery.original, action); return reference;
}
export function saveFollowerRecoveryBackupFile(reference: FollowerRecoveryBackupFile): Promise<'needs-reopen' | 'pending-verification'> {
  const file = followerFile(reference); if (file.phase !== 'save' || !file.flow || file.pending) throw refused();
  // Invoke the platform operation before yielding so the actual gesture is preserved.
  const work = saveReadyBackupFile(file.flow);
  return followerFileJob(file, async () => { const proof = await work; followerFile(reference);
    if (proof) { file.proof = proof; file.phase = 'verify'; } else file.phase = 'reopen';
    return proof ? 'pending-verification' : 'needs-reopen'; });
}
export function reopenFollowerRecoveryBackupFile(reference: FollowerRecoveryBackupFile): Promise<void> {
  const file = followerFile(reference); if (file.phase !== 'reopen' || !file.flow || file.pending) throw refused();
  const work = reopenReadyBackupFile(file.flow);
  return followerFileJob(file, async () => { const proof = await work; followerFile(reference); file.proof = proof; file.phase = 'verify'; });
}
export function verifyFollowerRecoveryBackupFile(host: ProtocolBridgeHost, reference: FollowerRecoveryBackupFile): Promise<void> {
  const file = followerFile(reference), recovery = actualRecovery(host);
  if (file.recovery !== recovery || file.phase !== 'verify' || (!file.proof && !file.folderReadback) || !file.flow) throw refused();
  const terms = followerTerms(recovery.original), action = terms.action(); followerAction(recovery.original, action);
  if (action.kind !== 'verify-recovery-backup') throw refused();
  return followerFileJob(file, async () => {
    let bytes: Uint8Array | undefined, codec: NativeFollowerBackupCodec | undefined, failed = false, primary: unknown;
    const cleanup: unknown[] = [];
    try {
      bytes = file.folderReadback ?? consumeReadyBackupFileReadback(file.flow!, file.proof!);
      delete file.folderReadback; delete file.proof;
      codec = await terms.captureBackupCodec(); followerAction(recovery.original, action);
      WalletKeystore.assertNativeFollowerBackupCodec(codec, terms.wallet);
      const opened = codec.open(bytes); followerAction(recovery.original, action);
      if (canonicalJson(opened) !== canonicalJson(file.bundle)) throw refused();
      const current = await collectFollowerBackup(recovery); followerAction(recovery.original, action); followerFile(reference);
      if (canonicalJson(current) !== canonicalJson(opened)) throw refused();
    } catch (error) { failed = true; primary = error; }
    finally { bytes?.fill(0); try { codec?.close(); } catch (error) { cleanup.push(error); } }
    if (failed) { if (cleanup.length) throw new AggregateError([primary,...cleanup], 'Follower verification and retirement failed'); throw primary; }
    if (cleanup.length) throw new AggregateError(cleanup, 'Follower verification retirement failed');
    followerAction(recovery.original, action); followerFile(reference);
    recovery.archive = recovery.signed ?? recovery.base.baseCapsuleDigest32; file.phase = 'verified';
  });
}
export function closeFollowerRecoveryBackupFile(reference: FollowerRecoveryBackupFile): Promise<void> {
  const file = followerBackupFiles.get(reference); if (!file) return Promise.reject(refused()); return closeFollowerFileState(file);
}
export function followerRecoveryBackupFileView(reference: FollowerRecoveryBackupFile): Readonly<{ phase: FollowerBackupFileState['phase']; platform: 'browser' | 'desktop' | null }> {
  const file = followerBackupFiles.get(reference); if (!file) throw refused();
  return Object.freeze({ phase: file.phase, platform: file.flow ? readyBackupFilePlatform(file.flow) : null });
}


/** Register the concrete operation before acquisition; source close joins its actual terminal promise. */
function ownedFollowerJob<T>(state: State, work: () => Promise<T>): Promise<T> {
  if (state.stopped) throw refused();
  state.followerJobs ??= new Set();
  let yes!: (value: T) => void, no!: (error: unknown) => void;
  const job = new Promise<T>((resolve,reject) => { yes=resolve; no=reject; }); state.followerJobs.add(job);
  void job.then(() => state.followerJobs!.delete(job), () => state.followerJobs!.delete(job));
  try { void work().then(yes,no); } catch (error) { no(error); }
  return job;
}

export function prepareFollowerRecovery(host: ProtocolBridgeHost): ReturnType<typeof prepareFollowerRecoveryWork> {
  return ownedFollowerJob(owner(host), () => prepareFollowerRecoveryWork(host));
}
export function completeFollowerC1Reservation(host: ProtocolBridgeHost, admission: WowSpendAdmission, reference: WowSpendOperationRef): Promise<void> {
  return ownedFollowerJob(owner(host), () => completeFollowerC1ReservationWork(host,admission,reference));
}
export function completeFollowerSignedDeposit(host: ProtocolBridgeHost, admission: WowSpendAdmission, reference: WowSpendOperationRef): Promise<void> {
  return ownedFollowerJob(owner(host), () => completeFollowerSignedDepositWork(host,admission,reference));
}
export function refreshFollowerFunding(host: ProtocolBridgeHost): Promise<void> {
  return ownedFollowerJob(owner(host), () => refreshFollowerFundingWork(host));
}
export function prepareFollowerRecoveryBackupFile(host: ProtocolBridgeHost, folder?: FollowerBackupFolder): Promise<FollowerRecoveryBackupFile> {
  return ownedFollowerJob(owner(host), () => prepareFollowerRecoveryBackupFileWork(host, folder));
}



/** Fresh custody may recover existing ciphertexts. It cannot recreate funding or authoring. */
export interface RestoredFollowerScope {
  readonly signal:AbortSignal; readonly validUntil:number;
  readonly transport:SettlementTransportScope;
  assertCurrent():void;
  action():FollowerFundingActionScope;
}
interface RestoredFollowerState {
  readonly receiptOnly:boolean;
  readonly origin:'forward-requester'|'reverse-maker-follower-v1';
  readonly wallet:UnlockedWallet; readonly codec:NativeFollowerBackupCodec;
  readonly source:NativeFollowerBackupSource; readonly transport:SettlementTransportScope;
  readonly action:()=>FollowerFundingActionScope; readonly check:()=>void;
  readonly predecessors:readonly State[];
  recovery?:FollowerEconomicRecoveryState;
}
interface RestoredFollowerClaim {
  readonly states:readonly State[]; readonly hosts:readonly ProtocolBridgeHost[];
  readonly locator:string; readonly root:Uint8Array; readonly check:()=>void;
  readonly deadline:bigint; readonly generation:bigint;
  claimed:boolean;
}
const restoredFollowerClaims=new WeakMap<object,RestoredFollowerClaim>();
function economicTerms(state:State):Pick<CreatedFollowerTerms,'wallet'|'source'|'transport'|'action'|'assertOwner'> {
  const saved=state.restoredFollower;
  if(!saved)return followerTerms(state);
  saved.check();
  for(const predecessor of saved.predecessors){
    if(predecessor.stopped||!predecessor.grant)throw refused();
    predecessor.supervisor.checkLive(predecessor.grant);
  }
  saved.check();
  return {wallet:saved.wallet,source:saved.source,transport:saved.transport,action:saved.action,assertOwner:saved.check};
}
/** Read-only origin of a completed, authenticated native restore. No owner is created here. */
export function restoredFollowerOrigin(host:ProtocolBridgeHost):'forward-requester'|'reverse-maker-follower-v1' {
  const state=owner(host),saved=state.restoredFollower;
  if(!saved?.recovery)throw refused();economicTerms(state);return saved.origin;
}
/** Authenticated original units for a completed restore; this grants no action authority. */
export function restoredFollowerPair(host:ProtocolBridgeHost):Readonly<NativeChainPair> {
  const state=owner(host);if(!state.restoredFollower?.recovery)throw refused();
  return nativePairFromAlgorithm(economicTerms(state).source.algorithmId,'follower-recovery');
}
/** A signed deposit backup can predate the claim. Ask the authenticated current checkpoint
 * whether it retains the exact claim wire before offering a read-only receipt check. */
export function restoredFollowerClaimCreditAvailable(host:ProtocolBridgeHost):boolean {
  const state=owner(host),saved=state.restoredFollower;
  if(!saved?.recovery)throw refused();
  const terms=economicTerms(state);
  if(!saved.recovery.signed || typeof saved.recovery.native.observeClaimCredit!=='function')return false;
  try{captureFollowerRecoveryAction(host,'dispatch-claim');return true;}
  catch{terms.assertOwner();economicTerms(state);return false;}
}
function economicRecoveryForAction(host:ProtocolBridgeHost):FollowerEconomicRecoveryState {
  const state=owner(host);
  if(state.restoredFollower?.recovery){economicTerms(state);return state.restoredFollower.recovery;}
  return actualRecovery(host);
}
function economicAction(state:State,action:FollowerFundingActionScope):void {
  if(!state.restoredFollower){followerAction(state,action);return;}
  if(state.restoredFollower.receiptOnly&&action.kind!=='observe-claim-credit')throw refused();
  let pin=followerActionPins.get(action);
  if(!pin){const wall=Date.now(),mono=performance.now();if(!Number.isSafeInteger(action.deadline)||!Number.isFinite(action.monotonicDeadline)||action.deadline-wall>30000||action.monotonicDeadline-mono>30000)throw refused();pin={scope:Object.freeze({...action}),failed:false,wall,mono};followerActionPins.set(action,pin);}
  const saved=pin;
  try{
    const terms=economicTerms(state),scope=saved.scope;
    const same=()=>{if(saved.failed||terms.action()!==action||action.kind!==scope.kind||action.signal!==scope.signal
      ||action.deadline!==scope.deadline||action.monotonicDeadline!==scope.monotonicDeadline||action.assertCurrent!==scope.assertCurrent)throw refused();};
    same();if((action.kind!=='observe-claim-credit'&&!followerEconomicActions.has(action.kind as FollowerEconomicAction))||!(scope.signal instanceof AbortSignal)||scope.signal.aborted)throw refused();
    scope.assertCurrent();same();economicTerms(state);same();
    const wall=Date.now(),mono=performance.now();
    if(!Number.isSafeInteger(wall)||!Number.isFinite(mono)||wall<saved.wall||mono<saved.mono||wall>=scope.deadline||mono>=scope.monotonicDeadline||scope.signal.aborted)throw refused();
    saved.wall=wall;saved.mono=mono;
  }catch(error){saved.failed=true;throw error;}
}
/** Fixed native import. Public locator JSON never supplies root or store authority. */
export function claimRestoredFollowerRecovery(capability:unknown):Readonly<Record<string,unknown>> {
  const saved=capability&&typeof capability==='object'?restoredFollowerClaims.get(capability):undefined;
  if(!saved||saved.claimed)throw refused();saved.claimed=true;restoredFollowerClaims.delete(capability as object);
  let root:Uint8Array|undefined;
  try{saved.check();root=new Uint8Array(saved.root);saved.root.fill(0);saved.check();
    return Object.freeze({schema:1,root,locator:saved.locator,outboxHost:saved.hosts[0],protocolHost:saved.hosts[1],recoveryHost:saved.hosts[2],generation:saved.generation,deadline:saved.deadline});
  }catch(error){root?.fill(0);throw error;}finally{saved.root.fill(0);}
}
function restoredFollowerNativeRetirement(states:readonly State[],original:State,ready:Promise<void>,readNative:()=>FollowerRecoveryNative|undefined):()=>Promise<void> {
  let retirement:Promise<void>|undefined;
  return ()=>retirement??=(async()=>{
    await ready;
    const native=readNative();
    if(!native)return;
    const cleanup:unknown[]=[];
    for(const state of states)stop(state);
    try{await native.close();}catch(error){cleanup.push(error);}
    // Native close may reject before its outer Core job or an SDK terminal ends.
    // Keep the wrapper allocated until all owned work and stores have settled.
    const [terminals]=await Promise.all([
      Promise.allSettled(states.map(state=>state.supervisor.observeTerminalCleanup())),
      Promise.allSettled([...(original.followerJobs??[])]),
    ]);
    cleanup.push(...terminals.flatMap(result=>result.status==='rejected'?[result.reason]:[]));
    try{native.free();}catch(error){cleanup.push(error);}
    if(cleanup.length)throw new AggregateError(cleanup,'Follower native retirement failed');
  })();
}
/** Only the fixed admitted product loader supplies restored native custody. */
export async function restoreFollowerRecovery(wallet:UnlockedWallet,codec:NativeFollowerBackupCodec,archive:Uint8Array,
  scope:RestoredFollowerScope):Promise<Readonly<{host:ProtocolBridgeHost;metadata:NativeFollowerRecoveryMetadata;receiptOnly:boolean;close():Promise<void>}>> {
  if(arguments.length!==4)throw refused();
  WalletKeystore.assertNativeFollowerBackupCodec(codec,wallet);codec.assertCurrent();
  const rawGeneration=codec.generation;
  if(!Number.isSafeInteger(rawGeneration)||rawGeneration<0)throw refused();
  // Wallet sessions start at zero; native recovery epochs are positive and remain session-bound.
  const generation=BigInt(rawGeneration)+1n;if(generation>MAX_U64)throw refused();
  const bundle=codec.open(archive),locator=nativeFollowerRecoveryLocator(followerJson(bundle.native.locatorJson)),base=nativeFollowerRecoveryMetadata(followerJson(bundle.native.metadataJson));
  const archivedPair=nativePairFromAlgorithm(bundle.source.algorithmId,'follower-recovery');
  const historicalCurrent=()=>{
    const mode=assertNativeSavedFollowerProduct(
      locator.reverseOrigin==='reverse-maker-follower-v1'?'reverse-maker':'follower',nativeProductSurface(),
      bundle.source,followerProductSource(archivedPair),archivedPair,
      base.signedDeposit!==null&&!WalletKeystore.isPortableFollowerOnly(wallet));
    if(mode==='receipt-only' && (!bundle.backend || bundle.backend.url!==api.getBaseUrl() || bundle.backend.apiStyle!==api.getWalletApiStyle()))throw refused();
    return mode;
  };
  const receiptOnly = historicalCurrent()==='receipt-only';
  const product=await import('@smirk/internal/protocol-owner-wasm');
  await product.default();WalletKeystore.assertNativeFollowerBackupCodec(codec,wallet);codec.assertCurrent();historicalCurrent();
  const nativeFactory=product.PlatformFollowerRecovery;if(!nativeFactory||typeof nativeFactory.restore!=='function')throw refused();
  const seed=wallet.seed;if(!(seed instanceof Uint8Array)||seed.length!==64||bytesToHex(sha256(sha256(seed)))!==wallet.fingerprint)throw refused();
  const wallet32=sha256(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(wallet.fingerprint),new Uint8Array([1])));
  if(base.wallet32!==bytesToHex(wallet32)||bundle.fingerprint!==wallet.fingerprint||scope.transport.client!==api||scope.signal.aborted||scope.transport.signal.aborted)throw refused();
  const epoch=Date.now(),mono=performance.now();
  const deadline=Math.min(scope.validUntil,Math.floor(epoch/1000)+3600,wallet.sessionExpiresAtMs===undefined?Number.MAX_SAFE_INTEGER:Math.floor(wallet.sessionExpiresAtMs/1000));
  if(!Number.isSafeInteger(epoch)||!Number.isFinite(mono)||!Number.isSafeInteger(deadline)||deadline<=Math.floor(epoch/1000))throw refused();
  const backend={generation:api.getBackendGeneration(),url:api.getBaseUrl(),style:api.getWalletApiStyle(),request:api.request},factory=nativeFactory.restore;
  const callerTransport=scope.transport,assertScope=scope.assertCurrent,actionScope=scope.action,assertTransport=callerTransport.assertCurrent,trackTerminal=callerTransport.trackTerminal,signal=scope.signal;
  const pair=archivedPair,declaredPair=callerTransport.pair;
  if(declaredPair!==undefined&&declaredPair.id!==pair.id)throw refused();
  const sameScope=()=>{if(scope.transport!==callerTransport||scope.signal!==signal||scope.assertCurrent!==assertScope||scope.action!==actionScope
    ||callerTransport.client!==api||callerTransport.signal!==signal||callerTransport.pair!==declaredPair||callerTransport.assertCurrent!==assertTransport||callerTransport.trackTerminal!==trackTerminal
    ||typeof factory!=='function'||typeof assertScope!=='function'||typeof actionScope!=='function'||typeof assertTransport!=='function'||typeof trackTerminal!=='function')throw refused();};
  // Routing comes from the authenticated archive, never the current draft or a caller default.
  const transport:SettlementTransportScope=Object.freeze({client:api,signal,pair,
    assertCurrent(){sameScope();assertTransport.call(callerTransport);sameScope();},
    trackTerminal(terminal:Promise<void>){sameScope();trackTerminal.call(callerTransport,terminal);sameScope();}});
  let lastWall=epoch,lastMono=mono,closed=false;
  const check=()=>{sameScope();historicalCurrent();WalletKeystore.assertNativeFollowerBackupCodec(codec,wallet);codec.assertCurrent();assertScope.call(scope);transport.assertCurrent();sameScope();
    const wall=Date.now(),nowMono=performance.now();
    if(closed||scope.signal.aborted||codec.signal.aborted||scope.transport.signal.aborted||nativeFactory.restore!==factory
      ||api.getBackendGeneration()!==backend.generation||api.getBaseUrl()!==backend.url||api.getWalletApiStyle()!==backend.style||api.request!==backend.request
      ||!Number.isSafeInteger(wall)||wall<lastWall||!Number.isFinite(nowMono)||nowMono<lastMono||wall>=deadline*1000||nowMono-mono>=deadline*1000-epoch)throw refused();
    lastWall=wall;lastMono=nowMono;};
  check();
  const session=hexToBytes(followerHash(locator.session32)),outbox=hexToBytes(followerHash(locator.scope32));
  const protocol=hexToBytes(nativeFollowerOriginalNamespace(locator));
  const namespaces=[outbox,protocol,hexToBytes(followerHash(locator.namespace32))];
  if(new Set(namespaces.map(bytesToHex)).size!==3)throw refused();
  const hosts=namespaces.map(namespace=>createProtocolBridgeHost(namespace,session,generation,{signal:codec.signal,validUntil:deadline,now:()=>{check();return Math.floor(Date.now()/1000);},assertCurrent:check}));
  const states=hosts.map(host=>owner(host,false)),original=states[1]!,host=hosts[2]!;
  for(const state of states)state.recoveryGroup={original};
  const retained:RestoredFollowerState={receiptOnly,origin:locator.reverseOrigin??'forward-requester',wallet,codec,source:bundle.source,transport,action:()=>{sameScope();return actionScope.call(scope);},check,predecessors:states.slice(0,2)};
  original.restoredFollower=retained;
  const root=hkdf(sha256,seed,wallet32,concatBytes(new TextEncoder().encode('Smirk/native-wallet-root/v1\0'),wallet32),32);
  const capability=Object.freeze({type:'restored-follower-custody'}),claim:RestoredFollowerClaim={states,hosts,locator:bundle.native.locatorJson,root,check,deadline:BigInt(deadline),generation,claimed:false};
  restoredFollowerClaims.set(capability,claim);let native:FollowerRecoveryNative|undefined;
  let nativeReady!:()=>void;
  const ready=new Promise<void>(resolve=>{nativeReady=resolve;});
  let retirement:Promise<void>|undefined;
  const retireNative=restoredFollowerNativeRetirement(states,original,ready,()=>native);
  original.restoredFollowerCleanup=retireNative;
  const close=():Promise<void>=>retirement??=(async()=>{closed=true;root.fill(0);restoredFollowerClaims.delete(capability);
    const results=await Promise.allSettled([retireNative(),...states.map(state=>Promise.resolve().then(()=>drain(state)))]);
    const cleanup=results.flatMap(value=>value.status==='rejected'?[value.reason]:[]);
    if(cleanup.length)throw new AggregateError(cleanup,'Follower restore retirement failed');})();
  try{
    try{native=await factory.call(nativeFactory,capability);}finally{nativeReady();}
    check();if(!claim.claimed)throw refused();
    for(const state of states){if(!state.claimed||!state.grant||!state.readbackDigest||!state.committedDigest||!sameBytes(state.readbackDigest,state.committedDigest))throw refused();state.supervisor.checkLive(state.grant);}
    const metadata=nativeFollowerRecoveryMetadata(followerJson(native.metadata()));check();
    for(const key of ['wallet32','session32','graph32','source32','artifact32','v4Digest32','v4Revision','msg4Receipt32','baseCapsuleDigest32','policyDigest32','watchReceiptDigest32','targetDigest32'] as const)if(metadata[key]!==base[key])throw refused();
    if(metadata.checkpointDigest32!==bytesToHex(states[2]!.readbackDigest!)||BigInt(metadata.revision)<BigInt(base.revision))throw refused();
    const currentArchive=await native.archive();
    try{
      check();const wow=await WalletKeystore.privacySpendGateFor(wallet,nativePairFromAlgorithm(bundle.source.algorithmId,'follower-recovery').privacyAsset).captureFollowerBackupSnapshot(wallet);check();
      codec.authenticate(validateCurrentFollowerCheckpointBundle(bundle,{schema:1,locatorJson:currentArchive.locatorJson,
        checkpointHex:bytesToHex(currentArchive.checkpoint),metadataJson:currentArchive.metadataJson},wow));check();
      if(canonicalJson(nativeFollowerRecoveryMetadata(followerJson(currentArchive.metadataJson)))!==canonicalJson(metadata)
        ||canonicalJson(nativeFollowerRecoveryMetadata(followerJson(native.metadata())))!==canonicalJson(metadata))throw refused();
    }finally{currentArchive.checkpoint.fill(0);}
    retained.recovery={original,host,native,base:metadata,...(metadata.signedDeposit?{signed:metadata.signedDeposit.wireDigest32}:{}),busy:false};
    economicTerms(original);return Object.freeze({host:hosts[1]!,metadata,receiptOnly,close});
  }catch(primary){try{await close();}catch(cleanup){throw new AggregateError([primary,cleanup],'Follower restoration and retirement failed');}throw primary;}
  finally{root.fill(0);restoredFollowerClaims.delete(capability);}
}

/** Prepared references retain native-derived facts. They carry no spending authority. */
export interface FollowerRecoveryPreparedAction { readonly type:'follower-recovery-prepared-action' }
interface FollowerEconomicPreview {
  readonly schema:1; readonly action:FollowerEconomicAction; readonly bindingDigest32:string;
  readonly metadataDigest32:string; readonly frameDigest32:string|null; readonly wowRequestJson:string; readonly wireDigest32:string|null; readonly localId:string|null;
}
interface FollowerEconomicPreparation {
  readonly recovery:FollowerEconomicRecoveryState; readonly preview:FollowerEconomicPreview;
  readonly metadata:string; readonly ltcRequest:string; readonly frame:Uint8Array|null;
  readonly methods:Readonly<Record<string,unknown>>; used:boolean;
}
interface FollowerEconomicCapability { readonly prepared:FollowerEconomicPreparation; readonly action:FollowerFundingActionScope; consumed:boolean }
interface FollowerEconomicGrant extends FollowerEconomicCapability { readonly host:ProtocolBridgeHost; dispatched:boolean }
const followerEconomicPreparations=new WeakMap<FollowerRecoveryPreparedAction,FollowerEconomicPreparation>();
const followerEconomicCapabilities=new WeakMap<object,FollowerEconomicCapability>();
const followerEconomicGrants=new WeakMap<object,FollowerEconomicGrant>();
const followerEconomicActions=new Set<FollowerEconomicAction>(['observe-deposit','prepare-claim','prepare-swipe','prepare-sweep','sign-sweep','dispatch-claim','dispatch-swipe','dispatch-wow-sweep','prepare-refund','dispatch-refund','retry-claim','retry-swipe','retry-wow-sweep','retry-refund']);
const followerEconomicMethods=['previewAction','ltcRequest','metadata','observeDeposit','prepareClaim','prepareSwipe','prepareRefund','prepareSweep','signSweep','dispatchPreparedRecovery'] as const;
function economicRecovery(host:ProtocolBridgeHost):FollowerEconomicRecoveryState {
  const state=owner(host), original=state.recoveryGroup?.original, recovery=original?.restoredFollower?.recovery??original?.followerRecovery;
  if(!original||!recovery||recovery.host!==host||recovery.original!==original)throw refused();
  economicTerms(original); return recovery;
}
function economicMethods(native:FollowerRecoveryNative):Readonly<Record<string,unknown>> {
  return Object.freeze(Object.fromEntries(followerEconomicMethods.map(name=>[name,native[name]])));
}
function economicChildCurrent(prepared:FollowerEconomicPreparation,wall:number):State {
  const recovery=prepared.recovery,original=recovery.original,child=owner(recovery.host);
  if(!Number.isSafeInteger(wall)||wall<0||child.stopped||original.stopped||original.follower?.parent.stopped
    ||child.admission.signal.aborted||original.admission.signal.aborted||!child.grant||!child.fence
    ||child.recoveryGroup?.original!==original||(original.restoredFollower?.recovery??original.followerRecovery)!==recovery
    ||child.generation!==original.generation||!sameBytes(child.session,original.session)
    ||!child.committedDigest||!child.readbackDigest||!sameBytes(child.committedDigest,child.readbackDigest)
    ||BigInt(Math.floor(wall/1000))>=child.deadline||Math.floor(wall/1000)<child.now)throw refused();
  return child;
}
function economicCurrent(prepared:FollowerEconomicPreparation,action?:FollowerFundingActionScope):void {
  const state=prepared.recovery,terms=economicTerms(state.original),child=economicChildCurrent(prepared,Date.now()),grant=child.grant!;
  child.admission.assertCurrent();child.supervisor.checkLive(grant);
  if(action){if(terms.action()!==action||action.kind!==prepared.preview.action)throw refused();economicAction(state.original,action);}
  // Dependency callbacks run before this final pure state/clock sample.
  const wall=Date.now(),mono=performance.now(),last=economicChildCurrent(prepared,wall);
  if(last!==child||last.grant!==grant)throw refused();
  for(const name of followerEconomicMethods)if(state.native[name]!==prepared.methods[name])throw refused();
  if(action){
    const pin=followerActionPins.get(action);
    if(!pin)throw refused();
    const scope=pin.scope;
    if(pin.failed||scope.signal!==action.signal||scope.kind!==action.kind||scope.deadline!==action.deadline||scope.monotonicDeadline!==action.monotonicDeadline
      ||scope.assertCurrent!==action.assertCurrent||action.signal.aborted||!Number.isFinite(mono)||wall<pin.wall||mono<pin.mono||wall>=scope.deadline||mono>=scope.monotonicDeadline){pin.failed=true;throw refused();}
    pin.wall=wall;pin.mono=mono;
  }
}

function wowEconomicRequest(raw:string):Readonly<{transaction32:string;realGlobalIndex:string|null;priorHeight:string|null}> {
  const row=settlementObject(followerJson(raw),['transaction32','realGlobalIndex','priorHeight']);
  followerHash(row.transaction32);
  for(const name of ['realGlobalIndex','priorHeight'])if(row[name]!==null&&(
    typeof row[name]!=='string'||! /^(0|[1-9][0-9]{0,15})$/.test(row[name] as string)||BigInt(row[name] as string)>BigInt(Number.MAX_SAFE_INTEGER)))throw refused();
  return Object.freeze(row) as unknown as Readonly<{transaction32:string;realGlobalIndex:string|null;priorHeight:string|null}>;
}
/** Only a read-only native preview can mark an unrelated claim frame before a capability exists. */
export class UnrelatedFollowerRelease extends Error {}
export function captureFollowerRecoveryAction(host:ProtocolBridgeHost,action:FollowerEconomicAction,frame?:Uint8Array):Readonly<{reference:FollowerRecoveryPreparedAction;preview:FollowerEconomicPreview}> {
  if(!followerEconomicActions.has(action)||((action==='prepare-claim')!==(frame!==undefined)))throw refused();
  const recovery=economicRecoveryForAction(host), native=recovery.native;
  if(recovery.busy||typeof native.previewAction!=='function'||typeof native.ltcRequest!=='function')throw refused();
  const owned=frame===undefined?null:copyBytes(frame,1,72*1024);
  try{
    const metadata=native.metadata(), current=nativeFollowerRecoveryMetadata(followerJson(metadata));
    if(!current.c1||!current.signedDeposit||current.signedDeposit.wireDigest32!==recovery.signed)throw refused();
    const result=native.previewAction(action,owned??undefined);
    if(action==='prepare-claim' && result==='unrelated-release') {
      if(native.metadata()!==metadata || economicRecoveryForAction(host)!==recovery)throw refused();
      throw new UnrelatedFollowerRelease('Release does not match this swap.');
    }
    const raw=settlementObject(followerJson(result),['schema','action','bindingDigest32','metadataDigest32','frameDigest32','wowRequestJson','wireDigest32','localId']);
    if(raw.schema!==1||raw.action!==action||raw.metadataDigest32!==bytesToHex(sha256(new TextEncoder().encode(metadata)))
      ||raw.frameDigest32!==(owned?bytesToHex(sha256(owned)):null)||typeof raw.wowRequestJson!=='string')throw refused();
    followerHash(raw.bindingDigest32);
    if(action.startsWith('dispatch-')||action.startsWith('retry-')){followerHash(raw.wireDigest32);followerHash(raw.localId);}
    else if(raw.wireDigest32!==null||raw.localId!==null)throw refused();
    const request=wowEconomicRequest(raw.wowRequestJson);
    if(request.transaction32!==current.signedDeposit.transaction32||action==='prepare-sweep'&&request.realGlobalIndex===null)throw refused();
    const ltcRequest=canonicalJson(followerJson(native.ltcRequest()));
    if(native.metadata()!==metadata)throw refused();economicTerms(recovery.original);
    const preview=Object.freeze(raw) as unknown as FollowerEconomicPreview;
    const reference=Object.freeze({type:'follower-recovery-prepared-action' as const});
    const prepared:FollowerEconomicPreparation={recovery,preview,metadata,ltcRequest,frame:owned,methods:economicMethods(native),used:false};
    economicCurrent(prepared);followerEconomicPreparations.set(reference,prepared);
    return Object.freeze({reference,preview});
  }catch(error){owned?.fill(0);throw error;}
}
interface FollowerClaimReadReceipt {
  readonly request: string;
  readonly txid: string;
  readonly wireDigest: string;
  readonly verify: NonNullable<FollowerRecoveryNative['observeClaimCredit']>;
}
const followerEconomicClaimReceipts = new WeakMap<FollowerEconomicRecoveryState, FollowerClaimReadReceipt>();

function retainFollowerClaimReadReceipt(prepared: FollowerEconomicPreparation): FollowerClaimReadReceipt {
  const { recovery, preview } = prepared;
  const verify = recovery.native.observeClaimCredit;
  if (!verify || !preview.localId || !preview.wireDigest32) throw refused();
  const receipt = Object.freeze({ request: prepared.ltcRequest, txid: preview.localId, wireDigest: preview.wireDigest32, verify });
  followerEconomicClaimReceipts.set(recovery, receipt);
  return receipt;
}

export type FollowerClaimCredit =
 | Readonly<{state:'unknown';reason:'evidence-unavailable'|'verification-refused'}>
 | Readonly<{state:'waiting'|'verified';transaction32:string;receivedAtoms:string;feeAtoms:string;confirmations:number;minimumConfirmations:number;chainTrust:'selected-backend-node';chainworkVerified:false;financialAuthority:false}>;
/** Read only: the genuine native actor supplies both graph and retained signed-claim identity. */
export function observeFollowerClaimCredit(host:ProtocolBridgeHost):Promise<FollowerClaimCredit> {
  const recovery=economicRecoveryForAction(host);
  if(recovery.busy)throw refused();
  const terms=economicTerms(recovery.original), action=terms.action(), native=recovery.native;
  if(action.kind!=='observe-claim-credit')throw refused();
  economicAction(recovery.original,action);
  let receipt=followerEconomicClaimReceipts.get(recovery);
  if(!receipt){
    // A restored archive can establish a receipt only if it contains the signed claim.
    const captured=captureFollowerRecoveryAction(host,'dispatch-claim');
    const prepared=followerEconomicPreparations.get(captured.reference);
    if(!prepared||prepared.recovery!==recovery)throw refused();
    receipt=retainFollowerClaimReadReceipt(prepared);
  }
  const pinned=receipt;
  const checkReceipt=()=>{
    economicAction(recovery.original,action);action.assertCurrent();terms.transport.assertCurrent();
    const child=owner(recovery.host);
    if(child.stopped||child.admission.signal.aborted||child.recoveryGroup?.original!==recovery.original||
      economicRecoveryForAction(host)!==recovery||followerEconomicClaimReceipts.get(recovery)!==pinned||
      native.observeClaimCredit!==pinned.verify)throw refused();
    if(!child.grant)throw refused();
    child.supervisor.assertPublicReceiptOwner(child.grant);
  };
  recovery.busy=true;
  try { return ownedFollowerJob(recovery.original,async()=>{
    try {
      const joined=followerEconomicSignal(terms.transport.signal,action.signal);
      try {
      const terminals=ownFollowerWatchTerminals(recovery.original,terminal=>terms.transport.trackTerminal(terminal));
      const current=()=>{checkReceipt();if(joined.signal.aborted)throw refused();};
      const scope:SettlementTransportScope={...terms.transport,signal:joined.signal,trackTerminal:terminal=>terminals.trackTerminal(terminal),assertCurrent:current};
      let response:Awaited<ReturnType<typeof transportLtc>>|undefined,primary:unknown;
      try{current();response=await transportLtc(scope,followerJson(pinned.request) as unknown as LtcEvidenceRequest);current();}catch(error){primary=error;}
      const terminal=await terminals.finish();if(!terminal){const cleanup=followerWatchRefusal(recovery.original);throw new AggregateError([...(primary?[primary]:[]),cleanup],'Follower claim observation I/O retirement unknown');}
      if(primary)throw primary; current();
      if(!response||response.error||!response.data)return Object.freeze({state:'unknown' as const,reason:'evidence-unavailable' as const});
      try{
        const value=settlementObject(followerJson(pinned.verify.call(native,JSON.stringify(response.data))),['schema','kind','status','transaction32','wireDigest32','receivedAtoms','feeAtoms','confirmations','minimumConfirmations','chainTrust','chainworkVerified','financialAuthority']);
        if(value.schema!==1||value.kind!=='follower-ltc-claim-credit'||!['waiting','verified'].includes(String(value.status))
          ||value.transaction32!==pinned.txid||value.wireDigest32!==pinned.wireDigest
          ||typeof value.receivedAtoms!=='string'||! /^[1-9][0-9]*$/.test(value.receivedAtoms)
          ||typeof value.feeAtoms!=='string'||! /^[1-9][0-9]*$/.test(value.feeAtoms)
          ||!Number.isSafeInteger(value.confirmations)||Number(value.confirmations)<0||value.minimumConfirmations!==6
          ||(value.status==='verified')!==(Number(value.confirmations)>=6)||value.chainTrust!=='selected-backend-node'
          ||value.chainworkVerified!==false||value.financialAuthority!==false)throw refused();
        current();return Object.freeze({state:value.status as 'waiting'|'verified',transaction32:value.transaction32 as string,
          receivedAtoms:value.receivedAtoms,feeAtoms:value.feeAtoms,confirmations:value.confirmations as number,minimumConfirmations:6,
          chainTrust:'selected-backend-node' as const,chainworkVerified:false as const,financialAuthority:false as const});
      }catch{current();return Object.freeze({state:'unknown' as const,reason:'verification-refused' as const});}
      }finally{joined.close();}
    }finally{recovery.busy=false;}
  }); } catch(error){recovery.busy=false;throw error;}
}

export function claimFollowerRecoveryAction(host:ProtocolBridgeHost,capability:unknown,action:string,bindingDigest32:string):object {
  const saved=capability&&typeof capability==='object'?followerEconomicCapabilities.get(capability):undefined;
  const recovery=economicRecovery(host);
  if(!saved||saved.consumed||saved.prepared.recovery!==recovery||saved.prepared.preview.action!==action||saved.prepared.preview.bindingDigest32!==bindingDigest32)throw refused();
  economicCurrent(saved.prepared,saved.action);saved.consumed=true;
  const grant=Object.freeze({type:'follower-recovery-action-grant'});
  followerEconomicGrants.set(grant,{...saved,host,dispatched:false});return grant;
}
function economicGrant(host:ProtocolBridgeHost,grant:unknown):FollowerEconomicGrant {
  const saved=grant&&typeof grant==='object'?followerEconomicGrants.get(grant):undefined;
  if(!saved||saved.host!==host||saved.prepared.recovery!==economicRecovery(host))throw refused();
  economicCurrent(saved.prepared,saved.action);return saved;
}
export function observeFollowerRecoveryAction(host:ProtocolBridgeHost,grant:unknown):void {economicGrant(host,grant);}
function followerEconomicSignal(parent:AbortSignal,action:AbortSignal):Readonly<{signal:AbortSignal;close():void}> {
  const controller=new AbortController(),signals=parent===action?[parent]:[parent,action],attached:AbortSignal[]=[];
  const abort=()=>controller.abort();
  try{
    for(const signal of signals){signal.addEventListener('abort',abort,{once:true});attached.push(signal);if(signal.aborted)controller.abort();}
  }catch(error){controller.abort();for(const signal of attached)signal.removeEventListener('abort',abort);throw error;}
  return Object.freeze({signal:controller.signal,close(){controller.abort();for(const signal of attached)signal.removeEventListener('abort',abort);}});
}
async function economicIo<T>(host:ProtocolBridgeHost,grant:unknown,work:(scope:SettlementTransportScope)=>Promise<T>):Promise<T> {
  const saved=economicGrant(host,grant),original=saved.prepared.recovery.original,terms=economicTerms(original);
  return ownedFollowerJob(original,async()=>{
    const joined=followerEconomicSignal(terms.transport.signal,saved.action.signal);
    try{
      const terminals=ownFollowerWatchTerminals(original,terminal=>terms.transport.trackTerminal(terminal));
      const scope:SettlementTransportScope={...terms.transport,signal:joined.signal,trackTerminal:terminal=>terminals.trackTerminal(terminal),assertCurrent(){
        economicGrant(host,grant);terms.transport.assertCurrent();economicGrant(host,grant);if(joined.signal.aborted)throw refused();
      }};
      let result:T|undefined,failed=false,primary:unknown;
      try{result=await work(scope);}catch(error){failed=true;primary=error;}
      const terminal=await terminals.finish();
      if(!terminal){const cleanup=followerWatchRefusal(original);throw new AggregateError([...(failed?[primary]:[]),cleanup],'Follower recovery I/O terminal ownership unknown');}
      if(failed)throw primary;scope.assertCurrent();return result as T;
    }finally{joined.close();}
  });
}

export function observeFollowerEconomicLtc(host:ProtocolBridgeHost,grant:unknown,requestJson:string):Promise<string> {
  const saved=economicGrant(host,grant);
  if(canonicalJson(followerJson(requestJson))!==saved.prepared.ltcRequest)throw refused();
  return economicIo(host,grant,async scope=>{
    const result=await transportLtc(scope,followerJson(requestJson) as unknown as LtcEvidenceRequest);scope.assertCurrent();
    if(result.error||!result.data)throw refused();return JSON.stringify(result.data);
  });
}
export function readFollowerRecoveryWowEvidence(host:ProtocolBridgeHost,grant:unknown,requestJson:string):Promise<string> {
  const saved=economicGrant(host,grant),request=wowEconomicRequest(requestJson);
  if(canonicalJson(request)!==canonicalJson(wowEconomicRequest(saved.prepared.preview.wowRequestJson)))throw refused();
  return economicIo(host,grant,async scope=>{
    let ring:number[]|undefined;
    if(saved.prepared.preview.action==='prepare-sweep'){
      if(request.realGlobalIndex===null)throw refused();
      const sampled=await sampleSettlementWowRingIndices(scope,Number(request.realGlobalIndex));scope.assertCurrent();
      if(sampled.error||!sampled.data)throw refused();ring=sampled.data.ring_indices;
    }
    const response=await transportWow(scope,{transaction:request.transaction32,...(request.priorHeight===null?{}:{prior_tip_height:Number(request.priorHeight)}),...(ring?{ring_indices:ring}:{})});
    scope.assertCurrent();if(response.error||!response.data)throw refused();return JSON.stringify(response.data);
  });
}
export function dispatchFollowerRecoveryEffect(host:ProtocolBridgeHost,grant:unknown,kind:string,supplied:Uint8Array,wireDigest32:string,localId:string):Promise<Readonly<{schema:1;kind:string;wireDigest32:string;localId:string;outcome:'submitted'|'unknown'}>> {
  const saved=economicGrant(host,grant),kinds=new Set(['claim','swipe','wow-sweep','refund']);
  if(!kinds.has(kind)||![`dispatch-${kind}`,`retry-${kind}`].includes(saved.prepared.preview.action)||saved.dispatched)throw refused();
  const wire=copyBytes(supplied,1,kind==='wow-sweep'?1_000_000:100_000);
  try{
    followerHash(wireDigest32);followerHash(localId);
    if(wireDigest32!==saved.prepared.preview.wireDigest32||localId!==saved.prepared.preview.localId||bytesToHex(sha256(wire))!==wireDigest32)throw refused();
    saved.dispatched=true;
    return economicIo(host,grant,async scope=>{
      scope.assertCurrent();
      const response=kind==='wow-sweep'?await broadcastSettlementWow(scope,wire):await broadcastSettlementLtc(scope,wire,localId);
      scope.assertCurrent();return Object.freeze({schema:1 as const,kind,wireDigest32,localId,outcome:!response.error&&response.data?'submitted' as const:'unknown' as const});
    }).finally(()=>wire.fill(0));
  }catch(error){wire.fill(0);throw error;}
}

export function executeFollowerRecoveryAction(host:ProtocolBridgeHost,reference:FollowerRecoveryPreparedAction):Promise<string> {
  const prepared=followerEconomicPreparations.get(reference),recovery=economicRecoveryForAction(host);
  if(recovery.original.restoredFollower?.receiptOnly||!prepared||prepared.used||prepared.recovery!==recovery||recovery.busy)throw refused();
  const action=economicTerms(recovery.original).action();economicCurrent(prepared,action);
  if(recovery.native.metadata()!==prepared.metadata)throw refused();prepared.used=true;recovery.busy=true;
  const capability=Object.freeze({type:'follower-recovery-action-capability'});
  followerEconomicCapabilities.set(capability,{prepared,action,consumed:false});
  return ownedFollowerJob(recovery.original,async()=>{
    try{
      const native=recovery.native,name=prepared.preview.action;
      let result:string;
      if(name==='observe-deposit'&&native.observeDeposit)result=await native.observeDeposit(capability);
      else if(name==='prepare-claim'&&native.prepareClaim&&prepared.frame)result=await native.prepareClaim(capability,prepared.frame);
      else if(name==='prepare-swipe'&&native.prepareSwipe)result=await native.prepareSwipe(capability);
      else if(name==='prepare-refund'&&native.prepareRefund)result=await native.prepareRefund(capability);
      else if(name==='prepare-sweep'&&native.prepareSweep)result=await native.prepareSweep(capability);
      else if(name==='sign-sweep'&&native.signSweep)result=await native.signSweep(capability);
      else if(name.startsWith('dispatch-')&&native.dispatchPreparedRecovery)result=await native.dispatchPreparedRecovery(capability,name.slice('dispatch-'.length));
      else if(name.startsWith('retry-')&&native.dispatchPreparedRecovery)result=await native.dispatchPreparedRecovery(capability,name);
      else throw refused();
      economicCurrent(prepared,action);if(!followerEconomicCapabilities.get(capability)?.consumed)throw refused();
      if(typeof result!=='string'||result.length>64*1024)throw refused();
      if(name==='dispatch-claim'||name==='retry-claim')retainFollowerClaimReadReceipt(prepared);
      return result;
    }catch(error){stop(recovery.original);throw error;}
    finally{followerEconomicCapabilities.delete(capability);prepared.frame?.fill(0);recovery.busy=false;}
  });
}
