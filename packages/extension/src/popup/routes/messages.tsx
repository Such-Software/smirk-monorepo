import { useEffect, useRef, useState } from 'preact/hooks';
import { uiDrafts } from '../singletons';
import {
  api,
  initSmirkMessaging,
  messagingInitFromCapabilities,
  publicDmRelays,
  publishDmInbox,
  DmDeliveryError,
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
import { IdentityAvatar, IdentityPicker, CopyableNpub, type PickerIdentity } from '@smirk/ui';
import { settingsInputStyle } from '../ui-shared';
import { authorizeOperation, assertOperationSession } from '../operation-auth';
import {
  getActiveNostrIdentityFromWallet,
  resolveNostrIdentityForOrigin,
  listNostrIdentitiesForPicker,
} from '../nostr-vault';
import { backendScope } from '../backend-generation';
import { DmComposer } from '../dm-composer';
import { DmDraftSession, useDmDraft } from '../dm-draft-session';

const DM_EMPTY: Readonly<{ recipient: string; text: string }> = Object.freeze({ recipient: '', text: '' });
import { nip05HomeDomain } from '../nip05';
import {
  describeDelivery, describeInboxPublication, publicRelayAlwaysNote, publicRelayQuestion, readDmPublicRelayPref, relayHosts,
  writeDmPublicRelayPref, type DmPublicRelayPref,
} from '../dm-public-relays';

/**
 * Settings → Messages (Identity/messaging plane). Basic NIP-17 encrypted DMs over
 * the backend's relay: subscribe to our inbox while open, and compose to an npub.
 * Reads the relay URL from /capabilities and self-disables when the instance runs
 * no relay. The subscription lives for the screen's lifetime (a basic surface;
 * background delivery + notifications are future work).
 *
 * Someone outside this server is reached through public relays, and only with
 * the user's say-so: asked per send, or remembered per wallet (the checkbox
 * under the composer). Nothing here contacts a public relay otherwise.
 */

export function MessagesRoute({ wallet }: { wallet: UnlockedWallet }) {
  const [ready, setReady] = useState<'loading' | 'off' | 'on'>('loading');
  const [identity, setIdentity] = useState<NostrIdentity | null>(null);
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [reply, setReply] = useState<DirectMessage | null>(null);
  const [senderNames, setSenderNames] = useState<Record<string, { hint?: string; verified?: string; error?: string }>>({});
  const nameTasks = useRef(new Map<string, { hint?: string; at: number }>());
  const selection = useRef({ pubkey: '', generation: 0 });
  // The composer survives the popup closing on blur (ui-drafts.ts). Cleared on lock and wallet switch.
  // The sender keeps the same pending operation while switching Inbox sections.
  const [selectedPubkey, setSelectedPubkey] = useState<string>('');
  const origin = backendScope(api);
  const dmDraft = useDmDraft(selectedPubkey ? DmDraftSession.for(wallet, uiDrafts,
    JSON.stringify([wallet.fingerprint, origin.url, selectedPubkey]), () => {
      try { assertOperationSession(wallet); return origin.current(); } catch { return false; }
    }) : null);
  const draftValue = dmDraft?.value ?? DM_EMPTY;
  const recipient = draftValue.recipient, text = draftValue.text;
  const setRecipient = (value: string) => dmDraft?.set(prev => ({ ...prev, recipient: value }));
  const setText = (value: string) => dmDraft?.set(prev => ({ ...prev, text: value }));
  const draftAttempt = useRef<{ binding: string; attempt: DmSendAttempt } | null>(null);
  const [cooldownMs, setCooldownMs] = useState(0);
  const status = dmDraft?.sending ? 'sending' : 'idle';
  const [error, setError] = useState<string | undefined>(undefined);
  // Relay acceptance and history-copy status are distinct from a read receipt.
  const [reachNotice, setReachNotice] = useState<string | undefined>(undefined);
  const [deliveryStatus, setDeliveryStatus] = useState<string | undefined>(undefined);
  // What the relays said about a failed send: a second line, never the message.
  const [errorDetail, setErrorDetail] = useState<string | undefined>(undefined);
  // Public relays: the operator's (or built-in) candidates, the remembered
  // choice, and the open question for a send that needs them.
  const [publicCandidates, setPublicCandidates] = useState<string[]>([]);
  const [publicPref, setPublicPref] = useState<DmPublicRelayPref>({ enabled: false, advertised: [] });
  const [consent, setConsent] = useState<{ relays: string[]; detail?: string } | null>(null);
  const [publicBusy, setPublicBusy] = useState(false);
  const [publicNote, setPublicNote] = useState<string | undefined>(undefined);
  // Per-conversation identity: which of the wallet's identities you send/receive as.
  const [identities, setIdentities] = useState<PickerIdentity[]>([]);

  useEffect(() => {
    setCooldownMs(selectedPubkey ? dmChatStatus(selectedPubkey).retryAfterMs : 0);
  }, [selectedPubkey]);
  useEffect(() => {
    if (!selectedPubkey || cooldownMs <= 0) return;
    const timer = setTimeout(() => setCooldownMs(dmChatStatus(selectedPubkey).retryAfterMs), 250);
    return () => clearTimeout(timer);
  }, [selectedPubkey, cooldownMs]);

  useEffect(() => {
    let alive = true;
    setPublicPref({ enabled: false, advertised: [] });
    void readDmPublicRelayPref(wallet.fingerprint).then((pref) => { if (alive) setPublicPref(pref); });
    return () => { alive = false; };
  }, [wallet.fingerprint]);

  const addMessage = (dm: DirectMessage) => setMessages((prev) =>
    prev.some((m) => m.id === dm.id) ? prev : [dm, ...prev].sort((a, b) => b.createdAt - a.createdAt));

  // Replies from outside this server arrive on the public relays. Read them
  // only under the remembered opt-in, and only while this screen is open.
  useEffect(() => {
    if (ready !== 'on' || !identity || !publicPref.enabled || identity.pubkeyHex !== selectedPubkey) return;
    const scope = backendScope(api);
    const sub = subscribeDms(identity, (dm) => { if (scope.current()) addMessage(dm); }, { includePublicRelays: true });
    return () => sub.close();
  }, [ready, identity, publicPref.enabled, selectedPubkey]);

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
      const initial = active.identity?.pubkeyHex || list[0]?.pubkeyHex;
      if (!initial) {
        setError('Unlock your Nostr identity to open messages.');
        setReady('off');
        return;
      }
      setIdentities(list);
      setSelectedPubkey((prev) => prev || initial);
    })().catch(() => {
      if (cancelled) return;
      setError('Could not load your Nostr identity. Reopen Chat to retry.');
      setReady('off');
    });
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
    setIdentity(null);
    setReady('loading');
    setError(undefined);
    setReachNotice(undefined);
    setDeliveryStatus(undefined);
    setErrorDetail(undefined);
    setConsent(null);
    setPublicNote(undefined);
    setPublicCandidates([]);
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
      if (!caps.data) {
        setError('Could not check this server’s messaging support. Reopen Chat to retry.');
        setReady('off');
        return;
      }
      const relayUrl = caps.data.messaging?.relay_url;
      if (!caps.data?.features?.nostr_relay || !relayUrl) {
        setReady('off');
        return;
      }
      // The Smirk relay is the inbox. The operator's public relays (or the
      // built-in list, on a backend that names none) are candidates only:
      // nothing contacts them until the user says so.
      initSmirkMessaging(messagingInitFromCapabilities(caps.data.messaging));
      setPublicCandidates(publicDmRelays());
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
        addMessage(dm);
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

  /**
   * Publish this identity's inbox relay list (kind 10050) including the public
   * relays, so someone outside this server can reply. Signs an event, so it
   * runs only from a user action. Returns the updated choice, or null when the
   * list could not be published (the caller says so; the choice still stands).
   */
  const advertiseInbox = async (pref: DmPublicRelayPref, id: NostrIdentity): Promise<DmPublicRelayPref | null> => {
    if (pref.advertised.includes(id.pubkeyHex)) return pref;
    try {
      await authorizeOperation('sign', wallet, 'Publish your message inbox relay list');
      assertOperationSession(wallet);
      const publication = await publishDmInbox(id, { includePublicRelays: true });
      // Say which relays took it: one that did not answer cannot hand the list to a sender.
      setPublicNote(describeInboxPublication(publication));
      return await writeDmPublicRelayPref(wallet.fingerprint, { enabled: true, advertised: [...pref.advertised, id.pubkeyHex] });
    } catch {
      return null;
    }
  };
  const INBOX_NOT_PUBLISHED = 'Your inbox relay list could not be published, so a reply from outside this server may not reach you. Turn the setting off and on to retry.';

  /** The remembered choice, changed from the checkbox. Never a silent default. */
  const setPublicRelaysAlways = async (enabled: boolean) => {
    if (publicBusy || !identity) return;
    const scope = backendScope(api);
    const currentSelection = selection.current;
    setPublicBusy(true);
    setPublicNote(undefined);
    try {
      if (enabled) {
        const saved = await writeDmPublicRelayPref(wallet.fingerprint, { enabled: true, advertised: [] });
        if (!scope.current() || selection.current !== currentSelection) return;
        setPublicPref(saved);
        const advertised = await advertiseInbox(saved, identity);
        if (!scope.current() || selection.current !== currentSelection) return;
        if (advertised) setPublicPref(advertised); else setPublicNote(INBOX_NOT_PUBLISHED);
      } else {
        const previous = publicPref;
        const saved = await writeDmPublicRelayPref(wallet.fingerprint, { enabled: false, advertised: [] });
        if (!scope.current() || selection.current !== currentSelection) return;
        setPublicPref(saved);
        if (previous.advertised.includes(identity.pubkeyHex)) {
          // Senders must stop delivering to relays we no longer read.
          try {
            await authorizeOperation('sign', wallet, 'Remove public relays from your message inbox relay list');
            assertOperationSession(wallet);
            const publication = await publishDmInbox(identity, { withdrawPublicRelays: true });
            if (scope.current() && selection.current === currentSelection) setPublicNote(describeInboxPublication(publication));
          } catch {
            if (scope.current() && selection.current === currentSelection) {
              setPublicNote('Public relays are off, but your published inbox relay list still names them. Messages sent there will not be seen.');
            }
          }
        }
      }
    } catch {
      if (scope.current() && selection.current === currentSelection) setPublicNote('Could not save this setting.');
    } finally {
      setPublicBusy(false);
    }
  };

  /** `consentChoice` is the answer to the public-relay question for THIS send. */
  const send = async (consentChoice?: 'once' | 'always') => {
    if (!identity || !recipient.trim() || !text.trim() || status === 'sending') return;
    const scope = backendScope(api);
    const currentSelection = selection.current;
    const assertCurrent = () => {
      assertOperationSession(wallet);
      if (!scope.current() || selection.current !== currentSelection) throw new Error('Messaging identity or backend changed');
    };
    const deliveryAttempt = dmDraft?.begin(draftValue);
    if (!deliveryAttempt) return;
    setError(undefined);
    setErrorDetail(undefined);
    setReachNotice(undefined);
    setDeliveryStatus(undefined);
    setConsent(null);
    setPublicNote(undefined);
    try {
      assertOutgoingChatText(text.trim());
      const binding = JSON.stringify([wallet.fingerprint, selectedPubkey, scope.url, recipient.trim(), text.trim(), reply?.rumorId]);
      if (draftAttempt.current?.binding !== binding) draftAttempt.current = { binding, attempt: DmSendAttempt.create() };
      const attempt = draftAttempt.current.attempt;
      await authorizeOperation('sign', wallet, 'Encrypt, sign, and send this message');
      assertCurrent();
      let pref = publicPref;
      if (consentChoice === 'always' && !pref.enabled) {
        pref = await writeDmPublicRelayPref(wallet.fingerprint, { enabled: true, advertised: [] });
        assertCurrent();
        setPublicPref(pref);
      }
      // Public relays are used only on the remembered choice or this answer.
      const allowPublicRelays = pref.enabled || consentChoice !== undefined;
      const [caps, me] = await Promise.all([api.getCapabilities(), api.getMe()]);
      assertCurrent();
      const ownName = me.data?.nostrPubkey === identity.pubkeyHex && me.data.username
        ? `${me.data.username}@${nip05HomeDomain()}` : undefined;
      // A name used for a reply is re-resolved and must still name the same key.
      const peerKey = reply ? dmPeerKey(reply, identity.pubkeyHex) : undefined;
      const target = peerKey ? senderNames[peerKey]?.verified ?? recipient.trim() : recipient.trim();
      const sent = await sendDm(identity, target, text.trim(), caps.data?.messaging?.inbound_pow_bits ?? 0,
        assertCurrent, { attempt, onAccepted: deliveryAttempt.accepted, ...(reply?.rumorId ? { replyToId: reply.rumorId } : {}),
          ...(peerKey ? { expectedRecipientPubkeyHex: peerKey } : {}),
          ...(ownName ? { senderNip05: ownName } : {}),
          ...(allowPublicRelays ? { allowPublicRelays: true } : {}) });
      // Other providers may only report acceptance when their promise resolves.
      deliveryAttempt.accepted();
      assertCurrent();
      draftAttempt.current = null;
      setReply(active => active === reply ? null : active);
      const delivery = describeDelivery(sent, { publicRelays: publicDmRelays(), repliesArrive: pref.enabled });
      if (delivery.kind === 'notice') setReachNotice(delivery.text); else setDeliveryStatus(delivery.text);
      // The message is out. Make sure a reply can find its way back.
      if (pref.enabled && !pref.advertised.includes(identity.pubkeyHex)) {
        const advertised = await advertiseInbox(pref, identity);
        if (scope.current() && selection.current === currentSelection) {
          if (advertised) setPublicPref(advertised); else setPublicNote(INBOX_NOT_PUBLISHED);
        }
      }
    } catch (e) {
      if (scope.current() && selection.current === currentSelection) {
        if (e instanceof DmDeliveryError && e.code === 'public-relays-consent') {
          // Not an error yet: nothing was delivered, and the user decides whether
          // the remaining route is acceptable. The draft stays in the composer.
          setConsent({ relays: e.publicRelays, ...(e.detail ? { detail: e.detail } : {}) });
        } else {
          setError(e instanceof Error ? e.message : 'Send failed');
          setErrorDetail(e instanceof DmDeliveryError ? e.detail : undefined);
        }
        setCooldownMs(dmChatStatus(identity.pubkeyHex).retryAfterMs);
      }
    } finally {
      deliveryAttempt.finish();
    }
  };

  const startReply = (message: DirectMessage) => {
    const key = identity ? dmPeerKey(message, identity.pubkeyHex) : undefined;
    if (!key || !message.rumorId) return;
    setReply(message);
    setRecipient(encodeNpub(Uint8Array.from(key.match(/../g)!, (x) => parseInt(x, 16))));
    setError(undefined);
    setErrorDetail(undefined);
    setConsent(null);
    setReachNotice(undefined);
    setDeliveryStatus(undefined);
    document.querySelector<HTMLTextAreaElement>('[data-testid="dm-text-input"]')?.focus();
  };

  return (
    <div class="dm-screen" data-testid="messages-screen">
      <div class="inbox-heading">
        <h2>Nostr messages</h2>
        {ready === 'on' && <span class="dm-private">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>
          </svg>
          End-to-end encrypted
        </span>}
      </div>
      {ready === 'off' ? (
        <p data-testid="messages-relay-off" style={{ fontSize: 16, lineHeight: 1.4 }}>
          {error ?? 'This backend does not run a Nostr relay, so encrypted messaging is unavailable.'}
        </p>
      ) : (
        <div class="dm-columns">
          <section class="dm-compose" aria-label="Write a message">
            {identities.length > 0 && (
              <div class="dm-identity">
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
                      display="Copy npub"
                      testid="messages-copy-npub"
                      style={{ fontSize: 14 }}
                    />
                  ) : null;
                })()}
              </div>
            )}
            <div class="dm-fields">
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
                <div data-testid="dm-reply-preview" style={{ borderLeft: '2px solid var(--smirk-accent)', paddingLeft: 8, fontSize: 14 }}>
                  <div>Replying to {senderNames[reply.fromPubkeyHex]?.verified ?? reply.fromNpub}</div>
                  <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 72, overflow: 'auto' }}>{reply.text}</div>
                  <button type="button" data-testid="dm-reply-cancel" onClick={() => setReply(null)}>Cancel reply</button>
                </div>
              )}
              <DmComposer text={text} onText={setText} onSend={() => void send()}
                disabled={ready !== 'on' || !recipient.trim()} sending={status === 'sending'} cooldownMs={cooldownMs} />
            </div>

            {consent && !error && (
              <div data-testid="messages-public-consent" role="group" aria-label="Deliver through public relays"
                style={{ fontSize: 14, marginTop: 8, lineHeight: 1.4, padding: '8px 10px', borderRadius: 6,
                  border: '1px solid var(--smirk-accent, #6366f1)' }}>
                <div style={{ fontWeight: 600 }}>Not delivered yet.</div>
                <div style={{ marginTop: 4 }}>{publicRelayQuestion(consent.relays)}</div>
                <div style={{ marginTop: 4, opacity: 0.75 }}>{publicRelayAlwaysNote(consent.relays)}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                  <button type="button" data-testid="messages-public-once" disabled={status === 'sending'}
                    onClick={() => void send('once')}>Send this message</button>
                  <button type="button" data-testid="messages-public-always" disabled={status === 'sending'}
                    onClick={() => void send('always')}>Always use public relays</button>
                  <button type="button" data-testid="messages-public-cancel" disabled={status === 'sending'}
                    onClick={() => setConsent(null)}>Don’t send</button>
                </div>
                {consent.detail && <div data-testid="messages-public-consent-detail" style={{ marginTop: 6, fontSize: 14, opacity: 0.6, overflowWrap: 'anywhere' }}>{consent.detail}</div>}
              </div>
            )}
            {error && (
              <div data-testid="messages-error" style={{ color: '#ef4444', fontSize: 14, marginTop: 8 }}>
                {error}
                {errorDetail && <div data-testid="messages-error-detail" style={{ fontSize: 14, opacity: 0.8, marginTop: 2, overflowWrap: 'anywhere' }}>{errorDetail}</div>}
              </div>
            )}
            {deliveryStatus && !error && <div data-testid="messages-delivery-status" role="status" style={{ fontSize: 14, marginTop: 8 }}>{deliveryStatus}</div>}
            {reachNotice && !error && (
              <div
                data-testid="messages-reach-notice"
                style={{ fontSize: 14, marginTop: 8, opacity: 0.8, lineHeight: 1.4 }}
              >
                {reachNotice}
              </div>
            )}

            {ready === 'on' && publicCandidates.length > 0 && (
              <details class="dm-relays">
                <summary>Public relays · {publicPref.enabled ? 'On' : 'Off'}</summary>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input type="checkbox" data-testid="messages-public-relays-toggle" checked={publicPref.enabled}
                    disabled={publicBusy || status === 'sending' || !identity}
                    onChange={(event) => void setPublicRelaysAlways(event.currentTarget.checked)} />
                  Use public relays for people outside this server
                </label>
                <div style={{ color: 'var(--smirk-fg-muted)', marginTop: 6 }}>
                  {publicPref.enabled
                    ? `Smirk may send through ${relayHosts(publicCandidates)}, read replies here while Chat is open and publish your inbox relay list there.`
                    : `Smirk uses this server’s relay and any relays the recipient names. It asks before using ${relayHosts(publicCandidates)} as a fallback.`}
                </div>
              </details>
            )}
            {publicNote && <div data-testid="messages-public-note" role="status">{publicNote}</div>}
          </section>

          <section class="dm-history" aria-label="Recent messages">
            <h3>Recent</h3>
            {messages.length === 0 ? (
              <p class="dm-empty" role="status">{ready === 'loading' ? 'Opening messages…' : 'No messages here yet.'}</p>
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
                  class="dm-card"
                  data-outgoing={m.fromPubkeyHex === identity?.pubkeyHex}
                >
                  <div class="dm-author">
                    <IdentityAvatar pubkeyHex={m.fromPubkeyHex} size={24} />
                    <strong data-testid="message-from" title={display.title}>
                      {m.fromPubkeyHex === identity?.pubkeyHex ? 'You' : display.label}
                    </strong>
                    {display.verified && <span aria-label="Verified name">✓</span>}
                    <time>{new Date(m.createdAt * 1000).toLocaleString(undefined,
                      { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
                  </div>
                  {m.fromPubkeyHex === identity?.pubkeyHex && peer && <div data-testid="message-recipient" style={{ fontSize: 14, overflowWrap: 'anywhere' }}>
                    To {senderNames[peer]?.verified ?? encodeNpub(Uint8Array.from(peer.match(/../g)!, (x) => parseInt(x, 16)))}
                  </div>}
                  {name?.hint && !name.verified && name.hint.split('@')[1] !== nip05HomeDomain() && (
                    <button type="button" data-testid="message-verify-handle" onClick={() => void verifySender(m.fromPubkeyHex, name.hint!, true)}>
                      Verify name with {name.hint.split('@')[1]}
                    </button>
                  )}
                  {name?.error && <div role="status" style={{ fontSize: 14 }}>{name.error}</div>}
                  {m.replyToId && (
                    <div data-testid="message-parent" style={{ borderLeft: '2px solid var(--smirk-accent)', paddingLeft: 8, fontSize: 14 }}>
                      {parent ? <a href={`#dm-${parent.rumorId}`}>{parent.text.slice(0, 240)}</a> : 'Reply to a message not loaded in this inbox'}
                    </div>
                  )}
                  <div data-testid="message-text" style={{ fontSize: 16, marginTop: 6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {m.text}
                  </div>
                  <div class="dm-actions">
                    <CopyableNpub value={m.fromNpub} display="Copy npub" testid="message-copy-npub" />
                    <button type="button" class="inbox-secondary" data-testid="message-reply-btn"
                      disabled={!m.rumorId || status === 'sending'} onClick={() => startReply(m)}>Reply</button>
                  </div>
                </div>;
              })
            )}
          </section>
        </div>
      )}
    </div>
  );
}
