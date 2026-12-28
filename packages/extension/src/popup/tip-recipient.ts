/**
 * Resolve the tip composer's recipient field to the npub that will receive
 * the claim key: an npub, a 64-char hex key, a `name@domain` Nostr address,
 * or a bare Smirk username looked up on this instance's NIP-05 domain.
 */
import { isNostrRecipientKey, encodeNpub, hexToBytes, recipientToHex, type Nip05Resolver, shortNpub } from '@smirk/core';
import type { TipRecipient } from '@smirk/ui';
import { nip05HomeDomain, nip05Resolver } from './nip05';

type Resolve = Nip05Resolver['resolve'];

/** A hex pubkey in the app's short npub form (`npub1abcd…wxyz`). */
export function shortNpubFromHex(pubkeyHex: string): string {
  return shortNpub(encodeNpub(hexToBytes(pubkeyHex)));
}

const NIP05_ERRORS: Record<string, string> = {
  malformed: 'That address is not valid',
  unreachable: 'Could not reach that address right now',
  'not-found': 'No one by that name',
};

export async function resolveTipRecipient(
  text: string,
  deps: { resolve?: Resolve; homeDomain?: string } = {},
): Promise<{ ok: true; recipient: TipRecipient } | { ok: false; error: string }> {
  const raw = text.trim().replace(/^@/, '');
  if (!raw) return { ok: false, error: 'Enter a recipient' };

  // A key typed directly: no lookup.
  if (raw.startsWith('npub1') || /^[0-9a-fA-F]{64}$/.test(raw)) {
    try {
      const pubkeyHex = recipientToHex(raw);
      if (!isNostrRecipientKey(pubkeyHex)) return { ok: false, error: 'Invalid recipient key.' };
      return { ok: true, recipient: { pubkeyHex, display: shortNpubFromHex(pubkeyHex), npub: encodeNpub(hexToBytes(pubkeyHex)) } };
    } catch {
      return { ok: false, error: 'That npub is not valid' };
    }
  }

  // `name@domain`, or a bare Smirk username on this instance's domain.
  const homeDomain = deps.homeDomain ?? nip05HomeDomain();
  const resolve = deps.resolve ?? nip05Resolver.resolve;
  const r = await resolve(raw, { homeDomain });
  if (!r.ok) return { ok: false, error: NIP05_ERRORS[r.error] ?? 'Could not find that recipient' };
  if (r.keyChanged) return { ok: false, error: 'This name now points to a different key. Verify the recipient and enter their npub.' };
  if (!isNostrRecipientKey(r.resolution.pubkeyHex)) return { ok: false, error: 'Invalid recipient key.' };
  const handle = raw.includes('@') ? raw.toLowerCase() : raw.toLowerCase() + '@' + homeDomain.toLowerCase();
  const display = raw.includes('@') ? raw.toLowerCase() : `@${raw.toLowerCase()}`;
  return { ok: true, recipient: { pubkeyHex: r.resolution.pubkeyHex, display, handle, npub: encodeNpub(hexToBytes(r.resolution.pubkeyHex)) } };
}

/** Recheck an explicitly entered handle after approval. Never re-resolve an
 * author by a mutable display name, or send on an unavailable directory. */
export async function confirmTipRecipient(
  recipient: TipRecipient, resolve: Resolve = nip05Resolver.resolve,
): Promise<boolean> {
  if (!isNostrRecipientKey(recipient.pubkeyHex)
    || recipient.npub !== encodeNpub(hexToBytes(recipient.pubkeyHex))) return false;
  if (recipient.handle === undefined) return true;
  try {
    const reply = await resolve(recipient.handle, { force: true });
    return reply.ok && !reply.keyChanged && reply.resolution.pubkeyHex === recipient.pubkeyHex;
  } catch {
    return false;
  }
}
