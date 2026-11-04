import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { startVisibleRefresh } from '../visible-refresh';

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve)); };
function fixture(t: TestContext, hidden = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const doc = Object.assign(new EventTarget(), { visibilityState: hidden ? 'hidden' : 'visible' });
  const win = new EventTarget();
  let current = true;
  let allowed = true;
  let reads = 0;
  const pending: Array<{ resolve: (value: number) => void; reject: (error: Error) => void }> = [];
  const values: number[] = [];
  const errors: unknown[] = [];
  const refresh = startVisibleRefresh({
    current: () => current, canRead: () => allowed,
    read: () => { reads++; return new Promise<number>((resolve, reject) => pending.push({ resolve, reject })); },
    value: (value) => values.push(value), failure: (error) => errors.push(error), loading: () => {},
    document: doc as unknown as Document, window: win as unknown as Window,
  });
  t.after(refresh.stop);
  return { doc, win, pending, values, errors, refresh, reads: () => reads,
    revoke: () => { current = false; }, allow: (value: boolean) => { allowed = value; } };
}

test('manual, focus and timer triggers share one pending read', async (t) => {
  const f = fixture(t);
  await settle();
  const first = f.refresh.refresh();
  assert.equal(first, f.refresh.refresh());
  t.mock.timers.tick(60_000); f.win.dispatchEvent(new Event('focus'));
  await settle(); assert.equal(f.reads(), 1, 'no overlapping status requests');
  f.pending[0]!.resolve(7); await settle(); assert.deepEqual(f.values, [7]);
  t.mock.timers.tick(30_000); await settle(); assert.equal(f.reads(), 2, 'a fresh read is scheduled after completion');
});

test('hidden mount and hidden timers stay quiet; visibility and focus refresh once', async (t) => {
  const f = fixture(t, true);
  t.mock.timers.tick(60_000); await settle(); assert.equal(f.reads(), 0);
  f.doc.visibilityState = 'visible'; f.doc.dispatchEvent(new Event('visibilitychange')); f.win.dispatchEvent(new Event('focus'));
  await settle(); assert.equal(f.reads(), 1);
  f.pending[0]!.resolve(5); await settle();
  f.doc.visibilityState = 'hidden'; f.doc.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(120_000); await settle(); assert.equal(f.reads(), 1, 'no timer remains while hidden');
  f.doc.visibilityState = 'visible'; f.doc.dispatchEvent(new Event('visibilitychange')); await settle(); assert.equal(f.reads(), 2);
});

test('quick focus flurries do not refetch a just-read status', async (t) => {
  const f = fixture(t); await settle(); f.pending[0]!.resolve(5); await settle();
  f.win.dispatchEvent(new Event('focus')); await settle(); assert.equal(f.reads(), 1);
  t.mock.timers.tick(5_000); f.win.dispatchEvent(new Event('focus')); await settle(); assert.equal(f.reads(), 2);
});

test('stopping removes listeners, timers and late result commits', async (t) => {
  const f = fixture(t); await settle(); f.refresh.stop(); f.pending[0]!.resolve(10); await settle();
  t.mock.timers.tick(60_000); f.win.dispatchEvent(new Event('focus')); await f.refresh.refresh();
  assert.equal(f.reads(), 1); assert.deepEqual(f.values, []);
});

test('revoked wallet/backend scope ignores a response and cannot read again', async (t) => {
  const f = fixture(t); await settle(); f.revoke(); f.pending[0]!.resolve(10); await settle();
  t.mock.timers.tick(60_000); f.win.dispatchEvent(new Event('focus')); await f.refresh.refresh();
  assert.equal(f.reads(), 1); assert.deepEqual(f.values, []);
});

test('refused authentication suppresses future reads without clearing last value', async (t) => {
  const f = fixture(t); await settle(); f.pending[0]!.resolve(5); await settle(); f.allow(false);
  t.mock.timers.tick(30_000); await settle(); assert.equal(f.reads(), 1); assert.deepEqual(f.values, [5]);
  f.allow(true); f.win.dispatchEvent(new Event('focus')); await settle(); assert.equal(f.reads(), 2);
});

test('a failed read reports its cause and leaves the previous value intact', async (t) => {
  const f = fixture(t); await settle(); f.pending[0]!.resolve(5); await settle();
  t.mock.timers.tick(30_000); await settle(); const error = new Error('status unavailable'); f.pending[1]!.reject(error); await settle();
  assert.deepEqual(f.values, [5]); assert.deepEqual(f.errors, [error]);
});
