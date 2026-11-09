import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertWowOrdinarySendResult, admitWowOrdinarySend, runWowOrdinarySend, wowOrdinaryLedgerFailure, wowOrdinarySendEntryFailure, wowOrdinarySendErrorClass } from './wow-ordinary-ledger.mjs';

const result = () => ({ ok: true, result: { schema: 1, kind: 'wow-ordinary-send-qualification', inputCount: 30,
  randomRequests: [651, 651], submissionCount: 1, nativeParsed: true, amountAtomic: '29999999999999', feeAtomic: '1',
  txid32: 'a'.repeat(64), journalReadback: true, ledgerReadback: true, resourcesRetired: true, financialActivation: false } });

test('only a fully retired, conserved synthetic native send yields a value-free observation', () => {
  const out = assertWowOrdinarySendResult(result());
  assert.equal(out.amountAndFeeWithinInputs, true);
  assert.equal(JSON.stringify(out).includes('a'.repeat(64)), false);
  for (const [key, value] of [['inputCount',29],['randomRequests',[651]],['randomRequests',[651,652]],['submissionCount',2],
    ['nativeParsed',false],['feeAtomic','30000000000000'],['txid32','bad'],['journalReadback',false],['ledgerReadback',false],
    ['resourcesRetired',false],['financialActivation',true]]) {
    const candidate = result(); candidate.result[key] = value; assert.throws(() => assertWowOrdinarySendResult(candidate));
  }
  let called = false; const candidate = result();
  Object.defineProperty(candidate.result, 'txid32', { get() { called = true; throw new Error('private canary'); } });
  assert.throws(() => assertWowOrdinarySendResult(candidate)); assert.equal(called, false);
  const arrayCandidate = result(); Object.defineProperty(arrayCandidate.result.randomRequests, '0', { get() { called = true; throw new Error('private canary'); } });
  assert.throws(() => assertWowOrdinarySendResult(arrayCandidate)); assert.equal(called, false);
});

test('the Send runner rejects arbitrary options and copied authority before browser launch', async () => {
  for (const args of [[], ['--wallet','synthetic'], ['--build','relative','--build-sha256','a'.repeat(64),'--case-directory','relative','--out','relative']])
    assert.throws(() => admitWowOrdinarySend(args, {}));
  await assert.rejects(runWowOrdinarySend({}), error => wowOrdinaryLedgerFailure(error).cause === 'original-admission');
});

test('early fixture failures retain only fixed source stages and causes', () => {
  const detail={step:'owner',ownerStage:'create-wallet',bridgeStage:'not-started',errorClass:'Error',wasmCause:null,nestedCauses:['wallet_changed']};
  const value={ok:false,refusal:{cause:'follower_decoy_capacity'},diagnostic:detail};
  assert.equal(wowOrdinarySendEntryFailure(value).cause, 'follower_decoy_capacity');
  assert.equal(wowOrdinarySendEntryFailure(value).diagnostic.ownerStage, 'create-wallet');
  assert.equal(wowOrdinarySendEntryFailure({...value,refusal:{cause:'private canary'}}).cause, 'qualification_failed');
  let touched=false; const refusal={}; Object.defineProperty(refusal,'cause',{get(){touched=true;throw Error('private canary');}});
  assert.equal(wowOrdinarySendEntryFailure({...value,refusal}).cause, 'qualification_failed'); assert.equal(touched,false);
  const nested=[]; Object.defineProperty(nested,'0',{get(){touched=true;throw Error('private canary');}}); nested.length=1;
  assert.equal(wowOrdinarySendEntryFailure({...value,diagnostic:{...detail,nestedCauses:nested}}).cause, 'qualification_failed'); assert.equal(touched,false);
  assert.equal(wowOrdinarySendEntryFailure({...value,diagnostic:{...detail,ownerStage:'private'}}).cause, 'qualification_failed');
});

test('diagnostics retain only a fixed exception class without invoking accessors', () => {
  assert.equal(wowOrdinarySendErrorClass(new TypeError('private')), 'TypeError');
  assert.equal(wowOrdinarySendErrorClass(new Error('private')), 'Error');
  let touched = false; const value = {};
  Object.defineProperty(value, 'name', { get() { touched = true; throw Error('private'); } });
  assert.equal(wowOrdinarySendErrorClass(value), 'unknown'); assert.equal(touched, false);
  assert.equal(wowOrdinarySendErrorClass({ name: 'private-value' }), 'unknown');
});
