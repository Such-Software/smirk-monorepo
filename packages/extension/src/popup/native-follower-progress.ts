import type { NativeFollowerView } from './native-follower-coordinator';
import type { NativeTakerAction } from './native-swap-session';

/** Plain-language progress for the taker. Pure: no I/O, no authority. */
export interface ProgressStage { readonly id: string; readonly label: string; readonly state: 'done' | 'active' | 'pending' | 'failed'; readonly detail?: string | undefined }
type Taker = Pick<NativeFollowerView, 'phase' | 'listening' | 'acks' | 'accepts' | 'messages' | 'backupFile' | 'backupVersion' | 'depositOutcome' | 'claimCredit' | 'tradeDeadline'>
  & Partial<Pick<NativeFollowerView, 'closedFrom' | 'economic' | 'lockWait' | 'lastCheckedAt' | 'relay' | 'deliveries' | 'signedDeposit' | 'depositWait'>>;

export function followerPollDelay(taker: Pick<Taker, 'depositWait'>, initial = false): number {
  const wait = taker.depositWait;
  if (wait?.reason === 'unreachable') return 60_000;
  if (wait) return Math.min(60_000, 30_000 + 10_000 * Math.max(0, wait.attempts - 1));
  return initial ? 1_500 : 20_000;
}

const stageOf: Record<string, number> = {
  selected: 0, 'connect-prepared': 0, 'awaiting-ack': 0,
  'ack-accepted': 1, 'bid-prepared': 1, 'awaiting-accept': 1,
  'msg3-prepared': 2, 'awaiting-msg4': 2,
  'lock-retained': 3, 'recovery-ready': 3, 'deposit-signed': 3, 'deposit-submitted': 3, 'deposit-unknown': 3,
  'deposit-observed': 4, 'claim-ready': 4, 'swipe-ready': 4, 'sweep-prepared': 4, 'sweep-signed': 4,
  'claim-submitted': 5, 'recovery-submitted': 4, completed: 6,
};
/** True once our coins are (or may be) on-chain and a refund path matters. */
export function fundsLocked(phase: string): boolean { return ['deposit-submitted','deposit-unknown','deposit-observed','claim-ready','swipe-ready','sweep-prepared','sweep-signed'].includes(phase); }
export function takerStageIndex(phase: string): number { return stageOf[phase] ?? 0; }

/** The phase that describes where the trade stands, looking through a closed session to the phase it closed in. */
export function takerEffectivePhase(taker: Pick<Taker, 'phase' | 'closedFrom'>): string { return taker.phase === 'closed' ? taker.closedFrom ?? 'selected' : taker.phase; }
export function takerStages(taker: Taker, u: string, q: string): ProgressStage[] {
  const phase = takerEffectivePhase(taker), stopped = taker.phase === 'closed';
  const at = takerStageIndex(phase);
  const complete = phase === 'completed' && taker.claimCredit?.state === 'verified' || phase === 'completed' && !stopped;
  const recovering = ['swipe-ready', 'sweep-prepared', 'sweep-signed', 'recovery-submitted'].includes(phase);
  const labels: [string, string, string?][] = [
    ['connect', 'Contact the other side'],
    ['terms', 'Agree on terms'],
    ['their-lock', `Wait for their ${u} lock`, 'Usually a few minutes while their transaction confirms.'],
    ['fund', `Lock your ${q}`, 'The recovery file is saved, the lock is signed, then the file is saved again with the signed lock before it is sent.'],
    ['confirm', 'Wait for confirmations and release', 'Both chains need confirmations; this is the longest step.'],
    ['claim', `Receive your ${u}`],
  ];
  return labels.map(([id, label, detail], i) => {
    // A closed session marks the step it stopped in, never the remaining steps, as finished.
    const state: ProgressStage['state'] = complete || i < at ? 'done' : i === at ? (recovering || stopped ? 'failed' : 'active') : 'pending';
    return { id, label: id === 'confirm' && recovering ? 'Refund in progress' : label, state, detail: state === 'active' || state === 'failed' ? detail : undefined };
  });
}

export interface AutoStep { readonly action: NativeTakerAction; readonly id?: string; readonly poll?: boolean }
/**
 * The next non-consent protocol step, if any. Consent steps (start, fund) are never returned here:
 * `fundConsented` is set only by the user's explicit Fund confirmation.
 */
export function nextAutoStep(taker: Taker, fundConsented: boolean): AutoStep | null {
  const listen: AutoStep | null = taker.listening ? null : { action: 'listen' };
  switch (taker.phase) {
    case 'connect-prepared': return { action: 'publish-connect' };
    case 'awaiting-ack': return taker.acks[0] ? { action: 'accept-ack', id: taker.acks[0].digest32 } : listen;
    case 'ack-accepted': return { action: 'prepare-bid' };
    case 'bid-prepared': return { action: 'publish-bid' };
    case 'awaiting-accept': {
      const verified = taker.accepts.find(g => g.state === 'verified');
      if (verified) return { action: 'prepare-msg3', id: verified.parentId28 };
      const complete = taker.accepts.find(g => g.state === 'complete-unverified');
      return complete ? { action: 'verify-accept', id: complete.parentId28 } : listen;
    }
    case 'msg3-prepared': return { action: 'publish-msg3' };
    case 'awaiting-msg4': { const lock = taker.messages.find(m => m.stage === 'lock'); return lock ? { action: 'retain-lock', id: lock.digest32 } : listen; }
    case 'lock-retained': return { action: 'prepare-recovery' };
    case 'recovery-ready': case 'deposit-signed': {
      if (!fundConsented) return null;
      const need = taker.phase === 'recovery-ready' ? 'base' : 'signed';
      if (taker.backupVersion === need) return taker.phase === 'recovery-ready' ? { action: 'prepare-deposit' } : { action: 'broadcast-deposit' };
      return fileStep(taker.backupFile.phase);
    }
    case 'deposit-submitted': case 'deposit-unknown': return { action: 'observe-deposit', poll: true };
    case 'deposit-observed': {
      // The newest release is this swap's; an older one on the relay may belong to another swap.
      const claim = [...taker.messages].reverse().find(m => m.stage === 'claim');
      return claim ? { action: 'prepare-claim', id: claim.digest32 } : taker.listening ? { action: 'observe-deposit', poll: true } : { action: 'listen' };
    }
    case 'claim-ready': return { action: 'dispatch-claim' };
    case 'claim-submitted': case 'completed': return taker.claimCredit?.state === 'verified' ? null : { action: 'observe-claim-credit', poll: true };
    default: return null;
  }
}
// The session owns the negotiation once the user starts. Only explicit funding approval
// lets this scheduler enter the deposit, claim and backup sequence.
export function sessionAutoStep(taker: Taker, funded: boolean): AutoStep | null {
  if (!funded && !['connect-prepared','awaiting-ack','ack-accepted','bid-prepared','awaiting-accept','msg3-prepared','awaiting-msg4','lock-retained'].includes(taker.phase)) return null;
  return nextAutoStep(taker, funded);
}

/** The recovery file is one visible step: prepare, save, reopen, verify chain without extra buttons. */
export function fileStep(phase: string): AutoStep | null {
  switch (phase) {
    case 'not-prepared': case 'verified': return { action: 'prepare-file' };
    case 'verify': return { action: 'verify-file' };
    default: return null; // 'save' and 'reopen' are file gestures, handled by the panel
  }
}
export function fileGesture(phase: string): 'save' | 'reopen' | null { return phase === 'save' ? 'save' : phase === 'reopen' ? 'reopen' : null; }

export interface TakerNotice { readonly tone: 'info' | 'warn' | 'error'; readonly what: string; readonly funds: string; readonly next: string }
/** Every message says what happened, whether funds are safe, and what happens next. */
export function takerNotice(taker: Taker, u: string, q: string, message: string | null, now: Date, _formatTime?: (s: number) => string, canRetry = true): TakerNotice | undefined {
  // Funds wording follows the session's broadcast state, including after the session closed.
  const locked = takerFundsMayHaveLeft(taker);
  const funds = locked ? depositStatus(taker, q) : `Nothing has left your wallet yet.`;
  if (message) return { tone: 'error', what: message, funds, next: locked ? 'Keep this window open. If this swap stops, open it from Saved swaps with your recovery file.' : canRetry ? 'Tap Try again. Nothing is lost by retrying.' : 'Go back to Swap and start again. Nothing is lost.' };
  void now; void u;
  return undefined;
}

/** 'refunded' needs a confirmed refund; the follower owner has no refund confirmation observer yet, so only 'refund-sent' is produced. */
export function depositStatus(taker: Taker, q: string): string {
  const phase = takerEffectivePhase(taker);
  if (phase === 'deposit-unknown' && !(Number(taker.depositWait?.confirmations) > 0))
    return `Your ${q} deposit may have been sent. Keep your recovery file and do not send it again.`;
  if (phase === 'deposit-submitted' && !(Number(taker.depositWait?.confirmations) > 0))
    return `Your ${q} deposit was submitted. Keep your recovery file.`;
  return `Your ${q} is locked in the swap. Your recovery file can claim or refund it.`;
}
export type TakerOutcomeKind = 'in-progress' | 'monitoring-paused' | 'expired' | 'refund-sent' | 'refunded' | 'complete' | 'failed';
export interface TakerOutcome { readonly kind: TakerOutcomeKind; readonly label: string; readonly detail?: string; readonly retryable: boolean }
/** True once our deposit was broadcast, or may have been. Before that, nothing has left the wallet. */
export function takerFundsMayHaveLeft(taker: Pick<Taker, 'phase' | 'closedFrom' | 'depositOutcome'>): boolean {
  return taker.depositOutcome !== 'none' || fundsLocked(takerEffectivePhase(taker)) || ['claim-submitted', 'completed', 'recovery-submitted'].includes(takerEffectivePhase(taker));
}
/**
 * One structured outcome for the screen and for recorders. `closed` is the session closure; `deadlineSec` is the
 * applicable trade or funding cutoff, or the offer expiry before connection. Presentation only.
 */
export function takerOutcome(taker: Taker, q: string, closed: boolean, nowSec: number, deadlineSec: number | null): TakerOutcome {
  const phase = takerEffectivePhase(taker), stopped = closed || taker.phase === 'closed';
  if (taker.claimCredit?.state === 'verified') return { kind: 'complete', label: 'Swap complete', retryable: false };
  const effect = taker.economic?.effect;
  if (phase === 'recovery-submitted' && effect && effect.kind !== 'claim' && effect.outcome === 'submitted')
    return { kind: 'refund-sent', label: 'Refund sent', detail: 'The network accepted the refund. It is not confirmed yet; check the transaction on the explorer.', retryable: false };
  const moved = takerFundsMayHaveLeft(taker), expired = deadlineSec !== null && nowSec >= deadlineSec;
  if (stopped && moved) return { kind: 'monitoring-paused', label: 'Monitoring paused', detail: `This window stopped watching the swap. ${depositStatus(taker, q)} Open it from Saved swaps to continue.`, retryable: false };
  if (!moved && expired) return { kind: 'expired', label: 'Swap expired', detail: `This swap expired before your ${q} was locked. Nothing left your wallet.`, retryable: false };
  if (stopped) return { kind: 'failed', label: 'Swap stopped', detail: `This swap stopped before your ${q} was locked. Nothing left your wallet.`, retryable: false };
  return { kind: 'in-progress', label: 'Swap in progress', retryable: true };
}
export interface TakerWaiting { readonly headline: string; readonly lines: readonly string[]; readonly checked?: string }
const WAITING_FOR_ACCEPT = ['awaiting-accept', 'msg3-prepared', 'awaiting-msg4'];
/**
 * Quiet copy for the long waits after our request is published. `clock` formats a wall-clock ms value.
 * "Your coin is still in your wallet" appears only when the session shows nothing was broadcast.
 */
export function takerWaiting(taker: Taker, u: string, q: string, clock: (ms: number) => string): TakerWaiting | undefined {
  const phase = taker.phase;
  const checked = taker.lastCheckedAt ? `Last checked at ${clock(taker.lastCheckedAt)}` : undefined;
  const line = (base: string | undefined) => taker.relay === 'reconnecting' ? `Reconnecting.${base ? ` ${base}` : ''}` : base;
  const safe = !takerFundsMayHaveLeft(taker) && !taker.signedDeposit;
  if (phase === 'awaiting-msg4' && taker.lockWait)
    return { headline: `Waiting for ${u} confirmations`, lines: [`Their ${u} lock is on-chain: ${taker.lockWait.confirmations} of ${taker.lockWait.required} confirmations.`, ...(safe ? [`Your ${q} is still in your wallet.`] : []), 'Keep this swap window open. Swap steps pause in the background and resume when you return.'], ...(line(checked) ? { checked: line(checked)! } : {}) };
  if (['deposit-submitted', 'deposit-unknown'].includes(phase) || phase === 'deposit-observed' && !taker.messages.some(m => m.stage === 'claim'))
    return { headline: phase === 'deposit-observed' ? 'Waiting for the other wallet to release' : `Checking your ${q} deposit`,
      lines: [depositStatus(taker, q), ...(taker.depositWait && phase !== 'deposit-observed' ? [typeof taker.depositWait.confirmations === 'number'
        ? `Your ${q} lock has ${taker.depositWait.confirmations} of 10 confirmations.`
        : `Waiting for confirmation data.`] : []), "Keep this swap window open. Swap steps pause in the background and resume when you return."],
      ...(line(checked) ? { checked: line(checked)! } : {}) };
  if (!WAITING_FOR_ACCEPT.includes(phase)) return undefined;
  return { headline: 'Waiting for the other wallet to accept', lines: [safe ? `Your request was sent. Your ${q} is still in your wallet.` : 'Your request was sent.', 'Keep this swap window open. Swap steps pause in the background and resume when you return.'], ...(line(checked) ? { checked: line(checked)! } : {}) };
}
