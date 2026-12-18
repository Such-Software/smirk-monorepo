/**
 * A relay that never answers must cost its own short deadline, not hold the
 * relays that did answer. Live, an unreachable public relay kept the "use
 * public relays" checkbox disabled for over 30 s while the inbox list published.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finalizeEvent } from 'nostr-tools/pure';
import type { SimplePool } from 'nostr-tools/pool';

import { deriveNostrIdentity } from '../../nostr';
import { publishDmInbox } from '../dm';
import { NostrMessagingProvider } from '../nostr';
import { DmRelayError } from '../provider';
import { initSmirkMessaging, messagingProvider, setMessagingProvider } from '../registry';

const MNEMONIC = 'leader monkey parrot ring guide accident before fence cannon height naive bean';
const alice = deriveNostrIdentity(MNEMONIC, 0);
const bob = deriveNostrIdentity(MNEMONIC, 1);
const HOME = 'wss://relay.ours.example/';
const DEAD = 'wss://dead.example/';
const LIVE = 'wss://live.example/';
const never = <T>() => new Promise<T>(() => {});
const DEADLINE_MS = 40;

type Pool = Pick<SimplePool, 'publish' | 'querySync' | 'subscribeMany' | 'close'>;
function deadRelayPool(stored: Record<string, unknown[]> = {}) {
  const published: string[][] = [];
  const pool = {
    publish: (relays: string[]) => { published.push(relays); return relays.map((r) => (r === DEAD ? never<string>() : Promise.resolve('ok'))); },
    querySync: (relays: string[]) => (relays.includes(DEAD) ? never<never[]>() : Promise.resolve(relays.flatMap((r) => stored[r] ?? []))),
    subscribeMany: () => ({ close() {} }),
    close() {},
  } as unknown as Pool;
  return { provider: new NostrMessagingProvider(pool, DEADLINE_MS), published };
}
const quick = async <T>(work: Promise<T>): Promise<T> => {
  const started = performance.now();
  const value = await work;
  assert.ok(performance.now() - started < 1000, 'a never-answering relay held the operation');
  return value;
};

test('a DM is delivered to the relays that answer, and the dead one is counted as not reached', async () => {
  const { provider } = deadRelayPool();
  const sent = await quick(provider.sendDm({ identity: alice, recipientPubkeyHex: bob.pubkeyHex, text: 'hi', relays: [DEAD, LIVE] }));
  assert.equal(sent.acceptedRelays, 1);
  assert.equal(sent.attemptedRelays, 2);
});

test('when every relay is dead the send fails with a reason instead of hanging', async () => {
  const { provider } = deadRelayPool();
  const failure = await quick(provider.sendDm({ identity: alice, recipientPubkeyHex: bob.pubkeyHex, text: 'hi', relays: [DEAD] })
    .then(() => null, (e: unknown) => e));
  assert.ok(failure instanceof DmRelayError);
  assert.match(failure.reasons.join(), /no answer within/);
});

test('relay-list lookups return what the answering relays hold', async () => {
  const inbox = finalizeEvent({ kind: 10050, created_at: 100, tags: [['relay', LIVE]], content: '' }, bob.privateKey);
  const general = finalizeEvent({ kind: 10002, created_at: 100, tags: [['r', LIVE, 'read']], content: '' }, bob.privateKey);
  const dm = deadRelayPool({ [LIVE]: [inbox] }).provider;
  assert.deepEqual(await quick(dm.queryDmRelayList({ pubkeyHex: bob.pubkeyHex, relays: [DEAD, LIVE] })), [LIVE]);
  const nip65 = deadRelayPool({ [LIVE]: [general] }).provider;
  assert.deepEqual(await quick(nip65.queryRelayList({ pubkeyHex: bob.pubkeyHex, relays: [DEAD, LIVE] })), { read: [LIVE], write: [] });
});

test('publishing the inbox list reports which relays took it', async () => {
  const previous = messagingProvider();
  const { provider, published } = deadRelayPool();
  setMessagingProvider(provider);
  try {
    initSmirkMessaging({ relayUrl: HOME, interopRelays: [DEAD, LIVE] });
    const result = await quick(publishDmInbox(alice, { includePublicRelays: true }));
    assert.equal(result.published, true);
    assert.deepEqual(result.inboxRelays, [HOME, DEAD, LIVE]);
    assert.deepEqual(result.attemptedRelays, [HOME, DEAD, LIVE]);
    assert.deepEqual(result.acceptedRelays, [HOME, LIVE]);
    assert.deepEqual(published, [[HOME, DEAD, LIVE]]);
  } finally {
    setMessagingProvider(previous);
  }
});

test('recipient ACK arrives before a delayed history copy, never on delivery refusal', async () => {
  const history = Promise.withResolvers<string>();
  const ack = Promise.withResolvers<void>();
  const pool = { publish: ([relay]: string[]) => [relay === HOME ? history.promise : Promise.resolve('ok')] } as unknown as Pool;
  const provider = new NostrMessagingProvider(pool, 1000);
  let accepted = 0;
  const send = provider.sendDm({ identity: alice, recipientPubkeyHex: bob.pubkeyHex, text: 'fixture',
    relays: [LIVE], senderRelays: [HOME], onAccepted: () => { accepted++; ack.resolve(); } });
  await ack.promise;
  assert.equal(accepted, 1);
  history.reject(Error('no sender copy'));
  assert.equal((await send).senderCopyStored, false);
  await assert.rejects(deadRelayPool().provider.sendDm({ identity: alice, recipientPubkeyHex: bob.pubkeyHex,
    relays: [DEAD], text: 'fixture', onAccepted: () => { accepted++; } }), DmRelayError);
  assert.equal(accepted, 1);
});
