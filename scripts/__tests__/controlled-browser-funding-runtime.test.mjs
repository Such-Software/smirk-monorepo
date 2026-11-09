import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,mkdir,writeFile,rm,symlink,link,realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fundingInstalledDependencySnapshot,fundingReadonlyAssetsSnapshot } from '../../packages/e2e/scripts/controlled-browser-funding-runtime.mjs';
async function fixture(t){const root=await realpath(await mkdtemp(join(tmpdir(),'funding-runtime-')));t.after(()=>rm(root,{recursive:true,force:true}));const modules=join(root,'node_modules');await mkdir(modules,{mode:0o700});await mkdir(join(modules,'example'),{mode:0o700});await writeFile(join(modules,'example/index.js'),'export const publicValue=1;',{mode:0o600});return{root,modules};}
test('installed dependency bytes and internal executable links are bound by the snapshot',async t=>{
 const f=await fixture(t);await mkdir(join(f.modules,'.bin'),{mode:0o700});await symlink('../example/index.js',join(f.modules,'.bin/example'));
 const before=await fundingInstalledDependencySnapshot(f.root);await writeFile(join(f.modules,'example/index.js'),'export const publicValue=2;');const after=await fundingInstalledDependencySnapshot(f.root);assert.notEqual(before.sha256,after.sha256);assert.equal(before.files,after.files);
});
test('an external dependency link is refused instead of being silently omitted',async t=>{
 const f=await fixture(t);await writeFile(join(f.root,'outside.js'),'public inert file',{mode:0o600});await symlink('../outside.js',join(f.modules,'escape'));await assert.rejects(fundingInstalledDependencySnapshot(f.root),/funding_runtime_unhashed_link/);
});
test('hardlinks are admitted only when every physical alias is inside the measured tree',async t=>{
 const f=await fixture(t);await link(join(f.modules,'example/index.js'),join(f.modules,'example/alias.js'));await fundingInstalledDependencySnapshot(f.root);
 await link(join(f.modules,'example/index.js'),join(f.root,'outside.js'));await assert.rejects(fundingInstalledDependencySnapshot(f.root),/funding_runtime_external_hardlink/);
});
test('nested shadow modules are refused before installing a runtime identity',async t=>{
 const f=await fixture(t);for(const directory of ['packages/e2e/fixtures','packages/core/src/payments']){await mkdir(join(f.root,directory,'node_modules'),{recursive:true,mode:0o700});await assert.rejects(fundingInstalledDependencySnapshot(f.root),/funding_runtime_shadow_modules/);await rm(join(f.root,directory,'node_modules'),{recursive:true});}
});


test('explicit Node preload arguments refuse before source or dependency access',async t=>{
 const f=await fixture(t),entry=join(f.root,'entry.mjs'),owner=new URL('../../packages/e2e/scripts/controlled-browser-funding-runtime.mjs',import.meta.url).href;
 await writeFile(entry,`import {fundingRuntimeSnapshot} from ${JSON.stringify(owner)};try{await fundingRuntimeSnapshot('/nonexistent-public-proof-source');process.exitCode=2;}catch(error){if(error.message==='funding_runtime_node_arguments')console.log('preload refused before filesystem');else process.exitCode=3;}`,{mode:0o600});
 const result=await promisify(execFile)(process.execPath,['--import','data:text/javascript,void 0',entry],{timeout:5000,maxBuffer:1024,env:{PATH:'/usr/bin:/bin'}});assert.equal(result.stdout.trim(),'preload refused before filesystem');assert.equal(result.stderr,'');
});

async function assetsFixture(t){const f=await fixture(t),assets=join(f.root,'packages/assets'),dist=join(assets,'dist');await mkdir(dist,{recursive:true,mode:0o700});await mkdir(join(f.modules,'@smirk'),{mode:0o700});await symlink('../../packages/assets',join(f.modules,'@smirk/assets'));await writeFile(join(assets,'package.json'),JSON.stringify({name:'@smirk/assets',type:'module',exports:{'.':{import:'./dist/index.js'}}}),{mode:0o600});await writeFile(join(dist,'index.js'),"export{value}from'./registry.js';",{mode:0o600});await writeFile(join(dist,'registry.js'),'export const value=1;',{mode:0o600});return{...f,assets,dist};}
test('readonly snapshot binds generated workspace bytes omitted by node_modules link metadata',async t=>{const f=await assetsFixture(t),before=await fundingReadonlyAssetsSnapshot(f.root),deps=await fundingInstalledDependencySnapshot(f.root);await writeFile(join(f.dist,'registry.js'),'export const value=2;');assert.equal((await fundingInstalledDependencySnapshot(f.root)).sha256,deps.sha256);assert.notEqual((await fundingReadonlyAssetsSnapshot(f.root)).tree.sha256,before.tree.sha256);});
test('readonly assets package descriptor and fixed import target are bound',async t=>{const f=await assetsFixture(t),before=await fundingReadonlyAssetsSnapshot(f.root),path=join(f.assets,'package.json'),value=JSON.parse(await import('node:fs/promises').then(fs=>fs.readFile(path)));await writeFile(path,JSON.stringify({...value,description:'public changed metadata'}));assert.notEqual((await fundingReadonlyAssetsSnapshot(f.root)).packageJsonSha256,before.packageJsonSha256);await writeFile(path,JSON.stringify({...value,exports:{'.':{import:'../../outside.js'}}}));await assert.rejects(fundingReadonlyAssetsSnapshot(f.root),/funding_runtime_assets_entry_contract/);});
test('readonly generated assets refuse symlink and hardlink aliases',async t=>{const f=await assetsFixture(t);await writeFile(join(f.root,'outside.js'),'public inert module',{mode:0o600});await symlink(join(f.root,'outside.js'),join(f.dist,'escape.js'));await assert.rejects(fundingReadonlyAssetsSnapshot(f.root),/funding_runtime_assets_file_type/);await rm(join(f.dist,'escape.js'));await link(join(f.dist,'index.js'),join(f.root,'external-alias.js'));await assert.rejects(fundingReadonlyAssetsSnapshot(f.root),/funding_runtime_assets_file_type/);});
