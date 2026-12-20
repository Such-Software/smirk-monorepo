/**
 * Opening Send on a draft another screen prepared: the Swap tab's deposit
 * (swap-handoff.ts) or a GoblinPay pay link pasted in Inbox.
 *
 * The draft and the route are one store update, so no reader of storage
 * (another window, the next launch after the popup closed) ever sees half of
 * a handoff: Send is either untouched or open on the draft.
 *
 * Send's own state is protected. A draft in progress is replaced only when
 * the user agrees. A Grin payment waiting for the recipient's reply is never
 * replaced: its sender context exists only in Send's fields, so replacing it
 * would leave the reply impossible to finalize. Send's own Cancel is the way
 * out of that exchange, and it also releases the reserved inputs.
 */
import { canonicalJson, type GoblinPayRequest, type SessionStateStore, type WizardState } from '@smirk/core';
import { SEND_WIZARD_ID, sendShowsReceipt, sendSubmissionUnverified } from '@smirk/ui';

/** The route Send renders on. */
export const SEND_ROUTE = 'home/send';

export interface SendScope { wallet: string; server: string; apiStyle: string }

export function scopedSendId(asset: string, scope: SendScope): string {
  return 'send-asset:' + JSON.stringify([scope.wallet, scope.server, scope.apiStyle, asset]);
}

function matchesScope(draft: WizardState, scope: SendScope): boolean {
  const saved = draft.fields.paymentScope;
  // Older drafts have no provenance. Keep them in their original shared slot.
  return saved === undefined || canonicalJson(saved) === canonicalJson(scope);
}

export function assetSendId(wizards: Record<string, WizardState>, asset: string, scope: SendScope): string {
  const scoped = scopedSendId(asset, scope);
  const shared = wizards[SEND_WIZARD_ID];
  if (shared?.fields.fromAssetId === asset && matchesScope(shared, scope) && !sendShowsReceipt(shared) &&
      (sendSubmissionUnverified(shared) || !wizards[scoped])) return SEND_WIZARD_ID;
  return scoped;
}

export function otherUnverifiedPayment(wizards: Record<string, WizardState>, asset: string, wallet: string, activeId: string): WizardState | undefined {
  for (const [id, draft] of Object.entries(wizards)) {
    if (id === activeId || (id !== SEND_WIZARD_ID && !id.startsWith('send-asset:')) ||
        draft.fields.fromAssetId !== asset || !sendSubmissionUnverified(draft)) continue;
    const scope = draft.fields.paymentScope as Partial<SendScope> | undefined;
    if (scope?.wallet === wallet || (!scope && id === SEND_WIZARD_ID)) return draft;
  }
  return undefined;
}

export async function openAssetPayment(store: SessionStateStore, asset: string, scope: SendScope, assertCurrent: () => void): Promise<void> {
  await store.update(state => {
    assertCurrent();
    const id = assetSendId(state.wizards, asset, scope);
    const current = state.wizards[id];
    if (!current || sendShowsReceipt(current)) state.wizards[id] = {
      step: 1, startedAt: Date.now(), fields: { fromAssetId: asset, paymentScope: scope },
    };
    state.route = { current: `${SEND_ROUTE}/asset/${asset}` };
  });
}

/**
 * True when Send holds something the user typed or chose: a recipient, an
 * amount, or a coin past the chooser. An empty chooser left from an earlier
 * visit is not a draft, and neither is a finished send's receipt.
 */
export function sendDraftInProgress(send: WizardState | undefined): boolean {
  if (!send || sendShowsReceipt(send)) return false;
  const f = send.fields as { fromAssetId?: string; toAddress?: string; amountText?: string };
  return !!f.toAddress || !!f.amountText || (!!f.fromAssetId && send.step > 0);
}

/**
 * True when Send holds a Grin payment it built and is waiting to finalize: the
 * slate went to the recipient and their reply can only be finalized with the
 * sender context kept in Send. Send's Cancel clears both fields.
 */
export function sendGrinExchangeInFlight(send: WizardState | undefined): boolean {
  if (!send || sendShowsReceipt(send)) return false;
  const f = send.fields as { grinSlateId?: string; grinSenderContextJson?: string; grinLegacyPending?: boolean };
  return !!f.grinSlateId || !!f.grinSenderContextJson || f.grinLegacyPending === true;
}

/** What became of a request to open Send on a prepared draft. */
export interface SendHandoff {
  /** Send is open on the draft. */
  opened: boolean;
  /** Why Send was not opened, when it was not the user declining to replace a draft. */
  refusal?: string;
}

function grinExchangeRefusal(what: string): string {
  return (
    `Send is waiting for the reply to a Grin payment you started, and replacing it would lose that payment. ` +
    `Finish it, or cancel it in Send, before opening ${what}.`
  );
}

/** Thrown inside the store update so that nothing is written. */
class SendChanged extends Error {}

/**
 * Open Send on `draft`, described to the user as `what` ("this swap deposit").
 * A Grin payment waiting for its reply is refused; a draft in progress is
 * replaced only when `confirmReplace` agrees. Both are checked again inside
 * the write, against the state the write replaces, so a Send changed since
 * the question (another window, a queued write) is never overwritten.
 */
export async function openSendOnDraft(
  store: SessionStateStore,
  draft: WizardState,
  what: string,
  confirmReplace: (question: string) => boolean | Promise<boolean>,
  assertCurrent: () => void = () => {},
  assetEntry?: string,
): Promise<SendHandoff> {
  assertCurrent();
  const before = (await store.load()).wizards[SEND_WIZARD_ID];
  assertCurrent();
  const snapshot = canonicalJson(before ?? null);
  const resume = !!assetEntry && before?.fields.fromAssetId === assetEntry && !sendShowsReceipt(before);
  if (assetEntry && !resume && before && sendSubmissionUnverified(before)) {
    const coin = String(before.fields.fromAssetId).toUpperCase();
    return { opened: false, refusal: `Check the unverified ${coin} payment in Send before starting a ${assetEntry.toUpperCase()} payment.` };
  }
  if (!resume && sendGrinExchangeInFlight(before)) return { opened: false, refusal: grinExchangeRefusal(what) };
  const asked = !resume && sendDraftInProgress(before);
  const question = before && sendSubmissionUnverified(before)
    ? `The previous submission is unverified. Replace its Send screen with ${what}?`
    : `You have a Send draft in progress. Replace it with ${what}?`;
  if (asked && !await confirmReplace(question)) {
    return { opened: false };
  }
  try {
    assertCurrent();
    await store.update((s) => {
      assertCurrent();
      const now = s.wizards[SEND_WIZARD_ID];
      if (!resume && sendGrinExchangeInFlight(now)) throw new SendChanged(grinExchangeRefusal(what));
      if (canonicalJson(now ?? null) !== snapshot) {
        throw new SendChanged(`Send changed while ${what} was opening. Nothing was replaced; try again.`);
      }
      if (!resume) s.wizards[SEND_WIZARD_ID] = draft;
      s.route = { current: assetEntry ? `${SEND_ROUTE}/asset/${assetEntry}` : SEND_ROUTE };
    });
  } catch (e) {
    if (e instanceof SendChanged) return { opened: false, refusal: e.message };
    throw e;
  }
  return { opened: true };
}

/** Send's address step for a GoblinPay pay link: Grin to the link's recipient, with its amount and memo. */
export function payLinkSendDraft(pay: GoblinPayRequest, now: number = Date.now()): WizardState {
  return {
    step: 1,
    startedAt: now,
    fields: {
      fromAssetId: 'grin',
      toAddress: pay.recipientPubkeyHex,
      ...(pay.amountGrin ? { amountText: pay.amountGrin } : {}),
      ...(pay.memo ? { grinPayMemo: pay.memo, grinPayRecipient: pay.recipientPubkeyHex } : {}),
    },
  };
}

/** Inbox's paste of a pay link: open Send on it, or say why not. */
export async function openPayLinkInSend(
  store: SessionStateStore,
  pay: GoblinPayRequest,
  confirmReplace: (question: string) => boolean | Promise<boolean>,
  assertCurrent: () => void = () => {},
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (pay.proofMode || pay.proofAddress || pay.notify || pay.notifyPubkeyHex || pay.order || (pay.count ?? 1) > 1)
    return { ok: false, error: 'This checkout requires order tracking, a proof, or multiple payments. Use a wallet that supports the full checkout.' };
  if (pay.memo && (pay.memo.length > 280 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(pay.memo)))
    return { ok: false, error: 'The checkout memo is too long or contains unsupported characters.' };
  const handoff = await openSendOnDraft(store, payLinkSendDraft(pay), 'this pay link', confirmReplace, assertCurrent);
  if (handoff.opened) return { ok: true };
  return { ok: false, error: handoff.refusal ?? 'Kept your Send draft. The pay link was not opened.' };
}
