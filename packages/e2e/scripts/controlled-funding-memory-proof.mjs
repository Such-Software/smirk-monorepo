/** Fictional RAM wallet only. No account, book, profile, Vault, send or network. */
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve,join } from 'node:path';
import { validateControlledFundingMemoryProducer,loadControlledFundingMemoryProducer } from './controlled-funding-memory-producer.mjs';
const ROOT=resolve(fileURLToPath(new URL('../../../',import.meta.url))),hash=raw=>createHash('sha256').update(raw).digest('hex');
let phase='arguments',mnemonic='',material,fetchBefore,networkCalls=0,keyRef,out;
try{
 const args=process.argv.slice(2);if(args.length!==6||args[0]!=='--producer'||args[2]!=='--wallet-pkg'||args[4]!=='--out')throw Error('proof_arguments');out=args[5];await mkdir(out,{mode:0o700});
 const manifest=JSON.parse(await readFile(join(resolve(args[1],'..'),'memory-producer.json')));phase='validate';const validated=await validateControlledFundingMemoryProducer({root:ROOT,producerPath:args[1],expectedSha256:manifest.javascript.sha256,walletDirectory:args[3]});
 fetchBefore=globalThis.fetch;globalThis.fetch=async()=>{networkCalls++;throw Error('Fundless memory proof refuses network');};
 phase='load';const module=await loadControlledFundingMemoryProducer(validated),{tsImport}=await import('tsx/esm/api'),{generateMnemonicPhrase}=await tsImport('../../core/src/hd.ts',import.meta.url),{deriveMaterial}=await tsImport('../../../scripts/observe-demo-balances.ts',import.meta.url);
 phase='fictional-material';mnemonic=generateMnemonicPhrase();material=deriveMaterial(mnemonic);const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
 const expected={walletFingerprint:material.fingerprint,authenticatedPublicKeysSha256:hash(canonical(material.publicKeys)),sourceAddresses:{ltc:material.ltcAddress,wow:material.wowAddress}},walletBytes=await readFile(join(args[3],'smirk_wasm_bg.wasm'));material.erase();material.viewKey='';material.spendKey='';material=undefined;
 let callbacks=0,borrowed=0,secondRefused=false;phase='borrow';
 const result=await module.withExistingOutboxRoot(mnemonic,walletBytes,expected,borrow=>{callbacks++;borrow(key=>{borrowed++;if(!(key instanceof Uint8Array)||key.length!==32||!key.some(Boolean))throw Error('proof_key_shape');keyRef=key;});try{borrow(()=>{});}catch{secondRefused=true;}return 'inert-proof-result';});mnemonic='';
 phase='retirement';if(result!=='inert-proof-result'||callbacks!==1||borrowed!==1||!secondRefused||!keyRef?.every(value=>value===0)||globalThis.chrome!==undefined||networkCalls)throw Error('proof_retirement');
 const receipt={schema:1,ok:true,kind:'fictional-controlled-funding-memory-proof',producerSha256:manifest.javascript.sha256,realMemoryKeystore:true,originalDerivationV3:true,authenticatedFactsMatched:true,oneSynchronousBtcBorrow:true,secondBorrowRefused:true,keyCopyZeroed:true,memoryWalletLockedAndCleared:true,networkCalls,fictionalSeedOnly:true,companyCustodyRead:false,financialAuthority:false};await writeFile(join(out,'results.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify({ok:true,receipt:join(out,'results.json'),sha256:hash(await readFile(join(out,'results.json'))),financialAuthority:false}));
}catch(error){console.error(JSON.stringify({ok:false,phase,cause:error instanceof Error&&/^funding_[a-z0-9_]{1,100}$/.test(error.message)?error.message:'fictional_memory_proof_refused',financialAuthority:false}));process.exitCode=1;}
finally{mnemonic='';material?.erase();if(material){material.viewKey='';material.spendKey='';}if(fetchBefore)globalThis.fetch=fetchBefore;keyRef?.fill(0);}
