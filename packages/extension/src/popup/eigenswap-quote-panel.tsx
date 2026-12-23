import { useEffect, useRef, useState } from 'preact/hooks';
import type { EigenCheckpointReader, EigenFolderStatus, SavedEigenTrade } from './eigenswap-checkpoint';
import { EigenProgress, EigenReview, EigenSteps, EigenSummary, lockCostRate, useEigenSettlement } from './eigenswap-journey';
import { eigenSetupNetwork, submitEigenSetup, type EigenFinalReview } from './eigenswap-setup';
import { isOperationCanceled } from './operation-cancellation';
import { atomicToText, parseAmount } from './format';

export interface EigenQuote {
  makerPeer: string;
  priceSatPerXmr: string;
  minSat: string;
  maxSat: string;
  depositRatio: string;
}

type QuoteReader = (address: string, peer: string) => Promise<EigenQuote>;
let desktopReader: QuoteReader | undefined;

export function installEigenQuoteReader(reader: QuoteReader): void {
  desktopReader = reader;
}

export function hasEigenQuotes() { return !!desktopReader; }

export function quoteError(error: unknown): string {
  if (error === 'tor-not-ready') return 'Wait for Tor to connect before checking the maker.';
  if (error === 'eigen-connect-failed') return 'Could not connect to the maker over Tor. Check again later.';
  if (error === 'eigen-quote-failed') return 'Connected to the maker, but no quote came back.';
  if (error === 'tor-off' || error === 'eigen-tor-unavailable') return 'Turn on Tor in Settings to check this quote.';
  if (error === 'eigen-invalid-maker') return 'Check the maker address and peer ID.';
  if (error === 'eigen-quote-busy') return 'Another request is running. Wait for it to finish.';
  if (error === 'eigen-no-offer') return 'This maker has no compatible offer right now.';
  return 'Could not read a quote over Tor. Check Tor status and the maker details.';
}

function satsPerVbyte(value: string): string {
  const rate = BigInt(value);
  const fraction = (rate % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return String(rate / 1000n) + (fraction ? '.' + fraction : '');
}

// Only use these before final approval. A signed or uncertain lock always takes priority.
export function setupError(cause: unknown): string {
  if (typeof cause === 'string') {
    const rate = /^eigen-fee-rate-([0-9]{1,20})-([0-9]{1,20})-([0-9]{1,20})$/.exec(cause);
    if (rate) {
      const [offer, min, max] = rate.slice(1).map(satsPerVbyte);
      return `Maker fee rate ${offer} sat/vB. Wallet accepts ${min}–${max} sat/vB. No input proofs were sent.`;
    }
    const path = /^eigen-fee-path-([0-9]{1,20})-([0-9]{1,20})$/.exec(cause);
    if (path) return `One swap path costs ${path[1]} sat. Wallet limit ${path[2]} sat. No input proofs were sent.`;
  }
  switch (cause) {
    case 'eigen-connect-failed':
    case 'eigen-quote-failed':
    case 'eigen-quote-busy':
    case 'eigen-tor-unavailable':
    case 'tor-not-ready':
    case 'tor-off': return quoteError(cause);
    case 'eigen-chain-source-unavailable': return 'Could not verify the wallet server’s chains. Check the server and Tor.';
    case 'eigen-monitor-api-unavailable':
    case 'eigen-settlement-api-unavailable': return 'This server cannot monitor and settle this swap. Update the server before funding.';
    case 'eigen-chain-profile-mismatch': return 'The server’s chains could not be verified for this network.';
    case 'backend-changed':
    case 'no-canonical-backend': return 'Check the selected wallet server before starting a swap.';
    case 'eigen-wallet-auth-required': return 'Unlock your wallet and reconnect to the server.';
    case 'eigenswap-setup-id-unavailable': return 'Could not save a new swap ID. Check wallet storage.';
    case 'eigen-invalid-order': return 'The wallet refused the setup terms. No input proofs were sent.';
    case 'eigen-quote-changed': return 'The maker changed the terms. Check the quote again.';
    case 'eigen-setup-price': return 'The offer fell below your quote. No input proofs were sent.';
    case 'eigen-setup-expired': return 'The quote expired before input proofs were sent.';
    case 'eigen-maker-declined': return 'The maker declined setup before input proofs were sent.';
    case 'eigen-fee-multiplier': return 'The maker’s redeem fee multiplier is out of range. No input proofs were sent.';
    case 'eigen-fee-dust': return 'Fees would leave a Bitcoin output too small to spend. No input proofs were sent.';
    case 'eigen-fee-deposit': return 'The refund deposit is outside wallet limits. No input proofs were sent.';
    case 'eigen-fee-amount': return 'The Bitcoin lock amount is invalid. No input proofs were sent.';
    case 'eigen-fee-overflow': return 'The wallet could not calculate these fees safely. No input proofs were sent.';
    case 'eigen-setup-fees': return 'The proposed fees failed the wallet checks. No input proofs were sent.';
    case 'eigen-setup-validation': return 'The swap failed validation before input proofs were sent.';
    case 'eigen-setup-stream': return 'Lost contact during setup before input proofs were sent.';
    case 'eigen-funding-refused': return 'The wallet could not prepare Bitcoin inputs. No input proofs were sent.';
    case 'eigen-stream-after-proofs': return 'Lost contact with the maker. They may have received your input proofs.';
    case 'eigen-refused-after-proofs':
    case 'eigen-setup-aborted': return 'Setup stopped. The maker may have received your input proofs.';
    case 'eigen-commit-unconfirmed': return 'The maker did not confirm. No Bitcoin lock was signed. Request a new quote.';
    case 'eigen-signing-interrupted': return 'Signing was interrupted. Check Saved EigenSwaps before trying again.';
    default: return cause instanceof Error ? cause.message : 'Could not prepare the swap. Check Saved EigenSwaps before trying again.';
  }
}

// Preserve the maker’s exact decimal, including ratios too small for a rounded percentage.
export function depositNotice(ratio: string) {
  if (ratio === '0') return 'No deposit required on refund.';
  if (!/^0\.\d+$/.test(ratio)) return 'Refund deposit ratio · ' + ratio;
  const digits = ratio.slice(2).padEnd(2, '0');
  const fraction = digits.slice(2).replace(/0+$/, '');
  const percent = Number(digits.slice(0, 2)) + (fraction ? '.' + fraction : '') + '%';
  return 'On refund, the maker may keep a deposit of ' + percent + ' of your Bitcoin lock.';
}

export function eigenEstimate(quote: EigenQuote, amount: string, fee: string) {
  const principal = parseAmount('btc', amount);
  const valid = principal !== null && principal > 0n && principal <= BigInt(Number.MAX_SAFE_INTEGER)
    && principal >= BigInt(quote.minSat) && principal <= BigInt(quote.maxSat);
  const xmr = valid ? principal * 1_000_000_000_000n / BigInt(quote.priceSatPerXmr) : 0n;
  const feeValid = /^[1-9][0-9]*$/.test(fee) && Number.isSafeInteger(Number(fee));
  const range = atomicToText(quote.minSat, 'btc') + ' to ' + atomicToText(quote.maxSat, 'btc') + ' BTC';
  // SET-50 lower bound. Desktop checks the actual input count, output sizes
  // and negotiated rate before disclosing ownership proofs to the maker.
  const floor = valid ? (principal < 5000n ? (principal + 4n) / 5n : 1000n) / 2n : 0n;
  const issue = !valid ? 'Enter ' + range + ' with up to 8 decimal places.'
    : principal <= 546n ? 'Lock at least 547 sat.'
    : !xmr || xmr > BigInt(Number.MAX_SAFE_INTEGER) ? 'The quoted amount is outside this wallet’s range.'
    : !feeValid ? 'Enter a positive lock fee in whole satoshis.'
    : BigInt(fee) < floor ? 'The lock fee must be at least ' + floor + ' sat.' : '';
  const total = !issue && principal !== null ? principal + BigInt(fee) : undefined;
  return {principal, xmr, range, issue, total};
}

function BackupReadiness({reader}: { reader: EigenCheckpointReader }) {
  const [folder, setFolder] = useState<EigenFolderStatus>();
  useEffect(() => {
    let current = true;
    if (reader.folder) void reader.folder('status').then(value => {
      if (current) setFolder(value);
    }, () => { if (current) setFolder(undefined); });
    return () => { current = false; };
  }, [reader.walletId]);
  const heading = !reader.folder ? 'External backup unavailable'
    : !folder ? 'Backup folder unverified'
    : folder.needsAttention ? 'Backup folder needs attention'
    : folder.enabled ? 'Backup folder connected' : 'No backup folder selected';
  return <div class="eigen-readiness" data-testid="eigen-readiness">
    <strong>{heading}</strong>
    <span>{reader.folder && (!folder?.enabled || folder.needsAttention) && 'Check Saved EigenSwaps. '}
      Keep this wallet profile. Your seed alone cannot recover a swap.</span>
  </div>;
}

type Decision = {terms: EigenFinalReview; resolve(yes: boolean): void};
type Props = {
  funding?: (() => Promise<string>) | undefined;
  reader?: EigenCheckpointReader | undefined;
  onSaved?: () => void;
  initiallyOpen?: boolean;
};

export function EigenQuotePanel({funding, reader, onSaved, initiallyOpen = false}: Props = {}) {
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const [address, setAddress] = useState('');
  const [peer, setPeer] = useState('');
  const [quote, setQuote] = useState<EigenQuote | null>(null);
  const [amount, setAmount] = useState('');
  const [fee, setFee] = useState('');
  const [decision, setDecision] = useState<Decision | null>(null);
  const [available, setAvailable] = useState<string>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [uncertain, setUncertain] = useState<{id: string; txid: string}>();
  const [order, setOrder] = useState<{id: string; txid: string; initial: Promise<SavedEigenTrade>}>();
  const [open, setOpen] = useState(initiallyOpen);
  const status = useEigenSettlement(reader, order?.id, order?.initial);
  const network = eigenSetupNetwork();
  const readQuote = desktopReader;
  const estimate = quote && eigenEstimate(quote, amount, fee);
  const shortfall = available !== undefined && estimate?.total !== undefined
    ? estimate.total - BigInt(available) : undefined;
  const complete = status?.trade?.terminal && status.trade.stage === 'complete';
  const step = order || uncertain || submitting ? 4 : decision ? 3 : quote ? 2 : 1;
  const heading = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) heading.current?.focus?.();
  }, [step]);
  if (!readQuote) return null;

  async function requestQuote() {
    if (!readQuote || busy || controller.current || uncertain || (order && !complete) || !address.trim() || !peer.trim()) return;
    setAvailable(undefined);
    setBusy('Checking maker over Tor…');
    setError('');
    try {
      const response = await readQuote(address.trim(), peer.trim());
      if (response.makerPeer !== peer.trim() ||
        ![response.priceSatPerXmr, response.minSat, response.maxSat].every(v => /^\d{1,20}$/.test(v)) ||
        BigInt(response.priceSatPerXmr) <= 0n || BigInt(response.maxSat) < BigInt(response.minSat)) {
        throw 'eigen-invalid-maker';
      }
      if (order) {
        setOrder(undefined);
        setFee('');
      }
      setQuote(response);
    } catch (cause) {
      // Keep a receipt visible when a repeat quote fails. Never review
      // a previous quote after a failed refresh.
      if (!order) setQuote(null);
      setError(quoteError(cause));
    } finally { setBusy(''); }
  }

  async function checkFunding() {
    if (!funding || busy) return;
    setBusy('Checking confirmed Bitcoin inputs…');
    setError('');
    setAvailable(undefined);
    try {
      const value = await funding();
      if (!/^\d{1,20}$/.test(value)) throw Error('Invalid funding read');
      setAvailable(value);
    }
    catch { setError('Could not verify available Bitcoin inputs for this wallet.'); }
    finally { setBusy(''); }
  }

  async function review() {
    if (!reader || !quote || !estimate || busy || controller.current || order || uncertain) return;
    if (estimate.issue) { setError(estimate.issue); return; }
    if (shortfall !== undefined && shortfall > 0n) {
      setError('Lower the amount or check wallet funding again.');
      return;
    }
    setError('');
    setBusy('Checking fees and terms with the maker…');
    const abort = new AbortController();
    controller.current = abort;
    // The maker owns the decision window. Network setup must not consume it.
    const signal = abort.signal;
    let approved = false, declined = false;
    let intent: {id: string; txid: string} | undefined;
    try {
      const result = await submitEigenSetup(reader, address.trim(), peer.trim(), quote,
        Number(estimate.principal), Number(fee), signal, terms => new Promise<boolean>(resolve => {
          if (signal.aborted) { resolve(false); return; }
          const cancel = () => { setDecision(null); resolve(false); };
          signal.addEventListener('abort', cancel, {once:true});
          setDecision({terms, resolve(yes) {
            if (approved || declined || signal.aborted) return;
            signal.removeEventListener('abort', cancel);
            approved = yes;
            setSubmitting(yes);
            declined = !yes;
            setDecision(null);
            setBusy(yes ? 'Waiting for approval and maker confirmation…' : 'Canceling order…');
            resolve(yes);
          }});
        }), signed => {
          intent = signed;
          // A route change after signing must not abort the maker acknowledgement.
          controller.current = null;
          setBusy('Saving recovery data before Bitcoin submission…');
        });
      // Start the first native tick even if navigation unmounted the panel.
      // Reuse it when mounted so two settlement passes never race at handoff.
      const initial = reader.resumeOrdinary(result.id);
      void initial.catch(() => {});
      setOrder({...result, initial});
    } catch (cause) {
      if (intent) {
        setUncertain(intent);
        void reader.resumeOrdinary(intent.id).catch(() => {});
        setError('Bitcoin lock signed. Submission is uncertain. Check Saved EigenSwaps before starting another order.');
      } else if (cause === 'eigen-commit-unconfirmed') {
        setError(setupError(cause));
      } else if (approved) {
        setError(isOperationCanceled(cause) ? 'Password confirmation canceled.' :
          'Could not confirm the lock. Check Saved EigenSwaps before trying again.');
      } else if (declined) setError('Order canceled before signing.');
      else if (signal.aborted) setError('Review closed before signing. Check the quote again.');
      else if (typeof cause === 'string' && /^eigen-lock-minimum-[1-9][0-9]{0,15}$/.test(cause)) {
        setError('This lock needs at least ' + cause.slice('eigen-lock-minimum-'.length) + ' sat in fees. Your fee is unchanged.');
      } else setError(setupError(cause));
    } finally {
      setSubmitting(false);

      controller.current = null;
      setDecision(null);
      setBusy('');
    }
  }

  return <details class="native-swap-card eigen" data-testid="eigen-quote" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <EigenSummary/>
    <div class="eigen-stack" tabIndex={-1} ref={heading}>
      <EigenSteps step={step} network={network}/>
      {!quote ? <form class="eigen-stack" onSubmit={event => { event.preventDefault(); void requestQuote(); }}>
        <p>Paste both details from the maker’s listing. Checking a quote moves no funds.</p>
        <div class="eigen-columns">
          <label>Maker multiaddress<input value={address} data-testid="eigen-address" maxLength={512} placeholder="/onion3/…" spellcheck={false} disabled={!!busy}
            onInput={e => { setAddress(e.currentTarget.value); setError(''); }} required/></label>
          <label>Maker peer ID<input value={peer} data-testid="eigen-peer" maxLength={128} placeholder="12D3KooW…" spellcheck={false} disabled={!!busy}
            onInput={e => { setPeer(e.currentTarget.value); setError(''); }} required/></label>
        </div>
        <button type="submit" class="eigen-primary" data-testid="eigen-check-quote" disabled={!!busy || !address.trim() || !peer.trim()}>Check quote over Tor</button>
      </form> : submitting ? null : order || uncertain ? <>
        {uncertain && <p>Swap ID<code>{uncertain.id}</code>Bitcoin lock<code>{uncertain.txid}</code></p>}
        {order && <>
          {status?.trade && <EigenProgress trade={status.trade} reader={reader}/>}
          {!status?.trade && !status?.error && <p role="status">Bitcoin lock submitted. Checking the saved swap…</p>}
          {status?.error && <p role="alert">{status.error}</p>}
          <details><summary>Transaction details</summary>
            <p>Swap ID<code>{order.id}</code>Bitcoin lock<code>{order.txid}</code>Maker<code>{quote.makerPeer}</code></p>
          </details>
          {complete ? <button type="button" data-testid="eigen-repeat" disabled={!!busy}
            onClick={() => void requestQuote()}>Get a fresh quote for this amount</button>
            : <p>After restarting, unlock and check Saved EigenSwaps for {order.id.slice(0, 8)}…{order.id.slice(-4)}.</p>}
        </>}
        {onSaved && <button type="button" onClick={onSaved}>Open saved swaps</button>}
      </> : decision && network ? <EigenReview terms={decision.terms} network={network} maker={quote.makerPeer} decide={decision.resolve}/>
      : estimate && <>
        <div class="eigen-row"><strong>1 XMR = {atomicToText(quote.priceSatPerXmr, 'btc')} BTC</strong>
          <span>Range · {estimate.range}</span></div>
        {reader && network && <>
          <div class="eigen-columns">
            <label>Bitcoin to lock (BTC)<input data-testid="eigen-amount" inputMode="decimal" maxLength={32} value={amount} placeholder="0.00" disabled={!!busy}
              onInput={e => { setAmount(e.currentTarget.value); setError(''); }}/></label>
            <label>Bitcoin lock fee (sat)<input data-testid="eigen-fee" inputMode="numeric" maxLength={16} value={fee} placeholder="Whole satoshis" disabled={!!busy}
              onInput={e => { setFee(e.currentTarget.value); setError(''); }}/></label>
          </div>
          <div class="eigen-columns" role="status">
            <div class="eigen-amount">Total with lock fee
              <strong data-testid="eigen-total">{estimate.total !== undefined ? atomicToText(String(estimate.total), 'btc') + ' BTC' : '—'}</strong>
            </div>
            <div class="eigen-amount">Before XMR sweep fee
              <strong>{estimate.xmr > 0n ? atomicToText(estimate.xmr.toString(), 'xmr') + ' XMR' : 'Enter an amount'}</strong>
            </div>
          </div>
          {estimate.total !== undefined && <div class="eigen-row">With lock fee, before XMR fee
            <strong>{lockCostRate(estimate.total, estimate.xmr)}</strong>
          </div>}
        </>}
        <div>Authenticated maker<code>{quote.makerPeer}</code></div>
        <p>{depositNotice(quote.depositRatio)}</p>
        {reader && network && <BackupReadiness reader={reader} key={reader.walletId}/>}
        {available !== undefined && <div class="eigen-readiness" role="status" data-testid="eigen-available">
          <div class="eigen-row">Last funding check <strong>{atomicToText(available,'btc')} BTC</strong></div>
          {shortfall !== undefined && shortfall > 0n && <strong class="eigen-short">
            Short by {atomicToText(String(shortfall), 'btc')} BTC including the lock fee
          </strong>}
          <span>Up to 25 confirmed, unreserved inputs. Rechecked at review.</span>
        </div>}
        {!reader && network && <p>Fully unlock your wallet to review a swap.</p>}
        {reader && network && <p>Review may share BTC input proofs with the maker. Signing needs your confirmation.</p>}
        <div class="eigen-actions" role="group" aria-label="Quote actions">
          <button type="button" disabled={!!busy} onClick={() => { setQuote(null); setAmount(''); setFee(''); setError(''); }}>Change maker</button>
          <button type="button" data-testid="eigen-refresh" disabled={!!busy} onClick={() => void requestQuote()}>Refresh quote</button>
          {funding && <button type="button" disabled={!!busy} onClick={() => void checkFunding()}>Check wallet funding</button>}
          {reader && network && <button type="button" class="eigen-primary" data-testid="eigen-review" disabled={!!busy} onClick={() => void review()}>Review swap</button>}
        </div>
      </>}
      {busy && !decision && <p role="status">{busy}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  </details>;
}

export function EigenMakerInventory({read}: {read: () => Promise<string>}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function inspect() {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      setMessage(`${atomicToText(await read(), 'xmr')} XMR in wallet outputs available before fees.`);
    } catch {
      setMessage('Could not verify available Monero outputs. Check the wallet server and any pending XMR payments.');
    } finally { setBusy(false); }
  }
  return <div class="native-swap-card">
    <button type="button" disabled={busy} onClick={() => void inspect()}>
      {busy ? 'Checking Monero outputs…' : 'Check eigenswap maker funds'}
    </button>
    {message && <p role="status">{message}</p>}
  </div>;
}
