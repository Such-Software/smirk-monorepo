/** Inbox navigation, shell-provided Nostr chat, Grin exchanges and social tips. */

import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';
import { formatAmountWithTicker } from '../format';

// Grin's asset id in the registry. Used for the Grin-relay rows
// (always Grin). Tip rows look up their own asset per-item since
// they can be any of the five.
const GRIN_ASSET_ID = 'grin';

export interface InboxItemBase {
  /** Unique relay-side id, used by the shell to ack actions. */
  relayId: string;
  /** Grin slate id, for cross-reference with the user's tx history. */
  slateId: string;
  /** Counterparty user id (when known) or null for external wallets. */
  counterpartyUserId: string | null;
  /** Atomic amount (Grin nano units). */
  amountAtomic: bigint;
  /** Armored slatepack content. The shell uses this to populate
   *  the destination wizard's paste box on tap. */
  slatepack: string;
  /** ISO timestamp when the relay item was created. */
  createdAt: string;
  /** ISO timestamp when the relay item expires + is dropped. */
  expiresAt: string;
}

export interface InboxItemPendingToSign extends InboxItemBase {
  kind: 'pending_to_sign';
}
export interface InboxItemPendingToFinalize extends InboxItemBase {
  kind: 'pending_to_finalize';
}
export type InboxItem = InboxItemPendingToSign | InboxItemPendingToFinalize;

/**
 * A social tip the user has received and may need to act on.
 *
 * Two surfaces, distinguished by whether `fundingConfirmations`
 * has reached `confirmationsRequired`:
 *
 *   - **Pending**: sender broadcast funding, chain is still
 *     maturing. Renders with a confirmation progress strip.
 *   - **Claimable**: funding is buried, primary "Claim" action.
 *
 * `senderDisplay` is best-effort cosmetic; backend hides it if the
 * sender opted into anonymity. `assetId` is the canonical Smirk
 * asset id (`btc` / `ltc` / `xmr` / `wow` / `grin`), used to look
 * up display formatting + icons.
 */
export interface InboxTipItem {
  /** Backend tip id (UUID). Used by Claim handler. */
  tipId: string;
  assetId: 'btc' | 'ltc' | 'xmr' | 'wow' | 'grin';
  amountAtomic: bigint;
  /** "@bob (Telegram)" / "@alice (Discord)" / "smirker" / null. */
  senderDisplay: string | null;
  fundingConfirmations: number;
  confirmationsRequired: number;
  createdAt: string;
  /** Set for a tip delivered to our npub in a gift wrap (v0.3.1): the key
   *  that claims it. Absent for a legacy targeted tip. */
  claimKey?: string;
  /** The sender's message, from inside the gift wrap. */
  memo?: string;
  /** ISO time after which the sender may reclaim. */
  expiresAt?: string;
  /** This wallet's claim was sent and proven, and the tip settles once the
   *  network confirms: shown as "Claim sent, confirming", not as Claim. Set
   *  for an XMR/WOW claim an older wallet version reported without a proof,
   *  once this wallet proved it on reopening the tip. */
  confirming?: boolean;
}

type InboxSection = 'messages' | 'grin' | 'tips';

/** One per wallet session. Keep progress when a row, section or route unmounts. */
export class InboxClaims {
  private readonly states = new Map<string, 'pending' | { error: string }>();
  private readonly listeners = new Set<() => void>();

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  get(id: string) { return this.states.get(id); }

  async run<T>(id: string, claim: () => Promise<T> | T): Promise<T> {
    if (this.states.get(id) === 'pending') throw Error('Claim in progress.');
    this.states.set(id, 'pending');
    this.listeners.forEach(update => update());
    try {
      const result = await claim();
      this.states.delete(id);
      return result;
    } catch (error) {
      this.states.set(id, { error: error instanceof Error ? error.message : 'Claim failed' });
      throw error;
    } finally {
      this.listeners.forEach(update => update());
    }
  }
}

export interface InboxTabProps {
  section: InboxSection;
  onSelect: (section: InboxSection) => void;
  children?: ComponentChildren;
  grinReady?: boolean;
  tipError?: string | null;
  /** Items the shell pulled from the slatepack relay. */
  items: InboxItem[];
  /** Incoming social tips. Shell pulls via api.getReceivedTips on the
   *  same 30s poll cadence as the Grin relay. Optional so platform
   *  shells that don't speak the social tips API can omit. */
  tips?: InboxTipItem[];
  claims?: InboxClaims;
  /** True while a fetch is in flight. Renders a subtle loading hint. */
  loading?: boolean;
  /** Error string from the last Grin fetch. */
  error?: string | null;
  /** Manual refresh handler. The shell already polls on a 30s cadence;
   *  this lets the user trigger an immediate fetch. */
  onRefresh?: () => void;
  /** Tapping a pending_to_sign item: shell routes to
   *  `GrinPasteIncomingWizard` pre-populated with the item's slatepack. */
  onOpenIncomingSign: (item: InboxItemPendingToSign) => void;
  /** Tapping a pending_to_finalize item: shell routes back into the
   *  SendWizard Exchange step with the relay's S2 ready to paste. */
  onOpenIncomingFinalize: (item: InboxItemPendingToFinalize) => void;
  /**
   * Cancel a row from the relay. Shell calls
   * `api.cancelGrinSlatepack(item.relayId, …)` and refreshes the list.
   * For pending_to_finalize, also unlocks the sender's reserved outputs.
   */
  onCancel?: (item: InboxItem) => void | Promise<void>;
  /**
   * Tapping Claim on a ready tip: shell runs the per-asset sweep
   * (decrypt encrypted_key with the wallet's BTC private key, then
   * sweep tip_address → user's receive address, then
   * confirmTipSweep). Optional: omitted shells render tips as
   * informational rows with no claim button.
   */
  onClaimTip?: (item: InboxTipItem) => Promise<void> | void;
  /**
   * "+ Paste a slatepack" affordance at the top of the Inbox. The shell
   * routes to a paste screen which inspects the slate's `sta` field and
   * dispatches to the appropriate wizard (S1 → sign-as-receiver,
   * I1 → pay-invoice, S2 → finalize-send, I2 → finalize-invoice).
   * Required entry point for slatepacks that didn't arrive via the
   * Smirk relay, i.e. external grin-wallet, Grim, or clipboard handoff.
   */
  onPasteSlatepack?: () => void;
  /**
   * "+ Paste tip link" affordance for public tips shared as a URL
   * (`https://smirk.cash/tip/<id>#<fragment>`). The shell routes to a
   * paste screen that parses the URL via `parseShareUrl`, then runs
   * `claimPublicTip` to sweep the funds. Public tips never appear in
   * the received-tips list (they're not addressed to a specific
   * username), so this is the only way for the URL holder to claim.
   */
  onPasteTipLink?: () => void;
}

export function InboxTab(props: InboxTabProps) {
  const [localClaims] = useState(() => new InboxClaims());
  const claims = props.claims ?? localClaims;
  const [, refresh] = useState(0);
  useLayoutEffect(() => claims.subscribe(() => refresh(n => n + 1)), [claims]);
  const tips = props.tips ?? [];
  const tipsPending = tips.filter(
    (t) => t.fundingConfirmations < t.confirmationsRequired,
  );
  const tipsClaimable = tips.filter(
    (t) => t.fundingConfirmations >= t.confirmationsRequired,
  );

  const { section } = props;
  const error = section === 'tips' ? props.tipError : props.error;
  const tabs = [
    { id: 'messages', label: 'Chat', count: 0 },
    { id: 'grin', label: 'Grin', count: props.items.length },
    { id: 'tips', label: 'Tips', count: tips.filter(t => !t.confirming).length },
  ] as const;

  return (
    <div data-testid="inbox-tab" class="smirk-inbox">
      <div class="inbox-tabs" role="tablist" aria-label="Inbox" onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
        const index = buttons.indexOf(event.target as HTMLButtonElement);
        if (index < 0) return;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
          : event.key === 'ArrowLeft' ? (index + buttons.length - 1) % buttons.length
          : event.key === 'ArrowRight' ? (index + 1) % buttons.length : -1;
        if (next < 0) return;
        event.preventDefault();
        buttons[next]?.focus();
      }}>
        {tabs.map(({ id, label, count }) => (
          <button key={id} id={`inbox-${id}`} type="button" role="tab" data-testid={`inbox-${id}-btn`}
            aria-selected={section === id} aria-controls={`inbox-panel-${id}`} tabIndex={section === id ? 0 : -1}
            onClick={() => props.onSelect(id)}>
            {label}
            {count > 0 && <span class="inbox-count" aria-label={`${count} pending`}>{count > 99 ? '99+' : count}</span>}
          </button>
        ))}
      </div>

      {tabs.map(({ id }) => (
        <div key={id} role="tabpanel" id={`inbox-panel-${id}`} aria-labelledby={`inbox-${id}`}
          hidden={id !== section}>
          {id === section && (id === 'messages' ? props.children :
            <div class="inbox-payments">
              <div class="inbox-heading">
                <h2>{id === 'grin' ? 'Grin exchanges' : 'Tips'}</h2>
                {props.onRefresh && <button class="inbox-secondary" type="button" aria-label="Refresh"
                  disabled={props.loading} onClick={props.onRefresh}>
                  {props.loading ? 'Refreshing…' : 'Refresh'}
                </button>}
              </div>
              {error && <div role="alert">{error}</div>}
              {id === 'grin' ? (
                props.grinReady === false
                  ? <p>Grin history is unavailable. Review your restore choices to use slatepacks.</p>
                  : <GrinInbox {...props} />
              ) : (
                <>
                  {props.onPasteTipLink && <button type="button" class="inbox-primary"
                    data-testid="inbox-paste-tip-link-btn" onClick={props.onPasteTipLink}>Paste tip link</button>}
                  {!error && !props.loading && !tips.length && <EmptyHint>Incoming tips appear here.</EmptyHint>}
                  {tipsClaimable.length > 0 && (
                    <div data-testid="inbox-claimable-section">
                      <Section
                        title="Tips ready to claim"
                        subtitle="Claim confirmed tips in your wallet."
                        count={tipsClaimable.length}
                      >
                        {tipsClaimable.map((tip) => (
                          <TipClaimableRow
                            key={tip.tipId}
                            tip={tip}
                            claims={claims}
                            {...(props.onClaimTip ? { onClaim: () => props.onClaimTip!(tip) } : {})}
                          />
                        ))}
                      </Section>
                    </div>
                  )}

                  {tipsPending.length > 0 && (
                    <Section
                      title="Tips waiting for confirmations"
                      subtitle="Waiting for network confirmations."
                      count={tipsPending.length}
                    >
                      {tipsPending.map((tip) => (
                        <TipPendingRow key={tip.tipId} tip={tip} />
                      ))}
                    </Section>
                  )}

                </>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function GrinInbox(props: InboxTabProps) {
  const toSign = props.items.filter(
    (i): i is InboxItemPendingToSign => i.kind === 'pending_to_sign',
  );
  const toFinalize = props.items.filter(
    (i): i is InboxItemPendingToFinalize => i.kind === 'pending_to_finalize',
  );
  return (
    <>
      {props.onPasteSlatepack && <button type="button" class="inbox-primary"
        data-testid="inbox-paste-slatepack-btn" onClick={props.onPasteSlatepack}>Paste a slatepack</button>}
      {!props.error && !props.loading && !props.items.length && <EmptyHint>Incoming Grin exchanges appear here.</EmptyHint>}
      {toSign.length > 0 && <Section
        title="To sign"
        subtitle="Review and sign incoming payments."
        count={toSign.length}
      >
        {toSign.map((item) => (
            <InboxRow
              key={item.relayId}
              item={item}
              actionLabel="Sign"
              onOpen={() => props.onOpenIncomingSign(item)}
              {...(props.onCancel ? { onCancel: () => props.onCancel!(item) } : {})}
            />
          ))}
      </Section>}

      {toFinalize.length > 0 && <Section
        title="To finalize"
        subtitle="Finalize signed payments to broadcast them."
        count={toFinalize.length}
      >
        {toFinalize.map((item) => (
            <InboxRow
              key={item.relayId}
              item={item}
              actionLabel="Finalize"
              onOpen={() => props.onOpenIncomingFinalize(item)}
              {...(props.onCancel ? { onCancel: () => props.onCancel!(item) } : {})}
            />
          ))}
      </Section>}
    </>
  );
}

function Section({
  title,
  subtitle,
  count,
  children,
}: {
  title: string;
  subtitle: string;
  count: number;
  children: ComponentChildren;
}) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
        <div style={{ fontSize: 16, fontWeight: 600 }}>{title}</div>
        <div style={{ fontSize: 14, color: 'var(--smirk-fg-muted)' }}>
          {count} pending
        </div>
      </div>
      <div style={{ fontSize: 14, color: 'var(--smirk-fg-muted)', marginBottom: 4 }}>
        {subtitle}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{children}</div>
    </section>
  );
}

function InboxRow({
  item,
  actionLabel,
  onOpen,
  onCancel,
}: {
  item: InboxItem;
  actionLabel: string;
  onOpen: () => void;
  onCancel?: () => void;
}) {
  const age = ageBucket(item.createdAt);
  const borderColor =
    age === 'expiring'
      ? 'var(--smirk-negative, #ff6b6b)'
      : age === 'stale'
      ? 'var(--smirk-warning, #d8a14d)'
      : 'var(--smirk-border)';
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '10px 12px',
        background: 'var(--smirk-bg-elevated, rgba(255,255,255,0.03))',
        border: `1px solid ${borderColor}`,
        borderRadius: 8,
        flexWrap: 'wrap',
      }}
    >
      <button
        onClick={onOpen}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
          background: 'transparent',
          border: 'none',
          color: 'inherit',
          cursor: 'pointer',
          textAlign: 'left',
          fontFamily: 'inherit',
          flex: '1 1 180px',
          minWidth: 0,
          padding: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          <span style={{ fontSize: 16, fontWeight: 600 }}>
            {formatAmountWithTicker(item.amountAtomic, GRIN_ASSET_ID)}
          </span>
          {age === 'stale' && (
            <span
              style={{
                fontSize: 12,
                fontWeight: 700,
                textTransform: 'uppercase',
                padding: '1px 6px',
                borderRadius: 6,
                background: 'var(--smirk-warning, #d8a14d)',
                color: 'var(--smirk-bg, #000)',
              }}
            >
              Stale
            </span>
          )}
          {age === 'expiring' && (
            <span
              style={{
                fontSize: 12,
                fontWeight: 700,
                textTransform: 'uppercase',
                padding: '1px 6px',
                borderRadius: 6,
                background: 'var(--smirk-negative, #ff6b6b)',
                color: 'var(--smirk-bg, #000)',
              }}
            >
              Expiring
            </span>
          )}
        </div>
        <div
          style={{
            fontSize: 14,
            color: 'var(--smirk-fg-muted)',
            overflowWrap: 'anywhere',
          }}
        >
          {timeAgo(item.createdAt)} · slate {item.slateId.slice(0, 8)}…
          {item.counterpartyUserId ? ` · from ${item.counterpartyUserId.slice(0, 6)}…` : ' · external'}
        </div>
      </button>
      <div style={{ display: 'flex', marginLeft: 'auto', alignItems: 'center', gap: 8 }}>
        <button type="button" class="inbox-primary" onClick={onOpen}>{actionLabel}</button>
        {onCancel && (
          <button
            onClick={onCancel}
            data-testid="inbox-grin-cancel-btn"
            title="Cancel exchange"
            aria-label="Cancel exchange"
            style={{
              background: 'transparent',
              border: '1px solid var(--smirk-border)',
              color: 'var(--smirk-fg-muted)',
              cursor: 'pointer',
              minWidth: 44,
              fontSize: 16,
              padding: '4px 8px',
              borderRadius: 6,
            }}
          >
            ✕
          </button>
        )}
      </div>
    </div>
  );
}

function TipClaimableRow({
  tip,
  claims,
  onClaim,
}: {
  tip: InboxTipItem;
  claims: InboxClaims;
  onClaim?: () => Promise<void> | void;
}) {
  const state = claims.get(tip.tipId);
  const busy = state === 'pending';
  const error = state && state !== 'pending' ? state.error : null;
  const handleClaim = () => onClaim && claims.run(tip.tipId, onClaim).catch(() => { /* shown inline */ });
  return (
    <div
      data-testid={`tip-claimable-row-${tip.tipId}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '10px 12px',
        background: 'var(--smirk-bg-elevated, rgba(255,255,255,0.03))',
        border: '1px solid var(--smirk-accent)',
        borderRadius: 8,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 16, fontWeight: 600 }}>
            {formatAmountWithTicker(tip.amountAtomic, tip.assetId)}
          </div>
          <div
            style={{
              fontSize: 14,
              color: 'var(--smirk-fg-muted)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {tip.senderDisplay ? `from ${tip.senderDisplay}` : 'from anonymous'} ·{' '}
            {timeAgo(tip.createdAt)}
          </div>
        </div>
        {tip.confirming ? (
          <div
            data-testid="tip-claim-confirming"
            style={{ fontSize: 14, fontWeight: 600, color: 'var(--smirk-fg-muted)', textAlign: 'right' }}
          >
            Claim sent, confirming
          </div>
        ) : (
          <button type="button" class="inbox-primary" data-testid="tip-claim-btn"
            disabled={busy || !onClaim} onClick={() => void handleClaim()}>
            {busy ? 'Claiming…' : 'Claim'}
          </button>
        )}
      </div>
      <TipNote tip={tip} />
      {tip.confirming && (
        <div style={{ fontSize: 14, color: 'var(--smirk-fg-muted)', marginTop: 2, lineHeight: 1.4 }}>
          The funds already reached your wallet. The tip settles once the network confirms the
          transfer.
        </div>
      )}
      {/* CryptoNote (XMR/WOW) sweep involves WASM ring-sig + key-image
          computation; total wall time is typically 5-10s on first
          claim. Without this hint, the static "Claiming…" label looks
          stuck and users start closing the popup mid-sweep. UTXO + Grin
          claims finish in 1-2s so the hint is asset-gated. */}
      {busy && (tip.assetId === 'xmr' || tip.assetId === 'wow') && (
        <div
          style={{
            fontSize: 14,
            color: 'var(--smirk-fg-muted)',
            marginTop: 2,
            lineHeight: 1.4,
          }}
        >
          Building on-chain sweep — this can take ~5–10s for{' '}
          {tip.assetId.toUpperCase()}. Safe to leave the popup open.
        </div>
      )}
      {error && (
        <div
          data-testid="tip-claim-error"
          style={{
            fontSize: 14,
            color: 'var(--smirk-negative, #ff6b6b)',
            marginTop: 2,
          }}
        >
          {error}
        </div>
      )}
    </div>
  );
}

/** The sender's message and the claim-by date of a gift-wrapped tip. The memo
 *  is sender-controlled text, rendered as text only. */
function TipNote({ tip }: { tip: InboxTipItem }) {
  if (!tip.memo && !tip.expiresAt) return null;
  const expiry = tip.expiresAt ? Date.parse(tip.expiresAt) : NaN;
  const expired = Number.isFinite(expiry) && expiry < Date.now();
  return (
    <div data-testid={`tip-note-${tip.tipId}`} style={{ fontSize: 14, lineHeight: 1.4, overflowWrap: 'anywhere' }}>
      {tip.memo && <div style={{ fontStyle: 'italic' }}>“{tip.memo}”</div>}
      {Number.isFinite(expiry) && (
        <div style={{ fontSize: 14, color: expired ? 'var(--smirk-warning, #d8a14d)' : 'var(--smirk-fg-muted)' }}>
          {expired
            ? 'Past its claim-by date: the sender may take it back, so claim it soon.'
            : `Claim by ${new Date(expiry).toLocaleDateString()}`}
        </div>
      )}
    </div>
  );
}

function TipPendingRow({ tip }: { tip: InboxTipItem }) {
  const progress = Math.min(
    1,
    tip.fundingConfirmations / Math.max(1, tip.confirmationsRequired),
  );
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '10px 12px',
        background: 'var(--smirk-bg-elevated, rgba(255,255,255,0.03))',
        border: '1px solid var(--smirk-border)',
        borderRadius: 8,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span style={{ fontSize: 16, fontWeight: 600 }}>
          {formatAmountWithTicker(tip.amountAtomic, tip.assetId)}
        </span>
        <span style={{ fontSize: 14, color: 'var(--smirk-fg-muted)' }}>
          {tip.fundingConfirmations} / {tip.confirmationsRequired} confs
        </span>
      </div>
      <div
        style={{
          fontSize: 14,
          color: 'var(--smirk-fg-muted)',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {tip.senderDisplay ? `from ${tip.senderDisplay}` : 'from anonymous'} ·{' '}
        {timeAgo(tip.createdAt)}
      </div>
      <TipNote tip={tip} />
      <div
        style={{
          height: 4,
          background: 'var(--smirk-bg-sunken, rgba(255,255,255,0.06))',
          borderRadius: 2,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: `${Math.round(progress * 100)}%`,
            height: '100%',
            background: 'var(--smirk-accent)',
            transition: 'width 0.3s ease',
          }}
        />
      </div>
    </div>
  );
}

function EmptyHint({ children }: { children: ComponentChildren }) {
  return (
    <div
      style={{
        fontSize: 14,
        color: 'var(--smirk-fg-muted)',
        padding: '8px 12px',
        background: 'rgba(255,255,255,0.02)',
        border: '1px dashed var(--smirk-border)',
        borderRadius: 6,
      }}
    >
      {children}
    </div>
  );
}

function timeAgo(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const secs = Math.max(1, Math.floor((Date.now() - t) / 1000));
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

/**
 * Bucket a slatepack relay row by age:
 *   - `fresh`    (< 1h): normal styling.
 *   - `stale`    (≥ 1h, < 24h): yellow border + "Stale" pill. The
 *                counterparty has gone quiet for an hour.
 *   - `expiring` (≥ 24h): red border + "Expiring" pill, dimmed. The
 *                backend drops the row at 7d; this is just a visual
 *                signal that the user might want to chase the
 *                counterparty or cancel manually.
 * Purely informational: nothing is auto-dropped here.
 */
function ageBucket(iso: string): 'fresh' | 'stale' | 'expiring' {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return 'fresh';
  const ms = Date.now() - t;
  const HOUR = 60 * 60 * 1000;
  if (ms >= 24 * HOUR) return 'expiring';
  if (ms >= HOUR) return 'stale';
  return 'fresh';
}
