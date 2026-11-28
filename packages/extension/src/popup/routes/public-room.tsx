import { useEffect, useRef, useState } from 'preact/hooks';
import {
  api,
  NostrClient,
  buildPublicRoomMessage,
  parsePublicRoomLink,
  publicRoomRelay,
  watchPublicRoom,
  PUBLIC_ROOM_MESSAGE_LIMIT,
  type BackendCapabilities,
  type PublicRoomLink,
  type PublicRoomView,
  type UnlockedWallet,
} from '@smirk/core';
import { authorizeOperation, assertOperationSession } from '../operation-auth';
import { getActiveNostrIdentityFromWallet } from '../nostr-vault';
import { uiDrafts } from '../singletons';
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
  const linkDraft = useDraft(uiDrafts, 'public-room-link', wallet.fingerprint, '');
  const [edited, setEdited] = useState<string | null>(null);
  const input = edited ?? linkDraft.value;
  const [selected, setSelected] = useState('');
  const [joined, setJoined] = useState<Joined | null>(null);
  const link = parsePublicRoomLink(input);
  const configured = publicRoomRelay(caps?.feed?.relay_url || caps?.messaging?.relay_url || '', true);
  const choices = [...new Set([...(link?.relays ?? []), ...(configured ? [configured] : [])])];
  const relay = choices.includes(selected) ? selected : choices[0];
  if (joined)
    return (
      <RoomConversation
        key={joined.link.id + joined.relay}
        wallet={wallet}
        joined={joined}
        leave={() => setJoined(null)}
      />
    );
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
            setEdited(next);
            setSelected('');
            if (parsePublicRoomLink(next)) linkDraft.set(next);
            else linkDraft.clear();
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
            setJoined({
              link,
              relay,
              backend: api.getBaseUrl(),
              generation: api.getBackendGeneration(),
            });
        }}
      >
        Join room
      </button>
    </section>
  );
}

interface ReplyDraft {
  body: string;
  replyId: string;
}
function RoomConversation({
  wallet,
  joined: { link, relay, backend, generation },
  leave,
}: {
  wallet: UnlockedWallet;
  joined: Joined;
  leave(): void;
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
  const draft = useDraft<ReplyDraft>(
    uiDrafts,
    'public-room-compose',
    wallet.fingerprint ? JSON.stringify([wallet.fingerprint, backend, link.id, relay]) : null,
    { body: '', replyId: '' },
  );
  const { body, replyId } = draft.value;
  const target = view?.messages.find((message) => message.id === replyId);

  useEffect(() => {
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
            result.identity ? { pubkey: result.identity.pubkeyHex, npub: result.identity.npub } : null,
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
  }, [wallet, link, relay, retry]);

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
      <button type="button" onClick={leave}>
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
              aria-label="Room messages"
              style={{ padding: 0, listStyle: 'none', maxHeight: '45vh', overflowY: 'auto' }}
            >
              {view.messages.map((message) => (
                <li
                  key={message.id}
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
