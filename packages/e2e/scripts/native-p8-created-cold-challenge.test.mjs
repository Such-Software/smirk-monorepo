import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomBytes} from 'node:crypto';
import {build} from 'esbuild';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=()=>hash(randomBytes(16));
const path=new URL('./native-p8-created-cold-challenge.mjs',import.meta.url);
const built=await build({entryPoints:[path.pathname],platform:'node',format:'esm',bundle:true,write:false,plugins:[{
  name:'inert-chromium',setup(b){b.onResolve({filter:/native-settlement-recovery-browser\.mjs$/},()=>({path:'inert',namespace:'test'}));
    b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const createCreatedColdRecoverySupervisor=(options)=>globalThis.__coldOwnerTest(options)'}));},
}]});
const {runCreatedColdChallenge}=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64'));

test('the two retired browsers bind original downloads, preserve challenge scope, and read the enrolled carrier once',async()=>{
 for(const mode of ['normal','changed-request','wrong-source','changed-file','bad-import','wrong-tag-file','incomplete-retirement']){
  const archive=randomBytes(128),password=randomBytes(24).toString('hex'),file32=hash(archive),nonce32=digest();
  const source={algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1',nativeInputsDigest32:digest(),productGlueDigest32:digest(),
    productWasmDigest32:digest(),sourceCommit40:randomBytes(20).toString('hex'),walletWasmDigest32:digest()};
  const expected={source,caseId:digest(),descriptorDigest32:digest(),metadataDigest32:digest(),backendUrl:'https://api.smirk.cash/api/v1',apiStyle:'namespaced'};
  const requestBytes=Buffer.from(JSON.stringify({file32,nonce32,expected}));
  const tag=digest(),approved={coldArtifactDigest32:digest(),sourceDigest32:hash(JSON.stringify(source)),savedArchiveDigest32:file32,originalRequestDigest32:hash(requestBytes)};
  if(mode==='changed-request')approved.originalRequestDigest32=digest();
  if(mode==='wrong-source')approved.sourceDigest32=digest();
  if(mode==='changed-file')archive.fill(0);
  const phases=[],observations=[];let passwords=0,closed=false,created=false;
  globalThis.__coldOwnerTest=async options=>{created=true;assert.equal(options.artifactDigest32,approved.coldArtifactDigest32);return{
    async runPhase(phase,work,observe){
      phases.push(phase);
      await work({page:{async evaluate(_fn,data){
        assert.equal(hash(Uint8Array.from(data.archive)),file32);assert.equal(data.password===password,true);assert.deepEqual(data.expected,expected);
        if(phase==='import')return{kind:'created-archive-quarantine-import',state:'imported-awaiting-historical-verification',phase,
          archiveDigest32:file32,caseId:mode==='bad-import'?digest():expected.caseId,metadataDigest32:expected.metadataDigest32,resourcesRetired:true};
        return{kind:'created-cold-archive-verification',phase,archiveDigest32:mode==='wrong-tag-file'?digest():file32,tag,resourcesRetired:true};
      }}});
      const t={phase,ok:true,workCompleted:true,retirementUnknown:false,pendingTasks:0,deniedApplicationRequests:0,
        profile:{retained:true},ownedPageTerminal:true,process:{directChildTerminal:true,groupAbsent:!(phase==='verify'&&mode==='incomplete-retirement'),cdpDisconnected:true},artifactDigest32:approved.coldArtifactDigest32};
      await observe(t);return t;
    },async close(){closed=true;},
  };};
  try{
   const result=runCreatedColdChallenge({caseDirectory:'inert',extensionDirectory:'inert',approved,archive,requestBytes,
     readExistingAlicePassword:async()=>{passwords++;return password;},observeTerminal:t=>observations.push(t.phase)});
   if(mode==='normal'){
     assert.equal((await result).tag,tag);assert.deepEqual(phases,['import','verify']);assert.deepEqual(phases,observations);assert.equal(passwords,1);assert(closed);
   }else{
     await assert.rejects(result);
     if(['changed-request','wrong-source','changed-file'].includes(mode)){assert(!created);assert.equal(passwords,0);}
     else assert(closed);
   }
  }finally{delete globalThis.__coldOwnerTest;}
 }
});
