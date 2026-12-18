import type { BoundedReadOptions } from '../api/client';
/**
 * MessagingProvider seam: the messaging plane (identity + encrypted delivery),
 * parallel to the ChainProvider seam. Nostr is the default (and interop
 * standard), but the wallet talks to this interface, so another relay backend or
 * a different messaging protocol can be swapped in without touching callers.
 */

import type { NostrIdentity } from '../nostr';
import type { DirectMessage, DmSubscription, GiftWrapEvent } from './types';

/** No relay acknowledged a publish. `reasons` is what the relays said, if anything. */
export class DmRelayError extends Error {
  constructor(message: string, readonly reasons: string[] = [], readonly attemptedRelays = 0) {
    super(message);
    this.name = 'DmRelayError';
  }
}

export interface MessagingProvider {
  /** Adapter kind, e.g. `nostr`. */
  readonly kind: string;

  /** Send an encrypted direct message to `recipientPubkeyHex` over `relays`. */
  sendDm(params: {
    identity: NostrIdentity;
    recipientPubkeyHex: string;
    text: string;
    relays: string[];
    /**
     * NIP-13 difficulty to mine into the gift wrap, when the relay gates
     * delivery from unknown authors behind proof-of-work. `0` or omitted mines
     * nothing. Read it from the backend's advertised `inbound_pow_bits`.
     */
    powBits?: number;
    replyToId?: string;
    senderNip05?: string;
    /** Separate sender-addressed copy, never the recipient envelope. */
    senderRelays?: string[];
    senderPowBits?: number;
    /** A recipient relay accepted delivery, before the optional history copy. */
    onAccepted?: () => void;
    /** Recheck custody before signing a separate history copy after delivery. */
    assertSession?: () => void;
  }): Promise<{ senderCopyStored: boolean; acceptedRelays?: number; attemptedRelays?: number } | void>;

  /**
   * Publish an ALREADY-BUILT gift-wrap (kind 1059) to `relays`. Unlike
   * {@link sendDm} (which wraps plaintext), this takes a caller-constructed wrap,
   * used by the payment transport, whose kind-14 rumor carries a structured
   * payload, not DM text. Same 1059 rail, same relays. Resolves once at least one
   * relay accepts.
   */
  publishWrap(params: { wrap: GiftWrapEvent; relays: string[]; options?: BoundedReadOptions }): Promise<void>;

  /**
   * Subscribe to incoming direct messages for `identity` on `relays`. Each
   * decrypted message is delivered to `onMessage`; malformed/undecryptable
   * envelopes are skipped. Returns a handle to stop the subscription.
   */
  subscribeDms(params: {
    identity: NostrIdentity;
    relays: string[];
    onMessage: (dm: DirectMessage) => void;
  }): DmSubscription;

  /**
   * Fetch (poll) the raw, still-ENCRYPTED gift-wraps addressed to `pubkeyHex`:
   * a one-shot query (not a live subscription). The background poller uses this
   * without the private key (collecting wraps needs only the public npub); the
   * caller decrypts later. `sinceSec` bounds the window.
   */
  queryDmWraps(params: {
    pubkeyHex: string;
    relays: string[];
    sinceSec?: number | undefined;
  }): Promise<GiftWrapEvent[]>;

  /**
   * Read a recipient's DM-inbox relay list (NIP-17 / kind 10050): the `relay`
   * tags of their latest kind-10050 event. Used to route a DM to where the
   * recipient actually reads (cross-wallet delivery). Empty if they publish none.
   */
  queryDmRelayList(params: { pubkeyHex: string; relays: string[] }): Promise<string[]>;

  /**
   * Read a user's general relay list (NIP-65 / kind 10002). `write` is where
   * they publish (so where their kind 10050 would be), `read` is where they
   * look for events addressed to them. A hint only: NIP-17 clients read DMs
   * from their kind-10050 relays. Optional so alternate providers may omit it.
   */
  queryRelayList?(params: { pubkeyHex: string; relays: string[] }): Promise<{ read: string[]; write: string[] }>;

  /**
   * Publish our DM-inbox relay list (NIP-17 / kind 10050) so senders know where
   * to deliver, advertising `inboxRelays` as our preferred inbox.
   */
  publishDmRelayList(params: {
    identity: NostrIdentity;
    relays: string[];
    inboxRelays: string[];
  }): Promise<{ acceptedRelays: string[] } | void>;

  /** Signed kind-0 name hint for this exact author, on already configured relays. */
  querySenderNip05?(params: { pubkeyHex: string; relays: string[] }): Promise<string | undefined>;

  /** Release relay connections. */
  close(): void;
}
