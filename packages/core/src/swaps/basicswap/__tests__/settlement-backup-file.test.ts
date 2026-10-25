import assert from 'node:assert/strict';
import test from 'node:test';
import { beginBrowserReadyBackupFile, downloadBrowserReadyBackupFile, reopenBrowserReadyBackupFile,
  consumeBrowserReadyBackupReadback, closeBrowserReadyBackupFile, BrowserReadyBackupFileRefusal } from '../settlement-backup-file';

const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const fixtureBytes = () => new TextEncoder().encode('Public synthetic encrypted archive fixture.');
const refusal = (cause: string) => (error: unknown) => error instanceof BrowserReadyBackupFileRefusal && error.cause === cause;
/** DOM event and activation model only. This does not qualify a real picker or durable file. */
function platform() {
  const resets: Array<() => void> = [], children = new Set<Control>();
  let active = true, selected: Control | undefined, blob: Blob | undefined, revoked = false;
  const install = (name: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    resets.push(() => { if (previous) Object.defineProperty(globalThis, name, previous); else Reflect.deleteProperty(globalThis, name); });
  };
  class Control {
    type = ''; hidden = false; href = ''; download = '';
    files: { length: number; item(index: number): File | null } | null = null;
    listeners = new Map<string, Set<(event: Event) => void>>();
    addEventListener(name: string, listener: (event: Event) => void) {
      let set = this.listeners.get(name); if (!set) this.listeners.set(name, set = new Set()); set.add(listener);
    }
    removeEventListener(name: string, listener: (event: Event) => void) { this.listeners.get(name)?.delete(listener); }
    remove() { children.delete(this); }
    click() { if (this.type === 'file') selected = this; }
    emit(name: string, trusted = true) {
      for (const listener of [...this.listeners.get(name) ?? []]) listener({ type: name, target: this, isTrusted: trusted } as unknown as Event);
    }
  }
  install('document', { body: { append(value: Control) { children.add(value); } }, createElement() { return new Control(); } });
  install('navigator', { userActivation: { get isActive() { return active; } } });
  install('URL', { createObjectURL(value: Blob) { blob = value; return 'blob:synthetic-owned-download'; }, revokeObjectURL() { revoked = true; } });
  return {
    children, active(value: boolean) { active = value; },
    input() { assert.ok(selected); return selected; },
    select(bytes: Uint8Array, trusted = true) {
      const file = new File([bytes.buffer as ArrayBuffer], 'synthetic.smkr');
      this.input().files = { length: 1, item: () => file }; this.input().emit('change', trusted);
    },
    cancel() { this.input().emit('cancel'); }, blob: () => blob, revoked: () => revoked,
    restore() { for (const reset of resets.reverse()) reset(); },
  };
}

test('only actual selected matching ciphertext produces one-use original-flow readback', async () => {
  const model = platform(), original = fixtureBytes(), expected = new Uint8Array(original), abort = new AbortController();
  const flow = beginBrowserReadyBackupFile(original, abort.signal), other = beginBrowserReadyBackupFile(expected, abort.signal);
  original.fill(0);
  try {
    downloadBrowserReadyBackupFile(flow);
    assert.deepEqual(new Uint8Array(await model.blob()!.arrayBuffer()), expected);
    assert.throws(() => consumeBrowserReadyBackupReadback(flow, { type: 'browser-ready-backup-readback' }), refusal('reference'));
    const reading = reopenBrowserReadyBackupFile(flow); model.select(expected); const proof = await reading;
    assert.throws(() => consumeBrowserReadyBackupReadback(other, proof), refusal('reference'));
    assert.throws(() => consumeBrowserReadyBackupReadback(flow, { ...proof }), refusal('reference'));
    const bytes = consumeBrowserReadyBackupReadback(flow, proof); assert.deepEqual(bytes, expected); bytes.fill(0);
    assert.throws(() => consumeBrowserReadyBackupReadback(flow, proof), refusal('reference'));
    const closing = closeBrowserReadyBackupFile(flow); assert.equal(closeBrowserReadyBackupFile(flow), closing); await closing;
    assert.equal(model.children.size, 0); assert.equal(model.revoked(), true);
  } finally { await closeBrowserReadyBackupFile(flow); await closeBrowserReadyBackupFile(other); model.restore(); }
});

test('fresh activation and download initiation do not substitute for fresh file readback', async () => {
  const model = platform(), abort = new AbortController(), flow = beginBrowserReadyBackupFile(fixtureBytes(), abort.signal);
  try {
    model.active(false); assert.throws(() => downloadBrowserReadyBackupFile(flow), refusal('gesture'));
    model.active(true); assert.throws(() => reopenBrowserReadyBackupFile(flow), refusal('busy'));
    downloadBrowserReadyBackupFile(flow);
    for (const bytes of [new Uint8Array([1]), new Uint8Array(fixtureBytes().length)]) {
      const reading = reopenBrowserReadyBackupFile(flow), rejected = assert.rejects(reading, refusal(bytes.length === fixtureBytes().length ? 'bytes' : 'size'));
      model.select(bytes); await rejected;
    }
    assert.throws(() => consumeBrowserReadyBackupReadback(flow, { type: 'browser-ready-backup-readback' }), refusal('reference'));
  } finally { await closeBrowserReadyBackupFile(flow); model.restore(); }
});

test('counterfeit selection cannot finish the actual picker and cancellation joins its terminal', async () => {
  const model = platform(), abort = new AbortController(), flow = beginBrowserReadyBackupFile(fixtureBytes(), abort.signal);
  try {
    downloadBrowserReadyBackupFile(flow); const reading = reopenBrowserReadyBackupFile(flow), rejected = assert.rejects(reading, refusal('closed'));
    let ended = false; void reading.then(() => { ended = true; }, () => { ended = true; });
    model.select(fixtureBytes(), false); await turn(); assert.equal(ended, false);
    abort.abort(); let closed = false; const closing = closeBrowserReadyBackupFile(flow).then(() => { closed = true; });
    await turn(); assert.equal(closed, false); assert.equal(model.children.has(model.input()), true);
    model.cancel(); await rejected; await closing;
    assert.equal(closed, true); assert.equal(model.children.size, 0);
  } finally { await closeBrowserReadyBackupFile(flow); model.restore(); }
});

test('close cancels an owned reader and waits for its underlying cancellation terminal', async () => {
  const model = platform(), abort = new AbortController(), flow = beginBrowserReadyBackupFile(fixtureBytes(), abort.signal);
  const stream = Blob.prototype.stream;
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; }), terminal = new Promise<void>(resolve => { release = resolve; });
  Blob.prototype.stream = () => new ReadableStream<Uint8Array>({ pull() { entered(); }, cancel() { return terminal; } });
  try {
    downloadBrowserReadyBackupFile(flow); const reading = reopenBrowserReadyBackupFile(flow), rejected = assert.rejects(reading, refusal('closed'));
    model.select(fixtureBytes()); await started;
    let closed = false; const closing = closeBrowserReadyBackupFile(flow).then(() => { closed = true; });
    await turn(); assert.equal(closed, false);
    release(); await rejected; await closing; assert.equal(closed, true);
  } finally { release?.(); Blob.prototype.stream = stream; await closeBrowserReadyBackupFile(flow); model.restore(); }
});

test('reader retirement failure stays unknown at close even when its thrown value is undefined', async () => {
  const model = platform(), abort = new AbortController(), flow = beginBrowserReadyBackupFile(fixtureBytes(), abort.signal);
  const stream = Blob.prototype.stream;
  Blob.prototype.stream = () => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(fixtureBytes()); }, cancel() { return Promise.reject(undefined); } });
  try {
    downloadBrowserReadyBackupFile(flow); const reading = reopenBrowserReadyBackupFile(flow), rejected = assert.rejects(reading, error => error instanceof AggregateError);
    model.select(fixtureBytes()); await turn(); abort.abort(); await rejected;
    await assert.rejects(closeBrowserReadyBackupFile(flow), error => error instanceof AggregateError);
  } finally { Blob.prototype.stream = stream; await closeBrowserReadyBackupFile(flow).catch(() => {}); model.restore(); }
});


test('picker cleanup attempts every removal and failed retirement cannot produce a readback', async () => {
  const model = platform(), abort = new AbortController(), flow = beginBrowserReadyBackupFile(fixtureBytes(), abort.signal);
  try {
    downloadBrowserReadyBackupFile(flow); const reading = reopenBrowserReadyBackupFile(flow), rejected = assert.rejects(reading, error => error instanceof AggregateError);
    const input = model.input(), remove = input.removeEventListener.bind(input);
    input.removeEventListener = (name, listener) => { remove(name, listener); if (name === 'change') throw undefined; };
    model.select(fixtureBytes()); await rejected;
    assert.equal(model.children.size, 0);
    assert.ok([...input.listeners.values()].every(listeners => listeners.size === 0));
    await assert.rejects(closeBrowserReadyBackupFile(flow), error => error instanceof AggregateError);
    assert.throws(() => consumeBrowserReadyBackupReadback(flow, { type: 'browser-ready-backup-readback' }), refusal('closed'));
  } finally { await closeBrowserReadyBackupFile(flow).catch(() => {}); model.restore(); }
});
