import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiClient } from '../client';

test('authenticated backend approval expires on credential replacement, rejection, or backend generation change', async () => {
  const a = new ApiClient('https://a.example/api'), b = new ApiClient('https://a.example/api');
  try {
    a.setAccessToken(null);
    assert.equal(a.captureAuthenticatedBackend(), null);
    a.setAccessToken('fixture-a');
    const original = a.captureAuthenticatedBackend()!;
    assert.equal(original.url, 'https://a.example/api');
    b.setAccessToken('fixture-a');
    assert.equal(original.current(), true);
    b.setAccessToken('fixture-b');
    b.setAccessToken('fixture-a');
    assert.equal(original.current(), false);
    assert.equal(original.sameDestination(), true);

    const beforeRejection = a.captureAuthenticatedBackend()!;
    b.setTransport(async () => new Response('{}', {status:401}));
    await b.request('/capabilities', {method:'GET'});
    assert.equal(beforeRejection.current(), false);
    assert.equal(a.captureAuthenticatedBackend(), null);
    b.setAccessToken('fixture-a');
    assert.equal(beforeRejection.current(), false);

    const beforeSelection = a.captureAuthenticatedBackend()!;
    a.setBaseUrl('https://b.example/api');
    a.setBaseUrl('https://a.example/api');
    a.setAccessToken('fixture-a');
    assert.equal(beforeSelection.current(), false);
    assert.equal(beforeSelection.sameDestination(), false);

    let writes = 0;
    a.setTransport(async () => { writes++; return new Response('{}'); });
    const candidate = a.captureAuthenticatedBackend()!;
    assert.equal(writes, 0);
    b.setAccessToken('fixture-replacement');
    const blocked = await a.request('/wallet/lws/wow_watch', {
      method:'POST', body:'{}', boundedRead:{
        signal:new AbortController().signal, timeoutMs:1000, maxResponseBytes:1024,
        assertCurrent() { if (!candidate.current()) throw new Error('stale approval'); },
      },
    });
    assert.equal(blocked.code, 'BOUNDED_AUTHORITY_CHANGED');
    assert.equal(writes, 0);
  } finally {
    a.setAccessToken(null);
  }
});
