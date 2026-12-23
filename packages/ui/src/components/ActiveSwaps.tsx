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
  actionLabel?: string;
  detail?: string;
  deadline?: number;
  /** Fingerprint of the immutable order terms. Omitted for unattributed legacy views. */
  evidence?: string;
  displayTerms?: boolean;
  settled?: boolean;
  archived?: boolean;
  hidden?: boolean;
  setHidden?: (hidden: boolean) => Promise<unknown>;
  testId: string;
  resume: () => Promise<unknown> | void;
  repeat?: () => Promise<unknown> | void;
  disclosure?: string;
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
  const [showHidden, setShowHidden] = useState(false);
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
  const act = (action: Row['resume']) => {
    if (!mounted.current) return;
    setActionError(false);
    void Promise.resolve()
      .then(() => (mounted.current ? action() : undefined))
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
  const rows = local.filter((r) => !r.settled && !r.archived && !r.hidden);
  const archived = local.filter((r) => !r.hidden && (r.settled || r.archived));
  const hidden = local.filter((r) => r.hidden);
  for (const r of [...history].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const evidence = orderEvidence(r);
    if (
      !resume ||
      localIds.has(r.id) ||
      seen.has(evidence)
    )
      continue;
    seen.add(evidence);
    const past = ['finished', 'refunded', 'expired'].includes(r.status);
    (past ? archived : rows).push({
      id: r.id,
      provider: 'Trocador',
      pay: swapAmount(r.fromAmountAtomic, r.fromAsset),
      receive: swapAmount(r.toAmountEstimateAtomic, r.toAsset),
      status: 'Recorded status: ' + r.status,
      testId: 'swap-recent-resume-' + r.fromAsset + '-' + r.toAsset,
      resume: () => resume(r),
    });
  }
  if (!rows.length && !archived.length && !hidden.length && !peer && !readError) return null;
  const visibilityButton = (row: Row) => {
    const change = row.setHidden;
    return change && <button data-testid={row.testId + '-visibility'} onClick={() => act(() => change(!row.hidden))}>
      {row.hidden ? 'Unhide on this wallet' : 'Hide on this wallet'}
    </button>;
  };
  const recordDetails = (row: Row) => row.detail && (
    <details>
      <summary style={{ cursor: 'pointer', paddingBlock: 8 }}>About this record</summary>
      {row.detail}
    </details>
  );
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
          {row.displayTerms !== false && <div>Pay {row.pay} · Est. receive {row.receive}</div>}
          <div>{row.status}</div>
          {row.deadline && <div>Deposit deadline: {new Date(row.deadline).toLocaleString()}</div>}
          {recordDetails(row)}
          <button style={{ font: 'inherit', minHeight: 40 }} data-testid={row.testId} onClick={() => act(row.resume)}>
            {row.actionLabel ?? 'View status'}
          </button>
          {visibilityButton(row)}
        </div>
      ))}
      {archived.length > 0 && (
        <details>
          <summary>Swap history</summary>
          {archived.map((row) => (
            <div key={row.testId + row.id} style={{paddingBlock:8,borderBottom:'1px solid var(--smirk-border)',overflowWrap:'anywhere'}}>
              <button style={{font:'inherit',minHeight:44,whiteSpace:'normal',maxWidth:'100%'}} data-testid={row.testId} onClick={() => act(row.resume)}>
                {row.provider} · {row.displayTerms !== false && <>{row.pay} → {row.receive} · </>}{row.status} · View details
              </button>
              {row.repeat && <div>
                {row.disclosure && <p>{row.disclosure}</p>}
                <button type="button" style={{minHeight:44, font:'inherit', maxWidth:'100%', whiteSpace:'normal'}}
                  data-testid={row.testId + '-repeat'} onClick={() => act(row.repeat!)}>
                  Start a new {row.provider} quote
                </button>
              </div>}
              {recordDetails(row)}
              {visibilityButton(row)}
            </div>
          ))}
        </details>
      )}
      {hidden.length > 0 && <div>
        <button data-testid="swap-hidden-toggle" aria-expanded={showHidden} onClick={() => setShowHidden(!showHidden)}>Hidden swaps ({hidden.length})</button>
        {showHidden && hidden.map(row => <div key={row.testId + row.id}>
          <button data-testid={row.testId} onClick={() => act(row.resume)}>{row.provider} · {row.displayTerms !== false && <>{row.pay} → {row.receive} · </>}{row.status} · View details</button>
          {recordDetails(row)}
          {visibilityButton(row)}
        </div>)}
      </div>}
      {actionError && (
        <p role="alert">Could not update the swap view. Check the selected wallet and backend.</p>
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
