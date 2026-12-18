import { useEffect, useState } from 'preact/hooks';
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
      <div class="eigen-row">Refund fees <strong>{sats(terms.refundFee)} · early {sats(terms.earlyRefundFee)}</strong></div>
      <div class="eigen-row">Deposit at risk on refund <strong>{sats(terms.deposit)}</strong></div>
      <div class="eigen-row">Maker redeem fee <strong>{sats(terms.redeemFee)}</strong></div>
      <div class="eigen-row">Penalty fee <strong>{sats(terms.punishFee)}</strong></div>
    </div>
    <div>Authenticated maker · {network}<code>{maker}</code></div>
    <p class="eigen-note">Keep Desktop unlocked on this swap. Cancellation opens {cancel} Bitcoin blocks after the lock confirms.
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

export function EigenProgress({trade, preview = false}: {trade: SavedEigenTrade; preview?: boolean}) {
  const label = Object.hasOwn(stages, trade.stage) ? stages[trade.stage] : 'Unknown swap stage';
  return <section class="eigen-stack" data-testid="eigen-progress" data-stage={trade.stage}>
    <div role="status" class="eigen-status" data-settled={trade.stage === 'complete' && trade.terminal && !preview}>
      <span>{preview ? 'Backup preview' : trade.terminal ? 'Saved outcome' : 'Last saved stage'}</span>
      <h2 {...(trade.terminal && !preview ? {'data-testid':'eigen-receipt'} : {})}>{label}</h2>
    </div>
    <Locks btc={trade.btc_lock_sat} xmr={trade.xmr_lock_piconero}/>
    {!preview && !trade.terminal && trade.ordinary_execution &&
      <p class="eigen-note">Keep this swap open and Desktop unlocked. Smirk checks both chains and handles eligible refunds here.</p>}
    {trade.terminal && !preview && trade.stage === 'complete' && <p>Check your Monero activity for the amount after the sweep fee.</p>}
  </section>;
}

// One outstanding native tick at a time. A file preview must never submit a transaction.
export function useEigenSettlement(reader: EigenCheckpointReader | undefined, id: string | undefined) {
  const [snapshot, setSnapshot] = useState<{id:string; trade?: SavedEigenTrade; error?: string; needsNewerBackup?: boolean}>();
  useEffect(() => {
    if (!id || !reader) { setSnapshot(undefined); return; }
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const current = await reader.resumeOrdinary(id);
        if (!active) return;
        setSnapshot({id, trade: current});
        if (current.ordinary_execution && !current.terminal) timer = setTimeout(poll, 2000);
      } catch (cause) {
        if (!active) return;
        // Retrying the same file cannot reconstruct the missing verified Monero lock.
        if ((cause instanceof Error ? cause.message : cause) === 'eigen-newer-backup-required') {
          setSnapshot({id, needsNewerBackup:true,
            error: 'This swap needs a newer backup. Resume it in the original wallet. If that wallet is unavailable, restore the latest swap file in a fresh profile.'});
          return;
        }
        setSnapshot(last => ({...(last?.id === id ? last : {}), id,
          error: 'Cannot verify progress. Check Tor and your wallet connection. Smirk will retry here.'}));
        timer = setTimeout(poll, 8000);
      }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [reader?.walletId, id]);
  return id && snapshot?.id === id ? snapshot : undefined;
}
