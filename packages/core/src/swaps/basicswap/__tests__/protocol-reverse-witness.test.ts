import {utxoLedgerNetwork} from '../../../payments/utxo-spend-ledger';
import {LEGACY_NATIVE_CHAIN_PAIR,nativeChainPair,nativePairAlgorithm,nativePairFromAlgorithm,nativePairFromDirection,nativePairDirectionTag} from '../chain-pair';
/** Actual Core validation functions with modeled native tokens and custody. No compiled-native or funding qualification. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex,hexToBytes,concatBytes} from '@noble/hashes/utils';
import {deriveReverseMakerDescriptor,deriveReverseRequesterDescriptor} from '../protocol-reverse-owner';
const h=(n:number,size=32)=>n.toString(16).padStart(2,'0').repeat(size),encoder=new TextEncoder();
const proposal={protocol_version:'8',coin_from:'9',coin_to:'3',amount_from:'50000000000',amount_to:'101000',min_bid_amount:'50000000000',time_valid:'3600',lock_type:'2',lock_value:'7680',swap_type:'5',message_nets:'nostr',fee_from:'260000000',fee_to:'1000',deadline:'5000'};
const source={sourceCommit40:h(30,20),nativeInputsDigest32:h(31),productWasmDigest32:h(32),productGlueDigest32:h(33),walletWasmDigest32:h(34)};
async function model(names:string[],bindings:Record<string,unknown>,file='../protocol-reverse-owner.ts'){
 const text=await readFile(new URL(file,import.meta.url),'utf8'),tree=ts.createSourceFile('model.ts',text,ts.ScriptTarget.Latest,true);
 const functions=names.map(name=>{const node=tree.statements.find(row=>ts.isFunctionDeclaration(row)&&row.name?.text===name);assert.ok(node);return node.getText(tree);}).join('\n');
 const code=ts.transpileModule(functions,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 bindings={utxoLedgerNetwork,LEGACY_NATIVE_CHAIN_PAIR,nativeChainPair,nativePairAlgorithm,nativePairFromAlgorithm,nativePairFromDirection,nativePairDirectionTag,...bindings};
 return new Function('exports',...Object.keys(bindings),code+';return {'+names.join(',')+'};')({},...Object.values(bindings));
}
function fixture(participant:'maker'|'requester'){
 const wallet={},parent={},actor={},claim={schema:1,mode:participant==='maker'?'create-reverse-maker':'create-reverse-requester',walletScope32:h(participant==='maker'?1:7),approvalID32:h(participant==='maker'?2:8),backendIdentity32:h(20),session32:h(participant==='maker'?78:79),generation:'1',deadline:'5000',proposal,destination20:participant==='maker'?h(5,20):null,offerWireHex:participant==='maker'?null:'00',offerDigest32:participant==='maker'?null:h(9)};
 const descriptor=(participant==='maker'?deriveReverseMakerDescriptor:deriveReverseRequesterDescriptor)(JSON.stringify(claim));
 const be=(n:string)=>{const b=new Uint8Array(8);new DataView(b.buffer).setBigUint64(0,BigInt(n),false);return b;};
 const active=bytesToHex(sha256(concatBytes(encoder.encode('Smirk/reverse-original-initial-policy/v1\0'),encoder.encode(JSON.stringify(descriptor)),hexToBytes(claim.session32),be('1'),be('5000'),be('1000'),be('260000000'))));
 const facts={schema:1,kind:participant==='maker'?'reverse-responder':'reverse-requester',codec:descriptor.codec,wallet32:claim.walletScope32,approvalId32:claim.approvalID32,approval32:descriptor.approvalCommitment32,backend32:claim.backendIdentity32,parentNamespace32:descriptor.storeNamespace32,parentSession32:claim.session32,childSession32:h(80),bidId28:h(81,28),...(participant==='maker'?{activePolicy32:active}:{template32:h(82)}),offerDigest32:participant==='maker'?h(9):claim.offerDigest32,generation:'1',deadline:'4900',protocol_version:proposal.protocol_version,coin_from:proposal.coin_from,coin_to:proposal.coin_to,swap_type:proposal.swap_type,amount_from:proposal.amount_from,amount_to:proposal.amount_to,fee_from:proposal.fee_from,fee_to:proposal.fee_to};
 const state={participant,capture:{wallet,host:parent},claim,proposal,descriptor,source,originClaimed:false,child:undefined,preparation:participant==='requester'?{templateCommitment32:h(82)}:undefined};
 return {wallet,parent,actor,state,facts};
}
test('actual Core reverse origin validation binds both native roles, parents, children, terms and one-use state',async()=>{
 for(const participant of ['maker','requester'] as const){
  for(const mutation of [null,'kind','codec','wallet32','approvalId32','approval32','backend32','parentNamespace32','parentSession32','childSession32','generation','deadline','coin_from','coin_to','amount_from','amount_to','fee_from','fee_to',participant==='maker'?'activePolicy32':'template32']){
   const f=fixture(participant);let consumed=0,retired=0;
   const facts={...f.facts};if(mutation!==null)(facts as Record<string,unknown>)[mutation]=mutation==='kind'?'forward-requester':mutation==='codec'?'owned-offer-v2':mutation.endsWith('32')?h(99):'999';
   const verifier={assertNativeFollowerOriginal(value:unknown){assert.equal(value,f.actor);},assertNativeReverseLeader(value:unknown){assert.equal(value,f.actor);},consumeReverseFollowerFundingOrigin(_origin:unknown,actor:unknown,parent:unknown){consumed++;assert.equal(actor,f.actor);assert.equal(parent,f.parent);return JSON.stringify(facts);},consumeReverseLeaderFundingOrigin(_origin:unknown,actor:unknown,parent:unknown){consumed++;assert.equal(actor,f.actor);assert.equal(parent,f.parent);return JSON.stringify(facts);},retireReverseFollowerFundingOrigin(){retired++;},retireReverseLeaderFundingOrigin(){retired++;}};
   const api=await model(['record','hex','uint','number','be','json','origin'],{encoder,u64max:0xffffffffffffffffn,sha256,bytesToHex,hexToBytes,concatBytes,verifier,current(state:unknown,initial:boolean){assert.equal(state,f.state);assert.equal(initial,true);return 100;},fail(cause:string){throw Error(cause);}});
   const work=()=>api.origin(f.state,f.actor,{},h(80),'4900',participant==='requester'?h(82):undefined);
   if(mutation===null){const result=work();assert.equal(result.actor,f.actor);assert.equal(result.consumed,false);assert.equal(result.facts.deadline,'4900');assert.ok(Object.isFrozen(result.facts));assert.throws(work);assert.equal(consumed,1);}
   else assert.throws(work);
   assert.equal(retired,1);assert.equal(f.state.originClaimed,true);
  }
 }
});
test('revocation after native consumption cannot publish a Core witness or rearm the original token',async()=>{
 const f=fixture('maker');let calls=0,retired=0;
 const verifier={assertNativeFollowerOriginal(){},consumeReverseFollowerFundingOrigin(){calls++;return JSON.stringify(f.facts);},retireReverseFollowerFundingOrigin(){retired++;}};
 let checks=0;const api=await model(['record','hex','uint','number','be','json','origin'],{encoder,u64max:0xffffffffffffffffn,sha256,bytesToHex,hexToBytes,concatBytes,verifier,current(){if(++checks>1)throw Error('revoked');return 100;},fail(cause:string){throw Error(cause);}});
 assert.throws(()=>api.origin(f.state,f.actor,{},h(80),'4900'));assert.equal(calls,1);assert.equal(retired,1);assert.throws(()=>api.origin(f.state,f.actor,{},h(80),'4900'));assert.equal(calls,1);
});
test('Core reverse leader release uses LTC amount_to and the exact saved source, descriptor, platform and fee caps',async()=>{
 const f=fixture('requester'),reference={},parent={host:f.parent},flow={},wallet=f.wallet,policy={limits:{ltcFundingFeeAtoms:'2000',wowSweepFeeAtoms:'500000000'}};
 const archiveSource={...source,algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1'},witness={descriptor:f.state.descriptor,proposal,source,policy,surface:'desktop'};
 let platform='desktop',ownerDescriptor=f.state.descriptor,maxWowFee='500000000',bound:unknown;
 const api=await model(['assertReverseInitialRelease'],{reverseLeaderOriginalFacts(ref:unknown,actualParent:unknown,actualWallet:unknown,initial:boolean){assert.equal(ref,reference);assert.equal(actualParent,f.parent);assert.equal(actualWallet,wallet);assert.equal(initial,true);return witness;},NATIVE_SETTLEMENT_BACKUP_ALGORITHM:archiveSource.algorithmId,readyBackupFilePlatform(value:unknown){assert.equal(value,flow);return platform;},canonicalJson:JSON.stringify,validateRecoveryDescriptor(){return{ownerDescriptorJson:JSON.stringify(ownerDescriptor)};},validateSettlementPolicy(){return{wowMaxFee:maxWowFee};},bindReverseLeaderContinuity(ref:unknown,value:unknown){assert.equal(ref,reference);bound=value;},refused(){return Error('refused');}},'../protocol-bridge-host.ts');
 const original={leader:{parent,trade:{wallet,reverseOriginal:reference}},createdPlan:{amountAtoms:'101000',feeAtoms:'2000'}},saved={state:{original,wallet,descriptor:{recoveryDescriptorJson:'model',backendIdentity32:f.state.claim.backendIdentity32,policyJson:'model'}},facts:{file:{flow},stamp:{source:archiveSource}}};
 assert.doesNotThrow(()=>api.assertReverseInitialRelease(saved,reference));assert.equal(bound,saved);
 original.createdPlan.amountAtoms=proposal.amount_from;assert.throws(()=>api.assertReverseInitialRelease(saved,reference));original.createdPlan.amountAtoms='101000';
 original.createdPlan.feeAtoms='2001';assert.throws(()=>api.assertReverseInitialRelease(saved,reference));original.createdPlan.feeAtoms='2000';
 maxWowFee='500000001';assert.throws(()=>api.assertReverseInitialRelease(saved,reference));maxWowFee='500000000';
 platform='browser';assert.throws(()=>api.assertReverseInitialRelease(saved,reference));platform='desktop';
 ownerDescriptor={...ownerDescriptor,codec:'owned-offer-v2'};assert.throws(()=>api.assertReverseInitialRelease(saved,reference));ownerDescriptor=f.state.descriptor;
 saved.facts.stamp.source={...archiveSource,productWasmDigest32:h(99)};assert.throws(()=>api.assertReverseInitialRelease(saved,reference));
});

test('native origin refusal retains its cause when wrapper retirement also fails',async()=>{
 const f=fixture('maker'),primary=Error('modeled native refusal'),cleanup=Error('modeled retirement refusal');
 const verifier={assertNativeFollowerOriginal(){throw primary;},retireReverseFollowerFundingOrigin(){throw cleanup;}};
 const api=await model(['record','hex','uint','number','be','json','origin'],{encoder,u64max:0xffffffffffffffffn,sha256,bytesToHex,hexToBytes,concatBytes,verifier,current(){return 100;},fail(cause:string){throw Error(cause);}});
 assert.throws(()=>api.origin(f.state,f.actor,{},h(80),'4900'),(error)=>error instanceof AggregateError&&error.errors.includes(primary)&&error.errors.includes(cleanup));
});

test('reverse stage observation accepts a sampled second between its before and after checks',async()=>{
 const scope={},owner={},scopes=new WeakMap(),claim={session32:h(1),generation:'1',action:'prepare-offer',inputDigest32:h(2),deadline:'5000'};
 let samples=[999,1000],row={schema:1,session32:h(1),generation:1n,action:'prepare-offer',inputDigest32:h(2),now:999n,monotonicMs:10000n,deadline:5000n};
 const state={state:owner,scope:{},observe(){return row;},claim,lastNow:0n,lastMono:0n};scopes.set(scope,state);
 const api=await model(['record','observeReverseStage'],{scopes,current(actual:unknown){assert.equal(actual,owner);const sample=samples.shift();assert.ok(sample!==undefined);return sample;},fail(cause:string){throw Error(cause);}});
 assert.equal(api.observeReverseStage(scope).now,999n);
 samples=[1000,1001];row={...row,now:1002n,monotonicMs:10001n};assert.throws(()=>api.observeReverseStage(scope));
 samples=[1000,1001];row={...row,now:999n,monotonicMs:10002n};assert.throws(()=>api.observeReverseStage(scope));
});
test('actual reverse requester trade stage retains both exact V5 digests and rejects malformed or foreign claims',async()=>{
 const session=h(1),base=h(2),message=h(3),expected=base+message,sessions=new Map();let calls=0,available=true;
 const state={participant:'requester',claimed:true,claim:{generation:'1',deadline:'5000'},capture:{claimTradeStage(action:string,binding:string){calls++;assert.equal(action,'prepare-v5');assert.equal(binding,expected);assert.equal(available,true);available=false;return JSON.stringify({session,generation:'1',action,deadline:'4900'});}}};sessions.set(session,state);
 const api=await model(['record','hex','uint','number','json','actionName','claimReverseTradeStage'],{sessions,encoder,u64max:0xffffffffffffffffn,current(value:unknown){assert.equal(value,state);return 100;},fail(cause:string){throw Error(cause);}});
 for(const [action,binding] of [['prepare-v5',base],['prepare-v5',expected+'00'],['prepare-v5',base+'00'.repeat(32)],['prepare-v5','00'.repeat(32)+message],['prepare-v5',base+'zz'.repeat(32)],['materialize-leader',expected]] as const)assert.throws(()=>api.claimReverseTradeStage(session,action,binding));
 assert.equal(calls,0);assert.throws(()=>api.claimReverseTradeStage(session,'prepare-v5',base+h(4)));assert.equal(calls,1);assert.equal(available,true);
 const receipt=JSON.parse(api.claimReverseTradeStage(session,'prepare-v5',expected));assert.equal(receipt.action,'prepare-v5');assert.equal(calls,2);assert.throws(()=>api.claimReverseTradeStage(session,'prepare-v5',expected));
 state.participant='maker';assert.throws(()=>api.claimReverseTradeStage(session,'prepare-v5',expected));state.participant='requester';
 state.capture.claimTradeStage=(action:string,binding:string)=>{assert.equal(action,'materialize-leader');assert.equal(binding,base);return JSON.stringify({session,generation:'1',action,deadline:'4900'});};assert.equal(JSON.parse(api.claimReverseTradeStage(session,'materialize-leader',base)).action,'materialize-leader');
});
test('Core child construction preserves forward namespaces and matches each native reverse namespace',async()=>{
 const observed=new Map<string,string>();
 for(const participant of ['maker','requester'])for(const reverse of [false,true]){
  const session=new Uint8Array(32).fill(80),commitment=new Uint8Array(32).fill(82),wallet={},gate={},lease={mode:'ledger'},reference={},parentHost={},childHost={},controller=new AbortController();let child:any,consumed=false;
  const parent:any={grant:{},stopped:false,generation:1n,deadline:5000n,committedDigest:new Uint8Array(32).fill(1),readbackDigest:new Uint8Array(32).fill(1),admission:{signal:controller.signal,assertCurrent(){},now(){return 100;}},supervisor:{checkLive(){}}};
  const owner=(host:unknown)=>{if(host===parentHost)return parent;if(host===childHost)return child;throw Error('foreign host');};
  const createProtocolBridgeHost=(namespace:Uint8Array,identity:Uint8Array,generation:bigint,admission:any)=>{child={namespace,session:identity,generation,deadline:BigInt(admission.validUntil)};observed.set(participant+reverse,bytesToHex(namespace));return childHost;};
  const api=await model([participant==='maker'?'createProtocolFollowerSibling':'createProtocolLeaderSibling'],{owner,createProtocolBridgeHost,copyBytes:(v:Uint8Array)=>new Uint8Array(v),sameBytes:(a:Uint8Array,b:Uint8Array)=>bytesToHex(a)===bytesToHex(b),sha256,concatBytes,bytesToHex,u64:(n:bigint)=>n>0n&&n<=0xffffffffffffffffn,retainFollowerTerms:(v:unknown)=>v,consumeReverseFollowerOriginal(ref:unknown){assert.equal(ref,reference);consumed=true;},consumeReverseLeaderOriginal(ref:unknown){assert.equal(ref,reference);consumed=true;},WalletKeystore:{privacySpendGateFor(actual:unknown,asset:unknown){assert.equal(actual,wallet);assert.equal(asset,'wow');return gate;}},assertLtcSpendLease(actual:unknown,actualWallet:unknown){assert.equal(actual,lease);assert.equal(actualWallet,wallet);},captureOrdinaryLeaderWitness(){throw Error('forward witness cannot be substituted');},ordinaryLeaderProposal(){throw Error('unused');},settlementHash(){throw Error('unused');},captureOrdinaryFollowerWitness(){throw Error('forward origin cannot be substituted');},stop(value:any){value.stopped=true;},refused(){return Error('refused');}},'../protocol-bridge-host.ts');
  if(participant==='maker')api.createProtocolFollowerSibling(parentHost,session,commitment,4900n,reverse?{reverseOriginal:reference,wallet,gate,native:{},source:{algorithmId:nativePairAlgorithm(LEGACY_NATIVE_CHAIN_PAIR,'follower-recovery')},maxFee:'1',negotiatedFeeRateCeiling:'1',assertOwner(){}}:undefined);
  else api.createProtocolLeaderSibling(parentHost,session,commitment,commitment,{signal:controller.signal,validUntil:4900},reverse?{reverseOriginal:reference,wallet,lease,inputs:[],change:null,amountAtoms:'101000',maxFeeAtoms:'2000',assertOwner(){},assertAction(){}}:undefined);
  assert.equal(consumed,reverse);
  const domain=reverse?(participant==='maker'?'Smirk/reverse-maker-follower/protocol-namespace/v1\0':'Smirk/reverse-requester-leader/protocol-namespace/v1\0'):(participant==='maker'?'Smirk/protocol-vault/async-namespace/v2\0':'Smirk/protocol-vault/async-namespace/v3\0');
  assert.equal(observed.get(participant+reverse),bytesToHex(sha256(concatBytes(encoder.encode(domain),session))));
 }
 for(const [label,value] of observed)for(const [other,otherValue] of observed)if(label!==other)assert.notEqual(value,otherValue);
});
test('Core principal limits refuse before a native owner or descriptor is constructed',async()=>{
 const limits={ltcPrincipalAtoms:'101000',wowPrincipalAtoms:'50000000000',ltcFundingFeeAtoms:'2000',wowDepositFeeAtoms:'300000000',wowSweepFeeAtoms:'500000000'};
 const policies=await import('../../../internal/native-ordinary-reverse-admission');
 for(const participant of ['maker','requester'] as const)for(const field of ['amount_from','amount_to']){
  const f=fixture(participant),changed={...proposal,[field]:String(BigInt(proposal[field as keyof typeof proposal])+1n),...(field==='amount_from'?{min_bid_amount:String(BigInt(proposal.amount_from)+1n)}:{})};
  const claim={...f.state.claim,proposal:changed,...(participant==='requester'?{offerDigest32:bytesToHex(sha256(hexToBytes('00')))}:{})};
  const initial={purpose:'ordinary-reverse-'+participant,source:{algorithmId:nativePairAlgorithm(LEGACY_NATIVE_CHAIN_PAIR,'reverse-settlement')},limits},historical={purpose:'historical-reverse-'+participant,source:{algorithmId:nativePairAlgorithm(LEGACY_NATIVE_CHAIN_PAIR,'reverse-settlement')}};let reached=0;
  const api=await model(['record','hex','uint','number','json','create'],{encoder,u64max:0xffffffffffffffffn,sha256,bytesToHex,hexToBytes,concatBytes,canonicalJson:JSON.stringify,currentOrdinaryReverseMakerAdmission:()=>initial,currentHistoricalReverseMakerSupport:()=>historical,currentOrdinaryReverseRequesterAdmission:()=>initial,currentHistoricalReverseRequesterSupport:()=>historical,runtime(){},proposalKeys:Object.keys(proposal),source:()=>source,sourceMatches:()=>true,parents:new WeakMap(),sessions:new Map(),makers:new WeakMap(),requesters:new WeakMap(),walletScope:()=>claim.walletScope32,backend:()=>claim.backendIdentity32,assertOrdinaryReverseMakerTerms:policies.assertOrdinaryReverseMakerTerms,assertOrdinaryReverseRequesterTerms:policies.assertOrdinaryReverseRequesterTerms,descriptor(){reached++;throw Error('descriptor should not be constructed');},current(){reached++;throw Error('native owner should not be constructed');},fail(cause:string){throw Error(cause);}});
  assert.throws(()=>api.create(participant,{surface:'browser',wallet:f.wallet,root:new Uint8Array(32).fill(42),host:f.parent,claim:JSON.stringify(claim),assertCurrent(){}}),(error)=>error instanceof policies.OrdinaryReverseAdmissionRefusal&&error.cause==='limits');assert.equal(reached,0);
 }
});
test('late reverse child refusal revokes the unreturned child and retains its actual cleanup for both roles',async()=>{
 for(const participant of ['maker','requester'] as const)for(const cleanupFails of [false,true]){
  const f=fixture(participant),capability={},child={},primary=Error('modeled late revocation'),cleanupError=Error('modeled terminal cleanup'),makers=new WeakMap(),requesters=new WeakMap(),parents=new WeakMap(),sessions=new Map(),retiredOwners=new WeakMap();
  const state:any={...f.state,root:new Uint8Array(32).fill(42),capability,claimed:true,retired:false,retirements:new Set()};(participant==='maker'?makers:requesters).set(capability,state);parents.set(f.parent,state);sessions.set(state.claim.session32,state);
  let release!:()=>void,reject!:(error:unknown)=>void;const terminal=new Promise<void>((yes,no)=>{release=yes;reject=no;});let childRevoked=false,parentRevoked=false;
  const names=['stopUnreturnedChild','retireReverseOwnerCapability',participant==='maker'?'claimReverseFollowerSibling':'claimReverseLeaderSibling'];
  const api=await model(names,{parentState(parent:unknown,actual:string){assert.equal(parent,f.parent);assert.equal(actual,participant);return state;},origin(actual:unknown,actor:unknown,_origin:unknown,session:string,deadline:string,template?:string){assert.equal(actual,state);assert.equal(actor,f.actor);state.originClaimed=true;return {state,actor,facts:{...f.facts,template32:template,childSession32:session,deadline},consumed:false};},current(){throw primary;},sha256,bytesToHex,hexToBytes,concatBytes,encoder,hex:(value:string)=>value,uint:(value:string)=>value,number:(value:string)=>Number(value),followerBindings:new WeakMap(),leaderBindings:new WeakMap(),assertOrdinaryReverseMakerTerms(){},assertOrdinaryReverseRequesterTerms(){},createProtocolFollowerSibling(){return child;},createProtocolLeaderSibling(){return child;},retireProtocolReverseOwner(host:unknown){if(host===child){childRevoked=true;return terminal;}assert.equal(host,f.parent);parentRevoked=true;return Promise.resolve();},makers,requesters,parents,sessions,retiredOwners,fail(cause:string){throw Error(cause);}});
  state.capture={...state.capture,followerTerms(){return{wallet:f.wallet,native:f.actor,maxFee:'1'};},leaderTerms(){return{wallet:f.wallet,maxFeeAtoms:'1',backupSignal:new AbortController().signal};}};
  const namespace=bytesToHex(sha256(concatBytes(encoder.encode(participant==='maker'?'Smirk/reverse-maker-follower/protocol-namespace/v1\0':'Smirk/reverse-requester-leader/protocol-namespace/v1\0'),hexToBytes(h(80)))));
  assert.throws(()=>participant==='maker'?api.claimReverseFollowerSibling(f.parent,f.actor,h(80),namespace,'4900',{}):api.claimReverseLeaderSibling(f.parent,f.actor,h(80),namespace,h(82),'4900',{}),(error)=>error===primary);
  assert.equal(childRevoked,true);assert.equal(state.child,child);assert.equal(state.originClaimed,true);
  let finished=false;const retiring=api.retireReverseOwnerCapability(capability);assert.equal(api.retireReverseOwnerCapability(capability),retiring);void retiring.then(()=>{finished=true;},()=>{finished=true;});await new Promise(yes=>setImmediate(yes));assert.equal(parentRevoked,true);assert.equal(finished,false);assert.ok(state.root.every((value:number)=>value===0));assert.equal(parents.has(f.parent),false);
  if(cleanupFails){reject(cleanupError);await assert.rejects(retiring,(error)=>error instanceof AggregateError&&error.errors.includes(cleanupError));}else{release();await retiring;}
 }
});
test('Core retirement joins both child stores before reporting that an original owner drained',async()=>{
 const retained=new Set(),releases=new Map<string,()=>void>(),states=new Map<string,any>();
 for(const name of ['parent','follower','leader']){
  let release!:()=>void;const terminal=new Promise<void>(yes=>{release=yes;});releases.set(name,release);
  const state:any={stopped:false,supervisor:{revoked:false,revoke(){this.revoked=true;},observeTerminalCleanup(){return terminal;},quiesceAndRelease(){return terminal;}}};states.set(name,state);
 }
 const parent=states.get('parent');parent.followerChild=states.get('follower');parent.leaderChild=states.get('leader');
 const api=await model(['observeRetirement','stop','drain'],{retained,owner(){throw Error('no recovery host');},closeFollowerFileState(){throw Error('no recovery file');},refused(){return Error('refused');}},'../protocol-bridge-host.ts');
 let done=false;const draining=api.drain(parent).then(()=>{done=true;});await new Promise(yes=>setImmediate(yes));
 for(const state of states.values()){assert.equal(state.stopped,true);assert.equal(state.supervisor.revoked,true);assert.equal(retained.has(state),true);}
 releases.get('parent')!();await new Promise(yes=>setImmediate(yes));assert.equal(done,false);
 releases.get('follower')!();await new Promise(yes=>setImmediate(yes));assert.equal(done,false);
 releases.get('leader')!();await draining;assert.equal(done,true);
});
test('leader construction failure revokes its already allocated unclaimed child and original parent',async()=>{
 const parentHost={},childHost={},failure=Error('modeled wrong lease'),wallet={},controller=new AbortController(),session=new Uint8Array(32).fill(80),commitment=new Uint8Array(32).fill(82);
 const parent:any={grant:{},stopped:false,generation:1n,deadline:5000n,admission:{signal:controller.signal},supervisor:{checkLive(){}}};let child:any;
 const api=await model(['createProtocolLeaderSibling'],{owner(host:unknown){if(host===parentHost)return parent;if(host===childHost)return child;throw Error('foreign host');},copyBytes:(v:Uint8Array)=>new Uint8Array(v),sha256,concatBytes,createProtocolBridgeHost(namespace:Uint8Array,identity:Uint8Array,generation:bigint,admission:any){child={namespace,session:identity,generation,deadline:BigInt(admission.validUntil)};return childHost;},assertLtcSpendLease(){},stop(state:any){state.stopped=true;},refused(){return failure;}},'../protocol-bridge-host.ts');
 assert.throws(()=>api.createProtocolLeaderSibling(parentHost,session,commitment,commitment,{validUntil:4900},{wallet,lease:{mode:'legacy'}}),(error)=>error===failure);
 assert.equal(parent.leaderChild,child);assert.equal(child.stopped,true);assert.equal(parent.stopped,true);
});
test('a retained leader child prevents acquisition of a follower from the same original parent',async()=>{
 const parentHost={},parent:any={grant:{},stopped:false,leaderChild:{},admission:{signal:new AbortController().signal,assertCurrent(){}},supervisor:{checkLive(){}}},failure=Error('modeled cross-role refusal');let allocated=false;
 const api=await model(['createProtocolFollowerSibling'],{owner(host:unknown){assert.equal(host,parentHost);return parent;},createProtocolBridgeHost(){allocated=true;throw Error('unreachable');},stop(state:any){state.stopped=true;},refused(){return failure;}},'../protocol-bridge-host.ts');
 assert.throws(()=>api.createProtocolFollowerSibling(parentHost,new Uint8Array(32).fill(1),new Uint8Array(32).fill(2),4900n),(error)=>error===failure);assert.equal(allocated,false);assert.equal(parent.stopped,true);
});
test('genuine child lookup refuses before native commit and returns only the private claimed host afterward',async()=>{
 const cap={},child={},makers=new WeakMap(),requesters=new WeakMap(),state:any={claimed:true,originClaimed:false,child:undefined};makers.set(cap,state);let ready=false,revoked=false;
 const api=await model(['reverseOwnerChild'],{makers,requesters,current(actual:unknown){assert.equal(actual,state);if(revoked)throw Error('revoked');},protocolReverseParentIdentity(host:unknown,claimed:boolean){assert.equal(host,child);assert.equal(claimed,true);if(!ready)throw Error('uncommitted');},fail(cause:string){throw Error(cause);}});
 assert.throws(()=>api.reverseOwnerChild(cap));state.originClaimed=true;state.child=child;assert.throws(()=>api.reverseOwnerChild(cap));ready=true;assert.equal(api.reverseOwnerChild(cap),child);revoked=true;assert.throws(()=>api.reverseOwnerChild(cap));assert.throws(()=>api.reverseOwnerChild({type:'native-reverse-owner'}));
});


test('reverse destinations derive the fixed primary LTC address and refuse a different wallet destination before handoff',async()=>{
 const {deriveBip84AccountXpub,deriveBip84KeyAt}=await import('../../../hd');
 const {p2wpkh}=await import('@scure/btc-signer');
 const seed=new Uint8Array(64).fill(42),wallet={seed},otherSeed=new Uint8Array(64).fill(43);
 const destination=bytesToHex(p2wpkh(deriveBip84KeyAt(deriveBip84AccountXpub(seed,2),0,0).publicKey,{bech32:'ltc',pubKeyHash:0x30,scriptHash:0x32,wif:0xb0}).script.slice(2));
 const helper=await model(['walletDestination'],{deriveBip84AccountXpub,deriveBip84KeyAt,p2wpkh,bytesToHex,fail(cause:string){throw Error(cause);}});
 assert.equal(helper.walletDestination(wallet,LEGACY_NATIVE_CHAIN_PAIR),destination);
 assert.notEqual(helper.walletDestination({seed:otherSeed},LEGACY_NATIVE_CHAIN_PAIR),destination);
 assert.throws(()=>helper.walletDestination({seed:new Uint8Array(32)},LEGACY_NATIVE_CHAIN_PAIR));
 const f=fixture('maker'),initial={source:{},limits:{wowDepositFeeAtoms:'1'}},historical={source:{}};
 const create=await model(['record','hex','uint','number','json','create'],{encoder,u64max:0xffffffffffffffffn,sha256,bytesToHex,hexToBytes,concatBytes,canonicalJson:JSON.stringify,currentOrdinaryReverseMakerAdmission:()=>initial,currentHistoricalReverseMakerSupport:()=>historical,runtime(){},proposalKeys:Object.keys(proposal),source:()=>source,sourceMatches:()=>true,parents:new WeakMap(),walletScope:()=>f.state.claim.walletScope32,backend:()=>f.state.claim.backendIdentity32,assertOrdinaryReverseMakerTerms(){},walletDestination:helper.walletDestination,fail(cause:string){throw Error(cause);}});
 assert.throws(()=>create.create('maker',{surface:'browser',wallet,root:new Uint8Array(32).fill(42),host:f.parent,claim:JSON.stringify(f.state.claim),assertCurrent(){}}),(error)=>error instanceof Error&&error.message==='wallet');
 const cap={},state:any={proposal,pair:LEGACY_NATIVE_CHAIN_PAIR,capture:{wallet,claimLeaderPreparation(){return JSON.stringify({schema:1,session:h(1),generation:'1',descriptor:'{}',templateCommitment32:h(2),template:{destination20:h(99,20)}});}},claim:{session32:h(1),generation:'1'},descriptor:{},originClaimed:false},leaderPreparations=new WeakMap();leaderPreparations.set(cap,{state,inner:{},claimed:false});
 const preparation=await model(['record','hex','json','claimReverseLeaderPreparation'],{encoder,leaderPreparations,current(){},walletDestination:helper.walletDestination,fail(cause:string){throw Error(cause);}});
 assert.throws(()=>preparation.claimReverseLeaderPreparation(cap),(error)=>error instanceof Error&&error.message==='wallet');assert.equal(state.preparation,undefined);
});
