/**
 * AssetDetailScreen: per-asset drill-down landed from the Home asset row.
 *
 * Composition: BalanceCard (header) + inline-SVG sparkline strip +
 * action row + history list. Chain-shape-aware on the history rows
 * (UTXO / CryptoNote / Mimblewimble each have different field sets the
 * backend returns) but otherwise the same screen across all assets.
 *
 * Data is loaded by the shell; this component is presentational +
 * stateful only for the per-row tap (which delegates an explorer URL
 * back to the shell to open). No backend access.
 */

import { useEffect, useMemo, useState } from 'preact/hooks';
import { mustGetAsset } from '@smirk/assets';
import { formatAmount, formatAmountWithAsset } from '../format';
import { AssetIcon } from './AssetIcon';
import { CopyableNpub } from './CopyableNpub';
import { TxDetailSheet, buildTxDetail } from './TxDetailSheet';
import { tipFundingPresentation } from './TipDetailSheet';

/**
 * Single transaction row, agnostic of chain. The shell normalizes
 * per-chain backend shapes into this discriminated union before
 * passing it in. Direction + amount + timestamp are required; the
 * rest is rendered as a subline when present.
 */
/**
 * What the wallet itself recorded at send time, merged onto a chain row by
 * txid. The transaction key is deliberately NOT here: a history row is display
 * state, and the key is fetched only when the user asks to see it.
 */
export interface SentRecordSummary {
  /** Address the user paid, exactly as entered. */
  destination: string;
  /** Network fee, when recorded. */
  feeAtomic?: bigint;
  /** ISO time the payment was signed. */
  recordedAt: string;
  /** A verified tx key is on file (XMR/WOW, non-subaddress sends). */
  hasTxKey: boolean;
  /**
   * Known only from the in-flight entry this wallet keeps while a payment is
   * unconfirmed, not from its send record, so whether a transaction key exists
   * was never looked up. Absent for a send-record summary.
   */
  fromInFlight?: true;
}

/**
 * What an outgoing payment was for, beyond a plain send: drives a row's copy
 * and tap routing. Mirrors `@smirk/core`'s `PendingOutgoingContext`.
 */
export type OutgoingContext =
  | { kind: 'send' }
  | { kind: 'tip-fund'; tipId: string }
  | { kind: 'swap-deposit'; tradeId: string; toAsset: string; provider: string; memo?: string; amountAtomic?: string; depositBeforeMs?: number };

export type AssetDetailTxRow =
  | {
      kind: 'utxo';
      direction: 'in' | 'out';
      /**
       * Absent when the backend's history rows carry no amounts. Electrum's
       * native `get_history` returns only txid/height/fee, so a backend that
       * passes it straight through cannot say what a transaction moved. Better
       * to render the transaction without a figure than to invent a confident
       * `0`, which is what it used to show for every BTC and LTC row.
       */
      amountAtomic?: bigint;
      txid: string;
      heightOrPending: number | 'pending';
      timestamp?: string;
      feeAtomic?: bigint;
      /** What this wallet recorded when it made the payment, if it did. */
      sent?: SentRecordSummary;
      /** Carried over from the in-flight entry of the same transaction. */
      context?: OutgoingContext;
    }
  | {
      kind: 'cryptonote';
      direction: 'in' | 'out';
      amountAtomic: bigint;
      txid: string;
      heightOrPending: number | 'pending';
      timestamp: string;
      /** What this wallet recorded when it made the payment, if it did. */
      sent?: SentRecordSummary;
      /** Carried over from the in-flight entry of the same transaction. */
      context?: OutgoingContext;
    }
  | {
      kind: 'grin';
      direction: 'in' | 'out';
      amountAtomic: bigint;
      feeAtomic: bigint;
      kernelExcess: string | null;
      chainStatus?: string;
      slateId: string;
      status:
        | 'pending'
        | 'signed'
        | 'finalized'
        | 'confirmed'
        | 'cancelled';
      counterpartyUsername?: string;
      timestamp: string;
    }
  | {
      kind: 'tip-sent';
      tipId: string;
      amountAtomic: bigint;
      ticker: string;
      /** Recipient display string: "@bob (telegram)", "public link",
       *  etc. Shell builds this from platform + username + is_public. */
      counterparty: string;
      platform?: string;
      timestamp: string;
      /** Server-side tip status. Drives the action affordance:
       *   draft → cancel server-side
       *   cancelled with local backup → recover any funds
       *   pending / pending_confirmation / claiming → "↩ Clawback"
       *   claimed / clawed_back → info-only badge
       */
      status: string;
      /** Funding confirmation progress, for the "Confirming N/M" sub-line. */
      fundingConfirmations?: number;
      confirmationsRequired?: number;
      /** Explicit backend readiness, absent for unknown or local-only rows. */
      isClaimable?: boolean;
      /** True iff a local IndexedDB tip-key backup exists for this
       *  tip, tagged with 🔐 so the user knows the recovery surface
       *  works even if the backend has lost the row. */
      hasLocalBackup?: boolean;
      /** ISO time the recipient claimed it, when they have. */
      claimedAt?: string;
      /** ISO time the funds came back to the sender (clawback), when they did. */
      clawedBackAt?: string;
      /** Public link tip (anyone holding the URL can claim). */
      isPublic?: boolean;
    }
  | {
      kind: 'tip-received';
      tipId: string;
      amountAtomic: bigint;
      ticker: string;
      counterparty: string;
      platform?: string;
      timestamp: string;
      /** Server-side tip status. Drives the row's affordance:
       *   pending / pending_confirmation → progress strip (X/Y confs)
       *   pending + verified claimable   → primary "Claim" button
       *   claiming + known funding       → explicit retry action
       *   claimed                        → quiet info-only row
       *   clawed_back                    → quiet recovery submission row
       */
      status?: string;
      /** Funding confirmation progress, for the "X/Y confs" sub-line
       *  on pending tips. */
      fundingConfirmations?: number;
      confirmationsRequired?: number;
      /** Explicit backend readiness, absent for unknown or local-only rows. */
      isClaimable?: boolean;
      /** ISO time this wallet claimed it, when it has. */
      claimedAt?: string;
      /** ISO time the sender took it back before it was claimed. */
      clawedBackAt?: string;
      /** Public link tip. */
      isPublic?: boolean;
    }
  | {
      /**
       * In-flight outgoing tx that hasn't yet shown up in the regular
       * history feed (mempool or scan-lag). Driven by the
       * `pendingOutgoing` session-state entries, the same source
       * that drives the `↑ X sending` Home subline. Renders at the
       * top of Activity with a "pending" pill and context-specific
       * copy (vanilla send vs swap-deposit vs tip-fund).
       */
      kind: 'pending-outgoing';
      txid: string;
      amountAtomic: bigint;
      feeAtomic: bigint;
      recipient: string;
      submittedAt: string;
      /** Optional context: drives the row's copy and tap-routing. */
      context?: OutgoingContext;
    };

export interface SparklinePoint {
  prices: number[];
  min: number;
  max: number;
  changePct: number;
}

export interface AssetDetailScreenProps {
  assetId: string;
  /** Confirmed (spendable) balance in atomic units. */
  balanceAtomic: bigint;
  /** Mempool / 0-conf incoming. Optional. */
  pendingAtomic?: bigint;
  /** On-chain but pre-maturity. Optional. */
  lockedAtomic?: bigint;
  /** USD fiat value as a pre-formatted string ("$12.34"). */
  unavailableLabel?: string;
  fiatDisplay?: string;
  /** 2-week downsampled price series from /api/v1/prices/sparkline/:asset. */
  sparkline?: SparklinePoint;
  /** History rows newest-first. Shell merges per-chain history + tips. */
  history: AssetDetailTxRow[];
  /** Hide-balance toggle (matches the unified-balance setting). */
  hidden?: boolean;
  /** True while either history or sparkline is in-flight. */
  loading?: boolean;
  /**
   * Set when the chain's history could not be read, with the cause. Activity
   * then says so instead of "No activity yet": an empty list on a wallet that
   * holds funds reads as a wallet where nothing ever happened. Rows that came
   * from elsewhere (tips, in-flight sends) still render beneath it.
   */
  historyError?: string;
  /** Read the chain's history again. Offered beside `historyError`. */
  onRetryHistory?: () => void;
  /** Open the chain-appropriate explorer (or, for a swap deposit, the swap
   *  status). Offered from the detail sheet, no longer on the row tap. */
  onOpenExplorer?: (row: AssetDetailTxRow) => void;
  /** Open the swap a deposit row belongs to. Without it, the sheet's swap
   *  action falls back to `onOpenExplorer`, which then has to route by row. A
   *  mined deposit offers both actions, so a shell that wants both separate
   *  passes this. */
  onOpenSwap?: (row: AssetDetailTxRow) => void;
  onOpenGrinSend?: (slateId: string, amount: bigint, signal: AbortSignal) => Promise<void>;
  /** Whether the shell has an explorer URL for this row. */
  hasExplorer?: (row: AssetDetailTxRow) => boolean;
  /** Fetch the transaction key for one of this wallet's sends, or null. */
  onRevealTxKey?: (row: AssetDetailTxRow) => Promise<string | null>;
  /** Current chain height, when known: turns block heights into confirmations. */
  tipHeight?: number;
  /** Clawback an unclaimed sent tip: recovers funds to the sender.
   *  Surfaced as the per-row "↩ Clawback" button on tip-sent rows
   *  in pending / pending_confirmation / claiming status. */
  onTipClawback?: (tipId: string) => Promise<{ ok: boolean; error?: string }>;
  /** Claim a received tip: sweeps the tip address into the user's
   *  wallet. Surfaced as the primary "Claim" button on tip-received
   *  rows with verified claimability, or a funded claim already in progress. */
  onTipClaim?: (tipId: string) => Promise<{ ok: boolean; error?: string; confirming?: boolean }>;
  /** Cancel the server-side draft and preserve its recovery key. */
  onTipDiscard?: (tipId: string) => Promise<{ ok: boolean; error?: string }>;
  /** Refresh history after cancellation or a successful claim or recovery. */
  onTipActionDone?: () => void;
  /** Send action: usually navigates to the send wizard pre-filled. */
  onSend?: () => void;
  /** Receive action: navigates to the receive screen. */
  onReceive?: () => void;
  /** Tip action: opens TipMaker pre-filled with this asset. */
  onTip?: () => void;
  /** Header back button. */
  onBack: () => void;
  /** Icon resolver shared with the rest of the shell. */
  resolveIcon?: (iconKey: string) => string | undefined;
}

export function AssetDetailScreen({
  assetId,
  balanceAtomic,
  pendingAtomic,
  lockedAtomic,
  unavailableLabel,
  fiatDisplay,
  sparkline,
  history,
  hidden,
  loading,
  historyError,
  onRetryHistory,
  onOpenExplorer,
  onOpenSwap,
  onOpenGrinSend,
  hasExplorer,
  onRevealTxKey,
  tipHeight,
  onTipClawback,
  onTipDiscard,
  onTipClaim,
  onTipActionDone,
  onSend,
  onReceive,
  onTip,
  onBack,
  resolveIcon,
}: AssetDetailScreenProps) {
  const asset = mustGetAsset(assetId);
  const [selection, setSelection] = useState<{ asset: string; id: string } | null>(null);
  const selected = !hidden && selection?.asset === assetId
    ? history.find((row) => activityRowId(row) === selection.id) ?? null
    : null;
  useEffect(() => {
    if (selection && !selected) setSelection(null);
  }, [selection, selected]);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        // Belt-and-suspenders against any child overflowing the popup
        // width (default box-sizing on user-agent button/div is
        // content-box, so a `width: 100%` + padding child can extend
        // beyond the popup and trigger a horizontal scrollbar at the
        // shell level).
        maxWidth: '100%',
        overflowX: 'hidden',
      }}
    >
      {/* Header: back + asset name */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <button
          data-testid="asset-detail-back"
          onClick={onBack}
          style={{
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            color: 'inherit',
            fontFamily: 'inherit',
            fontSize: 13,
            padding: '4px 6px',
          }}
        >
          ◀ Back
        </button>
        <div style={{ flex: 1 }} />
        <AssetIcon
          assetId={asset.id}
          size={20}
          {...(resolveIcon ? { resolveIcon } : {})}
        />
        <strong style={{ fontSize: 13 }}>{asset.displayName}</strong>
      </div>

      {/* Dedicated balance header. We DON'T reuse BalanceCard here
          because that variant runs a 3-column row (icon + name + amount)
          where the asset name competes with the amount on narrow popups
          + pixel-font themes: long balances like XMR 8-decimal values
          got clipped with an ellipsis. On the asset-detail screen the
          asset name is already in the page header above, so the balance
          block can use the FULL width for the number + fiat. */}
      <AssetDetailBalance
        assetId={assetId}
        balanceAtomic={balanceAtomic}
        {...(unavailableLabel ? { unavailableLabel } : {})}
        {...(pendingAtomic !== undefined ? { pendingAtomic } : {})}
        {...(lockedAtomic !== undefined ? { lockedAtomic } : {})}
        {...(fiatDisplay ? { fiatDisplay } : {})}
        {...(hidden ? { hidden } : {})}
      />

      {/* Sparkline strip: inline SVG, no chart-lib dep. */}
      {sparkline && sparkline.prices.length > 1 && (
        <Sparkline data={sparkline} />
      )}

      {/* Action row */}
      <div style={{ display: 'flex', gap: 6 }}>
        {onSend && (
          <ActionPill onClick={onSend} icon="↗" label="Send" />
        )}
        {onReceive && (
          <ActionPill onClick={onReceive} icon="↙" label="Receive" />
        )}
        {onTip && (
          <ActionPill
            onClick={onTip}
            icon="🎁"
            label="Tip"
            testid="asset-detail-tip"
          />
        )}
      </div>

      {/* History */}
      <div>
        <div
          style={{
            fontSize: 10,
            color: 'var(--smirk-fg-muted)',
            textTransform: 'uppercase',
            letterSpacing: '0.06em',
            marginBottom: 6,
          }}
        >
          Activity
        </div>
        {!loading && historyError !== undefined && (
          <div
            data-testid="asset-detail-history-error"
            role="alert"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              fontSize: 11,
              padding: '10px 8px',
              marginBottom: 6,
              textAlign: 'center',
              color: 'var(--smirk-negative, #ff6b6b)',
              border: '1px solid var(--smirk-negative, #ff6b6b)',
              borderRadius: 'var(--smirk-radius, 8px)',
            }}
          >
            <span>
              Couldn't load your {asset.displayName} transactions, so this list
              may be incomplete.
            </span>
            <span
              data-testid="asset-detail-history-error-reason"
              style={{ color: 'var(--smirk-fg-muted)', wordBreak: 'break-word' }}
            >
              {historyError}
            </span>
            {onRetryHistory && (
              <button
                type="button"
                data-testid="asset-detail-history-retry"
                onClick={onRetryHistory}
                style={{
                  alignSelf: 'center',
                  minHeight: 44,
                  padding: '4px 10px',
                  fontSize: 14,
                  background: 'transparent',
                  color: 'inherit',
                  border: '1px solid var(--smirk-border)',
                  borderRadius: 'var(--smirk-radius, 8px)',
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                }}
              >
                Try again
              </button>
            )}
          </div>
        )}
        {loading && history.length === 0 ? (
          <div
            style={{
              fontSize: 11,
              color: 'var(--smirk-fg-muted)',
              padding: '12px 4px',
              textAlign: 'center',
            }}
          >
            Loading…
          </div>
        ) : history.length === 0 && historyError !== undefined ? null : history.length === 0 ? (
          <div
            data-testid="asset-detail-history-empty"
            style={{
              fontSize: 11,
              color: 'var(--smirk-fg-muted)',
              padding: '12px 4px',
              textAlign: 'center',
              background: 'var(--smirk-bg-sunken)',
              borderRadius: 'var(--smirk-radius, 8px)',
            }}
          >
            No activity yet. Sends, receives, and tips will appear here.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {history.map((row) => (
              <TxRow
                key={activityRowId(row)}
                row={row}
                tipHeight={tipHeight}
                assetId={assetId}
                {...(hidden ? { hidden } : {})}
                {...(!hidden ? { onClick: () => setSelection({ asset: assetId, id: activityRowId(row) }) } : {})}
                {...(onTipClawback ? { onTipClawback } : {})}
                {...(onTipDiscard ? { onTipDiscard } : {})}
                {...(onTipClaim ? { onTipClaim } : {})}
                {...(onTipActionDone ? { onTipActionDone } : {})}
              />
            ))}
          </div>
        )}
      </div>
      {selected && (
        <TxDetailSheet
          key={activityRowId(selected)}
          model={buildTxDetail(selected, assetId, {
            explorerAvailable: hasExplorer ? hasExplorer(selected) : !!onOpenExplorer,
            ...(tipHeight !== undefined ? { tipHeight } : {}),
          })}
          onClose={() => setSelection(null)}
          {...(onOpenExplorer ? { onOpenExplorer: () => onOpenExplorer(selected) } : {})}
          {...(onOpenSwap
            ? { onOpenSwap: () => onOpenSwap(selected) }
            : onOpenExplorer
              ? { onOpenSwap: () => onOpenExplorer(selected) }
              : {})}
          {...(onOpenGrinSend && selected.kind === 'grin' && selected.direction === 'out'
            && selected.status === 'pending' && !selected.kernelExcess
            ? { onOpenGrinSend: (signal: AbortSignal) => onOpenGrinSend(selected.slateId, selected.amountAtomic, signal) } : {})}
          {...(onRevealTxKey ? { onRevealTxKey: () => onRevealTxKey(selected) } : {})}
        />
      )}
    </div>
  );
}

/** Pending sends and their chain row share an identity as confirmation advances. */
function activityRowId(row: AssetDetailTxRow): string {
  if (row.kind === 'tip-sent' || row.kind === 'tip-received') return `${row.kind}:${row.tipId}`;
  if (row.kind === 'grin') return `grin:${row.slateId}`;
  return `tx:${row.txid.toLowerCase()}`;
}

// ============================================================================
// Sparkline: inline SVG, no axes, subtle min/max + change-pct.
// ============================================================================

function Sparkline({ data }: { data: SparklinePoint }) {
  const W = 280;
  const H = 56;
  const pad = 4;

  const path = useMemo(() => {
    const { prices, min, max } = data;
    if (prices.length < 2) return '';
    const range = max - min || 1;
    const xStep = (W - pad * 2) / (prices.length - 1);
    const yFor = (p: number) =>
      H - pad - ((p - min) / range) * (H - pad * 2);
    return prices
      .map((p, i) => {
        const x = pad + i * xStep;
        const y = yFor(p);
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [data]);

  const changeColor =
    data.changePct >= 0 ? 'var(--smirk-positive)' : 'var(--smirk-negative)';
  const changeSign = data.changePct >= 0 ? '+' : '';
  // Last sample = current spot. Without this the "-1.88%" reads as
  // a percentage with no anchor: user had no idea what currency or
  // base price the change was against. Format with sensible
  // significant figures for both micro-cap (sub-cent) and majors.
  const currentPrice = data.prices[data.prices.length - 1] ?? 0;
  const priceLabel = formatPrice(currentPrice);

  return (
    <div
      style={{
        background: 'var(--smirk-bg-sunken)',
        borderRadius: 'var(--smirk-radius, 8px)',
        padding: '6px 8px',
        position: 'relative',
        boxSizing: 'border-box',
        maxWidth: '100%',
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: 6,
          left: 8,
          fontSize: 9,
          color: 'var(--smirk-fg-muted)',
          textTransform: 'uppercase',
          letterSpacing: '0.06em',
        }}
      >
        2W
      </div>
      {/* Current spot + 2w change. Stacked so they both fit on
          narrow popups; price is the anchor, % is the comparative. */}
      <div
        style={{
          position: 'absolute',
          top: 4,
          right: 8,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-end',
          gap: 1,
          fontFamily: 'var(--smirk-font-family-mono)',
        }}
      >
        <span
          style={{
            fontSize: 11,
            fontWeight: 600,
            color: 'var(--smirk-fg)',
          }}
        >
          {priceLabel}
        </span>
        <span
          style={{
            fontSize: 10,
            fontWeight: 600,
            color: changeColor,
          }}
        >
          {changeSign}
          {data.changePct.toFixed(2)}%
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        style={{
          width: '100%',
          height: H,
          // 28px clears the stacked price + change-pct labels in
          // the absolute-positioned top-right block.
          marginTop: 28,
          display: 'block',
        }}
      >
        <path
          d={path}
          stroke={changeColor}
          strokeWidth={1.5}
          fill="none"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}

// ============================================================================
// Asset-detail balance: wide, full-width balance line + fiat subline.
// Replaces the 3-col BalanceCard for this screen because the asset name
// is already in the page header, so the balance gets all the horizontal
// space + can't be clipped by pixel-theme font widths.
// ============================================================================

function AssetDetailBalance({
  assetId,
  balanceAtomic,
  pendingAtomic,
  lockedAtomic,
  unavailableLabel,
  fiatDisplay,
  hidden,
}: {
  assetId: string;
  balanceAtomic: bigint;
  pendingAtomic?: bigint;
  lockedAtomic?: bigint;
  unavailableLabel?: string;
  fiatDisplay?: string;
  hidden?: boolean;
}) {
  const asset = mustGetAsset(assetId);
  // Format with the asset's default max-decimals so we never clip
  // significant digits, but trim trailing zeros so common balances
  // ("0.1 XMR") read cleanly instead of "0.10000000".
  const formatted = hidden
    ? '••••'
    : unavailableLabel && unavailableLabel !== 'Last known' ? unavailableLabel
    : formatAmountWithAsset(balanceAtomic, asset, 8, { trimZeros: true });
  const extras: Array<{ label: string; value: bigint; color?: string }> = [];
  if (pendingAtomic && pendingAtomic > 0n) {
    extras.push({
      label: 'Pending',
      value: pendingAtomic,
      color: 'var(--smirk-warning, #d8a14d)',
    });
  }
  if (lockedAtomic && lockedAtomic > 0n) {
    extras.push({
      label: 'Locked',
      value: lockedAtomic,
      color: 'var(--smirk-fg-muted)',
    });
  }
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        padding: '8px 4px',
        boxSizing: 'border-box',
      }}
    >
      {/* Primary balance: full row, mono, auto-shrinks via the
          containing column. word-break:break-all is a last-resort
          for pathological retro themes where one character is wider
          than the whole popup; for normal renders the number fits. */}
      <div
        data-testid="asset-detail-balance"
        style={{
          fontSize: 18,
          fontWeight: 600,
          fontFamily: 'var(--smirk-font-family-mono, monospace)',
          wordBreak: 'break-all',
          lineHeight: 1.2,
        }}
      >
        {formatted}{' '}
        <span
          style={{
            fontSize: 13,
            color: 'var(--smirk-fg-muted)',
            fontWeight: 500,
          }}
        >
          {asset.ticker}
        </span>
      </div>
      {unavailableLabel === 'Last known' && !hidden && <span>Last known balance</span>}
      {fiatDisplay && !hidden && (
        <div
          style={{
            fontSize: 13,
            color: 'var(--smirk-fg-muted)',
            fontFamily: 'var(--smirk-font-family-mono, monospace)',
          }}
        >
          {fiatDisplay}
        </div>
      )}
      {extras.length > 0 && !unavailableLabel && !hidden && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            marginTop: 4,
          }}
        >
          {extras.map((e) => (
            <span
              key={e.label}
              style={{
                fontSize: 11,
                color: e.color ?? 'var(--smirk-fg-muted)',
                fontFamily: 'var(--smirk-font-family-mono, monospace)',
              }}
            >
              {e.label}: {formatAmountWithAsset(e.value, asset, 8, { trimZeros: true })}{' '}
              {asset.ticker}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Action pill: compact send/receive/tip button row.
// ============================================================================

function ActionPill({
  onClick,
  icon,
  label,
  testid,
}: {
  onClick: () => void;
  icon: string;
  label: string;
  testid?: string;
}) {
  return (
    <button
      onClick={onClick}
      {...(testid ? { 'data-testid': testid } : {})}
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 2,
        padding: '8px 4px',
        fontSize: 11,
        background: 'var(--smirk-bg-elevated)',
        border: '1px solid var(--smirk-border-strong, var(--smirk-border))',
        borderRadius: 'var(--smirk-radius, 8px)',
        color: 'inherit',
        cursor: 'pointer',
        fontFamily: 'inherit',
      }}
    >
      <span style={{ fontSize: 14 }}>{icon}</span>
      <span>{label}</span>
    </button>
  );
}

// ============================================================================
// TxRow: discriminated by row kind. Common chrome: amount + arrow + meta.
// ============================================================================

function historyStatus(height: number | 'pending', tip: number | undefined) {
  if (height === 'pending') return 'pending';
  if (tip === undefined || !Number.isSafeInteger(tip) || tip < height || !Number.isSafeInteger(height) || height < 1)
    return '#' + height;
  const count = tip - height + 1;
  return count + (count === 1 ? ' confirmation' : ' confirmations');
}

function TxRow({
  row,
  tipHeight,
  assetId,
  hidden,
  onClick,
  onTipClawback,
  onTipDiscard,
  onTipClaim,
  onTipActionDone,
}: {
  row: AssetDetailTxRow;
  tipHeight: number | undefined;
  assetId: string;
  hidden?: boolean;
  onClick?: () => void;
  onTipClawback?: (tipId: string) => Promise<{ ok: boolean; error?: string }>;
  onTipDiscard?: (tipId: string) => Promise<{ ok: boolean; error?: string }>;
  onTipClaim?: (tipId: string) => Promise<{ ok: boolean; error?: string; confirming?: boolean }>;
  onTipActionDone?: () => void;
}) {
  const asset = mustGetAsset(assetId);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const tipFunding = row.kind === 'tip-sent' || row.kind === 'tip-received'
    ? tipFundingPresentation({
        status: row.status ?? 'unknown',
        fundingConfirmations: row.fundingConfirmations ?? Number.NaN,
        confirmationsRequired: row.confirmationsRequired ?? Number.NaN,
        ...(row.isClaimable !== undefined ? { isClaimable: row.isClaimable } : {}),
      })
    : undefined;

  // Derive incoming + per-kind subline via a single switch so TS can
  // narrow `row.kind` cleanly. An IIFE with early returns trips TS's
  // control-flow narrowing through closure boundaries.
  let incoming: boolean;
  let meta: string;
  // The on-chain identifier for this row, in full. `meta` renders a truncated
  // form for width, but a transaction id is the one thing a user needs to hand
  // to someone else (an explorer, a merchant, support), and a truncated string
  // in plain text can be neither read nor copied.
  let copyableId: string | null = null;
  let copyableLabel = 'transaction ID';
  let isTip = false;
  switch (row.kind) {
    case 'utxo': {
      incoming = row.direction === 'in';
      const status = historyStatus(row.heightOrPending, tipHeight);
      // The fee was already being carried on the row and then thrown away. It
      // is the difference between "you sent 0.01" and "0.01 left your wallet",
      // so show it where we have it.
      const fee =
        !hidden && row.feeAtomic !== undefined
          ? ` · fee ${formatAmount(row.feeAtomic, assetId, 8)}`
          : '';
      meta = `${status} · ${fee ? fee.replace(/^ · /, '') : ''}`.replace(/ · $/, '');
      const purpose = contextLabel(row.context);
      if (purpose) meta += ` · ${purpose}`;
      copyableId = row.txid;
      break;
    }
    case 'cryptonote': {
      incoming = row.direction === 'in';
      const status = historyStatus(row.heightOrPending, tipHeight);
      const purpose = contextLabel(row.context);
      meta = purpose ? `${status} · ${purpose}` : status;
      copyableId = row.txid;
      break;
    }
    case 'grin': {
      incoming = row.direction === 'in';
      // Grin has no txid. The kernel excess is what an explorer indexes on, so
      // it is the identifier a user needs to hand to anyone else; before it is
      // on chain, the slate id is what identifies the exchange.
      meta = row.chainStatus ?? (row.status + (row.kernelExcess ? '' : ' · slate'));
      copyableId = row.kernelExcess ?? row.slateId;
      copyableLabel = row.kernelExcess ? 'kernel ID' : 'slate ID';
      break;
    }
    case 'tip-sent': {
      incoming = false;
      isTip = true;
      const platform = row.platform ? `${row.platform} ` : '';
      const recipientLabel = `${platform}to ${row.counterparty}`;
      meta = `${tipStatusLabel(row.status, tipFunding)} · ${recipientLabel}`;
      break;
    }
    case 'tip-received': {
      incoming = true;
      isTip = true;
      const platform = row.platform ? `${row.platform} ` : '';
      const sender = `${platform}from ${row.counterparty}`;
      // Status prefix gives the user a quick "is this real money I
      // can spend yet" read without having to know the chain's
      // confirmation policy.
      meta = row.status
        ? `${tipStatusLabel(row.status, tipFunding)} · ${sender}`
        : sender;
      break;
    }
    case 'pending-outgoing': {
      incoming = false;
      // Context-aware copy: a vanilla send shows the recipient; a
      // swap-deposit shows the swap destination + trade id; a
      // tip-fund shows the tip id. Tap-routing for the contextful
      // variants is wired upstream via `onClick`.
      const purpose = contextLabel(row.context);
      if (purpose) {
        meta = `pending · ${purpose}`;
      } else {
        // The recipient address is the other half of "did this reach them?",
        // and a truncated one cannot be checked against anything.
        meta = 'pending · to';
        copyableId = row.recipient;
        copyableLabel = 'recipient address';
      }
      break;
    }
  }

  const amount =
    hidden
      ? '••••'
      : row.amountAtomic === undefined
        ? null
        : formatAmount(row.amountAtomic, assetId, 8);

  const arrowColor = incoming
    ? 'var(--smirk-positive)'
    : 'var(--smirk-fg-muted)';
  const arrow = incoming ? '↙' : '↗';

  // New claims require explicit backend receipt verification. A previously
  // started claim keeps its existing idempotent recovery action, labelled retry.
  const retryingClaim = row.kind === 'tip-received' && row.status === 'claiming' && tipFunding?.thresholdReached === true;
  const tipReadyToClaim = row.kind === 'tip-received' && (tipFunding?.readyToClaim === true || retryingClaim);

  // Inline actions use a non-button row container to avoid nested buttons.
  const canRecoverCanceledTip = row.kind === 'tip-sent' && row.status === 'cancelled' && !!row.hasLocalBackup;
  const showTipClawback = row.kind === 'tip-sent' && onTipClawback !== undefined &&
    (row.status === 'pending' || row.status === 'pending_confirmation' ||
      row.status === 'claiming' || row.status === 'funding_mismatch' || canRecoverCanceledTip);
  const showTipDiscard = row.kind === 'tip-sent' && row.status === 'draft' && onTipDiscard !== undefined;
  const showTipReceivedActions = tipReadyToClaim && onTipClaim !== undefined;
  const showTipActions = showTipClawback || showTipDiscard || showTipReceivedActions;

  const Container = !showTipActions && onClick ? 'button' : 'div';

  const handleClawback = async () => {
    if (row.kind !== 'tip-sent' || !onTipClawback) return;
    setBusy(true);
    setMsg('Clawing back…');
    const r = await onTipClawback(row.tipId);
    setBusy(false);
    setMsg(r.ok ? 'Recovery submitted. Check your wallet for confirmation.' : `Error: ${r.error ?? 'unknown'}`);
    if (r.ok && onTipActionDone) onTipActionDone();
  };
  const handleDiscard = async () => {
    if (row.kind !== 'tip-sent' || !onTipDiscard) return;
    setBusy(true);
    setMsg('Canceling draft…');
    const r = await onTipDiscard(row.tipId);
    setBusy(false);
    setMsg(r.ok ? 'Draft canceled. Any tip funds need a separate recovery.' : `Error: ${r.error ?? 'unknown'}`);
    onTipActionDone?.();
  };
  const handleClaim = async () => {
    if (row.kind !== 'tip-received' || !onTipClaim) return;
    setBusy(true);
    setMsg('Claiming…');
    const r = await onTipClaim(row.tipId);
    setBusy(false);
    // Successful submission is not proof that the chain or backend completed the claim.
    setMsg(r.ok ? (r.confirming ? 'Claim sent, confirming' : 'Claim sent') : `Error: ${r.error ?? 'unknown'}`);
    if (r.ok && onTipActionDone) onTipActionDone();
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        boxSizing: 'border-box',
      }}
    >
      <Container
        {...(Container === 'button' ? { onClick } : {})}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 10px',
          background: 'var(--smirk-bg-sunken)',
          border: '1px solid var(--smirk-border)',
          borderRadius: 'var(--smirk-radius, 8px)',
          color: 'inherit',
          cursor: Container === 'button' ? 'pointer' : 'default',
          fontFamily: 'inherit',
          textAlign: 'left',
          width: '100%',
          // content-box default would push padding + border BEYOND the
          // parent's 100%: triggers a horizontal scrollbar at the
          // popup shell level. border-box makes the row fit exactly.
          boxSizing: 'border-box',
        }}
      >
        {/* Unified leading icon block: every row gets a direction
            arrow (↙ in / ↗ out); tips additionally get a 🎁 badge
            so they thread through the asset history visually while
            still standing out. Earlier the giftbox REPLACED the
            arrow on tips, hiding the direction signal; split them
            so users see both at a glance. */}
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            color: arrowColor,
            lineHeight: 1,
            flexShrink: 0,
          }}
        >
          <span style={{ fontSize: 16 }}>{amount === null ? '·' : arrow}</span>
          {isTip && (
            <span
              aria-label="tip"
              title="Social tip"
              style={{ fontSize: 12 }}
            >
              🎁
            </span>
          )}
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontSize: 12,
              fontFamily: 'var(--smirk-font-family-mono)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {amount === null ? (
              <span
                title="This backend's history does not report per-transaction amounts."
                style={{ color: 'var(--smirk-fg-muted)' }}
              >
                amount not reported
              </span>
            ) : (
              <>
                {incoming ? '+' : '−'} {amount} {asset.ticker}
              </>
            )}
            {row.kind === 'tip-sent' && row.hasLocalBackup && (
              <span
                title="Local IndexedDB backup exists — clawback works even if the backend forgets this row."
                style={{
                  marginLeft: 6,
                  fontSize: 10,
                  color: 'var(--smirk-fg-muted)',
                }}
              >
                🔐
              </span>
            )}
          </div>
          <div
            style={{
              fontSize: 13,
              color: 'var(--smirk-fg-muted)',
              overflowWrap: 'anywhere',
              lineHeight: 1.35,
              marginTop: 2,
            }}
          >
            {meta}
            {copyableId ? (
              <>
                {meta ? ' · ' : ''}
                <CopyableNpub
                  value={copyableId}
                  display={truncId(copyableId)}
                  label={copyableLabel}
                  style={{ fontSize: 10, fontFamily: 'var(--smirk-font-family-mono)' }}
                />
              </>
            ) : null}
          </div>
          {(row.kind === 'tip-sent' || row.kind === 'tip-received') &&
            (row.status === 'pending' || row.status === 'pending_confirmation') && tipFunding && (
              <div style={{ fontSize: 10, color: 'var(--smirk-fg-muted)', marginTop: 1 }}>
                {!tipFunding.countsKnown ? 'Confirmation status unknown'
                  : row.confirmationsRequired === 0 ? 'No confirmations required'
                  : `${tipFunding.confirmed ? 'Confirmed' : 'Confirming'}: ${tipFunding.countText}`}
              </div>
            )}
        </div>
        {'timestamp' in row && row.timestamp && (
          <div
            style={{
              fontSize: 9,
              color: 'var(--smirk-fg-muted)',
              whiteSpace: 'nowrap',
            }}
          >
            {formatRelative(row.timestamp)}
          </div>
        )}
      </Container>
      {(showTipActions || msg) && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
            paddingLeft: 32,
            alignItems: 'center',
          }}
        >
          {showTipActions && onClick && (
            <button onClick={onClick} disabled={busy} style={tipActionBtn}>
              Details
            </button>
          )}
          {showTipDiscard && (
            <button
              data-testid="asset-detail-tip-discard"
              onClick={handleDiscard}
              disabled={busy}
              style={tipActionBtn}
            >
              {row.hasLocalBackup ? 'Cancel draft to open recovery' : 'Cancel draft'}
            </button>
          )}
          {showTipClawback && (
            <button
              data-testid="asset-detail-tip-clawback"
              onClick={handleClawback}
              disabled={busy}
              style={tipActionBtn}
            >
              {canRecoverCanceledTip ? 'Recover tip funds' : '↩ Clawback'}
            </button>
          )}
          {row.kind === 'tip-received' && tipReadyToClaim && onTipClaim && (
            <button
              onClick={handleClaim}
              disabled={busy}
              style={{
                ...tipActionBtn,
                // Primary-styled because Claim is the user's reason
                // to be on this screen. Visually distinct from the
                // muted Clawback / Discard.
                background: 'var(--smirk-accent)',
                color: 'var(--smirk-accent-fg)',
                borderColor: 'var(--smirk-accent)',
                fontWeight: 600,
              }}
            >
              {busy ? 'Claiming…' : retryingClaim ? 'Retry claim' : '🎁 Claim'}
            </button>
          )}
          {msg && (
            <span
              role="status"
              style={{
                fontSize: 10,
                color: msg.startsWith('Error')
                  ? 'var(--smirk-negative, #ff6b6b)'
                  : 'var(--smirk-positive)',
              }}
            >
              {msg}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

const tipActionBtn = {
  fontSize: 11,
  padding: '4px 10px',
  background: 'var(--smirk-bg-elevated)',
  border: '1px solid var(--smirk-border-strong, var(--smirk-border))',
  borderRadius: 'var(--smirk-radius, 6px)',
  color: 'inherit',
  cursor: 'pointer',
  fontFamily: 'inherit',
};

function tipStatusLabel(status: string, funding?: ReturnType<typeof tipFundingPresentation>): string {
  if ((status === 'pending' || status === 'pending_confirmation') && funding) {
    if (!funding.countsKnown) return 'confirmation unknown';
    if (funding.readyToClaim) return 'awaiting claim';
    return funding.verifying ? 'verifying tip status' : 'confirming';
  }
  switch (status) {
    case 'draft':
      return 'draft';
    case 'cancelled':
      return 'canceled';
    case 'pending_confirmation':
      return 'confirming';
    case 'pending':
      return 'awaiting claim';
    case 'claiming':
      return 'claiming';
    case 'claimed':
      return 'claimed';
    case 'clawed_back':
      return 'recovery submitted';
    case 'funding_mismatch':
      // Distinct copy makes the recovery path obvious vs a generic
      // "pending" / "cancelled". Paired with the clawback affordance
      // above.
      return 'underfunded';
    default:
      return status;
  }
}

/**
 * Format a USD price for the sparkline label. Picks significant-
 * figure precision dynamically so micro-cap assets (WOW at $0.0003)
 * read meaningfully and majors (BTC at $103,847.21) stay compact.
 *
 *   ≥ 1000:  no decimals          ("$103,847")
 *   ≥ 1:     2 decimals           ("$167.34")
 *   ≥ 0.01:  4 decimals           ("$0.0184")
 *   < 0.01:  6 decimals           ("$0.000341")
 */
function formatPrice(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '—';
  if (usd >= 1000) {
    return `$${Math.round(usd).toLocaleString('en-US')}`;
  }
  if (usd >= 1) return `$${usd.toFixed(2)}`;
  if (usd >= 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(6)}`;
}

function truncId(id: string): string {
  if (id.length <= 14) return id;
  return `${id.slice(0, 6)}…${id.slice(-6)}`;
}

/** A row's purpose beyond a plain send, for its subline, or null for a plain send. */
function contextLabel(ctx: OutgoingContext | undefined): string | null {
  if (ctx?.kind === 'swap-deposit') return `swap → ${ctx.toAsset.toUpperCase()} (${truncId(ctx.tradeId)})`;
  if (ctx?.kind === 'tip-fund') return `funding tip ${truncId(ctx.tipId)}`;
  return null;
}

function formatRelative(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const dt = (Date.now() - t) / 1000;
  if (dt < 60) return 'now';
  if (dt < 3600) return `${Math.floor(dt / 60)}m`;
  if (dt < 86400) return `${Math.floor(dt / 3600)}h`;
  if (dt < 86400 * 30) return `${Math.floor(dt / 86400)}d`;
  return `${Math.floor(dt / (86400 * 30))}mo`;
}
