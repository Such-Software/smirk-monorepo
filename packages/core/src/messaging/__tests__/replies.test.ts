import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRumor, createSeal } from 'nostr-tools/nip59';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';
import { npubEncode } from 'nostr-tools/nip19';
import type { SimplePool } from 'nostr-tools/pool';
import { NostrMessagingProvider, wrapToDirectMessage } from '../nostr';
import { normalizeDmNip05, verifyDmSenderName, dmReplyParent } from '../sender';
import { dmRelayPowBits, sendDm } from '../dm';
import { initSmirkMessaging, messagingProvider, setMessagingProvider } from '../registry';
import { wrapSealWithPow } from '../../nostr/pow-wrap';
import type { MessagingProvider } from '../provider';

const identity = () => {
  const privateKey = generateSecretKey(); const pubkeyHex = getPublicKey(privateKey);
  return { account: -1, privateKey, pubkeyHex, npub: npubEncode(pubkeyHex) };
};
const alice = identity(); const bob = identity();
const HOME = 'wss://home.example/'; const FOREIGN = 'wss://foreign.example/';
const parent = 'ab'.repeat(32);
type Pool = Pick<SimplePool, 'publish' | 'querySync' | 'subscribeMany' | 'close'>;
function pool(publish: Pool['publish'], querySync: Pool['querySync'] = async () => []): Pool {
  return { publish, querySync, close() {}, subscribeMany() { throw new Error('not used'); } };
}

test('reply metadata and sender copy are encrypted and retain one recomputed rumor id', async () => {
  const publications: { relays: string[]; event: Parameters<Pool['publish']>[1] }[] = [];
  const provider = new NostrMessagingProvider(pool((relays, event) => {
    publications.push({ relays, event }); return relays.map(() => Promise.resolve('ok'));
  }));
  const result = await provider.sendDm({ identity: alice, recipientPubkeyHex: bob.pubkeyHex,
    text: 'a reply', relays: [FOREIGN], senderRelays: [HOME], replyToId: parent, senderNip05: 'alice@home.example' });
  assert.equal(result.senderCopyStored, true);
  const received = wrapToDirectMessage(publications[0]!.event, bob.privateKey)!;
  const sent = wrapToDirectMessage(publications[1]!.event, alice.privateKey)!;
  assert.equal(received.text, 'a reply'); assert.equal(received.replyToId, parent);
  assert.match(received.rumorId!, /^[0-9a-f]{64}$/);
  assert.equal(sent.rumorId, received.rumorId);
  assert.equal(received.senderNip05, 'alice@home.example');
  assert.equal(sent.recipientPubkeyHex, bob.pubkeyHex);
  assert.deepEqual(publications[0]!.relays, [FOREIGN]); assert.deepEqual(publications[1]!.relays, [HOME]);
  assert.equal(wrapToDirectMessage(publications[0]!.event, alice.privateKey), null);
  assert.equal(wrapToDirectMessage(publications[1]!.event, bob.privateKey), null);
  for (const { event } of publications) {
    assert.ok(!event.tags.some((tag) => ['e', 'nip05'].includes(tag[0]!)), 'private metadata is not in outer tags');
    assert.ok(!event.content.includes('alice@home.example'));
  }
});

test('home acknowledgement cannot mask recipient rejection', async () => {
  const contacted: string[] = [];
  const provider = new NostrMessagingProvider(pool((relays) => relays.map((relay) => {
    contacted.push(relay); return relay === HOME ? Promise.resolve('ok') : Promise.reject(new Error('pow: insufficient work'));
  })));
  await assert.rejects(provider.sendDm({ identity: alice, recipientPubkeyHex: bob.pubkeyHex,
    text: 'hello', relays: [FOREIGN], senderRelays: [HOME] }), /insufficient work/);
  assert.deepEqual(contacted, [FOREIGN]);
});

test('failed sender copy reports accepted recipient delivery without throwing or resending', async () => {
  const contacted: string[] = [];
  const provider = new NostrMessagingProvider(pool((relays) => relays.map((relay) => {
    contacted.push(relay); return relay === FOREIGN ? Promise.resolve('ok') : Promise.reject(new Error('offline'));
  })));
  assert.equal((await provider.sendDm({ identity: alice, recipientPubkeyHex: bob.pubkeyHex,
    text: 'hello', relays: [FOREIGN], senderRelays: [HOME] })).senderCopyStored, false);
  assert.deepEqual(contacted, [FOREIGN, HOME]);
});

test('forged rumor identifiers remain readable but cannot supply reply references', () => {
  const rumor = createRumor({ kind: 14, content: 'legacy', tags: [['p', bob.pubkeyHex], ['e', parent]] }, alice.privateKey);
  rumor.id = 'ff'.repeat(32);
  const seal = createSeal(rumor, alice.privateKey, bob.pubkeyHex);
  const wrap = wrapSealWithPow(seal, bob.pubkeyHex, 0);
  const dm = wrapToDirectMessage(wrap, bob.privateKey)!;
  assert.equal(dm.text, 'legacy'); assert.equal(dm.id, wrap.id);
  assert.equal(dm.rumorId, undefined); assert.equal(dm.replyToId, undefined);
});

test('ambiguous parents and group messages cannot become two-party replies', () => {
  const open = (tags: string[][]) => wrapToDirectMessage(wrapSealWithPow(createSeal(createRumor({ kind: 14,
    content: 'hello', tags }, alice.privateKey), alice.privateKey, bob.pubkeyHex), bob.pubkeyHex, 0), bob.privateKey);
  assert.equal(open([['p', bob.pubkeyHex], ['e', parent], ['e', 'cd'.repeat(32)]])?.replyToId, undefined);
  assert.equal(open([['p', bob.pubkeyHex], ['p', identity().pubkeyHex]]), null);
  assert.equal(open([['p', identity().pubkeyHex]]), null);
});

test('foreign incoming hints do not trigger a fetch until explicitly allowed', async () => {
  let requests = 0;
  const fetchImpl: typeof fetch = async (_url, options) => {
    requests++; assert.equal(options?.credentials, 'omit'); assert.equal(options?.redirect, 'error');
    return new Response(JSON.stringify({ names: { alice: alice.pubkeyHex } }));
  };
  assert.equal(await verifyDmSenderName(alice.pubkeyHex, 'alice@foreign.example', { homeDomain: 'home.example', fetchImpl }), undefined);
  assert.equal(requests, 0);
  assert.equal(await verifyDmSenderName(alice.pubkeyHex, 'alice@foreign.example', { homeDomain: 'home.example', allowForeign: true, fetchImpl }), 'alice@foreign.example');
  assert.equal(requests, 1);
  assert.equal(await verifyDmSenderName(bob.pubkeyHex, 'alice@foreign.example', { homeDomain: 'home.example', allowForeign: true, fetchImpl }), undefined);
});

test('profile names require a valid signed profile by the exact sender', async () => {
  const spoofed = finalizeEvent({ kind: 0, content: JSON.stringify({ nip05: 'alice@home.example' }), tags: [], created_at: 100 }, bob.privateKey);
  const valid = finalizeEvent({ kind: 0, content: JSON.stringify({ nip05: 'alice@home.example' }), tags: [], created_at: 99 }, alice.privateKey);
  const provider = new NostrMessagingProvider(pool(() => [], async () => [spoofed, valid]));
  assert.equal(await provider.querySenderNip05({ pubkeyHex: alice.pubkeyHex, relays: [HOME] }), 'alice@home.example');
  const malformed = new NostrMessagingProvider(pool(() => [], async () => [{ ...valid, content: '{', sig: '0'.repeat(128) }]));
  assert.equal(await malformed.querySenderNip05({ pubkeyHex: alice.pubkeyHex, relays: [HOME] }), undefined);
});

test('malformed name hints cannot supply URL syntax or credential-bearing origins', () => {
  for (const value of ['alice@evil.example/path', 'alice@localhost:123', 'alice@x@y.example', 'alice@evil.example?x', 'alice@127.0.0.1', 'alice@foreign.example\n']) {
    assert.equal(normalizeDmNip05(value), undefined);
  }
});

test('recipient relay PoW is bounded and uses the maximum advertised requirement', async () => {
  const fetchImpl: typeof fetch = async (input, options) => {
    assert.equal(String(input), 'https://foreign.example/'); assert.equal(options?.credentials, 'omit');
    assert.equal(options?.headers && (options.headers as Record<string, string>).Accept, 'application/nostr+json');
    return new Response(JSON.stringify({ limitation: { min_pow_difficulty: 12 } }));
  };
  assert.equal(await dmRelayPowBits([FOREIGN], 8, fetchImpl), 12);
  await assert.rejects(dmRelayPowBits([FOREIGN], 0, async () => new Response('{"limitation":{"min_pow_difficulty":99}}')), /unsupported/);
});

test('a reply refuses a changed name-to-key binding before signing or relay metadata lookup', async () => {
  const previous = messagingProvider(); const previousFetch = globalThis.fetch;
  let sent = false; let lookups = 0;
  initSmirkMessaging({ relayUrl: HOME });
  globalThis.fetch = async () => { lookups++; return new Response(JSON.stringify({ names: { alice: bob.pubkeyHex } })); };
  setMessagingProvider({ queryDmRelayList: async () => [FOREIGN], sendDm: async () => { sent = true; } } as unknown as MessagingProvider);
  try {
    await assert.rejects(sendDm(alice, 'alice@foreign.example', 'reply', 0, undefined,
      { expectedRecipientPubkeyHex: alice.pubkeyHex, replyToId: parent }), /different key/);
    assert.equal(sent, false); assert.equal(lookups, 1);
  } finally { setMessagingProvider(previous); globalThis.fetch = previousFetch; }
});

test('malformed identity documents remain unverifiable without rejected promises', async () => {
  assert.equal(await verifyDmSenderName(alice.pubkeyHex, 'alice@home.example', { homeDomain: 'home.example',
    fetchImpl: async () => new Response('null') }), undefined);
});

test('revocation after recipient acceptance prevents signing or publishing a history copy', async () => {
  let active = true; const contacted: string[] = [];
  const provider = new NostrMessagingProvider(pool((relays) => relays.map((relay) => {
    contacted.push(relay); active = false; return Promise.resolve('ok');
  })));
  const result = await provider.sendDm({ identity: alice, recipientPubkeyHex: bob.pubkeyHex, text: 'hello',
    relays: [FOREIGN], senderRelays: [HOME], assertSession: () => { if (!active) throw new Error('locked'); } });
  assert.equal(result.senderCopyStored, false); assert.deepEqual(contacted, [FOREIGN]);
});

test('thread parents match the same two participants for incoming and sent messages', () => {
  const original = { id: 'wrap', rumorId: parent, fromPubkeyHex: bob.pubkeyHex, fromNpub: bob.npub,
    recipientPubkeyHex: alice.pubkeyHex, text: 'original', createdAt: 1 };
  const sentReply = { ...original, id: 'reply', rumorId: 'cd'.repeat(32), replyToId: parent,
    fromPubkeyHex: alice.pubkeyHex, fromNpub: alice.npub, recipientPubkeyHex: bob.pubkeyHex };
  assert.equal(dmReplyParent(sentReply, [original, sentReply], alice.pubkeyHex), original);
  const unrelated = { ...original, fromPubkeyHex: alice.pubkeyHex, fromNpub: alice.npub, recipientPubkeyHex: identity().pubkeyHex };
  assert.equal(dmReplyParent(original, [unrelated], alice.pubkeyHex), undefined);
  assert.equal(dmReplyParent({ ...original, replyToId: parent }, [unrelated], alice.pubkeyHex), undefined);
});
