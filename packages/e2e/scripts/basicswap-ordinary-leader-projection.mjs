import {assertSyntheticLiteralInitializer} from './synthetic-literal-data.mjs';
/** Isolated loopback qualification projection. Never imported by a shipping graph. */
import ts from 'typescript';
import {createHash} from 'node:crypto';
const hash=value=>createHash('sha256').update(value).digest('hex');
export const ORDINARY_LEADER_FIXTURE_ORIGIN='http://127.0.0.1:39571';
export function projectOrdinaryLeaderInitializers(source,path,values){
  const tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),found=new Map();
  for(const statement of tree.statements)if(ts.isVariableStatement(statement))for(const declaration of statement.declarationList.declarations){
    if(ts.isIdentifier(declaration.name)&&Object.hasOwn(values,declaration.name.text)){
      if(found.has(declaration.name.text))throw new Error('Ordinary fixture initializer is duplicated.');
      assertSyntheticLiteralInitializer(ts,tree,declaration.initializer,true);
      found.set(declaration.name.text,declaration.initializer);
    }
  }
  if(found.size!==Object.keys(values).length)throw new Error('Ordinary fixture initializer is absent.');
  let projected=source;
  for(const[name,node]of [...found].sort((a,b)=>b[1].getStart(tree)-a[1].getStart(tree)))projected=projected.slice(0,node.getStart(tree))+JSON.stringify(values[name])+projected.slice(node.end);
  return {source:projected,originalSha256:hash(source),projectedSha256:hash(projected)};
}
export function ordinaryLeaderFixtureSelection(native,walletDigest,extensionDirectory,algorithmId){
  const extensionId=hash(extensionDirectory).slice(0,32).replace(/[0-9a-f]/g,n=>String.fromCharCode(97+parseInt(n,16)));
  const common={schema:1,reviewSha256:hash('fundless ordinary leader qualification only'),network:'mainnet',role:'leader',coinFrom:'LTC',coinTo:'WOW',protocol:7,swapType:5,surface:'persistent-browser-mv3',extensionId,
    source:{nativeInputsDigest32:native.sourceManifestSha256,productWasmDigest32:native.wasmSha256,productGlueDigest32:native.moduleSha256,walletWasmDigest32:walletDigest,algorithmId}};
  return {initial:{...common,purpose:'ordinary-native-ltc-leader',limits:{ltcPrincipalAtoms:'101000',wowPrincipalAtoms:'50000000000',ltcFundingFeeAtoms:'10000',wowSweepFeeAtoms:'1000000000'}},historical:{...common,purpose:'historical-native-ltc-leader'}};
}

/** Legacy positive backup fixtures keep their synthetic creator, never a shipping admission. */
export function projectLegacyReadyMakerEntrance(source,path){
  const tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const matches=tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='createNativeMaker');
  if(matches.length!==1||!matches[0].body)throw new Error('Legacy fixture maker entrance is ambiguous.');
  const node=matches[0],names=node.parameters.map(p=>ts.isIdentifier(p.name)?p.name.text:null);
  if(JSON.stringify(names)!==JSON.stringify(['input','relayUrls','discoveryRecipient','cancelSignal']))throw new Error('Legacy fixture maker arguments changed.');
  const projected=source.slice(0,node.body.getStart(tree))+'{ return createNativeMakerOwned(input,relayUrls,discoveryRecipient,cancelSignal); }'+source.slice(node.body.end);
  return {source:projected,originalSha256:hash(source),projectedSha256:hash(projected),scope:'Legacy fixed loopback synthetic creator only; production admission remains closed.'};
}
export function assertReadyBackupCombinedProduct(selector){
  if(selector==='browser-funded-leader,browser-owned-follower')return 'f1-fixture';
  if(selector==='browser-funded-leader,browser-owned-follower-recovery')return 'recovery-fixture';
  throw new Error('Ready backup requires an admitted combined leader and follower product.');
}
