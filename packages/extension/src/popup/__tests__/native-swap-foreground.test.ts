import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NativeSwapForeground, NativeSwapForegroundRefusal } from '../native-swap-foreground';

function fixture() {
  let owned = true, foreground = true;
  const gate = new NativeSwapForeground(() => { if (!owned) throw new Error('Original owner revoked.'); },
    () => { if (!foreground) throw new Error('Wallet is not in the foreground.'); });
  return { gate, revoke: () => { owned = false; }, blur: () => { foreground = false; gate.suspend(); }, focus: () => { foreground = true; } };
}
test('suspension aborts old work synchronously without revoking original ownership', () => {
  const f = fixture(), first = f.gate.capture(); let callback = false;
  first.signal.addEventListener('abort', () => {
    callback = true; assert.throws(() => f.gate.capture(), NativeSwapForegroundRefusal);
  });
  f.blur(); assert.equal(callback, true); assert.equal(first.signal.aborted, true);
  f.focus(); assert.throws(() => f.gate.capture(), NativeSwapForegroundRefusal);
  f.gate.resume(); const second = f.gate.capture(); second.assertCurrent();
  assert.throws(() => first.assertCurrent(), NativeSwapForegroundRefusal);
  assert.notEqual(first.signal, second.signal);
});
test('explicit resume cannot revive a revoked owner or admit background work', () => {
  const f = fixture(); f.blur(); assert.throws(() => f.gate.resume());
  f.focus(); f.revoke(); assert.throws(() => f.gate.resume());
  assert.throws(() => f.gate.capture(), NativeSwapForegroundRefusal);
});
test('close is permanent across later focus and resume attempts', () => {
  const f = fixture(), scope = f.gate.capture(); f.gate.close(); f.focus();
  assert.equal(scope.signal.aborted, true); assert.throws(() => f.gate.resume(), NativeSwapForegroundRefusal);
  assert.throws(() => scope.assertCurrent(), NativeSwapForegroundRefusal);
});
test('each explicit resume invalidates all earlier foreground grants', () => {
  const f = fixture(), retained = [f.gate.capture()];
  for (let n = 0; n < 4; n++) {
    f.blur(); f.focus(); f.gate.resume();
    for (const previous of retained) assert.throws(() => previous.assertCurrent(), NativeSwapForegroundRefusal);
    retained.push(f.gate.capture()); retained.at(-1)!.assertCurrent();
  }
});
test('owner checks cannot reentrantly suspend then expose a successful scope', () => {
  let gate!: NativeSwapForeground, suspend = false;
  gate = new NativeSwapForeground(() => { if (suspend) gate.suspend(); }, () => {});
  const scope = gate.capture(); suspend = true;
  assert.throws(() => scope.assertCurrent(), NativeSwapForegroundRefusal);
  assert.equal(scope.signal.aborted, true);
});

test('abort callbacks cannot resume work inside the same suspension', () => {
  const f = fixture(), scope = f.gate.capture();
  scope.signal.addEventListener('abort', () => {
    assert.throws(() => f.gate.resume(), NativeSwapForegroundRefusal);
  });
  f.gate.suspend(); assert.throws(() => f.gate.capture(), NativeSwapForegroundRefusal);
});
test('a new suspension during resume checks cannot be overwritten by a fresh epoch', () => {
  let gate!: NativeSwapForeground, interrupt = false;
  gate = new NativeSwapForeground(() => { if (interrupt) gate.suspend(); }, () => {});
  gate.suspend(); interrupt = true;
  assert.throws(() => gate.resume(), NativeSwapForegroundRefusal);
  assert.throws(() => gate.capture(), NativeSwapForegroundRefusal);
});

test('genuine epoch suspension notifies its owner and subscription cleanup prevents later callbacks', () => {
  const f = fixture(); let notifications = 0;
  const remove = f.gate.subscribeSuspension(() => { notifications++; });
  f.blur(); assert.equal(notifications, 1); f.focus(); f.gate.resume();
  remove(); f.blur(); assert.equal(notifications, 1);
});
