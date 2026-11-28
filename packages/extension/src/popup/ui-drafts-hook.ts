import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { UiDraftStore } from './ui-drafts';

/**
 * useDraft: state that survives the popup being destroyed on blur.
 * Writes are debounced and flushed immediately when the page hides or loses focus (the opposite of cancelling).
 * `restored` is true once a saved value has been applied; `ready` is true after the first load attempt.
 */
export function useDraft<T>(store: UiDraftStore | null, name: string, scope: string | null, initial: T): { value: T; set: (next: T | ((prev: T) => T)) => void; clear: () => void; ready: boolean; restored: boolean } {
  const [value, setValue] = useState<T>(initial);
  const [ready, setReady] = useState(false), [restored, setRestored] = useState(false);
  const latest = useRef(value); latest.current = value;
  const dirty = useRef(false), timer = useRef<ReturnType<typeof setTimeout> | null>(null), loadedScope = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true; setReady(false); setRestored(false);
    // A new scope (wallet switch) starts empty: the previous scope's text was already flushed under its own scope,
    // and a load still pending for it is dropped by `live`.
    if (loadedScope.current !== undefined && loadedScope.current !== scope) {
      dirty.current = false; if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      latest.current = initial; setValue(initial);
    }
    loadedScope.current = scope;
    if (!store || !scope) { setReady(true); return; }
    void store.load<T>(name, scope).then(saved => { if (!live) return; if (saved !== null && !dirty.current) { setValue(saved); setRestored(true); } setReady(true); });
    return () => { live = false; };
  }, [store, name, scope]);
  const flush = useCallback(() => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (store && scope && dirty.current) { dirty.current = false; void store.save(name, scope, latest.current); }
  }, [store, name, scope]);
  useEffect(() => {
    const onHide = () => flush(), onVis = () => { if (document.visibilityState !== 'visible') flush(); };
    window.addEventListener('blur', onHide); window.addEventListener('pagehide', onHide); document.addEventListener('visibilitychange', onVis);
    return () => { flush(); window.removeEventListener('blur', onHide); window.removeEventListener('pagehide', onHide); document.removeEventListener('visibilitychange', onVis); };
  }, [flush]);
  const set = useCallback((next: T | ((prev: T) => T)) => {
    const resolved = typeof next === 'function' ? (next as (p: T) => T)(latest.current) : next;
    latest.current = resolved; dirty.current = true; setValue(resolved);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 250);
  }, [flush]);
  const clear = useCallback(() => { dirty.current = false; if (timer.current) { clearTimeout(timer.current); timer.current = null; } if (store) void store.remove(name); setValue(initial); setRestored(false); }, [store, name]);
  return { value, set, clear, ready, restored };
}
