/** Two fixed Alice variants. Neither source grant is activated by a runtime hash. */
export const privateAliceP8Policies=Object.freeze({'ltc-wow':null,'btc-xmr':null});
export function privateAliceP8Policy(pairId){
 if(!Object.hasOwn(privateAliceP8Policies,pairId))throw Error('p8-pair-outside-reviewed-variants');
 const value=structuredClone(privateAliceP8Policies[pairId]);const freeze=item=>{if(item&&typeof item==='object'){for(const child of Object.values(item))freeze(child);Object.freeze(item);}return item;};return freeze(value);
}
export const alicePrivateChromeP8Policy=privateAliceP8Policies['ltc-wow'];
