import type { UnlockedWallet } from '@smirk/core';
import { ed25519 } from '@noble/curves/ed25519';
import { keccak_256 } from '@noble/hashes/sha3';

export function chain(w: UnlockedWallet, tiny?: 'spendable' | 'fee-only', asset: 'wow' | 'xmr' = 'wow') {
  const P = ed25519.ExtendedPoint,
    G = P.BASE,
    L = ed25519.CURVE.n,
    H = P.fromHex('8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94');
  const le = (b: Uint8Array) =>
    BigInt(
      '0x' +
        [...b]
          .reverse()
          .map((x) => x.toString(16).padStart(2, '0'))
          .join(''),
    );
  const scalar = (n: bigint) =>
    Uint8Array.from(
      n
        .toString(16)
        .padStart(64, '0')
        .match(/../g)!
        .reverse()
        .map((x) => parseInt(x, 16)),
    );
  const hs = (b: Uint8Array) => le(keccak_256(b)) % L,
    amount = tiny === 'spendable' ? 3000n : tiny === 'fee-only' ? 1704n : 1000000000000n;
  // Public view/spend points suffice to create fictional owned outputs. No private key export.
  const outputs = Array.from({ length: tiny ? 1 : 3 }, (_, i) => {
    const r = BigInt(13 + i),
      R = G.multiply(r),
      shared = P.fromHex(w.keys[asset].publicViewKey).multiply(8n * r);
    const offset = hs(new Uint8Array([...shared.toRawBytes(), 0]));
    const mask = hs(new Uint8Array([...new TextEncoder().encode('commitment_mask'), ...scalar(offset)]));
    return {
      tx_hash: (i + 1).toString(16).padStart(64, '0'),
      subaddr_index: { major: 0, minor: 0 },
      amount: amount.toString(),
      public_key: P.fromHex(w.keys[asset].publicSpendKey).add(G.multiply(offset)).toHex(),
      tx_pub_key: R.toHex(),
      index: 0,
      global_index: 1000 + i,
      height: 1,
      rct: G.multiply(mask).add(H.multiply(amount)).toHex(),
      spend_key_images: [],
    };
  });
  const decoys = Array.from({ length: 84 }, (_, i) => ({
    global_index: 9000 + i,
    public_key: G.multiply(BigInt(40 + i)).toHex(),
    rct: G.multiply(BigInt(2 + i))
      .add(H.multiply(amount))
      .toHex(),
  }));
  return { outputs, decoys, total: BigInt(outputs.length) * amount };
}
