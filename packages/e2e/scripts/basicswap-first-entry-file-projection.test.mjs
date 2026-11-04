import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {FIRST_ENTRY_FILE_SOURCE,projectFirstEntryFileFlow} from './basicswap-first-entry-file-projection.mjs';

// Unit coverage uses current checked-in declarations, so shallow CI needs no lab commit.
// The optional full qualifier separately loads the exact retained commit through Git.
const retained=name=>readFileSync(new URL('../fixtures/'+name,import.meta.url),'utf8');
const fixture=readFileSync(new URL('../fixtures/native-ready-backup.ts',import.meta.url),'utf8');
const entry=retained('native-first-leader.ts');
const waiting='function firstNativeLeaderWaitingAction(){return undefined;}';
const tokens=source=>{const scanner=ts.createScanner(ts.ScriptTarget.Latest,true,ts.LanguageVariant.Standard,source),out=[];while(scanner.scan()!==ts.SyntaxKind.EndOfFileToken)out.push(scanner.getTokenText());return out;};
test('retained entry projection preserves actual file-control declarations and surrounding synthetic owner',()=>{
 const projected=projectFirstEntryFileFlow(fixture,entry,waiting);
 const tree=ts.createSourceFile('projected.ts',projected.source,ts.ScriptTarget.Latest,true);
 assert.deepEqual(tree.parseDiagnostics,[]);
 const functions=new Map();const visit=node=>{if(ts.isFunctionDeclaration(node)&&node.name)functions.set(node.name.text,node.getText(tree));ts.forEachChild(node,visit);};visit(tree);
 const original=ts.createSourceFile('entry.ts',entry,ts.ScriptTarget.Latest,true);
 for(const name of ['performReady','renderControls','perform','publishFileStatus','owned','readyCurrent']){
  const node=original.statements.find(item=>ts.isFunctionDeclaration(item)&&item.name?.text===name);
  const expected=ts.transpileModule(node.getText(original),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.trim();
  const actual=ts.transpileModule(functions.get(name),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.trim();
  assert.deepEqual(tokens(actual),tokens(expected));
 }
 for(const name of ['approveSavedFileVerification','runReadyBackup']){
  const before=ts.createSourceFile('before.ts',fixture,ts.ScriptTarget.Latest,true).statements.find(item=>ts.isFunctionDeclaration(item)&&item.name?.text===name);
  if(before)assert.equal(functions.get(name),before.getText());
 }
 assert.equal(projected.metadata.sourceCommit40,FIRST_ENTRY_FILE_SOURCE);
 assert.match(projected.metadata.entrySha256,/^[0-9a-f]{64}$/);
});
test('missing or ambiguous retained controls refuse before preparing a browser fixture',()=>{
 assert.throws(()=>projectFirstEntryFileFlow(fixture,entry+'\nfunction performReady(){}',waiting));
 assert.throws(()=>projectFirstEntryFileFlow(fixture,entry,''));
 assert.throws(()=>projectFirstEntryFileFlow('',entry,waiting));
});
