/** Fixed Linux owner routes with a bounded public stock protocol. */
import {spawn} from 'node:child_process';
import {PassThrough} from 'node:stream';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {hash,need,publicFile,canonicalBytes,exact,privateP8MachineSelection,pairScope,MINIMUM_LTC_CASE,PRIVATE_P8_READINESS_MS} from './native-p8-live-policy.mjs';
import {assertPrivateP8StockInputs,servePrivateP8Stock} from './native-p8-stock-bridge.mjs';
export function privateP8RemoteCommand(review,input,machine=false){
 const root=review.remoteSourceDirectory;need(typeof root==='string'&&/^\/home\/jw\/src\/[A-Za-z0-9._/-]+$/.test(root)&&!root.includes('/../'),'p8-remote-source-path');
 const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
 const python=machine?'/usr/bin/python3':'/home/jw/src/such-fleet/.venv/bin/python';
 const command=[python,'-I','-B',root+'/scripts/native-p8-alice-controller.py',machine?'--run-machine':'--run','--review',review.remoteReviewPath,'--expect-review',input.sha256,'--pair',review.pairId].map(quote).join(' ');
 return machine?'umask 077 && ulimit -c 0 && exec '+command:command;
}
function startMachineBroker(machine,input,review){
 const {walletRole}=pairScope(review.pairId);
 need(review.wallet===walletRole,'p8-machine-broker-role');
 const broker=join(homedir(),'Library','Application Support','Smirk Test Custody',walletRole+'-keychain');
 const expires=String(Math.floor(review.validUntil/1000));
 return spawn(broker,['run',machine.runnerSha256,expires,input.path+'.machine.sig'],{
  shell:false,detached:false,stdio:['ignore','ignore','ignore'],
 });
}
export async function runPrivateP8Owner({root,input,review,policy}){
 need(process.platform==='darwin'&&!process.env.BW_SESSION&&!process.env.SUCH_FLEET_OPERATOR_CONTEXT,'p8-fixed-mac-owner-required');
 need(hash(publicFile(join(root,'packages/e2e/scripts/basicswap-native-mainnet-leader.mjs'),4*1024*1024))===policy.stockOwnerSha256,'p8-stock-owner-source-changed');
 const {checkPrivateP8StockOwnerSource,openPrivateP8StockOwner,stockOperatorCause}=await import('./basicswap-native-mainnet-leader.mjs');
 if(review.mode==='run'){
  assertPrivateP8StockInputs(review);
  try {
   checkPrivateP8StockOwnerSource(review.pairId,review.case32);
  } catch(error) {
   const cause=stockOperatorCause(error);
   need(false,/^[a-z][a-z0-9-]{1,84}$/.test(cause)?'p8-stock-source-'+cause:'p8-stock-source-refused');
  }
 }
 const machine=privateP8MachineSelection(root,review);
 const child=spawn('/usr/bin/ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no',machine?'jw@deb':'jw-laptop',privateP8RemoteCommand(review,input,Boolean(machine))],{shell:false,detached:false,stdio:['pipe','pipe','pipe']});
 const requests=new PassThrough(),replies=child.stdin;let total=0,buffer='',ready=false,terminal,exited=false,closed=false,stopSent=false,diagnostics=0,failure;
 let broker,brokerClosed=false,brokerRetired=false,brokerCompletion;
 const stop=()=>{
  if(review.mode==='run'&&!terminal)requests.destroy();
  if(broker&&!brokerClosed)broker.kill('SIGTERM');
  if(!exited&&!closed&&!stopSent){stopSent=true;child.kill('SIGTERM');}
 };
 const refuseBroker=()=>{failure??=Error('p8-machine-broker-refused');requests.destroy(failure);stop();};
 if(machine){requests.on('error',()=>{});replies.on('error',refuseBroker);}
 const startBroker=()=>{
  broker=startMachineBroker(machine,input,review);
  broker.once('error',refuseBroker);
  brokerCompletion=new Promise(resolve=>broker.once('close',(code,signal)=>{
   brokerClosed=true;resolve();
   if(code!==0||signal!==null||failure||closed){refuseBroker();return;}
   brokerRetired=true;
   replies.write(canonicalBytes({schema:1,phase:'machine-broker-retired',case32:review.case32,reviewSha256:input.sha256}),
    error=>{if(error)refuseBroker();});
  }));
 };
 child.once('exit',()=>{exited=true;});child.stderr.on('data',chunk=>{diagnostics+=chunk.length;if(diagnostics>8192){failure??=Error('p8-remote-diagnostic-bound');stop();}});child.once('error',error=>{failure=Error('p8-remote-start-unknown');requests.destroy(failure);});
 const completion=new Promise(resolve=>child.once('close',(code,signal)=>{
  closed=true;
  if(terminal||review.mode!=='run')requests.end();
  else{
   failure??=Error('p8-remote-ended-before-terminal');
   requests.destroy();
  }
  resolve({code,signal});
 }));
 child.stdout.on('data',chunk=>{try{total+=chunk.length;need(total<=8*1024*1024&&chunk.every(b=>b===10||b>=32&&b<=126)&&buffer.length+chunk.length<=131072,'p8-remote-public-bound');buffer+=chunk.toString('ascii');let at;while((at=buffer.indexOf('\n'))>=0){need(at>0&&at<=65536,'p8-remote-frame-bound');const raw=buffer.slice(0,at),value=JSON.parse(raw);buffer=buffer.slice(at+1);if(!ready){exact(value,['schema','phase','pairId','case32'],'p8-remote-ready-fields');need(value.schema===1&&value.phase==='ready'&&value.pairId===review.pairId&&value.case32===review.case32,'p8-remote-ready-binding');ready=true;if(machine)startBroker();continue;}need(!machine||brokerRetired,'p8-machine-broker-not-retired');if(value.kind===(review.mode==='assess'?'private-p8-readonly-assessment-result':'private-p8-live-result')){exact(value,['schema','kind','pairId','case32','ok','cause','financialAuthority'],'p8-remote-terminal-fields');need(!terminal&&value.schema===1&&value.pairId===review.pairId&&value.case32===review.case32&&typeof value.ok==='boolean'&&typeof value.cause==='string'&&/^(?:none|p8-[a-z0-9-]{1,100})$/.test(value.cause)&&value.financialAuthority===false,'p8-remote-terminal-binding');terminal=value;requests.end();}else{need(review.mode==='run'&&!terminal,'p8-remote-after-terminal');requests.write(Buffer.from(raw+'\n'));}}}catch{failure??=Error('p8-remote-public-unknown');requests.destroy(failure);stop();}});
 const abort=()=>{failure??=Error('p8-remote-interrupted');requests.destroy(failure);stop();},timer=setTimeout(abort,Math.min(14400000,review.validUntil-Date.now()));process.on('SIGTERM',abort);process.on('SIGINT',abort);
 let refusedBeforeOwner,declineRetired=false;
 try{
  if(review.mode==='run')({refusedBeforeOwner}=(await servePrivateP8Stock(requests,replies,review,openPrivateP8StockOwner))??{});
  if(refusedBeforeOwner){
   need(review.case32===MINIMUM_LTC_CASE&&review.pairId==='ltc-wow','p8-stock-refusal-scope');
   let timeout;
   try{
    // Let the remote renderer finish its fixed Settings, lock-screen and retirement waits.
    const result=await Promise.race([completion,new Promise((_,reject)=>{
     timeout=setTimeout(()=>reject(Error('p8-pre-accept-retirement-unknown')),4*PRIVATE_P8_READINESS_MS+15000);
    })]);
    declineRetired=!failure&&!buffer.length&&terminal?.ok===false&&terminal.cause===refusedBeforeOwner
     &&brokerRetired&&brokerClosed&&result.code===0&&result.signal===null;
   }finally{clearTimeout(timeout);}
   need(declineRetired,'p8-pre-accept-retirement-unknown');
   need(false,refusedBeforeOwner);
  }
  const result=await completion;need(!failure&&!buffer.length&&terminal?.ok===true&&terminal.cause==='none'&&result.code===0&&result.signal===null,'p8-remote-completion-unknown');return terminal;}
 catch(error){
  if(refusedBeforeOwner&&!declineRetired)need(false,'p8-pre-accept-retirement-unknown');
  if(terminal?.ok===false)need(false,terminal.cause);
  throw error;
 }
 finally{
  clearTimeout(timer);process.off('SIGTERM',abort);process.off('SIGINT',abort);stop();
  if(!closed||(broker&&!brokerClosed)){
   let timeout;
   await Promise.race([Promise.all([completion,brokerCompletion]),new Promise(resolve=>{timeout=setTimeout(resolve,10000);})]);
   clearTimeout(timeout);
   need(closed&&(!broker||brokerClosed),'p8-remote-retirement-unknown');
  }
 }
}
