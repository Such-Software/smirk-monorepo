import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {isPrivateAliceCreatedRecoveryMode,nativeSwapProductPlugin,publicNativeReleaseRoles,validatePrivateDesktopCandidate} from '../../../native-swap-product-plugin';
import {currentOrdinaryReverseMakerAdmission,currentHistoricalReverseMakerSupport,currentOrdinaryReverseRequesterAdmission,currentHistoricalReverseRequesterSupport} from '../../../../core/src/internal/native-ordinary-reverse-admission';
import {currentPrivateDesktopCandidatePin,type PrivateDesktopCandidatePin} from '../../../../core/src/internal/native-private-desktop-candidate';
const h=(c:string)=>c.repeat(64);
const historyKey='import.meta.__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__';
const source={algorithmId:'BasicSwap/LTC-WOW/reverse-settlement/v1' as const,nativeInputsDigest32:h('1'),productWasmDigest32:h('2'),productGlueDigest32:h('3'),walletWasmDigest32:h('4')};
const target={schema:1 as const,reviewSha256:h('5'),surface:'desktop' as const,appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main' as const,bundleTypes:['app' as const],source};
const initial={...target,purpose:'ordinary-reverse-requester' as const,limits:{ltcPrincipalAtoms:'110000',wowPrincipalAtoms:'11000000000',ltcFundingFeeAtoms:'10000',wowDepositFeeAtoms:'2000000000',wowSweepFeeAtoms:'2000000000'}};
const historical={...target,purpose:'historical-reverse-requester' as const};
const bytes=Buffer.from(JSON.stringify({schema:1,kind:'private-desktop-reverse-requester-candidate',initial,historical}));
const pin:PrivateDesktopCandidatePin={evidenceSha256:createHash('sha256').update(bytes).digest('hex'),initial,historical};
const metadata:any={selector:'browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse',sourceManifestSha256:h('1'),wasmSha256:h('2'),moduleSha256:h('3')};
test('default runtime injection leaves desktop roles closed',()=>{
 assert.equal(currentOrdinaryReverseMakerAdmission('desktop'),null);
 assert.equal(currentHistoricalReverseMakerSupport('desktop'),null);
 assert.equal(currentOrdinaryReverseRequesterAdmission('desktop'),null);
 assert.equal(currentHistoricalReverseRequesterSupport('desktop'),null);
 assert.equal(currentOrdinaryReverseRequesterAdmission('browser'),null);
 assert.equal(currentOrdinaryReverseMakerAdmission('browser'),null);
 assert.ok(currentHistoricalReverseMakerSupport('browser'));
 assert.ok(currentHistoricalReverseRequesterSupport('browser'));
});
test('only exact source-pinned requester pair, matching product and wallet validates',()=>{
 const result=JSON.parse(validatePrivateDesktopCandidate(pin,bytes,metadata,h('4')));
 assert.deepEqual(result,{evidenceSha256:pin.evidenceSha256,initial,historical});
 for(const change of [()=>validatePrivateDesktopCandidate(null,bytes,metadata,h('4')),()=>validatePrivateDesktopCandidate({...pin,evidenceSha256:h('6')},bytes,metadata,h('4')),()=>validatePrivateDesktopCandidate(pin,Buffer.from('{}'),metadata,h('4')),()=>validatePrivateDesktopCandidate(pin,bytes,{...metadata,selector:'browser-funded-leader'},h('4')),()=>validatePrivateDesktopCandidate(pin,bytes,{...metadata,moduleSha256:h('6')},h('4')),()=>validatePrivateDesktopCandidate(pin,bytes,{...metadata,wasmSha256:h('6')},h('4')),()=>validatePrivateDesktopCandidate(pin,bytes,{...metadata,sourceManifestSha256:h('6')},h('4')),()=>validatePrivateDesktopCandidate(pin,bytes,metadata,h('6'))])assert.throws(change);
});
test('role, surface, evidence row and historical match are mandatory',()=>{
 for(const mutate of [(x:any)=>x.initial.purpose='ordinary-reverse-maker',(x:any)=>x.initial.surface='browser',(x:any)=>x.historical.source.walletWasmDigest32=h('6'),(x:any)=>x.initial.limits.ltcPrincipalAtoms='0',(x:any)=>x.historical.appVersion='0.3.1',(x:any)=>x.historical.bundleTypes=['deb'],(x:any)=>x.historical.reviewSha256=h('9'),(x:any)=>{x.initial.appVersion='0.3.1';x.historical.appVersion='0.3.1';},(x:any)=>{x.initial.bundleTypes=['deb'];x.historical.bundleTypes=['deb'];}]){
  const candidate=structuredClone({schema:1,kind:'private-desktop-reverse-requester-candidate',initial,historical});mutate(candidate);
  const data=Buffer.from(JSON.stringify(candidate));const altered:any={initial:candidate.initial,historical:candidate.historical,evidenceSha256:createHash('sha256').update(data).digest('hex')};
  assert.throws(()=>validatePrivateDesktopCandidate(altered,data,metadata,h('4')));
 }
 assert.throws(()=>validatePrivateDesktopCandidate({...pin,initial:{...initial,reviewSha256:h('6')}},bytes,metadata,h('4')));
});
test('reserved candidate define refuses configuration and post-resolution injection',()=>{
 const plugin:any=nativeSwapProductPlugin();const key='import.meta.__SMIRK_PRIVATE_DESKTOP_REVERSE_REQUESTER__';
 assert.equal(plugin.config({},{command:'build'}).define[key],'null');
 assert.throws(()=>plugin.config({define:{[key]:'{}'}},{command:'build'}));
 const resolved:any={command:'build',define:{...plugin.config({},{command:'build'}).define}};plugin.configResolved(resolved);resolved.define[key]='{}';
 assert.throws(()=>plugin.buildStart());assert.throws(()=>plugin.generateBundle.handler({},{}));
});
test('candidate input cannot select browser or an invalid desktop product',()=>{
 const oldCandidate=process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE,oldNative=process.env.SMIRK_NATIVE_SWAP_ADMISSION,oldDigest=process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
 try{process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE='/synthetic';process.env.SMIRK_NATIVE_SWAP_ADMISSION='/synthetic';process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256=h('1');
  assert.throws(()=>(nativeSwapProductPlugin() as any).config({},{command:'build'}),/desktop build/);
  assert.throws(()=>(nativeSwapProductPlugin('desktop') as any).config({},{command:'build'}));
 }finally{for(const [key,value] of [['SMIRK_PRIVATE_DESKTOP_CANDIDATE',oldCandidate],['SMIRK_NATIVE_SWAP_ADMISSION',oldNative],['SMIRK_NATIVE_SWAP_ADMISSION_SHA256',oldDigest]] as const){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});

test('private runtime selection remains closed unless injected bytes match the pinned desktop pair',async()=>{
 const ts=(await import('typescript')).default;const {readFile}=await import('node:fs/promises');
 const raw=await readFile(new URL('../../../../core/src/internal/native-ordinary-reverse-admission.ts',import.meta.url),'utf8');
 const ast=ts.createSourceFile('admission.ts',raw,ts.ScriptTarget.Latest,true);const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='privateRequester');assert.ok(fn);
 const text=fn.getText(ast).replace('privateDesktopInjection','externalInjected');
 const js=ts.transpileModule(text+';return privateRequester',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 let injected:unknown=JSON.stringify({evidenceSha256:pin.evidenceSha256,initial,historical}),active:PrivateDesktopCandidatePin|null=pin;
 const run=()=>new Function('currentPrivateDesktopCandidatePin','externalInjected','fail','parseOrdinaryReverseSupport',js)(()=>active,injected,()=>{throw Error('schema')},(value:unknown)=>value) as (surface:string,kind:string)=>unknown;
 assert.deepEqual(run()('desktop','initial'),initial);assert.deepEqual(run()('desktop','historical'),historical);assert.equal(run()('browser','initial'),null);
 active=null;assert.equal(run()('desktop','initial'),null);active=pin;injected=null;assert.equal(run()('desktop','initial'),null);
 injected=JSON.stringify({evidenceSha256:h('9'),initial,historical});assert.throws(()=>run()('desktop','initial'));
 const wrongHistory={...historical,appVersion:'0.3.1'};active={...pin,historical:wrongHistory};injected=JSON.stringify({evidenceSha256:pin.evidenceSha256,initial,historical:wrongHistory});assert.throws(()=>run()('desktop','initial'));
});

test('captured candidate source is deeply frozen',async()=>{const ts=(await import('typescript')).default;const {readFile}=await import('node:fs/promises');const raw=await readFile(new URL('../../../../core/src/internal/native-private-desktop-candidate.ts',import.meta.url),'utf8');const ast=ts.createSourceFile('pin.ts',raw,ts.ScriptTarget.Latest,true);const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='freezeTree');assert.ok(fn);const js=ts.transpileModule(fn.getText(ast)+';return freezeTree',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;const freeze=new Function(js)();const value=structuredClone(pin);freeze(value);assert.ok(Object.isFrozen(value)&&Object.isFrozen(value.initial)&&Object.isFrozen(value.initial.source)&&Object.isFrozen(value.historical.bundleTypes));});

test('actual build hooks admit only the fixed test pin and recheck evidence and defines',async()=>{
 const ts=(await import('typescript')).default,{readFile}=await import('node:fs/promises');
 const raw=await readFile(new URL('../../../native-swap-product-plugin.ts',import.meta.url),'utf8');const ast=ts.createSourceFile('plugin.ts',raw,ts.ScriptTarget.Latest,true);
 const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='nativeSwapProductPlugin');assert.ok(fn);
 const js=ts.transpileModule(fn.getText(ast).replace(/^export /,'')+';return nativeSwapProductPlugin',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 let evidence=bytes,wallet=Buffer.from('test-wallet');const originalWallet=wallet;const key='import.meta.__SMIRK_PRIVATE_DESKTOP_REVERSE_REQUESTER__',client='import.meta.__SMIRK_FIRST_NATIVE_LEADER_CLIENT_SOURCE_COMMIT40__',product='import.meta.__SMIRK_ORDINARY_LEADER_NATIVE_PRODUCT__';
 const emitted:any[]=[];const meta={...metadata,buildSourceCommit:'a'.repeat(40)};
 const make=new Function('process','PRIVATE_DESKTOP_DEFINE','PRIVATE_CHROME_DEFINE','PRIVATE_LTC_HISTORY_DEFINE','CLIENT_SOURCE_DEFINE','ORDINARY_PRODUCT_DEFINE','isPrivateAliceCreatedRecoveryMode','need','currentPrivateDesktopCandidatePin','readNativeProductAdmission','read','resolve','ROOT','digest','validatePrivateDesktopCandidate','captureNativeClientSource','ordinaryProductIdentity','CONFIG','PRODUCT',js);
 const plugin:any=make({env:{SMIRK_PRIVATE_DESKTOP_CANDIDATE:'/candidate',SMIRK_NATIVE_SWAP_ADMISSION:'/native',SMIRK_NATIVE_SWAP_ADMISSION_SHA256:h('a')}},key,'import.meta.__SMIRK_PRIVATE_CHROME_REVERSE_REQUESTER__',historyKey,client,product,isPrivateAliceCreatedRecoveryMode,(v:unknown)=>assert.ok(v),()=>pin,()=>({metadata:meta,wasm:Buffer.from('wasm'),check(){}}),(p:string)=>p==='/candidate'?evidence:wallet,(...p:string[])=>p.join('/'),'/root',(b:Uint8Array)=>b===originalWallet?h('4'):createHash('sha256').update(b).digest('hex'),validatePrivateDesktopCandidate,()=>({sourceCommit40:'b'.repeat(40),check(){}}),(x:unknown)=>JSON.stringify(x),'config','product')('desktop');
 const selected=plugin.config({},{command:'build'});assert.deepEqual(JSON.parse(selected.define[key]),{evidenceSha256:pin.evidenceSha256,initial,historical});
 const resolved={command:'build',root:'/root/packages/desktop',configFile:'/root/packages/desktop/vite.config.ts',define:{...selected.define}};plugin.configResolved(resolved);const wrongRoot={...resolved,root:'/root/packages/extension'};assert.throws(()=>plugin.configResolved(wrongRoot));const wrongConfig={...resolved,configFile:'/root/packages/extension/vite.config.ts'};assert.throws(()=>plugin.configResolved(wrongConfig));plugin.configResolved(resolved);plugin.buildStart.call({emitFile:(v:unknown)=>{emitted.push(v);return 'id';}});
 plugin.generateBundle.handler.call({emitFile:(v:unknown)=>emitted.push(v)}, {}, {'native-swap/swap_core.js':{type:'chunk',code:'synthetic',fileName:'native-swap/swap_core.js'}});
 const provenance=JSON.parse(emitted.find(x=>x.fileName==='native-swap/provenance.json').source);assert.equal(provenance.candidateEnabled,true);assert.deepEqual(provenance.selectedRoles,['ordinary-reverse-requester','historical-reverse-requester']);assert.equal(provenance.candidateEvidenceSha256,pin.evidenceSha256);assert.equal(provenance.financialActivation,false);
 resolved.define[key]='{}';assert.throws(()=>plugin.buildStart.call({emitFile(){}}));assert.throws(()=>plugin.generateBundle.handler.call({emitFile(){}},{},{}));assert.throws(()=>plugin.load('config'));resolved.define[key]=selected.define[key];
 evidence=Buffer.from('changed');assert.throws(()=>plugin.buildStart.call({emitFile(){}}));evidence=bytes;
 wallet=Buffer.from('changed-wallet');assert.throws(()=>plugin.buildStart.call({emitFile(){}}));
});


test('null source pin projection refuses before loading any product',async()=>{
 const ts=(await import('typescript')).default,{readFile}=await import('node:fs/promises');
 const raw=await readFile(new URL('../../../native-swap-product-plugin.ts',import.meta.url),'utf8');const ast=ts.createSourceFile('plugin.ts',raw,ts.ScriptTarget.Latest,true);
 const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='nativeSwapProductPlugin');assert.ok(fn);
 const js=ts.transpileModule(fn.getText(ast).replace(/^export /,'')+';return nativeSwapProductPlugin',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 let reads=0;const need=(v:unknown,message:string)=>{if(!v)throw Error(message);};
 const make=new Function('process','PRIVATE_DESKTOP_DEFINE','PRIVATE_CHROME_DEFINE','PRIVATE_LTC_HISTORY_DEFINE','CLIENT_SOURCE_DEFINE','ORDINARY_PRODUCT_DEFINE','isPrivateAliceCreatedRecoveryMode','need','currentPrivateDesktopCandidatePin','readNativeProductAdmission',js);
 const plugin:any=make({env:{SMIRK_PRIVATE_DESKTOP_CANDIDATE:'/candidate',SMIRK_NATIVE_SWAP_ADMISSION:'/native',SMIRK_NATIVE_SWAP_ADMISSION_SHA256:h('a')}},'private','chrome',historyKey,'client','product',isPrivateAliceCreatedRecoveryMode,need,()=>null,()=>{reads++;throw Error('unexpected product read');})('desktop');
 assert.throws(()=>plugin.config({},{command:'build'}),/source selection is closed/);assert.equal(reads,0);
});

test('live source pin matches the exact independently reviewed candidate selection',()=>{
 const current=currentPrivateDesktopCandidatePin();assert.ok(current);
 assert.match(current.evidenceSha256,/^[0-9a-f]{64}$/);assert.ok(!/^0+$/.test(current.evidenceSha256));
 assert.match(current.initial.reviewSha256,/^[0-9a-f]{64}$/);assert.ok(!/^0+$/.test(current.initial.reviewSha256));assert.equal(current.historical.reviewSha256,current.initial.reviewSha256);
 assert.equal(current.initial.purpose,'ordinary-reverse-requester');assert.equal(current.historical.purpose,'historical-reverse-requester');
 assert.ok(current.initial.surface==='desktop'&&current.historical.surface==='desktop');
 for(const policy of [current.initial,current.historical]){
  assert.equal(policy.appIdentifier,'cash.smirk.wallet');assert.equal(policy.appVersion,'0.3.2');assert.equal(policy.windowLabel,'main');assert.deepEqual(policy.bundleTypes,['app']);
  assert.equal(policy.source.algorithmId,'BasicSwap/LTC-WOW/reverse-settlement/v1');
  for(const digest of [policy.source.nativeInputsDigest32,policy.source.productWasmDigest32,policy.source.productGlueDigest32,policy.source.walletWasmDigest32]){assert.match(digest,/^[0-9a-f]{64}$/);assert.ok(!/^0+$/.test(digest));}
 }
 assert.deepEqual(current.initial.source,current.historical.source);
 assert.deepEqual(current.initial.limits,{ltcFundingFeeAtoms:'10000',ltcPrincipalAtoms:'110000',wowDepositFeeAtoms:'2000000000',wowPrincipalAtoms:'11000000000',wowSweepFeeAtoms:'2000000000'});
 for(const surface of ['browser','desktop'] as const)assert.equal(publicNativeReleaseRoles(undefined,surface).initial.some(Boolean),false);
 const value={schema:1,kind:'private-desktop-reverse-requester-candidate',initial:current.initial,historical:current.historical};
 const data=Buffer.from(JSON.stringify(value,null,2)+'\n');assert.equal(createHash('sha256').update(data).digest('hex'),current.evidenceSha256);
 const selectedMetadata:any={selector:'browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse',sourceManifestSha256:current.initial.source.nativeInputsDigest32,wasmSha256:current.initial.source.productWasmDigest32,moduleSha256:current.initial.source.productGlueDigest32};
 const emitted=JSON.parse(validatePrivateDesktopCandidate(current,data,selectedMetadata,current.initial.source.walletWasmDigest32));assert.deepEqual(emitted,{evidenceSha256:current.evidenceSha256,initial:current.initial,historical:current.historical});
});
