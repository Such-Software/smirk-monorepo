import assert from 'node:assert/strict';
import test from 'node:test';
import { chromePublicCacheProvider, PUBLIC_CACHE_KEY } from '../../extension/src/background/dapp/provider.ts';
import { createWalletHandler } from '../../dapp-api/src/wallet-handler.ts';

test('real public-cache provider permits WOW scope without any backend or chain request', async () => {
  const oldChrome = globalThis.chrome, oldFetch = globalThis.fetch;
  const cache = {
    fingerprint: 'public-fixture', unlockedAt: Date.now(),
    publicKeys: { btc: null, ltc: null, xmr: null, wow: 'ab'.repeat(32), grin: null },
    addresses: { btc: null, ltc: null, xmr: null, wow: null, grin: null },
    nostrPublicKey: 'cd'.repeat(32), backendUrl: 'http://127.0.0.1:18080/api/v1',
  };
  let network = 0, allowWow = false;
  const approvals = [];
  const grants = new Map();
  globalThis.chrome = { storage: { local: { get: async () => ({ [PUBLIC_CACHE_KEY]: cache }) } } };
  globalThis.fetch = async () => { network++; throw new Error('No chain/backend request is available.'); };
  try {
    const handler = createWalletHandler({
      provider: chromePublicCacheProvider(),
      permissions: { get: async origin => grants.get(origin) ?? null, set: async grant => { grants.set(grant.origin, grant); }, remove: async origin => { grants.delete(origin); }, list: async () => [...grants.values()] },
      approval: async request => {
        approvals.push(request.kind);
        if (request.kind === 'nostrGrant') return { kind: 'nostrGrant', approved: true };
        return allowWow ? { kind: 'connect', approved: true, approvedAssets: ['wow'] } : { approved: false };
      },
    });
    const origin = { origin: 'http://127.0.0.1:18081' };
    let id = 0;
    const call = (method, params = {}) => handler({ type: 'SMIRK_REQUEST', v: 1, id: ++id, method, params }, origin);
    assert.equal((await call('getNostrPublicKey')).result === cache.nostrPublicKey, true);
    assert.equal((await call('connect', { assets: ['wow'] })).error?.code, 'USER_REJECTED');
    assert.equal((await call('getPublicKeys')).result.wow, null);
    allowWow = true;
    assert.equal((await call('connect', { assets: ['wow'] })).result.wow === cache.publicKeys.wow, true);
    assert.equal((await call('getPublicKeys')).result.wow === cache.publicKeys.wow, true);
    assert.equal((await call('getNostrPublicKey')).result === cache.nostrPublicKey, true);
    const before = approvals.length;
    await call('connect', { assets: ['wow'] });
    assert.equal(approvals.length, before);
    assert.equal(network, 0);
  } finally { globalThis.chrome = oldChrome; globalThis.fetch = oldFetch; }
});
