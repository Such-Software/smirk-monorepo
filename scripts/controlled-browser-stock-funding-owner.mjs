/** Fixed local Mac owner. Readonly assessment and separately closed funding composition. */
import { createHash } from 'node:crypto';
import { constants, fstatSync } from 'node:fs';
import { lstat,mkdir,open,readFile,realpath } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname,join,resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { fundingReadonlyRuntimeSnapshot as fundingRuntimeSnapshot,assertFundingRuntimeArguments } from '../packages/e2e/scripts/controlled-browser-funding-runtime.mjs';
import { readFundingPublicInput } from '../packages/e2e/scripts/controlled-browser-funding-addon.mjs';
import { readonlyFundingAssessmentAdmission } from './lib/controlled-funding-assessment-selection.mjs';
export { readonlyFundingAssessmentAdmission } from './lib/controlled-funding-assessment-selection.mjs';
const ROOT=resolve(fileURLToPath(new URL('../',import.meta.url))),PURPOSE='mac-alice-funding-readonly-assessment';
const JS='3d3fecd9d2fa66f1ef096fb94ea2a597d149f41af6f65175795e486d1533261c',WASM='6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0';
const BACKEND={source:'0a21f113133d0fe2d5636525393c01d273bb43c0',build:'2f6d5b49ec95c77cbc09ec193495a994f24b6d5d',binary:'0f016b3048e5ca01987a92714e965f227b3cdaf663155c49c9dfc6bac0149ecd'};
const SOURCE=['scripts/controlled-browser-stock-funding-owner.mjs','scripts/lib/controlled-funding-assessment.ts','scripts/observe-demo-balances.ts','scripts/lib/existing-wallet-auth.ts','packages/e2e/scripts/controlled-browser-funding-runtime.mjs','packages/e2e/scripts/controlled-browser-funding-addon.mjs','packages/core/src','packages/assets/src','packages/assets/package.json'];
const need=(value,cause)=>{if(!value)throw Error(cause);};
const hash=raw=>createHash('sha256').update(raw).digest('hex');
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)&&/[1-9a-f]/.test(value);
const absolute=value=>typeof value==='string'&&resolve(value)===value&&value.startsWith('/')&&!/[\x00-\x1f\x7f]/.test(value);
const atom=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(value)&&BigInt(value)<=(1n<<64n)-1n;
export function fundingOwnerFailureCause(error){
 if(error instanceof Error&&/^(?:assessment|funding_runtime|funding_public_input)_[a-z0-9_]{1,80}$/.test(error.message))return error.message.startsWith('assessment_')?error.message:'assessment_'+error.message;
 if(error instanceof SyntaxError)return 'assessment_public_json_invalid';
 const code=error?.code;if(['ENOENT','EACCES','EPERM','ELOOP','ENOTDIR','EIO','EMFILE','ENOSPC','EEXIST','ERR_MODULE_NOT_FOUND'].includes(code))return 'assessment_cause_'+code.toLowerCase();
 return 'assessment_owner_preflight_unknown';
}
const git=args=>execFileSync('/usr/bin/git',['-C',ROOT,...args],{env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_GRAFT_FILE:'/dev/null'},timeout:10000,maxBuffer:8*1024*1024,stdio:['ignore','pipe','pipe']});
export async function fundingAssessmentSource(scope=SOURCE){
 need(!git(['status','--porcelain','--untracked-files=all']).toString().trim()&&git(['remote','get-url','such-gitea']).toString().trim()==='ssh://such-git@git.such.software:2222/such-gitea/smirk-monorepo.git','assessment_canonical_clean_source');
 const head=git(['rev-parse','HEAD']).toString().trim(),flags=git(['ls-files','-v','-z']).toString().split('\0').filter(Boolean);need(flags.every(row=>row.startsWith('H ')),'assessment_hidden_index_flags');
 const names=git(['ls-files','-z','--',...scope]).toString().split('\0').filter(Boolean).sort(),inputs={};need(names.length>0&&names.length<=4096,'assessment_source_bound');
 for(const expected of scope){const entry=await lstat(join(ROOT,expected));need(!entry.isSymbolicLink()&&(entry.isFile()?names.includes(expected):entry.isDirectory()&&names.some(name=>name.startsWith(expected+'/'))),'assessment_source_closure_missing');}
 for(const name of names){need(!/[\r\n]/.test(name),'assessment_source_name');const bytes=await readFundingPublicInput(join(ROOT,name),4*1024*1024);need(hash(bytes)===hash(git(['show',head+':'+name])),'assessment_source_bytes_changed');inputs[name]=hash(bytes);}
 const selector='scripts/lib/controlled-funding-assessment-selection.mjs';need(hash(await readFundingPublicInput(join(ROOT,selector),65536))===hash(git(['show',head+':'+selector])),'assessment_selector_bytes_changed');
 return{sourceCommit:head,codeSha256:hash(canonical(inputs))};
}
export function validateAssessmentReview(value,reviewSha256,selection,now=Date.now()){
 const keys=['schema','kind','purpose','wallet','fundingAuthority','reviewedAt','validUntil','maxRunMs','codeSha256','walletFingerprint','publicKeysSha256','backendReceiptSha256','backendReceiptPath','targets','out','walletDirectory','runtime'];
 need(value&&Object.keys(value).sort().join('|')===keys.sort().join('|'),'assessment_review_fields');
 need(value?.schema===1&&value.kind==='controlled-stock-funding-readonly-assessment-review'&&value.purpose===PURPOSE&&value.wallet==='alice'&&value.fundingAuthority===false,'assessment_review_scope');
 need(Number.isSafeInteger(value.reviewedAt)&&Number.isSafeInteger(value.validUntil)&&value.reviewedAt<=now&&now<value.validUntil&&value.validUntil<=value.reviewedAt+86400000&&Number.isSafeInteger(value.maxRunMs)&&value.maxRunMs>=1000&&value.maxRunMs<=300000,'assessment_review_lifetime');
 need([value.codeSha256,value.walletFingerprint,value.backendReceiptSha256].every(digest)&&(value.publicKeysSha256===null||digest(value.publicKeysSha256))&&value.targets&&Object.keys(value.targets).sort().join('|')==='ltc|wow'&&Object.values(value.targets).every(atom),'assessment_review_binding');
 need(absolute(value.out)&&value.out.startsWith(join(homedir(),'Build')+'/')&&absolute(value.walletDirectory)&&absolute(value.backendReceiptPath)&&value.runtime?.schema===1,'assessment_review_paths_or_runtime');
 if(selection)need(Object.isFrozen(selection)&&selection.schema===1&&selection.reviewSha256===reviewSha256&&selection.codeSha256===value.codeSha256&&digest(selection.activationEvidenceSha256),'assessment_different_selected_review');return value;
}
export async function readFundingMnemonicFrame(stream,signal){
 const buffer=Buffer.alloc(1029);let used=0,delivered=false;
 try{return await new Promise((resolve,reject)=>{let ended=false;const finish=(error)=>{if(ended)return;ended=true;clearTimeout(timer);signal.removeEventListener('abort',abort);stream.off('data',data);stream.off('end',end);stream.off('error',failed);stream.pause();if(error){stream.destroy();reject(error);}else{delivered=true;resolve(buffer.subarray(4,used));}};
  const failed=()=>finish(Error('assessment_private_frame_unknown')),abort=()=>finish(Error('assessment_owner_canceled'));
  const data=chunk=>{if(!Buffer.isBuffer(chunk)){finish(Error('assessment_private_frame_type'));return;}try{need(used+chunk.length<=1028,'assessment_private_frame_bound');chunk.copy(buffer,used);used+=chunk.length;if(used>=4){const size=buffer.readUInt32BE(0);need(size>0&&size<=1024&&used<=size+4,'assessment_private_frame_bound');}}catch(error){finish(error);}finally{chunk.fill(0);}};
  const end=()=>{try{need(used>=5&&buffer.readUInt32BE(0)===used-4,'assessment_private_frame_incomplete');finish();}catch(error){finish(error);}};
  // No private input or writer lease is held during the existing hidden prompt budget.
  const timer=setTimeout(()=>finish(Error('assessment_private_frame_timeout')),40*60*1000);signal.addEventListener('abort',abort,{once:true});stream.on('data',data);stream.once('end',end);stream.once('error',failed);if(signal.aborted)abort();
 });}finally{if(!delivered)buffer.fill(0);}
}
export async function withFundingMnemonicFrame(stream,signal,use){
 let frame,mnemonic='';try{frame=await readFundingMnemonicFrame(stream,signal);try{mnemonic=new TextDecoder('utf-8',{fatal:true}).decode(frame);}catch{throw Error('assessment_private_utf8_invalid');}need(/^[a-z]+(?: [a-z]+)*$/.test(mnemonic)&&[12,15,18,21,24].includes(mnemonic.split(' ').length)&&mnemonic.normalize('NFKD')===mnemonic,'assessment_canonical_private_input');frame.fill(0);return await use(mnemonic);}
 finally{frame?.fill(0);mnemonic='';}
}
async function newPublicFile(path,bytes){const file=await open(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}need(hash(await readFundingPublicInput(path,2*1024*1024))===hash(bytes),'assessment_result_readback');}
export async function runReadonlyFundingOwner(args){
 assertFundingRuntimeArguments();
 need(args.length===5&&['--check','--assess'].includes(args[0])&&args[1]==='--review'&&args[3]==='--expect-review'&&absolute(args[2])&&digest(args[4]),'assessment_explicit_arguments');
 need(process.platform==='darwin'&&homedir()==='/Users/jw'&&!process.env.BW_SESSION&&!process.env.SUCH_FLEET_OPERATOR_CONTEXT,'assessment_local_mac_outside_vault');
 const selection=readonlyFundingAssessmentAdmission;if(args[0]==='--assess')need(selection,'assessment_source_closed');
 need(execFileSync('/bin/sh',['-c','ulimit -c'],{env:{PATH:'/usr/bin:/bin'},timeout:1000,maxBuffer:64,encoding:'utf8'}).trim()==='0','assessment_core_dump_limit');
 const raw=await readFundingPublicInput(args[2],262144);need(hash(raw)===args[4],'assessment_review_changed');const review=validateAssessmentReview(JSON.parse(raw),args[4],args[0]==='--assess'?selection:null);need(canonical(review)+'\n'===raw.toString('utf8'),'assessment_canonical_review');
 const source=await fundingAssessmentSource(),runtime=await fundingRuntimeSnapshot(ROOT);need(source.codeSha256===review.codeSha256&&canonical(runtime)===canonical(review.runtime),'assessment_reviewed_source_or_runtime');
 const backendRaw=await readFundingPublicInput(review.backendReceiptPath,65536);need(hash(backendRaw)===review.backendReceiptSha256,'assessment_backend_receipt_changed');const backend=JSON.parse(backendRaw),checked=Date.parse(backend.checked_at);
 need(backend.schema===1&&backend.kind==='smirk-backend-readonly-process-binding'&&backend.ok===true&&backend.source_commit===BACKEND.source&&backend.build_commit===BACKEND.build&&backend.running_binary_sha256===BACKEND.binary&&backend.active_main_pid===true&&backend.health_listener_matches_main_pid===true&&backend.process_lifetime_stable===true&&backend.matches_installed_artifact===true&&backend.health?.ok===true&&backend.health.version==='0.3.2'&&backend.health.contract_version_present===true&&Number.isFinite(checked)&&checked<=Date.now()&&Date.now()-checked<86400000,'assessment_backend_binding_unknown');
 const jsPath=join(review.walletDirectory,'smirk_wasm.js'),wasmPath=join(review.walletDirectory,'smirk_wasm_bg.wasm'),js=await readFundingPublicInput(jsPath,4*1024*1024),wasm=await readFundingPublicInput(wasmPath,16*1024*1024);need(hash(js)===JS&&hash(wasm)===WASM,'assessment_admitted_wallet_artifact');
 const parent=await lstat(dirname(review.out));need(parent.isDirectory()&&!parent.isSymbolicLink()&&parent.uid===process.getuid()&&(parent.mode&0o7777)===0o700&&await realpath(dirname(review.out))===dirname(review.out),'assessment_private_output_parent');
 try{await lstat(review.out);throw Error('assessment_existing_output');}catch(error){if(error.code!=='ENOENT')throw error;}
 if(args[0]==='--check')return{ok:true,mode:'check',purpose:PURPOSE,sourceCommit:source.sourceCommit,reviewSha256:args[4],custodyRead:false,fundingAuthority:false};
 need(fstatSync(0).isFIFO(),'assessment_private_stdin_pipe');
 const {tsImport}=await import('tsx/esm/api'),module=await tsImport('./lib/controlled-funding-assessment.ts',import.meta.url),{wasm_bindgen}=await import(pathToFileURL(jsPath));wasm_bindgen.initSync({module:wasm});need(typeof wasm_bindgen.compute_key_image==='function','assessment_native_keyimage_unavailable');
 await mkdir(review.out,{mode:0o700});const controller=new AbortController(),abort=()=>controller.abort();process.on('SIGINT',abort);process.on('SIGTERM',abort);
 const parentPid=process.ppid;let report,cause='none';const parentTimer=setInterval(()=>{if(process.ppid!==parentPid)controller.abort();},250);
 process.stdout.write(JSON.stringify({schema:1,kind:'controlled-stock-funding-owner-ready',mode:'readonly-assessment',purpose:PURPOSE,sourceCommit:source.sourceCommit,reviewSha256:args[4],privateFrame:'be32-utf8-mnemonic-v1',financialAuthority:false})+'\n');
 try{
  report=await withFundingMnemonicFrame(process.stdin,controller.signal,async mnemonic=>{
  need(Date.now()<review.validUntil,'assessment_review_expired_before_input');need(canonical(await fundingAssessmentSource())===canonical(source)&&canonical(await fundingRuntimeSnapshot(ROOT))===canonical(runtime),'assessment_owner_changed_before_input');
  const deadline=performance.now()+review.maxRunMs,timer=setTimeout(abort,review.maxRunMs);
  try{return await module.assessExistingFundingInputs(mnemonic,{walletFingerprint:review.walletFingerprint,publicKeysSha256:review.publicKeysSha256,reviewSha256:args[4],sourceSha256:source.codeSha256,backendReceiptSha256:review.backendReceiptSha256,targets:review.targets},
   {request:module.boundedFundingAssessmentRequest(fetch,deadline,controller.signal),keyImage:(...values)=>{const parsed=JSON.parse(wasm_bindgen.compute_key_image(...values));need(parsed.success===true&&digest(parsed.data),'assessment_native_keyimage_unknown');return parsed.data;},assertCurrent(){need(!controller.signal.aborted&&process.ppid===parentPid&&Date.now()<review.validUntil,'assessment_owner_revoked');}},deadline);
  }finally{clearTimeout(timer);}
  });
  need(canonical(await fundingAssessmentSource())===canonical(source)&&canonical(await fundingRuntimeSnapshot(ROOT))===canonical(runtime)&&hash(await readFundingPublicInput(args[2],262144))===args[4]&&hash(await readFundingPublicInput(review.backendReceiptPath,65536))===review.backendReceiptSha256&&hash(await readFundingPublicInput(jsPath,4*1024*1024))===JS&&hash(await readFundingPublicInput(wasmPath,16*1024*1024))===WASM,'assessment_owner_changed_after_work');
 }catch(error){cause=error instanceof Error&&/^assessment_[a-z0-9_]{1,80}$/.test(error.message)?error.message:module.assessmentFailureCause(error);}
 finally{clearInterval(parentTimer);controller.abort();process.off('SIGINT',abort);process.off('SIGTERM',abort);}
 let resultPath=null,resultSha256=null;if(cause==='none'){const bytes=Buffer.from(module.assessmentCanonical(report)+'\n');resultPath=join(review.out,'assessment.json');await newPublicFile(resultPath,bytes);resultSha256=hash(bytes);}
 const result={schema:1,kind:'controlled-stock-funding-owner-result',mode:'readonly-assessment',purpose:PURPOSE,sourceCommit:source.sourceCommit,reviewSha256:args[4],ok:cause==='none',cause,resultPath,resultSha256,fundingAuthority:false,privateInputDropped:true,privateProcessExitRequired:true};
 await newPublicFile(join(review.out,'owner-result.json'),Buffer.from(canonical(result)+'\n'));process.stdout.write(JSON.stringify(result)+'\n');return result;
}
/** Inert source and public artifact helpers shared by the closed financial composition. */
export const fundingOwnerPublicSupport = Object.freeze({ROOT,JS,WASM,BACKEND,need,hash,canonical,digest,absolute,git,newPublicFile});
export async function runFundingOwner(args){
 if(['--fund','--check-funding'].includes(args[0])){
  const {runFinancialFundingOwner}=await import('./controlled-browser-stock-funding-financial.mjs');
  return runFinancialFundingOwner(args);
 }
 return runReadonlyFundingOwner(args);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))runFundingOwner(process.argv.slice(2)).then(result=>{
 if(result?.mode==='check')console.log(JSON.stringify(result));if(result?.ok===false)process.exitCode=1;
},async error=>{
 const financial=['--fund','--check-funding'].includes(process.argv[2]);
 const cause=financial?(await import('./controlled-browser-stock-funding-financial.mjs')).financialOwnerFailureCause(error):fundingOwnerFailureCause(error);
 console.error(JSON.stringify({ok:false,cause,...(financial?{financialAuthority:false}:{fundingAuthority:false})}));process.exitCode=1;
});
