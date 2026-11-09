/** Filled only from the coherent, qualified producer's actual immutable receipts. */
import assert from 'node:assert/strict';
export const ORDINARY_SESSION_PROFILE=Object.freeze({
  "source": "dcecee715d0bc64e9eb21376b4dce6df1f2d8354",
  "inputs": "87db4740d29b9ad71132b1dfff7e6503aa231451411e27a4bf9392b42b1bc3b0",
  "qualification": "b23fe258de2ea808125fc0f4ab46b6b08104aed8981dc94b940e0d929a555e85",
  "selector": "browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse",
  "pins": {
    "productJavaScript": "6bd80c536c075be4a2ce3b5432a8b4ad9e4108a7f8a4b59aed1a8c3aceca344b",
    "productWasm": "352b26a97160c2f1dd861a248cbdd50a2b6e877c4bc37d1067d2fcdda8b78879",
    "leaderFixtureJavaScript": "26f86eb589d2ce15be2d6aa472494f0358b05e402a5976b205eed38d018c7994",
    "leaderFixtureWasm": "b3f5b0b0c059bdaa90eea5acf674fe93a5635f711f7abf5a2886835f20837f97",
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
