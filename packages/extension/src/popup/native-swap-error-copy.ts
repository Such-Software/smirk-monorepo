/**
 * Plain words for native swap refusals. Pure presentation: no I/O, no authority.
 *
 * The protocol owner, the session and the pair parser refuse with short fixed causes
 * ("Protocol journal refused: artifact."). Those are precise for a log and useless on a
 * screen. This maps each cause to what happened and what to do next, and keeps the
 * cause as a short code so a tester can still quote it.
 *
 * The copy never says where funds are. A refusal alone does not prove whether a
 * broadcast happened, so the funds line always comes from the swap's own state.
 */
export interface SwapErrorCopy { readonly what: string; readonly next: string; readonly code: string | null }

type Row = readonly [what: string, next: string];
const owner: Readonly<Record<string, Row>> = Object.freeze({
  'deposit-preparation-stopped': ['Deposit preparation stopped before broadcast.', 'Keep your recovery file. Check this swap in Saved swaps before starting another deposit.'],
  arguments: ['The swap details did not pass the wallet\'s checks.', 'Review the amounts and settings, then try again.'],
  wallet: ['The wallet locked or changed while this step was running.', 'Unlock the wallet again and reopen this swap.'],
  backend: ['The backend did not answer, or its answer could not be verified.', 'Check your connection and try again in a moment.'],
  clock: ['A deadline for this step passed, or the device clock changed.', 'Check that the device time is correct, then try again.'],
  foreground: ['This window was not in front, so the step was paused.', 'Keep this window in front and try again.'],
  canceled: ['You canceled this step.', 'Start it again when you are ready.'],
  password: ['The password was not accepted.', 'Enter your wallet password again.'],
  entropy: ['The device could not produce secure random numbers.', 'Close other tabs, reopen the wallet and try again.'],
  capability: ['This wallet session is not allowed to run this step right now.', 'Reopen the swap window and unlock the wallet fully, then try again.'],
  artifact: ['The swap engine could not verify the data for this step.', 'Try again. If it keeps failing, continue from Saved swaps with your recovery file.'],
  storage: ['The wallet could not read or save this swap\'s data on this device.', 'Keep this browser profile and your recovery file, then try again.'],
  peer: ['The other wallet sent a message that did not verify.', 'Wait for a valid message, or go back and pick another offer.'],
  busy: ['Another swap step is still running.', 'Wait a few seconds and try again.'],
  retirement: ['The previous swap session is still closing.', 'Wait a few seconds and try again.'],
});
const session: Readonly<Record<string, Row>> = Object.freeze({
  changed: ['The swap moved on while this step was starting.', 'Check the current step and try again.'],
  closed: ['This swap session is closed.', 'Open the swap from Saved swaps to continue it.'],
  busy: owner.busy!,
  unavailable: ['This step is not available right now.', 'Reopen the swap window and try again.'],
  custody: ['The wallet is not unlocked for swaps.', 'Unlock the wallet fully and try again.'],
  surface: ['Swaps need the full wallet window.', 'Open the wallet window and continue there.'],
  phase: ['The swap is not at this step yet.', 'Wait for the current step to finish.'],
  record: ['The saved record for this swap or offer was not found.', 'Find offers again, or open the swap from Saved swaps.'],
  'outcome-unknown': ['The wallet could not confirm whether this step went through.', 'Do not repeat it by hand. The wallet checks again; keep your recovery file.'],
});
const pair: Row = ['This coin pair is not supported for peer-to-peer swaps.', 'Choose LTC/WOW or BTC/XMR.'];
const patterns: readonly [RegExp, (cause: string) => Row | undefined][] = [
  [/^(?:WOW|XMR) spend refused: (operation_lifetime_or_module_changed)\.?$/, () => ['The wallet could not finish this step in the original signing session.', 'Open the existing swap in Saved swaps to check its status before trying again.']],
  [/^Protocol journal refused: (.+?)\.?$/, cause => owner[cause] ?? (/storage/.test(cause) ? owner.storage : undefined)],
  [/^Native swap session refused: (.+?)\.?$/, cause => session[cause]],
  [/^Native chain pair refused: (.+?)\.?$/, () => pair],
];
const generic: Row = ['This step did not finish.', 'Try again. If it keeps failing, continue from Saved swaps with your recovery file.'];

/** Structured copy for one raw message. `code` is null when the message was already plain words. */
export function swapErrorCopy(raw: unknown): SwapErrorCopy {
  const text = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : '';
  for (const [pattern, pick] of patterns) {
    const match = pattern.exec(text.trim());
    if (!match) continue;
    const cause = match[1]!.slice(0, 48), [what, next] = pick(cause) ?? generic;
    return Object.freeze({ what, next, code: cause });
  }
  return Object.freeze({ what: text.trim() || generic[0], next: text.trim() ? '' : generic[1], code: null });
}
/** True when the message is a raw native refusal rather than words written for a person. */
export function isRawSwapRefusal(raw: unknown): boolean { return swapErrorCopy(raw).code !== null; }
/** One line for a plain alert: what happened, what to do, and the code in parentheses. */
export function swapErrorText(raw: unknown): string {
  const copy = swapErrorCopy(raw);
  return [copy.what, copy.next, copy.code ? `(Code: ${copy.code})` : ''].filter(Boolean).join(' ');
}
