/** Original-profile Linux owner. Password stays local; SSH frames contain only the fixed public sink protocol. */
import {createHash} from 'node:crypto';
import {constants,createReadStream,fstatSync} from 'node:fs';
import {lstat,mkdir,open,realpath} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {dirname,join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {readFundingPublicInput,STOCK_FUNDING_PAGE} from '../packages/e2e/scripts/controlled-browser-funding-addon.mjs';
import {fundingRuntimeSnapshot,assertFundingRuntimeArguments} from '../packages/e2e/scripts/controlled-browser-funding-runtime.mjs';
import {fundingArtifactInventory,prepareFundingInspectionAddon,installFundingInspectionAddon,acquireFundingInspectionOwner,ORIGINAL_FUNDING_INSPECTION} from '../packages/e2e/scripts/controlled-browser-funding-inspect.mjs';
import {retainedFundingProfileIdentity,observedFundingBrowserExecutable,withRetainedFundingBrowser,fundingExtensionRequestAllowed} from '../packages/e2e/scripts/controlled-browser-funding-browser.mjs';
import {sameOwnedChromiumProfile} from '../packages/e2e/scripts/basicswap-native-maker-session.mjs';
import {remoteFundingAdmission} from './lib/controlled-funding-remote-selection.mjs';
import {requireControlledFundingPublicProducer} from './lib/controlled-funding-public-producer.mjs';
export {remoteFundingAdmission} from './lib/controlled-funding-remote-selection.mjs';
export const REMOTE_PASSWORD_WAIT_MS=80*60*1000;
const ROOT=resolve(fileURLToPath(new URL('../',import.meta.url))),PURPOSE='original-alice-browser-stock-funding';
const need=(ok,cause)=>{if(!ok)throw Error(cause);},hash=raw=>createHash('sha256').update(raw).digest('hex');
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)&&/[1-9a-f]/.test(value),absolute=value=>typeof value==='string'&&resolve(value)===value&&value.startsWith('/')&&!/[\x00-\x1f\x7f]/.test(value);
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join('|')===[...keys].sort().join('|');
const git=args=>execFileSync('/usr/bin/git',['-C',ROOT,...args],{env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_NO_REPLACE_OBJECTS:'1',GIT_GRAFT_FILE:'/dev/null',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'},timeout:10000,maxBuffer:8*1024*1024,stdio:['ignore','pipe','pipe']});
const SOURCE=['scripts/controlled-browser-stock-funding-remote-owner.mjs','scripts/lib/controlled-browser-funding-wire.ts','scripts/lib/controlled-browser-funding-selection.ts','scripts/lib/controlled-funding-network.ts','scripts/lib/existing-wallet-auth.ts','scripts/lib/controlled-funding-public-producer.mjs','scripts/lib/controlled-funding-public-producer-selection.mjs','scripts/stock-hidden-tty-reader.py','packages/e2e/scripts','packages/e2e/fixtures','packages/core/src','packages/extension/src','packages/wasm/src','packages/assets/src','package.json','package-lock.json'];
export async function remoteFundingSource(){
 need(!git(['status','--porcelain','--untracked-files=all']).toString().trim()&&git(['remote','get-url','such-gitea']).toString().trim()==='ssh://such-git@git.such.software:2222/such-gitea/smirk-monorepo.git','remote_funding_canonical_clean_source');
 need(git(['ls-files','-v','-z']).toString().split('\0').filter(Boolean).every(row=>row.startsWith('H ')),'remote_funding_hidden_index_flags');
 const head=git(['rev-parse','HEAD']).toString().trim(),names=git(['ls-files','-z','--',...SOURCE]).toString().split('\0').filter(Boolean).sort(),inputs={};need(names.length>0&&names.length<=4096,'remote_funding_source_bound');
 for(const name of names){const raw=await readFundingPublicInput(join(ROOT,name),4*1024*1024);need(hash(raw)===hash(git(['show',head+':'+name])),'remote_funding_tracked_source_changed');inputs[name]=hash(raw);}
 const selector='scripts/lib/controlled-funding-remote-selection.mjs';need(hash(await readFundingPublicInput(join(ROOT,selector),65536))===hash(git(['show',head+':'+selector])),'remote_funding_selector_changed');return{sourceCommit:head,codeSha256:hash(canonical(inputs))};
}
export function validateRemoteFundingReview(value,reviewSha256,selection,now=Date.now()){
 need(exact(value,['schema','kind','purpose','reviewedAt','validUntil','maxRunMs','out','codeSha256','runtime','chromiumSha256','profileIdentity','originalArtifactSha256','addonDirectory','addonManifestSha256','publicReviewPath','publicReviewSha256','inputAssessmentPath','inputAssessmentSha256']),'remote_funding_review_fields');
 need(value.schema===1&&value.kind==='controlled-stock-funding-remote-review'&&value.purpose===PURPOSE,'remote_funding_review_scope');
 need(Number.isSafeInteger(value.reviewedAt)&&Number.isSafeInteger(value.validUntil)&&value.reviewedAt<=now&&now<value.validUntil&&value.validUntil<=value.reviewedAt+86400000&&Number.isSafeInteger(value.maxRunMs)&&value.maxRunMs>=1000&&value.maxRunMs<=300000,'remote_funding_review_lifetime');
 need(['out','addonDirectory','publicReviewPath','inputAssessmentPath'].every(key=>absolute(value[key]))&&value.out.startsWith('/home/jw/Build/'),'remote_funding_review_paths');
 need(['codeSha256','chromiumSha256','originalArtifactSha256','addonManifestSha256','publicReviewSha256','inputAssessmentSha256'].every(key=>digest(value[key]))&&value.runtime?.schema===1&&sameOwnedChromiumProfile(value.profileIdentity,value.profileIdentity),'remote_funding_review_bindings');
 if(selection){const entries=Array.isArray(selection)?selection:[selection];need(Object.isFrozen(selection)&&entries.length>0&&entries.length<=4&&entries.every(entry=>Object.isFrozen(entry)&&exact(entry,['schema','remoteReviewSha256','codeSha256','activationEvidenceSha256'])&&entry.schema===1&&[entry.remoteReviewSha256,entry.codeSha256,entry.activationEvidenceSha256].every(digest))&&new Set(entries.map(entry=>entry.remoteReviewSha256)).size===entries.length&&entries.some(entry=>entry.remoteReviewSha256===reviewSha256&&entry.codeSha256===value.codeSha256),'remote_funding_different_selected_review');}
 return value;
}
export function remoteFundingFailureCause(error){
 if(error instanceof AggregateError&&error.cause&&error.cause!==error){const primary=remoteFundingFailureCause(error.cause);if(primary!=='remote_funding_owner_unknown')return primary;}
 if(error instanceof Error&&/^(?:remote_funding|funding|browser_funding|controlled_browser_funding|locked_storage)_[a-z0-9_]{1,100}$/.test(error.message))return error.message;
 if(['ENOENT','EEXIST','EACCES','EPERM','ENOSPC','ELOOP','EPIPE'].includes(error?.code))return 'remote_funding_cause_'+error.code.toLowerCase();return 'remote_funding_owner_unknown';
}
export function requireRemoteBrowserAction(value){
 need(exact(value,['ok','cause'])&&typeof value.ok==='boolean'&&typeof value.cause==='string'&&(value.cause==='none'||/^(?:browser_funding|controlled_browser_funding)_[a-z0-9_]{1,100}$/.test(value.cause)),'remote_funding_browser_action_unknown');
 need(value.ok&&value.cause==='none',value.cause==='none'?'remote_funding_browser_action_refused':value.cause);
}
async function newPublicFile(path,bytes){const fd=await open(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);try{await fd.writeFile(bytes);await fd.sync();}finally{await fd.close();}need(hash(await readFundingPublicInput(path,2*1024*1024))===hash(bytes),'remote_funding_public_write_changed');}
const writeLine=value=>new Promise((resolve,reject)=>process.stdout.write(JSON.stringify(value)+'\n',error=>error?reject(Error('remote_funding_stdout_unknown')):resolve()));
/** One local private frame only. SSH stdin is a different, public channel. */
export async function readRemoteFundingPassword(stream,signal,timeoutMs=REMOTE_PASSWORD_WAIT_MS){
 const bytes=Buffer.alloc(1028);let used=0;
 try{return await new Promise((resolve,reject)=>{let ended=false;const finish=error=>{if(ended)return;ended=true;clearTimeout(timer);signal.removeEventListener('abort',abort);stream.off('data',data);stream.off('end',end);stream.off('error',failed);stream.destroy();if(error){reject(error);return;}try{const password=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(4,used));need(password.length>0,'remote_funding_empty_password');resolve(password);}catch{reject(Error('remote_funding_password_utf8'));}};
 const abort=()=>finish(Error('remote_funding_owner_revoked')),failed=()=>finish(Error('remote_funding_private_pipe_unknown'));
 const data=chunk=>{try{need(Buffer.isBuffer(chunk)&&used+chunk.length<=bytes.length,'remote_funding_private_frame_bound');chunk.copy(bytes,used);used+=chunk.length;if(used>=4)need(bytes.readUInt32BE(0)>0&&bytes.readUInt32BE(0)<=1024&&used<=bytes.readUInt32BE(0)+4,'remote_funding_private_frame_bound');}catch(error){finish(error);}finally{if(Buffer.isBuffer(chunk))chunk.fill(0);}};
 const end=()=>{try{need(used>=5&&bytes.readUInt32BE(0)===used-4,'remote_funding_private_frame_incomplete');finish();}catch(error){finish(error);}};
 const timer=setTimeout(()=>finish(Error('remote_funding_private_frame_timeout')),timeoutMs);signal.addEventListener('abort',abort,{once:true});stream.on('data',data);stream.once('end',end);stream.once('error',failed);if(signal.aborted)abort();
 });}finally{bytes.fill(0);}
}
/** Fixed, serial public protocol. It grants nothing until the real page/frame owner validates a request. */
export function remoteFundingReplies(input,output,controller,maximum){
 let buffer=Buffer.alloc(0),pending,id=0,closed=false;
 const fail=cause=>{if(closed)return;closed=true;controller.abort();const held=pending;pending=undefined;held?.reject(Error(cause));};
 const data=chunk=>{try{need(Buffer.isBuffer(chunk)&&buffer.length+chunk.length<=maximum+4096,'remote_funding_public_frame_bound');buffer=Buffer.concat([buffer,chunk]);let at;while((at=buffer.indexOf(10))>=0){const line=buffer.subarray(0,at);buffer=buffer.subarray(at+1);need(line.length>0&&pending,'remote_funding_unexpected_public_reply');let reply;try{reply=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(line));}catch{throw Error('remote_funding_public_reply_json');}need(exact(reply,['schema','kind','id','reply'])&&reply.schema===1&&reply.kind==='funding-bridge-reply'&&reply.id===pending.id&&reply.reply&&typeof reply.reply==='object'&&!Array.isArray(reply.reply),'remote_funding_public_reply_scope');const held=pending;pending=undefined;held.resolve(reply.reply);}}
 catch(error){fail(remoteFundingFailureCause(error));}};
 const eof=()=>fail('remote_funding_public_peer_closed');input.on('data',data);input.once('end',eof);input.once('error',eof);
 return Object.freeze({async request(request){need(!closed&&!pending&&++id<=16&&typeof request==='string'&&Buffer.byteLength(request)<=maximum,'remote_funding_public_request_scope');let yes,no;const result=new Promise((resolve,reject)=>{yes=resolve;no=reject;});pending={id,resolve:yes,reject:no};try{await output({schema:1,kind:'funding-bridge-request',id,request});}catch{fail('remote_funding_public_write_unknown');}return await result;},dispose(){closed=true;input.off('data',data);input.off('end',eof);input.off('error',eof);input.pause();const held=pending;pending=undefined;held?.reject(Error('remote_funding_public_bridge_retired'));buffer=Buffer.alloc(0);}});
}
/** Drive only the separately source-selected WOW enrollment confirmation. */
export async function awaitControlledFundingPreparation(page, preparation, current, allowEnrollment, password, deadline, recordEnrollmentIntent) {
 let settled=false, result, failure, confirmed=false, confirmationClosed=false;
 void preparation.then(value=>{result=value;settled=true;},error=>{failure=error;settled=true;});
 while(!settled) {
  current(); need(performance.now()<deadline,'remote_funding_prepare_deadline');
  const promptPresent=await page.getByTestId('operation-password').count();
  if(confirmed && !promptPresent)confirmationClosed=true;
  need(!(confirmed && confirmationClosed && promptPresent),'remote_funding_repeated_enrollment_prompt');
  if(!confirmed && promptPresent) {
   need(allowEnrollment,'remote_funding_unexpected_enrollment_prompt');
   const dialog=page.getByRole('dialog');
   need(await dialog.count()===1 && await dialog.getByText('Confirm your password to send WOW and save payment recovery details on this device.',{exact:true}).count()===1,'remote_funding_enrollment_prompt_unknown');
   need(typeof recordEnrollmentIntent==='function','remote_funding_enrollment_intent_required');await recordEnrollmentIntent();current();
   need(performance.now()<deadline,'remote_funding_prepare_deadline');
   try { await page.getByTestId('operation-password').fill(password,{timeout:5000}); } catch { throw Error('remote_funding_enrollment_password_input_unavailable'); }
   current();need(performance.now()<deadline,'remote_funding_prepare_deadline');
   try { await page.getByTestId('operation-password-confirm').click({timeout:5000}); } catch (failure) {
    const button=page.getByTestId('operation-password-confirm');
    if(await button.count()===0)throw Error('remote_funding_enrollment_confirm_disappeared');
    if(!await button.isEnabled())throw Error('remote_funding_enrollment_confirm_disabled');
    if(!await button.isVisible())throw Error('remote_funding_enrollment_confirm_hidden');
    const hit=await button.evaluate(element=>{const rect=element.getBoundingClientRect(),top=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);return top===element||!!top&&element.contains(top);});
    if(!hit)throw Error('remote_funding_enrollment_confirm_obstructed');
    if(failure instanceof Error && failure.name==='TimeoutError') {
     if(failure.message.includes('not stable'))throw Error('remote_funding_enrollment_confirm_unstable');
     if(failure.message.includes('intercepts pointer events'))throw Error('remote_funding_enrollment_confirm_intercepted');
     if(failure.message.includes('waiting for scheduled navigations'))throw Error('remote_funding_enrollment_confirm_navigation');
     const display=await page.evaluate(()=>new Promise(resolve=>{let ticks=0;const done=()=>resolve({ticks,visible:document.visibilityState==='visible',focused:document.hasFocus()});const timer=setTimeout(done,500);requestAnimationFrame(()=>{ticks++;requestAnimationFrame(()=>{ticks++;clearTimeout(timer);done();});});}));
     if(display.ticks<2)throw Error('remote_funding_enrollment_animation_stalled');
     if(!display.visible)throw Error('remote_funding_enrollment_page_hidden');
     if(!display.focused)throw Error('remote_funding_enrollment_page_unfocused');
     throw Error('remote_funding_enrollment_confirm_timeout');
    }
    throw Error('remote_funding_enrollment_confirm_unavailable');
   }
   confirmed=true;
  }
  if(confirmed&&await page.getByRole('alert').count())throw Error('remote_funding_enrollment_password_refused');
  await new Promise(resolve=>setTimeout(resolve,25));
 }
 if(failure)throw failure;
 return {result,confirmationSupplied:confirmed};
}

export async function runRemoteFundingOwner(args){
 assertFundingRuntimeArguments();for(const[key,value]of Object.entries(process.env))if(value&&(key.startsWith('VITE_')||['PLAYWRIGHT_BROWSERS_PATH','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','CHROME_PATH','CHROMIUM_PATH','BW_SESSION','SUCH_FLEET_OPERATOR_CONTEXT'].includes(key)))throw Error('remote_funding_environment_override');need((args.length===5&&args[0]==='--check'||args.length===7&&args[0]==='--fund'&&args[5]==='--password-fd'&&args[6]==='3')&&args[1]==='--review'&&args[3]==='--expect-review'&&absolute(args[2])&&digest(args[4]),'remote_funding_arguments');
 need(process.platform==='linux'&&homedir()==='/home/jw'&&!process.env.BW_SESSION&&!process.env.SUCH_FLEET_OPERATOR_CONTEXT,'remote_funding_linux_outside_credentials');
 const mutating=args[0]==='--fund';if(mutating)need(remoteFundingAdmission,'remote_funding_source_closed');
 need(execFileSync('/bin/sh',['-c','ulimit -c'],{env:{PATH:'/usr/bin:/bin'},timeout:1000,maxBuffer:64,encoding:'utf8'}).trim()==='0','remote_funding_core_dump_limit');
 const raw=await readFundingPublicInput(args[2],262144);need(hash(raw)===args[4],'remote_funding_review_changed');const review=validateRemoteFundingReview(JSON.parse(raw),args[4],mutating?remoteFundingAdmission:null);need(canonical(review)+'\n'===raw.toString('utf8')&&review.out===join(dirname(args[2]),'browser'),'remote_funding_canonical_review_or_output');
 const source=await remoteFundingSource(),runtime=await fundingRuntimeSnapshot(ROOT);need(source.codeSha256===review.codeSha256&&canonical(runtime)===canonical(review.runtime),'remote_funding_source_or_runtime_changed');
 const publicRaw=await readFundingPublicInput(review.publicReviewPath,65536),assessmentRaw=await readFundingPublicInput(review.inputAssessmentPath,2*1024*1024);need(hash(publicRaw)===review.publicReviewSha256&&hash(assessmentRaw)===review.inputAssessmentSha256,'remote_funding_public_artifact_changed');const policy=JSON.parse(publicRaw);need(canonical(policy)===publicRaw.toString('utf8')&&policy.policy?.walletFingerprint===ORIGINAL_FUNDING_INSPECTION.walletFingerprint&&policy.policy.backendUrl==='https://api.smirk.cash/api/v1'&&Array.isArray(policy.policy.operations)&&policy.policy.operations.length>0&&policy.policy.operations.length<=2&&policy.inputAssessment?.sha256===review.inputAssessmentSha256,'remote_funding_public_policy_scope');
 const operationIds=policy.policy.operations.map(operation=>operation.review?.operationId);need(operationIds.every(id=>typeof id==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(id))&&new Set(operationIds).size===operationIds.length,'remote_funding_operation_scope');
 const original=ORIGINAL_FUNDING_INSPECTION,prep=await readFundingPublicInput(original.preparation,4*1024*1024);need(hash(prep)===original.preparationSha256,'remote_funding_original_preparation');const prepared=JSON.parse(prep);need(prepared.extensionDirectory===original.extension&&prepared.expectedExtensionId===original.extensionId,'remote_funding_original_extension_origin');
 const profile=await retainedFundingProfileIdentity(original.profile);need(sameOwnedChromiumProfile(profile,prepared.profileIdentity)&&sameOwnedChromiumProfile(profile,review.profileIdentity),'remote_funding_original_profile');const inventory=await fundingArtifactInventory(original.extension);need(inventory.sha256===review.originalArtifactSha256,'remote_funding_original_artifact_changed');
 const addonBytes=await readFundingPublicInput(join(review.addonDirectory,'addon.json'),1024*1024);need(hash(addonBytes)===review.addonManifestSha256&&JSON.parse(addonBytes).kind==='controlled-stock-funding-inline-wallet-addon','remote_funding_inline_addon_required');const preparedAddon=await prepareFundingInspectionAddon({original:inventory,addon:review.addonDirectory,expectedAddonManifestSha256:review.addonManifestSha256});
 const {tsImport}=await import('tsx/esm/api'),browserSelection=await tsImport('./lib/controlled-browser-funding-selection.ts',import.meta.url),browserAdmission=browserSelection.findControlledBrowserFundingSelection(hash('smirk-basicswap-funding-outbox-v1\0policy\0'+canonical(policy.policy)));
 need(browserAdmission.inputAssessmentSha256===review.inputAssessmentSha256&&browserAdmission.backendReceiptSha256===policy.backendAdmission?.receiptSha256&&browserAdmission.retainedProfileIdentitySha256===hash(canonical(profile))&&browserAdmission.originalExtensionDirectorySha256===inventory.sha256&&browserAdmission.extensionId===original.extensionId&&browserAdmission.walletWasmSha256==='6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0','remote_funding_browser_policy_unqualified');
 const addonManifest=JSON.parse(addonBytes);need(/^[0-9a-f]{40}$/.test(addonManifest.sourceCommit)&&addonManifest.sourceInputs&&Object.keys(addonManifest.sourceInputs).length<=4096,'remote_funding_addon_source_scope');
 requireControlledFundingPublicProducer({root:ROOT,consumerCommit:source.sourceCommit,kind:'inline-addon',producerCommit:addonManifest.sourceCommit,manifestSha256:review.addonManifestSha256,sourceInputPaths:Object.keys(addonManifest.sourceInputs),
  context:{purpose:PURPOSE,policySha256:hash('smirk-basicswap-funding-outbox-v1\0policy\0'+canonical(policy.policy))}});
 for(const[path,digest]of Object.entries(addonManifest.sourceInputs)){need(path.startsWith(ROOT+'/')&&hash(await readFundingPublicInput(path,4*1024*1024))===digest,'remote_funding_addon_source_changed');if(!path.startsWith(ROOT+'/node_modules/'))need(hash(git(['show',addonManifest.sourceCommit+':'+path.slice(ROOT.length+1)]))===digest,'remote_funding_addon_git_source_changed');}
 const {chromium}=await import('@playwright/test'),image=await observedFundingBrowserExecutable(chromium);need(image.sha256===review.chromiumSha256,'remote_funding_chromium_changed');const parent=await lstat(dirname(review.out));need(parent.isDirectory()&&!parent.isSymbolicLink()&&parent.uid===process.getuid()&&(parent.mode&0o7777)===0o700&&await realpath(dirname(review.out))===dirname(review.out),'remote_funding_private_output_parent');
 try{await lstat(review.out);throw Error('remote_funding_existing_output');}catch(error){if(error.code!=='ENOENT')throw error;}
 if(!mutating)return{ok:true,mode:'check',purpose:PURPOSE,sourceCommit:source.sourceCommit,reviewSha256:args[4],browserOpened:false,passwordRead:false,financialAuthority:false};
 need(fstatSync(3).isFIFO()&&fstatSync(0).isFIFO()&&fstatSync(1).isFIFO(),'remote_funding_owned_private_and_public_pipes');
 const wire=await tsImport('./lib/controlled-browser-funding-wire.ts',import.meta.url);
 await mkdir(review.out,{mode:0o700});const release=await acquireFundingInspectionOwner(original.ownerDirectory),controller=new AbortController(),abort=()=>controller.abort();process.on('SIGINT',abort);process.on('SIGTERM',abort);const parentPid=process.ppid,parentTimer=setInterval(()=>{if(process.ppid!==parentPid)abort();},250),bridge=remoteFundingReplies(process.stdin,writeLine,controller,wire.FUNDING_BRIDGE_MAX_BYTES);
 let password='',placement,placementStarted=false,browserAttempted=false,retirement,cleaned=false,cause='none',reports=[],ledger;
 const assertCurrent=()=>need(!controller.signal.aborted&&process.ppid===parentPid&&Date.now()<review.validUntil,'remote_funding_owner_revoked');
 const currentReferences=async()=>{need(canonical(await remoteFundingSource())===canonical(source)&&canonical(await fundingRuntimeSnapshot(ROOT))===canonical(runtime)&&hash(await readFundingPublicInput(args[2],262144))===args[4]&&hash(await readFundingPublicInput(review.publicReviewPath,65536))===review.publicReviewSha256&&hash(await readFundingPublicInput(review.inputAssessmentPath,2*1024*1024))===review.inputAssessmentSha256,'remote_funding_reference_changed');};
 try{
  await writeLine({schema:1,kind:'controlled-stock-funding-remote-ready',mode:'funding',purpose:PURPOSE,sourceCommit:source.sourceCommit,reviewSha256:args[4],extensionId:original.extensionId,profileIdentitySha256:hash(canonical(profile)),passwordFrame:'be32-utf8-password-v1',financialAuthority:false});
  password=await readRemoteFundingPassword(createReadStream(null,{fd:3,autoClose:true}),controller.signal);assertCurrent();await currentReferences();
  placementStarted=true;placement=await installFundingInspectionAddon({extension:original.extension,addon:review.addonDirectory,expectedOriginalSha256:inventory.sha256,expectedAddonManifestSha256:review.addonManifestSha256,out:review.out,preparedAddon});
  browserAttempted=true;
  await withRetainedFundingBrowser({chromium,profile:original.profile,extension:original.extension,expectedProfile:profile,expectedExtensionId:original.extensionId,expectedExecutableSha256:review.chromiumSha256,signal:controller.signal,workTimeoutMs:review.maxRunMs,observeProcess:async value=>{await newPublicFile(join(review.out,'browser-process.json'),Buffer.from(canonical(value)+'\n'));}},async({context,origin,assertCurrent:browserCurrent})=>{
   const page=await context.newPage(),popupUrl=origin+'/'+STOCK_FUNDING_PAGE;let dispatching=false;
   const current=()=>{assertCurrent();browserCurrent();need(page.url()===popupUrl,'remote_funding_original_page_changed');};
   await context.route('**/*',route=>{const url=route.request().url();let allowed=fundingExtensionRequestAllowed(url,original.extensionId);try{allowed ||=new URL(url).origin==='https://api.smirk.cash';}catch{}return allowed?route.continue():route.abort();});await context.routeWebSocket(()=>true,route=>route.close());
   await page.exposeBinding(wire.FUNDING_BRIDGE_NAME,async(source,request)=>{
    const parsed=wire.decodeFundingBridgeRequest(request);need(source.page===page&&source.frame===page.mainFrame()&&source.frame.url()===popupUrl&&!dispatching&&operationIds.includes(parsed.payload?.review?.operationId),'remote_funding_original_frame_or_operation');if(parsed.operation!=='outcome')current();dispatching=true;
    try{const reply=await bridge.request(request);need(source.page===page&&source.frame===page.mainFrame()&&source.frame.url()===popupUrl,'remote_funding_original_frame_changed');if(parsed.operation!=='outcome')current();return reply;}finally{dispatching=false;}
   });
   let primary,failed=false;try{
    await page.goto(popupUrl,{waitUntil:'domcontentloaded',timeout:10000});await page.bringToFront();current();
    const foreground=await page.evaluate(()=>new Promise(resolve=>{let ticks=0,done=false;const finish=()=>{if(done)return;done=true;resolve({ticks,visible:document.visibilityState==='visible',focused:document.hasFocus()});};const timer=setTimeout(finish,2000);requestAnimationFrame(()=>{ticks++;requestAnimationFrame(()=>{ticks++;clearTimeout(timer);finish();});});}));
    current();need(foreground?.visible===true&&foreground?.focused===true&&foreground?.ticks===2,'remote_funding_foreground_unavailable');
    const unlock=await page.evaluate(async input=>{let owner;try{owner=await import('./controlled-stock-funding.js');await owner.unlockControlledStockFunding(input.review,input.password);return{ok:true,cause:'none'};}catch(error){let cause='browser_funding_refused_or_unknown';try{const view=await owner?.controlledStockFundingView();if(view?.cause&&view.cause!=='none')cause=view.cause;else if(error instanceof Error&&/^(?:browser_funding|controlled_browser_funding)_[a-z0-9_]{1,100}$/.test(error.message))cause=error.message;}catch{}return{ok:false,cause};}},{review:publicRaw.toString('utf8'),password});requireRemoteBrowserAction(unlock);current();
    const preparation=page.evaluate(async input=>{let owner;try{owner=await import('./controlled-stock-funding.js');await owner.prepareControlledStockFunding(input.review,input.assessment);return{ok:true,cause:'none'};}catch{let cause='browser_funding_refused_or_unknown';try{const view=await owner?.controlledStockFundingView();if(view?.cause&&view.cause!=='none')cause=view.cause;}catch{}return{ok:false,cause};}},{review:publicRaw.toString('utf8'),assessment:assessmentRaw.toString('utf8')});
    let prepared,preparationError;
    try{prepared=await awaitControlledFundingPreparation(page,preparation,current,browserSelection.controlledBrowserFundingWowLedgerSelected(browserAdmission.policySha256),password,performance.now()+review.maxRunMs,async()=>newPublicFile(join(review.out,'wow-enrollment-intent.json'),Buffer.from(canonical({schema:1,kind:'controlled-wow-enrollment-intent',state:'confirmation-pending',financialAuthority:false})+'\n')));}catch(error){preparationError=error;}
    ledger=await page.evaluate(async()=>(await import('./controlled-stock-funding.js')).controlledStockFundingLedgerReadback());if(ledger)await newPublicFile(join(review.out,'wallet-ledger-readback.json'),Buffer.from(canonical(ledger)+'\n'));
    const enrollment=await page.evaluate(async()=>(await import('./controlled-stock-funding.js')).controlledStockFundingEnrollmentReadback());if(enrollment)await newPublicFile(join(review.out,'wow-enrollment-result.json'),Buffer.from(canonical(enrollment)+'\n'));
    if(preparationError)throw preparationError;requireRemoteBrowserAction(prepared.result);
    if(prepared.confirmationSupplied)await newPublicFile(join(review.out,'wow-enrollment-confirmation.json'),Buffer.from(canonical({schema:1,kind:'controlled-wow-enrollment-confirmation',confirmationSupplied:true,financialAuthority:false})+'\n'));
    const end=performance.now()+review.maxRunMs;
    for(let index=0;index<operationIds.length;index++){
     current();await page.getByTestId('controlled-stock-funding-send').click({timeout:5000});let confirmed=false;
     while(true){current();need(performance.now()<end,'remote_funding_send_deadline');const view=await page.evaluate(async()=>(await import('./controlled-stock-funding.js')).controlledStockFundingView());
      reports=view.reports.map(row=>({operationId:row.operationId,status:row.status,txid:row.txid}));need(reports.length<=operationIds.length&&reports.every((row,n)=>row.operationId===operationIds[n]&&row.status==='submitted_unconfirmed'&&digest(row.txid)),'remote_funding_product_report_unknown');
      if(reports.length===index+1&&!view.busy)break;need(view.phase!=='failed'&&view.phase!=='closed',typeof view.cause==='string'&&/^browser_funding_[a-z0-9_]{1,95}$/.test(view.cause)?view.cause:'remote_funding_product_refused');
      if(confirmed&&await page.getByRole('alert').count())throw Error('remote_funding_operation_password_refused');
      if(!confirmed&&await page.getByTestId('operation-password').count()){await page.getByTestId('operation-password').fill(password,{timeout:5000});await page.getByTestId('operation-password-confirm').click({timeout:5000});confirmed=true;}
      await new Promise(resolve=>setTimeout(resolve,25));
     }
    }
    current();
   }catch(error){primary=error;failed=true;}
   password='';let timer;try{await Promise.race([page.evaluate(async()=>(await import('./controlled-stock-funding.js')).closeControlledStockFunding()),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('remote_funding_wallet_close_unknown')),5000);})]);}catch(error){if(failed)throw new AggregateError([primary,error],'remote_funding_wallet_cleanup_unknown',{cause:primary});throw error;}finally{clearTimeout(timer);}
   if(failed)throw primary;
  },async value=>{retirement=value;await newPublicFile(join(review.out,'browser-retirement.json'),Buffer.from(canonical(value)+'\n'));});
  await currentReferences();
 }catch(error){cause=remoteFundingFailureCause(error);}
 finally{password='';clearInterval(parentTimer);process.off('SIGINT',abort);process.off('SIGTERM',abort);bridge.dispose();controller.abort();}
 if(!browserAttempted)retirement={schema:1,kind:'retained-funding-browser-not-started',browserAttempted:false,terminal:true};
 const known=retirement?.kind==='retained-funding-browser-not-started'||retirement?.terminal===true&&retirement.retirementErrors===0;
 try{if(placement&&known){await placement.removeAfterRetirement(true);cleaned=true;}await release(known&&(!placementStarted||cleaned));}catch(error){if(cause==='none')cause=remoteFundingFailureCause(error);}
 if(cause==='none'&&(reports.length!==operationIds.length||reports.length===0))cause='remote_funding_missing_product_reports';
 const result={schema:1,kind:'controlled-stock-funding-remote-result',mode:'funding',purpose:PURPOSE,sourceCommit:source.sourceCommit,reviewSha256:args[4],ok:cause==='none',cause,reports,retirement:retirement??null,settlementVerified:false,financialAuthority:false};
 await newPublicFile(join(review.out,'result.json'),Buffer.from(canonical(result)+'\n'));await writeLine(result);return result;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))runRemoteFundingOwner(process.argv.slice(2)).then(result=>{if(result?.mode==='check')console.log(JSON.stringify(result));if(result?.ok===false)process.exitCode=1;},error=>{console.error(JSON.stringify({ok:false,cause:remoteFundingFailureCause(error),financialAuthority:false}));process.exitCode=1;});
