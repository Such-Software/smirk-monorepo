import { api, ChromeLocalStorage, chainProviders, xmrSubaddress, wowSubaddress,
  bytesToHex, type BackendCapabilities, type PlatformStorage, type UnlockedWallet } from '@smirk/core';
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
function receiveSubaddrIndexFor(fingerprint: string, asset: SubaddrAsset): ReceiveSubaddressIndex {
  storage ??= new ChromeLocalStorage();
  return new ReceiveSubaddressIndex(storage, fingerprint, asset, readOldCounters);
}

export async function currentPrivacyReceiveAddress(wallet: UnlockedWallet, asset: SubaddrAsset): Promise<string> {
  const issued = await receiveSubaddrIndexFor(wallet.fingerprint, asset).currentIssued();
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
  const issued = await receiveSubaddrIndexFor(wallet.fingerprint, asset).advance(async () => {
    assertSelected();
    const r = await api.request<ReceiveGrant>('/wallet/lws/receive_admission', {
      method: 'POST', redirect: 'error', cache: 'no-store',
      body: JSON.stringify({ asset, address: wallet.addresses[asset], view_key: bytesToHex(wallet.keys[asset].privateViewKey) }),
    });
    assertSelected();
    if (r.error || !r.data) throw new Error(r.error ?? 'The selected scanner did not confirm receive coverage.');
    return r.data;
  }, assertSelected);
  assertSelected();
  return subaddressAt(wallet, asset, issued);
}

function subaddressAt(wallet: UnlockedWallet, asset: SubaddrAsset, issued: number): string {
  const keys = wallet.keys[asset];
  return asset === 'xmr'
    ? xmrSubaddress(keys.publicSpendKey, keys.privateViewKey, 0, issued)
    : wowSubaddress(keys.publicSpendKey, keys.privateViewKey, 0, issued);
}
