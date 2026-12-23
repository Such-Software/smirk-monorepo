import {
  api, type BackendCapabilities, type PlatformStorage,
} from '@smirk/core';
import { WALLET_SPEND_PROFILE_LOCK } from '@smirk/core/internal/wallet-authority';

export type CoordinatedReceiveAsset = 'btc' | 'ltc' | 'xmr' | 'wow';

const scopeId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function receiveAllocationPolicy(caps: BackendCapabilities | null | undefined, asset: CoordinatedReceiveAsset) {
  const receive = caps?.receive?.[asset];
  const max = receive?.allocation_max_index, scope = receive?.allocation_scope;
  // V2 requires clients with extended restore and multi-input swap support.
  // Both versions issue the same v2 grants. Never infer support for a future protocol.
  if (caps?.chains?.[asset]?.enabled === true &&
      (receive?.allocation_version === 1 || receive?.allocation_version === 2) &&
      typeof max === 'number' && Number.isSafeInteger(max) && max > 0 &&
      max <= (asset === 'btc' || asset === 'ltc' ? 999 : 199) &&
      typeof scope === 'string' && scopeId.test(scope) && scope !== '00000000-0000-0000-0000-000000000000')
    return { max, scope };
}

type AllocationIdentity =
  | { asset: 'btc' | 'ltc'; address: string; receive_xpub: string }
  | { asset: 'xmr' | 'wow'; address: string; view_key: string };
type Pending = { backendUrl: string; scope: string; requestId: string; localFloor: number };
// Sparse, successful local grants only. A reservation can skip hundreds of
// indices due to another device, a restore or prior chain activity.
export type IssuedReceive = { index: number; scope?: string };
type Saved = { version: 1; index: number; pending?: Pending; issued?: IssuedReceive[] };
type Grant = { asset: string; version: number; index: number; max_index: number; allocation_scope: string };
class ReceiveRangeExhausted extends Error {
  constructor() { super('No fresh address is available within the restore range. Use the address shown or wait for an earlier receipt to appear in Activity.'); }
}
const prefix = 'smirk:receive-coordination:v1';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const index = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < 0x80000000;

function locks() {
  const value = globalThis.navigator?.locks;
  if (!value || typeof value.request !== 'function')
    throw new Error('Fresh receive requires shared window locking on this device.');
  return value;
}

/** The pending record contains a request identity and floor, never wallet keys. */
export class CoordinatedReceiveIndex {
  private readonly key: string;

  constructor(private readonly storage: PlatformStorage, fingerprint: string, private readonly asset: CoordinatedReceiveAsset) {
    this.key = `${prefix}:${fingerprint}:${asset}`;
  }

  private async read(): Promise<Saved | null> {
    const raw = await this.storage.readPresence?.(this.key);
    if (raw?.present === false) return null;
    const saved = raw?.present ? raw.value as Partial<Saved> | undefined : undefined;
    if (!saved || saved.version !== 1 || !index(saved.index) ||
        (saved.pending !== undefined && (!saved.pending || typeof saved.pending.backendUrl !== 'string' ||
          !scopeId.test(saved.pending.scope) || !uuid.test(saved.pending.requestId) || !index(saved.pending.localFloor) || saved.pending.localFloor < saved.index)))
      throw new Error('The saved receive reservation is unreadable.');
    if (saved.issued !== undefined) {
      const records = saved.issued;
      const cap = this.asset === 'btc' || this.asset === 'ltc' ? 999 : 199;
      if (!Array.isArray(records) || records.length > cap ||
          (records.at(-1)?.index ?? 0) !== saved.index ||
          records.some((row,i) => !row || !index(row.index) || row.index > cap ||
            row.index <= (records[i-1]?.index ?? 0) ||
            (row.scope === undefined ? i !== 0 : typeof row.scope !== 'string' || !scopeId.test(row.scope))))
        throw Error('The saved receive history is unreadable.');
    }
    return saved as Saved;
  }

  async current(legacyIndex: () => Promise<number>): Promise<number> {
    return (await this.read())?.index ?? legacyIndex();
  }

  async history(legacyIndex: () => Promise<number>): Promise<IssuedReceive[]> {
    const saved = await this.read();
    const latest = saved?.index ?? await legacyIndex();
    // Upgrades can recover only the single address previously displayed.
    return saved?.issued ?? (latest > 0 ? [{index:latest}] : []);
  }

  private async write(saved: Saved, assertCurrent: () => void): Promise<void> {
    await locks().request(WALLET_SPEND_PROFILE_LOCK, { mode: 'shared' }, async () => {
      assertCurrent();
      const markers = await Promise.all([
        this.storage.readPresence?.('smirk_native_settlement_quarantine_v1'),
        this.storage.readPresence?.('smirk_follower_recovery_only_v1'),
      ]);
      if (markers.some(marker => marker?.present !== false))
        throw new Error('Fresh receive is unavailable in this wallet profile.');
      assertCurrent();
      await this.storage.set(this.key, saved);
      const value = await this.read();
      if (value?.index !== saved.index || value.issued?.length !== saved.issued?.length ||
          saved.issued?.some((entry, i) => value.issued?.[i]?.index !== entry.index || value.issued[i]?.scope !== entry.scope) || value?.pending?.backendUrl !== saved.pending?.backendUrl ||
          value?.pending?.scope !== saved.pending?.scope || value?.pending?.requestId !== saved.pending?.requestId || value?.pending?.localFloor !== saved.pending?.localFloor)
        throw new Error('Could not verify the saved receive reservation.');
      assertCurrent();
    });
  }

  async allocate(options: {
    backendUrl: string;
    scope: string;
    max: number;
    readLegacy: () => Promise<number>;
    reserve: (pending: Pending) => Promise<Grant>;
    registerLocally?: (index: number) => Promise<boolean>;
    assertCurrent: () => void;
  }): Promise<number> {
    return locks().request(this.key, { mode: 'exclusive' }, async () => {
      const { assertCurrent, backendUrl, scope, max } = options;
      assertCurrent();
      const previous = await this.read();
      if (previous?.pending && (previous.pending.backendUrl !== backendUrl || previous.pending.scope !== scope))
        throw new Error('A receive request is still pending on another allocator. Return to the original server and allocator to resume it.');
      const legacy = await options.readLegacy();
      const displayed = previous?.index ?? legacy;
      const issued = previous?.issued ?? (displayed > 0 ? [{index:displayed}] : []);
      const currentScope = issued.at(-1)?.scope;
      if (currentScope && currentScope !== scope)
        throw new Error('This server uses another allocator. Return to the original server to create new addresses.');
      const floor = Math.max(displayed, legacy);
      if (!index(floor)) throw new Error('The local receive address floor is invalid.');
      if (!previous?.pending && floor >= max) throw new Error('All available fresh addresses have been issued.');
      const pending = previous?.pending ?? { backendUrl, scope, requestId: globalThis.crypto.randomUUID(), localFloor: floor };
      if (!previous?.pending) await this.write({ version: 1, index: displayed, issued, pending }, assertCurrent);
      assertCurrent();
      let grant: Grant;
      try {
        grant = await options.reserve(pending);
      } catch (error) {
        if (error instanceof ReceiveRangeExhausted)
          await this.write({ version: 1, index: displayed, issued }, assertCurrent);
        throw error;
      }
      assertCurrent();
      if (grant.asset !== this.asset || grant.version !== 2 || grant.allocation_scope !== pending.scope ||
          grant.max_index !== max ||
          !index(grant.index) || grant.index <= pending.localFloor || grant.index > max)
        throw new Error('The server returned an invalid receive address reservation.');
      if (await options.registerLocally?.(grant.index) === false) {
        // The local scan has passed this grant. Replaying its request ID can
        // only return the same leaf. A new request must start above the book.
        await this.write({ version: 1, index: displayed, issued }, assertCurrent);
        throw new Error('Wallet history has passed this receive address. Request a fresh address to continue.');
      }
      await this.write({ version: 1, index: grant.index, issued: [...issued, { index: grant.index, scope }] }, assertCurrent);
      return grant.index;
    });
  }
}

export async function requestCoordinatedReceive(identity: AllocationIdentity, pending: Pending): Promise<Grant> {
  const result = await api.request<Grant>('/wallet/receive/allocate', {
    method: 'POST', redirect: 'error', cache: 'no-store',
    body: JSON.stringify({ ...identity, local_floor: pending.localFloor, request_id: pending.requestId, allocation_scope: pending.scope }),
  });
  if (result.status === 409 && result.code === 'RECEIVE_RANGE_EXHAUSTED') throw new ReceiveRangeExhausted();
  if (result.status === 503 && result.code === 'SCAN_SYNCING')
    throw new Error('The server is still scanning your wallet history. Wait for the scan to catch up, then try again on this server.');
  if (result.error || !result.data)
    throw new Error('The receive request was not confirmed. Try again on this server to resume it.');
  return result.data;
}
