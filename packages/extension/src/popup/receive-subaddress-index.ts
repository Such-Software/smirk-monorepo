import { api, ChromeLocalStorage, chainProviders, loadCapabilities, xmrSubaddress, wowSubaddress,
  bytesToHex, type BackendCapabilities, type PlatformStorage, type UnlockedWallet } from '@smirk/core';
import { CoordinatedReceiveIndex, receiveAllocationPolicy, requestCoordinatedReceive } from './receive-coordination';
import { smirkBackendBinding } from '../../../core/dist/chain/smirk-backend.js';

export type SubaddrAsset = 'xmr' | 'wow';
const MAX_RECEIVE_MINOR = 199;
const KEY_PREFIX = 'smirk:receive-subaddr:v3';
const LEGACY_PREFIX = 'smirk:receive-subaddr:v2';

export function privacyReceiveEnabled(caps: BackendCapabilities | null | undefined, asset: SubaddrAsset): boolean {
  const receive = caps?.receive?.[asset];
  return caps?.chains?.[asset]?.enabled === true && receive?.version === 1 && receive.max_minor === MAX_RECEIVE_MINOR;
}

type ReceiveGrant = { asset: string; version: number; provisioned_minor_max: number; highest_used_minor: number };
type ReadLegacy = (fingerprint: string, asset: SubaddrAsset) => Promise<number>;

function validMinor(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_RECEIVE_MINOR;
}

function legacyMinor(value: unknown): number {
  if (!value || typeof value !== 'object') return 0;
  const state = value as Record<string, unknown>;
  return state.version === 1 && validMinor(state.issued) ? state.issued : 0;
}

/** Keep an already published address across backend changes. Old counters
 * supplied backend-local grants, so only their published indices carry over. */
async function readOldCounters(fingerprint: string, asset: SubaddrAsset): Promise<number> {
  const values = await chrome.storage.local.get(null);
  let highest = 0;
  for (const [key, value] of Object.entries(values)) {
    if (key.startsWith(LEGACY_PREFIX + ':') && key.endsWith(`:${fingerprint}:${asset}`)) {
      highest = Math.max(highest, legacyMinor(value));
    }
  }
  return highest;
}

export class ReceiveSubaddressIndex {
  private readonly key: string;

  constructor(
    private readonly storage: PlatformStorage,
    private readonly fingerprint: string,
    private readonly asset: SubaddrAsset,
    private readonly readLegacy?: ReadLegacy,
  ) { this.key = `${KEY_PREFIX}:${fingerprint}:${asset}`; }

  private async read(): Promise<number> {
    const stored = await this.storage.get<unknown>(this.key);
    if (stored === null) return this.readLegacy ? this.readLegacy(this.fingerprint, this.asset) : 0;
    if (!validMinor(stored)) throw new Error('The saved receive address index is unreadable.');
    return stored;
  }

  async currentIssued(): Promise<number> {
    return this.read();
  }

  async advance(grant: () => Promise<ReceiveGrant>, assertCurrent: () => void): Promise<number> {
    const locks = globalThis.navigator?.locks;
    if (!locks || typeof locks.request !== 'function') {
      throw new Error('Fresh receive requires shared window locking on this device.');
    }
    return locks.request(this.key, { mode: 'exclusive' }, async () => {
      assertCurrent();
      const issued = await this.read();
      assertCurrent();
      if (issued === MAX_RECEIVE_MINOR) throw new Error('All available receive addresses have been issued.');
      const confirmed = await grant();
      assertCurrent();
      if (confirmed.asset !== this.asset || confirmed.version !== 1 ||
        !validMinor(confirmed.provisioned_minor_max) || !validMinor(confirmed.highest_used_minor)) {
        throw new Error('The server did not confirm indexed receive scanning.');
      }
      const next = Math.max(issued, confirmed.highest_used_minor) + 1;
      if (next > MAX_RECEIVE_MINOR) throw new Error('All available receive addresses have been issued.');
      if (next > confirmed.provisioned_minor_max) throw new Error('The scanner has not provisioned this receive address.');
      await this.storage.set(this.key, next);
      // A switch while storage writes may leave a reserved index behind. The
      // address is still never returned to the obsolete wallet or backend.
      assertCurrent();
      return next;
    });
  }
}

let storage: PlatformStorage | undefined;
export function receiveIndexes(fingerprint: string, asset: SubaddrAsset) {
  storage ??= new ChromeLocalStorage();
  return {
    legacy: new ReceiveSubaddressIndex(storage, fingerprint, asset, readOldCounters),
    coordinated: new CoordinatedReceiveIndex(storage, fingerprint, asset),
  };
}

export async function currentPrivacyReceiveAddress(wallet: UnlockedWallet, asset: SubaddrAsset): Promise<string> {
  const { legacy, coordinated } = receiveIndexes(wallet.fingerprint, asset);
  const issued = await coordinated.current(() => legacy.currentIssued());
  return issued ? subaddressAt(wallet, asset, issued) : wallet.addresses[asset];
}

export async function issueNewReceiveAddress(
  wallet: UnlockedWallet,
  asset: SubaddrAsset,
  assertCurrent: () => void,
): Promise<string> {
  const provider = chainProviders.lws(asset);
  const binding = smirkBackendBinding(provider);
  const assertSelected = () => {
    assertCurrent();
    if (binding?.client !== api || binding.asset !== asset || chainProviders.lws(asset) !== provider ||
      api.getWalletApiStyle() !== 'namespaced') throw new Error('The selected scanner changed. Review Receive and try again.');
  };
  assertSelected();
  const backendUrl = api.getBaseUrl();
  const caps = await loadCapabilities(api, { force: true });
  assertSelected();
  const policy = receiveAllocationPolicy(caps, asset);
  if (!caps) throw new Error('Could not verify address support. Check your connection and try again.');
  if (!policy || !privacyReceiveEnabled(caps, asset))
    throw new Error('The selected server does not coordinate fresh addresses for this asset.');
  const { coordinated, legacy } = receiveIndexes(wallet.fingerprint, asset);
  const issued = await coordinated.allocate({
    backendUrl, ...policy, assertCurrent: assertSelected,
    readLegacy: () => legacy.currentIssued(),
    reserve: (pending) => requestCoordinatedReceive({
      asset, address: wallet.addresses[asset], view_key: bytesToHex(wallet.keys[asset].privateViewKey),
    }, pending),
  });
  assertSelected();
  return subaddressAt(wallet, asset, issued);
}

export function subaddressAt(wallet: UnlockedWallet, asset: SubaddrAsset, issued: number): string {
  const keys = wallet.keys[asset];
  return asset === 'xmr'
    ? xmrSubaddress(keys.publicSpendKey, keys.privateViewKey, 0, issued)
    : wowSubaddress(keys.publicSpendKey, keys.privateViewKey, 0, issued);
}
