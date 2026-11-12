/** Durable public choices, never scan credentials. Read before session bootstrap. */
import { validateOnboardingIntent, type ImportIntent } from '@smirk/core';
import { canonicalJson } from '@smirk/core/internal/wallet-authority';
import { pendingOnboardingKey, refuseOtherOnboarding, type PendingStore } from './pending-onboarding-scope';

export interface PendingImport {
  version: 1;
  backendUrl: string;
  fingerprint: string;
  intent: ImportIntent;
  phase: 'pending' | 'admitted';
}
type Store = PendingStore;
const key = (url: string, fingerprint: string) => pendingOnboardingKey('import', url, fingerprint);
function validate(value: unknown, backendUrl: string, fingerprint: string): PendingImport {
  const r = value as PendingImport;
  if (!r || typeof r !== 'object' || r.version !== 1 || r.backendUrl !== backendUrl || r.fingerprint !== fingerprint
    || !['pending', 'admitted'].includes(r.phase) || Object.keys(r).some(k => !['version', 'backendUrl', 'fingerprint', 'intent', 'phase'].includes(k))) {
    throw new Error('The retained import record is invalid. Restore admission remains pending.');
  }
  validateOnboardingIntent(r.intent);
  if (r.intent.kind !== 'import') throw new Error('Invalid retained import choices.');
  return structuredClone(r);
}
export async function readPendingImport(storage: Store, backendUrl: string, fingerprint: string): Promise<PendingImport | null> {
  const raw = await storage.get<unknown>(key(backendUrl, fingerprint));
  return raw === null ? null : validate(raw, backendUrl, fingerprint);
}
export async function writePendingImport(storage: Store, backendUrl: string, fingerprint: string, intent: ImportIntent): Promise<void> {
  validateOnboardingIntent(intent);
  if (intent.kind !== 'import') throw new Error('Pending import requires import choices.');
  await refuseOtherOnboarding(storage, 'import', backendUrl, fingerprint);
  const old = await readPendingImport(storage, backendUrl, fingerprint);
  if (old) {
    if (canonicalJson(old.intent) !== canonicalJson(intent)) throw new Error('Different import choices are already retained. Cancel that import explicitly before replacing them.');
    return;
  }
  const record: PendingImport = { version: 1, backendUrl, fingerprint, intent: structuredClone(intent), phase: 'pending' };
  await storage.set(key(backendUrl, fingerprint), record);
  const retained = await readPendingImport(storage, backendUrl, fingerprint);
  if (!retained || canonicalJson(retained) !== canonicalJson(record)) throw new Error('Import choices were not retained. No wallet should be created.');
}
/** Call only after admitImportRestore acknowledges every enabled scan. Keeps choices for reload recovery. */
export async function markPendingImportAdmitted(storage: Store, backendUrl: string, fingerprint: string): Promise<void> {
  const old = await readPendingImport(storage, backendUrl, fingerprint);
  if (!old) throw new Error('No retained import exists to acknowledge.');
  await storage.set(key(backendUrl, fingerprint), { ...old, phase: 'admitted' });
  const retained = await readPendingImport(storage, backendUrl, fingerprint);
  if (retained?.phase !== 'admitted' || canonicalJson(retained.intent) !== canonicalJson(old.intent)) throw new Error('Import acknowledgement was not retained. Retry recovery.');
}
/** Explicit wallet forget/cancel only, never after an advisory plan or ordinary unlock. */
export async function clearPendingImport(storage: Store, backendUrl: string, fingerprint: string): Promise<void> {
  await storage.remove(key(backendUrl, fingerprint));
}

/** Explicit reviewed UI replacement only. The host first invalidates its live context
 * and checks public limits. Storage adapters must replace a single record atomically;
 * a failed/uncertain write remains a recovery error and never admits scans. */
export async function replacePendingImportAfterReview(storage: Store, backendUrl: string, fingerprint: string, intent: ImportIntent): Promise<void> {
  validateOnboardingIntent(intent);
  if (intent.kind !== 'import') throw new Error('Restore review requires import choices.');
  await refuseOtherOnboarding(storage, 'import', backendUrl, fingerprint);
  // Explicit reviewed replacement may repair malformed public choices. A storage
  // read failure still refuses; normal unlock never takes this path.
  if (await storage.get<unknown>(key(backendUrl, fingerprint)) === null) throw new Error('No retained import exists to revise.');
  const next: PendingImport = { version: 1, backendUrl, fingerprint, intent: structuredClone(intent), phase: 'pending' };
  await storage.set(key(backendUrl, fingerprint), next);
  const retained = await readPendingImport(storage, backendUrl, fingerprint);
  if (!retained || canonicalJson(retained) !== canonicalJson(next)) throw new Error('Revised import choices were not retained. Retry recovery.');
}


/** Explicit reviewed Create-to-Import transition. Target is durable before the
 * old marker is removed. An interrupted transition leaves both records and must
 * be resolved through review, never by ordinary session fallback. */
export async function replacePendingCreateWithImportAfterReview(storage: Store, backendUrl: string, fingerprint: string, intent: ImportIntent): Promise<void> {
  validateOnboardingIntent(intent);
  if (intent.kind !== 'import') throw new Error('Restore review requires import choices.');
  const createKey = pendingOnboardingKey('create', backendUrl, fingerprint);
  if (await storage.get<unknown>(createKey) === null) throw new Error('No retained Create flow exists to replace.');
  const next: PendingImport = { version: 1, backendUrl, fingerprint, intent: structuredClone(intent), phase: 'pending' };
  await storage.set(key(backendUrl, fingerprint), next);
  const retained = await readPendingImport(storage, backendUrl, fingerprint);
  if (!retained || canonicalJson(retained) !== canonicalJson(next)) throw new Error('Reviewed import choices were not retained. Create recovery remains blocked.');
  await storage.remove(createKey);
  if (await storage.get<unknown>(createKey) !== null) throw new Error('Create-to-Import review is incomplete. Retry explicit review.');
}
