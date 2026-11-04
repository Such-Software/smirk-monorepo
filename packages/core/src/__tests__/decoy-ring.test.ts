import test from 'node:test';
import assert from 'node:assert/strict';

import { buildDecoyRings, fetchDecoyRings } from '../decoy-ring';

const out = (global_index: number) => ({ global_index, public_key: `k${global_index}` });

/** Every ring member's global index, for the invariant checks below. */
function indicesOf(rings: Array<Array<{ global_index: number }>>): number[][] {
  return rings.map((r) => r.map((m) => m.global_index));
}

test('a ring never repeats a global index', () => {
  // A repeated index is a zero delta, which CLSAG cannot encode: the signer
  // rejects the ring outright rather than producing a smaller anonymity set.
  const pool = [1, 2, 2, 3, 3, 3, 4, 5, 6, 7].map(out);
  const r = buildDecoyRings(pool, [99], 4);
  assert.ok(r.ok);
  for (const ring of indicesOf(r.rings)) {
    assert.equal(new Set(ring).size, ring.length, `ring repeats a member: ${ring}`);
  }
});

test('the output being spent is never also a decoy for itself', () => {
  // Its presence twice in the ring points straight at the real spend.
  const pool = [10, 11, 12, 13, 14].map(out);
  const r = buildDecoyRings(pool, [12], 3);
  assert.ok(r.ok);
  assert.ok(!indicesOf(r.rings)[0]?.includes(12));
});

test('two inputs of one transaction do not share a decoy', () => {
  const pool = Array.from({ length: 20 }, (_, i) => out(i));
  const r = buildDecoyRings(pool, [100, 101], 5);
  assert.ok(r.ok);
  const [a, b] = indicesOf(r.rings);
  assert.ok(a && b);
  for (const gi of a) {
    assert.ok(!b.includes(gi), `decoy ${gi} appears in both rings`);
  }
});

test('every ring comes out at full size', () => {
  const pool = Array.from({ length: 64 }, (_, i) => out(i));
  const realIndices = [1000, 1001, 1002];
  const r = buildDecoyRings(pool, realIndices, 15);
  assert.ok(r.ok);
  assert.equal(r.rings.length, realIndices.length);
  for (const ring of r.rings) assert.equal(ring.length, 15);
});

test('a pool too duplicate-heavy to fill a ring is an error, not a short ring', () => {
  // A ring below the protocol's size is worse than a failed send: the send can
  // be retried, but a thin ring is permanently visible on chain.
  const pool = [7, 7, 7, 7, 7, 7].map(out);
  const r = buildDecoyRings(pool, [1], 4);
  assert.ok(!r.ok);
  assert.match(r.error, /again/i);
});

test('the error names the situation rather than the failed call', () => {
  const r = buildDecoyRings([], [1], 4);
  assert.ok(!r.ok);
  assert.doesNotMatch(r.error, /Decoys::new|null|undefined/);
});

test('no selected real output is exposed as a decoy in another input', () => {
  const r = buildDecoyRings([1, 2, 3, 4, 5, 6, 7].map(out), [1, 2], 2);
  assert.ok(r.ok);
  for (const ring of r.rings) for (const member of ring) assert.ok(![1, 2].includes(member.global_index));
});

test('a many-input WOW send replenishes a duplicate-heavy 651-row response', async () => {
  const real = Array.from({ length: 30 }, (_, i) => 10000 + i);
  const requests: number[] = [];
  const r = await fetchDecoyRings(async count => {
    requests.push(count);
    return { data: { outputs: Array.from({ length: count }, (_, i) => out(requests.length === 1 ? i % 400 : 400 + i)) } };
  }, real, 21);
  assert.ok(r.ok);
  assert.ok(requests.length > 1);
  assert.ok(requests.every(count => count === 651));
  assert.equal(r.rings.length, real.length);
  const used = new Set<number>();
  for (const ring of r.rings) {
    assert.equal(ring.length, 21);
    for (const member of ring) {
      assert.ok(!used.has(member.global_index));
      assert.ok(!real.includes(member.global_index));
      used.add(member.global_index);
    }
  }
});

test('a sufficient first response needs no additional request', async () => {
  let calls = 0;
  const r = await fetchDecoyRings(async count => { calls++; return { data: { outputs: Array.from({ length: count }, (_, i) => out(i)) } }; }, [100], 21);
  assert.ok(r.ok);
  assert.equal(calls, 1);
});

test('repeated bad samples stop within the request bound and never produce short rings', async () => {
  let calls = 0;
  const r = await fetchDecoyRings(async () => { calls++; return { data: { outputs: [out(7), out(7)] } }; }, [100], 21);
  assert.equal(r.ok, false);
  assert.ok(calls <= 3 && calls > 1);
});

test('a replenishment transport failure is reported without signing or further requests', async () => {
  let calls = 0;
  const r = await fetchDecoyRings(async () => ++calls === 1 ? { data: { outputs: [out(7)] } } : { error: 'Decoy provider unavailable' }, [100], 21);
  assert.deepEqual(r, { ok: false, error: 'Decoy provider unavailable' });
  assert.equal(calls, 2);
});
