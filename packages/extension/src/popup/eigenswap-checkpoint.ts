import type { UnlockedWallet, WalletKeystore } from '@smirk/core';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';

export interface SavedEigenTrade {
  version: 1;
  swap_id: string;
  btc_lock_sat: string;
  xmr_lock_piconero: string;
  stage: string;
  terminal: boolean;
}

type Invoke = (request: Uint8Array) => Promise<unknown>;
let desktopInvoke: Invoke | undefined;

export function installEigenCheckpointReader(invoke: Invoke): void {
  desktopInvoke = invoke;
}

/** Bound to the current, fully unlocked wallet. Only a per-swap recovery key
 * enters native IPC. Browser builds never install the desktop command. */
export function eigenCheckpointReader(owner: WalletKeystore, wallet: UnlockedWallet) {
  const invoke = desktopInvoke;
  if (!invoke || !wallet.seed || wallet.seed.length !== 64) return undefined;
  const fp = wallet.fingerprint;
  const check = () => {
    owner.assertUnlockedWallet(wallet);
    if (!wallet.seed || wallet.seed.length !== 64 || wallet.fingerprint !== fp
        || bytesToHex(sha256(sha256(wallet.seed))) !== fp) throw Error('Unlock this wallet again to inspect its saved swap.');
    return wallet.seed;
  };
  const limit = 8 + 32 + 16 + 24 + 16 + 4 + 4 * 1024 * 1024;
  const idPattern = /^[0-9a-f]{32}$/;
  const call = invoke;
  async function read(id: string, archive?: Uint8Array): Promise<SavedEigenTrade> {
    if (!idPattern.test(id)) throw Error('Invalid swap ID.');
    const walletId = hexToBytes(fp), swap = hexToBytes(id);
    const domain = new TextEncoder().encode('Smirk/eigenswap/checkpoint/v1\0');
    const key = hkdf(sha256, check(), walletId, concatBytes(domain, swap), 32);
    const request = concatBytes(Uint8Array.of(archive ? 2 : 1), walletId, swap, key, archive ?? new Uint8Array());
    key.fill(0);
    try {
      const result = await call(request); check();
      const trade = result as Partial<SavedEigenTrade> | null;
      if (!trade || trade.version !== 1 || trade.swap_id !== id ||
          typeof trade.stage !== 'string' || typeof trade.terminal !== 'boolean' ||
          typeof trade.btc_lock_sat !== 'string' || !/^\d{1,20}$/.test(trade.btc_lock_sat) ||
          typeof trade.xmr_lock_piconero !== 'string' || !/^\d{1,20}$/.test(trade.xmr_lock_piconero)) {
        throw Error('The saved swap could not be verified.');
      }
      return trade as SavedEigenTrade;
    } finally { request.fill(0); }
  }
  return {
    walletId: fp,
    read,
    async list(): Promise<string[]> {
      check();
      const result = await invoke(concatBytes(Uint8Array.of(0), hexToBytes(fp))); check();
      if (!Array.isArray(result) || !result.every(x => typeof x === 'string' && idPattern.test(x))) throw Error('Saved swaps could not be read.');
      return result as string[];
    },
    async restore(file: File): Promise<SavedEigenTrade> {
      if (file.size > limit || file.size < 100) throw Error('Choose a Smirk encrypted eigenswap checkpoint.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (new TextDecoder().decode(bytes.subarray(0, 8)) !== 'SMIRKEI1' || bytesToHex(bytes.subarray(8, 40)) !== fp) {
        throw Error('This checkpoint does not belong to the current wallet.');
      }
      return read(bytesToHex(bytes.subarray(40, 56)), bytes);
    },
  };
}
export type EigenCheckpointReader = NonNullable<ReturnType<typeof eigenCheckpointReader>>;
