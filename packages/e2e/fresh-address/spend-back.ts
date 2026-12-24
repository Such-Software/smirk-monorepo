/** Offline-only evidence checks. No browser, wallet import, signer, relay or network. */
import { closeSync, fsyncSync, lstatSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { Transaction } from '@scure/btc-signer';
import { createUtxoSpendPlan, utxoAddressAt, validateSignedLtcPlan } from '@smirk/core';
import { check } from '../single-leg/terms';
import { replay, type Evidence } from './replay';

export type Coin = 'btc'|'ltc';
type TestWallets = {alice:string; bob:string; carol:string};

// One irreversible claim per campaign and coin, even across process restarts
// or a change from Bob to Carol. A missing response never clears the marker.
export function claimMockReturn(directory: string, coin: Coin) {
  check(coin === 'btc' || coin === 'ltc', 'Unsupported return coin');
  const dir = lstatSync(directory);
  check(dir.isDirectory() && dir.uid === process.getuid?.() && !(dir.mode & 0o077),
    'Expected private test directory');
  try {
    const fd = openSync(join(directory, 'mock-return-' + coin), 'wx', 0o600);
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } catch { throw Error('Cannot reserve a unique return attempt. Stop and reconcile.'); }
}

// Derive the addresses from separately pinned test xpubs. A receipt that
// merely *labels* an arbitrary destination as Alice cannot qualify a return.
export function verifyMockReturn(coin: Coin, wallets: TestWallets, e: Evidence,
    wire: {funding: string; spend: string; feeRate: number}) {
  check(coin === 'btc' || coin === 'ltc', 'Unsupported return coin');
  check(e.recipient === 'bob' || e.recipient === 'carol', 'Wrong test recipient');
  check([wallets.alice,wallets.bob,wallets.carol].every(k=>typeof k === 'string' && k.startsWith('xpub')) &&
    new Set([wallets.alice,wallets.bob,wallets.carol]).size === 3, 'Test accounts must be separate public accounts');
  replay(coin,e);
  const owner = wallets[e.recipient];
  const issued = utxoAddressAt(coin,owner,0,e.grant.index);
  const alice = utxoAddressAt(coin,wallets.alice,0,0);
  check(e.grant.primary === utxoAddressAt(coin,owner,0,0) && e.grant.derived === issued &&
    e.returnAddress === alice, 'Unexpected company test address');

  // Independently parse the funding wire. Never pick the first same-value
  // output or trust an outpoint label supplied by a scanner.
  const vout = Number(e.restored.outputs[0]!.input.split(':')[1]);
  const plan = createUtxoSpendPlan(coin,{
    inputs:[{txid:e.funding.txid,vout,ownerAddress:issued,value:Number(e.funding.amount)}],
    destination:alice,amount:Number(e.sweep.amount),fee:Number(e.sweep.fee),feeRate:wire.feeRate,
  });
  check(typeof wire.funding === 'string' && wire.funding.length <= 2*1024*1024 &&
    /^(?:[a-f0-9]{2})+$/.test(wire.funding), 'Missing funding transaction');
  try {
    const funding = Transaction.fromRaw(Buffer.from(wire.funding,'hex'));
    check(funding.id === e.funding.txid && vout < funding.outputsLength, 'Funding transaction mismatch');
    let matches = 0;
    for (let i=0; i<funding.outputsLength; i++) {
      const output = funding.getOutput(i);
      if (output.script && Buffer.from(output.script).toString('hex') === plan.inputs[0]!.ownerScript) {
        matches++;
        check(i === vout && output.amount === e.funding.amount, 'Wrong funding output');
      }
    }
    check(matches === 1, 'Unexpected funded owner');
    // Reuse Smirk's immutable plan validator for both assets. This compares
    // the exact outpoint, witness public key, sole output and amount. It does
    // not establish signature validity or actual chain inclusion.
    check(validateSignedLtcPlan(plan,wire.spend).txid === e.sweep.txid, 'Wrong return transaction');
  } catch { throw Error('Wire does not match the funded output and exact return plan'); }
}
