/** Offline c8 import input binding. Read-only two-phase quarantine, no original popup or swap actions. */
import { createHash } from 'node:crypto';
import { createReadStream, fstatSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const base='/home/jw/Build/smirk-p8-deb-20261121/lw-c8cfb9a6';
const cold='/home/jw/Build/smirk-p8-deb-20261121/lw-c8cfb9a6/i2-cold-verifier/extension';
const original=join(base,'capture');
const stage=join(base,'i2'),target=join(stage,'quarantine'),reviewPath=join(stage,'review.json');
const case32='c8cfb9a6d052b69d963627ea1b52ce1f343b5695e932b129500efd83cdffb31b';
const selector='packages/e2e/scripts/native-p8-c8-cold-import-selection.json';
const failedController='3aac4a169b4611e79017c29bb3f36c8764ea4ccb';
const importController='300af66a944afda029ae1e39ab4e6a739ffc4e24';
const coldBuildController='e9ee26fd9f2252ef8565a31a054eaebb4c00a662';
const entry='packages/e2e/scripts/native-p8-created-cold-challenge.mjs';
const entrySha256='e9e88b2a2a22bec2975f9d97873c0507f3506922ef5d38a3c3e1a2afec686560';
const approval=Object.freeze({
  coldArtifactDigest32:'26ac367e47b998cbcd842a14f4f7328c20b9fba3fb7a60e028617ac106e302ee',
  coldChromiumDigest32:'2d18db9d8608b052b6a552ee00ec1e830f93692e928b65ecc67d693bd33fe801',
  sourceDigest32:'4e89002704355187e4d71ab1c645f9f4ae03f0a6dec306a5e4688e36d97c2f05',
  originalRequestDigest32:'6dfaf0948457e14d8dc62c03b4601adfbc0441498c97f6015a141e1d1bf0efbd',
  savedArchiveDigest32:'dd47739d0602d508fe7249e98a3e5cb42e08a24a45556fe7bfcab20c5757b839',
});
const need=(condition,cause)=>{if(!condition)throw Error(cause);};
const hash=raw=>createHash('sha256').update(raw).digest('hex');

async function load(checkout,pin){
  need(process.platform==='linux'&&process.getuid()===1000&&process.geteuid()===1000
    &&process.execArgv.length===0&&resolve(checkout)===checkout&&realpathSync(checkout)===checkout
    &&/^[a-f0-9]{40}$/.test(pin),'exact-cold-import-checkout');
  const git=(...args)=>execFileSync('/usr/bin/git',['-C',checkout,...args],{encoding:'utf8',timeout:10000,
    env:{HOME:'/home/jw',PATH:'/usr/bin:/bin',LC_ALL:'C',GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1'}}).trim();
  const remote='ssh://such-git@git.such.software:2222/such-gitea/smirk-monorepo.git';
  const history=git('rev-list','--first-parent','refs/remotes/such-gitea/main').split('\n');
  need(git('remote','get-url','such-gitea')===remote&&git('rev-parse','HEAD')===pin
    &&history.includes(pin)&&history.includes(failedController)&&history.includes(importController)&&history.includes(coldBuildController)
    &&history.indexOf(pin)<history.indexOf(coldBuildController)
    &&history.indexOf(coldBuildController)<history.indexOf(importController)
    &&history.indexOf(importController)<history.indexOf(failedController)
    &&git('status','--porcelain','--untracked-files=all')==='','exact-cold-import-protected-pin');
  need(hash(readFileSync(join(checkout,entry)))===entrySha256,'cold-import-diagnostic-source');
  const entryModule=await import(pathToFileURL(join(checkout,entry)));
  const {publicFile,canonicalBytes}=await import(pathToFileURL(join(checkout,'packages/e2e/scripts/native-p8-live-policy.mjs')));
  for(const [file,expected] of [
    ['capture/browser-retirement.json','dd75789e49922b8b69f2e816973c71cb22e1cde2335cc4870caf9d40f5b8d7cf'],
    ['capture/cold/import-terminal.json','56ffb6c2528a7dfa9c4fa67b328e448ad9f9957c3da1e38fa8d7232df75009b4'],
    ['password-parent-ltc-wow/node-retirement.json','4df552d08d3a77654e9110035c4473c5afde32a1de2185b32b9ad75ad29a53b3'],
    ['i1/parent/node-retirement.json','4df552d08d3a77654e9110035c4473c5afde32a1de2185b32b9ad75ad29a53b3'],
    ['i1/parent/parent-result.json','1898264cc316ad8c403b6436985cc9a15fe71859a2e4c1912c1eef2a5e4c5ca5'],
    ['i1/quarantine/import-terminal.json','662a0435ab8de7f495867527f465942bd536061ec35c4b00c26f6d1c43a8cc78'],
  ])need(hash(publicFile(join(base,file),32768))===expected,'original-cold-import-retirement');
  for(const marker of ['fund-lock','msg4','msg5'])
    need(!lstatSync(join(original,marker+'.intent.json'),{throwIfNoEntry:false}),'original-cold-import-effect-present');
  for(const path of ['i1/previous-alice-machine-runner.mjs','i1/quarantine/verify-terminal.json'])
    need(!lstatSync(join(base,path),{throwIfNoEntry:false}),'original-cold-import-retirement');
  need(!lstatSync(target,{throwIfNoEntry:false}),'cold-import-quarantine-already-present');
  const requestBytes=publicFile(join(original,'cold/original-request.json'),4096);
  const archive=publicFile(join(original,'original-product-recovery.smkr'),32*1024*1024);
  try {
    need(hash(requestBytes)===approval.originalRequestDigest32&&hash(archive)===approval.savedArchiveDigest32,'original-cold-import-bytes');
    await entryModule.checkSelectedCreatedColdPackage({directory:cold,digest32:approval.coldArtifactDigest32,chromiumDigest32:approval.coldChromiumDigest32});
    return {entryModule,requestBytes,archive,canonicalBytes};
  }catch(error){requestBytes.fill(0);archive.fill(0);throw error;}
}

/** Only an independently reviewed custody parent may supply the enrolled reader. */
export async function verifyOriginalC8Archive({checkout,pin,readExistingAlicePassword,signal}){
  need(typeof readExistingAlicePassword==='function'&&signal instanceof AbortSignal,'reviewed-parent-required');
  signal.throwIfAborted();
  const {entryModule,requestBytes,archive,canonicalBytes}=await load(checkout,pin);
  try{
    mkdirSync(target,{mode:0o700});
    const caseDirectory=target;
    let used=false;
    await entryModule.runCreatedColdChallenge({
      caseDirectory,extensionDirectory:cold,approved:approval,archive,requestBytes,signal,
      readExistingAlicePassword:async()=>{need(!used,'cold-password-once');used=true;return readExistingAlicePassword();},
      observeTerminal:value=>{
        need(['import','verify'].includes(value.phase),'cold-verify-terminal-phase');
        writeFileSync(join(caseDirectory,value.phase+'-terminal.json'),canonicalBytes(value),{flag:'wx',mode:0o600});
      },
    });
  }finally{requestBytes.fill(0);archive.fill(0);}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  let credential;
  try {
    const [mode,reviewArgument,expected]=process.argv.slice(2);
    const root=fileURLToPath(new URL('../../../',import.meta.url)).replace(/\/$/,'');
    const {publicFile,canonicalBytes}=await import('./native-p8-live-policy.mjs');
    const selected=publicFile(join(root,selector),4096),selection=JSON.parse(selected);
    need(selection!==null,'cold-import-selection-closed');
    need(process.argv.length===5&&['--check','--verify-owned'].includes(mode)&&reviewArgument===reviewPath
      &&/^[a-f0-9]{64}$/.test(expected)&&selection.case32===case32&&selection.kind==='c8-cold-saved-case-verification'
      &&selection.financialAuthority===false,'cold-import-arguments');
    const raw=publicFile(reviewArgument,4096),review=JSON.parse(raw);
    need(hash(raw)===expected&&canonicalBytes(review).equals(raw)&&
      Object.keys(review).sort().join(',')==='case32,controllerSourceCommit40,expiresAt,financialAuthority,kind,schema'&&
      review.schema===1&&review.kind===selection.kind&&review.case32===case32&&review.financialAuthority===false&&
      Number.isSafeInteger(review.expiresAt)&&0<review.expiresAt-Date.now()&&review.expiresAt-Date.now()<=1800000,'cold-import-review');
    if(mode==='--check'){
      const {requestBytes,archive}=await load(root,review.controllerSourceCommit40);
      requestBytes.fill(0);archive.fill(0);
      process.stdout.write(JSON.stringify({schema:1,kind:'c8-offline-cold-import-preflight',caseInputsVerified:true,financialAuthority:false})+'\n');
    }else{
      const parent=process.ppid;
      const pidRoot='/proc/'+parent;
      const parentImage=realpathSync('/usr/bin/python3');
      const argv=['/usr/bin/python3','-I','-B',join(root,'scripts/native-p8-c8-cold-import-parent.py'),
        '--run','--review',reviewPath,'--expect-review',expected];
      need(fstatSync(3).isFIFO()&&realpathSync(pidRoot+'/exe')===parentImage&&
        readFileSync(pidRoot+'/cmdline').equals(Buffer.from(argv.join('\0')+'\0')),'cold-import-private-parent');
      const controller=new AbortController(),cancel=()=>controller.abort();
      const timer=setInterval(()=>{if(process.ppid!==parent||Date.now()>=review.expiresAt)cancel();},250);
      process.on('SIGTERM',cancel);process.on('SIGINT',cancel);
      try {
        const {readRemoteFundingPassword}=await import('../../../scripts/controlled-browser-stock-funding-remote-owner.mjs');
        credential=await readRemoteFundingPassword(createReadStream(null,{fd:3,autoClose:true}),controller.signal);
        await verifyOriginalC8Archive({checkout:root,pin:review.controllerSourceCommit40,signal:controller.signal,
          readExistingAlicePassword:async()=>credential});
        process.stdout.write(JSON.stringify({schema:1,kind:'created-cold-saved-case-verification',verified:true,ok:true,cause:'none',financialAuthority:false})+'\n');
      }finally{credential='';clearInterval(timer);process.off('SIGTERM',cancel);process.off('SIGINT',cancel);}
    }
  }catch(error){
    const safe=typeof error?.message==='string'&&/^[a-z][a-z0-9-]{1,80}$/.test(error.message);
    process.stdout.write(JSON.stringify({schema:1,kind:'created-cold-saved-case-verification',verified:false,
      ok:false,cause:safe?error.message:'cold-import-refused',financialAuthority:false})+'\n');
    process.exitCode=1;
  }
}
