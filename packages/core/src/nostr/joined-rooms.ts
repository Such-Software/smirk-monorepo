import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import type { PlatformStorage } from '../state/platform';
import type { NostrIdentity } from './identity';
import { nip44Encrypt, nip44Decrypt } from './nip07';
import { PUBLIC_ROOM_MESSAGE_LIMIT, publicRoomRelay, type PublicRoomLink } from './public-room';

export interface JoinedRoom {
  id: string;
  relay: string;
  author?: string;
  name: string;
  lastRead: number;
  readIds?: string[];
  tiesUnknown?: boolean;
  unread?: string[];
  checkedAt?: number;
}
export interface RoomDirectory {
  rooms: JoinedRoom[];
  open: string | null;
}
export interface RoomDraft {
  body: string;
  replyId: string;
}
const hex = /^[0-9a-f]{64}$/;
const digest = (value: string) => bytesToHex(sha256(utf8ToBytes(value)));
export const joinedRoomKey = (room: Pick<JoinedRoom, 'id' | 'relay'>) =>
  digest(JSON.stringify([room.id, room.relay]));
const empty = (): RoomDirectory => ({ rooms: [], open: null });

/** Device-local encrypted membership and unsent text. No relay reads occur here. */
export class JoinedRoomStore {
  readonly key: string;
  constructor(
    private storage: PlatformStorage,
    private identity: NostrIdentity,
    fingerprint: string,
    backend: string,
  ) {
    this.key =
      'smirk.joined-rooms.v1.' + digest(JSON.stringify([fingerprint, backend, identity.pubkeyHex]));
  }
  private async read<T>(key: string, fallback: T): Promise<T> {
    const value = await this.storage.get<string>(key);
    if (value === null) return fallback;
    const envelope = JSON.parse(nip44Decrypt(this.identity, this.identity.pubkeyHex, value));
    if (envelope.key !== key) throw Error('Saved room data belongs to another conversation.');
    return envelope.data;
  }
  private write(key: string, data: unknown) {
    return this.storage.set(
      key,
      nip44Encrypt(this.identity, this.identity.pubkeyHex, JSON.stringify({ key, data })),
    );
  }
  directory() {
    return this.read(this.key, empty());
  }
  private async change(f: (directory: RoomDirectory) => void | Promise<void>): Promise<RoomDirectory> {
    return navigator.locks.request(this.key, async () => {
      const directory = await this.directory(),
        previous = JSON.stringify(directory);
      await f(directory);
      if (JSON.stringify(directory) !== previous) await this.write(this.key, directory);
      return directory;
    });
  }
  join(link: PublicRoomLink, relay: string) {
    if (
      !hex.test(link.id) ||
      (link.author && !hex.test(link.author)) ||
      publicRoomRelay(relay, true) !== relay
    )
      throw Error('Invalid public room.');
    return this.change((d) => {
      let room = d.rooms.find((r) => r.id === link.id && r.relay === relay);
      if (!room) {
        if (d.rooms.length >= 24) throw Error('Leave a room before joining another.');
        room = {
          id: link.id,
          relay,
          name: '',
          lastRead: 0,
          ...(link.author ? { author: link.author } : {}),
        };
        d.rooms.push(room);
      } else if (link.author) {
        if (room.author && room.author !== link.author)
          throw Error('The saved room author differs from this link.');
        room.author = link.author;
      }
      d.open = joinedRoomKey(room);
    });
  }
  select(key: string | null) {
    return this.change((d) => {
      if (key && !d.rooms.some((r) => joinedRoomKey(r) === key)) throw Error('Room membership changed.');
      d.open = key;
    });
  }
  readThrough(
    key: string,
    name: string,
    timestamp: number,
    visible: { id: string; createdAt: number }[] = [],
  ) {
    return this.change((d) => {
      const room = d.rooms.find((r) => joinedRoomKey(r) === key);
      if (!room) return;
      room.name = name.slice(0, 80);
      const prior = room.lastRead;
      room.lastRead = Math.max(prior, timestamp);
      const seen = visible.filter((e) => hex.test(e.id));
      if (room.lastRead > prior || seen.some((e) => e.createdAt === room.lastRead)) {
        const same = room.lastRead === prior;
        const ids = [
          ...new Set([
            ...(same ? (room.readIds ?? []) : []),
            ...seen.filter((e) => e.createdAt === room.lastRead).map((e) => e.id),
          ]),
        ];
        // Once the bounded tie set fills, classify further equal-time events as unknown.
        room.tiesUnknown =
          (same && (room.tiesUnknown === true || (prior > 0 && !room.readIds))) || ids.length > 8;
        room.readIds = ids.slice(0, 8);
      }
      if (room.unread) room.unread = room.unread.filter((id) => !seen.some((e) => e.id === id));
    });
  }
  recordUpdates(key: string, messages: { id: string; createdAt: number }[], signal: AbortSignal) {
    return this.change((d) => {
      signal.throwIfAborted();
      const room = d.rooms.find((r) => joinedRoomKey(r) === key);
      if (!room || d.open === key) return;
      const newer = messages.filter(
        (e) =>
          hex.test(e.id) &&
          (e.createdAt > room.lastRead ||
            (e.createdAt === room.lastRead &&
              room.readIds &&
              !room.tiesUnknown &&
              !room.readIds.includes(e.id))),
      );
      room.unread = [...new Set([...(room.unread ?? []), ...newer.map((e) => e.id)])].slice(0, 4);
      room.checkedAt = Date.now();
    });
  }
  async leave(key: string) {
    return this.change(async (d) => {
      await this.storage.remove(this.key + '.' + key);
      d.rooms = d.rooms.filter((r) => joinedRoomKey(r) !== key);
      if (d.open === key) d.open = null;
    });
  }
  draft(key: string) {
    return this.read<RoomDraft>(this.key + '.' + key, { body: '', replyId: '' });
  }
  saveDraft(key: string, draft: RoomDraft) {
    if (
      !hex.test(key) ||
      draft.body.length > PUBLIC_ROOM_MESSAGE_LIMIT ||
      (draft.replyId && !hex.test(draft.replyId))
    )
      throw Error('Invalid room draft.');
    return this.change(async (directory) => {
      if (!directory.rooms.some((room) => joinedRoomKey(room) === key))
        throw Error('This room has been left.');
      await this.write(this.key + '.' + key, draft);
    }).then(() => undefined);
  }
}
