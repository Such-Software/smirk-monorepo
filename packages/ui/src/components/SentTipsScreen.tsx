/**
 * SentTipsScreen: list of tips the user has sent + clawback action.
 *
 * Powered by `/api/v1/tips/social/sent`. Each row shows status, asset,
 * amount, recipient, and (for clawback-eligible tips) a Clawback
 * button. Two states matter for recovery:
 *
 *   - `draft`: funding has not been attached. Canceling changes the
 *     server status and preserves the local key for recovery.
 *   - `pending` / `pending_confirmation` (not claimed yet): sender
 *     can clawback to recover funds.
 *   - `cancelled` with a local key: recover any funding sent before attachment.
 *
 * Component is presentational + state-light: shell provides the data,
 * delegates network calls (refresh, clawback, discard) back.
 */

import { useState } from 'preact/hooks';
import { mustGetAsset } from '@smirk/assets';
import { formatAmount } from '../format';
import { AssetIcon } from './AssetIcon';
import { Button } from './Button';
import { copyText } from '../clipboard';
import { TipDetailSheet, tipFundingPresentation } from './TipDetailSheet';

export interface SentTipRow {
  id: string;
  asset: string;
  amount: number;
  recipientPlatform: string | null;
  recipientUsername: string | null;
  isPublic: boolean;
  status: string;
  createdAt: string;
  fundingConfirmations: number;
  confirmationsRequired: number;
  /** Explicit backend readiness; absent for local-only or unknown tips. */
  isClaimable?: boolean;
  /** True iff the row has a local IndexedDB tip-key backup. Lets the
   *  UI tag rows that survive even if the backend loses them. */
  hasLocalBackup?: boolean;
  /**
   * Reconstructed share URL for a public tip: only present when (a)
   * the tip is public, (b) funding has confirmed past the asset's
   * required threshold, AND (c) the local backup carries the URL
   * fragment so the shell can rebuild
   * `https://smirk.cash/tip/{id}#{fragment}`. Drives the "📋 Copy
   * link" affordance. Undefined for non-public tips, unconfirmed
   * tips, and pre-2026-06-04 backups that predate fragment
   * persistence (those tips can still be clawed back).
   */
  shareUrl?: string;
  /** For a tip delivered to an npub (v0.3.1): who it went to. */
  recipientDisplay?: string;
  /** The message sent with a person tip. */
  memo?: string;
  /** ISO time after which the sender may reclaim. */
  expiresAt?: string;
}

export interface SentTipsScreenProps {
  rows: SentTipRow[];
  loading: boolean;
  error?: string;
  onBack: () => void;
  onRefresh: () => Promise<void> | void;
  /** Clawback an unclaimed tip: recovers funds to the sender. The
   *  shell wraps `api.clawbackSocialTip(tipId)` and a per-asset
   *  sweep if needed; returns the success/error. */
  onClawback: (tipId: string) => Promise<{ ok: boolean; error?: string }>;
  /** Cancel the server-side draft and preserve its recovery key. */
  onDiscardDraft: (tipId: string) => Promise<{ ok: boolean; error?: string }>;
  resolveIcon?: (key: string) => string | undefined;
}

export function SentTipsScreen({
  rows,
  loading,
  error,
  onBack,
  onRefresh,
  onClawback,
  onDiscardDraft,
  resolveIcon,
}: SentTipsScreenProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [rowMsg, setRowMsg] = useState<Record<string, string>>({});

  const setMsg = (id: string, msg: string) =>
    setRowMsg((m) => ({ ...m, [id]: msg }));

  const handleClawback = async (id: string) => {
    setBusyId(id);
    setMsg(id, 'Reclaiming…');
    const r = await onClawback(id);
    setBusyId(null);
    setMsg(id, r.ok ? 'Recovery submitted. Check your wallet for confirmation.' : `Error: ${r.error ?? 'unknown'}`);
    if (r.ok) await onRefresh();
  };

  const handleDiscard = async (id: string) => {
    setBusyId(id);
    setMsg(id, 'Canceling draft…');
    const r = await onDiscardDraft(id);
    setBusyId(null);
    setMsg(id, r.ok ? 'Draft canceled. Any tip funds need a separate recovery.' : `Error: ${r.error ?? 'unknown'}`);
    await onRefresh();
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        maxWidth: '100%',
        overflowX: 'hidden',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <button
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
        <div style={{ flex: 1, textAlign: 'center', fontWeight: 600, fontSize: 13 }}>
          Sent Tips
        </div>
        <button
          aria-label="Refresh sent tips"
          onClick={() => void onRefresh()}
          disabled={loading}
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
          ⟳
        </button>
      </div>

      {error && (
        <div
          style={{
            fontSize: 11,
            color: 'var(--smirk-negative, #ff6b6b)',
            background: 'var(--smirk-bg-sunken)',
            padding: '8px 10px',
            borderRadius: 'var(--smirk-radius, 8px)',
            wordBreak: 'break-word',
          }}
        >
          {error}
        </div>
      )}

      {loading && rows.length === 0 ? (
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
      ) : rows.length === 0 ? (
        <div
          style={{
            fontSize: 11,
            color: 'var(--smirk-fg-muted)',
            padding: '12px 4px',
            textAlign: 'center',
            background: 'var(--smirk-bg-sunken)',
            borderRadius: 'var(--smirk-radius, 8px)',
          }}
        >
          No tips sent yet. Use the Tip button on Home to send one.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {rows.map((row) => (
            <TipCard
              key={row.id}
              row={row}
              open={openId === row.id}
              onToggle={() => setOpenId((cur) => (cur === row.id ? null : row.id))}
              busy={busyId === row.id}
              {...(rowMsg[row.id] ? { message: rowMsg[row.id] } : {})}
              onClawback={() => void handleClawback(row.id)}
              onDiscard={() => void handleDiscard(row.id)}
              {...(resolveIcon ? { resolveIcon } : {})}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// One row per tip
// ============================================================================

/** Who a sent tip went to: an npub recipient, a link, or a legacy handle. */
function recipientLabel(row: SentTipRow): string {
  if (row.recipientDisplay) return row.recipientDisplay;
  if (row.isPublic) return 'link';
  return `@${row.recipientUsername ?? '?'}${row.recipientPlatform ? ` (${row.recipientPlatform})` : ''}`;
}

function TipCard({
  row,
  open,
  onToggle,
  busy,
  message,
  onClawback,
  onDiscard,
  resolveIcon,
}: {
  row: SentTipRow;
  open: boolean;
  onToggle: () => void;
  busy: boolean;
  message?: string;
  onClawback: () => void;
  onDiscard: () => void;
  resolveIcon?: (key: string) => string | undefined;
}) {
  const asset = mustGetAsset(row.asset);
  const amount = formatAmount(row.amount, row.asset, 8);
  const recipient = recipientLabel(row);
  const expiry = row.expiresAt ? Date.parse(row.expiresAt) : NaN;
  const pastExpiry = Number.isFinite(expiry) && expiry < Date.now();

  const funding = tipFundingPresentation(row);
  const { label, color } = statusBadge(row);

  // Clawback-eligible: any state where funds may be on-chain but not
  // claimed. Drafts must be canceled first so the server can record recovery.
  //
  //   - `funding_mismatch`: sender funded LESS than declared. The
  //     backend allows clawback (recovers the underfunded amount);
  //     without this affordance the state looks terminal to the user,
  //     with no recovery path.
  //   - `cancelled` WHEN hasLocalBackup: the tip-draft GC may flip
  //     a funded-but-not-attached draft to `cancelled` after the
  //     7-day window. The local backup still holds the spend key,
  //     so this case is recoverable iff the user kept the backup.
  //     Without hasLocalBackup we have no way to derive the spend
  //     key client-side, so the button stays hidden.
  const isDraft = row.status === 'draft';
  const canRecoverCanceledTip = row.status === 'cancelled' && !!row.hasLocalBackup;
  const isClawbackable =
    row.status === 'pending' ||
    row.status === 'pending_confirmation' ||
    row.status === 'claiming' ||
    row.status === 'funding_mismatch' ||
    canRecoverCanceledTip;

  const actions =
    isDraft || isClawbackable || row.shareUrl ? (
      <>
        {/* Share affordance sits next to (not instead of) reclaim: the
            sender may still want the funds back after sharing the link. */}
        {row.shareUrl && <ShareUrlPanel shareUrl={row.shareUrl} />}
        {isDraft && (
          <Button testid="sent-tip-discard-btn" onClick={onDiscard} {...(busy ? { disabled: true } : {})}>
            {row.hasLocalBackup ? 'Cancel draft to open recovery' : 'Cancel draft'}
          </Button>
        )}
        {isClawbackable && (
          <Button testid="sent-tip-clawback-btn" onClick={onClawback} {...(busy ? { disabled: true } : {})}>
            {canRecoverCanceledTip ? 'Recover tip funds' : pastExpiry ? '↩ Reclaim' : '↩ Cancel and reclaim'}
          </Button>
        )}
      </>
    ) : undefined;

  return (
    <div
      data-testid={`sent-tip-card-${row.id}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '10px',
        background: 'var(--smirk-bg-sunken)',
        border: `1px solid ${pastExpiry && isClawbackable ? 'var(--smirk-warning, #d8a14d)' : 'var(--smirk-border)'}`,
        borderRadius: 'var(--smirk-radius, 8px)',
        boxSizing: 'border-box',
      }}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        data-testid="sent-tip-toggle"
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle();
          }
        }}
        style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}
      >
        <AssetIcon
          assetId={asset.id}
          size={18}
          {...(resolveIcon ? { resolveIcon } : {})}
        />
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
            {amount} {asset.ticker} → {recipient}
          </div>
          <div
            style={{
              fontSize: 10,
              color: 'var(--smirk-fg-muted)',
              marginTop: 1,
            }}
          >
            {formatRelative(row.createdAt)}
            {isClawbackable &&
              Number.isFinite(expiry) &&
              (pastExpiry
                ? ' · unclaimed, you can reclaim it'
                : ` · reclaimable ${new Date(expiry).toLocaleDateString()}`)}
            {row.hasLocalBackup && ' · 🔐 local backup'}
          </div>
        </div>
        <span
          data-testid="sent-tip-status-badge"
          style={{
            fontSize: 9,
            padding: '2px 6px',
            background: 'var(--smirk-bg-elevated)',
            border: `1px solid ${color}`,
            color,
            borderRadius: 'var(--smirk-radius, 6px)',
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            fontFamily: 'var(--smirk-font-family-mono)',
            whiteSpace: 'nowrap',
          }}
        >
          {label}
        </span>
      </div>

      {(row.status === 'pending_confirmation' || row.status === 'pending') && !open && (
        <div style={{ fontSize: 10, color: 'var(--smirk-fg-muted)' }}>
          Funding confirmations: {funding.countText}
        </div>
      )}

      {open ? (
        <TipDetailSheet
          tip={{
            tipId: row.id,
            direction: 'sent',
            assetId: row.asset,
            amount: row.amount,
            counterparty: recipient,
            ...(row.memo ? { memo: row.memo } : {}),
            createdAt: row.createdAt,
            ...(row.expiresAt ? { expiresAt: row.expiresAt } : {}),
            status: row.status,
            fundingConfirmations: row.fundingConfirmations,
            confirmationsRequired: row.confirmationsRequired,
            ...(row.isClaimable !== undefined ? { isClaimable: row.isClaimable } : {}),
          }}
          {...(actions ? { actions } : {})}
          onClose={onToggle}
          {...(resolveIcon ? { resolveIcon } : {})}
        />
      ) : (
        (canRecoverCanceledTip || (pastExpiry && isClawbackable)) && (
          <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
            <Button testid="sent-tip-clawback-btn" onClick={onClawback} {...(busy ? { disabled: true } : {})}>
              {canRecoverCanceledTip ? 'Recover tip funds' : '↩ Reclaim'}
            </Button>
          </div>
        )
      )}

      {message && (
        <div
          data-testid="sent-tip-row-message"
          role="status"
          style={{
            fontSize: 10,
            color: message.startsWith('Error')
              ? 'var(--smirk-negative, #ff6b6b)'
              : 'var(--smirk-positive)',
          }}
        >
          {message}
        </div>
      )}
    </div>
  );
}

/** Compact "ready to share" surface for a public tip. URL is rendered
 *  monospace + word-break so it's verifiable at a glance, with a
 *  one-tap Copy button. Shows a transient "Copied" affirmation so the
 *  user knows the action landed. */
function ShareUrlPanel({ shareUrl }: { shareUrl: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void copyText(shareUrl).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => undefined);
  };
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        marginTop: 4,
        padding: 8,
        background: 'rgba(255,255,255,0.04)',
        border: '1px solid var(--smirk-border)',
        borderRadius: 'var(--smirk-radius, 6px)',
      }}
    >
      <div
        style={{
          fontSize: 10,
          fontFamily: 'var(--smirk-font-family-mono)',
          wordBreak: 'break-all',
          color: 'var(--smirk-fg-muted)',
        }}
      >
        {shareUrl}
      </div>
      <Button testid="sent-tip-copy-link-btn" onClick={copy}>
        {copied ? '✓ Copied' : '⧉ Copy link'}
      </Button>
    </div>
  );
}

function statusBadge(row: SentTipRow): { label: string; color: string } {
  switch (row.status) {
    case 'draft':
      return { label: 'Draft', color: 'var(--smirk-fg-muted)' };
    case 'cancelled':
      // Distinguished from a plain Cancelled when a local backup is
      // available: the user can still recover those funds via
      // clawback. Without the hint the GC'd-funded-draft case looks
      // identical to a benign abandoned draft.
      return row.hasLocalBackup
        ? { label: 'Canceled · Recovery available', color: 'var(--smirk-negative, #ff6b6b)' }
        : { label: 'Canceled', color: 'var(--smirk-fg-muted)' };
    case 'pending_confirmation':
    case 'pending': {
      const funding = tipFundingPresentation(row);
      const label = funding.readyToClaim ? 'Pending claim' : funding.verifying ? 'Verifying tip' : funding.countsKnown ? 'Confirming' : 'Confirmation unknown';
      return { label, color: 'var(--smirk-accent)' };
    }
    case 'claiming':
      return { label: 'Claiming', color: 'var(--smirk-accent)' };
    case 'claimed':
      return { label: 'Claimed', color: 'var(--smirk-positive)' };
    case 'clawed_back':
      return { label: 'Recovery submitted', color: 'var(--smirk-fg-muted)' };
    case 'funding_mismatch':
      // Sender funded LESS than declared. Recoverable via clawback;
      // the corresponding `isClawbackable` branch surfaces the
      // button. Negative color flags this as needing attention.
      return { label: 'Underfunded', color: 'var(--smirk-negative, #ff6b6b)' };
    default:
      return { label: row.status, color: 'var(--smirk-fg-muted)' };
  }
}

function formatRelative(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const dt = (Date.now() - t) / 1000;
  if (dt < 60) return 'now';
  if (dt < 3600) return `${Math.floor(dt / 60)}m ago`;
  if (dt < 86400) return `${Math.floor(dt / 3600)}h ago`;
  if (dt < 86400 * 30) return `${Math.floor(dt / 86400)}d ago`;
  return `${Math.floor(dt / (86400 * 30))}mo ago`;
}
