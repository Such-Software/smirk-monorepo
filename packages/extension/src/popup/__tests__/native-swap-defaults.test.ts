import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSwapBackendRelays, nativeSwapLtcFeeSuggestion } from '../native-swap-defaults';

test('only explicit protocol-compatible backend relays become editable suggestions', () => {
 assert.deepEqual(nativeSwapBackendRelays(null), []);
 assert.deepEqual(nativeSwapBackendRelays({ messaging: { relay_url: 'wss://dm.example.invalid/' } }), []);
 const relay = 'wss://swap.example.invalid/';
 assert.deepEqual(nativeSwapBackendRelays({ native_swaps: { protocol_version: 8, relay_urls: [relay] } }), [relay]);
 for (const native_swaps of [{ protocol_version: 7, relay_urls: [relay] }, { protocol_version: 8, relay_urls: ['ws://public.example.invalid/'] },
  { protocol_version: 8, relay_urls: ['wss://user:password@example.invalid/'] }, { protocol_version: 8, relay_urls: ['not a URL'] }]) {
  assert.deepEqual(nativeSwapBackendRelays({ native_swaps }), []);
 }
});

test('public LTC fee suggestions preserve integer milli-satoshi precision and reject unusable rates', () => {
 assert.equal(nativeSwapLtcFeeSuggestion(1.0001), '1.001');
 assert.equal(nativeSwapLtcFeeSuggestion(2.25), '2.25');
 assert.equal(nativeSwapLtcFeeSuggestion(10), '10');
 for (const rate of [null, undefined, NaN, Infinity, 0, -1, .999, 10001, '3']) assert.equal(nativeSwapLtcFeeSuggestion(rate), null);
});
