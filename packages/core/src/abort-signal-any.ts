/** Older Firefox and WebKit have AbortController without AbortSignal.any.
 * Keep the first cancellation reason and detach every remaining listener. */
function anySignal(sources: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  const signals = new Set(sources);
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return controller.signal;
    }
  }
  const abort = (event: Event) => {
    const source = event.currentTarget as AbortSignal;
    for (const signal of signals) signal.removeEventListener('abort', abort);
    controller.abort(source.reason);
  };
  for (const signal of signals) signal.addEventListener('abort', abort, { once: true });
  return controller.signal;
}

if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any !== 'function') {
  Object.defineProperty(AbortSignal, 'any', { value: anySignal, configurable: true, writable: true });
}
