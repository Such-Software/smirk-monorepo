import { NativeSwapRoute, type NativeSwapRouteProps } from './native-swap';
import { desktopLocalSwapHandlers } from '../local-swaps';
import { nativeFetch } from '../native-fetch';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { TrocadorSwap, type ThorchainAsset } from '@smirk/swap';
import { api, assertRestoreAssetReady, type RestoreContext, type UnlockedWallet } from '@smirk/core';
import {
  SwapTab,
  useRoute,
  TROCADOR_WIZARD_ID,
  THORCHAIN_WIZARD_ID,
  NONLOGS_WIZARD_ID,
  type ProviderHandlers,
  type SwapInFlight,
  type SwapQuoteSummary,
  type ThorchainHandlers,
} from '@smirk/ui';
import { listAssets, mustGetAsset } from '@smirk/assets';
import { parseAmount, atomicToText, randomToken } from '../format';
import { validateAddress } from '../address';
import { resolveIcon } from '../icons';
import { store, walletKeystore } from '../singletons';
import { useSavedEigenActivity } from '../wallet-review';
import type { WalletSession } from '../types';
import { confirmThorchainSwap, thorchainGatewayHost, thorchainQuoteSummary, thorchainSwap } from '../thorchain';
import { nonlogsSwap } from '../nonlogs';
import { findSwapDeposit, journalKeyFor, recordSend } from '../send-journal';
import { swapOpenSendHandler } from '../swap-handoff';
import { confirmAction, showMessage, useActionDialogScope } from '../action-dialog';
import { assertOperationSession } from '../operation-auth';
import { backendScope } from '../backend-generation';
import { readProviderStatus } from '../provider-status-observation';
import { resumeTrocadorOrder } from '../swap-overview-resume';
import { fetchTrocadorSwapStatus, startRetainedTrocadorTrade, SWAP_TRACKED_AT } from '../swap-status';

/**
 * SwapRouter: wires the @smirk/ui SwapTab to the TrocadorSwap library
 * and the wallet's send-handler. Single-provider for v0.3 (Trocador);
 * additional providers slot in by extending the wizard branch in
 * SwapTab and adding more handlers here.
 *
 * Client-direct architecture: Trocador calls go straight from this
 * context to api.trocador.app, so the backend never proxies user
 * money. Backend involvement is bookkeeping only: `POST /api/v1/swaps` so the
 * status mirror webhook has somewhere to write.
 */
interface SwapRouterProps {
 activeSwapLink?: import('preact').ComponentChildren;
 wallet: UnlockedWallet; session: WalletSession | null; restoreContext?: RestoreContext | null;
 nativeSwap?: NativeSwapRouteProps; onOpenPeerToPeer?: () => Promise<void>; peerToPeerMode?: 'authoring' | 'saved';
}
export function SwapRouter(props: SwapRouterProps) {
 const { route } = useRoute();
 if (route.current.startsWith('swap/native') && props.nativeSwap) {
   const {wallet, nativeSwap} = props;
   const scope = nativeSwap.draftScope;
   return <>{!nativeSwap.manager && props.activeSwapLink}<NativeSwapRoute {...nativeSwap}
     checkFunding={async (asset, signal) => {
       const current = () => {
         signal.throwIfAborted();
         walletKeystore.assertUnlockedWallet(wallet);
         if (!scope || scope.fingerprint !== wallet.fingerprint || scope.apiEpoch !== api.getBackendGeneration()
             || scope.backendUrl !== api.getBaseUrl() || scope.apiStyle !== api.getWalletApiStyle())
           throw Error('Wallet or server changed.');
       };
       current();
       const [{WalletKeystore}, {availableLeaderFunding}] = await Promise.all([
         import('@smirk/core'), import('../native-leader-funding'),
       ]);
       current();
       const lease = await WalletKeystore.utxoSpendGateFor(wallet,asset).enterForSend(wallet,signal);
       try {
         current();
         const amount = await availableLeaderFunding(wallet,lease,signal,current);
         current();
         return amount;
       } finally { await lease.close(); }
     }} /></>;
 }
 return <ProviderSwapRouter {...props} />;
}
function ProviderSwapRouter({ activeSwapLink, wallet, session, restoreContext = null, onOpenPeerToPeer, peerToPeerMode }: SwapRouterProps) {
  const { route, navigate } = useRoute();
  const eigen = useSavedEigenActivity(wallet);
  const actionDialog = useActionDialogScope(wallet, route.current, api.getBaseUrl());
  const assertDialogCurrent = () => {
    if (!actionDialog.isCurrent()) throw new Error('The swap screen changed while confirmation was open.');
    assertOperationSession(wallet);
  };
  const available = (asset: string) => !restoreContext || !['xmr', 'wow', 'grin'].includes(asset)
    || (!restoreContext.skippedAssets.includes(asset as 'xmr' | 'wow' | 'grin') && !!restoreContext.assets[asset as 'xmr' | 'wow' | 'grin']);
  const requirePair = (pair: { fromAsset: string; toAsset: string }) => {
    if (!restoreContext) return;
    assertRestoreAssetReady(restoreContext, api, pair.fromAsset);
    assertRestoreAssetReady(restoreContext, api, pair.toAsset);
  };
  const apiKey = import.meta.env.VITE_TROCADOR_API_KEY ?? '';
  // Webhook URL pointing at *our* backend's receiver. Trocador POSTs
  // status changes here; receiver authenticates via the per-swap
  // webhook_token passed in `passthrough`.
  // Read the RESOLVED backend off the api singleton, the same source every other
  // call site here uses (api.createSwap / getSwap / listSwaps). Taking it from
  // the BUILD-TIME VITE_SMIRK_BACKEND_URL instead meant a user pointed at their
  // own instance still had every swap reported to the default backend, and the
  // webhook wrote to a backend that had no row for the trade.
  // The base already INCLUDES `/api/v1` (e.g. `https://api.smirk.cash/api/v1`),
  // while the webhook path below is absolute from the server root. Strip the
  // suffix before appending, or we emit `/api/v1/api/v1/webhook/trocador`.
  const backendBase = api.getBaseUrl();
  const apiStyle = api.getWalletApiStyle();
  const ownerScope = JSON.stringify([wallet.fingerprint, backendBase, apiStyle]);
  const source = backendScope(api);
  const assertSource = () => {
    if (!source.current() || api.getWalletApiStyle() !== apiStyle) throw Error('The selected backend changed.');
    assertOperationSession(wallet);
  };
  const localSwaps = useMemo(() => desktopLocalSwapHandlers({ backend: backendBase, walletFingerprint: wallet.fingerprint }),
    [backendBase, wallet.fingerprint]);
  const webhookBase = backendBase.replace(/\/api\/v1\/?$/, '');
  const webhookUrl = `${webhookBase}/api/v1/webhook/trocador`;

  // Desktop installs its native transport before the popup mounts. Never
  // offer a quote through browser fetch while that transport is unavailable.
  const { trocador, connectionError } = useMemo(() => {
    if (!apiKey) return { trocador: null, connectionError: null };
    try {
      const transport = nativeFetch();
      return {
        trocador: new TrocadorSwap({
          apiKey,
          webhookUrl,
          ...(transport ? { fetch: transport } : {}),
        }),
        connectionError: null,
      };
    } catch (error) {
      return {
        trocador: null,
        connectionError: error instanceof Error
          ? error.message
          : 'The swap connection is unavailable. Restart Smirk and try again.',
      };
    }
  }, [apiKey, webhookUrl]);

  // Discovery on the chooser uses only the wallet server's policy. The
  // wizard checks the public gateway after the user selects THORChain.
  const thor = useMemo(() => {
    try {
      return thorchainSwap();
    } catch {
      return null;
    }
  }, []);
  const addresses = wallet.addresses as unknown as Record<string, string | undefined>;
  const heldThorAssets = (['btc', 'ltc', 'xmr'] as const).filter((asset) => available(asset) && !!addresses[asset]);
  const thorScope = JSON.stringify([backendBase, wallet.fingerprint, heldThorAssets]);
  const [thorConfig, setThorConfig] = useState<{
    scope: string; pairs: Array<{ from: ThorchainAsset; to: ThorchainAsset }>;
  } | null>(null);
  useEffect(() => {
    if (!thor) return;
    let alive = true;
    void thor.configuredPairs(heldThorAssets).then((pairs) => {
      if (alive) setThorConfig({ scope: thorScope, pairs });
    }).catch(() => {
      if (alive) setThorConfig({ scope: thorScope, pairs: [] });
    });
    return () => { alive = false; };
  }, [thor, thorScope]);

  const configured = thorConfig?.scope === thorScope ? thorConfig.pairs : null;
  const thorHandlers: ThorchainHandlers | undefined = thor
    ? {
        fromAssets: [],
        toAssets: [],
        offered: !!configured?.length,
        ...(configured?.length
          ? {
              discovery: {
                scope: thorScope,
                disclosure: `Opening THORChain contacts ${thorchainGatewayHost()}, which sees your IP address.`,
                check: async () => {
                  const availability = await thor.availability(true);
                  const pairs = configured.filter(({ from, to }) => availability[from].available && availability[to].available);
                  const chains = [...new Set(configured.flatMap(({ from, to }) => [from, to]))];
                  return {
                    fromAssets: [...new Set(pairs.map(({ from }) => from))],
                    toAssets: [...new Set(pairs.map(({ to }) => to))],
                    chains: chains.map((asset) => ({
                      asset,
                      available: availability[asset].available,
                      ...(availability[asset].reason ? { reason: availability[asset].reason } : {}),
                    })),
                  };
                },
              },
            }
          : { unavailableReason: configured === null
              ? 'Loading THORChain settings…'
              : 'No THORChain route is enabled for this wallet’s available addresses.' }),
        onQuote: async (req) => {
          requirePair(req);
          // Indicative: no destination yet, so no memo. Confirm quotes again
          // with the real destination, and that is the quote that is sent.
          const q = await thor.quote({ fromAsset: req.fromAsset, toAsset: req.toAsset, fromAmount: req.fromAmountAtomic });
          return thorchainQuoteSummary(q);
        },
        onConfirm: async ({ quote, toAddress }) => {
          requirePair(quote);
          return { ...await confirmThorchainSwap({
            swap: thor,
            quote,
            toAddress,
            ownAddress: (asset) => addresses[asset],
          }), ownerScope };
        },
        onFetchStatus: async (id) => {
          const st = await store.load();
          const cur = (st.wizards[THORCHAIN_WIZARD_ID]?.fields as { inFlight?: SwapInFlight } | undefined)?.inFlight;
          const base: SwapInFlight =
            cur && cur.id === id
              ? cur
              : {
                  id,
                  fromAsset: '',
                  toAsset: '',
                  fromAmountAtomic: '',
                  toAmountEstimateAtomic: '',
                  depositAddress: '',
                  provider: 'thorchain',
                  state: { state: 'pending', reason: 'awaiting_deposit' },
                };
          const journalKey = journalKeyFor(wallet);
          const journal = journalKey ? await findSwapDeposit(id, journalKey) : null;
          const txid = base.depositTxid ?? journal?.txid;
          if (!txid) {
            if (base.depositBeforeMs !== undefined && Date.now() > base.depositBeforeMs) {
              return { ...base, state: { state: 'failed', reason: 'The deposit window closed. This wallet has no recorded deposit.' } };
            }
            return base;
          }
          const state = await readProviderStatus({
            wallet: wallet.fingerprint, backend: backendBase, apiStyle: api.getWalletApiStyle(),
            provider: 'thorchain', order: id, source: txid,
          }, () => thor.status(txid));
          if (journal?.swap && journalKey) {
            void recordSend({
              ...journal,
              swap: {
                ...journal.swap,
                state: state.state,
                ...(state.state === 'completed' ? { outboundTxid: state.outboundTxId } : {}),
              },
            }, journalKey);
          }
          return { ...base, depositTxid: txid, state };
        },
      }
    : undefined;

  // Retain status access for previously created trades. Discovery, quotes,
  // confirmation, and new deposits through this provider are closed.
  const nonlogs = useMemo(() => nonlogsSwap(), []);
  const ownAddress = (asset: string) => {
    if (restoreContext) assertRestoreAssetReady(restoreContext, api, asset);
    return (wallet.addresses as unknown as Record<string, string | undefined>)[asset];
  };
  const retiredProvider = async (): Promise<never> => {
    throw new Error('New swaps through this provider are no longer available.');
  };
  const nonlogsHandlers: ProviderHandlers = {
    fromAssets: [], toAssets: [], offered: false,
    onQuote: retiredProvider,
    onConfirm: retiredProvider,
    onFetchStatus: async (id) => {
      const st = await store.load();
      const cur = (st.wizards[NONLOGS_WIZARD_ID]?.fields as { inFlight?: SwapInFlight } | undefined)?.inFlight;
      const base: SwapInFlight =
        cur && cur.id === id
          ? cur
          : {
              id,
              fromAsset: '',
              toAsset: '',
              fromAmountAtomic: '',
              toAmountEstimateAtomic: '',
              depositAddress: '',
              provider: 'nonlogs',
              state: { state: 'pending', reason: 'awaiting_deposit' },
            };
      const state = base.toAsset ? await nonlogs.statusFor(id, base.toAsset) : await nonlogs.status(id);
      const journalKey = journalKeyFor(wallet);
      const journal = journalKey ? await findSwapDeposit(id, journalKey) : null;
      if (journal?.swap && journalKey) {
        void recordSend(
          {
            ...journal,
            swap: {
              ...journal.swap,
              state: state.state,
              ...(state.state === 'completed' ? { outboundTxid: state.outboundTxId } : {}),
            },
          },
          journalKey,
        );
      }
      return { ...base, ...(journal?.txid ? { depositTxid: journal.txid } : {}), state };
    },
  };

  return (
    <SwapTab key={ownerScope + (session?.bootstrap.userId ?? '')} ownerScope={ownerScope} peerActivity={eigen ? <>
      {activeSwapLink}
      <div class="swap-activity" data-testid="active-eigen">
        <strong>EigenSwap · BTC → XMR</strong>
        <button type="button" onClick={() => {assertDialogCurrent(); void navigate('swap/native/saved');}}>
          {eigen.label}
        </button>
      </div>
    </> : activeSwapLink}
      {...(connectionError ? { unavailableReason: connectionError } : {})}
      {...(onOpenPeerToPeer ? { onOpenPeerToPeer } : {})}
      {...(peerToPeerMode ? { peerToPeerMode } : {})}
      {...(localSwaps ? { localSwaps } : {})}
      fromAssets={trocador
        ? listAssets().filter((a) => a.sendable && available(a.id) && trocador.isKnownAsset(a.id)).map((a) => a.id)
        : []}
      toAssets={trocador
        ? listAssets().filter((a) => a.receivable && available(a.id) && trocador.isKnownAsset(a.id)).map((a) => a.id)
        : []}
      {...(thorHandlers ? { thorchain: thorHandlers } : {})}
      nonlogs={nonlogsHandlers}
      resolveBalance={(assetId) => {
        // Pull from the session's last-fetched balance snapshot.
        const b = session?.balances?.[
          assetId as keyof NonNullable<WalletSession['balances']>
        ];
        return b ? b.confirmed : null;
      }}
      parseAmount={(assetId, text) => parseAmount(assetId, text)}
      resolveIcon={resolveIcon}
      resolveAddress={(assetId) => ownAddress(assetId) ?? null}
      // Reuse the SendWizard's validator. The swap surface ignored
      // address format pre-2026-06-13: any address the user pasted
      // was forwarded to /new_trade unchanged, opening the wrong-
      // chain refund hazard (XMR refunded to a BTC address, etc.).
      // `validateAddress` is the same helper SendWizard uses.
      validateAddress={validateAddress}
      onListRecentSwaps={async () => {
        // Surface any non-terminal swap whose wizard state was lost
        // (X-button cancel, popup-close during confirm, browser
        // restart). listSwaps already shipped in @smirk/core but
        // had zero consumers before today.
        assertSource();
        if (!session?.bootstrap.userId) throw Error('Waiting for the selected account.');
        const res = await api.listSwaps();
        assertSource();
        if (res.error || !res.data) throw Error('The server could not provide swap history.');
        return res.data.swaps.map((r) => ({
          id: r.trade_id,
          fromAsset: r.from_asset,
          toAsset: r.to_asset,
          fromAmountAtomic: r.amount_from_atomic,
          toAmountEstimateAtomic: r.amount_to_atomic ?? '',
          depositAddress: r.deposit_address,
          status: r.status,
          createdAt: r.created_at,
        }));
      }}
      onResumeSwap={summary => resumeTrocadorOrder(store, summary, ownerScope, backendBase, assertSource)}
      onTrocadorQuote={async (req) => {
        requirePair(req);
        if (!trocador) throw new Error(connectionError ?? 'Trocador is unavailable in this app.');
        const q = await trocador.quote({
          fromAsset: req.fromAsset,
          toAsset: req.toAsset,
          fromAmount: req.fromAmountAtomic,
        });
        const impl = q.implementationData as
          | { tradeId?: string; provider?: string }
          | null;
        const sum: SwapQuoteSummary = {
          tradeId: impl?.tradeId ?? '',
          fromAsset: q.fromAsset,
          toAsset: q.toAsset,
          fromAmountAtomic: q.fromAmount,
          toAmountEstimateAtomic: q.toAmountEstimate,
          feeEstimateAtomic: q.feeEstimate,
          provider: impl?.provider ?? '',
          etaSeconds: q.etaSeconds,
          expiresAtMs: q.expiresAt.getTime(),
        };
        return sum;
      }}
      onTrocadorConfirm={async ({ quote, toAddress, refundAddress, viewStartedAt }) => {
        requirePair(quote);
        if (!trocador) throw new Error(connectionError ?? 'Trocador is unavailable in this app.');
        if (!quote.tradeId || !quote.provider) {
          throw new Error('Quote is missing trade context — please re-quote.');
        }
        // Per-swap shared-secret. Trocador echoes back as
        // passthrough on the webhook; backend verifies match.
        const webhookToken = randomToken(24);
        // Rebuild a SwapQuote from persisted fields. The Trocador
        // library only reads (tradeId, provider, amountFromDecimal,
        // amountToDecimal) from implementationData on /new_trade;
        // we don't need to round-trip the original quote object.
        const fromAsset = mustGetAsset(quote.fromAsset);
        const toAsset = mustGetAsset(quote.toAsset);
        const rebuiltQuote = {
          fromAsset: quote.fromAsset,
          toAsset: quote.toAsset,
          fromAmount: quote.fromAmountAtomic,
          toAmountEstimate: quote.toAmountEstimateAtomic,
          feeEstimate: quote.feeEstimateAtomic,
          etaSeconds: quote.etaSeconds,
          expiresAt: new Date(quote.expiresAtMs),
          kind: 'aggregator' as const,
          implementationData: {
            tradeId: quote.tradeId,
            provider: quote.provider,
            amountFromDecimal: atomicToText(quote.fromAmountAtomic, fromAsset.id),
            amountToDecimal: atomicToText(quote.toAmountEstimateAtomic, toAsset.id),
          },
        };
        const trackedAt = api.getBaseUrl();
        const sw = await startRetainedTrocadorTrade(store, TROCADOR_WIZARD_ID, trackedAt, viewStartedAt, async () => {
        const started = await trocador.start({
          quote: rebuiltQuote,
          toAddress,
          refundAddress,
          // Per-trade webhook secret. Without this, Trocador delivers
          // every webhook with passthrough=null and the backend
          // rejects every one as a token mismatch; the 60s backup
          // poller would be the only finalization path. See the
          // 2026-06-13 swap-e2e review ship-blocker write-up.
          passthrough: webhookToken,
        });

        return {
          ownerScope,
          id: started.id,
          fromAsset: quote.fromAsset,
          toAsset: quote.toAsset,
          fromAmountAtomic: quote.fromAmountAtomic,
          toAmountEstimateAtomic: quote.toAmountEstimateAtomic,
          depositAddress: started.depositAddress,
          state: { state: 'pending', reason: 'awaiting_deposit' },
        };
        });

        // Persist to backend so the webhook receiver knows the token.
        // Best-effort: failure here means status updates from the
        // webhook won't be authenticated (rejected as 404), but the
        // UI's direct-poll-on-Trocador path still works.
        let backendTrackingOk = true;
        try {
          // Not to a backend the window moved to after the write above: the
          // trade is tracked at `trackedAt`, and nowhere else learns of it.
          if (api.getBaseUrl() !== trackedAt) {
            throw new Error('the backend changed before the swap could be recorded');
          }
          const res = await api.createSwap({
            trade_id: sw.id,
            from_asset: quote.fromAsset,
            to_asset: quote.toAsset,
            amount_from_atomic: quote.fromAmountAtomic,
            deposit_address: sw.depositAddress,
            recipient_address: toAddress,
            refund_address: refundAddress,
            provider: quote.provider,
            webhook_token: webhookToken,
          });
          backendTrackingOk = !res.error;
          if (res.error) {
            console.warn('[swap] backend createSwap returned error:', res.error);
          }
        } catch (e) {
          backendTrackingOk = false;
          console.warn('[swap] backend createSwap threw (non-fatal)', e);
        }
        void backendTrackingOk;
        return sw;
      }}
      // Send opens on Compose with the deposit's coin, address and exact
      // amount; the draft and the route are one write (swap-handoff.ts). A
      // Send draft in progress is replaced only if the user agrees, and a Grin
      // payment waiting for its reply never is. Resolves false when Send did
      // not open, so the swap stays on its deposit step.
      onOpenSend={async deposit => {
        if ((deposit.provider ?? 'trocador') === 'trocador') {
          assertDialogCurrent();
          const accepts = await trocador?.acceptsDeposit(deposit.id, deposit.depositAddress).catch(() => false);
          assertDialogCurrent();
          if (!accepts) {
            await showMessage('Trocador could not confirm this deposit address is still open. Check the trade before sending.', actionDialog.signal);
            return false;
          }
        }
        return swapOpenSendHandler(store, {
        confirm: (question) => confirmAction(question, actionDialog.signal),
        alert: (message) => showMessage(message, actionDialog.signal),
        assertCurrent: assertDialogCurrent,
        })(deposit);
      }}
      onTrocadorFetchStatus={async (id) => {
        if (!trocador) throw new Error(connectionError ?? 'Trocador is unavailable in this app.');
        // The backend's record is consulted only at the backend that recorded
        // this trade (see swap-status.ts).
        const fields = (await store.load()).wizards[TROCADOR_WIZARD_ID]?.fields as
          | Partial<{ inFlight: { id?: string }; [SWAP_TRACKED_AT]: string }>
          | undefined;
        const trackedAt = fields?.inFlight?.id === id ? fields[SWAP_TRACKED_AT] : undefined;
        const state = await readProviderStatus({
          wallet: wallet.fingerprint, backend: backendBase, apiStyle: api.getWalletApiStyle(),
          provider: 'trocador', order: id, source: trackedAt ?? null,
        }, async () => (await fetchTrocadorSwapStatus({ api, trocador }, id, trackedAt)).state);
        return { id, state };
      }}
    />
  );
}
