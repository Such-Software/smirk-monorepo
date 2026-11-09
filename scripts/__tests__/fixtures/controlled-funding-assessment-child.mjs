/** Synthetic two-process proof only. No production selection bypass or live endpoint. */
import { readFile } from 'node:fs/promises';
import { createHash,randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { withFundingMnemonicFrame } from '../../controlled-browser-stock-funding-owner.mjs';
const hash=raw=>createHash('sha256').update(raw).digest('hex');
try{
 if(process.execArgv.length||process.argv.length!==4)throw Error('proof_arguments');
 const scope=JSON.parse(await readFile(process.argv[2],'utf8')),wallet=process.argv[3];
 const js=await readFile(join(wallet,'smirk_wasm.js')),wasm=await readFile(join(wallet,'smirk_wasm_bg.wasm'));
 if(hash(js)!=='3d3fecd9d2fa66f1ef096fb94ea2a597d149f41af6f65175795e486d1533261c'||hash(wasm)!=='6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0')throw Error('proof_wallet');
 const {wasm_bindgen}=await import(pathToFileURL(join(wallet,'smirk_wasm.js')));wasm_bindgen.initSync({module:wasm});
 const {tsImport}=await import('tsx/esm/api'),owner=await tsImport('../../lib/controlled-funding-assessment.ts',import.meta.url),controller=new AbortController(),session=randomBytes(32).toString('hex');
 let calls=0;const tx='4'.repeat(64),output={tx_hash:tx,index:0,global_index:17,amount:'1000000',height:1,public_key:'c'.repeat(64),timestamp:'',rct:'d'.repeat(64),tx_pub_key:'5866666666666666666666666666666666666666666666666666666666666666',subaddr_index:{major:0,minor:0},spend_key_images:[]};
 const fake=async(url,init)=>{
  calls++;if(typeof url!=='string'||!url.startsWith('https://api.smirk.cash/api/v1/'))throw Error('proof_origin');const path=url.slice('https://api.smirk.cash/api/v1'.length),body=init.body?JSON.parse(init.body):undefined;let value;
  switch(path){
   case '/auth/check-restore':value={exists:true,keys_valid:true,wow_start_height:1};break;
   case '/auth/nostr':value={is_new:false,user:{id:'fictional-owned-account',nostr_pubkey:scope.publicNostr},access_token:session};break;
   case '/wallet/heights':if(init.headers.Authorization!=='Bearer '+session)throw Error('proof_height_auth');value={ltc:200,wow:200};break;
   case '/wallet/utxo/balance':value={asset:'ltc',address:body.address,confirmed:1000000};break;
   case '/wallet/utxo/utxos':value={asset:'ltc',address:body.address,utxos:[{txid:'6'.repeat(64),vout:0,value:1000000,height:1}]};break;
   case '/wallet/lws/balance':value={asset:'wow',total_received:'1000000',locked_balance:'0',pending_balance:'0',start_height:1,scanned_height:199,blockchain_height:199,spent_outputs:[]};break;
   case '/wallet/lws/unspent_outs':value={asset:'wow',outputs:[output],per_byte_fee:1,fee_mask:1,fork_version:16};break;
   case '/wallet/lws/history':value={asset:'wow',scanned_height:199,blockchain_height:199,transactions:[{hash:tx,height:1,timestamp:'',total_received:'1000000',total_sent:'0',mempool:false,unlock_time:0,payment_id:null,spent_outputs:[],subaddr_index:{major:0,minor:0}}]};break;
   default:throw Error('proof_economic_request_refused');
  }
  const response=new Response(JSON.stringify(value),{status:200});Object.defineProperty(response,'url',{value:url});return response;
 };
 process.stdout.write(JSON.stringify({schema:1,kind:'controlled-stock-funding-owner-ready',mode:'readonly-assessment',purpose:'mac-alice-funding-readonly-assessment',privateFrame:'be32-utf8-mnemonic-v1',synthetic:true})+'\n');
 const deadline=performance.now()+10000;
 const assessment=await withFundingMnemonicFrame(process.stdin,controller.signal,mnemonic=>owner.assessExistingFundingInputs(mnemonic,scope,{request:owner.boundedFundingAssessmentRequest(fake,deadline,controller.signal),keyImage:(...values)=>{const result=JSON.parse(wasm_bindgen.compute_key_image(...values));if(result.success!==true||typeof result.data!=='string')throw Error('proof_native_keyimage');return result.data;},assertCurrent(){}},deadline));
 controller.abort();process.stdout.write(JSON.stringify({schema:1,ok:true,kind:'synthetic-two-process-readonly-assessment',assessment,calls,nativeKeyImage:true,privateInputDropped:true,privateProcessExitRequired:true,financialAuthority:false,liveBackend:false})+'\n');
}catch{console.error(JSON.stringify({ok:false,cause:'synthetic_assessment_child_refused',financialAuthority:false}));process.exitCode=1;}
