import type { WalletSession } from './types';
import { available } from './equivalents';

type Coin = 'btc' | 'ltc' | 'wow' | 'xmr';
export type DeskSnapshot = Record<Coin, 'current' | 'scanning' | 'unknown'> & {
  pending: boolean;
  review: boolean;
};
type Writer = (snapshot: DeskSnapshot | null) => Promise<void>;

// Only the bundled Desktop entry point supplies a writer. No commands flow back.
let writer: Writer | undefined;
export function installDeskWriter(write: Writer) { writer = write; }
export function deskSupported() { return !!writer; }

export function deskSnapshot(session: WalletSession | null, pending: boolean, review: boolean): DeskSnapshot {
  function status(asset: Coin): DeskSnapshot[Coin] {
    const b = session?.balances?.[asset];
    if (!b || session?.error || session?.lastRefreshFailed || b.error || b.stale ||
        !b.observedAt || b.observedAt > Date.now() || Date.now() - b.observedAt > 120_000) return 'unknown';
    return b.scanProgress ? 'scanning' : available(b) ? 'current' : 'unknown';
  }
  return { btc:status('btc'), ltc:status('ltc'), wow:status('wow'), xmr:status('xmr'), pending, review };
}

// Serialize revocation behind writes that have already started. Never publish a
// queued snapshot after a lock, owner change or a newer session taking over.
export function deskChannel(write: Writer) {
  let grant: {signal: AbortSignal} | null = null;
  let tail = Promise.resolve();
  const enqueue = (fn: () => Promise<void>) => {
    const done = tail.then(fn);
    tail = done.catch(() => {});
    return done;
  };
  const stop = () => {
    grant?.signal.removeEventListener('abort', revoke);
    grant = null;
    return enqueue(() => write(null));
  };
  const revoke = () => { void stop().catch(() => {}); };
  return {
    start(signal: AbortSignal) {
      signal.throwIfAborted();
      if (grant) throw Error('Local status is already enabled.');
      grant = {signal};
      signal.addEventListener('abort', revoke, {once:true});
    },
    publish(signal: AbortSignal, read: () => DeskSnapshot) {
      const current = grant;
      return enqueue(async () => {
        if (current === grant && current?.signal === signal && !signal.aborted) await write(read());
      });
    },
    active(signal: AbortSignal) { return grant?.signal === signal && !signal.aborted; },
    stop,
  };
}
export const desk = deskChannel(value => {
  if (!writer) throw Error('Desktop status is unavailable.');
  return writer(value);
});
