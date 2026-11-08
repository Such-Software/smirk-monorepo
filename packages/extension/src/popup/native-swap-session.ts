/// <reference path="../../../core/src/internal/native-first-leader-platform.d.ts" />
/** Wallet-scoped ownership above route mounting. Public views contain no execution handles. */
import {MAX_NATIVE_SETTLEMENT_BACKUP_BYTES} from '../../../core/dist/swaps/basicswap/settlement-backup-format.js';
import { api, chainProviders, BACKEND_CONFIG_KEY, type UnlockedWallet } from '@smirk/core';
import { settlementBackendIdentity, smirkBackendBinding, utxoProviderGeneration, type SettlementRecoverySummaryResult } from '@smirk/core/internal/wallet-authority';
import type { NativeSwapAvailability, NativeSwapNotice, NativeSwapBackupFileView, NativeSwapSettlementResult, NativeSwapSettlementRequest, NativeSwapSettlementActionName } from '@smirk/ui';
import { backendScope, type BackendScope } from './backend-generation';
import { storage, walletKeystore } from './singletons';
import { isActionPopup } from './surface';
import { NativeMakerRelay, nativeMakerRelaySelection } from './native-maker-relay';
import { NativeFollowerCoordinator, NativeFollowerCoordinatorRefusal, type NativeFollowerView, type NativeFollowerIo } from './native-follower-coordinator';
import {NativeFollowerRecoveryController,type NativeFollowerRecoveryView} from './native-follower-recovery-controller';
import type {FollowerEconomicAction} from '../../../core/dist/swaps/basicswap/protocol-bridge-host.js';
import { nativeFollowerTransport } from './native-follower-transport';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { type NativeMakerCoordinator, type NativeMakerView } from './native-maker-coordinator';
import { FIRST_ORIGINAL_LEADER_SURFACE } from '@smirk/internal/native-first-leader-platform';
import { ordinaryLeaderPresentation,refreshOrdinaryLeaderPresentation,dispatchOrdinaryLeaderSettlement,createFirstDesktopLeaderMaker, readFirstDesktopLeaderTerms, createFirstNativeLeaderMaker, firstNativeLeaderMakerPresentation, readFirstNativeLeaderTerms, type FirstNativeLeaderMakerTerms, exportFirstNativeLeaderPublicCase, type FirstNativeLeaderPublicCase, createNativeMaker, listNativeSettlementSummaries, openNativeSettlement, openNativeFundedSettlement, observeOwnedHistoricalRecipient, type NativeFundedRecipientView,
  inspectNativeFollowerOffer, createInitialActiveOwnedFollower, ProtocolOwnerRefusal, type NativeFollowerOffer, type OwnedInitialActiveFollowerHandle, type OwnedJournalProposal, type OwnedSettlementHandle } from './protocol-owner';
import { NATIVE_SWAP_DISCOVERY_RECIPIENT, readNativeSwapSourcePolicy } from './native-swap-policy';
import { makerSettlementRequest, makerSettlementViewContext, makerSettlementContext, assertMakerSettlementContext, NativeMakerSettlementPolicyRefusal, type MakerSettlementViewContext } from './native-maker-settlement-policy';
import { nativeSwapSettlementView } from './native-swap-settlement-view';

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
  readonly taker:NativeFollowerView|null;
  readonly followerRecovery:NativeFollowerRecoveryView|null;
  readonly takerAvailability:'available'|'unavailable'|'needs-full-unlock'|'needs-persistent-window'|'needs-duration';
  readonly offers:readonly NativeFollowerOffer[];
  readonly offerScan:'idle'|'scanning'|'elapsed'|'closed'|'unknown'|'limit';
  readonly settlement: NativeSwapSettlementResult;
  readonly fundedRecovery: Readonly<{id:string;result:NativeFundedRecipientView|Readonly<{state:'checking'}>}>|null;
  readonly backupFile: NativeSwapBackupFileView;
  readonly recoveries: Recovery;
  readonly relays: readonly string[];
  readonly proposal: OwnedJournalProposal | null;
  readonly notice: NativeSwapNotice | null;
}
export interface NativeTakerContext {readonly scopeKey:string;readonly revision:number}
export type NativeTakerAction='prepare-connect'|'publish-connect'|'accept-ack'|'prepare-bid'|'publish-bid'|'verify-accept'|'prepare-msg3'|'publish-msg3'
 |'listen'|'stop-listening'|'retain-lock'|'prepare-recovery'|'prepare-file'|'verify-file'|'prepare-deposit'|'broadcast-deposit'|'reconcile-deposit'
 |'observe-deposit'|'prepare-claim'|'dispatch-claim'|'observe-claim-credit'|'prepare-swipe'|'dispatch-swipe'|'prepare-sweep'|'sign-sweep'|'dispatch-wow-sweep'|'resume';
const takerActions=new Set<NativeTakerAction>(['prepare-connect','publish-connect','accept-ack','prepare-bid','publish-bid','verify-accept','prepare-msg3','publish-msg3','listen','stop-listening','retain-lock','prepare-recovery','prepare-file','verify-file','prepare-deposit','broadcast-deposit','reconcile-deposit','observe-deposit','prepare-claim','dispatch-claim','observe-claim-credit','prepare-swipe','dispatch-swipe','prepare-sweep','sign-sweep','dispatch-wow-sweep','resume']);
export class NativeSwapSessionRefusal extends Error {
  constructor(readonly cause: 'changed' | 'closed' | 'busy' | 'unavailable' | 'custody' | 'surface' | 'phase' | 'record' | 'outcome-unknown') {
    super(`Native swap session refused: ${cause}.`);
  }
}
const refuse = (cause: ConstructorParameters<typeof NativeSwapSessionRefusal>[0]): never => { throw new NativeSwapSessionRefusal(cause); };

/** Construct only for the actual unlocked wallet; construction performs no storage or service reads. */
export class NativeSwapSession {
  readonly #wallet: UnlockedWallet;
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
  #firstCaseOwner: NativeMakerCoordinator | undefined;
  #firstCaseKind:'browser'|'desktop'|undefined;
  #taker:NativeFollowerCoordinator|undefined;
  #followerRecovery:NativeFollowerRecoveryController|undefined;
  #removeFollowerRecoveryListener:(()=>void)|undefined;
  #removeTakerListener:(()=>void)|undefined;
  readonly #offers=new Map<string,{offer:NativeFollowerOffer;wire:Uint8Array;author32:string}>();
  readonly #offerInspections=new Set<Promise<void>>();
  #scanner:NativeMakerRelay|undefined; #scannerAbort:AbortController|undefined;
  #offerScan:NativeSwapSessionView['offerScan']='idle';
  #settlement: OwnedSettlementHandle | undefined;
  // Separate from #settlement: this handle never enters the effect-dispatch route.
  #fundedRecovery: OwnedSettlementHandle | undefined;
  #fundedRecoveryView: NativeSwapSessionView['fundedRecovery']=null;
  #revision = 0;
  #busy = false;
  #foregroundJobs = 0;
  #recoveries: Recovery = Object.freeze({ state: 'not-loaded' });
  #settlementView: NativeSwapSettlementResult = Object.freeze({ state: 'unavailable', reason: 'not-prepared' });
  #backupFile: NativeSwapBackupFileView = Object.freeze({ phase: 'unavailable', platform: null });
  #relays: readonly string[] = Object.freeze([]);
  #proposal: OwnedJournalProposal | null = null;
  #notice: NativeSwapNotice | null = null;
  #closing: Promise<void> | undefined;
  readonly #revoked = () => { void this.close().catch(() => {}); };
  readonly #blur = () => { void this.suspendForeground().catch(() => { this.#notice = 'outcome-unknown'; this.#revoked(); }); };
  readonly #hidden = () => { if (document.visibilityState !== 'visible') this.#blur(); };

  constructor(wallet: UnlockedWallet) {
    walletKeystore.assertUnlockedWallet(wallet);
    this.#walletExpiry = wallet.sessionExpiresAtMs;
    if (this.#walletExpiry !== undefined) this.#monoUntil = this.#lastMono + this.#walletExpiry - this.#lastWall;
    this.#wallet = wallet; this.#walletSignal = walletKeystore.captureSessionSignal(wallet);
    this.#walletGeneration = walletKeystore.captureSessionGeneration();
    this.#provider=chainProviders.utxo('ltc');this.#providerEpoch=utxoProviderGeneration(chainProviders,'ltc');this.#providerBinding=smirkBackendBinding(this.#provider);
    this.#backend = backendScope(api); this.#backendGeneration = api.getBackendGeneration(); this.#style = api.getWalletApiStyle();
    this.#removeBackendListener = storage.subscribe(key => { if (key === BACKEND_CONFIG_KEY) this.#revoked(); });
    this.#walletSignal.addEventListener('abort', this.#revoked, { once: true });
    if (typeof window !== 'undefined') window.addEventListener('blur', this.#blur);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.#hidden);
    this.#check();
  }
  #check(): void {
    if (this.#closing || this.#controller.signal.aborted) return refuse('closed');
    try {
      walletKeystore.assertUnlockedWallet(this.#wallet);
      const now = Date.now(), mono = performance.now();
      if (!Number.isSafeInteger(now) || now < this.#lastWall || !Number.isFinite(mono) || mono < this.#lastMono
        || mono >= this.#monoUntil || (this.#walletExpiry !== undefined && (!Number.isSafeInteger(this.#walletExpiry) || now >= this.#walletExpiry)))
        return refuse('changed');
      this.#lastWall = now; this.#lastMono = mono;
      if (this.#walletSignal.aborted || walletKeystore.captureSessionGeneration() !== this.#walletGeneration
        || walletKeystore.captureSessionSignal(this.#wallet) !== this.#walletSignal || !this.#backend.current()
        || api.getBackendGeneration() !== this.#backendGeneration || api.getWalletApiStyle() !== this.#style
        ||chainProviders.utxo('ltc')!==this.#provider||this.#providerEpoch===undefined||utxoProviderGeneration(chainProviders,'ltc')!==this.#providerEpoch
        ||!this.#providerBinding||smirkBackendBinding(this.#provider)!==this.#providerBinding||this.#providerBinding.client!==api) return refuse('changed');
    } catch { this.#revoked(); return refuse('changed'); }
  }
  #availability(): NativeSwapAvailability {
    if (this.#closing || readNativeSwapSourcePolicy().makerAuthoring !== 'available') return Object.freeze({ state: 'unavailable' });
    if (isActionPopup()) return Object.freeze({ state: 'needs-persistent-window' });
    if (!(this.#wallet.seed instanceof Uint8Array) || this.#wallet.seed.length !== 64) return Object.freeze({ state: 'needs-full-unlock' });
    return Object.freeze({ state: 'ready' });
  }
  #firstTerms():FirstNativeLeaderMakerTerms|null {
    const terms=FIRST_ORIGINAL_LEADER_SURFACE==='desktop'?readFirstDesktopLeaderTerms():readFirstNativeLeaderTerms();
    if(!terms||terms.walletFingerprint!==this.#wallet.fingerprint||terms.backendUrl!==this.#backend.url||terms.backendDialect!==this.#style
      ||terms.backendIdentity32!==settlementBackendIdentity(this.#backend.url,this.#style))return null;
    return terms;
  }
  #firstAvailability(terms:FirstNativeLeaderMakerTerms|null):NativeSwapAvailability {
    if(this.#closing||!terms||!readNativeSwapSourcePolicy().productAvailable)return Object.freeze({state:'unavailable'});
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
  #settlementPolicy(handle?:OwnedSettlementHandle) {
    if(!this.#firstCaseOwner)return ordinaryLeaderPresentation(this.#maker??undefined,handle);
    const value=this.#firstPresentation(handle);
    return {settlementPreparation:'available' as const,settlementActions:value.settlementActions};
  }
  view(): NativeSwapSessionView {
    if (!this.#closing) { try { this.#check(); } catch { /* Closed public state remains inspectable. */ } }
    return this.#snapshot();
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
    return Object.freeze({ scopeKey: this.#scopeKey, revision: this.#revision, closed: Boolean(this.#closing), busy: this.#busy||this.#foregroundJobs>0,
      backendLabel: this.#backend.url, backendIdentity32: settlementBackendIdentity(this.#backend.url, this.#style), availability: this.#availability(),
      settlementPreparation:settlementPolicy.settlementPreparation,settlementActions:settlementPolicy.settlementActions,
      firstMaker:firstTerms?Object.freeze({terms:firstTerms,availability:this.#firstAvailability(firstTerms),active:Boolean(this.#firstCaseOwner)}):null,
      maker, taker:this.#taker?.view()??null,followerRecovery:this.#followerRecovery?.view()??null,takerAvailability:this.#takerAvailability(),offers:Object.freeze(this.#closing?[]:[...this.#offers.values()].filter(row=>Number(row.offer.validUntil)>Math.floor(Date.now()/1000)).map(row=>row.offer)),offerScan:this.#offerScan, settlement: this.#settlementView, fundedRecovery:this.#fundedRecoveryView, backupFile: this.#backupFile, recoveries: this.#recoveries,
      relays: this.#relays, proposal: this.#proposal, notice: this.#notice });
  }
  #emit(): number {
    this.#revision++;
    const view = this.#snapshot();
    for (const listener of [...this.#listeners]) {
      if (view.closed !== Boolean(this.#closing)) break;
      if (!view.closed) { try { this.#check(); } catch { break; } }
      try { listener(view); } catch { /* Presentation does not own protocol outcomes. */ }
    }
    return view.revision;
  }
  subscribe(listener: (view: NativeSwapSessionView) => void): () => void {
    this.#check(); this.#listeners.add(listener); return () => { this.#listeners.delete(listener); };
  }
  #run(operation: (queuedRevision:number) => Promise<void>): Promise<void> {
    this.#check(); if (this.#busy) return Promise.reject(new NativeSwapSessionRefusal('busy'));
    this.#busy = true; this.#notice = null;
    let queuedRevision:number|undefined;
    const pending = Promise.resolve().then(() => { this.#check();if(queuedRevision===undefined)return refuse('changed');return operation(queuedRevision); }).then(() => { this.#check(); })
      .catch(error => { this.#recordFailure(error); throw error; });
    const completed = pending.finally(() => { this.#busy = false; this.#emit(); }).then(() => { this.#check(); });
    const retirement = completed.then(() => {}, () => {});
    this.#jobs.add(retirement); void retirement.then(() => { this.#jobs.delete(retirement); });
    queuedRevision=this.#emit(); return completed;
  }
  #recordFailure(error: unknown): void {
    if ((error instanceof ProtocolOwnerRefusal||error instanceof NativeFollowerCoordinatorRefusal) && error.cause === 'retirement') this.#cleanupFailed = true;
    if (!this.#closing) this.#notice = error instanceof NativeSwapSessionRefusal && error.cause === 'outcome-unknown' ? 'outcome-unknown'
      : error instanceof NativeSwapSessionRefusal || error instanceof NativeMakerSettlementPolicyRefusal || error instanceof NativeFollowerCoordinatorRefusal&&['owner','closed','phase','busy','candidate','bounds','foreground'].includes(error.cause) ? 'unavailable' : 'outcome-unknown';
  }
  #readBackupFile(handle: OwnedSettlementHandle): void {
    if (this.#settlement !== handle) return refuse('changed');
    const input = handle.readyBackupFileView(), fields = Object.getOwnPropertyDescriptors(input);
    if (Reflect.ownKeys(input).length !== 2 || !fields.phase || !('value' in fields.phase) || !fields.platform || !('value' in fields.platform)) return refuse('record');
    const phase = fields.phase.value, platform = fields.platform.value;
    if (typeof phase !== 'string' || platform === undefined || !['unavailable','not-prepared','ready-to-save','needs-reopen','pending-verification','verifying','verified','failed','closed'].includes(phase)
      || ![null,'browser','desktop'].includes(platform) || ['unavailable','not-prepared'].includes(phase) && platform !== null
      || ['ready-to-save','needs-reopen','pending-verification','verifying','verified'].includes(phase) && platform === null) return refuse('record');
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
    this.#busy = true; this.#notice = null;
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
    return this.#run(async revision => {
      if (this.#revision !== revision || this.#settlement !== handle) return refuse('changed');
      try { await handle.prepareReadyBackupFile(); this.#check(); this.#readBackupFile(handle); }
      catch (error) { this.#backupFailureView(handle); throw error; }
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
    if(this.#maker||this.#taker||this.#followerRecovery||this.#fundedRecovery||this.#settlement)return Promise.reject(new NativeSwapSessionRefusal('phase'));
    const check=(revision:number)=>{
      this.#check();if(this.#revision!==revision||this.#maker||this.#taker||this.#followerRecovery||this.#fundedRecovery||this.#settlement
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
    if (this.#maker||this.#taker||this.#followerRecovery||this.#fundedRecovery) return Promise.reject(new NativeSwapSessionRefusal('phase'));
    const relays = nativeMakerRelaySelection(relayUrls), proposal = Object.freeze({ ...input });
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
  publishOffer(): Promise<void> { return this.#run(async () => { await this.#owner().publish('offer'); }); }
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
      if(!this.#firstCaseOwner)await refreshOrdinaryLeaderPresentation(this.#settlement);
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
  openRecovery(id: string, relayUrls: readonly string[]): Promise<void> {
    this.#check();
    if (this.#maker || this.#taker || this.#followerRecovery || this.#fundedRecovery || this.#settlement || readNativeSwapSourcePolicy().historicalRecovery !== 'available')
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
  /** A saved Ready row is only a candidate. The genuine native opener proves funding. */
  checkReceivedWow(id:string,relayUrls:readonly string[]):Promise<void>{
    this.#check();
    if(this.#maker||this.#taker||this.#followerRecovery||this.#settlement||readNativeSwapSourcePolicy().historicalRecovery!=='available'
      ||(this.#fundedRecoveryView&&this.#fundedRecoveryView.id!==id))return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const row=this.#recoveries.state==='ready'?this.#recoveries.summaries.find(value=>value.id===id):undefined;
    if(!row||row.phase!=='Ready'||row.backendIdentity32!==settlementBackendIdentity(this.#backend.url,this.#style))return Promise.reject(new NativeSwapSessionRefusal('record'));
    if(!(this.#wallet.seed instanceof Uint8Array)||this.#wallet.seed.length!==64)return Promise.reject(new NativeSwapSessionRefusal('custody'));
    const relays=nativeMakerRelaySelection(relayUrls);
    return this.#run(async()=>{
      this.#fundedRecoveryView=Object.freeze({id,result:Object.freeze({state:'checking' as const})});const revision=this.#emit();
      const check=()=>{this.#check();if(this.#revision!==revision)return refuse('changed');};
      try{
        check();if(!this.#fundedRecovery)this.#fundedRecovery=await openNativeFundedSettlement(id,relays,this.#controller.signal);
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
    const firstOwner=this.#firstCaseOwner;
    const actions=()=>{if(this.#firstCaseOwner!==firstOwner)return refuse('changed');return this.#settlementPolicy(handle).settlementActions;};
    if(!actions().includes(action))return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    return this.#run(async queuedRevision=>{
      matches(Object.freeze({...context,revision:queuedRevision}));
      if(!actions().includes(action))return refuse('unavailable');
      let ok=true;
      if(!firstOwner)ok=await dispatchOrdinaryLeaderSettlement(handle,request);
      else switch(request.action){
        case 'register-wow-watch':await handle.registerWowWatch();break;
        case 'fund-lock':ok=(await handle.fundLock()).ok;break;
        case 'retry-funding-intent':ok=(await handle.retryFundingIntent()).ok;break;
        case 'observe-wow':await handle.observeWowDeposit(request.transaction32);break;
        case 'publish-msg4':await handle.publishMsg4(request.retry);break;
        case 'release-msg5':await handle.releaseMsg5(request.retry);break;
        case 'prepare-wow-sweep':await handle.prepareWowSweep();break;
        case 'publish-recovery':await handle.publishRecovery(request.kind,request.retry);break;
      }
      this.#check();if(this.#settlement!==handle)return refuse('changed');
      if(this.#firstCaseOwner!==firstOwner)return refuse('changed');if(firstOwner)this.#firstPresentation(handle);
      this.#settlementView=Object.freeze({state:'ready',value:nativeSwapSettlementView(handle.metadata())});
      if(!ok)return refuse('outcome-unknown');
    });
  }
  #takerAvailability():NativeSwapSessionView['takerAvailability'] {
    if(this.#closing||readNativeSwapSourcePolicy().takerAuthoring!=='available')return 'unavailable';
    if(isActionPopup())return 'needs-persistent-window';
    if(!(this.#wallet.seed instanceof Uint8Array)||this.#wallet.seed.length!==64)return 'needs-full-unlock';
    if(this.#taker)return 'available';
    const expiry=this.#walletExpiry;
    if(!Number.isSafeInteger(expiry)||expiry===undefined||expiry-Date.now()<=11400*1000)return 'needs-duration';
    return 'available';
  }
  #takerForeground():void{this.#check();if(typeof document==='undefined'||document.visibilityState!=='visible'||!document.hasFocus())return refuse('surface');}
  #takerContext(expected:NativeTakerContext):void {
    this.#check();const fields=Object.getOwnPropertyDescriptors(expected);
    if(Reflect.ownKeys(fields).length!==2||!fields.scopeKey||!('value'in fields.scopeKey)||!fields.revision||!('value'in fields.revision)
      ||fields.scopeKey.value!==this.#scopeKey||fields.revision.value!==this.#revision)return refuse('changed');
  }
  async #stopDiscovery():Promise<void>{const scanner=this.#scanner;this.#scannerAbort?.abort();
    if(scanner)await scanner.close();await Promise.allSettled([...this.#offerInspections]);
    if(this.#scanner===scanner){this.#scanner=undefined;this.#scannerAbort=undefined;if(this.#offerScan==='scanning')this.#offerScan='closed';}
  }
  /** Explicit relay scan only. The constructor and route mounting remain local. */
  scanOffers(relayUrls:readonly string[],cancelSignal?:AbortSignal):Promise<void>{
    if(cancelSignal!==undefined&&!(cancelSignal instanceof AbortSignal))return Promise.reject(new NativeSwapSessionRefusal('record'));cancelSignal?.throwIfAborted();
    this.#check();if(readNativeSwapSourcePolicy().takerAuthoring!=='available'||isActionPopup()||this.#maker||this.#taker||this.#followerRecovery||this.#fundedRecovery||this.#settlement)return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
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
        const work=Promise.resolve().then(async()=>{try{this.#takerForeground();const offer=await inspectNativeFollowerOffer(wire);this.#takerForeground();
          if(abort.signal.aborted||this.#scanner!==scanner||this.#taker||Number(offer.validUntil)<=Math.floor(Date.now()/1000))return;
          const event=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(wire));
          if(event.id!==offer.eventId32||typeof event.pubkey!=='string'||!/^[0-9a-f]{64}$/.test(event.pubkey)||offer.digest32!==bytesToHex(sha256(wire))||this.#offers.has(offer.digest32)||this.#offers.size>=12)return;
          this.#offers.set(offer.digest32,{offer,wire,author32:event.pubkey});retained=true;this.#emit();
        }catch{/* Unsolicited relay data cannot initialize a taker. */}finally{if(!retained)wire.fill(0);}});
        this.#offerInspections.add(work);void work.then(()=>this.#offerInspections.delete(work),()=>this.#offerInspections.delete(work));
      });
      this.#offerScan='scanning';
      void listener.done.then(async outcome=>{cancelSignal?.removeEventListener('abort',cancel);await listener.close();await scanner.close();if(this.#scanner===scanner&&!this.#closing){this.#offerScan=outcome;this.#scanner=undefined;this.#scannerAbort=undefined;this.#emit();}}).catch(()=>{if(this.#scanner===scanner){this.#offerScan='unknown';this.#emit();}});
    });
  }
  stopOfferScan():Promise<void>{return this.#run(async()=>{await this.#stopDiscovery();this.#check();});}
  takeOffer(digest32:string,maxWowFeeAtoms:string,expected:NativeTakerContext):Promise<void>{
    this.#takerContext(expected);if(this.#takerAvailability()!=='available'||this.#maker||this.#taker||this.#followerRecovery||this.#fundedRecovery||this.#settlement)return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const selected=this.#offers.get(digest32);if(!selected)return Promise.reject(new NativeSwapSessionRefusal('record'));
    if(!/^[1-9][0-9]{0,19}$/.test(maxWowFeeAtoms)||BigInt(maxWowFeeAtoms)>0xffffffffffffffffn)return Promise.reject(new NativeSwapSessionRefusal('record'));
    const wire=new Uint8Array(selected.wire),relays=this.#relays;
    return this.#run(async revision=>{let owner:OwnedInitialActiveFollowerHandle|undefined,io:NativeFollowerIo|undefined,coordinator:NativeFollowerCoordinator|undefined;
      try{if(this.#revision!==revision)return refuse('changed');await this.#stopDiscovery();this.#takerForeground();const current=await inspectNativeFollowerOffer(wire);this.#check();
        if(current.digest32!==digest32||current.validUntil!==selected.offer.validUntil||this.#takerAvailability()!=='available')return refuse('changed');
        owner=await createInitialActiveOwnedFollower(wire,this.#controller.signal);this.#check();
        await owner.configureRecovery(maxWowFeeAtoms);this.#check();
        io=nativeFollowerTransport({signal:this.#controller.signal,historyStart:Math.max(0,Math.floor(Date.now()/1000)-60),author32:selected.author32,offerEventId:current.eventId32,
          assertCurrent:()=>this.#check(),trackTerminal:terminal=>{this.#jobs.add(terminal);void terminal.then(()=>this.#jobs.delete(terminal),()=>{this.#cleanupFailed=true;this.#jobs.delete(terminal);});}},relays);
        coordinator=new NativeFollowerCoordinator(owner,io);this.#check();this.#taker=coordinator;
        this.#proposal=Object.freeze({...current.proposal,deadline:owner.observe().validUntil});
        this.#removeTakerListener=coordinator.subscribe(()=>{this.#emit();});
      }catch(primary){const results=await Promise.allSettled([coordinator?coordinator.close():owner?owner.close():Promise.resolve(),io?io.close():Promise.resolve()]);
        if(results.some(result=>result.status==='rejected')){this.#cleanupFailed=true;throw new AggregateError([primary],'Native taker initialization and retirement failed');}throw primary;
      }finally{wire.fill(0);}
    });
  }
  requestTaker(action:NativeTakerAction,expected:NativeTakerContext,id?:string):Promise<void>{
    this.#takerContext(expected);const taker=this.#taker;if(!taker||readNativeSwapSourcePolicy().takerAuthoring!=='available'||!takerActions.has(action))return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    const candidate=['accept-ack','verify-accept','prepare-msg3','retain-lock','prepare-claim'].includes(action);
    if(candidate?(typeof id!=='string'||!(/^[0-9a-f]{64}$/.test(id)||/^[0-9a-f]{56}$/.test(id))):id!==undefined)return Promise.reject(new NativeSwapSessionRefusal('record'));
    return this.#run(async revision=>{if(this.#revision!==revision||this.#taker!==taker)return refuse('changed');
      switch(action){
        case 'prepare-connect':await taker.prepareConnect();break;case 'publish-connect':await taker.publish('connect');break;
        case 'accept-ack':await taker.acceptAck(id!);break;case 'prepare-bid':await taker.prepareBid();break;case 'publish-bid':await taker.publish('bid');break;
        case 'verify-accept':taker.verifyAccept(id!);break;case 'prepare-msg3':await taker.prepareMsg3(id!);break;case 'publish-msg3':await taker.publish('msg3');break;
        case 'listen':taker.listen();break;case 'stop-listening':await taker.stopListening();break;case 'retain-lock':await taker.retainLock(id!);break;
        case 'prepare-recovery':await taker.prepareRecovery();break;case 'prepare-file':await taker.prepareFile();break;case 'verify-file':await taker.verifyFile();break;
        case 'prepare-deposit':await taker.prepareDeposit();break;case 'broadcast-deposit':await taker.broadcastDeposit();break;case 'reconcile-deposit':await taker.reconcileDeposit();break;
        case 'observe-deposit':await taker.observeDeposit();break;case 'prepare-claim':await taker.prepareClaim(id!);break;case 'dispatch-claim':await taker.dispatch('claim');break;case 'observe-claim-credit':await taker.observeClaimCredit();break;
        case 'prepare-swipe':await taker.prepareSwipe();break;case 'dispatch-swipe':await taker.dispatch('swipe');break;
        case 'prepare-sweep':await taker.prepareSweep();break;case 'sign-sweep':await taker.signSweep();break;case 'dispatch-wow-sweep':await taker.dispatch('wow-sweep');break;
        case 'resume':await taker.resumeForeground();break;
      }
      this.#check();if(this.#taker!==taker)return refuse('changed');
    });
  }
  takerFileGesture(action:'save'|'reopen',expected:NativeTakerContext):Promise<void>{
    this.#takerContext(expected);const taker=this.#taker;if(!taker||this.#busy||readNativeSwapSourcePolicy().takerAuthoring!=='available'||!['save','reopen'].includes(action))return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    let resolve!:()=>void,reject!:(error:unknown)=>void;const started=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});this.#busy=true;
    const pending=started.then(()=>{this.#check();if(this.#taker!==taker)return refuse('changed');}).catch(error=>{this.#recordFailure(error);throw error;}).finally(()=>{this.#busy=false;this.#emit();}).then(()=>{this.#check();});
    const retirement=pending.then(()=>{},()=>{});this.#jobs.add(retirement);void retirement.then(()=>this.#jobs.delete(retirement));
    try{const actual=taker.fileGesture(action);void actual.then(resolve,reject);}catch(error){reject(error);}this.#emit();return pending;
  }
  /** Restore only this wallet's authenticated archive and existing local recovery records. */
  openFollowerRecoveryFile(file:File,cancelSignal:AbortSignal):Promise<void>{
    this.#check();cancelSignal.throwIfAborted();
    if(readNativeSwapSourcePolicy().followerRecovery!=='available'||isActionPopup()||this.#maker||this.#taker||this.#fundedRecovery||this.#settlement||this.#followerRecovery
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
    if(!controller||readNativeSwapSourcePolicy().followerRecovery!=='available')return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    return this.#run(async()=>{if(this.#followerRecovery!==controller)return refuse('changed');await controller.observeClaimCredit();this.#check();});
  }
  requestFollowerRecovery(action:FollowerEconomicAction,expected:NativeTakerContext,digest32?:string):Promise<void>{
    this.#takerContext(expected);const controller=this.#followerRecovery;
    if(!controller||readNativeSwapSourcePolicy().followerRecovery!=='available')return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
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
    this.#takerContext(expected);const taker=this.#taker;if(!taker)return Promise.reject(new NativeSwapSessionRefusal('phase'));
    return this.#run(async()=>{await this.#retire(taker);this.#check();this.#removeTakerListener?.();this.#removeTakerListener=undefined;this.#taker=undefined;});
  }
  async suspendForeground(): Promise<void> {
    if (this.#closing) return this.#closing;
    if(this.#fundedRecovery||this.#fundedRecoveryView)return this.close();
    this.#foregroundJobs++;
    try{
      this.#emit();await this.#stopDiscovery();
      if (this.#maker) await this.#maker.suspendForeground();
      if (this.#taker) await this.#taker.suspendForeground();
      if(this.#followerRecovery)await this.#followerRecovery.suspendForeground();
    }finally{this.#foregroundJobs--;this.#emit();}
  }
  resumeForeground(): Promise<void> {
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
    this.#fundedRecoveryView=null;
    this.#backupFile = Object.freeze({phase: 'closed', platform: this.#backupFile.platform});
    this.#controller.abort();this.#scannerAbort?.abort();this.#removeTakerListener?.();this.#removeFollowerRecoveryListener?.(); this.#removeMakerListener?.(); this.#removeBackendListener();
    for(const row of this.#offers.values())row.wire.fill(0);this.#offers.clear();this.#offerScan='closed';
    this.#walletSignal.removeEventListener('abort', this.#revoked);
    if (typeof window !== 'undefined') window.removeEventListener('blur', this.#blur);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.#hidden);
    this.#emit();
    void (async () => {
      const handles = [this.#maker, this.#settlement,this.#fundedRecovery,this.#taker,this.#scanner,this.#followerRecovery].filter((value): value is NativeMakerCoordinator | OwnedSettlementHandle | NativeFollowerCoordinator | NativeMakerRelay | NativeFollowerRecoveryController => Boolean(value));
      await Promise.allSettled([...handles.map(handle => this.#retire(handle)), ...this.#jobs,...this.#offerInspections]);
      while (this.#cleanups.size) await Promise.allSettled([...this.#cleanups]);
      if (this.#cleanupFailed) throw new NativeSwapSessionRefusal('closed');
    })().then(resolve, reject);
    return this.#closing;
  }
}
