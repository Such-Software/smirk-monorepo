/**
 * Messaging registry + init seam: parallel to chain/registry.ts + initSmirkApi.
 * `initSmirkMessaging` is called at shell startup with the relay set discovered
 * from `/capabilities` (+ the public interop relays). The provider is a swap
 * point (tests / alternate backends).
 */

import { NostrMessagingProvider } from './nostr';
import type { MessagingProvider } from './provider';

/**
 * Public interop relays that MAY be used alongside the operator's relay so DMs
 * reach non-Smirk (e.g. Goblin) users. A Smirk-only relay would black-hole
 * cross-wallet DMs, which is why they exist.
 *
 * They are NOT a default. Contacting a third party the operator did not choose
 * is a phone-home, and this list previously reached the network unconditionally:
 * `messagingRelays()` fell back to it whenever `activeRelays` was empty, so
 * `publicRelays: []` could not switch it off and any code path that ran before
 * `initSmirkMessaging` leaked the user's npub and gift-wrap traffic to
 * damus/nos.lol. A self-hoster could not prevent it. Callers must now opt in
 * explicitly by passing this (or their own list) to `initSmirkMessaging`.
 */
export const DEFAULT_PUBLIC_RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'];

/** Upper bound on a relay list we did not write (operator or recipient). */
export const MAX_FOREIGN_RELAYS = 8;

const relayKey = (url: string): string => {
  try { return new URL(url).toString().toLowerCase(); } catch { return url; }
};

/**
 * Keep the usable entries of a relay list from an untrusted document: `wss:`
 * URLs (plus `ws:` for a loopback development relay) with no credentials,
 * deduplicated and bounded. Anything else is dropped, never repaired.
 */
export function sanitizeRelayList(value: unknown, max = MAX_FOREIGN_RELAYS): string[] {
  if (!Array.isArray(value)) return [];
  const out = new Map<string, string>();
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length > 256) continue;
    let url: URL;
    try { url = new URL(entry.trim()); } catch { continue; }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'wss:' && !(url.protocol === 'ws:' && loopback)) continue;
    if (url.username || url.password || !url.hostname) continue;
    if (!out.has(relayKey(entry.trim()))) out.set(relayKey(entry.trim()), entry.trim());
    if (out.size >= max) break;
  }
  return [...out.values()];
}

let provider: MessagingProvider = new NostrMessagingProvider();
let activeRelays: string[] = [];
/** Public relays a user MAY consent to. Never contacted without that consent. */
let interopRelays: string[] = [];
/** Whether `initSmirkMessaging` has run. Distinguishes "configured to none"
 *  from "not configured yet"; both must stay silent. */
let configured = false;

export interface MessagingInit {
  /** This instance's relay URL (from capabilities.messaging.relay_url). */
  relayUrl?: string | undefined;
  /**
   * Third-party interop relays to ALSO use. Omitted or `[]` means none: the
   * wallet then talks only to the operator's relay. Pass
   * {@link DEFAULT_PUBLIC_RELAYS} to opt into cross-wallet reachability.
   */
  publicRelays?: string[] | undefined;
  /**
   * The operator's choice of public relays for reaching people outside this
   * server (capabilities `messaging.public_relays`). Unlike `publicRelays`,
   * these never join the active set: they are only candidates, and nothing
   * contacts them until the user consents (see {@link publicDmRelays}). Omitted
   * or empty, as on a backend that predates the field, the candidates are
   * {@link DEFAULT_PUBLIC_RELAYS}.
   */
  interopRelays?: unknown;
}

/** Configure the active relay set: the operator's relay plus any opted-in interop. */
export function initSmirkMessaging(config: MessagingInit): void {
  const relays = new Set<string>();
  if (config.relayUrl) relays.add(config.relayUrl);
  // No `?? DEFAULT_PUBLIC_RELAYS`: silence is the safe default, not damus.
  for (const r of config.publicRelays ?? []) relays.add(r);
  activeRelays = [...relays];
  // No home relay means messaging is off here, so there is nothing to consent
  // to. This also makes the bare "clear" call on a backend switch drop the
  // previous operator's list.
  const sanctioned = sanitizeRelayList(config.interopRelays);
  const active = new Set(activeRelays.map(relayKey));
  interopRelays = config.relayUrl
    ? (sanctioned.length ? sanctioned : DEFAULT_PUBLIC_RELAYS).filter((r) => !active.has(relayKey(r)))
    : [];
  configured = true;
}

/**
 * The messaging init for a backend's advertised `messaging` capability. Every
 * shell surface goes through this, so they cannot disagree about the relay
 * set. A backend that predates `public_relays`, or advertises no relay at all,
 * yields an init with no operator list.
 */
export function messagingInitFromCapabilities(
  messaging: { relay_url?: string | undefined; public_relays?: unknown } | null | undefined,
): MessagingInit {
  return {
    ...(messaging?.relay_url ? { relayUrl: messaging.relay_url } : {}),
    publicRelays: [],
    interopRelays: sanitizeRelayList(messaging?.public_relays),
  };
}

/**
 * The public relays the user may be asked to use for someone outside this
 * server. A CANDIDATE list: callers pass it to the network only behind an
 * explicit `allowPublicRelays` / `includePublicRelays`, which a shell sets from
 * the user's consent and never by default.
 */
export function publicDmRelays(): string[] {
  return [...interopRelays];
}

/**
 * The active relay set. Empty until configured, and empty is honoured.
 *
 * Returning a hardcoded fallback here is what made `publicRelays: []`
 * unenforceable. A caller that gets `[]` must surface "no relay configured"
 * rather than reach for someone else's.
 */
export function messagingRelays(): string[] {
  return activeRelays;
}

/** Whether a relay set has been configured at all (vs configured to none). */
export function messagingConfigured(): boolean {
  return configured;
}

/** The current messaging provider. */
export function messagingProvider(): MessagingProvider {
  return provider;
}

/** Swap the provider (tests / an alternate backend). */
export function setMessagingProvider(p: MessagingProvider): void {
  provider = p;
}
