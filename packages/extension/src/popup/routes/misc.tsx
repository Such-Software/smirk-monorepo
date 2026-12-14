import { useEffect, useRef, useState } from 'preact/hooks';
import { mustGetAsset } from '@smirk/assets';
import { observeScanProgress, scanProgressStatus, type ScanEntry, type ScanObservations } from './scan-progress-observation';

/** Circular ↻ button next to the pop-out icon in the AppShell header. */
export function RefreshIconButton({ onClick, busy }: { onClick: () => void; busy: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={busy}
      aria-label="Refresh balances"
      title="Refresh balances"
      style={{
        background: 'transparent',
        border: 'none',
        color: 'inherit',
        cursor: busy ? 'wait' : 'pointer',
        fontSize: 14,
        padding: '4px 8px',
        opacity: busy ? 0.4 : 0.75,
        // Slow rotation while a refresh is in flight.
        animation: busy ? 'smirk-spin 1s linear infinite' : 'none',
      }}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"
        stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M20 4v6h-6M20 10a8.3 8.3 0 1 0 0 5" />
      </svg>
    </button>
  );
}

/**
 * Banner shown above the asset list when LWS is still catching up on
 * one or more assets. Without this, a user whose wallet is mid-rescan
 * sees "0 XMR" and can't tell whether it's a bug, a derivation issue,
 * or a scan in progress.
 */
export function ScanProgressBanner({
  entries,
  scope,
}: {
  entries: ScanEntry[];
  scope: string;
}) {
  // Elapsed observation time uses the monotonic clock, independent of balance polling.
  const [, setNowTick] = useState(0);
  useEffect(() => {
    const h = setInterval(() => setNowTick((n) => n + 1), 1000);
    return () => clearInterval(h);
  }, []);

  const observed = useRef<ScanObservations | null>(null);
  const now = performance.now();
  observed.current = observeScanProgress(observed.current, scope, entries, now);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '8px 10px',
        background: 'rgba(139, 92, 246, 0.08)',
        border: '1px solid rgba(139, 92, 246, 0.25)',
        borderRadius: 8,
        fontSize: 11,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
        <span style={{ opacity: 0.8, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {entries.length === 1
            ? `Waiting for ${mustGetAsset(entries[0]!.assetId).ticker} scan completion`
            : `Waiting for ${entries.length} chains to finish scanning`}
        </span>
      </div>
      {entries.map((e) => {
        const ticker = mustGetAsset(e.assetId).ticker;
        const pct = e.grin ? Math.min(99, Math.round(e.fraction * 100)) : Math.round(e.fraction * 100);
        const progress = scanProgressStatus(e, observed.current!.chains[e.assetId]!, now);
        if (e.grin && e.grin.phase !== 'scanning') {
          const birth = e.grin.birthHeight.toLocaleString();
          const message = e.stale
            ? 'Grin scan progress unavailable'
            : e.grin.phase === 'waiting-for-birth'
              ? `Grin scan queued from block ${birth}`
              : 'Finishing Grin scan…';
          return <div key={e.assetId} style={{ opacity: 0.8 }}>{message}</div>;
        }
        return (
          <div key={e.assetId}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ width: 32, fontFamily: 'monospace', opacity: 0.65 }}>{ticker}</span>
              <div
                style={{
                  flex: 1,
                  height: 4,
                  background: 'rgba(255,255,255,0.08)',
                  borderRadius: 2,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    height: '100%',
                    width: `${pct}%`,
                    background: '#8b5cf6',
                    transition: 'width 400ms ease',
                  }}
                />
              </div>
              <span style={{ fontFamily: 'monospace', opacity: 0.55, fontSize: 10 }}>
                {pct}% · {e.scannedHeight.toLocaleString()} / {e.blockchainHeight.toLocaleString()}
              </span>
            </div>
            <div style={{ opacity: 0.65, marginTop: 3 }}>
              {progress.remainingBlocks.toLocaleString()} {progress.remainingBlocks === 1 ? 'block' : 'blocks'} remaining{e.stale ? ' at last observation' : ''} ·{' '}
              {progress.status === 'unavailable'
                ? 'Last-known heights; current scan progress unavailable'
                : progress.status === 'waiting'
                  ? `Waiting for scan progress; no advance observed in ${progress.seconds}s`
                  : `Last observed scan advance ${progress.seconds}s ago; waiting for the next update`}
            </div>
          </div>
        );
      })}
    </div>
  );
}
