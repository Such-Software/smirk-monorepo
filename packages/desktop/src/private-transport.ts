/**
 * Private transport, wallet side (v0.3.3 T2): the desktop wallet's backend
 * requests through Tor.
 *
 * The native half is the `private-transport` plugin (src-tauri
 * `private_transport.rs`), present only in builds with that feature, over
 * the `smirk-connector` sidecar or a Tor the user already runs.
 *
 * The URL the wallet builds stays the backend's canonical URL, and every
 * signed binding (NIP-98 `u` tags, rotation and erasure proofs) stays bound
 * to it. {@link torTransport} only changes the route: through a Tor exit to
 * the canonical https origin, or to the backend's onion when one is known.
 * It never falls back to the platform `fetch`: a request that cannot go over
 * Tor fails.
 */
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { refusedWebSocket, TorWebSocket, type TorWebSocketDeps } from './private-transport-ws';
import { setPrivateHttpRoute } from './native-http';
import { setWebSocketRoute } from './websocket-switch';

export type TorStatus =
  | { state: 'off' }
  | { state: 'starting'; fraction: number; blocked: string | null }
  | { state: 'ready'; adopted: boolean }
  | { state: 'failed'; reason: string };

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

const command = (name: string) => `plugin:private-transport|${name}`;

/** The plugin's commands. `invoke` is injectable for tests. */
export function torCommands(invoke: Invoke = tauriInvoke as Invoke) {
  return {
    status: () => invoke<TorStatus>(command('status')),
    /** Which of 9050 (tor) and 9150 (Tor Browser) answer as SOCKS5 now. */
    probeLocal: () => invoke<number[]>(command('probe_local')),
    /** Starts the bundled Tor sidecar. Only on the user's choice. */
    enableManaged: () => invoke<TorStatus>(command('enable_managed')),
    /** Uses a Tor the user already runs. Only on the user's choice. */
    adopt: (port: number) => invoke<TorStatus>(command('adopt'), { port }),
    disable: () => invoke<TorStatus>(command('disable')),
    /** The origins requests may go to: the canonical one and the onion. */
    setRoutes: (origins: string[], backendBase?: string) => invoke<string[]>(command('set_routes'), { origins, backendBase }),
  };
}

/** A backend and its routes. `onion` is the backend's own onion origin,
 *  when the operator publishes one; requests then never leave Tor. */
export interface BackendRoutes {
  /** The canonical API base, as `ApiClient` builds URLs from it. */
  canonical: string;
  /** e.g. `http://<56 chars>.onion/api/v1`. */
  onion?: string;
}

/** The URL a request travels to: the onion's origin with the canonical
 *  path, or the canonical URL itself. Anything that is not for this backend
 *  is refused; this transport carries the backend only. */
export function routeUrl(url: string, routes: BackendRoutes): string {
  const target = new URL(url);
  const canonical = new URL(routes.canonical);
  if (target.origin !== canonical.origin) {
    throw new Error('private-transport: not this backend');
  }
  if (!routes.onion) return target.toString();
  const onion = new URL(routes.onion);
  target.protocol = onion.protocol;
  target.host = onion.host;
  return target.toString();
}

function headerPairs(headers: HeadersInit | undefined): Array<[string, string]> {
  if (!headers) return [];
  if (headers instanceof Headers) return [...headers.entries()];
  if (Array.isArray(headers)) return headers.map(([name, value]) => [name, value]);
  return Object.entries(headers);
}

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(text);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function bodyBase64(body: BodyInit | null | undefined): string | undefined {
  if (body === null || body === undefined) return undefined;
  if (typeof body === 'string') return toBase64(new TextEncoder().encode(body));
  if (body instanceof Uint8Array) return toBase64(body);
  if (body instanceof ArrayBuffer) return toBase64(new Uint8Array(body));
  // FormData, streams and blobs are not used by the backend client.
  throw new Error('private-transport: unsupported request body');
}

interface NativeResponse {
  status: number;
  headers: Array<[string, string]>;
  body: string;
}

/**
 * A `BackendTransport` for `ApiClient.setTransport`: every request to the
 * backend goes through the plugin, in the `isolation` group (its own
 * circuits). Register the routes with `setRoutes` first; the plugin refuses
 * any other origin.
 */
export function torTransport(
  routes: BackendRoutes,
  isolation = 'backend',
  invoke: Invoke = tauriInvoke as Invoke,
): (url: string, init: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const signal = init.signal ?? undefined;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const request = invoke<NativeResponse>(command('fetch'), {
      request: {
        url: routeUrl(url, routes),
        method: init.method ?? 'GET',
        headers: headerPairs(init.headers),
        body: bodyBase64(init.body),
        isolation,
      },
    });
    const answer = signal
      ? await Promise.race([
          request,
          new Promise<never>((_, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
              once: true,
            });
          }),
        ])
      : await request;
    const empty = answer.status === 204 || answer.status === 304 || init.method === 'HEAD';
    return new Response(empty ? null : fromBase64(answer.body), {
      status: answer.status,
      headers: answer.headers,
    });
  };
}

// Match the desktop native HTTP capability. Keep each service on its own circuit.
const providerRoutes = [
  { origin: 'https://api.trocador.app', path: '/', isolation: 'provider-trocador' },
  { origin: 'https://gateway.liquify.com', path: '/chain/thorchain_api/thorchain/', isolation: 'provider-thorchain' },
  { origin: 'https://backend.smirk.cash', path: '/api/v1/', isolation: 'legacy-tips' },
];

function providerTransport(ready: Promise<unknown>, invoke: Invoke): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const route = providerRoutes.find(r => r.origin === url.origin && url.pathname.startsWith(r.path));
    if (!route) throw new Error('private-transport: unregistered provider route');
    await ready;
    return torTransport({ canonical: route.origin }, route.isolation, invoke)(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body ? await request.arrayBuffer() : null,
      signal: request.signal,
    });
  };
}

/** What the user chose. Mirrors the popup's `TorChoice`. */
export type TorChoice = { mode: 'managed' } | { mode: 'adopt'; port: number };

/** Where the choice is remembered (the desktop's chrome.storage shim). */
export interface ChoiceStore {
  get(): Promise<TorChoice | null>;
  set(choice: TorChoice | null): Promise<void>;
}

/** The part of `ApiClient` this needs. */
export interface TransportTarget {
  getBaseUrl(): string;
  setTransport(transport: ((url: string, init: RequestInit) => Promise<Response>) | null): void;
  subscribeBackendChanges(listener: () => void): () => void;
}

/**
 * Installs the controller the popup reads from
 * `globalThis.__smirk_private_transport__`, and turns Tor back on when the
 * user had chosen it. Call before the popup boots, so that no backend
 * request leaves before the transport is in place.
 *
 * Returns without installing anything when the native plugin is absent
 * (a desktop build without the `private-transport` feature).
 */
export async function installPrivateTransport(
  target: TransportTarget,
  store: ChoiceStore,
  invoke: Invoke = tauriInvoke as Invoke,
  socketDeps: Pick<TorWebSocketDeps, 'channel'> = {},
): Promise<'absent' | 'off' | 'on' | 'failed'> {
  const commands = torCommands(invoke);
  try {
    await commands.status();
  } catch {
    if (!(await store.get())) return 'absent';
    // A saved private route survives a missing plugin (for example after a
    // downgrade). Keep the wallet accessible so the owner can turn it off.
    target.setTransport(refuseAll);
    setPrivateHttpRoute(refuseAll);
    setWebSocketRoute((url) => refusedWebSocket(url) as unknown as WebSocket);
    let status: TorStatus = { state: 'failed', reason: 'Private transport is unavailable in this desktop build.' };
    (globalThis as { __smirk_private_transport__?: unknown }).__smirk_private_transport__ = {
      status: async () => status,
      choice: () => store.get(),
      probeLocal: async () => [],
      enable: async () => { throw new Error('Private transport is unavailable in this desktop build.'); },
      async disable() {
        await store.set(null);
        target.setTransport(null);
        setPrivateHttpRoute(null);
        setWebSocketRoute(null);
        status = { state: 'off' };
        return status;
      },
    };
    return 'failed';
  }

  let unsubscribe: (() => void) | null = null;
  // The backend's routes, and the transport, follow the selected backend.
  const route = async () => {
    const canonical = target.getBaseUrl();
    let origin: string;
    try { origin = new URL(canonical).origin; }
    catch (error) { await commands.setRoutes([]); throw error; }
    await commands.setRoutes([origin, ...providerRoutes.map(r => r.origin)], canonical);
    target.setTransport(torTransport({ canonical }, 'backend', invoke));
  };
  /** Starts Tor. Requests made meanwhile wait for it, then go over Tor;
   *  if it fails they fail. None goes out directly. */
  const start = async (choice: TorChoice, remember = false): Promise<TorStatus> => {
    const startup = (async () => {
      if (remember) await store.set(choice);
      const status =
        choice.mode === 'managed' ? await commands.enableManaged() : await commands.adopt(choice.port);
      await route();
      return status;
    })();
    setPrivateHttpRoute(providerTransport(startup, invoke));
    target.setTransport(async (url, init) => {
      await startup;
      return torTransport({ canonical: target.getBaseUrl() }, 'backend', invoke)(url, init);
    });
    // Sockets too: every new one goes through Tor, each host in its own
    // isolation group, and waits for Tor like the requests do.
    setWebSocketRoute(
      (url) =>
        new TorWebSocket(url, { ...socketDeps, invoke, ready: startup }) as unknown as WebSocket,
    );
    try {
      const status = await startup;
      unsubscribe?.();
      unsubscribe = target.subscribeBackendChanges(() => {
        // A route that cannot be registered leaves requests refused; never
        // a direct connection.
        void route().catch(() => target.setTransport(refuseAll));
      });
      return status;
    } catch (error) {
      setPrivateHttpRoute(refuseAll);
      target.setTransport(refuseAll);
      setWebSocketRoute((url) => refusedWebSocket(url) as unknown as WebSocket);
      throw error;
    }
  };

  const controller = {
    status: () => commands.status(),
    probeLocal: () => commands.probeLocal(),
    choice: () => store.get(),
    async enable(choice: TorChoice) {
      return start(choice, true);
    },
    async disable() {
      unsubscribe?.();
      unsubscribe = null;
      const status = await commands.disable();
      await store.set(null);
      setPrivateHttpRoute(null);
      target.setTransport(null);
      setWebSocketRoute(null);
      return status;
    },
  };
  (globalThis as { __smirk_private_transport__?: unknown }).__smirk_private_transport__ = controller;

  const remembered = await store.get();
  if (!remembered) return 'off';
  // The user chose Tor before: if it does not start now, requests stay
  // refused (start leaves refuseAll in place) and the wallet shows why.
  try {
    await start(remembered);
    return 'on';
  } catch {
    return 'failed';
  }
}

const refuseAll = async (): Promise<Response> => {
  throw new Error('private-transport: Tor is unavailable; the request was not sent');
};

const CHOICE_KEY = 'smirkPrivateTransport';

function validChoice(value: unknown): TorChoice | null {
  if (!value || typeof value !== 'object') return null;
  const choice = value as { mode?: unknown; port?: unknown };
  if (choice.mode === 'managed') return { mode: 'managed' };
  if (choice.mode === 'adopt' && (choice.port === 9050 || choice.port === 9150)) {
    return { mode: 'adopt', port: choice.port };
  }
  return null;
}

/** The choice in the desktop's `chrome.storage.local` shim. A stored value
 *  that does not parse counts as no choice. */
export function chromeChoiceStore(): ChoiceStore {
  const local = (globalThis as { chrome?: { storage?: { local?: chrome.storage.LocalStorageArea } } }).chrome
    ?.storage?.local;
  return {
    async get() {
      if (!local) return null;
      const stored = (await local.get(CHOICE_KEY)) as Record<string, unknown>;
      return validChoice(stored[CHOICE_KEY]);
    },
    async set(choice) {
      if (!local) throw new Error('private-transport: storage unavailable');
      if (choice) await local.set({ [CHOICE_KEY]: choice });
      else await local.remove(CHOICE_KEY);
    },
  };
}
