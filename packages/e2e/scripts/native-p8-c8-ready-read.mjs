/** Closed original C8 Ready read through the existing Alice custody parent. No stock channel. */
import {createReadStream,fstatSync,lstatSync,mkdirSync,readFileSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {canonicalBytes,decodePublic,exact,hash,hex,need,publicFile} from './native-p8-live-policy.mjs';
import {c8OwnerMayRelease,driveC8DiagnosticPage} from './native-c8-ready-diagnostic.mjs';

const root=resolve(fileURLToPath(new URL('../../../',import.meta.url)));
const base='/home/jw/Build/smirk-p8-deb-20261121/lw-c8cfb9a6';
const stage=join(base,'ready-read'),out=join(stage,'out'),reviewPath=join(stage,'review.json');
const selector=join(root,'packages/e2e/scripts/native-p8-c8-ready-read-selection.json');
const parentPath=join(root,'scripts/native-p8-c8-cold-import-parent.py');
const ownerDirectory='/home/jw/Build/smirk-ltc-funded-recovery-20261104';
const profile='/home/jw/Build/smirk-first-native-r6-case-20261027/alice-vault-profile-r1';
const case32='c8cfb9a6d052b69d963627ea1b52ce1f343b5695e932b129500efd83cdffb31b';
const purpose='private-alice-c8-ready-observation';
const envelopeSha256='6fc30dae046767f3d1acd561e5bf2eb4ef374a3167b0f2455a2c42c1f347f335';
const bindings=Object.freeze({
 archive:[join(base,'capture/original-product-recovery.smkr'),32*1024*1024,'dd47739d0602d508fe7249e98a3e5cb42e08a24a45556fe7bfcab20c5757b839'],
 requestIdentity:[join(stage,'request-identity.json'),4096,'225d9b30a0d52b4eb27e94af3e123c8986048b71a6028a050704821678f0df60'],
 ownedInput:[join(stage,'owned-input.json'),4096,'29af0c30eb92111a9438789316b1fd5c7d3d2da1071c048ff800003e04a640f9'],
});
const absent=path=>!lstatSync(path,{throwIfNoEntry:false});

// Only a separately reviewed original-origin graph and owner may launch this page.
const reviewedC8Diagnostic=Object.freeze({"artifactDigest32":"14a5d490068cb4a72bfa304710f3eb77c1cf81387b2d473093ecd29713114950","chromiumSha256":"2d18db9d8608b052b6a552ee00ec1e830f93692e928b65ecc67d693bd33fe801","expiresAt":1795628580000,"extension":"/home/jw/Build/smirk-first-native-r6-case-20261027/prepared/extension","extensionId":"bleihakflfjkkellikdlfjkgbcbmcmil","profile":"/home/jw/Build/smirk-first-native-r6-case-20261027/alice-vault-profile-r1","profileIdentitySha256":"eff676f247f6c21288985b5c1b8ec7aa5eacab0ebf2787f927846e913081b76e","reviewSha256":"5f43b20d35bfd9b49953c3a9c7cd69d975ad3960bcde751793c22bb725a64dc0"});
export function requireC8DiagnosticReview(reviewSha256){
 if(reviewedC8Diagnostic===null)throw new Error('c8-diagnostic-launch-closed');
 if(reviewedC8Diagnostic.reviewSha256!==reviewSha256)throw new Error('c8-diagnostic-exact-review');
 return reviewedC8Diagnostic;
}

// The reviewed owner supplies the already isolated original-profile binding and native carrier.
export async function launchC8ReadyDiagnostic(reviewSha256,{acquireOwner,browserOptions,readInput,observeRetirement}){
 const review=requireC8DiagnosticReview(reviewSha256);
 if(browserOptions.profile!==review.profile||browserOptions.extension!==review.extension||
    browserOptions.expectedExtensionId!==review.extensionId||browserOptions.expectedExecutableSha256!==review.chromiumSha256||
    !Number.isSafeInteger(browserOptions.workTimeoutMs)||Date.now()+browserOptions.workTimeoutMs>=review.expiresAt)
  throw new Error('c8-diagnostic-browser-binding');
 const {withRetainedFundingBrowser}=await import('./controlled-browser-funding-browser.mjs');
 const {checkC8DiagnosticPackage}=await import('../../../scripts/lib/native-settlement-recovery-browser.mjs');
 await checkC8DiagnosticPackage(review.extension,review.artifactDigest32);
 const release=await acquireOwner();
 let browserStarted=false,browserRetired=false,inputRequested=false,pageVerified=false;
 try{
  await checkC8DiagnosticPackage(review.extension,review.artifactDigest32);
  browserStarted=true;
  const result=await withRetainedFundingBrowser(browserOptions,async ({context,origin,assertCurrent})=>{
   const current=()=>{assertCurrent();if(Date.now()>=review.expiresAt)throw new Error('c8-diagnostic-review-expired');};
   return driveC8DiagnosticPage({context,origin,assertCurrent:current,readInput:()=>{
    inputRequested=true;
    return readInput();
   }});
  },async terminal=>{
   await observeRetirement(terminal);
   browserRetired=terminal.terminal===true&&terminal.normalExit===true&&terminal.groupAbsent===true&&terminal.retirementErrors===0;
  });
  if(!browserRetired)throw new Error('c8-diagnostic-browser-retirement');
  pageVerified=result.value?.kind==='private-c8-native-ready-unfunded'&&result.value.resourcesRetired===true;
  return result;
 }finally{await release(c8OwnerMayRelease({browserStarted,browserRetired,inputRequested,pageVerified}));}
}

function captureEvidence(){
 return Object.fromEntries(Object.entries(bindings).map(([key,[path,limit,digest]])=>{
  const raw=publicFile(path,limit);
  try{need(hash(raw)===digest,'c8-ready-observation-evidence');return [key,raw.toString('base64')];}
  finally{raw.fill(0);}
 }));
}

async function preflight(path,expected) {
 const selected=decodePublic(publicFile(selector,4096));
 need(selected!==null,'c8-ready-selection-closed');
 exact(selected,['schema','kind','case32','runnerSha256','financialAuthority','envelopeSha256'],'c8-ready-source-scope');
 need(selected.schema===1&&selected.kind===purpose&&selected.case32===case32&&selected.financialAuthority===false&&
   selected.envelopeSha256===envelopeSha256&&hex(selected.runnerSha256),'c8-ready-source-scope');
 need(process.platform==='linux'&&process.getuid()===1000&&process.geteuid()===1000&&process.execArgv.length===0&&
   path===reviewPath&&hex(expected),'c8-ready-owner-scope');
 const raw=publicFile(path,4096),row=decodePublic(raw);
 exact(row,['schema','kind','case32','expiresAt','controllerSourceCommit40','launchReviewSha256','financialAuthority'],'c8-ready-owner-review');
 need(hash(raw)===expected&&canonicalBytes(row).equals(raw)&&row.schema===1&&row.kind===purpose&&row.case32===case32&&
   row.financialAuthority===false&&hex(row.controllerSourceCommit40,40)&&hex(row.launchReviewSha256)&&Number.isSafeInteger(row.expiresAt)&&
   Date.now()<row.expiresAt&&row.expiresAt-Date.now()<=1800000,'c8-ready-owner-review');
 const reviewed=requireC8DiagnosticReview(row.launchReviewSha256);
 need(reviewed.profile===profile&&reviewed.expiresAt<=row.expiresAt&&
   absent(out)&&absent(join(ownerDirectory,'recovery-owner.lock'))&&
   ['SingletonLock','SingletonSocket','SingletonCookie'].every(name=>absent(join(profile,name))),'c8-ready-owner-busy');
 for(const effect of ['fund-lock.intent.json','msg4.intent.json','msg5.intent.json','wow-sweep.intent.json','completion.json'])
   need(absent(join(base,'capture',effect)),'c8-ready-original-effect-present');
 captureEvidence();
 for(const [receipt,digest] of [
   ['capture/browser-retirement.json','dd75789e49922b8b69f2e816973c71cb22e1cde2335cc4870caf9d40f5b8d7cf'],
   ['i1/parent/parent-result.json','1898264cc316ad8c403b6436985cc9a15fe71859a2e4c1912c1eef2a5e4c5ca5'],
 ])need(hash(publicFile(join(base,receipt),32768))===digest,'c8-ready-prior-retirement');
 const {checkC8DiagnosticPackage}=await import('../../../scripts/lib/native-settlement-recovery-browser.mjs');
 await checkC8DiagnosticPackage(reviewed.extension,reviewed.artifactDigest32);
 const {chromium}=await import('@playwright/test');
 const browser=await import('./controlled-browser-funding-browser.mjs');
 const info=await browser.observedFundingBrowserExecutable(chromium),ownedProfile=await browser.retainedFundingProfileIdentity(profile);
 need(info.sha256===reviewed.chromiumSha256&&hash(canonicalBytes(ownedProfile))===reviewed.profileIdentitySha256,
   'c8-ready-profile-or-browser-changed');
 return {row,reviewed,chromium,ownedProfile};
}

async function observe(input,expected,transport){
 const parent=process.ppid,pidRoot='/proc/'+parent;
 const argv=['/usr/bin/python3','-I','-B',parentPath,'--run','--review',input,'--expect-review',expected];
 need(fstatSync(3).isFIFO()&&realpathSync(pidRoot+'/exe')===realpathSync('/usr/bin/python3')&&
   readFileSync(pidRoot+'/cmdline').equals(Buffer.from(argv.join('\0')+'\0')),'c8-ready-private-parent');
 const controller=new AbortController(),cancel=()=>controller.abort(),processStillOwns=()=>{
   if(process.ppid!==parent||Date.now()>=transport.row.expiresAt)cancel();
   controller.signal.throwIfAborted();
 };
 const timer=setInterval(()=>{if(process.ppid!==parent||Date.now()>=transport.row.expiresAt)cancel();},250);
 process.on('SIGTERM',cancel);process.on('SIGINT',cancel);
 let read=false,ownerLease;
 try{
  const {acquireFundingInspectionOwner}=await import('./controlled-browser-funding-inspect.mjs');
  const {readRemoteFundingPassword}=await import('../../../scripts/controlled-browser-stock-funding-remote-owner.mjs');
  const {row,reviewed,chromium,ownedProfile}=transport;
  const receipt=(name,value)=>writeFileSync(join(out,name),canonicalBytes(value),{flag:'wx',mode:0o600});
  const result=await launchC8ReadyDiagnostic(row.launchReviewSha256,{
   acquireOwner:async()=>{
    processStillOwns();
    const release=await acquireFundingInspectionOwner(ownerDirectory);
    try{mkdirSync(out,{mode:0o700});ownerLease=release;return release;}catch(error){await release(true);throw error;}
   },
   browserOptions:{chromium,profile,extension:reviewed.extension,expectedProfile:ownedProfile,expectedExtensionId:reviewed.extensionId,
    expectedExecutableSha256:reviewed.chromiumSha256,signal:controller.signal,workTimeoutMs:120000,
    observeProcess:value=>receipt('browser-process.json',value)},
   observeRetirement:value=>receipt('browser-retirement.json',value),
   readInput:async()=>{
    processStillOwns();need(!read,'c8-ready-carrier-repeat');read=true;
    const evidence=captureEvidence();
    const marker=await ownerLease.markerMetadata();
    processStillOwns();need(marker.pid===process.pid&&fstatSync(3).isFIFO(),'c8-ready-fd3-owner');
    const ready=join(out,'fd3-ready.json');
    need(absent(ready),'c8-ready-fd3-already-present');
    receipt('fd3-ready.pending',{schema:1,kind:'c8-ready-fd3',case32,reviewSha256:expected,marker,financialAuthority:false});
    renameSync(join(out,'fd3-ready.pending'),ready);
    const password=await readRemoteFundingPassword(createReadStream(null,{fd:3,autoClose:true}),controller.signal);
    processStillOwns();return {...evidence,password};
   },
  });
  processStillOwns();
  need(result.value.kind==='private-c8-native-ready-unfunded','c8-ready-browser-refused');
  return result.value;
 }finally{clearInterval(timer);process.off('SIGTERM',cancel);process.off('SIGINT',cancel);}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const [mode,path,digest]=process.argv.slice(2);
  need(process.argv.length===5&&['--check','--verify-owned'].includes(mode),'c8-ready-fixed-command');
  const transport=await preflight(path,digest);
  const result=mode==='--check'?{schema:1,kind:'private-c8-ready-owner-check',financialAuthority:false}
    :await observe(path,digest,transport);
  process.stdout.write(JSON.stringify(result)+'\n');
 }catch(error){
  const cause=typeof error?.message==='string'&&/^c8-ready-[a-z0-9-]{1,67}$/.test(error.message)?error.message:'c8-ready-owner-refused';
  process.stdout.write(JSON.stringify({schema:1,kind:'private-c8-ready-owner-refused',cause,financialAuthority:false})+'\n');
  process.exitCode=1;
 }
}
