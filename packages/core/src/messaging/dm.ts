/**
 * High-level DM flow: thin convenience over the active provider + relay set, so
 * shells call `sendDm` / `subscribeDms` without threading relays through.
 */

import { secp256k1 } from '@noble/curves/secp256k1';
import { decodeNpub, resolveNip05, type NostrIdentity } from '../nostr';
import { MAX_FOREIGN_RELAYS, messagingProvider, messagingRelays, publicDmRelays } from './registry';
import { wrapToDirectMessage } from './nostr';
import { DmRelayError, type MessagingProvider } from './provider';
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

/** Check the delivery key before committing funds to an encrypted tip. */
export function isNostrRecipientKey(hex: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(hex)) return false;
  try {
    secp256k1.ProjectivePoint.fromHex('02' + hex).assertValidity();
    return true;
  } catch {
    return false;
  }
}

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

/** Which rule chose the delivery relays, in the order they are tried. */
export type DmRoute =
  /** The recipient's NIP-17 inbox (kind 10050). */
  | 'inbox'
  /** The relay hints in their NIP-05 document. */
  | 'nip05'
  /** Their general NIP-65 read relays (kind 10002): a hint, not a DM inbox. */
  | 'nip65'
  /** Nothing found: our own relay, which reaches a user of this server only. */
  | 'home'
  /** Nothing found and our relay refused: the consented public relays. */
  | 'public';

export interface DmRelayPlan {
  pubkeyHex: string;
  relays: string[];
  /** Whether we learned where THEY read (any route but `home`). */
  inboxFound: boolean;
  route: Exclude<DmRoute, 'public'>;
}

/**
 * Resolve a recipient (npub, hex, or `name@domain`) to their x-only pubkey + the
 * relays to DELIVER to, in this order:
 *
 *   1. their NIP-17 DM inbox (kind 10050),
 *   2. their NIP-05 relay hints,
 *   3. their NIP-65 read relays (kind 10002),
 *   4. our own relay (reaches a user of this server, nobody else).
 *
 * This is what makes DMs reach non-Smirk users: you must publish where they
 * read. The lookups run on their hint relays and our relay. The public interop
 * relays join the lookup ONLY when `allowPublicRelays` is set, which a shell
 * does from the user's consent: asking damus where an npub reads tells damus
 * who the user is about to write to.
 */
export async function resolveDmRelays(
  recipient: string,
  options: { allowPublicRelays?: boolean } = {},
): Promise<DmRelayPlan> {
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
  // `publicDmRelays()` is deliberately NOT appended by default:
  // unconditionally querying damus/nos.lol leaked who the user is looking up,
  // on an instance whose operator may run no third-party relays at all.
  const publicRelays = options.allowPublicRelays === true ? publicDmRelays() : [];
  const lookupRelays = dedup([...hintRelays, ...messagingRelays(), ...publicRelays]);
  const provider = messagingProvider();
  const foreign = (relays: string[]) => dedup(relays).slice(0, MAX_FOREIGN_RELAYS);
  let inbox: string[] = [];
  try {
    inbox = foreign(await provider.queryDmRelayList({ pubkeyHex, relays: lookupRelays }));
  } catch {
    /* no kind-10050 / unreachable: fall back to the hints below */
  }
  let readRelays: string[] = [];
  if (!inbox.length && provider.queryRelayList) {
    try {
      const general = await provider.queryRelayList({ pubkeyHex, relays: lookupRelays });
      // People publish their kind 10050 where they write, so look there before
      // settling for the general read relays. These are relays the recipient
      // named, the same standing as the inbox list itself.
      const outbox = foreign(general.write).filter((r) => !lookupRelays.includes(r));
      if (outbox.length) {
        try { inbox = foreign(await provider.queryDmRelayList({ pubkeyHex, relays: outbox })); } catch { /* hint only */ }
      }
      readRelays = foreign(general.read);
    } catch {
      /* no kind 10002 / unreachable */
    }
  }
  // If we resolved nothing, say so (`route: 'home'`). Silently substituting
  // third-party relays sends the gift-wrap somewhere nobody sanctioned, and the
  // caller cannot tell that it happened. `sendDm` asks before going further.
  const route = inbox.length ? 'inbox' : hintRelays.length ? 'nip05' : readRelays.length ? 'nip65' : 'home';
  const relays = dedup(route === 'inbox' ? inbox : route === 'nip05' ? hintRelays
    : route === 'nip65' ? readRelays : messagingRelays());
  // Did we learn where THEY read, or are we only publishing where WE read?
  // The second still reaches someone on this same server, which is why it is
  // not an error, but across servers it lands where the recipient never looks.
  return { pubkeyHex, relays, inboxFound: route !== 'home', route };
}

/** What a send learned about reaching the recipient. */
export interface DmSendResult {
  /**
   * `false` when no relay list of the recipient's was found, so the message
   * went to our own relay (`route: 'home'`) or the public relays
   * (`route: 'public'`).
   */
  inboxFound: boolean;
  /** Which rule chose the relays the message was delivered to. */
  route: DmRoute;
  /** Relays that acknowledged the message, when the provider reports it. */
  acceptedRelays?: number;
  /** Relays the message was offered to. */
  attemptedRelays: number;
  /** False when delivery succeeded but the encrypted sent-history copy failed. */
  senderCopyStored?: boolean;
}

/**
 * A send that did not deliver, with the reason in plain words. `message` is
 * safe to show on its own. `detail` carries what the relays said, for a second
 * line: it is the relay's wording, not ours, and never the whole explanation.
 */
export class DmDeliveryError extends Error {
  constructor(
    /**
     * `public-relays-consent`: nothing was delivered, and the only remaining
     * route is the public relays in `publicRelays`. Ask the user, then retry
     * the same attempt with `allowPublicRelays: true`.
     */
    readonly code: 'public-relays-consent' | 'not-delivered',
    message: string,
    readonly detail?: string,
    readonly publicRelays: string[] = [],
  ) {
    super(message);
    this.name = 'DmDeliveryError';
  }
}

const relayDetail = (e: DmRelayError): string | undefined =>
  e.reasons.length ? `The relay said: ${e.reasons.join('; ').slice(0, 300)}` : undefined;
const relayCount = (n: number): string => `${n} relay${n === 1 ? '' : 's'}`;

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
  options: {
    onAccepted?: () => void;
    replyToId?: string; senderNip05?: string; expectedRecipientPubkeyHex?: string; attempt?: DmSendAttempt;
    /**
     * The user agreed to use {@link publicDmRelays} for this send: to look up
     * the recipient's relay lists there, and to deliver there when nothing
     * else is known and our own relay refuses. Never set it by default.
     */
    allowPublicRelays?: boolean;
  } = {},
): Promise<DmSendResult> {
  assertOutgoingChatText(text);
  assertSession?.();
  const provider = messagingProvider();
  // Consent is not part of the binding: answering the prompt retries the SAME
  // attempt, so the local rate limiter does not count the question as a message.
  const binding = JSON.stringify([recipient, options.replyToId, options.senderNip05,
    options.expectedRecipientPubkeyHex, messagingRelays()]);
  const allowPublic = options.allowPublicRelays === true;
  return chatLimiter().run(identity.pubkeyHex, binding, text, options.attempt ?? DmSendAttempt.create(), async () => {
    const plan = await resolveDmRelays(recipient, { allowPublicRelays: allowPublic });
    const { pubkeyHex, inboxFound } = plan;
    if (options.expectedRecipientPubkeyHex && options.expectedRecipientPubkeyHex !== pubkeyHex) {
      throw new Error('The recipient name now resolves to a different key. Reply cancelled.');
    }
    assertSession?.();
    const senderRelays = [...messagingRelays()];
    const deliver = async (relays: string[], route: DmRoute): Promise<DmSendResult> => {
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
        ...(options.onAccepted ? { onAccepted: options.onAccepted } : {}),
        ...(options.replyToId ? { replyToId: options.replyToId } : {}),
        ...(options.senderNip05 ? { senderNip05: options.senderNip05 } : {}),
      });
      return {
        inboxFound, route, attemptedRelays: result?.attemptedRelays ?? relays.length,
        ...(result?.acceptedRelays !== undefined ? { acceptedRelays: result.acceptedRelays } : {}),
        ...(result ? { senderCopyStored: result.senderCopyStored } : {}),
      };
    };
    try {
      return await deliver(plan.relays, plan.route);
    } catch (e) {
      // Only a relay-level failure is reinterpreted. A locked wallet, a changed
      // backend or a policy error keeps its own message.
      if (!(e instanceof DmRelayError)) throw e;
      if (plan.route !== 'home') {
        throw new DmDeliveryError('not-delivered',
          `Not delivered. None of the recipient's ${relayCount(plan.relays.length)} accepted the message.`, relayDetail(e));
      }
      // Our relay takes mail for its own users only, so a refusal here most
      // likely means the recipient is on another server and has no relay list
      // where we were allowed to look.
      const publicRelays = publicDmRelays();
      if (!publicRelays.length) {
        throw new DmDeliveryError('not-delivered',
          'Not delivered. The recipient is not on this server and their inbox relays could not be found. Ask for their name@domain address.',
          relayDetail(e));
      }
      if (!allowPublic) {
        throw new DmDeliveryError('public-relays-consent',
          'Not delivered yet. This person is not on this server and their inbox relays are not known here.',
          relayDetail(e), publicRelays);
      }
      try {
        return await deliver(publicRelays, 'public');
      } catch (second) {
        if (!(second instanceof DmRelayError)) throw second;
        throw new DmDeliveryError('not-delivered',
          `Not delivered. None of the ${relayCount(publicRelays.length)} tried accepted the message.`, relayDetail(second));
      }
    }
  });
}

const receiveRelays = (includePublic: boolean | undefined): string[] =>
  dedup([...messagingRelays(), ...(includePublic === true ? publicDmRelays() : [])]);

/**
 * Subscribe to incoming DMs for `identity`, delivering each to `onMessage`.
 * `includePublicRelays` (user opt-in only) also reads the public relays, where
 * someone outside this server will reply.
 */
export function subscribeDms(
  identity: NostrIdentity,
  onMessage: (dm: DirectMessage) => void,
  options: { includePublicRelays?: boolean } = {},
): DmSubscription {
  return messagingProvider().subscribeDms({
    identity,
    relays: receiveRelays(options.includePublicRelays),
    onMessage,
  });
}

/**
 * Advertise where we read DMs (kind 10050): our relay, plus the public relays
 * under the user's opt-in, published to that same set so a sender outside this
 * server can find it. Returns the list now advertised and which relays took it.
 *
 * Kind 10050 is replaceable, and the identity may be in use in another client,
 * so relays it already advertises are kept, and nothing is signed when the
 * existing list already matches. `withdrawPublicRelays` is the opt-out: it
 * removes the public candidates from the list, so senders stop delivering to
 * relays this wallet no longer reads.
 */
export interface DmInboxPublication {
  /** The relay list now advertised. */
  inboxRelays: string[];
  /** False when the published list already matched and nothing was signed. */
  published: boolean;
  /** Relays the list was offered to (empty when nothing was published). */
  attemptedRelays: string[];
  /** Relays that acknowledged it, when the provider reports them. */
  acceptedRelays?: string[];
}

export async function publishDmInbox(
  identity: NostrIdentity,
  options: { includePublicRelays?: boolean; withdrawPublicRelays?: boolean } = {},
): Promise<DmInboxPublication> {
  const include = options.includePublicRelays === true;
  const relays = receiveRelays(include);
  if (!relays.length) throw new Error('No relay is configured for messaging');
  const withdrawn = !include && options.withdrawPublicRelays === true ? publicDmRelays() : [];
  // Read (and rewrite) on the withdrawn relays too: that is where the stale list lives.
  const reach = dedup([...relays, ...withdrawn]);
  const provider = messagingProvider();
  let existing: string[] = [];
  try {
    existing = dedup(await provider.queryDmRelayList({ pubkeyHex: identity.pubkeyHex, relays: reach }));
  } catch { /* nothing published yet, or unreachable: publish ours */ }
  const kept = existing.filter((r) => !withdrawn.includes(r));
  if (kept.length === existing.length && relays.every((r) => existing.includes(r))) {
    return { inboxRelays: existing, published: false, attemptedRelays: [] };
  }
  const inboxRelays = dedup([...relays, ...kept]).slice(0, relays.length + MAX_FOREIGN_RELAYS);
  const result = await provider.publishDmRelayList({ identity, relays: reach, inboxRelays });
  return { inboxRelays, published: true, attemptedRelays: reach,
    ...(result ? { acceptedRelays: result.acceptedRelays } : {}) };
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
