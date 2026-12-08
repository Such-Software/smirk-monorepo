import { deriveBip84KeyAt } from '@smirk/core';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { TEST_NETWORK, Transaction, p2wpkh } from '@scure/btc-signer';

export interface FundingRequest {
  action: 'ownership' | 'sign-lock';
  id: string;
  makerKey: string;
  takerKey: string;
  unsignedTx: string;
  prevouts: {value: string; script: string}[];
  refundScript: string;
}

function requireTerms(condition: unknown): asserts condition {
  if (!condition) throw Error('The Bitcoin funding request differs from the approved order.');
}

export function privateChainPublicKey(seed: Uint8Array): string {
  const key = deriveBip84KeyAt(seed, 0, 0, 1);
  try { return bytesToHex(key.publicKey); }
  finally { key.privateKey?.fill(0); }
}

export function privateChainBitcoinAddress(publicKey: string): string {
  return p2wpkh(hexToBytes(publicKey), {...TEST_NETWORK, bech32: 'bcrt'}).address!;
}

export function approvedFundingSigner(unlockedSeed: () => Uint8Array, ids: readonly string[], principal: string, cap: string) {
  requireTerms(ids.length === 3 && new Set(ids).size === 3 && ids.every(id => /^[a-f0-9]{32}$/.test(id)));
  const approvedIds = new Set(ids);
  const ordinals = (value: string) => {
    requireTerms(typeof value === 'string' && /^[1-9][0-9]{0,15}$/.test(value));
    return BigInt(value);
  };
  const amount = ordinals(principal), maximumFee = ordinals(cap);
  const setups = new Map<string,string>();
  let signed: string | undefined;
  return (r: FundingRequest): string => {
    requireTerms(approvedIds.has(r.id) && (r.action === 'ownership' || r.action === 'sign-lock'));
    requireTerms(typeof r.unsignedTx === 'string' && r.unsignedTx.length <= 16000 && /^(?:[a-f0-9]{2})+$/.test(r.unsignedTx));
    const raw = hexToBytes(r.unsignedTx);
    const tx = Transaction.fromRaw(raw, { allowUnknownOutputs: true });
    requireTerms(tx.version === 2 && tx.lockTime > 0 && tx.lockTime < 500000000 && tx.inputsLength > 0 && tx.inputsLength <= 25);
    requireTerms(tx.outputsLength >= 1 && tx.outputsLength <= 2 && bytesToHex(tx.toBytes(true, false)) === r.unsignedTx);
    const validKey = (key: string) => /^(02|03)[a-f0-9]{64}$/.test(key) && secp256k1.utils.isValidPublicKey(hexToBytes(key));
    requireTerms(validKey(r.makerKey) && validKey(r.takerKey) && r.makerKey !== r.takerKey);
    const witnessScript = hexToBytes('21' + r.makerKey + 'ad21' + r.takerKey + 'ac');
    const lock = tx.getOutput(0);
    requireTerms(lock.amount === amount && bytesToHex(lock.script!) === '0020' + bytesToHex(sha256(witnessScript)));
    const leaf = deriveBip84KeyAt(unlockedSeed(), 0, 0, 1);
    try {
      requireTerms(leaf.privateKey);
      const script = p2wpkh(leaf.publicKey).script;
      const owner = bytesToHex(script);
      requireTerms(r.refundScript === owner && Array.isArray(r.prevouts) && r.prevouts.length === tx.inputsLength);
      let fee = -amount;
      if (tx.outputsLength === 2) {
        const change = tx.getOutput(1);
        requireTerms(change.amount && change.amount > 0n && bytesToHex(change.script!) === owner);
        fee -= change.amount;
      }
      const seen = new Set<string>();
      for (let i = 0; i < tx.inputsLength; ++i) {
        const input = tx.getInput(i), prev = r.prevouts[i]!;
        const outpoint = bytesToHex(input.txid!) + '/' + input.index;
        requireTerms(input.sequence === 0xfffffffd && !input.finalScriptSig?.length && !input.finalScriptWitness?.length && !seen.has(outpoint) && prev.script === owner);
        seen.add(outpoint);
        const value = ordinals(prev.value);
        fee += value;
        tx.updateInput(i, { witnessUtxo: { amount: value, script } });
      }
      requireTerms(fee > 0n && fee <= maximumFee);
      const tag = sha256(new TextEncoder().encode('eigenwallet/utxo-ownership/v1'));
      const challenge = sha256(concatBytes(tag, tag, hexToBytes(r.id), hexToBytes(r.makerKey), hexToBytes(r.takerKey), sha256(sha256(raw))));
      const identity = bytesToHex(challenge) + '/' + r.prevouts.map(p => p.value).join('/');
      requireTerms(signed === undefined || signed === identity);
      if (r.action === 'ownership') {
        requireTerms(!setups.has(r.id) || setups.get(r.id) === identity);
        setups.set(r.id, identity);
        return bytesToHex(secp256k1.sign(challenge, leaf.privateKey, {lowS:true, prehash:false}).toDERRawBytes());
      }
      requireTerms(setups.get(r.id) === identity);
      requireTerms(tx.sign(leaf.privateKey) === tx.inputsLength);
      tx.finalize();
      const wire = bytesToHex(tx.extract());
      signed = identity;
      return wire;
    } finally { leaf.privateKey?.fill(0); }
  };
}
