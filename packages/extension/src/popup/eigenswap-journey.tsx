import { useEffect, useRef, useState } from 'preact/hooks';
import type { EigenCheckpointReader, SavedEigenTrade } from './eigenswap-checkpoint';
import type { EigenFinalReview } from './eigenswap-setup';
import { atomicToText } from './format';
import { resolveIcon } from './icons';

export function EigenSummary({saved = false}: {saved?: boolean}) {
  return <summary>
    <span class="eigen-brand">
      {typeof globalThis.chrome?.runtime?.getURL === 'function' && <span aria-hidden="true" class="eigen-coins">
        <img src={resolveIcon('btc')} alt="" width="28" height="28"/>
        <img src={resolveIcon('xmr')} alt="" width="28" height="28"/>
      </span>}
      <strong>{saved ? 'Saved EigenSwaps' : 'EigenSwap'}</strong>
      <span>BTC → XMR</span>
    </span>
  </summary>;
}

export function EigenSteps({step, network}: {step: number; network?: string | undefined}) {
  return <>
    <div class="eigen-row">
      <span>{network ?? 'Quote only'} · Tor</span>
      <span>Step {step} of 4</span>
    </div>
    <div class="eigen-steps" aria-label="Swap steps">
      {['Maker', 'Quote', 'Review', 'Track'].map((name, i) =>
        <span key={name} aria-current={step === i + 1 ? 'step' : undefined} data-active={step > i}>{name}</span>)}
    </div>
  </>;
}

function Locks({btc, xmr}: {btc: string; xmr: string}) {
  return <div class="eigen-columns">
    <div class="eigen-amount">Bitcoin lock<strong>{atomicToText(btc, 'btc')} BTC</strong></div>
    <div class="eigen-amount">Before sweep fee<strong>{atomicToText(xmr, 'xmr')} XMR</strong></div>
  </div>;
}

function sats(value: string) {
  return BigInt(value).toLocaleString('en-US') + ' sat';
}

// The maker's price omits the BTC lock fee. Neither a quote nor the
// final lock review knows the eventual XMR sweep fee.
export function lockCostRate(costSat: bigint, grossPiconero: bigint): string {
  if (costSat <= 0n || grossPiconero <= 0n) return 'Unavailable';
  const perXmr = (costSat * 1_000_000_000_000n + grossPiconero / 2n) / grossPiconero;
  return (perXmr ? '≈ ' + sats(perXmr.toString()) : '< 1 sat') + ' per XMR';
}

export function EigenReview({terms, network, maker, decide}: {
  terms: EigenFinalReview; network: 'Mainnet' | 'Regtest'; maker: string; decide(approved: boolean): void;
}) {
  // Bitcoin relative timelocks, from SwapNetwork::profile in eigenswap-core.
  const [cancel, punish] = network === 'Mainnet' ? [30, 144] : [106, 50];
  const total = atomicToText((BigInt(terms.principal) + BigInt(terms.fee)).toString(), 'btc');
  return <section class="eigen-stack" data-testid="eigen-final-review" aria-label="Review Bitcoin lock">
    <h2>Review Bitcoin lock</h2>
    <Locks btc={terms.principal} xmr={terms.xmr}/>
    <div class="eigen-stack eigen-terms">
      <div class="eigen-row">Lock fee <strong>{sats(terms.fee)}</strong></div>
      <div class="eigen-row">Total from your wallet <strong>{total} BTC</strong></div>
      <div class="eigen-row">With lock fee, before XMR fee <strong>{lockCostRate(BigInt(terms.principal) + BigInt(terms.fee), BigInt(terms.xmr))}</strong></div>
      <div class="eigen-row">Refund fees <strong>{sats(terms.refundFee)} · early {sats(terms.earlyRefundFee)}</strong></div>
      <div class="eigen-row">Deposit at risk on refund <strong>{sats(terms.deposit)}</strong></div>
      <div class="eigen-row">Maker redeem fee <strong>{sats(terms.redeemFee)}</strong></div>
      <div class="eigen-row">Penalty fee <strong>{sats(terms.punishFee)}</strong></div>
    </div>
    <div>Authenticated maker · {network}<code>{maker}</code></div>
    <p class="eigen-note">Keep Desktop online. Wallet lock allows monitoring. Signing out can stop it. Cancellation opens {cancel} Bitcoin blocks after the lock confirms.
      The maker can take all locked BTC if you miss the {punish}-block refund window after cancellation confirms.</p>
    <p>Keep the original wallet profile. Your seed alone cannot recover this swap.</p>
    <div class="eigen-actions" role="group" aria-label="Bitcoin lock decision">
      <button type="button" data-testid="eigen-decline" onClick={() => decide(false)}>Cancel order</button>
      <button type="button" class="eigen-primary" data-testid="eigen-confirm" onClick={() => decide(true)}>Confirm lock · {total} BTC total</button>
    </div>
  </section>;
}

// TradeStage in crates/eigenswap-core/src/trade_view.rs. Never infer success from terminal alone.
const stages: Record<string, string> = {
  'ready-to-lock': 'Bitcoin lock prepared',
  'checking-lock-broadcast': 'Checking Bitcoin lock submission',
  'awaiting-maker-payment': 'Waiting for the maker to lock XMR',
  'checking-maker-payment': 'Verifying the Monero lock',
  'awaiting-maker-redemption': 'Waiting for the maker to claim BTC',
  'preparing-sweep': 'Preparing your XMR payout',
  'sweep-sent': 'Waiting for XMR payout confirmation',
  'complete': 'XMR payout confirmed',
  'awaiting-cancel': 'Waiting for the Bitcoin cancellation window',
  'cancel-due': 'Bitcoin cancellation is due',
  'cancel-pending': 'Checking Bitcoin cancellation',
  'preparing-refund': 'Preparing a Bitcoin refund',
  'refund-pending': 'Checking the Bitcoin refund',
  'refund-sent': 'Waiting for Bitcoin refund confirmation',
  'partial-refund-pending': 'Checking the partial Bitcoin refund',
  'partial-refund-sent': 'Waiting for partial refund confirmation',
  'refunded': 'Bitcoin refund confirmed',
  'awaiting-deposit-reclaim': 'Partial refund confirmed. Waiting to reclaim the deposit.',
  'reclaim-due': 'Deposit reclaim is due',
  'reclaim-pending': 'Checking deposit reclaim',
  'deposit-reclaimed': 'Deposit reclaimed',
  'checking-withhold': 'Checking if the maker withheld the deposit',
  'deposit-withheld': 'Maker withheld the deposit',
  'checking-mercy-payment': 'Checking the maker’s voluntary payment',
  'mercy-payment-confirmed': 'Voluntary payment confirmed',
  'punished': 'Bitcoin lost to penalty. XMR recovery depends on the maker.',
  'stopped-before-funding': 'Stopped before funding',
};

const noticeText: Record<string,string> = {
  'refund-emergency':'Refund deadline near. Stay online until the refund confirms.',
  'cancel-withheld':'Cancellation paused. Keep Desktop running to protect the refund window.',
  'lock-invalid':'The Monero lock failed verification. Watch the refund deadline.',
  'source-faulty':'The Monero server returned inconsistent data.',
  'delivery-cutoff':'The maker missed the delivery deadline. Check the refund status.',
  'redeem-invalid':'The Bitcoin claim could not be verified.',
  'cooperation-rejected':'The maker declined voluntary recovery.',
  'cooperation-invalid':'The maker’s recovery reply failed verification.',
  'record-inconsistent':'The swap record is inconsistent. Keep the original profile and backup.',
  'observation-faulty':'The chain evidence is inconsistent. Check the wallet server.',
  'punish-reorg':'The penalty is no longer confirmed. Check the refund status.',
  'lock-unexpected':'A lock appeared without a submission record. Avoid a second order.',
  'peer-unexpected':'A reply from a different maker was ignored.',
  'sweep-replaced':'The payout transaction changed. Check the latest confirmation.',
  'output-spent-elsewhere':'The payout output was spent elsewhere. Check Monero activity.',
  'lock-expired':'The Bitcoin lock expired. Do not submit it.',
};

const settlementSteps = [
  ['ready-to-lock', 'checking-lock-broadcast'],
  ['awaiting-maker-payment', 'checking-maker-payment'],
  ['awaiting-maker-redemption'],
  ['preparing-sweep', 'sweep-sent', 'complete'],
];

function Monitoring({trade}: {trade: SavedEigenTrade}) {
  // Report the last native observation. A monitoring lease and an estimate
  // based on block height cannot establish that it's safe to close Desktop.
  const now = Math.floor(Date.now() / 1000);
  const expiry = trade.monitorExpiresAt;
  const height = trade.latestSafeReturnHeight;
  const time = trade.latestSafeReturnTime;
  const blocks = trade.refundBlocksLeft;
  const expired = expiry !== undefined && now >= expiry;
  const stay = trade.stayAwake || expired || blocks !== undefined ||
    (time !== undefined && time <= now);
  return <div class="eigen-note eigen-monitor" data-testid="eigen-monitor">
    <strong>{stay ? 'Stay online now' : 'Keep Desktop online'}</strong>
    {blocks !== undefined && <span>{blocks} Bitcoin {blocks === 1 ? 'block' : 'blocks'} left to refund</span>}
    {(height !== undefined || time !== undefined) && <span>
      {height !== undefined && <>Return before Bitcoin block {height}. </>}
      {time !== undefined && <>{height === undefined ? 'Return before ' : 'Estimated time · '}{new Date(time * 1000).toLocaleString()}</>}
    </span>}
    {expired ? <span role="alert">Monitoring expired. Unlock and check this swap now.</span>
      : expiry !== undefined ? <span>Unlock before {new Date(expiry * 1000).toLocaleString()} to renew monitoring. Stay signed in.</span>
      : !trade.pendingSweepFeePiconero && <span>Check monitoring after unlocking or restarting.</span>}
    {trade.restored_execution && <span>Reopen this restored swap after each restart.</span>}
  </div>;
}

export function EigenProgress({trade, preview = false, reader}: {
  trade: SavedEigenTrade; preview?: boolean; reader?: EigenCheckpointReader | undefined;
}) {
  const [feedback,setFeedback]=useState('');
  const approving=useRef(false);
  const fee = trade.pendingSweepFeePiconero;
  const validFee = fee !== undefined && /^[1-9][0-9]{0,19}$/.test(fee) && BigInt(fee) < BigInt(trade.xmr_lock_piconero);
  const proposedNet = validFee ? atomicToText(String(BigInt(trade.xmr_lock_piconero) - BigInt(fee)), 'xmr') : undefined;
  async function approveFee(){
    if (!reader || preview || trade.terminal || !trade.ordinary_execution ||
        !validFee || !trade.sweepApprovalId || approving.current) return;
    approving.current=true;
    setFeedback('Checking the exact payout and fee…');
    try {
      const next=await reader.resumeOrdinary(trade.swap_id,trade.sweepApprovalId);
      setFeedback(next.pendingSweepFeePiconero ? 'The fee needs review again. Check the latest amount.' : 'Checking payout status…');
    } catch {setFeedback('Could not verify the payout. Check the latest swap status.');}
    finally {approving.current=false;}
  }
  const step = settlementSteps.findIndex(group => group.includes(trade.stage));
  const label = Object.hasOwn(stages, trade.stage) ? stages[trade.stage] : 'Unknown swap stage';
  return <section class="eigen-stack" data-testid="eigen-progress" data-stage={trade.stage}>
    <div role="status" class="eigen-status" data-settled={trade.stage === 'complete' && trade.terminal && !preview}>
      <span>{preview ? 'Backup preview' : trade.terminal ? 'Saved outcome' : step < 0 ? 'Last saved stage' : 'Step ' + (step + 1) + ' of 4'}
      {!preview && !trade.terminal && step >= 0 && <div aria-hidden="true"
        style={{display:'flex', gap:4, marginBlock:6}}>
        {settlementSteps.map((group, i) => <span key={group[0]} style={{height:5, flex:1,
          borderRadius:4, background:'currentColor', opacity:i <= step ? 1 : 0.18}} />)}
      </div>}</span>
      <h2 {...(trade.terminal && !preview ? {'data-testid':'eigen-receipt'} : {})}>{label}</h2>
    </div>
    <Locks btc={trade.btc_lock_sat} xmr={trade.xmr_lock_piconero}/>
    {!preview && !trade.terminal && trade.ordinary_execution && <>
      {trade.notices?.map(n=><p key={n} role="alert">{Object.hasOwn(noticeText,n) ? noticeText[n] : 'Check the latest swap status.'}</p>)}
      <Monitoring trade={trade}/>
      {fee !== undefined && (!validFee || !trade.sweepApprovalId) &&
        <p role="alert">Could not verify the payout fee. Check the saved swap.</p>}
      {validFee && trade.sweepApprovalId && reader && <>
        <div class="eigen-amount">After the proposed XMR fee<strong>{proposedNet} XMR</strong></div>
        <p>The XMR payout fee is unusually high. Waiting for approval.</p>
        <button type="button" class="eigen-primary" onClick={()=>void approveFee()}>
          Approve {atomicToText(fee,'xmr')} XMR fee
        </button>
        {feedback && <p role="status">{feedback}</p>}
      </>}
    </>}
    {trade.terminal && !preview && trade.stage === 'complete' && <p>Check your Monero activity for the amount after the sweep fee.</p>}
  </section>;
}

// One-pass outcomes require explicit user action. Never drive a file preview.
export function shouldMonitor(trade: SavedEigenTrade) {
  return trade.ordinary_execution === true && !trade.terminal &&
    !['punished','deposit-withheld','ready-to-lock'].includes(trade.stage);
}

export async function resumeSavedOrders(reader: EigenCheckpointReader, signal: AbortSignal) {
  let failures = 0;
  for (const id of await reader.list()) {
    if (signal.aborted) break;
    try {
      const trade = await reader.read(id);
      if (!signal.aborted && !trade.restored_execution && shouldMonitor(trade)) await reader.resumeOrdinary(id);
    } catch { failures++; }
  }
  return failures;
}

// One outstanding native tick at a time. A file preview must never submit a transaction.
export function useEigenSettlement(reader: EigenCheckpointReader | undefined, id: string | undefined,
  initial?: Promise<SavedEigenTrade>) {
  const [snapshot, setSnapshot] = useState<{id:string; trade?: SavedEigenTrade; error?: string; needsNewerBackup?: boolean}>();
  useEffect(() => {
    if (!id || !reader) { setSnapshot(undefined); return; }
    let active = true;
    let first = initial;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const pending = first;
        first = undefined;
        const current = await (pending ?? reader.resumeOrdinary(id));
        if (!active) return;
        setSnapshot({id, trade: current});
        if (shouldMonitor(current)) timer = setTimeout(poll, 10_000);
      } catch (cause) {
        if (!active) return;
        // Retrying the same file cannot reconstruct the missing verified Monero lock.
        if ((cause instanceof Error ? cause.message : cause) === 'eigen-newer-backup-required') {
          setSnapshot({id, needsNewerBackup:true,
            error: 'This swap needs a newer backup. Resume it in the original wallet. If that wallet is unavailable, restore the latest swap file in a fresh profile.'});
          return;
        }
        setSnapshot({id,
          error: (cause instanceof Error ? cause.message : cause) === 'eigen-wallet-auth-required'
            ? 'Unlock and reconnect to resume monitoring.'
            : 'Cannot verify progress. Check Tor and your wallet connection. Smirk will retry here.'});
        timer = setTimeout(poll, 8000);
      }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [reader?.walletId, id, initial]);
  return id && snapshot?.id === id ? snapshot : undefined;
}
