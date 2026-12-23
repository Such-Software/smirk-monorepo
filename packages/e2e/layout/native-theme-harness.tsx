/** Display-only native swap surfaces. No wallet, native actor, chain, storage or transport. */
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { InMemoryStorage, RouteController, SessionStateStore } from '@smirk/core';
import { StateProvider } from '../../ui/src/state/hooks';
import { AppShell } from '../../ui/src/components/shell/AppShell';
import { registry } from '@smirk/assets';
import { EthereumRow } from '../../extension/src/popup/routes/ethereum-row';
import { SendProgress } from '../../ui/src/components/SendProgress';
import { HomeTab } from '../../ui/src/components/HomeTab';
// @ts-expect-error Test-only virtual module embeds the extension's real local SVGs.
import { layoutCoinIcons } from 'layout-local-coin-icons';
import { NativeSwapMaker } from '../../ui/src/components/NativeSwapMaker';
import { NativeSwapRecovery } from '../../ui/src/components/NativeSwapRecovery';
import { NativeSwapSettlement, type NativeSwapSettlementMetadata } from '../../ui/src/components/NativeSwapSettlement';
import { NativeSwapReceivedWow } from '../../ui/src/components/NativeSwapReceivedWow';
import { NativeSwapRoute } from '../../extension/src/popup/routes/native-swap';
import { emptyNativeSwapDraft } from '../../extension/src/popup/native-swap-intent';
import { applyTheme } from '../../ui/src/themes/apply';
import { defaultTheme, getTheme } from '../../ui/src/themes/registry';
// The builder extracts this exact real dialog function, with inert lifetime dependencies.
// @ts-expect-error Test-only virtual module supplied by the layout spec.
import { openLayoutConsent } from 'native-settlement-confirmation-fixture';

declare global { interface Window { __layoutApplyTheme: (id: string) => void } }
window.__layoutApplyTheme = id => {
  const theme=getTheme(id);if(!theme)throw Error('Unregistered layout theme');applyTheme(theme);
};
const query = new URLSearchParams(location.search);
applyTheme(getTheme(query.get('theme') ?? '') ?? defaultTheme);
const popup = query.has('popup');
document.documentElement.dataset.surface = popup ? 'popup' : 'desktop';
const btc = query.get('pair') === 'btc-xmr', pair = btc ? 'btc-xmr' : 'ltc-wow';
const hash = (n: number) => n.toString(16).padStart(64, '0');
const prohibited = () => { throw Error('Financial or wallet dispatch is outside this display fixture.'); };
const metadata: NativeSwapSettlementMetadata = {
  schema: 1, tag: 'leader-settlement', session32: hash(1), graphDigest32: hash(2), preparationDigest32: hash(3),
  capsuleDigest32: hash(4), checkpointDigest32: hash(5), unsignedLockTxid: hash(6), checkpointRevision: '2',
  fundingReady: false, fundingObserved: false, watchAcknowledged: true,
  messageExpiresAt: { msg4: '2000000000', msg5: '2000000000' }, fundingValidUntil: '1999999900',
  wowWatchAddress: 'SyntheticDisplayOnlyJointAddress', wowRestoreOrigin: '10',
  effects: [{ kind: 'refund-spend', digest32: hash(7), state: 'unknown', attempts: 1 }],
};
function Surface() {
  const [candidate, setCandidate] = useState('');
  const view = query.get('view');
  if (view === 'send-progress') return <>
    <SendProgress phase="preparing" amount="0.4" ticker="XMR" />
    <SendProgress phase="submitting" amount="12345678.12345678901" ticker="WOW" />
  </>;
  if (view === 'home' || view === 'six') return <HomeTab balance={{totalDisplay:'$123.45',denominationLabel:'USD',hidden:false,onToggleHidden:prohibited,
      ...(view === 'six' ? { freshness: { refreshing: true, lastSuccessAt: null, lastAttemptFailed: false } } : {})}}
    actions={{onTip:prohibited,onSend:prohibited,onReceive:prohibited,onSwap:prohibited}}
    assets={registry.list().map(asset=>({assetId:asset.id,balanceAtomic:123456789n,fiatDisplay:'$24.69'}))}
    onAssetClick={prohibited} resolveIcon={key=>layoutCoinIcons[key]}
    topNotice={view === 'home' && <p role="note">Sample balances</p>}
    footer={view === 'six' && <EthereumRow onOpen={prohibited} />} />;
  if (view === 'draft') return <NativeSwapRoute manager={null} availability={{state:'unavailable'}}
    draft={{...emptyNativeSwapDraft(), pair}} backendLabel="Synthetic selected backend"
    draftScope={null} onDraftPatch={() => {}} recoveryOpeningAvailable={false} recoveryOpeningReason="unavailable"
    takerAuthoringAvailable={false} followerRecoveryAvailable={false}
    onLoadRecoveries={async () => {}} onInitialize={prohibited} onOpenFollowerRecovery={prohibited}
    onScanOffers={prohibited} onFullUnlock={prohibited} onCancelUnlock={() => {}} onOpenPersistent={prohibited} />;
  if (view === 'saved') return <NativeSwapRecovery currentBackendIdentity32={hash(8)} canOpen={false}
    result={{state:'ready',summaries:[{id:hash(9),phase:'Ready',backendIdentity32:hash(8),unsignedLockTxid:hash(6),fundingValidUntil:'2000000000'}]}}
    onRefresh={() => {}} onOpen={prohibited} />;
  if (view === 'receipt') {
    const receipt: Record<string, unknown> = {
      schema:1,kind:'historical-native-wow-recipient-credit',asset:btc?'xmr':'wow',fundingAsset:btc?'btc':'ltc',pairId:pair,
      receivedAtoms:'900',feeAtoms:'100',principalAtoms:'1000',fundingPrincipalAtoms:'1000',fundingFeeAtoms:'100',
      confirmations:10,inclusionHeight:10,tipHeight:19,recipientOwnershipVerified:true,amountCommitmentsVerified:true,
      canonicalTransactionHashVerified:true,nativeSignedWireMatched:true,chainTrust:'selected-backend-daemon',chainworkVerified:false,canFund:false,financialAuthority:false,
    };
    for (const key of ['session32','transaction32','wireDigest32','recipientAddressSha256','tipHash32','settlementCaseId32','descriptorDigest32','openedCheckpointDigest32','checkpointDigest32','graphDigest32','sourceV5Digest32','backendIdentity32','operation32','planDigest32','authorityHistory32','fundingTxid32','fundingWireDigest32','capsuleDigest32']) receipt[key] = hash(10);
    return <NativeSwapReceivedWow result={{state:'verified',receipt:receipt as never}} privacyAsset={btc?'xmr':'wow'} backendLabel="Synthetic selected backend" busy={false} onCheck={() => {}} onClose={() => {}} />;
  }
  if (view === 'maker') return <NativeSwapMaker scopeKey="display-only" revision={1} availability={{state:'unavailable'}}
    view={{phase:'awaiting-bid',busy:false,listening:false,foregroundSuspended:false,offerEvent:hash(11),connects:[],bids:[],recoveryReplies:[],deliveries:[],recoveryCatalogEnrolled:false,settlementStoreEnrolled:false}}
    terms={[{label:'Synthetic offer',value:'Display only, no funded swap'}]} relays={[]} backendLabel="Synthetic selected backend" />;
  return <NativeSwapSettlement scopeKey="display-only" revision={1} metadata={{state:'ready',value:metadata}}
    utxoSymbol={btc?'BTC':'LTC'} privacySymbol={btc?'XMR':'WOW'} backendLabel="Synthetic selected backend"
    busy={false} foregroundSuspended={false} enabledActions={[]} wowTransaction32={candidate}
    wowDepositCandidates={[hash(12)]} onWowTransactionChange={setCandidate} onAction={prohibited}
    backupFile={{phase:'needs-reopen',platform:popup?'browser':'desktop'}} onReopenBackupFile={() => {}}
    onRefresh={() => {}} onCloseView={() => {}} />;
}
const store = new SessionStateStore(new InMemoryStorage());
const router = new RouteController(store);
render(<StateProvider store={store} router={router}><AppShell layout={popup?'popup':'wide'}
  routes={{home:<Surface/>}} onLock={() => {}} /></StateProvider>, document.getElementById('root')!);
if (query.get('view') === 'consent') void openLayoutConsent().catch(() => {});
