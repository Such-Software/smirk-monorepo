import { recordGrinTx, updateGrinTxStatus } from './grin-tx-journal';
import { parseRelayRef } from './relay-ref';
import {
  api, ApiClient, WalletKeystore, chainProviders, BackendRelayChannel, selectSendChannel,
  requireNostrKeySource, buildSlatepackChannels,
  type SmirkApi, type RestoreContext, type UnlockedWallet, type ChainProviderRegistry,
  type SessionStateStore, type SlatepackChannel,
} from '@smirk/core';
import {
  grinProviderGeneration, smirkBackendBinding, slatepackChannelBinding, GrinSessionStore,
  GrinSessionRefusal, grinObservationRetires, grinReservationProjection, grinSessionSummary, grinSessionSignedDigest, grinSessionReplyDigest, grinSessionDigest,
  type GrinSessionCodec, type GrinSessionOriginal, type GrinSessionRef, type GrinSessionRecord,
  type GrinSessionSummary, type GrinResponderPreparation, type GrinReservationObservation,
} from '@smirk/core/internal/wallet-authority';
import { grin as wasmGrin, type GrinUnspentOutput } from '@smirk/wasm';
import {
  startGrinSend, startGrinInvoice, armorSlate, dearmorSlate, dearmorSlateAndSender,
  grinOverlay, setGrinOverlayScope, assertGrinOverlayScope, makeGrinResolver, captureGrinScan, createChromeGrinPendingStore, grinRewindHashFromMnemonic,
} from './grin-flows';
import { grinKeySource, grinExtendedKey, grinLegacyExtendedKey, grinSlatepackAddress, grinSlatepackSecret, type GrinKeySource } from './session-signing';
import type { SlatepackChannels } from '@smirk/core';

export interface GrinControllerOpen {
  keystore: WalletKeystore;
  wallet: UnlockedWallet;
  client?: SmirkApi;
  registry?: ChainProviderRegistry;
}
export interface GrinStartSend {
  amount: number;
  memo?: string;
  restoreContext?: RestoreContext;
  channels: SlatepackChannels;
  recipientSlatepackAddress?: string;
  recipientUserId?: string;
  recipientPubkeyHex?: string;
}
export interface GrinStartInvoice { amount: number; fee: number; restoreContext?: RestoreContext }
export interface GrinInvoiceQuote extends GrinSessionSummary { quoteId: string }
export interface GrinAnswerInvoice { sessionRef: GrinSessionRef; quoteId: string; approvedFee: number }
export interface GrinFinalizeExchange { sessionRef: GrinSessionRef; response: string }
const controllers = new WeakSet<object>();
/** The node accepted the transaction: a 2xx from POST /wallet/grin/broadcast whose
 *  body is the backend's GrinBroadcastResponse `{ ok: true }`. Anything else stays
 *  submission_unknown, which keeps the exact transaction and its input hold. */
export function grinBroadcastAccepted(posted: { error?: unknown; status?: number; data?: { ok?: unknown } | null }): boolean {
  return !posted.error && posted.data?.ok === true && posted.status !== undefined && posted.status >= 200 && posted.status < 300;
}
export function assertGrinController(value: GrinSessionController): void {
  if (!controllers.has(value)) throw new GrinSessionRefusal('wallet_identity');
  value.assertCurrent();
}
function safeAmount(value: number, positive = true): number {
  if (!Number.isSafeInteger(value) || value < (positive ? 1 : 0)) throw new GrinSessionRefusal('arguments');
  return value;
}
function safeBackend(value: string): void {
  if (!value || new TextEncoder().encode(value).length > 2048 || /[\u0000-\u0020\u007f?#]/.test(value)) throw new GrinSessionRefusal('arguments');
  try {
    const url = new URL(value), authority = value.match(/^https?:\/\/([^/]+)/i)?.[1];
    if (!authority || authority.includes('@') || url.username || url.password || !['http:', 'https:'].includes(url.protocol)) throw new Error();
  } catch { throw new GrinSessionRefusal('arguments'); }
}
function responseInputs(slateJson: string): GrinUnspentOutput[] {
  const slate = JSON.parse(slateJson) as { coms?: { c: string; f?: number; p?: string }[] };
  if (!Array.isArray(slate.coms)) throw new GrinSessionRefusal('arguments');
  return slate.coms.filter(entry => !entry.p).map(entry => ({ path: [0, 0, 0, 0], amount: 0, commitment_hex: entry.c, is_coinbase: entry.f === 1 }));
}

/** Bound to one actual unlock and routing snapshot. Reopen derives a fresh custodian over the same records. */
export class GrinSessionController {
  private readonly store: GrinSessionStore;
  private readonly source: GrinKeySource;
  private readonly provider;
  private readonly providerGeneration: number;
  private readonly backendGeneration: number;
  private readonly backendUrl: string;
  private readonly apiStyle;
  private readonly generation: number;
  private closed = false;
  private selectionHeld = false;
  private readonly cancellation = new AbortController();
  private readonly tasks = new Set<Promise<unknown>>();
  private closing: Promise<void> | undefined;
  private readonly revoke = () => this.cancellation.abort();
  private constructor(private readonly options: GrinControllerOpen, private readonly codec: GrinSessionCodec,
    private readonly client: SmirkApi, private readonly registry: ChainProviderRegistry) {
    this.generation = options.keystore.captureSessionGeneration();
    this.source = grinKeySource(options.wallet);
    this.provider = registry.grin();
    const binding = smirkBackendBinding(this.provider), epoch = grinProviderGeneration(registry);
    if (!(client instanceof ApiClient) || binding?.asset !== 'grin' || binding.client !== client || epoch === undefined)
      throw new GrinSessionRefusal('unsupported');
    this.providerGeneration = epoch;
    this.backendGeneration = client.getBackendGeneration();
    this.backendUrl = client.getBaseUrl(); this.apiStyle = client.getWalletApiStyle();
    safeBackend(this.backendUrl);
    if (this.apiStyle !== 'flat' && this.apiStyle !== 'namespaced') throw new GrinSessionRefusal('arguments');
    this.store = new GrinSessionStore(codec);
    setGrinOverlayScope(codec.fingerprint);
    codec.signal.addEventListener('abort', this.revoke, { once: true });
    controllers.add(this); this.assertCurrent();
  }
  static async open(options: GrinControllerOpen): Promise<GrinSessionController> {
    if (!(options.keystore instanceof WalletKeystore)) throw new GrinSessionRefusal('wallet_identity');
    const codec = await options.keystore.captureGrinSessionCodec(options.wallet);
    return new GrinSessionController(options, codec, options.client ?? api, options.registry ?? chainProviders);
  }
  assertCurrent(): void {
    this.codec.assertCurrent();
    assertGrinOverlayScope(this.codec.fingerprint);
    if (this.closed || this.cancellation.signal.aborted || this.codec.signal.aborted || this.options.keystore.captureSessionGeneration() !== this.generation
      || this.options.keystore.captureSessionSignal(this.options.wallet) !== this.codec.signal
      || this.registry.grin() !== this.provider || grinProviderGeneration(this.registry) !== this.providerGeneration
      || this.client.getBackendGeneration() !== this.backendGeneration || this.client.getBaseUrl() !== this.backendUrl
      || this.client.getWalletApiStyle() !== this.apiStyle) throw new GrinSessionRefusal('wallet_changed');
  }
  assertSource(source: GrinKeySource): void {
    this.assertCurrent();
    if (source !== this.source) throw new GrinSessionRefusal('wallet_identity');
  }
  private requireResources(): void {
    if (!globalThis.navigator?.locks || typeof indexedDB === 'undefined') throw new GrinSessionRefusal('unsupported');
  }
  async withSelection<T>(work: () => Promise<T>): Promise<T> {
    this.assertCurrent();
    this.requireResources();
    const task = navigator.locks.request(`smirk:GRIN:mainnet:selection:${this.codec.namespace}`,
      { mode: 'exclusive', ifAvailable: true }, async lock => {
        if (!lock) throw new GrinSessionRefusal('busy');
        this.assertCurrent(); this.selectionHeld = true;
        try { const result = await work(); this.assertCurrent(); return result; }
        finally { this.selectionHeld = false; }
      });
    this.tasks.add(task);
    try { return await task; }
    finally { this.tasks.delete(task); }
  }
  async fetchSpendable(restoreContext?: RestoreContext) {
    this.assertCurrent();
    if (!this.selectionHeld) throw new GrinSessionRefusal('busy');
    const holds = await this.store.listSelectionHolds(); this.assertCurrent();
    for (const hold of holds) {
      const record = await this.store.read(hold.sessionRef); this.assertCurrent();
      await this.ensureHold(record);
    }
    const cached = await grinOverlay.load(); this.assertCurrent();
    if (Object.keys(cached.entries).length > 4096) throw new GrinSessionRefusal('capacity');
    for (const slateId of Object.keys(cached.entries)) {
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(slateId)) continue;
      const record = await this.store.find({ namespace: this.codec.namespace, slateId }); this.assertCurrent();
      if (record && (record.reservationRetirement || record.phase === 'cancelled')) await this.cleanupInactive(record);
    }
    const resolver = makeGrinResolver({ mnemonic: this.source, rewindHash: grinRewindHashFromMnemonic(this.source),
      overlay: grinOverlay, wallet: this.options.wallet, api: this.client, ...(restoreContext ? { restoreContext } : {}),
      onValidatedScan: async outputs => {
        const observation = this.observation(outputs), retiredIds: string[] = [];
        for (const hold of holds) {
          const record = await this.store.read(hold.sessionRef); this.assertCurrent();
          if (grinObservationRetires(record, observation)) {
            await this.store.retireObserved(hold.sessionRef, record.revision, observation); this.assertCurrent();
            retiredIds.push(record.slateId);
          }
        }
        return retiredIds;
      } });
    const result = await resolver.fetchSpendable({ client: this.client, provider: this.provider,
      readOptions: Object.freeze({ signal: this.cancellation.signal, timeoutMs: 10_000, maxResponseBytes: 2 * 1024 * 1024,
        assertCurrent: () => this.assertCurrent() }) });
    this.assertCurrent();
    const { grinVoucherCommitments } = await import('./tip-key-backup');
    const vouchers = await grinVoucherCommitments();
    this.assertCurrent();
    return { ...result, outputs: result.outputs.filter(o => !vouchers.has(o.commitment_hex.toLowerCase())) };
  }
  private observation(outputs: readonly { commit: string }[]): GrinReservationObservation {
    this.assertCurrent();
    const scanCommits = outputs.map(output => output.commit).sort();
    return { backendUrl: this.backendUrl, apiStyle: this.apiStyle, ownerGeneration: this.generation,
      backendGeneration: this.backendGeneration, providerGeneration: this.providerGeneration, observedAt: Date.now(),
      scanCommits, scanDigest: grinSessionDigest(JSON.stringify(scanCommits)) };
  }
  private async cleanupInactive(record: GrinSessionRecord): Promise<void> {
    this.assertCurrent();
    if (!this.selectionHeld || (!record.reservationRetirement && record.phase !== 'cancelled')) throw new GrinSessionRefusal('phase');
    const projection = grinReservationProjection(record), cache = createChromeGrinPendingStore();
    // Output-only cancelled display entries retain their existing removal path.
    if (!projection.spentCommits.length) return;
    if (!cache.withExclusive) throw new GrinSessionRefusal('unsupported');
    await cache.withExclusive(async () => {
      const pending = await cache.load(); this.assertCurrent();
      const entry = pending.entries[record.slateId];
      if (!entry || (record.phase === 'cancelled' && entry.broadcast)) return;
      // A responder preparation can have committed its input-only cache before
      // the durable exact reply supplied change. Repair that conservative cache.
      if (!entry.change && !entry.incoming && projection.ownOutputs.length === 1
        && JSON.stringify([...entry.spentCommits].sort()) === JSON.stringify(projection.spentCommits)) {
        const own = JSON.parse(record.role === 'initiator' ? record.original.ownOutputJson : record.reply!.ownOutputJson) as { commitment_hex: string; amount: number };
        entry.change = { commit: own.commitment_hex, value: own.amount };
        await cache.save(pending); this.assertCurrent();
      }
      const outputs = [...(entry.change ? [entry.change.commit] : []), ...(entry.incoming ? [entry.incoming.commit] : [])].sort();
      if (JSON.stringify([...entry.spentCommits].sort()) !== JSON.stringify(projection.spentCommits)
        || JSON.stringify(outputs) !== JSON.stringify([...projection.ownOutputs].sort())) throw new GrinSessionRefusal('authentication');
      delete pending.entries[record.slateId];
      await cache.save(pending); this.assertCurrent();
    });
  }
  /** Named observation remains available while active capacity blocks fresh authoring. */
  async observeReservation(ref: GrinSessionRef, restoreContext?: RestoreContext): Promise<GrinSessionSummary> {
    return await this.withSelection(async () => {
      const record = await this.store.read(ref); this.assertRecordRoute(record);
      if (record.reservationRetirement) { await this.cleanupInactive(record); return grinSessionSummary(record); }
      const { scanned } = await captureGrinScan({ mnemonic: this.source, rewindHash: grinRewindHashFromMnemonic(this.source),
        overlay: grinOverlay, wallet: this.options.wallet, api: this.client, ...(restoreContext ? { restoreContext } : {}),
        authority: { client: this.client, provider: this.provider, readOptions: Object.freeze({ signal: this.cancellation.signal, timeoutMs: 10_000, maxResponseBytes: 2 * 1024 * 1024, assertCurrent: () => this.assertCurrent() }) } });
      this.assertCurrent();
      const observation = this.observation(scanned);
      if (!grinObservationRetires(record, observation)) return grinSessionSummary(record);
      const retired = await this.store.retireObserved(ref, record.revision, observation); this.assertCurrent();
      await this.cleanupInactive(retired); return grinSessionSummary(retired);
    });
  }
  private async actualSenderIdentity() {
    const { getActiveNostrIdentity } = await import('./nostr-vault'); this.assertCurrent();
    const identity = await getActiveNostrIdentity(requireNostrKeySource(this.options.wallet)); this.assertCurrent();
    return identity;
  }
  transportOptions() {
    return Object.freeze({ signal: this.cancellation.signal, timeoutMs: 10_000, maxResponseBytes: 64 * 1024,
      assertCurrent: () => this.assertCurrent() });
  }
  savedRoute() { return { backendUrl: this.backendUrl, apiStyle: this.apiStyle }; }
  private assertRecordRoute(record: GrinSessionRecord): void {
    this.assertCurrent();
    const peer = record.original.counterparty;
    if (peer?.backendUrl !== this.backendUrl || peer.apiStyle !== this.apiStyle) throw new GrinSessionRefusal('wallet_changed');
  }
  async lookupVoucherRecipient(platform: string, username: string) {
    this.assertCurrent();
    const task = platform === 'smirk' ? this.client.lookupSmirkName(username, this.transportOptions())
      : this.client.lookupSocial(platform, username, this.transportOptions());
    this.tasks.add(task);
    try { const result = await task; this.assertCurrent(); return result; }
    finally { this.tasks.delete(task); }
  }
  async createVoucherDraft(request: Parameters<SmirkApi['createSocialTip']>[0]) {
    this.assertCurrent();
    const task = this.client.createSocialTip(request, this.transportOptions());
    this.tasks.add(task);
    try { const result = await task; this.assertCurrent(); return result; }
    finally { this.tasks.delete(task); }
  }
  async broadcastVoucher(tx: object) {
    this.assertCurrent();
    const task = this.provider.broadcast({ tx }, this.transportOptions());
    this.tasks.add(task);
    try { const result = await task; this.assertCurrent(); return result; }
    finally { this.tasks.delete(task); }
  }
  async attachVoucherFunding(tipId: string, fundingId: string) {
    this.assertCurrent();
    const task = this.client.attachSocialTipFunding(tipId, fundingId, this.transportOptions());
    this.tasks.add(task);
    try { const result = await task; this.assertCurrent(); return result; }
    finally { this.tasks.delete(task); }
  }
  async captureSendChannel(options: GrinStartSend): Promise<{ counterparty: NonNullable<GrinSessionOriginal['counterparty']>; channel: SlatepackChannel | null }> {
    this.assertCurrent();
    const metadata = { ...this.savedRoute(), ...(options.recipientSlatepackAddress ? { slatepackAddress: options.recipientSlatepackAddress } : {}),
      ...(options.recipientPubkeyHex ? { pubkeyHex: options.recipientPubkeyHex } : {}),
      ...(options.recipientUserId ? { userId: options.recipientUserId } : {}) };
    if (!options.recipientPubkeyHex && !options.recipientUserId) return { counterparty: { channel: 'manual', ...metadata }, channel: null };
    const channel = selectSendChannel({ ...(options.recipientPubkeyHex ? { pubkeyHex: options.recipientPubkeyHex } : {}),
      ...(options.recipientUserId ? { userId: options.recipientUserId } : {}) }, options.channels);
    const binding = slatepackChannelBinding(channel);
    if (options.recipientPubkeyHex) {
      if (this.client !== api || binding?.kind !== 'nostr') throw new GrinSessionRefusal('unsupported');
      const identity = await this.actualSenderIdentity();
      if (binding.publicSenderKey !== identity.pubkeyHex) throw new GrinSessionRefusal('wallet_identity');
      return { channel, counterparty: { channel: 'nostr', ...metadata, senderPubkeyHex: identity.pubkeyHex } };
    }
    if (binding?.kind !== 'backend' || binding.client !== this.client) throw new GrinSessionRefusal('unsupported');
    return { channel, counterparty: { channel: 'backend', ...metadata, localUserId: binding.userId } };
  }
  private async journalKernel(record: GrinSessionRecord): Promise<void> {
    const kernelExcess = record.signed?.kernelExcessHex ?? record.reply?.kernelExcessHex;
    const origin = record.submission ?? record.original.counterparty;
    if (!kernelExcess || !origin?.backendUrl || !origin.apiStyle) return;
    const summary = grinSessionSummary(record);
    const outgoing = (record.role === 'initiator') === (record.flow === 'send');
    await recordGrinTx({ slateId: record.slateId, direction: outgoing ? 'send' : 'receive',
      amountNanogrin: summary.amount, fee: summary.fee, createdAt: Date.now(),
      kernelExcess, origin: { backendUrl: origin.backendUrl, apiStyle: origin.apiStyle },
      status: record.phase === 'submitted' ? 'finalized' : 'pending' }, this.codec.fingerprint);
  }
  private async settleSubmitted(record: GrinSessionRecord): Promise<void> {
    const peer = record.original.counterparty;
    if (record.phase !== 'submitted' || !record.signed || !peer || peer.channel === 'manual') return;
    try {
      this.assertRecordRoute(record);
      let channel: SlatepackChannel;
      if (peer.channel === 'nostr') {
        if (this.client !== api || !peer.pubkeyHex || !peer.senderPubkeyHex) return;
        const identity = await this.actualSenderIdentity();
        if (identity.pubkeyHex !== peer.senderPubkeyHex) return;
        channel = buildSlatepackChannels({ grin: this.client, userId: '', identity }).nostr;
        const binding = slatepackChannelBinding(channel);
        if (binding?.kind !== 'nostr' || binding.publicSenderKey !== peer.senderPubkeyHex) return;
      } else {
        channel = new BackendRelayChannel({ grin: this.client, userId: peer.localUserId ?? '' });
        const binding = slatepackChannelBinding(channel);
        if (binding?.kind !== 'backend' || binding.client !== this.client) return;
      }
      this.assertCurrent();
      const notice = channel.settle(record.slateId, peer.pubkeyHex ?? peer.userId, record.signed.kernelExcessHex, this.transportOptions());
      this.tasks.add(notice);
      try { await notice; } finally { this.tasks.delete(notice); }
    } catch { /* A notice cannot undo the durable submitted result or release input holds. */ }
  }
  private async captureReplyRoute(slateId: string, relayId?: string, localUserId?: string): Promise<GrinSessionOriginal['counterparty']> {
    this.assertCurrent();
    if (!relayId) return { channel: 'manual', ...this.savedRoute() };
    const ref = parseRelayRef(relayId);
    if (ref.channel === 'nostr') {
      if (ref.slateId !== slateId || !/^[0-9a-f]{64}$/i.test(ref.counterparty) || this.client !== api)
        throw new GrinSessionRefusal('arguments');
      const identity = await this.actualSenderIdentity();
      return { channel: 'nostr', pubkeyHex: ref.counterparty, senderPubkeyHex: identity.pubkeyHex, relayId, ...this.savedRoute() };
    }
    if (ref.relayId !== slateId || !localUserId) throw new GrinSessionRefusal('arguments');
    return { channel: 'backend', relayId, localUserId, ...this.savedRoute() };
  }
  async deliverCachedReply(ref: GrinSessionRef): Promise<void> {
    this.assertCurrent(); const record = await this.store.read(ref); this.assertCurrent();
    if (record.phase !== 'reply_committed' || !record.reply) throw new GrinSessionRefusal('phase');
    const peer = record.original.counterparty;
    if (!peer || peer.channel === 'manual') return;
    this.assertRecordRoute(record);
    let channel: SlatepackChannel;
    if (peer.channel === 'nostr') {
      if (this.client !== api || !peer.pubkeyHex || !peer.senderPubkeyHex) throw new GrinSessionRefusal('arguments');
      const identity = await this.actualSenderIdentity();
      if (identity.pubkeyHex !== peer.senderPubkeyHex) throw new GrinSessionRefusal('wallet_identity');
      channel = buildSlatepackChannels({ grin: this.client, userId: '', identity }).nostr;
    } else {
      if (!peer.localUserId || peer.relayId !== record.slateId) throw new GrinSessionRefusal('arguments');
      channel = new BackendRelayChannel({ grin: this.client, userId: peer.localUserId });
    }
    this.assertCurrent();
    const delivery = channel.respond(record.slateId, record.reply.armored, peer.pubkeyHex, this.transportOptions());
    this.tasks.add(delivery);
    try { await delivery; this.assertCurrent(); } finally { this.tasks.delete(delivery); }
  }
  async cancelSlateBeforeExposure(slateId: string): Promise<void> {
    const ref = { namespace: this.codec.namespace, slateId };
    this.assertCurrent(); const record = await this.store.read(ref); this.assertCurrent();
    await this.cancelBeforeExposure(ref);
    const peer = record.original.counterparty;
    if (!peer || peer.channel === 'manual') return;
    try {
      this.assertRecordRoute(record);
      let channel: SlatepackChannel;
      if (peer.channel === 'nostr') {
        if (this.client !== api || !peer.pubkeyHex || !peer.senderPubkeyHex) return;
        const identity = await this.actualSenderIdentity();
        if (identity.pubkeyHex !== peer.senderPubkeyHex) return;
        channel = buildSlatepackChannels({ grin: this.client, userId: '', identity }).nostr;
      } else channel = new BackendRelayChannel({ grin: this.client, userId: peer.localUserId ?? '' });
      this.assertCurrent();
      const notice = channel.cancel(record.slateId, peer.pubkeyHex, this.transportOptions());
      this.tasks.add(notice);
      try { await notice; } finally { this.tasks.delete(notice); }
    } catch { /* A failed notification cannot revive the cancelled local transcript. */ }
  }
  async retainInitial(flow: 'send' | 'invoice', original: GrinSessionOriginal): Promise<GrinSessionRef> {
    this.assertCurrent();
    original = { ...original, counterparty: { ...(original.counterparty ?? { channel: 'manual' }), ...this.savedRoute() } };
    const id = (JSON.parse(original.slateJson) as { id: string }).id;
    const ref = await this.store.create({ slateId: id, flow, original }); this.assertCurrent(); return ref;
  }
  async expose(ref: GrinSessionRef): Promise<GrinSessionSummary> {
    this.assertCurrent(); const record = await this.store.read(ref); this.assertCurrent();
    const exposed = await this.store.markExposed(ref, record.revision); this.assertCurrent();
    return grinSessionSummary(exposed);
  }
  async startSend(options: GrinStartSend): Promise<GrinSessionSummary> {
    this.assertCurrent(); this.requireResources(); safeAmount(options.amount);
    return await startGrinSend({ ...options, controller: this, mnemonic: this.source,
      senderSlatepackAddress: grinSlatepackAddress(this.source) });
  }
  async startInvoice(options: GrinStartInvoice): Promise<GrinSessionSummary> {
    this.assertCurrent(); this.requireResources(); safeAmount(options.amount); safeAmount(options.fee, false);
    return await startGrinInvoice({ ...options, controller: this, mnemonic: this.source,
      receiverSlatepackAddress: grinSlatepackAddress(this.source) });
  }
  async migrateLegacyWizard(options: { sessionStore: SessionStateStore; wizardId: 'send' | 'grin-request' }): Promise<GrinSessionSummary> {
    return await this.withSelection(async () => {
      const expected = await options.sessionStore.readLegacyGrinForMigration(options.wizardId); this.assertCurrent();
      if (!expected) throw new GrinSessionRefusal('arguments');
      const fields = expected.fields, flow = options.wizardId === 'send' ? 'send' : 'invoice';
      const contextJson = flow === 'send' ? fields.grinSenderContextJson : fields.receiverContextJson;
      const armored = flow === 'send' ? fields.grinArmoredOutgoing : fields.armoredOutgoing;
      if (typeof contextJson !== 'string' || typeof armored !== 'string') throw new GrinSessionRefusal('arguments');
      const slateJson = dearmorSlate(armored, grinSlatepackSecret(this.source));
      const original = JSON.parse(slateJson) as { id: string; coms?: { c: string; p?: string; f?: number }[] };
      const extended = JSON.parse(grinExtendedKey(this.source)) as { extended_private_key_hex: string };
      const legacy = grinLegacyExtendedKey(this.source);
      const inputsJson = flow === 'send' ? fields.grinSenderInputsJson : '[]';
      if (typeof inputsJson !== 'string') throw new GrinSessionRefusal('arguments');
      let ownOutputJson = typeof fields.grinChangeOutputJson === 'string' && fields.grinChangeOutputJson ? fields.grinChangeOutputJson : 'null';
      if (flow === 'invoice') {
        const context = JSON.parse(contextJson) as { commitment: string; amount: number };
        const output = original.coms?.find(entry => entry.c === context.commitment && entry.p && !entry.f);
        if (!output?.p) throw new GrinSessionRefusal('arguments');
        const recovered = JSON.parse(wasmGrin.recoverOutput(extended.extended_private_key_hex, output.c, output.p)) as { path?: number[]; value?: string } | null;
        let path = recovered?.path;
        if (!path || path.length !== 4) path = wasmGrin.identifyOutput(extended.extended_private_key_hex, legacy, output.c, BigInt(context.amount), 2000) ?? undefined;
        if (!path || path.length !== 4) throw new GrinSessionRefusal('wallet_identity');
        ownOutputJson = JSON.stringify({ path, amount: context.amount, commitment_hex: output.c, proof_hex: output.p });
      }
      this.assertCurrent();
      if (!wasmGrin.verifyLegacySession(extended.extended_private_key_hex, legacy, { original_slate_json: slateJson,
        context_json: contextJson, inputs: JSON.parse(inputsJson), own_output: JSON.parse(ownOutputJson) }))
        throw new GrinSessionRefusal('wallet_identity');
      const ref = await this.store.create({ slateId: original.id, flow, legacy: true,
        original: { slateJson, contextJson, armored, inputsJson, ownOutputJson } }); this.assertCurrent();
      const inputs = JSON.parse(inputsJson) as GrinUnspentOutput[];
      if (inputs.length) { await grinOverlay.addPending(ref.slateId, { spentCommits: inputs.map(input => input.commitment_hex), broadcast: true }); this.assertCurrent(); }
      const own = JSON.parse(ownOutputJson) as { path: number[] } | null;
      if (own?.path[2] !== undefined) { await grinOverlay.seedNextChildIndex(own.path[2] + 1); this.assertCurrent(); }
      await options.sessionStore.replaceLegacyGrinWizard(options.wizardId, expected, this.store, ref); this.assertCurrent();
      const preserved = await this.store.read(ref); this.assertCurrent(); return grinSessionSummary(preserved);
    });
  }
  private async ensureHold(record: GrinSessionRecord): Promise<void> {
    const ownsInputs = (record.role === 'initiator' && record.flow === 'send')
      || (record.role === 'responder' && record.flow === 'invoice');
    if (!ownsInputs || record.phase === 'cancelled' || record.reservationRetirement) return;
    const inputs = JSON.parse(record.original.inputsJson) as GrinUnspentOutput[];
    const commits = new Set(inputs.map(input => input.commitment_hex));
    const pending = await grinOverlay.load(); this.assertCurrent();
    for (const [id, entry] of Object.entries(pending.entries))
      if (id !== record.slateId && entry.spentCommits.some(commit => commits.has(commit))) throw new GrinSessionRefusal('busy');
    const rawOutput = record.role === 'initiator' ? record.original.ownOutputJson : record.reply?.ownOutputJson ?? 'null';
    const own = JSON.parse(rawOutput) as { commitment_hex: string; amount: number } | null;
    await grinOverlay.addPending(record.slateId, { spentCommits: [...commits],
      ...(own ? { change: { commit: own.commitment_hex, value: own.amount } } : {}),
      ...(['submission_intent', 'submission_unknown', 'submitted', 'legacy_preserved'].includes(record.phase) ? { broadcast: true } : {}) });
    this.assertCurrent();
  }
  /** Activity is display-only. Resolve the exact slate inside the current wallet's sealed namespace. */
  async openActivitySend(slateId: string, amount: bigint): Promise<GrinSessionSummary> {
    this.assertCurrent();
    const ref = { namespace: this.codec.namespace, slateId };
    let record: GrinSessionRecord;
    try { record = await this.store.read(ref); this.assertCurrent(); }
    catch { throw new Error('This wallet could not open a saved exchange for this slate ID. Its activity entry is still available.'); }
    const saved = grinSessionSummary(record);
    if (saved.role !== 'initiator' || saved.flow !== 'send' || BigInt(saved.amount) !== amount)
      throw new Error('The saved exchange does not match this outgoing payment. Check the slate ID and amount.');
    if (saved.phase === 'legacy_preserved') throw new Error('This historical exchange has no verified signing history. Its record is available for inspection.');
    if (saved.phase === 'cancelled') throw new Error('This exchange was already cancelled.');
    try { this.assertRecordRoute(record); }
    catch { throw new Error('Select the backend used for this exchange and open it again.'); }
    return saved;
  }
  async resume(ref: GrinSessionRef): Promise<GrinSessionSummary> {
    return await this.withSelection(async () => {
      let record = await this.store.read(ref); this.assertCurrent();
      await this.ensureHold(record);
      if ((record.phase === 'awaiting_response' || record.phase === 'reply_committed') && !record.exposed) {
        record = await this.store.markExposed(ref, record.revision); this.assertCurrent();
      }
      return grinSessionSummary(record);
    });
  }
  async listSummaries(limit = 20, after?: GrinSessionRef): Promise<GrinSessionSummary[]> {
    this.assertCurrent(); const summaries = await this.store.listSummaries(limit, after); this.assertCurrent(); return summaries;
  }
  async cancelBeforeExposure(ref: GrinSessionRef): Promise<GrinSessionSummary> {
    return await this.withSelection(async () => {
      const record = await this.store.read(ref); this.assertCurrent();
      const cancelled = await this.store.cancelBeforeExposure(ref, record.revision); this.assertCurrent();
      if (grinReservationProjection(cancelled).spentCommits.length) await this.cleanupInactive(cancelled);
      else await grinOverlay.remove(ref.slateId);
      this.assertCurrent(); await updateGrinTxStatus(ref.slateId, 'cancelled', this.codec.fingerprint);
      this.assertCurrent(); return grinSessionSummary(cancelled);
    });
  }
  async quoteInvoice(options: { armored: string; restoreContext?: RestoreContext; relayId?: string; localUserId?: string }): Promise<GrinInvoiceQuote> {
    return await this.prepareResponder('invoice', options);
  }
  async answerSend(options: { armored: string; restoreContext?: RestoreContext; relayId?: string; localUserId?: string }): Promise<GrinSessionSummary> {
    const quote = await this.prepareResponder('send', options);
    return await this.answerPrepared(quote.sessionRef, quote.fee);
  }
  async answerRetainedSend(ref: GrinSessionRef): Promise<GrinSessionSummary> {
    this.assertCurrent(); const record = await this.store.read(ref); this.assertCurrent();
    if (record.role !== 'responder' || record.flow !== 'send') throw new GrinSessionRefusal('phase');
    return await this.answerPrepared(ref, 0);
  }
  async answerInvoice(options: GrinAnswerInvoice): Promise<GrinSessionSummary> {
    this.assertCurrent(); const record = await this.store.read(options.sessionRef); this.assertCurrent();
    if (!record.prepared || record.flow !== 'invoice' || options.quoteId !== grinSessionDigest(JSON.stringify(record.prepared))
      || options.approvedFee !== record.prepared.approvedFee) throw new GrinSessionRefusal('arguments');
    return await this.answerPrepared(options.sessionRef, options.approvedFee);
  }
  private async prepareResponder(flow: 'send' | 'invoice', options: { armored: string; restoreContext?: RestoreContext; relayId?: string; localUserId?: string }): Promise<GrinInvoiceQuote> {
    return await this.withSelection(async () => {
      const incoming = dearmorSlateAndSender(options.armored, grinSlatepackSecret(this.source));
      const slate = JSON.parse(incoming.slate_json) as { sta: string; id: string; amt: string | number };
      if (slate.sta !== (flow === 'send' ? 'S1' : 'I1')) throw new GrinSessionRefusal('arguments');
      const ref = { namespace: this.codec.namespace, slateId: slate.id };
      // Existing prepared inputs and random values are authoritative on reopen.
      const existing = await this.store.find(ref); this.assertCurrent();
      if (existing) {
        if ((options.relayId && existing.original.counterparty?.relayId !== options.relayId) || existing.phase === 'cancelled' || existing.role !== 'responder' || existing.original.armored !== options.armored || !existing.prepared)
          throw new GrinSessionRefusal('response_changed');
        await this.ensureHold(existing);
        return { ...grinSessionSummary(existing), quoteId: grinSessionDigest(JSON.stringify(existing.prepared)) };
      }
      const counterparty = await this.captureReplyRoute(slate.id, options.relayId, options.localUserId);
      const amount = safeAmount(Number(slate.amt));
      const spendable = await this.fetchSpendable(options.restoreContext); this.assertCurrent();
      const inputs: GrinUnspentOutput[] = []; let fee = 0;
      if (flow === 'invoice') {
        for (const input of [...spendable.outputs].sort((a, b) => b.amount - a.amount)) {
          inputs.push(input);
          try {
            const quoted = wasmGrin.quoteInvoiceFee(incoming.slate_json, inputs);
            fee = safeAmount(Number(quoted));
            if (BigInt(fee) !== quoted) throw new GrinSessionRefusal('arguments');
            break;
          } catch { fee = 0; }
        }
        if (!fee) throw new GrinSessionRefusal('arguments');
      }
      const index = await grinOverlay.reserveNextChildIndex(); this.assertCurrent();
      const prepared: GrinResponderPreparation = { inputSlateJson: incoming.slate_json, inputsJson: JSON.stringify(inputs),
        outputPath: [0, 0, index, 0], kernelNonceHex: wasmGrin.randomSecretNonce(), kernelOffsetHex: wasmGrin.randomSecretNonce(),
        bpRewindNonceHex: wasmGrin.randomSecretNonce(), bpPrivateNonceHex: wasmGrin.randomSecretNonce(),
        address: grinSlatepackAddress(this.source), peerAddress: incoming.sender ?? null, amount, approvedFee: fee };
      const sessionRef = await this.store.prepareResponder({ slateId: slate.id, flow,
        original: { slateJson: incoming.slate_json, contextJson: 'null', armored: options.armored,
          inputsJson: prepared.inputsJson, ownOutputJson: 'null', ...(counterparty ? { counterparty } : {}) } }, prepared); this.assertCurrent();
      if (inputs.length) { await grinOverlay.addPending(slate.id, { spentCommits: inputs.map(input => input.commitment_hex) }); this.assertCurrent(); }
      const record = await this.store.read(sessionRef); this.assertCurrent();
      return { ...grinSessionSummary(record), quoteId: grinSessionDigest(JSON.stringify(prepared)) };
    });
  }
  private async answerPrepared(ref: GrinSessionRef, approvedFee: number): Promise<GrinSessionSummary> {
    return await this.withSelection(async () => {
      let record = await this.store.read(ref); this.assertCurrent();
      if (record.reply) return await this.expose(ref);
      this.assertRecordRoute(record);
      if (record.reservationRetirement || record.phase !== 'responder_prepared' || !record.prepared || record.prepared.approvedFee !== approvedFee)
        throw new GrinSessionRefusal('phase');
      await this.ensureHold(record);
      const p = record.prepared;
      const extended = JSON.parse(grinExtendedKey(this.source)) as { extended_private_key_hex: string };
      const common = { extended_private_key_hex: extended.extended_private_key_hex,
        bp_rewind_nonce_hex: p.bpRewindNonceHex, bp_private_nonce_hex: p.bpPrivateNonceHex };
      this.assertCurrent();
      const result = record.flow === 'invoice' ? wasmGrin.signInvoice({ ...common,
        legacy_extended_private_key_hex: grinLegacyExtendedKey(this.source), i1_slate_json: p.inputSlateJson,
        inputs: JSON.parse(p.inputsJson), change_path: p.outputPath, sender_kernel_nonce_hex: p.kernelNonceHex,
        sender_kernel_offset_hex: p.kernelOffsetHex }) : wasmGrin.signIncomingSendSlate({ ...common,
        s1_slate_json: p.inputSlateJson, output_path: p.outputPath, receiver_kernel_nonce_hex: p.kernelNonceHex });
      const ownOutput = 'output' in result ? result.output : result.change_output ?? null;
      const contextJson = 'receiver_context_json' in result ? result.receiver_context_json : result.sender_context_json;
      const publicSlate = JSON.parse(result.slate_json) as { sigs: { xs: string }[] };
      const kernelExcessHex = wasmGrin.pubkeyToCommitment(wasmGrin.pointAdd(publicSlate.sigs[0]!.xs, publicSlate.sigs[1]!.xs));
      const data = { slateJson: result.slate_json, armored: armorSlate(result.slate_json, p.address, p.peerAddress ?? undefined),
        contextJson, ownOutputJson: JSON.stringify(ownOutput), kernelExcessHex };
      record = await this.store.commitReply(ref, record.revision, { ...data, digest: grinSessionReplyDigest(data) }); this.assertCurrent();
      await this.journalKernel(record); this.assertCurrent();
      if ('output' in result) { await grinOverlay.addPending(ref.slateId, { incoming: { commit: result.output.commitment_hex, value: result.output.amount } }); this.assertCurrent(); }
      return await this.expose(ref);
    });
  }
  async expectedNostrPeer(slateId: string, identity: string): Promise<string | undefined> {
    this.assertCurrent();
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(slateId)) return;
    const record = await this.store.find({ namespace: this.codec.namespace, slateId });
    this.assertCurrent();
    const peer = record?.original.counterparty;
    if (record?.role === 'initiator' && peer?.channel === 'nostr' && peer.senderPubkeyHex === identity)
      return peer.pubkeyHex?.toLowerCase();
  }
  /** A reply carries no amount, so the Inbox takes it from the exchange this wallet started. */
  async initiatedAmount(slateId: string): Promise<number | undefined> {
    this.assertCurrent();
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(slateId)) return;
    const record = await this.store.find({ namespace: this.codec.namespace, slateId });
    this.assertCurrent();
    if (record?.role === 'initiator') return grinSessionSummary(record).amount;
  }
  async finalize(options: GrinFinalizeExchange): Promise<GrinSessionSummary> {
    this.assertCurrent(); let record = await this.withSelection(async () => {
      const current = await this.store.read(options.sessionRef); this.assertRecordRoute(current);
      await this.ensureHold(current); return current;
    });
    if (record.reservationRetirement && !record.signed) throw new GrinSessionRefusal('phase');
    if (record.role !== 'initiator' || (record.phase === 'cancelled' || record.phase === 'legacy_preserved')) throw new GrinSessionRefusal('phase');
    const response = options.response.includes('BEGINSLATEPACK') ? dearmorSlate(options.response, grinSlatepackSecret(this.source)) : options.response;
    const original = record.original;
    const params = record.flow === 'send' ? { s2_slate_json: response, sender_context_json: original.contextJson,
      sender_inputs: JSON.parse(original.inputsJson), ...(original.ownOutputJson !== 'null' ? { change_output: JSON.parse(original.ownOutputJson) } : {}) }
      : { i2_slate_json: response, receiver_context_json: original.contextJson, sender_inputs: responseInputs(response) };
    this.assertCurrent();
    const canonical = 's2_slate_json' in params ? wasmGrin.prepareFinalizeSend(params) : wasmGrin.prepareFinalizeInvoice(params);
    // A pasted response or a saved pre-upgrade response carries no proof of
    // authorship. Match the validated slate against the signed peer message
    // before binding/signing, including when resuming a response-bound draft.
    const peer = original.counterparty;
    if ('s2_slate_json' in params && peer?.channel === 'nostr' && !record.signed) {
      const identity = await this.actualSenderIdentity();
      if (this.client !== api || !peer.pubkeyHex || identity.pubkeyHex !== peer.senderPubkeyHex)
        throw new GrinSessionRefusal('wallet_identity');
      const channel = buildSlatepackChannels({ grin: this.client, userId: '', identity }).nostr;
      const items = await channel.inbox(async id => id === record.slateId ? peer.pubkeyHex!.toLowerCase() : undefined);
      this.assertCurrent();
      const verified = items.find(item => item.stage === 'to-finalize' && item.slateId === record.slateId
        && item.counterpartyRef === peer.pubkeyHex!.toLowerCase());
      if (!verified) throw new Error('Could not verify the Grin response from the saved recipient. Refresh the inbox and try again.');
      const slate = dearmorSlate(verified.slatepack, grinSlatepackSecret(this.source));
      if (wasmGrin.prepareFinalizeSend({ ...params, s2_slate_json: slate }) !== canonical)
        throw new GrinSessionRefusal('response_changed');
    }
    record = await this.store.bindResponse(options.sessionRef, record.revision, canonical); this.assertCurrent();
    if (record.phase === 'response_bound') {
      const stored = record.response!.slateJson;
      const final = 's2_slate_json' in params ? wasmGrin.finalizeSendSlate({ ...params, s2_slate_json: stored })
        : wasmGrin.finalizeInvoice({ ...params, i2_slate_json: stored, sender_inputs: responseInputs(stored) });
      const signed = { txJson: JSON.stringify(final.tx_json), txBytesHex: final.tx_bytes_hex, responseDigest: record.response!.digest,
        slateJson: final.slate_json, kernelExcessHex: final.kernel_excess_hex };
      record = await this.store.commitSigned(options.sessionRef, record.revision, { ...signed, digest: grinSessionSignedDigest(signed) }); this.assertCurrent();
    }
    if (record.phase !== 'signed') { await this.settleSubmitted(record); return grinSessionSummary(record); }
    const intent = await this.store.beginSubmission(options.sessionRef, record.revision, { backendUrl: this.backendUrl, apiStyle: this.apiStyle }); this.assertCurrent();
    return await this.dispatch(intent.record, intent.createdIntent);
  }
  async finalizeStored(ref: GrinSessionRef): Promise<GrinSessionSummary> {
    this.assertCurrent(); const record = await this.store.read(ref); this.assertCurrent();
    if (record.phase !== 'response_bound' || !record.response) throw new GrinSessionRefusal('phase');
    return await this.finalize({ sessionRef: ref, response: record.response.slateJson });
  }
  async retryExact(ref: GrinSessionRef): Promise<GrinSessionSummary> {
    this.assertCurrent(); let record = await this.store.read(ref); this.assertRecordRoute(record);
    if (record.phase === 'submission_intent' && record.submission) {
      record = await this.store.recordSubmissionResult(ref, record.submission.attemptId, 'submission_unknown'); this.assertCurrent();
    }
    const intent = record.phase === 'signed'
      ? await this.store.beginSubmission(ref, record.revision, { backendUrl: this.backendUrl, apiStyle: this.apiStyle })
      : await this.store.beginExactRetry(ref, record.revision, { backendUrl: this.backendUrl, apiStyle: this.apiStyle });
    this.assertCurrent();
    return await this.dispatch(intent.record, intent.createdIntent);
  }
  private async dispatch(record: GrinSessionRecord, createdIntent: boolean): Promise<GrinSessionSummary> {
    if (!createdIntent) return grinSessionSummary(record);
    if (!record.signed || !record.submission) throw new GrinSessionRefusal('phase');
    const ref = { namespace: record.namespace, slateId: record.slateId };
    const own = JSON.parse(record.original.ownOutputJson) as { commitment_hex?: string; amount?: number } | null;
    await grinOverlay.addPending(ref.slateId, { broadcast: true,
      ...(record.flow === 'invoice' && own?.commitment_hex && own.amount !== undefined
        ? { incoming: { commit: own.commitment_hex, value: own.amount } } : {}) }); this.assertCurrent();
    await this.journalKernel(record); this.assertCurrent();
    let result: 'submitted' | 'submission_unknown' = 'submission_unknown';
    try {
      this.assertRecordRoute(record);
      const posting = this.provider.broadcast({ tx: JSON.parse(record.signed.txJson) as object }, Object.freeze({
        signal: this.cancellation.signal, timeoutMs: 10_000, maxResponseBytes: 64 * 1024, assertCurrent: () => this.assertCurrent(),
      }));
      this.tasks.add(posting);
      let posted;
      try { posted = await posting; }
      finally { this.tasks.delete(posting); }
      this.assertCurrent();
      if (grinBroadcastAccepted(posted)) result = 'submitted';
    } catch { /* The durable intent remains uncertain if dispatch or observation failed. */ }
    this.assertCurrent();
    const settled = await this.store.recordSubmissionResult(ref, record.submission.attemptId, result); this.assertCurrent();
    await this.journalKernel(settled); this.assertCurrent();
    await this.settleSubmitted(settled);
    return grinSessionSummary(settled);
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.cancellation.abort();
    this.codec.signal.removeEventListener('abort', this.revoke);
    this.closing = Promise.allSettled([this.store.close(), ...this.tasks]).then(() => undefined);
    return this.closing;
  }
}
