import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseFollowerBackupFolder, supportsFollowerBackupFolder, writeFollowerBackupFolder } from '../follower-backup-folder';

test('only a user-selected extension folder can receive separate, byte-checked archive generations', async t => {
  const files = new Map<string, Blob>();
  let corrupt = false;
  const directory = {
    async getFileHandle(name: string, options?: { create: boolean }) {
      if (!files.has(name) && !options?.create) throw new DOMException('Missing', 'NotFoundError');
      return {
        async createWritable() {
          return { async write(blob: Blob) { files.set(name, blob); }, async close() {}, async abort() {} };
        },
        async getFile() { const blob = files.get(name)!; return corrupt ? new Blob([new Uint8Array(blob.size)]) : blob; },
      };
    },
  };
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousActivation = Object.getOwnPropertyDescriptor(navigator, 'userActivation');
  let active = false;
  const location = { protocol: 'https:' };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {location, showDirectoryPicker: async () => directory} });
  Object.defineProperty(navigator, 'userActivation', {configurable: true, get: () => ({isActive: active})});
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (previousActivation) Object.defineProperty(navigator, 'userActivation', previousActivation); else Reflect.deleteProperty(navigator, 'userActivation');
  });
  assert.equal(supportsFollowerBackupFolder(), false);
  location.protocol = 'chrome-extension:';
  await assert.rejects(chooseFollowerBackupFolder(), /Choose/);
  active = true;
  const grant = await chooseFollowerBackupFolder();
  active = false;
  const controller = new AbortController();
  for (const value of [7, 9]) {
    const encrypted = Uint8Array.of(value);
    assert.deepEqual(await writeFollowerBackupFolder(grant, encrypted, controller.signal), encrypted);
  }
  assert.equal(files.size, 2);
  assert.deepEqual(await Promise.all([...files.values()].map(async blob => new Uint8Array(await blob.arrayBuffer())[0])), [7,9]);
  corrupt = true;
  await assert.rejects(writeFollowerBackupFolder(grant, Uint8Array.of(10), controller.signal), /contents changed/);
  await assert.rejects(writeFollowerBackupFolder({...grant}, Uint8Array.of(10), controller.signal), /unavailable/);
  controller.abort();
  await assert.rejects(writeFollowerBackupFolder(grant, Uint8Array.of(10), controller.signal), {name:'AbortError'});
  assert.equal(files.size, 3);
});
