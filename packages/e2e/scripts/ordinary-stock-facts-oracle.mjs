/** Fundless comparison of genuine Session facts against the existing parent validator.
 * The profile and controller here are synthetic and grant no source or budget admission. */
import assert from 'node:assert/strict';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {ordinarySessionProfile} from './ordinary-forward-session-profile.mjs';
import {assertFixedOrdinarySessionProfile,ORDINARY_RUNNER_SESSION_PROFILE} from './ordinary-current-session-profile.mjs';
import {STOCK_REFERENCE,STOCK_REFERENCE_SHA256} from './basicswap-stock-reference.mjs';
import {validatePublicStockPlan,compareForwardFollowerClaim,reservePublicStockExposure,publicStockCanonical,publicStockCaseBinding,stockMessagingAddress} from './basicswap-public-stock-budget.mjs';
import {MainnetCampaignBudget} from '../fixtures/basicswap-mainnet-budget.mjs';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
const h=n=>String(n).repeat(64);
function stockComparisonFixture(facts,role,now,association){
 assert.ok(['forward-requester-follower','forward-maker-leader','reverse-requester-leader','reverse-maker-follower'].includes(role));
 assert.equal(facts.role,role);const profile=assertFixedOrdinarySessionProfile(association),root=fileURLToPath(new URL('../../../',import.meta.url)),client=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
 assert.ok(facts.clientSourceCommit40===client&&facts.source.sourceCommit40===profile.source&&facts.source.nativeInputsDigest32===profile.inputs
  &&facts.source.productWasmDigest32===profile.pins.productWasm&&facts.source.productGlueDigest32===profile.pins.productJavaScript&&facts.source.walletWasmDigest32===profile.pins.walletWasm,'Actual Session source differs from the admitted product');
 const reverse=role==='reverse-requester-leader'||role==='reverse-maker-follower',maker=role==='forward-requester-follower'||role==='reverse-requester-leader',p=facts.offer.proposal;
 const from=reverse?'wow':'ltc',to=reverse?'ltc':'wow',rates={[from]:p.fee_from,[to]:p.fee_to},amounts={ltc:facts.economicAmounts.ltcAtoms,wow:facts.economicAmounts.wowAtoms};
 const caps={LTC:String(BigInt(amounts.ltc)+1n),WOW:String(BigInt(amounts.wow)+1n)},home='/synthetic-qualification',caseId=h(1),side=maker?'Maker':'Taker';
 const modern=profile===ORDINARY_RUNNER_SESSION_PROFILE,reference=modern?STOCK_REFERENCE['modern-0192']:STOCK_REFERENCE['legacy-0190'];
 const selected={schema:modern?2:1,kind:'ordinary-stock-owner-profile',nodeSha256:h(1),python:'/synthetic/python',pythonSha256:h(2),childSha256:h(3),makerSha256:h(4),observerSha256:h(5),helperSha256:modern?reference.configuration.helperSha256:h(6),stockPlanSha256:h(7),budgetModuleSha256:h(8),comparisonModuleSha256:h(9),campaignDirectory:'/synthetic/campaign',campaign:{campaignId:'synthetic-qualification',reviewDigest:h(8),network:'mainnet',caps},maxExposure:caps,clientSourceCommit40:facts.clientSourceCommit40,source:structuredClone(facts.source),...(modern?{reference:{id:'modern-0192',contractSha256:STOCK_REFERENCE_SHA256,moduleSha256:h(1)}}:{})};
 const c={case_id:caseId,review_id:h(2),source_commit:reference.sourceCommit,peer:reference.peer,engine_pid:123,valid_until:now+600,directory:path.join(home,'Library/Application Support','Smirk-stock-'+side.toLowerCase()+'-'+caseId),direction:reverse?'WowForLtc':'LtcForWow',stock_side:side,stock_role:maker?(reverse?'Follower':'Leader'):(reverse?'Leader':'Follower'),native_role:maker?(reverse?'Leader':'Follower'):(reverse?'Follower':'Leader'),network:'mainnet',protocol:reference.protocol,
  ltc_atoms:amounts.ltc,wow_atoms:amounts.wow,ltc_fee_reserve_atoms:'1',wow_fee_reserve_atoms:'1',max_ltc_exposure_atoms:caps.LTC,max_wow_exposure_atoms:caps.WOW,ltc_address_sha256:h(3),wow_address_sha256:h(4),local_messaging_address:'SyntheticLocalMessagingAddressMarker',peer_messaging_address:'SyntheticPeerMessagingAddressMarker',ltc_fee_rate:rates.ltc,wow_fee_rate:rates.wow,max_ltc_fee_rate:rates.ltc,max_wow_fee_rate:rates.wow,offer_ttl_secs:Number(p.time_valid),lock_secs:Number(p.lock_value)};
 if(modern)c.peer_messaging_address=stockMessagingAddress(maker?reference.discoveryPublicKey33:facts.offer.sender33,reference);
 const sources={self_sha256:maker?selected.makerSha256:selected.childSha256,observer_path:'/synthetic/observer',observer_sha256:selected.observerSha256,helper_path:'/synthetic/helper',helper_sha256:selected.helperSha256,stock_plan_path:'/synthetic/plan',stock_plan_sha256:selected.stockPlanSha256};
 const action=maker?{operation:'accept',offer_id:facts.offer.offerId28,bid_id:facts.submittedBid?.id28}:{operation:'take',offer_id:facts.offer.offerId28};
 let observation=null;const controller={schema:modern?5:4,sources,case:c,action},plan={schema:3,kind:'ordinary-stock-operation',controller:{path:'/synthetic/controller',sha256:h(9)},nativeFacts:{path:'/synthetic/facts',sha256:h(9)},valid_until:c.valid_until};
 if(modern){const process=(pid,ppid)=>({pid,uid:1,ruid:1,ppid,started_seconds:1,started_micros:0,executable:'/synthetic/python',executable_sha256:h(1)});const row={schema:1,kind:'stock-reference-observation',case32:caseId,referenceId:'modern-0192',contractSha256:STOCK_REFERENCE_SHA256,stockPlanSha256:selected.stockPlanSha256,helperSha256:reference.configuration.helperSha256,observerSha256:selected.observerSha256,sourceCommit:reference.sourceCommit,version:reference.version,protocol:reference.protocol,peer:reference.peer,profileNode:{device:'1',inode:'2'},configurationReceiptSha256:h(1),configurationState:reference.configuration.state,configHashes:Object.fromEntries(reference.configuration.boundFiles.map(name=>[name,h(2)])),database:{version:reference.dbSchema.version,dataVersion:reference.dbSchema.dataVersion},engine:process(123,122),supervisor:process(122,1),observedAt:now,validUntil:now+600,financialAuthority:false};observation=Buffer.from(publicStockCanonical(row));controller.referenceEvidence={path:path.join(home,'Build','smirk-stock-reference-evidence',caseId+'.json'),sha256:createHash('sha256').update(observation).digest('hex')};}
 return {selected,plan,controller,home,now,observation};
}
export function checkOrdinaryStockFacts(facts,role,now=Math.floor(Date.now()/1000),association=ordinarySessionProfile()){
 const {selected,plan,controller,home,observation}=stockComparisonFixture(facts,role,now,association),maker=role==='forward-requester-follower'||role==='reverse-requester-leader';
 const validate=value=>validatePublicStockPlan(selected,plan,controller,value,now,home,observation);validate(facts);
 for(const alter of [v=>{v.role='invalid';},v=>{v.phase='invalid';},v=>{v.offer.proposal.amount_from='0';},v=>{v.source.productWasmDigest32=h(9);},v=>{v.relayUrls=['wss://invalid.example/?x'];},v=>{v.financialAuthority=true;},v=>{if(maker)v.submittedBid.id28='0'.repeat(56);else v.acceptedBid={id28:'1'.repeat(56),frameDigest32:h(1)};}]){
  const changed=structuredClone(facts);alter(changed);assert.throws(()=>validate(changed));
 }
 return Object.freeze({actualSessionFacts:true,parentComparisonPassed:true,mutationsRefused:true,syntheticProfile:true,financialAuthority:false});
}


/** Fundless, synthetic stock journal compared with both genuine rendered native reads. */
export function checkForwardClaimStockComparison(facts,claim,acceptedAt,now=Math.floor(Date.now()/1000),association=ordinarySessionProfile()){
 const {selected,plan,controller,home,observation}=stockComparisonFixture(facts,'forward-requester-follower',acceptedAt,association);
 const canonical=value=>Buffer.from(publicStockCanonical(value)),sha=bytes=>createHash('sha256').update(bytes).digest('hex');
 const review=h(8),c=controller.case,caseHash=sha(canonical(publicStockCaseBinding(controller))),decimal=(value,places)=>{const n=BigInt(value),scale=10n**BigInt(places);return String(n/scale)+'.'+String(n%scale).padStart(places,'0');};
 plan.controller.sha256=sha(canonical(controller));plan.nativeFacts.sha256=sha(canonical(facts));
 const publishBody={coin_from:3,coin_to:9,swap_type:'adaptor_sig',amt_from:decimal(c.ltc_atoms,8),amt_to:decimal(c.wow_atoms,11),amt_bid_min:decimal(c.ltc_atoms,8),addr_from:c.local_messaging_address,addr_to:c.peer_messaging_address,automation_strat_id:-1,offer_mode:'one_time',lockseconds:c.lock_secs,valid_for_seconds:c.offer_ttl_secs,fee_rate_from:decimal(c.ltc_fee_rate,8),fee_rate_to:decimal(c.wow_fee_rate,11)};
 const intent=(operation,route,body)=>({schema:1,case_sha256:caseHash,review_sha256:review,operation,path:route,body,body_sha256:sha(canonical(body)),state:'submission_may_occur'});
 const publication={schema:1,case_sha256:caseHash,operation:'publish',offer_id:controller.action.offer_id,state:'unverified_stock_acknowledgement'},acceptance={...publication,operation:'accept',bid_id:controller.action.bid_id};
 const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'smirk-synthetic-stock-'));fs.chmodSync(dir,0o700);let budget;
 try{budget=MainnetCampaignBudget.create(path.join(dir,'campaign'),selected.campaign);const publicationController={...controller,action:{operation:'publish'}};if(observation)validatePublicStockPlan(selected,{...plan,nativeFacts:null},publicationController,null,acceptedAt,home,observation);reservePublicStockExposure(budget,selected,publicationController);
 const args={selected,plan,controller,factsRaw:canonical(facts),claimRaw:canonical(claim),publishIntentRaw:canonical(intent('publish','/json/offers/new',publishBody)),publishReceiptRaw:canonical(publication),acceptIntentRaw:canonical(intent('accept','/json/bids/'+controller.action.bid_id,{accept:true})),acceptReceiptRaw:canonical(acceptance),publishReviewDigest:review,acceptReviewDigest:review,acceptedAt,now,home,budget,referenceEvidence:observation};
  const before=budget.snapshot(),result=compareForwardFollowerClaim(args);assert.deepEqual(budget.snapshot(),before);
  for(const mutation of [v=>{v.offerEventId32=h(9);},v=>{v.observation.bid.frameDigest32=h(9);},v=>{v.observation.claim.receivedAtoms='0';},v=>{v.observation.claim.chainworkVerified=true;},v=>{v.completedStockCustody=true;}]){const altered=structuredClone(claim);mutation(altered);assert.throws(()=>compareForwardFollowerClaim({...args,claimRaw:canonical(altered)}));}
  assert.deepEqual(budget.snapshot(),before);return {...result,syntheticStock:true,mutationsRefused:true};
 }finally{try{budget?.close();}finally{fs.rmSync(dir,{recursive:true,force:true});}}
}

/** Read only through the actual rendered public-details control. */
export async function readRenderedOrdinaryStockFacts(page){
 const details=page.getByTestId('native-ordinary-public-details');await details.waitFor({state:'visible'});
 await details.locator('summary').click();const show=page.getByTestId('native-ordinary-public-show');await show.waitFor({state:'visible'});assert.ok(await show.isEnabled());await show.click();
 const area=page.getByTestId('native-ordinary-public-json');await area.waitFor({state:'visible'});const text=await area.inputValue();
 assert.ok(typeof text==='string'&&text.length>0&&text.length<=65536,'Public details are unavailable');return JSON.parse(text);
}

/** Read and copy only through the rendered public-details controls. */
export async function copyRenderedOrdinaryStockFacts(page){
 const origin=new URL(page.url()).origin;await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin});
 const value=await readRenderedOrdinaryStockFacts(page),area=page.getByTestId('native-ordinary-public-json'),text=await area.inputValue();
 const copy=page.getByTestId('native-ordinary-public-copy');await copy.waitFor({state:'visible'});assert.ok(await copy.isEnabled());await copy.click();
 await page.getByText('Public swap details copied.',{exact:true}).waitFor({state:'visible'});
 assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),text,'Clipboard differs from the rendered public details');return value;
}

/** Explicit rendered read and copy of the actual Session claim observation. */
export async function readRenderedOrdinaryFollowerClaim(page){
 const origin=new URL(page.url()).origin;await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin});
 const details=page.getByTestId('native-ordinary-public-details');await details.waitFor({state:'visible'});
 await details.locator('summary').click();const show=page.getByTestId('native-ordinary-claim-show');await show.waitFor({state:'visible'});assert.ok(await show.isEnabled());await show.click();
 const area=page.getByTestId('native-ordinary-claim-json');await area.waitFor({state:'visible'});const text=await area.inputValue();
 assert.ok(typeof text==='string'&&text.length>0&&text.length<=65536,'Public claim details are unavailable');
 const copy=page.getByTestId('native-ordinary-claim-copy');await copy.waitFor({state:'visible'});await copy.click();
 await page.getByText('Litecoin receipt details copied.',{exact:true}).waitFor({state:'visible'});
 assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),text,'Clipboard differs from the rendered claim details');return JSON.parse(text);
}
