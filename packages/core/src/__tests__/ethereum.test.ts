import assert from 'node:assert/strict';
import { test } from 'node:test';
import { secp256k1 } from '@noble/curves/secp256k1';
import { HDKey } from '@scure/bip32';
import { publicKeyToAddress } from 'viem/accounts';
import { decodeFunctionData, erc20Abi, keccak256, recoverTransactionAddress, serializeTransaction, parseTransaction, toHex } from 'viem';
import { ethereumAddress, parseEthereumAccount, reviewEthereumTransfer, signEthereumTransfer } from '../ethereum';

import { ethereumPayments, formatEth, parseEth } from '../ethereum-payment';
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


function outboxFixture() {
  const storage = new InMemoryStorage();
  const to = ethereumAddress(crypto.getRandomValues(new Uint8Array(64)));
  const sent: {raw: string; hash: string}[] = [];
  const state = { estimate:{} as Record<string, unknown>, lookup:null as object|null, active:true, account:{...raw}, stage:'unknown', fee:'0x5208', lose:false, wrong:false, unavailable:false };
  function open() {
    return ethereumPayments({
      seed, storage, current() { if (!state.active) throw Error('locked'); },
      async post(action, body) {
        if (action === 'estimate') return {...body, gas:21000, account:state.account, ...state.estimate};
        if (action === 'broadcast') {
          const packet = body as {raw:string; hash:string};
          sent.push(packet);
          if (state.lose) throw Error('timeout');
          return {hash:packet.hash};
        }
        state.lookup = body;
        if (state.unavailable) throw Error('receipt unavailable');
        const mined = ['included','reverted','finalized','failed'].includes(state.stage);
        return {hash:state.wrong ? 'wrong' : sent[0]!.hash, stage:state.stage,
          fee:mined ? state.fee : null, block:mined ? 444 : null};
      },
    });
  }
  return {open, storage, sent, state, to};
}

test('ETH input is exact to one wei, never rounded', () => {
  for (const value of [1n, 10n ** 18n, 10n ** 22n + 1n]) assert.equal(parseEth(formatEth(value)),value);
  for (const text of ['0', '-1', '1e5', '0.0000000000000000001', '00.1', '1.', '1,2']) assert.throws(() => parseEth(text));
});

test('lost relay survives restart encrypted and resends identical bytes only by explicit retry', async () => {
  const {open,storage,sent,state,to} = outboxFixture();
  const review = await open().review(to, '0.001');
  state.lose = true;
  state.account.base_fee = '0x11';
  await assert.rejects(open().send(review), /timeout/);
  const saved = (await open().resume())!;
  assert.equal('raw' in saved,false);
  const disk = JSON.stringify(await storage.get(open().slot));
  for (const value of [to, saved.hash, sent[0]!.raw, saved.amount]) assert.ok(!disk.includes(value));
  await assert.rejects(open().send(review));
  await assert.rejects(open().acknowledge(saved));
  assert.equal(sent.length,1);
  state.lose = false;
  await open().retry(saved.hash);
  assert.equal(sent.length,2);
  assert.ok(sent[0]!.raw === sent[1]!.raw);
  assert.equal(parseTransaction(sent[1]!.raw as `0x${string}`).maxFeePerGas,review.transaction.maxFeePerGas);
  state.stage = 'finalized';
  assert.equal((await open().status(saved.hash)).fee, formatEth(21000n));
  await open().acknowledge(await open().status(saved.hash));
  assert.equal(await open().resume(),null);
});


test('unverified ETH blocks every asset across restarts until the same result is acknowledged', async () => {
  const {open,state,to,sent} = outboxFixture();
  const review = await open().review(to,'0.00001');
  state.lose = true;
  await assert.rejects(open().send(review), /timeout/);
  const saved = (await open().resume())!;
  for (const stage of ['unknown','pending','nonce_used','receipt_missing']) {
    state.stage = stage;
    const result = await open().status(saved.hash);
    assert.equal(result.stage,stage);
    await assert.rejects(open().acknowledge(result), /Not finalized/);
    for (const asset of [undefined,'USDT','USDC','DAI'] as const) {
      await assert.rejects(open().review(to,'0.001',asset), /previous transfer/);
    }
  }
  state.stage = 'finalized';
  const result = await open().status(saved.hash);
  state.unavailable = true;
  await assert.rejects(open().status(saved.hash), /receipt unavailable/);
  await assert.rejects(open().retry(saved.hash), /receipt unavailable/);
  await assert.rejects(open().acknowledge(result), /receipt unavailable/);
  assert.deepEqual(await open().resume(),saved);
  state.unavailable = false;
  await open().acknowledge(result);
  assert.equal(await open().resume(),null);
  assert.equal(sent.length,1);
});

test('retry rechecks receipt, including finality reached during confirmation', async () => {
  const {open,sent,state,to} = outboxFixture();
  const saved = await open().send(await open().review(to,'0.001'));
  const {hash} = saved;
  assert.equal((await open().status(hash)).stage,'unknown');
  for (const stage of ['pending','included','reverted','finalized','failed','nonce_used','receipt_missing','invalid']) {
    state.stage = stage;
    if (stage === 'invalid') {
      await assert.rejects(open().retry(hash), /Invalid ETH receipt/);
      continue;
    }
    const displayed = await open().retry(hash);
    assert.equal(displayed.stage,stage);
    if (!['finalized','failed'].includes(stage)) {
      await assert.rejects(open().acknowledge(displayed), /Not finalized/);
    }
  }
  state.stage = 'finalized';
  const final = await open().status(hash);
  state.wrong = true;
  await assert.rejects(open().acknowledge(final), /Invalid ETH receipt/);
  assert.equal((await open().resume())?.hash,hash);
  assert.equal(sent.length,1);
});

test('changed account, expired authority or missing durable write stops preflight', async () => {
  for (const fault of [{nonce:8},{balance:'0x0'},{base_fee:'0x23'},{timestamp:now-61}]) {
    const {open,sent,state,to} = outboxFixture();
    const review = await open().review(to,'0.001');
    Object.assign(state.account,fault);
    await assert.rejects(open().send(review));
    assert.equal(sent.length,0);
  }
  const {open,sent,state,to,storage} = outboxFixture();
  const payments = open();
  const review = await payments.review(to,'0.001');
  state.active = false;
  await assert.rejects(payments.send(review));
  state.active = true;
  await storage.set(payments.slot, 'broken');
  await assert.rejects(payments.send(review));
  await storage.remove(payments.slot);
  storage.set = async () => {};
  await assert.rejects(payments.send(review));
  assert.equal(sent.length,0);
});

const contracts = {
  USDC: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  USDT: '0xdac17f958d2ee523a2206206994597c13d831ec7',
  DAI: '0x6b175474e89094c44da98b954eedeac495271d0f',
};

for (const token of ['USDC','USDT','DAI'] as const) test(token + ' signs the exact transfer, pays fees in ETH and preserves recovery', async () => {
  const {open,state,sent,to} = outboxFixture();
  const text = token === 'DAI' ? '1.000000000000000001' : '1.000001';
  const units = token === 'DAI' ? 1000000000000000001n : 1000001n;
  assert.equal(parseEth(text,token),units);
  assert.throws(() => parseEth(text + '0',token));
  assert.equal(formatEth(units,token),text);
  state.estimate = {gas:80000, token_balance:toHex(units)};
  state.account.balance = toHex(34n * 80000n);
  const approval = await open().review(to,text,token);
  assert.equal(approval.networkFeeLimit,34n * 80000n);
  const other = token === 'USDT' ? 'DAI' : 'USDT';
  assert.throws(() => eth.sign(seed,{...approval.transaction,token:other},address,approval.unsigned));
  const {hash} = await open().send(approval);
  const signed = sent[0]!.raw as `0x${string}`;
  assert.equal(keccak256(signed),hash);
  assert.equal(await recoverTransactionAddress({serializedTransaction:signed}),address);
  const tx = parseTransaction(signed);
  assert.equal(tx.to?.toLowerCase(),contracts[token]);
  assert.equal(tx.value ?? 0n,0n);
  assert.equal(tx.gas,80000n);
  const decoded = decodeFunctionData({abi:erc20Abi,data:tx.data!});
  assert.equal(decoded.functionName,'transfer');
  assert.deepEqual(decoded.args,[to,units]);
  const saved = await open().resume();
  assert.equal(saved?.amount,text);
  assert.equal(saved?.token,token);
  await assert.rejects(open().review(to,'1'));
  await open().retry(hash);
  assert.ok(sent[1]!.raw === sent[0]!.raw);
  assert.deepEqual(state.lookup,{hash,from:address,nonce:raw.nonce,transfer:{token,to,value:toHex(units)}});
});

test('bad or missing token balances stay unknown and cannot authorize sends', async () => {
  const account = parseEthereumAccount({...raw,tokens:{USDC:'0x0',USDT:'0x00'}},address);
  assert.deepEqual(account.tokens,{USDC:0n,USDT:null,DAI:null});
  const {open,state,sent,to} = outboxFixture();
  const good = {gas:70000,token_balance:'0xf4240'};
  state.estimate = good;
  const review = await open().review(to,'1','USDT');
  for (const fault of [{token:'DAI'},{token:null},{gas:70001},{gas:21000},{token_balance:null},{token_balance:'0xf423f'}]) {
    state.estimate = {...good,...fault};
    await assert.rejects(open().send(review));
  }
  state.estimate = good;
  state.account.balance = '0x0';
  await assert.rejects(open().send(review));
  assert.equal(sent.length,0);
});

test('a changed result or fee cannot clear a saved transfer during acknowledgement', async () => {
  const {open,state,to,sent} = outboxFixture();
  const {hash} = await open().send(await open().review(to,'0.001'));
  state.stage = 'finalized';
  const displayed = await open().status(hash);
  for (const [stage, fee] of [['failed','0x5208'],['nonce_used','0x5208'],['finalized','0x5209']] as const) {
    Object.assign(state,{stage,fee});
    await assert.rejects(open().acknowledge(displayed), stage === 'nonce_used' ? /Not finalized/ : /result changed/);
    assert.equal((await open().resume())?.hash,hash);
  }
  state.stage = 'failed';
  await open().acknowledge(await open().status(hash));
  assert.equal(await open().resume(),null);
  assert.equal(sent.length,1);
});
