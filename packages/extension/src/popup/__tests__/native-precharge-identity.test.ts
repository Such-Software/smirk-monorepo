import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds} from '@smirk/core';
const compileWithPair=(...args:string[])=>{const fn=new Function('LEGACY_NATIVE_CHAIN_PAIR','nativePairFromAssets','nativeChainPair','nativePairCompletionBudgetSeconds',...args);return (...values:unknown[])=>fn(LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds,...values);};
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {currentNativePrechargeIdentityAdmission,parseNativePrechargeIdentityAdmission,reviewedNativePrechargeIdentityAdmission} from '../native-precharge-identity';

const now=1_800_000_000_000;
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const row=()=>({schema:1,purpose:'native-precharge-identity',extensionId:'a'.repeat(32),reviewSha256:'b'.repeat(64),backendIdentity32:'d'.repeat(64),ltcAddressSha256:hash('fixture-ltc'),wowAddressSha256:hash('fixture-wow'),reviewedAtMs:now-1000,expiresAtMs:now+60000});
test('precharge metadata is closed by default and finite when explicitly selected',()=>{
 assert.deepEqual(parseNativePrechargeIdentityAdmission(row(),now),row());
 for(const changed of [{reviewedAtMs:now+1},{expiresAtMs:now},{expiresAtMs:now+86400001},{extensionId:'bad'},{reviewSha256:'0'.repeat(64)},{extra:true}])
  assert.throws(()=>parseNativePrechargeIdentityAdmission({...row(),...changed},now));
 let invoked=0;const value={...row(),get reviewSha256(){invoked++;return 'b'.repeat(64);}};assert.throws(()=>parseNativePrechargeIdentityAdmission(value,now));assert.equal(invoked,0);
 let coerced=0;assert.throws(()=>parseNativePrechargeIdentityAdmission({...row(),extensionId:{toString(){coerced++;return 'a'.repeat(32);}}},now));assert.equal(coerced,0);
});
test('actual selected reader binds top-level extension runtime and expiry',async()=>{
 const input=ts.createSourceFile('identity.ts',await readFile(new URL('../native-precharge-identity.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true);
 const transform=ts.transform(input,[context=>source=>{const visit=(node:ts.Node):ts.VisitResult<ts.Node>=>ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='reviewedNativePrechargeIdentityAdmission'?context.factory.updateVariableDeclaration(node,node.name,node.exclamationToken,node.type,context.factory.createIdentifier('selected')):ts.visitEachChild(node,visit,context);return ts.visitNode(source,visit) as ts.SourceFile;}]);
 const js=ts.transpileModule(ts.createPrinter().printFile(transform.transformed[0]!),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;transform.dispose();
 function make(runtimeId:string,hostname:string,top=true,selected:unknown=row()){const exports:any={},win:any={};win.top=top?win:{};compileWithPair('exports','selected','location','chrome','window','Date',js)(exports,selected,{protocol:'chrome-extension:',hostname},{runtime:{id:runtimeId}},win,{now:()=>now});return exports;}
 assert.equal(make('a'.repeat(32),'a'.repeat(32),true,null).currentNativePrechargeIdentityAdmission(),null);
 assert.deepEqual(make('a'.repeat(32),'a'.repeat(32)).currentNativePrechargeIdentityAdmission(),row());
 assert.throws(()=>make('b'.repeat(32),'a'.repeat(32)).currentNativePrechargeIdentityAdmission());assert.throws(()=>make('a'.repeat(32),'a'.repeat(32),false).currentNativePrechargeIdentityAdmission());
 if(reviewedNativePrechargeIdentityAdmission!==null){assert.ok(Object.isFrozen(reviewedNativePrechargeIdentityAdmission));assert.deepEqual(parseNativePrechargeIdentityAdmission(reviewedNativePrechargeIdentityAdmission,reviewedNativePrechargeIdentityAdmission.reviewedAtMs),reviewedNativePrechargeIdentityAdmission);assert.throws(()=>currentNativePrechargeIdentityAdmission());}
});
async function sessionModel(state:any){
 const source=ts.createSourceFile('session.ts',await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true);
 const cls=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='NativeSwapSession');assert(cls&&ts.isClassDeclaration(cls));
 const method=cls.members.find(n=>ts.isMethodDeclaration(n)&&n.name.getText(source)==='publicPrechargeIdentity');assert(method);
 const code=ts.transpileModule(`class Model{
 pair=LEGACY_NATIVE_CHAIN_PAIR;#busy;#foregroundJobs;#jobs;#maker;#taker;#followerRecovery;#firstCaseOwner;#wallet;#backend={url:'https://public.invalid/'};#style='flat';constructor(f){this.#busy=f.busy;this.#foregroundJobs=0;this.#jobs=new Set();this.#wallet=f.wallet;this.f=f;}#hasReverse(){return this.f.reverse;}#takerForeground(){this.f.checks++;if(this.f.failAt===this.f.checks)throw Error('focus');}${method.getText(source)}}`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const admission=()=>{state.admissionCalls++;return state.admissionCalls===2&&state.changed?{...state.admission,reviewSha256:'c'.repeat(64)}:state.admission;};
 const Model=compileWithPair('currentNativePrechargeIdentityAdmission','settlementBackendIdentity','refuse','sha256','bytesToHex','isActionPopup','nativeProductConfiguration',code+';return Model')(admission,()=> 'd'.repeat(64),(cause:string)=>{throw Error(cause);},sha256,bytesToHex,()=>Boolean(state.popup),state.configuration??{enabled:true,clientSourceCommit40:'a'.repeat(40)});return new Model(state);
}
test('actual Session metadata owner is no-argument, current and nonfinancial',async()=>{
 let reads=0;const state:any={checks:0,admissionCalls:0,admission:{...row(),reviewedAtMs:Date.now()-1000,expiresAtMs:Date.now()+60000},wallet:new Proxy({fingerprint:'e'.repeat(64),addresses:{ltc:'fixture-ltc',wow:'fixture-wow'}},{get(target,key){if(key!=='fingerprint'&&key!=='addresses')throw Error('unexpected wallet data');reads++;return target[key];}})};
 const model=await sessionModel(state),result=model.publicPrechargeIdentity();assert.equal(result.walletFingerprint,'e'.repeat(64));assert.equal(result.backendIdentity32,'d'.repeat(64));assert.equal(result.clientSourceCommit40,'a'.repeat(40));assert.equal(result.ltcAddressSha256,hash('fixture-ltc'));assert.equal(result.financialAuthority,false);assert.equal(result.sendPermission,false);assert.ok(Object.isFrozen(result));assert.equal(reads,4);assert.throws(()=>model.publicPrechargeIdentity('extra'));
});
test('actual Session refuses closed, busy, stale or changed admission before export',async()=>{
 for(const changes of [{admission:null},{busy:true},{reverse:true},{popup:true},{failAt:2},{changed:true},{configuration:{enabled:false}},{admission:{...row(),expiresAtMs:Date.now()+60000,backendIdentity32:'f'.repeat(64)}},{wallet:{fingerprint:'e'.repeat(64),addresses:{ltc:'other',wow:'fixture-wow'}}}]){
  const state:any={checks:0,admissionCalls:0,admission:{...row(),expiresAtMs:Date.now()+60000},wallet:{fingerprint:'e'.repeat(64),addresses:{ltc:'fixture-ltc',wow:'fixture-wow'}},...changes};const model=await sessionModel(state);assert.throws(()=>model.publicPrechargeIdentity());
 }
});
test('closed admission refuses before fingerprint or address access',async()=>{
 let reads=0;const state:any={checks:0,admissionCalls:0,admission:null,wallet:new Proxy({},{get(){reads++;throw Error('wallet should not be read');}})};
 const model=await sessionModel(state);assert.throws(()=>model.publicPrechargeIdentity());assert.equal(reads,0);
});
test('actual Session refuses wallet-address drift during the same export',async()=>{
 let addressReads=0;const wallet={fingerprint:'e'.repeat(64),get addresses(){addressReads++;return{ltc:addressReads===1?'fixture-ltc':'other',wow:'fixture-wow'};}};
 const state:any={checks:0,admissionCalls:0,admission:{...row(),reviewedAtMs:Date.now()-1000,expiresAtMs:Date.now()+60000},wallet};
 const model=await sessionModel(state);assert.throws(()=>model.publicPrechargeIdentity());assert.equal(addressReads,2);
});
test('actual Session refuses a changing native client source',async()=>{
 let reads=0;const configuration={enabled:true,get clientSourceCommit40(){return ++reads<=2?'a'.repeat(40):'c'.repeat(40);}};
 const state:any={checks:0,admissionCalls:0,admission:{...row(),reviewedAtMs:Date.now()-1000,expiresAtMs:Date.now()+60000},wallet:{fingerprint:'e'.repeat(64),addresses:{ltc:'fixture-ltc',wow:'fixture-wow'}},configuration};
 const model=await sessionModel(state);assert.throws(()=>model.publicPrechargeIdentity());
});
