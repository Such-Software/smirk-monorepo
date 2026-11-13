/** Render the actual component with a synthetic, explicitly selected public owner. */
import {beforeEach,afterEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {h,render} from 'preact';
import * as hooks from 'preact/hooks';
import * as jsx from 'preact/jsx-runtime';
import {act} from 'preact/test-utils';
import ts from 'typescript';
import {installMiniDom,miniDocument,byTestId,click,type MiniElement} from '../../../../ui/src/components/__tests__/mini-dom';

let root:MiniElement,restore:()=>void,selected=false,copies:string[]=[],copyGate:Promise<void>|null=null,admission:any;
const flush=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
let Component:any;
beforeEach(async()=>{
 restore=installMiniDom();root=miniDocument.createElement('div');selected=false;copies=[];copyGate=null;
 admission={schema:1,purpose:'native-precharge-identity',extensionId:'a'.repeat(32),reviewSha256:'a'.repeat(64),backendIdentity32:'c'.repeat(64),ltcAddressSha256:'d'.repeat(64),wowAddressSha256:'e'.repeat(64),reviewedAtMs:Date.now()-1000,expiresAtMs:Date.now()+60000};
 const source=await readFile(new URL('../native-precharge-identity-panel.tsx',import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,jsxImportSource:'preact'}}).outputText;
 const out:any={};const ui={Button:(props:any)=>h('button',{'data-testid':props.testid,onClick:props.onClick},props.children),copyText:async(value:string)=>{copies.push(value);if(copyGate)await copyGate;}};
 const mockRequire=(id:string)=>{if(id==='preact/hooks')return hooks;if(id==='preact/jsx-runtime')return jsx;if(id==='@smirk/ui')return ui;if(id==='./native-precharge-identity')return{currentNativePrechargeIdentityAdmission:()=>selected?admission:null};throw Error('unexpected module '+id);};
 new Function('require','exports',js)(mockRequire,out);Component=out.NativePrechargeIdentityPanel;
});
afterEach(()=>{render(null,root as unknown as Element);restore();});
function fixture(){
 const view:any={scopeKey:'synthetic-scope',revision:1,closed:false,busy:false,maker:null,taker:null,reverseMaker:null,reverseRequester:null,reverseLeader:null};let reads=0;
 const manager:any={view:()=>({...view}),publicPrechargeIdentity(){assert.equal(arguments.length,0);reads++;return{schema:1,kind:'native-precharge-identity',reviewSha256:'a'.repeat(64),extensionId:'a'.repeat(32),clientSourceCommit40:'f'.repeat(40),walletFingerprint:'b'.repeat(64),backendIdentity32:'c'.repeat(64),ltcAddressSha256:'d'.repeat(64),wowAddressSha256:'e'.repeat(64),observedAtMs:Date.now(),expiresAtMs:admission.expiresAtMs,profileCustodyVerified:false,financialAuthority:false,sendPermission:false};}};
 const props={manager,view,route:'swap/native/my-offers',unlocking:false,walletExpiryMs:Date.now()+60000};return{view,manager,props,get reads(){return reads;}};
}
function show(props:any){act(()=>render(h(Component,props),root as unknown as Element));}
test('closed source never displays or reads a wallet association',async()=>{const f=fixture();show(f.props);await flush();assert.equal(byTestId(root,'native-precharge-identity'),null);assert.equal(f.reads,0);});
test('user gesture reads and separately copies only a current nonfinancial association',async()=>{
 selected=true;const f=fixture();show(f.props);await flush();assert.equal(f.reads,0);assert.equal(copies.length,0);
 click(byTestId(root,'native-precharge-identity-show')!);await flush();assert.equal(f.reads,1);const area:any=byTestId(root,'native-precharge-identity-value');const value=JSON.parse(area.value??area.getAttribute('value'));assert.equal(value.financialAuthority,false);assert.equal(value.profileCustodyVerified,false);assert.equal(value.sendPermission,false);
 click(byTestId(root,'native-precharge-identity-copy')!);await flush();assert.equal(copies.length,1);assert.equal(JSON.parse(copies[0]!).walletFingerprint,'b'.repeat(64));
 f.view.revision++;show({...f.props,view:{...f.view}});await flush();assert.equal(byTestId(root,'native-precharge-identity-value'),null);
});
test('route, lock, busy and changed owner hide stale data without another read',async()=>{
 for(const change of [{route:'swap/native/saved'},{unlocking:true},{walletExpiryMs:Date.now()-1},{walletExpiryMs:NaN},{walletExpiryMs:Infinity},{view:{busy:true}},{view:{firstMaker:{active:true}}},{view:{followerRecovery:{}}}]){
  selected=true;const f=fixture();show({...f.props,...change,view:{...f.view,...(change.view??{})}});await flush();assert.equal(byTestId(root,'native-precharge-identity'),null);assert.equal(f.reads,0);
 }
});
test('ordinary full unlock without a wallet deadline remains bounded by admission',async()=>{
 selected=true;const f=fixture();show({...f.props,walletExpiryMs:undefined});await flush();click(byTestId(root,'native-precharge-identity-show')!);await flush();assert.equal(f.reads,1);assert.ok(byTestId(root,'native-precharge-identity-value'));
});
test('expired disclosure is not copied and failure details never echo arbitrary text',async()=>{
 selected=true;const f=fixture();show(f.props);await flush();click(byTestId(root,'native-precharge-identity-show')!);await flush();
 const original=Date.now;try{Date.now=()=>original()+31000;click(byTestId(root,'native-precharge-identity-copy')!);await flush();assert.equal(copies.length,0);}finally{Date.now=original;}
 f.manager.publicPrechargeIdentity=()=>{throw Error('synthetic private canary');};click(byTestId(root,'native-precharge-identity-show')!);await flush();
 assert.match(root.textContent,/unknown reason/);assert.doesNotMatch(root.textContent,/synthetic private canary/);
});
test('an asynchronous copy completion cannot update a changed route',async()=>{
 selected=true;const f=fixture();let finish!:()=>void;copyGate=new Promise(resolve=>{finish=resolve;});show(f.props);await flush();click(byTestId(root,'native-precharge-identity-show')!);await flush();
 click(byTestId(root,'native-precharge-identity-copy')!);show({...f.props,route:'swap/native/saved'});finish();await flush();assert.equal(byTestId(root,'native-precharge-identity'),null);
 show(f.props);await flush();assert.equal(byTestId(root,'native-precharge-identity-value'),null);assert.doesNotMatch(root.textContent,/Copied\./);
});
test('unexpected output fields and accessors are refused before rendering',async()=>{
 selected=true;const f=fixture(),original=f.manager.publicPrechargeIdentity;
 f.manager.publicPrechargeIdentity=()=>({...original(),extra:'synthetic canary'});show(f.props);await flush();click(byTestId(root,'native-precharge-identity-show')!);await flush();assert.equal(byTestId(root,'native-precharge-identity-value'),null);assert.doesNotMatch(root.textContent,/synthetic canary/);
 let invoked=0;f.manager.publicPrechargeIdentity=()=>{const row=original();Object.defineProperty(row,'walletFingerprint',{get(){invoked++;return 'b'.repeat(64);}});return row;};click(byTestId(root,'native-precharge-identity-show')!);await flush();assert.equal(invoked,0);assert.equal(byTestId(root,'native-precharge-identity-value'),null);
});
test('changed source selection revokes an already displayed copy action',async()=>{
 selected=true;const f=fixture();show(f.props);await flush();click(byTestId(root,'native-precharge-identity-show')!);await flush();
 admission={...admission,reviewSha256:'f'.repeat(64)};click(byTestId(root,'native-precharge-identity-copy')!);await flush();assert.equal(copies.length,0);
});
