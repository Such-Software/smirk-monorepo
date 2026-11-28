/**
 * Messaging through public relays: the remembered choice, and the words the
 * Messages screen uses for the question and for what a send achieved.
 *
 * The wallet talks to the operator's relay only. Reaching someone outside this
 * server means a third-party relay learns that an encrypted message was sent
 * to their npub, so that is the user's call: asked per send, or remembered
 * here per wallet. Absent, unreadable or malformed storage reads as "not
 * allowed", never as consent.
 */
import type { DmInboxPublication, DmSendResult } from '@smirk/core';

const KEY = 'smirk.messaging.public-relays.v1';

export interface DmPublicRelayPref {
  /** Use the public relays without asking, and read replies from them. */
  enabled: boolean;
  /** Identities (x-only hex) whose kind 10050 already lists the public relays. */
  advertised: string[];
}

const OFF: DmPublicRelayPref = Object.freeze({ enabled: false, advertised: [] }) as DmPublicRelayPref;
const scoped = (fingerprint: string): string => `${KEY}:${fingerprint}`;

export function parseDmPublicRelayPref(value: unknown): DmPublicRelayPref {
  if (!value || typeof value !== 'object') return OFF;
  const v = value as { enabled?: unknown; advertised?: unknown };
  if (v.enabled !== true) return OFF;
  const advertised = Array.isArray(v.advertised)
    ? v.advertised.filter((k): k is string => typeof k === 'string' && /^[0-9a-f]{64}$/.test(k)).slice(0, 64) : [];
  return { enabled: true, advertised };
}

/** The remembered choice for this wallet. Never throws: failure reads as off. */
export async function readDmPublicRelayPref(fingerprint: string | undefined): Promise<DmPublicRelayPref> {
  if (!fingerprint) return OFF;
  try {
    const got = await chrome.storage.local.get(scoped(fingerprint));
    return parseDmPublicRelayPref(got[scoped(fingerprint)]);
  } catch {
    return OFF;
  }
}

/** Persist the choice. Throws when it cannot be saved, so the UI does not claim it was. */
export async function writeDmPublicRelayPref(fingerprint: string, pref: DmPublicRelayPref): Promise<DmPublicRelayPref> {
  const next = parseDmPublicRelayPref(pref);
  if (next.enabled) await chrome.storage.local.set({ [scoped(fingerprint)]: next });
  else await chrome.storage.local.remove(scoped(fingerprint));
  return next;
}

/** `wss://relay.damus.io/` reads better as `relay.damus.io`. */
export function relayHosts(relays: readonly string[]): string {
  return relays.map((r) => { try { return new URL(r).host; } catch { return r; } }).join(', ');
}

/** The question asked before any public relay is contacted. */
export function publicRelayQuestion(relays: readonly string[]): string {
  return `This person isn't on this server. Deliver through public relays (${relayHosts(relays)})? ` +
    'Those relays see that someone sent this npub an encrypted message, and your network address, but not the content or who you are. ' +
    'The same relays are asked where this person reads messages.';
}

/** What "always" additionally does, shown beside the remembered choice. */
export function publicRelayAlwaysNote(relays: readonly string[]): string {
  return `Always: also read replies from ${relayHosts(relays)} and publish your inbox relay list there, ` +
    'which links your npub to this server in public. Change it any time on this screen.';
}

/**
 * Which relays took the inbox relay list. A relay that did not answer is
 * named: a sender who looks only there will not find the list.
 */
export function describeInboxPublication(result: DmInboxPublication): string {
  if (!result.published) return 'Your inbox relay list is already published.';
  const accepted = result.acceptedRelays;
  if (!accepted) return 'Your inbox relay list was published.';
  const missed = result.attemptedRelays.filter((r) => !accepted.includes(r));
  return `Inbox published to ${accepted.length} of ${result.attemptedRelays.length} relays.` +
    (missed.length ? ` No answer from ${relayHosts(missed)}.` : '');
}

export interface DeliveryText {
  /** `status`: reached relays the recipient named. `notice`: delivered, but with a caveat worth reading. */
  kind: 'status' | 'notice';
  text: string;
}

/**
 * What a completed send achieved, in the user's terms. Relay acceptance is
 * never presented as a read receipt, and a route that may not reach the
 * recipient says so.
 */
export function describeDelivery(sent: DmSendResult, context: { publicRelays: readonly string[]; repliesArrive: boolean }): DeliveryText {
  const n = sent.acceptedRelays, m = sent.attemptedRelays;
  const count = n === undefined ? 'Accepted by' : m > 1 ? `Delivered to ${n} of ${m} of` : 'Delivered to';
  const plural = m > 1 ? 's' : '';
  const copy = sent.senderCopyStored === false ? ' The sent-history copy could not be stored. Do not resend.' : '';
  switch (sent.route) {
    case 'inbox':
      return { kind: 'status', text: `${count} the recipient’s inbox relay${plural}. This is not a read receipt.${copy}` };
    case 'nip05':
      return { kind: 'status', text: `${count} the relay${plural} named by the recipient’s address. This is not a read receipt.${copy}` };
    case 'nip65':
      return { kind: 'notice', text: `${count} the recipient’s general relay${plural}. They publish no message inbox, so their app may not show it.${copy}` };
    case 'public':
      return { kind: 'notice', text: `${count} the public relay${plural} (${relayHosts(context.publicRelays)}). ` +
        'The recipient publishes no inbox relays, so they see it only if their app reads one of these.' +
        (context.repliesArrive ? '' : ' A reply may not reach you unless you turn on public relays below.') + copy };
    default:
      return { kind: 'notice', text: 'Accepted by this server’s relay. The recipient’s inbox could not be found, ' +
        'so this reaches them only if they use this server. For another server, use their name@domain address.' + copy };
  }
}
