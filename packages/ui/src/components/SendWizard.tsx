import type { GrinSessionRef, GrinSessionSummary, WizardState } from '@smirk/core';
/**
 * SendWizard: Send flow with a Compose step (amount / fee tier / Max
 * sweep) and a separate Review step.
 *
 * Steps:
 *   0. Asset       : pick which coin to send.
 *   1. Address     : recipient address.
 *   2. Compose     : amount + balance display + Max button + fee tier
 *                    picker. All inputs editable here.
 *   3. Review      : read-only summary; tapping Send commits.
 *   (4. Done       : success screen with txid.)
 *
 * State persists via `@smirk/core`'s Wizard primitive, so closing the
 * popup mid-flow and reopening picks up where the user left off.
 *
 * Architecture choices, intentional:
 *
 * - **No hidden fee multipliers.** The rate the user picks is the rate
 *   the tx ships with. The Compose screen shows real-time fee, total,
 *   and "available after fee" so there are no off-by-one surprises.
 * - **Sweep is explicit.** Tapping Max sets a `sweep: boolean` flag
 *   carried all the way through to the send-handler. The send-handler
 *   produces a 1-output tx with no change; source address ends at 0.
 *   Not inferred from "amount happens to equal balance": deliberate.
 * - **Review is read-only.** Compose is where you edit; Review is where
 *   you commit. Back from Review preserves Compose state.
 */

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { mustGetAsset } from '@smirk/assets';
import type { AssetDefinition } from '@smirk/assets';
import { canonicalJson, applyRelayFloor, RELAY_FLOOR_SAT_PER_VB, utxoRecipientOutputBytes, estimateP2wpkhVsize, utxoRelayWarning } from '@smirk/core';
import { useWizard } from '../state/hooks';
import { AssetIcon } from './AssetIcon';
import { Button } from './Button';
import { SendProgress } from './SendProgress';
import { formatAmount, formatAmountWithAsset } from '../format';
import { copyText } from '../clipboard';
import { prepareSendDraft, sendSubmissionUnverified, SEND_RECEIPT_STEP, SEND_WIZARD_ID } from './send-draft';
import { UsdEstimate } from './UsdEstimate';
import { FEE_ESTIMATE_TIMEOUT_MS, FEE_TIER_MAX_ATTEMPTS, useFeeFetch, useFeeTierFetch } from './fee-tier-fetch';

export type FeeTier = 'fast' | 'normal' | 'slow' | 'custom';

export interface SendFields extends Record<string, unknown> {
  fromAssetId?: string;
  toAddress?: string;
  /** Amount as user-entered string (decimal). Empty when in sweep mode. */
  amountText?: string;
  /** Recipient amount estimated at Compose, including the fee deduction for Max. */
  previewAmountAtomic?: string;
  /** Selected fee tier (radio selection on Compose). */
  feeTier?: FeeTier;
  /**
   * When `feeTier === 'custom'`, the rate the user entered (sat/vB).
   * Ignored otherwise.
   */
  customFeeRate?: number;
  /** True iff the Max button is active: sweep mode. */
  sweep?: boolean;
  /** Filled in after a successful broadcast; surfaced on the Done step. */
  lastTxid?: string;
  submissionUnverified?: boolean;
  signedTxid?: string;
  receiptAmount?: string;
  submissionId?: string;
  draftId?: string;
  relayWarning?: string;

  // ----- Grin-specific persistent state -----
  //
  // Mimblewimble's interactive flow is multi-step: sender builds S1,
  // sends to recipient, waits for S2 response, finalizes S3, broadcasts.
  // The wizard's step counter advances through Compose → GrinExchange
  // → Done. While in Exchange, these fields hold the slate state so
  // closing + reopening the popup picks up where the user left off.

  /** S1 slatepack armored string the user displays/copies to recipient. */
  grinArmoredOutgoing?: string;
  grinPayMemo?: string;
  grinPayRecipient?: string;
  /** Opaque sender context JSON: passed back to `onGrinFinalize`. */
  /** Slate UUID for backend bookkeeping. */
  grinSlateId?: string;
  grinSessionRef?: GrinSessionRef;
  grinPhase?: GrinSessionSummary['phase'];
  /** Backend relay entry id, set when recipient is a Smirk user. */
  grinRelayId?: string;
  /** Serialized GrinUnspentOutput[] used to fund this send: needed at
   *  finalize to build the broadcastable tx bytes. */
  /** Serialized GrinChangeOutputInfo, present iff this tx has change. */
  /** Last paste/finalize error to surface in the Exchange step. */
  grinExchangeError?: string;
  /** S2 slatepack pre-pasted by the Inbox dispatcher (when the user
   *  pastes a slate with sta=S2 in Inbox, we deep-link here with the
   *  S2 ready for one-tap finalize instead of forcing another paste). */
  grinPastedS2?: string;

  /**
   * Pre-baked `pendingOutgoing.context` for this send. Set when the
   * Send was opened from a non-vanilla flow (Trocador swap deposit,
   * tip funding, etc.) so the resulting `pendingOutgoing` entry can
   * carry that origin through to the per-asset Activity row and the
   * row's tap-routing. Optional: vanilla sends from the Home action
   * bar leave this undefined and the popup treats them as
   * `{kind: 'send'}`. Stored as a plain object so it round-trips
   * through `chrome.storage.session` without bespoke serialization.
   */
  pendingContext?: import('@smirk/core').PendingOutgoingContext;

  /**
   * Snapshot of the prefill seed at the moment a non-vanilla entry
   * point (Trocador "Open Send → pre-filled", tip funding, etc.)
   * stashed the pendingContext above. The popup-level onSubmit
   * cross-checks this against the actual submitted fromAssetId +
   * toAddress and drops the pendingContext on mismatch; that way
   * a user who back-navigates and switches to an unrelated asset/
   * recipient doesn't end up with a vanilla send tagged as a swap-
   * deposit in Activity. Optional; absence means "no seed → no
   * cross-check needed".
   */
  pendingContextSeed?: {
    fromAssetId?: string;
    toAddress?: string;
  };
}

export type SendSubmitResult =
  | {
      ok: true;
      txid: string;
      /**
       * Atomic-unit amount sent to recipient. Optional for backward
       * compat (the wizard core doesn't use it). The popup uses it
       * when present to write a pendingOutgoing entry for instant
       * post-send balance feedback.
       */
      amountAtomic?: bigint;
      /** Atomic-unit fee paid. Same optional semantics as amountAtomic. */
      feeAtomic?: bigint;
      /**
       * Sum of input atomic amounts consumed by this tx. Lets the
       * popup compute the expected locked change (inputsTotal −
       * amount − fee) for CryptoNote/Grin during the in-flight
       * window, displayed as a `🔒 X.XX locked` preview until LWS
       * reflects the actual change output.
       */
      inputsTotalAtomic?: bigint;
      /**
       * Chain-appropriate identifiers of the inputs this tx spent.
       * Used by the popup to populate `pendingOutgoing.inputs` so a
       * subsequent send can exclude them from selection (preventing
       * mempool double-spend) and so balance refresh can reconcile
       * the entry as soon as the network reflects the spend. Format
       * matches `PendingOutgoingTx.inputs` in `@smirk/core`.
       */
      inputs?: string[];
    }
  | { ok: false; error: string; refusalCode?: string; submissionUnknown?: true; relayWarning?: string };

/**
 * Fee rates in **sat/vB** (or asset-equivalent atomic-per-vbyte). The
 * Compose screen renders one row per tier; null means "not available".
 */
export interface FeeTiers {
  fast: number | null;
  normal: number | null;
  slow: number | null;
}

export interface SendWizardProps {
  payByHandle?: (assetId: string) => void;
  payAssets?: readonly string[];
  wizardId?: string;
  canCheckpoint?: (asset: string, wizards: Readonly<Record<string, WizardState>>) => boolean;
  paymentScope?: { wallet: string; server: string; apiStyle: string };
  /**
   * Coin to start on, when Send was reached from that coin's detail screen.
   * Ignored if a draft is already in progress, so resuming never retargets.
   */
  initialAssetId?: string;
  /** An Activity entry reuses this wizard under its own wallet and slate, preserving the ordinary Send draft. */
  savedGrin?: { wizardId: string; slateId: string };
  assetIds: string[];

  /**
   * Validate an address for the chosen asset. Return `null` if valid,
   * or a short human-readable error if not. Async OK.
   */
  validateAddress: (assetId: string, address: string) => string | null | Promise<string | null>;

  /**
   * Convert the user-entered decimal string into atomic units for the
   * chosen asset. Returns `null` if unparseable.
   */
  parseAmount: (assetId: string, amountText: string) => bigint | null;

  /**
   * Read the wallet's current confirmed balance for `assetId` in atomic
   * units. Synchronous: popup-side pulls from session state.
   */
  resolveBalance: (assetId: string) => bigint | null;

  /** Display-only. Null hides an estimate when disabled or unavailable. */
  formatEquivalent?: (id: string, amount: bigint) => string | null;
  resolveUsdPrice?: (assetId: string) => number | null;

  /**
   * Fetch live fee tiers (sat/vB) for `assetId`. Called by Compose on
   * mount. UI shows a spinner / "—" until this resolves.
   */
  resolveFeeRates: (assetId: string) => Promise<FeeTiers>;

  /**
   * Estimate the network fee in atomic units for one send of `assetId`.
   * Used by Compose to preview the fee for assets that don't have a
   * user-tunable fee picker (XMR/WOW/Grin).
   *
   * `options.sweep` lets the caller request a fee for "sweep N inputs"
   * vs the default "1-input typical" estimate: sweep TXs with many
   * inputs run noticeably larger and the fee scales linearly, so a
   * 1-input estimate underestimates by a significant margin for users
   * with fragmented balances. The shell looks up the actual spendable
   * output count from LWS / Electrum and feeds it in.
   *
   * Return `null` if the asset uses the picker tiers instead, or if
   * the estimate isn't available yet.
   */
  resolveSendFeeEstimate?: (
    assetId: string,
    options?: { sweep?: boolean; amountAtomic?: bigint },
  ) => Promise<bigint | null>;

  /**
   * How many inputs a MAX sweep of `assetId` would actually spend, for the
   * UTXO chains (BTC/LTC) whose fee the Compose screen computes locally from
   * the picked sat/vB rate.
   *
   * MUST be the size of the exact input set `sendBtcLtc` will sweep: every
   * UTXO the wallet's address book reports MINUS the ones already spent by a
   * still-pending send (the shell's `recentlySpentInputs` exclusion). The fee
   * scales at 68 vbytes per input, so a wrong count here is a wrong "you will
   * send X" on Compose.
   *
   * Return `null` when the count isn't knowable (asset isn't UTXO, listing
   * failed, wallet not loaded): Compose then falls back to a 1-input estimate
   * and labels the sweep amount as approximate rather than promising a number
   * it cannot stand behind.
   */
  resolveSweepInputCount?: (assetId: string) => Promise<number | null>;

  /**
   * Build, sign, and broadcast. Wizard advances to "done" on success.
   * `sweep: true` → 1-output tx, `amountAtomic` is the final recipient
   * amount the Compose screen computed (= balance − fee).
   */
  onSubmit: (fields: {
    fromAssetId: string;
    amountAtomic: bigint;
    toAddress: string;
    feeRateSatPerVb: number;
    sweep: boolean;
    beforeBroadcast: (txid: string) => Promise<void>;
  }) => Promise<SendSubmitResult>;
  onReviewSavedPayment?: () => void;
  releaseRevision?: number;
  onUnlockAgain?: () => void;
  onOpenBackend?: (draftId: string) => void;
  onCheckActivity?: (assetId: string, startedAt: number, draftFields: string) => void;

  /**
   * Grin: build the sender's S1 slate. Lock outputs on backend,
   * record the pending tx, optionally drop the slatepack at the
   * Smirk relay if the recipient is also a Smirk user. Returns the
   * armored S1 slatepack the user shares with the recipient + the
   * sender context the wizard persists for finalize.
   *
   * Only called when the chosen asset's family is `mimblewimble`.
   * Other asset families use the one-shot `onSubmit` path.
   */
  onGrinBuildSlate?: (args: {
    memo?: string;
    amountAtomic: bigint;
    toAddress: string;
  }) => Promise<GrinBuildSlateOutcome>;

  /**
   * Grin: receiver returned S2; finalize and broadcast. Spends
   * inputs server-side, marks tx finalized, stamps the kernel
   * excess. Returns the slate id (used as Grin's "txid") + the
   * on-chain kernel commitment.
   */
  onGrinContinue?: (ref: GrinSessionRef) => Promise<GrinFinalizeOutcome>;
  onGrinRetry?: (ref: GrinSessionRef) => Promise<GrinFinalizeOutcome>;
  onGrinMigrate?: () => Promise<GrinSessionSummary>;
  onGrinResume?: (ref: GrinSessionRef) => Promise<GrinSessionSummary>;
  onGrinFinalize?: (args: {
    s2: string;
    sessionRef: GrinSessionRef;
  }) => Promise<GrinFinalizeOutcome>;

  /**
   * Grin: user-cancel mid-exchange. Unlocks outputs on backend,
   * deletes relay entry if any, marks tx cancelled.
   */
  onGrinCancel?: (args: {
    sessionRef: GrinSessionRef;
  }) => Promise<void>;

  onExit: () => void;
  resolveIcon?: (iconKey: string) => string | undefined;
  class?: string;
}

export interface GrinBuildSlateResult {
  ok: true;
  slate_id: string;
  /** Armored slatepack to display to the user. */
  armored: string;
  sessionRef: GrinSessionRef;
  phase: GrinSessionSummary['phase'];
  /** Backend relay id, set whenever the slatepack was posted to the
   *  Smirk relay. The relay accepts any well-formed slatepack; whether
   *  the recipient (a registered Smirk user vs. an external wallet)
   *  picks it up is independent of this id existing. */
  relay_id?: string;
  /** Actual fee committed to in the S1 slate, in atomic units. The
   *  Compose-step preview is an estimate; this is the real number
   *  the receiver will see, exposed so the Share-slatepack view can
   *  confirm "you're about to send X with fee Y" before the sender
   *  hands the slatepack to the counterparty. */
  fee_atomic?: number;
}
export type GrinBuildSlateOutcome = GrinBuildSlateResult | { ok: false; error: string };

export interface GrinFinalizeResult {
  ok: true;
  phase: GrinSessionSummary['phase'];
  slate_id: string;
  /** 33-byte kernel commitment hex: Grin's analog of a txid. */
  kernel_excess_hex: string;
}
export type GrinFinalizeOutcome = GrinFinalizeResult | { ok: false; error: string };

const WIZARD_ID = SEND_WIZARD_ID;
const TOTAL_STEPS = SEND_RECEIPT_STEP; // 0=asset 1=address 2=compose 3=review (success at step >=4)

/** How long the send receipt stays up before returning home on its own. */
const AUTO_DISMISS_SECS = 12;

export function SendWizard(props: SendWizardProps) {
  const wizard = useWizard<SendFields>(props.savedGrin?.wizardId ?? props.wizardId ?? WIZARD_ID, {});
  const fields = wizard.fields;

  const [grinLoaded, setGrinLoaded] = useState(false);
  const [buildingGrin, setBuildingGrin] = useState(false);
  const [savedAmount, setSavedAmount] = useState<bigint | null>(null);
  useEffect(() => {
    let live = true;
    if (!fields.grinSessionRef) { setSavedAmount(null); setGrinLoaded(true); return; }
    setGrinLoaded(false);
    const ref = fields.grinSessionRef;
    if (props.savedGrin && ref.slateId !== props.savedGrin.slateId) { setOpenError('The saved slate changed. Reopen the payment from Activity.'); return; }
    void (async () => {
      if (!props.onGrinResume) throw new Error('Saved Grin exchange cannot be opened.');
      const saved = await props.onGrinResume(ref);
      if (!live) return;
      if (saved.phase === 'cancelled') { setOpenError('This Grin exchange was already cancelled.'); return; }
      if (saved.role !== 'initiator' || saved.flow !== 'send' || saved.sessionRef.slateId !== ref.slateId)
        throw new Error('The saved exchange does not match this payment.');
      setSavedAmount(BigInt(saved.amount));
      await wizard.patchFields({ grinArmoredOutgoing: saved.armored, grinFeeAtomic: saved.fee, grinPhase: saved.phase });
      if (live) setGrinLoaded(true);
    })().catch(() => { if (live) setOpenError('Saved Grin state is preserved but could not be opened.'); });
    return () => { live = false; };
  }, [fields.grinSessionRef?.namespace, fields.grinSessionRef?.slateId]);

  const [ready, setReady] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  // Initialize from persisted state in one serialized write. Awaiting a store
  // write does not guarantee that Preact has rerendered a snapshot ref.
  useEffect(() => {
    let alive = true;
    const selected = props.initialAssetId && props.assetIds.includes(props.initialAssetId)
      ? props.initialAssetId : undefined;
    void wizard.start((current) => {
      const draft = prepareSendDraft(current, selected);
      if (props.savedGrin || typeof draft.fields.draftId === 'string') return draft;
      return { ...draft, fields: { ...draft.fields, draftId: crypto.randomUUID() } };
    }).then(
      () => { if (alive) setReady(true); },
      () => { if (alive) setOpenError('Could not open the saved send. Close this screen and try again.'); },
    );
    return () => { alive = false; };
  }, []);

  if (props.savedGrin && (!fields.grinSessionRef || fields.grinSessionRef.slateId !== props.savedGrin.slateId || !fields.grinPhase || fields.fromAssetId !== 'grin')) {
    return <div><FieldError>This saved payment is unavailable. Reopen it from Grin Activity.</FieldError><Button onClick={props.onExit}>Close</Button></div>;
  }
  if (openError) return <div><FieldError>{openError}</FieldError><Button onClick={props.onExit}>Close</Button></div>;
  if (!ready || !wizard.active || (fields.grinSessionRef && (!grinLoaded || savedAmount === null))) {
    return <FullPageStatus>Loading…</FullPageStatus>;
  }

  const step = wizard.step;
  if (fields.grinSessionRef && step < TOTAL_STEPS && (step !== 3 || fields.fromAssetId !== 'grin'
    || !fields.amountText || props.parseAmount('grin', fields.amountText) !== savedAmount)) {
    return <div><FieldError>Reopen the original payment from Grin Activity to check its amount.</FieldError>
      <Button onClick={props.onExit}>Close</Button></div>;
  }

  if (step >= TOTAL_STEPS) {
    const unverified = sendSubmissionUnverified({ step, fields, startedAt: wizard.startedAt ?? 0 });
    const assetId = fields.fromAssetId;
    const { startedAt } = wizard;
    if (unverified && submitting && assetId) {
      return <SendProgress phase="submitting" amount={fields.sweep ? 'Max' : fields.amountText ?? ''} ticker={assetId.toUpperCase()} />;
    }
    return (
      <DoneStep
        {...(fields.receiptAmount || (!fields.sweep && fields.amountText) ? { amount: fields.receiptAmount ?? fields.amountText! } : {})}
        {...(!unverified && fields.lastTxid ? { txid: fields.lastTxid } : {})}
        {...(unverified && assetId && startedAt !== undefined && props.onCheckActivity
          ? { onCheckActivity: () => props.onCheckActivity?.(assetId, startedAt, canonicalJson(fields)) } : {})}
        {...(unverified && fields.signedTxid ? { signedTxid: fields.signedTxid } : {})}
        {...(fields.relayWarning || (unverified && fields.lastTxid) ? { relayWarning: fields.relayWarning || fields.lastTxid! } : {})}
        {...(fields.fromAssetId ? { assetId: fields.fromAssetId } : {})}
        {...(unverified && (assetId === 'btc' || assetId === 'ltc') && startedAt !== undefined ? {
          onDismissReceipt: async () => {
            const expected = canonicalJson(fields);
            // Replace only the receipt being reviewed. Never change spend
            // ledger holds, mark the payment failed or replay the draft.
            await wizard.start(current => current.startedAt === startedAt && current.step === step
              && sendSubmissionUnverified(current) && canonicalJson(current.fields) === expected
              ? { step: 0, startedAt: Date.now(), fields: {} } : current);
            props.onExit();
          },
        } : {})}
        onClose={unverified ? props.onExit : () => void exit(wizard, props.onExit)}
      />
    );
  }

  return (
    <div class={props.class} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Header
        step={step}
        totalSteps={TOTAL_STEPS}
        onCancel={() => void exit(wizard, props.onExit)}
        {...(props.savedGrin || fields.grinSessionRef || fields.grinSlateId || buildingGrin ? { onBack: props.onExit } : step > 0 ? { onBack: () => {
          if (step === 1 && props.initialAssetId === fields.fromAssetId) void exit(wizard, props.onExit);
          else void wizard.back();
        } } : {})}
      />

      {step === 0 && (
        <PickAsset
          assetIds={props.assetIds}
          {...(fields.fromAssetId ? { selected: fields.fromAssetId } : {})}
          {...(props.resolveIcon ? { resolveIcon: props.resolveIcon } : {})}
          onPick={async (id) => {
            await wizard.setField('fromAssetId', id);
            await wizard.next();
          }}
        />
      )}

      {step === 1 && fields.fromAssetId && (
        <EnterAddress
          assetId={fields.fromAssetId}
          {...(fields.toAddress ? { initial: fields.toAddress } : {})}
          {...(props.payByHandle && props.payAssets?.includes(fields.fromAssetId)
            ? { payByHandle: props.payByHandle } : {})}
          validateAddress={props.validateAddress}
          onContinue={async (addr) => {
            await wizard.setField('toAddress', addr);
            await wizard.next();
          }}
        />
      )}

      {step === 2 && fields.fromAssetId && fields.toAddress !== undefined && (
        <Compose
          assetId={fields.fromAssetId}
          toAddress={fields.toAddress}
          initialAmountText={fields.amountText ?? ''}
          initialTier={fields.feeTier ?? 'normal'}
          initialCustomRate={fields.customFeeRate}
          initialSweep={fields.sweep ?? false}
          parseAmount={props.parseAmount}
          resolveBalance={props.resolveBalance}
          resolveFeeRates={props.resolveFeeRates}
          {...(props.formatEquivalent ? { formatEquivalent: props.formatEquivalent } : {})}
          {...(props.resolveUsdPrice ? { resolveUsdPrice: props.resolveUsdPrice } : {})}
          {...(props.resolveSendFeeEstimate
            ? { resolveSendFeeEstimate: props.resolveSendFeeEstimate }
            : {})}
          {...(props.resolveSweepInputCount
            ? { resolveSweepInputCount: props.resolveSweepInputCount }
            : {})}
          onChange={(state) => {
            // Persist on every edit so closing the popup mid-Compose
            // doesn't lose what was typed. Re-mount reads from the same
            // wizard.fields keys via the `initial*` props.
            void wizard.patchFields({
              amountText: state.amountText,
              feeTier: state.tier,
              ...(state.customRate !== undefined ? { customFeeRate: state.customRate } : {}),
              sweep: state.sweep,
            });
          }}
          onContinue={async (state) => {
            await wizard.patchFields({
              amountText: state.amountText,
              ...(state.previewAmountAtomic !== null ? { previewAmountAtomic: state.previewAmountAtomic.toString() } : {}),
              feeTier: state.tier,
              ...(state.customRate !== undefined ? { customFeeRate: state.customRate } : {}),
              sweep: state.sweep,
            });
            await wizard.next();
          }}
        />
      )}

      {step === 3 &&
        fields.fromAssetId &&
        fields.toAddress !== undefined &&
        fields.amountText !== undefined &&
        fields.feeTier &&
        mustGetAsset(fields.fromAssetId).family.family !== 'mimblewimble' && (
          <Review
            releaseRevision={props.releaseRevision ?? 0}
            {...(props.onReviewSavedPayment ? {onReviewSavedPayment: props.onReviewSavedPayment} : {})}
            {...(props.onUnlockAgain ? { onUnlockAgain: props.onUnlockAgain } : {})}
            {...(props.onOpenBackend && fields.draftId ? { onOpenBackend: () => props.onOpenBackend!(fields.draftId!) } : {})}
            assetId={fields.fromAssetId}
            amountText={fields.amountText}
            toAddress={fields.toAddress}
            feeTier={fields.feeTier}
            customFeeRate={fields.customFeeRate}
            sweep={fields.sweep ?? false}
            {...(fields.previewAmountAtomic ? { previewAmountAtomic: fields.previewAmountAtomic } : {})}
            parseAmount={props.parseAmount}
            resolveFeeRates={props.resolveFeeRates}
            {...(props.formatEquivalent ? { formatEquivalent: props.formatEquivalent } : {})}
            {...(props.resolveUsdPrice ? { resolveUsdPrice: props.resolveUsdPrice } : {})}
            {...(props.resolveSendFeeEstimate
              ? { resolveSendFeeEstimate: props.resolveSendFeeEstimate }
              : {})}
            onSubmit={async ({ amountAtomic, feeRateSatPerVb }) => {
              const startedAt = wizard.startedAt;
              if (startedAt === undefined || !fields.draftId) return { ok: false, error: 'Open Send again to restore this draft.' };
              let checkpointed = false;
              const originalFields = canonicalJson(fields);
              const matchesDraft = (current: SendFields) => canonicalJson(current) === originalFields;
              let submissionId: string | undefined;
              try {
                const result = await props.onSubmit({
                  fromAssetId: fields.fromAssetId!,
                  amountAtomic,
                  toAddress: fields.toAddress!,
                  feeRateSatPerVb,
                  sweep: fields.sweep ?? false,
                  beforeBroadcast: async (signedTxid) => {
                    submissionId = crypto.randomUUID();
                    setSubmitting(true);
                    checkpointed = await wizard.goToStep(TOTAL_STEPS, {
                      fromStep: step,
                      startedAt,
                      matches: (current, wizards) => matchesDraft(current) && (props.canCheckpoint?.(fields.fromAssetId!, wizards) ?? true),
                      patch: { ...(props.paymentScope ? {paymentScope:props.paymentScope} : {}), submissionId, submissionUnverified: true, signedTxid, lastTxid: '', relayWarning: '' },
                    });
                    if (!checkpointed) throw new Error('The Send draft changed. Review the payment again.');
                  },
                });
                if (result.ok || result.submissionUnknown) {
                  await wizard.goToStep(TOTAL_STEPS, {
                    fromStep: checkpointed ? TOTAL_STEPS : step,
                    startedAt,
                    matches: checkpointed ? (current) => current.submissionId === submissionId : matchesDraft,
                    patch: {
                      ...(props.paymentScope ? {paymentScope:props.paymentScope} : {}),
                      submissionUnverified: !result.ok,
                      ...(result.ok && result.amountAtomic !== undefined && fields.fromAssetId ? {receiptAmount: formatAmount(result.amountAtomic, fields.fromAssetId)} : {}),
                      lastTxid: result.ok ? result.txid : '',
                      relayWarning: result.ok ? '' : result.relayWarning ?? '',
                    },
                  });
                }
                return result;
              } catch {
                // The saved checkpoint, if written, remains unverified.
                return { ok: false, error: checkpointed ? 'Check Activity before trying again.' : 'Could not continue with this payment. Review the draft and try again.' };
              } finally {
                setSubmitting(false);
              }
            }}
          />
        )}

      {/* Step 3, Grin: interactive Exchange step instead of one-shot Review.
          Sender already chose amount + recipient. We build S1, show it to
          the user (clipboard / relay drop), wait for the recipient's S2,
          then finalize + broadcast. State persists in wizard.fields so a
          popup-close mid-flow recovers when the user comes back. */}
      {step === 3 &&
        fields.fromAssetId &&
        fields.toAddress !== undefined &&
        fields.amountText !== undefined &&
        mustGetAsset(fields.fromAssetId).family.family === 'mimblewimble' && (
          ((fields.grinLegacyPending || fields.grinLegacyPreserved) ? <div><FieldError>{fields.grinLegacyPreserved ? 'This saved exchange is preserved for inspection. Its earlier signing history is unknown.' : 'This saved exchange needs verified migration. Its original state is preserved.'}</FieldError>
            {!fields.grinLegacyPreserved && props.onGrinMigrate && <Button testid="grin-migrate" onClick={() => { void props.onGrinMigrate!().catch(() => setOpenError('The original exchange was preserved. Wallet ownership or storage could not be verified.')); }}>Preserve saved exchange</Button>}</div> : ['response_bound', 'signed', 'submission_intent', 'submission_unknown', 'submitted'].includes(fields.grinPhase ?? '') ?
            <div data-testid="grin-status"><p>{fields.grinPhase === 'submitted' ? 'Submitted. Confirmation pending.' : fields.grinPhase === 'response_bound' ? 'The accepted response is retained. Finalization requires your consent.' : fields.grinPhase === 'signed' ? 'The transaction is signed and ready to submit. Its inputs remain reserved.' : 'Submission is unknown. The exact transaction and input hold are preserved.'}</p>
              {fields.grinSessionRef && props.onGrinContinue && fields.grinPhase === 'response_bound' && <Button testid="grin-continue" onClick={async () => {
                const result = await props.onGrinContinue!(fields.grinSessionRef!);
                if (result.ok) await wizard.patchFields({ grinPhase: result.phase, lastTxid: result.kernel_excess_hex });
                else await wizard.patchFields({ grinExchangeError: result.error });
              }}>Finish retained response</Button>}
              {fields.grinSessionRef && props.onGrinRetry && fields.grinPhase !== 'submitted' && fields.grinPhase !== 'response_bound' && <Button testid="grin-retry" onClick={async () => {
                const result = await props.onGrinRetry!(fields.grinSessionRef!);
                if (result.ok) await wizard.patchFields({ grinPhase: result.phase, lastTxid: result.kernel_excess_hex });
                else await wizard.patchFields({ grinExchangeError: result.error });
              }}>{fields.grinPhase === 'signed' ? 'Submit signed transaction' : 'Retry exact transaction'}</Button>}
              {fields.grinExchangeError && <FieldError>{fields.grinExchangeError}</FieldError>}
            </div> : <GrinExchange
            assetId={fields.fromAssetId}
            toAddress={fields.toAddress}
            amountText={fields.amountText}
            parseAmount={props.parseAmount}
            {...(props.formatEquivalent ? { formatEquivalent: props.formatEquivalent } : {})}
            {...(props.resolveUsdPrice ? { resolveUsdPrice: props.resolveUsdPrice } : {})}
            {...(fields.grinArmoredOutgoing ? { armoredOutgoing: fields.grinArmoredOutgoing } : {})}
            {...(fields.grinSlateId ? { slateId: fields.grinSlateId } : {})}
            {...(fields.grinRelayId ? { relayId: fields.grinRelayId } : {})}
            {...(fields.grinExchangeError ? { error: fields.grinExchangeError } : {})}
            {...(fields.grinPastedS2 ? { pastedS2: fields.grinPastedS2 } : {})}
            onDraftS2={(text) => { void wizard.patchFields({ grinPastedS2: text }); }}
            {...(typeof fields.grinFeeAtomic === 'number'
              ? { feeAtomic: BigInt(fields.grinFeeAtomic) }
              : {})}
            onBuild={async ({ amountAtomic, toAddress }) => {
              if (props.savedGrin) return { ok: false, error: 'The saved slate is unavailable. Reopen this payment from Activity.' };
              if (!props.onGrinBuildSlate) {
                return {
                  ok: false,
                  error: 'Grin send unavailable: no onGrinBuildSlate callback wired',
                };
              }
              setBuildingGrin(true);
              try {
                const result = await props.onGrinBuildSlate({ amountAtomic, toAddress,
                  ...(fields.grinPayRecipient === toAddress && fields.grinPayMemo ? { memo: fields.grinPayMemo } : {}),
                });
                if (result.ok) {
                  const stored = await wizard.goToStep(3, {
                    fromStep: 3, startedAt: wizard.startedAt!,
                    matches: current => canonicalJson(current) === canonicalJson(fields),
                    patch: {
                      grinArmoredOutgoing: result.armored,
                      grinSessionRef: result.sessionRef, grinPhase: result.phase,
                      grinSlateId: result.slate_id,
                      ...(result.relay_id ? { grinRelayId: result.relay_id } : {}),
                      ...(result.fee_atomic !== undefined
                        ? { grinFeeAtomic: result.fee_atomic }
                        : {}),
                      grinExchangeError: '',
                    },
                  });
                  if (!stored) return { ok: false, error: 'This draft changed. Open the payment in Grin Activity.' };
                } else {
                  await wizard.patchFields({ grinExchangeError: result.error });
                }
                return result;
              } finally { setBuildingGrin(false); }
            }}
            onFinalize={async ({ s2 }) => {
              if (!props.onGrinFinalize) {
                return {
                  ok: false,
                  error: 'Grin finalize unavailable: no onGrinFinalize callback wired',
                };
              }
              if (!fields.grinSessionRef) {
                return {
                  ok: false,
                  error: 'Missing sender state — was the wizard reset mid-flow?',
                };
              }
              const result = await props.onGrinFinalize({
                s2,
                sessionRef: fields.grinSessionRef,
              });
              if (result.ok) {
                // Use kernel_excess as the on-chain identifier shown on
                // the Done step. Grin block explorers index by kernel.
                await wizard.patchFields({
                  lastTxid: result.kernel_excess_hex, grinPhase: result.phase,
                  grinExchangeError: '',
                });
                if (result.phase === 'submitted') await wizard.goToStep(TOTAL_STEPS);
              } else {
                await wizard.patchFields({ grinExchangeError: result.error });
              }
              return result;
            }}
            onCancel={async () => {
              if (props.onGrinCancel && fields.grinSessionRef) {
                try { await props.onGrinCancel({ sessionRef: fields.grinSessionRef }); }
                catch {
                  await wizard.patchFields({ grinExchangeError: 'This exchange could not be cancelled. Reopen it from Activity to check its current state.' });
                  return;
                }
              }
              // Clear the Grin-specific persisted state before exiting.
              await wizard.patchFields({
                grinArmoredOutgoing: '',
                grinSlateId: '',
                grinRelayId: '',
                grinExchangeError: '',
              });
              await exit(wizard, props.onExit);
            }}
          />)
        )}
    </div>
  );
}

// ============================================================================
// Step 0: Pick asset
// ============================================================================

function PickAsset({
  assetIds,
  selected,
  onPick,
  resolveIcon,
}: {
  assetIds: string[];
  selected?: string;
  onPick: (assetId: string) => void;
  resolveIcon?: (iconKey: string) => string | undefined;
}) {
  return (
    <div>
      <StepTitle>Send what?</StepTitle>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {assetIds.map((id) => {
          const asset = mustGetAsset(id);
          const active = selected === id;
          return (
            <button
              key={id}
              data-testid={`send-asset-${id}`}
              onClick={() => onPick(id)}
              style={rowButtonStyle(active)}
            >
              <AssetIcon assetId={id} size={32} {...(resolveIcon ? { resolveIcon } : {})} />
              <span style={{ marginLeft: 12, flex: 1, textAlign: 'left' }}>
                <div style={{ fontWeight: 600 }}>{asset.ticker}</div>
                <div style={{ fontSize: 11, opacity: 0.6 }}>{asset.displayName}</div>
              </span>
              <span style={{ fontSize: 18, opacity: 0.4 }}>›</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ============================================================================
// Step 1: Recipient address
// ============================================================================

function EnterAddress({
  payByHandle,
  assetId,
  initial,
  validateAddress,
  onContinue,
}: {
  payByHandle?: (assetId: string) => void;
  assetId: string;
  initial?: string;
  validateAddress: (assetId: string, addr: string) => string | null | Promise<string | null>;
  onContinue: (addr: string) => void;
}) {
  const asset = mustGetAsset(assetId);
  const [text, setText] = useState(initial ?? '');
  const [error, setError] = useState<string | null>(null);
  const [validating, setValidating] = useState(false);
  // Grin supports a no-address "manual slatepack" mode: sender builds
  // the S1, hands the armored blob to the receiver out-of-band (any
  // grin-wallet / Grim user can decode + sign it). For other chains
  // address is always required; toggle is hidden.
  const supportsManualSlatepack = assetId === 'grin';
  const [manualSlatepack, setManualSlatepack] = useState(false);

  const handleContinue = async () => {
    if (manualSlatepack) {
      // Skip validation: emit empty string. Downstream handler treats
      // empty `toAddress` as "no recipient address; armor plain + skip
      // relay drop".
      onContinue('');
      return;
    }
    setValidating(true);
    setError(null);
    const result = await validateAddress(assetId, text.trim());
    setValidating(false);
    if (result === null) {
      onContinue(text.trim());
    } else {
      setError(result);
    }
  };

  return (
    <div>
      <StepTitle>Where to?</StepTitle>
      {payByHandle && !text && !manualSlatepack && !validating &&
        <button type="button" data-testid="send-pay-handle" onClick={() => payByHandle(assetId)}
          style={{ ...rowButtonStyle(false), marginBottom: 10, minHeight: 44, fontSize: 15 }}>
          Pay a Nostr handle <span aria-hidden="true" style={{ marginLeft: 'auto' }}>›</span>
        </button>}
      {supportsManualSlatepack && (
        <div
          style={{
            display: 'flex',
            gap: 4,
            marginBottom: 8,
            background: 'var(--smirk-bg-sunken)',
            padding: 2,
            borderRadius: 'var(--smirk-radius, 8px)',
          }}
        >
          <button
            type="button"
            onClick={() => setManualSlatepack(false)}
            style={{
              flex: 1,
              padding: '6px 8px',
              fontSize: 11,
              border: 'none',
              borderRadius: 'var(--smirk-radius, 6px)',
              cursor: 'pointer',
              background: !manualSlatepack ? 'var(--smirk-accent)' : 'transparent',
              color: !manualSlatepack ? 'var(--smirk-bg)' : 'var(--smirk-fg)',
              fontFamily: 'var(--smirk-font-family-mono)',
              fontWeight: !manualSlatepack ? 700 : 400,
            }}
          >
            Address
          </button>
          <button
            type="button"
            onClick={() => setManualSlatepack(true)}
            style={{
              flex: 1,
              padding: '6px 8px',
              fontSize: 11,
              border: 'none',
              borderRadius: 'var(--smirk-radius, 6px)',
              cursor: 'pointer',
              background: manualSlatepack ? 'var(--smirk-accent)' : 'transparent',
              color: manualSlatepack ? 'var(--smirk-bg)' : 'var(--smirk-fg)',
              fontFamily: 'var(--smirk-font-family-mono)',
              fontWeight: manualSlatepack ? 700 : 400,
            }}
          >
            Slatepack only
          </button>
        </div>
      )}
      {manualSlatepack ? (
        <div
          style={{
            padding: '8px 10px',
            fontSize: 11,
            background: 'var(--smirk-bg-sunken)',
            borderRadius: 'var(--smirk-radius, 8px)',
            color: 'var(--smirk-fg-muted)',
            lineHeight: 1.5,
          }}
        >
          You'll get an armored slatepack to copy + paste to the
          recipient out-of-band. They'll send back a signed slatepack
          which you'll paste on the next step to finalize.
        </div>
      ) : (
        <textarea
          data-testid="send-address-input"
          value={text}
          onInput={(e) => {
            setText((e.target as HTMLTextAreaElement).value);
            setError(null);
          }}
          placeholder={`${asset.displayName} address`}
          // 5 rows so 95-char cryptonote addresses fit without scrolling
          // even in pixel themes (DMG, Workbench) where Press Start 2P
          // wraps to ~25 chars per row.
          rows={5}
          autoFocus
          style={textareaStyle}
        />
      )}
      {error && <FieldError>{error}</FieldError>}
      <PrimaryButton
        testid="send-address-continue"
        disabled={(!manualSlatepack && !text.trim()) || validating}
        onClick={handleContinue}
      >
        {validating ? 'Validating…' : 'Continue'}
      </PrimaryButton>
    </div>
  );
}

// ============================================================================
// Step 2: Compose (amount + Max + fee tier)
// ============================================================================

/**
 * Network-relay floor for the standard fee tiers (Fast/Normal/Slow).
 * Now sourced from `@smirk/core` (`applyRelayFloor`) so every BTC/LTC
 * broadcast path (wizard, tip funding, tip-claim sweep, dapp) shares
 * one floor; see that module for the full rationale (1.0 sat/vB at the
 * relay minimum is rejected by public LTC Electrum servers).
 *
 * Applies to the Custom tier too. `send()` floors whatever rate it is
 * handed before building the tx, so a custom 0.5 sat/vB was displayed as
 * 0.5 here and signed at 1.1: the fee shown was not the fee paid. We
 * floor at input time instead and say so, so the number on screen is the
 * number that gets signed.
 */
const applyFloor = applyRelayFloor;

/** Same recipient decoder and conservative size model used by UTXO selection. */
function feeForTier(ratePerVb: number, sweep: boolean, numInputs: number, recipientBytes: number): number | null {
  const fee = Math.ceil(estimateP2wpkhVsize(numInputs, [recipientBytes, ...(sweep ? [] : [31])]) * ratePerVb);
  return Number.isSafeInteger(fee) && fee > 0 ? fee : null;
}

function Compose({
  assetId,
  toAddress,
  initialAmountText,
  initialTier,
  initialCustomRate,
  initialSweep,
  parseAmount,
  resolveBalance,
  formatEquivalent,
  resolveUsdPrice,
  resolveFeeRates,
  resolveSendFeeEstimate,
  resolveSweepInputCount,
  onChange,
  onContinue,
}: {
  assetId: string;
  toAddress: string;
  initialAmountText: string;
  initialTier: FeeTier;
  initialCustomRate: number | undefined;
  initialSweep: boolean;
  parseAmount: (assetId: string, text: string) => bigint | null;
  resolveBalance: (assetId: string) => bigint | null;
  formatEquivalent?: (id: string, amount: bigint) => string | null;
  resolveUsdPrice?: (assetId: string) => number | null;
  resolveFeeRates: (assetId: string) => Promise<FeeTiers>;
  resolveSendFeeEstimate?: (
    assetId: string,
    options?: { sweep?: boolean; amountAtomic?: bigint },
  ) => Promise<bigint | null>;
  /** See {@link SendWizardProps.resolveSweepInputCount}. */
  resolveSweepInputCount?: (assetId: string) => Promise<number | null>;
  /**
   * Fires on every state change (amount text, fee tier, custom rate,
   * sweep toggle). Parent uses this to persist Compose state into
   * `wizard.fields` so popup-close + reopen restores what was typed.
   */
  onChange: (state: {
    amountText: string;
    tier: FeeTier;
    customRate: number | undefined;
    sweep: boolean;
  }) => void;
  onContinue: (state: {
    amountText: string;
    previewAmountAtomic: bigint | null;
    tier: FeeTier;
    customRate: number | undefined;
    sweep: boolean;
  }) => void;
}) {
  const asset = mustGetAsset(assetId);
  const observedBalance = resolveBalance(assetId);
  const balanceAtomic = observedBalance ?? 0n;
  // UTXO chains (BTC/LTC) let the user pick a fee tier; CryptoNote
  // (XMR/WOW) and Mimblewimble (Grin) take the fee from the network /
  // wallet logic and don't surface a picker.
  const usesFeePicker = asset.family.family === 'utxo';
  const [amountText, setAmountText] = useState(initialAmountText);
  const [tier, setTier] = useState<FeeTier>(initialTier);
  const [customRateText, setCustomRateText] = useState<string>(
    initialCustomRate !== undefined ? String(initialCustomRate) : '',
  );
  // Sweep needs a knowable fee (so we can compute balance − fee).
  //  - UTXO: selectedFeeSat from the tier picker.
  //  - CryptoNote (XMR/WOW): estimatedFeeAtomic from
  //    resolveSendFeeEstimate; the handler honors `sweep: true` and
  //    consumes every spendable output, paying (sum − real_fee) to
  //    the recipient.
  //  - Mimblewimble (Grin): handler doesn't yet support sweep, so we
  //    suppress the toggle below until that lands.
  const sweepSupported = usesFeePicker || asset.family.family === 'cryptonote';
  const [sweep, setSweep] = useState(sweepSupported ? initialSweep : false);
  // Load fee tiers on mount. Skip for non-UTXO assets: their fees come from
  // the send-handler at sign-time, not a Compose-screen picker. The hook
  // times out, retries a bounded number of times and ends in a retryable
  // error, and a parent re-render with a new `resolveFeeRates` closure does
  // not restart it.
  const feeTiers = useFeeTierFetch(assetId, usesFeePicker ? 'compose' : null, resolveFeeRates);
  const tiers = feeTiers.state?.status === 'ready' ? feeTiers.state.value : null;
  const tiersError = feeTiers.state?.status === 'failed' ? feeTiers.state.error : null;
  const tiersAttempt = feeTiers.state?.status === 'loading' ? feeTiers.state.attempt : 1;

  // Persist Compose state to wizard.fields on every change so the
  // popup-close + reopen path restores exactly what was typed.
  // Otherwise the React-local state above is destroyed on unmount and
  // the user re-mounts to an empty Compose screen.
  // Persist the FLOORED custom rate, not the raw keystrokes: this value is
  // what Review displays and what `onSubmit` ships, and `send()` floors it
  // again on the way to the signer. Persisting the raw number is how the
  // displayed rate and the signed rate drifted apart.
  const parsedCustom = parseFloat(customRateText);
  const customForPersist =
    !isNaN(parsedCustom) && parsedCustom > 0 && customRateText.trim() !== ''
      ? applyFloor(parsedCustom)
      : undefined;
  useEffect(() => {
    onChange({ amountText, tier, customRate: customForPersist, sweep });
    // We want this to fire on every state change, but not when
    // `onChange` itself re-instantiates (parent re-render). Depending
    // on the closed-over values keeps the effect cheap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amountText, tier, customForPersist, sweep]);

  // For non-picker assets, fetch a live fee estimate via the shell
  // callback (popup hits LWS per_byte_fee + wasm.estimate_fee). For
  // normal sends we use the 1-input estimate (typical case for
  // Smirk's single-address scheme). For sweep mode we pass
  // `{ sweep: true }` so the shell sizes the estimate against the
  // user's actual spendable-output count; wallets with fragmented
  // balances would otherwise display a sweep amount that's larger
  // than what they actually receive after the per-input fee scaling.
  // Re-runs when `sweep` toggles so the displayed amount tracks the
  // actual fee that will get applied.
  // Re-run on amount change so the resolver can size the estimate
  // against the actual amount (Grin needs real input count, which is a
  // function of the entered amount). Until the user has typed a parseable
  // non-zero amount, leave the estimate null so the UI shows nothing;
  // previously we showed a phantom 1-input estimate before the user had
  // entered anything, which was misleading on inputs ≠ 1.
  const parsedAmountForEstimate = useMemo(
    () => parseAmount(assetId, amountText),
    [assetId, amountText, parseAmount],
  );
  // Don't ask the resolver for an estimate when there's nothing to estimate
  // against. Sweep is a special case: it's "pay whatever is spendable" and the
  // resolver can size against full balance.
  const estimateAmount =
    parsedAmountForEstimate !== null && parsedAmountForEstimate > 0n ? parsedAmountForEstimate : null;
  const wantsEstimate =
    !usesFeePicker && resolveSendFeeEstimate !== undefined && (sweep || estimateAmount !== null);
  // Keyed on what is asked, never on the callback's identity: the popup passes
  // a fresh `resolveSendFeeEstimate` on every session write (its own
  // `onChange` persist below, balance and inbox polls), and every restart
  // blanked the estimate an XMR/WOW Max needs, turning Continue off.
  //
  // A Max (sweep) cannot continue without the estimate, so there it must end:
  // one attempt with a timeout, a null answer counts as a failure, and the
  // cause is shown with a Retry. A late answer is still used. One attempt,
  // not three: the Grin estimate replays coin selection over the wallet's
  // outputs, and a slow one should not be run again beside itself. For a
  // normal send the estimate only informs, so a failure stays quiet, as before.
  const feeEstimate = useFeeFetch<bigint | null>(
    wantsEstimate ? `${assetId}|${sweep ? 'sweep' : 'amount'}|${estimateAmount ?? ''}` : null,
    () =>
      resolveSendFeeEstimate
        ? resolveSendFeeEstimate(assetId, {
            sweep,
            ...(estimateAmount !== null ? { amountAtomic: estimateAmount } : {}),
          })
        : Promise.resolve(null),
    (fee) => (sweep && fee === null ? 'the wallet server returned no fee estimate' : null),
    { timeoutMs: FEE_ESTIMATE_TIMEOUT_MS, retryDelaysMs: [] },
  );
  // `null` = no callback wired, nothing to estimate, still loading, or failed;
  // otherwise a bigint atomic-units estimate.
  const estimatedFeeAtomic = feeEstimate.state?.status === 'ready' ? feeEstimate.state.value : null;
  const estimateError =
    sweep && feeEstimate.state?.status === 'failed' ? feeEstimate.state.error : null;
  const estimateLoading = sweep && feeEstimate.state?.status === 'loading';

  // How many inputs a BTC/LTC sweep will really spend. `sendBtcLtc` selects
  // EVERY spendable UTXO, and each one adds 68 vbytes, so pricing the preview
  // at one input showed the user a send amount larger than the tx we broadcast.
  // `null` means "not known" (no resolver wired, lookup failed, still in
  // flight); the preview then falls back to one input and says so below.
  // Keyed on its inputs and read through a ref, like the estimate above.
  const [sweepInputCount, setSweepInputCount] = useState<number | null>(null);
  const sweepCountRef = useRef(resolveSweepInputCount);
  sweepCountRef.current = resolveSweepInputCount;
  const hasSweepCount = resolveSweepInputCount !== undefined;
  useEffect(() => {
    setSweepInputCount(null);
    const count = sweepCountRef.current;
    if (!usesFeePicker || !sweep || !count) return;
    let alive = true;
    count(assetId).then(
      (n) => {
        if (alive && n !== null && Number.isInteger(n) && n > 0) setSweepInputCount(n);
      },
      () => {
        // Leave it null and keep the approximate label. A failed UTXO listing
        // must not disable Send: the handler prices the real input set anyway.
      },
    );
    return () => {
      alive = false;
    };
  }, [assetId, usesFeePicker, sweep, hasSweepCount]);

  // Non-sweep sends fund recipient + change out of the typical single input;
  // a sweep uses the real count when we have it. Falling back to 1 keeps the
  // pre-existing behaviour for the "unknown" case, which the caveat labels.
  const previewInputCount = sweep ? (sweepInputCount ?? 1) : 1;
  const sweepCountUnknown = sweep && usesFeePicker && sweepInputCount === null;

  // Every rate, tier or custom, passes through `applyFloor`: `send()` floors
  // before signing, so anything we show unfloored is a fee the user never
  // actually pays. When the floor bites on a custom rate we say so below
  // rather than quietly swapping the number under them.
  const customRateNum = parseFloat(customRateText);
  const customRateValid =
    Number.isFinite(customRateNum) && customRateNum > 0 && customRateText.trim() !== '';
  const customRateFloored = customRateValid ? applyFloor(customRateNum) : null;
  const customRateWasRaised = customRateValid && customRateNum < RELAY_FLOOR_SAT_PER_VB;
  const electrumRate: number | null = tier === 'custom' ? null : (tiers?.[tier] ?? null);
  const selectedRate: number | null =
    tier === 'custom'
      ? customRateFloored
      : electrumRate !== null
        ? applyFloor(electrumRate)
        : null;
  const recipientBytes = assetId === 'btc' || assetId === 'ltc' ? utxoRecipientOutputBytes(assetId, toAddress) : null;
  const selectedFeeSat =
    selectedRate !== null && recipientBytes !== null ? feeForTier(selectedRate, sweep, previewInputCount, recipientBytes) : null;

  // In sweep mode, amount is implicit: balance − fee.
  //  - UTXO: fee comes from the user-picked tier (selectedFeeSat), priced
  //    over `previewInputCount`, which is the same input set the handler
  //    sweeps whenever the shell can report it. Preview and broadcast then
  //    agree exactly, because both compute ceil(estimateVsize(n, 1) * rate).
  //  - Non-UTXO (XMR/WOW): fee comes from the live estimate we
  //    fetched via resolveSendFeeEstimate. The estimate is for 1
  //    input but the actual sweep may consume more; the handler
  //    recomputes against real N and pays the difference out of the
  //    sweep amount, so the user receives slightly less than the
  //    preview if their wallet has many small outputs. Honest
  //    framing: it's "approximately your balance", not "exactly".
  const sweepFee = usesFeePicker
    ? selectedFeeSat !== null
      ? BigInt(selectedFeeSat)
      : null
    : estimatedFeeAtomic;
  const sweepAmountAtomic =
    sweep && sweepFee !== null && balanceAtomic > sweepFee
      ? balanceAtomic - sweepFee
      : null;

  // Effective amount the user is trying to send (atomic):
  //  - sweep mode: balance − fee
  //  - manual mode: parseAmount(input)
  const effectiveAtomic = sweep
    ? sweepAmountAtomic
    : amountText
      ? parseAmount(assetId, amountText)
      : null;

  // Validation: insufficient funds if amount + fee > balance.
  let validationError: string | null = null;
  if (observedBalance === null) {
    validationError = 'Waiting for a current balance. Refresh the wallet to continue.';
  } else if (effectiveAtomic === null && !sweep && amountText.trim() !== '') {
    validationError = 'Invalid amount';
  } else if (effectiveAtomic !== null && effectiveAtomic <= 0n) {
    validationError = sweep
      ? 'Balance too low to cover fee at this tier'
      : 'Amount must be positive';
  } else if (
    !sweep &&
    effectiveAtomic !== null &&
    selectedFeeSat !== null &&
    effectiveAtomic + BigInt(selectedFeeSat) > balanceAtomic
  ) {
    validationError = 'Insufficient funds (amount + fee exceeds balance)';
  } else if (
    !usesFeePicker &&
    effectiveAtomic !== null &&
    effectiveAtomic > balanceAtomic
  ) {
    // For non-UTXO chains we don't know the fee at Compose time; the
    // handler computes it. The picker-floor check above is skipped, so
    // do a coarse `amount > balance` check here. The handler will still
    // return a precise "Insufficient funds: have X need amount + fee"
    // if the fee pushes us over.
    validationError = 'Insufficient funds';
  }

  // For UTXO assets, gate Continue on a picked fee. For others, the
  // fee is computed at sign-time, so amount-only validation is enough.
  // WOW's rough estimate can exceed a small balance that its exact native
  // quote can spend. Keep the preview unknown and let that quote decide.
  const wowMaxNeedsExactQuote = assetId === 'wow' && sweep && balanceAtomic > 1n
    && sweepFee !== null && sweepFee > 0n && balanceAtomic <= sweepFee;
  const canContinue = !validationError && (wowMaxNeedsExactQuote || (usesFeePicker
    ? selectedFeeSat !== null && effectiveAtomic !== null && effectiveAtomic > 0n && !validationError
    : effectiveAtomic !== null && effectiveAtomic > 0n && !validationError));

  const totalAtomic =
    effectiveAtomic !== null && selectedFeeSat !== null
      ? sweep
        ? effectiveAtomic + BigInt(selectedFeeSat) // = balance
        : effectiveAtomic + BigInt(selectedFeeSat)
      : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <h2 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>
        Send {asset.ticker}
      </h2>

      {usesFeePicker && recipientBytes === null && <FieldError>Recipient address is invalid. Go back and enter a valid address.</FieldError>}
      {/* Balance line */}
      {observedBalance !== null && <div style={{ fontSize: 14, color: 'var(--smirk-fg-muted)' }}>
        Balance: <strong>{formatAmount(balanceAtomic, assetId, 8)}</strong> {asset.ticker}
      </div>}

      {/* Amount field + Max. Max only renders for UTXO chains: for
          CryptoNote/Mimblewimble we don't know the fee at compose
          time so sweep is deferred to a Phase-2 handler. */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'stretch' }}>
        <input
          data-testid="send-amount-input"
          type="text"
          inputMode="decimal"
          value={
            sweep && sweepAmountAtomic !== null && sweepAmountAtomic > 0n
              ? formatAmount(sweepAmountAtomic, assetId, 8)
              : amountText
          }
          onInput={(e) => {
            if (!sweep) setAmountText((e.target as HTMLInputElement).value);
          }}
          placeholder={`0.00 ${asset.ticker}`}
          disabled={sweep}
          style={{
            ...amountInputStyle,
            opacity: sweep ? 0.7 : 1,
            cursor: sweep ? 'not-allowed' : 'text',
          }}
        />
        {sweepSupported && (
          <button
            data-testid="send-max-button"
            onClick={() => setSweep((s) => !s)}
            aria-pressed={sweep}
            style={{
              ...maxButtonStyle,
              background: sweep
                ? 'color-mix(in srgb, var(--smirk-accent) 30%, var(--smirk-bg-elevated))'
                : 'var(--smirk-bg-elevated)',
              color: sweep ? 'var(--smirk-accent)' : 'var(--smirk-fg)',
            }}
          >
            MAX
          </button>
        )}
      </div>

      <UsdEstimate amount={effectiveAtomic} assetId={assetId} formatEquivalent={formatEquivalent} price={resolveUsdPrice?.(assetId)} testid="send-amount-usd" />
      {validationError && <FieldError>{validationError}</FieldError>}

      {/* Sweep with an unknown input count: the number above is priced for a
          single UTXO, and the broadcast prices every one the wallet holds.
          Say that out loud rather than presenting an exact-looking amount the
          tx will undershoot. */}
      {sweepCountUnknown && !validationError && (
        <div
          data-testid="send-sweep-approx-note"
          style={{ fontSize: 11, color: 'var(--smirk-fg-muted)', padding: '4px 0' }}
        >
          Approximate: the fee shown assumes one input. Sweeping several
          coins costs more, so you may receive slightly less than this.
        </div>
      )}

      {/* Recipient: read-only here, tap to edit goes back. Empty
          string is the Grin "manual slatepack" sentinel; show a
          label instead of an empty value. */}
      <ReviewRow
        label="To"
        value={toAddress ? truncateMiddle(toAddress, 24) : '— slatepack only —'}
        mono
        small
      />

      {/* Fee tier picker (UTXO chains only) */}
      {usesFeePicker && <div style={{ marginTop: 4 }}>
        <div
          style={{
            fontSize: 10,
            color: 'var(--smirk-fg-muted)',
            textTransform: 'uppercase',
            marginBottom: 4,
          }}
        >
          Network fee
        </div>
        {tiersError && (
          <FeeRetry testid="send-fee" onRetry={feeTiers.retry}>
            Fee estimate failed: {tiersError}
          </FeeRetry>
        )}
        {!tiers && !tiersError && (
          <div style={{ fontSize: 11, opacity: 0.5, padding: '4px 0' }}>
            {tiersAttempt > 1
              ? `Loading fee rates… (try ${tiersAttempt} of ${FEE_TIER_MAX_ATTEMPTS})`
              : 'Loading fee rates…'}
          </div>
        )}
        {tiers && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            {(['fast', 'normal', 'slow'] as const).map((t) => {
              const electrum = tiers[t];
              // Display the floored rate: it's what the tx will use.
              const displayRate =
                electrum !== null && electrum !== undefined ? applyFloor(electrum) : null;
              const active = tier === t;
              const fee =
                displayRate !== null && recipientBytes !== null
                  ? feeForTier(displayRate, sweep, previewInputCount, recipientBytes)
                  : null;
              return (
                <button
                  key={t}
                  data-testid={`send-fee-tier-${t}`}
                  onClick={() => setTier(t)}
                  disabled={displayRate === null}
                  aria-pressed={active}
                  style={tierRowStyle(active, displayRate === null)}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <RadioDot active={active} />
                    <span style={{ fontWeight: 500, textTransform: 'capitalize', fontSize: 12 }}>{t}</span>
                  </span>
                  <span style={{ fontSize: 10, opacity: 0.7 }}>{tierEta(t)}</span>
                  <span style={{ fontSize: 11, fontFamily: 'var(--smirk-font-family-mono)' }}>
                    {displayRate !== null
                      ? `${displayRate.toFixed(1)} sat/vB · ${fee !== null ? formatFeeShort(fee, asset) : '—'}`
                      : '—'}
                  </span>
                </button>
              );
            })}

            {/* Custom tier: user-controlled rate. Useful when the
                network is calm and Electrum collapses fast/normal/slow
                to the same value (often 1.0 sat/vB), which lands at
                some nodes' minrelay edge and gets rejected. */}
            <button
              onClick={() => setTier('custom')}
              aria-pressed={tier === 'custom'}
              style={tierRowStyle(tier === 'custom', false)}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <RadioDot active={tier === 'custom'} />
                <span style={{ fontWeight: 500, fontSize: 12 }}>Custom</span>
              </span>
              <span style={{ fontSize: 10, opacity: 0.7 }}>sat/vB</span>
              <input
                data-testid="send-custom-fee-rate-input"
                type="number"
                min="0"
                step="0.1"
                value={customRateText}
                onInput={(e) => {
                  setCustomRateText((e.target as HTMLInputElement).value);
                  setTier('custom');
                }}
                onClick={(e) => e.stopPropagation()}
                placeholder="2.0"
                style={customRateInputStyle}
              />
            </button>
            {tier === 'custom' && !customRateValid && (
              <FieldError>Enter a positive number for the custom fee rate.</FieldError>
            )}
            {/* The floor is applied again inside `send()`, so a sub-floor
                custom rate never reaches the network. Tell the user here
                instead of showing a rate that isn't the one we sign. */}
            {tier === 'custom' && customRateWasRaised && (
              <div
                data-testid="send-custom-fee-floored"
                style={{ fontSize: 11, color: 'var(--smirk-fg-muted)', padding: '4px 0' }}
              >
                Raised to {RELAY_FLOOR_SAT_PER_VB} sat/vB: the network relay
                minimum. Lower rates are rejected by the nodes we broadcast
                through.
              </div>
            )}
          </div>
        )}
      </div>}

      {/* Fee preview: only render once we have a real number. Before
          the user has entered an amount the estimate is null (the
          shell can't size against zero inputs); rendering a phantom
          placeholder there is misleading on assets where input count
          actually changes the fee (Grin: each extra input adds
          500_000 nanogrin). */}
      {!usesFeePicker && estimatedFeeAtomic !== null && (
        <div
          style={{
            marginTop: 4,
            padding: '6px 10px',
            background: 'var(--smirk-bg-sunken)',
            borderRadius: 'var(--smirk-radius, 8px)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 12,
          }}
        >
          <span style={{ color: 'var(--smirk-fg-muted)' }}>Network fee (est.)</span>
          <strong style={{ fontFamily: 'var(--smirk-font-family-mono)' }}>
            {`${formatAmount(estimatedFeeAtomic, assetId, 8)} ${asset.ticker}`}
          </strong>
        </div>
      )}
      {wowMaxNeedsExactQuote && <div data-testid="send-max-exact-fee-note" style={{ fontSize: 11, color: 'var(--smirk-fg-muted)' }}>
        The estimate leaves no spendable amount. The exact fee will be checked before sending.
      </div>}
      {/* Max on XMR/WOW sends balance minus this estimate, so Continue waits
          for it. Say so while it loads, and why if it does not arrive. */}
      {!usesFeePicker && estimateLoading && (
        <div data-testid="send-fee-estimate-loading" style={{ fontSize: 11, opacity: 0.5, padding: '4px 0' }}>
          Estimating the network fee for Max…
        </div>
      )}
      {!usesFeePicker && estimateError && (
        <FeeRetry testid="send-fee-estimate" onRetry={feeEstimate.retry}>
          Could not estimate the network fee for Max: {estimateError}. Continue stays off until it loads.
        </FeeRetry>
      )}

      {/* Total. For non-picker assets we don't know the fee yet, so the
          "amount + fee" total row is suppressed; the Review screen will
          display the final fee once the handler has computed it. */}
      {usesFeePicker && (
        <div
          style={{
            marginTop: 4,
            padding: '6px 10px',
            background: 'var(--smirk-bg-sunken)',
            borderRadius: 'var(--smirk-radius, 8px)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 12,
          }}
        >
          <span style={{ color: 'var(--smirk-fg-muted)' }}>Total (amount + fee)</span>
          <strong style={{ fontFamily: 'var(--smirk-font-family-mono)' }}>
            {totalAtomic !== null ? formatAmount(totalAtomic, assetId, 8) : '—'} {asset.ticker}
          </strong>
        </div>
      )}

      <div style={{ marginTop: 4 }}>
        <Button
          testid="send-compose-continue"
          onClick={() =>
            onContinue({
              amountText,
              previewAmountAtomic: effectiveAtomic,
              tier,
              // Floored, so Review and the signer agree with what was shown here.
              customRate:
                tier === 'custom' && customRateFloored !== null ? customRateFloored : undefined,
              sweep,
            })
          }
          {...(!canContinue ? { disabled: true } : {})}
        >
          {asset.family.family === 'mimblewimble'
            ? 'Continue to slatepack'
            : 'Continue to review'}
        </Button>
      </div>
    </div>
  );
}

function tierEta(tier: 'fast' | 'normal' | 'slow'): string {
  if (tier === 'fast') return '~5 min';
  if (tier === 'normal') return '~15 min';
  return '~30 min';
}

/**
 * Short fee display: `120 lits` for small fees, `0.005 LTC` once the
 * fee is large enough that coin units read naturally. Always labeled so
 * a glance at the tier picker tells the user both rate + absolute fee
 * with units (e.g. `1.1 sat/vB · 120 lits`).
 *
 * Per-asset atomic-unit names are hardcoded here for BTC/LTC; they
 * belong in the `@smirk/assets` registry alongside decimals.
 */
function formatFeeShort(atomicFee: number, asset: AssetDefinition): string {
  // Threshold: switch from atomic units to coin units when the fee
  // would be more than `cap` of a coin (0.001).
  const cutoff = 10 ** (asset.decimals - 3);
  if (atomicFee < cutoff) {
    return `${atomicFee} ${atomicUnitName(asset)}`;
  }
  return formatAmountWithAsset(BigInt(atomicFee), asset, 8);
}

function atomicUnitName(asset: AssetDefinition): string {
  switch (asset.id) {
    case 'btc':
      return 'sat';
    case 'ltc':
      return 'lits';
    default:
      return 'atomic';
  }
}

function truncateMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const half = Math.floor((max - 1) / 2);
  return `${s.slice(0, half)}…${s.slice(-half)}`;
}

// ============================================================================
// Step 3: Review (read-only confirm)
// ============================================================================

function Review({
  assetId,
  amountText,
  toAddress,
  feeTier,
  customFeeRate,
  sweep,
  previewAmountAtomic,
  parseAmount,
  resolveFeeRates,
  formatEquivalent,
  resolveUsdPrice,
  resolveSendFeeEstimate,
  onReviewSavedPayment,
  releaseRevision,
  onUnlockAgain,
  onOpenBackend,
  onSubmit,
}: {
  assetId: string;
  amountText: string;
  toAddress: string;
  feeTier: FeeTier;
  customFeeRate: number | undefined;
  sweep: boolean;
  previewAmountAtomic?: string;
  parseAmount: (assetId: string, text: string) => bigint | null;
  resolveFeeRates: (assetId: string) => Promise<FeeTiers>;
  formatEquivalent?: (id: string, amount: bigint) => string | null;
  resolveUsdPrice?: (assetId: string) => number | null;
  resolveSendFeeEstimate?: (
    assetId: string,
    options?: { sweep?: boolean },
  ) => Promise<bigint | null>;
  onReviewSavedPayment?: () => void;
  releaseRevision?: number;
  onUnlockAgain?: () => void;
  onOpenBackend?: () => void;
  onSubmit: (args: { amountAtomic: bigint; feeRateSatPerVb: number }) => Promise<SendSubmitResult>;
}) {
  const asset = mustGetAsset(assetId);
  const usesFeePicker = asset.family.family === 'utxo';
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<Extract<SendSubmitResult, {ok: false}> | null>(null);
  useEffect(() => {
    setError(previous => previous?.refusalCode === 'ordinary_operation_unresolved' ? null : previous);
  }, [releaseRevision]);
  // Re-fetch tiers on mount: rates may have shifted since Compose loaded
  // them. Cheap insurance against signing a stale fee. (Skipped for custom
  // tier: user explicitly set their rate; and for non-picker assets: their
  // fee comes from the handler, not a tier.) Send waits for this rate, so the
  // wait must always end: each attempt times out, retries are bounded, and
  // the last failure is shown with a Retry. An answer without a usable rate
  // for the chosen tier is a failure too, not an endless "loading…". A valid
  // rate that lands after that failure is still used, and the row shows it
  // before Send turns on: the popup answers a silent fee service with its
  // fallback rate only when the API client gives up at 30 s, after the last
  // attempt here has already timed out.
  //
  // The fetch is keyed on the asset and tier, and its answer is only ever
  // read for the key it was fetched for, so a draft changed in place under a
  // mounted Review can never price one coin with another coin's rate.
  const refetchTier = usesFeePicker && feeTier !== 'custom' ? feeTier : null;
  const feeTiers = useFeeTierFetch(
    assetId,
    refetchTier === null ? null : `review|${refetchTier}`,
    resolveFeeRates,
    (t) => (refetchTier === null || usableRate(t?.[refetchTier])
      ? null
      : `the fee service returned no ${refetchTier} rate`),
  );
  const tiers = feeTiers.state?.status === 'ready' ? feeTiers.state.value : null;
  const tiersError = feeTiers.state?.status === 'failed' ? feeTiers.state.error : null;
  const tiersAttempt = feeTiers.state?.status === 'loading' ? feeTiers.state.attempt : 1;
  const [estimatedFeeAtomic, setEstimatedFeeAtomic] = useState<bigint | null>(null);
  // For CryptoNote (XMR/WOW) the fee is computed server-side, so `rate`
  // is a constant 0 and can't gate the Send button. Track whether the
  // display estimate has settled so we don't let the user commit while
  // the review still reads "Estimating…". Falls back to settled after a
  // timeout / on failure; the send-handler computes the real fee
  // regardless, so a slow estimate must never permanently block Send.
  const [feeEstimatePending, setFeeEstimatePending] = useState(!usesFeePicker);

  // Re-fetch the live fee estimate on mount for non-picker assets, same
  // pattern as Compose. Estimate may have shifted in the time it took
  // the user to review; in sweep mode the input count is significant
  // so we tell the shell to size the estimate for the actual spendable
  // output count.
  //
  // Keyed on what is asked, not on the callback's identity: the popup passes
  // a fresh closure on every session write, and restarting here also
  // restarted the 12 s safety valve, so steady writes could hold Send behind
  // "Estimating…" indefinitely.
  const estimateRef = useRef(resolveSendFeeEstimate);
  estimateRef.current = resolveSendFeeEstimate;
  const hasEstimate = resolveSendFeeEstimate !== undefined;
  useEffect(() => {
    const estimate = estimateRef.current;
    if (usesFeePicker || !estimate) {
      setFeeEstimatePending(false);
      return;
    }
    let alive = true;
    setFeeEstimatePending(true);
    setEstimatedFeeAtomic(null);
    const settle = () => {
      if (alive) setFeeEstimatePending(false);
    };
    // Safety valve: never block Send forever if the estimate hangs.
    const fallback = setTimeout(settle, 12_000);
    estimate(assetId, { sweep }).then(
      (fee) => {
        if (!alive) return;
        if (fee !== null) setEstimatedFeeAtomic(fee);
        clearTimeout(fallback);
        settle();
      },
      () => {
        if (!alive) return;
        clearTimeout(fallback);
        settle();
      },
    );
    return () => {
      alive = false;
      clearTimeout(fallback);
    };
  }, [assetId, usesFeePicker, hasEstimate, sweep]);

  // Same rate-resolution as Compose: every rate gets the relay floor, so
  // 'normal' at 1.0 sat/vB displays + ships as 1.1 and a custom 0.5 displays
  // + ships as 1.1. Compose already floored `customFeeRate` before persisting
  // it; flooring again here keeps the Review row honest for a `wizard.fields`
  // value written by an older build. For non-picker assets the rate is
  // meaningless: the dispatcher ignores feeRateSatPerVb for XMR/WOW/Grin.
  const fetchedRate = refetchTier === null ? undefined : tiers?.[refetchTier];
  const electrumRate = usableRate(fetchedRate) ? fetchedRate : null;
  const rate: number | null = !usesFeePicker
    ? 0
    : feeTier === 'custom'
      ? customFeeRate !== undefined && Number.isFinite(customFeeRate) && customFeeRate > 0
        ? applyFloor(customFeeRate)
        : null
      : electrumRate !== null
        ? applyFloor(electrumRate)
        : null;
  // amountAtomic for the OUTGOING tx (what the recipient receives).
  // In sweep mode the send-handler computes it from balance − fee on
  // its side; here we just pass 0 since it's ignored. (Caller knows.)
  const amountAtomic = sweep ? 0n : parseAmount(assetId, amountText);
  const displayedAmount = sweep
    ? previewAmountAtomic && /^\d+$/.test(previewAmountAtomic) ? BigInt(previewAmountAtomic) : null
    : amountAtomic;

  const recipientValid = assetId !== 'btc' && assetId !== 'ltc' || utxoRecipientOutputBytes(assetId, toAddress) !== null;
  const canSend =
    recipientValid &&
    rate !== null &&
    rate !== undefined &&
    (sweep || (amountAtomic !== null && amountAtomic > 0n)) &&
    // CryptoNote: don't allow commit until the fee estimate has settled.
    !feeEstimatePending;

  // One submit at a time. The disabled button is not enough on its own: it
  // only turns off when Preact re-renders, and two clicks dispatched in the
  // same task (a script, an automation driver) both reach this handler first.
  const submittingRef = useRef(false);
  const handleSubmit = async () => {
    if (submittingRef.current || !canSend || rate === null || rate === undefined) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    const result = await onSubmit({
      amountAtomic: amountAtomic ?? 0n,
      feeRateSatPerVb: rate,
    });
    submittingRef.current = false;
    setSubmitting(false);
    if (!result.ok && !result.submissionUnknown) setError(result);
  };

  return (
    <div>
      <StepTitle>Review</StepTitle>
      <ReviewRow label="Asset" value={`${asset.displayName} (${asset.ticker})`} />
      <ReviewRow
        label="Amount"
        value={
          sweep
            ? `Max (sweeps balance)`
            : amountAtomic !== null
              ? formatAmountWithAsset(amountAtomic, asset, 8)
              : '—'
        }
      />
      <ReviewRow
        label="To"
        value={toAddress || '— slatepack only —'}
        mono
      />
      <UsdEstimate amount={displayedAmount} assetId={assetId} formatEquivalent={formatEquivalent} price={resolveUsdPrice?.(assetId)} testid="send-review-usd" />
      {sweep && displayedAmount !== null && <div style={{ fontSize: 11, color: 'var(--smirk-fg-muted)' }}>Max estimate; the final network fee may change.</div>}
      {usesFeePicker ? (
        <ReviewRow
          label="Fee tier"
          value={`${feeTier} (${
            rate !== null && rate !== undefined
              ? `${rate} sat/vB`
              : refetchTier === null
                ? 'no rate set'
                : tiersError
                  ? 'unavailable'
                  : tiersAttempt > 1
                    ? `retrying, try ${tiersAttempt} of ${FEE_TIER_MAX_ATTEMPTS}…`
                    : 'loading…'
          })`}
        />
      ) : (
        <ReviewRow
          label="Network fee"
          value={
            estimatedFeeAtomic !== null
              ? `~${formatAmountWithAsset(estimatedFeeAtomic, asset, 8)} ${asset.ticker}`
              : feeEstimatePending
                ? 'Estimating…'
                : 'computed at send'
          }
        />
      )}
      {tiersError && (
        <FeeRetry testid="send-review-fee" onRetry={feeTiers.retry}>
          Could not load the current {feeTier} fee rate: {tiersError}. Send stays off until it loads.
        </FeeRetry>
      )}
      {!recipientValid && <FieldError>Recipient address is invalid. Go back and enter a valid address.</FieldError>}
      {error && <FieldError>{error.error}</FieldError>}
      {error?.refusalCode === 'ordinary_operation_unresolved' && onReviewSavedPayment ? (
        <PrimaryButton testid="send-review-saved" onClick={() => { setError(null); onReviewSavedPayment(); }}>Review saved {asset.ticker} payments</PrimaryButton>
      ) : error?.refusalCode === 'enrollment_password_unlock_required' && onUnlockAgain ? (
        <PrimaryButton testid="send-review-unlock" onClick={onUnlockAgain}>Lock and unlock again</PrimaryButton>
      ) : error?.refusalCode === 'backend_selection_required' && onOpenBackend ? (
        <PrimaryButton testid="send-review-open-backend" onClick={onOpenBackend}>Choose wallet server</PrimaryButton>
      ) : submitting ? (
        <SendProgress phase="preparing" amount={sweep ? 'Max' : amountText} ticker={asset.ticker} />
      ) : (
        <PrimaryButton testid="send-review-submit" disabled={!canSend} onClick={handleSubmit}>
          {sweep ? 'Review fee for Max' : 'Review final fee'}
        </PrimaryButton>
      )}
    </div>
  );
}

// ============================================================================
// Done
// ============================================================================

// ============================================================================
// GrinExchange: interactive S1↔S2 step for Mimblewimble sends.
// ============================================================================
//
// Replaces the one-shot Review step for Grin. Phases:
//   1. Not yet built: auto-build S1 on mount via `onBuild`.
//   2. Built: display the armored slatepack (copy / share) + paste
//      box for the receiver's S2 response.
//   3. Paste received: call `onFinalize` → on success, wizard advances
//      to Done with kernel_excess as the displayed "txid".
//
// All state lives in wizard.fields so a popup-close mid-exchange
// resumes here on reopen.

interface GrinExchangeProps {
  assetId: string;
  toAddress: string;
  amountText: string;
  parseAmount: (assetId: string, text: string) => bigint | null;
  formatEquivalent?: (id: string, amount: bigint) => string | null;
  resolveUsdPrice?: (assetId: string) => number | null;

  armoredOutgoing?: string;
  senderContextJson?: string;
  slateId?: string;
  relayId?: string;
  senderInputsJson?: string;
  changeOutputJson?: string;
  error?: string;
  /** S2 slatepack pre-filled by the Inbox dispatcher. When present the
   *  textarea opens already populated and the user just confirms the
   *  finalize. */
  pastedS2?: string;
  /** Persists the response slatepack as it is typed or pasted, so closing the popup
   *  before "Finalize" keeps it. A slatepack response holds no secret. */
  onDraftS2?: (text: string) => void;
  /** Actual atomic fee committed to in the built S1. Renders a
   *  read-only amount/fee/total summary on the Share-slatepack view
   *  so the sender can verify the slate before handing it over. */
  feeAtomic?: bigint;

  onBuild: (args: { amountAtomic: bigint; toAddress: string }) => Promise<GrinBuildSlateOutcome>;
  onFinalize: (args: { s2: string }) => Promise<GrinFinalizeOutcome>;
  onCancel: () => void | Promise<void>;
}

function GrinExchange(props: GrinExchangeProps) {
  const asset = mustGetAsset(props.assetId);
  const [building, setBuilding] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  // Synchronous re-entrancy guard. React state updates are batched:
  // two click events on the same tick both see `finalizing === false`
  // and both call onFinalize, producing a double-spend attempt against
  // the same locked inputs. The ref flips atomically inside the click
  // handler so the second click is dropped before any await fires.
  const finalizingRef = useRef(false);
  const [s2Text, setS2Text] = useState(props.pastedS2 ?? '');
  // Keep the pasted response across a closed popup. The last value is
  // flushed when the step unmounts or the page is hidden.
  const draftS2 = useRef(props.onDraftS2);
  draftS2.current = props.onDraftS2;
  const lastS2 = useRef(s2Text);
  const savedS2 = useRef(props.pastedS2 ?? '');
  useEffect(() => {
    lastS2.current = s2Text;
    if (s2Text === savedS2.current) return undefined;
    // Saved on every change (a local write): a debounce would lose the last keystrokes when the popup closes.
    savedS2.current = s2Text; draftS2.current?.(s2Text);
    return undefined;
  }, [s2Text]);
  useEffect(() => {
    const flush = () => { if (lastS2.current !== savedS2.current) { savedS2.current = lastS2.current; draftS2.current?.(lastS2.current); } };
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); flush(); };
  }, []);
  const [copied, setCopied] = useState(false);

  // If the Inbox dispatcher arrives with a pasted S2 after this
  // component is already mounted (e.g. user switches tabs and back),
  // pick it up. The dispatcher writes to wizard.fields.grinPastedS2
  // which flows through props.pastedS2.
  useEffect(() => {
    if (props.pastedS2 && !s2Text) {
      setS2Text(props.pastedS2);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.pastedS2]);

  // Trigger S1 build on first mount if we don't already have one.
  // The wizard's state persists across popup close; if the user
  // already built S1 and closed the popup, we skip rebuilding.
  useEffect(() => {
    if (props.armoredOutgoing) return;
    let alive = true;
    const amountAtomic = props.parseAmount(props.assetId, props.amountText);
    if (amountAtomic === null || amountAtomic <= 0n) return;
    setBuilding(true);
    props
      .onBuild({ amountAtomic, toAddress: props.toAddress })
      .finally(() => {
        if (alive) setBuilding(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.armoredOutgoing]);

  const copy = (text: string) => {
    void copyText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    }).catch(() => undefined);
  };

  const handleFinalize = async () => {
    if (!s2Text.trim()) return;
    if (finalizingRef.current) return;
    finalizingRef.current = true;
    setFinalizing(true);
    try {
      await props.onFinalize({ s2: s2Text.trim() });
    } finally {
      setFinalizing(false);
      finalizingRef.current = false;
    }
  };

  // ----- Building phase -----
  if (building && !props.armoredOutgoing) {
    return (
      <div>
        <StepTitle>Building slate…</StepTitle>
        <FullPageStatus>
          Selecting inputs, signing your half of the kernel, and locking
          outputs on the server.
        </FullPageStatus>
      </div>
    );
  }

  // ----- Broadcasting phase -----
  // Same full-page treatment as the build phase so the UI is
  // unambiguously busy. Without this the only feedback during the
  // ~5s push_transaction → JSON-RPC roundtrip was the button text
  // flipping to "Broadcasting…": easy to miss, leading to second-
  // click confusion (the synchronous `finalizingRef` swallows the
  // second click but the user has no idea why it "didn't do
  // anything").
  if (finalizing) {
    return (
      <div>
        <StepTitle>Broadcasting…</StepTitle>
        <FullPageStatus>
          Pushing the signed kernel to the Grin node. This usually
          completes in a few seconds; closing the popup is fine — the
          wizard resumes on reopen.
        </FullPageStatus>
      </div>
    );
  }

  // ----- Build-failed (no slatepack to show, with error) -----
  if (!props.armoredOutgoing && props.error) {
    return (
      <div>
        <StepTitle>Couldn't build slate</StepTitle>
        <FieldError>{props.error}</FieldError>
        <PrimaryButton onClick={() => void props.onCancel()}>
          Cancel
        </PrimaryButton>
      </div>
    );
  }

  // ----- Awaiting S2 -----
  // Two-action layout: top half is "send the slatepack out", bottom
  // half is "paste their response and broadcast". Previously the
  // full slatepack hex was rendered inline (max-height scroll box +
  // wall of paragraph text + relay sentence), which crowded the
  // popup and buried the Paste textarea below the fold.
  const slatepackLen = props.armoredOutgoing?.length ?? 0;
  const parsedAmount = props.parseAmount(props.assetId, props.amountText);
  const totalAtomic =
    parsedAmount !== null && props.feeAtomic !== undefined
      ? parsedAmount + props.feeAtomic
      : null;
  return (
    <div>
      <StepTitle>Share slatepack</StepTitle>
      <UsdEstimate amount={parsedAmount} assetId={props.assetId} formatEquivalent={props.formatEquivalent} price={props.resolveUsdPrice?.(props.assetId)} testid="send-review-usd" />

      {/* Fee/total summary: read-only confirmation that the built
          S1 matches what the user intended. Renders only once we
          have a real fee from the build step (compose preview was an
          estimate; this is the real number committed to the slate). */}
      {(parsedAmount !== null || props.feeAtomic !== undefined) && (
        <div
          style={{
            padding: '8px 10px',
            background: 'var(--smirk-bg-sunken)',
            border: '1px solid var(--smirk-border)',
            borderRadius: 'var(--smirk-radius, 8px)',
            fontSize: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 3,
            marginBottom: 8,
          }}
        >
          {parsedAmount !== null && (
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: 'var(--smirk-fg-muted)' }}>Amount</span>
              <strong style={{ fontFamily: 'var(--smirk-font-family-mono)' }}>
                {formatAmountWithAsset(parsedAmount, asset, 8)}
              </strong>
            </div>
          )}
          {props.feeAtomic !== undefined && (
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: 'var(--smirk-fg-muted)' }}>Network fee</span>
              <strong style={{ fontFamily: 'var(--smirk-font-family-mono)' }}>
                {formatAmountWithAsset(props.feeAtomic, asset, 8)}
              </strong>
            </div>
          )}
          {totalAtomic !== null && (
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                paddingTop: 3,
                borderTop: '1px solid var(--smirk-border)',
              }}
            >
              <span style={{ color: 'var(--smirk-fg-muted)' }}>Total deducted</span>
              <strong style={{ fontFamily: 'var(--smirk-font-family-mono)' }}>
                {formatAmountWithAsset(totalAtomic, asset, 8)}
              </strong>
            </div>
          )}
        </div>
      )}

      {/* Action 1: copy the slatepack out. Single-row card; the full
          hex is one click away ("Show") but doesn't dominate the
          screen by default. */}
      <div
        style={{
          display: 'flex',
          gap: 6,
          alignItems: 'center',
          padding: '8px 10px',
          background: 'var(--smirk-bg-sunken)',
          border: '1px solid var(--smirk-border)',
          borderRadius: 'var(--smirk-radius, 8px)',
        }}
      >
        <div style={{ flex: 1, fontSize: 11, lineHeight: 1.3 }}>
          <div style={{ fontWeight: 600 }}>📦 Slatepack ready</div>
          <div
            style={{
              fontSize: 10,
              color: 'var(--smirk-fg-muted)',
              fontFamily: 'var(--smirk-font-family-mono)',
            }}
          >
            {slatepackLen} chars · send to{' '}
            {props.toAddress
              ? truncateMiddle(props.toAddress, 16)
              : 'recipient'}
          </div>
        </div>
        <Button onClick={() => copy(props.armoredOutgoing ?? '')}>
          {copied ? '✓' : '⧉ Copy'}
        </Button>
      </div>

      {props.relayId && (
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            marginTop: 6,
            padding: '3px 8px',
            fontSize: 10,
            color: 'var(--smirk-positive)',
            background: 'var(--smirk-bg-sunken)',
            border: '1px solid var(--smirk-positive)',
            borderRadius: 'var(--smirk-radius, 8px)',
            fontFamily: 'var(--smirk-font-family-mono)',
            letterSpacing: '0.04em',
          }}
          title="If the recipient is a Smirk user, the slatepack appears in their Inbox automatically."
        >
          ● relay posted
        </div>
      )}

      <details style={{ marginTop: 6, fontSize: 11 }}>
        <summary style={{ cursor: 'pointer', color: 'var(--smirk-fg-muted)' }}>
          Show full slatepack
        </summary>
        <button
          onClick={() => copy(props.armoredOutgoing ?? '')}
          data-no-uppercase
          title="Click to copy"
          style={{
            fontFamily: 'var(--smirk-font-family-mono)',
            fontSize: 10,
            wordBreak: 'break-all',
            padding: '8px 10px',
            marginTop: 4,
            background: 'var(--smirk-bg-sunken)',
            border: '1px solid var(--smirk-border)',
            borderRadius: 'var(--smirk-radius, 8px)',
            color: 'inherit',
            cursor: 'pointer',
            width: '100%',
            textAlign: 'left',
            maxHeight: 140,
            overflowY: 'auto',
            lineHeight: 1.2,
          }}
        >
          {props.armoredOutgoing}
        </button>
      </details>

      {/* Action 2: paste their response and broadcast. */}
      <div
        style={{
          fontSize: 10,
          color: 'var(--smirk-fg-muted)',
          textTransform: 'uppercase',
          letterSpacing: '0.06em',
          marginTop: 18,
          marginBottom: 4,
        }}
      >
        Paste their signed response
      </div>
      <textarea data-testid="grin-response"
        value={s2Text}
        onInput={(e) => setS2Text((e.target as HTMLTextAreaElement).value)}
        placeholder="BEGINSLATEPACK…"
        rows={4}
        style={textareaStyle}
      />
      {props.error && <FieldError>{props.error}</FieldError>}

      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button
          onClick={() => void props.onCancel()}
          style={{
            flex: 1,
            fontSize: 12,
            padding: '10px 12px',
            background: 'var(--smirk-bg-elevated)',
            border: '1px solid var(--smirk-border-strong, var(--smirk-border))',
            borderRadius: 'var(--smirk-radius, 8px)',
            color: 'inherit',
            cursor: 'pointer',
            fontFamily: 'inherit',
          }}
        >
          Cancel send
        </button>
        <Button
          onClick={handleFinalize}
          {...(!s2Text.trim() || finalizing ? { disabled: true } : {})}
        >
          {finalizing ? 'Broadcasting…' : 'Finalize & broadcast'}
        </Button>
      </div>

      <div
        style={{
          fontSize: 10,
          color: 'var(--smirk-fg-muted)',
          marginTop: 10,
          textAlign: 'center',
        }}
      >
        {props.amountText} {asset.ticker} locked · cancel to unlock
      </div>
    </div>
  );
}

export function DoneStep({
  txid: reportedTxid,
  amount,
  relayWarning,
  signedTxid,
  assetId,
  onClose,
  onCheckActivity,
  onDismissReceipt,
}: {
  txid?: string;
  amount?: string;
  relayWarning?: string;
  signedTxid?: string;
  assetId?: string;
  onClose: () => void;
  onCheckActivity?: () => void;
  onDismissReceipt?: () => Promise<void>;
}) {
  const isUtxo = assetId === 'btc' || assetId === 'ltc';
  const txid = typeof reportedTxid === 'string' &&
    (!isUtxo || (reportedTxid.length === 64 && /^[0-9a-f]+$/i.test(reportedTxid)))
    ? reportedTxid
    : undefined;
  const warning = isUtxo && !txid ? utxoRelayWarning(relayWarning ?? reportedTxid) : undefined;
  const unverifiedId = !txid && typeof signedTxid === 'string' && /^[0-9a-f]{64}$/i.test(signedTxid) ? signedTxid : undefined;
  const explorerUrl = txid && assetId ? explorerTxUrl(assetId, txid) : null;
  const [copied, setCopied] = useState(false);

  // Auto-return home. The receipt had exactly one exit, a button press, so a
  // send left the wallet parked on a success screen until the user came back
  // and dismissed it, sometimes an hour later. The transaction id is on the
  // asset's Activity list either way, so there is nothing here that is lost by
  // leaving.
  //
  // The countdown is visible and cancellable rather than silent: a screen that
  // vanishes while you are copying a txid is worse than one that lingers.
  const [secondsLeft, setSecondsLeft] = useState(AUTO_DISMISS_SECS);
  const [autoDismiss, setAutoDismiss] = useState(() => Boolean(txid));
  useEffect(() => {
    if (!autoDismiss) return undefined;
    const id = window.setInterval(() => {
      setSecondsLeft((n) => n - 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [autoDismiss]);
  useEffect(() => {
    if (autoDismiss && secondsLeft <= 0) onClose();
  }, [autoDismiss, secondsLeft, onClose]);
  const copyTxid = () => {
    if (!txid) return;
    // Copying is the clearest signal the user still wants this screen. Stop the
    // countdown rather than yanking it away mid-interaction.
    setAutoDismiss(false);
    void copyText(txid).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    }).catch(() => undefined);
  };
  // Grin-specific: the "sent" state really means "broadcast: kernel
  // is in the node's pool". On-chain confirmation takes ~10 minutes
  // (10 blocks at the conservative confirmation threshold). Make this
  // explicit so the user doesn't refresh-loop expecting an instant
  // confirmation. Other chains finalize faster and "Sent" is accurate.
  const isGrin = assetId === 'grin';
  const headline = !txid ? 'Payment status unknown' : isGrin ? 'Broadcast' : 'Sent';
  const sublabel = isGrin && txid
    ? 'Awaiting on-chain confirmation. Refresh in a few minutes.'
    : null;
  const fieldLabel = isGrin ? 'Kernel ID' : 'Transaction ID';

  return (
    <div style={{ textAlign: 'center', padding: '24px 16px' }}>
      {txid && <div style={{ fontSize: 40 }}>✓</div>}
      <div style={{ fontSize: 16, fontWeight: 600, marginTop: 8 }}>{headline}</div>
      {assetId && <div>{amount ? amount + ' ' : ''}{assetId.toUpperCase()}</div>}
      {sublabel && (
        <div
          style={{
            marginTop: 6,
            fontSize: 11,
            color: 'var(--smirk-fg-muted)',
            lineHeight: 1.4,
          }}
        >
          {sublabel}
        </div>
      )}
      {(warning || unverifiedId) && (
        <details style={{ marginTop: 14, textAlign: 'left', fontSize: '1rem', lineHeight: 1.5 }}>
          <summary>Payment details</summary>
          {unverifiedId && <div style={{ overflowWrap: 'anywhere' }}>Signed transaction ID: {unverifiedId}</div>}
          {warning && <div style={{ marginTop: 4, whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{warning}</div>}
        </details>
      )}
      {!txid && !onCheckActivity && (
        <div
          style={{
            marginTop: 14,
            fontSize: 12,
            color: 'var(--smirk-fg-muted)',
            lineHeight: 1.4,
          }}
        >
          Check Activity before trying again.
        </div>
      )}
      {txid && (
        <div style={{ marginTop: 14 }}>
          <div
            style={{
              fontSize: 10,
              color: 'var(--smirk-fg-muted)',
              textTransform: 'uppercase',
              marginBottom: 4,
              letterSpacing: '0.06em',
            }}
          >
            {fieldLabel}
          </div>
          {/* Click to copy. The data-no-uppercase attribute is the
              opt-out hook for pixel themes (DMG/Workbench) that
              uppercase everything; the hex itself should stay
              mixed case so users can match against block explorers
              that round-trip it verbatim. */}
          <button
            data-testid="send-done-txid"
            onClick={copyTxid}
            data-no-uppercase
            title="Click to copy"
            style={{
              fontFamily: 'var(--smirk-font-family-mono)',
              fontSize: 11,
              wordBreak: 'break-all',
              padding: '8px 10px',
              background: 'var(--smirk-bg-sunken)',
              border: '1px solid var(--smirk-border)',
              borderRadius: 'var(--smirk-radius, 8px)',
              color: 'inherit',
              cursor: 'pointer',
              width: '100%',
              textAlign: 'center',
              lineHeight: 1.3,
            }}
          >
            {txid}
          </button>
          <div
            style={{
              display: 'flex',
              gap: 8,
              marginTop: 8,
              justifyContent: 'center',
              flexWrap: 'wrap',
            }}
          >
            <button
              onClick={copyTxid}
              style={{
                fontSize: 12,
                padding: '6px 12px',
                background: 'var(--smirk-bg-elevated)',
                border: '1px solid var(--smirk-border-strong, var(--smirk-border))',
                borderRadius: 'var(--smirk-radius, 8px)',
                color: 'inherit',
                cursor: 'pointer',
                fontFamily: 'inherit',
              }}
            >
              {copied ? '✓ Copied' : '⧉ Copy'}
            </button>
            {explorerUrl && (
              <a
                href={explorerUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  fontSize: 12,
                  padding: '6px 12px',
                  background: 'var(--smirk-accent)',
                  color: 'var(--smirk-accent-fg)',
                  borderRadius: 'var(--smirk-radius, 8px)',
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  fontFamily: 'inherit',
                  fontWeight: 600,
                }}
              >
                Open in Explorer ↗
              </a>
            )}
          </div>
        </div>
      )}
      <PrimaryButton testid={onCheckActivity ? "send-check-activity" : "send-done-close"} onClick={onCheckActivity ?? onClose}>
        {onCheckActivity ? 'Check payment status' : autoDismiss && secondsLeft > 0 ? `Done (${secondsLeft})` : 'Done'}
      </PrimaryButton>
      {!txid && isUtxo && onDismissReceipt && (
        <details style={{ marginTop: 16 }}>
          <summary>Dismiss receipt</summary>
          <p>The payment may still arrive. Check Activity before sending again.</p>
          <Button testid="send-dismiss-receipt" onClick={onDismissReceipt}>Dismiss receipt only</Button>
        </details>
      )}
      {autoDismiss && secondsLeft > 0 && (
        <button
          type="button"
          onClick={() => setAutoDismiss(false)}
          style={{
            display: 'block',
            margin: '8px auto 0',
            background: 'transparent',
            border: 'none',
            color: 'var(--smirk-fg-muted)',
            fontSize: 11,
            cursor: 'pointer',
            textDecoration: 'underline',
          }}
        >
          Stay on this screen
        </button>
      )}
    </div>
  );
}

/**
 * Public block-explorer URLs for verifying broadcast txs. Per-asset
 * mainnet only (testnet flows aren't in v0.3). When a chain isn't
 * listed, the Done step omits the link rather than guessing.
 */
function explorerTxUrl(assetId: string, txid: string): string | null {
  switch (assetId) {
    case 'btc':
      return `https://mempool.space/tx/${txid}`;
    case 'ltc':
      return `https://litecoinspace.org/tx/${txid}`;
    case 'xmr':
      return `https://xmrchain.net/tx/${txid}`;
    case 'wow':
      return `https://explore.wownero.com/tx/${txid}`;
    case 'grin':
      // `kernel_excess_hex` from WASM `finalize_send_slate`/`finalize_invoice`
      // is already in canonical Pedersen commitment form (08/09 prefix),
      // matching what grincoin.org indexes by and what's on-chain in
      // `kernel.excess`. No prefix swap needed.
      return `https://grincoin.org/kernel/${txid}`;
    default:
      return null;
  }
}

// ============================================================================
// Shared chrome
// ============================================================================

async function exit(wizard: ReturnType<typeof useWizard<SendFields>>, onExit: () => void) {
  await wizard.cancel();
  onExit();
}

function Header({
  step,
  totalSteps,
  onCancel,
  onBack,
}: {
  step: number;
  totalSteps: number;
  onCancel: () => void;
  onBack?: () => void;
}) {
  return (
    <header
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        fontSize: 12,
      }}
    >
      <button
        data-testid="send-wizard-header-back"
        onClick={onBack ?? onCancel}
        aria-label={onBack ? 'Back' : 'Cancel'}
        style={iconButtonStyle}
      >
        {onBack ? '‹ Back' : 'Cancel'}
      </button>
      <span style={{ opacity: 0.5 }}>
        Step {Math.min(step + 1, totalSteps)} / {totalSteps}
      </span>
      <span style={{ width: 60 }} />
    </header>
  );
}

function StepTitle({ children }: { children: preact.ComponentChildren }) {
  return (
    <h2 style={{ fontSize: 18, fontWeight: 700, margin: '4px 0 14px' }}>{children}</h2>
  );
}

function ReviewRow({
  label,
  value,
  mono,
  small,
}: {
  label: string;
  value: string;
  mono?: boolean;
  small?: boolean;
}) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        padding: small ? '6px 0' : '8px 0',
        borderBottom: '1px solid var(--smirk-border)',
      }}
    >
      <span style={{ fontSize: 11, opacity: 0.5, textTransform: 'uppercase' }}>{label}</span>
      <span style={mono ? { fontFamily: 'var(--smirk-font-family-mono)', fontSize: 12, wordBreak: 'break-all' } : undefined}>
        {value}
      </span>
    </div>
  );
}

function FieldError({ children }: { children: preact.ComponentChildren }) {
  return (
    <div style={{ color: 'var(--smirk-negative)', fontSize: 12, padding: '4px 0' }}>{children}</div>
  );
}

/** A fee-rate failure the user can act on: the cause, and a Retry. */
function FeeRetry({
  testid,
  onRetry,
  children,
}: {
  testid: string;
  onRetry: () => void;
  children: preact.ComponentChildren;
}) {
  return (
    <div
      data-testid={`${testid}-error`}
      role="alert"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        color: 'var(--smirk-negative)',
        fontSize: 12,
        padding: '4px 0',
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
      <button
        type="button"
        data-testid={`${testid}-retry`}
        onClick={onRetry}
        style={{
          ...maxButtonStyle,
          padding: '6px 12px',
          background: 'var(--smirk-bg-elevated)',
          color: 'var(--smirk-fg)',
        }}
      >
        Retry
      </button>
    </div>
  );
}

/** A tier rate the Send flow can floor and sign with. */
function usableRate(rate: number | null | undefined): rate is number {
  return typeof rate === 'number' && Number.isFinite(rate);
}

function PrimaryButton({
  children,
  onClick,
  disabled,
  testid,
}: {
  children: preact.ComponentChildren;
  onClick: () => void;
  disabled?: boolean;
  testid?: string;
}) {
  return (
    <div style={{ marginTop: 16 }}>
      <Button
        onClick={onClick}
        {...(disabled ? { disabled: true } : {})}
        {...(testid ? { testid } : {})}
      >
        {children}
      </Button>
    </div>
  );
}

function FullPageStatus({ children }: { children: preact.ComponentChildren }) {
  return (
    <div style={{ padding: '40px 16px', textAlign: 'center', opacity: 0.6 }}>{children}</div>
  );
}

// ============================================================================
// Inline styles
// ============================================================================

const iconButtonStyle = {
  background: 'transparent',
  border: 'none',
  color: 'inherit',
  cursor: 'pointer',
  minHeight: 44,
  minWidth: 44,
  fontSize: 14,
  padding: '4px 8px',
} as const;

const amountInputStyle = {
  flex: 1,
  fontSize: 18,
  fontWeight: 700,
  padding: '6px 10px',
  background: 'var(--smirk-bg-sunken)',
  border: '1px solid var(--smirk-border)',
  borderRadius: 'var(--smirk-radius, 8px)',
  color: 'inherit',
  fontFamily: 'inherit',
  outline: 'none',
  boxSizing: 'border-box' as const,
  minWidth: 0,
};

const maxButtonStyle = {
  padding: '0 14px',
  border: '1px solid var(--smirk-border)',
  borderRadius: 'var(--smirk-radius, 8px)',
  fontFamily: 'inherit',
  minHeight: 44,
  minWidth: 44,
  fontSize: 14,
  fontWeight: 600,
  letterSpacing: '0.05em',
  cursor: 'pointer',
  boxSizing: 'border-box' as const,
};

const customRateInputStyle = {
  width: 56,
  padding: '4px 6px',
  background: 'var(--smirk-bg-sunken)',
  border: '1px solid var(--smirk-border)',
  borderRadius: 'var(--smirk-radius-sm, 4px)',
  color: 'inherit',
  fontFamily: 'var(--smirk-font-family-mono)',
  fontSize: 11,
  textAlign: 'right' as const,
  outline: 'none',
  boxSizing: 'border-box' as const,
};

function RadioDot({ active }: { active: boolean }) {
  return (
    <span
      style={{
        width: 14,
        height: 14,
        borderRadius: 7,
        border: `2px solid var(--smirk-${active ? 'accent' : 'fg-muted'})`,
        background: active ? 'var(--smirk-accent)' : 'transparent',
        boxSizing: 'border-box',
        flexShrink: 0,
      }}
    />
  );
}

const textareaStyle = {
  width: '100%',
  fontSize: 13,
  fontFamily: 'var(--smirk-font-family-mono)',
  padding: '10px 12px',
  background: 'var(--smirk-bg-sunken)',
  border: '1px solid var(--smirk-border)',
  borderRadius: 'var(--smirk-radius, 8px)',
  color: 'inherit',
  outline: 'none',
  resize: 'vertical' as const,
  boxSizing: 'border-box' as const,
};

function rowButtonStyle(active: boolean) {
  return {
    display: 'flex',
    alignItems: 'center',
    width: '100%',
    padding: '10px 12px',
    background: active
      ? 'color-mix(in srgb, var(--smirk-accent) 15%, var(--smirk-bg-elevated))'
      : 'var(--smirk-bg-elevated)',
    border: '1px solid var(--smirk-border)',
    borderRadius: 'var(--smirk-radius, 8px)',
    color: 'inherit',
    cursor: 'pointer',
    fontFamily: 'inherit',
  } as const;
}

function tierRowStyle(active: boolean, disabled: boolean) {
  return {
    display: 'grid',
    gridTemplateColumns: '1fr auto auto',
    alignItems: 'center',
    gap: 10,
    width: '100%',
    padding: '4px 10px',
    background: active
      ? 'color-mix(in srgb, var(--smirk-accent) 15%, var(--smirk-bg-elevated))'
      : 'var(--smirk-bg-elevated)',
    border: '1px solid var(--smirk-border)',
    borderRadius: 'var(--smirk-radius, 8px)',
    color: 'inherit',
    cursor: disabled ? 'not-allowed' : 'pointer',
    fontFamily: 'inherit',
    opacity: disabled ? 0.45 : 1,
    textAlign: 'left' as const,
    minHeight: 30,
  } as const;
}
