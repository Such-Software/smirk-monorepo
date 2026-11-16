/** Reviewed Mac funding composition. No signing or wallet broadcast authority. */
import { createHash } from 'node:crypto';
import { dirname, resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { financialFundingOwnerAdmissions } from './lib/controlled-funding-financial-selection.mjs';
export { financialFundingOwnerAdmissions } from './lib/controlled-funding-financial-selection.mjs';
export const FINANCIAL_PURPOSE = 'mac-alice-funding-outbox-key';
export const FUNDING_BACKEND = 'https://api.smirk.cash/api/v1';
export const ORIGINAL_CAMPAIGN = Object.freeze({campaignId:'smirk-wow-ltc-mainnet-20261018',
 reviewDigest:'07c5f2b1ddb8c7c7ca035701b048dd3d16ced7f019da0cc9ee01504f8cbdb223',network:'mainnet',
 caps:Object.freeze({LTC:'10000000',WOW:'100000000000000'})});
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && /[1-9a-f]/.test(value);
const absolute = value => typeof value === 'string' && resolve(value) === value && value.startsWith('/') && !/[\x00-\x1f\x7f]/.test(value);
export const fundingCanonical = value => Array.isArray(value) ? '['+value.map(fundingCanonical).join(',')+']'
 : value && typeof value === 'object' ? '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+fundingCanonical(value[key])).join(',')+'}' : JSON.stringify(value);
export const fundingDigest = bytes => createHash('sha256').update(bytes).digest('hex');
export class FinancialOwnerRefusal extends Error {
 constructor(cause){super('Controlled funding refused.');this.name='FinancialOwnerRefusal';this.cause=cause;}
}
export function financialOwnerFailureCause(error){
 if(error instanceof FinancialOwnerRefusal&&/^funding_[a-z0-9_]{1,80}$/.test(error.cause))return error.cause;
 if(error instanceof SyntaxError)return 'funding_public_json_invalid';
 const name=error?.constructor?.name,code=error?.code;
 if(['FundingOutboxError','MainnetBudgetError','FundingRefusal'].includes(name)&&typeof code==='string'&&/^[a-z][a-z0-9_]{0,60}$/.test(code))
  return 'funding_'+code;
 if(error instanceof Error&&/^funding_(?:memory|ssh|public_input|public_producer|runtime)_[a-z0-9_]{1,60}$/.test(error.message))return error.message;
 if(['ENOENT','EACCES','EPERM','ELOOP','ENOTDIR','EIO','EMFILE','ENOSPC','EEXIST','ERR_MODULE_NOT_FOUND'].includes(code))return 'funding_storage_'+code.toLowerCase();
 return 'funding_owner_refused_or_unknown';
}

export function fundingNeed(value,cause){if(!value)throw new FinancialOwnerRefusal(cause);}
export function selectedFinancialReview(digest, choices=financialFundingOwnerAdmissions){
 fundingNeed(Array.isArray(choices)&&Object.isFrozen(choices)&&choices.length>0&&choices.length<=3,'funding_source_closed');
 const ids=new Set();
 for(const row of choices){fundingNeed(row&&Object.isFrozen(row)&&Object.keys(row).sort().join('|')==='activationEvidenceSha256|codeSha256|reviewSha256|schema'
  &&row.schema===1&&[row.activationEvidenceSha256,row.codeSha256,row.reviewSha256].every(hex)&&!ids.has(row.reviewSha256),'funding_source_closed');ids.add(row.reviewSha256);}
 const row=choices.find(row=>row.reviewSha256===digest);fundingNeed(row,'funding_review_not_selected');return row;
}
export function validateFinancialReview(value,reviewSha256,selection,now=Date.now(),home=homedir()){
 const keys=['schema','kind','purpose','wallet','financialAuthority','reviewedAt','validUntil','maxRunMs','out','codeSha256','runtime',
  'publicReviewPath','publicReviewSha256','inputAssessmentPath','inputAssessmentSha256','backendReceiptPath','backendReceiptSha256',
  'receiveTargetsPath','receiveTargetsSha256','budgetDirectory','outboxDirectory','memoryProducerPath','memoryProducerSha256','memoryProducerManifestSha256',
  'walletDirectory','remoteSourceDirectory','remoteReviewPath','remoteReviewSha256'];
 fundingNeed(value&&Object.getPrototypeOf(value)===Object.prototype&&Object.keys(value).sort().join('|')===keys.sort().join('|'),'funding_review_fields');
 fundingNeed(value.schema===1&&value.kind==='controlled-stock-funding-financial-review'&&value.purpose===FINANCIAL_PURPOSE
  &&value.wallet==='alice'&&value.financialAuthority===false,'funding_review_scope');
 fundingNeed(Number.isSafeInteger(value.reviewedAt)&&Number.isSafeInteger(value.validUntil)&&value.reviewedAt<=now&&now<value.validUntil
  &&value.validUntil>value.reviewedAt&&value.validUntil<=value.reviewedAt+86400000
  &&Number.isSafeInteger(value.maxRunMs)&&value.maxRunMs>=1000&&value.maxRunMs<=300000,'funding_review_lifetime');
 fundingNeed([value.codeSha256,value.publicReviewSha256,value.inputAssessmentSha256,value.backendReceiptSha256,
  value.receiveTargetsSha256,value.memoryProducerSha256,value.memoryProducerManifestSha256,value.remoteReviewSha256].every(hex),'funding_review_digest');
 for(const field of ['out','publicReviewPath','inputAssessmentPath','backendReceiptPath','receiveTargetsPath','memoryProducerPath','walletDirectory'])
  fundingNeed(absolute(value[field])&&value[field].startsWith(join(home,'Build')+'/'),'funding_review_local_path');
 const durable=join(home,'Library/Application Support/Smirk-controlled-funding');
 fundingNeed(value.budgetDirectory===join(durable,'campaign-20261018')&&absolute(value.outboxDirectory)
  &&value.outboxDirectory.startsWith(durable+'/outboxes/')&&value.outboxDirectory!==value.budgetDirectory,'funding_original_budget_required');
 fundingNeed(absolute(value.remoteSourceDirectory)&&/^\/home\/jw\/src\/[A-Za-z0-9._-]+$/.test(value.remoteSourceDirectory)
  &&absolute(value.remoteReviewPath)&&value.remoteReviewPath.startsWith('/home/jw/Build/')
  &&value.runtime?.schema===1,'funding_remote_review_scope');
 if(selection)fundingNeed(Object.isFrozen(selection)&&selection.schema===1&&selection.reviewSha256===reviewSha256
  &&selection.codeSha256===value.codeSha256&&hex(selection.activationEvidenceSha256),'funding_different_selected_review');
 return value;
}
export function targetObservedAtMs(value){
 fundingNeed(Number.isSafeInteger(value)&&value>0&&value<=Math.floor(Number.MAX_SAFE_INTEGER/1000),'funding_target_observed_time');
 return value*1000; // The genuine stock inventory producer records Unix seconds.
}

export function reviewedFundingOperations(publicReview,review,assessment,receiveTargets,policySha256,now=Date.now()){
 fundingNeed(publicReview&&fundingCanonical(publicReview.policy?.campaign)===fundingCanonical(ORIGINAL_CAMPAIGN)
  &&publicReview.policy.backendUrl===FUNDING_BACKEND,'funding_original_campaign_required');
 fundingNeed(publicReview.inputAssessment?.sha256===review.inputAssessmentSha256
  &&publicReview.backendAdmission?.receiptSha256===review.backendReceiptSha256
  &&publicReview.policy.walletFingerprint===assessment.walletFingerprint
  &&hex(assessment.authenticatedPublicKeysSha256),'funding_assessment_policy_binding');
 fundingNeed(Number.isSafeInteger(publicReview.reviewedAt)&&publicReview.reviewedAt<=now&&Number.isSafeInteger(publicReview.validUntil)
  &&now<publicReview.validUntil&&publicReview.validUntil<=review.validUntil&&publicReview.validUntil<=publicReview.reviewedAt+86400000
  &&publicReview.maxRunMs===review.maxRunMs&&Number.isSafeInteger(publicReview.ltcFeeRateSatPerVb)
  &&publicReview.ltcFeeRateSatPerVb>=1&&publicReview.ltcFeeRateSatPerVb<=100,'funding_public_review_lifetime_or_fee');
 const stock=receiveTargets?.schema===1&&receiveTargets.kind==='ordinary-stock-inventory-observation'
  &&['peer-a','peer-b'].includes(receiveTargets.peer)&&hex(receiveTargets.reviewSha256)
  &&receiveTargets.case32===receiveTargets.reviewSha256&&Number.isSafeInteger(receiveTargets.enginePid)&&receiveTargets.enginePid>1
  &&receiveTargets.financialAuthority===false&&receiveTargets.custodyVerified===false&&receiveTargets.settlementConfirmation==='unknown'
  &&receiveTargets.receiveTargets&&targetObservedAtMs(receiveTargets.observedAt)<=now
  &&now-targetObservedAtMs(receiveTargets.observedAt)<86400000;
 // An independently reviewed, owner-attested address pair is a separate source of
 // destination authority; it does not assert stock inventory or wallet custody.
 const originalPair=receiveTargets?.schema===1&&receiveTargets.kind==='owner-attested-smirk-stock-recipients';
 const inversePair=receiveTargets?.schema===2&&receiveTargets.kind==='owner-attested-smirk-stock-recipients-inverse';
 const attested=(originalPair||inversePair)
  &&Object.keys(receiveTargets).sort().join('|')==='custodyVerified|financialAuthority|kind|observedAt|recipients|schema|settlementConfirmation|sourceReceiptSha256'
  &&receiveTargets.financialAuthority===false&&receiveTargets.custodyVerified===false
  &&receiveTargets.settlementConfirmation==='unknown'&&hex(receiveTargets.sourceReceiptSha256)
  &&Number.isSafeInteger(receiveTargets.observedAt)&&targetObservedAtMs(receiveTargets.observedAt)<=now
  &&now-targetObservedAtMs(receiveTargets.observedAt)<86400000
  &&receiveTargets.recipients&&Object.keys(receiveTargets.recipients).sort().join('|')==='LTC|WOW'
  &&['LTC','WOW'].every(asset=>{const r=receiveTargets.recipients[asset];return r&&Object.keys(r).sort().join('|')==='address|addressSha256|side'
   &&r.side===(originalPair?(asset==='LTC'?'smirk':'stock'):(asset==='LTC'?'stock':'smirk'))&&typeof r.address==='string'&&r.address.length>0
   &&hex(r.addressSha256)&&fundingDigest(r.address)===r.addressSha256;});
 fundingNeed(stock||attested,'funding_receive_targets_unknown');
 const rows=publicReview.policy.operations;
 fundingNeed(Array.isArray(rows)&&rows.length>0&&rows.length<=2&&(!attested||rows.length===2),'funding_operation_scope');
 const ids=new Set(),assets=new Set();
 for(const row of rows){
  const asset=row.asset?.toUpperCase(),target=receiveTargets.receiveTargets?.[asset],wallet=receiveTargets.wallets?.[asset];
  fundingNeed(['LTC','WOW'].includes(asset)&&(stock?target?.coin===asset&&target.network==='mainnet'&&wallet?.expected_seed===true
   &&target.address===row.destination&&hex(target.addressSha256)&&fundingDigest(target.address)===target.addressSha256
   :receiveTargets.recipients[asset].address===row.destination&&!assets.has(asset)),'funding_receive_target_binding');
  assets.add(asset);
  fundingNeed(row.sourceAddress===assessment[row.asset]?.sourceAddress&&row.review?.walletFingerprint===publicReview.policy.walletFingerprint
   &&row.review.backendUrl===FUNDING_BACKEND&&Number.isSafeInteger(row.review.validUntil)&&now<row.review.validUntil
   &&row.review.validUntil<=publicReview.validUntil&&typeof row.review.operationId==='string'
   &&/^[A-Za-z0-9._:-]{1,128}$/.test(row.review.operationId)&&!ids.has(row.review.operationId),'funding_operation_binding');
  ids.add(row.review.operationId);
 }
 // The owning Outbox policy validator checks exact fields, amounts, caps, addresses and review IDs.
 // The selected review binds the target-file digest to the genuine stock producer or
 // the owner-attested pair. Neither expected_seed nor attestation proves custody.
 const policyHash=policySha256(publicReview.policy);fundingNeed(hex(policyHash),'funding_policy_digest');
 return Object.freeze({policyHash,operationIds:Object.freeze([...ids])});
}

export function assertBudgetCapacity(snapshot,policy){
 fundingNeed(snapshot&&fundingCanonical(snapshot.campaign)===fundingCanonical(ORIGINAL_CAMPAIGN)
  &&Array.isArray(snapshot.reservations)&&snapshot.cumulativeReserved,'funding_budget_snapshot_unknown');
 const required={LTC:0n,WOW:0n};
 for(const row of policy.operations){
  fundingNeed(!snapshot.reservations.some(saved=>saved.intent?.intentId===row.review.operationId),'funding_operation_already_retained');
  const asset=row.asset.toUpperCase();fundingNeed(['LTC','WOW'].includes(asset),'funding_budget_asset');
  required[asset]+=BigInt(row.amountAtomic)+BigInt(row.maxSourceFeeAtomic);
 }
 for(const asset of ['LTC','WOW'])fundingNeed(BigInt(snapshot.cumulativeReserved[asset])+required[asset]<=BigInt(ORIGINAL_CAMPAIGN.caps[asset]),'funding_campaign_capacity_exceeded');
}

export function assertFundingReports(reports, operationIds, ok){
 fundingNeed(Array.isArray(reports)&&reports.length<=operationIds.length,'funding_remote_report_bound');
 for(let index=0;index<reports.length;index++){
  const row=reports[index];fundingNeed(row&&Object.keys(row).sort().join('|')==='operationId|status|txid'
   &&row.operationId===operationIds[index]&&['submitted_unconfirmed','refused_or_unknown'].includes(row.status)
   &&(row.txid===null||typeof row.txid==='string'&&/^[0-9a-f]{64}$/.test(row.txid)),'funding_remote_report_binding');
 }
 if(ok)fundingNeed(reports.length===operationIds.length&&reports.length>0
  &&reports.every(row=>row.status==='submitted_unconfirmed'&&row.txid!==null),'funding_remote_success_unknown');
}
export function assertOutboxReports(summary,policyHash,reports,operationIds){
 fundingNeed(summary?.policySha256===policyHash&&summary.settlementVerified===false
  &&Array.isArray(summary.operations),'funding_outbox_summary_unknown');
 assertFundingReports(reports,operationIds,true);
 fundingNeed(summary.operations.length===reports.length&&summary.operations.every((row,index)=>row.operationId===reports[index].operationId
  &&row.phase==='prepared'&&row.reportedOutcome==='submitted'&&row.txid===reports[index].txid),'funding_outbox_outcome_disagrees');
}
export function knownRemoteRetirement(result,expectedExecutableSha256){
 const row=result?.retirement;
 if(!row||row.schema!==1||row.kind!=='retained-funding-browser-retirement'||!Number.isSafeInteger(row.processGroup)||row.processGroup<=1
  ||expectedExecutableSha256!==undefined&&(!hex(expectedExecutableSha256)||row.executableSha256!==expectedExecutableSha256))return false;
 return ['directChildTerminal','groupAbsent','cdpDisconnected','callbackTerminal','originalProfileRetained','normalExit','terminal'].every(key=>row[key]===true)
  &&row.retirementErrors===0&&Array.isArray(row.signals)&&row.signals.length===0;
}
export function knownNoBrowserRetirement(result,outboxSummary,policyHash){
 const expected={schema:1,kind:'retained-funding-browser-not-started',browserAttempted:false,terminal:true};
 return result?.ok===false&&Array.isArray(result.reports)&&result.reports.length===0
  &&fundingCanonical(result.retirement)===fundingCanonical(expected)
  &&outboxSummary?.policySha256===policyHash&&outboxSummary.settlementVerified===false
  &&Array.isArray(outboxSummary.operations)&&outboxSummary.operations.length===0;
}

export function fixedRemoteDispatcher(outbox, policyHash, operationIds, assertCurrent, decodeRequest){
 let pending=false,revoked=false,retired=false;
 return Object.freeze({
  async dispatch(raw){
   try{
    fundingNeed(!retired&&!pending,'funding_remote_bridge_state');const request=decodeRequest(raw);
    fundingNeed(['admit','fee-plan','prepare','outcome'].includes(request?.operation),'funding_remote_operation_unknown');
    fundingNeed(operationIds.includes(request.payload?.review?.operationId)&&outbox.inspect().policySha256===policyHash,'funding_remote_operation_scope');
    if(request.operation!=='outcome'){fundingNeed(!revoked,'funding_remote_bridge_revoked');assertCurrent();}
    pending=true;
    try{
     const value=request.operation==='admit'?await outbox.admit(request.payload)
      :request.operation==='fee-plan'?await outbox.authorizeFeePlan(request.payload,request.plan)
      :request.operation==='prepare'?await outbox.prepare(request.payload):await outbox.recordOutcome(request.payload,request.outcome);
     fundingNeed(!retired&&outbox.inspect().policySha256===policyHash,'funding_remote_bridge_state');
     if(request.operation!=='outcome'){fundingNeed(!revoked,'funding_remote_bridge_revoked');assertCurrent();}
     return{ok:true,value};
    }finally{pending=false;}
   }catch(error){
    // No provider text, request payload, signed wire, key or token is exposed.
    const code=error instanceof FinancialOwnerRefusal?error.cause:
     error?.name==='FundingOutboxError'&&typeof error.code==='string'&&/^[a-z][a-z0-9_]{0,70}$/.test(error.code)?'funding_outbox_'+error.code:'funding_bridge_refused';
    return{ok:false,cause:code};
   }
  },revoke(){revoked=true;},retired(){retired=true;revoked=true;},
 });
}

const FINANCIAL_SOURCE = ['scripts/controlled-browser-stock-funding-owner.mjs','scripts/controlled-browser-stock-funding-financial.mjs',
 'scripts/controlled-browser-stock-funding-ssh.mjs','scripts/basicswap-funding-outbox.ts','scripts/fund-basicswap-from-smirk.ts',
 'scripts/lib/controlled-browser-funding-wire.ts','scripts/lib/controlled-funding-network.ts','scripts/lib/controlled-funding-assessment.ts',
 'scripts/lib/controlled-funding-owner-bindings.ts','scripts/lib/controlled-funding-storage.ts',
 'scripts/lib/controlled-funding-public-producer.mjs','scripts/lib/controlled-funding-public-producer-selection.mjs',
 'scripts/lib/existing-wallet-auth.ts','scripts/observe-demo-balances.ts','packages/core/src','packages/extension/src/popup','packages/wasm/src',
 'packages/e2e/fixtures/basicswap-mainnet-budget.mjs','packages/e2e/fixtures/controlled-funding-memory-producer.ts',
 'packages/e2e/scripts/controlled-funding-memory-producer.mjs','packages/e2e/scripts/controlled-browser-funding-runtime.mjs',
 'packages/e2e/scripts/controlled-browser-funding-addon.mjs','packages/e2e/scripts/controlled-browser-funding-inspect.mjs',
 'packages/e2e/scripts/controlled-browser-funding-browser.mjs','packages/e2e/scripts/basicswap-native-maker-session.mjs',
 'packages/e2e/scripts/basicswap-runner-diagnostics.mjs','packages/e2e/scripts/basicswap-native-firefox-focus.mjs',
 'scripts/basicswap-funded-leader-wasm.mjs','packages/e2e/scripts/basicswap-browser-builders.mjs',
 'packages/e2e/fixtures/closed-private-native-module.ts','packages/extension/native-swap-product-disabled-config.ts','packages/wasm/package.json','package.json','package-lock.json'];
export async function runFinancialFundingOwner(args){
 // A source-selected review is required before any private or operational input is read.
 const execute=args[0]==='--fund',selection=execute?selectedFinancialReview(args[4]):null;
 const support=await import('./controlled-browser-stock-funding-owner.mjs');
 const {ROOT,JS,WASM,BACKEND,git,newPublicFile}=support.fundingOwnerPublicSupport;
 const {readFundingPublicInput}=await import('../packages/e2e/scripts/controlled-browser-funding-addon.mjs');
 const {assertFundingRuntimeArguments,fundingRuntimeSnapshot}=await import('../packages/e2e/scripts/controlled-browser-funding-runtime.mjs');
 const {constants,fstatSync}=await import('node:fs'),{lstat,mkdir,realpath}=await import('node:fs/promises');
 const {execFileSync}=await import('node:child_process');
 assertFundingRuntimeArguments();
 fundingNeed(args.length===5&&['--check-funding','--fund'].includes(args[0])&&args[1]==='--review'&&args[3]==='--expect-review'
  &&absolute(args[2])&&hex(args[4]),'funding_explicit_arguments');
 fundingNeed(process.platform==='darwin'&&homedir()==='/Users/jw'&&!process.env.BW_SESSION&&!process.env.SUCH_FLEET_OPERATOR_CONTEXT,'funding_local_mac_outside_vault');
 fundingNeed(execFileSync('/bin/sh',['-c','ulimit -c'],{env:{PATH:'/usr/bin:/bin'},timeout:1000,maxBuffer:64,encoding:'utf8'}).trim()==='0','funding_core_dump_limit');
 const read=async(path,expected,maximum=262144,canonicalMode='none')=>{
  const raw=await readFundingPublicInput(path,maximum);fundingNeed(fundingDigest(raw)===expected,'funding_public_artifact_changed');
  const value=JSON.parse(raw);
  if(canonicalMode!=='none')fundingNeed(fundingCanonical(value)+(canonicalMode==='newline'?'\n':'')===raw.toString('utf8'),'funding_public_artifact_noncanonical');
  return{raw,value};
 };
 const raw=await readFundingPublicInput(args[2],262144);fundingNeed(fundingDigest(raw)===args[4],'funding_review_changed');
 const review=validateFinancialReview(JSON.parse(raw),args[4],selection);
 fundingNeed(fundingCanonical(review)+'\n'===raw.toString('utf8'),'funding_canonical_review');
 const source=await support.fundingAssessmentSource(FINANCIAL_SOURCE),runtime=await fundingRuntimeSnapshot(ROOT);
 fundingNeed(source.codeSha256===review.codeSha256&&fundingCanonical(runtime)===fundingCanonical(review.runtime),'funding_reviewed_source_or_runtime');
 const selector='scripts/lib/controlled-funding-financial-selection.mjs';
 fundingNeed(fundingDigest(await readFundingPublicInput(join(ROOT,selector),65536))===fundingDigest(git(['show',source.sourceCommit+':'+selector])),'funding_selector_changed');
 const publicRead=await read(review.publicReviewPath,review.publicReviewSha256,65536,'plain');
 const assessed=await read(review.inputAssessmentPath,review.inputAssessmentSha256,2*1024*1024,'newline');
 const {ORIGINAL_FUNDING_INSPECTION}=await import('../packages/e2e/scripts/controlled-browser-funding-inspect.mjs');
 fundingNeed(assessed.value.wallet==='alice'&&assessed.value.walletFingerprint===ORIGINAL_FUNDING_INSPECTION.walletFingerprint
  &&assessed.value.financialAuthority===false,'funding_original_alice_required');
 const targets=await read(review.receiveTargetsPath,review.receiveTargetsSha256,2*1024*1024);
 const backend=await read(review.backendReceiptPath,review.backendReceiptSha256,65536);
 const checked=Date.parse(backend.value.checked_at);
 fundingNeed(backend.value.ok===true&&backend.value.source_commit===BACKEND.source&&backend.value.build_commit===BACKEND.build
  &&backend.value.running_binary_sha256===BACKEND.binary&&backend.value.active_main_pid===true&&backend.value.health_listener_matches_main_pid===true
  &&backend.value.process_lifetime_stable===true&&backend.value.matches_installed_artifact===true&&backend.value.health?.ok===true
  &&backend.value.health.version==='0.3.2'&&backend.value.health.contract_version_present===true&&Number.isFinite(checked)
  &&checked<=Date.now()&&Date.now()-checked<86400000,'funding_backend_binding_unknown');
 const remoteRead=await read(join(dirname(args[2]),'remote-review.json'),review.remoteReviewSha256,128*1024,'newline');
 fundingNeed(remoteRead.value.publicReviewSha256===review.publicReviewSha256&&remoteRead.value.inputAssessmentSha256===review.inputAssessmentSha256
  &&remoteRead.value.validUntil<=review.validUntil&&remoteRead.value.maxRunMs===review.maxRunMs,'funding_remote_review_binding');
 const walletBytes=await readFundingPublicInput(join(review.walletDirectory,'smirk_wasm_bg.wasm'),16*1024*1024);
 fundingNeed(fundingDigest(walletBytes)===WASM&&fundingDigest(await readFundingPublicInput(join(review.walletDirectory,'smirk_wasm.js'),4*1024*1024))===JS,'funding_wallet_artifact');
 const {validateControlledFundingMemoryProducer,loadControlledFundingMemoryProducer}=await import('../packages/e2e/scripts/controlled-funding-memory-producer.mjs');
 const memoryManifest=await validateControlledFundingMemoryProducer({root:ROOT,producerPath:review.memoryProducerPath,expectedSha256:review.memoryProducerSha256,expectedManifestSha256:review.memoryProducerManifestSha256,walletDirectory:review.walletDirectory,
  provenanceContext:{purpose:FINANCIAL_PURPOSE,policySha256:fundingDigest('smirk-basicswap-funding-outbox-v1\0policy\0'+fundingCanonical(publicRead.value.policy))}});
 const producer=await loadControlledFundingMemoryProducer(memoryManifest);
 fundingNeed(typeof producer.withExistingOutboxRoot==='function','funding_memory_producer_export');
 const {startFundingRemote}=await import('./controlled-browser-stock-funding-ssh.mjs');
 fundingNeed(typeof startFundingRemote==='function','funding_ssh_owner_export');
 const {tsImport}=await import('tsx/esm/api');
 // tsImport creates a loader namespace per call. These owners must come from one
 // static graph so the actual Outbox recognizes its actual campaign Budget.
 const {FundingOutbox,fundingPolicySha256,MainnetCampaignBudget,decodeFundingBridgeRequest,createInputAssessmentGuard,preflightStorage,readPublicJson}=
  await tsImport('./lib/controlled-funding-owner-bindings.ts',import.meta.url);
 const {policyHash,operationIds}=reviewedFundingOperations(publicRead.value,review,assessed.value,targets.value,fundingPolicySha256);
 const inputGuard=createInputAssessmentGuard(assessed.value,publicRead.value,()=>fundingNeed(readPublicJson(review.inputAssessmentPath,2*1024*1024,false).sha256===review.inputAssessmentSha256,'funding_assessment_changed'));
 inputGuard.assertCurrent();preflightStorage({budgetMode:'open',budgetDirectory:review.budgetDirectory,outboxDirectory:review.outboxDirectory});
 const preflightBudget=()=>{
  const guard=MainnetCampaignBudget.open(review.budgetDirectory,publicRead.value.policy.campaign);
  try{assertBudgetCapacity(guard.snapshot(),publicRead.value.policy);}finally{guard.close();}
 };
 preflightBudget(); // Acquire/read/close outside custody, with no reservation or retained lease.
 const parent=await lstat(dirname(review.out));fundingNeed(parent.isDirectory()&&!parent.isSymbolicLink()&&parent.uid===process.getuid()
  &&(parent.mode&0o7777)===0o700&&await realpath(dirname(review.out))===dirname(review.out),'funding_output_parent');
 try{await lstat(review.out);throw new FinancialOwnerRefusal('funding_existing_output');}catch(error){if(error.code!=='ENOENT')throw error;}
 if(!execute)return{schema:1,ok:true,mode:'check',purpose:FINANCIAL_PURPOSE,sourceCommit:source.sourceCommit,reviewSha256:args[4],custodyRead:false,financialAuthority:false};
 fundingNeed(fstatSync(0).isFIFO(),'funding_private_stdin_pipe');await mkdir(review.out,{mode:0o700});
 const controller=new AbortController(),parentPid=process.ppid;
 const stop=()=>controller.abort();process.once('SIGINT',stop);process.once('SIGTERM',stop);
 const timer=setInterval(()=>{if(process.ppid!==parentPid)controller.abort();},250);
 let remote,budget,outbox,dispatcher,memoryKnown=false,remoteResult,sshRetirement,started=null,reports=[],primaryCause='none',closed=false;
 const cleanup=[];
 const cleanupFailure=(phase,error)=>cleanup.push({phase,cause:financialOwnerFailureCause(error)});
 const evidenceCurrent=()=>{
  for(const [path,digest,maximum] of [[args[2],args[4],262144],[review.publicReviewPath,review.publicReviewSha256,65536],
   [review.inputAssessmentPath,review.inputAssessmentSha256,2*1024*1024],[review.backendReceiptPath,review.backendReceiptSha256,65536],
   [review.receiveTargetsPath,review.receiveTargetsSha256,2*1024*1024],[join(dirname(args[2]),'remote-review.json'),review.remoteReviewSha256,128*1024]])
   fundingNeed(readPublicJson(path,maximum,false).sha256===digest,'funding_public_evidence_changed');
  const now=Date.now();fundingNeed(checked<=now&&now-checked<86400000&&targetObservedAtMs(targets.value.observedAt)<=now
   &&now-targetObservedAtMs(targets.value.observedAt)<86400000,'funding_public_evidence_expired');
 };
 const sourceCurrent=async()=>{fundingNeed(fundingCanonical(await support.fundingAssessmentSource(FINANCIAL_SOURCE))===fundingCanonical(source)
  &&fundingCanonical(await fundingRuntimeSnapshot(ROOT))===fundingCanonical(runtime),'funding_source_changed_after_preflight');evidenceCurrent();};
 const current=()=>{
  fundingNeed(!controller.signal.aborted&&Date.now()<review.validUntil,'funding_owner_expired_or_canceled');
  fundingNeed(started===null||performance.now()-started<review.maxRunMs,'funding_operation_deadline');
  remote?.assertCurrent();inputGuard.assertCurrent();
  evidenceCurrent();
 };
 try{
  // Real public source/runtime/SSH readiness precedes the Mac mnemonic prompt.
  remote=await startFundingRemote({review,remoteReview:remoteRead.value,sourceCommit:source.sourceCommit,signal:controller.signal});
  await sourceCurrent();current();preflightBudget();
  process.stdout.write(JSON.stringify({schema:1,kind:'controlled-stock-funding-owner-ready',mode:'funding',purpose:FINANCIAL_PURPOSE,
   sourceCommit:source.sourceCommit,reviewSha256:args[4],privateFrame:'be32-utf8-mnemonic-v1',financialAuthority:false})+'\n');
  await support.withFundingMnemonicFrame(process.stdin,remote.signal,async mnemonic=>{
   current();
   await sourceCurrent();
   await producer.withExistingOutboxRoot(mnemonic,walletBytes,{walletFingerprint:assessed.value.walletFingerprint,
    authenticatedPublicKeysSha256:assessed.value.authenticatedPublicKeysSha256,
    sourceAddresses:{ltc:assessed.value.ltc.sourceAddress,wow:assessed.value.wow.sourceAddress}},borrowKey=>{
     current();budget=MainnetCampaignBudget.open(review.budgetDirectory,publicRead.value.policy.campaign);
     assertBudgetCapacity(budget.snapshot(),publicRead.value.policy);
     // Retain this reference even if subsequent RAM-wallet cleanup refuses.
     outbox=FundingOutbox.create({directory:review.outboxDirectory,policy:publicRead.value.policy,expectedPolicySha256:policyHash,
      budget,borrowKey,assertCurrent:current,signal:remote.signal});
   });
   memoryKnown=true;mnemonic='';
  });
  fundingNeed(memoryKnown&&outbox instanceof FundingOutbox,'funding_memory_retirement_unknown');
  dispatcher=fixedRemoteDispatcher(outbox,policyHash,operationIds,current,decodeFundingBridgeRequest);
  process.stdout.write(JSON.stringify({schema:1,kind:'controlled-stock-funding-owner-progress',mode:'funding',purpose:FINANCIAL_PURPOSE,
   sourceCommit:source.sourceCommit,reviewSha256:args[4],stage:'remote-password-required',remoteReviewSha256:review.remoteReviewSha256,
   privateInputDropped:true,financialAuthority:false})+'\n');
  const end=Date.now()+40*60*1000+review.maxRunMs+120000;
  while(true){
   const value=await remote.next(end);
   if(value.kind==='controlled-stock-funding-remote-result'){remoteResult=value;break;}
   if(started===null)started=performance.now();
   const reply=await dispatcher.dispatch(value.request);await remote.reply(value.id,reply);
  }
  fundingNeed(remoteResult.sourceCommit===source.sourceCommit&&remoteResult.reviewSha256===review.remoteReviewSha256
   &&remoteResult.purpose==='original-alice-browser-stock-funding'&&remoteResult.financialAuthority===false
   &&remoteResult.settlementVerified===false&&typeof remoteResult.ok==='boolean'
   &&typeof remoteResult.cause==='string'&&(remoteResult.ok?remoteResult.cause==='none':remoteResult.cause!=='none'),'funding_remote_result_binding');
  reports=remoteResult.reports;assertFundingReports(reports,operationIds,remoteResult.ok);
  sshRetirement=await remote.retire();
  fundingNeed(sshRetirement.protocolClean===true,typeof sshRetirement.protocolCause==='string'&&/^funding_ssh_[a-z_]+$/.test(sshRetirement.protocolCause)
   ?sshRetirement.protocolCause:'funding_ssh_protocol_unknown');
  fundingNeed(sshRetirement.groupKnown===true&&sshRetirement.groupAbsent===true&&sshRetirement.directChildTerminal===true&&sshRetirement.terminal===true
   &&Array.isArray(sshRetirement.signals)&&sshRetirement.signals.length===0&&sshRetirement.exitSignal===null
   &&sshRetirement.exitCode===(remoteResult.ok?0:1)&&knownRemoteRetirement(remoteResult,remoteRead.value.chromiumSha256),'funding_remote_retirement_unknown');
  dispatcher.retired();
  if(remoteResult.ok)assertOutboxReports(outbox.inspect(),policyHash,reports,operationIds);
  else fundingNeed(false,'funding_remote_refused');
 }catch(error){
  primaryCause=financialOwnerFailureCause(error);
 }finally{
  clearInterval(timer);process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);dispatcher?.revoke();
  if(remote&&!sshRetirement){try{sshRetirement=await remote.retire();}catch(error){cleanupFailure('ssh-retirement',error);}}
  let emptyNoBrowser=false;
  try{emptyNoBrowser=knownNoBrowserRetirement(remoteResult,outbox?.inspect(),policyHash);}catch(error){cleanupFailure('outbox-inspection',error);}
  const proven=memoryKnown&&(knownRemoteRetirement(remoteResult,remoteRead.value.chromiumSha256)||emptyNoBrowser)&&sshRetirement?.protocolClean===true&&sshRetirement.groupKnown===true
   &&sshRetirement.groupAbsent===true&&sshRetirement.directChildTerminal===true&&sshRetirement.terminal===true
   &&Array.isArray(sshRetirement.signals)&&sshRetirement.signals.length===0&&sshRetirement.exitSignal===null
   &&sshRetirement.exitCode===(remoteResult.ok?0:1);
  if(proven){try{outbox?.close();budget?.close();closed=true;}catch(error){cleanupFailure('durable-close',error);}}
  // Unknown remote/private retirement retains both writer files and all original intent.
  try{await newPublicFile(join(review.out,'retirement.json'),Buffer.from(fundingCanonical({schema:1,primaryCause,cleanup,memoryProducerRetired:memoryKnown,noBrowserFinancialIntentAbsent:emptyNoBrowser,
   remote:remoteResult?.retirement??null,ssh:sshRetirement??null,durableOwnersClosed:closed,financialAuthority:false})+'\n'));}
  catch(error){cleanupFailure('retirement-receipt',error);}
 }
 let cause=primaryCause!=='none'?primaryCause:cleanup[0]?.cause??(closed?'none':'funding_retirement_unproven');
 let ok=cause==='none'&&closed;
 const artifact={schema:1,kind:'controlled-stock-funding-result',sourceCommit:source.sourceCommit,reviewSha256:args[4],
  publicReviewSha256:review.publicReviewSha256,inputAssessmentSha256:review.inputAssessmentSha256,ok,cause,reports,settlementVerified:false,financialAuthority:false};
 const bytes=Buffer.from(fundingCanonical(artifact)+'\n');let artifactWritten=false;
 try{await newPublicFile(join(review.out,'result.json'),bytes);artifactWritten=true;}catch(error){cleanupFailure('result-artifact',error);if(cause==='none')cause=financialOwnerFailureCause(error);ok=false;}
 const result={schema:1,kind:'controlled-stock-funding-owner-result',mode:'funding',purpose:FINANCIAL_PURPOSE,sourceCommit:source.sourceCommit,
  reviewSha256:args[4],ok,cause,resultPath:ok&&artifactWritten?join(review.out,'result.json'):null,resultSha256:ok&&artifactWritten?fundingDigest(bytes):null,
  financialAuthority:false,privateInputDropped:true,privateProcessExitRequired:true,reports,settlementVerified:false};
 try{await newPublicFile(join(review.out,'owner-result.json'),Buffer.from(fundingCanonical(result)+'\n'));}
 catch(error){cleanupFailure('owner-result',error);if(result.cause==='none')result.cause=financialOwnerFailureCause(error);result.ok=false;result.resultPath=null;result.resultSha256=null;}
 process.stdout.write(JSON.stringify(result)+'\n');return result;
}
