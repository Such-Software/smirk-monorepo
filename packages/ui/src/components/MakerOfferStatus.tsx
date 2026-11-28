import {useEffect, useState} from 'preact/hooks';
import {formatClock} from './swap-time';

interface Props {
  phase: string;
  offerExpiresAt?: number | undefined;
  listenUntil?: number | undefined;
  offerDelivery?: 'submitted' | 'unknown' | undefined;
  listening: boolean;
  subscribedRelays?: number | undefined;
  suspended: boolean;
  expired: boolean;
}

/** Recheck the public deadline while an idle wallet is still displaying the offer. */
export function useMakerOfferExpired(offerExpiresAt: number | undefined): boolean {
  const [, tick] = useState(0);
  const expiresAt = offerExpiresAt && Number.isSafeInteger(offerExpiresAt) ? offerExpiresAt * 1000 : 0;
  useEffect(() => {
    const remaining = expiresAt - Date.now();
    if (!expiresAt) return;
    if (remaining <= 0) { tick(value => value + 1); return; }
    const timer = setTimeout(() => tick(value => value + 1), remaining);
    return () => clearTimeout(timer);
  }, [expiresAt]);
  return expiresAt > 0 && Date.now() >= expiresAt;
}

export function MakerOfferStatus({phase, offerExpiresAt, listenUntil, offerDelivery, listening, subscribedRelays, suspended, expired}: Props) {
  const foreground = () => typeof document === 'undefined' || typeof document.hasFocus !== 'function'
    || (document.visibilityState === 'visible' && document.hasFocus());
  const [focused, setFocused] = useState(foreground);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    const check = () => setFocused(foreground());
    window.addEventListener('blur', check); window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    check();
    return () => {
      window.removeEventListener('blur', check); window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  const showingOffer = phase === 'offer-prepared' || phase === 'awaiting-connect';
  const waiting = ['awaiting-connect', 'awaiting-bid', 'awaiting-intent', 'awaiting-msg3'].includes(phase);
  if (!showingOffer && !waiting) return null;

  const publication = expired ? 'Offer expired.' : phase === 'offer-prepared' ? 'Ready to publish.'
    : offerDelivery === 'submitted' ? 'A relay acknowledged your offer.' : 'Offer publication unconfirmed.';
  const listener = suspended ? 'Messaging paused while this window was away.'
    : !focused ? 'Bring this window forward to receive requests.'
    : !listening ? 'Listening is off.' : subscribedRelays && subscribedRelays > 0
    ? `Listening on ${subscribedRelays} ${subscribedRelays === 1 ? 'relay' : 'relays'}.` : 'Waiting for a relay to confirm the subscription.';
  return <div>
    <p role="status" data-testid="maker-offer-status">
      {showingOffer && publication + ' '}
      {showingOffer && offerExpiresAt && !expired && `Expires at ${formatClock(offerExpiresAt)}. `}
      {showingOffer && expired ? 'Close this offer to create a new one.' : waiting && listener}
    </p>
    {phase === 'awaiting-connect' && listening && !expired && listenUntil && offerExpiresAt && listenUntil < offerExpiresAt &&
      <p>Listening ends at {formatClock(listenUntil)}. Select Listen again to keep receiving requests until the offer expires.</p>}
    {phase === 'offer-prepared' && !expired && <small>After publishing, keep this wallet window open and focused to receive bids.</small>}
    {waiting && !expired && focused && !suspended && <small>Keep this wallet window open and focused to receive requests.</small>}
    {phase === 'awaiting-connect' && <details><summary>Offer visibility</summary>
      <p>Peers need a shared BasicSwap Nostr relay to find this offer. A wallet using only SMSG needs a bridge. A relay receipt cannot tell you who saw the offer.</p>
    </details>}
  </div>;
}
