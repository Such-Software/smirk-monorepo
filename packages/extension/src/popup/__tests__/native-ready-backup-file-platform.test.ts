/** Actual compiled browser bridge under an inert DOM/activation model, no physical picker. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { beginReadyBackupPlatformFile, saveReadyBackupPlatformFile, reopenReadyBackupPlatformFile, closeReadyBackupPlatformFile, READY_BACKUP_FILE_PLATFORM } from '../native-ready-backup-file-platform';
const turn = () => new Promise<void>(yes => setImmediate(yes));
test('fixed browser bridge launches synchronously, consumes only its own trusted selection and joins cancellation', async t => {
  const resets: (() => void)[] = [], nodes = new Set<Control>(); let selected: Control | undefined, active = true, clicks = 0;
  function install(name: string, value: unknown) { const old = Object.getOwnPropertyDescriptor(globalThis, name); Object.defineProperty(globalThis, name, { configurable: true, value }); resets.push(() => { if (old) Object.defineProperty(globalThis, name, old); else Reflect.deleteProperty(globalThis, name); }); }
  class Control {
    type = ''; files: {length: number; item(): File} | undefined; handlers = new Map<string, Set<(event: Event) => void>>();
    addEventListener(key: string, fn: (event: Event) => void) { if (!this.handlers.has(key)) this.handlers.set(key, new Set()); this.handlers.get(key)!.add(fn); }
    removeEventListener(key: string, fn: (event: Event) => void) { this.handlers.get(key)?.delete(fn); }
    remove() { nodes.delete(this); } click() { clicks++; if (this.type === 'file') selected = this; }
    emit(key: string) { for (const fn of this.handlers.get(key) ?? []) fn({target: this, isTrusted: true} as unknown as Event); }
  }
  install('document', {body: {append(node: Control) {nodes.add(node);}}, createElement() {return new Control();}});
  install('navigator', {userActivation: {get isActive() {return active;}}}); install('URL', {createObjectURL: () => 'blob:inert', revokeObjectURL() {}});
  t.after(() => { for (const reset of resets.reverse()) reset(); });
  const original = new Uint8Array([12, 34]), abort = new AbortController(), handle = beginReadyBackupPlatformFile(original, abort.signal);
  assert.equal(READY_BACKUP_FILE_PLATFORM, 'browser'); assert.throws(() => saveReadyBackupPlatformFile({}));
  active = false; assert.throws(() => saveReadyBackupPlatformFile(handle)); active = true;
  assert.equal(saveReadyBackupPlatformFile(handle), undefined); assert.equal(clicks, 1);
  const read = reopenReadyBackupPlatformFile(handle); assert.equal(clicks, 2); assert(selected);
  selected.files = {length: 1, item: () => new File([original], 'inert.smkr')}; selected.emit('change');
  const output = await read; assert.deepEqual(output, original); output.fill(0); await closeReadyBackupPlatformFile(handle);
  const canceled = beginReadyBackupPlatformFile(original, abort.signal); saveReadyBackupPlatformFile(canceled);
  const pending = reopenReadyBackupPlatformFile(canceled), refusal = assert.rejects(pending); const closing = closeReadyBackupPlatformFile(canceled);
  let done = false; void closing.then(() => {done = true;}); await turn(); assert.equal(done, false);
  selected!.emit('cancel'); await refusal; await closing; assert.equal(nodes.size, 0);
});
