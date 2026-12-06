import { useEffect, useState } from 'preact/hooks';

export interface EigenOrderReport {
  initialized?: boolean;
  savedOrder?: boolean;
  ok?: boolean;
  error?: string;
  quoteId?: number;
  funding_address?: string;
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

type OrderInvoke = (request: Record<string, string | number>) => Promise<EigenOrderReport>;
let nativeOrder: OrderInvoke | undefined;

export function installEigenOrder(invoke: OrderInvoke): void {
  nativeOrder = invoke;
}

const endpointFields = [
  ['electrum', 'Bitcoin regtest Electrum endpoint'],
  ['monerod', 'Monero fakechain daemon endpoint'],
  ['maker', 'Stock maker endpoint'],
  ['peer', 'Stock maker peer ID'],
] as const;

export function EigenRegtestPanel() {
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
  useEffect(() => {
    if (!continuing || !invoke || !profile?.savedOrder || !trade || trade.terminal || error || busy) return;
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
  }, [continuing, invoke, profile?.savedOrder, trade, report, error, busy]);
  if (!invoke) return null;
  const call = invoke;

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (cause) { setError(typeof cause === 'string' ? cause : 'The test order could not be checked.'); }
    finally { setBusy(false); }
  }

  async function perform(request: Record<string, string | number>) {
    const result = await call(request);
    if (result.error) throw result.error;
    return result;
  }

  async function readProfile() {
    const next = await perform({ action: 'available' });
    setProfile(next);
    if (next.savedOrder) setReport(await perform({ action: 'status' }));
  }

  return <details class="native-swap-card" onToggle={e => {
    if (e.currentTarget.open && !profile) void run(readProfile);
  }}>
    <summary>EigenSwap private-chain test order</summary>
    <p>Use an isolated Bitcoin regtest and Monero fakechain with loopback endpoints. This profile has a separate test wallet.</p>
    {profile && !profile.initialized && <form class="native-swap-stack" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void run(async () => {
        const result = await perform({
          action: 'initialize',
          ...Object.fromEntries(endpointFields.map(([key]) => [key, String(form.get(key) ?? '').trim()])),
        });
        setBalance(result);
        await readProfile();
      });
    }}>
      {endpointFields.map(([key, label]) => <label key={key}>{label}<input
        name={key} required maxLength={key === 'peer' ? 128 : 64} disabled={busy} /></label>)}
      <button type="submit" disabled={busy}>Create private-chain wallet</button>
    </form>}
    {profile?.initialized && !profile.savedOrder && <>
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
            amount_sat: String(form.get('principal')),
            max_btc_fee_sat: String(form.get('fee')),
            destination: String(form.get('destination')).trim(),
          });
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
        <label>Monero fakechain payout address<input name="destination" maxLength={128} required disabled={busy} /></label>
        <p>The payout amount is subject to the Monero sweep fee. Starting can broadcast a test BTC lock.</p>
        <label><input type="checkbox" required disabled={busy} /> I approve these terms for the private-chain order.</label>
        <button type="submit" disabled={busy}>Start test order</button>
      </form>}
    </>}
    {profile?.savedOrder && !trade?.terminal && (error || !trade ?
      <button type="button" disabled={busy} onClick={() => void run(readProfile)}>Recheck saved order</button>
      : continuing ? <p>Desktop is continuing your approved order.</p>
      : <><p>Your saved order is open for inspection. Continuing may submit transactions under the terms you already approved.</p>
        <button type="button" disabled={busy} onClick={() => setContinuing(true)}>Continue approved order</button></>)}
    {trade && <p role="status">Order {trade.swap_id} · {trade.stage.replace(/-/g, ' ')}</p>}
    {waitingFor && <p role="status">{waitingFor}</p>}
    {busy && <p role="status">Checking private-chain order…</p>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
