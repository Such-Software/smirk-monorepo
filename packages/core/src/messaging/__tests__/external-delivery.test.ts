/**
 * Reaching someone outside this server: the order relays are resolved in, the
 * rule that no public relay is contacted without the user's consent, and
 * compatibility with a backend that advertises no `public_relays`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deriveNostrIdentity } from '../../nostr';
import { DmDeliveryError, publishDmInbox, resolveDmRelays, sendDm, subscribeDms } from '../dm';
import { DmSendAttempt } from '../chat-policy';
import { DmRelayError, type MessagingProvider } from '../provider';
import {
  DEFAULT_PUBLIC_RELAYS,
  initSmirkMessaging,
  messagingInitFromCapabilities,
  messagingProvider,
  messagingRelays,
  publicDmRelays,
  setMessagingProvider,
} from '../registry';

const MNEMONIC = 'leader monkey parrot ring guide accident before fence cannon height naive bean';
const alice = () => deriveNostrIdentity(MNEMONIC, 0);
const bob = () => deriveNostrIdentity(MNEMONIC, 1);

const HOME = 'wss://relay.ours.example/';
const INBOX = 'wss://inbox.theirs.example/';
const OUTBOX = 'wss://outbox.theirs.example/';
const READ = 'wss://read.theirs.example/';
const REFUSAL = 'external authors may only deliver gift-wrapped DMs to registered users';

interface World {
  /** kind 10050 per relay it can be found on. */
  inboxOn?: Record<string, string[]>;
  /** kind 10002 per relay it can be found on. */
  generalOn?: Record<string, { read: string[]; write: string[] }>;
  /** Relays that acknowledge a gift wrap. Everything else refuses. */
  accepts?: string[];
  sendFailure?: Error;
}

interface Trace {
  /** Every relay any provider call was handed, in order. */
  contacted: string[];
  sends: string[][];
  subscribed: string[][];
  published: { relays: string[]; inboxRelays: string[] }[];
}

async function withWorld(world: World, run: (trace: Trace) => Promise<void>): Promise<void> {
  const previous = messagingProvider();
  const previousFetch = globalThis.fetch;
  const trace: Trace = { contacted: [], sends: [], subscribed: [], published: [] };
  const fake = {
    kind: 'fake',
    async queryDmRelayList({ relays }: { relays: string[] }) {
      trace.contacted.push(...relays);
      return relays.flatMap((r) => world.inboxOn?.[r] ?? []);
    },
    async queryRelayList({ relays }: { relays: string[] }) {
      trace.contacted.push(...relays);
      const found = relays.map((r) => world.generalOn?.[r]).find(Boolean);
      return found ?? { read: [], write: [] };
    },
    async sendDm({ relays }: { relays: string[] }) {
      trace.contacted.push(...relays);
      trace.sends.push(relays);
      if (world.sendFailure) throw world.sendFailure;
      const accepted = relays.filter((r) => world.accepts?.includes(r)).length;
      if (!accepted) throw new DmRelayError(`relay refused this message: ${REFUSAL}`, [REFUSAL], relays.length);
      return { senderCopyStored: true, acceptedRelays: accepted, attemptedRelays: relays.length };
    },
    subscribeDms({ relays }: { relays: string[] }) {
      trace.contacted.push(...relays);
      trace.subscribed.push(relays);
      return { close() {} };
    },
    async publishDmRelayList(p: { relays: string[]; inboxRelays: string[] }) {
      trace.contacted.push(...p.relays);
      trace.published.push({ relays: p.relays, inboxRelays: p.inboxRelays });
    },
  } as unknown as MessagingProvider;
  setMessagingProvider(fake);
  // NIP-11 proof-of-work probes for the destination relays.
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    trace.contacted.push(`wss://${url.host}`);
    return new Response('{}');
  };
  try {
    await run(trace);
  } finally {
    setMessagingProvider(previous);
    globalThis.fetch = previousFetch;
  }
}

const touchedPublic = (trace: Trace): string[] => {
  const hosts = DEFAULT_PUBLIC_RELAYS.map((r) => new URL(r).host);
  return trace.contacted.filter((r) => hosts.includes(new URL(r).host));
};

// -- Resolution order --------------------------------------------------------

test('order 1: a kind-10050 inbox wins over a kind-10002 relay list', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  await withWorld({ inboxOn: { [HOME]: [INBOX] }, generalOn: { [HOME]: { read: [READ], write: [OUTBOX] } } }, async () => {
    const plan = await resolveDmRelays(bob().npub);
    assert.equal(plan.route, 'inbox');
    assert.deepEqual(plan.relays, [INBOX]);
    assert.equal(plan.inboxFound, true);
  });
});

test('order 2: with no inbox on the lookup relays, the kind 10050 is fetched from their NIP-65 write relays', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  await withWorld({ generalOn: { [HOME]: { read: [READ], write: [OUTBOX] } }, inboxOn: { [OUTBOX]: [INBOX] } }, async () => {
    const plan = await resolveDmRelays(bob().npub);
    assert.equal(plan.route, 'inbox');
    assert.deepEqual(plan.relays, [INBOX]);
  });
});

test('order 3: with no kind 10050 anywhere, their NIP-65 read relays are the hint', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  await withWorld({ generalOn: { [HOME]: { read: [READ], write: [OUTBOX] } } }, async () => {
    const plan = await resolveDmRelays(bob().npub);
    assert.equal(plan.route, 'nip65');
    assert.deepEqual(plan.relays, [READ]);
    assert.equal(plan.inboxFound, true);
  });
});

test('order 4: nothing known falls back to our own relay and says so', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  await withWorld({}, async () => {
    const plan = await resolveDmRelays(bob().npub);
    assert.equal(plan.route, 'home');
    assert.deepEqual(plan.relays, [HOME]);
    assert.equal(plan.inboxFound, false);
  });
});

test('NIP-05 relay hints rank above NIP-65 read relays and below the inbox', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  const HINT = 'wss://hint.theirs.example/';
  await withWorld({ generalOn: { [HINT]: { read: [READ], write: [] } } }, async () => {
    globalThis.fetch = async () => Response.json({ names: { bob: bob().pubkeyHex }, relays: { [bob().pubkeyHex]: [HINT] } });
    const plan = await resolveDmRelays('bob@theirs.example');
    assert.equal(plan.route, 'nip05');
    assert.deepEqual(plan.relays, [HINT]);
  });
});

test('a recipient relay list is bounded', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  const many = Array.from({ length: 40 }, (_, i) => `wss://r${i}.theirs.example/`);
  await withWorld({ inboxOn: { [HOME]: many } }, async () => {
    assert.equal((await resolveDmRelays(bob().npub)).relays.length, 8);
  });
});

// -- Consent gating ----------------------------------------------------------

test('without consent no public relay is contacted, and a refusal asks instead of falling back', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  // Bob's inbox IS published on a public relay. We must not look there unasked.
  await withWorld({ inboxOn: { [DEFAULT_PUBLIC_RELAYS[0]!]: [INBOX] }, accepts: [INBOX, ...DEFAULT_PUBLIC_RELAYS] }, async (trace) => {
    const failure = await sendDm(alice(), bob().npub, 'Ahoy', 0).then(() => null, (e: unknown) => e);
    assert.ok(failure instanceof DmDeliveryError);
    assert.equal(failure.code, 'public-relays-consent');
    assert.deepEqual(failure.publicRelays, DEFAULT_PUBLIC_RELAYS);
    // The relay's wording is a detail, never the whole message.
    assert.ok(!failure.message.includes(REFUSAL));
    assert.match(failure.message, /Not delivered yet/);
    assert.match(failure.detail ?? '', /registered users/);
    assert.deepEqual(trace.sends, [[HOME]]);
    assert.deepEqual(touchedPublic(trace), []);
  });
});

test('without consent, subscribing and publishing the inbox list stay on our relay', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  await withWorld({}, async (trace) => {
    subscribeDms(alice(), () => {});
    assert.deepEqual((await publishDmInbox(alice())).inboxRelays, [HOME]);
    assert.deepEqual(trace.subscribed, [[HOME]]);
    assert.deepEqual(trace.published, [{ relays: [HOME], inboxRelays: [HOME] }]);
    assert.deepEqual(touchedPublic(trace), []);
  });
});

test('with consent the lookup reaches the public relays and delivers to the inbox found there', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  await withWorld({ inboxOn: { [DEFAULT_PUBLIC_RELAYS[1]!]: [INBOX] }, accepts: [INBOX] }, async (trace) => {
    const sent = await sendDm(alice(), bob().npub, 'Ahoy', 0, undefined, { allowPublicRelays: true });
    assert.equal(sent.route, 'inbox');
    assert.equal(sent.acceptedRelays, 1);
    assert.deepEqual(trace.sends, [[INBOX]]);
  });
});

test('with consent and no relay list anywhere, our relay is tried first and the public relays second', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  await withWorld({ accepts: DEFAULT_PUBLIC_RELAYS.slice(0, 2) }, async (trace) => {
    const sent = await sendDm(alice(), bob().npub, 'Ahoy', 0, undefined, { allowPublicRelays: true });
    assert.equal(sent.route, 'public');
    assert.equal(sent.inboxFound, false);
    assert.equal(sent.acceptedRelays, 2);
    assert.equal(sent.attemptedRelays, DEFAULT_PUBLIC_RELAYS.length);
    assert.deepEqual(trace.sends, [[HOME], DEFAULT_PUBLIC_RELAYS]);
  });
});

test('with consent, a user of this server with no relay list is not copied to the public relays', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  await withWorld({ accepts: [HOME] }, async (trace) => {
    const sent = await sendDm(alice(), bob().npub, 'Ahoy', 0, undefined, { allowPublicRelays: true });
    assert.equal(sent.route, 'home');
    assert.deepEqual(trace.sends, [[HOME]]);
  });
});

test('answering the consent prompt retries the same attempt', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  await withWorld({ accepts: DEFAULT_PUBLIC_RELAYS }, async () => {
    const attempt = DmSendAttempt.create();
    await assert.rejects(sendDm(alice(), bob().npub, 'Ahoy', 0, undefined, { attempt }), DmDeliveryError);
    const sent = await sendDm(alice(), bob().npub, 'Ahoy', 0, undefined, { attempt, allowPublicRelays: true });
    assert.equal(sent.route, 'public');
  });
});

test('when the public relays refuse too, the result says not delivered', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  await withWorld({ accepts: [] }, async () => {
    const failure = await sendDm(alice(), bob().npub, 'Ahoy', 0, undefined, { allowPublicRelays: true })
      .then(() => null, (e: unknown) => e);
    assert.ok(failure instanceof DmDeliveryError);
    assert.equal(failure.code, 'not-delivered');
    assert.match(failure.message, /^Not delivered\. None of the 3 relays tried accepted/);
  });
});

test('a found inbox that refuses is reported as not delivered, with no public fallback', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  await withWorld({ inboxOn: { [HOME]: [INBOX] }, accepts: DEFAULT_PUBLIC_RELAYS }, async (trace) => {
    const failure = await sendDm(alice(), bob().npub, 'Ahoy', 0, undefined, { allowPublicRelays: true })
      .then(() => null, (e: unknown) => e);
    assert.ok(failure instanceof DmDeliveryError);
    assert.equal(failure.code, 'not-delivered');
    assert.deepEqual(trace.sends, [[INBOX]]);
  });
});

test('a failure that is not a relay refusal never turns into a consent prompt', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  await withWorld({ sendFailure: new Error('Wallet is locked') }, async (trace) => {
    await assert.rejects(sendDm(alice(), bob().npub, 'Ahoy', 0), (e: unknown) =>
      e instanceof Error && !(e instanceof DmDeliveryError) && /locked/.test(e.message));
    assert.deepEqual(trace.sends, [[HOME]]);
  });
});

// -- Receiving under the opt-in ---------------------------------------------

test('opting in subscribes on the public relays and advertises them in kind 10050', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  const all = [HOME, ...DEFAULT_PUBLIC_RELAYS];
  await withWorld({}, async (trace) => {
    subscribeDms(alice(), () => {}, { includePublicRelays: true });
    assert.deepEqual((await publishDmInbox(alice(), { includePublicRelays: true })).inboxRelays, all);
    assert.deepEqual(trace.subscribed, [all]);
    assert.deepEqual(trace.published, [{ relays: all, inboxRelays: all }]);
  });
});

test('publishing the inbox list keeps relays the identity already advertises', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  await withWorld({ inboxOn: { [HOME]: [INBOX] } }, async (trace) => {
    assert.deepEqual((await publishDmInbox(alice())).inboxRelays, [HOME, INBOX]);
    assert.deepEqual(trace.published[0]?.inboxRelays, [HOME, INBOX]);
  });
  // Already covered: nothing is signed or published.
  await withWorld({ inboxOn: { [HOME]: [INBOX, HOME] } }, async (trace) => {
    assert.equal((await publishDmInbox(alice())).published, false);
    assert.deepEqual(trace.published, []);
  });
});

test('opting out withdraws the public relays from the advertised inbox list', async () => {
  initSmirkMessaging({ relayUrl: HOME });
  const all = [HOME, ...DEFAULT_PUBLIC_RELAYS];
  await withWorld({ inboxOn: { [HOME]: [...all, INBOX] } }, async (trace) => {
    assert.deepEqual((await publishDmInbox(alice(), { withdrawPublicRelays: true })).inboxRelays, [HOME, INBOX]);
    assert.deepEqual(trace.published, [{ relays: all, inboxRelays: [HOME, INBOX] }]);
  });
});

// -- Operator list and backward compatibility --------------------------------

test('a backend with no public_relays field yields the built-in candidates, behind consent', () => {
  initSmirkMessaging(messagingInitFromCapabilities({ relay_url: HOME }));
  assert.deepEqual(messagingRelays(), [HOME], 'candidates never join the active relay set');
  assert.deepEqual(publicDmRelays(), DEFAULT_PUBLIC_RELAYS);
  initSmirkMessaging(messagingInitFromCapabilities({ relay_url: HOME, public_relays: [] }));
  assert.deepEqual(publicDmRelays(), DEFAULT_PUBLIC_RELAYS);
});

test('an operator list replaces the built-in candidates, and junk entries are dropped', () => {
  initSmirkMessaging(messagingInitFromCapabilities({
    relay_url: HOME,
    public_relays: ['wss://chosen.example', 'https://not-a-relay.example', 'wss://user:pw@creds.example', 7, HOME,
      'ws://plain.example', 'wss://chosen.example'],
  }));
  assert.deepEqual(publicDmRelays(), ['wss://chosen.example']);
  assert.deepEqual(messagingRelays(), [HOME]);
  initSmirkMessaging(messagingInitFromCapabilities({ relay_url: HOME, public_relays: 'wss://not-a-list.example' }));
  assert.deepEqual(publicDmRelays(), DEFAULT_PUBLIC_RELAYS);
});

test('no relay, no capabilities, or the clear call on a backend switch leave no candidates', () => {
  for (const init of [messagingInitFromCapabilities(undefined), messagingInitFromCapabilities(null),
    messagingInitFromCapabilities({ public_relays: ['wss://chosen.example'] }), { publicRelays: [] }]) {
    initSmirkMessaging({ relayUrl: HOME, interopRelays: ['wss://previous-operator.example'] });
    initSmirkMessaging(init);
    assert.deepEqual(publicDmRelays(), []);
    assert.deepEqual(messagingRelays(), []);
  }
});
