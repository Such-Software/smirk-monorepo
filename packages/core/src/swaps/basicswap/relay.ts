import { BASICSWAP_MAX_RELAYS } from './relay-presets';
import type { Delivery } from './session';

const MAX_EVENT = 72 * 1024;
const MAX_QUEUE_BYTES = 256 * 1024;
const SUBSCRIPTION = 'smirk-bsx-regtest';
const hexId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export interface RelayAuthority { readonly signal: AbortSignal; assertCurrent(): void }
export type RelaySocket = Pick<WebSocket, 'readyState' | 'bufferedAmount' | 'send' | 'close' | 'addEventListener'>;
export interface RelayOptions {
  enabled?: boolean;
  network: 'regtest';
  urls: readonly string[];
  /** Plaintext is restricted to literal loopback addresses for local fixtures. */
  allowLoopback?: boolean;
}
interface Endpoint {
  url: string;
  socket?: RelaySocket;
  state: 'idle' | 'connecting' | 'connected' | 'exhausted';
  attempts: number;
  retryAt: number;
  openedAt: number;
  pending: Map<string, bigint>;
}

/** Fixed configured endpoints, no offline publish queue or automatic fallback. */
export class BasicSwapRelays {
  private readonly endpoints: Endpoint[];
  private readonly events: Uint8Array[] = [];
  private readonly receipts = new Set<string>();
  private bytes = 0;
  private closed = false;
  private tokens = 32;
  private updated: number;
  private readonly revoke = (): void => this.close();

  constructor(private readonly authority: RelayAuthority, options: RelayOptions,
    private readonly socketFactory: (url: string) => RelaySocket = (url) => new WebSocket(url),
    private readonly clock: () => number = Date.now) {
    if (options.enabled !== true || options.network !== 'regtest') throw new Error('BasicSwap relays require explicit regtest admission.');
    if (!options.urls.length || options.urls.length > BASICSWAP_MAX_RELAYS) throw new Error(`Configure between one and ${BASICSWAP_MAX_RELAYS} BasicSwap relays.`);
    this.endpoints = options.urls.map((value) => {
      const url = new URL(value);
      const loopback = options.allowLoopback === true && url.protocol === 'ws:' && ['127.0.0.1', '[::1]'].includes(url.hostname);
      if ((!loopback && url.protocol !== 'wss:') || url.username || url.password || url.search || url.hash) {
        throw new Error('BasicSwap relay URLs require WSS without credentials or parameters; explicit local fixtures may use loopback WS.');
      }
      return { url: url.href, state: 'idle', attempts: 0, retryAt: 0, openedAt: 0, pending: new Map<string, bigint>() };
    });
    if (new Set(this.endpoints.map((endpoint) => endpoint.url)).size !== this.endpoints.length) throw new Error('BasicSwap relay URLs must be distinct.');
    authority.assertCurrent();
    if (authority.signal.aborted) throw new Error('BasicSwap relay authority is closed.');
    this.updated = clock();
    authority.signal.addEventListener('abort', this.revoke, { once: true });
  }
  private assertCurrent(): void {
    if (this.closed) throw new Error('BasicSwap relay transport is closed.');
    try { this.authority.assertCurrent(); } catch (error) { this.close(); throw error; }
  }
  status(): { connected: number; exhausted: number; queued: number } {
    return { connected: this.endpoints.filter((endpoint) => endpoint.state === 'connected').length,
      exhausted: this.endpoints.filter((endpoint) => endpoint.state === 'exhausted').length, queued: this.events.length };
  }
  private drop(endpoint: Endpoint, socket: RelaySocket): void {
    if (endpoint.socket !== socket) return;
    delete endpoint.socket; endpoint.pending.clear();
    endpoint.state = endpoint.attempts >= 5 ? 'exhausted' : 'idle';
    endpoint.retryAt = this.clock() + Math.min(30_000, 1_000 * 2 ** (endpoint.attempts - 1));
    try { socket.close(); } catch { /* The socket is already detached. */ }
  }
  /** Called by the scheduler; connection attempts are bounded per handle. */
  tick(): void {
    this.assertCurrent();
    const now = this.clock();
    for (const endpoint of this.endpoints) {
      for (const [id, deadline] of endpoint.pending) if (BigInt(Math.floor(now / 1000)) >= deadline) endpoint.pending.delete(id);
      if (endpoint.state === 'connecting' && now - endpoint.openedAt >= 10_000 && endpoint.socket) this.drop(endpoint, endpoint.socket);
      if (endpoint.state !== 'idle' || endpoint.retryAt > now) continue;
      this.assertCurrent();
      endpoint.attempts += 1; endpoint.openedAt = now; endpoint.state = 'connecting';
      let socket: RelaySocket;
      try { socket = this.socketFactory(endpoint.url); }
      catch { endpoint.state = endpoint.attempts >= 5 ? 'exhausted' : 'idle'; endpoint.retryAt = now + 30_000; continue; }
      endpoint.socket = socket;
      socket.addEventListener('open', () => {
        if (this.closed || endpoint.socket !== socket) return;
        try {
          const frame = JSON.stringify(['REQ', SUBSCRIPTION, { kinds: [4859], '#t': ['bsx'],
            since: Math.max(0, Math.floor(this.clock() / 1000) - 48 * 3600), limit: 64 }]);
          this.assertCurrent(); socket.send(frame); endpoint.state = 'connected';
        } catch { this.drop(endpoint, socket); }
      });
      socket.addEventListener('message', (event) => {
        if (this.closed || endpoint.socket !== socket) return;
        try { this.receive(endpoint, socket, (event as MessageEvent).data); }
        catch { this.drop(endpoint, socket); }
      });
      for (const name of ['close', 'error']) socket.addEventListener(name, () => this.drop(endpoint, socket));
    }
  }
  private receive(endpoint: Endpoint, socket: RelaySocket, raw: unknown): void {
    this.assertCurrent();
    // Bound JSON parsing and Rust work independently of relay filtering.
    if (typeof raw !== 'string' || raw.length > MAX_EVENT + 1024) return;
    const now = this.clock();
    this.tokens = Math.min(32, this.tokens + Math.max(0, now - this.updated) / 1000 * 4);
    this.updated = now;
    if (this.tokens < 1) return;
    this.tokens -= 1;
    let frame: unknown;
    try { frame = JSON.parse(raw); } catch { return; }
    if (!Array.isArray(frame)) return;
    if (frame[0] === 'OK' && frame.length === 4 && hexId(frame[1]) && typeof frame[2] === 'boolean' && typeof frame[3] === 'string') {
      if (endpoint.pending.delete(frame[1]) && frame[2] === true && this.receipts.size < 16) this.receipts.add(frame[1]);
    } else if (frame[0] === 'CLOSED' && frame[1] === SUBSCRIPTION) {
      this.drop(endpoint, socket);
    } else if (frame[0] === 'EVENT' && frame.length === 3 && frame[1] === SUBSCRIPTION) {
      const event = frame[2];
      if (!event || !hexId(event.id) || event.kind !== 4859 || typeof event.content !== 'string'
        || !Array.isArray(event.tags) || !event.tags.some((tag: unknown) => Array.isArray(tag) && tag[0] === 't' && tag[1] === 'bsx')) return;
      const bytes = new TextEncoder().encode(JSON.stringify(event));
      if (bytes.length > MAX_EVENT || this.events.length >= 32 || this.bytes + bytes.length > MAX_QUEUE_BYTES) return;
      // Unverified identifiers never enter a deduplication cache.
      this.events.push(bytes); this.bytes += bytes.length;
    }
  }
  takeEvent(): Uint8Array | undefined {
    this.assertCurrent();
    const event = this.events.shift(); if (event) this.bytes -= event.length; return event;
  }
  takeReceipt(): string | undefined {
    this.assertCurrent();
    const id = this.receipts.values().next().value; if (id) this.receipts.delete(id); return id;
  }
  /** Admission before a durable reservation; readiness is checked again at send. */
  canPublish(eventId: string): boolean {
    this.assertCurrent();
    return this.endpoints.some((endpoint) => endpoint.state === 'connected' && endpoint.socket?.readyState === 1
      && endpoint.socket.bufferedAmount <= MAX_QUEUE_BYTES
      && (endpoint.pending.has(eventId) || endpoint.pending.size < 16));
  }
  /** Exactly the reserved event is sent. There is no await between admission and send. */
  publish(delivery: Delivery): number {
    this.assertCurrent();
    if (!hexId(delivery.eventId) || delivery.bytes.length > MAX_EVENT || !/^[0-9]+$/.test(delivery.deadline)) throw new Error('Invalid BasicSwap delivery reservation.');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(delivery.bytes));
    const event = JSON.parse(text);
    if (event.id !== delivery.eventId || event.kind !== 4859) throw new Error('BasicSwap delivery differs from its reserved event.');
    const frame = '["EVENT",' + text + ']';
    let sent = 0;
    for (const endpoint of this.endpoints) {
      const socket = endpoint.socket;
      if (endpoint.state !== 'connected' || !socket || socket.readyState !== 1 || socket.bufferedAmount > MAX_QUEUE_BYTES) continue;
      if (!endpoint.pending.has(delivery.eventId) && endpoint.pending.size >= 16) continue;
      if (BigInt(Math.floor(this.clock() / 1000)) >= BigInt(delivery.deadline)) break;
      endpoint.pending.set(delivery.eventId, BigInt(delivery.deadline));
      try { this.assertCurrent(); socket.send(frame); sent += 1; }
      catch (error) { this.drop(endpoint, socket); if (this.closed) throw error; }
    }
    return sent;
  }
  close(): void {
    if (this.closed) return;
    this.closed = true; this.authority.signal.removeEventListener('abort', this.revoke);
    for (const endpoint of this.endpoints) {
      const socket = endpoint.socket; delete endpoint.socket; endpoint.pending.clear(); endpoint.state = 'exhausted';
      try { socket?.close(); } catch { /* No socket remains eligible for publication. */ }
    }
    this.events.length = 0; this.bytes = 0; this.receipts.clear();
  }
}
