import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {isPrivateAliceCreatedRecoveryMode,validatePrivateBrowserCandidate,nativeSwapProductPlugin,publicNativeReleaseRoles} from '../../../native-swap-product-plugin';
import {currentPrivateBrowserCandidatePin,currentPrivateBrowserCandidatePins,activePrivateBrowserCandidate} from '../../../../core/src/internal/native-private-browser-candidate';
import {currentOrdinaryReverseRequesterAdmission,currentOrdinaryReverseMakerAdmission} from '../../../../core/src/internal/native-ordinary-reverse-admission';
const h=(s:string)=>s.repeat(64);
const source={nativeInputsDigest32:h('1'),productWasmDigest32:h('2'),productGlueDigest32:h('3'),walletWasmDigest32:h('4'),algorithmId:'BasicSwap/LTC-WOW/reverse-settlement/v1'};
const common={schema:1 as const,reviewSha256:h('5'),surface:'browser' as const,extensionId:'a'.repeat(32),source};
const initial={...common,purpose:'ordinary-reverse-requester' as const,limits:{ltcPrincipalAtoms:'110000',wowPrincipalAtoms:'11000000000',ltcFundingFeeAtoms:'10000',wowDepositFeeAtoms:'2000000000',wowSweepFeeAtoms:'2000000000'}};
const historical={...common,purpose:'historical-reverse-requester' as const};
const evidence={schema:1,kind:'private-chrome-p8-reverse-requester',wallet:'alice',walletFingerprint:h('6'),initial,historical};
const bytes=Buffer.from(JSON.stringify(evidence));
const pin={evidenceSha256:createHash('sha256').update(bytes).digest('hex'),walletFingerprint:h('6'),initial,historical};
const metadata:any={selector:'browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse',sourceManifestSha256:h('1'),wasmSha256:h('2'),moduleSha256:h('3')};
test('each reviewed private cohort needs its exact build injection', () => {
 const pins=currentPrivateBrowserCandidatePins();
 const alice=pins.find(row=>row.initial.source.algorithmId==='BasicSwap/LTC-WOW/reverse-settlement/v1');
 const bob=pins.find(row=>row.initial.source.algorithmId==='BasicSwap/BTC-XMR/reverse-settlement/v1');
 assert.ok(alice && bob);
 assert.equal(alice.walletFingerprint,'58cbdc9063aecc7e617c2c78b103d0cd93d72a126e460d0d5e154242e6722de3');
 assert.equal(bob.walletFingerprint,'8e742f6a07bcfff4e5503a0acf934faa0bf1b715c2b8edc7c68036a6db194eba');
 assert.equal(alice.initial.extensionId,'bleihakflfjkkellikdlfjkgbcbmcmil');
 assert.equal(bob.initial.extensionId,alice.initial.extensionId);
 assert.equal(currentPrivateBrowserCandidatePin(),null);
 assert.equal(currentPrivateBrowserCandidatePin(alice.evidenceSha256),alice);
 assert.equal(currentPrivateBrowserCandidatePin(bob.evidenceSha256),bob);
 assert(Object.isFrozen(pins)&&Object.isFrozen(alice.initial.source)&&Object.isFrozen(bob.initial.source));
 assert.equal(activePrivateBrowserCandidate(),null);
 assert.equal(currentOrdinaryReverseRequesterAdmission('browser'),null);
 assert.equal(currentOrdinaryReverseMakerAdmission('browser'),null);
 assert.deepEqual(publicNativeReleaseRoles().initial,[]);
});
test('BTC/XMR has its own bounded source-selected economics and rejects crossed coin families',()=>{
 const btc=structuredClone(evidence);
 btc.wallet='bob';btc.walletFingerprint=h('8');
 btc.initial.source.algorithmId=btc.historical.source.algorithmId='BasicSwap/BTC-XMR/reverse-settlement/v1';
 btc.initial.limits={ltcPrincipalAtoms:'100001',wowPrincipalAtoms:'1000000001',ltcFundingFeeAtoms:'10000',wowDepositFeeAtoms:'100000000',wowSweepFeeAtoms:'100000000'};
 const encode=(value:typeof btc)=>{const raw=Buffer.from(JSON.stringify(value));return {raw,pin:{evidenceSha256:createHash('sha256').update(raw).digest('hex'),walletFingerprint:value.walletFingerprint,initial:value.initial,historical:value.historical}};};
 const selected=encode(btc);assert.deepEqual(JSON.parse(validatePrivateBrowserCandidate(selected.pin,selected.raw,metadata,h('4'))),selected.pin);
 assert.throws(()=>validatePrivateBrowserCandidate({...selected.pin,walletFingerprint:evidence.walletFingerprint},selected.raw,metadata,h('4')));
 assert.throws(()=>validatePrivateBrowserCandidate(pin,selected.raw,metadata,h('4')));
 const reflected:any={...btc,initial:btc.historical,historical:btc.initial};const reflection=encode(reflected);assert.throws(()=>validatePrivateBrowserCandidate(reflection.pin,reflection.raw,metadata,h('4')));
 const foreignCase=encode({...btc,case32:h('9')} as typeof btc);assert.throws(()=>validatePrivateBrowserCandidate(foreignCase.pin,foreignCase.raw,metadata,h('4')));

 for(const change of [(v:typeof btc)=>v.initial.limits.wowPrincipalAtoms='11000000000',(v:typeof btc)=>v.initial.limits.ltcPrincipalAtoms='100000',(v:typeof btc)=>v.initial.limits.wowPrincipalAtoms='1000000000',(v:typeof btc)=>v.wallet='alice',(v:typeof btc)=>v.initial.purpose='historical-reverse-requester' as typeof v.initial.purpose,(v:typeof btc)=>v.historical.extensionId='b'.repeat(32),
  (v:typeof btc)=>v.initial.limits.wowSweepFeeAtoms='100000001',(v:typeof btc)=>{v.initial.source.algorithmId=v.historical.source.algorithmId='BasicSwap/BTC-WOW/reverse-settlement/v1';},
  (v:typeof btc)=>{v.initial.source.algorithmId=v.historical.source.algorithmId='BasicSwap/LTC-XMR/reverse-settlement/v1';}]){
  const wrong=structuredClone(btc);change(wrong);const value=encode(wrong);assert.throws(()=>validatePrivateBrowserCandidate(value.pin,value.raw,metadata,h('4')));
 }
});
test('actual runtime selects exactly one reviewed pair, snapshots nested data and rejects foreign injection',async()=>{
 const ts=(await import('typescript')).default,{readFile}=await import('node:fs/promises');
 const raw=await readFile(new URL('../../../../core/src/internal/native-private-browser-candidate.ts',import.meta.url),'utf8');
 const ast=ts.createSourceFile('private.ts',raw,ts.ScriptTarget.Latest,true);
 const names=new Set(['freeze','currentPrivateBrowserCandidatePins','currentPrivateBrowserCandidatePin','activePrivateBrowserCandidate','assertPrivateBrowserRequesterWallet']);
 const statements=ast.statements.filter(n=>ts.isFunctionDeclaration(n)&&Boolean(n.name&&names.has(n.name.text))
  ||ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text==='captured'));
 const code=ts.transpileModule(statements.map(n=>n.getText(ast).replace(/^export /,'')).join('\n')+
  '\nreturn {currentPrivateBrowserCandidatePins,currentPrivateBrowserCandidatePin,activePrivateBrowserCandidate,assertPrivateBrowserRequesterWallet};',
  {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const evaluate=(rows:unknown[],injected:unknown)=>new Function('reviewedPrivateBrowserCandidates','injection',code)(rows,injected===null?null:JSON.stringify(injected));
 const other=structuredClone(pin);other.evidenceSha256=h('7');other.initial.source.algorithmId=other.historical.source.algorithmId='BasicSwap/BTC-XMR/reverse-settlement/v1';
 const rows=[structuredClone(pin),other],api=evaluate(rows,other);
 assert.equal(api.currentPrivateBrowserCandidatePin(),null);
 assert.deepEqual(api.currentPrivateBrowserCandidatePin(pin.evidenceSha256),pin);
 assert.deepEqual(api.activePrivateBrowserCandidate(),other);
 assert(Object.isFrozen(api.currentPrivateBrowserCandidatePins())&&Object.isFrozen(api.activePrivateBrowserCandidate().initial.limits));
 rows[1]!.initial.limits.ltcPrincipalAtoms='999';
 assert.notEqual(api.activePrivateBrowserCandidate().initial.limits.ltcPrincipalAtoms,'999');
 api.assertPrivateBrowserRequesterWallet(pin.walletFingerprint);assert.throws(()=>api.assertPrivateBrowserRequesterWallet(h('9')));
 assert.equal(evaluate([pin,other],null).activePrivateBrowserCandidate(),null);
 assert.throws(()=>evaluate([pin],other).activePrivateBrowserCandidate());
 assert.throws(()=>evaluate([pin,pin],pin));
 const crossed=structuredClone(other);crossed.initial.source.algorithmId='BasicSwap/BTC-WOW/reverse-settlement/v1';
 assert.throws(()=>evaluate([crossed],crossed));
});
test('actual build hooks retain the selected pin when two reviewed pairs are present',async()=>{
 const ts=(await import('typescript')).default,{readFile}=await import('node:fs/promises');
 const raw=await readFile(new URL('../../../native-swap-product-plugin.ts',import.meta.url),'utf8');
 const ast=ts.createSourceFile('plugin.ts',raw,ts.ScriptTarget.Latest,true);
 const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='nativeSwapProductPlugin');assert(fn);
 const code=ts.transpileModule(fn.getText(ast).replace(/^export /,'')+';return nativeSwapProductPlugin',
  {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const other=structuredClone(pin);other.walletFingerprint=h('8');other.initial.source.algorithmId=other.historical.source.algorithmId='BasicSwap/BTC-XMR/reverse-settlement/v1';
 other.initial.limits={ltcPrincipalAtoms:'100001',wowPrincipalAtoms:'1000000001',ltcFundingFeeAtoms:'10000',wowDepositFeeAtoms:'100000000',wowSweepFeeAtoms:'100000000'};
 const candidate={...evidence,wallet:'bob',walletFingerprint:other.walletFingerprint,initial:other.initial,historical:other.historical};let bytes=Buffer.from(JSON.stringify(candidate));
 other.evidenceSha256=createHash('sha256').update(bytes).digest('hex');let selected:typeof other|null=other;
 const wallet=Buffer.from('inert wallet'),calls:(string|undefined)[]=[],emitted:any[]=[];
 const chromeKey='import.meta.__SMIRK_PRIVATE_CHROME_REVERSE_REQUESTER__';
 const historyKey='import.meta.__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__';
 const make=new Function('process','PRIVATE_DESKTOP_DEFINE','PRIVATE_CHROME_DEFINE','PRIVATE_LTC_HISTORY_DEFINE','CLIENT_SOURCE_DEFINE','ORDINARY_PRODUCT_DEFINE','need',
  'currentPrivateBrowserCandidatePin','readNativeProductAdmission','read','resolve','ROOT','digest','privateBrowserDefines',
  'captureNativeClientSource','ordinaryProductIdentity','isPrivateAliceCreatedRecoveryMode','CONFIG','PRODUCT',code);
 const plugin:any=make({env:{SMIRK_PRIVATE_CHROME_CANDIDATE:'/candidate',SMIRK_NATIVE_SWAP_ADMISSION:'/native',SMIRK_NATIVE_SWAP_ADMISSION_SHA256:h('a')}},
  'desktop',chromeKey,historyKey,'client','product',(ok:unknown,message:string)=>{if(!ok)throw Error(message);},
  (hash?:string)=>{calls.push(hash);return hash===other.evidenceSha256?selected:null;},
  ()=>({metadata:{...metadata,buildSourceCommit:'a'.repeat(40)},wasm:Buffer.from('wasm'),check(){}}),
  (path:string)=>path==='/candidate'?bytes:wallet,(...parts:string[])=>parts.join('/'),'/root',
  (value:Uint8Array)=>value===wallet?h('4'):createHash('sha256').update(value).digest('hex'),
  (...args:Parameters<typeof validatePrivateBrowserCandidate>)=>({candidate:validatePrivateBrowserCandidate(...args),history:'null'}),
  ()=>({sourceCommit40:'b'.repeat(40),check(){}}),(value:unknown)=>JSON.stringify(value),isPrivateAliceCreatedRecoveryMode,'config','product')('browser');
 const configuration=plugin.config({},{command:'build',mode:'private-chrome-p8'});
 assert.equal(configuration.define[historyKey],'null');
 plugin.configResolved({command:'build',root:'/root/packages/extension',configFile:'/root/packages/extension/vite.config.ts',define:{...configuration.define}});
 plugin.buildStart.call({emitFile:(value:unknown)=>{emitted.push(value);return 'wasm-id';}});
 const bundle={'native-swap/swap_core.js':{type:'chunk',fileName:'native-swap/swap_core.js',code:'public inert module'}};
 plugin.generateBundle.handler.call({emitFile:(value:unknown)=>emitted.push(value)},{},bundle);
 const provenance=JSON.parse(emitted.find(value=>value.fileName==='native-swap/provenance.json').source);
 assert.equal(provenance.candidateEvidenceSha256,other.evidenceSha256);assert.equal(provenance.privateWalletFingerprint,other.walletFingerprint);
 assert.equal(provenance.privateExtensionId,other.initial.extensionId);assert.equal(provenance.releaseQualified,false);assert.equal(provenance.financialActivation,false);
 assert(calls.every(value=>value===other.evidenceSha256));
 selected=null;assert.throws(()=>plugin.generateBundle.handler.call({emitFile(){}},{},bundle));selected=other;
 bytes=Buffer.from('changed evidence');assert.throws(()=>plugin.generateBundle.handler.call({emitFile(){}},{},bundle));
});
test('only the exact Alice requester pair and native tuple admit',()=>{
 assert.deepEqual(JSON.parse(validatePrivateBrowserCandidate(pin,bytes,metadata,h('4'))),pin);
 for(const mutate of [(v:any)=>v.wallet='bob',(v:any)=>v.initial.purpose='ordinary-reverse-maker',(v:any)=>v.initial.surface='desktop',
  (v:any)=>v.initial.limits.ltcPrincipalAtoms='110001',(v:any)=>v.initial.limits.wowPrincipalAtoms='11000000001',
  (v:any)=>v.historical.extensionId='b'.repeat(32),(v:any)=>v.historical.source.walletWasmDigest32=h('7')]){
  const candidate=structuredClone(evidence);mutate(candidate);const raw=Buffer.from(JSON.stringify(candidate));
  const selected={evidenceSha256:createHash('sha256').update(raw).digest('hex'),walletFingerprint:candidate.walletFingerprint,initial:candidate.initial,historical:candidate.historical};
  assert.throws(()=>validatePrivateBrowserCandidate(selected,raw,metadata,h('4')));
 }
 assert.throws(()=>validatePrivateBrowserCandidate(null,bytes,metadata,h('4')));
 assert.throws(()=>validatePrivateBrowserCandidate(pin,bytes,{...metadata,wasmSha256:h('9')},h('4')));
});
test('public and Desktop build entry points refuse a Chrome private flag before artifact reads',()=>{
 const previous={...process.env};
 try{
  process.env.SMIRK_PRIVATE_CHROME_CANDIDATE='/synthetic-unused';process.env.SMIRK_PUBLIC_RELEASE='1';
  assert.throws(()=>nativeSwapProductPlugin('browser'));
  delete process.env.SMIRK_PUBLIC_RELEASE;
  const plugin:any=nativeSwapProductPlugin('desktop');
  assert.throws(()=>plugin.config({},{command:'build',mode:'private-chrome-p8'}));
  const browser:any=nativeSwapProductPlugin('browser');
  assert.throws(()=>browser.config({},{command:'build',mode:'production'}));
 }finally{for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];Object.assign(process.env,previous);}
});
test('the direct Firefox workspace guard refuses private Chrome selection',()=>{
 const run=spawnSync(process.execPath,[new URL('../../../scripts/assert-firefox-public.mjs',import.meta.url).pathname],
  {env:{PATH:'/usr/bin:/bin',SMIRK_PRIVATE_CHROME_CANDIDATE:'/synthetic-unused'},encoding:'utf8'});
 assert.notEqual(run.status,0);
 assert.match(run.stderr,/Firefox refuses/);
});

test('ordinary browser and public builds keep private history closed and reject a caller define',()=>{
 const keys=['SMIRK_PRIVATE_CHROME_CANDIDATE','SMIRK_PRIVATE_DESKTOP_CANDIDATE','SMIRK_NATIVE_SWAP_ADMISSION','SMIRK_NATIVE_SWAP_ADMISSION_SHA256','SMIRK_PUBLIC_RELEASE'],saved=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
 try{for(const key of keys)delete process.env[key];const plugin:any=nativeSwapProductPlugin('browser'),configuration=plugin.config({},{command:'build',mode:'production'});
  const historyKey='import.meta.__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__';
  assert.equal(configuration.define['import.meta.__SMIRK_PRIVATE_CHROME_REVERSE_REQUESTER__'],'null');assert.equal(configuration.define['import.meta.__SMIRK_PRIVATE_DESKTOP_REVERSE_REQUESTER__'],'null');assert.deepEqual(publicNativeReleaseRoles().initial,[]);
  assert.equal(configuration.define[historyKey],'null');
  assert.throws(()=>plugin.config({define:{[historyKey]:'{}'}},{command:'build',mode:'production'}));
  process.env.SMIRK_PUBLIC_RELEASE='1';
  assert.equal((nativeSwapProductPlugin('browser') as any).config({},{command:'build',mode:'production'}).define[historyKey],'null');
 }finally{for(const key of keys){const value=saved[key];if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});
