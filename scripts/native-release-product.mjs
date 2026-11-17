/** Candidate artifact transport only. Existing source gates retain financial authority. */
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {lstat,realpath,readdir,open,mkdir} from 'node:fs/promises';
import {dirname,resolve,join,isAbsolute,win32} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inspectBuildIdentity,assertPublicReleaseEnvironment} from './release-admission.mjs';
const ROOT=resolve(fileURLToPath(new URL('../',import.meta.url)));
// Exact transport profiles only. A profile never activates wallet authority.
const releaseSelectors = new Set([
 'browser-funded-leader,browser-owned-follower-recovery',
 'browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse',
]);
const productNames=['swap_core.js','swap_core_bg.wasm','swap_core.d.ts','swap_core_bg.wasm.d.ts'];
const walletNames=['smirk_wasm.js','smirk_wasm_bg.wasm','smirk_wasm.d.ts','smirk_wasm_bg.wasm.d.ts'];
const historicalFiles=['original/admission.json','original/source-manifest.json','original/qualification.json',...productNames.map(name=>'product/'+name)].sort();
const fixedFiles=[...historicalFiles,...walletNames.map(name=>'wallet/'+name)].sort();
export const nativeReleaseBundleFiles=Object.freeze([...fixedFiles,'manifest.json']);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const hex=(value,length=64)=>typeof value==='string'&&new RegExp('^[0-9a-f]{'+length+'}$').test(value);
const refusals=new WeakMap();let nativeAdmissionCause;
class NativeReleaseRefusal extends Error{constructor(cause){super('Native release package refused');refusals.set(this,cause);}}
const need=(value,cause)=>{if(!value)throw new NativeReleaseRefusal(cause);};
export function nativeReleaseRefusalCause(error){try{const own=error&&typeof error==='object'?refusals.get(error):undefined;if(own)return own;const native=nativeAdmissionCause?.(error);if(native)return native;const code=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'code'):undefined;return code&&'value'in code&&['ENOENT','EEXIST','EACCES','EPERM','ELOOP','ENOTDIR','ENOSPC'].includes(code.value)?code.value:'unrecognized validation failure';}catch{return 'unrecognized validation failure';}}
function closed(value,fields){need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype,'invalid metadata');const own=Object.getOwnPropertyDescriptors(value);need(Reflect.ownKeys(own).length===fields.length&&fields.every(name=>own[name]&&'value'in own[name]),'invalid metadata fields');return Object.fromEntries(fields.map(name=>[name,own[name].value]));}
async function nativePolicy(){const module=await import(new URL('../packages/extension/native-swap-product-plugin.ts',import.meta.url).href);nativeAdmissionCause=module.nativeProductAdmissionRefusalCause;return module;}
async function safePath(path){
 const policy=await nativePolicy();need(policy.nativeProductCanonicalPath(path,process.platform),'noncanonical path');
 for(let at=path;;at=dirname(at)){const info=await lstat(at);need(policy.nativeProductPathStatAllowed(info,process.platform,['/private/tmp','/tmp'].includes(at)),'unsafe artifact path');if(dirname(at)===at)break;}
}
async function read(path,maximum){
 await safePath(path);const handle=await open(path,'r');let bytes;
 try{const before=await handle.stat();need(before.isFile()&&before.nlink===1&&before.size>0&&before.size<=maximum,'invalid file');bytes=await handle.readFile();const after=await handle.stat(),named=await lstat(path);need(!named.isSymbolicLink()&&bytes.length===before.size&&[after,named].every(row=>['dev','ino','size','mtimeMs','ctimeMs'].every(key=>row[key]===before[key])),'file changed');return bytes;}finally{await handle.close();}
}
async function write(path,bytes){const handle=await open(path,'wx',0o600);try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}}
async function newDirectory(path){await safePath(dirname(path));await mkdir(path,{mode:0o700});}
/** Compare all reviewed browser rows without creating or selecting an admission. */
export function assertBrowserReleaseTuple(tuple, modules){
 const keys=['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'];
 need(tuple && keys.every(key=>hex(tuple[key])) && Array.isArray(modules),'invalid release tuple');
 const supported=[];
 for(const module of modules)for(const [name,row] of Object.entries(module)){
  if(!name.startsWith('reviewed') || row===null)continue;
  need(row&&['browser','persistent-browser-mv3','desktop','native-desktop'].includes(row.surface),'reviewed admission surface unknown');
  need(name.startsWith('reviewedHistorical'),'initial release authoring must remain closed');
  if(['desktop','native-desktop'].includes(row.surface))continue;
  need(row.source&&keys.every(key=>hex(row.source[key])),'retained historical tuple invalid');
  if(keys.every(key=>row.source[key]===tuple[key]))supported.push(name);
 }
 // Retained cohorts are not claims about this newly qualified product.
 return Object.freeze(supported.sort());
}
async function assertCurrentBrowserReleaseTuple(tuple){
 const paths=['native-ordinary-leader-admission.ts','native-ordinary-follower-admission.ts','native-ordinary-reverse-admission.ts'];
 const modules=await Promise.all(paths.map(path=>import(new URL('../packages/core/src/internal/'+path,import.meta.url).href)));
 assertBrowserReleaseTuple(tuple,modules);
}
/** Exact membership and bytes, with no symlinks, hardlinks, hidden files or traversal. */
export async function nativeBundleInventory(directory,includeManifest=false,schema='release-pair'){
 need(['release-pair','historical-product'].includes(schema),'unknown bundle schema');
 await safePath(directory);need((await lstat(directory)).isDirectory(),'bundle is not a directory');const rows=[],bytes=new Map();let total=0,nodes=0;
 const allowed=new Set([...(schema==='historical-product'?historicalFiles:fixedFiles),...(includeManifest?['manifest.json']:[])]);
 async function visit(path,prefix=''){
  for(const name of (await readdir(path)).sort()){
   need(++nodes<=24&&/^[A-Za-z0-9_.-]+$/.test(name)&&name!=='.'&&name!=='..','invalid bundle entry');const relative=prefix+name,child=join(path,name),info=await lstat(child);need(!info.isSymbolicLink(),'bundle symlink');
   if(info.isDirectory()){need((schema==='historical-product'?['original','product']:['original','product','wallet']).includes(relative),'unexpected bundle directory');await visit(child,relative+'/');}
   else{need(allowed.has(relative),'unexpected bundle file');const value=await read(child,relative.endsWith('.wasm')?16*1024*1024:4*1024*1024);total+=value.length;need(total<=48*1024*1024,'bundle exceeds byte bound');rows.push({path:relative,bytes:value.length,sha256:hash(value)});bytes.set(relative,value);}
  }
 }
 await visit(directory);need(allowed.size===rows.length&&rows.every(row=>allowed.has(row.path)),'bundle file missing');rows.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);return {rows,bytes};
}
export function validatePortableNativeBundle(manifest,inventory,expectedCommit,schema='release-pair'){
 need(['release-pair','historical-product'].includes(schema),'unknown bundle schema');
 const v=closed(manifest,['schema','kind','buildCommit40','selector','originalAdmissionSha256','files']);
 need(v.schema===1&&v.kind==='native-release-product-bundle'&&hex(expectedCommit,40)&&v.buildCommit40===expectedCommit&&releaseSelectors.has(v.selector)&&hex(v.originalAdmissionSha256)&&Array.isArray(v.files),'bundle identity differs');
 const rows=inventory.rows.filter(row=>row.path!=='manifest.json');need(v.files.length===(schema==='historical-product'?historicalFiles.length:fixedFiles.length)&&JSON.stringify(v.files)===JSON.stringify(rows),'bundle inventory differs');
 const parse=name=>JSON.parse(inventory.bytes.get(name).toString('utf8'));
 const original=closed(parse('original/admission.json'),['schema','selector','bindingsVersion','buildSourceCommit','directory','moduleSha256','wasmSha256','sourceManifest','qualification']);
 need(original.schema===1&&original.bindingsVersion==='0.2.121'&&original.selector===v.selector&&original.buildSourceCommit===expectedCommit&&hash(inventory.bytes.get('original/admission.json'))===v.originalAdmissionSha256,'original admission differs');
 const source=closed(original.sourceManifest,['path','sha256']),qualification=closed(original.qualification,['path','sha256']);
 need(typeof original.directory==='string'&&typeof source.path==='string'&&typeof qualification.path==='string'&&hex(source.sha256)&&hex(qualification.sha256)&&hash(inventory.bytes.get('original/source-manifest.json'))===source.sha256&&hash(inventory.bytes.get('original/qualification.json'))===qualification.sha256,'original receipts differ');
 const proof=parse('original/qualification.json');need(proof.schema===1&&proof.status==='passed-build-and-export-closure'&&proof.sourceCommit===expectedCommit&&proof.nativeInputsMatchGitCommit===true&&proof.sourceBeforeAfterIdentical===true&&(schema==='historical-product'||proof.releaseSourceClean===true)&&proof.financialActivation===false&&Array.isArray(proof.artifacts),'original build was not clean and qualified');
 const product=proof.artifacts.filter(row=>row.mode==='product');need(product.length===1&&Array.isArray(product[0].files)&&product[0].files.length===productNames.length,'original product inventory differs');
 for(const name of productNames){const matches=product[0].files.filter(row=>typeof row.path==='string'&&row.path===original.directory+'/'+name);const bytes=inventory.bytes.get('product/'+name);need(matches.length===1&&matches[0].sha256===hash(bytes)&&matches[0].bytes===bytes.length,'qualified product file differs');}
 need(hash(inventory.bytes.get('product/swap_core.js'))===original.moduleSha256&&hash(inventory.bytes.get('product/swap_core_bg.wasm'))===original.wasmSha256,'product digest differs');
 if(schema==='release-pair'){const wallet=proof.artifacts.filter(row=>row.mode==='wallet');need(proof.walletFeature==='wallet-wow-spend-preparation'&&wallet.length===1&&Array.isArray(wallet[0].files)&&wallet[0].files.length===walletNames.length,'original wallet qualification differs');
 need(original.directory.endsWith('/product'),'original producer directory differs');const parent=original.directory.slice(0,-'/product'.length);
 for(const name of walletNames){const matches=wallet[0].files.filter(row=>row.path===parent+'/wallet/'+name),bytes=inventory.bytes.get('wallet/'+name);need(matches.length===1&&matches[0].sha256===hash(bytes)&&matches[0].bytes===bytes.length,'qualified wallet file differs');}}

 return Object.freeze({manifest:v,original});
}
async function checkedSource(commit){need(hex(commit,40),'expected build commit missing');const identity=inspectBuildIdentity(ROOT,commit);need(identity.sourceCommit===commit,'checked source differs');const env={PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_NO_REPLACE_OBJECTS:'1',GIT_GRAFT_FILE:'/dev/null',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'};const git=(...args)=>execFileSync('git',['-C',ROOT,...args],{env,timeout:10000,maxBuffer:8*1024*1024}).toString('utf8');need(!git('status','--porcelain','--untracked-files=all').trim()&&git('ls-files','-v','-z').split('\0').filter(Boolean).every(row=>row.startsWith('H ')),'checked source worktree differs');return identity;}
export async function packNativeReleaseProduct(options){
 assertPublicReleaseEnvironment(process.env);
 await checkedSource(options.commit);const {readNativeProductAdmission}=await nativePolicy(),admitted=readNativeProductAdmission(options.admission,options.digest);need(admitted.metadata.buildSourceCommit===options.commit&&releaseSelectors.has(admitted.metadata.selector),'producer identity differs');
 const raw=await read(options.admission,128*1024),original=JSON.parse(raw),source=await read(original.sourceManifest.path,256*1024),qualification=await read(original.qualification.path,256*1024);
 const walletDirectory=join(dirname(original.directory),'wallet');
 const walletWasm=await read(join(walletDirectory,'smirk_wasm_bg.wasm'),16*1024*1024);
 await assertCurrentBrowserReleaseTuple({nativeInputsDigest32:original.sourceManifest.sha256,productWasmDigest32:original.wasmSha256,productGlueDigest32:original.moduleSha256,walletWasmDigest32:hash(walletWasm)});
 await newDirectory(options.out);for(const name of ['original','product','wallet'])await mkdir(join(options.out,name),{mode:0o700});
 await write(join(options.out,'original/admission.json'),raw);await write(join(options.out,'original/source-manifest.json'),source);await write(join(options.out,'original/qualification.json'),qualification);
 for(const name of productNames)await write(join(options.out,'product',name),await read(join(original.directory,name),name.endsWith('.wasm')?16*1024*1024:512*1024));
 for(const name of walletNames)await write(join(options.out,'wallet',name),await read(join(walletDirectory,name),name.endsWith('.wasm')?16*1024*1024:4*1024*1024));
 const inventory=await nativeBundleInventory(options.out),manifest={schema:1,kind:'native-release-product-bundle',buildCommit40:options.commit,selector:original.selector,originalAdmissionSha256:hash(raw),files:inventory.rows};validatePortableNativeBundle(manifest,inventory,options.commit);admitted.check();await checkedSource(options.commit);
 const bytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n');await write(join(options.out,'manifest.json'),bytes);return Object.freeze({manifestSha256:hash(bytes),buildCommit40:options.commit});
}
export function localNativeProductEnvelope(original,directory){
 return {...original,directory:join(directory,'product'),sourceManifest:{...original.sourceManifest,path:join(directory,'original/source-manifest.json')},qualification:{...original.qualification,path:join(directory,'original/qualification.json')}};
}
export async function consumeNativeReleaseProduct(options){
 await checkedSource(options.commit);const inventory=await nativeBundleInventory(options.bundle,true),raw=inventory.bytes.get('manifest.json');need(hex(options.digest)&&hash(raw)===options.digest,'manifest digest differs');const {original}=validatePortableNativeBundle(JSON.parse(raw),inventory,options.commit);
 await newDirectory(options.out);for(const name of ['original','product','wallet'])await mkdir(join(options.out,name),{mode:0o700});for(const row of inventory.rows)await write(join(options.out,row.path),inventory.bytes.get(row.path));
 // This new path envelope never replaces or edits the producer's original admission or receipts.
 const copied=await nativeBundleInventory(options.out,true);need(JSON.stringify(copied.rows)===JSON.stringify(inventory.rows),'local copy differs');
 const local=localNativeProductEnvelope(original,options.out);
 const bytes=Buffer.from(JSON.stringify(local,null,2)+'\n'),path=join(options.out,'local-admission.json');await write(path,bytes);
 const {readNativeProductAdmission}=await nativePolicy(),admitted=readNativeProductAdmission(path,hash(bytes));admitted.check();await checkedSource(options.commit);
 need((await nativeBundleInventory(options.bundle,true)).rows.every((row,index)=>JSON.stringify(row)===JSON.stringify(inventory.rows[index])),'download changed');
 return Object.freeze({admission:path,admissionSha256:hash(bytes),originalAdmissionSha256:hash(inventory.bytes.get('original/admission.json')),manifestSha256:options.digest,financialActivation:false});
}
/** Install only the verified sealed wallet into the fixed generated package path. */
export async function installSealedReleaseWallet(options){
 await checkedSource(options.commit);
 need(options.out===join(ROOT,'crates/smirk-wasm/pkg'),'wallet output path differs');
 const inventory=await nativeBundleInventory(options.bundle,true),raw=inventory.bytes.get('manifest.json');
 need(hex(options.digest)&&hash(raw)===options.digest,'manifest digest differs');
 const {original}=validatePortableNativeBundle(JSON.parse(raw),inventory,options.commit);
 await assertCurrentBrowserReleaseTuple({nativeInputsDigest32:original.sourceManifest.sha256,productWasmDigest32:original.wasmSha256,productGlueDigest32:original.moduleSha256,walletWasmDigest32:hash(inventory.bytes.get('wallet/smirk_wasm_bg.wasm'))});
 try{await newDirectory(options.out);for(const name of walletNames)await write(join(options.out,name),inventory.bytes.get('wallet/'+name));}
 catch(error){if(error?.code!=='EEXIST')throw error;}
 await safePath(options.out);const names=(await readdir(options.out)).sort();
 need(JSON.stringify(names)===JSON.stringify([...walletNames].sort()),'installed wallet membership differs');
 for(const name of walletNames){const current=await read(join(options.out,name),name.endsWith('.wasm')?16*1024*1024:4*1024*1024);need(hash(current)===hash(inventory.bytes.get('wallet/'+name)),'installed wallet differs');}
 await checkedSource(options.commit);return Object.freeze({walletDirectory:options.out,manifestSha256:options.digest,financialActivation:false});
}
/** Normalize runner-provided Windows separators before writing the local envelope. */
export function canonicalNativeReleasePath(value,platform=process.platform){
 if(typeof value!=='string'||value.length>4096||/[\0\r\n]/.test(value))return null;
 if(platform==='win32')return /^[A-Za-z]:[\\/]/.test(value)&&!value.split(/[\\/]/).some(part=>part==='.'||part==='..')?win32.resolve(value):null;
 return isAbsolute(value)&&resolve(value)===value?value:null;
}
export function parseNativeReleaseArguments(args){
 const mode=args[0],names=mode==='pack'?['--admission','--expect-admission','--out','--build-commit']:['consume','install-wallet'].includes(mode)?['--bundle','--expect-manifest','--out','--build-commit']:[];
 need(names.length>0&&args.length===9&&names.every((name,index)=>args[1+index*2]===name),'fixed arguments required');const value={mode,out:canonicalNativeReleasePath(args[6]),commit:args[8],digest:args[4],...(mode==='pack'?{admission:canonicalNativeReleasePath(args[2])}:{bundle:canonicalNativeReleasePath(args[2])})};need(value.out&&(value.admission??value.bundle)&&hex(value.digest)&&hex(value.commit,40),'invalid arguments');return Object.freeze(value);
}
async function main(){const options=parseNativeReleaseArguments(process.argv.slice(2)),output=canonicalNativeReleasePath(process.env.GITHUB_OUTPUT);if(options.mode!=='install-wallet')need(output,'workflow output missing');const result=options.mode==='pack'?await packNativeReleaseProduct(options):options.mode==='consume'?await consumeNativeReleaseProduct(options):await installSealedReleaseWallet(options);if(options.mode==='install-wallet'){process.stdout.write(JSON.stringify(result)+'\n');return;}const text=options.mode==='pack'?'manifest_sha256='+result.manifestSha256+'\n':'admission='+result.admission+'\nadmission_sha256='+result.admissionSha256+'\n';const handle=await open(output,'a');try{await handle.writeFile(text);}finally{await handle.close();}process.stdout.write(JSON.stringify({...result,kind:'native-release-product',candidateOnly:true})+'\n');}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{process.stderr.write('Native release product refused: '+nativeReleaseRefusalCause(error)+'. No candidate admission was exported.\n');process.exitCode=1;});
