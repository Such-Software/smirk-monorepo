/** Inert public artifact fixtures, never build, signing or activation evidence. */
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export function publicProvenance(buildCommit,tuple={}) {
 const module=Buffer.from('public module'),wasm=Buffer.from('public wasm');
 return {schema:1,publicRelease:true,publicRoles:{initial:[],historical:[]},clientSourceCommit40:buildCommit,buildSourceCommit:buildCommit,
  selector:'browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse',bindingsVersion:'0.2.121',sourceManifestSha256:'c'.repeat(64),moduleSha256:'d'.repeat(64),qualificationSha256:'e'.repeat(64),walletWasmSha256:hash('public wallet wasm'),walletJavascriptSha256:hash('public wallet glue'),wasmSha256:hash(wasm),...tuple,
  bundledJavaScript:[{fileName:'native-swap/swap_core.js',sha256:hash(module)}],bundledModuleSha256:hash(module)};
}
export function writePublicNativeArchive(directory,variant,version,buildCommit,tuple={}) {
 const tree=mkdtempSync(join(directory,'.native-zip-')),archive=resolve(directory,`smirk-wallet-${variant}-v${version}.zip`);
 try{
  writeFileSync(join(tree,'manifest.json'),JSON.stringify({manifest_version:3,name:'Public test extension',version}));
  mkdirSync(join(tree,'native-swap'));mkdirSync(join(tree,'wasm'));
  const wasm=Buffer.from('public wasm'),module=Buffer.from('public module '+variant);
  const value=publicProvenance(buildCommit,tuple);value.wasmSha256=tuple.wasmSha256??hash(wasm);
  value.bundledModuleSha256=hash(module);value.bundledJavaScript[0].sha256=hash(module);
  // Callers with a selected tuple supply the corresponding inert native bytes.
  const selectedWasm=tuple.fixtureWasm??wasm;delete value.fixtureWasm;delete value.fixtureWalletWasm;delete value.fixtureWalletJavascript;
  const raw=Buffer.from(JSON.stringify(value));writeFileSync(join(tree,'native-swap/provenance.json'),raw);
  writeFileSync(join(tree,'native-swap/swap_core.js'),module);writeFileSync(join(tree,'native-swap/swap_core_bg.wasm'),selectedWasm);
  writeFileSync(join(tree,'wasm/smirk_wasm_bg.wasm'),tuple.fixtureWalletWasm??'public wallet wasm');writeFileSync(join(tree,'wasm/smirk_wasm.js'),tuple.fixtureWalletJavascript??'public wallet glue');
  rmSync(archive,{force:true});execFileSync('zip',['-q','-r',archive,'.'],{cwd:tree,stdio:['ignore','pipe','pipe']});
  writeFileSync(join(directory,`PUBLIC-NATIVE-PROVENANCE-${variant}.json`),raw);
  return {value,raw,archive};
 }finally{rmSync(tree,{recursive:true,force:true});}
}
