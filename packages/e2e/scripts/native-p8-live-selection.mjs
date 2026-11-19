import {validatePrivateP8PolicyTable} from './native-p8-live-policy.mjs';
/** Two fixed wallet variants, Alice for LTC/WOW and Bob for BTC/XMR. Neither source grant is activated by a runtime hash. */
export const privateAliceP8Policies=Object.freeze({'ltc-wow':null,'btc-xmr':null});
export function privateAliceP8Policy(pairId){
 if(!Object.hasOwn(privateAliceP8Policies,pairId))throw Error('p8-pair-outside-reviewed-variants');
 validatePrivateP8PolicyTable(privateAliceP8Policies);
 const value=structuredClone(privateAliceP8Policies[pairId]);const freeze=item=>{if(item&&typeof item==='object'){for(const child of Object.values(item))freeze(child);Object.freeze(item);}return item;};return freeze(value);
}
export const alicePrivateChromeP8Policy=privateAliceP8Policies['ltc-wow'];

// Separate reviewed capture scope. Runtime receipts cannot enable either pair.
export const privateP8ReceiptCapture=Object.freeze({'ltc-wow':false,'btc-xmr':false});
