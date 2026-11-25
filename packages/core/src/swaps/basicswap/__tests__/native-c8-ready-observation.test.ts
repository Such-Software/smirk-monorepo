import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {canonicalJson} from '../../../state/session-state';

test('C8 Ready observation authenticates the exact original live row and unsigned hold before retiring',async()=>{
 const source=await readFile(new URL('../native-c8-ready-observation.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('observation.ts',source,ts.ScriptTarget.Latest,true);
 const overrides=new Set(['reviewedC8ReadyRead','requestIdentitySha256','stockExpirySha256','ownedInputSha256','archiveSha256']);
 const text=tree.statements.filter(node=>!ts.isImportDeclaration(node)&&(!ts.isVariableStatement(node)||
   !node.declarationList.declarations.some(declaration=>overrides.has(declaration.name.getText(tree)))))
   .map(node=>node.getText(tree).replace(/^export /,'')).join('\n');
 const code=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const enc=new TextEncoder(),h=(n:number)=>n.toString(16).padStart(64,'0');
 const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
 const body=(value:unknown)=>enc.encode(canonicalJson(value));
 const wallet={fingerprint:h(4)}, backendUrl='https://api.smirk.cash/api/v1', apiStyle='namespaced';
 const identity={unsignedLockTxid:h(8),unsignedLockWireSha256:h(9),originalInputSha256:h(10)};
 const metadata={unsignedLockTxid:identity.unsignedLockTxid,fundingObserved:false,checkpointDigest32:h(5)};
 const request={schema:1,kind:'c8-retired-native-request-identity',caseId:h(11),descriptorDigest32:h(12),
   metadataDigest32:hash(body(metadata)),requestSha256:'6dfaf0948457e14d8dc62c03b4601adfbc0441498c97f6015a141e1d1bf0efbd',financialAuthority:false};
 const record={id:request.caseId,kind:'case',phase:'Ready',capsule:{digest32:metadata.checkpointDigest32},revision:4};
 const archive=Uint8Array.of(1,2,3),requestIdentity=body(request);
 const stock={schema:1,kind:'c8-owned-input-and-unsigned-lock',case32:'c8cfb9a6d052b69d963627ea1b52ce1f343b5695e932b129500efd83cdffb31b',
   expirySha256:h(13),ownedInputUnspentWithMempool:true,financialAuthority:false,observedAt:1,identity};
 const ownedInput=body(stock);
 for (const fault of ['none','closed','different-receipt','late-record','late-hold','persisted-backend','retirement']) {
  const retired = new Set<string>();
  let opened=0, recordReads=0, holdReads=0;
  class Store {
   constructor() {opened++;}
   async readBackendSelection() {return {url:backendUrl,apiStyle:fault==='persisted-backend'?'flat':apiStyle};}
   async readCase(id:string) {assert.equal(id,request.caseId);recordReads++;
    return fault==='late-record'&&recordReads===2 ? {...record,revision:5} : record;}
   async close() {retired.add('store');}
  }
  const parameters={
   reviewedC8ReadyRead:fault==='closed'?null:{walletFingerprint:wallet.fingerprint,expiresAt:Date.now()+10000},
   requestIdentitySha256:hash(requestIdentity),ownedInputSha256:hash(ownedInput),stockExpirySha256:stock.expirySha256,archiveSha256:hash(archive),
   canonicalJson,bytesToHex:(x:Uint8Array)=>Buffer.from(x).toString('hex'),hexToBytes:(x:string)=>Buffer.from(x,'hex'),
   sha256:(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest(),
   api:{getBaseUrl:()=>backendUrl,getWalletApiStyle:()=>apiStyle,getBackendGeneration:()=>2},
   SettlementStore:Store,validateSettlementDescriptor:()=>({backendIdentity32:h(20)}),settlementBackendIdentity:()=>h(20),
   WalletKeystore:{utxoSpendGateFor:()=>({openBackupSnapshot:async()=>({
     read:async()=>{holdReads++;return {};},
     close:async()=>{retired.add('ledger');if(fault==='retirement')throw Error('test-ledger-retirement');},
   })})},
   leaderSettlementFundingPhase:(_:unknown,__:unknown,actual:unknown)=>{assert.deepEqual(actual,identity);return {
    state:fault==='late-hold'&&holdReads===2?'ExactBroadcastIntent':'ReservedUnsigned',originalInputMatched:true,capsuleDigest32:null,
   };},
  };
  const owner={
   assertUnlockedWallet(actual:unknown){assert.equal(actual,wallet);},
   async captureNativeSettlementBackupCodec() {
    opened++;
    return {openPreservedCreatedFile:async(bytes:Uint8Array)=>{
      assert.deepEqual(bytes,archive);
      return {fingerprint:wallet.fingerprint,selected:{caseId:request.caseId,descriptorDigest32:request.descriptorDigest32,descriptorJson:'sealed'},
        nativeMetadata:metadata,components:{settlement:{cases:[{id:request.caseId,kind:'case',ciphertextHex:'01'}]}}};
     },close:()=>retired.add('archive')};
   },
   captureSettlementCodec:async()=>({open:()=>record}),
  };
  const observe=new Function(...Object.keys(parameters),code+'\nreturn observeOriginalC8Ready;')(...Object.values(parameters));
  const output=observe(owner,wallet,{archive,requestIdentity,ownedInput:fault==='different-receipt'?Uint8Array.of(5):ownedInput,
    signal:new AbortController().signal});
  if(fault==='none'){
    const result=await output;
    assert.equal(result.identitySha256,hash(body(identity)));
    assert.equal(result.caseId,request.caseId);
    assert.equal(result.noFundingIntent,true);
    assert.equal(result.financialAuthority,false);
    assert.strictEqual(result.unsignedLockTxid,undefined);
    assert.deepEqual(retired,new Set(['archive','ledger','store']));
    assert.equal(recordReads,2);
    assert.equal(holdReads,2);
  }else{
    await assert.rejects(output);
    if(fault==='closed'||fault==='different-receipt')assert.equal(opened,0);
    else assert(retired.has('archive')&&retired.has('store'));
  }
 }
});
