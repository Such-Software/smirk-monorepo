import { invoke } from '@tauri-apps/api/core';

export type WalletStoreChange = { oldValue?: unknown; newValue?: unknown };
export type WalletStoreMutation = { kind: 'set'; items: Record<string, unknown> } | { kind: 'remove'; keys: string[] };
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Native wallet storage returned an invalid map.');
  return value as Record<string, unknown>;
}
async function call(command: 'smirk_wallet_store_read' | 'smirk_wallet_store_mutate', args: Record<string, unknown>): Promise<Record<string, unknown>> {
  try { return record(await invoke<unknown>(command, args)); }
  catch (error) {
    if (command === 'smirk_wallet_store_read' && typeof error === 'string') {
      if (error === 'Command smirk_wallet_store_read not allowed by ACL') throw new Error('Wallet storage refused: wallet-store-ipc-acl-denied.');
      if (error === 'Command smirk_wallet_store_read not found') throw new Error('Wallet storage refused: wallet-store-ipc-command-not-found.');
    }
    const failure = error && typeof error === 'object' ? error as Record<string, unknown> : undefined;
    if (typeof failure?.cause === 'string' && /^[a-z0-9-]{1,100}$/.test(failure.cause)) {
      throw new Error(`Wallet storage refused: ${failure.cause}${failure.outcome_unknown === true ? '. The commit outcome is unknown; reopen the app before continuing.' : '.'}`);
    }
    throw new Error('Native wallet storage is unavailable. No replacement store was opened.');
  }
}
/** The native owner alone resolves the compiled profile and fixed filename. */
export function readWalletStore(keys: string[] | null): Promise<Record<string, unknown>> {
  return call('smirk_wallet_store_read', { keys });
}
export async function mutateWalletStore(mutation: WalletStoreMutation): Promise<Record<string, WalletStoreChange>> {
  const changes = await call('smirk_wallet_store_mutate', { mutation });
  for (const value of Object.values(changes)) {
    const change = record(value);
    if (Object.keys(change).some(key => key !== 'oldValue' && key !== 'newValue')) throw new Error('Native wallet storage returned invalid changes.');
  }
  return changes as Record<string, WalletStoreChange>;
}
