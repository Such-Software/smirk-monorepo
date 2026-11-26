import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api, capHasTips, peekCapabilities, createNostrChannelIO, readNpubTips, type NpubTip, type UnlockedWallet } from '@smirk/core';
import { SentTipsScreen, tipFundingPresentation, type SentTipRow } from '@smirk/ui';
import { listTipKeyBackups, type TipKeyBackup } from '../tip-key-backup';
import { clawbackSocialTip } from '../tip-claim-handler';
import { getActiveNostrIdentityFromWallet } from '../nostr-vault';
import { shortNpubFromHex } from '../tip-recipient';
import { resolveIcon } from '../icons';
import type { WalletSession } from '../types';
import { backendScope } from '../backend-generation';
import { walletKeystore } from '../singletons';
import { startVisibleRefresh } from '../visible-refresh';

/** Our own gift-wrap history copies, by tip id. Best effort: a relay outage
 *  only loses the recipient and message on person tips, never the row. */
async function loadPersonTipHistory(wallet: UnlockedWallet, current: () => boolean): Promise<Map<string, NpubTip>> {
  try {
    const resolved = await getActiveNostrIdentityFromWallet(wallet);
    if (!current() || !resolved.identity) return new Map();
    const { sent } = await readNpubTips(createNostrChannelIO(resolved.identity));
    return new Map(sent.map((t) => [t.tipId, t]));
  } catch {
    return new Map();
  }
}

/**
 * Sent Tips cross-asset surface. Loads the user's sent tips from
 * the backend and overlays local IndexedDB backups so rows that
 * survived a backend incident still show up + can be clawed back
 * via the local key material.
 */
export function SentTipsRoute({
  wallet,
  session,
  onRefresh,
  onBack,
}: {
  wallet: UnlockedWallet;
  session: WalletSession | null;
  onRefresh: () => Promise<void>;
  onBack: () => void;
}) {
  const userId = session?.bootstrap?.userId;
  const enabled = !!userId && capHasTips(peekCapabilities());
  const ownerRef = useRef<{
    wallet: UnlockedWallet;
    userId: string | undefined;
    enabled: boolean;
    token: string | null;
    backend: ReturnType<typeof backendScope>;
    generation: number;
  }>();
  if (!ownerRef.current || ownerRef.current.wallet !== wallet || ownerRef.current.userId !== userId
    || ownerRef.current.enabled !== enabled || ownerRef.current.token !== api.getAccessToken() || !ownerRef.current.backend.current()) {
    // Invalidate the previous render immediately, before effect cleanup.
    ownerRef.current = { wallet, userId, enabled, token: api.getAccessToken(), backend: backendScope(api), generation: walletKeystore.captureSessionGeneration() };
  }
  const owner = ownerRef.current;
  const current = () => {
    if (ownerRef.current !== owner || !owner.enabled || api.getAccessToken() !== owner.token || !owner.backend.current()
      || walletKeystore.captureSessionGeneration() !== owner.generation) return false;
    try { return walletKeystore.getUnlocked() === wallet; } catch { return false; }
  };
  type ServerTips = NonNullable<Awaited<ReturnType<typeof api.getSentSocialTips>>['data']>['tips'];
  const [data, setData] = useState<{ owner: typeof owner; tips: ServerTips }>({ owner, tips: [] });
  const [metadata, setMetadata] = useState<{ owner: typeof owner; backups: TipKeyBackup[]; personTips: Map<string, NpubTip> }>({ owner, backups: [], personTips: new Map() });
  const [status, setStatus] = useState<{ owner: typeof owner; loading: boolean; error?: string }>({ owner, loading: enabled });
  const refresher = useRef<ReturnType<typeof startVisibleRefresh<ServerTips>>>();

  useEffect(() => {
    if (!current()) return;
    if (!owner.token || api.isSessionRejected()) {
      setStatus({ owner, loading: false, error: 'Sign in again to refresh sent tips' });
      return;
    }
    // Metadata is fetched once per wallet/backend scope. Confirmation polling
    // only reads the selected backend, never Nostr history or backup keys.
    void Promise.all([
      listTipKeyBackups(wallet.keys.btc?.privateKey).catch(() => []),
      loadPersonTipHistory(wallet, current),
    ]).then(([backups, personTips]) => {
      if (current()) setMetadata({ owner, backups, personTips });
    });
    const refresh = startVisibleRefresh<ServerTips>({
      current,
      canRead: () => api.getAccessToken() !== null && !api.isSessionRejected(),
      read: async () => {
        // One attempt through the existing client. Its retryable variant could
        // start another request after a lock or backend change.
        const response = await api.request<{ tips: ServerTips }>('/tips/social/sent', { method: 'GET' });
        if (response.error || !response.data || !Array.isArray(response.data.tips)) {
          throw new Error(response.error ?? 'Sent tip status unavailable');
        }
        return response.data.tips;
      },
      value: (tips) => {
        setData({ owner, tips });
        setStatus({ owner, loading: false });
      },
      failure: (error) => setStatus({ owner, loading: false, error: error instanceof Error ? error.message : 'Failed to load sent tips' }),
      loading: (loading) => setStatus((previous) => previous.owner === owner ? { ...previous, loading } : { owner, loading }),
      document,
      window,
    });
    refresher.current = refresh;
    return () => {
      refresh.stop();
      if (refresher.current === refresh) refresher.current = undefined;
      if (ownerRef.current === owner) ownerRef.current = undefined;
    };
  }, [owner]);

  const rows = useMemo(() => {
    const serverTips = data.owner === owner ? data.tips : [];
    const backups = metadata.owner === owner ? metadata.backups : [];
    const personTips = metadata.owner === owner ? metadata.personTips : new Map<string, NpubTip>();
    const backupsById = new Map(backups.map((b) => [b.tipId, b]));
    const serverIds = new Set(serverTips.map((t) => t.id));
    const out: SentTipRow[] = [];
    for (const t of serverTips) {
      const backup = backupsById.get(t.id);
      // Reconstruct the share URL only for public tips that have
      // (a) buried funding and (b) a local backup carrying the URL
      // fragment. Pre-2026-06-04 backups lack the fragment field:
      // those tips show no Copy link button (but can still be
      // clawed back; the funds are recoverable, just the URL
      // isn't). The fragment is the secret that decrypts the
      // backend's `encrypted_key`, must never leave the client.
      const funding = tipFundingPresentation({ status: t.status, fundingConfirmations: t.funding_confirmations, confirmationsRequired: t.confirmations_required, isClaimable: t.is_claimable });
      const shareUrl =
        t.is_public &&
        funding.readyToClaim &&
        backup?.urlFragmentEncoded
          ? `https://smirk.cash/tip/${t.id}#${backup.urlFragmentEncoded}`
          : undefined;
      // A person tip: who it went to and its message come from our own
      // gift-wrap copy, else from the local backup's display label.
      const person = personTips.get(t.id);
      const recipientDisplay = person ? shortNpubFromHex(person.counterpartyHex) : backup?.recipientDisplay;
      const expiresAtSec = person?.expiresAt ?? backup?.expiresAt;
      out.push({
        id: t.id,
        asset: t.asset,
        amount: t.amount,
        recipientPlatform: t.recipient_platform ?? null,
        recipientUsername: t.recipient_username ?? null,
        isPublic: t.is_public,
        status: t.status,
        createdAt: t.created_at,
        fundingConfirmations: t.funding_confirmations,
        confirmationsRequired: t.confirmations_required,
        ...(typeof t.is_claimable === 'boolean' ? { isClaimable: t.is_claimable } : {}),
        ...(backup ? { hasLocalBackup: true } : {}),
        ...(shareUrl ? { shareUrl } : {}),
        ...(recipientDisplay ? { recipientDisplay } : {}),
        ...(person?.memo ? { memo: person.memo } : {}),
        ...(expiresAtSec ? { expiresAt: new Date(expiresAtSec * 1000).toISOString() } : {}),
      });
    }
    // Orphan local backups: server lost the row but we can still
    // clawback locally via the stored key material.
    for (const b of backups) {
      if (serverIds.has(b.tipId)) continue;
      out.push({
        id: b.tipId,
        asset: b.asset,
        amount: b.amount,
        recipientPlatform: null,
        recipientUsername: null,
        isPublic: b.isPublic,
        status: 'pending',
        createdAt: new Date(b.createdAt).toISOString(),
        fundingConfirmations: 0,
        confirmationsRequired: 0,
        hasLocalBackup: true,
        ...(b.recipientDisplay ? { recipientDisplay: b.recipientDisplay } : {}),
        ...(b.expiresAt ? { expiresAt: new Date(b.expiresAt * 1000).toISOString() } : {}),
      });
    }
    return out;
  }, [data, metadata, owner]);
  const loading = status.owner === owner ? status.loading : enabled;
  const error = status.owner === owner ? status.error : undefined;
  const load = () => refresher.current?.refresh() ?? Promise.resolve();

  // A signed funding transaction that was never recorded server-side leaves the
  // tip a draft. Cancel cannot see the chain, so record the candidate txid first.
  // The attach is idempotent per (tip, txid) and the backend verifies the amount.
  const candidateFor = (tipId: string): string | undefined => {
    const backup = (metadata.owner === owner ? metadata.backups : []).find((b) => b.tipId === tipId);
    if (!backup?.fundingTxid) return undefined;
    if (backup.fundingBackendUrl !== undefined && backup.fundingBackendUrl !== api.getBaseUrl()) return undefined;
    return backup.fundingTxid;
  };
  const attachedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!current() || data.owner !== owner) return;
    let recorded = false;
    void (async () => {
      for (const t of data.tips) {
        const txid = t.status === 'draft' ? candidateFor(t.id) : undefined;
        if (!txid || attachedRef.current.has(t.id)) continue;
        attachedRef.current.add(t.id);
        const r = await api.attachSocialTipFunding(t.id, txid);
        if (!r.error && r.data) recorded = true; else attachedRef.current.delete(t.id);
        if (!current()) return;
      }
      if (recorded) void load();
    })();
  }, [data, metadata, owner]);

  return (
    <SentTipsScreen
      rows={rows}
      loading={loading}
      {...(error ? { error } : {})}
      onBack={onBack}
      onRefresh={load}
      onClawback={async (tipId) => {
        if (!current()) return { ok: false, error: 'Wallet session changed' };
        // Full on-chain clawback; see tip-claim-handler.ts.
        // Decrypts local backup, sweeps tip address back to sender's
        // wallet, marks backend as clawed_back, refreshes balances.
        const userId = session?.bootstrap?.userId;
        if (!userId) return { ok: false, error: 'Wallet not bootstrapped' };
        const outcome = await clawbackSocialTip(wallet, userId, tipId);
        if (!outcome.ok) return { ok: false, error: outcome.error };
        if (!current()) return { ok: false, error: 'Wallet session changed; refresh to reconcile' };
        // Submission can precede confirmation. Keep the recovery key and
        // let the next status read update the row.
        void onRefresh();
        return { ok: true };
      }}
      onDiscardDraft={async (tipId) => {
        if (!current()) return { ok: false, error: 'Wallet session changed' };
        const candidate = candidateFor(tipId);
        if (candidate) {
          const attached = await api.attachSocialTipFunding(tipId, candidate);
          if (!current()) return { ok: false, error: 'Wallet session changed; refresh to reconcile' };
          if (!attached.error && attached.data) {
            void load();
            return { ok: false, error: 'This tip was already funded. The server has now recorded it. Use Cancel and reclaim instead.' };
          }
          return { ok: false, error: 'This tip has a signed funding transaction the server has not recorded yet. Try again before canceling.' };
        }
        const r = await api.cancelSocialTip(tipId);
        if (r.error || r.data?.ok !== true) {
          return { ok: false, error: r.error ?? 'The server did not confirm cancellation' };
        }
        if (!current()) return { ok: false, error: 'Wallet session changed; refresh to reconcile' };
        // The server cancels the draft row without checking for an on-chain
        // payment. Keep the row and its recovery key through the next refresh.
        return { ok: true };
      }}
      resolveIcon={resolveIcon}
    />
  );
}
