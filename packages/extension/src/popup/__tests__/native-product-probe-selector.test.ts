import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {FOLLOWER_PRODUCT_SELECTOR,FOLLOWER_RECOVERY_PRODUCT_SELECTOR,REVERSE_PRODUCT_SELECTOR} from '../native-swap-product-policy';

test('actual product probe selects recovery checks for both admitted recovery profiles',async()=>{
 const source=await readFile(new URL('../../../scripts/check-native-swap-product.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('probe.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const fn=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='recoveryProbeMode');assert(fn);
 const code=ts.transpileModule(fn.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const select=new Function('FOLLOWER_PRODUCT_SELECTOR','FOLLOWER_RECOVERY_PRODUCT_SELECTOR','REVERSE_PRODUCT_SELECTOR',code+';return recoveryProbeMode;')(FOLLOWER_PRODUCT_SELECTOR,FOLLOWER_RECOVERY_PRODUCT_SELECTOR,REVERSE_PRODUCT_SELECTOR) as (selector:string)=>string;
 assert.equal(select('browser-funded-leader'),'leader');assert.equal(select(FOLLOWER_PRODUCT_SELECTOR),'follower');
 assert.equal(select(FOLLOWER_RECOVERY_PRODUCT_SELECTOR),'recovery');assert.equal(select(REVERSE_PRODUCT_SELECTOR),'recovery');
 assert.throws(()=>select('unreviewed'));
});
