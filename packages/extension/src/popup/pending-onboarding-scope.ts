import type { PlatformStorage } from '@smirk/core';
export type PendingStore = Pick<PlatformStorage, 'get' | 'set' | 'remove'>;
export function pendingOnboardingKey(kind: 'import' | 'create', backendUrl: string, fingerprint: string): string {
  if (!backendUrl || backendUrl.length > 2048 || !fingerprint || fingerprint.length > 256) throw new Error('Invalid pending-onboarding scope.');
  return `smirk:pending-${kind}:v1:${encodeURIComponent(backendUrl)}:${encodeURIComponent(fingerprint)}`;
}
export async function refuseOtherOnboarding(storage: PendingStore, kind: 'import' | 'create', backendUrl: string, fingerprint: string): Promise<void> {
  const other = kind === 'import' ? 'create' : 'import';
  if (await storage.get<unknown>(pendingOnboardingKey(other, backendUrl, fingerprint)) !== null) {
    throw new Error(`A retained ${other} flow already exists. Review or complete it before changing onboarding intent.`);
  }
}
