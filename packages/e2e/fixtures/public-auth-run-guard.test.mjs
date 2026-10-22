import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicAuthRunGuard, finishPublicAuthBrowser } from './public-auth-run-guard.mjs';
import { PUBLIC_AUTH } from './public-auth-policy.mjs';

const installed = () => ({ installComplete: true, pollingGuard: true, unsafe: false });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function fixture(readDocument = async () => installed(), deadlineMs = 2000) {
  const frame = {}, other = {}; let revocations = 0;
  const guard = createPublicAuthRunGuard({ readDocument, deadlineMs, revoke: () => { revocations++; } });
  guard.bind(frame);
  const navigate = () => {
    guard.beginNavigation('/tavern');
    guard.admitDocument(frame, PUBLIC_AUTH.origin + '/tavern', 'GET');
    guard.committed(frame, PUBLIC_AUTH.origin + '/tavern');
  };
  return { guard, frame, other, navigate, revocations: () => revocations };
}

test('READY is only a wakeup; current installed document and exact frame prove admission', async () => {
  const f = fixture();
  f.navigate(); f.guard.event(f.frame, 'READY');
  const epoch = await f.guard.guarded(f.frame);
  f.guard.assertEpoch(epoch); f.guard.assertSafe();
  f.guard.beginNavigation('/');
  // A delayed READY from the old document cannot authorize the new document.
  f.guard.event(f.frame, 'READY');
  assert.throws(() => f.guard.assertEpoch(epoch));
  assert.equal(f.guard.status().unsafe, true);
});

test('policy failure stays unsafe across renewal and revoke happens only once', async () => {
  const f = fixture(); f.navigate(); await f.guard.guarded(f.frame);
  assert.throws(() => f.guard.event(f.frame, 'UNSAFE'));
  assert.throws(() => f.guard.beginNavigation('/'));
  assert.throws(() => f.guard.event(f.frame, 'READY'));
  assert.equal(f.revocations(), 1);
  await assert.rejects(f.guard.guarded(f.frame));
});

test('only an expected committed navigation can excuse its lifecycle disconnect', async () => {
  const f = fixture();
  f.guard.beginNavigation('/tavern'); f.guard.event(f.frame, 'DISCONNECT');
  f.guard.admitDocument(f.frame, PUBLIC_AUTH.origin + '/tavern', 'GET');
  f.guard.committed(f.frame, PUBLIC_AUTH.origin + '/tavern');
  await f.guard.guarded(f.frame); f.guard.assertSafe();
  assert.throws(() => f.guard.event(f.frame, 'DISCONNECT'));
  const missing = fixture(); missing.guard.beginNavigation('/');
  missing.guard.event(missing.frame, 'DISCONNECT');
  assert.throws(() => missing.guard.assertSafe());
  const late = fixture(); late.guard.beginNavigation('/');
  assert.throws(() => late.guard.event(late.frame, 'CONNECT'));
});

test('foreign documents, frames, credentials and repeat connections never gain admission', async () => {
  for (const [url, method] of [[PUBLIC_AUTH.origin + '/tavern', 'POST'], ['https://other.example/tavern', 'GET'],
    ['https://user@play.wowne.ro/tavern', 'GET'], [PUBLIC_AUTH.origin + '/tavern?x=1', 'GET']]) {
    const f = fixture(); f.guard.beginNavigation('/tavern');
    assert.throws(() => f.guard.admitDocument(f.frame, url, method));
  }
  const foreign = fixture(); foreign.navigate();
  await assert.rejects(foreign.guard.guarded(foreign.other));
  const reconnect = fixture(); reconnect.navigate(); await reconnect.guard.guarded(reconnect.frame);
  reconnect.guard.event(reconnect.frame, 'CONNECT');
  assert.throws(() => reconnect.guard.event(reconnect.frame, 'CONNECT'));
});

test('both reads share one real deadline and late or hung reads fail closed', async () => {
  for (const read of [() => new Promise(() => {}), async () => { await pause(40); return installed(); }]) {
    const f = fixture(read, 15); f.navigate();
    await assert.rejects(f.guard.guarded(f.frame));
    assert.equal(f.guard.status().unsafe, true);
  }
  let calls = 0;
  const finalRead = fixture(async () => { if (++calls === 2) await pause(40); return installed(); }, 15);
  finalRead.navigate(); await assert.rejects(finalRead.guard.guarded(finalRead.frame));
  assert.equal(calls, 2);
});

test('context destruction, route epoch change and a late sticky failure invalidate pending reads', async () => {
  const destroyed = fixture(async () => { throw new Error('private context details'); });
  destroyed.navigate(); await assert.rejects(destroyed.guard.guarded(destroyed.frame), error => !error.message.includes('private context'));
  let resolve;
  const pending = fixture(() => new Promise(done => { resolve = done; })); pending.navigate();
  const read = pending.guard.guarded(pending.frame); await pause(0);
  assert.throws(() => pending.guard.event(pending.frame, 'UNSAFE'));
  resolve(installed()); await assert.rejects(read);
  const changed = fixture(); changed.navigate(); const oldEpoch = await changed.guard.guarded(changed.frame);
  changed.guard.beginNavigation('/'); assert.throws(() => changed.guard.assertEpoch(oldEpoch));
});


test('late policy and route failures invalidate provisional success after successful cleanup', async () => {
  for (const late of [f => f.guard.event(f.frame, 'UNSAFE'), f => f.guard.refuse()]) {
    const f = fixture(); f.navigate(); await f.guard.guarded(f.frame);
    let revoked = false, closed = false;
    await assert.rejects(finishPublicAuthBrowser({ guard: f.guard, revoke: async () => { revoked = true; },
      close: async () => { await pause(0); try { late(f); } catch {} closed = true; } }));
    assert.equal(revoked, true); assert.equal(closed, true);
  }
  const normal = fixture(); normal.navigate(); await normal.guard.guarded(normal.frame);
  await finishPublicAuthBrowser({ guard: normal.guard, close: async () => { normal.guard.event(normal.frame, 'DISCONNECT'); } });
  normal.guard.assertSafe();
  assert.throws(() => normal.guard.event(normal.frame, 'CONNECT'));
});

test('unknown owned cleanup wins over an already refused guard transition', async () => {
  const f = fixture(); f.navigate(); await f.guard.guarded(f.frame);
  assert.throws(() => f.guard.refuse());
  const unknown = Object.assign(new Error('owned cleanup remains unknown'), { ownedProcessesRemaining: true });
  await assert.rejects(finishPublicAuthBrowser({ guard: f.guard, close: async () => { throw unknown; } }), error => error === unknown);
});

test('sticky failure between final read resolution and admission remains closed', async () => {
  let calls = 0, f;
  f = fixture(async () => {
    if (++calls === 2) queueMicrotask(() => { try { f.guard.refuse(); } catch {} });
    return installed();
  });
  f.navigate(); await assert.rejects(f.guard.guarded(f.frame));
  assert.equal(f.guard.status().unsafe, true);
});


test('a stalled admission revocation cannot prevent owned browser cleanup', async () => {
  const f = fixture(); f.navigate(); await f.guard.guarded(f.frame);
  let closed = false;
  await assert.rejects(finishPublicAuthBrowser({ guard: f.guard, revoke: () => new Promise(() => {}), close: async () => { closed = true; } }));
  assert.equal(closed, true);
});
