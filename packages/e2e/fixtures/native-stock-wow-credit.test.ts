import test from 'node:test';
import assert from 'node:assert/strict';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {firstNativeCreditFixture,creditFixtureBlock} from './native-first-leader-credit-fixture';
import {verifyStockLeaderWowCredit} from './native-first-leader-credit';

/** Disposable unsigned synthetic stock/wallet/daemon shapes. No live RPC. */
function fixture(){
 const f=firstNativeCreditFixture({stockDummy:true}),offer='1'.repeat(56),bid='2'.repeat(56),lock='3'.repeat(64),addr=f.identity.destination;
 const daemon={status:'OK',nettype:'mainnet',untrusted:false,height:f.evidence.tip_height+1,top_block_hash:f.evidence.tip_hash};
 const input={case32:'a'.repeat(64),offerId28:offer,bidId28:bid,
  native:{role:'forward-requester-follower' as const,direction:'LtcForWow' as const,offerId28:offer,bidId28:bid,session32:f.identity.session32,depositTransaction32:lock,depositWireDigest32:'4'.repeat(64)},
  stock:{network:'mainnet' as const,expectedSeedBefore:true,expectedSeedAfter:true,primaryBefore:{address:addr},primaryAfter:{address:addr},primaryAddressSha256:bytesToHex(sha256(new TextEncoder().encode(addr))),offerId28:offer,bidId28:bid,lockTransaction32:lock,sweepTransaction32:f.identity.transaction32,sweepWireDigest32:f.identity.wireDigest32,principalAtoms:f.identity.principalAtoms,maxSweepFeeAtoms:f.identity.maxFeeAtoms,graph:{bid:{bid_id:bid,offer_id:offer},swap:{bid_id:bid,b_lock_tx_id:lock},lock:{bid_id:bid,tx_type:12,txid:lock,spend_txid:f.identity.transaction32}}},
  daemonBefore:{...daemon},daemonAfter:{...daemon},evidence:f.evidence,publicViewKey:f.keys.publicViewKey,publicSpendKey:f.keys.publicSpendKey};
 return {input,key:f.keys.privateViewKey};
}
test('stock leader receipt uses the real Core wire, block and recipient verifier without claiming native signing',()=>{
 const {input,key}=fixture(),receipt=verifyStockLeaderWowCredit(input,key);
 assert.ok(key.every(v=>v===0));assert.equal(receipt.daemonWireDigestMatched,true);assert.equal(receipt.recipientOwnershipVerified,true);assert.equal(receipt.ownedAmountCommitmentsVerified,true);
 assert.equal(receipt.chainTrust,'selected-backend-daemon');assert.equal(receipt.chainworkVerified,false);assert.equal(receipt.financialAuthority,false);
 assert.equal(receipt.unownedOutputCount,1);assert.equal(receipt.nonOwnedOutputAmountsVerified,false);assert.equal(receipt.stockOwnerVerified,false);assert.equal(receipt.nativeCausalityVerified,false);assert.equal(receipt.stockCustodyVerified,false);assert.equal(receipt.settlementVerified,false);
 assert.equal('nativeSignedWireMatched' in receipt,false);assert.equal('privateViewKey' in receipt,false);
});
test('wallet, native causal IDs, stock sweep, daemon, block membership and fee mismatches refuse and clear the borrowed bytes',()=>{
 const changes:Array<(f:ReturnType<typeof fixture>)=>void>=[
  f=>{f.input.stock.expectedSeedBefore=false;},f=>{f.input.stock.expectedSeedAfter=false;},f=>{f.input.stock.primaryAfter.address+='1';},
  f=>{f.input.stock.primaryAddressSha256='9'.repeat(64);},f=>{f.input.native.bidId28='9'.repeat(56);},f=>{f.input.stock.offerId28='9'.repeat(56);},
  f=>{f.input.stock.lockTransaction32='9'.repeat(64);},f=>{f.input.stock.graph.swap.b_lock_tx_id='9'.repeat(64);},f=>{f.input.stock.graph.lock.spend_txid='9'.repeat(64);},f=>{f.input.stock.graph.lock.tx_type=13;},f=>{f.input.stock.sweepTransaction32='9'.repeat(64);},f=>{f.input.stock.sweepWireDigest32='9'.repeat(64);},
  f=>{f.input.daemonAfter.top_block_hash='9'.repeat(64);},f=>{f.input.daemonBefore.untrusted=true;},f=>{f.input.daemonAfter.height++;},
  f=>{f.input.evidence.blocks[0]=creditFixtureBlock(100,['ab'.repeat(32)]);},f=>{f.input.stock.maxSweepFeeAtoms='500';},
  f=>{f.key[0]=8;},f=>{f.input.publicSpendKey[0]=(f.input.publicSpendKey[0]??0)^1;}
 ];
 for(const [i,change] of changes.entries()){const f=fixture();change(f);assert.throws(()=>verifyStockLeaderWowCredit(f.input,f.key),e=>{assert.equal((e as Error).message,'Stock WOW recipient comparison refused.');return true;},`mutation ${i}`);assert.ok(f.key.every(v=>v===0));}
});
test('insufficient confirmations and unsupported shape remain unknown, not credit',()=>{
 const f=fixture(),block=creditFixtureBlock(108,['cd'.repeat(32)]);f.input.evidence.blocks[1]=block;f.input.evidence.tip_height=108;f.input.evidence.tip_hash=block.hash;
 for(const tip of [f.input.daemonBefore,f.input.daemonAfter]){tip.height=109;tip.top_block_hash=block.hash;}
 assert.throws(()=>verifyStockLeaderWowCredit(f.input,f.key));assert.ok(f.key.every(v=>v===0));
});

test('short-lived verifier consumes a bounded private pipe and never returns its input bytes',async()=>{
 const {spawnSync}=await import('node:child_process'),{fileURLToPath}=await import('node:url');
 const worker=fileURLToPath(new URL('./stock-wow-credit-worker.ts',import.meta.url));
 const f=fixture(),key=Buffer.from(f.key),json=Buffer.from(JSON.stringify({...f.input,publicViewKey:bytesToHex(f.input.publicViewKey),publicSpendKey:bytesToHex(f.input.publicSpendKey)}));
 const header=Buffer.alloc(4);header.writeUInt32BE(json.length);const run=(parts:Buffer[])=>spawnSync(process.execPath,['--import','tsx',worker],{input:Buffer.concat(parts),encoding:'utf8',timeout:5000,maxBuffer:131072});
 try{
  const pass=run([header,json,key]);assert.equal(pass.status,0);assert.equal(pass.stderr,'');const result=JSON.parse(pass.stdout);assert.equal(result.ok,true);assert.equal(result.receipt.stockOwnerVerified,false);
  assert.equal(pass.stdout.includes(key.toString('hex')),false);assert.equal(pass.stderr.includes(key.toString('hex')),false);
  const extraJson=Buffer.from(JSON.stringify({...f.input,publicViewKey:bytesToHex(f.input.publicViewKey),publicSpendKey:bytesToHex(f.input.publicSpendKey),privateViewKey:'SYNTHETIC_PRIVATE_SENTINEL'}));const extraHeader=Buffer.alloc(4);extraHeader.writeUInt32BE(extraJson.length);
  const extraField=run([extraHeader,extraJson,key]);assert.notEqual(extraField.status,0);assert.deepEqual(JSON.parse(extraField.stdout),{ok:false,cause:'stock_credit_unknown'});assert.equal(extraField.stdout.includes('SYNTHETIC_PRIVATE_SENTINEL'),false);assert.equal(extraField.stderr.includes('SYNTHETIC_PRIVATE_SENTINEL'),false);
  const incomplete=run([header,json,key.subarray(0,31)]);assert.notEqual(incomplete.status,0);assert.deepEqual(JSON.parse(incomplete.stdout),{ok:false,cause:'stock_credit_unknown'});assert.equal(incomplete.stderr,'');
  const trailing=run([header,json,key,Buffer.alloc(1)]);assert.notEqual(trailing.status,0);assert.deepEqual(JSON.parse(trailing.stdout),{ok:false,cause:'stock_credit_unknown'});
  const oversized=Buffer.alloc(4);oversized.writeUInt32BE(8*1024*1024+1);const denied=run([oversized]);assert.notEqual(denied.status,0);assert.deepEqual(JSON.parse(denied.stdout),{ok:false,cause:'stock_credit_unknown'});
 }finally{key.fill(0);f.key.fill(0);}
});

test('the real bounded parent and verifier complete together and clear the private transfer buffer',async()=>{
 const {spawnSync}=await import('node:child_process'),{fileURLToPath}=await import('node:url'),{realpathSync,mkdtempSync,rmSync}=await import('node:fs'),{tmpdir}=await import('node:os'),{join}=await import('node:path'),{buildSync}=await import('esbuild');
 const root=fileURLToPath(new URL('../../../',import.meta.url)),source=fileURLToPath(new URL('./stock-wow-credit-worker.ts',import.meta.url)),dir=mkdtempSync(join(realpathSync(tmpdir()),'stock-credit-bundle-')),worker=join(dir,'worker.mjs');
 buildSync({entryPoints:[source],outfile:worker,bundle:true,platform:'node',format:'esm',target:'node22',logLevel:'silent'});
 const f=fixture(),key=Buffer.from(f.key),json=Buffer.from(JSON.stringify({...f.input,publicViewKey:bytesToHex(f.input.publicViewKey),publicSpendKey:bytesToHex(f.input.publicSpendKey)})),header=Buffer.alloc(4);header.writeUInt32BE(json.length);
 const code=`import hashlib,importlib.util,json,resource,sys,time\nresource.setrlimit(resource.RLIMIT_CORE,(0,resource.getrlimit(resource.RLIMIT_CORE)[1]))\nfrom pathlib import Path\nroot=Path(sys.argv[3]);source=root/'scripts/inspect-basicswap-stock-wow-recipient.py';spec=importlib.util.spec_from_file_location('test_producer',source);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)\ndef fixture_admission(*,modern=False):\n assert modern is False\nm.require_credit_admission=fixture_admission # Synthetic fixture bypass, never an admission.\nnode=Path(sys.argv[1]);worker=Path(sys.argv[2]);sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()\nn=int.from_bytes(sys.stdin.buffer.read(4),'big');public=sys.stdin.buffer.read(n);key=bytearray(sys.stdin.buffer.read(32))\ntry:\n r=m.run_fixed_credit_worker(node,sha(node),worker,sha(worker),root,public,key,time.monotonic()+10,lambda:None)\n print(json.dumps({'ok':True,'zeroed':not any(key),'owner':r['stockOwnerVerified'],'custody':r['stockCustodyVerified']}))\nexcept BaseException:\n print('{"ok":false}')\n sys.exit(1)\n`;
 try{const result=spawnSync('/usr/bin/python3',['-I','-B','-c',code,realpathSync(process.execPath),worker,root],{input:Buffer.concat([header,json,key]),encoding:'utf8',timeout:15000,maxBuffer:131072});
  assert.equal(result.status,0);assert.equal(result.stderr,'');assert.deepEqual(JSON.parse(result.stdout),{ok:true,zeroed:true,owner:false,custody:false});
  assert.equal(result.stdout.includes(key.toString('hex')),false);
 }finally{key.fill(0);f.key.fill(0);rmSync(dir,{recursive:true,force:true});}
});
