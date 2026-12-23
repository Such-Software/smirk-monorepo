import {utxoLedgerNetwork} from '../../../../core/src/payments/utxo-spend-ledger';
import './_chrome-stub';
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { Address, OutScript, Transaction } from '@scure/btc-signer';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { LEGACY_NATIVE_CHAIN_PAIR, WalletKeystore, InMemoryStorage, generateMnemonicPhrase } from '@smirk/core';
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
 return new Function('utxoLedgerNetwork','Address','OutScript','LTC','bytesToHex','hexToBytes','signUtxoSessionTransaction','fail',code+';return signSettlementFundingPlan;')(utxoLedgerNetwork,Address,OutScript,LTC,bytesToHex,hexToBytes,signUtxoSessionTransaction,()=>{throw new Error('funding plan refused');});
}
type FundingFixtureOptions={mode?:'single'|'multi';prior?:readonly string[];changedAfterConsent?:boolean;proofFailure?:boolean;retirementFailure?:boolean};
async function actualFundingPrefix(owner:WalletKeystore,wallet:Awaited<ReturnType<WalletKeystore['unlock']>>,options:FundingFixtureOptions={}) {
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let initializer:ts.Expression|undefined;
 const visit=(node:ts.Node)=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='withInitialFunding')initializer=node.initializer;ts.forEachChild(node,visit);};visit(tree);assert(initializer);
 const code=ts.transpileModule('const prefix='+initializer.getText(tree)+';',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const events:string[]=[],file={},verified={},host={},fundingActions=new WeakMap(),check=()=>owner.assertUnlockedWallet(wallet);
 const mode=options.mode??'single',prior=options.prior??[];let consented=false,transferred=false;
 const metadata={watchAcknowledged:true,fundingValidUntil:'2000000000',messageExpiresAt:{msg4:'2000000000',msg5:'2000000000'},capsuleDigest32:'12'.repeat(32),wowWatchAddress:'synthetic'};
 const lease={mode:'ledger',assertCurrent:check,reserveProtocolFunding(){events.push('reserve');return Object.freeze({synthetic:true});}};
 const original={pair:LEGACY_NATIVE_CHAIN_PAIR,wallet,file,verified,settlementRelays:Object.freeze(['wss://relay.example.invalid/']),foregroundEpoch:{capture:()=>({assertCurrent:check,signal:new AbortController().signal})},checkOwner(){check();return 100;},beginStage:check,consumeStage:check,assertStage:check,acquireLedger:async()=>{check();events.push('lease');return lease;},releaseLedger:async()=>{},endStage(){}};
 const dependencies={original,host,fundingActions,initialMode:mode,ordinaryMakerOwners:new WeakMap(),ensureSessionSecrets,
  leaderReadyBackupFileView:()=>({phase:'verified'}),settlementBackupArtifact:async()=>({assertCurrent:check}),current:()=>metadata,
  previewLeaderFunding:()=>({amountAtoms:'110000',feeAtoms:'1000',changeAtoms:'289000',lockTxid:'34'.repeat(32)}),foreground:check,uint:BigInt,
  readLeaderPriorBackupCases:async()=>{check();events.push('prior-read');return consented&&options.changedAfterConsent?[...prior,'changed-case']:prior;},canonicalJson:JSON.stringify,
  settlementConfirmation:async()=>{events.push('confirmation');},amount:()=>'',api:{getBaseUrl:()=>''},
  authorizeSwapSettlement:async()=>{events.push('password');consented=true;},readyBackupMetadata:()=>metadata,
  native:{metadata:()=>'',assertFundingWindow:check,takeFundingBinding:()=>({})},assertBackupMetadataUnchanged:check,
  // Model only prior-proof ownership. These objects are not native proof authority.
  capturePriorSettledProofs:async(ids:readonly string[],relaySource:()=>readonly string[],current:()=>void,signal:AbortSignal)=>{
   current();assert.deepEqual(relaySource(),original.settlementRelays);assert.equal(signal.aborted,false);assert(consented);assert.deepEqual(ids,prior);events.push('prior-capture');
   if(options.proofFailure)throw new Error('synthetic prior proof unavailable');
   return {transfer(){current();assert.equal(transferred,false);transferred=true;events.push('prior-transfer');return [];},
    async close(){events.push('prior-close');if(options.retirementFailure)throw new Error('synthetic prior retirement unknown');}};
  },
  refreshForFunding:async(_session:unknown,_capsule:unknown,action:{continuity:object;mode:string;takePriorProofs?:()=>unknown})=>{
   assert(wallet.sessionSecrets?.ltc,'scoped signing custody must exist before the Watch refresh');
   assert.equal(action.mode,mode);if(mode==='multi'){assert(action.takePriorProofs);action.takePriorProofs();}else assert.equal(action.takePriorProofs,undefined);
   events.push('watch');action.continuity={};
  },bindLeaderFundingLease:async()=>check(),projectInitialFundingReleaseRefusal:()=>undefined,abandonLeaderFundingContinuity:()=>{},
  fail:()=>{throw new Error('funding refused');},refusal:(error:unknown)=>error};
 const run=new Function(...Object.keys(dependencies),'let busy=false,closed=false,backupFailed=false,canFund=true,backupFile=original.file,verifiedBackup=original.verified,backupMode=initialMode,retirementFailed=false;'+code+';return prefix;')(...Object.values(dependencies));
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
  const ownership={coins:[{...plan.inputs[0],value:400000,masterPath:"m/84'/2'/0'/0/0",address:wallet.addresses.ltc}],changeAddress:wallet.addresses.ltc};
  let denied=false;try{sign(wallet,plan,ownership);}catch(error){denied=error instanceof Error&&error.message==='Account signing keys are unavailable. Unlock the wallet again.';}
  assert(denied,'actual signer refuses a freshly unlocked wallet when no grace cache initializes its account');
  const prefix=await actualFundingPrefix(owner,wallet);
  const wire=await prefix.run(false,async()=>sign(wallet,plan,ownership),()=>assert.fail('no synthetic denial'));
  assert.deepEqual(prefix.events,['prior-read','confirmation','password','prior-read','watch','lease','reserve']);assert.equal(wallet.sessionExpiresAtMs,undefined);
  const signed=Transaction.fromRaw(hexToBytes(wire)),unsigned=new Transaction({version:2,lockTime:0,allowUnknownOutputs:true});
  for(const row of plan.inputs)unsigned.addInput({txid:row.txid,index:row.vout,sequence:row.sequence});
  for(const row of plan.outputs)unsigned.addOutput({script:hexToBytes(row.script),amount:BigInt(row.valueAtoms)});
  assert.equal(bytesToHex(sha256(sha256(signed.unsignedTx))),bytesToHex(sha256(sha256(unsigned.unsignedTx))));
  assert(signed.getInput(0).finalScriptWitness?.length);
 }finally{await owner.lock();}
});

async function fundingWalletFixture(work:(owner:WalletKeystore,wallet:Awaited<ReturnType<WalletKeystore['unlock']>>)=>Promise<void>){
 const owner=new WalletKeystore(new InMemoryStorage()),password=crypto.randomUUID();
 const wallet=await owner.createWallet({mnemonic:generateMnemonicPhrase(),password,iterations:1000});
 try{await work(owner,wallet);}finally{await owner.lock();}
}
test('actual multi-case funding prefix captures fresh prior proofs after consent and retires their holder',async()=>{
 await fundingWalletFixture(async(owner,wallet)=>{
  const f=await actualFundingPrefix(owner,wallet,{mode:'multi',prior:['prior-case']});
  const result=await f.run(false,async()=>{f.events.push('proceed');return 'synthetic-result';},()=>assert.fail('unexpected denial'));
  assert.equal(result,'synthetic-result');
  assert.deepEqual(f.events,['prior-read','confirmation','password','prior-read','prior-capture','prior-transfer','watch','lease','reserve','proceed','prior-close']);
 });
});
test('actual funding prefix refuses a changed prior set or unavailable fresh proof before Watch and reserve',async()=>{
 for(const option of [{changedAfterConsent:true},{proofFailure:true}])await fundingWalletFixture(async(owner,wallet)=>{
  const f=await actualFundingPrefix(owner,wallet,{mode:'multi',prior:['prior-case'],...option});
  await assert.rejects(f.run(false,async()=>assert.fail('no signing or dispatch'),()=>assert.fail('unexpected denial')));
  assert.deepEqual(f.events,option.changedAfterConsent?['prior-read','confirmation','password','prior-read']:['prior-read','confirmation','password','prior-read','prior-capture']);
 });
});
test('actual funding prefix refuses single/multi backup mismatch before consent',async()=>{
 for(const option of [{mode:'single' as const,prior:['prior-case']},{mode:'multi' as const,prior:[]}])await fundingWalletFixture(async(owner,wallet)=>{
  const f=await actualFundingPrefix(owner,wallet,option);
  await assert.rejects(f.run(false,async()=>assert.fail('no signing or dispatch'),()=>assert.fail('unexpected denial')));
  assert.deepEqual(f.events,['prior-read']);
 });
});
test('actual multi-case funding prefix does not report success when prior holder retirement fails',async()=>{
 await fundingWalletFixture(async(owner,wallet)=>{
  const f=await actualFundingPrefix(owner,wallet,{mode:'multi',prior:['prior-case'],retirementFailure:true});let proceeded=false;
  await assert.rejects(f.run(false,async()=>{proceeded=true;},()=>assert.fail('unexpected denial')),AggregateError);
  assert.equal(proceeded,true);assert.equal(f.events.at(-1),'prior-close');
 });
});
