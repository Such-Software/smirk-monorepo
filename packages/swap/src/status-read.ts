export const STATUS_READ_TIMEOUT_MS = 30_000;

/** A read-only status request may wait for a provider slot or an HTTP body. */
export async function readBeforeAbort<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([read(), aborted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
