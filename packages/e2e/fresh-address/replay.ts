/**
 * Offline rehearsal. No wallet files, network, signing, or live mode. Observations
 * are synthetic. A successful replay is never evidence of mainnet settlement.
 */
import type { BackendCapabilities } from '@smirk/core';
import { receiveAllocationPolicy, type CoordinatedReceiveAsset as Coin } from '../../extension/src/popup/receive-coordination';
import { fromAtomic, SPEND_CAPS, toAtomic } from '../fixtures/live-send';
import { check } from '../single-leg/terms';

export const coins = ['btc','ltc','xmr','wow'] as const;
// Fixture amounts only. Never a live spending mandate.
export const examples = {
  btc: { amount: '0.00004', feeCap: '0.000005' },
  ltc: { amount: '0.001', feeCap: '0.00005' },
  xmr: { amount: '0.002', feeCap: '0.0002' },
  wow: { amount: '0.1', feeCap: '0.01' },
} as const;

export function requireAllocator(caps: BackendCapabilities, coin: Coin, scope: string) {
  const policy = receiveAllocationPolicy(caps, coin);
  const cap = caps.receive?.[coin];
  check(policy && policy.scope === scope && cap?.allocation_version === 2, 'Missing or changed v2 allocator');
  check(caps.chains[coin].network === 'mainnet', 'Unexpected network');
  if (coin === 'btc' || coin === 'ltc') {
    check(policy.max === 999 && 'activity_multi' in cap && cap.activity_multi === true && cap.max_addresses === 32,
      'Missing batched activity coverage');
  } else {
    const plan = caps.restore?.cryptonote_planning ?? caps.restore?.planning;
    check(policy.max === 199 && 'max_minor' in cap && cap.version === 1 && cap.max_minor === 199 &&
      plan?.version === 1 && plan.privacy_view_key === true, 'Missing scan planning or subaddress coverage');
  }
  return policy;
}

interface Receipt {
  coin: Coin;
  txid: string;
  destination: string;
  amount: bigint;
  fee: bigint;
  message: string;
  confirmations: number;
  submissions: number;
}

interface Scan {
  profile: string;
  wallet: string;
  capabilities: BackendCapabilities;
  complete: boolean;
  // The future collector must bind the owned outpoint, or locally matched key
  // image, to the same tx and leaf. Never persist wallet material or input IDs.
  outputs: Array<{ txid: string; input: string; account: number; index: number; amount: bigint; unlocked: boolean }>;
}

export interface Evidence {
  scope: string;
  recipient: string;
  grant: { index: number; displayed: string; derived: string; primary: string };
  returnAddress: string;
  openingBalance: bigint;
  funding: Receipt;
  before: Scan;
  restored: Scan;
  sweep: Receipt & { inputs: string[]; profile: string };
  returned: { txid: string; credit: bigint; recipientRemainder: bigint };
  nextIndex: number;
}

function payment(coin: Coin, leg: Receipt, destination: string, amount: bigint, feeCap: bigint) {
  check(leg.coin === coin && leg.destination === destination && leg.submissions === 1,
    'Unexpected coin, destination or submission count');
  check(typeof leg.txid === 'string' && /^[a-f0-9]{64}$/.test(leg.txid) && !/^0+$/.test(leg.txid),
    'Missing transaction identity');
  check(Number.isSafeInteger(leg.confirmations) && leg.confirmations > 0, 'Unconfirmed payment');
  check(typeof leg.fee === 'bigint' && leg.fee > 0n && leg.fee <= feeCap &&
    leg.amount === amount && amount > 0n, 'Amount or fee mismatch');
  const show = (n: bigint) => fromAtomic(coin,n) + ' ' + coin.toUpperCase();
  check(leg.message === [
    'Send ' + show(amount) + ' to ' + destination,
    'Maximum network fee: ' + show(leg.fee),
    'Total debit: ' + show(amount + leg.fee),
  ].join('\n'), 'Exact fee consent mismatch');
}

export function replay(coin: Coin, e: Evidence) {
  const amount = toAtomic(coin,examples[coin].amount);
  const feeCap = toAtomic(coin,examples[coin].feeCap);
  const budget = SPEND_CAPS[coin];
  check(amount <= budget.perSend && 2n * amount <= budget.perRun && feeCap <= budget.feeCap,
    'Example exceeds test budget');
  const {index,displayed,derived,primary} = e.grant;
  const privacy = coin === 'xmr' || coin === 'wow';
  check([e.recipient,primary,displayed,e.returnAddress,e.before.profile,e.restored.profile].every(
    value => typeof value === 'string' && /^\S+$/.test(value)), 'Missing profile or address');
  check(new Set([primary,displayed,e.returnAddress]).size === 3 && displayed === derived &&
    Number.isSafeInteger(index) && index > 0 && index <= (privacy ? 199 : 19), 'Unsafe fresh destination');
  check(e.openingBalance === 0n, 'Use an empty isolated recipient');
  payment(coin,e.funding,displayed,amount,feeCap);
  check(e.before.profile !== e.restored.profile && e.restored.profile === e.sweep.profile,
    'Return must use a separate restored profile');
  for (const scan of [e.before,e.restored]) {
    requireAllocator(scan.capabilities, coin, e.scope);
    check(scan.wallet === e.recipient && scan.complete === true && scan.outputs.length === 1,
      'Incomplete or ambiguous receipt scan');
    const output = scan.outputs[0]!;
    check(output.txid === e.funding.txid && output.amount === amount && output.account === 0 &&
      output.index === index && output.unlocked === true, 'Wrong, missing or locked receipt');
    check(privacy ? typeof output.input === 'string' && /^[a-f0-9]{64}$/.test(output.input) && !/^0+$/.test(output.input)
      : typeof output.input === 'string' && output.input.startsWith(e.funding.txid + ':') &&
        /^(0|[1-9]\d*)$/.test(output.input.slice(65)) && Number(output.input.slice(65)) <= 0xffffffff,
      'Unbound funded output');
  }
  const owned = e.before.outputs[0]!.input;
  check(e.restored.outputs[0]!.input === owned && e.sweep.inputs.length === 1 && e.sweep.inputs[0] === owned,
    'Return did not consume the exact funded output');
  check(typeof e.sweep.fee === 'bigint', 'Missing fee');
  payment(coin,e.sweep,e.returnAddress,amount-e.sweep.fee,feeCap);
  check(e.funding.txid !== e.sweep.txid && e.returned.txid === e.sweep.txid &&
    e.returned.credit === e.sweep.amount && e.returned.recipientRemainder === 0n, 'Return not reconciled');
  check(Number.isSafeInteger(e.nextIndex) && e.nextIndex > index &&
    e.nextIndex <= (privacy ? 199 : index+20), 'Reused or out-of-range address');
}
