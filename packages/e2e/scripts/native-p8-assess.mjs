/** Normal UI public balance projection. Input availability remains unknown. */
import {need,hex,hash,canonicalValue,privateP8UiStep,PRIVATE_P8_READINESS_MS} from './native-p8-live-policy.mjs';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
let contracts;
async function publicContracts(){
 contracts??=Promise.all([import('tsx/esm/api')]).then(async([{tsImport}])=>{
  const ts=createRequire(import.meta.url)('typescript'),path=new URL('../../extension/src/background/dapp/provider.ts',import.meta.url),source=ts.createSourceFile(path.pathname,await readFile(path,'utf8'),ts.ScriptTarget.Latest,true),keys=[];
  // Read the source-owned key without executing its unrelated SDK workspace dist.
  for(const statement of source.statements)if(ts.isVariableStatement(statement)&&statement.modifiers?.some(item=>item.kind===ts.SyntaxKind.ExportKeyword))for(const declaration of statement.declarationList.declarations)if(ts.isIdentifier(declaration.name)&&declaration.name.text==='PUBLIC_CACHE_KEY'&&declaration.initializer&&ts.isStringLiteral(declaration.initializer))keys.push(declaration.initializer.text);
  need(keys.length===1&&keys[0].length>0&&keys[0].length<=128,'p8-assessment-public-cache-contract');
  // Concurrent tsx registration can leave the second import untransformed on Node 22.
  const backend=await tsImport(new URL('../../core/src/api/backend-config.ts',import.meta.url).href,import.meta.url);
  const runtime=await tsImport(new URL('../../core/src/swaps/basicswap/settlement-runtime.ts',import.meta.url).href,import.meta.url);
  return {keys:Object.freeze([keys[0],backend.BACKEND_CONFIG_KEY]),readBackendConfig:backend.readBackendConfig,backendIdentity:runtime.settlementBackendIdentity};
 });return contracts;
}
/** Pure module preparation before custody, no browser or storage read. */
export async function preparePrivateAssessment(){await publicContracts();}
export function privateAliceBalanceProjection(asset,readiness,atoms){
 need(['btc','ltc','wow','xmr'].includes(asset)&&['hidden','loading','unknown','observed','absent'].includes(readiness),'p8-assessment-asset-shape');
 if(readiness==='observed'){need(typeof atoms==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(atoms)&&BigInt(atoms)<=0xffffffffffffffffn,'p8-assessment-balance-shape');return Object.freeze({asset,balanceAtoms:atoms,readiness:'observed',inputReadiness:'unknown',chainConfirmation:'unknown'});}
 return Object.freeze({asset,balanceAtoms:null,readiness:readiness==='hidden'?'unknown':readiness,inputReadiness:'unknown',chainConfirmation:'unknown'});
}
/** Only the existing public cache and backend-choice keys, never a storage enumeration. */
function assessmentAssets(wallet){
 need(wallet==='bob'||wallet==='alice','p8-assessment-wallet-role');
 return wallet==='bob'?['btc','xmr']:['ltc','wow'];
}
export async function readPrivateAssessmentPublicState(page,wallet='alice'){
 const {keys}=await publicContracts();
 return page.evaluate(async ({keys,assets})=>{
  const values=await chrome.storage.local.get(keys),cache=values[keys[0]],backend=values[keys[1]];
  return {cache:cache?{fingerprint:cache.fingerprint,backendUrl:cache.backendUrl,unlockedAt:cache.unlockedAt,sessionExpiresAtMs:cache.sessionExpiresAtMs,
   ...Object.fromEntries(assets.map(asset=>[asset+'Address',cache.addresses?.[asset]]))}:null,
   backend:backend==null?null:{url:backend.url,apiStyle:backend.apiStyle,chosenAt:backend.chosenAt}};
 },{keys,assets:assessmentAssets(wallet)});
}
/** The public cache writer derives this identity from the newly unlocked wallet.
 * Its unchanged unlockedAt is the cache generation, not a signing authority. */
export async function privateAlicePrechargeIdentity(before,after,binding,now=Date.now(),wallet='alice'){
 need(binding&&hex(binding.walletFingerprint)&&typeof binding.backend==='string'&&Number.isSafeInteger(binding.unlockedAfterMs)
  &&Number.isSafeInteger(now)&&binding.unlockedAfterMs<=now,'p8-assessment-identity-scope');
 need(before&&after&&canonicalValue(before)===canonicalValue(after),'p8-assessment-public-context-changed');
 const c=before.cache;need(c&&c.fingerprint===binding.walletFingerprint&&Number.isSafeInteger(c.unlockedAt)&&c.unlockedAt>=binding.unlockedAfterMs
  &&c.unlockedAt<=now&&now-c.unlockedAt<5000&&(c.sessionExpiresAtMs===undefined||Number.isSafeInteger(c.sessionExpiresAtMs)&&c.sessionExpiresAtMs>now),'p8-assessment-public-wallet-stale-or-changed');
 const assets=assessmentAssets(wallet);
 need(assets.map(asset=>c[asset+'Address']).every(value=>typeof value==='string'&&value.length>0&&value.length<=512&&!/[\x00-\x20\x7f]/.test(value)),'p8-assessment-public-address-shape');
 const {keys,readBackendConfig,backendIdentity}=await publicContracts();
 let backend=await readBackendConfig({get:async key=>{need(key===keys[1],'p8-assessment-public-key');return before.backend;}});
 if(wallet==='bob'&&backend===null){
  // The enrolled build uses this exact default when no durable preference exists.
  const observed=binding.enrolledDefault;
  need(observed?.artifactSha256==='c0fd6587531fb61c5be6fcc3a3a52d5f9a75199a30898f930ab6341d5bb03d00'
   &&observed.backendChunkSha256==='69abf1be4f89d2ec821598d07b1982778a6b70cdc76ce82dbe048db96c0387af'
   &&observed.authenticatedFingerprint===binding.walletFingerprint&&observed.apiStyle==='namespaced'
   &&observed.url==='https://api.smirk.cash/api/v1'&&observed.url===binding.backend&&observed.url===c.backendUrl,
   'p8-assessment-unverified-enrolled-default');
  backend=observed;
 }else{
  need(backend&&backend.url===binding.backend&&c.backendUrl===binding.backend&&backend.apiStyle==='namespaced'
   &&Number.isSafeInteger(backend.chosenAt)&&backend.chosenAt>=0&&backend.chosenAt<=now,'p8-assessment-selected-backend-changed');
 }
 return Object.freeze({backendIdentity32:backendIdentity(backend.url,backend.apiStyle),...Object.fromEntries(assets.map(asset=>[asset+'AddressSha256',hash(Buffer.from(c[asset+'Address'],'utf8'))]))});
}
export async function openNativeSwap(page){
 const timeout=PRIVATE_P8_READINESS_MS;
 await privateP8UiStep('swap-tab',()=>page.getByTestId('nav-tab-swap').click({timeout}));
 const route=page.getByTestId('native-swap-route');
 // The tab may restore an already open native subroute.
 const entry=page.locator('[data-testid="native-swap-route"]:visible, button[data-testid="swap-provider-p2p_nostr"]:enabled:visible');
 await privateP8UiStep('swap-entry',()=>entry.first().waitFor({state:'visible',timeout}));
 if(await route.isVisible())return route;
 const provider=page.getByTestId('swap-provider-p2p_nostr');
 need(await page.locator('[role="dialog"]:visible, [data-testid="lockscreen-password-input"]:visible').count()===0,
  'p8-swap-entry-blocked');
 need(await provider.count()===1&&await provider.isVisible()&&await provider.isEnabled(),'p8-swap-provider-unavailable');
 // Activate this navigation button without Playwright's keyboard/navigation wait.
 const activated=await privateP8UiStep('swap-provider-activate',()=>provider.evaluate(button=>{
  const visible=node=>node.getClientRects().length>0&&getComputedStyle(node).visibility==='visible';
  if([...document.querySelectorAll('[data-testid="native-swap-route"]')].some(visible))return true;
  if([...document.querySelectorAll('[role="dialog"], [data-testid="lockscreen-password-input"]')].some(visible)
      ||!(button instanceof HTMLButtonElement)||!button.isConnected||button.matches(':disabled')||!visible(button))return false;
  button.click();
  return true;
 },undefined,{timeout}));
 need(activated,'p8-swap-entry-changed');
 await privateP8UiStep('swap-route',()=>route.waitFor({state:'visible',timeout}));
 return route;
}

export async function openPrivateAssessmentUi(page,pair){
 const route=await openNativeSwap(page),timeout=PRIVATE_P8_READINESS_MS;
 await privateP8UiStep('browse-tab',()=>route.getByRole('button',{name:'Browse',exact:true}).click({timeout}));
 await privateP8UiStep('select-utxo',()=>route.getByTestId('native-pair-utxo').selectOption(pair.utxo,{timeout}));
 await privateP8UiStep('select-privacy',()=>route.getByTestId('native-pair-privacy').selectOption(pair.privacy,{timeout}));
 await privateP8UiStep('saved-tab',()=>route.getByRole('button',{name:'Saved swaps',exact:true}).click({timeout}));
 // Refresh initializes the session owner by reading local summaries only.
 await privateP8UiStep('saved-refresh',()=>route.getByTestId('native-recovery-refresh').click({timeout}));
 await privateP8UiStep('wallet-admission',()=>page.locator('[data-testid="native-swap-route"][data-native-private-wallet-admitted="true"]').waitFor({timeout}));
}

export async function assessPrivateAliceUi(page,assertCurrent,wallet='alice',binding){
 need(['alice','bob'].includes(wallet),'p8-assessment-wallet-role');
 const identityObservedAt=Date.now(),started=performance.now();
 const current=()=>{assertCurrent();need(Date.now()>=identityObservedAt&&Date.now()-identityObservedAt<5000&&performance.now()-started<5000,'p8-assessment-identity-aged');};
 const admitted=async()=>{current();const route=page.getByTestId('native-swap-route');return await route.count()===1&&await route.getAttribute('data-native-private-wallet-admitted')==='true'&&await page.getByTestId('lockscreen-password-input').count()===0;};
 const authenticated=await admitted(),before=authenticated?await readPrivateAssessmentPublicState(page,wallet):null;
 await page.getByTestId('nav-tab-home').click({timeout:3000});
 if(authenticated)await page.locator('[data-testid="asset-row-btc"],[data-testid="asset-row-ltc"],[data-testid="asset-row-wow"],[data-testid="asset-row-xmr"]').first().waitFor({timeout:3000});
 const assets=[];
 for(const asset of ['btc','ltc','wow','xmr']){current();if(!authenticated){assets.push(privateAliceBalanceProjection(asset,'unknown',null));continue;}const row=page.getByTestId('asset-row-'+asset),count=await row.count();need(count<=1,'p8-assessment-asset-not-unique');if(!count){assets.push(privateAliceBalanceProjection(asset,'absent',null));continue;}assets.push(privateAliceBalanceProjection(asset,await row.getAttribute('data-balance-readiness'),await row.getAttribute('data-balance-atoms')));}
 let publicIdentity=null;
 if(authenticated){
  const lock=page.getByTestId('lockscreen-password-input');
  current();need(await lock.count()===0,'p8-assessment-current-wallet-locked');
  const after=await readPrivateAssessmentPublicState(page,wallet);
  publicIdentity=await privateAlicePrechargeIdentity(before,after,binding,Date.now(),wallet);
  current();need(await lock.count()===0,'p8-assessment-current-wallet-locked');
 }
 return Object.freeze({schema:1,kind:'private-two-pair-four-asset-readonly-assessment',observedAt:Date.now(),assets:Object.freeze(assets),wallet:authenticated?wallet:null,walletIdentity:authenticated?'source-selected-current-unlocked-wallet':'unknown',publicIdentity,inputReadiness:'unknown',stockReadiness:'unknown',financialAuthority:false,sendPermission:false,settlementVerified:false,releaseQualified:false});
}
