import type { UnlockedWallet } from '@smirk/core';
import { storage, walletKeystore } from './singletons';
import {
  authorizeOperationWith, parseOperationPolicy,
  type OperationPolicy, type WalletOperation,
} from './operation-auth-policy';

export const OPERATION_POLICY_KEY = 'smirk.security.operation-password.v1';

export function assertOperationSession(wallet: UnlockedWallet): void {
  walletKeystore.assertUnlockedWallet(wallet);
}

export async function readOperationPolicy(): Promise<OperationPolicy> {
  return parseOperationPolicy(await storage.get(OPERATION_POLICY_KEY));
}

async function confirmPassword(wallet: UnlockedWallet, operation: WalletOperation, description: string, force = false, signal?: AbortSignal) {
  await authorizeOperationWith({
    assertActive: captured => {
      if (signal?.aborted) throw new Error('Swap authorization was canceled.');
      assertOperationSession(captured);
    },
    readPolicy: readOperationPolicy,
    verifyPassword: (password, captured) => walletKeystore.verifyPassword(password, captured),
    prompt: async (message, verify) => {
      const { promptOperationPassword } = await import('./operation-password-dialog');
      return promptOperationPassword(message, verify, signal);
    },
  }, operation, wallet, description, force);
}

export function authorizeOperation(operation: WalletOperation, wallet: UnlockedWallet, description: string, signal?: AbortSignal): Promise<void> {
  return confirmPassword(wallet, operation, description, false, signal);
}

/** Weakening an enabled confirmation policy also requires the wallet password. */
export async function writeOperationPolicy(
  key: keyof OperationPolicy,
  enabled: boolean,
  wallet: UnlockedWallet,
): Promise<OperationPolicy> {
  await confirmPassword(wallet, 'sign', 'Change password confirmation settings', true);
  const current = await readOperationPolicy();
  assertOperationSession(wallet);
  const policy = { ...current, [key]: enabled };
  await storage.set(OPERATION_POLICY_KEY, policy);
  assertOperationSession(wallet);
  return policy;
}

/** First protected WOW send changes wallet-wide payment records and requires explicit consent. */
export function authorizeWowLedgerEnrollment(wallet: UnlockedWallet, signal: AbortSignal): Promise<void> {
  return confirmPassword(wallet, 'send', 'Confirm your password to send WOW and save payment recovery details on this device.', true, signal);
}

/** Exact local recovery enrollment uses the selected coin's normal password confirmation. */
export function authorizePrivacyLedgerEnrollment(wallet:UnlockedWallet,asset:'wow'|'xmr',signal:AbortSignal):Promise<void> {
 if(asset==='wow')return authorizeWowLedgerEnrollment(wallet,signal);
 if(asset!=='xmr')return Promise.reject(new Error('Unsupported payment asset.'));
 return confirmPassword(wallet,'send','Confirm your password to send XMR and save payment recovery details on this device.',true,signal);
}

/** Fixed funded-swap admission always verifies current custody without extending it. */
export function authorizeSwapSettlement(wallet: UnlockedWallet, description: string, signal: AbortSignal): Promise<void> {
  return confirmPassword(wallet, 'send', description, true, signal);
}
