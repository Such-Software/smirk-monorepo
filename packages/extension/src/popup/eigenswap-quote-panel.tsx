import { useState } from 'preact/hooks';
import { atomicToText } from './format';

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

function quoteError(error: unknown): string {
  if (error === 'tor-off') return 'Turn on Tor in Settings to check this quote.';
  if (error === 'eigen-invalid-maker') return 'Check the maker address and peer ID.';
  if (error === 'eigen-quote-busy') return 'A quote request is already running.';
  if (error === 'eigen-no-offer') return 'This maker has no compatible offer right now.';
  return 'Could not read a quote over Tor. Check Tor status and the maker details.';
}

export function EigenQuotePanel({funding}: {funding?: (()=>Promise<string>) | undefined} = {}) {
  const [available,setAvailable]=useState<string>();
  const [address, setAddress] = useState('');
  const [peer, setPeer] = useState('');
  const [busy, setBusy] = useState(false);
  const [quote, setQuote] = useState<EigenQuote | null>(null);
  const [error, setError] = useState('');
  const readQuote = desktopReader;
  if (!readQuote) return null;

  async function requestQuote() {
    if (!readQuote || busy || !address.trim() || !peer.trim()) return;
    setAvailable(undefined);
    setBusy(true);
    setQuote(null);
    setError('');
    try {
      setQuote(await readQuote(address.trim(), peer.trim()));
    } catch (cause) {
      setError(quoteError(cause));
    } finally {
      setBusy(false);
    }
  }

  return <details class="native-swap-card">
    <summary>Check an eigenswap quote</summary>
    <form class="native-swap-stack" onSubmit={event => {
      event.preventDefault();
      void requestQuote();
    }}>
      <p>Enter the address and peer ID from your maker listing. Quote inspection uses Tor and cannot start a trade.</p>
      <label>Maker multiaddress<input value={address} maxLength={512} disabled={busy}
        onInput={event => { setAddress(event.currentTarget.value); setQuote(null); setError(''); }} required /></label>
      <label>Maker peer ID<input value={peer} maxLength={128} disabled={busy}
        onInput={event => { setPeer(event.currentTarget.value); setQuote(null); setError(''); }} required /></label>
      <button type="submit" disabled={busy}>{busy ? 'Checking quote…' : 'Check quote'}</button>
      {error && <p role="alert">{error}</p>}
      {quote && <div role="status">
        <p>{atomicToText(quote.priceSatPerXmr, 'btc')} BTC per XMR</p>
        <p>Trade range · {atomicToText(quote.minSat, 'btc')} to {atomicToText(quote.maxSat, 'btc')} BTC</p>
        <p>Refund deposit ratio · {quote.depositRatio}</p>
        {funding && <button type="button" disabled={busy} onClick={async ()=>{
          setBusy(true);setError('');setAvailable(undefined);
          try {setAvailable(await funding());}
          catch {setError('Could not verify available Bitcoin inputs for this wallet.');}
          finally {setBusy(false);}
        }}>Check wallet funding</button>}
        {available !== undefined && <p>{atomicToText(available,'btc')} BTC in confirmed, unreserved inputs before fees (up to 25 inputs).</p>}
        <p>Authenticated maker · {quote.makerPeer}</p>
      </div>}
    </form>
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
