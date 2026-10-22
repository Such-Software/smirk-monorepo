import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { secp256k1 } from '@noble/curves/secp256k1';
import { BasicSwapCustody } from '../custody';
import { WalletKeystore } from '../../../keystore';
import { generateMnemonicPhrase } from '../../../hd';
import { InMemoryStorage } from '../../../state/platform';

async function fixture() {
  const keystore = new WalletKeystore(new InMemoryStorage());
  const password = crypto.randomUUID();
  const wallet = await keystore.createWallet({ mnemonic: generateMnemonicPhrase(), password, iterations: 1_000 });
  return { keystore, wallet, password };
}
const enabled = { enabled: true, network: 'regtest' } as const;
const digest = (bytes: Uint8Array): string => bytesToHex(sha256(bytes));

// Assertions expose only predicates; random wallet material stays in memory.
test('custody requires explicit regtest admission and a fresh unlock', async () => {
  const { keystore, wallet } = await fixture();
  try {
    assert.throws(() => new BasicSwapCustody(keystore, wallet, { network: 'regtest' }));
    assert.throws(() => new BasicSwapCustody(keystore, wallet, { enabled: true, network: 'mainnet' as 'regtest' }));
    wallet.seed!.fill(0);
    delete wallet.seed;
    delete wallet.mnemonic;
    assert.throws(() => new BasicSwapCustody(keystore, wallet, enabled));
  } finally { await keystore.lock(); }
});

test('dedicated keys remain stable across fresh unlocks and differ from wallet keys', async () => {
  const { keystore, wallet, password } = await fixture();
  const first = new BasicSwapCustody(keystore, wallet, enabled);
  let checkpoint = '';
  let messaging = '';
  first.useKeys((storage, message) => {
    checkpoint = digest(storage);
    messaging = digest(message);
    assert.ok(secp256k1.utils.isValidPrivateKey(message));
    assert.ok(checkpoint !== messaging);
    assert.ok([wallet.keys.nostr.privateKey, wallet.keys.btc.privateKey, wallet.keys.grin.privateKey]
      .every((key) => digest(key) !== checkpoint && digest(key) !== messaging));
  });
  const scope = digest(first.scope);
  first.scope.fill(0);
  assert.ok(scope === digest(first.scope));
  await keystore.lock();
  const second = new BasicSwapCustody(keystore, await keystore.unlock(password), enabled);
  try {
    second.useKeys((storage, message) => {
      assert.ok(digest(storage) === checkpoint);
      assert.ok(digest(message) === messaging);
    });
    assert.ok(scope === digest(second.scope));
  } finally { await keystore.lock(); }
});

test('different wallets have distinct scopes and custody keys', async () => {
  const one = await fixture();
  const two = await fixture();
  const a = new BasicSwapCustody(one.keystore, one.wallet, enabled);
  const b = new BasicSwapCustody(two.keystore, two.wallet, enabled);
  try {
    assert.ok(digest(a.scope) !== digest(b.scope));
    a.useKeys((x, y) => b.useKeys((z, w) => {
      assert.ok(digest(x) !== digest(z) && digest(y) !== digest(w));
    }));
    assert.throws(() => one.keystore.captureSessionSignal(two.wallet));
  } finally { await one.keystore.lock(); await two.keystore.lock(); }
});

for (const reason of ['lock', 'replacement', 'expiry', 'destroy'] as const) {
  test(`${reason} revokes storage admission and wipes owned custody buffers`, async () => {
    const { keystore, wallet, password } = await fixture();
    const custody = new BasicSwapCustody(keystore, wallet, enabled);
    const borrowed: Uint8Array[] = [];
    // Retain references only to inspect the owner's erasure after revocation.
    custody.useKeys((storage, message) => { borrowed.push(storage, message); });
    if (reason === 'replacement') await keystore.unlock(password);
    else if (reason === 'expiry') { wallet.sessionExpiresAtMs = Date.now() - 1; assert.throws(() => keystore.getUnlocked()); }
    else if (reason === 'destroy') await keystore.destroy();
    else await keystore.lock();
    assert.ok(custody.signal.aborted);
    assert.ok(borrowed.every((key) => key.every((byte) => byte === 0)));
    assert.throws(() => custody.assertCurrent());
    assert.throws(() => custody.useKeys(() => assert.fail('revoked key access')));
    await keystore.lock();
  });
}

test('custody expires without a subsequent signing operation', async () => {
  const { keystore, wallet } = await fixture();
  wallet.sessionExpiresAtMs = Date.now() + 100;
  const custody = new BasicSwapCustody(keystore, wallet, enabled);
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Custody did not expire.')), 2_000);
      custody.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
    assert.ok(custody.signal.aborted);
  } finally { await keystore.lock(); }
});

test('operation approval does not revoke the current resource lease', async () => {
  const { keystore, wallet, password } = await fixture();
  const custody = new BasicSwapCustody(keystore, wallet, enabled);
  try {
    await keystore.verifyPassword(password, wallet);
    custody.assertCurrent();
    assert.ok(!custody.signal.aborted);
  } finally { await keystore.lock(); }
});

test('synchronous lock from an abort listener wins over replacement unlock', async () => {
  const { keystore, wallet, password } = await fixture();
  keystore.captureSessionSignal(wallet).addEventListener('abort', () => { void keystore.lock(); });
  await assert.rejects(keystore.unlock(password));
  assert.throws(() => keystore.getUnlocked());
});

test('a throwing key consumer closes custody and erases its buffers', async () => {
  const { keystore, wallet } = await fixture();
  const custody = new BasicSwapCustody(keystore, wallet, enabled);
  const borrowed: Uint8Array[] = [];
  assert.throws(() => custody.useKeys((storage) => { borrowed.push(storage); throw new Error('consumer failed'); }));
  assert.ok(custody.signal.aborted && borrowed.every((key) => key.every((byte) => byte === 0)));
  await keystore.lock();
});


test('abort listeners cannot acquire custody for a session being replaced', async () => {
  const { keystore, wallet, password } = await fixture();
  const original = new BasicSwapCustody(keystore, wallet, enabled);
  let reacquired = false;
  let unexpected: BasicSwapCustody | undefined;
  original.signal.addEventListener('abort', () => {
    try { unexpected = new BasicSwapCustody(keystore, wallet, enabled); reacquired = true; } catch { /* Expected refusal. */ }
  });
  try {
    await keystore.unlock(password);
    assert.ok(original.signal.aborted && !reacquired);
    assert.ok(wallet.seed === undefined && wallet.mnemonic === undefined);
    const replacement = new BasicSwapCustody(keystore, keystore.getUnlocked(), enabled);
    replacement.assertCurrent();
    replacement.close();
  } finally { unexpected?.close(); await keystore.lock(); }
});
