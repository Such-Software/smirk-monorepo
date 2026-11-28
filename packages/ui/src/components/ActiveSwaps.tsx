import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { getAsset } from '@smirk/assets';
import { formatAmountWithTicker } from '../format';
import type { SwapSummary } from './SwapTab';

export function swapAmount(amount: string, asset: string): string {
  return /^[0-9]{1,80}$/.test(amount) && getAsset(asset)
    ? formatAmountWithTicker(BigInt(amount), asset)
    : asset.toUpperCase() + ' (amount unavailable)';
}

/** The mirror can omit its output estimate; its ID alone never identifies local terms. */
export function orderEvidence(
  trade: Pick<SwapSummary, 'id' | 'fromAsset' | 'toAsset' | 'fromAmountAtomic' | 'depositAddress'>,
): string {
  return JSON.stringify([
    trade.id,
    trade.fromAsset,
    trade.toAsset,
    trade.fromAmountAtomic,
    trade.depositAddress,
  ]);
}

interface Row {
  id: string;
  provider: string;
  pay: string;
  receive: string;
  status: string;
  deadline?: number;
  /** Fingerprint of the immutable order terms. Omitted for unattributed legacy views. */
  evidence?: string;
  settled?: boolean;
  testId: string;
  resume: () => Promise<unknown> | void;
}

export function ActiveSwaps({
  local,
  peer,
  load,
  resume,
}: {
  local: Row[];
  peer?: ComponentChildren;
  load?: () => Promise<SwapSummary[]>;
  resume?: (row: SwapSummary) => Promise<void> | void;
}) {
  const [history, setHistory] = useState<SwapSummary[]>([]);
  const [readError, setReadError] = useState(false);
  const [actionError, setActionError] = useState(false);
  const [retry, setRetry] = useState(0);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const open = (row: Row) => {
    if (!mounted.current) return;
    setActionError(false);
    void Promise.resolve()
      .then(() => (mounted.current ? row.resume() : undefined))
      .catch(() => {
        if (mounted.current) setActionError(true);
      });
  };
  const currentLoad = useRef(load);
  currentLoad.current = load;
  useEffect(() => {
    let live = true;
    setReadError(false);
    if (currentLoad.current)
      void currentLoad.current().then(
        (rows) => {
          if (live) setHistory(rows);
        },
        () => {
          if (live) setReadError(true);
        },
      );
    return () => {
      live = false;
    };
  }, [retry]);

  const localIds = new Set(
    local.filter((row) => row.provider === 'Trocador' && row.evidence).map((row) => row.id),
  );
  const seen = new Set<string>();
  const rows = local.filter((r) => !r.settled);
  const archived = local.filter((r) => r.settled);
  for (const r of [...history].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const evidence = orderEvidence(r);
    if (
      !resume ||
      localIds.has(r.id) ||
      seen.has(evidence) ||
      ['finished', 'refunded'].includes(r.status)
    )
      continue;
    seen.add(evidence);
    rows.push({
      id: r.id,
      provider: 'Trocador',
      pay: swapAmount(r.fromAmountAtomic, r.fromAsset),
      receive: swapAmount(r.toAmountEstimateAtomic, r.toAsset),
      status: 'Recorded status: ' + r.status,
      testId: 'swap-recent-resume-' + r.fromAsset + '-' + r.toAsset,
      resume: () => resume(r),
    });
  }
  if (!rows.length && !archived.length && !peer && !readError) return null;
  return (
    <section aria-label="Active swaps" style={{ display: 'grid', gap: 8 }}>
      {(rows.length > 0 || peer || readError) && (
        <h3 style={{ margin: 0, fontSize: 15 }}>Active swaps</h3>
      )}
      {peer}
      {rows.map((row) => (
        <div
          key={row.testId + row.id}
          style={{ padding: 10, border: '1px solid var(--smirk-border)', borderRadius: 8 }}
        >
          <strong>{row.provider}</strong>
          <div>
            Pay {row.pay} · Receive {row.receive}
          </div>
          <div>{row.status}</div>
          {row.deadline && <div>Deposit deadline: {new Date(row.deadline).toLocaleString()}</div>}
          <button data-testid={row.testId} onClick={() => open(row)}>
            Resume
          </button>
        </div>
      ))}
      {archived.length > 0 && (
        <details>
          <summary>Settled swaps</summary>
          {archived.map((row) => (
            <button key={row.testId + row.id} data-testid={row.testId} onClick={() => open(row)}>
              {row.provider} · {row.pay} → {row.receive} · View details
            </button>
          ))}
        </details>
      )}
      {actionError && (
        <p role="alert">Could not open that swap. Check the selected wallet and backend.</p>
      )}
      {readError && (
        <p role="status">
          Server swap history is unavailable.{' '}
          <button onClick={() => setRetry((n) => n + 1)}>Retry</button>
        </p>
      )}
    </section>
  );
}
