import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { SmirkApi } from '../../../api/index';
import { readSettlementWowEvidence, settlementWowEvidenceFailure } from '../settlement-transport';
function declarations(source:string,names:string[]):string {
  const file=ts.createSourceFile('subject.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  return file.statements.filter(node=>{
    if(ts.isFunctionDeclaration(node)||ts.isClassDeclaration(node))return !!node.name&&names.includes(node.name.text);
    return ts.isVariableStatement(node)&&node.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&names.includes(d.name.text));
  }).map(node=>node.getText(file).replace(/^export /,'')).join('\n');
}
test('actual WOW bridge retains only its caught transport diagnostic through native error flattening',async()=>{
  const bridge=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8');
  const owner=await readFile(new URL('../../../../../extension/src/popup/protocol-owner.tsx',import.meta.url),'utf8');
  const text=`function make(transportWow,settlementWowEvidenceFailure,scope){
    const host={},settlementHosts=new WeakMap([[host,{}]]);
    const refused=()=>new Error('native flattened storage refusal');
    const settlementHash=value=>{if(!/^[a-f0-9]{64}$/.test(value))throw refused();};
    const settlementTransport=value=>{if(!settlementHosts.has(value))throw refused();scope.assertCurrent();return scope;};
    const transportWowSweep=()=>{throw refused();};
    ${declarations(bridge,['settlementWowDiagnostics','clearSettlementWowDiagnostic','takeSettlementWowDiagnostic','readSettlementWowEvidence'])}
    const continuationFailures=new WeakMap();
    ${declarations(owner,['evidenceFailures','ProtocolOwnerRefusal'])}
    return {host,clear:clearSettlementWowDiagnostic,take:takeSettlementWowDiagnostic,read:readSettlementWowEvidence,
      normalized(cause){const value=new ProtocolOwnerRefusal('storage');evidenceFailures.set(value,cause);return value;},
      project:ProtocolOwnerRefusal.evidenceDiagnostic};
  }`;
  const js=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const make=new Function(js+';return make;')();
  const client=new SmirkApi('https://selected.invalid');client.setWalletApiStyle('namespaced');
  const terminals:Promise<void>[]=[],scope={client,signal:new AbortController().signal,assertCurrent(){},trackTerminal(t:Promise<void>){terminals.push(t);}};
  const f=make(readSettlementWowEvidence,settlementWowEvidenceFailure,scope);
  const old=globalThis.fetch;globalThis.fetch=async()=>new Response('untrusted-private-body',{status:503});
  try{
    assert.throws(()=>f.clear({...f.host}));f.clear(f.host);
    await assert.rejects(f.read(f.host,{},'ab'.repeat(32),null,null));
    const cause=f.take(f.host);assert.equal(cause,'wow-evidence-http-503');assert.equal(f.take(f.host),undefined);
    assert.equal(f.project(f.normalized(cause)),cause);assert.equal(f.project({cause}),undefined);
    assert.equal(f.project(Error('untrusted-private-body')),undefined);await Promise.all(terminals);
  }finally{globalThis.fetch=old;}
});
