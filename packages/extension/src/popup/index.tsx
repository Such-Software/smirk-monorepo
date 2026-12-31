/// <reference path="../../../core/src/internal/native-first-leader-platform.d.ts" />
import '../linked-sockets';
import {loadExistingOnboardingIdentity,reserveOnboardingHandle} from './onboarding-identity';
import { GrinSessionController } from './grin-session-controller';
import {PortableFollowerRecoveryEntry,PortableFollowerRecoveryLink,isPortableFollowerRecoveryRoute} from './portable-follower-recovery-entry';
import { WalletGateLayout } from './wallet-gate-layout';
import { retainReviewedRestoreChoices, restoreReviewNotice } from './restore-review';
/**
 * Smirk popup: the action-popup wallet UI entry point.
 *
 * The single largest file in the repo. It's structured top-down,
 * roughly: imports → module-level singletons → `App` component →
 * routed sub-screens (Home, Send, Receive, Tip, Asset Detail, Inbox,
 * Settings) → onboarding / lock-screen renderers. Splitting it into
 * per-screen files is a pending refactor.
 *
 * **Where to look:**
 *
 * | Concern                                | Search for                       |
 * |----------------------------------------|----------------------------------|
 * | Asset icon registry                    | `ICON_BY_KEY`                    |
 * | Wallet keystore + storage              | `walletKeystore`                 |
 * | Session cache (auto-lock, bootstrap)   | `clearSessionCache`              |
 * | App component + routing                | `function App()`                 |
 * | Onboarding flow                        | `walletState.kind === 'empty'`   |
 * | Lock screen                            | `walletState.kind === 'locked'`  |
 * | Home tab + per-asset rows              | `<HomeTab`                       |
 * | Send / Receive routes                  | `home/send`, `home/receive`      |
 * | Tip creation                           | `home/tip`                       |
 * | Inbox (claimable tips)                 | `tab === 'inbox'`                |
 * | Swap tab                               | `tab === 'swap'`                 |
 * | Settings tab                           | `tab === 'settings'`             |
 * | Dapp approval (separate window mode)   | `runMode === 'approval'`         |
 */

import { grinKeySource, grinSlatepackSecret } from './session-signing';
import { render } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  LEGACY_WALLET_KEY,
  SESSION_CACHE_KEY,
  canonicalJson,
  api,
  fetchAllBalances,
  mergeAssetBalanceKeepLastKnown,
  mergeBalancesKeepLastKnown,
  visibleAssetIds,
  withAssetVisibility,
  fetchPrices,
  generateMnemonicPhrase,
  isValidMnemonic,
  pendingOutgoingTotalWithFee,
  inFlightInputsTotal,
  expectedLockedChange,
  recentlySpentInputs,
  reconcileAfterBalanceRefresh,
  utxoAvailableDeduction,
  chainProviders,
  type UtxoAddressRef,
  fallbackFeeTiers,
  deriveNostrIdentity,
  buildSlatepackChannels,
  readAllInboundDetailed,
  isGoblinPayUri,
  parseGoblinPayUri,
  encodeNpub,
  shortNpub,
  type InboundSlatepack,
  detectLegacyWallet,
  migrateLegacyWallet,
  type Balances,
  type BootstrapAuthResult,
  type Prices,
  nostrKeySource,
  requireNostrKeySource,
  type UnlockedWallet,
  type WalletState,
  clampAutoLockMinutes,
  writeBackendConfig,
  readBackendConfig,
  loadAndApplyBackend,
  applyBackendConfig,
  planRegistration,
  computeSeedFingerprint,
  deriveAllKeys,
  buildKeysList,
  preflightImport,
  assertRestoreAssetReady,
  revokeRestoreContext,
  type ImportIntent,
  planImportRestore,
  admitImportRestore,
  admitCreatedWalletScans,
  type OnboardingIntent,
  type RestoreContext,
  // Capabilities: memoized session cache + opt-in feature gates. Everything is
  // opt-in: a minimal backend may advertise no prices/tips/grin/feed, so we
  // gate reads + hide surfaces instead of firing calls that 404.
  loadCapabilities,
  initSmirkMessaging,
  invalidateCapabilities,
  capAllowsPrices,
  capHasTips,
  capAllowsGrin,
  createNostrChannelIO,
  deliverNpubTip,
  readNpubTips,
  verifyNpubTipKey,
  legacyCheckRecordKey,
  legacyFindingNeedsAttention,
  type BackendCapabilities,
  nativePairCompletionBudgetSeconds,
} from '@smirk/core';
import { PAYMENT_PENDING_SENTINEL } from '../background/jobs/types';
import { setPendingRegistrationInvoice } from './pending-registration-invoice';
import { EthereumRow } from './routes/ethereum-row';
import { EthereumAccount } from './routes/ethereum-account';
import { available, balanceState, balanceStateLabel, displayUnit, equivalent, homeTotal, homeTotalLabel, units } from './equivalents';
import { parseAmount, bytesToHex, hexToBytes } from './format';
import { verifyKeyImage } from './key-image';
import {
  validateSendRecipient,
  recipientNpubToHex,
  isNip05Name,
  resolveAddressForAsset,
  primaryAddressForAsset,
} from './address';
import {
  issueNewReceiveAddress,
  privacyReceiveEnabled,
} from './receive-subaddress-index';
import { encodeNostrRelayRef } from './relay-ref';
import { respondToInboxItem } from './inbox-actions';
import {
  getActiveNostrIdentity,
  getActiveNostrIdentityFromWallet,
} from './nostr-vault';
import { HeaderIdentitySwitcher } from './identity-switcher';
import { nip05Resolver, instanceHomeDomain } from './nip05';
import { setSwapFocusPolicy } from './swap-focus-policy';
import { eigenCheckpointReader } from './eigenswap-checkpoint';
import { resumeSavedOrders } from './eigenswap-journey';
import { EigenRegtestPanel } from './eigenswap-regtest-panel';
import { storage, store, router, walletKeystore, sessionStorage, uiDrafts, IS_DESKTOP } from './singletons';
import { getDesktopTransportStartup, getPrivateTransportController } from './private-transport-controller';
import { OnboardingConnection } from './routes/onboarding-connection';
import { LinkedWebsiteLogin } from './routes/linked-website-login';
import { DesktopLinkGate, StartDesktopLink } from './routes/desktop-link';
import { DesktopLinkSetupError, withLocalWalletMode } from './desktop-link';
import { writePendingImport, readPendingImport, markPendingImportAdmitted, clearPendingImport, replacePendingImportAfterReview, replacePendingCreateWithImportAfterReview, type PendingImport } from './pending-import';
import { clearCreatedGrinOrigin, readCreatedGrinOrigin, retainCreatedGrinOrigin } from './created-grin-origin';
import { writePendingCreate, readPendingCreate, clearPendingCreate, retainPendingCreateOrigin, type PendingCreate } from './pending-create';
import { readSessionOnboarding, SessionOnboardingError, type SessionOnboarding } from './session-onboarding';
import { settlePopupForLaunch, markResultShown } from './launch-restore';
import { readBalanceSnapshot, writeBalanceSnapshot, clearBalanceSnapshot } from './balance-snapshot';
import { bootBackendSelection, DEFAULT_BACKEND } from '../backend-boot';
import { COMMUNITY_SERVERS } from './server-directory';
import {
  currentOnboardingBackend,
  resolveOnboardingBackend,
  onboardingSelectionFailure,
  selectOnboardingBackend,
  readOnboardingCapabilities,
  usableOnboardingPolicy,
  onboardingRestorePolicy,
  onboardingImportPolicy,
  createOnboardingWorkGuard,
  assertOnboardingWorkScope,
  retainOnboardingInvoice,
} from './onboarding-backend';
import {
  AppShell,
  Button,
  ClaimableTipsBanner,
  ReadyToShareTipsBanner,
  GrinPasteIncomingWizard,
  GrinPayInvoiceWizard,
  GrinRequestWizard,
  HomeTab,
  LockScreen,
  MigrationWizard,
  OnboardingWizard,
  ReceiveScreen,
  SendWizard,
  sendSubmissionUnverified,
  StateProvider,
  THORCHAIN_WIZARD_ID,
  NONLOGS_WIZARD_ID,
  type SwapInFlight,
  TipMaker,
  formatAmountWithTicker,
  applyTheme,
  defaultTheme,
  getTheme,
  useRoute,
  useSessionState,
  type ExistingIdentity,
  type InboxItem,
  type InboxTipItem,
  type OnboardingRegistration,
  type BackendCurrent,
  ImportRestore,
  type ImportRestorePolicy,
  copyText,
} from '@smirk/ui';
import { listAssets } from '@smirk/assets';
import { SocialPayProvider, useSocialPay } from './social-pay';
import { confirmTipRecipient, resolveTipRecipient, shortNpubFromHex } from './tip-recipient';
import { receiveAllocationPolicy } from './receive-coordination';
import { hasReceiveHistory, receiveDisplay, ReceiveHistory } from './receive-history';
import { issueUtxoReceiveAddress, readUtxoScan, utxoReceiveLimit } from './receive-utxo';
import { readPendingUtxoHistory } from './pending-utxo-history';
import { send } from './send-handler';
import { DeskPublisher, WalletReview } from './wallet-review';
import { WowPaymentRecoveryPanel } from './wow-payment-recovery-panel';
import { authorizeOperation, assertOperationSession } from './operation-auth';
import { confirmAction, confirmPersonTip, showMessage, useActionDialogScope } from './action-dialog';
import { bootstrapAuthInExtension } from './jobs/bootstrap-in-extension';
import { canHostOnboarding, onboardingUrl, openOnboardingTab } from './onboarding-surface';
import { isActionPopup } from './surface';
import { openOrCreateOnboardingWallet } from './onboarding-keystore';
import {
  inspectSlatepack,
  prepareGrinInvoiceWizard,
  grinRecoveryTarget,
  canonicalGrinSlatepackAddress,
  validateGrinRecipientAddress,
  calcGrinFee,
  resolveGrinSpendable,
  grinRewindHashFromMnemonic,
  grinOverlay,
  setGrinOverlayScope,
  clearGrinOverlay,
} from './grin-flows';
import { dispatchSocialTip } from './tip-handler';
import {
  claimSocialTip,
  claimPublicTip,
  parseShareUrl,
} from './tip-claim-handler';
import {
  writeDappPublicCache,
  clearDappPublicCache,
} from '../background/dapp/provider';
import { setInjectDisabled } from '../background/dapp/inject-policy';
import {
  monero as wasmMonero,
} from '@smirk/wasm';
// --- extracted popup modules (see routes/ + shared modules) ---
import type { WalletSession } from './types';
import { resolveIcon } from './icons';
import { isTipStale } from './tip-inbox';
import { startBackgroundPoll } from './background-poll';
import { tipSweepReports } from './tip-sweep-reports';
import { clearWalletGrants } from '../background/dapp/permissions';
import { dappPublicCacheFor } from './dapp-public-cache';
import {
  tryRestoreSessionCache,
  writeSessionCache,
  clearSessionCache,
  writeSessionHandoff,
  extendSessionCacheExpiry,
} from './session-cache';
import { maybeAutoLegacyCheck, readLegacyCheck } from './legacy-funds';
import { convergeLegacySweepOnce, startLegacyWorkAfterSignIn } from './legacy-after-sign-in';
import { legacyReminderKey, legacyReminderCount, readLegacyReminders } from './legacy-funds-reminders';
import { LegacyFundsBanner } from './routes/legacy-funds';
import { watchDesktopAutoLock, desktopAppFocused } from './desktop-auto-lock';
import { lockWalletContexts, subscribeWalletLock } from './session-lock';
import { readBootstrapCache, writeBootstrapCache, clearBootstrapCache } from './bootstrap-cache';
import {
  advanceBackendGeneration,
  backendScope,
  type BackendScope,
  followBackendSelection,
  onBackendMovedElsewhere,
} from './backend-generation';
import { adoptBackendCapabilities } from './backend-capabilities';
import { browserController } from './browser-controller';
import { probeBackend, BackendRoute } from './routes/backend';
import { ConnectionsRoute } from './routes/connections';
import { getBrowserStatusController } from './browser-status-settings';
import { FeedRoute } from './routes/feed';
import { SettingsRouter } from './routes/settings';
import { ensureWasmInit } from './wasm-init';
import { setGrinJournalScope, clearGrinJournal } from './grin-tx-journal';
import { setSendJournalScope, clearSendJournal, recordSend, journalKeyFor } from './send-journal';
import { checkMemoDeposit } from './thorchain';
import { assetSendId, otherUnverifiedPayment, openAssetPayment, openPayLinkInSend, openSendOnDraft } from './send-handoff';
import { clearPendingPremium } from './premium-pending';
import { ApprovalApp } from './routes/approval';
import { AssetDetailRoute } from './routes/asset-detail';
import { SwapRouter } from './routes/swap';
import { FIRST_ORIGINAL_LEADER_SURFACE } from '@smirk/internal/native-first-leader-platform';
import { NativeSwapSession, type NativeSwapSessionView } from './native-swap-session';
import { readNativeSwapSourcePolicy,readNativeSwapRecoverySourcePolicy } from './native-swap-policy';
import { nativeDraftPair, nativeSwapDraft, nativeSwapIntent, nativeSwapProposal, nativeSwapRecoveryProposal, nativeReverseMakerProposal, readNativeSwapIntent, writeNativeSwapIntent, readNativeSwapHandoff } from './native-swap-intent';
import {readNativeReverseSourcePolicy} from './native-reverse-source';
import { clearRecoveredReminder, dismissLegacySwapReminder, LEGACY_SWAP_RESUME_KEY, readLegacySwapReminder, type LegacySwapReminder, readSwapReminder, updateSwapReminder, type SwapReminder } from './swap-resume-marker';
import { SwapDeadline } from './swap-deadline';
import { nativeSwapActivity, type NativeActivity } from './native-swap-activity';
import { notifyActiveSwapWindows, activeSwapRoute, focusSwapOwner, findActiveSwapWindow, registerActiveSwapWindow, watchActiveSwapWindow } from './native-swap-window';
import { registerLinkedSwapNavigation } from './linked-swap-navigation';
import { readNativeSwapEntry } from './native-swap-entry';
import { initialNativeDraftState, resetNativeDraftState, reconcileNativeDraftState, patchNativeDraftState, replaceNativeDraftState, applyNativeDraftSuggestions, sameNativeDraftScope, sameNativeContextOwner, nativeDraftSnapshotCurrent, type NativeSwapDraftScope, type NativeSwapDraftPatch, type NativeSwapDraftState, type NativeSwapContextOwner } from './native-swap-draft-state';
import { nativeSwapBackendRelays, nativeSwapLtcFeeSuggestion } from './native-swap-defaults';
import { InboxSession, checkedTips, TIP_CHECK_FAILED } from './inbox-session';
import { InboxRouter, InboxPasteRouter, PasteTipLinkScreen } from './routes/inbox';
import { linkPrimaryNostrIdentity } from './nostr-link';
import { RefreshIconButton, ScanProgressBanner } from './routes/misc';
import { scanEntryForDisplay } from './routes/scan-progress-observation';
import { BootstrappingPlaceholder, BootstrapErrorScreen } from './routes/bootstrap-screens';
import { BrowseTab } from './routes/browse';


/** Wizard slots that hold a Grin slate ceremony in flight. Each one
 *  persists across popup-close; left untouched forever they'd leak
 *  state for slates the backend already dropped. */

/** Retained exchanges require an explicit phase-checked action, never an age sweep. */
async function sweepStaleGrinWizards(): Promise<void> {
  // Expiration does not authorize deleting retained signing state or exchanges.
}

/**
 * Pull incoming social tips for the current user. Bucketed and
 * passed straight to InboxTab as `tips`.
 *
 * Backend `getReceivedTips` returns the full history (any status);
 * we filter to ones that are still actionable for the recipient:
 * status='pending' (funding-waiting OR ready-to-claim, distinguished
 * inside the component by `fundingConfirmations >= confirmationsRequired`).
 *
 * Anything in 'claimed' / 'cancelled' / 'clawed_back' is already
 * settled and doesn't belong in the Inbox.
 */
async function fetchTipInbox(wallet: UnlockedWallet, owner: InboxSession, userId: string): Promise<{
  tips: InboxTipItem[];
  error: string | null;
}> {
  const [legacy, person, reports] = await Promise.all([

    fetchLegacyTipInbox().catch(() => ({ tips: [], error: TIP_CHECK_FAILED })),
    fetchPersonTipInbox(wallet, owner).catch(() => ({ tips: [], error: TIP_CHECK_FAILED })),
    tipSweepReports(wallet, userId).reconcile(),
  ]);
  const received = person.tips;
  const seen = new Set(received.map((t) => t.tipId));
  const tips = [...received, ...legacy.tips.filter((t) => !seen.has(t.tipId))].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
  // A legacy-list failure must not hide gift-wrapped tips, and vice versa.
  return {
    tips: tips.filter(tip => !reports.seen.has(tip.tipId)),
    error: legacy.error || person.error || reports.failed ? TIP_CHECK_FAILED : null,
  };
}

/** Tip statuses a recipient can still act on. */
const ACTIONABLE_TIP_STATUSES = new Set(['pending', 'pending_confirmation', 'claiming']);
/** Bound the per-poll backend lookups; older gift wraps are almost always settled. */
const MAX_PERSON_TIPS = 50;

/**
 * Tips delivered to our npub in gift wraps. Gift-wrap content is attacker-
 * controlled, so every row is rebuilt from the backend's public record of the
 * tip, and a candidate is kept only when its claim key opens that record's
 * sealed key (`verifyNpubTipKey`). A forged wrap, a made-up amount, or a tip
 * the backend does not know never reaches the Inbox.
 */
async function fetchPersonTipInbox(wallet: UnlockedWallet, owner: InboxSession) {
  const resolved = await getActiveNostrIdentityFromWallet(wallet);
  owner.current();
  if (!resolved.identity) return { tips: [], error: TIP_CHECK_FAILED };
  const { received } = await readNpubTips(createNostrChannelIO(resolved.identity));
  owner.current();
  const byTip = new Map<string, typeof received>();
  for (const t of received) {
    if (!byTip.has(t.tipId) && byTip.size >= MAX_PERSON_TIPS) continue;
    byTip.set(t.tipId, [...(byTip.get(t.tipId) ?? []), t]);
  }
  return checkedTips(
    [...byTip.entries()].map(async ([tipId, candidates]): Promise<InboxTipItem | null> => {
      const info = await api.getPublicSocialTip(tipId);
      const t = info.data;
      owner.current();
      if (info.status === 404 || info.status === 400) return null;
      if (info.error || !t) throw Error(TIP_CHECK_FAILED);
      if (!ACTIONABLE_TIP_STATUSES.has(t.status)) return null;
      const genuine = candidates.find((c) => verifyNpubTipKey(t.encrypted_key, c.claimKey));
      if (!genuine) return null;
      return {
        tipId,
        assetId: t.asset as InboxTipItem['assetId'],
        amountAtomic: BigInt(t.amount),
        senderDisplay: shortNpubFromHex(genuine.counterpartyHex),
        fundingConfirmations: t.funding_confirmations ?? 0,
        confirmationsRequired: t.confirmations_required ?? 1,
        createdAt: t.created_at,
        claimKey: genuine.claimKey,
        ...(genuine.memo ? { memo: genuine.memo } : {}),
        ...(genuine.expiresAt ? { expiresAt: new Date(genuine.expiresAt * 1000).toISOString() } : {}),
      };
    }),
  );
}

/** Received tips from the backend list: the retired v0.2.4 targeted tips. */
async function fetchLegacyTipInbox(): Promise<{
  tips: InboxTipItem[];
  error: string | null;
}> {
  // `getReceivedSocialTips` is the social-tip flow (named recipient
  // tips with two-phase create); `getReceivedTips` on the same client
  // is the legacy LINK-tip flow and is shaped completely differently.
  // See api/index.ts for the disambiguation.
  const r = await api.getReceivedSocialTips();
  if (r.error || !r.data) {
    return { tips: [], error: r.error ?? 'Failed to load received tips' };
  }
  const tips: InboxTipItem[] = r.data.tips
    // `claiming` status = the user already hit Claim once but the
    // sweep failed client-side (LWS 500, wallet locked, etc.). The
    // backend's `claim_social_tip` is idempotent for the same user,
    // so re-rendering the row + letting them tap Claim again is the
    // recovery path. Without this filter widening, stuck-claiming
    // tips disappear from the Inbox forever and the on-chain funds
    // become invisible to the recipient.
    .filter(
      (t) =>
        t.status === 'pending' ||
        t.status === 'pending_confirmation' ||
        t.status === 'claiming',
    )
    // Finding 12 in the v0.3.0 pre-ship audit: hide stale public
    // tips in `claiming` state. Public-tip `encrypted_key` is
    // sealed with the URL fragment, not the recipient's BTC
    // pubkey, so the Inbox `Claim` path (which uses recipient-key
    // ECIES) can't decrypt it; every retry surfaces "Decryption
    // failed: bad point: got length 33". Active claims (≤ 2 min
    // old by `claimed_at`, which `mark_tip_claiming` stamps on
    // every attempt including retries) stay visible so the user
    // sees "Claiming…" during the legitimate 5–10s WASM sweep
    // window for XMR/WOW; anything older is orphaned by a failed
    // dapp-claim attempt and the only recovery is re-pasting the
    // URL via `+ Paste tip link`. Targeted tips
    // (`is_public === false`) ignore this filter because their
    // `encrypted_key` IS sealed with the recipient's BTC pubkey;
    // the Inbox path handles them natively.
    .filter((t) => {
      if (!t.is_public) return true;
      if (t.status !== 'claiming') return true;
      const claimedAt = t.claimed_at ? Date.parse(t.claimed_at) : NaN;
      if (!Number.isFinite(claimedAt)) return false;
      const STALE_CLAIMING_MS = 2 * 60_000;
      return Date.now() - claimedAt < STALE_CLAIMING_MS;
    })
    // Stale-tip filter: hide pending tips that are still at zero
    // confirmations more than 24h after creation. Every supported
    // chain produces a first confirmation well inside an hour under
    // normal mempool conditions (BTC ~10m, LTC ~2.5m, XMR/WOW ~2m,
    // Grin ~1m), so a 24h zero-conf row is the sender's funding tx
    // having died in the mempool; the tip will never be claimable.
    // We hide rather than rendering "0/X stale" rows to keep the
    // Inbox actionable.
    //
    // TODO(backend): add a server-side autocancel job that moves
    // these from `pending` to a terminal `expired` status after
    // ~48h with no funding progress, so the server-of-truth matches
    // the client view. Until then, the row still exists in the
    // database, hidden but not deleted.
    .filter((t) => !isTipStale(t.funding_confirmations ?? 0, t.created_at))
    .map((t) => {
      // Render sender attribution only when the sender (a) opted in
      // (sender_anonymous=false) AND (b) actually has a Smirk @handle
      // reserved. Either condition false ⇒ "from anonymous". Matches
      // the per-asset history copy in `loadAssetTipRows` so the two
      // surfaces never disagree.
      const senderDisplay: string | null =
        !t.sender_anonymous && t.sender_username
          ? `@${t.sender_username}`
          : null;
      return {
        tipId: t.id,
        assetId: t.asset as InboxTipItem['assetId'],
        amountAtomic: BigInt(t.amount),
        senderDisplay,
        fundingConfirmations: t.funding_confirmations ?? 0,
        confirmationsRequired: t.confirmations_required ?? 1,
        createdAt: t.created_at,
      };
    });
  return { tips, error: null };
}


/** Map a transport-normalized inbound slatepack to the shell's InboxItem
 *  (seconds → ISO; stage → the shell's two-bucket kind). */
function inboundToInboxItem(s: InboundSlatepack): InboxItem {
  const iso = (sec?: number) => (sec ? new Date(sec * 1000).toISOString() : '');
  return {
    kind: s.stage === 'to-sign' ? 'pending_to_sign' : 'pending_to_finalize',
    // Backend items carry the bare slate_id; Nostr items pack slate_id +
    // counterparty pubkey so respond/cancel can gift-wrap back to the sender.
    relayId: s.channel === 'nostr' ? encodeNostrRelayRef(s.slateId, s.counterpartyRef) : s.id,
    slateId: s.slateId,
    // Display: a Nostr counterparty is a pubkey; show a short npub, not raw hex.
    // (Routing to them lives in relayId, so this field is display-only.)
    counterpartyUserId:
      s.channel === 'nostr'
        ? shortNpub(encodeNpub(hexToBytes(s.counterpartyRef)))
        : s.counterpartyRef,
    amountAtomic: BigInt(s.amountNanogrin),
    slatepack: s.slatepack,
    createdAt: iso(s.createdAt),
    expiresAt: iso(s.expiresAt),
  };
}

/**
 * Load the Grin inbox. With the unlocked `identity`, merge BOTH transports (the
 * backend relay + the Nostr gift-wrap inbox) via {@link readAllInbound} so a
 * payment sent over Nostr, including from a Goblin wallet, shows up here.
 * Without it (locked / no seed), fall back to the backend-only path so the inbox
 * still works pre-identity.
 */
async function fetchGrinInbox(
  userId: string,
  wallet: UnlockedWallet,
  owner: InboxSession,
): Promise<{ items: InboxItem[]; loading: boolean; error: string | null }> {
  if (wallet) {
    try {
      // The ACTIVE identity drives the inbox: a burner/imported identity sees
      // gift-wraps addressed to IT, not always account 0. Works on a warm resume
      // (no mnemonic) for the default identity via the cached account-0 key.
      const resolved = await getActiveNostrIdentityFromWallet(wallet);
      owner.current();
      if (resolved.identity) {
        const channels = buildSlatepackChannels({ grin: api, userId, identity: resolved.identity });
        const identity = resolved.identity.pubkeyHex;
        let controller: Promise<GrinSessionController> | undefined;
        const started = new Map<string, number>();
        const { items: inbound, failures } = await readAllInboundDetailed(channels, async slateId => {
          owner.current();
          controller ??= GrinSessionController.open({ keystore: walletKeystore, wallet });
          const peer = await (await controller).expectedNostrPeer(slateId, identity);
          if (peer) {
            const amount = await (await controller).initiatedAmount(slateId);
            if (amount) started.set(slateId, amount);
          }
          return peer;
        }).finally(async () => { await controller?.then(c => c.close(), () => undefined); });
        owner.current();
        // A reply over Nostr names no amount: show the one this wallet saved when it started the payment.
        for (const item of inbound)
          if (item.stage === 'to-finalize' && !item.amountNanogrin) item.amountNanogrin = started.get(item.slateId) ?? 0;
        // An unreadable transport is an error, not an empty inbox: the Inbox shows this
        // only when there is nothing to list, so partial results are never hidden.
        const error = failures.length
          ? `Could not read the ${failures.map((f) => (f.channel === 'nostr' ? 'Nostr relay' : 'Smirk relay')).join(' or the ')}. Pull to retry.`
          : null;
        return { items: inbound.map(inboundToInboxItem), loading: false, error };
      }
    } catch (e) {
      // Fall through to the backend-only path on any channel-construction error.
      void e;
    }
  }
  owner.current();
  const r = await api.getGrinPendingSlatepacks(userId);
  if (r.error || !r.data) {
    return { items: [], loading: false, error: r.error ?? 'Failed to load inbox' };
  }
  const items: InboxItem[] = [
    ...r.data.pending_to_sign.map((e) => ({
      kind: 'pending_to_sign' as const,
      relayId: e.id,
      slateId: e.slate_id,
      counterpartyUserId: e.sender_user_id,
      amountAtomic: BigInt(e.amount),
      slatepack: e.slatepack,
      createdAt: e.created_at,
      expiresAt: e.expires_at,
    })),
    ...r.data.pending_to_finalize.map((e) => ({
      kind: 'pending_to_finalize' as const,
      relayId: e.id,
      slateId: e.slate_id,
      counterpartyUserId: e.sender_user_id,
      amountAtomic: BigInt(e.amount),
      slatepack: e.slatepack,
      createdAt: e.created_at,
      expiresAt: e.expires_at,
    })),
  ];
  return { items, loading: false, error: null };
}

// The client Grin input-hold and index overlay is the shared `grinOverlay` singleton exported from ./grin-flows, so
// this popup, the tip/claim handler, and the inbox actions all mutate ONE
// instance over the single chrome.storage slot. Imported above.

/**
 * Compute the wallet's Grin `rewind_hash` (view-only scan credential) for
 * fetchAllBalances. Requires wasm + mnemonic; returns undefined when either is
 * unavailable (locked wallet), in which case the Grin balance is returned zeroed
 * with no round-trip rather than throwing.
 */
async function computeGrinRewindHash(wallet: UnlockedWallet): Promise<string | undefined> {
  if (!wallet.mnemonic && !wallet.sessionSecrets?.grin) return undefined;
  try {
    await ensureWasmInit();
    return grinRewindHashFromMnemonic(grinKeySource(wallet));
  } catch {
    return undefined;
  }
}

/** Reuse each asset's discovery result for balances and pending transaction reconciliation. */
function utxoScanForRefresh(wallet: UnlockedWallet) {
  const scans = new Map<'btc' | 'ltc', Promise<UtxoAddressRef[] | undefined>>();
  return (asset: 'btc' | 'ltc') => {
    const scan = scans.get(asset) ?? readUtxoScan(wallet, asset).then((result) => result?.refs);
    scans.set(asset, scan);
    return scan;
  };
}

/**
 * The desktop app runs this same popup bundle behind a chrome shim, where the
 * window controls make no sense: it IS the window, and it has no tabs. Gate the
 * props on this rather than the handlers, so the buttons are absent instead of
 * present and inert.
 */
// The toolbar popup always gets the compact layout, decided from context, not
// measured (see ./surface). Tabs, the pop-out window and desktop measure.
const ACTION_POPUP = !IS_DESKTOP && isActionPopup();
// The pop-out swap window and desktop keep live swaps running across blur (swap-focus-policy.ts).
if (!ACTION_POPUP) setSwapFocusPolicy('persist');
// Pins the popup's size in styles.css before the first paint, so no viewport
// media query can widen it.
if (ACTION_POPUP) document.documentElement.setAttribute('data-surface', 'popup');

function openPopOut(unlocked?: UnlockedWallet) {
  // Desktop already IS the popped-out window. The chrome-shim stubs
  // `windows.create` to a no-op there, so running the rest of this would
  // close the only window the user has and take the wallet with it. The
  // control is normally hidden by the >=481px media query in styles.css,
  // but the Tauri window can be dragged down to its 380px minWidth, which
  // brings it back on screen.
  if (IS_DESKTOP) return;

  const popoutUrl = chrome.runtime.getURL('popup.html');
  // Transfer complete scoped signing material through the bounded handoff.
  void (async () => {
    if (unlocked) await writeSessionHandoff(unlocked);
    await chrome.windows.create({
      url: popoutUrl,
      type: 'popup',
      width: 480,
      height: 720,
    });
    window.close();
  })();
}

/**
 * Open the wallet as a normal browser tab.
 *
 * A tab is the surface that survives clicking elsewhere, which is the thing the
 * popup fundamentally cannot do, and unlike the pop-out window it gets the
 * browser's own tab handling: pinning, reopening on relaunch, sitting in a
 * window the user already arranged.
 *
 * Complete session signing material transfers through a short-lived handoff;
 * incomplete legacy handoffs require one password unlock.
 */
function openInTab(unlocked?: UnlockedWallet) {
  if (IS_DESKTOP) return;

  void (async () => {
    if (unlocked) await writeSessionHandoff(unlocked);
    await chrome.tabs.create({ url: onboardingUrl(), active: true });
    window.close();
  })();
}



/** How long balances may stay stale before we warn the user in-app. */
const BALANCE_STALE_WARN_MS = 15 * 60 * 1000;
// chrome.storage.local flag: the user declined linking their Nostr identity to
// their handle, so don't re-prompt on every unlock (Settings still offers Link).
const NOSTR_LINK_DECLINED_KEY = 'smirk:nostrLinkDeclined';

/** Steady-state background balance refresh cadence while the popup is open AND
 *  visible. Keeps the number live without hammering (XMR/WOW chains advance
 *  ~every 2 min); also gives the freshness cue real successes/failures to track.
 *  Suppressed while a chain is mid-scan (the 8s scan poll covers that window). */
const BACKGROUND_REFRESH_MS = 25_000;

/** Debounce for the focus/visibility refresh: skip it if we already refreshed
 *  within this window, so a rapid close/reopen (or an OS focus flurry) doesn't
 *  stack redundant fetches on top of the periodic loop. */
const FOCUS_REFRESH_MIN_GAP_MS = 5_000;

/** Compute the next `balancesStaleSince` given the merged balances + the prior
 *  value: start the clock when any asset is stale, clear it when none are. */
function nextStaleSince(balances: Balances | null, prior: number | null): number | null {
  const anyStale = !!balances && Object.values(balances).some((b) => b?.stale);
  if (!anyStale) return null;
  return prior ?? Date.now();
}

/** True when a refresh got NO fresh data: every asset we actually attempted came
 *  back with an `error` (i.e. the backend/chains were unreachable). Drives the
 *  freshness cue's "updates are failing" signal: a whole-cloth failure, not a
 *  single flaky chain (one erroring asset among successes returns false, so a
 *  transient blip never trips the escalating warning). Assets skipped for
 *  visibility/derivation return zeroed with no error and are ignored here. */
function allAttemptedBalancesFailed(
  balances: Balances,
  visibleIds: ReadonlyArray<string>,
): boolean {
  const attempted = visibleIds
    .map((id) => balances[id as keyof Balances])
    .filter((b): b is Balances[keyof Balances] => !!b);
  if (attempted.length === 0) return false;
  return attempted.every((b) => !!b.error && !b.scanProgress?.grin);
}



// The balance snapshot cache lives in `./balance-snapshot.ts`. BigInt fields
// are stringified at the storage boundary because some builds (Brave) silently
// stringify BigInt in chrome.storage.session: a revived string mixed with a
// freshly-fetched BigInt throws "Cannot mix BigInt and other types" deep in the
// fiat-aggregation and comparison paths (`b.pending > 0n`).

function walletStartupFailure(error: unknown): string {
  try {
    const message = error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'message')?.value : undefined;
    if (message === 'Native wallet storage is unavailable. No replacement store was opened.') {
      return 'Native wallet storage is unavailable.';
    }
    const match = typeof message === 'string' ? /^Wallet storage refused: ([a-z0-9-]+)\.$/.exec(message) : null;
    const known = ['wallet-store-bundled-main-required', 'wallet-store-caller-url', 'wallet-store-profile-changed',
      'wallet-store-owner-refused', 'wallet-store-external-change', 'wallet-store-resolver',
      'wallet-store-existing-json-invalid', 'wallet-store-existing-map-required', 'wallet-store-file-custody',
      'wallet-store-ipc-acl-denied', 'wallet-store-ipc-command-not-found'];
    if (match && known.includes(match[1]!)) return `Wallet storage refused (${match[1]}).`;
  } catch { /* Unreadable failures stay unknown. */ }
  return 'Wallet startup could not finish.';
}

function App() {
  const [walletState, setWalletState] = useState<WalletState | null>(null);
  const [walletStartupError, setWalletStartupError] = useState<string | null>(null);
  // True when a legacy v0.2 walletState exists but no v0.3 keystore yet; the
  // MigrationWizard shows instead of onboarding. Resolved in refresh().
  const [needsMigration, setNeedsMigration] = useState(false);
  const [session, setSession] = useState<WalletSession | null>(null);
  // Live ref to walletState so async closures (notably the BrowseTab
  // dapp-approval handler) can read the latest unlock status at the
  // moment they need it, without re-creating the effect on every
  // walletState change.
  const walletStateRef = useRef<WalletState | null>(walletState);
  walletStateRef.current = walletState;
  // Backend-derived identity that survives an import: Smirk handle
  // and/or linked third-party socials (Telegram, Discord, future
  // platforms). Set inside the onboarding `onComplete` callback after
  // bootstrap so the setup wizard can swap the reserve-handle prompt
  // for a "Welcome back" summary. `null` means "no identity to surface
  // yet" (the default on a fresh-create flow).
  const [existingIdentity, setExistingIdentity] = useState<ExistingIdentity | null>(null);
  // The active backend's registration policy, fetched from /capabilities for the
  // onboarding gate router (free / invite / payment / choose / sequential). Null
  // until fetched or when not onboarding; the wizard treats absent as `free`.
  const [regPlan, setRegPlan] = useState<OnboardingRegistration | null>(null);
  const [regStatus, setRegStatus] = useState<'checking' | 'failed' | 'ready'>('checking');
  // True once the user has pressed Create or Import. Gates the /capabilities
  // read so a cold launch touches no network. See `onBegin` on OnboardingWizard.
  const [onboardingBegun, setOnboardingBegun] = useState(false);
  const [onboardingConnectionReady, setOnboardingConnectionReady] = useState(!IS_DESKTOP);
  const restoreContextRef = useRef<RestoreContext | null>(null);
  const pendingRestoreContextRef = useRef<RestoreContext | null>(null);
  const sessionStartEpoch = useRef(0);
  const clearRestoreContext = () => {
    if (restoreContextRef.current) revokeRestoreContext(restoreContextRef.current);
    if (pendingRestoreContextRef.current) revokeRestoreContext(pendingRestoreContextRef.current);
    restoreContextRef.current = null;
    pendingRestoreContextRef.current = null;
  };
  const paymentIntentRef = useRef<OnboardingIntent>({ kind: 'create' });
  const sessionWorkCurrent = (wallet: UnlockedWallet) => {
    const scope = backendScope(api);
    const context = restoreContextRef.current;
    const epoch = sessionStartEpoch.current;
    return () => scope.current() && sessionStartEpoch.current === epoch
      && walletStateRef.current?.kind === 'unlocked'
      && walletStateRef.current.wallet === wallet && restoreContextRef.current === context;
  };
  const [restoreReview, setRestoreReview] = useState<ImportIntent | null>(null);
  const [restoreReviewPolicy, setRestoreReviewPolicy] = useState<ImportRestorePolicy | undefined>(undefined);
  const [restoreReviewError, setRestoreReviewError] = useState<string | null>(null);
  const [restoreReviewPending, setRestoreReviewPending] = useState(false);
  const [restoreReviewBusy, setRestoreReviewBusy] = useState(false);

  const prepareOnboarding = async (mnemonic: string, intent: OnboardingIntent): Promise<PendingCreate | null> => {
    const scope = backendScope(api);
    const fingerprint = computeSeedFingerprint(mnemonic);
    if (intent.kind === 'create') {
      const pending = await writePendingCreate(storage, scope.url, fingerprint);
      assertOnboardingWorkScope(scope);
      return pending;
    }
    const keys = deriveAllKeys(mnemonic, '', 3);
    await preflightImport(api, { fingerprint, keys: buildKeysList({ keys }) }, intent);
    assertOnboardingWorkScope(scope);
    await writePendingImport(storage, scope.url, fingerprint, intent);
    assertOnboardingWorkScope(scope);
    return null;
  };

  const completeImport = async (
    wallet: UnlockedWallet, bootstrap: BootstrapAuthResult,
    intent: OnboardingIntent, scope: BackendScope,
  ) => {
    if (intent.kind !== 'import') {
      clearRestoreContext();
      const pending = await readPendingCreate(storage, scope.url, wallet.fingerprint);
      assertOnboardingWorkScope(scope);
      if (!pending) throw new Error('The retained wallet creation record is missing. Review setup before retrying.');
      const grinRewindHash = await computeGrinRewindHash(wallet);
      assertOnboardingWorkScope(scope);
      await admitCreatedWalletScans(api, wallet, bootstrap, grinRewindHash ?? undefined, {
        ...(pending.startHeights ? { startHeights: pending.startHeights } : {}),
        ...(grinRewindHash ? {
          retainAcknowledgedGrinOrigin: (height: number) => retainCreatedGrinOrigin(storage, api, wallet.fingerprint, grinRewindHash, height, () => {
            assertOnboardingWorkScope(scope);
            assertOperationSession(wallet);
          }),
        } : {}),
        assertCurrent: () => assertOnboardingWorkScope(scope),
        retainStartHeight: async (asset, height) => {
          assertOnboardingWorkScope(scope);
          await retainPendingCreateOrigin(storage, scope.url, wallet.fingerprint, asset, height);
          assertOnboardingWorkScope(scope);
        },
      });
      assertOnboardingWorkScope(scope);
      await clearPendingCreate(storage, scope.url, wallet.fingerprint);
      assertOnboardingWorkScope(scope);
      return;
    }
    assertOnboardingWorkScope(scope);
    const grinRewindHash = await computeGrinRewindHash(wallet);
    assertOnboardingWorkScope(scope);
    const context = await planImportRestore(api, wallet, intent, { ...(grinRewindHash ? { grinRewindHash } : {}) });
    try {
      assertOnboardingWorkScope(scope);
      pendingRestoreContextRef.current = context;
      await admitImportRestore(api, wallet, bootstrap, context, grinRewindHash);
      assertOnboardingWorkScope(scope);
      await markPendingImportAdmitted(storage, scope.url, wallet.fingerprint);
      assertOnboardingWorkScope(scope);
      restoreContextRef.current = context;
    } catch (error) { revokeRestoreContext(context); throw error; }
    finally { if (pendingRestoreContextRef.current === context) pendingRestoreContextRef.current = null; }
  };
  const [onboardingCapabilities, setOnboardingCapabilities] = useState<BackendCapabilities | undefined>(undefined);
  const [onboardingBackend, setOnboardingBackend] = useState<BackendCurrent | undefined>(undefined);
  const [backendSelectionResolved, setBackendSelectionResolved] = useState(false);
  // The app owns the original native manager, independently of mounted routes.
  const nativeManagerRef = useRef<NativeSwapSession | null>(null);
  const nativeRetirement = useRef<Promise<void> | null>(null);
  const retireNativeManager = (manager: NativeSwapSession): Promise<void> => {
    const prior = nativeRetirement.current;
    let closing: Promise<void>; try { closing = manager.close(); } catch (error) { closing = Promise.reject(error); }
    const terminal = Promise.all([prior, closing]).then(() => {});
    nativeRetirement.current = terminal; void terminal.catch(() => {}); return terminal;
  };
  const [nativeManager, setNativeManager] = useState<NativeSwapSession | null>(null);
  const [nativeDraftState, setNativeDraftState] = useState(initialNativeDraftState);
  const nativeDraftRef = useRef(nativeDraftState);
  const writeNativeDraft = (next: NativeSwapDraftState) => { nativeDraftRef.current = next; setNativeDraftState(next); };
  const nativeManagerOwner = useRef<NativeSwapContextOwner | null>(null);
  const nativeUnlockOwner = useRef<NativeSwapContextOwner | null>(null);
  const nativeResolvedRef = useRef(backendSelectionResolved); nativeResolvedRef.current = backendSelectionResolved;
  const [nativeRouting, setNativeRouting] = useState(() => ({ backendUrl: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), apiEpoch: api.getBackendGeneration() }));
  const nativeScopeNow = (): NativeSwapDraftScope | null => {
    const state = walletStateRef.current;
    return nativeResolvedRef.current && state && state.kind !== 'empty' ? { fingerprint: state.keystore.fingerprint, backendUrl: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), apiEpoch: api.getBackendGeneration() } : null;
  };
  // Public identity is not custody. Locked context reads never call getUnlocked().
  const nativeOwnerNow = (): NativeSwapContextOwner => {
    const state = walletStateRef.current;
    return { wallet: state?.kind === 'unlocked' ? state.wallet : null, generation: walletKeystore.captureSessionGeneration(), fingerprint: state && state.kind !== 'empty' ? state.keystore.fingerprint : null,
      backendUrl: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), apiEpoch: api.getBackendGeneration(), resolved: nativeResolvedRef.current };
  };
  const nativeTransferOrigin = useRef<{ id: string; snapshot: NativeSwapDraftState } | null>(null);
  const nativeUnlockEpoch = useRef(0), nativeTransferRead = useRef(false);
  const nativeUnlockAbort = useRef<AbortController | null>(null), nativeAppAlive = useRef(true);
  const nativeUnlockIntent = useRef<string | null>(null);
  const cancelNativeUnlock = () => {
    nativeUnlockEpoch.current++;
    const pending = nativeUnlockAbort.current, intent = nativeUnlockIntent.current; nativeUnlockAbort.current = null; nativeUnlockIntent.current = null; nativeUnlockOwner.current = null; pending?.abort();
    if (pending && intent && new URL(window.location.href).searchParams.get('nativeIntent') === intent) {
      nativeTransferRead.current = true;
      const url = new URL(window.location.href); url.searchParams.delete('nativeIntent'); window.history.replaceState(null, '', url.href);
    }
  };
  useLayoutEffect(() => {
    nativeAppAlive.current = true;
    const hidden = () => { if (document.visibilityState !== 'visible') cancelNativeUnlock(); };
    // The desktop window keeps a pending unlock across blur so typing is never lost; the popup still cancels (it is destroyed anyway).
    if (!IS_DESKTOP) { window.addEventListener('blur', cancelNativeUnlock); document.addEventListener('visibilitychange', hidden); }
    return () => { nativeAppAlive.current = false; cancelNativeUnlock(); window.removeEventListener('blur', cancelNativeUnlock); document.removeEventListener('visibilitychange', hidden); };
  }, []);
  const nativeWallet = walletState?.kind === 'unlocked' ? walletState.wallet : null;
  const detachNativeManager = (manager: NativeSwapSession, owner: NativeSwapContextOwner) => {
    if (nativeManagerRef.current !== manager || !nativeManagerOwner.current || !sameNativeContextOwner(nativeManagerOwner.current, owner)) return;
    nativeManagerRef.current = null; nativeManagerOwner.current = null; setNativeManager(null);
    void retireNativeManager(manager).catch(() => {});
  };
  const reconcileNativeContext = () => {
    const scope = nativeScopeNow(), next = reconcileNativeDraftState(nativeDraftRef.current, scope);
    if (next !== nativeDraftRef.current) writeNativeDraft(next);
    const current = nativeOwnerNow(), pending = nativeUnlockOwner.current;
    if (pending && !sameNativeContextOwner(pending, current)) cancelNativeUnlock();
    const held = nativeManagerRef.current, owner = nativeManagerOwner.current;
    if (held && owner && !sameNativeContextOwner(owner, current)) detachNativeManager(held, owner);
    const id = new URL(window.location.href).searchParams.get('nativeIntent');
    if (id && scope && !nativeTransferOrigin.current) nativeTransferOrigin.current = { id, snapshot: nativeDraftRef.current };
  };
  useLayoutEffect(() => {
    const changed = () => {
      reconcileNativeContext();
      setNativeRouting({ backendUrl: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), apiEpoch: api.getBackendGeneration() });
    };
    const unsubscribe = api.subscribeBackendChanges(changed);
    changed(); // Subscribe before capture, including changes during setup.
    return unsubscribe;
  }, []);
  useLayoutEffect(() => {
    reconcileNativeContext();
    const owner = nativeOwnerNow();
    return () => {
      if (nativeUnlockOwner.current && sameNativeContextOwner(nativeUnlockOwner.current, owner)) cancelNativeUnlock();
      const held = nativeManagerRef.current;
      if (held) detachNativeManager(held, owner);
    };
  }, [nativeWallet, backendSelectionResolved, nativeRouting]);
  useLayoutEffect(() => () => {
    const held = nativeManagerRef.current, owner = nativeManagerOwner.current;
    if (held && owner) detachNativeManager(held, owner);
  }, []);
  const renderedNativeScope = nativeScopeNow();
  const nativeDraft = sameNativeDraftScope(nativeDraftState.scope, renderedNativeScope) ? nativeDraftState.draft : initialNativeDraftState().draft;
  // Amounts, pair and relays are public form text. They survive the popup being destroyed on blur (ui-drafts.ts).
  const nativeDraftScopeKey = renderedNativeScope?.fingerprint ?? null, nativeDraftRestored = useRef<string | null>(null);
  useEffect(() => {
    if (!renderedNativeScope || !nativeDraftScopeKey || nativeDraftRestored.current === nativeDraftScopeKey) return;
    nativeDraftRestored.current = nativeDraftScopeKey;
    void uiDrafts.load<{ scope: NativeSwapDraftScope; draft: Parameters<typeof replaceNativeDraftState>[2] }>('native-swap-draft', nativeDraftScopeKey).then(saved => {
      const scope = nativeScopeNow();
      // A draft carries its wallet and backend scope; one saved for another backend is not restored here.
      if (!saved || typeof saved !== 'object' || !saved.scope || !saved.draft || !scope || !sameNativeDraftScope(scope, renderedNativeScope)
        || !sameNativeDraftScope(saved.scope, scope) || nativeDraftRef.current.editedFields.length) return;
      try { writeNativeDraft(replaceNativeDraftState(nativeDraftRef.current, scope, saved.draft)); } catch { /* a stale or malformed draft is dropped */ }
    });
  }, [nativeDraftScopeKey]);
  useEffect(() => {
    if (nativeDraftScopeKey && nativeDraftState.editedFields.length && sameNativeDraftScope(nativeDraftState.scope, renderedNativeScope)) void uiDrafts.save('native-swap-draft', nativeDraftScopeKey, { scope: nativeDraftState.scope, draft: nativeDraftState.draft });
  }, [nativeDraftState]);
  const patchNativeDraft = (scope: NativeSwapDraftScope | null, patch: NativeSwapDraftPatch) => {
    reconcileNativeContext();
    const current = nativeScopeNow();
    if (!scope || !current || !sameNativeDraftScope(scope, current)) return;
    writeNativeDraft(patchNativeDraftState(nativeDraftRef.current, current, patch));
  };
  const captureNativeDraft = () => {
    reconcileNativeContext();
    const scope = nativeScopeNow();
    if (!scope || !sameNativeDraftScope(renderedNativeScope, scope)) throw Error('The public draft context changed. Review the current fields.');
    return { scope, snapshot: nativeDraftRef.current };
  };
  const assertNativeDraft = (captured: ReturnType<typeof captureNativeDraft>) => {
    const scope = nativeScopeNow();
    if (!scope || !nativeDraftSnapshotCurrent(nativeDraftRef.current, captured.snapshot, scope)) throw Error('The public draft changed while this action was pending. Review it again.');
  };
  const nativeCurrentWallet = () => {
    const state = walletStateRef.current;
    if (!backendSelectionResolved || state?.kind !== 'unlocked' || walletKeystore.getUnlocked() !== state.wallet) throw new Error('Unlock this wallet and resolve the selected backend before continuing.');
    walletKeystore.assertUnlockedWallet(state.wallet); return state.wallet;
  };
  const ensureNativeManager = async () => {
    if (nativeUnlockAbort.current) throw new Error('Finish or cancel the pending native wallet unlock before opening a session.');
    const wallet = nativeCurrentWallet(), owner = nativeOwnerNow(), selected = backendScope(api), epoch = api.getBackendGeneration(), style = api.getWalletApiStyle(),pair=nativeDraftPair(nativeDraftRef.current.draft);
    const existing = nativeManagerRef.current;
    if (existing && nativeManagerOwner.current && sameNativeContextOwner(nativeManagerOwner.current, owner) && !existing.view().closed) {
      if(existing.pair.id===pair.id)return existing;
      const state=existing.view();if(state.busy||state.maker||state.taker||state.reverseMaker||state.reverseRequester||state.reverseLeader||state.fundedRecovery||state.settlement.state==='ready')throw Error('Close the current swap view before choosing another pair. Saved records remain available.');
    }
    if (existing) await retireNativeManager(existing);
    if (nativeRetirement.current) await nativeRetirement.current;
    if (nativeCurrentWallet() !== wallet || !sameNativeContextOwner(owner, nativeOwnerNow()) || !selected.current() || api.getBackendGeneration() !== epoch || api.getWalletApiStyle() !== style||nativeDraftPair(nativeDraftRef.current.draft).id!==pair.id) throw new Error('The wallet, backend, or pair changed. Reopen the native swap view.');
    if (nativeUnlockAbort.current) throw new Error('A native wallet unlock started while session acquisition was pending.');
    const acquired = nativeManagerRef.current;
    if (acquired && acquired !== existing) {
      if (nativeManagerOwner.current && sameNativeContextOwner(nativeManagerOwner.current, owner) && !acquired.view().closed&&acquired.pair.id===pair.id) return acquired;
      throw new Error('A replacement native session closed while acquisition was pending. Review the current state.');
    }
    const manager = new NativeSwapSession(wallet,pair); nativeManagerRef.current = manager; nativeManagerOwner.current = owner; setNativeManager(manager); return manager;
  };
  // Entry only navigates. Recovery or authoring acquires an owner after its explicit action.
  const scope = nativeScopeNow();
  const activeWindowScope = nativeWallet && scope ? JSON.stringify([scope.fingerprint, scope.backendUrl, scope.apiStyle]) : null;
  const [activeWindow, setActiveWindow] = useState(false);
  const [peerActivity, setPeerActivity] = useState<{scope:string;summary:NativeActivity}|null>(null);
  const [savedReminder, setSavedReminder] = useState<{scope: string; marker: SwapReminder} | null>(null);
  useLayoutEffect(() => {
    const refresh = () => {
      try {
        const marker = activeWindowScope && readSwapReminder(localStorage, activeWindowScope, Math.floor(Date.now()/1000));
        setSavedReminder(marker && activeWindowScope ? {scope:activeWindowScope, marker} : null);
      } catch { setSavedReminder(null); }
    };
    refresh();
    window.addEventListener('storage', refresh);
    window.addEventListener('focus', refresh);
    return () => { window.removeEventListener('storage', refresh); window.removeEventListener('focus', refresh); };
  }, [activeWindowScope, nativeManager]);
  const [legacyMarker, setLegacyMarker] = useState<LegacySwapReminder | null>(null);
  useEffect(() => {
    const fingerprint = nativeWallet?.fingerprint, storage = globalThis.chrome?.storage;
    if (!fingerprint || !storage?.local) { setLegacyMarker(null); return; }
    let generation = 0;
    const refresh = () => {
      const attempt = ++generation;
      void readLegacySwapReminder(storage.local, fingerprint, localStorage).then(marker => {
        if (attempt === generation) setLegacyMarker(marker);
      }).catch(() => { if (attempt === generation) setLegacyMarker(null); });
    };
    const changed = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && Object.hasOwn(changes, LEGACY_SWAP_RESUME_KEY)) refresh();
    };
    refresh();
    storage.onChanged?.addListener(changed);
    window.addEventListener('focus', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      ++generation;
      storage.onChanged?.removeListener(changed);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [nativeWallet?.fingerprint]);
  const [activeWindowError, setActiveWindowError] = useState('');
  useLayoutEffect(() => {
    setActiveWindowError('');
    return watchActiveSwapWindow(() => {
      const owner = findActiveSwapWindow(activeWindowScope);
      setActiveWindow(Boolean(owner));
      const summary = owner?.summary?.();
      setPeerActivity(activeWindowScope && summary ? {scope:activeWindowScope,summary} : null);
    });
  }, [activeWindowScope]);
  useLayoutEffect(() => {
    if (ACTION_POPUP || !nativeManager || !activeWindowScope) return;
    let unregister: (() => void) | undefined;
    const current = () => nativeManagerRef.current === nativeManager && nativeManagerOwner.current &&
      sameNativeContextOwner(nativeManagerOwner.current, nativeOwnerNow());
    const update = (view: NativeSwapSessionView) => {
      if (current() && (view.taker || view.followerRecovery?.phase === 'completed')) {
        try {
          updateSwapReminder(localStorage, activeWindowScope, nativeManager.pair.id, view, Math.floor(Date.now()/1000));
          clearRecoveredReminder(localStorage, activeWindowScope, view.followerRecovery);
        }
        catch { /* Recovery files remain available when browser storage is unavailable. */ }
      }
      if (!activeSwapRoute(view) || !current()) { unregister?.(); unregister = undefined; return; }
      if (unregister) { notifyActiveSwapWindows(); return; }
      unregister = registerActiveSwapWindow({ scope: activeWindowScope,
        summary: () => current() ? nativeSwapActivity(nativeManager.view(), nativeManager.pair.id, Math.floor(Date.now()/1000)) : null,
        open: () =>
        focusSwapOwner(() => current() ? activeSwapRoute(nativeManager.view()) : null, IS_DESKTOP, route => router.navigate(route)) });
    };
    const initialView = nativeManager.view();
    if (initialView.closed || !current()) return;
    const unsubscribe = nativeManager.subscribe(update);
    update(initialView);
    return () => { unsubscribe(); unregister?.(); };
  }, [nativeManager, activeWindowScope]);
  const openActiveWindow = async () => {
    const target = findActiveSwapWindow(activeWindowScope);
    if (!target) throw Error('The swap window has closed. Open Saved swaps to review recovery.');
    await target.open();
  };
  const openNativeView = async () => {
    const target = findActiveSwapWindow(activeWindowScope);
    if (target) { await target.open(); return; }
    if (ACTION_POPUP && (nativeEntry === 'browse' || nativeEntry === 'my-offers')) {
      await openNativePersistent(nativeEntry); return;
    }
    await router.navigate(nativeEntry === 'browse' ? 'swap/native/browse' : nativeEntry === 'my-offers' ? 'swap/native/my-offers' : 'swap/native/saved');
  };
  useLayoutEffect(() => {
    if (!IS_DESKTOP || !nativeWallet || !activeWindowScope) return;
    const expectedOwner = nativeOwnerNow();
    return registerLinkedSwapNavigation(async (destination, assertSignerCurrent) => {
      const assertCurrent = () => {
        assertSignerCurrent();
        if (!sameNativeContextOwner(expectedOwner, nativeOwnerNow())) throw Error('The Desktop wallet or server changed.');
      };
      assertCurrent();
      const route = await router.get();
      assertCurrent();
      if (route.current !== 'home' && route.current !== 'swap') {
        // Leave an ongoing swap, payment, or recovery exactly where the owner put it.
        return route.current.startsWith('swap/');
      }
      const active = findActiveSwapWindow(activeWindowScope);
      if (active) {
        await active.open();
      } else {
        const entry = readNativeSwapEntry({ persistent: true, fullUnlock: nativeWallet.seed?.length === 64,
          hasRetainedSession: nativeManagerRef.current !== null, draft: nativeDraftRef.current.draft });
        if (destination === 'peer' && !entry) return false;
        const next = destination === 'peer' ? 'swap/native/' + entry : 'swap';
        await store.update(state => {
          assertCurrent();
          if (state.route.current !== route.current) throw Error('The Desktop view changed.');
          state.route = { current: next };
        });
      }
      assertCurrent();
      const opened = await router.get();
      assertCurrent();
      return opened.current === 'swap' || opened.current.startsWith('swap/');
    });
  }, [nativeWallet, activeWindowScope]);
  const unlockNativeWallet = async (password: string, extendForMs?: number) => {
    const origin = walletStateRef.current;
    if (!backendSelectionResolved || !origin || origin.kind === 'empty') throw new Error('Resolve this wallet and saved backend before the native full unlock.');
    const originGeneration = walletKeystore.captureSessionGeneration();
    let originActual: UnlockedWallet | null = null; try { originActual = walletKeystore.getUnlocked(); } catch { /* Locked absence is checked by the genuine admission too. */ }
    if (origin.kind === 'unlocked' ? originActual !== origin.wallet : originActual !== null) throw new Error('The actual wallet changed before native full unlock.');
    cancelNativeUnlock();
    const controller = new AbortController(), intentAtStart = new URL(window.location.href).searchParams.get('nativeIntent');
    const originOwner = nativeOwnerNow();
    nativeUnlockAbort.current = controller; nativeUnlockIntent.current = intentAtStart; nativeUnlockOwner.current = originOwner;
    const token = ++nativeUnlockEpoch.current, selected = backendScope(api), epoch = api.getBackendGeneration(), style = api.getWalletApiStyle();
    const check = () => {
      // The genuine permit checks cold cached-null custody and resources before
      // installation. getUnlocked() revokes those resources on locked absence.
      let sameCustody = true;
      if (originActual !== null) {
        try { sameCustody = walletKeystore.getUnlocked() === originActual; } catch { sameCustody = false; }
      }
      if (!sameCustody || walletKeystore.captureSessionGeneration() !== originGeneration || !nativeAppAlive.current || controller.signal.aborted || token !== nativeUnlockEpoch.current || walletStateRef.current !== origin || !selected.current() || api.getBackendGeneration() !== epoch || api.getWalletApiStyle() !== style) throw new Error('The native full unlock was canceled or its original context changed.');
    };
    try {
      check();
      // Capture actual original custody/resources before any asynchronous wait.
      const admission = walletKeystore.captureNativeUnlockAdmission(controller.signal);
      const previous = nativeManagerRef.current; if (previous) await retireNativeManager(previous);
      if (nativeRetirement.current) await nativeRetirement.current; check();
      const minutes = clampAutoLockMinutes((await store.load()).ui.autoLockMinutes ?? 0); check();
      const originalExpiry = origin.kind === 'unlocked' ? origin.wallet.sessionExpiresAtMs : undefined;
      const configuredExpiry = IS_DESKTOP || minutes === 0 ? undefined : Date.now() + minutes * 60000;
      // Extending for a swap is an explicit, password-confirmed choice. The ordinary native unlock never extends.
      const capturedExpiry = extendForMs !== undefined ? Date.now() + extendForMs : Math.min(originalExpiry ?? Infinity, configuredExpiry ?? Infinity);
      check();
      const unlocked = await walletKeystore.unlockForNative(password, admission);
      // Success has committed custody. From here there is no async cache or state
      // read, and no lock/rollback of a later legitimate session.
      const generation = walletKeystore.captureSessionGeneration();
      let actual: UnlockedWallet | undefined; try { actual = walletKeystore.getUnlocked(); } catch { /* Already revoked. */ }
      if (actual !== unlocked || unlocked.fingerprint !== origin.keystore.fingerprint || walletKeystore.captureSessionGeneration() !== generation) throw new Error('A newer wallet session owns the completed unlock.');
      if (Number.isFinite(capturedExpiry)) unlocked.sessionExpiresAtMs = Math.min(unlocked.sessionExpiresAtMs ?? Infinity, capturedExpiry);
      const continuation = nativeAppAlive.current && walletStateRef.current === origin && !controller.signal.aborted && token === nativeUnlockEpoch.current && selected.current() && api.getBackendGeneration() === epoch && api.getWalletApiStyle() === style;
      const ownsPresentation = nativeAppAlive.current && walletStateRef.current === origin && token === nativeUnlockEpoch.current;
      if (nativeUnlockAbort.current === controller) { nativeUnlockAbort.current = null; nativeUnlockIntent.current = null; nativeUnlockOwner.current = null; }
      if (nativeAppAlive.current && walletStateRef.current === origin && walletKeystore.captureSessionGeneration() === generation) {
        const adopted: WalletState = { kind: 'unlocked', keystore: origin.keystore, wallet: unlocked };
        walletStateRef.current = adopted; setWalletState(adopted);
        const retiring = nativeManagerRef.current; if (retiring) detachNativeManager(retiring, originOwner);
      }
      if (!continuation) {
        if (ownsPresentation && new URL(window.location.href).searchParams.get('nativeIntent') === intentAtStart) {
          nativeTransferRead.current = true;
          const url = new URL(window.location.href); url.searchParams.delete('nativeIntent'); window.history.replaceState(null, '', url.href);
          const scope = nativeScopeNow(); if (scope) writeNativeDraft(resetNativeDraftState(nativeDraftRef.current, scope));
        }
        throw new Error('Wallet unlock completed; the native continuation was canceled. Review the current wallet before choosing another action.');
      }
      // An explicit extension must also reach the session cache: a cache change rewrites wallet.sessionExpiresAtMs from it.
      if (extendForMs !== undefined && Number.isFinite(capturedExpiry)) await extendSessionCacheExpiry(capturedExpiry).catch(() => {});
    } finally { if (nativeUnlockAbort.current === controller) { nativeUnlockAbort.current = null; nativeUnlockIntent.current = null; nativeUnlockOwner.current = null; } controller.abort(); }
  };
  const readNativeBackendChoice = async () => {
    const saved = await readBackendConfig(storage);
    if (saved) {
      if (saved.url !== api.getBaseUrl() || saved.apiStyle !== api.getWalletApiStyle() || !Number.isSafeInteger(saved.chosenAt) || saved.chosenAt < 0) throw new Error('The saved backend selection is unresolved or changed.');
      return saved.chosenAt;
    }
    if (api.getBaseUrl() !== DEFAULT_BACKEND.url || api.getWalletApiStyle() !== DEFAULT_BACKEND.apiStyle) throw new Error('The selected backend has no matching saved choice.');
    return null;
  };
  const openNativePersistent = async (destination?: 'browse' | 'my-offers') => {
    if (!ACTION_POPUP) return;
    const target = findActiveSwapWindow(activeWindowScope);
    if (target) { await target.open(); return; }
    const wallet = nativeCurrentWallet(), selected = backendScope(api), epoch = api.getBackendGeneration(), style = api.getWalletApiStyle();
    if (nativeManagerRef.current) throw new Error('Close the current swap view before opening another surface.');
    const captured = captureNativeDraft(), route = await router.get();
    const saved = destination === undefined && route.current === 'swap/native/saved';
    const currentTransfer = async () => {
      assertNativeDraft(captured); const next = await router.get(); assertNativeDraft(captured);
      if (nativeManagerRef.current || next.current !== route.current || nativeCurrentWallet() !== wallet || !selected.current() || api.getBackendGeneration() !== epoch || api.getWalletApiStyle() !== style)
        throw new Error('The wallet, swap view or backend changed before opening the persistent surface.');
    };
    await currentTransfer();
    const draft = saved ? { ...initialNativeDraftState().draft, pair: nativeDraftPair(captured.snapshot.draft).id } : nativeSwapDraft(captured.snapshot.draft), expiresAtMs = Date.now() + 300000;
    const chosenAt = await readNativeBackendChoice(); await currentTransfer();
    if (nativeCurrentWallet() !== wallet || !selected.current() || api.getBackendGeneration() !== epoch || api.getWalletApiStyle() !== style) throw new Error('The backend changed while reading the public draft scope.');
    const intent = nativeSwapIntent({ schema: 1, fingerprint: wallet.fingerprint, backendUrl: selected.url, apiStyle: style,
      backendChosenAt: chosenAt, expiresAtMs, action: saved ? 'saved' : (destination === 'browse' || route.current === 'swap/native/browse') ? 'browse' : 'draft', savedId: null, draft }, Date.now());
    const id = crypto.randomUUID();
    await writeNativeSwapIntent(sessionStorage, id, intent, Date.now()); await currentTransfer();
    if (nativeCurrentWallet() !== wallet || !selected.current() || api.getBackendGeneration() !== epoch || api.getWalletApiStyle() !== style) { throw new Error('The wallet or backend changed before opening the persistent surface.'); }
    // Native entry transfers public preferences only, never the scoped signing handoff.
    const confirmedChoice = await readNativeBackendChoice(); await currentTransfer();
    if (confirmedChoice !== chosenAt || nativeCurrentWallet() !== wallet || !selected.current() || api.getBackendGeneration() !== epoch || api.getWalletApiStyle() !== style) { throw new Error('The saved backend changed before opening the public draft.'); }
    await chrome.tabs.create({ url: chrome.runtime.getURL(`popup.html?ctx=tab&nativeIntent=${id}`) });
    await currentTransfer();
    window.close();
  };
  useEffect(() => {
    if (!nativeWallet || !backendSelectionResolved || nativeTransferRead.current) return;
    const id = new URL(window.location.href).searchParams.get('nativeIntent');
    if (!id) return; nativeTransferRead.current = true;
    if (!/^[0-9a-f-]{36}$/.test(id)) return;
    const baseline = nativeTransferOrigin.current;
    if (!baseline || baseline.id !== id) return;
    const captured = { scope: baseline.snapshot.scope, snapshot: baseline.snapshot };
    const targetScope = captured.scope; if (!targetScope) return;
    const currentDraft = () => { const scope = nativeScopeNow(); return Boolean(scope && nativeDraftSnapshotCurrent(nativeDraftRef.current, captured.snapshot, scope)); };
    let canceled = false; const selected = backendScope(api), epoch = api.getBackendGeneration(), style = api.getWalletApiStyle();
    void (async () => {
      const text = await readNativeSwapHandoff(sessionStorage, id);
      if (canceled || !currentDraft() || !text || nativeCurrentWallet() !== nativeWallet || !selected.current() || api.getBackendGeneration() !== epoch || api.getWalletApiStyle() !== style) return;
      const chosenAt = await readNativeBackendChoice();
      if (canceled || !currentDraft() || nativeCurrentWallet() !== nativeWallet || !selected.current() || api.getBackendGeneration() !== epoch || api.getWalletApiStyle() !== style) return;
      const intent = readNativeSwapIntent(text, { fingerprint: nativeWallet.fingerprint, backendUrl: selected.url, apiStyle: style, backendChosenAt: chosenAt }, Date.now());
      const confirmedChoice = await readNativeBackendChoice();
      if (canceled || !currentDraft() || confirmedChoice !== chosenAt || nativeCurrentWallet() !== nativeWallet || !selected.current() || api.getBackendGeneration() !== epoch || api.getWalletApiStyle() !== style) return;
      const adopted = intent.action !== 'saved' ? replaceNativeDraftState(nativeDraftRef.current, targetScope, intent.draft) : intent.draft.pair ? patchNativeDraftState(nativeDraftRef.current, targetScope, {field:'pair', value:intent.draft.pair}) : nativeDraftRef.current;
      if (adopted !== nativeDraftRef.current) writeNativeDraft(adopted);
      await router.navigate(intent.action === 'saved' ? 'swap/native/saved' : intent.action === 'browse' ? 'swap/native/browse' : 'swap/native/my-offers');
      const scope = nativeScopeNow();
      if (canceled || !scope || !nativeDraftSnapshotCurrent(nativeDraftRef.current, adopted, scope) || nativeCurrentWallet() !== nativeWallet || !selected.current()) return;
      if (new URL(window.location.href).searchParams.get('nativeIntent') !== id) return;
      const url = new URL(window.location.href); url.searchParams.delete('nativeIntent'); window.history.replaceState(null, '', url.href);
    })().catch(() => { /* A public transfer refusal never opens an actor or adopts custody. */ });
    return () => { canceled = true; };
  }, [nativeWallet, backendSelectionResolved]);

  const [backendSelectionError, setBackendSelectionError] = useState<string | undefined>(undefined);
  const [selectionRetryNonce, setSelectionRetryNonce] = useState(0);
  const [onboardingSelectionLocked, setOnboardingSelectionLocked] = useState(false);
  const onboardingWork = useRef(createOnboardingWorkGuard(api, () => walletKeystore.getState()));
  const beginOnboardingWork = (): BackendScope => {
    const selected = onboardingWork.current.begin();
    const epoch = sessionStartEpoch.current;
    return { url: selected.url, current: () => selected.current() && epoch === sessionStartEpoch.current };
  };
  const onboardingSelectionBusy = useRef(false);
  useEffect(() => {
    let stale = false;
    setBackendSelectionResolved(false);
    setBackendSelectionError(undefined);
    const applied = selectionRetryNonce === 0
      ? backendSelectionApplied
      : (async () => {
          if (walletStateRef.current?.kind === 'empty') {
            await onboardingWork.current.select(async () => { await loadAndApplyBackend(storage, DEFAULT_BACKEND); });
          } else {
            // An unresolved selection has not admitted a session. Retry only
            // local configuration reads before allowing any network work.
            if (session) throw new Error('A session already exists. Reopen Smirk to verify the saved server.');
            await loadAndApplyBackend(storage, DEFAULT_BACKEND);
          }
        })();
    void resolveOnboardingBackend(applied, api, DEFAULT_BACKEND, () => readBackendConfig(storage)).then(
      (current) => {
        if (stale) return;
        setOnboardingBackend(current);
        setBackendSelectionResolved(true);
      },
      (error: unknown) => { if (!stale) setBackendSelectionError(onboardingSelectionFailure(error)); },
    );
    return () => { stale = true; };
  }, [selectionRetryNonce]);

  // Username pending a Nostr-identity link with the user's CONSENT (never auto).
  // Set when an unlocked account has a handle but no linked npub; a top banner asks
  // before publishing the username->npub mapping. Null = no prompt.
  const [nostrLinkPrompt, setNostrLinkPrompt] = useState<string | null>(null);
  // The account's Smirk handle (`name@domain`) for surfacing it as the primary
  // identity (Receive screen). Fetched independently of the seed so it survives a
  // warm resume; null until a username is claimed.
  const [smirkHandle, setSmirkHandle] = useState<string | null>(null);
  // Shared state for the interactive pay-to-register flow: the wallet created at
  // `payment.begin` and the invoice minted for it, read back by `payment.poll`.
  const paymentWalletRef = useRef<UnlockedWallet | null>(null);
  const paymentInvoiceRef = useRef<string | null>(null);
  // The password the cached payment wallet was sealed with. Without it a
  // retry at a different password reused a wallet the keystore no longer matched.
  const paymentPasswordRef = useRef<string | null>(null);
  // The minted invoice's display details, cached so a PaymentStep REMOUNT (back
  // then forward) reuses the same invoice instead of minting a second one and
  // stranding the first: a double-charge risk.
  const paymentInvoiceDetailsRef = useRef<
    { payTo: string; amount: string; currency: string } | null
  >(null);
  // Bumped by the wizard's retry. The capabilities effect below keys on it, so a
  // user who hit a transient failure can actually re-resolve the gate; without
  // it the effect's deps never change during onboarding and "try again" is a
  // button that does nothing.
  const [capsRetryNonce, setCapsRetryNonce] = useState(0);
  // Fetch the active backend's registration policy while onboarding, so the
  // wizard can route the gate (invite / payment / choose). Absent => `free`.
  useEffect(() => {
    if (walletState?.kind !== 'empty' || needsMigration) return;
    // PRIVACY: wait for the user to actually start onboarding. Opening the popup
    // is not consent, and an unprompted request still tells an observer that
    // someone just installed a privacy wallet, even when the endpoint is ours.
    // Deferring to the first real action is what keeps a cold launch at zero
    // network contact (see the `first-launch-exposure` spec).
    //
    if (!onboardingConnectionReady || !onboardingBegun || !backendSelectionResolved) return;
    const scope = backendScope(api);
    let stale = false;
    setRegStatus('checking');
    const load = async () => {
      // Remain in the checking state throughout backoff. A manual retry
      // becomes available only after the selected server exhausts this run.
      for (let attempt = 0; attempt < 4 && !stale && scope.current(); attempt++) {
        try {
          const read = await readOnboardingCapabilities(scope, () => api.getCapabilities(), () => !stale);
          if (read.stale) return;
          const r = read.response;
          if (!r.error && usableOnboardingPolicy(r.data)) {
            const plan = planRegistration(r.data.registration);
            setRegPlan({
              kind: plan.kind,
              methods: plan.methods,
              ...(plan.price ? { price: plan.price } : {}),
            });
            setRegStatus('ready');
            setOnboardingCapabilities(r.data);
            setOnboardingBackend((current) => onboardingRestorePolicy(current, scope, r.data?.restore?.policy));
            return;
          }
        } catch {
          /* network failure: retry below */
        }
        if (attempt < 3) {
          await new Promise((res) => setTimeout(res, 800 * (attempt + 1)));
        }
      }
      if (!stale && scope.current()) setRegStatus('failed');
    };
    void load();
    return () => {
      stale = true;
    };
  }, [walletState?.kind, needsMigration, onboardingConnectionReady, onboardingBegun, capsRetryNonce, backendSelectionResolved, onboardingBackend?.url]);

  // Shared post-register onboarding wiring: warm the bootstrap cache and surface
  // any identity this wallet already owns. Used by both the free/invite
  // `onComplete` and the pay-to-register poll's success path.
  const finishOnboardRegister = async (
    wallet: UnlockedWallet,
    onboardBootstrap: Awaited<ReturnType<typeof bootstrapAuthInExtension>>,
    scope: BackendScope,
    intent: OnboardingIntent = { kind: 'create' },
  ) => {
    assertOnboardingWorkScope(scope);
    await completeImport(wallet, onboardBootstrap, intent, scope);
    assertOnboardingWorkScope(scope);
    const token = api.getAccessToken();
    if (token) {
      await writeBootstrapCache({
        fingerprint: wallet.fingerprint,
        backendUrl: scope.url,
        accessToken: token,
        bootstrap: onboardBootstrap,
      });
    }
    assertOnboardingWorkScope(scope);
    const identity=await loadExistingOnboardingIdentity(api,()=>assertOnboardingWorkScope(scope));
    assertOnboardingWorkScope(scope);
    setExistingIdentity(identity);
    assertOnboardingWorkScope(scope);
  };

  // Bind the user ID when authentication finishes. A new wallet render can
  // precede the effect that drops the previous session.
  const inboxAuth = useRef<{ bootstrap: BootstrapAuthResult; fingerprint: string; current(): boolean } | null>(null);
  const [, redrawInbox] = useState(0);
  const inboxWallet = walletState?.kind === 'unlocked' ? walletState.wallet : null;
  const inboxUser = session?.bootstrap?.userId;
  const inboxOwner = useMemo(() => {
    const auth = inboxAuth.current;
    const current = inboxWallet && sessionWorkCurrent(inboxWallet);
    const generation = walletKeystore.captureSessionGeneration();
    return new InboxSession(
      () => !!inboxUser && !!current?.() && !!auth && inboxAuth.current === auth &&
        auth.bootstrap === session?.bootstrap && auth.fingerprint === inboxWallet?.fingerprint &&
        auth.current() && generation === walletKeystore.captureSessionGeneration(),
      () => redrawInbox(n => n + 1),
    );
  }, [inboxWallet, inboxWallet?.fingerprint, inboxUser, sessionStartEpoch.current, api.getBackendGeneration(),
      session?.bootstrap, walletKeystore.captureSessionGeneration(), restoreContextRef.current]);
  useLayoutEffect(() => () => inboxOwner.retire(), [inboxOwner]);
  const clearInbox = () => {
    inboxOwner.retire();
    inboxAuth.current = null;
    redrawInbox(n => n + 1);
  };
  const grinInbox = inboxOwner.active() ? inboxOwner.grin : { items: [], loading: false, error: null };
  const tipInbox = inboxOwner.active() ? inboxOwner.tips : { tips: [], error: null };
  const inboxTips = tipInbox.tips;

  // Escape hatch out of the bootstrap error screen, into the backend picker.
  // That screen replaces the whole UI, so when a bootstrap fails against an
  // unreachable backend there is no route to the setting that caused it.
  const [bootstrapBackendEscape, setBootstrapBackendEscape] = useState(false);

  // This backend's capabilities (memoized in core). Drives all opt-in gating:
  // fiat/tips/grin/feed surfaces hide, and their calls stop firing, when the
  // instance doesn't advertise them. Null until loaded / on a caps-less backend
  // (gates read null as permissive, preserving legacy behavior).
  const [caps, setCaps] = useState<BackendCapabilities | null>(null);
  useEffect(() => {
    if (walletState?.kind !== 'unlocked' || !backendSelectionResolved || !session?.bootstrap?.userId) return undefined;
    let cancelled = false;
    // Also configures the relay set for every surface, unless this window
    // moved to another backend while the read was in flight: applying it then
    // put the previous operator's relay back (see backend-capabilities.ts).
    void adoptBackendCapabilities(api).then((adopted) => {
      if (cancelled || adopted.stale) return;
      const c = adopted.caps;
      setCaps(c);
    });
    return () => {
      cancelled = true;
    };
  }, [walletState?.kind, session?.bootstrap?.userId, backendSelectionResolved]);

  // Refresh from the keystore. Called on mount and after every state
  // transition (create / unlock / lock / destroy) so the gate re-renders.
  // Preserve the live session or restore complete, unexpired scoped keys.
  const refresh = async () => {
    await tryRestoreSessionCache();
    const ks = await walletKeystore.getState();
    if (ks.kind === 'locked' && walletStateRef.current?.kind !== 'locked') {
      sessionStartEpoch.current++;
      clearRestoreContext();
    }
    // Do not expose onboarding until legacy-wallet detection has completed.
    const legacy = ks.kind === 'empty' ? await detectLegacyWallet(storage) : false;
    setNeedsMigration(legacy);
    setWalletState(ks);
  };

  /**
   * Auth + initial balance fetch + price fetch. Called when the wallet
   * transitions to `unlocked` (either fresh creation or unlock).
   * Balances and prices fire in parallel after auth completes.
   */
  const startSession = async (wallet: UnlockedWallet) => {
    if (!backendSelectionResolved) return;
    const startEpoch = ++sessionStartEpoch.current;
    setSession({ bootstrap: { userId: '', isNew: false }, balances: null, prices: null, error: null,
      refreshing: true, refreshedAt: null, lastRefreshFailed: false });
    clearRestoreContext();
    // This session belongs to the backend the window is on now. A switch, here
    // or in another window, starts a new session; this one must then stop
    // rather than write the old backend's token, cache, snapshot or error over
    // it. Checked after every await below.
    const initialScope = backendScope(api);
    let local: SessionOnboarding;
    try {
      local = await readSessionOnboarding(storage, api, DEFAULT_BACKEND, wallet.fingerprint);
    } catch (error) {
      if (!initialScope.current() || startEpoch !== sessionStartEpoch.current) return;
      if (error instanceof SessionOnboardingError && error.kind === 'selection') {
        setSession(null);
        setBackendSelectionResolved(false);
        setBackendSelectionError(error.message);
      } else {
        setSession({ bootstrap: { userId: '', isNew: false }, balances: null, prices: null,
          error: error instanceof SessionOnboardingError ? error.message : 'Could not verify saved setup choices. Review restore choices or retry local storage.',
          refreshing: false, refreshedAt: null, lastRefreshFailed: true });
      }
      return;
    }
    const { scope: pinned, pendingImport, pendingCreate } = local;
    const scope: BackendScope = { url: pinned.url, current: () => pinned.current() && startEpoch === sessionStartEpoch.current };
    if (!scope.current()) return;
    // Hydrate from the balance snapshot BEFORE awaiting anything so
    // the user sees their last-known numbers within a paint. The
    // refresh path below replaces these with fresh values when the
    // network roundtrip resolves. `refreshing: true` makes the
    // header spinner spin so users know the numbers are being
    // re-fetched. Bootstrap-less placeholder so the existing render
    // path doesn't blow up; the real bootstrap lands in the try below.
    const snap = pendingImport || pendingCreate ? null : await readBalanceSnapshot(wallet.fingerprint, scope.url);
    if (!scope.current()) return;
    if (snap) {
      setSession({
        bootstrap: { userId: '', isNew: false },
        balances: snap.balances,
        prices: snap.prices,
        error: null,
        refreshing: true,
        refreshedAt: new Date(snap.cachedAt),
        // Reopening or failing a refresh must never move the observation clock.
        lastSuccessAt: snap.cachedAt,
        lastRefreshFailed: Object.values(snap.balances).some(b => b.stale),
      });
    } else {
      // No snapshot (first unlock ever, or chrome.storage.session was wiped by an
      // extension reload / browser restart). Open in the refreshing state so the
      // headline shows the loading glyph "…" rather than a blank "—" that reads as
      // broken while the first fetch runs.
      setSession((prev) => pendingImport || pendingCreate
        ? { bootstrap: { userId: '', isNew: false }, balances: null, prices: null, error: null,
            refreshing: true, refreshedAt: null, lastRefreshFailed: false }
        : prev ?? ({ refreshing: true } as WalletSession));
    }
    try {
      // Prices are unauthenticated; kick them off in parallel with
      // auth so they don't sit behind the bootstrap round-trip on
      // cold start. Saves ~500ms on every fresh popup.
      const pricesPromise = fetchPrices(api).catch(
        () => null as Prices | null,
      );
      // Stream per-coin estimates as quotes arrive. The total waits for
      // every visible balance, including the slowest chain.
      void pricesPromise.then((p) => {
        if (!p || !scope.current()) return;
        setSession((prev) => (prev ? { ...prev, prices: p } : prev));
      });

      // Try the warm path first: if we have a cached bootstrap from
      // a recent popup open this browser session, reuse it and skip
      // the auth round-trip (challenge + signature + extensionRegister
      // = ~1-2s on a slow backend). Falls back to a full bootstrap if
      // the cached token gets rejected by the first balance call, so
      // a server-side rotation can't strand us.
      let bootstrap: BootstrapAuthResult;
      // Only a sign-in cached for THIS backend: a token is valid only where it
      // was minted.
      const warm = pendingImport || pendingCreate ? null : await readBootstrapCache(wallet.fingerprint, scope.url);
      if (!scope.current()) return;
      if (warm) {
        api.setAccessToken(warm.accessToken);
        bootstrap = warm.bootstrap;
      } else {
        // Full bootstrap runs in the background SW so popup-close
        // doesn't strand a half-finished registration. See
        // packages/extension/src/background/jobs/handlers/bootstrap-auth.ts
        // for the handler; the popup-side wrapper handles dedup +
        // reuse of recently-completed jobs from a prior popup mount.
        // It installs its token only while the window is still on the backend
        // it signed in at.
        bootstrap = await bootstrapAuthInExtension(api, wallet, undefined,
          pendingImport ? { onboardingIntent: pendingImport.intent }
            : pendingCreate ? { onboardingIntent: pendingCreate.intent, creationBirthday: pendingCreate.createdAt }
            : { requireExistingWallet: true });
        if (!scope.current()) return;
        if (pendingImport) await completeImport(wallet, bootstrap, pendingImport.intent, scope);
        else if (pendingCreate) await completeImport(wallet, bootstrap, pendingCreate.intent, scope);
        if (!scope.current()) return;
        const tok = api.getAccessToken();
        if (tok) {
          await writeBootstrapCache({
            fingerprint: wallet.fingerprint,
            backendUrl: scope.url,
            accessToken: tok,
            bootstrap,
          });
        }
      }
      if (!scope.current()) return;
      const authenticated = api.captureAuthenticatedBackend();
      // Signed in. Converge any un-swept legacy m/44' funds (in-between
      // wallets that migrated the keystore before the sweep shipped), and once
      // per wallet look, read-only, for funds at the older addresses earlier
      // Smirk versions used for this phrase. Not at unlock: there is no token
      // until here. Fire-and-forget; a find shows up on Home and in Settings.
      if (!pendingImport) startLegacyWorkAfterSignIn(wallet);
      // Progressive render: as each per-asset balance resolves, patch
      // it into session.balances immediately. UI updates one row at a
      // time, so BTC/LTC/Grin landing in 1-2s don't wait for an
      // LWS-scan-catching-up XMR balance that might take much longer.
      const visible = visibleAssetIds(await store.load(), listAssets()).map(
        (a) => a.id,
      );
      const grinRewindHash = await computeGrinRewindHash(wallet);
      const resolveUtxoAddressRefs = utxoScanForRefresh(wallet);
      if (!scope.current()) return;
      const balances = await fetchAllBalances(wallet, bootstrap, {
        verifyKeyImage,
        ...(restoreContextRef.current ? { restoreContext: restoreContextRef.current } : {}),
        // Prices the grin rescan; without it a priced operator rejects the scan
        // and the grin balance never renders. Passing `api` too, because `caps`
        // is state that has not necessarily arrived by the first fetch: core
        // falls back to the cached capabilities rather than silently skipping
        // the proof-of-work.
        restorePolicy: caps?.restore,
        api,
        strictSpentSubaddrIndex: { xmr: privacyReceiveEnabled(caps, 'xmr'), wow: privacyReceiveEnabled(caps, 'wow') },
        resolveUtxoAddressRefs,
        visibleAssetIds: visible,
        backendUrl: scope.url,
        ...(grinRewindHash ? {
          grinRewindHash,
          loadGrinCreatedOrigin: () => readCreatedGrinOrigin(storage, api, wallet.fingerprint, grinRewindHash, () => {
            assertOnboardingWorkScope(scope);
            assertOperationSession(wallet);
          }),
        } : {}),
        grinPending: grinOverlay,
        onAssetBalance: (assetId, balance) => {
          if (!scope.current()) return;
          setSession((prev) => {
            if (!prev) return prev;
            const base = prev.balances ?? {
              btc: { confirmed: 0n, pending: 0n, error: 'Waiting for balance' },
              ltc: { confirmed: 0n, pending: 0n, error: 'Waiting for balance' },
              xmr: { confirmed: 0n, pending: 0n, error: 'Waiting for balance' },
              wow: { confirmed: 0n, pending: 0n, error: 'Waiting for balance' },
              grin: { confirmed: 0n, pending: 0n, error: 'Waiting for balance' },
            };
            // Keep the last-known value (flagged stale) if this fetch errored and
            // we already had a good number; don't flash the row to 0.
            const prior = base[assetId];
            const next = mergeAssetBalanceKeepLastKnown(prior, balance);
            return { ...prev, balances: { ...base, [assetId]: next } };
          });
        },
      });
      const prices = await pricesPromise;
      if (!scope.current()) return;
      // Merge the fresh fetch over the pre-fetch snapshot so an asset whose fetch
      // errored keeps its last-known number (flagged stale) instead of flashing 0.
      const merged = mergeBalancesKeepLastKnown(snap?.balances ?? null, balances);
      const failed = allAttemptedBalancesFailed(balances, visible);
      inboxAuth.current = authenticated && {
        bootstrap, fingerprint: wallet.fingerprint, current: () => scope.current() && authenticated.current(),
      };
      setSession((prev) => ({
        bootstrap,
        balances: merged,
        prices,
        error: null,
        refreshing: false,
        refreshedAt: new Date(),
        balancesStaleSince: nextStaleSince(merged, prev?.balancesStaleSince ?? null),
        lastRefreshFailed: failed,
        lastSuccessAt: failed ? (prev?.lastSuccessAt ?? snap?.cachedAt ?? null) : Date.now(),
      }));
      // Persist the merged (last-known) view for instant, non-zero next-open.
      void writeBalanceSnapshot(wallet.fingerprint, scope.url, merged, prices);
    } catch (e) {
      // A session the window has moved on from fails quietly: the cache and
      // the session now belong to the new backend's session. This is also
      // where a sign-in that lost its backend ends (BackendChangedError).
      if (!scope.current()) return;
      // If a warm-path balance call rejected (auth error), drop the
      // cache and force a fresh bootstrap on the next render. Surface
      // the error so the user sees something rather than a silent
      // empty state.
      await clearBootstrapCache();
      // A resumed pay-to-register whose invoice has not settled yet throws the
      // pending sentinel: show a clear status (not the raw sentinel), and keep
      // the persisted invoice so the next unlock finishes once it confirms.
      const message =
        e instanceof Error && e.message === PAYMENT_PENDING_SENTINEL
          ? 'Your registration payment is still confirming. Reopen Smirk once it clears to finish.'
          : e instanceof Error
            ? e.message
            : 'Failed to connect to backend';
      setSession((prev) => ({
        bootstrap: { userId: '', isNew: false },
        // Keep showing last-known balances (snapshot / prior session) behind the
        // error banner instead of blanking the wallet on a transient auth/network
        // failure. Null only if we truly have nothing cached.
        balances: prev?.balances ?? snap?.balances ?? null,
        prices: prev?.prices ?? snap?.prices ?? null,
        error: message,
        refreshing: false,
        refreshedAt: prev?.refreshedAt ?? null,
        balancesStaleSince: prev?.balancesStaleSince ?? (snap ? Date.now() : null),
        // Bootstrap/network failed outright: mark the attempt failed and hold the
        // last-success anchor (snapshot cachedAt if that's all we have) so the
        // cue escalates on TIME rather than jumping straight to red.
        lastRefreshFailed: true,
        lastSuccessAt: prev?.lastSuccessAt ?? snap?.cachedAt ?? null,
      }));
    }
  };

  /** Refresh balances + prices; assumes a session already exists. */
  const refreshBalances = async (wallet: UnlockedWallet, bootstrap: BootstrapAuthResult) => {
    // Like startSession: numbers fetched from one backend never land in the
    // session, or the snapshot, of the backend this window has moved to.
    const scope = backendScope(api);
    setSession((prev) => (prev ? { ...prev, refreshing: true } : prev));
    try {
      const pendingImport = await readPendingImport(storage, scope.url, wallet.fingerprint);
      if (!scope.current()) return;
      const pendingCreate = await readPendingCreate(storage, scope.url, wallet.fingerprint);
      if (!scope.current()) return;
      if (pendingCreate || (pendingImport && !restoreContextRef.current)) {
        await startSession(wallet);
        return;
      }
      // Same progressive-render pattern as startSession. Prices are
      // unauth so they fly in parallel; per-asset balances patch the
      // UI as each chain resolves rather than blocking on the
      // slowest one (often XMR catching up its scan).
      const pricesPromise = fetchPrices(api).catch(
        () => null as Prices | null,
      );
      const loaded = await store.load();
      const visible = visibleAssetIds(loaded, listAssets()).map((a) => a.id);
      const grinRewindHash = await computeGrinRewindHash(wallet);
      const resolveUtxoAddressRefs = utxoScanForRefresh(wallet);
      if (!scope.current()) return;
      // In parallel with the balances. Order does not matter: Home never
      // deducts less than the backend's own mempool debit, so a history read
      // that sees a tx mined before the balance read does cannot surface it.
      const utxoHistoryPromise = readPendingUtxoHistory(
        chainProviders,
        wallet.addresses,
        loaded.pendingOutgoing ?? [],
        resolveUtxoAddressRefs,
      );
      const balances = await fetchAllBalances(wallet, bootstrap, {
        verifyKeyImage,
        ...(restoreContextRef.current ? { restoreContext: restoreContextRef.current } : {}),
        // Prices the grin rescan; without it a priced operator rejects the scan
        // and the grin balance never renders. Passing `api` too, because `caps`
        // is state that has not necessarily arrived by the first fetch: core
        // falls back to the cached capabilities rather than silently skipping
        // the proof-of-work.
        restorePolicy: caps?.restore,
        api,
        strictSpentSubaddrIndex: { xmr: privacyReceiveEnabled(caps, 'xmr'), wow: privacyReceiveEnabled(caps, 'wow') },
        resolveUtxoAddressRefs,
        visibleAssetIds: visible,
        backendUrl: scope.url,
        ...(grinRewindHash ? {
          grinRewindHash,
          loadGrinCreatedOrigin: () => readCreatedGrinOrigin(storage, api, wallet.fingerprint, grinRewindHash, () => {
            assertOnboardingWorkScope(scope);
            assertOperationSession(wallet);
          }),
        } : {}),
        grinPending: grinOverlay,
        onAssetBalance: (assetId, balance) => {
          if (!scope.current()) return;
          setSession((prev) => {
            if (!prev || !prev.balances) return prev;
            const prior = prev.balances[assetId];
            // Keep last-known (stale) on a fetch error; don't flash the row to 0.
            const next = mergeAssetBalanceKeepLastKnown(prior, balance);
            return { ...prev, balances: { ...prev.balances, [assetId]: next } };
          });
        },
      });
      const prices = (await pricesPromise) ?? {
        btc: null,
        ltc: null,
        xmr: null,
        wow: null,
        grin: null,
      };
      const utxoHistory = await utxoHistoryPromise;
      if (!scope.current()) return;
      // Reconcile pendingOutgoing against the freshly-fetched balances
      // before storing (reconcileAfterBalanceRefresh):
      //   1. XMR/WOW: drop entries whose key images now verify as spent.
      //   2. BTC/LTC: drop entries the backend history lists as mined,
      //      or has stopped listing for an hour (dropped or replaced).
      //      One still in the mempool stays, however old: `confirmed`
      //      keeps counting its inputs until it is mined.
      //   3. Drop anything past its per-asset age-out backstop.
      const now = Date.now();
      await store.update((s) => {
        if (!s.pendingOutgoing || s.pendingOutgoing.length === 0) return;
        const kept = reconcileAfterBalanceRefresh(s.pendingOutgoing, balances, utxoHistory, now);
        if (kept.length !== s.pendingOutgoing.length) {
          s.pendingOutgoing = kept;
        }
      });
      let mergedForSnapshot: Balances = balances;
      const failed = allAttemptedBalancesFailed(balances, visible);
      setSession((prev) => {
        const merged = mergeBalancesKeepLastKnown(prev?.balances ?? null, balances);
        mergedForSnapshot = merged;
        return prev
          ? {
              ...prev,
              balances: merged,
              prices,
              error: null,
              refreshing: false,
              refreshedAt: new Date(),
              balancesStaleSince: nextStaleSince(merged, prev.balancesStaleSince ?? null),
              lastRefreshFailed: failed,
              // Advance the success anchor only when fresh data actually landed;
              // a fully-failed refresh keeps the old anchor so the cue escalates.
              lastSuccessAt: failed ? (prev.lastSuccessAt ?? null) : Date.now(),
            }
          : prev;
      });
      if (!scope.current()) return;
      void writeBalanceSnapshot(wallet.fingerprint, scope.url, mergedForSnapshot, prices);
    } catch (e) {
      if (!scope.current()) return;
      // A whole-refresh failure keeps the last-known balances (already in
      // session) and just surfaces the error + starts the stale clock.
      setSession((prev) =>
        prev
          ? {
              ...prev,
              error: e instanceof Error ? e.message : 'Refresh failed',
              refreshing: false,
              balancesStaleSince: prev.balancesStaleSince ?? Date.now(),
              // Thrown refresh: mark failed, hold the last-success anchor so the
              // freshness cue climbs from warn to error over time, not instantly.
              lastRefreshFailed: true,
            }
          : prev,
      );
    }
  };

  useEffect(() => {
    // A relaunch opens Home instead of a flow that already finished (a send
    // receipt, a settled swap, a tip or claim result); drafts and operations
    // still in flight resume. Issued before refresh(), whose unlock is what
    // first renders a routed screen. See launch-restore.ts.
    const launchSettled = settlePopupForLaunch(store).catch((e) => {
      console.warn('[popup] could not settle finished flows at launch:', e);
    });
    let mounted = true;
    const unsubscribe = subscribeWalletLock(walletKeystore, sessionStorage, refresh);
    void refresh().catch((error: unknown) => {
      if (mounted) setWalletStartupError(walletStartupFailure(error));
    });
    // Kick off WASM load in the background. Grin inbox actions (sign /
    // pay / finalize) all call into wasmGrin synchronously; if the
    // user clicks an Inbox row before this resolves they get
    // "Cannot read properties of undefined (reading '__wbindgen_free')"
    // from the wasm-bindgen shim. Each Grin handler also awaits
    // ensureWasmInit() before any wasm call, so this is purely a
    // warmup; correctness is upheld at the call sites.
    void ensureWasmInit();
    // Sweep stale Grin wizard state on mount. 7 days matches the
    // backend relay's row TTL (`expires_at` in `grin_slatepacks`); once
    // the relay drops a row, the local wizard slot it was tracking has
    // no counterparty left to talk to. Shorter visual indicators (1h
    // "Stale", 24h "Expiring") live on each Inbox row but don't drop
    // anything; the user can still cancel/resume manually. Only the
    // 7-day floor wipes local state, in lockstep with the backend.
    // Runs after the launch settle, which must see a finished flow's state
    // to send its route Home before the sweep ages that state out.
    void launchSettled.then(() => sweepStaleGrinWizards());
    return () => { mounted = false; unsubscribe(); };
  }, []);

  // Bind the Grin display journal and pending overlay to THIS wallet. Both were
  // single global slots, so their contents followed the browser profile rather
  // than the seed: a different wallet saw the previous wallet's Grin history
  // and pending balance.
  useEffect(() => {
    const fp = walletState?.kind === 'unlocked' ? walletState.wallet.fingerprint : null;
    setGrinJournalScope(fp);
    setGrinOverlayScope(fp);
    setSendJournalScope(fp);
  }, [walletState]);

  // Publish the per-asset ENCRYPTION subkeys, so someone can send this wallet a
  // targeted XMR or WOW tip.
  //
  // These cannot ride the bootstrap keys list. That list registers the key a
  // signature is verified against, one row per asset, and for a Cryptonote
  // wallet that key is the public SPEND key. An encryption subkey is 32 opaque
  // bytes that look exactly like it, so it needs an explicit `key_type` or the
  // upsert on `(user_id, asset, key_type)` would overwrite the identity key and
  // break sign-in.
  //
  // Sealing to the spend key instead was the obvious shortcut and is not
  // available: that scalar is the spend authority AND an ed25519 signing oracle
  // already exposed to dapps, and as a raw reduced scalar it does not pair with
  // age's `SHA512(seed)[0..32]` derivation anyway.
  //
  // Idempotent UPSERT, so this runs once per unlocked session as a cheap fixup,
  // the same shape as the Grin re-registration below. A backend that predates
  // `key_type` refuses these with a 400; that is logged and ignored, because the
  // only consequence is that targeted Cryptonote tips stay unavailable, which is
  // exactly the state such a backend is already in.
  useEffect(() => {
    if (walletState?.kind !== 'unlocked') return;
    if (!session?.bootstrap?.userId) return;
    if (!api.getAccessToken()) return;
    const encKeys = walletState.wallet.keys.enc;
    if (!encKeys) return;
    const current = sessionWorkCurrent(walletState.wallet);
    void (async () => {
      for (const asset of ['xmr', 'wow'] as const) {
        if (!current()) return;
        if (restoreContextRef.current?.skippedAssets.includes(asset)) continue;
        const subkey = encKeys[asset];
        if (!subkey) continue;
        try {
          const res = await api.registerKey(
            asset,
            bytesToHex(subkey.publicKey),
            undefined,
            'enc',
          );
          if (!current()) return;
          if (res.error) {
            console.warn(`[smirk-popup] register ${asset} enc key rejected:`, res.error);
          }
        } catch (e) {
          console.warn(`[smirk-popup] register ${asset} enc key threw:`, e);
        }
      }
    })();
  }, [walletState, session?.bootstrap?.userId]);

  // Register canonical slatepack address metadata after unlock. This address
  // uses a different derivation from the primary signing key. POST /keys does
  // not prove its ownership and must not grant address-to-identity routing.
  // Existing pending exchanges retain their original destinations and records.
  useEffect(() => {
    if (walletState?.kind !== 'unlocked' || (!walletState.wallet.mnemonic && !walletState.wallet.sessionSecrets?.grin)) return;
    // Wait until bootstrap auth has set the API token. Firing before
    // that means the register POST goes out unauthenticated, the
    // backend returns 401 with a non-JSON body, the client returns
    // "Unknown error", and the wallets row is never updated to the
    // canonical address, leaving senders encrypting to the legacy
    // address and receivers unable to decrypt. `session.bootstrap.userId`
    // is set BEFORE the token is attached to the request layer (the
    // global token), so gate on the live token instead of just the
    // bootstrap flag.
    if (!session?.bootstrap?.userId) return;
    if (!api.getAccessToken()) return;
    if (restoreContextRef.current?.skippedAssets.includes('grin')) return;
    const mnemonic = grinKeySource(walletState.wallet);
    const current = sessionWorkCurrent(walletState.wallet);
    void (async () => {
      await ensureWasmInit();
      if (!current()) return;
      // Opt-in: skip Grin key registration entirely when the backend advertises
      // no Grin relay (permissive on unknown/legacy caps).
      if (!capAllowsGrin(await loadCapabilities(api)) || !current()) return;
      try {
        // Register the CANONICAL bech32 slatepack address under the grin key so
        // username→address discovery AND the address→npub/user lookup
        // (find_user_by_grin_address WHERE public_key = addr) match. buildKeysList
        // stored @smirk/core's custom-derived hex at auth (the wrong value), so
        // re-register the canonical address here (idempotent UPSERT).
        //
        // v3 has no seed-only "recovery" step: POST /wallet/grin/scan already IS
        // recovery (rewind_hash rewinds the whole UTXO set), so balance and
        // spendable inputs are recovered on every fetch. No output store to seed.
        const canonical = canonicalGrinSlatepackAddress(mnemonic);
        const res = await api.registerKey('grin', canonical);
        if (!current()) return;
        if (res.error && res.status !== 404) {
          console.warn('[smirk-popup] register canonical grin key rejected:', res.error);
        }
      } catch (e) {
        console.warn('[smirk-popup] register canonical grin key threw:', e);
      }
    })();
  }, [walletState, session?.bootstrap?.userId]);

  // Auto-link the PRIMARY (account-0) Nostr identity once the user has claimed a
  // handle but hasn't linked yet, so `<handle>@<domain>` resolves and the verified
  // kind-0 profile publishes without a manual Settings step. This is the "claiming a
  // name should just work on Nostr" path, and it also back-fills existing users who
  // claimed a handle before linking existed. Gated on a fresh unlock (the NIP-98 link
  // must be signed with the seed) + auth; idempotent: a no-op once `nostrPubkey` is
  // set. linkPrimaryNostrIdentity both links and publishes the profile.
  useEffect(() => {
    if (walletState?.kind !== 'unlocked' || !nostrKeySource(walletState.wallet)) return;
    if (!session?.bootstrap?.userId || !api.getAccessToken()) return;
    void (async () => {
      try {
        const me = await api.getMe();
        if (!me.data?.username || me.data.nostrPubkey) return;
        // ASK before linking: publishing the username->npub mapping is public and
        // binds this account's main identity to the handle, so it must be the user's
        // choice, not a silent back-fill on upgrade. Respect a prior "Not now".
        const declined = await chrome.storage.local.get(NOSTR_LINK_DECLINED_KEY);
        if (declined[NOSTR_LINK_DECLINED_KEY]) return;
        setNostrLinkPrompt(me.data.username);
      } catch {
        /* non-fatal: the user can always Link in Settings → Nostr identities */
      }
    })();
  }, [walletState, session?.bootstrap?.userId]);

  // Fetch the claimed handle to surface as the primary identity. Independent of the
  // seed (no mnemonic needed), so it populates on a warm resume too.
  useEffect(() => {
    if (walletState?.kind !== 'unlocked' || !session?.bootstrap?.userId || !api.getAccessToken()) {
      setSmirkHandle(null);
      return;
    }
    let stale = false;
    void api.getMe().then((me) => {
      if (!stale && me.data?.username) setSmirkHandle(`${me.data.username}@${instanceHomeDomain()}`);
    });
    return () => {
      stale = true;
    };
  }, [walletState, session?.bootstrap?.userId]);

  // Consent handlers for the Nostr-link banner.
  const confirmNostrLink = async () => {
    setNostrLinkPrompt(null);
    if (walletState?.kind !== 'unlocked') return;
    try {
      await linkPrimaryNostrIdentity(walletState.wallet);
    } catch {
      /* non-fatal: Settings → Nostr identities still offers Link */
    }
  };
  const declineNostrLink = () => {
    setNostrLinkPrompt(null);
    void chrome.storage.local.set({ [NOSTR_LINK_DECLINED_KEY]: true });
  };

  // Apply persisted theme on boot and whenever it changes. Subscribing
  // here (not inside a deep child) means the theme swaps cleanly even
  // when no tab is rendering: e.g. the Settings picker changes the
  // theme while Home is mounted, the picker doesn't have to know
  // about every other tab.
  useEffect(() => {
    const apply = (themeId: string) => {
      applyTheme(getTheme(themeId) ?? defaultTheme);
    };
    void store.load().then((s) => apply(s.ui.theme ?? 'default'));
    return store.subscribe((s) => apply(s.ui.theme ?? 'default'));
  }, []);

  // Manual refresh and background polling share the same owner and ordering.
  const refreshGrinInbox = async () => {
    if (!inboxWallet || !inboxUser) return;
    await inboxOwner.refresh(async () => {
      const sess = await store.load();
      inboxOwner.current();
      const capabilities = await loadCapabilities(api);
      inboxOwner.current();
      const grinHidden = (sess.ui.hiddenAssets ?? []).includes('grin')
        || restoreContextRef.current?.skippedAssets.includes('grin') === true;
      return Promise.all([
        grinHidden || !capAllowsGrin(capabilities)
          ? { items: [], loading: false, error: null }
          : fetchGrinInbox(inboxUser, inboxWallet, inboxOwner).catch(() =>
              ({ items: [], loading: false, error: 'Could not check Grin. Refresh to retry.' })),
        capHasTips(capabilities)
          ? fetchTipInbox(inboxWallet, inboxOwner, inboxUser)
          : { tips: [], error: null },
      ]);
    });
  };
  useEffect(() => {
    if (!inboxOwner.active() || session?.error) return;
    return startBackgroundPoll(api, refreshGrinInbox, 30000, { immediate: true });
  }, [inboxOwner, session?.error]);

  // Auto-poll while a chain is mid-scan. We don't want a chatty poll
  // for normal idle state (the chain advances every ~2 min for XMR/WOW,
  // not worth hammering for steady-state). Activates only when at
  // least one asset reports an in-flight `scanProgress`, then ticks
  // every 8 s so the progress bar visibly moves.
  useEffect(() => {
    if (
      walletState?.kind !== 'unlocked' ||
      !session ||
      session.refreshing ||
      !session.balances
    ) {
      return undefined;
    }
    const anyScanning = (Object.values(session.balances) as Array<{ scanProgress?: unknown }>).some(
      (b) => b.scanProgress !== undefined,
    );
    if (!anyScanning) return undefined;

    return startBackgroundPoll(
      api,
      () => refreshBalances(walletState.wallet, session.bootstrap),
      8000,
    );
  }, [walletState, session]);

  // Steady-state background refresh: keep balances live while the popup is open
  // and visible, and give the freshness cue real successes/failures to track.
  // Coordinated with the 8s scan poll above so the two never double-fetch:
  //   - skips entirely while any chain is scanning (the scan poll owns that
  //     window at its faster cadence), and
  //   - the effect early-returns on `session.refreshing`, so no interval exists
  //     while a refresh is already in flight (this and the scan poll both tear
  //     down + rebuild on every `session` change, refreshing included).
  // Deliberately does NOT stop on `session.error`: a persistent outage must keep
  // retrying so the cue escalates and then recovers on its own.
  useEffect(() => {
    if (
      walletState?.kind !== 'unlocked' ||
      !session?.bootstrap?.userId ||
      session.refreshing ||
      !session.balances
    ) {
      return undefined;
    }
    const anyScanning = (Object.values(session.balances) as Array<{ scanProgress?: unknown }>).some(
      (b) => b.scanProgress !== undefined,
    );
    if (anyScanning) return undefined; // the 8s scan poll owns this window

    return startBackgroundPoll(
      api,
      () => {
        // Don't poll a backgrounded popout; only refresh what the user can see.
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        void refreshBalances(walletState.wallet, session.bootstrap);
      },
      BACKGROUND_REFRESH_MS,
    );
  }, [walletState, session]);

  // Refresh on regained focus/visibility: a popup is usually reopened rather
  // than left open, so a possibly-stale number should snap fresh the instant the
  // user looks at it. Debounced against the periodic loop (and reopen flurries)
  // via `FOCUS_REFRESH_MIN_GAP_MS`; skips when a refresh is already in flight so
  // it can't stack on top of the loop.
  useEffect(() => {
    if (walletState?.kind !== 'unlocked' || !session?.bootstrap?.userId || !session.balances) {
      return undefined;
    }
    const wallet = walletState.wallet;
    const bootstrap = session.bootstrap;
    const maybeRefresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (session.refreshing) return;
      const last = session.refreshedAt ? session.refreshedAt.getTime() : 0;
      if (Date.now() - last < FOCUS_REFRESH_MIN_GAP_MS) return;
      void refreshBalances(wallet, bootstrap);
    };
    document.addEventListener('visibilitychange', maybeRefresh);
    window.addEventListener('focus', maybeRefresh);
    return () => {
      document.removeEventListener('visibilitychange', maybeRefresh);
      window.removeEventListener('focus', maybeRefresh);
    };
  }, [walletState, session]);

  // Whenever we land in the `unlocked` state without an active session,
  // bootstrap auth + fetch balances. This covers both the
  // password-unlock path and the fresh-create path.
  useEffect(() => {
    if (walletState?.kind === 'unlocked' && !session && backendSelectionResolved && !restoreReview) {
      void startSession(walletState.wallet);
    }
    // Drop the session when the wallet leaves the unlocked state.
    if (walletState?.kind !== 'unlocked' && session) {
      api.setAccessToken(null);
      setSession(null);
    }
  }, [walletState, session, backendSelectionResolved, restoreReview]);

  // Native settlement outlives the route. On startup reattach only authenticated
  // executable orders in the current wallet. File previews never enter this list.
  useEffect(() => {
    if (!IS_DESKTOP || walletState?.kind !== 'unlocked' || !backendSelectionResolved || restoreReview) return;
    const reader = eigenCheckpointReader(walletKeystore, walletState.wallet);
    if (!reader) return;
    const scope = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scan = async () => {
      const failures = await resumeSavedOrders(reader, scope.signal).catch(() => 1);
      if (scope.signal.aborted) return;
      timer = setTimeout(scan, failures ? 30_000 : 120_000);
    };
    void scan();
    return () => { scope.abort(); clearTimeout(timer); };
  }, [walletState?.kind === 'unlocked' ? walletState.wallet : null, backendSelectionResolved, restoreReview]);

  // Mirror the unlocked wallet's public material into a shared
  // `chrome.storage.local` cache so the background SW can answer
  // dapp `getPublicKeys` / `getAddresses` calls without holding
  // any secret state. Cleared on every transition out of unlocked.
  // The auto-lock minutes are stamped into `sessionExpiresAtMs` so
  // the SW provider can detect "session expired while popup was
  // closed" without IPC (Finding 13).
  useEffect(() => {
    if (walletState?.kind === 'unlocked') {
      let active = true;
      void Promise.all([store.load(), ensureWasmInit()]).then(async ([s]) => {
        if (!active || walletKeystore.getUnlocked() !== walletState.wallet) return;
        await writeDappPublicCache(dappPublicCacheFor(walletState.wallet, s.ui.autoLockMinutes ?? 0));
      }).catch(async () => { if (active) await clearDappPublicCache(); });
      return () => { active = false; };
    } else if (walletState) {
      void clearDappPublicCache();
    }
  }, [walletState]);

  /**
   * Stop the background DM poller.
   *
   * The watcher re-arms its own alarm across service-worker restarts, so without
   * an explicit clear it keeps announcing the user's npub to the relay every few
   * minutes after lock, after a backend switch, and after "Forget this wallet".
   * The watcher also checks its own preconditions before each poll, so this is
   * belt-and-braces: it stops the beacon at the moment of the user's action
   * rather than at the next tick. Best-effort by design, a missing background
   * page must never block locking.
   */
  const stopDmWatch = async () => {
    await chrome.runtime.sendMessage({ type: 'DM_WATCH_CLEAR' }).catch(() => {});
  };

  // walletState.kind === 'unlocked'
  const lockHandler = async () => {
    clearInbox();
    sessionStartEpoch.current++;
    clearRestoreContext();
    try {
      try {
        await lockWalletContexts(walletKeystore, sessionStorage);
      } finally {
        await clearSessionCache();
      }
      await clearBootstrapCache();
      await clearDappPublicCache();
      await stopDmWatch();
    } finally {
      await refresh();
    }
  };
  // One grace-period deadline applies to popup, pop-out and worker wake.
  // Restoring or using the wallet never silently renews that deadline.
  useEffect(() => {
    if (walletState?.kind !== 'unlocked') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const expiry = walletState.wallet.sessionExpiresAtMs;
      if (cancelled || expiry === undefined) return;
      timer = setTimeout(() => void lockHandler(), Math.max(0, expiry - Date.now()));
    };
    arm();
    // A deliberate Settings change may replace or remove the deadline.
    const unsubscribe = IS_DESKTOP ? () => {} : sessionStorage.subscribe((key) => {
      if (key !== SESSION_CACHE_KEY) return;
      void sessionStorage.get<{ expiresAtMs?: number }>(key).then((entry) => {
        if (cancelled) return;
        if (typeof entry?.expiresAtMs === 'number' && Number.isFinite(entry.expiresAtMs)) {
          walletState.wallet.sessionExpiresAtMs = entry.expiresAtMs;
        } else {
          delete walletState.wallet.sessionExpiresAtMs;
        }
        arm();
      });
    });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [walletState?.kind === 'unlocked' ? walletState.wallet : null]);


  useEffect(() => {
    if (!IS_DESKTOP || walletState?.kind !== 'unlocked') return;
    const wallet = walletState.wallet;
    const startedAt = Date.now();
    let current = true;
    let stop: (() => void) | undefined;
    let minutes = 0;
    let observed = false;
    const unsubscribe = store.subscribe(state => {
      observed = true;
      minutes = state.ui.autoLockMinutes;
    });
    void store.load().then(state => {
      if (!current) return;
      if (!observed) minutes = state.ui.autoLockMinutes;
      stop = watchDesktopAutoLock({
        target: window,
        startedAt,
        minutes: () => minutes,
        appFocused: desktopAppFocused,
        lock: () => {
          if (walletStateRef.current?.kind === 'unlocked' && walletStateRef.current.wallet === wallet) {
            void lockHandler();
          }
        },
      });
    }).catch(() => { if (current) void lockHandler(); });
    return () => {
      current = false;
      unsubscribe();
      stop?.();
    };
  }, [walletState?.kind === 'unlocked' ? walletState.wallet : null]);

  if (!walletState && walletStartupError) {
    return (
      <div role="alert" style={{ padding: '40px 16px', textAlign: 'center' }}>
        <p>{walletStartupError}</p>
        <p>Close and reopen Smirk. If this continues, contact support.</p>
      </div>
    );
  }

  if (!walletState) {
    return (
      <div style={{ padding: '40px 16px', textAlign: 'center', opacity: 0.6 }}>
        Loading…
      </div>
    );
  }

  if (walletState.kind === 'empty' && needsMigration) {
    return (
      <MigrationWizard
        dogeMiningImageUrl={chrome.runtime.getURL('doge-mining.webp')}
        onMigrate={async (password) => {
          // Decrypt the v0.2 seed + re-seal into the v0.3 keystore (the crash-
          // safe commit point). Throws on a wrong password (wizard retries).
          const wallet = await migrateLegacyWallet(walletKeystore, storage, password);
          const minutes = (await store.load()).ui.autoLockMinutes ?? 0;
          await writeSessionCache(wallet, minutes);
          // Bootstrap auth; the backend re-points the existing user by
          // seed_fingerprint (derivation rotation), preserving the @handle.
          // Everything from here is post-commit. migrateLegacyWallet has already
          // resealed the seed into the v0.3 keystore, which core/src/migration.ts
          // documents as the crash-safe commit point. What follows is network:
          // bootstrap does PoW and registers, popup-resident, on whatever
          // connection the user has.
          //
          // Letting those throw surfaced 'Upgrade failed. Try again.' over a
          // migration that had SUCCEEDED, and retrying could not help: the
          // legacy blob is gone from the wizard's point of view and the keystore
          // already exists, so the user was told to redo something already done,
          // on the one screen standing between them and their money.
          try {
          const bootstrap = await bootstrapAuthInExtension(api, wallet);
          const token = api.getAccessToken();
          if (token) {
            await writeBootstrapCache({
              fingerprint: wallet.fingerprint,
              backendUrl: api.getBaseUrl(),
              accessToken: token,
              bootstrap,
            });
          }
          // Link the NEW seed-derived Nostr identity (v0.2 had none) to the
          // re-pointed user. Idempotent: a 409 (already linked) is fine.
          try {
            if (wallet.mnemonic) {
              await api.linkNostr(deriveNostrIdentity(wallet.mnemonic, 0));
            }
          } catch (e) {
            console.warn('[smirk] linkNostr during migration failed', e);
          }
          // Sweep legacy m/44' BTC/LTC funds to the new m/84' addresses, then
          // report what actually happened. The done screen used to assert
          // "Funds swept" regardless of outcome; it now says only what is true.
          // The pre-v3 CryptoNote derivation cohort. v0.3 derives v3 keys
          // unconditionally (keystore.ts), so a wallet written with
          // derivationVersion 1 or 2 has XMR/WOW at an address this wallet does
          // not watch, and there is no in-app sweep for it. Saying nothing while
          // the wizard promises "same seed, same funds" is how someone concludes
          // their Monero is gone. `assessLegacyCleanupSafety` can live-probe
          // those addresses but has never been wired up; flagging the cohort is
          // the honest minimum until it is.
          const legacyBlob = await storage.get<{ derivationVersion?: 1 | 2 | 3 }>(
            LEGACY_WALLET_KEY,
          );
          const preV3 =
            legacyBlob?.derivationVersion === 1 || legacyBlob?.derivationVersion === 2;

          const sweep = await convergeLegacySweepOnce(wallet);
          const moved = (['btc', 'ltc'] as const).filter(
            (a) => sweep[a]?.status === 'swept',
          );
          const cohortNote = preV3
            ? ' Your old wallet used an earlier Monero/Wownero key derivation, so any XMR, WOW or Grin it held sits at a different address that this wallet does not watch. Your seed still controls it. Keep your old wallet until you have moved those funds.'
            : '';
          if (sweep.errored) {
            return `Your old BTC/LTC funds could not be moved just yet; the wallet will retry automatically.${cohortNote}`;
          }
          if (moved.length) {
            return `Funds swept to your new ${moved.map((a) => a.toUpperCase()).join(' and ')} address${moved.length > 1 ? 'es' : ''}.${cohortNote}`;
          }
          if (sweep.btc?.status === 'already-swept' || sweep.ltc?.status === 'already-swept') {
            return `Your old BTC/LTC funds were already moved across.${cohortNote}`;
          }
          return `No old BTC/LTC funds needed moving.${cohortNote}`;
          } catch (e) {
            // Degrade, do not fail. The upgrade is durable; sign-in is not, and
            // the unlocked shell re-runs bootstrap on its own.
            console.warn('[migration] post-upgrade sign-in failed; will retry', e);
            return 'Wallet upgraded. We could not sign you in just yet, so some balances may be missing until the next try.';
          }
        }}
        onDone={refresh}
      />
    );
  }

  if (walletState.kind === 'empty' && !onboardingConnectionReady) {
    const directChoiceKey = 'smirk.onboarding.direct-connection.v1';
    return (
      <WalletGateLayout>
        <OnboardingConnection
          controller={getPrivateTransportController()}
          startup={getDesktopTransportStartup()}
          readDirectChoice={async () => (await storage.get(directChoiceKey)) === true}
          rememberDirectChoice={() => storage.set(directChoiceKey, true)}
          onContinue={() => setOnboardingConnectionReady(true)}
        />
      </WalletGateLayout>
    );
  }

  if (walletState.kind === 'empty') {
    return (
      <WalletGateLayout>
      <OnboardingWizard
        extensionWelcome={!IS_DESKTOP}
        desktopLinkAction={!IS_DESKTOP && <StartDesktopLink assertEmpty={async () => {
          if ((await walletKeystore.getState()).kind !== 'empty' || await detectLegacyWallet(storage))
            throw new DesktopLinkSetupError('This browser profile already has a wallet. Pair Desktop in a new browser profile.');
          for (const key of ['smirk_native_settlement_quarantine_v1', 'smirk_follower_recovery_only_v1']) {
            if ((await storage.readPresence?.(key))?.present !== false) throw new DesktopLinkSetupError('Finish wallet recovery before pairing Desktop.');
          }
        }} />}
        welcomeFooter={<><EigenRegtestPanel /><PortableFollowerRecoveryLink /></>}
        // Creating a wallet shows a phrase the user must save, which usually
        // means leaving this window; the action popup is destroyed on blur and
        // the phrase goes with it, and pressing create again mints a different
        // one. So in the popup, create hands off to a tab. Import is unaffected:
        // the phrase already exists and losing the screen costs only retyping.
        onRequestDurableSurface={
          canHostOnboarding()
            ? undefined
            : () => {
                void openOnboardingTab().then(() => window.close());
              }
        }
        onBegin={() => { if (backendSelectionResolved && !onboardingSelectionBusy.current) setOnboardingBegun(true); }}
        generateMnemonic={generateMnemonicPhrase}
        isValidMnemonic={isValidMnemonic}
        dogeMiningImageUrl={chrome.runtime.getURL('doge-mining.webp')}
        backendPicker={{
          probe: probeBackend,
          // Pre-wallet: no session/JWT yet, so just persist the choice + re-point
          // this context. The subsequent create/import bootstraps against it.
          onUse: async (info) => {
            if (!backendSelectionResolved || onboardingSelectionBusy.current) {
              throw new Error('Wait for the saved server selection to be verified.');
            }
            onboardingSelectionBusy.current = true;
            let selected = false;
            setBackendSelectionResolved(false);
            try {
              await onboardingWork.current.select(() => selectOnboardingBackend(info, {
                write: (config) => writeBackendConfig(storage, config),
                apply: applyBackendConfig,
                now: Date.now,
                invalidatePolicy: () => {
                  advanceBackendGeneration();
                  setRegPlan(null);
                  setOnboardingCapabilities(undefined);
                  setRegStatus('checking');
                  setOnboardingBegun(false);
                  setCapsRetryNonce((nonce) => nonce + 1);
                },
              }));
              selected = true;
            } finally {
              setOnboardingBackend((current) => currentOnboardingBackend(api, DEFAULT_BACKEND.url, selected ? info : current));
              onboardingSelectionBusy.current = false;
              setBackendSelectionResolved(true);
            }
          },
          ...(onboardingBackend ? { current: onboardingBackend } : {}),
          selectionResolved: backendSelectionResolved,
          selectionLocked: onboardingSelectionLocked,
          ...(backendSelectionError ? { selectionError: backendSelectionError } : {}),
          onRetrySelection: () => {
            if (onboardingSelectionLocked || onboardingSelectionBusy.current) return;
            advanceBackendGeneration();
            setRegPlan(null);
            setOnboardingCapabilities(undefined);
            setRegStatus('checking');
            setOnboardingBegun(false);
            setBackendSelectionResolved(false);
            setSelectionRetryNonce((nonce) => nonce + 1);
          },
          communityServers: COMMUNITY_SERVERS,
          defaultUrl: DEFAULT_BACKEND.url,
        }}
        {...(regPlan ? { registration: regPlan } : {})}
        {...(onboardingCapabilities ? { restorePolicy: onboardingImportPolicy(onboardingCapabilities) } : {})}
        registrationResolved={regStatus === 'ready'}
        registrationChecking={regStatus === 'checking'}
        onRetryRegistration={() => {
          if (regStatus !== 'failed') return;
          setRegStatus('checking');
          setCapsRetryNonce((n) => n + 1);
        }}
        payment={{
          // Create the wallet (once) + mint an invoice bound to its BTC key.
          // The SAME wallet + invoice are read back by `poll`.
          begin: async (mnemonic, password, _inviteCode, intent = { kind: 'create' }) => {
            if (!backendSelectionResolved) throw new Error('Verify the saved server selection before continuing.');
            const pendingCreate = await prepareOnboarding(mnemonic, intent);
            paymentIntentRef.current = intent;
            const scope = beginOnboardingWork();
            setOnboardingSelectionLocked(true);
            // Reuse only if it is the SAME seed. The ref survives a PaymentStep
            // remount, which is what it is for, but it also survived the user
            // going back and generating or importing a different phrase. Reusing
            // on mere presence then sealed the keystore under the FIRST seed
            // while the wizard had just shown them a second one, so the phrase
            // they wrote down would not open the wallet they were paying to
            // create, and they would not find out until they needed it.
            // Reusable only when the SEED matches AND the password has not changed.
            // Matching on the fingerprint alone let a user who went Back and retyped
            // a different password finish onboarding with the keystore still sealed
            // under the first one: the same permanent "invalid password" this
            // release exists to fix, in the one path where the user has already
            // paid. Anything not provably identical goes through the helper, which
            // is the single place that reconciles a password against an existing seal.
            const wantedFingerprint = computeSeedFingerprint(mnemonic);
            const cached = paymentWalletRef.current;
            const reusable =
              cached &&
              cached.fingerprint === wantedFingerprint &&
              paymentPasswordRef.current === password;
            const wallet = reusable
              ? cached
              : await withLocalWalletMode(() => openOrCreateOnboardingWallet(walletKeystore, mnemonic, password));
            assertOnboardingWorkScope(scope);
            paymentPasswordRef.current = password;
            paymentWalletRef.current = wallet;
            const minutes = (await store.load()).ui.autoLockMinutes ?? 0;
            assertOnboardingWorkScope(scope);
            await writeSessionCache(wallet, minutes);
            assertOnboardingWorkScope(scope);
            // Reuse an invoice already minted this session (a PaymentStep remount
            // must not mint a second one and strand the first: F8). The refs
            // persist across the remount; on a full popup close the wizard isn't
            // shown again (keystore now exists) so bootstrap resumes instead.
            if (paymentInvoiceRef.current && paymentInvoiceDetailsRef.current) {
              return paymentInvoiceDetailsRef.current;
            }
            const btcPub = bytesToHex(wallet.keys.btc.publicKey);
            // The invoice is redeemable only at the backend that mints it.
            const mintedAt = scope.url;
            const inv = await api.createPaymentInvoice(btcPub);
            if (inv.data) {
              await retainOnboardingInvoice(scope, () => setPendingRegistrationInvoice(wallet.fingerprint, mintedAt, inv.data!.invoiceId));
            }
            assertOnboardingWorkScope(scope);
            if (inv.error || !inv.data) {
              // Already registered on this backend (a re-import): no payment
              // needed: the gate is bypassed server-side. Register directly.
              if (/already registered/i.test(inv.error ?? '')) {
                const b = await bootstrapAuthInExtension(api, wallet, undefined, { onboardingIntent: paymentIntentRef.current, ...(pendingCreate ? { creationBirthday: pendingCreate.createdAt } : {}) });
                await finishOnboardRegister(wallet, b, scope, paymentIntentRef.current);
                return { alreadyRegistered: true as const };
              }
              throw new Error(inv.error ?? 'Could not create a payment invoice.');
            }
            paymentInvoiceRef.current = inv.data.invoiceId;
            const details = {
              payTo: inv.data.payTo,
              amount: inv.data.amount,
              currency: inv.data.currency,
            };
            paymentInvoiceDetailsRef.current = details;
            return details;
          },
          // One register attempt with a FRESH signature. `pending` => keep
          // polling; `done` => registered (backend consumed the settled invoice).
          poll: async (attempt, inviteCode) => {
            if (!backendSelectionResolved) throw new Error('Verify the saved server selection before continuing.');
            const scope = beginOnboardingWork();
            const wallet = paymentWalletRef.current;
            const invoiceId = paymentInvoiceRef.current;
            if (!wallet || !invoiceId) {
              throw new Error('Payment session lost. Please restart onboarding.');
            }
            try {
              const pendingCreate = paymentIntentRef.current.kind === 'create'
                ? await readPendingCreate(storage, scope.url, wallet.fingerprint) : null;
              assertOnboardingWorkScope(scope);
              if (paymentIntentRef.current.kind === 'create' && !pendingCreate) throw new Error('The retained wallet creation record is missing. Review setup before retrying.');
              const onboardBootstrap = await bootstrapAuthInExtension(api, wallet, {
                paymentInvoiceId: invoiceId,
                ...(inviteCode ? { inviteCode } : {}),
                pollAttempt: attempt,
              }, { onboardingIntent: paymentIntentRef.current, ...(pendingCreate ? { creationBirthday: pendingCreate.createdAt } : {}) });
              await finishOnboardRegister(wallet, onboardBootstrap, scope, paymentIntentRef.current);
              return 'done';
            } catch (e) {
              assertOnboardingWorkScope(scope);
              if (e instanceof Error && e.message === PAYMENT_PENDING_SENTINEL) {
                return 'pending';
              }
              throw e;
            }
          },
        }}
        isReturningWallet={async (mnemonic) => {
          // Derive the seed's public keys transiently (no keystore write) and ask
          // the backend whether it's already registered here. Lets the wizard
          // skip the gate for a re-import (server bypasses gates for returning
          // wallets anyway). Any failure => treat as new (the gate applies).
          const scope = backendScope(api);
          try {
            const keys = deriveAllKeys(mnemonic, '', 3);
            const r = await api.checkRestore({
              fingerprint: computeSeedFingerprint(mnemonic),
              keys: [
                { asset: 'btc', publicKey: bytesToHex(keys.btc.publicKey) },
                { asset: 'ltc', publicKey: bytesToHex(keys.ltc.publicKey) },
                { asset: 'xmr', publicKey: bytesToHex(keys.xmr.publicSpendKey) },
                { asset: 'wow', publicKey: bytesToHex(keys.wow.publicSpendKey) },
                { asset: 'grin', publicKey: bytesToHex(keys.grin.publicKey) },
              ],
            });
            assertOnboardingWorkScope(scope);
            return r.data?.exists === true && r.data.keysValid === true;
          } catch {
            return false;
          }
        }}
        onComplete={async (mnemonic, password, gate, intent = { kind: 'create' }) => {
          if (!backendSelectionResolved) throw new Error('Verify the saved server selection before continuing.');
          const pendingCreate = await prepareOnboarding(mnemonic, intent);
          const scope = beginOnboardingWork();
          setOnboardingSelectionLocked(true);
          // Resume, re-seal, or refuse: never recreate blindly. createWallet is a
          // DURABLE write and everything after it is network (PoW, then
          // register), so a failure there leaves a keystore behind and the retry
          // arrives here with the user free to have changed their password or
          // their phrase in between. See `onboarding-keystore.ts` for the three
          // cases and why a keystore holding a different seed is never touched.
          const wallet = await withLocalWalletMode(() => openOrCreateOnboardingWallet(walletKeystore, mnemonic, password));
          assertOnboardingWorkScope(scope);
          // Respect the user's stored auto-lock preference. For a brand-new
          // wallet this is normally `0` (immediate), so no session cache.
          const minutes = (await store.load()).ui.autoLockMinutes ?? 0;
          assertOnboardingWorkScope(scope);
          await writeSessionCache(wallet, minutes);
          assertOnboardingWorkScope(scope);
          // Bootstrap NOW (with any invite-gate credential) so the wizard's setup
          // step has a valid JWT for handle-reservation, and warm the bootstrap
          // cache so the unlocked-shell startSession effect skips a re-bootstrap.
          const onboardBootstrap = await bootstrapAuthInExtension(
            api,
            wallet,
            gate,
            { onboardingIntent: intent, ...(pendingCreate ? { creationBirthday: pendingCreate.createdAt } : {}) },
          );
          await finishOnboardRegister(wallet, onboardBootstrap, scope, intent);
          // An imported phrase may have funds at addresses earlier Smirk
          // versions used. Read-only, once per wallet; see legacy-funds.ts.
          if (intent.kind === 'create') void maybeAutoLegacyCheck(wallet);
        }}
        reserveSmirkName={async (handle) => {
          const scope=beginOnboardingWork();
          const owned=await reserveOnboardingHandle(api,handle,()=>assertOnboardingWorkScope(scope));
          setExistingIdentity(previous=>({...previous,smirkName:owned,linkedSocials:previous?.linkedSocials??[]}));
        }}
        setInjectEnabled={async (enabled) => {
          await setInjectDisabled(!enabled);
        }}
        {...(existingIdentity ? { existingIdentity } : {})}
        onFullyDone={refresh}
      />
      </WalletGateLayout>
    );
  }

  if (walletState.kind === 'locked') {
    return (
      <WalletGateLayout recovery={<PortableFollowerRecoveryLink />}>
      {ACTION_POPUP && <Button variant="secondary" onClick={() => openInTab()}>Open wallet in a tab</Button>}
      <LockScreen
        iconUrl={chrome.runtime.getURL('icons/icon-128.png')}
        onUnlock={async (password) => {
          if (new URL(window.location.href).searchParams.has('nativeIntent')) { await unlockNativeWallet(password); return; }
          const wallet = await walletKeystore.unlock(password);
          const minutes = (await store.load()).ui.autoLockMinutes ?? 0;
          await writeSessionCache(wallet, minutes);
          // Ordinary no-intent unlock keeps its existing cache and adoption path.
          await refresh();
        }}
      />
      </WalletGateLayout>
    );
  }

  if (!backendSelectionResolved) {
    return <div style={{ padding: 16 }}>
      <p role={backendSelectionError ? 'alert' : 'status'}>{backendSelectionError ?? 'Verifying the saved server selection on this device…'}</p>
      <p>No network requests have been started.</p>
      {backendSelectionError && <Button onClick={() => setSelectionRetryNonce(value => value + 1)}>Retry local selection check</Button>}
    </div>;
  }

  const handleRefresh = () =>
    // `session` is briefly an empty `{}` cast between the bootstrap kick-off
    // and the bootstrapAuth resolution (see `startSession`), so a truthiness
    // check on `session` alone is not enough. Guard on bootstrap.userId
    // being present too; otherwise `refreshBalances` derefs
    // `bootstrap.userId` inside `fetchAllBalances` and explodes with
    // "Cannot read properties of undefined (reading 'userId')".
    session?.bootstrap?.userId
      ? refreshBalances(walletState.wallet, session.bootstrap)
      : startSession(walletState.wallet);
  const onClaimTipHandler = async (item: Pick<InboxTipItem, 'tipId' | 'assetId' | 'claimKey'>) => {
    inboxOwner.current();
    if (!inboxUser || !inboxWallet) throw Error('Unlock the wallet to claim this tip.');
    const restore = restoreContextRef.current ?? undefined;
    if (restore) assertRestoreAssetReady(restore, api, item.assetId);
    const outcome = item.claimKey
      ? await claimPublicTip(inboxWallet, inboxUser, item.tipId, item.claimKey, restore, undefined, inboxOwner)
      : await claimSocialTip(inboxWallet, inboxUser, item.tipId, item.assetId, restore, inboxOwner);
    inboxOwner.current();
    if (!outcome.ok) throw new Error(outcome.error);
    inboxOwner.claimed(item.tipId, outcome.confirming === true);
    // Auto-unhide the asset if the user had hidden it. Claiming money
    // is an explicit "I want to see this" signal; leaving the swept
    // funds invisible because the user hid the asset weeks ago would
    // be confusing. They can re-hide from Settings if they prefer.
    await store.update((s) => {
      inboxOwner.current();
      if ((s.ui.hiddenAssets ?? []).includes(item.assetId)) {
        s.ui.hiddenAssets = withAssetVisibility(
          s.ui.hiddenAssets ?? [],
          item.assetId,
          true,
        );
      }
    });
    // Refresh balances so the swept funds appear in the asset row.
    if (inboxOwner.active() && session?.bootstrap) {
      void refreshBalances(inboxWallet, session.bootstrap);
    }
    return { confirming: outcome.confirming === true };
  };

  /**
   * Everything a session holds that belongs to one backend, dropped after a
   * switch (to another operator or back to the default) so the shell
   * re-bootstraps against the new one. Both ways into the backend picker use
   * it: Settings, and the bootstrap-error screen's escape. The escape used to
   * drop only the session, so a reset from there kept the previous operator's
   * DM watch armed and the dapp bridge's backend URL pointing at it.
   */
  const dropBackendSession = async () => {
    clearInbox();
    clearRestoreContext();
    setRestoreReview(null);
    // A session still starting against the previous backend stops here: its
    // sign-in, cache write and balance fetch would otherwise land on top of the
    // session the new backend is about to get.
    advanceBackendGeneration();
    // The JWT is per-backend; drop it + the caches + the session so the
    // unlocked-shell effect re-bootstraps against the new backend.
    api.setAccessToken(null);
    // Capabilities are per-backend too; drop the memoized copy so gating
    // re-evaluates against the new instance's advertisement.
    invalidateCapabilities();
    await clearBootstrapCache();
    // Its `backendUrl` names the backend the session was opened on; the dm
    // watcher and the dapp bridge's getBackend() read it.
    await clearDappPublicCache();
    // The watcher is pinned to the OLD instance's relay, so leaving it running
    // would keep beaconing this npub to a relay the user just navigated away
    // from. Messages re-arms it against the new one.
    await stopDmWatch();
    // Drop the balance snapshot too: it's keyed by the OLD backend, so the
    // re-bootstrap against the new instance must not paint stale cross-backend
    // numbers on first open.
    await clearBalanceSnapshot();
    // And the relay set, which is a module global that otherwise SURVIVES the
    // switch: the wallet would keep publishing DMs and payments to the previous
    // operator's relay while believing it had moved. Cleared here and
    // repopulated by the capabilities effect from the new instance's
    // advertisement.
    initSmirkMessaging({ publicRelays: [] });
    setSession(null);
    await refresh();
  };

  const openRestoreReview = async () => {
    setRestoreReviewError(null);
    setRestoreReviewPending(false);
    if (!backendSelectionResolved) {
      setSession(previous => previous ? { ...previous, error: 'Verify the saved server selection before reviewing restore choices.' } : previous);
      return;
    }
    const scope = backendScope(api);
    try {
      let retained: PendingImport | null = null;
      try { retained = await readPendingImport(storage, scope.url, walletState.wallet.fingerprint); }
      catch { setRestoreReviewError('Saved restore choices could not be read. Continuing explicitly replaces them with the choices below.'); }
      assertOnboardingWorkScope(scope);
      try {
        if (await readPendingCreate(storage, scope.url, walletState.wallet.fingerprint)) {
          setRestoreReviewError('Continuing replaces unfinished Create setup with the restore choices below.');
        }
      } catch { setRestoreReviewError('Saved Create setup could not be read. Continuing explicitly replaces it with the restore choices below.'); }
      assertOnboardingWorkScope(scope);
      setRestoreReview(retained?.intent ?? { kind: 'import', assets: { xmr: { kind: 'resume' }, wow: { kind: 'resume' }, grin: { kind: 'resume' } } });
      setRestoreReviewPolicy(undefined);
      const result = await api.getCapabilities();
      assertOnboardingWorkScope(scope);
      if (result.error || !result.data) throw new Error('Could not read this server’s restore policy. Retry the review.');
      setRestoreReviewPolicy(onboardingImportPolicy(result.data));
    } catch (error) {
      if (scope.current()) setRestoreReviewError(error instanceof Error ? error.message : 'Could not open restore review.');
    }
  };
  if (restoreReview) {
    return <div style={{ padding: 16, overflowY: 'auto', minWidth: 0, width: '100%', maxWidth: 640, margin: '0 auto', boxSizing: 'border-box' }}>
      <p style={{ fontSize: 12, overflowWrap: 'anywhere' }}>Selected server: {api.getBaseUrl()}</p>
      {restoreReviewError && <div role={restoreReviewPending ? 'status' : 'alert'} style={{ padding: 12, border: `1px solid var(--smirk-${restoreReviewPending ? 'warning' : 'negative'})`, borderRadius: 8, lineHeight: 1.5 }}>
        <strong style={{ color: `var(--smirk-${restoreReviewPending ? 'warning' : 'negative'})` }}>{restoreReviewPending ? 'Restoring Grin history' : 'Restore could not be completed'}</strong>
        <p style={{ margin: '4px 0 0' }}>{restoreReviewError}</p>
      </div>}
      {restoreReviewBusy ? <p role="status">Checking and retaining restore choices…</p> : <ImportRestore
        policy={restoreReviewPolicy} initial={restoreReview}
        onRetryPolicy={() => { void openRestoreReview(); }}
        onBack={() => { setSession(null); setRestoreReview(null); }}
        onContinue={intent => {
          if (intent.kind !== 'import') return;
          const reviewEpoch = ++sessionStartEpoch.current;
          const selected = backendScope(api);
          const scope: BackendScope = { url: selected.url, current: () => selected.current() && reviewEpoch === sessionStartEpoch.current };
          setRestoreReviewBusy(true);
          setRestoreReviewError(null);
          setRestoreReviewPending(false);
          void (async () => {
            try {
              await retainReviewedRestoreChoices({
                assertCurrent: () => assertOnboardingWorkScope(scope),
                preflight: async () => {
                  const grinRewindHash = intent.assets.grin.kind === 'resume'
                    ? await computeGrinRewindHash(walletState.wallet) : undefined;
                  assertOnboardingWorkScope(scope);
                  return preflightImport(api, { fingerprint: walletState.wallet.fingerprint, keys: buildKeysList(walletState.wallet) }, intent,
                    { verifyRetainedGrin: true, ...(grinRewindHash ? { grinRewindHash } : {}) });
                },
                persist: async () => {
                  let hasCreate = true;
                  try { hasCreate = (await readPendingCreate(storage, scope.url, walletState.wallet.fingerprint)) !== null; }
                  catch { /* Explicit review can replace malformed public setup metadata. */ }
                  assertOnboardingWorkScope(scope);
                  if (hasCreate) await replacePendingCreateWithImportAfterReview(storage, scope.url, walletState.wallet.fingerprint, intent);
                  else {
                    let hasRetained = true;
                    try { hasRetained = (await readPendingImport(storage, scope.url, walletState.wallet.fingerprint)) !== null; }
                    catch { /* The reviewed replacement validates and reads back its new record. */ }
                    assertOnboardingWorkScope(scope);
                    if (hasRetained) await replacePendingImportAfterReview(storage, scope.url, walletState.wallet.fingerprint, intent);
                    else await writePendingImport(storage, scope.url, walletState.wallet.fingerprint, intent);
                  }
                  assertOnboardingWorkScope(scope);
                },
                retirePrevious: clearRestoreContext,
              });
              setSession(null);
              assertOnboardingWorkScope(scope);
              await startSession(walletState.wallet);
              if (selected.current()) setRestoreReview(null);
            } catch (error) {
              if (scope.current()) {
                const notice = restoreReviewNotice(error);
                setRestoreReviewError(notice.message);
                setRestoreReviewPending(notice.pending);
              }
            } finally { if (selected.current()) setRestoreReviewBusy(false); }
          })();
        }}
      />}
    </div>;
  }

  // Render a "Setting up wallet…" placeholder only while we have
  // NOTHING to show: no balance snapshot, no live data. If a
  // snapshot is in `session.balances` (the typical case after the
  // first successful bootstrap), render the Home tab with stale
  // numbers + the refreshing-spinner header so users don't see the
  // doge on every unlock; they only see it during a cold start.
  //
  // Bootstrap-dependent effects (tip inbox, etc.) already guard on
  // `session.bootstrap.userId` being non-empty (search for the
  // identical guard in this file). The snapshot path stamps
  // `userId: ''` as a placeholder for exactly that reason.
  if (!session?.balances) {
    // A failed bootstrap must surface its error + a retry, NOT sit forever on the
    // "Setting up wallet…" placeholder (which reads as an infinite hang).
    if (session?.error) {
      // Backend picker, reached from the error screen. Switching clears the
      // failed session so bootstrap re-runs against the new backend; Back
      // returns to the error rather than a blank tab.
      if (bootstrapBackendEscape) {
        return (
          <BackendRoute
            onSwitched={async () => {
              setBootstrapBackendEscape(false);
              await dropBackendSession();
            }}
            onBack={() => setBootstrapBackendEscape(false)}
          />
        );
      }
      // A missing mnemonic is not transient and retrying cannot fix it: the
      // warm-restore session cache drops the mnemonic by design, and
      // npub-native sign-in needs it to sign the NIP-98 register event. Only a
      // real unlock puts it back. Without that button this screen is a dead
      // end, because it replaces the whole UI and nothing on it reaches the
      // unlock prompt.
      const needsMnemonic = /unlocked mnemonic/i.test(session.error);
      return (
        <BootstrapErrorScreen
          message={session.error}
          onRetry={() => setSession(null)}
          onSwitchBackend={() => setBootstrapBackendEscape(true)}
          onReviewRestore={() => { void openRestoreReview(); }}
          onUnlock={
            needsMnemonic
              ? () => {
                  // Lock first, then drop the failed session: locking alone
                  // leaves the error on screen, clearing alone re-runs the same
                  // failing bootstrap.
                  void lockHandler().then(() => setSession(null));
                }
              : undefined
          }
        />
      );
    }
    return (
      <BootstrappingPlaceholder
        transport={IS_DESKTOP ? getPrivateTransportController() : undefined}
        dogeImageUrl={chrome.runtime.getURL('doge-mining.webp')}
      />
    );
  }

  // New trades opened from the action popup hand off to a persistent wallet tab.
  const nativeEntry = readNativeSwapEntry({ persistent: true,
    fullUnlock: walletState.wallet.seed instanceof Uint8Array && walletState.wallet.seed.length === 64,
    hasRetainedSession: nativeManager !== null, draft: nativeDraft });
  const resume = !activeWindow && !nativeManager && savedReminder?.scope === activeWindowScope ? savedReminder?.marker : null;
  const legacy = !activeWindow && !nativeManager && scope && legacyMarker?.fingerprint === scope.fingerprint ? legacyMarker : null;
  const activity = peerActivity?.scope === activeWindowScope ? peerActivity?.summary : null;
  const activeSwapLink = (activeWindow || activeWindowError || resume || legacy) && <div class="swap-activity">
    {(activity || resume) && <div><strong>BasicSwap · {activity?.pair ?? resume?.pair.toUpperCase().replace('-', '/')}</strong>
      {activity?.terms && <div>{activity.terms}</div>}
      <div>{activity?.status ?? (resume?.recoverable ? 'Saved recovery available' : 'Previous offer session')}</div>
      {activity?.deadline && <SwapDeadline {...activity.deadline} />}
      {!activity && resume?.expires && <SwapDeadline label="Recorded deadline" seconds={resume.expires} />}
    </div>}
    {activeWindow && <button data-testid="view-active-swap" onClick={() => {
      setActiveWindowError('');
      void openActiveWindow().catch(() => setActiveWindowError('Could not open the active swap. Review Saved swaps to continue.'));
    }}>View active swap</button>}
    {resume && <><button data-testid="resume-saved-swap" onClick={() => {
      patchNativeDraft(scope, {field:'pair', value:resume.pair});
      void router.navigate(resume.recoverable ? 'swap/native/saved' : 'swap/native/browse');
    }}>{resume.recoverable ? 'Resume swap' : 'Return to swap offers'}</button>{resume.funded && <p>Your coin may still be locked in this swap.</p>}</>}
    {legacy && <div data-testid="legacy-swap-reminder">
      <p>Your previous wallet version recorded an unfinished {legacy.pair.toUpperCase().replace('-', '/')} swap.
        {legacy.funded ? ' Your coin may still be locked.' : ''} Select the backend you used for this swap.</p>
      {legacy.supportedPair && <button data-testid="review-legacy-swap" onClick={() => {
        const current = nativeScopeNow();
        if (!legacy.supportedPair || !scope || !current || !sameNativeDraftScope(scope, current) ||
            walletStateRef.current?.kind !== 'unlocked' || current.fingerprint !== legacy.fingerprint) return;
        patchNativeDraft(scope, {field:'pair', value:legacy.supportedPair});
        void router.navigate('swap/native/saved');
      }}>Review saved swaps</button>}
      <button data-testid="dismiss-legacy-swap" onClick={() => {
        try { dismissLegacySwapReminder(localStorage, legacy); setLegacyMarker(null); }
        catch { setActiveWindowError('Could not save your reminder preference.'); }
      }}>Dismiss reminder</button>
    </div>}
    {activeWindowError && <p role="status">{activeWindowError}</p>}
  </div>;
  return (
    <StateProvider store={store} router={router}>
      {IS_DESKTOP && <DeskPublisher wallet={walletState.wallet} session={session}
        swap={!!(activeSwapLink || nativeManager || restoreReview)} />}
      <SocialPayProvider enabled={capHasTips(caps)} key={walletState.wallet.fingerprint + ':' + api.getBaseUrl()}>
      <AppShell
        layout={ACTION_POPUP ? 'popup' : 'auto'}
        onPopOut={() => openPopOut(walletState?.kind === 'unlocked' ? walletState.wallet : undefined)}
        {...(IS_DESKTOP || canHostOnboarding()
          ? {}
          : {
              onOpenInTab: () =>
                openInTab(walletState?.kind === 'unlocked' ? walletState.wallet : undefined),
            })}
        onLock={() => void lockHandler()}
        brand={{
          label: 'Smirk Wallet',
          iconUrl: chrome.runtime.getURL('icons/favicon-16.png'),
        }}
        tabBadges={{ inbox: grinInbox.items.length + inboxTips.filter((t) => !t.confirming).length }}
        identityControl={
          session && !session.error ? <HeaderIdentitySwitcher wallet={walletState.wallet} /> : null
        }
        headerActions={
          session && !session.error ? (
            <RefreshIconButton
              busy={session.refreshing}
              onClick={() => void handleRefresh()}
            />
          ) : null
        }
        routes={{
          home: (
            <><HomeRouter basicSwap={activeSwapLink}
              onLock={lockHandler}
              wallet={walletState.wallet}
              session={session}
              caps={caps}
              restoreContext={restoreContextRef.current}
              onReviewRestore={() => { void openRestoreReview(); }}
              tips={inboxTips}
              onRefresh={handleRefresh}
              nostrLinkPrompt={nostrLinkPrompt}
              confirmNostrLink={confirmNostrLink}
              declineNostrLink={declineNostrLink}
              smirkHandle={smirkHandle}
              onTipClaim={async (tipId, assetId) => {
                try {
                  const outcome = await inboxOwner.claims.run(tipId, () => onClaimTipHandler({ tipId, assetId }));
                  return { ok: true, confirming: outcome.confirming };
                } catch (e) {
                  return {
                    ok: false,
                    error: e instanceof Error ? e.message : 'Claim failed',
                  };
                }
              }}
            /></>
          ),
          swap: <SwapRouter activeSwapLink={activeSwapLink} wallet={walletState.wallet} session={session} restoreContext={restoreContextRef.current}
            {...(nativeEntry ? { onOpenPeerToPeer: openNativeView, peerToPeerMode: nativeEntry === 'saved' ? 'saved' as const : 'authoring' as const } : {})}
            nativeSwap={{ eigenRecovery: eigenCheckpointReader(walletKeystore, walletState.wallet), manager: nativeManager, recoveryOpeningAvailable: !ACTION_POPUP && walletState.wallet.seed instanceof Uint8Array && walletState.wallet.seed.length === 64 && readNativeSwapRecoverySourcePolicy().historicalRecovery === 'available',
              onLoadDefaults: async signal => {
                reconcileNativeContext();
                const scope = nativeScopeNow(), owner = nativeOwnerNow();
                if (!scope || signal.aborted || nativeManagerRef.current) return;
                const selectedPair = nativeDraftPair(nativeDraftRef.current.draft);
                const [capability, fee] = await Promise.allSettled([loadCapabilities(api), api.estimateFee(selectedPair.utxo)]);
                const current = nativeScopeNow();
                if (signal.aborted || !current || !sameNativeDraftScope(scope, current) || !sameNativeContextOwner(owner, nativeOwnerNow()) || nativeManagerRef.current || nativeDraftPair(nativeDraftRef.current.draft).id !== selectedPair.id) return;
                const relays = capability.status === 'fulfilled' ? nativeSwapBackendRelays(capability.value) : [];
                const rate = fee.status === 'fulfilled' && !fee.value.error ? nativeSwapLtcFeeSuggestion(fee.value.data?.normal) : null;
                const next = applyNativeDraftSuggestions(nativeDraftRef.current, scope, { ...(relays.length ? { relays } : {}), ...(rate ? { feeLtc: rate } : {}) });
                if (next !== nativeDraftRef.current) writeNativeDraft(next);
              },
              recoveryOpeningReason: ACTION_POPUP ? 'persistent-window' : !(walletState.wallet.seed instanceof Uint8Array) || walletState.wallet.seed.length !== 64 ? 'full-unlock' : 'unavailable', draft: nativeDraft, draftScope: renderedNativeScope, ...(walletState.wallet.sessionExpiresAtMs === undefined ? {} : { walletExpiryMs: walletState.wallet.sessionExpiresAtMs }), backendLabel: api.getBaseUrl(),
              availability: ACTION_POPUP ? { state: 'needs-persistent-window' } : !(walletState.wallet.seed instanceof Uint8Array) || walletState.wallet.seed.length !== 64 ? { state: 'needs-full-unlock' }
                : { state: readNativeSwapSourcePolicy(nativeDraftPair(nativeDraftRef.current.draft)).makerAuthoring === 'available' ? 'ready' : 'unavailable' },
              onDraftPatch: patchNativeDraft, onInitialize: async () => {
                const wallet = nativeCurrentWallet(), owner = nativeOwnerNow();
                if (ACTION_POPUP || !(wallet.seed instanceof Uint8Array) || wallet.seed.length !== 64) throw new Error('Open a persistent surface and unlock this wallet fully before initializing.');
                const captured = captureNativeDraft(), draft = nativeSwapDraft(captured.snapshot.draft);
                if (readNativeSwapSourcePolicy(nativeDraftPair(draft)).makerAuthoring !== 'available') throw Error('This pair is not qualified for new swaps in this build.');
                const proposal = readNativeSwapSourcePolicy(nativeDraftPair(draft)).takerAuthoring==='available'?nativeSwapRecoveryProposal(draft,Date.now(),wallet.sessionExpiresAtMs):nativeSwapProposal(draft, Date.now(), wallet.sessionExpiresAtMs), manager = await ensureNativeManager();
                assertNativeDraft(captured);
                if (nativeCurrentWallet() !== wallet || !sameNativeContextOwner(owner, nativeOwnerNow())) throw new Error('The wallet changed before native initialization.');
                await manager.initializeMaker(proposal, draft.relays);
              }, reverseMakerAvailable:readNativeReverseSourcePolicy(nativeDraftPair(nativeDraftRef.current.draft)).maker,reverseRequesterAvailable:readNativeReverseSourcePolicy(nativeDraftPair(nativeDraftRef.current.draft)).requester,
              onInitializeReverse:async()=>{
                const wallet=nativeCurrentWallet(),owner=nativeOwnerNow();
                if(ACTION_POPUP||!(wallet.seed instanceof Uint8Array)||wallet.seed.length!==64||!readNativeReverseSourcePolicy(nativeDraftPair(nativeDraftRef.current.draft)).maker)throw Error('Reverse maker authoring is unavailable in this wallet.');
                const captured=captureNativeDraft(),draft=nativeSwapDraft(captured.snapshot.draft);
                if (!readNativeReverseSourcePolicy(nativeDraftPair(draft)).maker) throw Error('This pair is not qualified for new swaps in this build.');
                const proposal=nativeReverseMakerProposal(draft,Date.now(),wallet.sessionExpiresAtMs),originalRoute=await router.get();
                assertNativeDraft(captured);if(originalRoute.current!=='swap/native/my-offers')throw Error('The offer drafting view changed.');
                const manager=await ensureNativeManager(),route=await router.get();assertNativeDraft(captured);
                if(route.current!==originalRoute.current||nativeCurrentWallet()!==wallet||!sameNativeContextOwner(owner,nativeOwnerNow())||!readNativeReverseSourcePolicy(nativeDraftPair(nativeDraftRef.current.draft)).maker)throw Error('The wallet, source or view changed before initialization.');
                const state=manager.view();await manager.initializeReverseMaker(proposal,draft.relays,{scopeKey:state.scopeKey,revision:state.revision});
              }, onScanReverseOffers:async(relays,signal)=>{
                signal.throwIfAborted();if(!readNativeReverseSourcePolicy(nativeDraftPair(nativeDraftRef.current.draft)).requester)throw Error('Reverse offer discovery is unavailable in this build.');
                const captured=captureNativeDraft(),wallet=nativeCurrentWallet(),owner=nativeOwnerNow(),selected=nativeSwapDraft({...captured.snapshot.draft,relays}).relays;
                if (!readNativeReverseSourcePolicy(nativeDraftPair(captured.snapshot.draft)).requester) throw Error('This pair is not qualified for discovery in this build.');
                if(JSON.stringify(selected)!==JSON.stringify(nativeSwapDraft(captured.snapshot.draft).relays))throw Error('The selected relay list changed. Review it again.');
                assertNativeDraft(captured);const originalRoute=await router.get();signal.throwIfAborted();assertNativeDraft(captured);
                if(originalRoute.current!=='swap/native/browse')throw Error('The offer browsing view changed.');
                const manager=await ensureNativeManager();signal.throwIfAborted();assertNativeDraft(captured);const route=await router.get();signal.throwIfAborted();assertNativeDraft(captured);
                if(route.current!==originalRoute.current||nativeCurrentWallet()!==wallet||!sameNativeContextOwner(owner,nativeOwnerNow())||!readNativeReverseSourcePolicy(nativeDraftPair(nativeDraftRef.current.draft)).requester)throw Error('The wallet, source or view changed before discovery.');
                await manager.scanReverseOffers(selected,signal);
              }, onInitializeFirst:async()=>{
                const wallet=nativeCurrentWallet(),owner=nativeOwnerNow(),selected=backendScope(api),epoch=api.getBackendGeneration(),style=api.getWalletApiStyle();
                if(ACTION_POPUP||!(wallet.seed instanceof Uint8Array)||wallet.seed.length!==64)throw Error('Open a persistent surface and unlock this wallet fully before initializing.');
                const manager=await ensureNativeManager();
                if(nativeCurrentWallet()!==wallet||!sameNativeContextOwner(owner,nativeOwnerNow())||!selected.current()||api.getBackendGeneration()!==epoch||api.getWalletApiStyle()!==style)throw Error('The wallet or backend changed before reviewed initialization.');
                if(FIRST_ORIGINAL_LEADER_SURFACE==='desktop')await manager.initializeFirstDesktopMaker();else await manager.initializeFirstMaker();
              }, onFullUnlock: (password: string) => unlockNativeWallet(password), onExtendUnlock: (password: string) => unlockNativeWallet(password, (nativePairCompletionBudgetSeconds(nativeDraftPair(nativeDraftRef.current.draft)) + 1800) * 1000), onCancelUnlock: cancelNativeUnlock, onOpenPersistent: () => openNativePersistent(),
              takerAuthoringAvailable:readNativeSwapSourcePolicy(nativeDraftPair(nativeDraftRef.current.draft)).takerAuthoring==='available',
              onScanOffers:async(relays,signal)=>{
                signal.throwIfAborted();
                if(readNativeSwapSourcePolicy(nativeDraftPair(nativeDraftRef.current.draft)).takerAuthoring!=='available')throw Error('Taker discovery is unavailable in this build.');
                const captured=captureNativeDraft(),wallet=nativeCurrentWallet(),owner=nativeOwnerNow();
                if (readNativeSwapSourcePolicy(nativeDraftPair(captured.snapshot.draft)).takerAuthoring !== 'available') throw Error('This pair is not qualified for discovery in this build.');
                const selected=nativeSwapDraft({...captured.snapshot.draft,relays}).relays;
                if(JSON.stringify(selected)!==JSON.stringify(nativeSwapDraft(captured.snapshot.draft).relays))throw Error('The selected relay list changed. Review it again.');
                assertNativeDraft(captured);const originalRoute=await router.get();signal.throwIfAborted();assertNativeDraft(captured);
                if(originalRoute.current!=='swap/native/browse')throw Error('The offer browsing view changed.');
                const manager=await ensureNativeManager();signal.throwIfAborted();assertNativeDraft(captured);
                const currentRoute=await router.get();signal.throwIfAborted();assertNativeDraft(captured);
                if(currentRoute.current!==originalRoute.current)throw Error('The offer browsing view changed.');
                if(nativeCurrentWallet()!==wallet||!sameNativeContextOwner(owner,nativeOwnerNow()))throw Error('The wallet changed before relay discovery.');
                await manager.scanOffers(selected,signal);
              },
              followerRecoveryAvailable:readNativeSwapRecoverySourcePolicy().followerRecovery==='available',
              onOpenFollowerRecovery:async(file,signal)=>{
                signal.throwIfAborted();const wallet=nativeCurrentWallet(),owner=nativeOwnerNow(),selected=backendScope(api),epoch=api.getBackendGeneration(),style=api.getWalletApiStyle();
                const current=()=>{signal.throwIfAborted();if(nativeCurrentWallet()!==wallet||!sameNativeContextOwner(owner,nativeOwnerNow())||!selected.current()||api.getBackendGeneration()!==epoch||api.getWalletApiStyle()!==style)throw Error('The wallet or backend changed before recovery opened.');};
                const originalRoute=await router.get();current();if(originalRoute.current!=='swap/native/saved')throw Error('The saved swap view changed.');
                const manager=await ensureNativeManager();current();const route=await router.get();current();if(route.current!==originalRoute.current)throw Error('The saved swap view changed.');
                await manager.openFollowerRecoveryFile(file,signal);
              },
              onLoadRecoveries: async () => { const manager = await ensureNativeManager(); await manager.loadRecoveries(); },
            }} />,
          inbox: (
            <InboxRouter key={inboxOwner.id} owner={inboxOwner}
              wallet={walletState.wallet}
              userId={session?.bootstrap?.userId ?? ''}
              inbox={grinInbox}
              tipError={tipInbox.error}
              restoreContext={restoreContextRef.current}
              tips={inboxTips}
              onRefresh={refreshGrinInbox}
              onClaimTip={async (item) => { inboxOwner.assertClaim(item); await onClaimTipHandler(item); }}
            />
          ),
          feed: <FeedRoute wallet={walletState.wallet} caps={caps} />,
          settings: (
            <SettingsRouter
              wallet={walletState.wallet}
              session={session}
              onRefresh={handleRefresh}
              onLock={lockHandler}
              // Adopt a wallet re-unlocked inside the identity hub. refresh()
              // is safe here: tryRestoreSessionCache now returns the live
              // wallet when it already holds a mnemonic, rather than reading
              // the stripped cache back over it.
              onUnlocked={() => void refresh()}
              onForgetComplete={async () => {
                clearInbox();
                sessionStartEpoch.current++;
                clearRestoreContext();
                await lockWalletContexts(walletKeystore, sessionStorage);
                await clearSessionCache();
                await clearBootstrapCache();
                await clearDappPublicCache();
                await clearWalletGrants();
                await stopDmWatch();
                // Grin keeps two client-side stores that nothing else clears:
                // the display journal and the pending overlay. Left behind,
                // the next wallet in this profile inherits the forgotten
                // wallet's Grin history and a pending balance for coins it
                // does not own.
                const forgotten = walletState.wallet.fingerprint;
                setGrinJournalScope(null);
                setSendJournalScope(null);
                await clearGrinJournal(forgotten);
                await clearSendJournal(forgotten);
                await clearPendingPremium(forgotten);
                await clearPendingImport(storage, api.getBaseUrl(), forgotten);
                await clearPendingCreate(storage, api.getBaseUrl(), forgotten);
                await clearCreatedGrinOrigin(storage, api, forgotten);
                clearRestoreContext();
                await clearGrinOverlay();
                await walletKeystore.destroy();
                // Drop the v0.2 blob too, or a migrated user is trapped forever.
                //
                // Migration deliberately KEEPS the legacy state (see
                // core/src/migration.ts, "never delete it in the same step") so
                // a half-finished upgrade can be retried. But destroy() only
                // removes the v0.3 keystore, so detectLegacyWallet still finds
                // the blob, the app decides a v0.2 wallet needs upgrading, and
                // the MigrationWizard reappears asking for the password of a
                // wallet the user just deliberately forgot. There is no way
                // past that screen: it is the whole UI, and the wallet it wants
                // no longer exists. Forgetting has to mean forgetting both.
                await storage.remove(LEGACY_WALLET_KEY);
                await refresh();
              }}
              onBackendSwitched={dropBackendSession}
            />
          ),
          ...(getBrowserStatusController() ? { connections: <ConnectionsRoute /> } : {}),
          // `browse` is desktop-only: the desktop shell installs
          // `globalThis.__smirk_browser__` at boot and the
          // BottomNav renders the tab only when the controller is
          // present. Extension users never see it.
          ...(browserController
            ? {
                browse: (
                  <BrowseTab
                    controller={browserController}
                    walletStateRef={walletStateRef}
                  />
                ),
              }
            : {}),
        }}
      />
      </SocialPayProvider>
    </StateProvider>
  );
}


// ----- Home & its drill-downs -----

function HomeRouter({
  basicSwap,
  wallet,
  session,
  caps,
  restoreContext,
  onReviewRestore,
  tips,
  onRefresh,
  onLock,
  onTipClaim,
  nostrLinkPrompt,
  confirmNostrLink,
  declineNostrLink,
  smirkHandle,
}: {
  basicSwap: preact.ComponentChildren;
  wallet: UnlockedWallet;
  session: WalletSession | null;
  restoreContext: RestoreContext | null;
  onReviewRestore: () => void;
  /** Handle awaiting a consented Nostr-identity link, or null. Owned by App. */
  nostrLinkPrompt: string | null;
  confirmNostrLink: () => Promise<void>;
  declineNostrLink: () => void;
  /** The account's Smirk handle (name@domain) to surface on Receive, or null. */
  smirkHandle: string | null;
  /** All received tips, pending + claimable. Home only renders a
   *  claim banner for the subset where funding has matured; Inbox
   *  owns the full list + per-tip rows. */
  tips: InboxTipItem[];
  /** Refresh balances + prices. Used by the header refresh button, after a send
   *  and after a tip claim, and threaded into the asset-detail screen. */
  onRefresh: () => Promise<void>;
  /** Locks the wallet, the only route back to the unlock prompt. */
  onLock: () => Promise<void>;
  /** Claim a tip from an asset-detail row. Threaded through to
   *  `AssetDetailRoute` so the per-row Claim button fires the same
   *  sweep logic as the InboxTab "Claim" affordance. */
  onTipClaim?: (
    tipId: string,
    assetId: InboxTipItem['assetId'],
  ) => Promise<{ ok: boolean; error?: string; confirming?: boolean }>;
  /** Backend capabilities: gates the fiat headline (prices) + Tip action (tips).
   *  Null reads permissive (legacy/loading), so nothing hides by accident. */
  caps: BackendCapabilities | null;
}) {
  const { route, navigate, switchTab } = useRoute();
  const sessionState = useSessionState();
  const unit = capAllowsPrices(caps) ? displayUnit(sessionState.ui.denomination) : 'Off';
  const estimate = (id: string, amount: bigint) => equivalent(unit, session?.prices, [[id, amount]]);
  const showTip = capHasTips(caps);
  const pay = useSocialPay();
  const tipAssets = () => visibleAssetIds(sessionState, listAssets(), caps)
    .filter(asset => asset.socialTipping && !skippedAsset(asset.id)).map(asset => asset.id);
  const balancesHidden = sessionState.ui.balanceHidden;
  const actionDialog = useActionDialogScope(wallet, route.current, api.getBaseUrl(), pay?.intent?.id);
  const assertDialogCurrent = () => {
    if (!actionDialog.isCurrent()) throw new Error('The wallet or screen changed while confirmation was open.');
    assertOperationSession(wallet);
  };
  const recoveryPanel = useRef<HTMLDetailsElement>(null);
  const [releaseRevision, setReleaseRevision] = useState(0);
  const paymentScope = { wallet: wallet.fingerprint, server: api.getBaseUrl(), apiStyle: api.getWalletApiStyle() };
  const openAssetSend = (assetId: string) => {
    if (assetId === 'grin') {
      void openSendOnDraft(store, {step: 1, startedAt: Date.now(), fields: {fromAssetId: assetId}},
        'a new Grin payment', question => confirmAction(question, actionDialog.signal), assertDialogCurrent, assetId)
        .then(result => { if (result.refusal) return showMessage(result.refusal, actionDialog.signal); })
        .catch(() => { if (actionDialog.isCurrent()) void showMessage('Could not open the Grin payment.', actionDialog.signal); });
      return;
    }
    void openAssetPayment(store, assetId, paymentScope, assertDialogCurrent)
      .catch(() => { if (actionDialog.isCurrent()) void showMessage('Could not open Send. Check your saved payment before trying again.', actionDialog.signal); });
  };
  const toggleBalancesHidden = () => {
    void store.update((s) => {
      s.ui.balanceHidden = !s.ui.balanceHidden;
    });
  };
  // Backend's Grin endpoints key by user UUID (`bootstrap.userId`),
  // not the local seed fingerprint. wallet.fingerprint is a 64-char
  // SHA-256(seed) used only for keystore lookup during auth bootstrap.
  // Passing it as the user_id route param yields "Invalid user_id"
  // from the backend's UUID parse.
  const grinUserId = session?.bootstrap?.userId ?? '';
  const assertGrinSession = () => {
    assertOperationSession(wallet);
    if (restoreContext) assertRestoreAssetReady(restoreContext, api, 'grin');
  };

  const getGrinController = () => GrinSessionController.open({ keystore: walletKeystore, wallet });


  const skippedAsset = (asset: string) => !!restoreContext
    && ['xmr', 'wow', 'grin'].includes(asset)
    && (restoreContext.skippedAssets.includes(asset as 'xmr' | 'wow' | 'grin') || !restoreContext.assets[asset as 'xmr' | 'wow' | 'grin']);
  const guardedAsset = /^(?:home\/(?:asset|tip)|home\/(?:send|receive)\/asset)\/(xmr|wow|grin)$/.exec(route.current)?.[1]
    ?? (/^home\/(?:send|receive)\/grin(?:-|\/|$)/.test(route.current)
      || ['home/inbox/paste', 'home/inbox/pay-invoice'].includes(route.current) ? 'grin' : undefined);
  if (guardedAsset && skippedAsset(guardedAsset)) return <div data-testid="restore-unavailable-asset" style={{ padding: 16 }}>
    <h2>Not restored</h2><p>This asset has no admitted scan history on the selected server.</p>
    <Button onClick={onReviewRestore}>Review restore choices</Button>
    <Button variant="secondary" onClick={() => { void navigate('home'); }}>Back</Button>
  </div>;

  if (route.current === 'home/ethereum') {
    return <EthereumAccount key={wallet.fingerprint + api.getBackendGeneration()} wallet={wallet}
      available={caps?.features.eth_account === true} tokens={caps?.features.eth_tokens === true} transfers={caps?.features.eth_transfers === true}
      hidden={balancesHidden} onBack={() => void navigate('home')} />;
  }

  // route.current is e.g. "home", "home/send", "home/receive", "home/asset/btc"
  const activitySlateId = /^home\/send\/grin-exchange\/([a-f0-9-]{36})$/.exec(route.current)?.[1];
  const activityWizardId = (slateId: string) => `grin-exchange-${wallet.fingerprint}-${slateId}`;
  if (route.current === 'home/send' || route.current.startsWith('home/send/asset/') || activitySlateId) {
    // Same as Receive: arriving from a coin's detail screen preselects that
    // coin. Without it, tapping a coin and then Send drops you on the asset
    // chooser, asking which coin you meant when you just told it.
    const sendPreselectedAssetId = route.current.startsWith('home/send/asset/')
      ? route.current.substring('home/send/asset/'.length)
      : undefined;
    const wizardId = sendPreselectedAssetId && sendPreselectedAssetId !== 'grin' ? assetSendId(sessionState.wizards, sendPreselectedAssetId, paymentScope) : 'send';
    const activeDraft = sessionState.wizards[wizardId];
    if (!activitySlateId && activeDraft?.fields.paymentScope && canonicalJson(activeDraft.fields.paymentScope) !== canonicalJson(paymentScope)) {
      return <div><p>This payment belongs to a different wallet or server.</p>
        <Button onClick={() => void navigate('home')}>Back to wallet</Button></div>;
    }
    const activeSendAsset = activeDraft?.fields.fromAssetId;
    return (
      <>
      {!activitySlateId && (activeSendAsset === 'wow' || activeSendAsset === 'xmr') &&
        <WowPaymentRecoveryPanel key={activeSendAsset} wallet={wallet} asset={activeSendAsset}
          panelRef={recoveryPanel} onReleased={() => setReleaseRevision(n => n + 1)} />}
      <SendWizard
        {...(pay && !activitySlateId ? {
          payByHandle: (asset: string) => pay.open({ asset }), payAssets: tipAssets(),
        } : {})}
        key={activitySlateId ?? wizardId}
        wizardId={wizardId}
        paymentScope={paymentScope}
        releaseRevision={releaseRevision}
        onReviewSavedPayment={() => {
          const panel = recoveryPanel.current;
          if (!panel) return;
          panel.open = true;
          panel.querySelector('summary')?.focus();
          panel.scrollIntoView({block:'start'});
        }}
        canCheckpoint={(asset, wizards) => !otherUnverifiedPayment(wizards, asset, paymentScope.wallet, wizardId)}
        {...(activitySlateId ? { savedGrin: { slateId: activitySlateId, wizardId: activityWizardId(activitySlateId) } } : {})}
        {...(sendPreselectedAssetId ? { initialAssetId: sendPreselectedAssetId } : {})}
        // Filter to assets that are both (a) sendable per registry AND
        // (b) not hidden by the user. The chooser should never list
        // anything the user explicitly hid or the registry never
        // intended to be sendable.
        assetIds={visibleAssetIds(sessionState, listAssets(), caps)
          .filter((a) => a.sendable && !skippedAsset(a.id))
          .map((a) => a.id)}
        validateAddress={validateSendRecipient}
        parseAmount={parseAmount}
        formatEquivalent={estimate}
        resolveBalance={(id) => {
          const b = session?.balances?.[id as keyof Balances];
          return available(b) && !session?.error ? b.confirmed : null;
        }}
        resolveFeeRates={async (assetId) => {
          if (assetId !== 'btc' && assetId !== 'ltc') {
            // Other assets (XMR/WOW/Grin) don't use sat/vB tiers. Stub
            // with nulls; Compose will surface "Loading…" / error.
            return { fast: null, normal: null, slow: null };
          }
          const r = await chainProviders.utxo(assetId).estimateFee();
          if (r.error || r.data?.model !== 'rate-estimate' || r.data.normal == null) {
            // Fee endpoint unavailable or returned no usable rate: fall back to a
            // safe floored tier set instead of throwing, so Send stays usable (the
            // tx still lands at a sane rate) rather than the button locking out.
            // Overpaying slightly on a rare estimate outage beats stranding the user.
            return fallbackFeeTiers();
          }
          return { fast: r.data.fast, normal: r.data.normal, slow: r.data.slow };
        }}
        resolveSendFeeEstimate={async (assetId, options) => {
          if (restoreContext) assertRestoreAssetReady(restoreContext, api, assetId);
          // Grin: fee = weight × DEFAULT_ACCEPT_FEE_BASE where weight
          // depends on real input count. To produce an honest estimate
          // we replay the same greedy largest-first selection the send
          // handler will run, against the user's actual unspent
          // outputs. Falls back to 1-in if amount is unknown so the
          // hint never goes stale waiting for selection, but the UI
          // gates display on amountAtomic > 0 anyway (see SendWizard
          // useEffect).
          if (assetId === 'grin') {
            if (!options?.amountAtomic) return null;
            if (!wallet.mnemonic && !wallet.sessionSecrets?.grin) return null;
            await ensureWasmInit();
            let resolved;
            try {
              resolved = await resolveGrinSpendable({
                wallet,
                mnemonic: grinKeySource(wallet),
                rewindHash: grinRewindHashFromMnemonic(grinKeySource(wallet)),
                overlay: grinOverlay,
                ...(restoreContext ? { restoreContext } : {}),
              });
            } catch {
              return null;
            }
            const spendable = [...resolved.outputs].sort((a, b) => b.amount - a.amount);
            const target = Number(options.amountAtomic);
            // Iterate until input count converges (fee itself moves the
            // target). Cap at MAX_ITER to stay fast; the count almost
            // always stabilizes in 1-2 passes.
            let numIn = 1;
            let fee = calcGrinFee(numIn, 2, 1);
            for (let iter = 0; iter < 6; iter++) {
              let acc = 0;
              let picked = 0;
              for (const o of spendable) {
                picked += 1;
                acc += o.amount;
                if (acc >= target + fee) break;
              }
              const nextFee = calcGrinFee(picked, 2, 1);
              if (picked === numIn && nextFee === fee) break;
              numIn = picked;
              fee = nextFee;
            }
            return BigInt(fee);
          }
          // Live fee preview for assets without a sat/vB tier picker.
          // Pulls per_byte_fee + fee_mask from LWS unspent_outs (the
          // same numbers the send-handler uses at sign time). Input
          // count: 1 by default (typical send out of our single-address
          // scheme), or the actual spendable-output count when sweep
          // mode is requested: sweep TX size scales linearly with
          // input count, so a 1-input estimate would massively
          // under-report the fee for fragmented wallets.
          if (assetId !== 'xmr' && assetId !== 'wow') return null;
          const fromAddress = wallet.addresses[assetId];
          if (!fromAddress) return null;
          const viewKeyHex = bytesToHex(wallet.keys[assetId].privateViewKey);
          const unspent = await chainProviders.lws(assetId).listOutputs(fromAddress, viewKeyHex);
          if (unspent.error || !unspent.data) return null;
          const { per_byte_fee, fee_mask, outputs } = unspent.data;
          const numInputs = options?.sweep && outputs.length > 0 ? outputs.length : 1;
          const feeJson = wasmMonero.estimateFee(
            numInputs,
            2,
            BigInt(per_byte_fee),
            BigInt(fee_mask),
          );
          const parsed = JSON.parse(feeJson) as { success: boolean; data?: number };
          if (!parsed.success || parsed.data === undefined) return null;
          return BigInt(parsed.data);
        }}
        onSubmit={async (fields) => {
          if (!available(session?.balances?.[fields.fromAssetId as keyof Balances]) || session?.error) {
            return { ok: false, error: 'Refresh your balance before sending. Your draft is saved.' };
          }
          const ownedWizards = (await store.load()).wizards;
          if (otherUnverifiedPayment(ownedWizards, fields.fromAssetId, paymentScope.wallet, wizardId)) {
            return { ok: false, error: `Check the unverified ${fields.fromAssetId.toUpperCase()} payment on its original wallet server before sending again.` };
          }
          if (restoreContext) assertRestoreAssetReady(restoreContext, api, fields.fromAssetId);
          // Build the exclude-set from existing pendingOutgoing
          // entries for this asset so the handler doesn't pick an
          // input we just spent before LWS/Electrum has reflected it.
          const excludeInputs = recentlySpentInputs(
            sessionState.pendingOutgoing ?? [],
            fields.fromAssetId,
          );
          // A THORChain deposit must carry its memo, and must still be the
          // quoted deposit to a live vault. Decide that BEFORE signing: a
          // vault payment without its memo is not a swap and cannot be undone.
          const preSend = (await store.load()).wizards[wizardId]?.fields as
            | {
                pendingContext?: import('@smirk/core').PendingOutgoingContext;
                pendingContextSeed?: { fromAssetId?: string; toAddress?: string };
              }
            | undefined;
          const memoCheck = await checkMemoDeposit({
            ctx: preSend?.pendingContext,
            seed: preSend?.pendingContextSeed,
            fields,
          });
          if (memoCheck.kind === 'refuse') return { ok: false, error: memoCheck.error };
          const sendFields = memoCheck.kind === 'send-with-memo' ? { ...fields, memo: memoCheck.memo } : fields;
          const result = await send(
            wallet,
            { ...sendFields, cancelSignal: actionDialog.signal },
            excludeInputs,
          );
          const memoCtx = preSend?.pendingContext;
          if (result.ok && memoCheck.kind === 'send-with-memo' && memoCtx?.kind === 'swap-deposit') {
            // THORChain tracks the swap by this txid. Give it to the status
            // poll and keep it in the send journal, so the swap shows in
            // history even after the wizard is gone.
            const txid = result.txid;
            await store.update((s) => {
              const f = s.wizards[THORCHAIN_WIZARD_ID]?.fields as { inFlight?: SwapInFlight } | undefined;
              if (f?.inFlight && f.inFlight.id === memoCtx.tradeId) {
                f.inFlight = { ...f.inFlight, depositTxid: txid };
              }
            });
            const journalKey = journalKeyFor(wallet);
            if (journalKey) void recordSend({
              txid,
              asset: fields.fromAssetId,
              destination: fields.toAddress,
              amountAtomic: String(result.amountAtomic ?? fields.amountAtomic),
              ...(result.feeAtomic !== undefined ? { feeAtomic: String(result.feeAtomic) } : {}),
              createdAt: Date.now(),
              swap: {
                provider: 'thorchain',
                tradeId: memoCtx.tradeId,
                toAsset: memoCtx.toAsset,
                memo: memoCheck.memo,
                state: 'pending',
              },
            }, journalKey);
          }
          if (
            result.ok &&
            memoCtx?.kind === 'swap-deposit' &&
            memoCtx.provider === 'nonlogs' &&
            fields.toAddress === preSend?.pendingContextSeed?.toAddress
          ) {
            // A NonLogs deposit is an ordinary send to the address NonLogs
            // returned. Record it as the swap's deposit, so the swap shows
            // in history and its status poll can name the deposit txid.
            const txid = result.txid;
            await store.update((s) => {
              const f = s.wizards[NONLOGS_WIZARD_ID]?.fields as { inFlight?: SwapInFlight } | undefined;
              if (f?.inFlight && f.inFlight.id === memoCtx.tradeId) {
                f.inFlight = { ...f.inFlight, depositTxid: txid };
              }
            });
            const journalKey = journalKeyFor(wallet);
            if (journalKey) void recordSend({
              txid,
              asset: fields.fromAssetId,
              destination: fields.toAddress,
              amountAtomic: String(result.amountAtomic ?? fields.amountAtomic),
              ...(result.feeAtomic !== undefined ? { feeAtomic: String(result.feeAtomic) } : {}),
              createdAt: Date.now(),
              swap: {
                provider: 'nonlogs',
                tradeId: memoCtx.tradeId,
                toAsset: memoCtx.toAsset,
                state: 'pending',
              },
            }, journalKey);
          }
          if (result.ok && result.amountAtomic !== undefined && result.feeAtomic !== undefined) {
            // Carry through the wizard's stashed `pendingContext` (if
            // any), set by non-vanilla entry points like the Trocador
            // prefill so the resulting Activity row says "Swap deposit
            // → XMR (CDNQ…)" and taps back to the right surface.
            // Vanilla sends from the Home action bar default to
            // `{kind: 'send'}` at render time.
            // Pull pendingContext + its seed. The seed is what the
            // prefill entry-point (e.g. Trocador "Open Send →
            // pre-filled") captured at the moment it wrote the
            // wizard. If the user has since back-navigated and
            // changed fromAsset / toAddress to something unrelated,
            // applying the swap-deposit context to the resulting
            // pendingOutgoing entry would mis-tag a vanilla send
            // as "Swap deposit → XMR (trade …)" and deep-link to
            // the wrong swap. Verify match; drop ctx on mismatch.
            const sendFields = (await store.load()).wizards[wizardId]?.fields as
              | {
                  pendingContext?: import('@smirk/core').PendingOutgoingContext;
                  pendingContextSeed?: { fromAssetId?: string; toAddress?: string };
                }
              | undefined;
            const rawCtx = sendFields?.pendingContext;
            const seed = sendFields?.pendingContextSeed;
            const seedMatches =
              !seed ||
              (seed.fromAssetId === fields.fromAssetId &&
                seed.toAddress === fields.toAddress);
            const ctx: import('@smirk/core').PendingOutgoingContext | undefined =
              rawCtx && seedMatches ? rawCtx : undefined;
            if (rawCtx && !seedMatches) {
              console.info(
                '[send] dropping stale pendingContext — user diverged from the prefill seed',
                {
                  seed,
                  fromAssetId: fields.fromAssetId,
                  toAddress: fields.toAddress,
                },
              );
            }
            const entry = {
              asset: fields.fromAssetId,
              txHash: result.txid,
              amount: result.amountAtomic.toString(),
              fee: result.feeAtomic.toString(),
              recipient: fields.toAddress,
              submittedAt: Date.now(),
              ...(result.inputs && result.inputs.length > 0
                ? { inputs: result.inputs }
                : {}),
              ...(result.inputsTotalAtomic !== undefined
                ? { inputsTotal: result.inputsTotalAtomic.toString() }
                : {}),
              ...(ctx ? { context: ctx } : {}),
            };
            await store.update((s) => {
              s.pendingOutgoing.push(entry);
            });
            // Pull the real on-chain balance forward instead of waiting for the
            // next periodic/scan poll. Two shots through the existing refresh
            // path: one now (catches an already-reflected UTXO spend), one after
            // a short delay (Electrum/LWS often need a few seconds to surface the
            // mempool tx). Both are best-effort and reconcile pendingOutgoing.
            void onRefresh();
            setTimeout(() => void onRefresh(), 4000);
          }
          return result;
        }}
        onGrinBuildSlate={async ({ amountAtomic, toAddress, memo }) => {
          if (restoreContext) assertRestoreAssetReady(restoreContext, api, 'grin');
          // Resolve mnemonic + wallet's slatepack address.
          if (!wallet.mnemonic && !wallet.sessionSecrets?.grin) {
            return { ok: false, error: 'Wallet not unlocked' };
          }
          await ensureWasmInit();
          // If the recipient field is a Nostr npub OR a NIP-05 name
          // (alice@goblin.st: federation), route the send over the gift-wrap
          // channel instead of a grin slatepack address. npub/hex resolve
          // synchronously; a NIP-05 name resolves against the domain's
          // /.well-known/nostr.json here at send time.
          let recipientPubkeyHex = recipientNpubToHex(toAddress);
          if (!recipientPubkeyHex && isNip05Name(toAddress)) {
            // Federation: resolve the name to a key via the TOFU-pinning resolver,
            // and show the user WHICH key before paying: a name is only a lookup;
            // the key is what's authoritative ("follow the key, not the name").
            const res = await nip05Resolver.resolve(toAddress, { homeDomain: instanceHomeDomain() });
            if (!res.ok) {
              return { ok: false, error: `Couldn't resolve ${toAddress}: ${res.error}` };
            }
            if (res.keyChanged) {
              const prev = shortNpub(encodeNpub(hexToBytes(res.pinnedPubkeyHex)));
              const ok = await confirmAction(
                `⚠️ The Nostr key for ${toAddress} CHANGED since you last used it.\n\n` +
                  `Previously: ${prev}\nNow:        ${shortNpub(res.resolution.npub)}\n\n` +
                  `This can happen legitimately (key rotation) or mean the name was hijacked. ` +
                  `Only continue if you trust this change.`, actionDialog.signal,
              );
              if (!ok) return { ok: false, error: 'Send canceled: key change not confirmed' };
              assertDialogCurrent();
              assertGrinSession();
              await nip05Resolver.confirmPin(toAddress, res.resolution.pubkeyHex, {
                homeDomain: instanceHomeDomain(),
              });
            } else if (res.firstSeen) {
              const ok = await confirmAction(
                `Pay ${toAddress}?\n\nResolves to ${shortNpub(res.resolution.npub)}.\n` +
                  `Smirk will remember this key and warn you if it ever changes.`, actionDialog.signal,
              );
              if (!ok) return { ok: false, error: 'Send canceled' };
              assertDialogCurrent();
              assertGrinSession();
            }
            assertDialogCurrent();
            assertGrinSession();
            recipientPubkeyHex = res.resolution.pubkeyHex;
          }
          try {
            // A typed slatepack address owns its encryption destination. Backend
            // registration is not proof of that key and must not replace it.
            // The wizard's "Slatepack only" choice sends exactly '' (no recipient:
            // plain armor, handed over by hand); typed input is validated before
            // it gets here, so '' never stands for a malformed address.
            const recipientSlatepackAddress = recipientPubkeyHex || toAddress === ''
              ? undefined : validateGrinRecipientAddress(toAddress);
            // Build both transports under the ACTIVE identity (from the vault), so a
            // send from a burner/imported identity is gift-wrapped by IT, not always
            // account 0. selectSendChannel inside startGrinSend picks Nostr vs backend.
            //
            // Inside the try on purpose: resolving a non-default active identity now
            // THROWS when its secret will not decrypt, rather than silently falling
            // back to account 0. That has to surface as {ok:false} like any other
            // send failure instead of rejecting this handler's promise.
            if (memo && (!recipientPubkeyHex || !await confirmAction('Include this checkout memo?\n\n' + memo, actionDialog.signal)))
              return { ok: false, error: 'Checkout memo was not confirmed.' };
            assertDialogCurrent();
            await authorizeOperation('send', wallet, 'Start this Grin transfer');
            assertGrinSession();
            const identity = await getActiveNostrIdentity(requireNostrKeySource(wallet));
            const channels = buildSlatepackChannels({ grin: api, userId: grinUserId, identity });
            const result = await (await getGrinController()).startSend({
              ...(recipientPubkeyHex ? { recipientPubkeyHex } : {}),
              ...(recipientSlatepackAddress ? { recipientSlatepackAddress } : {}),
              channels, amount: Number(amountAtomic), ...(memo ? { memo } : {}), ...(restoreContext ? { restoreContext } : {}),
            });
            return {
              ok: true,
              slate_id: result.sessionRef.slateId, armored: result.armored, sessionRef: result.sessionRef, phase: result.phase,
              fee_atomic: result.fee,
            };
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        }}
        onGrinContinue={async (ref) => {
          try { await authorizeOperation('send', wallet, 'Finalize the retained Grin response');
            const result = await (await getGrinController()).finalizeStored(ref);
            return { ok: true, slate_id: ref.slateId, kernel_excess_hex: result.kernelExcessHex ?? '', phase: result.phase };
          } catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'Grin finalization refused' }; }
        }}
        onGrinRetry={async (ref) => {
          try { await authorizeOperation('send', wallet, 'Submit this exact signed Grin transaction');
            const result = await (await getGrinController()).retryExact(ref);
            return { ok: true, slate_id: ref.slateId, kernel_excess_hex: result.kernelExcessHex ?? '', phase: result.phase };
          } catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'Grin retry refused' }; }
        }}
        onGrinMigrate={async () => (await getGrinController()).migrateLegacyWizard({ sessionStore: store, wizardId: 'send' })}
        onGrinResume={async (ref) => (await getGrinController()).resume(ref)}
        onGrinFinalize={async ({ s2, sessionRef }) => {
          try {
            await ensureWasmInit(); await authorizeOperation('send', wallet, 'Finalize and submit this Grin transfer');
            assertGrinSession();
            const result = await (await getGrinController()).finalize({ sessionRef, response: s2 });
            return { ok: true, slate_id: sessionRef.slateId, kernel_excess_hex: result.kernelExcessHex ?? '', phase: result.phase };
          } catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'Grin finalization refused' }; }
        }}
        onGrinCancel={async ({ sessionRef }) => {
          assertGrinSession(); await (await getGrinController()).cancelBeforeExposure(sessionRef);
        }}
        onUnlockAgain={() => void onLock()}
        onOpenBackend={(draftId) => {
          void store.update(state => {
            if (state.wizards[wizardId]?.fields.draftId !== draftId || state.wizards[wizardId].step !== 3) return;
            state.route = { current: 'settings/backend', params: { sendWizard: wizardId, sendAsset: sendPreselectedAssetId ?? null, sendDraft: draftId, sendWallet: wallet.fingerprint,
              sendServer: api.getBaseUrl(), sendApiStyle: api.getWalletApiStyle() } };
          });
        }}
        onCheckActivity={(assetId, startedAt, draftFields) => {
          void store.update((state) => {
            const draft = state.wizards[wizardId];
            if (draft?.startedAt !== startedAt || draft.fields.fromAssetId !== assetId ||
                !sendSubmissionUnverified(draft) || canonicalJson(draft.fields) !== draftFields) return;
            state.route = { current: `home/asset/${assetId}`, params: { checkPayment: true } };
          });
        }}
        onExit={() => void navigate(activitySlateId ? 'home/asset/grin' : 'home')}
        resolveIcon={resolveIcon}
      />
      </>
    );
  }

  if (route.current === 'home/receive' || route.current.startsWith('home/receive/asset/')) {
    // Arriving from a coin's detail screen carries that coin forward, the way
    // `home/tip/<asset>` already does. Without it Receive always opened the
    // asset picker, so tapping a coin and then Receive showed a list of coins
    // again. That reads as being bounced to the home screen, and you have to
    // pick the coin you were already looking at.
    const preselectedAssetId = route.current.startsWith('home/receive/asset/')
      ? route.current.substring('home/receive/asset/'.length)
      : undefined;
    return (
      <ReceiveScreen
        key={wallet.fingerprint + ':' + api.getBackendGeneration()}
        {...(preselectedAssetId ? { initialAssetId: preselectedAssetId } : {})}
        // Receivable assets only, minus any the user hid. See
        // SendWizard for the rationale on capability + visibility
        // double-gating.
        assetIds={visibleAssetIds(sessionState, listAssets(), caps)
          .filter((a) => a.receivable && !skippedAsset(a.id))
          .map((a) => a.id)}
        resolveAddress={(assetId) => {
          if (restoreContext) assertRestoreAssetReady(restoreContext, api, assetId);
          return hasReceiveHistory(assetId) ? receiveDisplay(wallet,assetId,caps) : resolveAddressForAsset(wallet,assetId);
        }}
        renderHistory={assetId => !balancesHidden && hasReceiveHistory(assetId) && !skippedAsset(assetId)
          ? <ReceiveHistory asset={assetId} wallet={wallet} caps={caps} current={assertDialogCurrent} copy={copyText} />
          : null}
        canIssueNewAddress={(assetId) =>
          !!session?.bootstrap?.userId && (
            assetId === 'btc' || assetId === 'ltc'
              ? !!receiveAllocationPolicy(caps, assetId) && !!utxoReceiveLimit(caps, assetId) && !!wallet.keys[assetId]?.accountXpub
              : (assetId === 'xmr' || assetId === 'wow') && !!receiveAllocationPolicy(caps, assetId) && privacyReceiveEnabled(caps, assetId)
          )
        }
        freshAddressNotice={(assetId) => {
          if (assetId !== 'btc' && assetId !== 'ltc' && assetId !== 'xmr' && assetId !== 'wow') return undefined;
          if (!caps) return 'New address support is unknown. Check your connection.';
          if (!receiveAllocationPolicy(caps, assetId)) return 'New addresses require a server that coordinates them across your devices. Use the primary address if the current server cannot scan a previously issued address.';
          return assetId === 'btc' || assetId === 'ltc'
            ? 'The selected server uses your receive public key to coordinate addresses across devices using that server.'
            : 'The selected server coordinates new addresses across devices using that server.';
        }}
        onNewAddress={async (assetId) => {
          if (restoreContext) assertRestoreAssetReady(restoreContext, api, assetId);
          // Defence in depth: the button is hidden without a userId, but a
          // stale render could still get here. Say something a user can act on
          // rather than surfacing the internal "no active session".
          const userId = session?.bootstrap?.userId;
          if (!userId) {
            return Promise.reject(
              new Error('Still finishing sign-in. Try again in a moment.'),
            );
          }
          if (assetId === 'btc' || assetId === 'ltc') return issueUtxoReceiveAddress(wallet, assetId);
          if (assetId !== 'xmr' && assetId !== 'wow') throw new Error(`No fresh-address support for ${assetId}`);
          if (!privacyReceiveEnabled(caps, assetId)) throw new Error('Fresh receive is unavailable for this asset.');
          const selected = backendScope(api);
          return issueNewReceiveAddress(wallet, assetId, () => {
            if (!selected.current()) throw new Error('The selected server changed. Reopen Receive.');
            assertDialogCurrent();
            if (restoreContext) assertRestoreAssetReady(restoreContext, api, assetId);
          });
        }}
        resolvePrimaryAddress={(assetId) =>
          assetId === 'btc' || assetId === 'ltc' || assetId === 'xmr' || assetId === 'wow'
            ? primaryAddressForAsset(wallet, assetId)
            : null
        }
        onCopy={copyText}
        onExit={() => void navigate('home')}
        resolveIcon={resolveIcon}
        {...(smirkHandle ? { handle: smirkHandle } : {})}
        onRequestInvoice={(assetId) => {
          // Only Grin has an interactive-invoice flow today. ReceiveScreen
          // calls this for every asset that has the callback set, so guard
          // here rather than per-asset on the props.
          if (assetId === 'grin') {
            void navigate('home/receive/grin-request');
          }
        }}
      />
    );
  }

  // Asset detail drill-down: tapping a coin row on Home lands here.
  // Pulls per-chain history + sparkline; renders BalanceCard + sparkline
  // + action row + activity list. Per-chain shape adapters live in
  // `loadAssetHistory` below.
  if (route.current === 'home/grin-exchanges') {
    return <GrinExchangeRecovery key={wallet.fingerprint} open={getGrinController} onBack={() => { void navigate('home/asset/grin'); }} onOpen={async saved => {
      const target = grinRecoveryTarget(saved);
      await store.update(state => { state.wizards[target.id] = target.wizard; });
      await navigate(target.route);
    }} />;
  }

  if (route.current.startsWith('home/asset/')) {
    const drilldownAssetId = route.current.substring('home/asset/'.length);
    const recoveryId = assetSendId(sessionState.wizards, drilldownAssetId, paymentScope);
    const receipt = sessionState.wizards[recoveryId];
    const unverified = !!receipt && sendSubmissionUnverified(receipt);
    const otherPayment = otherUnverifiedPayment(sessionState.wizards, drilldownAssetId, paymentScope.wallet, recoveryId);
    const otherServer = (otherPayment?.fields.paymentScope as { server?: string } | undefined)?.server;
    return (<>
      {otherServer && otherServer !== paymentScope.server && <p>An unverified {drilldownAssetId.toUpperCase()} payment was started on {otherServer}. Switch to that server in Settings to review it.</p>}
      {unverified && <div><p>A {drilldownAssetId.toUpperCase()} payment has an unverified outcome.</p>
        {receipt.fields.paymentScope ? <p>Wallet server: {paymentScope.server}</p> : <p>This older receipt did not record its wallet or server. Check the wallet and server you used for the payment.</p>}
        <Button onClick={() => openAssetSend(drilldownAssetId)}>Review unverified {drilldownAssetId.toUpperCase()} payment</Button></div>}
      {drilldownAssetId === 'grin' && <Button data-testid="grin-saved-exchanges" onClick={() => { void navigate('home/grin-exchanges'); }}>Saved Slatepack exchanges</Button>}
      {(unverified || route.params?.checkPayment === true) && (drilldownAssetId === 'xmr' || drilldownAssetId === 'wow') && <WowPaymentRecoveryPanel wallet={wallet} asset={drilldownAssetId} />}
      <AssetDetailRoute
        assetId={drilldownAssetId}
        wallet={wallet}
        session={session}
        onRefresh={onRefresh}
        onBack={() => void navigate('home')}
        onSend={() => {
          openAssetSend(drilldownAssetId);
        }}
        onReceive={() => void navigate(`home/receive/asset/${drilldownAssetId}`)}
        {...(drilldownAssetId === 'grin' ? { onOpenGrinSend: async (slateId: string, amount: bigint, signal: AbortSignal) => {
          const current = () => { if (signal.aborted) throw new Error('The activity selection changed.'); assertDialogCurrent(); };
          current(); const controller = await getGrinController();
          try {
            const saved = await controller.openActivitySend(slateId, amount);
            current(); controller.assertCurrent();
            const { wizard } = grinRecoveryTarget(saved);
            const id = activityWizardId(slateId);
            await store.update(state => {
              current(); controller.assertCurrent();
              // Preserve a typed response only for this authenticated wallet and slate.
              const prior = [state.wizards[id], state.wizards.send].find(w => {
                const ref = w?.fields.grinSessionRef as { namespace?: unknown; slateId?: unknown } | undefined;
                return ref?.slateId === slateId && ref.namespace === saved.sessionRef.namespace;
              });
              if (typeof prior?.fields.grinPastedS2 === 'string') wizard.fields.grinPastedS2 = prior.fields.grinPastedS2;
              state.wizards[id] = wizard;
            });
            current(); await navigate(`home/send/grin-exchange/${slateId}`);
          } finally { await controller.close(); }
        } } : {})}
        // Carry the asset id forward as a route segment so the Tip
        // composer pre-selects this coin instead of defaulting to
        // whatever has the largest balance.
        onTip={() => void navigate(`home/tip/${drilldownAssetId}`)}
        {...(onTipClaim ? { onTipClaim } : {})}
        resolveIcon={resolveIcon}
      />
    </>);
  }

  if (route.current === 'home/receive/grin-request') {
    return (
      <GrinRequestWizard
        assetId="grin"
        onContinue={async (ref) => {
          try { await authorizeOperation('sign', wallet, 'Finalize the retained Grin response');
            const result = await (await getGrinController()).finalizeStored(ref);
            return { ok: true, slate_id: ref.slateId, kernel_excess_hex: result.kernelExcessHex ?? '', phase: result.phase };
          } catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'Grin finalization refused' }; }
        }}
        onRetry={async (ref) => {
          try { await authorizeOperation('sign', wallet, 'Retry this exact Grin transaction');
            const result = await (await getGrinController()).retryExact(ref);
            return { ok: true, slate_id: ref.slateId, kernel_excess_hex: result.kernelExcessHex ?? '', phase: result.phase };
          } catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'Grin retry refused' }; }
        }}
        onMigrate={async () => (await getGrinController()).migrateLegacyWizard({ sessionStore: store, wizardId: 'grin-request' })}
        onResume={async (ref) => (await getGrinController()).resume(ref)}
        parseAmount={parseAmount}
        onBuild={async ({ amountAtomic, feeAtomic }) => {
          if (restoreContext) assertRestoreAssetReady(restoreContext, api, 'grin');
          if (!wallet.mnemonic && !wallet.sessionSecrets?.grin) {
            return { ok: false, error: 'Wallet not unlocked' };
          }
          await ensureWasmInit();
          try {
            await authorizeOperation('sign', wallet, 'Sign this Grin payment request');
            assertGrinSession();
            const result = await (await getGrinController()).startInvoice({ amount: Number(amountAtomic), fee: Number(feeAtomic), ...(restoreContext ? { restoreContext } : {}) });
            return {
              ok: true,
              slate_id: result.sessionRef.slateId,
              armored: result.armored,
              sessionRef: result.sessionRef, phase: result.phase,
              amount: result.amount,
              fee: result.fee,
            };
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        }}
        onFinalize={async ({ i2, sessionRef }) => {
          if (restoreContext) assertRestoreAssetReady(restoreContext, api, 'grin');
          if (!wallet.mnemonic && !wallet.sessionSecrets?.grin) {
            return { ok: false, error: 'Wallet not unlocked' };
          }
          await ensureWasmInit();
          try {
            await authorizeOperation('sign', wallet, 'Finalize this Grin payment request');
            assertGrinSession();
            const result = await (await getGrinController()).finalize({ sessionRef, response: i2 });
            return { ok: true, slate_id: sessionRef.slateId, kernel_excess_hex: result.kernelExcessHex ?? '', phase: result.phase };
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        }}
        onCancel={async ({ sessionRef }) => {
          if (sessionRef) await (await getGrinController()).cancelBeforeExposure(sessionRef);
        }}
        onExit={() => void navigate('home/receive')}
      />
    );
  }

  if (route.current === 'home/receive/grin-incoming') {
    return (
      <GrinPasteIncomingWizard
        assetId="grin"
        onResume={async (ref) => (await getGrinController()).resume(ref)}
        onReadClipboard={async () => navigator.clipboard.readText()}
        onCopy={(text) => void copyText(text).catch(() => undefined)}
        onSign={async ({ s1Armored, relayId, sessionRef }) => {
          if (restoreContext) assertRestoreAssetReady(restoreContext, api, 'grin');
          if (!wallet.mnemonic && !wallet.sessionSecrets?.grin) {
            return { ok: false, error: 'Wallet not unlocked' };
          }
          await ensureWasmInit();
          try {
            await authorizeOperation('sign', wallet, 'Sign this incoming Grin transfer');
            assertGrinSession();
            const controller = await getGrinController();
            const signed = sessionRef ? await controller.answerRetainedSend(sessionRef) : await controller.answerSend({ armored: s1Armored, ...(relayId ? { relayId, localUserId: grinUserId } : {}), ...(restoreContext ? { restoreContext } : {}) });
            // When the S1 came from a Smirk relay row (Inbox tap), post
            // the S2 back via the relay's `sign` endpoint so the
            // sender's queue advances and the row moves from
            // pending_to_sign → pending_to_finalize on their side.
            // Manual-paste flows have no relayId; sender gets the S2
            // from the clipboard copy instead.
            // Relay back the S2 so the sender's `pending_to_finalize`
            // counter ticks immediately. If this fails the receiver is
            // still in a valid state: their S2 is in `signed.armored`
            // and they can hand it to the sender out-of-band. Surface
            // the failure so the UI can render a "copy manually" hint
            // instead of silently lying about success.
            // Deliver the S2 back over the item's transport: a Nostr gift-wrap
            // item (relayId packs the counterparty) is answered with a gift-wrap
            // response; a backend item hits the relay's `sign` endpoint. Either
            // way the receiver is still valid on failure: their S2 is in
            // `signed.armored` for manual hand-off.
            let relayDeliveryFailed = false;
            if (relayId) {
              const relayRes = await respondToInboxItem({
                controller, sessionRef: signed.sessionRef,
              });
              if (relayRes.error) {
                console.warn('[smirk-popup] Cached S2 delivery failed');
                relayDeliveryFailed = true;
              }
            }
            return {
              ok: true,
              slate_id: signed.sessionRef.slateId,
              s2_armored: signed.armored,
              sessionRef: signed.sessionRef,
              amount_atomic: String(signed.amount),
              relay_delivery_failed: relayDeliveryFailed,
            };
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        }}
        onExit={() => void navigate('home')}
      />
    );
  }

  // Inbox → "+ Paste a slatepack" universal entry point. Inspects the
  // sta field and routes to the appropriate downstream wizard so the
  // user never has to know if they have an S1 / S2 / I1 / I2 in their
  // clipboard; they just paste once and we figure out what to do.
  if (route.current === 'home/inbox/paste') {
    return (
      <InboxPasteRouter
        onReadClipboard={async () => navigator.clipboard.readText()}
        onDispatch={async (armored) => {
          if (restoreContext) assertRestoreAssetReady(restoreContext, api, 'grin');
          if (!wallet.mnemonic && !wallet.sessionSecrets?.grin) {
            return { ok: false, error: 'Wallet not unlocked' };
          }
          // A GoblinPay pay-link (goblin:/nostr:) isn't a slatepack. Parse it
          // and pre-fill the Send flow (Grin to the recipient npub, amount from
          // the link). The handoff refuses unsupported checkout requirements.
          const pasted = armored.trim();
          if (isGoblinPayUri(pasted)) {
            let pay;
            try {
              pay = parseGoblinPayUri(pasted);
            } catch (e) {
              return { ok: false, error: e instanceof Error ? e.message : 'Invalid pay link' };
            }
            // The draft and the route are one write (send-handoff.ts). A Send
            // draft in progress is replaced only if the user agrees, and a
            // Grin payment waiting for its reply never is: its sender context
            // lives only in Send.
            return openPayLinkInSend(store, pay, (question) => confirmAction(question, actionDialog.signal), () => { assertDialogCurrent(); assertGrinSession(); });
          }
          await ensureWasmInit();
          // Derive the slatepack secret upfront so we can decrypt
          // encrypted slatepacks. Plain slatepacks work too; wasm's
          // unpackWithSecret handles both modes.
          const secretKeyHex = grinSlatepackSecret(grinKeySource(wallet));
          let inspected;
          try {
            inspected = inspectSlatepack(armored, secretKeyHex);
          } catch (e) {
            return {
              ok: false,
              error: e instanceof Error ? e.message : 'Failed to parse slatepack',
            };
          }
          switch (inspected.sta) {
            case 'S1': {
              await store.update((s) => {
                s.wizards['grin-paste-incoming'] = {
                  step: 1,
                  startedAt: Date.now(),
                  fields: { armoredIncoming: armored },
                };
              });
              void navigate('home/receive/grin-incoming');
              return { ok: true };
            }
            case 'I1': {
              try {
                const wizard = await prepareGrinInvoiceWizard(await getGrinController(), armored, restoreContext ?? undefined);
                await store.update(state => { state.wizards['grin-pay-invoice'] = wizard; });
                await navigate('home/inbox/pay-invoice');
                return { ok: true };
              } catch { return { ok: false, error: 'The invoice quote could not be retained. Its original Slatepack was preserved.' }; }
            }
            case 'S2': {
              // Pre-fill the SendWizard's S2 textarea + clipboard fallback.
              await store.update((s) => {
                const w = s.wizards.send;
                if (w) w.fields.grinPastedS2 = armored;
              });
              void copyText(armored).catch(() => undefined);
              void navigate('home/send');
              return { ok: true };
            }
            case 'I2': {
              await store.update((s) => {
                const w = s.wizards['grin-request'];
                if (w) w.fields.pastedI2 = armored;
              });
              void copyText(armored).catch(() => undefined);
              void navigate('home/receive/grin-request');
              return { ok: true };
            }
            case 'S3':
            case 'I3':
              return {
                ok: false,
                error: `This slatepack is already finalized (${inspected.sta}) — nothing left to do.`,
              };
            default:
              return {
                ok: false,
                error: `Unknown slate state "${inspected.sta}". Expected S1/S2/I1/I2.`,
              };
          }
        }}
        onExit={() => void navigate('inbox/grin')}
      />
    );
  }

  // Inbox → "+ Paste tip link" entry point for public tips shared as
  // smirk.cash/tip/<id>#<fragment> URLs. Public tips never appear in
  // the received-tips list (they're not addressed to a username); this
  // is the only path for the URL holder to claim. Parses the URL,
  // fetches via getPublicSocialTip (unauthenticated, server doesn't
  // know who is claiming), decrypts the spend key with the fragment,
  // and sweeps to the user's wallet.
  if (route.current === 'home/inbox/paste-tip') {
    return (
      <PasteTipLinkScreen
        onReadClipboard={async () => navigator.clipboard.readText()}
        onClaim={async (url) => {
          if (!wallet.mnemonic && !wallet.sessionSecrets?.grin) {
            return { ok: false, error: 'Wallet not unlocked' };
          }
          const userId = session?.bootstrap?.userId;
          if (!userId) {
            return { ok: false, error: 'No active session — wallet not bootstrapped' };
          }
          const parsed = parseShareUrl(url);
          if (!parsed) {
            return {
              ok: false,
              error: 'Not a recognised Smirk tip link. Expected smirk.cash/tip/<id>#<key>.',
            };
          }
          const outcome = await claimPublicTip(
            wallet,
            userId,
            parsed.tipId,
            parsed.fragmentKey,
            restoreContext ?? undefined,
          );
          if (!outcome.ok) return { ok: false, error: outcome.error };
          const claimedAssetId = outcome.assetId;
          const claimedAmount = outcome.amountAtomic;
          // Auto-unhide the swept asset so the funds show up on Home,
          // matching the received-tips flow.
          if (claimedAssetId) {
            await store.update((s) => {
              if ((s.ui.hiddenAssets ?? []).includes(claimedAssetId)) {
                s.ui.hiddenAssets = withAssetVisibility(
                  s.ui.hiddenAssets ?? [],
                  claimedAssetId,
                  true,
                );
              }
            });
          }
          void onRefresh();
          const success: { ok: true; assetId?: string; amountAtomic?: bigint; confirming?: boolean } = {
            ok: true,
          };
          if (claimedAssetId !== undefined) success.assetId = claimedAssetId;
          if (claimedAmount !== undefined) success.amountAtomic = claimedAmount;
          if (outcome.confirming) success.confirming = true;
          // The claim result lives only in this screen's memory; a relaunch
          // opens Home rather than an empty paste box.
          markResultShown(router, 'home/inbox/paste-tip');
          return success;
        }}
        onExit={() => void navigate('inbox/tips')}
      />
    );
  }

  if (route.current === 'home/inbox/pay-invoice') {
    return (
      <GrinPayInvoiceWizard
        assetId="grin"
        onCancelPrepared={async (ref) => { await (await getGrinController()).cancelBeforeExposure(ref); }}
        onResume={async (ref) => (await getGrinController()).resume(ref)}
        onReadClipboard={async () => navigator.clipboard.readText()}
        onCopy={(text) => void copyText(text).catch(() => undefined)}
        onInspect={async (i1Armored, relayId) => {
          try {
            await ensureWasmInit(); assertGrinSession();
            const quote = await (await getGrinController()).quoteInvoice({ armored: i1Armored, ...(relayId ? { relayId, localUserId: grinUserId } : {}), ...(restoreContext ? { restoreContext } : {}) });
            return { ok: true, sta: 'I1', amount: quote.amount, fee: quote.fee, slate_id: quote.sessionRef.slateId,
              sessionRef: quote.sessionRef, quoteId: quote.quoteId };
          } catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'Grin quote refused' }; }
        }}
        onSign={async ({ sessionRef, quoteId, approvedFee, relayId }) => {
          if (restoreContext) assertRestoreAssetReady(restoreContext, api, 'grin');
          if (!wallet.mnemonic && !wallet.sessionSecrets?.grin) {
            return { ok: false, error: 'Wallet not unlocked' };
          }
          await ensureWasmInit();
          try {
            await authorizeOperation('send', wallet, 'Sign and pay this Grin invoice');
            assertGrinSession();
            const controller = await getGrinController();
            const signed = await controller.answerInvoice({ sessionRef, quoteId, approvedFee });
            // See `signGrinSlatepack` rationale at the receiver-S2
            // handler above: receiver is in a valid state regardless,
            // surface a flag for the UI to render a fallback hint.
            let relayDeliveryFailed = false;
            if (relayId) {
              const relayRes = await respondToInboxItem({
                controller, sessionRef: signed.sessionRef,
              });
              if (relayRes.error) {
                console.warn('[smirk-popup] Cached I2 delivery failed');
                relayDeliveryFailed = true;
              }
            }
            return {
              ok: true,
              slate_id: signed.sessionRef.slateId, sessionRef: signed.sessionRef,
              i2_armored: signed.armored, amount_atomic: String(signed.amount),
              relay_delivery_failed: relayDeliveryFailed,
            };
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        }}
        onExit={() => void navigate('inbox/grin')}
      />
    );
  }

  // `home/tip` opens the Tip composer with the default-asset heuristic.
  // `home/tip/<assetId>` arrives from a per-asset detail screen's Tip
  // button and pre-selects that asset, much less surprising than
  // landing on whatever asset has the biggest balance.
  const paying = route.current === 'home/pay';
  if (paying || route.current === 'home/tip' || route.current.startsWith('home/tip/')) {
    const intent = paying ? pay?.intent : undefined;
    const available = tipAssets();
    if (paying && (!intent || !available.length || (intent.asset && !available.includes(intent.asset)))) {
      return <section><p role="status">Payment unavailable. Return to the recipient to start again.</p>
        <Button onClick={() => void navigate('home')}>Back to wallet</Button></section>;
    }
    const tipPrefilledAsset = intent?.asset ?? (route.current.startsWith('home/tip/')
      ? route.current.substring('home/tip/'.length) : undefined);
    const tipRoute = route.current;
    return (
      <TipMaker
        key={intent?.id ?? tipRoute}
        {...(intent ? { pay: intent } : {})}
        renderPaymentRecovery={asset => <WowPaymentRecoveryPanel key={asset} wallet={wallet} asset={asset} tipReview />}
        // Tip composer respects both the per-asset socialTipping
        // capability (future assets can opt out of being tip-able)
        // and the user's hide-list. See SendWizard for the
        // capability + visibility double-gating pattern.
        assetIds={intent?.asset ? [intent.asset] : available}
        {...(tipPrefilledAsset ? { prefilledAssetId: tipPrefilledAsset } : {})}
        // All 5 assets wired: BTC/LTC fresh-keypair, XMR/WOW
        // fresh-primary-keypair + LWS registration, Grin
        // voucher-pattern via createGrinVoucher (primitives in
        // crates/grin-ext::voucher, 588ee2c).
        resolveBalance={(assetId) => {
          const b = (
            session?.balances as
              | Record<string, { confirmed: bigint } | undefined>
              | undefined
          )?.[assetId];
          return b?.confirmed ?? 0n;
        }}
        parseAmount={parseAmount}
        // A person tip is a link tip whose claim key rides a gift wrap to the
        // recipient's npub, so it needs no backend capability beyond tips.
        // Passed by reference: an inline arrow is a new function on every
        // render, and each balance poll re-ran the lookup.
        resolveRecipient={resolveTipRecipient}
        formatUsd={estimate}
        onSubmit={async (fields) => {
          const target = fields.recipient;
          if (paying && (!target || (intent?.recipient && target.pubkeyHex !== intent.recipient.pubkeyHex)
            || (intent?.asset && intent.asset !== fields.assetId))) {
            return { ok: false, error: 'Check the recipient and asset again.' };
          }
          const scope = backendScope(api);
          if (target) {
            if (!target.npub || !available.includes(fields.assetId)) return { ok: false, error: 'Payment unavailable.' };
            const amount = formatAmountWithTicker(fields.amountAtomic, fields.assetId);
            const approved = await confirmPersonTip(
              `${amount} to ${target.npub}\n${target.handle ?? 'Nostr public key'}\nThe recipient must claim this tip. Network fees apply.`, actionDialog.signal);
            if (!approved) return { ok: false, error: 'Tip canceled. Nothing was sent.' };
            if (!scope.current() || !actionDialog.isCurrent() || !await confirmTipRecipient(target)) {
              return { ok: false, error: 'Recipient could not be verified. Check the full key before trying again.' };
            }
          }
          if (restoreContext) assertRestoreAssetReady(restoreContext, api, fields.assetId);
          await ensureWasmInit();
          if (target) {
            if (!scope.current() || !actionDialog.isCurrent()) return { ok: false, error: 'Payment context changed.' };
            assertDialogCurrent();
          }
          // Grin voucher tips are scan-based (non-custodial): thread the view-only
          // rewind hash + the client pending overlay so createGrinTip can select
          // inputs and reserve child indices.
          const grinRewindHash = (wallet.mnemonic || wallet.sessionSecrets?.grin)
            ? grinRewindHashFromMnemonic(grinKeySource(wallet))
            : undefined;
          const outcome = await dispatchSocialTip({
            wallet,
            senderUserId: grinUserId,
            fields,
            grinPending: grinOverlay,
            ...(restoreContext ? { restoreContext } : {}),
            ...(grinRewindHash ? { grinRewindHash } : {}),
            // Gift-wrap the claim key from the ACTIVE identity, so a burner or
            // imported identity sends as itself, and its own history copy lands
            // in its own inbox.
            deliverPersonTip: async (recipientPubkeyHex, tip) => {
              const identity = await getActiveNostrIdentity(requireNostrKeySource(wallet));
              return deliverNpubTip(createNostrChannelIO(identity), recipientPubkeyHex, tip);
            },
            // Record pendingOutgoing on tip broadcast so the sender's
            // balance reflects the deduction immediately; matches the
            // SendWizard onSubmit flow above. Without this, XMR/WOW
            // tips look like nothing happened for ~1-2 minutes (until
            // LWS reflects the spend), which is what made the failed
            // 3 WOW tip look like a no-op to the user.
            onBroadcast: async (e) => {
              await store.update((s) => {
                s.pendingOutgoing.push({
                  asset: e.assetId,
                  txHash: e.txid,
                  amount: e.amountAtomic.toString(),
                  fee: e.feeAtomic.toString(),
                  recipient: e.recipient,
                  submittedAt: Date.now(),
                  context: { kind: 'tip-fund', tipId: e.tipId },
                  ...(e.inputs && e.inputs.length > 0
                    ? { inputs: e.inputs }
                    : {}),
                  ...(e.inputsTotalAtomic !== undefined
                    ? { inputsTotal: e.inputsTotalAtomic.toString() }
                    : {}),
                });
              });
            },
          });
          // The composer holds its result only in memory; mark the route so a
          // relaunch opens Home instead of an empty composer, as if unsent.
          if (outcome.ok || outcome.recoveryTipId) markResultShown(router, tipRoute);
          return outcome;
        }}
        onExit={() => void navigate(intent?.origin ?? 'home')}
        resolveIcon={resolveIcon}
      />
    );
  }

  // Default: Home root.

  // Funds the older-address check found (see legacy-funds.ts). The check runs
  // after unlock in the background, so listen for its record landing as well as
  // reading it on mount.
  const [legacyFundsCount, setLegacyFundsCount] = useState(0);
  useEffect(() => {
    const slots = [legacyCheckRecordKey(wallet.fingerprint), legacyReminderKey(wallet.fingerprint)];
    let active = true;
    let revision = 0;
    const apply = async () => {
      const request = ++revision;
      try {
        const [record, reminders] = await Promise.all([readLegacyCheck(wallet.fingerprint), readLegacyReminders(wallet.fingerprint)]);
        if (active && request === revision) setLegacyFundsCount(legacyReminderCount(record?.findings ?? [], reminders));
      } catch {
        // An unreadable preference must not silently hide findings.
        const record = await readLegacyCheck(wallet.fingerprint);
        if (active && request === revision) setLegacyFundsCount((record?.findings ?? []).filter(legacyFindingNeedsAttention).length);
      }
    };
    void apply();
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && slots.some(slot => slot in changes)) void apply();
    };
    chrome.storage.onChanged.addListener(onChanged);
    const timer = setInterval(() => void apply(), 60000);
    return () => { active = false; clearInterval(timer); chrome.storage.onChanged.removeListener(onChanged); };
  }, [wallet.fingerprint]);

  // Sent public tips whose funding has buried past the per-asset
  // confirmation gate: the URL we minted at create time is now safe
  // to actually distribute. v0.2.4 surfaced this as a banner on its
  // WalletView; v0.3 dropped it and senders had no cue. We poll on
  // mount + every 60s so a tip that matures while Home is open
  // lights up the banner without a manual refresh.
  const [readyToShareCount, setReadyToShareCount] = useState(0);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      // Opt-in: no tips capability → no sent-tips poll (skips a recurring 404).
      if (!capHasTips(await loadCapabilities(api))) {
        if (alive) setReadyToShareCount(0);
        return;
      }
      const r = await api.getSentSocialTips().catch(() => null);
      const rows = r?.data?.tips ?? [];
      const ready = rows.filter(
        (t) =>
          t.is_public &&
          t.status === 'pending' &&
          (t.funding_confirmations ?? 0) >= (t.confirmations_required ?? 1),
      );
      if (alive) setReadyToShareCount(ready.length);
    };
    const stop = startBackgroundPoll(api, tick, 60_000, { immediate: true });
    return () => {
      alive = false;
      stop();
    };
  }, []);

  const balances = session?.balances;
  const prices = session?.prices;
  const visible = visibleAssetIds(sessionState, listAssets(), caps);
  const total = homeTotal(
    balances ? visible.filter(a => !skippedAsset(a.id)).map(a => ({
      id: a.id, ticker: a.ticker, balance: balances[a.id as keyof Balances],
    })) : [],
    !!session?.error,
  );
  const totalDisplay = unit === 'Off' ? 'Native balances'
    : equivalent(unit, prices, total.amounts, false);

  // Collect any asset that LWS reports as still catching up. These
  // are the wallets where the displayed balance is provisional until
  // the scanner reaches the chain tip, and where "0" is "waiting"
  // rather than "broken". UX needs to make that distinction obvious.
  const scanningAssets = balances
    ? (Object.entries(balances) as Array<[string, Balances[keyof Balances]]>).filter(
        ([, b]) => b.scanProgress !== undefined,
      )
    : [];

  return (
    <HomeTab
      balance={{
        totalDisplay,
        denominationLabel: unit === 'Off' ? 'Equivalents off'
          : homeTotalLabel(unit, !!totalDisplay, session?.refreshing ?? false, total),
        hidden: balancesHidden,
        onToggleHidden: toggleBalancesHidden,
        ...(!balancesHidden && capAllowsPrices(caps) ? {
          onCycleDenomination: () => void store.update(s => {
            s.ui.denomination = units[(units.indexOf(displayUnit(s.ui.denomination)) + 1) % units.length]!;
          }),
        } : {}),
        loading: session?.refreshing ?? false,
        // Escalating freshness cue: subtle "updating" dot on a live refresh,
        // amber warning after 30s of failed refreshes, red error after 60s.
        // Time-since-last-success based, so a single blip stays quiet.
        freshness: {
          refreshing: session?.refreshing ?? false,
          lastSuccessAt: session?.lastSuccessAt ?? null,
          lastAttemptFailed: session?.lastRefreshFailed ?? false,
        },
      }}
      actions={{
        // Tip is opt-in: hidden when the backend advertises no social tips.
        showTip,
        onTip: () => void navigate('home/tip'),
        onSend: () => void navigate('home/send'),
        onReceive: () => void navigate('home/receive'),
        onSwap: () => void switchTab('swap'),
      }}
      assets={visible.map((a) => {
        const b = balances?.[a.id as keyof Balances];
        const hasLockedConcept =
          a.id === 'xmr' || a.id === 'wow' || a.id === 'grin';
        // Defense-in-depth: for chains with a `locked` concept, once
        // LWS reflects the spend (locked > 0), the change output is
        // already on-chain & accounted for. Suppress all in-flight
        // adjustments: subtracting on top would double-count, the
        // legacy-839e001 failure mode.
        const lwsReflectsSpend =
          hasLockedConcept &&
          b !== undefined &&
          b.locked !== undefined &&
          b.locked > 0n;
        const entries = sessionState.pendingOutgoing ?? [];
        // UTXO: the backend's `confirmed` counts a spend's inputs until it
        // is mined, so deduct whichever is larger, our in-flight entries or
        // the backend's mempool debit (its negative `unconfirmed`).
        const isUtxo = a.id === 'btc' || a.id === 'ltc';
        const sendingAmount = lwsReflectsSpend
          ? 0n
          : isUtxo
            ? utxoAvailableDeduction(entries, a.id, b ? b.pending : 0n)
            : pendingOutgoingTotalWithFee(entries, a.id);
        // For CryptoNote/Grin during in-flight: subtract the entire
        // input total from displayed-available (change isn't spendable
        // until lock window passes), and add (inputsTotal − amount −
        // fee) to displayed-locked as the expected change. For UTXO:
        // change is immediately spendable, so subtract only amount+fee.
        const availableDeduction =
          !lwsReflectsSpend && hasLockedConcept
            ? inFlightInputsTotal(entries, a.id)
            : sendingAmount;
        const expectedLocked =
          !lwsReflectsSpend && hasLockedConcept
            ? expectedLockedChange(entries, a.id)
            : 0n;
        const rawConfirmed = b ? b.confirmed : 0n;
        const rawLocked = b && b.locked !== undefined ? b.locked : 0n;
        const displayedConfirmed =
          rawConfirmed - availableDeduction < 0n
            ? 0n
            : rawConfirmed - availableDeduction;
        const displayedLocked = rawLocked + expectedLocked;
        const rowState = balanceState(b, !!session?.error);
        const rowEstimate = !balancesHidden && available(b) && !session?.error &&
          !skippedAsset(a.id) && unit !== a.ticker && displayedConfirmed !== 0n
          ? estimate(a.id, displayedConfirmed) : null;
        return {
          assetId: a.id,
          balanceAtomic: displayedConfirmed,
          ...(rowEstimate ? { fiatDisplay: '≈ ' + rowEstimate } : {}),
          ...(skippedAsset(a.id) ? { unavailableLabel: 'Not restored' }
            : rowState === 'unknown' ? { unavailableLabel: session?.refreshing ? 'Updating' : 'Unavailable' }
            : rowState !== 'observed' ? { unavailableLabel: balanceStateLabel[rowState] } : {}),
          ...(b && b.pending > 0n ? { pendingAtomic: b.pending } : {}),
          ...(displayedLocked > 0n ? { lockedAtomic: displayedLocked } : {}),
          ...(sendingAmount > 0n ? { sendingAtomic: sendingAmount } : {}),
          loading: !balances && session?.refreshing === true,
          hidden: balancesHidden,
        };
      })}
      onAssetClick={(id) => void navigate(`home/asset/${id}`)}
      resolveIcon={resolveIcon}
      topNotice={
        <>
          {nostrLinkPrompt && (
            <details data-testid="nostr-link-consent" class="smirk-handle-invite">
              <summary>Let people find you on Nostr</summary>
              <div>
                <p>Publish <b>{nostrLinkPrompt}@{instanceHomeDomain()}</b> with your public key so
                  people can find and message you. Your private keys stay on this device.</p>
                <Button variant="secondary" onClick={declineNostrLink}>Not now</Button>
                <Button onClick={() => void confirmNostrLink()}>Link handle</Button>
              </div>
            </details>
          )}
          {(() => {
            // Sustained-failure warning: balances stayed stale past the threshold,
            // so the numbers on screen are last-known, not live. See
            // balancesStaleSince / BALANCE_STALE_WARN_MS.
            const since = session?.balancesStaleSince ?? null;
            if (!since || Date.now() - since < BALANCE_STALE_WARN_MS) return null;
            const mins = Math.floor((Date.now() - since) / 60_000);
            return (
              <div
                data-testid="balance-stale-warning"
                style={{
                  fontSize: 12,
                  lineHeight: 1.4,
                  padding: '8px 12px',
                  borderRadius: 8,
                  marginBottom: 8,
                  background: 'var(--smirk-bg-sunken)',
                  border: '1px solid var(--smirk-warning, #b8860b)',
                  color: 'var(--smirk-fg-muted)',
                }}
              >
                ⚠ Couldn't reach the backend for {mins} min — showing your last-known
                balances. They'll update as soon as the connection recovers.
              </div>
            );
          })()}
          <WalletReview wallet={wallet} basic={basicSwap}
            hasTips={readyToShareCount > 0 || tips.some(t => !t.confirming && t.fundingConfirmations >= t.confirmationsRequired)}
            open={asset => void store.update(state => {
              assertDialogCurrent();
              state.route = {current: `home/asset/${asset}`, params:{checkPayment:true}};
            })}
            swaps={() => void navigate('swap/native/saved')}
            tips={<>
          {(() => {
            const claimable = tips.filter(
              (t) => !t.confirming && t.fundingConfirmations >= t.confirmationsRequired,
            );
            if (claimable.length === 0) return null;
            const single = claimable.length === 1 ? claimable[0] : undefined;
            return (
              <ClaimableTipsBanner
                count={claimable.length}
                {...(single
                  ? {
                      singleTip: {
                        assetId: single.assetId,
                        amountAtomic: single.amountAtomic,
                      },
                    }
                  : {})}
                onView={() => void navigate('inbox/tips')}
              />
            );
          })()}
          <ReadyToShareTipsBanner
            count={readyToShareCount}
            onView={() => void navigate('settings/sent-tips')}
          />
            </>} />
          <LegacyFundsBanner
            count={legacyFundsCount}
            onView={() => void navigate('settings/old-addresses')}
          />
          {scanningAssets.length > 0 ? (
            <ScanProgressBanner
              entries={scanningAssets.map(([assetId, b]) => scanEntryForDisplay(
                assetId, { ...b, scanProgress: b.scanProgress! }, session,
              ))}
              scope={JSON.stringify([wallet.fingerprint, api.getBaseUrl(), api.getBackendGeneration()])}
            />
          ) : null}
        </>
      }
      footer={<>
        <EthereumRow available={caps?.features.eth_account === true} onOpen={() => void navigate('home/ethereum')} />
        {session?.error ? (
          <div
            style={{
              fontSize: 11,
              color: '#ff6b6b',
              textAlign: 'center',
              padding: '6px 0',
            }}
          >
            {session.error}
            {/* Several sign-in failures are fixed only by re-entering the
                passphrase, and the message says exactly that. With no control
                here there is nothing to press: the unlock prompt is reachable
                only by locking, and the sole Lock button sits at the bottom of
                Settings. Reading it on the home screen and having to hunt, or
                shorten the auto-lock timeout to force a lock, is how someone
                concludes the wallet is stuck. */}
            {/re-unlock the wallet/i.test(session.error) ? (
              <div style={{ marginTop: 6 }}>
                <button
                  onClick={() => void onLock()}
                  data-testid="home-error-relock-btn"
                  style={{
                    padding: '4px 10px',
                    background: 'rgba(255,255,255,0.06)',
                    border: '1px solid rgba(255,107,107,0.5)',
                    borderRadius: 6,
                    color: 'inherit',
                    fontFamily: 'inherit',
                    fontSize: 11,
                    cursor: 'pointer',
                  }}
                >
                  Lock and re-unlock
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </>}
    />
  );
}


// ----- Stubbed wallet ops (replaced incrementally) -----
//
// The v0.2-era stub wallet ops (stubValidateAddress / stubSubmit /
// stubResolveAddress) are gone: every path is wired to the real wallet. The
// tripwire that used to live here threw unconditionally whenever
// VITE_SMIRK_RELEASE=true, so once the stubs were replaced it could only ever
// break a release build. That is why the flag was never set by anything that
// cuts zips, and why it has gated nothing for the whole v0.3 cycle.
//
// Removed rather than "fixed": a guard whose condition can no longer occur is
// not protection, it is a landmine. If a future tripwire needs the release
// flag, it is now free to use it and will actually run.


// ============================================================================
// Approval mode: the SW opens us as a standalone popup window with URL
// `popup.html#approval/<id>` when a dapp asks for user consent. We mount
// `<ApprovalApp />` instead of the normal `<App />` in that case. Same
// build, same wallet singletons, different UI.
// ============================================================================

/** Parse the approval id from `window.location.hash`, or null. */
function parseApprovalId(): string | null {
  const h = window.location.hash || '';
  const m = h.match(/^#approval\/([A-Za-z0-9_-]+)/);
  return m && m[1] ? m[1] : null;
}


// signMessage logic moved to `../dapp-popup/signers.ts` and is
// invoked by `executeApproval`. Same code, single source of truth,
// reused by the desktop BrowseTab modal.

/**
 * The wallet UI, started over whenever another context moves this window to a
 * different backend.
 *
 * Everything the window holds for a backend lives in React state: the session
 * (that backend's user id and scan heights), its capabilities, an open
 * Messages subscription to its relay, the Feed's relay connection, inbox
 * items. `bootBackendSelection` re-points `api` when another window switches
 * or resets, but none of that state followed, so a second window kept polling
 * the old backend's user id against the new one and kept its relays. Keying
 * the app on the move remounts it: every effect's cleanup closes what it
 * opened, and the new mount signs in at the new backend.
 *
 * A switch made in THIS window does not come through here (the subscription
 * skips a context already on the selection); `dropBackendSession` handles it.
 */
function BackendScopedApp() {
  const [moves, setMoves] = useState(0);
  useEffect(() => onBackendMovedElsewhere(() => setMoves((n) => n + 1)), []);
  return <App key={moves} />;
}

// Configure the API backend before the UI bootstraps: build default → durable
// user selection → re-applied on a cross-context switch or reset, which also
// starts the wallet UI over (BackendScopedApp). See backend-boot.ts. Sessions
// wait for the durable selection (`startSession`).
const backendSelectionApplied = followBackendSelection(bootBackendSelection);

const root = document.getElementById('root');
if (root) {
  const approvalId = parseApprovalId();
  const page = approvalId ? <ApprovalApp approvalId={approvalId} />
    : isPortableFollowerRecoveryRoute(window.location.href) ? <PortableFollowerRecoveryEntry backendReady={backendSelectionApplied} />
    : <BackendScopedApp />;
  const linkedLogin = !IS_DESKTOP && /^#desktop-login\/([a-z0-9]+-[a-z0-9]+)$/.exec(location.hash);
  render(linkedLogin ? <LinkedWebsiteLogin id={linkedLogin[1]!}/> : IS_DESKTOP ? page : <DesktopLinkGate>{page}</DesktopLinkGate>, root);
}

function GrinExchangeRecovery(props: {
  open: () => Promise<GrinSessionController>;
  onOpen: (saved: import('@smirk/core').GrinSessionSummary) => Promise<void>;
  onBack: () => void;
}) {
  const [rows, setRows] = useState<import('@smirk/core').GrinSessionSummary[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = async (more = false) => {
    setBusy(true); setError('');
    let controller: GrinSessionController | undefined;
    try {
      controller = await props.open();
      const page = await controller.listSummaries(20, more ? rows.at(-1)?.sessionRef : undefined);
      setRows(previous => more ? [...previous, ...page] : page);
    } catch { setError('Saved exchanges could not be read. Their records were preserved.'); }
    finally { await controller?.close(); setBusy(false); }
  };
  useEffect(() => { void load(); }, []);
  return <div data-testid="grin-recovery" style={{ padding: 12 }}>
    <Button variant="secondary" onClick={props.onBack}>Back</Button>
    <h2>Saved Grin exchanges</h2>
    <p>Submission is not confirmation. Uncertain signed exchanges keep their input holds.</p>
    {rows.map(saved => <div key={saved.sessionRef.slateId} style={{ marginBottom: 8 }}>
      <div>{saved.role} {saved.flow}: {saved.phase.replaceAll('_', ' ')}</div>
      <Button data-testid="grin-open-exchange" disabled={busy || saved.phase === 'cancelled'} onClick={async () => {
        setBusy(true); let controller: GrinSessionController | undefined;
        try { controller = await props.open(); await props.onOpen(await controller.resume(saved.sessionRef)); }
        catch { setError('This exchange cannot continue in the current wallet session. Its record was preserved.'); }
        finally { await controller?.close(); setBusy(false); }
      }}>Open exchange</Button>
    </div>)}
    {error && <p data-testid="grin-status">{error}</p>}
    <Button data-testid="grin-more-exchanges" disabled={busy} onClick={() => { void load(true); }}>Load more</Button>
  </div>;
}
