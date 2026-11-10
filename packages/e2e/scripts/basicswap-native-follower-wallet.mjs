import {assertSyntheticLiteralInitializer} from './synthetic-literal-data.mjs';
/** Fixed two-owner, loopback-only native follower C1 qualification. Never a release admission. */
import assert from 'node:assert/strict';
import { WOW_INSTALL_POLICY_SOURCE, projectSyntheticWowProducer, projectSyntheticWowInstallation } from './synthetic-wow-installation.mjs';
import {PUBLIC_PEER_HOST_IMPORTS} from './basicswap-owned-peer-worker.mjs';
import {selectOrdinarySessionProfile} from './ordinary-current-session-profile.mjs';
import {createOrdinarySessionDriver,exerciseOrdinaryClaimCredit,ordinaryUiFailure,ordinaryCreditFailure} from './ordinary-forward-session-driver.mjs';
import {MAX_NATIVE_SETTLEMENT_BACKUP_BYTES} from '../../core/src/swaps/basicswap/settlement-backup-format.ts';
import {boundedOwnerRefusal} from './basicswap-protocol-owner.mjs';
import {createHash,randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {readFile,writeFile,mkdir,lstat,chmod} from 'node:fs/promises';
import {resolve,join,isAbsolute,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
const ROOT=resolve(fileURLToPath(new URL('../../../',import.meta.url))),require=createRequire(import.meta.url);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const SOURCE='5e430b552f2e0199803ef516a1668b040f05d976';
export const ARTIFACT_PINS=Object.freeze({productJavaScript:'a604bf8951264b90c779e6bf8dc7df5337ceca9b27bf2cd3fae90252daee503f',productWasm:'ef04b5d4464779770460fc7fae14d487fe19a71f220f88b7452e3d3c29a1faf5',leaderFixtureJavaScript:'c580065aa4a8dbdb66eaba06c4e79b88d42b5dc79baf1668053615eb57da1c26',leaderFixtureWasm:'5ab0a5a2f42588b9c891d8bb189788db52bb7c169447b962f34241932b0ac03c',walletJavaScript:'3d3fecd9d2fa66f1ef096fb94ea2a597d149f41af6f65175795e486d1533261c',walletWasm:'7f673aedc9527447d8dc5018efbc65ce2025f226c11ddde954ae65120867c9fb'});
/** Synthetic-only method observation, applied before the production class seal. */
export function instrumentFollowerFixtureModule(source){
 assert.equal(typeof source,'string');
 return source+`
;for(const [owner,cls,names] of [
 ["owner",PlatformOwnedFollower,["close","free"]],
 ["issued",PlatformFollowerRecoveryIssued,["free"]],
 ["recovery",PlatformFollowerRecovery,["close","free","fundingCurrent","fundingMetadata","metadata","previewAction","prepareClaim"]]
]){for(const name of names){const original=cls.prototype[name];if(typeof original!=="function")throw new Error("Fixture native method absent.");cls.prototype[name]=function(...args){return globalThis.__smirkFollowerFixtureInvoke(owner,name,original,this,args);};}}
{const original=PlatformFollowerRecovery.restore;if(typeof original!=="function")throw new Error("Fixture restore absent.");PlatformFollowerRecovery.restore=function(...args){return globalThis.__smirkFollowerFixtureInvoke("recovery","restore",original,this,args);};}
`;
}
export function assertArtifactPins(observed,pins=ARTIFACT_PINS){for(const [name,digest]of Object.entries(pins))assert.equal(observed[name],digest,'Fixed artifact digest differs');}
/** Reverse methods are linked only as denials in this forward-only qualification. */
export function closedForwardReverseModule(){return PUBLIC_PEER_HOST_IMPORTS['@smirk/internal/protocol-reverse-owner'].map(name=>`export function ${name}(){throw new Error("Reverse actions are outside the forward UI qualification");}`).join('\n');}
export function admitEncryptedBackupSize(bytes){assert.ok(Number.isSafeInteger(bytes)&&bytes>=40&&bytes<=MAX_NATIVE_SETTLEMENT_BACKUP_BYTES,'Encrypted backup exceeds the source-owned product bounds');return bytes;}
export const ORDINARY_SESSION_CASES=Object.freeze(['ordinary-follower-session-ui']);
export const ECONOMIC_CASES=Object.freeze(['follower-economic-live','follower-economic-cold']);
export const NATIVE_ERROR_CASES=Object.freeze(['follower-native-error-retirement']);
export const PORTABLE_CASES=Object.freeze(['follower-economic-portable']);
export const COLD_CASES=Object.freeze(['follower-economic-cold']);
/** UI qualification consumes the exact admitted module before normal production sealing. */
export function followerQualificationModule(source,sessionUi){
 assert.equal(typeof source,'string');assert.equal(typeof sessionUi,'boolean');
 return sessionUi?source:instrumentFollowerFixtureModule(source);
}
export const CASES=Object.freeze(['follower-c1-submitted','follower-c1-unknown','follower-watch-cancel']);
/** Fixed namespaced backend acknowledgement, normalized by the actual wallet SDK. */
export function namespacedSubmitAck(){return {ok:true};}
/** Native synthetic source omits absent optional roles; the selected API schema names requested roles. */
export function requestedLtcEvidence(source,request){
 const value=structuredClone(source);
 if(request.refund_spend_txid===undefined){delete value.refund_spend;delete value.swipe;}
 else{if(!Object.hasOwn(value,'refund_spend'))value.refund_spend=null;if(!Object.hasOwn(value,'swipe'))value.swipe=null;}
 return value;
}
const PHASES=new Set(['initialize','initialized','leader_create','leader_offer','follower_create','follower_configure','follower_connect','leader_ack','follower_ack','follower_bid','leader_prepare','leader_catalog','leader_materialize','follower_msg3','leader_recovery','leader_store','leader_capsule','leader_native_capsule','leader_capsule_returned','leader_capsule_refused','leader_watch','leader_fund','leader_msg4','follower_msg4','follower_ltc','follower_recovery','file_prepare','file_ready','file_failed','file_verify','file_verified','follower_deposit','follower_reserve','follower_reserve_refused','follower_sign','follower_sign_refused','follower_signed','follower_broadcast','follower_broadcast_done','follower_reconcile','follower_cancel','leader_observe_wow','leader_release_msg5','follower_observe_wow','follower_bad_release','follower_claim_prepare','follower_claim_dispatch','follower_repeat_claim','leader_claim_source','leader_wow_redeem','leader_repeat_sweep','cold_file_open','cold_native_restore','cold_native_restore_returned','cold_native_restore_refused','cold_initialized','cold_file_opened','cold_claim_prepare','cold_claim_dispatch','portable_open','portable_opened','portable_open_refused','closing','closed']);
export const CAPTURE_PHASES=Object.freeze(['portable_capture_metadata','portable_capture_archive','portable_capture_authenticate','portable_capture_outbox','portable_capture_original','portable_capture_recovery','portable_capture_wow','portable_capture_validate']);
let nativeCauseVocabulary=new Set(),fixtureCauseVocabulary=new Set(),walletCauseVocabulary=new Set();
const caseFailures=new WeakMap();
let runnerObservation={schema:1,ok:false,stage:'before-admission',failure:null,cleanupFailures:0};
export function runnerFailure(error){let code=null;try{const own=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'code')?.value:null;if(['ENOENT','EACCES','ELOOP','ENOTDIR','ENOSPC','EPERM'].includes(own))code=own}catch{}return {...runnerObservation,nativeCode:code};}
/** Prefer the coordinator's closed source code; never inspect raw nested payloads. */
export function normalizedFixtureFailure(error,normalize){
 const original=normalize(error,0);
 try{const own=(value,key)=>value&&typeof value==='object'?Object.getOwnPropertyDescriptor(value,key)?.value:undefined,detail=own(error,'detail');
  const retained=normalize({kind:own(detail,'storageKind'),cause:own(detail,'sourceCause')},0);
  return retained.kind!=='Unknown'||retained.cause!=='unknown'?retained:original;
 }catch{return original;}
}
/** Admit only source-owned native constants, whether wrapped or returned directly by WASM. */
export function closedNativeRefusal(error,allowed){
 try{const own=name=>error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,name)?.value:undefined;
  const kind=own('nativeKind')??own('kind'),cause=own('nativeCause')??own('cause');
  return ['Refused','OutcomeUnknown'].includes(kind)&&allowed.has(cause)?{nativeKind:kind,nativeCause:cause}:{};
 }catch{return {};}
}
export function closedCosts(value){
 const names=new Set(['fundingCurrent','fundingMetadata','metadata','deriveOutputKeyImage','isTorsionFree','reserveFollower','prepareFollowerAndSignExact']);try{const result={};for(const [name,descriptor]of Object.entries(Object.getOwnPropertyDescriptors(value))){if(!names.has(name)||!('value'in descriptor))continue;const row=descriptor.value,fields=Object.getOwnPropertyDescriptors(row);if(!['calls','totalMs','maxMs'].every(key=>fields[key]&&'value'in fields[key]&&Number.isSafeInteger(fields[key].value)&&fields[key].value>=0&&fields[key].value<=2000000))continue;result[name]=Object.fromEntries(['calls','totalMs','maxMs'].map(key=>[key,fields[key].value]));}return result;}catch{return {};}
}
export function closedFailure(value){
 try{const own=(v,key)=>v&&typeof v==='object'?Object.getOwnPropertyDescriptor(v,key)?.value:undefined,phase=own(value,'phase'),failure=own(value,'failure');
  const normalized=boundedOwnerRefusal(failure,own(failure,'elapsedMs'));
  const costs=closedCosts(own(failure,'costs')),nativeKind=own(failure,'nativeKind'),nativeCause=own(failure,'nativeCause'),fixtureCause=own(failure,'fixtureCause'),walletCause=own(failure,'walletCause');
  return Object.freeze({phase:PHASES.has(phase)?phase:'unknown',...normalized,
   nativeKind:['Refused','OutcomeUnknown'].includes(nativeKind)?nativeKind:null,nativeCause:nativeCauseVocabulary.has(nativeCause)?nativeCause:null,
   fixtureCause:fixtureCauseVocabulary.has(fixtureCause)?fixtureCause:null,walletCause:walletCauseVocabulary.has(walletCause)?walletCause:null,costs});
 }catch{return Object.freeze({phase:'unknown',kind:'Unknown',cause:'unknown',nativeKind:null,nativeCause:null,fixtureCause:null})}
}

export function admit(args,env=process.env){
 const flags=['--admission','--admission-sha256','--fixture-pkg','--wallet-pkg','--out'];
 assert.equal(args.length,10,'Exact native admission, fixture package, wallet package and new output required');flags.forEach((flag,i)=>assert.equal(args[2*i],flag));
 for(const [name,value]of Object.entries(env))if(value&&(name.startsWith('VITE_')||['NODE_OPTIONS','DEBUG','PWDEBUG','PLAYWRIGHT_BROWSERS_PATH','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','CHROME_PATH','CHROMIUM_PATH'].includes(name)))throw Error('Execution override refused');
 for(const path of [args[1],args[5],args[7],args[9]])assert.ok(typeof path==='string'&&path.length<=4096&&!path.includes('\0')&&isAbsolute(path)&&resolve(path)===path,'Normalized paths required');
 assert.match(args[3],/^[0-9a-f]{64}$/);assert.ok(![args[1],args[5],args[7]].some(path=>path===args[9]||path.startsWith(args[9]+'/')));
 return Object.freeze({admission:args[1],admissionSha:args[3],fixturePkg:args[5],walletPkg:args[7],out:args[9]});
}
export function allowedRequest(value,origin){try{const base=new URL(origin),url=new URL(value);return base.protocol==='http:'&&base.hostname==='127.0.0.1'&&!base.username&&!base.password&&!base.search&&!base.hash&&url.origin===base.origin&&!url.username&&!url.password&&!url.search&&!url.hash&&[
 '/leader/','/follower/','/leader/fixture.js','/follower/fixture.js','/leader/swap_core_bg.wasm','/follower/native-product.wasm','/smirk_wasm_bg.wasm','/fixture/control',
 '/api/v1/capabilities','/api/v1/wallet/heights','/api/v1/wallet/utxo/utxos','/api/v1/wallet/utxo/balance','/api/v1/wallet/utxo/fee','/api/v1/wallet/utxo/ltc_evidence','/api/v1/wallet/utxo/broadcast','/api/v1/wallet/lws/wow_watch','/api/v1/wallet/lws/wow_evidence','/api/v1/wallet/lws/unspent_outs','/api/v1/wallet/lws/random_outs','/api/v1/wallet/lws/submit_tx'].includes(url.pathname)}catch{return false}}
/** Existing real native bad-release path, then stop without redemption. */
export async function exerciseNativeErrorRetirement(perform,page,msg5,state){
 assert.equal(state.claimPosts,0);assert.equal(state.wowSweepPosts,0);const funding=state.fundingPosts,deposit=state.wowPosts;
 await perform(page,'installNativeErrorObservation');const before=await perform(page,'protocolCiphertextFacts');
 const rejected=await perform(page,'followerRejectBadRelease',msg5);assert.equal(rejected.refused,true);
 const after=await perform(page,'protocolCiphertextFacts');assert.deepEqual(after,before,'Rejected release changed durable ciphertext');
 const native=await perform(page,'nativeErrorFacts');assert.ok(native.calls>0&&native.refusals>0,'The real native error boundary was not reached');
 assert.equal(state.claimPosts,0);assert.equal(state.wowSweepPosts,0);assert.equal(state.fundingPosts,funding);assert.equal(state.wowPosts,deposit);
 return {actualNativeRejection:true,nativeCalls:native.calls,nativeRefusals:native.refusals,rejectedReleasePreservedCiphertext:true,stoppedBeforeRedemption:true,claimPosts:0,wowSweepPosts:0};
}
/** Fixed synthetic source projection, never an application admission. */
export function projectFollowerFixtureAdmission(source,facts){
 const ts=require('typescript'),tree=ts.createSourceFile('follower-admission.ts',source,ts.ScriptTarget.Latest,true),wanted=new Map([['reviewedOrdinaryBrowserFollowerAdmission',false],['reviewedHistoricalBrowserFollowerSupport',true]]),fixed=new Set(wanted.keys()),edits=[];
 const content={nativeInputsDigest32:facts.nativeInputsDigest32,productWasmDigest32:facts.productWasmDigest32,productGlueDigest32:facts.productGlueDigest32,walletWasmDigest32:facts.walletWasmDigest32,algorithmId:'BasicSwap/LTC-WOW/follower-recovery/v1'};
 for(const digest of Object.values(content).slice(0,4))assert.match(digest,/^[0-9a-f]{64}$/);
 const visit=node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&fixed.has(node.name.text)){assert.ok(wanted.has(node.name.text),'Fixed follower selector is duplicated');assertSyntheticLiteralInitializer(ts,tree,node.initializer,true);const historical=wanted.get(node.name.text);
  const row={schema:1,purpose:historical?'historical-forward-follower':'ordinary-forward-follower',reviewSha256:'ab'.repeat(32),surface:'browser',extensionId:'a'.repeat(32),source:content,...(!historical?{limits:{ltcPrincipalAtoms:'101000',wowPrincipalAtoms:'50000000000',wowDepositFeeAtoms:'1000000000'}}:{})};
  edits.push({start:node.initializer.getStart(tree),end:node.initializer.end,text:'Object.freeze('+JSON.stringify(row)+')'});wanted.delete(node.name.text);}ts.forEachChild(node,visit)};visit(tree);assert.equal(wanted.size,0);
 let projected=source;for(const edit of edits.sort((a,b)=>b.start-a.start))projected=projected.slice(0,edit.start)+edit.text+projected.slice(edit.end);
 return {source:projected,provenance:{name:'synthetic-forward-follower-admission',sourceSha256:hash(source),projectedSha256:hash(projected),syntheticOnly:true}};
}
/** The fixed loopback fixture has no extension identity; production browser checks remain untouched. */
export function projectFollowerFixtureRuntime(source,path,origin){
 const expected=new URL(origin);assert.equal(expected.protocol,'http:');assert.equal(expected.hostname,'127.0.0.1');assert.ok(expected.port);assert.equal(expected.origin,origin);
 const ts=require('typescript'),tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true),name=path.endsWith('protocol-bridge-host.ts')?'followerRuntime':path.endsWith('native-ordinary-follower-source.ts')?'available':null;assert.ok(name);
 const matches=tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert.equal(matches.length,1);const node=matches[0];assert.ok(node.body);
 const body=name==='followerRuntime'?`{if(policy.surface!=="browser"||location.origin!==${JSON.stringify(origin)})throw refused();}`:`{return Boolean(policy&&policy.surface==="browser"&&ORDINARY_LEADER_BUILD_SURFACE==="browser"&&location.origin===${JSON.stringify(origin)});}`;
 const start=node.body.getStart(tree),end=node.body.end,projected=source.slice(0,start)+body+source.slice(end);
 return {source:projected,provenance:{name:'synthetic-follower-loopback-runtime',path,sourceSha256:hash(source),projectedSha256:hash(projected),syntheticOnly:true}};
}
/** Only the three named literal installer values may differ in a synthetic bundle. */
export function activateFixtureSource(source,path,name){
 if(path===WOW_INSTALL_POLICY_SOURCE){assert.equal(name,'WOW_SPEND_LEDGER_INSTALLATION_ENABLED');return projectSyntheticWowInstallation(source,path);}
 const ts=require('typescript'),allowed=new Map([['packages/extension/src/popup/native-follower-activation.ts','INITIAL_ACTIVE_FOLLOWER_ENABLED'],['packages/core/src/payments/utxo-spend-ledger.ts','LTC_SPEND_LEDGER_INSTALLATION_ENABLED']]);
 assert.equal(allowed.get(path),name);const tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,path.endsWith('tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS),found=[];
 const visit=node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text===name&&node.initializer)found.push(node.initializer);ts.forEachChild(node,visit)};visit(tree);
 assert.equal(found.length,1);const node=found[0];assertSyntheticLiteralInitializer(ts,tree,node);const start=node.getStart(tree),end=node.end,projected=source.slice(0,start)+'true'+source.slice(end);
 assert.equal(projected.slice(0,start)+source.slice(start,end)+projected.slice(start+4),source);
 return {source:projected,provenance:{path,name,start,end,sourceSha256:hash(source),projectedSha256:hash(projected),syntheticOnly:true}};
}
/** Exact admitted product association, fixture-only; shipping source remains null. */
export function activatePortableFixtureSource(source,facts){
 const ts=require('typescript'),tree=ts.createSourceFile('portable-source.ts',source,ts.ScriptTarget.Latest,true),found=[];
 const visit=node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='portableFollowerImportSource'&&node.initializer)found.push(node.initializer);ts.forEachChild(node,visit)};visit(tree);
 assert.equal(found.length,1);const node=found[0];assert.equal(node.kind,ts.SyntaxKind.NullKeyword);
 assert.equal(facts.sourceCommit40,SOURCE);assert.equal(facts.productWasmDigest32,ARTIFACT_PINS.productWasm);assert.equal(facts.productGlueDigest32,ARTIFACT_PINS.productJavaScript);assert.equal(facts.walletWasmDigest32,ARTIFACT_PINS.walletWasm);
 assert.equal(facts.nativeInputsDigest32,'ac9a89e436bafc74a48779378990fd2596b0eb1ff28393f26dfc36e89d32bb52');assert.equal(facts.algorithmId,'BasicSwap/LTC-WOW/follower-recovery/v1');
 assert.deepEqual(Object.keys(facts).sort(),['sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId'].sort());
 const start=node.getStart(tree),end=node.end,selected='Object.freeze('+JSON.stringify(facts)+')',projected=source.slice(0,start)+selected+source.slice(end);
 return {source:projected,provenance:{path:'packages/core/src/internal/portable-follower-import-source.ts',name:'portableFollowerImportSource',start,end,sourceSha256:hash(source),projectedSha256:hash(projected),syntheticOnly:true}};
}
/** Stage labels only, inside the real collector; no arguments or results leave the page. */
export function observePortableCaptureSource(source){
 const ts=require('typescript'),tree=ts.createSourceFile('bridge.ts',source,ts.ScriptTarget.Latest,true),owner=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='collectFollowerBackup');assert.ok(owner?.body);
 const edits=[],selected=new Set();const labels=new Map([['recoveryMetadata',"'portable_capture_metadata'"],['recovery.native.archive',"'portable_capture_archive'"],['recovery.native.authenticateArchive',"'portable_capture_authenticate'"],['state.supervisor.snapshotOwnedForBackup',"['portable_capture_outbox','portable_capture_original','portable_capture_recovery'][index]"],['terms.gate.captureFollowerBackupSnapshot',"'portable_capture_wow'"],['validateNativeFollowerBackupBundle',"'portable_capture_validate'"]]);
 const visit=node=>{if(ts.isCallExpression(node)){const name=node.expression.getText(tree),label=labels.get(name);if(label){selected.add(name);edits.push({start:node.getStart(tree),end:node.end,label})}}ts.forEachChild(node,visit)};visit(owner.body);for(const name of labels.keys())assert.ok(selected.has(name),'Required capture boundary absent');
 let projected=source;for(const edit of edits.sort((a,b)=>b.start-a.start))projected=projected.slice(0,edit.start)+`(globalThis.followerFixture.observeCapturePhase(${edit.label}),${source.slice(edit.start,edit.end)})`+projected.slice(edit.end);
 return {source:projected,provenance:{path:'packages/core/src/swaps/basicswap/protocol-bridge-host.ts',name:'collectFollowerBackup-stage-observation',sourceSha256:hash(source),projectedSha256:hash(projected),syntheticOnly:true,authorityChange:false}};
}
/** A fresh branded maker uses the closed installer branch to consume its creation reference. */
export function projectFixtureRoleSource(role,source,path,name){
 assert.ok(['leader','follower'].includes(role));const inspected=activateFixtureSource(source,path,name);
 if(role==='leader'&&name==='LTC_SPEND_LEDGER_INSTALLATION_ENABLED'){
  const {start,end}=inspected.provenance,closed=source.slice(0,start)+'false'+source.slice(end);
  return {source:closed,provenance:{...inspected.provenance,projectedSha256:hash(closed),projection:'forced-closed-for-branded-installation'}};
 }
 return inspected;
}
/** Only the fixed fresh-wallet qualification builder may replace this closed source initializer. */
export function activateFundingQualificationSource(source,configuration,profile=null){
 assert.deepEqual(Object.keys(configuration).sort(),['schema','purpose','origin','clientSourceCommit40','nativeSourceDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'].sort());assert.equal(configuration.schema,1);assert.equal(configuration.purpose,'synthetic-native-follower-funding');assert.match(configuration.clientSourceCommit40,/^[0-9a-f]{40}$/);const origin=new URL(configuration.origin);assert.equal(origin.protocol,'http:');assert.equal(origin.hostname,'127.0.0.1');assert.ok(origin.port);assert.equal(origin.origin,configuration.origin);
 assert.equal(configuration.nativeSourceDigest32,profile?.inputs??'ac9a89e436bafc74a48779378990fd2596b0eb1ff28393f26dfc36e89d32bb52');assert.equal(configuration.productWasmDigest32,(profile?.pins??ARTIFACT_PINS).productWasm);assert.equal(configuration.productGlueDigest32,(profile?.pins??ARTIFACT_PINS).productJavaScript);assert.equal(configuration.walletWasmDigest32,(profile?.pins??ARTIFACT_PINS).walletWasm);
 const ts=require('typescript'),tree=ts.createSourceFile('qualification.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),found=[];
 const visit=node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='nativeLeaderFundingQualification')found.push(node.initializer);ts.forEachChild(node,visit)};visit(tree);
 assert.equal(found.length,1);const node=found[0];assert.equal(node.kind,ts.SyntaxKind.NullKeyword);const start=node.getStart(tree),end=node.end,replacement='Object.freeze('+JSON.stringify(configuration)+')',projected=source.slice(0,start)+replacement+source.slice(end);
 assert.equal(projected.slice(0,start)+'null'+projected.slice(start+replacement.length),source);
 return {source:projected,provenance:{kind:'fresh-synthetic-follower-funding-configuration',path:'packages/core/src/internal/native-leader-funding-qualification.ts',start,end,sourceSha256:hash(source),projectedSha256:hash(projected),configuration,syntheticOnly:true}};
}
export function admitExports(product,fixture,wallet){for(const name of ['platformownedfollower_createInitialActive','__wbg_platformfollowerfundingorigin_free','platformfollowerfundingorigin_consumeWithActor','platformownedfollower_issueRecovery','platformfollowerrecovery_fundingCurrent','platformfollowerrecovery_fundingMetadata','platformfollowerrecovery_reserveOnce','platformfollowerrecovery_signedDepositOnce'])assert.ok(product.includes(name),'Actual product follower export absent');
 for(const name of ['platformleadersettlement_fixtureLtcEvidence','platformleadersettlement_fixtureWowEvidence'])assert.ok(fixture.includes(name),'Actual leader fixture evidence export absent');
 for(const name of ['prepare_wallet_wow_spend','validate_wallet_wow_spend_preparation','sign_wallet_wow_spend_exact','validate_wallet_wow_spend_signed'])assert.ok(wallet.includes(name),'Actual feature-wallet export absent');
 for(const name of [...product,...fixture])assert.ok(!/get_?(private|spend)_?key|raw_?share|secret_?share|recovery_?pair/i.test(name),'Private export refused');
}
/** Count arrival before refusal so a failed duplicate cannot disappear from evidence. */
export function recordEconomicArrival(state,kind){
 assert.ok(kind==='claim'||kind==='wow-sweep');const key=kind==='claim'?'claimPosts':'wowSweepPosts';
 assert.ok(Number.isSafeInteger(state[key])&&state[key]>=0&&state[key]<Number.MAX_SAFE_INTEGER);
 state[key]++;assert.equal(state[key],1,'Economic POST was attempted more than once');
}
export function admitEconomicExports(product,fixture){
 for(const name of ['platformfollowerrecovery_restore','platformfollowerrecovery_previewAction','platformfollowerrecovery_observeClaimCredit','platformfollowerrecovery_observeDeposit','platformfollowerrecovery_prepareClaim','platformfollowerrecovery_dispatchPreparedRecovery'])assert.ok(product.includes(name),'Actual product economic export absent');
 for(const name of ['platformleadersettlement_fixtureWowTransactionEvidence','platformleadersettlement_admitObservedWowDeposit','platformleadersettlement_releaseCachedMsg5','platformleadersettlement_observeClaimAndPrepareWowSweep','platformleadersettlement_dispatchPreparedRecovery'])assert.ok(fixture.includes(name),'Actual leader economic fixture export absent');
}
function readSandboxStatus(){const selected={};for(const label of ['Layer 1 Sandbox','Seccomp-BPF sandbox']){const rows=Array.from(document.querySelectorAll('tr')).filter(row=>row.cells[0]?.textContent?.trim().toLowerCase()===label.toLowerCase());const value=rows.length===1?rows[0].cells[1]?.textContent?.trim():null;selected[label]={unique:rows.length===1,value:typeof value==='string'&&value.length<=64?value:null}}return {namespace:selected['Layer 1 Sandbox'].unique&&selected['Layer 1 Sandbox'].value==='Namespace',seccomp:selected['Seccomp-BPF sandbox'].unique&&selected['Seccomp-BPF sandbox'].value?.toLowerCase()==='yes'}};
export async function prepare(options){
 const {tsImport}=require('tsx/esm/api'),{build}=require('esbuild');
 const qualificationOrigin=new URL(options.qualificationOrigin);assert.equal(qualificationOrigin.protocol,'http:');assert.equal(qualificationOrigin.hostname,'127.0.0.1');assert.ok(qualificationOrigin.port);assert.equal(qualificationOrigin.origin,options.qualificationOrigin);
 const {readNativeProductAdmission,freezeFollowerOriginModule}=await tsImport(pathToFileURL(join(ROOT,'packages/extension/native-swap-product-plugin.ts')).href,import.meta.url);
 const native=readNativeProductAdmission(options.admission,options.admissionSha);
 const common=await import('./basicswap-protocol-owner.mjs'),art=await common.artifacts(options.fixturePkg,options.walletPkg);
 const observed={productJavaScript:hash(native.module),productWasm:hash(native.wasm),leaderFixtureJavaScript:hash(art.js),leaderFixtureWasm:hash(art.wasm),walletJavaScript:hash(art.walletJs),walletWasm:hash(art.walletWasm)};
 const profile=options.sessionUi?await selectOrdinarySessionProfile(native,observed,options.admission):null;
 if(!profile){assert.equal(native.metadata.buildSourceCommit,SOURCE);assert.equal(native.metadata.selector,'browser-funded-leader,browser-owned-follower-recovery');
  assert.equal(native.metadata.moduleSha256,ARTIFACT_PINS.productJavaScript);assert.equal(native.metadata.wasmSha256,ARTIFACT_PINS.productWasm);
  assert.equal(native.metadata.sourceManifestSha256,'ac9a89e436bafc74a48779378990fd2596b0eb1ff28393f26dfc36e89d32bb52');assert.equal(native.metadata.qualificationSha256,'61019928566b7b48f0d599f46c70b91b3d47b5b54a4616e974b5d0c9cef052b1');assertArtifactPins(observed);}

 const names=async bytes=>WebAssembly.Module.exports(await WebAssembly.compile(bytes)).map(v=>v.name);admitExports(await names(native.wasm),await names(art.wasm),await names(art.walletWasm));
 const legacyFixture=join(ROOT,'packages/e2e/fixtures/native-follower-wallet.ts');
 const fixture=legacyFixture;
 const ts=require('typescript'),controllerTree=ts.createSourceFile('owner.tsx',await readFile(join(ROOT,'packages/extension/src/popup/protocol-owner.tsx'),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const visit=node=>{if(ts.isVariableDeclaration(node)&&node.name.getText(controllerTree)==='followerNativeCauses'){const array=node.initializer?.arguments?.[0];assert.ok(array&&ts.isArrayLiteralExpression(array));for(const item of array.elements){assert.ok(ts.isStringLiteral(item));nativeCauseVocabulary.add(item.text)}}ts.forEachChild(node,visit)};visit(controllerTree);
 const fixtureTree=ts.createSourceFile(fixture,await readFile(fixture,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);const collect=node=>{if(ts.isCallExpression(node)&&node.expression.getText(fixtureTree)==='check'&&node.arguments[1]&&ts.isStringLiteral(node.arguments[1]))fixtureCauseVocabulary.add(node.arguments[1].text);ts.forEachChild(node,collect)};collect(fixtureTree);
 for(const relative of ['packages/core/src/payments/wow-spend-ledger.ts','packages/core/src/payments/wow-spend-ledger-record.ts','packages/core/src/payments/wow-follower-plan.ts','packages/core/src/keystore.ts','packages/core/src/swaps/basicswap/follower-backup.ts']){const source=await readFile(join(ROOT,relative),'utf8'),tree=ts.createSourceFile(relative,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);const collect=node=>{if(ts.isCallExpression(node)&&['fail','wowLedgerFail','followerBackupFail'].includes(node.expression.getText(tree))&&ts.isStringLiteral(node.arguments[0]))walletCauseVocabulary.add(node.arguments[0].text);ts.forEachChild(node,collect)};collect(tree);}
 const client=execFileSync('git',['rev-parse','HEAD'],{cwd:ROOT,encoding:'utf8'}).trim(),bundles={},closures={},projections=[];
 const rawProduct=native.module.toString('utf8'),instrumentedProduct=followerQualificationModule(rawProduct,options.sessionUi===true);
 projections.push({role:'follower',name:options.sessionUi?'unchanged-product-before-production-seal':'native-fixture-delegation-before-seal',sourceSha256:hash(native.module),projectedSha256:hash(Buffer.from(instrumentedProduct)),syntheticOnly:true});
 for(const role of ['leader','follower']){
  const fixture=options.sessionUi&&role==='follower'?join(ROOT,'packages/e2e/fixtures/ordinary-forward-session.tsx'):legacyFixture;
  const built=await build({absWorkingDir:ROOT,stdin:{contents:`import*as fixture from ${JSON.stringify(fixture)};const normalize=${common.boundedOwnerRefusal.toString()},projectFailure=${normalizedFixtureFailure.toString()},nativeProjection=${closedNativeRefusal.toString()};const nativeCauses=new Set(${JSON.stringify([...nativeCauseVocabulary])}),fixtureCauses=new Set(${JSON.stringify([...fixtureCauseVocabulary])}),walletCauses=new Set(${JSON.stringify([...walletCauseVocabulary])});let failure,primaryCaught=false,primary;globalThis.followerFixture={...fixture,failure:()=>failure,async perform(name,args){try{return await fixture[name](...args)}catch(error){if(!primaryCaught){primaryCaught=true;primary=error;}failure=projectFailure(error,normalize);const own=name=>Object.getOwnPropertyDescriptor(error,name)?.value;const m=own('message');Object.assign(failure,nativeProjection(error,nativeCauses));if(fixtureCauses.has(m))failure.fixtureCause=m;const walletCode=fixture.walletFailureCause();if(walletCauses.has(walletCode))failure.walletCause=walletCode;failure.costs=fixture.costObservation();throw new Error('Closed follower fixture refusal')}}};`,loader:'ts',resolveDir:ROOT},bundle:true,write:false,format:'esm',platform:'browser',metafile:true,jsx:'automatic',jsxImportSource:'preact',define:{'import.meta.env':'{}','process.env.NODE_ENV':'"test"','import.meta.__SMIRK_ORDINARY_LEADER_NATIVE_PRODUCT__':JSON.stringify({sourceCommit40:native.metadata.buildSourceCommit,nativeInputsDigest32:native.metadata.sourceManifestSha256,productWasmDigest32:native.metadata.wasmSha256,productGlueDigest32:native.metadata.moduleSha256})},
   alias:{'@smirk/internal/protocol-bridge-host':join(ROOT,'packages/core/src/swaps/basicswap/protocol-bridge-host.ts'),'@smirk/internal/protocol-owner':join(ROOT,'packages/extension/src/popup/protocol-owner.tsx'),'@smirk/core/internal/wallet-authority':join(ROOT,'packages/core/src/internal/wallet-authority.ts'),'@smirk/core/internal/send-broadcast-checkpoint':join(ROOT,'packages/core/src/payments/send-broadcast-checkpoint.ts'),'@smirk/core':join(ROOT,'packages/core/src/index.ts'),'@smirk/wasm':join(ROOT,'packages/wasm/src/index.ts'),'@smirk/assets':join(ROOT,'packages/assets/src/index.ts'),'@smirk/ui':join(ROOT,'packages/ui/src/index.ts'),'@smirk/internal/ready-backup-file-platform':join(ROOT,'packages/extension/src/popup/native-ready-backup-file-platform.ts'),'@smirk/internal/native-ordinary-leader-platform':join(ROOT,'packages/extension/src/popup/native-ordinary-leader-platform.ts'),'@smirk/internal/native-first-leader-platform':join(ROOT,'packages/extension/src/popup/native-first-leader-platform.ts')},
   plugins:[{name:'fixed-original-follower-qualification',setup(builder){
    builder.onResolve({filter:/core\/dist\/.+\.js$/},args=>{const path=resolve(dirname(args.importer),args.path);assert.ok(path.startsWith(join(ROOT,'packages/core/dist/')));return {path:path.replace('/core/dist/','/core/src/').replace(/\.js$/,'.ts')}});
    builder.onLoad({filter:/protocol-bridge-host\.ts$/},async args=>{
     if(role!=='follower')return;assert.equal(args.path,join(ROOT,'packages/core/src/swaps/basicswap/protocol-bridge-host.ts'));
     let source=await readFile(args.path,'utf8');const runtime=projectFollowerFixtureRuntime(source,args.path,options.qualificationOrigin);projections.push({role,...runtime.provenance});source=runtime.source;
     if(options.portable){const projected=observePortableCaptureSource(source);projections.push({role,...projected.provenance});source=projected.source;}return {contents:source,loader:'ts'};
    });
    builder.onLoad({filter:/native-ordinary-follower-admission\.ts$/},async args=>{
     if(role!=='follower')return;const projected=projectFollowerFixtureAdmission(await readFile(args.path,'utf8'),{nativeInputsDigest32:native.metadata.sourceManifestSha256,productWasmDigest32:native.metadata.wasmSha256,productGlueDigest32:native.metadata.moduleSha256,walletWasmDigest32:hash(art.walletWasm)});
     projections.push({role,...projected.provenance});return {contents:projected.source,loader:'ts'};
    });
    builder.onLoad({filter:/native-ordinary-follower-source\.ts$/},async args=>{
     if(role!=='follower')return;const projected=projectFollowerFixtureRuntime(await readFile(args.path,'utf8'),args.path,options.qualificationOrigin);
     projections.push({role,...projected.provenance});return {contents:projected.source,loader:'ts'};
    });
    builder.onLoad({filter:/portable-follower-import-source\.ts$/},async args=>{
     if(!options.portable||role!=='follower')return;assert.equal(args.path,join(ROOT,'packages/core/src/internal/portable-follower-import-source.ts'));
     const projected=activatePortableFixtureSource(await readFile(args.path,'utf8'),{sourceCommit40:SOURCE,nativeInputsDigest32:native.metadata.sourceManifestSha256,productWasmDigest32:native.metadata.wasmSha256,productGlueDigest32:native.metadata.moduleSha256,walletWasmDigest32:hash(art.walletWasm),algorithmId:'BasicSwap/LTC-WOW/follower-recovery/v1'});
     projections.push({role,...projected.provenance});return {contents:projected.source,loader:'ts'};
    });
    builder.onLoad({filter:/native-leader-funding-qualification\.ts$/},async args=>{
     if(role!=='leader')return;assert.equal(args.path,join(ROOT,'packages/core/src/internal/native-leader-funding-qualification.ts'));
     const projected=activateFundingQualificationSource(await readFile(args.path,'utf8'),{schema:1,purpose:'synthetic-native-follower-funding',origin:options.qualificationOrigin,clientSourceCommit40:client,nativeSourceDigest32:native.metadata.sourceManifestSha256,productWasmDigest32:native.metadata.wasmSha256,productGlueDigest32:native.metadata.moduleSha256,walletWasmDigest32:hash(art.walletWasm)},profile);
     projections.push({role,...projected.provenance});return {contents:projected.source,loader:'ts'};
    });
    builder.onLoad({filter:/wow-spend-ledger\.ts$/},async args=>{const path='packages/core/src/payments/wow-spend-ledger.ts';assert.equal(args.path,join(ROOT,path));const source=await readFile(args.path,'utf8'),projected=projectSyntheticWowProducer(source,path);projections.push({role,...projected.provenance});return {contents:projected.source,loader:'ts'};});
    builder.onLoad({filter:/(native-follower-activation\.ts|utxo-spend-ledger\.ts|wow-spend-ledger-policy\.ts)$/},async args=>{const relative=args.path.slice(ROOT.length+1),name=relative.endsWith('native-follower-activation.ts')?'INITIAL_ACTIVE_FOLLOWER_ENABLED':relative.endsWith('utxo-spend-ledger.ts')?'LTC_SPEND_LEDGER_INSTALLATION_ENABLED':'WOW_SPEND_LEDGER_INSTALLATION_ENABLED';const projected=projectFixtureRoleSource(role,await readFile(args.path,'utf8'),relative,name);projections.push({role,...projected.provenance});return {contents:projected.source,loader:relative.endsWith('tsx')?'tsx':'ts'}});
    builder.onResolve({filter:/^@smirk\/internal\/protocol-owner-wasm$/},()=>role==='leader'?{path:'leader-native',namespace:'admitted'}:{path:join(ROOT,'packages/extension/src/popup/native-swap-product-loader.ts')});
    builder.onResolve({filter:/^@smirk\/internal\/native-swap-product-config$/},()=>({path:'config',namespace:'admitted'}));
    builder.onResolve({filter:/^qualified-product$/},()=>({path:'product-native',namespace:'admitted'}));
    builder.onResolve({filter:/^@smirk\/internal\/protocol-reverse-owner$/},()=>{assert.ok(options.sessionUi,'Reverse raw imports require the fixed combined forward UI profile');return {path:'closed-reverse-owner',namespace:'admitted'}});
    builder.onResolve({filter:/smirk_wasm\.js$/},args=>{assert.equal(resolve(args.importer),join(ROOT,'packages/wasm/src/index.ts'));return {path:'wallet',namespace:'admitted'}});
    builder.onLoad({filter:/.*/,namespace:'admitted'},args=>({loader:'js',resolveDir:ROOT,contents:args.path==='closed-reverse-owner'?closedForwardReverseModule():args.path==='leader-native'?art.js:args.path==='product-native'?freezeFollowerOriginModule(instrumentedProduct,native.metadata.selector):args.path==='wallet'?art.walletJs:`export const configuration=Object.freeze({enabled:true,clientSourceCommit40:${JSON.stringify(client)},metadata:Object.freeze(${JSON.stringify(native.metadata)}),wasmUrl:'/follower/native-product.wasm'});export const loadProduct=()=>import('qualified-product');`}));
   }}]});bundles[role]=built.outputFiles[0].contents;
  const paths=Object.keys(built.metafile.inputs).filter(path=>!path.startsWith('admitted:')&&!path.startsWith('<')).map(path=>resolve(ROOT,path));
  assert.ok(!paths.some(path=>path.includes('/packages/core/dist/')),'Duplicate compiled Core cohort refused');
  for(const path of ['packages/core/src/keystore.ts','packages/core/src/payments/wow-spend-ledger.ts',WOW_INSTALL_POLICY_SOURCE,'packages/core/src/payments/wow-follower-plan.ts','packages/core/src/swaps/basicswap/protocol-bridge-host.ts','packages/extension/src/popup/protocol-owner.tsx','packages/ui/src/index.ts',...(options.sessionUi&&role==='follower'?['packages/extension/src/popup/native-swap-session.ts','packages/extension/src/popup/routes/native-swap.tsx','packages/extension/src/popup/native-follower-panel.tsx']:['packages/extension/src/popup/portable-follower-recovery-entry.tsx'])])assert.ok(paths.includes(join(ROOT,path)),'Actual source owner absent');
  closures[role]=await Promise.all(paths.map(async path=>({path,scope:path.startsWith(ROOT+'/packages/')?'canonical-source':'public-dependency',sha256:hash(await readFile(path))})));
  for(const row of closures[role])assert.equal(hash(await readFile(row.path)),row.sha256,'Bundle input changed during source qualification');
 }
 native.check();return {native,art,bundles,closures,projections,client,profile};
}
async function runQualification(args,env,cases){
 assert.ok(cases===CASES||cases===ECONOMIC_CASES||cases===COLD_CASES||cases===PORTABLE_CASES||cases===NATIVE_ERROR_CASES||cases===ORDINARY_SESSION_CASES,'Fixed workload required');
 const sessionUi=cases===ORDINARY_SESSION_CASES;let selectedProfile=null;
 const nativeError=cases===NATIVE_ERROR_CASES,portable=cases===PORTABLE_CASES,economic=sessionUi||cases===ECONOMIC_CASES||cases===COLD_CASES||portable||nativeError;
 runnerObservation={schema:1,ok:false,stage:'admission',failure:null,cleanupFailures:0};
 const options=admit(args,env);assert.equal(execFileSync('git',['status','--porcelain','--untracked-files=normal'],{cwd:ROOT,encoding:'utf8'}).trim(),'','Runtime requires a frozen clean canonical checkout');runnerObservation.stage='source-preparation';await mkdir(options.out,{mode:0o700});const report=(name,value)=>writeFile(join(options.out,name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
 let prepared;const {chromium}=require('@playwright/test'),{WebSocketServer}=require('ws'),{Transaction}=require('@scure/btc-signer'),{bounded,withProfile}=await import('./basicswap-protocol-storage.mjs');
 runnerObservation.stage='browser-metadata';assert.equal(process.platform,'linux','This qualification requires the admitted Linux namespace sandbox');
 const executable=chromium.executablePath();assert.ok(executable.endsWith('/chromium-1228/chrome-linux64/chrome'));assert.equal(hash(await readFile(executable)),'2d18db9d8608b052b6a552ee00ec1e830f93692e928b65ecc67d693bd33fe801');
 const contexts=new Set(),launches=new Set();let interrupted=false,lastCapturePhase=null;
 const engine={async launchPersistentContext(profile,settings){if(interrupted)throw Error('Qualification interrupted');const job=chromium.launchPersistentContext(profile,{...settings,executablePath:executable,chromiumSandbox:true,acceptDownloads:true,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});launches.add(job);try{const context=await job;contexts.add(context);const close=context.close.bind(context);let closing;context.close=()=>closing??=(async()=>{await close();contexts.delete(context)})();if(interrupted){await context.close();throw Error('Qualification interrupted')}return context}finally{launches.delete(job)}}};
 runnerObservation.stage='loopback-setup';let state;const reset=mode=>{state={mode,events:[],headers:new Map(),fundingPosts:0,wowPosts:0,watchPosts:0,ltcReads:0,apiRequests:0,wowUnspent:null,wowRandom:null,wow:null,ltc:null,submitted:[],wowWire:null,claimWire:null,claimPosts:0,wowSweepPosts:0,wowSweepDigests:[],allowClaim:false,allowSweep:false,followerPage:null,intentBeforePost:false}};
 const send=(response,status,value)=>{response.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});response.end(JSON.stringify(value))};
 const httpJobs=new Set();let httpCleanupFailed=false;
 async function serve(req,res){try{
  const path=req.url;if(state&&typeof path==='string'&&path.startsWith('/api/v1/'))state.apiRequests++;if(req.method==='GET'&&['/leader/','/follower/'].includes(path)){const role=path.split('/')[1];res.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':`default-src 'none';script-src 'self' 'wasm-unsafe-eval';style-src 'unsafe-inline';connect-src 'self' ws://127.0.0.1:${server.address().port}`});res.end(`<script type="module" src="/${role}/fixture.js"></script>`);return}
  if(req.method==='GET'&&['/leader/fixture.js','/follower/fixture.js'].includes(path)){res.writeHead(200,{'Content-Type':'text/javascript'});res.end(prepared.bundles[path.split('/')[1]]);return}
  if(req.method==='GET'&&['/leader/swap_core_bg.wasm','/follower/native-product.wasm','/smirk_wasm_bg.wasm'].includes(path)){res.writeHead(200,{'Content-Type':'application/wasm'});res.end(path.startsWith('/leader')?prepared.art.wasm:path.startsWith('/follower')?prepared.native.wasm:prepared.art.walletWasm);return}
  if(req.method==='GET'&&path==='/api/v1/capabilities'){send(res,200,{features:{native_ltc_evidence:true,native_wow_evidence:true}});return}
  if(req.method==='GET'&&path==='/api/v1/wallet/heights'){send(res,200,{btc:106,ltc:106,xmr:101,wow:101,grin:106});return}
  assert.equal(req.method,'POST');let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;assert.ok(size<=8*1024*1024);chunks.push(chunk)}const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(path==='/fixture/control'){assert.ok(Object.keys(body).every(key=>['ltc','wowUnspent','wowRandom','wow'].includes(key)));Object.assign(state,body);if(body.ltc){const source=body.ltc;for(const row of source.tip.headers)state.headers.set(row.height,row.hex);if(source.prior_anchor)state.headers.set(source.prior_anchor.height,source.prior_anchor.hex);for(const role of ['lock','refund','claim'])if(source[role]?.inclusion){const inc=source[role].inclusion;state.headers.set(inc.height,inc.header);for(const row of source[role].birth_previous_headers)state.headers.set(row.height,row.hex)}}send(res,200,{ok:true});return}
  if(path==='/api/v1/wallet/utxo/utxos'){assert.equal(body.asset,'ltc');send(res,200,{asset:'ltc',address:body.address,utxos:[{txid:hash('synthetic-selected-funding-input'),vout:300,value:200000,height:1}]});return}
  if(path==='/api/v1/wallet/utxo/balance'){send(res,200,{asset:'ltc',address:body.address,confirmed:200000,unconfirmed:0});return}
  if(path==='/api/v1/wallet/utxo/fee'){send(res,200,{asset:'ltc',sat_per_vb:1});return}
  if(path==='/api/v1/wallet/lws/unspent_outs'){assert.equal(body.asset,'wow');send(res,200,state.wowUnspent??{outputs:[],per_byte_fee:1,fee_mask:1});return}
  if(path==='/api/v1/wallet/lws/random_outs'){assert.equal(body.asset,'wow');assert.equal(body.count,21);if(body.amounts.length===1){assert.deepEqual(body.amounts,['0']);assert.ok(state.allowSweep&&state.wow?.ring?.length===22);const outputs=state.wow.ring.filter(row=>row.transaction!==state.wow.transaction).map(row=>({global_index:row.global_index,public_key:row.key,rct:row.commitment}));assert.equal(outputs.length,21);send(res,200,{asset:'wow',amount_outs:[{amount:'0',outputs}]});}else{assert.deepEqual(body.amounts,['0','0']);assert.ok(state.wowRandom);send(res,200,{asset:'wow',...state.wowRandom});}return}
  if(path==='/api/v1/wallet/lws/wow_evidence'){assert.ok(state.wow&&body.transaction===state.wow.transaction);if(body.prior_tip_height!==undefined)assert.ok(state.wow.blocks.some(row=>row.height===body.prior_tip_height));if(body.ring_indices?.length)assert.deepEqual(body.ring_indices,state.wow.ring.map(row=>row.global_index));send(res,200,state.wow);return}
  if(path==='/api/v1/wallet/lws/wow_watch'){state.watchPosts++;assert.match(body.joint_view_key,/^[0-9a-f]{64}$/);send(res,200,{preparation_digest:body.preparation_digest,address:body.address,restore_origin:body.restore_origin,start_height:body.restore_origin,scanned_height:body.restore_origin+1,tip_height:body.restore_origin+2,tip_hash:hash('synthetic-watch-tip')});return}
  if(path==='/api/v1/wallet/utxo/ltc_evidence'){state.ltcReads++;if(state.claimSourceMode==='unavailable'){send(res,503,{error:'Synthetic credit source unavailable'});return}assert.ok(state.ltc);const value=requestedLtcEvidence(state.ltc,body);if(body.prior_tip_height!==undefined){const hex=state.headers.get(body.prior_tip_height);assert.ok(hex);const digest=createHash('sha256').update(createHash('sha256').update(Buffer.from(hex,'hex')).digest()).digest().reverse().toString('hex');assert.equal(digest,body.prior_tip_hash);value.prior_anchor={height:body.prior_tip_height,hash:digest,hex}}else value.prior_anchor=null;if(state.claimSourceMode==='reported-anchor-change'&&value.prior_anchor)value.prior_anchor.hash=hash('synthetic-reported-anchor-change');send(res,200,value);return}
  if(path==='/api/v1/wallet/utxo/broadcast'){assert.equal(body.asset,'ltc');assert.match(body.tx_hex,/^[0-9a-f]+$/);if(!state.allowClaim){state.fundingPosts++;}else{recordEconomicArrival(state,'claim');assert.ok(state.allowClaim);state.claimWire=body.tx_hex;}send(res,200,{txid:Transaction.fromRaw(Buffer.from(body.tx_hex,'hex')).id});return}
  if(path==='/api/v1/wallet/lws/submit_tx'){if(state.allowSweep){recordEconomicArrival(state,'wow-sweep');assert.equal(body.asset,'wow');assert.match(body.tx_hex,/^[0-9a-f]+$/);assert.notEqual(body.tx_hex,state.wowWire);state.wowSweepDigests.push(hash(Buffer.from(body.tx_hex,'hex')));send(res,200,namespacedSubmitAck());return}state.wowPosts++;state.submitResponse='inspection-refused';assert.equal(body.asset,'wow');assert.match(body.tx_hex,/^[0-9a-f]+$/);assert.ok(state.followerPage);const observed=await state.followerPage.evaluate(()=>globalThis.followerFixture.ledgerFacts());const row=observed.rows[0];assert.ok(row&&row.phase==='Signed'&&row.attempts.length===1&&row.attempts[0].state==='intent');assert.equal(row.wireDigest32,hash(Buffer.from(body.tx_hex,'hex')));state.intentBeforePost=true;state.wowWire=body.tx_hex;state.submitResponse=state.mode==='follower-c1-unknown'?'ambiguous-503':'submitted-ack';state.submitted.push(hash(Buffer.from(body.tx_hex,'hex')));send(res,state.mode==='follower-c1-unknown'?503:200,state.mode==='follower-c1-unknown'?{error:'Synthetic ambiguous submission'}:namespacedSubmitAck());return}
  send(res,404,{error:'Unadmitted route'});
 }catch{try{send(res,400,{error:'Fixed fixture request refused'})}catch{httpCleanupFailed=true}}}
 const server=createServer((req,res)=>{const job=serve(req,res);httpJobs.add(job);void job.then(()=>httpJobs.delete(job),()=>{httpJobs.delete(job);httpCleanupFailed=true})});
 const ws=new WebSocketServer({server,path:'/relay',maxPayload:74*1024}),subscriptions=new WeakMap();
 const matches=(event,filter)=>event.kind===4859&&event.tags.some(tag=>tag[0]==='t'&&tag[1]==='bsx')&&event.created_at>=(filter.since??0)&&(!filter.authors||filter.authors.includes(event.pubkey));
 ws.on('connection',socket=>{const selected=new Map();subscriptions.set(socket,selected);socket.on('message',bytes=>{try{const frame=JSON.parse(bytes.toString());
  if(frame[0]==='REQ'){assert.equal(frame.length,3);assert.ok(typeof frame[1]==='string'&&frame[1].length<=128&&selected.size<4);const filter=frame[2];assert.ok(Object.keys(filter).every(key=>['kinds','#t','since','limit','authors'].includes(key)));assert.deepEqual(filter.kinds,[4859]);assert.deepEqual(filter['#t'],['bsx']);assert.ok(Number.isSafeInteger(filter.since)&&filter.since>=0&&filter.limit===32);if(filter.authors)assert.ok(Array.isArray(filter.authors)&&filter.authors.length===1&&/^[0-9a-f]{64}$/.test(filter.authors[0]));selected.set(frame[1],filter);for(const text of state.events.slice(-32)){const event=JSON.parse(text);if(matches(event,filter))socket.send(JSON.stringify(['EVENT',frame[1],event]));}socket.send(JSON.stringify(['EOSE',frame[1]]));return;}
  if(frame[0]==='CLOSE'){assert.equal(frame.length,2);selected.delete(frame[1]);return;}
  assert.equal(frame[0],'EVENT');assert.equal(frame[1].kind,4859);assert.ok(state.events.length<32);assert.ok(require('nostr-tools').verifyEvent(frame[1]));state.events.push(JSON.stringify(frame[1]));socket.send(JSON.stringify(['OK',frame[1].id,true,'']));for(const client of ws.clients)for(const [id,filter]of subscriptions.get(client)??[])if(matches(frame[1],filter))client.send(JSON.stringify(['EVENT',id,frame[1]]));
 }catch{socket.close()}})});
 await bounded(new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',yes)}),'fixed loopback listen');const origin=`http://127.0.0.1:${server.address().port}`,relay=origin.replace('http:','ws:')+'/relay',results=[];
 try{runnerObservation.stage='source-preparation';prepared=await prepare({...options,qualificationOrigin:origin,portable,sessionUi});selectedProfile=prepared.profile;if(economic){const names=async bytes=>WebAssembly.Module.exports(await WebAssembly.compile(bytes)).map(row=>row.name);admitEconomicExports(await names(prepared.native.wasm),await names(prepared.art.wasm));}}
 catch(error){for(const socket of ws.clients)socket.terminate();await new Promise(yes=>ws.close(yes));server.closeAllConnections();await new Promise(yes=>server.close(yes));throw error;}
 await report('inputs.json',{schema:1,nativeArtifactSource:selectedProfile?.source??SOURCE,nativeProduct:prepared.native.metadata,leaderFixture:prepared.art.manifest,roleBinding:{follower:sessionUi?'unchanged-product-public-Session-UI':'admitted-product',leader:'explicitly-instrumented-synthetic-fixture-and-evidence-oracle'},walletFeatureReceipt:sessionUi?null:{name:'wallet-wow-feature-receipt-r1.json',sha256:'ba69b979ecbf42ff7d8a9257d103d8fee7445be782ec76dbb8d8ce8f13517b95',sourceEvidenceLimit:'After inventory matches prior fixed inventory; no new pre-execution bracket claimed'},clientSource:prepared.client,backupCapacity:{name:'MAX_NATIVE_SETTLEMENT_BACKUP_BYTES',maxBytes:MAX_NATIVE_SETTLEMENT_BACKUP_BYTES,sourceSha256:hash(await readFile(join(ROOT,'packages/core/src/swaps/basicswap/settlement-backup-format.ts')))},portableFixtureStorage:portable?'durable-dom-localStorage-fixture':'indexeddb-chrome-fixture',privilegedChromeStorage:false,closures:prepared.closures,projections:prepared.projections,tools:{node:{path:process.execPath,sha256:hash(await readFile(process.execPath)),version:process.version},chromium:{path:executable,sha256:hash(await readFile(executable))}},bundleDigests:Object.fromEntries(Object.entries(prepared.bundles).map(([k,v])=>[k,hash(v)]))});
 const setup=async(context,role)=>{let blocked=0;await context.routeWebSocket('**/*',route=>{if(route.url()===relay)return route.connectToServer();blocked++;route.close()});await context.route('**/*',route=>{if(allowedRequest(route.request().url(),origin))return route.continue();blocked++;return route.abort()});const page=await context.newPage();await page.exposeFunction('_recordFollowerCaptureStage',label=>{assert.ok(CAPTURE_PHASES.includes(label));lastCapturePhase=label;});await page.goto('chrome://sandbox');const sandbox=await page.evaluate(readSandboxStatus);assert.equal(sandbox.namespace,true);assert.equal(sandbox.seccomp,true);await page.goto(origin+'/'+role+'/');await page.waitForFunction(()=>!!globalThis.followerFixture);return {page,sandbox,blocked:()=>blocked}};
 const rawPerform=async(page,name,...args)=>{if(interrupted)throw Error('Qualification interrupted');runnerObservation.stage='case:'+name;lastCapturePhase=null;const started=performance.now();console.log(JSON.stringify({schema:1,state:'checkpoint',phase:name}));await page.bringToFront();try{const result=await bounded(page.evaluate(({name,args})=>globalThis.followerFixture.perform(name,args),{name,args}),'fixed follower phase '+name,name==='leaderAccept'||name==='followerBid'?120000:90000);if(interrupted)throw Error('Qualification interrupted');return result}catch(error){let snapshot={phase:'unknown'};try{snapshot=await bounded(page.evaluate(()=>({phase:globalThis.followerFixture.currentPhase(),failure:globalThis.followerFixture.failure()})),'closed first failure',1500)}catch{}if(error&&typeof error==='object'&&!caseFailures.has(error))caseFailures.set(error,{...closedFailure(snapshot),phase:lastCapturePhase??closedFailure(snapshot).phase,elapsedMs:Math.round(performance.now()-started),runnerDeadline:(()=>{const message=Object.getOwnPropertyDescriptor(error,'message')?.value;return typeof message==='string'&&message.endsWith(': deadline exceeded.');})()});throw error}};
 const sessionDriver=sessionUi?createOrdinarySessionDriver({state:()=>state,relay,raw:rawPerform,association:selectedProfile}):null;
 const perform=async(page,name,...args)=>{
  if(sessionUi&&page===state?.followerPage){await page.bringToFront();runnerObservation.stage='ui:'+name;console.log(JSON.stringify({schema:1,state:'ui-checkpoint',phase:name}));try{return await bounded(sessionDriver.perform(page,name,args),'fixed ordinary Session/UI phase',180000)}catch(error){if(error&&typeof error==='object'&&!caseFailures.has(error))caseFailures.set(error,{...closedFailure({phase:'unknown'}),...ordinaryUiFailure(error,name)});throw error}}
  if(sessionUi&&name==='leaderAck')return rawPerform(page,'leaderAckFromRelay');
  if(sessionUi&&name==='leaderAccept')return rawPerform(page,'leaderAcceptFromRelay');
  if(sessionUi&&name==='leaderCapsule')return rawPerform(page,'leaderCapsuleFromRelay',args[1]);
  return rawPerform(page,name,...args);
 };
 async function savedFile(page,directory,name,sessionControls=false){await perform(page,'prepareFile');const path=join(directory,name);try{await lstat(path);throw Error('Encrypted output occupied')}catch(error){if(error.code!=='ENOENT')throw error}const downloading=page.waitForEvent('download');await (sessionControls?page.getByTestId('native-taker-save'):page.locator('#qualification-file-save')).click();const download=await downloading;await download.saveAs(path);await chmod(path,0o600);const info=await lstat(path);assert.ok(info.isFile()&&!info.isSymbolicLink());admitEncryptedBackupSize(info.size);await perform(page,'finishFileInteraction');const choosing=page.waitForEvent('filechooser');await (sessionControls?page.getByTestId('native-taker-reopen'):page.locator('#qualification-file-reopen')).click();await(await choosing).setFiles(path);await perform(page,'finishFileInteraction');await page.waitForFunction(async()=> (await globalThis.followerFixture.fileView()).phase==='pending-verification');await perform(page,'verifyFile');return {sha256:hash(await readFile(path)),bytes:info.size,maxBytes:MAX_NATIVE_SETTLEMENT_BACKUP_BYTES}}
 let primary,primaryCaught=false;const cleanup=[];const aggregate=setTimeout(()=>{interrupted=true;for(const context of contexts)void context.close().catch(()=>{})},900000);
 try{for(const mode of cases){runnerObservation.stage='case';reset(mode);const directory=join(options.out,mode);await mkdir(directory,{mode:0o700});const epoch=Math.floor(Date.now()/1000);let leaderPassword=randomBytes(32).toString('hex'),followerPassword=randomBytes(32).toString('hex');
  const withPortable=work=>portable?withProfile(engine,work):work();
  try{const result=await withProfile(engine,async leaderContext=>withProfile(engine,async(followerContext,restartFollower)=>withPortable(async(portableContext,restartPortable)=>{
   const leader=await setup(leaderContext,'leader'),follower=await setup(followerContext,'follower');
   const l=leader.page;let f=follower.page;state.followerPage=f;let result,failed=false,cause;const retire=[];
   try{await perform(l,'initializeRole',{role:'leader',password:leaderPassword,epoch});await perform(f,'initializeRole',{role:'follower',password:followerPassword,epoch});
    const publicWire=text=>Array.from(Buffer.from(text,'utf8'));
    await perform(l,'leaderOffer',relay);assert.ok(state.events.length);const offer=publicWire(state.events.at(-1)),connect=await perform(f,'followerConnect',offer);
    await perform(l,'leaderAck',connect);const ack=publicWire(state.events.at(-1)),bid=await perform(f,'followerBid',ack);
    if(sessionUi)await perform(f,'stockFacts');
    await perform(l,'leaderAccept',bid);const accept=state.events.slice(-5).map(publicWire),msg3=await perform(f,'followerMsg3',accept);
    await perform(l,'leaderCapsule',msg3,relay);await savedFile(l,directory,'leader-ready.encrypted');await perform(l,'leaderFund');const msg4=publicWire(state.events.at(-1));await perform(f,'followerRetain',msg4);
    if(mode==='follower-watch-cancel'){
     const before=await perform(f,'ledgerEnvelopeFacts');await perform(f,'holdFollowerWatchTerminal');
     const opening=perform(f,'followerRecovery');void opening.catch(()=>{});await perform(f,'watchTerminalEntered');await perform(f,'cancelOwner');
     let ended=false;const closing=perform(f,'closeRole').then(value=>{ended=true;return value});void closing.catch(()=>{});await new Promise(yes=>setTimeout(yes,30));assert.equal(ended,false);
     await perform(f,'releaseWatchTerminal');await closing;await assert.rejects(opening);const after=await perform(f,'ledgerEnvelopeFacts');assert.deepEqual(after,before);assert.equal(state.wowPosts,0);
     result={schema:1,mode,ok:true,watchCancellationJoined:true,c1CiphertextUnchanged:true,wowPosts:0};
    }else{
     await perform(f,'followerRecovery');const baseFile=await savedFile(f,directory,'base.encrypted',sessionUi);const signed=await perform(f,'prepareDeposit');assert.equal(signed.phase,'Signed');assert.equal(state.wowPosts,0);
     const before=await perform(f,'ledgerFacts');assert.equal(before.rows.length,1);assert.equal(before.rows[0].kind,'FollowerWow');assert.equal(before.rows[0].phase,'Signed');assert.equal(before.rows[0].attempts.length,0);if(!sessionUi)assert.ok(before.signingStartedWrites>0);
     const signedFile=await savedFile(f,directory,'signed.encrypted',sessionUi),broadcast=await perform(f,'broadcastDeposit');assert.equal(broadcast.state,mode==='follower-c1-unknown'?'unknown':'submitted');assert.equal(state.wowPosts,1);assert.equal(state.intentBeforePost,true);assert.equal(state.submitResponse,mode==='follower-c1-unknown'?'ambiguous-503':'submitted-ack');
     if(mode==='follower-c1-unknown'){await perform(f,'rejectRepeatBroadcast');await perform(f,'reconcileDeposit');assert.equal(state.wowPosts,1)}
     const after=await perform(f,'ledgerFacts');assert.equal(after.signingStartedWrites,before.signingStartedWrites);assert.equal(after.rows[0].operation32,before.rows[0].operation32);assert.equal(after.rows[0].planDigest32,before.rows[0].planDigest32);assert.equal(after.rows[0].wireDigest32,before.rows[0].wireDigest32);assert.deepEqual(after.rows[0].purpose,before.rows[0].purpose);assert.equal(after.rows[0].attempts.length,1);assert.equal(after.rows[0].attempts[0].state,mode==='follower-c1-unknown'?'unknown':'submitted');assert.equal(state.submitted[0],before.rows[0].wireDigest32);
     result={schema:1,mode,ok:true,baseFile,signedFile,actualOriginalNative:true,actualCoreLedger:true,actualSavedFile:true,signedAssociation:true,intentBeforePost:state.intentBeforePost,operation32:signed.operation32,wireDigest32:before.rows[0].wireDigest32,wowPosts:state.wowPosts,ltcEvidenceReads:state.ltcReads};
     if(economic){
      assert.ok(state.wowWire);const depositWire=Array.from(Buffer.from(state.wowWire,'hex'));assert.equal(hash(Buffer.from(state.wowWire,'hex')),before.rows[0].wireDigest32);
      const observed=await perform(l,'leaderExactWowSource',depositWire);assert.equal(observed.transaction32,before.rows[0].transaction32);
      const followerDeposit=await perform(f,'followerObserveDeposit');assert.equal(followerDeposit.metadata.signedDeposit.transaction32,observed.transaction32);
      await perform(l,'leaderObserveDeposit',observed.transaction32);await perform(l,'leaderExactWowSource',depositWire);await perform(l,'leaderRelease');const msg5=publicWire(state.events.at(-1));
      state.allowClaim=true;
      if(nativeError){result={...result,...await exerciseNativeErrorRetirement(perform,f,msg5,state)};}else{let claim;
      if(mode==='follower-economic-portable'){
       const portableFile=await savedFile(f,directory,'portable-v2.encrypted'),sourceFacts=await perform(f,'protocolCiphertextFacts');assert.equal(sourceFacts.rows.length,3);
       const retired=await perform(f,'retireRole');assert.equal(retired.closed,true);assert.ok(retired.nativeCloses>0&&retired.nativeFrees>0);await followerContext.close();
       const target=await setup(portableContext,'follower');f=target.page;state.followerPage=f;await perform(f,'initializePortableFollower',{password:followerPassword,epoch:Math.floor(Date.now()/1000)});
       assert.deepEqual(await perform(f,'portableProfileFacts'),{chromeKeys:0,databases:0,localKeys:0,sessionKeys:0});
       const open=async(reopen)=>{await f.getByTestId('portable-recovery-backend').fill(origin+'/api/v1');await f.getByTestId('portable-recovery-select-backend').click();if(reopen)await f.getByLabel('Reopen an imported historical profile').check();await f.getByTestId('portable-recovery-password').fill(followerPassword);await f.getByTestId('native-saved-open').setInputFiles(join(directory,'portable-v2.encrypted'));return perform(f,'portableOpenComplete')};
       const imported=await open(false);assert.equal(imported.metadata.session32,followerDeposit.metadata.session32);assert.equal(imported.metadata.signedDeposit.transaction32,observed.transaction32);await perform(f,'portableRejectFunding');
       assert.equal((await perform(f,'protocolCiphertextFacts')).rows.length,3);await f.getByTestId('native-saved-close').click();await perform(f,'portableCloseComplete');
       const reopened=await setup(await restartPortable(),'follower');f=reopened.page;state.followerPage=f;await perform(f,'initializePortableFollower',{password:followerPassword,epoch:Math.floor(Date.now()/1000)});
       const historical=await open(true);assert.equal(historical.metadata.session32,imported.metadata.session32);assert.equal(historical.metadata.signedDeposit.transaction32,observed.transaction32);await perform(f,'portableRejectFunding');
       await f.locator('summary').filter({hasText:'Maker release'}).click();await f.getByTestId('native-saved-message').fill(Buffer.from(msg5).toString('utf8'));await f.getByTestId('native-saved-add').click();await f.getByTestId('native-saved-prepare-claim').click();const prepared=await perform(f,'portableApproveAction');assert.equal(prepared.phase,'claim-ready');
       await f.getByTestId('native-saved-dispatch-claim').click();claim=await perform(f,'portableApproveAction');assert.equal(claim.phase,'broadcast');await perform(f,'portableRejectRepeatClaim');
       assert.equal(state.wowPosts,1);assert.equal(state.fundingPosts,1);assert.equal(target.blocked()+reopened.blocked(),0);
       result={...result,portableFile,portableArchiveVersion:2,actualV2Capture:true,actualFreshImport:true,freshProfileDistinct:true,actualHistoricalReopen:true,ordinaryFundingRefused:true,originalOwnerRetired:true,durableBrowserFixtureStorage:true,privilegedChromeStorage:false};
      }else if(mode==='follower-economic-cold'){
       const ciphertextBefore=await perform(f,'protocolCiphertextFacts');await perform(f,'followerRejectBadRelease',msg5);const ciphertextAfter=await perform(f,'protocolCiphertextFacts');assert.equal(state.claimPosts,0);assert.equal(state.wowPosts,1);assert.deepEqual(ciphertextAfter,ciphertextBefore,'Rejected release must not change committed nonce or recovery state');
       const closed=await perform(f,'retireRole');assert.equal(closed.closed,true);assert.ok(closed.nativeCloses>0&&closed.nativeFrees>0);
       const cold=await setup(await restartFollower(),'follower');f=cold.page;state.followerPage=f;
       await perform(f,'initializeColdFollower',{password:followerPassword,epoch:Math.floor(Date.now()/1000)});
       await f.locator('#qualification-cold-file').setInputFiles(join(directory,'signed.encrypted'));const restored=await perform(f,'coldOpenComplete');
       assert.equal(restored.metadata.session32,followerDeposit.metadata.session32);assert.equal(restored.metadata.signedDeposit.transaction32,observed.transaction32);await perform(f,'coldRejectFunding');
       const prepared=await perform(f,'coldPrepareClaim',msg5);claim=await perform(f,'coldDispatchClaim');assert.equal(prepared.metadata.signedDeposit.transaction32,observed.transaction32);
       result.coldBoundary=true;result.rejectedReleasePreservedCiphertext=true;result.originalOwnerRetired=true;result.coldFundingRefused=true;assert.equal(cold.blocked(),0);
      }else claim=await perform(f,'followerClaim',msg5);
      const effect=claim.dispatched?.effect??claim.effect;assert.equal(effect.kind,'claim');assert.equal(effect.outcome,'submitted');assert.equal(state.claimPosts,1);assert.ok(state.claimWire);assert.equal(hash(Buffer.from(state.claimWire,'hex')),effect.wireDigest32);assert.equal(Transaction.fromRaw(Buffer.from(state.claimWire,'hex')).id,effect.localId);
      if(!portable)await perform(f,'rejectRepeatClaim',mode==='follower-economic-cold');assert.equal(state.claimPosts,1);
      const installClaimSource=()=>perform(l,'leaderClaimSource',Array.from(Buffer.from(state.claimWire,'hex')),depositWire);
      if(sessionUi){result={...result,ordinaryFollowerUi:await perform(f,'uiFacts'),claimCredit:await exerciseOrdinaryClaimCredit(perform,f,state,installClaimSource)};}else await installClaimSource();
      state.allowSweep=true;const redeemed=await perform(l,'leaderRedeem');assert.equal(state.wowSweepPosts,1);assert.equal(state.wowSweepDigests[0],redeemed.effect.digest32);await perform(l,'leaderRepeatSweep');assert.equal(state.wowSweepPosts,1);
      assert.equal(state.wowPosts,1);assert.equal(state.fundingPosts,1);result={...result,actualEconomicOwners:true,claimPosts:state.claimPosts,wowSweepPosts:state.wowSweepPosts,ltcClaimWireDigest32:effect.wireDigest32,wowSweepWireDigest32:state.wowSweepDigests[0],bothNativeRedemptionLegs:true};
      }
     }
    }
    assert.equal(leader.blocked()+follower.blocked(),0);
   }catch(error){failed=true;cause=error;if(!runnerObservation.failure)runnerObservation.failure=caseFailures.get(error)??{...closedFailure({phase:'unknown'}),...ordinaryCreditFailure(error)}}
   const retirement=[];for(const page of [f,l])try{const observation=await perform(page,'retireRole');assert.equal(observation.closed,true);if(observation.nativeConstructed)assert.ok(observation.nativeCloses>0&&observation.nativeFrees>0,'Native close/free not observed');retirement.push({closed:true,nativeConstructed:observation.nativeConstructed,nativeCloses:observation.nativeCloses,nativeFrees:observation.nativeFrees})}catch(error){retire.push(error)}
   if(failed){runnerObservation.cleanupFailures+=retire.length;await report(mode+'-failure.json',{schema:1,mode,ok:false,...runnerObservation.failure,cleanupFailures:retire.length,wowPosts:state.wowPosts,intentBeforePost:state.intentBeforePost===true,submitResponse:['inspection-refused','ambiguous-503','submitted-ack'].includes(state.submitResponse)?state.submitResponse:null});throw cause}
   if(retire.length){runnerObservation.cleanupFailures+=retire.length;runnerObservation.failure??=caseFailures.get(retire[0])??closedFailure({phase:'closing'});throw Error('Actual role retirement failed')}return {...result,sandbox:leader.sandbox,rolesClosed:true,retirement};
  })));results.push(result);await report(mode+'.json',result);console.log(JSON.stringify(result));
  }finally{leaderPassword='';followerPassword=''}
 }}catch(error){primaryCaught=true;primary=error}
 finally{clearTimeout(aggregate);for(const context of [...contexts])try{await bounded(context.close(),'final context retirement',5000)}catch(error){cleanup.push(error)}for(const socket of ws.clients)try{socket.terminate()}catch(error){cleanup.push(error)}try{await bounded(new Promise(yes=>ws.close(yes)),'relay close',5000)}catch(error){cleanup.push(error)}try{server.closeAllConnections();await bounded(new Promise(yes=>server.close(yes)),'HTTP close',5000)}catch(error){cleanup.push(error)}}
 await Promise.allSettled([...httpJobs]);if(httpCleanupFailed)cleanup.push(new Error('HTTP retirement unknown'));
 runnerObservation.cleanupFailures+=cleanup.length;
 try{prepared.native.check()}catch(error){if(!primaryCaught){primaryCaught=true;primary=error;runnerObservation.stage='source-after'}else runnerObservation.cleanupFailures++}
 await report('result.json',{schema:1,ok:!primaryCaught&&!cleanup.length,results,primaryCaught,cleanupFailures:cleanup.length,sourceArtifact:selectedProfile?.source??SOURCE,ordinaryFollowerSessionUiQualified:sessionUi&&!primaryCaught&&!cleanup.length,followerProductInstrumentation:sessionUi?false:true,leaderCounterpartyInstrumentation:true,syntheticChain:true,twoOrdinaryProductRolesQualified:false,coldBoundary:results.some(row=>row.coldBoundary===true),economicSyntheticQualified:cases===ECONOMIC_CASES&&!primaryCaught&&!cleanup.length,portableSyntheticQualified:portable&&!primaryCaught&&!cleanup.length,nativeErrorRetirementQualified:nativeError&&!primaryCaught&&!cleanup.length,settlementQualified:false,productionActivated:false,browserContextsRetired:contexts.size===0&&launches.size===0});
 if(primaryCaught||cleanup.length)throw Error('Fixed follower qualification refused');
}
export async function runOrdinarySessionQualification(args=process.argv.slice(2),env=process.env){return runQualification(args,env,ORDINARY_SESSION_CASES);}
export async function runNativeErrorQualification(args=process.argv.slice(2),env=process.env){return runQualification(args,env,NATIVE_ERROR_CASES);}
export async function runPortableQualification(args=process.argv.slice(2),env=process.env){return runQualification(args,env,PORTABLE_CASES);}
export async function runColdQualification(args=process.argv.slice(2),env=process.env){return runQualification(args,env,COLD_CASES);}
export async function main(args=process.argv.slice(2),env=process.env){return runQualification(args,env,CASES);}
export async function runEconomicQualification(args=process.argv.slice(2),env=process.env){return runQualification(args,env,ECONOMIC_CASES);}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(JSON.stringify(runnerFailure(error)));process.exitCode=1});
