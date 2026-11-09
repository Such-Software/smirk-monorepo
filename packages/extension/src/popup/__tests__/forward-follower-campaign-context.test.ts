/** Actual forward campaign context and native-stage bodies with modeled Session inputs. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

async function sourceFunctions(names:string[],args:Record<string,unknown>){
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const found=tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name&&names.includes(n.name.text));assert.equal(found.length,names.length);
 const code=ts.transpileModule(found.map(n=>n.getText(tree)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 return new Function(...Object.keys(args),code+';return {'+names.join(',')+'};')(...Object.values(args));
}
test('campaign binds the selected wallet, backend, relays, role and bounded amounts without adopting caller mutation',async()=>{
 const wallet={fingerprint:'12'.repeat(32)},policy={walletFingerprint:wallet.fingerprint,backend:{url:'https://backend.example/',dialect:'flat'},
  relayUrls:['wss://relay.example/'],limits:{ltcPrincipalAtoms:'100',wowPrincipalAtoms:'200',wowDepositFeeAtoms:'10'}};
 let selected:any=policy,url=policy.backend.url;const api={getBaseUrl:()=>url,getWalletApiStyle:()=> 'flat'};
 const {copyForwardCampaignContext:copy,forwardCampaignCheck:check}=await sourceFunctions(['copyForwardCampaignContext','forwardCampaignCheck'],
  {currentForwardFollowerCampaign:()=>selected,api,uint:BigInt,fail:()=>{throw Error('refused');}});
 const input={relayUrls:['wss://relay.example/'],maxWowFeeAtoms:'10'},context=copy(input),offer={proposal:{protocol_version:'7',coin_from:'3',coin_to:'9',swap_type:'5',amount_from:'100',amount_to:'200'}};
 check(policy,wallet,offer,context);input.relayUrls[0]='wss://changed.example/';input.maxWowFeeAtoms='100';check(policy,wallet,offer,context);
 for(const changes of [{coin_from:'9'},{coin_to:'3'},{amount_from:'101'},{amount_to:'201'}])assert.throws(()=>check(policy,wallet,{proposal:{...offer.proposal,...changes}},context));
 assert.throws(()=>check(policy,{},offer,context));assert.throws(()=>check(policy,wallet,offer,{...context,maxWowFeeAtoms:'11'}));
 assert.throws(()=>check(policy,wallet,offer,{...context,relayUrls:['wss://foreign.example/']}));
 selected={...policy};assert.throws(()=>check(policy,wallet,offer,context));selected=policy;url='https://other.example/';assert.throws(()=>check(policy,wallet,offer,context));
 let reads=0;const poison={...input,get maxWowFeeAtoms(){reads++;throw Error('getter executed');}};assert.throws(()=>copy(poison));assert.equal(reads,0);
});
test('expired campaign refuses new native stages while a retained historical stage remains available',async()=>{
 const {checkFollowerStage:check}=await sourceFunctions(['checkFollowerStage'],{fail:()=>{throw Error('refused');}});
 let campaignLive=true;const state:any={busy:true,campaign:{assertCurrent(){if(!campaignLive)throw Error('expired');}},session:{assertStage:()=>1,finishFollowerStage:()=>2}};
 const stage:any={owner:state,claimed:true,deadline:5,action:'prepare-msg3',binding:'x',foreground:{assertCurrent(){}}};state.active=stage;
 assert.equal(check(stage),2);campaignLive=false;assert.throws(()=>check(stage));stage.action='retain-msg4';assert.equal(check(stage),2);
});
test('native owner claim rechecks the campaign before and after copying its private root',async()=>{
 const owners=new WeakMap(),token={},root=new Uint8Array(32).fill(7);let checks=0;
 const state:any={claimed:false,initialActive:true,root,claim:'public',parent:{},factoryForeground:{assertCurrent(){}},session:{checkOwner(){}},
  campaign:{assertCurrent(){if(++checks===2)throw Error('expired');}}};owners.set(token,state);
 const {claimFollowerConstruction:claim}=await sourceFunctions(['claimFollowerConstruction'],{followerOwners:owners,fail:()=>{throw Error('refused');}});
 assert.throws(()=>claim(token,true));assert.equal(state.claimed,true);assert(root.every((value:number)=>value===0));assert.throws(()=>claim(token,true));
});

test('password gesture permits a clean retry and cancels and joins late enrollment on dismissal',async()=>{
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='enrollForwardCampaign');assert(node);
 const unit=ts.createSourceFile('gesture.ts',node.getText(tree),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const transformed=ts.transform(unit,[context=>{const visit=(item:ts.Node):ts.VisitResult<ts.Node>=>{
  if(ts.isCallExpression(item)&&item.expression.kind===ts.SyntaxKind.ImportKeyword)return context.factory.createCallExpression(context.factory.createPropertyAccessExpression(context.factory.createIdentifier('Promise'),'resolve'),undefined,[context.factory.createIdentifier('testDialog')]);
  return ts.visitEachChild(item,visit,context);};return item=>ts.visitNode(item,visit) as ts.SourceFile;}]);
 const code=ts.transpileModule(ts.createPrinter().printFile(transformed.transformed[0]!),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;transformed.dispose();
 const source=new AbortController(),scope={signal:source.signal,assertCurrent(){if(source.signal.aborted)throw Error('revoked');}},wallet={},tracked:Promise<unknown>[]=[];
 const session={wallet,foregroundEpoch:{capture:()=>scope},checkOwner(){},trackTerminal(task:Promise<unknown>){tracked.push(task);}};
 let calls=0,retired=false;const owner={async enrollForwardFollowerCampaign(_wallet:unknown,_password:string,signal:AbortSignal){calls++;if(calls===1)throw Error('bad password');
  if(calls===3){await new Promise<void>(yes=>signal.addEventListener('abort',()=>yes(),{once:true}));retired=true;throw Error('canceled');}}};
 let dismiss=false;const dialog={async promptOperationPassword(message:string,verify:(password:string)=>Promise<void>){
  assert.match(message,/Regular WOW payments are unavailable/);assert.match(message,/Native swap deposit and recovery/);
  if(dismiss){void verify('sample').catch(()=>{});await Promise.resolve();throw Error('dismissed');}
  await assert.rejects(verify('sample'));await verify('sample');}};
 const run=new Function('testDialog','walletKeystore','ProtocolOwnerRefusal','fail',code+';return enrollForwardCampaign;')
  (dialog,owner,class extends Error{},()=>{throw Error('refused');});
 await run(session,()=>{});assert.equal(calls,2);dismiss=true;await assert.rejects(run(session,()=>{}));assert.equal(retired,true);
 await Promise.allSettled(tracked);
});
