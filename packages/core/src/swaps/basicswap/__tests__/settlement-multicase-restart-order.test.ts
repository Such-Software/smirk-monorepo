import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

test('multicase restart requires every fixed-order live owner proof before final row verification',async()=>{
 const text=await readFile(new URL('../settlement-restore.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('restore.ts',text,ts.ScriptTarget.Latest,true);
 const names=['consumeNativeSettlementMultiRestartProbe','confirmNativeSettlementMultiRestartCase','verifyNativeSettlementRestartRows'];
 const code=ts.transpileModule(tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&!!n.name&&names.includes(n.name.text))
  .map(n=>n.getText(tree).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const history={caseId:'two',disposition:'confirmed-refund',refundSpendTxid32:'exact_exit'};
 const wallet={},owner={},ref={},cases=[{caseId:'one',namespace32:'a',checkpointDigest32:'b',originalChildDigest32:'c'},
  {caseId:'two',namespace32:'d',checkpointDigest32:'e',originalChildDigest32:'f',history}];
 const state:any={owner,wallet,phase:'ready',multiCases:cases,verifiedCases:new Set(),archiveDigest:'archive',
  bundle:{source:{},selected:{caseId:'one'},nativeMetadata:{}},current(){if(!live)throw Error('revoked');}};
 let live=true,reads=0;
 const api=new Function('restart','backupFail','jsonHash','assertNativeOriginalChildProof','assertNativeRestartHistory','compareNativeRestartRows',code+';return {consumeNativeSettlementMultiRestartProbe,confirmNativeSettlementMultiRestartCase,verifyNativeSettlementRestartRows};')(
  (value:unknown,phases:string[])=>{if(value!==ref||!phases.includes(state.phase))throw Error('reference');state.current();return state;},
  ()=>{throw Error('refused');},()=> 'digest',
  (proof:any,w:unknown,expected:any)=>{if(!live||w!==wallet||proof?.type!=='native-original-child-proof'||proof?.owner!==owner||proof?.caseId!==expected.caseId)throw Error('proof');},
  (proof:any,w:unknown,expected:any)=>{if(!live||w!==wallet||proof?.type!=='native-retained-history-proof'||proof?.owner!==owner||proof?.history!==expected.history)throw Error('history');},
  async()=>{reads++;});
 const first=api.consumeNativeSettlementMultiRestartProbe(ref,owner,wallet);assert.equal(first.caseId,'one');
 assert.throws(()=>api.consumeNativeSettlementMultiRestartProbe(ref,owner,wallet));
 assert.throws(()=>api.confirmNativeSettlementMultiRestartCase(ref,owner,wallet,{type:'native-original-child-proof',owner,caseId:'two'}));
 await assert.rejects(api.verifyNativeSettlementRestartRows(ref));assert.equal(reads,0);
 api.confirmNativeSettlementMultiRestartCase(ref,owner,wallet,{type:'native-original-child-proof',owner,caseId:'one'});
 assert.equal(api.consumeNativeSettlementMultiRestartProbe(ref,owner,wallet).caseId,'two');
 assert.throws(()=>api.confirmNativeSettlementMultiRestartCase(ref,owner,wallet,{type:'native-original-child-proof',owner,caseId:'two'}));
 assert.throws(()=>api.confirmNativeSettlementMultiRestartCase(ref,owner,wallet,{type:'native-retained-history-proof',owner,history:{...history}}));
 const retained={type:'native-retained-history-proof',owner,history};
 live=false;assert.throws(()=>api.confirmNativeSettlementMultiRestartCase(ref,owner,wallet,retained));live=true;
 api.confirmNativeSettlementMultiRestartCase(ref,owner,wallet,retained);
 assert.equal(api.consumeNativeSettlementMultiRestartProbe(ref,owner,wallet),null);
 await api.verifyNativeSettlementRestartRows(ref);assert.equal(reads,1);assert.equal(state.phase,'verified');
 await assert.rejects(api.verifyNativeSettlementRestartRows(ref));
});
