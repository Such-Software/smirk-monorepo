/** Exact fundless qualification relocation. This does not admit a release ingress. */
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,realpath,readdir,open,mkdir} from 'node:fs/promises';
import {dirname,join,resolve,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ordinarySessionProfile} from './ordinary-forward-session-profile.mjs';
import {ORDINARY_CURRENT_SESSION_PROFILE,ORDINARY_RUNNER_SESSION_PROFILE,assertFixedOrdinarySessionProfile,fixedOrdinarySessionAdmission} from './ordinary-current-session-profile.mjs';
import {readNativeProductAdmission,nativeProductAdmissionRefusalCause} from '../../extension/native-swap-product-plugin.ts';
import {nativeBundleInventory,validatePortableNativeBundle,localNativeProductEnvelope} from '../../../scripts/native-release-product.mjs';
function fixedOriginal(profile){return fixedOrdinarySessionAdmission(profile);}
const productNames=['swap_core.js','swap_core_bg.wasm','swap_core.d.ts','swap_core_bg.wasm.d.ts'];
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const encoded=value=>Buffer.from(JSON.stringify(value,null,2)+'\n');
const failures=new WeakMap();
function need(value,cause){if(!value){const error=Error('Qualification transport refused');failures.set(error,cause);throw error;}}
export function transportFailureCause(error){const known=error&&typeof error==='object'?failures.get(error):undefined;if(known)return known;const native=nativeProductAdmissionRefusalCause(error);if(native)return native;const code=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'code')?.value:undefined;return ['ENOENT','EEXIST','EACCES','EPERM','ELOOP','ENOTDIR','ENOSPC'].includes(code)?code:'unrecognized validation failure';}
async function safe(path){
 need(isAbsolute(path)&&resolve(path)===path&&await realpath(path)===path,'physical canonical path required');
 for(let at=path;;at=dirname(at)){const value=await lstat(at);need(!value.isSymbolicLink()&&[0,process.getuid()].includes(value.uid)&&(!(value.mode&0o022)||['/tmp','/private/tmp'].includes(at)&&Boolean(value.mode&0o1000)),'path custody differs');if(dirname(at)===at)break;}
}
async function read(path,limit){
 await safe(path);const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const before=await file.stat();need(before.isFile()&&before.nlink===1&&before.size>0&&before.size<=limit,'file bounds differ');const value=Buffer.alloc(before.size);let offset=0;while(offset<value.length){const chunk=await file.read(value,offset,Math.min(65536,value.length-offset),offset);need(chunk.bytesRead>0,'short artifact read');offset+=chunk.bytesRead;}need((await file.read(Buffer.alloc(1),0,1,offset)).bytesRead===0,'artifact grew during read');const after=await file.stat(),named=await lstat(path);need(value.length===before.size&&!named.isSymbolicLink()&&[after,named].every(row=>['dev','ino','size','mtimeMs','ctimeMs'].every(key=>row[key]===before[key])),'file changed');return value;}finally{await file.close();}
}
export async function createQualificationFiles(out,files){
 need(files instanceof Map&&files.size>0,'file inventory required');let total=0;for(const [name,bytes]of files){need(/^(native\/(original|product)|fixture|wallet)\/[A-Za-z0-9_.-]+$/.test(name)&&!name.split('/').some(part=>part==='.'||part==='..')&&Buffer.isBuffer(bytes),'fixed relative file required');total+=bytes.length;need(bytes.length>0&&bytes.length<=32*1024*1024&&total<=64*1024*1024,'copy byte bound exceeded');}
 await safe(dirname(out));await mkdir(out,{mode:0o700});
 for(const relative of ['native','native/original','native/product','fixture','wallet'])await mkdir(join(out,relative),{mode:0o700});
 for(const [name,bytes]of files){need(/^(native\/(original|product)|fixture|wallet)\/[A-Za-z0-9_.-]+$/.test(name)&&!name.split('/').some(part=>part==='.'||part==='..'),'fixed relative file required');const file=await open(join(out,name),'wx',0o600);try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}}
 for(const [name,bytes]of files)need((await read(join(out,name),32*1024*1024)).equals(bytes),'copy readback differs');
}
function nativeManifest(inventory,profile){return {schema:1,kind:'native-release-product-bundle',buildCommit40:profile.source,selector:profile.selector,originalAdmissionSha256:fixedOriginal(profile),files:inventory.rows};}
function assertNative(inventory,profile){
 const {original}=validatePortableNativeBundle(nativeManifest(inventory,profile),inventory,profile.source,'historical-product');
 need(original.sourceManifest.sha256===profile.inputs&&original.qualification.sha256===profile.qualification,'selected producer receipts differ');
 need(original.moduleSha256===profile.pins.productJavaScript&&original.wasmSha256===profile.pins.productWasm,'selected product differs');return original;
}
const extraNames={'fixture/swap_core.js':'leaderFixtureJavaScript','fixture/swap_core_bg.wasm':'leaderFixtureWasm','wallet/smirk_wasm.js':'walletJavaScript','wallet/smirk_wasm_bg.wasm':'walletWasm'};
async function inspect(bundle,profile,receiptRequired=true,localAdmission=false){
 await safe(bundle);const top=(await readdir(bundle)).sort();need(JSON.stringify(top)===JSON.stringify(['fixture','native',...(receiptRequired?['transport.json']:[]),...(localAdmission?['local-admission.json']:[]),'wallet'].sort()),'bundle membership differs');
 const inventory=await nativeBundleInventory(join(bundle,'native'),false,'historical-product');const original=assertNative(inventory,profile),files=new Map(inventory.rows.map(row=>['native/'+row.path,inventory.bytes.get(row.path)]));
 for(const directory of ['fixture','wallet']){await safe(join(bundle,directory));need((await lstat(join(bundle,directory))).isDirectory(),'artifact directory differs');const names=(await readdir(join(bundle,directory))).sort(),expected=Object.keys(extraNames).filter(name=>name.startsWith(directory+'/')).map(name=>name.split('/')[1]).sort();need(JSON.stringify(names)===JSON.stringify(expected),'artifact membership differs');}
 for(const [name,pin]of Object.entries(extraNames)){const bytes=await read(join(bundle,name),32*1024*1024);need(digest(bytes)===profile.pins[pin],'selected fixture or wallet differs');files.set(name,bytes);}
 const rows=[...files].map(([path,bytes])=>({path,bytes:bytes.length,sha256:digest(bytes)})).sort((a,b)=>a.path.localeCompare(b.path));
 const receipt={schema:1,kind:'ordinary-forward-fundless-transport',nativeSource:profile.source,selector:profile.selector,originalAdmissionSha256:fixedOriginal(profile),files:rows,releaseIngressProof:false,financialActivation:false};
 if(receiptRequired){const prior=JSON.parse((await read(join(bundle,'transport.json'),128*1024)).toString());need(JSON.stringify(prior)===JSON.stringify(receipt),'qualification receipt differs');}
 return {files,receipt,original};
}
async function write(path,bytes){const file=await open(path,'wx',0o600);try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}}
async function packFixed({admission,fixture,wallet,out},profile){
 const originalDigest=fixedOriginal(profile),raw=await read(admission,128*1024);need(digest(raw)===originalDigest,'original admission differs');const admitted=readNativeProductAdmission(admission,originalDigest),original=JSON.parse(raw);
 need(admitted.metadata.buildSourceCommit===profile.source&&admitted.metadata.selector===profile.selector,'selected native scope differs');
 const files=new Map([['native/original/admission.json',raw],['native/original/source-manifest.json',await read(original.sourceManifest.path,256*1024)],['native/original/qualification.json',await read(original.qualification.path,256*1024)]]);
 for(const name of productNames)files.set('native/product/'+name,await read(join(original.directory,name),16*1024*1024));
 for(const [name,pin]of Object.entries(extraNames)){const bytes=await read(join(name.startsWith('fixture/')?fixture:wallet,name.split('/')[1]),32*1024*1024);need(digest(bytes)===profile.pins[pin],'selected fixture or wallet differs');files.set(name,bytes);}
 await createQualificationFiles(out,files);const captured=await inspect(out,profile,false);admitted.check();await write(join(out,'transport.json'),encoded(captured.receipt));await inspect(out,profile);
 return {transportSha256:digest(encoded(captured.receipt)),originalAdmissionSha256:originalDigest,releaseIngressProof:false,financialActivation:false};
}
async function importFixed({bundle,out},profile){
 const originalDigest=fixedOriginal(profile),captured=await inspect(bundle,profile);await createQualificationFiles(out,captured.files);
 const copied=await inspect(out,profile,false);need(JSON.stringify(copied.receipt)===JSON.stringify(captured.receipt),'import inventory differs');
 const local=localNativeProductEnvelope(captured.original,join(out,'native')),bytes=encoded(local),path=join(out,'local-admission.json');await write(path,bytes);
 const admitted=readNativeProductAdmission(path,digest(bytes));admitted.check();await inspect(bundle,profile);await write(join(out,'transport.json'),encoded(captured.receipt));
 return {admission:path,admissionSha256:digest(bytes),originalAdmissionSha256:originalDigest,transportSha256:digest(encoded(captured.receipt)),releaseIngressProof:false,financialActivation:false};
}
/** Import only the exact independently collected public runner artifact. */
export async function importRunnerQualification({collection,out}){
 need([collection,out].every(path=>typeof path==='string'&&isAbsolute(path)&&resolve(path)===path)&&collection!==out&&!collection.startsWith(out+'/')&&!out.startsWith(collection+'/'),'runner output overlaps input');
 const profile=ORDINARY_RUNNER_SESSION_PROFILE,expectedCollection='da1270557fffda6f0467b1439ac66c042d464128fa1575ec986b8523763e4310';
 await safe(collection);const collectionPath=join(collection,'collection.json'),raw=await read(collectionPath,128*1024);need(digest(raw)===expectedCollection,'runner collection receipt differs');
 const receipt=JSON.parse(raw.toString('utf8'));need(receipt.schema===1&&receipt.kind==='native-pair-public-collection'&&receipt.repositoryId===299&&receipt.runId===17418&&receipt.jobId===24111&&receipt.head===profile.source&&receipt.attempt===1&&receipt.financialAuthority===false&&receipt.releaseAuthority===false,'runner collection identity differs');
 const receipts=['admission.json','admission.sha256','source-before.json','source-after.json','build-qualification.json','export-closure.json'];
 const components={product:productNames,fixture:productNames,wallet:['smirk_wasm.js','smirk_wasm_bg.wasm','smirk_wasm.d.ts','smirk_wasm_bg.wasm.d.ts']};
 const expected=[...receipts,...Object.entries(components).flatMap(([dir,names])=>names.map(name=>dir+'/'+name))].sort();
 need(JSON.stringify((await readdir(collection)).sort())===JSON.stringify([...receipts,'product','fixture','wallet','artifact.zip','collection.json'].sort()),'runner collection membership differs');
 for(const [dir,names]of Object.entries(components)){await safe(join(collection,dir));need(JSON.stringify((await readdir(join(collection,dir))).sort())===JSON.stringify([...names].sort()),'runner component membership differs');}
 need(Array.isArray(receipt.files)&&JSON.stringify(receipt.files.map(row=>row.path).sort())===JSON.stringify(expected),'runner receipt membership differs');
 const captured=new Map();for(const row of receipt.files){need(row&&Object.keys(row).sort().join('|')==='bytes|path|sha256'&&expected.includes(row.path),'runner receipt row differs');const bytes=await read(join(collection,row.path),32*1024*1024);need(bytes.length===row.bytes&&digest(bytes)===row.sha256,'runner member differs');captured.set(row.path,bytes);}
 const archive=await read(join(collection,'artifact.zip'),64*1024*1024);need(archive.length===receipt.archiveBytes&&digest(archive)===receipt.archiveSha256,'runner archive differs');
 const files=new Map([['native/original/admission.json',captured.get('admission.json')],['native/original/source-manifest.json',captured.get('source-before.json')],['native/original/qualification.json',captured.get('build-qualification.json')]]);
 for(const name of productNames)files.set('native/product/'+name,captured.get('product/'+name));
 for(const name of Object.keys(extraNames))files.set(name,captured.get(name));
 await createQualificationFiles(out,files);const copied=await inspect(out,profile,false);
 const local=localNativeProductEnvelope(copied.original,join(out,'native')),bytes=encoded(local),path=join(out,'local-admission.json');await write(path,bytes);
 const admitted=readNativeProductAdmission(path,digest(bytes));admitted.check();await write(join(out,'transport.json'),encoded(copied.receipt));
 await verifyFixedRelocation(path,digest(bytes),profile);
 for(const row of receipt.files)need((await read(join(collection,row.path),32*1024*1024)).equals(captured.get(row.path)),'runner member changed during import');
 need((await read(join(collection,'artifact.zip'),64*1024*1024)).equals(archive)&&(await read(collectionPath,128*1024)).equals(raw),'runner collection changed');
 return {admission:path,admissionSha256:digest(bytes),originalAdmissionSha256:fixedOriginal(profile),collectionSha256:expectedCollection,releaseIngressProof:false,financialActivation:false};
}
export const packQualification=options=>packFixed(options,ordinarySessionProfile());
export const importQualification=options=>importFixed(options,ordinarySessionProfile());
export const packCurrentQualification=options=>packFixed(options,ORDINARY_CURRENT_SESSION_PROFILE);
export const importCurrentQualification=options=>importFixed(options,ORDINARY_CURRENT_SESSION_PROFILE);
/** Verify the exact retained original and deterministic local envelope, with no caller-selected tuple. */
async function verifyFixedRelocation(path,expectedDigest,profile){
 fixedOriginal(profile);need(isAbsolute(path)&&join(dirname(path),'local-admission.json')===path,'fixed local admission required');
 const bundle=dirname(path),first=await inspect(bundle,profile,true,true);
 const expected=encoded(localNativeProductEnvelope(first.original,join(bundle,'native'))),actual=await read(path,128*1024);
 need(digest(actual)===expectedDigest&&actual.equals(expected),'local admission differs from retained original');
 const last=await inspect(bundle,profile,true,true);
 need(JSON.stringify(first.receipt)===JSON.stringify(last.receipt),'relocation changed during verification');
 const reread=await read(path,128*1024);need(reread.equals(actual),'local admission changed during verification');
}
export const verifyHistoricalQualificationRelocation=(path,digest)=>verifyFixedRelocation(path,digest,ordinarySessionProfile());
export const verifyCurrentQualificationRelocation=(path,digest)=>verifyFixedRelocation(path,digest,ORDINARY_CURRENT_SESSION_PROFILE);
export const verifyRunnerQualificationRelocation=(path,digest)=>verifyFixedRelocation(path,digest,ORDINARY_RUNNER_SESSION_PROFILE);
export function transportArguments(args){
 const mode=args[0],flags=mode==='pack'?['--admission','--fixture-pkg','--wallet-pkg','--out']:mode==='import'?['--bundle','--out']:mode==='import-runner'?['--collection','--out']:[];
 need(flags.length&&args.length===flags.length*2+1&&flags.every((flag,index)=>args[1+index*2]===flag),'fixed arguments required');
 const values=flags.map((_,index)=>args[2+index*2]);for(const value of values)need(typeof value==='string'&&isAbsolute(value)&&resolve(value)===value&&!value.includes('\0'),'canonical arguments required');
 const out=values.at(-1);need(values.slice(0,-1).every(value=>value!==out&&!value.startsWith(out+'/')),'output overlaps input');
 return mode==='pack'?{mode,admission:values[0],fixture:values[1],wallet:values[2],out}:mode==='import-runner'?{mode,collection:values[0],out}:{mode,bundle:values[0],out};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const options=transportArguments(process.argv.slice(2));console.log(JSON.stringify(await (options.mode==='pack'?packQualification(options):options.mode==='import-runner'?importRunnerQualification(options):importQualification(options))))}
 catch(error){console.error('Qualification artifact transport refused: '+transportFailureCause(error)+'. Original evidence and partial output remain retained.');process.exitCode=1;}
}
