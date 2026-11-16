/** Prior e50114e3 raw-mnemonic reader, retained for downgrade compatibility tests. */
import {deriveKeyFromPassword,hexToBytes,decrypt,randomBytes,encrypt,bytesToHex,PBKDF2_ITERATIONS} from '../../crypto';
import {mnemonicToSeed,deriveAllKeys,isValidMnemonic,computeSeedFingerprint} from '../../hd';
import {deriveAddresses,InvalidPasswordError,type EncryptedKeystore,type UnlockedWallet} from '../../keystore';
const KEYSTORE_VERSION=1;
export async function priorV1UnlockKeystore(
  keystore: EncryptedKeystore,
  password: string,
): Promise<UnlockedWallet> {
  if (keystore.version !== KEYSTORE_VERSION) {
    throw new Error(`Unsupported keystore version ${keystore.version}`);
  }

  const salt = hexToBytes(keystore.salt);
  const key = await deriveKeyFromPassword(password, salt, keystore.iterations);
  try {
    let mnemonicBytes: Uint8Array;
    try {
      mnemonicBytes = decrypt(hexToBytes(keystore.encryptedMnemonic), key);
    } catch {
      // The AEAD tag check failed: wrong password (or tampered
      // ciphertext). Constant-time inside `decrypt`; we don't
      // distinguish the two cases.
      throw new InvalidPasswordError();
    }
    try {
      const mnemonic = new TextDecoder().decode(mnemonicBytes);
      const seed = mnemonicToSeed(mnemonic);
      const keys = deriveAllKeys(mnemonic, '', 3);
      const addresses = deriveAddresses(keys);
      return {
        mnemonic,
        seed,
        keys,
        addresses,
        fingerprint: keystore.fingerprint,
      };
    } finally {
      mnemonicBytes.fill(0);
    }
  } finally {
    key.fill(0);
  }
}

export async function priorV1CreateKeystore(
  mnemonic: string,
  password: string,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<EncryptedKeystore> {
  if (!isValidMnemonic(mnemonic)) {
    throw new Error('Invalid mnemonic');
  }
  if (!password) {
    throw new Error('Password must be non-empty');
  }

  const salt = randomBytes(16);
  const key = await deriveKeyFromPassword(password, salt, iterations);
  try {
    const mnemonicBytes = new TextEncoder().encode(mnemonic);
    const ciphertext = encrypt(mnemonicBytes, key);
    return {
      version: KEYSTORE_VERSION,
      encryptedMnemonic: bytesToHex(ciphertext),
      salt: bytesToHex(salt),
      iterations,
      fingerprint: computeSeedFingerprint(mnemonic),
      createdAt: Date.now(),
    };
  } finally {
    key.fill(0);
  }
}
