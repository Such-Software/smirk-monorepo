import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,readFileSync,chmodSync,unlinkSync,symlinkSync} from 'node:fs';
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


test('Bob #255 admits complete readiness and publication transitions and refuses mixed or foreign inputs',async t=>{
 const f=fixture(t);
 const [parent,budget,fixtures]=['scripts/check-btc-xmr-stock-parent.py','scripts/lib/debian_stock_budget.py','scripts/tests/test_debian_stock_budget.py'];
 const selector='scripts/lib/debian_stock_budget_selection.json',taker='scripts/control-basicswap-stock-taker.py';
 const names=[parent,budget,fixtures,selector,taker],objects=rev=>names.map(name=>f.git('rev-parse',rev+':'+name));
 for(const name of names)f.write(name,'synthetic original '+name+'\n');
 const client=f.commit('test: original Bob client inputs'),old=objects(client);
 const alternate=f.git('commit-tree',f.git('rev-parse',client+'^{tree}'),'-p',client,'-m','test: different client with identical files');
 f.git('checkout','-q','--detach',alternate);
 for(const name of [parent,fixtures])f.write(name,'synthetic closed split '+name+'\n');
 const closed=f.commit('test: closed readiness split'),split=objects(closed);
 for(const name of [budget,fixtures])f.write(name,'synthetic reviewed readiness-only '+name+'\n');
 const ready=f.commit('test: exact read-only readiness selector'),next=objects(ready);
 for(const name of [budget,fixtures])f.write(name,'synthetic publication preparation '+name+'\n');
 const preflight=f.commit('test: exact publication preparation'),prepared=objects(preflight);
 for(const name of [budget,fixtures])f.write(name,'synthetic closed fee parity '+name+'\n');
 const parity=f.commit('test: exact closed fee parity'),feeParity=objects(parity);
 for(const name of [budget,selector,taker])f.write(name,'synthetic publication-only selection '+name+'\n');
 const publication=f.commit('test: exact publication-only selection'),published=objects(publication);
 const replacements=[
  ['21f6d442525d6a378bca1e837f2a98c85632a72c',client],
  ['c2da6c759a00310a0e7f43c467296c7feb5b2fa5',old[0]],
  ['360941d06628de21b69c862935f0842fac360dfa',old[1]],
  ['d01e02408882023d25653069d520a268c897c4bc',old[2]],
  ['08efd8b3a77a75f70e06adf02915eced6907adb5',split[0]],
  ['1fc4869aafaac67e957e2c4136c740ddb760c85d',split[2]],
  ['41d4f21fdfb014075aa2f984bdbe53f4a87d2a3d',next[1]],
  ['78ba04a440e9988726be8a4382138aef123306d5',next[2]],
  ['e0a29ce61107908bb1f954ee3e18b9795f4554ac',prepared[1]],
  ['3695275847c3d32b767745865891fe2a23181992',prepared[2]],
  ['394e2c0d26803dec3b18f2ffd73783acef8f2e00',old[3]],
  ['5c45a338064c1dcac0dfbb6723bca1d5e057e0d8',old[4]],
  ['10ed26f2d23f9a44ccf837350ae3cc23631760da',feeParity[1]],
  ['248fdd7502fe068cf3e9ebb886283e92fd83af6e',feeParity[2]],
  ['bf7fa85785359d0f8107df5434ad7ade070d82ef',published[1]],
  ['24ad9171bf7b302d33ccddfabe367e5b4802c8d1',published[3]],
  ['9f32bba97d629a16b9a9de790f88783a7e324f80',published[4]],
  ['./native-p8-live-policy.mjs',new URL('./native-p8-live-policy.mjs',import.meta.url).href],
 ];
 // Run the production join against the disposable SHA identities.
 const source=replacements.reduce((value,[from,to])=>value.replaceAll(from,to),
  readFileSync(new URL('./native-p8-source.mjs',import.meta.url),'utf8'));
 const {privateAliceSourceJoin:joins}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 const policy={...f.policy,pairId:'btc-xmr',clientSourceCommit40:client};
 const refused=error=>error.message==='p8-client-input-blobs-changed';
 assert.equal(joins(f.root,policy).controllerSourceCommit40,publication);
 for(const name of [selector,taker,fixtures]){
  f.git('checkout','-q','--detach',publication);
  f.git('checkout',preflight,'--',name);
  f.commit('test: publication with a mixed predecessor file');
  assert.throws(()=>joins(f.root,policy),refused);
 }
 f.git('checkout','-q','--detach',parity);
 assert.equal(joins(f.root,policy).controllerSourceCommit40,parity);
 f.git('checkout','-q','--detach',preflight);
 assert.equal(joins(f.root,policy).controllerSourceCommit40,preflight);
 f.git('checkout',ready,'--',fixtures);
 f.commit('test: preparation with earlier readiness test inputs');
 assert.throws(()=>joins(f.root,policy),refused);
 f.git('checkout','-q','--detach',ready);
 assert.equal(joins(f.root,policy).controllerSourceCommit40,ready);
 assert.throws(()=>joins(f.root,{...policy,clientSourceCommit40:alternate}),refused);
 assert.throws(()=>joins(f.root,{...policy,pairId:'ltc-wow'}),refused);
 f.write('packages/core/src/pin.ts','export const pin="unrelated product input";\n');
 f.commit('test: readiness plus unrelated application edit');
 assert.throws(()=>joins(f.root,policy),refused);
 f.git('checkout','-q','--detach',closed);
 assert.equal(joins(f.root,policy).controllerSourceCommit40,closed);
 f.git('checkout',ready,'--',budget);
 f.commit('test: readiness selector with intermediate fixture');
 assert.throws(()=>joins(f.root,policy),refused);
 f.git('checkout','-q','--detach',ready);
 f.git('checkout',client,'--',parent);
 f.commit('test: readiness selector without original readiness split');
 assert.throws(()=>joins(f.root,policy),refused);
 f.git('checkout','-q','--detach',ready);
 chmodSync(join(f.root,budget),0o755);
 f.commit('test: readiness selector mode changed');
 assert.throws(()=>joins(f.root,policy),refused);
});
