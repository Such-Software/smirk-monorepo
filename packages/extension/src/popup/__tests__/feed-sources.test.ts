import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateSecretKey, finalizeEvent, getPublicKey } from 'nostr-tools/pure';
import { npubEncode } from 'nostr-tools/nip19';
import {
  readFeed,
  sourceId,
  defaultFeeds,
  changeFeeds,
  parseFeeds,
  feedScopeKey,
  fetchReadFeed,
} from '../feed-sources';

test('user-added read sources stay scoped, bounded, removable and independently selectable', () => {
  const a = readFeed('wss://EXAMPLE.org', '#smirk');
  const b = readFeed('wss://example.org/', npubEncode(getPublicKey(generateSecretKey())));
  for (const bad of [
    'http://example.org',
    'ws://example.org',
    'wss://user@example.org',
    'wss://example.org?r=1',
    'wss://example.org/#secret',
  ])
    assert.throws(() => readFeed(bad));
  assert.throws(() => readFeed('wss://example.org', 'not a key or tag'));
  assert.notEqual(feedScopeKey('a', 'x', 'flat'), feedScopeKey('a', 'y', 'flat'));
  assert.notEqual(feedScopeKey('a', 'x', 'flat'), feedScopeKey('b', 'x', 'flat'));
  let list = changeFeeds(defaultFeeds, { add: a });
  list = changeFeeds(list, { add: a });
  list = changeFeeds(list, { add: b });
  assert.deepEqual(parseFeeds(JSON.parse(JSON.stringify(list))), list);
  assert.equal(list.sources.length, 2);
  list = changeFeeds(list, { select: sourceId(a) });
  list = changeFeeds(list, { remove: sourceId(a) });
  assert.equal(list.selected, 'community');
  assert.deepEqual(list.sources, [b]);
});
test('bounded user read returns matching signed notes on EOSE, and disconnection stays unknown', async (t) => {
  const secret = generateSecretKey();
  const event = (tags: string[][]) =>
    finalizeEvent({ kind: 1, created_at: 1, tags, content: 'test' }, secret);
  const host = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  const sockets: Socket[] = [];
  class Socket {
    constructor(readonly url: string) {
      sockets.push(this);
    }
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: () => void;
    sent: string[] = [];
    close() {}
    send(value: string) {
      this.sent.push(value);
    }
  }
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: Socket });
  t.after(() => {
    if (host) Object.defineProperty(globalThis, 'WebSocket', host);
    else Reflect.deleteProperty(globalThis, 'WebSocket');
  });
  const start = () =>
    fetchReadFeed(readFeed('wss://relay.example', '#topic'), new AbortController().signal);
  const reading = start(),
    socket = sockets[0]!;
  socket.onopen!();
  const [, id, filter] = JSON.parse(socket.sent[0]!);
  assert.deepEqual(filter, { kinds: [1], limit: 50, '#t': ['topic'] });
  const good = event([['t', 'topic']]),
    wrong = event([['t', 'other']]);
  for (const note of [wrong, { ...good, content: 'changed' }, good, good])
    socket.onmessage!({ data: JSON.stringify(['EVENT', id, note]) });
  socket.onmessage!({ data: JSON.stringify(['EOSE', id]) });
  assert.deepEqual(
    (await reading).map((n) => n.id),
    [good.id],
  );
  const failed = start();
  sockets[1]!.onclose!();
  await assert.rejects(failed, /Could not read/);
});

test('personal read propagates a refused desktop Tor route without opening another connection', async () => {
  const { setWebSocketRoute } = await import('../../../../desktop/src/websocket-switch');
  const { refusedWebSocket } = await import('../../../../desktop/src/private-transport-ws');
  const routed: string[] = [];
  setWebSocketRoute((relay) => {
    routed.push(relay);
    return refusedWebSocket(relay);
  });
  try {
    const source = readFeed('wss://personal.example');
    await assert.rejects(fetchReadFeed(source, new AbortController().signal), /Could not read/);
    assert.deepEqual(routed, [source.relay]);
  } finally {
    setWebSocketRoute(null);
  }
});
