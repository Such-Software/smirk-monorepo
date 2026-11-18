import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {ORDINARY_CURRENT_SESSION_PROFILE} from './ordinary-current-session-profile.mjs';
import {projectReversePolicies,projectReverseRuntime,allowedReverseRequest,admitReverse,ownerFailureCauses,ownerStorageCauses,ownerFollowerNativeCauses,boundedReverseFailure,publicDiscoveryRecipient,assertColdReversePrepared} from './basicswap-native-reverse-wallet.mjs';
const require=createRequire(import.meta.url),ts=require('typescript'),root=new URL('../../../',import.meta.url);
const read=path=>readFile(new URL(path,root),'utf8');
function declarations(source){const ast=ts.createSourceFile('policy.ts',source,ts.ScriptTarget.Latest,true),rows=new Map();const visit=node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.initializer)rows.set(node.name.text,node.initializer.getText(ast));ts.forEachChild(node,visit)};visit(ast);return rows;}
test('fixed browser role rows change while desktop and unrelated authority remain byte-identical',async()=>{
 const source=await read('packages/core/src/internal/native-ordinary-reverse-admission.ts'),result=projectReversePolicies(source),before=declarations(source),after=declarations(result.source);
 for(const[name,value]of before){if(name.startsWith('reviewed')&&name.includes('Browser')){const row=JSON.parse(after.get(name).slice('Object.freeze('.length,-1));assert.equal(row.surface,'browser');assert.equal(row.source.algorithmId,'BasicSwap/LTC-WOW/reverse-settlement/v1');assert.equal(typeof row.limits,name.includes('Ordinary')?'object':'undefined');}else assert.equal(after.get(name),value);}
 assert.equal(result.provenance.financialAuthority,false);assert.equal(result.provenance.syntheticOnly,true);assert.throws(()=>projectReversePolicies(result.source));
 const current=projectReversePolicies(source,ORDINARY_CURRENT_SESSION_PROFILE);assert.ok(current.source.includes(ORDINARY_CURRENT_SESSION_PROFILE.pins.productWasm));assert.notEqual(current.provenance.projectedSha256,result.provenance.projectedSha256);assert.throws(()=>projectReversePolicies(source,structuredClone(ORDINARY_CURRENT_SESSION_PROFILE)));
});
test('runtime projection changes only the browser-origin expression in each named owner',async()=>{
 for(const path of ['packages/core/src/swaps/basicswap/protocol-reverse-owner.ts','packages/extension/src/popup/protocol-owner.tsx']){
  const source=await read(path),result=projectReverseRuntime(source,path,'http://127.0.0.1:12345');assert.notEqual(result.source,source);assert.equal(result.provenance.financialAuthority,false);
  const original=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,path.endsWith('tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS),updated=ts.createSourceFile(path,result.source,ts.ScriptTarget.Latest,true,path.endsWith('tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
  const name=path.endsWith('protocol-owner.tsx')?'reverseSource':'runtime';
  for(const statement of original.statements){if(ts.isFunctionDeclaration(statement)&&statement.name?.text===name)continue;const actual=updated.statements[original.statements.indexOf(statement)];assert.equal(actual.getText(updated),statement.getText(original));}
  assert.throws(()=>projectReverseRuntime(result.source,path,'http://127.0.0.1:12345'));
 }
 for(const origin of ['https://127.0.0.1:1','http://localhost:1','http://example.com:1','http://127.0.0.1:1/path','http://127.0.0.1:1?secret=x'])assert.throws(()=>projectReverseRuntime('', 'packages/core/src/swaps/basicswap/protocol-reverse-owner.ts',origin));
});
test('network permits only fixed loopback paths and admits forbidden economic arrivals for explicit refusal',()=>{
 const origin='http://127.0.0.1:12345';for(const path of ['/maker/','/requester/','/fixture.js','/api/v1/wallet/utxo/utxos','/api/v1/wallet/utxo/broadcast'])assert.equal(allowedReverseRequest(origin+path,origin),true);
 for(const url of ['https://example.com/','http://127.0.0.1:9999/fixture.js',origin+'/fixture.js?token=x',origin+'/arbitrary',origin.replace('http://','http://user:pw@')+'/fixture.js'])assert.equal(allowedReverseRequest(url,origin),false);
});
test('fundless admission refuses Vault sessions and browser/debug/source overrides',()=>{
 const args=['--admission','/tmp/admission.json','--admission-sha256','ab'.repeat(32),'--fixture-pkg','/tmp/fixture','--wallet-pkg','/tmp/wallet','--out','/tmp/new-run'];assert.equal(admitReverse(args,{}).out,'/tmp/new-run');
 for(const env of [{BW_SESSION:'synthetic-refusal-test'},{NODE_OPTIONS:'--inspect'},{VITE_ANY:'1'},{PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH:'/tmp/browser'}])assert.throws(()=>admitReverse(args,env));assert.throws(()=>admitReverse([...args,'--activate'],{}));
});

test('failure diagnostics admit only the actual fixed owner cause union',async()=>{
 const source=await read('packages/extension/src/popup/protocol-owner.tsx'),causes=ownerFailureCauses(source);
 assert.ok(causes.includes('capability'));assert.ok(causes.includes('artifact'));assert.ok(!causes.includes('caller-secret'));
 assert.throws(()=>ownerFailureCauses(source.replace("type Cause = 'arguments'","type Cause = string | 'arguments'")));
 assert.throws(()=>ownerFailureCauses(source.replace('type Cause = ', 'type OtherCause = ')));
});

test('runner uses the exact unique source-owned public discovery point',async()=>{
 const source=await read('packages/extension/src/popup/native-swap-policy.ts'),actual=publicDiscoveryRecipient(source);
 assert.match(actual,/^(02|03)[0-9a-f]{64}$/);assert.notEqual(actual,'02'+'79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
 assert.throws(()=>publicDiscoveryRecipient(source.replace('NATIVE_SWAP_DISCOVERY_RECIPIENT =', 'OTHER_DISCOVERY_RECIPIENT =')));
 assert.throws(()=>publicDiscoveryRecipient(source.replace('NATIVE_SWAP_DISCOVERY_RECIPIENT =', 'NATIVE_SWAP_DISCOVERY_RECIPIENT = invalid +')));
});

test('requester ACK diagnostic phases distinguish native inspection, acceptance and readback',async()=>{
 const source=await read('packages/e2e/fixtures/native-reverse-wallet.ts'),ast=ts.createSourceFile('reverse-fixture.ts',source,ts.ScriptTarget.Latest,true);
 const owner=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='requesterAck');assert.ok(owner);
 const text=owner.getText(ast),steps=['requester-ack-inspect','inspectAck(','requester-ack-accept','acceptAckOnce(','requester-ack-view','observe()','transportBinding()'];
 let previous=-1;for(const step of steps){const next=text.indexOf(step);assert.ok(next>previous,'ACK failure phase order changed');previous=next;}
});

test('requester recovery diagnostic phases distinguish inspection, V5 preparation and catalog read',async()=>{
 const source=await read('packages/e2e/fixtures/native-reverse-wallet.ts'),ast=ts.createSourceFile('reverse-fixture.ts',source,ts.ScriptTarget.Latest,true);
 const owner=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='requesterPrepare');assert.ok(owner);
 const text=owner.getText(ast),steps=['requester-inspect-msg3','inspectLeaderRecovery(','requester-prepare-v5','prepareLeaderRecovery(','requester-list-recovery','listNativeRecoveryLocators('];
 let previous=-1;for(const step of steps){const next=text.indexOf(step);assert.ok(next>previous,'Recovery failure phase order changed');previous=next;}
});

test('nested refusal diagnostics expose only fixed source-owned data properties',async()=>{
 const source=await read('packages/extension/src/popup/protocol-owner.tsx'),allowed=new Set(ownerFailureCauses(source)),storage=new Set([...ownerStorageCauses(source),...ownerFollowerNativeCauses(source)]);assert.ok(storage.has('leader admission differs'));assert.ok(storage.has('catalog identity'));assert.ok(storage.has('reverse connection delivery owner changed'));assert.ok(!storage.has('other identity'));
 assert.deepEqual(boundedReverseFailure({cause:'storage',storage:{cause:'leader admission differs'}},allowed,storage,'requester-prepare-v5'),{phase:'requester-prepare-v5',cause:'storage',storageCause:'leader admission differs'});
 assert.equal(boundedReverseFailure({cause:'storage',storage:{cause:'untrusted'}},allowed,storage,'fixed').storageCause,null);
 assert.equal(boundedReverseFailure({cause:'storage',storage:{cause:'catalog identity'}},allowed,storage,'fixed').storageCause,'catalog identity');assert.equal(boundedReverseFailure({cause:'storage',storage:{cause:'other identity'}},allowed,storage,'fixed').storageCause,null);
 assert.equal(boundedReverseFailure({cause:'storage',storage:{cause:'reverse connection delivery owner changed'}},allowed,storage,'fixed').storageCause,'reverse connection delivery owner changed');
 assert.equal(boundedReverseFailure({cause:'storage',get storage(){throw Error('accessor invoked')}},allowed,storage,'fixed').storageCause,null);
 assert.equal(boundedReverseFailure({cause:'storage',storage:{get cause(){throw Error('accessor invoked')}}},allowed,storage,'fixed').storageCause,null);
 assert.throws(()=>ownerStorageCauses(source.replace('const causes=new Set([','const causes=other([')));
 assert.throws(()=>ownerStorageCauses(source.replace('causes.add(`catalog ${cause}`)','causes.add(`other ${cause}`)')));
});

test('cold recovery binds its own V5 identity and preserves the separate reservation ledger',()=>{
 const leader={session32:'session',graphDigest32:'graph',operation32:'reservation'},prepared={locator:{id:'locator'},recovery:{operation32:'v5-operation',preparedDigest32:'prepared',checkpointDigest32:'checkpoint'}};
 const cold={session32:'session',graphDigest32:'graph',locatorId:'locator',operation32:'v5-operation',preparedDigest32:'prepared',checkpointDigest32:'checkpoint',fundingReady:false},before={unsignedLtcReservations:1,ltcEnvelopeDigest32:'ledger'};
 assert.doesNotThrow(()=>assertColdReversePrepared(cold,leader,prepared,before,{...before}));
 for(const changed of [{operation32:leader.operation32},{locatorId:'other'},{preparedDigest32:'other'},{checkpointDigest32:'other'},{fundingReady:true}])assert.throws(()=>assertColdReversePrepared({...cold,...changed},leader,prepared,before,{...before}));
 assert.throws(()=>assertColdReversePrepared(cold,leader,prepared,before,{...before,ltcEnvelopeDigest32:'other'}));
});

test('each owning CI cohort loads the reverse relocation owner across the scoped TypeScript import',async()=>{
 const script=`import './packages/e2e/scripts/basicswap-native-reverse-wallet.mjs';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';const parent=pathToFileURL(process.cwd()+'/packages/e2e/scripts/basicswap-native-reverse-wallet.mjs').href;const {tsImport}=createRequire(parent)('tsx/esm/api');await tsImport(pathToFileURL(process.cwd()+'/packages/extension/native-swap-product-plugin.ts').href,parent);const transport=await import('./packages/e2e/scripts/ordinary-forward-artifact-transport.mjs');if(typeof transport.verifyRunnerQualificationRelocation!=='function')throw Error('relocation owner unavailable');`;
 const workflow=require('js-yaml').load(await read('.gitea/workflows/ci.yml'));
 const target='packages/e2e/scripts/basicswap-native-reverse-wallet.test.mjs';
 const cohorts=Object.values(workflow.jobs).flatMap(job=>job.steps??[]).flatMap(step=>typeof step.run==='string'?step.run.split('\n'):[]).map(line=>line.trim().split(/\s+/)).filter(args=>args.includes(target));
 assert.ok(cohorts.length>0,'Reverse fixture has no owning CI cohort');
 for(const command of cohorts){
  assert.equal(command[0],'node');const firstTest=command.findIndex(arg=>arg.endsWith('.test.mjs'));assert.ok(firstTest>0);
  const flags=command.slice(1,firstTest).filter(arg=>arg!=='--test');
  const result=spawnSync(process.execPath,[...flags,'--input-type=module','-e',script],{cwd:root,env:{...process.env,NODE_OPTIONS:''},encoding:'utf8',timeout:15000});
  assert.equal(result.status,0,result.stderr||'Owning CI invocation could not load its reverse fixture');
 }
});


test('native fixture and signed producer consumers build the asset registry before importing source admission', async () => {
 const fixture='packages/e2e/scripts/basicswap-native-reverse-wallet.test.mjs';
 const producer='packages/extension/scripts/build-native-swap-product.ts';
 const packer='scripts/native-release-product.mjs';
 const commands=step=>typeof step.run==='string'?step.run.split('\n').map(line=>line.trim().split(/\s+/)):[];
 const emitsAssets=args=>args[0]==='make'&&args.includes('libs') || args[0]==='npm'&&args[1]==='run'&&args[2]==='build'&&args.some((arg,i)=>(arg==='-w'||arg==='--workspace')&&args[i+1]==='@smirk/assets');
 for(const file of ['.gitea/workflows/ci.yml','.gitea/workflows/desktop-build.yml']) {
  const workflow=require('js-yaml').load(await read(file));let consumerFound=false;
  for(const job of Object.values(workflow.jobs)) {
   let emitted=false;
   for(const step of job.steps??[]) for(const args of commands(step)) {
    if(emitsAssets(args)){assert.equal(step.if,undefined,'Asset build prerequisite must not be conditional');emitted=true;}
    if(args.includes(fixture)||args.includes(producer)||args.includes(packer)&&(args.includes('pack')||args.includes('consume'))) {
     consumerFound=true;
     assert.ok(emitted,`${file}: native source admission consumer precedes the asset registry build`);
    }
   }
  }
  assert.ok(consumerFound,`${file}: expected native source admission consumer is absent`);
 }
});
