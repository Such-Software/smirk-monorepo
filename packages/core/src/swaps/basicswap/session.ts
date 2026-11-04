import type { UnlockedWallet, WalletKeystore } from '../../keystore';
import { BasicSwapCustody } from './custody';
import { IndexedDbCheckpointStore, type CheckpointStore } from './indexeddb';

/** Public metadata only. Timestamps remain decimal strings across the ABI. */
export interface ConnectionStatus {
  eventId: string;
  offerId: string;
  attempts: number;
  deadline: string;
  nextAttempt: string;
  relayAccepted: boolean;
  peerKey: string | null;
  isAck: boolean;
}
export interface Delivery { eventId: string; bytes: number[]; deadline: string }

/** Structural ABI; the experimental module is supplied explicitly by a worker. */
export interface WasmOutbox {
  initialize(create: boolean, now: bigint): Promise<void>;
  messaging_public_key(): Promise<Uint8Array>;
  begin_request(event: Uint8Array, discoveryKey: Uint8Array, now: bigint, ttl: number): Promise<void>;
  begin_ack(event: Uint8Array, now: bigint, ttl: number): Promise<void>;
  advance_work(attempts: number): Promise<boolean>;
  discard_draft(): Promise<void>;
  commit_draft(now: bigint): Promise<string>;
  next_delivery(now: bigint): Promise<Delivery | null>;
  relay_accepted(id: string, now: bigint): Promise<void>;
  accept_ack(id: string, event: Uint8Array, now: bigint): Promise<void>;
  sessions(): Promise<ConnectionStatus[]>;
  prune_expired(now: bigint): Promise<void>;
  close(): void;
  free(): void;
}
export interface BrowserModule {
  BrowserOutbox: new (store: CheckpointStore, storageKey: Uint8Array, messagingKey: Uint8Array,
    scope: Uint8Array, enabled: boolean, network: string) => WasmOutbox;
}
interface Options { enabled?: boolean; network: 'regtest'; initialize: boolean; now: bigint }

/** Unfunded session. No relay, UI entry, signing authority or automatic recovery. */
export class BasicSwapSession {
  private closed = false;
  private busy = false;
  private readonly revoke = (): void => this.close();

  private constructor(
    private readonly custody: BasicSwapCustody,
    private readonly store: CheckpointStore,
    private readonly outbox: WasmOutbox,
  ) { custody.signal.addEventListener('abort', this.revoke, { once: true }); }

  static async open(module: BrowserModule, keystore: WalletKeystore, wallet: UnlockedWallet, options: Options): Promise<BasicSwapSession> {
    const custody = new BasicSwapCustody(keystore, wallet, options);
    let store: CheckpointStore | undefined;
    let outbox: WasmOutbox | undefined;
    let session: BasicSwapSession | undefined;
    try {
      store = await IndexedDbCheckpointStore.open(custody.scope, custody, options.initialize);
      custody.useKeys((storageKey, messagingKey) => {
        outbox = new module.BrowserOutbox(store!, storageKey, messagingKey, custody.scope, true, options.network);
      });
      session = new BasicSwapSession(custody, store, outbox!);
      await session.invoke(() => outbox!.initialize(options.initialize, options.now));
      return session;
    } catch (error) {
      if (session) session.close();
      else { outbox?.close(); outbox?.free(); store?.close(); custody.close(); }
      throw error;
    }
  }

  get signal(): AbortSignal { return this.custody.signal; }

  /** Synchronous admission immediately before transport sends. */
  assertCurrent(): void {
    this.custody.assertCurrent();
    if (this.closed) throw new Error('BasicSwap browser session is closed.');
  }

  private async invoke<T>(operation: () => Promise<T>): Promise<T> {
    this.custody.assertCurrent();
    if (this.closed) throw new Error('BasicSwap browser session is closed.');
    if (this.busy) throw new Error('A BasicSwap browser operation is already pending.');
    this.busy = true;
    try {
      const result = await operation();
      this.custody.assertCurrent();
      if (this.closed) throw new Error('BasicSwap browser session was revoked.');
      return result;
    } catch (error) {
      // Authenticated parsing can reject candidate traffic without invalidating
      // unchanged durable state. All uncertain outcomes require recovery.
      if (!(error instanceof Error) || error.name !== 'BasicSwapRejected') this.close();
      throw error;
    }
    finally { this.busy = false; }
  }

  messagingPublicKey(): Promise<Uint8Array> { return this.invoke(() => this.outbox.messaging_public_key()); }
  beginRequest(event: Uint8Array, discoveryKey: Uint8Array, now: bigint, ttl = 3600): Promise<void> {
    return this.invoke(() => this.outbox.begin_request(event, discoveryKey, now, ttl));
  }
  beginAck(event: Uint8Array, now: bigint, ttl = 3600): Promise<void> {
    return this.invoke(() => this.outbox.begin_ack(event, now, ttl));
  }
  /** Advance one bounded work batch; the worker must yield between calls. */
  advanceWork(attempts = 4096): Promise<boolean> { return this.invoke(() => this.outbox.advance_work(attempts)); }
  discardDraft(): Promise<void> { return this.invoke(() => this.outbox.discard_draft()); }
  commitDraft(now: bigint): Promise<string> { return this.invoke(() => this.outbox.commit_draft(now)); }
  nextDelivery(now: bigint): Promise<Delivery | null> { return this.invoke(() => this.outbox.next_delivery(now)); }
  relayAccepted(id: string, now: bigint): Promise<void> { return this.invoke(() => this.outbox.relay_accepted(id, now)); }
  acceptAck(id: string, event: Uint8Array, now: bigint): Promise<void> { return this.invoke(() => this.outbox.accept_ack(id, event, now)); }
  sessions(): Promise<ConnectionStatus[]> { return this.invoke(() => this.outbox.sessions()); }
  pruneExpired(now: bigint): Promise<void> { return this.invoke(() => this.outbox.prune_expired(now)); }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.custody.signal.removeEventListener('abort', this.revoke);
    this.outbox.close();
    this.outbox.free();
    this.store.close();
    this.custody.close();
  }
}
