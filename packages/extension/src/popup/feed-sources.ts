import {
  decodeNpub,
  toDisplayNote,
  type DisplayNote,
  type NostrFilter,
  type NostrWireEvent,
} from '@smirk/core';
import { bytesToHex } from '@noble/hashes/utils';

export interface ReadFeed {
  readonly relay: string;
  readonly filter: string;
}
export interface FeedPreferences {
  readonly sources: ReadFeed[];
  readonly selected: string;
}
export const homeFeed = 'community';
export const defaultFeeds: FeedPreferences = { sources: [], selected: homeFeed };
export const sourceId = (source: ReadFeed) => JSON.stringify([source.relay, source.filter]);
export const feedScopeKey = (wallet: string, backend: string, style: string) =>
  'feed.sources.v1.' + JSON.stringify([wallet, backend, style]);

export function readFeed(relay: string, filter = ''): ReadFeed {
  if (relay.length > 2048) throw Error('Relay URL is too long.');
  let url: URL;
  try {
    url = new URL(relay.trim());
  } catch {
    throw Error('Enter a valid wss:// relay URL.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'wss:' && !(url.protocol === 'ws:' && local)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error('Use a secure relay URL without credentials, a query or a fragment.');
  const normalized = filter.trim();
  if (normalized && !/^#[\p{L}\p{N}_-]{1,64}$/u.test(normalized)) {
    try {
      if (decodeNpub(normalized).length !== 32) throw Error('Invalid public key length.');
    } catch {
      throw Error('Enter a #hashtag or an npub public key.');
    }
  }
  return { relay: url.href, filter: normalized };
}

export function parseFeeds(value: unknown): FeedPreferences {
  if (value == null) return defaultFeeds;
  const saved = value as FeedPreferences;
  if (!Array.isArray(saved.sources) || saved.sources.length > 12)
    throw Error('Saved feeds could not be read.');
  const sources = saved.sources.map((entry) => readFeed(entry.relay, entry.filter));
  return {
    sources,
    selected: sources.some((source) => sourceId(source) === saved.selected)
      ? saved.selected
      : homeFeed,
  };
}

export type FeedChoice = { add: ReadFeed } | { remove: string } | { select: string };
export function changeFeeds(current: FeedPreferences, action: FeedChoice): FeedPreferences {
  if ('add' in action) {
    const feed = readFeed(action.add.relay, action.add.filter),
      selected = sourceId(feed);
    if (current.sources.some((source) => sourceId(source) === selected))
      return { ...current, selected };
    if (current.sources.length >= 12) throw Error('Remove a saved feed before adding another.');
    return { sources: [...current.sources, feed], selected };
  }
  if ('remove' in action)
    return {
      sources: current.sources.filter((source) => sourceId(source) !== action.remove),
      selected: current.selected === action.remove ? homeFeed : current.selected,
    };
  if (
    action.select !== homeFeed &&
    !current.sources.some((source) => sourceId(source) === action.select)
  )
    throw Error('That feed is no longer saved.');
  return { ...current, selected: action.select };
}

type Storage = {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T): Promise<void>;
};
export async function persistFeedChoice(
  storage: Storage,
  key: string,
  action: FeedChoice,
): Promise<FeedPreferences> {
  return navigator.locks.request(key, async () => {
    const result = changeFeeds(parseFeeds(await storage.get(key)), action);
    await storage.set(key, result);
    return result;
  });
}

/** A bounded read finishes only on the chosen relay's EOSE for this subscription. */
export function fetchReadFeed(source: ReadFeed, signal: AbortSignal, openSocket?: (relay: string) => WebSocket): Promise<DisplayNote[]> {
  const { relay, filter } = readFeed(source.relay, source.filter);
  signal.throwIfAborted();
  const author = filter && !filter.startsWith('#') ? bytesToHex(decodeNpub(filter)) : null;
  const hashtag = filter.startsWith('#') ? filter.slice(1) : null;
  const limit = 50;
  const notes = new Map<string, DisplayNote>();
  const query = {
    kinds: [1],
    limit,
    ...(author ? { authors: [author] } : {}),
    ...(hashtag ? { '#t': [hashtag] } : {}),
  };
  return readRelaySnapshot(relay, query, signal, (event) => {
    if (notes.size >= limit) return;
    const note = toDisplayNote(event);
    if (
      note &&
      (!author || author === note.pubkeyHex) &&
      (!hashtag || note.tags.some((t) => t[0] === 't' && t[1] === hashtag))
    )
      notes.set(note.id, note);
  }, openSocket).then(() => [...notes.values()].sort((a, b) => b.createdAt - a.createdAt));
}

/** Use the shell's routed WebSocket. A transport error must never retry directly. */
export function readRelaySnapshot(
  relay: string,
  query: NostrFilter,
  signal: AbortSignal,
  onEvent: (event: NostrWireEvent) => void,
  openSocket: (relay: string) => WebSocket = url => new WebSocket(url),
): Promise<void> {
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const socket = openSocket(relay);
    let finished = false,
      size = 0,
      count = 0;
    function finish(error?: Error) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      socket.close();
      if (error) reject(error);
      else resolve();
    }
    const abort = () => finish(new Error('Relay read canceled.'));
    const timeout = setTimeout(
      () => finish(Error('The relay did not finish the request.')),
      10_000,
    );
    signal.addEventListener('abort', abort, { once: true });
    socket.onerror = socket.onclose = () =>
      finish(Error('Could not read this relay. Try refreshing.'));
    socket.onopen = () => {
      try {
        socket.send(JSON.stringify(['REQ', id, query]));
      } catch {
        finish(Error('Could not request relay history.'));
      }
    };
    socket.onmessage = ({ data }) => {
      if (
        typeof data !== 'string' ||
        data.length > 65536 ||
        (size += data.length) > 1048576 ||
        ++count > 256
      ) {
        finish(Error('Relay response exceeded the read limit.'));
        return;
      }
      try {
        const frame: unknown = JSON.parse(data);
        if (!Array.isArray(frame) || frame[1] !== id) return;
        if (frame[0] === 'EOSE' && frame.length === 2) {
          finish();
          return;
        }
        if (frame[0] === 'CLOSED') {
          finish(Error('The relay declined this request.'));
          return;
        }
        if (frame[0] === 'EVENT' && frame[2] && typeof frame[2] === 'object') onEvent(frame[2]);
      } catch {
        /* Ignore malformed events. Only this subscription's EOSE proves completion. */
      }
    };
  });
}
