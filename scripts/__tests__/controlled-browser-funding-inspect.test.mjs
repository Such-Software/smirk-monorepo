import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, lstat, readdir, rename, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fundingArtifactInventory, installFundingInspectionAddon, prepareFundingInspectionAddon, validateFundingInspectionAddon, acquireFundingInspectionOwner, lockedFundingStorageInspectionAdmission } from '../../packages/e2e/scripts/controlled-browser-funding-inspect.mjs';
import { STOCK_FUNDING_PAGE, STOCK_FUNDING_MODULE,STOCK_FUNDING_WALLET_JS_SHA256,STOCK_FUNDING_WALLET_WASM_SHA256 } from '../../packages/e2e/scripts/controlled-browser-funding-addon.mjs';
const hash=raw=>createHash('sha256').update(raw).digest('hex');
async function fixture(t){const root=await realpath(await mkdtemp(join(tmpdir(),'funding-additive-')));t.after(()=>rm(root,{recursive:true,force:true}));const extension=join(root,'extension'),addon=join(root,'addon'),out=join(root,'out');for(const path of[extension,addon,out])await mkdir(path,{mode:0o700});await mkdir(join(extension,'wasm'),{mode:0o700});
 const original=Buffer.from('public inert original binary');await writeFile(join(extension,'wasm/smirk_wasm_bg.wasm'),original,{mode:0o600});await writeFile(join(extension,'manifest.json'),'{}',{mode:0o600});
 const files=[];for(const name of[STOCK_FUNDING_PAGE,STOCK_FUNDING_MODULE]){const bytes=Buffer.from('public inert '+name);await writeFile(join(addon,name),bytes,{mode:0o600});files.push({path:name,bytes:bytes.length,sha256:hash(bytes)});}
 await writeFile(join(addon,'addon.json'),JSON.stringify({kind:'controlled-stock-funding-addon',financialAuthority:false,files,walletWasmSha256:hash(original),walletWasmBytes:original.length}),{mode:0o600});return{root,extension,addon,out,expectedAddonManifestSha256:hash(await readFile(join(addon,'addon.json')))};}
test('source inspection selector remains unselected',()=>assert.equal(lockedFundingStorageInspectionAdmission,null));
test('nested inventory records actual relative file paths and exact bytes',async t=>{
 const f=await fixture(t),inventory=await fundingArtifactInventory(f.extension);const wasm=inventory.files.find(row=>row.path==='wasm/smirk_wasm_bg.wasm');assert.ok(wasm);assert.equal(wasm.sha256,hash(await readFile(join(f.extension,wasm.path))));
 for(const row of inventory.files){assert.ok(!row.path.startsWith('/')&&!row.path.endsWith('/'));assert.ok((await lstat(join(f.extension,row.path))).isFile());}
});
test('addition retains every original file and removes only its owned additions after positive retirement',async t=>{
 const f=await fixture(t),before=await fundingArtifactInventory(f.extension);const placement=await installFundingInspectionAddon({...f,expectedOriginalSha256:before.sha256});const combined=await fundingArtifactInventory(f.extension);
 assert.notEqual(combined.sha256,before.sha256);for(const row of before.files)assert.equal(hash(await readFile(join(f.out,'retained-extension',row.path))),row.sha256);
 await assert.rejects(placement.removeAfterRetirement(false));assert.ok((await readdir(f.extension)).includes(STOCK_FUNDING_PAGE));
 await placement.removeAfterRetirement(true);assert.equal((await fundingArtifactInventory(f.extension)).sha256,before.sha256);
});
test('changed original inventory refuses before writing any addon',async t=>{
 const f=await fixture(t),before=await fundingArtifactInventory(f.extension);await writeFile(join(f.extension,'manifest.json'),'changed');
 await assert.rejects(installFundingInspectionAddon({...f,expectedOriginalSha256:before.sha256}));await assert.rejects(lstat(join(f.extension,STOCK_FUNDING_PAGE)),{code:'ENOENT'});
});
test('a replaced added file cannot be removed by a stale ownership observation',async t=>{
 const f=await fixture(t),before=await fundingArtifactInventory(f.extension),placement=await installFundingInspectionAddon({...f,expectedOriginalSha256:before.sha256});
 const path=join(f.extension,STOCK_FUNDING_PAGE),raw=await readFile(path);await rename(path,path+'.retained');await writeFile(path,raw,{mode:0o600});
 await assert.rejects(placement.removeAfterRetirement(true));assert.ok((await lstat(path)).isFile());
});
test('original shared owner lock is exclusive and unknown retirement keeps it',async t=>{
 const f=await fixture(t),release=await acquireFundingInspectionOwner(f.out);await assert.rejects(acquireFundingInspectionOwner(f.out));await assert.rejects(release(false));assert.ok((await lstat(join(f.out,'recovery-owner.lock'))).isFile());
});
test('positive owner retirement removes only its original lock inode',async t=>{
 const f=await fixture(t),release=await acquireFundingInspectionOwner(f.out);await release(true);await assert.rejects(lstat(join(f.out,'recovery-owner.lock')),{code:'ENOENT'});
});

test('mutating inspection requires the exact selected review at its retained code base',async()=>{
 const {admitFundingInspectionReview}=await import('../../packages/e2e/scripts/controlled-browser-funding-inspect.mjs');
 const canonical=value=>value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+JSON.stringify(value[key])).join(',')+'}':JSON.stringify(value);
 const first={sourceCommit:'a'.repeat(40),out:'/public/first'},raw=Buffer.from(canonical(first)+'\n');
 const admitted=Object.freeze({schema:1,reviewSha256:hash(raw),reviewBaseCommit:first.sourceCommit,activationEvidenceSha256:'b'.repeat(64)});
 assert.deepEqual(admitFundingInspectionReview(raw,hash(raw),admitted,true),first);
 const different=Buffer.from(canonical({...first,out:'/public/different'})+'\n');
 assert.throws(()=>admitFundingInspectionReview(different,hash(different),admitted,true));
 assert.throws(()=>admitFundingInspectionReview(raw,hash(raw),null,true));
 assert.deepEqual(admitFundingInspectionReview(raw,hash(raw),null,false),first);
});


test('extension page routing binds protocol and exact host despite Node opaque origins',async()=>{
 const {fundingExtensionRequestAllowed}=await import('../../packages/e2e/scripts/controlled-browser-funding-browser.mjs'),id='a'.repeat(32);
 assert.equal(new URL('chrome-extension://'+id+'/page.html').origin,'null');
 assert.equal(fundingExtensionRequestAllowed('chrome-extension://'+id+'/page.html',id),true);
 for(const url of['https://'+id+'/page.html','chrome-extension://'+'b'.repeat(32)+'/page.html','file:///private/page.html','data:text/html,public','invalid'])assert.equal(fundingExtensionRequestAllowed(url,id),false);
});


test('inspection entry refuses preload and environment overrides before review or profile observation',async()=>{
 const entry=new URL('../../packages/e2e/scripts/controlled-browser-funding-inspect.mjs',import.meta.url).pathname;
 const args=['--inspect','--review','/nonexistent-public-review-before-profile','--expect-review','a'.repeat(64),'--locked-storage-readback-v1'];
 for(const fixture of[{flags:['--import','data:text/javascript,void 0'],env:{},cause:'funding_runtime_node_arguments'},{flags:[],env:{NODE_OPTIONS:'--no-warnings'},cause:'funding_runtime_environment_override'},{flags:[],env:{NODE_PATH:'/nonexistent-public-dependencies'},cause:'funding_runtime_environment_override'}]){
  let caught;try{await promisify(execFile)(process.execPath,[...fixture.flags,entry,...args],{timeout:5000,maxBuffer:4096,env:{PATH:'/usr/bin:/bin',...fixture.env}});}catch(error){caught=error;}
  assert.ok(caught);assert.equal(caught.code,1);const result=JSON.parse(caught.stderr);assert.equal(result.cause,fixture.cause);assert.equal(result.financialAuthority,false);assert.equal(caught.stdout,'');
 }
});


test('metadata-only scope accepts historical wallet bytes while the financial compatibility guard stays strict',async t=>{
 const f=await fixture(t),original=await fundingArtifactInventory(f.extension),path=join(f.addon,'addon.json'),manifest=JSON.parse(await readFile(path));
 manifest.walletWasmSha256='a'.repeat(64);assert.throws(()=>validateFundingInspectionAddon(original,manifest),/funding_inspection_original_wallet_binary/);
 assert.ok(!(await readdir(f.extension)).includes(STOCK_FUNDING_PAGE));
 Object.assign(manifest,{kind:'controlled-stock-funding-metadata-addon',metadataOnly:true,walletInitialization:false,privateOwnerExports:false});validateFundingInspectionAddon(original,manifest);await writeFile(path,JSON.stringify(manifest));
 const placement=await installFundingInspectionAddon({...f,expectedOriginalSha256:original.sha256,expectedAddonManifestSha256:hash(await readFile(path))});await placement.removeAfterRetirement(true);assert.equal((await fundingArtifactInventory(f.extension)).sha256,original.sha256);
 for(const field of['metadataOnly','walletInitialization','privateOwnerExports']){const wrong={...manifest,[field]:!manifest[field]};assert.throws(()=>validateFundingInspectionAddon(original,wrong));}
});

test('replaced self-consistent manifest refuses before preimage, intent, additions or profile launch',async t=>{
 const f=await fixture(t),before=await fundingArtifactInventory(f.extension),path=join(f.addon,'addon.json');
 for(const kind of['controlled-stock-funding-addon','controlled-stock-funding-metadata-addon']){
  const manifest=JSON.parse(await readFile(path));Object.assign(manifest,{kind,metadataOnly:true,walletInitialization:false,privateOwnerExports:false,changedPublicField:true});await writeFile(path,JSON.stringify(manifest));
  await assert.rejects(installFundingInspectionAddon({...f,expectedOriginalSha256:before.sha256}),/funding_inspection_reviewed_addon_changed/);
  assert.deepEqual(await readdir(f.out),[]);assert.equal((await fundingArtifactInventory(f.extension)).sha256,before.sha256);
 }
});

test('preparation checks both payloads before placement and installation uses only the admitted buffers',async t=>{
 const f=await fixture(t),original=await fundingArtifactInventory(f.extension),modulePath=join(f.addon,STOCK_FUNDING_MODULE),moduleBytes=await readFile(modulePath);
 await writeFile(modulePath,'different unreviewed public module');
 await assert.rejects(prepareFundingInspectionAddon({...f,original}),/funding_inspection_addon_bytes_changed/);assert.deepEqual(await readdir(f.out),[]);
 await writeFile(modulePath,moduleBytes);const preparedAddon=await prepareFundingInspectionAddon({...f,original});
 await writeFile(modulePath,'later replacement is never executed');await writeFile(join(f.addon,'addon.json'),'later manifest replacement');
 const placement=await installFundingInspectionAddon({...f,expectedOriginalSha256:original.sha256,preparedAddon});
 assert.deepEqual(await readFile(join(f.extension,STOCK_FUNDING_MODULE)),moduleBytes);await placement.removeAfterRetirement(true);
 await assert.rejects(installFundingInspectionAddon({...f,expectedOriginalSha256:original.sha256,preparedAddon}),/funding_inspection_prepared_addon_mismatch/);
});

test('a prepared caller inventory cannot replace actual financial wallet compatibility',async t=>{
 const f=await fixture(t),actual=await fundingArtifactInventory(f.extension),path=join(f.addon,'addon.json'),manifest=JSON.parse(await readFile(path)),wrong='a'.repeat(64);
 manifest.walletWasmSha256=wrong;await writeFile(path,JSON.stringify(manifest));const expectedAddonManifestSha256=hash(await readFile(path));
 const forged={...actual,files:actual.files.map(row=>row.path==='wasm/smirk_wasm_bg.wasm'?{...row,sha256:wrong}:row)},preparedAddon=await prepareFundingInspectionAddon({...f,original:forged,expectedAddonManifestSha256});
 await assert.rejects(installFundingInspectionAddon({...f,expectedOriginalSha256:actual.sha256,expectedAddonManifestSha256,preparedAddon}),/funding_inspection_original_wallet_binary/);
 assert.deepEqual(await readdir(f.out),[]);assert.equal((await fundingArtifactInventory(f.extension)).sha256,actual.sha256);
});

test('inline wallet scope preserves the old financial equality guard and fixes the exact admitted artifact',async t=>{
 const f=await fixture(t),original=await fundingArtifactInventory(f.extension),manifest=JSON.parse(await readFile(join(f.addon,'addon.json')));
 Object.assign(manifest,{kind:'controlled-stock-funding-inline-wallet-addon',inlineWallet:true,originalWalletReplacement:false,metadataOnly:false,walletInitialization:true,privateOwnerExports:true,walletJavascriptSha256:STOCK_FUNDING_WALLET_JS_SHA256,walletWasmSha256:STOCK_FUNDING_WALLET_WASM_SHA256});validateFundingInspectionAddon(original,manifest);
 for(const patch of[{inlineWallet:false},{originalWalletReplacement:true},{walletWasmSha256:'a'.repeat(64)},{walletJavascriptSha256:'a'.repeat(64)},{walletInitialization:false}])assert.throws(()=>validateFundingInspectionAddon(original,{...manifest,...patch}));
 assert.throws(()=>validateFundingInspectionAddon(original,{...manifest,kind:'controlled-stock-funding-addon'}),/funding_inspection_original_wallet_binary/);
});
