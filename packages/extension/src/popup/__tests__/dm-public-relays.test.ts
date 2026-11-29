import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DmSendResult } from '@smirk/core';
import {
  describeDelivery, describeInboxPublication, parseDmPublicRelayPref, publicRelayQuestion, readDmPublicRelayPref, relayHosts,
} from '../dm-public-relays';

const RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'];
const KEY = 'a'.repeat(64);
const sent = (over: Partial<DmSendResult>): DmSendResult =>
  ({ inboxFound: true, route: 'inbox', attemptedRelays: 1, acceptedRelays: 1, senderCopyStored: true, ...over });

test('anything but an explicit stored opt-in reads as not allowed', async () => {
  for (const value of [undefined, null, true, 'yes', {}, { enabled: 'true' }, { enabled: false, advertised: [KEY] }]) {
    assert.deepEqual(parseDmPublicRelayPref(value), { enabled: false, advertised: [] });
  }
  assert.deepEqual(parseDmPublicRelayPref({ enabled: true, advertised: [KEY, 'junk', 7] }), { enabled: true, advertised: [KEY] });
  // No fingerprint, and (in this process) no chrome.storage at all.
  assert.equal((await readDmPublicRelayPref(undefined)).enabled, false);
  assert.equal((await readDmPublicRelayPref('fp')).enabled, false);
});

test('the question names every relay and what those relays learn', () => {
  const q = publicRelayQuestion(RELAYS);
  assert.match(q, /relay\.damus\.io, nos\.lol, relay\.primal\.net/);
  assert.match(q, /not the content/);
  assert.equal(relayHosts(['wss://relay.example:7447/', 'not a url']), 'relay.example:7447, not a url');
});

test('inbox publication names the count and the relays that did not answer', () => {
  const inboxRelays = ['wss://relay.smirk.cash', ...RELAYS];
  assert.equal(describeInboxPublication({ inboxRelays, published: true, attemptedRelays: inboxRelays,
    acceptedRelays: ['wss://relay.smirk.cash', 'wss://nos.lol', 'wss://relay.primal.net'] }),
    'Inbox published to 3 of 4 relays. No answer from relay.damus.io.');
  assert.equal(describeInboxPublication({ inboxRelays, published: true, attemptedRelays: inboxRelays, acceptedRelays: inboxRelays }),
    'Inbox published to 4 of 4 relays.');
  assert.equal(describeInboxPublication({ inboxRelays, published: true, attemptedRelays: inboxRelays }), 'Your inbox relay list was published.');
  assert.match(describeInboxPublication({ inboxRelays, published: false, attemptedRelays: [] }), /already published/);
});

test('delivery text counts relays and never claims more than relay acceptance', () => {
  const ctx = { publicRelays: RELAYS, repliesArrive: false };
  assert.deepEqual(describeDelivery(sent({ acceptedRelays: 2, attemptedRelays: 3 }), ctx),
    { kind: 'status', text: 'Delivered to 2 of 3 of the recipient’s inbox relays. This is not a read receipt.' });
  // A provider that reports no count: say "accepted", not a number we do not have.
  const { acceptedRelays: _dropped, ...uncounted } = sent({ route: 'nip05' });
  assert.match(describeDelivery(uncounted, ctx).text, /^Accepted by the relay named by the recipient/);
  assert.equal(describeDelivery(sent({ route: 'nip65' }), ctx).kind, 'notice');
  const home = describeDelivery(sent({ route: 'home', inboxFound: false }), ctx);
  assert.equal(home.kind, 'notice');
  assert.match(home.text, /only if they use this server/);
  const pub = describeDelivery(sent({ route: 'public', inboxFound: false, acceptedRelays: 2, attemptedRelays: 3 }), ctx);
  assert.match(pub.text, /^Delivered to 2 of 3 of the public relays \(relay\.damus\.io, nos\.lol, relay\.primal\.net\)/);
  assert.match(pub.text, /reply may not reach you/);
  assert.doesNotMatch(describeDelivery(sent({ route: 'public' }), { ...ctx, repliesArrive: true }).text, /reply may not reach you/);
  assert.match(describeDelivery(sent({ senderCopyStored: false }), ctx).text, /Do not resend/);
});
