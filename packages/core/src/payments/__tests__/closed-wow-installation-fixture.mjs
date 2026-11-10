/** Fixed test data only. The actual ledger and wallet modules keep their full implementation. */
import {registerHooks} from 'node:module';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const policy=new URL('../wow-spend-ledger-policy.ts',import.meta.url).href;
const ledger=new URL('../wow-spend-ledger.ts',import.meta.url).href;
let observed;
export const wowProducerProjection=()=>observed;
export function closeWowProducerData(source){
 const tree=ts.createSourceFile('wow-spend-ledger.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),matches=[];
 const visit=node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='WOW_ORDINARY_OPERATION_PRODUCER_ENABLED')matches.push(node);ts.forEachChild(node,visit);};visit(tree);
 assert.equal(matches.length,1,'The fixed ordinary producer declaration must be unique');
 const declaration=matches[0],list=declaration.parent,statement=list.parent,node=declaration.initializer;
 assert(ts.isVariableDeclarationList(list)&&(list.flags&ts.NodeFlags.Const)&&ts.isVariableStatement(statement)&&statement.parent===tree,'The producer must be a top-level constant');
 assert(node&&[ts.SyntaxKind.FalseKeyword,ts.SyntaxKind.TrueKeyword].includes(node.kind),'The producer state must be literal data');
 const start=node.getStart(tree),end=node.end,result=source.slice(0,start)+'false'+source.slice(end);
 assert.equal(result.slice(0,start)+source.slice(start,end)+result.slice(start+5),source);
 return {source:result,start,end,input:node.kind===ts.SyntaxKind.TrueKeyword,output:false,otherBytesPreserved:true};
}
const directory=mkdtempSync(join(tmpdir(),'smirk-closed-wow-policy-'));
const fixture=join(directory,'policy.mjs');
writeFileSync(fixture,'export const WOW_SPEND_LEDGER_INSTALLATION_ENABLED = false;\n',{flag:'wx',mode:0o600});
const hook=registerHooks({resolve(specifier,context,nextResolve){
 const resolved=nextResolve(specifier,context);
 return resolved.url===policy?{...resolved,url:pathToFileURL(fixture).href,format:'module'}:resolved;
},load(url,context,nextLoad){
 const result=nextLoad(url,context);if(url!==ledger)return result;
 assert.equal(result.format,'module');
 const source=typeof result.source==='string'?result.source:Buffer.from(result.source).toString('utf8');
 const projected=closeWowProducerData(source);
 observed=Object.freeze({input:projected.input,output:false,otherBytesPreserved:true,inputSha256:createHash('sha256').update(source).digest('hex'),outputSha256:createHash('sha256').update(projected.source).digest('hex')});
 return {...result,source:projected.source};
}});
process.once('exit',()=>{hook.deregister();rmSync(directory,{recursive:true,force:true});});
