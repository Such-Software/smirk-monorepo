import assert from 'node:assert/strict';
import { test } from 'node:test';
import { secp256k1 } from '@noble/curves/secp256k1';
import { HDKey } from '@scure/bip32';
import { publicKeyToAddress } from 'viem/accounts';
import { keccak256, recoverTransactionAddress, serializeTransaction, parseTransaction, toHex } from 'viem';
import { ethereumAddress, parseEthereumAccount, reviewEthereumTransfer, signEthereumTransfer } from '../ethereum';

import { readFile } from 'node:fs/promises';
import { bitcoin, eth, grin, initializeWithArtifactDigest } from '@smirk/wasm';
import { generateMnemonicPhrase, isValidMnemonic, mnemonicToSeed } from '../hd';
import { WalletKeystore } from '../keystore';
import { InMemoryStorage } from '../state/platform';

await initializeWithArtifactDigest(await readFile(new URL('../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm', import.meta.url)));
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

test('default creation remains 12 words and refuses unsupported choices', () => {
  assert.equal(generateMnemonicPhrase().split(' ').length, 12);
  assert.throws(() => generateMnemonicPhrase(16 as 12));
  assert.throws(() => ethereumAddress(new Uint8Array(32)));
});

for (const length of [12, 24] as const) test(length + ' words survive keystore restore and match independent ETH signing', async () => {
  const mnemonic = generateMnemonicPhrase(length);
  assert.equal(mnemonic.split(' ').length, length);
  assert.ok(isValidMnemonic(mnemonic));
  const password = crypto.randomUUID();
  const disk = new InMemoryStorage();
  const wallet = new WalletKeystore(disk);
  const first = await wallet.createWallet({ mnemonic, password, iterations: 1000 });
  const original = { ...first.addresses };
  const slatepack = grin.slatepackAddress(mnemonic, 0, 'mainnet');
  await wallet.lock();
  const reopened = await new WalletKeystore(disk).unlock(password);
  assert.deepEqual(reopened.addresses, original);
  assert.equal(grin.slatepackAddress(reopened.mnemonic!, 0, 'mainnet'), slatepack);
  assert.equal(bitcoin.deriveAddress(reopened.mnemonic!, '', 'btc-mainnet', "m/84'/0'/0'/0/0", 'p2wpkh'), original.btc);
  assert.equal(bitcoin.deriveAddress(reopened.mnemonic!, '', 'ltc-mainnet', "m/84'/2'/0'/0/0", 'p2wpkh'), original.ltc);
  const restored = mnemonicToSeed(reopened.mnemonic!);
  const from = ethereumAddress(restored);
  const leaf = HDKey.fromMasterSeed(mnemonicToSeed(mnemonic)).derive("m/44'/60'/0'/0/0");
  const publicKey = secp256k1.ProjectivePoint.fromHex(leaf.publicKey!).toRawBytes(false);
  assert.equal(from, publicKeyToAddress(toHex(publicKey)));
  const account = parseEthereumAccount({ ...raw, address: from, balance: '0xffffffffffffffffff' }, from);
  const review = reviewEthereumTransfer(account, address.toLowerCase(), 2n ** 60n + 1n, 21000n);
  assert.equal(review.unsigned, serializeTransaction(review.transaction));
  const signed = signEthereumTransfer(restored, account, review);
  assert.equal(signed.hash, keccak256(signed.raw));
  assert.equal(await recoverTransactionAddress({ serializedTransaction: signed.raw }), from);
  assert.equal(parseTransaction(signed.raw).value, review.transaction.value);
  assert.throws(() => signEthereumTransfer(restored, { ...account, nonce: 8 }, review));
  assert.throws(() => signEthereumTransfer(restored, { ...account, baseFee: 1n }, review));
  assert.throws(() => signEthereumTransfer(restored, { ...account, balance: 0n }, review));
  assert.throws(() => signEthereumTransfer(restored, account, review, (now + 61) * 1000));
  assert.throws(() => signEthereumTransfer(seed, account, review));
  restored.fill(0);
});

test('WASM rejects changed approval, bad fees, incorrect network, calldata and malformed addresses', () => {
  const account = parseEthereumAccount(raw, address);
  const review = reviewEthereumTransfer(account, ethereumAddress(crypto.getRandomValues(new Uint8Array(64))), 1n, 21000n);
  const tx = review.transaction;
  for (const change of [{ value: 2n }, { nonce: 8 }, { maxFeePerGas: 45n }, { to: address }]) {
    assert.throws(() => eth.sign(seed, { ...tx, ...change }, address, review.unsigned));
  }
  for (const change of [{ chainId: 5 }, { gas: 21001n }, { data: '0x01' }, { maxPriorityFeePerGas: 99n },
    { value: 0n }, { value: 2n ** 256n }, { maxFeePerGas: 2n ** 128n }, { nonce: -1 },
    { to: '0x' + '0'.repeat(40) }, { to: '0xAb' + 'a'.repeat(38) }, { to: '0x123' }]) {
    assert.throws(() => eth.review({ ...tx, ...change } as typeof tx));
  }
});

test('MetaMask HD keyring 16.0.1 first-account reference addresses for public BIP39 zero entropy vectors', () => {
  for (const [count, last, expected] of [
    [12, 'about', '0x9858effd232b4033e47d90003d41ec34ecaeda94'],
    [24, 'art', '0xf278cf59f82edcf871d630f28ecc8056f25c1cdb'],
  ] as const) {
    const phrase = 'abandon '.repeat(count - 1) + last;
    assert.ok(isValidMnemonic(phrase));
    assert.equal(ethereumAddress(mnemonicToSeed(phrase)).toLowerCase(), expected);
  }
});
