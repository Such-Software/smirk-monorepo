import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),ts=require('typescript');
test('the identity probe launches the exact executable whose bytes were hashed',async()=>{
 const source=await readFile(new URL('./basicswap-native-linux-identity.mjs',import.meta.url),'utf8'),tree=ts.createSourceFile('probe.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 let launch,hashed;const walk=node=>{if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.name.text==='launchPersistentContext')launch=node;
  if(ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='hash'&&node.arguments[0]&&ts.isAwaitExpression(node.arguments[0])){const call=node.arguments[0].expression;if(ts.isCallExpression(call)&&ts.isIdentifier(call.expression)&&call.expression.text==='readFile')hashed=call.arguments[0];}ts.forEachChild(node,walk);};walk(tree);
 assert(launch&&hashed&&ts.isIdentifier(hashed));const options=launch.arguments[1];assert(ts.isObjectLiteralExpression(options));
 const field=options.properties.find(node=>ts.isPropertyAssignment(node)&&node.name.getText(tree)==='executablePath');assert(field&&ts.isIdentifier(field.initializer));assert.equal(field.initializer.text,hashed.text);
 const sandbox=options.properties.find(node=>ts.isPropertyAssignment(node)&&node.name.getText(tree)==='chromiumSandbox');assert(sandbox&&sandbox.initializer.kind===ts.SyntaxKind.TrueKeyword);
});

test('proxy observations retain only fixed host classes without URL, query or payload data',async()=>{
 const source=await readFile(new URL('./basicswap-native-linux-identity.mjs',import.meta.url),'utf8'),tree=ts.createSourceFile('probe.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const node=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name.text==='destinationClass');assert(node);
 const classify=new Function(node.getText(tree)+';return destinationClass;')();
 for(const [method,target,wanted]of [['CONNECT','api.smirk.cash:443','smirk-api'],['GET','https://relay.smirk.cash/path?hidden=ignored','smirk-relay'],['CONNECT','clients2.google.com:443','google-services'],['GET','https://unrecognized.invalid/path?hidden=ignored','other'],['GET','https://user:ignored@api.smirk.cash/','invalid'],['GET','not a url','invalid']]){
  const result=classify(method,target);assert.equal(result,wanted);assert(!result.includes('ignored'));
 }
});
