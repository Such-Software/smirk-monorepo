/** Fundless production-WASM send-parser differential. Only public synthetic points. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,lstatSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

assert.equal(process.argv.length,4);assert.equal(process.argv[2],'--pkg');
const pkg=resolve(process.argv[3]);assert.equal(realpathSync(pkg),pkg);
const files=['smirk_wasm.js','smirk_wasm_bg.wasm'];
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=name=>{const path=join(pkg,name),s=lstatSync(path);assert.ok(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size>0&&s.size<=32*1024*1024);return readFileSync(path);};
const before=files.map(name=>sha(read(name)));
const input=readFileSync(0);assert.ok(input.length<=2048);
const vectors=JSON.parse(input);assert.deepEqual(Object.keys(vectors).sort(),['integrated','obsolete','standard','subaddress','unknown']);
for(const value of Object.values(vectors))assert.ok(typeof value==='string'&&value.length>=95&&value.length<=110&&/^[1-9A-HJ-NP-Za-km-z]+$/.test(value));
const {wasm_bindgen:wallet}=await import(pathToFileURL(join(pkg,'smirk_wasm.js')).href);
wallet.initSync({module:read('smirk_wasm_bg.wasm')});
assert.equal(typeof wallet.prepare_wallet_wow_spend,'function');
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const point='58'+'66'.repeat(31),scalar=new Uint8Array(32);scalar[0]=1;
const algorithm32=sha(Buffer.from('Smirk/wallet/WOW/mainnet/type8-ring22/CLSAG-BPplus/signable-v1/ChaCha20/wow-C8-normalize-v1/single-plus-verify-v1\0'));
function context(address){
 const plan={schema:1,asset:'wow',network:'mainnet',algorithm32,walletPublicSpend32:point,walletPublicView32:point,
  inputs:[{publicKey32:point,transactionPublicKey32:point,outputIndex:0,globalIndex:'1',amount:'100',commitment32:point,subaddress:{major:0,minor:0},keyImage32:point,source:null,ring:[]}],
  recipient:{address,amount:'50'},change:{address:vectors.subaddress,subaddress:{major:0,minor:0}},feeRate:'1',feeMask:'1',maxFee:'10',unlockTime:'0',memo:null};
 return canonical({schema:1,algorithm32,namespace32:'1'.repeat(64),genesis32:'2'.repeat(64),operation32:'3'.repeat(64),
  planDigest32:sha(Buffer.concat([Buffer.from('Smirk/wallet/WOW/mainnet/spend-plan/v1\0'),Buffer.from(canonical(plan))])),
  walletPublicIdentity32:sha(Buffer.concat([Buffer.from('Smirk/wallet/WOW/mainnet/public-identity/v1\0'),Buffer.from(point+point,'hex')])),plan});
}
// A deliberately wrong change type for the synthetic primary wallet is the next
// guard after recipient parsing. It prevents preparation, entropy or signing.
for(const name of ['standard','subaddress']){
 const result=JSON.parse(wallet.validate_address(vectors[name]));assert.equal(result.success,true);assert.equal(result.data.valid,true);assert.equal(result.data.network,'mainnet');assert.equal(result.data.is_subaddress,name==='subaddress');assert.equal(result.data.has_payment_id,false);
 assert.throws(()=>wallet.prepare_wallet_wow_spend(context(vectors[name]),scalar,scalar),error=>String(error).includes('change is not exact owned subaddress'));
}
const integrated=JSON.parse(wallet.validate_address(vectors.integrated));
assert.equal(integrated.success,true);
assert.equal(integrated.data.network,'mainnet');
assert.equal(integrated.data.is_subaddress,false);
assert.equal(integrated.data.has_payment_id,true);
assert.throws(()=>wallet.prepare_wallet_wow_spend(context(vectors.integrated),scalar,scalar),error=>String(error).includes('integrated or featured address refused'));
for(const address of [vectors.obsolete,vectors.unknown,vectors.standard.slice(0,-1),vectors.subaddress.slice(0,-1)+(vectors.subaddress.endsWith('1')?'2':'1')]){
 assert.equal(JSON.parse(wallet.validate_address(address)).success,false);
 assert.throws(()=>wallet.prepare_wallet_wow_spend(context(address),scalar,scalar),error=>String(error).includes('WOW address invalid'));
}
scalar.fill(0);assert.deepEqual(files.map(name=>sha(read(name))),before);
console.log(JSON.stringify({kind:'synthetic-stock-receive-wallet-parser',standard:true,subaddress:true,integratedRecognized:true,obsoleteRefused:true,integratedSendRefused:true,invalidRefused:true,preparation:false,signing:false,walletGlueSha256:before[0],walletWasmSha256:before[1]}));
