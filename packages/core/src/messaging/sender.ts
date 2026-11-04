/** Name hints are untrusted until their authority resolves to the authenticated sender. */
import { resolveNip05 } from '../nostr/nip05';
import { messagingProvider, messagingRelays } from './registry';
import type { DirectMessage } from './types';

export { normalizeDmNip05 } from './nip05-hint';
import { normalizeDmNip05 } from './nip05-hint';

export async function dmSenderNameHint(dm: DirectMessage): Promise<string | undefined> {
  return normalizeDmNip05(dm.senderNip05) ??
    await messagingProvider().querySenderNip05?.({ pubkeyHex: dm.fromPubkeyHex, relays: [...messagingRelays()] });
}

/** Foreign lookups require a user action; an incoming message must not become a beacon. */
export async function verifyDmSenderName(
  pubkeyHex: string,
  hint: string,
  options: { homeDomain: string; allowForeign?: boolean; fetchImpl?: typeof fetch },
): Promise<string | undefined> {
  const name = normalizeDmNip05(hint);
  if (!name) return undefined;
  if (name.split('@')[1] !== options.homeDomain.toLowerCase() && !options.allowForeign) return undefined;
  const fetchImpl: typeof fetch = (input, init) => (options.fetchImpl ?? fetch)(input, { ...init,
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6000) });
  try {
    const result = await resolveNip05(name, { fetchImpl });
    return result.ok && result.resolution.pubkeyHex === pubkeyHex ? name : undefined;
  } catch { return undefined; }
}

/** Counterparty key for a two-party inbox, including encrypted sent copies. */
export function dmPeerKey(dm: DirectMessage, self: string): string | undefined {
  return dm.fromPubkeyHex === self ? dm.recipientPubkeyHex : dm.fromPubkeyHex;
}

export function dmReplyParent(message: DirectMessage, messages: DirectMessage[], self: string): DirectMessage | undefined {
  if (!message.replyToId) return undefined;
  const peer = dmPeerKey(message, self);
  return messages.find((candidate) => candidate.rumorId === message.replyToId && dmPeerKey(candidate, self) === peer);
}
