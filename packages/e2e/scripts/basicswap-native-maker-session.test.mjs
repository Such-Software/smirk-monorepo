import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {admit,admitExports,allowedRequest,main} from './basicswap-native-maker-session.mjs';
const base=join(tmpdir(),'native-maker-guard');
const args=browser=>['--pkg',join(base,'product'),'--peer-pkg',join(base,'peer'),'--wallet-pkg',join(base,'wallet'),'--out',join(base,'new-output'),'--browser',browser];
test('all artifact roles and exactly one supported browser must be explicit',()=>{
 for(const browser of ['chromium','firefox']){const result=admit(args(browser),{});assert.equal(result.browser,browser);assert.equal(result.peerPkg,join(base,'peer'));}
 for(const input of [[],args('webkit'),args('chromium').slice(0,8),[...args('chromium'),'--skip'],[...args('chromium'),'--video'],['--pkg','relative',...args('chromium').slice(2)]])assert.throws(()=>admit(input,{}));
 const wrong=args('chromium');wrong[2]='--fixture';assert.throws(()=>admit(wrong,{}));
});
test('normalized independent directories refuse aliases role reuse and output nesting',()=>{
 for(const [index,value] of [[1,base+'/../product'],[3,join(base,'product')],[5,join(base,'peer')],[7,join(base,'wallet','proof')],[7,base],[7,'/'],[7,join(base,'bad\0leaf')]]){
  const changed=args('chromium');changed[index]=value;assert.throws(()=>admit(changed,{}));
 }
});
test('debug and executable overrides cannot alter the owned ephemeral browser',()=>{
 for(const name of ['PWDEBUG','DEBUG','NODE_OPTIONS','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','PLAYWRIGHT_FIREFOX_EXECUTABLE_PATH'])assert.throws(()=>admit(args('chromium'),{[name]:randomUUID()}));
});
test('source evidence and fixture controls are restricted to the exact literal loopback origin',()=>{
 for(const origin of ['http://127.0.0.1:9100','http://[::1]:9100']){
  for(const path of ['/fixture/incoming','/fixture/await-listener','/counterparty_core_bg.wasm','/api/v1/wallet/utxo/ltc_evidence'])assert.equal(allowedRequest(origin+path,origin),true);
  for(const value of [origin+'/unknown',origin+'/?query=1',origin+'/#fragment',origin.replace(':9100',':9101')+'/'])assert.equal(allowedRequest(value,origin),false);
 }
 for(const origin of ['https://external.invalid','http://localhost:9100','https://127.0.0.1:9100'])assert.equal(allowedRequest(origin+'/',origin),false);
 const credentialed=new URL('http://127.0.0.1:9100/');credentialed.username=randomUUID();assert.equal(allowedRequest(credentialed.href,'http://127.0.0.1:9100'),false);
});
test('missing malformed or secret-bearing export observations cannot admit either role',()=>{
 for(const names of [null,[],['get_spend_key'],['recovery_pair'],['platformownedjournal_inspectPrivateKey'],[null]]){
  assert.throws(()=>admitExports(names,[]));assert.throws(()=>admitExports([],names));
 }
});
test('existing output is refused without touching artifacts dependencies or caller files',async()=>{
 const out=await mkdtemp(join(tmpdir(),'native-maker-output-')),marker=join(out,'marker');
 try{await writeFile(marker,'Owned output guard marker',{flag:'wx'});const input=args('chromium');input[7]=out;await assert.rejects(main(input,{}),error=>error.code==='EEXIST');assert.equal(await readFile(marker,'utf8'),'Owned output guard marker');}
 finally{await rm(out,{recursive:true,force:true});}
});
