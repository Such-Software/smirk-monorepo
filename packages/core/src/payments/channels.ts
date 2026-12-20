/**
 * Channel construction + the unified inbox read (P3b). One place the app builds
 * both slatepack transports and reads them together, so the extension has a single
 * clean entry point instead of threading channel wiring through every call site.
 */

import type { GrinMethods } from '../api/grin';
import type { NostrIdentity } from '../nostr';
import {
  BackendRelayChannel,
  NostrGiftwrapChannel,
  selectSendChannel,
  type InboundSlatepack,
  type OutboundSlatepack,
  type SlatepackChannel,
} from './slatepack-channel';
import { createNostrChannelIO } from './nostr-channel-io';

export interface SlatepackChannels {
  backend: BackendRelayChannel;
  nostr: NostrGiftwrapChannel;
}

/** Build both transports from the wallet context. `userId` is the backend user
 *  (relay fallback); `identity` is the active npub (gift-wrap default). */
export function buildSlatepackChannels(deps: {
  grin: GrinMethods;
  userId: string;
  identity: NostrIdentity;
}): SlatepackChannels {
  return {
    backend: new BackendRelayChannel({ grin: deps.grin, userId: deps.userId }),
    nostr: new NostrGiftwrapChannel(createNostrChannelIO(deps.identity)),
  };
}

/** Route a send to the right transport (Nostr when npub-addressable, else backend)
 *  and deliver. Thin wrapper over {@link selectSendChannel} for the common case. */
export function sendSlatepack(
  channels: SlatepackChannels,
  recipient: { pubkeyHex?: string; userId?: string },
  msg: OutboundSlatepack,
): Promise<{ id: string }> {
  return selectSendChannel(recipient, channels).deliver(msg);
}

/**
 * Read BOTH inboxes and merge into one pending list for the unified Inbox tab. A
 * slateId present on both transports (e.g. a backend send later mirrored to Nostr)
 * is deduped, preferring the Nostr copy (private + authenticated sender). Each
 * transport is polled independently: one failing (offline relay, backend down)
 * doesn't sink the other.
 */
export async function readAllInbound(channels: SlatepackChannels): Promise<InboundSlatepack[]> {
  return (await readAllInboundDetailed(channels)).items;
}

/** A transport that could not be read: an error is not an empty inbox. */
export interface InboundReadFailure {
  channel: 'nostr' | 'backend';
  message: string;
}

/**
 * Like {@link readAllInbound}, but also reports which transports failed, so a
 * caller can say "could not reach the relay" instead of showing an empty inbox.
 * Never throws.
 */
export async function readAllInboundDetailed(
  channels: SlatepackChannels,
  expectedPeer?: (slateId: string) => Promise<string | undefined>,
): Promise<{ items: InboundSlatepack[]; failures: InboundReadFailure[] }> {
  const failures: InboundReadFailure[] = [];
  const settle = async (name: 'nostr' | 'backend', ch: SlatepackChannel): Promise<InboundSlatepack[]> => {
    try {
      return name === 'nostr' ? await channels.nostr.inbox(expectedPeer) : await ch.inbox();
    } catch (e) {
      failures.push({ channel: name, message: e instanceof Error ? e.message : 'inbox read failed' });
      return [];
    }
  };
  const [nostr, backend] = await Promise.all([settle('nostr', channels.nostr), settle('backend', channels.backend)]);
  const bySlate = new Map<string, InboundSlatepack>();
  // Backend first, then let Nostr overwrite on a slateId collision.
  for (const item of [...backend, ...nostr]) bySlate.set(item.slateId, item);
  return { items: [...bySlate.values()].sort((a, b) => b.createdAt - a.createdAt), failures };
}
