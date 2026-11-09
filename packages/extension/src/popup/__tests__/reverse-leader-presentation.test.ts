/** Actual private presentation/registration bodies with modeled native metadata and store reads. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {makerSettlementRequest} from '../native-maker-settlement-policy';

async function model(){
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const names=new Set(['leaderSettlementPresentation','ordinaryLeaderPresentation','refreshLeaderPresentation','dispatchLeaderSettlement','registerLeaderSettlementIn','refreshOrdinaryLeaderPresentation','dispatchOrdinaryLeaderSettlement','ordinaryReverseLeaderPresentation','refreshOrdinaryReverseLeaderPresentation','dispatchOrdinaryReverseLeaderSettlement']);
 const nodes=tree.statements.filter(row=>ts.isFunctionDeclaration(row)&&row.name&&names.has(row.name.text)||ts.isVariableStatement(row)&&row.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text==='reverseLeaderOwners'));
 const code=ts.transpileModule(nodes.map(row=>row.getText(tree).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const ordinarySettlementOwners=new WeakMap(),ordinaryMakerOwners=new WeakMap(),ordinaryMakerSessions=new WeakMap();
 let blocked=false,readGate:Promise<void>=Promise.resolve(),funded=0,reads=0;
 const metadata={session32:'11'.repeat(32),graphDigest32:'22'.repeat(32),unsignedLockTxid:'33'.repeat(32),capsuleDigest32:'44'.repeat(32),watchAcknowledged:false,checkpointDigest32:'55'.repeat(32),checkpointRevision:'1',fundingObserved:false,effects:[]};
 const native={metadata:()=>metadata},host={},session={checkOwner(){if(blocked)throw Error('revoked');}},source={initial:{limits:{ltcPrincipalAtoms:'1000',ltcFundingFeeAtoms:'100'}},check(_initial:boolean){if(blocked)throw Error('revoked');}};
 const handle={metadata:()=>metadata,readyBackupFileView:()=>({phase:'verified'}),async fundLock(){funded++;return {ok:true};}};
 const deps={ordinarySettlementOwners,ordinaryMakerOwners,ordinaryMakerSessions,nativeSwapSettlementView:(value:unknown)=>value,ordinaryLeaderActionProjection:(_metadata:unknown,phase:string,original:boolean,verified:boolean)=>phase==='ReservedUnsigned'&&original&&verified?['fund-lock']:[],makerSettlementRequest,canonicalJson:JSON.stringify,async readLeaderSettlementFundingPhase(actualHost:unknown){assert.equal(actualHost,host);reads++;await readGate;return {state:'ReservedUnsigned',capsuleDigest32:null};},fail(cause:string){throw Error(cause);}};
 const api=new Function(...Object.keys(deps),code+';return {reverseLeaderOwners,registerLeaderSettlementIn,ordinaryLeaderPresentation,ordinaryReverseLeaderPresentation,refreshOrdinaryLeaderPresentation,refreshOrdinaryReverseLeaderPresentation,dispatchOrdinaryLeaderSettlement,dispatchOrdinaryReverseLeaderSettlement};')(...Object.values(deps));
 return {api,metadata,native,host,session,source,handle,ordinarySettlementOwners,ordinaryMakerOwners,ordinaryMakerSessions,revoke(){blocked=true;},hold(promise:Promise<void>){readGate=promise;},counts:()=>({funded,reads})};
}

test('reverse presentation requires its private continuation and settlement registration, with no forward alias',async()=>{
 const f=await model(),owner={};
 assert.equal(f.api.ordinaryReverseLeaderPresentation(owner).settlementPreparation,'unavailable');
 f.api.reverseLeaderOwners.registerContinuation(owner,f.session,f.source);
 assert.equal(f.api.ordinaryReverseLeaderPresentation(owner).settlementPreparation,'available');
 assert.equal(f.api.ordinaryReverseLeaderPresentation({...owner}).settlementPreparation,'unavailable');
 assert.equal(f.api.ordinaryLeaderPresentation(owner).settlementPreparation,'unavailable');
 await f.api.reverseLeaderOwners.registerSettlement(f.handle,f.native,f.host,f.session,f.source);
 assert.ok(f.api.ordinaryReverseLeaderPresentation(owner,f.handle).settlementActions.includes('fund-lock'));
 assert.equal(f.api.ordinaryLeaderPresentation(undefined,f.handle).settlementPreparation,'unavailable');
 assert.equal(f.api.ordinaryReverseLeaderPresentation(owner,{...f.handle}).settlementPreparation,'unavailable');
 assert.throws(()=>f.api.reverseLeaderOwners.registerContinuation({},f.session,f.source));
 await assert.rejects(f.api.registerLeaderSettlementIn(f.ordinarySettlementOwners,f.handle,f.native,f.host,f.session,f.source,true));
 f.revoke();assert.throws(()=>f.api.ordinaryReverseLeaderPresentation(owner,f.handle));
});

test('overlapping cross-role registrations cannot overwrite the first admitted handle',async()=>{
 const f=await model();let release!:()=>void;f.hold(new Promise<void>(yes=>{release=yes;}));
 const reverse=f.api.reverseLeaderOwners.settlements;
 const first=f.api.registerLeaderSettlementIn(f.ordinarySettlementOwners,f.handle,f.native,f.host,f.session,f.source,true);
 const second=f.api.registerLeaderSettlementIn(reverse,f.handle,f.native,f.host,f.session,f.source,true);
 release();const results=await Promise.allSettled([first,second]);
 assert.equal(results[0].status,'fulfilled');assert.equal(results[1].status,'rejected');
 assert.ok(f.ordinarySettlementOwners.has(f.handle));assert.equal(reverse.has(f.handle),false);
});

test('dispatch stays within the selected private role map and rechecks revocation before an effect',async()=>{
 const f=await model(),owner={};f.api.reverseLeaderOwners.registerContinuation(owner,f.session,f.source);
 await f.api.reverseLeaderOwners.registerSettlement(f.handle,f.native,f.host,f.session,f.source);
 await assert.rejects(f.api.dispatchOrdinaryLeaderSettlement(f.handle,{action:'fund-lock'}));assert.equal(f.counts().funded,0);
 assert.equal(await f.api.dispatchOrdinaryReverseLeaderSettlement(f.handle,{action:'fund-lock'}),true);assert.equal(f.counts().funded,1);
 let release!:()=>void;f.hold(new Promise<void>(yes=>{release=yes;}));
 const pending=f.api.dispatchOrdinaryReverseLeaderSettlement(f.handle,{action:'fund-lock'});f.revoke();release();
 await assert.rejects(pending);assert.equal(f.counts().funded,1);
});
