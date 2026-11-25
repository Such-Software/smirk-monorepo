import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { bobBtcRetainedPacketMaxBytes, type assessAdmittedBobBtcPrimary } from './native-p8-bob-btc-readonly';

type Result = Awaited<ReturnType<typeof assessAdmittedBobBtcPrimary>>;

/** Private build only. The invoking App keeps its wallet in its own closure. */
export function PrivateBobBtcRead({ run }: Readonly<{ run(packet: Uint8Array, signal: AbortSignal): Promise<Result> }>) {
  const attempted = useRef<AbortController | null>(null);
  const [state, setState] = useState<'ready' | 'reading' | 'refused' | Result>('ready');
  useEffect(() => () => attempted.current?.abort(), []);
  if (typeof state !== 'string') return h('output', { 'data-testid': 'private-bob-btc-read-result' }, JSON.stringify(state));
  if (state !== 'ready') return h('p', { role: 'status' }, state === 'refused' ? 'BTC read refused' : 'Reading primary BTC');
  return h('label', null, 'Check primary BTC', h('input', {
    type: 'file', accept: 'application/json,.json', 'data-testid': 'private-bob-btc-read-packet',
    onChange: async event => {
      const input = event.currentTarget;
      const file = input.files?.length === 1 ? input.files[0] : null;
      input.value = '';
      if (attempted.current || !file || file.size < 1 || file.size > bobBtcRetainedPacketMaxBytes) return;
      const operation = new AbortController();
      attempted.current = operation;
      setState('reading');
      let packet: Uint8Array | undefined;
      try {
        packet = new Uint8Array(await file.arrayBuffer());
        operation.signal.throwIfAborted();
        const result = await run(packet, operation.signal);
        if (!operation.signal.aborted) setState(result);
      } catch {
        if (!operation.signal.aborted) setState('refused');
      } finally {
        packet?.fill(0);
      }
    },
  }));
}
