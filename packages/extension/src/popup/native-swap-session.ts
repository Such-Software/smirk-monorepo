/** Wallet-scoped ownership above route mounting. Public views contain no execution handles. */
import { api, BACKEND_CONFIG_KEY, type UnlockedWallet } from '@smirk/core';
import { settlementBackendIdentity, type SettlementRecoverySummaryResult } from '@smirk/core/internal/wallet-authority';
import type { NativeSwapAvailability, NativeSwapNotice, NativeSwapSettlementResult, NativeSwapSettlementRequest } from '@smirk/ui';
import { backendScope, type BackendScope } from './backend-generation';
import { storage, walletKeystore } from './singletons';
import { isActionPopup } from './surface';
import { nativeMakerRelaySelection } from './native-maker-relay';
import { type NativeMakerCoordinator, type NativeMakerView } from './native-maker-coordinator';
import { createNativeMaker, listNativeSettlementSummaries, openNativeSettlement,
  ProtocolOwnerRefusal, type OwnedJournalProposal, type OwnedSettlementHandle } from './protocol-owner';
import { NATIVE_SWAP_DISCOVERY_RECIPIENT, readNativeSwapSourcePolicy } from './native-swap-policy';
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
  readonly maker: NativeMakerView | null;
  readonly settlement: NativeSwapSettlementResult;
  readonly recoveries: Recovery;
  readonly relays: readonly string[];
  readonly proposal: OwnedJournalProposal | null;
  readonly notice: NativeSwapNotice | null;
}
export class NativeSwapSessionRefusal extends Error {
  constructor(readonly cause: 'changed' | 'closed' | 'busy' | 'unavailable' | 'custody' | 'surface' | 'phase' | 'record') {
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
        || api.getBackendGeneration() !== this.#backendGeneration || api.getWalletApiStyle() !== this.#style) return refuse('changed');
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
    return Object.freeze({ scopeKey: this.#scopeKey, revision: this.#revision, closed: Boolean(this.#closing), busy: this.#busy,
      backendLabel: this.#backend.url, backendIdentity32: settlementBackendIdentity(this.#backend.url, this.#style), availability: this.#availability(),
      maker: this.#maker?.view() ?? null, settlement: this.#settlementView, recoveries: this.#recoveries,
      relays: this.#relays, proposal: this.#proposal, notice: this.#notice });
  }
  #emit(): void {
    this.#revision++;
    const view = this.#snapshot();
    for (const listener of [...this.#listeners]) {
      if (view.closed !== Boolean(this.#closing)) break;
      if (!view.closed) { try { this.#check(); } catch { break; } }
      try { listener(view); } catch { /* Presentation does not own protocol outcomes. */ }
    }
  }
  subscribe(listener: (view: NativeSwapSessionView) => void): () => void {
    this.#check(); this.#listeners.add(listener); return () => { this.#listeners.delete(listener); };
  }
  #run(operation: () => Promise<void>): Promise<void> {
    this.#check(); if (this.#busy) return Promise.reject(new NativeSwapSessionRefusal('busy'));
    this.#busy = true; this.#notice = null;
    const pending = Promise.resolve().then(() => { this.#check(); return operation(); }).then(() => { this.#check(); })
      .catch(error => { if (error instanceof ProtocolOwnerRefusal && error.cause === 'retirement') this.#cleanupFailed = true; if (!this.#closing) this.#notice = error instanceof NativeSwapSessionRefusal ? 'unavailable' : 'outcome-unknown'; throw error; });
    const completed = pending.finally(() => { this.#busy = false; this.#emit(); }).then(() => { this.#check(); });
    const retirement = completed.then(() => {}, () => {});
    this.#jobs.add(retirement); void retirement.then(() => { this.#jobs.delete(retirement); });
    this.#emit(); return completed;
  }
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
  prepareSettlement(policyJson: string): Promise<void> {
    return this.#run(async () => {
      const handle = await this.#owner().prepareSettlement(policyJson); this.#settlement = handle;
      try { this.#check(); this.#settlementView = Object.freeze({ state: 'ready', value: nativeSwapSettlementView(handle.metadata()) }); }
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
      try { this.#check(); this.#relays = relays; this.#settlementView = Object.freeze({ state: 'ready', value: nativeSwapSettlementView(handle.metadata()) }); }
      catch (error) { await this.#retire(handle); throw error; }
    });
  }
  /** Financial requests stay closed until the separate pair/platform release admission. */
  requestSettlement(_request: NativeSwapSettlementRequest): Promise<void> {
    this.#check(); return Promise.reject(new NativeSwapSessionRefusal('unavailable'));
  }
  async suspendForeground(): Promise<void> {
    if (this.#closing) return this.#closing;
    if (this.#maker) await this.#maker.suspendForeground();
  }
  resumeForeground(): void { this.#owner().resumeForeground(); this.#check(); }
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
