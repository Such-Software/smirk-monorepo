import { createContext, type ComponentChildren } from 'preact';
import { useContext, useRef, useState } from 'preact/hooks';
import { encodeNpub, hexToBytes, isNostrRecipientKey, shortNpub } from '@smirk/core';
import { useRoute, type TipRecipient } from '@smirk/ui';

interface Intent {
  id: string;
  origin: string;
  recipient?: TipRecipient;
  asset?: string;
}
interface PaymentContext {
  intent?: Intent;
  open: (target: Pick<Intent, 'recipient' | 'asset'>) => void;
}
const Payment = createContext<PaymentContext | null>(null);
export const useSocialPay = () => useContext(Payment);

// A route may survive restart or be mirrored into another window. Only its
// random ID travels with it. No author, DM, event ID or handle enters storage.
export function SocialPayProvider({ children, enabled }: { children: ComponentChildren; enabled: boolean }) {
  const { route, navigate } = useRoute();
  const [intent, setIntent] = useState<Intent>();
  const navigating = useRef(false);
  const [failed, setFailed] = useState(false);
  const open: PaymentContext['open'] = target => {
    if (!enabled || navigating.current) return;
    navigating.current = true;
    const next = { id: crypto.randomUUID(), origin: route.current, ...target };
    setFailed(false);
    setIntent(next);
    void navigate('home/pay', { id: next.id }).catch(() => {
      setIntent(undefined);
      setFailed(true);
    }).finally(() => { navigating.current = false; });
  };
  const matched = intent && route.current === 'home/pay' && route.params?.id === intent.id;
  return <Payment.Provider value={enabled ? { open, ...(matched ? { intent } : {}) } : null}>
    {failed && <p role="alert">Couldn’t open payment. Try again.</p>}
    {children}
  </Payment.Provider>;
}

export function PayByKey({ pubkeyHex }: { pubkeyHex: string }) {
  const payment = useSocialPay();
  if (!payment || !isNostrRecipientKey(pubkeyHex)) return null;
  const npub = encodeNpub(hexToBytes(pubkeyHex));
  const display = shortNpub(npub);
  return <button type="button" class="inbox-secondary" data-testid="pay-by-key"
    style={{ minHeight: 44, minWidth: 52, paddingInline: 12, fontWeight: 600, cursor: 'pointer' }}
    aria-label={`Pay ${display}`}
    onClick={() => payment.open({ recipient: { pubkeyHex, npub, display } })}>Pay</button>;
}
