/**
 * Session-owned progression for the taker. The swap screen used to drive these steps from a component effect, so
 * leaving the screen stopped them although the session lived on. The session owner now runs them.
 *
 * What it runs:
 * - Every step `nextAutoStep` returns before funding (listening, publishing, verifying, waiting on the peer).
 * - After the user approves funding: the recovery file preparation and verification, the deposit signature and its
 *   broadcast, the deposit observation, and the claim. The broadcast runs only when the signed fee is within the
 *   cap the user reviewed; anything above it pauses for the user.
 *
 * What it never runs:
 * - Consent steps (starting the swap, approving funding).
 * - The recovery file save and reopen gestures. Those need the visible swap screen and stay with the panel.
 * - A step that just failed. It pauses until the phase changes or the user retries.
 */
import { nextAutoStep, type AutoStep } from './native-follower-progress';
import type { NativeFollowerView } from './native-follower-coordinator';
import type { NativeTakerAction } from './native-swap-session';

export interface TakerAutopilotState {
  readonly funding: 'not-approved' | 'approved';
  readonly paused: null | 'fee-above-cap' | 'failed';
  readonly failedAction: NativeTakerAction | null;
  readonly message: string | null;
}
export interface TakerAutopilotHost {
  /** The live taker and its identity, or null when there is none or the session cannot act now. */
  current(): Readonly<{ identity: object; view: NativeFollowerView; sessionBusy: boolean; closed: boolean }> | null;
  request(action: NativeTakerAction, id?: string): Promise<void>;
  changed(): void;
  readonly setTimeout?: (fn: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
}
const POLL_FIRST_MS = 1500, POLL_NEXT_MS = 20000;
/**
 * After the evidence endpoint says not yet, wait longer: repeated 5xx answers make Chrome throttle the extension's
 * requests ("Request throttled"). 30 s, then 40 s and 50 s, capped at 60 s; a failed or throttled request waits 60 s.
 */
export function pollDelayMs(view: Pick<NativeFollowerView, 'depositWait'>, polls: number): number {
  if (polls === 0) return POLL_FIRST_MS;
  const wait = view.depositWait;
  if (!wait) return POLL_NEXT_MS;
  if (wait.reason === 'unreachable') return 60000;
  return Math.min(60000, 30000 + 10000 * Math.max(0, wait.attempts - 1));
}
const keyOf = (view: NativeFollowerView, step: AutoStep) => `${view.phase}:${step.action}:${step.id ?? ''}:${view.listening}:${view.backupFile.phase}:${view.backupVersion}`;

export class TakerAutopilot {
  readonly #host: TakerAutopilotHost;
  #identity: object | null = null; #feeCap: bigint | null = null; #approved = false;
  #paused: TakerAutopilotState['paused'] = null; #failedAction: NativeTakerAction | null = null; #failedPhase: string | null = null; #message: string | null = null;
  #running = false; #lastKey = ''; #timer: unknown; #timerKey = ''; #polls = 0; #closed = false;
  constructor(host: TakerAutopilotHost) { this.#host = host; }
  state(): TakerAutopilotState {
    return Object.freeze({ funding: this.#approved ? 'approved' : 'not-approved', paused: this.#paused, failedAction: this.#failedAction, message: this.#message });
  }
  /** Bind to a new taker. `feeCapAtoms` is the per-transaction fee cap the user reviewed when taking the offer. */
  attach(identity: object, feeCapAtoms: string | null): void {
    this.#reset(); this.#identity = identity;
    this.#feeCap = feeCapAtoms !== null && /^[1-9][0-9]{0,19}$/.test(feeCapAtoms) ? BigInt(feeCapAtoms) : null;
    this.kick();
  }
  detach(): void { this.#reset(); }
  close(): void { this.#closed = true; this.#reset(); }
  /** The user's explicit funding approval for the attached taker only. */
  approveFunding(identity: object, acceptFeeAtoms?: string): void {
    if (this.#closed || identity !== this.#identity) throw new Error('The swap changed before funding was approved.');
    // Approving a fee above the reviewed cap is a new, explicit decision for that exact fee.
    if (acceptFeeAtoms !== undefined) { if (!/^[1-9][0-9]{0,19}$/.test(acceptFeeAtoms)) throw new Error('The fee to approve is invalid.'); this.#feeCap = BigInt(acceptFeeAtoms); }
    this.#approved = true; if (this.#paused === 'fee-above-cap') this.#paused = null; this.#host.changed(); this.kick();
  }
  /** Clear a pause and run the current step again. A fee above the cap still needs a new approval. */
  retry(): void {
    if (this.#paused === 'failed') { this.#paused = null; this.#failedAction = null; this.#failedPhase = null; this.#message = null; this.#lastKey = ''; }
    this.#clearTimer(); this.#host.changed(); this.kick();
  }
  /** Re-evaluate. Called on every session change; cheap and idempotent. */
  kick(): void {
    if (this.#closed || this.#running || !this.#identity) return;
    const current = this.#host.current();
    if (!current || current.identity !== this.#identity) { if (!current) this.#clearTimer(); return; }
    const view = current.view;
    if (current.closed || current.sessionBusy || view.busy || view.foregroundSuspended || view.phase === 'closed') return;
    if (this.#paused === 'failed') { if (view.phase === this.#failedPhase) return; this.#paused = null; this.#failedAction = null; this.#failedPhase = null; this.#message = null; }
    const step = nextAutoStep(view, this.#approved);
    if (!step) { this.#clearTimer(); return; }
    if (step.action === 'broadcast-deposit' && !this.#feeWithinCap(view)) {
      if (this.#paused !== 'fee-above-cap') { this.#paused = 'fee-above-cap'; this.#approved = false; this.#host.changed(); }
      return;
    }
    const key = keyOf(view, step);
    if (step.poll) {
      if (this.#timer !== undefined && this.#timerKey === key) return;
      this.#clearTimer(); this.#timerKey = key;
      const set = this.#host.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
      this.#timer = set(() => { this.#timer = undefined; this.#timerKey = ''; this.#polls++; this.#fire(step, null); }, pollDelayMs(view, this.#polls));
      return;
    }
    if (key === this.#lastKey) return;
    this.#clearTimer(); this.#fire(step, key);
  }
  #feeWithinCap(view: NativeFollowerView): boolean {
    const fee = view.signedDeposit?.feeAtoms;
    return this.#feeCap !== null && typeof fee === 'string' && /^[0-9]{1,20}$/.test(fee) && BigInt(fee) <= this.#feeCap;
  }
  #fire(step: AutoStep, key: string | null): void {
    const identity = this.#identity, before = this.#host.current();
    if (!identity || !before || before.identity !== identity) return;
    this.#running = true; if (key) this.#lastKey = key;
    const phase = before.view.phase;
    let done: Promise<void>;
    try { done = this.#host.request(step.action, step.id); } catch (error) { done = Promise.reject(error); }
    void done.then(() => { this.#running = false; if (this.#identity === identity) this.kick(); }, error => {
      this.#running = false; if (this.#identity !== identity) return;
      // Another action held the session. Not a failure: the next change re-evaluates.
      if ((error as { cause?: unknown } | null)?.cause === 'busy') { if (key) this.#lastKey = ''; return; }
      this.#paused = 'failed'; this.#failedAction = step.action; this.#failedPhase = phase;
      this.#message = error instanceof Error && error.message ? error.message : 'The step did not complete. Its outcome is unknown.';
      try { console.error('[swap-owner] automatic step paused', { action: step.action, phase, message: String(this.#message).slice(0, 300) }); } catch { /* diagnostics only */ }
      this.#host.changed();
    });
  }
  #clearTimer(): void { if (this.#timer !== undefined) (this.#host.clearTimeout ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>)))(this.#timer); this.#timer = undefined; this.#timerKey = ''; }
  #reset(): void {
    this.#clearTimer(); this.#identity = null; this.#feeCap = null; this.#approved = false; this.#paused = null; this.#failedAction = null;
    this.#failedPhase = null; this.#message = null; this.#lastKey = ''; this.#polls = 0; this.#running = false;
  }
}
