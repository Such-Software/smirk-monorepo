/** Closed, bounded pipe consumer for the stock WOW credit comparator.
 * No key is accepted from argv, environment, file, JSON, logs or output.
 * The owning parent must enforce exact source admission, a 30-second deadline,
 * disabled core dumps and process retirement before claiming any provenance. */
import {readSync} from 'node:fs';
import {verifyStockLeaderWowCredit} from './native-first-leader-credit';
const MAX_PUBLIC_BYTES=8*1024*1024;
function take(length:number):Buffer{
 const out=Buffer.alloc(length);let at=0;
 while(at<length){const n=readSync(0,out,at,length-at,null);if(!n)throw Error('incomplete');at+=n;}return out;
}
let key:Buffer|undefined;
try{
 const header=take(4),size=header.readUInt32BE();if(size===0||size>MAX_PUBLIC_BYTES)throw Error('bound');
 const publicBytes=take(size),value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(publicBytes));
 const exact=(v:unknown,keys:readonly string[])=>Boolean(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(key=>Object.hasOwn(v,key)));
 if(!exact(value,['case32','offerId28','bidId28','native','stock','daemonBefore','daemonAfter','evidence','publicViewKey','publicSpendKey'])
  ||!exact(value.native,['role','direction','offerId28','bidId28','session32','depositTransaction32','depositWireDigest32'])
  ||!exact(value.stock,['network','expectedSeedBefore','expectedSeedAfter','primaryBefore','primaryAfter','primaryAddressSha256','offerId28','bidId28','lockTransaction32','sweepTransaction32','sweepWireDigest32','principalAtoms','maxSweepFeeAtoms','graph'])
  ||!exact(value.stock.primaryBefore,['address'])||!exact(value.stock.primaryAfter,['address'])||!exact(value.stock.graph,['bid','swap','lock'])
  ||!exact(value.stock.graph.bid,['bid_id','offer_id'])||!exact(value.stock.graph.swap,['bid_id','b_lock_tx_id'])||!exact(value.stock.graph.lock,['bid_id','tx_type','txid','spend_txid'])
  ||![value.daemonBefore,value.daemonAfter].every(v=>exact(v,['status','nettype','untrusted','height','top_block_hash']))
  ||!exact(value.evidence,['schema_version','transaction','transaction_blob','inclusion_height','output_indices','tip_height','tip_hash','blocks','outputs','ring'])
  ||!Array.isArray(value.evidence.blocks)||value.evidence.blocks.length!==2||!value.evidence.blocks.every((v:unknown)=>exact(v,['height','hash','blob']))
  ||!Array.isArray(value.evidence.outputs)||value.evidence.outputs.length!==0||!Array.isArray(value.evidence.ring)||value.evidence.ring.length!==0
  ||typeof value.publicViewKey!=='string'||typeof value.publicSpendKey!=='string'
  ||!/^[0-9a-f]{64}$/.test(value.publicViewKey)||!/^[0-9a-f]{64}$/.test(value.publicSpendKey))throw Error('shape');
 value.publicViewKey=Buffer.from(value.publicViewKey,'hex');value.publicSpendKey=Buffer.from(value.publicSpendKey,'hex');
 key=take(32);const extra=Buffer.alloc(1);if(readSync(0,extra,0,1,null)!==0)throw Error('trailing');
 const receipt=verifyStockLeaderWowCredit(value,key);
 process.stdout.write(JSON.stringify({ok:true,receipt})+'\n');
}catch{process.stdout.write('{"ok":false,"cause":"stock_credit_unknown"}\n');process.exitCode=1;}
finally{key?.fill(0);}
