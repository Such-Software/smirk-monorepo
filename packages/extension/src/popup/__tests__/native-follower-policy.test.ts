/** Actual presentation policy body with modeled compile-time inputs, never runtime activation. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
test('taker presentation requires the exact recovery product and every actual source gate',async()=>{
 const text=await readFile(new URL('../native-swap-policy.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('policy.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='readNativeSwapSourcePolicy');assert(node);
 const code=ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const selector='browser-funded-leader,browser-owned-follower-recovery';
 const read=(configuration:any,ltc:boolean,wow:boolean,follower:boolean)=>new Function('configuration','LTC_SPEND_LEDGER_INSTALLATION_ENABLED','WOW_SPEND_LEDGER_INSTALLATION_ENABLED','INITIAL_ACTIVE_FOLLOWER_ENABLED','FOLLOWER_RECOVERY_PRODUCT_SELECTOR',code+';return readNativeSwapSourcePolicy;')(configuration,ltc,wow,follower,selector);
 assert.equal(read({enabled:true,metadata:{selector}},true,true,true)().takerAuthoring,'available');
 assert.equal(read({enabled:true,metadata:{selector}},true,true,false)().makerAuthoring,'available');
 assert.equal(read({enabled:true,metadata:{selector}},true,false,false)().makerAuthoring,'unavailable');
 for(const [config,ltc,wow,follower]of [[{enabled:false},true,true,true],[{enabled:true,metadata:{selector:'browser-funded-leader'}},true,true,true],[{enabled:true,metadata:{selector}},false,true,true],[{enabled:true,metadata:{selector}},true,false,true],[{enabled:true,metadata:{selector}},true,true,false]] as const){const actual=read(config,ltc,wow,follower);assert.equal(actual().takerAuthoring,'unavailable');assert.equal(actual({enabled:true,approved:true}).takerAuthoring,'unavailable');}
});

test('existing follower recovery requires the fixed recovery product but cannot be disabled by new-funding gates',async()=>{
 const text=await readFile(new URL('../native-swap-policy.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('policy.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='readNativeSwapSourcePolicy');assert(node);
 const code=ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const selector='browser-funded-leader,browser-owned-follower-recovery';
 const read=(configuration:any)=>new Function('configuration','LTC_SPEND_LEDGER_INSTALLATION_ENABLED','WOW_SPEND_LEDGER_INSTALLATION_ENABLED','INITIAL_ACTIVE_FOLLOWER_ENABLED','FOLLOWER_RECOVERY_PRODUCT_SELECTOR',code+';return readNativeSwapSourcePolicy();')(configuration,false,false,false,selector);
 assert.equal(read({enabled:true,metadata:{selector}}).followerRecovery,'available');
 assert.equal(read({enabled:true,metadata:{selector}}).takerAuthoring,'unavailable');
 assert.equal(read({enabled:false}).followerRecovery,'unavailable');
 assert.equal(read({enabled:true,metadata:{selector:'browser-funded-leader'}}).followerRecovery,'unavailable');
});
