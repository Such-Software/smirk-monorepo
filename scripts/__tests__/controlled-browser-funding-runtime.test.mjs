import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,mkdir,writeFile,rm,symlink,link,realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fundingInstalledDependencySnapshot } from '../../packages/e2e/scripts/controlled-browser-funding-runtime.mjs';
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
