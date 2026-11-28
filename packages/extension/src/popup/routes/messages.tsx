import { useEffect, useRef, useState } from 'preact/hooks';
import { uiDrafts } from '../singletons';
import {
  api,
  initSmirkMessaging,
  decryptWrap,
  subscribeDms,
  sendDm,
  DmSendAttempt,
  dmChatStatus,
  assertOutgoingChatText,
  dmSenderNameHint,
  verifyDmSenderName,
  formatNostrAuthority,
  encodeNpub,
  dmPeerKey,
  dmReplyParent,
  type UnlockedWallet,
  type NostrIdentity,
  type DirectMessage,
  type DmSubscription,
  type GiftWrapEvent,
} from '@smirk/core';
import { IdentityPicker, CopyableNpub, type PickerIdentity } from '@smirk/ui';
import { settingsInputStyle } from '../ui-shared';
import { authorizeOperation, assertOperationSession } from '../operation-auth';
import {
  getActiveNostrIdentityFromWallet,
  resolveNostrIdentityForOrigin,
  listNostrIdentitiesForPicker,
} from '../nostr-vault';
import { backendScope } from '../backend-generation';
import { afterDmAccepted, DmComposer } from '../dm-composer';
import { useDraft } from '../ui-drafts-hook';

const DM_EMPTY: Readonly<{ recipient: string; text: string }> = Object.freeze({ recipient: '', text: '' });
import { nip05HomeDomain } from '../nip05';

/**
 * Settings → Messages (Identity/messaging plane). Basic NIP-17 encrypted DMs over
 * the backend's relay: subscribe to our inbox while open, and compose to an npub.
 * Reads the relay URL from /capabilities and self-disables when the instance runs
 * no relay. The subscription lives for the screen's lifetime (a basic surface;
 * background delivery + notifications are future work).
 */

export function MessagesRoute({ wallet, onBack }: { wallet: UnlockedWallet; onBack: () => void }) {
  const [ready, setReady] = useState<'loading' | 'off' | 'on'>('loading');
  const [identity, setIdentity] = useState<NostrIdentity | null>(null);
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [reply, setReply] = useState<DirectMessage | null>(null);
  const [senderNames, setSenderNames] = useState<Record<string, { hint?: string; verified?: string; error?: string }>>({});
  const nameTasks = useRef(new Map<string, { hint?: string; at: number }>());
  const selection = useRef({ pubkey: '', generation: 0 });
  // The composer survives the popup closing on blur (ui-drafts.ts). Cleared on lock and wallet switch.
  // The shared hook never lets a late restore overwrite text already typed, and drops a load from the previous wallet.
  const dmDraft = useDraft<{ recipient: string; text: string }>(uiDrafts, 'dm-compose', wallet.fingerprint, DM_EMPTY);
  const draftValue = dmDraft.value && typeof dmDraft.value.recipient === 'string' && typeof dmDraft.value.text === 'string' ? dmDraft.value : DM_EMPTY;
  const recipient = draftValue.recipient, text = draftValue.text;
  const setRecipient = (value: string) => dmDraft.set(prev => ({ ...prev, recipient: value }));
  const setText = (value: string) => dmDraft.set(prev => ({ ...prev, text: value }));
  const composerPubkey = useRef('');
  const draftAttempt = useRef<{ binding: string; attempt: DmSendAttempt } | null>(null);
  const [cooldownMs, setCooldownMs] = useState(0);
  const [status, setStatus] = useState<'idle' | 'sending'>('idle');
  const [error, setError] = useState<string | undefined>(undefined);
  // Relay acceptance and history-copy status are distinct from a read receipt.
  const [reachNotice, setReachNotice] = useState<string | undefined>(undefined);
  const [deliveryStatus, setDeliveryStatus] = useState<string | undefined>(undefined);
  // Per-conversation identity: which of the wallet's identities you send/receive as.
  const [identities, setIdentities] = useState<PickerIdentity[]>([]);
  const [selectedPubkey, setSelectedPubkey] = useState<string>('');
  useEffect(() => {
    setCooldownMs(selectedPubkey ? dmChatStatus(selectedPubkey).retryAfterMs : 0);
  }, [selectedPubkey]);
  useEffect(() => {
    if (!selectedPubkey || cooldownMs <= 0) return;
    const timer = setTimeout(() => setCooldownMs(dmChatStatus(selectedPubkey).retryAfterMs), 250);
    return () => clearTimeout(timer);
  }, [selectedPubkey, cooldownMs]);

  if (selection.current.pubkey !== selectedPubkey) {
    selection.current = { pubkey: selectedPubkey, generation: selection.current.generation + 1 };
  }

  const verifySender = async (key: string, hint: string, allowForeign: boolean) => {
    const currentSelection = selection.current;
    const scope = backendScope(api);
    const verified = await verifyDmSenderName(key, hint, { homeDomain: nip05HomeDomain(), allowForeign });
    if (selection.current !== currentSelection || !scope.current()) return;
    setSenderNames((prev) => prev[key]?.hint !== hint ? prev : ({ ...prev, [key]: {
      hint, ...(verified ? { verified } : { error: 'Name could not be verified for this key.' }),
    } }));
  };

  useEffect(() => {
    if (identity?.pubkeyHex !== selectedPubkey) return;
    const currentSelection = selection.current;
    const scope = backendScope(api);
    void (async () => {
      // Prefer an encrypted hint when old messages from the same author lack one.
      const senders = new Map<string, DirectMessage>();
      for (const dm of messages) {
        if (!senders.has(dm.fromPubkeyHex) || (!senders.get(dm.fromPubkeyHex)?.senderNip05 && dm.senderNip05)) senders.set(dm.fromPubkeyHex, dm);
      }
      for (const dm of senders.values()) {
        if (selection.current !== currentSelection || !scope.current()) return;
        const previous = nameTasks.current.get(dm.fromPubkeyHex);
        if (previous && previous.hint === dm.senderNip05 && Date.now() - previous.at < 60000) continue;
        const task = { ...(dm.senderNip05 ? { hint: dm.senderNip05 } : {}), at: Date.now() };
        nameTasks.current.set(dm.fromPubkeyHex, task);
        const hint = await dmSenderNameHint(dm).catch(() => undefined);
        if (selection.current !== currentSelection || !scope.current()) return;
        if (!hint || nameTasks.current.get(dm.fromPubkeyHex) !== task) continue;
        setSenderNames((prev) => prev[dm.fromPubkeyHex]?.hint === hint ? prev : ({ ...prev, [dm.fromPubkeyHex]: { hint } }));
        if (hint.split('@')[1] === nip05HomeDomain()) await verifySender(dm.fromPubkeyHex, hint, false);
      }
    })();
  }, [messages, selectedPubkey, identity]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [list, active] = await Promise.all([
        listNostrIdentitiesForPicker(wallet),
        getActiveNostrIdentityFromWallet(wallet),
      ]);
      if (cancelled) return;
      setIdentities(list);
      setSelectedPubkey((prev) => prev || active.identity?.pubkeyHex || list[0]?.pubkeyHex || '');
    })();
    return () => {
      cancelled = true;
    };
  }, [wallet.mnemonic, wallet.fingerprint]);

  useEffect(() => {
    if (!selectedPubkey) return;
    let sub: DmSubscription | undefined;
    const startedSelection = selection.current;
    let cancelled = false;
    setMessages([]);
    setReply(null);
    // Switching identities starts a fresh conversation; the first selection keeps a restored or typed draft.
    if (composerPubkey.current && composerPubkey.current !== selectedPubkey) { setRecipient(''); setText(''); }
    composerPubkey.current = selectedPubkey;
    setIdentity(null);
    setReady('loading');
    setStatus('idle');
    setError(undefined);
    setReachNotice(undefined);
    setDeliveryStatus(undefined);
    setSenderNames({});
    nameTasks.current.clear();
    void (async () => {
      // The relay belongs to the backend this read goes to. If the window moves
      // to another backend while it is in flight (another window's reset, which
      // also remounts this screen), the answer names a relay the wallet has left:
      // configuring it, or arming the DM watch with it, would keep talking to
      // that operator.
      const scope = backendScope(api);
      const caps = await api.getCapabilities();
      if (cancelled || !scope.current()) return;
      const relayUrl = caps.data?.messaging?.relay_url;
      if (!caps.data?.features?.nostr_relay || !relayUrl) {
        setReady('off');
        return;
      }
      // Local-only for now: the Smirk relay is the inbox; public interop relays
      // are added when we resolve a recipient's kind-10050 (future).
      initSmirkMessaging({ relayUrl, publicRelays: [] });
      // Resolve the SELECTED identity (message/receive AS it). Works on a warm
      // resume for the cached default; a non-cached identity asks for a re-unlock.
      const id = await resolveNostrIdentityForOrigin(wallet, '', selectedPubkey);
      if (!id) {
        if (!cancelled) {
          setError('Re-unlock the wallet to message as this identity');
          setReady('off');
        }
        return;
      }
      if (cancelled || !scope.current()) return;
      setIdentity(id);

      // Kick off background delivery (persists after this screen closes) and load
      // any encrypted wraps the background poller already collected while away.
      // The background arms it only for the backend it sees selected, and only
      // with a relay that backend advertises (dm-watch.ts); `backendUrl` says
      // which backend this relay came from.
      void chrome.runtime
        .sendMessage({ type: 'DM_WATCH_SET', npubHex: id.pubkeyHex, relayUrl, backendUrl: scope.url })
        .catch(() => {});
      void chrome.runtime
        .sendMessage({ type: 'DM_WRAPS_GET' })
        .then((res: { wraps?: GiftWrapEvent[] } | undefined) => {
          if (cancelled || !scope.current() || !res?.wraps?.length) return;
          const decrypted = res.wraps
            .map((w) => decryptWrap(id, w))
            .filter((m): m is DirectMessage => !!m);
          setMessages((prev) => {
            const seen = new Set(prev.map((m) => m.id));
            return [...prev, ...decrypted.filter((m) => !seen.has(m.id))].sort(
              (a, b) => b.createdAt - a.createdAt,
            );
          });
        })
        .catch(() => {});

      sub = subscribeDms(id, (dm) => {
        if (cancelled || !scope.current()) return;
        setMessages((prev) =>
          prev.some((m) => m.id === dm.id)
            ? prev
            : [dm, ...prev].sort((a, b) => b.createdAt - a.createdAt),
        );
      });
      setReady('on');
    })().catch((e) => {
      if (!cancelled) {
        setError(e instanceof Error ? e.message : 'Messaging failed to start');
        setReady('off');
      }
    });
    return () => {
      cancelled = true;
      if (selection.current === startedSelection) selection.current = { ...startedSelection, generation: startedSelection.generation + 1 };
      sub?.close();
    };
  }, [wallet.mnemonic, wallet.fingerprint, selectedPubkey]);

  const send = async () => {
    if (!identity || !recipient.trim() || !text.trim() || status === 'sending') return;
    const scope = backendScope(api);
    const currentSelection = selection.current;
    const assertCurrent = () => {
      assertOperationSession(wallet);
      if (!scope.current() || selection.current !== currentSelection) throw new Error('Messaging identity or backend changed');
    };
    setStatus('sending');
    setError(undefined);
    setReachNotice(undefined);
    setDeliveryStatus(undefined);
    try {
      assertOutgoingChatText(text.trim());
      const binding = JSON.stringify([wallet.fingerprint, selectedPubkey, scope.url, recipient.trim(), text.trim(), reply?.rumorId]);
      if (draftAttempt.current?.binding !== binding) draftAttempt.current = { binding, attempt: DmSendAttempt.create() };
      const attempt = draftAttempt.current.attempt;
      await authorizeOperation('sign', wallet, 'Encrypt, sign, and send this message');
      assertCurrent();
      const [caps, me] = await Promise.all([api.getCapabilities(), api.getMe()]);
      assertCurrent();
      const ownName = me.data?.nostrPubkey === identity.pubkeyHex && me.data.username
        ? `${me.data.username}@${nip05HomeDomain()}` : undefined;
      // A name used for a reply is re-resolved and must still name the same key.
      const peerKey = reply ? dmPeerKey(reply, identity.pubkeyHex) : undefined;
      const target = peerKey ? senderNames[peerKey]?.verified ?? recipient.trim() : recipient.trim();
      const sent = await sendDm(identity, target, text.trim(), caps.data?.messaging?.inbound_pow_bits ?? 0,
        assertCurrent, { attempt, ...(reply?.rumorId ? { replyToId: reply.rumorId } : {}),
          ...(peerKey ? { expectedRecipientPubkeyHex: peerKey } : {}),
          ...(ownName ? { senderNip05: ownName } : {}) });
      assertCurrent();
      draftAttempt.current = null;
      dmDraft.set(current => afterDmAccepted(current, { recipient, text }));
      setReply(active => active === reply ? null : active);
      if (!sent.inboxFound) {
        setReachNotice('Accepted by this server’s relay. The recipient’s inbox could not be found. For another server, use their name@domain address.');
      } else if (sent.senderCopyStored === false) {
        setDeliveryStatus('Accepted by the recipient’s relay. The sent-history copy could not be stored. Do not resend.');
      } else {
        setDeliveryStatus('Accepted by the recipient’s relay. This is not a read receipt.');
      }
    } catch (e) {
      if (scope.current() && selection.current === currentSelection) {
        setError(e instanceof Error ? e.message : 'Send failed');
        setCooldownMs(dmChatStatus(identity.pubkeyHex).retryAfterMs);
      }
    } finally {
      if (scope.current() && selection.current === currentSelection) setStatus('idle');
    }
  };

  const startReply = (message: DirectMessage) => {
    const key = identity ? dmPeerKey(message, identity.pubkeyHex) : undefined;
    if (!key || !message.rumorId) return;
    setReply(message);
    setRecipient(encodeNpub(Uint8Array.from(key.match(/../g)!, (x) => parseInt(x, 16))));
    setError(undefined);
    setReachNotice(undefined);
    setDeliveryStatus(undefined);
    document.querySelector<HTMLTextAreaElement>('[data-testid="dm-text-input"]')?.focus();
  };

  return (
    <div data-testid="messages-screen">
      <button
        onClick={onBack}
        style={{
          background: 'transparent',
          border: 'none',
          color: 'inherit',
          cursor: 'pointer',
          fontSize: 12,
          padding: '4px 0',
          opacity: 0.7,
        }}
      >
        ‹ Back
      </button>
      <h2 style={{ fontSize: 16, marginTop: 4 }}>Messages</h2>

      {ready === 'off' ? (
        <p data-testid="messages-relay-off" style={{ fontSize: 12, opacity: 0.7, lineHeight: 1.4 }}>
          {error ?? 'This backend does not run a Nostr relay, so encrypted messaging is unavailable.'}
        </p>
      ) : (
        <>
          <p style={{ fontSize: 11, opacity: 0.6, lineHeight: 1.4, marginTop: 4 }}>
            End-to-end encrypted. Use name@domain to reach someone on another server.
          </p>

          {identities.length > 0 && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                marginTop: 10,
                fontSize: 11,
                color: 'var(--smirk-fg-muted)',
              }}
            >
              <span>Messaging as</span>
              <IdentityPicker
                identities={identities}
                selectedPubkey={selectedPubkey}
                onSelect={setSelectedPubkey}
                label="Messaging as"
                compact
                testid="messages-identity-picker"
              />
              {/* The picker itself opens the identity list, so copying needs its
                  own affordance: this is the npub you hand someone so they can
                  message you back, and it was previously unobtainable here. */}
              {(() => {
                const sel =
                  identities.find((i) => i.pubkeyHex === selectedPubkey) ?? identities[0];
                return sel ? (
                  <CopyableNpub
                    value={sel.npub}
                    display="copy npub"
                    testid="messages-copy-npub"
                    style={{ fontSize: 11 }}
                  />
                ) : null;
              })()}
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 12 }}>
            <input
              data-testid="dm-recipient-input"
              aria-label="Recipient"
              placeholder="npub1… or name@domain"
              value={recipient}
              readOnly={!!reply}
              onInput={(e) => setRecipient((e.target as HTMLInputElement).value)}
              style={settingsInputStyle}
            />
            {reply && (
              <div data-testid="dm-reply-preview" style={{ borderLeft: '2px solid var(--smirk-accent)', paddingLeft: 8, fontSize: 12 }}>
                <div>Replying to {senderNames[reply.fromPubkeyHex]?.verified ?? reply.fromNpub}</div>
                <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 72, overflow: 'auto' }}>{reply.text}</div>
                <button type="button" data-testid="dm-reply-cancel" onClick={() => setReply(null)}>Cancel reply</button>
              </div>
            )}
            <DmComposer text={text} onText={setText} onSend={() => void send()}
              disabled={ready !== 'on' || !recipient.trim()} sending={status === 'sending'} cooldownMs={cooldownMs} />
          </div>

          {error && (
            <div data-testid="messages-error" style={{ color: '#ef4444', fontSize: 12, marginTop: 8 }}>
              {error}
            </div>
          )}
          {deliveryStatus && !error && <div data-testid="messages-delivery-status" role="status" style={{ fontSize: 12, marginTop: 8 }}>{deliveryStatus}</div>}
          {reachNotice && !error && (
            <div
              data-testid="messages-reach-notice"
              style={{ fontSize: 12, marginTop: 8, opacity: 0.8, lineHeight: 1.4 }}
            >
              {reachNotice}
            </div>
          )}

          <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {messages.length === 0 ? (
              <p style={{ fontSize: 12, opacity: 0.5 }}>No messages yet.</p>
            ) : (
              messages.map((m) => {
                const name = senderNames[m.fromPubkeyHex];
                const display = formatNostrAuthority({ npub: m.fromNpub, nip05: name?.verified,
                  verified: !!name?.verified, homeDomain: nip05HomeDomain() });
                const parent = identity ? dmReplyParent(m, messages, identity.pubkeyHex) : undefined;
                const peer = identity ? dmPeerKey(m, identity.pubkeyHex) : undefined;
                return <div
                  key={m.id}
                  data-testid="message-item"
                  id={`dm-${m.rumorId ?? m.id}`}
                  data-message-id={m.rumorId ?? ''}
                  data-reply-to={m.replyToId ?? ''}
                  style={{
                    padding: '8px 10px',
                    background: 'rgba(255,255,255,0.04)',
                    border: '1px solid rgba(255,255,255,0.10)',
                    borderRadius: 6,
                  }}
                >
                  <div
                    data-testid="message-from"
                    style={{
                      fontFamily: 'monospace',
                      fontSize: 10,
                      opacity: 0.6,
                      wordBreak: 'break-all',
                    }}
                  >
                    <span title={display.title}>{m.fromPubkeyHex === identity?.pubkeyHex ? 'You' : display.label}</span>
                  </div>
                  {display.verified && <span aria-label="Verified name">✓</span>}
                  {m.fromPubkeyHex === identity?.pubkeyHex && peer && <div data-testid="message-recipient" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>
                    To {senderNames[peer]?.verified ?? encodeNpub(Uint8Array.from(peer.match(/../g)!, (x) => parseInt(x, 16)))}
                  </div>}
                  <span>
                    <CopyableNpub value={m.fromNpub} display="copy npub" testid="message-copy-npub" style={{ fontSize: 10 }} />
                  </span>
                  {name?.hint && !name.verified && name.hint.split('@')[1] !== nip05HomeDomain() && (
                    <button type="button" data-testid="message-verify-handle" onClick={() => void verifySender(m.fromPubkeyHex, name.hint!, true)}>
                      Verify name with {name.hint.split('@')[1]}
                    </button>
                  )}
                  {name?.error && <div role="status" style={{ fontSize: 11 }}>{name.error}</div>}
                  {m.replyToId && (
                    <div data-testid="message-parent" style={{ borderLeft: '2px solid var(--smirk-accent)', paddingLeft: 8, fontSize: 11 }}>
                      {parent ? <a href={`#dm-${parent.rumorId}`}>{parent.text.slice(0, 240)}</a> : 'Reply to a message not loaded in this inbox'}
                    </div>
                  )}
                  <div data-testid="message-text" style={{ fontSize: 13, marginTop: 2, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {m.text}
                  </div>
                  <button type="button" data-testid="message-reply-btn" disabled={!m.rumorId || status === 'sending'} onClick={() => startReply(m)}>Reply</button>
                </div>;
              })
            )}
          </div>
        </>
      )}
    </div>
  );
}
