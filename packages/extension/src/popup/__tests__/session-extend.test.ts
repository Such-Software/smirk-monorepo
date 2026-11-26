import test from 'node:test';
import assert from 'node:assert/strict';
import { extendedCacheEntry } from '../session-extend';

test('an extension moves the cached deadline later and keeps every other field', () => {
  const entry = { expiresAtMs: 1000, lockId: 'a', keys: { x: 1 } };
  const next = extendedCacheEntry(entry, 5000);
  assert.deepEqual(next, { expiresAtMs: 5000, lockId: 'a', keys: { x: 1 } });
  assert.equal(entry.expiresAtMs, 1000);
});
test('an extension never shortens a session or invents an entry', () => {
  assert.equal(extendedCacheEntry({ expiresAtMs: 5000 }, 1000), null);
  assert.equal(extendedCacheEntry({ expiresAtMs: 5000 }, 5000), null);
  assert.equal(extendedCacheEntry(null, 5000), null);
  assert.equal(extendedCacheEntry({ expiresAtMs: 1000 }, Number.NaN), null);
  assert.equal(extendedCacheEntry({ expiresAtMs: 1000 }, Infinity), null);
});
