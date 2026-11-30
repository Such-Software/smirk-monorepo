/** Fixed ordinary stock accounting and public comparisons. No standalone execution authority. */
import {createHash,ECDH} from 'node:crypto';
import path from 'node:path';
import {STOCK_REFERENCE,STOCK_REFERENCE_SHA256,requireStockReference} from './basicswap-stock-reference.mjs';
const H=/^[0-9a-f]{64}$/, ID=/^[0-9a-f]{56}$/, U=/^(0|[1-9][0-9]{0,19})$/;
const causes=new WeakMap();
const modernValidations=new WeakMap();
export function publicStockCause(error){return causes.get(error)??null;}
function need(ok,cause){if(!ok){const error=new Error('Ordinary stock admission refused');causes.set(error,cause);throw error;}}
function exact(row,keys){need(row&&typeof row==='object'&&!Array.isArray(row)&&[Object.prototype,null].includes(Object.getPrototypeOf(row)),'public-stock-record');const d=Object.getOwnPropertyDescriptors(row);need(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>Object.hasOwn(d,k)&&Object.hasOwn(d[k],'value')),'public-stock-fields');}
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export function publicStockCanonical(row){if(Array.isArray(row))return '['+row.map(publicStockCanonical).join(',')+']';if(row&&typeof row==='object')return '{'+Object.keys(row).sort().map(k=>JSON.stringify(k)+':'+publicStockCanonical(row[k])).join(',')+'}';return JSON.stringify(row);}
export function publicStockCaseBinding(controller){return {case:controller.case,sources:controller.sources,...(controller.schema===5?{referenceEvidence:controller.referenceEvidence}:{})};}
export function decodePublicStockJson(bytes){let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{need(false,'public-stock-invalid-json');}need(bytes.equals(Buffer.from(publicStockCanonical(value))),'public-stock-noncanonical-json');return value;}
/** Existing owners may pretty-print receipts. Preserve their raw hash while rejecting duplicate decoded keys. */
export function decodeReviewedStockEvidence(bytes){
 try{
  need(Buffer.isBuffer(bytes)&&bytes.length<=256*1024,'public-stock-evidence-json-bound');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);let at=0,nodes=0;
  const white=()=>{while(at<text.length&&/[\t\r\n ]/.test(text[at]))at++;};
  const string=()=>{need(text[at]==='"','public-stock-evidence-json-string');const start=at++;while(at<text.length){const char=text[at++];if(char==='\\'){at++;continue;}if(char==='"')return JSON.parse(text.slice(start,at));}need(false,'public-stock-evidence-json-string');};
  function value(depth=0){
   need(depth<=32&&++nodes<=32768,'public-stock-evidence-json-bound');white();
   if(text[at]==='{'){at++;white();const keys=new Set();if(text[at]==='}'){at++;return;}while(true){white();const key=string();need(!keys.has(key),'public-stock-evidence-duplicate-key');keys.add(key);white();need(text[at++]===':','public-stock-evidence-json-member');value(depth+1);white();const next=text[at++];if(next==='}')return;need(next===',','public-stock-evidence-json-member');}}
   if(text[at]==='['){at++;white();if(text[at]===']'){at++;return;}while(true){value(depth+1);white();const next=text[at++];if(next===']')return;need(next===',','public-stock-evidence-json-array');}}
   if(text[at]==='"'){string();return;}
   const start=at;while(at<text.length&&!/[\t\r\n ,\]}]/.test(text[at]))at++;need(at>start,'public-stock-evidence-json-value');const v=JSON.parse(text.slice(start,at));need(v===null||typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v),'public-stock-evidence-json-value');
  }
  value();white();need(at===text.length,'public-stock-evidence-json-trailing');return JSON.parse(text);
 }catch(error){if(publicStockCause(error))throw error;need(false,'public-stock-evidence-json-invalid');}
}

const same=(a,b)=>publicStockCanonical(a)===publicStockCanonical(b);
function digest(x){need(typeof x==='string'&&H.test(x)&&/[1-9a-f]/.test(x),'public-stock-digest');return x;}
function atoms(x,positive=false){need(typeof x==='string'&&U.test(x)&&BigInt(x)<(1n<<64n)&&(!positive||BigInt(x)>0n),'public-stock-atoms');return BigInt(x);}
function fixedPath(x){need(typeof x==='string'&&path.isAbsolute(x)&&path.resolve(x)===x&&!/[\x00-\x1f\x7f]/.test(x),'public-stock-path');return x;}
function ref(x){exact(x,['path','sha256']);fixedPath(x.path);digest(x.sha256);}
function decimal(raw,places){const n=atoms(raw),scale=10n**BigInt(places);return String(n/scale)+'.'+String(n%scale).padStart(places,'0');}
export function stockMessagingAddress(sender,reference){
 need(typeof sender==='string'&&/^(02|03)[0-9a-f]{64}$/.test(sender)&&reference?.messagingPrefix===56,'public-stock-messaging-key');
 let key;try{key=ECDH.convertKey(Buffer.from(sender,'hex'),'secp256k1',undefined,undefined,'compressed');}catch{need(false,'public-stock-messaging-key');}
 need(key.toString('hex')===sender,'public-stock-messaging-key');const first=createHash('sha256').update(key).digest(),payload=Buffer.concat([Buffer.from([reference.messagingPrefix]),createHash('ripemd160').update(first).digest()]);
 const checksum=createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0,4),bytes=Buffer.concat([payload,checksum]),alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';let value=BigInt('0x'+bytes.toString('hex')),out='';while(value){out=alphabet[Number(value%58n)]+out;value/=58n;}for(const byte of bytes){if(byte!==0)break;out='1'+out;}return out;
}
/** Legacy field names remain protocol slots. Asset identity comes from this finite pair. */
export function publicStockPair(pairId='ltc-wow') {
 need(typeof pairId==='string'&&['ltc-wow','btc-xmr'].includes(pairId),'public-stock-pair');
 const pair=({
  'ltc-wow':{pairId:'ltc-wow',algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1',assets:['LTC','WOW'],ids:[3,9],places:[8,11],directions:['LtcForWow','WowForLtc'],principals:['110000','11000000000'],fees:['10000','2000000000','2000000000']},
  'btc-xmr':{pairId:'btc-xmr',algorithmId:'BasicSwap/BTC-XMR/leader-settlement/v1',assets:['BTC','XMR'],ids:[2,6],places:[8,12],directions:['BtcForXmr','XmrForBtc'],principals:['100001','1000000001'],fees:['10000','100000000','100000000']},
 })[pairId];need(pair,'public-stock-pair');return Object.freeze({...pair,assets:Object.freeze(pair.assets),ids:Object.freeze(pair.ids),places:Object.freeze(pair.places),directions:Object.freeze(pair.directions),principals:Object.freeze(pair.principals),fees:Object.freeze(pair.fees)});
}
function pairFields(value){return Object.hasOwn(value,'pairId')?['pairId']:[];}
const REFUSED_DEBIAN_CASE='d92ffdbe81f9376d4c85c92c904345d206232451c3d80373951d642db3b61a0d';
const REFUSED_DEBIAN_SOURCE='448bf30aebefe396c9182f6ef8aaf8b8d8267c12';
const DEBIAN_INVENTORY='56e706bcc1a7c5a9cb014c57cfe84913d2f75ee43686f5893fbe57b85f263a9e';
const SUCCESSOR_STOCK_FEE='250000000';
const SUCCESSOR_STOCK_BALANCE='1250000001';
function failedDebianScope(selected){
 if(!Object.hasOwn(selected,'failedDebianPredecessor'))return null;
 const scope=selected.failedDebianPredecessor;
 exact(scope,['case32','evidence']);
 digest(scope.case32);
 need(selected.schema===2&&selected.pairId==='btc-xmr'&&selected.stockPlanSha256===DEBIAN_INVENTORY
  &&scope.case32!==REFUSED_DEBIAN_CASE&&scope.case32.slice(0,12)!==REFUSED_DEBIAN_CASE.slice(0,12)
  &&same(selected.feeCaps,{utxoFundingAtoms:'10000',privacyDepositAtoms:SUCCESSOR_STOCK_FEE,privacySweepAtoms:'100000000'})
  &&same(selected.maxExposure,{BTC:'110001',XMR:SUCCESSOR_STOCK_BALANCE})
  &&selected.campaign.campaignId==='smirk-btc-xmr-'+scope.case32.slice(0,12)&&selected.campaign.network==='mainnet'
  &&same(selected.campaign.caps,{BTC:'220002',XMR:'1350000001'}),'public-stock-btc-successor-scope');
 digest(selected.debianPreflightSha256);
 exact(scope.evidence,['checkpoint','macIntent','debianIntent','refusal']);
 for(const value of Object.values(scope.evidence))ref(value);
 need(new Set(Object.values(scope.evidence).map(value=>value.path)).size===4,'public-stock-btc-successor-reference-alias');
 return scope;
}
/** Read-only proof of a distinct failed attempt. The old book never enters a successor writer. */
export function verifyFailedDebianStockPredecessor(selected,bytes,case32,now,home){
 const scope=failedDebianScope(selected);
 need(scope&&scope.case32===case32&&Number.isSafeInteger(now),'public-stock-btc-successor-case');
 exact(bytes,Object.keys(scope.evidence));
 const priorDirectory=path.join(home,'Library/Application Support');
 const bookRoot=path.join(priorDirectory,'Smirk-controlled-funding');
 need(selected.campaignDirectory===path.join(bookRoot,'btc-xmr-'+case32.slice(0,12))
  &&scope.evidence.checkpoint.path===path.join(bookRoot,'btc-xmr-'+REFUSED_DEBIAN_CASE.slice(0,12),'checkpoint.json')
  &&scope.evidence.macIntent.path===path.join(priorDirectory,'Smirk-stock-maker-'+REFUSED_DEBIAN_CASE,'publish.intent.json'),'public-stock-btc-successor-owner-path');
 const decoded={};
 for(const [name,value] of Object.entries(scope.evidence)){
  need(Buffer.isBuffer(bytes[name])&&hash(bytes[name])===value.sha256,'public-stock-btc-predecessor-reference');
  decoded[name]=decodeReviewedStockEvidence(bytes[name]);
 }
 const {checkpoint,macIntent,debianIntent,refusal}=decoded;
 exact(checkpoint,['version','campaign','reservations']);
 exact(checkpoint.campaign,['campaignId','reviewDigest','network','caps']);
 need(checkpoint.version===1&&checkpoint.campaign.campaignId==='smirk-btc-xmr-'+REFUSED_DEBIAN_CASE.slice(0,12)
  &&checkpoint.campaign.network==='mainnet'&&same(checkpoint.campaign.caps,{BTC:'220002',XMR:'1200000001'})
  &&Array.isArray(checkpoint.reservations)&&checkpoint.reservations.length===4,'public-stock-btc-predecessor-budget');
 digest(checkpoint.campaign.reviewDigest);
 const expected=new Map([['native-BTC','110001'],['native-XMR','100000000'],['stock-BTC','110001'],['stock-XMR','1100000001']]);
 for(const row of checkpoint.reservations){
  exact(row,['intent','reportedTransactionId']);
  exact(row.intent,['intentId','caseId','asset','amount','maxSourceFee','sourceWalletScope','backend','targetIdentity']);
  const intent=row.intent,role=intent.caseId==='native-'+REFUSED_DEBIAN_CASE?'native':'stock';
  const key=role+'-'+intent.asset;
  need(expected.has(key)&&intent.amount===expected.get(key)&&intent.maxSourceFee==='0'
   &&intent.caseId===(role==='native'?'native-':'')+REFUSED_DEBIAN_CASE
   &&intent.intentId===role+'-'+REFUSED_DEBIAN_CASE+'-'+intent.asset&&intent.targetIdentity===role+'-case:'+REFUSED_DEBIAN_CASE
   &&row.reportedTransactionId===null,'public-stock-btc-predecessor-charge');
  need(role==='native'?/^native:[0-9a-f]{64}$/.test(intent.backend):intent.backend==='stock:'+DEBIAN_INVENTORY,'public-stock-btc-predecessor-charge-owner');
  need(typeof intent.sourceWalletScope==='string'&&intent.sourceWalletScope.startsWith(intent.asset+':'),'public-stock-btc-predecessor-charge-owner');
  digest(intent.sourceWalletScope.slice(intent.asset.length+1));
  expected.delete(key);
 }
 for(const intent of [macIntent,debianIntent]){
  exact(intent,['schema','case_sha256','operation','path','body','body_sha256','review_sha256','state']);
  digest(intent.case_sha256);digest(intent.review_sha256);
  need(intent.schema===1&&intent.operation==='publish'&&intent.path==='/json/offers/new'
   &&intent.state==='submission_may_occur'&&hash(Buffer.from(publicStockCanonical(intent.body)))===intent.body_sha256,'public-stock-btc-predecessor-intent');
 }
 need(macIntent.review_sha256===debianIntent.review_sha256
  &&macIntent.body_sha256===debianIntent.body_sha256,'public-stock-btc-predecessor-review');
 exact(refusal,['schema','kind','case32','sourceCommit','macIntentSha256','debianIntentSha256','originalInventorySha256','observedAt','balanceAtoms','principalAtoms','requiredFeeAtoms','shortfallAtoms','counts','macOwnerRetired','debianOwnerRetired','financialAuthority']);
 need(refusal.schema===1&&refusal.kind==='debian-btc-xmr-stock-publication-refused'&&refusal.case32===REFUSED_DEBIAN_CASE
  &&refusal.sourceCommit===REFUSED_DEBIAN_SOURCE&&refusal.macIntentSha256===scope.evidence.macIntent.sha256
  &&refusal.debianIntentSha256===scope.evidence.debianIntent.sha256&&refusal.originalInventorySha256===DEBIAN_INVENTORY
  &&refusal.balanceAtoms==='1100000001'&&refusal.principalAtoms==='1000000001'&&refusal.requiredFeeAtoms==='177210000'
  &&refusal.shortfallAtoms==='77210000'&&same(refusal.counts,{offers:0,bids:0,transactions:0})
  &&refusal.macOwnerRetired===true&&refusal.debianOwnerRetired===true&&refusal.financialAuthority===false
  &&Number.isSafeInteger(refusal.observedAt)&&refusal.observedAt>0&&refusal.observedAt<=now,'public-stock-btc-predecessor-refusal');
 return refusal.observedAt;
}
// This privately selected quote fixes one successor. No caller-supplied amount changes the pair table.
const minimumLtcCase='a2f6af9e177824ad7657fe289f73eeb56c9a7a15905e3d2c5cc4eb8ac4a4edaf';
const minimumQuoteSha='04b1ef27f3aeadc27d9ff3e19d023fbb9cedfbcdd9f40bc05e1e030a02d03bcd';
function minimumLtcStockProfile(selected) {
 if(!Object.hasOwn(selected,'minimumQuoteSha256'))return false;
 need(selected.schema===2&&selected.pairId==='ltc-wow'&&selected.kind==='ordinary-stock-owner-profile'
  &&selected.reference?.id==='modern-0192'&&selected.minimumQuoteSha256===minimumQuoteSha
  &&same(selected.maxExposure,{LTC:'102501',WOW:'100000000000'}),'public-stock-minimum-quote');
 return true;
}
function pairScope(selected,controller=null){
 const pair=publicStockPair(selected.pairId);exact(selected.campaign.caps,pair.assets);
 const minimum=minimumLtcStockProfile(selected);
 if(controller&&(minimum||controller.case?.case_id===minimumLtcCase)){
  const c=controller.case;
  need(minimum&&c.case_id===minimumLtcCase&&c.review_id===minimumLtcCase&&c.pairId==='ltc-wow'
   &&controller.schema===5&&c.stock_side==='Maker'&&c.native_role==='Leader'&&c.stock_role==='Follower'
   &&c.direction==='WowForLtc'&&c.ltc_atoms==='100001'&&c.wow_atoms==='10000100000'
   &&c.ltc_fee_reserve_atoms==='2500'&&c.wow_fee_reserve_atoms==='2000000000'
   &&c.max_ltc_exposure_atoms===selected.maxExposure.LTC&&c.max_wow_exposure_atoms===selected.maxExposure.WOW
   &&c.ltc_fee_rate==='1000'&&c.max_ltc_fee_rate==='10000'&&c.wow_fee_rate==='250000000'
   &&c.max_wow_fee_rate==='2000000000'&&c.offer_ttl_secs===14400&&c.lock_secs===21600,'public-stock-minimum-case');
 }
 if(controller)need((controller.case.pairId??'ltc-wow')===pair.pairId,'public-stock-pair-binding');
 const successor=failedDebianScope(selected);
 if(successor&&controller){
  const c=controller.case;
  need(c.case_id===successor.case32&&c.stock_side==='Maker'&&c.stock_role==='Follower'&&c.direction==='XmrForBtc'
   &&c.ltc_fee_reserve_atoms==='10000'&&c.wow_fee_reserve_atoms===SUCCESSOR_STOCK_FEE
   &&c.max_ltc_exposure_atoms==='110001'&&c.max_wow_exposure_atoms===SUCCESSOR_STOCK_BALANCE,'public-stock-btc-successor-case');
 }
 if(pair.pairId==='btc-xmr'){
  need(selected.schema===2&&selected.pairId===pair.pairId,'public-stock-modern-pair');
  const feeNames=['utxoFundingAtoms','privacyDepositAtoms','privacySweepAtoms'];
  exact(selected.feeCaps,feeNames);
  for(const [index,name] of feeNames.entries()){
   const ceiling=successor&&name==='privacyDepositAtoms'?SUCCESSOR_STOCK_FEE:pair.fees[index];
   need(atoms(selected.feeCaps[name],true)<=BigInt(ceiling),'public-stock-reviewed-fee-cap');
  }
 }
 return pair;
}
export function publicStockCell(controller){
 const c=controller.case,a=controller.action;
 need(c.network==='mainnet'&&(controller.schema===4&&c.protocol===7||controller.schema===5&&c.protocol===8),'public-stock-schema');
 if(controller.schema===5){let reference;try{reference=requireStockReference('modern-0192');}catch{need(false,'public-stock-reference-evidence');}need(c.source_commit===reference.sourceCommit&&c.peer===reference.peer&&c.protocol===reference.protocol,'public-stock-reference');}
 const pair=publicStockPair(c.pairId);need(pair.pairId==='ltc-wow'||controller.schema===5,'public-stock-modern-pair');
 const rows=[[pair.directions[0],'Maker','Leader','Follower','forward-requester-follower'],[pair.directions[0],'Taker','Follower','Leader','forward-maker-leader'],[pair.directions[1],'Maker','Follower','Leader','reverse-requester-leader'],[pair.directions[1],'Taker','Leader','Follower','reverse-maker-follower']];
 const row=rows.find(([direction,side,stock,native])=>c.direction===direction&&c.stock_side===side&&c.stock_role===stock&&c.native_role===native);
 need(row,'public-stock-cell');need(c.stock_side==='Maker'?['publish','accept'].includes(a.operation):a.operation==='take','public-stock-action');
 return {role:row[4],reverse:c.direction===pair.directions[1],operation:a.operation};
}
function validateModernStockObservation(selected,controller,bytes,now,home,reference){
 const c=controller.case;ref(controller.referenceEvidence);
 need(controller.referenceEvidence.path===path.join(home,'Build','smirk-stock-reference-evidence',c.case_id+'.json')&&Buffer.isBuffer(bytes)&&hash(bytes)===controller.referenceEvidence.sha256,'public-stock-reference-observation');
 const row=decodeReviewedStockEvidence(bytes);
 if(row.platform==='debian-stock-peer'){
  need(selected.pairId==='btc-xmr'&&c.pairId==='btc-xmr'&&c.stock_side==='Maker'&&c.direction==='XmrForBtc'&&c.stock_role==='Follower','public-stock-debian-role');
  exact(row,['schema','kind','platform','sourceCommit','version','protocol','peer','case32','observedAt','validUntil','stockPlanSha256','preflight','financialAuthority']);
  const proof=row.preflight;
  const successor=failedDebianScope(selected);
  exact(proof,['schema','kind','pairId','sourceCommit','originalInventorySha256','enginePid','engineStartTicks','acceptedSocketVerified','makerPublishReadiness','observedAt','financialAuthority',...(successor?['lockCapacity']:[])]);
  need(row.schema===1&&row.kind==='stock-reference-observation'&&row.sourceCommit===reference.sourceCommit&&row.version===reference.version
   &&row.protocol===reference.protocol&&row.peer===reference.peer&&row.case32===c.case_id&&row.financialAuthority===false
   &&row.stockPlanSha256===selected.stockPlanSha256&&row.stockPlanSha256===proof.originalInventorySha256
   &&proof.originalInventorySha256===DEBIAN_INVENTORY,'public-stock-debian-reference');
  need(typeof selected.debianPreflightSha256==='string'&&H.test(selected.debianPreflightSha256)&&hash(Buffer.from(publicStockCanonical(proof)))===selected.debianPreflightSha256
   &&proof.schema===1&&proof.kind==='debian-btc-xmr-stock-preflight'&&proof.pairId==='btc-xmr'&&/^[0-9a-f]{40}$/.test(proof.sourceCommit)
   &&proof.enginePid===c.engine_pid&&Number.isSafeInteger(proof.engineStartTicks)&&proof.engineStartTicks>0
   &&proof.acceptedSocketVerified===true&&proof.makerPublishReadiness===true&&proof.financialAuthority===false,'public-stock-debian-preflight');
  need(Number.isSafeInteger(row.observedAt)&&row.observedAt===proof.observedAt&&Number.isSafeInteger(row.validUntil)
   &&row.observedAt<c.valid_until&&c.valid_until<=row.validUntil&&row.validUntil<=row.observedAt+86400
   &&(now===null||row.observedAt<=now&&now<row.validUntil),'public-stock-debian-window');
  if(successor){
   const capacity=proof.lockCapacity;
   exact(capacity,['balanceAtoms','maxLockAmountAtoms','principalAtoms','feeCeilingAtoms','topupAckSha256','predecessorCase32']);
   digest(capacity.topupAckSha256);
   const maxLock=atoms(capacity.maxLockAmountAtoms,true);
   need(capacity.balanceAtoms===SUCCESSOR_STOCK_BALANCE&&capacity.principalAtoms===c.wow_atoms
    &&capacity.feeCeilingAtoms===SUCCESSOR_STOCK_FEE&&capacity.predecessorCase32===REFUSED_DEBIAN_CASE
    &&maxLock>=atoms(capacity.principalAtoms,true)&&maxLock<=atoms(capacity.balanceAtoms,true),'public-stock-debian-successor-lock-capacity');
  }
  return proof.observedAt;
 }
 need(!Object.hasOwn(selected,'debianPreflightSha256'),'public-stock-debian-reference');
 exact(row,['schema','kind','case32','referenceId','contractSha256','stockPlanSha256','helperSha256','observerSha256','sourceCommit','version','protocol','peer','profileNode','configurationReceiptSha256','configurationState','configHashes','database','engine','supervisor','observedAt','validUntil','financialAuthority']);
 need(row.schema===1&&row.kind==='stock-reference-observation'&&row.case32===c.case_id&&row.referenceId===selected.reference.id&&row.contractSha256===STOCK_REFERENCE_SHA256&&row.stockPlanSha256===selected.stockPlanSha256&&row.helperSha256===reference.configuration.helperSha256&&row.helperSha256===selected.helperSha256&&row.observerSha256===selected.observerSha256&&row.sourceCommit===reference.sourceCommit&&row.version===reference.version&&row.protocol===reference.protocol&&row.peer===reference.peer&&row.financialAuthority===false,'public-stock-reference-binding');
 need(Number.isSafeInteger(row.observedAt)&&row.observedAt>0&&Number.isSafeInteger(row.validUntil)&&row.observedAt<row.validUntil&&row.validUntil-row.observedAt<=86400&&c.valid_until<=row.validUntil&&(now===null||row.observedAt<=now&&now<row.validUntil),'public-stock-reference-window');
 exact(row.profileNode,['device','inode']);need(Object.values(row.profileNode).every(x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,23})$/.test(x)),'public-stock-reference-profile');
 digest(row.configurationReceiptSha256);need(row.configurationState===reference.configuration.state,'public-stock-reference-configuration');exact(row.configHashes,reference.configuration.boundFiles);for(const value of Object.values(row.configHashes))digest(value);
 exact(row.database,['version','dataVersion']);need(row.database.version===reference.dbSchema.version&&row.database.dataVersion===reference.dbSchema.dataVersion,'public-stock-reference-database');
 for(const process of [row.engine,row.supervisor]){exact(process,['pid','uid','ruid','ppid','started_seconds','started_micros','executable','executable_sha256']);for(const key of ['pid','uid','ruid','ppid','started_seconds','started_micros'])need(Number.isSafeInteger(process[key])&&process[key]>=0,'public-stock-reference-process');fixedPath(process.executable);digest(process.executable_sha256);}
 need(row.engine.pid===c.engine_pid&&row.engine.ppid===row.supervisor.pid&&row.engine.pid>1&&row.supervisor.pid>1&&row.engine.uid===row.engine.ruid&&row.engine.uid===row.supervisor.uid&&row.supervisor.uid===row.supervisor.ruid&&row.engine.started_micros<1000000&&row.supervisor.started_micros<1000000,'public-stock-reference-process');
}
/** A source profile is explicit, reusable scope; runtime plan bytes are separately reviewed. */
export function validatePublicStockPlan(selected,plan,controller,facts,now,home,referenceEvidence=null,failedDebianEvidence=null){
 modernValidations.delete(controller);
 const schema=selected&&typeof selected==='object'?Object.getOwnPropertyDescriptor(selected,'schema'):null;
 need(schema&&Object.hasOwn(schema,'value'),'public-stock-profile');const modern=schema.value===2;
 const debianOptionals=selected.pairId==='btc-xmr'&&modern
  ?['debianPreflightSha256','failedDebianPredecessor'].filter(key=>Object.hasOwn(selected,key)):[];
 exact(selected,['schema','kind','nodeSha256','python','pythonSha256','childSha256','makerSha256','observerSha256','helperSha256','stockPlanSha256','budgetModuleSha256','comparisonModuleSha256','campaignDirectory','campaign','maxExposure','clientSourceCommit40','source',...pairFields(selected),...(selected.pairId==='btc-xmr'?['feeCaps']:[]),...debianOptionals,...(Object.hasOwn(selected,'minimumQuoteSha256')?['minimumQuoteSha256']:[]),...(modern?['reference']:[]),...(Object.hasOwn(selected,'retirementSha256')?['retirementSha256']:[])]);
 need((selected.schema===1||modern)&&selected.kind==='ordinary-stock-owner-profile','public-stock-profile');
 let stockReference=null;
 if(modern){exact(selected.reference,['id','contractSha256','moduleSha256']);digest(selected.reference.moduleSha256);need(selected.reference.id==='modern-0192'&&selected.reference.contractSha256===STOCK_REFERENCE_SHA256,'public-stock-reference');try{stockReference=requireStockReference(selected.reference.id);}catch{need(false,'public-stock-reference-evidence');}}
 for(const key of ['nodeSha256','pythonSha256','childSha256','makerSha256','observerSha256','helperSha256','stockPlanSha256','budgetModuleSha256','comparisonModuleSha256'])digest(selected[key]);fixedPath(selected.python);fixedPath(selected.campaignDirectory);
 need(/^[0-9a-f]{40}$/.test(selected.clientSourceCommit40)&&/[1-9a-f]/.test(selected.clientSourceCommit40),'public-stock-client-source');
 exact(selected.source,['algorithmId','sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32']);
 const pair=pairScope(selected,controller);
 need(selected.source.algorithmId===pair.algorithmId&&typeof selected.source.sourceCommit40==='string'&&/^[0-9a-f]{40}$/.test(selected.source.sourceCommit40)&&/[1-9a-f]/.test(selected.source.sourceCommit40),'public-stock-native-artifact-source');
 for(const key of ['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'])digest(selected.source[key]);
 exact(selected.maxExposure,pair.assets);for(const asset of pair.assets)atoms(selected.maxExposure[asset],true);
 exact(plan,['schema','kind','controller','nativeFacts','valid_until',...(Object.hasOwn(plan,'retired')?['retired']:[]),...(Object.hasOwn(plan,'completed')?['completed']:[])]);
 need(Object.hasOwn(plan,'retired')===Object.hasOwn(selected,'retirementSha256'),'public-stock-retirement-profile-required');
 if(Object.hasOwn(selected,'retirementSha256'))digest(selected.retirementSha256);
 if(Object.hasOwn(plan,'retired')){exact(plan.retired,['source','prior']);ref(plan.retired.source);digest(selected.retirementSha256);need(plan.retired.source.sha256===selected.retirementSha256,'public-stock-retirement-source');need(Array.isArray(plan.retired.prior)&&plan.retired.prior.length<=8,'public-stock-retired-case-bound');for(const old of plan.retired.prior){exact(old,['controller','envelope','journal_node','files',...(modern?['reference_observation']:[])]);ref(old.controller);ref(old.envelope);if(modern)ref(old.reference_observation);exact(old.journal_node,['device','inode']);need(Object.values(old.journal_node).every(x=>typeof x==='string'&&/^[1-9][0-9]{0,23}$/.test(x)),'public-stock-retired-node');exact(old.files,['binding.json','publish.intent.json','publish.receipt.json','runtime-owner.json',...(Object.hasOwn(old.files,'publish.custody.json')?['publish.custody.json']:[])]);for(const value of Object.values(old.files))digest(value);}}
 need(plan.schema===3&&plan.kind==='ordinary-stock-operation','public-stock-plan');ref(plan.controller);if(plan.nativeFacts!==null)ref(plan.nativeFacts);
 exact(controller,['schema','sources','case','action',...(modern?['referenceEvidence']:[])]);const c=controller.case;
 exact(c,['case_id','review_id','source_commit','peer','engine_pid','valid_until','directory','local_messaging_address','peer_messaging_address','ltc_atoms','wow_atoms','ltc_fee_reserve_atoms','max_ltc_fee_rate','max_wow_fee_rate','ltc_fee_rate','wow_fee_rate','offer_ttl_secs','lock_secs','ltc_address_sha256','wow_address_sha256','direction','stock_side','stock_role','native_role','network','protocol','wow_fee_reserve_atoms','max_ltc_exposure_atoms','max_wow_exposure_atoms',...pairFields(c)]);
 const cell=publicStockCell(controller);
 need(controller.schema===(modern?5:4),'public-stock-reference-schema');
 for(const [key,min,max]of [['engine_pid',2,2147483647],['offer_ttl_secs',600,86400],['lock_secs',7200,345600]])need(Number.isSafeInteger(c[key])&&c[key]>=min&&c[key]<=max,'public-stock-case-bounds');
 for(const coin of ['ltc','wow'])need(atoms(c[coin+'_fee_rate'],true)<=atoms(c['max_'+coin+'_fee_rate'],true),'public-stock-fee-rate');
 for(const key of ['local_messaging_address','peer_messaging_address'])need(typeof c[key]==='string'&&/^[A-Za-z0-9]{26,128}$/.test(c[key]),'public-stock-messaging-address');
 need(c.local_messaging_address!==c.peer_messaging_address,'public-stock-distinct-messaging-address');
 if(modern&&c.stock_side==='Maker')need(c.peer_messaging_address===stockMessagingAddress(stockReference.discoveryPublicKey33,stockReference),'public-stock-discovery-address');
 need(Number.isSafeInteger(now)&&Number.isSafeInteger(plan.valid_until)&&plan.valid_until>now&&plan.valid_until<=now+86400&&c.valid_until===plan.valid_until,'public-stock-admission-window');
 digest(c.case_id);digest(c.review_id);need((modern?c.source_commit===stockReference.sourceCommit&&c.protocol===stockReference.protocol&&c.peer===stockReference.peer:c.source_commit==='277b46b0278f1cc76199f7e847988647a1b36e38'&&c.peer==='peer-b')&&Number.isSafeInteger(c.engine_pid)&&c.engine_pid>1,'public-stock-engine');
 need(c.directory===path.join(home,'Library/Application Support','Smirk-stock-'+c.stock_side.toLowerCase()+'-'+c.case_id),'public-stock-journal');
 if(modern){
  const observedAt=validateModernStockObservation(selected,controller,referenceEvidence,now,home,stockReference);
  if(Object.hasOwn(selected,'failedDebianPredecessor')){
   const refusedAt=verifyFailedDebianStockPredecessor(selected,failedDebianEvidence,c.case_id,now,home);
   need(refusedAt<=observedAt&&!plan.retired&&!plan.completed,'public-stock-btc-successor-observation-order');
  }
 }
 const s=controller.sources;exact(s,['self_sha256','observer_path','observer_sha256','helper_path','helper_sha256','stock_plan_path','stock_plan_sha256']);
 need(s.self_sha256===selected[c.stock_side==='Maker'?'makerSha256':'childSha256']&&s.observer_sha256===selected.observerSha256&&s.helper_sha256===selected.helperSha256&&s.stock_plan_sha256===selected.stockPlanSha256,'public-stock-runtime-source');
 for(const [index,asset] of pair.assets.entries()){const coin=index===0?'ltc':'wow';digest(c[coin+'_address_sha256']);const cap=atoms(c['max_'+coin+'_exposure_atoms'],true);need(cap<=atoms(selected.maxExposure[asset],true)&&atoms(c[coin+'_atoms'],true)+atoms(c[coin+'_fee_reserve_atoms'])<=cap,'public-stock-exposure');}
 if(pair.pairId==='btc-xmr'){need(c.ltc_atoms===pair.principals[0]&&c.wow_atoms===pair.principals[1],'public-stock-private-principals');need(atoms(c.ltc_fee_reserve_atoms)<=atoms(selected.feeCaps.utxoFundingAtoms)&&atoms(c.wow_fee_reserve_atoms)<=atoms(selected.feeCaps.privacyDepositAtoms),'public-stock-selected-fee-cap');}
 if(cell.operation==='publish'){exact(controller.action,['operation']);need(plan.nativeFacts===null&&facts===null,'public-stock-publish-is-pre-native');if(modern)modernValidations.set(controller,{selected:hash(Buffer.from(publicStockCanonical(selected))),controller:hash(Buffer.from(publicStockCanonical(controller)))});return cell;}
 need(plan.nativeFacts!==null&&facts!==null,'public-stock-native-facts-required');
 exact(facts,['schema','kind','role','direction','offer','phase','economicAmounts','submittedBid','acceptedBid','walletFingerprint','backendIdentity32','relayUrls','source','clientSourceCommit40','financialAuthority','stockReceiptVerified']);
 need(facts.phase===(cell.operation==='accept'?'awaiting-accept':'awaiting-connect'),'public-stock-native-phase');
 need(facts.schema===1&&facts.kind==='native-ordinary-stock-case'&&facts.role===cell.role&&facts.direction===c.direction&&facts.financialAuthority===false&&facts.stockReceiptVerified===false,'public-stock-native-role');
 need(facts.clientSourceCommit40===selected.clientSourceCommit40&&same(facts.source,selected.source),'public-stock-native-source');
 digest(facts.backendIdentity32);need(typeof facts.walletFingerprint==='string'&&/^[0-9a-f]{64}$/.test(facts.walletFingerprint),'public-stock-native-wallet');
 need(Array.isArray(facts.relayUrls)&&facts.relayUrls.length>0&&facts.relayUrls.length<=5&&new Set(facts.relayUrls).size===facts.relayUrls.length,'public-stock-relays');
 for(const value of facts.relayUrls){need(typeof value==='string'&&value.length<=2048&&!value.includes('?')&&!value.includes('#'),'public-stock-relays');let url;try{url=new URL(value);}catch{need(false,'public-stock-relays');}
  need(url.href===value&&!url.username&&!url.password&&!url.search&&!url.hash&&(url.protocol==='wss:'||url.protocol==='ws:'&&['127.0.0.1','[::1]'].includes(url.hostname)),'public-stock-relays');}
 exact(facts.economicAmounts,['ltcAtoms','wowAtoms']);need(facts.economicAmounts.ltcAtoms===c.ltc_atoms&&facts.economicAmounts.wowAtoms===c.wow_atoms,'public-stock-native-amounts');
 const o=facts.offer;exact(o,['schema','kind','digest32','eventId32','offerId28','sender33','route32','validUntil','proposal']);digest(o.digest32);digest(o.eventId32);digest(o.route32);
 need(typeof o.sender33==='string'&&/^(02|03)[0-9a-f]{64}$/.test(o.sender33),'public-stock-native-sender');
 try{need(ECDH.convertKey(Buffer.from(o.sender33,'hex'),'secp256k1',undefined,undefined,'compressed').toString('hex')===o.sender33,'public-stock-native-sender');}catch{need(false,'public-stock-native-sender');}
 if(modern&&c.stock_side==='Taker')need(c.peer_messaging_address===stockMessagingAddress(o.sender33,stockReference),'public-stock-native-peer-address');
 need(o.schema===1&&o.kind==='offer'&&ID.test(o.offerId28)&&/[1-9a-f]/.test(o.offerId28)&&o.offerId28===controller.action.offer_id&&atoms(o.validUntil,true)>BigInt(now),'public-stock-native-offer');
 const p=o.proposal,from=cell.reverse?'wow':'ltc',to=cell.reverse?'ltc':'wow';
 exact(p,['protocol_version','coin_from','coin_to','amount_from','amount_to','min_bid_amount','time_valid','lock_type','lock_value','swap_type','fee_from','fee_to','message_nets']);
 need(p.protocol_version===String(c.protocol)&&p.coin_from===String(pair.ids[cell.reverse?1:0])&&p.coin_to===String(pair.ids[cell.reverse?0:1])&&p.amount_from===c[from+'_atoms']&&p.amount_to===c[to+'_atoms']&&p.min_bid_amount===p.amount_from&&p.lock_type==='2'&&p.lock_value===String(c.lock_secs)&&p.swap_type==='5'&&p.message_nets==='nostr'&&p.fee_from===c[from+'_fee_rate']&&p.fee_to===c[to+'_fee_rate']&&atoms(p.time_valid,true)>=600n&&atoms(p.time_valid,true)<=BigInt(c.offer_ttl_secs),'public-stock-native-terms');
 if(cell.operation==='accept'){exact(controller.action,['operation','offer_id','bid_id']);const b=facts.submittedBid;exact(b,['id28','eventId32','frameDigest32']);digest(b.eventId32);digest(b.frameDigest32);need(ID.test(b.id28)&&b.id28===controller.action.bid_id&&facts.acceptedBid===null,'public-stock-submitted-bid');}
 else{exact(controller.action,['operation','offer_id']);need(facts.submittedBid===null&&facts.acceptedBid===null,'public-stock-maker-already-accepted');}
 if(modern)modernValidations.set(controller,{selected:hash(Buffer.from(publicStockCanonical(selected))),controller:hash(Buffer.from(publicStockCanonical(controller)))});return cell;
}
const completedStockProofs=new WeakMap();
/** Source admission precedes baseline/evidence reads and the durable budget writer. */
export function selectPublicStockCompletedHistory(selection,plan,controller,home,root){
 if(!Object.hasOwn(plan,'completed'))return null;
 need(!Object.hasOwn(plan,'retired'),'public-stock-mixed-history');
 need(Array.isArray(selection)&&selection.length>0&&selection.length<=3,'public-stock-completed-source-closed');
 const seen=new Set();for(const row of selection){exact(row,['case_id','helperSha256','baselineSha256','independentReviewSha256']);for(const value of Object.values(row))digest(value);need(!seen.has(row.case_id),'public-stock-completed-duplicate-selection');seen.add(row.case_id);}
 const chosen=selection.find(row=>row.case_id===controller.case.case_id);need(chosen,'public-stock-completed-source-case');
 exact(plan.completed,['source','baseline','independentReview']);for(const value of Object.values(plan.completed))ref(value);
 const directory=path.join(home,'Build','smirk-stock-completed-history-20261109',chosen.case_id);
 need(plan.completed.source.path===path.join(root,'scripts/verify-basicswap-public-case-history.py')&&plan.completed.source.sha256===chosen.helperSha256
  &&plan.completed.baseline.path===path.join(directory,'baseline.json')&&plan.completed.baseline.sha256===chosen.baselineSha256
  &&plan.completed.independentReview.path===path.join(directory,'independent-review.json')&&plan.completed.independentReview.sha256===chosen.independentReviewSha256,'public-stock-completed-fixed-reference');
 return chosen;
}
/** Exact reviewed data only. This proof cannot open a wallet, book or new operation. */
export function verifyPublicStockCompletedBudget(selected,controller,baseline,approval,prior,now,home=null){
 exact(baseline,['schema','kind','reviewed_at','valid_until','campaign_id','stock','prior','rows','quiet_inventory','successor']);
 const modern=selected.schema===2;need(baseline.schema===(modern?2:1)&&baseline.kind==='ordinary-stock-completed-history'&&baseline.campaign_id===selected.campaign.campaignId,'public-stock-completed-scope');
 need(Number.isSafeInteger(now)&&Number.isSafeInteger(baseline.reviewed_at)&&Number.isSafeInteger(baseline.valid_until)
  &&baseline.reviewed_at<=now&&now<baseline.valid_until&&baseline.valid_until-baseline.reviewed_at<=86400
  &&controller.case.valid_until<=baseline.valid_until,'public-stock-completed-lifetime');
 exact(baseline.stock,['plan_sha256','peer','profile_node','ltc_address_sha256','wow_address_sha256','initial_inventory']);
 need(baseline.stock.plan_sha256===selected.stockPlanSha256&&baseline.stock.peer===controller.case.peer
  &&['ltc','wow'].every(coin=>baseline.stock[coin+'_address_sha256']===controller.case[coin+'_address_sha256']),'public-stock-completed-wallet');
 exact(baseline.successor,['case_id','direction','stock_side','stock_role','native_role','network','protocol','ltc_atoms','wow_atoms','messaging_rows']);
 for(const key of ['case_id','direction','stock_side','stock_role','native_role','network','protocol','ltc_atoms','wow_atoms'])need(baseline.successor[key]===controller.case[key],'public-stock-completed-successor');
 publicStockCell(controller);
 exact(approval,['schema','kind','baseline_sha256','decision','evidence_sha256','limitations']);
 need(approval.schema===1&&approval.kind==='independent-ordinary-stock-completed-history-review'
  &&approval.decision==='accept-exact-baseline-for-successor'&&approval.baseline_sha256===hash(Buffer.from(publicStockCanonical(baseline))),'public-stock-completed-independent-review');
 need(Array.isArray(baseline.prior)&&baseline.prior.length>0&&baseline.prior.length<=3&&Array.isArray(prior)&&prior.length===baseline.prior.length,'public-stock-completed-prior-bound');
 const references=[baseline.stock.initial_inventory,baseline.quiet_inventory],seen=new Set(),offers=new Set(),bids=new Set(),transactions=new Set(),roles=new Set([publicStockCell(controller).role]);
 for(let i=0;i<baseline.prior.length;i++){
  const old=baseline.prior[i],actual=prior[i];
  exact(old,['case_id','review_id','offer_id','bid_id','direction','stock_side','stock_role','native_role','network','protocol','ltc_atoms','wow_atoms','transactions','evidence']);
  digest(old.case_id);digest(old.review_id);need(ID.test(old.offer_id)&&/[1-9a-f]/.test(old.offer_id)&&ID.test(old.bid_id)&&/[1-9a-f]/.test(old.bid_id)&&!offers.has(old.offer_id)&&!bids.has(old.bid_id)&&old.case_id!==controller.case.case_id&&!seen.has(old.case_id),'public-stock-completed-prior-case');seen.add(old.case_id);offers.add(old.offer_id);bids.add(old.bid_id);
  exact(actual,['plan','controller','snapshot',...(modern?['referenceEvidence']:[])]);exact(actual.controller,['schema','sources','case','action',...(modern?['referenceEvidence']:[])]);
  const c=actual.controller.case;
  need(actual.plan?.schema===3&&actual.plan.kind==='ordinary-stock-operation'&&actual.controller.schema===(modern?5:4)&&c.peer===controller.case.peer
   &&c.source_commit===controller.case.source_commit&&actual.controller.sources.stock_plan_sha256===selected.stockPlanSha256
   &&['ltc','wow'].every(coin=>c[coin+'_address_sha256']===controller.case[coin+'_address_sha256']),'public-stock-completed-prior-wallet');
  for(const key of ['case_id','review_id','direction','stock_side','stock_role','native_role','network','protocol','ltc_atoms','wow_atoms'])need(c[key]===old[key],'public-stock-completed-prior-binding');
  const role=publicStockCell(actual.controller).role;need(!roles.has(role),'public-stock-completed-role-reuse');roles.add(role);
  need(actual.controller.action.offer_id===old.offer_id&&(actual.controller.action.operation==='take'||actual.controller.action.operation==='accept'&&actual.controller.action.bid_id===old.bid_id),'public-stock-completed-terminal-plan');
  exact(old.transactions,['ltc_lock','ltc_redeem','wow_lock','wow_claim','ltc_refund','ltc_refund_spend']);
  for(const key of ['ltc_lock','ltc_redeem','wow_lock','wow_claim']){digest(old.transactions[key]);need(!transactions.has(old.transactions[key]),'public-stock-completed-duplicate-transaction');transactions.add(old.transactions[key]);}
  exact(old.evidence,['case_review','stock_completion','ltc_settlement','wow_settlement','campaign_snapshot',...(modern?['reference_observation']:[])]);
  if(modern){need(typeof home==='string'&&same(old.evidence.reference_observation,actual.controller.referenceEvidence),'public-stock-completed-reference');validateModernStockObservation(selected,actual.controller,actual.referenceEvidence,null,home,requireStockReference('modern-0192'));}
  for(const key of Object.keys(old.evidence).sort())references.push(old.evidence[key]);
  exact(actual.snapshot,['version','campaign','reservations','cumulativeReserved','sendPermission','chainConfirmation']);
  need(actual.snapshot.version===1&&actual.snapshot.sendPermission===false&&actual.snapshot.chainConfirmation==='unknown'&&same(actual.snapshot.campaign,selected.campaign)&&Array.isArray(actual.snapshot.reservations)&&actual.snapshot.reservations.length<=64,'public-stock-completed-snapshot');
 }
 for(const value of references)ref(value);
 need(approval.evidence_sha256===hash(Buffer.from(publicStockCanonical(references))),'public-stock-completed-evidence');
 const proof=Object.freeze({case32:controller.case.case_id,financialAuthority:false,reservationsReleased:false});
 completedStockProofs.set(proof,structuredClone({baseline,prior,approvalSha256:hash(Buffer.from(publicStockCanonical(approval)))}));return proof;
}
/** Check only the authenticated child's pre-POST digest, never a detached proof file. */
export function verifyPublicStockCompletedCustodyProof(raw,runtimeRaw,proof,controller){
 const captured=completedStockProofs.get(proof);need(captured&&proof.case32===controller.case.case_id,'public-stock-completed-proof');
 const v=decodePublicStockJson(raw),runtime=decodePublicStockJson(runtimeRaw),c=controller.case,b=captured.baseline;
 exact(v,['schema','kind','case_id','operation','baseline_sha256','independent_review_sha256','runtime_sha256','snapshot_sha256','prior_case_ids','prior_offer_ids','stage','expected_summary','financial_authority','reservations_released']);
 const own=c.stock_side==='Maker',stage=controller.action.operation==='take'?'new_offer':controller.action.operation,hasOffer=stage!=='publish',hasBid=stage==='accept';
 need(b.rows&&Array.isArray(b.rows.sentoffers)&&Array.isArray(b.rows.bids),'public-stock-completed-summary-rows');
 const summary={num_sent_offers:b.rows.sentoffers.length+Number(own&&hasOffer),num_sent_bids:b.rows.bids.filter(row=>row.was_sent===1).length,
  num_recv_bids:b.rows.bids.filter(row=>row.was_received===1).length+Number(own&&hasBid),num_network_offers:Number(hasOffer),num_sent_active_offers:Number(own&&hasOffer),
  num_sent_active_bids:0,num_recv_active_bids:Number(own&&hasBid),num_available_bids:Number(own&&hasBid),num_swapping:0,num_watched_outputs:0};
 need(v.schema===1&&v.kind==='ordinary-stock-completed-history-custody'&&v.case_id===c.case_id&&v.operation===controller.action.operation
  &&v.baseline_sha256===hash(Buffer.from(publicStockCanonical(b)))&&v.independent_review_sha256===captured.approvalSha256&&v.runtime_sha256===hash(runtimeRaw)
  &&v.stage===stage&&same(v.prior_case_ids,b.prior.map(row=>row.case_id).sort())&&same(v.prior_offer_ids,b.prior.map(row=>row.offer_id).sort())
  &&same(v.expected_summary,summary)&&v.financial_authority===false&&v.reservations_released===false,'public-stock-completed-custody-binding');digest(v.snapshot_sha256);
 exact(runtime,['schema','kind','case_id','case_sha256','engine','supervisor','groups','profile_node','stock_plan_sha256']);
 need(runtime.schema===1&&runtime.kind==='ordinary-stock-runtime-owner'&&runtime.case_id===c.case_id
  &&runtime.case_sha256===hash(Buffer.from(publicStockCanonical(publicStockCaseBinding(controller))))&&runtime.engine?.pid===c.engine_pid
  &&runtime.engine?.ppid===runtime.supervisor?.pid&&runtime.stock_plan_sha256===controller.sources.stock_plan_sha256,'public-stock-completed-runtime');
 return Object.freeze({case32:c.case_id,financialAuthority:false,reservationsReleased:false});
}

function completedBudgetCases(proof,snapshot,selected,controller){
 if(proof===null)return [];
 const value=completedStockProofs.get(proof);need(value&&proof.case32===controller.case.case_id,'public-stock-completed-proof');
 for(const [i,old]of value.baseline.prior.entries()){
  const c=value.prior[i].controller.case,rows=snapshot.reservations.filter(row=>row.intent.caseId===c.case_id);
  need(rows.length===2,'public-stock-completed-reservation-pair');
  for(const asset of ['LTC','WOW']){
   const coin=asset.toLowerCase(),row=rows.find(item=>item.intent.asset===asset),allowed=asset==='LTC'?[old.transactions.ltc_lock,old.transactions.ltc_redeem]:[old.transactions.wow_lock,old.transactions.wow_claim];
   need(row&&same(row.intent,{intentId:'stock-'+c.case_id+'-'+asset,caseId:c.case_id,asset,amount:c['max_'+coin+'_exposure_atoms'],maxSourceFee:'0',sourceWalletScope:asset+':'+c[coin+'_address_sha256'],backend:'stock:'+selected.stockPlanSha256,targetIdentity:'stock-case:'+c.case_id})
    &&(row.reportedTransactionId===null||allowed.includes(row.reportedTransactionId)),'public-stock-completed-reservation-binding');
  }
  for(const row of value.prior[i].snapshot.reservations)need(snapshot.reservations.some(current=>same(current,row)),'public-stock-completed-history-rewritten');
 }
 return value.baseline.prior.map(row=>row.case_id);
}

const retainedStockProofs = new WeakMap();
// Only a genuine three-history C09 proof can precede the ac2 pre-accept stop.
const createdC09History = new WeakMap();
const observedAc2History = new WeakMap();
const AC2_CASE = 'ac2dc5f5a9ce9aac5c3df0d0cca01b3a6c7aa358f8fca132342ab4e7eb8f8a5c';
const AC2_EVIDENCE = Object.freeze({
 retirementSha256:'3bfeed72b15af417ad4a2fa3d186d562bad7041a66658321f1fee446a1c73b02',
 stockState3Sha256:'065e3d84bac8655f1927e157d2f54ea1feff5606232a70308c40fbb9ea3d2af3',
 guardReadbackSha256:'97173ea344070be6634b62702bdd4797f33da3204217624c890408964d095e65',
 originalFactsSha256:'fb5b9600c3d05d4e846471a0a446884195792ee678e2811f279801afbced2816',
 signedOfferSha256:'cb62def2204cf15ae4bc0f3df7cd19b9579a7d52e5fd30f9886d42da59de08a2',
 retainedCheckpointSha256:'2c87b5192ac86399b3b6742a759508765fe62ad418cac9e777ebfc8b03d8a7dd',
});
const AC2_PRIOR_ROWS_DIGEST = '592f899429f34d640ebc0186ce68543bef132aaaeb3bc78092ae7a28d6b4aa48';

const retainedUnfundedBindings = new WeakMap();
function verifyRetainedStockEvidence(refs,evidence,keys,cause){
 exact(refs,keys);exact(evidence,keys);
 for(const [key,ref] of Object.entries(refs)){
  exact(ref,['path','sha256']);
  need(typeof ref.path==='string'&&path.isAbsolute(ref.path)&&Buffer.isBuffer(evidence[key])
    &&hash(evidence[key])===ref.sha256,cause);
 }
}


/** A fixed private successor can carry forward exactly one previously charged
 * LTC/WOW stock case after authentic funding and positive refund reconciliation. */
export function provePrivateP8RefundedStockCase(snapshot, selected, controller, admission, evidence) {
 const c = controller.case;
 exact(admission, ['case32','offerId28','bidId28','reservationsSha256','evidence']);
 verifyRetainedStockEvidence(admission.evidence,evidence,['controller','published','accepted','funded','refund'],'private-p8-refund-evidence-changed');
 need(c.pairId==='ltc-wow' && c.direction==='WowForLtc' && c.stock_side==='Maker'
   && admission.case32!==c.case_id && H.test(admission.case32)
   && ID.test(admission.offerId28) && ID.test(admission.bidId28) && H.test(admission.reservationsSha256),
   'private-p8-refund-scope');
 const old = decodePublicStockJson(evidence.controller), prior = old.case;
 need(old.schema===5 && old.action?.operation==='publish' && prior.case_id===admission.case32
   && prior.pairId===c.pairId && prior.direction===c.direction && prior.stock_side===c.stock_side
   && prior.source_commit===c.source_commit && prior.peer===c.peer
   && old.sources.stock_plan_sha256===selected.stockPlanSha256
   && ['ltc','wow'].every(coin => prior[coin+'_address_sha256']===c[coin+'_address_sha256']),
   'private-p8-refund-predecessor');
 const caseDigest = hash(Buffer.from(publicStockCanonical(publicStockCaseBinding(old))));
 for (const [key, operation] of [['published','publish'],['accepted','accept']]) {
  const ack = decodePublicStockJson(evidence[key]);
  need(ack.schema===1 && ack.operation===operation && ack.case_sha256===caseDigest
    && ack.offer_id===admission.offerId28 && (key==='published'||ack.bid_id===admission.bidId28)
    && ack.state==='unverified_stock_acknowledgement', 'private-p8-refund-stock-binding');
 }
 const funded = decodeReviewedStockEvidence(evidence.funded), refund = decodeReviewedStockEvidence(evidence.refund);
 need(funded.schema===1 && funded.case32===admission.case32 && funded.pairId===c.pairId
   && funded.stockAcceptObserved===true && funded.fundingUiObserved===true && funded.browserRetired===true
   && funded.fundingPrincipalAtoms===prior.ltc_atoms, 'private-p8-refund-native-funding');
 need(refund.schema===1 && refund.case32===admission.case32 && refund.exactStockLockJoined===true
   && refund.refundSpend==='exact-wire-observed' && Number.isSafeInteger(refund.chainHeight) && refund.chainHeight>0
   && Number.isSafeInteger(refund.confirmations) && refund.confirmations>0
   && Number.isSafeInteger(refund.outputAtoms) && refund.outputAtoms>0
   && BigInt(refund.outputAtoms)<=atoms(prior.ltc_atoms,true) && refund.financialAuthority===false,
   'private-p8-refund-chain-proof');
 const rows = snapshot.reservations.filter(row => row.intent.caseId===admission.case32);
 need(rows.length===2&&hash(Buffer.from(publicStockCanonical(rows)))===admission.reservationsSha256
   && ['LTC','WOW'].every(asset => rows.some(row => row.reportedTransactionId===null && same(row.intent,{
     intentId:'stock-'+prior.case_id+'-'+asset, caseId:prior.case_id, asset,
     amount:prior['max_'+asset.toLowerCase()+'_exposure_atoms'], maxSourceFee:'0',
     sourceWalletScope:asset+':'+prior[asset.toLowerCase()+'_address_sha256'],
     backend:'stock:'+selected.stockPlanSha256, targetIdentity:'stock-case:'+prior.case_id,
   }))), 'private-p8-refund-stock-reservations');
 const proof = Object.freeze({case32: c.case_id, retainedCase32: prior.case_id});
 retainedStockProofs.set(proof, structuredClone(rows));
 return proof;
}

/** Retain the original unknown acknowledgement, then one separately acknowledged successor. */
export function provePrivateP8UnfundedStockCase(snapshot,selected,controller,admission,evidence,parentProof,terminalSnapshot,now){
 const successor=Object.hasOwn(admission,'priorTerminalSnapshot');
 exact(admission,['schema','case32','offerId28','bidId28','reservationsSha256','evidence',...(successor?['priorTerminalSnapshot']:[])]);
 verifyRetainedStockEvidence(admission.evidence,evidence,['controller','published','acceptIntent','actualFacts','acceptReadback','nativeRetirement','abandoned','expiredOffer',...(successor?['acceptAck']:[])],'private-p8-unfunded-evidence-changed');
 const c=controller.case,old=decodePublicStockJson(evidence.controller),prior=old.case;
 const priorRows=retainedStockProofs.get(parentProof),earlier=retainedUnfundedBindings.get(parentProof);
 const snapshotKeys=['offerCount','bidCount','transactionCount','sha256'];
 if(successor){
  exact(admission.priorTerminalSnapshot,snapshotKeys);
  need(earlier&&same(admission.priorTerminalSnapshot,earlier.snapshot)
    &&parentProof.retainedUnfundedCase32!==admission.case32&&earlier.offerId28!==admission.offerId28&&earlier.bidId28!==admission.bidId28,
    'private-p8-unfunded-predecessor-snapshot');
 }else need(!parentProof?.retainedUnfundedCase32,'private-p8-unfunded-original-proof');
 need(priorRows&&parentProof.case32===c.case_id&&parentProof.retainedCase32!==admission.case32
  &&admission.schema===1&&H.test(admission.case32)&&H.test(admission.reservationsSha256)
  &&ID.test(admission.offerId28)&&ID.test(admission.bidId28)&&prior.case_id===admission.case32
  &&prior.case_id!==c.case_id&&old.schema===5&&old.action.operation==='publish'
  &&c.pairId==='ltc-wow'&&c.direction==='WowForLtc'&&c.stock_side==='Maker'
  &&['pairId','direction','stock_side','source_commit','peer','ltc_address_sha256','wow_address_sha256'].every(key=>prior[key]===c[key])
  &&old.sources.stock_plan_sha256===selected.stockPlanSha256,'private-p8-unfunded-predecessor');
 const published=decodePublicStockJson(evidence.published);
 const priorCaseDigest=hash(Buffer.from(publicStockCanonical(publicStockCaseBinding(old))));
 need(published.schema===1&&published.operation==='publish'&&published.state==='unverified_stock_acknowledgement'
  &&published.offer_id===admission.offerId28&&published.case_sha256===priorCaseDigest,'private-p8-unfunded-published');
 const intent=decodePublicStockJson(evidence.acceptIntent);
 need(H.test(intent.review_sha256),'private-p8-unfunded-original-accept');
 verifyPublicStockIntent(evidence.acceptIntent,{...old,action:{operation:'accept',offer_id:admission.offerId28,bid_id:admission.bidId28}},intent.review_sha256);
 const facts=decodePublicStockJson(evidence.actualFacts),readback=decodeReviewedStockEvidence(evidence.acceptReadback);
 const native=decodeReviewedStockEvidence(evidence.nativeRetirement),abandoned=decodePublicStockJson(evidence.abandoned);
 const expired=decodeReviewedStockEvidence(evidence.expiredOffer);
 if(successor){
  const ack=decodePublicStockJson(evidence.acceptAck),ackSha256=hash(evidence.acceptAck);
  exact(ack,['schema','operation','case_sha256','offer_id','bid_id','state']);
  need(ack.schema===1&&ack.operation==='accept'&&ack.case_sha256===priorCaseDigest
    &&ack.offer_id===admission.offerId28&&ack.bid_id===admission.bidId28&&ack.state==='unverified_stock_acknowledgement'
    &&readback.ackSha256===ackSha256&&expired.stockAcceptAckSha256===ackSha256
    &&readback.stockSwapping===0&&readback.watchedOutputs===0&&native.nativeUnsignedReservationRetained===true,
    'private-p8-unfunded-positive-acknowledgement');
  const before=earlier.snapshot;
  need(same(expired.priorTerminalSnapshot,before)&&expired.observedAt>=earlier.observedAt
    &&expired.terminalSnapshot?.offerCount===before.offerCount+1&&expired.terminalSnapshot?.bidCount===before.bidCount+1
    &&expired.terminalSnapshot?.transactionCount===before.transactionCount&&expired.terminalSnapshot?.sha256!==before.sha256,
    'private-p8-unfunded-successor-snapshot');
 }
 need(facts.offer?.offerId28===admission.offerId28&&facts.submittedBid?.id28===admission.bidId28
  &&readback.case32===prior.case_id&&readback.stockBidState===30&&readback.sameAuthenticatedReceivedBid===true
  &&readback.stockAcceptReceipt===successor&&readback.acceptMessageCount===5&&readback.exactBidTransactions===0
  &&readback.acceptIntentSha256===hash(evidence.acceptIntent)&&readback.actualNativeFactsSha256===hash(evidence.actualFacts)
  &&H.test(readback.expectedAbandonedRowSha256),'private-p8-unfunded-accepted-wire');
 need(native.case32===prior.case_id&&native.browserNormalExit===true&&native.ownerLockAbsent===true
  &&native.profileBrowserAbsent===true&&native.nativeFundingIntentAbsent===true&&native.originalRunnerRestored===true
  &&native.actualNativeFactsSha256===hash(Buffer.concat([evidence.actualFacts,Buffer.from('\n')]))
  &&native.financialAuthority===false,'private-p8-unfunded-native-retired');
 need(abandoned.schema===1&&abandoned.case32===prior.case_id&&abandoned.bidState===22
  &&abandoned.terminalBidObserved===true&&abandoned.noOnChainEffects===true
  &&abandoned.actualBidRowSha256===readback.expectedAbandonedRowSha256
  &&abandoned.acceptReadbackSha256===hash(evidence.acceptReadback)&&abandoned.nativeRetirementSha256===hash(evidence.nativeRetirement)
  &&abandoned.acceptIntentSha256===hash(evidence.acceptIntent)&&abandoned.financialAuthority===false,'private-p8-unfunded-stock-retired');
 need(expired.schema===1&&expired.ok===true&&expired.case32===prior.case_id&&expired.noOnChainEffects===true
  &&expired.kind==='ltc-wow-accepted-unfunded-case-expired'&&expired.financialAuthority===false
  &&expired.nativeRetirementSha256===hash(evidence.nativeRetirement)&&expired.acceptReadbackSha256===hash(evidence.acceptReadback)
  &&expired.abandonmentReceiptSha256===hash(evidence.abandoned)&&expired.bidRowSha256===abandoned.actualBidRowSha256
  &&Number.isSafeInteger(expired.offerExpiredAt)&&expired.offerExpiredAt<=expired.observedAt
  &&Number.isSafeInteger(expired.observedAt)&&expired.observedAt<=now
  &&H.test(expired.offerRowSha256)&&typeof terminalSnapshot==='object'&&terminalSnapshot!==null
  &&snapshotKeys.every(key=>expired.terminalSnapshot?.[key]===terminalSnapshot[key]),
  'private-p8-unfunded-expired-offer');
 const rows=snapshot.reservations.filter(row=>row.intent.caseId===prior.case_id);
 need(rows.length===2&&hash(Buffer.from(publicStockCanonical(rows)))===admission.reservationsSha256
  &&['LTC','WOW'].every(asset=>rows.some(row=>row.reportedTransactionId===null&&same(row.intent,{
    intentId:'stock-'+prior.case_id+'-'+asset,caseId:prior.case_id,asset,
    amount:prior['max_'+asset.toLowerCase()+'_exposure_atoms'],maxSourceFee:'0',
    sourceWalletScope:asset+':'+prior[asset.toLowerCase()+'_address_sha256'],
    backend:'stock:'+selected.stockPlanSha256,targetIdentity:'stock-case:'+prior.case_id,
  }))), 'private-p8-unfunded-stock-reservations');
 const proof=Object.freeze({...parentProof,[successor?'retainedSuccessorUnfundedCase32':'retainedUnfundedCase32']:prior.case_id});
 retainedStockProofs.set(proof,structuredClone([...priorRows,...rows]));
 retainedUnfundedBindings.set(proof,{
  snapshot:Object.fromEntries(snapshotKeys.map(key=>[key,terminalSnapshot[key]])),
  observedAt:expired.observedAt,offerId28:admission.offerId28,bidId28:admission.bidId28,
 });
 return proof;
}

const RETAINED_C09_EVIDENCE=Object.freeze({
 controller:'b6febb5e4e258296886fc629d86646de8350f350cbeb2b29102ada215d5ea994',
 precheck:'977c997507e5e46887120027296da2da918fe2df955bd527a174ab49facfa938',
 stockRetirement:'e0ab2130f016bb7626f6ba2321a62f3d82978e8dc725b94d49bad4f005263f13',
 expiry:'2fd80c71989db12d9a36bb2556854ce5c4a808c1aab046ce5a84f586d40aace3',
 unsignedInput:'94a3737bf991b511d70b8e8d9ce3b92535ec99b22b24a26cc04b24d5ac0a6e5c',
 externalRefresh:'aa87daf9cb347c9e7af163df403f0c210bc85c3b8fbbbd4ea02edfec953e0840',
 historyIds:'d2f87024b3a6d33a04cb7f4288bc513573c76dd4adeef21932e6e94da46c5b32',
});

/** The one state-22 c09 record contains a negotiated TX_NONE wire, with all old holds retained. */
export function provePrivateP8RetainedC09(snapshot,selected,controller,admission,evidence,parentProof,quietHistory,now){
 const snapshotKeys=['offerCount','bidCount','transactionCount','sha256'];
 const terminalSnapshot=quietHistory?.terminalSnapshot;
 exact(admission,['schema','kind','case32','reservationsSha256','priorTerminalSnapshot','evidence']);
 exact(admission.priorTerminalSnapshot,snapshotKeys);
 const createdHistory=Object.hasOwn(admission.evidence??{},'createdAssessment');
 const assessmentKey=createdHistory?'createdAssessment':'nativeAssessment';
 verifyRetainedStockEvidence(admission.evidence,evidence,[...Object.keys(RETAINED_C09_EVIDENCE),assessmentKey],'private-p8-c09-evidence-changed');
 need(Object.entries(RETAINED_C09_EVIDENCE).every(([key,digest])=>hash(evidence[key])===digest),'private-p8-c09-fixed-history');
 const priorRows=retainedStockProofs.get(parentProof),previous=retainedUnfundedBindings.get(parentProof);
 const c=controller.case,old=decodePublicStockJson(evidence.controller),prior=old.case;
 need(admission.schema===1&&admission.kind==='ltc-wow-retained-c09-stock-history'
  &&admission.case32===prior.case_id&&prior.case_id!==c.case_id&&old.schema===5&&old.action.operation==='accept'
  &&c.pairId==='ltc-wow'&&c.direction==='WowForLtc'&&c.stock_side==='Maker'
  &&priorRows&&parentProof.case32===c.case_id&&parentProof.retainedSuccessorUnfundedCase32&&previous
  &&same(previous.snapshot,admission.priorTerminalSnapshot)
  &&['pairId','direction','stock_side','source_commit','peer','ltc_address_sha256','wow_address_sha256'].every(key=>prior[key]===c[key])
  &&old.sources.stock_plan_sha256===selected.stockPlanSha256,'private-p8-c09-predecessors');
 const precheck=decodeReviewedStockEvidence(evidence.precheck),retired=decodeReviewedStockEvidence(evidence.stockRetirement);
 const expiry=decodeReviewedStockEvidence(evidence.expiry),input=decodeReviewedStockEvidence(evidence.unsignedInput);
 const external=decodeReviewedStockEvidence(evidence.externalRefresh),ids=decodeReviewedStockEvidence(evidence.historyIds);
 const native=decodeReviewedStockEvidence(evidence[assessmentKey]),lock=retired.proof?.expectedLockRowSha256;
 need(precheck.schema===1&&precheck.kind==='ltc-wow-state27-retirement-precheck'&&precheck.case32===prior.case_id
  &&precheck.browser?.browserRetired===true&&precheck.browser?.nativeFundingIntentAbsent===true
  &&precheck.browser?.originalRunnerVerified===true&&precheck.ownedLtc?.status==='not-observed'
  &&retired.kind==='ltc-wow-watch-aware-state27-retirement'&&retired.terminalBidObserved===true&&retired.noChainEffectsObserved===true
  &&retired.proof?.case32===prior.case_id&&retired.proof.state===22&&retired.proof.stockSwapping===0&&retired.proof.stockWatches===0
  &&H.test(lock)&&precheck.exactPrestate?.expectedLockRowSha256===lock&&retired.ownedLtc?.status==='not-observed',
  'private-p8-c09-retirement-unverified');
 need(expiry.kind==='ltc-wow-c09-retired-offer-expired'&&expiry.case32===prior.case_id&&expiry.noChainEffectsObserved===true
  &&expiry.retirementSha256===hash(evidence.stockRetirement)&&Number.isSafeInteger(expiry.observedAt)
  &&expiry.device===quietHistory?.device&&expiry.inode===quietHistory?.inode
  &&expiry.offerExpiredAt<=expiry.observedAt&&previous.observedAt<=expiry.observedAt&&expiry.observedAt<=now
  &&snapshotKeys.every(key=>expiry.previousSnapshot?.[key]===previous.snapshot[key])
  &&['offerCount','bidCount','transactionCount'].every(key=>expiry.terminalSnapshot?.[key]===previous.snapshot[key]+1)
  &&H.test(expiry.terminalSnapshot?.sha256)&&expiry.terminalSnapshot.sha256!==previous.snapshot.sha256
  &&Object.entries(expiry.terminalSnapshot).every(([key,value])=>terminalSnapshot?.[key]===value)
  &&terminalSnapshot?.retainedUnsignedBidId28===old.action.bid_id&&terminalSnapshot.retainedUnsignedLockRowSha256===lock,
  'private-p8-c09-terminal-snapshot');
 need(input.kind==='c09-original-input-observed-unspent'&&input.case32===prior.case_id&&input.expectedLockRowSha256===lock
  &&input.expirySha256===hash(evidence.expiry)&&input.retirementSha256===hash(evidence.stockRetirement)
  &&external.kind==='smirk-alice-external-history-refresh'&&external.ok===true&&external.refund?.ok===true&&external.unsigned?.ok===true
  &&external.fixedUnsignedObservationSha256===hash(evidence.unsignedInput)&&ids.kind==='private-alice-saved-history-identities'
  &&ids.wallet==='alice'&&ids.pairId==='ltc-wow'&&ids.unsignedObservationSha256===hash(evidence.unsignedInput)
  &&H.test(ids.refundCaseId)&&H.test(ids.unsignedCaseId)&&ids.refundCaseId!==ids.unsignedCaseId,
  'private-p8-c09-original-input');
 exact(native,['schema','kind','rows','resourcesRetired','financialAuthority',...(createdHistory?['createdCheckpointObserved']:[])]);
 // This fixed Alice observation joins the same two Ready records and the original pre-Ready hold.
 // It proves stock reconciliation only. The successor's funding retains its own artifact and backup gates.
 need(native.schema===1&&(createdHistory?native.kind==='private-ltc-created-history-observation'&&native.createdCheckpointObserved===true
  &&hash(evidence.createdAssessment)==='18f69f28fc21904b0b1411d555c78dcca1abe4f4431bc5f8e948905e81afa809'
  :native.kind==='private-ltc-retained-history-preflight')&&native.resourcesRetired===true
  &&same(native.rows,[{caseId:ids.refundCaseId,disposition:'confirmed-refund'},{caseId:ids.unsignedCaseId,disposition:'retained-unsigned'}])
  &&[precheck,retired,expiry,input,external,ids,native].every(record=>record.financialAuthority===false),'private-p8-c09-native-history-unverified');
 const rows=snapshot.reservations.filter(row=>row.intent.caseId===prior.case_id);
 need(rows.length===2&&hash(Buffer.from(publicStockCanonical(rows)))===admission.reservationsSha256
  &&['LTC','WOW'].every(asset=>rows.some(row=>row.reportedTransactionId===null&&same(row.intent,{
    intentId:'stock-'+prior.case_id+'-'+asset,caseId:prior.case_id,asset,
    amount:prior['max_'+asset.toLowerCase()+'_exposure_atoms'],maxSourceFee:'0',sourceWalletScope:asset+':'+prior[asset.toLowerCase()+'_address_sha256'],
    backend:'stock:'+selected.stockPlanSha256,targetIdentity:'stock-case:'+prior.case_id,
  }))),'private-p8-c09-retained-reservations');
 const proof=Object.freeze({...parentProof,retainedC09Case32:prior.case_id});
 retainedStockProofs.set(proof,structuredClone([...priorRows,...rows]));
 if(createdHistory)createdC09History.set(proof,structuredClone({terminalSnapshot,device:quietHistory.device,inode:quietHistory.inode}));

 return proof;
}

/** Carry forward the original 36 rows independently of any new accounting entry. */
export function inspectPrivateP8Ac2Checkpoint(snapshot,case32,c8=null){
 if(c8!==null){
  need(c8.case32===case32,'private-p8-c8-successor-case');
  inspectPrivateP8C8Checkpoint(snapshot,c8);
 }
 need(typeof case32==='string'&&H.test(case32)&&case32!==AC2_CASE&&Array.isArray(snapshot?.reservations),'private-p8-ac2-successor-case');
 const retained=[],current=new Set();
 for(const row of snapshot.reservations){
  const {caseId,asset,intentId}=row.intent;
  if(c8!==null&&(caseId===C8_CASE||caseId==='native-'+C8_CASE))continue;
  if(caseId!==case32&&caseId!=='native-'+case32){retained.push(row);continue;}
  const prefix=caseId===case32?'stock-':'native-';
  need(['LTC','WOW'].includes(asset)&&intentId===prefix+case32+'-'+asset&&!current.has(intentId)
    &&row.reportedTransactionId===null,'private-p8-ac2-successor-row');
  current.add(intentId);
 }
 // Checked on the real immutable pre-successor book, including all four charged ac2 envelopes.
 need(retained.length===36&&hash(Buffer.from(publicStockCanonical({
  version:snapshot.version,campaign:snapshot.campaign,reservations:retained,
 })))===AC2_PRIOR_ROWS_DIGEST,'private-p8-ac2-original-book-changed');
 return retained.filter(row=>row.intent.caseId===AC2_CASE);
}

/** Called only with the digest from a protected future source selection. */
export function readPrivateP8RetainedAc2(admission,raw,case32,quietHistory,now){
 exact(admission,['schema','kind','case32','expiry']);exact(admission.expiry,['path','sha256']);
 need(admission.schema===1&&admission.kind==='ltc-wow-retained-ac2-incoming'&&typeof case32==='string'&&H.test(case32)
  &&case32!==AC2_CASE&&admission.case32===case32&&quietHistory?.case32===case32&&typeof admission.expiry.path==='string'
  &&path.isAbsolute(admission.expiry.path)&&Buffer.isBuffer(raw)&&hash(raw)===admission.expiry.sha256,'private-p8-ac2-source-binding');
 const value=decodeReviewedStockEvidence(raw);
 exact(value,['schema','kind','case32','observedAt','offerExpiredAt','bidExpiredAt','bidState','offerState','device','inode',
  'terminalSnapshot','previousSnapshot',...Object.keys(AC2_EVIDENCE),'retainedReservations','acceptPostDispatched','stockTransactionsAdded','financialAuthority']);
 const old=value.previousSnapshot, next=value.terminalSnapshot, previousDigest='86adcb94f73830c4d8cc7f5f1052659f224dae55d91851e2af91955e68581be5';
 const carried=['refundedOfferId28','refundedBidId28','retainedUnsignedBidId28','retainedUnsignedLockRowSha256'];
 for(const snapshot of [old,next])exact(snapshot,['offerCount','bidCount','transactionCount','sha256',...carried]);
 need(value.schema===1&&value.kind==='ltc-wow-ac2-original-incoming-bid-and-offer-expired'&&value.case32===AC2_CASE
  &&value.offerState===4&&value.bidState===31&&value.offerExpiredAt===1795579760
  &&Number.isSafeInteger(value.bidExpiredAt)&&value.bidExpiredAt>0&&value.bidExpiredAt<=value.offerExpiredAt
  &&Number.isSafeInteger(now)&&Number.isSafeInteger(value.observedAt)&&value.offerExpiredAt<=value.observedAt&&value.observedAt<=now
  &&value.retainedReservations===36&&value.acceptPostDispatched===false&&value.stockTransactionsAdded===0
  &&value.financialAuthority===false&&Object.entries(AC2_EVIDENCE).every(([key,digest])=>value[key]===digest)
  &&value.device===quietHistory.device&&value.inode===quietHistory.inode
  &&hash(Buffer.from(publicStockCanonical({device:value.device,inode:value.inode,terminalSnapshot:old})))
    ==='8e626f9b5c5f0080d948c6c6cca60615f2d9224a983b8928dd46e462a9b84228'
  &&old.offerCount===5&&old.bidCount===7&&old.transactionCount===2&&old.sha256===previousDigest
  &&next.offerCount===6&&next.bidCount===8&&next.transactionCount===2&&typeof next.sha256==='string'&&H.test(next.sha256)&&next.sha256!==previousDigest
  &&same(next,quietHistory.terminalSnapshot)&&carried.every(key=>old[key]===next[key]),'private-p8-ac2-terminal-evidence');
 const prior=Object.freeze({device:value.device,inode:value.inode,terminalSnapshot:Object.freeze(structuredClone(old))});
 const proof=Object.freeze({case32,prior});
 observedAc2History.set(proof,prior);
 return proof;
}

export function provePrivateP8RetainedAc2(snapshot,case32,parentProof,observed,c8=null){
 const priorHistory=observedAc2History.get(observed);
 const c09=createdC09History.get(parentProof), previous=retainedStockProofs.get(parentProof);
 need(c09&&previous&&priorHistory&&observed.case32===case32&&parentProof.case32===case32&&same(c09,priorHistory),'private-p8-ac2-created-predecessor');
 const rows=inspectPrivateP8Ac2Checkpoint(snapshot,case32,c8);
 const proof=Object.freeze({...parentProof,retainedAc2Case32:AC2_CASE});
 retainedStockProofs.set(proof,structuredClone([...previous,...rows]));
 return proof;
}

const C8_CASE = 'c8cfb9a6d052b69d963627ea1b52ce1f343b5695e932b129500efd83cdffb31b';
const C8_CHECKPOINT = '27344e4a77965591614e2047283febb69d94292a96c2a184f63c7bc9745a0424';
const C8_TERMINAL = '410696d78035015d4951e90aaff1fe54de85536aefdc98d1527a95e81e7119d3';
const C8_CONTROLLER = 'b54f51a77693cc80a78b201d126cf20919bcaac3ef1cac8c36983cdbc786e8ce';
const C8_FACTS = 'c75a7457b4e703e13c49d50c9fc5d8571ede8705677ec554c5a636ba9a593b68';
const C8_SIGNED = 'e7491248ce633d62b388ac5392e28caa1d347f1cd06c765fe437afbfefba534b';
const observedC8History = new WeakMap();

function c8UnfundedObservation(value) {
 return value.ok===true&&value.case32===C8_CASE&&value.bidState===21&&value.bidDatabaseState===21
  &&value.bidActive===1&&value.bidInProgress===0&&value.activeSwaps===0&&value.watchedOutputs===0
  &&value.stockTransactionRows===1&&value.stockTransactionIdsPresent===1&&value.lockTransactionIdsPresent===1
  &&same(value.stockTransactionStates,[{type:7,state:1,confirmations:null,chainHeight:null,blockHeight:null}])
  &&value.retainedReservations===40&&value.newReservationTransactionIdsPresent===0&&value.financialAuthority===false
  &&value.ownedInputUnspentWithMempool===true&&H.test(value.originalInputSha256)&&H.test(value.unsignedLockWireSha256)
  &&value.bidExpiresAt===1795586765&&value.offerExpiresAt===1795590714
  &&Number.isSafeInteger(value.observedAt)&&Number.isSafeInteger(value.chainHeightObserved)&&value.chainHeightObserved>0
  &&Number.isSafeInteger(value.inputConfirmations)&&value.inputConfirmations>=6;
}

/** The final exact owner read is required even when the accepted bid has already timed out. */
export function readPrivateP8RetainedC8(admission,evidence,case32,quietHistory,now) {
 exact(admission,['schema','kind','case32','evidence']);
 verifyRetainedStockEvidence(admission.evidence,evidence,['controller','facts','signedOffer','terminal','expiry'],'private-p8-c8-evidence-changed');
 need(admission.schema===1&&admission.kind==='ltc-wow-retained-c8-accepted-unfunded'
  &&H.test(case32)&&case32!==AC2_CASE&&case32!==C8_CASE&&admission.case32===case32&&quietHistory?.case32===case32
  &&admission.evidence.controller.sha256===C8_CONTROLLER&&admission.evidence.facts.sha256===C8_FACTS
  &&admission.evidence.signedOffer.sha256===C8_SIGNED&&admission.evidence.terminal.sha256===C8_TERMINAL,
  'private-p8-c8-exact-predecessor');
 const {case:old,action,sources}=decodePublicStockJson(evidence.controller);
 const facts=decodePublicStockJson(evidence.facts),wire=decodeReviewedStockEvidence(evidence.signedOffer);
 const terminal=decodeReviewedStockEvidence(evidence.terminal),expiry=decodeReviewedStockEvidence(evidence.expiry);
 need(old.case_id===C8_CASE&&old.pairId==='ltc-wow'&&old.direction==='WowForLtc'&&old.stock_side==='Maker'
  &&action.operation==='accept'&&ID.test(action.offer_id)&&ID.test(action.bid_id)&&H.test(sources.stock_plan_sha256)
  &&wire.case32===C8_CASE&&wire.offer.offerId28===action.offer_id&&wire.offer.validUntil===1795590715
  &&wire.ownerDeadline===1795590713&&facts.offer.offerId28===action.offer_id&&facts.offer.digest32===wire.offer.digest32
  &&facts.submittedBid.id28===action.bid_id,'private-p8-c8-authenticated-case');
 need(c8UnfundedObservation(terminal)&&c8UnfundedObservation(expiry)&&expiry.offerState===4
  &&Number.isSafeInteger(now)&&expiry.observedAt>=wire.offer.validUntil&&terminal.observedAt<expiry.observedAt&&expiry.observedAt<=now
  &&expiry.chainHeightObserved>=terminal.chainHeightObserved
  &&['originalInputSha256','unsignedLockWireSha256'].every(key=>expiry[key]===terminal[key])
  &&H.test(expiry.newPreparedLockRowSha256),'private-p8-c8-expiry-or-chain');
 const prior=expiry.previousSnapshot,next=expiry.terminalSnapshot;
 const carried=['refundedOfferId28','refundedBidId28','retainedUnsignedBidId28','retainedUnsignedLockRowSha256'];
 const counts=['offerCount','bidCount','transactionCount'], keys=[...counts,'sha256',...carried];
 exact(prior,keys);exact(next,keys);
 need(prior.offerCount===6&&prior.bidCount===8&&prior.transactionCount===2
  &&counts.every(key=>next[key]===prior[key]+1)&&carried.every(key=>next[key]===prior[key])
  &&H.test(prior.sha256)&&H.test(next.sha256)&&prior.sha256!==next.sha256&&same(next,quietHistory.terminalSnapshot),
  'private-p8-c8-terminal-history');
 const proof=Object.freeze({case32,previousSnapshot:Object.freeze(structuredClone(prior))});
 observedC8History.set(proof,{old,sources});
 return proof;
}

export function inspectPrivateP8C8Checkpoint(snapshot,observed) {
 need(observedC8History.has(observed)&&Array.isArray(snapshot?.reservations),'private-p8-c8-stock-proof');
 const retained=[],current=new Set(),case32=observed.case32;
 for(const row of snapshot.reservations){
  const {caseId,asset,intentId}=row.intent;
  if(caseId!==case32&&caseId!=='native-'+case32){retained.push(row);continue;}
  const prefix=caseId===case32?'stock-':'native-';
  need(['LTC','WOW'].includes(asset)&&intentId===prefix+case32+'-'+asset&&!current.has(intentId)
   &&row.reportedTransactionId===null,'private-p8-c8-successor-row');
  current.add(intentId);
 }
 need(retained.length===40&&hash(Buffer.from(publicStockCanonical({
  version:snapshot.version,campaign:snapshot.campaign,reservations:retained,
 })))===C8_CHECKPOINT,'private-p8-c8-original-book-changed');
}

export function provePrivateP8RetainedC8(snapshot,selected,controller,parentProof,observed) {
 const prior=observedC8History.get(observed),previous=retainedStockProofs.get(parentProof),c=controller.case;
 need(prior&&previous&&observed.case32===c.case_id&&parentProof.case32===c.case_id&&parentProof.retainedAc2Case32===AC2_CASE
  &&['pairId','direction','stock_side','source_commit','peer','ltc_address_sha256','wow_address_sha256'].every(key=>prior.old[key]===c[key])
  &&prior.sources.stock_plan_sha256===selected.stockPlanSha256,'private-p8-c8-predecessor-join');
 inspectPrivateP8C8Checkpoint(snapshot,observed);
 const rows=snapshot.reservations.filter(row=>row.intent.caseId===C8_CASE);
 need(rows.length===2&&rows.every(row=>row.reportedTransactionId===null),'private-p8-c8-stock-reservations');
 const proof=Object.freeze({...parentProof,retainedC8Case32:C8_CASE});
 retainedStockProofs.set(proof,structuredClone([...previous,...rows]));
 return proof;
}

/** Reservations charge the entire reviewed wallet envelope, not an asserted transaction fee. */
export function reservePublicStockExposure(budget,selected,controller,pending=null,retainedSnapshot=null,completed=null,home=null,refunded=null){
 const c=controller.case,cell=publicStockCell(controller),pair=pairScope(selected,controller);
 need(pair.pairId==='ltc-wow'||pending===null&&completed===null,'public-stock-pair-history-unreviewed');
 if(controller.schema===5){const proof=modernValidations.get(controller);need(proof&&proof.selected===hash(Buffer.from(publicStockCanonical(selected)))&&proof.controller===hash(Buffer.from(publicStockCanonical(controller))),'public-stock-reference-not-validated');}
 const snapshot=budget.snapshot();need(same(snapshot.campaign,selected.campaign),'public-stock-campaign');
 const rows=pair.assets.map((asset,index)=>({intentId:'stock-'+c.case_id+'-'+asset,caseId:c.case_id,asset,amount:c['max_'+(index===0?'ltc':'wow')+'_exposure_atoms'],maxSourceFee:'0',sourceWalletScope:asset+':'+c[(index===0?'ltc':'wow')+'_address_sha256'],backend:'stock:'+selected.stockPlanSha256,targetIdentity:'stock-case:'+c.case_id}));
 const modern=controller.schema===5;
 if(pending!==null){exact(pending,['retired','prior','offerIds',...(modern?['observations']:[])]);need(Array.isArray(pending.offerIds)&&pending.offerIds.length===pending.prior.length&&new Set(pending.offerIds).size===pending.offerIds.length&&pending.offerIds.every(x=>typeof x==='string'&&ID.test(x)&&/[1-9a-f]/.test(x)),'public-stock-retired-offer-binding');need(Array.isArray(pending.retired?.prior)&&pending.retired.prior.length===pending.prior.length&&(!modern||Array.isArray(pending.observations)&&pending.observations.length===pending.prior.length),'public-stock-retired-inputs');}
 const prior=pending?.prior??[];need(Array.isArray(prior)&&prior.length<=8&&new Set(prior.map(x=>x.case.case_id)).size===prior.length,'public-stock-retired-case-bound');
 for(const [index,old] of prior.entries()){exact(old,['schema','sources','case','action',...(modern?['referenceEvidence']:[])]);need(old.case&&old.sources&&old.action,'public-stock-retired-record');need(old.schema===(modern?5:4)&&old.case.stock_side==='Maker'&&old.action.operation==='publish'&&old.case.case_id!==c.case_id&&old.sources.stock_plan_sha256===selected.stockPlanSha256&&(!modern||old.case.source_commit===c.source_commit&&old.case.peer===c.peer)&&['ltc','wow'].every(coin=>old.case[coin+'_address_sha256']===c[coin+'_address_sha256']),'public-stock-retired-scope');if(modern){need(typeof home==='string'&&same(pending.retired.prior[index].reference_observation,old.referenceEvidence),'public-stock-retired-reference');validateModernStockObservation(selected,old,pending.observations[index],null,home,requireStockReference('modern-0192'));}const oldRows=snapshot.reservations.filter(r=>r.intent.caseId===old.case.case_id);need(oldRows.length===2&&['LTC','WOW'].every(asset=>oldRows.some(r=>r.reportedTransactionId===null&&same(r.intent,{intentId:'stock-'+old.case.case_id+'-'+asset,caseId:old.case.case_id,asset,amount:old.case['max_'+asset.toLowerCase()+'_exposure_atoms'],maxSourceFee:'0',sourceWalletScope:asset+':'+old.case[asset.toLowerCase()+'_address_sha256'],backend:'stock:'+selected.stockPlanSha256,targetIdentity:'stock-case:'+old.case.case_id}))),'public-stock-retired-reservations');}
 const completedCases=completedBudgetCases(completed,snapshot,selected,controller);need(!pending||completedCases.length===0,'public-stock-mixed-history');
 const own=snapshot.reservations.filter(r=>r.intent.caseId===c.case_id);
 let reconciledRows=[];
 if(refunded!==null){
  need(pair.pairId==='ltc-wow'&&pending===null&&completed===null&&refunded.case32===c.case_id
    &&retainedStockProofs.has(refunded),'private-p8-retained-reservation-proof');
  reconciledRows=retainedStockProofs.get(refunded);
  for(const caseId of [refunded.retainedCase32,refunded.retainedUnfundedCase32,refunded.retainedSuccessorUnfundedCase32,refunded.retainedC09Case32,refunded.retainedAc2Case32,refunded.retainedC8Case32].filter(Boolean)){
   need(same(reconciledRows.filter(row=>row.intent.caseId===caseId),snapshot.reservations.filter(row=>row.intent.caseId===caseId)),
     'private-p8-retained-stock-reservations');
  }
 }
 for(const row of snapshot.reservations){need(row.intent.caseId===c.case_id||reconciledRows.some(prior=>same(prior,row))||completedCases.includes(row.intent.caseId)||prior.some(x=>x.case.case_id===row.intent.caseId)||(!rows.some(x=>x.sourceWalletScope===row.intent.sourceWalletScope)&&row.intent.backend!==rows[0].backend),'public-stock-custody-reconciliation-required');}
 if(retainedSnapshot!==null)need(same(snapshot,retainedSnapshot),'public-stock-resume-snapshot-changed');
 if(cell.operation==='accept'||retainedSnapshot!==null){need(own.length===2&&rows.every(x=>own.some(y=>same(x,y.intent)&&y.reportedTransactionId===null)),'public-stock-original-exposure-required');}
 else{need(own.length===0,'public-stock-case-already-reserved');for(const asset of pair.assets)need(atoms(snapshot.cumulativeReserved[asset])+atoms(rows.find(x=>x.asset===asset).amount)<=atoms(selected.campaign.caps[asset]),'public-stock-campaign-cap');for(const row of rows)need(budget.reserve(row).status==='reserved','public-stock-fresh-reservation-required');}
 return Object.freeze({case32:c.case_id,rows:Object.freeze(rows),snapshot:budget.snapshot(),pendingCustody:Object.freeze(prior.map(x=>x.case.case_id).sort()),retiredOfferIds:Object.freeze([...(pending?.offerIds??[])].sort()),retainedDigest32:prior.length?hash(Buffer.from(publicStockCanonical(pending.retired))):null});
}
export function checkPublicStockExposure(budget,captured){const snapshot=budget.snapshot();need(same(snapshot,captured.snapshot),'public-stock-budget-changed');}
export function verifyPublicStockIntent(raw,controller,reviewDigest){
 const c=controller.case,cell=publicStockCell(controller),v=decodePublicStockJson(raw);
 const base=cell.operation==='take'?['schema','case_id','review_sha256','operation','path','body','body_sha256','state']:['schema','case_sha256','review_sha256','operation','path','body','body_sha256','state'];exact(v,base);
 need(v.schema===1&&v.operation===cell.operation&&v.review_sha256===reviewDigest&&v.state==='submission_may_occur'&&hash(Buffer.from(publicStockCanonical(v.body)))===v.body_sha256,'public-stock-durable-intent');
 need(cell.operation==='take'?v.case_id===c.case_id:v.case_sha256===hash(Buffer.from(publicStockCanonical(publicStockCaseBinding(controller)))),'public-stock-intent-case');
 const pair=publicStockPair(c.pairId),from=cell.reverse?'wow':'ltc',to=cell.reverse?'ltc':'wow',fp=pair.places[cell.reverse?1:0],tp=pair.places[cell.reverse?0:1];
 let expected;
 if(cell.operation==='accept'){need(v.path==='/json/bids/'+controller.action.bid_id,'public-stock-accept-path');expected={accept:true};}
 else {const ttl=v.body?.valid_for_seconds;need(Number.isSafeInteger(ttl)&&ttl>=600&&ttl<=c.offer_ttl_secs,'public-stock-intent-ttl');
  if(cell.operation==='take'){need(v.path==='/json/bids/new','public-stock-take-path');expected={offer_id:controller.action.offer_id,addr_from:c.local_messaging_address,amount_from:decimal(c[from+'_atoms'],fp),amount_to:decimal(c[to+'_atoms'],tp),valid_for_seconds:ttl};}
  else {need(v.path==='/json/offers/new','public-stock-publish-path');expected={coin_from:pair.ids[cell.reverse?1:0],coin_to:pair.ids[cell.reverse?0:1],swap_type:'adaptor_sig',amt_from:decimal(c[from+'_atoms'],fp),amt_to:decimal(c[to+'_atoms'],tp),amt_bid_min:decimal(c[from+'_atoms'],fp),addr_from:c.local_messaging_address,addr_to:c.peer_messaging_address,automation_strat_id:-1,offer_mode:'one_time',lockseconds:c.lock_secs,valid_for_seconds:ttl,fee_rate_from:decimal(c[from+'_fee_rate'],fp),fee_rate_to:decimal(c[to+'_fee_rate'],tp)};}}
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
 need(runtime.schema===1&&runtime.kind==='ordinary-stock-runtime-owner'&&runtime.case_id===controller.case.case_id&&runtime.case_sha256===hash(Buffer.from(publicStockCanonical(publicStockCaseBinding(controller))))&&runtime.engine?.pid===controller.case.engine_pid&&runtime.engine?.ppid===runtime.supervisor?.pid&&runtime.stock_plan_sha256===controller.sources.stock_plan_sha256,'public-stock-current-runtime-proof');
 return Object.freeze({case32:controller.case.case_id,financialAuthority:false,reservationsReleased:false});
}


/** Read-only scope is separate from financial admission and needs no wallet facts yet. */
export function validatePublicStockInventory(selected,plan,now){
 const disclosed=Boolean(selected&&typeof selected==='object'&&Object.hasOwn(selected,'receiveTargets')),primary=Boolean(selected&&typeof selected==='object'&&Object.hasOwn(selected,'wowPrimaryTarget'));
 const schema=selected&&typeof selected==='object'?Object.getOwnPropertyDescriptor(selected,'schema'):null;need(schema&&Object.hasOwn(schema,'value'),'public-stock-inventory-profile');const modern=schema.value===2;
 exact(selected,['schema','kind','notAfter','nodeSha256','python','pythonSha256','childSha256','makerSha256','observerSha256','helperSha256','stockPlanSha256','budgetModuleSha256','comparisonModuleSha256','campaignDirectory','campaign',...pairFields(selected),...(modern?['reference']:[]),...(disclosed?['receiveTargets']:[]),...(primary?['wowPrimaryTarget']:[])]);
 const pair=publicStockPair(selected.pairId);exact(selected.campaign.caps,pair.assets);need(pair.pairId==='ltc-wow'||modern&&!disclosed&&!primary,'public-stock-inventory-pair');
 need(!disclosed||selected.receiveTargets==='existing-ltc-wow-mainnet','public-stock-target-disclosure-unavailable');
 need(!primary||selected.wowPrimaryTarget==='existing-wow-mainnet-primary-v1','public-stock-primary-disclosure-unavailable');
 need((selected.schema===1||modern)&&selected.kind==='ordinary-stock-inventory-profile'&&Number.isSafeInteger(selected.notAfter)&&selected.notAfter>now,'public-stock-inventory-profile');
 let stockReference=null;if(modern){exact(selected.reference,['id','contractSha256','moduleSha256']);digest(selected.reference.moduleSha256);need(selected.reference.id==='modern-0192'&&selected.reference.contractSha256===STOCK_REFERENCE_SHA256,'public-stock-reference');stockReference=requireStockReference(selected.reference.id);need(selected.helperSha256===stockReference.configuration.helperSha256,'public-stock-reference-helper');}
 for(const key of ['nodeSha256','pythonSha256','childSha256','makerSha256','observerSha256','helperSha256','stockPlanSha256','budgetModuleSha256','comparisonModuleSha256'])digest(selected[key]);
 fixedPath(selected.python);fixedPath(selected.campaignDirectory);
 const targets=Boolean(plan&&typeof plan==='object'&&Object.hasOwn(plan,'expectedReceiveAddressSha256')),requestPrimary=Boolean(plan&&typeof plan==='object'&&Object.hasOwn(plan,'includeWowPrimary'));
 exact(plan,['schema','kind','sources','peer','engine_pid','valid_until',...pairFields(plan),...(targets?['expectedReceiveAddressSha256']:[]),...(requestPrimary?['includeWowPrimary']:[])]);
 need(!targets||disclosed,'public-stock-target-disclosure-unavailable');
 need(!requestPrimary||primary&&plan.includeWowPrimary===true,'public-stock-primary-disclosure-unavailable');
 if(targets){exact(plan.expectedReceiveAddressSha256,['LTC','WOW']);for(const coin of ['LTC','WOW'])digest(plan.expectedReceiveAddressSha256[coin]);}
 need((plan.pairId??'ltc-wow')===pair.pairId,'public-stock-inventory-pair');
 need(plan.schema===(modern?4:3)&&plan.kind==='ordinary-stock-inventory'&&(modern?plan.peer===stockReference.peer:['peer-a','peer-b'].includes(plan.peer)),'public-stock-inventory-plan');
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
 need(selected.original.schema===selected.inventory.schema&&(selected.inventory.schema!==2||same(selected.original.reference,selected.inventory.reference)),'public-stock-credit-reference');
 if(selected.inventory.schema===2)need(['helperSha256','observerSha256','stockPlanSha256'].every(key=>selected.original[key]===selected.inventory[key]),'public-stock-credit-reference-sources');
 for(const key of ['creditSource','retirement','worker'])ref(selected[key]);
 exact(selected.support,['lifecycle','observer','cached_reader','http_reader']);for(const value of Object.values(selected.support))ref(value);
 digest(selected.mainAddressSha256);digest(selected.depositAddressSha256);
 need(!Object.hasOwn(selected.inventory,'receiveTargets')&&!Object.hasOwn(selected.inventory,'wowPrimaryTarget'),'public-stock-credit-target-disclosure');
 exact(plan,['schema','kind','sources','peer','engine_pid','valid_until','candidate','evidence']);
 exact(plan.evidence,['acceptPlan','publishReview','publishIntent','publishReceipt','acceptIntent','acceptReceipt','claim','acceptedAt']);
 for(const key of ['acceptPlan','publishReview','publishIntent','publishReceipt','acceptIntent','acceptReceipt','claim'])ref(plan.evidence[key]);
 need(Number.isSafeInteger(plan.evidence.acceptedAt)&&plan.evidence.acceptedAt>0&&plan.evidence.acceptedAt<=now,'public-stock-credit-case');
 const {candidate,evidence,...inventory}=plan;validatePublicStockInventory(selected.inventory,{...inventory,kind:'ordinary-stock-inventory'},now);
 need(plan.kind==='ordinary-stock-credit'&&plan.peer===(selected.inventory.schema===2?STOCK_REFERENCE['modern-0192'].peer:'peer-b'),'public-stock-credit-plan');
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
export function verifyPublicStockInventoryResult(value,review,digest32,relays,startedAtMs,nowMs,selected=null,home=null){
 const modern=review.schema===4;
 exact(value,['schema','phase','case32','reviewSha256','peer','enginePid','observedAt','summary','networks','wallets','financialAuthority','settlementConfirmation','custodyVerified',...(modern?['referenceObservation']:[]),...(Object.hasOwn(review,'expectedReceiveAddressSha256')?['receiveTargets']:[]),...(Object.hasOwn(review,'includeWowPrimary')?['wowPrimary']:[])]);
 need(value.schema===(modern?2:1)&&value.phase==='inventory'&&value.case32===digest32&&value.reviewSha256===digest32&&value.peer===review.peer&&value.enginePid===review.engine_pid&&value.financialAuthority===false&&value.settlementConfirmation==='unknown'&&value.custodyVerified===false,'public-stock-inventory-result');
 if(modern){const row=value.referenceObservation,reference=requireStockReference('modern-0192');exact(row,['schema','kind','case32','referenceId','contractSha256','stockPlanSha256','helperSha256','observerSha256','sourceCommit','version','protocol','peer','profileNode','configurationReceiptSha256','configurationState','configHashes','database','engine','supervisor','observedAt','validUntil','financialAuthority']);exact(row.profileNode,['device','inode']);exact(row.database,['version','dataVersion']);exact(row.configHashes,reference.configuration.boundFiles);for(const item of [row.engine,row.supervisor])exact(item,['pid','uid','ruid','ppid','started_seconds','started_micros','executable','executable_sha256']);need(selected?.schema===2&&typeof home==='string'&&row.observedAt===value.observedAt,'public-stock-reference-profile');const bytes=Buffer.from(publicStockCanonical(row));const controller={case:{case_id:digest32,engine_pid:review.engine_pid,valid_until:review.valid_until},referenceEvidence:{path:path.join(home,'Build','smirk-stock-reference-evidence',digest32+'.json'),sha256:hash(bytes)}};validateModernStockObservation(selected,controller,bytes,Math.floor(nowMs/1000),home,reference);}
 const uint=x=>Number.isSafeInteger(x)&&x>=0;
 need(uint(startedAtMs)&&uint(nowMs)&&nowMs>=startedAtMs&&nowMs-startedAtMs<30000&&nowMs<review.valid_until*1000
  &&uint(value.observedAt)&&value.observedAt>=Math.floor(startedAtMs/1000)&&value.observedAt<=Math.floor(nowMs/1000)&&nowMs-value.observedAt*1000<30000,'public-stock-inventory-observation-time');
 const counters=['num_swapping','num_network_offers','num_sent_offers','num_sent_active_offers','num_recv_bids','num_sent_bids','num_sent_active_bids','num_recv_active_bids','num_available_bids','num_watched_outputs'];
 exact(value.summary,['network','network_evidence',...counters]);need(value.summary.network==='mainnet'&&value.summary.network_evidence==='engine_assertion_only'&&counters.every(k=>uint(value.summary[k])),'public-stock-inventory-summary');
 exact(value.networks,['enabled','active','key_pending_restart','restart_required','relays_receiving','relays']);
 for(const key of ['enabled','active','key_pending_restart','restart_required'])need(typeof value.networks[key]==='boolean','public-stock-inventory-network-state');
 need(Array.isArray(relays)&&relays.length>0&&relays.length<=5&&Array.isArray(value.networks.relays)&&value.networks.relays.length===relays.length&&uint(value.networks.relays_receiving),'public-stock-inventory-network-scope');
 value.networks.relays.forEach((row,index)=>{exact(row,['url','connected','receiving']);need(row.url===relays[index]&&typeof row.connected==='boolean'&&typeof row.receiving==='boolean'&&(!row.receiving||row.connected),'public-stock-inventory-relay');});
 need(value.networks.relays_receiving===value.networks.relays.filter(r=>r.receiving).length,'public-stock-inventory-receiving-count');
 const pair=publicStockPair(review.pairId);need(!selected||(selected.pairId??'ltc-wow')===pair.pairId,'public-stock-inventory-pair');exact(value.wallets,pair.assets);
 for(const coin of pair.assets){const row=value.wallets[coin];exact(row,['coin','balance_native','unconfirmed_native','expected_seed','blocks','wallet_blocks','deposit_address_sha256','evidence']);
  need(row.coin===coin&&typeof row.expected_seed==='boolean'&&uint(row.blocks)&&(coin===pair.assets[1]?uint(row.wallet_blocks):row.wallet_blocks===null||uint(row.wallet_blocks)),'public-stock-inventory-wallet');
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
export function compareForwardFollowerClaim({selected,plan,controller,factsRaw,claimRaw,publishIntentRaw,publishReceiptRaw,acceptIntentRaw,acceptReceiptRaw,publishReviewDigest,acceptReviewDigest,acceptedAt,now,home,budget,referenceEvidence=null}){
 for(const raw of [factsRaw,claimRaw,publishIntentRaw,publishReceiptRaw,acceptIntentRaw,acceptReceiptRaw])need(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=65536,'public-stock-comparison-input');
 const facts=decodePublicStockJson(factsRaw),claim=decodePublicStockJson(claimRaw),publication=decodePublicStockJson(publishReceiptRaw),acceptance=decodePublicStockJson(acceptReceiptRaw);
 digest(publishReviewDigest);digest(acceptReviewDigest);
 need(Number.isSafeInteger(acceptedAt)&&Number.isSafeInteger(now)&&acceptedAt>0&&now>=acceptedAt,'public-stock-comparison-clock');
 const cell=validatePublicStockPlan(selected,plan,controller,facts,acceptedAt,home,referenceEvidence);
 need(plan.controller.sha256===hash(Buffer.from(publicStockCanonical(controller)))&&plan.nativeFacts.sha256===hash(factsRaw),'public-stock-comparison-reviewed-input');
 need(cell.role==='forward-requester-follower'&&cell.operation==='accept'&&controller.case.stock_side==='Maker','public-stock-comparison-role');
 const publicationController={...controller,action:{operation:'publish'}};
 verifyPublicStockIntent(publishIntentRaw,publicationController,publishReviewDigest);verifyPublicStockIntent(acceptIntentRaw,controller,acceptReviewDigest);
 const caseHash=hash(Buffer.from(publicStockCanonical(publicStockCaseBinding(controller))));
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

/** Fixed reviewed accounting envelopes. They do not grant signing or wallet authority. */
export function isPrivateP8Precharge(profile){
 return profile?.schema===2&&(profile.kind==='private-alice-p8-native-exposure-profile'&&(profile.pairId??'ltc-wow')==='ltc-wow'||profile.kind==='private-p8-native-exposure-profile'&&['ltc-wow','btc-xmr'].includes(profile.pairId));
}
export function nativePrechargeRows(profile, selected) {
 exact(profile,['schema','kind','nodeSha256','python','pythonSha256','campaignDirectory','campaign','clientSourceCommit40','source','notAfter','cases',...pairFields(profile),...(Object.hasOwn(profile,'campaignBaseline')?['campaignBaseline','oldCampaignIntentIds']:[])]);
 const pair=pairScope(selected);need((profile.pairId??'ltc-wow')===pair.pairId,'native-precharge-pair');
 const privateP8=isPrivateP8Precharge(profile);
 need(pair.pairId==='ltc-wow'||privateP8,'native-precharge-private-pair');
 if(privateP8)need(selected.schema===2&&selected.reference?.id==='modern-0192','native-precharge-private-p8-stock');
 need((profile.schema===1&&profile.kind==='ordinary-native-exposure-profile'||privateP8)&&same(profile.campaign,selected.campaign)
  &&profile.campaignDirectory===selected.campaignDirectory&&profile.nodeSha256===selected.nodeSha256
  &&profile.python===selected.python&&profile.pythonSha256===selected.pythonSha256
  &&profile.clientSourceCommit40===selected.clientSourceCommit40&&same(profile.source,selected.source)
  &&Number.isSafeInteger(profile.notAfter)&&profile.notAfter>0,'native-precharge-profile');
 need(Array.isArray(profile.cases)&&profile.cases.length===(privateP8?1:4),'native-precharge-cases');
 const roles=['forward-requester-follower','forward-maker-leader','reverse-requester-leader','reverse-maker-follower'];
 const ids=new Set(),seenRoles=new Set(),rows=[];
 for(const c of profile.cases){
  exact(c,['caseId','role','walletFingerprint','backendIdentity32','ltcAddressSha256','wowAddressSha256','ltcAtoms','wowAtoms','ltcFeeCap','wowFeeCap','ltcExposure','wowExposure']);digest(c.caseId);digest(c.walletFingerprint);digest(c.backendIdentity32);digest(c.ltcAddressSha256);digest(c.wowAddressSha256);
  const ltc=atoms(c.ltcAtoms,true),wow=atoms(c.wowAtoms,true),ltcFee=atoms(c.ltcFeeCap,true),wowFee=atoms(c.wowFeeCap,true);
  const successor=failedDebianScope(selected);
  if(successor)need(c.caseId===successor.case32&&privateP8&&Object.hasOwn(profile,'campaignBaseline')
   &&Array.isArray(profile.oldCampaignIntentIds)&&profile.oldCampaignIntentIds.length===0
   &&c.ltcFeeCap==='10000'&&c.wowFeeCap==='100000000','native-precharge-btc-successor-case');
  const nativeLtc=['forward-maker-leader','reverse-requester-leader'].includes(c.role);
  const minimum=minimumLtcStockProfile(selected);
  if(minimum||c.caseId===minimumLtcCase){
   need(minimum&&c.caseId===minimumLtcCase&&privateP8&&profile.pairId==='ltc-wow'
    &&c.ltcFeeCap==='2500'&&c.wowFeeCap==='2000000000'
    &&profile.campaignBaseline?.sha256==='f2399695a6bbd1a71be0c6c1d20405a89f0c386a95ddfa3e4a7fefc1ff8e8a3d'
    &&Array.isArray(profile.oldCampaignIntentIds)&&profile.oldCampaignIntentIds.length===40
    &&hash(Buffer.from(publicStockCanonical([...profile.oldCampaignIntentIds].sort())))==='88e237ab639c141d658ade08fcad750d1b33ef41d2c4625f1eaaeaa24a7d218c',
    'native-precharge-minimum-case');
  }
  const principals=minimum?['100001','10000100000']:pair.principals;
  if(privateP8)need(c.role==='reverse-requester-leader'&&c.ltcAtoms===principals[0]&&c.wowAtoms===principals[1]
   &&ltcFee<=BigInt(pair.fees[0])&&wowFee<=BigInt(pair.fees[2])&&(pair.pairId==='ltc-wow'||ltcFee<=atoms(selected.feeCaps.utxoFundingAtoms)&&wowFee<=atoms(selected.feeCaps.privacySweepAtoms))&&atoms(c.ltcExposure,true)===ltc+ltcFee
   &&atoms(c.wowExposure,true)===wowFee,'native-precharge-private-case-scope');
  need(atoms(c.ltcExposure,true)>=(nativeLtc?ltc:0n)+ltcFee
   &&atoms(c.wowExposure,true)>=(nativeLtc?0n:wow)+wowFee,'native-precharge-principal-fee-floor');
  need(roles.includes(c.role)&&!ids.has(c.caseId)&&!seenRoles.has(c.role),'native-precharge-case');ids.add(c.caseId);seenRoles.add(c.role);
  for(const [index,asset]of pair.assets.entries()){const amount=c[index===0?'ltcExposure':'wowExposure'];atoms(amount,true);
   rows.push({intentId:'native-'+c.caseId+'-'+asset,caseId:'native-'+c.caseId,asset,amount,maxSourceFee:'0',sourceWalletScope:asset+':'+c[index===0?'ltcAddressSha256':'wowAddressSha256'],backend:'native:'+c.backendIdentity32,targetIdentity:'native-case:'+c.caseId});}
 }
 return rows;
}
/** Reserve the existing cohort or the separately selected single Alice case. */
export function checkNativePrechargeCapacity(snapshot, rows, selected, profile) {
 need(same(snapshot.campaign,selected.campaign),'native-precharge-campaign');
 need(profile.cases.every(c=>!snapshot.reservations.some(row=>row.intent.caseId===c.caseId)),'native-precharge-stock-case-already-started');
 for(const asset of pairScope(selected).assets){
  const native=rows.filter(row=>row.asset===asset).reduce((sum,row)=>sum+atoms(row.amount,true)+atoms(row.maxSourceFee),0n);
  const count=isPrivateP8Precharge(profile)?1n:4n;
  need(atoms(snapshot.cumulativeReserved[asset])+native+count*atoms(selected.maxExposure[asset],true)<=atoms(selected.campaign.caps[asset],true),'native-precharge-case-capacity');
 }
}
/** Pure accounting observation remains available after admission expires. */
export function nativePrechargePresent(snapshot, rows) {
 return rows.every(row=>{const found=snapshot.reservations.filter(value=>value.intent.intentId===row.intentId);
  return found.length===1&&found[0].reportedTransactionId===null&&same(found[0].intent,row)
   &&snapshot.reservations.filter(value=>value.intent.caseId===row.caseId).length===2;});
}
export function verifyNativePrecharge(budget, profile, selected, controller, facts, cell) {
 const rows=nativePrechargeRows(profile,selected),snapshot=budget.snapshot();
 need(same(snapshot.campaign,profile.campaign),'native-precharge-campaign');
 const c=profile.cases.find(value=>value.caseId===controller.case.case_id);
 need(c&&c.role===cell.role&&c.ltcAtoms===controller.case.ltc_atoms&&c.wowAtoms===controller.case.wow_atoms
  &&c.ltcAddressSha256!==controller.case.ltc_address_sha256&&c.wowAddressSha256!==controller.case.wow_address_sha256
  &&Number.isSafeInteger(controller.case.valid_until)&&controller.case.valid_until<=profile.notAfter
  &&Date.now()<profile.notAfter*1000,'native-precharge-case-binding');
 if(facts!==null)need(facts.walletFingerprint===c.walletFingerprint&&facts.backendIdentity32===c.backendIdentity32
  &&facts.clientSourceCommit40===profile.clientSourceCommit40&&same(facts.source,profile.source),'native-precharge-wallet-binding');
 need(nativePrechargePresent(snapshot,rows),'native-precharge-row-missing-or-changed');
 return snapshot;
}
