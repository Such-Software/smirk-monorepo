import { storage, uiDrafts } from '../singletons';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { useDraft } from '../ui-drafts-hook';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  api,
  BASICSWAP_DEFAULT_RELAYS,
  postingRequirement,
  feedSourcesFromCapability,
  NostrClient,
  NostrNotes,
  type BackendCapabilities,
  type DisplayNote,
  type NostrIdentity,
  type PostingRequirement,
  type UnlockedWallet,
} from '@smirk/core';
import { backendScope } from '../backend-generation';
import {
  feedScopeKey,
  fetchReadFeed,
  homeFeed,
  parseFeeds,
  persistFeedChoice,
  readFeed,
  readRelaySnapshot,
  sourceId,
  type FeedChoice,
  type FeedPreferences,
  type ReadFeed,
} from '../feed-sources';
import { PayByKey } from '../social-pay';
import { PublicRoom } from './public-room';
import { publishReviewedNote } from '../feed-publish';
import { IdentityPicker, type PickerIdentity } from '@smirk/ui';
import { authorProfile, feedThreads } from '../feed-conversations';
import { feedTimeAgo } from '../format';
import { PremiumPurchase } from './premium-purchase';
import { authorizeOperation, assertOperationSession } from '../operation-auth';
import {
  getActiveNostrIdentityFromWallet,
  resolveNostrIdentityForOrigin,
  listNostrIdentitiesForPicker,
} from '../nostr-vault';

/** The signed author key remains available when a display name is present. */
export function FeedNote({ note, nowMs, name }: { note: DisplayNote; nowMs: number; name?: string | undefined }) {
  const who = `${note.npub.slice(0, 12)}…${note.npub.slice(-4)}`;
  return (
    <div
      data-testid="feed-note"
      style={{
        border: '1px solid var(--smirk-border)',
        borderRadius: 8,
        padding: 10,
        background: 'var(--smirk-bg-sunken)',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', fontSize: '0.8125rem', color: 'var(--smirk-fg-muted)' }}>
        <details style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <summary style={{ cursor: 'pointer', paddingBlock: 4 }}><bdi>{name || who}</bdi></summary>
          <code style={{ overflowWrap: 'anywhere' }}>{note.npub}</code>
        </details>
        <span style={{ flexShrink: 0 }}>{feedTimeAgo(note.createdAt, nowMs)}</span>
        <PayByKey pubkeyHex={note.pubkeyHex} />
      </div>
      <div
        style={{ fontSize: '1rem', lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
      >
        {note.content}
      </div>
    </div>
  );
}

function FeedConversations({ notes, relay, nowMs }: { notes: DisplayNote[]; relay?: string | undefined; nowMs: number }) {
  const authors = [...new Set(notes.map(n => n.pubkeyHex))].sort().slice(0, 50).join(',');
  const [names, setNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    setNames(new Map());
    if (!relay || !authors) return;
    const controller = new AbortController();
    const keys = new Set(authors.split(','));
    const profiles = new Map<string, { time: number; id: string; name: string }>();
    void readRelaySnapshot(relay, { kinds: [0], authors: [...keys], limit: keys.size }, controller.signal, event => {
      const name = authorProfile(event, keys);
      const prev = profiles.get(event.pubkey);
      if (name !== null && (!prev || event.created_at > prev.time || (event.created_at === prev.time && event.id < prev.id)))
        profiles.set(event.pubkey, { time: event.created_at, id: event.id, name });
    }).then(() => {
      if (!controller.signal.aborted) setNames(new Map([...profiles].map(([key, p]) => [key, p.name])));
    }).catch(() => { /* Notes remain readable without profile metadata. */ });
    return () => controller.abort();
  }, [authors, relay]);
  const card = (n: DisplayNote) => <FeedNote key={n.id} note={n} nowMs={nowMs} name={names.get(n.pubkeyHex)} />;
  return <div style={{ display: 'grid', gap: 12 }}>
    {feedThreads(notes).map(thread => {
      const rest = thread.root ? thread.replies : thread.replies.slice(1);
      return <article key={thread.id}>
      {thread.root ? card(thread.root) : <><small>Reply · original post outside this feed</small>{card(thread.replies[0]!)}</>}
      {rest.length > 0 && <details style={{ paddingInlineStart: 12, borderInlineStart: '2px solid var(--smirk-border)' }}>
          <summary style={{ cursor: 'pointer', paddingBlock: 10 }}>{rest.length} {thread.root ? '' : 'more '}{rest.length === 1 ? 'reply' : 'replies'}</summary>
          <div style={{ display: 'grid', gap: 8 }}>{rest.map(card)}</div>
        </details>}
    </article>;
    })}
  </div>;
}

type FeedProps = { wallet: UnlockedWallet; caps: BackendCapabilities | null };

export function FeedRoute(props: FeedProps) {
  const key = feedScopeKey(props.wallet.fingerprint, api.getBaseUrl(), api.getWalletApiStyle());
  return <FeedHome key={key} {...props} preferenceKey={key} />;
}

function FeedHome({ wallet, caps, preferenceKey }: FeedProps & { preferenceKey: string }) {
  const [prefs, setPrefs] = useState<FeedPreferences | null>(null),
    [error, setError] = useState('');
  const [relayChoice, setRelayChoice] = useState(''),
    [customRelay, setCustomRelay] = useState(''),
    [filter, setFilter] = useState(''),
    [editing, setEditing] = useState(false),
    [room, setRoom] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    let revision = 0;
    const load = async () => {
      const request = ++revision;
      try {
        const data = parseFeeds(await storage.get(preferenceKey));
        if (alive.current && request === revision) {
          setPrefs(data);
          setError('');
        }
      } catch {
        if (alive.current && request === revision) setError('Saved feeds could not be loaded.');
      }
    };
    const off = storage.subscribe((key) => {
      if (key === preferenceKey) void load();
    });
    void load();
    return () => {
      alive.current = false;
      off();
    };
  }, [preferenceKey]);
  async function change(action: FeedChoice) {
    const updated = await persistFeedChoice(storage, preferenceKey, action);
    if (alive.current) {
      setPrefs(updated);
      setError('');
    }
  }
  function report(operation: () => Promise<void>) {
    void Promise.resolve()
      .then(operation)
      .catch((e) => {
        if (alive.current)
          setError(e instanceof Error ? e.message : 'Feed preferences could not be saved.');
      });
  }
  const relay = relayChoice === 'custom' ? customRelay : relayChoice;
  const source = prefs?.sources.find((entry) => sourceId(entry) === prefs.selected);
  if (room) return <PublicRoom wallet={wallet} caps={caps} onBack={() => setRoom(false)} />;
  return (
    <section class="smirk-feed" style={{ display: 'grid', gap: 12, padding: 12, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0 }}>Feed</h2>
        <button type="button" onClick={() => setRoom(true)}>
          Public room
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {prefs && (
        <>
          {prefs.sources.length > 0 && (
            <label>
              Read feed{' '}
              <select
                style={{ maxWidth: '100%' }}
                value={prefs.selected}
                onChange={(e) => {
                  const id = e.currentTarget.value;
                  report(() => change({ select: id }));
                }}
              >
                <option value={homeFeed}>Community</option>
                {prefs.sources.map((entry) => (
                  <option key={sourceId(entry)} value={sourceId(entry)}>
                    {entry.filter ? entry.filter + ' · ' : ''}
                    {entry.relay}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button type="button" onClick={() => setEditing(!editing)} aria-expanded={editing}>
            {editing ? 'Close feed settings' : 'Manage feeds'}
          </button>
          {editing && (
            <div style={{ display: 'grid', gap: 8 }}>
              {prefs.sources.length > 0 && (
                <section aria-label="Saved feeds">
                  <h3 style={{ margin: 0 }}>Saved feeds</h3>
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                    {prefs.sources.map(entry => {
                      const name = entry.filter ? entry.relay + ' · ' + entry.filter : entry.relay;
                      return <li key={sourceId(entry)} style={{ display: 'flex', alignItems: 'center', gap: 12, paddingBlock: 4 }}>
                        <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{name}</span>
                        <button type="button" aria-label={`Remove ${name}`}
                          onClick={() => report(() => change({ remove: sourceId(entry) }))}>
                          Remove
                        </button>
                      </li>;
                    })}
                  </ul>
                </section>
              )}
              <div>
                <label for="feed-relay-choice">Relay</label>{' '}
                <select
                  id="feed-relay-choice"
                  value={relayChoice}
                  onChange={(e) => setRelayChoice(e.currentTarget.value)}
                >
                  <option value="">Choose a relay</option>
                  {BASICSWAP_DEFAULT_RELAYS.map((url) => (
                    <option key={url} value={url}>{new URL(url).hostname}</option>
                  ))}
                  <option value="custom">Custom relay…</option>
                </select>
              </div>
              {relayChoice === 'custom' && (
                <label>
                  Relay URL{' '}
                  <input
                    type="url"
                    style={{ width: '100%', boxSizing: 'border-box' }}
                    value={customRelay}
                    maxLength={2048}
                    placeholder="wss://relay.example"
                    onInput={(e) => setCustomRelay(e.currentTarget.value)}
                  />
                </label>
              )}
              <label>
                Author or hashtag (optional){' '}
                <input
                  style={{ width: '100%', boxSizing: 'border-box' }}
                  value={filter}
                  maxLength={72}
                  placeholder="npub… or #topic"
                  onInput={(e) => setFilter(e.currentTarget.value)}
                />
              </label>
              <p style={{ margin: 0, fontSize: '0.875rem' }}>
                Adding a feed connects this device to that relay to read public notes.
              </p>
              <button
                type="button"
                disabled={!relay.trim()}
                onClick={() =>
                  report(async () => {
                    await change({ add: readFeed(relay, filter) });
                    if (alive.current) {
                      setRelayChoice('');
                      setCustomRelay('');
                      setFilter('');
                      setEditing(false);
                    }
                  })
                }
              >
                Add and read
              </button>
            </div>
          )}
          {source ? (
            <PersonalFeed key={sourceId(source)} source={source} />
          ) : caps?.feed ? (
            <CommunityFeed wallet={wallet} caps={caps} />
          ) : (
            <p>This backend has no community feed. Add a relay to read public notes.</p>
          )}
        </>
      )}
      {!prefs && !error && <p role="status">Loading saved feeds…</p>}
    </section>
  );
}

function PersonalFeed({ source }: { source: ReadFeed }) {
  const [notes, setNotes] = useState<DisplayNote[]>([]),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true),
    [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void fetchReadFeed(source, controller.signal)
      .then(
        (rows) => {
          if (!controller.signal.aborted) setNotes(rows);
        },
        (e) => {
          if (!controller.signal.aborted)
            setError(e instanceof Error ? e.message : 'Feed unavailable.');
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [source.relay, source.filter, refresh]);
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div>
        <button type="button" disabled={loading} onClick={() => setRefresh((n) => n + 1)}>
          Refresh feed
        </button>
      </div>
      {error && (
        <p role="alert">
          {error}
          {notes.length ? ' Showing the last loaded posts.' : ''}
        </p>
      )}
      {loading && <p role="status">Reading public notes…</p>}
      {!error && !loading && !notes.length && <p>No matching public notes.</p>}
      <FeedConversations notes={notes} relay={source.relay} nowMs={Date.now()} />
    </div>
  );
}

function CommunityFeed({ wallet, caps }: FeedProps) {
  const [notes, setNotes] = useState<DisplayNote[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [sending, setSending] = useState(false);
  // A single tick source so every note's relative time stays fresh without a
  // per-note timer.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const h = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(h);
  }, []);

  // Per-context posting identity: list the wallet's identities + default to the
  // active one; the composer lets you post AS any of them (Phase 4). The chosen
  // identity is resolved to a signer via resolveNostrIdentityForOrigin (works on a
  // warm resume for the cached default; a non-cached one asks for a re-unlock).
  const [identities, setIdentities] = useState<PickerIdentity[]>([]);
  const [selectedPubkey, setSelectedPubkey] = useState<string>('');
  const draftScope = JSON.stringify([
    wallet.fingerprint,
    api.getBaseUrl(),
    api.getWalletApiStyle(),
    caps?.feed?.relay_url,
    selectedPubkey,
  ]);
  const draftName =
    'feed-compose:' + bytesToHex(sha256(new TextEncoder().encode(draftScope))).slice(0, 48);
  const composeDraft = useDraft(uiDrafts, draftName, selectedPubkey ? draftScope : null, '');
  const text = composeDraft.value;
  const setText = (value: string) => composeDraft.set(value);
  const [identity, setIdentity] = useState<NostrIdentity | null>(null);
  const [identityLockedLabel, setIdentityLockedLabel] = useState<string | null>(null);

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
      if (!active.identity && active.needsUnlock) {
        setIdentityLockedLabel(active.activeLabel ?? 'your selected identity');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [wallet.mnemonic, wallet.fingerprint]);

  useEffect(() => {
    setIdentity(null);
    if (!selectedPubkey) return;
    let cancelled = false;
    void resolveNostrIdentityForOrigin(wallet, '', selectedPubkey).then((id) => {
      if (cancelled) return;
      setIdentity(id);
      setIdentityLockedLabel(id ? null : 'this identity — re-unlock the wallet');
    });
    return () => {
      cancelled = true;
    };
  }, [wallet.mnemonic, wallet.fingerprint, selectedPubkey]);

  // Posting rights on a `premium-post` relay. `canPostGeneral` is the SERVER's
  // own decision and is preferred, because only the server knows the operator
  // write-allowlist; `hasPremium` is kept for the legacy fallback path against
  // an older backend that does not send it. Failures read as non-premium.
  const [entitlement, setEntitlement] = useState<'loading' | 'known' | 'unknown'>('loading');
  const [linkedKey, setLinkedKey] = useState<string | null>(null);
  const [hasPremium, setHasPremium] = useState(false);
  const [canPostGeneral, setCanPostGeneral] = useState<boolean | undefined>(undefined);
  // Bumped after a purchase so posting rights are re-read from the server.
  const [premiumEpoch, setPremiumEpoch] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setEntitlement('loading');
    setCanPostGeneral(undefined);
    setHasPremium(false);
    setLinkedKey(null);
    if (caps?.messaging?.write_policy === 'premium-post') {
      void Promise.all([api.getPremiumStatus(), api.getMe()])
        .then(([status, me]) => {
          if (cancelled) return;
          if (!status.data || !me.data) {
            setEntitlement('unknown');
            return;
          }
          setLinkedKey(me.data.nostrPubkey ?? null);
          setHasPremium(status.data.active === true);
          setCanPostGeneral(status.data.can_post_general);
          setEntitlement('known');
        })
        .catch(() => {
          if (!cancelled) setEntitlement('unknown');
        });
    }
    return () => {
      cancelled = true;
    };
  }, [premiumEpoch, caps?.messaging?.write_policy, wallet.fingerprint]);

  const feed = caps?.feed ?? null;
  const writePolicy = caps?.messaging?.write_policy;
  const premiumPolicy = writePolicy === 'premium-post';
  const rightsUnavailable = premiumPolicy && entitlement !== 'known';
  const otherIdentity =
    premiumPolicy && entitlement === 'known' && !!selectedPubkey && selectedPubkey !== linkedKey;
  const posting: PostingRequirement = feed
    ? postingRequirement({
        relayUrl: feed.relay_url,
        ...(writePolicy ? { writePolicy } : {}),
        hasPremium,
        ...(canPostGeneral !== undefined ? { canPostGeneral } : {}),
      })
    : { kind: 'no-relay' };

  // One shared transport for the screen's lifetime.
  const clientRef = useRef<NostrClient | null>(null);
  if (!clientRef.current) clientRef.current = new NostrClient();
  const notesApiRef = useRef<NostrNotes | null>(null);
  if (!notesApiRef.current) notesApiRef.current = new NostrNotes(clientRef.current);

  const mounted = useRef(true),
    readEpoch = useRef(0),
    publishing = useRef(false);
  const selection = useRef({
    selectedPubkey,
    identity,
    relay: feed?.relay_url,
    text,
    allowed: false,
  });
  selection.current = {
    selectedPubkey,
    identity,
    relay: feed?.relay_url,
    text,
    allowed: posting.kind === 'allowed' && !rightsUnavailable && !otherIdentity,
  };
  const refresh = async () => {
    if (!feed) return;
    const request = ++readEpoch.current;
    setLoading(true);
    setError(undefined);
    try {
      const { sources, relayUrl } = feedSourcesFromCapability(feed);
      const list = await notesApiRef.current!.fetchFeed(sources, relayUrl, { limit: 50 });
      if (mounted.current && request === readEpoch.current) setNotes(list);
    } catch (e) {
      if (mounted.current && request === readEpoch.current)
        setError(e instanceof Error ? e.message : 'Failed to load the feed');
    }
    if (mounted.current && request === readEpoch.current) setLoading(false);
  };

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const client = clientRef.current;
    return () => {
      mounted.current = false;
      readEpoch.current++;
      client?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(feed)]);

  const publish = async () => {
    const body = text.trim();
    if (
      !composeDraft.ready ||
      !identity ||
      identity.pubkeyHex !== selectedPubkey ||
      !body ||
      !selection.current.allowed ||
      !feed ||
      publishing.current
    )
      return;
    const scope = backendScope(api);
    const apiStyle = api.getWalletApiStyle();
    const destination = feed.relay_url;
    function current() {
      const latest = selection.current;
      assertOperationSession(wallet);
      if (
        !scope.current() ||
        api.getWalletApiStyle() !== apiStyle ||
        !mounted.current ||
        latest.selectedPubkey !== selectedPubkey ||
        latest.identity !== identity ||
        latest.relay !== destination ||
        !latest.allowed ||
        latest.text.trim() !== body
      )
        throw Error('The post, identity or destination changed. Review the post again.');
    }
    publishing.current = true;
    setSending(true);
    setError(undefined);
    try {
      const note = await publishReviewedNote({
        body,
        identity,
        destination,
        notes: notesApiRef.current!,
        authorize: (description) => authorizeOperation('sign', wallet, description),
        current,
      });
      setNotes((prev) => [note, ...prev.filter((n) => n.id !== note.id)]);
      setText('');
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : 'Failed to post');
    } finally {
      publishing.current = false;
      if (mounted.current) setSending(false);
    }
  };

  const muted = { fontSize: '0.875rem', color: 'var(--smirk-fg-muted)', lineHeight: 1.5 } as const;

  return (
    <div
      data-testid="feed-screen"
      style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 12 }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 style={{ fontSize: 16, margin: 0 }}>Community</h3>
        <button
          data-testid="feed-refresh"
          onClick={() => void refresh()}
          disabled={loading}
          title="Refresh"
          style={{
            background: 'transparent',
            border: 'none',
            color: 'inherit',
            cursor: loading ? 'default' : 'pointer',
            fontSize: 16,
            opacity: loading ? 0.4 : 0.8,
          }}
        >
          ↻
        </button>
      </div>

      {rightsUnavailable && (
        <div role="status">
          {entitlement === 'loading'
            ? 'Checking posting access…'
            : 'Posting access is unavailable.'}
          {entitlement === 'unknown' && (
            <button onClick={() => setPremiumEpoch((n) => n + 1)}>Check again</button>
          )}
        </div>
      )}
      {posting.kind === 'allowed' && !rightsUnavailable ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {identities.length > 0 && (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <IdentityPicker
                identities={identities}
                selectedPubkey={selectedPubkey}
                onSelect={(key) => {
                  selection.current = { ...selection.current, selectedPubkey: key };
                  setSelectedPubkey(key);
                }}
                label="Posting as"
                compact
                testid="feed-identity-picker"
              />
            </div>
          )}
          <small style={{ overflowWrap: 'anywhere' }}>Publish to {feed?.relay_url}</small>
          {otherIdentity && (
            <small>
              Choose the identity linked to your backend account to use its posting access.
            </small>
          )}
          <textarea
            data-testid="feed-compose"
            value={text}
            onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
            placeholder={
              identity
                ? 'Share something…'
                : identityLockedLabel
                  ? `Re-unlock to post as ${identityLockedLabel}`
                  : 'Unlock the wallet to post'
            }
            disabled={
              !composeDraft.ready ||
              identity?.pubkeyHex !== selectedPubkey ||
              otherIdentity ||
              sending
            }
            rows={3}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              resize: 'vertical',
              padding: 8,
              borderRadius: 8,
              border: '1px solid var(--smirk-border)',
              background: 'var(--smirk-bg)',
              color: 'var(--smirk-fg)',
              fontFamily: 'inherit',
              fontSize: 13,
            }}
          />
          <button
            data-testid="feed-post"
            onClick={() => void publish()}
            disabled={
              sending ||
              !text.trim() ||
              !composeDraft.ready ||
              otherIdentity ||
              identity?.pubkeyHex !== selectedPubkey
            }
            style={{
              alignSelf: 'flex-end',
              padding: '6px 14px',
              borderRadius: 8,
              border: 'none',
              cursor: sending || !text.trim() ? 'default' : 'pointer',
              background: 'var(--smirk-accent)',
              color: 'var(--smirk-accent-fg, #fff)',
              fontWeight: 600,
              fontSize: 13,
              opacity: sending || !text.trim() || !identity ? 0.5 : 1,
            }}
          >
            {sending ? 'Posting…' : 'Post'}
          </button>
        </div>
      ) : posting.kind === 'needs-premium' && !rightsUnavailable ? (
        <div
          data-testid="feed-needs-premium"
          style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
        >
          <p style={{ ...muted, margin: 0 }}>
            Read for free. Premium lets you post to the community feed.
          </p>
          {/* Plans and payment methods come from THIS backend's /capabilities,
              so prices are the operator's, never hardcoded ours. */}
          {caps?.premium?.plans?.length ? (
            <div data-testid="feed-premium-plans">
              <PremiumPurchase
                premium={caps.premium}
                fingerprint={wallet.fingerprint}
                onActivated={() => setPremiumEpoch((n) => n + 1)}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {error && <p style={{ ...muted, color: 'var(--smirk-negative)', opacity: 1 }}>{error}</p>}

      {loading && notes.length === 0 ? (
        <p style={muted}>Loading the feed…</p>
      ) : notes.length === 0 && !error ? (
        <p data-testid="feed-empty" style={muted}>
          No posts in this feed yet.
        </p>
      ) : (
        <FeedConversations notes={notes} relay={feed?.relay_url} nowMs={nowMs} />
      )}
    </div>
  );
}
