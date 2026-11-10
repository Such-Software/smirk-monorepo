/** Explicit nonfinancial locked preflight for the original Alice extension origin. */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { readFundingPublicInput, STOCK_FUNDING_PAGE, STOCK_FUNDING_MODULE, STOCK_FUNDING_WALLET_JS_SHA256, STOCK_FUNDING_WALLET_WASM_SHA256 } from './controlled-browser-funding-addon.mjs';
import { retainedFundingProfileIdentity, observedFundingBrowserExecutable, withRetainedFundingBrowser, fundingExtensionRequestAllowed } from './controlled-browser-funding-browser.mjs';
import { sameOwnedChromiumProfile } from './basicswap-native-maker-session.mjs';
import { fundingRuntimeSnapshot, assertFundingRuntimeArguments } from './controlled-browser-funding-runtime.mjs';
import { lockedFundingStorageInspectionAdmission } from './controlled-browser-funding-inspection-selection.mjs';
export { lockedFundingStorageInspectionAdmission } from './controlled-browser-funding-inspection-selection.mjs';
export const INSPECTION_SOURCE_INPUTS=Object.freeze([
 'packages/e2e/scripts/controlled-browser-funding-inspect.mjs','packages/e2e/scripts/controlled-browser-funding-addon.mjs',
 'packages/e2e/scripts/controlled-browser-funding-browser.mjs','packages/e2e/scripts/controlled-browser-funding-runtime.mjs','packages/e2e/scripts/basicswap-native-maker-session.mjs',
 'packages/e2e/scripts/basicswap-runner-diagnostics.mjs','packages/e2e/scripts/basicswap-native-firefox-focus.mjs',
 'packages/e2e/scripts/basicswap-browser-builders.mjs','scripts/basicswap-funded-leader-wasm.mjs','package.json','package-lock.json']);
const ROOT=resolve(fileURLToPath(new URL('../../../',import.meta.url)));
export const ORIGINAL_FUNDING_INSPECTION=Object.freeze({profile:'/home/jw/Build/smirk-first-native-r6-case-20261027/alice-profile-r1',
 extension:'/home/jw/Build/smirk-first-native-r6-case-20261027/prepared/extension',preparation:'/home/jw/Build/smirk-first-native-r6-case-20261027/prepared/preparation.json',
 preparationSha256:'ad766a68881aec2ee187afd3d1ed4b26d8f791ac8df2cbd55b06c0502ef2a5cc',
 ownerDirectory:'/home/jw/Build/smirk-ltc-funded-recovery-20261104',extensionId:'bleihakflfjkkellikdlfjkgbcbmcmil',walletFingerprint:'58cbdc9063aecc7e617c2c78b103d0cd93d72a126e460d0d5e154242e6722de3'});
const hash=raw=>createHash('sha256').update(raw).digest('hex');
const need=(value,cause)=>{if(!value)throw Error(cause);};
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const absolute=value=>typeof value==='string'&&resolve(value)===value&&value.startsWith('/')&&!/[\x00-\x1f\x7f]/.test(value);
const absent=async path=>{try{await lstat(path);}catch(error){if(error.code==='ENOENT')return;throw error;}throw Error('funding_inspection_existing_or_incomplete_output');};
async function newFile(path,raw){const file=await open(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);try{await file.writeFile(raw);await file.sync();}finally{await file.close();}need(hash(await readFundingPublicInput(path,Math.max(1,raw.length)))===hash(raw),'funding_inspection_write_readback');}
export async function fundingArtifactInventory(directory){
 need(absolute(directory)&&await realpath(directory)===directory,'funding_artifact_physical_root');
 const rows=[],bytes=new Map();let nodes=0,total=0;
 async function walk(path,prefix='',depth=0){
  need(++nodes<=4096&&depth<=32,'funding_artifact_inventory_bound');const info=await lstat(path);
  need(!info.isSymbolicLink()&&[0,process.getuid()].includes(info.uid)&&!(info.mode&0o022),'funding_artifact_custody');
  if(info.isDirectory()){for(const name of(await readdir(path)).sort()){need(name.length<=255&&!/[\x00-\x1f\x7f\\]/.test(name),'funding_artifact_name');await walk(join(path,name),prefix?prefix+'/'+name:name,depth+1);}return;}
  need(info.isFile()&&info.nlink===1,'funding_artifact_type');const raw=await readFundingPublicInput(path,32*1024*1024);total+=raw.length;need(total<=128*1024*1024,'funding_artifact_byte_bound');
  rows.push({path:prefix,bytes:raw.length,sha256:hash(raw)});bytes.set(prefix,raw);
 }
 await walk(directory);rows.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);return{files:rows,bytes,sha256:hash(canonical({schema:1,files:rows}))};
}
export async function acquireFundingInspectionOwner(directory){
 await retainedFundingProfileIdentity(directory);const path=join(directory,'recovery-owner.lock');
 const file=await open(path,constants.O_CREAT|constants.O_EXCL|constants.O_RDWR|constants.O_NOFOLLOW,0o600);const original=await file.stat({bigint:true});let released=false;
 const startedAt=Date.now(),raw=Buffer.from(canonical({schema:1,kind:'locked-stock-funding-inspection-owner',pid:process.pid,startedAt,unknownRetirementRequiresReview:true})+'\n');
 try{await file.writeFile(raw);await file.sync();}catch(error){await file.close();throw error;}
 const release=async known=>{if(released)return;released=true;try{need(known,'funding_inspection_owner_retained_for_review');const current=await lstat(path,{bigint:true}),held=await file.stat({bigint:true});need(['dev','ino','uid','mode','nlink'].every(key=>original[key]===current[key]&&original[key]===held[key])&&hash(await readFundingPublicInput(path,4096))===hash(raw),'funding_inspection_owner_changed');await unlink(path);}finally{await file.close();}};
 Object.defineProperty(release,'markerMetadata',{value:async()=>{
  need(!released,'funding_inspection_owner_released');const held=await file.stat({bigint:true}),named=await lstat(path,{bigint:true});
  need(original.nlink===1n&&['dev','ino','uid','mode','nlink'].every(key=>original[key]===held[key]&&original[key]===named[key])
   &&held.size===BigInt(raw.length)&&hash(await readFundingPublicInput(path,4096))===hash(raw),'funding_inspection_owner_changed');
  const after=await file.stat({bigint:true}),current=await lstat(path,{bigint:true});
  need(!released,'funding_inspection_owner_released');
  need(['dev','ino','uid','mode','nlink','size','mtimeNs','ctimeNs'].every(key=>held[key]===after[key]&&held[key]===current[key]),'funding_inspection_owner_changed');
  return Object.freeze({device:String(held.dev),inode:String(held.ino),uid:Number(held.uid),mode:Number(held.mode),nlink:String(held.nlink),bytes:raw.length,rawSha256:hash(raw),pid:process.pid,startedAt});
 }});
 return release;
}
/** Complete compatibility is checked before the diagnostic takes any owner or writes intent. */
export function validateFundingInspectionAddon(original,manifest){
 need(manifest&&['controlled-stock-funding-addon','controlled-stock-funding-metadata-addon','controlled-stock-funding-inline-wallet-addon'].includes(manifest.kind)&&manifest.financialAuthority===false&&Array.isArray(manifest.files)&&manifest.files.length===2
  &&manifest.files.every(row=>[STOCK_FUNDING_PAGE,STOCK_FUNDING_MODULE].includes(row.path))&&new Set(manifest.files.map(row=>row.path)).size===2,'funding_inspection_addon_scope');
 if(manifest.kind==='controlled-stock-funding-metadata-addon')need(manifest.metadataOnly===true&&manifest.walletInitialization===false&&manifest.privateOwnerExports===false,'funding_inspection_metadata_only_scope');
 else if(manifest.kind==='controlled-stock-funding-inline-wallet-addon')need(manifest.inlineWallet===true&&manifest.originalWalletReplacement===false&&manifest.metadataOnly===false&&manifest.walletInitialization===true&&manifest.privateOwnerExports===true&&manifest.walletJavascriptSha256===STOCK_FUNDING_WALLET_JS_SHA256&&manifest.walletWasmSha256===STOCK_FUNDING_WALLET_WASM_SHA256&&Number.isSafeInteger(manifest.walletWasmBytes)&&manifest.walletWasmBytes>0&&manifest.walletWasmBytes<=16*1024*1024,'funding_inspection_inline_wallet_scope');
 else{const wallet=original.files.find(row=>row.path==='wasm/smirk_wasm_bg.wasm');need(wallet&&wallet.sha256===manifest.walletWasmSha256&&wallet.bytes===manifest.walletWasmBytes,'funding_inspection_original_wallet_binary');}
}
const preparedAddons=new WeakMap();
/** Retain only the exact admitted manifest and both verified payloads before acquiring an owner. */
export async function prepareFundingInspectionAddon({original,addon,expectedAddonManifestSha256}){
 const manifestBytes=await readFundingPublicInput(join(addon,'addon.json'),1024*1024);
 need(hash(manifestBytes)===expectedAddonManifestSha256,'funding_inspection_reviewed_addon_changed');
 const manifest=JSON.parse(manifestBytes);validateFundingInspectionAddon(original,manifest);
 const payloads=new Map();for(const row of manifest.files){const raw=await readFundingPublicInput(join(addon,row.path),32*1024*1024);need(raw.length===row.bytes&&hash(raw)===row.sha256,'funding_inspection_addon_bytes_changed');payloads.set(row.path,raw);}
 const result=Object.freeze({originalSha256:original.sha256,manifestSha256:expectedAddonManifestSha256});preparedAddons.set(result,{manifest,manifestBytes,payloads});return result;
}
export async function installFundingInspectionAddon({extension,addon,expectedOriginalSha256,expectedAddonManifestSha256,out,preparedAddon}){
 const original=await fundingArtifactInventory(extension);need(original.sha256===expectedOriginalSha256,'funding_inspection_original_artifact_changed');
 for(const name of[STOCK_FUNDING_PAGE,STOCK_FUNDING_MODULE])await absent(join(extension,name));
 const prepared=preparedAddon??await prepareFundingInspectionAddon({original,addon,expectedAddonManifestSha256});
 need(preparedAddons.has(prepared)&&prepared.originalSha256===original.sha256&&prepared.manifestSha256===expectedAddonManifestSha256,'funding_inspection_prepared_addon_mismatch');
 const {manifest,manifestBytes,payloads}=preparedAddons.get(prepared);preparedAddons.delete(prepared);
 validateFundingInspectionAddon(original,manifest);
 const saved=join(out,'retained-extension');await mkdir(saved,{mode:0o700});
 for(const row of original.files){const path=join(saved,row.path);await mkdir(dirname(path),{recursive:true,mode:0o700});await newFile(path,original.bytes.get(row.path));}
 await newFile(join(out,'placement-intent.json'),Buffer.from(canonical({schema:1,kind:'locked-stock-funding-additive-intent',originalArtifactSha256:original.sha256,addonManifestSha256:hash(manifestBytes),files:manifest.files,financialAuthority:false})+'\n'));
 const created=[];
 for(const row of manifest.files){const raw=payloads.get(row.path);const path=join(extension,row.path);await newFile(path,raw);created.push({path,stat:await lstat(path,{bigint:true}),sha256:row.sha256});}
 const combined=await fundingArtifactInventory(extension);need(original.files.every(row=>combined.files.some(next=>canonical(next)===canonical(row)))&&combined.files.length===original.files.length+created.length,'funding_inspection_original_files_changed');
 return Object.freeze({originalSha256:original.sha256,combinedSha256:combined.sha256,async removeAfterRetirement(known){need(known,'funding_inspection_addition_retained_for_review');need((await fundingArtifactInventory(extension)).sha256===combined.sha256,'funding_inspection_combined_artifact_changed');
  for(const row of created){const now=await lstat(row.path,{bigint:true});need(['dev','ino','uid','mode','nlink','size','mtimeNs','ctimeNs'].every(key=>row.stat[key]===now[key])&&hash(await readFundingPublicInput(row.path,32*1024*1024))===row.sha256,'funding_inspection_added_file_changed');await unlink(row.path);}
  need((await fundingArtifactInventory(extension)).sha256===original.sha256,'funding_inspection_original_restore_failed');
 }});
}
export function admitFundingInspectionReview(raw,expected,admission,mutating){
 need(hash(raw)===expected,'funding_inspection_review_changed');const review=JSON.parse(raw);
 need(canonical(review)+'\n'===raw.toString('utf8'),'funding_inspection_canonical_review');
 if(mutating)need(admission&&admission.schema===1&&Object.isFrozen(admission)
  &&admission.reviewSha256===expected&&admission.reviewBaseCommit===review.sourceCommit
  &&/^[0-9a-f]{64}$/.test(admission.activationEvidenceSha256)&&/[1-9a-f]/.test(admission.activationEvidenceSha256),'funding_inspection_source_closed_or_different_review');
 return review;
}
async function source(base,inputs){
 const env={PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_GRAFT_FILE:'/dev/null'};
 const git=args=>execFileSync('/usr/bin/git',['-C',ROOT,...args],{env,timeout:10000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe']});
 need(!git(['status','--porcelain','--untracked-files=all']).toString().trim()&&git(['remote','get-url','such-gitea']).toString().trim()==='ssh://such-git@git.such.software:2222/such-gitea/smirk-monorepo.git','funding_inspection_canonical_clean_source');
 const head=git(['rev-parse','HEAD']).toString().trim();
 need(typeof base==='string'&&/^[0-9a-f]{40}$/.test(base)&&inputs&&Object.keys(inputs).sort().join('|')===[...INSPECTION_SOURCE_INPUTS].sort().join('|'),'funding_inspection_retained_code_scope');
 git(['merge-base','--is-ancestor',base,head]);
 // Root-reviewed locked diagnostics may use exact clean topic source. Financial and custody lanes require their separate protected admission.
 for(const path of INSPECTION_SOURCE_INPUTS){const blob=git(['show',base+':'+path]);need(inputs[path]===hash(blob)&&hash(await readFundingPublicInput(join(ROOT,path),4*1024*1024))===hash(blob),'funding_inspection_retained_code_changed');}
 const selection='packages/e2e/scripts/controlled-browser-funding-inspection-selection.mjs';
 need(hash(await readFundingPublicInput(join(ROOT,selection),65536))===hash(git(['show',head+':'+selection])),'funding_inspection_selector_bytes_changed');
 return head;
}
export async function runFundingStorageInspection(args){
 assertFundingRuntimeArguments(); // Cheap guard before operational filesystem/profile observation.
 need(args.length===6&&['--plan','--inspect'].includes(args[0])&&args[1]==='--review'&&args[3]==='--expect-review'&&args[5]==='--locked-storage-readback-v1','funding_inspection_explicit_arguments');
 need(absolute(args[2])&&/^[0-9a-f]{64}$/.test(args[4])&&/[1-9a-f]/.test(args[4]),'funding_inspection_exact_public_review');
 need(process.platform==='linux'&&homedir()==='/home/jw'&&!process.env.BW_SESSION&&!process.env.SUCH_FLEET_OPERATOR_CONTEXT,'funding_inspection_linux_outside_credentials');
 const admission=lockedFundingStorageInspectionAdmission;
 if(args[0]==='--inspect')need(admission,'funding_inspection_source_closed');
 const raw=await readFundingPublicInput(args[2],65536),review=admitFundingInspectionReview(raw,args[4],admission,args[0]==='--inspect');
 const admittedHead=await source(review.sourceCommit,review.sourceInputs);
 need(canonical(review)+'\n'===raw.toString('utf8')&&review.schema===1&&review.kind==='original-alice-locked-stock-storage-inspection'
  &&review.financialAuthority===false&&Date.now()>=review.reviewedAt&&Date.now()<review.validUntil
  &&Number.isSafeInteger(review.reviewedAt)&&Number.isSafeInteger(review.validUntil)&&review.validUntil<=review.reviewedAt+86400000
  &&absolute(review.out)&&review.out.startsWith('/home/jw/Build/')&&absolute(review.addonDirectory)&&review.addonDirectory.startsWith('/home/jw/Build/')
  &&[review.originalArtifactSha256,review.addonManifestSha256,review.chromiumSha256].every(value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)&&/[1-9a-f]/.test(value)),'funding_inspection_review_scope');
 const original=ORIGINAL_FUNDING_INSPECTION;
 need([original.profile,original.extension,original.ownerDirectory].every(path=>review.out!==path&&!review.out.startsWith(path+'/')&&!path.startsWith(review.out+'/')),'funding_inspection_output_overlap');
 const prepBytes=await readFundingPublicInput(original.preparation,4*1024*1024);need(hash(prepBytes)===original.preparationSha256,'funding_inspection_original_preparation');const prep=JSON.parse(prepBytes);
 need(prep.extensionDirectory===original.extension&&prep.expectedExtensionId===original.extensionId,'funding_inspection_original_origin');
 const profile=await retainedFundingProfileIdentity(original.profile);need(sameOwnedChromiumProfile(profile,prep.profileIdentity)&&sameOwnedChromiumProfile(profile,review.profileIdentity),'funding_inspection_original_profile');
 const inventory=await fundingArtifactInventory(original.extension);need(inventory.sha256===review.originalArtifactSha256,'funding_inspection_original_artifact_changed');
 const addon=await readFundingPublicInput(join(review.addonDirectory,'addon.json'),1024*1024);need(hash(addon)===review.addonManifestSha256&&JSON.parse(addon).sourceCommit===review.addonSourceCommit,'funding_inspection_reviewed_addon');
 const preparedAddon=await prepareFundingInspectionAddon({original:inventory,addon:review.addonDirectory,expectedAddonManifestSha256:review.addonManifestSha256});for(const name of[STOCK_FUNDING_PAGE,STOCK_FUNDING_MODULE])await absent(join(original.extension,name));
 const runtime=await fundingRuntimeSnapshot(ROOT);need(canonical(runtime)===canonical(review.runtime),'funding_inspection_reviewed_runtime');
 const {chromium}=await import('@playwright/test'),executable=await observedFundingBrowserExecutable(chromium);need(executable.sha256===review.chromiumSha256,'funding_inspection_reviewed_browser');
 await absent(review.out);
 if(args[0]==='--plan')return{ok:true,mode:'plan',changes:['retain public artifact preimage','add only fixed funding page/module','open original profile locked','inspect key/namespace metadata','retire browser','remove only owned additions'],custodyRead:false,financialAuthority:false};
 await mkdir(review.out,{mode:0o700});const release=await acquireFundingInspectionOwner(original.ownerDirectory);let placement,retirement,metadata,primary,caught=false,cleaned=false,placementStarted=false;
 try{
  placementStarted=true;placement=await installFundingInspectionAddon({extension:original.extension,addon:review.addonDirectory,expectedOriginalSha256:inventory.sha256,expectedAddonManifestSha256:review.addonManifestSha256,out:review.out,preparedAddon});
  const result=await withRetainedFundingBrowser({chromium,profile:original.profile,extension:original.extension,expectedProfile:profile,expectedExtensionId:original.extensionId,expectedExecutableSha256:review.chromiumSha256,workTimeoutMs:30000,observeProcess:async value=>{await newFile(join(review.out,'browser-process.json'),Buffer.from(canonical(value)+'\n'));}},async({context,origin})=>{
   let blocked=0;await context.route('**/*',route=>{return fundingExtensionRequestAllowed(route.request().url(),original.extensionId)?route.continue():(blocked++,route.abort());});
   await context.routeWebSocket(()=>true,route=>{blocked++;route.close();});const page=await context.newPage();await page.goto(origin+'/'+STOCK_FUNDING_PAGE);
   const view=await page.evaluate(async input=>{const owner=await import('./controlled-stock-funding.js');try{return {ok:true,value:await owner.inspectLockedStockFundingStorage(input)};}catch(error){return {ok:false,...owner.lockedStockFundingStorageFailure(error)};}},{mode:'locked-storage-readback-v1',extensionId:original.extensionId,walletFingerprint:original.walletFingerprint});
   need(view?.ok===true,view?.cause&&/^locked_storage_[a-z_]{1,80}$/.test(view.cause)?view.cause:'funding_inspection_metadata_unknown');return {inspection:view.value,postStartupPageBlockedRequests:blocked,ordinaryLockedStartupEffects:'reviewed-separately; not observed by post-startup routes'};
  },async value=>{await newFile(join(review.out,'browser-retirement.json'),Buffer.from(canonical(value)+'\n'));retirement=value;});metadata=result.value;
 }catch(error){caught=true;primary=error;}
 try{const known=!!retirement?.terminal&&retirement.retirementErrors===0;if(placement&&known){await placement.removeAfterRetirement(true);cleaned=true;}await release(known&&(!placementStarted||cleaned));}catch(error){if(!caught){caught=true;primary=error;}}
 try{need(canonical(await fundingRuntimeSnapshot(ROOT))===canonical(runtime),'funding_inspection_runtime_changed_after_work');need(await source(review.sourceCommit,review.sourceInputs)===admittedHead&&hash(await readFundingPublicInput(args[2],65536))===args[4]&&hash(await readFundingPublicInput(join(review.addonDirectory,'addon.json'),1024*1024))===review.addonManifestSha256,'funding_inspection_reference_changed_after_work');}catch(error){if(!caught){caught=true;primary=error;}}
 const result={schema:1,ok:!caught,metadata:metadata??null,retirement:retirement??null,originalFilesRestored:cleaned,inspectionRecordValuesRequested:false,ordinaryLockedStartupEffects:'reviewed-separately; normal background/cache/profile bookkeeping may occur',financialAuthority:false};
 await newFile(join(review.out,'result.json'),Buffer.from(canonical(result)+'\n'));if(caught)throw primary;return result;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))runFundingStorageInspection(process.argv.slice(2)).then(value=>console.log(JSON.stringify(value)),error=>{console.error(JSON.stringify({ok:false,cause:error instanceof Error&&/^(?:funding|locked_storage)_[a-z_]{1,100}$/.test(error.message)?error.message:'funding_inspection_refused_or_unknown',financialAuthority:false}));process.exitCode=1;});
