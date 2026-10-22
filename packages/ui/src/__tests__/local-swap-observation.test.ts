import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localSwapPeerObservation, localSwapObservationText } from '../local-swap-observation';

test('only two public observation fields survive and terminal state remains a peer report', () => {
  const input = { state: 8, observedAt: 1000, text: 'UNTRUSTED_PUBLIC_MARKER' };
  assert.deepEqual(localSwapPeerObservation(input, 1001), { state: 8, observedAt: 1000 });
  const shown = localSwapObservationText(input, 1001);
  assert.match(shown, /Peer-reported stage: Protocol completed/);
  assert.match(shown, /Last checked locally: 1970-01-01T00:16:40.000Z/);
  assert.ok(!shown.includes(input.text));
  assert.ok(!shown.includes('settlement confirmed'));
});

test('unknown states and malformed or future times use a bounded fallback without raw text', () => {
  const fallback = localSwapObservationText(undefined, 1001);
  for (const value of [null, [], 'UNTRUSTED_PUBLIC_MARKER',
    ...[0, 35, 40, -1, 1.5, 'UNTRUSTED_PUBLIC_MARKER', Infinity, NaN].map(state => ({ state, observedAt: 1000 })),
    ...[0, -1, 1002, 1.5, '1000', Infinity, NaN, Number.MAX_SAFE_INTEGER].map(observedAt => ({ state: 8, observedAt }))]) {
    assert.equal(localSwapPeerObservation(value, 1001), undefined);
    assert.equal(localSwapObservationText(value, 1001), fallback);
  }
  for (const now of [NaN, Infinity, -1, Number.MAX_SAFE_INTEGER]) {
    assert.equal(localSwapPeerObservation({ state: 5, observedAt: 1000 }, now), undefined);
  }
  assert.match(localSwapObservationText({ state: 26, observedAt: 1000 }, 1001), /Status unknown/);
});

test('unused recovery does not imply automatic progress or successful compensation', () => {
  const unused = localSwapObservationText({ state: 38, observedAt: 1000 }, 1001);
  assert.match(unused, /Recovery not used/);
  assert.doesNotMatch(unused, /in progress|being sent|completed|Compensation reported/);
  assert.match(localSwapObservationText({ state: 37, observedAt: 1000 }, 1001), /Recovery in progress/);
  assert.match(localSwapObservationText({ state: 39, observedAt: 1000 }, 1001), /Compensation being sent/);
});
