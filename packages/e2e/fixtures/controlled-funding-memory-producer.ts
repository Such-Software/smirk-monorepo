/** Existing Node memory-keystore root only. No backend, browser, sender or private-key export. */
import { randomBytes,createHash } from 'node:crypto';
import { loadMemoryProducer } from '../../../scripts/fund-basicswap-from-smirk';
import { btcLtcFreshAddrsEnabled } from '../../core/src/utxo-addressbook';
const need=(value: unknown,code: string): void=>{if(!value)throw Error(code);};
const canonical=(value: any): string=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
let attempted=false;
export async function withExistingOutboxRoot<T>(mnemonic: string,walletBytes: Uint8Array,expected:{walletFingerprint:string;authenticatedPublicKeysSha256:string;sourceAddresses:{ltc:string;wow:string}},use:(borrowKey:(consume:(key:Uint8Array)=>void)=>void)=>T):Promise<T>{
 need(!attempted,'funding_memory_root_already_attempted');attempted=true;
 need(!btcLtcFreshAddrsEnabled(),'funding_memory_fresh_address_mode');
 need(createHash('sha256').update(walletBytes).digest('hex')==='6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0','funding_memory_admitted_wallet_required');
 const runtime=await loadMemoryProducer(walletBytes),random=randomBytes(32);let password=random.toString('hex'),wallet:any,borrowed=false;
 random.fill(0);
 try{
  try{wallet=await runtime.walletKeystore.createWallet({mnemonic,password});}finally{mnemonic='';password='';}
  runtime.walletKeystore.assertUnlockedWallet(wallet);
  need(wallet.fingerprint===expected.walletFingerprint&&wallet.addresses.ltc===expected.sourceAddresses.ltc&&wallet.addresses.wow===expected.sourceAddresses.wow,'funding_memory_original_wallet_binding');
  const keys=['btc','ltc','xmr','wow','grin'].map(asset=>({asset,public_key:Buffer.from(asset==='xmr'||asset==='wow'?wallet.keys[asset].publicSpendKey:wallet.keys[asset].publicKey).toString('hex')}));
  need(createHash('sha256').update(canonical(keys)).digest('hex')===expected.authenticatedPublicKeysSha256,'funding_memory_authenticated_keys_binding');
  const result=use(consume=>{runtime.walletKeystore.assertUnlockedWallet(wallet);need(!borrowed,'funding_memory_root_already_borrowed');borrowed=true;
   const key=wallet.keys.btc.privateKey.slice();try{const result:any=consume(key);need(!result||typeof result.then!=='function','funding_memory_async_key_borrow');}finally{key.fill(0);}
  });need(borrowed,'funding_memory_root_not_borrowed');need(!result||typeof (result as any).then!=='function','funding_memory_async_root_owner');return result;
 }finally{mnemonic='';password='';try{await runtime.walletKeystore.lock();}finally{try{runtime.clear();}finally{wallet=undefined;delete (globalThis as any).chrome;}}}
}
