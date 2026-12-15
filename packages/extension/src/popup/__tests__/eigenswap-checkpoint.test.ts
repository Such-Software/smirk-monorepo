import './_chrome-stub';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { bytesToHex } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import type { UnlockedWallet, WalletKeystore } from '@smirk/core';
import { eigenCheckpointReader, installEigenCheckpointReader } from '../eigenswap-checkpoint';

test('the desktop reader opens the Rust fixture with a wallet- and swap-specific key', async () => {
  const seed = new Uint8Array(64).fill(0x38);
  const wallet = { seed, fingerprint: bytesToHex(sha256(sha256(seed))) } as UnlockedWallet;
  let unlocked = true;
  const owner = { assertUnlockedWallet() { if (!unlocked) throw Error('locked'); } } as WalletKeystore;
  const archive = readFileSync(new URL('../../../../../crates/eigenswap-core/tests/vectors/_codec/taker-checkpoint-v1.bin', import.meta.url));
  const id = bytesToHex(archive.subarray(40, 56));
  let calls = 0, last: Uint8Array | undefined;
  installEigenCheckpointReader(async request => {
    last = request;
    calls++;
    if (request[0] === 0) return [id];
    assert.equal(request[0], calls === 2 ? 3 : calls === 3 ? 2 : 4);
    assert.equal(bytesToHex(request.subarray(1, 33)), wallet.fingerprint);
    assert.equal(bytesToHex(request.subarray(33, 49)), id);
    const plaintext = xchacha20poly1305(request.subarray(49, 81), archive.subarray(56, 80), archive.subarray(0, 56)).decrypt(archive.subarray(80));
    assert.ok(plaintext.length > 0);
    plaintext.fill(0);
    return {version: 1, swap_id: id, btc_lock_sat: '100', xmr_lock_piconero: '10', stage: 'awaiting-maker-payment', terminal: false};
  }, async (action, fingerprint) => {
    assert.equal(fingerprint, wallet.fingerprint);
    return { enabled: action !== 'disconnect', needsAttention: false };
  });
  const reader = eigenCheckpointReader(owner, wallet)!;
  assert.deepEqual(await reader.folder!('choose'), { enabled: true, needsAttention: false });
  assert.deepEqual(await reader.folder!('disconnect'), { enabled: false, needsAttention: false });
  assert.deepEqual(await reader.list(), [id]);
  const file = new File([Uint8Array.from(archive)], 'test.eigenswap');
  const checked = await reader.verify(file);
  assert.equal(checked.trade.swap_id, id);
  const view = await checked.restore();
  assert.equal(view.swap_id, id);
  assert.ok(last?.every(byte => byte === 0));
  const wrong = Uint8Array.from(archive);
  wrong[8] = wrong[8]! ^ 1;
  await assert.rejects(reader.verify(new File([wrong], 'other.eigenswap')), /current wallet/);
  assert.throws(()=>reader.bindPrivateOrder([id,id,id]), /fresh/);
  const bindings=reader.bindPrivateOrder([id, '01'.repeat(16), '02'.repeat(16)]);
  const differentWallet=eigenCheckpointReader(owner, {...wallet,fingerprint:'03'.repeat(32)})!;
  assert.throws(()=>differentWallet.bindPrivateOrder([id, '01'.repeat(16), '02'.repeat(16)]), /Unlock/);
  assert.equal(new Set(bindings).size,3);
  assert.equal((await reader.capturePrivateOrder(id)).swap_id, id);
  assert.ok(last?.every(byte => byte === 0));
  unlocked = false;
  await assert.rejects(reader.capturePrivateOrder(id), /locked/);
  await assert.rejects(reader.read(id), /locked/);
  await assert.rejects(reader.folder!('choose'), /locked/);
  await assert.rejects(checked.restore(), /locked/);
  assert.equal(calls, 4);
});

test('maker approval requires the unlocked wallet payout and a positive amount before authorizing', async () => {
  const {approveWalletMaker} = await import('../eigenswap-maker-funding');
  const wallet = {addresses:{btc:'wallet-payout',xmr:'wallet-inventory'}} as UnlockedWallet;
  const owner = {} as WalletKeystore;
  const terms = {amount:'1000',bitcoinSat:'5',payout:wallet.addresses.btc,walletAddress:wallet.addresses.xmr};
  await assert.rejects(approveWalletMaker(owner,wallet,{...terms,payout:'other-payout'}), /unlocked wallet/);
  await assert.rejects(approveWalletMaker(owner,wallet,{...terms,walletAddress:'other-inventory'}), /unlocked Monero wallet/);
  await assert.rejects(approveWalletMaker(owner,wallet,{...terms,amount:'0'}), /amounts/);
});

test('execution files require authenticated funding, preserve wallet binding and keep the v1 size limit', async () => {
  const seed = new Uint8Array(64).fill(0x73);
  const wallet = {seed, fingerprint:bytesToHex(sha256(sha256(seed)))} as UnlockedWallet;
  let current = wallet;
  const owner = {assertUnlockedWallet(w: UnlockedWallet) { if (w !== current) throw Error('wallet changed'); }} as WalletKeystore;
  const id = 'aa'.repeat(16);
  const v1Limit = 100 + 4 * 1024 * 1024;
  const v2Limit = v1Limit + 68 * 1024;
  const archive = (magic:string, size:number) => {
    const bytes = new Uint8Array(size);
    bytes.set(new TextEncoder().encode(magic));
    bytes.set(sha256(sha256(seed)),8);
    bytes.fill(0xaa,40,56);
    return new File([bytes], 'synthetic.eigenswap');
  };
  const calls:number[]=[];
  let ordinary = true, funding = true;
  installEigenCheckpointReader(async bytes => {
    calls.push(bytes[0]!);
    assert.equal(bytesToHex(bytes.subarray(1,33)),wallet.fingerprint);
    assert.equal(bytesToHex(bytes.subarray(33,49)),id);
    assert.equal(new TextDecoder().decode(bytes.subarray(81,89)),'SMIRKEI2');
    return {version:1,swap_id:id,stage:'awaiting-cancel',terminal:false,btc_lock_sat:'123',xmr_lock_piconero:'789',
      ordinary_execution:ordinary, funding_recovery:funding ? {network:'Regtest',txid:'ba'.repeat(32),payout:'X'.repeat(95)} : undefined};
  });
  const reader=eigenCheckpointReader(owner,wallet)!;
  await assert.rejects(reader.verify(archive('SMIRKEI1',v1Limit+1)));
  await assert.rejects(reader.verify(archive('SMIRKEI2',v2Limit+1)));
  await assert.rejects(reader.verify(archive('SMIRKEI3',200)));
  assert.deepEqual(calls,[]);
  const file=await reader.verify(archive('SMIRKEI2',v2Limit));
  assert.deepEqual(calls,[3]);
  assert.equal((await file.restore()).ordinary_execution,true);
  assert.deepEqual(calls,[3,2]);
  ordinary=false;
  await assert.rejects(reader.verify(archive('SMIRKEI2',256)), /execution/);
  ordinary=true; funding=false;
  await assert.rejects(reader.verify(archive('SMIRKEI2',256)), /execution/);
  current = {...wallet};
  await assert.rejects(file.restore(),/wallet changed/);
  assert.deepEqual(calls,[3,2,3,3]);
});
