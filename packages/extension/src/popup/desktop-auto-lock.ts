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
  let pending = false;
  let expired = false;

  function stop() {
    stopped = true;
    target.clearInterval(interval);
    for (const event of events) target.removeEventListener(event, onInput, true);
    target.removeEventListener('blur', onBlur);
    target.removeEventListener('focus', check);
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

  function checkLock(justBlurred: boolean) {
    if (stopped || expired) return;
    const value = clampAutoLockMinutes(minutes());
    if (value > 0) {
      if (now() - lastInput >= value * 60_000) expire();
      return;
    }
    if (pending || (!justBlurred && target.document.hasFocus())) return;
    pending = true;
    // Native ownership distinguishes a separate Smirk window or system picker
    // from switching to another app, even if the wallet webview stays blurred.
    void appFocused().catch(() => false).then(focused => {
      pending = false;
      if (!focused && clampAutoLockMinutes(minutes()) === 0) expire();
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
  target.addEventListener('focus', check);
  target.document.addEventListener('visibilitychange', check);
  const interval = target.setInterval(check, 500);
  check();
  return stop;
}

export async function desktopAppFocused(): Promise<boolean> {
  const native = (window as Window & {
    __TAURI_INTERNALS__?: { invoke: (name: string) => Promise<boolean> };
  }).__TAURI_INTERNALS__;
  return native ? native.invoke('smirk_wallet_app_focused') : false;
}
