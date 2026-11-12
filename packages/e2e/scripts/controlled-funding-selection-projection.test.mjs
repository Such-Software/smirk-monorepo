import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {projectControlledFundingSelections} from './controlled-funding-selection-projection.mjs';
const file=new URL('../../../scripts/lib/controlled-browser-funding-selection.ts',import.meta.url);
const names=['controlledBrowserFundingSelection','controlledBrowserFundingSelectionSet','controlledBrowserFundingWowLedgerSelection'];
const selection={policySha256:'a'.repeat(64),inputAssessmentSha256:'b'.repeat(64),backendReceiptSha256:'b'.repeat(64),receiveTargetsReceiptSha256:'b'.repeat(64),retainedProfileIdentitySha256:'b'.repeat(64),originalExtensionDirectorySha256:'b'.repeat(64),extensionId:'b'.repeat(32),walletWasmSha256:'b'.repeat(64)};
const ledger={policySha256:selection.policySha256,activationEvidenceSha256:'c'.repeat(64)};
function withData(source,values){const tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true),found=new Map();for(const stmt of tree.statements)if(ts.isVariableStatement(stmt))for(const row of stmt.declarationList.declarations)if(ts.isIdentifier(row.name)&&Object.hasOwn(values,row.name.text))found.set(row.name.text,row.initializer);for(const[name,node]of [...found].sort((a,b)=>b[1].getStart(tree)-a[1].getStart(tree)))source=source.slice(0,node.getStart(tree))+values[name]+source.slice(node.end);return source;}
test('closed and independently finite selector data project to the same isolated synthetic policy',async()=>{
 const original=await readFile(file,'utf8'),baseline=projectControlledFundingSelections(original,'fixture.ts',selection,ledger);
 const active=withData(original,{[names[0]]:'Object.freeze({policySha256:"foreign"})',[names[1]]:'Object.freeze([Object.freeze({policySha256:"foreign"})])',[names[2]]:'Object.freeze({policySha256:"foreign",activationEvidenceSha256:"other"})'});
 const projected=projectControlledFundingSelections(active,'fixture.ts',selection,ledger);assert.equal(projected.source,baseline.source);assert.notEqual(projected.originalSha256,baseline.originalSha256);
 assert.equal(withData(projected.source,Object.fromEntries(names.map(name=>[name,'null']))),withData(original,Object.fromEntries(names.map(name=>[name,'null']))));
 assert.equal(await readFile(file,'utf8'),original);assert.equal(projected.recipe,'fictional-controlled-funding-three-data-initializers-v1');
});
test('missing, duplicate and executable selector initializers are refused',async()=>{
 const original=await readFile(file,'utf8');
 for(const expression of ['Boolean(true)','Object.freeze({get value(){return 1}})','Object.freeze({...other})','Object.freeze([{[key]:1}])','Object.freeze({__proto__:null})'])
  assert.throws(()=>projectControlledFundingSelections(withData(original,{[names[0]]:expression}),'fixture.ts',selection,ledger));
 assert.throws(()=>projectControlledFundingSelections(original+'\nexport const '+names[0]+'=null;','fixture.ts',selection,ledger));
 assert.throws(()=>projectControlledFundingSelections(original.replace(names[0],'differentName'),'fixture.ts',selection,ledger));
});
