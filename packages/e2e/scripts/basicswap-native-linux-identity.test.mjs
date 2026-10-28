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
