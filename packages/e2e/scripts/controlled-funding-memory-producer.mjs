/** Public compiler/validator for the existing one-use RAM-keystore Outbox root. */
import { createHash } from 'node:crypto';
import { mkdir,readFile,writeFile,lstat,realpath } from 'node:fs/promises';
import { dirname,join,relative,resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { builtinModules } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFundingPublicInput } from './controlled-browser-funding-addon.mjs';
import { fundingRuntimeSnapshot } from './controlled-browser-funding-runtime.mjs';
import { requireControlledFundingPublicProducer } from '../../../scripts/lib/controlled-funding-public-producer.mjs';
const ROOT=resolve(fileURLToPath(new URL('../../../',import.meta.url))),JS='3d3fecd9d2fa66f1ef096fb94ea2a597d149f41af6f65175795e486d1533261c',WASM='6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0';
const need=(value,cause)=>{if(!value)throw Error(cause);},hash=raw=>createHash('sha256').update(raw).digest('hex');
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const SELF='packages/e2e/scripts/controlled-funding-memory-producer.mjs',ENTRY='packages/e2e/fixtures/controlled-funding-memory-producer.ts',verified=new WeakMap();
const git=(root,args)=>execFileSync('/usr/bin/git',['-C',root,...args],{env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_GRAFT_FILE:'/dev/null',GIT_TERMINAL_PROMPT:'0'},timeout:10000,maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe']});
function source(root){need(!git(root,['status','--porcelain','--untracked-files=all']).toString().trim()&&git(root,['remote','get-url','such-gitea']).toString().trim()==='ssh://such-git@git.such.software:2222/such-gitea/smirk-monorepo.git','funding_memory_canonical_clean_source');need(git(root,['ls-files','-v','-z']).toString().split('\0').filter(Boolean).every(row=>row.startsWith('H ')),'funding_memory_hidden_index_flags');return git(root,['rev-parse','HEAD']).toString().trim();}
export async function buildControlledFundingMemoryProducer(walletDirectory,out){
 need(!process.env.BW_SESSION&&!process.env.SUCH_FLEET_OPERATOR_CONTEXT,'funding_memory_build_outside_credentials');
 need(resolve(out)===out&&out.startsWith(join(homedir(),'Build')+'/')&&resolve(walletDirectory)===walletDirectory,'funding_memory_paths');
 const parent=await lstat(dirname(out));need(parent.isDirectory()&&!parent.isSymbolicLink()&&parent.uid===process.getuid()&&(parent.mode&0o7777)===0o700&&await realpath(dirname(out))===dirname(out),'funding_memory_private_parent');
 try{await lstat(out);throw Error('funding_memory_output_exists');}catch(error){if(error.code!=='ENOENT')throw error;}
 const sourceCommit=source(ROOT),runtime=await fundingRuntimeSnapshot(ROOT),js=await readFundingPublicInput(join(walletDirectory,'smirk_wasm.js'),4*1024*1024),wasm=await readFundingPublicInput(join(walletDirectory,'smirk_wasm_bg.wasm'),16*1024*1024);need(hash(js)===JS&&hash(wasm)===WASM,'funding_memory_wallet_pair');
 const {nativeWalletBundle}=await import('./basicswap-browser-builders.mjs'),{nativeMakerPrivateBindings}=await import('./basicswap-native-maker-session.mjs');
 const built=await nativeWalletBundle(ROOT,{absWorkingDir:ROOT,entryPoints:[join(ROOT,ENTRY)],bundle:true,write:false,format:'esm',platform:'node',metafile:true,jsx:'automatic',jsxImportSource:'preact',
  banner:{js:"import {createRequire as __rootRequire} from 'node:module';const require=__rootRequire("+JSON.stringify(pathToFileURL(join(ROOT,'package.json')).href)+");"},
  define:{'process.argv':'[]','import.meta.env':'{}','import.meta.url':JSON.stringify(pathToFileURL(join(ROOT,'scripts/fund-basicswap-from-smirk.ts')).href),'process.env.NODE_ENV':'"production"'},
  alias:{'@smirk/core/internal/wallet-authority':join(ROOT,'packages/core/src/internal/wallet-authority.ts'),'@smirk/core':join(ROOT,'packages/core/src/index.ts'),'@smirk/wasm':join(ROOT,'packages/wasm/src/index.ts'),'@smirk/assets':join(ROOT,'packages/assets/src/index.ts')},
  plugins:[nativeMakerPrivateBindings(ROOT),{name:'fixed-admitted-memory-wallet',setup(builder){builder.onResolve({filter:/smirk_wasm\.js$/},args=>{need(resolve(args.importer)===join(ROOT,'packages/wasm/src/index.ts'),'funding_memory_wallet_importer');return{path:'wallet',namespace:'funding-memory-wallet'};});builder.onLoad({filter:/^wallet$/,namespace:'funding-memory-wallet'},()=>({contents:js.toString('utf8'),loader:'js'}));}}]});
 const inputs=Object.keys(built.metafile.inputs),virtual=new Set(['funding-memory-wallet:wallet','<define:import.meta.env>','<define:process.argv>','closed-private-native-module:native-product-disabled','closed-private-native-module:ready-backup-continuity-disabled']);
 const builtin=new Set(builtinModules.map(name=>name.replace(/^node:/,'')));
 need(Object.values(built.metafile.outputs).every(output=>output.imports.every(item=>builtin.has(item.path.replace(/^node:/,'')))),'funding_memory_external_import');
 need(inputs.filter(path=>/core\/src\/keystore\.ts$/.test(path)).length===1&&!inputs.some(path=>path.includes('/core/dist/')),'funding_memory_one_core');
 const sourceInputs={};for(const path of [...new Set([...inputs.filter(path=>!virtual.has(path)).map(path=>relative(ROOT,resolve(ROOT,path))),SELF])].sort()){
  need(!path.startsWith('../')&&!path.startsWith('/'),'funding_memory_external_source');if(path.startsWith('node_modules/'))continue;
  const raw=await readFundingPublicInput(join(ROOT,path),4*1024*1024);need(hash(raw)===hash(git(ROOT,['show',sourceCommit+':'+path])),'funding_memory_source_not_exact_git');sourceInputs[path]=hash(raw);
 }
 const bytes=built.outputFiles[0].contents;need(bytes.length>0&&bytes.length<=8*1024*1024,'funding_memory_bundle_bound');
 need(source(ROOT)===sourceCommit&&canonical(await fundingRuntimeSnapshot(ROOT))===canonical(runtime),'funding_memory_build_changed');
 await mkdir(out,{mode:0o700});const metafile=Buffer.from(JSON.stringify(built.metafile,null,2)+'\n');
 const manifest={schema:1,kind:'controlled-funding-memory-producer',sourceCommit,javascript:{path:'memory-producer.mjs',bytes:bytes.length,sha256:hash(bytes)},walletJavascriptSha256:JS,walletWasmSha256:WASM,sourceInputs,compilerVirtualInputs:inputs.filter(path=>virtual.has(path)),metafileSha256:hash(metafile),runtime,privateInputsRead:false,financialAuthority:false};
 await writeFile(join(out,'memory-producer.mjs'),bytes,{flag:'wx',mode:0o600});await writeFile(join(out,'metafile.json'),metafile,{flag:'wx',mode:0o600});await writeFile(join(out,'memory-producer.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
 need(hash(await readFundingPublicInput(join(out,'memory-producer.mjs'),8*1024*1024))===manifest.javascript.sha256,'funding_memory_output_readback');return{ok:true,producer:join(out,'memory-producer.mjs'),sha256:manifest.javascript.sha256,manifest:join(out,'memory-producer.json'),privateInputsRead:false,financialAuthority:false};
}
export async function validateControlledFundingMemoryProducer({root,producerPath,expectedSha256,expectedManifestSha256,walletDirectory,provenanceContext=null}){
 need(root===resolve(root)&&await realpath(root)===root&&producerPath===join(dirname(producerPath),'memory-producer.mjs')&&/^[0-9a-f]{64}$/.test(expectedSha256),'funding_memory_validation_paths');
 const head=source(root),raw=await readFundingPublicInput(join(dirname(producerPath),'memory-producer.json'),1024*1024);
 need(typeof expectedManifestSha256==='string'&&/^[0-9a-f]{64}$/.test(expectedManifestSha256)&&hash(raw)===expectedManifestSha256,'funding_memory_reviewed_manifest_required');
 const manifest=JSON.parse(raw),bytes=await readFundingPublicInput(producerPath,8*1024*1024);
 need(manifest.schema===1&&manifest.kind==='controlled-funding-memory-producer'&&manifest.privateInputsRead===false&&manifest.financialAuthority===false&&manifest.javascript?.path==='memory-producer.mjs'&&manifest.javascript.bytes===bytes.length&&manifest.javascript.sha256===expectedSha256&&hash(bytes)===expectedSha256,'funding_memory_manifest_or_bundle');
 need(/^[0-9a-f]{40}$/.test(manifest.sourceCommit)&&manifest.sourceInputs&&Object.keys(manifest.sourceInputs).length<=4096&&[SELF,ENTRY,'scripts/fund-basicswap-from-smirk.ts'].every(path=>Object.hasOwn(manifest.sourceInputs,path)),'funding_memory_source_scope');
 requireControlledFundingPublicProducer({root,consumerCommit:head,kind:'memory-producer',producerCommit:manifest.sourceCommit,manifestSha256:expectedManifestSha256,sourceInputPaths:Object.keys(manifest.sourceInputs),context:provenanceContext});
 for(const [path,digest]of Object.entries(manifest.sourceInputs)){need(typeof digest==='string'&&/^[0-9a-f]{64}$/.test(digest)&&relative(root,resolve(root,path))===path&&!path.startsWith('node_modules/'),'funding_memory_source_path');need(hash(git(root,['show',manifest.sourceCommit+':'+path]))===digest&&hash(await readFundingPublicInput(join(root,path),4*1024*1024))===digest,'funding_memory_retained_source_changed');}
 need(manifest.walletJavascriptSha256===JS&&manifest.walletWasmSha256===WASM&&hash(await readFundingPublicInput(join(walletDirectory,'smirk_wasm.js'),4*1024*1024))===JS&&hash(await readFundingPublicInput(join(walletDirectory,'smirk_wasm_bg.wasm'),16*1024*1024))===WASM,'funding_memory_validation_wallet_pair');
 need(hash(await readFundingPublicInput(join(dirname(producerPath),'metafile.json'),1024*1024))===manifest.metafileSha256&&canonical(await fundingRuntimeSnapshot(root))===canonical(manifest.runtime)&&source(root)===head,'funding_memory_validation_runtime_changed');
 const result=Object.freeze(manifest);verified.set(result,bytes);return result;
}
/** Load the actual buffered verified bytes, never reopen a mutable code path. */
export async function loadControlledFundingMemoryProducer(manifest){const bytes=verified.get(manifest);need(bytes,'funding_memory_unverified_load');verified.delete(manifest);const module=await import('data:text/javascript;base64,'+Buffer.from(bytes).toString('base64'));need(typeof module.withExistingOutboxRoot==='function','funding_memory_export_missing');return module;}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){const args=process.argv.slice(2);try{need(args.length===4&&args[0]==='--wallet-pkg'&&args[2]==='--out','funding_memory_arguments');console.log(JSON.stringify(await buildControlledFundingMemoryProducer(args[1],args[3])));}catch(error){console.error(JSON.stringify({ok:false,cause:error instanceof Error&&/^funding_[a-z0-9_]{1,100}$/.test(error.message)?error.message:'funding_memory_build_unknown',privateInputsRead:false,financialAuthority:false}));process.exitCode=1;}}
