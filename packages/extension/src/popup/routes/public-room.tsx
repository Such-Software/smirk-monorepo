import { useEffect, useRef, useState } from 'preact/hooks';
import {
  api,
  NostrClient,
  buildPublicRoomMessage,
  parsePublicRoomLink,
  publicRoomRelay,
  watchPublicRoom,
  PUBLIC_ROOM_MESSAGE_LIMIT,
  joinedRoomKey,
  type JoinedRoomStore,
  type BackendCapabilities,
  type PublicRoomLink,
  type PublicRoomView,
  type UnlockedWallet,
} from '@smirk/core';
import { authorizeOperation, assertOperationSession } from '../operation-auth';
import { getActiveNostrIdentityFromWallet } from '../nostr-vault';
import { useRoomDirectory } from '../joined-room-state';
import { router, uiDrafts } from '../singletons';
import { useDraft } from '../ui-drafts-hook';

interface Props {
  wallet: UnlockedWallet;
  caps: BackendCapabilities | null;
  onBack(): void;
}
type Joined = { link: PublicRoomLink; relay: string; backend: string; generation: number };
const shortKey = (value: string) => value.slice(0, 12) + '…' + value.slice(-6);

export function PublicRoom(props: Props) {
  return (
    <RoomEntry
      key={JSON.stringify([
        props.wallet.fingerprint,
        api.getBaseUrl(),
        api.getBackendGeneration(),
        props.caps?.feed?.relay_url,
      ])}
      {...props}
    />
  );
}

function RoomEntry({ wallet, caps, onBack }: Props) {
  const { result, error: readError } = useRoomDirectory(wallet);
  if (!result)
    return (
      <section class="card" aria-label="Join public room">
        <button type="button" onClick={onBack}>
          Back to feed
        </button>
        <p role="status">{readError || 'Opening your room list…'}</p>
      </section>
    );
  return <JoinRoomForm key={result.store.key} store={result.store} caps={caps} onBack={onBack} />;
}
function JoinRoomForm({
  store,
  caps,
  onBack,
}: Pick<Props, 'caps' | 'onBack'> & { store: JoinedRoomStore }) {
  const [saveError, setSaveError] = useState('');
  const linkDraft = useDraft(uiDrafts, 'public-room-link', store.key, '');
  const input = linkDraft.value;
  const [selected, setSelected] = useState('');
  const link = parsePublicRoomLink(input);
  const configured = publicRoomRelay(caps?.feed?.relay_url || caps?.messaging?.relay_url || '', true);
  const choices = [...new Set([...(link?.relays ?? []), ...(configured ? [configured] : [])])];
  const relay = choices.includes(selected) ? selected : choices[0];
  return (
    <section class="card" aria-label="Join public room">
      <button type="button" onClick={onBack}>
        Back to feed
      </button>
      <h2>Join a public room</h2>
      <label>
        Room link
        <input
          value={input}
          maxLength={4096}
          disabled={!linkDraft.ready}
          placeholder="nostr:nevent1…, note1…, or channel ID"
          onInput={(e) => {
            const next = e.currentTarget.value;
            setSelected('');
            linkDraft.set(next);
          }}
        />
      </label>
      {input.trim() && !link && <p role="status">Enter a link to a Nostr public channel.</p>}
      {link &&
        (choices.length ? (
          <label>
            Relay
            <select value={relay} onChange={(e) => setSelected(e.currentTarget.value)}>
              {choices.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p role="status">Use a room link with a relay address.</p>
        ))}
      <button
        type="button"
        disabled={!link || !relay || !linkDraft.ready}
        onClick={() => {
          if (link && relay)
            void store
              .join(link, relay)
              .then(() => router.navigate('inbox/messages'))
              .catch(() =>
                setSaveError('Could not save this room. Check your room list and try again.'),
              );
        }}
      >
        Join room
      </button>
      {saveError && <p role="alert">{saveError}</p>}
    </section>
  );
}

interface ReplyDraft {
  body: string;
  replyId: string;
}
export function RoomConversation({
  wallet,
  joined: { link, relay, backend, generation },
  leave,
  back,
  store,
  pubkey,
  lastRead,
}: {
  wallet: UnlockedWallet;
  joined: Joined;
  leave(): void;
  back(): void;
  store: JoinedRoomStore;
  pubkey: string;
  lastRead: number;
}) {
  const [view, setView] = useState<PublicRoomView | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [identity, setIdentity] = useState<{ pubkey: string; npub: string } | null>(null);
  const [sending, setSending] = useState(false);
  const active = useRef<{
    client: NostrClient;
    controller: AbortController;
    sending: boolean;
    room: ReturnType<typeof watchPublicRoom>;
  } | null>(null);
  const recordKey = joinedRoomKey({ id: link.id, relay });
  const [value, setValue] = useState<ReplyDraft>({ body: '', replyId: '' }),
    [ready, setReady] = useState(false);
  const pending = useRef(Promise.resolve());
  const unsaved = useRef<ReplyDraft | null>(null);
  useEffect(() => {
    let live = true;
    void store.draft(recordKey).then(
      (saved) => {
        if (live) {
          setValue(saved);
          setReady(true);
        }
      },
      () => {
        if (live) setError('Your saved draft could not be opened.');
      },
    );
    return () => {
      live = false;
    };
  }, [store, recordKey]);
  const save = (next: ReplyDraft) => {
    setValue(next);
    unsaved.current = next;
    pending.current = pending.current
      .then(async () => {
        await store.saveDraft(recordKey, next);
        if (unsaved.current === next) unsaved.current = null;
      })
      .catch(() => setError('Your draft could not be saved on this device.'));
  };
  const draft = { ready, value, set: save, clear: () => save({ body: '', replyId: '' }) };
  const [visible, setVisible] = useState(document.visibilityState === 'visible');
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  const { body, replyId } = draft.value;
  const target = view?.messages.find((message) => message.id === replyId);

  useEffect(() => {
    if (!visible) return;
    const client = new NostrClient(),
      controller = new AbortController();
    setStatus('');
    setError('');
    setView(null);
    setIdentity(null);
    setSending(false);
    const room = watchPublicRoom(client, link, relay, setView, (reason) => {
      controller.abort();
      setStatus(reason);
    });
    active.current = { client, controller, room, sending: false };
    void getActiveNostrIdentityFromWallet(wallet)
      .then((result) => {
        if (!controller.signal.aborted)
          setIdentity(
            result.identity?.pubkeyHex === pubkey
              ? { pubkey: result.identity.pubkeyHex, npub: result.identity.npub }
              : null,
          );
      })
      .catch(() => {
        if (!controller.signal.aborted) setIdentity(null);
      });
    return () => {
      controller.abort();
      active.current = null;
      room.close();
      client.close();
    };
  }, [wallet, link.id, link.author, relay, retry, visible, pubkey]);
  const list = useRef<HTMLUListElement>(null);
  const initialRead = useRef(lastRead);
  const positioned = useRef(false);
  const seen = useRef({ name: '', timestamp: lastRead, ids: '' });
  async function markVisible(force = false) {
    const element = list.current;
    if (!view) return;
    if (document.visibilityState !== 'visible') return;
    const bounds = element?.getBoundingClientRect();
    let timestamp = seen.current.timestamp;
    const visibleMessages: { id: string; createdAt: number }[] = [];
    if (bounds && element)
      for (const child of Array.from(element.children)) {
        const row = child as HTMLElement,
          rect = row.getBoundingClientRect();
        if (
          rect.bottom > Math.max(0, bounds.top) &&
          rect.top < Math.min(window.innerHeight, bounds.bottom)
        ) {
          const createdAt = Number(row.dataset.time);
          timestamp = Math.max(timestamp, createdAt);
          visibleMessages.push({ id: row.dataset.eventId!, createdAt });
        }
      }
    const ids = visibleMessages.map((e) => e.id).join();
    if (
      !force &&
      seen.current.name === view.name &&
      seen.current.timestamp === timestamp &&
      seen.current.ids === ids
    )
      return;
    seen.current = { name: view.name, timestamp, ids };
    await store.readThrough(recordKey, view.name, timestamp, visibleMessages);
  }
  useEffect(() => {
    if (!view || !visible) return;
    const element = list.current;
    if (!positioned.current && element?.childElementCount) {
      const rows = Array.from(element.children) as HTMLElement[];
      const next = rows.find((row) => Number(row.dataset.time) > initialRead.current) ?? rows.at(-1);
      if (next && initialRead.current)
        element.scrollTop += next.getBoundingClientRect().top - element.getBoundingClientRect().top;
      positioned.current = true;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void markVisible().catch(() => setError('Could not save your reading position.'));
      }, 150);
    };
    void markVisible().catch(() => setError('Could not save your reading position.'));
    element?.addEventListener('scroll', schedule);
    window.addEventListener('scroll', schedule, true);
    return () => {
      clearTimeout(timer);
      element?.removeEventListener('scroll', schedule);
      window.removeEventListener('scroll', schedule, true);
    };
  }, [store, recordKey, view, visible]);

  async function send() {
    const session = active.current;
    if (
      !session ||
      session.sending ||
      !view ||
      status ||
      !identity ||
      !body.trim() ||
      (replyId && !target)
    )
      return;
    session.sending = true;
    setSending(true);
    setError('');
    const checkBackend = () => {
      if (api.getBaseUrl() !== backend || api.getBackendGeneration() !== generation) {
        throw new Error('The active backend changed. Leave this room and join again.');
      }
    };
    try {
      checkBackend();
      await authorizeOperation(
        'sign',
        wallet,
        'Sign and publish this public room message',
        session.controller.signal,
      );
      const signer = (await getActiveNostrIdentityFromWallet(wallet)).identity;
      if (active.current !== session || session.controller.signal.aborted) return;
      assertOperationSession(wallet);
      checkBackend();
      if (!signer || signer.pubkeyHex !== identity.pubkey)
        throw new Error('Your posting identity changed. Reconnect before posting.');
      const event = buildPublicRoomMessage(link.id, relay, body, signer, target);
      await session.client.publish([relay], event);
      if (active.current !== session) return;
      draft.clear();
      // Some relays acknowledge writes without sending the writer a copy.
      session.room.acknowledged(event);
    } catch (cause) {
      if (active.current === session)
        setError(cause instanceof Error ? cause.message : 'The relay did not confirm this post.');
    } finally {
      session.sending = false;
      if (active.current === session) setSending(false);
    }
  }

  return (
    <section class="card" aria-label="Public room">
      <button
        type="button"
        onClick={() => {
          void (async () => {
            await pending.current;
            if (unsaved.current) await store.saveDraft(recordKey, unsaved.current);
            await markVisible(true);
            back();
          })().catch(() => setError('Your room could not be saved. Try again before closing.'));
        }}
      >
        Back to messages
      </button>
      <button
        type="button"
        onClick={() => {
          void pending.current.then(leave);
        }}
      >
        Leave room
      </button>
      <h2>{view?.name || 'Public room'}</h2>
      <p style={{ overflowWrap: 'anywhere' }}>{relay}</p>
      {status && (
        <p role="status">
          {status} <button onClick={() => setRetry((n) => n + 1)}>Reconnect</button>
        </p>
      )}
      {!view && !status && <p role="status">Looking for the signed channel…</p>}
      {view && (
        <>
          {view.messages.length ? (
            <ul
              ref={list}
              aria-label="Room messages"
              style={{ padding: 0, listStyle: 'none', maxHeight: '45vh', overflowY: 'auto' }}
            >
              {view.messages.map((message) => (
                <li
                  key={message.id}
                  data-time={message.createdAt}
                  data-event-id={message.id}
                  style={{ padding: '8px 0', borderBottom: '1px solid var(--smirk-border)' }}
                >
                  <small>
                    {shortKey(message.pubkey)} · {new Date(message.createdAt * 1000).toLocaleString()}
                  </small>
                  {message.replyTo && <small> · Reply to {shortKey(message.replyTo)}</small>}
                  <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {message.content}
                  </div>
                  <button
                    type="button"
                    disabled={!draft.ready || sending}
                    onClick={() => draft.set({ ...draft.value, replyId: message.id })}
                  >
                    Reply
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>Waiting for room messages.</p>
          )}
          {replyId && (
            <p>
              Replying to {target ? shortKey(target.pubkey) : 'a message outside the current history'}{' '}
              <button disabled={sending} onClick={() => draft.set({ ...draft.value, replyId: '' })}>
                Cancel reply
              </button>
            </p>
          )}
          <label>
            Public message
            <textarea
              value={body}
              maxLength={PUBLIC_ROOM_MESSAGE_LIMIT}
              disabled={!draft.ready || sending}
              onInput={(e) => draft.set({ ...draft.value, body: e.currentTarget.value })}
            />
          </label>
          <p>
            {identity
              ? 'Posting publicly as ' + shortKey(identity.npub)
              : 'Unlock your active Nostr identity to post.'}
          </p>
          <button
            disabled={
              !draft.ready || sending || !!status || !identity || !body.trim() || (!!replyId && !target)
            }
            onClick={() => void send()}
          >
            {sending ? 'Posting…' : 'Post publicly'}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
