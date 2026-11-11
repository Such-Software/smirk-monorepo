/** Fixed data boundaries for legacy journal fixtures, independent of shipping admission. */
import assert from 'node:assert/strict';
import ts from 'typescript';
import { createHash } from 'node:crypto';
import {projectSyntheticWowProducer} from './synthetic-wow-installation.mjs';
import { assertSyntheticLiteralInitializer } from './synthetic-literal-data.mjs';
const policies = Object.freeze({
 'packages/core/src/internal/native-ordinary-leader-admission.ts': ['reviewedOrdinaryLeaderAdmission','reviewedHistoricalLeaderSupport','reviewedOrdinaryDesktopLeaderAdmission','reviewedHistoricalDesktopLeaderSupport'],
 'packages/core/src/internal/native-ordinary-follower-admission.ts': ['reviewedOrdinaryBrowserFollowerAdmission','reviewedHistoricalBrowserFollowerSupport','reviewedOrdinaryDesktopFollowerAdmission','reviewedHistoricalDesktopFollowerSupport'],
 'packages/core/src/internal/native-ordinary-reverse-admission.ts': ['reviewedOrdinaryBrowserReverseMakerAdmission','reviewedHistoricalBrowserReverseMakerSupport','reviewedOrdinaryDesktopReverseMakerAdmission','reviewedHistoricalDesktopReverseMakerSupport','reviewedOrdinaryBrowserReverseRequesterAdmission','reviewedHistoricalBrowserReverseRequesterSupport','reviewedOrdinaryDesktopReverseRequesterAdmission','reviewedHistoricalDesktopReverseRequesterSupport'],
 'packages/core/src/payments/wow-spend-ledger-policy.ts': ['WOW_SPEND_LEDGER_INSTALLATION_ENABLED'],
 'packages/core/src/payments/wow-spend-ledger.ts': ['WOW_ORDINARY_OPERATION_PRODUCER_ENABLED'],
});
export const legacyOwnerPolicyPaths=Object.freeze(Object.keys(policies));
const hash = value => createHash('sha256').update(value).digest('hex');
export function projectLegacyOwnerPolicy(source,path) {
 const name=path.split('/').at(-1),names=policies[path];assert.ok(names,'Unknown legacy fixture policy');
 if(name==='wow-spend-ledger.ts'){const projected=projectSyntheticWowProducer(source,path);return {source:projected.source,provenance:{path,names,originalSha256:hash(source),projectedSha256:hash(projected.source),syntheticOnly:true,financialAuthority:false}};}
 const record=name.startsWith('native-ordinary-'),tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true),edits=[];
 for(const binding of names){
  const found=[];const visit=node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text===binding)found.push(node.initializer);ts.forEachChild(node,visit);};visit(tree);
  assert.equal(found.length,1);const node=found[0];assertSyntheticLiteralInitializer(ts,tree,node,record);
  edits.push({start:node.getStart(tree),end:node.end,value:record?'null':'false'});
 }
 let projected=source;for(const row of edits.sort((a,b)=>b.start-a.start))projected=projected.slice(0,row.start)+row.value+projected.slice(row.end);
 return {source:projected,provenance:{path,names,originalSha256:hash(source),projectedSha256:hash(projected),syntheticOnly:true,financialAuthority:false}};
}
