import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from './Button';
import { formatAmountWithTicker } from '../format';
import { localSwapObservationText, type LocalSwapPeerObservation } from '../local-swap-observation';

export type LocalSwapOperation = 'publish' | 'take' | 'accept';
export interface LocalSwapView {
  caseId: string;
  reviewId: string;
  walletFingerprint: string;
  peerAddress: string;
  network: 'mainnet';
  backend: string;
  side: 'maker' | 'taker';
  give: { assetId: 'ltc' | 'wow'; atoms: string };
  receive: { assetId: 'ltc' | 'wow'; atoms: string };
  exposure: { ltc: string; wow: string };
  feeRateLimits: { ltc: string; wow: string };
  selectedFeeRates?: { ltc: string; wow: string };
  validUntil: number;
  admissionValidUntil: number;
  control: 'authoring' | 'recovery_only' | 'quarantined' | 'disabled';
  offerId?: string;
  bidId?: string;
  peerReport: 'pending' | 'settled' | 'refunded' | 'compensated' | 'unknown';
  peerObservation?: LocalSwapPeerObservation;
}

/** Native custody owns admission, persistence and every command check. */
export interface LocalSwapHandlers {
  open(): Promise<LocalSwapView>;
  command(binding: LocalSwapBinding, operation: LocalSwapOperation, identifier?: string): Promise<LocalSwapView>;
  refresh(binding: LocalSwapBinding, bidId: string): Promise<LocalSwapView>;
}
export interface LocalSwapBinding { caseId: string; reviewId: string }
const identifier = (value: string): boolean => /^[0-9a-f]{56}$/.test(value);
const nativeAmount = (value: string): boolean => typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value) <= 0xffff_ffff_ffff_ffffn;
const positive = (value: string): boolean => nativeAmount(value) && value !== '0';
const exactAmount = (value: { assetId: 'ltc' | 'wow'; atoms: string }): string =>
  nativeAmount(value.atoms) ? formatAmountWithTicker(BigInt(value.atoms), value.assetId) : 'Unknown';

const timestamp = (value: number): boolean => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000;
export const localSwapExpiryText = (value: number): string => timestamp(value) ? new Date(value * 1000).toISOString() : 'Unknown';

const publicBackend = (value: string): boolean => {
  try {
    const url = new URL(value);
    return value.length <= 512 && url.protocol === 'https:' && !!url.hostname && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
};

/** Presentation readiness only. The native adapter revalidates every request. */
export function localSwapCanSubmit(view: LocalSwapView, operation: LocalSwapOperation, id: string, now: number): boolean {
  if (view.control !== 'authoring' || !timestamp(view.validUntil) || now >= view.validUntil
      || !timestamp(view.admissionValidUntil) || now >= view.admissionValidUntil
      || !/^[0-9a-f]{64}$/.test(view.caseId) || !/^[0-9a-f]{64}$/.test(view.reviewId)
      || !/^[\x21-\x7e]{1,128}$/.test(view.walletFingerprint)
      || !/^[\x21-\x7e]{1,128}$/.test(view.peerAddress) || view.network !== 'mainnet' || !publicBackend(view.backend)
      || view.give.assetId === view.receive.assetId || !positive(view.give.atoms) || !positive(view.receive.atoms)
      || !nativeAmount(view.exposure.ltc) || !nativeAmount(view.exposure.wow)
      || !positive(view.feeRateLimits.ltc) || !positive(view.feeRateLimits.wow)) return false;
  if (BigInt(view.exposure[view.give.assetId]) < BigInt(view.give.atoms)) return false;
  if (operation === 'publish') {
    const rates = view.selectedFeeRates;
    return view.side === 'maker' && !view.offerId && !view.bidId && !!rates
      && positive(rates.ltc) && positive(rates.wow)
      && BigInt(rates.ltc) <= BigInt(view.feeRateLimits.ltc)
      && BigInt(rates.wow) <= BigInt(view.feeRateLimits.wow);
  }
  if (operation === 'take') return view.side === 'taker' && !view.bidId && identifier(id);
  return view.side === 'maker' && !!view.offerId && !view.bidId && identifier(id);
}

const report: Record<LocalSwapView['peerReport'], string> = {
  pending: 'The local engine is processing this swap.',
  settled: 'The peer reports settlement. Independent confirmation and balance reconciliation are pending.',
  refunded: 'The peer reports a refund. Confirm the recovered asset, amount and fees.',
  compensated: 'The peer reports compensation. Confirm the received asset, amount and fees.',
  unknown: 'Swap status needs checking. Keep the local engine and recovery records available.',
};

export function localSwapReportText(value: string): string {
  return Object.hasOwn(report, value) ? report[value as LocalSwapView['peerReport']] : report.unknown;
}

/** Controlled desktop cases use separate local engine wallets. */
export function LocalSwapControl({ handlers, onClose }: { handlers: LocalSwapHandlers; onClose: () => void }) {
  // A new handler owns a new session, even when an earlier handler is reused.
  const ownerRef = useRef({ handlers });
  if (ownerRef.current.handlers !== handlers) ownerRef.current = { handlers };
  const owner = ownerRef.current;
  const [loaded, setLoaded] = useState<{ owner: typeof owner; view: LocalSwapView } | null>(null);
  const [input, setInput] = useState<{ owner: typeof owner; value: string } | null>(null);
  const [consent, setConsent] = useState<{ owner: typeof owner; terms: string } | null>(null);
  const [working, setWorking] = useState<typeof owner | null>(null);
  const [failure, setFailure] = useState<typeof owner | null>(null);
  const pending = useRef(new WeakSet<LocalSwapHandlers>());
  const ambiguous = useRef(new WeakSet<LocalSwapHandlers>());
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const view = loaded?.owner === owner ? loaded.view : null;
  const id = input?.owner === owner ? input.value : '';
  const busy = working === owner || pending.current.has(handlers);
  const failed = failure === owner;
  const uncertain = ambiguous.current.has(handlers);
  useEffect(() => {
    let active = true;
    const current = () => active && ownerRef.current === owner;
    void handlers.open().then((value) => { if (current()) setLoaded({ owner, view: value }); },
      () => { if (current()) setFailure(owner); });
    const timer = setInterval(() => { if (current()) setNow(Math.floor(Date.now() / 1000)); }, 1000);
    return () => { active = false; clearInterval(timer); };
  }, [owner]);
  const operation: LocalSwapOperation = view?.side === 'taker' ? 'take' : view?.offerId ? 'accept' : 'publish';
  const terms = JSON.stringify([view, operation, id]);
  const reviewed = consent?.owner === owner && consent.terms === terms;
  const action = operation === 'publish' ? 'Publish offer' : operation === 'take' ? 'Authorize swap request' : 'Authorize bid acceptance';
  const submit = async () => {
    if (ownerRef.current !== owner || !view || pending.current.has(handlers) || ambiguous.current.has(handlers)
        || !reviewed || !localSwapCanSubmit(view, operation, id, Math.floor(Date.now() / 1000))) return;
    pending.current.add(handlers);
    ambiguous.current.add(handlers);
    setWorking(owner); setFailure(null); setConsent(null);
    try {
      const result = await handlers.command({ caseId: view.caseId, reviewId: view.reviewId }, operation, operation === 'publish' ? undefined : id);
      ambiguous.current.delete(handlers);
      if (ownerRef.current === owner) setLoaded({ owner, view: result });
    } catch { if (ownerRef.current === owner) setFailure(owner); }
    finally {
      pending.current.delete(handlers);
      if (ownerRef.current === owner) setWorking(null);
    }
  };
  const statusBidId = view?.bidId ?? (view?.side === 'maker' && identifier(view.offerId ?? '') ? id : '');
  const refresh = async () => {
    const bidId = statusBidId;
    if (ownerRef.current !== owner || !view || pending.current.has(handlers) || !identifier(bidId)) return;
    pending.current.add(handlers);
    setWorking(owner); setFailure(null); setConsent(null);
    try {
      const result = await handlers.refresh({ caseId: view.caseId, reviewId: view.reviewId }, bidId);
      if (ownerRef.current === owner) setLoaded({ owner, view: result });
    } catch { if (ownerRef.current === owner) setFailure(owner); }
    finally {
      pending.current.delete(handlers);
      if (ownerRef.current === owner) setWorking(null);
    }
  };
  return <section data-testid="local-swap-control" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <h2 style={{ margin: 0 }}>Peer-to-peer</h2>
    <p>Controlled desktop swaps use dedicated wallets in your local BasicSwap engine. Keep the engine running until settlement or recovery is confirmed.</p>
    {failed && <p role="alert" data-testid="local-swap-error">The local operation needs checking. Inspect the retained case before attempting another command.</p>}
    {!view && !failed && <p role="status">Opening the enrolled local case…</p>}
    {view && <>
      <dl data-testid="local-swap-review">
        <dt>Case</dt><dd>{view.caseId}</dd>
        <dt>Review</dt><dd>{view.reviewId}</dd>
        <dt>Network</dt><dd>{view.network}</dd>
        <dt>Wallet</dt><dd>{view.walletFingerprint}</dd>
        <dt>Counterparty messaging address</dt><dd>{view.peerAddress}</dd>
        <dt>New-command approval expires</dt><dd>{localSwapExpiryText(view.validUntil)}</dd>
        <dt>Engine admission expires</dt><dd>{localSwapExpiryText(view.admissionValidUntil)}</dd>
        <dt>Wallet backend</dt><dd>{view.backend}</dd>
        <dt>You give</dt><dd>{exactAmount(view.give)}</dd>
        <dt>You receive</dt><dd>{exactAmount(view.receive)}</dd>
        <dt>Dedicated-wallet exposure</dt><dd>{exactAmount({ assetId: 'ltc', atoms: view.exposure.ltc })}; {exactAmount({ assetId: 'wow', atoms: view.exposure.wow })}</dd>
        <dt>Advertised fee-rate limits</dt><dd>{view.feeRateLimits.ltc} LTC atomic units/kB; {view.feeRateLimits.wow} WOW atomic units/kB</dd>
        {view.side === 'maker' && <>
          <dt>Requested publication fee rates</dt>
          <dd data-testid="local-swap-selected-fees">{view.selectedFeeRates
            ? `${view.selectedFeeRates.ltc} LTC atomic units/kB; ${view.selectedFeeRates.wow} WOW atomic units/kB`
            : 'Not selected. New publication is unavailable.'}</dd>
        </>}
      </dl>
      <p>Approval expiry closes new commands; it does not cancel an offer or refund a funded swap.</p>
      {view.side === 'maker' && view.selectedFeeRates && <p>The engine may choose a different rate for the receiving asset, within the reviewed limit.</p>}
      <p>Rate limits are not a total fee quote. The enrolled case must bound dedicated-wallet funding and recovery fees.</p>
      {view.offerId && <p data-testid="local-swap-offer">Offer: <code>{view.offerId}</code></p>}
      {view.bidId && <p data-testid="local-swap-bid">Bid: <code>{view.bidId}</code></p>}
      <p role="status" aria-live="polite" data-testid="local-swap-progress">{failed && 'Last known report: '}{localSwapReportText(view.peerReport)}</p>
      <p data-testid="local-swap-observation">{localSwapObservationText(view.peerObservation)}</p>
      {(view.control !== 'authoring' || uncertain) && <p data-testid="local-swap-recovery">New commands are closed. Observation and the local engine's existing recovery remain available.</p>}
      {!view.bidId && <>
        {operation !== 'publish' && <label>{operation === 'take' ? 'Offer identifier' : 'Bid identifier'}<input data-testid="local-swap-identifier" value={id} spellcheck={false} autoComplete="off" onInput={(event) => { setInput({ owner, value: event.currentTarget.value.trim() }); setConsent(null); }} /></label>}
        <label><input data-testid="local-swap-consent" type="checkbox" checked={reviewed} disabled={busy || uncertain} onChange={(event) => setConsent(event.currentTarget.checked ? { owner, terms } : null)} />
          {operation === 'publish' ? 'Publish these exact terms. Funding requires a separate bid approval.' : 'Authorize this bounded swap and its documented recovery, using the dedicated local wallets.'}
        </label>
        <Button testid="local-swap-authorize" disabled={!reviewed || busy || uncertain || !localSwapCanSubmit(view, operation, id, now)} onClick={() => void submit()}>{busy ? 'Checking local operation…' : action}</Button>
      </>}
      {view.side === 'taker' && !identifier(view.bidId ?? '') && (uncertain || view.control !== 'authoring') && <p data-testid="local-swap-unknown-bid">The bid identifier is unavailable. Keep the local engine running while this case is reconciled.</p>}
      <Button testid="local-swap-refresh" variant="secondary" disabled={busy || !identifier(statusBidId)} onClick={() => void refresh()}>Check swap status</Button>
    </>}
    <Button testid="local-swap-close" variant="secondary" onClick={onClose}>Close view</Button>
    <p>Closing this view does not cancel a swap or stop the local engine.</p>
  </section>;
}
