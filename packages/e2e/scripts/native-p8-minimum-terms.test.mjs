import assert from 'node:assert/strict';
import test from 'node:test';
import {privateAliceP8Policies} from './native-p8-live-selection.mjs';
import {validatePolicy,MINIMUM_LTC_CASE} from './native-p8-live-policy.mjs';
import {publicStockPair} from './basicswap-public-stock-budget.mjs';

// Test the previous C8 economic terms independently of the selected Alice case.
const previousLtcCase='c8cfb9a6d052b69d963627ea1b52ce1f343b5695e932b129500efd83cdffb31b';
test('old requester profiles keep their original terms after the selected case changes',()=>{
 for(const policy of Object.values(privateAliceP8Policies)){
  assert.equal(validatePolicy(policy),policy);
 }
 const alice=privateAliceP8Policies['ltc-wow'];
 assert.equal(alice.case32,MINIMUM_LTC_CASE);
 assert.deepEqual(alice.amounts,{utxoAtoms:'100001',privacyAtoms:'10000100000'});
 assert.deepEqual(alice.feeCaps,{utxoFundingAtoms:'2500',privacyDepositAtoms:'2000000000',privacySweepAtoms:'2000000000'});
 const previous={...alice,case32:previousLtcCase,amounts:{utxoAtoms:'110000',privacyAtoms:'11000000000'},
  feeCaps:{...alice.feeCaps,utxoFundingAtoms:'10000'}};
 assert.equal(validatePolicy(previous),previous);
 assert.deepEqual(publicStockPair('ltc-wow').principals,['110000','11000000000']);
});
test('only the one smaller Alice case can request the smaller principal and exact fee ceilings',()=>{
 const old=structuredClone(privateAliceP8Policies['ltc-wow']);
 const min={...old,case32:MINIMUM_LTC_CASE,amounts:{utxoAtoms:'100001',privacyAtoms:'10000100000'},
  feeCaps:{...old.feeCaps,utxoFundingAtoms:'2500'}};
 assert.equal(validatePolicy(min),min);
 for(const change of [p=>p.case32=previousLtcCase,p=>p.pairId='btc-xmr',p=>p.amounts.utxoAtoms='100000',
  p=>p.amounts.utxoAtoms='100002',p=>p.amounts.privacyAtoms='10000100001',p=>p.feeCaps.utxoFundingAtoms='2501',
  p=>p.feeCaps.utxoFundingAtoms='2499',p=>p.feeCaps.privacyDepositAtoms='2000000001',p=>p.feeCaps.privacySweepAtoms='2000000001']){
  const bad=structuredClone(min);change(bad);assert.throws(()=>validatePolicy(bad));
 }
});
