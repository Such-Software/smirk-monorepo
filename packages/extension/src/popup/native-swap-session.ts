/** Wallet-scoped ownership above route mounting. Public views contain no execution handles. */
import { api, chainProviders, BACKEND_CONFIG_KEY, type UnlockedWallet } from '@smirk/core';
import { settlementBackendIdentity, smirkBackendBinding, utxoProviderGeneration, type SettlementRecoverySummaryResult } from '@smirk/core/internal/wallet-authority';
import type { NativeSwapAvailability, NativeSwapNotice, NativeSwapBackupFileView, NativeSwapSettlementResult, NativeSwapSettlementRequest, NativeSwapSettlementActionName } from '@smirk/ui';
import { backendScope, type BackendScope } from './backend-generation';
import { storage, walletKeystore } from './singletons';
import { isActionPopup } from './surface';
import { nativeMakerRelaySelection } from './native-maker-relay';
import { type NativeMakerCoordinator, type NativeMakerView } from './native-maker-coordinator';
import { exportFirstNativeLeaderPublicCase, type FirstNativeLeaderPublicCase, createNativeMaker, listNativeSettlementSummaries, openNativeSettlement,
  ProtocolOwnerRefusal, type OwnedJournalProposal, type OwnedSettlementHandle } from './protocol-owner';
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
  readonly maker: NativeMakerView | null;
  readonly settlement: NativeSwapSettlementResult;
  readonly backupFile: NativeSwapBackupFileView;
  readonly recoveries: Recovery;
  readonly relays: readonly string[];
  readonly proposal: OwnedJournalProposal | null;
  readonly notice: NativeSwapNotice | null;
}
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
  #settlement: OwnedSettlementHandle | undefined;
  #revision = 0;
  #busy = false;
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
  view(): NativeSwapSessionView {
    if (!this.#closing) { try { this.#check(); } catch { /* Closed public state remains inspectable. */ } }
    return this.#snapshot();
  }
  #snapshot(): NativeSwapSessionView {
    const maker = this.#maker?.view() ?? null;
    if (!this.#closing && this.#settlement) {
      try { this.#readBackupFile(this.#settlement); }
      catch { this.#backupFile = Object.freeze({phase: 'failed', platform: this.#backupFile.platform}); }
    }
    if (maker?.phase === 'closed' && this.#backupFile.phase !== 'unavailable')
      this.#backupFile = Object.freeze({phase: 'closed', platform: this.#backupFile.platform});
    return Object.freeze({ scopeKey: this.#scopeKey, revision: this.#revision, closed: Boolean(this.#closing), busy: this.#busy,
      backendLabel: this.#backend.url, backendIdentity32: settlementBackendIdentity(this.#backend.url, this.#style), availability: this.#availability(),
      settlementPreparation:readNativeSwapSourcePolicy().settlementPreparation,settlementActions:readNativeSwapSourcePolicy().settlementActions,
      maker, settlement: this.#settlementView, backupFile: this.#backupFile, recoveries: this.#recoveries,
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
    if (error instanceof ProtocolOwnerRefusal && error.cause === 'retirement') this.#cleanupFailed = true;
    if (!this.#closing) this.#notice = error instanceof NativeSwapSessionRefusal && error.cause === 'outcome-unknown' ? 'outcome-unknown'
      : error instanceof NativeSwapSessionRefusal || error instanceof NativeMakerSettlementPolicyRefusal ? 'unavailable' : 'outcome-unknown';
  }
  #readBackupFile(handle: OwnedSettlementHandle): void {
    if (this.#settlement !== handle) return refuse('changed');
    const input = handle.readyBackupFileView(), fields = Object.getOwnPropertyDescriptors(input);
    if (Reflect.ownKeys(input).length !== 2 || !fields.phase || !('value' in fields.phase) || !fields.platform || !('value' in fields.platform)) return refuse('record');
    const phase = fields.phase.value, platform = fields.platform.value;
    if (!['unavailable','not-prepared','ready-to-save','needs-reopen','pending-verification','verifying','verified','failed','closed'].includes(phase)
      || ![null,'browser','desktop'].includes(platform) || ['unavailable','not-prepared'].includes(phase) && platform !== null
      || ['ready-to-save','needs-reopen','pending-verification','verifying','verified'].includes(phase) && platform === null) return refuse('record');
    this.#backupFile = Object.freeze({phase, platform});
  }
  #backupFailureView(handle: OwnedSettlementHandle): void {
    if (!this.#closing && this.#settlement === handle) try { this.#readBackupFile(handle); } catch { /* Original operation cause remains primary. */ }
  }
  #backupHandle(): OwnedSettlementHandle {
    this.#check();
    if (readNativeSwapSourcePolicy().settlementPreparation !== 'available') return refuse('unavailable');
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
  initializeMaker(input: OwnedJournalProposal, relayUrls: readonly string[]): Promise<void> {
    this.#check(); if (this.#availability().state !== 'ready') return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    if (this.#maker) return Promise.reject(new NativeSwapSessionRefusal('phase'));
    const relays = nativeMakerRelaySelection(relayUrls), proposal = Object.freeze({ ...input });
    return this.#run(async () => {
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
    if(readNativeSwapSourcePolicy().settlementPreparation!=='available')return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    return this.#run(async () => {
      const handle = await this.#owner().prepareSettlement(maxWowSweepFeeAtoms); this.#settlement = handle;
      try { this.#check(); this.#settlementView = Object.freeze({ state: 'ready', value: nativeSwapSettlementView(handle.metadata()) }); this.#readBackupFile(handle); }
      catch (error) { await this.#retire(handle); throw error; }
    });
  }
  refreshSettlement(): Promise<void> {
    return this.#run(async () => {
      if (!this.#settlement) return refuse('record');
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
    if (this.#maker || this.#settlement || readNativeSwapSourcePolicy().historicalRecovery !== 'available')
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
  /** Exact public labels reject stale callbacks; only the retained handle carries authority. */
  requestSettlement(input: NativeSwapSettlementRequest, expected:MakerSettlementViewContext): Promise<void> {
    this.#check(); if (this.#busy) return Promise.reject(new NativeSwapSessionRefusal('busy'));
    const request=makerSettlementRequest(input),context=makerSettlementViewContext(expected);
    const handle=this.#settlement;if(!handle)return Promise.reject(new NativeSwapSessionRefusal('record'));
    const matches=(expectedContext:MakerSettlementViewContext)=>{
      this.#check();if(this.#settlement!==handle)return refuse('changed');
      const metadata=nativeSwapSettlementView(handle.metadata());
      assertMakerSettlementContext(expectedContext,makerSettlementContext(this.#scopeKey,this.#revision,metadata));return metadata;
    };
    matches(context);
    const action=request.action==='publish-recovery'?`publish-recovery:${request.kind}` as const:request.action;
    if(!readNativeSwapSourcePolicy().settlementActions.includes(action))return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
    return this.#run(async queuedRevision=>{
      matches(Object.freeze({...context,revision:queuedRevision}));
      if(!readNativeSwapSourcePolicy().settlementActions.includes(action))return refuse('unavailable');
      let ok=true;
      switch(request.action){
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
      this.#settlementView=Object.freeze({state:'ready',value:nativeSwapSettlementView(handle.metadata())});
      if(!ok)return refuse('outcome-unknown');
    });
  }
  async suspendForeground(): Promise<void> {
    if (this.#closing) return this.#closing;
    if (this.#maker) await this.#maker.suspendForeground();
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
        if (readNativeSwapSourcePolicy().settlementPreparation !== 'available') return refuse('unavailable');
        try { await handle.verifyReadyBackupFile(); this.#check(); this.#readBackupFile(handle); }
        catch (error) { this.#backupFailureView(handle); throw error; }
      } else if (!suspended) return refuse('phase');
    });
  }
  stopLocalOffer(): Promise<void> {
    return this.#run(async () => {
      const maker = this.#owner();
      if (!['offer-prepared', 'awaiting-connect'].includes(maker.view().phase)) return refuse('phase');
      await this.#retire(maker); this.#check(); this.#removeMakerListener?.(); this.#removeMakerListener = undefined; this.#maker = undefined;
    });
  }
  close(): Promise<void> {
    if (this.#closing) return this.#closing;
    let resolve!: () => void, reject!: (error: unknown) => void;
    this.#closing = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    this.#backupFile = Object.freeze({phase: 'closed', platform: this.#backupFile.platform});
    this.#controller.abort(); this.#removeMakerListener?.(); this.#removeBackendListener();
    this.#walletSignal.removeEventListener('abort', this.#revoked);
    if (typeof window !== 'undefined') window.removeEventListener('blur', this.#blur);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.#hidden);
    this.#emit();
    void (async () => {
      const handles = [this.#maker, this.#settlement].filter((value): value is NativeMakerCoordinator | OwnedSettlementHandle => Boolean(value));
      await Promise.allSettled([...handles.map(handle => this.#retire(handle)), ...this.#jobs]);
      while (this.#cleanups.size) await Promise.allSettled([...this.#cleanups]);
      if (this.#cleanupFailed) throw new NativeSwapSessionRefusal('closed');
    })().then(resolve, reject);
    return this.#closing;
  }
}
