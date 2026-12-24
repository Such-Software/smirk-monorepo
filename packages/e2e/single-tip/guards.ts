import { fromAtomic, looksLikeReceiveAddress, toAtomic } from '../fixtures/live-send.js';

export const tips = {
  wow: { amount:'0.1', cap:'0.01', confirmations:4, quantum:1_000n },
  xmr: { amount:'0.001', cap:'0.0001', confirmations:10, quantum:10_000n },
} as const;
export type Coin = keyof typeof tips;
export const api = 'https://api.smirk.cash/api/v1';
export const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const hash = /^[a-f0-9]{64}$/;

export function requireFact(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}

export function draftAddress(coin: Coin, body: Record<string,unknown>) {
  const address = body.tip_address;
  requireFact(body.asset === coin && body.amount === Number(toAtomic(coin,tips[coin].amount)) &&
    body.is_public === true && !('username' in body || 'platform' in body || 'funding_txid' in body) &&
    typeof address === 'string' && looksLikeReceiveAddress(coin,address) &&
    typeof body.encrypted_key === 'string' && body.encrypted_key.length > 0 &&
    typeof body.claim_key_hash === 'string' && hash.test(body.claim_key_hash) &&
    typeof body.tip_view_key === 'string' && hash.test(body.tip_view_key), 'Unexpected tip draft');
  return address;
}

export function reviewFacts(coin: Coin, address: string, message: string, sweep: boolean) {
  const fee = /^Maximum network fee: (\d+(?:\.\d+)?) [A-Z]+$/m.exec(message)?.[1];
  requireFact(fee && looksLikeReceiveAddress(coin,address),'Missing fee or address');
  const maximum = toAtomic(coin,fee);
  requireFact(maximum > 0n && maximum <= toAtomic(coin,tips[coin].cap), 'Fee exceeds the per-payment cap');
  const face = toAtomic(coin,tips[coin].amount);
  const amount = sweep ? face - maximum : face;
  const display = (value:bigint) => fromAtomic(coin,value) + ' ' + coin.toUpperCase();
  requireFact(message === [
    'Send ' + display(amount) + ' to ' + address,
    'Maximum network fee: ' + display(maximum),
    'Total debit: ' + display(amount + maximum),
  ].join('\n'), 'Wrong tip review amount, network, destination or total');
  return {maximum,amount};
}

export type Tip = {id:string; address:string; coin:Coin};
export function ready(tip: Tip, body: Record<string,unknown>, claimed: boolean) {
  const settings = tips[tip.coin];
  requireFact(body.id === tip.id && body.asset === tip.coin && body.is_public === true &&
    body.amount === Number(toAtomic(tip.coin,settings.amount)) && body.tip_address === tip.address &&
    body.confirmations_required === settings.confirmations &&
    typeof body.funding_confirmations === 'number' && Number.isSafeInteger(body.funding_confirmations) &&
    body.funding_confirmations >= 0, 'Tip state or confirmation counts unavailable');
  const deep = body.funding_confirmations >= settings.confirmations;
  if (claimed) {
    requireFact(['pending','claiming','claimed'].includes(String(body.status)), 'Unexpected claim status');
    return deep && body.status === 'claimed';
  }
  requireFact(['pending','pending_confirmation'].includes(String(body.status)), 'Unexpected funding status');
  return deep && body.status === 'pending' && body.is_claimable === true;
}

export function tipRelay(coin: Coin) {
  const roles = ['alice','carol'];
  let role: string | undefined, total = 0, invalid = false;
  return {
    arm(name: 'alice'|'carol', resume = false) {
      requireFact(!invalid && !role && (resume ? !total && name === 'carol' : roles[total] === name),
        'Unexpected payment order');
      if (resume) total++; // Alice was already funded in the verified retained run.
      role = name;
    },
    accept(name: string, method: string, url: string, asset: unknown) {
      if (invalid || !role || name !== role || roles[total] !== name || method !== 'POST' ||
          url !== api + '/wallet/lws/submit_tx' || asset !== coin) {
        invalid = true;
        return false;
      }
      role = undefined;
      total++;
      return true;
    },
    verify(expected: number) {
      requireFact(!role && !invalid && total === expected, 'Unexpected count or route for tip submissions');
    },
  };
}

// Never log raw errors, links, modal copy or server responses.
export function refusalCategory(text:string) {
  if(/decoy|ring member|random[_ -]?outs/i.test(text)) return 'decoy-availability';
  if(/another .* payment|saved .* payment|unresolved/i.test(text)) return 'payment-review';
  if(/timed? ?out|abort|deadline/i.test(text)) return 'timeout-or-abort';
  if(/network|fetch|offline|connection/i.test(text)) return 'network';
  if(/scanner|scanning|sync/i.test(text)) return 'scanner';
  if(/insufficient|unlocking|spendable|outputs?/i.test(text)) return 'funds-or-maturity';
  if(/fee|quote/i.test(text)) return 'fee-quote';
  if(/lock|session|password/i.test(text)) return 'session';
  return 'unclassified';
}

export function allowedStage(mode:string,has:(name:string)=>boolean) {
  if(['tip-cancel.intent','tip-claim.intent','tip-sweep.intent','tip-reclaim.intent',
      'tip-reported.json','tip-recovered.json','tip-cancelled.json'].some(has))return false;
  const receipts=['tip-create.intent','tip-draft.json','tip-funded.json'];
  const opened=has('tip-interrupted.json');
  if(mode==='resume-reclaim')return opened && receipts.every(has) && has('tip-funding.intent');
  if(mode==='resume-claim')return !opened && receipts.every(has);
  return ['preflight','fund-claim','fund-interrupt'].includes(mode) &&
    !opened && !receipts.some(has) && !has('tip-funding.intent');
}
