import { atomicToText } from '../format';
import {linkedOfferSummary,parseLinkedOffer,type LinkedOffer} from '../linked-basicswap-offer';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Button } from '@smirk/ui';
import { DESKTOP_LINK_KEY, readDesktopLink, type DesktopLink } from '../../desktop-link-state';
import { DesktopLinkSetupError, desktopLinkAction, forgetDesktopLink, pairingCode, startDesktopLink, supportsDesktopLink } from '../desktop-link';
import { canHostOnboarding, openOnboardingTab } from '../onboarding-surface';

export function StartDesktopLink({ assertEmpty }: { assertEmpty: () => Promise<void> }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!supportsDesktopLink()) return null;
  async function begin() {
    setBusy(true);
    setError('');
    try {
      if (!await chrome.permissions.request({ permissions: ['nativeMessaging'] })) {
        setError('Allow browser access to link Desktop, or choose a local wallet.');
        return;
      }
      await startDesktopLink(assertEmpty);
      // Newly granted native APIs may appear only in a fresh extension page.
      // The pending pairing code is already saved, so this resumes the same link.
      if (typeof chrome.runtime.connectNative !== 'function') window.location.reload();
    } catch (cause) {
      setError(cause instanceof DesktopLinkSetupError ? cause.message : 'Couldn’t start pairing. Reopen the extension and try again.');
    } finally { setBusy(false); }
  }
  return <div>
    <Button variant="secondary" testid="start-desktop-link" disabled={busy} onClick={() => void begin()}>Link to Smirk Desktop</Button>
    <p style={{ margin: '4px 0 0', fontSize: 14 }}>Use your desktop wallet. Your keys stay in Desktop.</p>
    {error && <p role="alert">{error}</p>}
  </div>;
}

function LinkScreen({ link }: { link: DesktopLink }) {
  const [pairWithTor, setPairWithTor] = useState(false);
  const [code, setCode] = useState('');
  const [status, setStatus] = useState('');
  const [receiveAddress, setReceiveAddress] = useState('');
  const [error, setError] = useState('');
  const [offer,setOffer]=useState<LinkedOffer|null>(null);
  const [recipient, setRecipient] = useState('');
  const [amountSats, setAmountSats] = useState('');
  const [busy, setBusy] = useState(false);
  const [forget, setForget] = useState(false);
  const current = useRef<AbortController | null>(null);
  useEffect(() => {
    let alive = true;
    if (link.stage === 'pending') void pairingCode().then(value => { if (alive) setCode(value); },
      () => { if (alive) setError('The browser link credential is missing. Remove this link and revoke it in Desktop.'); });
    return () => { alive = false; };
  }, [link.stage]);
  useEffect(() => () => { current.current?.abort(); }, []);
  function run(action: Parameters<typeof desktopLinkAction>[0],offerInput?:string) {
    if (current.current) return;
    const request = new AbortController();
    current.current = request;
    setBusy(true); setError(''); setStatus(''); setReceiveAddress('');
    void desktopLinkAction(action, request.signal, action === 'openBtcPaymentDraft' ? { recipient: recipient.trim(), amountSats: amountSats.trim() } : undefined,offerInput).then(value => {
      if (!request.signal.aborted) {
        if(action==='readSwapOffer') {
          setOffer(value ? parseLinkedOffer(value,Math.floor(Date.now()/1000)) : null);
          if(!value)setStatus('In Desktop, open peer offers and choose Find offers.');
        }
        else if (action === 'receivePrimaryBtc') setReceiveAddress(value);
        else {
          setStatus(value);
          if (action === 'openBtcPaymentDraft') { setRecipient(''); setAmountSats(''); }
        }
      }
    }).catch(reason => {
      if (action==='readSwapOffer' || action==='reviewSwapOffer') setOffer(null);
      if (!request.signal.aborted) {
        const message = reason instanceof Error ? reason.message : 'Desktop request failed.';
        setError(action === 'openBtcPaymentDraft'
          ? message + ' Check for an open draft in Desktop before trying again.'
          : message);
      }
    }).finally(() => { if (!request.signal.aborted) { current.current = null; setBusy(false); } });
  }
  return <main class="linked-wallet" data-testid="keyless-desktop-screen">
    <h1>{link.stage === 'pending' ? 'Pair with Desktop' : 'Desktop wallet'}</h1>
    {link.stage === 'paired' && <section aria-label="Desktop connection">
      <p>{link.requireTor ? 'Paired · Tor required' : 'Paired · Desktop network'}</p>
      <p>Keys stay in Desktop. Review and approve payments there.</p>
      {canHostOnboarding() && <Button variant="secondary" disabled={busy} onClick={() => run('status')}>Check connection</Button>}
    </section>}
    {busy && <p role="status">Waiting for Desktop…</p>}
    {status && <p role="status" style={{whiteSpace:'pre-line', overflowWrap:'anywhere'}}>{status}</p>}
    {error && <p role="alert">{error}</p>}
    {link.stage === 'pending' && <><p>In Desktop, open Connections and choose Enable pairing. Approve only if the codes match.</p>
      {code && <p>Pairing code <strong data-testid="desktop-link-code">{code}</strong></p>}</>}
    {canHostOnboarding() ? <>
      {link.stage === 'pending' && <>
        <label><input type="checkbox" checked={pairWithTor} disabled={busy} onChange={e => setPairWithTor(e.currentTarget.checked)} /> Require Desktop Tor</label>
        <Button disabled={busy || !code} onClick={() => run(pairWithTor ? 'pairTor' : 'pair')}>Request desktop approval</Button>
      </>}
      {link.stage === 'paired' && <Button disabled={busy} onClick={() => run('receivePrimaryBtc')}>Show Bitcoin receive address</Button>}
    {receiveAddress && <p>Primary Bitcoin receive address<br/><code style={{ overflowWrap: 'anywhere' }}>{receiveAddress}</code><br/>Desktop reuses this address for primary BTC receipts.</p>}
    {!receiveAddress && link.address && <p>Last verified desktop BTC address<br/><code style={{ overflowWrap: 'anywhere' }}>{link.address}</code></p>}
      {link.stage === 'paired' && <details>
        <summary>Prepare a Bitcoin payment</summary>
        <form onSubmit={event => { event.preventDefault(); run('openBtcPaymentDraft'); }}>
          <label>Recipient BTC address<input required value={recipient} disabled={busy} onInput={event => setRecipient(event.currentTarget.value)} /></label>
          <label>Amount in satoshis<input required inputMode="numeric" value={amountSats} disabled={busy} onInput={event => setAmountSats(event.currentTarget.value)} /></label>
          <button type="submit" disabled={busy}>Open payment draft in Desktop</button>
        </form>
      </details>}
      {link.stage === 'paired' && <details><summary>BasicSwap offers</summary>
        <Button disabled={busy} onClick={()=>run('readSwapOffer',offer?.digest)}>{offer?'Next offer':'Show Desktop offers'}</Button>
        {offer && <article>
          <p>{linkedOfferSummary(offer)}</p>
          <p>Expires {new Date(Number(offer.expires)*1000).toLocaleString()}</p>
          <details><summary>Offer details</summary><p>Minimum bid {atomicToText(offer.minimum,offer.receive)} {offer.receive.toUpperCase()}</p><p>Offer ID <code style={{overflowWrap:'anywhere'}}>{offer.offerId}</code></p></details>
          <Button disabled={busy||Number(offer.expires)<=Date.now()/1000} onClick={()=>run('reviewSwapOffer',JSON.stringify(offer))}>Review this offer in Desktop</Button>
        </article>}
      </details>}
      {link.stage === 'paired' && <Button variant="secondary" disabled={busy} onClick={() => run('openSwap')}>Open swaps in Desktop</Button>}
      {link.stage === 'paired' && <details>
        <summary>{link.requireTor ? 'Network · Desktop Tor required' : 'Network'}</summary>
        <Button variant="secondary" disabled={busy} onClick={() => run(link.requireTor ? 'useDesktopNetwork' : 'requireTor')}>
          {link.requireTor ? 'Use Desktop network setting' : 'Require Desktop Tor'}
        </Button>
        <p>Read through Desktop Tor</p>
        <Button variant="secondary" disabled={busy} onClick={() => run('readTorMarket')}>Market prices</Button>
        <Button variant="secondary" disabled={busy} onClick={() => run('readTorFeed')}>Public relay notes</Button>
      </details>}
    </> : <Button onClick={() => { void openOnboardingTab().catch(() => setError('Open the wallet in a browser tab to continue.')); }}>Open link in a tab</Button>}
    {link.stage === 'revoking' && <p>Revocation is pending. Open Desktop and retry.</p>}
    <details class="linked-wallet-management" open={link.stage === 'revoking' || undefined}>
      <summary>Manage desktop link</summary>
      {canHostOnboarding() && link.stage === 'pending' && <Button variant="secondary" disabled={busy} onClick={() => run('status')}>Reconnect to Desktop</Button>}
      {canHostOnboarding() && link.stage === 'paired' && <Button variant="secondary" disabled={busy} onClick={() => run('signProof')}>Verify desktop BTC address</Button>}
    <Button variant="secondary" disabled={busy} onClick={() => run('revoke')}>
      {link.stage === 'revoking' ? 'Retry desktop revocation' : 'Revoke desktop link'}
    </Button>
    {forget ? <><p>Removing this browser copy cannot revoke a desktop grant while Desktop is offline. Remove the browser in Desktop too.</p>
      <Button disabled={busy} onClick={() => { void forgetDesktopLink().catch(() => setError('The browser link could not be removed.')); }}>Confirm removal from browser</Button>
      <Button variant="secondary" onClick={() => setForget(false)}>Cancel</Button></>
      : <Button variant="secondary" disabled={busy} onClick={() => setForget(true)}>Remove from this browser only</Button>}
    </details>
  </main>;
}

export function DesktopLinkGate({ children }: { children: ComponentChildren }) {
  const [link, setLink] = useState<DesktopLink | null | 'loading' | 'error'>('loading');
  useEffect(() => {
    let revision = 0;
    const refresh = () => {
      const expected = ++revision;
      void readDesktopLink().then(value => { if (revision === expected) setLink(value); },
        () => { if (revision === expected) setLink('error'); });
    };
    const changed = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && DESKTOP_LINK_KEY in changes) refresh();
    };
    chrome.storage.onChanged.addListener(changed);
    refresh();
    return () => { revision++; chrome.storage.onChanged.removeListener(changed); };
  }, []);
  if (link === 'loading') return <p role="status">Opening wallet…</p>;
  if (link === 'error') return <p role="alert">The browser wallet mode could not be read. Reopen the extension.</p>;
  return link ? <LinkScreen link={link} /> : <>{children}</>;
}
