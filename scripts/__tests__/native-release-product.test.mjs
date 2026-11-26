import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,realpath,lstat,mkdir,writeFile,readFile,rm,symlink,link,chmod,cp,readdir,open} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {readFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {execFileSync,spawnSync} from 'node:child_process';
import yaml from 'js-yaml';
import {publicNativeEnvironment} from '../check-public-native-product.mjs';
import {inspectBuildIdentity} from '../release-admission.mjs';
import {nativeBundleInventory,validatePortableNativeBundle,assertBrowserReleaseTuple,localNativeProductEnvelope,parseNativeReleaseArguments,canonicalNativeReleasePath,nativeReleaseRefusalCause} from '../native-release-product.mjs';
const root=resolve(fileURLToPath(new URL('../../',import.meta.url))),hash=bytes=>createHash('sha256').update(bytes).digest('hex'),commit='a'.repeat(40);
const policy=await import(new URL('../../packages/extension/native-swap-product-plugin.ts',import.meta.url).href);
const recoverySelector='browser-funded-leader,browser-owned-follower-recovery';
const reverseSelector=recoverySelector+',browser-owned-reverse';
async function fixture(selector=recoverySelector,sourceCommit=commit){
 const directory=await realpath(await mkdtemp(join(tmpdir(),'native-release-public-')));await chmod(directory,0o700);for(const name of ['original','product','wallet'])await mkdir(join(directory,name),{mode:0o700});
 const source=Buffer.from('[]\n'),names=['swap_core.js','swap_core_bg.wasm','swap_core.d.ts','swap_core_bg.wasm.d.ts'];
 const product=names.map(name=>({name,bytes:Buffer.from('public inert '+name)}));
 const walletNames=['smirk_wasm.js','smirk_wasm_bg.wasm','smirk_wasm.d.ts','smirk_wasm_bg.wasm.d.ts'];
 const wallet=walletNames.map(name=>({name,bytes:Buffer.from('public inert '+name)}));
 const qualification=Buffer.from(JSON.stringify({walletFeature:'wallet-wow-spend-preparation',schema:1,status:'passed-build-and-export-closure',sourceCommit:sourceCommit,nativeInputsMatchGitCommit:true,sourceBeforeAfterIdentical:true,releaseSourceClean:true,financialActivation:false,artifacts:[{mode:'product',files:product.map(row=>({path:'/linux/producer/product/'+row.name,bytes:row.bytes.length,sha256:hash(row.bytes)}))},{mode:'wallet',files:wallet.map(row=>({path:'/linux/producer/wallet/'+row.name,bytes:row.bytes.length,sha256:hash(row.bytes)}))}]}));
 const original={schema:1,selector,bindingsVersion:'0.2.121',buildSourceCommit:sourceCommit,directory:'/linux/producer/product',moduleSha256:hash(product[0].bytes),wasmSha256:hash(product[1].bytes),sourceManifest:{path:'/linux/producer/source-before.json',sha256:hash(source)},qualification:{path:'/linux/producer/build-qualification.json',sha256:hash(qualification)}};
 const raw=Buffer.from(JSON.stringify(original));await writeFile(join(directory,'original/admission.json'),raw,{mode:0o600});await writeFile(join(directory,'original/source-manifest.json'),source,{mode:0o600});await writeFile(join(directory,'original/qualification.json'),qualification,{mode:0o600});for(const row of product)await writeFile(join(directory,'product',row.name),row.bytes,{mode:0o600});for(const row of wallet)await writeFile(join(directory,'wallet',row.name),row.bytes,{mode:0o600});
 const inventory=await nativeBundleInventory(directory),manifest={schema:1,kind:'native-release-product-bundle',buildCommit40:sourceCommit,selector:original.selector,originalAdmissionSha256:hash(raw),files:inventory.rows};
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
 for(const name of ['original/admission.json','original/source-manifest.json','original/qualification.json','product/swap_core_bg.wasm','product/swap_core.d.ts','wallet/smirk_wasm_bg.wasm','wallet/smirk_wasm.d.ts']){const bytes=new Map(f.inventory.bytes);bytes.set(name,Buffer.from('public changed bytes'));assert.throws(()=>validatePortableNativeBundle(f.manifest,{...f.inventory,bytes},commit));}
 }finally{await f.close();}
});
test('a development producer can report a dirty checkout but release transport refuses it',async()=>{
 const f=await fixture();try{
  const proofPath=join(f.directory,'original/qualification.json'),proof=JSON.parse(await readFile(proofPath,'utf8'));proof.releaseSourceClean=false;const proofBytes=Buffer.from(JSON.stringify(proof));await writeFile(proofPath,proofBytes);
  const admissionPath=join(f.directory,'original/admission.json'),admission=JSON.parse(await readFile(admissionPath,'utf8'));admission.qualification.sha256=hash(proofBytes);const admissionBytes=Buffer.from(JSON.stringify(admission));await writeFile(admissionPath,admissionBytes);
  const inventory=await nativeBundleInventory(f.directory),manifest={...f.manifest,originalAdmissionSha256:hash(admissionBytes),files:inventory.rows};assert.throws(()=>validatePortableNativeBundle(manifest,inventory,commit));
 }finally{await f.close();}
});
test('historical product inventory is explicit and cannot satisfy current pair admission',async()=>{
 const f=await fixture();try{
  for(const name of ['smirk_wasm.js','smirk_wasm_bg.wasm','smirk_wasm.d.ts','smirk_wasm_bg.wasm.d.ts'])await rm(join(f.directory,'wallet',name));await rm(join(f.directory,'wallet'),{recursive:true});
  const proofPath=join(f.directory,'original/qualification.json'),proof=JSON.parse(await readFile(proofPath,'utf8'));delete proof.releaseSourceClean;delete proof.walletFeature;proof.artifacts=proof.artifacts.filter(row=>row.mode==='product');const proofBytes=Buffer.from(JSON.stringify(proof));await writeFile(proofPath,proofBytes);
  const originalPath=join(f.directory,'original/admission.json'),original=JSON.parse(await readFile(originalPath,'utf8'));original.qualification.sha256=hash(proofBytes);const raw=Buffer.from(JSON.stringify(original));await writeFile(originalPath,raw);
  await assert.rejects(nativeBundleInventory(f.directory));const inventory=await nativeBundleInventory(f.directory,false,'historical-product');const manifest={...f.manifest,originalAdmissionSha256:hash(raw),files:inventory.rows};
  assert.doesNotThrow(()=>validatePortableNativeBundle(manifest,inventory,commit,'historical-product'));assert.throws(()=>validatePortableNativeBundle(manifest,inventory,commit));assert.throws(()=>validatePortableNativeBundle(manifest,inventory,commit,'unknown'));
 }finally{await f.close();}
});
test('new qualified tuple may support no retained cohort without rewriting one',()=>{
 const tuple={nativeInputsDigest32:'1'.repeat(64),productWasmDigest32:'2'.repeat(64),productGlueDigest32:'3'.repeat(64),walletWasmDigest32:'4'.repeat(64)};
 const modules=[{reviewedOrdinaryLeaderAdmission:null,reviewedHistoricalLeaderSupport:{surface:'persistent-browser-mv3',source:{...tuple}}}];
 const before=JSON.stringify(modules);assert.deepEqual(assertBrowserReleaseTuple(tuple,modules),['reviewedHistoricalLeaderSupport']);
 for(const key of Object.keys(tuple))assert.deepEqual(assertBrowserReleaseTuple({...tuple,[key]:'5'.repeat(64)},modules),[]);
 assert.deepEqual(assertBrowserReleaseTuple(tuple,[{reviewedClosed:null}]),[]);assert.equal(JSON.stringify(modules),before);
 assert.throws(()=>assertBrowserReleaseTuple(tuple,[{reviewedOrdinaryLeaderAdmission:{surface:'browser',source:tuple}}]));
 assert.throws(()=>assertBrowserReleaseTuple({},modules));
});
test('actual retained source rows support only the old exact tuple; a new closed candidate makes no support claim',async()=>{
 const modules=await Promise.all(['leader','follower','reverse'].map(name=>import(new URL('../../packages/core/src/internal/native-ordinary-'+name+'-admission.ts',import.meta.url).href)));
 const first=modules.flatMap(module=>Object.entries(module)).find(([name,row])=>name.startsWith('reviewedHistorical')&&row&&['browser','persistent-browser-mv3'].includes(row.surface));
 assert.ok(first);const before=modules.map(module=>JSON.stringify(module));const tuple=first[1].source;
 assert.ok(assertBrowserReleaseTuple(tuple,modules).includes(first[0]));
 const changed=(tuple.productWasmDigest32[0]==='a'?'b':'a')+tuple.productWasmDigest32.slice(1);
 assert.deepEqual(assertBrowserReleaseTuple({...tuple,productWasmDigest32:changed},modules),[]);assert.deepEqual(modules.map(module=>JSON.stringify(module)),before);
});
test('Windows public artifact paths use drive-local canonical names without POSIX ACL claims',()=>{
 const stat={uid:99999,mode:0o666,isSymbolicLink:()=>false};assert.equal(policy.nativeProductPathStatAllowed(stat,'win32'),true);assert.equal(policy.nativeProductPathStatAllowed(stat,'linux'),false);assert.equal(policy.nativeProductPathStatAllowed({...stat,isSymbolicLink:()=>true},'win32'),false);
 assert.equal(policy.nativeProductCanonicalPath('C:\\runner\\native\\admission.json','win32'),true);assert.equal(canonicalNativeReleasePath('C:/runner/native/admission.json','win32'),'C:\\runner\\native\\admission.json');assert.equal(canonicalNativeReleasePath('\\\\server\\share\\native','win32'),null);
 for(const name of ['C:relative.json','\\\\server\\share\\admission.json','C:\\runner\\..\\admission.json','C:\\runner\\line\nbreak'])assert.equal(policy.nativeProductCanonicalPath(name,'win32'),false);
 assert.equal(policy.nativeProductPathStatAllowed({uid:0,mode:0o1777,isSymbolicLink:()=>false},'linux',true),true);assert.equal(policy.nativeProductPathStatAllowed({uid:0,mode:0o777,isSymbolicLink:()=>false},'linux'),false);
 const own=process.getuid(),dir=(uid,mode,link=false)=>({uid,mode,isSymbolicLink:()=>link});
 assert.equal(policy.nativeProductPathStatAllowed(dir(own,0o40775),'linux'),true,'group-writable ancestor owned by the runner user');assert.equal(policy.nativeProductPathStatAllowed(dir(0,0o40775),'linux'),true);
 assert.equal(policy.nativeProductPathStatAllowed(dir(own,0o40777),'linux'),false,'world-writable without sticky');assert.equal(policy.nativeProductPathStatAllowed(dir(own,0o40775,true),'linux'),false,'symlink');assert.equal(policy.nativeProductPathStatAllowed(dir(own+1000,0o40775),'linux'),false,'foreign owner');
});
test('fixed arguments and diagnostics refuse overrides and never evaluate error accessors',()=>{
 const valid=['pack','--admission','/public/admission.json','--expect-admission','a'.repeat(64),'--out','/public/new','--build-commit',commit];assert.equal(parseNativeReleaseArguments(valid).mode,'pack');for(const args of [[],valid.slice(0,-2),[...valid,'--enable-funding','yes'],valid.map((v,i)=>i===4?'wrong':v)])assert.throws(()=>parseNativeReleaseArguments(args));let read=false;const value=Object.create(null,{code:{get(){read=true;throw Error('private canary');}}});assert.equal(nativeReleaseRefusalCause(value),'unrecognized validation failure');assert.equal(read,false);assert.equal(nativeReleaseRefusalCause(new Proxy({},{getOwnPropertyDescriptor(){throw Error('private proxy canary');}})),'unrecognized validation failure');
});
test('candidate jobs bind the one Linux artifact to exact source and explicit build features',async()=>{
 const flow=yaml.load(await readFile(join(root,'.gitea/workflows/desktop-build.yml'),'utf8')),producer=flow.jobs.native_product;const install=producer.steps.find(step=>step.name==='Install native WASM build tools'),build=producer.steps.find(step=>step.name==='Build and qualify the fixed settlement product');const pins=[...install.run.matchAll(/\b(clang-\d+|llvm-\d+)=([^\s']+)/g)].map(([,name,version])=>({name,version})),clang=pins.find(row=>row.name.startsWith('clang-')),llvm=pins.find(row=>row.name.startsWith('llvm-'));assert.ok(clang&&llvm&&clang.version===llvm.version);assert.equal(build.env.CC_wasm32_unknown_unknown,'/usr/bin/'+clang.name);assert.ok(build.run.includes('AR_wasm32_unknown_unknown=/usr/bin/llvm-ar-'+llvm.name.slice('llvm-'.length)));for(const pin of [clang,llvm])assert.ok(build.run.includes("dpkg-query -W -f='${Version}' "+pin.name+")\" = '"+pin.version+"'"));assert.equal(producer['runs-on'],'ubuntu-latest');assert.equal(producer.needs,'admission');assert.equal(producer.outputs.manifest_sha256,'${{ steps.bundle.outputs.manifest_sha256 }}');assert.ok(producer['timeout-minutes']>0);assert.equal(JSON.stringify(producer).includes('secrets.'),false);const toolchain=producer.steps.find(step=>step.uses?.startsWith('dtolnay/rust-toolchain@'));const rustSource=await readFile(join(root,'rust-toolchain.toml'),'utf8');const channel=rustSource.match(/^channel\s*=\s*"([^"]+)"/m)?.[1];assert.ok(channel);assert.equal(toolchain.with.toolchain,channel);
 for(const job of [flow.jobs.build,flow.jobs.extension]){assert.ok(job.needs.includes('admission')&&job.needs.includes('native_product'));assert.equal(job.env.WASM_WOW_SPEND_PREPARATION,'1');const admitted=job.steps.findIndex(step=>step.id==='native_product'),binding=job.steps.findIndex(step=>step.name==='Bind the admitted native product to frontend builds');assert.ok(admitted>=0&&binding>admitted);assert.equal(job.steps[admitted].env.NATIVE_MANIFEST_SHA256,'${{ needs.native_product.outputs.manifest_sha256 }}');assert.match(job.steps[admitted].run,/native-release-product\.mjs consume/);const downloaded=job.steps.find(step=>step.uses?.includes('gitea-download-artifact'));assert.match(downloaded.uses,/@[a-f0-9]{40}$/);assert.equal(downloaded.with.name,'smirk-native-product-${{ needs.admission.outputs.build_commit }}');}
 for(const target of flow.jobs.build.strategy.matrix.include)assert.match(target.args,/--features native-ready-backup-file/);
});
test('native pair qualification is exact-topic, bounded and cannot sign or grant authority',async()=>{
 const flow=yaml.load(await readFile(join(root,'.gitea/workflows/native-pair-qualification.yml'),'utf8'));
 assert.deepEqual(Object.keys(flow.on),['push']);assert.ok(flow.on.push.branches.includes('fix/sealed-release-wallet-20261111'));assert.ok(flow.on.push.paths.includes('.gitea/workflows/native-pair-qualification.yml'));
 const job=flow.jobs.qualify;assert.ok(job);assert.ok(job['timeout-minutes']>0&&job['timeout-minutes']<=60);assert.equal(job['runs-on'],'ubuntu-latest');
 const admission=job.steps.find(s=>s.name==='Admit exact qualification request');assert.match(admission.run,/refs\/heads\/fix\/sealed-release-wallet-20261111/);assert.match(admission.run,/EVENT_SHA.*EXPECTED_SHA/);
 const checkout=job.steps.find(s=>s.uses?.startsWith('actions/checkout@'));assert.equal(checkout.with['persist-credentials'],false);assert.equal(checkout.with.ref,'${{ github.sha }}');
 const producer=job.steps.find(s=>s.name==='Build the qualified pair');assert.match(producer.run,/build-native-swap-product\.ts/);assert.match(producer.run,/--profile reverse-settlement/);assert.doesNotMatch(JSON.stringify(flow),/secrets\.|sign-release|native-release-product\.mjs pack|--fund/);
 const upload=job.steps.find(s=>s.name==='Upload public qualification evidence');assert.match(upload.uses,/@[a-f0-9]{40}$/);for(const name of ['admission.json','source-before.json','build-qualification.json','product/','fixture/','wallet/'])assert.ok(upload.with.path.includes(name));assert.ok(upload.with['retention-days']>0&&upload.with['retention-days']<=7);
 const failure=job.steps.find(s=>s.name==='Upload public producer failure evidence'),cleanup=job.steps.find(s=>s.name==='Retire temporary build directory');assert.equal(failure.if,'failure()');assert.match(failure.with.path,/result\/\*\.log/);assert.ok(job.steps.indexOf(failure)<job.steps.indexOf(cleanup));assert.equal(cleanup.if,'always()');assert.match(cleanup.run,/PAIR_ROOT_OWNED/);assert.match(job.env.PAIR_ROOT,/github\.run_id/);
});
test('qualification push admission accepts only the exact reviewed event identity',async()=>{
 const flow=yaml.load(await readFile(join(root,'.gitea/workflows/native-pair-qualification.yml'),'utf8'));
 const script=flow.jobs.qualify.steps.find(step=>step.name==='Admit exact qualification request').run;
 const valid={EVENT_NAME:'push',REPOSITORY:'such-gitea/smirk-monorepo',REF:'refs/heads/fix/sealed-release-wallet-20261111',EXPECTED_SHA:commit,EVENT_SHA:commit,RUN_ID:'123'};
 const run=env=>spawnSync('bash',['-euc',script],{env:{PATH:process.env.PATH,...env},encoding:'utf8'});
 assert.equal(run(valid).status,0);
 for(const change of [{EVENT_NAME:'workflow_dispatch'},{REPOSITORY:'other/repo'},{REF:'refs/heads/main'},{EXPECTED_SHA:'bad'},{EVENT_SHA:'b'.repeat(40)},{RUN_ID:'../bad'}]){
  const result=run({...valid,...change});assert.notEqual(result.status,0);assert.match(result.stderr,/Qualification requires/);
 }
});
test('qualification source guard refuses an unsuccessful Git status with empty output',async()=>{
 const flow=yaml.load(await readFile(join(root,'.gitea/workflows/native-pair-qualification.yml'),'utf8')),job=flow.jobs.qualify;
 const first=job.steps.find(step=>step.name==='Check source identity').run,build=job.steps.find(step=>step.name==='Build the qualified pair').run;
 const final=build.slice(build.lastIndexOf('test "$(git rev-parse HEAD)"'));
 const dir=await mkdtemp(join(tmpdir(),'native-pair-git-'));try{
  const git=join(dir,'git');await writeFile(git,'#!/bin/sh\nif [ "$1" = rev-parse ]; then printf "%s\\n" "$EXPECTED_SHA"; exit 0; fi\nif [ "$1" = status ]; then exit 1; fi\nexit 2\n',{mode:0o700});
  for(const script of [first,final]){const result=spawnSync('/bin/bash',['-euc',script],{env:{PATH:dir,EXPECTED_SHA:commit},encoding:'utf8'});assert.notEqual(result.status,0);assert.match(result.stderr,/checkout status read failed/);}
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('wallet WOW preparation is explicit for candidate builds and absent from ordinary make defaults',()=>{
 const env={...process.env};for(const name of ['WASM_WOW_SPEND_PREPARATION','SMIRK_SEALED_WALLET_BUNDLE'])delete env[name];
 const command=enabled=>execFileSync('make',['--dry-run','wasm',...(enabled===undefined?[]:['WASM_WOW_SPEND_PREPARATION='+enabled])],{cwd:root,env,encoding:'utf8',stdio:['ignore','pipe','pipe']});assert.doesNotMatch(command(),/--features wallet-wow-spend-preparation/);assert.match(command('1'),/--features wallet-wow-spend-preparation/);assert.throws(()=>command('unsupported'));
});
test('sealed wallet mode verifies its package instead of rebuilding it',()=>{
 const command=execFileSync('make',['--dry-run','wasm','SMIRK_SEALED_WALLET_BUNDLE=/public/bundle','SMIRK_SEALED_WALLET_MANIFEST_SHA256='+ 'a'.repeat(64),'SMIRK_SEALED_WALLET_BUILD_COMMIT='+commit],{cwd:root,encoding:'utf8'});
 assert.match(command,/native-release-product\.mjs install-wallet/);assert.doesNotMatch(command,/cargo build|wasm-bindgen/);
});
test('wallet membership rejects missing or linked generated types',async()=>{
 for(const mode of ['missing','symlink','hardlink']){const f=await fixture();try{const target=join(f.directory,'wallet/smirk_wasm.d.ts');await rm(target);if(mode==='symlink')await symlink('smirk_wasm_bg.wasm.d.ts',target);if(mode==='hardlink')await link(join(f.directory,'wallet/smirk_wasm_bg.wasm.d.ts'),target);await assert.rejects(nativeBundleInventory(f.directory));}finally{await f.close();}}
});
test('actual sealed wallet installer verifies before writing and refuses altered output',async()=>{
 const ts=(await import('typescript')).default,source=await readFile(join(root,'scripts/native-release-product.mjs'),'utf8'),tree=ts.createSourceFile('portable.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const names=['safePath','read','newDirectory','write','installSealedReleaseWallet'];const bodies=names.map(name=>{const node=tree.statements.find(row=>ts.isFunctionDeclaration(row)&&row.name?.text===name);assert.ok(node);return node.getText(tree).replace(/^export\s+/,'');}).join('\n');
 const f=await fixture(reverseSelector),treeRoot=f.directory+'-tree',out=join(treeRoot,'crates/smirk-wasm/pkg');try{
  await mkdir(join(treeRoot,'crates/smirk-wasm'),{recursive:true,mode:0o700});await writeFile(join(f.directory,'manifest.json'),JSON.stringify(f.manifest),{mode:0o600});
  const digest=hash(Buffer.from(JSON.stringify(f.manifest))),events=[];
  const bindings={ROOT:treeRoot,dirname,join,lstat,readdir:(await import('node:fs/promises')).readdir,open:(await import('node:fs/promises')).open,mkdir,process,need:(ok,cause)=>assert.ok(ok,cause),nativeBundleInventory,hash,hex:v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),validatePortableNativeBundle,checkedSource:async()=>{events.push(existsSync(join(out,'smirk_wasm.js'))?'source-after':'source-before')},assertCurrentBrowserReleaseTuple:async()=>{events.push(existsSync(join(out,'smirk_wasm.js'))?'tuple-after':'tuple-before')},nativePolicy:async()=>policy,walletNames:['smirk_wasm.js','smirk_wasm_bg.wasm','smirk_wasm.d.ts','smirk_wasm_bg.wasm.d.ts']};
  const api=new Function(...Object.keys(bindings),bodies+'\nreturn {installSealedReleaseWallet};')(...Object.values(bindings)),options={commit,bundle:f.directory,digest,out};
  await api.installSealedReleaseWallet(options);assert.ok(events.indexOf('source-before')>=0&&events.indexOf('source-before')<events.indexOf('tuple-before'));assert.ok(events.indexOf('tuple-before')<events.indexOf('source-after'));await api.installSealedReleaseWallet(options);
  await writeFile(join(out,'smirk_wasm.js'),'changed');await assert.rejects(api.installSealedReleaseWallet(options));
 }finally{await f.close();await rm(treeRoot,{recursive:true,force:true});}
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

test('each workflow binding joins consumed admission to the unchanged sealed wallet for both profiles',async()=>{
 const flow=yaml.load(await readFile(join(root,'.gitea/workflows/desktop-build.yml'),'utf8'));
 const ts=(await import('typescript')).default,source=await readFile(join(root,'scripts/native-release-product.mjs'),'utf8');
 const tree=ts.createSourceFile('portable.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const names=['safePath','read','newDirectory','write','checkedSource','consumeNativeReleaseProduct','installSealedReleaseWallet'];
 const bodies=names.map(name=>{
  const node=tree.statements.find(row=>ts.isFunctionDeclaration(row)&&row.name?.text===name);
  assert.ok(node);return node.getText(tree).replace(/^export\s+/,'');
 }).join('\n');
 const modules=await Promise.all(['leader','follower','reverse'].map(name=>import(new URL('../../packages/core/src/internal/native-ordinary-'+name+'-admission.ts',import.meta.url).href)));
 for(const [jobName,job] of [['desktop',flow.jobs.build],['extension',flow.jobs.extension]])for(const selector of [recoverySelector,reverseSelector]){
  const runnerTemp=await realpath(await mkdtemp(join(tmpdir(),'native-workflow-binding-')));
  await chmod(runnerTemp,0o700);
  const treeRoot=join(runnerTemp,'source'),download=join(runnerTemp,'native-release-download'),local=join(runnerTemp,'native-release-local');
  const out=join(treeRoot,'crates/smirk-wasm/pkg'),envPath=join(runnerTemp,'github-env');
  let f;
  try{
   await mkdir(join(treeRoot,'crates/smirk-wasm'),{recursive:true,mode:0o700});
   const git=(...args)=>execFileSync('git',['-C',treeRoot,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
   git('init','-q');git('config','user.name','Public fixture');git('config','user.email','test@example.invalid');
   await writeFile(join(treeRoot,'.gitignore'),'crates/smirk-wasm/pkg/\n');await writeFile(join(treeRoot,'source'),'base');
   git('add','.');git('commit','-qm','test: base');const base=git('rev-parse','HEAD');
   await writeFile(join(treeRoot,'source'),'reviewed');git('add','.');git('commit','-qm','test: source');
   const selected=git('rev-parse','HEAD'),sourceTree=git('rev-parse','HEAD^{tree}');
   const wrapper=git('commit-tree',sourceTree,'-p',base,'-p',selected,'-m','test: wrapper');
   git('update-ref','refs/heads/main',wrapper);git('symbolic-ref','HEAD','refs/heads/main');
   f=await fixture(selector,wrapper);const manifestBytes=Buffer.from(JSON.stringify(f.manifest)),manifestSha=hash(manifestBytes);
   await writeFile(join(f.directory,'manifest.json'),manifestBytes,{mode:0o600});await cp(f.directory,download,{recursive:true});
   // Inert WASM fixtures isolate the admission reader; source guards, transport,
   // workflow shell, public tuple validation and installer run their real code.
   const nativePolicy=async()=>({...policy,readNativeProductAdmission(path,expected){
    const bytes=readFileSync(path),admission=JSON.parse(bytes);assert.equal(hash(bytes),expected);
    assert.equal(admission.selector,selector);assert.equal(admission.buildSourceCommit,wrapper);
    assert.equal(admission.directory,join(local,'product'));
    return {check(){assert.equal(hash(readFileSync(path)),expected);}};
   }});
   const bindings={ROOT:treeRoot,dirname,join,lstat,readdir,open,mkdir,process,execFileSync,inspectBuildIdentity,
    need:(ok,cause)=>assert.ok(ok,cause),nativePolicy,nativeBundleInventory,hash,
    hex:(value,length=64)=>typeof value==='string'&&new RegExp('^[a-f0-9]{'+length+'}$').test(value),
    validatePortableNativeBundle,localNativeProductEnvelope,
    assertCurrentBrowserReleaseTuple:async tuple=>assertBrowserReleaseTuple(tuple,modules),
    walletNames:['smirk_wasm.js','smirk_wasm_bg.wasm','smirk_wasm.d.ts','smirk_wasm_bg.wasm.d.ts']};
   const api=new Function(...Object.keys(bindings),bodies+'\nreturn {consumeNativeReleaseProduct,installSealedReleaseWallet};')(...Object.values(bindings));
   const consumed=await api.consumeNativeReleaseProduct({commit:wrapper,bundle:download,digest:manifestSha,out:local});
   assert.equal(consumed.financialActivation,false);
   const step=job.steps.find(row=>row.name==='Bind the admitted native product to frontend builds');assert.ok(step);
   const outputs={'steps.native_product.outputs.admission':consumed.admission,
    'steps.native_product.outputs.admission_sha256':consumed.admissionSha256,
    'needs.native_product.outputs.manifest_sha256':consumed.manifestSha256,'needs.admission.outputs.build_commit':wrapper};
   const render=value=>String(value).replace(/\$\{\{\s*(.*?)\s*\}\}/g,(_,key)=>{assert.ok(Object.hasOwn(outputs,key),'Unexpected workflow output '+key);return outputs[key];});
   await writeFile(envPath,'',{mode:0o600});
   const result=spawnSync('bash',['-euc',render(step.run)],{env:{PATH:process.env.PATH,RUNNER_TEMP:runnerTemp,GITHUB_ENV:envPath,
    ...Object.fromEntries(Object.entries(step.env??{}).map(([key,value])=>[key,render(value)]))},encoding:'utf8'});
   assert.equal(result.status,0,jobName+' binding shell failed: '+result.stderr);
   const exported=Object.fromEntries((await readFile(envPath,'utf8')).trim().split('\n').map(line=>{const at=line.indexOf('=');assert.ok(at>0);return [line.slice(0,at),line.slice(at+1)];}));
   const env={...flow.env,...job.env,...exported};
   assert.equal(env.SMIRK_NATIVE_SWAP_ADMISSION,consumed.admission);
   assert.equal(env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256,consumed.admissionSha256);
   const admitted=publicNativeEnvironment(treeRoot,env);assert.equal(admitted.buildCommit,wrapper);
   assert.equal(admitted.nativeTuple.selector,selector);assert.equal(admitted.nativeTuple.walletWasmSha256,hash(await readFile(join(download,'wallet/smirk_wasm_bg.wasm'))));
   const options={commit:env.SMIRK_SEALED_WALLET_BUILD_COMMIT,bundle:env.SMIRK_SEALED_WALLET_BUNDLE,digest:env.SMIRK_SEALED_WALLET_MANIFEST_SHA256,out};
   const installed=await api.installSealedReleaseWallet(options);assert.equal(installed.financialActivation,false);
   await api.installSealedReleaseWallet(options);
   for(const name of bindings.walletNames)assert.deepEqual(await readFile(join(out,name)),await readFile(join(download,'wallet',name)));
   // The consumer's extra local envelope must still fail the strict transport
   // inventory. Pointing either real workflow binding at it recreates the bug.
   const installedBytes=()=>Promise.all(bindings.walletNames.map(name=>readFile(join(out,name))));
   const acceptedBytes=await installedBytes();
   await assert.rejects(api.installSealedReleaseWallet({...options,bundle:local}));
   assert.deepEqual(await installedBytes(),acceptedBytes);
   const sourceCanary=join(treeRoot,'untracked-source');await writeFile(sourceCanary,'public changed source');
   await assert.rejects(api.installSealedReleaseWallet(options));
   assert.deepEqual(await installedBytes(),acceptedBytes);await rm(sourceCanary);
   const wallet=join(download,'wallet/smirk_wasm_bg.wasm'),before=await readFile(wallet),installedBefore=await readFile(join(out,'smirk_wasm_bg.wasm'));
   await writeFile(wallet,'public changed download');await assert.rejects(api.installSealedReleaseWallet(options));
   assert.deepEqual(await readFile(join(out,'smirk_wasm_bg.wasm')),installedBefore);await writeFile(wallet,before);
   await writeFile(join(out,'smirk_wasm.js'),'public changed installed wallet');
   const changedBytes=await installedBytes();await assert.rejects(api.installSealedReleaseWallet(options));
   assert.deepEqual(await installedBytes(),changedBytes);
   assert.equal(hash(await readFile(join(download,'original/admission.json'))),f.manifest.originalAdmissionSha256);
  }finally{if(f)await f.close();await rm(runnerTemp,{recursive:true,force:true});}
 }
});

test('native admission diagnostics retain the actual refusal without trusting copied messages',()=>{
 let caught;try{policy.readNativeProductAdmission('/unavailable/public-admission.json','wrong');}catch(error){caught=error;}const cause=policy.nativeProductAdmissionRefusalCause(caught);assert.ok(cause);assert.equal(policy.nativeProductAdmissionRefusalCause(new Error(cause)),undefined);let invoked=false;assert.equal(policy.nativeProductAdmissionRefusalCause(Object.create(null,{message:{get(){invoked=true;throw Error('private');}}})),undefined);assert.equal(invoked,false);
});

test('public prebuild admission uses the selected sealed wallet before generated package installation',async()=>{
 const directory=await realpath(await mkdtemp(join(tmpdir(),'public-pack-source-')));
 const git=(...args)=>execFileSync('git',['-C',directory,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 let f;
 try{
  git('init','-q');git('config','user.name','Public fixture');git('config','user.email','test@example.invalid');
  await writeFile(join(directory,'source'),'base');git('add','.');git('commit','-qm','test: base');const base=git('rev-parse','HEAD');
  await writeFile(join(directory,'source'),'reviewed');git('add','.');git('commit','-qm','test: source');const selected=git('rev-parse','HEAD'),tree=git('rev-parse','HEAD^{tree}');
  const wrapper=git('commit-tree',tree,'-p',base,'-p',selected,'-m','test: wrapper');git('update-ref','refs/heads/main',wrapper);git('symbolic-ref','HEAD','refs/heads/main');
  f=await fixture(reverseSelector,wrapper);await writeFile(join(f.directory,'manifest.json'),JSON.stringify(f.manifest));
  const env={SMIRK_PUBLIC_RELEASE:'1',SMIRK_NATIVE_SWAP_ADMISSION:join(f.directory,'original/admission.json'),SMIRK_NATIVE_SWAP_ADMISSION_SHA256:hash(f.raw),SMIRK_SEALED_WALLET_BUNDLE:f.directory};
  assert.equal(existsSync(join(directory,'crates/smirk-wasm/pkg')),false);
  const expected=publicNativeEnvironment(directory,env);assert.equal(expected.buildCommit,wrapper);assert.equal(expected.nativeTuple.walletWasmSha256,hash(await readFile(join(f.directory,'wallet/smirk_wasm_bg.wasm'))));
  const changed={...f.original,moduleSha256:'f'.repeat(64)},raw=Buffer.from(JSON.stringify(changed)),path=join(directory,'foreign-admission.json');await writeFile(path,raw);
  assert.throws(()=>publicNativeEnvironment(directory,{...env,SMIRK_NATIVE_SWAP_ADMISSION:path,SMIRK_NATIVE_SWAP_ADMISSION_SHA256:hash(raw)}),/differs from selected sealed transport/);
 }finally{if(f)await f.close();await rm(directory,{recursive:true,force:true});}
});

// The ordinary privacy ledger exercises the same wallet ABI shipped by desktop and extension builds.
test('every browser CI wallet rebuild preserves the shipped ordinary privacy preparation ABI',async()=>{
 const flow=yaml.load(await readFile(join(root,'.gitea/workflows/ci.yml'),'utf8'));
 let walletBuildFound=false;
 for(const job of Object.values(flow.jobs))for(const step of job.steps??[])for(const line of String(step.run??'').split('\n')){
  const args=line.trim().split(/\s+/);if(args[0]!=='make')continue;
  const env={...process.env};
  for(const name of ['WASM_WOW_SPEND_PREPARATION','SMIRK_SEALED_WALLET_BUNDLE'])delete env[name];
  Object.assign(env,flow.env??{},job.env??{},step.env??{});
  const commands=execFileSync('make',['--dry-run',...args.slice(1)],{cwd:root,env,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  for(const command of commands.split('\n'))if(/\bcargo build\b.*(?:^|\s)-p smirk-wasm\b/.test(command)){
   walletBuildFound=true;
   assert.match(command,/(?:^|\s)--features wallet-wow-spend-preparation\b/,'A later CI make target must not replace the prepared wallet with the ordinary default ABI');
  }
 }
 assert.ok(walletBuildFound,'CI must build the wallet consumed by ordinary privacy ledger tests');
});
