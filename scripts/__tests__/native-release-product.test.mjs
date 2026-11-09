import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,realpath,lstat,mkdir,writeFile,readFile,rm,symlink,link,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import yaml from 'js-yaml';
import {nativeBundleInventory,validatePortableNativeBundle,localNativeProductEnvelope,parseNativeReleaseArguments,canonicalNativeReleasePath,nativeReleaseRefusalCause} from '../native-release-product.mjs';
const root=resolve(fileURLToPath(new URL('../../',import.meta.url))),hash=bytes=>createHash('sha256').update(bytes).digest('hex'),commit='a'.repeat(40);
const policy=await import(new URL('../../packages/extension/native-swap-product-plugin.ts',import.meta.url).href);
const recoverySelector='browser-funded-leader,browser-owned-follower-recovery';
const reverseSelector=recoverySelector+',browser-owned-reverse';
async function fixture(selector=recoverySelector){
 const directory=await realpath(await mkdtemp(join(tmpdir(),'native-release-public-')));await chmod(directory,0o700);for(const name of ['original','product'])await mkdir(join(directory,name),{mode:0o700});
 const source=Buffer.from('[]\n'),names=['swap_core.js','swap_core_bg.wasm','swap_core.d.ts','swap_core_bg.wasm.d.ts'];
 const product=names.map(name=>({name,bytes:Buffer.from('public inert '+name)}));
 const qualification=Buffer.from(JSON.stringify({schema:1,status:'passed-build-and-export-closure',sourceCommit:commit,nativeInputsMatchGitCommit:true,sourceBeforeAfterIdentical:true,financialActivation:false,artifacts:[{mode:'product',files:product.map(row=>({path:'/linux/producer/product/'+row.name,bytes:row.bytes.length,sha256:hash(row.bytes)}))}]}));
 const original={schema:1,selector,bindingsVersion:'0.2.121',buildSourceCommit:commit,directory:'/linux/producer/product',moduleSha256:hash(product[0].bytes),wasmSha256:hash(product[1].bytes),sourceManifest:{path:'/linux/producer/source-before.json',sha256:hash(source)},qualification:{path:'/linux/producer/build-qualification.json',sha256:hash(qualification)}};
 const raw=Buffer.from(JSON.stringify(original));await writeFile(join(directory,'original/admission.json'),raw,{mode:0o600});await writeFile(join(directory,'original/source-manifest.json'),source,{mode:0o600});await writeFile(join(directory,'original/qualification.json'),qualification,{mode:0o600});for(const row of product)await writeFile(join(directory,'product',row.name),row.bytes,{mode:0o600});
 const inventory=await nativeBundleInventory(directory),manifest={schema:1,kind:'native-release-product-bundle',buildCommit40:commit,selector:original.selector,originalAdmissionSha256:hash(raw),files:inventory.rows};
 return {directory,inventory,manifest,original,raw,close:()=>rm(directory,{recursive:true,force:true})};
}
test('portable bundle preserves original bytes and relocates only local path references',async()=>{
 const f=await fixture();try{const accepted=validatePortableNativeBundle(f.manifest,f.inventory,commit),before=JSON.stringify(accepted.original),local=localNativeProductEnvelope(accepted.original,join(f.directory,'new-local'));assert.equal(JSON.stringify(accepted.original),before);assert.equal(hash(await readFile(join(f.directory,'original/admission.json'))),f.manifest.originalAdmissionSha256);assert.equal(local.moduleSha256,f.original.moduleSha256);assert.equal(local.sourceManifest.sha256,f.original.sourceManifest.sha256);assert.equal(local.qualification.sha256,f.original.qualification.sha256);assert.equal(local.directory,join(f.directory,'new-local/product'));assert.notEqual(local.sourceManifest.path,f.original.sourceManifest.path);assert.notEqual(hash(Buffer.from(JSON.stringify(local))),f.manifest.originalAdmissionSha256);}finally{await f.close();}
});
test('portable profiles keep reverse and forward recovery admissions distinct',async()=>{
 for(const selector of [recoverySelector,reverseSelector]){
  const f=await fixture(selector);try{
   const accepted=validatePortableNativeBundle(f.manifest,f.inventory,commit);assert.equal(accepted.original.selector,selector);
   const other=selector===recoverySelector?reverseSelector:recoverySelector;
   assert.throws(()=>validatePortableNativeBundle({...f.manifest,selector:other},f.inventory,commit));
  }finally{await f.close();}
 }
 for(const selector of ['browser-funded-leader','browser-owned-reverse',reverseSelector+',unreviewed',reverseSelector.split(',').reverse().join(','),reverseSelector+',browser-owned-reverse']){
  const f=await fixture(selector);try{assert.throws(()=>validatePortableNativeBundle(f.manifest,f.inventory,commit));}finally{await f.close();}
 }
});
test('portable inventory refuses extra, linked, changed and missing files before admission',async()=>{
 for(const mode of ['extra','symlink','hardlink','missing','changed']){const f=await fixture();try{const file=join(f.directory,'product/swap_core.js');if(mode==='extra')await writeFile(join(f.directory,'extra'),'public');if(mode==='symlink'){await rm(file);await symlink('swap_core.d.ts',file);}if(mode==='hardlink'){await rm(file);await link(join(f.directory,'product/swap_core.d.ts'),file);}if(mode==='missing')await rm(file);if(mode==='changed')await writeFile(file,'public different bytes');if(mode==='changed'){const changed=await nativeBundleInventory(f.directory);assert.throws(()=>validatePortableNativeBundle(f.manifest,changed,commit));}else await assert.rejects(nativeBundleInventory(f.directory));}finally{await f.close();}}
});
test('portable validation binds source, qualification, original admission and every product byte',async()=>{
 const f=await fixture();try{for(const change of [{buildCommit40:'b'.repeat(40)},{selector:'browser-funded-leader'},{originalAdmissionSha256:'c'.repeat(64)},{files:f.manifest.files.slice(1)}])assert.throws(()=>validatePortableNativeBundle({...f.manifest,...change},f.inventory,commit));
 for(const name of ['original/admission.json','original/source-manifest.json','original/qualification.json','product/swap_core_bg.wasm','product/swap_core.d.ts']){const bytes=new Map(f.inventory.bytes);bytes.set(name,Buffer.from('public changed bytes'));assert.throws(()=>validatePortableNativeBundle(f.manifest,{...f.inventory,bytes},commit));}
 }finally{await f.close();}
});
test('Windows public artifact paths use drive-local canonical names without POSIX ACL claims',()=>{
 const stat={uid:99999,mode:0o666,isSymbolicLink:()=>false};assert.equal(policy.nativeProductPathStatAllowed(stat,'win32'),true);assert.equal(policy.nativeProductPathStatAllowed(stat,'linux'),false);assert.equal(policy.nativeProductPathStatAllowed({...stat,isSymbolicLink:()=>true},'win32'),false);
 assert.equal(policy.nativeProductCanonicalPath('C:\\runner\\native\\admission.json','win32'),true);assert.equal(canonicalNativeReleasePath('C:/runner/native/admission.json','win32'),'C:\\runner\\native\\admission.json');assert.equal(canonicalNativeReleasePath('\\\\server\\share\\native','win32'),null);
 for(const name of ['C:relative.json','\\\\server\\share\\admission.json','C:\\runner\\..\\admission.json','C:\\runner\\line\nbreak'])assert.equal(policy.nativeProductCanonicalPath(name,'win32'),false);
 assert.equal(policy.nativeProductPathStatAllowed({uid:0,mode:0o1777,isSymbolicLink:()=>false},'linux',true),true);assert.equal(policy.nativeProductPathStatAllowed({uid:0,mode:0o777,isSymbolicLink:()=>false},'linux'),false);
});
test('fixed arguments and diagnostics refuse overrides and never evaluate error accessors',()=>{
 const valid=['pack','--admission','/public/admission.json','--expect-admission','a'.repeat(64),'--out','/public/new','--build-commit',commit];assert.equal(parseNativeReleaseArguments(valid).mode,'pack');for(const args of [[],valid.slice(0,-2),[...valid,'--enable-funding','yes'],valid.map((v,i)=>i===4?'wrong':v)])assert.throws(()=>parseNativeReleaseArguments(args));let read=false;const value=Object.create(null,{code:{get(){read=true;throw Error('private canary');}}});assert.equal(nativeReleaseRefusalCause(value),'unrecognized validation failure');assert.equal(read,false);assert.equal(nativeReleaseRefusalCause(new Proxy({},{getOwnPropertyDescriptor(){throw Error('private proxy canary');}})),'unrecognized validation failure');
});
test('candidate jobs bind the one Linux artifact to exact source and explicit build features',async()=>{
 const flow=yaml.load(await readFile(join(root,'.gitea/workflows/desktop-build.yml'),'utf8')),producer=flow.jobs.native_product;assert.equal(producer['runs-on'],'ubuntu-latest');assert.equal(producer.needs,'admission');assert.equal(producer.outputs.manifest_sha256,'${{ steps.bundle.outputs.manifest_sha256 }}');assert.ok(producer['timeout-minutes']>0);assert.equal(JSON.stringify(producer).includes('secrets.'),false);const toolchain=producer.steps.find(step=>step.uses?.startsWith('dtolnay/rust-toolchain@'));const rustSource=await readFile(join(root,'rust-toolchain.toml'),'utf8');const channel=rustSource.match(/^channel\s*=\s*"([^"]+)"/m)?.[1];assert.ok(channel);assert.equal(toolchain.with.toolchain,channel);
 for(const job of [flow.jobs.build,flow.jobs.extension]){assert.ok(job.needs.includes('admission')&&job.needs.includes('native_product'));assert.equal(job.env.WASM_WOW_SPEND_PREPARATION,'1');const admitted=job.steps.findIndex(step=>step.id==='native_product'),binding=job.steps.findIndex(step=>step.name==='Bind the admitted native product to frontend builds');assert.ok(admitted>=0&&binding>admitted);assert.equal(job.steps[admitted].env.NATIVE_MANIFEST_SHA256,'${{ needs.native_product.outputs.manifest_sha256 }}');assert.match(job.steps[admitted].run,/native-release-product\.mjs consume/);const downloaded=job.steps.find(step=>step.uses?.includes('gitea-download-artifact'));assert.match(downloaded.uses,/@[a-f0-9]{40}$/);assert.equal(downloaded.with.name,'smirk-native-product-${{ needs.admission.outputs.build_commit }}');}
 for(const target of flow.jobs.build.strategy.matrix.include)assert.match(target.args,/--features native-ready-backup-file/);
});
test('wallet WOW preparation is explicit for candidate builds and absent from ordinary make defaults',()=>{
 const command=enabled=>execFileSync('make',['--dry-run','wasm',...(enabled===undefined?[]:['WASM_WOW_SPEND_PREPARATION='+enabled])],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']});assert.doesNotMatch(command(),/--features wallet-wow-spend-preparation/);assert.match(command('1'),/--features wallet-wow-spend-preparation/);assert.throws(()=>command('unsupported'));
});
test('actual consumer copies immutable receipts then re-admits the new envelope against checked source',async()=>{
 const ts=(await import('typescript')).default,source=await readFile(join(root,'scripts/native-release-product.mjs'),'utf8'),tree=ts.createSourceFile('portable.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const names=['safePath','newDirectory','write','consumeNativeReleaseProduct'];const bodies=names.map(name=>{const node=tree.statements.find(row=>ts.isFunctionDeclaration(row)&&row.name?.text===name);assert.ok(node);return node.getText(tree).replace(/^export\s+/,'');}).join('\n');
 for(const selector of [recoverySelector,reverseSelector])for(const mode of ['healthy','reader-refusal','source-refusal']){const f=await fixture(selector),out=f.directory+'-local';try{
  await writeFile(join(f.directory,'manifest.json'),JSON.stringify(f.manifest),{mode:0o600});const manifestSha=hash(Buffer.from(JSON.stringify(f.manifest)));let sourceChecks=0,readers=0,checks=0;
  const bindings={dirname,join,lstat,open:(await import('node:fs/promises')).open,mkdir,process,need:(ok,cause)=>assert.ok(ok,cause),nativeBundleInventory,hash,hex:v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v),validatePortableNativeBundle,localNativeProductEnvelope,checkedSource:async value=>{sourceChecks++;assert.equal(value,commit);if(mode==='source-refusal')throw Error('source changed');},nativePolicy:async()=>({...policy,readNativeProductAdmission(path,expected){readers++;assert.equal(path,join(out,'local-admission.json'));if(mode==='reader-refusal')throw Error('native admission refused');const local=JSON.parse(requireRead(path));assert.equal(hash(Buffer.from(requireRead(path))),expected);assert.equal(local.selector,selector);assert.equal(local.sourceManifest.path,join(out,'original/source-manifest.json'));assert.equal(local.qualification.sha256,f.original.qualification.sha256);return{check(){checks++;}};}})};
  function requireRead(path){return readFileSync(path,'utf8');}
  const api=new Function(...Object.keys(bindings),bodies+'\nreturn {consumeNativeReleaseProduct};')(...Object.values(bindings));const task=api.consumeNativeReleaseProduct({commit,bundle:f.directory,digest:manifestSha,out});
  if(mode==='healthy'){const result=await task;assert.equal(result.financialActivation,false);assert.equal(result.originalAdmissionSha256,f.manifest.originalAdmissionSha256);assert.equal(readers,1);assert.equal(checks,1);assert.equal(sourceChecks,2);}else{await assert.rejects(task);if(mode==='source-refusal')assert.equal(readers,0);}
  assert.equal(hash(await readFile(join(f.directory,'original/admission.json'))),f.manifest.originalAdmissionSha256);
 }finally{await f.close();await rm(out,{recursive:true,force:true});}}
});

test('native admission diagnostics retain the actual refusal without trusting copied messages',()=>{
 let caught;try{policy.readNativeProductAdmission('/unavailable/public-admission.json','wrong');}catch(error){caught=error;}const cause=policy.nativeProductAdmissionRefusalCause(caught);assert.ok(cause);assert.equal(policy.nativeProductAdmissionRefusalCause(new Error(cause)),undefined);let invoked=false;assert.equal(policy.nativeProductAdmissionRefusalCause(Object.create(null,{message:{get(){invoked=true;throw Error('private');}}})),undefined);assert.equal(invoked,false);
});
