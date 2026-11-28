import "./_chrome-stub";
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateSecretKey, verifyEvent } from 'nostr-tools/pure';
import { api, NostrClient, NostrNotes, nostrIdentityFromPrivkey } from '@smirk/core';
import { publishReviewedNote } from '../feed-publish';
import { publishNip05Profile } from '../nostr-link';

test('notes sign only for the reviewed destination and reject a denied, failed or stale operation', async (t) => {
  const identity = nostrIdentityFromPrivkey(generateSecretKey());
  const destination = 'wss://operator.example/';
  const client = new NostrClient();
  const notes = new NostrNotes(client);
  let mode = 'active';
  let writes = 0;
  t.mock.method(client, 'publish', async (relays, event) => {
    assert.deepEqual(relays, [destination]);
    assert.equal(event.pubkey, identity.pubkeyHex);
    assert.equal(verifyEvent(event), true);
    writes++;
    if (mode === 'failed') throw Error('relay declined');
    if (mode === 'late') mode = 'changed';
  });
  const post = () =>
    publishReviewedNote({
      body: 'a note',
      identity,
      destination,
      notes,
      authorize: async (text) => {
        assert.ok(text.includes(identity.npub) && text.includes(destination));
        if (mode === 'denied') throw Error('denied');
      },
      current: () => {
        if (mode === 'changed') throw Error('context changed');
      },
    });
  for (mode of ['denied', 'changed']) await assert.rejects(post);
  assert.equal(writes, 0);
  for (mode of ['failed', 'late']) await assert.rejects(post);
  assert.equal(writes, 2);
  mode = 'active';
  assert.equal((await post()).content, 'a note');
});

test('profile needs complete history at the reviewed relay before sending there', async (t) => {
  const identity = nostrIdentityFromPrivkey(generateSecretKey());
  const relay = 'wss://profile.example/';
  const target = { relay, description: 'test', current: () => {} };
  let failHistory = false,
    writes = 0;
  t.mock.method(api, 'getMySmirkUsername', async () => ({ status: 200, data: 'test' }));
  t.mock.method(NostrClient.prototype, 'publish', async (relays, event) => {
    assert.deepEqual(relays, [relay]);
    assert.equal(verifyEvent(event), true);
    assert.equal(JSON.parse(event.content).name, 'test');
    writes++;
  });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  class Socket {
    onopen?: () => void;
    onmessage?: (evt: { data: string }) => void;
    onclose?: () => void;
    constructor(url: string) {
      assert.equal(url, relay);
      queueMicrotask(() => this.onopen?.());
    }
    send(request: string) {
      const [, id, filter] = JSON.parse(request);
      assert.deepEqual(filter, { kinds: [0], authors: [identity.pubkeyHex], limit: 1 });
      queueMicrotask(() =>
        failHistory ? this.onclose?.() : this.onmessage?.({ data: JSON.stringify(['EOSE', id]) }),
      );
    }
    close() {}
  }
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: Socket });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'WebSocket', original);
    else Reflect.deleteProperty(globalThis, 'WebSocket');
  });
  failHistory = true;
  assert.equal((await publishNip05Profile(identity, target)).ok, false);
  assert.equal(writes, 0);
  failHistory = false;
  assert.equal((await publishNip05Profile(identity, target)).ok, true);
  assert.equal(writes, 1);
});
