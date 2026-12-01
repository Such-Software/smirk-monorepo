import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import type { SmirkApi, GrinCreatedOrigin } from '@smirk/core';
import { backendScope } from './backend-generation';
import type { PendingStore } from './pending-onboarding-scope';

type Route = Pick<SmirkApi, 'getBaseUrl' | 'getBackendGeneration' | 'getWalletApiStyle'>;
const prefix = 'smirk:grin-created-origin:v1';
const validHeight = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const scopeKey = (url: string, style: string, fingerprint: string) =>
  `${prefix}:${encodeURIComponent(url)}:${style}:${encodeURIComponent(fingerprint)}`;

function tag(key: string, rewindHash: string, startHeight: number): string {
  if (!/^[a-f0-9]{64}$/i.test(rewindHash)) throw new Error('Invalid Grin wallet scan identity.');
  return bytesToHex(hmac(sha256, hexToBytes(rewindHash), new TextEncoder().encode(JSON.stringify([key, startHeight]))));
}

export async function retainCreatedGrinOrigin(
  storage: PendingStore, api: Route, fingerprint: string, rewindHash: string, startHeight: number,
  assertCurrent: () => void,
): Promise<void> {
  if (!validHeight(startHeight)) throw new Error('Invalid acknowledged Grin creation height.');
  const scope = backendScope(api), style = api.getWalletApiStyle(), key = scopeKey(scope.url, style, fingerprint);
  const generation = api.getBackendGeneration();
  const current = () => {
    assertCurrent();
    if (!scope.current() || api.getBackendGeneration() !== generation || api.getWalletApiStyle() !== style) throw new Error('The selected Grin backend changed.');
  };
  current();
  const old = await readCreatedGrinOrigin(storage, api, fingerprint, rewindHash, current);
  current();
  if (!old || startHeight < old.startHeight) {
    await storage.set(key, { startHeight, authenticated: tag(key, rewindHash, startHeight) });
  }
  current();
  const readback = await readCreatedGrinOrigin(storage, api, fingerprint, rewindHash, current);
  if (!readback || readback.startHeight > startHeight) throw new Error('The acknowledged Grin creation height was not retained.');
}

export async function readCreatedGrinOrigin(
  storage: PendingStore, api: Route, fingerprint: string, rewindHash: string,
  assertCurrent?: () => void,
): Promise<GrinCreatedOrigin | undefined> {
  const scope = backendScope(api), style = api.getWalletApiStyle(), key = scopeKey(scope.url, style, fingerprint);
  const generation = api.getBackendGeneration();
  const current = () => {
    assertCurrent?.();
    if (!scope.current() || api.getBackendGeneration() !== generation || api.getWalletApiStyle() !== style) throw new Error('The selected Grin backend changed.');
  };
  current();
  const raw = await storage.get<{ startHeight?: unknown; authenticated?: unknown }>(key);
  current();
  if (raw === null) return undefined;
  if (!raw || !validHeight(raw.startHeight) || raw.authenticated !== tag(key, rewindHash, raw.startHeight)) {
    throw new Error('Could not verify this wallet’s saved Grin creation height.');
  }
  return Object.freeze({ startHeight: raw.startHeight, assertCurrent: current });
}

export async function clearCreatedGrinOrigin(storage: PendingStore, api: Route, fingerprint: string): Promise<void> {
  await storage.remove(scopeKey(api.getBaseUrl(), api.getWalletApiStyle(), fingerprint));
}
