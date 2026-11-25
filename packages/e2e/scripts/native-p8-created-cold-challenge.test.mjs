import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomBytes} from 'node:crypto';
import {build} from 'esbuild';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=()=>hash(randomBytes(16));
const path=new URL('./native-p8-created-cold-challenge.mjs',import.meta.url);
const built=await build({entryPoints:[path.pathname],platform:'node',format:'esm',bundle:true,write:false,plugins:[{
  name:'inert-chromium',setup(b){b.onResolve({filter:/native-settlement-recovery-browser\.mjs$/},()=>({path:'inert',namespace:'test'}));
    b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const createCreatedColdRecoverySupervisor=(options,tool)=>globalThis.__coldOwnerTest(options,tool),checkCreatedColdRecoveryPackage=(...args)=>globalThis.__checkColdPackage(...args)'}));},
}]});
const {runCreatedColdChallenge,runCreatedColdImportDiagnostic,selectedCreatedColdPackage,checkSelectedCreatedColdPackage,verifyOriginallyDownloadedCreatedFile}=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64'));

test('the two retired browsers bind original downloads, preserve challenge scope, and read the enrolled carrier once',async()=>{
 for(const mode of ['normal','changed-request','wrong-source','changed-file','bad-import','wrong-tag-file','incomplete-retirement']){
  const archive=randomBytes(128),password=randomBytes(24).toString('hex'),file32=hash(archive),nonce32=digest();
  const source={algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1',nativeInputsDigest32:digest(),productGlueDigest32:digest(),
    productWasmDigest32:digest(),sourceCommit40:randomBytes(20).toString('hex'),walletWasmDigest32:digest()};
  const expected={source,caseId:digest(),descriptorDigest32:digest(),metadataDigest32:digest(),backendUrl:'https://api.smirk.cash/api/v1',apiStyle:'namespaced'};
  const requestBytes=Buffer.from(JSON.stringify({file32,nonce32,expected}));
  const tag=digest(),approved={coldArtifactDigest32:digest(),coldChromiumDigest32:digest(),sourceDigest32:hash(JSON.stringify(source)),savedArchiveDigest32:file32,originalRequestDigest32:hash(requestBytes)};
  if(mode==='changed-request')approved.originalRequestDigest32=digest();
  if(mode==='wrong-source')approved.sourceDigest32=digest();
  if(mode==='changed-file')archive.fill(0);
  const phases=[],observations=[];let passwords=0,closed=false,created=false;
  globalThis.__coldOwnerTest=async (options,tool)=>{assert.equal(tool,approved.coldChromiumDigest32);created=true;assert.equal(options.artifactDigest32,approved.coldArtifactDigest32);return{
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

test('import-only diagnosis retires quarantine and never reaches the verify phase or emits a challenge tag',async()=>{
 const archive=randomBytes(128),file32=hash(archive),source={algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1',
   nativeInputsDigest32:digest(),productGlueDigest32:digest(),productWasmDigest32:digest(),
   sourceCommit40:randomBytes(20).toString('hex'),walletWasmDigest32:digest()};
 const expected={source,caseId:digest(),descriptorDigest32:digest(),metadataDigest32:digest(),backendUrl:'https://api.smirk.cash/api/v1',apiStyle:'namespaced'};
 const requestBytes=Buffer.from(JSON.stringify({file32,nonce32:digest(),expected}));
 const approved={coldArtifactDigest32:digest(),coldChromiumDigest32:digest(),sourceDigest32:hash(JSON.stringify(source)),
   savedArchiveDigest32:file32,originalRequestDigest32:hash(requestBytes)};
 const phases=[];
 let closed=false;
 globalThis.__coldOwnerTest=async()=>({async runPhase(phase,work,observe){
   phases.push(phase);assert.equal(phase,'import');
   await work({page:{evaluate:async(_run,data)=>{
     assert.equal(data.phase,'import');
     return {kind:'created-archive-quarantine-import',state:'imported-awaiting-historical-verification',phase,
       archiveDigest32:file32,caseId:expected.caseId,metadataDigest32:expected.metadataDigest32,resourcesRetired:true};
   }}});
   const terminal={phase,ok:true,workCompleted:true,retirementUnknown:false,pendingTasks:0,deniedApplicationRequests:0,
    profile:{retained:true},ownedPageTerminal:true,process:{directChildTerminal:true,groupAbsent:true,cdpDisconnected:true},artifactDigest32:approved.coldArtifactDigest32};
   await observe(terminal);return terminal;
 },async close(){closed=true;}});
 try{
   const result=await runCreatedColdImportDiagnostic({caseDirectory:'inert',extensionDirectory:'inert',approved,archive,requestBytes,
     readExistingAlicePassword:async()=> 'fixture-password',observeTerminal:value=>assert.equal(value.phase,'import')});
   assert.deepEqual(phases,['import']);assert.equal(closed,true);
   assert.deepEqual(result,{schema:1,kind:'created-cold-import-diagnostic',imported:true,financialAuthority:false});
 }finally{delete globalThis.__coldOwnerTest;}
});

test('the retired import preserves only the finite entry failure and never begins verification',async()=>{
 const archive=randomBytes(128),file32=hash(archive);
 const source={algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1',nativeInputsDigest32:digest(),productGlueDigest32:digest(),
   productWasmDigest32:digest(),sourceCommit40:randomBytes(20).toString('hex'),walletWasmDigest32:digest()};
 const expected={source,caseId:digest(),descriptorDigest32:digest(),metadataDigest32:digest(),backendUrl:'https://api.smirk.cash/api/v1',apiStyle:'namespaced'};
 const requestBytes=Buffer.from(JSON.stringify({file32,nonce32:digest(),expected}));
 const approved={coldArtifactDigest32:digest(),coldChromiumDigest32:digest(),sourceDigest32:hash(JSON.stringify(source)),
   savedArchiveDigest32:file32,originalRequestDigest32:hash(requestBytes)};
 const exact={schema:1,kind:'native-settlement-recovery-entry-refusal',phase:'import',stage:'header-stage',causeKind:'core-backup',cause:'restore_header_readback'};
 for(const diagnostic of [exact,{...exact,phase:'verify'},{...exact,cause:'foreign-label'},{...exact,extra:'foreign private bytes'}]){
  const observed=[];
  let closed=false;
  globalThis.__coldOwnerTest=async()=>({async runPhase(phase,work,observe){
   assert.equal(phase,'import');
   try{
    await work({page:{evaluate:async()=>({schema:1,kind:'native-settlement-recovery-entry-refused',diagnostic})}});
   }finally{await observe({phase,ok:false,workCompleted:false,process:{groupAbsent:true}});}
   assert.fail('a refusal cannot complete import');
  },async close(){closed=true;}});
  try{
   await assert.rejects(runCreatedColdChallenge({caseDirectory:'inert',extensionDirectory:'inert',approved,archive,requestBytes,
     readExistingAlicePassword:async()=> 'fixture-password',observeTerminal:value=>observed.push(value)}),
    {message:diagnostic===exact?'p8-cold-entry':'p8-cold-entry-diagnostic'});
   assert.equal(closed,true);
   assert.deepEqual(observed,[{phase:'import',ok:false,workCompleted:false,process:{groupAbsent:true},
      ...(diagnostic===exact?{entryDiagnostic:exact}:{})}]);
  }finally{delete globalThis.__coldOwnerTest;}
 }
});

test('the exact original offer binds the cold package and browser through the reviewed capture scope',async()=>{
 const review={mode:'run',case32:'ac2dc5f5a9ce9aac5c3df0d0cca01b3a6c7aa358f8fca132342ab4e7eb8f8a5c',pairId:'ltc-wow',wallet:'alice',artifactSha256:digest(),
   offer:{digest32:'9eebeab1e9a48dad3aa271f54e9f808b1997583e773b1df25d3e59f2da59b323'}};
 const scope=Object.freeze({case32:review.case32,publishedOffer:review.offer,coldArtifactDirectory:'/home/jw/Build/smirk-p8-deb-20261121/lw-ac2dc5f5/cold-verifier/extension',
   coldArtifactDigest32:'87b98f5239a8f3ae55b946b90bafd2bbab97244b9bcb1c9ab2976470a776a458',coldSourceDigest32:'4e89002704355187e4d71ab1c645f9f4ae03f0a6dec306a5e4688e36d97c2f05',coldChromiumDigest32:'2d18db9d8608b052b6a552ee00ec1e830f93692e928b65ecc67d693bd33fe801'});
 const selected=selectedCreatedColdPackage(review,scope);
 globalThis.__checkColdPackage=(...args)=>assert.deepEqual(args,[scope.coldArtifactDirectory,scope.coldArtifactDigest32,scope.coldChromiumDigest32]);
 try{await checkSelectedCreatedColdPackage(selected);}finally{delete globalThis.__checkColdPackage;}
 for(const changes of [{wallet:'bob'},{pairId:'btc-xmr'},{mode:'assess'},{offer:{digest32:digest()}}])assert.throws(()=>selectedCreatedColdPackage({...review,...changes},scope));
 assert.equal(selectedCreatedColdPackage({...review,case32:digest()},scope),null);
 for(const changes of [{coldArtifactDirectory:'/tmp/other'},{coldArtifactDigest32:review.artifactSha256},{coldChromiumDigest32:digest()},{coldSourceDigest32:digest()}])
   assert.throws(()=>selectedCreatedColdPackage(review,Object.freeze({...scope,...changes})));
 assert.throws(()=>selectedCreatedColdPackage(review,null));
 const incoming={...review,case32:'c8cfb9a6d052b69d963627ea1b52ce1f343b5695e932b129500efd83cdffb31b',
  offer:{digest32:'216563a36fbc471fd3318427e2c1c667a58e4db59d8311db4c9a86c5612962c8'}};
 const incomingScope=Object.freeze({...scope,case32:incoming.case32,publishedOffer:incoming.offer});
 assert.deepEqual(selectedCreatedColdPackage(incoming,incomingScope),selected);
 assert.throws(()=>selectedCreatedColdPackage(incoming,scope));
 assert.throws(()=>selectedCreatedColdPackage({...incoming,offer:review.offer},incomingScope));
});

test('the minimum case cannot skip cold verification and only its selected original offer and new graph qualify',async()=>{
 const case32='a2f6af9e177824ad7657fe289f73eeb56c9a7a15905e3d2c5cc4eb8ac4a4edaf';
 const review={mode:'run',case32,pairId:'ltc-wow',wallet:'alice',artifactSha256:digest(),offer:{digest32:digest()}};
 const scope=Object.freeze({case32,artifactSha256:review.artifactSha256,publishedOffer:review.offer,
   coldArtifactDirectory:'/home/jw/Build/smirk-p8-deb-20261121/lw-a2f6af9e/cold-verifier/extension',
   coldSourceDigest32:'4e89002704355187e4d71ab1c645f9f4ae03f0a6dec306a5e4688e36d97c2f05',
   coldChromiumDigest32:'2d18db9d8608b052b6a552ee00ec1e830f93692e928b65ecc67d693bd33fe801',
   coldArtifactDigest32:digest(),c8InputReceiptSha256:'dc3aad0b279ae25fb6a74698c717d06fc998a89506214199680b3d1f36c75c2b'});
 assert.throws(()=>selectedCreatedColdPackage(review,scope));
 const {canonicalBytes}=await import('./native-p8-live-policy.mjs');
 const fake=await build({entryPoints:[path.pathname],platform:'node',format:'esm',bundle:true,write:false,plugins:[{
   name:'quarantined-case',setup(b){
     b.onResolve({filter:/native-settlement-recovery-browser\.mjs$/},()=>({path:'browser',namespace:'fixture'}));
     b.onResolve({filter:/native-p8-live-selection\.mjs$/},()=>({path:'source-scope',namespace:'fixture'}));
     b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:a.path==='browser'
       ?'export const checkCreatedColdRecoveryPackage=()=>{throw Error("inert")},createCreatedColdRecoverySupervisor=checkCreatedColdRecoveryPackage'
       :'export const privateP8CaptureScopes=globalThis.__minimumScope,privateAliceP8Policy=()=>globalThis.__minimumPolicy'}));
   },
 }]});
 globalThis.__minimumScope={'ltc-wow':scope};
 globalThis.__minimumPolicy={case32,artifactSha256:scope.artifactSha256,activationReviewSha256:hash(canonicalBytes(scope))};
 try{
   const {selectedCreatedColdPackage:select}=await import('data:text/javascript;base64,'+Buffer.from(fake.outputFiles[0].contents).toString('base64'));
   assert.equal(select(review,scope).digest32,scope.coldArtifactDigest32);
   assert.throws(()=>select(review,{...scope}));
   assert.throws(()=>select({...review,offer:{digest32:digest()}},scope));
   for(const drift of [{coldArtifactDigest32:scope.artifactSha256},{coldSourceDigest32:digest()},{c8InputReceiptSha256:digest()},
     {coldChromiumDigest32:digest()},{coldArtifactDirectory:'/elsewhere'}]){
     const changed=Object.freeze({...scope,...drift});globalThis.__minimumScope['ltc-wow']=changed;
     globalThis.__minimumPolicy.activationReviewSha256=hash(canonicalBytes(changed));assert.throws(()=>select(review,changed));
   }
 }finally{delete globalThis.__minimumScope;delete globalThis.__minimumPolicy;}
});

test('the original Ready UI verifies the returned file after both cold children retire and rejects a replaced case',async()=>{
 const {mkdtemp,writeFile,readFile,realpath,rm}=await import('node:fs/promises'),{join}=await import('node:path'),{tmpdir}=await import('node:os');
 for(const changeCase of [false,true]){
   const out=await mkdtemp(join(await realpath(tmpdir()),'smirk-original-cold-unit-')),archive=randomBytes(64),file32=hash(archive),nonce32=digest();
   const source={algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1',nativeInputsDigest32:digest(),productGlueDigest32:digest(),
    productWasmDigest32:digest(),sourceCommit40:randomBytes(20).toString('hex'),walletWasmDigest32:digest()};
   const expected={source,caseId:digest(),descriptorDigest32:digest(),metadataDigest32:digest(),backendUrl:'https://api.smirk.cash/api/v1',apiStyle:'namespaced'};
   let metadata={session32:digest(),graphDigest32:digest(),unsignedLockTxid:digest(),checkpointDigest32:digest()},requested=false,restored=false,accepted=false,visible=false;
   const tag=digest(),original={file32,nonce32,expected},artifactDigest32=digest(),backup={path:join(out,'archive'),sha256:file32};
   const page={waitForEvent:async()=>({suggestedFilename:()=>'smirk-restore-verification-request.json',async saveAs(file){assert(requested);await writeFile(file,JSON.stringify(original),{mode:0o600});}}),
     getByTestId(id){
       if(id==='native-settlement-cold-request')return{waitFor:async()=>{},isEnabled:async()=>true,click:async()=>{requested=true;}};
       if(id==='native-settlement-cold-response')return{count:async()=>1,isEnabled:async()=>true,async setInputFiles(file){assert(restored);assert.equal(JSON.parse(await readFile(file)).tag,tag);accepted=true;}};
       assert.equal(id,'native-settlement-backup-file');return{getByText:()=>({waitFor:async()=>{assert(accepted);visible=true;}})};
     }};
   globalThis.__coldOwnerTest=async()=>({async runPhase(phase,work,observe){
     await work({page:{evaluate:async()=>phase==='verify'?{kind:'created-cold-archive-verification',phase,archiveDigest32:file32,tag,resourcesRetired:true}:
       {kind:'created-archive-quarantine-import',phase,state:'imported-awaiting-historical-verification',archiveDigest32:file32,caseId:expected.caseId,metadataDigest32:expected.metadataDigest32,resourcesRetired:true}}});
     const t={phase,ok:true,workCompleted:true,retirementUnknown:false,pendingTasks:0,deniedApplicationRequests:0,ownedPageTerminal:true,profile:{retained:true},
       process:{directChildTerminal:true,groupAbsent:true,cdpDisconnected:true},artifactDigest32};
     await observe(t);return t;
   },async close(){restored=true;if(changeCase)metadata={...metadata,checkpointDigest32:digest()};}});
   try{
     await writeFile(backup.path,archive,{mode:0o600});
     const task=verifyOriginallyDownloadedCreatedFile({page,review:{out},selected:{directory:'inert',digest32:artifactDigest32,sourceDigest32:hash(JSON.stringify(source)),chromiumDigest32:digest()},
       backup,password:randomBytes(24).toString('hex'),current(){},readMetadata:async()=>metadata,signal:new AbortController().signal});
     if(changeCase){await assert.rejects(task);assert(!accepted);}
     else{await task;assert(accepted&&visible);const terminal=JSON.parse(await readFile(join(out,'cold','verify-terminal.json')));assert(terminal.ok);}
   }finally{delete globalThis.__coldOwnerTest;await rm(out,{recursive:true,force:true});}
 }
});
