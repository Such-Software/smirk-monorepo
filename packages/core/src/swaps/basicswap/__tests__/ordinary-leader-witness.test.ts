import {extensionPageOkFor} from '../../../__tests__/extension-page-fixture';
import {LEGACY_NATIVE_CHAIN_PAIR,nativeChainPair,nativePairAlgorithm,nativePairFromAlgorithm,nativePairFromDirection,nativePairDirectionTag} from '../chain-pair';
/** Actual private Core witness guards, inert state projection only; the MV3 cohort proves real native ownership. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex,hexToBytes,concatBytes} from '@noble/hashes/utils';
import {canonicalJson} from '../../../state/session-state';
import {nativeLeaderApprovalCommitment} from '../../../internal/native-first-leader-admission';
import {parseOrdinaryLeaderSupport,assertOrdinaryLeaderTerms,ordinaryLeaderArtifactMatches,ordinaryLeaderProposal,type OrdinaryLeaderAdmission} from '../../../internal/native-ordinary-leader-admission';
const h=(n:number)=>n.toString(16).padStart(64,'0');
async function model(desktop=false){
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('bridge.ts',source,ts.ScriptTarget.Latest,true),names=['nativeProductIdentity','nativeProductTuple','ordinaryLoadedSource','captureOrdinaryLeaderWitness','assertOrdinaryInitialRelease'];
 const body=ts.transpileModule(tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.includes(n.name?.text??'')).map(n=>n.getText(tree)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const native={surface:desktop?'desktop':'browser',sourceCommit40:'a'.repeat(40),nativeInputsDigest32:h(2),productWasmDigest32:h(3),productGlueDigest32:h(4)};
 const policy=parseOrdinaryLeaderSupport({schema:1,purpose:'ordinary-native-ltc-leader',reviewSha256:h(1),network:'mainnet',role:'leader',coinFrom:'LTC',coinTo:'WOW',protocol:8,swapType:5,...(desktop?{surface:'native-desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleTypes:['app']}:{surface:'persistent-browser-mv3',extensionId:'a'.repeat(32)}),source:{nativeInputsDigest32:native.nativeInputsDigest32,productWasmDigest32:native.productWasmDigest32,productGlueDigest32:native.productGlueDigest32,walletWasmDigest32:h(5),algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1'},limits:{ltcPrincipalAtoms:'101000',wowPrincipalAtoms:'50000000000',ltcFundingFeeAtoms:'1000',wowSweepFeeAtoms:'1000'}},false) as OrdinaryLeaderAdmission;
 const proposal=ordinaryLeaderProposal({protocol_version:'8',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',time_valid:'3600',lock_type:'2',lock_value:'172800',swap_type:'5',message_nets:'nostr',fee_from:'1000',fee_to:'260000000',deadline:'2000000000'});
 let selected:OrdinaryLeaderAdmission|null=policy,live=true,desktopLive=true,backupSurface:'browser'|'desktop'=desktop?'desktop':'browser';const wallet={fingerprint:h(6)},lease={},parent={namespace:hexToBytes(h(7)),deadline:BigInt(proposal.deadline)},registry=new WeakMap();
 const scope=bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(wallet.fingerprint),new Uint8Array([1])))),approvalId32=h(8),commitment=nativeLeaderApprovalCommitment(scope,approvalId32,proposal);
 const original:any={leader:{parent,approval:hexToBytes(commitment),trade:{wallet,lease,amountAtoms:proposal.amount_from,ordinaryInitialTerms:{proposal,approvalId32,surface:desktop?'desktop':'browser'}}},createdPlan:{amountAtoms:proposal.amount_from,feeAtoms:'100'}};
 const descriptor={network:'mainnet',role:'leader',direction:'ltc-for-wow',codec:'owned-offer-v2',walletScope32:scope,storeNamespace32:bytesToHex(parent.namespace),approvalID32:approvalId32,approvalCommitment32:commitment,backendIdentity32:h(9)};
 const saved:any={state:{original,wallet,descriptor:{backendIdentity32:h(9),recoveryDescriptorJson:JSON.stringify({ownerDescriptorJson:JSON.stringify(descriptor)}),policyJson:JSON.stringify({wowMaxFee:'100'})}},facts:{file:{flow:{}},stamp:{source:{...policy.source,sourceCommit40:native.sourceCommit40}}}};
 const proof={state:'ready',digest32:h(5)},runtime={id:policy.surface==='persistent-browser-mv3'?policy.extensionId:'desktop',getManifest:()=>({manifest_version:3})},location={protocol:'chrome-extension:',hostname:policy.surface==='persistent-browser-mv3'?policy.extensionId:'localhost'},window:any={};window.top=window;
 const values={LEGACY_NATIVE_CHAIN_PAIR,nativeChainPair,nativePairAlgorithm,nativePairFromAlgorithm,nativePairFromDirection,nativePairDirectionTag,WalletKeystore:{assertOrdinaryDesktopContext(actualWallet:unknown,actualPolicy:unknown){assert.equal(actualWallet,wallet);assert.equal(actualPolicy,selected);if(!desktopLive)throw Error('Desktop context revoked');}},currentOrdinaryLeaderAdmission:()=>selected,ordinaryLeaderWitnesses:registry,ordinaryBuiltProduct:native,walletWasmArtifactDigest:()=>proof,NATIVE_SETTLEMENT_BACKUP_ALGORITHM:policy.source.algorithmId,location,window,globalThis:{chrome:{runtime}},settlementObject:(v:unknown)=>v,settlementHash:(v:unknown)=>v,assertLtcSpendLease:(l:unknown,w:unknown)=>{assert.equal(l,lease);assert.equal(w,wallet);if(!live)throw Error('revoked');},assertOrdinaryLeaderTerms,ordinaryLeaderArtifactMatches,nativeLeaderApprovalCommitment,sha256,bytesToHex,hexToBytes,concatBytes,canonicalJson,refused:()=>Error('closed'),readyBackupFilePlatform:()=>backupSurface,validateRecoveryDescriptor:JSON.parse,validateSettlementPolicy:JSON.parse};
 const api=new Function(...Object.keys(values),'extensionPageOk',body+';return {'+names.join(',')+'};')(...Object.values(values),extensionPageOkFor(location));
 return {api,original,saved,policy,proposal,registry,native,proof,runtime,location,descriptor,close:()=>{live=false;},select:(v:OrdinaryLeaderAdmission|null)=>{selected=v;},revokeDesktop:()=>{desktopLive=false;},backupSurface:(value:'browser'|'desktop')=>{backupSurface=value;}};
}
test('Core fixed null selector and foreign/copy state cannot be replaced with an application assertion',async()=>{
 const f=await model();f.select(null);(f.original.leader.trade as any).assertOrdinaryInitialFundingRelease=()=>{};
 assert.throws(()=>f.api.captureOrdinaryLeaderWitness(f.original));assert.equal(f.registry.has(f.original),false);
 f.select(f.policy);f.api.captureOrdinaryLeaderWitness(f.original);const witness=f.registry.get(f.original);
 assert.throws(()=>f.api.assertOrdinaryInitialRelease({...f.saved,state:{...f.saved.state,original:{...f.original}}},witness));
 assert.throws(()=>f.api.assertOrdinaryInitialRelease(f.saved,{...witness}));
});
test('Core independently checks loaded native/wallet identity, actual MV3 and approval terms before witness creation',async()=>{
 for(const change of [(f:any)=>{f.native.productWasmDigest32=h(88);},(f:any)=>{f.proof.digest32=h(88);},(f:any)=>{f.location.hostname='b'.repeat(32);},(f:any)=>{f.runtime.getManifest=()=>({manifest_version:2});},(f:any)=>{f.original.leader.trade.ordinaryInitialTerms.proposal={...f.proposal,amount_to:'50000000001'};},(f:any)=>{f.original.leader.approval=hexToBytes(h(88));},(f:any)=>f.close()]){
  const f=await model();change(f);assert.throws(()=>f.api.captureOrdinaryLeaderWitness(f.original));assert.equal(f.registry.has(f.original),false);
 }
});
test('final consumer binds original authenticated descriptor, limits, saved source and one continuity',async()=>{
 const f=await model();f.api.captureOrdinaryLeaderWitness(f.original);const witness=f.registry.get(f.original);
 f.api.assertOrdinaryInitialRelease(f.saved,witness);f.api.assertOrdinaryInitialRelease(f.saved,witness);
 assert.throws(()=>f.api.assertOrdinaryInitialRelease({...f.saved},witness));
 f.native.sourceCommit40='b'.repeat(40);assert.throws(()=>f.api.assertOrdinaryInitialRelease(f.saved,witness));f.native.sourceCommit40='a'.repeat(40);
 f.select(null);assert.throws(()=>f.api.assertOrdinaryInitialRelease(f.saved,witness));
 for(const change of [(x:any)=>{x.saved.facts.file.flow=null;},(x:any)=>{x.saved.facts.stamp.source={...x.policy.source,sourceCommit40:x.native.sourceCommit40,walletWasmDigest32:h(88)};},(x:any)=>{x.original.createdPlan.feeAtoms='1001';},(x:any)=>{x.saved.state.descriptor.policyJson=JSON.stringify({wowMaxFee:'1001'});},(x:any)=>{x.saved.state.descriptor.recoveryDescriptorJson=JSON.stringify({ownerDescriptorJson:JSON.stringify({...x.descriptor,role:'follower'})});}]){
  const x=await model();x.api.captureOrdinaryLeaderWitness(x.original);change(x);assert.throws(()=>x.api.assertOrdinaryInitialRelease(x.saved,x.registry.get(x.original)));
 }
});


test('desktop witness requires Core-owned wallet context and native saved-file platform independently',async()=>{
 const f=await model(true);f.revokeDesktop();assert.throws(()=>f.api.captureOrdinaryLeaderWitness(f.original));assert.equal(f.registry.has(f.original),false);
 const live=await model(true);live.api.captureOrdinaryLeaderWitness(live.original);const witness=live.registry.get(live.original);live.api.assertOrdinaryInitialRelease(live.saved,witness);
 live.backupSurface('browser');assert.throws(()=>live.api.assertOrdinaryInitialRelease(live.saved,witness));live.backupSurface('desktop');
 live.revokeDesktop();assert.throws(()=>live.api.assertOrdinaryInitialRelease(live.saved,witness));
});
