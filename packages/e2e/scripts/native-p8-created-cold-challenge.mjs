// Called only by the private capture owner, after it verifies the reviewed package and original downloads.
import {createHash} from 'node:crypto';
import {TextDecoder} from 'node:util';
import {mkdirSync,writeFileSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {MINIMUM_LTC_CASE,hex,publicFile,canonicalBytes,P8Refusal} from './native-p8-live-policy.mjs';
import {privateP8CaptureScopes,privateAliceP8Policy} from './native-p8-live-selection.mjs';
import {checkCreatedColdRecoveryPackage,createCreatedColdRecoverySupervisor} from '../../../scripts/lib/native-settlement-recovery-browser.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const need=(condition,cause)=>{if(!condition)throw new P8Refusal('p8-cold-'+cause);};
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));

function originalRequest(raw,archive,sourceDigest32){
  need(raw instanceof Uint8Array&&raw.length>0&&raw.length<=4096,'request-size');
  need(archive instanceof Uint8Array&&archive.length>0&&archive.length<=32*1024*1024,'archive-size');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(raw),request=JSON.parse(text);
  need(exact(request,['file32','nonce32','expected'])&&JSON.stringify(request)===text&&digest(request.nonce32)
    &&request.file32===hash(archive),'original-file-request');
  const e=request.expected;
  need(exact(e,['backendUrl','apiStyle','caseId','descriptorDigest32','metadataDigest32','source'])&&
    e.backendUrl==='https://api.smirk.cash/api/v1'&&e.apiStyle==='namespaced'&&
    [e.caseId,e.descriptorDigest32,e.metadataDigest32].every(digest),'original-expected');
  const fields=['algorithmId','nativeInputsDigest32','productGlueDigest32','productWasmDigest32','sourceCommit40','walletWasmDigest32'];
  need(exact(e.source,fields)&&e.source.algorithmId==='BasicSwap/LTC-WOW/leader-settlement/v1'
    &&digest(sourceDigest32)&&hash(JSON.stringify(e.source,fields))===sourceDigest32,'original-source');
  return request;
}

// Recovery returns only these source-owned labels across the isolated browser boundary.
const entryStages=new Set([
  'input', 'environment', 'platform', 'target-inventory', 'wallet-initialize', 'product-initialize',
  'artifact-association', 'backend-context', 'saved-backend', 'header-stage', 'unlock-admission',
  'unlock', 'archive-version', 'cold-sign-in', 'prepare-restore', 'import', 'import-result',
  'import-backend', 'capture-restart', 'verify', 'verify-result', 'cleanup-abort', 'cleanup-restart',
  'cleanup-target', 'cleanup-wallet', 'cleanup-pending', 'cleanup-bytes', 'cleanup-observers',
  'final-exposure', 'result', 'entry-evaluation',
]);
const entryGuardCauses=new Set([
  'schema', 'expected', 'expected-source', 'expected-backend', 'one-attempt', 'input', 'revoked',
  'origin', 'platform', 'archive-digest', 'locks-occupied', 'session-occupied', 'target-occupied',
  'target-not-cold', 'wallet-artifact', 'artifact', 'artifact-association', 'route-changed',
  'artifact-changed', 'saved-backend', 'import-result', 'import-backend', 'verify-result',
  'result-missing', 'cold-session', 'cold-sign-in',
]);
const entryCoreCauses=new Set([
  'address_book', 'association', 'authentication', 'bounds', 'capacity', 'capture',
  'catalog_association', 'catalog_index', 'changed_between_passes', 'ciphertext', 'digest', 'effects',
  'encoding', 'encrypted_keystore', 'envelope', 'header', 'integer', 'key_order', 'keystore_missing',
  'keystore_presence', 'keystore_undefined', 'latch', 'ledger', 'metadata', 'released_child',
  'restart_admission', 'restart_archive_digest', 'restart_authentication_unknown', 'restart_backend',
  'restart_backend_changed', 'restart_backend_missing', 'restart_capture_identity',
  'restart_catalog_identity', 'restart_child_identity', 'restart_closed', 'restart_completion',
  'restart_database_inventory', 'restart_expected_case', 'restart_header',
  'restart_inventory_unsupported', 'restart_lease_identity', 'restart_local_schema', 'restart_locks',
  'restart_marker', 'restart_marker_missing', 'restart_not_completed', 'restart_observer',
  'restart_presence', 'restart_profile_busy', 'restart_reference', 'restart_revoked',
  'restart_settlement_identity', 'restart_storage_identity', 'restart_verification_repeated',
  'restart_wallet_identity', 'restore_archive_digest', 'restore_backend_occupied',
  'restore_backend_readback', 'restore_capture_identity', 'restore_catalog_identity',
  'restore_child_identity', 'restore_component_not_written', 'restore_database_unknown_or_occupied',
  'restore_expected_case', 'restore_expected_digest', 'restore_expected_schema',
  'restore_exposure_revoked', 'restore_header_readback', 'restore_imported_reference',
  'restore_incomplete', 'restore_inventory_unsupported', 'restore_keystore_occupied',
  'restore_marker_readback', 'restore_observer', 'restore_origin_storage_unknown_or_occupied',
  'restore_preparation_unknown', 'restore_prepare_repeated', 'restore_profile_busy', 'restore_reference',
  'restore_registration_refused', 'restore_repeated_component', 'restore_result_unknown',
  'restore_settlement_identity', 'restore_stage_admission', 'restore_storage_identity',
  'restore_target_cold', 'restore_target_identity', 'restore_target_revoked', 'restore_target_wallet',
  'restore_unlock_admission', 'restore_unlock_transition', 'restore_wallet_changed',
  'restore_wallet_identity', 'retirement', 'schema', 'settlement_association', 'settlement_index',
  'source', 'u64', 'wallet_changed', 'wallet_identity',
]);

function entryDiagnostic(result,phase){
  if(result?.kind!=='native-settlement-recovery-entry-refused')return undefined;
  const value=result.diagnostic;
  need(exact(result,['schema','kind','diagnostic'])&&result.schema===1&&
    exact(value,['schema','kind','phase','stage','causeKind','cause'])&&
    value.schema===1&&value.kind==='native-settlement-recovery-entry-refusal'&&
    (value.phase===phase||(value.phase==='unavailable'&&['input','environment','entry-evaluation'].includes(value.stage)))&&
    entryStages.has(value.stage)&&
    (value.causeKind==='unknown'&&value.cause==='diagnostic-payload-withheld'||
     value.causeKind==='entry-guard'&&entryGuardCauses.has(value.cause)||
     value.causeKind==='core-backup'&&entryCoreCauses.has(value.cause)),'entry-diagnostic');
  return Object.freeze({schema:1,kind:value.kind,phase:value.phase,stage:value.stage,causeKind:value.causeKind,cause:value.cause});
}

async function evaluatePhase(page,input){
  try {
    return await page.evaluate(async data=>{
      const archive=Uint8Array.from(data.archive);
      let entry;
      try{
        entry=await import(chrome.runtime.getURL('recovery.js'));
        return await entry.runNativeSettlementRecovery({archive,archiveDigest32:data.file32,password:data.password,expected:data.expected,
          ...(data.phase==='verify'?{coldChallenge:{file32:data.file32,nonce32:data.nonce32}}:{})});
      } catch(error){
        const diagnostic=entry?.nativeSettlementRecoveryFailure?.(error)??{
          schema:1,kind:'native-settlement-recovery-entry-refusal',phase:'unavailable',
          stage:'entry-evaluation',causeKind:'unknown',cause:'diagnostic-payload-withheld',
        };
        return {schema:1,kind:'native-settlement-recovery-entry-refused',diagnostic};
      }
      finally{archive.fill(0);data.archive.fill(0);data.password='';}
    },input);
  } finally{input.archive.fill(0);input.password='';}
}

function validTerminal(value,phase,graph){
  return value?.ok===true&&value.phase===phase&&value.workCompleted===true&&value.retirementUnknown===false&&
    value.pendingTasks===0&&value.profile?.retained===true&&value.ownedPageTerminal===true&&
    value.deniedApplicationRequests===0&&value.process?.directChildTerminal===true&&value.process.groupAbsent===true&&
    value.process.cdpDisconnected===true&&value.artifactDigest32===graph;
}

// The owning, reviewed outer adapter binds its two original downloads and separate cold artifact before supplying custody.
export function runCreatedColdChallenge(input){
  return runColdPhases(input,['import','verify']);
}

// An explicitly reviewed quarantine owner can isolate import. It cannot reach the verify-phase network policy.
export function runCreatedColdImportDiagnostic(input){
  return runColdPhases(input,['import']);
}

async function runColdPhases({caseDirectory,extensionDirectory,approved,archive,requestBytes,readExistingAlicePassword,observeTerminal,signal},phases){
  need(exact(approved,['coldArtifactDigest32','coldChromiumDigest32','sourceDigest32','originalRequestDigest32','savedArchiveDigest32'])&&
    Object.values(approved).every(digest)&&archive instanceof Uint8Array&&requestBytes instanceof Uint8Array&&
    typeof readExistingAlicePassword==='function'&&typeof observeTerminal==='function','owner-input');
  const original=originalRequest(requestBytes,archive,approved.sourceDigest32);
  need(hash(requestBytes)===approved.originalRequestDigest32&&original.file32===approved.savedArchiveDigest32,'download-receipts');
  const artifactDigest32=approved.coldArtifactDigest32;
  signal?.throwIfAborted();
  const owner=await createCreatedColdRecoverySupervisor({caseDirectory,extensionDirectory,artifactDigest32},approved.coldChromiumDigest32);
  const abort=()=>{void owner.close().catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  let challengeReceipt,password;
  try{
    for(const phase of phases){
      signal?.throwIfAborted();
      let diagnostic;
      const terminal=await owner.runPhase(phase,async({page})=>{
        if(phase==='import')password=await readExistingAlicePassword();
        need(typeof password==='string'&&password.length>0&&password.length<=1024,'password-carrier');
        need(hash(archive)===original.file32,'saved-file-changed');
        const result=await evaluatePhase(page,{phase,...original,archive:Array.from(archive),password});
        diagnostic=entryDiagnostic(result,phase);
        need(!diagnostic,'entry');
        need(result?.phase===phase&&result.resourcesRetired===true&&result.archiveDigest32===original.file32,'entry');
        if(phase==='import'){
          need(result.kind==='created-archive-quarantine-import'&&result.state==='imported-awaiting-historical-verification'&&
              result.caseId===original.expected.caseId&&result.metadataDigest32===original.expected.metadataDigest32,'import-association');
        }else{
          need(exact(result,['kind','phase','resourcesRetired','archiveDigest32','tag'])&&
              result.kind==='created-cold-archive-verification'&&digest(result.tag),'authenticated-restart');
          challengeReceipt=Object.freeze({...result});
        }
      },value=>observeTerminal(diagnostic?Object.freeze({...value,entryDiagnostic:diagnostic}):value));
      need(validTerminal(terminal,phase,artifactDigest32),'phase-retirement');
    }
  } finally{password=undefined;try{await owner.close();}finally{signal?.removeEventListener('abort',abort);}}
  signal?.throwIfAborted();
  if(phases.length===1)return Object.freeze({schema:1,kind:'created-cold-import-diagnostic',imported:true,financialAuthority:false});
  need(challengeReceipt,'verified-response');
  return challengeReceipt;
}

const aliceCase='ac2dc5f5a9ce9aac5c3df0d0cca01b3a6c7aa358f8fca132342ab4e7eb8f8a5c';
const aliceOffer='9eebeab1e9a48dad3aa271f54e9f808b1997583e773b1df25d3e59f2da59b323';
const aliceSource='4e89002704355187e4d71ab1c645f9f4ae03f0a6dec306a5e4688e36d97c2f05';
const aliceColdArtifact='87b98f5239a8f3ae55b946b90bafd2bbab97244b9bcb1c9ab2976470a776a458';
const aliceChromium='2d18db9d8608b052b6a552ee00ec1e830f93692e928b65ecc67d693bd33fe801';
const aliceDirectory='/home/jw/Build/smirk-p8-deb-20261121/lw-ac2dc5f5/cold-verifier/extension';

// The caller validates this protected scope with requirePrivateP8ExactCase before reading the cold fields.
export function selectedCreatedColdPackage(review,scope){
  if(review.case32===MINIMUM_LTC_CASE){
    const policy=privateAliceP8Policy('ltc-wow');
    const directory='/home/jw/Build/smirk-p8-deb-20261121/lw-a2f6af9e/cold-verifier/extension';
    if(!scope||scope!==privateP8CaptureScopes['ltc-wow']||policy.case32!==MINIMUM_LTC_CASE
      ||hash(canonicalBytes(scope))!==policy.activationReviewSha256||scope.case32!==MINIMUM_LTC_CASE
      ||review.mode!=='run'||review.wallet!=='alice'||review.pairId!=='ltc-wow'
      ||!hex(review.offer?.digest32)||scope.publishedOffer?.digest32!==review.offer.digest32
      ||!hex(policy.artifactSha256)||scope.artifactSha256!==policy.artifactSha256||review.artifactSha256!==scope.artifactSha256
      ||!hex(scope.coldArtifactDigest32)||scope.coldArtifactDigest32===scope.artifactSha256||scope.coldArtifactDigest32===aliceColdArtifact
      ||scope.coldArtifactDirectory!==directory||scope.coldSourceDigest32!==aliceSource||scope.coldChromiumDigest32!==aliceChromium
      ||scope.c8InputReceiptSha256!=='dc3aad0b279ae25fb6a74698c717d06fc998a89506214199680b3d1f36c75c2b')
      throw new P8Refusal('p8-cold-package-scope-changed');
    return Object.freeze({directory,digest32:scope.coldArtifactDigest32,sourceDigest32:aliceSource,chromiumDigest32:aliceChromium});
  }
  const offer=review.case32===aliceCase?aliceOffer
    :review.case32==='c8cfb9a6d052b69d963627ea1b52ce1f343b5695e932b129500efd83cdffb31b'?'216563a36fbc471fd3318427e2c1c667a58e4db59d8311db4c9a86c5612962c8':null;
  if(offer===null)return null;
  const check=condition=>{if(!condition)throw new P8Refusal('p8-cold-package-scope-changed');};
  check(review.mode==='run'&&review.pairId==='ltc-wow'&&review.wallet==='alice'&&review.offer.digest32===offer);
  check(scope&&Object.isFrozen(scope)&&scope.case32===review.case32&&scope.publishedOffer.digest32===offer&&
    scope.coldArtifactDirectory===aliceDirectory&&scope.coldSourceDigest32===aliceSource&&scope.coldChromiumDigest32===aliceChromium&&
    scope.coldArtifactDigest32===aliceColdArtifact&&scope.coldArtifactDigest32!==review.artifactSha256);
  return Object.freeze({directory:aliceDirectory,digest32:scope.coldArtifactDigest32,sourceDigest32:aliceSource,chromiumDigest32:aliceChromium});
}
export async function checkSelectedCreatedColdPackage(selected){
  await checkCreatedColdRecoveryPackage(selected.directory,selected.digest32,selected.chromiumDigest32);
}

// Called inside the original recorder's private-work section, while the same settlement remains open.
export async function verifyOriginallyDownloadedCreatedFile({page,review,selected,backup,password,current,readMetadata,signal}){
  const stamp=async()=>{current();const value=await readMetadata();current();
    return [value.session32,value.graphDigest32,value.unsignedLockTxid,value.checkpointDigest32].join('/');};
  const initial=await stamp();
  const unchanged=async()=>{need(await stamp()===initial,'original-ready-changed');};
  const target=join(review.out,'cold');
  mkdirSync(target,{mode:0o700});
  const action=page.getByTestId('native-settlement-cold-request'),response=page.getByTestId('native-settlement-cold-response');
  await action.waitFor({state:'visible',timeout:10000});need(await action.isEnabled()&&await response.count()===1,'original-preserved');
  await unchanged();
  const [download]=await Promise.all([page.waitForEvent('download',{timeout:10000}),action.click({timeout:10000})]);
  need(download.suggestedFilename()==='smirk-restore-verification-request.json','original-request-name');
  const path=join(target,'original-request.json');await download.saveAs(path);chmodSync(path,0o600);
  const requestBytes=publicFile(path,4096),archive=publicFile(backup.path,32*1024*1024);
  try{
    need(hash(archive)===backup.sha256,'original-archive-changed');await unchanged();
    const result=await runCreatedColdChallenge({caseDirectory:target,extensionDirectory:selected.directory,
      approved:{coldArtifactDigest32:selected.digest32,coldChromiumDigest32:selected.chromiumDigest32,sourceDigest32:selected.sourceDigest32,
        originalRequestDigest32:hash(requestBytes),savedArchiveDigest32:backup.sha256},archive,requestBytes,signal,
      readExistingAlicePassword:async()=>{await unchanged();return password;},
      observeTerminal:terminal=>{writeFileSync(join(target,terminal.phase+'-terminal.json'),canonicalBytes(terminal),{flag:'wx',mode:0o600});}});
    await unchanged();
    need(await response.count()===1&&await response.isEnabled(),'original-response-control');
    const resultPath=join(target,'verified-response.json');writeFileSync(resultPath,canonicalBytes(result),{flag:'wx',mode:0o600});
    await response.setInputFiles(resultPath,{timeout:10000});
    await page.getByTestId('native-settlement-backup-file').getByText(/^Saved recovery file verified\./).waitFor({state:'visible',timeout:10000});
    await unchanged();
  } finally{archive.fill(0);requestBytes.fill(0);}
}
