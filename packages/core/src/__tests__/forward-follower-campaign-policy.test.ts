import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {currentForwardFollowerCampaign} from '../internal/native-forward-follower-campaign';
import {canonicalJson} from '../state/session-state';

test('campaign selection is closed by default',()=>assert.equal(currentForwardFollowerCampaign(),null));
test('campaign parser accepts only the exact reviewed forward policies, plain data and bounded relays',async()=>{
 const text=await readFile(new URL('../internal/native-forward-follower-campaign.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('campaign.ts',text,ts.ScriptTarget.Latest,true);
 const names=new Set(['data','digest','endpoint','parseForwardFollowerCampaign']);
 const body=tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name&&names.has(node.name.text)).map(node=>node.getText(tree).replace(/^export /,''));
 const code=ts.transpileModule(body.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const source={nativeInputsDigest32:'21'.repeat(32),productWasmDigest32:'32'.repeat(32),productGlueDigest32:'43'.repeat(32),walletWasmDigest32:'54'.repeat(32),algorithmId:'BasicSwap/LTC-WOW/follower-recovery/v1'};
 const limits={ltcPrincipalAtoms:'100',wowPrincipalAtoms:'200',wowDepositFeeAtoms:'10'},extensionId='a'.repeat(32);
 const initial={surface:'browser',extensionId,source,limits},historical={surface:'browser',extensionId,source};
 const run=new Function('canonicalJson','currentOrdinaryFollowerAdmission','currentHistoricalFollowerSupport','fail',code+';return parseForwardFollowerCampaign;')
  (canonicalJson,()=>initial,()=>historical,()=>{throw Error('refused');});
 const candidate=()=>({schema:1,purpose:'forward-follower-campaign',reviewSha256:'65'.repeat(32),walletFingerprint:'76'.repeat(32),extensionId,
  reviewedAtMs:Date.now()-1000,expiresAtMs:Date.now()+300000,backend:{url:'https://backend.example/',dialect:'flat'},relayUrls:['wss://relay.example/'],source,limits});
 const accepted=run(candidate());assert(Object.isFrozen(accepted)&&Object.isFrozen(accepted.relayUrls)&&Object.isFrozen(accepted.backend));
 for(const changes of [{walletFingerprint:'0'.repeat(64)},{extensionId:'b'.repeat(32)},{source:{...source,productWasmDigest32:'87'.repeat(32)}},
  {limits:{...limits,wowDepositFeeAtoms:'11'}},{reviewedAtMs:1,expiresAtMs:86400002},{backend:{url:'https://user@backend.example/',dialect:'flat'}},
  {relayUrls:['ws://remote.example/']},{relayUrls:['wss://relay.example/','wss://relay.example/']}])assert.throws(()=>run({...candidate(),...changes}));
 let reads=0;const poisoned={...source};Object.defineProperty(poisoned,'walletWasmDigest32',{get(){reads++;throw Error('getter executed');},enumerable:true});
 assert.throws(()=>run({...candidate(),source:poisoned}));assert.equal(reads,0);
 const relay=['wss://relay.example/'];Object.defineProperty(relay,'0',{get(){reads++;throw Error('getter executed');}});
 assert.throws(()=>run({...candidate(),relayUrls:relay}));assert.equal(reads,0);
});
