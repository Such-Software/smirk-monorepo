import assert from 'node:assert/strict';
import test from 'node:test';
import { finalizeEvent, generateSecretKey, verifyEvent } from 'nostr-tools/pure';
import { neventEncode, noteEncode, npubEncode } from 'nostr-tools/nip19';
import { WebSocketServer } from 'ws';
import { NostrClient } from '../client';
import { nostrIdentityFromPrivkey } from '../identity';
import {
  buildPublicRoomMessage,
  parsePublicRoomLink,
  publicRoomRelay,
  readPublicRoomMessage,
  watchPublicRoom,
} from '../public-room';

const create = (kind: number, content: string, tags: string[][], secret = generateSecretKey()) =>
  finalizeEvent({ kind, content, tags, created_at: Math.floor(Date.now() / 1000) }, secret);

test('explicit room links accept event pointers and discard unreviewable relay hints', () => {
  const root = create(40, '{}', []);
  assert.equal(parsePublicRoomLink('nostr:' + noteEncode(root.id))?.id, root.id);
  const link = neventEncode({
    id: root.id,
    author: root.pubkey,
    kind: 40,
    relays: ['wss://room.example', 'ws://unreviewed.example', 'wss://room.example/?token=fake'],
  });
  assert.deepEqual(parsePublicRoomLink(link), {
    id: root.id,
    author: root.pubkey,
    relays: ['wss://room.example/'],
  });
  assert.equal(parsePublicRoomLink(neventEncode({ id: root.id, kind: 42 })), undefined);
  assert.equal(parsePublicRoomLink(npubEncode(root.pubkey)), undefined);
  assert.equal(publicRoomRelay('ws://127.0.0.1/', true), 'ws://127.0.0.1/');
});

test('signed channel replies bind the root, parent and author', () => {
  const root = create(40, '{}', []);
  const other = create(40, '{}', []);
  const identity = nostrIdentityFromPrivkey(generateSecretKey());
  const message = buildPublicRoomMessage(root.id, 'wss://room.example/', 'first', identity);
  const parent = readPublicRoomMessage(message, root.id)!;
  const reply = buildPublicRoomMessage(root.id, 'wss://room.example/', 'reply', identity, parent);
  assert.ok(verifyEvent(reply));
  assert.deepEqual(reply.tags, [
    ['e', root.id, 'wss://room.example/', 'root'],
    ['e', message.id, 'wss://room.example/', 'reply'],
    ['p', identity.pubkeyHex, 'wss://room.example/'],
  ]);
  assert.equal(readPublicRoomMessage(reply, root.id)?.replyTo, message.id);
  assert.throws(() =>
    buildPublicRoomMessage(other.id, 'wss://room.example/', 'wrong room', identity, parent),
  );
  assert.equal(
    readPublicRoomMessage(
      create(42, 'mixed', [
        ['e', other.id, '', 'root'],
        ['e', root.id, '', 'reply'],
      ]),
      root.id,
    ),
    undefined,
  );
  assert.equal(
    readPublicRoomMessage(
      create(42, 'mixed', [
        ['e', root.id, '', 'root'],
        ['e', other.id, '', 'root'],
      ]),
      root.id,
    ),
    undefined,
  );
  assert.equal(
    readPublicRoomMessage({ ...JSON.parse(JSON.stringify(message)), sig: '00'.repeat(64) }, root.id),
    undefined,
  );
});

test('one loopback relay serves verified channel metadata and receives the signed reply', async (t) => {
  const ws = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve, reject) => {
    ws.once('listening', resolve);
    ws.once('error', reject);
  });
  const addr = ws.address();
  assert.ok(addr && typeof addr !== 'string');
  const relay = 'ws://127.0.0.1:' + addr.port + '/';
  const creator = nostrIdentityFromPrivkey(generateSecretKey()),
    reader = nostrIdentityFromPrivkey(generateSecretKey());
  const root = create(40, '{"name":"Original"}', [], creator.privateKey);
  const other = create(40, '{}', []);
  const incoming = buildPublicRoomMessage(root.id, relay, 'hello', creator);
  const legitimate = create(
    41,
    '{"name":"Renamed","relays":["wss://unrequested.invalid/"]}',
    [['e', root.id, relay, 'root']],
    creator.privateKey,
  );
  const fake = create(41, '{"name":"Other signer"}', [['e', root.id, relay, 'root']]);
  const wrong = create(42, 'do not display', [
    ['e', other.id, relay, 'root'],
    ['e', root.id, relay, 'reply'],
  ]);
  const writes: string[] = [];
  ws.on('connection', (socket) =>
    socket.on('message', (bytes) => {
      const [type, id, filter] = JSON.parse(bytes.toString());
      if (type === 'EVENT') {
        assert.ok(verifyEvent(id));
        writes.push(id.id);
        socket.send(JSON.stringify(['OK', id.id, true, '']));
        return;
      }
      if (type !== 'REQ') return;
      const batch =
        filter.kinds[0] === 40
          ? [root]
          : filter.kinds[0] === 41
            ? [fake, legitimate]
            : [wrong, incoming, incoming];
      for (const event of batch) socket.send(JSON.stringify(['EVENT', id, event]));
      socket.send(JSON.stringify(['EOSE', id]));
    }),
  );
  const client = new NostrClient();
  t.after(() => {
    client.close();
    for (const socket of ws.clients) socket.terminate();
    ws.close();
  });
  let room: ReturnType<typeof watchPublicRoom>;
  const messages = await new Promise<readonly ReturnType<typeof readPublicRoomMessage>[]>(
    (resolve, reject) => {
      const failTimer = setTimeout(() => reject(new Error('verified history not received')), 4000);
      room = watchPublicRoom(
        client,
        { id: root.id, relays: [relay] },
        relay,
        (view) => {
          if (view.name === 'Renamed' && view.messages.length) {
            clearTimeout(failTimer);
            resolve(view.messages);
          }
        },
        (reason) => {
          clearTimeout(failTimer);
          reject(new Error(reason));
        },
      );
    },
  );
  t.after(() => room.close());
  assert.deepEqual(
    messages.map((m) => m?.content),
    ['hello'],
  );
  const reply = buildPublicRoomMessage(root.id, relay, 'loopback reply', reader, messages[0]!);
  await client.publish([relay], reply);
  assert.deepEqual(writes, [reply.id]);
});
