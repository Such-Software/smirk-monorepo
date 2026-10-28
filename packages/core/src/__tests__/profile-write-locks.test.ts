import assert from 'node:assert/strict';
import test from 'node:test';
import { WALLET_SPEND_PROFILE_LOCK } from '../payments/utxo-spend-ledger';
import { profileWriteLocks } from './profile-write-locks';

test('profile fixture retains exclusive ownership through callback settlement and refuses a competing grant', async t => {
  const locks = profileWriteLocks(t), options = { mode: 'exclusive', ifAvailable: true } as const;
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const failure = new Error('Synthetic callback failure');
  const first = locks.request(WALLET_SPEND_PROFILE_LOCK, options, async grant => {
    assert.equal(grant?.name, WALLET_SPEND_PROFILE_LOCK);
    assert.equal(grant?.mode, 'exclusive');
    entered(); await gate;
    throw failure;
  });
  const rejected = assert.rejects(first, error => error === failure);
  try {
    await started;
    await locks.request(WALLET_SPEND_PROFILE_LOCK, options, grant => { assert.equal(grant, null); });
  } finally { release(); }
  await rejected;
  await locks.request(WALLET_SPEND_PROFILE_LOCK, options, grant => { assert.ok(grant); });
});
