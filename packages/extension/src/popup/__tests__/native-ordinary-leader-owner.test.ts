/** Actual owner functions with inert registry entries. Native provenance is qualified by the browser cohort. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {ordinaryLeaderActionProjection} from '../native-ordinary-leader-admission';
import {makerSettlementRequest} from '../native-maker-settlement-policy';
const gate=()=>{let resolve!:()=>void;const promise=new Promise<void>(yes=>{resolve=yes;});return{promise,resolve};};
async function model(){
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const names=['ordinaryLeaderPresentation','dispatchOrdinaryLeaderSettlement','refreshOrdinaryLeaderPresentation'];
 const code=ts.transpileModule(tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.includes(n.name?.text??'')).map(n=>n.getText(tree).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const registry=new WeakMap(),calls:string[]=[],wait=gate();let current=true,delayed=false,phase='Unknown';
 const metadata={fundingObserved:true,watchAcknowledged:true,effects:[{kind:'msg4',state:'unknown',attempts:1},{kind:'msg5',state:'prepared',attempts:0},{kind:'refund',state:'prepared',attempts:0},{kind:'refund-spend',state:'prepared',attempts:0}]};
 const owner={original:false,source:{check(initial:boolean){if(!current||initial)throw Error('closed');}},phase,busy:false,current(){if(!current)throw Error('revoked');return metadata;},async refresh(){if(delayed)await wait.promise;if(!current)throw Error('revoked');owner.phase=phase;}};
 const handle={readyBackupFileView:()=>({phase:'unavailable'}),async retryFundingIntent(){calls.push('retry');return{ok:true};},async publishMsg4(retry:boolean){calls.push('msg4:'+retry);},async fundLock(){calls.push('FUND');},async observeWowDeposit(){calls.push('observe');}};
 registry.set(handle,owner);
 const api=new Function('ordinarySettlementOwners','ordinaryMakerSessions','ordinaryMakerOwners','ordinaryLeaderActionProjection','makerSettlementRequest','fail',code+';return {ordinaryLeaderPresentation,dispatchOrdinaryLeaderSettlement,refreshOrdinaryLeaderPresentation};')(registry,new WeakMap(),new WeakMap(),ordinaryLeaderActionProjection,makerSettlementRequest,(cause:string)=>{throw Object.assign(Error('refused'),{cause});});
 return{api,handle,owner,calls,wait,metadata,setPhase(value:string){phase=value;},revoke(){current=false;},delay(){delayed=true;}};
}
test('ordinary dispatch rejects copied, foreign and read-only handles before inspecting requests or calling effects',async()=>{
 const f=await model();for(const handle of [{},{...f.handle}]){
  let getter=false;await assert.rejects(f.api.dispatchOrdinaryLeaderSettlement(handle,{get action(){getter=true;return'fund-lock';}}));assert.equal(getter,false);
 }
 assert.deepEqual(f.calls,[]);assert.deepEqual(f.api.ordinaryLeaderPresentation(undefined,{}).settlementActions,[]);
});
test('historical unknown can retry exact intent but cannot use initial funding or fresh publication for attempted effects',async()=>{
 const f=await model();await assert.rejects(f.api.dispatchOrdinaryLeaderSettlement(f.handle,{action:'fund-lock'}));
 await assert.rejects(f.api.dispatchOrdinaryLeaderSettlement(f.handle,{action:'publish-msg4',retry:false}));
 await f.api.dispatchOrdinaryLeaderSettlement(f.handle,{action:'publish-msg4',retry:true});
 await f.api.dispatchOrdinaryLeaderSettlement(f.handle,{action:'retry-funding-intent'});assert.deepEqual(f.calls,['msg4:true','retry']);
 f.setPhase('Submitted');await assert.rejects(f.api.dispatchOrdinaryLeaderSettlement(f.handle,{action:'retry-funding-intent'}));assert.deepEqual(f.calls,['msg4:true','retry']);
});
test('changed source and concurrent dispatch during fresh ledger observation cannot reach effects',async()=>{
 const f=await model();f.delay();const running=f.api.dispatchOrdinaryLeaderSettlement(f.handle,{action:'retry-funding-intent'});await Promise.resolve();
 await assert.rejects(f.api.dispatchOrdinaryLeaderSettlement(f.handle,{action:'retry-funding-intent'}));f.revoke();f.wait.resolve();await assert.rejects(running);
 assert.deepEqual(f.calls,[]);assert.equal(f.owner.phase,undefined);
});
test('raw ordinary fundLock cannot accept UI flags or copied capability labels',async()=>{
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let value:ts.Expression|undefined;
 const visit=(n:ts.Node)=>{if(ts.isPropertyAssignment(n)&&n.name.getText(tree)==='fundLock')value=n.initializer;ts.forEachChild(n,visit);};visit(tree);assert(value);
 const js=ts.transpileModule('const invoke='+value!.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 let funds=0;const handle={approved:true},registry=new WeakMap();
 const invoke=new Function('own','original','firstMakerCases','ordinarySettlementOwners','handle','assertMakerInitialFundingAdmission','withInitialFunding','fail',js+';return invoke;')((work:()=>unknown)=>Promise.resolve().then(work),{makerPolicy:{approved:true}},new WeakMap(),registry,handle,()=>{throw Error('closed');},()=>{funds++;},()=>{throw Error('refused');});
 await assert.rejects(invoke());registry.set({...handle},{original:true,source:{initial:{}}});await assert.rejects(invoke());assert.equal(funds,0);
});

test('public ordinary maker refuses null, invalid and stale admission before prompts, enrollment, entropy or publication',async()=>{
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const declaration=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='createNativeMaker')!;
 const code=ts.transpileModule(declaration.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 for(const failure of ['initial-null','historical-null','invalid-selector','surface','artifact','stale-backend','terms','none']){
  const touched:string[]=[];
  const api=new Function('currentOrdinaryLeaderAdmission','currentHistoricalLeaderSupport','LTC_SPEND_LEDGER_INSTALLATION_ENABLED','WOW_SPEND_LEDGER_INSTALLATION_ENABLED','ordinaryBrowserSurface','walletKeystore','captureOrdinarySource','proposal','assertOrdinaryLeaderTerms','fail','createNativeMakerOwned',code+';return createNativeMaker;')(
   ()=>{if(failure==='invalid-selector')throw Error('invalid');return failure==='initial-null'?null:{};},()=>failure==='historical-null'?null:{},true,true,
   ()=>{if(failure==='surface')throw Error('surface');},{getUnlocked:()=>({})},
   async()=>{if(failure==='artifact')throw Error('artifact');return{check(){if(failure==='stale-backend')throw Error('changed');}};},
   (input:unknown)=>input,()=>{if(failure==='terms')throw Error('terms');},()=>{throw Error('closed');},
   async()=>{touched.push('prompt','enrollment','entropy','publication');return{};});
  if(failure==='none')await api({},[],'public');else await assert.rejects(api({},[],'public'));
  assert.deepEqual(touched,failure==='none'?['prompt','enrollment','entropy','publication']:[]);
 }
});
