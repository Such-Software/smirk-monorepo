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
    setRoutes: (origins: string[]) => invoke<string[]>(command('set_routes'), { origins }),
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
