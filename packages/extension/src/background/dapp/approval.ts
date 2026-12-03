/**
 * Chrome-side `ApprovalHandler`. Opens the popup as a standalone
 * window scoped to a single pending request, waits for the popup to
 * write back the user's decision, returns it.
 *
 * **Why a standalone window, not the action popup?** The action
 * popup closes on focus loss: a long approval flow (read message
 * → think → click) often loses focus to the page being dappified,
 * making the prompt disappear mid-decision. A `chrome.windows.create`
 * popup stays open until the popup code closes it explicitly.
 *
 * Pending requests and decisions live in session storage. The popup
 * sends periodic messages while a payment window is open to keep the
 * worker's original response channel alive.
 *
 * **Abuse control.** Every consent-gated method lands here, and
 * `chrome.windows.create({ focused: true })` steals focus, so an
 * unthrottled handler lets any page open approval windows in a loop
 * until the browser is unusable (and spam the user into clicking
 * through). Three bounds, all enforced below:
 *   1. one approval window at a time (requests serialise on a queue),
 *   2. a bounded queue, and an origin that isn't connected yet never
 *      queues at all (it is rejected while a prompt is open, since
 *      it can generate those requests at will),
 *   3. a per-origin sliding-window cap on how many prompts an origin
 *      may open.
 * The counters are module state, so an SW eviction resets them. That
 * is fine: a page spamming requests keeps the SW alive, and the
 * one-window invariant is what the counters exist to protect.
 */

import {
  PAYMENT_STATUS_UNKNOWN,
  type ApprovalHandler,
  type ApprovalRequest,
  type ApprovalResult,
} from '@such-software/smirk-dapp-api';

import { chromeStoragePermissionStore } from './permissions';

const PENDING_PREFIX = 'smirk:dapp:approval-pending:';
const RESULT_PREFIX = 'smirk:dapp:approval-result:';

const PAYMENT_APPROVAL_WINDOW_MS = 4.5 * 60_000;

function paymentStartedKey(id: string): string {
  return `${pendingKey(id)}:started`;
}

/** How many requests may wait behind the open prompt before the rest
 *  are rejected. Small on purpose: a queued request is a window the
 *  user will be shown, so the queue is a spam budget, not a buffer. */
const MAX_QUEUED_APPROVALS = 3;
/** Sliding window for the per-origin prompt cap. */
const ORIGIN_RATE_WINDOW_MS = 60_000;
/** Prompts a single origin may open per `ORIGIN_RATE_WINDOW_MS`. Well
 *  above what a human can click through, so a real dapp flow (connect,
 *  sign, pay) never sees it. */
const MAX_PROMPTS_PER_ORIGIN = 10;

function pendingKey(id: string): string {
  return `${PENDING_PREFIX}${id}`;
}
function resultKey(id: string): string {
  return `${RESULT_PREFIX}${id}`;
}

let counter = 0;
function nextId(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${counter.toString(36)}`;
}

/** Tail of the approval queue. Resolved (never rejected) when the
 *  holder releases the slot, so a failed approval cannot poison the
 *  queue for the next one. */
let queueTail: Promise<void> = Promise.resolve();
/** Requests currently holding OR waiting for the single slot. */
let slotHolders = 0;
/** origin -> unix ms of the prompts it opened inside the rate window. */
const promptsByOrigin = new Map<string, number[]>();

/** Drop origins whose most recent prompt fell out of the rate window,
 *  so a page that cycles through subdomains can't grow the map. */
function pruneOriginPrompts(now: number): void {
  for (const [origin, hits] of promptsByOrigin) {
    const last = hits[hits.length - 1];
    if (last === undefined || now - last >= ORIGIN_RATE_WINDOW_MS) {
      promptsByOrigin.delete(origin);
    }
  }
}

/** True when this origin has already opened its allowance of prompts.
 *  Records the prompt when it doesn't (only opened prompts count, so a
 *  rejected burst can't lock an origin out for longer than it earned). */
function rateLimitOrigin(origin: string, now: number): boolean {
  const hits = (promptsByOrigin.get(origin) ?? []).filter(
    (t) => now - t < ORIGIN_RATE_WINDOW_MS,
  );
  if (hits.length >= MAX_PROMPTS_PER_ORIGIN) {
    promptsByOrigin.set(origin, hits);
    return true;
  }
  hits.push(now);
  promptsByOrigin.set(origin, hits);
  return false;
}

/** Run `open` with exclusive ownership of the one approval window.
 *  Each caller parks on the previous caller's release and always
 *  releases its own, including on throw, so nothing deadlocks the
 *  queue. */
async function withApprovalSlot(
  open: () => Promise<ApprovalResult>,
): Promise<ApprovalResult> {
  const previous = queueTail;
  let release: () => void = () => undefined;
  queueTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await open();
  } finally {
    release();
  }
}

/** Public format the popup reads. Same shape the popup writes back
 *  to `smirk:dapp:approval-result:<id>` when the user decides. */
export interface PendingApproval {
  id: string;
  request: ApprovalRequest;
  /** Unix ms when the SW posted the prompt. Popup may show "open
   *  for Ns" to remind the user the request is theirs. */
  createdAt: number;
  paymentDeadline?: number;
  desktopSignIn?: true;
}

export function chromePopupApprovalHandler(desktopSignIn = false): ApprovalHandler {
  const permissions = chromeStoragePermissionStore();
  return async function requestApproval(
    req: ApprovalRequest,
  ): Promise<ApprovalResult> {
    const origin = req.origin.origin;
    // Take the place in line synchronously: the checks below await
    // storage, and without the reservation a burst of concurrent
    // requests would all read an empty queue and pile in together.
    const ahead = slotHolders;
    slotHolders += 1;
    try {
      if (ahead > 0) {
        if (ahead > MAX_QUEUED_APPROVALS) {
          throw new Error(
            'Smirk: too many approval requests are already waiting. Answer the open prompt first.',
          );
        }
        // An origin with no grant yet can produce these at will, so it
        // never gets to hold a place in the queue; it is told to retry
        // once the user has dealt with the open prompt.
        const perm = await permissions.get(origin);
        if (!perm) {
          throw new Error(
            'Smirk: another approval prompt is already open. Answer it, then try again.',
          );
        }
      }
      const now = Date.now();
      pruneOriginPrompts(now);
      if (rateLimitOrigin(origin, now)) {
        throw new Error(
          'Smirk: too many approval prompts from this site. Try again in a minute.',
        );
      }
      return await withApprovalSlot(() => openApprovalWindow(req, now, desktopSignIn));
    } finally {
      slotHolders -= 1;
    }
  };
}

/** The single-prompt flow: post the pending request, open the window,
 *  wait for the decision, clean both up. Runs while holding the slot. */
async function openApprovalWindow(
  req: ApprovalRequest,
  requestedAt: number,
  desktopSignIn: boolean,
): Promise<ApprovalResult> {
  const id = nextId();
  const paymentDeadline = req.kind === 'requestPayment' ? requestedAt + PAYMENT_APPROVAL_WINDOW_MS : undefined;
  if (paymentDeadline !== undefined && Date.now() >= paymentDeadline) return expiredPayment();
  const pending: PendingApproval = {
    id, request: req, createdAt: Date.now(),
    ...(desktopSignIn ? {desktopSignIn: true as const} : {}),
    ...(paymentDeadline === undefined ? {} : { paymentDeadline }),
  };
  let windowId: number | undefined;
  await chrome.storage.session.set({ [pendingKey(id)]: pending });

  try {
    const win = await chrome.windows.create({
      url: chrome.runtime.getURL(`popup.html#${desktopSignIn ? 'desktop-login' : 'approval'}/${id}`),
      type: 'popup',
      width: 420,
      height: 640,
      focused: true,
    });
    windowId = win?.id;
    if (windowId === undefined) throw Error('Smirk could not open the approval window.');
    return await waitForResult(id, windowId, paymentDeadline);
  } finally {
    if (windowId !== undefined) await chrome.windows.remove(windowId).catch(() => {});
    await chrome.storage.session.remove([pendingKey(id), resultKey(id), paymentStartedKey(id)]).catch(() => {});
  }
}

function expiredPayment(): ApprovalResult {
  return { kind: 'requestPayment', approved: true, result: { success: false, error: 'The payment approval expired. Start a new request from the site.' } };
}

function unknownPayment(): ApprovalResult {
  return { kind: 'requestPayment', approved: true, result: { success: false, error: PAYMENT_STATUS_UNKNOWN, outcomeUnknown: true } };
}

function waitForResult(id: string, windowId: number, paymentDeadline: number | undefined): Promise<ApprovalResult> {
  return new Promise((resolve, reject) => {
    const key = resultKey(id);
    const startedKey = paymentStartedKey(id);
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanUp = () => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      chrome.storage.onChanged.removeListener(listener);
      chrome.windows.onRemoved.removeListener(onWindowClosed);
      return true;
    };
    const settle = (result: ApprovalResult) => {
      if (cleanUp()) resolve(result);
    };
    const handleReadError = (error: unknown) => {
      if (paymentDeadline !== undefined) settle(unknownPayment());
      else if (cleanUp()) reject(error);
    };
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: chrome.storage.AreaName) => {
      if (area === 'session' && changes[key]?.newValue !== undefined) settle(changes[key].newValue as ApprovalResult);
    };
    const read = (reason: 'initial' | 'closed' | 'expired') => {
      void chrome.storage.session.get([key, startedKey]).then((existing) => {
        if (existing[key] !== undefined) settle(existing[key] as ApprovalResult);
        else if (reason === 'closed') settle(paymentDeadline !== undefined && existing[startedKey] ? unknownPayment() : { approved: false });
        else if (reason === 'expired' && !existing[startedKey]) settle(expiredPayment());
      }).catch(handleReadError);
    };
    const onWindowClosed = (closedId: number) => {
      if (closedId === windowId) read('closed');
    };
    chrome.storage.onChanged.addListener(listener);
    chrome.windows.onRemoved.addListener(onWindowClosed);
    if (paymentDeadline !== undefined) {
      timer = setTimeout(() => read('expired'), Math.max(0, paymentDeadline - Date.now()));
    }
    // The popup can publish before the listener attaches.
    read('initial');
  });
}

/** Popup-side helper. Used by the ApprovalScreen route to read the
 *  pending request and write the decision back. */
export const approvalPopupBridge = {
  async readPending(id: string, desktopSignIn = false): Promise<PendingApproval | null> {
    const res = await chrome.storage.session.get(pendingKey(id));
    const pending = res[pendingKey(id)] as PendingApproval | undefined;
    return pending && !!pending.desktopSignIn === desktopSignIn ? pending : null;
  },
  async assertPaymentActive(id: string): Promise<number> {
    const [pending, started] = await Promise.all([
      this.readPending(id),
      chrome.storage.session.get(paymentStartedKey(id)),
    ]);
    if (pending?.request.kind !== 'requestPayment' || pending.paymentDeadline === undefined ||
        Date.now() >= pending.paymentDeadline || started[paymentStartedKey(id)]) {
      throw Error('The payment approval is no longer active.');
    }
    return pending.paymentDeadline;
  },
  async beginPayment(id: string): Promise<void> {
    const deadline = await this.assertPaymentActive(id);
    await chrome.storage.session.set({ [paymentStartedKey(id)]: true });
    if (Date.now() >= deadline) throw Error('The payment approval expired.');
  },
  async writeResult(id: string, result: ApprovalResult): Promise<void> {
    await chrome.storage.session.set({ [resultKey(id)]: result });
  },
};
