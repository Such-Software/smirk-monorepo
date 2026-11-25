import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

test('standalone page performs one existing-wallet read and exposes only after relock',async()=>{
 const source=await readFile(new URL('../native-c8-ready-observation.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('entry.ts',source,ts.ScriptTarget.Latest,true);
 const text=tree.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(tree).replace(/^export /,'')).join('\n');
 const body=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const id='a'.repeat(32),backend='https://api.smirk.cash/api/v1';
 const result=Object.freeze({schema:1,kind:'private-c8-native-ready-unfunded',financialAuthority:false});
 for(const fault of ['none','closed','wrong-origin','empty-wallet','observation','relock']){
  const steps:string[]=[],window={};
  let unlocked=false,archive:Uint8Array|undefined;
  class Owner {
   constructor(){steps.push('owner');}
   async getState(){return {kind:fault==='empty-wallet'?'empty':unlocked?'unlocked':'locked'};}
   captureNativeUnlockAdmission(){return {};}
   async unlockForNative(password:string){assert.equal(password,'synthetic fixture');unlocked=true;steps.push('unlock');return {};}
   async lock(){steps.push('relock');if(fault==='relock')throw Error('test retirement');unlocked=false;}
  }
  const events={addEventListener(){},removeEventListener(){}};
  Object.assign(window,events);
  const inputs={
   c8ReadyObservationAvailable:()=>fault!=='closed',window,location:{href:(fault==='wrong-origin'?'https://public.invalid':'chrome-extension://'+id)+'/recovery.html'},
   chrome:{runtime:{id}},document:{...events,visibilityState:'visible',hasFocus:()=>true},configuration:{enabled:true},
   ChromeLocalStorage:class {},WalletKeystore:Owner,api:{setBaseUrl(url:string){assert.equal(url,backend);},setWalletApiStyle(){}},
   chainProviders:{setUtxo(){}},SmirkUtxoProvider:class {},readBackendConfig:async()=>({url:backend,apiStyle:'namespaced'}),
   ensureWasmInit:async()=>{},walletWasmArtifactDigest:()=>({state:'ready'}),initializeProduct:async()=>{},
   observeOriginalC8Ready:async(_:unknown,__:unknown,input:{archive:Uint8Array})=>{
    assert(unlocked);steps.push('read');archive=input.archive;
    if(fault==='observation')throw Error('fixture');
    assert.deepEqual(archive,Uint8Array.of(1,2,3));return result;
   },
  };
  const getEntry=new Function(...Object.keys(inputs),body+'\nreturn window.runC8ReadyObservation;');
  const run=getEntry(...Object.values(inputs));
  const publicInput={password:'synthetic fixture',archive:'AQID',requestIdentity:'AQID',ownedInput:'AQID'};
  const received=await run(publicInput);
  if(fault==='none'){
   assert.equal(received,result);assert.deepEqual(steps,['owner','unlock','read','relock']);assert(!unlocked);
   assert.deepEqual(archive,new Uint8Array(3));
  }else{
   assert.equal(received.financialAuthority,false);assert.equal(received.kind,'private-c8-ready-observation-refused');
   if(fault==='closed'||fault==='wrong-origin')assert.deepEqual(steps,[]);
   if(fault==='observation'||fault==='relock')assert(steps.includes('relock'));
  }
  assert.equal((await run(publicInput)).stage,'attempted');
 }
});
