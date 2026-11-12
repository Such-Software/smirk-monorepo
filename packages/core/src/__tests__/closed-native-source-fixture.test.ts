import {test} from 'node:test';
import assert from 'node:assert/strict';
import {closeNativeSourceData,closedNativeSourceObservations} from './closed-native-source-fixture.mjs';

test('closed source fixture preserves implementation bytes and accepts either literal admission state',()=>{
 for(const value of ['null','{schema:1,limits:{amount:"7"}}']){
  const source='const before=1; export const reviewed='+value+'; export function read(){return reviewed;}';
  assert.equal(closeNativeSourceData(source,{reviewed:null}),'const before=1; export const reviewed=null; export function read(){return reviewed;}');
 }
 for(const value of ['true','false']){
  const source='export const enabled='+value+'; export function install(){return enabled;}';
  assert.equal(closeNativeSourceData(source,{enabled:false}),'export const enabled=false; export function install(){return enabled;}');
 }
 for(const source of ['const other=null;','let reviewed=null;','function hidden(){const reviewed=null;}','const reviewed=call();','const reviewed=null; const reviewed=null;']){
  assert.throws(()=>closeNativeSourceData(source,{reviewed:null}));
 }
 assert.throws(()=>closeNativeSourceData('const enabled=Boolean(false);',{enabled:false}));
});

test('closed source fixture runs actual role readers and installer policies with explicit closed data',async()=>{
 const leader=await import('../internal/native-ordinary-leader-admission');
 const follower=await import('../internal/native-ordinary-follower-admission');
 const reverse=await import('../internal/native-ordinary-reverse-admission');
 for(const surface of ['browser','desktop'] as const){
  assert.equal(leader.currentOrdinaryLeaderAdmission(surface),null);
  assert.equal(leader.currentHistoricalLeaderSupport(surface),null);
  assert.equal(follower.currentOrdinaryFollowerAdmission(surface),null);
  assert.equal(follower.currentHistoricalFollowerSupport(surface),null);
  assert.equal(reverse.currentOrdinaryReverseMakerAdmission(surface),null);
  assert.equal(reverse.currentHistoricalReverseMakerSupport(surface),null);
  assert.equal(reverse.currentOrdinaryReverseRequesterAdmission(surface),null);
  assert.equal(reverse.currentHistoricalReverseRequesterSupport(surface),null);
 }
 const wow=await import('../payments/wow-spend-ledger-policy');
 assert.equal(wow.WOW_SPEND_LEDGER_INSTALLATION_ENABLED,false);
 const observed=closedNativeSourceObservations();
 for(const declaration of ['reviewedOrdinaryLeaderAdmission','reviewedOrdinaryBrowserFollowerAdmission','reviewedOrdinaryBrowserReverseMakerAdmission','WOW_SPEND_LEDGER_INSTALLATION_ENABLED']){
  assert(observed.some(row=>row.bindings.includes(declaration)&&row.otherBytesPreserved));
 }
});
