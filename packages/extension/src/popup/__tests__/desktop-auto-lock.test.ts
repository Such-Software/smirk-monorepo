import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SESSION_STATE, InMemoryStorage, SessionStateStore } from '@smirk/core';
import { watchDesktopAutoLock } from '../desktop-auto-lock';

function fixture(value: number, readFocus?: () => Promise<boolean>) {
  let now = 0;
  let focused = true;
  let checks: (() => void) | undefined;
  let lockCount = 0;
  let minutes = value;
  const wallet = new EventTarget();
  const document = Object.assign(new EventTarget(), { hasFocus: () => focused });
  const target = Object.assign(wallet, {
    document,
    setInterval(callback: () => void) { checks = callback; return 1; },
    clearInterval() { checks = undefined; },
  }) as unknown as Window;
  const options = {
    target,
    minutes: () => minutes,
    now: () => now,
    appFocused: () => readFocus ? readFocus() : Promise.resolve(nativeFocus),
    lock: () => { lockCount++; },
  };
  let nativeFocus = true;
  const stop = watchDesktopAutoLock(options);
  const input = (trusted = true) => {
    const event = new Event('keydown', { cancelable: true });
    Object.defineProperty(event, 'isTrusted', { value: trusted });
    return wallet.dispatchEvent(event);
  };
  return {
    stop, input,
    elapsed: (ms: number) => { now = ms; },
    tick: () => checks?.(), locked: () => lockCount,
    change: (value: number) => { minutes = value; },
    blur: () => { focused = false; wallet.dispatchEvent(new Event('blur')); },
    focus: () => { focused = true; wallet.dispatchEvent(new Event('focus')); },
    foreground: (value: boolean) => { nativeFocus = value; },
  };
}

test('focused wallet locks after inactivity despite synthetic events', () => {
  const f = fixture(5);
  f.elapsed(240_000);
  f.input(false);
  f.elapsed(299_999);
  f.tick();
  assert.equal(f.locked(), 0);
  f.elapsed(300_000);
  f.tick();
  assert.equal(f.locked(), 1);
});

test('trusted input renews an unexpired deadline but cannot renew after sleep', () => {
  const f = fixture(5);
  f.elapsed(240_000);
  f.input();
  f.elapsed(300_000);
  f.tick();
  assert.equal(f.locked(), 0);
  f.elapsed(600_000);
  assert.equal(f.input(), false);
  assert.equal(f.input(), false);
  assert.equal(f.locked(), 1);
});

test('Immediately follows app focus through wallet-owned windows and dialogs', async () => {
  const f = fixture(0);
  f.blur();
  await new Promise(setImmediate);
  assert.equal(f.locked(), 0);
  f.foreground(false);
  f.tick();
  await new Promise(setImmediate);
  assert.equal(f.locked(), 1);
});

test('an old focus check cannot lock a retired wallet or a changed timed setting', async () => {
  const retired = fixture(0);
  retired.foreground(false);
  retired.blur();
  retired.stop();
  const timed = fixture(0);
  timed.foreground(false);
  timed.blur();
  timed.change(5);
  await new Promise(setImmediate);
  assert.equal(retired.locked(), 0);
  assert.equal(timed.locked(), 0);
});

test('desktop starts at five minutes and preserves explicit values across reloads', async () => {
  const storage = new InMemoryStorage();
  const defaults = { ...DEFAULT_SESSION_STATE, ui: { ...DEFAULT_SESSION_STATE.ui, autoLockMinutes: 5 } };
  const open = () => new SessionStateStore(storage, undefined, null, defaults);
  const desktop = open();
  assert.equal((await desktop.load()).ui.autoLockMinutes, 5);
  assert.equal((await new SessionStateStore(new InMemoryStorage()).load()).ui.autoLockMinutes, 0);
  for (const minutes of [0, 60, 5]) {
    await desktop.update(s => { s.ui.autoLockMinutes = minutes; });
    assert.equal((await open().load()).ui.autoLockMinutes, minutes);
  }
});

test('transient native IPC failure cannot lock a wallet whose webview regains focus', async () => {
  let fail!: (reason: Error) => void;
  const f = fixture(0, () => new Promise((_resolve, reject) => { fail = reject; }));
  f.blur();
  f.focus();
  f.elapsed(1_000);
  fail(Error('temporary IPC failure'));
  await new Promise(setImmediate);
  f.tick();
  assert.equal(f.locked(), 0);
});

test('unavailable native focus locks conservatively after sustained webview blur', async () => {
  const f = fixture(0, async () => { throw Error('IPC unavailable'); });
  f.blur();
  await new Promise(setImmediate);
  assert.equal(f.locked(), 0);
  f.elapsed(500);
  f.tick();
  await new Promise(setImmediate);
  assert.equal(f.locked(), 1);
});

test('a native focus IPC that never returns cannot keep a blurred wallet unlocked', () => {
  const f = fixture(0, () => new Promise(() => {}));
  f.blur();
  f.elapsed(1_000);
  f.tick();
  assert.equal(f.locked(), 1);
});
