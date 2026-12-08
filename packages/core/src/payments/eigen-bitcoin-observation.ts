import { Transaction } from '@scure/btc-signer';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { smirkBackendBinding } from '../chain/smirk-backend';
import { chainProviders, utxoProviderGeneration } from '../chain/registry';
import type { ConfirmedBitcoinTransaction } from '../api/wallet-utxo';

const hash256 = (bytes: Uint8Array) => sha256(sha256(bytes));
const hashPattern = /^[0-9a-f]{64}$/;
const refuse = (): never => { throw Error('Bitcoin transaction inclusion could not be verified.'); };

/** Verify an observed spender against the separately selected block and saved funding outpoint. */
export function verifyEigenBitcoinSpend(
  proof: ConfirmedBitcoinTransaction,
  expected: {txid:string; height:number; blockHash:string; fundingTxid:string; vout:number},
): {inputIndex:number} {
  if (!proof || !hashPattern.test(expected.txid) || !hashPattern.test(expected.blockHash) ||
      !hashPattern.test(expected.fundingTxid) || !Number.isSafeInteger(expected.vout) ||
      expected.vout < 0 || expected.vout > 0xffffffff || !Number.isSafeInteger(expected.height) ||
      expected.height < 1 || proof.height !== expected.height || !/^[0-9a-f]{160}$/.test(proof.header) ||
      !Number.isSafeInteger(proof.position) || proof.position < 0 || proof.position > 0xffffffff ||
      !Array.isArray(proof.merkle) || proof.merkle.length > 32 ||
      typeof proof.raw !== 'string' || proof.raw.length > 8_000_000) return refuse();
  const header = hexToBytes(proof.header);
  if (bytesToHex(hash256(header).reverse()) !== expected.blockHash) return refuse();
  const tx = Transaction.fromRaw(hexToBytes(proof.raw), {allowUnknownInputs:true, allowUnknownOutputs:true});
  if (tx.id !== expected.txid) return refuse();
  let current = hexToBytes(tx.id).reverse();
  let position = proof.position;
  for (const sibling of proof.merkle) {
    if (typeof sibling !== 'string' || !hashPattern.test(sibling)) return refuse();
    const other = hexToBytes(sibling).reverse();
    current = hash256(position % 2 ? concatBytes(other,current) : concatBytes(current,other));
    position = Math.floor(position / 2);
  }
  if (position || bytesToHex(current) !== bytesToHex(header.subarray(36,68))) return refuse();
  for (let index=0; index<tx.inputsLength; index++) {
    const input=tx.getInput(index);
    if (input.index === expected.vout && input.txid && bytesToHex(input.txid) === expected.fundingTxid)
      return {inputIndex:index};
  }
  return refuse();
}

/** Read using the active wallet backend, retaining its routing epoch through validation. */
export async function readEigenBitcoinSpend(
  expected: Parameters<typeof verifyEigenBitcoinSpend>[1], signal: AbortSignal, assertWalletCurrent: () => void,
) {
  const provider = chainProviders.utxo('btc');
  const epoch = utxoProviderGeneration(chainProviders,'btc');
  const binding = smirkBackendBinding(provider);
  if (!binding || binding.asset !== 'btc' || epoch === undefined ||
      binding.client.getWalletApiStyle() !== 'namespaced') return refuse();
  const client = binding.client;
  const generation = client.getBackendGeneration();
  const assertCurrent = () => {
    assertWalletCurrent();
    if (signal.aborted || epoch !== utxoProviderGeneration(chainProviders,'btc') ||
        client.getBackendGeneration() !== generation) return refuse();
  };
  assertCurrent();
  const reply = await client.getConfirmedBitcoinTransaction(expected.txid,expected.height,{
    signal,assertCurrent,timeoutMs:10000,maxResponseBytes:8_004_096,
  });
  assertCurrent();
  if (reply.status !== 200 || reply.error || !reply.data) return refuse();
  // SegWit witnesses are outside the txid Merkle tree. The engine must independently
  // verify any signature from the supplied wire before using it to extract a secret.
  return { ...verifyEigenBitcoinSpend(reply.data,expected), raw:reply.data.raw };
}
