// Inspect closed feature/artifact boundaries; never instantiate a wallet or WASM actor.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile, lstat, writeFile, readdir, mkdtemp, rm} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const FEATURES=['basicswap-funded-leader','browser-funded-leader','browser-funded-leader-fixtures'];
const REVERSE_FEATURES=['basicswap-owned-reverse','browser-owned-reverse'];
const FOLLOWER_FEATURES=['basicswap-owned-follower','basicswap-owned-follower-fixtures','browser-owned-follower','browser-owned-follower-fixtures','basicswap-owned-follower-recovery','browser-owned-follower-recovery'];
const FUNDED_PRIOR=['basicswap-funded-leader','browser-funded-leader','browser-funded-leader-fixtures'];
const FOLLOWER=['__wbg_platformownedfollower_free','platformownedfollower_new','platformownedfollower_inspectOffer',
  'platformownedfollower_observe','platformownedfollower_prepareConnectOnce','platformownedfollower_inspectAck',
  'platformownedfollower_acceptAckOnce','platformownedfollower_materializeBid','platformownedfollower_inspectLeaderMessage',
  'platformownedfollower_inspectAcceptCandidate','platformownedfollower_prepareRefundOnce','platformownedfollower_close',
  'platformownedfollower_createInitialActive','platformownedfollower_retainLockSpend','platformownedfollower_ltcLockEvidenceRequest','platformownedfollower_retainLtcLockEvidenceOnce'];
const RECOVERY=['__wbg_platformfollowerfundingorigin_free','platformfollowerfundingorigin_consumeWithActor',
  'platformownedfollower_recoveryPreparation','platformownedfollower_recoveryLtcRequest','platformownedfollower_recoveryWatchRequest','platformownedfollower_issueRecovery',
  '__wbg_platformfollowerrecoveryissued_free','platformfollowerrecoveryissued_locator','platformfollowerrecoveryissued_create',
  '__wbg_platformfollowerrecovery_free','platformfollowerrecovery_metadata','platformfollowerrecovery_archive','platformfollowerrecovery_authenticateArchive',
  'platformfollowerrecovery_fundingLtcRequest','platformfollowerrecovery_fundingCurrent','platformfollowerrecovery_fundingMetadata','platformfollowerrecovery_recheckFunding',
  'platformfollowerrecovery_restore','platformfollowerrecovery_ltcRequest','platformfollowerrecovery_previewAction','platformfollowerrecovery_observeClaimCredit','platformfollowerrecovery_observeDeposit',
  'platformfollowerrecovery_prepareClaim','platformfollowerrecovery_prepareRefund','platformfollowerrecovery_prepareSwipe','platformfollowerrecovery_prepareSweep',
  'platformfollowerrecovery_signSweep','platformfollowerrecovery_dispatchPreparedRecovery',
  'platformfollowerrecovery_reserveOnce','platformfollowerrecovery_signedDepositOnce','platformfollowerrecovery_close'];
const REVERSE=[
  '__wbg_platformreversemaker_free','platformreversemaker_fromOwner','platformreversemaker_observe',
  'platformreversemaker_transportBinding','platformreversemaker_prepareOfferOnce','platformreversemaker_inspectConnect',
  'platformreversemaker_answerConnectOnce','platformreversemaker_inspectIntent','platformreversemaker_acceptIntentOnce',
  'platformreversemaker_close','__wbg_platformreverserequester_free','platformreverserequester_fromOwner',
  'platformreverserequester_observe','platformreverserequester_transportBinding','platformreverserequester_inspectOffer',
  'platformreverserequester_prepareConnectOnce','platformreverserequester_inspectAck','platformreverserequester_acceptAckOnce',
  'platformreverserequester_prepareIntentOnce','platformreverserequester_inspectReverseAcceptFrame','platformreverserequester_acceptReverseOnce',
  'platformreverserequester_close','__wbg_platformreverseleader_free','platformreverseleader_preview',
  'platformreverseleader_completeInitialLeader','platformreverseleader_materializeLeader','platformreverseleader_inspectLeaderRecovery',
  'platformreverseleader_prepareLeaderRecovery','platformreverseleader_previewFundedLeader','platformreverseleader_prepareFundedLeader',
  'platformreverseleader_recoveryCatalogSupported','platformreverseleader_close','__wbg_platformreversefollowerfundingorigin_free',
  'platformreversefollowerfundingorigin_consumeWithActor','__wbg_platformreverseleaderfundingorigin_free','platformreverseleaderfundingorigin_consumeWithActor',
];
const PRIOR=[null,'browser-interop','browser-protocol-owner','browser-protocol-owner-fixtures',
  'browser-owned-messaging','browser-owned-messaging-fixtures','browser-owned-leader-preparation',
  'browser-owned-leader-preparation-fixtures','browser-owned-leader-continuation',
  'browser-owned-leader-continuation-fixtures','browser-owned-leader-recovery','browser-owned-leader-recovery-fixtures'];
const FUNDED=['__wbg_platformleadersettlement_free',
  'platformleadersettlement_admitObservedWowDeposit','platformleadersettlement_assertFundingWindow',
  'platformleadersettlement_close','platformleadersettlement_dispatchPreparedRecovery',
  '__wbg_platformsettledsources_free','platformsettledsources_inspect','platformleadersettlement_sweepInclusionRequest','platformleadersettlement_observeSettledSources','platformleadersettlement_originalChildIdentity',
  'platformleadersettlement_refundHistoryRequest','platformleadersettlement_observeRefundHistory',
  'platformleadersettlement_retainedWowSweep','platformleadersettlement_ltcEvidenceRequest','platformleadersettlement_metadata','platformleadersettlement_observeClaimAndPrepareWowSweep',
  'platformleadersettlement_open','platformleadersettlement_previewAction',
  'platformleadersettlement_previewExactFundingRetry','platformleadersettlement_publishCachedMsg4',
  'platformleadersettlement_discoverWowDeposits','platformleadersettlement_registerWowWatch','platformleadersettlement_releaseCachedMsg5',
  'platformleadersettlement_takeFundingBinding','platformownedjournal_prepareFundedLeader',
  'platformownedjournal_previewFundedLeader','platformownedjournal_inspectConnect',
  'platformownedjournal_inspectFollowerCandidate','platformownedjournal_inspectLeaderRecovery','platformownedjournal_inspectFollowerMessage'];
const FIXTURE=['platformleadersettlement_fixtureSweepInclusion','platformleadersettlement_fixtureWowEvidence','platformleadersettlement_fixtureWowTransactionEvidence','platformleadersettlement_fixtureLtcEvidence',
  'owned_leader_funded_peer_claim'];
export class FundedGuardRefusal extends Error {}
const requireThat=(value,cause)=>{if(!value)throw new FundedGuardRefusal(cause);};
export function metadataArgs(selector=null){
  requireThat([...PRIOR,...FUNDED_PRIOR].includes(selector),'Unreviewed feature selector');
  const args=['+1.97.1','metadata','--locked','--offline','--format-version=1','--manifest-path',resolve(ROOT,'crates/swap-core/Cargo.toml')];
  if(selector!==null)args.push('--no-default-features','--features',selector);
  return args;
}
export function validateFollowerFeatures(metadata){
  requireThat(metadata&&Array.isArray(metadata.packages)&&Array.isArray(metadata.resolve?.nodes),'Cargo feature metadata is incomplete');
  const item=metadata.packages.find(v=>v.name==='swap-core'&&v.manifest_path===resolve(ROOT,'crates/swap-core/Cargo.toml'));
  requireThat(item,'Current-worktree swap-core manifest is absent');
  const node=metadata.resolve.nodes.find(v=>v.id===item.id);
  requireThat(node&&Array.isArray(node.features)&&node.features.every(v=>typeof v==='string'),'Resolved swap-core features are absent');
  requireThat(!REVERSE_FEATURES.some(v=>node.features.includes(v)),'Prior/default selector enables reverse authority');
  requireThat(!FOLLOWER_FEATURES.some(v=>node.features.includes(v)),'Prior/default selector enables follower authority');
  return node.features;
}
export function validateFeatures(metadata){
  const features=validateFollowerFeatures(metadata);
  requireThat(!FEATURES.some(v=>features.includes(v)),'Prior/default selector enables funded authority');
}
export function validateExports(mode,names){
  requireThat(['prior-product','product','fixture','f1-product','f1-fixture','recovery-product','recovery-fixture','reverse-product','reverse-fixture'].includes(mode),'Unknown artifact mode');
  requireThat(Array.isArray(names)&&names.every(v=>typeof v==='string'),'WASM export metadata is malformed');
  const has=name=>names.includes(name);
  for(const name of FUNDED)requireThat(has(name)===(mode!=='prior-product'),'Funded API differs from the selected boundary');
  const reverse=mode==='reverse-product'||mode==='reverse-fixture';
  const recovery=mode==='recovery-product'||mode==='recovery-fixture'||reverse;
  const fixture=mode==='fixture'||mode==='f1-fixture'||mode==='recovery-fixture'||mode==='reverse-fixture',follower=mode==='f1-product'||mode==='f1-fixture'||recovery;
  for(const name of FIXTURE)requireThat(has(name)===fixture,'Fixture API differs from the selected boundary');
  for(const name of FOLLOWER)requireThat(has(name)===follower,'Follower API differs from the selected boundary');
  for(const name of RECOVERY)requireThat(has(name)===recovery,'Recovery API differs from the selected boundary');
  for(const name of REVERSE)requireThat(has(name)===reverse,'Reverse API differs from the selected boundary');
  const allowed=new Set(mode==='prior-product'?[]:[...FUNDED,...(fixture?FIXTURE:[]),...(follower?FOLLOWER:[]),...(recovery?RECOVERY:[]),...(reverse?REVERSE:[])]);
  const governed=name=>/^(?:__wbg_)?platformreverse/i.test(name)||/^(?:__wbg_)?platform(?:ownedfollower|followerfundingorigin|followerrecoveryissued|followerrecovery)_/i.test(name)||/^(?:__wbg_)?platformleadersettlement_/i.test(name)||/^(?:__wbg_)?platformsettledsources_/i.test(name)||/^platformownedjournal_(?:.*funded|inspect)/i.test(name)||/^owned_leader_funded_/i.test(name);
  requireThat(!names.some(name=>governed(name)&&!allowed.has(name)),'Artifact exposes an unadmitted funded entry');
  // Legacy public fixture constructors must also stay out of a funded product build.
  if(mode==='product'||mode==='f1-product'||mode==='recovery-product'||mode==='reverse-product')requireThat(!names.some(v=>v.startsWith('owned_leader_')||v.startsWith('owned_messaging_')||v.startsWith('protocol_owner_')||v.startsWith('owned_follower_')),'Product exposes a legacy fixture constructor');
}
export async function inspectArtifact(mode,file){
  const info=await lstat(file);
  requireThat(!info.isSymbolicLink()&&info.isFile()&&info.size>8&&info.size<=16*1024*1024,'WASM artifact is absent or exceeds the bounded size');
  const bytes=await readFile(file);
  requireThat(bytes.length===info.size,'WASM artifact changed during read');
  const module=await WebAssembly.compile(bytes);
  validateExports(mode,WebAssembly.Module.exports(module).map(v=>v.name));
  return {mode,path:resolve(file),bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
}
// Public non-signature kind-10 vector from unmodified stock messages_npb at this commit.
const REFERENCE='277b46b0278f1cc76199f7e847988647a1b36e38';
const VECTOR_SHA='18bd69ed3748c3888d2814621078912780e944a75d6fbb5a7acd37a1c922693d';
export function validateCodecVector(bytes){
  requireThat(bytes instanceof Uint8Array&&bytes.length===230,'Public MSG5 vector has an invalid length');
  requireThat(createHash('sha256').update(bytes).digest('hex')===VECTOR_SHA,'Public MSG5 encoding differs from pinned stock framing');
  return {reference:REFERENCE,wireBytes:bytes.length,wireSha256:VECTOR_SHA,externalSignatureVerification:false,fullStockSettlement:false};
}
function processCause(error,phase){
  if(error.code==='ENOENT')return phase+' executable is unavailable';
  if(error.code==='ETIMEDOUT')return phase+' exceeded its deadline';
  if(error.code==='ENOBUFS')return phase+' exceeded its output bound';
  const codes=[...new Set(String(error.stderr??'').match(/\bE[0-9]{4}\b/g)??[])].slice(0,8);
  return phase+' exited with status '+(Number.isInteger(error.status)?error.status:'unknown')+(codes.length?' ('+codes.join(', ')+')':'');
}
async function codecVector(){
  const source=resolve(ROOT,'crates/swap-core/src/basicswap/release_messages.rs');
  const sourceInfo=await lstat(source);
  requireThat(sourceInfo.isFile()&&!sourceInfo.isSymbolicLink()&&sourceInfo.size<=32768,'Fixed MSG5 codec source is unavailable');
  const sourceBefore=await readFile(source);
  const deps=resolve(process.env.CARGO_TARGET_DIR??resolve(ROOT,'target'),'release/deps');
  const candidates=await readdir(deps);
  const libraries=[];
  for(const name of candidates.filter(name=>/^libzeroize-[a-f0-9]+\.rlib$/.test(name))){
    const path=resolve(deps,name),info=await lstat(path);
    if(info.isFile()&&!info.isSymbolicLink())libraries.push({path,modified:info.mtimeMs});
  }
  libraries.sort((a,b)=>b.modified-a.modified||a.path.localeCompare(b.path));
  requireThat(libraries.length>0,'Build the selected native release tests before checking the codec vector');
  const library=libraries[0].path;
  const directory=await mkdtemp(resolve(tmpdir(),'smirk-public-msg5-'));
  try{
    const probe=resolve(directory,'probe.rs'),binary=resolve(directory,'probe');
    // Only this declared public 0..195 blob is encoded. No actor, RNG or wallet is invoked.
    await writeFile(probe,`use std::io::Write;
mod protocol {
#[derive(Debug)] pub struct Error(pub &'static str);
pub type Result<T>=std::result::Result<T,Error>;
#[path=${JSON.stringify(source)}] mod release_messages;
pub fn vector()->zeroize::Zeroizing<Vec<u8>> { release_messages::LockReleaseMessage {bid:std::array::from_fn(|i|u8::try_from(i+1).unwrap()),adaptor:zeroize::Zeroizing::new((0u8..196).collect())}.encode().unwrap() }
}
fn main(){std::io::stdout().write_all(&protocol::vector()).unwrap();}
`,{flag:'wx',mode:0o600});
    try{execFileSync('rustc',['+1.97.1','--edition=2021','-Copt-level=3',probe,'-L','dependency='+deps,'--extern','zeroize='+library,'-o',binary],{cwd:ROOT,timeout:30000,maxBuffer:131072,stdio:['ignore','pipe','pipe']});}
    catch(error){throw new FundedGuardRefusal(processCause(error,'Rust public codec compilation'));}
    let bytes;
    try{bytes=execFileSync(binary,[],{timeout:5000,maxBuffer:1024,stdio:['ignore','pipe','pipe']});}
    catch(error){throw new FundedGuardRefusal(processCause(error,'Public codec probe'));}
    requireThat(sourceBefore.equals(await readFile(source)),'Fixed codec source changed during the check');
    return {...validateCodecVector(bytes),sourceSha256:createHash('sha256').update(sourceBefore).digest('hex'),zeroizeSha256:createHash('sha256').update(await readFile(library)).digest('hex')};
  }finally{await rm(directory,{recursive:true,force:true});}
}
function closures(){
  return [...PRIOR,...FUNDED_PRIOR].map(selector=>{
    let raw;
    try{raw=execFileSync('cargo',metadataArgs(selector),{cwd:ROOT,encoding:'utf8',timeout:30000,maxBuffer:16*1024*1024});}
    catch(error){
      if(error.code==='ENOENT')throw new FundedGuardRefusal('Cargo is unavailable');
      if(error.code==='ETIMEDOUT')throw new FundedGuardRefusal('Cargo metadata exceeded its deadline');
      if(error.code==='ENOBUFS')throw new FundedGuardRefusal('Cargo metadata exceeded the output bound');
      const stderr=String(error.stderr??'');
      const cause=/no matching package named/.test(stderr)?'Locked dependency is absent from the offline Cargo cache':
        /failed to download/.test(stderr)?'Locked crate archive is absent from the offline Cargo cache':
        /lock file.*needs to be updated|lockfile.*needs to be updated/s.test(stderr)?'Cargo.lock differs from the manifest':
        /failed to parse manifest/.test(stderr)?'Cargo manifest syntax is invalid':
        /does not have.*feature|does not contain.*feature/s.test(stderr)?'Selected prior feature is not declared':
        `Cargo metadata exited with status ${Number.isInteger(error.status)?error.status:'unknown'}`;
      throw new FundedGuardRefusal(cause);
    }
    const metadata=JSON.parse(raw),fundedExcluded=PRIOR.includes(selector);
    if(fundedExcluded)validateFeatures(metadata);else validateFollowerFeatures(metadata);
    return {selector:selector??'actual defaults',fundedExcluded,followerExcluded:true};
  });
}
export async function main(args){
  const options=new Map();
  for(let at=0;at<args.length;at++){
    const name=args[at];requireThat(['--check-features','--codec-vector','--prior-product','--product','--fixture','--f1-product','--f1-fixture','--recovery-product','--recovery-fixture','--reverse-product','--reverse-fixture','--output'].includes(name)&&!options.has(name),'Unknown or repeated guard option');
    if(name==='--check-features'||name==='--codec-vector')options.set(name,true);
    else{requireThat(at+1<args.length&&!args[at+1].startsWith('--'),'Guard option is missing a path');options.set(name,args[++at]);}
  }
  requireThat(options.has('--check-features')||options.has('--codec-vector')||['--prior-product','--product','--fixture','--f1-product','--f1-fixture','--recovery-product','--recovery-fixture','--reverse-product','--reverse-fixture'].some(v=>options.has(v)),'Select a feature or compiled artifact check');
  const result={schema:1,kind:'fundless_funded_leader_boundaries',closures:[],artifacts:[],walletExecution:false,network:false};
  if(options.has('--check-features'))result.closures=closures();
  if(options.has('--codec-vector'))result.codecVector=await codecVector();
  for(const mode of ['prior-product','product','fixture','f1-product','f1-fixture','recovery-product','recovery-fixture','reverse-product','reverse-fixture'])if(options.has('--'+mode))result.artifacts.push(await inspectArtifact(mode,options.get('--'+mode)));
  if(options.has('--output'))await writeFile(options.get('--output'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
  return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{const result=await main(process.argv.slice(2));console.log(JSON.stringify(result));}
  catch(error){
    const cause=error instanceof FundedGuardRefusal?error.message:error instanceof WebAssembly.CompileError?'WebAssembly validation failed':
      ['ENOENT','EEXIST','EACCES','EISDIR','ERR_OUT_OF_RANGE'].includes(error.code)?error.code:'Guard input or metadata decoding failed';
    console.error('Funded-leader boundary refused: '+cause);process.exitCode=1;
  }
}
