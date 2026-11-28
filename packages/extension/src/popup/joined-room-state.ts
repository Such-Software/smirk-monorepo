import { useEffect, useState } from 'preact/hooks';
import { api, JoinedRoomStore, type RoomDirectory, type UnlockedWallet } from '@smirk/core';
import { getActiveNostrIdentityFromWallet } from './nostr-vault';
import { storage } from './singletons';

export function useRoomDirectory(wallet: UnlockedWallet) {
  const backend = api.getBaseUrl();
  type Result = { store: JoinedRoomStore; directory: RoomDirectory; pubkey: string };
  const [result, setResult] = useState<Result | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let revision = 0,
      disposed = false,
      store: JoinedRoomStore | null = null;
    async function load(identityChanged = false) {
      const current = ++revision;
      if (identityChanged) {
        store = null;
        setResult(null);
      }
      try {
        const identity = (await getActiveNostrIdentityFromWallet(wallet)).identity;
        if (disposed || revision !== current) return;
        if (!identity) throw Error('Unlock your active Nostr identity to see its rooms.');
        const next = new JoinedRoomStore(storage, identity, wallet.fingerprint, backend);
        if (!store || store.key !== next.key) store = next;
        const directory = await store.directory();
        if (!disposed && current === revision) {
          setResult({ store, directory, pubkey: identity.pubkeyHex });
          setError('');
        }
      } catch {
        if (!disposed && current === revision) {
          setError('Your saved rooms could not be opened for this identity.');
          setResult(null);
        }
      }
    }
    const off = storage.subscribe((key) => {
      if (key === 'smirk_nostr_vault_v1_' + wallet.fingerprint) void load(true);
      else if (key === store?.key) void load();
    });
    void load(true);
    return () => {
      disposed = true;
      off();
    };
  }, [wallet, backend]);
  return {
    result,
    error,
    apply(store: JoinedRoomStore, directory: RoomDirectory) {
      setResult((prev) => (prev?.store === store ? { ...prev, directory } : prev));
    },
  };
}
