import assert from 'node:assert/strict';
import test from 'node:test';
import { WalletKeystore } from '../../../keystore';
import { currentPortableFollowerImportSource } from '../../../internal/portable-follower-import-source';

test('shipping portable import refuses before password, scope, or storage work', async () => {
  assert.throws(() => currentPortableFollowerImportSource());
  let storageWork = false;
  const storage = new Proxy({}, { get() { storageWork = true; throw Error('storage touched'); } });
  const password = new Proxy({}, { get() { throw Error('password touched'); } });
  const scope = new Proxy({}, { get() { throw Error('scope touched'); } });
  const owner = new WalletKeystore(storage as never);
  await assert.rejects(owner.restorePortableFollowerRecovery(password as never, new Uint8Array(), scope as never),
    error => { assert.ok(error instanceof Error); assert.ok(!error.message.includes('touched')); return true; });
  await assert.rejects(owner.reopenPortableFollowerRecovery(password as never, new Uint8Array(), scope as never),
    error => { assert.ok(error instanceof Error); assert.ok(!error.message.includes('touched')); return true; });
  assert.equal(storageWork, false);
});
