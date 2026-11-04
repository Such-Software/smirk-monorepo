import type { BasicSwapSession, ConnectionStatus } from './session';
import { BasicSwapRelays, type RelayOptions } from './relay';

type Session = Pick<BasicSwapSession, 'signal' | 'assertCurrent' | 'beginRequest' | 'beginAck' | 'advanceWork' |
  'discardDraft' | 'commitDraft' | 'sessions' | 'nextDelivery' | 'relayAccepted' | 'acceptAck' | 'close'>;
const rejected = (error: unknown): boolean => error instanceof Error && error.name === 'BasicSwapRejected';
const due = (status: ConnectionStatus, now: bigint): boolean => status.attempts < 8
  && BigInt(status.deadline) > now && BigInt(status.nextAttempt) <= now
  && status.peerKey === null && !(status.isAck && status.relayAccepted);

/** Unfunded messaging scheduler. Every state operation is serialized and bounded. */
export class BasicSwapRuntime {
  private closed = false;
  private busy = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastTime = 0n;
  private connections: ConnectionStatus[] | null = null;
  private failure: string | null = null;
  private readonly revoke = (): void => this.close();
  readonly relays: BasicSwapRelays;

  constructor(private readonly session: Session, options: RelayOptions,
    private readonly clock: () => number = Date.now, relay?: BasicSwapRelays) {
    if (options.enabled !== true || options.network !== 'regtest') throw new Error('BasicSwap runtime requires explicit regtest admission.');
    this.relays = relay ?? new BasicSwapRelays(session, options, undefined, clock);
    session.assertCurrent();
    if (session.signal.aborted) { this.relays.close(); throw new Error('BasicSwap runtime authority is closed.'); }
    session.signal.addEventListener('abort', this.revoke, { once: true });
  }
  status(): { closed: boolean; failure: string | null; connected: number; exhausted: number; queued: number; connections: ConnectionStatus[] | null } {
    return { connections: this.connections?.map((value) => ({ ...value })) ?? null, closed: this.closed, failure: this.failure, ...this.relays.status() };
  }
  private now(): bigint {
    const ms = this.clock();
    if (!Number.isSafeInteger(ms) || ms < 0) throw new Error('BasicSwap scheduler clock is invalid.');
    const now = BigInt(Math.floor(ms / 1000));
    if (now < this.lastTime) throw new Error('BasicSwap scheduler clock moved backwards; explicit recovery is required.');
    this.lastTime = now; return now;
  }
  private admit(): void {
    this.session.assertCurrent();
    if (this.closed) throw new Error('BasicSwap runtime is closed.');
  }
  private fail(error: unknown): void {
    this.failure = error instanceof Error ? error.message : 'BasicSwap runtime operation failed.';
    this.close();
  }
  /** Start one foreground scheduler. It does not survive browser suspension. */
  start(): void {
    this.admit();
    if (this.timer !== undefined) return;
    const run = async (): Promise<void> => {
      if (this.closed) return;
      try { await this.step(); } catch (error) { this.fail(error); return; }
      if (!this.closed) this.timer = setTimeout(() => { void run(); }, 250);
    };
    this.timer = setTimeout(() => { void run(); }, 0);
  }
  async step(): Promise<void> {
    this.admit();
    if (this.busy) return;
    this.busy = true;
    try {
      const now = this.now(); this.relays.tick();
      // Bound receipt and candidate work so a relay cannot starve local actions.
      const receipt = this.relays.takeReceipt();
      if (receipt) await this.session.relayAccepted(receipt, this.now());
      const statuses = await this.session.sessions();
      const event = this.relays.takeEvent();
      if (event) {
        for (const status of statuses) {
          if (status.isAck || status.attempts === 0 || status.peerKey !== null || BigInt(status.deadline) <= now) continue;
          try { await this.session.acceptAck(status.eventId, event, this.now()); break; }
          catch (error) { if (!rejected(error)) throw error; }
        }
      }
      const next = statuses.find((status) => due(status, this.now()));
      if (next && this.relays.canPublish(next.eventId)) {
        const delivery = await this.session.nextDelivery(this.now());
        this.admit();
        if (delivery) this.relays.publish(delivery);
      }
      this.connections = await this.session.sessions();
    } catch (error) { this.fail(error); throw error; }
    finally { this.busy = false; }
  }
  /** User-approved connectivity only. Maker ACKs are never generated automatically. */
  async prepare(request: { event: Uint8Array; discoveryKey: Uint8Array } | { event: Uint8Array }, ttl = 3600): Promise<string> {
    this.admit();
    if (this.busy) throw new Error('BasicSwap runtime is busy; retry after the pending operation.');
    const event = request.event.slice();
    const discovery = 'discoveryKey' in request ? request.discoveryKey.slice() : undefined;
    this.busy = true;
    try {
      if (discovery) await this.session.beginRequest(event, discovery, this.now(), ttl);
      else await this.session.beginAck(event, this.now(), ttl);
      const expires = this.now() + BigInt(Math.min(ttl, 60));
      let batches = 0;
      while (!await this.session.advanceWork(4096)) {
        if (++batches >= 4096 || this.now() >= expires) {
          const error = new Error('BasicSwap connection work exceeded its local budget.');
          error.name = 'BasicSwapRejected'; throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 0)); this.admit();
      }
      this.admit();
      const id = await this.session.commitDraft(this.now());
      this.connections = await this.session.sessions();
      return id;
    } catch (error) {
      if (!rejected(error)) this.fail(error);
      else await this.session.discardDraft();
      throw error;
    } finally { discovery?.fill(0); this.busy = false; }
  }
  close(): void {
    if (this.closed) return;
    this.closed = true; clearTimeout(this.timer);
    this.session.signal.removeEventListener('abort', this.revoke);
    this.relays.close(); this.session.close();
  }
}
