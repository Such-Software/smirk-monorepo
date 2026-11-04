/**
 * High-level DM flow: thin convenience over the active provider + relay set, so
 * shells call `sendDm` / `subscribeDms` without threading relays through.
 */

import { decodeNpub, resolveNip05, type NostrIdentity } from '../nostr';
import { messagingProvider, messagingRelays } from './registry';
import { wrapToDirectMessage } from './nostr';
import type { MessagingProvider } from './provider';
import type { DirectMessage, DmSubscription, GiftWrapEvent } from './types';
import { DmChatLimiter, DmSendAttempt, assertOutgoingChatText, boundedDmCiphertext } from './chat-policy';
import { MAX_WRAP_POW_BITS } from '../nostr/pow-wrap';

const chatLimiters = new WeakMap<MessagingProvider, DmChatLimiter>();
function chatLimiter(): DmChatLimiter {
  const provider = messagingProvider();
  let limiter = chatLimiters.get(provider);
  if (!limiter) { limiter = new DmChatLimiter(); chatLimiters.set(provider, limiter); }
  return limiter;
}
/** Local-only status, no discovery, wallet access or relay calls. */
export function dmChatStatus(identityPubkey: string) { return chatLimiter().status(identityPubkey); }

const dedup = (a: string[]): string[] => [...new Set(a.filter(Boolean))];

/** Accept an npub (bech32) or a raw x-only hex; return x-only hex. */
export function recipientToHex(recipient: string): string {
  const r = recipient.trim();
  if (r.startsWith('npub1')) {
    return Array.from(decodeNpub(r))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  if (/^[0-9a-fA-F]{64}$/.test(r)) return r.toLowerCase();
  throw new Error('recipient must be an npub or 64-char hex pubkey');
}

/**
 * Resolve a recipient (npub, hex, or `name@domain`) to their x-only pubkey + the
 * relays to DELIVER to: their NIP-17 DM inbox (kind 10050), falling back to their
 * NIP-05 relay hints, then explicitly configured relays. This is what makes DMs
 * reach non-Smirk (e.g. Goblin) users: you must publish where they read.
 */
export async function resolveDmRelays(
  recipient: string,
): Promise<{ pubkeyHex: string; relays: string[]; inboxFound: boolean }> {
  let pubkeyHex: string;
  let hintRelays: string[] = [];
  if (recipient.includes('@')) {
    const r = await resolveNip05(recipient);
    if (!r.ok) throw new Error(`could not resolve ${recipient}: ${r.error}`);
    pubkeyHex = r.resolution.pubkeyHex;
    hintRelays = r.resolution.relays ?? [];
  } else {
    pubkeyHex = recipientToHex(recipient);
  }
  // Look for their kind-10050 across their hint relays + whatever we are
  // configured to use. `DEFAULT_PUBLIC_RELAYS` is deliberately NOT appended:
  // unconditionally querying damus/nos.lol leaked who the user is looking up,
  // on an instance whose operator may run no third-party relays at all. The
  // recipient's own NIP-05 hints already carry cross-wallet reachability.
  const lookupRelays = dedup([...hintRelays, ...messagingRelays()]);
  let inbox: string[] = [];
  try {
    inbox = await messagingProvider().queryDmRelayList({ pubkeyHex, relays: lookupRelays });
  } catch {
    /* no kind-10050 / unreachable: fall back to the NIP-05 hints */
  }
  // Same reasoning for the fallback: if we resolved nothing, say so. Silently
  // substituting third-party relays sends the gift-wrap somewhere the operator
  // never sanctioned, and the caller cannot tell that it happened.
  const relays = dedup(inbox.length ? inbox : hintRelays.length ? hintRelays : messagingRelays());
  // Did we learn where THEY read, or are we only publishing where WE read?
  // The second still reaches someone on this same server, which is why it is
  // not an error, but across servers it lands where the recipient never looks.
  const inboxFound = inbox.length > 0 || hintRelays.length > 0;
  return { pubkeyHex, relays, inboxFound };
}

/** What a send learned about reaching the recipient. */
export interface DmSendResult {
  /**
   * `false` when neither the recipient's kind-10050 inbox nor their NIP-05
   * relay hints were found, so the message went only to our own relays. That
   * reaches a user of this same server and nobody else: a caller should warn
   * rather than report plain success.
   */
  inboxFound: boolean;
  /** False when delivery succeeded but the encrypted sent-history copy failed. */
  senderCopyStored?: boolean;
}

/**
 * Send a direct message to a recipient (npub, hex, or `name@domain`). Resolves
 * their inbox relays. A separate sender-addressed envelope preserves sent history.
 */
export async function sendDm(
  identity: NostrIdentity,
  recipient: string,
  text: string,
  /**
   * NIP-13 difficulty to mine into the gift wrap. Pass the relay's advertised
   * `messaging.inbound_pow_bits`: relays gate delivery from authors they do not
   * know behind proof-of-work, so without it a message from an identity the
   * relay has never seen is simply refused. Mining a small difficulty costs
   * milliseconds and makes burner and fresh identities work.
   */
  powBits?: number,
  /** Recheck foreground authorization after asynchronous recipient lookup. */
  assertSession?: () => void,
  options: { replyToId?: string; senderNip05?: string; expectedRecipientPubkeyHex?: string; attempt?: DmSendAttempt } = {},
): Promise<DmSendResult> {
  assertOutgoingChatText(text);
  assertSession?.();
  const provider = messagingProvider();
  const binding = JSON.stringify([recipient, options.replyToId, options.senderNip05,
    options.expectedRecipientPubkeyHex, messagingRelays()]);
  return chatLimiter().run(identity.pubkeyHex, binding, text, options.attempt ?? DmSendAttempt.create(), async () => {
    const { pubkeyHex, relays, inboxFound } = await resolveDmRelays(recipient);
    if (options.expectedRecipientPubkeyHex && options.expectedRecipientPubkeyHex !== pubkeyHex) {
      throw new Error('The recipient name now resolves to a different key. Reply cancelled.');
    }
    assertSession?.();
    const senderRelays = [...messagingRelays()];
    const foreignRelays = relays.filter((r) => !senderRelays.includes(r));
    const destinationPow = await dmRelayPowBits(foreignRelays, powBits ?? 0);
    assertSession?.();
    if (provider !== messagingProvider()) throw new Error('Messaging provider changed');
    const result = await provider.sendDm({
      identity,
      recipientPubkeyHex: pubkeyHex,
      text,
      relays,
      powBits: destinationPow,
      senderRelays,
      senderPowBits: powBits ?? 0,
      ...(assertSession ? { assertSession } : {}),
      ...(options.replyToId ? { replyToId: options.replyToId } : {}),
      ...(options.senderNip05 ? { senderNip05: options.senderNip05 } : {}),
    });
    return { inboxFound, ...(result ? { senderCopyStored: result.senderCopyStored } : {}) };
  });
}

/** Subscribe to incoming DMs for `identity`, delivering each to `onMessage`. */
export function subscribeDms(
  identity: NostrIdentity,
  onMessage: (dm: DirectMessage) => void,
): DmSubscription {
  return messagingProvider().subscribeDms({
    identity,
    relays: messagingRelays(),
    onMessage,
  });
}

/** Advertise the active relay set as our NIP-17 DM inbox (kind 10050). */
export async function publishDmInbox(identity: NostrIdentity): Promise<void> {
  await messagingProvider().publishDmRelayList({
    identity,
    relays: messagingRelays(),
    inboxRelays: messagingRelays(),
  });
}

/**
 * Poll the active relays for raw (encrypted) gift-wraps addressed to `pubkeyHex`.
 * Needs only the PUBLIC npub, so the background service worker calls this
 * without the seed. Decrypt later with [`decryptWrap`] in an unlocked context.
 */
export async function fetchDmWraps(
  pubkeyHex: string,
  sinceSec?: number,
): Promise<GiftWrapEvent[]> {
  const wraps = await messagingProvider().queryDmWraps({ pubkeyHex, relays: messagingRelays(), sinceSec });
  return wraps.filter((wrap) => boundedDmCiphertext(wrap.content));
}

/** Verifying-decrypt a stored gift-wrap into a display message, or null. */
export function decryptWrap(identity: NostrIdentity, wrap: GiftWrapEvent): DirectMessage | null {
  return wrapToDirectMessage(wrap, identity.privateKey);
}

/** Read only the relay being contacted by an explicit send, with no credentials or redirects. */
export async function dmRelayPowBits(relays: string[], minimum: number, fetchImpl: typeof fetch = fetch): Promise<number> {
  if (!Number.isInteger(minimum) || minimum < 0 || minimum > MAX_WRAP_POW_BITS) {
    throw new Error('Unsupported relay proof-of-work requirement');
  }
  const values = await Promise.all(relays.map(async (relay) => {
    const url = new URL(relay);
    if (!['wss:', 'ws:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid inbox relay URL');
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
    let data: unknown;
    try {
      const response = await fetchImpl(url.toString(), { headers: { Accept: 'application/nostr+json' },
        credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6000) });
      if (!response.ok) return minimum; // NIP-11 is optional; the relay ACK remains authoritative.
      data = await response.json();
    } catch { return minimum; }
    const advertised = (data as { limitation?: { min_pow_difficulty?: unknown } } | null)?.limitation?.min_pow_difficulty;
    if (advertised === undefined) return minimum;
    if (typeof advertised !== 'number' || !Number.isInteger(advertised) || advertised < 0 || advertised > MAX_WRAP_POW_BITS) {
      throw new Error('The recipient relay requires unsupported proof-of-work');
    }
    return Math.max(minimum, advertised);
  }));
  return Math.max(minimum, ...values);
}
