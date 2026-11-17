/** Captures actual wallet custody and selected chain routes for fixed settlement I/O. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';
import { api } from '../../api';
import { chainProviders, lwsProviderGeneration, utxoProviderGeneration } from '../../chain/registry';
import { smirkBackendBinding } from '../../chain/smirk-backend';
import { SettlementRefusal, settlementFail } from './settlement-record';
import type { SettlementStore } from './settlement-store';

const clock = Date.now.bind(Date);
const encoder = new TextEncoder();
export function settlementBackendIdentity(url: string, style: string): string {
  let parsed: URL; try { parsed = new URL(url); } catch { return settlementFail('backend'); }
  const text = encoder.encode(url), length = new Uint8Array(4);
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash
    || !['namespaced', 'flat'].includes(style) || !text.length || text.length > 2048) return settlementFail('backend');
  new DataView(length.buffer).setUint32(0, text.length, false);
  return bytesToHex(sha256(concatBytes(encoder.encode('Smirk/native-backend-binding/v1\0'), length, text,
    new Uint8Array([style === 'namespaced' ? 1 : 2]))));
}
/** No arbitrary client, provider, backend label, or clock can be supplied. */
export class SettlementRuntime {
  readonly client = api;
  readonly controller = new AbortController();
  private readonly io = new Set<Promise<void>>();
  private readonly generation = api.getBackendGeneration();
  private readonly url = api.getBaseUrl();
  private readonly style = api.getWalletApiStyle();
  private readonly ltc = chainProviders.utxo('ltc');
  private readonly wow = chainProviders.lws('wow');
  private readonly ltcBinding = smirkBackendBinding(this.ltc);
  private readonly wowBinding = smirkBackendBinding(this.wow);
  private readonly ltcEpoch = utxoProviderGeneration(chainProviders, 'ltc');
  private readonly wowEpoch = lwsProviderGeneration(chainProviders, 'wow');
  private unsubscribe: (() => void) | undefined;
  private lastNow = -1;
  private lastMono = -1;
  private closing: Promise<void> | undefined;
  private revokedState = false;
  private readonly cleanupFailures: unknown[] = [];
  private readonly setup: Promise<void>;
  private finishSetup!: () => void;
  private readonly revoked = () => this.revoke();
  private constructor(readonly store: SettlementStore, readonly backend32: string) {
    this.setup = new Promise<void>(resolve => { this.finishSetup = resolve; });
  }
  static async capture(store: SettlementStore, backend32: string): Promise<SettlementRuntime> {
    const runtime = new SettlementRuntime(store, backend32);
    try {
      try {
        store.signal.addEventListener('abort', runtime.revoked, { once: true });
        const unsubscribe = store.subscribeBackendSelection(runtime.revoked);
        if (runtime.closing || runtime.revokedState) {
          // A synchronous subscription callback may close before returning its handle.
          try { unsubscribe(); } catch (error) { runtime.cleanupFailures.push(error); }
        } else runtime.unsubscribe = unsubscribe;
      } finally { runtime.finishSetup(); }
      runtime.assertCurrent();
      const selection = await store.readBackendSelection(); runtime.assertCurrent();
      if (!selection || selection.url !== runtime.url || selection.apiStyle !== runtime.style) settlementFail('backend');
      return runtime;
    } catch (error) {
      try { await runtime.close(); }
      catch (cleanup) { throw new AggregateError([error, cleanup], 'Native settlement capture and retirement failed.'); }
      throw error;
    }
  }
  get signal(): AbortSignal { return this.controller.signal; }
  assertCurrent(): void {
    try {
      this.store.assertCurrent();
      if (this.revokedState || this.closing || this.signal.aborted || api !== this.client || api.getBackendGeneration() !== this.generation
        || api.getBaseUrl() !== this.url || api.getWalletApiStyle() !== this.style || this.style !== 'namespaced'
        || settlementBackendIdentity(this.url, this.style) !== this.backend32
        || this.ltcEpoch === undefined || this.wowEpoch === undefined
        || chainProviders.utxo('ltc') !== this.ltc || chainProviders.lws('wow') !== this.wow
        || utxoProviderGeneration(chainProviders, 'ltc') !== this.ltcEpoch
        || lwsProviderGeneration(chainProviders, 'wow') !== this.wowEpoch
        || smirkBackendBinding(this.ltc) !== this.ltcBinding || smirkBackendBinding(this.wow) !== this.wowBinding
        || !this.ltcBinding || !this.wowBinding || this.ltcBinding.client !== this.client || this.wowBinding.client !== this.client
        || this.ltcBinding.asset !== 'ltc' || this.wowBinding.asset !== 'wow') settlementFail('backend');
    } catch (error) { return this.failAfterRevocation(error); }
  }
  private failAfterRevocation(error: unknown): never {
    try { this.revoke(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Native settlement refusal and retirement failed.'); }
    throw error;
  }
  observe(): Readonly<{ now: bigint; monotonicMs: bigint }> {
    this.assertCurrent();
    const now = clock(), monotonic = performance.now();
    if (!Number.isSafeInteger(now) || now < 0 || now < this.lastNow || !Number.isFinite(monotonic)
      || monotonic < this.lastMono || monotonic < 0 || monotonic > Number.MAX_SAFE_INTEGER) {
      return this.failAfterRevocation(new SettlementRefusal('clock'));
    }
    this.lastNow = now; this.lastMono = monotonic;
    return Object.freeze({ now: BigInt(Math.floor(now / 1000)), monotonicMs: BigInt(Math.floor(monotonic)) });
  }
  hasPendingIo(): boolean { return this.io.size !== 0; }
  trackTerminal(terminal: Promise<void>): void {
    this.io.add(terminal);
    void terminal.then(() => this.io.delete(terminal), () => {
      this.io.delete(terminal);this.cleanupFailures.push(new SettlementRefusal('io_terminal_unobserved'));
      try{this.revoke();}catch{/* Revocation failure is retained by revoke. */}
    });
  }
  revoke(): void {
    if (this.revokedState) return;
    this.revokedState = true;
    try { this.controller.abort(); }
    catch (error) { this.cleanupFailures.push(error); throw error; }
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    let yes!: () => void, no!: (error: unknown) => void;
    this.closing = new Promise<void>((resolve, reject) => { yes = resolve; no = reject; });
    try { this.revoke(); } catch { /* revoke retains its original failure. */ }
    const unsubscribe = this.unsubscribe; this.unsubscribe = undefined;
    try { unsubscribe?.(); } catch (error) { this.cleanupFailures.push(error); }
    try { this.store.signal.removeEventListener('abort', this.revoked); }
    catch (error) { this.cleanupFailures.push(error); }
    void (async () => {
      // Setup and a timeout exposed to the caller are not terminal I/O evidence.
      await this.setup;
      while (this.io.size) await Promise.allSettled([...this.io]);
      if (this.cleanupFailures.length)
        no(new AggregateError([...this.cleanupFailures], 'Native settlement runtime retirement failed.'));
      else yes();
    })().catch(error => no(new AggregateError([error], 'Native settlement runtime retirement failed.')));
    return this.closing;
  }
}
