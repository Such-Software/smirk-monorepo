import test from 'node:test';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,readdir,mkdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {createServer} from 'node:http';
import {readMakerEvidence,verifyMakerCompletion,activateMakerIoQualification,listenMakerQualification,makerQualificationOrigin,makerCoordinatorDiagnostic,admit,admitExports,allowedRequest,allowedMakerRelayHandshake,main,chromiumFocusArguments,ownedChromiumEndpoint,withChromiumNativeFocus,createOwnedGroupObserver,chromiumCleanupCause,sameOwnedChromiumProfile,retireChromiumResources,settleOwnedChromium} from './basicswap-native-maker-session.mjs';
const base=join(tmpdir(),'native-maker-guard');
const args=browser=>['--pkg',join(base,'product'),'--peer-pkg',join(base,'peer'),'--wallet-pkg',join(base,'wallet'),'--out',join(base,'new-output'),'--browser',browser];
test('BiDi handshake admission remains exact relay, origin, method and WebSocket semantics',async()=>{
 const origin='http://127.0.0.1:12345',headers={origin,'sec-fetch-mode':'websocket','sec-fetch-site':'same-origin','sec-websocket-version':'13','sec-websocket-key':Buffer.alloc(16).toString('base64')};
 const request=(url=origin+'/relay',method='GET',fields=headers)=>({url:()=>url,method:()=>method,allHeaders:async()=>fields});
 assert.equal(await allowedMakerRelayHandshake(request(),origin),true);
 assert.equal(allowedRequest(origin+'/relay',origin),false,'Ordinary relay HTTP remains refused');
 for(const url of [origin+'/relay?x=1',origin+'/relay#x',origin+'/other','http://127.0.0.1:12346/relay','https://external.invalid/relay'])assert.equal(await allowedMakerRelayHandshake(request(url),origin),false);
 assert.equal(await allowedMakerRelayHandshake(request(undefined,'POST'),origin),false);
 for(const name of Object.keys(headers)){const fields={...headers};delete fields[name];assert.equal(await allowedMakerRelayHandshake(request(undefined,undefined,fields),origin),false);}
 for(const fields of [{...headers,origin:'http://127.0.0.1:12346'},{...headers,'sec-fetch-mode':'navigate'},{...headers,'sec-fetch-site':'cross-site'},{...headers,'sec-websocket-key':'invalid'}])assert.equal(await allowedMakerRelayHandshake(request(undefined,undefined,fields),origin),false);
});
test('admission and clock-boundary guards run without installed build dependencies',async()=>{
 const root=await mkdtemp(join(tmpdir(),'native-maker-no-dependencies-'));
 try{
  for(const file of ['packages/e2e/scripts/basicswap-native-maker-session.mjs','packages/e2e/scripts/basicswap-runner-diagnostics.mjs','packages/e2e/scripts/basicswap-native-firefox-focus.mjs','scripts/basicswap-funded-leader-wasm.mjs','packages/e2e/scripts/basicswap-native-maker-session.test.mjs','packages/e2e/fixtures/native-maker-session.ts']){
   const target=join(root,file);await mkdir(join(target,'..'),{recursive:true});
   await writeFile(target,await readFile(new URL('../../../'+file,import.meta.url)));
  }
  const result=spawnSync(process.execPath,['--input-type=module','--eval',"await import('./packages/e2e/scripts/basicswap-native-maker-session.mjs')"],{cwd:root,env:{PATH:process.env.PATH},encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const guards=spawnSync(process.execPath,['--test','--test-name-pattern=maker proposal|maker diagnostics','packages/e2e/scripts/basicswap-native-maker-session.test.mjs'],{cwd:root,env:{PATH:process.env.PATH},encoding:'utf8'});
  assert.equal(guards.status,0,guards.stdout+guards.stderr);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('all artifact roles and exactly one supported browser must be explicit',()=>{
 for(const browser of ['chromium','firefox']){const result=admit(args(browser),{});assert.equal(result.browser,browser);assert.equal(result.peerPkg,join(base,'peer'));}
 for(const input of [[],args('webkit'),args('chromium').slice(0,8),[...args('chromium'),'--skip'],[...args('chromium'),'--video'],['--pkg','relative',...args('chromium').slice(2)]])assert.throws(()=>admit(input,{}));
 const wrong=args('chromium');wrong[2]='--fixture';assert.throws(()=>admit(wrong,{}));
});
test('normalized independent directories refuse aliases role reuse and output nesting',()=>{
 for(const [index,value] of [[1,base+'/../product'],[3,join(base,'product')],[5,join(base,'peer')],[7,join(base,'wallet','proof')],[7,base],[7,'/'],[7,join(base,'bad\0leaf')]]){
  const changed=args('chromium');changed[index]=value;assert.throws(()=>admit(changed,{}));
 }
});
test('debug and executable overrides cannot alter the owned ephemeral browser',()=>{
 for(const name of ['PWDEBUG','DEBUG','NODE_OPTIONS','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','PLAYWRIGHT_FIREFOX_EXECUTABLE_PATH'])assert.throws(()=>admit(args('chromium'),{[name]:randomUUID()}));
});
test('source evidence and fixture controls are restricted to the exact literal loopback origin',()=>{
 for(const origin of ['http://127.0.0.1:9100','http://[::1]:9100']){
  for(const path of ['/fixture/foreground-away','/fixture/foreground-back','/fixture/focus-target','/fixture/incoming','/fixture/await-listener','/counterparty_core_bg.wasm','/api/v1/wallet/utxo/ltc_evidence'])assert.equal(allowedRequest(origin+path,origin),true);
  for(const value of [origin+'/unknown',origin+'/?query=1',origin+'/#fragment',origin.replace(':9100',':9101')+'/'])assert.equal(allowedRequest(value,origin),false);
 }
 for(const origin of ['https://external.invalid','http://localhost:9100','https://127.0.0.1:9100'])assert.equal(allowedRequest(origin+'/',origin),false);
 const credentialed=new URL('http://127.0.0.1:9100/');credentialed.username=randomUUID();assert.equal(allowedRequest(credentialed.href,'http://127.0.0.1:9100'),false);
});
test('missing malformed or secret-bearing export observations cannot admit either role',()=>{
 for(const names of [null,[],['get_spend_key'],['recovery_pair'],['platformownedjournal_inspectPrivateKey'],[null]]){
  assert.throws(()=>admitExports(names,[]));assert.throws(()=>admitExports([],names));
 }
});
test('existing output is refused without touching artifacts dependencies or caller files',async()=>{
 const out=await mkdtemp(join(tmpdir(),'native-maker-output-')),marker=join(out,'marker');
 try{await writeFile(marker,'Owned output guard marker',{flag:'wx'});const input=args('chromium');input[7]=out;await assert.rejects(main(input,{}),error=>error.code==='EEXIST');assert.equal(await readFile(marker,'utf8'),'Owned output guard marker');}
 finally{await rm(out,{recursive:true,force:true});}
});

test('native-focus launch is confined to its new profile and literal loopback debugging',()=>{
 const profile=join(tmpdir(),'smirk-maker-focus-'+randomUUID());
 const values=chromiumFocusArguments(profile);
 assert.ok(values.includes('--headless'));assert.ok(values.includes('--disable-background-networking'));
 assert.ok(values.includes('--disable-extensions'));assert.ok(values.includes('--remote-debugging-address=127.0.0.1'));
 assert.ok(values.includes('--remote-debugging-port=0'));assert.ok(values.includes('--user-data-dir='+profile));
 assert.ok(!values.some(value=>/remote-allow-origins|ignore-certificate|disable-web-security|proxy-server/.test(value)));
 assert.ok(!values.includes('--remote-debugging-pipe'));
 for(const value of ['/',tmpdir(),profile+'/../foreign','relative',profile+'\0'])assert.throws(()=>chromiumFocusArguments(value));
});
test('owned CDP observations cannot supply foreign endpoints commands or unbounded payloads',()=>{
 assert.equal(ownedChromiumEndpoint('3210\n/devtools/browser/a1b2-c3\n'),'ws://127.0.0.1:3210/devtools/browser/a1b2-c3');
 for(const value of ['',null,'0\n/devtools/browser/a','65536\n/devtools/browser/a','3210\nws://external.invalid/a','3210\n/devtools/browser/a?x','3210\n/devtools/browser/a\nextra','x'.repeat(257)])assert.throws(()=>ownedChromiumEndpoint(value));
});
test('failed launcher setup removes only its new owned private profile and never invokes the case',async()=>{
 const before=new Set(await readdir(tmpdir()));let called=false;
 const cause=new Error('Synthetic installed executable refusal');
 await assert.rejects(withChromiumNativeFocus({executablePath(){
  throw cause;
 }},()=>{called=true;}),error=>error===cause);
 assert.equal(called,false);
 const added=(await readdir(tmpdir())).filter(name=>!before.has(name)&&name.startsWith('smirk-maker-focus-'));
 assert.deepEqual(added,[]);
});

test('failed spawn preserves its cause and retires signal handlers without entering the case',async()=>{
 const before=new Set(await readdir(tmpdir())),signals=['SIGINT','SIGTERM'].map(name=>process.listenerCount(name));let called=false,receipt;
 await assert.rejects(withChromiumNativeFocus({executablePath:()=>join(tmpdir(),'missing-chromium-'+randomUUID())},()=>{called=true;},value=>{receipt=value;}),error=>error.cause?.code==='ENOENT');
 assert.equal(called,false);assert.equal(receipt.process.directChildTerminal,true);assert.equal(receipt.profile.state,'absent');assert.deepEqual(['SIGINT','SIGTERM'].map(name=>process.listenerCount(name)),signals);
 assert.deepEqual((await readdir(tmpdir())).filter(name=>!before.has(name)&&name.startsWith('smirk-maker-focus-')),[]);
});

test('owned cleanup preserves the primary work failure and reports cleanup failure separately',async()=>{
 const primary=new Error('Synthetic work refusal'),secondary=new Error('Synthetic cleanup refusal');let receipt;
 await assert.rejects(settleOwnedChromium(async()=>{throw primary;},async()=>{throw secondary;},async value=>{receipt=value;}),error=>error===primary);
 assert.equal(receipt.primaryWorkFailed,true);assert.equal(receipt.cleanupFailed,true);assert.ok(receipt.attempts.some(row=>row.stage==='cleanup'&&!row.ok));
});
test('cleanup attempts CDP, owned process, disconnect and profile observation despite an earlier refusal',async()=>{
 const called=[];const result=await retireChromiumResources({closeCdp:async()=>{called.push('cdp');throw Object.assign(new Error('Synthetic CDP refusal'),{code:'EPIPE'});},stopOwnedProcess:async()=>{called.push('process');throw Object.assign(new Error('Synthetic group refusal'),{code:'EPERM'});},disconnect:async()=>{called.push('disconnect');return{disconnected:true};},retireProfile:async terminal=>{called.push('profile');assert.equal(terminal,false);return{state:'retained-nonterminal',removalAttempted:false};}},{});
 for(const name of ['cdp','process','disconnect','profile'])assert.ok(called.includes(name));assert.equal(result.receipt.cleanupFailed,true);assert.equal(result.receipt.profile.removalAttempted,false);
 assert.ok(result.receipt.attempts.some(row=>row.cause?.code==='EPERM'));
});
test('recovered CDP refusal cannot erase physical terminal proof or its caught cause',async()=>{
 const result=await retireChromiumResources({closeCdp:async()=>{throw Object.assign(new Error('Synthetic already closed channel'),{code:'EPIPE'});},stopOwnedProcess:async()=>({groupAbsent:true,directChildTerminal:true}),disconnect:async()=>({disconnected:true}),retireProfile:async terminal=>{assert.equal(terminal,true);return{state:'absent'};}},{});
 assert.equal(result.receipt.cleanupFailed,false);assert.ok(result.receipt.attempts.some(row=>row.cause?.code==='EPIPE'));
});
test('unknown direct-child or connection terminal prevents profile deletion and recreated profile fails qualification',async()=>{
 for(const [processState,connection] of [[{groupAbsent:true,directChildTerminal:false},{disconnected:true}],[{groupAbsent:true,directChildTerminal:true},{disconnected:false}]]){
  const result=await retireChromiumResources({closeCdp:async()=>{},stopOwnedProcess:async()=>processState,disconnect:async()=>connection,retireProfile:async terminal=>{assert.equal(terminal,false);return{state:'retained-nonterminal',removalAttempted:false};}},{});assert.equal(result.receipt.cleanupFailed,true);
 }
 const recreated=await retireChromiumResources({closeCdp:async()=>{},stopOwnedProcess:async()=>({groupAbsent:true,directChildTerminal:true}),disconnect:async()=>({disconnected:true}),retireProfile:async()=>({state:'recreated',removalAttempted:true})},{});assert.equal(recreated.receipt.cleanupFailed,true);
});
test('profile removal requires complete exact captured directory identity',()=>{
 const original={directory:true,symbolicLink:false,device:'1',inode:'23',birthNs:'100'};assert.equal(sameOwnedChromiumProfile(original,{...original}),true);
 for(const changed of [{...original,inode:'24'},{...original,birthNs:'101'},{...original,symbolicLink:true},{...original,directory:false},{}])assert.equal(sameOwnedChromiumProfile(original,changed),false);
});
test('cleanup cause retains actual errno and syscall without paths, arguments or arbitrary payload',()=>{
 const opaque=randomUUID(),error=Object.assign(new Error('Failure '+opaque+' --argument='+opaque+' ws://127.0.0.1:19100/private'),{code:'ENOTEMPTY',syscall:'rmdir'}),cause=chromiumCleanupCause('profile-remove',error);
 assert.equal(cause.code,'ENOTEMPTY');assert.equal(cause.syscall,'rmdir');assert.ok(!JSON.stringify(cause).includes(opaque));assert.ok(!JSON.stringify(cause).includes('127.0.0.1'));assert.match(cause.causeDigest,/^[0-9a-f]{64}$/);
});
test('receipt failure cannot replace the original work error or make successful work qualified',async()=>{
 const primary=new Error('Synthetic primary refusal'),cleanup=async()=>({receipt:{cleanupFailed:false},errors:[]}),observer=async()=>{throw Object.assign(new Error('Synthetic receipt refusal'),{code:'EACCES'});};
 await assert.rejects(settleOwnedChromium(async()=>{throw primary;},cleanup,observer),error=>error===primary);
 await assert.rejects(settleOwnedChromium(async()=>true,cleanup,observer));
});

test('fresh process observation after disconnect controls deletion without another signal budget',async()=>{
 const result=await retireChromiumResources({closeCdp:async()=>{},stopOwnedProcess:async()=>({groupAbsent:false,directChildTerminal:false}),disconnect:async()=>({disconnected:true,processAfterDisconnect:{groupAbsent:true,directChildTerminal:true}}),retireProfile:async terminal=>{assert.equal(terminal,true);return{state:'absent'};}},{});assert.equal(result.receipt.cleanupFailed,false);assert.equal(result.receipt.process.groupAbsent,true);
});

test('terminal observer cannot change cleanup authority or expose a mutable internal receipt',async()=>{
 const cleanup=async()=>({receipt:{cleanupFailed:true,profile:{state:'retained'}},errors:[]});
 await assert.rejects(settleOwnedChromium(async()=>true,cleanup,async receipt=>{assert.ok(Object.isFrozen(receipt));assert.ok(Object.isFrozen(receipt.profile));assert.throws(()=>{receipt.cleanupFailed=false;});}));
 const primary=new Error('Synthetic original failure');await assert.rejects(settleOwnedChromium(async()=>{throw primary;},async()=>undefined),error=>error===primary);
});

test('observed group absence permanently removes signal authority and reappearance is unproved',()=>{
 const values=[true,false,true,false],observer=createOwnedGroupObserver(()=>values.shift());assert.equal(observer.observe().maySignal,true);assert.equal(observer.observe().maySignal,false);const returned=observer.observe();assert.equal(returned.maySignal,false);assert.equal(returned.known,false);assert.equal(returned.reappeared,true);assert.equal(observer.observe().known,false);
 const esrch=createOwnedGroupObserver(()=>true);assert.equal(esrch.observe().maySignal,true);esrch.markAbsent();assert.equal(esrch.observe().maySignal,false);assert.equal(esrch.observe().known,false);
});
test('cleanup diagnostics refuse private code/syscall strings and never invoke throwing accessors',async()=>{
 const opaque=randomUUID(),unknown=chromiumCleanupCause('profile-remove',{message:opaque,code:'PRIVATE_CANARY',syscall:'private_call',name:'Error'});assert.equal(unknown.code,null);assert.equal(unknown.syscall,null);assert.ok(!JSON.stringify(unknown).includes(opaque));
 let getters=0;const hostile={};for(const field of ['message','code','syscall','name'])Object.defineProperty(hostile,field,{get(){getters++;throw Error('Diagnostic getter must not execute');}});
 const safe=chromiumCleanupCause('profile-remove',hostile);assert.equal(getters,0);assert.equal(safe.diagnosticFieldsUnavailable,true);
 let later=false;const result=await retireChromiumResources({closeCdp:async()=>{throw hostile;},stopOwnedProcess:async()=>({groupAbsent:true,directChildTerminal:true}),disconnect:async()=>{later=true;return{disconnected:true};},retireProfile:async()=>({state:'absent'})},{});assert.equal(later,true);assert.equal(getters,0);assert.equal(result.receipt.cleanupFailed,false);
 const primary=new Error('Synthetic primary');await assert.rejects(settleOwnedChromium(async()=>{throw primary;},async()=>{throw hostile;}),error=>error===primary);assert.equal(getters,0);
});
test('actual owner settlement preserves caught falsy primary values through cleanup refusal', async () => {
 for (const primary of [undefined, null, false, 0]) {
  let caught = false;
  try { await settleOwnedChromium(async () => { throw primary; }, async () => ({receipt: {cleanupFailed: true}, errors: [new Error('Synthetic cleanup refusal')]})); }
  catch (error) { caught = true; assert.equal(error, primary); }
  assert.equal(caught, true);
 }
});
test('saved-file helper requires its own fresh private artifact leaf and preserves failed case data',async()=>{
 const {withReadyBackupSavedFileFocus}=await import('./basicswap-native-maker-session.mjs');const {realpath}=await import('node:fs/promises');const out=await mkdtemp(join(await realpath(tmpdir()),'saved-focus-'));const failure=new Error('Inert installed executable refusal');let called=false;
 try{
  await assert.rejects(withReadyBackupSavedFileFocus({executablePath(){throw failure;}},out,()=>{called=true;}),error=>error===failure);assert.equal(called,false);assert.ok((await readdir(out)).includes('browser-downloads'));
  await assert.rejects(withReadyBackupSavedFileFocus({executablePath(){throw Error('must not run');}},out,()=>{}),error=>error.code==='EEXIST');
  await assert.rejects(withChromiumNativeFocus({},()=>{},undefined,{}));
 }finally{await rm(out,{recursive:true,force:true});}
});

// Execute the actual fixture's pure proposal declaration without loading wallet
// modules or granting a Node test access to browser custody.
test('maker proposal preserves full validity after approval crosses a second with bounded slack',async()=>{
 const text=await readFile(new URL('../fixtures/native-maker-session.ts',import.meta.url),'utf8');
 // This isolated declaration is plain JavaScript. Execute it with Node alone,
 // since this owning guard runs before any workspace packages are installed.
 const declaration=text.match(/^export const makerSessionProposal=([^;\n]+);$/m);
 assert.ok(declaration,'Actual pure maker proposal declaration must be present');
 const proposalFor=runInNewContext('('+declaration[1]+')',Object.create(null),{timeout:1000});
 for(const proposedAt of [1793753999,1793754000,1793754001]){
  const proposal=proposalFor(proposedAt),validity=Number(proposal.time_valid),deadline=Number(proposal.deadline),slack=deadline-proposedAt-validity;
  assert.equal(validity,172800,'Keep the original full offer lifetime');
  assert.ok(slack>=60&&slack<=300,'Approval slack must remain bounded');
  for(const delay of [1,2,30,60])assert.ok(proposedAt+delay+validity<=deadline,'Delayed creation still satisfies the native sent + validity guard');
  assert.ok(proposedAt+slack+1+validity>deadline,'The same native guard still refuses beyond the bounded allowance');
  assert.equal(proposal.amount_from,'101000');assert.equal(proposal.amount_to,'50000000000');assert.equal(proposal.lock_value,'172800');
 }
});
test('maker diagnostics retain only closed coordinator fields without inspecting payloads or getters',()=>{
 assert.deepEqual(makerCoordinatorDiagnostic({detail:{sourceCause:'storage',storageKind:'Refused'}}),{sourceCause:'storage',storageKind:'Refused'});
 const secret=randomUUID(),hostile={detail:{sourceCause:secret,storageKind:secret},message:secret,stack:secret};
 assert.deepEqual(makerCoordinatorDiagnostic(hostile),{sourceCause:null,storageKind:null});assert.ok(!JSON.stringify(makerCoordinatorDiagnostic(hostile)).includes(secret));
 let reads=0;const getter={};Object.defineProperty(getter,'detail',{get(){reads++;throw Error(secret);}});
 assert.deepEqual(makerCoordinatorDiagnostic(getter),{sourceCause:null,storageKind:null});
 const detail={};for(const name of ['sourceCause','storageKind'])Object.defineProperty(detail,name,{get(){reads++;throw Error(secret);}});
 assert.deepEqual(makerCoordinatorDiagnostic({detail}),{sourceCause:null,storageKind:null});assert.equal(reads,0);
});

test('maker I/O projection binds only its named closed initializer to the actual owned loopback listener',async()=>{
 const server=createServer();try{
  const origin=await listenMakerQualification(server),source=await readFile(new URL('../../core/src/internal/native-leader-funding-qualification.ts',import.meta.url),'utf8');
  const configuration={schema:1,purpose:'synthetic-native-maker-io',origin,clientSourceCommit40:'a'.repeat(40),nativeSourceDigest32:'b'.repeat(64),productWasmDigest32:'c'.repeat(64),productGlueDigest32:'d'.repeat(64),walletWasmDigest32:'e'.repeat(64)};
  const projected=activateMakerIoQualification(source,configuration,server),{start,end}=projected.provenance.initializer;
  assert.equal(projected.source.slice(0,start),source.slice(0,start));assert.ok(projected.source.endsWith(source.slice(end)));assert.equal(projected.provenance.financialAuthority,false);
  for(const value of [{...configuration,purpose:'synthetic-native-follower-funding'},{...configuration,origin:'http://127.0.0.1:1'},{...configuration,productWasmDigest32:''}])assert.throws(()=>activateMakerIoQualification(source,value,server));
  assert.throws(()=>activateMakerIoQualification(projected.source,configuration,server));assert.throws(()=>makerQualificationOrigin({listening:true,address:()=>({address:'127.0.0.1',port:1234})}));
 }finally{await new Promise(resolve=>server.close(resolve));}assert.throws(()=>makerQualificationOrigin(server));
});
test('actual maker I/O constructor rejects foreign purposes, tokens, terms and backend before shared owner construction',async()=>{
 const ts=(await import('typescript')).default,source=await readFile(new URL('../../extension/src/popup/protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='createSyntheticMakerIoQualificationMaker');assert.ok(node);
 const code=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace(/^export /m,'');
 let calls=0;const token=Object.freeze({}),wallet={},configuration={purpose:'synthetic-native-maker-io',origin:'http://127.0.0.1:1234'},backend={url:configuration.origin+'/api/v1'};
 const values={currentNativeLeaderFundingQualification:()=>configuration,walletKeystore:{getUnlocked:()=>wallet},WalletKeystore:{assertSyntheticLeaderCreation(value,owner,current){assert.equal(value,token);assert.equal(current,wallet);}},proposal:value=>value,clock:()=>1000000,AbortSignal,fail:cause=>{throw Error(cause);},api:{getBaseUrl:()=>backend.url,getWalletApiStyle:()=> 'namespaced'},createNativeMakerOwned:async()=>{calls++;return Object.freeze({kind:'modeled-shared-owner'});}};
 const factory=new Function(...Object.keys(values),code+';return createSyntheticMakerIoQualificationMaker;')(...Object.values(values));
 const fixture=await readFile(new URL('../fixtures/native-maker-session.ts',import.meta.url),'utf8'),declaration=fixture.match(/^export const makerSessionProposal=([^;\n]+);$/m);assert.ok(declaration);const p=runInNewContext('('+declaration[1]+')(1000)');const signal=new AbortController().signal,run=(t=token,terms=p)=>factory(t,terms,['ws://127.0.0.1:1234/relay'],'02'+'1'.repeat(64),signal);
 await run();assert.equal(calls,1);await assert.rejects(run({...token}));await assert.rejects(run(token,{...p,amount_from:'101001'}));
 configuration.purpose='synthetic-native-follower-funding';await assert.rejects(run());configuration.purpose='synthetic-native-maker-io';backend.url='http://127.0.0.1:1235/api/v1';await assert.rejects(run());assert.equal(calls,1);
});

test('closed public maker assertion refuses exposed handles even when their retirement throws',async()=>{
 const ts=(await import('typescript')).default,source=await readFile(new URL('../fixtures/native-maker-session.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='requireClosedMakerFactory');assert.ok(node);
 const code=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace(/^export /m,'');
 const actual=new Function('check',code+';return requireClosedMakerFactory;')(value=>assert.ok(value));
 await actual(async()=>{throw Error('closed');});let retired=0;
 for(const fail of [false,true])await assert.rejects(actual(async()=>({async close(){retired++;if(fail)throw Error('retirement refused');}})));
 assert.equal(retired,2);
});

test('maker evidence reads are bounded and completion rechecks the exact admitted closure',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'maker-evidence-'));try{
  const path=join(directory,'evidence');await writeFile(path,'public');assert.equal((await readMakerEvidence(path,6)).toString(),'public');await assert.rejects(readMakerEvidence(path,5));
  const admitted={manifest:{fixed:true}},read=async()=>admitted;let checks=0;
  await verifyMakerCompletion([],read,admitted,()=>'',()=>{checks++;});assert.equal(checks,1);
  await assert.rejects(verifyMakerCompletion([],read,admitted,()=>'',()=>{throw Error('changed native evidence');}));
  await assert.rejects(verifyMakerCompletion([],async()=>({manifest:{fixed:false}}),admitted,()=>'',()=>{checks++;}));assert.equal(checks,1);
 }finally{await rm(directory,{recursive:true,force:true});}
});
