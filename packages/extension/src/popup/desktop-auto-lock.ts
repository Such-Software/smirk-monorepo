import { clampAutoLockMinutes } from '@smirk/core';

/** The wallet view owns its idle timer. Recheck elapsed time before accepting input after sleep. */
export function watchDesktopAutoLock(options: {
  minutes: () => number;
  appFocused: () => Promise<boolean>;
  lock: () => void;
  target: Window;
  now?: () => number;
  startedAt?: number;
}): () => void {
  const { target, minutes, appFocused, lock, now = Date.now } = options;
  let lastInput = options.startedAt ?? now();
  let stopped = false;
  let expired = false;
  let focusReadStarted: number | undefined;
  let focusReadId = 0;
  let focusUnavailableSince: number | undefined;

  function stop() {
    stopped = true;
    target.clearInterval(interval);
    for (const event of events) target.removeEventListener(event, onInput, true);
    target.removeEventListener('blur', onBlur);
    target.removeEventListener('focus', onFocus);
    target.document.removeEventListener('visibilitychange', check);
  }

  function expire() {
    if (stopped || expired) return;
    expired = true;
    target.clearInterval(interval);
    lock();
  }

  function check() {
    checkLock(false);
  }

  function onBlur() {
    checkLock(true);
  }

  function webviewFocused() {
    return target.document.hasFocus() && target.document.visibilityState !== 'hidden';
  }

  function onFocus() {
    focusReadId++;
    focusReadStarted = undefined;
    focusUnavailableSince = undefined;
    check();
  }

  function checkLock(justBlurred: boolean) {
    if (stopped || expired) return;
    const value = clampAutoLockMinutes(minutes());
    if (value > 0) {
      if (now() - lastInput >= value * 60_000) expire();
      return;
    }
    if (!justBlurred && webviewFocused()) return;
    const at = now();
    if (focusReadStarted !== undefined) {
      if (at - focusReadStarted >= 1_000 && !webviewFocused()) expire();
      return;
    }
    focusReadStarted = at;
    const id = ++focusReadId;
    // Native ownership distinguishes a separate Smirk window or system picker
    // from switching to another app, even if the wallet webview stays blurred.
    void appFocused().then(focused => {
      if (id !== focusReadId) return;
      focusReadStarted = undefined;
      focusUnavailableSince = undefined;
      if (!focused && clampAutoLockMinutes(minutes()) === 0) expire();
    }, () => {
      if (id !== focusReadId) return;
      focusReadStarted = undefined;
      // A failed IPC does not mean another app took focus. A persistently
      // unavailable native result falls back to sustained webview blur.
      if (webviewFocused()) {
        focusUnavailableSince = undefined;
        return;
      }
      focusUnavailableSince ??= at;
      if (now() - focusUnavailableSince >= 500 && clampAutoLockMinutes(minutes()) === 0) expire();
    });
  }

  function onInput(event: Event) {
    if (!event.isTrusted || stopped) return;
    check();
    if (expired) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    lastInput = now();
  }

  const events = ['pointerdown', 'pointerup', 'pointermove', 'keydown', 'keyup', 'click', 'wheel', 'touchstart', 'submit'];
  for (const event of events) target.addEventListener(event, onInput, { capture: true });
  target.addEventListener('blur', onBlur);
  target.addEventListener('focus', onFocus);
  target.document.addEventListener('visibilitychange', check);
  const interval = target.setInterval(check, 500);
  check();
  return stop;
}

export async function desktopAppFocused(): Promise<boolean> {
  const native = (window as Window & {
    __TAURI_INTERNALS__?: { invoke: (name: string) => Promise<boolean> };
  }).__TAURI_INTERNALS__;
  if (!native) throw Error('Native app focus is unavailable.');
  const focused: unknown = await native.invoke('smirk_wallet_app_focused');
  if (typeof focused !== 'boolean') throw Error('Native app focus is invalid.');
  return focused;
}
