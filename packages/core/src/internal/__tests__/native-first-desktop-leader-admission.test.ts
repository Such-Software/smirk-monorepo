import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { FirstNativeLeaderRefusal, validateFirstNativeLeaderAdmission, validateFirstOriginalLeaderTerms, assertFirstNativeLeaderPlan } from '../native-first-leader-admission';
import { validateFirstDesktopLeaderAdmission } from '../native-first-desktop-leader-admission';
const h=(n:number)=>n.toString(16).padStart(64,'0');
function fixture(){return{schema:1,purpose:'first-native-ltc-leader',surface:'native-desktop-macos',platform:'macos',appIdentifier:'cash.smirk.wallet.native-first-leader',profile:'native-first-leader',encryptedHeaderDigest32:h(1),campaign32:h(2),case32:h(3),allocationDigest32:h(4),walletFingerprint:h(5),
  ltcAllocationAtoms:'203100',wowAllocationAtoms:'50000000100',proposal:{protocol_version:'7',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',time_valid:'900',lock_type:'2',lock_value:'172800',swap_type:'5',fee_from:'1000',fee_to:'260000000',deadline:'2000000000',message_nets:'nostr'},
  relayUrls:['wss://relay.example.invalid/'],discoveryRecipient33:'02'+'11'.repeat(32),backend:{url:'https://backend.example.invalid/api/v1',dialect:'namespaced',identity32:h(6)},
  source:{sourceCommit40:'1'.repeat(40),nativeInputsDigest32:h(7),productWasmDigest32:h(8),productGlueDigest32:h(9),walletWasmDigest32:h(10),algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1'},clientSourceCommit40:'2'.repeat(40),
  fees:{fundingAtoms:'100',successAtoms:'1000',refundAtoms:'101000',refundSpendAtoms:'101000',wowSweepAtoms:'100'}};}
test('desktop policy has fixed macOS identity and shared strict economics without browser admission',()=>{
  const input=fixture(),policy=validateFirstDesktopLeaderAdmission(input);assert(Object.isFrozen(policy));assert(Object.isFrozen(policy.proposal));
  assertFirstNativeLeaderPlan(policy,{amountAtoms:'101000',feeAtoms:'100'});assert.throws(()=>validateFirstNativeLeaderAdmission(input));
  for(const changed of [{...input,extensionId:'a'.repeat(32)},{...input,platform:'linux'},{...input,profile:'default'},{...input,appIdentifier:'cash.smirk.wallet'},{...input,encryptedHeaderDigest32:'0'.repeat(64)},
    {...input,ltcAllocationAtoms:'203099'},{...input,proposal:{...input.proposal,min_bid_amount:'100001'}},{...input,source:{...input.source,walletWasmDigest32:''}}])assert.throws(()=>validateFirstDesktopLeaderAdmission(changed));
  let reads=0;assert.throws(()=>validateFirstDesktopLeaderAdmission({...input,get encryptedHeaderDigest32(){reads++;return h(1);}}));assert.equal(reads,0);
});
test('configured desktop wallet requires ledger despite absent compiled client provenance',async()=>{
  const source=ts.createSourceFile('desktop.ts',await readFile(new URL('../native-first-desktop-leader-admission.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const selected=source.statements.filter(n=>ts.isFunctionDeclaration(n)||ts.isVariableStatement(n)&&!n.declarationList.declarations.some(d=>d.name.getText(source)==='firstDesktopLeaderAdmission'));
  const code=ts.transpileModule(selected.map(n=>n.getText(source)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replaceAll('export ','');
  const {clientSourceCommit40:_,...template}=fixture();
  const api=new Function('FirstNativeLeaderRefusal','firstNativeLeaderClientSourceIdentity','validateFirstOriginalLeaderTerms','firstDesktopLeaderAdmission',code+';return {current:currentFirstDesktopLeaderAdmission,managed:firstDesktopLeaderRequiresLedger};')(FirstNativeLeaderRefusal,()=>null,validateFirstOriginalLeaderTerms,template);
  assert.throws(api.current,error=>error instanceof FirstNativeLeaderRefusal&&error.cause==='source');assert.equal(api.managed(template.walletFingerprint),true);assert.equal(api.managed(h(99)),false);
});
