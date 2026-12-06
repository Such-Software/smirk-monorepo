import { BASICSWAP_MAX_RELAYS } from '@smirk/core';
/** Bounded foreground relay I/O. The original wallet owner supplies authorization. */
import { verifyEvent } from 'nostr-tools';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

export interface NativeMakerRelayScope {
  readonly signal: AbortSignal;
  readonly historyStart: number;
  assertCurrent(): void;
  trackTerminal(terminal: Promise<void>): void;
}
export interface NativeMakerRelayMessage {
  readonly wire: Uint8Array;
  readonly frameDigest32: string;
  readonly eventId: string;
  readonly relay: string;
}
export interface NativeMakerRelayDelivery {
  readonly eventId: string;
  readonly outcome: 'submitted' | 'unknown';
  readonly relayAcknowledgements: number;
}
export interface NativeMakerRelayListener {
  readonly done: Promise<'elapsed' | 'closed' | 'unknown' | 'limit'>;
  close(): Promise<void>;
}
const MAX_EVENT = 72 * 1024;
const MAX_BYTES_PER_RELAY = 4 * 1024 * 1024;
const MAX_MESSAGES_PER_RELAY = 128;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const wallNow = Date.now.bind(Date);
const hash = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
/** Real peers answer in minutes, not seconds. Protocol listens use the long window; offer scans use a shorter window. */
export const NATIVE_PEER_LISTEN_SECONDS = 300;
export const NATIVE_PEER_LISTEN_MAX_SECONDS = 900;
export function makerOfferListenUntil(expiresAt: number | undefined, now: number): number {
  if (expiresAt === undefined || !Number.isSafeInteger(expiresAt) || !Number.isSafeInteger(now) || expiresAt <= now)
    throw new NativeMakerRelayRefusal('bounds');
  return Math.min(expiresAt, now + NATIVE_PEER_LISTEN_MAX_SECONDS);
}
export class NativeMakerRelayRefusal extends Error {
  constructor(readonly cause: 'selection' | 'scope' | 'event' | 'busy' | 'closed' | 'bounds') {
    super(`Native swap relay refused: ${cause}.`);
  }
}
function refuse(cause: ConstructorParameters<typeof NativeMakerRelayRefusal>[0]): never {
  throw new NativeMakerRelayRefusal(cause);
}
export function nativeMakerRelaySelection(input: readonly string[]): readonly string[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > BASICSWAP_MAX_RELAYS) return refuse('selection');
  const urls = Array.from(input, value => {
    if (typeof value !== 'string' || value.length > 2048 || value.includes('?') || value.includes('#')) return refuse('selection');
    let url: URL; try { url = new URL(value); } catch { return refuse('selection'); }
    if (url.username || url.password || url.search || url.hash
      || !(url.protocol === 'wss:' || url.protocol === 'ws:' && ['127.0.0.1', '[::1]'].includes(url.hostname))) return refuse('selection');
    return url.href;
  });
  if (new Set(urls).size !== urls.length) return refuse('selection');
  return Object.freeze(urls);
}
interface PublicEvent {
  id: string; pubkey: string; created_at: number; kind: number;
  tags: string[][]; content: string; sig: string;
}
function parseEvent(bytes: Uint8Array): { text: string; event: PublicEvent; expiration: bigint } {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > MAX_EVENT) return refuse('event');
  let text: string, value: unknown;
  try { text = decoder.decode(bytes); value = JSON.parse(text); } catch { return refuse('event'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return refuse('event');
  const event = value as PublicEvent;
  const keys = ['id', 'pubkey', 'created_at', 'kind', 'tags', 'content', 'sig'];
  if (Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))
    || !hash(event.id) || !hash(event.pubkey) || event.kind !== 4859
    || !Number.isSafeInteger(event.created_at) || event.created_at < 0
    || typeof event.content !== 'string' || typeof event.sig !== 'string' || !/^[0-9a-f]{128}$/.test(event.sig)
    || !Array.isArray(event.tags) || event.tags.length > 16
    || event.tags.some(tag => !Array.isArray(tag) || tag.length === 0 || tag.length > 4
      || tag.some(part => typeof part !== 'string' || part.length > 512))) return refuse('event');
  const labels = event.tags.filter(tag => tag[0] === 't');
  const expirations = event.tags.filter(tag => tag[0] === 'expiration');
  if (labels.length !== 1 || labels[0]!.length !== 2 || labels[0]![1] !== 'bsx'
    || expirations.length !== 1 || expirations[0]!.length !== 2
    || !/^[1-9][0-9]{0,19}$/.test(expirations[0]![1]!)) return refuse('event');
  const expiration = BigInt(expirations[0]![1]!);
  if (expiration > 0xffff_ffff_ffff_ffffn || !verifyEvent(event)) return refuse('event');
  return { text, event, expiration };
}
interface OwnedSocket { socket: WebSocket; terminal: Promise<void>; close(): void }
/** Construction performs no network request. Listen and publish require separate owner admission. */
export class NativeMakerRelay {
  readonly #scope: NativeMakerRelayScope;
  readonly #relays: readonly string[];
  readonly #historyStart: number;
  readonly #controller = new AbortController();
  readonly #sockets = new Set<OwnedSocket>();
  readonly #operations = new Set<Promise<unknown>>();
  #lastWall = -1;
  #publishing = false;
  #listening = false;
  #closing: Promise<void> | undefined;
  readonly #abort = () => { void this.close(); };
  constructor(scope: NativeMakerRelayScope, relays: readonly string[]) {
    if (!Number.isSafeInteger(scope.historyStart) || scope.historyStart < 0) throw new NativeMakerRelayRefusal('bounds');
    this.#scope = scope;
    this.#historyStart = scope.historyStart;
    this.#relays = nativeMakerRelaySelection(relays);
    scope.signal.addEventListener('abort', this.#abort, { once: true });
    if (scope.signal.aborted) this.#abort();
  }
  #check(): number {
    if (this.#controller.signal.aborted || this.#scope.signal.aborted) return refuse('closed');
    this.#scope.assertCurrent();
    if (this.#controller.signal.aborted || this.#scope.signal.aborted) return refuse('closed');
    const now = wallNow();
    if (!Number.isSafeInteger(now) || now < 0 || now < this.#lastWall) return refuse('scope');
    this.#lastWall = now;
    return now;
  }
  #live(expiration: bigint): void {
    if (BigInt(Math.floor(this.#check() / 1000)) >= expiration) return refuse('event');
  }
  #socket(url: string): OwnedSocket {
    this.#check();
    const socket = new WebSocket(url);
    let finish!: () => void;
    const terminal = new Promise<void>(resolve => { finish = resolve; });
    const owned: OwnedSocket = { socket, terminal, close: () => {
      if (socket.readyState !== WebSocket.CLOSED && socket.readyState !== WebSocket.CLOSING) {
        try { socket.close(); } catch { /* Terminal ownership continues until actual close. */ }
      }
      if (socket.readyState === WebSocket.CLOSED) finish();
    } };
    const closed = () => { this.#sockets.delete(owned); finish(); };
    socket.addEventListener('close', closed, { once: true });
    this.#sockets.add(owned);
    return owned;
  }
  #track<T>(operation: Promise<T>): Promise<T> {
    this.#operations.add(operation);
    void operation.finally(() => this.#operations.delete(operation)).catch(() => {});
    return operation;
  }
  async publish(wire: Uint8Array): Promise<NativeMakerRelayDelivery> {
    if (this.#publishing) return refuse('busy');
    this.#check();
    if (!(wire instanceof Uint8Array) || wire.length === 0 || wire.length > MAX_EVENT) return refuse('event');
    const parsed = parseEvent(new Uint8Array(wire));
    this.#live(parsed.expiration);
    this.#publishing = true;
    const terminals: Promise<void>[] = [];
    return this.#track(Promise.resolve().then(async () => {
      try {
        const responses = await Promise.all(this.#relays.map(url => this.#publishOne(url, parsed, terminals)));
        const relayAcknowledgements = responses.filter(Boolean).length;
        return Object.freeze({ eventId: parsed.event.id, outcome: relayAcknowledgements ? 'submitted' : 'unknown', relayAcknowledgements } as const);
      } finally { void Promise.all(terminals).then(() => { this.#publishing = false; }); }
    }));
  }
  #publishOne(url: string, parsed: ReturnType<typeof parseEvent>, terminals: Promise<void>[]): Promise<boolean> {
    return new Promise(resolve => {
      let owned: OwnedSocket | undefined, done = false;
      const finish = (acknowledged: boolean) => {
        if (done) return; done = true; clearTimeout(timer);
        this.#controller.signal.removeEventListener('abort', canceled);
        owned?.close(); resolve(acknowledged);
      };
      const canceled = () => finish(false);
      const timer = setTimeout(() => finish(false), 20000);
      this.#controller.signal.addEventListener('abort', canceled, { once: true });
      try {
        this.#live(parsed.expiration); owned = this.#socket(url);
        terminals.push(owned.terminal); this.#scope.trackTerminal(owned.terminal);
        const socket = owned.socket;
        socket.addEventListener('open', () => {
          if (done) { owned?.close(); return; }
          try { this.#live(parsed.expiration); socket.send('["EVENT",' + parsed.text + ']'); }
          catch { finish(false); }
        }, { once: true });
        socket.addEventListener('message', event => {
          if (done || typeof event.data !== 'string' || event.data.length > 4096) return;
          try {
            this.#check(); const response: unknown = JSON.parse(event.data);
            if (Array.isArray(response) && response.length === 4 && response[0] === 'OK' && response[1] === parsed.event.id
              && typeof response[2] === 'boolean' && typeof response[3] === 'string') finish(response[2]);
          } catch { finish(false); }
        });
        socket.addEventListener('close', () => finish(false), { once: true });
        socket.addEventListener('error', () => finish(false), { once: true });
        if (this.#controller.signal.aborted) finish(false);
      } catch { finish(false); }
    });
  }
  listen(onMessage: (message: NativeMakerRelayMessage) => void, seconds = 30, author?: string, onSubscriptions?: (count: number) => void, until?: number): NativeMakerRelayListener {
    if (this.#listening) return refuse('busy');
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > NATIVE_PEER_LISTEN_MAX_SECONDS || author !== undefined && !hash(author)) return refuse('bounds');
    const now = this.#check();
    const duration = until === undefined ? seconds * 1000 : Math.min(seconds * 1000, until * 1000 - now);
    if (until !== undefined && (!Number.isSafeInteger(until) || duration <= 0)) return refuse('bounds');
    let subscription: string;
    try { subscription = 'smirk-native-' + globalThis.crypto.randomUUID(); } catch { return refuse('scope'); }
    this.#listening = true;
    const sockets: OwnedSocket[] = [];
    let resolve!: (outcome: 'elapsed' | 'closed' | 'unknown' | 'limit') => void;
    const done = new Promise<'elapsed' | 'closed' | 'unknown' | 'limit'>(yes => { resolve = yes; });
    const subscribed = new Set<WebSocket>();
    const report = () => { try { onSubscriptions?.(subscribed.size); } catch { /* UI health reporting is optional. */ } };
    const confirm = (socket: WebSocket) => {
      if (!subscribed.has(socket)) { subscribed.add(socket); report(); }
    };
    const historyComplete = new Set<WebSocket>();
    let stopped = false, retired = 0, limited = false;
    const finish = (outcome: 'elapsed' | 'closed' | 'unknown' | 'limit') => {
      if (stopped) return; stopped = true; clearTimeout(timer);
      if (subscribed.size) { subscribed.clear(); report(); }
      this.#controller.signal.removeEventListener('abort', canceled);
      sockets.forEach(owned => owned.close());
      void Promise.all(sockets.map(owned => owned.terminal)).then(() => { this.#listening = false; });
      resolve(outcome);
    };
    const canceled = () => finish('closed');
    const timer = setTimeout(() => {
      // A signed protocol deadline still expires even if the relay never replies.
      if (until !== undefined || historyComplete.size === this.#relays.length) finish('elapsed');
      else finish(limited ? 'limit' : 'unknown');
    }, duration);
    this.#controller.signal.addEventListener('abort', canceled, { once: true });
    this.#track(done);
    try {
      if (this.#historyStart > Math.floor(this.#check() / 1000)) return refuse('scope');
      const since = this.#historyStart;
      for (const url of this.#relays) {
        if (stopped) break;
        const owned = this.#socket(url); sockets.push(owned);
        this.#scope.trackTerminal(owned.terminal);
        const socket = owned.socket;
        // Each selected relay has its own history page, control frames and budget.
        let refused = false, messages = 0, bytes = 0;
        const retire = (overLimit = false) => {
          if (stopped || refused) return;
          refused = true;
          limited ||= overLimit;
          if (subscribed.delete(socket)) report();
          historyComplete.delete(socket);
          retired++;
          owned.close();
          if (retired === this.#relays.length) finish(limited ? 'limit' : 'unknown');
        };
        socket.addEventListener('open', () => {
          if (stopped || refused) { owned.close(); return; }
          try {
            const openedAt = this.#check();
            if (until !== undefined && openedAt >= until * 1000) { finish('elapsed'); return; }
          } catch { finish('unknown'); return; }
          try { socket.send(JSON.stringify(['REQ', subscription, { kinds: [4859], '#t': ['bsx'], since, limit: 32, ...(author ? { authors: [author] } : {}) }])); }
          catch { retire(); }
        }, { once: true });
        socket.addEventListener('message', event => {
          if (stopped || refused) return;
          messages++;
          if (typeof event.data !== 'string' || event.data.length > MAX_EVENT + 512 || messages > MAX_MESSAGES_PER_RELAY) { retire(true); return; }
          bytes += encoder.encode(event.data).length;
          if (bytes > MAX_BYTES_PER_RELAY) { retire(true); return; }
          try {
            const receivedAt = this.#check();
            if (until !== undefined && receivedAt >= until * 1000) { finish('elapsed'); return; }
            let frame: unknown;
            try { frame = JSON.parse(event.data); } catch { retire(); return; }
            if (!Array.isArray(frame) || frame[1] !== subscription) return;
            if (frame.length === 2 && frame[0] === 'EOSE') { historyComplete.add(socket); confirm(socket); return; }
            if (frame.length === 3 && frame[0] === 'CLOSED') {
              retire(); return;
            }
            if (frame.length !== 3 || frame[0] !== 'EVENT') return;
            const wire = encoder.encode(JSON.stringify(frame[2]));
            const parsed = parseEvent(wire); this.#live(parsed.expiration);
            if (author !== undefined && parsed.event.pubkey !== author) return;
            confirm(socket);
            // Recipient, protocol phase and split authentication belong to the
            // same native owner. Do not deduplicate unauthenticated payloads here.
            onMessage(Object.freeze({ wire, frameDigest32: bytesToHex(sha256(wire)), eventId: parsed.event.id, relay: url }));
          } catch (error) {
            if (!(error instanceof NativeMakerRelayRefusal) || error.cause !== 'event') finish('unknown');
          }
        });
        socket.addEventListener('close', () => retire(), { once: true });
        socket.addEventListener('error', () => retire(), { once: true });
      }
      if (this.#controller.signal.aborted) finish('closed');
    } catch { finish('unknown'); }
    return Object.freeze({ done, close: async () => { finish('closed'); await Promise.all(sockets.map(owned => owned.terminal)); } });
  }
  /** History can arrive from every relay before the native inspector finishes loading. */
  listenForOffers(inspect: (message: NativeMakerRelayMessage) => Promise<void>, seconds: number): NativeMakerRelayListener {
    const seen = new Set<string>();
    let pending = Promise.resolve(), canceled = false, inspectionFailed = false;
    const listener = this.listen(message => {
      // The listener already bounds messages and bytes per relay. Only queue each signed event once.
      if (seen.has(message.eventId)) return;
      seen.add(message.eventId);
      pending = pending.then(async () => {
        if (!canceled && !this.#controller.signal.aborted) await inspect(message);
      }).catch(() => { inspectionFailed = true; });
    }, seconds);
    const done = this.#track(listener.done.then(async outcome => {
      await pending;
      return inspectionFailed && outcome === 'elapsed' ? 'unknown' : outcome;
    }));
    return { done, close: async () => { canceled = true; await listener.close(); await done; } };
  }
  close(): Promise<void> {
    if (this.#closing) return this.#closing;
    let resolve!: () => void, reject!: (error: unknown) => void;
    this.#closing = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    this.#controller.abort();
    this.#scope.signal.removeEventListener('abort', this.#abort);
    const sockets = [...this.#sockets]; sockets.forEach(owned => owned.close());
    void Promise.all([...sockets.map(owned => owned.terminal), ...this.#operations]).then(() => resolve(), reject);
    return this.#closing;
  }
}
