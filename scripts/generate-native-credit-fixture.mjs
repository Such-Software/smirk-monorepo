/** Regenerate the public fundless vector from the vendored Rust scanner. */
import {readFileSync,writeFileSync}from'node:fs';
import{createHash}from'node:crypto';
import{spawnSync}from'node:child_process';
import{fileURLToPath}from'node:url';
import{firstNativeCreditFixture,creditFixtureBlock}from'../packages/e2e/fixtures/native-first-leader-credit-fixture.ts';
import{inspectWowneroCreditBlock}from'../packages/core/src/swaps/basicswap/native-wow-recipient-credit.ts';
const root=fileURLToPath(new URL('../',import.meta.url)),args=process.argv.slice(2),sha=x=>createHash('sha256').update(x).digest('hex');
if(args.length!==2||args[0]!=='--rust-reference'||!args[1].startsWith('/'))throw Error('Exact fundless Rust reference required.');
const fixture=firstNativeCreditFixture(),publicBlocks=JSON.parse(readFileSync(root+'crates/swap-core/tests/fixtures/wownero-hf20-public-evidence.json','utf8')).blocks;
const missingBlock=creditFixtureBlock(100,['ab'.repeat(32),'cd'.repeat(32)]);
fixture.referenceInput.blocks.push(missingBlock.blob,...publicBlocks.map(block=>block.blob));
const result=spawnSync(args[1],['--fundless'],{input:JSON.stringify(fixture.referenceInput),encoding:'utf8',timeout:10000,maxBuffer:65536});fixture.keys.privateViewKey.fill(0);
if(result.status!==0)throw Error('Fundless Rust reference refused.');
const reference=JSON.parse(result.stdout);if(reference.financialAuthority!==false||reference.transaction32!==fixture.identity.transaction32||reference.feeAtoms!=='501'||reference.outputs.length!==2)throw Error('Fundless differential reference differs.');
const expectedBlocks=[...fixture.evidence.blocks,missingBlock,...publicBlocks];
if(reference.blocks.length!==expectedBlocks.length)throw Error('Block reference count differs.');
for(const [i,block]of expectedBlocks.entries()){const parsed=inspectWowneroCreditBlock(block.blob),rust=reference.blocks[i];if(parsed.hash!==block.hash||rust.hash!==block.hash||rust.height!==block.height||JSON.stringify(parsed.transactions)!==JSON.stringify(rust.transactions))throw Error('Wownero block differential differs.');}
for(const [name,options,owned] of [['monero-full',{rctType:6},true],['wownero-wrong-full',{fullCommitment:true},false]]){
 const f=firstNativeCreditFixture(options);const r=spawnSync(args[1],['--fundless'],{input:JSON.stringify(f.referenceInput),encoding:'utf8',timeout:10000,maxBuffer:65536});f.keys.privateViewKey.fill(0);
 if(r.status!==0)throw Error('Fundless format control refused: '+name);const v=JSON.parse(r.stdout);
 if(v.financialAuthority!==false||v.transaction32!==f.identity.transaction32||(owned?v.outputs.length!==2:v.outputs.length!==0))throw Error('Fundless format control differs: '+name);
}
const stock=firstNativeCreditFixture({stockDummy:true});
const stockResult=spawnSync(args[1],['--fundless'],{input:JSON.stringify(stock.referenceInput),encoding:'utf8',timeout:10000,maxBuffer:65536});stock.keys.privateViewKey.fill(0);
if(stockResult.status!==0)throw Error('Fundless stock dummy reference refused.');
const stockReference=JSON.parse(stockResult.stdout);
if(stockReference.financialAuthority!==false||stockReference.transaction32!==stock.identity.transaction32||stockReference.feeAtoms!=='501'||stockReference.outputs.length!==1||stockReference.outputs[0].index!==1||stockReference.outputs[0].amountAtoms!=='10999999499')throw Error('Fundless stock dummy differential differs.');
const zeroOwned=firstNativeCreditFixture({ownedZero:true});
const zeroOwnedResult=spawnSync(args[1],['--fundless'],{input:JSON.stringify(zeroOwned.referenceInput),encoding:'utf8',timeout:10000,maxBuffer:65536});zeroOwned.keys.privateViewKey.fill(0);
if(zeroOwnedResult.status!==0)throw Error('Fundless stock owned-zero reference refused.');
const stockOwnedZeroReference=JSON.parse(zeroOwnedResult.stdout);
if(stockOwnedZeroReference.financialAuthority!==false||stockOwnedZeroReference.transaction32!==zeroOwned.identity.transaction32||stockOwnedZeroReference.outputs.length!==2||!stockOwnedZeroReference.outputs.some(row=>row.amountAtoms==='0'))throw Error('Fundless stock owned-zero differential differs.');
const sources=['packages/core/src/swaps/basicswap/native-wow-recipient-credit.ts','scripts/fixtures/first-native-credit-cross-check.rs','scripts/generate-native-credit-fixture.mjs','packages/e2e/fixtures/native-first-leader-credit-fixture.ts','crates/monero-oxide/monero-oxide/src/block.rs','crates/monero-oxide/monero-oxide/src/merkle.rs','crates/swap-core/tests/fixtures/wownero-hf20-public-evidence.json','crates/monero-oxide/monero-oxide/src/transaction.rs','crates/monero-oxide/monero-oxide/src/ringct.rs','crates/monero-oxide/monero-oxide/wallet/src/lib.rs','crates/monero-oxide/monero-oxide/wallet/src/scan.rs','crates/monero-oxide/monero-oxide/wallet/src/send/tx.rs','crates/monero-oxide/monero-oxide/ed25519/src/commitment.rs'];
const value={schema:1,purpose:'fundless-wownero-type8-reference-recipient-credit',signatureValid:false,financialAuthority:false,stockReference,stockOwnedZeroReference,sources:Object.fromEntries(sources.map(p=>[p,sha(readFileSync(root+p))])),reference};
writeFileSync(root+'packages/e2e/fixtures/native-first-leader-credit-reference.json',JSON.stringify(value,null,2)+'\n');
process.stdout.write(JSON.stringify({state:'fundless-reference-regenerated',transaction32:reference.transaction32,financialAuthority:false})+'\n');
