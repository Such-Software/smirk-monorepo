import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

test('desktop startup initializes the existing native runtime for reverse-maker or reverse-requester admission',async()=>{
 const source=await readFile(new URL('../main.ts',import.meta.url),'utf8');const ast=ts.createSourceFile('main.ts',source,ts.ScriptTarget.Latest,true);
 let condition:ts.Expression|undefined;const visit=(node:ts.Node)=>{if(ts.isIfStatement(node)&&node.thenStatement.getText(ast).includes('initializeOrdinaryLeaderPlatform'))condition=node.expression;ts.forEachChild(node,visit);};visit(ast);assert.ok(condition);
 const names=['currentOrdinaryLeaderAdmission','currentHistoricalLeaderSupport','currentOrdinaryFollowerAdmission','currentHistoricalFollowerSupport','currentOrdinaryReverseMakerAdmission','currentHistoricalReverseMakerSupport','currentOrdinaryReverseRequesterAdmission','currentHistoricalReverseRequesterSupport'];
 const evaluate=new Function(...names,'return Boolean('+condition.getText(ast)+')') as (...inputs:Array<(surface:string)=>unknown>)=>boolean;
 const run=(index:number|null)=>evaluate(...names.map((_,i)=>(surface:string)=>{assert.equal(surface,'desktop');return i===index?{}:null;}));
 assert.equal(run(null),false);for(let i=0;i<names.length;i++)assert.equal(run(i),true);
});

test('a refused or unknown source check leaves the platform closed and does not abort startup',async()=>{
 const source=await readFile(new URL('../main.ts',import.meta.url),'utf8');const ast=ts.createSourceFile('main.ts',source,ts.ScriptTarget.Latest,true);
 let gate:ts.TryStatement|undefined;const visit=(node:ts.Node)=>{if(ts.isTryStatement(node)&&node.tryBlock.getText(ast).includes('initializeOrdinaryLeaderPlatform')&&node.catchClause)gate=node;ts.forEachChild(node,visit);};visit(ast);assert.ok(gate);
 const names=['currentOrdinaryLeaderAdmission','currentHistoricalLeaderSupport','currentOrdinaryFollowerAdmission','currentHistoricalFollowerSupport','currentOrdinaryReverseMakerAdmission','currentHistoricalReverseMakerSupport','currentOrdinaryReverseRequesterAdmission','currentHistoricalReverseRequesterSupport'];
 const execute=new Function(...names,'initializeOrdinaryLeaderPlatform','return (async()=>{'+gate.getText(ast)+';return true;})()') as (...args:any[])=>Promise<boolean>;
 for(const refused of [4,5,6,7]){let initialized=0;const checks=names.map((_,i)=>(_surface:string)=>{if(i===refused)throw Error('unavailable');return null;});assert.equal(await execute(...checks,async()=>{initialized++;}),true);assert.equal(initialized,0);}
});
