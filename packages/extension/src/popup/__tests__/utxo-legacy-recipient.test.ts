import './_chrome-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HDKey } from '@scure/bip32';
import { Address, OutScript, NETWORK, Transaction, p2wpkh, p2tr } from '@scure/btc-signer';
import { base58check, hex } from '@scure/base';
import { sha256 } from '@noble/hashes/sha256';
import { secp256k1 } from '@noble/curves/secp256k1';
import { utxoRecipientOutputBytes, estimateP2wpkhVsize, type UnlockedWallet } from '@smirk/core';
import { signUtxoSessionTransaction } from '../utxo-session-signing';
import { send } from '../send-handler';
const ltc = { bech32: 'ltc', pubKeyHash: 48, scriptHash: 50, wif: 176 };

test('session signing preserves legacy, SegWit and Taproot outputs with conservative fees', () => {
  const codec = base58check(sha256);
  for (const asset of ['btc', 'ltc'] as const) {
    const network = asset === 'btc' ? NETWORK : ltc;
    const privateKey = secp256k1.utils.randomPrivateKey(), chainCode = crypto.getRandomValues(new Uint8Array(32));
    const account = new HDKey({ privateKey, chainCode }), child = account.deriveChild(0).deriveChild(0);
    try {
      const publicKey = child.publicKey!, owner = p2wpkh(publicKey, network).address!;
      const wallet = { addresses: { [asset]: owner }, sessionSecrets: { [asset]: { privateKey, chainCode } } } as unknown as UnlockedWallet;
      const hash = sha256(publicKey).slice(0, 20);
      const recipients = [codec.encode(Uint8Array.of(network.pubKeyHash, ...hash)), codec.encode(Uint8Array.of(network.scriptHash, ...hash)),
        owner, p2tr(publicKey.slice(1), undefined, network).address!];
      for (const recipientAddress of recipients) for (const mode of ['normal', 'sweep', 'memo'] as const) for (const inputCount of [1, 3]) {
        const size = utxoRecipientOutputBytes(asset, recipientAddress); assert(size !== null);
        const memo = mode === 'memo' ? '=:LTC:structural-public-swap-fixture' : undefined;
        const memoBytes = memo ? 11 + new TextEncoder().encode(memo).length : 0;
        const outputs = [size, ...(mode === 'sweep' ? [] : [31]), ...(memoBytes ? [memoBytes] : [])];
        const rate = 7, feeSat = Math.ceil(estimateP2wpkhVsize(inputCount, outputs) * rate);
        const totalIn = 100_000 * inputCount;
        const recipientSat = mode === 'sweep' ? totalIn - feeSat : 50_000;
        const changeSat = mode === 'sweep' ? 0 : totalIn - recipientSat - feeSat;
        const raw = signUtxoSessionTransaction({ wallet, asset, inputs: Array.from({ length: inputCount }, (_, index) => ({ txid: '00'.repeat(32), vout: index, value: 100_000,
          masterPath: `m/84'/${asset === 'btc' ? 0 : 2}'/0'/0/0` })), recipientAddress, recipientSat, changeAddress: owner,
          changeSat, feeSat, ...(memo ? { opReturnMemo: memo } : {}) });
        const tx = Transaction.fromRaw(hex.decode(raw), { allowUnknownOutputs: Boolean(memo) });
        const expected = OutScript.encode(Address(network).decode(recipientAddress));
        assert.deepEqual(tx.getOutput(0).script, expected); assert.equal(tx.getOutput(0).amount, BigInt(recipientSat));
        assert.equal(expected.length + 9, size);
        let totalOut = 0n; for (let index = 0; index < tx.outputsLength; index++) totalOut += tx.getOutput(index).amount!;
        assert.equal(BigInt(totalIn) - totalOut, BigInt(feeSat)); assert(feeSat >= Math.ceil(tx.vsize * rate));
        assert.equal(tx.getInput(0).finalScriptWitness?.length, 2);
      }
    } finally { child.wipePrivateData(); account.wipePrivateData(); privateKey.fill(0); chainCode.fill(0); }
  }
});


test('invalid restored recipients and nonfinite rates refuse before wallet custody', async () => {
  const unavailableWallet = {} as UnlockedWallet;
  for (const asset of ['btc', 'ltc'] as const) {
    const request = { fromAssetId: asset, amountAtomic: 10_000n, toAddress: 'invalid-recipient', feeRateSatPerVb: 2, sweep: false };
    const invalid = await send(unavailableWallet, request);
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.match(invalid.error, /valid .* address/);
    for (const rate of [NaN, Infinity, -1, 0]) {
      const result = await send(unavailableWallet, { ...request, toAddress: asset === 'btc'
        ? '1BoatSLRHtKNngkdXEeobR76b53LETtpyT' : 'ltc1q7r4kygvluu4q8syms7kvxyl35e3aehgquatz2e', feeRateSatPerVb: rate });
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /finite and positive/);
    }
  }
});
