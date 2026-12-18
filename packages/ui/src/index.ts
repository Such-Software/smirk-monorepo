/**
 * @smirk/ui: shared Preact components for the Smirk wallet.
 *
 * Drives the action-centric redesign described in
 * `smirk-monorepo/docs/UI_DESIGN.md`. Components are presentational and
 * registry-driven: they take asset ids (not hardcoded chains) and
 * render against `@smirk/assets` definitions.
 *
 * Consumers (extension popup, Capacitor mobile, Tauri desktop) wrap
 * these with their own platform-specific wiring (storage, navigation,
 * icon assets, fiat-rate fetching) but share the visual surface.
 *
 * @example
 * ```tsx
 * import { BalanceCard, ActionButton, ActionRow, formatAmount } from '@smirk/ui';
 * import { listAssets } from '@smirk/assets';
 *
 * function Home() {
 *   return (
 *     <>
 *       <ActionRow>
 *         <ActionButton label="Tip"   icon="🎁" onClick={...} />
 *         <ActionButton label="Send"  icon="↗"  onClick={...} />
 *         <ActionButton label="Swap"  icon="⇄"  onClick={...} />
 *         <ActionButton label="Claim" icon="📥" onClick={...} />
 *       </ActionRow>
 *       {listAssets().map((a) => (
 *         <BalanceCard key={a.id} assetId={a.id} balanceAtomic={...} />
 *       ))}
 *     </>
 *   );
 * }
 * ```
 */

// ----- Components -----
export { copyText } from './clipboard';
export { CopyableNpub } from './components/CopyableNpub';
export type { CopyableNpubProps } from './components/CopyableNpub';

export { ActionButton, ActionRow } from './components/ActionButton';
export type { ActionButtonProps, ActionRowProps } from './components/ActionButton';

export { Button } from './components/Button';
export type { ButtonProps } from './components/Button';

export { AssetIcon } from './components/AssetIcon';
export type { AssetIconProps } from './components/AssetIcon';

export { BalanceCard } from './components/BalanceCard';
export type { BalanceCardProps } from './components/BalanceCard';
export { AssetDetailScreen } from './components/AssetDetailScreen';
export type {
  AssetDetailScreenProps,
  AssetDetailTxRow,
  OutgoingContext,
  SentRecordSummary,
  SparklinePoint,
} from './components/AssetDetailScreen';
export { TxDetailSheet, buildTxDetail } from './components/TxDetailSheet';
export type { TxDetailModel, TxDetailField, TxDetailAction } from './components/TxDetailSheet';
export { SentTipsScreen } from './components/SentTipsScreen';
export type { SentTipRow, SentTipsScreenProps } from './components/SentTipsScreen';

export { UnifiedBalance, HomeActionRow } from './components/UnifiedBalance';
export type {
  UnifiedBalanceProps,
  HomeActionRowProps,
} from './components/UnifiedBalance';

export {
  FreshnessCue,
  computeFreshnessLevel,
  FRESHNESS_WARN_MS,
  FRESHNESS_ERROR_MS,
} from './components/FreshnessCue';
export type { FreshnessCueProps, FreshnessLevel } from './components/FreshnessCue';

export { HomeTab } from './components/HomeTab';
export type { HomeTabProps, HomeAssetRow } from './components/HomeTab';

export { ClaimableTipsBanner } from './components/ClaimableTipsBanner';
export type { ClaimableTipsBannerProps } from './components/ClaimableTipsBanner';

export { ReadyToShareTipsBanner } from './components/ReadyToShareTipsBanner';
export type { ReadyToShareTipsBannerProps } from './components/ReadyToShareTipsBanner';

export {
  SwapTab,
  BookAnalysisPanel,
  TROCADOR_WIZARD_ID,
  THORCHAIN_WIZARD_ID,
  NONLOGS_WIZARD_ID,
  swapProviderCards,
  swapSettled,
  openSendFromDeposit,
  retainedSwapStep,
} from './components/SwapTab';
export type {
  SwapTabProps,
  SwapQuoteSummary,
  SwapInFlight,
  SwapSummary,
  OpenSendHandler,
  SwapKindBadge,
  SwapProviderStatus,
  ThorchainHandlers,
  ProviderHandlers,
  BookAnalysisView,
  ShownProviderCard,
} from './components/SwapTab';

export { SendWizard } from './components/SendWizard';
export { SEND_WIZARD_ID, prepareSendDraft, sendShowsReceipt, sendSubmissionUnverified } from './components/send-draft';
export type {
  SendWizardProps,
  SendFields,
  SendSubmitResult,
  GrinBuildSlateResult,
  GrinBuildSlateOutcome,
  GrinFinalizeResult,
  GrinFinalizeOutcome,
} from './components/SendWizard';

export {
  GrinRequestWizard,
  GRIN_REQUEST_WIZARD_ID,
  grinRequestDone,
} from './components/GrinRequestWizard';
export type {
  GrinRequestWizardProps,
  GrinRequestFields,
  GrinRequestBuildResult,
  GrinRequestBuildOutcome,
  GrinRequestFinalizeResult,
  GrinRequestFinalizeOutcome,
} from './components/GrinRequestWizard';

export {
  GrinPasteIncomingWizard,
  GRIN_PASTE_INCOMING_WIZARD_ID,
  grinPasteIncomingDone,
} from './components/GrinPasteIncomingWizard';
export type {
  GrinPasteIncomingWizardProps,
  GrinPasteIncomingFields,
  GrinPasteIncomingSignResult,
  GrinPasteIncomingSignOutcome,
} from './components/GrinPasteIncomingWizard';

export {
  GrinPayInvoiceWizard,
  GRIN_PAY_INVOICE_WIZARD_ID,
  grinPayInvoiceDone,
} from './components/GrinPayInvoiceWizard';
export type {
  GrinPayInvoiceWizardProps,
  GrinPayInvoiceFields,
  GrinPayInvoiceSignResult,
  GrinPayInvoiceSignOutcome,
} from './components/GrinPayInvoiceWizard';

export { ReceiveScreen } from './components/ReceiveScreen';
export type { ReceiveScreenProps } from './components/ReceiveScreen';

export { OnboardingWizard } from './components/OnboardingWizard';
export type {
  ExistingIdentity,
  ExistingSocial,
  OnboardingWizardProps,
  OnboardingRegistration,
} from './components/OnboardingWizard';
export { MigrationWizard } from './components/MigrationWizard';
export type { MigrationWizardProps } from './components/MigrationWizard';
export { BackendPicker } from './components/BackendPicker';
export type { BackendPickerProps, BackendProbeInfo, BackendCurrent, CommunityServer } from './components/BackendPicker';
export { IdentityPicker, IdentityAvatar, shortNpubDisplay } from './components/IdentityPicker';
export type { PickerIdentity, IdentitySource } from './components/IdentityPicker';

export { LockScreen } from './components/LockScreen';
export type { LockScreenProps } from './components/LockScreen';

export { ApprovalScreen } from './components/ApprovalScreen';
export type {
  ApprovalScreenProps,
  ApprovalRequest,
  ApprovalApproval,
  ApprovalOrigin,
  ApprovalAsset,
} from './components/ApprovalScreen';

export { TipMaker, looksLikeTipRecipient } from './components/TipMaker';
export { TipDetailSheet, tipTimeline, tipFundingPresentation } from './components/TipDetailSheet';
export type { TipDetail, TipDetailSheetProps, TimelineStep, TimelineState } from './components/TipDetailSheet';
export type {
  TipMakerProps,
  TipPlatform,
  RecentRecipient,
  TipRecipient,
  ResolveTipRecipient,
  TipSubmitFields,
  TipSubmitOutcome,
} from './components/TipMaker';

export { InboxTab, InboxClaims } from './components/InboxTab';
export type {
  InboxTabProps,
  InboxItem,
  InboxItemBase,
  InboxItemPendingToSign,
  InboxItemPendingToFinalize,
  InboxTipItem,
} from './components/InboxTab';

// ----- Shell -----
export { AppShell } from './components/shell/AppShell';
export type { AppShellProps } from './components/shell/AppShell';
export { BottomNav } from './components/shell/BottomNav';
export type { BottomNavProps } from './components/shell/BottomNav';

// ----- Embedded browser -----
// Pluggable chrome around a @smirk/dapp-browser controller. See
// `docs/EMBEDDED_BROWSER.md` for the architecture.
export { BrowserShell } from './components/browser/BrowserShell';
export type { BrowserShellProps } from './components/browser/BrowserShell';
export { BrowserUrlBar } from './components/browser/BrowserUrlBar';
export type { BrowserUrlBarProps } from './components/browser/BrowserUrlBar';
export { BrowserTabStrip } from './components/browser/BrowserTabStrip';
export type { BrowserTabStripProps } from './components/browser/BrowserTabStrip';
export {
  IframeBrowserContent,
  SMIRK_DAPP_POSTMESSAGE_CHANNEL,
} from './components/browser/IframeBrowserContent';
export type { IframeBrowserContentProps } from './components/browser/IframeBrowserContent';

// ----- State / hooks -----
export {
  StateProvider,
  isPopoutViewport,
  useIsPopout,
  useSessionState,
  useRoute,
  useWizard,
} from './state/hooks';
export type {
  StateProviderProps,
  UseRouteApi,
  UseWizardApi,
} from './state/hooks';

// ----- Themes -----
export type { Theme, ThemeTokens } from './themes';
export {
  defaultTheme,
  bitcoinTheme,
  litecoinTheme,
  moneroTheme,
  wowneroTheme,
  grinTheme,
  win95Theme,
  winxpTheme,
  amigaTheme,
  iosClassicTheme,
  gameboyTheme,
  n64Theme,
  registerTheme,
  listThemes,
  getTheme,
  applyTheme,
  colorSchemeFor,
  resetTheme,
} from './themes';

// ----- Helpers -----
export { formatAmount, formatAmountWithAsset, formatAmountWithTicker, formatApproximateUsd } from './format';

// ----- Advanced settings -----
export { RevealKeysPanel } from './components/RevealKeysPanel';
export type {
  RevealKeysPanelProps,
  RevealKeysPanelWallet,
} from './components/RevealKeysPanel';

export { LocalSwapControl, localSwapCanSubmit } from './components/LocalSwapControl';
export type { LocalSwapHandlers, LocalSwapView, LocalSwapOperation, LocalSwapBinding } from './components/LocalSwapControl';

export { ImportRestore, ImportRestoreSummary } from './components/ImportRestore';
export type { ImportRestorePolicy } from './components/ImportRestore';

export {MakerOfferStatus,useMakerOfferExpired} from './components/MakerOfferStatus';
export {NativeSwapMaker} from './components/NativeSwapMaker';
export type {NativeSwapMakerProps,NativeSwapMakerView,NativeSwapMakerPhase,NativeSwapMakerCandidate,NativeSwapMakerBid,NativeSwapMakerActions,NativeSwapAvailability,NativeSwapNotice} from './components/NativeSwapMaker';
export {NativeSwapSettlement} from './components/NativeSwapSettlement';
export type {NativeSwapBackupFileView,NativeSwapSettlementProps,NativeSwapSettlementMetadata,NativeSwapSettlementResult,NativeSwapSettlementRequest,NativeSwapSettlementActionName,NativeSwapSettlementReason,NativeSwapEffectKind,NativeSwapEffectState} from './components/NativeSwapSettlement';
export {NativeSwapRecovery} from './components/NativeSwapRecovery';
export type {NativeSwapRecoveryProps,NativeSwapRecoveryResult,NativeSwapRecoverySummary} from './components/NativeSwapRecovery';

export {NativeSwapReceivedWow} from './components/NativeSwapReceivedWow';
export type {NativeSwapReceivedWowProps,NativeSwapReceivedWowResult} from './components/NativeSwapReceivedWow';

export {NativeSwapDeadlines} from './components/NativeSwapDeadlines';
export {NativeSwapProgress} from './components/NativeSwapProgress';
export type {NativeSwapProgressProps,SwapStage,SwapStageState,SwapNotice,SwapConfirmations,SwapTxid,SwapRecoveryInfo,SwapOutcome,SwapOutcomeKind,SwapWaiting} from './components/NativeSwapProgress';
export {NativeSwapQuote} from './components/NativeSwapQuote';
export type {NativeSwapQuoteProps} from './components/NativeSwapQuote';
export {formatDuration,formatRelative,formatClock,formatDeadline} from './components/swap-time';
