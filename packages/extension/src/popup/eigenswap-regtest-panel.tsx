import { useEffect, useState } from 'preact/hooks';
import type { MakerTerms, MakerWalletSigner } from './eigenswap-maker-funding';
import type { FundingRequest } from './eigenswap-funding';
import type { EigenCheckpointReader } from './eigenswap-checkpoint';

export interface EigenOrderReport {
  makerSaved?: boolean;
  makerOnion?: string | null;
  walletMaker?: MakerTerms | null;
  makerRunning?: boolean;
  makerError?: string;
  makerReport?: { stage: string; peer: string; listenPort: number; orderId?: string };
  initialized?: boolean;
  savedOrder?: boolean;
  backupWallet?: string | null;
  ok?: boolean;
  error?: string;
  quoteId?: number;
  backupIds?: string[];
  funding_address?: string;
  fundingPublic?: string | null;
  address?: string;
  confirmed_sat?: number;
  price_sat_per_xmr?: string;
  min_quantity_sat?: string;
  max_quantity_sat?: string;
  refund_policy?: string;
  anti_spam_deposit_ratio?: string;
  waiting_for?: string;
  state?: string;
  swap?: EigenOrderReport | null;
  trade?: { swap_id: string; stage: string; terminal: boolean };
}

export type OrderInvoke = (request: Record<string, string | number>, signer?: (request: FundingRequest) => string, makerSigner?: MakerWalletSigner) => Promise<EigenOrderReport>;
let nativeOrder: OrderInvoke | undefined;

export function installEigenOrder(invoke: OrderInvoke): void {
  nativeOrder = invoke;
}

const endpointFields = [
  ['electrum', 'Bitcoin regtest Electrum endpoint'],
  ['monerod', 'Monero fakechain daemon endpoint'],
  ['maker', 'Stock maker endpoint (loopback or /onion3/ address)'],
  ['peer', 'Stock maker peer ID'],
] as const;

export function EigenRegtestPanel({recovery,savedId}: {recovery?: EigenCheckpointReader | undefined; savedId?: string} = {}) {
  const [destination, setDestination] = useState('');
  const [backupNotice,setBackupNotice] = useState('');
  const [profile, setProfile] = useState<EigenOrderReport>();
  const [balance, setBalance] = useState<EigenOrderReport>();
  const [quote, setQuote] = useState<EigenOrderReport>();
  const [report, setReport] = useState<EigenOrderReport>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const invoke = nativeOrder;
  const trade = report?.swap?.trade ?? report?.trade;
  const waitingFor = report?.swap?.waiting_for ?? report?.waiting_for;
  const fundingMatches = !profile?.fundingPublic || profile.fundingPublic === recovery?.fundingPublicKey();
  const walletMatches = !profile?.backupWallet || profile.backupWallet === recovery?.walletId;
  useEffect(() => {
    if (!walletMatches || !continuing || !invoke || !profile?.savedOrder || !trade || trade.terminal || error || busy) return;
    let active = true;
    // Each call drives one bounded interval from the sealed order. Schedule
    // the next interval only after the previous one returned a fresh report.
    const timer = window.setTimeout(async () => {
      try {
        const next = await invoke({ action: 'resume' });
        if (!active) return;
        if (next.error) { setContinuing(false); setError(next.error); }
        else setReport(next);
      } catch (cause) {
        if (active) { setContinuing(false); setError(typeof cause === 'string' ? cause : 'Could not continue the saved order.'); }
      }
    }, 3000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [walletMatches, continuing, invoke, profile?.savedOrder, trade, report, error, busy]);
  const capture = profile?.backupWallet && profile.backupWallet === recovery?.walletId ? recovery.capturePrivateOrder : undefined;
  useEffect(() => {
    if (!continuing || !capture || !trade) return;
    let active=true;
    const timer=setTimeout(() => {
      void capture(trade.swap_id).then(
        () => {if(active) setBackupNotice('Recovery checkpoint saved to this wallet.');},
        () => {if(active) setBackupNotice('The wallet recovery copy is pending. You can retry after the current order step.');},
      );
    }, 250);
    return () => {active=false;clearTimeout(timer);};
  }, [continuing, capture, trade?.swap_id, trade?.stage]);
  if (!invoke) return null;
  const call = invoke;

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : 'The test order could not be checked.'); }
    finally { setBusy(false); }
  }

  async function perform(request: Record<string, string | number>) {
    const result = await call(request);
    if (result.error) throw result.error;
    return result;
  }

  async function readProfile() {
    const next = await perform({ action: 'available' });
    if (savedId && (!next.savedOrder || next.backupWallet !== recovery?.walletId)) {
      throw Error('This device has no matching local execution record for this checkpoint.');
    }
    const current = next.savedOrder ? await perform({ action: 'status' }) : undefined;
    if (savedId && (current?.swap?.trade ?? current?.trade)?.swap_id !== savedId) {
      throw Error('This device has no matching local execution record for this checkpoint.');
    }
    setProfile(next);
    if (current) setReport(current);
  }

  return <><details class="native-swap-card" onToggle={e => {
    if (e.currentTarget.open && !profile) void run(readProfile);
  }}>
    <summary>{savedId ? 'Local order actions' : 'EigenSwap private-chain test order'}</summary>
    {!savedId && <p>Use loopback Bitcoin regtest and Monero fakechain endpoints. An onion maker uses the configured Desktop Tor connection. An unlocked wallet funds new profiles from its Bitcoin testnet BIP84 receive key and owns their refund address.</p>}
    {profile && !profile.initialized && <form class="native-swap-stack" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void run(async () => {
        const result = await perform({
          action: 'initialize',
          ...(recovery ? {funding_public: recovery.fundingPublicKey()} : {}),
          ...Object.fromEntries(endpointFields.map(([key]) => [key, String(form.get(key) ?? '').trim()])),
        });
        setBalance(result);
        await readProfile();
      });
    }}>
      {endpointFields.map(([key, label]) => <label key={key}>{label}<input
        name={key} required maxLength={key === 'peer' || key === 'maker' ? 128 : 64} disabled={busy} /></label>)}
      <button type="submit" disabled={busy}>Create private-chain wallet</button>
    </form>}
    {profile?.initialized && !profile.savedOrder && !fundingMatches && <p role="status">Unlock the wallet that owns this Bitcoin funding address.</p>}
    {profile?.initialized && !profile.savedOrder && fundingMatches && <>
      <button type="button" disabled={busy} onClick={() => void run(async () => {
        setBalance(await perform({ action: 'balance' }));
      })}>Check test funding address and balance</button>
      {balance && <p>Test BTC address · {balance.funding_address ?? balance.address}
        {balance.confirmed_sat !== undefined && <> · {balance.confirmed_sat} confirmed sat</>}</p>}
      <button type="button" disabled={busy} onClick={() => void run(async () => {
        setQuote(undefined);
        const next = await perform({ action: 'quote' });
        if (!next.quoteId) throw 'The stock maker has no usable test quote.';
        setQuote(next);
      })}>Review stock maker quote</button>
      {quote?.quoteId && <form class="native-swap-stack" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void run(async () => {
          setQuote(undefined);
          const result = await call({
            action: 'start', quote_id: quote.quoteId!,
            ...(recovery ? {backup_wallet:recovery.walletId,backup_proofs:JSON.stringify(recovery.bindPrivateOrder(quote.backupIds ?? []))} : {}),
            amount_sat: String(form.get('principal')),
            max_btc_fee_sat: String(form.get('fee')),
            destination: String(form.get('destination')).trim(),
          }, recovery?.fundingSigner(quote.backupIds ?? [], String(form.get('principal')), String(form.get('fee'))));
          setReport(result);
          setContinuing(!result.error);
          const next = await perform({ action: 'available' });
          setProfile(next);
          if (result.error) setError(result.error);
        });
      }}>
        <p>{quote.price_sat_per_xmr} sat per XMR · {quote.min_quantity_sat}–{quote.max_quantity_sat} sat</p>
        <p>{quote.refund_policy} · Deposit ratio {quote.anti_spam_deposit_ratio}</p>
        <label>Test BTC principal (sat)<input name="principal" inputMode="numeric" pattern="[0-9]+" maxLength={16} required disabled={busy} /></label>
        <label>Maximum total BTC fees (sat)<input name="fee" inputMode="numeric" pattern="[0-9]+" maxLength={16} required disabled={busy} /></label>
        <label>Monero fakechain payout address<input name="destination" value={destination} onInput={e => setDestination(e.currentTarget.value)} maxLength={128} required disabled={busy} /></label>
        {recovery && <button type="button" disabled={busy} onClick={() => setDestination(recovery.payoutAddresses().xmr)}>Use this wallet’s Monero address</button>}
        <p>The payout amount is subject to the Monero sweep fee. Starting can broadcast a test BTC lock.</p>
        {recovery && <p>An encrypted recovery copy will be saved under Saved eigenswaps in this unlocked wallet.</p>}
        <label><input type="checkbox" required disabled={busy} /> I approve these terms for the private-chain order.</label>
        <button type="submit" disabled={busy}>Start test order</button>
      </form>}
    </>}
    {profile?.savedOrder && !walletMatches && <p role="status">Unlock the wallet that approved this order to continue.</p>}
    {profile?.savedOrder && walletMatches && !trade?.terminal && (error || !trade ?
      <button type="button" disabled={busy} onClick={() => void run(readProfile)}>Recheck saved order</button>
      : continuing ? <p>Desktop is continuing your approved order.</p>
      : <><p>Your saved order is open for inspection. Continuing may submit transactions under the terms you already approved.</p>
        <button type="button" disabled={busy} onClick={() => setContinuing(true)}>Continue approved order</button></>)}
    {capture && trade && <button type="button" disabled={busy} onClick={()=>void run(async()=>{
      await capture(trade.swap_id);
      setBackupNotice('Recovery checkpoint saved to this wallet.');
    })}>Save latest recovery checkpoint</button>}
    {capture && backupNotice && <p>{backupNotice}</p>}
    {trade && <p role="status">Order {trade.swap_id} · {trade.stage.replace(/-/g, ' ')}</p>}
    {waitingFor && <p role="status">{waitingFor}</p>}
    {busy && <p role="status">Checking private-chain order…</p>}
    {error && <p role="alert">{error}</p>}
  </details>{!savedId && <EigenMakerPanel call={call} recovery={recovery} />}</>;
}

export function EigenPrivateMakerPanel({recovery}: {recovery: EigenCheckpointReader}) {
  return nativeOrder ? <EigenMakerPanel call={nativeOrder} recovery={recovery} /> : null;
}

function EigenMakerPanel({call,recovery}: {call: OrderInvoke; recovery?: EigenCheckpointReader | undefined}) {
  const [bitcoinAddress, setBitcoinAddress] = useState('');
  const [ordinary, setOrdinary] = useState(Boolean(recovery));
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<EigenOrderReport>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  useEffect(() => {
    if (!open) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await call({action:'maker-status'});
        if (active) setStatus(next);
      } catch {
        if (active) setFailure('Could not read the private maker profile.');
      } finally {
        if (active) timer=setTimeout(() => void refresh(), 1500);
      }
    }
    void refresh();
    return () => {active=false; clearTimeout(timer);};
  }, [open, call]);
  async function submit(request: Record<string,string|number>, terms?: MakerTerms) {
    if (busy) return;
    setBusy(true);
    setFailure('');
    try {
      const signer = terms && recovery ? await recovery.privateMakerSigner(terms) : undefined;
      if (terms && !signer) throw Error('Unlock the wallet that approved this offer.');
      setStatus(await call(request, undefined, signer));
    }
    catch (cause) {setFailure(cause instanceof Error ? cause.message : typeof cause==='string'?cause:'Could not start this offer.');}
    finally {setBusy(false);}
  }
  const report=status?.makerReport;
  return <details class="native-swap-card" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>Offer test XMR for BTC</summary>
    {status && !status.makerSaved && !status.makerRunning && <form class="native-swap-stack" onSubmit={event=>{
      event.preventDefault();
      const fields=new FormData(event.currentTarget);
      const request = {...Object.fromEntries(Array.from(fields.entries(),([k,v])=>[k,String(v).trim()])), action:'create-offer',listen_port:Number(fields.get('listen_port'))};
      if (ordinary && recovery) {
        const terms = {amount:String(fields.get('monero_piconero')), bitcoinSat:String(fields.get('bitcoin_sat')),
          payout:String(fields.get('bitcoin_address')),walletAddress:recovery.payoutAddresses().xmr};
        void submit({...request, wallet_address:terms.walletAddress}, terms);
      } else void submit(request);
    }}>
      <label>Offer Monero (piconero)<input name="monero_piconero" required inputMode="numeric" pattern="[1-9][0-9]*" /></label>
      <label>Bitcoin lock to receive (sat, before redeem fee)<input name="bitcoin_sat" required inputMode="numeric" pattern="[1-9][0-9]*" /></label>
      <label>Receive Bitcoin at (regtest)<input name="bitcoin_address" value={bitcoinAddress} onInput={e => setBitcoinAddress(e.currentTarget.value)} required maxLength={128}/></label>
      {recovery && <button type="button" disabled={busy} onClick={() => setBitcoinAddress(recovery.payoutAddresses().btc)}>Use this wallet’s Bitcoin regtest address</button>}
      {recovery && <label>Monero funding wallet<select value={ordinary ? 'ordinary' : 'rpc'} onChange={e => setOrdinary(e.currentTarget.value === 'ordinary')}>
        <option value="ordinary">This unlocked wallet</option><option value="rpc">Separate fakechain wallet RPC</option>
      </select></label>}
      {ordinary && recovery ? <p>Uses this wallet’s Monero outputs from its selected loopback private-chain server.</p> : <>
        <label>Maker fakechain wallet primary address<input name="wallet_address" required maxLength={128}/></label>
        <label>Fakechain wallet RPC<input name="wallet_rpc" required maxLength={64}/></label>
      </>}
      <label>Monero fakechain daemon<input name="monerod" required maxLength={64}/></label>
      <label>Bitcoin regtest Electrum<input name="electrum" required maxLength={64}/></label>
      <label>Local offer port<input name="listen_port" type="number" required min="1" max="65535" /></label>
      <label><input type="checkbox" name="host_onion" /> Host this offer through managed Tor</label>
      <p>One taker can fill these terms. Desktop verifies its Bitcoin lock before paying from the selected test wallet. Keep Desktop open to settle or recover the order.</p>
      <label><input type="checkbox" required /> I approve these amounts, my Bitcoin destination and automatic settlement. The Monero lock fee is capped at 0.003 XMR.</label>
      <button type="submit" disabled={busy}>Create offer</button>
    </form>}
    {status?.makerRunning && !report && <p role="status">Checking the private chains and available balance…</p>}
    {status?.makerRunning && report && <>
      <p role="status">{report.stage}</p>
      {status.makerOnion && <p>Maker onion address <code>/onion3/{status.makerOnion.slice(0,-6)}:{report.listenPort}/p2p/{report.peer}</code></p>}
      {report.stage==='Offer open' && <p>Local maker address <code>/ip4/127.0.0.1/tcp/{report.listenPort}/p2p/{report.peer}</code></p>}
    </>}
    {report?.orderId && <p>Saved order {report.orderId}</p>}
    {status?.makerSaved && !status.makerRunning && <>
      <p>Saved offer · {report?.stage ?? 'Status unavailable'}. The maker is offline.</p>
      {status.walletMaker && <p>Offer {status.walletMaker.amount} private-chain piconero for {status.walletMaker.bitcoinSat} regtest satoshis to {status.walletMaker.payout}.</p>}
      <button type="button" disabled={busy || !!status.walletMaker && recovery?.payoutAddresses().xmr !== status.walletMaker.walletAddress}
        onClick={()=>void submit({action:'continue-offer'},status.walletMaker ?? undefined)}>Continue approved offer</button>
    </>}
    {(failure || status?.makerError) && <p role="alert">{failure || status?.makerError}</p>}
  </details>;
}
