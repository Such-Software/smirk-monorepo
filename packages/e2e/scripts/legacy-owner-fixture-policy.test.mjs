import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {projectLegacyOwnerPolicy} from './legacy-owner-fixture-policy.mjs';
const fixtures=[
 'internal/native-ordinary-leader-admission.ts','internal/native-ordinary-follower-admission.ts','internal/native-ordinary-reverse-admission.ts',
 'payments/wow-spend-ledger-policy.ts','payments/wow-spend-ledger.ts',
];
test('legacy owner policy projects actual activated records and flags without changing disk or other bytes',async()=>{
 for(const path of fixtures){
  const url=new URL('../../core/src/'+path,import.meta.url),source=await readFile(url,'utf8'),result=projectLegacyOwnerPolicy(source,'packages/core/src/'+path);
  const tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true),bindings=new Set(result.provenance.names),changes=[];
  for(const statement of tree.statements)if(ts.isVariableStatement(statement))for(const row of statement.declarationList.declarations)
   if(ts.isIdentifier(row.name)&&bindings.has(row.name.text))changes.push({start:row.initializer.getStart(tree),end:row.initializer.end,value:path.startsWith('internal/')?'null':'false'});
  let expected=source;for(const row of changes.sort((a,b)=>b.start-a.start))expected=expected.slice(0,row.start)+row.value+expected.slice(row.end);
  assert.equal(result.source,expected);assert.equal(projectLegacyOwnerPolicy(expected,'packages/core/src/'+path).source,expected);
  assert.equal(await readFile(url,'utf8'),source);assert.equal(result.provenance.syntheticOnly,true);assert.equal(result.provenance.financialAuthority,false);
 }
});
test('legacy owner policy refuses executable, ambiguous and relocated initializers',()=>{
 const path='packages/core/src/payments/wow-spend-ledger-policy.ts',name='WOW_SPEND_LEDGER_INSTALLATION_ENABLED';
 for(const literal of ['false','true'])assert.equal(projectLegacyOwnerPolicy(`export const ${name} = ${literal};\nconst retained=true;`,path).source,`export const ${name} = false;\nconst retained=true;`);
 for(const source of [`export const ${name}=Boolean(true);`,`export let ${name}=true;`,`function hidden(){const ${name}=false;}`,`export const ${name}=true;export const ${name}=false;`])assert.throws(()=>projectLegacyOwnerPolicy(source,path));
 assert.throws(()=>projectLegacyOwnerPolicy('export const other=false;',path));assert.throws(()=>projectLegacyOwnerPolicy('','caller.ts'));
});
test('legacy projection closes the actual inherited C3 enrollment predicate while shipping activation remains enabled',async()=>{
 const owner=await readFile(new URL('../../extension/src/popup/protocol-owner.tsx',import.meta.url),'utf8');
 const tree=ts.createSourceFile('owner.tsx',owner,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let predicate;
 const visit=node=>{if(ts.isFunctionDeclaration(node)&&node.name?.text==='createJournal'){
  const walk=value=>{if(ts.isVariableDeclaration(value)&&ts.isIdentifier(value.name)&&value.name.text==='ordinaryEnrollment')predicate=value.initializer;ts.forEachChild(value,walk);};walk(node);
 }};tree.statements.forEach(visit);assert(predicate);
 const enroll=new Function('trade','firstCase','LTC_SPEND_LEDGER_INSTALLATION_ENABLED','WOW_SPEND_LEDGER_INSTALLATION_ENABLED','return '+predicate.getText(tree));
 const path='packages/core/src/payments/wow-spend-ledger-policy.ts',source=await readFile(new URL('../../core/src/payments/wow-spend-ledger-policy.ts',import.meta.url),'utf8');
 const flag=text=>{const parsed=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true);for(const statement of parsed.statements)if(ts.isVariableStatement(statement))for(const row of statement.declarationList.declarations)if(row.name.getText(parsed)==='WOW_SPEND_LEDGER_INSTALLATION_ENABLED')return row.initializer.kind===ts.SyntaxKind.TrueKeyword;throw Error('Missing fixture policy');};
 assert.equal(enroll(true,undefined,true,flag(source)),true);
 assert.equal(enroll(true,undefined,true,flag(projectLegacyOwnerPolicy(source,path).source)),false);
 assert.equal(await readFile(new URL('../../core/src/payments/wow-spend-ledger-policy.ts',import.meta.url),'utf8'),source);
});
