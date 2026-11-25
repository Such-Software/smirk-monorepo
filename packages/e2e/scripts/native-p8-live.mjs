/** Fixed private two-pair product UI caller. Operational source admission is closed. */
import {closeSync,constants,createReadStream,fstatSync,fsyncSync,lstatSync,mkdirSync,openSync,writeFileSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve,join} from 'node:path';
import {Socket} from 'node:net';
import {userInfo} from 'node:os';
import {need,exact,hex,hash,canonicalBytes,canonicalValue,publicFile,decodePublic,validatePolicy,readBoundRuntime,privateP8MachineSelection,requirePrivateP8ExactCase,MINIMUM_LTC_CASE,PURPOSE,P8Refusal,privateP8UiStep,PRIVATE_P8_READINESS_MS} from './native-p8-live-policy.mjs';
import {privateAliceP8Policy,privateP8CaptureScopes} from './native-p8-live-selection.mjs';
import {requirePrivateP8ReceiptCapture} from './native-p8-receipt-capture.mjs';
import {privateAliceSourceJoin} from './native-p8-source.mjs';
import {privateP8PublicChannel} from './native-p8-public-channel.mjs';
import {drivePrivateAliceP8Ui} from './native-p8-alice-ui.mjs';
let terminalScope=null;
const ROOT=resolve(fileURLToPath(new URL('../../../',import.meta.url)));
const ALICE_MACHINE_PROFILE='/home/jw/Build/smirk-first-native-r6-case-20261027/alice-vault-profile-r1';
const ALICE_MACHINE_PROFILE_SHA='eff676f247f6c21288985b5c1b8ec7aa5eacab0ebf2787f927846e913081b76e';
const a2f6Scope='a2f6af9e-actor-303';
export const BOB_FUNDED_CUSTODY=Object.freeze({
 profile:'/home/jw/Build/smirk-first-native-r6-case-20261027/bob-vault-profile-r2',
 ownerDirectory:'/home/jw/Build/smirk-p8-deb-20261121/bob-funded-owner',
});
const browserReadinessCauses=Object.freeze({
  funding_browser_start_timeout:'p8-browser-start-timeout',
  funding_browser_cdp_timeout:'p8-browser-cdp-timeout',
  funding_browser_service_worker_timeout:'p8-browser-service-worker-timeout',
  funding_browser_work_deadline:'p8-browser-work-deadline',
  funding_browser_unexpected_pages:'p8-browser-unexpected-pages',
  funding_browser_extension_identity_timeout:'p8-browser-extension-identity-timeout',
  funding_original_extension_identity:'p8-browser-extension-identity',
 });
export function privateP8FailureCause(error){
 if(error instanceof P8Refusal&&/^p8-[a-z0-9-]{1,100}$/.test(error.message))return error.message;
 return Object.hasOwn(browserReadinessCauses,error?.message)?browserReadinessCauses[error.message]:'p8-unknown';
}
export function parsePrivateP8Args(args){
 need(args.length===7&&['--check','--custody-binding','--run','--stock-server','--owner'].includes(args[0])&&args[1]==='--review'&&args[3]==='--expect-review'&&args[5]==='--pair'&&hex(args[4])&&['ltc-wow','btc-xmr'].includes(args[6]),'p8-fixed-command');
 need(resolve(args[2])===args[2],'p8-review-path');return {mode:args[0],path:args[2],sha256:args[4],pairId:args[6]};
}
export function admitPrivateP8Request(args,policy,source,now=Date.now()){
 validatePolicy(policy);need(policy.pairId===args.pairId,'p8-source-pair-differs');return readBoundRuntime(args.path,args.sha256,policy,source,now);
}
function environment(){
 need(process.execArgv.length===0,'p8-node-loader-override');need(process.env.HOME===userInfo().homedir,'p8-actual-user-home-required');for(const [name,value] of Object.entries(process.env))need(!value||!['NODE_OPTIONS','NODE_PATH','BW_SESSION','SUCH_FLEET_OPERATOR_CONTEXT','DEBUG','PWDEBUG','PLAYWRIGHT_BROWSERS_PATH','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','CHROME_PATH','CHROMIUM_PATH'].includes(name)&&!name.startsWith('VITE_'),'p8-inherited-runtime-override');
}
export function assertPrivateP8Custody(policy,review,original,machine=null){
 const roots=[policy.custody.profile,policy.custody.ownerDirectory];
 if(review.pairId==='ltc-wow'){
  const profile=machine?ALICE_MACHINE_PROFILE:original.profile;
  need(roots[0]===profile&&roots[1]===original.ownerDirectory&&review.walletFingerprint===original.walletFingerprint&&review.extensionId===original.extensionId,'p8-fixed-original-alice-custody');
 }
 else {
  need(review.pairId==='btc-xmr'&&policy.custody.walletRole==='bob'&&review.walletFingerprint!==original.walletFingerprint,'p8-independent-bob-required');
  for(const left of roots)for(const right of [original.profile,ALICE_MACHINE_PROFILE,original.ownerDirectory])need(left!==right&&!left.startsWith(right+'/')&&!right.startsWith(left+'/'),'p8-original-alice-custody-overlap');
  need(roots[0]===BOB_FUNDED_CUSTODY.profile&&roots[1]===BOB_FUNDED_CUSTODY.ownerDirectory,'p8-fixed-funding-bob-custody');
 }
}
function requireAbsent(path,cause){
 try{lstatSync(path);}catch(error){if(error.code==='ENOENT')return;throw error;}
 need(false,cause);
}
// This one signed capture borrows a completed graph exchange. Its outer marker stays in place.
// The graph owner installs a durable handoff under its flock before the native child can claim the case.
const a2f6Directory='/home/jw/Build/smirk-p8-deb-20261121/lw-a2f6af9e';
const a2f6Outer='/home/jw/Build/smirk-ltc-funded-recovery-20261104/recovery-owner.lock';
const a2f6Check='76f7bb6981f2d70ec02f5a8ba074e73add89f8278e1dc6c7eeb3a7706ccf1afa';
const a2f6Runner='072d6e1cdb9dda18f12eddffe7c893cc819d57ed27022b253e08ca254f91d9b3';

function privateA2f6Record(path){
 const first=lstatSync(path,{bigint:true});
 need(first.isFile()&&first.uid===1000n&&first.nlink===1n&&(first.mode&0o7777n)===0o600n,'p8-a2f6-owner-file');
 const bytes=publicFile(path,8192),last=lstatSync(path,{bigint:true});
 need(['dev','ino','mode','uid','nlink','size','ctimeNs','mtimeNs'].every(key=>first[key]===last[key]),'p8-a2f6-owner-file-changed');
 return {bytes,identity:{dev:String(last.dev),ino:String(last.ino),sha256:hash(bytes)}};
}
function privateA2f6Directory(path){
 const st=lstatSync(path,{bigint:true});
 need(realpathSync(path)===path&&st.isDirectory()&&st.uid===1000n&&(st.mode&0o7777n)===0o700n,'p8-a2f6-directory-custody');
 return {dev:String(st.dev),ino:String(st.ino)};
}
export function validateA2f6GraphRecords({storedCheck,exchange,marker,original,staged,intent},review,input){
 const check=decodePublic(storedCheck);
 need(hash(storedCheck)===a2f6Check&&review.case32===MINIMUM_LTC_CASE&&review.mode==='run'&&review.wallet==='alice'&&
  review.pairId==='ltc-wow'&&input.pairId===review.pairId&&['--check','--run'].includes(input.mode)&&
  review.out===a2f6Directory+'/capture'&&review.remoteReviewPath===a2f6Directory+'/live.json'&&
  review.artifactDirectory==='/home/jw/Build/smirk-first-native-r6-case-20261027/prepared/extension'&&
  input.path===review.remoteReviewPath&&review.artifactSha256===check.staged.sha256&&
  check.staged.dev===original.dev&&check.staged.ino===original.ino&&check.current.dev===staged.dev&&check.current.ino===staged.ino,
  'p8-a2f6-installed-exchange');
 const base={schema:1,scope:a2f6Scope,financialAuthority:false};
 need(marker.bytes.equals(canonicalBytes({...base,kind:'alice-ltc-diagnostic-temporary-owner',checkSha256:a2f6Check}))&&
   exchange.equals(canonicalBytes({...base,kind:'alice-ltc-diagnostic-exchanged',checkSha256:a2f6Check,
    marker:marker.identity,current:check.staged,staged:check.current})),
  'p8-a2f6-outer-marker');
 const exchangeReceiptSha256=hash(exchange);
 if(input.mode==='--run'){
  need(intent?.equals(canonicalBytes({...base,kind:'a2f6-capture-graph-handoff',checkSha256:a2f6Check,
   exchangeReceiptSha256,reviewSha256:input.sha256,controllerSourceCommit40:review.controllerSourceCommit40,
   runnerSha256:a2f6Runner})),'p8-a2f6-capture-handoff');
 }
 return {exchangeReceiptSha256,browserIntentSha256:intent?hash(intent):null};
}
function checkA2f6Graph(review,input){
 if(review.case32!==MINIMUM_LTC_CASE||review.mode!=='run')return null;
 need(process.platform==='linux'&&process.getuid()===1000&&process.geteuid()===1000,'p8-a2f6-owner-host');
 function read(){
  privateA2f6Directory(a2f6Directory);
  for(const name of ['restore.intent.json','restore.receipt.json','browser.terminal.json']){
   requireAbsent(join(a2f6Directory,name),'p8-a2f6-spent-or-restoring');
  }
  return validateA2f6GraphRecords({
   storedCheck:privateA2f6Record(join(a2f6Directory,'exchange.check.json')).bytes,
   exchange:privateA2f6Record(join(a2f6Directory,'exchange.receipt.json')).bytes,
   marker:privateA2f6Record(a2f6Outer),original:privateA2f6Directory(review.artifactDirectory),
   staged:privateA2f6Directory(join(a2f6Directory,'actor-candidate/staged')),
   intent:input.mode==='--run'?privateA2f6Record(join(a2f6Directory,'browser.intent.json')).bytes:null,
  },review,input);
 }
 const first=read();
 return Object.freeze({...first,assertHeld(){
  need(canonicalValue(read())===canonicalValue(first),'p8-a2f6-handoff-changed');
 }});
}

export async function checkPrivateP8BobQuiescence({aliceProfile,aliceIdentitySha,bobProfile,bobIdentitySha},profileIdentity){
 for(const [role,path,digest] of [['alice',aliceProfile,aliceIdentitySha],['bob',bobProfile,bobIdentitySha]]){
  need(hash(canonicalBytes(await profileIdentity(path)))===digest,`p8-${role}-profile-changed`);
  for(const singleton of ['SingletonLock','SingletonSocket','SingletonCookie'])requireAbsent(join(path,singleton),`p8-${role}-profile-occupied`);
 }
}
export async function acquirePrivateP8BobOwners(commonDirectory,bobDirectory,checkQuiescence,acquire){
 const shared=await acquire(commonDirectory);
 let role;
 try{
  role=await acquire(bobDirectory);
  await checkQuiescence();
 }catch(error){
  // The browser has not started, including if either profile was already busy.
  if(role)try{await role(true);}catch{await shared(false).catch(()=>{});throw error;}
  await shared(true).catch(()=>{});
  throw error;
 }
 return async known=>{
  try{await role(known);}catch(error){await shared(false).catch(()=>{});throw error;}
  await shared(known);
 };
}
async function qualify(args,policy,source,review){
 const runtime=await import('./controlled-browser-funding-runtime.mjs');runtime.assertFundingRuntimeArguments();
 const observed=await runtime.fundingRuntimeSnapshot(ROOT),assets=await runtime.fundingReadonlyAssetsSnapshot(ROOT);
 need(hash(canonicalBytes(observed))===policy.runtimeSha256&&hash(canonicalBytes(assets))===policy.assetsSha256,'p8-installed-runtime-changed');
 const {fundingArtifactInventory}=await import('./controlled-browser-funding-inspect.mjs');const artifact=await fundingArtifactInventory(review.artifactDirectory);need(artifact.sha256===policy.artifactSha256,'p8-private-artifact-changed');
 const raw=artifact.bytes.get('native-swap/provenance.json');need(raw,'p8-private-artifact-provenance-missing');const p=JSON.parse(raw.toString('utf8'));
 need(p.privateChrome===true&&p.releaseQualified===false&&p.financialActivation===false&&p.candidateEnabled===true&&p.privateWalletFingerprint===policy.walletFingerprint&&p.privateExtensionId===policy.extensionId&&p.candidateEvidenceSha256===policy.candidateEvidenceSha256&&p.clientSourceCommit40===policy.clientSourceCommit40&&p.buildSourceCommit===policy.nativeBuildSourceCommit40,'p8-private-artifact-provenance');
 for(const [key,field] of Object.entries({nativeInputsDigest32:'sourceManifestSha256',productWasmDigest32:'wasmSha256',productGlueDigest32:'moduleSha256',walletWasmDigest32:'walletWasmSha256'}))need(p[field]===policy.nativeTuple[key],'p8-private-artifact-native-tuple');
 const browser=await import('./controlled-browser-funding-browser.mjs'),{chromium}=await import('@playwright/test');const image=await browser.observedFundingBrowserExecutable(chromium),profile=await browser.retainedFundingProfileIdentity(review.profile);
 need(image.sha256===policy.chromiumSha256&&hash(canonicalBytes(profile))===policy.profileIdentitySha256,'p8-browser-or-profile-changed');
 need(hash(publicFile(args.path))===args.sha256&&canonicalValue(privateAliceSourceJoin(ROOT,policy))===canonicalValue(source),'p8-preflight-source-or-review-changed');
 return {chromium,profile,browser};
}
export async function waitForPrivateP8LockedWallet(page) {
 const lock=page.getByTestId('lockscreen-password-input');
 try {
  await lock.waitFor({state:'visible',timeout:PRIVATE_P8_READINESS_MS});
 } catch {
  need(false,'p8-original-wallet-not-locked');
 }
 need(await lock.count()===1&&await lock.isVisible(),'p8-original-wallet-not-locked');
 return lock;
}
export async function configurePrivateP8AutoLock(page){
 const tab=page.getByTestId('nav-tab-settings'),select=page.getByTestId('settings-autolock-select');
 const timeout=PRIVATE_P8_READINESS_MS;
 await privateP8UiStep('settings-tab',()=>tab.click({timeout}));
 // The first click can restore a Settings subpage. Clicking the active tab
 // returns to Settings itself, where the auto-lock option belongs.
 await privateP8UiStep('settings-selection',()=>tab.and(page.locator('[aria-selected="true"]')).waitFor({timeout}));
 if(!await select.isVisible())await privateP8UiStep('settings-root',()=>tab.click({timeout}));
 await privateP8UiStep('settings-autolock',()=>select.selectOption('240',{timeout}));
 need(await select.inputValue()==='240','p8-autolock-not-applied');
}
function retainA2f6Record(out,name,row){
 const fd=openSync(join(out,name),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
 try{writeFileSync(fd,canonicalBytes(row));fsyncSync(fd);}finally{closeSync(fd);}
 const dir=openSync(out,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
 try{fsyncSync(dir);}finally{closeSync(dir);}
}
async function relockA2f6(page,assertCurrent){
 const lock=page.getByTestId('lockscreen-password-input');
 if(!await lock.isVisible()){
  assertCurrent();
  const tab=page.getByTestId('nav-tab-settings'),button=page.getByTestId('settings-lock-now-btn');
  const timeout=PRIVATE_P8_READINESS_MS;
  await tab.click({timeout});
  if(!await button.isVisible())await tab.click({timeout});
  await button.click({timeout});
 }
 assertCurrent();
 await waitForPrivateP8LockedWallet(page);
}
function a2f6BrowserRetired(row){
 return row&&row.kind==='retained-funding-browser-retirement'&&Number.isSafeInteger(row.processGroup)&&row.processGroup>1&&
   ['terminal','normalExit','directChildTerminal','groupAbsent','cdpDisconnected','callbackTerminal','originalProfileRetained']
     .every(k=>row[k]===true)&&row.retirementErrors===0&&Array.isArray(row.signals)&&row.signals.length===0;
}
export async function mainPrivateP8(args){
 const input=parsePrivateP8Args(args),policy=privateAliceP8Policy(input.pairId);validatePolicy(policy);environment();
 const source=privateAliceSourceJoin(ROOT,policy),review=admitPrivateP8Request(input,policy,source.controllerSourceCommit40);
 if(review.mode==='run'){
  requirePrivateP8ReceiptCapture(review);
  const scope=privateP8CaptureScopes[review.pairId];
  requirePrivateP8ExactCase(review,policy,scope);
  need(privateP8MachineSelection(ROOT,review)?.runnerSha256===scope.runnerSha256,'p8-exact-funded-machine-changed');
 }
 terminalScope={pairId:review.pairId,case32:review.case32,mode:review.mode};
 const {acquireFundingInspectionOwner,ORIGINAL_FUNDING_INSPECTION}=await import('./controlled-browser-funding-inspect.mjs');
 assertPrivateP8Custody(policy,review,ORIGINAL_FUNDING_INSPECTION,privateP8MachineSelection(ROOT,review));
 const binding={schema:1,purpose:PURPOSE,walletRole:policy.custody.walletRole,profile:policy.custody.profile,ownerDirectory:policy.custody.ownerDirectory,pairId:review.pairId,case32:review.case32,sourceCommit40:source.controllerSourceCommit40,reviewSha256:input.sha256,walletFingerprint:review.walletFingerprint,extensionId:review.extensionId,credentialValuesIncluded:false};
 if(input.mode==='--custody-binding')return binding;
 if(input.mode==='--owner'){const {runPrivateP8Owner}=await import('./native-p8-owner.mjs');return runPrivateP8Owner({root:ROOT,input,review,policy});}
 if(input.mode==='--stock-server'){need(process.platform==='darwin'&&!process.stdin.isTTY,'p8-stock-owner-native-pipe-required');need(hash(publicFile(join(ROOT,'packages/e2e/scripts/basicswap-native-mainnet-leader.mjs'),4*1024*1024))===policy.stockOwnerSha256,'p8-stock-owner-source-changed');const {assertPrivateP8StockInputs,servePrivateP8Stock}=await import('./native-p8-stock-bridge.mjs'),{openPrivateP8StockOwner}=await import('./basicswap-native-mainnet-leader.mjs');assertPrivateP8StockInputs(review);await servePrivateP8Stock(process.stdin,process.stdout,review,openPrivateP8StockOwner);return null;}
 const admitted=await qualify(input,policy,source,review);
 if(review.mode==='assess'){const {preparePrivateAssessment}=await import('./native-p8-assess.mjs');await preparePrivateAssessment();}
 const bob=review.pairId==='btc-xmr',sharedDirectory=ORIGINAL_FUNDING_INSPECTION.ownerDirectory,ownerDirectory=policy.custody.ownerDirectory;
 const verifyBobQuiescence=()=>checkPrivateP8BobQuiescence({aliceProfile:ALICE_MACHINE_PROFILE,aliceIdentitySha:ALICE_MACHINE_PROFILE_SHA,
  bobProfile:review.profile,bobIdentitySha:policy.profileIdentitySha256},admitted.browser.retainedFundingProfileIdentity);
 if(bob&&input.mode==='--check'){
  for(const [role,directory] of [['shared',sharedDirectory],['bob',ownerDirectory]]){
   await admitted.browser.retainedFundingProfileIdentity(directory);
   requireAbsent(join(directory,'recovery-owner.lock'),`p8-${role}-owner-occupied`);
  }
  await verifyBobQuiescence();
 }
 let coldRecovery=null;
 if(review.mode==='run'){
  const {selectedCreatedColdPackage,checkSelectedCreatedColdPackage}=await import('./native-p8-created-cold-challenge.mjs');
  coldRecovery=selectedCreatedColdPackage(review,privateP8CaptureScopes[review.pairId]);
  if(coldRecovery)await checkSelectedCreatedColdPackage(coldRecovery);
 }
 const a2f6=checkA2f6Graph(review,input);
 if(input.mode==='--check')return {schema:1,kind:review.mode==='assess'?'private-p8-readonly-assessment-result':'private-p8-live-result',pairId:review.pairId,case32:review.case32,ok:true,cause:'none',financialAuthority:false};
 need(process.platform==='linux'&&fstatSync(3).isFIFO()&&fstatSync(4).isSocket(),'p8-owned-private-public-channels-required');
 const controller=new AbortController(),parent=process.ppid,abort=()=>controller.abort(),timer=setInterval(()=>{if(process.ppid!==parent)abort();},250);process.on('SIGTERM',abort);process.on('SIGINT',abort);

 let password='',retirement,release,channel,caught,captureCreated=false,browserAttempted=false,inputAttempted=false,relocked=false;
 try{
  release=bob?await acquirePrivateP8BobOwners(sharedDirectory,ownerDirectory,verifyBobQuiescence,acquireFundingInspectionOwner):await acquireFundingInspectionOwner(a2f6?a2f6Directory:ownerDirectory);
  a2f6?.assertHeld();
  mkdirSync(review.out,{mode:0o700});
  captureCreated=true;
  const {readRemoteFundingPassword}=await import('../../../scripts/controlled-browser-stock-funding-remote-owner.mjs');password=await readRemoteFundingPassword(createReadStream(null,{fd:3,autoClose:true}),controller.signal);
  need(!controller.signal.aborted&&process.ppid===parent&&hash(publicFile(input.path))===input.sha256,'p8-custody-owner-revoked');
  if(review.mode==='run')channel=privateP8PublicChannel(new Socket({fd:4,readable:true,writable:true}),review,controller.signal);
  const {tsImport}=await import('tsx/esm/api'),footageTypes=review.mode==='run'?await tsImport('../fixtures/E-swaps-footage.ts',import.meta.url):null;
  browserAttempted=true;
  await admitted.browser.withPrivateAliceP8Browser(review,{chromium:admitted.chromium,profile:review.profile,extension:review.artifactDirectory,expectedProfile:admitted.profile,expectedExtensionId:review.extensionId,expectedExecutableSha256:policy.chromiumSha256,workTimeoutMs:Math.min(14400000,review.validUntil-Date.now()-1000),signal:controller.signal,observeProcess:async value=>writeFileSync(join(review.out,'owned-browser.json'),canonicalBytes(value),{mode:0o600,flag:'wx'})},async({context,origin,assertCurrent})=>{
   const page=await context.newPage();await context.route('**/*',route=>{const url=route.request().url();let allowed=url.startsWith(origin+'/');try{allowed ||=new URL(url).origin===new URL(review.backend).origin;}catch{}return allowed?route.continue():route.abort();});await context.routeWebSocket(()=>true,route=>{if(review.relayUrls.includes(route.url()))route.connectToServer();else route.close();});
   const timeout=PRIVATE_P8_READINESS_MS;
   await privateP8UiStep('popup-load',()=>page.goto(origin+'/popup.html',{waitUntil:'domcontentloaded',timeout}));
   await privateP8UiStep('popup-focus',()=>page.bringToFront());
   const lock=await waitForPrivateP8LockedWallet(page);
   const unlockedAfterMs=Date.now();
   try{
   if(a2f6){
    a2f6.assertHeld();
    retainA2f6Record(review.out,'wallet-input.intent.json',{schema:1,kind:'alice-a2f6-wallet-input-intent',case32:MINIMUM_LTC_CASE,
      browserIntentSha256:a2f6.browserIntentSha256,reviewSha256:input.sha256,financialAuthority:false});
    inputAttempted=true;
   }
   await privateP8UiStep('wallet-input',()=>lock.fill(password,{timeout}));
   await privateP8UiStep('wallet-unlock',()=>page.getByTestId('lockscreen-unlock-btn').click({timeout}));
   await privateP8UiStep('wallet-unlocked-state',()=>lock.waitFor({state:'hidden',timeout}));
   if(review.mode==='assess'){
    const {pairScope}=await import('./native-p8-live-policy.mjs');
    const {openPrivateAssessmentUi,assessPrivateAliceUi}=await import('./native-p8-assess.mjs');
    await openPrivateAssessmentUi(page,pairScope(review.pairId));
    const assessment=await assessPrivateAliceUi(page,assertCurrent,review.wallet,{walletFingerprint:review.walletFingerprint,backend:review.backend,unlockedAfterMs});
    writeFileSync(join(review.out,'readonly-four-asset-assessment.json'),canonicalBytes(assessment),{mode:0o600,flag:'wx'});
    return assessment;
   }
   await configurePrivateP8AutoLock(page);
   const {pairScope}=await import('./native-p8-live-policy.mjs');
   const {openPrivateAssessmentUi}=await import('./native-p8-assess.mjs');
   await openPrivateAssessmentUi(page,pairScope(review.pairId));
   await privateP8UiStep('return-to-browse',()=>page.getByTestId('native-swap-route').getByRole('button',{name:'Browse',exact:true}).click({timeout}));
   return await drivePrivateAliceP8Ui({context,page,origin,review,coldRecovery,password,assertCurrent,stock:channel,footageTypes,signal:controller.signal});
   }finally{if(a2f6&&inputAttempted){await relockA2f6(page,assertCurrent);relocked=true;}}
  },async value=>{retirement=value;if(a2f6)retainA2f6Record(review.out,'browser-retirement.json',value);
    else writeFileSync(join(review.out,'browser-retirement.json'),canonicalBytes(value),{mode:0o600,flag:'wx'});});
 }catch(error){caught=error;}finally{
  password='';try{await channel?.close();}catch(error){caught??=error;}channel?.dispose();
  clearInterval(timer);process.off('SIGTERM',abort);process.off('SIGINT',abort);
  if(release)try{
   if(a2f6)a2f6.assertHeld();
   const known=a2f6?(!browserAttempted||a2f6BrowserRetired(retirement))&&(!inputAttempted||relocked):retirement?.terminal===true;
   await release(known);
   if(a2f6&&known&&captureCreated)retainA2f6Record(review.out,'runner-terminal.json',{schema:1,kind:'alice-a2f6-capture-runner-terminal',
     scope:a2f6Scope,case32:MINIMUM_LTC_CASE,exchangeReceiptSha256:a2f6.exchangeReceiptSha256,
     browserIntentSha256:a2f6.browserIntentSha256,reviewSha256:input.sha256,
     browserRetirementSha256:browserAttempted?hash(canonicalBytes(retirement)):null,inputAttempted,relockConfirmed:relocked,financialAuthority:false});
  }catch(error){caught??=error;}
 }
 if(caught)throw caught;return {schema:1,kind:review.mode==='assess'?'private-p8-readonly-assessment-result':'private-p8-live-result',pairId:review.pairId,case32:review.case32,ok:true,cause:'none',financialAuthority:false};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))mainPrivateP8(process.argv.slice(2)).then(value=>{if(value!==null)process.stdout.write(JSON.stringify(value)+'\n');},error=>{const pairId=process.argv.at(-1);process.stdout.write(JSON.stringify({schema:1,kind:terminalScope?.mode==='assess'?'private-p8-readonly-assessment-result':'private-p8-live-result',pairId:terminalScope?.pairId??(['ltc-wow','btc-xmr'].includes(pairId)?pairId:null),case32:terminalScope?.case32??null,ok:false,cause:privateP8FailureCause(error),financialAuthority:false})+'\n');process.exitCode=1;});
