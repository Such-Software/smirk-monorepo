import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {admitAfterPrivateDepositSourceHint,isPrivateDepositSourceHintWaiting} from '../native-deposit-source-hint';
const tx='12'.repeat(32);
function fixture(privacy:'wow'|'xmr'='wow'){
 let current=true,reads=0,nativeCalls=0,tracked=0;const abort=new AbortController();
 const f={data:{schema_version:1,transaction:tx,inclusion_height:100,tip_height:109,...(privacy==='xmr'?{asset:'xmr'}:{})} as any,
  error:undefined as string|undefined,afterRead:()=>{},track:true,
  scope:{privacy,transaction:tx,signal:abort.signal,assertCurrent(){if(!current)throw Error('scope changed');},trackTerminal(){tracked++;},
   async read(asset:unknown,request:any,options:any){reads++;assert.equal(asset,privacy);assert.equal(request.transaction,tx);assert.equal(options.timeoutMs,10000);assert.equal(options.maxResponseBytes,8*1024*1024);options.assertCurrent();if(f.track)options.trackTerminal(Promise.resolve());f.afterRead();return f.error?{error:f.error}:{data:f.data};}},
  async native(){nativeCalls++;return 'native admitted';},abort,revoke(){current=false;},reads:()=>reads,nativeCalls:()=>nativeCalls,tracked:()=>tracked};return f;
}
test('below-floor source hint never calls native and can be read again without a stopped actor',async()=>{
 const f=fixture();f.data.tip_height=108;
 await assert.rejects(admitAfterPrivateDepositSourceHint(f.scope,f.native),error=>isPrivateDepositSourceHintWaiting(error));
 assert.equal(f.nativeCalls(),0);assert.equal(f.tracked(),1);f.data.tip_height=109;
 assert.equal(await admitAfterPrivateDepositSourceHint(f.scope,f.native),'native admitted');assert.equal(f.nativeCalls(),1);assert.equal(f.reads(),2);
});
test('mature WOW and XMR hints still call the unchanged native admission exactly once',async()=>{
 for(const asset of ['wow','xmr'] as const){const f=fixture(asset);assert.equal(await admitAfterPrivateDepositSourceHint(f.scope,f.native),'native admitted');assert.equal(f.nativeCalls(),1);assert.equal(f.reads(),1);}
});
test('malformed, mismatched, untracked and unavailable hints remain unknown and never call native',async()=>{
 for(const mutate of [(f:any)=>f.data=null,(f:any)=>f.data.transaction='34'.repeat(32),(f:any)=>f.data.asset='xmr',
  (f:any)=>f.data.schema_version=2,(f:any)=>f.data.inclusion_height=0,(f:any)=>f.data.tip_height=99,
  (f:any)=>f.data.tip_height=Number.MAX_SAFE_INTEGER+1,(f:any)=>f.track=false,(f:any)=>f.error='unavailable']){
  const f=fixture();mutate(f);await assert.rejects(admitAfterPrivateDepositSourceHint(f.scope,f.native),error=>!isPrivateDepositSourceHintWaiting(error));assert.equal(f.nativeCalls(),0);
 }
 const xmr=fixture('xmr');delete xmr.data.asset;await assert.rejects(admitAfterPrivateDepositSourceHint(xmr.scope,xmr.native));assert.equal(xmr.nativeCalls(),0);
});
test('abort, checkpoint or backend-generation drift prevents native even after an affirmative response',async()=>{
 for(const mode of ['before','after','abort-before','abort-after']){const f=fixture();
  if(mode==='before')f.revoke();if(mode==='abort-before')f.abort.abort();if(mode==='after')f.afterRead=f.revoke;if(mode==='abort-after')f.afterRead=()=>f.abort.abort();
  await assert.rejects(admitAfterPrivateDepositSourceHint(f.scope,f.native),error=>!isPrivateDepositSourceHintWaiting(error));assert.equal(f.nativeCalls(),0);
 }
});
test('native proof failure is never relabeled waiting or retried after the native actor stops',async()=>{
 const f=fixture(),nativeError=Object.assign(new Error('native proof confirmations'),{code:'wow-evidence-source-confirmations'});
 const native=async()=>{await f.native();f.revoke();throw nativeError;};
 await assert.rejects(admitAfterPrivateDepositSourceHint(f.scope,native),error=>error===nativeError&&!isPrivateDepositSourceHintWaiting(error));
 await assert.rejects(admitAfterPrivateDepositSourceHint(f.scope,native));assert.equal(f.nativeCalls(),1);assert.equal(f.reads(),1);
 assert.equal(isPrivateDepositSourceHintWaiting({code:'wow-evidence-source-confirmations'}),false);
});
test('actual owner observe callback keeps the same native capability and uses preflight only in its private cohort',async()=>{
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let expression:ts.Expression|undefined;
 const visit=(node:ts.Node)=>{if(ts.isPropertyAssignment(node)&&node.name.getText(tree)==='observeWowDeposit')expression=node.initializer;ts.forEachChild(node,visit);};visit(tree);assert(expression);
 const js=ts.transpileModule('const action='+expression.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 for(const mode of ['below','mature','ordinary']){
  const f=fixture(),cap={},native={metadata:()=> 'same checkpoint',admitObservedWowDeposit:async(actual:unknown,id:string)=>{assert.equal(actual,cap);assert.equal(id,tx);return f.native();}};
  if(mode==='below')f.data.tip_height=108;
  const action=new Function('h32','own','run','handle','native','original','api','admitAfterPrivateDepositSourceHint','fail',js+';return action')(
   ()=>{},(work:any)=>work(),(_action:unknown,execute:any)=>execute(cap,f.scope),{canDiscoverWowDeposits:()=>mode!=='ordinary'},native,{pair:{privacy:'wow'}},{getPrivacyEvidence:f.scope.read},admitAfterPrivateDepositSourceHint,()=>{throw Error('changed');});
  if(mode==='below'){await assert.rejects(action(tx),error=>isPrivateDepositSourceHintWaiting(error));assert.equal(f.nativeCalls(),0);}
  else{assert.equal(await action(tx),'native admitted');assert.equal(f.nativeCalls(),1);assert.equal(f.reads(),mode==='ordinary'?0:1);}
 }
});
