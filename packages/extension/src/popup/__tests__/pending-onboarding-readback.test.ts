import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryStorage, type ImportIntent } from '@smirk/core';
import { readPendingCreate, writePendingCreate, retainPendingCreateOrigin } from '../pending-create';
import { readPendingImport, writePendingImport, markPendingImportAdmitted,
  replacePendingImportAfterReview, replacePendingCreateWithImportAfterReview } from '../pending-import';

const backend = 'https://selected.invalid/api';
const fingerprint = 'public-onboarding-fixture';
const intent: ImportIntent = { kind: 'import', assets: {
  xmr: { kind: 'skip' }, wow: { kind: 'height', startHeight: 0 }, grin: { kind: 'resume' },
} };

/** Simulate Chrome storage returning object keys alphabetically, including nested choices. */
function sortedReadback(mutate: (value: unknown) => unknown = value => value) {
  const memory = new InMemoryStorage();
  return {
    async get<T>(key: string): Promise<T | null> {
      const value = await memory.get<unknown>(key);
      if (value === null) return null;
      const reordered = JSON.parse(JSON.stringify(value, (_key, item: unknown) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
        return Object.fromEntries(Object.keys(item).sort().map(key => [key, (item as Record<string, unknown>)[key]]));
      }));
      return mutate(reordered) as T;
    },
    set: memory.set.bind(memory),
    remove: memory.remove.bind(memory),
  };
}

test('Create survives sorted storage readback and retains its birthday and every scan origin', async () => {
  const storage = sortedReadback();
  const first = await writePendingCreate(storage, backend, fingerprint);
  await retainPendingCreateOrigin(storage, backend, fingerprint, 'wow', 0);
  await retainPendingCreateOrigin(storage, backend, fingerprint, 'grin', 12);
  const reopened = await readPendingCreate(storage, backend, fingerprint);
  assert.equal(reopened?.createdAt, first.createdAt);
  assert.deepEqual(reopened?.startHeights, { wow: 0, grin: 12 });
  assert.deepEqual(await writePendingCreate(storage, backend, fingerprint), reopened);
  await assert.rejects(retainPendingCreateOrigin(storage, backend, fingerprint, 'wow', 1));
});

test('Import acknowledgement, equivalent choices and reviewed replacement tolerate sorted keys', async () => {
  const storage = sortedReadback();
  await writePendingImport(storage, backend, fingerprint, intent);
  await markPendingImportAdmitted(storage, backend, fingerprint);
  const equivalent: ImportIntent = { assets: {
    grin: { kind: 'resume' }, wow: { startHeight: 0, kind: 'height' }, xmr: { kind: 'skip' },
  }, kind: 'import' };
  await writePendingImport(storage, backend, fingerprint, equivalent);
  assert.equal((await readPendingImport(storage, backend, fingerprint))?.phase, 'admitted');
  const changed: ImportIntent = { ...intent, assets: { ...intent.assets, wow: { kind: 'height', startHeight: 4 } } };
  await assert.rejects(writePendingImport(storage, backend, fingerprint, changed));
  await replacePendingImportAfterReview(storage, backend, fingerprint, changed);
  const revised = await readPendingImport(storage, backend, fingerprint);
  assert.equal(revised?.phase, 'pending');
  assert.deepEqual(revised?.intent, changed);
});

test('reviewed Create-to-Import transition retains its sorted target before removing Create', async () => {
  const storage = sortedReadback();
  await writePendingCreate(storage, backend, fingerprint);
  let removed = false;
  const guarded = { ...storage, async remove(key: string) {
    assert.deepEqual((await readPendingImport(storage, backend, fingerprint))?.intent, intent);
    removed = true;
    await storage.remove(key);
  } };
  await replacePendingCreateWithImportAfterReview(guarded, backend, fingerprint, intent);
  assert.equal(removed, true);
  assert.equal(await readPendingCreate(storage, backend, fingerprint), null);
  assert.deepEqual((await readPendingImport(storage, backend, fingerprint))?.intent, intent);
});

test('sorted readback still refuses changed birthdays and premature import acknowledgement', async () => {
  const changedBirthday = sortedReadback(value => {
    const record = value as Record<string, unknown>;
    return typeof record.createdAt === 'number' ? { ...record, createdAt: record.createdAt - 1 } : record;
  });
  await assert.rejects(writePendingCreate(changedBirthday, backend, fingerprint));
  const changedPhase = sortedReadback(value => {
    const record = value as Record<string, unknown>;
    return record.phase === 'pending' ? { ...record, phase: 'admitted' } : record;
  });
  await assert.rejects(writePendingImport(changedPhase, backend, fingerprint, intent));
});
