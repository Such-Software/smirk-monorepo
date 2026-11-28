import type { NativeSwapSessionView } from './native-swap-session';
import type { NativePairId } from '@smirk/core';
import { atomicToText } from './format';
import { takerFundsMayHaveLeft, takerOutcome, takerWaiting } from './native-follower-progress';

export interface NativeActivity {
  pair: string;
  terms?: string;
  status: string;
  deadline?: { label: string; seconds: number };
}

/** Only copy user-facing public terms out of the owner document. */
export function nativeSwapActivity(
  view: NativeSwapSessionView,
  pair: NativePairId,
  now: number,
): NativeActivity {
  const [u, q] = pair.split('-') as [string, string];
  const amount = (value: string, asset: string) =>
    atomicToText(value, asset) + ' ' + asset.toUpperCase();
  const terms = (pay: string, from: string, receive: string, to: string) =>
    'Pay ' + amount(pay, from) + ' · Receive ' + amount(receive, to);
  const summary: NativeActivity = {
    pair: pair.replace('-', '/').toUpperCase(),
    status: 'Review saved swap',
  };
  const taker = view.taker;
  if (taker) {
    const agreed = view.takerTerms;
    const expires = agreed?.fundingDeadline ?? taker.tradeDeadline;
    if (agreed) summary.terms = terms(agreed.payPrivacyAtoms, q, agreed.receiveUtxoAtoms, u);
    const outcome = takerOutcome(taker, q.toUpperCase(), view.closed, now, expires);
    summary.status =
      outcome.kind === 'in-progress'
        ? taker.foregroundSuspended
          ? 'Swap messaging paused'
          : (takerWaiting(taker, u.toUpperCase(), q.toUpperCase(), (ms) =>
              new Date(ms).toLocaleTimeString(),
            )?.headline ?? outcome.label)
        : outcome.label;
    if (expires && !takerFundsMayHaveLeft(taker))
      summary.deadline = { label: 'Funding deadline', seconds: expires };
    return summary;
  }
  const reverse = view.reverseMaker ?? view.reverseRequester ?? view.reverseLeader;
  if (reverse) {
    const { amountFrom, amountTo } = reverse.offerAmounts;
    summary.terms = view.reverseMaker
      ? terms(amountFrom, q, amountTo, u)
      : terms(amountTo, u, amountFrom, q);
    summary.deadline = { label: 'Session deadline', seconds: reverse.tradeDeadline };
    summary.status = reverse.foregroundSuspended
      ? 'Swap messaging paused'
      : reverse.phase.replaceAll('-', ' ');
  }
  const maker = view.maker ?? view.reverseMaker;
  if (maker) {
    if (view.maker && view.proposal)
      summary.terms = terms(view.proposal.amount_from, u, view.proposal.amount_to, q);
    summary.status = maker.phase.replaceAll('-', ' ');
    if (maker.phase === 'awaiting-connect')
      summary.status =
        maker.offerExpiresAt && maker.offerExpiresAt <= now
          ? 'Offer expired'
          : maker.listening
            ? 'Listening for a peer'
            : 'Offer listening paused';
    if (maker.offerExpiresAt && maker.phase === 'awaiting-connect')
      summary.deadline = { label: 'Offer expires', seconds: maker.offerExpiresAt };
  }
  return summary;
}
