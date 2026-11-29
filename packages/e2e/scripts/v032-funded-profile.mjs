import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import assert from 'node:assert/strict';
import { InMemoryStorage } from '../../core/dist/state/platform.js';
import { WalletKeystore } from '../../core/dist/keystore.js';
import { decodeSpendLedgerBackup } from '../../core/dist/payments/spend-ledger-backup.js';
import { nativePairFromAlgorithm } from '../../core/dist/swaps/basicswap/chain-pair.js';

async function readSignedDeposit({ key, ledger, latch, transactionId }, archive, password, pair) {
  const storage = new InMemoryStorage();
  await storage.set('smirk_keystore_v1', key);
  const owner = new WalletKeystore(storage);
  try {
    const wallet = await owner.unlock(password);
    wallet.sessionExpiresAtMs = Date.now() + 180000;
    const backup = await owner.captureNativeFollowerBackupCodec(wallet);
    const bundle = backup.open(archive);
    const profile = nativePairFromAlgorithm(bundle.source.algorithmId, 'follower-recovery');
    assert.equal(profile.id, pair, 'Pair disagrees with the authenticated archive');
    assert.ok(isDeepStrictEqual(bundle.wow.ledger, ledger), 'Spend ledger differs from archive');
    assert.ok(isDeepStrictEqual(bundle.wow.latch, latch), 'Ledger latch differs from archive');
    const meta = JSON.parse(bundle.native.metadataJson);
    assert.ok(
      meta.signedDeposit?.transaction32 === transactionId,
      'Signed transaction differs from archive',
    );
    const codec = await owner.capturePrivacyLedgerCodec(wallet, profile.privacyAsset);
    const snapshot = codec.open(decodeSpendLedgerBackup(bundle.wow.ledger));
    const operation = snapshot.operations.find((row) => row.id32 === meta.c1.operation32);
    assert.ok(
      operation?.signed?.txid === transactionId,
      'Signed transaction missing from original ledger',
    );
    return operation.signed.wireHex;
  } finally {
    await owner.lock();
  }
}

/** Install only already encrypted test records in the fresh, disposable old extension profile. */
export function originalFundedProfile(directory) {
  return async ({ page, worker, backend, password }) => {
    assert.equal(backend, 'https://127.0.0.1:18443/api/v1');
    const fixture = JSON.parse(await readFile(join(directory, 'profile-install.json'), 'utf8'));
    const archive = await readFile(join(directory, 'signed.encrypted'));
    const { key, rows, ledger, latch, transactionId } = fixture;
    const pair = fixture.pair ?? 'ltc-wow';
    assert.ok(['ltc-wow', 'btc-xmr'].includes(pair), 'Unknown fixture pair');
    const asset = pair === 'btc-xmr' ? 'xmr' : 'wow';
    assert.equal(ledger.asset ?? 'wow', asset, 'Fixture ledger asset disagrees with archive pair');
    assert.ok(
      latch.fingerprint === key.fingerprint &&
        rows.length === 3 &&
        ledger.namespace === latch.namespace,
    );
    const signedWireHex = await readSignedDeposit(fixture, archive, password, pair);
    const empty = await worker.evaluate(
      async () => !(await chrome.storage.local.get('smirk_keystore_v1')).smirk_keystore_v1,
    );
    assert.ok(empty, 'A new test profile is required');
    await page.evaluate(
      async ({ rows, ledger, asset }) => {
        const hex = (value) => Uint8Array.from(value.match(/../g), (byte) => parseInt(byte, 16));
        async function seed(dbName, stores, write) {
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open(dbName, 1);
            req.onupgradeneeded = () =>
              stores.forEach((store) => req.result.createObjectStore(store));
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(Error('Could not open the fixture store'));
          });
          try {
            await new Promise((resolve, reject) => {
              const tx = db.transaction(stores, 'readwrite');
              tx.oncomplete = resolve;
              tx.onabort = () => reject(Error('Existing or invalid fixture row'));
              write(tx);
            });
          } finally {
            db.close();
          }
        }
        await seed('smirk-protocol-ciphertext-v1', ['fences', 'records'], (tx) => {
          for (const row of rows) {
            tx.objectStore('fences').add(
              { version: 1, state: 'held', token: hex(row.fence) },
              row.namespace,
            );
            tx.objectStore('records').add(
              Uint8Array.from(atob(row.bytes), (c) => c.charCodeAt(0)),
              row.namespace,
            );
          }
        });
        await seed(`smirk-wallet-${asset}-spend-ledger-v1`, ['wallets'], (tx) => {
          const { ciphertextHex, ...header } = ledger;
          tx.objectStore('wallets').add(
            { ...header, ciphertext: hex(ciphertextHex) },
            header.namespace,
          );
        });
      },
      { rows, ledger, asset },
    );
    await worker.evaluate(
      ({ key, latch, asset }) =>
        chrome.storage.local.set({
          smirk_keystore_v1: key,
          [`smirk_${asset}_spend_required_v1:${key.fingerprint}`]: latch,
        }),
      { key, latch, asset },
    );
    return {
      pair,
      sourceCommit: 'c598d23636a6d5d999565881cfad95502e404f2d',
      fingerprint: key.fingerprint,
      archive,
      transactionId,
      ...(asset === 'xmr' ? { signedWireHex } : {}),
    };
  };
}
