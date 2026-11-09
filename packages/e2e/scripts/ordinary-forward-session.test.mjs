import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {createOrdinarySessionDriver,exerciseOrdinaryClaimCredit,ordinaryUiFailure,ordinaryBidObservation,ordinaryCreditFailure} from './ordinary-forward-session-driver.mjs';
import {followerQualificationModule,runOrdinarySessionQualification,closedForwardReverseModule} from './basicswap-native-follower-wallet.mjs';
import {ordinarySessionProfile,ORDINARY_SESSION_PROFILE} from './ordinary-forward-session-profile.mjs';

const fixturePath=new URL('../fixtures/ordinary-forward-session.tsx',import.meta.url);
test('the ordinary profile stays closed until an actual coherent artifact association is reviewed',async()=>{
 if(ORDINARY_SESSION_PROFILE===null)assert.throws(()=>ordinarySessionProfile());else assert.equal(ordinarySessionProfile(),ORDINARY_SESSION_PROFILE);
 await assert.rejects(runOrdinarySessionQualification([],{}));
});
test('ordinary UI keeps every admitted product byte and legacy instrumentation remains explicitly separate',()=>{
 const source='// Unicode and exact newline are preserved: ✓\nexport const product=Object.freeze({});\n';
 assert.equal(followerQualificationModule(source,true),source);
 assert.ok(followerQualificationModule(source,false).startsWith(source));
 assert.notEqual(followerQualificationModule(source,false),source);
 assert.throws(()=>followerQualificationModule(source,'true'));
});
test('the fixture establishes its host before constructing the public Session and never installs method hooks',async()=>{
 const source=await readFile(fixturePath,'utf8'),tree=ts.createSourceFile('ordinary.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const forbidden=[];const visit=node=>{
  if(ts.isBinaryExpression(node)&&ts.isPropertyAccessExpression(node.left)&&node.left.expression.getText(tree).includes('.prototype'))forbidden.push(node);
  if(ts.isCallExpression(node)&&node.expression.getText(tree)==='Object.defineProperty')forbidden.push(node);
  ts.forEachChild(node,visit);
 };visit(tree);assert.deepEqual(forbidden,[]);
 const fn=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='initializeRole');assert.ok(fn);
 const js=ts.transpileModule(fn.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText.replaceAll('import(', 'load(');
 let host=false;const events=[],stop={};const wallet={keys:{wow:{publicSpendKey:new Uint8Array(32),publicViewKey:new Uint8Array(32)}},sessionExpiresAtMs:0};
 const api={setBaseUrl(){},setWalletApiStyle(){},getBackendGeneration(){return 1}};
 const keystore={async lock(){},async createWallet(){events.push('wallet');return wallet},async installLtcSpendLedger(){},async installWowSpendLedger(){}};
 const load=async name=>{
  assert.equal(host,true,'A module reached the Chrome host before it existed');
  if(name.endsWith('/singletons'))return {walletKeystore:keystore,storage:{async set(){}}};
  if(name.endsWith('/session-signing'))return {async ensureSessionSecrets(){}};
  if(name==='@smirk/core')return {chainProviders:{setUtxo(){},setLws(){}},SmirkUtxoProvider:class{},SmirkLwsProvider:class{}};
  if(name.endsWith('/native-swap-session'))return {NativeSwapSession:class{constructor(){events.push('public-session');throw stop}}};
  if(name.endsWith('/routes/native-swap'))return {NativeSwapRoute:()=>null};
  if(name.endsWith('/native-swap-policy'))return {readNativeSwapSourcePolicy:()=>({})};
  throw Error('Unadmitted fixture import');
 };
 const invoke=new Function('check','installChromeStorage','fetch','initializeWithArtifactDigest','load','generateMnemonicPhrase','api','writeBackendConfig','bytesToHex','publicOutputFixture',`let wallet,manager,root,phase,closeWallet,NativeSwapRoute,policy;${js};return initializeRole`)(value=>assert.ok(value),()=>{host=true;events.push('host')},async()=>({ok:true,arrayBuffer:async()=>new ArrayBuffer(0)}),async()=>{events.push('wallet-artifact')},load,()=> 'disposable',api,async()=>{},()=> '00'.repeat(32),()=>({unspent:{},random:{}}));
 const oldLocation=globalThis.location;globalThis.location={protocol:'http:',hostname:'127.0.0.1',port:'9000',origin:'http://127.0.0.1:9000'};
 try{await assert.rejects(invoke({role:'follower',password:'a'.repeat(64),epoch:1}),error=>error===stop)}finally{if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation}
 assert.deepEqual(events,['host','wallet-artifact','wallet','public-session']);
});
test('the UI driver reaches claim only through rendered controls and refuses direct delegation',async()=>{
 const raw=[],clicks=[];const current={busy:false,closed:false,notice:null,takerAvailability:'available',taker:null};
 const absent={isVisible:async()=>false,count:async()=>0};
 const page={evaluate:async()=>structuredClone(current),getByTestId:id=>{
  if(['native-taker-prepare-claim','native-taker-dispatch-claim'].includes(id))return {first(){return this},waitFor:async()=>{},click:async()=>{
   clicks.push(id);current.taker.phase=id.endsWith('prepare-claim')?'claim-ready':'claim-submitted';current.taker.economic={metadata:{session32:'1'.repeat(64)},effect:{kind:'claim',outcome:'submitted'}};
  }};
  return absent;
 }};
 const driver=createOrdinarySessionDriver({state:()=>({events:[]}),relay:'ws://127.0.0.1:9000/relay',raw:async(_page,name)=>{raw.push(name);return {productInstrumentation:false}}});
 await driver.perform(page,'initializeRole',[{role:'follower',password:'disposable'}]);
 current.taker={phase:'deposit-observed',busy:false,foregroundSuspended:false,messages:[{stage:'claim'}]};
 const value=await driver.perform(page,'followerClaim',[]);assert.equal(value.dispatched.effect.kind,'claim');
 assert.deepEqual(clicks,['native-taker-prepare-claim','native-taker-dispatch-claim']);assert.deepEqual(raw,['initializeRole']);
 await assert.rejects(driver.perform(page,'dispatchNativeDirect',[]));
 const repeat=await driver.perform(page,'rejectRepeatBroadcast',[]);assert.equal(repeat.refused,true);
 const facts=await driver.perform(page,'uiFacts',[]);assert.equal(facts.productGeneratedClaim,true);assert.equal(facts.productInstrumentation,false);assert.equal(facts.twoOrdinaryProductRolesQualified,false);
});
test('credit choreography clears completion for unavailable and changed synthetic evidence without rebroadcast',async()=>{
 const state={claimPosts:1,claimSourceMode:'normal'},observed=[];let installed=false;
 const perform=async(_page,name)=>{if(name==='followerClaimObservation')return {nativeClaimObservation:true};assert.equal(name,'observeClaimCredit');observed.push(state.claimSourceMode);const value=state.claimSourceMode!=='normal'?'unknown':installed?'verified':'waiting';return {state:value,completed:value==='verified',transaction32:'1'.repeat(64),receivedAtoms:'100',feeAtoms:'1',confirmations:value==='verified'?6:0,minimumConfirmations:6,chainworkVerified:false,financialAuthority:false}};
 const result=await exerciseOrdinaryClaimCredit(perform,{},state,async()=>{installed=true});
 assert.deepEqual(result.stages.map(row=>row.state),['waiting','unknown','verified','unknown','verified']);
 assert.equal(result.reportedAnchorChangeDowngraded,true);assert.equal(result.liveReorgQualified,false);assert.equal(state.claimPosts,1);assert.equal(state.claimSourceMode,'normal');
 assert.ok(observed.includes('reported-anchor-change'));
});
test('credit source faults restore their control mode even when a UI assertion fails',async()=>{
 const state={claimPosts:1,claimSourceMode:'normal'};
 await assert.rejects(exerciseOrdinaryClaimCredit(async()=>({state:'waiting',completed:false}),{},state,async()=>{}));
 assert.equal(state.claimSourceMode,'normal');
});

test('UI failures retain known causes without reading private error getters or text',()=>{
 let accessed=false;const hostile={get ordinaryUiCause(){accessed=true;throw Error('PRIVATE_CANARY')},message:'PRIVATE_CANARY'};
 const value=ordinaryUiFailure(hostile,'PRIVATE_CANARY');assert.equal(accessed,false);assert.equal(value.uiCause,'unknown');assert.equal(value.uiStage,'unknown');assert.ok(!JSON.stringify(value).includes('PRIVATE_CANARY'));
 assert.equal(ordinaryUiFailure({ordinaryUiCause:'changed'},'followerClaim').uiCause,'changed');
});

test('every reverse raw import remains a throwing denial in the forward qualification',async()=>{
 const {PUBLIC_PEER_HOST_IMPORTS}=await import('./basicswap-owned-peer-worker.mjs');
 const module=await import('data:text/javascript;base64,'+Buffer.from(closedForwardReverseModule()).toString('base64'));
 for(const name of PUBLIC_PEER_HOST_IMPORTS['@smirk/internal/protocol-reverse-owner']){assert.equal(typeof module[name],'function');assert.throws(()=>module[name]());}
 for(const value of Object.values(module))assert.throws(()=>value());
});


test('bid diagnostics expose only bounded public state and author equality',()=>{
 const privateMarker='PRIVATE_CANARY';const author='a'.repeat(64);
 const view={busy:false,notice:null,taker:{phase:'awaiting-ack',busy:false,listening:false,foregroundSuspended:true,acks:[],accepts:[],messages:[],privateKey:privateMarker}};
 const events=[JSON.stringify({pubkey:author,created_at:1,content:privateMarker}),JSON.stringify({pubkey:author,created_at:100,content:privateMarker})];
 const observation=ordinaryBidObservation(view,'listen-ack',events,110);
 assert.equal(observation.phase,'awaiting-ack');assert.equal(observation.foregroundSuspended,true);assert.equal(observation.lastEventMatchesOfferAuthor,true);assert.equal(observation.lastEventAgeSeconds,10);
 const projected=ordinaryUiFailure({ordinaryBidObservation:{...observation,privateKey:privateMarker},ordinaryUiCause:'deadline'},'followerBid');
 assert.equal(projected.uiBidObservation.checkpoint,'listen-ack');assert.ok(!JSON.stringify(projected).includes(privateMarker));assert.ok(!JSON.stringify(projected).includes(author));
 assert.equal(ordinaryBidObservation(view,'PRIVATE_CANARY',['bad'],NaN).lastEventAgeSeconds,null);
 let accessed=false;const result=ordinaryUiFailure({get ordinaryBidObservation(){accessed=true;throw Error(privateMarker)}},'followerBid');assert.equal(accessed,false);assert.equal(result.uiBidObservation,null);
});


test('bid diagnostics preserve the original frozen failure and unavailable state',async()=>{
 for(const stateUnavailable of [false,true]){
  const original=Object.freeze(new Error('original operation failure'));let views=0;
  const absent={isVisible:async()=>false};
  const page={getByTestId:()=>absent,evaluate:async()=>{if(views++===0)throw original;return {taker:{phase:'awaiting-ack'}}}};
  const driver=createOrdinarySessionDriver({state:()=>{if(stateUnavailable)throw Error('retired state');return {events:[]}},relay:'ws://127.0.0.1:9000/relay',raw:async()=>{}});
  await assert.rejects(driver.perform(page,'followerBid',[]),error=>error===original);
 }
});


test('credit mismatch diagnostics retain public states without payloads or getters',async()=>{
 const state={claimPosts:1};let caught;
 try{await exerciseOrdinaryClaimCredit(async()=>({state:'unknown',reason:'verification-refused',phase:'claim-submitted',completed:false,privateKey:'PRIVATE_CANARY'}),{},state,async()=>{})}catch(error){caught=error}
 assert.ok(caught);const value=ordinaryCreditFailure(caught);assert.equal(value.uiCreditObservation.expected,'waiting');assert.equal(value.uiCreditObservation.observed,'unknown');assert.equal(value.uiCreditObservation.reason,'verification-refused');assert.equal(value.uiCreditObservation.claimPostsUnchanged,true);assert.ok(!JSON.stringify(value).includes('PRIVATE_CANARY'));
 let accessed=false;assert.deepEqual(ordinaryCreditFailure({get ordinaryCreditObservation(){accessed=true;throw Error('PRIVATE_CANARY')}}),{});assert.equal(accessed,false);
});
