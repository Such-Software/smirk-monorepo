/** Fixed wrapper lifecycle with inert IPC promise only. Actual IPC has separate source tests. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
let identity = 0;
const turn = () => new Promise<void>(yes => setImmediate(yes));
test('desktop wrapper owns its copy, joins actual IPC terminal on close and never offers browser reopen', async t => {
  let resolve!: (bytes: Uint8Array) => void; const pending = new Promise<Uint8Array>(yes => {resolve = yes;});
  const m = {bytes: undefined as Uint8Array | undefined, signal: undefined as AbortSignal | undefined, calls: 0,
    save(bytes: Uint8Array, signal: AbortSignal) {this.calls++; this.bytes = bytes; this.signal = signal; return pending;}};
  const key = '__inertDesktopWrapper' + identity++; Object.defineProperty(globalThis, key, {configurable: true, value: m}); t.after(() => Reflect.deleteProperty(globalThis, key));
  const output = await build({entryPoints: [fileURLToPath(new URL('../native-ready-backup-file-platform.ts', import.meta.url))], bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
    plugins: [{name: 'inert-ipc-leaf-only', setup(b) {b.onResolve({filter: /^\.\/native-ready-backup-file$/}, () => ({path: 'fixed', namespace: 'inert-ipc'})); b.onLoad({filter: /^fixed$/, namespace: 'inert-ipc'}, () => ({contents: `export const saveNativeReadyBackupFile=(...a)=>globalThis[${JSON.stringify(key)}].save(...a);`}));}}]});
  const api = await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0]!.contents).toString('base64') + '#' + identity++) as typeof import('../native-ready-backup-file-platform');
  const input = new Uint8Array([9, 8]), handle = api.beginReadyBackupPlatformFile(input, new AbortController().signal); input.fill(0);
  assert.equal(api.READY_BACKUP_FILE_PLATFORM, 'desktop'); assert.throws(() => api.saveReadyBackupPlatformFile({}));
  const task = api.saveReadyBackupPlatformFile(handle); assert.deepEqual(m.bytes, new Uint8Array([9, 8])); assert.equal(m.calls, 1);
  assert.throws(() => api.saveReadyBackupPlatformFile(handle)); await assert.rejects(api.reopenReadyBackupPlatformFile(handle));
  const close = api.closeReadyBackupPlatformFile(handle); assert.equal(api.closeReadyBackupPlatformFile(handle), close);
  let done = false; void close.then(() => {done = true;}); await turn(); assert.equal(done, false); assert.equal(m.signal!.aborted, true);
  const refusal = assert.rejects(task); const raw = new Uint8Array([9, 8]); resolve(raw); await refusal; await close;
  assert(raw.every(byte => byte === 0)); assert(m.bytes!.every(byte => byte === 0));
  assert.throws(() => api.saveReadyBackupPlatformFile(handle));
});
