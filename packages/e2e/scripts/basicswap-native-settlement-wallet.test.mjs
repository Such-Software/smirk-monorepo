import test from 'node:test';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import {build} from 'esbuild';
import {PUBLIC_PEER_HOST_IMPORTS} from './basicswap-owned-peer-worker.mjs';
import { randomUUID } from 'node:crypto';
import { SETTLEMENT_CASE_OBSERVATION_MS, admit, allowedRequest, admitExports, main, nativeSettlementPrivateBindings, activateSettlementQualification, projectSettlementClosedLeader, projectSettlementClosedLtcInstallation, boundedFundedPreparationDiagnostic, publicSettlementTiming, remainingCaseTime, listenSettlementLoopback, settlementQualificationOrigin, settlementCaseDeadline, settlementFailureProjection } from './basicswap-native-settlement-wallet.mjs';
import { nativeWalletBundle } from './basicswap-browser-builders.mjs';
const pairModule=await build({entryPoints:[new URL('../../core/src/swaps/basicswap/chain-pair.ts',import.meta.url).pathname],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent'});
const {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromDirection,nativePairFromAssets}=await import('data:text/javascript;base64,'+Buffer.from(pairModule.outputFiles[0].contents).toString('base64'));
const base=join(tmpdir(),'settlement-argument-guard');
const args = browser => ['--pkg',join(base,'closed-native-package'),'--wallet-pkg',join(base,'closed-wallet-package'),'--out',join(base,'new-proof-output'),'--browser',browser,'--admission',join(base,'admission.json'),'--expect-admission','a'.repeat(64)];
test('settlement bindings resolve their exact source while all other private imports stay closed', async () => {
 const root = join(base,'binding-owner');
 const options={bundle:true,write:false,format:'esm',platform:'browser',logLevel:'silent',plugins:[nativeSettlementPrivateBindings(root),{name:'inert-owner-source',setup(builder){
  builder.onLoad({filter:/protocol-(bridge-host\.ts|owner\.tsx)$/},args=>({contents:`export const binding=${JSON.stringify(args.path)};`,loader:'js'}));
 }}]};
 const bundle=await nativeWalletBundle(root,{...options,stdin:{contents:"export {binding as host} from '@smirk/internal/protocol-bridge-host'; export {binding as owner} from '@smirk/internal/protocol-owner';",loader:'js',resolveDir:root}});
 const result=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
 assert.equal(result.host,join(root,'packages/core/src/swaps/basicswap/protocol-bridge-host.ts'));
 assert.equal(result.owner,join(root,'packages/extension/src/popup/protocol-owner.tsx'));
 await assert.rejects(nativeWalletBundle(root,{...options,stdin:{contents:"import '@smirk/internal/unreviewed-fixture-module';",loader:'js',resolveDir:root}}));
});
test('forward settlement links every reverse host import only to a throwing denial',async()=>{
 const root=new URL('../../../',import.meta.url).pathname.replace(/\/$/,'');
 const names=PUBLIC_PEER_HOST_IMPORTS['@smirk/internal/protocol-reverse-owner'];
 const result=await nativeWalletBundle(root,{stdin:{contents:`export {${names.join(',')}} from '@smirk/internal/protocol-reverse-owner';`,resolveDir:root},bundle:true,write:false,format:'esm',platform:'browser',metafile:true,plugins:[nativeSettlementPrivateBindings(root)]});
 assert.ok(Object.keys(result.metafile.inputs).some(path=>path==='settlement-private-bindings:closed-reverse-owner'));
 assert.ok(!Object.keys(result.metafile.inputs).some(path=>path.endsWith('/protocol-reverse-owner.ts')));
 const closed=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
 for(const name of names){assert.equal(typeof closed[name],'function');assert.throws(()=>closed[name]());}
 await assert.rejects(nativeWalletBundle(root,{stdin:{contents:"import '@smirk/internal/unreviewed-fixture-module';",resolveDir:root},bundle:true,write:false,plugins:[nativeSettlementPrivateBindings(root)]}));
});
test('funded preparation diagnostic accepts only bounded public stage reasons',()=>{
 assert.equal(boundedFundedPreparationDiagnostic('stage-timer-fired'),'stage-timer-fired');
 for(const cause of ['clock-read','wall-rollback','monotonic-value','wallet-generation','wallet-identity','wallet-check'])assert.equal(boundedFundedPreparationDiagnostic(cause),cause);
 assert.equal(boundedFundedPreparationDiagnostic('unknown'),'unknown');
 assert.equal(boundedFundedPreparationDiagnostic('PRIVATE_CANARY'),'unknown');
 assert.equal(boundedFundedPreparationDiagnostic({toString(){throw Error('PRIVATE_CANARY');}}),'unknown');
});
test('synthetic leader projection closes only both source data rows and preserves the actual module',async()=>{
 const path=new URL('../../core/src/internal/native-ordinary-leader-admission.ts',import.meta.url).pathname,source=await readFile(path,'utf8'),ts=(await import('typescript')).default;
 const project=projectSettlementClosedLeader(source,path),compile=async text=>{const result=await build({stdin:{contents:text,sourcefile:path,resolveDir:dirname(path),loader:'ts'},bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent'});return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));};
 const original=await compile(source),closed=await compile(project.source);
 assert.equal(closed.currentOrdinaryLeaderAdmission(),null);assert.equal(closed.currentHistoricalLeaderSupport(),null);
 assert.deepEqual(Object.keys(closed).sort(),Object.keys(original).sort());
 assert.throws(()=>closed.ordinaryLeaderProposal({}));assert.throws(()=>original.ordinaryLeaderProposal({}));
 assert.equal((await readFile(path,'utf8')),source);
 const already=projectSettlementClosedLeader(project.source,path);assert.equal(already.source,project.source);
 const tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 for(const name of ['reviewedOrdinaryLeaderAdmission','reviewedHistoricalLeaderSupport']){
  const declarations=tree.statements.filter(ts.isVariableStatement).flatMap(row=>[...row.declarationList.declarations]);
  const declaration=declarations.find(row=>ts.isIdentifier(row.name)&&row.name.text===name);assert.ok(declaration?.initializer);
  const start=declaration.initializer.getStart(tree),end=declaration.initializer.end;
  for(const literal of ['null','{}'])assert.doesNotThrow(()=>projectSettlementClosedLeader(source.slice(0,start)+literal+source.slice(end),path));
  const executable=source.slice(0,start)+'acquire()'+source.slice(end);assert.notEqual(executable,source);
  assert.throws(()=>projectSettlementClosedLeader(executable,path));
  assert.throws(()=>projectSettlementClosedLeader(source+'\nexport const '+name+'=null;',path));
 }
});
test('synthetic LTC selector projection changes only the literal and rejects foreign forms',async()=>{
 const path=new URL('../../core/src/payments/utxo-spend-ledger.ts',import.meta.url).pathname,source=await readFile(path,'utf8'),ts=(await import('typescript')).default;
 const projected=projectSettlementClosedLtcInstallation(source,path),tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),nodes=[];
 const visit=node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='LTC_SPEND_LEDGER_INSTALLATION_ENABLED')nodes.push(node.initializer);ts.forEachChild(node,visit);};visit(tree);
 assert.equal(nodes.length,1);const start=nodes[0].getStart(tree),end=nodes[0].end;
 assert.equal(projected.source,source.slice(0,start)+'false'+source.slice(end));assert.equal((await readFile(path,'utf8')),source);
 assert.equal(projectSettlementClosedLtcInstallation(projected.source,path).source,projected.source);
 for(const bad of [source.slice(0,start)+'Boolean(false)'+source.slice(end),source+'\nexport const LTC_SPEND_LEDGER_INSTALLATION_ENABLED=false;'])assert.throws(()=>projectSettlementClosedLtcInstallation(bad,path));
});
test('runner requires one explicit supported browser and closed absolute arguments', () => {
  for (const browser of ['chromium','firefox']) assert.equal(admit(args(browser),{}).browser,browser);
  assert.equal(admit([...args('firefox'),'--diagnostic-ready-only'],{}).diagnosticReadyOnly,true);
  assert.notEqual(admit(args('firefox'),{}).diagnosticReadyOnly,true);
  for (const input of [[],args('webkit'),[...args('chromium'),'--skip'],['--pkg','relative',...args('chromium').slice(2)],
    args('chromium').slice(0,6),['--pkg',base+'/../other',...args('chromium').slice(2)]]) assert.throws(()=>admit(input,{}));
  for (const field of ['PWDEBUG','DEBUG','NODE_OPTIONS','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','PLAYWRIGHT_FIREFOX_EXECUTABLE_PATH']) assert.throws(()=>admit(args('chromium'),{[field]:randomUUID()}));
});
test('loopback admission refuses external sources credentials aliases and unowned routes', () => {
  const origin='http://127.0.0.1:9100';
  assert.equal(allowedRequest(origin+'/api/v1/wallet/utxo/ltc_evidence',origin),true);
  for (const value of ['https://external.invalid/api/v1/capabilities',origin+'/?unexpected=1',origin+'/#fragment',origin+'/unowned','http://localhost:9100/']) assert.equal(allowedRequest(value,origin),false);
  const credentialed=new URL(origin);credentialed.username=randomUUID();credentialed.password=randomUUID();assert.equal(allowedRequest(credentialed.href,origin),false);
  assert.equal(allowedRequest('https://external.invalid/','https://external.invalid'),false);
});
test('fixture export admission requires actual funded and private fixture families and refuses key getters', () => {
  const required=['platformownedjournal_prepareFundedLeader','platformleadersettlement_open','platformleadersettlement_fixtureWowEvidence','platformleadersettlement_fixtureLtcEvidence','platformleadersettlement_previewExactFundingRetry','owned_leader_funded_peer_claim'];
  assert.doesNotThrow(()=>admitExports([...required,'memory']));
  for (const missing of required) assert.throws(()=>admitExports(required.filter(name=>name!==missing)));
  for (const unsafe of ['platformleadersettlement_raw_share','get_spend_key','recovery_pair']) assert.throws(()=>admitExports([...required,unsafe]));
});
test('existing output is refused before artifact reads or browser startup without overwriting', async () => {
  const out=await mkdtemp(join(tmpdir(),'settlement-output-guard-')),marker=join(out,'marker');
  try {await writeFile(marker,'owned guard marker',{flag:'wx'});const input=args('chromium');input[5]=out;
    await assert.rejects(main(input,{}));assert.equal(await readFile(marker,'utf8'),'owned guard marker');
  } finally {await rm(out,{recursive:true,force:true});}
});

test('settlement qualification changes only the closed initializer and binds exact loopback source artifacts', async()=>{
 const source=await readFile(new URL('../../core/src/internal/native-leader-funding-qualification.ts',import.meta.url),'utf8');
 const server=createServer(),origin=await listenSettlementLoopback(server);try{
 const configuration={schema:1,purpose:'synthetic-native-settlement-wallet',origin,clientSourceCommit40:'a'.repeat(40),nativeSourceDigest32:'b'.repeat(64),productWasmDigest32:'c'.repeat(64),productGlueDigest32:'d'.repeat(64),walletWasmDigest32:'e'.repeat(64)};
 const result=activateSettlementQualification(source,configuration,server),{start,end}=result.provenance.initializer,replacement='Object.freeze('+JSON.stringify(configuration)+')';
 assert.equal(result.source.slice(0,start)+source.slice(start,end)+result.source.slice(start+replacement.length),source);
 assert.equal(result.provenance.syntheticOnly,true);assert.deepEqual(result.provenance.configuration,configuration);
 for(const update of [{purpose:'synthetic-native-leader-postsign'},{origin:'http://127.0.0.1:1'},{origin:'https://external.invalid'},{walletWasmDigest32:''},{extra:true}])assert.throws(()=>activateSettlementQualification(source,{...configuration,...update},server));
 assert.throws(()=>activateSettlementQualification(result.source,configuration,server));
 assert.throws(()=>activateSettlementQualification(source,configuration,createServer()));
 }finally{await new Promise(resolve=>server.close(resolve));}
 assert.throws(()=>settlementQualificationOrigin(server));
});

test('an early owned-operation refusal survives approval polling without a missing-control timeout',async()=>{
 const {createRequire}=await import('node:module'),ts=createRequire(import.meta.url)('typescript');
 const source=await readFile(new URL('../fixtures/native-settlement-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(row=>ts.isFunctionDeclaration(row)&&row.name?.text==='approved');assert.ok(node);
 const compiled=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 let passwords=0;const {approved}=new Function('button','approvePassword','wait',compiled+';return {approved};')(()=>new Promise(()=>{}),()=>{passwords++;throw Error('unexpected password')},()=>new Promise(()=>{}));
 const refusal=Object.freeze({cause:'capability'});await assert.rejects(approved(Promise.reject(refusal),'inert'),error=>error===refusal);assert.equal(passwords,0);
});
test('phase diagnostics project only fixed operation names and bounded numeric timing',()=>{
 const prefix='smirk-settlement-timing:',value={operation:'synthetic-wallet-create',edge:'end',monotonicMs:170000};assert.deepEqual(publicSettlementTiming(prefix+JSON.stringify(value)),value);
 for(const operation of ['settlement-store-enroll','native-capsule-prepare'])assert.deepEqual(publicSettlementTiming(prefix+JSON.stringify({...value,operation})),{...value,operation});
 for(const bad of [{...value,operation:'PRIVATE_CANARY'},{...value,edge:'PRIVATE_CANARY'},{...value,detail:'PRIVATE_CANARY'},{...value,monotonicMs:-1},{...value,monotonicMs:1.5}])assert.equal(publicSettlementTiming(prefix+JSON.stringify(bad)),undefined);
 assert.equal(publicSettlementTiming('unowned console content'),undefined);
});
test('saved-file preparation uses the original case deadline without adding a shorter or renewable budget',()=>{
 const deadline=180000;assert.equal(remainingCaseTime(deadline,120000),60000);assert.equal(remainingCaseTime(deadline,170000),10000);assert.throws(()=>remainingCaseTime(deadline,180000));assert.throws(()=>remainingCaseTime(deadline,180001));
});

test('concurrent actual loopback owners retain distinct OS ports and exact route isolation',async()=>{
 const first=createServer(),second=createServer();
 try{const [a,b]=await Promise.all([listenSettlementLoopback(first),listenSettlementLoopback(second)]);assert.notEqual(a,b);assert.equal(settlementQualificationOrigin(first),a);assert.equal(settlementQualificationOrigin(second),b);assert.equal(allowedRequest(a+'/',a),true);assert.equal(allowedRequest(b+'/',a),false);await assert.rejects(listenSettlementLoopback(first));}
 finally{await Promise.all([first,second].map(server=>new Promise(resolve=>server.close(resolve))));}
});
test('listener failures reject before qualification instead of emitting an unhandled error',async()=>{
 const retained=createServer(),failed=createServer();
 try{await listenSettlementLoopback(retained);const listen=failed.listen.bind(failed);failed.listen=()=>listen(retained.address().port,'127.0.0.1');await assert.rejects(listenSettlementLoopback(failed),error=>error.code==='EADDRINUSE');assert.throws(()=>settlementQualificationOrigin(failed));assert.equal(retained.listening,true);}
 finally{await new Promise(resolve=>retained.close(resolve));}
});

test('cold continuation effect guard spans asynchronous observations and restores IDB methods on refusal',async()=>{
 const {createRequire}=await import('node:module'),ts=createRequire(import.meta.url)('typescript');
 const source=await readFile(new URL('../fixtures/native-settlement-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(row=>ts.isFunctionDeclaration(row)&&row.name?.text==='withoutContinuationEffects');assert.ok(node);
 const compiled=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 class Store {put(){}add(){}delete(){}clear(){}}
 const original=Object.getOwnPropertyDescriptors(Store.prototype),store=new Store();
 const guard=new Function('IDBObjectStore','walletSigns','check',compiled+';return withoutContinuationEffects;')(Store,0,(value,cause)=>{if(!value)throw Error(cause)});
 assert.equal(await guard(async()=>{await Promise.resolve();return 'observed';}),'observed');
 for(const method of ['put','add','delete','clear']){
  await assert.rejects(guard(async()=>{await Promise.resolve();store[method]();}),/cold_funded_readonly_effect/);
  assert.deepEqual(Object.getOwnPropertyDescriptors(Store.prototype),original);
 }
 const primary=Error('inert read failure');await assert.rejects(guard(async()=>{await Promise.resolve();throw primary;}),error=>error===primary);
 assert.deepEqual(Object.getOwnPropertyDescriptors(Store.prototype),original);
});

test('actual outer catch preserves branded peer import refusal before any browser exists',async()=>{
 const ts=(await import('typescript')).default,common=await import('./basicswap-protocol-owner.mjs');
 const {createHash}=await import('node:crypto'),hash=value=>createHash('sha256').update(value).digest('hex');
 const js=Buffer.from("import {foreignAuthority} from '@smirk/internal/protocol-bridge-host'; export default()=>foreignAuthority();"),wasm=new Uint8Array([0,97,115,109,1,0,0,0]);
 let primary;try{await common.createPublicPeer({js,wasm,manifest:{javascript:{sha256:hash(js)},wasm:{sha256:hash(wasm)}}},true);}catch(error){primary=error;}
 assert.equal(common.ownerFailureProjection(primary).stage,'host-import');
 const source=await readFile(new URL('./basicswap-native-settlement-wallet.mjs',import.meta.url),'utf8'),tree=ts.createSourceFile('runner.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let clause;
 const visit=node=>{if(ts.isCatchClause(node)&&node.block.getText(tree).includes('const result=closedResult??'))clause=node;ts.forEachChild(node,visit);};visit(tree);assert.ok(clause);
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 const invoke=new AsyncFunction('error','common','activePage','bounded','closedResult','mode','blocked','started','performance','results','writeReport','q','console','settlementFailureProjection','lastPublicTiming',clause.block.getText(tree).slice(1,-1));
 for(const error of [primary,Object.assign(Error('PRIVATE_CANARY'),{kind:'public-peer-refused',stage:'host-import'})]){
  const results=[],writes=[],logs=[];
  await assert.rejects(invoke(error,common,undefined,async work=>work,undefined,'ready-only',0,0,{now:()=>17},results,async(path,bytes)=>writes.push({path,bytes}),'/inert-output',{log:value=>logs.push(value)},settlementFailureProjection,undefined));
  assert.equal(results.length,1);assert.deepEqual(results[0].ownerFailure,common.ownerFailureProjection(error));
  assert.equal(results[0].phase,'unknown');assert.ok(!JSON.stringify({results,writes,logs}).includes('PRIVATE_CANARY'));
 }
});

test('actual submitted-wire evidence recipe passes the owning API schema and empty output indices refuse',async()=>{
 const {createRequire}=await import('node:module'),require=createRequire(import.meta.url),ts=require('typescript'),{tsImport}=require('tsx/esm/api');
 const source=await readFile(new URL('../fixtures/native-settlement-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true);
 const declaration=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='submittedCreditEvidence');assert.ok(declaration);
 const compiled=ts.transpileModule(declaration.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const {creditFixtureBlock}=await tsImport(new URL('../fixtures/native-first-leader-credit-fixture.ts',import.meta.url).href,import.meta.url);
 const {createWalletLwsMethods}=await tsImport(new URL('../../core/src/api/wallet-lws.ts',import.meta.url).href,import.meta.url);
 const exports={};new Function('exports','creditFixtureBlock',compiled)(exports,creditFixtureBlock);
 const transaction='ab'.repeat(32);let response,calls=0;
 const methods=createWalletLwsMethods({getWalletApiStyle:()=> 'namespaced',request:async()=>{calls++;return response;}});
 const read={signal:new AbortController().signal,timeoutMs:1000,maxResponseBytes:8192,assertCurrent(){},trackTerminal(){}};
 for(const tipHeight of [108,109]){
  const evidence=exports.submittedCreditEvidence('00',transaction,tipHeight);response={data:evidence};
  const result=await methods.getWowEvidence({transaction},read);assert.equal(result.error,undefined);assert.equal(result.data,evidence);
  assert.equal(result.data.tip_height-result.data.inclusion_height+1,tipHeight===108?9:10);
 }
 response={error:'Synthetic WOW unavailable',status:503};
 const unknown=await methods.getWowEvidence({transaction},read);assert.equal(unknown.error,response.error);assert.equal(unknown.status,503);assert.equal(unknown.data,undefined);
 response={data:{...exports.submittedCreditEvidence('00',transaction,109),output_indices:[]}};
 const refused=await methods.getWowEvidence({transaction},read);assert.equal(refused.code,'WOW_SOURCE_SCHEMA');assert.equal(refused.data,undefined);assert.equal(calls,4);
});


test('historical source generation rejects caller case data and forged opener tokens',async()=>{
 const source=await readFile(new URL('../../core/src/internal/native-leader-funding-qualification.ts',import.meta.url),'utf8');
 const server=createServer(),origin=await listenSettlementLoopback(server);
 try{
  const configuration={schema:1,purpose:'synthetic-native-settlement-wallet',origin,clientSourceCommit40:'a'.repeat(40),nativeBuildSourceCommit40:'9'.repeat(40),nativeSourceDigest32:'b'.repeat(64),productWasmDigest32:'c'.repeat(64),productGlueDigest32:'d'.repeat(64),walletWasmDigest32:'e'.repeat(64)};
  assert.doesNotThrow(()=>activateSettlementQualification(source,configuration,server));
  assert.throws(()=>activateSettlementQualification(source,{...configuration,historicalId32:'1'.repeat(64),historicalSession32:'2'.repeat(64),historicalGraphDigest32:'3'.repeat(64)},server));
  assert.throws(()=>activateSettlementQualification(source,configuration,server,Object.freeze({})));
 }finally{await new Promise(resolve=>server.close(resolve));}
});
test('actual Core synthetic opener token prefix is one-use and binds wallet store case and relay identity',async()=>{
 const ts=(await import('typescript')).default,source=await readFile(new URL('../../core/src/swaps/basicswap/protocol-bridge-host.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true),owner=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='openHistoricalLeaderSettlement');assert.ok(owner?.body);
 const statements=[];for(const row of owner.body.statements){if(ts.isVariableStatement(row)&&row.declarationList.declarations.some(n=>ts.isIdentifier(n.name)&&n.name.text==='loaded'))break;statements.push(row.getText(tree));}
 const code=ts.transpileModule(statements.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const tokens=new WeakMap(),AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 const recovery={schema:1,ownerDescriptorJson:JSON.stringify({direction:'ltc-for-wow'})},descriptor={recoveryDescriptorJson:'{}'};
 const dependencies={syntheticHistoricalOpeners:tokens,createdColdHistoricalOpeners:new WeakMap(),refused:()=>Error('refused'),settlementHash(){},validateSettlementDescriptor:()=>descriptor,validateRecoveryDescriptor:()=>recovery,nativePairFromDirection};
 const run=new AsyncFunction(...Object.keys(dependencies),'wallet','store','id','relayUrls','syntheticToken','createdColdToken',code+';return {synthetic,pair};');
 const wallet={},store={assertCurrent(){},async readCase(){return {phase:'Ready',capsule:{},descriptor:'{}'};}},relays=Object.freeze(['ws://127.0.0.1:9000/relay']);let currents=0;
 const invoke=(w,s,id,r,token,createdColdToken)=>run(...Object.values(dependencies),w,s,id,r,token,createdColdToken);
 const mint=()=>{const key=Object.freeze({});tokens.set(key,{wallet,store,id:'1'.repeat(64),relays,current(){currents++;}});return key;};
 const ordinary=await invoke(wallet,store,'1'.repeat(64),relays,undefined);assert.equal(ordinary.synthetic,undefined);assert.equal(ordinary.pair,LEGACY_NATIVE_CHAIN_PAIR);
 const token=mint(),opened=await invoke(wallet,store,'1'.repeat(64),relays,token);assert.ok(opened.synthetic);assert.equal(opened.pair,LEGACY_NATIVE_CHAIN_PAIR);assert.equal(tokens.has(token),false);assert.equal(currents,1);
 await assert.rejects(invoke(wallet,store,'1'.repeat(64),relays,token));
 await assert.rejects(invoke(wallet,store,'1'.repeat(64),relays,undefined,Object.freeze({})));
 for(const [w,s,id,r]of [[{},store,'1'.repeat(64),relays],[wallet,{},'1'.repeat(64),relays],[wallet,store,'2'.repeat(64),relays],[wallet,store,'1'.repeat(64),[...relays]]])await assert.rejects(invoke(w,s,id,r,mint()));
 recovery.ownerDescriptorJson=JSON.stringify({direction:'unrecognized'});await assert.rejects(invoke(wallet,store,'1'.repeat(64),relays,mint()));
});
test('actual historical callback keeps live synthetic source and stored identity checks',async()=>{
 const ts=(await import('typescript')).default,source=await readFile(new URL('../../core/src/swaps/basicswap/protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
 const owner=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='openHistoricalLeaderSettlement');let callback;
 for(const row of owner.body.statements)if(ts.isVariableStatement(row))for(const declaration of row.declarationList.declarations)if(ts.isIdentifier(declaration.name)&&declaration.name.text==='historicalCurrent')callback=declaration;
 assert.ok(callback);const code=ts.transpileModule('const '+callback.getText(tree)+';',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 let current=true,stored=true,calls=0;
 const create=new Function('synthetic','createdCold','createdColdReverse','recovery','refused','assertSyntheticHistoricalSettlementBinding','id','followerProductSource','descriptor','assertNativeHistoricalProduct','nativeProductSurface','loaded','pair','LEGACY_NATIVE_CHAIN_PAIR',code+';return historicalCurrent;');
 const bind=pair=>create({current(){calls++;if(!current)throw Error('revoked');}},undefined,false,{schema:1},()=>Error('refused'),()=>{if(!stored)throw Error('stored');},'1'.repeat(64),()=>({}),{},()=>{throw Error('ordinary path must not be used');},()=> 'browser',{},pair,LEGACY_NATIVE_CHAIN_PAIR);
 const invoke=bind(LEGACY_NATIVE_CHAIN_PAIR);invoke();assert.equal(calls,1);current=false;assert.throws(invoke);current=true;stored=false;assert.throws(invoke);stored=true;
 assert.throws(bind(nativePairFromAssets('btc','xmr')));
});


test('case deadline brands only its own pending-work observation and never claims retirement',async()=>{
 let release,settled=false;const work=new Promise(resolve=>{release=resolve;});void work.then(()=>{settled=true;});
 let failure;try{await settlementCaseDeadline(work,performance.now()+20);}catch(error){failure=error;}
 const unknown=()=>({kind:'unknown-owner-failure'}),projection=settlementFailureProjection(failure,unknown);
 assert.equal(projection.kind,'settlement-case-deadline');assert.equal(projection.workRetired,false);assert.ok(projection.remainingMs>0&&projection.remainingMs<=20);assert.equal(settled,false);
 for(const value of [Error('Settlement case observation deadline exceeded.'),Object.assign(Error('PRIVATE_CANARY'),projection),{get message(){throw Error('PRIVATE_CANARY');}}])assert.deepEqual(settlementFailureProjection(value,unknown),unknown());
 release('late');assert.equal(await work,'late');assert.equal(settled,true);assert.equal(projection.workRetired,false);
 const actual=Error('PRIVATE_CANARY');await assert.rejects(settlementCaseDeadline(Promise.reject(actual),performance.now()+1000),error=>error===actual);
});


test('diagnostic selection executes only the failed finite case and cannot report full-suite qualification',async()=>{
 const ts=(await import('typescript')).default,source=await readFile(new URL('./basicswap-native-settlement-wallet.mjs',import.meta.url),'utf8'),tree=ts.createSourceFile('runner.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 let modes,summary;
 const visit=node=>{
  if(ts.isForOfStatement(node)&&ts.isVariableDeclarationList(node.initializer)&&node.initializer.declarations.some(row=>ts.isIdentifier(row.name)&&row.name.text==='mode'))modes=node.expression;
  if(ts.isObjectLiteralExpression(node)&&node.properties.some(row=>ts.isPropertyAssignment(row)&&row.name.getText(tree)==='sourceBeforeAfterMatch'))summary=node;
  ts.forEachChild(node,visit);
 };visit(tree);assert.ok(modes&&summary);
 const select=new Function('options','CASES','return ('+modes.getText(tree)+');'),all=['ready-only','funding-unknown','complete-sweep'];
 assert.deepEqual(select({},all),all);assert.deepEqual(select({diagnosticReadyOnly:true},all),['ready-only']);
 const result=new Function('options','results','return ('+summary.getText(tree)+');')({diagnosticReadyOnly:true},[]);
 assert.equal(result.diagnosticOnly,true);assert.equal(result.fullSuiteQualified,false);assert.ok(result.limits.includes('No activation or publication'));
});

test('every case deadline derives from the named observation budget, which fits the deliberate preflight aging and the CI step',async()=>{
 const source=await readFile(new URL('./basicswap-native-settlement-wallet.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(source,/performance\.now\(\)\s*\+\s*[0-9]/,'no case deadline is a bare numeric literal');
 assert.match(source,/performance\.now\(\)\s*\+\s*SETTLEMENT_CASE_OBSERVATION_MS/,'the case loop uses the named budget');
 // Run 19270 needed about 184 seconds for stale-preflight-funding, including its deliberate 31-second wait.
 assert.ok(SETTLEMENT_CASE_OBSERVATION_MS>=184000+60000,'at least a minute of margin over the observed slow case');
 // Cases fail fast, so at most one per browser can sit at the deadline; both together stay within half of the 60-minute step.
 assert.ok(2*SETTLEMENT_CASE_OBSERVATION_MS<=30*60000,'two hung cases still leave the step room to finish');
});
