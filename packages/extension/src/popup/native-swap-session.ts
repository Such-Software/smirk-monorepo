/// <reference path="../../../core/src/internal/native-first-leader-platform.d.ts" />
/** Wallet-scoped ownership above route mounting. Public views contain no execution handles. */
import {MAX_NATIVE_SETTLEMENT_BACKUP_BYTES} from '../../../core/dist/swaps/basicswap/settlement-backup-format.js';
import {prepareSwapXmrDecoys} from './xmr-decoy-prefetch';
import { assertNativeEvidenceSupport, type NativeEvidenceBackendRefusal } from './native-evidence-backend';
import { LEGACY_NATIVE_CHAIN_PAIR, nativePairFromAssets, nativeChainPair, nativePairCompletionBudgetSeconds, type NativeChainPair, type NativeUtxoAsset, type NativePrivacyAsset, api, chainProviders, BACKEND_CONFIG_KEY, type UnlockedWallet } from '@smirk/core';
import { settlementBackendIdentity, smirkBackendBinding, utxoProviderGeneration, type SettlementRecoverySummaryResult } from '@smirk/core/internal/wallet-authority';
import type { NativeSwapAvailability, NativeSwapNotice, NativeSwapBackupFileView, NativeSwapSettlementResult, NativeSwapSettlementRequest, NativeSwapSettlementActionName } from '@smirk/ui';
import { backendScope, type BackendScope } from './backend-generation';
import { storage, walletKeystore } from './singletons';
import { isActionPopup } from './surface';
import { swapSuspendsOnBlur } from './swap-focus-policy';
import {activePrivateBrowserCandidate} from '../../../core/dist/internal/native-private-browser-candidate.js';
import { NativeMakerRelay, nativeMakerRelaySelection } from './native-maker-relay';
import { NativeFollowerCoordinator, NativeFollowerCoordinatorRefusal, type NativeFollowerView, type NativeFollowerIo } from './native-follower-coordinator';
import {NativeFollowerRecoveryController,type NativeFollowerRecoveryView} from './native-follower-recovery-controller';
import type {FollowerEconomicAction} from '../../../core/dist/swaps/basicswap/protocol-bridge-host.js';
import { followerPollDelay, sessionAutoStep } from './native-follower-progress';
import { nativeFollowerTransport } from './native-follower-transport';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { type NativeMakerCoordinator, type NativeMakerView } from './native-maker-coordinator';
import { FIRST_ORIGINAL_LEADER_SURFACE } from '@smirk/internal/native-first-leader-platform';
import { historicalLeaderPresentation,refreshHistoricalLeaderPresentation,dispatchHistoricalLeaderSettlement,ordinaryLeaderPresentation,refreshOrdinaryLeaderPresentation,dispatchOrdinaryLeaderSettlement,createFirstDesktopLeaderMaker, readFirstDesktopLeaderTerms, createFirstNativeLeaderMaker, firstNativeLeaderMakerPresentation, readFirstNativeLeaderTerms, type FirstNativeLeaderMakerTerms, exportFirstNativeLeaderPublicCase, type FirstNativeLeaderPublicCase, exportOrdinaryMakerPublicOffer, createNativeMaker, listNativeSettlementSummaries, openNativeSettlement, openNativeFundedSettlement, openSyntheticFundedSettlementQualification, captureSyntheticSettlementHistoricalSession, observeOwnedHistoricalRecipient, type NativeFundedRecipientView,
  inspectNativeFollowerOffer, createInitialActiveOwnedFollower, ordinaryPublicNativeSource, openPrivateAliceP8FundedContinuation, observeOwnedHistoricalLeaderClaim, ProtocolOwnerRefusal, inspectPrivateRetainedHistory, privateRetainedHistoryPreflightAvailable, type PrivateRetainedHistoryResult, type BackupPreparationRefusal, type NativeFollowerOffer, type OwnedInitialActiveFollowerHandle, type OwnedJournalProposal, type OwnedSettlementHandle } from './protocol-owner';
import { NATIVE_SWAP_DISCOVERY_RECIPIENT, readNativeSwapSourcePolicy, readNativeSwapRecoverySourcePolicy } from './native-swap-policy';
import { makerSettlementRequest, makerSettlementViewContext, makerSettlementContext, assertMakerSettlementContext, NativeMakerSettlementPolicyRefusal, type MakerSettlementViewContext } from './native-maker-settlement-policy';
import { nativeSwapSettlementView } from './native-swap-settlement-view';
import {inspectNativeReverseOffer,createNativeReverseMaker,createNativeReverseRequester,ordinaryReverseLeaderPresentation,refreshOrdinaryReverseLeaderPresentation,dispatchOrdinaryReverseLeaderSettlement,type NativeReverseMakerProposal,type NativeReverseOffer} from './protocol-owner';
import {NativeReverseMakerCoordinator,NativeReverseRequesterCoordinator,type NativeReverseMakerView,type NativeReverseRequesterView,type NativeReverseMakerOwner,type NativeReverseRequesterOwner,type NativeReverseLeaderContinuation} from './native-reverse-coordinators';
import {NativeReverseLeaderCoordinator,type NativeReverseLeaderView} from './native-reverse-leader-coordinator';
import {nativeReverseRequesterTransport,nativeReverseOwnerTransport,type NativeReverseTransportScope} from './native-reverse-transport';
import {NativeReverseRefusal,type ReverseRelayIo} from './native-reverse-coordinator-base';
import {readNativeReverseSourcePolicy} from './native-reverse-source';
import {currentNativePrechargeIdentityAdmission} from './native-precharge-identity';
import {configuration as nativeProductConfiguration} from '@smirk/internal/native-swap-product-config';
import {currentOrdinaryFollowerAdmission,currentHistoricalFollowerSupport} from './native-ordinary-follower-source';
import {ORDINARY_LEADER_BUILD_SURFACE,currentOrdinaryLeaderAdmission,currentHistoricalLeaderSupport} from './native-ordinary-leader-source';
import {currentOrdinaryReverseMakerAdmission,currentHistoricalReverseMakerSupport,currentOrdinaryReverseRequesterAdmission,currentHistoricalReverseRequesterSupport} from '../../../core/dist/internal/native-ordinary-reverse-admission.js';
import type {ReverseMakerAction,ReverseRequesterAction} from './native-reverse-panels';
import type {ReverseLeaderAction} from './native-reverse-leader-panel';

type NativePublicPairDirection = `${Capitalize<NativeUtxoAsset>}For${Capitalize<NativePrivacyAsset>}` | `${Capitalize<NativePrivacyAsset>}For${Capitalize<NativeUtxoAsset>}`;

export interface OrdinaryPublicStockCase {
 readonly schema:1;readonly kind:'native-ordinary-stock-case';readonly role:'forward-requester-follower'|'forward-maker-leader'|'reverse-requester-leader'|'reverse-maker-follower';
 readonly direction:NativePublicPairDirection;readonly offer:NativeFollowerOffer|NativeReverseOffer;readonly phase:string;
 readonly economicAmounts:Readonly<{ltcAtoms:string;wowAtoms:string}>;readonly submittedBid:Readonly<{id28:string;eventId32:string;frameDigest32:string}>|null;readonly acceptedBid:Readonly<{id28:string;frameDigest32:string}>|null;readonly walletFingerprint:string;readonly backendIdentity32:string;
 readonly relayUrls:readonly string[];readonly source:Awaited<ReturnType<typeof ordinaryPublicNativeSource>>['source'];readonly clientSourceCommit40:string;
 readonly financialAuthority:false;readonly stockReceiptVerified:false;
}

export interface OrdinaryFollowerClaimObservation {
 readonly schema:1;readonly kind:'native-ordinary-follower-claim-observation';readonly role:'forward-requester-follower';readonly direction:NativePublicPairDirection;
 readonly offerId28:string;readonly offerEventId32:string;readonly observation:ReturnType<NativeFollowerCoordinator['publicForwardClaimObservation']>;
 readonly walletFingerprint:string;readonly backendIdentity32:string;readonly relayUrls:readonly string[];readonly source:OrdinaryPublicStockCase['source'];readonly clientSourceCommit40:string;
 readonly financialAuthority:false;readonly stockReceiptVerified:false;readonly completedStockCustody:false;
}

type Recovery = SettlementRecoverySummaryResult | Readonly<{ state: 'not-loaded' | 'loading' }>;
export interface NativeSwapSessionView {
  readonly scopeKey: string;
  readonly revision: number;
  readonly closed: boolean;
  readonly busy: boolean;
  readonly backendLabel: string;
  readonly backendIdentity32: string;
  readonly availability: NativeSwapAvailability;
  readonly settlementPreparation:'available'|'unavailable';
  readonly settlementActions:readonly NativeSwapSettlementActionName[];
  readonly firstMaker?:Readonly<{terms:FirstNativeLeaderMakerTerms;availability:NativeSwapAvailability;active:boolean}>|null;
  readonly maker: NativeMakerView | null;
  readonly reverseMaker:NativeReverseMakerView|null;
  readonly reverseMakerMaxFeeAtoms:string|null;
  readonly reverseRequester:NativeReverseRequesterView|null;
  readonly reverseLeader:NativeReverseLeaderView|null;
  readonly reverseOffers:readonly NativeReverseOffer[];
  readonly reverseAvailability:Readonly<{maker:boolean;requester:boolean}>;
  /** Public recorder restriction only. It never authorizes protocol work. */
  readonly captureCase32:string|null;
  readonly publicFollowerClaimAvailable:boolean;
  readonly taker:NativeFollowerView|null;
  readonly followerRecovery:NativeFollowerRecoveryView|null;
  readonly takerAvailability:'available'|'unavailable'|'needs-full-unlock'|'needs-persistent-window'|'needs-duration';
  readonly offers:readonly NativeFollowerOffer[];
  /** The active taker's own agreed terms, copied when the trade started. Discovery expiry never changes them. */
  readonly sessionContinuation?: boolean;
  readonly fundingContinuation?: boolean;
  readonly continuationPaused?: boolean;
  readonly takerTerms:NativeTakerTerms|null;
  readonly offerScan:'idle'|'scanning'|'elapsed'|'closed'|'unknown'|'limit';
  readonly settlement: NativeSwapSettlementResult;
  readonly wowDepositCandidates:readonly string[];
  readonly fundedRecovery: Readonly<{id:string;result:NativeFundedRecipientView|Readonly<{state:'checking'}>}>|null;
  readonly privateContinuationAvailable:boolean;
  readonly privateRetainedHistory?:Readonly<{result:PrivateRetainedHistoryResult|null}>;
  readonly privateContinuation:Readonly<{id:string;claim:Awaited<ReturnType<typeof observeOwnedHistoricalLeaderClaim>>|null;recipient:NativeFundedRecipientView|null}>|null;
  readonly privateDepositObservation:Readonly<{state:'verified'|'waiting'|'unknown';transaction32:string;session32:string;graphDigest32:string;checkpointDigest32:string;minimumConfirmations:10;trust:'untrusted-selected-backend-hint'|'native-deposit-admission'|'unknown';nativeVerificationRequired:boolean;verified:boolean;canFund:false;financialAuthority:false}>|null;
  readonly backupFile: NativeSwapBackupFileView;
  readonly backupPreparationRefusal?: BackupPreparationRefusal;
  readonly recoveries: Recovery;
  readonly relays: readonly string[];
  readonly proposal: OwnedJournalProposal | null;
  readonly notice: NativeSwapNotice | null;
}
/** Display copy of the trade the taker entered. Grants no authority. */
export interface NativeTakerTerms {
  readonly digest32:string|null;
  /** The taker pays the privacy coin and receives the UTXO coin in both forward and reverse-maker flows. */
  readonly payPrivacyAtoms:string; readonly receiveUtxoAtoms:string;
  readonly offerValidUntil:number|null;
  /** Unix seconds. The session refuses every step, funding included, at or after this time. */
  /** Only an independently verified deposit cutoff can be displayed as a funding deadline. */
  readonly fundingDeadline:number|null;
}
export interface NativeTakerContext {readonly scopeKey:string;readonly revision:number}
export type NativeTakerAction='prepare-connect'|'publish-connect'|'accept-ack'|'prepare-bid'|'publish-bid'|'verify-accept'|'prepare-msg3'|'publish-msg3'
 |'listen'|'stop-listening'|'retain-lock'|'prepare-recovery'|'prepare-file'|'verify-file'|'prepare-deposit'|'broadcast-deposit'|'reconcile-deposit'
 |'observe-deposit'|'prepare-claim'|'dispatch-claim'|'observe-claim-credit'|'prepare-swipe'|'dispatch-swipe'|'prepare-sweep'|'sign-sweep'|'dispatch-wow-sweep'|'resume';
type ForwardTakerCapture=Readonly<{digest32:string;eventId32:string;offer:NativeFollowerOffer;owner:OwnedInitialActiveFollowerHandle;coordinator:NativeFollowerCoordinator;historicalIdentity:string;source:Awaited<ReturnType<typeof ordinaryPublicNativeSource>>}>;
const takerActions=new Set<NativeTakerAction>(['prepare-connect','publish-connect','accept-ack','prepare-bid','publish-bid','verify-accept','prepare-msg3','publish-msg3','listen','stop-listening','retain-lock','prepare-recovery','prepare-file','verify-file','prepare-deposit','broadcast-deposit','reconcile-deposit','observe-deposit','prepare-claim','dispatch-claim','observe-claim-credit','prepare-swipe','dispatch-swipe','prepare-sweep','sign-sweep','dispatch-wow-sweep','resume']);
export class NativeSwapSessionRefusal extends Error {
  constructor(readonly cause: 'changed' | 'closed' | 'busy' | 'unavailable' | 'custody' | 'surface' | 'phase' | 'record' | 'outcome-unknown') {
    super(`Native swap session refused: ${cause}.`);
  }
}
const refuse = (cause: ConstructorParameters<typeof NativeSwapSessionRefusal>[0]): never => { throw new NativeSwapSessionRefusal(cause); };

const syntheticHistoricalSessions=new WeakMap<NativeSwapSession,Readonly<{id:string;check():void}>>();
/** Fixed synthetic controller only; the normal constructor never auto-detects a qualification. */
export async function createSyntheticHistoricalSettlementSession(wallet:UnlockedWallet):Promise<NativeSwapSession>{
  const scope=await captureSyntheticSettlementHistoricalSession(wallet);scope.check();
  const session=new NativeSwapSession(wallet);
  try{scope.check();syntheticHistoricalSessions.set(session,scope);session.view();return session;}
  catch(error){await session.close();throw error;}
}
/** Construct only for the actual unlocked wallet; construction performs no storage or service reads. */
export class NativeSwapSession {
  readonly #wallet: UnlockedWallet;
  readonly pair:Readonly<NativeChainPair>;
  readonly #walletSignal: AbortSignal;
  readonly #walletGeneration: number;
  readonly #backend: BackendScope;
  readonly #backendGeneration: number;
  readonly #provider:ReturnType<typeof chainProviders.utxo>;
  readonly #providerEpoch:number|undefined;
  readonly #providerBinding:ReturnType<typeof smirkBackendBinding>;
  readonly #style: ReturnType<typeof api.getWalletApiStyle>;
  readonly #controller = new AbortController();
  readonly #scopeKey = crypto.randomUUID();
  readonly #listeners = new Set<(view: NativeSwapSessionView) => void>();
  readonly #jobs = new Set<Promise<unknown>>();
  readonly #cleanups = new Set<Promise<void>>();
  #cleanupFailed = false;
  #lastWall = Date.now();
  #lastMono = performance.now();
  #walletExpiry: number | undefined;
  #monoUntil = Infinity;
  readonly #removeBackendListener: () => void;
  #removeMakerListener: (() => void) | undefined;
  #maker: NativeMakerCoordinator | undefined;
  #reverseMaker:NativeReverseMakerCoordinator|undefined;
  #reverseRequester:NativeReverseRequesterCoordinator|undefined;
  #reverseLeader:NativeReverseLeaderCoordinator|undefined;
  #reverseLeaderOwner:NativeReverseLeaderContinuation|undefined;
  #reverseMakerOwner:NativeReverseMakerOwner|undefined;
  #reverseMakerMaxFee:string|undefined;
  #reverseRequesterOwner:NativeReverseRequesterOwner|undefined;
  #removeReverseMakerListener:(()=>void)|undefined;
  #removeReverseRequesterListener:(()=>void)|undefined;
  #removeReverseLeaderListener:(()=>void)|undefined;
  readonly #reverseOffers=new Map<string,{offer:NativeReverseOffer;wire:Uint8Array}>();
  #firstCaseOwner: NativeMakerCoordinator | undefined;
  #firstCaseKind:'browser'|'desktop'|undefined;
  #taker:NativeFollowerCoordinator|undefined;
  #forwardTakerCapture:ForwardTakerCapture|undefined;
  #reverseRequesterOffer:NativeReverseOffer|undefined;
  #followerRecovery:NativeFollowerRecoveryController|undefined;
  #removeFollowerRecoveryListener:(()=>void)|undefined;
  #removeTakerListener:(()=>void)|undefined;
  readonly #offers=new Map<string,{offer:NativeFollowerOffer;wire:Uint8Array}>();
  readonly #offerInspections=new Set<Promise<void>>();
  #scanner:NativeMakerRelay|undefined; #scannerAbort:AbortController|undefined;
  #offerScan:NativeSwapSessionView['offerScan']='idle';
  #settlement: OwnedSettlementHandle | undefined;
  // Separate from #settlement: this handle never enters the effect-dispatch route.
  #fundedRecovery: OwnedSettlementHandle | undefined;
  #fundedRecoveryView: NativeSwapSessionView['fundedRecovery']=null;
  #privateContinuation:NativeSwapSessionView['privateContinuation']=null;
  #privateRetainedHistory:Readonly<{result:PrivateRetainedHistoryResult;revision:number}>|null=null;
  #retainedHistoryController:AbortController|undefined;
  #privateDepositObservation:NativeSwapSessionView['privateDepositObservation']=null;
  #revision = 0;
  #busy = false;
  #foregroundJobs = 0;
  #recoveries: Recovery = Object.freeze({ state: 'not-loaded' });
  #depositDiscoveryRevision:number|undefined;
  #settlementView: NativeSwapSettlementResult = Object.freeze({ state: 'unavailable', reason: 'not-prepared' });
  #backupFile: NativeSwapBackupFileView = Object.freeze({ phase: 'unavailable', platform: null });
  #relays: readonly string[] = Object.freeze([]);
  #proposal: OwnedJournalProposal | null = null;
  #takerTerms:Readonly<{coordinator:NativeFollowerCoordinator;terms:NativeTakerTerms}>|undefined;
  #authorizedFollower: NativeFollowerCoordinator | undefined;
  #continuationTimer: ReturnType<typeof setTimeout> | undefined;
  #continuationRunning = false;
  #continuationPaused = false;
  #notice: NativeSwapNotice | null = null;
  #backupPreparationFailure: Readonly<{handle:OwnedSettlementHandle;case32:string;refusal:BackupPreparationRefusal}> | undefined;
  #closing: Promise<void> | undefined;
  readonly #revoked = () => { void this.close().catch(() => {}); };
  readonly #resumeContinuation = () => {
    if (this.#taker && !this.#closing) this.#scheduleContinuation(this.view());
  };
  readonly #blur = () => { if (!swapSuspendsOnBlur()) return; void this.suspendForeground().catch(() => { this.#notice = 'outcome-unknown'; this.#revoked(); }); };
  readonly #hidden = () => { if (document.visibilityState !== 'visible') this.#blur(); };

  constructor(wallet: UnlockedWallet,pair:Readonly<NativeChainPair>=LEGACY_NATIVE_CHAIN_PAIR) {
    const selected=nativePairFromAssets(pair.utxo,pair.privacy);
    if(Object.keys(selected).some(key=>pair[key as keyof NativeChainPair]!==selected[key as keyof NativeChainPair]))throw new NativeSwapSessionRefusal('record');
    this.pair=selected;Object.defineProperty(this,'pair',{writable:false,configurable:false});
    walletKeystore.assertUnlockedWallet(wallet);
    this.#walletExpiry = wallet.sessionExpiresAtMs;
    if (this.#walletExpiry !== undefined) this.#monoUntil = this.#lastMono + this.#walletExpiry - this.#lastWall;
    this.#wallet = wallet; this.#walletSignal = walletKeystore.captureSessionSignal(wallet);
    this.#walletGeneration = walletKeystore.captureSessionGeneration();
    this.#provider=chainProviders.utxo(this.pair.utxo);this.#providerEpoch=utxoProviderGeneration(chainProviders,this.pair.utxo);this.#providerBinding=smirkBackendBinding(this.#provider);
    this.#backend = backendScope(api); this.#backendGeneration = api.getBackendGeneration(); this.#style = api.getWalletApiStyle();
    this.#removeBackendListener = storage.subscribe(key => { if (key === BACKEND_CONFIG_KEY) this.#revoked(); });
    this.#walletSignal.addEventListener('abort', this.#revoked, { once: true });
    if (typeof window !== 'undefined') { window.addEventListener('blur', this.#blur); window.addEventListener('focus', this.#resumeContinuation); }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.#hidden);
    this.#check();
  }
  #check(): void {
    if (this.#closing || this.#controller.signal.aborted) return refuse('closed');
    try {
      walletKeystore.assertUnlockedWallet(this.#wallet);syntheticHistoricalSessions.get(this)?.check();
      const now = Date.now(), mono = performance.now();
      if (!Number.isSafeInteger(now) || now < this.#lastWall || !Number.isFinite(mono) || mono < this.#lastMono
        || mono >= this.#monoUntil || (this.#walletExpiry !== undefined && (!Number.isSafeInteger(this.#walletExpiry) || now >= this.#walletExpiry)))
        return refuse('changed');
      this.#lastWall = now; this.#lastMono = mono;
      if (this.#walletSignal.aborted || walletKeystore.captureSessionGeneration() !== this.#walletGeneration
        || walletKeystore.captureSessionSignal(this.#wallet) !== this.#walletSignal || !this.#backend.current()
        || api.getBackendGeneration() !== this.#backendGeneration || api.getWalletApiStyle() !== this.#style
        ||chainProviders.utxo(this.pair.utxo)!==this.#provider||this.#providerEpoch===undefined||utxoProviderGeneration(chainProviders,this.pair.utxo)!==this.#providerEpoch
        ||this.#provider.asset!==this.pair.utxo||!this.#providerBinding||this.#providerBinding.asset!==this.pair.utxo||smirkBackendBinding(this.#provider)!==this.#providerBinding||this.#providerBinding.client!==api) return refuse('changed');
    } catch { this.#revoked(); return refuse('changed'); }
  }
  #matchesPair(proposal:{coin_from:unknown;coin_to:unknown},utxoFirst:boolean):boolean {
    try{const selected=nativeChainPair(proposal.coin_from,proposal.coin_to);return selected.pair===this.pair&&selected.utxoFirst===utxoFirst;}catch{return false;}
  }
  #publicDirection(proposal:{coin_from:unknown;coin_to:unknown},utxoFirst:boolean):NativePublicPairDirection {
    if(!this.#matchesPair(proposal,utxoFirst))return refuse('record');
    const selected=nativeChainPair(proposal.coin_from,proposal.coin_to).pair;
    const capitalize=(value:string)=>value[0]!.toUpperCase()+value.slice(1);
    return `${capitalize(utxoFirst?selected.utxo:selected.privacy)}For${capitalize(utxoFirst?selected.privacy:selected.utxo)}` as NativePublicPairDirection;
  }
  #availability(): NativeSwapAvailability {
    if (this.#closing || readNativeSwapSourcePolicy(this.pair).makerAuthoring !== 'available') return Object.freeze({ state: 'unavailable' });
    if (isActionPopup()) return Object.freeze({ state: 'needs-persistent-window' });
    if (!(this.#wallet.seed instanceof Uint8Array) || this.#wallet.seed.length !== 64) return Object.freeze({ state: 'needs-full-unlock' });
    return Object.freeze({ state: 'ready' });
  }
  #hasReverse():boolean{return Boolean(this.#reverseMaker||this.#reverseRequester||this.#reverseLeader);}
  #captureCase():string|null{
    if(this.#closing||this.#busy||this.#foregroundJobs||this.#firstCaseOwner)return null;
    try{this.#check();const valid=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)&&/[1-9a-f]/.test(value);
      if(this.#reverseMaker&&this.#reverseMakerOwner){const parent=this.#reverseMaker,owner=this.#reverseMakerOwner,child=this.#taker,view=parent.view();
        if(!readNativeReverseSourcePolicy(this.pair).historicalMaker||view.busy||view.foregroundSuspended||view.phase==='closed'||child?.view().foregroundSuspended||child?.view().busy)return null;
        const first=owner.transportBinding(),id=first.offerEventId32;if(!valid(id)||!view.deliveries.some(row=>row.stage==='offer'&&row.eventId===id&&row.outcome==='submitted'))return null;
        this.#check();const second=owner.transportBinding(),after=parent.view();if(this.#reverseMaker!==parent||this.#reverseMakerOwner!==owner||this.#taker!==child||child?.view().busy||child?.view().foregroundSuspended||second.offerEventId32!==id||after.busy||after.foregroundSuspended||after.phase==='closed'
          ||!after.deliveries.some(row=>row.stage==='offer'&&row.eventId===id&&row.outcome==='submitted'))return null;this.#check();return id;
      }
      if(this.#reverseRequester&&this.#reverseRequesterOwner){const parent=this.#reverseRequester,owner=this.#reverseRequesterOwner,child=this.#reverseLeader,view=parent.view();
        if(!readNativeReverseSourcePolicy(this.pair).historicalRequester||view.busy||view.foregroundSuspended||view.phase==='closed'||child?.view().foregroundSuspended||child?.view().busy)return null;
        const first=owner.transportBinding(),id=first.offerEventId32;if(!valid(id))return null;this.#check();const second=owner.transportBinding();
        const after=parent.view();if(this.#reverseRequester!==parent||this.#reverseRequesterOwner!==owner||this.#reverseLeader!==child||child?.view().busy||child?.view().foregroundSuspended||second.offerEventId32!==id||after.busy||after.foregroundSuspended||after.phase==='closed')return null;this.#check();return id;
      }
      if(this.#taker&&this.#forwardTakerCapture){const taker=this.#taker,binding=this.#forwardTakerCapture,view=taker.view();
        if(readNativeSwapSourcePolicy(this.pair).takerAuthoring!=='available'||view.busy||view.foregroundSuspended||view.phase==='closed')return null;
        const id=taker.captureOfferEvent(binding.digest32,binding.eventId32);this.#check();const after=taker.view();return this.#taker===taker&&this.#forwardTakerCapture===binding&&!after.busy&&!after.foregroundSuspended&&after.phase!=='closed'?id:null;
      }
      if(this.#maker){const maker=this.#maker,view=maker.view(),id=view.offerEvent;
        if(readNativeSwapSourcePolicy(this.pair).makerAuthoring!=='available'||view.busy||view.foregroundSuspended||view.phase==='closed'||!valid(id)
          ||!view.deliveries.some(row=>row.stage==='offer'&&row.eventId===id&&row.outcome==='submitted'))return null;
        this.#check();const after=maker.view();return this.#maker===maker&&after.offerEvent===id&&!after.busy&&!after.foregroundSuspended&&after.phase!=='closed'
          &&after.deliveries.some(row=>row.stage==='offer'&&row.eventId===id&&row.outcome==='submitted')?id:null;
      }
    }catch{/* Unknown owner or source state never enables capture. */}return null;
  }
  #canPublicFollowerClaim():boolean {
    const taker=this.#taker,capture=this.#forwardTakerCapture;
    if(this.#closing||this.#busy||this.#foregroundJobs||!taker||!capture||this.#hasReverse())return false;
    try{this.#takerForeground();if(!currentHistoricalFollowerSupport(this.pair)||readNativeSwapSourcePolicy(this.pair).followerRecovery!=='available')return false;
      const observation=taker.publicForwardClaimObservation();return observation.offerDigest32===capture.digest32
        &&taker.captureOfferEvent(capture.digest32,capture.eventId32)===capture.eventId32;
    }catch{return false;}
  }
  #firstTerms():FirstNativeLeaderMakerTerms|null {
    if(this.pair!==LEGACY_NATIVE_CHAIN_PAIR)return null;
    const terms=FIRST_ORIGINAL_LEADER_SURFACE==='desktop'?readFirstDesktopLeaderTerms():readFirstNativeLeaderTerms();
    if(!terms||terms.walletFingerprint!==this.#wallet.fingerprint||terms.backendUrl!==this.#backend.url||terms.backendDialect!==this.#style
      ||terms.backendIdentity32!==settlementBackendIdentity(this.#backend.url,this.#style))return null;
    return terms;
  }
  #firstAvailability(terms:FirstNativeLeaderMakerTerms|null):NativeSwapAvailability {
    if(this.#closing||!terms||!readNativeSwapSourcePolicy(this.pair).productAvailable)return Object.freeze({state:'unavailable'});
    const until=Number(terms.proposal.deadline)*1000;
    if(!Number.isSafeInteger(until)||until<=Date.now()||this.#walletExpiry!==undefined&&until>this.#walletExpiry)return Object.freeze({state:'unavailable'});
    if(isActionPopup())return Object.freeze({state:'needs-persistent-window'});
    if(!(this.#wallet.seed instanceof Uint8Array)||this.#wallet.seed.length!==64)return Object.freeze({state:'needs-full-unlock'});
    return Object.freeze({state:'ready'});
  }
  #firstPresentation(handle?:OwnedSettlementHandle) {
    const maker=this.#firstCaseOwner;if(!maker||this.#maker!==maker||this.#firstCaseKind!==FIRST_ORIGINAL_LEADER_SURFACE)return refuse('changed');
    const value=firstNativeLeaderMakerPresentation(maker,handle);this.#check();
    if(this.#maker!==maker||this.#firstCaseOwner!==maker)return refuse('changed');return value;
  }
  #privateAliceAvailable():boolean {
    try{const pin=activePrivateBrowserCandidate();return !!pin&&!this.#closing&&!isActionPopup()&&ORDINARY_LEADER_BUILD_SURFACE==='browser'
      &&((this.pair.utxo==='ltc'&&this.pair.privacy==='wow')||(this.pair.utxo==='btc'&&this.pair.privacy==='xmr'))
      &&pin.initial.source.algorithmId===`BasicSwap/${this.pair.utxo.toUpperCase()}-${this.pair.privacy.toUpperCase()}/reverse-settlement/v1`
      &&this.#wallet.fingerprint===pin.walletFingerprint&&readNativeReverseSourcePolicy(this.pair).historicalRequester;}
    catch{return false;}
  }
  #privateRetainedHistoryAvailable():boolean {
    return this.#privateAliceAvailable()&&this.pair.utxo==='ltc'&&this.pair.privacy==='wow'
      &&!this.#foregroundJobs&&this.#reverseFree()&&privateRetainedHistoryPreflightAvailable();
  }
  #settlementPolicy(handle?:OwnedSettlementHandle) {
    if(this.#reverseLeaderOwner)return ordinaryReverseLeaderPresentation(this.#reverseLeaderOwner,handle);
    if(!this.#firstCaseOwner){if(handle&&!this.#maker)return historicalLeaderPresentation(handle);return ordinaryLeaderPresentation(this.#maker??undefined,handle);}
    const value=this.#firstPresentation(handle);
    return {settlementPreparation:'available' as const,settlementActions:value.settlementActions};
  }
  view(): NativeSwapSessionView {
    if (!this.#closing) { try { this.#check(); } catch { /* Closed public state remains inspectable. */ } }
    return this.#snapshot();
  }
  #currentDepositCandidates():readonly string[] {
    if(this.#closing||this.#busy||this.#depositDiscoveryRevision!==this.#revision){
      this.#settlement?.clearWowDepositCandidates?.();return Object.freeze([]);
    }
    return this.#settlement?.wowDepositCandidates?.()??Object.freeze([]);
  }
  #snapshot(): NativeSwapSessionView {
    const maker = this.#maker?.view() ?? null;
    const firstTerms=this.#closing||maker?.phase==='closed'?null:this.#firstCaseOwner?this.#firstPresentation().terms:this.#firstTerms();
    const settlementPolicy=this.#closing||maker?.phase==='closed'?{settlementPreparation:'unavailable' as const,settlementActions:Object.freeze([])}:this.#settlementPolicy(this.#settlement);
    if (!this.#closing && this.#settlement) {
      try { this.#readBackupFile(this.#settlement); }
      catch { this.#backupFile = Object.freeze({phase: 'failed', platform: this.#backupFile.platform}); }
    }
    if (maker?.phase === 'closed' && this.#backupFile.phase !== 'unavailable')
      this.#backupFile = Object.freeze({phase: 'closed', platform: this.#backupFile.platform});
    const originalTerms=this.#taker && this.#takerTerms?.coordinator===this.#taker ? this.#takerTerms.terms : null;
    const fundingDeadline=this.#taker?.fundingDeadline;
    const takerTerms=originalTerms && fundingDeadline!=null ? Object.freeze({...originalTerms,fundingDeadline}) : originalTerms;
    const captureCase32=this.#captureCase(),failure=this.#backupPreparationFailure;
    const backupPreparationRefusal=failure&&this.#privateAliceAvailable()&&failure.handle===this.#settlement
      &&failure.case32===captureCase32?failure.refusal:undefined;
    if(failure&&!backupPreparationRefusal&&!this.#busy)this.#backupPreparationFailure=undefined;
    return Object.freeze({ scopeKey: this.#scopeKey, revision: this.#revision, closed: Boolean(this.#closing), busy: this.#busy||this.#foregroundJobs>0,
      backendLabel: this.#backend.url, backendIdentity32: settlementBackendIdentity(this.#backend.url, this.#style), availability: this.#availability(),
      settlementPreparation:settlementPolicy.settlementPreparation,settlementActions:settlementPolicy.settlementActions,
      firstMaker:firstTerms?Object.freeze({terms:firstTerms,availability:this.#firstAvailability(firstTerms),active:Boolean(this.#firstCaseOwner)}):null,
      reverseMaker:this.#reverseMaker?.view()??null,reverseMakerMaxFeeAtoms:this.#reverseMakerMaxFee??null,reverseRequester:this.#reverseRequester?.view()??null,reverseLeader:this.#reverseLeader?.view()??null,
      reverseOffers:Object.freeze(this.#closing?[]:[...this.#reverseOffers.values()].filter(row=>Number(row.offer.validUntil)>Math.floor(Date.now()/1000)).map(row=>row.offer)),
      reverseAvailability:Object.freeze({maker:this.#reverseMaker?(this.#taker?readNativeReverseSourcePolicy(this.pair).historicalMaker:this.#reverseCurrent('maker')):this.#reverseReady('maker'),
        requester:this.#reverseRequester?(this.#reverseLeader?readNativeReverseSourcePolicy(this.pair).historicalRequester:this.#reverseCurrent('requester')):this.#reverseReady('requester')}),
      captureCase32,publicFollowerClaimAvailable:this.#canPublicFollowerClaim(),
      sessionContinuation: Boolean(this.#taker),
      fundingContinuation: Boolean(this.#taker && this.#authorizedFollower === this.#taker),
      continuationPaused: Boolean(this.#taker && this.#continuationPaused),
      maker, taker:this.#taker?.view()??null,followerRecovery:this.#followerRecovery?.view()??null,takerAvailability:this.#takerAvailability(),offers:Object.freeze(this.#closing?[]:[...this.#offers.values()].filter(row=>Number(row.offer.validUntil)>Math.floor(Date.now()/1000)).map(row=>row.offer)),takerTerms,offerScan:this.#offerScan, settlement: this.#settlementView, wowDepositCandidates:this.#currentDepositCandidates(), fundedRecovery:this.#fundedRecoveryView,
      ...(this.#privateRetainedHistoryAvailable()?{privateRetainedHistory:Object.freeze({result:!this.#busy&&this.#privateRetainedHistory?.revision===this.#revision?this.#privateRetainedHistory.result:null})}:{}),
      privateContinuationAvailable:this.#privateAliceAvailable(),privateContinuation:this.#closing||!this.#settlement?null:this.#privateContinuation,
      privateDepositObservation:this.#closing||this.#busy||!this.#privateAliceAvailable()?null:this.#privateDepositObservation,backupFile: this.#backupFile, recoveries: this.#recoveries,
      relays: this.#relays, proposal: this.#proposal, notice: this.#notice,
      ...(backupPreparationRefusal?{backupPreparationRefusal}:{}) });
  }
  #emit(): number {
    this.#revision++;
    const view = this.#snapshot();
    for (const listener of [...this.#listeners]) {
      if (view.closed !== Boolean(this.#closing)) break;
      if (!view.closed) { try { this.#check(); } catch { break; } }
      try { listener(view); } catch { /* Presentation does not own protocol outcomes. */ }
    }
    this.#scheduleContinuation(view);
    return view.revision;
  }
  subscribe(listener: (view: NativeSwapSessionView) => void): () => void {
    this.#check(); this.#listeners.add(listener); return () => { this.#listeners.delete(listener); };
  }
  #run(operation: (queuedRevision:number) => Promise<void>): Promise<void> {
    this.#check(); if (this.#busy) return Promise.reject(new NativeSwapSessionRefusal('busy'));
    this.#busy = true; this.#notice = null; this.#backupPreparationFailure=undefined;
    let queuedRevision:number|undefined;
    const pending = Promise.resolve().then(() => { this.#check();if(queuedRevision===undefined)return refuse('changed');return operation(queuedRevision); }).then(() => { this.#check(); })
      .catch(error => { this.#recordFailure(error); throw error; });
    const completed = pending.finally(() => { this.#busy = false; this.#emit(); }).then(() => { this.#check(); });
    const retirement = completed.then(() => {}, () => {});
    this.#jobs.add(retirement); void retirement.then(() => { this.#jobs.delete(retirement); });
    queuedRevision=this.#emit(); return completed;
  }
  #recordFailure(error: unknown): void {
    try{console.error('[swap-owner] session operation failed',{name:(error as Error)?.name,cause:(error as {cause?:unknown})?.cause,message:String((error as Error)?.message??error).slice(0,500),stack:String((error as Error)?.stack??'').slice(0,2000)});}catch{/* diagnostics only */}
    if ((error instanceof ProtocolOwnerRefusal||error instanceof NativeFollowerCoordinatorRefusal||error instanceof NativeReverseRefusal) && error.cause === 'retirement') this.#cleanupFailed = true;
    if (!this.#closing) this.#notice = error instanceof NativeReverseRefusal && error.cause === 'canceled' ? 'canceled'
      : error instanceof NativeSwapSessionRefusal && error.cause === 'outcome-unknown' ? 'outcome-unknown'
      : error instanceof NativeSwapSessionRefusal || error instanceof NativeMakerSettlementPolicyRefusal
        || (error instanceof NativeFollowerCoordinatorRefusal||error instanceof NativeReverseRefusal)&&['owner','closed','phase','busy','candidate','bounds','foreground'].includes(error.cause) ? 'unavailable' : 'outcome-unknown';
  }
  #readBackupFile(handle: OwnedSettlementHandle): void {
    if (this.#settlement !== handle) return refuse('changed');
    const input = handle.readyBackupFileView(), fields = Object.getOwnPropertyDescriptors(input);
    if (Reflect.ownKeys(input).length !== 2 || !fields.phase || !('value' in fields.phase) || !fields.platform || !('value' in fields.platform)) return refuse('record');
    const phase = fields.phase.value, platform = fields.platform.value;
    if (typeof phase !== 'string' || platform === undefined || !['unavailable','not-prepared','ready-to-save','needs-reopen','pending-verification','verifying','preserved','verified','failed','closed'].includes(phase)
      || ![null,'browser','desktop'].includes(platform) || ['unavailable','not-prepared'].includes(phase) && platform !== null
      || ['ready-to-save','needs-reopen','pending-verification','verifying','preserved','verified'].includes(phase) && platform === null) return refuse('record');
    this.#backupFile = Object.freeze({phase, platform});
  }
  #backupFailureView(handle: OwnedSettlementHandle): void {
    if (!this.#closing && this.#settlement === handle) try { this.#readBackupFile(handle); } catch { /* Original operation cause remains primary. */ }
  }
  #backupHandle(): OwnedSettlementHandle {
    this.#check();
    if (this.#settlementPolicy(this.#settlement).settlementPreparation !== 'available') return refuse('unavailable');
    if (this.#maker?.view().phase === 'closed') return refuse('closed');
    const handle = this.#settlement; if (!handle) return refuse('record'); this.#readBackupFile(handle); return handle;
  }
  /** Publish ownership before the fixed call, preserving the browser's current gesture stack. */
  #fileGesture(action: 'save' | 'reopen'): Promise<void> {
    const handle = this.#backupHandle();
    if (this.#busy) return Promise.reject(new NativeSwapSessionRefusal('busy'));
    if (this.#backupFile.phase !== (action === 'save' ? 'ready-to-save' : 'needs-reopen')) { this.#emit(); return Promise.reject(new NativeSwapSessionRefusal('phase')); }
    let resolve!: () => void, reject!: (error: unknown) => void;
    const started = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    this.#busy = true; this.#notice = null; this.#backupPreparationFailure=undefined;
    const completed = started.then(() => { this.#check(); this.#readBackupFile(handle); })
      .catch(error => { this.#backupFailureView(handle); this.#recordFailure(error); throw error; })
      .finally(() => { this.#busy = false; this.#emit(); }).then(() => { this.#check(); });
    const terminal = completed.then(() => {}, () => {}); this.#jobs.add(terminal);
    void terminal.then(() => this.#jobs.delete(terminal));
    try {
      this.#check(); if (this.#settlement !== handle) return refuse('changed');
      const operation = action === 'save' ? handle.saveReadyBackupFile() : handle.reopenReadyBackupFile();
      void Promise.resolve(operation).then(resolve, reject);
    } catch (error) { reject(error); }
    this.#emit(); return completed;
  }
  prepareReadyBackupFile(): Promise<void> {
    const handle = this.#backupHandle();
    if (this.#backupFile.phase !== 'not-prepared') { this.#emit(); return Promise.reject(new NativeSwapSessionRefusal('phase')); }
    const backupCase=this.#privateAliceAvailable()&&this.#reverseRequesterOwner?this.#captureCase():null;
    return this.#run(async revision => {
      if (this.#revision !== revision || this.#settlement !== handle) return refuse('changed');
      try { await handle.prepareReadyBackupFile(); this.#check(); this.#readBackupFile(handle); }
      catch (error) {
        this.#backupFailureView(handle);
        const diagnostic=ProtocolOwnerRefusal.backupPreparationDiagnostic(error);
        if(backupCase&&diagnostic&&!this.#closing&&this.#settlement===handle)
          this.#backupPreparationFailure=Object.freeze({handle,case32:backupCase,refusal:diagnostic});
        throw error;
      }
    });
  }
  createdRecoveryChallenge(): ReturnType<NonNullable<OwnedSettlementHandle['createdColdChallenge']>> {
    const handle=this.#backupHandle();
    if(this.#busy||this.#backupFile.phase!=='preserved'||!handle.createdColdChallenge)return refuse('phase');
    return handle.createdColdChallenge();
  }
  acceptCreatedRecoveryFile(file:File):Promise<void> {
    const handle=this.#backupHandle();
    if(this.#backupFile.phase!=='preserved'||!(file instanceof File)||file.size<1||file.size>1024)return refuse('record');
    const request=this.createdRecoveryChallenge();
    return this.#run(async revision=>{
      const current=()=>{
        this.#check();
        if(this.#revision!==revision||this.#backupHandle()!==handle||this.#backupFile.phase!=='preserved')return refuse('changed');
      };
      current();
      const receipt:unknown=JSON.parse(await file.text());
      current();
      if(!receipt||typeof receipt!=='object'||Array.isArray(receipt)||Object.keys(receipt).length!==5)return refuse('record');
      const value=receipt as Record<string,unknown>;
      if(value.kind!=='created-cold-archive-verification'||value.phase!=='verify'||value.resourcesRetired!==true
        ||value.archiveDigest32!==request.file32||typeof value.tag!=='string'||!/^[0-9a-f]{64}$/.test(value.tag)
        ||!handle.acceptCreatedColdReadback)return refuse('record');
      await handle.acceptCreatedColdReadback(value.tag);
      this.#check();this.#readBackupFile(handle);
    });
  }
  saveReadyBackupFile(): Promise<void> { return this.#fileGesture('save'); }
  reopenReadyBackupFile(): Promise<void> { return this.#fileGesture('reopen'); }
  #retire(handle: { close(): Promise<void> }): Promise<void> {
    const terminal = Promise.resolve().then(() => handle.close()).catch(error => { this.#cleanupFailed = true; throw error; });
    this.#cleanups.add(terminal);
    void terminal.then(() => { this.#cleanups.delete(terminal); }, () => { this.#cleanups.delete(terminal); });
    return terminal;
  }
  #owner(): NativeMakerCoordinator { this.#check(); return this.#maker ?? refuse('phase'); }
  /** Fixed reviewed entry. Route state cannot select terms, custody, source or admission. */
  initializeFirstMaker():Promise<void> {
    if(arguments.length!==0)return Promise.reject(new NativeSwapSessionRefusal('record'));
    return this.#initializeFirstMaker('browser');
  }
  /** Native desktop has a distinct no-argument entry; route state supplies no authority. */
  initializeFirstDesktopMaker():Promise<void> {
    if(arguments.length!==0)return Promise.reject(new NativeSwapSessionRefusal('record'));
    return this.#initializeFirstMaker('desktop');
  }
  #initializeFirstMaker(kind:'browser'|'desktop'):Promise<void> {
    this.#check();if(kind!==FIRST_ORIGINAL_LEADER_SURFACE)return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const terms=this.#firstTerms();if(this.#firstAvailability(terms).state!=='ready'||!terms)return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    if(this.#maker||this.#taker||this.#followerRecovery||this.#fundedRecovery||this.#settlement||this.#hasReverse())return Promise.reject(new NativeSwapSessionRefusal('phase'));
    const check=(revision:number)=>{
      this.#check();if(this.#revision!==revision||this.#maker||this.#taker||this.#followerRecovery||this.#fundedRecovery||this.#settlement||this.#hasReverse()
        ||this.#firstAvailability(this.#firstTerms()).state!=='ready'||JSON.stringify(this.#firstTerms())!==JSON.stringify(terms))return refuse('changed');
    };
    return this.#run(async revision=>{
      await this.#stopDiscovery();check(revision);
      const maker=await (kind==='desktop'?createFirstDesktopLeaderMaker(this.#controller.signal):createFirstNativeLeaderMaker(this.#controller.signal));
      try{
        check(revision);const value=firstNativeLeaderMakerPresentation(maker);check(revision);
        if(JSON.stringify(value.terms)!==JSON.stringify(terms))return refuse('changed');
        this.#maker=maker;this.#firstCaseOwner=maker;this.#firstCaseKind=kind;this.#proposal=value.terms.proposal;this.#relays=value.terms.relays;
        this.#removeMakerListener=maker.subscribe(()=>{this.#emit();});this.#check();
      }catch(error){await this.#retire(maker);throw error;}
    });
  }
  initializeMaker(input: OwnedJournalProposal, relayUrls: readonly string[]): Promise<void> {
    this.#check(); if (this.#availability().state !== 'ready') return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    if (this.#maker||this.#taker||this.#followerRecovery||this.#fundedRecovery||this.#hasReverse()) return Promise.reject(new NativeSwapSessionRefusal('phase'));
    const relays = nativeMakerRelaySelection(relayUrls), proposal = Object.freeze({ ...input });
    if(!this.#matchesPair(proposal,true))return Promise.reject(new NativeSwapSessionRefusal('record'));
    return this.#run(async () => {
      await this.#stopDiscovery();this.#check();
      const maker = await createNativeMaker(proposal, relays, NATIVE_SWAP_DISCOVERY_RECIPIENT, this.#controller.signal);
      this.#maker = maker;
      try {
        this.#check(); this.#proposal = proposal; this.#relays = relays;
        this.#removeMakerListener = maker.subscribe(() => { this.#emit(); });
      } catch (error) { await this.#retire(maker); throw error; }
    });
  }
  prepareOffer(): Promise<void> { return this.#run(async () => { await this.#owner().prepareOffer(); }); }
  publishOffer(): Promise<void> {
    return this.#run(async () => {
      const maker = this.#owner(), startListening = maker.view().phase === 'offer-prepared';
      await maker.publish('offer');
      this.#check();
      if (startListening && this.#maker === maker && !maker.view().foregroundSuspended) maker.listen();
    });
  }
  async publicStockCase():Promise<FirstNativeLeaderPublicCase> {
    const maker=this.#owner();let value:FirstNativeLeaderPublicCase|undefined,verifiedRevision:number|undefined;
    await this.#run(async revision=>{
      if(this.#maker!==maker||this.#revision!==revision)return refuse('changed');
      value=await exportFirstNativeLeaderPublicCase(maker);this.#check();
      if(this.#maker!==maker||this.#revision!==revision)return refuse('changed');
      verifiedRevision=revision;
    });
    this.#check();
    if(this.#maker!==maker||!value||verifiedRevision===undefined||this.#busy||this.#revision!==verifiedRevision+1)return refuse('changed');
    return value;
  }
  /** Public facts from the retained owner and its actual offer. This is not a trade admission. */
  async publicOrdinaryStockCase():Promise<OrdinaryPublicStockCase> {
    if(arguments.length!==0)return refuse('record');
    const forwardMaker=this.#maker,forward=this.#taker,forwardCase=this.#forwardTakerCapture,maker=this.#reverseMaker,makerOwner=this.#reverseMakerOwner,
      requester=this.#reverseRequester,requesterOwner=this.#reverseRequesterOwner,requesterOffer=this.#reverseRequesterOffer,
      child=this.#reverseLeader,relays=this.#relays;
    let value:OrdinaryPublicStockCase|undefined,verifiedRevision:number|undefined,finalCheck:(()=>void)|undefined;
    const read=async()=>{
      this.#takerForeground();if(this.#relays!==relays||!relays.length||this.#foregroundJobs)return refuse('changed');
      let offer:NativeFollowerOffer|NativeReverseOffer,role:OrdinaryPublicStockCase['role'],phase:string,assertOwner:()=>void,submittedBid:Readonly<{id28:string;eventId32:string;frameDigest32:string}>|null=null,acceptedBid:Readonly<{id28:string;frameDigest32:string}>|null=null;
      if(maker&&makerOwner){const view=maker.view(),native=makerOwner.observe(),binding=makerOwner.transportBinding();
        if(this.#reverseMaker!==maker||this.#reverseMakerOwner!==makerOwner||this.#taker!==forward||!this.#reverseCurrent('maker')
          ||view.busy||view.foregroundSuspended||view.phase==='closed'||forward?.view().busy||forward?.view().foregroundSuspended)return refuse('changed');
        offer=await maker.publicSubmittedOffer();this.#takerForeground();const after=makerOwner.transportBinding(),again=makerOwner.observe(),next=maker.view();
        if(binding.offerEventId32!==offer.eventId32||after.offerEventId32!==offer.eventId32||binding.peerAuthor32!==after.peerAuthor32
          ||JSON.stringify(native)!==JSON.stringify(again)||next.phase!==view.phase||next.busy||next.foregroundSuspended)return refuse('changed');
        if(native.economicAmounts.ltcAtoms!==offer.proposal.amount_to||native.economicAmounts.wowAtoms!==offer.proposal.amount_from)return refuse('changed');
        role='reverse-maker-follower';phase=next.phase;acceptedBid=maker.publicAcceptedIntent();const snapshot=JSON.stringify(native),transport=JSON.stringify(binding),delivered=offer.eventId32;
        assertOwner=()=>{const later=maker.view();if(!this.#reverseCurrent('maker')||later.phase!==phase||later.busy||later.foregroundSuspended
          ||!later.deliveries.some(row=>row.stage==='offer'&&row.eventId===delivered&&row.outcome==='submitted')
          ||JSON.stringify(makerOwner.observe())!==snapshot||JSON.stringify(makerOwner.transportBinding())!==transport
          ||JSON.stringify(maker.publicAcceptedIntent())!==JSON.stringify(acceptedBid))return refuse('changed');};
      }else if(requester&&requesterOwner&&requesterOffer){const view=requester.view(),native=requesterOwner.observe(),binding=requesterOwner.transportBinding();
        if(this.#reverseRequester!==requester||this.#reverseRequesterOwner!==requesterOwner||this.#reverseRequesterOffer!==requesterOffer||this.#reverseLeader!==child
          ||!this.#reverseCurrent('requester')||view.busy||view.foregroundSuspended||view.phase==='closed'||child?.view().busy||child?.view().foregroundSuspended
          ||binding.offerEventId32!==requesterOffer.eventId32)return refuse('changed');
        offer=requesterOffer;role='reverse-requester-leader';phase=view.phase;submittedBid=requester.publicSubmittedIntent();
        if(native.economicAmounts.ltcAtoms!==offer.proposal.amount_to||native.economicAmounts.wowAtoms!==offer.proposal.amount_from)return refuse('changed');
        const snapshot=JSON.stringify(native),transport=JSON.stringify(binding);
        assertOwner=()=>{const later=requester.view();if(!this.#reverseCurrent('requester')||later.phase!==phase||later.busy||later.foregroundSuspended
          ||JSON.stringify(requesterOwner.observe())!==snapshot||JSON.stringify(requesterOwner.transportBinding())!==transport
          ||JSON.stringify(requester.publicSubmittedIntent())!==JSON.stringify(submittedBid))return refuse('changed');};
      }else if(forwardMaker&&!forward&&!maker&&!requester){const view=forwardMaker.view();
        if(this.#maker!==forwardMaker||readNativeSwapSourcePolicy(this.pair).makerAuthoring!=='available'||view.phase!=='awaiting-connect'
          ||view.busy||view.foregroundSuspended)return refuse('changed');
        const retained=await exportOrdinaryMakerPublicOffer(forwardMaker);this.#takerForeground();retained.assertCurrent();
        offer=retained.offer;role='forward-maker-leader';phase=view.phase;
        assertOwner=()=>{const later=forwardMaker.view();retained.assertCurrent();
          if(this.#maker!==forwardMaker||readNativeSwapSourcePolicy(this.pair).makerAuthoring!=='available'||later.phase!==phase
            ||later.busy||later.foregroundSuspended||later.offerEvent!==offer.eventId32
            ||!later.deliveries.some(row=>row.stage==='offer'&&row.eventId===offer.eventId32&&row.outcome==='submitted'))return refuse('changed');};
        assertOwner();
      }else if(forward&&forwardCase&&!maker&&!requester){const view=forward.view(),native=forwardCase.owner.observe();
        if(this.#taker!==forward||this.#forwardTakerCapture!==forwardCase||readNativeSwapSourcePolicy(this.pair).takerAuthoring!=='available'
          ||view.busy||view.foregroundSuspended||view.phase==='closed'||native.offerDigest32!==forwardCase.offer.digest32
          ||forward.captureOfferEvent(forwardCase.digest32,forwardCase.eventId32)!==forwardCase.offer.eventId32)return refuse('changed');
        offer=forwardCase.offer;role='forward-requester-follower';phase=view.phase;submittedBid=forward.publicSubmittedBid();const snapshot=JSON.stringify(native);
        assertOwner=()=>{const later=forward.view();if(readNativeSwapSourcePolicy(this.pair).takerAuthoring!=='available'||later.phase!==phase||later.busy||later.foregroundSuspended
          ||JSON.stringify(forwardCase.owner.observe())!==snapshot||JSON.stringify(forward.publicSubmittedBid())!==JSON.stringify(submittedBid)
          ||forward.captureOfferEvent(forwardCase.digest32,forwardCase.eventId32)!==offer.eventId32)return refuse('changed');};
      }else return refuse('unavailable');
      if(Number(offer.validUntil)<=Math.floor(Date.now()/1000))return refuse('changed');
      const policies=()=>role==='forward-maker-leader'?[currentOrdinaryLeaderAdmission(this.pair),currentHistoricalLeaderSupport(this.pair)]
        :role==='forward-requester-follower'?[currentOrdinaryFollowerAdmission(this.pair),currentHistoricalFollowerSupport(this.pair)]
        :role==='reverse-maker-follower'?[currentOrdinaryReverseMakerAdmission(ORDINARY_LEADER_BUILD_SURFACE,this.pair),currentHistoricalReverseMakerSupport(ORDINARY_LEADER_BUILD_SURFACE,this.pair)]
        :[currentOrdinaryReverseRequesterAdmission(ORDINARY_LEADER_BUILD_SURFACE,this.pair),currentHistoricalReverseRequesterSupport(ORDINARY_LEADER_BUILD_SURFACE,this.pair)];
      const selected=policies();if(selected.some(row=>!row))return refuse('unavailable');const selectedIdentity=JSON.stringify(selected);
      const source=await ordinaryPublicNativeSource(this.pair);this.#takerForeground();source.assertCurrent();
      if(JSON.stringify(policies())!==selectedIdentity||selected.some(row=>!row||(['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'] as const)
        .some(key=>row.source[key]!==source.source[key])))return refuse('changed');
      if(this.#relays!==relays||this.#maker!==forwardMaker||this.#forwardTakerCapture!==forwardCase||this.#taker!==forward||this.#reverseMaker!==maker||this.#reverseMakerOwner!==makerOwner
        ||this.#reverseRequester!==requester||this.#reverseRequesterOwner!==requesterOwner||this.#reverseRequesterOffer!==requesterOffer||this.#reverseLeader!==child)return refuse('changed');
      const check=()=>{this.#takerForeground();if(this.#relays!==relays||this.#maker!==forwardMaker||this.#forwardTakerCapture!==forwardCase||this.#taker!==forward
        ||this.#reverseMaker!==maker||this.#reverseMakerOwner!==makerOwner||this.#reverseRequester!==requester||this.#reverseRequesterOwner!==requesterOwner
        ||this.#reverseRequesterOffer!==requesterOffer||this.#reverseLeader!==child||forward?.view().busy||forward?.view().foregroundSuspended
        ||child?.view().busy||child?.view().foregroundSuspended||Number(offer.validUntil)<=Math.floor(Date.now()/1000))return refuse('changed');
        assertOwner();source.assertCurrent();if(JSON.stringify(policies())!==selectedIdentity)return refuse('changed');};
      check();finalCheck=check;
      const reverse=role==='reverse-requester-leader'||role==='reverse-maker-follower';
      return Object.freeze({schema:1 as const,kind:'native-ordinary-stock-case' as const,role,direction:this.#publicDirection(offer.proposal,!reverse),
        offer,phase,submittedBid,acceptedBid,economicAmounts:Object.freeze({ltcAtoms:reverse?offer.proposal.amount_to:offer.proposal.amount_from,wowAtoms:reverse?offer.proposal.amount_from:offer.proposal.amount_to}),
        walletFingerprint:this.#wallet.fingerprint,backendIdentity32:settlementBackendIdentity(this.#backend.url,this.#style),relayUrls:Object.freeze([...relays]),
        source:source.source,clientSourceCommit40:source.clientSourceCommit40,financialAuthority:false as const,stockReceiptVerified:false as const});
    };
    await this.#run(async revision=>{if(this.#revision!==revision)return refuse('changed');value=await read();this.#takerForeground();if(this.#revision!==revision)return refuse('changed');verifiedRevision=revision;});
    this.#takerForeground();if(!value||verifiedRevision===undefined||!finalCheck||this.#busy||this.#revision!==verifiedRevision+1||this.#relays!==relays)return refuse('changed');finalCheck();return value;
  }
  /** Retained native follower claim observation. Public data never admits stock reuse. */
  async publicOrdinaryFollowerClaimObservation():Promise<OrdinaryFollowerClaimObservation> {
    if(arguments.length!==0)return refuse('record');
    const taker=this.#taker,capture=this.#forwardTakerCapture,relays=this.#relays;
    if(!taker||!capture||this.#hasReverse())return refuse('unavailable');
    let value:OrdinaryFollowerClaimObservation|undefined,verifiedRevision:number|undefined,finalCheck:(()=>void)|undefined;
    await this.#run(async revision=>{
      this.#takerForeground();if(this.#revision!==revision||this.#foregroundJobs||this.#taker!==taker||this.#forwardTakerCapture!==capture||this.#relays!==relays||!relays.length||this.#hasReverse())return refuse('changed');
      const policy=currentHistoricalFollowerSupport(this.pair);if(!policy||readNativeSwapSourcePolicy(this.pair).followerRecovery!=='available')return refuse('unavailable');
      const selected=JSON.stringify(policy),first=taker.publicForwardClaimObservation(),offer=capture.offer;
      if(first.offerDigest32!==capture.digest32||offer.digest32!==capture.digest32||offer.eventId32!==capture.eventId32
        ||taker.captureOfferEvent(capture.digest32,capture.eventId32)!==capture.eventId32
        ||BigInt(first.claim.receivedAtoms)+BigInt(first.claim.feeAtoms)!==BigInt(offer.proposal.amount_from))return refuse('changed');
      const source=await ordinaryPublicNativeSource(this.pair);this.#takerForeground();source.assertCurrent();
      if(this.#revision!==revision||JSON.stringify(currentHistoricalFollowerSupport(this.pair))!==selected
        ||(['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'] as const).some(key=>policy.source[key]!==source.source[key]))return refuse('changed');
      const snapshot=JSON.stringify(first);
      const check=()=>{this.#takerForeground();if(this.#foregroundJobs||this.#taker!==taker||this.#forwardTakerCapture!==capture||this.#relays!==relays||this.#hasReverse()
        ||readNativeSwapSourcePolicy(this.pair).followerRecovery!=='available'||JSON.stringify(currentHistoricalFollowerSupport(this.pair))!==selected
        ||taker.captureOfferEvent(capture.digest32,capture.eventId32)!==capture.eventId32||JSON.stringify(taker.publicForwardClaimObservation())!==snapshot)return refuse('changed');source.assertCurrent();};
      check();finalCheck=check;verifiedRevision=revision;
      value=Object.freeze({schema:1,kind:'native-ordinary-follower-claim-observation',role:'forward-requester-follower',direction:this.#publicDirection(offer.proposal,true),
        offerId28:offer.offerId28,offerEventId32:offer.eventId32,observation:first,walletFingerprint:this.#wallet.fingerprint,
        backendIdentity32:settlementBackendIdentity(this.#backend.url,this.#style),relayUrls:Object.freeze([...relays]),source:source.source,
        clientSourceCommit40:source.clientSourceCommit40,financialAuthority:false,stockReceiptVerified:false,completedStockCustody:false});
    });
    this.#takerForeground();if(!value||verifiedRevision===undefined||!finalCheck||this.#busy||this.#revision!==verifiedRevision+1)return refuse('changed');finalCheck();return value;
  }
  publishAck(): Promise<void> { return this.#run(async () => { await this.#owner().publish('ack'); }); }
  publishAccept(): Promise<void> { return this.#run(async () => { await this.#owner().publish('accept'); }); }
  listen(): Promise<void> { return this.#run(async () => { this.#owner().listen(); }); }
  stopListening(): Promise<void> { return this.#run(async () => { await this.#owner().stopListening(); }); }
  answerConnect(digest32: string): Promise<void> { return this.#run(async () => { await this.#owner().answerConnect(digest32); }); }
  verifyBid(parentId28: string): Promise<void> { return this.#run(async () => { this.#owner().verifyBid(parentId28); }); }
  selectBid(parentId28: string): Promise<void> { return this.#run(async () => { await this.#owner().prepareLeader(parentId28); }); }
  openExistingCatalog(): Promise<void> { return this.#run(async () => { await this.#owner().openExistingRecoveryCatalog(); }); }
  createCatalog(): Promise<void> { return this.#run(async () => { await this.#owner().enrollRecoveryCatalog(); }); }
  materializeAccept(): Promise<void> { return this.#run(async () => { await this.#owner().materializeLeader(); }); }
  prepareRecovery(digest32: string): Promise<void> { return this.#run(async () => { await this.#owner().prepareRecovery(digest32); }); }
  openExistingStore(): Promise<void> { return this.#run(async () => { await this.#owner().openExistingSettlementStore(); }); }
  createStore(): Promise<void> { return this.#run(async () => { await this.#owner().enrollSettlementStore(); }); }
  prepareSettlement(maxWowSweepFeeAtoms: string): Promise<void> {
    this.#check();
    if(this.#settlementPolicy().settlementPreparation!=='available')return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const maker=this.#owner();
    if(this.#firstCaseOwner&&this.#firstPresentation().terms.wowSweepFeeAtoms!==maxWowSweepFeeAtoms)return Promise.reject(new NativeSwapSessionRefusal('record'));
    return this.#run(async revision => {
      if(this.#maker!==maker||this.#revision!==revision)return refuse('changed');
      if(this.#firstCaseOwner&&this.#firstPresentation().terms.wowSweepFeeAtoms!==maxWowSweepFeeAtoms)return refuse('changed');
      const handle = await maker.prepareSettlement(maxWowSweepFeeAtoms); this.#settlement = handle;
      try { this.#check();if(this.#maker!==maker)return refuse('changed');if(this.#firstCaseOwner)this.#firstPresentation(handle);
        this.#settlementView = Object.freeze({ state: 'ready', value: nativeSwapSettlementView(handle.metadata()) }); this.#readBackupFile(handle); }
      catch (error) { await this.#retire(handle); throw error; }
    });
  }
  refreshSettlement(): Promise<void> {
    return this.#run(async () => {
      if (!this.#settlement) return refuse('record');
      if(this.#reverseLeaderOwner)await refreshOrdinaryReverseLeaderPresentation(this.#settlement);
      else if(!this.#firstCaseOwner){if(!this.#maker)await refreshHistoricalLeaderPresentation(this.#settlement);else await refreshOrdinaryLeaderPresentation(this.#settlement);}
      this.#settlementView = Object.freeze({ state: 'ready', value: nativeSwapSettlementView(this.#settlement.metadata()) });
    });
  }
  loadRecoveries(): Promise<void> {
    return this.#run(async () => {
      this.#recoveries = Object.freeze({ state: 'loading' }); this.#emit(); this.#check();
      try { const result = await listNativeSettlementSummaries(this.#controller.signal); this.#check(); this.#recoveries = result; }
      catch (error) { this.#recoveries = Object.freeze({ state: 'unknown', reason: 'unavailable' }); throw error; }
    });
  }
  checkPrivateRetainedHistory(relayUrls:readonly string[]):Promise<void> {
    this.#check();
    if(!this.#privateRetainedHistoryAvailable())return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const relays=nativeMakerRelaySelection(relayUrls);
    return this.#run(async revision=>{
      if(this.#revision!==revision||!this.#privateRetainedHistoryAvailable())return refuse('changed');
      const inspection=new AbortController();
      this.#retainedHistoryController=inspection;
      try{
        const result=await inspectPrivateRetainedHistory(relays,AbortSignal.any([inspection.signal,this.#controller.signal]));
        this.#check();
        if(inspection.signal.aborted||this.#revision!==revision||!this.#privateRetainedHistoryAvailable())return refuse('changed');
        // Only the final idle view for this operation may expose its result.
        this.#privateRetainedHistory=Object.freeze({result,revision:revision+1});
      }finally{this.#retainedHistoryController=undefined;}
    });
  }
  openRecovery(id: string, relayUrls: readonly string[]): Promise<void> {
    this.#check();
    if (this.#maker || this.#taker || this.#followerRecovery || this.#fundedRecovery || this.#settlement || this.#hasReverse() || readNativeSwapRecoverySourcePolicy().historicalRecovery !== 'available')
      return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const row = this.#recoveries.state === 'ready' ? this.#recoveries.summaries.find(value => value.id === id) : undefined;
    if (!row || row.phase !== 'Ready' || row.backendIdentity32 !== settlementBackendIdentity(this.#backend.url, this.#style))
      return Promise.reject(new NativeSwapSessionRefusal('record'));
    if (!(this.#wallet.seed instanceof Uint8Array) || this.#wallet.seed.length !== 64) return Promise.reject(new NativeSwapSessionRefusal('custody'));
    const relays = nativeMakerRelaySelection(relayUrls);
    return this.#run(async () => {
      const handle = await openNativeSettlement(id, relays, this.#controller.signal); this.#settlement = handle;
      try { this.#check(); this.#relays = relays; this.#settlementView = Object.freeze({ state: 'ready', value: nativeSwapSettlementView(handle.metadata()) }); this.#readBackupFile(handle); }
      catch (error) { await this.#retire(handle); throw error; }
    });
  }
  /** The Alice qualification resumes the actual funded row with no funding permit. */
  openPrivateP8Continuation(id:string,relayUrls:readonly string[]):Promise<void>{
    this.#check();
    if(!this.#privateAliceAvailable()||this.#maker||this.#taker||this.#followerRecovery||this.#fundedRecovery||this.#settlement||this.#hasReverse())return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const row=this.#recoveries.state==='ready'?this.#recoveries.summaries.find(value=>value.id===id):undefined;
    if(!row||row.phase!=='Ready'||row.backendIdentity32!==settlementBackendIdentity(this.#backend.url,this.#style))return Promise.reject(new NativeSwapSessionRefusal('record'));
    const relays=nativeMakerRelaySelection(relayUrls);
    return this.#run(async()=>{
      if(!this.#privateAliceAvailable()||this.#settlement)return refuse('changed');
      const handle=await openPrivateAliceP8FundedContinuation(id,relays,this.pair,this.#controller.signal);this.#settlement=handle;
      try{this.#check();if(!this.#privateAliceAvailable())return refuse('changed');
        this.#relays=relays;this.#settlementView=Object.freeze({state:'ready',value:nativeSwapSettlementView(handle.metadata())});this.#readBackupFile(handle);
        this.#privateContinuation=Object.freeze({id,claim:null,recipient:null});
      }catch(error){await this.#retire(handle);this.#settlement=undefined;throw error;}
    });
  }
  #privateContinuationOwner():OwnedSettlementHandle{
    this.#check();if(!this.#privateAliceAvailable()||!this.#privateContinuation||!this.#settlement)return refuse('unavailable');return this.#settlement;
  }
  /** Existing branded owner read only. A status label grants no sweep authority. */
  checkPrivateP8Claim():Promise<void>{
    const handle=this.#privateContinuationOwner(),id=this.#privateContinuation!.id;
    return this.#run(async()=>{
      if(this.#privateContinuationOwner()!==handle||this.#privateContinuation?.id!==id)return refuse('changed');
      const before=nativeSwapSettlementView(handle.metadata()),value=await observeOwnedHistoricalLeaderClaim(handle);this.#check();
      if(this.#privateContinuationOwner()!==handle||this.#privateContinuation?.id!==id||JSON.stringify(nativeSwapSettlementView(handle.metadata()))!==JSON.stringify(before)
        ||value.session32!==before.session32||value.fundingTxid32!==before.unsignedLockTxid)return refuse('changed');
      this.#privateContinuation=Object.freeze({...this.#privateContinuation,claim:value});
    });
  }
  checkPrivateP8Recipient():Promise<void>{
    const handle=this.#privateContinuationOwner(),id=this.#privateContinuation!.id;
    return this.#run(async()=>{
      if(this.#privateContinuationOwner()!==handle||this.#privateContinuation?.id!==id)return refuse('changed');
      const value=await observeOwnedHistoricalRecipient(handle);this.#check();
      if(this.#privateContinuationOwner()!==handle||this.#privateContinuation?.id!==id)return refuse('changed');
      this.#privateContinuation=Object.freeze({...this.#privateContinuation,recipient:value});
    });
  }
  closePrivateP8Continuation():Promise<void>{
    const handle=this.#privateContinuationOwner();
    return this.#run(async()=>{if(this.#privateContinuationOwner()!==handle)return refuse('changed');await this.#retire(handle);this.#check();
      this.#settlement=undefined;this.#privateContinuation=null;this.#settlementView=Object.freeze({state:'unavailable',reason:'not-prepared'});this.#backupFile=Object.freeze({phase:'unavailable',platform:null});});
  }
  /** A saved Ready row is only a candidate. The genuine native opener proves funding. */
  checkReceivedWow(id:string,relayUrls:readonly string[]):Promise<void>{
    this.#check();const synthetic=syntheticHistoricalSessions.get(this);
    if(synthetic&&synthetic.id!==id)return Promise.reject(new NativeSwapSessionRefusal('record'));
    if(this.#maker||this.#taker||this.#followerRecovery||this.#settlement||this.#hasReverse()||(!synthetic&&readNativeSwapRecoverySourcePolicy().historicalRecovery!=='available')
      ||(this.#fundedRecoveryView&&this.#fundedRecoveryView.id!==id))return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const row=this.#recoveries.state==='ready'?this.#recoveries.summaries.find(value=>value.id===id):undefined;
    if(!row||row.phase!=='Ready'||row.backendIdentity32!==settlementBackendIdentity(this.#backend.url,this.#style))return Promise.reject(new NativeSwapSessionRefusal('record'));
    if(!(this.#wallet.seed instanceof Uint8Array)||this.#wallet.seed.length!==64)return Promise.reject(new NativeSwapSessionRefusal('custody'));
    const relays=nativeMakerRelaySelection(relayUrls);
    return this.#run(async()=>{
      this.#fundedRecoveryView=Object.freeze({id,result:Object.freeze({state:'checking' as const})});const revision=this.#emit();
      const check=()=>{this.#check();if(this.#revision!==revision)return refuse('changed');};
      try{
        check();if(!this.#fundedRecovery)this.#fundedRecovery=synthetic?await openSyntheticFundedSettlementQualification(id,relays,this.#controller.signal):await openNativeFundedSettlement(id,relays,this.#controller.signal);
        const handle=this.#fundedRecovery;check();
        const result=await observeOwnedHistoricalRecipient(handle);check();
        if(this.#fundedRecovery!==handle)return refuse('changed');
        this.#fundedRecoveryView=Object.freeze({id,result});
      }catch(error){
        const handle=this.#fundedRecovery;if(handle){await this.#retire(handle);this.#fundedRecovery=undefined;}
        this.#fundedRecoveryView=this.#closing?null:Object.freeze({id,result:Object.freeze({state:'unknown' as const,reason:'verification-refused' as const})});
        throw error;
      }
    });
  }
  closeFundedRecovery():Promise<void>{
    return this.#run(async()=>{const handle=this.#fundedRecovery;if(handle)await this.#retire(handle);this.#check();this.#fundedRecovery=undefined;this.#fundedRecoveryView=null;});
  }
  /** Exact public labels reject stale callbacks; only the retained handle carries authority. */
  requestSettlement(input: NativeSwapSettlementRequest, expected:MakerSettlementViewContext): Promise<void> {
    this.#check(); if (this.#busy) return Promise.reject(new NativeSwapSessionRefusal('busy'));
    const request=makerSettlementRequest(input),context=makerSettlementViewContext(expected);
    const handle=this.#settlement;if(!handle)return Promise.reject(new NativeSwapSessionRefusal('record'));
    const matches=(expectedContext:MakerSettlementViewContext)=>{
      this.#check();if(this.#settlement!==handle)return refuse('changed');
      const metadata=nativeSwapSettlementView(handle.metadata());
      this.#check();if(this.#settlement!==handle)return refuse('changed');
      assertMakerSettlementContext(expectedContext,makerSettlementContext(this.#scopeKey,this.#revision,metadata));return metadata;
    };
    matches(context);
    const action=request.action==='publish-recovery'?`publish-recovery:${request.kind}` as const:request.action;
    const firstOwner=this.#firstCaseOwner,reverseOwner=this.#reverseLeaderOwner;
    const actions=()=>{if(this.#firstCaseOwner!==firstOwner||this.#reverseLeaderOwner!==reverseOwner)return refuse('changed');return this.#settlementPolicy(handle).settlementActions;};
    if(!actions().includes(action))return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    if(this.#privateContinuation&&request.action==='prepare-wow-sweep'&&this.#privateContinuation.claim?.status!=='ready')return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    return this.#run(async queuedRevision=>{
      const before=matches(Object.freeze({...context,revision:queuedRevision}));
      if(!actions().includes(action))return refuse('unavailable');
      if(this.#privateContinuation&&request.action==='prepare-wow-sweep'&&this.#privateContinuation.claim?.status!=='ready')return refuse('unavailable');
      if(this.#privateContinuation)this.#privateContinuation=Object.freeze({...this.#privateContinuation,claim:null,recipient:null});
      this.#privateDepositObservation=null;
      let ok=true;
      try{
      if(reverseOwner)ok=await dispatchOrdinaryReverseLeaderSettlement(handle,request);
      else if(!firstOwner)ok=this.#maker?await dispatchOrdinaryLeaderSettlement(handle,request):await dispatchHistoricalLeaderSettlement(handle,request);
      else switch(request.action){
        case 'discover-wow':return refuse('unavailable');
        case 'register-wow-watch':await handle.registerWowWatch();break;
        case 'fund-lock':ok=(await handle.fundLock()).ok;break;
        case 'retry-funding-intent':ok=(await handle.retryFundingIntent()).ok;break;
        case 'observe-wow':await handle.observeWowDeposit(request.transaction32);break;
        case 'publish-msg4':await handle.publishMsg4(request.retry);break;
        case 'release-msg5':await handle.releaseMsg5(request.retry);break;
        case 'prepare-wow-sweep':await handle.prepareWowSweep();break;
        case 'publish-recovery':await handle.publishRecovery(request.kind,request.retry);break;
      }
      }catch(error){
        if(request.action==='observe-wow'){
          let waiting=false;
          try{this.#check();waiting=this.#privateAliceAvailable()&&this.#settlement===handle
            &&ProtocolOwnerRefusal.evidenceDiagnostic(error)==='wow-evidence-source-confirmations'
            &&JSON.stringify(nativeSwapSettlementView(handle.metadata()))===JSON.stringify(before);}catch{/* Ownership uncertainty is never a wait verdict. */}
          this.#privateDepositObservation=Object.freeze({state:waiting?'waiting':'unknown',transaction32:request.transaction32,session32:before.session32,graphDigest32:before.graphDigest32,checkpointDigest32:before.checkpointDigest32,minimumConfirmations:10,trust:waiting?'untrusted-selected-backend-hint':'unknown',nativeVerificationRequired:true,verified:false,canFund:false,financialAuthority:false});
        }
        throw error;
      }
      this.#check();if(this.#settlement!==handle)return refuse('changed');
      if(this.#firstCaseOwner!==firstOwner||this.#reverseLeaderOwner!==reverseOwner)return refuse('changed');if(firstOwner)this.#firstPresentation(handle);
      this.#settlementView=Object.freeze({state:'ready',value:nativeSwapSettlementView(handle.metadata())});
      if(request.action==='discover-wow')this.#depositDiscoveryRevision=this.#revision+1;
      if(request.action==='observe-wow'&&this.#privateAliceAvailable())this.#privateDepositObservation=Object.freeze({state:'verified',transaction32:request.transaction32,session32:this.#settlementView.value.session32,graphDigest32:this.#settlementView.value.graphDigest32,checkpointDigest32:this.#settlementView.value.checkpointDigest32,minimumConfirmations:10,trust:'native-deposit-admission',nativeVerificationRequired:false,verified:true,canFund:false,financialAuthority:false});
      if(!ok)return refuse('outcome-unknown');
    });
  }
  /** Historical continuity requires this Session's genuine funded follower and the original source. */
  #forwardFollowerHistorical(taker:NativeFollowerCoordinator,allowSuspended=false):boolean {
    try {
      const capture=this.#forwardTakerCapture;if(this.#closing||this.#taker!==taker||!capture||capture.coordinator!==taker||this.#hasReverse())return false;
      this.#check();const view=taker.view(),historical=currentHistoricalFollowerSupport(this.pair);
      if(!historical||JSON.stringify(historical)!==capture.historicalIdentity||readNativeSwapSourcePolicy(this.pair).followerRecovery!=='available'
        ||view.phase==='closed'||view.foregroundSuspended&&!allowSuspended||!view.signedDeposit||!['submitted','unknown'].includes(view.depositOutcome))return false;
      capture.source.assertCurrent();
      if((['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'] as const).some(key=>historical.source[key]!==capture.source.source[key])
        ||capture.owner.observe().offerDigest32!==capture.digest32
        ||!view.foregroundSuspended&&taker.captureOfferEvent(capture.digest32,capture.eventId32)!==capture.eventId32)return false;
      this.#check();capture.source.assertCurrent();return this.#taker===taker&&this.#forwardTakerCapture===capture
        &&JSON.stringify(currentHistoricalFollowerSupport(this.pair))===capture.historicalIdentity;
    }catch{return false;}
  }
  #takerAvailability():NativeSwapSessionView['takerAvailability'] {
    if(this.#closing||(this.#reverseMaker? !readNativeReverseSourcePolicy(this.pair).historicalMaker:
      readNativeSwapSourcePolicy(this.pair).takerAuthoring!=='available'&&(!this.#taker||!this.#forwardFollowerHistorical(this.#taker))))return 'unavailable';
    if(isActionPopup())return 'needs-persistent-window';
    if(!(this.#wallet.seed instanceof Uint8Array)||this.#wallet.seed.length!==64)return 'needs-full-unlock';
    if(this.#taker)return 'available';
    const expiry=this.#walletExpiry;
    if(!Number.isSafeInteger(expiry)||expiry===undefined||expiry-Date.now()<=nativePairCompletionBudgetSeconds(this.pair)*1000)return 'needs-duration';
    return 'available';
  }
  #takerForeground():void{this.#check();if(typeof document==='undefined'||document.visibilityState!=='visible'||!document.hasFocus())return refuse('surface');}

  /** User-requested wallet association only, never a spend or swap admission. */
  publicPrechargeIdentity():Readonly<{schema:1;kind:'native-precharge-identity';reviewSha256:string;extensionId:string;clientSourceCommit40:string;walletFingerprint:string;backendIdentity32:string;ltcAddressSha256:string;wowAddressSha256:string;observedAtMs:number;expiresAtMs:number;profileCustodyVerified:false;financialAuthority:false;sendPermission:false}>{
    if(arguments.length!==0)return refuse('record');this.#takerForeground();if(isActionPopup())return refuse('surface');
    if(this.#busy||this.#foregroundJobs||this.#jobs.size||this.#maker||this.#taker||this.#followerRecovery||this.#hasReverse()||this.#firstCaseOwner)return refuse('busy');
    if(this.pair!==LEGACY_NATIVE_CHAIN_PAIR)return refuse('unavailable');
    const admission=currentNativePrechargeIdentityAdmission();if(!admission)return refuse('unavailable');
    if(!nativeProductConfiguration.enabled||!/^(?!0{40}$)[0-9a-f]{40}$/.test(nativeProductConfiguration.clientSourceCommit40))return refuse('unavailable');
    const clientSourceCommit40=nativeProductConfiguration.clientSourceCommit40;
    const capture=()=>{
      const walletFingerprint=this.#wallet.fingerprint,backendIdentity32=settlementBackendIdentity(this.#backend.url,this.#style),addresses=this.#wallet.addresses;
      if(!/^(?!0{64}$)[0-9a-f]{64}$/.test(walletFingerprint)||typeof addresses.ltc!=='string'||typeof addresses.wow!=='string')return refuse('record');
      const ltcAddressSha256=bytesToHex(sha256(new TextEncoder().encode(addresses.ltc))),wowAddressSha256=bytesToHex(sha256(new TextEncoder().encode(addresses.wow)));
      if(backendIdentity32!==admission.backendIdentity32||ltcAddressSha256!==admission.ltcAddressSha256||wowAddressSha256!==admission.wowAddressSha256)return refuse('changed');
      return {walletFingerprint,backendIdentity32,ltcAddressSha256,wowAddressSha256};
    };
    const before=capture(),observedAtMs=Date.now();this.#takerForeground();const after=currentNativePrechargeIdentityAdmission();
    if(!after||JSON.stringify(after)!==JSON.stringify(admission)||!nativeProductConfiguration.enabled||nativeProductConfiguration.clientSourceCommit40!==clientSourceCommit40||!Number.isSafeInteger(observedAtMs)||observedAtMs<admission.reviewedAtMs||observedAtMs>=admission.expiresAtMs||JSON.stringify(capture())!==JSON.stringify(before))return refuse('changed');
    return Object.freeze({schema:1,kind:'native-precharge-identity',reviewSha256:admission.reviewSha256,extensionId:admission.extensionId,clientSourceCommit40,...before,observedAtMs,expiresAtMs:admission.expiresAtMs,profileCustodyVerified:false,financialAuthority:false,sendPermission:false});
  }
  #takerContext(expected:NativeTakerContext):void {
    this.#check();const fields=Object.getOwnPropertyDescriptors(expected);
    if(Reflect.ownKeys(fields).length!==2||!fields.scopeKey||!('value'in fields.scopeKey)||!fields.revision||!('value'in fields.revision)
      ||fields.scopeKey.value!==this.#scopeKey||fields.revision.value!==this.#revision)return refuse('changed');
  }
  #reverseReady(kind:'maker'|'requester'):boolean{
    const expiry=this.#walletExpiry;
    return !this.#closing&&!isActionPopup()&&this.#wallet.seed instanceof Uint8Array&&this.#wallet.seed.length===64
      &&Number.isSafeInteger(expiry)&&expiry!==undefined&&expiry-Date.now()>nativePairCompletionBudgetSeconds(this.pair)*1000&&readNativeReverseSourcePolicy(this.pair)[kind];
  }
  #reverseCurrent(kind:'maker'|'requester'):boolean{return !this.#closing&&readNativeReverseSourcePolicy(this.pair)[kind];}
  #reverseFree():boolean{return !this.#maker&&!this.#taker&&!this.#followerRecovery&&!this.#fundedRecovery&&!this.#settlement&&!this.#hasReverse();}
  #reverseScope(owner:NativeReverseMakerOwner|NativeReverseRequesterOwner):NativeReverseTransportScope{
    return {signal:this.#controller.signal,historyStart:Math.max(0,Math.floor(Date.now()/1000)-60),
      peerAuthor:()=>{this.#check();return owner.transportBinding().peerAuthor32;},assertCurrent:()=>{this.#check();this.#takerForeground();},
      trackTerminal:terminal=>{this.#jobs.add(terminal);void terminal.then(()=>this.#jobs.delete(terminal),()=>{this.#cleanupFailed=true;this.#jobs.delete(terminal);});}};
  }
  initializeReverseMaker(proposal:NativeReverseMakerProposal,relayUrls:readonly string[],expected:NativeTakerContext):Promise<void>{
    this.#takerContext(expected);if(!this.#reverseReady('maker')||!this.#reverseFree())return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const selectedProposal=Object.freeze({...proposal});
    if(!this.#matchesPair(selectedProposal,false))return Promise.reject(new NativeSwapSessionRefusal('record'));
    const relays=nativeMakerRelaySelection(relayUrls);
    return this.#run(async revision=>{let owner:NativeReverseMakerOwner|undefined,io:ReverseRelayIo|undefined,coordinator:NativeReverseMakerCoordinator|undefined;
      try{if(this.#revision!==revision)return refuse('changed');await this.#stopDiscovery();this.#takerForeground();
        const actual:NativeReverseMakerOwner=await createNativeReverseMaker(selectedProposal,relays,NATIVE_SWAP_DISCOVERY_RECIPIENT,this.#controller.signal);owner=actual;this.#check();
        if(!this.#reverseReady('maker')||!this.#reverseFree())return refuse('changed');io=nativeReverseOwnerTransport(this.#reverseScope(actual),relays,frames=>actual.authorizePublication(frames));
        coordinator=new NativeReverseMakerCoordinator(actual,io);this.#check();this.#reverseMaker=coordinator;this.#reverseMakerOwner=actual;this.#relays=relays;
        this.#removeReverseMakerListener=coordinator.subscribe(()=>this.#emit());
      }catch(primary){if(this.#reverseMaker===coordinator){this.#removeReverseMakerListener?.();this.#removeReverseMakerListener=undefined;this.#reverseMaker=undefined;this.#reverseMakerOwner=undefined;}
        const results=await Promise.allSettled([coordinator?coordinator.close():owner?owner.close():Promise.resolve(),io?io.close():Promise.resolve()]);
        if(results.some(row=>row.status==='rejected')){this.#cleanupFailed=true;throw new AggregateError([primary],'Reverse maker acquisition and retirement failed');}throw primary;}
    });
  }
  /** Reverse offer discovery authenticates the WOW-first offer without constructing an owner. */
  scanReverseOffers(relayUrls:readonly string[],cancelSignal?:AbortSignal):Promise<void>{
    if(cancelSignal!==undefined&&!(cancelSignal instanceof AbortSignal))return Promise.reject(new NativeSwapSessionRefusal('record'));cancelSignal?.throwIfAborted();
    this.#check();if(!this.#reverseReady('requester')||!this.#reverseFree())return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const relays=nativeMakerRelaySelection(relayUrls);
    return this.#run(async()=>{cancelSignal?.throwIfAborted();this.#takerForeground();await this.#stopDiscovery();cancelSignal?.throwIfAborted();this.#check();this.#relays=relays;
      for(const row of this.#reverseOffers.values())row.wire.fill(0);this.#reverseOffers.clear();
      const abort=new AbortController();this.#scannerAbort=abort;const cancel=()=>abort.abort();cancelSignal?.addEventListener('abort',cancel,{once:true});if(cancelSignal?.aborted)cancel();
      const scanner=new NativeMakerRelay({signal:abort.signal,historyStart:Math.max(0,Math.floor(Date.now()/1000)-172800),assertCurrent:()=>{this.#takerForeground();if(abort.signal.aborted)return refuse('closed');},trackTerminal:terminal=>{
        this.#jobs.add(terminal);void terminal.then(()=>this.#jobs.delete(terminal),()=>{this.#cleanupFailed=true;this.#jobs.delete(terminal);});}},relays);this.#scanner=scanner;
      const listener=scanner.listen(message=>{if(this.#offerInspections.size>=8||this.#reverseOffers.size>=12||this.#closing||abort.signal.aborted)return;
        const wire=new Uint8Array(message.wire);let retained=false;
        const work=Promise.resolve().then(async()=>{try{this.#takerForeground();const offer=await inspectNativeReverseOffer(wire);this.#takerForeground();if(!this.#matchesPair(offer.proposal,false))return;
          if(abort.signal.aborted||this.#scanner!==scanner||!this.#reverseFree()||Number(offer.validUntil)<=Math.floor(Date.now()/1000))return;
          const event=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(wire));
          if(event.id!==offer.eventId32||offer.digest32!==bytesToHex(sha256(wire))||this.#reverseOffers.has(offer.digest32)||this.#reverseOffers.size>=12)return;
          this.#reverseOffers.set(offer.digest32,{offer,wire});retained=true;this.#emit();
        }catch{/* Unsolicited relay data cannot initialize a reverse requester. */}finally{if(!retained)wire.fill(0);}});
        this.#offerInspections.add(work);void work.then(()=>this.#offerInspections.delete(work),()=>this.#offerInspections.delete(work));
     }, 90 /* peers answer in seconds to a minute; 30 s missed real relays */);this.#offerScan='scanning';
      void listener.done.then(async outcome=>{cancelSignal?.removeEventListener('abort',cancel);await listener.close();await scanner.close();if(this.#scanner===scanner&&!this.#closing){this.#offerScan=outcome;this.#scanner=undefined;this.#scannerAbort=undefined;this.#emit();}}).catch(()=>{if(this.#scanner===scanner){this.#offerScan='unknown';this.#emit();}});
    });
  }
  takeReverseOffer(digest32:string,expected:NativeTakerContext):Promise<void>{
    this.#takerContext(expected);if(!this.#reverseReady('requester')||!this.#reverseFree())return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const selected=this.#reverseOffers.get(digest32);if(!selected)return Promise.reject(new NativeSwapSessionRefusal('record'));
    const wire=new Uint8Array(selected.wire),relays=this.#relays;
    return this.#run(async revision=>{let owner:NativeReverseRequesterOwner|undefined,io:ReverseRelayIo|undefined,coordinator:NativeReverseRequesterCoordinator|undefined;
      try{if(this.#revision!==revision)return refuse('changed');await this.#stopDiscovery();this.#takerForeground();const current=await inspectNativeReverseOffer(wire);this.#check();if(!this.#matchesPair(current.proposal,false))return refuse('changed');
        if(current.digest32!==digest32||current.validUntil!==selected.offer.validUntil||!this.#reverseReady('requester')||!this.#reverseFree())return refuse('changed');
        const actual:NativeReverseRequesterOwner=await createNativeReverseRequester(wire,relays,this.#controller.signal);owner=actual;this.#check();if(!this.#reverseReady('requester')||!this.#reverseFree())return refuse('changed');
        const binding=actual.transportBinding();if(binding.offerEventId32!==current.eventId32)return refuse('changed');io=nativeReverseRequesterTransport(this.#reverseScope(actual),relays);
        coordinator=new NativeReverseRequesterCoordinator(actual,io);this.#check();this.#reverseRequester=coordinator;this.#reverseRequesterOwner=actual;this.#reverseRequesterOffer=current;
        this.#removeReverseRequesterListener=coordinator.subscribe(()=>this.#emit());
      }catch(primary){if(this.#reverseRequester===coordinator){this.#removeReverseRequesterListener?.();this.#removeReverseRequesterListener=undefined;this.#reverseRequester=undefined;this.#reverseRequesterOwner=undefined;this.#reverseRequesterOffer=undefined;}
        const results=await Promise.allSettled([coordinator?coordinator.close():owner?owner.close():Promise.resolve(),io?io.close():Promise.resolve()]);
        if(results.some(row=>row.status==='rejected')){this.#cleanupFailed=true;throw new AggregateError([primary],'Reverse requester acquisition and retirement failed');}throw primary;
      }finally{wire.fill(0);}
    });
  }
  requestReverseMaker(action:ReverseMakerAction,expected:NativeTakerContext,id?:string,maxWowFeeAtoms?:string):Promise<void>{
    this.#takerContext(expected);const parent=this.#reverseMaker,owner=this.#reverseMakerOwner;
    if(!parent||!owner||!this.#reverseCurrent('maker'))return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const candidate=action==='answer-connect'||action==='accept-intent';
    if(candidate?(typeof id!=='string'||!/^[0-9a-f]{64}$/.test(id)):id!==undefined)return Promise.reject(new NativeSwapSessionRefusal('record'));
    const needsFee=action==='accept-intent'||action==='take-handoff';
    if(needsFee?typeof maxWowFeeAtoms!=='string'||!/^[1-9][0-9]{0,19}$/.test(maxWowFeeAtoms)||BigInt(maxWowFeeAtoms)>0xffffffffffffffffn:maxWowFeeAtoms!==undefined)return Promise.reject(new NativeSwapSessionRefusal('record'));
    if(action==='take-handoff'&&maxWowFeeAtoms!==this.#reverseMakerMaxFee)return Promise.reject(new NativeSwapSessionRefusal('changed'));
    return this.#run(async revision=>{if(this.#revision!==revision||this.#reverseMaker!==parent||this.#reverseMakerOwner!==owner||!this.#reverseCurrent('maker'))return refuse('changed');
      switch(action){
        case 'prepare-offer':await parent.prepareOffer(NATIVE_SWAP_DISCOVERY_RECIPIENT);break;case 'publish-offer':{
          const startListening=parent.view().phase==='offer-prepared';
          await parent.publishOffer();this.#check();
          if(startListening&&this.#reverseMaker===parent&&this.#reverseCurrent('maker')&&!parent.view().foregroundSuspended)parent.listen();
          break;
        }
        case 'listen':parent.listen();break;case 'stop-listening':await parent.stopListening();break;case 'answer-connect':await parent.answerConnect(id!);break;
        case 'publish-ack':await parent.publishAck();break;
        case 'accept-intent':{
          const selected=parent.view(),candidate=selected.intents.find(row=>row.digest32===id);
          if(selected.phase!=='awaiting-intent'||selected.inboxLimited||!candidate||!Number.isSafeInteger(candidate.validUntil)||candidate.validUntil<=Math.floor(Date.now()/1000))return refuse('record');
          const validUntil=candidate.validUntil;
          try{await owner.configureRecovery(maxWowFeeAtoms!);this.#check();const current=parent.view();
            if(this.#reverseMaker!==parent||this.#reverseMakerOwner!==owner||!this.#reverseCurrent('maker')||current.phase!=='awaiting-intent'||current.inboxLimited
              ||!current.intents.some(row=>row.digest32===id&&row.validUntil===validUntil)||validUntil<=Math.floor(Date.now()/1000))return refuse('changed');
            this.#reverseMakerMaxFee=maxWowFeeAtoms;await parent.acceptIntent(id!);
          }catch(primary){try{await this.#retire(parent);}catch(cleanup){throw new AggregateError([primary,cleanup],'Reverse request review and retirement failed');}throw primary;}break;
        }
        case 'resume':await parent.resumeForeground();break;
        case 'take-handoff':{
          await parent.stopListening();this.#check();const binding=owner.transportBinding();
          if(!binding.offerEventId32||!binding.peerAuthor32||!/^[0-9a-f]{64}$/.test(binding.offerEventId32)||!/^[0-9a-f]{64}$/.test(binding.peerAuthor32)||!/[1-9a-f]/.test(binding.offerEventId32)||!/[1-9a-f]/.test(binding.peerAuthor32))return refuse('record');
          const child=parent.takeHandoff();let io:NativeFollowerIo|undefined,taker:NativeFollowerCoordinator|undefined;
          try{const metadata=child.observe() as unknown as Record<string,unknown>,fields=Object.getOwnPropertyDescriptors(metadata);
            if(!fields.offerEventId32||!Object.hasOwn(fields.offerEventId32,'value')||fields.offerEventId32.value!==binding.offerEventId32
              ||!fields.peerAuthor32||!Object.hasOwn(fields.peerAuthor32,'value')||fields.peerAuthor32.value!==binding.peerAuthor32)return refuse('changed');
            io=nativeFollowerTransport({pair:this.pair,signal:this.#controller.signal,historyStart:Math.max(0,Math.floor(Date.now()/1000)-60),author32:binding.peerAuthor32,offerEventId:binding.offerEventId32,
              assertCurrent:()=>this.#check(),trackTerminal:terminal=>{this.#jobs.add(terminal);void terminal.then(()=>this.#jobs.delete(terminal),()=>{this.#cleanupFailed=true;this.#jobs.delete(terminal);});}},this.#relays);
            taker=NativeFollowerCoordinator.fromReverseMakerHandoff(child,io,parent.view());this.#check();
            const after=owner.transportBinding();if(this.#reverseMaker!==parent||this.#reverseMakerMaxFee!==maxWowFeeAtoms||after.peerAuthor32!==binding.peerAuthor32||after.offerEventId32!==binding.offerEventId32||!this.#reverseCurrent('maker'))return refuse('changed');
            const amounts=parent.view().economicAmounts;
            this.#takerTerms=Object.freeze({coordinator:taker,terms:Object.freeze({digest32:null,payPrivacyAtoms:amounts.wowAtoms,receiveUtxoAtoms:amounts.ltcAtoms,offerValidUntil:null,fundingDeadline:null})});
            this.#taker=taker;this.#removeTakerListener=taker.subscribe(()=>this.#emit());
          }catch(error){if(this.#taker===taker){this.#removeTakerListener?.();this.#removeTakerListener=undefined;this.#taker=undefined;}
            const closed=await Promise.allSettled([taker?taker.close():io?io.close():Promise.resolve(),parent.close()]);if(closed.some(row=>row.status==='rejected'))this.#cleanupFailed=true;throw error;}break;
        }
        default:return refuse('record');
      }this.#check();if(this.#reverseMaker!==parent)return refuse('changed');
    });
  }
  requestReverseRequester(action:ReverseRequesterAction,expected:NativeTakerContext,id?:string):Promise<void>{
    this.#takerContext(expected);const parent=this.#reverseRequester,owner=this.#reverseRequesterOwner;
    if(!parent||!owner||!this.#reverseCurrent('requester'))return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const candidate=action==='accept-ack'||action==='accept-reverse';if(candidate?(typeof id!=='string'||!(action==='accept-ack'?/^[0-9a-f]{64}$/:/^[0-9a-f]{56}$/).test(id)):id!==undefined)return Promise.reject(new NativeSwapSessionRefusal('record'));
    return this.#run(async revision=>{if(this.#revision!==revision||this.#reverseRequester!==parent||this.#reverseRequesterOwner!==owner||!this.#reverseCurrent('requester'))return refuse('changed');
      switch(action){case 'prepare-connect':await parent.prepareConnect();break;case 'publish-connect':await parent.publishConnect();break;case 'listen':parent.listen();break;
        case 'stop-listening':await parent.stopListening();break;case 'accept-ack':await parent.acceptAck(id!);break;case 'prepare-intent':await parent.prepareIntent();break;
        case 'publish-intent':await parent.publishIntent();break;case 'accept-reverse':await parent.acceptReverse(id!);break;case 'resume':await parent.resumeForeground();break;
        case 'take-handoff':{
          await parent.stopListening();this.#check();const binding=owner.transportBinding();if(!binding.offerEventId32||!binding.peerAuthor32||!/^[0-9a-f]{64}$/.test(binding.offerEventId32)||!/^[0-9a-f]{64}$/.test(binding.peerAuthor32)||!/[1-9a-f]/.test(binding.offerEventId32)||!/[1-9a-f]/.test(binding.peerAuthor32))return refuse('record');
          const child=parent.takeHandoff();let io:ReverseRelayIo|undefined,leader:NativeReverseLeaderCoordinator|undefined;
          try{io=nativeReverseOwnerTransport(this.#reverseScope(owner),this.#relays,frames=>child.authorizePublication(frames));leader=new NativeReverseLeaderCoordinator(child,io,parent.view(),this.#relays);this.#check();const after=owner.transportBinding();
            if(this.#reverseRequester!==parent||after.offerEventId32!==binding.offerEventId32||after.peerAuthor32!==binding.peerAuthor32||!this.#reverseCurrent('requester'))return refuse('changed');
            this.#reverseLeader=leader;this.#reverseLeaderOwner=child;this.#removeReverseLeaderListener=leader.subscribe(()=>this.#emit());
          }catch(error){if(this.#reverseLeader===leader){this.#removeReverseLeaderListener?.();this.#removeReverseLeaderListener=undefined;this.#reverseLeader=undefined;this.#reverseLeaderOwner=undefined;}
            const closed=await Promise.allSettled([leader?leader.close():io?io.close():Promise.resolve(),parent.close()]);if(closed.some(row=>row.status==='rejected'))this.#cleanupFailed=true;throw error;}break;
        }
        default:return refuse('record');
      }this.#check();if(this.#reverseRequester!==parent)return refuse('changed');
    });
  }
  requestReverseLeader(action:ReverseLeaderAction,expected:NativeTakerContext,id?:string,maxWowSweepFeeAtoms?:string):Promise<void>{
    this.#takerContext(expected);const leader=this.#reverseLeader,owner=this.#reverseLeaderOwner;
    if(!leader||!owner||!readNativeReverseSourcePolicy(this.pair).historicalRequester)return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    if(action==='prepare-recovery'?typeof id!=='string'||!/^[0-9a-f]{64}$/.test(id):id!==undefined)return Promise.reject(new NativeSwapSessionRefusal('record'));
    if(action==='prepare-settlement'?typeof maxWowSweepFeeAtoms!=='string'||!/^[1-9][0-9]{0,19}$/.test(maxWowSweepFeeAtoms)||BigInt(maxWowSweepFeeAtoms)>0xffffffffffffffffn:maxWowSweepFeeAtoms!==undefined)return Promise.reject(new NativeSwapSessionRefusal('record'));
    return this.#run(async revision=>{if(this.#revision!==revision||this.#reverseLeader!==leader||this.#reverseLeaderOwner!==owner||!readNativeReverseSourcePolicy(this.pair).historicalRequester)return refuse('changed');
      switch(action){case 'open-catalog':await leader.openExistingRecoveryCatalog();break;case 'enroll-catalog':await leader.enrollRecoveryCatalog();break;
        case 'materialize':await leader.materializeLeader();break;case 'publish-accept':await leader.publishAccept();break;case 'listen':leader.listen();break;
        case 'stop-listening':await leader.stopListening();break;case 'prepare-recovery':await leader.prepareRecovery(id!);break;
        case 'open-store':await leader.openExistingSettlementStore();break;case 'enroll-store':await leader.enrollSettlementStore();break;
        case 'prepare-settlement':if(!this.#reverseCurrent('requester'))return refuse('unavailable');await leader.prepareSettlement(maxWowSweepFeeAtoms!);break;
        case 'take-settlement':{
          await leader.stopListening();this.#check();const handle=leader.takeHandoff();this.#settlement=handle;
          try{this.#check();if(this.#reverseLeader!==leader||this.#reverseLeaderOwner!==owner)return refuse('changed');if(this.#settlementPolicy(handle).settlementPreparation!=='available')return refuse('unavailable');
            this.#settlementView=Object.freeze({state:'ready',value:nativeSwapSettlementView(handle.metadata())});this.#readBackupFile(handle);
          }catch(error){await this.#retire(handle);this.#settlement=undefined;throw error;}break;
        }
        case 'resume':if(this.#reverseRequester?.view().foregroundSuspended)await this.#reverseRequester.resumeForeground();await leader.resumeForeground();break;default:return refuse('record');
      }this.#check();if(this.#reverseLeader!==leader||this.#reverseLeaderOwner!==owner)return refuse('changed');
    });
  }
  closeReverse(expected:NativeTakerContext):Promise<void>{
    this.#takerContext(expected);if(!this.#hasReverse())return Promise.reject(new NativeSwapSessionRefusal('phase'));
    return this.#run(async()=>{const handles=[this.#settlement,this.#taker,this.#reverseLeader,this.#reverseMaker,this.#reverseRequester].filter((value):value is OwnedSettlementHandle|NativeFollowerCoordinator|NativeReverseLeaderCoordinator|NativeReverseMakerCoordinator|NativeReverseRequesterCoordinator=>Boolean(value));
      await Promise.all(handles.map(handle=>this.#retire(handle)));this.#check();this.#removeTakerListener?.();this.#removeReverseMakerListener?.();this.#removeReverseRequesterListener?.();this.#removeReverseLeaderListener?.();
      this.#removeTakerListener=this.#removeReverseMakerListener=this.#removeReverseRequesterListener=this.#removeReverseLeaderListener=undefined;
      this.#forgetFundingContinuation();
      this.#taker=undefined;this.#reverseLeader=undefined;this.#reverseLeaderOwner=undefined;this.#reverseMaker=undefined;this.#reverseMakerOwner=undefined;this.#reverseMakerMaxFee=undefined;this.#reverseRequester=undefined;this.#reverseRequesterOwner=undefined;this.#reverseRequesterOffer=undefined;this.#settlement=undefined;
      this.#settlementView=Object.freeze({state:'unavailable',reason:'not-prepared'});this.#backupFile=Object.freeze({phase:'unavailable',platform:null});
    });
  }
  async #stopDiscovery():Promise<void>{const scanner=this.#scanner;this.#scannerAbort?.abort();
    if(scanner)await scanner.close();await Promise.allSettled([...this.#offerInspections]);
    if(this.#scanner===scanner){this.#scanner=undefined;this.#scannerAbort=undefined;if(this.#offerScan==='scanning')this.#offerScan='closed';}
  }
  /** Explicit relay scan only. The constructor and route mounting remain local. */
  scanOffers(relayUrls:readonly string[],cancelSignal?:AbortSignal):Promise<void>{
    if(cancelSignal!==undefined&&!(cancelSignal instanceof AbortSignal))return Promise.reject(new NativeSwapSessionRefusal('record'));cancelSignal?.throwIfAborted();
    this.#check();if(readNativeSwapSourcePolicy(this.pair).takerAuthoring!=='available'||isActionPopup()||this.#maker||this.#taker||this.#followerRecovery||this.#fundedRecovery||this.#settlement||this.#hasReverse())return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const relays=nativeMakerRelaySelection(relayUrls);
    return this.#run(async()=>{cancelSignal?.throwIfAborted();this.#takerForeground();await this.#stopDiscovery();cancelSignal?.throwIfAborted();this.#check();this.#relays=relays;
      for(const row of this.#offers.values())row.wire.fill(0);this.#offers.clear();
      const abort=new AbortController();this.#scannerAbort=abort;const cancel=()=>abort.abort();cancelSignal?.addEventListener('abort',cancel,{once:true});if(cancelSignal?.aborted)cancel();
      const scanner=new NativeMakerRelay({signal:abort.signal,historyStart:Math.max(0,Math.floor(Date.now()/1000)-172800),assertCurrent:()=>{this.#takerForeground();if(abort.signal.aborted)return refuse('closed');},trackTerminal:terminal=>{
        this.#jobs.add(terminal);void terminal.then(()=>this.#jobs.delete(terminal),()=>{this.#cleanupFailed=true;this.#jobs.delete(terminal);});
      }},relays);this.#scanner=scanner;
      const listener=scanner.listen(message=>{
        if(this.#offerInspections.size>=8||this.#offers.size>=12||this.#closing||abort.signal.aborted)return;
        const wire=new Uint8Array(message.wire);let retained=false;
        const work=Promise.resolve().then(async()=>{try{this.#takerForeground();const offer=await inspectNativeFollowerOffer(wire);this.#takerForeground();if(!this.#matchesPair(offer.proposal,true))return;
          if(abort.signal.aborted||this.#scanner!==scanner||this.#taker||Number(offer.validUntil)<=Math.floor(Date.now()/1000))return;
          const event=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(wire));
          if(event.id!==offer.eventId32||typeof event.pubkey!=='string'||!/^[0-9a-f]{64}$/.test(event.pubkey)||offer.digest32!==bytesToHex(sha256(wire))||this.#offers.has(offer.digest32)||this.#offers.size>=12)return;
          this.#offers.set(offer.digest32,{offer,wire});retained=true;this.#emit();
        }catch{/* Unsolicited relay data cannot initialize a taker. */}finally{if(!retained)wire.fill(0);}});
        this.#offerInspections.add(work);void work.then(()=>this.#offerInspections.delete(work),()=>this.#offerInspections.delete(work));
     }, 90 /* peers answer in seconds to a minute; 30 s missed real relays */);
      this.#offerScan='scanning';
      void listener.done.then(async outcome=>{cancelSignal?.removeEventListener('abort',cancel);await listener.close();await scanner.close();if(this.#scanner===scanner&&!this.#closing){this.#offerScan=outcome;this.#scanner=undefined;this.#scannerAbort=undefined;this.#emit();}}).catch(()=>{if(this.#scanner===scanner){this.#offerScan='unknown';this.#emit();}});
    });
  }
  stopOfferScan():Promise<void>{return this.#run(async()=>{await this.#stopDiscovery();this.#check();});}
  /**
   * A swap cannot be verified without the backend's native chain evidence. Starting one against a backend that says it has
   * none would make the peer lock real coins that this wallet could never confirm, so refuse before any message is sent.
   * Only an explicit "false" refuses: an unreachable or older backend is left to the in-swap wait, which explains itself.
   */
  /** A new bid needs affirmative native evidence support for both chains. */
  async #assertNativeEvidenceBackend():Promise<void>{
    try{await assertNativeEvidenceSupport(this.pair,()=>api.getCapabilities());}
    catch(error){try{console.error('[swap-owner] backend lacks affirmed native chain evidence',{reason:(error as NativeEvidenceBackendRefusal).reason,missing:(error as NativeEvidenceBackendRefusal).missing});}catch{/* diagnostics only */}throw error;}
  }
  takeOffer(digest32:string,maxWowFeeAtoms:string,expected:NativeTakerContext):Promise<void>{
    this.#takerContext(expected);if(this.#takerAvailability()!=='available'||this.#maker||this.#taker||this.#followerRecovery||this.#fundedRecovery||this.#settlement||this.#hasReverse())return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const selected=this.#offers.get(digest32);if(!selected)return Promise.reject(new NativeSwapSessionRefusal('record'));
    if(!/^[1-9][0-9]{0,19}$/.test(maxWowFeeAtoms)||BigInt(maxWowFeeAtoms)>0xffffffffffffffffn)return Promise.reject(new NativeSwapSessionRefusal('record'));
    const wire=new Uint8Array(selected.wire),relays=this.#relays;
    return this.#run(async revision=>{let owner:OwnedInitialActiveFollowerHandle|undefined,io:NativeFollowerIo|undefined,coordinator:NativeFollowerCoordinator|undefined;
      try{if(this.#revision!==revision)return refuse('changed');await this.#assertNativeEvidenceBackend();await this.#stopDiscovery();this.#takerForeground();const current=await inspectNativeFollowerOffer(wire);this.#check();if(!this.#matchesPair(current.proposal,true))return refuse('changed');
        if(current.digest32!==digest32||current.validUntil!==selected.offer.validUntil||this.#takerAvailability()!=='available')return refuse('changed');
        owner=await createInitialActiveOwnedFollower(wire,this.#controller.signal,{relayUrls:relays,maxWowFeeAtoms});this.#check();
        await owner.configureRecovery(maxWowFeeAtoms);this.#check();
        io=nativeFollowerTransport({pair:this.pair,signal:this.#controller.signal,historyStart:Math.max(0,Math.floor(Date.now()/1000)-60),author32:null,offerEventId:current.eventId32,
          assertCurrent:()=>this.#check(),trackTerminal:terminal=>{this.#jobs.add(terminal);void terminal.then(()=>this.#jobs.delete(terminal),()=>{this.#cleanupFailed=true;this.#jobs.delete(terminal);});}},relays);
        coordinator=new NativeFollowerCoordinator(owner,io);this.#check();let capture:ForwardTakerCapture|undefined;
        try{
          const historical=currentHistoricalFollowerSupport(this.pair);if(!historical)return refuse('changed');
          const historicalIdentity=JSON.stringify(historical),source=await ordinaryPublicNativeSource(this.pair);this.#check();source.assertCurrent();
          if(JSON.stringify(currentHistoricalFollowerSupport(this.pair))!==historicalIdentity
            ||(['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'] as const).some(key=>historical.source[key]!==source.source[key]))return refuse('changed');
          coordinator.captureOfferEvent(current.digest32,current.eventId32);
          capture=Object.freeze({digest32:current.digest32,eventId32:current.eventId32,offer:current,owner,coordinator,historicalIdentity,source});
        }catch{/* Capture is optional and grants no trade authority. */}
        this.#check();if(this.#takerAvailability()!=='available')return refuse('changed');this.#taker=coordinator;this.#forwardTakerCapture=capture;
        this.#proposal=Object.freeze({...current.proposal,deadline:owner.observe().validUntil});
        this.#takerTerms=Object.freeze({coordinator,terms:Object.freeze({digest32:current.digest32,payPrivacyAtoms:current.proposal.amount_to,receiveUtxoAtoms:current.proposal.amount_from,offerValidUntil:Number(current.validUntil),fundingDeadline:null})});
        this.#removeTakerListener=coordinator.subscribe(()=>{this.#emit();});
      }catch(primary){if(this.#taker===coordinator){this.#removeTakerListener?.();this.#removeTakerListener=undefined;this.#taker=undefined;this.#forwardTakerCapture=undefined;}
        const results=await Promise.allSettled([coordinator?coordinator.close():owner?owner.close():Promise.resolve(),io?io.close():Promise.resolve()]);
        if(results.some(result=>result.status==='rejected')){this.#cleanupFailed=true;throw new AggregateError([primary],'Native taker initialization and retirement failed');}throw primary;
      }finally{wire.fill(0);}
    });
  }
  #forgetFundingContinuation(): void {
    clearTimeout(this.#continuationTimer);
    this.#continuationTimer = undefined;
    this.#authorizedFollower = undefined;
    this.#continuationPaused = false;
  }

  continueFunding(expected: NativeTakerContext): void {
    this.#takerContext(expected);
    const owner = this.#taker;
    if (!owner || this.#busy || this.#takerAvailability() !== 'available') return refuse('unavailable');
    const state = owner.view();
    if (state.busy || state.foregroundSuspended) return refuse('busy');
    if (owner !== this.#authorizedFollower && !['recovery-ready', 'deposit-signed'].includes(state.phase)) return refuse('phase');
    this.#authorizedFollower = owner;
    this.#continuationPaused = false;
    this.#emit();
  }

  retryTakerContinuation(expected: NativeTakerContext): void {
    this.#takerContext(expected);
    if (!this.#taker || !this.#continuationPaused || this.#busy || this.#takerAvailability() !== 'available') return refuse('phase');
    this.#continuationPaused = false;
    this.#emit();
  }

  // Browser file gestures stay in the visible view. Funding approval stays bound to its owner.
  #scheduleContinuation(view: NativeSwapSessionView): void {
    const owner = this.#taker, approved = Boolean(owner && this.#authorizedFollower === owner);
    if (!owner || this.#continuationRunning || this.#continuationPaused ||
        this.#continuationTimer || view.closed || view.busy || !view.taker || view.taker.busy ||
        view.taker.foregroundSuspended || view.takerAvailability !== 'available') return;
    const next = sessionAutoStep(view.taker, approved);
    if (!next) return;
    this.#continuationTimer = setTimeout(async () => {
      this.#continuationTimer = undefined;
      if (this.#closing || this.#taker !== owner || (this.#authorizedFollower === owner) !== approved) return;
      // The native owner requires physical focus before entering a recovery action.
      // Losing focus while waiting must not start an action that would retire that owner.
      if (typeof document !== 'undefined' && (document.visibilityState !== 'visible' || !document.hasFocus())) return;
      this.#continuationRunning = true;
      try {
        const current = this.view();
        if (current.busy || !current.taker || current.taker.busy || current.taker.foregroundSuspended ||
            current.takerAvailability !== 'available') return;
        const step = sessionAutoStep(current.taker, approved);
        if (step?.action === next.action && step.id === next.id) {
          await this.requestTaker(step.action, {scopeKey: current.scopeKey, revision: current.revision}, step.id);
        }
      } catch {
        // Leave uncertain effects with the coordinator. Returning to the trade permits an explicit review.
        if (this.#taker === owner) this.#continuationPaused = true;
      } finally {
        this.#continuationRunning = false;
        if (!this.#closing) this.#emit();
      }
    }, next.poll ? followerPollDelay(view.taker) : 0);
  }
  requestTaker(action:NativeTakerAction,expected:NativeTakerContext,id?:string):Promise<void>{
    this.#takerContext(expected);const taker=this.#taker,reverse=this.#reverseMaker;
    const historicalActions:readonly NativeTakerAction[]=['listen','stop-listening','reconcile-deposit','observe-deposit','prepare-claim','dispatch-claim','observe-claim-credit','prepare-swipe','dispatch-swipe','prepare-sweep','sign-sweep','dispatch-wow-sweep','prepare-file','verify-file','resume'];
    const allowed=()=>reverse?readNativeReverseSourcePolicy(this.pair).historicalMaker&&(action!=='prepare-deposit'||this.#reverseCurrent('maker')):
      readNativeSwapSourcePolicy(this.pair).takerAuthoring==='available'||Boolean(taker&&historicalActions.includes(action)&&this.#forwardFollowerHistorical(taker,action==='resume'));
    if(!taker||!allowed()||!takerActions.has(action))return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const candidate=['accept-ack','verify-accept','prepare-msg3','retain-lock','prepare-claim'].includes(action);
    if(candidate?(typeof id!=='string'||!(/^[0-9a-f]{64}$/.test(id)||/^[0-9a-f]{56}$/.test(id))):id!==undefined)return Promise.reject(new NativeSwapSessionRefusal('record'));
    return this.#run(async revision=>{if(this.#revision!==revision||this.#taker!==taker||this.#reverseMaker!==reverse||!allowed())return refuse('changed');
      switch(action){
        case 'prepare-connect':await taker.prepareConnect();break;case 'publish-connect':await taker.publish('connect');break;
        case 'accept-ack':await taker.acceptAck(id!);break;case 'prepare-bid':await taker.prepareBid();break;case 'publish-bid':await taker.publish('bid');break;
        case 'verify-accept':taker.verifyAccept(id!);break;case 'prepare-msg3':await taker.prepareMsg3(id!);break;case 'publish-msg3':await taker.publish('msg3');break;
        case 'listen':taker.listen();break;case 'stop-listening':await taker.stopListening();break;case 'retain-lock':await taker.retainLock(id!);break;
        case 'prepare-recovery':await taker.prepareRecovery();break;case 'prepare-file':await taker.prepareFile();break;case 'verify-file':await taker.verifyFile();break;
        case 'prepare-deposit': {
          const fundingCurrent = () => {
            this.#check();
            const view = taker.view();
            if (this.#taker !== taker || this.#reverseMaker !== reverse || !allowed() ||
                view.phase !== 'recovery-ready' || view.backupVersion !== 'base' || view.foregroundSuspended)
              return refuse('changed');
          };
          if (this.pair.id === 'btc-xmr' && this.#style === 'namespaced') {
            fundingCurrent();
            if (this.#continuationPaused) return refuse('phase');
            try {
              await prepareSwapXmrDecoys(api, AbortSignal.any([this.#walletSignal, this.#controller.signal]), fundingCurrent);
            } catch (error) {
              if (this.#taker === taker) this.#continuationPaused = true;
              throw error;
            }
            fundingCurrent();
          }
          await taker.prepareDeposit(this.#authorizedFollower === taker);
          break;
        }case 'broadcast-deposit':await taker.broadcastDeposit();break;case 'reconcile-deposit':await taker.reconcileDeposit();break;
        case 'observe-deposit':await taker.observeDeposit();break;case 'prepare-claim':await taker.prepareClaim(id!);break;case 'dispatch-claim':await taker.dispatch('claim');break;case 'observe-claim-credit':await taker.observeClaimCredit();break;
        case 'prepare-swipe':await taker.prepareSwipe();break;case 'dispatch-swipe':await taker.dispatch('swipe');break;
        case 'prepare-sweep':await taker.prepareSweep();break;case 'sign-sweep':await taker.signSweep();break;case 'dispatch-wow-sweep':await taker.dispatch('wow-sweep');break;
        case 'resume':if(reverse?.view().foregroundSuspended)await reverse.resumeForeground();await taker.resumeForeground();break;
      }
      this.#check();if(this.#taker!==taker||this.#reverseMaker!==reverse||!allowed())return refuse('changed');
    });
  }
  setFollowerBackupFolder(enable: boolean, expected: NativeTakerContext): Promise<void> {
    this.#takerContext(expected);
    if (!this.#taker || this.#busy || this.#takerAvailability() !== 'available') return refuse('unavailable');
    return this.#taker.setBackupFolder(enable);
  }

  takerFileGesture(action:'save'|'reopen',expected:NativeTakerContext):Promise<void>{
    this.#takerContext(expected);const taker=this.#taker,reverse=this.#reverseMaker;
    const allowed=()=>reverse?readNativeReverseSourcePolicy(this.pair).historicalMaker:readNativeSwapSourcePolicy(this.pair).takerAuthoring==='available'||Boolean(taker&&this.#forwardFollowerHistorical(taker));
    if(!taker||this.#busy||!allowed()||!['save','reopen'].includes(action))return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    let resolve!:()=>void,reject!:(error:unknown)=>void;const started=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});this.#busy=true;
    const pending=started.then(()=>{this.#check();if(this.#taker!==taker||this.#reverseMaker!==reverse||!allowed())return refuse('changed');}).catch(error=>{this.#recordFailure(error);throw error;}).finally(()=>{this.#busy=false;this.#emit();}).then(()=>{this.#check();});
    const retirement=pending.then(()=>{},()=>{});this.#jobs.add(retirement);void retirement.then(()=>this.#jobs.delete(retirement));
    try{const actual=taker.fileGesture(action);void actual.then(resolve,reject);}catch(error){reject(error);}this.#emit();return pending;
  }
  /** Restore only this wallet's authenticated archive and existing local recovery records. */
  openFollowerRecoveryFile(file:File,cancelSignal:AbortSignal):Promise<void>{
    this.#check();cancelSignal.throwIfAborted();
    if(readNativeSwapRecoverySourcePolicy().followerRecovery!=='available'||isActionPopup()||this.#maker||this.#taker||this.#fundedRecovery||this.#settlement||this.#followerRecovery||this.#hasReverse()
      ||!(this.#wallet.seed instanceof Uint8Array)||this.#wallet.seed.length!==64||!(file instanceof File)||file.size<40||file.size>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)
      return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    return this.#run(async()=>{let bytes:Uint8Array|undefined,controller:NativeFollowerRecoveryController|undefined,admitted=false;
      try{cancelSignal.throwIfAborted();this.#takerForeground();await this.#stopDiscovery();
        bytes=new Uint8Array(await file.arrayBuffer());cancelSignal.throwIfAborted();this.#takerForeground();
        if(bytes.length!==file.size)return refuse('record');
        controller=await NativeFollowerRecoveryController.open(this.#wallet,bytes,{signal:this.#controller.signal,
          assertCurrent:()=>{this.#check();if(!admitted)cancelSignal.throwIfAborted();},
          trackTerminal:terminal=>{this.#jobs.add(terminal);void terminal.then(()=>this.#jobs.delete(terminal),()=>{this.#cleanupFailed=true;this.#jobs.delete(terminal);});}});
        cancelSignal.throwIfAborted();this.#check();this.#followerRecovery=controller;
        this.#removeFollowerRecoveryListener=controller.subscribe(()=>{this.#emit();});admitted=true;
      }catch(primary){if(controller){try{await this.#retire(controller);}catch(cleanup){throw new AggregateError([primary,cleanup],'Native recovery opening and retirement failed');}}throw primary;}
      finally{bytes?.fill(0);}
    });
  }
  observeFollowerRecoveryClaim(expected:NativeTakerContext):Promise<void>{
    this.#takerContext(expected);const controller=this.#followerRecovery;
    if(!controller||readNativeSwapRecoverySourcePolicy().followerRecovery!=='available')return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    return this.#run(async()=>{if(this.#followerRecovery!==controller)return refuse('changed');await controller.observeClaimCredit();this.#check();});
  }
  requestFollowerRecovery(action:FollowerEconomicAction,expected:NativeTakerContext,digest32?:string):Promise<void>{
    this.#takerContext(expected);const controller=this.#followerRecovery;
    if(!controller||readNativeSwapRecoverySourcePolicy().followerRecovery!=='available')return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    return this.#run(async()=>{if(this.#followerRecovery!==controller)return refuse('changed');await controller.request(action,digest32);this.#check();});
  }
  followerRecoveryMessage(text:string,expected:NativeTakerContext):void{
    this.#takerContext(expected);if(this.#busy||!this.#followerRecovery)return refuse('phase');this.#followerRecovery.addMessage(text);
  }
  scanFollowerRecoveryMessages(relays:readonly string[],expected:NativeTakerContext):void{
    this.#takerContext(expected);if(this.#busy||!this.#followerRecovery)return refuse('phase');this.#followerRecovery.scanMessages(relays);
  }
  resumeFollowerRecovery(expected:NativeTakerContext):Promise<void>{
    this.#takerContext(expected);const controller=this.#followerRecovery;if(!controller)return Promise.reject(new NativeSwapSessionRefusal('phase'));
    return this.#run(async()=>{await controller.suspendForeground();this.#check();controller.resumeForeground();});
  }
  closeFollowerRecovery(expected:NativeTakerContext):Promise<void>{
    this.#takerContext(expected);const controller=this.#followerRecovery;if(!controller)return Promise.reject(new NativeSwapSessionRefusal('phase'));
    return this.#run(async()=>{await this.#retire(controller);this.#check();this.#removeFollowerRecoveryListener?.();this.#removeFollowerRecoveryListener=undefined;this.#followerRecovery=undefined;});
  }
  closeTaker(expected:NativeTakerContext):Promise<void>{
    if(this.#reverseMaker)return this.closeReverse(expected);
    this.#takerContext(expected);const taker=this.#taker;if(!taker)return Promise.reject(new NativeSwapSessionRefusal('phase'));
    return this.#run(async()=>{await this.#retire(taker);this.#check();this.#forgetFundingContinuation();this.#removeTakerListener?.();this.#removeTakerListener=undefined;this.#taker=undefined;this.#forwardTakerCapture=undefined;});
  }
  async suspendForeground(): Promise<void> {
    if (this.#closing) return this.#closing;
    this.#privateRetainedHistory=null;
    this.#retainedHistoryController?.abort();
    if(this.#fundedRecovery||this.#fundedRecoveryView)return this.close();
    this.#backupPreparationFailure=undefined;
    this.#foregroundJobs++;
    try{
      this.#emit();await this.#stopDiscovery();
      if (this.#maker) await this.#maker.suspendForeground();
      if (this.#taker) await this.#taker.suspendForeground();
      if(this.#reverseMaker)await this.#reverseMaker.suspendForeground();
      if(this.#reverseRequester)await this.#reverseRequester.suspendForeground();
      if(this.#reverseLeader)await this.#reverseLeader.suspendForeground();
      if(this.#followerRecovery)await this.#followerRecovery.suspendForeground();
    }finally{this.#foregroundJobs--;this.#emit();}
  }
  resumeForeground(): Promise<void> {
    if(this.#reverseLeader&&this.#reverseRequester){const leader=this.#reverseLeader,parent=this.#reverseRequester;
      return this.#run(async revision=>{if(this.#revision!==revision||this.#reverseLeader!==leader||this.#reverseRequester!==parent)return refuse('changed');
        if(parent.view().foregroundSuspended)await parent.resumeForeground();this.#check();
        if(leader.view().foregroundSuspended)await leader.resumeForeground();this.#check();
        const handle=this.#settlement;if(handle&&this.#backupFile.phase==='pending-verification'){
          if(this.#settlementPolicy(handle).settlementPreparation!=='available')return refuse('unavailable');
          try{await handle.verifyReadyBackupFile();this.#check();this.#readBackupFile(handle);}catch(error){this.#backupFailureView(handle);throw error;}
        }
      });
    }
    const maker = this.#owner();
    return this.#run(async revision => {
      if (this.#revision !== revision || this.#maker !== maker) return refuse('changed');
      const suspended = maker.view().foregroundSuspended;
      if (suspended) {
        await maker.suspendForeground(); this.#check(); if (this.#maker !== maker) return refuse('changed');
        maker.resumeForeground(); this.#check();
      }
      const handle = this.#settlement;
      if (handle && this.#backupFile.phase === 'pending-verification') {
        if (this.#settlementPolicy(handle).settlementPreparation !== 'available') return refuse('unavailable');
        try { await handle.verifyReadyBackupFile(); this.#check(); this.#readBackupFile(handle); }
        catch (error) { this.#backupFailureView(handle); throw error; }
      } else if (!suspended) return refuse('phase');
    });
  }
  stopLocalOffer(): Promise<void> {
    return this.#run(async () => {
      const maker = this.#owner();
      if (!['offer-prepared', 'awaiting-connect'].includes(maker.view().phase)) return refuse('phase');
      await this.#retire(maker); this.#check(); this.#removeMakerListener?.(); this.#removeMakerListener = undefined; this.#maker = undefined;this.#firstCaseOwner=undefined;this.#firstCaseKind=undefined;
    });
  }
  close(): Promise<void> {
    if (this.#closing) return this.#closing;
    let resolve!: () => void, reject!: (error: unknown) => void;
    this.#closing = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    this.#forgetFundingContinuation();
    this.#fundedRecoveryView=null;
    this.#privateContinuation=null;
    this.#privateDepositObservation=null;
    this.#backupPreparationFailure=undefined;
    this.#backupFile = Object.freeze({phase: 'closed', platform: this.#backupFile.platform});
    this.#controller.abort();this.#scannerAbort?.abort();this.#removeTakerListener?.();this.#removeFollowerRecoveryListener?.();this.#removeReverseMakerListener?.();this.#removeReverseRequesterListener?.();this.#removeReverseLeaderListener?.(); this.#removeMakerListener?.(); this.#removeBackendListener();
    for(const row of this.#offers.values())row.wire.fill(0);this.#offers.clear();for(const row of this.#reverseOffers.values())row.wire.fill(0);this.#reverseOffers.clear();this.#offerScan='closed';
    this.#walletSignal.removeEventListener('abort', this.#revoked);
    if (typeof window !== 'undefined') { window.removeEventListener('blur', this.#blur); window.removeEventListener('focus', this.#resumeContinuation); }
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.#hidden);
    this.#emit();
    void (async () => {
      const handles = [this.#maker, this.#settlement,this.#fundedRecovery,this.#taker,this.#scanner,this.#followerRecovery,this.#reverseMaker,this.#reverseRequester,this.#reverseLeader].filter((value): value is NativeMakerCoordinator | OwnedSettlementHandle | NativeFollowerCoordinator | NativeMakerRelay | NativeFollowerRecoveryController | NativeReverseMakerCoordinator | NativeReverseRequesterCoordinator | NativeReverseLeaderCoordinator => Boolean(value));
      await Promise.allSettled([...handles.map(handle => this.#retire(handle)), ...this.#jobs,...this.#offerInspections]);
      while (this.#cleanups.size) await Promise.allSettled([...this.#cleanups]);
      if (this.#cleanupFailed) throw new NativeSwapSessionRefusal('closed');
    })().then(resolve, reject);
    return this.#closing;
  }
}
