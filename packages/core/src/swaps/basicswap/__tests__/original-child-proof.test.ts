import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

test('historical child proof requires the exact live native actor and checkpoint',async()=>{
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
 const names=['nativeOriginalChildProofs','captureNativeOriginalChildProof','assertNativeOriginalChildProof','closeNativeOriginalChildProof'];
 const parts=tree.statements.filter(n=>ts.isFunctionDeclaration(n)?!!n.name&&names.includes(n.name.text):ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&names.includes(d.name.text))).map(n=>n.getText(tree).replace(/^export /,''));
 const code=ts.transpileModule(parts.join('\n').replace("await import('@smirk/internal/protocol-owner-wasm')",'await Promise.resolve(mockProduct)'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const h=(s:string)=>s.repeat(64),host={},wallet={},state:any={id:h('1'),wallet,wallet32:h('2'),descriptor:{session32:h('3'),recoveryDescriptorJson:'recovery'},
  readback:h('4'),committed:h('4'),revision:7,runtime:{assertCurrent(){if(!live)throw Error('revoked');}}};let live=true;
 class Actor{metadata(){return 'metadata';}originalChildIdentity(value:unknown){assert.equal(value,host);return JSON.stringify({schema:1,kind:'native-original-child',wallet32:state.wallet32,session32:state.descriptor.session32,protocolNamespace32:h('5'),capsuleDigest32:h('6'),checkpointDigest32:state.readback,checkpointRevision:'7',originalChildDigest32:h('7'),financialAuthority:false});}}
 Object.freeze(Actor.prototype);Object.freeze(Actor);const product={default:async()=>{},PlatformLeaderSettlement:Actor};
 const api=new Function('mockProduct','settlementOwner','settlementOwnerFromState','settlementObject','validateRecoveryDescriptor','refused',code+';return {captureNativeOriginalChildProof,assertNativeOriginalChildProof,closeNativeOriginalChildProof};')(
  product,(value:unknown)=>{if(value!==host||!live)throw Error('refused');return state;},()=>state.runtime.assertCurrent(),
  (value:any,fields:string[])=>{if(Object.keys(value).length!==fields.length||fields.some(field=>!Object.hasOwn(value,field)))throw Error('shape');return value;},()=>({protocolNamespace32:h('5')}),()=>Error('refused'));
 const expected={caseId:state.id,namespace32:h('5'),checkpointDigest32:state.readback,originalChildDigest32:h('7')};
 const proof=await api.captureNativeOriginalChildProof(host,new Actor());api.assertNativeOriginalChildProof(proof,wallet,expected);
 assert.throws(()=>api.assertNativeOriginalChildProof({...proof},wallet,expected));
 assert.throws(()=>api.assertNativeOriginalChildProof(proof,wallet,{...expected,originalChildDigest32:h('8')}));
 state.committed=h('9');assert.throws(()=>api.assertNativeOriginalChildProof(proof,wallet,expected));
 api.closeNativeOriginalChildProof(proof);assert.throws(()=>api.closeNativeOriginalChildProof(proof));
 await assert.rejects(api.captureNativeOriginalChildProof(host,{}));
});
