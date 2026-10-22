import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryStorage, type ImportIntent } from '@smirk/core';
import { replacePendingImportAfterReview, readPendingImport, writePendingImport, markPendingImportAdmitted, clearPendingImport } from '../pending-import';
const backend = 'https://selected.invalid/api';
const fingerprint = 'public-test-wallet';
const intent: ImportIntent = { kind: 'import', assets: { xmr: { kind: 'skip' }, wow: { kind: 'height', startHeight: 0 }, grin: { kind: 'resume' } } };

test('pending choices survive acknowledged admission and reload without storing scan credentials', async () => {
  const storage = new InMemoryStorage();
  assert.equal(await readPendingImport(storage, backend, fingerprint), null);
  await writePendingImport(storage, backend, fingerprint, intent);
  const pending = await readPendingImport(storage, backend, fingerprint);
  assert.equal(pending?.phase, 'pending');
  assert.deepEqual(pending?.intent, intent);
  await markPendingImportAdmitted(storage, backend, fingerprint);
  const reopened = await readPendingImport(storage, backend, fingerprint);
  assert.equal(reopened?.phase, 'admitted');
  assert.deepEqual(reopened?.intent, intent);
  assert.equal(await readPendingImport(storage, backend, 'other-wallet'), null);
  assert.equal(await readPendingImport(storage, 'https://other.invalid/api', fingerprint), null);
  await writePendingImport(storage, backend, fingerprint, intent);
  assert.equal((await readPendingImport(storage, backend, fingerprint))?.phase, 'admitted');
  await assert.rejects(writePendingImport(storage, backend, fingerprint, { ...intent, assets: { ...intent.assets, wow: { kind: 'height', startHeight: 1 } } }), /Different/);
  await clearPendingImport(storage, backend, fingerprint);
  assert.equal(await readPendingImport(storage, backend, fingerprint), null);
});
test('invalid stored metadata and uncertain writes fail closed', async () => {
  const storage = new InMemoryStorage();
  await assert.rejects(markPendingImportAdmitted(storage, backend, fingerprint));
  const failing = { get: storage.get.bind(storage), remove: storage.remove.bind(storage), set: async () => { throw new Error('storage write refused'); } };
  await assert.rejects(writePendingImport(failing, backend, fingerprint, intent), /write refused/);
  assert.equal(await readPendingImport(storage, backend, fingerprint), null);
  const silent = { ...failing, set: async () => {} };
  await assert.rejects(writePendingImport(silent, backend, fingerprint, intent), /not retained/);
  for (const data of [
    { version: 1, backendUrl: backend, fingerprint, intent, phase: 'done' },
    { version: 1, backendUrl: backend, fingerprint, intent: { kind: 'create' }, phase: 'pending' },
    { version: 1, backendUrl: backend, fingerprint, intent, phase: 'pending', scan_key: 'PUBLIC_INVALID_MARKER' },
    { version: 1, backendUrl: 'https://wrong.invalid/api', fingerprint, intent, phase: 'pending' },
  ]) {
    await assert.rejects(readPendingImport({ ...silent, get: async () => data as never }, backend, fingerprint));
  }
});
test('read failures are visible and cannot be interpreted as no pending import', async () => {
  const storage = { get: async () => { throw new Error('storage unavailable'); }, set: async () => {}, remove: async () => {} };
  await assert.rejects(readPendingImport(storage, backend, fingerprint), /unavailable/);
  await assert.rejects(writePendingImport(storage, backend, fingerprint, intent), /unavailable/);
});

test('explicit reviewed replacement resets admission and preserves the prior record when an atomic write refuses', async () => {
  const storage = new InMemoryStorage();
  await writePendingImport(storage, backend, fingerprint, intent);
  await markPendingImportAdmitted(storage, backend, fingerprint);
  const next: ImportIntent = { ...intent, assets: { ...intent.assets, wow: { kind: 'height', startHeight: 5 } } };
  const failure = { get: storage.get.bind(storage), remove: storage.remove.bind(storage), set: async () => { throw new Error('atomic write refused'); } };
  await assert.rejects(replacePendingImportAfterReview(failure, backend, fingerprint, next), /refused/);
  assert.deepEqual((await readPendingImport(storage, backend, fingerprint))?.intent, intent);
  await replacePendingImportAfterReview(storage, backend, fingerprint, next);
  const retained = await readPendingImport(storage, backend, fingerprint);
  assert.equal(retained?.phase, 'pending'); assert.deepEqual(retained?.intent, next);
});


test('only explicit reviewed replacement repairs malformed retained public choices', async () => {
  const storage = new InMemoryStorage();
  const name = `smirk:pending-import:v1:${encodeURIComponent(backend)}:${encodeURIComponent(fingerprint)}`;
  await storage.set(name, { version: 999, invalid: true });
  await assert.rejects(readPendingImport(storage, backend, fingerprint));
  await assert.rejects(writePendingImport(storage, backend, fingerprint, intent));
  await replacePendingImportAfterReview(storage, backend, fingerprint, intent);
  assert.deepEqual((await readPendingImport(storage, backend, fingerprint))?.intent, intent);
  assert.equal((await readPendingImport(storage, backend, fingerprint))?.phase, 'pending');
});
