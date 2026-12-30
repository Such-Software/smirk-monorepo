import { available, balanceState, balanceStateLabel, displayUnit, equivalent } from '../equivalents';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  api,
  capHasTips,
  peekCapabilities,
  capAllowsPrices,
  chainProviders,
  type UnlockedWallet,
} from '@smirk/core';
import { readUtxoScan } from '../receive-utxo';
import { walletKeystore } from '../singletons';
import { backendScope } from '../backend-generation';
import { createActivityRefresh } from '../asset-activity-refresh';
import {
  AssetDetailScreen,
  useRoute,
  useSessionState,
  type AssetDetailTxRow,
  type InboxTipItem,
  type SparklinePoint,
} from '@smirk/ui';
import { rowTimestamp, isPendingRow, explorerUrlForRow, explorerUrlForPendingOutgoing } from '../explorer';
import { clawbackSocialTip } from '../tip-claim-handler';
import { listTipKeyBackups } from '../tip-key-backup';
import { isTipStale } from '../tip-inbox';
import { bytesToHex } from '../format';
import { verifyKeyImage } from '../key-image';
import {
  settleCryptonote,
  utxoHistoryRows,
  mergeSendJournal,
  mergePendingOutgoing,
  lwsTipHeight,
  HistoryUnavailableError,
} from '../history-mapping';
import { readSendJournal, sendJournalKey, type SendJournalEntry } from '../send-journal';
import { openExternal } from '../open-external';
import { grinChainStatus } from '../grin-history';
import { rememberGrinInclusion, readGrinJournal, type GrinTxJournalEntry } from '../grin-tx-journal';
import type { WalletSession } from '../types';

/**
 * Asset-detail route. Pulls per-chain history + sparkline, normalizes
 * into AssetDetailTxRow, hands off to the @smirk/ui presentational
 * component. Per-chain adapters live in `loadAssetHistory` below.
 */
export function AssetDetailRoute({
  assetId,
  wallet,
  session,
  onRefresh,
  onBack,
  onSend,
  onReceive,
  onTip,
  onTipClaim,
  onOpenGrinSend,
  resolveIcon,
}: {
  assetId: string;
  wallet: UnlockedWallet;
  session: WalletSession | null;
  /** Trigger a balance refresh. Called after sweeping (claim or
   *  clawback) so the user sees recovered funds without manual
   *  intervention. */
  onRefresh: () => Promise<void>;
  onBack: () => void;
  onSend: () => void;
  onOpenGrinSend?: (slateId: string, amount: bigint, signal: AbortSignal) => Promise<void>;
  onReceive: () => void;
  onTip: () => void;
  /** Claim a received tip from this asset's history. Reuses the
   *  popup-shell-level tip-claim handler; the AssetDetailScreen
   *  renders the per-row Claim button when this is wired. */
  onTipClaim?: (
    tipId: string,
    assetId: InboxTipItem['assetId'],
  ) => Promise<{ ok: boolean; error?: string; confirming?: boolean }>;
  resolveIcon: (key: string) => string | undefined;
}) {
  const sessionState = useSessionState();
  const unit = displayUnit(sessionState.ui.denomination);
  const showChart = useRef(false);
  showChart.current = unit === 'USD' && !sessionState.ui.balanceHidden;
  const { navigate } = useRoute();
  const [reloadKey, setReloadKey] = useState(0);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const ownerRef = useRef<object | null>(null);
  const nextOwnerId = useRef(0);
  const userId = session?.bootstrap?.userId;
  const token = api.getAccessToken();
  const url = api.getBaseUrl();
  const generation = walletKeystore.captureSessionGeneration();
  const ownership = useRef<{
    marker: object; id: number; assetId: string; wallet: UnlockedWallet;
    userId: string | undefined; token: string | null; url: string; generation: number;
    scope: ReturnType<typeof backendScope>; current(): boolean; stop(): void; assertCurrent(): void;
  } | null>(null);
  const priorOwner = ownership.current;
  if (!priorOwner || priorOwner.assetId !== assetId || priorOwner.wallet !== wallet
      || priorOwner.userId !== userId || priorOwner.token !== token || priorOwner.url !== url
      || priorOwner.generation !== generation || !priorOwner.scope.current()) {
    priorOwner?.stop();
    const marker = {};
    const scope = backendScope(api);
    let active = true;
    const current = () => {
      if (!active || ownerRef.current !== marker || !userId || !token
          || !scope.current() || api.getAccessToken() !== token || api.isSessionRejected()
          || sessionRef.current?.bootstrap.userId !== userId
          || walletKeystore.captureSessionGeneration() !== generation) return false;
      try { return walletKeystore.getUnlocked() === wallet; } catch { return false; }
    };
    ownership.current = {
      marker, id: ++nextOwnerId.current, assetId, wallet, userId, token, url, generation, scope,
      current, stop: () => { active = false; },
      assertCurrent: () => { if (!current()) throw new Error('The wallet session changed.'); },
    };
  }
  const owner = ownership.current!;
  // Invalidate old work during render, before passive effect cleanup.
  ownerRef.current = owner.marker;
  const [view, setView] = useState<{
    owner: object | null; history: AssetDetailTxRow[]; loading: boolean;
    error: string | null; sparkline: SparklinePoint | undefined; tipHeight: number | undefined;
  }>({ owner: null, history: [], loading: true, error: null, sparkline: undefined, tipHeight: undefined });
  const visible = view.owner === owner.marker && owner.current();
  const history = visible ? view.history : [];
  const loading = visible ? view.loading : owner.current();
  const historyError = visible ? view.error : null;
  const sparkline = visible ? view.sparkline : undefined;
  const tipHeight = visible ? view.tipHeight : undefined;
  const refreshRef = useRef<{ owner: object; request(): void } | null>(null);
  // assetId arrives as a freeform string from the `home/asset/<id>`
  // route segment. The router only ever navigates here with a valid
  // SmirkAsset id (see `home/asset/${a.id}` in the asset list), but
  // TS can't prove that across the route boundary. Narrow at the
  // indexing site.
  const balance = session?.balances?.[assetId as keyof typeof session.balances];

  // In-flight outgoing rows: pulled live from session state so they
  // disappear cleanly when the entry ages out or reconciles, without
  // forcing a history refetch. Renders at the top of Activity until the
  // chain lists the same txid; from then on the chain row stands for the
  // payment, carrying what only the in-flight entry knew
  // (mergePendingOutgoing).
  const pendingRows = useMemo(() => {
    const entries = owner.current() ? sessionState.pendingOutgoing ?? [] : [];
    return entries
      .filter((e) => e.asset === assetId)
      .map((e) => {
        const row: Extract<AssetDetailTxRow, { kind: 'pending-outgoing' }> = {
          kind: 'pending-outgoing',
          txid: e.txHash,
          amountAtomic: BigInt(e.amount),
          feeAtomic: BigInt(e.fee),
          recipient: e.recipient,
          submittedAt: new Date(e.submittedAt).toISOString(),
          ...(e.context ? { context: e.context } : {}),
        };
        return row;
      });
  }, [sessionState.pendingOutgoing, assetId, owner]);

  const mergedHistory = useMemo(
    () => mergePendingOutgoing(pendingRows, history),
    [pendingRows, history],
  );

  useEffect(() => {
    let priorChain: { rows: AssetDetailTxRow[]; tipHeight: number | undefined } = { rows: [], tipHeight: undefined };
    let priorJournal: SendJournalEntry[] = [];
    let priorTips: AssetDetailTxRow[] = [];
    let priorSpark: SparklinePoint | undefined;
    const refresh = createActivityRefresh({
      current: owner.current,
      async load() {
        owner.assertCurrent();
        const btcKey = wallet.keys.btc?.privateKey;
        const journalKey = btcKey ? sendJournalKey(btcKey) : null;
        const [chain, journal, tips, spark] = await Promise.allSettled([
          (async () => {
            let height: number | undefined;
            const rows = await loadAssetHistory(assetId, wallet, userId, (h) => { height = h; }, owner.assertCurrent);
            return { rows, tipHeight: height };
          })(),
          journalKey
            ? readSendJournal(journalKey).then((all) => all.filter((e) => e.asset === assetId))
            : Promise.resolve([] as SendJournalEntry[]),
          capHasTips(peekCapabilities())
            ? loadAssetTipRows(assetId, owner.assertCurrent)
            : Promise.resolve([] as AssetDetailTxRow[]),
          (async () => {
            if (!showChart.current || !capAllowsPrices(peekCapabilities())
                || (sessionRef.current?.prices as Record<string, number | null> | null | undefined)?.[assetId] == null) return undefined;
            owner.assertCurrent();
            const r = await api.getSparkline(assetId);
            if (r.error || !r.data) throw new HistoryUnavailableError(r.error || 'the server returned no price history');
            return { prices: r.data.prices, min: r.data.min, max: r.data.max, changePct: r.data.change_pct };
          })(),
        ]);
        owner.assertCurrent();
        const errors: string[] = [];
        function keep<T>(result: PromiseSettledResult<T>, previous: T, label: string): T {
          if (result.status === 'fulfilled') return result.value;
          errors.push(`${label}: ${historyFailureReason(result.reason)}`);
          return previous;
        }
        priorChain = keep(chain, priorChain, 'Transactions');
        priorJournal = keep(journal, priorJournal, 'Send records');
        priorTips = keep(tips, priorTips, 'Tips');
        priorSpark = keep(spark, priorSpark, 'Price history');
        const rows = [...mergeSendJournal(priorChain.rows, priorJournal), ...priorTips].sort((a, b) => {
          const pa = isPendingRow(a);
          const pb = isPendingRow(b);
          if (pa !== pb) return pa ? -1 : 1;
          const ta = rowTimestamp(a);
          const tb = rowTimestamp(b);
          if (ta === null && tb === null) return 0;
          if (ta === null) return 1;
          if (tb === null) return -1;
          return tb - ta;
        });
        return { history: rows, error: errors.length ? errors.join('; ') : null,
          sparkline: priorSpark, tipHeight: priorChain.tipHeight };
      },
      commit(value) { setView({ owner: owner.marker, loading: false, ...value }); },
      failed(error) {
        setView((previous) => previous.owner === owner.marker
          ? { ...previous, loading: false, error: historyFailureReason(error) }
          : { owner: owner.marker, history: [], loading: false, error: historyFailureReason(error), sparkline: undefined, tipHeight: undefined });
      },
      busy(value) {
        setView((previous) => previous.owner === owner.marker
          ? { ...previous, loading: value }
          : { owner: owner.marker, history: [], loading: value, error: null, sparkline: undefined, tipHeight: undefined });
      },
    });
    refreshRef.current = { owner: owner.marker, request: refresh.request };
    return () => { owner.stop(); refresh.stop(); };
  }, [owner]);

  // Reuse the wallet's completed refresh cadence. Repeated completions while a
  // history read is pending coalesce into one follow-up read, without a timer.
  useEffect(() => {
    const refresh = refreshRef.current;
    if (refresh?.owner === owner.marker) refresh.request();
  }, [owner, session?.refreshedAt?.getTime(), reloadKey]);

  const current = available(balance) && !session?.error;
  const fiatDisplay = current && capAllowsPrices(peekCapabilities())
    ? equivalent(unit, session?.prices, [[assetId, balance.confirmed + balance.pending + (balance.locked ?? 0n)]])
    : null;
  const state = balanceState(balance, !!session?.error);
  const unavailable = balanceStateLabel[state === 'observed' ? 'last-known' : state];

  return (
    <AssetDetailScreen
      key={owner.id}
      assetId={assetId}
      {...(fiatDisplay ? { fiatDisplay: '≈ ' + fiatDisplay } : {})}
      {...(!current ? { unavailableLabel: unavailable } : {})}
      balanceAtomic={balance?.confirmed ?? 0n}
      {...(balance?.pending !== undefined && balance.pending > 0n
        ? { pendingAtomic: balance.pending }
        : {})}
      {...(balance?.locked !== undefined && balance.locked > 0n
        ? { lockedAtomic: balance.locked }
        : {})}
      {...(showChart.current && fiatDisplay && sparkline ? { sparkline } : {})}
      // Prepend in-flight outgoing rows so the user sees their just-
      // broadcast tx immediately; Home's `↑ X sending` subline and
      // this Activity row come from the same `pendingOutgoing` source.
      // One row per txid: a send the chain already lists is shown once.
      history={mergedHistory}
      loading={loading}
      {...(historyError !== null
        ? { historyError, onRetryHistory: () => setReloadKey((k) => k + 1) }
        : {})}
      {...(onOpenGrinSend ? { onOpenGrinSend } : {})}
      onBack={onBack}
      onSend={onSend}
      onReceive={onReceive}
      onTip={onTip}
      {...(tipHeight !== undefined ? { tipHeight } : {})}
      hasExplorer={(row) => explorerUrlFor(assetId, row) !== null}
      onOpenExplorer={(row) => {
        // The chain explorer, through the shell plugin on desktop (a plain
        // window.open is dropped there). An unmined swap deposit has none.
        const url = explorerUrlFor(assetId, row);
        if (url) void openExternal(url);
      }}
      // A swap deposit's "swap status" routes to the Swap tab, where the
      // provider's status page lives. Kept apart from the explorer: once the
      // chain lists a deposit, its sheet offers both.
      onOpenSwap={() => void navigate('swap')}
      onRevealTxKey={async (row) => {
        if (!owner.current()) return null;
        const btcKey = wallet.keys.btc?.privateKey;
        if (!btcKey || !('txid' in row)) return null;
        const entries = await readSendJournal(sendJournalKey(btcKey));
        if (!owner.current()) return null;
        const hit = entries.find((e) => e.txid.toLowerCase() === row.txid.toLowerCase());
        return hit?.txKeyHex ?? null;
      }}
      onTipClawback={async (tipId) => {
        if (!owner.current()) return { ok: false, error: 'Wallet session changed' };
        // Full on-chain clawback: decrypt local backup → sweep tip
        // address back into the sender's wallet → mark backend.
        // Pre-2026-06-04 this was a backend-only status flip; the
        // funds were left orphaned at the tip address. See
        // tip-claim-handler.ts::clawbackSocialTip.
        const userId = session?.bootstrap?.userId;
        if (!userId) return { ok: false, error: 'Wallet not bootstrapped' };
        const outcome = await clawbackSocialTip(wallet, userId, tipId);
        if (!outcome.ok) return { ok: false, error: outcome.error };
        if (!owner.current()) return { ok: false, error: 'Wallet session changed; refresh to reconcile' };
        // Keep the key while the submitted recovery awaits confirmation.
        void onRefresh();
        return { ok: true };
      }}
      onTipDiscard={async (tipId) => {
        if (!owner.current()) return { ok: false, error: 'Wallet session changed' };
        const r = await api.cancelSocialTip(tipId);
        if (r.error || r.data?.ok !== true) {
          return { ok: false, error: r.error ?? 'The server did not confirm cancellation' };
        }
        if (!owner.current()) return { ok: false, error: 'Wallet session changed; refresh to reconcile' };
        // Cancellation only changes server status. Preserve the recovery key.
        return { ok: true };
      }}
      {...(onTipClaim
        ? {
            onTipClaim: (tipId: string) =>
              onTipClaim(tipId, assetId as InboxTipItem['assetId']),
          }
        : {})}
      onTipActionDone={() => setReloadKey((k) => k + 1)}
      resolveIcon={resolveIcon}
    />
  );
}

/** Pull sent + received tips and normalize into AssetDetailTxRow
 *  variants filtered to the given asset. Layers in local IndexedDB
 *  tip-key backups so sent-tip rows surface a 🔐 badge + an
 *  always-available clawback affordance even if the backend doesn't
 *  know about the tip (DR scenario). */
async function loadAssetTipRows(assetId: string, assertCurrent: () => void): Promise<AssetDetailTxRow[]> {
  assertCurrent();
  const [sentResp, recvResp, backups] = await Promise.all([
    api.request<NonNullable<Awaited<ReturnType<typeof api.getSentSocialTips>>['data']>>('/tips/social/sent', { method: 'GET' }),
    api.request<NonNullable<Awaited<ReturnType<typeof api.getReceivedSocialTips>>['data']>>('/tips/social/received', { method: 'GET' }),
    listTipKeyBackups().catch(() => []),
  ]);
  assertCurrent();
  for (const response of [sentResp, recvResp]) {
    if (response.error || !response.data) throw new HistoryUnavailableError(response.error || 'the server returned no tip history');
    if (!Array.isArray(response.data.tips)) throw new HistoryUnavailableError('the server returned invalid tip history');
  }
  const backupIds = new Set(backups.map((b) => b.tipId));
  const out: AssetDetailTxRow[] = [];

  if (sentResp.data?.tips) {
    for (const t of sentResp.data.tips) {
      if (t.asset !== assetId) continue;
      const counterparty = t.is_public
        ? 'public link'
        : `@${t.recipient_username ?? '?'}`;
      const row: Extract<AssetDetailTxRow, { kind: 'tip-sent' }> = {
        kind: 'tip-sent',
        tipId: t.id,
        amountAtomic: BigInt(t.amount),
        ticker: assetId.toUpperCase(),
        counterparty,
        ...(t.recipient_platform ? { platform: t.recipient_platform } : {}),
        timestamp: t.created_at,
        status: t.status,
        ...(typeof t.funding_confirmations === 'number' ? { fundingConfirmations: t.funding_confirmations } : {}),
        ...(typeof t.confirmations_required === 'number' ? { confirmationsRequired: t.confirmations_required } : {}),
        ...(typeof t.is_claimable === 'boolean' ? { isClaimable: t.is_claimable } : {}),
        ...(backupIds.has(t.id) ? { hasLocalBackup: true } : {}),
        ...(t.claimed_at ? { claimedAt: t.claimed_at } : {}),
        ...(t.clawed_back_at ? { clawedBackAt: t.clawed_back_at } : {}),
        isPublic: t.is_public,
      };
      out.push(row);
    }
  }

  // Orphan local backups: backend has no row, user can still
  // recover (Sent Tips screen surfaces these via the asset-detail
  // tip-sent variant tagged hasLocalBackup).
  if (sentResp.data?.tips) {
    const serverIds = new Set(sentResp.data.tips.map((t) => t.id));
    for (const b of backups) {
      if (b.asset !== assetId) continue;
      if (serverIds.has(b.tipId)) continue;
      out.push({
        kind: 'tip-sent',
        tipId: b.tipId,
        amountAtomic: BigInt(b.amount),
        ticker: assetId.toUpperCase(),
        counterparty: 'recipient',
        timestamp: new Date(b.createdAt).toISOString(),
        status: 'pending',
        hasLocalBackup: true,
      });
    }
  }

  if (recvResp.data?.tips) {
    for (const t of recvResp.data.tips) {
      if (t.asset !== assetId) continue;
      // Mirror the InboxTab stale filter: abandoned 0-conf tips
      // older than the cutoff don't belong in the per-asset history
      // either. Claimed / clawed-back / claiming tips are NOT
      // subject to this: `claiming` rows are retry-eligible (see
      // InboxTab fetcher comment) and need to stay visible so the
      // user can take the retry action; terminal states stay so the
      // user sees full history.
      if (
        (t.status === 'pending' || t.status === 'pending_confirmation') &&
        isTipStale(t.funding_confirmations ?? 0, t.created_at)
      ) {
        continue;
      }
      // For public tips the counterparty is the share-URL stranger,
      // not a known sender; leave the "public link" label.
      // For targeted tips: show the sender's @handle when they opted
      // in AND have one set; otherwise "anonymous". Matches
      // InboxTipItem.senderDisplay rendering so the InboxTab and
      // asset-detail history always agree.
      const counterparty = t.is_public
        ? 'public link'
        : !t.sender_anonymous && t.sender_username
          ? `@${t.sender_username}`
          : 'anonymous';
      const row: Extract<AssetDetailTxRow, { kind: 'tip-received' }> = {
        kind: 'tip-received',
        tipId: t.id,
        amountAtomic: BigInt(t.amount),
        ticker: assetId.toUpperCase(),
        counterparty,
        ...(t.recipient_platform ? { platform: t.recipient_platform } : {}),
        timestamp: t.created_at,
        // Surface status + confs so the row can render the
        // confirmation progress + the Claim button on ready tips.
        // Matches the InboxTab plumbing.
        status: t.status,
        ...(typeof t.funding_confirmations === 'number' ? { fundingConfirmations: t.funding_confirmations } : {}),
        ...(typeof t.confirmations_required === 'number' ? { confirmationsRequired: t.confirmations_required } : {}),
        ...(typeof t.is_claimable === 'boolean' ? { isClaimable: t.is_claimable } : {}),
        ...(t.claimed_at ? { claimedAt: t.claimed_at } : {}),
        ...(t.clawed_back_at ? { clawedBackAt: t.clawed_back_at } : {}),
        isPublic: t.is_public,
      };
      out.push(row);
    }
  }

  return out;
}

/**
 * Per-chain adapter. Pulls from whichever history endpoint the asset's
 * family supports, normalizes to the AssetDetailTxRow shape the UI
 * component renders.
 */
async function loadAssetHistory(
  assetId: string,
  wallet: UnlockedWallet,
  userId: string | undefined,
  onTipHeight: (height: number) => void,
  assertCurrent: () => void,
): Promise<AssetDetailTxRow[]> {
  assertCurrent();
  // Grin (the only consumer of userId) is now scan-based with no server history;
  // kept in the signature for call-site stability.
  void userId;
  if (assetId === 'btc' || assetId === 'ltc') {
    const addr = wallet.addresses[assetId];
    if (!addr) return [];
    const scan = await readUtxoScan(wallet, assetId);
    assertCurrent();
    if (scan?.refs) {
      return utxoHistoryRows(
        await chainProviders.utxo(assetId).getHistoryMulti(scan.refs.map((x) => x.address)),
      );
    }
    return utxoHistoryRows(await chainProviders.utxo(assetId).getHistory(addr));
  }
  if (assetId === 'xmr' || assetId === 'wow') {
    const addr = wallet.addresses[assetId];
    const viewKeyHex = bytesToHex(wallet.keys[assetId].privateViewKey);
    if (!addr) return [];
    const r = await chainProviders.lws(assetId).getHistory(addr, viewKeyHex);
    assertCurrent();
    if (r.error || !r.data) {
      throw new HistoryUnavailableError(r.error || 'the server returned no history');
    }
    // `blockchain_height` is the HEIGHT of the newest block (monero-lws
    // `get_last_block().id`), not a count: it is the tip as it stands.
    const tip = lwsTipHeight(r.data.blockchain_height);
    if (tip !== undefined) onTipHeight?.(tip);
    const spendKeyHex = bytesToHex(wallet.keys[assetId].privateSpendKey);
    const rows: AssetDetailTxRow[] = [];
    for (const t of r.data.transactions) {
      // `spent_outputs` are CANDIDATES, not facts. monero-lws records a spend
      // for every ring member matching one of this account's outputs, with no
      // key-image check, so an output of ours used as somebody else's DECOY
      // arrives here looking exactly like our own spend. Counting those was
      // showing strangers' transactions as our sends, one per decoy sampling,
      // each for the full value of the decoyed output.
      //
      // Recomputing the key image with the spend key is the only thing that
      // separates the two, which is what the balance path already does
      // (wallet-flow.ts). History has to do it too or it disagrees with the
      // balance, and a wallet whose history and balance disagree reads as
      // theft.
      let spent = 0n;
      for (const o of t.spent_outputs) {
        assertCurrent();
        let ours = false;
        try {
          const computed = await verifyKeyImage({
            privateViewKeyHex: viewKeyHex,
            privateSpendKeyHex: spendKeyHex,
            txPubKeyHex: o.tx_pub_key,
            outputIndex: o.out_index,
            ...(o.subaddr_index
              ? { subaddrMajor: o.subaddr_index.major, subaddrMinor: o.subaddr_index.minor }
              : {}),
          });
          ours = computed.toLowerCase() === o.key_image.toLowerCase();
        } catch {
          // History is display-only and never gates spending, so the safe
          // direction here is the OPPOSITE of the balance path's fail-closed
          // rule: omitting one real send beats inventing sends that are not
          // ours. A verifier that throws leaves this candidate out.
          ours = false;
        }
        assertCurrent();
        if (ours) spent += BigInt(o.amount);
      }

      const settled = settleCryptonote(BigInt(t.total_received), spent);
      // Drop rows where nothing was ours: a decoy-only appearance is not the
      // user's transaction and has no business in their activity list.
      if (!settled) continue;
      rows.push({
        kind: 'cryptonote',
        direction: settled.direction,
        amountAtomic: settled.amountAtomic,
        txid: t.txid,
        heightOrPending: t.is_pending ? 'pending' : t.height,
        timestamp: t.timestamp,
      });
    }
    return rows;
  }
  if (assetId === 'grin') {
    const entries = await readGrinJournal();
    assertCurrent();
    const route = { backendUrl: api.getBaseUrl(), apiStyle: api.getWalletApiStyle() };
    const rows = entries.map(grinJournalEntryToRow);
    const queue = entries.entries();
    const signal = AbortSignal.timeout(10_000);
    async function worker() {
      for (const [index, entry] of queue) {
        assertCurrent();
        const chainStatus = await grinChainStatus(entry, route, async excess => {
          assertCurrent();
          if (signal.aborted) return undefined;
          const result = await api.observeGrinKernel(excess, entry.lastMinedHeight, { signal, timeoutMs: 10_000, maxResponseBytes: 4096, assertCurrent });
          assertCurrent();
          return result.error ? undefined : result.data ?? undefined;
        }, async height => {
          assertCurrent();
          await rememberGrinInclusion(entry, wallet.fingerprint, height);
        });
        if (chainStatus) rows[index]!.chainStatus = chainStatus;
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, entries.length) }, worker));
    assertCurrent();
    return rows;
  }
  return [];
}





/** The cause a failed history read reports, for the coin screen to show under
 *  its error: the server's own message, or what the mapper threw on. */
function historyFailureReason(e: unknown): string {
  return e instanceof Error && e.message ? e.message : String(e);
}

/** Map a client tx-journal entry onto the UI's `grin` history-row shape. */
function grinJournalEntryToRow(e: GrinTxJournalEntry): Extract<AssetDetailTxRow, { kind: 'grin' }> {
  return {
    kind: 'grin',
    direction: e.direction === 'send' ? 'out' : 'in',
    amountAtomic: BigInt(Math.max(0, Math.round(e.amountNanogrin))),
    feeAtomic: BigInt(Math.max(0, Math.round(e.fee ?? 0))),
    kernelExcess: e.kernelExcess ?? null,
    slateId: e.slateId,
    status: e.status,
    ...(e.counterparty ? { counterpartyUsername: e.counterparty } : {}),
    timestamp: new Date(e.createdAt).toISOString(),
  };
}

/** Explorer URL for any row, or null when the chain or row has none. */
function explorerUrlFor(assetId: string, row: AssetDetailTxRow): string | null {
  if (row.kind === 'tip-sent' || row.kind === 'tip-received') return null;
  if (row.kind === 'pending-outgoing') {
    if (row.context?.kind === 'swap-deposit') return null;
    return explorerUrlForPendingOutgoing(assetId, row.txid);
  }
  return explorerUrlForRow(assetId, row);
}
