/** Fixed closed data for admission-refusal and legacy send unit tests. */
import {registerHooks} from 'node:module';
import assert from 'node:assert/strict';
import ts from 'typescript';
const groups = {
 'internal/native-ordinary-leader-admission': ['reviewedOrdinaryLeaderAdmission','reviewedHistoricalLeaderSupport','reviewedOrdinaryDesktopLeaderAdmission','reviewedHistoricalDesktopLeaderSupport'],
 'internal/native-ordinary-follower-admission': ['reviewedOrdinaryBrowserFollowerAdmission','reviewedHistoricalBrowserFollowerSupport','reviewedOrdinaryDesktopFollowerAdmission','reviewedHistoricalDesktopFollowerSupport'],
 'internal/native-ordinary-reverse-admission': ['reviewedOrdinaryBrowserReverseMakerAdmission','reviewedHistoricalBrowserReverseMakerSupport','reviewedOrdinaryDesktopReverseMakerAdmission','reviewedHistoricalDesktopReverseMakerSupport','reviewedOrdinaryBrowserReverseRequesterAdmission','reviewedHistoricalBrowserReverseRequesterSupport','reviewedOrdinaryDesktopReverseRequesterAdmission','reviewedHistoricalDesktopReverseRequesterSupport'],
 'payments/utxo-spend-ledger': ['LTC_SPEND_LEDGER_INSTALLATION_ENABLED'],
 'payments/wow-spend-ledger-policy': ['WOW_SPEND_LEDGER_INSTALLATION_ENABLED'],
 'payments/wow-spend-ledger': ['WOW_ORDINARY_OPERATION_PRODUCER_ENABLED'],
};
const fixed = new Map(), observations = new Map();
for (const [path, names] of Object.entries(groups)) {
 const bindings = Object.fromEntries(names.map(name => [name, path.startsWith('internal/') ? null : false]));
 fixed.set(new URL('../'+path+'.ts',import.meta.url).href,bindings);
 fixed.set(new URL('../../dist/'+path+'.js',import.meta.url).href,bindings);
}
export const closedNativeSourceObservations = () => [...observations.values()];
export function keepUtxoInstallationForSendTests() {
 for (const url of [new URL('../payments/utxo-spend-ledger.ts',import.meta.url).href,
                    new URL('../../dist/payments/utxo-spend-ledger.js',import.meta.url).href]) {
  assert(!observations.has(url), 'The UTXO fixture must be selected before importing the ledger');
  fixed.delete(url);
 }
}
export function closeNativeSourceData(source, bindings) {
 const tree = ts.createSourceFile('closed-data.ts',source,ts.ScriptTarget.Latest,true), replacements = [];
 for (const [name,value] of Object.entries(bindings)) {
  const found = [];
  const visit = node => {if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text===name)found.push(node);ts.forEachChild(node,visit);};
  visit(tree);
  assert.equal(found.length,1,'The fixed declaration must be unique: '+name);
  const declaration=found[0],list=declaration.parent,statement=list.parent,input=declaration.initializer;
  assert(ts.isVariableDeclarationList(list)&&(list.flags&ts.NodeFlags.Const)&&ts.isVariableStatement(statement)&&statement.parent===tree,'The declaration must be a top-level constant: '+name);
  assert(input&&(value===null?input.kind===ts.SyntaxKind.NullKeyword||ts.isObjectLiteralExpression(input):input.kind===ts.SyntaxKind.TrueKeyword||input.kind===ts.SyntaxKind.FalseKeyword),'The source must be literal data: '+name);
  replacements.push({start:input.getStart(tree),end:input.end,text:JSON.stringify(value)});
 }
 let result=source;
 for(const row of replacements.sort((a,b)=>b.start-a.start))result=result.slice(0,row.start)+row.text+result.slice(row.end);
 let restored=result;
 for(const row of [...replacements].sort((a,b)=>a.start-b.start))restored=restored.slice(0,row.start)+source.slice(row.start,row.end)+restored.slice(row.start+row.text.length);
 assert.equal(restored,source,'Only the named initializer bytes may change');
 return result;
}
const hook=registerHooks({load(url,context,nextLoad){
 const result=nextLoad(url,context),bindings=fixed.get(url);
 if(!bindings)return result;
 assert.equal(result.format,'module');
 const source=typeof result.source==='string'?result.source:Buffer.from(result.source).toString('utf8');
 const projected=closeNativeSourceData(source,bindings);
 observations.set(url,{url,bindings:Object.keys(bindings),otherBytesPreserved:true});
 return {...result,source:projected};
}});
process.once('exit',()=>hook.deregister());
