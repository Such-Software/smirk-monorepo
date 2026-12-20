/**
 * Buy premium from the wallet: choose a plan, choose how to pay, pay from
 * this wallet's Send (or at the processor's checkout), then redeem.
 *
 * Until this existed the feed quoted prices and offered no way to pay them.
 *
 * The flow survives the popup closing, which it always does: opening the
 * checkout opens a tab. The invoice is remembered per wallet BEFORE the tab
 * opens. While this screen is open the wallet checks for the payment on its
 * own, on a backing-off schedule that ends an hour after the invoice was
 * minted; "Check now" does the same on demand. Redeeming asks the backend,
 * which asks the processor that minted the invoice; an unsettled invoice is
 * simply not yet redeemable and stays so, so retrying is always safe.
 *
 * When the invoice lists an on-chain destination in a coin this wallet sends,
 * the wallet pays it from Send, filled in (premium-handoff.ts), and the
 * checkout tab is not opened: the checkout's own "pay in wallet" opens a
 * `bitcoin:` link that nothing hands to Smirk. The checkout stays available.
 */

import { openExternal } from '../open-external';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  api,
  planLabel,
  offeredRails,
  isPendingRedeemable,
  isCheckoutUrl,
  walletPayOptions,
  nextPremiumPollDelayMs,
  premiumActivationOutcome,
  type PremiumCapability,
  type PendingPremiumInvoice,
} from '@smirk/core';
import { CopyableNpub } from '@smirk/ui';

import {
  loadPendingPremium,
  savePendingPremium,
  clearPendingPremium,
} from '../premium-pending';
import { openPremiumPaymentInSend } from '../premium-handoff';
import { store, walletKeystore } from '../singletons';
import { confirmAction, useActionDialogScope } from '../action-dialog';

const muted = { fontSize: 12, opacity: 0.65, lineHeight: 1.5 } as const;

const button = (enabled: boolean) =>
  ({
    padding: '6px 12px',
    borderRadius: 8,
    border: 'none',
    cursor: enabled ? 'pointer' : 'default',
    background: 'var(--smirk-accent)',
    color: 'var(--smirk-accent-fg, #fff)',
    fontWeight: 600,
    fontSize: 13,
    opacity: enabled ? 1 : 0.5,
  }) as const;

const choice = (selected: boolean) =>
  ({
    padding: '5px 10px',
    borderRadius: 8,
    border: `1px solid ${selected ? 'var(--smirk-accent)' : 'var(--smirk-border)'}`,
    background: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    fontSize: 12,
    fontWeight: selected ? 600 : 400,
  }) as const;

export function PremiumPurchase({
  premium,
  fingerprint,
  onActivated,
}: {
  premium: PremiumCapability;
  fingerprint: string | undefined;
  /** Called once premium is active, so the caller can re-read posting rights. */
  onActivated: () => void;
}) {
  const plan = premium.plans?.[0];
  const rails = offeredRails(premium.rails);
  const apiBase = api.getBaseUrl();

  const planId = plan?.id;
  const [railIdx, setRailIdx] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState<PendingPremiumInvoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  /** Automatic checking: running, over (the hour is up), or ended because the
   *  invoice can never activate. */
  const [auto, setAuto] = useState<'running' | 'over' | 'final'>('running');
  const [lastChecked, setLastChecked] = useState<number | null>(null);
  const [pollTick, setPollTick] = useState(0);
  const checking = useRef(false);
  const actionDialog = useActionDialogScope(fingerprint, apiBase, pending);
  const assertDialogCurrent = () => {
    if (!actionDialog.isCurrent()) throw new Error('The invoice or wallet changed while confirmation was open.');
  };

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setPending(null);
    void loadPendingPremium(fingerprint).then((p) => {
      if (cancelled) return;
      if (p && !isPendingRedeemable(p, apiBase, Date.now())) {
        setMessage({ tone: 'error', text: 'A saved invoice needs its original server and the correct device time.' });
        return;
      }
      setPending(p);
      setLoaded(true);
    }).catch(() => {
      if (!cancelled) setMessage({ tone: 'error', text: 'Cannot read saved invoices. Reopen the wallet before paying.' });
    });
    return () => {
      cancelled = true;
    };
  }, [fingerprint, apiBase]);


  const pay = async () => {
    const rail = rails[railIdx];
    if (!loaded || pending || busy || !planId || !rail) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await api.createPremiumInvoice(planId, rail.id ?? undefined);
      if (!r.data) {
        setMessage({ tone: 'error', text: r.error ?? 'Could not create an invoice. Try again.' });
        return;
      }
      const p: PendingPremiumInvoice = {
        invoiceId: r.data.invoice_id,
        planId,
        rail: rail.id,
        payTo: r.data.pay_to,
        payOptions: walletPayOptions(r.data.pay_options),
        apiBase,
        createdAt: Date.now(),
      };
      // Remember it BEFORE opening the checkout: opening a tab closes this popup.
      assertDialogCurrent();
      try {
        await savePendingPremium(fingerprint, p);
      } catch {
        setMessage({ tone: 'error', text: 'Could not save the invoice. Checkout stayed closed. Reopen the wallet to check.' });
        setLoaded(false);
        return;
      }
      assertDialogCurrent();
      setPending(p);
      // Payable from this wallet: offer Send rather than leaving for a page
      // whose wallet button cannot reach Smirk.
      if (!p.payOptions?.length && isCheckoutUrl(p.payTo)) void openExternal(p.payTo);
    } catch {
      setMessage({ tone: 'error', text: 'Could not reach the server. Try again.' });
    } finally {
      setBusy(false);
    }
  };

  /** One activation attempt. Automatic attempts stay quiet while the payment
   *  is merely unconfirmed; a manual one always reports. */
  const check = async (automatic: boolean) => {
    if (!pending || checking.current) return;
    checking.current = true;
    if (!automatic) setBusy(true);
    if (!automatic) setMessage(null);
    try {
      const r = await api.activatePremium(pending.invoiceId);
      assertDialogCurrent();
      setLastChecked(Date.now());
      if (r.data?.active) {
        await clearPendingPremium(fingerprint, pending);
        setPending(null);
        setMessage({ tone: 'info', text: 'Premium is active. You can post now.' });
        onActivated();
      } else if (premiumActivationOutcome(r.error) === 'final') {
        setAuto('final');
        setMessage({ tone: 'error', text: r.error ?? 'This invoice cannot be used.' });
      } else if (!automatic) {
        // Not settled yet is the common case, and the server says so in words.
        setMessage({ tone: 'info', text: r.error ?? 'Payment not confirmed yet. Try again shortly.' });
      }
    } catch {
      if (!automatic) setMessage({ tone: 'error', text: 'Could not reach the server. Try again.' });
    } finally {
      checking.current = false;
      if (!automatic) setBusy(false);
      setPollTick((t) => t + 1);
    }
  };

  // Check for the payment on a backing-off schedule while this screen is open.
  useEffect(() => {
    if (!pending || auto === 'final') return;
    const delay = nextPremiumPollDelayMs(pending.createdAt, Date.now());
    if (delay === null) {
      setAuto('over');
      return;
    }
    setAuto('running');
    const timer = setTimeout(() => void check(true), delay);
    return () => clearTimeout(timer);
    // pollTick re-arms the timer after every attempt, manual or automatic.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending?.invoiceId, pollTick, auto === 'final']);

  /** Open Send on one of the invoice's destinations. The invoice stays
   *  remembered, so coming back here still checks for and redeems it. */
  const payFromWallet = async (index: number) => {
    const option = pending?.payOptions?.[index];
    if (!option) return;
    setMessage(null);
    try {
      const capturedWallet = await walletKeystore.getState();
      const assertCaptured = () => {
        assertDialogCurrent();
        if (capturedWallet.kind !== 'unlocked' || capturedWallet.wallet.fingerprint !== fingerprint) throw new Error('Unlock this wallet before opening its payment.');
        walletKeystore.assertUnlockedWallet(capturedWallet.wallet);
      };
      const handoff = await openPremiumPaymentInSend(store, option, (q) => confirmAction(q, actionDialog.signal), assertCaptured);
      if (handoff.refusal) setMessage({ tone: 'error', text: handoff.refusal });
    } catch {
      setMessage({ tone: 'error', text: 'Could not open Send. Pay at the checkout instead.' });
    }
  };

  const abandon = async () => {
    if (!pending || checking.current || busy) return;
    setBusy(true);
    try {
      if (!await confirmAction('Forget this invoice? If you already paid, keep it and use Check now to activate Premium.', actionDialog.signal)) return;
      assertDialogCurrent();
      if (checking.current) throw new Error('Check in progress.');
      await clearPendingPremium(fingerprint, pending);
      setPending(null);
      setMessage(null);
      setAuto('running');
      setLastChecked(null);
    } catch {
      setMessage({ tone: 'error', text: 'Could not forget this invoice. Reopen the wallet to check its status.' });
    } finally {
      setBusy(false);
    }
  };

  const autoStatus =
    auto === 'running'
      ? `Checking for your payment automatically${
          lastChecked ? `; last checked ${new Date(lastChecked).toLocaleTimeString()}` : ''
        }.`
      : auto === 'over'
        ? 'Automatic checking has stopped. Use Check now once your payment has confirmed.'
        : null;

  if (!plan && !pending) return null;

  return (
    <div data-testid="premium-purchase" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {pending ? (
        <>
          <p style={{ ...muted, margin: 0 }}>
            {pending.payOptions?.length ? 'Pay from this wallet, or at the checkout.' : 'Finish paying at the checkout.'}{' '}
            Confirmation can take a few minutes for on-chain payments; keep this screen open and
            premium turns on by itself.
          </p>
          {pending.payOptions?.length ? (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {pending.payOptions.map((o, i) => (
                <button
                  key={o.assetId}
                  type="button"
                  data-testid={`premium-pay-wallet-${o.assetId}`}
                  onClick={() => void payFromWallet(i)}
                  style={button(true)}
                >
                  Pay {o.amount} {o.assetId.toUpperCase()} from this wallet
                </button>
              ))}
            </div>
          ) : null}
          {autoStatus ? (
            <p style={{ ...muted, margin: 0 }} data-testid="premium-auto-status" aria-live="polite">
              {autoStatus}
            </p>
          ) : null}
          {isCheckoutUrl(pending.payTo) ? (
            <a
              href={pending.payTo}
              target="_blank"
              rel="noopener noreferrer"
              style={{ ...muted, opacity: 1, color: 'var(--smirk-accent)' }}
              data-testid="premium-checkout-link"
            >
              {pending.payOptions?.length ? 'Pay at the checkout instead' : 'Open the checkout again'}
            </a>
          ) : (
            <span style={muted}>
              Pay to <CopyableNpub value={pending.payTo} label="address" />
            </span>
          )}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              data-testid="premium-redeem"
              disabled={busy}
              onClick={() => void check(false)}
              style={button(!busy)}
            >
              {busy ? 'Checking…' : 'Check now'}
            </button>
            <button
              type="button"
              data-testid="premium-abandon"
              disabled={busy}
              onClick={() => void abandon()}
              style={{ ...choice(false), border: 'none', opacity: 0.7 }}
            >
              Start over
            </button>
          </div>
        </>
      ) : (
        <>
          <p data-testid={`premium-plan-${plan!.id}`} style={{ margin: 0 }}>
            {planLabel(plan!, premium.currency)}
          </p>
          {rails.length > 1 ? (
            <div
              role="radiogroup"
              aria-label="Pay with"
              style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}
            >
              <span style={muted}>Pay with</span>
              {rails.map((r, i) => (
                <button
                  key={r.id ?? 'default'}
                  type="button"
                  role="radio"
                  aria-checked={i === railIdx}
                  data-testid={`premium-rail-${r.id ?? 'default'}`}
                  onClick={() => setRailIdx(i)}
                  style={choice(i === railIdx)}
                >
                  {r.label}
                </button>
              ))}
            </div>
          ) : rails[0]?.id ? (
            <span style={muted} data-testid="premium-rail-single">
              Pays in {rails[0].label}
            </span>
          ) : null}
          <div>
            <button
              type="button"
              data-testid="premium-buy"
              disabled={busy || !loaded || !planId}
              onClick={() => void pay()}
              style={button(!busy && !!planId)}
            >
              {busy ? 'Creating invoice…' : 'Unlock community posting'}
            </button>
          </div>
        </>
      )}
      {message ? (
        <p
          data-testid="premium-message"
          style={{
            ...muted,
            margin: 0,
            opacity: 1,
            color: message.tone === 'error' ? 'var(--smirk-negative)' : 'inherit',
          }}
        >
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
