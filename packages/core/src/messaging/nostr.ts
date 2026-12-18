import type { BoundedReadOptions } from '../api/client';
/**
 * Nostr MessagingProvider: the default adapter.
 *
 * NIP-17 private DMs over NIP-59 gift-wrap. Sending uses nostr-tools' vetted
 * `nip59` (kind-14 rumor, kind-13 seal, kind-1059 gift-wrap), which keeps the
 * wire format compatible with other wallets and Goblin. Receiving does NOT use
 * nostr-tools' `unwrapEvent`: it goes through {@link unwrapDmSecurely}, which
 * verifies the seal signature and binds the seal author to the rumor author,
 * the anti-impersonation check nostr-tools omits. Relay I/O via `SimplePool`
 * (browser global WebSocket).
 */

import { SimplePool } from 'nostr-tools/pool';
import { createRumor, createSeal } from 'nostr-tools/nip59';
import { wrapSealWithPow } from '../nostr/pow-wrap';
import { finalizeEvent, getEventHash, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import { npubEncode } from 'nostr-tools/nip19';

import type { NostrIdentity } from '../nostr';
import { unwrapRumorSecurely } from '../nostr/giftwrap';
import { DmRelayError, type MessagingProvider } from './provider';
import type { DirectMessage, DmSubscription, GiftWrapEvent } from './types';
import { assertOutgoingChatText, boundedDmCiphertext } from './chat-policy';
import { normalizeDmNip05 } from './nip05-hint';

/** NIP-59 gift-wrap. */
const GIFT_WRAP_KIND = 1059;
/** NIP-17 DM-inbox relay list. */
const DM_RELAY_LIST_KIND = 10050;
/** NIP-65 general relay list. */
const RELAY_LIST_KIND = 10002;

/**
 * Securely unwrap a NIP-59 gift-wrap DM. Delegates to the shared, hardened
 * {@link unwrapRumorSecurely} (verifies the kind-13 seal signature + enforces
 * seal.pubkey === rumor.pubkey, the anti-impersonation check nostr-tools'
 * `unwrapEvent` omits). Re-exported here for the existing DM call sites.
 */
export const unwrapDmSecurely = unwrapRumorSecurely;

/**
 * Verifying-decrypt a raw gift-wrap into a display DirectMessage, or null if it
 * can't be securely opened. Shared by the live subscription and the background
 * poller's stored-wrap decryption in the popup.
 */
export function wrapToDirectMessage(
  wrap: { id?: string; pubkey: string; content: string },
  recipientSk: Uint8Array,
): DirectMessage | null {
  if (!boundedDmCiphertext(wrap.content)) return null;
  const rumor = unwrapDmSecurely(wrap, recipientSk);
  if (!rumor) return null;
  const tags = Array.isArray(rumor.tags) && rumor.tags.every(
    (tag) => Array.isArray(tag) && tag.every((v) => typeof v === 'string'),
  ) ? rumor.tags : [];
  const hexId = /^[0-9a-f]{64}$/;
  let rumorId: string | undefined;
  try {
    const computed = getEventHash({ ...rumor, tags });
    if (computed === rumor.id) rumorId = computed;
  } catch { /* Legacy malformed rumors remain readable, but cannot be referenced. */ }
  const parents = tags.filter((t) => t[0] === 'e');
  const replyToId = parents.length === 1 && hexId.test(parents[0]?.[1] ?? '') ? parents[0]![1] : undefined;
  const nameHints = tags.filter((t) => t[0] === 'nip05');
  const senderNip05 = nameHints.length === 1 ? normalizeDmNip05(nameHints[0]?.[1]) : undefined;
  const recipients = tags.filter((t) => t[0] === 'p' && hexId.test(t[1] ?? ''));
  const self = getPublicKey(recipientSk);
  // This UI supports two-party chats. Do not reply to a group as if it were a DM.
  if (recipients.length !== 1 || (rumor.pubkey !== self && recipients[0]?.[1] !== self)) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  // The rumor is unsigned, with its bytes authenticated by the enclosing seal. The
  // authenticated seal covers the content, but the sender chooses these fields. An
  // authenticated-but-malicious sender can pick a `created_at` far in the future
  // (pin-to-top) or a colliding `id` (dedup-suppress another message). Key off
  // the content-addressed, pool-verified gift-wrap `id` instead, and clamp a
  // future `created_at` to now (NIP-59 back-dates for privacy, so only the
  // future is anomalous).
  const rawCreated =
    typeof rumor.created_at === 'number' && Number.isFinite(rumor.created_at)
      ? rumor.created_at
      : nowSec;
  return {
    id: wrap.id ?? rumor.id ?? '',
    fromPubkeyHex: rumor.pubkey,
    fromNpub: npubEncode(rumor.pubkey),
    ...(rumorId ? { rumorId } : {}),
    ...(rumorId && replyToId ? { replyToId } : {}),
    ...(senderNip05 ? { senderNip05 } : {}),
    recipientPubkeyHex: recipients[0]![1]!,
    text: rumor.content,
    createdAt: Math.min(rawCreated, nowSec + 300),
  };
}

/** Gift wraps with NIP-13 proof-of-work live in ../nostr/pow-wrap, shared with payments. */
const wrapWithPow = wrapSealWithPow;

/**
 * How long one relay gets to answer a DM publish or a relay-list lookup. A
 * relay that never completes its connection would otherwise hold the whole
 * operation for the socket's own timeout (30 s and more), with the answers of
 * the relays that did respond already in hand.
 */
export const DM_RELAY_DEADLINE_MS = 7000;

export class NostrMessagingProvider implements MessagingProvider {
  readonly kind = 'nostr';
  constructor(
    private pool: Pick<SimplePool, 'publish' | 'querySync' | 'subscribeMany' | 'close'> & Partial<Pick<SimplePool, 'ensureRelay'>> = new SimplePool(),
    private readonly relayDeadlineMs = DM_RELAY_DEADLINE_MS,
  ) {}

  /** Give up on one relay after the deadline. The others are not held back. */
  private bounded<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`relay: no answer within ${Math.round(this.relayDeadlineMs / 1000)} s`)), this.relayDeadlineMs);
    });
    // A late settlement of `work` is ignored, never unhandled.
    work.catch(() => {});
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  }

  /** One bounded query per relay, so a dead relay costs its own deadline and nothing else. */
  private async queryEach(relays: string[], filter: Parameters<SimplePool['querySync']>[1]) {
    const unique = [...new Set(relays)];
    unique.forEach((r) => this.relaysSeen.add(r));
    const results = await Promise.allSettled(unique.map((r) => this.bounded(this.pool.querySync([r], filter))));
    return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  }
  /** Relays we've touched, so `close()` can release them. */
  private relaysSeen = new Set<string>();

  /** Resolves with how many relays acknowledged; throws when none did. */
  private async publish(relays: string[], event: Parameters<SimplePool['publish']>[1], bounded = true): Promise<number> {
    return (await this.publishTo(relays, event, bounded)).length;
  }

  /** Resolves with the relays that acknowledged; throws when none did. */
  private async publishTo(relays: string[], event: Parameters<SimplePool['publish']>[1], bounded = true): Promise<string[]> {
    relays.forEach((r) => this.relaysSeen.add(r));
    const attempts = this.pool.publish(relays, event);
    const results = await Promise.allSettled(bounded ? attempts.map((a) => this.bounded(a)) : attempts);
    // nostr-tools answers in the order of the relays it was given.
    const accepted = relays.filter((_relay, i) => results[i]?.status === 'fulfilled');
    if (accepted.length > 0) return accepted;

    // Relays say WHY they refused, in the OK message, and nostr-tools rejects
    // with it. Throwing a bare "failed to publish to any relay" discarded the
    // one piece of information that tells a user what to do: an unregistered
    // identity, a missing proof-of-work, a membership requirement and an
    // unreachable relay all produced the same dead end.
    const reasons = [
      ...new Set(
        results
          .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
          .map((r) => {
            const e = r.reason;
            const msg = e instanceof Error ? e.message : String(e ?? '');
            // nostr-tools prefixes the relay's text; keep the text itself.
            return msg.replace(/^.*?:\s*/, '').trim();
          })
          .filter((m) => m.length > 0),
      ),
    ];
    throw new DmRelayError(
      reasons.length > 0
        ? `relay refused this message: ${reasons.join('; ')}`
        : 'could not reach any relay to send this message',
      reasons,
      relays.length,
    );
  }

  async sendDm({ identity, recipientPubkeyHex, text, relays, powBits, replyToId,
    senderNip05, senderRelays, senderPowBits, assertSession, onAccepted }: Parameters<MessagingProvider['sendDm']>[0]
  ): Promise<{ senderCopyStored: boolean; acceptedRelays: number; attemptedRelays: number }> {
    assertOutgoingChatText(text);
    assertSession?.();
    if (replyToId && !/^[0-9a-f]{64}$/.test(replyToId)) throw new Error('Invalid reply reference');
    const tags = [['p', recipientPubkeyHex]];
    if (replyToId) tags.push(['e', replyToId]);
    const name = normalizeDmNip05(senderNip05);
    if (senderNip05 && !name) throw new Error('Invalid sender name');
    if (name) tags.push(['nip05', name]);
    const rumor = createRumor({ kind: 14, content: text, tags }, identity.privateKey);
    const seal = createSeal(rumor, identity.privateKey, recipientPubkeyHex);
    const giftWrap = wrapWithPow(seal, recipientPubkeyHex, powBits ?? 0);
    // An acknowledgement must come from a recipient relay. A home-relay copy
    // cannot turn a rejected foreign delivery into success.
    const delivery = { acceptedRelays: await this.publish(relays, giftWrap), attemptedRelays: new Set(relays).size };
    // A UI notification failure must never turn an accepted send into a retry.
    try { onAccepted?.(); } catch { /* delivery is already final */ }
    if (recipientPubkeyHex === identity.pubkeyHex) return { senderCopyStored: true, ...delivery };
    if (!senderRelays?.length) return { senderCopyStored: false, ...delivery };
    try {
      assertSession?.();
      const selfSeal = createSeal(rumor, identity.privateKey, identity.pubkeyHex);
      await this.publish(senderRelays, wrapWithPow(selfSeal, identity.pubkeyHex, senderPowBits ?? 0));
      return { senderCopyStored: true, ...delivery };
    } catch {
      // Delivery already succeeded. Report the missing history copy without
      // inviting a retry of a message the recipient may already have read.
      return { senderCopyStored: false, ...delivery };
    }
  }

  async querySenderNip05({ pubkeyHex, relays }: { pubkeyHex: string; relays: string[] }): Promise<string | undefined> {
    relays.forEach((r) => this.relaysSeen.add(r));
    const events = await this.pool.querySync(relays, { kinds: [0], authors: [pubkeyHex], limit: 5 });
    const latest = events.filter((e) => e.kind === 0 && e.pubkey === pubkeyHex && verifyEvent(e))
      .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0];
    if (!latest || latest.content.length > 65536) return undefined;
    try { return normalizeDmNip05(JSON.parse(latest.content)?.nip05); } catch { return undefined; }
  }

  async publishWrap({ wrap, relays, options }: { wrap: GiftWrapEvent; relays: string[]; options?: BoundedReadOptions }): Promise<void> {
    // Payment envelopes keep their own timing (see `options`); the DM deadline is not applied here.
    if (!options) { await this.publish(relays, wrap as unknown as Parameters<SimplePool['publish']>[1], false); return; }
    if (!this.pool.ensureRelay || !Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0 || options.timeoutMs > 10_000)
      throw new Error('Scoped relay publishing is unavailable');
    const ensureRelay = this.pool.ensureRelay.bind(this.pool);
    const attempts = [...new Set(relays)].map(async url => {
      const cancellation = new AbortController();
      const abort = () => cancellation.abort();
      const timer = setTimeout(abort, options.timeoutMs);
      options.signal.addEventListener('abort', abort, { once: true });
      const current = () => {
        options.assertCurrent?.();
        if (options.signal.aborted || cancellation.signal.aborted) throw new Error('Slatepack publish cancelled or timed out');
      };
      let retire!: () => void;
      const retired = new Promise<never>((_resolve, reject) => {
        retire = () => reject(new Error('Slatepack publish cancelled or timed out'));
        cancellation.signal.addEventListener('abort', retire, { once: true });
      });
      try {
        current(); this.relaysSeen.add(url);
        // The installed pool forwards abort into connection establishment. A late
        // connection completion is checked again before publishing any envelope.
        const relay = await Promise.race([ensureRelay(url, { connectionTimeout: options.timeoutMs, abort: cancellation.signal }), retired]);
        current();
        if (!relay.connected) throw new Error('Relay is not connected');
        // Once dispatched, delivery may be uncertain. Retiring this wait does
        // not retract an envelope already handed to the connected socket.
        await Promise.race([relay.publish(wrap as unknown as Parameters<SimplePool['publish']>[1]), retired]);
        current();
      } finally {
        clearTimeout(timer);
        options.signal.removeEventListener('abort', abort);
        cancellation.signal.removeEventListener('abort', retire);
      }
    });
    const results = await Promise.allSettled(attempts);
    options.assertCurrent?.();
    if (options.signal.aborted || !results.some(result => result.status === 'fulfilled'))
      throw new Error('Scoped relay publication was not acknowledged');
  }

  subscribeDms({
    identity,
    relays,
    onMessage,
  }: {
    identity: NostrIdentity;
    relays: string[];
    onMessage: (dm: DirectMessage) => void;
  }): DmSubscription {
    relays.forEach((r) => this.relaysSeen.add(r));
    const sub = this.pool.subscribeMany(
      relays,
      { kinds: [GIFT_WRAP_KIND], '#p': [identity.pubkeyHex] },
      {
        onevent: (evt: { id?: string; pubkey: string; content: string }) => {
          // Verifying unwrap: skips anything with a bad seal sig or a
          // seal/rumor author mismatch (impersonation); see unwrapDmSecurely.
          const dm = wrapToDirectMessage(evt, identity.privateKey);
          if (dm) onMessage(dm);
        },
      },
    );
    return { close: () => sub.close() };
  }

  async queryDmWraps({
    pubkeyHex,
    relays,
    sinceSec,
  }: {
    pubkeyHex: string;
    relays: string[];
    sinceSec?: number | undefined;
  }): Promise<GiftWrapEvent[]> {
    relays.forEach((r) => this.relaysSeen.add(r));
    const filter: { kinds: number[]; '#p': string[]; since?: number } = {
      kinds: [GIFT_WRAP_KIND],
      '#p': [pubkeyHex],
    };
    if (sinceSec) filter.since = sinceSec;
    const events = await this.pool.querySync(relays, filter);
    return events as unknown as GiftWrapEvent[];
  }

  async queryDmRelayList({
    pubkeyHex,
    relays,
  }: {
    pubkeyHex: string;
    relays: string[];
  }): Promise<string[]> {
    // The recipient's most recent kind-10050; its `relay` tags are their inbox.
    const events = await this.queryEach(relays, {
      kinds: [DM_RELAY_LIST_KIND],
      authors: [pubkeyHex],
    });
    let latest: { created_at: number; tags: string[][] } | undefined;
    for (const e of events as unknown as { created_at: number; tags: string[][] }[]) {
      if (!latest || e.created_at > latest.created_at) latest = e;
    }
    if (!latest) return [];
    return latest.tags
      .filter((t) => t[0] === 'relay' && typeof t[1] === 'string' && t[1])
      .map((t) => t[1] as string);
  }

  async queryRelayList({ pubkeyHex, relays }: { pubkeyHex: string; relays: string[] }): Promise<{ read: string[]; write: string[] }> {
    const events = await this.queryEach(relays, { kinds: [RELAY_LIST_KIND], authors: [pubkeyHex], limit: 5 });
    const latest = events.filter((e) => e.kind === RELAY_LIST_KIND && e.pubkey === pubkeyHex && verifyEvent(e))
      .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0];
    const read: string[] = [], write: string[] = [];
    for (const tag of latest?.tags ?? []) {
      if (tag[0] !== 'r' || typeof tag[1] !== 'string' || !tag[1]) continue;
      // No marker means both directions (NIP-65).
      if (tag[2] !== 'write') read.push(tag[1]);
      if (tag[2] !== 'read') write.push(tag[1]);
    }
    return { read, write };
  }

  async publishDmRelayList({
    identity,
    relays,
    inboxRelays,
  }: {
    identity: NostrIdentity;
    relays: string[];
    inboxRelays: string[];
  }): Promise<{ acceptedRelays: string[] }> {
    const event = finalizeEvent(
      {
        kind: DM_RELAY_LIST_KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: inboxRelays.map((r) => ['relay', r]),
        content: '',
      },
      identity.privateKey,
    );
    return { acceptedRelays: await this.publishTo(relays, event) };
  }

  close(): void {
    this.pool.close([...this.relaysSeen]);
    this.relaysSeen.clear();
  }
}
