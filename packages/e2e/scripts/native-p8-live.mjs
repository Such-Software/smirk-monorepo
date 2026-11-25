/** Fixed private two-pair product UI caller. Operational source admission is closed. */
import {createReadStream,fstatSync,lstatSync,mkdirSync,writeFileSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve,join} from 'node:path';
import {Socket} from 'node:net';
import {userInfo} from 'node:os';
import {need,exact,hex,hash,canonicalBytes,canonicalValue,publicFile,decodePublic,validatePolicy,readBoundRuntime,privateP8MachineSelection,requirePrivateP8ExactCase,PURPOSE,P8Refusal,privateP8UiStep,PRIVATE_P8_READINESS_MS} from './native-p8-live-policy.mjs';
import {privateAliceP8Policy,privateP8CaptureScopes} from './native-p8-live-selection.mjs';
import {requirePrivateP8ReceiptCapture} from './native-p8-receipt-capture.mjs';
import {privateAliceSourceJoin} from './native-p8-source.mjs';
import {privateP8PublicChannel} from './native-p8-public-channel.mjs';
import {drivePrivateAliceP8Ui} from './native-p8-alice-ui.mjs';
let terminalScope=null;
const ROOT=resolve(fileURLToPath(new URL('../../../',import.meta.url)));
const ALICE_MACHINE_PROFILE='/home/jw/Build/smirk-first-native-r6-case-20261027/alice-vault-profile-r1';
const ALICE_MACHINE_PROFILE_SHA='eff676f247f6c21288985b5c1b8ec7aa5eacab0ebf2787f927846e913081b76e';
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
 if(input.mode==='--check')return {schema:1,kind:review.mode==='assess'?'private-p8-readonly-assessment-result':'private-p8-live-result',pairId:review.pairId,case32:review.case32,ok:true,cause:'none',financialAuthority:false};
 need(process.platform==='linux'&&fstatSync(3).isFIFO()&&fstatSync(4).isSocket(),'p8-owned-private-public-channels-required');
 const controller=new AbortController(),parent=process.ppid,abort=()=>controller.abort(),timer=setInterval(()=>{if(process.ppid!==parent)abort();},250);process.on('SIGTERM',abort);process.on('SIGINT',abort);

 let password='',retirement,release,channel,caught;
 try{
  release=bob?await acquirePrivateP8BobOwners(sharedDirectory,ownerDirectory,verifyBobQuiescence,acquireFundingInspectionOwner):await acquireFundingInspectionOwner(ownerDirectory);
  mkdirSync(review.out,{mode:0o700});
  const {readRemoteFundingPassword}=await import('../../../scripts/controlled-browser-stock-funding-remote-owner.mjs');password=await readRemoteFundingPassword(createReadStream(null,{fd:3,autoClose:true}),controller.signal);
  need(!controller.signal.aborted&&process.ppid===parent&&hash(publicFile(input.path))===input.sha256,'p8-custody-owner-revoked');
  if(review.mode==='run')channel=privateP8PublicChannel(new Socket({fd:4,readable:true,writable:true}),review,controller.signal);
  const {tsImport}=await import('tsx/esm/api'),footageTypes=review.mode==='run'?await tsImport('../fixtures/E-swaps-footage.ts',import.meta.url):null;
  await admitted.browser.withPrivateAliceP8Browser(review,{chromium:admitted.chromium,profile:review.profile,extension:review.artifactDirectory,expectedProfile:admitted.profile,expectedExtensionId:review.extensionId,expectedExecutableSha256:policy.chromiumSha256,workTimeoutMs:Math.min(14400000,review.validUntil-Date.now()-1000),signal:controller.signal,observeProcess:async value=>writeFileSync(join(review.out,'owned-browser.json'),canonicalBytes(value),{mode:0o600,flag:'wx'})},async({context,origin,assertCurrent})=>{
   const page=await context.newPage();await context.route('**/*',route=>{const url=route.request().url();let allowed=url.startsWith(origin+'/');try{allowed ||=new URL(url).origin===new URL(review.backend).origin;}catch{}return allowed?route.continue():route.abort();});await context.routeWebSocket(()=>true,route=>{if(review.relayUrls.includes(route.url()))route.connectToServer();else route.close();});
   const timeout=PRIVATE_P8_READINESS_MS;
   await privateP8UiStep('popup-load',()=>page.goto(origin+'/popup.html',{waitUntil:'domcontentloaded',timeout}));
   await privateP8UiStep('popup-focus',()=>page.bringToFront());
   const lock=await waitForPrivateP8LockedWallet(page);
   const unlockedAfterMs=Date.now();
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
   return drivePrivateAliceP8Ui({context,page,origin,review,coldRecovery,password,assertCurrent,stock:channel,footageTypes,signal:controller.signal});
  },async value=>{retirement=value;writeFileSync(join(review.out,'browser-retirement.json'),canonicalBytes(value),{mode:0o600,flag:'wx'});});
 }catch(error){caught=error;}finally{password='';try{await channel?.close();}catch(error){caught??=error;}channel?.dispose();clearInterval(timer);process.off('SIGTERM',abort);process.off('SIGINT',abort);if(release)try{await release(retirement?.terminal===true);}catch(error){caught??=error;}}
 if(caught)throw caught;return {schema:1,kind:review.mode==='assess'?'private-p8-readonly-assessment-result':'private-p8-live-result',pairId:review.pairId,case32:review.case32,ok:true,cause:'none',financialAuthority:false};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))mainPrivateP8(process.argv.slice(2)).then(value=>{if(value!==null)process.stdout.write(JSON.stringify(value)+'\n');},error=>{const pairId=process.argv.at(-1);process.stdout.write(JSON.stringify({schema:1,kind:terminalScope?.mode==='assess'?'private-p8-readonly-assessment-result':'private-p8-live-result',pairId:terminalScope?.pairId??(['ltc-wow','btc-xmr'].includes(pairId)?pairId:null),case32:terminalScope?.case32??null,ok:false,cause:privateP8FailureCause(error),financialAuthority:false})+'\n');process.exitCode=1;});
