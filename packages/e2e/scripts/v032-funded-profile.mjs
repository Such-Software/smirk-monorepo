import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';

/** Install only already encrypted test records in the fresh, disposable old extension profile. */
export function originalFundedProfile(directory) {
  return async ({ page, worker, backend }) => {
    assert.equal(backend, 'https://127.0.0.1:18443/api/v1');
    const fixture = JSON.parse(await readFile(join(directory, 'profile-install.json'), 'utf8'));
    const archive = await readFile(join(directory, 'signed.encrypted'));
    const { key, rows, ledger, latch, transactionId } = fixture;
    assert.ok(
      latch.fingerprint === key.fingerprint &&
        rows.length === 3 &&
        ledger.namespace === latch.namespace,
    );
    const empty = await worker.evaluate(
      async () => !(await chrome.storage.local.get('smirk_keystore_v1')).smirk_keystore_v1,
    );
    assert.ok(empty, 'A new test profile is required');
    await page.evaluate(
      async ({ rows, ledger }) => {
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
        await seed('smirk-wallet-wow-spend-ledger-v1', ['wallets'], (tx) => {
          const { ciphertextHex, ...header } = ledger;
          tx.objectStore('wallets').add(
            { ...header, ciphertext: hex(ciphertextHex) },
            header.namespace,
          );
        });
      },
      { rows, ledger },
    );
    await worker.evaluate(
      ({ key, latch }) =>
        chrome.storage.local.set({
          smirk_keystore_v1: key,
          ['smirk_wow_spend_required_v1:' + key.fingerprint]: latch,
        }),
      { key, latch },
    );
    return {
      sourceCommit: 'c598d23636a6d5d999565881cfad95502e404f2d',
      fingerprint: key.fingerprint,
      archive,
      transactionId,
    };
  };
}
