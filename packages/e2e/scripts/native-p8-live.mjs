/** Fixed private two-pair product UI caller. Operational source admission is closed. */
import {createReadStream,fstatSync,mkdirSync,writeFileSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve,join} from 'node:path';
import {Socket} from 'node:net';
import {userInfo} from 'node:os';
import {need,exact,hex,hash,canonicalBytes,canonicalValue,publicFile,decodePublic,validatePolicy,readBoundRuntime,privateP8MachineSelection,PURPOSE,P8Refusal} from './native-p8-live-policy.mjs';
import {privateAliceP8Policy} from './native-p8-live-selection.mjs';
import {requirePrivateP8ReceiptCapture} from './native-p8-receipt-capture.mjs';
import {privateAliceSourceJoin} from './native-p8-source.mjs';
import {privateP8PublicChannel} from './native-p8-public-channel.mjs';
import {drivePrivateAliceP8Ui} from './native-p8-alice-ui.mjs';
let terminalScope=null;
const ROOT=resolve(fileURLToPath(new URL('../../../',import.meta.url)));
export function privateP8FailureCause(error){return error instanceof P8Refusal&&/^p8-[a-z0-9-]{1,100}$/.test(error.message)?error.message:'p8-unknown';}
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
  const profile=machine?'/home/jw/Build/smirk-first-native-r6-case-20261027/alice-vault-profile-r1':original.profile;
  need(roots[0]===profile&&roots[1]===original.ownerDirectory&&review.walletFingerprint===original.walletFingerprint&&review.extensionId===original.extensionId,'p8-fixed-original-alice-custody');
 }
 else {
  need(review.pairId==='btc-xmr'&&policy.custody.walletRole==='bob'&&review.walletFingerprint!==original.walletFingerprint,'p8-independent-bob-required');
  for(const left of roots)for(const right of [original.profile,original.ownerDirectory])need(left!==right&&!left.startsWith(right+'/')&&!right.startsWith(left+'/'),'p8-original-alice-custody-overlap');
 }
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
export async function mainPrivateP8(args){
 const input=parsePrivateP8Args(args),policy=privateAliceP8Policy(input.pairId);validatePolicy(policy);environment();
 const source=privateAliceSourceJoin(ROOT,policy),review=admitPrivateP8Request(input,policy,source.controllerSourceCommit40);
 if(review.mode==='run')requirePrivateP8ReceiptCapture(review);
 terminalScope={pairId:review.pairId,case32:review.case32,mode:review.mode};
 const {acquireFundingInspectionOwner,ORIGINAL_FUNDING_INSPECTION}=await import('./controlled-browser-funding-inspect.mjs');
 assertPrivateP8Custody(policy,review,ORIGINAL_FUNDING_INSPECTION,privateP8MachineSelection(ROOT,review));
 const binding={schema:1,purpose:PURPOSE,walletRole:policy.custody.walletRole,profile:policy.custody.profile,ownerDirectory:policy.custody.ownerDirectory,pairId:review.pairId,case32:review.case32,sourceCommit40:source.controllerSourceCommit40,reviewSha256:input.sha256,walletFingerprint:review.walletFingerprint,extensionId:review.extensionId,credentialValuesIncluded:false};
 if(input.mode==='--custody-binding')return binding;
 if(input.mode==='--owner'){const {runPrivateP8Owner}=await import('./native-p8-owner.mjs');return runPrivateP8Owner({root:ROOT,input,review,policy});}
 if(input.mode==='--stock-server'){need(process.platform==='darwin'&&!process.stdin.isTTY,'p8-stock-owner-native-pipe-required');need(hash(publicFile(join(ROOT,'packages/e2e/scripts/basicswap-native-mainnet-leader.mjs'),4*1024*1024))===policy.stockOwnerSha256,'p8-stock-owner-source-changed');const {servePrivateP8Stock}=await import('./native-p8-stock-bridge.mjs'),{openPrivateP8StockOwner,prechargePrivateP8StockOwner}=await import('./basicswap-native-mainnet-leader.mjs');await servePrivateP8Stock(process.stdin,process.stdout,review,openPrivateP8StockOwner,args=>prechargePrivateP8StockOwner({...args,campaign:policy.campaign,campaignDirectory:policy.campaignDirectory,oldIntentIds:policy.oldIntentIds}));return null;}
 const admitted=await qualify(input,policy,source,review);
 if(review.mode==='assess'){const {preparePrivateAssessment}=await import('./native-p8-assess.mjs');await preparePrivateAssessment();}
 if(input.mode==='--check')return {schema:1,kind:review.mode==='assess'?'private-p8-readonly-assessment-result':'private-p8-live-result',pairId:review.pairId,case32:review.case32,ok:true,cause:'none',financialAuthority:false};
 need(process.platform==='linux'&&fstatSync(3).isFIFO()&&fstatSync(4).isSocket(),'p8-owned-private-public-channels-required');
 const controller=new AbortController(),parent=process.ppid,abort=()=>controller.abort(),timer=setInterval(()=>{if(process.ppid!==parent)abort();},250);process.on('SIGTERM',abort);process.on('SIGINT',abort);

 let password='',retirement,release,channel,caught;
 try{
  release=await acquireFundingInspectionOwner(policy.custody.ownerDirectory);mkdirSync(review.out,{mode:0o700});
  const {readRemoteFundingPassword}=await import('../../../scripts/controlled-browser-stock-funding-remote-owner.mjs');password=await readRemoteFundingPassword(createReadStream(null,{fd:3,autoClose:true}),controller.signal);
  need(!controller.signal.aborted&&process.ppid===parent&&hash(publicFile(input.path))===input.sha256,'p8-custody-owner-revoked');
  if(review.mode==='run')channel=privateP8PublicChannel(new Socket({fd:4,readable:true,writable:true}),review,controller.signal);
  const {tsImport}=await import('tsx/esm/api'),footageTypes=review.mode==='run'?await tsImport('../fixtures/E-swaps-footage.ts',import.meta.url):null;
  await admitted.browser.withPrivateAliceP8Browser(review,{chromium:admitted.chromium,profile:review.profile,extension:review.artifactDirectory,expectedProfile:admitted.profile,expectedExtensionId:review.extensionId,expectedExecutableSha256:policy.chromiumSha256,workTimeoutMs:Math.min(14400000,review.validUntil-Date.now()-1000),signal:controller.signal,observeProcess:async value=>writeFileSync(join(review.out,'owned-browser.json'),canonicalBytes(value),{mode:0o600,flag:'wx'})},async({context,origin,assertCurrent})=>{
   const page=await context.newPage();await context.route('**/*',route=>{const url=route.request().url();let allowed=url.startsWith(origin+'/');try{allowed ||=new URL(url).origin===new URL(review.backend).origin;}catch{}return allowed?route.continue():route.abort();});await context.routeWebSocket(()=>true,route=>{if(review.relayUrls.includes(route.url()))route.connectToServer();else route.close();});
   await page.goto(origin+'/popup.html',{waitUntil:'domcontentloaded',timeout:15000});await page.bringToFront();const lock=page.getByTestId('lockscreen-password-input');need(await lock.count()===1,'p8-original-wallet-not-locked');const unlockedAfterMs=Date.now();await lock.fill(password);await page.getByTestId('lockscreen-unlock-btn').click();if(review.mode==='assess'){await page.getByTestId('nav-tab-swap').click();await page.getByTestId('swap-provider-p2p_nostr').click();const {pairScope}=await import('./native-p8-live-policy.mjs'),pair=pairScope(review.pairId);await page.getByTestId('native-pair-utxo').selectOption(pair.utxo);await page.getByTestId('native-pair-privacy').selectOption(pair.privacy);const {assessPrivateAliceUi}=await import('./native-p8-assess.mjs');const assessment=await assessPrivateAliceUi(page,assertCurrent,review.wallet,{walletFingerprint:review.walletFingerprint,backend:review.backend,unlockedAfterMs});writeFileSync(join(review.out,'readonly-four-asset-assessment.json'),canonicalBytes(assessment),{mode:0o600,flag:'wx'});return assessment;}await page.getByTestId('nav-tab-settings').click();await page.getByTestId('settings-autolock-select').selectOption('240');await page.getByTestId('nav-tab-swap').click();await page.getByTestId('swap-provider-p2p_nostr').click();await page.getByRole('button',{name:'Browse',exact:true}).click();
   return drivePrivateAliceP8Ui({context,page,origin,review,password,assertCurrent,stock:channel,footageTypes,signal:controller.signal});
  },async value=>{retirement=value;writeFileSync(join(review.out,'browser-retirement.json'),canonicalBytes(value),{mode:0o600,flag:'wx'});});
 }catch(error){caught=error;}finally{password='';try{await channel?.close();}catch(error){caught??=error;}channel?.dispose();clearInterval(timer);process.off('SIGTERM',abort);process.off('SIGINT',abort);if(release)try{await release(retirement?.terminal===true);}catch(error){caught??=error;}}
 if(caught)throw caught;return {schema:1,kind:review.mode==='assess'?'private-p8-readonly-assessment-result':'private-p8-live-result',pairId:review.pairId,case32:review.case32,ok:true,cause:'none',financialAuthority:false};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))mainPrivateP8(process.argv.slice(2)).then(value=>{if(value!==null)process.stdout.write(JSON.stringify(value)+'\n');},error=>{const pairId=process.argv.at(-1);process.stdout.write(JSON.stringify({schema:1,kind:terminalScope?.mode==='assess'?'private-p8-readonly-assessment-result':'private-p8-live-result',pairId:terminalScope?.pairId??(['ltc-wow','btc-xmr'].includes(pairId)?pairId:null),case32:terminalScope?.case32??null,ok:false,cause:privateP8FailureCause(error),financialAuthority:false})+'\n');process.exitCode=1;});
