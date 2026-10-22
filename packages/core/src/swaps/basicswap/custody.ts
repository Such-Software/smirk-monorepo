import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { secp256k1 } from '@noble/curves/secp256k1';
import type { UnlockedWallet, WalletKeystore } from '../../keystore';
import type { StoreAdmission } from './indexeddb';

const text = (value: string): Uint8Array => new TextEncoder().encode(value);

/** Experimental, unfunded regtest authority. No background or grace-cache keys. */
export class BasicSwapCustody implements StoreAdmission {
  readonly signal: AbortSignal;
  private readonly scopeBytes: Uint8Array;
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly storageKey: Uint8Array;
  private readonly messagingKey: Uint8Array;
  private readonly controller = new AbortController();
  private readonly walletSignal: AbortSignal;
  private readonly revoke = (): void => this.close();

  constructor(
    private readonly keystore: WalletKeystore,
    private readonly wallet: UnlockedWallet,
    options: { enabled?: boolean; network: 'regtest' },
  ) {
    if (options.enabled !== true) throw new Error('Experimental BasicSwap custody is disabled.');
    if (options.network !== 'regtest') throw new Error('BasicSwap custody is limited to unfunded regtest sessions.');
    keystore.assertUnlockedWallet(wallet);
    if (!wallet.seed || wallet.seed.length !== 64 || !wallet.mnemonic) {
      throw new Error('BasicSwap requires a fresh password unlock.');
    }
    if (!/^[0-9a-f]{64}$/.test(wallet.fingerprint)) throw new Error('Invalid wallet fingerprint.');
    this.walletSignal = keystore.captureSessionSignal(wallet);
    this.signal = this.controller.signal;
    this.scopeBytes = sha256(text(`smirk-basicswap-scope-v1\0${wallet.fingerprint}\0${options.network}`));
    const derive = (purpose: string): Uint8Array => hkdf(
      sha256, wallet.seed!, this.scopeBytes, text(`smirk-basicswap-custody-v1\0${purpose}`), 32,
    );
    this.storageKey = derive('checkpoint');
    let messaging: Uint8Array | undefined;
    for (let counter = 0; counter < 128; counter += 1) {
      const candidate = derive(`messaging/${counter}`);
      if (secp256k1.utils.isValidPrivateKey(candidate)) { messaging = candidate; break; }
      candidate.fill(0);
    }
    if (!messaging) {
      this.storageKey.fill(0);
      throw new Error('BasicSwap messaging key derivation failed.');
    }
    this.messagingKey = messaging;
    this.walletSignal.addEventListener('abort', this.revoke, { once: true });
    this.assertCurrent();
    this.watchExpiry();
  }

  get scope(): Uint8Array { return this.scopeBytes.slice(); }

  private watchExpiry(): void {
    const expiry = this.wallet.sessionExpiresAtMs;
    if (expiry === undefined) return;
    this.expiryTimer = setTimeout(() => {
      try { this.assertCurrent(); this.watchExpiry(); } catch { this.close(); }
    }, Math.min(Math.max(0, expiry - Date.now()), 2_147_483_647));
  }

  assertCurrent(): void {
    try {
      this.keystore.assertUnlockedWallet(this.wallet);
      if (this.signal.aborted || this.walletSignal.aborted) throw new Error('BasicSwap custody was revoked.');
    } catch {
      this.close();
      throw new Error('BasicSwap requires the original unlocked wallet session.');
    }
  }

  /** Borrow buffers for synchronous import into revocable Rust custody only. */
  useKeys(operation: (storageKey: Uint8Array, messagingKey: Uint8Array) => undefined): void {
    this.assertCurrent();
    try {
      const result: unknown = operation(this.storageKey, this.messagingKey);
      if (result !== undefined) throw new Error('BasicSwap key access must be synchronous and return no value.');
      this.assertCurrent();
    } catch (error) { this.close(); throw error; }
  }

  close(): void {
    if (this.signal.aborted) return;
    clearTimeout(this.expiryTimer);
    this.storageKey.fill(0);
    this.messagingKey.fill(0);
    this.walletSignal.removeEventListener('abort', this.revoke);
    this.controller.abort();
  }
}
