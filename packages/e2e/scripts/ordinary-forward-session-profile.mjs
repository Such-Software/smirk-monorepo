/** Filled only from the coherent, qualified producer's actual immutable receipts. */
import assert from 'node:assert/strict';
export const ORDINARY_SESSION_PROFILE=Object.freeze({
  "source": "86b984669d420ca695f73aa65f9be71793ba1f42",
  "inputs": "42a090cfa75123b5f40cb95e6d956b9bbd401df108cca7fa322afd32b84bb577",
  "qualification": "118d4814e873c926621bdc7b5102332c253d2afd56cfcb7693487c440599fae5",
  "selector": "browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse",
  "pins": {
    "productJavaScript": "6bd80c536c075be4a2ce3b5432a8b4ad9e4108a7f8a4b59aed1a8c3aceca344b",
    "productWasm": "bda78efbc0e0223d67d3dc3fee99aa555d424b0b72fb244a29fe7da2a0b23601",
    "leaderFixtureJavaScript": "906891a9efdafca89aae151436b272d9d07c4569cb322b3aace2e33eacee1f9d",
    "leaderFixtureWasm": "579f18eff1782df6f791b201622b291a48250b58f83bac8c22327fc9ab3e28f2",
    "walletJavaScript": "3d3fecd9d2fa66f1ef096fb94ea2a597d149f41af6f65175795e486d1533261c",
    "walletWasm": "6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0"
  }
});
export function ordinarySessionProfile(){
 const value=ORDINARY_SESSION_PROFILE;
 assert.ok(value&&typeof value==='object','Ordinary Session/UI artifact association remains closed');
 assert.match(value.source,/^[0-9a-f]{40}$/);assert.notEqual(value.source,'0'.repeat(40));
 for(const field of ['inputs','qualification']){assert.match(value[field],/^[0-9a-f]{64}$/);assert.notEqual(value[field],'0'.repeat(64));}
 assert.equal(value.selector,'browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse');
 for(const field of ['productJavaScript','productWasm','leaderFixtureJavaScript','leaderFixtureWasm','walletJavaScript','walletWasm']){
  assert.match(value.pins[field],/^[0-9a-f]{64}$/);assert.notEqual(value.pins[field],'0'.repeat(64));
 }
 return value;
}
