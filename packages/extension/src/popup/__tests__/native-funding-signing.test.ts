import './_chrome-stub';
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { Address, OutScript, Transaction } from '@scure/btc-signer';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { WalletKeystore, InMemoryStorage, generateMnemonicPhrase } from '@smirk/core';
import { initialize } from '@smirk/wasm';
import { writeSessionCache } from '../session-cache';
import { ensureSessionSecrets } from '../session-signing';
import { signUtxoSessionTransaction } from '../utxo-session-signing';

const LTC={bech32:'ltc',pubKeyHash:0x30,scriptHash:0x32,wif:0xb0};
before(async()=>{
 (chrome as unknown as {runtime:{getURL:(path:string)=>string}}).runtime={getURL:path=>path};
 await initialize(await readFile(new URL('../../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm',import.meta.url)));
});
async function actualSigner(){
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='signSettlementFundingPlan');assert(node);
 const code=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 return new Function('Address','OutScript','LTC','bytesToHex','hexToBytes','signUtxoSessionTransaction','fail',code+';return signSettlementFundingPlan;')(Address,OutScript,LTC,bytesToHex,hexToBytes,signUtxoSessionTransaction,()=>{throw new Error('funding plan refused');});
}
async function actualFundingPrefix(owner:WalletKeystore,wallet:Awaited<ReturnType<WalletKeystore['unlock']>>) {
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let initializer:ts.Expression|undefined;
 const visit=(node:ts.Node)=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='withInitialFunding')initializer=node.initializer;ts.forEachChild(node,visit);};visit(tree);assert(initializer);
 const code=ts.transpileModule('const prefix='+initializer.getText(tree)+';',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const events:string[]=[],file={},verified={},host={},fundingActions=new WeakMap(),check=()=>owner.assertUnlockedWallet(wallet);
 const metadata={watchAcknowledged:true,fundingValidUntil:'2000000000',messageExpiresAt:{msg4:'2000000000',msg5:'2000000000'},capsuleDigest32:'12'.repeat(32),wowWatchAddress:'synthetic'};
 const lease={mode:'ledger',assertCurrent:check,reserveProtocolFunding(){events.push('reserve');return Object.freeze({synthetic:true});}};
 const original={wallet,file,verified,foregroundEpoch:{capture:()=>({assertCurrent:check,signal:new AbortController().signal})},checkOwner(){check();return 100;},beginStage:check,consumeStage:check,assertStage:check,acquireLedger:async()=>{check();events.push('lease');return lease;},releaseLedger:async()=>{},endStage(){}};
 const dependencies={original,host,fundingActions,ordinaryMakerOwners:new WeakMap(),ensureSessionSecrets,leaderReadyBackupFileView:()=>({phase:'verified'}),settlementBackupArtifact:async()=>({assertCurrent:check}),current:()=>metadata,previewLeaderFunding:()=>({amountAtoms:'110000',feeAtoms:'1000',changeAtoms:'289000',lockTxid:'34'.repeat(32)}),foreground:check,uint:BigInt,settlementConfirmation:async()=>{events.push('confirmation');},amount:()=>'',api:{getBaseUrl:()=>''},authorizeSwapSettlement:async()=>{events.push('password');},readyBackupMetadata:()=>metadata,native:{metadata:()=>'',assertFundingWindow:check,takeFundingBinding:()=>({})},assertBackupMetadataUnchanged:check,refreshForFunding:async(_session:unknown,_capsule:unknown,action:{continuity:object})=>{assert(wallet.sessionSecrets?.ltc,'scoped signing custody must exist before the Watch refresh');events.push('watch');action.continuity={};},bindLeaderFundingLease:async()=>check(),projectInitialFundingReleaseRefusal:()=>undefined,abandonLeaderFundingContinuity:()=>{},fail:()=>{throw new Error('funding refused');},refusal:(error:unknown)=>error};
 const run=new Function(...Object.keys(dependencies),'let busy=false,closed=false,backupFailed=false,canFund=true,backupFile=original.file,verifiedBackup=original.verified,retirementFailed=false;'+code+';return prefix;')(...Object.values(dependencies));
 return {run,events};
}
test('actual funding action initializes zero-cache unlock custody before Watch and signs the unchanged plan',async()=>{
 const owner=new WalletKeystore(new InMemoryStorage()),password=crypto.randomUUID();
 await owner.createWallet({mnemonic:generateMnemonicPhrase(),password,iterations:1000});await owner.lock();
 const wallet=await owner.unlock(password),sign=await actualSigner();
 try{
  await writeSessionCache(wallet,0);assert(wallet.sessionSecrets===undefined);assert(wallet.seed);
  const ownerScript=bytesToHex(OutScript.encode(Address(LTC).decode(wallet.addresses.ltc)));
  const plan={schema:1,version:2,lockTime:0,inputs:[{txid:'01'.repeat(32),vout:0,valueAtoms:'400000',ownerScript,sequence:0xfffffffd}],outputs:[{script:'0020'+'02'.repeat(32),valueAtoms:'110000'},{script:ownerScript,valueAtoms:'289000'}],amountAtoms:'110000',feeAtoms:'1000',feeRate:1};
  let denied=false;try{sign(wallet,plan);}catch(error){denied=error instanceof Error&&error.message==='Account signing keys are unavailable. Unlock the wallet again.';}
  assert(denied,'actual signer refuses a freshly unlocked wallet when no grace cache initializes its account');
  const prefix=await actualFundingPrefix(owner,wallet);
  const wire=await prefix.run(false,async()=>sign(wallet,plan),()=>assert.fail('no synthetic denial'));
  assert.deepEqual(prefix.events,['confirmation','password','watch','lease','reserve']);assert.equal(wallet.sessionExpiresAtMs,undefined);
  const signed=Transaction.fromRaw(hexToBytes(wire)),unsigned=new Transaction({version:2,lockTime:0,allowUnknownOutputs:true});
  for(const row of plan.inputs)unsigned.addInput({txid:row.txid,index:row.vout,sequence:row.sequence});
  for(const row of plan.outputs)unsigned.addOutput({script:hexToBytes(row.script),amount:BigInt(row.valueAtoms)});
  assert.equal(bytesToHex(sha256(sha256(signed.unsignedTx))),bytesToHex(sha256(sha256(unsigned.unsignedTx))));
  assert(signed.getInput(0).finalScriptWitness?.length);
 }finally{await owner.lock();}
});
