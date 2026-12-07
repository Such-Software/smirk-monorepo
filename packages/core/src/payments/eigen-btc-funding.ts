import { Transaction, p2wpkh } from '@scure/btc-signer';
import { secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import type { UtxoAddressRef, UtxoEntry } from '../chain/types';
import { deriveBip84KeyAt } from '../hd';
import type { UnlockedWallet } from '../keystore';
import { bip84MasterPath, parseBip84MasterPath } from '../utxo-addressbook';
import {
  assertUtxoSpendLease,
  validateLtcSpendPlan,
  validateSignedProtocolLtcPlan,
  type LtcSpendLease,
} from './utxo-spend-ledger';

function need(condition: unknown, reason: string): asserts condition {
  if (!condition) throw Error(reason);
}
function leafPosition(path: string) {
  const p = parseBip84MasterPath(path);
  need(
    p && p.index < 0x80000000 && path === bip84MasterPath('btc', p.change, p.index),
    'Input path belongs to a different Bitcoin account.',
  );
  return p;
}
export type EigenBitcoinCoin = Readonly<{
  txid: string;
  vout: number;
  value: number;
  path: string;
  script: string;
}>;
export function eigenBitcoinCoins(
  accountXpub: string,
  refs: readonly UtxoAddressRef[],
  rows: readonly UtxoEntry[],
  held: ReadonlySet<string>,
) {
  const paths = new Map<string, { path: string; script: string }>();
  for (const ref of refs) {
    const p = leafPosition(ref.masterPath);
    const payment = p2wpkh(deriveBip84KeyAt(accountXpub, p.change, p.index).publicKey);
    need(payment.address === ref.address && !paths.has(ref.address), 'Bitcoin address discovery changed.');
    paths.set(ref.address, { path: ref.masterPath, script: bytesToHex(payment.script) });
  }
  const coins: EigenBitcoinCoin[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const outpoint = row.txid + ':' + row.vout;
    need(
      !seen.has(outpoint) &&
        /^[0-9a-f]{64}$/.test(row.txid) &&
        Number.isSafeInteger(row.vout) &&
        row.vout >= 0 &&
        row.vout <= 0xffffffff,
      'Invalid or duplicate Bitcoin outpoint.',
    );
    seen.add(outpoint);
    if (!Number.isSafeInteger(row.height) || row.height <= 0 || held.has(outpoint)) continue;
    const owner = paths.get(row.address ?? '');
    need(
      owner &&
        row.masterPath === owner.path &&
        Number.isSafeInteger(row.value) &&
        row.value > 0 &&
        row.value <= 2100000000000000,
      'The Bitcoin input could not be matched to the wallet.',
    );
    coins.push(Object.freeze({ txid: row.txid, vout: row.vout, value: row.value, ...owner }));
  }
  return coins.sort((a, b) => b.value - a.value || a.txid.localeCompare(b.txid) || a.vout - b.vout);
}
export async function readEigenBitcoinCoins(
  wallet: UnlockedWallet,
  lease: LtcSpendLease,
  refs: UtxoAddressRef[] | undefined,
) {
  assertUtxoSpendLease(lease, wallet, 'btc');
  need(lease.mode === 'ledger', 'Enable wallet-wide Bitcoin input reservations before funding a swap.');
  const primary = { address: wallet.addresses.btc, masterPath: bip84MasterPath('btc', 0, 0) };
  const listed = refs
    ? await lease.provider.listOutputsMulti(refs)
    : await lease.provider.listOutputs(primary.address);
  lease.assertCurrent();
  need(
    !listed.error && listed.data?.asset === 'btc' && (refs || listed.data.address === primary.address),
    'Bitcoin funding inputs are unavailable.',
  );
  const rows = refs ? listed.data.utxos : listed.data.utxos.map((row) => ({ ...row, ...primary }));
  const xpub = wallet.keys.btc?.accountXpub;
  need(xpub, 'Unlock the Bitcoin account to check funding inputs.');
  return eigenBitcoinCoins(xpub, refs ?? [primary], rows, lease.excludedInputs());
}
export interface EigenBitcoinTerms {
  swapId: string;
  makerKey: string;
  takerKey: string;
  principal: number;
  fee: number;
  maximumFee: number;
  tipHeight: number;
  returnPath: string;
}
export function planEigenBitcoinLock(
  xpub: string,
  available: readonly EigenBitcoinCoin[],
  terms: EigenBitcoinTerms,
) {
  const { principal, fee, maximumFee, tipHeight, swapId, makerKey, takerKey } = terms;
  need(
    [principal, fee, maximumFee, tipHeight].every((n) => Number.isSafeInteger(n) && n > 0) &&
      fee <= maximumFee &&
      tipHeight < 500000000,
    'Invalid Bitcoin funding terms.',
  );
  const selected: EigenBitcoinCoin[] = [];
  let total = 0;
  for (const coin of available) {
    selected.push(coin);
    total += coin.value;
    const remaining = total - principal - fee;
    if (remaining === 0 || remaining >= 294) break;
  }
  need(
    selected.length <= 25 && Number.isSafeInteger(total) && total >= principal + fee,
    'Insufficient confirmed Bitcoin inputs within the swap input limit.',
  );
  const change = total - principal - fee;
  need(change === 0 || change >= 294, 'Bitcoin change would be below the wallet dust limit.');
  const ret = leafPosition(terms.returnPath);
  const returnScript = bytesToHex(p2wpkh(deriveBip84KeyAt(xpub, ret.change, ret.index).publicKey).script);
  const shared = '0020' + bytesToHex(sha256(hexToBytes('21' + makerKey + 'ad21' + takerKey + 'ac')));
  const plan = validateLtcSpendPlan({
    asset: 'btc',
    schema: 1,
    version: 2,
    lockTime: tipHeight,
    eigenLock: { swapId, makerKey, takerKey, returnScript },
    inputs: selected.map((i) => ({
      txid: i.txid,
      vout: i.vout,
      valueAtoms: String(i.value),
      ownerScript: i.script,
      sequence: 0xfffffffd,
    })),
    outputs: [
      { script: shared, valueAtoms: String(principal) },
      ...(change ? [{ script: returnScript, valueAtoms: String(change) }] : []),
    ],
    amountAtoms: String(principal),
    feeAtoms: String(fee),
    feeRate: fee / (11 + 68 * selected.length + 43 + (change ? 31 : 0)),
  });
  return { plan, paths: selected.map((c) => c.path) };
}
/** Reserve inputs during setup. The caller submits only after checking the negotiated recovery graph. */
export async function reserveEigenBitcoinLock(
  wallet: UnlockedWallet,
  lease: LtcSpendLease,
  refs: UtxoAddressRef[] | undefined,
  terms: EigenBitcoinTerms,
) {
  const coins = await readEigenBitcoinCoins(wallet, lease, refs);
  need(
    (refs ?? [{ masterPath: bip84MasterPath('btc', 0, 0) }]).some(
      (ref) => ref.masterPath === terms.returnPath,
    ),
    'The refund path is outside the wallet address book.',
  );
  const { plan, paths } = planEigenBitcoinLock(wallet.keys.btc!.accountXpub!, coins, terms);
  const build = () => {
    const tx = new Transaction({ version: 2, lockTime: plan.lockTime, allowUnknownOutputs: true });
    for (const input of plan.inputs)
      tx.addInput({
        txid: input.txid,
        index: input.vout,
        sequence: input.sequence,
        witnessUtxo: { script: hexToBytes(input.ownerScript), amount: BigInt(input.valueAtoms) },
      });
    for (const out of plan.outputs)
      tx.addOutput({ script: hexToBytes(out.script), amount: BigInt(out.valueAtoms) });
    return tx;
  };
  const unsigned = build().toBytes(true, false);
  const lockHash = sha256(sha256(unsigned));
  const txid = bytesToHex(lockHash.slice().reverse());
  const tag = sha256(new TextEncoder().encode('eigenwallet/utxo-ownership/v1'));
  const identity = plan.eigenLock!;
  const challenge = sha256(
    concatBytes(
      tag,
      tag,
      hexToBytes(identity.swapId),
      hexToBytes(identity.makerKey),
      hexToBytes(identity.takerKey),
      lockHash,
    ),
  );
  const operation = await lease.reserve(plan);
  let active = true;
  function withInput<T>(i: number, work: (secret: Uint8Array, publicKey: Uint8Array) => T) {
    assertUtxoSpendLease(lease, wallet, 'btc');
    lease.assertCurrent();
    need(active && wallet.seed, 'Unlock the wallet and reserve these Bitcoin inputs again.');
    const p = leafPosition(paths[i]!),
      leaf = deriveBip84KeyAt(wallet.seed, p.change, p.index, 0);
    try {
      need(
        leaf.privateKey && bytesToHex(p2wpkh(leaf.publicKey).script) === plan.inputs[i]!.ownerScript,
        'Input signing key differs from the reserved script.',
      );
      return work(leaf.privateKey, leaf.publicKey);
    } finally {
      leaf.privateKey?.fill(0);
    }
  }
  return {
    plan,
    txid,
    unsignedTx: bytesToHex(unsigned),
    async releaseBeforeIntent() {
      active = false;
      await operation.releaseBeforeIntent();
    },
    ownershipProofs() {
      return paths.map((_, i) =>
        withInput(i, (key, publicKey) => ({
          publicKey: bytesToHex(publicKey),
          signature: bytesToHex(
            secp256k1.sign(challenge, key, { lowS: true, prehash: false }).toDERRawBytes(),
          ),
        })),
      );
    },
    async submitReviewedLock(
      expectedTxid: string,
      persistRecovery: (wire: string, txid: string) => Promise<void>,
    ) {
      need(txid === expectedTxid, 'The negotiated transaction differs from the reserved transaction.');
      const tx = build();
      for (let i = 0; i < paths.length; i++)
        withInput(i, (key) => need(tx.signIdx(key, i), 'Bitcoin input signing failed.'));
      tx.finalize();
      const wire = bytesToHex(tx.extract());
      validateSignedProtocolLtcPlan(plan, wire, expectedTxid);
      active = false;
      lease.assertCurrent();
      return operation.submit(wire, persistRecovery);
    },
  };
}
