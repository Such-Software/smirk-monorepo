import { base32 } from '@scure/base';
import { sha3_256 } from '@noble/hashes/sha3';
import { concatBytes } from '@noble/hashes/utils';

/** What the user chose: the bundled Tor, or a Tor they already run. */
export type TorChoice = { mode: 'managed' } | { mode: 'adopt'; port: number };

export type TorStatusView =
  | { state: 'off' }
  | { state: 'starting'; fraction: number; blocked: string | null }
  | { state: 'ready'; adopted: boolean }
  | { state: 'failed'; reason: string };

export interface PrivateTransportController {
  status(): Promise<TorStatusView>;
  /** Ports of a Tor the user already runs (9050 tor, 9150 Tor Browser). */
  probeLocal(): Promise<number[]>;
  /** Turns Tor on for the wallet's backend traffic and remembers the choice. */
  enable(choice: TorChoice): Promise<TorStatusView>;
  /** Retire an existing Direct session before reporting Tor ready. */
  enableAfterRestart?(choice: TorChoice): Promise<TorStatusView>;
  /** Forget the Tor choice. Desktop may require a restart before Direct is usable. */
  disable(): Promise<TorStatusView>;
  restartRequired?(): boolean;
  restartDirect?(): Promise<void>;
  /** The remembered choice, if Tor is on. */
  choice(): Promise<TorChoice | null>;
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
  if (target.username || target.password || target.origin !== canonical.origin) {
    throw new Error('private-transport: not this backend');
  }
  const apiPath = canonical.pathname.replace(/\/$/, '');
  if (!routes.onion || (target.pathname !== apiPath && !target.pathname.startsWith(apiPath + '/'))) {
    return target.toString();
  }
  const onion = new URL(routes.onion);
  if (!['http:', 'https:'].includes(onion.protocol) || !/^[a-z2-7]{56}\.onion$/.test(onion.hostname)
      || onion.username || onion.password || onion.search || onion.hash) {
    throw new Error('private-transport: invalid onion origin');
  }
  target.protocol = onion.protocol;
  target.hostname = onion.hostname;
  target.port = onion.port;
  return target.toString();
}

// Match the desktop native HTTP capability. Keep each service on its own circuit.
export const providerRoutes = [
  { origin: 'https://api.trocador.app', path: '/', isolation: 'provider-trocador' },
  { origin: 'https://gateway.liquify.com', path: '/chain/thorchain_api/thorchain/', isolation: 'provider-thorchain' },
  { origin: 'https://backend.smirk.cash', path: '/api/v1/', isolation: 'legacy-tips' },
] as const;

export function resolveProviderRoute(url: URL) {
  if (url.username || url.password) return undefined;
  return providerRoutes.find(route => route.origin === url.origin && url.pathname.startsWith(route.path));
}

/** Accept an alternate route only from the current HTTPS backend's own
 * capabilities response. Its authentication audience and API path stay fixed. */
export function advertisedOnionRoute(canonical: string, capabilities: unknown): string | undefined {
  if (!capabilities || typeof capabilities !== 'object') return;
  const { canonical_api_url: audience, onion_api_url: alias } = capabilities as Record<string, unknown>;
  const base = new URL(canonical);
  if (base.protocol !== 'https:' || base.username || base.password
      || base.search || base.hash || audience !== canonical.replace(/\/$/, '') || typeof alias !== 'string') return;
  let onion: URL;
  try { onion = new URL(alias); } catch { return; }
  const label = /^([a-z2-7]{56})\.onion$/.exec(onion.hostname)?.[1];
  if (!label || !['http:', 'https:'].includes(onion.protocol)
      || onion.username || onion.password || onion.search || onion.hash || onion.href !== alias
      || onion.pathname.replace(/\/$/, '') !== base.pathname.replace(/\/$/, '')) return;
  const bytes = base32.decode(label.toUpperCase());
  const checksum = sha3_256(concatBytes(new TextEncoder().encode('.onion checksum'), bytes.subarray(0, 32), Uint8Array.of(3)));
  if (bytes[34] !== 3 || bytes[32] !== checksum[0] || bytes[33] !== checksum[1]) return;
  return onion.href;
}
