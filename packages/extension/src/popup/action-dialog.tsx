import { render } from 'preact';
import { useEffect, useMemo, useRef } from 'preact/hooks';

let requestOpen = false;

/** A hidden document no longer cancels the dialog (tab switch, screenshot tools, popup blur); pagehide and abort still do.
 * Explicit in-app consent works in native WebViews without a browser dialog delegate. */
function requestAction(
  message: string,
  confirmation: boolean,
  signal?: AbortSignal,
  labels = { title: confirmation ? 'Confirm action' : 'Message', proceed: confirmation ? 'Continue' : 'Close' },
): Promise<boolean> {
  if (requestOpen || typeof document === 'undefined' || typeof window === 'undefined'
    || !document.body || signal?.aborted) return Promise.resolve(false);
  requestOpen = true;
  const previousFocus = document.activeElement;
  const host = document.createElement('div');
  document.body.appendChild(host);
  return new Promise(resolve => {
    let closed = false;
    let panel: HTMLDivElement | null = null;
    let cancel: HTMLButtonElement | null = null;
    let proceed: HTMLButtonElement | null = null;
    const finish = (accepted: boolean) => {
      if (closed) return;
      closed = true;
      document.removeEventListener('focusin', focus, true);
      document.removeEventListener('keydown', keyboard, true);
      window.removeEventListener('pagehide', abort);
      signal?.removeEventListener('abort', abort);
      render(null, host);
      host.remove();
      requestOpen = false;
      if (document.visibilityState === 'visible' && previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
      resolve(accepted);
    };
    const abort = () => finish(false);
    const first = () => cancel ?? proceed;
    const focus = () => { if (!closed && panel && !panel.contains(document.activeElement)) first()?.focus(); };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
      if (event.key === 'Tab') {
        event.preventDefault(); event.stopPropagation();
        const controls = [cancel, proceed].filter((item): item is HTMLButtonElement => item !== null);
        const index = controls.indexOf(document.activeElement as HTMLButtonElement);
        const next = index < 0 ? (event.shiftKey ? controls.at(-1) : controls[0])
          : controls[(index + (event.shiftKey ? controls.length - 1 : 1)) % controls.length];
        next?.focus();
      }
    };
    document.addEventListener('focusin', focus, true);
    document.addEventListener('keydown', keyboard, true);
    window.addEventListener('pagehide', abort, { once: true });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { finish(false); return; }
    try {
      render(<div style={{ position: 'fixed', inset: 0, zIndex: 100001, background: 'rgba(0,0,0,0.75)', display: 'grid', placeItems: 'center', padding: 16 }}>
        <div ref={element => { panel = element; }} role="dialog" aria-modal="true" aria-labelledby="action-dialog-title" aria-describedby="action-dialog-message"
          data-testid="action-dialog" onKeyDown={event => event.stopPropagation()}
          style={{ maxWidth: 400, width: '100%', padding: 20, borderRadius: 10, background: 'var(--smirk-bg, #18181b)', color: 'var(--smirk-fg, #fff)', border: '1px solid var(--smirk-border, #444)' }}>
          <h2 id="action-dialog-title" style={{ marginTop: 0, fontSize: 17 }}>{labels.title}</h2>
          <p id="action-dialog-message" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 13 }}>{message}</p>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            {confirmation && <button ref={element => { cancel = element; }} type="button" data-testid="action-dialog-cancel" onClick={() => finish(false)}>Cancel</button>}
            <button ref={element => { proceed = element; }} type="button" data-testid="action-dialog-continue" onClick={() => finish(confirmation)}>{labels.proceed}</button>
          </div>
        </div>
      </div>, host);
      first()?.focus();
    } catch { finish(false); }
  });
}

export function confirmAction(message: string, signal?: AbortSignal): Promise<boolean> {
  return requestAction(message, true, signal);
}

export function confirmPaymentFee(message: string, signal?: AbortSignal): Promise<boolean> {
  return requestAction(message, true, signal, { title: 'Review payment fee', proceed: 'Send payment' });
}

export async function showMessage(message: string, signal?: AbortSignal): Promise<void> {
  await requestAction(message, false, signal);
}

/** Route/wallet changes invalidate an awaiting caller before its next write. */
export function useActionDialogScope(...scope: unknown[]): { signal: AbortSignal; isCurrent(): boolean } {
  const controller = useMemo(() => new AbortController(), scope);
  const current = useRef(controller);
  current.current = controller;
  useEffect(() => () => controller.abort(), [controller]);
  return { signal: controller.signal, isCurrent: () => current.current === controller && !controller.signal.aborted };
}
