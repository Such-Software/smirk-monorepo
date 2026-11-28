import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateSecretKey } from 'nostr-tools';
import { nostrIdentityFromPrivkey } from '../identity';
import { JoinedRoomStore, joinedRoomKey } from '../joined-rooms';
import { InMemoryStorage } from '../../state/platform';
const relay = 'wss://relay.example/',
  a = 'a'.repeat(64),
  b = 'b'.repeat(64);
test('local memberships, relay choice, read position and encrypted drafts reopen only for their owner', async () => {
  const storage = new InMemoryStorage(),
    identity = nostrIdentityFromPrivkey(generateSecretKey());
  const open = (backend = 'backend') => new JoinedRoomStore(storage, identity, 'wallet', backend);
  const store = open(),
    key = joinedRoomKey({ id: a, relay });
  await Promise.all([
    store.join({ id: a, relays: [relay] }, relay),
    open().join({ id: b, relays: [relay] }, relay),
  ]);
  await store.select(key);
  await store.readThrough(key, 'Meeting', 12);
  await store.readThrough(key, 'Meeting', 4);
  await store.saveDraft(key, { body: 'Unsent private text', replyId: b });
  const restored = await open().directory();
  assert.equal(restored.rooms.length, 2);
  assert.equal(restored.open, key);
  assert.equal(restored.rooms.find((r) => r.id === a)?.lastRead, 12);
  assert.equal((await open().draft(key)).body, 'Unsent private text');
  assert.doesNotMatch((await storage.get<string>(store.key)) ?? '', /Meeting|relay.example/);
  assert.doesNotMatch((await storage.get<string>(store.key + '.' + key)) ?? '', /Unsent private text/);
  assert.equal((await open('other-backend').directory()).rooms.length, 0);
  const other = new JoinedRoomStore(
    storage,
    nostrIdentityFromPrivkey(generateSecretKey()),
    'wallet',
    'backend',
  );
  assert.equal((await other.directory()).rooms.length, 0);
  await store.leave(key);
  await assert.rejects(store.saveDraft(key, { body: 'late draft', replyId: '' }));
  assert.equal((await open().draft(key)).body, '');
  assert.equal((await open().directory()).open, null);
});

test('refresh retains exact equal-time unread proof until that event is visibly read', async () => {
  const storage = new InMemoryStorage(),
    store = new JoinedRoomStore(
      storage,
      nostrIdentityFromPrivkey(generateSecretKey()),
      'wallet',
      'backend',
    );
  const key = joinedRoomKey({ id: a, relay }),
    signal = new AbortController().signal;
  await store.join({ id: a, relays: [relay] }, relay);
  await store.readThrough(key, 'Room', 10, [{ id: a, createdAt: 10 }]);
  await store.select(null);
  let directory = await store.recordUpdates(
    key,
    [
      { id: a, createdAt: 10 },
      { id: b, createdAt: 10 },
    ],
    signal,
  );
  assert.deepEqual(directory.rooms[0]?.unread, [b]);
  assert.equal(directory.rooms[0]?.lastRead, 10);
  directory = await store.readThrough(key, 'Room', 11, [{ id: 'c'.repeat(64), createdAt: 11 }]);
  assert.deepEqual(directory.rooms[0]?.unread, [b]);
  directory = await store.readThrough(key, 'Room', 11, [{ id: b, createdAt: 10 }]);
  assert.deepEqual(directory.rooms[0]?.unread, []);
  const ties = Array.from({ length: 10 }, (_, i) => ({
    id: i.toString(16).padStart(64, '0'),
    createdAt: 20,
  }));
  await store.readThrough(key, 'Room', 20, ties);
  directory = await store.recordUpdates(key, [{ id: b, createdAt: 20 }], signal);
  assert.deepEqual(directory.rooms[0]?.unread, []);
});
