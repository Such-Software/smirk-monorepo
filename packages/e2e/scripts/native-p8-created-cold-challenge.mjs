// Called only by the private capture owner, after it verifies the reviewed package and original downloads.
import {createHash} from 'node:crypto';
import {TextDecoder} from 'node:util';
import {mkdirSync,writeFileSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {publicFile,canonicalBytes,P8Refusal} from './native-p8-live-policy.mjs';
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

async function evaluatePhase(page,input){
  try {
    return await page.evaluate(async data=>{
      const archive=Uint8Array.from(data.archive);
      try{
        const entry=await import(chrome.runtime.getURL('recovery.js'));
        return await entry.runNativeSettlementRecovery({archive,archiveDigest32:data.file32,password:data.password,expected:data.expected,
          ...(data.phase==='verify'?{coldChallenge:{file32:data.file32,nonce32:data.nonce32}}:{})});
      } catch {return null;}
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
export async function runCreatedColdChallenge({caseDirectory,extensionDirectory,approved,archive,requestBytes,readExistingAlicePassword,observeTerminal,signal}){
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
    for(const phase of ['import','verify']){
      signal?.throwIfAborted();
      const terminal=await owner.runPhase(phase,async({page})=>{
        if(phase==='import')password=await readExistingAlicePassword();
        need(typeof password==='string'&&password.length>0&&password.length<=1024,'password-carrier');
        need(hash(archive)===original.file32,'saved-file-changed');
        const result=await evaluatePhase(page,{phase,...original,archive:Array.from(archive),password});
        need(result?.phase===phase&&result.resourcesRetired===true&&result.archiveDigest32===original.file32,'entry');
        if(phase==='import'){
          need(result.kind==='created-archive-quarantine-import'&&result.state==='imported-awaiting-historical-verification'&&
              result.caseId===original.expected.caseId&&result.metadataDigest32===original.expected.metadataDigest32,'import-association');
        }else{
          need(exact(result,['kind','phase','resourcesRetired','archiveDigest32','tag'])&&
              result.kind==='created-cold-archive-verification'&&digest(result.tag),'authenticated-restart');
          challengeReceipt=Object.freeze({...result});
        }
      },observeTerminal);
      need(validTerminal(terminal,phase,artifactDigest32),'phase-retirement');
    }
  } finally{password=undefined;try{await owner.close();}finally{signal?.removeEventListener('abort',abort);}}
  signal?.throwIfAborted();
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
