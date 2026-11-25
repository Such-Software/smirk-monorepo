// Called only by the private capture owner, after it verifies the reviewed package and original downloads.
import {createHash} from 'node:crypto';
import {TextDecoder} from 'node:util';
import {createCreatedColdRecoverySupervisor} from '../../../scripts/lib/native-settlement-recovery-browser.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const need=(condition,cause)=>{if(!condition)throw new Error('Alice cold recovery refused ('+cause+').');};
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
export async function runCreatedColdChallenge({caseDirectory,extensionDirectory,approved,archive,requestBytes,readExistingAlicePassword,observeTerminal}){
  need(exact(approved,['coldArtifactDigest32','sourceDigest32','originalRequestDigest32','savedArchiveDigest32'])&&
    Object.values(approved).every(digest)&&archive instanceof Uint8Array&&requestBytes instanceof Uint8Array&&
    typeof readExistingAlicePassword==='function'&&typeof observeTerminal==='function','owner-input');
  const original=originalRequest(requestBytes,archive,approved.sourceDigest32);
  need(hash(requestBytes)===approved.originalRequestDigest32&&original.file32===approved.savedArchiveDigest32,'download-receipts');
  const artifactDigest32=approved.coldArtifactDigest32;
  const owner=await createCreatedColdRecoverySupervisor({caseDirectory,extensionDirectory,artifactDigest32});
  let challengeReceipt,password;
  try{
    for(const phase of ['import','verify']){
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
  } finally{password=undefined;await owner.close();}
  need(challengeReceipt,'verified-response');
  return challengeReceipt;
}
