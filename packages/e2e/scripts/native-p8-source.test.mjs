import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,chmodSync,unlinkSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {privateAliceSourceJoin,PRIVATE_P8_OPERATIONAL_INPUTS} from './native-p8-source.mjs';
const env={...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0'};
function fixture(t){
 const root=mkdtempSync(join(realpathSync(tmpdir()),'smirk-p8-source-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('/usr/bin/git',args,{cwd:root,env,stdio:['pipe','pipe','ignore']}).toString().trim();
 git('init','-q');git('config','user.name','Disposable source test');git('config','user.email','source-test@example.invalid');git('remote','add','such-gitea','ssh://such-git@git.such.software:2222/such-gitea/smirk-monorepo.git');
 const write=(path,value)=>{const name=join(root,path);mkdirSync(dirname(name),{recursive:true});writeFileSync(name,value);};
 const commit=message=>{git('add','.');git('commit','-qm',message);return git('rev-parse','HEAD');};
 for(const name of PRIVATE_P8_OPERATIONAL_INPUTS)write(name,'synthetic immutable operation source\n');
 write('packages/core/src/pin.ts','export const pin=null;\n');write('package.json','{"private":true}\n');write('crates/native/src/lib.rs','pub const ABI:u8=1;\n');const base=commit('test: base');
 write('crates/native/src/lib.rs','pub const ABI:u8=2;\n');const native=commit('test: native source');
 const tree=git('rev-parse',native+'^{tree}'),build=execFileSync('/usr/bin/git',['commit-tree',tree,'-p',base,'-p',native],{cwd:root,env,input:'test: tree-identical private producer wrapper\n',stdio:['pipe','pipe','ignore']}).toString().trim();
 write('packages/core/src/pin.ts','export const pin="synthetic private frontend evidence";\n');const client=commit('test: frontend admission');
 write('packages/e2e/scripts/native-p8-live-selection.mjs','export const policy="synthetic artifact client binding";\n');write('scripts/native-p8-alice-password-selection.json','null\n');commit('test: controller scope');
 return {root,git,write,commit,policy:{nativeCanonicalSourceCommit40:native,nativeBuildSourceCommit40:build,clientSourceCommit40:client}};
}
test('native wrapper, frontend and controller identities remain distinct without an artifact self-hash cycle',t=>{
 const f=fixture(t),join=privateAliceSourceJoin(f.root,f.policy);
 assert.notEqual(join.nativeBuildSourceCommit40,join.nativeCanonicalSourceCommit40);assert.notEqual(join.clientSourceCommit40,join.controllerSourceCommit40);
 assert.equal(f.git('merge-base','--is-ancestor',join.nativeCanonicalSourceCommit40,join.clientSourceCommit40),'');
 assert.throws(()=>f.git('merge-base','--is-ancestor',join.nativeBuildSourceCommit40,join.clientSourceCommit40));
 assert.equal(join.nativeBuildSourceCommit40,f.policy.nativeBuildSourceCommit40);
 privateAliceSourceJoin(f.root,{...f.policy,nativeBuildSourceCommit40:f.policy.nativeCanonicalSourceCommit40});
});
test('client mutation, native mutation and unrelated producer trees refuse',t=>{
 const f=fixture(t),controller=f.git('rev-parse','HEAD');
 f.write('packages/core/src/pin.ts','export const pin="changed after artifact";\n');f.commit('test: frontend drift');assert.throws(()=>privateAliceSourceJoin(f.root,f.policy));
 f.git('checkout','-q','--detach',controller);f.write('crates/native/src/lib.rs','pub const ABI:u8=3;\n');f.commit('test: native drift');assert.throws(()=>privateAliceSourceJoin(f.root,f.policy));
 f.git('checkout','-q','--detach',controller);assert.throws(()=>privateAliceSourceJoin(f.root,{...f.policy,nativeBuildSourceCommit40:controller}));
 f.write('unreviewed-source.txt','unreviewed\n');assert.throws(()=>privateAliceSourceJoin(f.root,f.policy));
});

test('hidden index flags never admit a changed selector, executable mode or symlink',t=>{
 for(const kind of ['skip','assume','mode','symlink']){const f=fixture(t),name='packages/e2e/scripts/native-p8-live-selection.mjs';if(kind==='skip'||kind==='assume'){f.git('update-index',kind==='skip'?'--skip-worktree':'--assume-unchanged',name);f.write(name,'export const policy="unreviewed active scope";\n');assert.equal(f.git('status','--porcelain'),'');}else if(kind==='mode')chmodSync(join(f.root,name),0o755);else{unlinkSync(join(f.root,name));symlinkSync('native-p8-live.mjs',join(f.root,name));}assert.throws(()=>privateAliceSourceJoin(f.root,f.policy));}
});

test('only the fixed operational controller may evolve without relabeling client artifact bytes',t=>{
 const f=fixture(t);f.write('scripts/native-p8-alice-controller.py','synthetic reviewed two-pair controller\n');f.commit('test: fixed operational controller successor');
 const joined=privateAliceSourceJoin(f.root,f.policy);assert.equal(joined.clientSourceCommit40,f.policy.clientSourceCommit40);assert.notEqual(joined.clientSourceCommit40,joined.controllerSourceCommit40);
 f.write('scripts/other-financial-controller.py','unreviewed unrelated control\n');f.commit('test: unrelated control must refuse');assert.throws(()=>privateAliceSourceJoin(f.root,f.policy));
});


test('only named operational retirement and placement tests can evolve independently of product bytes',t=>{
 const f=fixture(t);
 for(const name of ['scripts/__tests__/controlled-browser-funding-retirement.test.mjs','scripts/__tests__/ordinary-artifact-placement.test.mjs','scripts/tests/test_native_p8_alice_controller.py']){
  f.write(name,'synthetic operational regression successor\n');f.commit('test: operational regression successor');
  const joined=privateAliceSourceJoin(f.root,f.policy);assert.equal(joined.clientSourceCommit40,f.policy.clientSourceCommit40);
 }
 const controller=f.git('rev-parse','HEAD');
 for(const name of ['scripts/__tests__/other-product.test.mjs','packages/extension/src/popup/index.tsx','packages/core/src/pin.ts','crates/native/src/lib.rs','.gitea/workflows/ci.yml','.gitattributes']){
  f.git('checkout','-q','--detach',controller);f.write(name,'synthetic unrelated or product input change\n');f.commit('test: product input must remain bound');
  assert.throws(()=>privateAliceSourceJoin(f.root,f.policy));
 }
});
