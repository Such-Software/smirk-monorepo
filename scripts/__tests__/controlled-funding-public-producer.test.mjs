import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve,relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {validateInitialPublicProducerAdmission} from '../lib/controlled-funding-public-producer.mjs';
import {financialOwnerFailureCause} from '../controlled-browser-stock-funding-financial.mjs';

const policy='c493e40706e04bb1787b50a618878b09f9555136b96310fd37a58c1c9d2a9d14';
const sample=(producer='a'.repeat(40))=>({schema:1,caseId:'initial-alice-pair-public-producers-v1',policySha256:policy,
 independentArtifactReviewSha256:'b'.repeat(64),leadReviewSha256:'c'.repeat(64),
 artifacts:{'inline-addon':{producerCommit:producer,manifestSha256:'d'.repeat(64)},'memory-producer':{producerCommit:producer,manifestSha256:'e'.repeat(64)}}});
const context={purpose:'mac-alice-funding-outbox-key',policySha256:policy};
const artifact={kind:'memory-producer',producerCommit:'a'.repeat(40),manifestSha256:'e'.repeat(64),sourceInputPaths:['packages/core/src/index.ts']};
const frozen=value=>{if(value&&typeof value==='object'){for(const item of Object.values(value))frozen(item);Object.freeze(value);}return value;};

test('absent source admission refuses independently of current activation data',()=>{
 for(const value of [null,undefined,{},[],false])assert.throws(()=>validateInitialPublicProducerAdmission(value,artifact,context),error=>{
  assert.ok(error.message.startsWith('funding_public_producer_'));
  assert.equal(financialOwnerFailureCause(error),error.message);return true;
 });
});
test('the exact reviewed artifact map admits only the initial purpose and policy',()=>{
 assert.doesNotThrow(()=>validateInitialPublicProducerAdmission(frozen(sample()),artifact,context));
 assert.doesNotThrow(()=>validateInitialPublicProducerAdmission(frozen(sample()),{...artifact,kind:'inline-addon',manifestSha256:'d'.repeat(64)},
  {purpose:'original-alice-browser-stock-funding',policySha256:policy}));
 for(const change of [s=>s.caseId='other',s=>s.policySha256='f'.repeat(64),s=>s.independentArtifactReviewSha256=null,
  s=>s.leadReviewSha256='0'.repeat(64),s=>s.artifacts['memory-producer'].producerCommit='f'.repeat(40),
  s=>s.artifacts['memory-producer'].manifestSha256='f'.repeat(64),s=>delete s.artifacts['inline-addon'],s=>s.artifacts.extra={},s=>s.extra=true]){
  const s=sample();change(s);assert.throws(()=>validateInitialPublicProducerAdmission(frozen(s),artifact,context));
 }
 for(const value of [null,{...context,purpose:'readonly-assessment'},{...context,policySha256:'f'.repeat(64)},{...context,extra:true}])
  assert.throws(()=>validateInitialPublicProducerAdmission(frozen(sample()),artifact,value));
 for(const value of [{...artifact,kind:'other'},{...artifact,producerCommit:'f'.repeat(40)},{...artifact,manifestSha256:'f'.repeat(64)}])
  assert.throws(()=>validateInitialPublicProducerAdmission(frozen(sample()),value,context));
 for(const prefix of ['', '/synthetic/repository/'])for(const path of ['scripts/lib/controlled-funding-public-producer.mjs','scripts/lib/controlled-funding-public-producer-selection.mjs'])
  assert.throws(()=>validateInitialPublicProducerAdmission(frozen(sample()),{...artifact,sourceInputPaths:[prefix+path]},context));
});

test('source authority refuses mutable top-level and nested selector data',()=>{
 const mutable=sample(),nested=Object.freeze(sample()),rows=sample();Object.freeze(rows.artifacts);Object.freeze(rows);
 for(const selection of[mutable,nested,rows])assert.throws(()=>validateInitialPublicProducerAdmission(selection,artifact,context));
 assert.doesNotThrow(()=>validateInitialPublicProducerAdmission(frozen(sample()),artifact,context));
});

test('real Git default ancestry and exact negative-only admission remain distinct',async t=>{
 const root=mkdtempSync(join(tmpdir(),'smirk-public-producer-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('/usr/bin/git',['-C',root,...args],{env:{...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'},stdio:['ignore','pipe','pipe']}).toString().trim();
 git('init','-q');git('config','user.name','Public fixture');git('config','user.email','fixture@example.invalid');
 writeFileSync(join(root,'input'),'same');git('add','input');git('commit','-qm','test: public base');const base=git('rev-parse','HEAD');
 git('checkout','-qb','producer');git('commit','--allow-empty','-qm','test: producer');const producer=git('rev-parse','HEAD');
 git('checkout','-qb','consumer',base);git('commit','--allow-empty','-qm','test: rebased consumer');const consumer=git('rev-parse','HEAD');
 const helper=readFileSync(new URL('../lib/controlled-funding-public-producer.mjs',import.meta.url));
 const load=async(name,selection)=>{const dir=join(root,name);mkdirSync(dir);writeFileSync(join(dir,'controlled-funding-public-producer.mjs'),helper);
  writeFileSync(join(dir,'controlled-funding-public-producer-selection.mjs'),'const frozen='+frozen.toString()+';export const initialPublicProducerAdmission = frozen('+JSON.stringify(selection)+');\n');
  return import(pathToFileURL(join(dir,'controlled-funding-public-producer.mjs')).href);};
 const closed=await load('closed',null),selected=await load('selected',sample(producer));
 const args={...artifact,root,consumerCommit:consumer,producerCommit:producer,context};
 assert.doesNotThrow(()=>closed.requireControlledFundingPublicProducer({...args,producerCommit:base,context:null}));
 assert.throws(()=>closed.requireControlledFundingPublicProducer(args));
 assert.doesNotThrow(()=>selected.requireControlledFundingPublicProducer(args));
 assert.throws(()=>selected.requireControlledFundingPublicProducer({...args,context:null}));
 assert.throws(()=>selected.requireControlledFundingPublicProducer({...args,manifestSha256:'d'.repeat(64)}));
 assert.throws(()=>selected.requireControlledFundingPublicProducer({...args,producerCommit:'f'.repeat(40)}));
});

test('the actual memory validator retains every byte check after selected provenance',async()=>{
 const source=readFileSync(new URL('../../packages/e2e/scripts/controlled-funding-memory-producer.mjs',import.meta.url),'utf8');
 const tree=ts.createSourceFile('owner.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const body=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='validateControlledFundingMemoryProducer').getText(tree).replace(/^export /,'');
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex'),canonical=value=>JSON.stringify(value);
 const root='/public/fixture',producerPath='/public/output/memory-producer.mjs',walletDirectory='/public/wallet';
 const SELF='packages/e2e/scripts/controlled-funding-memory-producer.mjs',ENTRY='packages/e2e/fixtures/controlled-funding-memory-producer.ts';
 function fixture(change){
  const current=new Map(),producer=new Map();
  for(const path of [SELF,ENTRY,'scripts/fund-basicswap-from-smirk.ts']){
   const bytes=Buffer.from('public fictional input '+path);current.set(join(root,path),bytes);producer.set(path,bytes);
  }
  const js=Buffer.from('public wallet wrapper'),wasm=Buffer.from('public inert bytes'),bundle=Buffer.from('export function withExistingOutboxRoot(){}'),metafile=Buffer.from('{}');
  const runtime={schema:1,publicFixture:true},manifest={schema:1,kind:'controlled-funding-memory-producer',privateInputsRead:false,financialAuthority:false,
   sourceCommit:'a'.repeat(40),sourceInputs:Object.fromEntries([...producer].map(([path,bytes])=>[path,hash(bytes)])),
   javascript:{path:'memory-producer.mjs',bytes:bundle.length,sha256:hash(bundle)},walletJavascriptSha256:hash(js),walletWasmSha256:hash(wasm),metafileSha256:hash(metafile),runtime};
  const raw=Buffer.from(JSON.stringify(manifest));
  current.set(join(dirname(producerPath),'memory-producer.json'),raw);current.set(producerPath,bundle);current.set(join(dirname(producerPath),'metafile.json'),metafile);
  current.set(join(walletDirectory,'smirk_wasm.js'),js);current.set(join(walletDirectory,'smirk_wasm_bg.wasm'),wasm);
  const selection=sample();selection.artifacts['memory-producer'].manifestSha256=hash(raw);frozen(selection);
  const state={runtime,current,producer};if(change)change(state);
  const verified=new WeakMap(),need=value=>assert.ok(value);
  const requireProvenance=({kind,producerCommit,manifestSha256,sourceInputPaths,context})=>validateInitialPublicProducerAdmission(selection,{kind,producerCommit,manifestSha256,sourceInputPaths},context);
  const args={resolve,relative,realpath:async value=>value,join,dirname,source:()=> 'f'.repeat(40),readFundingPublicInput:async path=>{assert.ok(current.has(path));return current.get(path);},
   need,hash,JS:hash(js),WASM:hash(wasm),SELF,ENTRY,git:(_root,argv)=>{assert.equal(argv[0],'show');return producer.get(argv[1].slice(41));},
   requireControlledFundingPublicProducer:requireProvenance,fundingRuntimeSnapshot:async()=>state.runtime,canonical,verified};
  const validate=new Function(...Object.keys(args),'return ('+body+');')(...Object.values(args));
  return{validate,args:{root,producerPath,walletDirectory,expectedSha256:hash(bundle),expectedManifestSha256:hash(raw),provenanceContext:context},verified};
 }
 const good=fixture(),manifest=await good.validate(good.args);assert.ok(good.verified.get(manifest));
 for(const change of [s=>s.current.set(join(root,ENTRY),Buffer.from('changed input')),
  s=>s.producer.set(ENTRY,Buffer.from('changed producer blob')),s=>s.runtime={schema:1,changed:true},
  s=>s.current.set(join(walletDirectory,'smirk_wasm_bg.wasm'),Buffer.from('changed wallet')),
  s=>s.current.set(producerPath,Buffer.from('changed bundle')),s=>s.current.set(join(dirname(producerPath),'metafile.json'),Buffer.from('changed graph'))]){
  const changed=fixture(change);await assert.rejects(changed.validate(changed.args));
 }
});

test('consumers own selector/helper closure and keep complete single-owner artifact checks',()=>{
 const parse=path=>ts.createSourceFile(path,readFileSync(new URL(path,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const walk=node=>{const rows=[node];node.forEachChild(child=>{rows.push(...walk(child));});return rows;};
 const calls=node=>walk(node).filter(ts.isCallExpression),hasCall=(node,name)=>calls(node).some(call=>call.expression.getText()===name);
 const fn=(tree,name)=>tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
 const owner=parse('../controlled-browser-stock-funding-financial.mjs'),remote=parse('../controlled-browser-stock-funding-remote-owner.mjs'),memory=parse('../../packages/e2e/scripts/controlled-funding-memory-producer.mjs');
 for(const[tree,name]of[[owner,'FINANCIAL_SOURCE'],[remote,'SOURCE']]){
  const declaration=walk(tree).find(node=>ts.isVariableDeclaration(node)&&node.name.getText()===name);
  const paths=walk(declaration.initializer).filter(ts.isStringLiteral).map(node=>node.text);
  for(const path of ['scripts/lib/controlled-funding-public-producer.mjs','scripts/lib/controlled-funding-public-producer-selection.mjs'])assert.ok(paths.includes(path));
 }
 const validator=fn(memory,'validateControlledFundingMemoryProducer'),remoteOwner=fn(remote,'runRemoteFundingOwner');
 for(const node of[validator,remoteOwner]){
  assert.ok(hasCall(node,'requireControlledFundingPublicProducer'));
  const loop=walk(node).find(item=>ts.isForOfStatement(item)&&item.expression.getText().endsWith('.sourceInputs)'));
  assert.ok(loop&&hasCall(loop,'git')&&hasCall(loop,'readFundingPublicInput'));
 }
 assert.ok(hasCall(validator,'fundingRuntimeSnapshot')&&hasCall(validator,'source')&&hasCall(validator,'verified.set'));
 const loader=fn(memory,'loadControlledFundingMemoryProducer');
 assert.ok(hasCall(loader,'verified.get')&&hasCall(loader,'verified.delete'));
 const walletGuard=calls(validator).find(call=>call.expression.getText()==='need'&&walk(call.arguments[0]).some(node=>ts.isPropertyAccessExpression(node)&&node.name.text==='walletWasmSha256'));
 assert.ok(walletGuard&&hasCall(walletGuard,'readFundingPublicInput'));
 const contextCall=calls(fn(owner,'runFinancialFundingOwner')).find(call=>call.expression.getText()==='validateControlledFundingMemoryProducer');
 assert.ok(walk(contextCall.arguments[0]).some(node=>ts.isPropertyAssignment(node)&&node.name.getText()==='provenanceContext'));
});
