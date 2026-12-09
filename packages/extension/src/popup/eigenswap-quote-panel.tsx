import {canSetup, submitEigenSetup, type EigenFinalReview} from './eigenswap-setup';
import type {EigenCheckpointReader} from './eigenswap-checkpoint';
import { useEffect,useRef,useState } from 'preact/hooks';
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

export function EigenQuotePanel({funding,reader}: {funding?: (()=>Promise<string>) | undefined;reader?:EigenCheckpointReader|undefined} = {}) {
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const [amount,setAmount]=useState('');
  const [fee,setFee]=useState('');
  const [stage,setStage]=useState('');
  const [decision,setDecision]=useState<{terms:EigenFinalReview;resolve:(yes:boolean)=>void}|null>(null);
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
      <p>Enter the address and peer ID from your maker listing. Quotes and order negotiation use Tor. Review the maker and fees before confirming the Bitcoin lock.</p>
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
        {reader && canSetup() && <>
          <label>Bitcoin to lock (sat)<input inputMode="numeric" value={amount} disabled={busy} onInput={e=>setAmount(e.currentTarget.value)}/></label>
          <label>Bitcoin lock fee (sat)<input inputMode="numeric" value={fee} disabled={busy} onInput={e=>setFee(e.currentTarget.value)}/></label>
          <button type="button" disabled={busy} onClick={async()=>{
            setError('');setBusy(true);setStage('Negotiating with the maker over Tor…');
            const abort=new AbortController();controller.current=abort;
            const timeout=setTimeout(()=>abort.abort(),240000);
            const signal=abort.signal;
            try {
              if(!/^[1-9][0-9]*$/.test(amount)||!/^[1-9][0-9]*$/.test(fee))throw Error('Enter whole satoshi for the amount and fee.');
              const result=await submitEigenSetup(reader,address.trim(),peer.trim(),quote,Number(amount),Number(fee),signal,terms=>
                new Promise(resolve=>{const cancel=()=>resolve(false);signal.addEventListener('abort',cancel,{once:true});
                  setDecision({terms,resolve:yes=>{signal.removeEventListener('abort',cancel);resolve(yes);}});}));
              setStage('Bitcoin lock submitted · '+result.txid+' · Saved swap '+result.id);
              // Run a bounded first pass. Further progress continues when this swap is reopened.
              try {const current=await reader.resumeOrdinary(result.id);setStage(current.stage.replaceAll('-',' ')+' · Saved swap '+result.id);}
              catch {setStage('Bitcoin lock submitted. Open saved swap '+result.id+' to continue settlement.');}
            }catch(cause){setStage('');setError(cause instanceof Error?cause.message:'The order could not complete. Open Saved eigenswaps to check its state.');}
            finally{clearTimeout(timeout);controller.current=null;setDecision(null);setBusy(false);}
          }}>Review swap</button>
          {stage && <p role="status">{stage}</p>}
          {decision && <div><p>Lock {decision.terms.principal} sat for {atomicToText(decision.terms.xmr,'xmr')} XMR. Lock fee {decision.terms.fee} sat. Deposit {decision.terms.deposit} sat.</p>
            <p>Bitcoin path fees (sat) · redeem {decision.terms.redeemFee}, refund {decision.terms.refundFee}, early refund {decision.terms.earlyRefundFee}, punish {decision.terms.punishFee}.</p>
            <button type="button" onClick={()=>{decision.resolve(true);setDecision(null);}}>Confirm lock</button>
            <button type="button" onClick={()=>{decision.resolve(false);setDecision(null);}}>Cancel order</button></div>}
        </>}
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
