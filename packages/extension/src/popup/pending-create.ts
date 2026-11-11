/** Durable public Create intent, written before keystore or authentication work.
 * The timestamp is Unix seconds. It is never refreshed by a retry. */
import { onboardingWalletBirthday, type RestoreAsset } from '@smirk/core';
import { canonicalJson } from '@smirk/core/internal/wallet-authority';
import { pendingOnboardingKey, refuseOtherOnboarding, type PendingStore } from './pending-onboarding-scope';
export interface PendingCreate {
  version: 1;
  backendUrl: string;
  fingerprint: string;
  intent: { kind: 'create' };
  createdAt: number;
  startHeights?: Partial<Record<RestoreAsset, number>>;
}
const key = (url: string, fingerprint: string) => pendingOnboardingKey('create', url, fingerprint);
function validate(value: unknown, backendUrl: string, fingerprint: string): PendingCreate {
  const r = value as PendingCreate;
  if (!r || typeof r !== 'object' || r.version !== 1 || r.backendUrl !== backendUrl || r.fingerprint !== fingerprint
    || !Number.isSafeInteger(r.createdAt) || r.createdAt <= 0
    || !r.intent || r.intent.kind !== 'create' || Object.keys(r.intent).length !== 1
    || Object.keys(r).some(k => !['version', 'backendUrl', 'fingerprint', 'intent', 'createdAt', 'startHeights'].includes(k))
    || (r.startHeights !== undefined && (!r.startHeights || typeof r.startHeights !== 'object' || Array.isArray(r.startHeights)
      || Object.entries(r.startHeights).some(([asset, height]) => !['xmr', 'wow', 'grin'].includes(asset) || !Number.isSafeInteger(height) || height < 0)))) {
    throw new Error('The retained Create record is invalid. Creation remains pending.');
  }
  onboardingWalletBirthday(r.intent, r.createdAt, false);
  return structuredClone(r);
}
export async function readPendingCreate(storage: PendingStore, backendUrl: string, fingerprint: string): Promise<PendingCreate | null> {
  const raw = await storage.get<unknown>(key(backendUrl, fingerprint));
  return raw === null ? null : validate(raw, backendUrl, fingerprint);
}
async function retain(storage: PendingStore, record: PendingCreate): Promise<PendingCreate> {
  await storage.set(key(record.backendUrl, record.fingerprint), record);
  const retained = await readPendingCreate(storage, record.backendUrl, record.fingerprint);
  if (!retained || canonicalJson(retained) !== canonicalJson(record)) throw new Error('Create intent was not retained. Retry recovery before continuing.');
  return retained;
}
export async function writePendingCreate(storage: PendingStore, backendUrl: string, fingerprint: string): Promise<PendingCreate> {
  await refuseOtherOnboarding(storage, 'create', backendUrl, fingerprint);
  const old = await readPendingCreate(storage, backendUrl, fingerprint);
  if (old) return old;
  return retain(storage, { version: 1, backendUrl, fingerprint, intent: { kind: 'create' }, createdAt: Math.floor(Date.now() / 1000) });
}
/** Legacy servers lack a durable pending origin. Retain every first height before scanning. */
export async function retainPendingCreateOrigin(storage: PendingStore, backendUrl: string, fingerprint: string, asset: RestoreAsset, height: number): Promise<void> {
  if (!['xmr', 'wow', 'grin'].includes(asset) || !Number.isSafeInteger(height) || height < 0) throw new Error('Invalid creation origin.');
  await refuseOtherOnboarding(storage, 'create', backendUrl, fingerprint);
  const old = await readPendingCreate(storage, backendUrl, fingerprint);
  if (!old) throw new Error('No retained Create intent exists.');
  if (old.startHeights?.[asset] !== undefined) {
    if (old.startHeights[asset] !== height) throw new Error('The retained creation origin cannot change.');
    return;
  }
  await retain(storage, { ...old, startHeights: { ...old.startHeights, [asset]: height } });
}
/** Only after every scanner ACK, explicit reviewed intent replacement, or wallet forget. */
export async function clearPendingCreate(storage: PendingStore, backendUrl: string, fingerprint: string): Promise<void> {
  await storage.remove(key(backendUrl, fingerprint));
  if (await storage.get<unknown>(key(backendUrl, fingerprint)) !== null) throw new Error('Create completion was not retained. Retry recovery.');
}
