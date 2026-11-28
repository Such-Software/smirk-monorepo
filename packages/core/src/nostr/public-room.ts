// NIP-28 public channels. A room link is inert until the caller chooses its relay.
import { decode } from 'nostr-tools/nip19';
import { finalizeEvent, verifyEvent } from 'nostr-tools/pure';
import type { NostrIdentity } from './identity';
import type { NostrClient, NostrSubscription, NostrWireEvent } from './client';

const HEX = /^[a-f0-9]{64}$/;
export const PUBLIC_ROOM_MESSAGE_LIMIT = 4000;
const HISTORY_LIMIT = 80;
export interface PublicRoomLink {
  id: string;
  relays: string[];
  author?: string;
}
export interface PublicRoomMessage {
  id: string;
  roomId: string;
  pubkey: string;
  createdAt: number;
  content: string;
  replyTo?: string;
}

export function publicRoomRelay(value: string, configured = false): string | undefined {
  if (value.length > 512) return;
  try {
    const u = new URL(value);
    if (u.protocol !== 'wss:' && !(configured && u.protocol === 'ws:')) return;
    if (u.username || u.password || u.search || u.hash) return;
    return u.href;
  } catch {
    return;
  }
}

export function parsePublicRoomLink(value: string): PublicRoomLink | undefined {
  if (value.length > 4096) return;
  const raw = value.trim().replace(/^nostr:/i, '');
  if (HEX.test(raw)) return { id: raw, relays: [] };
  try {
    const parsed = decode(raw);
    if (parsed.type === 'note') return { id: parsed.data, relays: [] };
    if (parsed.type !== 'nevent' || (parsed.data.kind !== undefined && parsed.data.kind !== 40)) return;
    const relays = [
      ...new Set(
        (parsed.data.relays ?? []).map((r) => publicRoomRelay(r)).filter((r): r is string => !!r),
      ),
    ];
    return {
      id: parsed.data.id,
      relays: relays.slice(0, 4),
      ...(parsed.data.author ? { author: parsed.data.author } : {}),
    };
  } catch {
    return;
  }
}

function rootId(event: NostrWireEvent): string | undefined {
  const refs = event.tags.filter((t) => t[0] === 'e');
  const roots = refs.filter((t) => t[3] === 'root');
  if (roots.length === 1) return roots[0]?.[1];
  // Older clients use positional e tags; never interpret a marked reply as a room.
  if (!roots.length && refs.every((t) => !t[3])) return refs[0]?.[1];
}

function verified(event: NostrWireEvent): boolean {
  return (
    event.tags.length <= 128 &&
    event.content.length <= 16_384 &&
    Number.isSafeInteger(event.created_at) &&
    event.created_at >= 0 &&
    event.created_at <= Date.now() / 1000 + 300 &&
    verifyEvent(event)
  );
}

export function readPublicRoomMessage(
  event: NostrWireEvent,
  roomId: string,
): PublicRoomMessage | undefined {
  if (
    event.kind !== 42 ||
    !event.content.trim() ||
    event.content.length > PUBLIC_ROOM_MESSAGE_LIMIT ||
    rootId(event) !== roomId ||
    !verified(event)
  )
    return;
  const replyTo = event.tags.find((t) => t[0] === 'e' && t[3] === 'reply')?.[1];
  return {
    id: event.id,
    roomId,
    pubkey: event.pubkey,
    createdAt: event.created_at,
    content: event.content,
    ...(replyTo && HEX.test(replyTo) ? { replyTo } : {}),
  };
}

export function buildPublicRoomMessage(
  roomId: string,
  relay: string,
  text: string,
  identity: NostrIdentity,
  reply?: PublicRoomMessage,
): NostrWireEvent {
  const content = text.trim();
  if (
    !HEX.test(roomId) ||
    !publicRoomRelay(relay, true) ||
    !content ||
    content.length > PUBLIC_ROOM_MESSAGE_LIMIT ||
    (reply && (reply.roomId !== roomId || !HEX.test(reply.id) || !HEX.test(reply.pubkey)))
  ) {
    throw new Error('Invalid public room message.');
  }
  const tags = [['e', roomId, relay, 'root']];
  if (reply) tags.push(['e', reply.id, relay, 'reply'], ['p', reply.pubkey, relay]);
  return finalizeEvent(
    { kind: 42, content, tags, created_at: Math.floor(Date.now() / 1000) },
    identity.privateKey,
  );
}

function nameFrom(event: NostrWireEvent): string | undefined {
  try {
    const name: unknown = JSON.parse(event.content)?.name;
    return typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : undefined;
  } catch {
    return;
  }
}

export interface PublicRoomView {
  name: string;
  messages: readonly PublicRoomMessage[];
}

export function watchPublicRoom(
  client: NostrClient,
  link: PublicRoomLink,
  relay: string,
  update: (view: PublicRoomView) => void,
  failed: (reason: string) => void,
): { close(): void; acknowledged(event: NostrWireEvent): void } {
  let closed = false,
    found = false;
  let name = 'Public room',
    metadataAt = -1,
    metadataId = '';
  let messages: PublicRoomMessage[] = [];
  const subs: NostrSubscription[] = [];
  const stop = () => {
    closed = true;
    clearTimeout(timeout);
    for (const sub of subs) sub.close();
  };
  const unavailable = (reason: string) => {
    if (!closed) {
      stop();
      failed(reason);
    }
  };
  const timeout = setTimeout(
    () => unavailable('Could not verify this room on the selected relay.'),
    12_000,
  );
  const paused = () => unavailable('Room updates paused. Reconnect to this relay.');
  function acceptMessage(event: NostrWireEvent) {
    if (closed || !found) return;
    const message = readPublicRoomMessage(event, link.id);
    if (!message || messages.some((m) => m.id === message.id)) return;
    messages = [...messages, message]
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .slice(-HISTORY_LIMIT);
    update({ name, messages });
  }
  subs.push(
    client.subscribe(
      [relay],
      { ids: [link.id], kinds: [40], limit: 1 },
      (event) => {
        if (
          closed ||
          found ||
          event.kind !== 40 ||
          event.id !== link.id ||
          (link.author && event.pubkey !== link.author) ||
          !verified(event)
        )
          return;
        found = true;
        clearTimeout(timeout);
        name = nameFrom(event) || name;
        update({ name, messages });
        subs.push(
          client.subscribe(
            [relay],
            { kinds: [41], authors: [event.pubkey], '#e': [link.id], limit: 1 },
            (meta) => {
              if (
                closed ||
                meta.kind !== 41 ||
                meta.pubkey !== event.pubkey ||
                rootId(meta) !== link.id ||
                !verified(meta)
              )
                return;
              if (
                meta.created_at < metadataAt ||
                (meta.created_at === metadataAt && meta.id >= metadataId)
              )
                return;
              const latest = nameFrom(meta);
              if (latest) {
                name = latest;
                metadataAt = meta.created_at;
                metadataId = meta.id;
                update({ name, messages });
              }
            },
          ),
        );
        subs.push(
          client.subscribe(
            [relay],
            { kinds: [42], '#e': [link.id], limit: HISTORY_LIMIT },
            acceptMessage,
            { onClose: paused },
          ),
        );
      },
      {
        onClose: () => {
          if (!found) unavailable('Could not verify this room on the selected relay.');
        },
      },
    ),
  );
  return { close: stop, acknowledged: acceptMessage };
}
