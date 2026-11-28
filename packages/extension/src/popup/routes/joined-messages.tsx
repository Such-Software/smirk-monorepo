import { useState } from 'preact/hooks';
import { api, joinedRoomKey, type RoomDirectory, type UnlockedWallet } from '@smirk/core';
import { useRoomDirectory } from '../joined-room-state';
import { RoomConversation } from './public-room';
import { MessagesRoute } from './messages';

export function JoinedMessages({ wallet, onBack }: { wallet: UnlockedWallet; onBack(): void }) {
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
  if (room && result)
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
      {Boolean(result?.directory.rooms.length) && (
        <section class="card" aria-label="Joined public rooms">
          <h2>Public rooms</h2>
          {result!.directory.rooms.map((r) => (
            <button
              type="button"
              key={joinedRoomKey(r)}
              onClick={() => update(result!.store.select(joinedRoomKey(r)))}
            >
              {r.name || r.id.slice(0, 12) + '…'} · {new URL(r.relay).host}
              {r.lastRead > 0 && (
                <small> · Last read {new Date(r.lastRead * 1000).toLocaleString()}</small>
              )}
            </button>
          ))}
        </section>
      )}
      {(error || failure) && <p role="alert">{error || failure}</p>}
      <MessagesRoute wallet={wallet} onBack={onBack} />
    </>
  );
}
