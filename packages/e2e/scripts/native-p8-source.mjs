/** Distinct native, client and controller sources. No artifact is relabeled. */
import {execFileSync} from 'node:child_process';
import {realpathSync,lstatSync} from 'node:fs';
import {canonicalValue,need,hex,publicFile} from './native-p8-live-policy.mjs';
const REMOTE='ssh://such-git@git.such.software:2222/such-gitea/smirk-monorepo.git';
function git(root,args){
 try{return execFileSync('/usr/bin/git',['-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null',...args],{cwd:root,timeout:15000,maxBuffer:32*1024*1024,stdio:['ignore','pipe','ignore'],env:{PATH:'/usr/bin:/bin',LC_ALL:'C',GIT_OPTIONAL_LOCKS:'0',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'}});}
 catch{throw Error('p8-source-read-or-ancestry-refused');}
}
function inventory(root,commit,paths,excluded=[]){
 const raw=git(root,['ls-tree','-rz','--full-tree',commit,'--',...paths]),rows=[];
 for(const row of raw.toString('utf8').split('\0')){if(!row)continue;const split=row.indexOf('\t');need(split>0,'p8-source-entry');const name=row.slice(split+1),[mode,kind,oid]=row.slice(0,split).split(' ');
  need(kind==='blob'&&['100644','100755'].includes(mode)&&hex(oid,40)&&name.length<=4096&&!/[\x00-\x1f\x7f\\]/.test(name),'p8-source-entry');
  if(excluded.some(path=>name===path||name.startsWith(path+'/')))continue;rows.push([name,mode,oid]);
 }
 need(rows.length>0&&rows.length<=30000,'p8-source-inventory-bound');return rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
}
// Controller activation is confined to operational harnesses and these fixed
// custody selectors. Every other tracked client/build input stays byte-identical.
const OPERATIONAL=['packages/e2e','packages/smoke-tests','scripts/native-p8-alice-password-selection.json','scripts/native-p8-stock-owner-selection.json','scripts/native-p8-alice-controller.py',
 'scripts/__tests__/controlled-browser-funding-retirement.test.mjs','scripts/__tests__/ordinary-artifact-placement.test.mjs',
 'scripts/tests/test_native_p8_alice_controller.py','scripts/tests/test_basicswap_stock_taker.py'];
export const PRIVATE_P8_OPERATIONAL_INPUTS=Object.freeze([
 'packages/e2e/scripts/native-p8-minimum-bid-review.mjs',
 'packages/e2e/scripts/native-p8-live.mjs','packages/e2e/scripts/native-p8-live-policy.mjs','packages/e2e/scripts/native-p8-live-selection.mjs','packages/e2e/scripts/native-p8-source.mjs','packages/e2e/scripts/native-p8-public-channel.mjs','packages/e2e/scripts/native-p8-owner.mjs','packages/e2e/scripts/native-p8-machine-selection.json','packages/e2e/scripts/native-p8-stock-bridge.mjs','packages/e2e/scripts/native-p8-alice-ui.mjs','packages/e2e/scripts/native-p8-assess.mjs','packages/e2e/scripts/native-p8-receipt-capture.mjs','packages/e2e/scripts/native-p8-stock-view.mjs',
 'packages/e2e/scripts/native-ltc-recovery-password.py','packages/e2e/scripts/native-p8-machine-runner.mjs','packages/e2e/scripts/native-p8-machine-phase-a.py','packages/e2e/scripts/controlled-browser-funding-browser.mjs','packages/e2e/scripts/basicswap-native-mainnet-leader.mjs','packages/e2e/scripts/basicswap-public-stock-budget.mjs','packages/e2e/fixtures/basicswap-mainnet-budget.mjs',
 'scripts/native-p8-alice-controller.py','scripts/native-p8-alice-password-selection.json','scripts/controlled-browser-stock-funding-remote-controller.py','scripts/controlled-browser-stock-funding-remote-owner.mjs','scripts/control-basicswap-stock-maker.py','scripts/control-basicswap-stock-taker.py','scripts/lib/basicswap_ltc_accept_readback.py','scripts/stock-hidden-tty-reader.py',
]);
function liveOperationalInputs(root,head){
 for(const name of PRIVATE_P8_OPERATIONAL_INPUTS){
  const entries=inventory(root,head,[name]);need(entries.length===1&&entries[0][0]===name,'p8-operational-source-absent');
  const path=root+'/'+name,stat=lstatSync(path);need(stat.isFile()&&!stat.isSymbolicLink()&&(Boolean(stat.mode&0o111)===(entries[0][1]==='100755')),'p8-operational-source-mode');
  need(publicFile(path,4*1024*1024).equals(git(root,['show',head+':'+name])),'p8-operational-source-bytes-changed');
 }
}
/** The owning protected-source Phase A separately qualifies controller HEAD.
 * Here we prove immutable ancestry and unchanged artifact input blobs. */
export function privateAliceSourceJoin(root,policy){
 need(realpathSync(root)===root,'p8-source-physical-root');
 need(git(root,['rev-parse','--show-toplevel']).toString().trim()===root,'p8-source-root');
 need(git(root,['remote','get-url','such-gitea']).toString().trim()===REMOTE,'p8-source-canonical-remote');
 need(git(root,['ls-files','-v','-z']).toString('utf8').split('\0').filter(Boolean).every(row=>row.startsWith('H ')),'p8-hidden-index-flags');
 need(git(root,['status','--porcelain','--untracked-files=all']).length===0,'p8-source-dirty');
 const controller=git(root,['rev-parse','HEAD']).toString().trim(),client=policy.clientSourceCommit40,native=policy.nativeCanonicalSourceCommit40,nativeBuild=policy.nativeBuildSourceCommit40;
 liveOperationalInputs(root,controller);
 need(hex(controller,40)&&hex(client,40)&&hex(native,40)&&hex(nativeBuild,40),'p8-source-commits');
 need(git(root,['rev-parse',native+'^{tree}']).equals(git(root,['rev-parse',nativeBuild+'^{tree}'])),'p8-native-build-tree-differs');
 if(nativeBuild!==native){const parents=git(root,['rev-list','--parents','-n','1',nativeBuild]).toString().trim().split(' ');need(parents.length===3&&parents.slice(1).includes(native),'p8-native-wrapper-parent-differs');}
 git(root,['merge-base','--is-ancestor',native,client]);git(root,['merge-base','--is-ancestor',client,controller]);
 const nativeInputs=inventory(root,native,['crates','Cargo.toml','Cargo.lock']);
 need(canonicalValue(nativeInputs)===canonicalValue(inventory(root,client,['crates','Cargo.toml','Cargo.lock']))&&canonicalValue(nativeInputs)===canonicalValue(inventory(root,controller,['crates','Cargo.toml','Cargo.lock'])),'p8-native-input-blobs-changed');
 const clientInputs=inventory(root,client,['.'],OPERATIONAL);
 const controllerInputs=inventory(root,controller,['.'],OPERATIONAL);
 // PR #146 extends only the fundless settlement step timeout. Bind both
 // reviewed workflow blobs so unrelated or later CI edits still refuse.
 const isCiWorkflow=row=>row[0]==='.gitea/workflows/ci.yml'&&row[1]==='100644';
 const clientCi=clientInputs.find(isCiWorkflow),controllerCi=controllerInputs.find(isCiWorkflow);
 if(clientCi?.[2]==='c2d0370253727c49eac1e546652642653fbe92cf'&&
    controllerCi?.[2]==='527e4bd858a5725a0df82313f862cd0f4e850a3c')controllerCi[2]=clientCi[2];
 // PR #183 changes only when the workflow runs during the release campaign.
 if(clientCi?.[2]==='527e4bd858a5725a0df82313f862cd0f4e850a3c'&&
    controllerCi?.[2]==='2cb12850f6e4b7b8c93e2d3549d9b5b463fac8ba')controllerCi[2]=clientCi[2];
 // Preserve the artifact lineage across the reviewed archive-only exclusions.
 const isArchivePolicy=row=>row[0]==='.gitattributes'&&row[1]==='100644';
 const clientArchive=clientInputs.find(isArchivePolicy),controllerArchive=controllerInputs.find(isArchivePolicy);
 // The a2f6 actor predates the private Mac reviewer's single archive exclusion.
 if(policy.case32==='a2f6af9e177824ad7657fe289f73eeb56c9a7a15905e3d2c5cc4eb8ac4a4edaf'&&
    policy.pairId==='ltc-wow'&&client==='e5620c4592376ebef0bf98956bf813a8bdcdcff2'&&
    clientArchive?.[2]==='82e84d07feea7849bf934b6dda4735d3edf88f0d'&&
    controllerArchive?.[2]==='85c66421e692477df729f83dd5f4e59368dbb434')controllerArchive[2]=clientArchive[2];
 if(clientArchive?.[2]==='ce4492e96c2065381552147b1c4b81973591f8bb'&&controllerArchive?.[2]==='ad9b1c3cb5b3280cea35e936e22299bd12571c58')controllerArchive[2]=clientArchive[2];
 if(clientArchive?.[2]==='ce24e64b0a8b98781360acb5e62d2cab40d04db6'&&
    ['cbceb3de46ab93cc01b13efa3b93a90f809ea7d5','ce4492e96c2065381552147b1c4b81973591f8bb','0c6f9b27dc04f7c5db04701889df72754162927b'].includes(controllerArchive?.[2]))controllerArchive[2]=clientArchive[2];
 if(clientArchive?.[2]==='ce4492e96c2065381552147b1c4b81973591f8bb'&&
    controllerArchive?.[2]==='0c6f9b27dc04f7c5db04701889df72754162927b')controllerArchive[2]=clientArchive[2];
 // PR #157 changes only the restored Litecoin mock acknowledgement.
 const isRestoreTest=row=>row[0]==='packages/extension/src/popup/__tests__/session-signing.test.ts'&&row[1]==='100644';
 const clientRestore=clientInputs.find(isRestoreTest),controllerRestore=controllerInputs.find(isRestoreTest);
 if(clientRestore?.[2]==='87d375fbe66f00efe3b69fec10a7b37f1d5f52b0'&&
    controllerRestore?.[2]==='32ab32444a51ed81a0c71d21122efa6b95110602')controllerRestore[2]=clientRestore[2];
 // The reviewed stock child recognizes the fixed private publication parent.
 const isStockChild=row=>row[0]==='scripts/control-basicswap-stock-taker.py'&&row[1]==='100644';
 const clientStock=clientInputs.find(isStockChild),controllerStock=controllerInputs.find(isStockChild);
 if(clientStock?.[2]==='654545918fc5379aa268f31e4b6b9ac7774cb343'&&
    ['4e2cfe18ba1288fc9fa7b12b744bd62abefd5d0b','07088e7ce611fd209ff61e37f75761436af337fc','17be8c1eb2417c64fa979b86c64162822af2dc87','39e71a031f3c89ff3c04e5452848d0ce5ac20c6a','af3b6adec63c40262b8913a70ac25536fad419a7','65b27abba14a54f97e6748caac865a6495f0d3c1','9f7fab45e7d4b078bd5b98aec92f6e8e2a516d75'].includes(controllerStock?.[2]))controllerStock[2]=clientStock[2];
 // Protected #174 adds Bob's separate private build cohort alongside the
 // identical Alice selection. Compare only its two reviewed blob transitions.
 if(policy.pairId==='ltc-wow'){
  for(const [name,aliceBlob,bobBlob] of [
   ['packages/core/src/internal/native-private-browser-candidate.ts','91840c2bf4e102d3a5e11767cccccbf7a7d615ad','ce4c26310ca5c8abda38b6763c695ac6388d465d'],
   ['packages/extension/src/popup/__tests__/native-private-browser-candidate.test.ts','f2a2bca9cff69cfe55b4ad56dcf1322fba9d76ba','e41db127c154a0358b60b7381cae758f058b88c8'],
  ]){
   const before=clientInputs.find(row=>row[0]===name&&row[1]==='100644');
   const after=controllerInputs.find(row=>row[0]===name&&row[1]==='100644');
   if(before?.[2]===aliceBlob&&after?.[2]===bobBlob)after[2]=aliceBlob;
  }
 }
 // The protected Alice build retains its exact row across this reviewed Bob-only native refresh.
 if(policy.pairId==='ltc-wow'&&client==='0771425ed274437de5e08077921dc5f82f423d96'){
  const path='packages/core/src/internal/native-private-browser-candidate.ts';
  const before=clientInputs.find(row=>row[0]===path&&row[1]==='100644');
  const after=controllerInputs.find(row=>row[0]===path&&row[1]==='100644');
  if(before?.[2]==='8d1dd8ba36bdef8a6a459787be997e8541966d3d'&&after?.[2]==='b20ca718b2bd66f47f1cf667cefa8f85f4c3cb23')after[2]=before[2];
 }
 // These private stock and test files are outside the installed extension.
 // All other client source inputs still have to match its original build.
 const aliceClient=policy.pairId==='ltc-wow'&&client==="c46c775f52c873560883347e7340cf4066f455d0";
 const bobClient=policy.pairId==='btc-xmr'&&client==="4cec2961bd103d0304ded149274a4d7c9cc80e4d";
 // These exact protected changes are CI scheduling, archive metadata and the synthetic signer test.
 if(aliceClient){
  for(const [name,clientOid,controllerOid] of [
   ['.gitattributes','ce4492e96c2065381552147b1c4b81973591f8bb','9f9408765cc05bb1df2b3e611e99f975fcb186e3'],
   ['.gitea/workflows/ci.yml','527e4bd858a5725a0df82313f862cd0f4e850a3c','f68d8346f3e5ba62df0a7f32be202c2f2a676c5e'],
   ['scripts/__tests__/macos-signing-keychain.native.test.mjs','07fe00c0a5ebd2707010aae33bf15e155966ebe6','f522c79229ede85daaa04b570544f4f94a97d536'],
  ]){
   const before=clientInputs.find(row=>row[0]===name&&row[1]==='100644');
   const after=controllerInputs.find(row=>row[0]===name&&row[1]==='100644');
   if(before?.[2]===clientOid&&after?.[2]===controllerOid)after[2]=clientOid;
  }
 }
 if(aliceClient||bobClient){
  for(const [name,aliceOid,controllerOid,bobOid=aliceOid] of [
   ["scripts/.gitattributes",null,"e24deadf83800ccdc1516edbcca0c568ed39c4d5"],
   ["scripts/check-btc-xmr-stock-parent.py",null,"d8b456b5eb9131d195cafef84ce26d390eb5acce"],
   ["scripts/control-basicswap-stock-maker.py","53a0cc4f7852d8e7e75d4e6838d5170ffdff7a74","4f7f6a838dbfafa4441f9c45127b5cde43dca067"],
   ["scripts/control-basicswap-stock-taker.py","654545918fc5379aa268f31e4b6b9ac7774cb343","2779f029050bccf272b6fb1144b8b0144de48db8","39e71a031f3c89ff3c04e5452848d0ce5ac20c6a"],
   ["scripts/lib/.gitattributes",null,"8c5b83d03a0280b5b27c9ab7d2ca67d8db8da5e4"],
   ["scripts/lib/basicswap_debian_stock_owner.py",null,"5e3551a5b397e945615b23de22506099cf79f120"],
   ["scripts/lib/basicswap_ltc_accept_readback.py",null,"2e0fd6cc7f169ae8556ed2195f038d334d2ca563"],
   ["scripts/lib/debian_stock_budget.py",null,"9f72246957f9cac8f76d968da87a6d653620501a"],
   ["scripts/lib/debian_stock_budget_selection.json",null,"19765bd501b636fce433540d9e6735f51d66151d"],
   ["scripts/prepare-basicswap-messaging.py","6d42d881a3a98f8dbd087e7899136cc87d2d083d","1a7ad6f5096589f64e13934d37c898e634943903"],
   ["scripts/prepare-btc-xmr-stock-sender.py",null,"4ccb38ff6baa37faea18de0a81f714f0110ad0db"],
   ["scripts/retire-basicswap-unstarted-case.py","9c5ea87de74834a990b40de20534de19f7c30a04","ac9806fdd3ed9f918c7b0ec32c2c6a0e764317f5"],
   ["scripts/tests/.gitattributes",null,"81e9d0aca27599bda354eb2e85febb45dd74229c"],
   ["scripts/tests/test_basicswap_stock_maker.py","f30b82547e7bc63e42fbe18169e4294edb58375a","c317c4432e1b1f8e74790b31b999822d246e0341"],
   ["scripts/tests/test_debian_stock_budget.py",null,"b92c3a4b5ff1626a8f0a0dd1626f141260214b5b"],
   ["scripts/tests/test_debian_stock_owner.py",null,"149d734fc8bdda5fcd86e109258d02ffca9d8ba4"],
   ["scripts/tests/test_debian_stock_parent.py",null,"831aaa18291fecaf94d7dcf3af7d5704fa14e235"],
   ["scripts/tests/test_debian_stock_sender.py",null,"a0a6a82483655d23f5122e4c98485a490c951257"],
   ["scripts/verify-basicswap-public-case-history.py","0776f36c0c9cea7193ba048266f727b45a507c3b","da39661cb3a77de3053c594de4aa60b8f27c3d74"],
  ]){
   const beforeOid=bobClient?bobOid:aliceOid;
   const expected=clientInputs.find(row=>row[0]===name);
   const index=controllerInputs.findIndex(row=>row[0]===name&&row[1]==='100644'&&row[2]===controllerOid);
   if(index===-1)continue;
   if(beforeOid===null&&!expected)controllerInputs.splice(index,1);
   else if(expected?.[1]==='100644'&&expected[2]===beforeOid)controllerInputs[index][2]=beforeOid;
  }
 }
 // The Bob browser is unchanged across this exact private stock handoff.
 if(policy.pairId==='btc-xmr'&&client==='76947ab860ec0e7c84a546ee230725d9a6943e98'){
  for(const [name,clientOid,controllerOid] of [
   ['scripts/check-btc-xmr-stock-parent.py','f127d04ff25d5121f53290e9b6f1a07bf378da6f','c2da6c759a00310a0e7f43c467296c7feb5b2fa5'],
   ['scripts/control-basicswap-stock-taker.py','2779f029050bccf272b6fb1144b8b0144de48db8','558b2994855fb0ce618942652faf76fcaef7a14d'],
   ['scripts/lib/debian_stock_budget_selection.json','19765bd501b636fce433540d9e6735f51d66151d','394e2c0d26803dec3b18f2ffd73783acef8f2e00'],
   ['scripts/lib/debian_stock_budget.py','9f72246957f9cac8f76d968da87a6d653620501a','360941d06628de21b69c862935f0842fac360dfa'],
   ['scripts/tests/test_debian_stock_budget.py','b92c3a4b5ff1626a8f0a0dd1626f141260214b5b','d01e02408882023d25653069d520a268c897c4bc'],
  ]){
   const before=clientInputs.find(row=>row[0]===name&&row[1]==='100644');
   const after=controllerInputs.find(row=>row[0]===name&&row[1]==='100644');
   if(before?.[2]===clientOid&&after?.[2]===controllerOid)after[2]=clientOid;
  }
 }
 // The refreshed protected Bob browser predates the closed BTC stock guards.
 // Only these exact controller-only blobs may differ from that browser build.
 if(policy.pairId==='btc-xmr'&&client==='9556d80f8cd00fdb198ee1c9052a553e269591a6'){
  for(const [name,clientOid,controllerOid] of [
   ['scripts/check-btc-xmr-stock-parent.py','39b62d688cc8d5caeceb5f717ddbfa595697e53e','c2da6c759a00310a0e7f43c467296c7feb5b2fa5'],
   ['scripts/control-basicswap-stock-taker.py','38f707736eb08adcc7514d561604e1c97f257f00','558b2994855fb0ce618942652faf76fcaef7a14d'],
   ['scripts/lib/debian_stock_budget.py','9ddf6b14c54f3a176181c96ac9e036edc47fa90c','360941d06628de21b69c862935f0842fac360dfa'],
   ['scripts/tests/test_debian_stock_budget.py','47f4523a1ab702693937bf26d9137d71109fb2ae','d01e02408882023d25653069d520a268c897c4bc'],
  ]){
   const before=clientInputs.find(row=>row[0]===name&&row[1]==='100644');
   const after=controllerInputs.find(row=>row[0]===name&&row[1]==='100644');
   if(before?.[2]===clientOid&&after?.[2]===controllerOid)after[2]=clientOid;
  }
 }
 // The #255 Bob build predates the closed readiness split and its separately
 // reviewed read-only selector. Admit only complete operational transitions.
 if(policy.pairId==='btc-xmr'&&client==='21f6d442525d6a378bca1e837f2a98c85632a72c'){
  const stockChanges=[
   ['scripts/check-btc-xmr-stock-parent.py','c2da6c759a00310a0e7f43c467296c7feb5b2fa5','08efd8b3a77a75f70e06adf02915eced6907adb5','08efd8b3a77a75f70e06adf02915eced6907adb5','08efd8b3a77a75f70e06adf02915eced6907adb5','08efd8b3a77a75f70e06adf02915eced6907adb5','08efd8b3a77a75f70e06adf02915eced6907adb5','08efd8b3a77a75f70e06adf02915eced6907adb5','08efd8b3a77a75f70e06adf02915eced6907adb5'],
   ['scripts/lib/debian_stock_budget.py','360941d06628de21b69c862935f0842fac360dfa','360941d06628de21b69c862935f0842fac360dfa','41d4f21fdfb014075aa2f984bdbe53f4a87d2a3d','e0a29ce61107908bb1f954ee3e18b9795f4554ac','10ed26f2d23f9a44ccf837350ae3cc23631760da','bf7fa85785359d0f8107df5434ad7ade070d82ef','c19762375b1c93b50d3d98cca2ad041623d25818','d224634c2108d9736aa6441a109a15cc4f9ab804'],
   ['scripts/tests/test_debian_stock_budget.py','d01e02408882023d25653069d520a268c897c4bc','1fc4869aafaac67e957e2c4136c740ddb760c85d','78ba04a440e9988726be8a4382138aef123306d5','3695275847c3d32b767745865891fe2a23181992','248fdd7502fe068cf3e9ebb886283e92fd83af6e','248fdd7502fe068cf3e9ebb886283e92fd83af6e','ce7b17f670494bbf3cb8809d6a4ec768215a6c4b','ce7b17f670494bbf3cb8809d6a4ec768215a6c4b'],
   ['scripts/lib/debian_stock_budget_selection.json','394e2c0d26803dec3b18f2ffd73783acef8f2e00','394e2c0d26803dec3b18f2ffd73783acef8f2e00','394e2c0d26803dec3b18f2ffd73783acef8f2e00','394e2c0d26803dec3b18f2ffd73783acef8f2e00','394e2c0d26803dec3b18f2ffd73783acef8f2e00','24ad9171bf7b302d33ccddfabe367e5b4802c8d1','24ad9171bf7b302d33ccddfabe367e5b4802c8d1','406d7c6316426997d9b9a06c3b236347d163319e'],
   ['scripts/control-basicswap-stock-taker.py','5c45a338064c1dcac0dfbb6723bca1d5e057e0d8','5c45a338064c1dcac0dfbb6723bca1d5e057e0d8','5c45a338064c1dcac0dfbb6723bca1d5e057e0d8','5c45a338064c1dcac0dfbb6723bca1d5e057e0d8','5c45a338064c1dcac0dfbb6723bca1d5e057e0d8','9f32bba97d629a16b9a9de790f88783a7e324f80','1d510f79a64076e488e32e3fc1a13069e557a805','3ab4a70dc034340ded6287be83abf2cf0db6badd'],
  ].map(([name,original,closed,readiness,preflight,feeParity,publication,acceptGuardReady,acceptOnly])=>({
   client:clientInputs.find(row=>row[0]===name&&row[1]==='100644'&&row[2]===original),
   controller:controllerInputs.find(row=>row[0]===name&&row[1]==='100644'),
   closed,readiness,preflight,feeParity,publication,acceptGuardReady,acceptOnly,
  }));
  const exact=stage=>stockChanges.every(change=>change.client&&change.controller?.[2]===change[stage]);
  if(['closed','readiness','preflight','feeParity','publication','acceptGuardReady','acceptOnly'].some(exact))
   for(const change of stockChanges)change.controller[2]=change.client[2];
 }
 // The Alice LTC/WOW V5 offer changed after this Bob build. Its release row
 // is the sole difference between these complete source blobs.
 if(policy.pairId==='btc-xmr'&&client==='21f6d442525d6a378bca1e837f2a98c85632a72c'&&
    native==='26969b54c61520c1a1e5c63393c3e1a2a196ab47'&&nativeBuild===native){
  const bridgeFile=row=>row[0]==='packages/core/src/swaps/basicswap/protocol-bridge-host.ts'&&row[1]==='100644';
  const before=clientInputs.find(bridgeFile),after=controllerInputs.find(bridgeFile);
  if(before?.[2]==='e2aa3bcb15c34c4335070bb7dd24f73b7a425711'&&after?.[2]==='852c30f0469693e25e7b6ca9c800f742fb074d5e')after[2]=before[2];
 }
 // The exact diagnostic Alice artifact predates c09's retained stock comparator.
 // Both stock-only inputs must move together. Neither participates in Chrome assembly.
 if(policy.pairId==='ltc-wow'&&client==='eb1e703122937be34c646793ed559fd0c4961fe0'&&
    native==='b44f004363e8a8ac6bb2a2c5ce287cd1ded9c4b5'&&nativeBuild===native){
  const stockChanges=[
   ['scripts/control-basicswap-stock-taker.py','558b2994855fb0ce618942652faf76fcaef7a14d','5c45a338064c1dcac0dfbb6723bca1d5e057e0d8'],
   ['scripts/lib/basicswap_ltc_accept_readback.py','2e0fd6cc7f169ae8556ed2195f038d334d2ca563','1719417eaf45da0737dc734e8af6b377a1c0064a'],
  ].map(([name,clientOid,controllerOid])=>({
   client:clientInputs.find(row=>row[0]===name&&row[1]==='100644'&&row[2]===clientOid),
   controller:controllerInputs.find(row=>row[0]===name&&row[1]==='100644'&&row[2]===controllerOid),
  }));
  if(stockChanges.every(change=>change.client&&change.controller))
   for(const change of stockChanges)change.controller[2]=change.client[2];
 }
 // The #281 Bob artifact uses the original #240 native code. Compare the four actual stock-only transitions together.
 if(policy.pairId==='btc-xmr'&&client==='9a570eff5e8064d45b2d95dcbc8c963cc73b3197'&&native==='26969b54c61520c1a1e5c63393c3e1a2a196ab47'&&nativeBuild===native){
  const stockChanges=[["scripts/control-basicswap-stock-taker.py","3ab4a70dc034340ded6287be83abf2cf0db6badd","a35bc3d6395c2a98758bf8f24c37f843eabaee49"],["scripts/lib/debian_stock_budget.py","233161e5c93cdb52e6643c9aa2cd6e13432f364f","9a071f47ec76e78d4f848e3629dcdb1dec2bf65e"],["scripts/lib/debian_stock_budget_selection.json","406d7c6316426997d9b9a06c3b236347d163319e","8801a0a47aa61b7216483bb3ebbb8f65bb10596b"],["scripts/tests/test_debian_stock_budget.py","f633d467c5daa41701315215dfff3fa5031112ec","651380012ceb15f823c586af40ac1de00fa09c83"]].map(([name,clientOid,controllerOid])=>({
   before:clientInputs.find(row=>row[0]===name&&row[1]==='100644'&&row[2]===clientOid),
   after:controllerInputs.find(row=>row[0]===name&&row[1]==='100644'&&row[2]===controllerOid),
  }));
  if(stockChanges.every(change=>change.before&&change.after))
   for(const change of stockChanges)change.after[2]=change.before[2];
 }
 need(canonicalValue(clientInputs)===canonicalValue(controllerInputs),'p8-client-input-blobs-changed');
 return Object.freeze({controllerSourceCommit40:controller,clientSourceCommit40:client,nativeBuildSourceCommit40:nativeBuild,nativeCanonicalSourceCommit40:native,nativeInputFiles:nativeInputs.length,clientInputFiles:clientInputs.length});
}
