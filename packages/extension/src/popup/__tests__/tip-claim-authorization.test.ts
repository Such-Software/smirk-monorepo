import './_chrome-stub';
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { api, chainProviders, planImportRestore, admitImportRestore, type BackendCapabilities, type UnlockedWallet } from '@smirk/core';
import { walletKeystore } from '../singletons';
import { claimSocialTip, claimPublicTip, clawbackSocialTip } from '../tip-claim-handler';

test('claims and clawbacks refuse a revoked session before backend or tip-key work', async () => {
  const session = mock.method(walletKeystore, 'assertUnlockedWallet', () => { throw new Error('Wallet session was locked'); });
  const social = mock.method(api, 'claimSocialTip', async () => { throw new Error('backend must not run'); });
  const publicTip = mock.method(api, 'getPublicSocialTip', async () => { throw new Error('backend must not run'); });
  try {
    const wallet = { fingerprint: 'fixture' } as UnlockedWallet;
    for (const operation of [
      () => claimSocialTip(wallet, 'user', 'tip', 'btc'),
      () => claimPublicTip(wallet, 'user', 'tip', 'fragment'),
      () => clawbackSocialTip(wallet, 'user', 'tip'),
    ]) {
      const outcome = await operation();
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.match(outcome.error, /locked/);
    }
    assert.equal(social.mock.callCount(), 0);
    assert.equal(publicTip.mock.callCount(), 0);
  } finally { session.mock.restore(); social.mock.restore(); publicTip.mock.restore(); }
});

test('skipped public, targeted and clawback assets refuse before claim, fragment hydration or any chain operation', async t => {
  let keyReads = 0;
  const wallet = { fingerprint: 'public-skip-fixture', get keys() { keyReads++; throw new Error('key access must follow restore admission'); } } as unknown as UnlockedWallet;
  t.mock.method(walletKeystore, 'assertUnlockedWallet', () => {});
  const caps = { chains: Object.fromEntries(['xmr', 'wow', 'grin'].map(a => [a, { enabled: true, network: 'mainnet' }])),
    restore: { planning: { version: 1, deferred_import: true, date_selection: false } } } as BackendCapabilities;
  t.mock.method(api, 'getCapabilities', async () => ({ data: caps }));
  const context = await planImportRestore(api, wallet, { kind: 'import', assets: { xmr: { kind: 'skip' }, wow: { kind: 'skip' }, grin: { kind: 'skip' } } });
  await admitImportRestore(api, wallet, { userId: 'public-user', isNew: false }, context);
  const claim = t.mock.method(api, 'claimSocialTip', async () => { throw new Error('claim must not run'); });
  const metadata = t.mock.method(api, 'getPublicSocialTip', async () => ({ data: { asset: 'wow' } } as never));
  const derive = t.mock.method(walletKeystore, 'getState', () => { throw new Error('private material must not be read'); });
  const tipId = 'public-skipped-clawback';
  await chrome.storage.local.set({ [`smirk:tip-key-backup:${tipId}`]: { asset: 'wow', urlFragmentCiphertextHex: 'PUBLIC_INVALID_CIPHERTEXT' } });
  t.after(() => chrome.storage.local.remove(`smirk:tip-key-backup:${tipId}`));
  const outcomes = [
    await claimSocialTip(wallet, 'public-user', 'tip', 'wow', context),
    await claimPublicTip(wallet, 'public-user', 'tip', 'PUBLIC_INVALID_FRAGMENT', context),
    await clawbackSocialTip(wallet, 'public-user', tipId, context),
  ];
  for (const result of outcomes) { assert.equal(result.ok, false); if (!result.ok) assert.match(result.error, /not restored/); }
  assert.equal(claim.mock.callCount(), 0); assert.equal(metadata.mock.callCount(), 1); assert.equal(derive.mock.callCount(), 0);
  assert.equal(keyReads, 0);
});

for (const unreadable of [false, true]) {
  test(`clawback stops without financial or backend effects when recovery storage is ${unreadable ? 'unreadable' : 'empty'}`, async () => {
    const session = mock.method(walletKeystore, 'assertUnlockedWallet', () => {});
    const originalGet = chrome.storage.local.get.bind(chrome.storage.local);
    const read = mock.method(chrome.storage.local, 'get', async (key?: string | string[] | Record<string, unknown> | null) => {
      if (typeof key === 'string' && key.startsWith('smirk:tip-key-backup:')) {
        if (unreadable) throw new Error('PUBLIC_STORAGE_FAILURE_DETAIL_MARKER');
        return {};
      }
      return originalGet(key);
    });
    const mark = mock.method(api, 'clawbackSocialTip', async () => { throw new Error('backend must not run'); });
    const claim = mock.method(api, 'claimSocialTip', async () => { throw new Error('backend must not run'); });
    const lookup = mock.method(api, 'getPublicSocialTip', async () => { throw new Error('backend must not run'); });
    const lws = mock.method(chainProviders, 'lws', () => { throw new Error('sweep must not run'); });
    const utxo = mock.method(chainProviders, 'utxo', () => { throw new Error('sweep must not run'); });
    const grin = mock.method(chainProviders, 'grin', () => { throw new Error('sweep must not run'); });
    try {
      const wallet = {
        fingerprint: 'public-tip-recovery-fixture',
        keys: { btc: { privateKey: new Uint8Array(32).fill(7) } },
      } as UnlockedWallet;
      const outcome = await clawbackSocialTip(wallet, 'fixture-user', '00000000-0000-4000-8000-000000000001');
      assert.equal(outcome.ok, false);
      if (!outcome.ok) {
        assert.equal(outcome.recovery, unreadable ? 'unreadable-local-backup' : 'missing-local-backup');
        assert.equal(outcome.error.includes('PUBLIC_STORAGE_FAILURE_DETAIL_MARKER'), false);
      }
      assert.ok(session.mock.callCount() > 0);
      for (const guard of [mark, claim, lookup, lws, utxo, grin]) assert.equal(guard.mock.callCount(), 0);
    } finally {
      for (const guard of [session, read, mark, claim, lookup, lws, utxo, grin]) guard.mock.restore();
    }
  });
}
