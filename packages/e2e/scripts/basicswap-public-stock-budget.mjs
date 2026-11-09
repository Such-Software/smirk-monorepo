/** Fixed ordinary stock accounting and public comparisons. No standalone execution authority. */
import {createHash,ECDH} from 'node:crypto';
import path from 'node:path';
const H=/^[0-9a-f]{64}$/, ID=/^[0-9a-f]{56}$/, U=/^(0|[1-9][0-9]{0,19})$/;
const causes=new WeakMap();
export function publicStockCause(error){return causes.get(error)??null;}
function need(ok,cause){if(!ok){const error=new Error('Ordinary stock admission refused');causes.set(error,cause);throw error;}}
function exact(row,keys){need(row&&typeof row==='object'&&!Array.isArray(row)&&[Object.prototype,null].includes(Object.getPrototypeOf(row)),'public-stock-record');const d=Object.getOwnPropertyDescriptors(row);need(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>Object.hasOwn(d,k)&&Object.hasOwn(d[k],'value')),'public-stock-fields');}
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export function publicStockCanonical(row){if(Array.isArray(row))return '['+row.map(publicStockCanonical).join(',')+']';if(row&&typeof row==='object')return '{'+Object.keys(row).sort().map(k=>JSON.stringify(k)+':'+publicStockCanonical(row[k])).join(',')+'}';return JSON.stringify(row);}
export function decodePublicStockJson(bytes){let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{need(false,'public-stock-invalid-json');}need(bytes.equals(Buffer.from(publicStockCanonical(value))),'public-stock-noncanonical-json');return value;}
const same=(a,b)=>publicStockCanonical(a)===publicStockCanonical(b);
function digest(x){need(typeof x==='string'&&H.test(x)&&/[1-9a-f]/.test(x),'public-stock-digest');return x;}
function atoms(x,positive=false){need(typeof x==='string'&&U.test(x)&&BigInt(x)<(1n<<64n)&&(!positive||BigInt(x)>0n),'public-stock-atoms');return BigInt(x);}
function fixedPath(x){need(typeof x==='string'&&path.isAbsolute(x)&&path.resolve(x)===x&&!/[\x00-\x1f\x7f]/.test(x),'public-stock-path');return x;}
function ref(x){exact(x,['path','sha256']);fixedPath(x.path);digest(x.sha256);}
function decimal(raw,places){const n=atoms(raw),scale=10n**BigInt(places);return String(n/scale)+'.'+String(n%scale).padStart(places,'0');}
export function publicStockCell(controller){
 const c=controller.case,a=controller.action;
 need(controller.schema===4&&c.network==='mainnet'&&c.protocol===7,'public-stock-schema');
 const rows=[['LtcForWow','Maker','Leader','Follower','forward-requester-follower'],['WowForLtc','Maker','Follower','Leader','reverse-requester-leader'],['WowForLtc','Taker','Leader','Follower','reverse-maker-follower']];
 const row=rows.find(([direction,side,stock,native])=>c.direction===direction&&c.stock_side===side&&c.stock_role===stock&&c.native_role===native);
 need(row,'public-stock-cell');need(c.stock_side==='Maker'?['publish','accept'].includes(a.operation):a.operation==='take','public-stock-action');
 return {role:row[4],reverse:c.direction==='WowForLtc',operation:a.operation};
}
/** A source profile is explicit, reusable scope; runtime plan bytes are separately reviewed. */
export function validatePublicStockPlan(selected,plan,controller,facts,now,home){
 exact(selected,['schema','kind','nodeSha256','python','pythonSha256','childSha256','makerSha256','observerSha256','helperSha256','stockPlanSha256','budgetModuleSha256','comparisonModuleSha256','campaignDirectory','campaign','maxExposure','clientSourceCommit40','source',...(Object.hasOwn(selected,'retirementSha256')?['retirementSha256']:[])]);
 need(selected.schema===1&&selected.kind==='ordinary-stock-owner-profile','public-stock-profile');
 for(const key of ['nodeSha256','pythonSha256','childSha256','makerSha256','observerSha256','helperSha256','stockPlanSha256','budgetModuleSha256','comparisonModuleSha256'])digest(selected[key]);fixedPath(selected.python);fixedPath(selected.campaignDirectory);
 need(/^[0-9a-f]{40}$/.test(selected.clientSourceCommit40)&&/[1-9a-f]/.test(selected.clientSourceCommit40),'public-stock-client-source');
 exact(selected.source,['algorithmId','sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32']);
 need(selected.source.algorithmId==='BasicSwap/LTC-WOW/leader-settlement/v1'&&typeof selected.source.sourceCommit40==='string'&&/^[0-9a-f]{40}$/.test(selected.source.sourceCommit40)&&/[1-9a-f]/.test(selected.source.sourceCommit40),'public-stock-native-artifact-source');
 for(const key of ['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'])digest(selected.source[key]);
 exact(selected.maxExposure,['LTC','WOW']);for(const asset of ['LTC','WOW'])atoms(selected.maxExposure[asset],true);
 exact(plan,['schema','kind','controller','nativeFacts','valid_until',...(Object.hasOwn(plan,'retired')?['retired']:[])]);
 need(Object.hasOwn(plan,'retired')===Object.hasOwn(selected,'retirementSha256'),'public-stock-retirement-profile-required');
 if(Object.hasOwn(selected,'retirementSha256'))digest(selected.retirementSha256);
 if(Object.hasOwn(plan,'retired')){exact(plan.retired,['source','prior']);ref(plan.retired.source);digest(selected.retirementSha256);need(plan.retired.source.sha256===selected.retirementSha256,'public-stock-retirement-source');need(Array.isArray(plan.retired.prior)&&plan.retired.prior.length<=8,'public-stock-retired-case-bound');for(const old of plan.retired.prior){exact(old,['controller','envelope','journal_node','files']);ref(old.controller);ref(old.envelope);exact(old.journal_node,['device','inode']);need(Object.values(old.journal_node).every(x=>typeof x==='string'&&/^[1-9][0-9]{0,23}$/.test(x)),'public-stock-retired-node');exact(old.files,['binding.json','publish.intent.json','publish.receipt.json','runtime-owner.json',...(Object.hasOwn(old.files,'publish.custody.json')?['publish.custody.json']:[])]);for(const value of Object.values(old.files))digest(value);}}
 need(plan.schema===3&&plan.kind==='ordinary-stock-operation','public-stock-plan');ref(plan.controller);if(plan.nativeFacts!==null)ref(plan.nativeFacts);
 exact(controller,['schema','sources','case','action']);const c=controller.case;
 exact(c,['case_id','review_id','source_commit','peer','engine_pid','valid_until','directory','local_messaging_address','peer_messaging_address','ltc_atoms','wow_atoms','ltc_fee_reserve_atoms','max_ltc_fee_rate','max_wow_fee_rate','ltc_fee_rate','wow_fee_rate','offer_ttl_secs','lock_secs','ltc_address_sha256','wow_address_sha256','direction','stock_side','stock_role','native_role','network','protocol','wow_fee_reserve_atoms','max_ltc_exposure_atoms','max_wow_exposure_atoms']);
 const cell=publicStockCell(controller);
 for(const [key,min,max]of [['engine_pid',2,2147483647],['offer_ttl_secs',600,86400],['lock_secs',7200,345600]])need(Number.isSafeInteger(c[key])&&c[key]>=min&&c[key]<=max,'public-stock-case-bounds');
 for(const coin of ['ltc','wow'])need(atoms(c[coin+'_fee_rate'],true)<=atoms(c['max_'+coin+'_fee_rate'],true),'public-stock-fee-rate');
 for(const key of ['local_messaging_address','peer_messaging_address'])need(typeof c[key]==='string'&&/^[A-Za-z0-9]{26,128}$/.test(c[key]),'public-stock-messaging-address');
 need(c.local_messaging_address!==c.peer_messaging_address,'public-stock-distinct-messaging-address');
 need(Number.isSafeInteger(now)&&Number.isSafeInteger(plan.valid_until)&&plan.valid_until>now&&plan.valid_until<=now+86400&&c.valid_until===plan.valid_until,'public-stock-admission-window');
 digest(c.case_id);digest(c.review_id);need(c.source_commit==='277b46b0278f1cc76199f7e847988647a1b36e38'&&c.peer==='peer-b'&&Number.isSafeInteger(c.engine_pid)&&c.engine_pid>1,'public-stock-engine');
 need(c.directory===path.join(home,'Library/Application Support','Smirk-stock-'+c.stock_side.toLowerCase()+'-'+c.case_id),'public-stock-journal');
 const s=controller.sources;exact(s,['self_sha256','observer_path','observer_sha256','helper_path','helper_sha256','stock_plan_path','stock_plan_sha256']);
 need(s.self_sha256===selected[c.stock_side==='Maker'?'makerSha256':'childSha256']&&s.observer_sha256===selected.observerSha256&&s.helper_sha256===selected.helperSha256&&s.stock_plan_sha256===selected.stockPlanSha256,'public-stock-runtime-source');
 for(const asset of ['LTC','WOW']){const coin=asset.toLowerCase();digest(c[coin+'_address_sha256']);const cap=atoms(c['max_'+coin+'_exposure_atoms'],true);need(cap<=atoms(selected.maxExposure[asset],true)&&atoms(c[coin+'_atoms'],true)+atoms(c[coin+'_fee_reserve_atoms'])<=cap,'public-stock-exposure');}
 if(cell.operation==='publish'){exact(controller.action,['operation']);need(plan.nativeFacts===null&&facts===null,'public-stock-publish-is-pre-native');return cell;}
 need(plan.nativeFacts!==null&&facts!==null,'public-stock-native-facts-required');
 exact(facts,['schema','kind','role','direction','offer','phase','economicAmounts','submittedBid','acceptedBid','walletFingerprint','backendIdentity32','relayUrls','source','clientSourceCommit40','financialAuthority','stockReceiptVerified']);
 need(facts.phase===(cell.operation==='accept'?'awaiting-accept':'awaiting-connect'),'public-stock-native-phase');
 need(facts.schema===1&&facts.kind==='native-ordinary-stock-case'&&facts.role===cell.role&&facts.direction===c.direction&&facts.financialAuthority===false&&facts.stockReceiptVerified===false,'public-stock-native-role');
 need(facts.clientSourceCommit40===selected.clientSourceCommit40&&same(facts.source,selected.source),'public-stock-native-source');
 digest(facts.backendIdentity32);need(typeof facts.walletFingerprint==='string'&&/^[0-9a-f]{64}$/.test(facts.walletFingerprint),'public-stock-native-wallet');
 need(Array.isArray(facts.relayUrls)&&facts.relayUrls.length>0&&facts.relayUrls.length<=3&&new Set(facts.relayUrls).size===facts.relayUrls.length,'public-stock-relays');
 for(const value of facts.relayUrls){need(typeof value==='string'&&value.length<=2048&&!value.includes('?')&&!value.includes('#'),'public-stock-relays');let url;try{url=new URL(value);}catch{need(false,'public-stock-relays');}
  need(url.href===value&&!url.username&&!url.password&&!url.search&&!url.hash&&(url.protocol==='wss:'||url.protocol==='ws:'&&['127.0.0.1','[::1]'].includes(url.hostname)),'public-stock-relays');}
 exact(facts.economicAmounts,['ltcAtoms','wowAtoms']);need(facts.economicAmounts.ltcAtoms===c.ltc_atoms&&facts.economicAmounts.wowAtoms===c.wow_atoms,'public-stock-native-amounts');
 const o=facts.offer;exact(o,['schema','kind','digest32','eventId32','offerId28','sender33','route32','validUntil','proposal']);digest(o.digest32);digest(o.eventId32);digest(o.route32);
 need(typeof o.sender33==='string'&&/^(02|03)[0-9a-f]{64}$/.test(o.sender33),'public-stock-native-sender');
 try{need(ECDH.convertKey(Buffer.from(o.sender33,'hex'),'secp256k1',undefined,undefined,'compressed').toString('hex')===o.sender33,'public-stock-native-sender');}catch{need(false,'public-stock-native-sender');}
 need(o.schema===1&&o.kind==='offer'&&ID.test(o.offerId28)&&/[1-9a-f]/.test(o.offerId28)&&o.offerId28===controller.action.offer_id&&atoms(o.validUntil,true)>BigInt(now),'public-stock-native-offer');
 const p=o.proposal,from=cell.reverse?'wow':'ltc',to=cell.reverse?'ltc':'wow';
 exact(p,['protocol_version','coin_from','coin_to','amount_from','amount_to','min_bid_amount','time_valid','lock_type','lock_value','swap_type','fee_from','fee_to','message_nets']);
 need(p.protocol_version==='7'&&p.coin_from===(cell.reverse?'9':'3')&&p.coin_to===(cell.reverse?'3':'9')&&p.amount_from===c[from+'_atoms']&&p.amount_to===c[to+'_atoms']&&p.min_bid_amount===p.amount_from&&p.lock_type==='2'&&p.lock_value===String(c.lock_secs)&&p.swap_type==='5'&&p.message_nets==='nostr'&&p.fee_from===c[from+'_fee_rate']&&p.fee_to===c[to+'_fee_rate']&&atoms(p.time_valid,true)>=600n&&atoms(p.time_valid,true)<=BigInt(c.offer_ttl_secs),'public-stock-native-terms');
 if(cell.operation==='accept'){exact(controller.action,['operation','offer_id','bid_id']);const b=facts.submittedBid;exact(b,['id28','eventId32','frameDigest32']);digest(b.eventId32);digest(b.frameDigest32);need(ID.test(b.id28)&&b.id28===controller.action.bid_id&&facts.acceptedBid===null,'public-stock-submitted-bid');}
 else{exact(controller.action,['operation','offer_id']);need(facts.submittedBid===null&&facts.acceptedBid===null,'public-stock-maker-already-accepted');}
 return cell;
}
/** Reservations charge the entire reviewed wallet envelope, not an asserted transaction fee. */
export function reservePublicStockExposure(budget,selected,controller,pending=null,retainedSnapshot=null){
 const c=controller.case,cell=publicStockCell(controller),snapshot=budget.snapshot();need(same(snapshot.campaign,selected.campaign),'public-stock-campaign');
 const rows=['LTC','WOW'].map(asset=>({intentId:'stock-'+c.case_id+'-'+asset,caseId:c.case_id,asset,amount:c['max_'+asset.toLowerCase()+'_exposure_atoms'],maxSourceFee:'0',sourceWalletScope:asset+':'+c[asset.toLowerCase()+'_address_sha256'],backend:'stock:'+selected.stockPlanSha256,targetIdentity:'stock-case:'+c.case_id}));
 if(pending!==null){exact(pending,['retired','prior','offerIds']);need(Array.isArray(pending.offerIds)&&pending.offerIds.length===pending.prior.length&&new Set(pending.offerIds).size===pending.offerIds.length&&pending.offerIds.every(x=>typeof x==='string'&&ID.test(x)&&/[1-9a-f]/.test(x)),'public-stock-retired-offer-binding');need(Array.isArray(pending.retired?.prior)&&pending.retired.prior.length===pending.prior.length,'public-stock-retired-inputs');}
 const prior=pending?.prior??[];need(Array.isArray(prior)&&prior.length<=8&&new Set(prior.map(x=>x.case.case_id)).size===prior.length,'public-stock-retired-case-bound');
 for(const old of prior){exact(old,['schema','sources','case','action']);need(old.case&&old.sources&&old.action,'public-stock-retired-record');need(old.schema===4&&old.case.stock_side==='Maker'&&old.action.operation==='publish'&&old.case.case_id!==c.case_id&&old.sources.stock_plan_sha256===selected.stockPlanSha256&&['ltc','wow'].every(coin=>old.case[coin+'_address_sha256']===c[coin+'_address_sha256']),'public-stock-retired-scope');const oldRows=snapshot.reservations.filter(r=>r.intent.caseId===old.case.case_id);need(oldRows.length===2&&['LTC','WOW'].every(asset=>oldRows.some(r=>r.reportedTransactionId===null&&same(r.intent,{intentId:'stock-'+old.case.case_id+'-'+asset,caseId:old.case.case_id,asset,amount:old.case['max_'+asset.toLowerCase()+'_exposure_atoms'],maxSourceFee:'0',sourceWalletScope:asset+':'+old.case[asset.toLowerCase()+'_address_sha256'],backend:'stock:'+selected.stockPlanSha256,targetIdentity:'stock-case:'+old.case.case_id}))),'public-stock-retired-reservations');}
 const own=snapshot.reservations.filter(r=>r.intent.caseId===c.case_id);
 for(const row of snapshot.reservations){need(row.intent.caseId===c.case_id||prior.some(x=>x.case.case_id===row.intent.caseId)||(!rows.some(x=>x.sourceWalletScope===row.intent.sourceWalletScope)&&row.intent.backend!==rows[0].backend),'public-stock-custody-reconciliation-required');}
 if(retainedSnapshot!==null)need(same(snapshot,retainedSnapshot),'public-stock-resume-snapshot-changed');
 if(cell.operation==='accept'||retainedSnapshot!==null){need(own.length===2&&rows.every(x=>own.some(y=>same(x,y.intent)&&y.reportedTransactionId===null)),'public-stock-original-exposure-required');}
 else{need(own.length===0,'public-stock-case-already-reserved');for(const asset of ['LTC','WOW'])need(atoms(snapshot.cumulativeReserved[asset])+atoms(rows.find(x=>x.asset===asset).amount)<=atoms(selected.campaign.caps[asset]),'public-stock-campaign-cap');for(const row of rows)need(budget.reserve(row).status==='reserved','public-stock-fresh-reservation-required');}
 return Object.freeze({case32:c.case_id,rows:Object.freeze(rows),snapshot:budget.snapshot(),pendingCustody:Object.freeze(prior.map(x=>x.case.case_id).sort()),retiredOfferIds:Object.freeze([...(pending?.offerIds??[])].sort()),retainedDigest32:prior.length?hash(Buffer.from(publicStockCanonical(pending.retired))):null});
}
export function checkPublicStockExposure(budget,captured){const snapshot=budget.snapshot();need(same(snapshot,captured.snapshot),'public-stock-budget-changed');}
export function verifyPublicStockIntent(raw,controller,reviewDigest){
 const c=controller.case,cell=publicStockCell(controller),v=decodePublicStockJson(raw);
 const base=cell.operation==='take'?['schema','case_id','review_sha256','operation','path','body','body_sha256','state']:['schema','case_sha256','review_sha256','operation','path','body','body_sha256','state'];exact(v,base);
 need(v.schema===1&&v.operation===cell.operation&&v.review_sha256===reviewDigest&&v.state==='submission_may_occur'&&hash(Buffer.from(publicStockCanonical(v.body)))===v.body_sha256,'public-stock-durable-intent');
 need(cell.operation==='take'?v.case_id===c.case_id:v.case_sha256===hash(Buffer.from(publicStockCanonical({case:c,sources:controller.sources}))),'public-stock-intent-case');
 const from=cell.reverse?'wow':'ltc',to=cell.reverse?'ltc':'wow',fp=cell.reverse?11:8,tp=cell.reverse?8:11;
 let expected;
 if(cell.operation==='accept'){need(v.path==='/json/bids/'+controller.action.bid_id,'public-stock-accept-path');expected={accept:true};}
 else {const ttl=v.body?.valid_for_seconds;need(Number.isSafeInteger(ttl)&&ttl>=600&&ttl<=c.offer_ttl_secs,'public-stock-intent-ttl');
  if(cell.operation==='take'){need(v.path==='/json/bids/new','public-stock-take-path');expected={offer_id:controller.action.offer_id,addr_from:c.local_messaging_address,amount_from:decimal(c[from+'_atoms'],fp),amount_to:decimal(c[to+'_atoms'],tp),valid_for_seconds:ttl};}
  else {need(v.path==='/json/offers/new','public-stock-publish-path');expected={coin_from:cell.reverse?9:3,coin_to:cell.reverse?3:9,swap_type:'adaptor_sig',amt_from:decimal(c[from+'_atoms'],fp),amt_to:decimal(c[to+'_atoms'],tp),amt_bid_min:decimal(c[from+'_atoms'],fp),addr_from:c.local_messaging_address,addr_to:c.peer_messaging_address,automation_strat_id:-1,offer_mode:'one_time',lockseconds:c.lock_secs,valid_for_seconds:ttl,fee_rate_from:decimal(c[from+'_fee_rate'],fp),fee_rate_to:decimal(c[to+'_fee_rate'],tp)};}}
 need(same(v.body,expected),'public-stock-intent-terms');return v;
}

/** The private parent uses this only on its authenticated child's pre-post frame.
 * A parsed receipt is data, never a standalone clearance capability. */
export function verifyPublicStockCustodyProof(raw,runtimeRaw,captured,controller){
 const v=decodePublicStockJson(raw),runtime=decodePublicStockJson(runtimeRaw);
 exact(v,['schema','kind','case_id','operation','retained_sha256','runtime_sha256','retired_case_ids','retired_offer_ids','financial_authority','reservations_released']);
 need(captured.pendingCustody.length>0&&v.schema===1&&v.kind==='ordinary-stock-unsigned-custody'&&v.case_id===controller.case.case_id&&v.operation===controller.action.operation&&v.retained_sha256===captured.retainedDigest32&&v.runtime_sha256===hash(runtimeRaw)&&same(v.retired_case_ids,captured.pendingCustody)&&same(v.retired_offer_ids,captured.retiredOfferIds)&&v.financial_authority===false&&v.reservations_released===false,'public-stock-custody-proof-binding');
 need(Array.isArray(v.retired_offer_ids)&&v.retired_offer_ids.length===captured.pendingCustody.length&&new Set(v.retired_offer_ids).size===v.retired_offer_ids.length&&v.retired_offer_ids.every(x=>typeof x==='string'&&ID.test(x)),'public-stock-retired-offers');
 exact(runtime,['schema','kind','case_id','case_sha256','engine','supervisor','groups','profile_node','stock_plan_sha256']);
 need(runtime.schema===1&&runtime.kind==='ordinary-stock-runtime-owner'&&runtime.case_id===controller.case.case_id&&runtime.case_sha256===hash(Buffer.from(publicStockCanonical({case:controller.case,sources:controller.sources})))&&runtime.engine?.pid===controller.case.engine_pid&&runtime.engine?.ppid===runtime.supervisor?.pid&&runtime.stock_plan_sha256===controller.sources.stock_plan_sha256,'public-stock-current-runtime-proof');
 return Object.freeze({case32:controller.case.case_id,financialAuthority:false,reservationsReleased:false});
}


/** Read-only scope is separate from financial admission and needs no wallet facts yet. */
export function validatePublicStockInventory(selected,plan,now){
 const disclosed=Boolean(selected&&typeof selected==='object'&&Object.hasOwn(selected,'receiveTargets')),primary=Boolean(selected&&typeof selected==='object'&&Object.hasOwn(selected,'wowPrimaryTarget'));
 exact(selected,['schema','kind','notAfter','nodeSha256','python','pythonSha256','childSha256','makerSha256','observerSha256','helperSha256','stockPlanSha256','budgetModuleSha256','comparisonModuleSha256','campaignDirectory','campaign',...(disclosed?['receiveTargets']:[]),...(primary?['wowPrimaryTarget']:[])]);
 need(!disclosed||selected.receiveTargets==='existing-ltc-wow-mainnet','public-stock-target-disclosure-unavailable');
 need(!primary||selected.wowPrimaryTarget==='existing-wow-mainnet-primary-v1','public-stock-primary-disclosure-unavailable');
 need(selected.schema===1&&selected.kind==='ordinary-stock-inventory-profile'&&Number.isSafeInteger(selected.notAfter)&&selected.notAfter>now,'public-stock-inventory-profile');
 for(const key of ['nodeSha256','pythonSha256','childSha256','makerSha256','observerSha256','helperSha256','stockPlanSha256','budgetModuleSha256','comparisonModuleSha256'])digest(selected[key]);
 fixedPath(selected.python);fixedPath(selected.campaignDirectory);
 const targets=Boolean(plan&&typeof plan==='object'&&Object.hasOwn(plan,'expectedReceiveAddressSha256')),requestPrimary=Boolean(plan&&typeof plan==='object'&&Object.hasOwn(plan,'includeWowPrimary'));
 exact(plan,['schema','kind','sources','peer','engine_pid','valid_until',...(targets?['expectedReceiveAddressSha256']:[]),...(requestPrimary?['includeWowPrimary']:[])]);
 need(!targets||disclosed,'public-stock-target-disclosure-unavailable');
 need(!requestPrimary||primary&&plan.includeWowPrimary===true,'public-stock-primary-disclosure-unavailable');
 if(targets){exact(plan.expectedReceiveAddressSha256,['LTC','WOW']);for(const coin of ['LTC','WOW'])digest(plan.expectedReceiveAddressSha256[coin]);}
 need(plan.schema===3&&plan.kind==='ordinary-stock-inventory'&&['peer-a','peer-b'].includes(plan.peer),'public-stock-inventory-plan');
 need(Number.isSafeInteger(plan.engine_pid)&&plan.engine_pid>1&&plan.engine_pid<2147483648&&Number.isSafeInteger(now)&&Number.isSafeInteger(plan.valid_until)&&plan.valid_until>now&&plan.valid_until<=now+86400&&plan.valid_until<=selected.notAfter,'public-stock-inventory-bounds');
 exact(plan.sources,['self_sha256','observer_path','observer_sha256','helper_path','helper_sha256','stock_plan_path','stock_plan_sha256']);
 need(plan.sources.self_sha256===selected.childSha256,'public-stock-inventory-child');
 for(const [name,key]of [['observer','observerSha256'],['helper','helperSha256'],['stock_plan','stockPlanSha256']]){fixedPath(plan.sources[name+'_path']);need(plan.sources[name+'_sha256']===selected[key],'public-stock-inventory-source');}
 return Object.freeze({financialAuthority:false});
}
/** A separately selected, read-only stock credit observation. Input facts are
 * comparison data, not a native Session or financial authority. */
export function validatePublicStockCredit(selected,plan,now){
 exact(selected,['inventory','original','creditSource','retirement','worker','support','mainAddressSha256','depositAddressSha256']);
 need(selected.original&&same(selected.original.campaign,selected.inventory.campaign)&&selected.original.stockPlanSha256===selected.inventory.stockPlanSha256,'public-stock-credit-campaign');
 for(const key of ['creditSource','retirement','worker'])ref(selected[key]);
 exact(selected.support,['lifecycle','observer','cached_reader','http_reader']);for(const value of Object.values(selected.support))ref(value);
 digest(selected.mainAddressSha256);digest(selected.depositAddressSha256);
 need(!Object.hasOwn(selected.inventory,'receiveTargets')&&!Object.hasOwn(selected.inventory,'wowPrimaryTarget'),'public-stock-credit-target-disclosure');
 exact(plan,['schema','kind','sources','peer','engine_pid','valid_until','candidate','evidence']);
 exact(plan.evidence,['acceptPlan','publishReview','publishIntent','publishReceipt','acceptIntent','acceptReceipt','claim','acceptedAt']);
 for(const key of ['acceptPlan','publishReview','publishIntent','publishReceipt','acceptIntent','acceptReceipt','claim'])ref(plan.evidence[key]);
 need(Number.isSafeInteger(plan.evidence.acceptedAt)&&plan.evidence.acceptedAt>0&&plan.evidence.acceptedAt<=now,'public-stock-credit-case');
 const {candidate,evidence,...inventory}=plan;validatePublicStockInventory(selected.inventory,{...inventory,kind:'ordinary-stock-inventory'},now);
 need(plan.kind==='ordinary-stock-credit'&&plan.peer==='peer-b','public-stock-credit-plan');
 exact(candidate,['case32','offerId28','bidId28','native','ltcAtoms','wowAtoms','maxSweepFeeAtoms']);digest(candidate.case32);
 need(ID.test(candidate.offerId28)&&/[1-9a-f]/.test(candidate.offerId28)&&ID.test(candidate.bidId28)&&/[1-9a-f]/.test(candidate.bidId28),'public-stock-credit-case');
 for(const key of ['ltcAtoms','wowAtoms'])atoms(candidate[key],true);atoms(candidate.maxSweepFeeAtoms);
 const native=candidate.native;exact(native,['role','direction','offerId28','bidId28','session32','depositTransaction32','depositWireDigest32']);
 need(native.role==='forward-requester-follower'&&native.direction==='LtcForWow'&&native.offerId28===candidate.offerId28&&native.bidId28===candidate.bidId28,'public-stock-credit-case');
 for(const key of ['session32','depositTransaction32','depositWireDigest32'])digest(native[key]);
 for(const [name,prefix] of [['lifecycle','helper'],['observer','observer']])need(selected.support[name].path===plan.sources[prefix+'_path']&&selected.support[name].sha256===plan.sources[prefix+'_sha256'],'public-stock-credit-source');
 return Object.freeze({financialAuthority:false,nativeCausalityVerified:false});
}
export function verifyPublicStockCreditResult(message,plan,reviewDigest,selected,startedAtMs,nowMs){
 exact(message,['schema','phase','case32','reviewSha256','receipt']);
 need(message.schema===1&&message.phase==='credit'&&message.case32===reviewDigest&&message.reviewSha256===reviewDigest,'public-stock-credit-result');
 need(Number.isSafeInteger(startedAtMs)&&Number.isSafeInteger(nowMs)&&nowMs>=startedAtMs&&nowMs-startedAtMs<30000&&nowMs<plan.valid_until*1000,'public-stock-credit-time');
 const r=message.receipt,c=plan.candidate;
 exact(r,['schema','session32','transaction32','wireDigest32','recipientAddressSha256','receivedAtoms','feeAtoms','principalAtoms','outputs','inclusionHeight','tipHeight','tipHash32','confirmations','recipientOwnershipVerified','ownedAmountCommitmentsVerified','nonOwnedOutputAmountsVerified','unownedOutputCount','wireDigestMatched','canonicalTransactionHashVerified','chainTrust','chainworkVerified','financialAuthority','kind','case32','offerId28','bidId28','daemonWireDigestMatched','stockGraphDataMatched','stockOwnerVerified','nativeCausalityVerified','stockCustodyVerified','settlementVerified']);
 need(Array.isArray(r.outputs)&&r.outputs.length>=1&&r.outputs.length<=2,'public-stock-credit-result');
 for(const output of r.outputs){exact(output,['index','publicKey32','amountAtoms']);need(Number.isSafeInteger(output.index)&&output.index>=0&&output.index<=1,'public-stock-credit-result');digest(output.publicKey32);atoms(output.amountAtoms);}
 need(Number.isSafeInteger(r.inclusionHeight)&&Number.isSafeInteger(r.tipHeight)&&r.inclusionHeight>=1&&r.tipHeight>=r.inclusionHeight&&r.confirmations===r.tipHeight-r.inclusionHeight+1&&Number.isSafeInteger(r.unownedOutputCount)&&r.unownedOutputCount>=0&&r.unownedOutputCount<=1&&r.outputs.length+r.unownedOutputCount===2&&new Set(r.outputs.map(x=>x.index)).size===r.outputs.length&&new Set(r.outputs.map(x=>x.publicKey32)).size===r.outputs.length&&r.outputs.reduce((sum,x)=>sum+atoms(x.amountAtoms),0n)===atoms(r.receivedAtoms,true),'public-stock-credit-result');
 need(r.schema===1&&r.kind==='stock-leader-wow-recipient-comparison'&&r.case32===c.case32&&r.offerId28===c.offerId28&&r.bidId28===c.bidId28&&r.session32===c.native.session32&&r.recipientAddressSha256===selected.mainAddressSha256,'public-stock-credit-result');
 for(const k of ['financialAuthority','chainworkVerified','nonOwnedOutputAmountsVerified','stockOwnerVerified','nativeCausalityVerified','stockCustodyVerified','settlementVerified'])need(r[k]===false,'public-stock-credit-authority');
 for(const k of ['recipientOwnershipVerified','ownedAmountCommitmentsVerified','wireDigestMatched','canonicalTransactionHashVerified','daemonWireDigestMatched','stockGraphDataMatched'])need(r[k]===true,'public-stock-credit-result');
 for(const k of ['transaction32','wireDigest32','tipHash32'])digest(r[k]);
 need(r.chainTrust==='selected-backend-daemon'&&Number.isSafeInteger(r.confirmations)&&r.confirmations>=10&&r.principalAtoms===c.wowAtoms&&atoms(r.receivedAtoms,true)+atoms(r.feeAtoms)===atoms(c.wowAtoms,true)&&atoms(r.feeAtoms)<=atoms(c.maxSweepFeeAtoms),'public-stock-credit-result');
 return Object.freeze({...r,financialAuthority:false,nativeCausalityVerified:false,stockCustodyVerified:false,settlementVerified:false});
}
export function verifyPublicStockInventoryResult(value,review,digest32,relays,startedAtMs,nowMs){
 exact(value,['schema','phase','case32','reviewSha256','peer','enginePid','observedAt','summary','networks','wallets','financialAuthority','settlementConfirmation','custodyVerified',...(Object.hasOwn(review,'expectedReceiveAddressSha256')?['receiveTargets']:[]),...(Object.hasOwn(review,'includeWowPrimary')?['wowPrimary']:[])]);
 need(value.schema===1&&value.phase==='inventory'&&value.case32===digest32&&value.reviewSha256===digest32&&value.peer===review.peer&&value.enginePid===review.engine_pid&&value.financialAuthority===false&&value.settlementConfirmation==='unknown'&&value.custodyVerified===false,'public-stock-inventory-result');
 const uint=x=>Number.isSafeInteger(x)&&x>=0;
 need(uint(startedAtMs)&&uint(nowMs)&&nowMs>=startedAtMs&&nowMs-startedAtMs<30000&&nowMs<review.valid_until*1000
  &&uint(value.observedAt)&&value.observedAt>=Math.floor(startedAtMs/1000)&&value.observedAt<=Math.floor(nowMs/1000)&&nowMs-value.observedAt*1000<30000,'public-stock-inventory-observation-time');
 const counters=['num_swapping','num_network_offers','num_sent_offers','num_sent_active_offers','num_recv_bids','num_sent_bids','num_sent_active_bids','num_recv_active_bids','num_available_bids','num_watched_outputs'];
 exact(value.summary,['network','network_evidence',...counters]);need(value.summary.network==='mainnet'&&value.summary.network_evidence==='engine_assertion_only'&&counters.every(k=>uint(value.summary[k])),'public-stock-inventory-summary');
 exact(value.networks,['enabled','active','key_pending_restart','restart_required','relays_receiving','relays']);
 for(const key of ['enabled','active','key_pending_restart','restart_required'])need(typeof value.networks[key]==='boolean','public-stock-inventory-network-state');
 need(Array.isArray(relays)&&relays.length>0&&relays.length<=3&&Array.isArray(value.networks.relays)&&value.networks.relays.length===relays.length&&uint(value.networks.relays_receiving),'public-stock-inventory-network-scope');
 value.networks.relays.forEach((row,index)=>{exact(row,['url','connected','receiving']);need(row.url===relays[index]&&typeof row.connected==='boolean'&&typeof row.receiving==='boolean'&&(!row.receiving||row.connected),'public-stock-inventory-relay');});
 need(value.networks.relays_receiving===value.networks.relays.filter(r=>r.receiving).length,'public-stock-inventory-receiving-count');
 exact(value.wallets,['LTC','WOW']);
 for(const coin of ['LTC','WOW']){const row=value.wallets[coin];exact(row,['coin','balance_native','unconfirmed_native','expected_seed','blocks','wallet_blocks','deposit_address_sha256','evidence']);
  need(row.coin===coin&&typeof row.expected_seed==='boolean'&&uint(row.blocks)&&(coin==='WOW'?uint(row.wallet_blocks):row.wallet_blocks===null||uint(row.wallet_blocks)),'public-stock-inventory-wallet');
  for(const key of ['balance_native','unconfirmed_native'])need(typeof row[key]==='string'&&/^-?(0|[1-9][0-9]{0,19})$/.test(row[key])&&BigInt(row[key])>-(1n<<64n)&&BigInt(row[key])<(1n<<64n),'public-stock-inventory-amount');
  need(row.deposit_address_sha256===null||typeof row.deposit_address_sha256==='string'&&H.test(row.deposit_address_sha256),'public-stock-inventory-address');
  need(row.evidence==='Peer assertions only; not custody, inclusion, independent chain confirmation or spend authority.','public-stock-inventory-evidence');
 }
 if(Object.hasOwn(review,'expectedReceiveAddressSha256')){
  exact(value.receiveTargets,['LTC','WOW']);
  for(const coin of ['LTC','WOW']){const target=value.receiveTargets[coin];exact(target,['coin','network','address','addressSha256']);
   need(target.coin===coin&&target.network==='mainnet'&&typeof target.address==='string'&&target.address.length===(coin==='LTC'?43:97)
     &&/^[!-~]+$/.test(target.address)&&hash(Buffer.from(target.address,'ascii'))===target.addressSha256
     &&target.addressSha256===review.expectedReceiveAddressSha256[coin]&&target.addressSha256===value.wallets[coin].deposit_address_sha256
     &&value.wallets[coin].expected_seed===true,'public-stock-receive-target-binding');
  }
 }
 if(Object.hasOwn(review,'includeWowPrimary')){
  const primary=value.wowPrimary;exact(primary,['coin','network','address','addressSha256']);
  need(primary.coin==='WOW'&&primary.network==='mainnet'&&typeof primary.address==='string'&&primary.address.length===97&&/^[!-~]+$/.test(primary.address)
    &&hash(Buffer.from(primary.address,'ascii'))===primary.addressSha256&&typeof primary.addressSha256==='string'&&H.test(primary.addressSha256)&&/[1-9a-f]/.test(primary.addressSha256)
    &&value.wallets.WOW.expected_seed===true,'public-stock-primary-binding');
 }
 return Object.freeze(value);
}

/** Compare public forward-follower facts with a stock maker journal and its charged budget.
 * This is a data consistency check only: its arguments do not authenticate their origin,
 * establish stock credit, release budget, or authorize another operation. */
export function compareForwardFollowerClaim({selected,plan,controller,factsRaw,claimRaw,publishIntentRaw,publishReceiptRaw,acceptIntentRaw,acceptReceiptRaw,publishReviewDigest,acceptReviewDigest,acceptedAt,now,home,budget}){
 for(const raw of [factsRaw,claimRaw,publishIntentRaw,publishReceiptRaw,acceptIntentRaw,acceptReceiptRaw])need(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=65536,'public-stock-comparison-input');
 const facts=decodePublicStockJson(factsRaw),claim=decodePublicStockJson(claimRaw),publication=decodePublicStockJson(publishReceiptRaw),acceptance=decodePublicStockJson(acceptReceiptRaw);
 digest(publishReviewDigest);digest(acceptReviewDigest);
 need(Number.isSafeInteger(acceptedAt)&&Number.isSafeInteger(now)&&acceptedAt>0&&now>=acceptedAt,'public-stock-comparison-clock');
 const cell=validatePublicStockPlan(selected,plan,controller,facts,acceptedAt,home);
 need(plan.controller.sha256===hash(Buffer.from(publicStockCanonical(controller)))&&plan.nativeFacts.sha256===hash(factsRaw),'public-stock-comparison-reviewed-input');
 need(cell.role==='forward-requester-follower'&&cell.operation==='accept'&&controller.case.stock_side==='Maker','public-stock-comparison-role');
 const publicationController={...controller,action:{operation:'publish'}};
 verifyPublicStockIntent(publishIntentRaw,publicationController,publishReviewDigest);verifyPublicStockIntent(acceptIntentRaw,controller,acceptReviewDigest);
 const caseHash=hash(Buffer.from(publicStockCanonical({case:controller.case,sources:controller.sources})));
 exact(publication,['schema','case_sha256','operation','offer_id','state']);exact(acceptance,['schema','case_sha256','operation','offer_id','bid_id','state']);
 need(publication.schema===1&&publication.case_sha256===caseHash&&publication.operation==='publish'&&publication.state==='unverified_stock_acknowledgement'&&publication.offer_id===facts.offer.offerId28,'public-stock-comparison-publication');
 need(acceptance.schema===1&&acceptance.case_sha256===caseHash&&acceptance.operation==='accept'&&acceptance.state==='unverified_stock_acknowledgement'&&acceptance.offer_id===publication.offer_id&&acceptance.bid_id===facts.submittedBid.id28,'public-stock-comparison-acceptance');
 exact(claim,['schema','kind','role','direction','offerId28','offerEventId32','observation','walletFingerprint','backendIdentity32','relayUrls','source','clientSourceCommit40','financialAuthority','stockReceiptVerified','completedStockCustody']);
 need(claim.schema===1&&claim.kind==='native-ordinary-follower-claim-observation'&&claim.role===cell.role&&claim.direction==='LtcForWow'&&claim.offerId28===facts.offer.offerId28&&claim.offerEventId32===facts.offer.eventId32&&claim.walletFingerprint===facts.walletFingerprint&&claim.backendIdentity32===facts.backendIdentity32&&same(claim.relayUrls,facts.relayUrls)&&same(claim.source,facts.source)&&claim.clientSourceCommit40===facts.clientSourceCommit40&&claim.financialAuthority===false&&claim.stockReceiptVerified===false&&claim.completedStockCustody===false,'public-stock-comparison-session');
 const observation=claim.observation;exact(observation,['schema','kind','session32','checkpointDigest32','offerDigest32','bid','recovery','deposit','claim','observedAt','financialAuthority','stockReceiptVerified']);
 need(observation.schema===1&&observation.kind==='forward-follower-claim-observation'&&observation.offerDigest32===facts.offer.digest32&&same(observation.bid,facts.submittedBid)&&observation.financialAuthority===false&&observation.stockReceiptVerified===false&&Number.isSafeInteger(observation.observedAt)&&observation.observedAt>=acceptedAt&&observation.observedAt<=now&&now-observation.observedAt<=30,'public-stock-comparison-observation');
 for(const key of ['session32','checkpointDigest32'])digest(observation[key]);
 exact(observation.recovery,['wallet32','graph32','checkpointDigest32','msg4Receipt32','depositWireDigest32']);for(const value of Object.values(observation.recovery))digest(value);
 exact(observation.deposit,['operation32','txid32','feeAtoms']);digest(observation.deposit.operation32);digest(observation.deposit.txid32);if(observation.deposit.feeAtoms!==null)atoms(observation.deposit.feeAtoms);
 const credit=observation.claim;exact(credit,['state','transaction32','receivedAtoms','feeAtoms','confirmations','minimumConfirmations','chainTrust','chainworkVerified','financialAuthority','wireDigest32']);digest(credit.transaction32);digest(credit.wireDigest32);
 need(credit.state==='verified'&&credit.chainTrust==='selected-backend-node'&&credit.chainworkVerified===false&&credit.financialAuthority===false&&credit.minimumConfirmations===6&&Number.isSafeInteger(credit.confirmations)&&credit.confirmations>=6&&atoms(credit.receivedAtoms,true)+atoms(credit.feeAtoms)===atoms(controller.case.ltc_atoms,true),'public-stock-comparison-credit');
 const snapshot=budget.snapshot(),captured=reservePublicStockExposure(budget,selected,controller,null,snapshot);checkPublicStockExposure(budget,captured);
 return Object.freeze({consistent:true,financialAuthority:false,stockReceiptVerified:false,completedStockCustody:false,reservationsReleased:false,chainworkVerified:false});
}
