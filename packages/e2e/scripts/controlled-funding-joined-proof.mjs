/** Disposable joined proof. Fixed public admission and network data are explicitly projected. */
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFile,writeFile,mkdir,open} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {execFileSync,spawn} from 'node:child_process';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import ts from 'typescript';
import {tsImport} from 'tsx/esm/api';
import {generateMnemonic} from '@scure/bip39';
import {wordlist} from '@scure/bip39/wordlists/english.js';
import {nativeWalletBundle} from './basicswap-browser-builders.mjs';
import {nativeMakerPrivateBindings} from './basicswap-native-maker-session.mjs';
import {controlledFundingInlineWalletPlugin,STOCK_FUNDING_PAGE,readFundingPublicInput} from './controlled-browser-funding-addon.mjs';
import {fundingArtifactInventory,prepareFundingInspectionAddon,installFundingInspectionAddon,acquireFundingInspectionOwner} from './controlled-browser-funding-inspect.mjs';
import {withRetainedFundingBrowser,retainedFundingProfileIdentity,observedFundingBrowserExecutable,fundingExtensionRequestAllowed} from './controlled-browser-funding-browser.mjs';
import * as remoteOwner from '../../../scripts/controlled-browser-stock-funding-remote-owner.mjs';
import {validateControlledFundingMemoryProducer,loadControlledFundingMemoryProducer} from './controlled-funding-memory-producer.mjs';
import * as financial from '../../../scripts/controlled-browser-stock-funding-financial.mjs';
import {withFundingMnemonicFrame} from '../../../scripts/controlled-browser-stock-funding-owner.mjs';
const ROOT=resolve(fileURLToPath(new URL('../../../',import.meta.url))),SELF=fileURLToPath(import.meta.url);
const hash=raw=>createHash('sha256').update(raw).digest('hex'),canonical=financial.fundingCanonical;
const WASM='6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0',JS='3d3fecd9d2fa66f1ef096fb94ea2a597d149f41af6f65175795e486d1533261c';
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const need=(ok,cause)=>{if(!ok)throw Error(cause);};
async function publicFile(path,value){const raw=canonical(value);JSON.parse(raw);await writeFile(path,raw+'\n',{flag:'wx',mode:0o600});}
function frame(value){const bytes=Buffer.from(value),raw=Buffer.alloc(bytes.length+4);raw.writeUInt32BE(bytes.length);bytes.copy(raw,4);bytes.fill(0);return raw;}
function astFunction(text,name){const ast=ts.createSourceFile(name+'.mjs',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert.ok(fn?.body);return{ast,fn};}
const urls=['scripts/controlled-browser-stock-funding-remote-owner.mjs','scripts/controlled-browser-stock-funding-remote-controller.py','scripts/controlled-browser-stock-funding-ssh.mjs','packages/e2e/fixtures/controlled-browser-stock-funding.ts','packages/e2e/fixtures/controlled-browser-funding.ts','scripts/lib/controlled-browser-funding-selection.ts','scripts/controlled-browser-stock-funding-financial.mjs','scripts/controlled-browser-stock-funding-owner.mjs','scripts/lib/controlled-funding-owner-bindings.ts','scripts/basicswap-funding-outbox.ts','packages/e2e/fixtures/basicswap-mainnet-budget.mjs','packages/e2e/scripts/controlled-browser-funding-browser.mjs','packages/e2e/scripts/controlled-browser-funding-inspect.mjs','packages/e2e/scripts/controlled-browser-funding-addon.mjs','packages/e2e/scripts/basicswap-native-maker-session.mjs','packages/e2e/scripts/controlled-funding-joined-proof.mjs','packages/e2e/scripts/controlled-funding-joined-proxy.py'];
async function sourceHashes(){return Object.fromEntries(await Promise.all(urls.map(async name=>[name,hash(await readFile(join(ROOT,name)))])))}
async function graphHashes(metafiles){const names=[...new Set(metafiles.flatMap(meta=>Object.keys(meta.inputs)).filter(name=>!name.includes(':')&&!name.startsWith('<')).map(name=>resolve(ROOT,name)))].sort();assert.ok(names.every(name=>name.startsWith(ROOT+'/')));return Object.fromEntries(await Promise.all(names.map(async name=>[name,hash(await readFile(name))])));}

async function remoteChild(configPath){
 const c=JSON.parse(await readFile(configPath,'utf8'));assert.deepEqual(await sourceHashes(),c.sourceHashes);
 const {chromium}=await import('@playwright/test'),wire=await tsImport('../../../scripts/lib/controlled-browser-funding-wire.ts',import.meta.url);
 const original=c.original,inventory=await fundingArtifactInventory(original.extension);
 const preparedAddon=await prepareFundingInspectionAddon({original:inventory,addon:c.review.addonDirectory,expectedAddonManifestSha256:c.review.addonManifestSha256});
 const text=await readFile(join(ROOT,urls[0]),'utf8'),{ast,fn}=astFunction(text,'runRemoteFundingOwner');
 const digestDeclaration=ast.statements.filter(ts.isVariableStatement).flatMap(node=>[...node.declarationList.declarations]).find(node=>node.name.getText(ast)==='digest');assert.ok(digestDeclaration?.initializer);const digest=new Function('return ('+digestDeclaration.initializer.getText(ast)+')')();
 const statements=[...fn.body.statements],first=statements.findIndex(n=>n.getText(ast).startsWith('await mkdir(review.out'));
 assert.ok(first>0);const body=text.slice(statements[first].getStart(ast),fn.body.end-1);
 let posts=0,auth=0,queries=0,blocked=0,retirement,diagnostic=null;
 const chain=async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!=='https://api.smirk.cash'){if(fundingExtensionRequestAllowed(request.url(),original.extensionId))return route.continue();blocked++;return route.abort();}
  assert.equal(request.method(),'POST');const path=url.pathname.replace('/api/v1','');let value;
  if(path==='/auth/check-restore'){auth++;value={exists:true,keys_valid:true,wow_start_height:1};}
  else if(path==='/auth/nostr'){auth++;value={is_new:false,access_token:'fictional-public-session',user:{id:'fictional-user',nostr_pubkey:c.binding.publicNostr}};}
  else if(path==='/wallet/lws/unspent_outs'){queries++;value={asset:'wow',outputs:[c.binding.fictional.output],per_byte_fee:1,fee_mask:1,fork_version:16};}
  else if(path==='/wallet/lws/random_outs'){queries++;value={asset:'wow',amount_outs:[{amount:'0',outputs:c.binding.fictional.decoys}]};}
  else{assert.equal(path,'/wallet/lws/submit_tx');assert.equal(posts++,0);const tx=JSON.parse(request.postData());assert.match(tx.tx_hex,/^[0-9a-f]+$/);await publicFile(join(c.out,'synthetic-submission.json'),{schema:1,signedWire:tx.tx_hex,fictionalInputs:true,financialAuthority:false});value={ok:true};}
  return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(value)});
 };
 const browser=async(options,work,observe)=>withRetainedFundingBrowser(options,async owned=>{
  // Only transport response data is substituted; actual page/frame/gesture ownership remains intact.
  const context=new Proxy(owned.context,{get(target,key){if(key==='route')return async(pattern,_handler)=>target.route(pattern,chain);const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
  return work({...owned,context});
 },async value=>{retirement=value;await observe(value);});
 const bindings={...remoteOwner,remoteFundingFailureCause:error=>{diagnostic={name:['Error','ReferenceError','AssertionError','TypeError','TimeoutError','AggregateError','WowEnrollmentConfirmationRefusal','FinancialOwnerRefusal'].includes(error?.name)?error.name:'withheld',missing: error instanceof ReferenceError&&/^[A-Za-z_][A-Za-z0-9_]* is not defined$/.test(error.message)?error.message.split(' ')[0]:null};return remoteOwner.remoteFundingFailureCause(error);},mkdir,join,createReadStream,prepareFundingInspectionAddon,installFundingInspectionAddon,acquireFundingInspectionOwner,
  withRetainedFundingBrowser:browser,readFundingPublicInput,fundingExtensionRequestAllowed,wire,chromium,original,inventory,preparedAddon,
  browserSelection:{controlledBrowserFundingWowLedgerSelected:()=>true},browserAdmission:{policySha256:'fictional-policy'},STOCK_FUNDING_PAGE,review:c.review,args:['--fund','--review',c.reviewPath,'--expect-review',c.reviewHash],source:c.source,runtime:c.runtime,profile:c.profile,
  publicRaw:Buffer.from(c.publicRaw),assessmentRaw:Buffer.from(c.assessmentRaw),operationIds:c.operationIds,ROOT,hash,canonical,need,digest,
  remoteFundingSource:async()=>{assert.deepEqual(await sourceHashes(),c.sourceHashes);return c.source;},fundingRuntimeSnapshot:async()=>c.runtime,
  writeLine:value=>new Promise((resolve,reject)=>process.stdout.write(JSON.stringify(value)+'\n',error=>error?reject(error):resolve())),
  newPublicFile:async(path,bytes)=>{const fd=await open(path,'wx',0o600);try{await fd.writeFile(bytes);await fd.sync();}finally{await fd.close();}},PURPOSE:'original-alice-browser-stock-funding'};
 const result=await new AsyncFunction(...Object.keys(bindings),body)(...Object.values(bindings));
 await publicFile(join(c.out,'remote-proof.json'),{schema:1,posts,auth,queries,blocked,diagnostic,retirement,ok:result.ok,cause:result.cause,financialAuthority:false});
 process.exitCode=result.ok?0:1;
}

async function bundle(wallet,entry,plugins=[]){
 const js=await readFile(join(wallet,'smirk_wasm.js')),wasm=await readFile(join(wallet,'smirk_wasm_bg.wasm'));assert.equal(hash(js),JS);assert.equal(hash(wasm),WASM);
 const result=await nativeWalletBundle(ROOT,{absWorkingDir:ROOT,entryPoints:[join(ROOT,entry)],bundle:true,write:false,format:'esm',platform:'browser',metafile:true,jsx:'automatic',jsxImportSource:'preact',define:{'import.meta.env':'{}','process.env.NODE_ENV':'"test"'},
 alias:{'@smirk/core/internal/wallet-authority':join(ROOT,'packages/core/src/internal/wallet-authority.ts'),'@smirk/core':join(ROOT,'packages/core/src/index.ts'),'@smirk/wasm':join(ROOT,'packages/wasm/src/index.ts'),'@smirk/assets':join(ROOT,'packages/assets/src/index.ts')},
 plugins:[nativeMakerPrivateBindings(ROOT),...plugins,{name:'joined-admitted-wallet',setup(b){b.onResolve({filter:/smirk_wasm\.js$/},args=>{assert.equal(resolve(args.importer),join(ROOT,'packages/wasm/src/index.ts'));return{path:'wallet',namespace:'joined-wallet'};});b.onLoad({filter:/^wallet$/,namespace:'joined-wallet'},()=>({contents:js.toString('utf8'),loader:'js'}));}}]});
 return{bytes:result.outputFiles[0].contents,wasm,metafile:result.metafile};
}
async function main(wallet,out){
 assert.ok(!process.env.BW_SESSION&&!process.env.SUCH_FLEET_OPERATOR_CONTEXT);assert.equal(resolve(out),out);await mkdir(out,{mode:0o700});const {chromium}=await import('@playwright/test');
 const {FundingOutbox,fundingPolicySha256,MainnetCampaignBudget,decodeFundingBridgeRequest}=await tsImport('../../../scripts/lib/controlled-funding-owner-bindings.ts',import.meta.url);
 const sourceBefore=await sourceHashes(),sourceCommit=execFileSync('/usr/bin/git',['-C',ROOT,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
 const extension=join(out,'extension'),profilePath=join(out,'profile'),addon=join(out,'addon'),owner=join(out,'owner');for(const p of[extension,profilePath,addon,owner])await mkdir(p,{mode:0o700});await mkdir(join(extension,'wasm'),{mode:0o700});
 let mnemonic=generateMnemonic(wordlist,128),password=randomBytes(32).toString('hex'),binding,initRetirement;
 const initial=await bundle(wallet,'packages/e2e/fixtures/controlled-browser-funding.ts',[{name:'fictional-ram-bootstrap',setup(b){b.onLoad({filter:/controlled-browser-funding\.ts$/},async args=>{
  assert.equal(args.path,join(ROOT,'packages/e2e/fixtures/controlled-browser-funding.ts'));let text=await readFile(args.path,'utf8');
  assert.equal(text.split('let phrase = generateMnemonicPhrase();').length,2);text=text.replace('let phrase = generateMnemonicPhrase();','let phrase = (input as any).mnemonic;');
  assert.equal(text.split('return { wallet32: owned.fingerprint,').length,2);text=text.replace('return { wallet32: owned.fingerprint,',"return { fictional: fixture, sourceLtc: owned.addresses.ltc, publicNostr:bytesToHex(owned.keys.nostr.publicKey), publicKeys:['btc','ltc','xmr','wow','grin'].map(asset=>({asset,public_key:bytesToHex(asset==='xmr'||asset==='wow'?owned.keys[asset].publicSpendKey:owned.keys[asset].publicKey)})), wallet32: owned.fingerprint,");
  return{contents:text,loader:'ts',resolveDir:dirname(args.path)};});}}]);
 for(const[name,bytes]of[['fixture.js',initial.bytes],['wallet.wasm',initial.wasm],['wasm/smirk_wasm_bg.wasm',Buffer.from('Public historical sentinel, never initialized')],['background.js','chrome.runtime.onInstalled.addListener(()=>{});'],['popup.html','<!doctype html><script type="module" src="fixture.js"></script>'],['manifest.json',JSON.stringify({manifest_version:3,name:'Fictional joined funding proof',version:'0.0.0',permissions:['storage'],background:{service_worker:'background.js'},content_security_policy:{extension_pages:"script-src 'self' 'wasm-unsafe-eval'; object-src 'none'"}})]])await writeFile(join(extension,name),bytes,{flag:'wx',mode:0o600});
 const extensionId=hash(extension).slice(0,32).replace(/[0-9a-f]/g,c=>String.fromCharCode(97+parseInt(c,16))),profile=await retainedFundingProfileIdentity(profilePath),image=await observedFundingBrowserExecutable(chromium);
 await withRetainedFundingBrowser({chromium,profile:profilePath,extension,expectedProfile:profile,expectedExtensionId:extensionId,expectedExecutableSha256:image.sha256,workTimeoutMs:60000,observeProcess:v=>publicFile(join(out,'bootstrap-process.json'),v)},async({context,origin})=>{
  await context.route('**/*',route=>fundingExtensionRequestAllowed(route.request().url(),extensionId)?route.continue():route.abort());await context.routeWebSocket(()=>true,r=>r.close());const page=await context.newPage();await page.goto(origin+'/popup.html');await page.waitForFunction(()=>!!globalThis.controlledFundingFixture);
  binding=await page.evaluate(input=>globalThis.controlledFundingFixture.bootstrap(input),{create:true,password,mnemonic,allowMissingWow:true});await page.evaluate(()=>globalThis.controlledFundingFixture.lock());
 },async value=>{initRetirement=value;await publicFile(join(out,'bootstrap-retirement.json'),value);});
 assert.ok(initRetirement.terminal&&initRetirement.normalExit);
 const now=Date.now(),until=now+300000,backend='https://api.smirk.cash/api/v1',reviewId=hash('fictional-joined-review');
 const review={caseId:'fictional-joined-case',reviewId,operationId:'fictional-wow-send',walletFingerprint:binding.wallet32,backendUrl:backend,validUntil:until};
 const campaign={campaignId:'fictional-joined-campaign',reviewDigest:reviewId,network:'mainnet',caps:{LTC:'1000000000000',WOW:'1000000000000'}};
 const operation={review,asset:'wow',sourceAddress:binding.sourceAddress,destination:binding.sourceAddress,amountAtomic:'100000000000',maxSourceFeeAtomic:'1000000'};
 const policy={schema:1,campaign,walletFingerprint:binding.wallet32,backendUrl:backend,saltHex:hash('fictional-joined-salt'),operations:[operation]},policyHash=fundingPolicySha256(policy),o=binding.fictional.output;
 const assessment={schema:1,kind:'smirk-existing-account-funding-assessment',wallet:'alice',checkedAt:now,reviewSha256:reviewId,sourceSha256:hash('fictional-source'),backendReceiptSha256:hash('fictional-backend'),walletFingerprint:binding.wallet32,network:'mainnet',fundingAuthority:false,
 wow:{asset:'WOW',sourceAddress:binding.sourceAddress,planning:{targetAtomic:operation.amountAtomic,feeEstimateOnly:true},fundingAuthority:false,blockchainHeight:200,candidateInputs:[{txid:o.tx_hash,index:o.index,globalIndex:o.global_index,amountAtomic:o.amount,height:o.height,subaddress:o.subaddr_index,unlockTime:0,observedInputSha256:hash(canonical(o)),maturity:'explicit-block-unlock-and-age4'}],observedInventory:[{txid:o.tx_hash,index:o.index,observedInputSha256:hash(canonical(o)),candidacy:'candidate'}],feeParameters:{perByteAtomic:'1',maskAtomic:'1',forkVersion:16}}};
 const assessmentRaw=canonical(assessment),publicReview={policy,reviewedAt:now,validUntil:until,maxRunMs:120000,ltcFeeRateSatPerVb:1,inputAssessment:{sha256:hash(assessmentRaw)},backendAdmission:{receiptSha256:assessment.backendReceiptSha256}},publicRaw=canonical(publicReview);
 const inventory=await fundingArtifactInventory(extension),selection={policySha256:policyHash,inputAssessmentSha256:hash(assessmentRaw),backendReceiptSha256:assessment.backendReceiptSha256,receiveTargetsReceiptSha256:hash('fictional-targets'),retainedProfileIdentitySha256:hash(canonical(profile)),originalExtensionDirectorySha256:inventory.sha256,extensionId,walletWasmSha256:WASM};
 const built=await bundle(wallet,'packages/e2e/fixtures/controlled-browser-funding-entry.ts',[controlledFundingInlineWalletPlugin(initial.wasm),{name:'fictional-exact-policy',setup(b){b.onLoad({filter:/controlled-browser-funding-selection\.ts$/},async args=>{
  assert.equal(args.path,join(ROOT,'scripts/lib/controlled-browser-funding-selection.ts'));const text=await readFile(args.path,'utf8'),old='export const controlledBrowserFundingSelection: Readonly<ControlledBrowserFundingSelection> | null = null;',oldLedger='export const controlledBrowserFundingWowLedgerSelection: Readonly<{policySha256:string;activationEvidenceSha256:string}> | null = null;';assert.equal(text.split(old).length,2);assert.equal(text.split(oldLedger).length,2);return{contents:text.replace(old,'export const controlledBrowserFundingSelection: Readonly<ControlledBrowserFundingSelection> | null = Object.freeze('+JSON.stringify(selection)+');').replace(oldLedger,'export const controlledBrowserFundingWowLedgerSelection: Readonly<{policySha256:string;activationEvidenceSha256:string}> | null = Object.freeze('+JSON.stringify({policySha256:policyHash,activationEvidenceSha256:hash('fictional-ledger-review')})+');'),loader:'ts',resolveDir:dirname(args.path)};});}}]);
 const graphBefore=await graphHashes([initial.metafile,built.metafile]);await publicFile(join(out,'compiled-graphs.json'),{bootstrap:initial.metafile,financial:built.metafile});await publicFile(join(out,'compiled-source-before.json'),graphBefore);
 const files=[{path:STOCK_FUNDING_PAGE,raw:Buffer.from('<!doctype html><meta charset="utf-8"><script type="module" src="controlled-stock-funding.js"></script>')},{path:'controlled-stock-funding.js',raw:built.bytes}];
 for(const row of files)await writeFile(join(addon,row.path),row.raw,{flag:'wx',mode:0o600});
 const manifest={schema:1,kind:'controlled-stock-funding-inline-wallet-addon',inlineWallet:true,originalWalletReplacement:false,metadataOnly:false,walletInitialization:true,privateOwnerExports:true,walletJavascriptSha256:JS,walletWasmSha256:WASM,walletWasmBytes:initial.wasm.length,financialAuthority:false,files:files.map(row=>({path:row.path,bytes:row.raw.length,sha256:hash(row.raw)}))};await publicFile(join(addon,'addon.json'),manifest);
 const remoteReview={out:join(out,'remote-browser'),validUntil:until,maxRunMs:120000,addonDirectory:addon,addonManifestSha256:hash(await readFile(join(addon,'addon.json'))),publicReviewPath:join(out,'public-review.json'),publicReviewSha256:hash(publicRaw),inputAssessmentPath:join(out,'assessment.json'),inputAssessmentSha256:hash(assessmentRaw),chromiumSha256:image.sha256};
 await writeFile(remoteReview.publicReviewPath,publicRaw,{flag:'wx',mode:0o600});await writeFile(remoteReview.inputAssessmentPath,assessmentRaw,{flag:'wx',mode:0o600});
 const reviewPath=join(out,'remote-review.json');await publicFile(reviewPath,remoteReview);const reviewHash=hash(await readFile(reviewPath));
 const config={out,sourceHashes:sourceBefore,original:{profile:profilePath,extension,ownerDirectory:owner,extensionId},binding,review:remoteReview,reviewPath,reviewHash,source:{sourceCommit,codeSha256:hash(canonical(sourceBefore))},runtime:{schema:1,explicitSyntheticAdmission:true},profile,publicRaw,assessmentRaw,operationIds:[review.operationId]};
 const configPath=join(out,'public-config.json');await publicFile(configPath,config);
 const parentSource=await readFile(join(ROOT,'scripts/controlled-browser-stock-funding-remote-controller.py'));assert.equal(hash(parentSource),sourceBefore['scripts/controlled-browser-stock-funding-remote-controller.py']);await writeFile(join(out,'reviewed-parent.py'),parentSource,{flag:'wx',mode:0o600});
 const proxyPath=join(ROOT,'packages/e2e/scripts/controlled-funding-joined-proxy.py');
 const sshPath=join(ROOT,'scripts/controlled-browser-stock-funding-ssh.mjs');let ssh=await readFile(sshPath,'utf8');const token='joined'+randomUUID().replaceAll('-','');let child;
 globalThis[token]=value=>{child=value;};
 const old="import { spawn } from 'node:child_process';";assert.equal(ssh.split(old).length,2);
 ssh=ssh.replace(old,`import{spawn as realSpawn}from'node:child_process';const spawn=(_command,_args,options)=>{const child=realSpawn('/usr/bin/python3',['-I','-B',${JSON.stringify(proxyPath)},${JSON.stringify(configPath)},${JSON.stringify(process.execPath)},${JSON.stringify(SELF)}],{...options,stdio:['pipe','pipe','pipe','pipe']});globalThis[${JSON.stringify(token)}](child);return child;};`);
 ssh=ssh.replace("import { ORIGINAL_FUNDING_INSPECTION } from '../packages/e2e/scripts/controlled-browser-funding-inspect.mjs';",'const ORIGINAL_FUNDING_INSPECTION='+JSON.stringify({extensionId})+';');
 ssh=ssh.replace(/from '(\.\.\/[^']+)'/g,(_,name)=>'from '+JSON.stringify(pathToFileURL(resolve(dirname(sshPath),name)).href));
 const transport=await import('data:text/javascript;base64,'+Buffer.from(ssh).toString('base64'));
 const controller=new AbortController(),remote=await transport.startFundingRemote({review:{remoteSourceDirectory:'/home/jw/src/fictional-joined',remoteReviewPath:'/home/jw/Build/fictional-joined/review.json',remoteReviewSha256:reviewHash},sourceCommit,signal:controller.signal,remoteReview:{profileIdentity:profile}});
 const budgetPath=join(out,'budget'),outboxPath=join(out,'outbox');const initialBudget=MainnetCampaignBudget.create(budgetPath,campaign);initialBudget.reserve({intentId:'prior-fictional-intent',caseId:'prior-fictional-case',asset:'LTC',amount:'100',maxSourceFee:'10',sourceWalletScope:'prior-fictional-source',backend:'prior-fictional-backend',targetIdentity:'prior-fictional-target'});initialBudget.close();let budget,outbox,dispatcher,memoryRetired=false,sshRetirement,remoteResult,feeder,feederDone,borrowedRef,privateRetirement;
 try{
  const memoryDir=join(dirname(out),'memory'),memoryManifest=JSON.parse(await readFile(join(memoryDir,'memory-producer.json'))),memoryBytes=await readFile(join(memoryDir,'memory-producer.mjs'));
  assert.equal(hash(memoryBytes),memoryManifest.javascript.sha256);const validated=await validateControlledFundingMemoryProducer({root:ROOT,producerPath:join(memoryDir,'memory-producer.mjs'),expectedSha256:memoryManifest.javascript.sha256,expectedManifestSha256:hash(await readFile(join(memoryDir,'memory-producer.json'))),walletDirectory:wallet});const producer=await loadControlledFundingMemoryProducer(validated);
  feeder=spawn(process.execPath,['-e','process.stdin.pipe(process.stdout)'],{detached:true,stdio:['pipe','pipe','ignore'],env:{PATH:'/usr/bin:/bin'}});feederDone=new Promise(resolve=>feeder.once('close',(code,signal)=>resolve({code,signal})));
  const mnemonicFrame=frame(mnemonic);mnemonic='';feeder.stdin.end(mnemonicFrame,()=>mnemonicFrame.fill(0));
  await withFundingMnemonicFrame(feeder.stdout,remote.signal,async phrase=>{
   await producer.withExistingOutboxRoot(phrase,initial.wasm,{walletFingerprint:binding.wallet32,authenticatedPublicKeysSha256:hash(canonical(binding.publicKeys)),sourceAddresses:{ltc:binding.sourceLtc,wow:binding.sourceAddress}},borrowKey=>{
    budget=MainnetCampaignBudget.open(budgetPath,campaign);outbox=FundingOutbox.create({directory:outboxPath,policy,expectedPolicySha256:policyHash,budget,borrowKey:consume=>borrowKey(key=>{borrowedRef=key;consume(key);}),assertCurrent:()=>remote.assertCurrent(),signal:remote.signal});
   });phrase='';
  });memoryRetired=true;assert.ok(borrowedRef.every(byte=>byte===0));
  privateRetirement=await feederDone;assert.deepEqual(privateRetirement,{code:0,signal:null});assert.throws(()=>process.kill(-feeder.pid,0),error=>error.code==='ESRCH');
  dispatcher=financial.fixedRemoteDispatcher(outbox,policyHash,[review.operationId],()=>remote.assertCurrent(),decodeFundingBridgeRequest);
  const privateFrame=frame(password);child.stdio[3].end(privateFrame,()=>privateFrame.fill(0));password='';
  for(;;){const value=await remote.next(until);if(value.kind==='controlled-stock-funding-remote-result'){remoteResult=value;break;}const reply=await dispatcher.dispatch(value.request);await remote.reply(value.id,reply);}
  sshRetirement=await remote.retire();assert.ok(financial.knownRemoteRetirement(remoteResult,image.sha256));assert.ok(sshRetirement.protocolClean===true&&sshRetirement.terminal&&sshRetirement.exitCode===0&&!sshRetirement.signals.length);assert.equal(remoteResult.ok,true,remoteResult.cause);
  dispatcher.retired();financial.assertOutboxReports(outbox.inspect(),policyHash,remoteResult.reports,[review.operationId]);assert.equal(budget.snapshot().cumulativeReserved.WOW,'100001000000');assert.equal(budget.snapshot().cumulativeReserved.LTC,'110');
  await publicFile(join(out,'outbox-public-result.json'),outbox.inspect());
 }finally{
  mnemonic='';password='';dispatcher?.revoke();if(!sshRetirement)sshRetirement=await remote.retire();
  if(memoryRetired&&financial.knownRemoteRetirement(remoteResult,image.sha256)&&sshRetirement.protocolClean===true&&sshRetirement.terminal&&!sshRetirement.signals.length){outbox?.close();budget?.close();}
  if(feeder&&feeder.exitCode===null){feeder.stdin.destroy();feeder.kill('SIGTERM');await feederDone;}
  delete globalThis[token];
 }
 const graphAfter=await graphHashes([initial.metafile,built.metafile]);assert.deepEqual(graphAfter,graphBefore);await publicFile(join(out,'compiled-source-after.json'),graphAfter);
 assert.deepEqual(await sourceHashes(),sourceBefore);assert.equal((await fundingArtifactInventory(extension)).sha256,inventory.sha256);assert.equal(hash(await readFile(join(wallet,'smirk_wasm.js'))),JS);assert.equal(hash(await readFile(join(wallet,'smirk_wasm_bg.wasm'))),WASM);
 await publicFile(join(out,'results.json'),{schema:1,ok:true,kind:'joined-fictional-funding-proof',sourceCommit,sourceHashes:sourceBefore,compiledSourceBeforeAfterMatch:true,compiledGraphSha256:hash(await readFile(join(out,'compiled-graphs.json'))),compiledSourceSha256:hash(canonical(graphBefore)),walletJavascriptSha256:JS,walletWasmSha256:WASM,actualInlineRenderer:true,actualOperationPasswordDialog:true,actualNativeSigner:true,actualMemoryProducer:true,actualTemporaryOutboxAndBudget:true,actualPrivatePasswordPipe:true,actualPrivateMnemonicPipe:true,privateRetirement,borrowedCopyZeroed:borrowedRef.every(byte=>byte===0),actualParentCanonicalProtocol:true,actualSshHelperLocalLaunchProjection:true,bootstrapRetirement:initRetirement,sshRetirement,remoteRetirement:remoteResult.retirement,syntheticHttpAndChain:true,publicAdmissionProjected:true,originalCompanyProfileOpened:false,vaultAccess:false,financialActivation:false,settlementVerified:false});
 console.log(JSON.stringify({ok:true,receipt:join(out,'results.json'),financialActivation:false}));
}
let phase='arguments';try{if(process.argv[2]==='--remote-child'){phase='remote-session';await remoteChild(process.argv[3]);}else{assert.equal(process.argv.length,6);assert.equal(process.argv[2],'--wallet-pkg');assert.equal(process.argv[4],'--out');phase='joined';await main(process.argv[3],process.argv[5]);}}
catch(error){const message=String(error?.message||'');const allowed=new Set(['funding_memory_canonical_clean_source','funding_memory_manifest_or_bundle','funding_memory_retained_source_changed','funding_memory_validation_runtime_changed','funding_ssh_child_terminal','funding_ssh_lifetime_lost','funding_ssh_unexpected_eof','remote_funding_owner_revoked']);console.error(JSON.stringify({diagnostic:allowed.has(message)?message:'withheld',ok:false,phase,cause:error instanceof Error&&/^(?:remote_funding|funding|browser_funding|controlled_browser_funding)_[a-z0-9_]+$/.test(error.message)?error.message:'joined_proof_refused',code:error?.code==='ERR_ASSERTION'?'assertion':null,financialActivation:false}));process.exitCode=1;}
