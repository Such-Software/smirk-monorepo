import { useState, useEffect, useRef } from 'preact/hooks';
import {
  api,
  joinedRoomKey,
  type JoinedRoom,
  type JoinedRoomStore,
  type RoomDirectory,
  readPublicRoomMessage,
  type UnlockedWallet,
} from '@smirk/core';
import { useRoomDirectory } from '../joined-room-state';
import { RoomConversation } from './public-room';
import { MessagesRoute } from './messages';
import { readRelaySnapshot } from '../feed-sources';

export function JoinedMessages({ wallet, openRoom }: { wallet: UnlockedWallet; openRoom: boolean }) {
  const [selectedRoom, setSelectedRoom] = useState('');
  const { result, error, apply } = useRoomDirectory(wallet);
  const [failure, setFailure] = useState('');
  function update(action: Promise<RoomDirectory>) {
    const store = result?.store;
    setFailure('');
    void action
      .then((d) => {
        if (store) apply(store, d);
      })
      .catch(() => setFailure('Your room selection could not be saved.'));
  }
  if (!result && !error) return <p role="status">Opening messages…</p>;
  const room = result?.directory.rooms.find((r) => joinedRoomKey(r) === result.directory.open);
  // Visiting Inbox alone must never reconnect a previously selected public room.
  if (room && result && (openRoom || selectedRoom === result.store.key + joinedRoomKey(room)))
    return (
      <>
        <RoomConversation
          key={result.store.key + joinedRoomKey(room)}
          wallet={wallet}
          store={result.store}
          pubkey={result.pubkey}
          lastRead={room.lastRead}
          joined={{
            link: { id: room.id, relays: [room.relay], ...(room.author ? { author: room.author } : {}) },
            relay: room.relay,
            backend: api.getBaseUrl(),
            generation: api.getBackendGeneration(),
          }}
          back={() => update(result.store.select(null))}
          leave={() => update(result.store.leave(joinedRoomKey(room)))}
        />
        {failure && <p role="alert">{failure}</p>}
      </>
    );
  return (
    <>
      <MessagesRoute wallet={wallet} />
      {Boolean(result?.directory.rooms.length) && (
        <RoomList
          key={result!.store.key}
          store={result!.store}
          rooms={result!.directory.rooms}
          apply={(d) => apply(result!.store, d)}
          select={(key) => update(result!.store.select(key).then(directory => {
            setSelectedRoom(result!.store.key + key);
            return directory;
          }))}
        />
      )}
      {(error || failure) && <p role="alert">{error || failure}</p>}
    </>
  );
}

function RoomList({
  store,
  rooms,
  select,
  apply,
}: {
  store: JoinedRoomStore;
  rooms: JoinedRoom[];
  select(key: string): void;
  apply(d: RoomDirectory): void;
}) {
  const active = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(''),
    [error, setError] = useState('');
  useEffect(() => {
    const stop = () => {
      if (document.visibilityState !== 'visible') active.current?.abort();
    };
    document.addEventListener('visibilitychange', stop);
    return () => {
      active.current?.abort();
      document.removeEventListener('visibilitychange', stop);
    };
  }, []);
  async function check(room: JoinedRoom) {
    if (active.current || document.visibilityState !== 'visible') return;
    const controller = new AbortController(),
      key = joinedRoomKey(room);
    active.current = controller;
    setChecking(key);
    setError('');
    const messages: { id: string; createdAt: number }[] = [];
    let count = 0;
    try {
      await readRelaySnapshot(
        room.relay,
        { kinds: [42], '#e': [room.id], since: room.lastRead, limit: 16 },
        controller.signal,
        (event) => {
          if (++count > 16) return;
          const m = readPublicRoomMessage(event, room.id);
          if (m) messages.push({ id: m.id, createdAt: m.createdAt });
        },
      );
      controller.signal.throwIfAborted();
      const directory = await store.recordUpdates(key, messages, controller.signal);
      if (!controller.signal.aborted) apply(directory);
    } catch {
      if (!controller.signal.aborted)
        setError('Could not check this room. Its update status is unknown.');
    } finally {
      active.current = null;
      setChecking('');
    }
  }
  return (
    <section class="card" aria-label="Joined public rooms">
      <h2>Public rooms</h2>
      {rooms.map((room) => {
        const key = joinedRoomKey(room);
        return (
          <div key={key}>
            <button
              type="button"
              onClick={() => {
                active.current?.abort();
                select(key);
              }}
            >
              {room.name || room.id.slice(0, 12) + '…'} · {new URL(room.relay).host}
              {Boolean(room.unread?.length) && <strong> · Unread activity</strong>}
              {room.lastRead > 0 && (
                <small> · Last read {new Date(room.lastRead * 1000).toLocaleString()}</small>
              )}
            </button>
            <button type="button" disabled={!!checking} onClick={() => void check(room)}>
              {checking === key ? 'Checking…' : 'Check for updates'}
            </button>
            {room.checkedAt && <small>Checked {new Date(room.checkedAt).toLocaleTimeString()}</small>}
          </div>
        );
      })}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
