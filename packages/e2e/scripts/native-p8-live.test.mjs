import test from 'node:test';
import {createHash} from 'node:crypto';
import {readFileSync,mkdtempSync,mkdirSync,rmSync,symlinkSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {Duplex} from 'node:stream';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {waitForPrivateP8LockedWallet,configurePrivateP8AutoLock,parsePrivateP8Args,admitPrivateP8Request,privateP8FailureCause,assertPrivateP8Custody,BOB_FUNDED_CUSTODY,checkPrivateP8BobQuiescence,acquirePrivateP8BobOwners} from './native-p8-live.mjs';
import {privateP8PublicChannel} from './native-p8-public-channel.mjs';
import {P8Refusal,canonicalBytes,hash,privateP8MachineSelection,privateP8UiStep,PRIVATE_P8_READINESS_MS} from './native-p8-live-policy.mjs';
import {privateAliceBalanceProjection,assessPrivateAliceUi,readPrivateAssessmentPublicState,privateAlicePrechargeIdentity,preparePrivateAssessment,openNativeSwap} from './native-p8-assess.mjs';
import {privateP8RemoteCommand} from './native-p8-owner.mjs';
import {decodePublicStockJson} from './basicswap-public-stock-budget.mjs';
import {privateAliceP8Policy,privateP8CaptureScopes} from './native-p8-live-selection.mjs';
const h=n=>String(n).repeat(64),review={pairId:'btc-xmr',case32:h(1)};
test('entry has finite commands and closed source refuses before runtime, browser or custody reads',()=>{
 const args=['--run','--review','/synthetic/no-file','--expect-review',h(2),'--pair','btc-xmr'];assert.equal(parsePrivateP8Args(args).pairId,'btc-xmr');assert.throws(()=>admitPrivateP8Request(parsePrivateP8Args(args),null,'a'.repeat(40)));
 for(const bad of [[...args,'--password','forbidden'],args.map(v=>v==='btc-xmr'?'other':v),args.map(v=>v==='--run'?'--fixture':v)])assert.throws(()=>parsePrivateP8Args(bad));
 const child=spawnSync(process.execPath,[fileURLToPath(new URL('./native-p8-live.mjs',import.meta.url)),...args],{encoding:'utf8',timeout:3000,env:{PATH:'/usr/bin:/bin'}});assert.equal(child.status,1);const value=JSON.parse(child.stdout);assert.equal(value.ok,false);assert.equal(value.financialAuthority,false);assert.equal(child.stderr,'');
});
test('public owner channel binds serial replies and refuses an unknown or foreign response',async()=>{
 class Wire extends Duplex{constructor(){super();this.frames=[];}_read(){}_write(raw,encoding,done){this.frames.push(JSON.parse(raw));done();}}
 const wire=new Wire(),channel=privateP8PublicChannel(wire,review);wire.push(Buffer.from(JSON.stringify({schema:1,phase:'ready',...review})+'\n'));
 const pending=channel.accept({public:true});await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(wire.frames[0],{schema:1,sequence:1,method:'accept',...review,facts:{public:true}});wire.push(Buffer.from(JSON.stringify({schema:1,sequence:1,ok:true,value:{stockAcknowledgementOnly:true}})+'\n'));assert.equal((await pending).stockAcknowledgementOnly,true);
 const waiting=channel.waitPrivacyLock();wire.push(Buffer.from(JSON.stringify({schema:1,sequence:9,ok:true,value:{completed:true}})+'\n'));await assert.rejects(waiting);channel.dispose();
});
test('remote command fixes reviewed logical host path semantics and quotes every data argument',()=>{
 const input={sha256:h(2)},selected={...review,remoteSourceDirectory:'/home/jw/src/smirk-private-p8-two-pair-20261118',remoteReviewPath:'/home/jw/Build/owner-public/runtime.json'};const command=privateP8RemoteCommand(selected,input);assert.ok(command.includes("'--pair' 'btc-xmr'"));assert.ok(command.includes("'/home/jw/Build/owner-public/runtime.json'"));assert.ok(!command.includes('password'));for(const root of ['/tmp/source','/home/jw/src/x/../y','/home/jw/src/x;touch_bad'])assert.throws(()=>privateP8RemoteCommand({...selected,remoteSourceDirectory:root},input));
});

test('both custody selections pin the actual locked-browser consumer',()=>{
 const file=readFileSync(new URL('./native-p8-live.mjs',import.meta.url));
 const password=JSON.parse(readFileSync(new URL('../../../scripts/native-p8-alice-password-selection.json',import.meta.url)));
 const expected=createHash('sha256').update(file).digest('hex');
 assert.equal(password.pairs['ltc-wow'].consumerSha256,expected);
 assert.equal(privateAliceP8Policy('ltc-wow').custodyConsumerSha256,expected);
 const controller=readFileSync(new URL('../../../scripts/native-p8-alice-controller.py',import.meta.url));
 assert.equal(password.pairs['ltc-wow'].controllerSha256,createHash('sha256').update(controller).digest('hex'));
});
test('actual private stock selections use canonical bytes and pin the stock child',()=>{
 const child=readFileSync(new URL('../../../scripts/control-basicswap-stock-taker.py',import.meta.url));
 const digest=createHash('sha256').update(child).digest('hex');
 const inventoryBytes=readFileSync(new URL('./native-p8-stock-inventory-selection.json',import.meta.url));
 const inventory=decodePublicStockJson(inventoryBytes);
 const publication=decodePublicStockJson(readFileSync(new URL('./native-p8-stock-publication-selection.json',import.meta.url)));
 const owner=readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url));
 // Inventory still runs from its retained source and pins that source's child.
 assert.equal(hash(inventoryBytes),'ea4e7cee5bb318cc1aa1988ce4001ab961f451afc2d27e0299e540d22238e1c3');
 assert.equal(inventory.childSha256,'231e4778b10ce2b3efc913d8da97bdad2df68cad2e1957aa61debcadb040a11d');
 const root=fileURLToPath(new URL('../../..',import.meta.url));
 for(const selected of Object.values(publication.pairs)){
  if(selected!==null)assert.equal(selected.terms.owner.childSha256,digest);
 }
 // The funded entry checks the selected machine before it can open the stock owner.
 // Historical peer policies keep their original owner digests.
 const machine=JSON.parse(readFileSync(new URL('./native-p8-machine-selection.json',import.meta.url)));
 if(machine!==null){
  const scope=privateP8CaptureScopes[machine.pairId];
  assert.ok(scope);
  assert.equal(scope.case32,machine.case32);
  assert.equal(privateP8MachineSelection(root,{pairId:machine.pairId,case32:scope.case32}).runnerSha256,scope.runnerSha256);
  assert.equal(publication.pairs[machine.pairId]?.session,true);
  assert.equal(privateAliceP8Policy(machine.pairId).stockOwnerSha256,createHash('sha256').update(owner).digest('hex'));
  for(const [pair,peer] of Object.entries(privateP8CaptureScopes)){
   if(pair!==machine.pairId&&peer!==null)assert.equal(privateP8MachineSelection(root,{pairId:pair,case32:peer.case32}),null);
  }
 }
});
test('readiness reports only the measured step and exact safe category',async()=>{
 const provider=new Error('fixture provider supplied unsafe text');provider.name='TimeoutError';
 const refusal=new P8Refusal('p8-original-wallet-not-locked');
 assert.equal(await privateP8UiStep('popup-load',()=>42),42);
 await assert.rejects(privateP8UiStep('popup-load',()=>{throw provider;}),error=>privateP8FailureCause(error)==='p8-popup-load-timeout');
 await assert.rejects(privateP8UiStep('wallet-unlock',()=>{throw Error('private fixture');}),error=>privateP8FailureCause(error)==='p8-wallet-unlock-failed');
 await assert.rejects(privateP8UiStep('wallet-unlock',()=>{throw refusal;}),error=>error===refusal);
 assert.equal(privateP8FailureCause(Error('funding_browser_service_worker_timeout')),'p8-browser-service-worker-timeout');
});
test('locked browser startup waits before accepting a uniquely visible password field',async()=>{
 let visible=false;
 const lock={async waitFor(options){assert.equal(options.state,'visible');assert.equal(options.timeout,PRIVATE_P8_READINESS_MS);visible=true;},
  async count(){return visible?1:0;},async isVisible(){return visible;}};
 const page={getByTestId(id){assert.equal(id,'lockscreen-password-input');return lock;}};
 assert.equal(await waitForPrivateP8LockedWallet(page),lock);
 for(const changed of [
  {waitFor:async()=>{throw Error('fixture backend timing');}},
  {count:async()=>2},
  {isVisible:async()=>false},
 ]){
  await assert.rejects(waitForPrivateP8LockedWallet({getByTestId:()=>({...lock,...changed})}),error=>
   privateP8FailureCause(error)==='p8-original-wallet-not-locked');
 }
});
test('auto-lock setup returns to the Settings root if navigation restores a subpage',async()=>{
 for(const retainedSubpage of [false,true]){
  let selected=false,opened=false,root=false;
  const tab={async click(){root=opened||!retainedSubpage;opened=true;},and(){return {async waitFor(){assert.ok(opened);}};}};
  const select={async isVisible(){return root;},async selectOption(value){assert.ok(root);selected=value==='240';},async inputValue(){return selected?'240':'';}};
  const page={getByTestId(id){return id==='nav-tab-settings'?tab:select;},locator(){return {};}};
  await configurePrivateP8AutoLock(page);
  assert.ok(selected);
 }
});
test('swap entry activates only an available provider and waits for the native route',async()=>{
 for(const scenario of ['provider','restored-route','open-dialog','provider-disabled','state-changed']){
  let opened=scenario==='restored-route',activated=0;
  const route={isVisible:async()=>opened,waitFor:async()=>assert.ok(opened)};
  const provider={count:async()=>1,isVisible:async()=>true,isEnabled:async()=>scenario!=='provider-disabled',
   evaluate:async()=>{if(scenario==='state-changed')return false;activated++;opened=true;return true;}};
  const page={getByTestId:id=>id==='nav-tab-swap'?{click:async()=>{}}:id==='native-swap-route'?route:provider,
   locator:query=>query.includes('[role="dialog"]')?{count:async()=>Number(scenario==='open-dialog')}:
    {first:()=>({waitFor:async()=>{}})}};
  if(scenario==='open-dialog'||scenario==='provider-disabled'||scenario==='state-changed'){
   await assert.rejects(openNativeSwap(page),P8Refusal);
   assert.equal(activated,0);
  }else{
   assert.equal(await openNativeSwap(page),route);
   assert.equal(activated,Number(scenario==='provider'));
  }
 }
});
test('Debian machine preflight creates private fixtures and preserves core-dump isolation',()=>{
 const selected={pairId:'ltc-wow',remoteSourceDirectory:'/home/jw/src/smirk-private-p8-two-pair-20261118',remoteReviewPath:'/home/jw/Build/owner-public/runtime.json'};
 const command=privateP8RemoteCommand(selected,{sha256:h(2)},true);
 assert.match(command,/^umask 077 && ulimit -c 0 && exec /);
 assert.match(command,/'--run-machine'/);
});
test('only branded own static cause is public, external errors remain unknown',()=>{assert.equal(privateP8FailureCause(new P8Refusal('p8-source-closed')),'p8-source-closed');for(const error of [new Error('p8-source-closed'),new P8Refusal('private value with spaces'),new P8Refusal('p8-'+ 'x'.repeat(101))])assert.equal(privateP8FailureCause(error),'p8-unknown');});
test('four finite balance projections never convert loading or unavailable data into zero or input readiness',()=>{assert.equal(privateAliceBalanceProjection('btc','observed','100000').balanceAtoms,'100000');for(const asset of ['btc','ltc','wow','xmr']){for(const state of ['loading','unknown','hidden','absent']){const row=privateAliceBalanceProjection(asset,state,'999');assert.equal(row.balanceAtoms,null);assert.equal(row.inputReadiness,'unknown');assert.equal(row.chainConfirmation,'unknown');}}for(const amount of ['-1','1.1','01','18446744073709551616'])assert.throws(()=>privateAliceBalanceProjection('xmr','observed',amount));assert.throws(()=>privateAliceBalanceProjection('other','observed','1'));});

test('public helper preparation touches no browser storage and can finish before custody',async()=>{const prior=globalThis.chrome;globalThis.chrome={get storage(){assert.fail('module preparation read storage');}};try{await preparePrivateAssessment();}finally{if(prior===undefined)delete globalThis.chrome;else globalThis.chrome=prior;}});
const publicState=(now=Date.now())=>({cache:{fingerprint:'a'.repeat(64),backendUrl:'https://api.smirk.cash/api/v1',unlockedAt:now-10,sessionExpiresAtMs:now+60000,ltcAddress:'fixture-ltc-public',wowAddress:'fixture-wow-public',btcAddress:'fixture-btc-public',xmrAddress:'fixture-xmr-public'},backend:{url:'https://api.smirk.cash/api/v1',apiStyle:'namespaced',chosenAt:now-1000}});
const assessmentBinding=now=>({walletFingerprint:'a'.repeat(64),backend:'https://api.smirk.cash/api/v1',unlockedAfterMs:now-20});
function assessmentPage(state,after=state,{admitted=true,lockedOnHome=false}={}){
 let snapshots=0,home=false;
 return {evaluate:async()=>structuredClone(++snapshots===1?state:after),locator:()=>({first:()=>({waitFor:async()=>{}})}),getByTestId:id=>{
  if(id==='native-swap-route')return {count:async()=>1,getAttribute:async()=>String(admitted)};
  if(id==='nav-tab-home')return {click:async()=>{home=true;}};
  if(id==='lockscreen-password-input')return {count:async()=>home&&lockedOnHome?1:0};
  if(id.startsWith('asset-row-'))return {count:async()=>0};
  return {click:async()=>assert.fail('assessment left Home')};
 }};
}
test('Bob assessment joins a fresh actual public cache identity and exports only its three required hashes',async()=>{
 const now=Date.now(),state=publicState(now),value=await assessPrivateAliceUi(assessmentPage(state),()=>{},'bob',assessmentBinding(now));
 assert.equal(value.wallet,'bob');assert.equal(value.financialAuthority,false);assert.ok(value.assets.every(asset=>asset.balanceAtoms===null&&asset.inputReadiness==='unknown'));
 const {createHash}=await import('node:crypto'),digest=value=>createHash('sha256').update(value).digest('hex');
 assert.equal(value.publicIdentity.btcAddressSha256,digest(state.cache.btcAddress));assert.equal(value.publicIdentity.xmrAddressSha256,digest(state.cache.xmrAddress));
 assert.equal(value.publicIdentity.ltcAddressSha256,undefined);assert.equal(value.publicIdentity.wowAddressSha256,undefined);assert.match(value.publicIdentity.backendIdentity32,/^[0-9a-f]{64}$/);
 assert.ok(!JSON.stringify(value).includes(state.cache.btcAddress));assert.ok(!JSON.stringify(value).includes(state.cache.xmrAddress));
 const changed=structuredClone(state);changed.cache.xmrAddress+='different';await assert.rejects(assessPrivateAliceUi(assessmentPage(state,changed),()=>{},'bob',assessmentBinding(now)));
 await assert.rejects(assessPrivateAliceUi({getByTestId:()=>assert.fail('unsupported wallet touched UI')},()=>{},'carol'));
});
test('unadmitted wallet has unknown balances and no public-storage read or identity projection',async()=>{
 const page=assessmentPage(publicState(),undefined,{admitted:false});page.evaluate=()=>assert.fail('unadmitted public cache read');
 const value=await assessPrivateAliceUi(page,()=>{},'alice');assert.equal(value.wallet,null);assert.equal(value.publicIdentity,null);assert.ok(value.assets.every(row=>row.balanceAtoms===null));
});
test('public assessment reader requests only the source-owned cache and backend keys and returns no other fields',async()=>{
 const {tsImport}=await import('tsx/esm/api'),{PUBLIC_CACHE_KEY}=await tsImport(new URL('../../extension/src/background/dapp/provider.ts',import.meta.url).href,import.meta.url),{BACKEND_CONFIG_KEY}=await tsImport(new URL('../../core/src/api/backend-config.ts',import.meta.url).href,import.meta.url);
 const state=publicState(),prior=globalThis.chrome;let read=false;
 globalThis.chrome={storage:{local:{get:async keys=>{assert.ok(Array.isArray(keys));assert.ok(keys.includes(PUBLIC_CACHE_KEY)&&keys.includes(BACKEND_CONFIG_KEY));assert.ok(keys.every(key=>[PUBLIC_CACHE_KEY,BACKEND_CONFIG_KEY].includes(key)));read=true;return {[PUBLIC_CACHE_KEY]:{...state.cache,addresses:{ltc:state.cache.ltcAddress,wow:state.cache.wowAddress,btc:state.cache.btcAddress,xmr:state.cache.xmrAddress},publicKeys:{public:true},nostrPublicKey:'public-nostr'},[BACKEND_CONFIG_KEY]:state.backend,unrelated:{mustNotEscape:true}};}}}};
 try{const result=await readPrivateAssessmentPublicState({evaluate:(fn,args)=>fn(args)});assert.equal(read,true);assert.equal(result.cache.ltcAddress,state.cache.ltcAddress);assert.equal(result.cache.publicKeys,undefined);assert.equal(result.cache.nostrPublicKey,undefined);assert.equal(result.unrelated,undefined);assert.equal(result.cache.xmrAddress,undefined);
 const bob=await readPrivateAssessmentPublicState({evaluate:(fn,args)=>fn(args)},'bob');assert.equal(bob.cache.xmrAddress,state.cache.xmrAddress);assert.equal(bob.cache.ltcAddress,undefined);}finally{if(prior===undefined)delete globalThis.chrome;else globalThis.chrome=prior;}
});
test('only the enrolled Bob default can identify a live backend without a saved choice',async()=>{
 const now=Date.now(),state=publicState(now),binding=assessmentBinding(now);
 const saved=await privateAlicePrechargeIdentity(state,state,binding,now,'bob');
 state.backend=null;
 binding.enrolledDefault={url:binding.backend,apiStyle:'namespaced',authenticatedFingerprint:binding.walletFingerprint,
  artifactSha256:'c0fd6587531fb61c5be6fcc3a3a52d5f9a75199a30898f930ab6341d5bb03d00',
  backendChunkSha256:'69abf1be4f89d2ec821598d07b1982778a6b70cdc76ce82dbe048db96c0387af'};
 assert.deepEqual(await privateAlicePrechargeIdentity(state,state,binding,now,'bob'),saved);
 for(const [key,wrong] of [['authenticatedFingerprint',null],['artifactSha256',h(1)],['backendChunkSha256',h(2)],
                           ['url','https://other.invalid/api/v1'],['apiStyle','flat']]){
  const changed={...binding,enrolledDefault:{...binding.enrolledDefault,[key]:wrong}};
  await assert.rejects(privateAlicePrechargeIdentity(state,state,changed,now,'bob'));
 }
 for(const backend of [false,{},undefined,{url:binding.backend,apiStyle:'flat',chosenAt:now}]){
  const changed={...state,backend};
  await assert.rejects(privateAlicePrechargeIdentity(changed,changed,binding,now,'bob'));
 }
 await assert.rejects(privateAlicePrechargeIdentity(state,state,binding,now,'alice'));
});

test('stale, foreign, expired or changed public wallet/backend state refuses instead of reporting usable precharge identity',async()=>{
 const now=Date.now(),state=publicState(now),binding=assessmentBinding(now);
 const changes=[v=>v.cache.fingerprint='b'.repeat(64),v=>v.cache.unlockedAt=binding.unlockedAfterMs-1,v=>v.cache.unlockedAt=now+1,v=>v.cache.sessionExpiresAtMs=now,v=>v.cache.backendUrl='https://other.invalid/api/v1',v=>v.backend.url='https://other.invalid/api/v1',v=>v.backend.apiStyle='flat',v=>v.backend.chosenAt=now+1,v=>v.cache=null,v=>v.backend=null];
 for(const change of changes){const invalid=structuredClone(state);change(invalid);await assert.rejects(privateAlicePrechargeIdentity(invalid,invalid,binding,now));}
 for(const change of [v=>v.cache.unlockedAt++,v=>v.cache.ltcAddress+='changed',v=>v.cache.wowAddress+='changed',v=>v.backend.chosenAt++]){const after=structuredClone(state);change(after);await assert.rejects(privateAlicePrechargeIdentity(state,after,binding,now));}
 await assert.rejects(privateAlicePrechargeIdentity(state,state,{...binding,unlockedAfterMs:now-10000},now+5000));
 await assert.rejects(assessPrivateAliceUi(assessmentPage(state,state,{lockedOnHome:true}),()=>{},'alice',binding));
});

test('BTC cannot touch historical Alice custody even when the LTC source entry is closed',()=>{
 const original={profile:'/home/jw/Build/original/alice-profile',ownerDirectory:'/home/jw/Build/old-alice-owner',walletFingerprint:h(1),extensionId:'a'.repeat(32)};
 const policy={custody:{walletRole:'bob',...BOB_FUNDED_CUSTODY}},review={pairId:'btc-xmr',walletFingerprint:h(2)};
 assertPrivateP8Custody(policy,review,original);
 for(const [key,value]of [['profile',original.profile],['ownerDirectory',original.ownerDirectory],['profile',original.ownerDirectory+'/nested']])assert.throws(()=>assertPrivateP8Custody({...policy,custody:{...policy.custody,[key]:value}},review,original));
 assert.throws(()=>assertPrivateP8Custody(policy,{...review,walletFingerprint:original.walletFingerprint},original));
 const legacy={custody:{walletRole:'alice',profile:original.profile,ownerDirectory:original.ownerDirectory}};assertPrivateP8Custody(legacy,{pairId:'ltc-wow',walletFingerprint:original.walletFingerprint,extensionId:original.extensionId},original);
 assert.throws(()=>assertPrivateP8Custody({...legacy,custody:{...legacy.custody,profile:policy.custody.profile}},{pairId:'ltc-wow',walletFingerprint:original.walletFingerprint,extensionId:original.extensionId},original));
});


test('both enrolled profiles have fixed identities and reject every occupied Chromium singleton',async t=>{
 const root=mkdtempSync(join(tmpdir(),'smirk-profile-absence-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const aliceProfile=join(root,'alice'),bobProfile=join(root,'bob');
 for(const profile of [aliceProfile,bobProfile])mkdirSync(profile);
 const identity=async path=>({path});
 const scope={aliceProfile,bobProfile,aliceIdentitySha:hash(canonicalBytes(await identity(aliceProfile))),
  bobIdentitySha:hash(canonicalBytes(await identity(bobProfile)))};
 await checkPrivateP8BobQuiescence(scope,identity);
 for(const profile of [aliceProfile,bobProfile])for(const singleton of ['SingletonLock','SingletonSocket','SingletonCookie']){
  const path=join(profile,singleton);
  symlinkSync('absent-target',path);
  await assert.rejects(checkPrivateP8BobQuiescence(scope,identity),P8Refusal);
  unlinkSync(path);
 }
 await assert.rejects(checkPrivateP8BobQuiescence({...scope,bobIdentitySha:scope.aliceIdentitySha},identity),P8Refusal);
});

test('Bob owns both leases before proceeding and releases them in reverse order after retirement',async()=>{
 const events=[];
 const acquire=async scope=>{
  events.push(`take ${scope}`);
  return async known=>{events.push(`${known?'release':'retain'} ${scope}`);if(!known)throw Error('retirement unknown');};
 };
 const check=async()=>events.push('check profiles');
 const release=await acquirePrivateP8BobOwners('shared','bob',check,acquire);
 assert.deepEqual(events,['take shared','take bob','check profiles']);
 await release(true);
 assert.deepEqual(events.slice(-2),['release bob','release shared']);
 const retain=await acquirePrivateP8BobOwners('shared','bob',check,acquire);
 await assert.rejects(retain(false));
 assert.deepEqual(events.slice(-2),['retain bob','retain shared']);
 const occupied=async scope=>{if(scope==='bob')throw Error('busy');return acquire(scope);};
 await assert.rejects(acquirePrivateP8BobOwners('shared','bob',check,occupied));
 assert.deepEqual(events.slice(-2),['take shared','release shared']);
 await assert.rejects(acquirePrivateP8BobOwners('shared','bob',async()=>{throw Error('busy profile');},acquire));
 assert.deepEqual(events.slice(-2),['release bob','release shared']);
});

test('minimum stock bid approval expires after 180 seconds and reserves time to relock before offer expiry',async()=>{
 const {minimumApprovalPayload}=await import('./native-p8-minimum-bid-review.mjs');
 const check=(observedAt,validUntil)=>{
  const receipt={observedAt,validUntil,bidId28:'7'.repeat(56)};
  const decision={schema:1,kind:'independent-stock-pre-accept-review',decision:'approved',reviewSha256:hash(canonicalBytes(receipt)),financialAuthority:false};
  assert.ok(minimumApprovalPayload(receipt,decision,validUntil-1));
  assert.throws(()=>minimumApprovalPayload(receipt,decision,validUntil));
  assert.throws(()=>minimumApprovalPayload({...receipt,bidId28:'8'.repeat(56)},decision,observedAt));
  assert.throws(()=>minimumApprovalPayload(receipt,{...decision,decision:'pending'},observedAt));
 };
 const lastDecision=1795651023-(4*PRIVATE_P8_READINESS_MS+15000)/1000-1;
 check(1795640000,1795640180);check(lastDecision-10,lastDecision);
});

test('minimum pre-accept refusal waits for the checked remote terminal and normal SSH exit',async()=>{
 const {runInNewContext}=await import('node:vm'),{EventEmitter}=await import('node:events'),{PassThrough}=await import('node:stream');
 const {runPrivateP8Owner}=await import('./native-p8-owner.mjs'),{servePrivateP8Stock}=await import('./native-p8-stock-bridge.mjs');
 const {MINIMUM_LTC_CASE,exact,need,PRIVATE_P8_READINESS_MS}=await import('./native-p8-live-policy.mjs');
 for(const mismatch of [false,true]){
  const timeline=[],case32=MINIMUM_LTC_CASE,pairId='ltc-wow',review={case32,pairId,mode:'run',validUntil:Date.now()+30000,controllerSourceCommit40:'c'.repeat(40)};
  const child=new EventEmitter(),broker=new EventEmitter();
  Object.assign(child,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:()=>timeline.push('ssh-stop')});
  broker.kill=()=>timeline.push('broker-stop');
  const serve=runInNewContext('('+servePrivateP8Stock.toString()+')',{Buffer,join,homedir:()=>'/unused',canonicalBytes,exact,need,P8Refusal,MINIMUM_LTC_CASE,
   validateActualAliceStockFacts(){},materializePrivateP8StockData(){return {reviewSha256:'a'.repeat(64)};},
   async waitMinimumBidApproval(){throw new P8Refusal('p8-bid-review-declined');},
  });
  const source=runPrivateP8Owner.toString().replace("await import('./basicswap-native-mainnet-leader.mjs')","stockModule");
  const run=runInNewContext('('+source+')',{Buffer,join,hash,need,canonicalBytes,exact,PassThrough,MINIMUM_LTC_CASE,PRIVATE_P8_READINESS_MS,setTimeout,clearTimeout,
   process:{platform:'darwin',env:{},on(){},off(){}},publicFile:()=>Buffer.from('owner'),assertPrivateP8StockInputs(){},
   stockModule:{checkPrivateP8StockOwnerSource(){},openPrivateP8StockOwner(){assert.fail('review refusal reached stock');}},
   privateP8MachineSelection:()=>({}),privateP8RemoteCommand:()=>'',servePrivateP8Stock:serve,
   spawn(){queueMicrotask(()=>child.stdout.write(canonicalBytes({schema:1,phase:'ready',case32,pairId})));return child;},
   startMachineBroker(){queueMicrotask(()=>broker.emit('close',0,null));return broker;},
  });
  child.stdin.on('data',raw=>{
   const row=JSON.parse(raw);
   if(row.phase==='machine-broker-retired'){
    child.stdout.write(canonicalBytes({schema:1,sequence:1,method:'accept',case32,pairId,facts:{}}));return;
   }
   assert.equal(row.ok,false);assert.equal(row.cause,'p8-stock-bid-review-declined');
   timeline.push('decline');
   setTimeout(()=>{
    timeline.push('remote-relock-and-retire');child.stdout.write(canonicalBytes({schema:1,kind:'private-p8-live-result',case32,pairId,ok:false,
     cause:mismatch?'p8-retirement-unknown':row.cause,financialAuthority:false}));
    child.emit('exit',0,null);child.emit('close',0,null);
   },10);
  });
  const expected=mismatch?'p8-pre-accept-retirement-unknown':'p8-stock-bid-review-declined';
  await assert.rejects(run({root:'/unused',input:{sha256:'a'.repeat(64)},review,policy:{stockOwnerSha256:hash(Buffer.from('owner'))}}),e=>e.message===expected);
  assert.deepEqual(timeline,['decline','remote-relock-and-retire']);
 }
});

test('minimum approval verifies the open files and refuses a signing-file substitution',async t=>{
 const fs=await import('node:fs'),crypto=await import('node:crypto'),{runInNewContext}=await import('node:vm');
 const dir=mkdtempSync(join(tmpdir(),'smirk-signature-fixture-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const text=fs.readFileSync(new URL('./native-p8-minimum-bid-review.mjs',import.meta.url),'utf8');
 const start=text.indexOf('function verifyMinimumSignature('),end=text.indexOf('export function verifyMinimumBidApproval',start);
 assert.ok(start>=0&&end>start);
 const ns='synthetic-approval',payload=Buffer.from('synthetic decision'),principal='smirk-mac-stock-budget';
 const word32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
 const field=v=>{const b=Buffer.from(v);return Buffer.concat([word32(b.length),b]);};
 const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
 const key=Buffer.concat([field('ssh-ed25519'),field(publicKey.export({format:'der',type:'spki'}).subarray(-32))]);
 const allowed=Buffer.from(principal+' ssh-ed25519 '+key.toString('base64')+'\n');
 const fields=Buffer.concat([field(ns),field(''),field('sha512')]);
 const raw=Buffer.concat([Buffer.from('SSHSIG'),fields,field(crypto.createHash('sha512').update(payload).digest())]);
 const sig=Buffer.concat([field('ssh-ed25519'),field(crypto.sign(null,raw,privateKey))]);
 const wire=Buffer.concat([Buffer.from('SSHSIG'),word32(1),field(key),fields,field(sig)]);
 const signature=Buffer.from('-----BEGIN SSH SIGNATURE-----\n'+wire.toString('base64').match(/.{1,70}/g).join('\n')+'\n-----END SSH SIGNATURE-----\n');
 const path=join(dir,'pre-accept-allowed-signers');
 fs.writeFileSync(path,allowed,{mode:0o600});fs.writeFileSync(join(dir,'pre-accept-approval.sig'),signature,{mode:0o600});
 const run=(substitute,bytes)=>runInNewContext('('+text.slice(start,end)+')',{...fs,join,hash,process,Buffer,minimumBidDirectory:dir,minimumReviewNamespace:ns,
  need:(ok,cause)=>{if(!ok)throw Error(cause);},ALLOWED:hash(allowed),spawnSync:(command,args,options)=>{
   assert.equal(args[args.indexOf('-f')+1],'/dev/fd/3');assert.equal(args[args.indexOf('-s')+1],'/dev/fd/4');
   if(substitute){fs.renameSync(path,path+'.old');fs.writeFileSync(path,allowed,{mode:0o600});}
   return spawnSync(command,args,options);
  }})(bytes);
 run(false,payload);assert.throws(()=>run(false,Buffer.from('different')),/signature/);
 assert.throws(()=>run(true,payload),/custody-changed/);
});
