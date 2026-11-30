import {
  api, buildUtxoScanRefs, chainProviders, discoverUtxoAddresses, loadCapabilities,
  UtxoAddressBook, utxoAddressAt, type BackendCapabilities, type LtcSpendLease,
  type UnlockedWallet, type UtxoBookAsset,
} from '@smirk/core';
import { backendScope } from './backend-generation';
import { storage, walletKeystore } from './singletons';

export function utxoReceiveLimit(caps: BackendCapabilities | null | undefined, asset: UtxoBookAsset): number | undefined {
  const capability = caps?.receive?.[asset];
  if (capability?.activity_multi === true && Number.isSafeInteger(capability.max_addresses) &&
      capability.max_addresses > 0) return Math.min(32, capability.max_addresses);
}

function scanGuard() {
  const scope = backendScope(api);
  const generation = api.getBackendGeneration();
  const walletGeneration = walletKeystore.captureSessionGeneration();
  return () => {
    if (!scope.current() || api.getBackendGeneration() !== generation ||
        walletKeystore.captureSessionGeneration() !== walletGeneration)
      throw new Error('The wallet or backend changed during the address scan.');
  };
}

export async function readUtxoScan(wallet: UnlockedWallet, asset: UtxoBookAsset, lease?: LtcSpendLease) {
  const assertCurrent = scanGuard();
  const xpub = wallet.keys[asset]?.accountXpub;
  if (typeof xpub !== 'string') return undefined;
  const book = new UtxoAddressBook(storage, wallet.fingerprint, asset, lease);
  const limit = utxoReceiveLimit(await loadCapabilities(api), asset);
  assertCurrent();
  if (!limit) {
    const known = await buildUtxoScanRefs(book, asset, xpub, false);
    assertCurrent();
    return { refs: known.length > 1 ? known : undefined, book, xpub, freshChange: false };
  }
  let freshChange = true;
  let fallbackBudget = 128;
  const provider = lease?.provider ?? chainProviders.utxo(asset);
  const refs = await discoverUtxoAddresses(book, asset, xpub, async (addresses) => {
    if (freshChange) {
      const response = await api.getUtxoActivityMulti(asset, addresses, limit);
      if (response.status !== 404) return response;
      freshChange = false;
    }
    if (addresses.length > fallbackBudget) return { error: 'Address history exceeded the fallback scan limit.' };
    fallbackBudget -= addresses.length;
    const rows = [];
    for (let i = 0; i < addresses.length; i += 4) {
      assertCurrent();
      const page = addresses.slice(i, i + 4);
      const histories = await Promise.all(page.map((address) => provider.getHistory(address)));
      for (const [index, result] of histories.entries()) {
        const address = page[index]!;
        if (result.error || !result.data || result.data.asset !== asset ||
            result.data.address !== address || !Array.isArray(result.data.transactions))
          return { error: result.error ?? 'The backend returned incomplete address history.' };
        rows.push({ address, used: result.data.transactions.length > 0, confirmed: 0, unconfirmed: 0 });
      }
    }
    return { data: { addresses: rows } };
  }, assertCurrent, lease !== undefined);
  return { refs, book, xpub, freshChange };
}

export async function currentUtxoReceiveAddress(wallet: UnlockedWallet, asset: UtxoBookAsset): Promise<string> {
  const xpub = wallet.keys[asset]?.accountXpub;
  if (typeof xpub !== 'string') return wallet.addresses[asset];
  const book = new UtxoAddressBook(storage, wallet.fingerprint, asset);
  const index = await book.currentReceiveIndex();
  return index === 0 ? wallet.addresses[asset] : utxoAddressAt(asset, xpub, 0, index);
}

export async function issueUtxoReceiveAddress(wallet: UnlockedWallet, asset: UtxoBookAsset): Promise<string> {
  const assertCurrent = scanGuard();
  const xpub = wallet.keys[asset]?.accountXpub;
  const limit = utxoReceiveLimit(await loadCapabilities(api, { force: true }), asset);
  assertCurrent();
  if (typeof xpub !== 'string' || !limit) throw new Error('This backend does not advertise fresh addresses for this asset.');
  const book = new UtxoAddressBook(storage, wallet.fingerprint, asset);
  await discoverUtxoAddresses(book, asset, xpub, (addresses) => api.getUtxoActivityMulti(asset, addresses, limit), assertCurrent, true);
  const index = await book.advanceReceive(assertCurrent);
  assertCurrent();
  return utxoAddressAt(asset, xpub, 0, index);
}
