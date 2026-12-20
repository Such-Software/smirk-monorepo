import { useState } from 'preact/hooks';
import { api, assertRestoreAssetReady, type RestoreContext, type UnlockedWallet } from '@smirk/core';
import {
  InboxTab,
  useRoute,
  formatAmountWithTicker,
  type InboxItem,
  type InboxTipItem,
  copyText,
} from '@smirk/ui';
import { store } from '../singletons';
import { cancelInboxItem } from '../inbox-actions';
import type { InboxSession } from '../inbox-session';
import { JoinedMessages } from './joined-messages';
import { authorizeOperation, assertOperationSession } from '../operation-auth';
import { showMessage, useActionDialogScope } from '../action-dialog';

/**
 * InboxPasteRouter: universal paste-and-dispatch screen.
 *
 * One textarea. User pastes a slatepack of any sta (S1/S2/I1/I2/S3/I3);
 * the shell's onDispatch inspects the slate, seeds the appropriate
 * wizard slot, and navigates there. The user never has to know what
 * kind of slatepack they have; they just paste once.
 */
export function InboxPasteRouter({
  onReadClipboard,
  onDispatch,
  onExit,
}: {
  onReadClipboard?: () => Promise<string>;
  onDispatch: (armored: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  onExit: () => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Accept a slatepack OR a goblin:/nostr: pay-link; the shell's onDispatch
  // routes a pay-link to a pre-filled Send flow, a slatepack to the right wizard.
  const looksDispatchable = (s: string): boolean => {
    const t = s.trimStart();
    return t.startsWith('BEGINSLATEPACK') || /^(goblin|nostr):/i.test(t);
  };

  const submit = async () => {
    const trimmed = text.trim();
    if (!looksDispatchable(trimmed)) {
      setError("Doesn't look like a slatepack or a pay-link");
      return;
    }
    setError(null);
    setBusy(true);
    const result = await onDispatch(trimmed);
    setBusy(false);
    if (!result.ok) setError(result.error);
  };

  const pasteFromClipboard = async () => {
    if (!onReadClipboard) return;
    try {
      const clip = await onReadClipboard();
      if (looksDispatchable(clip)) {
        setText(clip);
        setError(null);
      } else {
        setError("Clipboard doesn't contain a slatepack.");
      }
    } catch {
      setError('Could not read clipboard. Paste manually below.');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
        <button
          onClick={onExit}
          style={{
            background: 'transparent',
            border: 'none',
            color: 'inherit',
            cursor: 'pointer',
            fontSize: 12,
            padding: '4px 8px',
          }}
        >
          ‹ Back
        </button>
        <span style={{ opacity: 0.5 }}>Paste slatepack</span>
        <span style={{ width: 60 }} />
      </header>

      <h2 style={{ fontSize: 15, margin: '0 0 4px' }}>Paste a slatepack</h2>
      <div style={{ fontSize: 12, color: 'var(--smirk-fg-muted)', marginBottom: 4 }}>
        Drop in any Grin slatepack — incoming payment (S1), invoice (I1),
        signed response (S2/I2). We'll figure out what kind it is and
        route you to the right next step.
      </div>

      <textarea
        data-testid="paste-dispatch-input"
        value={text}
        onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        placeholder="BEGINSLATEPACK.&#10;…&#10;ENDSLATEPACK."
        rows={6}
        autoFocus
        style={{
          width: '100%',
          fontFamily: 'monospace',
          fontSize: 11,
          padding: '8px 10px',
          borderRadius: 6,
          border: '1px solid var(--smirk-border)',
          background: 'var(--smirk-bg-elevated, rgba(255,255,255,0.03))',
          color: 'inherit',
          resize: 'vertical',
          boxSizing: 'border-box',
        }}
      />

      {error && (
        <div style={{ fontSize: 12, color: 'var(--smirk-negative, #ff6b6b)' }}>
          {error}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        {onReadClipboard && (
          <button
            onClick={pasteFromClipboard}
            style={{
              background: 'transparent',
              color: 'inherit',
              border: '1px solid var(--smirk-border)',
              cursor: 'pointer',
              fontSize: 12,
              padding: '6px 12px',
              borderRadius: 6,
            }}
          >
            📋 Paste from clipboard
          </button>
        )}
        <button
          data-testid="paste-dispatch-submit"
          onClick={() => void submit()}
          disabled={!text.trim() || busy}
          style={{
            flex: 1,
            background: text.trim() && !busy ? 'var(--smirk-accent)' : 'rgba(255,255,255,0.06)',
            color: 'var(--smirk-accent-fg, #fff)',
            border: 'none',
            cursor: text.trim() && !busy ? 'pointer' : 'not-allowed',
            fontSize: 13,
            fontWeight: 600,
            padding: '8px 16px',
            borderRadius: 6,
            fontFamily: 'inherit',
          }}
        >
          {busy ? 'Inspecting…' : 'Continue'}
        </button>
      </div>
    </div>
  );
}

/**
 * PasteTipLinkScreen: entry point for public tips shared as a URL.
 *
 * Public tips never land in the received-tips list because they're
 * not addressed to a specific username; the URL fragment is the only
 * access token. Whoever pastes the link in here can claim the funds.
 *
 * On success we render the swept amount + txid in a toast and bounce
 * back to Inbox; the shell auto-unhides the asset so the funds appear
 * on Home.
 */
export function PasteTipLinkScreen({
  onReadClipboard,
  onClaim,
  onExit,
}: {
  onReadClipboard?: () => Promise<string>;
  onClaim: (
    url: string,
  ) => Promise<
    | { ok: true; assetId?: string; amountAtomic?: bigint; confirming?: boolean }
    | { ok: false; error: string }
  >;
  onExit: () => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    assetId?: string;
    amountAtomic?: bigint;
    confirming?: boolean;
  } | null>(null);

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setError('Paste a tip link first.');
      return;
    }
    setError(null);
    setBusy(true);
    const outcome = await onClaim(trimmed);
    setBusy(false);
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    const next: { assetId?: string; amountAtomic?: bigint; confirming?: boolean } = {};
    if (outcome.assetId !== undefined) next.assetId = outcome.assetId;
    if (outcome.amountAtomic !== undefined) next.amountAtomic = outcome.amountAtomic;
    if (outcome.confirming) next.confirming = true;
    setResult(next);
  };

  const pasteFromClipboard = async () => {
    if (!onReadClipboard) return;
    try {
      const clip = await onReadClipboard();
      setText(clip);
      setError(null);
    } catch {
      setError('Could not read clipboard. Paste manually below.');
    }
  };

  if (result) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <header style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
          <span style={{ width: 60 }} />
          <span style={{ opacity: 0.5 }}>Claim sent</span>
          <span style={{ width: 60 }} />
        </header>
        <div
          data-testid="paste-tip-success"
          style={{
            padding: 16,
            background: 'var(--smirk-bg-elevated, rgba(255,255,255,0.03))',
            border: '1px solid var(--smirk-accent)',
            borderRadius: 8,
            textAlign: 'center',
          }}
        >
          <div style={{ fontSize: 28, marginBottom: 8 }}>✓</div>
          <div style={{ fontSize: 14, fontWeight: 600 }} data-testid="paste-tip-success-title">
            {result.confirming
              ? 'Claim sent, confirming'
              : result.assetId && result.amountAtomic !== undefined
                ? `Claim sent for ${formatAmountWithTicker(result.amountAtomic, result.assetId)}`
                : 'Claim sent'}
          </div>
          <div
            style={{
              fontSize: 11,
              color: 'var(--smirk-fg-muted)',
              marginTop: 6,
            }}
          >
            {result.confirming
              ? 'You claimed this tip earlier and the funds already reached your wallet. Smirk has now proved that claim; the tip settles once the network confirms the transfer.'
              : 'Check your wallet for the funds after the network confirms the transfer.'}
          </div>
        </div>
        <button
          onClick={onExit}
          data-testid="paste-tip-done-btn"
          style={{
            background: 'var(--smirk-accent)',
            color: 'var(--smirk-accent-fg, #fff)',
            border: 'none',
            cursor: 'pointer',
            fontSize: 13,
            fontWeight: 600,
            padding: '10px 16px',
            borderRadius: 6,
            fontFamily: 'inherit',
          }}
        >
          Back to Inbox
        </button>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
        <button
          onClick={onExit}
          style={{
            background: 'transparent',
            border: 'none',
            color: 'inherit',
            cursor: 'pointer',
            fontSize: 12,
            padding: '4px 8px',
          }}
        >
          ‹ Back
        </button>
        <span style={{ opacity: 0.5 }}>Paste tip link</span>
        <span style={{ width: 60 }} />
      </header>

      <h2 style={{ fontSize: 15, margin: '0 0 4px' }}>Claim a tip from a link</h2>
      <div style={{ fontSize: 12, color: 'var(--smirk-fg-muted)', marginBottom: 4 }}>
        Paste a Smirk public-tip URL (smirk.cash/tip/…#…). The fragment
        after the # is the spend key — keep the full URL secret until
        you've claimed.
      </div>

      <textarea
        data-testid="paste-tip-input"
        value={text}
        onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        placeholder="https://smirk.cash/tip/…#…"
        rows={3}
        autoFocus
        style={{
          width: '100%',
          fontFamily: 'monospace',
          fontSize: 11,
          padding: '8px 10px',
          borderRadius: 6,
          border: '1px solid var(--smirk-border)',
          background: 'var(--smirk-bg-elevated, rgba(255,255,255,0.03))',
          color: 'inherit',
          resize: 'vertical',
          boxSizing: 'border-box',
        }}
      />

      {error && (
        <div data-testid="paste-tip-error" style={{ fontSize: 12, color: 'var(--smirk-negative, #ff6b6b)' }}>
          {error}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        {onReadClipboard && (
          <button
            data-testid="paste-tip-clipboard-btn"
            onClick={pasteFromClipboard}
            style={{
              background: 'transparent',
              color: 'inherit',
              border: '1px solid var(--smirk-border)',
              cursor: 'pointer',
              fontSize: 12,
              padding: '6px 12px',
              borderRadius: 6,
            }}
          >
            📋 Paste from clipboard
          </button>
        )}
        <button
          data-testid="paste-tip-claim-btn"
          onClick={() => void submit()}
          disabled={!text.trim() || busy}
          style={{
            flex: 1,
            background: text.trim() && !busy ? 'var(--smirk-accent)' : 'rgba(255,255,255,0.06)',
            color: 'var(--smirk-accent-fg, #fff)',
            border: 'none',
            cursor: text.trim() && !busy ? 'pointer' : 'not-allowed',
            fontSize: 13,
            fontWeight: 600,
            padding: '8px 16px',
            borderRadius: 6,
            fontFamily: 'inherit',
          }}
        >
          {busy ? 'Claiming…' : 'Claim'}
        </button>
      </div>
    </div>
  );
}

export function InboxRouter({
  owner,
  wallet,
  restoreContext,
  inbox,
  tips,
  tipError = null,
  onRefresh,
  onClaimTip,
}: {
  owner?: InboxSession;
  wallet: UnlockedWallet;
  restoreContext?: RestoreContext | null;
  /** Backend user UUID from `bootstrap.userId`. Required for Grin API
   *  calls: the local seed fingerprint won't parse as a UUID
   *  server-side. */
  userId: string;
  inbox: { items: InboxItem[]; loading: boolean; error: string | null };
  tips: InboxTipItem[];
  tipError?: string | null;
  onRefresh: () => Promise<void>;
  onClaimTip: (item: InboxTipItem) => Promise<void>;
}) {
  const { navigate, route, tab } = useRoute();
  const [actionError, setActionError] = useState<string | null>(null);
  const actionDialog = useActionDialogScope(wallet, route.current, api.getBaseUrl());
  if (owner && !owner.active()) {
    return <div role="status" data-testid="inbox-signing-in" style={{ padding: 16, fontSize: 15 }}>Waiting for sign-in…</div>;
  }
  const assertGrinReady = () => {
    owner?.current();
    if (!restoreContext) return;
    if (restoreContext.fingerprint !== wallet.fingerprint) throw new Error('Restore context belongs to a different wallet.');
    assertRestoreAssetReady(restoreContext, api, 'grin');
  };
  let grinReady = true;
  try { assertGrinReady(); } catch { grinReady = false; }
  const runGrinAction = (action: () => Promise<void>) => {
    setActionError(null);
    void action().catch(() => {
      try {
        assertGrinReady();
        setActionError('Could not complete this Grin action. Retry after checking wallet authorization and local storage.');
      } catch {
        setActionError('Grin history is not admitted for this session. Review restore choices before continuing.');
      }
    });
  };
  // Tapping a pending_to_sign row seeds the GrinPasteIncomingWizard
  // with the relay's slatepack + relayId so the user lands at the
  // auto-sign step instead of pasting manually. The wizard's sign
  // handler posts S2 back through the relay (api.signGrinSlatepack)
  // when relayId is set, advancing the sender's queue automatically.
  const handleOpenIncomingSign = async (
    slatepack: string,
    relayId: string,
  ) => {
    assertGrinReady();
    await store.update((s) => {
      assertGrinReady();
      s.wizards['grin-paste-incoming'] = {
        step: 1, // skip the Paste step (already have S1)
        startedAt: Date.now(),
        fields: {
          armoredIncoming: slatepack,
          relayId,
        },
      };
    });
    assertGrinReady();
    void navigate('home/receive/grin-incoming');
    // wallet param reserved for v0.4 (multi-pending tracking that keys
    // wizard slots by counterparty / relay_id rather than overwriting
    // the singleton slot).
    void wallet;
  };
  // pending_to_finalize: the SendWizard's existing wizard.fields already
  // hold the sender context for the in-flight S1 (set on send-time).
  // Pre-fill the S2 textarea via wizard.fields.grinPastedS2 so the
  // user just hits "Finalize & broadcast" in the Exchange step. If the
  // wizard's slate_id doesn't match the inbox row (e.g. user sent
  // twice), they can still cancel + restart manually.
  const handleOpenIncomingFinalize = async (slatepack: string) => {
    assertGrinReady();
    await store.update((s) => {
      assertGrinReady();
      const w = s.wizards.send;
      if (w) {
        w.fields.grinPastedS2 = slatepack;
      }
    });
    assertGrinReady();
    // Clipboard fallback for the "wizard slot mismatch" case.
    void copyText(slatepack).catch(() => undefined);
    void navigate('home/send');
  };
  // Cancellation consults the sealed local phase. Relay expiry cannot release holds.
  const handleCancel = async (item: InboxItem) => {
    assertGrinReady();
    // Don't silently swallow: if we can't cancel this row (backend ownership
    // check, or a Nostr gift-wrap that won't send) the user sees nothing happen
    // and the row sticks around forever. Surface the failure so they can act on
    // it. Routes over the item's transport: a Nostr item (relayId packs the
    // counterparty) gift-wraps a cancel back to the sender; a backend item hits
    // the relay cancel endpoint.
    const cancelRes = await cancelInboxItem({ relayId: item.relayId,
      beforeCancel: async () => {
        assertGrinReady();
        await authorizeOperation('sign', wallet, 'Cancel this unsigned Grin exchange');
        assertOperationSession(wallet); assertGrinReady();
      },
    });
    assertGrinReady();
    if (cancelRes.error) {
      await showMessage(`Couldn't cancel: ${cancelRes.error}`, actionDialog.signal);
      return;
    }
    await onRefresh();
  };

  // useRoute returns Home until the persisted section has loaded. Do not
  // start a DM subscription while opening Grin or a tip from a deep link.
  if (tab !== 'inbox') return null;
  const section = route.current === 'inbox/grin' ? 'grin' : route.current === 'inbox/tips' ? 'tips' : 'messages';
  return (
    <InboxTab
      {...(owner ? { claims: owner.claims } : {})}
      section={section}
      onSelect={next => void navigate(next === 'messages' ? 'inbox' : `inbox/${next}`)}
      tipError={tipError}
      grinReady={grinReady}
      items={grinReady ? inbox.items : []}
      tips={tips}
      loading={inbox.loading}
      error={actionError || (grinReady ? inbox.error : null)}
      onRefresh={() => void onRefresh()}
      onClaimTip={(item) => onClaimTip(item)}
      {...(grinReady ? { onPasteSlatepack: () => runGrinAction(async () => {
        assertGrinReady();
        await store.update((s) => {
          assertGrinReady();
          delete s.wizards['grin-paste-router'];
        });
        assertGrinReady();
        await navigate('home/inbox/paste');
      }) } : {})}
      onPasteTipLink={() => { if (!owner || owner.active()) void navigate('home/inbox/paste-tip'); }}
      onOpenIncomingSign={(item) =>
        runGrinAction(() => handleOpenIncomingSign(item.slatepack, item.relayId))
      }
      onOpenIncomingFinalize={(item) =>
        runGrinAction(() => handleOpenIncomingFinalize(item.slatepack))
      }
      onCancel={(item) => runGrinAction(() => handleCancel(item))}
    >
      <JoinedMessages key={wallet.fingerprint + api.getBaseUrl()} wallet={wallet}
        openRoom={route.current === 'inbox/messages'} />
    </InboxTab>
  );
}
