/** Fundless comparison of genuine Session facts against the existing parent validator.
 * The profile and controller here are synthetic and grant no source or budget admission. */
import assert from 'node:assert/strict';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {ordinarySessionProfile} from './ordinary-forward-session-profile.mjs';
import {validatePublicStockPlan} from './basicswap-public-stock-budget.mjs';
const h=n=>String(n).repeat(64);
export function checkOrdinaryStockFacts(facts,role,now=Math.floor(Date.now()/1000)){
 assert.ok(['forward-requester-follower','reverse-requester-leader','reverse-maker-follower'].includes(role));
 assert.equal(facts.role,role);const profile=ordinarySessionProfile(),root=fileURLToPath(new URL('../../../',import.meta.url)),client=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
 assert.ok(facts.clientSourceCommit40===client&&facts.source.sourceCommit40===profile.source&&facts.source.nativeInputsDigest32===profile.inputs
  &&facts.source.productWasmDigest32===profile.pins.productWasm&&facts.source.productGlueDigest32===profile.pins.productJavaScript&&facts.source.walletWasmDigest32===profile.pins.walletWasm,'Actual Session source differs from the admitted product');
 const reverse=role!=='forward-requester-follower',maker=role!=='reverse-maker-follower',p=facts.offer.proposal;
 const from=reverse?'wow':'ltc',to=reverse?'ltc':'wow',rates={[from]:p.fee_from,[to]:p.fee_to},amounts={ltc:facts.economicAmounts.ltcAtoms,wow:facts.economicAmounts.wowAtoms};
 const caps={LTC:String(BigInt(amounts.ltc)+1n),WOW:String(BigInt(amounts.wow)+1n)},home='/synthetic-qualification',caseId=h(1),side=maker?'Maker':'Taker';
 const selected={schema:1,kind:'ordinary-stock-owner-profile',nodeSha256:h(1),python:'/synthetic/python',pythonSha256:h(2),childSha256:h(3),makerSha256:h(4),observerSha256:h(5),helperSha256:h(6),stockPlanSha256:h(7),budgetModuleSha256:h(8),comparisonModuleSha256:h(9),campaignDirectory:'/synthetic/campaign',campaign:{campaignId:'synthetic-qualification',reviewDigest:h(8),network:'mainnet',caps},maxExposure:caps,clientSourceCommit40:facts.clientSourceCommit40,source:structuredClone(facts.source)};
 const c={case_id:caseId,review_id:h(2),source_commit:'277b46b0278f1cc76199f7e847988647a1b36e38',peer:'peer-b',engine_pid:123,valid_until:now+600,directory:path.join(home,'Library/Application Support','Smirk-stock-'+side.toLowerCase()+'-'+caseId),direction:reverse?'WowForLtc':'LtcForWow',stock_side:side,stock_role:maker?(reverse?'Follower':'Leader'):'Leader',native_role:maker?(reverse?'Leader':'Follower'):'Follower',network:'mainnet',protocol:7,
  ltc_atoms:amounts.ltc,wow_atoms:amounts.wow,ltc_fee_reserve_atoms:'1',wow_fee_reserve_atoms:'1',max_ltc_exposure_atoms:caps.LTC,max_wow_exposure_atoms:caps.WOW,ltc_address_sha256:h(3),wow_address_sha256:h(4),local_messaging_address:'SyntheticLocalMessagingAddressMarker',peer_messaging_address:'SyntheticPeerMessagingAddressMarker',ltc_fee_rate:rates.ltc,wow_fee_rate:rates.wow,max_ltc_fee_rate:rates.ltc,max_wow_fee_rate:rates.wow,offer_ttl_secs:Number(p.time_valid),lock_secs:Number(p.lock_value)};
 const sources={self_sha256:maker?selected.makerSha256:selected.childSha256,observer_path:'/synthetic/observer',observer_sha256:selected.observerSha256,helper_path:'/synthetic/helper',helper_sha256:selected.helperSha256,stock_plan_path:'/synthetic/plan',stock_plan_sha256:selected.stockPlanSha256};
 const action=maker?{operation:'accept',offer_id:facts.offer.offerId28,bid_id:facts.submittedBid?.id28}:{operation:'take',offer_id:facts.offer.offerId28};
 const controller={schema:4,sources,case:c,action},plan={schema:3,kind:'ordinary-stock-operation',controller:{path:'/synthetic/controller',sha256:h(9)},nativeFacts:{path:'/synthetic/facts',sha256:h(9)},valid_until:c.valid_until};
 const validate=value=>validatePublicStockPlan(selected,plan,controller,value,now,home);validate(facts);
 for(const alter of [v=>{v.role='invalid';},v=>{v.phase='invalid';},v=>{v.offer.proposal.amount_from='0';},v=>{v.source.productWasmDigest32=h(9);},v=>{v.relayUrls=['wss://invalid.example/?x'];},v=>{v.financialAuthority=true;},v=>{if(maker)v.submittedBid.id28='0'.repeat(56);else v.acceptedBid={id28:'1'.repeat(56),frameDigest32:h(1)};}]){
  const changed=structuredClone(facts);alter(changed);assert.throws(()=>validate(changed));
 }
 return Object.freeze({actualSessionFacts:true,parentComparisonPassed:true,mutationsRefused:true,syntheticProfile:true,financialAuthority:false});
}

/** Read only through the actual rendered public-details control. */
export async function readRenderedOrdinaryStockFacts(page){
 const details=page.getByTestId('native-ordinary-public-details');await details.waitFor({state:'visible'});
 await details.locator('summary').click();const show=page.getByTestId('native-ordinary-public-show');await show.waitFor({state:'visible'});assert.ok(await show.isEnabled());await show.click();
 const area=page.getByTestId('native-ordinary-public-json');await area.waitFor({state:'visible'});const text=await area.inputValue();
 assert.ok(typeof text==='string'&&text.length>0&&text.length<=65536,'Public details are unavailable');return JSON.parse(text);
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
