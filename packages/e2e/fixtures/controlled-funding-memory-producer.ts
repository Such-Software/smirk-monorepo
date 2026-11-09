/** Existing RAM-keystore root. The trusted synchronous Outbox callback must not copy or retain borrowed bytes. */
import { randomBytes,createHash } from 'node:crypto';
import { loadMemoryProducer } from '../../../scripts/fund-basicswap-from-smirk';
import { btcLtcFreshAddrsEnabled } from '../../core/src/utxo-addressbook';
const need=(value: unknown,code: string): void=>{if(!value)throw Error(code);};
const canonical=(value: any): string=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
let attempted=false;
export async function withExistingOutboxRoot(mnemonic: string,walletBytes: Uint8Array,expected:{walletFingerprint:string;authenticatedPublicKeysSha256:string;sourceAddresses:{ltc:string;wow:string}},use:(borrowKey:(consume:(key:Uint8Array)=>void)=>void)=>void):Promise<void>{
 need(!attempted,'funding_memory_root_already_attempted');attempted=true;
 need(!btcLtcFreshAddrsEnabled(),'funding_memory_fresh_address_mode');
 need(walletBytes instanceof Uint8Array&&walletBytes.length>0&&walletBytes.length<=16*1024*1024,'funding_memory_wallet_bound');
 const admittedBytes=walletBytes.slice();
 need(createHash('sha256').update(admittedBytes).digest('hex')==='6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0','funding_memory_admitted_wallet_required');
 const runtime=await loadMemoryProducer(admittedBytes),random=randomBytes(32);let password=random.toString('hex'),wallet:any,borrowed=false;
 random.fill(0);
 try{
  try{wallet=await runtime.walletKeystore.createWallet({mnemonic,password});}finally{mnemonic='';password='';}
  runtime.walletKeystore.assertUnlockedWallet(wallet);
  need(wallet.fingerprint===expected.walletFingerprint&&wallet.addresses.ltc===expected.sourceAddresses.ltc&&wallet.addresses.wow===expected.sourceAddresses.wow,'funding_memory_original_wallet_binding');
  const keys=['btc','ltc','xmr','wow','grin'].map(asset=>({asset,public_key:Buffer.from(asset==='xmr'||asset==='wow'?wallet.keys[asset].publicSpendKey:wallet.keys[asset].publicKey).toString('hex')}));
  need(createHash('sha256').update(canonical(keys)).digest('hex')===expected.authenticatedPublicKeysSha256,'funding_memory_authenticated_keys_binding');
  const result=use(consume=>{runtime.walletKeystore.assertUnlockedWallet(wallet);need(!borrowed,'funding_memory_root_already_borrowed');borrowed=true;
   const source=wallet.keys.btc.privateKey;need(source instanceof Uint8Array&&source.length===32&&source.some(value=>value!==0),'funding_memory_btc_key_shape');
   const key=source.slice();try{const result:any=consume(key);need(result===undefined,'funding_memory_nonvoid_key_borrow');}finally{key.fill(0);}
  });need(borrowed,'funding_memory_root_not_borrowed');need(result===undefined,'funding_memory_nonvoid_root_owner');
 }finally{mnemonic='';password='';try{await runtime.walletKeystore.lock();}finally{try{runtime.clear();}finally{wallet=undefined;delete (globalThis as any).chrome;}}}
}
