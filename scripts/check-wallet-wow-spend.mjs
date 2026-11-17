/** Synthetic-only WOW recipe checker. Private inputs cross fixed worker IPC in RAM only. */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=()=>{throw new Error('Synthetic wallet WOW property refused.');};
const need=value=>{if(!value)fail();};
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
function publicVectors(){const v=JSON.parse(readFileSync(join(ROOT,'crates/smirk-wasm/tests/fixtures/wow-spend-canonical-v1.json'),'utf8'));need(canonical(v.contextInput.plan)===v.canonicalPlanUtf8&&canonical(v.contextInput)===v.canonicalContextUtf8);need(sha(Buffer.concat([Buffer.from('Smirk/wallet/WOW/mainnet/spend-plan/v1\0'),Buffer.from(v.canonicalPlanUtf8)]))===v.planDigest32);need(sha(Buffer.concat([Buffer.from('Smirk/wallet/WOW/mainnet/preparation-digest/v1\0'),Buffer.from(v.publicDummyHex,'hex')]))===v.publicDummyPreparationDigest32);for(const [raw,digest]of [['unsignedDummyHex','unsignedDigest32'],['wireDummyHex','wireDigest32']])need(sha(Buffer.from(v[raw],'hex'))===v[digest]);return v;}
export function admitWalletWowCheck(args){need(Array.isArray(args)&&args.length===4&&args[0]==='--pkg'&&args[2]==='--out');const [pkg,out]=[args[1],args[3]];for(const p of [pkg,out])need(typeof p==='string'&&isAbsolute(p)&&resolve(p)===p&&p.length<=4096&&!p.includes('\0'));need(realpathSync(pkg)===pkg&&lstatSync(pkg).isDirectory()&&!out.startsWith(pkg+'/'));need(realpathSync(dirname(out))===dirname(out));const parent=lstatSync(dirname(out));need(parent.isDirectory()&&parent.uid===process.getuid?.()&&(parent.mode&0o7777)===0o700);let absent=false;try{lstatSync(out);}catch(error){if(error?.code==='ENOENT')absent=true;else fail();}need(absent);need(realpathSync(join(ROOT,'crates/smirk-wasm/pkg'))===pkg);for(const name of ['smirk_wasm.js','smirk_wasm_bg.wasm']){const p=join(pkg,name),s=lstatSync(p);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size>0&&s.size<=32*1024*1024);}return Object.freeze({pkg,out});}
function runtimePins(pkg){
  const wrapper=join(ROOT,'packages/wasm/dist/index.js'),checker=fileURLToPath(import.meta.url),node=realpathSync(process.execPath);
  need(realpathSync(wrapper)===wrapper&&realpathSync(join(ROOT,'crates/smirk-wasm/pkg'))===pkg);
  const files=[['compiled-wrapper',wrapper,1048576],['checker',checker,1048576],['node',node,268435456],['wallet-glue',join(pkg,'smirk_wasm.js'),4194304],['wallet-wasm',join(pkg,'smirk_wasm_bg.wasm'),33554432]];
  return{resolvedPackage:realpathSync(pkg),workspacePackageResolution:realpathSync(join(ROOT,'crates/smirk-wasm/pkg')),files:files.map(([role,path,max])=>{const stat=lstatSync(path);need(stat.isFile()&&!stat.isSymbolicLink()&&stat.size>0&&stat.size<=max);const bytes=readFileSync(path),after=lstatSync(path);need(bytes.length===stat.size&&stat.dev===after.dev&&stat.ino===after.ino&&stat.mtimeMs===after.mtimeMs&&stat.ctimeMs===after.ctimeMs);return{role,path,realpath:realpathSync(path),bytes:bytes.length,sha256:sha(bytes),dev:stat.dev,ino:stat.ino,mtimeMs:stat.mtimeMs,ctimeMs:stat.ctimeMs};})};
}
function bufferEqual(a,b){return a.length===b.length&&a.every((value,index)=>value===b[index]);}
function wipe(value){if(value instanceof Uint8Array)value.fill(0);else if(value&&typeof value==='object')for(const v of Object.values(value))wipe(v);}
async function worker(mode,pkg,payload,asset){
  const worker=new Worker(new URL(import.meta.url),{workerData:{mode,pkg,asset},stdout:true,stderr:true});let bytes=0;const observe=chunk=>{bytes+=chunk.length;if(bytes>65536)void worker.terminate();};
  // Never forward worker output: even unexpected exceptions must not print private IPC.
  worker.stdout.on('data',observe);worker.stderr.on('data',observe);
  let timer;const messages=[];let result,terminal=false;
  try{return await new Promise((resolve,reject)=>{timer=setTimeout(()=>{void worker.terminate();reject(new Error('Synthetic worker deadline refused.'));},30000);worker.on('message',value=>{messages.push(value);});worker.once('error',()=>{void worker.terminate();reject(new Error('Synthetic worker failed.'));});worker.once('exit',code=>{terminal=true;if(code!==0||bytes!==0||messages.length!==1||messages[0]?.ok!==true){const error=new Error('Synthetic worker result refused.');error.phase=new Set(['initialize','synthetic-input','prepare','validate-preparation','sign-exact','validate-signed','entropy-refusal']).has(messages[0]?.phase)?messages[0].phase:'worker-terminal';reject(error);}else{result={...messages[0],terminal:{directWorkerExit:true,exitCode:code,stdoutAndStderrBytes:bytes}};resolve(result);}});worker.postMessage(payload);});}
  finally{clearTimeout(timer);if(!terminal)await worker.terminate();}
}
async function synthetic(api,asset){
  const {ed25519}=await import('@noble/curves/ed25519');const {keccak_256}=await import('@noble/hashes/sha3');
  const P=ed25519.ExtendedPoint,L=ed25519.CURVE.n,G=P.BASE,H=P.fromHex('8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94');
  const le=bytes=>BigInt('0x'+Buffer.from(bytes).reverse().toString('hex'));
  const scalarBytes=n=>Uint8Array.from(Buffer.from(n.toString(16).padStart(64,'0'),'hex').reverse());
  const scalar=()=>{const bytes=randomBytes(64);try{return le(bytes)%L||1n;}finally{bytes.fill(0);}};
  const hashScalar=bytes=>le(keccak_256(bytes))%L;
  const point=n=>G.multiply(n).toRawBytes(),hex=bytes=>Buffer.from(bytes).toString('hex');
  function base58(bytes){const alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz',sizes=[0,2,3,5,6,7,9,10,11];let out='';for(let i=0;i<bytes.length;i+=8){const part=bytes.slice(i,i+8);let n=BigInt('0x'+Buffer.from(part).toString('hex')),s='';while(n>0n){s=alphabet[Number(n%58n)]+s;n/=58n;}out+=s.padStart(sizes[part.length],'1');}return out;}
  const address=(spend,view)=>{const raw=Buffer.concat([Buffer.from(asset==='wow'?[0xb2,0x20]:[18]),Buffer.from(spend),Buffer.from(view)]);return base58(Buffer.concat([raw,Buffer.from(keccak_256(raw).slice(0,4))]));};
  const a=scalar(),b=scalar(),r=scalar(),view=scalarBytes(a),spend=scalarBytes(b),R=point(r);
  const shared=hashScalar(Buffer.concat([Buffer.from(P.fromHex(R).multiply((8n*a)%L).toRawBytes()),Buffer.from([0])]));
  const key=point((b+shared)%L),mask=hashScalar(Buffer.concat([Buffer.from('commitment_mask'),Buffer.from(scalarBytes(shared))]));
  const atoms=1_000_000_000_000n,commitment=G.multiply(mask).add(H.multiply(atoms)).toRawBytes();
  const image=JSON.parse(api.monero.computeKeyImage(hex(view),hex(spend),hex(R),0));need(image.success===true&&typeof image.data==='string');
  const ring=Array.from({length:asset==='wow'?22:16},(_,i)=>({globalIndex:String(i),key32:hex(i===7?key:point(scalar())),commitment32:hex(i===7?commitment:G.multiply(scalar()).add(H.multiply(3_000_000n)).toRawBytes())}));
  const algorithm32=sha(Buffer.from(asset==='wow'?'Smirk/wallet/WOW/mainnet/type8-ring22/CLSAG-BPplus/signable-v1/ChaCha20/wow-C8-normalize-v1/single-plus-verify-v1\0':'Smirk/wallet/XMR/mainnet/type6-ring16/CLSAG-BPplus/signable-v1/ChaCha20/monero-C-direct-v1/single-plus-verify-v1\0'));
  const plan={schema:1,asset,network:'mainnet',algorithm32,walletPublicSpend32:hex(point(b)),walletPublicView32:hex(point(a)),inputs:[{publicKey32:hex(key),transactionPublicKey32:hex(R),outputIndex:0,globalIndex:'7',amount:String(atoms),commitment32:hex(commitment),subaddress:{major:0,minor:0},keyImage32:image.data,source:null,ring}],recipient:{address:address(point(scalar()),point(scalar())),amount:'500000000000'},change:{address:address(point(b),point(a)),subaddress:{major:0,minor:0}},feeRate:'1',feeMask:'1',maxFee:'1000000000',unlockTime:'0',memo:null};
  const symbol=asset.toUpperCase();
  const context={schema:1,algorithm32,namespace32:sha(Buffer.from('synthetic namespace '+asset)),genesis32:sha(Buffer.from('synthetic genesis '+asset)),operation32:sha(Buffer.from('synthetic operation '+asset)),planDigest32:sha(Buffer.concat([Buffer.from(`Smirk/wallet/${symbol}/mainnet/spend-plan/v1\0`),Buffer.from(canonical(plan))])),walletPublicIdentity32:sha(Buffer.concat([Buffer.from(`Smirk/wallet/${symbol}/mainnet/public-identity/v1\0`),Buffer.from(point(b)),Buffer.from(point(a))])),plan};
  return{context:canonical(context),view,spend};
}
function denyEntropy(){
  const originals=[];const deny=()=>{throw new Error('Synthetic entropy disabled.');};
  for(const [object,key]of [[globalThis.crypto,'getRandomValues'],[createRequire(import.meta.url)('node:crypto'),'randomFillSync']]){
    need(object&&typeof object[key]==='function');originals.push([object,key,Object.getOwnPropertyDescriptor(object,key)]);Object.defineProperty(object,key,{configurable:true,writable:true,value:deny});
  }
  return()=>{for(const [object,key,descriptor]of originals.reverse()){if(descriptor)Object.defineProperty(object,key,descriptor);else delete object[key];}};
}
let workerPhase='initialize';
async function inWorker(payload){let owned,restore;try{
  const pkg=workerData.pkg;need(realpathSync(join(ROOT,'crates/smirk-wasm/pkg'))===pkg);
  const api=await import(pathToFileURL(join(ROOT,'packages/wasm/dist/index.js')).href);await api.initialize(readFileSync(join(pkg,'smirk_wasm_bg.wasm')));
  const names=['wow','xmr'].flatMap(asset=>[`prepare_wallet_${asset}_spend`,`validate_wallet_${asset}_spend_preparation`,`sign_wallet_${asset}_spend_exact`,`validate_wallet_${asset}_spend_signed`]);const compiled=new WebAssembly.Module(readFileSync(join(pkg,'smirk_wasm_bg.wasm')));const exports=new Set(WebAssembly.Module.exports(compiled).map(row=>row.name));need(names.every(name=>exports.has(name)));
  need(workerData.asset==='wow'||workerData.asset==='xmr');const selected=api.walletPrivacySpend.forAsset(workerData.asset);const other=api.walletPrivacySpend.forAsset(workerData.asset==='wow'?'xmr':'wow');
  if(workerData.mode==='first'){
    workerPhase='synthetic-input';owned=await synthetic(api,workerData.asset);workerPhase='prepare';const prepared=selected.prepare(owned.context,owned.view,owned.spend);need(typeof prepared.summary==='string'&&prepared.prepared instanceof Uint8Array);owned.prepared=prepared.prepared;
    restore=denyEntropy();workerPhase='validate-preparation';selected.validatePreparation(owned.context,owned.prepared,owned.view,owned.spend);let crossRefused=false;try{other.validatePreparation(owned.context,owned.prepared,owned.view,owned.spend);}catch{crossRefused=true;}need(crossRefused);
    workerPhase='sign-exact';const signed=selected.signExact(owned.context,owned.prepared,owned.view,owned.spend);owned.wire=signed.wire;owned.paymentReceipt=signed.paymentReceipt;owned.summary=signed.summary;
    const value=JSON.parse(signed.summary);need(typeof value.txid32==='string'&&value.keyImages32.length===1);
    workerPhase='validate-signed';selected.validateSigned(owned.context,owned.prepared,owned.wire,value.txid32,owned.view,owned.spend);
    workerPhase='entropy-refusal';let refused=false;try{selected.prepare(owned.context,owned.view,owned.spend);}catch{refused=true;}need(refused);
    parentPort.postMessage({ok:true,private:owned});
  }else if(workerData.mode==='replay'){
    owned=payload;restore=denyEntropy();workerPhase='validate-preparation';selected.validatePreparation(owned.context,owned.prepared,owned.view,owned.spend);workerPhase='sign-exact';const signed=selected.signExact(owned.context,owned.prepared,owned.view,owned.spend);
    need(bufferEqual(signed.wire,owned.wire)&&bufferEqual(signed.paymentReceipt,owned.paymentReceipt)&&signed.summary===owned.summary);
    const value=JSON.parse(signed.summary);let coerced=false,coercionRefused=false;const foreignId={toString(){coerced=true;return value.txid32;}};try{selected.validateSigned(owned.context,owned.prepared,owned.wire,foreignId,owned.view,owned.spend);}catch{coercionRefused=true;}need(coercionRefused&&!coerced);workerPhase='validate-signed';selected.validateSigned(owned.context,owned.prepared,owned.wire,value.txid32,owned.view,owned.spend);
    const changed=new Uint8Array(owned.wire);changed[changed.length-1]^=1;let refused=false;try{selected.validateSigned(owned.context,owned.prepared,changed,value.txid32,owned.view,owned.spend);}catch{refused=true;}need(refused);
    signed.paymentReceipt.fill(0);parentPort.postMessage({ok:true,result:{schema:1,kind:'synthetic-wallet-'+workerData.asset+'-spend',crossAssetPreparationRefused:true,exactFreshRuntimeReplay:true,entropyDisabledAfterPreparation:true,cachedValidationRefusedMutation:true,txidCoercionRefused:true,wireDigest32:value.wireDigest32,preparationDigest32:value.preparationDigest32,scope:'Synthetic Node workers, no wallet profile, backend, funding or financial authority.'}});
  }else fail();
 }finally{try{restore?.();}finally{wipe(owned);}}}
if(!isMainThread){parentPort.once('message',payload=>{void inWorker(payload).then(()=>parentPort.close(),()=>{parentPort.postMessage({ok:false,cause:'fixed-synthetic-worker-refusal',phase:workerPhase});parentPort.close();});});}
else if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){let privateCase;try{publicVectors();if(process.argv.length===3&&process.argv[2]==='--self-test'){for(const args of [[],['--pkg','relative','--out','relative'],['--secret','unread']]){let refused=false;try{admitWalletWowCheck(args);}catch{refused=true;}need(refused);}process.stdout.write('Public canonical and malformed admission properties passed.\n');}
 else{const options=admitWalletWowCheck(process.argv.slice(2));const runtimeBefore=runtimePins(options.pkg);const before=['smirk_wasm.js','smirk_wasm_bg.wasm'].map(name=>sha(readFileSync(join(options.pkg,name))));const results=[];for(const asset of ['wow','xmr']){const first=await worker('first',options.pkg,null,asset);privateCase=first.private;need(privateCase);const replay=await worker('replay',options.pkg,privateCase,asset);results.push({asset,result:replay.result,workerTerminals:[first.terminal,replay.terminal]});wipe(privateCase);privateCase=null;}const replay=results[0];const after=['smirk_wasm.js','smirk_wasm_bg.wasm'].map(name=>sha(readFileSync(join(options.pkg,name))));need(before.every((digest,i)=>digest===after[i]));const runtimeAfter=runtimePins(options.pkg);need(JSON.stringify(runtimeBefore)===JSON.stringify(runtimeAfter));writeFileSync(options.out,JSON.stringify({...replay.result,xmr:results[1].result,runtime:{before:runtimeBefore,after:runtimeAfter,invocation:{executable:realpathSync(process.execPath),arguments:process.argv.slice(1)},workerTerminals:results.flatMap(row=>row.workerTerminals)},artifacts:{javascriptDigest32:before[0],wasmDigest32:before[1]}},null,2)+'\n',{flag:'wx',mode:0o600});process.stdout.write('Synthetic wallet WOW exact replay passed.\n');}}
 catch(error){const phase=new Set(['initialize','synthetic-input','prepare','validate-preparation','sign-exact','validate-signed','entropy-refusal','worker-terminal']).has(error?.phase)?error.phase:'admission-or-property';process.stderr.write('Synthetic wallet WOW check refused at '+phase+'; private diagnostics withheld.\n');process.exitCode=1;}finally{wipe(privateCase);}}
