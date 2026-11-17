/** Resolve the real disabled owner in a fresh process, without loading a native product. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('browser test loader selects only the production disabled config despite ambient selectors',()=>{
 const loader=fileURLToPath(new URL('./browser-platform-loader.mjs',import.meta.url));
 const owner=new URL('../../../native-swap-product-disabled-config.ts',import.meta.url).href;
 const platform=new URL('../native-ordinary-leader-platform.ts',import.meta.url).href;
 const program=`
  import assert from 'node:assert/strict';
  import {registerHooks} from 'node:module';
  import {DISABLED_NATIVE_SWAP_PRODUCT_CONFIG_MODULE} from ${JSON.stringify(owner)};
  let productLoads=0,checkingDisabledLoad=false;
  registerHooks({resolve(name,context,next){
   if(checkingDisabledLoad){productLoads++;throw new Error('Unexpected module load from disabled product');}
   return next(name,context);
  }});
  const name='@smirk/internal/native-swap-product-config';
  assert.equal(import.meta.resolve(name),'data:text/javascript,'+encodeURIComponent(DISABLED_NATIVE_SWAP_PRODUCT_CONFIG_MODULE));
  const {configuration,loadProduct}=await import(name);
  assert.equal(configuration.enabled,false);
  assert.equal(Object.isFrozen(configuration),true);
  assert.equal(Object.hasOwn(configuration,'metadata'),false);
  checkingDisabledLoad=true;
  await assert.rejects(loadProduct(),Error);
  checkingDisabledLoad=false;
  assert.equal(productLoads,0);
  assert.equal(import.meta.resolve('@smirk/internal/native-ordinary-leader-platform'),${JSON.stringify(platform)});
  await assert.rejects(import(name+'/foreign'));
  console.log('Closed config verified; no native product loaded.');
 `;
 const result=spawnSync(process.execPath,['--import','tsx','--import',loader,'--input-type=module','--eval',program],{
  encoding:'utf8',timeout:10000,maxBuffer:16384,
  env:{...process.env,NODE_OPTIONS:'',NODE_PATH:'',SMIRK_PRIVATE_DESKTOP_CANDIDATE:'untrusted-test-selector',SMIRK_NATIVE_SWAP_ADMISSION:'untrusted-test-admission'},
 });
 assert.ifError(result.error);
 assert.equal(result.signal,null);
 assert.equal(result.status,0,result.stderr);
 assert.match(result.stdout,/Closed config verified/);
});
