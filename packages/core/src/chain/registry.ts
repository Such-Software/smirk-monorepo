/**
 * The chain provider registry: chain -> provider, defaulting every chain to the
 * Smirk backend. This is the swap point for the future "server options" UI:
 * `setUtxo('btc', new ElectrumProvider(...))` repoints one chain to a direct
 * source while the rest keep using the backend.
 *
 * The default registry closes over the shared `api` singleton. Because providers
 * hold the api REFERENCE (not its base URL), `initSmirkApi`/`setBaseUrl` flows
 * through automatically; the registry does not need rebuilding when the backend
 * URL changes.
 *
 * Reachable two ways, matching the codebase's two api-acquisition patterns:
 *   - singleton consumers: `import { chainProviders } from '@smirk/core'`
 *   - injected consumers (execute-approval deps, wallet-flow api param):
 *     `createChainProviders(injectedApi)` so unit tests keep mocking.
 */
import { api } from '../api';
import type { SmirkApi } from '../api';
import type { GrinChainProvider, LwsAsset, LwsChainProvider, UtxoAsset, UtxoChainProvider } from './provider';
import { SmirkGrinProvider, SmirkLwsProvider, SmirkUtxoProvider } from './smirk-backend';

export interface ChainProviderRegistry {
  utxo(asset: UtxoAsset): UtxoChainProvider;
  lws(asset: LwsAsset): LwsChainProvider;
  grin(): GrinChainProvider;
  /** Server-options swaps. Out of scope for the default path; a settings UI
   *  with per-chain endpoint validation drives these later. */
  setUtxo(asset: UtxoAsset, provider: UtxoChainProvider): void;
  setLws(asset: LwsAsset, provider: LwsChainProvider): void;
  setGrin(provider: GrinChainProvider): void;
}

const grinGenerations = new WeakMap<object, number>();
/** Routing epoch includes replacement and A-B-A changes. */
export function grinProviderGeneration(registry: ChainProviderRegistry): number | undefined {
  return grinGenerations.get(registry);
}

const lwsGenerations = new WeakMap<object, Record<LwsAsset, number>>();
/** Includes replacement and A-B-A changes for fixed settlement routing. */
export function lwsProviderGeneration(registry: ChainProviderRegistry, asset: LwsAsset): number | undefined {
  return lwsGenerations.get(registry)?.[asset];
}

const utxoGenerations = new WeakMap<object, Record<UtxoAsset, number>>();
/** SDK routing epoch only. Unknown registry objects have no admitted generation. */
export function utxoProviderGeneration(registry: ChainProviderRegistry, asset: UtxoAsset): number | undefined {
  return utxoGenerations.get(registry)?.[asset];
}

export function createChainProviders(client: SmirkApi): ChainProviderRegistry {
  const utxo: Record<UtxoAsset, UtxoChainProvider> = {
    btc: new SmirkUtxoProvider('btc', client),
    ltc: new SmirkUtxoProvider('ltc', client),
  };
  const lws: Record<LwsAsset, LwsChainProvider> = {
    xmr: new SmirkLwsProvider('xmr', client),
    wow: new SmirkLwsProvider('wow', client),
  };
  let grin: GrinChainProvider = new SmirkGrinProvider(client);

  const generations: Record<UtxoAsset, number> = { btc: 0, ltc: 0 };
  const lwsEpochs: Record<LwsAsset, number> = { xmr: 0, wow: 0 };
  const registry: ChainProviderRegistry = {
    utxo: (asset) => utxo[asset],
    lws: (asset) => lws[asset],
    grin: () => grin,
    setUtxo: (asset, provider) => {
      if (utxo[asset] === provider) return;
      const next = generations[asset] + 1;
      if (!Number.isSafeInteger(next)) throw new Error('UTXO provider generation exhausted');
      generations[asset] = next;
      utxo[asset] = provider;
    },
    setLws: (asset, provider) => {
      if (lws[asset] === provider) return;
      const next = lwsEpochs[asset] + 1;
      if (!Number.isSafeInteger(next)) throw new Error('LWS provider generation exhausted');
      lwsEpochs[asset] = next;
      lws[asset] = provider;
    },
    setGrin: (provider) => {
      if (grin === provider) return;
      const next = (grinGenerations.get(registry) ?? 0) + 1;
      if (!Number.isSafeInteger(next)) throw new Error('Grin provider generation exhausted');
      grinGenerations.set(registry, next);
      grin = provider;
    },
  };
  utxoGenerations.set(registry, generations);
  lwsGenerations.set(registry, lwsEpochs);
  grinGenerations.set(registry, 0);
  return registry;
}

/** Default registry over the shared backend singleton. */
export const chainProviders: ChainProviderRegistry = createChainProviders(api);
