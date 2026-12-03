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
import { setWalletFetchRoute } from './wallet-fetch';
import type { DesktopEgress } from './private-egress';

import { advertisedOnionRoute, providerRoutes, resolveProviderRoute, routeUrl, type BackendRoutes, type PrivateTransportController,
  type TorChoice, type TorStatusView as TorStatus } from '@smirk/core';
export { routeUrl } from '@smirk/core';
export type { BackendRoutes, TorChoice, TorStatusView as TorStatus } from '@smirk/core';

import type { LinkedTorSession } from './linked-tor-policy';
import { readLinkedTor, type LinkedTorRead } from './linked-tor-reads';

// Present only while the desktop has installed a native Tor route.
let linkedRead: ((action: LinkedTorRead, signal: AbortSignal) => Promise<string>) | undefined;
let captureSession: (() => LinkedTorSession) | undefined;
export const captureLinkedTorSession = () => captureSession?.();
export async function linkedTorRead(action: LinkedTorRead, signal: AbortSignal): Promise<string> {
  if (!linkedRead) throw Error('Enable Tor in Desktop Connections.');
  return linkedRead(action, signal);
}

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
    setRoutes: (origins: string[], backendBase?: string, backendOnion?: string) => invoke<string[]>(command('set_routes'), { origins, backendBase, backendOnion }),
  };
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

function providerTransport(ready: Promise<unknown>, invoke: Invoke): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const route = resolveProviderRoute(url);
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
  egress?: DesktopEgress,
  onResumeTor?: (choice: TorChoice) => void,
): Promise<'absent' | 'off' | 'on' | 'failed'> {
  const commands = torCommands(invoke);
  linkedRead = undefined;
  captureSession = undefined;
  const closeRoutes = () => {
    linkedRead = undefined;
    captureSession = undefined;
    target.setTransport(refuseAll);
    setPrivateHttpRoute(refuseAll);
    setWalletFetchRoute(refuseAll);
    setWebSocketRoute((url) => refusedWebSocket(url) as unknown as WebSocket);
  };
  const disableRoutes = () => {
    if (egress?.restartRequired()) {
      closeRoutes();
      return;
    }
    target.setTransport(null);
    setPrivateHttpRoute(null);
    setWalletFetchRoute(null);
    setWebSocketRoute(null);
  };
  const restart = egress ? {
    restartRequired: egress.restartRequired,
    restartDirect: egress.restartDirect,
  } : {};
  let remembered: TorChoice | null = null;
  let startupFailure: string | undefined;
  try {
    remembered = await store.get();
  } catch {
    startupFailure = 'The saved Tor choice could not be read.';
  }
  let pluginAvailable = true;
  try {
    await commands.status();
  } catch {
    pluginAvailable = false;
    if (!startupFailure && !remembered) return 'absent';
    startupFailure ??= 'Private transport is unavailable in this desktop build.';
  }
  if (startupFailure) {
    // Keep the routes closed until a valid settings write explicitly turns
    // Tor off. A failed read does not authorize a direct connection.
    closeRoutes();
    try { await egress?.enter(); } catch { /* Keep all routes closed while the user recovers. */ }
    const startupError = startupFailure;
    let status: TorStatus = { state: 'failed', reason: startupError };
    (globalThis as { __smirk_private_transport__?: PrivateTransportController }).__smirk_private_transport__ = {
      ...restart,
      status: async () => status,
      choice: () => store.get(),
      async probeLocal() {
        if (!pluginAvailable) throw Error(startupError);
        return commands.probeLocal();
      },
      enable: async () => { throw new Error(startupError); },
      async disable() {
        if (pluginAvailable) await commands.disable();
        await store.set(null);
        disableRoutes();
        status = { state: 'off' };
        return status;
      },
    };
    return 'failed';
  }

  let unsubscribe: (() => void) | null = null;
  // Serialize native allowlist changes. A wallet can switch backends again
  // while set_routes is in flight, including back to the original origin.
  let backendFetch: (url: string, init: RequestInit) => Promise<Response> = refuseAll;
  let routeGeneration = 0;
  let registered: Promise<unknown> = Promise.resolve();
  const route = () => {
    const generation = ++routeGeneration;
    const canonical = target.getBaseUrl();
    const routes: BackendRoutes = { canonical };
    let origins: string[];
    const transport = torTransport(routes, 'backend', invoke);
    const ready = registered.catch(() => {}).then(async () => {
      if (generation !== routeGeneration) return;
      try { origins = [new URL(canonical).origin, ...providerRoutes.map(r => r.origin)]; }
      catch (error) { await commands.setRoutes([]); throw error; }
      await commands.setRoutes(origins, canonical);
    });
    registered = ready;
    backendFetch = async (url, init) => {
      await ready;
      if (generation !== routeGeneration || canonical !== target.getBaseUrl()) {
        throw new Error('private-transport: backend changed');
      }
      const response = await transport(url, init);
      if (!routes.onion && url === canonical.replace(/\/$/, '') + '/capabilities'
          && (init.method ?? 'GET') === 'GET' && response.status === 200) {
        const data: unknown = await response.clone().json().catch(() => null);
        const onion = advertisedOnionRoute(canonical, data);
        if (onion && generation === routeGeneration) {
          const updated = registered.then(async () => {
            if (generation !== routeGeneration || routes.onion) return;
            await commands.setRoutes([...origins, new URL(onion).origin], canonical, onion);
            if (generation === routeGeneration) routes.onion = onion;
          });
          registered = updated;
          await updated;
        }
      }
      return response;
    };
    target.setTransport(backendFetch);
    return ready;
  };
  /** Starts Tor. Requests made meanwhile wait for it, then go over Tor;
   *  if it fails they fail. None goes out directly. */
  const start = async (choice: TorChoice, remember = false): Promise<TorStatus> => {
    linkedRead = undefined;
    captureSession = undefined;
    const startup = (async () => {
      if (remember) await store.set(choice);
      await egress?.enter();
      const status =
        choice.mode === 'managed' ? await commands.enableManaged() : await commands.adopt(choice.port);
      unsubscribe?.();
      unsubscribe = target.subscribeBackendChanges(() => {
        // Consumers of backendFetch observe the same registration failure.
        void route().catch(() => {});
      });
      await route();
      return status;
    })();
    const providerFetch = providerTransport(startup, invoke);
    setPrivateHttpRoute(providerFetch);
    setWalletFetchRoute(async (input, init) => {
      const request = new Request(input, init);
      const canonical = target.getBaseUrl();
      if (new URL(request.url).origin !== new URL(canonical).origin) return providerFetch(request);
      await startup;
      if (canonical !== target.getBaseUrl()) throw new Error('private-transport: backend changed');
      return backendFetch(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body ? await request.arrayBuffer() : null,
        signal: request.signal,
      });
    });
    target.setTransport(async (url, init) => {
      await startup;
      return backendFetch(url, init);
    });
    // Sockets too: every new one goes through Tor, each host in its own
    // isolation group, and waits for Tor like the requests do.
    setWebSocketRoute(
      (url) =>
        new TorWebSocket(url, { ...socketDeps, invoke, ready: startup }) as unknown as WebSocket,
    );
    try {
      const result = await startup;
      const capture = (): LinkedTorSession => {
        const generation = routeGeneration;
        const canonical = target.getBaseUrl();
        const assertCurrent = () => {
          if (capture !== captureSession || generation !== routeGeneration || canonical !== target.getBaseUrl()) throw Error('Wallet route changed.');
        };
        return {assertCurrent, async ready() {
          assertCurrent();
          if ((await commands.status()).state !== 'ready') throw Error('Desktop Tor is unavailable.');
          assertCurrent();
        }};
      };
      captureSession = capture;
      linkedRead = async (action, signal) => {
        const route = capture();
        const canonical = target.getBaseUrl();
        const current = () => { signal.throwIfAborted(); route.assertCurrent(); };
        await route.ready();
        current();
        const answer = await readLinkedTor(action, {
          get: (path, signal) => {
            current();
            return backendFetch(canonical.replace(/\/$/, '') + path, {method:'GET', signal});
          },
          open: relay => {
            current();
            return new TorWebSocket(relay, { ...socketDeps, invoke }) as unknown as WebSocket;
          },
        }, signal);
        current();
        return answer;
      };
      return result;
    } catch (error) {
      unsubscribe?.();
      unsubscribe = null;
      backendFetch = refuseAll;
      closeRoutes();
      throw error;
    }
  };

  const controller: PrivateTransportController = {
    ...restart,
    status: () => commands.status(),
    probeLocal: () => commands.probeLocal(),
    choice: () => store.get(),
    ...(egress?.restartPrivate ? {
      async enableAfterRestart(choice: TorChoice) {
        await store.set(choice);
        closeRoutes();
        await egress.enter();
        await egress.restartPrivate?.();
        return { state: 'starting', fraction: 0, blocked: 'Restarting Smirk' } as const;
      },
    } : {}),
    async enable(choice: TorChoice) {
      return start(choice, true);
    },
    async disable() {
      unsubscribe?.();
      unsubscribe = null;
      ++routeGeneration;
      linkedRead = undefined;
      captureSession = undefined;
      const status = await commands.disable();
      await store.set(null);
      disableRoutes();
      return status;
    },
  };
  (globalThis as { __smirk_private_transport__?: unknown }).__smirk_private_transport__ = controller;

  if (!remembered) return 'off';
  // The user chose Tor before: if it does not start now, requests stay
  // refused (start leaves refuseAll in place) and the wallet shows why.
  try {
    onResumeTor?.(remembered);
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

/** Read the saved choice without treating malformed data as an opt-out. */
export function chromeChoiceStore(): ChoiceStore {
  const local = (globalThis as { chrome?: { storage?: { local?: chrome.storage.LocalStorageArea } } }).chrome
    ?.storage?.local;
  return {
    async get() {
      if (!local) throw new Error('private-transport: storage unavailable');
      const stored = (await local.get(CHOICE_KEY)) as Record<string, unknown>;
      if (!Object.hasOwn(stored, CHOICE_KEY)) return null;
      const choice = validChoice(stored[CHOICE_KEY]);
      if (!choice) throw new Error('private-transport: saved choice is invalid');
      return choice;
    },
    async set(choice) {
      if (!local) throw new Error('private-transport: storage unavailable');
      if (choice) await local.set({ [CHOICE_KEY]: choice });
      else await local.remove(CHOICE_KEY);
    },
  };
}
