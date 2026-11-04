import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryStorage, onboardingWalletBirthday, type ImportIntent } from '@smirk/core';
import { readPendingCreate, writePendingCreate, clearPendingCreate, retainPendingCreateOrigin } from '../pending-create';
import { writePendingImport, readPendingImport, replacePendingCreateWithImportAfterReview } from '../pending-import';
import { pendingOnboardingKey } from '../pending-onboarding-scope';
const backend = 'https://selected.invalid/api';
const fingerprint = 'public-fixture-wallet';
const imported: ImportIntent = { kind: 'import', assets: { xmr: { kind: 'skip' }, wow: { kind: 'skip' }, grin: { kind: 'skip' } } };

test('Create retains its original birthday and every chosen scan origin across reopen and partial completion', async () => {
  const storage = new InMemoryStorage();
  const first = await writePendingCreate(storage, backend, fingerprint);
  assert.equal(first.intent.kind, 'create'); assert.ok(first.createdAt <= Math.floor(Date.now() / 1000));
  await retainPendingCreateOrigin(storage, backend, fingerprint, 'wow', 0);
  const reopened = await readPendingCreate(storage, backend, fingerprint);
  assert.equal(reopened?.createdAt, first.createdAt); assert.equal(reopened?.startHeights?.wow, 0);
  assert.deepEqual(await writePendingCreate(storage, backend, fingerprint), reopened);
  await retainPendingCreateOrigin(storage, backend, fingerprint, 'wow', 0);
  await assert.rejects(retainPendingCreateOrigin(storage, backend, fingerprint, 'wow', 1), /cannot change/);
  await assert.rejects(writePendingImport(storage, backend, fingerprint, imported), /retained create/);
  assert.equal(await readPendingCreate(storage, 'https://other.invalid/api', fingerprint), null);
  await clearPendingCreate(storage, backend, fingerprint);
  assert.equal(await readPendingCreate(storage, backend, fingerprint), null);
  await writePendingImport(storage, backend, fingerprint, imported);
  await assert.rejects(writePendingCreate(storage, backend, fingerprint), /retained import/);
});

test('Create malformed storage and uncertain writes refuse without inventing a replacement timestamp', async () => {
  const storage = new InMemoryStorage();
  const key = pendingOnboardingKey('create', backend, fingerprint);
  const first = await writePendingCreate(storage, backend, fingerprint);
  for (const invalid of [{ ...first, createdAt: undefined }, { ...first, createdAt: 0 }, { ...first, createdAt: Infinity },
    { ...first, startHeights: { wow: -1 } }, { ...first, startHeights: { btc: 0 } }, { ...first, secret: 'PUBLIC_INVALID_MARKER' }]) {
    await storage.set(key, invalid); await assert.rejects(readPendingCreate(storage, backend, fingerprint));
    await assert.rejects(writePendingCreate(storage, backend, fingerprint));
  }
  await storage.remove(key);
  const failed = { get: storage.get.bind(storage), remove: storage.remove.bind(storage), set: async () => { throw new Error('write refused'); } };
  await assert.rejects(writePendingCreate(failed, backend, fingerprint), /write refused/);
  assert.equal(await readPendingCreate(storage, backend, fingerprint), null);
  await assert.rejects(writePendingCreate({ ...failed, set: async () => {} }, backend, fingerprint), /not retained/);
  await writePendingCreate(storage, backend, fingerprint);
  await assert.rejects(clearPendingCreate({ ...failed, remove: async () => {} }, backend, fingerprint), /not retained/);
});

test('only an explicit Create may reuse a retained Unix-second birthday', () => {
  const time = Math.floor(Date.now() / 1000) - 60;
  assert.equal(onboardingWalletBirthday({ kind: 'create' }, time, false), time);
  assert.equal(onboardingWalletBirthday({ kind: 'create' }, time, true), undefined);
  assert.throws(() => onboardingWalletBirthday(imported, time, false));
  assert.throws(() => onboardingWalletBirthday(undefined, time, false));
  for (const invalid of [0, -1, NaN, Infinity, time + 3600]) assert.throws(() => onboardingWalletBirthday({ kind: 'create' }, invalid, false));
});


test('reviewed Create-to-Import transition retains a blocking intent through every uncertain phase', async () => {
  const storage = new InMemoryStorage();
  const original = await writePendingCreate(storage, backend, fingerprint);
  const failedWrite = { get: storage.get.bind(storage), remove: storage.remove.bind(storage), set: async () => { throw new Error('write refused'); } };
  await assert.rejects(replacePendingCreateWithImportAfterReview(failedWrite, backend, fingerprint, imported), /write refused/);
  assert.deepEqual(await readPendingCreate(storage, backend, fingerprint), original);
  assert.equal(await readPendingImport(storage, backend, fingerprint), null);
  const failedRemove = { get: storage.get.bind(storage), set: storage.set.bind(storage), remove: async () => { throw new Error('remove refused'); } };
  await assert.rejects(replacePendingCreateWithImportAfterReview(failedRemove, backend, fingerprint, imported), /remove refused/);
  assert.deepEqual(await readPendingCreate(storage, backend, fingerprint), original);
  assert.deepEqual((await readPendingImport(storage, backend, fingerprint))?.intent, imported);
  await assert.rejects(writePendingCreate(storage, backend, fingerprint), /retained import/);
  await assert.rejects(writePendingImport(storage, backend, fingerprint, imported), /retained create/);
  await replacePendingCreateWithImportAfterReview(storage, backend, fingerprint, imported);
  assert.equal(await readPendingCreate(storage, backend, fingerprint), null);
  assert.equal((await readPendingImport(storage, backend, fingerprint))?.phase, 'pending');
});
