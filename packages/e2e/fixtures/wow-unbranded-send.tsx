/** Fictional chain only; ordinary singleton, enrollment, Send UI and durable recovery. */
import { render } from 'preact';
import { SendWizard, StateProvider } from '@smirk/ui';
import { api, WalletKeystore, type UnlockedWallet } from '@smirk/core';
import { generateMnemonicPhrase } from '../../core/src/hd';
import { initializeWithArtifactDigest, monero } from '@smirk/wasm';
import { ed25519 } from '@noble/curves/ed25519';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex } from '@noble/hashes/utils';
import { storage, walletKeystore, store, router } from '../../extension/src/popup/singletons';
import { OPERATION_POLICY_KEY } from '../../extension/src/popup/operation-auth';
import { send } from '../../extension/src/popup/send-handler';
import { validateSendRecipient } from '../../extension/src/popup/address';
import { parseAmount } from '../../extension/src/popup/format';
import { WowPaymentRecoveryPanel } from '../../extension/src/popup/wow-payment-recovery-panel';
import { readWowRecovery } from '../../extension/src/popup/wow-payment-recovery';
const BASE='http://127.0.0.1:1/api/v1';
function need(v:unknown):asserts v {if(!v)throw Error('Fictional ordinary send invariant.');}
let wallet:UnlockedWallet|undefined, posts=0, evidenceReads=0, result:Awaited<ReturnType<typeof send>>|undefined;
let parsedInputs=0, parsedOutputs=0, errors=0, loseResponse=false;
const root=document.createElement('div');document.body.appendChild(root);
function chain(w:UnlockedWallet, tiny?: 'spendable'|'fee-only'){
 const P=ed25519.ExtendedPoint,G=P.BASE,L=ed25519.CURVE.n,H=P.fromHex('8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94');
 const le=(b:Uint8Array)=>BigInt('0x'+[...b].reverse().map(x=>x.toString(16).padStart(2,'0')).join(''));
 const scalar=(n:bigint)=>Uint8Array.from(n.toString(16).padStart(64,'0').match(/../g)!.reverse().map(x=>parseInt(x,16)));
 const hs=(b:Uint8Array)=>le(keccak_256(b))%L,amount=tiny==='spendable'?3000n:tiny==='fee-only'?1704n:1000000000000n;
 // Public view/spend points suffice to create fictional owned outputs. No private key export.
 const outputs=Array.from({length:tiny?1:3},(_,i)=>{const r=BigInt(13+i),R=G.multiply(r),shared=P.fromHex(w.keys.wow.publicViewKey).multiply(8n*r);
  const offset=hs(new Uint8Array([...shared.toRawBytes(),0]));
  const mask=hs(new Uint8Array([...new TextEncoder().encode('commitment_mask'),...scalar(offset)]));
  return {tx_hash:(i+1).toString(16).padStart(64,'0'),subaddr_index:{major:0,minor:0},amount:amount.toString(),public_key:P.fromHex(w.keys.wow.publicSpendKey).add(G.multiply(offset)).toHex(),tx_pub_key:R.toHex(),index:0,global_index:1000+i,height:1,rct:G.multiply(mask).add(H.multiply(amount)).toHex(),spend_key_images:[]};});
 const decoys=Array.from({length:84},(_,i)=>({global_index:9000+i,public_key:G.multiply(BigInt(40+i)).toHex(),rct:G.multiply(BigInt(2+i)).add(H.multiply(amount)).toHex()}));
 return {outputs,decoys,total:BigInt(outputs.length)*amount};
}
async function bootstrap(input:{password:string;create:boolean;wallet32?:string;loseResponse:boolean;tiny?:'spendable'|'fee-only'}){
 need(location.protocol==='chrome-extension:'&&location.hostname===chrome.runtime.id);
 await initializeWithArtifactDigest(await (await fetch(chrome.runtime.getURL('wallet.wasm'))).arrayBuffer());
 if(input.create){need(Object.keys(await chrome.storage.local.get(null)).length===0&&(await indexedDB.databases()).length===0);let phrase=generateMnemonicPhrase();try{wallet=await walletKeystore.createWallet({mnemonic:phrase,password:input.password,iterations:1000});}finally{phrase='';}
  await storage.set('smirk_backend_v1',{url:BASE,apiStyle:'namespaced',chosenAt:Date.now()});await storage.set(OPERATION_POLICY_KEY,{requirePasswordForSends:true,requirePasswordForSigning:true});
 }else{wallet=await walletKeystore.unlock(input.password);need(wallet.fingerprint===input.wallet32);}
 input.password='';loseResponse=input.loseResponse;const owned=wallet;walletKeystore.assertUnlockedWallet(owned);
 api.setBaseUrl(BASE);api.setWalletApiStyle('namespaced');api.setAccessToken(crypto.randomUUID());
 const model=chain(owned,input.tiny);
 globalThis.fetch=async(input,init)=>{
  need(typeof input==='string'&&input.startsWith(BASE+'/'));const path=input.slice(BASE.length);let value:unknown;
  if(path.includes('evidence')){evidenceReads++;value={error:'fictional evidence unavailable'};const r=new Response(JSON.stringify(value),{status:404});Object.defineProperty(r,'url',{value:input});return r;}
  need(init?.method==='POST'&&typeof init.body==='string');const body=JSON.parse(init.body);need(body.asset==='wow');
  if(path==='/wallet/lws/unspent_outs')value={asset:'wow',outputs:model.outputs,per_byte_fee:1,fee_mask:1,fork_version:16};
  else if(path==='/wallet/lws/random_outs'){need(body.count===21&&Array.isArray(body.amounts));value={asset:'wow',amount_outs:[{amount:'0',outputs:model.decoys}]};}
  else if(path==='/wallet/lws/address_txs')value={asset:'wow',transactions:[]};
  else{need(path==='/wallet/lws/submit_tx'&&posts===0&&typeof body.tx_hex==='string');const tx=JSON.parse(monero.parseTx(body.tx_hex));need(tx.success&&tx.data.version===2&&tx.data.outputs===2);parsedInputs=tx.data.inputs;parsedOutputs=tx.data.outputs;posts++;if(loseResponse)throw new TypeError('Fictional response loss.');value={ok:true};}
  const response=new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json'}});Object.defineProperty(response,'url',{value:input});return response;
 };
 render(<StateProvider store={store} router={router}><SendWizard initialAssetId="wow" assetIds={['wow']} validateAddress={validateSendRecipient} parseAmount={parseAmount} resolveBalance={()=>model.total}
  resolveFeeRates={async()=>({fast:null,normal:null,slow:null})} resolveSendFeeEstimate={async(_asset,options)=>{const estimate=JSON.parse(monero.estimateFee(options?.sweep?model.outputs.length:1,2,1n,1n));return estimate.success?BigInt(estimate.data):null;}}
  onSubmit={async fields=>{need(!result);try{result=await send(owned,fields);return result;}catch{errors++;return {ok:false,error:'Fictional send failed.'};}}} onExit={()=>{}}/><WowPaymentRecoveryPanel wallet={owned}/></StateProvider>,root);
 return {wallet32:owned.fingerprint,destination:owned.addresses.wow,total:model.total.toString(),sweepFeeCeiling:String(JSON.parse(monero.estimateFee(model.outputs.length,2,1n,1n)).data),ordinarySingleton:true};
}
async function snapshot(){need(wallet);walletKeystore.assertUnlockedWallet(wallet);const gate=WalletKeystore.wowSpendGateFor(wallet),admission=await gate.enter(wallet);let mode;try{mode=admission.mode;}finally{await admission.close();}const rows=await readWowRecovery(wallet,new AbortController().signal);
 return {posts,evidenceReads,parsedInputs,parsedOutputs,errors,mode,result:result?{ok:result.ok,...(result.ok?{amount:String(result.amountAtomic),fee:String(result.feeAtomic),txid:result.txid}:{error:result.error})}:null,rows:rows.map(r=>({kind:r.kind,phase:r.phase,attempt:r.attempt,operation32:r.operation32,transaction32:r.transaction32}))};}
Object.assign(globalThis,{unbrandedWow:{bootstrap,snapshot,progress(){return {posts,errors,done:!!result,ok:result?.ok??null,cause:result&&!result.ok&&/^WOW spend refused: [a-z_]+\.$/.test(result.error)?result.error:null};},async lock(){render(null,root);await walletKeystore.lock();wallet=undefined;api.setAccessToken(null);}}});
