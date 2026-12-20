import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveOrigin } from '../dispatch';

test('dapp requests require an active top-level document with corroborating browser origins', () => {
  const url = 'https://site.example/pay';
  const sender = { tab: { id: 1, url }, frameId: 0, url, origin: 'https://site.example' };
  assert.equal(deriveOrigin(sender as never)?.origin, sender.origin);
  assert.equal(deriveOrigin({ tab: { id: 1 }, url, frameId: 0 } as never)?.origin, sender.origin);
  for (const mismatch of [{ frameId: 1 }, { documentLifecycle: 'prerender' }, { url: undefined },
    { origin: 'null' }, { origin: 'https://different.example' }, { tab: { url: 'https://different.example' } }])
    assert.equal(deriveOrigin({ ...sender, ...mismatch } as never), null);
});
