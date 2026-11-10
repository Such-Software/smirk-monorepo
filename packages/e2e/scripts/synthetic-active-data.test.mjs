/** Pure source/bundle projections, no browser, native owner or financial identity. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {activateLedgerFixture} from './basicswap-protocol-owner.mjs';
import {activateFixtureSource,projectFixtureRoleSource,projectFollowerFixtureAdmission} from './basicswap-native-follower-wallet.mjs';
import {projectReversePolicies} from './basicswap-native-reverse-wallet.mjs';
import {projectOrdinaryLeaderInitializers,ordinaryLeaderFixtureSelection} from './basicswap-ordinary-leader-projection.mjs';
import {projectSyntheticWowInstallation,projectSyntheticWowProducer,WOW_INSTALL_POLICY_SOURCE,WOW_INSTALL_POLICY_COMPILED} from './synthetic-wow-installation.mjs';
const ROOT=new URL('../../../',import.meta.url),read=path=>readFile(new URL(path,ROOT),'utf8');
function initializers(source){const tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true),values=new Map();for(const statement of tree.statements)if(ts.isVariableStatement(statement))for(const row of statement.declarationList.declarations)if(ts.isIdentifier(row.name)&&row.initializer)values.set(row.name.text,{tree,node:row.initializer});return values;}
function replace(source,values){let result=source;const rows=initializers(source);for(const[name,value]of Object.entries(values).sort((a,b)=>rows.get(b[0]).node.pos-rows.get(a[0]).node.pos)){const {tree,node}=rows.get(name);result=result.slice(0,node.getStart(tree))+value+result.slice(node.end);}return result;}
function records(projected,names){const rows=initializers(projected),values={};for(const name of names){const {tree,node}=rows.get(name);values[name]=ts.isCallExpression(node)?node.arguments[0].getText(tree):node.getText(tree);}return values;}
const unsafe=['Boolean(true)','Object.freeze({enabled:true})','{get enabled(){throw Error("must not execute")}}','{...other}','{["enabled"]:true}','{enabled:other}','{enabled:()=>true}','{enabled:true,enabled:false}','{__proto__:{enabled:true}}'];

test('all installer builders accept either literal data state and preserve every other byte',async()=>{
 for(const[path,name]of [['packages/core/src/payments/utxo-spend-ledger.ts','LTC_SPEND_LEDGER_INSTALLATION_ENABLED'],['packages/extension/src/popup/native-follower-activation.ts','INITIAL_ACTIVE_FOLLOWER_ENABLED'],[WOW_INSTALL_POLICY_SOURCE,'WOW_SPEND_LEDGER_INSTALLATION_ENABLED'],[WOW_INSTALL_POLICY_COMPILED,'WOW_SPEND_LEDGER_INSTALLATION_ENABLED']]){
  const original=await read(path),nameRow=initializers(original).get(name);assert(nameRow);
  const project=path===WOW_INSTALL_POLICY_COMPILED?source=>projectSyntheticWowInstallation(source,path):source=>activateFixtureSource(source,path,name);
  for(const literal of ['false','true']){const source=replace(original,{[name]:literal}),result=project(source);assert.equal(result.source,replace(source,{[name]:'true'}));assert.equal(project(result.source).source,result.source);}
  for(const expression of unsafe)assert.throws(()=>project(replace(original,{[name]:expression})));
  if(name==='LTC_SPEND_LEDGER_INSTALLATION_ENABLED')for(const literal of ['false','true']){const source=replace(original,{[name]:literal});assert.equal(activateLedgerFixture(source,path).source,replace(source,{[name]:'true'}));assert.equal(projectFixtureRoleSource('leader',source,path,name).source,replace(source,{[name]:'false'}));assert.equal(projectFixtureRoleSource('follower',source,path,name).source,replace(source,{[name]:'true'}));}
  assert.equal(await read(path),original);
 }
});

test('leader, follower and reverse fixtures replace literal admitted records without inheriting their identities',async()=>{
 const facts={nativeInputsDigest32:'12'.repeat(32),productWasmDigest32:'23'.repeat(32),productGlueDigest32:'34'.repeat(32),walletWasmDigest32:'45'.repeat(32)};
 const leader=ordinaryLeaderFixtureSelection({sourceManifestSha256:facts.nativeInputsDigest32,wasmSha256:facts.productWasmDigest32,moduleSha256:facts.productGlueDigest32},facts.walletWasmDigest32,'/synthetic/extension','BasicSwap/LTC-WOW/leader-settlement/v1');
 for(const [path,project,names]of [
  ['packages/core/src/internal/native-ordinary-leader-admission.ts',source=>projectOrdinaryLeaderInitializers(source,'leader.ts',{reviewedOrdinaryLeaderAdmission:leader.initial,reviewedHistoricalLeaderSupport:leader.historical}),['reviewedOrdinaryLeaderAdmission','reviewedHistoricalLeaderSupport']],
  ['packages/core/src/internal/native-ordinary-follower-admission.ts',source=>projectFollowerFixtureAdmission(source,facts),['reviewedOrdinaryBrowserFollowerAdmission','reviewedHistoricalBrowserFollowerSupport']],
  ['packages/core/src/internal/native-ordinary-reverse-admission.ts',source=>projectReversePolicies(source),['reviewedOrdinaryBrowserReverseMakerAdmission','reviewedHistoricalBrowserReverseMakerSupport','reviewedOrdinaryBrowserReverseRequesterAdmission','reviewedHistoricalBrowserReverseRequesterSupport']],
 ]){
  const original=await read(path),baseline=project(original),activeValues=records(baseline.source,names);
  // A different data-only extension identity must not survive the synthetic projection.
  for(const name of names){const row=JSON.parse(activeValues[name]);row.extensionId='p'.repeat(32);activeValues[name]=JSON.stringify(row);}
  const active=replace(original,activeValues),result=project(active);assert.equal(result.source,baseline.source);
  const before=initializers(active),after=initializers(result.source);
  for(const[name,row]of before)if(!names.includes(name))assert.equal(after.get(name).node.getText(after.get(name).tree),row.node.getText(row.tree));
  for(const expression of unsafe)assert.throws(()=>project(replace(original,{[names[0]]:expression})));
  assert.throws(()=>project(original+'\nexport const '+names[0]+'=null;'));
  assert.throws(()=>project(replace(original,{[names[0]]:'{nested:Array(4)}'})));
  assert.equal(await read(path),original);
 }
});

test('ordinary WOW producer stays false independently of installer and admission source data',async()=>{
 for(const path of ['packages/core/src/payments/wow-spend-ledger.ts','packages/core/dist/payments/wow-spend-ledger.js']){
  const original=await read(path),name='WOW_ORDINARY_OPERATION_PRODUCER_ENABLED';
  for(const literal of ['false','true']){const source=replace(original,{[name]:literal});assert.equal(projectSyntheticWowProducer(source,path).source,replace(source,{[name]:'false'}));}
  for(const expression of unsafe)assert.throws(()=>projectSyntheticWowProducer(replace(original,{[name]:expression}),path));
 }
});
