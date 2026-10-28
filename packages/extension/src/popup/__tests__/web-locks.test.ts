import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixtureWebLocks, installFixtureWebLocks } from './web-locks';

function gate() {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  return { waiting, release };
}

test('shared callbacks overlap while an exclusive waiter excludes later shared callbacks', async () => {
  const locks = createFixtureWebLocks(), first = gate(), second = gate(), writer = gate();
  const events: string[] = [];
  const a = locks.request('profile', { mode: 'shared' }, async grant => {
    assert.equal(grant?.mode, 'shared'); events.push('first'); await first.waiting;
  });
  const b = locks.request('profile', { mode: 'shared' }, async () => { events.push('second'); await second.waiting; });
  await Promise.resolve();
  assert(events.includes('first') && events.includes('second'));
  await locks.request('profile', { mode: 'shared', ifAvailable: true }, grant => { assert.ok(grant); });
  const c = locks.request('profile', { mode: 'exclusive' }, async () => { events.push('writer'); await writer.waiting; });
  const d = locks.request('profile', { mode: 'shared' }, () => { events.push('late'); });
  try {
    await locks.request('profile', { mode: 'shared', ifAvailable: true }, grant => { assert.equal(grant, null); });
    await locks.request('other', {}, () => { events.push('independent'); });
    first.release(); await a;
    assert(!events.includes('writer') && !events.includes('late'));
    second.release(); await b; await Promise.resolve();
    assert(events.includes('writer') && !events.includes('late'));
  } finally { first.release(); second.release(); writer.release(); }
  await Promise.all([a, b, c, d]);
  assert(events.indexOf('writer') < events.indexOf('late'));
  await locks.assertDrained();
});

test('ifAvailable refuses contention and callback values and errors propagate after retirement', async () => {
  const locks = createFixtureWebLocks(), held = gate(), abort = new AbortController();
  const value = {}, failure = new Error('Synthetic callback failure');
  const first = locks.request('profile', { signal: abort.signal }, async () => { await held.waiting; return value; });
  try {
    abort.abort();
    await locks.request('profile', { mode: 'shared', ifAvailable: true }, grant => { assert.equal(grant, null); });
    await locks.request('profile', { ifAvailable: true }, grant => { assert.equal(grant, null); });
  } finally { held.release(); }
  assert.equal(await first, value, 'abort after grant does not retire the callback early');
  for (const operation of [() => { throw failure; }, async () => { throw failure; }]) {
    await assert.rejects(locks.request('profile', { ifAvailable: true }, grant => {
      assert.ok(grant); return operation();
    }), error => error === failure);
  }
  assert.equal(await locks.request('profile', { ifAvailable: true }, grant => { assert.ok(grant); return value; }), value);
  await locks.assertDrained();
});

test('queued cancellation removes only the canceled waiter and preserves its exact reason', async () => {
  const locks = createFixtureWebLocks(), held = gate(), abort = new AbortController();
  const first = locks.request('profile', {}, async () => { await held.waiting; });
  let entered = false;
  const canceled = assert.rejects(locks.request('profile', { signal: abort.signal }, () => { entered = true; }), reason => reason === abort.signal.reason);
  const survivor = locks.request('profile', {}, () => 'survivor');
  try { abort.abort(new Error('Synthetic queued cancellation')); await canceled; }
  finally { held.release(); }
  await first; assert.equal(await survivor, 'survivor'); assert.equal(entered, false);
  await assert.rejects(locks.request('profile', { signal: abort.signal }, () => { entered = true; }), reason => reason === abort.signal.reason);
  assert.equal(entered, false);
  await locks.assertDrained();
});

test('scoped hosts restore the prior navigator and explicit missing locks stay missing', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  try {
    const fixture = installFixtureWebLocks();
    assert.equal(globalThis.navigator.locks, fixture.locks);
    await fixture.restore();
    assert.equal(globalThis.navigator.locks, undefined);
  } finally {
    if (prior) Object.defineProperty(globalThis, 'navigator', prior);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});
