import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,symlink,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {FundedGuardRefusal,inspectArtifact,main,metadataArgs,validateFeatures,validateFollowerFeatures,validateCodecVector} from '../basicswap-funded-leader-wasm.mjs';

const funded=['__wbg_platformleadersettlement_free',
  'platformleadersettlement_admitObservedWowDeposit','platformleadersettlement_assertFundingWindow',
  'platformleadersettlement_close','platformleadersettlement_dispatchPreparedRecovery',
  '__wbg_platformsettledsources_free','platformsettledsources_inspect','platformleadersettlement_sweepInclusionRequest','platformleadersettlement_observeSettledSources','platformleadersettlement_originalChildIdentity',
  'platformleadersettlement_refundHistoryRequest','platformleadersettlement_observeRefundHistory',
  'platformleadersettlement_retainedWowSweep','platformleadersettlement_ltcEvidenceRequest','platformleadersettlement_metadata','platformleadersettlement_observeClaimAndPrepareWowSweep',
  'platformleadersettlement_open','platformleadersettlement_previewAction',
  'platformleadersettlement_previewExactFundingRetry','platformleadersettlement_publishCachedMsg4',
  'platformleadersettlement_discoverWowDeposits','platformleadersettlement_registerWowWatch','platformleadersettlement_releaseCachedMsg5',
  'platformleadersettlement_takeFundingBinding','platformownedjournal_prepareFundedLeader',
  'platformownedjournal_previewFundedLeader','platformownedjournal_inspectConnect',
  'platformownedjournal_inspectFollowerCandidate','platformownedjournal_inspectLeaderRecovery','platformownedjournal_inspectFollowerMessage'];
const fixture=['platformleadersettlement_fixtureSweepInclusion','platformleadersettlement_fixtureWowEvidence','platformleadersettlement_fixtureWowTransactionEvidence','platformleadersettlement_fixtureLtcEvidence','owned_leader_funded_peer_claim'];
const uint=value=>{const bytes=[];do{let part=value&127;value=Math.floor(value/128);if(value)part|=128;bytes.push(part);}while(value);return bytes;};
const section=(kind,body)=>[kind,...uint(body.length),...body];
function wasm(names){
  const exports=names.flatMap(name=>{const bytes=Buffer.from(name);return [...uint(bytes.length),...bytes,0,0];});
  // A trapping start function proves inspection never instantiates arbitrary code.
  return Uint8Array.from([0,97,115,109,1,0,0,0,...section(1,[1,96,0,0]),...section(3,[1,0]),
    ...section(7,[...uint(names.length),...exports]),...section(8,[0]),...section(10,[1,3,0,0,11])]);
}
async function artifact(t,names){const dir=await mkdtemp(join(tmpdir(),'smirk-funded-guard-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'probe.wasm');await writeFile(file,wasm(names));return file;}
test('actual defaults retain Cargo defaults; prior selectors are explicitly narrowed',()=>{
  assert(!metadataArgs().includes('--no-default-features'));
  assert(!metadataArgs().includes('--features'));
  assert(metadataArgs('browser-owned-leader-recovery').includes('--no-default-features'));
  assert(metadataArgs().includes('--offline'));
});
test('resolved features belong to the current worktree and cannot admit funded authority',()=>{
  const path=resolve(import.meta.dirname,'../../crates/swap-core/Cargo.toml');
  const data={packages:[{name:'swap-core',manifest_path:path,id:'local'}],resolve:{nodes:[{id:'local',features:['browser-owned-leader-recovery']}]}};
  validateFeatures(data);
  data.resolve.nodes[0].features.push('basicswap-funded-leader');assert.throws(()=>validateFeatures(data),FundedGuardRefusal);
  data.packages[0].manifest_path='/other/worktree/Cargo.toml';assert.throws(()=>validateFeatures(data),FundedGuardRefusal);
});
test('compiled inspection accepts an explicitly selected product without executing its start',async t=>{
  const result=await inspectArtifact('product',await artifact(t,funded));assert.equal(result.mode,'product');assert.match(result.sha256,/^[0-9a-f]{64}$/);
});
test('compiled product rejects a fixture constructor and a missing fixed settlement entry',async t=>{
  for(const name of fixture)await assert.rejects(inspectArtifact('product',await artifact(t,[...funded,name])),FundedGuardRefusal);
  await assert.rejects(inspectArtifact('product',await artifact(t,funded.filter(v=>v!=='platformleadersettlement_open'))),FundedGuardRefusal);
  for(const name of ['platformleadersettlement_observeSettledSources','platformleadersettlement_sweepInclusionRequest','platformsettledsources_inspect','__wbg_platformsettledsources_free'])
    await assert.rejects(inspectArtifact('product',await artifact(t,funded.filter(v=>v!==name))),FundedGuardRefusal);
});
test('prior products stay closed while synthetic fixtures require their fixed public helpers',async t=>{
  await inspectArtifact('prior-product',await artifact(t,[]));
  await assert.rejects(inspectArtifact('prior-product',await artifact(t,funded)),FundedGuardRefusal);
  await inspectArtifact('fixture',await artifact(t,[...funded,...fixture]));
  await assert.rejects(inspectArtifact('fixture',await artifact(t,funded)),FundedGuardRefusal);
});
test('guard CLI refuses incomplete inputs instead of an empty success',async()=>{
  await assert.rejects(main([]),FundedGuardRefusal);await assert.rejects(main(['--fixture']),FundedGuardRefusal);await assert.rejects(main(['--unknown']),FundedGuardRefusal);
});

test('unadmitted funded APIs cannot hide beside the required methods',async t=>{
  for(const extra of ['platformleadersettlement_exportShare','platformownedjournal_fundedRawRoot','platformownedjournal_prepareFundedPair','__wbg_platformleadersettlement_new']){
    await assert.rejects(inspectArtifact('product',await artifact(t,[...funded,extra])),FundedGuardRefusal);
    await assert.rejects(inspectArtifact('fixture',await artifact(t,[...funded,...fixture,extra])),FundedGuardRefusal);
  }
  await assert.rejects(inspectArtifact('fixture',await artifact(t,[...funded,...fixture,'owned_leader_funded_raw_pair'])),FundedGuardRefusal);
});
test('artifact symlinks refuse and existing reports are never overwritten',async t=>{
  const file=await artifact(t,funded),link=file+'.link',out=file+'.json';
  await symlink(file,link);await assert.rejects(inspectArtifact('product',link),FundedGuardRefusal);
  await main(['--product',file,'--output',out]);const before=await readFile(out);
  await assert.rejects(main(['--product',file,'--output',out]),error=>error.code==='EEXIST');
  assert.deepEqual(await readFile(out),before);
});
test('public non-signature MSG5 vector matches stock framing and rejects changed fields',()=>{
  const bytes=Uint8Array.from([10,10,28,...Array.from({length:28},(_,i)=>i+1),18,196,1,...Array.from({length:196},(_,i)=>i)]);
  const result=validateCodecVector(bytes);assert.equal(result.externalSignatureVerification,false);assert.equal(result.fullStockSettlement,false);
  const changed=bytes.slice();changed[0]=9;assert.throws(()=>validateCodecVector(changed),FundedGuardRefusal);
  assert.throws(()=>validateCodecVector(bytes.slice(1)),FundedGuardRefusal);
});

test('candidate inspection cannot expose an unreviewed decrypt or key method',async t=>{
  for(const name of ['platformownedjournal_inspectPrivateKey','platformownedjournal_inspectArbitraryPayload','platformownedjournal_inspectFollowerPlaintext','platformownedjournal_inspectFollowerViewShare']){
    await assert.rejects(inspectArtifact('product',await artifact(t,[...funded,name])),FundedGuardRefusal);
    await assert.rejects(inspectArtifact('fixture',await artifact(t,[...funded,...fixture,name])),FundedGuardRefusal);
  }
});

const follower=['__wbg_platformownedfollower_free','platformownedfollower_new','platformownedfollower_inspectOffer',
  'platformownedfollower_observe','platformownedfollower_prepareConnectOnce','platformownedfollower_inspectAck',
  'platformownedfollower_acceptAckOnce','platformownedfollower_materializeBid','platformownedfollower_inspectLeaderMessage',
  'platformownedfollower_inspectAcceptCandidate','platformownedfollower_prepareRefundOnce','platformownedfollower_close',
  'platformownedfollower_createInitialActive','platformownedfollower_retainLockSpend','platformownedfollower_ltcLockEvidenceRequest','platformownedfollower_retainLtcLockEvidenceOnce'];
test('follower authority requires its complete explicit product profile and excludes any extra method',async t=>{
  await inspectArtifact('f1-product',await artifact(t,[...funded,...follower]));
  await inspectArtifact('f1-fixture',await artifact(t,[...funded,...follower,...fixture]));
  for(const mode of ['prior-product','product','fixture'])await assert.rejects(inspectArtifact(mode,await artifact(t,[...funded,...follower,...(mode==='fixture'?fixture:[])])),FundedGuardRefusal);
  for(const extra of ['platformownedfollower_sign','platformownedfollower_fund','platformownedfollower_exportShare','__wbg_platformownedfollower_import'])
    await assert.rejects(inspectArtifact('f1-product',await artifact(t,[...funded,...follower,extra])),FundedGuardRefusal);
  await assert.rejects(inspectArtifact('f1-product',await artifact(t,[...funded,...follower.filter(v=>v!=='platformownedfollower_acceptAckOnce')])),FundedGuardRefusal);
});
test('old funded selectors retain follower exclusion without rejecting their own funded authority',()=>{
  assert(metadataArgs('browser-funded-leader').includes('--no-default-features'));
  const path=resolve(import.meta.dirname,'../../crates/swap-core/Cargo.toml');
  const data={packages:[{name:'swap-core',manifest_path:path,id:'local'}],resolve:{nodes:[{id:'local',features:['browser-funded-leader']}]}};
  validateFollowerFeatures(data);
  for(const name of ['basicswap-owned-follower','basicswap-owned-follower-fixtures','browser-owned-follower','browser-owned-follower-fixtures']){
    data.resolve.nodes[0].features=['browser-funded-leader',name];assert.throws(()=>validateFollowerFeatures(data),FundedGuardRefusal);
  }
});


test('recovery profile excludes raw custody and cannot enter a previous follower build',async t=>{
 const recovery=['__wbg_platformfollowerfundingorigin_free','platformfollowerfundingorigin_consumeWithActor',
  'platformownedfollower_recoveryPreparation','platformownedfollower_recoveryLtcRequest','platformownedfollower_recoveryWatchRequest','platformownedfollower_issueRecovery',
  '__wbg_platformfollowerrecoveryissued_free','platformfollowerrecoveryissued_locator','platformfollowerrecoveryissued_create',
  '__wbg_platformfollowerrecovery_free','platformfollowerrecovery_metadata','platformfollowerrecovery_archive','platformfollowerrecovery_authenticateArchive',
  'platformfollowerrecovery_fundingLtcRequest','platformfollowerrecovery_fundingCurrent','platformfollowerrecovery_fundingMetadata','platformfollowerrecovery_recheckFunding',
  'platformfollowerrecovery_restore','platformfollowerrecovery_ltcRequest','platformfollowerrecovery_previewAction','platformfollowerrecovery_observeClaimCredit','platformfollowerrecovery_observeDeposit',
  'platformfollowerrecovery_prepareClaim','platformfollowerrecovery_prepareRefund','platformfollowerrecovery_prepareSwipe','platformfollowerrecovery_prepareSweep',
  'platformfollowerrecovery_signSweep','platformfollowerrecovery_dispatchPreparedRecovery',
  'platformfollowerrecovery_reserveOnce','platformfollowerrecovery_signedDepositOnce','platformfollowerrecovery_close'];
 const names=[...funded,...follower,...recovery];
 await inspectArtifact('recovery-product',await artifact(t,names));
 await inspectArtifact('recovery-fixture',await artifact(t,[...names,...fixture]));
 await assert.rejects(inspectArtifact('f1-product',await artifact(t,names)),FundedGuardRefusal);
 for(const required of ['__wbg_platformfollowerfundingorigin_free','platformfollowerfundingorigin_consumeWithActor','platformfollowerrecovery_restore','platformfollowerrecovery_close','platformfollowerrecovery_previewAction','platformfollowerrecovery_observeClaimCredit','platformfollowerrecovery_observeDeposit',
   'platformfollowerrecovery_prepareClaim','platformfollowerrecovery_prepareRefund','platformfollowerrecovery_prepareSwipe','platformfollowerrecovery_prepareSweep',
   'platformfollowerrecovery_signSweep','platformfollowerrecovery_dispatchPreparedRecovery','platformfollowerrecovery_ltcRequest','platformfollowerrecovery_fundingMetadata'])
   await assert.rejects(inspectArtifact('recovery-product',await artifact(t,names.filter(name=>name!==required))),FundedGuardRefusal);
 for(const extra of ['platformfollowerrecovery_exportKeys','platformfollowerrecoveryissued_forge','platformfollowerrecovery_resetIntent'])
   await assert.rejects(inspectArtifact('recovery-product',await artifact(t,[...names,extra])),FundedGuardRefusal);
});
