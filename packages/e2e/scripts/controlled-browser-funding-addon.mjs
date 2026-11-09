/** Additive artifact only. It does not open a browser, profile, custody or budget. */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { fundingRuntimeSnapshot } from './controlled-browser-funding-runtime.mjs';
const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const JS = '3d3fecd9d2fa66f1ef096fb94ea2a597d149f41af6f65175795e486d1533261c';
const WASM = '6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0';
export const STOCK_FUNDING_PAGE = 'controlled-stock-funding.html';
export const STOCK_FUNDING_MODULE = 'controlled-stock-funding.js';
const digest = raw => createHash('sha256').update(raw).digest('hex');
const need = (value, cause) => { if (!value) throw Error(cause); };
const identity = info => [info.dev,info.ino,info.uid,info.gid,info.mode,info.nlink,info.size,info.mtimeNs,info.ctimeNs].map(String).join(':');
export async function readFundingPublicInput(path, maximum) {
 const before = await lstat(path, { bigint: true });
 need(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n && [0n,BigInt(process.getuid())].includes(before.uid)
  && !(before.mode & 0o022n) && before.size > 0n && before.size <= BigInt(maximum) && await realpath(path) === path, 'funding_public_input_custody');
 const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
 try {
  need(identity(before) === identity(await file.stat({bigint:true})), 'funding_public_input_changed');
  const bytes = Buffer.alloc(Number(before.size)), extra = Buffer.alloc(1); let offset = 0;
  while (offset < bytes.length) { const read = await file.read(bytes,offset,bytes.length-offset,null); need(read.bytesRead > 0,'funding_public_input_short_read'); offset += read.bytesRead; }
  const eof = await file.read(extra,0,1,null);
  need(eof.bytesRead === 0 && identity(before) === identity(await file.stat({bigint:true}))
   && identity(before) === identity(await lstat(path,{bigint:true})), 'funding_public_input_changed');
  return bytes;
 } finally { await file.close(); }
}
async function sourceHead() {
 const env = {PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_GRAFT_FILE:'/dev/null'};
 const git = args => execFileSync('/usr/bin/git',['-C',ROOT,...args],{env,stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:10000,maxBuffer:2*1024*1024}).trim();
 need(!git(['status','--porcelain','--untracked-files=all']), 'funding_addon_source_not_clean');
 return git(['rev-parse','HEAD']);
}
export const STOCK_FUNDING_WALLET_JS_SHA256=JS,STOCK_FUNDING_WALLET_WASM_SHA256=WASM;
/** Fixed public artifact projection shared only by the owner and its inert native proof. */
export function controlledFundingInlineWalletPlugin(input){const wasm=Buffer.from(input);need(wasm.length>0&&wasm.length<=16*1024*1024&&digest(wasm)===WASM,'funding_inline_wallet_admission');return {name:'fixed-inline-funding-wallet',setup(builder){builder.onResolve({filter:/controlled-browser-funding-wallet$/},args=>{need(['controlled-browser-stock-funding.ts','controlled-browser-funding-inline-proof.ts'].some(name=>resolve(args.importer)===join(ROOT,'packages/e2e/fixtures',name)),'funding_inline_wallet_importer');return{path:'bytes',namespace:'funding-inline-wallet'};});builder.onLoad({filter:/^bytes$/,namespace:'funding-inline-wallet'},()=>({contents:"import{initializeWithArtifactDigest}from'@smirk/wasm';import{sha256}from'@noble/hashes/sha256';import{bytesToHex}from'@noble/hashes/utils';export async function initializeControlledFundingWallet(){const bytes=Uint8Array.from(atob("+JSON.stringify(wasm.toString('base64'))+"),value=>value.charCodeAt(0));if(bytesToHex(sha256(bytes))!=="+JSON.stringify(WASM)+")throw Error('funding_inline_wallet_changed');await initializeWithArtifactDigest(bytes);}",loader:'js',resolveDir:ROOT}));}};}
export async function buildControlledStockFundingAddon(wallet,out){return buildAddon(wallet,out,false);}
export async function buildControlledStockFundingInlineWalletAddon(wallet,out){return buildAddon(wallet,out,false,true);}
export async function buildControlledStockFundingMetadataAddon(wallet,out){return buildAddon(wallet,out,true);}
async function buildAddon(wallet, out, metadataOnly,inlineWallet=false) {
 for (const value of [wallet,out]) need(typeof value === 'string' && isAbsolute(value) && resolve(value) === value && !/[\x00-\x1f\x7f]/.test(value), 'funding_addon_absolute_path');
 need(out.startsWith(join(homedir(),'Build')+'/'), 'funding_addon_private_build_required');
 need(!process.env.BW_SESSION && !process.env.SUCH_FLEET_OPERATOR_CONTEXT, 'funding_addon_build_outside_credentials');
 for (const [key,value] of Object.entries(process.env)) if (value && (key.startsWith('VITE_') || ['NODE_OPTIONS','DEBUG','PWDEBUG'].includes(key))) throw Error('funding_addon_environment_override');
 const parent = await lstat(dirname(out)); need(parent.isDirectory() && !parent.isSymbolicLink() && parent.uid === process.getuid() && (parent.mode & 0o7777) === 0o700 && await realpath(dirname(out)) === dirname(out), 'funding_addon_private_parent');
 try { await lstat(out); throw Error('funding_addon_output_exists'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
 const head = await sourceHead(), runtime = await fundingRuntimeSnapshot(ROOT);
 const { nativeWalletBundle } = await import('./basicswap-browser-builders.mjs');
 const { nativeMakerPrivateBindings } = await import('./basicswap-native-maker-session.mjs');
 const js = await readFundingPublicInput(join(wallet,'smirk_wasm.js'),4*1024*1024), wasm = await readFundingPublicInput(join(wallet,'smirk_wasm_bg.wasm'),16*1024*1024);
 need(digest(js) === JS && digest(wasm) === WASM, 'funding_addon_admitted_wallet_required');
 const inlinePath=join(ROOT,'packages/e2e/fixtures/controlled-browser-funding-wallet.ts');
 const built = await nativeWalletBundle(ROOT,{absWorkingDir:ROOT,entryPoints:[join(ROOT,metadataOnly?'packages/e2e/fixtures/controlled-browser-funding-metadata.ts':'packages/e2e/fixtures/controlled-browser-funding-entry.ts')],bundle:true,write:false,format:'esm',platform:'browser',metafile:true,jsx:'automatic',jsxImportSource:'preact',
  define:{'import.meta.env':'{}','process.env.NODE_ENV':'"production"'},alias:{'@smirk/core/internal/wallet-authority':join(ROOT,'packages/core/src/internal/wallet-authority.ts'), '@smirk/core':join(ROOT,'packages/core/src/index.ts'),'@smirk/wasm':join(ROOT,'packages/wasm/src/index.ts'),'@smirk/assets':join(ROOT,'packages/assets/src/index.ts')},
  plugins:[nativeMakerPrivateBindings(ROOT),...(inlineWallet?[controlledFundingInlineWalletPlugin(wasm)]:[]),{name:'admitted-funding-wallet-only',setup(builder){
   builder.onResolve({filter:/smirk_wasm\.js$/},args=>{need(resolve(args.importer) === join(ROOT,'packages/wasm/src/index.ts'),'funding_addon_wallet_importer');return {path:'wallet',namespace:'funding-addon-wallet'};});
   builder.onLoad({filter:/^wallet$/,namespace:'funding-addon-wallet'},()=>({contents:js.toString('utf8'),loader:'js'}));
  }}]});
 const inputs = Object.keys(built.metafile.inputs);
 need(!inputs.some(path=>path.includes('/core/dist/')), 'funding_addon_one_core_and_store_required');
 if(metadataOnly)need(!inputs.some(path=>path.endsWith('/controlled-browser-stock-funding.ts')||path==='packages/e2e/fixtures/controlled-browser-stock-funding.ts'),'funding_metadata_private_owner_forbidden');
 else need(inputs.filter(path=>/core\/src\/keystore\.ts$/.test(path)).length===1&&inputs.filter(path=>/popup\/singletons\.ts$/.test(path)).length===1,'funding_addon_one_core_and_store_required');
 need(Object.values(built.metafile.outputs).every(row=>row.imports.every(item=>!item.path.startsWith('@smirk/internal/'))),'funding_addon_unresolved_private_import');
 const virtual = new Set(['<define:import.meta.env>','funding-addon-wallet:wallet','funding-inline-wallet:bytes','closed-private-native-module:native-product-disabled']);
 const files = [...new Set(inputs.filter(path=>!virtual.has(path)).map(path=>resolve(ROOT,path)).concat(fileURLToPath(import.meta.url),...(inlineWallet?[inlinePath]:[])))].sort();
 need(files.every(path=>path.startsWith(ROOT+'/')), 'funding_addon_external_source');
 const sourceInputs = {};
 for (const path of files) sourceInputs[path] = digest(await readFundingPublicInput(path,4*1024*1024));
 const bytes = built.outputFiles[0].contents;
 const html = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Smirk reviewed stock funding</title><body><main><h1>Reviewed stock funding</h1><p>The owner terminal controls one reviewed operation. No wallet initialization is available.</p></main><script type="module" src="'+STOCK_FUNDING_MODULE+'"></script></body></html>\n';
 await mkdir(out,{mode:0o700});
 const output = [{path:STOCK_FUNDING_PAGE,bytes:Buffer.from(html)},{path:STOCK_FUNDING_MODULE,bytes}];
 for (const row of output) await writeFile(join(out,row.path),row.bytes,{flag:'wx',mode:0o600});
 for (const [path,sha256] of Object.entries(sourceInputs)) need(digest(await readFundingPublicInput(path,4*1024*1024)) === sha256,'funding_addon_source_changed');
 need(await sourceHead() === head && digest(await readFundingPublicInput(join(wallet,'smirk_wasm.js'),4*1024*1024)) === JS && digest(await readFundingPublicInput(join(wallet,'smirk_wasm_bg.wasm'),16*1024*1024)) === WASM,'funding_addon_build_inputs_changed');
 need(JSON.stringify(await fundingRuntimeSnapshot(ROOT)) === JSON.stringify(runtime),'funding_addon_runtime_changed');
 const receipt = {runtime,schema:1,kind:metadataOnly?'controlled-stock-funding-metadata-addon':inlineWallet?'controlled-stock-funding-inline-wallet-addon':'controlled-stock-funding-addon',inlineWallet,originalWalletReplacement:false,metadataOnly,walletInitialization:!metadataOnly,privateOwnerExports:!metadataOnly,sourceCommit:head,walletJavascriptSha256:JS,walletWasmSha256:WASM,walletWasmBytes:wasm.length,
  files:output.map(row=>({path:row.path,bytes:row.bytes.length,sha256:digest(row.bytes)})),sourceInputs,compilerVirtualInputs:inputs.filter(path=>virtual.has(path)),oneCoreAndPopupStore:!metadataOnly,
  originalArtifactModified:false,profileOpened:false,custodyRead:false,financialAuthority:false};
 await writeFile(join(out,'metafile.json'),JSON.stringify(built.metafile,null,2)+'\n',{flag:'wx',mode:0o600});
 await writeFile(join(out,'addon.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});
 return {ok:true,receipt:join(out,'addon.json'),sha256:digest(await readFile(join(out,'addon.json'))),financialAuthority:false};
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
 const args = process.argv.slice(2),metadataOnly=args[0]==='--metadata-only',inlineWallet=args[0]==='--inline-wallet';if(metadataOnly||inlineWallet)args.shift();
 try { need(args.length === 4 && args[0] === '--wallet-pkg' && args[2] === '--out','funding_addon_arguments'); console.log(JSON.stringify(await (metadataOnly?buildControlledStockFundingMetadataAddon:inlineWallet?buildControlledStockFundingInlineWalletAddon:buildControlledStockFundingAddon)(args[1],args[3]))); }
 catch (error) { const cause = error instanceof Error && /^funding_[a-z_]{1,90}$/.test(error.message) ? error.message : 'funding_addon_build_or_io_unknown'; console.error(JSON.stringify({ok:false,cause,privateDiagnosticsWithheld:true,financialAuthority:false})); process.exitCode=1; }
}
