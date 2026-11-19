/** Normal UI public balance projection. Input availability remains unknown. */
import {need} from './native-p8-live-policy.mjs';
export function privateAliceBalanceProjection(asset,readiness,atoms){
 need(['btc','ltc','wow','xmr'].includes(asset)&&['hidden','loading','unknown','observed','absent'].includes(readiness),'p8-assessment-asset-shape');
 if(readiness==='observed'){need(typeof atoms==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(atoms)&&BigInt(atoms)<=0xffffffffffffffffn,'p8-assessment-balance-shape');return Object.freeze({asset,balanceAtoms:atoms,readiness:'observed',inputReadiness:'unknown',chainConfirmation:'unknown'});}
 return Object.freeze({asset,balanceAtoms:null,readiness:readiness==='hidden'?'unknown':readiness,inputReadiness:'unknown',chainConfirmation:'unknown'});
}
export async function assessPrivateAliceUi(page,assertCurrent,wallet='alice'){
 need(['alice','bob'].includes(wallet),'p8-assessment-wallet-role');
 const route=page.getByTestId('native-swap-route'),identityObservedAt=Date.now();const authenticated=await route.count()===1&&await route.getAttribute('data-native-private-wallet-admitted')==='true';
 await page.getByTestId('nav-tab-home').click();const assets=[];
 for(const asset of ['btc','ltc','wow','xmr']){assertCurrent();need(Date.now()-identityObservedAt<5000,'p8-assessment-identity-aged');if(!authenticated){assets.push(privateAliceBalanceProjection(asset,'unknown',null));continue;}const row=page.getByTestId('asset-row-'+asset),count=await row.count();need(count<=1,'p8-assessment-asset-not-unique');if(!count){assets.push(privateAliceBalanceProjection(asset,'absent',null));continue;}assets.push(privateAliceBalanceProjection(asset,await row.getAttribute('data-balance-readiness'),await row.getAttribute('data-balance-atoms')));}
 return Object.freeze({schema:1,kind:'private-two-pair-four-asset-readonly-assessment',observedAt:Date.now(),assets:Object.freeze(assets),wallet:authenticated?wallet:null,walletIdentity:authenticated?'source-selected-current-unlocked-wallet':'unknown',inputReadiness:'unknown',stockReadiness:'unknown',financialAuthority:false,sendPermission:false,settlementVerified:false,releaseQualified:false});
}
