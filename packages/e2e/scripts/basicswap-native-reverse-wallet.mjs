import {assertSyntheticLiteralInitializer} from './synthetic-literal-data.mjs';
// Load the fixed relocation owner before tsImport creates its scoped loader.
import './ordinary-forward-artifact-transport.mjs';
/** Two genuine reverse product owners and a cold V5 read, on disposable loopback profiles. */
import assert from 'node:assert/strict';
import { WOW_INSTALL_POLICY_SOURCE, projectSyntheticWowProducer } from './synthetic-wow-installation.mjs';
import {projectOrdinaryLeaderInitializers,ordinaryLeaderFixtureSelection} from './basicswap-ordinary-leader-projection.mjs';
import {createHash,randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {admit,activateFixtureSource} from './basicswap-native-follower-wallet.mjs';
import {ordinarySessionProfile} from './ordinary-forward-session-profile.mjs';
import {assertFixedOrdinarySessionProfile,selectOrdinarySessionProfile} from './ordinary-current-session-profile.mjs';
import {bounded,withProfile} from './basicswap-protocol-storage.mjs';
const ROOT=resolve(fileURLToPath(new URL('../../../',import.meta.url))),require=createRequire(import.meta.url);
const hash=value=>createHash('sha256').update(value).digest('hex');
const FIXTURE_SPEC=Object.freeze({schema:1,purpose:'fundless-two-product-reverse-handshake-and-cold-v5',financialAuthority:false,limits:{ltcPrincipalAtoms:'200000',wowPrincipalAtoms:'100000000000',ltcFundingFeeAtoms:'10000',wowDepositFeeAtoms:'1000000000',wowSweepFeeAtoms:'1000000000'}});
const fixtureReview=profile=>hash(JSON.stringify({spec:FIXTURE_SPEC,profile:assertFixedOrdinarySessionProfile(profile)}));
const ts=require('typescript');
function tree(path,source){return ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,path.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);}
function edit(source,edits){let result=source;for(const row of edits.sort((a,b)=>b.start-a.start))result=result.slice(0,row.start)+row.value+result.slice(row.end);return result;}
function provenance(path,name,source,projected){return {path,name,sourceSha256:hash(source),projectedSha256:hash(projected),syntheticOnly:true,financialAuthority:false};}
/** The diagnostic reports only the actual owner's fixed refusal vocabulary. */
export function ownerFailureCauses(source){
 const ast=tree('owner.tsx',source),aliases=ast.statements.filter(node=>ts.isTypeAliasDeclaration(node)&&node.name.text==='Cause');
 assert.equal(aliases.length,1,'Owner refusal vocabulary must have one declaration');const union=aliases[0].type;assert.ok(ts.isUnionTypeNode(union),'Owner refusal vocabulary must be literal');
 const values=union.types.map(node=>{assert.ok(ts.isLiteralTypeNode(node)&&ts.isStringLiteral(node.literal),'Owner refusal cause must be a string literal');const value=node.literal.text;assert.match(value,/^[a-z][a-z-]{0,63}$/);return value;});
 assert.equal(new Set(values).size,values.length,'Owner refusal causes must be unique');return values;
}
/** The ordinary leader normalizer owns the only permitted storage subcauses. */
export function ownerStorageCauses(source){
 const ast=tree('owner.tsx',source),owners=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='refusal');assert.equal(owners.length,1);
 const matches=[],catalog=[];const visit=node=>{if(ts.isVariableDeclaration(node)&&node.name.getText(ast)==='causes'){const expression=node.initializer;assert.ok(expression&&ts.isNewExpression(expression)&&expression.expression.getText(ast)==='Set');const array=expression.arguments?.[0];assert.ok(array&&ts.isArrayLiteralExpression(array));matches.push(array.elements.map(item=>{assert.ok(ts.isStringLiteral(item));return item.text;}));}
  if(ts.isForOfStatement(node)){assert.ok(ts.isVariableDeclarationList(node.initializer)&&node.initializer.declarations.length===1);const variable=node.initializer.declarations[0].name;assert.ok(ts.isIdentifier(variable)&&ts.isArrayLiteralExpression(node.expression));const body=node.statement;assert.ok(ts.isExpressionStatement(body)&&ts.isCallExpression(body.expression));const call=body.expression;assert.equal(call.expression.getText(ast),'causes.add');assert.equal(call.arguments.length,1);const template=call.arguments[0];assert.ok(ts.isTemplateExpression(template)&&template.head.text==='catalog '&&template.templateSpans.length===1);const span=template.templateSpans[0];assert.ok(ts.isIdentifier(span.expression)&&span.expression.text===variable.text&&span.literal.text==='');catalog.push(node.expression.elements.map(item=>{assert.ok(ts.isStringLiteral(item));return 'catalog '+item.text;}));}ts.forEachChild(node,visit)};visit(owners[0]);assert.equal(matches.length,1);assert.equal(catalog.length,1);return [...matches[0],...catalog[0]];
}
export function ownerFollowerNativeCauses(source){
 const ast=tree('owner.tsx',source),sets=[];const visit=node=>{if(ts.isVariableDeclaration(node)&&node.name.getText(ast)==='followerNativeCauses'){const array=node.initializer?.arguments?.[0];assert.ok(array&&ts.isArrayLiteralExpression(array));sets.push(array.elements.map(item=>{assert.ok(ts.isStringLiteral(item));return item.text;}));}ts.forEachChild(node,visit)};visit(ast);assert.equal(sets.length,1);return sets[0];
}
/** Read only own data properties and allow only source-owned diagnostic constants. */
export function boundedReverseFailure(error,allowed,storageAllowed,phase){
 try{const own=(value,key)=>value&&typeof value==='object'?Object.getOwnPropertyDescriptor(value,key)?.value:undefined;const cause=own(error,'cause'),message=own(error,'message'),storage=own(error,'storage'),detail=own(storage,'cause');return {phase,cause:allowed.has(cause)?cause:allowed.has(message)?message:'unknown',storageCause:storageAllowed.has(detail)?detail:null};}catch{return {phase,cause:'unknown',storageCause:null};}
}
/** Use the exact source-owned public discovery point, never a fixture-selected key. */
export function publicDiscoveryRecipient(source){
 const ast=tree('native-swap-policy.ts',source),matches=[];
 for(const statement of ast.statements){if(!ts.isVariableStatement(statement)||!statement.modifiers?.some(value=>value.kind===ts.SyntaxKind.ExportKeyword))continue;
  for(const declaration of statement.declarationList.declarations)if(ts.isIdentifier(declaration.name)&&declaration.name.text==='NATIVE_SWAP_DISCOVERY_RECIPIENT')matches.push(declaration.initializer);}
 assert.equal(matches.length,1,'One exported public discovery point is required');assert.ok(matches[0]&&ts.isStringLiteral(matches[0]),'Public discovery point must be literal');
 const value=matches[0].text;assert.match(value,/^(02|03)[0-9a-f]{64}$/,'Public discovery point differs');return value;
}
/** Four fixed synthetic browser rows only. Input source and desktop rows remain untouched. */
export function projectReversePolicies(source,profile=ordinarySessionProfile()){
 assertFixedOrdinarySessionProfile(profile);const review=fixtureReview(profile);
 const path='packages/core/src/internal/native-ordinary-reverse-admission.ts',ast=tree(path,source),edits=[];
 const names=new Map([['reviewedOrdinaryBrowserReverseMakerAdmission','ordinary-reverse-maker'],['reviewedHistoricalBrowserReverseMakerSupport','historical-reverse-maker'],['reviewedOrdinaryBrowserReverseRequesterAdmission','ordinary-reverse-requester'],['reviewedHistoricalBrowserReverseRequesterSupport','historical-reverse-requester']]);
 const content={nativeInputsDigest32:profile.inputs,productWasmDigest32:profile.pins.productWasm,productGlueDigest32:profile.pins.productJavaScript,walletWasmDigest32:profile.pins.walletWasm,algorithmId:'BasicSwap/LTC-WOW/reverse-settlement/v1'};
 const seen=new Set();const visit=node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&names.has(node.name.text)){
  assertSyntheticLiteralInitializer(ts,ast,node.initializer,true);assert.ok(!seen.has(node.name.text));seen.add(node.name.text);
  const purpose=names.get(node.name.text),row={schema:1,purpose,reviewSha256:review,surface:'browser',extensionId:'a'.repeat(32),source:content,...(purpose.startsWith('ordinary-')?{limits:FIXTURE_SPEC.limits}:{})};
  edits.push({start:node.initializer.getStart(ast),end:node.initializer.end,value:'Object.freeze('+JSON.stringify(row)+')'});
 }ts.forEachChild(node,visit)};visit(ast);for(const name of names.keys())assert.ok(seen.has(name),'Fixed browser row absent');
 const projected=edit(source,edits);return {source:projected,provenance:provenance(path,'fixed-four-browser-reverse-rows',source,projected)};
}
/** Replace the extension-origin condition at two fixed runtime boundaries, without changing custody. */
export function projectReverseRuntime(source,path,origin){
 const url=new URL(origin);assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.ok(url.port);assert.equal(url.origin,origin);
 const wanted=path==='packages/core/src/swaps/basicswap/protocol-reverse-owner.ts'?'runtime':path==='packages/extension/src/popup/protocol-owner.tsx'?'reverseSource':null;assert.ok(wanted);
 const ast=tree(path,source),owners=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text===wanted);assert.equal(owners.length,1);
 const guards=[];const visit=node=>{if(ts.isIfStatement(node)&&node.expression.getText(ast).includes('location.protocol')&&node.expression.getText(ast).includes('getManifest'))guards.push(node.expression);ts.forEachChild(node,visit)};visit(owners[0]);assert.equal(guards.length,1,'Fixed browser runtime boundary changed');
 const node=guards[0],value=`typeof location==='undefined'||location.origin!==${JSON.stringify(origin)}||typeof window==='undefined'||window.top!==window`;
 const projected=edit(source,[{start:node.getStart(ast),end:node.end,value}]);return {source:projected,provenance:provenance(path,wanted+'-fixed-loopback-origin',source,projected)};
}
/** Project only the fixed browser presentation origin for the isolated UI fixture. */
export function projectReversePresentationRuntime(source,origin){
 const url=new URL(origin);assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.ok(url.port);assert.equal(url.origin,origin);
 const path='packages/extension/src/popup/native-reverse-source.ts',ast=tree(path,source),owners=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='matchesRuntime');assert.equal(owners.length,1);
 const returns=[];const visit=node=>{if(ts.isReturnStatement(node)&&node.expression?.getText(ast).includes('location.protocol')&&node.expression.getText(ast).includes('getManifest'))returns.push(node.expression);ts.forEachChild(node,visit)};visit(owners[0]);assert.equal(returns.length,1,'Fixed reverse presentation browser boundary changed');
 const node=returns[0],value=`typeof location!=='undefined'&&location.origin===${JSON.stringify(origin)}&&typeof window!=='undefined'&&window.top===window`;
 const projected=edit(source,[{start:node.getStart(ast),end:node.end,value}]);return {source:projected,provenance:provenance(path,'presentation-fixed-loopback-origin',source,projected)};
}
/** Keep real storage identity while substituting only the fixed loopback browser origin. */
export function projectReverseHistoricalRuntime(source,origin){
 const url=new URL(origin);assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.ok(url.port);assert.equal(url.origin,origin);
 const path='packages/extension/src/popup/native-reverse-historical-source.ts',ast=tree(path,source),owners=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='captureReverseHistoricalSource');assert.equal(owners.length,1);
 const guards=[];const visit=node=>{if(ts.isIfStatement(node)&&node.expression.getText(ast).includes('ChromeLocalStorage.prototype')&&node.expression.getText(ast).includes('location.protocol')&&node.expression.getText(ast).includes('getManifest'))guards.push(node.expression);ts.forEachChild(node,visit)};visit(owners[0]);assert.equal(guards.length,1,'Fixed historical browser boundary changed');
 const node=guards[0],value=`Object.getPrototypeOf(storage)!==ChromeLocalStorage.prototype||typeof location==='undefined'||location.origin!==${JSON.stringify(origin)}||typeof window==='undefined'||window.top!==window`;
 const projected=edit(source,[{start:node.getStart(ast),end:node.end,value}]);return {source:projected,provenance:provenance(path,'historical-fixed-loopback-origin',source,projected)};
}
/** Only the real leader origin checks are projected to the owned synthetic loopback surface. */
export function projectForwardMakerRuntime(source,path,origin){
 const url=new URL(origin);assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.ok(url.port);assert.equal(url.origin,origin);
 const owner=path==='packages/extension/src/popup/protocol-owner.tsx'?'ordinaryLeaderSurface':path==='packages/core/src/swaps/basicswap/protocol-bridge-host.ts'?'ordinaryLoadedSource':null;assert.ok(owner);
 const ast=tree(path,source),matches=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text===owner);assert.equal(matches.length,1);
 const guards=[];const visit=node=>{if(ts.isIfStatement(node)&&node.expression.getText(ast).includes('location.protocol')&&node.expression.getText(ast).includes('getManifest'))guards.push(node.expression);ts.forEachChild(node,visit)};visit(matches[0]);assert.equal(guards.length,1,'Fixed ordinary maker browser boundary changed');
 const storage=owner==='ordinaryLeaderSurface'?"Object.getPrototypeOf(storage)!==ChromeLocalStorage.prototype||":'';
 const node=guards[0],value=`${storage}typeof location==='undefined'||location.origin!==${JSON.stringify(origin)}||typeof window==='undefined'||window.top!==window`;
 const projected=edit(source,[{start:node.getStart(ast),end:node.end,value}]);return {source:projected,provenance:provenance(path,owner+'-fixed-loopback-origin',source,projected)};
}
export function allowedReverseRequest(value,origin){try{const url=new URL(value),base=new URL(origin);return base.protocol==='http:'&&base.hostname==='127.0.0.1'&&base.origin===origin&&url.origin===origin&&!url.username&&!url.password&&!url.search&&!url.hash&&['/maker/','/requester/','/fixture.js','/native-product.wasm','/smirk_wasm_bg.wasm','/api/v1/capabilities','/api/v1/wallet/heights','/api/v1/wallet/utxo/utxos','/api/v1/wallet/utxo/balance','/api/v1/wallet/utxo/fee','/api/v1/wallet/lws/unspent_outs','/api/v1/wallet/utxo/broadcast','/api/v1/wallet/lws/submit_tx'].includes(url.pathname)}catch{return false}}
export function admitReverse(args,env=process.env){assert.ok(!env.BW_SESSION,'Reverse fundless qualification must run outside Vaultwarden');return admit(args,env);}
export async function prepareReverse(options,origin){return prepareReverseBundle(options,origin,false);}
/** Fixed ordinary Session/UI workload; native product bytes and sealing remain unchanged. */
export async function prepareOrdinaryReverseSession(options,origin,forwardMaker=false){assert.equal(typeof forwardMaker,'boolean');return prepareReverseBundle(options,origin,true,forwardMaker);}
async function prepareReverseBundle(options,origin,sessionUi,forwardMaker=false){
 const {tsImport}=require('tsx/esm/api'),{build}=require('esbuild');
 const discoveryPath=join(ROOT,'packages/extension/src/popup/native-swap-policy.ts'),discoverySource=await readFile(discoveryPath,'utf8'),discovery=publicDiscoveryRecipient(discoverySource);
 const {readNativeProductAdmission,freezeFollowerOriginModule}=await tsImport(pathToFileURL(join(ROOT,'packages/extension/native-swap-product-plugin.ts')).href,import.meta.url);
 const native=readNativeProductAdmission(options.admission,options.admissionSha);
 const {artifacts}=await import('./basicswap-protocol-owner.mjs'),art=await artifacts(options.fixturePkg,options.walletPkg);
 const observed={productJavaScript:hash(native.module),productWasm:hash(native.wasm),leaderFixtureJavaScript:hash(art.js),leaderFixtureWasm:hash(art.wasm),walletJavaScript:hash(art.walletJs),walletWasm:hash(art.walletWasm)};
 const profile=await selectOrdinarySessionProfile(native,observed,options.admission),review=fixtureReview(profile);

 const leaderPolicy=forwardMaker?ordinaryLeaderFixtureSelection(native.metadata,hash(art.walletWasm),join(options.out,'synthetic-extension'),'BasicSwap/LTC-WOW/leader-settlement/v1'):null;
 const client=execFileSync('git',['rev-parse','HEAD'],{cwd:ROOT,encoding:'utf8'}).trim(),projections=[];
 const fixture=join(ROOT,sessionUi?'packages/e2e/fixtures/ordinary-reverse-session.tsx':'packages/e2e/fixtures/native-reverse-wallet.ts'),fixtureText=await readFile(fixture,'utf8'),failureCodes=new Set();
 const collect=(ast,node)=>{if(ts.isCallExpression(node)&&node.expression.getText(ast)==='check'&&node.arguments[1]&&ts.isStringLiteral(node.arguments[1]))failureCodes.add(node.arguments[1].text);ts.forEachChild(node,child=>collect(ast,child))};collect(tree(fixture,fixtureText),tree(fixture,fixtureText));
 const controller=await readFile(join(ROOT,'packages/extension/src/popup/protocol-owner.tsx'),'utf8'),storageCauses=[...ownerStorageCauses(controller),...ownerFollowerNativeCauses(controller)];
 for(const cause of ownerFailureCauses(controller))failureCodes.add(cause);
 for(const cause of ownerFollowerNativeCauses(controller))failureCodes.add(cause);
 const buildResult=await build({absWorkingDir:ROOT,stdin:{contents:`import * as fixture from ${JSON.stringify(fixture)};const allowed=new Set(${JSON.stringify([...failureCodes])}),storageAllowed=new Set(${JSON.stringify(storageCauses)}),projectFailure=${boundedReverseFailure.toString()};let failure;globalThis.reverseFixture={...fixture,failure:()=>failure,async perform(name,args){try{return await fixture[name](...args)}catch(error){failure=projectFailure(error,allowed,storageAllowed,fixture.currentPhase());throw new Error('Reverse fixture refused');}}};`,resolveDir:ROOT,loader:'ts'},bundle:true,write:false,format:'esm',platform:'browser',metafile:true,jsx:'automatic',jsxImportSource:'preact',define:{'import.meta.env':'{}','process.env.NODE_ENV':'"test"','import.meta.__SMIRK_ORDINARY_LEADER_NATIVE_PRODUCT__':JSON.stringify({sourceCommit40:native.metadata.buildSourceCommit,nativeInputsDigest32:native.metadata.sourceManifestSha256,productWasmDigest32:native.metadata.wasmSha256,productGlueDigest32:native.metadata.moduleSha256})},
 alias:Object.fromEntries(Object.entries({'@smirk/core':'packages/core/src/index.ts','@smirk/core/internal/wallet-authority':'packages/core/src/internal/wallet-authority.ts','@smirk/core/internal/send-broadcast-checkpoint':'packages/core/src/payments/send-broadcast-checkpoint.ts','@smirk/wasm':'packages/wasm/src/index.ts','@smirk/assets':'packages/assets/src/index.ts','@smirk/ui':'packages/ui/src/index.ts','@smirk/internal/protocol-bridge-host':'packages/core/src/swaps/basicswap/protocol-bridge-host.ts','@smirk/internal/protocol-owner':'packages/extension/src/popup/protocol-owner.tsx','@smirk/internal/protocol-reverse-owner':'packages/core/src/swaps/basicswap/protocol-reverse-owner.ts','@smirk/internal/ready-backup-file-platform':'packages/extension/src/popup/native-ready-backup-file-platform.ts','@smirk/internal/native-ordinary-leader-platform':'packages/extension/src/popup/native-ordinary-leader-platform.ts','@smirk/internal/native-first-leader-platform':'packages/extension/src/popup/native-first-leader-platform.ts'}).map(([key,path])=>[key,join(ROOT,path)])),
 plugins:[{name:'fixed-fundless-reverse-product',setup(builder){
  builder.onResolve({filter:/core\/dist\/.+\.js$/},args=>{const path=resolve(dirname(args.importer),args.path);assert.ok(path.startsWith(join(ROOT,'packages/core/dist/')));return {path:path.replace('/core/dist/','/core/src/').replace(/\.js$/,'.ts')}});
  builder.onLoad({filter:/native-ordinary-reverse-admission\.ts$/},async args=>{assert.equal(args.path,join(ROOT,'packages/core/src/internal/native-ordinary-reverse-admission.ts'));const projected=projectReversePolicies(await readFile(args.path,'utf8'),profile);projections.push(projected.provenance);return {contents:projected.source,loader:'ts'}});
  builder.onLoad({filter:/(protocol-reverse-owner\.ts|protocol-owner\.tsx)$/},async args=>{const relative=args.path.slice(ROOT.length+1),projected=projectReverseRuntime(await readFile(args.path,'utf8'),relative,origin);projections.push(projected.provenance);let contents=projected.source;if(forwardMaker&&relative==='packages/extension/src/popup/protocol-owner.tsx'){const leader=projectForwardMakerRuntime(contents,relative,origin);projections.push(leader.provenance);contents=leader.source;}return {contents,loader:relative.endsWith('.tsx')?'tsx':'ts'}});
  builder.onLoad({filter:/native-ordinary-leader-admission\.ts$/},async args=>{if(!forwardMaker)return;const path='packages/core/src/internal/native-ordinary-leader-admission.ts';if(args.path!==join(ROOT,path))return;const source=await readFile(args.path,'utf8'),projected=projectOrdinaryLeaderInitializers(source,path,{reviewedOrdinaryLeaderAdmission:leaderPolicy.initial,reviewedHistoricalLeaderSupport:leaderPolicy.historical});projections.push({path,name:'fixed-synthetic-forward-maker-policies',originalSha256:projected.originalSha256,projectedSha256:projected.projectedSha256,syntheticOnly:true,financialAuthority:false});return {contents:projected.source,loader:'ts'};});
  builder.onLoad({filter:/protocol-bridge-host\.ts$/},async args=>{if(!forwardMaker)return;const path='packages/core/src/swaps/basicswap/protocol-bridge-host.ts';assert.equal(args.path,join(ROOT,path));const projected=projectForwardMakerRuntime(await readFile(args.path,'utf8'),path,origin);projections.push(projected.provenance);return {contents:projected.source,loader:'ts'};});
  builder.onLoad({filter:/native-reverse-historical-source\.ts$/},async args=>{if(!sessionUi)return;assert.equal(args.path,join(ROOT,'packages/extension/src/popup/native-reverse-historical-source.ts'));const projected=projectReverseHistoricalRuntime(await readFile(args.path,'utf8'),origin);projections.push(projected.provenance);return {contents:projected.source,loader:'ts'}});
  builder.onLoad({filter:/native-reverse-source\.ts$/},async args=>{if(!sessionUi)return;assert.equal(args.path,join(ROOT,'packages/extension/src/popup/native-reverse-source.ts'));const projected=projectReversePresentationRuntime(await readFile(args.path,'utf8'),origin);projections.push(projected.provenance);return {contents:projected.source,loader:'ts'}});
  builder.onLoad({filter:/wow-spend-ledger\.ts$/},async args=>{const path='packages/core/src/payments/wow-spend-ledger.ts';assert.equal(args.path,join(ROOT,path));const source=await readFile(args.path,'utf8'),projected=projectSyntheticWowProducer(source,path);projections.push(projected.provenance);return {contents:projected.source,loader:'ts'};});
  builder.onLoad({filter:/(utxo-spend-ledger\.ts|wow-spend-ledger-policy\.ts)$/},async args=>{const path=args.path.slice(ROOT.length+1),name=path.endsWith('utxo-spend-ledger.ts')?'LTC_SPEND_LEDGER_INSTALLATION_ENABLED':'WOW_SPEND_LEDGER_INSTALLATION_ENABLED',projected=activateFixtureSource(await readFile(args.path,'utf8'),path,name);projections.push(projected.provenance);return {contents:projected.source,loader:'ts'}});
  builder.onResolve({filter:/^@smirk\/internal\/protocol-owner-wasm$/},()=>({path:join(ROOT,'packages/extension/src/popup/native-swap-product-loader.ts')}));
  builder.onResolve({filter:/^@smirk\/internal\/native-swap-product-config$/},()=>({path:'config',namespace:'reverse-admitted'}));
  builder.onResolve({filter:/^qualified-product$/},()=>({path:'product',namespace:'reverse-admitted'}));
  builder.onResolve({filter:/smirk_wasm\.js$/},args=>{assert.equal(resolve(args.importer),join(ROOT,'packages/wasm/src/index.ts'));return {path:'wallet',namespace:'reverse-admitted'}});
  builder.onLoad({filter:/.*/,namespace:'reverse-admitted'},args=>({loader:'js',resolveDir:ROOT,contents:args.path==='product'?freezeFollowerOriginModule(native.module.toString('utf8'),native.metadata.selector):args.path==='wallet'?art.walletJs:`export const configuration=Object.freeze({enabled:true,clientSourceCommit40:${JSON.stringify(client)},metadata:Object.freeze(${JSON.stringify(native.metadata)}),wasmUrl:'/native-product.wasm'});export const loadProduct=()=>import('qualified-product');`}));
 }}]});
 const paths=Object.keys(buildResult.metafile.inputs).filter(path=>!path.includes('reverse-admitted:')&&!path.startsWith('<')).map(path=>resolve(ROOT,path));assert.ok(!paths.some(path=>path.includes('/packages/core/dist/')),'Duplicate Core cohort refused');
 for(const path of [WOW_INSTALL_POLICY_SOURCE,'packages/core/src/payments/wow-spend-ledger.ts','packages/core/src/swaps/basicswap/protocol-reverse-owner.ts','packages/core/src/keystore.ts','packages/core/src/swaps/basicswap/protocol-bridge-host.ts','packages/extension/src/popup/protocol-owner.tsx','packages/extension/src/popup/native-swap-product-loader.ts',...(sessionUi?['packages/extension/src/popup/native-swap-session.ts','packages/extension/src/popup/routes/native-swap.tsx','packages/extension/src/popup/native-reverse-source.ts','packages/extension/src/popup/native-reverse-historical-source.ts']:[])])assert.ok(paths.includes(join(ROOT,path)),'Actual owner absent from bundle');
 const closure=await Promise.all(paths.map(async path=>({path,sha256:hash(await readFile(path))})));if(!closure.some(row=>row.path===discoveryPath))closure.push({path:discoveryPath,sha256:hash(discoverySource)});for(const row of closure)assert.equal(hash(await readFile(row.path)),row.sha256,'Source changed during bundle');assert.equal(hash(await readFile(discoveryPath)),hash(discoverySource),'Public discovery source changed during bundle');native.check();
 return {native,art,client,profile,projections,closure,discovery,failureVocabulary:Object.freeze([...failureCodes]),bundle:buildResult.outputFiles[0].contents,fixtureReviewSha256:review,forwardMakerPolicyReviewSha256:leaderPolicy?.initial.reviewSha256??null};
}
function sandboxFacts(){const value={};for(const[label,key]of [['Layer 1 Sandbox','namespace'],['Seccomp-BPF sandbox','seccomp']]){const rows=Array.from(document.querySelectorAll('tr')).filter(row=>row.cells[0]?.textContent?.trim().toLowerCase()===label.toLowerCase());value[key]=rows.length===1&&(key==='namespace'?rows[0].cells[1]?.textContent?.trim()==='Namespace':rows[0].cells[1]?.textContent?.trim().toLowerCase()==='yes')}return value;}
/** V5 recovery operation and unsigned ledger reservation are distinct native identities. */
export function assertColdReversePrepared(cold,leader,prepared,before,after){
 assert.equal(cold.session32,leader.session32);assert.equal(cold.graphDigest32,leader.graphDigest32);
 assert.equal(cold.locatorId,prepared.locator.id);assert.equal(cold.operation32,prepared.recovery.operation32);assert.equal(cold.preparedDigest32,prepared.recovery.preparedDigest32);assert.equal(cold.checkpointDigest32,prepared.recovery.checkpointDigest32);
 assert.equal(cold.fundingReady,false);assert.deepEqual(after,before,'Cold read changed wallet ledgers');
}
export async function main(args=process.argv.slice(2),env=process.env){
 const options=admitReverse(args,env);assert.equal(execFileSync('git',['status','--porcelain','--untracked-files=normal'],{cwd:ROOT,encoding:'utf8'}).trim(),'','Actual execution requires frozen source');assert.equal(process.platform,'linux','Admitted namespace sandbox required');
 const {chromium}=require('@playwright/test'),executable=chromium.executablePath();assert.ok(executable.endsWith('/chromium-1228/chrome-linux64/chrome'));assert.equal(hash(await readFile(executable)),'2d18db9d8608b052b6a552ee00ec1e830f93692e928b65ecc67d693bd33fe801');
 await mkdir(options.out,{mode:0o700});const report=(name,value)=>writeFile(join(options.out,name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
 let prepared,stage='prepare',failure=null,primaryStage=null,financialPosts=0,blocked=0,httpFailed=false,interrupted=false;const jobs=new Set(),contexts=new Set(),launches=new Set();
 const send=(response,status,value)=>{response.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});response.end(JSON.stringify(value))};
 async function serve(request,response){try{
  const path=request.url;
  if(request.method==='GET'&&['/maker/','/requester/'].includes(path)){response.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':"default-src 'none';script-src 'self' 'wasm-unsafe-eval';style-src 'unsafe-inline';connect-src 'self'"});response.end('<script type="module" src="/fixture.js"></script>');return}
  if(request.method==='GET'&&path==='/fixture.js'){response.writeHead(200,{'Content-Type':'text/javascript'});response.end(prepared.bundle);return}
  if(request.method==='GET'&&['/native-product.wasm','/smirk_wasm_bg.wasm'].includes(path)){response.writeHead(200,{'Content-Type':'application/wasm'});response.end(path==='/native-product.wasm'?prepared.native.wasm:prepared.art.walletWasm);return}
  if(request.method==='GET'&&path==='/api/v1/capabilities')return send(response,200,{features:{native_ltc_evidence:true,native_wow_evidence:true}});
  if(request.method==='GET'&&path==='/api/v1/wallet/heights')return send(response,200,{btc:106,ltc:106,xmr:101,wow:101,grin:106});
  assert.equal(request.method,'POST');let size=0;const chunks=[];for await(const chunk of request){size+=chunk.length;assert.ok(size<=1024*1024);chunks.push(chunk)}const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(['/api/v1/wallet/utxo/broadcast','/api/v1/wallet/lws/submit_tx'].includes(path)){financialPosts++;return send(response,403,{error:'Financial actions are outside this fundless qualification'});}
  if(path==='/api/v1/wallet/utxo/utxos'){assert.equal(body.asset,'ltc');return send(response,200,{asset:'ltc',address:body.address,utxos:[{txid:hash('synthetic-reverse-selected-input'),vout:300,value:200000,height:1}]});}
  if(path==='/api/v1/wallet/utxo/balance')return send(response,200,{asset:'ltc',address:body.address,confirmed:200000,unconfirmed:0});
  if(path==='/api/v1/wallet/utxo/fee')return send(response,200,{asset:'ltc',sat_per_vb:1});
  if(path==='/api/v1/wallet/lws/unspent_outs'){assert.equal(body.asset,'wow');return send(response,200,{outputs:[],per_byte_fee:1,fee_mask:1});}
  httpFailed=true;send(response,404,{error:'Route outside qualification'});
 }catch{httpFailed=true;if(!response.headersSent)send(response,400,{error:'Bounded fixture request refused'});else response.destroy();}}
 const server=createServer((request,response)=>{const job=serve(request,response);jobs.add(job);void job.finally(()=>jobs.delete(job))});await new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',yes)});const origin=`http://127.0.0.1:${server.address().port}`;
 const engine={async launchPersistentContext(profile,settings){if(interrupted)throw Error('Interrupted');const job=chromium.launchPersistentContext(profile,{...settings,executablePath:executable,chromiumSandbox:true,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});launches.add(job);try{const context=await job;contexts.add(context);const original=context.close.bind(context);let close;context.close=()=>close??=(async()=>{await original();contexts.delete(context)})();if(interrupted){await context.close();throw Error('Interrupted')}return context;}finally{launches.delete(job)}}};
 const interrupt=()=>{interrupted=true;for(const context of contexts)void context.close().catch(()=>{})};process.on('SIGINT',interrupt);process.on('SIGTERM',interrupt);
 const open=async(context,role)=>{await context.routeWebSocket('**/*',route=>{blocked++;route.close()});await context.route('**/*',route=>allowedReverseRequest(route.request().url(),origin)?route.continue():(blocked++,route.abort()));const page=await context.newPage();await page.goto('chrome://sandbox');const facts=await page.evaluate(sandboxFacts);assert.equal(facts.namespace,true);assert.equal(facts.seccomp,true);await page.goto(origin+'/'+role+'/');await page.waitForFunction(()=>!!globalThis.reverseFixture);return page;};
 const perform=async(page,name,...args)=>{stage=name;console.log(JSON.stringify({schema:1,state:'reverse-checkpoint',phase:name}));await page.bringToFront();try{return await bounded(page.evaluate(({name,args})=>globalThis.reverseFixture.perform(name,args),{name,args}),'fixed reverse phase',300000)}catch(error){if(primaryStage===null){primaryStage=name;try{failure=await bounded(page.evaluate(()=>globalThis.reverseFixture.failure()),'fixed failure observation',2000)}catch{}}throw error;}};
 let result,primary=false,cleanupFailures=0;
 try{
  prepared=await prepareReverse(options,origin);await report('source-artifacts.json',{schema:1,clientSourceCommit40:prepared.client,nativeSourceCommit40:prepared.native.metadata.buildSourceCommit,fixtureReviewSha256:prepared.fixtureReviewSha256,closure:prepared.closure,projections:prepared.projections,productInstrumentation:false,financialAuthority:false});
  result=await withProfile(engine,async makerContext=>withProfile(engine,async(requesterContext,restart)=>{
   const maker=await open(makerContext,'maker');let requester=await open(requesterContext,'requester');const makerPassword=randomBytes(32).toString('hex'),requesterPassword=randomBytes(32).toString('hex'),epoch=Math.floor(Date.now()/1000),relay=origin.replace('http:','ws:')+'/relay',discovery=prepared.discovery;let rolesClosed=false;
   try{
    await perform(maker,'initializeRole',{role:'maker',password:makerPassword,epoch});await perform(requester,'initializeRole',{role:'requester',password:requesterPassword,epoch});
    await perform(maker,'createMaker',relay,discovery);const offer=await perform(maker,'makerOffer',discovery);await perform(requester,'createRequester',offer.wire,relay);
    const connect=await perform(requester,'requesterConnect'),ack=await perform(maker,'makerAck',connect);await perform(requester,'requesterAck',ack);
    const intent=await perform(requester,'requesterIntent'),accept=await perform(maker,'makerAccept',intent),leader=await perform(requester,'requesterAccept',accept.frames),msg3=await perform(maker,'makerMsg3',leader.frames),preparedRecovery=await perform(requester,'requesterPrepare',msg3);
    const makerEffects=await perform(maker,'inspectUnsignedEffects'),before=await perform(requester,'inspectUnsignedEffects');assert.equal(before.unsignedLtcReservations,1);assert.equal(makerEffects.unsignedLtcReservations,0);
    await perform(maker,'closeRole');await perform(requester,'closeRole');rolesClosed=true;
    requester=await open(await restart(),'requester');rolesClosed=false;await perform(requester,'initializeRole',{role:'requester',password:requesterPassword,epoch,cold:true});
    const cold=await perform(requester,'inspectColdPrepared',preparedRecovery.locator.id),after=await perform(requester,'inspectUnsignedEffects');stage='cold-prepared-bindings';assertColdReversePrepared(cold,leader,preparedRecovery,before,after);await perform(requester,'closeRole');rolesClosed=true;
    assert.equal(financialPosts,0);assert.equal(blocked,0);assert.equal(httpFailed,false);return {actualNativeReverseHandshake:true,actualNativeV5ColdRead:true,authenticatedOriginalWallet:true,ledgerCiphertextUnchanged:true,financialPosts:0,makerEffects,requesterEffects:after,session32:leader.session32,graphDigest32:leader.graphDigest32,cold};
   }catch(error){primaryStage??=stage;throw error;}finally{if(!rolesClosed){const closed=await Promise.allSettled([perform(maker,'closeRole'),perform(requester,'closeRole')]);for(const row of closed)if(row.status==='rejected')cleanupFailures++;}}
  }));
 }catch{primary=true;}finally{
  interrupted=true;for(const launch of launches)try{await bounded(launch,'launch retirement',35000)}catch{cleanupFailures++;}
  for(const context of [...contexts])try{await bounded(context.close(),'context retirement',10000)}catch{cleanupFailures++;}
  server.closeAllConnections();try{await bounded(new Promise((yes,no)=>server.close(error=>error?no(error):yes())),'server retirement',5000);await bounded(Promise.allSettled([...jobs]),'request retirement',5000)}catch{cleanupFailures++;}
  process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);
 }
 await report('result.json',{schema:1,ok:!primary&&!cleanupFailures,stage:primaryStage??stage,failure,result,financialPosts,blocked,httpFailed,cleanupFailures,browserContextsRetired:contexts.size===0&&launches.size===0,productInstrumentation:false,syntheticInputs:true,ordinarySessionUiQualified:false,settlementQualified:false,productionActivated:false});
 if(primary||cleanupFailures)throw Error('Fundless reverse qualification refused');return result;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().then(()=>console.log(JSON.stringify({schema:1,state:'complete',financialAuthority:false})),()=>{console.error(JSON.stringify({schema:1,state:'refused',cause:'reverse-qualification',financialAuthority:false}));process.exitCode=1;});
