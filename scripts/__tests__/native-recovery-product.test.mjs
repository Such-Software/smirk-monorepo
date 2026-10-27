import test from 'node:test';
import assert from 'node:assert/strict';
import { tsImport } from 'tsx/esm/api';
import { assertRecoveryProductSurface } from '../lib/native-recovery-product.mjs';
const policy=await tsImport(new URL('../../packages/extension/src/popup/native-swap-product-policy.ts',import.meta.url).href,import.meta.url);
const entries=Object.entries({...policy.nativeProductExports,...policy.nativeFollowerExports,...policy.nativeFollowerRecoveryExports}).map(([name,kind])=>({name,kind}));
test('shared recovery admission uses the recovery selector and rejects older, missing and secret-export surfaces',async()=>{
 await assertRecoveryProductSurface(policy.FOLLOWER_RECOVERY_PRODUCT_SELECTOR,entries);
 for(const selector of ['browser-funded-leader',policy.FOLLOWER_PRODUCT_SELECTOR,'arbitrary'])await assert.rejects(assertRecoveryProductSurface(selector,entries));
 await assert.rejects(assertRecoveryProductSurface(policy.FOLLOWER_RECOVERY_PRODUCT_SELECTOR,entries.filter(row=>row.name!=='platformfollowerrecovery_restore')));
 await assert.rejects(assertRecoveryProductSurface(policy.FOLLOWER_RECOVERY_PRODUCT_SELECTOR,[...entries,{name:'export_secret',kind:'function'}]));
});
