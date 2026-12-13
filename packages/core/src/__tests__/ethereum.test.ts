import assert from 'node:assert/strict';
import { test } from 'node:test';
import { secp256k1 } from '@noble/curves/secp256k1';
import { HDKey } from '@scure/bip32';
import { publicKeyToAddress } from 'viem/accounts';
import { parseTransaction, toHex } from 'viem';
import { ethereumAddress, parseEthereumAccount, reviewEthereumTransfer } from '../ethereum';

const seed = crypto.getRandomValues(new Uint8Array(64));
const address = ethereumAddress(seed);
const now = Math.floor(Date.now() / 1000);
const raw = { chain_id: 1, address, timestamp: now, block: 420, balance: '0x20000000000001',
  base_fee: '0x10', priority_fee: '0x2', nonce: 7 };

test('Ethereum restore matches the first standard account', () => {
  const leaf = HDKey.fromMasterSeed(seed).derive("m/44'/60'/0'/0/0");
  const point = leaf.publicKey!;
  assert.equal(ethereumAddress(seed.slice()), address);
  const uncompressed = secp256k1.ProjectivePoint.fromHex(point).toRawBytes(false);
  assert.equal(address, publicKeyToAddress(toHex(uncompressed)));
});
test('rejects wrong network, wallet, stale block and invalid quantities', () => {
  for (const fault of [{chain_id: 5}, {address: ''}, {timestamp: now - 181}, {balance: '0x00'}, {balance: null}]) {
    assert.throws(() => parseEthereumAccount({ ...raw, ...fault }, address));
  }
  assert.equal(parseEthereumAccount({ ...raw, balance:'0x0', nonce:null },address).balance,0n);
});
test('unsigned transfer preserves wei above 2^53 and caps the fee before review', () => {
  const account = parseEthereumAccount(raw,address);
  assert.equal(account.balance, 9007199254740993n);
  const limit = 34n * 21000n;
  const to = ethereumAddress(crypto.getRandomValues(new Uint8Array(64)));
  const review = reviewEthereumTransfer(account, to, account.balance - limit, 21000n);
  const decoded = parseTransaction(review.unsigned);
  assert.equal(decoded.nonce, 7);
  assert.equal(decoded.chainId, 1);
  assert.equal(decoded.value, account.balance - limit);
  assert.equal(review.networkFeeLimit, limit);
  assert.throws(() => reviewEthereumTransfer(account, to, account.balance - limit + 1n, 21000n));
  assert.throws(() => reviewEthereumTransfer({ ...account, nonce:null },to,1n,21000n));
  assert.throws(() => reviewEthereumTransfer(account,to,1n,21001n));
});
