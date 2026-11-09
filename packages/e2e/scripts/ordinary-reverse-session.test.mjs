import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {finalizeEvent,generateSecretKey} from 'nostr-tools';
import {WebSocket} from 'ws';
import {createRequire} from 'node:module';
import {projectReversePresentationRuntime,projectReverseHistoricalRuntime,projectForwardMakerRuntime} from './basicswap-native-reverse-wallet.mjs';
import {admitOrdinarySessionUi,ordinarySessionInstrumentation,allowedOrdinaryReverseRequest,blockedOrdinaryReverseCategory,isEconomicPost,installOrdinaryReverseRelay,syntheticUnknownLtcEvidence} from './basicswap-ordinary-reverse-session.mjs';
import {createOrdinaryReverseSessionDriver,ordinaryReverseUiFailure} from './ordinary-reverse-session-driver.mjs';
const require=createRequire(import.meta.url),ts=require('typescript'),root=new URL('../../../',import.meta.url),read=path=>readFile(new URL(path,root),'utf8');
test('UI presentation projection is confined to the fixed browser identity and preserves historical storage custody',async()=>{
 const origin='http://127.0.0.1:12345';
 for(const [path,project,owner]of [['packages/extension/src/popup/native-reverse-source.ts',projectReversePresentationRuntime,'matchesRuntime'],['packages/extension/src/popup/native-reverse-historical-source.ts',projectReverseHistoricalRuntime,'captureReverseHistoricalSource']]){
  const source=await read(path),result=project(source,origin);assert.equal(result.provenance.syntheticOnly,true);assert.equal(result.provenance.financialAuthority,false);assert.throws(()=>project(result.source,origin));
  const before=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true),after=ts.createSourceFile(path,result.source,ts.ScriptTarget.Latest,true);
  for(let i=0;i<before.statements.length;i++){const item=before.statements[i];if(ts.isFunctionDeclaration(item)&&item.name?.text===owner)continue;assert.equal(after.statements[i].getText(after),item.getText(before));}
  if(path.includes('historical'))assert.match(result.source,/Object\.getPrototypeOf\(storage\)!==ChromeLocalStorage\.prototype/);
 }
 for(const origin of ['https://127.0.0.1:1','http://localhost:1','http://127.0.0.1:1/path'])assert.throws(()=>projectReversePresentationRuntime('',origin));
});
test('ordinary maker source projection changes only exact loopback origin checks',async()=>{
 const origin='http://127.0.0.1:12345';
 for(const [path,owner] of [['packages/extension/src/popup/protocol-owner.tsx','ordinaryLeaderSurface'],['packages/core/src/swaps/basicswap/protocol-bridge-host.ts','ordinaryLoadedSource']]){
  const source=await read(path),result=projectForwardMakerRuntime(source,path,origin);assert.equal(result.provenance.syntheticOnly,true);assert.equal(result.provenance.financialAuthority,false);
  assert.throws(()=>projectForwardMakerRuntime(result.source,path,origin));
  const before=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,path.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS),after=ts.createSourceFile(path,result.source,ts.ScriptTarget.Latest,true,path.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
  for(let i=0;i<before.statements.length;i++){const item=before.statements[i];if(ts.isFunctionDeclaration(item)&&item.name?.text===owner)continue;assert.equal(after.statements[i].getText(after),item.getText(before));}
  if(owner==='ordinaryLeaderSurface')assert.match(result.source,/Object\.getPrototypeOf\(storage\)!==ChromeLocalStorage\.prototype/);
 }
 for(const origin of ['https://127.0.0.1:1','http://localhost:1','http://127.0.0.1:1/path'])assert.throws(()=>projectForwardMakerRuntime('','packages/extension/src/popup/protocol-owner.tsx',origin));
 assert.throws(()=>projectForwardMakerRuntime('','other.ts',origin));
});
test('fixed maker workload adds no caller-selected admission or environment override',()=>{
 const args=['--admission','/synthetic/admission.json','--admission-sha256','1'.repeat(64),'--fixture-pkg','/synthetic/fixture','--wallet-pkg','/synthetic/wallet','--out','/synthetic/output'];
 assert.equal(admitOrdinarySessionUi(args,{}).forwardMaker,false);assert.equal(admitOrdinarySessionUi(['--forward-maker-ui',...args],{}).forwardMaker,true);
 for(const extra of [['--forward-maker-ui','--forward-maker-ui',...args],['--forward-maker-ui',...args,'--extra']])assert.throws(()=>admitOrdinarySessionUi(extra,{}));
 assert.throws(()=>admitOrdinarySessionUi(['--forward-maker-ui',...args],{BW_SESSION:'set'}));
 assert.throws(()=>admitOrdinarySessionUi(['--forward-maker-ui',...args],{NODE_OPTIONS:'set'}));
});

test('maker qualification reports its actual source projections and keeps native product unchanged',()=>{
 const current=ordinarySessionInstrumentation(true),reverse=ordinarySessionInstrumentation(false);
 assert.equal(current.productInstrumentation,true);assert.equal(current.nativeProductInstrumentation,false);assert.equal(current.shippingActivation,false);
 for(const name of ['ordinary leader policy rows','ordinary leader fixed-loopback origin','Core leader fixed-loopback origin'])assert.ok(current.forwardMakerAdditionalProjections.includes(name));
 assert.equal(reverse.productInstrumentation,false);assert.equal(reverse.nativeProductInstrumentation,false);assert.deepEqual(reverse.forwardMakerAdditionalProjections,[]);
 assert.throws(()=>ordinarySessionInstrumentation('true'));
});

test('loopback UI permits only fixed paths and counts economic POSTs for refusal',()=>{
 const origin='http://127.0.0.1:12345';assert.equal(allowedOrdinaryReverseRequest(origin+'/api/v1/wallet/lws/wow_watch',origin),true);
 for(const value of [origin+'/unknown',origin+'/api/v1/wallet/lws/wow_watch?secret=x','https://example.invalid/'])assert.equal(allowedOrdinaryReverseRequest(value,origin),false);
 for(const path of ['/api/v1/wallet/utxo/broadcast','/api/v1/wallet/lws/submit_tx']){assert.equal(isEconomicPost('POST',path),true);assert.equal(isEconomicPost('GET',path),false);}
 assert.equal(isEconomicPost('POST','/api/v1/wallet/lws/wow_watch'),false);
 assert.equal(blockedOrdinaryReverseCategory('blob:'+origin+'/1234','GET',origin),'same-origin-blob');assert.equal(blockedOrdinaryReverseCategory(origin+'/unexpected?private=value','GET',origin),'same-origin-get');assert.equal(blockedOrdinaryReverseCategory('https://example.invalid/path?private=value','GET',origin),'external');assert.equal(blockedOrdinaryReverseCategory('not a URL','GET',origin),'invalid');
 assert.equal(blockedOrdinaryReverseCategory(origin+'/api/v1/wallet/utxo/ltc_evidence','POST',origin),'ltc-evidence');assert.equal(blockedOrdinaryReverseCategory(origin+'/api/v1/wallet/utxo/ltc_evidence?private=value','POST',origin),'same-origin-post');assert.equal(blockedOrdinaryReverseCategory(origin+'/api/v1/wallet/lws/wow_evidence','POST',origin),'wow-evidence');
 assert.equal(allowedOrdinaryReverseRequest(origin+'/api/v1/wallet/utxo/ltc_evidence',origin,'POST'),true);assert.equal(allowedOrdinaryReverseRequest(origin+'/api/v1/wallet/utxo/ltc_evidence',origin,'GET'),false);assert.equal(allowedOrdinaryReverseRequest(origin+'/api/v1/wallet/utxo/ltc_evidence?x=1',origin,'POST'),false);
});
test('synthetic LTC preflight preserves unknown transactions and validates exact retained anchors',()=>{
 const h=n=>n.toString(16).padStart(2,'0').repeat(32),request={lock_txid:h(1),refund_txid:h(2),claim_txid:h(3),lock_script_pubkey:'0020'+h(4),refund_script_pubkey:'0020'+h(5)},response=syntheticUnknownLtcEvidence(request);
 assert.equal(response.lock,null);assert.equal(response.refund,null);assert.equal(response.claim,null);assert.deepEqual(response.unspent.lock.rows,[]);assert.deepEqual(response.unspent.refund.rows,[]);assert.equal(response.tip.headers.length,11);assert.equal(response.prior_anchor,null);
 let previous;for(const row of response.tip.headers){const header=Buffer.from(row.hex,'hex');assert.equal(header.length,80);if(previous)assert.deepEqual(header.subarray(4,36),previous);previous=createHash('sha256').update(createHash('sha256').update(header).digest()).digest();}assert.equal(Buffer.from(previous).reverse().toString('hex'),response.tip.hash);
 const anchored=syntheticUnknownLtcEvidence({...request,prior_tip_height:response.tip.height,prior_tip_hash:response.tip.hash});assert.equal(anchored.prior_anchor.hash,response.tip.hash);assert.equal(anchored.prior_anchor.hex,response.tip.headers.at(-1).hex);
 for(const changed of [{...request,prior_tip_height:'104',prior_tip_hash:response.tip.hash},{...request,prior_tip_height:'105',prior_tip_hash:h(9)},{...request,prior_tip_height:'105'},{...request,claim_txid:request.lock_txid},{...request,refund_script_pubkey:request.lock_script_pubkey},{...request,extra:'unreviewed'}])assert.throws(()=>syntheticUnknownLtcEvidence(changed));
});
test('fixture binds actual Session and route without direct native or owner methods',async()=>{
 const source=await read('packages/e2e/fixtures/ordinary-reverse-session.tsx'),tree=ts.createSourceFile('fixture.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 assert.match(source,/new NativeSwapSession\(wallet\)/);assert.match(source,/<Route manager=\{actual\}/);assert.match(source,/new SessionStateStore\(new InMemoryStorage\(\)\)/);
 const exports=new Set(),forbidden=[];const visit=node=>{if(ts.isFunctionDeclaration(node)&&node.modifiers?.some(value=>value.kind===ts.SyntaxKind.ExportKeyword))exports.add(node.name?.text);if(ts.isCallExpression(node)&&/\.(?:prepareOfferOnce|acceptIntentOnce|acceptReverseOnce|dispatchClaim|broadcastWowDeposit)\s*\(/.test(node.getText(tree)))forbidden.push(node.getText(tree));ts.forEachChild(node,visit)};visit(tree);
 for(const name of ['initializeRole','sessionView','ledgerFacts','closeRole'])assert.ok(exports.has(name));assert.deepEqual(forbidden,[]);
});
test('driver initialization exposes only the real Session view and fixed fixture operation',async()=>{
 const calls=[],page={evaluate:async()=>({closed:false})};const driver=createOrdinaryReverseSessionDriver({relay:'ws://127.0.0.1:12345/relay',raw:async(_page,name,input)=>{calls.push({name,role:input.role});}});
 assert.deepEqual(await driver.initialize(page,'maker','synthetic-only',1),{role:'maker',cold:false,sessionUi:true});assert.deepEqual(calls,[{name:'initializeRole',role:'maker'}]);assert.equal(driver.checkpoint(),'initialize');
 await assert.rejects(driver.initialize(page,'other','synthetic-only',1));
});
test('fixture and extension typecheck together as actual source roots',()=>{
 const path=new URL('../../../packages/extension/tsconfig.json',import.meta.url).pathname,config=ts.readConfigFile(path,ts.sys.readFile);assert.equal(config.error,undefined);
 const base=new URL('../../../packages/extension/',import.meta.url).pathname,parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,base),fixture=new URL('../fixtures/ordinary-reverse-session.tsx',import.meta.url).pathname;
 assert.deepEqual(parsed.errors.map(row=>ts.flattenDiagnosticMessageText(row.messageText,' ')),[]);const program=ts.createProgram([...parsed.fileNames,fixture],{...parsed.options,noEmit:true}),errors=ts.getPreEmitDiagnostics(program);assert.deepEqual(errors.map(row=>ts.flattenDiagnosticMessageText(row.messageText,' ')),[]);
});
test('maker driver reaches offer publication only through role-correct rendered controls',async()=>{
 const calls=[],state={closed:false,busy:false,notice:null,reverseMaker:null},relay='ws://127.0.0.1:12345/relay';
 const actions={'reverse-maker-initialize':'local','reverse-maker-prepare-offer':'offer-prepared','reverse-maker-publish-offer':'awaiting-connect'};
 const locator=id=>({first(){return this},async isVisible(){return !id.includes('resume')&&!['operation-password','protocol-owner-confirm','protocol-stage-confirm','protocol-messaging-confirm','protocol-leader-confirm','settlement-approve','native-recovery-confirm'].includes(id)},async isEnabled(){return true},async waitFor(){},async fill(value){calls.push('fill:'+id);assert.ok(value)},async inputValue(){return relay},async click(){calls.push(id);if(actions[id])state.reverseMaker={phase:actions[id]};}});
 const page={async evaluate(){return state},async bringToFront(){},getByTestId:locator,getByRole(){return {async click(){calls.push('direction')}}}};
 const raw=async(_page,name)=>{calls.push('raw:'+name)},driver=createOrdinaryReverseSessionDriver({raw,relay});await driver.initialize(page,'maker','synthetic',1);await driver.makerOffer(page);
 assert.deepEqual(calls.filter(value=>value.startsWith('reverse-maker-')),['reverse-maker-initialize','reverse-maker-prepare-offer','reverse-maker-publish-offer']);assert.deepEqual(calls.filter(value=>value.startsWith('raw:')),['raw:initializeRole']);
});

test('forward maker driver reaches publication through normal rendered controls',async()=>{
 const calls=[],values={},state={closed:false,busy:false,notice:null,maker:null},relay='ws://127.0.0.1:12345/relay';
 const actions={'native-maker-initialize':'local','native-maker-prepare-offer':'offer-prepared','native-maker-publish-offer':'awaiting-connect'};
 const locator=id=>({first(){return this},async isVisible(){return !id.includes('resume')&&!['operation-password','protocol-owner-confirm','protocol-stage-confirm','protocol-messaging-confirm','protocol-leader-confirm','settlement-approve','native-recovery-confirm'].includes(id)},async isEnabled(){return true},async waitFor(){},async fill(value){calls.push('fill:'+id);values[id.replace('native-draft-','')]=value;assert.ok(value)},async click(){calls.push(id);if(actions[id])state.maker={phase:actions[id]};}});
 const page={async evaluate(){return state},async bringToFront(){},getByTestId:locator};
 const raw=async(_page,name)=>{calls.push('raw:'+name)},driver=createOrdinaryReverseSessionDriver({raw,relay});await driver.initialize(page,'forward-maker','synthetic',1);await driver.forwardMakerOffer(page);
 assert.deepEqual(calls.filter(value=>value.startsWith('native-maker-')),['native-maker-initialize','native-maker-prepare-offer','native-maker-publish-offer']);assert.deepEqual(calls.filter(value=>value.startsWith('raw:')),['raw:initializeRole']);
 const {tsImport}=require('tsx/esm/api'),{emptyNativeSwapDraft,nativeSwapProposal,nativeSwapRecoveryProposal}=await tsImport(new URL('../../extension/src/popup/native-swap-intent.ts',import.meta.url).href,import.meta.url);
 const draft={...emptyNativeSwapDraft(),...values,relays:[relay]},now=1700000000000,expiry=now+172860000;
 const preview=nativeSwapProposal(draft,now,expiry);assert.equal(preview.time_valid,values.offerSeconds);assert.ok(Number(preview.deadline)-Math.floor(now/1000)>=Number(preview.time_valid)+120);
 assert.equal(nativeSwapRecoveryProposal(draft,now,expiry).time_valid,preview.time_valid);
 const fixture=await read('packages/e2e/fixtures/ordinary-reverse-session.tsx');assert.match(fixture,/takerAuthoringAvailable=\{props\.takerAuthoring\}/);assert.match(fixture,/props\.takerAuthoring\?nativeSwapRecoveryProposal\(draft,Date\.now\(\),wallet!\.sessionExpiresAtMs\):nativeSwapProposal\(draft,Date\.now\(\),wallet!\.sessionExpiresAtMs\)/);
});

test('actual loopback relay verifies signed events and enforces retained author filters',async t=>{
 const server=createServer(),events=[],ws=installOrdinaryReverseRelay(server,events);await new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',yes)});
 const url=`ws://127.0.0.1:${server.address().port}/relay`,subscriber=new WebSocket(url),sender=new WebSocket(url);await Promise.all([once(subscriber,'open'),once(sender,'open')]);
 t.after(async()=>{subscriber.terminate();sender.terminate();for(const client of ws.clients)client.terminate();await new Promise(yes=>ws.close(yes));server.closeAllConnections();await new Promise(yes=>server.close(yes));});
 const now=Math.floor(Date.now()/1000),event=text=>finalizeEvent({kind:4859,created_at:now,tags:[['t','bsx'],['expiration',String(now+120)]],content:text},generateSecretKey());
 const selected=event('selected public event'),foreign=event('foreign public event');
 subscriber.send(JSON.stringify(['REQ','fixed-subscription',{kinds:[4859],'#t':['bsx'],since:now-1,limit:32,authors:[selected.pubkey]}]));
 const [initial]=await once(subscriber,'message');assert.equal(JSON.parse(initial.toString())[0],'EOSE');
 sender.send(JSON.stringify(['EVENT',foreign]));const [foreignAck]=await once(sender,'message');assert.equal(JSON.parse(foreignAck.toString())[0],'OK');
 sender.send(JSON.stringify(['EVENT',selected]));const [[delivery],[selectedAck]]=await Promise.all([once(subscriber,'message'),once(sender,'message')]);
 const received=JSON.parse(delivery.toString());assert.equal(received[0],'EVENT');assert.equal(received[2].id,selected.id);assert.equal(JSON.parse(selectedAck.toString())[0],'OK');assert.equal(events.length,2);
 sender.send(JSON.stringify(['EVENT',{...selected,sig:'00'.repeat(64)}]));await once(sender,'close');assert.equal(events.length,2);
});

test('UI driver contains no native-owner calls or economic dispatch controls',async()=>{
 const source=await read('packages/e2e/scripts/ordinary-reverse-session-driver.mjs');
 for(const forbidden of ['createNativeReverseMaker','createNativeReverseRequester','acceptIntentOnce','acceptReverseOnce','native-taker-broadcast-deposit','native-taker-dispatch-claim'])assert.ok(!source.includes(forbidden),'Economic or direct owner operation entered the UI driver');
 assert.ok(!source.includes("click(page,'native-settlement-fund'"),'Funding must never be dispatched by the driver');
 for(const required of ['reverse-maker-initialize','reverse-requester-accept-reverse','native-settlement-backup-verify','native-recovery-refresh'])assert.ok(source.includes(required),'Required public UI stage missing');
});

test('cold UI requires a historical view without initial funding authority',async()=>{
 let view={closed:false,busy:false,notice:null,recoveries:{state:'ready',summaries:[{}]},reverseRequester:null,reverseLeader:null,settlement:{state:'ready'},settlementActions:[]};
 let enabled=false;
 const locator=id=>({first(){return this},async isVisible(){return !id.includes('resume')&&!['operation-password','protocol-owner-confirm','protocol-stage-confirm','protocol-messaging-confirm','protocol-leader-confirm','settlement-approve','native-recovery-confirm'].includes(id)},async isEnabled(){return id==='native-settlement-fund'?enabled:true},async waitFor(){},async click(){}});
 const page={async evaluate(){return view},async bringToFront(){},getByTestId:locator,getByRole(){return {async isEnabled(){return true},async click(){}}}};
 const driver=createOrdinaryReverseSessionDriver({raw:async()=>{},relay:'ws://127.0.0.1:12345/relay'});
 assert.deepEqual(await driver.coldRecovery(page),{opened:true,historicalFundingUnavailable:true});
 enabled=true;await assert.rejects(driver.coldRecovery(page));enabled=false;view={...view,settlementActions:['fund-lock']};await assert.rejects(driver.coldRecovery(page));
 view={...view,settlementActions:[],reverseLeader:{phase:'leader-prepared'}};await assert.rejects(driver.coldRecovery(page));
});

test('UI failure projection excludes unknown values and never invokes accessors',()=>{
 const error={get reverseUiCause(){throw Error('unexpected accessor')}};
 const current={closed:false,busy:false,reverseMaker:{phase:'untrusted'},get reverseLeader(){throw Error('unexpected accessor')}};
 assert.deepEqual(ordinaryReverseUiFailure(error,current),{cause:'unknown',closed:false,busy:false,hasAlert:false,reverseMaker:null,reverseRequester:null,reverseLeader:null,taker:null});
 assert.equal(ordinaryReverseUiFailure({reverseUiCause:'deadline'},{reverseMaker:{phase:'awaiting-connect'}}).reverseMaker,'awaiting-connect');
});
