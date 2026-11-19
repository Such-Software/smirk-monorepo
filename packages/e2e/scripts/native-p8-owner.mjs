/** Existing jw-laptop SSH route; fixed owner child, bounded public protocol. */
import {spawn} from 'node:child_process';
import {PassThrough} from 'node:stream';
import {join} from 'node:path';
import {hash,need,publicFile,canonicalBytes,exact} from './native-p8-live-policy.mjs';
import {servePrivateP8Stock} from './native-p8-stock-bridge.mjs';
export function privateP8RemoteCommand(review,input){
 const root=review.remoteSourceDirectory;need(typeof root==='string'&&/^\/home\/jw\/src\/[A-Za-z0-9._/-]+$/.test(root)&&!root.includes('/../'),'p8-remote-source-path');
 const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
 return ['/home/jw/src/such-fleet/.venv/bin/python','-I','-B',root+'/scripts/native-p8-alice-controller.py','--run','--review',review.remoteReviewPath,'--expect-review',input.sha256,'--pair',review.pairId].map(quote).join(' ');
}
export async function runPrivateP8Owner({root,input,review,policy}){
 need(process.platform==='darwin'&&!process.env.BW_SESSION&&!process.env.SUCH_FLEET_OPERATOR_CONTEXT,'p8-fixed-mac-owner-required');
 need(hash(publicFile(join(root,'packages/e2e/scripts/basicswap-native-mainnet-leader.mjs'),4*1024*1024))===policy.stockOwnerSha256,'p8-stock-owner-source-changed');
 const {openPrivateP8StockOwner,prechargePrivateP8StockOwner}=await import('./basicswap-native-mainnet-leader.mjs');
 const child=spawn('/usr/bin/ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','jw-laptop',privateP8RemoteCommand(review,input)],{shell:false,detached:false,stdio:['pipe','pipe','pipe']});
 const requests=new PassThrough(),replies=child.stdin;let total=0,buffer='',ready=false,terminal,exited=false,closed=false,stopSent=false,diagnostics=0,failure;
 const stop=()=>{if(!exited&&!closed&&!stopSent){stopSent=true;child.kill('SIGTERM');}};
 child.once('exit',()=>{exited=true;});child.stderr.on('data',chunk=>{diagnostics+=chunk.length;if(diagnostics>8192){failure??=Error('p8-remote-diagnostic-bound');stop();}});child.once('error',error=>{failure=Error('p8-remote-start-unknown');requests.destroy(failure);});
 const completion=new Promise(resolve=>child.once('close',(code,signal)=>{closed=true;requests.end();resolve({code,signal});}));
 child.stdout.on('data',chunk=>{try{total+=chunk.length;need(total<=8*1024*1024&&chunk.every(b=>b===10||b>=32&&b<=126)&&buffer.length+chunk.length<=131072,'p8-remote-public-bound');buffer+=chunk.toString('ascii');let at;while((at=buffer.indexOf('\n'))>=0){need(at>0&&at<=65536,'p8-remote-frame-bound');const raw=buffer.slice(0,at),value=JSON.parse(raw);buffer=buffer.slice(at+1);if(!ready){exact(value,['schema','phase','pairId','case32'],'p8-remote-ready-fields');need(value.schema===1&&value.phase==='ready'&&value.pairId===review.pairId&&value.case32===review.case32,'p8-remote-ready-binding');ready=true;continue;}if(value.kind===(review.mode==='assess'?'private-p8-readonly-assessment-result':'private-p8-live-result')){exact(value,['schema','kind','pairId','case32','ok','cause','financialAuthority'],'p8-remote-terminal-fields');need(!terminal&&value.schema===1&&value.pairId===review.pairId&&value.case32===review.case32&&typeof value.ok==='boolean'&&typeof value.cause==='string'&&/^(?:none|p8-[a-z0-9-]{1,100})$/.test(value.cause)&&value.financialAuthority===false,'p8-remote-terminal-binding');terminal=value;requests.end();}else{need(review.mode==='run'&&!terminal,'p8-remote-after-terminal');requests.write(Buffer.from(raw+'\n'));}}}catch{failure??=Error('p8-remote-public-unknown');requests.destroy(failure);stop();}});
 const abort=()=>{failure??=Error('p8-remote-interrupted');requests.destroy(failure);stop();},timer=setTimeout(abort,Math.min(14400000,review.validUntil-Date.now()));process.on('SIGTERM',abort);process.on('SIGINT',abort);
 try{if(review.mode==='run')await servePrivateP8Stock(requests,replies,review,openPrivateP8StockOwner,args=>prechargePrivateP8StockOwner({...args,campaign:policy.campaign,campaignDirectory:policy.campaignDirectory,oldIntentIds:policy.oldIntentIds}));const result=await completion;need(!failure&&!buffer.length&&terminal?.ok===true&&terminal.cause==='none'&&result.code===0&&result.signal===null,'p8-remote-completion-unknown');return terminal;}
 finally{clearTimeout(timer);process.off('SIGTERM',abort);process.off('SIGINT',abort);stop();if(!closed){let timeout;await Promise.race([completion,new Promise(resolve=>{timeout=setTimeout(resolve,10000);})]);clearTimeout(timeout);need(closed,'p8-remote-retirement-unknown');}}
}
