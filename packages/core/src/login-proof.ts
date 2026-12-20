import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, signBitcoinMessage } from './crypto';

/** Match the server's compact JSON tuple. Never use an instance supplied by a challenge. */
export function walletLoginProof(
  apiBase: string,
  timestamp: number,
  seedFingerprint: string,
  keys: ReadonlyArray<{ asset: string; publicKey: string; publicSpendKey?: string }>,
  privateKey: Uint8Array,
): string {
  const nonce = bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const descriptor = JSON.stringify([
    apiBase.replace(/\/+$/, ''),
    timestamp,
    nonce,
    seedFingerprint,
    keys.map((key) => [key.asset, key.publicKey, key.publicSpendKey ?? null]),
  ]);
  const digest = bytesToHex(sha256(new TextEncoder().encode(descriptor)));
  const signature = signBitcoinMessage(`smirk-auth-login-v2|${digest}`, privateKey);
  return `v2:${nonce}:${signature}`;
}
