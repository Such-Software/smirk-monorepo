import test from 'node:test';
import {createHash} from 'node:crypto';
import {MAX_NATIVE_SETTLEMENT_BACKUP_BYTES} from '../../core/src/swaps/basicswap/settlement-backup-format.ts';
import {boundedOwnerRefusal} from './basicswap-protocol-owner.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {admit,allowedRequest,activateFixtureSource,admitExports,closedFailure,ARTIFACT_PINS,assertArtifactPins,activateFundingQualificationSource,projectFixtureRoleSource,instrumentFollowerFixtureModule,projectFollowerFixtureAdmission,projectFollowerFixtureRuntime,normalizedFixtureFailure,closedCosts,namespacedSubmitAck,closedNativeRefusal,activatePortableFixtureSource,PORTABLE_CASES,observePortableCaptureSource,CAPTURE_PHASES,admitEncryptedBackupSize,exerciseNativeErrorRetirement,NATIVE_ERROR_CASES} from './basicswap-native-follower-wallet.mjs';
const require=createRequire(import.meta.url),ts=require('typescript');
const base=['--admission','/public/admission.json','--admission-sha256','a'.repeat(64),'--fixture-pkg','/public/native-fixture','--wallet-pkg','/public/wallet','--out','/public/new-case'];
test('fixed CLI refuses selectors, inherited overrides and occupied-input output identities',()=>{
 assert.equal(admit(base,{}).out,'/public/new-case');
 for(const args of [base.slice(0,-1),[...base,'--enable','yes'],base.map(x=>x==='/public/new-case'?'/public/wallet':x),base.map(x=>x==='/public/wallet'?'/public/../wallet':x)])assert.throws(()=>admit(args,{}));
 for(const name of ['NODE_OPTIONS','PWDEBUG','VITE_SWAP_ENABLED','CHROMIUM_PATH','PLAYWRIGHT_BROWSERS_PATH'])assert.throws(()=>admit(base,{[name]:'unreviewed'}));
});
test('loopback route admission is exact and refuses external, credentialed or query-bearing traffic',()=>{
 const origin='http://127.0.0.1:9000';assert.equal(allowedRequest(origin+'/api/v1/wallet/lws/unspent_outs',origin),true);
 for(const path of ['https://external.invalid/','http://127.0.0.1:9001/api/v1/capabilities',origin+'/api/v1/other',origin+'/api/v1/capabilities?token=PRIVATE_CANARY','http://user:PRIVATE_CANARY@127.0.0.1:9000/api/v1/capabilities'])assert.equal(allowedRequest(path,origin),false);
});
test('only reviewed installer and initial follower initializers change and every other byte survives',async()=>{
 for(const [path,name]of [['packages/extension/src/popup/native-follower-activation.ts','INITIAL_ACTIVE_FOLLOWER_ENABLED'],['packages/core/src/payments/utxo-spend-ledger.ts','LTC_SPEND_LEDGER_INSTALLATION_ENABLED'],['packages/core/src/payments/wow-spend-ledger-policy.ts','WOW_SPEND_LEDGER_INSTALLATION_ENABLED']]){
  const source=await readFile(new URL('../../../'+path,import.meta.url),'utf8'),actual=activateFixtureSource(source,path,name);
  assert.equal(actual.source.slice(0,actual.provenance.start)+source.slice(actual.provenance.start,actual.provenance.end)+actual.source.slice(actual.provenance.start+4),source);
  assert.equal(actual.provenance.sourceSha256,createHash('sha256').update(source).digest('hex'));
  assert.equal(activateFixtureSource(actual.source,path,name).source,actual.source);assert.throws(()=>activateFixtureSource(source,path,'WOW_ORDINARY_OPERATION_PRODUCER_ENABLED'));
 }
});
test('artifact surface requires actual follower product, actual leader fixture and scoped wallet signing',()=>{
 const product=['platformownedfollower_createInitialActive','__wbg_platformfollowerfundingorigin_free','platformfollowerfundingorigin_consumeWithActor','platformownedfollower_issueRecovery','platformfollowerrecovery_fundingCurrent','platformfollowerrecovery_fundingMetadata','platformfollowerrecovery_reserveOnce','platformfollowerrecovery_signedDepositOnce'],fixture=['platformleadersettlement_fixtureLtcEvidence','platformleadersettlement_fixtureWowEvidence'],wallet=['prepare_wallet_wow_spend','validate_wallet_wow_spend_preparation','sign_wallet_wow_spend_exact','validate_wallet_wow_spend_signed'];
 assert.doesNotThrow(()=>admitExports(product,fixture,wallet));
 for(const [p,f,w]of [[product.slice(1),fixture,wallet],[product,fixture.slice(1),wallet],[product,fixture,wallet.slice(1)],[product.concat('get_private_key'),fixture,wallet]])assert.throws(()=>admitExports(p,f,w));
});
test('closed diagnostics preserve known source kinds but never read canary getters or raw messages',()=>{
 const actual=closedFailure({phase:'follower_recovery',failure:{kind:'ConfirmedNotWritten',cause:'clock',notWritten:'TerminalAbort',message:'PRIVATE_CANARY'}});
 assert.equal(actual.kind,'ConfirmedNotWritten');assert.equal(actual.cause,'clock');assert.equal(actual.notWritten,'TerminalAbort');assert.ok(!JSON.stringify(actual).includes('PRIVATE_CANARY'));
 let read=false;const hostile={get failure(){read=true;throw Error('PRIVATE_CANARY')}};assert.doesNotThrow(()=>closedFailure(hostile));assert.equal(read,false);
 assert.equal(closedFailure({phase:'PRIVATE_CANARY',failure:{kind:'PRIVATE_CANARY',cause:'PRIVATE_CANARY'}}).phase,'unknown');
});
test('public sender fixture builds valid owned output and disjoint decoy capacity without receiver secret inputs',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='publicOutputFixture');assert.ok(node);
 assert.equal(node.parameters.length,2);const references=[];const visit=n=>{if(ts.isPropertyAccessExpression(n))references.push(n.name.text);ts.forEachChild(n,visit)};visit(node);
 assert.ok(!references.some(name=>['privateSpendKey','privateViewKey','seed','mnemonic'].includes(name)));
 const {ed25519}=require('@noble/curves/ed25519'),{bytesToHex,concatBytes}=require('@noble/hashes/utils'),{keccak_256}=require('@noble/hashes/sha3');
 const L=ed25519.CURVE.n,G=ed25519.ExtendedPoint.BASE,le=bytes=>{let n=0n;for(let i=bytes.length-1;i>=0;i--)n=n*256n+BigInt(bytes[i]);return n},hs=bytes=>le(keccak_256(bytes))%L;
 let draws=0;const random={getRandomValues(bytes){bytes.fill(++draws+16);return bytes}};
 const js=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const build=new Function('ed25519','crypto','concatBytes','keccak_256',js+';return publicOutputFixture')(ed25519,random,concatBytes,keccak_256);
 const actual=build(G.multiply(11n).toHex(),G.multiply(7n).toHex()),real=actual.unspent.outputs[0],r=le(new Uint8Array(64).fill(17))%L;
 assert.equal(real.tx_pub_key,G.multiply(r).toHex());const shared=hs(concatBytes(ed25519.ExtendedPoint.fromHex(real.tx_pub_key).multiply(56n).toRawBytes(),new Uint8Array([0])));
 assert.equal(real.public_key,G.multiply(11n).add(G.multiply(shared)).toHex());
 const pool=actual.random.amount_outs.flatMap(group=>group.outputs);assert.ok(pool.length>=21);assert.equal(new Set(pool.map(row=>row.global_index)).size,pool.length);assert.ok(pool.every(row=>row.global_index!==real.global_index));
 for(const row of pool){assert.ok(ed25519.ExtendedPoint.fromHex(row.public_key).isTorsionFree());assert.notEqual(row.global_index,real.global_index)}
 assert.equal(actual.unspent.per_byte_fee,1);assert.equal(actual.unspent.fee_mask,1);assert.ok(BigInt(real.amount)>50000000000n+1000000000n);
});

test('fixed source artifact pins refuse every mismatched role or wallet identity',()=>{
 assert.doesNotThrow(()=>assertArtifactPins({...ARTIFACT_PINS}));for(const key of Object.keys(ARTIFACT_PINS))assert.throws(()=>assertArtifactPins({...ARTIFACT_PINS,[key]:'0'.repeat(64)}));
});


test('actual leader offer targets stock public discovery accepted by the product follower',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='leaderOffer');assert.ok(node);
 const policy=await readFile(new URL('../../extension/src/popup/native-swap-policy.ts',import.meta.url),'utf8'),policyTree=ts.createSourceFile('policy.ts',policy,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);let recipient;
 for(const statement of policyTree.statements)if(ts.isVariableStatement(statement))for(const d of statement.declarationList.declarations)if(d.name.getText(policyTree)==='NATIVE_SWAP_DISCOVERY_RECIPIENT')recipient=d.initializer?.text;
 const {createHash}=await import('node:crypto');assert.equal(createHash('sha256').update(Buffer.from(recipient,'hex')).digest('hex'),'69ee2a567fe7a218171d54b1d90046b9dea0796adfefc172351584eabee1a6bc');
 let observed;const child={async prepareOffer(){},async publish(stage){assert.equal(stage,'offer')}};
 const js=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace('export async function','async function').replaceAll('import(', 'load(');
 const invoke=new Function('NATIVE_SWAP_DISCOVERY_RECIPIENT','load','approved','check','proposal',`let role='leader',maker,phase,relayUrl,creation={},qualificationLife=new AbortController();${js};return leaderOffer`)(recipient,async path=>path.endsWith('/native-swap-policy')?{NATIVE_SWAP_DISCOVERY_RECIPIENT:recipient}:{createSyntheticFollowerFundingQualificationMaker:async(_creation,_proposal,_relays,value)=>{observed=value;return child}},async value=>value,(v)=>assert.ok(v),()=>({}));
 assert.deepEqual(await invoke('ws://127.0.0.1:9000/relay'),{published:true});assert.equal(observed,recipient);
});


test('actual product follower creation uses the stage approval control before recovery configuration',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='followerConnect');assert.ok(node);const controls=[];
 const child={observe:()=>({validUntil:String(Math.floor(Date.now()/1000)+172800)}),configureRecovery:async()=>{},prepareConnectOnce:async()=>({wire:new Uint8Array([9])})};
 const js=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace('export async function','async function').replaceAll('import(', 'load(');
 const invoke=new Function('load','approved','check',`let role='follower',follower,phase;${js};return followerConnect`)(async()=>({createInitialActiveOwnedFollower:async()=>child}),async (work,control='protocol-stage-confirm')=>{controls.push(control);return work},value=>assert.ok(value));
 assert.deepEqual(await invoke([7]),[9]);assert.equal(controls[0],'protocol-stage-confirm');
});


test('actual wallet initialization establishes module provenance before constructing custody',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='initializeRole');assert.ok(node);const events=[],stop={};
 const artifact=new Uint8Array([0,97,115,109]).buffer;
 const js=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace('export async function','async function').replaceAll('import(', 'load(');
 const invoke=new Function('initializeWithArtifactDigest','initialize','load','check','memoryChrome','fetch','generateMnemonicPhrase',`let wallet,role,password,epoch;${js};return initializeRole`)(async bytes=>{assert.equal(bytes,artifact);events.push('tracked')},async()=>events.push('legacy'),async()=>({walletKeystore:{async createWallet(){events.push('custody');throw stop}},storage:{}}),value=>assert.ok(value),()=>{},async()=>({ok:true,arrayBuffer:async()=>artifact}),()=> 'disposable');
 await assert.rejects(invoke({role:'follower',password:'11'.repeat(32),epoch:1}),error=>error===stop);assert.deepEqual(events,['tracked','custody']);
});


test('actual leader fixture does not fund while preparing recovery and requires a separately verified saved file',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const capsule=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='leaderCapsule'),fund=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='leaderFund');assert.ok(capsule&&fund);
 const calls=node=>{const names=[];const walk=n=>{if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression))names.push(n.expression.name.text);ts.forEachChild(n,walk)};walk(node);return names};
 assert.ok(calls(capsule).includes('registerWowWatch'));assert.ok(!calls(capsule).includes('fundLock'));assert.ok(calls(fund).includes('fundLock'));
 const runner=await readFile(new URL('./basicswap-native-follower-wallet.mjs',import.meta.url),'utf8'),runnerTree=ts.createSourceFile('runner.mjs',runner,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let ordered=[];
 const walk=n=>{if(ts.isCallExpression(n)&&n.expression.getText(runnerTree)==='perform'&&ts.isStringLiteral(n.arguments[1]))ordered.push(n.arguments[1].text);else if(ts.isCallExpression(n)&&n.expression.getText(runnerTree)==='savedFile')ordered.push('savedFile');ts.forEachChild(n,walk)};walk(runnerTree);
 const prepared=ordered.indexOf('leaderCapsule'),funded=ordered.indexOf('leaderFund');assert.ok(prepared>=0&&funded>prepared);assert.ok(ordered.slice(prepared+1,funded).includes('savedFile'));
});


test('fresh funding configuration projection preserves the reader and admits only the fixed public artifact tuple',async()=>{
 const source=await readFile(new URL('../../core/src/internal/native-leader-funding-qualification.ts',import.meta.url),'utf8');
 const config={schema:1,purpose:'synthetic-native-follower-funding',origin:'http://127.0.0.1:9000',clientSourceCommit40:'a'.repeat(40),nativeSourceDigest32:'ac9a89e436bafc74a48779378990fd2596b0eb1ff28393f26dfc36e89d32bb52',productWasmDigest32:ARTIFACT_PINS.productWasm,productGlueDigest32:ARTIFACT_PINS.productJavaScript,walletWasmDigest32:ARTIFACT_PINS.walletWasm};
 const actual=activateFundingQualificationSource(source,config),{start,end}=actual.provenance;
 const suffix=source.slice(end);assert.equal(actual.source.slice(0,start)+'null'+actual.source.slice(actual.source.length-suffix.length),source);
 assert.throws(()=>activateFundingQualificationSource(actual.source,config));
 for(const bad of [{...config,purpose:'synthetic-native-leader-postsign'},{...config,origin:'https://external.invalid'},{...config,productWasmDigest32:'1'.repeat(64)},{...config,approved:true}])assert.throws(()=>activateFundingQualificationSource(source,bad));
});

test('actual leader initialization mints fresh branded custody before any backend profile writes',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='initializeRole');assert.ok(node);
 const events=[],stop={},artifact=new Uint8Array([0,97,115,109]).buffer;
 const js=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace('export async function','async function').replaceAll('import(', 'load(');
 const invoke=new Function('initializeWithArtifactDigest','load','check','memoryChrome','fetch','generateMnemonicPhrase',`let wallet,role,password,epoch,creation,qualificationLife=new AbortController();${js};return initializeRole`)(async()=>events.push('tracked'),async()=>({walletKeystore:{async createWallet(){events.push('ordinary');throw stop},async createSyntheticLeaderQualification(){events.push('fresh-branded');throw stop}},storage:{}}),value=>assert.ok(value),()=>{},async()=>({ok:true,arrayBuffer:async()=>artifact}),()=> 'disposable');
 await assert.rejects(invoke({role:'leader',password:'11'.repeat(32),epoch:1}),error=>error===stop);assert.deepEqual(events,['tracked','fresh-branded']);
});


test('actual maker settlement fixture handles fee-quote and settlement approval in order',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='approved');assert.ok(node);
 let controls;const capsule=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='leaderCapsule');assert.ok(capsule);const walk=n=>{if(ts.isCallExpression(n)&&n.expression.getText(tree)==='approved'&&n.arguments[0]?.getText(tree).includes('.prepareSettlement(')){assert.ok(ts.isArrayLiteralExpression(n.arguments[1]));controls=n.arguments[1].elements.map(e=>e.text)}ts.forEachChild(n,walk)};walk(capsule);assert.deepEqual(controls,['protocol-stage-confirm','settlement-approve']);
 const events=[],js=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const invoke=new Function('awaitOwnerConsent','button','buttonWaitPassword',js+';return approved;')(async(_work,consent)=>consent(new AbortController().signal),async control=>events.push(control),async()=>events.push('password'));
 assert.equal(await invoke(Promise.resolve(7),controls),7);assert.deepEqual(events,['protocol-stage-confirm','password','settlement-approve','password']);
});


test('the genuine fresh maker retains the closed installer branch while the follower projects its ordinary installer',async()=>{
 const path='packages/core/src/payments/utxo-spend-ledger.ts',source=await readFile(new URL('../../../'+path,import.meta.url),'utf8');
 const maker=projectFixtureRoleSource('leader',source,path,'LTC_SPEND_LEDGER_INSTALLATION_ENABLED'),follower=projectFixtureRoleSource('follower',source,path,'LTC_SPEND_LEDGER_INSTALLATION_ENABLED');
 assert.equal(maker.provenance.projectedSha256,createHash('sha256').update(maker.source).digest('hex'));
 assert.equal(maker.source.slice(0,maker.provenance.start)+source.slice(maker.provenance.start,maker.provenance.end)+maker.source.slice(maker.provenance.start+5),source);
 const flag=text=>{const tree=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);let kind;const walk=n=>{if(ts.isVariableDeclaration(n)&&n.name.getText(tree)==='LTC_SPEND_LEDGER_INSTALLATION_ENABLED')kind=n.initializer.kind;ts.forEachChild(n,walk)};walk(tree);return kind};
 assert.equal(flag(maker.source),ts.SyntaxKind.FalseKeyword);assert.equal(flag(follower.source),ts.SyntaxKind.TrueKeyword);
 assert.throws(()=>projectFixtureRoleSource('caller',source,path,'LTC_SPEND_LEDGER_INSTALLATION_ENABLED'));
});


test('actual maker refusal projection preserves closed source details and never evaluates getters or payloads',()=>{
 assert.equal(normalizedFixtureFailure({cause:'operation',detail:{sourceCause:'storage',storageKind:'ConfirmedNotWritten',message:'PRIVATE_CANARY'}},boundedOwnerRefusal).cause,'storage');
 let read=false;const hostile={cause:'operation',get detail(){read=true;throw Error('PRIVATE_CANARY')}};
 assert.equal(normalizedFixtureFailure(hostile,boundedOwnerRefusal).cause,'operation');assert.equal(read,false);
 const refused=normalizedFixtureFailure({cause:'operation',detail:{sourceCause:'PRIVATE_CANARY',storageKind:'PRIVATE_CANARY'}},boundedOwnerRefusal);assert.equal(refused.cause,'operation');assert.ok(!JSON.stringify(refused).includes('PRIVATE_CANARY'));
});


test('actual wallet gate observation preserves the receiver, arguments and original refusal',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='observeWalletGate');assert.ok(node);
 const js=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,make=new Function('gate','cost',`let phase,walletFailure;${js};observeWalletGate(gate);return {failure:()=>walletFailure,phase:()=>phase};`);
 const sentinel={},args=[{},{},{}];let calls=0;const gate={async reserveFollower(...actual){assert.equal(this,gate);assert.deepEqual(actual,args);calls++;throw sentinel},prepareFollowerAndSignExact(...actual){assert.equal(this,gate);assert.deepEqual(actual,args);calls++;throw sentinel}},observed=make(gate,()=>{});
 await assert.rejects(gate.reserveFollower(...args),error=>error===sentinel);assert.equal(observed.failure(),sentinel);assert.equal(observed.phase(),'follower_reserve_refused');
 assert.throws(()=>gate.prepareFollowerAndSignExact(...args),error=>error===sentinel);assert.equal(observed.phase(),'follower_sign_refused');assert.equal(calls,2);
});


test('the decoy fixture matches the actual namespaced API oversampling request',async()=>{
 const apiSource=await readFile(new URL('../../core/src/api/wallet-lws.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('wallet-lws.ts',apiSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);let method;
 const find=node=>{if(ts.isMethodDeclaration(node)&&node.name?.getText(tree)==='getRandomOuts')method=node;ts.forEachChild(node,find)};find(tree);assert.ok(method);
 let request;const client={getWalletApiStyle:()=> 'namespaced',async request(_path,options){request=JSON.parse(options.body);return {data:{amount_outs:[]},status:200}}};
 const js=ts.transpileModule('const owner={'+method.getText(tree)+'};',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,invoke=new Function('client','lwsPath','boundedTransport',js+';return owner.getRandomOuts;')(client,()=>'/fixture',()=>({}));
 await invoke('wow',42,{});assert.equal(request.count,21);assert.deepEqual(request.amounts,['0','0']);
 const fixture=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),fixtureTree=ts.createSourceFile('fixture.ts',fixture,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),node=fixtureTree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='publicOutputFixture');
 const {ed25519}=require('@noble/curves/ed25519'),{concatBytes}=require('@noble/hashes/utils'),{keccak_256}=require('@noble/hashes/sha3');let draws=0;
 const create=new Function('ed25519','crypto','concatBytes','keccak_256',ts.transpileModule(node.getText(fixtureTree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+';return publicOutputFixture;')(ed25519,{getRandomValues(bytes){bytes.fill(++draws+16);return bytes}},concatBytes,keccak_256);
 const G=ed25519.ExtendedPoint.BASE,actual=create(G.multiply(11n).toHex(),G.multiply(7n).toHex());assert.equal(actual.random.amount_outs.length,request.amounts.length);assert.ok(actual.random.amount_outs.every((group,index)=>group.amount===request.amounts[index]&&group.outputs.length===request.count));
});


test('runtime cost observation permits only fixed labels and bounded numeric fields',()=>{
 const actual=closedCosts({fundingCurrent:{calls:3,totalMs:10,maxMs:5,message:'PRIVATE_CANARY'},fundingMetadata:{calls:2,totalMs:8,maxMs:4},PRIVATE_CANARY:{calls:1,totalMs:1,maxMs:1}});assert.deepEqual(actual,{fundingCurrent:{calls:3,totalMs:10,maxMs:5},fundingMetadata:{calls:2,totalMs:8,maxMs:4}});
 let read=false;assert.deepEqual(closedCosts({get metadata(){read=true;throw Error('PRIVATE_CANARY')}}),{});assert.equal(read,false);assert.ok(!JSON.stringify(actual).includes('PRIVATE_CANARY'));
});


test('runtime popup modules load after the fixture platform has been installed',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 for(const statement of tree.statements)if(ts.isImportDeclaration(statement)&&!statement.importClause?.isTypeOnly){const path=statement.moduleSpecifier.text;assert.ok(!path.includes('/extension/src/popup/'),'A runtime popup import constructs platform custody before initialization.');}
});

test('the fixed economic workload admits actual recovery and exact public-deposit fixture exports',async()=>{
 const {admitEconomicExports,ECONOMIC_CASES}=await import('./basicswap-native-follower-wallet.mjs');
 assert.ok(ECONOMIC_CASES.includes('follower-economic-live'));assert.ok(ECONOMIC_CASES.includes('follower-economic-cold'));assert.ok(Object.isFrozen(ECONOMIC_CASES));
 const product=['platformfollowerrecovery_restore','platformfollowerrecovery_previewAction','platformfollowerrecovery_observeClaimCredit','platformfollowerrecovery_observeDeposit','platformfollowerrecovery_prepareClaim','platformfollowerrecovery_dispatchPreparedRecovery'];
 const fixture=['platformleadersettlement_fixtureWowTransactionEvidence','platformleadersettlement_admitObservedWowDeposit','platformleadersettlement_releaseCachedMsg5','platformleadersettlement_observeClaimAndPrepareWowSweep','platformleadersettlement_dispatchPreparedRecovery'];
 assert.doesNotThrow(()=>admitEconomicExports(product,fixture));for(const name of product)assert.throws(()=>admitEconomicExports(product.filter(value=>value!==name),fixture));for(const name of fixture)assert.throws(()=>admitEconomicExports(product,fixture.filter(value=>value!==name)));
});
test('the actual exact-deposit installer preserves public wire bytes and refuses a substituted source before control',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='leaderExactWowSource');assert.ok(node);
 const js=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace('export async function','async function');const {bytesToHex}=require('@noble/hashes/utils');
 const wire=new Uint8Array([8,6,7,5,3,0,9]),events=[];let substitute=false;
 // Inject the closed public model without installing a product selector.
 const actual=new Function('check','bytesToHex','control','events','substitute',`let role='leader',nativeCase={fixtureWowTransactionEvidence(raw,ring){events.push({raw:[...raw],ring});return new TextEncoder().encode(JSON.stringify({transaction:'1'.repeat(64),transaction_blob:substitute()?'00':bytesToHex(raw)}));}};${js};return leaderExactWowSource;`)((value)=>assert.ok(value),bytesToHex,async value=>events.push({control:value}),events,()=>substitute);
 assert.equal((await actual([...wire],true)).transaction32,'1'.repeat(64));assert.deepEqual(events[0],{raw:[...wire],ring:true});assert.equal(events[1].control.wow.transaction_blob,bytesToHex(wire));substitute=true;await assert.rejects(actual([...wire]));assert.equal(events.filter(row=>row.control).length,1);
});
test('the bad-release owner exercises actual native preparation, requires rejection and closes the old owner',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='followerRejectBadRelease');assert.ok(node);
 const js=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace('export async function','async function');let supplied,closed=0;
 const valid={id:'2'.repeat(64),sig:'3'.repeat(128)},follower={async prepareClaim(raw){supplied=JSON.parse(new TextDecoder().decode(raw));throw Error('Native authentication refused');},async close(){closed++;}};
 const invoke=new Function('follower','approved','check',`let phase;${js};return followerRejectBadRelease;`)(follower,async value=>value,value=>assert.ok(value));
 assert.deepEqual(await invoke([...new TextEncoder().encode(JSON.stringify(valid))]),{refused:true});assert.equal(supplied.id,valid.id);assert.notEqual(supplied.sig,valid.sig);assert.equal(closed,1);
 follower.prepareClaim=async()=>{};await assert.rejects(invoke([...new TextEncoder().encode(JSON.stringify(valid))]));
});
test('economic evidence admits only the selected same-origin WOW route and rejects foreign sources',()=>{
 const origin='http://127.0.0.1:9000';assert.equal(allowedRequest(origin+'/api/v1/wallet/lws/wow_evidence',origin),true);
 assert.equal(allowedRequest('https://outside.invalid/api/v1/wallet/lws/wow_evidence',origin),false);
});

test('refused duplicate economic POSTs remain counted in the actual arrival owner',async()=>{
 const {recordEconomicArrival}=await import('./basicswap-native-follower-wallet.mjs');
 for(const [kind,key]of [['claim','claimPosts'],['wow-sweep','wowSweepPosts']]){const state={claimPosts:0,wowSweepPosts:0};recordEconomicArrival(state,kind);assert.equal(state[key],1);assert.throws(()=>recordEconomicArrival(state,kind));assert.equal(state[key],2);}
 const state={claimPosts:0,wowSweepPosts:0};assert.throws(()=>recordEconomicArrival(state,'fund-wow'));assert.equal(state.claimPosts,0);assert.equal(state.wowSweepPosts,0);
});


test('the native submit fixture uses the acknowledgement accepted by the actual namespaced SDK',async()=>{
 const {tsImport}=require('tsx/esm/api');
 const {createWalletLwsMethods}=await tsImport(new URL('../../core/src/api/wallet-lws.ts',import.meta.url).href,import.meta.url);
 let posts=0;
 const client={getWalletApiStyle:()=> 'namespaced',async request(){posts++;return {data:namespacedSubmitAck(),status:200}}};
 const result=await createWalletLwsMethods(client).submitLwsTx('wow','deadbeef');
 assert.equal(result.error,undefined);assert.equal(result.data.success,true);assert.equal(result.data.status,'OK');assert.equal(posts,1);
 client.request=async()=>({data:{success:true,status:'OK'},status:200});
 const legacy=await createWalletLwsMethods(client).submitLwsTx('wow','deadbeef');assert.ok(legacy.error);assert.equal(legacy.data,undefined);
});


test('actual saved-file flow joins the reopen terminal before verification despite an already pending view',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const names=new Set(['startFileInteraction','finishFileInteraction']),body=tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.has(n.name?.text)).map(n=>n.getText(tree).replace(/^export /,'')).join('\n');
 const fixture=new Function('check',ts.transpileModule('let fileInteraction,phase;'+body+';return {startFileInteraction,finishFileInteraction}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)((v)=>assert.ok(v));
 const runner=await readFile(new URL('./basicswap-native-follower-wallet.mjs',import.meta.url),'utf8'),ast=ts.createSourceFile('runner.mjs',runner,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let saved;
 const visit=n=>{if(ts.isFunctionDeclaration(n)&&n.name?.text==='savedFile')saved=n;ts.forEachChild(n,visit)};visit(ast);assert.ok(saved);
 let release;const held=new Promise(yes=>release=yes);let reopen=false,verified=false,viewPending=false,reads=0;
 const page={waitForEvent:async name=>name==='download'?{saveAs:async()=>{}}:{setFiles:async()=>{viewPending=true}},locator:id=>({click:async()=>{if(id==='#qualification-file-save')fixture.startFileInteraction(async()=>{});else{reopen=true;fixture.startFileInteraction(()=>held)}}}),waitForFunction:async()=>assert.equal(viewPending,true)};
 const perform=async(_page,name)=>{if(name==='finishFileInteraction')return fixture.finishFileInteraction();if(name==='verifyFile')verified=true};
 const run=new Function('perform','join','lstat','chmod','readFile','hash','assert','admitEncryptedBackupSize','MAX_NATIVE_SETTLEMENT_BACKUP_BYTES',saved.getText(ast)+';return savedFile')(perform,(_a,b)=>'/synthetic/'+b,async()=>{if(reads++===0)throw Object.assign(new Error('absent'),{code:'ENOENT'});return {isFile:()=>true,isSymbolicLink:()=>false,size:40}},async()=>{},async()=>new Uint8Array(40),()=> 'digest',assert,admitEncryptedBackupSize,MAX_NATIVE_SETTLEMENT_BACKUP_BYTES);
 const pending=run(page,'/synthetic','encrypted');let rejected=false,primary;void pending.catch(error=>{rejected=true;primary=error});
 try{const end=performance.now()+1000;while(!reopen){if(rejected)throw primary;assert.ok(performance.now()<end,'Reopen was never reached');await new Promise(yes=>setImmediate(yes))}await new Promise(yes=>setImmediate(yes));assert.equal(viewPending,true);assert.equal(verified,false);}
 finally{release();await pending;}assert.equal(verified,true);
});


test('cold native refusals retain only source-vocabulary own fields without invoking getters',()=>{
 const allowed=new Set(['follower original association differs']);
 for(const error of [{kind:'Refused',cause:'follower original association differs'},{nativeKind:'Refused',nativeCause:'follower original association differs'}])assert.deepEqual(closedNativeRefusal(error,allowed),{nativeKind:'Refused',nativeCause:'follower original association differs'});
 let read=false;assert.deepEqual(closedNativeRefusal({get cause(){read=true;throw Error('PRIVATE_CANARY')},kind:'Refused'},allowed),{});assert.equal(read,false);
 assert.deepEqual(closedNativeRefusal({kind:'Refused',cause:'PRIVATE_CANARY'},allowed),{});
});
test('cold native construction is observed only after the actual restore returns and preserves its values',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='observeColdRestore');assert.ok(node);
 const code=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const make=new Function('let phase,coldNativeConstructed=false;'+code+';return {observeColdRestore,constructed:()=>coldNativeConstructed,phase:()=>phase}');
 const f=make(),sentinel={},capability={},Recovery={restore:async function(value){assert.equal(this,Recovery);assert.equal(value,capability);return sentinel}};f.observeColdRestore(Recovery);assert.equal(f.constructed(),false);assert.equal(await Recovery.restore(capability),sentinel);assert.equal(f.constructed(),true);
 const g=make(),error={},rejected={restore:async()=>{throw error}};g.observeColdRestore(rejected);await assert.rejects(rejected.restore(),x=>x===error);assert.equal(g.constructed(),false);assert.equal(g.phase(),'cold_native_restore_refused');
});


test('portable workload projects only the exact admitted follower tuple and leaves shipping closed',async()=>{
 const path='packages/core/src/internal/portable-follower-import-source.ts',source=await readFile(new URL('../../../'+path,import.meta.url),'utf8');
 const facts={sourceCommit40:'5e430b552f2e0199803ef516a1668b040f05d976',nativeInputsDigest32:'ac9a89e436bafc74a48779378990fd2596b0eb1ff28393f26dfc36e89d32bb52',productWasmDigest32:ARTIFACT_PINS.productWasm,productGlueDigest32:ARTIFACT_PINS.productJavaScript,walletWasmDigest32:ARTIFACT_PINS.walletWasm,algorithmId:'BasicSwap/LTC-WOW/follower-recovery/v1'};
 const actual=activatePortableFixtureSource(source,facts);assert.equal(actual.provenance.syntheticOnly,true);assert.equal(actual.provenance.path,path);
 assert.equal(actual.source.slice(0,actual.provenance.start)+'null'+actual.source.slice(actual.provenance.start+('Object.freeze('+JSON.stringify(facts)+')').length),source);
 for(const key of Object.keys(facts))assert.throws(()=>activatePortableFixtureSource(source,{...facts,[key]:'0'.repeat(64)}));
 assert.throws(()=>activatePortableFixtureSource(actual.source,facts));assert.ok(PORTABLE_CASES.includes('follower-economic-portable'));
});

test('portable fixture storage reads an empty host without creating state and survives new adapters',async()=>{
 const path=new URL('../fixtures/portable-chrome-storage.ts',import.meta.url),source=await readFile(path,'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const exports={};new Function('exports',js)(exports);const make=exports.portableChromeStorage;
 const rows=new Map(),host={getItem:key=>rows.get(key)??null,setItem:(key,value)=>rows.set(key,value)},changes=[];
 const first=make(host,keys=>changes.push(keys));assert.deepEqual(await first.area.get(null),{});assert.equal(rows.size,0);
 await first.area.set({ciphertext:'PUBLIC_ENCRYPTED_FIXTURE',missing:undefined,empty:null,__proto__:null});
 const second=make(host);const values=await second.area.get(null);assert.equal(values.ciphertext,'PUBLIC_ENCRYPTED_FIXTURE');assert.ok(Object.hasOwn(values,'missing'));assert.equal(values.missing,undefined);assert.equal(values.empty,null);
 assert.deepEqual(await second.area.get({absent:9}),{absent:9});await second.area.remove(['ciphertext','missing']);assert.deepEqual(await first.area.get(null),{empty:null});assert.ok(changes.some(keys=>keys.includes('ciphertext')));
 const broken=make({getItem:()=>null,setItem(){}});await assert.rejects(broken.area.set({value:1}));
});

test('portable target initializer mounts the actual reviewed UI and cannot bootstrap an ordinary wallet',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const init=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='initializePortableFollower');assert.ok(init);
 const calls=[],imports=[];const visit=node=>{if(ts.isCallExpression(node)){calls.push(node.expression.getText(tree));if(node.expression.kind===ts.SyntaxKind.ImportKeyword&&ts.isStringLiteral(node.arguments[0]))imports.push(node.arguments[0].text);}ts.forEachChild(node,visit)};visit(init);
 assert.ok(imports.includes('../../extension/src/popup/portable-follower-recovery-entry'));assert.ok(calls.includes('render'));
 for(const forbidden of ['createWallet','unlock','installLtcSpendLedger','installWowSpendLedger','restoreFollowerRecovery','restorePortableFollowerRecovery','reopenPortableFollowerRecovery'])assert.ok(!calls.some(name=>name.endsWith('.'+forbidden)));
 const runner=await readFile(new URL('./basicswap-native-follower-wallet.mjs',import.meta.url),'utf8');assert.ok(!runner.includes('navigator.indexedDB='));
});


test('capture diagnostics preserve original expressions, receivers and every surrounding source byte',async()=>{
 const path='packages/core/src/swaps/basicswap/protocol-bridge-host.ts',source=await readFile(new URL('../../../'+path,import.meta.url),'utf8');const actual=observePortableCaptureSource(source);
 assert.equal(actual.provenance.authorityChange,false);assert.equal(actual.provenance.syntheticOnly,true);
 // Reparse the projection and recover each comma-expression's exact original right side.
 const tree=ts.createSourceFile('observed.ts',actual.source,ts.ScriptTarget.Latest,true),edits=[];const visit=node=>{if(ts.isParenthesizedExpression(node)&&ts.isBinaryExpression(node.expression)&&node.expression.operatorToken.kind===ts.SyntaxKind.CommaToken&&ts.isCallExpression(node.expression.left)&&node.expression.left.expression.getText(tree)==='globalThis.followerFixture.observeCapturePhase')edits.push({start:node.getStart(tree),end:node.end,text:node.expression.right.getText(tree)});ts.forEachChild(node,visit)};visit(tree);
 let original=actual.source;for(const edit of edits.sort((a,b)=>b.start-a.start))original=original.slice(0,edit.start)+edit.text+original.slice(edit.end);assert.equal(original,source);assert.ok(CAPTURE_PHASES.includes('portable_capture_outbox'));
});


test('saved v2 archives use the source-owned product capacity instead of the old fixture cap',async()=>{
 const {MAX_NATIVE_SETTLEMENT_BACKUP_BYTES:limit}=await import('../../core/src/swaps/basicswap/settlement-backup-format.ts');
 assert.doesNotThrow(()=>admitEncryptedBackupSize(8*1024*1024+1));assert.equal(admitEncryptedBackupSize(limit),limit);
 for(const value of [limit+1,39,NaN,Infinity,1.5,-1])assert.throws(()=>admitEncryptedBackupSize(value));
});


test('native-error-only workload uses the exact bad-release path and forbids redemption POSTs',async()=>{
 const state={claimPosts:0,wowSweepPosts:0,fundingPosts:1,wowPosts:1},calls=[],cipher={rows:['PUBLIC_CIPHERTEXT_DIGEST']};
 const perform=async(_page,name,args)=>{calls.push(name);if(name==='followerRejectBadRelease'){assert.deepEqual(args,[1,2]);return {refused:true};}if(name==='protocolCiphertextFacts')return cipher;if(name==='nativeErrorFacts')return {calls:1,refusals:1};return {installed:true};};
 const result=await exerciseNativeErrorRetirement(perform,{},[1,2],state);assert.equal(result.stoppedBeforeRedemption,true);assert.ok(calls.includes('followerRejectBadRelease'));assert.ok(!calls.some(name=>['followerClaim','leaderRedeem','coldDispatchClaim','portableApproveAction'].includes(name)));
 await assert.rejects(exerciseNativeErrorRetirement(async(...args)=>{const value=await perform(...args);if(args[1]==='followerRejectBadRelease')state.claimPosts++;return value;},{},[1,2],state));
 assert.ok(NATIVE_ERROR_CASES.includes('follower-native-error-retirement'));
});

test('native failure observation preserves actual receiver, arguments and falsy rejection',async()=>{
 const source=await readFile(new URL('../fixtures/native-follower-wallet.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),names=new Set(['observeNativeErrorResult','observedNativeErrorCall','nativeErrorFacts']);
 const body=tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&names.has(node.name?.text)).map(node=>node.getText(tree).replace(/^export /,'')).join('\n');
 const js=ts.transpileModule('let nativeErrorObservationInstalled=true,nativeErrorCalls=0,nativeErrorRefusals=0,nativeErrorCaught=false,nativeErrorPrimary;'+body+';return {call:observedNativeErrorCall,facts:nativeErrorFacts}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const fixture=new Function('check',js)(value=>assert.ok(value)),receiver={},argument={public:true};let observedThis,observedArg;
 const failed=function(value){observedThis=this;observedArg=value;throw null;};let caught=false;
 try{fixture.call(failed,receiver,[argument]);}catch(error){caught=true;assert.equal(error,null);}assert.equal(caught,true);assert.equal(observedThis===receiver,true);assert.equal(observedArg===argument,true);
 await assert.rejects(fixture.call(()=>Promise.reject(0),receiver,[]),value=>value===0);const facts=fixture.facts();assert.equal(facts.calls,2);assert.equal(facts.refusals,2);assert.ok(!JSON.stringify(facts).includes('public'));
});


test('synthetic native instrumentation delegates return values and preserves refusal',async()=>{
 const source=`export class PlatformOwnedFollower {close(){return 1} free(){return 2}}
 export class PlatformFollowerRecoveryIssued {free(){return 3}}
 export class PlatformFollowerRecovery {static restore(){return Promise.resolve(4)} close(){return 5} free(){return 6} fundingCurrent(){return 7} fundingMetadata(){return 8} metadata(){return 9} previewAction(){throw Error("synthetic failure")} prepareClaim(){return 10}}`;
 const projected=instrumentFollowerFixtureModule(source);assert.notEqual(projected,source);let calls=0;
 globalThis.__smirkFollowerFixtureInvoke=(_owner,_name,method,receiver,args)=>{calls++;return Reflect.apply(method,receiver,args)};
 try{const product=await import('data:text/javascript;base64,'+Buffer.from(projected).toString('base64'));
  const actor=new product.PlatformFollowerRecovery();assert.equal(actor.metadata(),9);assert.throws(()=>actor.previewAction(),/synthetic failure/);assert.equal(await product.PlatformFollowerRecovery.restore(),4);assert.equal(calls,3);
 }finally{delete globalThis.__smirkFollowerFixtureInvoke;}
});


test('forward follower source projections remain bounded to synthetic loopback and leave input source unchanged',async()=>{
 const {readFile}=await import('node:fs/promises');
 const policy=await readFile(new URL('../../core/src/internal/native-ordinary-follower-admission.ts',import.meta.url),'utf8');
 const facts={nativeInputsDigest32:'12'.repeat(32),productWasmDigest32:'23'.repeat(32),productGlueDigest32:'34'.repeat(32),walletWasmDigest32:'45'.repeat(32)};
 const projected=projectFollowerFixtureAdmission(policy,facts);assert(projected.provenance.syntheticOnly);assert.notEqual(projected.source,policy);
 assert.equal(await readFile(new URL('../../core/src/internal/native-ordinary-follower-admission.ts',import.meta.url),'utf8'),policy);
 const host=await readFile(new URL('../../core/src/swaps/basicswap/protocol-bridge-host.ts',import.meta.url),'utf8');
 const result=projectFollowerFixtureRuntime(host,'protocol-bridge-host.ts','http://127.0.0.1:9080');assert(result.provenance.syntheticOnly);assert.notEqual(result.source,host);
 assert.throws(()=>projectFollowerFixtureRuntime(host,'protocol-bridge-host.ts','https://example.invalid'));
 assert.throws(()=>projectFollowerFixtureRuntime(host,'unrelated.ts','http://127.0.0.1:9080'));
});


test('synthetic LTC projection names absent requested recovery roles without fabricating transactions',async()=>{
 const {requestedLtcEvidence}=await import('./basicswap-native-follower-wallet.mjs');
 const source={schema_version:1,claim:{transaction:'PUBLIC_DUMMY_AUTHENTICATED_CLAIM'}};
 const projected=requestedLtcEvidence(source,{refund_spend_txid:'PUBLIC_DUMMY',swipe_txid:'PUBLIC_DUMMY'});
 assert.equal(projected.refund_spend,null);assert.equal(projected.swipe,null);assert.deepEqual(projected.claim,source.claim);assert.equal(Object.hasOwn(source,'refund_spend'),false);
 const present={...source,refund_spend:{transaction:'PUBLIC_DUMMY_REFUND'},swipe:{transaction:'PUBLIC_DUMMY_SWIPE'}};
 assert.deepEqual(requestedLtcEvidence(present,{refund_spend_txid:'PUBLIC_DUMMY'}),present);
 const ordinary=requestedLtcEvidence(present,{});assert.equal(Object.hasOwn(ordinary,'refund_spend'),false);assert.equal(Object.hasOwn(ordinary,'swipe'),false);assert.deepEqual(ordinary.claim,source.claim);
});
