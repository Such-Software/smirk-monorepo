import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { assessAdmittedBobBtcPrimary } from './native-p8-bob-btc-readonly';

type Result = Awaited<ReturnType<typeof assessAdmittedBobBtcPrimary>>;

/** Private build only. The invoking App keeps its wallet in its own closure. */
export function PrivateBobBtcRead({ run }: Readonly<{ run(signal: AbortSignal): Promise<Result> }>) {
  const attempted = useRef<AbortController | null>(null);
  const [state, setState] = useState<'ready' | 'reading' | 'refused' | Result>('ready');
  useEffect(() => () => attempted.current?.abort(), []);
  if (typeof state !== 'string') return h('output', { 'data-testid': 'private-bob-btc-read-result' }, JSON.stringify(state));
  if (state !== 'ready') return h('p', { role: 'status' }, state === 'refused' ? 'BTC read refused' : 'Reading primary BTC');
  return h('button', { type: 'button', 'data-testid': 'private-bob-btc-read-once', onClick: async () => {
    if (attempted.current) return;
    const operation = new AbortController();
    attempted.current = operation;
    setState('reading');
    try {
      const result = await run(operation.signal);
      if (!operation.signal.aborted) setState(result);
    } catch {
      if (!operation.signal.aborted) setState('refused');
    }
  } }, 'Check primary BTC');
}
