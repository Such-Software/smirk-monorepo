import type { NativeFollowerView } from './native-follower-coordinator';
import type { NativeTakerAction } from './native-swap-session';

/** Plain-language progress for the taker. Pure: no I/O, no authority. */
export interface ProgressStage { readonly id: string; readonly label: string; readonly state: 'done' | 'active' | 'pending' | 'failed'; readonly detail?: string | undefined }
type Taker = Pick<NativeFollowerView, 'phase' | 'listening' | 'acks' | 'accepts' | 'messages' | 'backupFile' | 'backupVersion' | 'depositOutcome' | 'claimCredit' | 'tradeDeadline'>;

const stageOf: Record<string, number> = {
  selected: 0, 'connect-prepared': 0, 'awaiting-ack': 0,
  'ack-accepted': 1, 'bid-prepared': 1, 'awaiting-accept': 1,
  'msg3-prepared': 2, 'awaiting-msg4': 2,
  'lock-retained': 3, 'recovery-ready': 3, 'deposit-signed': 3, 'deposit-submitted': 3, 'deposit-unknown': 3,
  'deposit-observed': 4, 'claim-ready': 4, 'swipe-ready': 4, 'sweep-prepared': 4, 'sweep-signed': 4,
  'claim-submitted': 5, completed: 6, closed: 6,
};
/** True once our coins are (or may be) on-chain and a refund path matters. */
export function fundsLocked(phase: string): boolean { return ['deposit-submitted','deposit-unknown','deposit-observed','claim-ready','swipe-ready','sweep-prepared','sweep-signed'].includes(phase); }
export function takerStageIndex(phase: string): number { return stageOf[phase] ?? 0; }

export function takerStages(taker: Taker, u: string, q: string): ProgressStage[] {
  const at = takerStageIndex(taker.phase);
  const complete = taker.phase === 'completed';
  const recovering = ['swipe-ready', 'sweep-prepared', 'sweep-signed'].includes(taker.phase);
  const labels: [string, string, string?][] = [
    ['connect', 'Contact the other side'],
    ['terms', 'Agree on terms'],
    ['their-lock', `Wait for their ${u} lock`, 'Usually a few minutes while their transaction confirms.'],
    ['fund', `Lock your ${q}`, 'Your recovery file is saved first, then the lock is signed and sent.'],
    ['confirm', 'Wait for confirmations and release', 'Both chains need confirmations; this is the longest step.'],
    ['claim', `Receive your ${u}`],
  ];
  return labels.map(([id, label, detail], i) => {
    const state: ProgressStage['state'] = complete || i < at ? 'done' : i === at ? (recovering ? 'failed' : 'active') : 'pending';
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
      const claim = taker.messages.find(m => m.stage === 'claim');
      return claim ? { action: 'prepare-claim', id: claim.digest32 } : taker.listening ? { action: 'observe-deposit', poll: true } : { action: 'listen' };
    }
    case 'claim-ready': return { action: 'dispatch-claim' };
    case 'claim-submitted': case 'completed': return taker.claimCredit?.state === 'verified' ? null : { action: 'observe-claim-credit', poll: true };
    default: return null;
  }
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
export function takerNotice(taker: Taker, u: string, q: string, message: string | null, now: Date, formatTime: (s: number) => string): TakerNotice | undefined {
  const locked = fundsLocked(taker.phase);
  const funds = locked
    ? `Your ${q} is locked on-chain. ${taker.tradeDeadline ? `If the swap does not finish it refunds automatically ${formatTime(taker.tradeDeadline)}.` : 'If the swap does not finish it refunds automatically.'}`
    : `Nothing has left your wallet yet.`;
  if (message) return { tone: 'error', what: message, funds, next: locked ? 'Keep this window open. The wallet retries and refunds on its own.' : 'Tap Try again. Nothing is lost by retrying.' };
  if (taker.phase === 'deposit-unknown') return { tone: 'warn', what: `We could not confirm that the ${q} lock was broadcast.`, funds, next: 'The wallet is checking the chain. Do not send it again.' };
  void now; void u;
  return undefined;
}
