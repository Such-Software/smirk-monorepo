/**
 * A WebSocket over the private-transport plugin (v0.3.3 T2): the browser
 * WebSocket API, with the connection made natively through Tor
 * (`private_transport_ws.rs`). Used for every socket the wallet window opens
 * while Tor is on (see `websocket-switch.ts`).
 */
import { Channel as TauriChannel, invoke as tauriInvoke } from '@tauri-apps/api/core';

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

/** The part of Tauri's `Channel` this uses. */
export interface EventChannel<T> {
  onmessage: (message: T) => void;
}

type WsEvent =
  | { type: 'open' }
  | { type: 'text'; data: string }
  | { type: 'binary'; data: string }
  | { type: 'close'; code: number; reason: string }
  | { type: 'error'; message: string };

const command = (name: string) => `plugin:private-transport|${name}`;

/** One isolation group per host: sockets to different relays never share
 *  a circuit, so an exit cannot tie them together. */
export function isolationFor(url: string): string {
  let host = 'unknown';
  try {
    host = new URL(url).host;
  } catch {
    /* Refused by the plugin anyway. */
  }
  return `ws-${host.replace(/[^A-Za-z0-9-]/g, '-')}`.slice(0, 64);
}

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(text);
}

function fromBase64(text: string): ArrayBuffer {
  const binary = atob(text);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return buffer;
}

function closeEvent(code: number, reason: string): Event {
  const Close = (globalThis as { CloseEvent?: typeof CloseEvent }).CloseEvent;
  if (Close) return new Close('close', { code, reason, wasClean: code === 1000 || code === 1001 });
  return Object.assign(new Event('close'), { code, reason, wasClean: code === 1000 || code === 1001 });
}

export interface TorWebSocketDeps {
  invoke?: Invoke;
  channel?: () => EventChannel<WsEvent>;
  /** Resolves once Tor can carry the socket; rejects if it cannot. */
  ready?: Promise<unknown>;
}

export class TorWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readonly url: string;
  readonly protocol = '';
  readonly extensions = '';
  readonly bufferedAmount = 0;
  binaryType: BinaryType = 'blob';
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;

  private readonly invoke: Invoke;
  private readonly id: Promise<number | null>;

  constructor(url: string, isolation = isolationFor(url), deps: TorWebSocketDeps = {}) {
    super();
    this.url = url;
    const invoke = deps.invoke ?? (tauriInvoke as Invoke);
    this.invoke = invoke;
    const channel = deps.channel ? deps.channel() : (new TauriChannel<WsEvent>() as unknown as EventChannel<WsEvent>);
    channel.onmessage = (event) => this.receive(event);
    this.id = (async () => {
      await deps.ready;
      return invoke<number>(command('ws_open'), { url, isolation, events: channel });
    })().catch(() => {
      this.fail();
      return null;
    });
  }

  private emit(type: string, event: Event): void {
    const handler = (this as unknown as Record<string, ((event: Event) => void) | null>)[`on${type}`];
    handler?.call(this, event);
    this.dispatchEvent(event);
  }

  private fail(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('error', new Event('error'));
    this.emit('close', closeEvent(1006, ''));
  }

  private receive(event: WsEvent): void {
    switch (event.type) {
      case 'open':
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.emit('open', new Event('open'));
        return;
      case 'text':
        if (this.readyState !== 1) return;
        this.emit('message', new MessageEvent('message', { data: event.data }));
        return;
      case 'binary': {
        if (this.readyState !== 1) return;
        const buffer = fromBase64(event.data);
        const data = this.binaryType === 'arraybuffer' ? buffer : new Blob([buffer]);
        this.emit('message', new MessageEvent('message', { data }));
        return;
      }
      case 'error':
        this.emit('error', new Event('error'));
        return;
      case 'close':
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.emit('close', closeEvent(event.code, event.reason));
        return;
    }
  }

  send(data: string | ArrayBufferLike | ArrayBufferView | Blob): void {
    if (this.readyState === 0) throw new DOMException('The socket is still connecting', 'InvalidStateError');
    if (this.readyState !== 1) return;
    const message = (async () => {
      if (typeof data === 'string') return { text: data };
      if (data instanceof Blob) return { binary: toBase64(new Uint8Array(await data.arrayBuffer())) };
      if (ArrayBuffer.isView(data)) return { binary: toBase64(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)) };
      return { binary: toBase64(new Uint8Array(data as ArrayBuffer)) };
    })();
    void Promise.all([this.id, message]).then(([id, body]) => {
      if (id === null) return;
      return this.invoke(command('ws_send'), { message: { id, ...body } });
    }).catch(() => this.fail());
  }

  close(code?: number, reason?: string): void {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    void this.id.then((id) => {
      if (id === null) return;
      return this.invoke(command('ws_close'), { id, code: code ?? 1000, reason: reason ?? '' });
    }).catch(() => this.fail());
  }
}

/** A socket that cannot be carried: it fails at once, so its owner sees an
 *  error and never a direct connection. */
export function refusedWebSocket(url: string): TorWebSocket {
  return new TorWebSocket(url, isolationFor(url), {
    ready: Promise.reject(new Error('private-transport: Tor is unavailable')),
    invoke: async () => {
      throw new Error('unreachable');
    },
    channel: () => ({ onmessage: () => {} }),
  });
}
