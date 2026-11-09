/** Existing RAM-keystore root. The trusted synchronous Outbox callback must not copy or retain borrowed bytes. */
import { randomBytes,createHash } from 'node:crypto';
import { loadMemoryProducer } from '../../../scripts/fund-basicswap-from-smirk';
import { btcLtcFreshAddrsEnabled } from '../../core/src/utxo-addressbook';
const need=(value: unknown,code: string): void=>{if(!value)throw Error(code);};
const canonical=(value: any): string=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
let attempted=false;
const observeRejectedAsync=(value:any):void=>{if(value&&typeof value.then==='function')void Promise.resolve(value).catch(()=>{});};
export async function withExistingOutboxRoot(mnemonic: string,walletBytes: Uint8Array,expected:{walletFingerprint:string;authenticatedPublicKeysSha256:string;sourceAddresses:{ltc:string;wow:string}},use:(borrowKey:(consume:(key:Uint8Array)=>void)=>void)=>void):Promise<void>{
 need(!attempted,'funding_memory_root_already_attempted');attempted=true;
 need(!btcLtcFreshAddrsEnabled(),'funding_memory_fresh_address_mode');
 need(walletBytes instanceof Uint8Array&&walletBytes.length>0&&walletBytes.length<=16*1024*1024,'funding_memory_wallet_bound');
 const admittedBytes=Uint8Array.from(walletBytes);
 need(createHash('sha256').update(admittedBytes).digest('hex')==='6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0','funding_memory_admitted_wallet_required');
 let runtime: Awaited<ReturnType<typeof loadMemoryProducer>>|undefined,password='',wallet:any,borrowed=false,primary:unknown,failed=false;
 try{
  runtime=await loadMemoryProducer(admittedBytes);
  const random=randomBytes(32);try{password=random.toString('hex');}finally{random.fill(0);}
  try{wallet=await runtime.walletKeystore.createWallet({mnemonic,password});}finally{mnemonic='';password='';}
  runtime.walletKeystore.assertUnlockedWallet(wallet);
  need(wallet.fingerprint===expected.walletFingerprint&&wallet.addresses.ltc===expected.sourceAddresses.ltc&&wallet.addresses.wow===expected.sourceAddresses.wow,'funding_memory_original_wallet_binding');
  const keys=['btc','ltc','xmr','wow','grin'].map(asset=>({asset,public_key:Buffer.from(asset==='xmr'||asset==='wow'?wallet.keys[asset].publicSpendKey:wallet.keys[asset].publicKey).toString('hex')}));
  need(createHash('sha256').update(canonical(keys)).digest('hex')===expected.authenticatedPublicKeysSha256,'funding_memory_authenticated_keys_binding');
  const loaded=runtime;
  const result=use(consume=>{loaded.walletKeystore.assertUnlockedWallet(wallet);need(!borrowed,'funding_memory_root_already_borrowed');borrowed=true;
   const source=wallet.keys.btc.privateKey;need(source instanceof Uint8Array&&source.length===32&&source.some((value:number)=>value!==0),'funding_memory_btc_key_shape');
   const key=Uint8Array.from(source);try{const result:any=consume(key);observeRejectedAsync(result);need(result===undefined,'funding_memory_nonvoid_key_borrow');}finally{key.fill(0);}
  });observeRejectedAsync(result);need(borrowed,'funding_memory_root_not_borrowed');need(result===undefined,'funding_memory_nonvoid_root_owner');
 }catch(error){failed=true;primary=error;}
 mnemonic='';password='';const cleanup:unknown[]=[];
 if(runtime){try{await runtime.walletKeystore.lock();}catch(error){cleanup.push(error);}try{runtime.clear();}catch(error){cleanup.push(error);}}
 wallet=undefined;
 if(cleanup.length)throw new AggregateError([...(failed?[primary]:[]),...cleanup],'funding_memory_cleanup_unknown',{cause:failed?primary:cleanup[0]});
 if(failed)throw primary;
}
