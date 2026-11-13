import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

test('desktop startup initializes the existing native runtime for reverse-requester-only admission',async()=>{
 const source=await readFile(new URL('../main.ts',import.meta.url),'utf8');const ast=ts.createSourceFile('main.ts',source,ts.ScriptTarget.Latest,true);
 let condition:ts.Expression|undefined;const visit=(node:ts.Node)=>{if(ts.isIfStatement(node)&&node.thenStatement.getText(ast).includes('initializeOrdinaryLeaderPlatform'))condition=node.expression;ts.forEachChild(node,visit);};visit(ast);assert.ok(condition);
 const names=['currentOrdinaryLeaderAdmission','currentHistoricalLeaderSupport','currentOrdinaryFollowerAdmission','currentHistoricalFollowerSupport','currentOrdinaryReverseRequesterAdmission','currentHistoricalReverseRequesterSupport'];
 const evaluate=new Function(...names,'return Boolean('+condition.getText(ast)+')') as (...inputs:Array<(surface:string)=>unknown>)=>boolean;
 const run=(index:number|null)=>evaluate(...names.map((_,i)=>(surface:string)=>{assert.equal(surface,'desktop');return i===index?{}:null;}));
 assert.equal(run(null),false);for(let i=0;i<names.length;i++)assert.equal(run(i),true);
});
