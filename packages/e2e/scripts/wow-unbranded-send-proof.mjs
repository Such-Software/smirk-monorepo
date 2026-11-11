/** Test-only ordinary WOW UI proof. No qualification grant, real backend or production selector edit. */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { chromium } from '@playwright/test';
import { nativeWalletBundle } from './basicswap-browser-builders.mjs';
import { nativeMakerPrivateBindings } from './basicswap-native-maker-session.mjs';
import { withRetainedFundingBrowser, retainedFundingProfileIdentity, observedFundingBrowserExecutable } from './controlled-browser-funding-browser.mjs';
const ROOT=resolve(fileURLToPath(new URL('../../../',import.meta.url))),hash=b=>createHash('sha256').update(b).digest('hex');
const args=process.argv.slice(2);assert.equal(args.length,4);assert.equal(args[0],'--wallet-pkg');assert.equal(args[2],'--out');for(const p of [args[1],args[3]])assert.ok(isAbsolute(p)&&resolve(p)===p);
const wallet=args[1],out=args[3],extension=join(out,'extension');await mkdir(out,{mode:0o700});await mkdir(extension,{mode:0o700});
const js=await readFile(join(wallet,'smirk_wasm.js')),wasm=await readFile(join(wallet,'smirk_wasm_bg.wasm'));
assert.equal(hash(js),'3d3fecd9d2fa66f1ef096fb94ea2a597d149f41af6f65175795e486d1533261c');assert.equal(hash(wasm),'6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0');
const projected=[];
function activateLiteral(source,file,name){const tree=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true),found=[];for(const st of tree.statements)if(ts.isVariableStatement(st))for(const d of st.declarationList.declarations)if(ts.isIdentifier(d.name)&&d.name.text===name)found.push(d);assert.equal(found.length,1);const value=found[0].initializer;assert.ok(value&&[ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword].includes(value.kind));projected.push({file,name,original:source.slice(value.getStart(tree),value.end)});return source.slice(0,value.getStart(tree))+'true'+source.slice(value.end);}
const paths={
 'packages/core/src/payments/wow-spend-ledger-policy.ts':'WOW_SPEND_LEDGER_INSTALLATION_ENABLED',
 'packages/core/src/payments/wow-spend-ledger.ts':'WOW_ORDINARY_OPERATION_PRODUCER_ENABLED'
};
let phase='bundle',lastProgress=null;const retirements=[],processes=[],results=[];
try{
 const built=await nativeWalletBundle(ROOT,{absWorkingDir:ROOT,entryPoints:[join(ROOT,'packages/e2e/fixtures/wow-unbranded-send.tsx')],bundle:true,write:false,format:'esm',platform:'browser',metafile:true,jsx:'automatic',jsxImportSource:'preact',define:{'import.meta.env':'{}','process.env.NODE_ENV':'"test"'},
 alias:{'@smirk/core/internal/wallet-authority':join(ROOT,'packages/core/src/internal/wallet-authority.ts'),'@smirk/core':join(ROOT,'packages/core/src/index.ts'),'@smirk/ui':join(ROOT,'packages/ui/src/index.ts'),'@smirk/wasm':join(ROOT,'packages/wasm/src/index.ts'),'@smirk/assets':join(ROOT,'packages/assets/src/index.ts')},
 plugins:[{name:'two-literal-test-data-only',setup(b){b.onLoad({filter:/wow-spend-ledger(?:-policy)?\.ts$/},async a=>{const rel=a.path.slice(ROOT.length+1),name=paths[rel];assert.ok(name);return{contents:activateLiteral(await readFile(a.path,'utf8'),rel,name),loader:'ts',resolveDir:resolve(a.path,'..')};});}},nativeMakerPrivateBindings(ROOT),{name:'exact-admitted-wallet',setup(b){b.onResolve({filter:/smirk_wasm\.js$/},a=>{assert.equal(resolve(a.importer),join(ROOT,'packages/wasm/src/index.ts'));return{path:'wallet',namespace:'proof-wallet'};});b.onLoad({filter:/^wallet$/,namespace:'proof-wallet'},()=>({contents:js.toString('utf8'),loader:'js'}));}}]});
 assert.equal(projected.length,2);const inputs=Object.keys(built.metafile.inputs);assert.equal(inputs.filter(x=>/core\/src\/keystore\.ts$/.test(x)).length,1);assert.equal(inputs.filter(x=>/popup\/singletons\.ts$/.test(x)).length,1);assert.ok(!inputs.some(x=>x.includes('wow-ordinary-send-bridge')));
 const virtual=inputs.filter(x=>x.includes(':')||x.startsWith('<')),sourcePaths=inputs.filter(x=>!virtual.includes(x)).map(x=>resolve(ROOT,x));const snapshot=async()=>Object.fromEntries(await Promise.all(sourcePaths.map(async p=>[p,hash(await readFile(p))])));sourcePaths.push(fileURLToPath(import.meta.url),join(ROOT,'packages/e2e/scripts/controlled-browser-funding-browser.mjs'));const before=await snapshot();
 for(const [name,bytes]of Object.entries({'fixture.js':built.outputFiles[0].contents,'wallet.wasm':wasm,'background.js':'chrome.runtime.onInstalled.addListener(()=>{});','popup.html':'<!doctype html><meta charset="utf-8"><script type="module" src="fixture.js"></script>','manifest.json':JSON.stringify({manifest_version:3,name:'Fictional unbranded ordinary WOW',version:'0.0.0',permissions:['storage'],background:{service_worker:'background.js'},content_security_policy:{extension_pages:"script-src 'self' 'wasm-unsafe-eval'; object-src 'none'"}})}))await writeFile(join(extension,name),bytes,{flag:'wx',mode:0o600});
 await writeFile(join(out,'metafile.json'),JSON.stringify(built.metafile)+'\n',{flag:'wx',mode:0o600});
 // Chromium's unpacked path-derived expected ID is checked against the actual runtime.
 const expectedId=hash(extension).slice(0,32).replace(/[0-9a-f]/g,x=>String.fromCharCode(97+parseInt(x,16))),executable=await observedFundingBrowserExecutable(chromium);
 let blocked=0,pageErrors=0;
 async function browser(profile,work){return withRetainedFundingBrowser({chromium,profile,extension,expectedProfile:await retainedFundingProfileIdentity(profile),expectedExtensionId:expectedId,expectedExecutableSha256:executable.sha256,workTimeoutMs:120000,observeProcess:r=>{processes.push(r);}},async({context,origin})=>{
  await context.route('**/*',r=>{const protocol=new URL(r.request().url()).protocol;return ['chrome-extension:','about:'].includes(protocol)?r.continue():(blocked++,r.abort());});await context.routeWebSocket(()=>true,r=>{blocked++;r.close();});
  const page=await context.newPage();page.on('pageerror',()=>pageErrors++);page.on('dialog',dialog=>dialog.accept());await page.goto(origin+'/popup.html');await page.waitForFunction(()=>!!globalThis.unbrandedWow);try{return await work(page);}catch(e){try{lastProgress=await page.evaluate(()=>globalThis.unbrandedWow?.progress());}catch{}throw e;}
 },r=>{retirements.push(r);});}
 async function passwordDialogs(page,password,done){let prompts=0,enrollment=false;const end=Date.now()+90000;while(Date.now()<end){if(await done())return {prompts,enrollment};const field=page.getByTestId('operation-password');if(await field.isVisible()){prompts++;enrollment ||= await page.getByText('Confirm your password to send WOW and save payment recovery details on this device.',{exact:true}).isVisible();await field.fill(password);await page.getByTestId('operation-password-confirm').click();}await page.waitForTimeout(50);}throw Error('proof_password_completion_timeout');}
 for(const mode of ['send','typed-near-max','max','response-loss','max-response-loss','tiny-max','fee-only-max']){
  const tiny=mode==='tiny-max'?'spendable':mode==='fee-only-max'?'fee-only':undefined,isSweep=mode==='max'||mode==='max-response-loss'||!!tiny,isLost=mode.endsWith('response-loss');phase=mode;const profile=join(out,'profile-'+mode);await mkdir(profile,{mode:0o700});let password=randomBytes(32).toString('hex'),binding,sent;
  try{await browser(profile,async page=>{
   phase=mode+'-bootstrap';binding=await page.evaluate(input=>globalThis.unbrandedWow.bootstrap(input),{password,create:true,loseResponse:isLost,tiny});
   phase=mode+'-address';await page.getByTestId('send-address-input').fill(binding.destination);await page.getByTestId('send-address-continue').click();
   if(isSweep)await page.getByTestId('send-max-button').click();else await page.getByTestId('send-amount-input').fill(mode==='typed-near-max'?'29.999999915':'1');
   phase=mode+'-compose';await page.getByTestId('send-compose-continue').click();await page.getByTestId('send-review-submit').click();
   phase=mode+'-send';const authorization=await passwordDialogs(page,password,()=>page.evaluate(()=>globalThis.unbrandedWow.progress().done||globalThis.unbrandedWow.progress().errors>0));
   assert.ok(authorization.enrollment&&authorization.prompts>=1);sent=await page.evaluate(()=>globalThis.unbrandedWow.snapshot());sent.authorization=authorization;assert.equal(sent.mode,'ledger');if(mode==='fee-only-max'){assert.equal(sent.posts,0);assert.equal(sent.result?.ok,false);assert.deepEqual(sent.rows,[]);await page.evaluate(()=>globalThis.unbrandedWow.lock());return;}assert.equal(sent.posts,1);assert.equal(sent.errors,0);assert.equal(sent.parsedOutputs,2);assert.equal(sent.parsedInputs,tiny?1:isSweep||mode==='typed-near-max'?3:1);assert.equal(sent.result.ok,!isLost);if(!isLost)await page.getByTestId('send-done-txid').waitFor();
   if(mode==='typed-near-max'){assert.equal(sent.result.amount,'2999999991500');assert.equal(BigInt(binding.total)-BigInt(sent.result.amount)-BigInt(sent.result.fee),5078n);}
   if(mode==='max'||mode==='tiny-max'){assert.equal(BigInt(sent.result.amount)+BigInt(sent.result.fee),BigInt(binding.total));assert.ok(BigInt(sent.result.fee)<=BigInt(binding.sweepFeeCeiling));sent.economicChangeAtoms='0';if(tiny){assert.ok(BigInt(binding.sweepFeeCeiling)>BigInt(binding.total));assert.ok(BigInt(sent.result.fee)<BigInt(binding.total));}}
   if(isLost){assert.equal(sent.rows.length,1);assert.equal(sent.rows[0].kind,'OrdinaryWow');assert.equal(sent.rows[0].phase,'Signed');assert.equal(sent.rows[0].attempt,'unknown');}
   await page.evaluate(()=>globalThis.unbrandedWow.lock());
  });
  if(isLost)await browser(profile,async page=>{
   await page.evaluate(input=>globalThis.unbrandedWow.bootstrap(input),{password,create:false,wallet32:binding.wallet32,loseResponse:true});const beforeRecovery=await page.evaluate(()=>globalThis.unbrandedWow.snapshot());assert.deepEqual(beforeRecovery.rows,sent.rows);assert.equal(beforeRecovery.posts,0);
   await page.getByTestId('wow-payment-recovery').locator('summary').click();await page.getByTestId('wow-recovery-read').click();await page.getByTestId('wow-recovery-check').waitFor();assert.equal(await page.getByTestId('wow-recovery-broadcast').count(),0);
   await page.getByTestId('wow-recovery-check').click();await passwordDialogs(page,password,()=>page.getByRole('status').filter({hasText:'could not confirm'}).isVisible());
   const after=await page.evaluate(()=>globalThis.unbrandedWow.snapshot());assert.equal(after.posts,0);assert.ok(after.evidenceReads>=1);assert.deepEqual(after.rows,sent.rows);await page.evaluate(()=>globalThis.unbrandedWow.lock());results.push({case:'cold-recovery-'+mode,sameSavedSignedPayment:true,submissionCount:0,confirmation:'unknown'});
  });results.push({case:mode,...sent});}finally{password='';}
 }
 assert.equal(blocked,0);assert.equal(pageErrors,0);assert.deepEqual(await snapshot(),before);assert.ok(retirements.every(r=>r.terminal&&r.normalExit&&r.groupAbsent&&r.signals.length===0));
 await writeFile(join(out,'results.json'),JSON.stringify({schema:1,ok:true,source:ROOT,sourceHashes:before,projected,virtualInputs:virtual,results,processes,retirements,walletWasmSha256:hash(wasm),limits:{syntheticChain:true,realOnboarding:false,liveSettlement:false,financialAuthority:false,ordinaryQualificationBrand:false,rawPrivateValuesRetained:false}},null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify({ok:true,receipt:join(out,'results.json')}));
}catch(error){const safeCause=/^funding_[a-z_]+$/.test(error?.message??'')?error.message:null;await writeFile(join(out,'failure.json'),JSON.stringify({ok:false,phase,safeCause,lastProgress,frames:(error?.stack??'').match(/(?:fixture\.js|wow-unbranded-send-proof\.mjs):[0-9]+:[0-9]+/g),name:error?.name,code:error?.code??null,retirements,financialAuthority:false})+'\n',{flag:'wx',mode:0o600});console.error(JSON.stringify({ok:false,phase,safeCause,lastProgress,frames:(error?.stack??'').match(/(?:fixture\.js|wow-unbranded-send-proof\.mjs):[0-9]+:[0-9]+/g),name:error?.name,code:error?.code??null}));process.exitCode=1;}
