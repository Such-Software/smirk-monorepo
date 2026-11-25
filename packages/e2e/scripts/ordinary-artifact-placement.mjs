#!/usr/bin/env node
/** Replace one retired original-origin public extension graph. Never opens a wallet or browser. */
import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,mkdir,mkdtemp,open,realpath,rename,rm} from 'node:fs/promises';
import {execFileSync,spawn} from 'node:child_process';
import {dirname,join,resolve} from 'node:path';
import {homedir,hostname} from 'node:os';
import {fileURLToPath} from 'node:url';
import {ordinaryArtifactPlacementSelection} from './ordinary-artifact-placement-selection.mjs';

const OWNER_URL=import.meta.url;
const ROOT=resolve(fileURLToPath(new URL('../../../',OWNER_URL)));
const BASE='/home/jw/Build/smirk-first-native-r6-case-20261027';
const ORIGINAL=Object.freeze({extension:BASE+'/prepared/extension',profile:BASE+'/alice-profile-r1',
 ownerDirectory:'/home/jw/Build/smirk-ltc-funded-recovery-20261104',extensionId:'bleihakflfjkkellikdlfjkgbcbmcmil',
 preparation:BASE+'/prepared/preparation.json',preparationSha256:'ad766a68881aec2ee187afd3d1ed4b26d8f791ac8df2cbd55b06c0502ef2a5cc'});
const RESTORED_ALICE=BASE+'/alice-vault-profile-r1';
const DEBIAN_ASSEMBLY='mac-verified-private-chrome-assembly-v1';
const BOB_ASSEMBLY='mac-verified-bob-private-chrome-assembly-v1';
const BOB=Object.freeze({
 profile:BASE+'/bob-vault-profile-r2',
 candidateDirectory:'/home/jw/Build/smirk-p8-deb-20261121/bob-4cec2961-candidate-r3/staged',
 candidateCommit:'4cec2961bd103d0304ded149274a4d7c9cc80e4d',
 candidateGraph:'c0fd6587531fb61c5be6fcc3a3a52d5f9a75199a30898f930ab6341d5bb03d00',
 predecessorGraph:'1261be386b059167e08141bafc628c3e692d19ebbd67336a9a11a72555dfcf44',
 profileSha256:'d07cdda2e3333043381adc451face05ec041e503504eba166ea4508e41d97a47',
 aliceProfileSha256:'eff676f247f6c21288985b5c1b8ec7aa5eacab0ebf2787f927846e913081b76e',
 walletFingerprint:'8e742f6a07bcfff4e5503a0acf934faa0bf1b715c2b8edc7c68036a6db194eba',
 assessmentSha256:'b9367ddf96b33811c7596ffacb67a9c37be3617d7378af0c36dee5fc025aff7b',
 nativeAdmissionSha256:'60514f5d63d9ab82b11a04046955f58c43c4c00d6ef4a56ad087f5fb88bb3ea4',
 candidateEvidenceSha256:'28bf347317ba04bfdafe5dc2c9defc89e14bb73a1120a7276fd63072135c7c83',
 assemblyResultSha256:'cf4940bf16be2fa88cbb88f3fa42bd40891c52fe1a3952686da15cb65a9a22c3',
 assemblyTerminalSha256:'0e07a35b3bdbfa98a2d74a6fd9ff316d21393538774b49a78cb7c4d31703673e',
 assemblyLogSha256:'71513341b31cfc359f95aa949442fa93836f9f4933abc483fa42e3c6f07f29a9',
});
const BOB_UPGRADE=Object.freeze({
 ...BOB,
 operationId:'0ca24b929ca50d42ef948543ece6d9ae',
 candidateDirectory:'/home/jw/Build/smirk-p8-deb-20261121/bob-98b69806-candidate-r4/staged',
 candidateCommit:'98b698060c0d346038097a80df151aafa227db7e',
 candidateGraph:'747cf6ea0edf1dab32cd2c9a5256fe2a3923033d91510439a0ee19ebe8b37dfd',
 predecessorGraph:'c0fd6587531fb61c5be6fcc3a3a52d5f9a75199a30898f930ab6341d5bb03d00',
 assemblyResultSha256:'398c79416d8464dfbe05e9b7935b9b22c6a408389e202cea71f953ee89a76eca',
 assemblyTerminalSha256:'896feb15041c46a890fe16f6c85b00f1bd9914a14c141944810b0772f73318b8',
 assemblyLogSha256:'97c5a74e3fe0da0fe0a55359cfcbd8c998a10eec758e965bec2ce4897808147a',
});
const BOB_FRESH=Object.freeze({
 ...BOB_UPGRADE,
 operationId:'6d325d97aa584086baaf4e25aa54965b',
 candidateDirectory:'/home/jw/Build/smirk-p8-deb-20261121/bob-76947ab8-candidate-r5/staged',
 candidateCommit:'76947ab860ec0e7c84a546ee230725d9a6943e98',
 candidateGraph:'f753d35fef4e890eabf409ebd15d59992af76074c7faa5327f8f1c41555ee8ee',
 predecessorGraph:BOB_UPGRADE.candidateGraph,
 assemblyResultSha256:'2e6cdfd27e7d41a2218ae04eb43cd3ba09bdea3d3aeb978b4ae7343e1cf0452c',
 assemblyTerminalSha256:'e0ab510a828267e842225e29eabf5dccebbaaec6b5321a070a8efb47857c144d',
 assemblyLogSha256:'6f084bc36f62ea41c04d6198496c22fdf41fcc8786d15009d65915e80c30bba8',
});
const BOB_UPGRADE_COMPLETION=Object.freeze({
 path:BASE+'/ordinary-placement/runs/'+BOB_UPGRADE.operationId+'/completion.json',
 sha256:'38202a6c4fb340e68b2e75e039732f9bb434414ac17baa87a89c37f18c645063',
});
const BOB_UPGRADE_BACKUP=ORIGINAL.extension+'.pre-ordinary-'+BOB_UPGRADE.operationId;
const freshBob=review=>bobPlacement(review)&&review.operationId===BOB_FRESH.operationId;
const upgradedBob=review=>bobPlacement(review)&&(freshBob(review)||review.candidateClientCommit===BOB_UPGRADE.candidateCommit);
const bobCohort=review=>fourthBob(review)?BOB_FOURTH:rebuiltBob(review)?BOB_HISTORY:freshBob(review)?BOB_FRESH:upgradedBob(review)?BOB_UPGRADE:BOB;
const REINSTALLED_BOB_COMPLETION=Object.freeze({
 path:BASE+'/ordinary-placement/runs/7f108e133fff47879f19db5310cbc1cf/completion.json',
 sha256:'44d2fde58a373330b5efa9e2659eeb3d77071072d556b4c51312385f3c66f43c',
});
const REINSTALLED_ALICE_BACKUP=ORIGINAL.extension+'.pre-ordinary-7f108e133fff47879f19db5310cbc1cf';
const bobPlacement=review=>review.evidence?.kind===BOB_ASSEMBLY;
const aliceRestoration=review=>review.evidence?.kind===DEBIAN_ASSEMBLY&&Object.hasOwn(review,'retiredBob');
const debianPlacement=review=>review.evidence?.kind===DEBIAN_ASSEMBLY||bobPlacement(review);
const profileDigest=value=>hash(Buffer.from(canonical(value)+'\n'));
const BOB_OPERATION='bc208e9f5a784f95bcd279fd429c5766';
const ORIGINAL_ALICE_CLIENT='c46c775f52c873560883347e7340cf4066f455d0';
const ALICE_BACKUP=ORIGINAL.extension+'.pre-ordinary-'+BOB_OPERATION;
const ALICE_R5_RESTORE='4654f283f6141d6367354ed8bc69960e';
const BOB_R5_RESTORE=Object.freeze({
 operationId:BOB_FRESH.operationId,graph:BOB_FRESH.candidateGraph,previousGraph:BOB_FRESH.predecessorGraph,
 source:'50f3e9263473dc37bf6535e9ef413cddc8b9387e',
 completionSha256:'61daae6cf2e228b815c26eb9df5f1215ae0964cccf76881e3d0dec1477b633ab',
});
const BOB_R5_LOCKED=Object.freeze({
 path:BASE+'/ordinary-placement/reviews/'+ALICE_R5_RESTORE+'.bob-locked.json',
 sha256:'5a3afa6748d273bde96742743dc241c401a5cbf78b7b224e0079252d12b7b6c2',
});
const BOB_R5_OWNER='/home/jw/Build/smirk-p8-deb-20261121/bob-funded-owner/recovery-owner.lock';
const ALICE_HISTORY_OPERATION='b0e2066face839b0daaad3560e0ce045';
const ALICE_HISTORY=Object.freeze({
 directory:'/home/jw/Build/smirk-p8-deb-20261121/alice-0fa4aaa0-history-candidate/staged',
 client:'0fa4aaa08d76711fecdfd79a0ef886afb9defe6a',
 nativeSource:'b44f004363e8a8ac6bb2a2c5ce287cd1ded9c4b5',
 graph:'9e6b3a059178964d394ac4e7644ce0506ca0a92d276da021fe52de799bdd3aba',
 process:Object.freeze({path:'/home/jw/Build/smirk-p8-deb-20261121/alice-retained-history-ids-2/browser-owner.json',
  sha256:'6b980b55e9e210ab6a06c45c06b4cb6a62166341f9bea1ae0ca8c33f24828e78'}),
 retirement:Object.freeze({path:'/home/jw/Build/smirk-p8-deb-20261121/alice-retained-history-ids-2/browser-retirement.json',
  sha256:'c4cb94d43ea6fb6613309003a5ebc6e8dfb499741cfe41f02e9e6f9863369143'}),
 assemblyResultSha256:'54feb08a2d33bbec56a3ac503cfaa010fc2a28711d70490aa57e388d6ca7b58d',
 assemblyTerminalSha256:'bd81ad0c7a82c8642ed2ff3a6b28f028ae2cdb1ddbf9bf12b1a6854b14edf356',
 assemblyLogSha256:'00e99a6aae4b0418d19ac697c7adc6081b630ef8954cc7969616ba0843cd1bcd',
 nativeAdmissionSha256:'5da0400e098d3b8ad7b43bbe7edc93673abc1e8568327144f2dfc0314ab6f7ad',
 candidateEvidenceSha256:'5163b30b6276ebcca84fd232c9bea831b7568c126edd7a188dda2738833fbba6',
});
const ALICE_HISTORY_PREDECESSOR=Object.freeze({
 path:BASE+'/ordinary-placement/runs/'+ALICE_R5_RESTORE+'/completion.json',
 sha256:'d84c6f14a282d5a82cbc610e6ff83c6dfa3a3cabbf4a833ab268f7b92d2736f8',
});
const ALICE_DIAGNOSTIC_OPERATION='84537efb4f6d2629c6cd98835f014995';
const ALICE_DIAGNOSTIC=Object.freeze({"assemblyLogSha256":"3444cafc3d582909554aa99a99f0d3b7aec76962739ca28d0d4dcbef5718b42b","assemblyResultSha256":"ac7f96beef3fc56c02589cc4ac7b3692c7a9d7b65537e607ebcf94e3a8288c54","assemblyTerminalSha256":"669444600d65da62ebaf63065c2ab88689435f6cd861b8255e6f5f9ff18956ee","candidateEvidenceSha256":"5163b30b6276ebcca84fd232c9bea831b7568c126edd7a188dda2738833fbba6","client":"eb1e703122937be34c646793ed559fd0c4961fe0","directory":"/home/jw/Build/smirk-p8-deb-20261121/alice-saved-history-diagnostics-candidate/staged","graph":"d9830817c2d64a74cbf7ec17dbdc8e9a4a81cec1b2854d1df37f53de82b0ed7b","nativeAdmissionSha256":"5da0400e098d3b8ad7b43bbe7edc93673abc1e8568327144f2dfc0314ab6f7ad","nativeSource":"b44f004363e8a8ac6bb2a2c5ce287cd1ded9c4b5","process":{"path":"/home/jw/Build/smirk-p8-deb-20261121/alice-native-retained-history-4b/browser-owner.json","sha256":"1a52aa6c22013849ccd0c71c17b658467751099cd1c649ecf322def6a62da74a"},"retirement":{"path":"/home/jw/Build/smirk-p8-deb-20261121/alice-native-retained-history-4b/browser-retirement.json","sha256":"4c6c60ee84a0d635b838af3187dd5c157bf77440399aa6a83c3e6319d57244cf"}});
const ALICE_DIAGNOSTIC_PREDECESSOR=Object.freeze({
 path:BASE+'/ordinary-placement/runs/'+ALICE_HISTORY_OPERATION+'/completion.json',
 sha256:'6806b288b5fb746060c91ad24baff9efddf3f92fb6ea5848db14eaa14964d375',
});
const ALICE_PREREADY_OPERATION='5db9c8dd216c67897ea29d33624d8842';
const ALICE_PREREADY=Object.freeze({"assemblyLogSha256":"b95891f10c6bda7f2462be823dfc12a9bbc40ecd684ac534a1a349b395b11f6a","assemblyResultSha256":"afc1e04498f4cfaf8fe7bc8ef7ac7cc5ee2e0ecb18c776bb6e273277ddf09e15","assemblyTerminalSha256":"ebc8a98b236cf960ee34fead47498a4bbd8884dab112df93eb519e364ac98f00","candidateEvidenceSha256":"630a19c3485d24650adf669e55b17dfc13eba3021ed0d41efea42d180c5189de","client":"0771425ed274437de5e08077921dc5f82f423d96","directory":"/home/jw/Build/smirk-p8-deb-20261121/alice-preready-candidate/staged","graph":"547276be2118392cc5e325512ec758568f4dbfdaf90eca3bf00d99b0c4496456","nativeAdmissionSha256":"d2e41d113a8314b678554217bc38db44b31e88cdde55112c3455320b5102962d","nativeSource":"26969b54c61520c1a1e5c63393c3e1a2a196ab47","process":{"path":"/home/jw/Build/smirk-p8-deb-20261121/alice-native-retained-history-8/browser-owner.json","sha256":"1c8da7830ac1966d087c4367dc885fab27748c4f98aa8424666548808d1c3cbb"},"retirement":{"path":"/home/jw/Build/smirk-p8-deb-20261121/alice-native-retained-history-8/browser-retirement.json","sha256":"9596090a9b35b78329dd0536b66a589b0dd43c8aefb9dc72eab2588417dc6ae6"}});
const ALICE_PREREADY_PREDECESSOR=Object.freeze({
 path:BASE+'/ordinary-placement/runs/'+ALICE_DIAGNOSTIC_OPERATION+'/completion.json',
 sha256:'1f1219ccddeb17151643513627e406e9938564ad030cf1dc7d9bb49fc4c95d97',
});
const ALICE_V5_OPERATION='08568a14dd43b91e17f6abb8b38c9a7c';
const ALICE_V5=Object.freeze({"assemblyLogSha256":"61407355027d27585561b4412a158a4182bc403484cd91f241e7402521184bd0","assemblyResultSha256":"7792fed0b709b9ce5a26d4cb3a5046fd8117f0456f3d25306cc7ca241265605e","assemblyTerminalSha256":"4eca1df5bf26719891767683f55539a3e6ecb473af971bbe2935a07fe3ebfd59","candidateEvidenceSha256":"0c38cf95cf000d97d3ab4c25e119c74b01e5399a94d816fc465cf7d61c7680f0","client":"d9410a1d6426a38a94ab10d0d193a70579542000","directory":"/home/jw/Build/smirk-p8-deb-20261121/alice-v5-candidate/staged","graph":"e318b0ae25cde7081a31cbd313f6fa1efa480473a5d71084e7c4065ca8d273df","nativeAdmissionSha256":"d2e41d113a8314b678554217bc38db44b31e88cdde55112c3455320b5102962d","nativeSource":"26969b54c61520c1a1e5c63393c3e1a2a196ab47","process":{"path":"/home/jw/Build/smirk-p8-deb-20261121/alice-native-preready-9/browser-owner.json","sha256":"048b05c4cd85d36030f2cf21dd576cf1144ac71101e356166848eb1d7fe0eff1"},"retirement":{"path":"/home/jw/Build/smirk-p8-deb-20261121/alice-native-preready-9/browser-retirement.json","sha256":"9e55b32a089ee9da3ba199f0ca78ef19f3c25af9db4de80dbbdc81aa9e171fe4"}});
const ALICE_V5_PREDECESSOR=Object.freeze({
 path:BASE+'/ordinary-placement/runs/'+ALICE_PREREADY_OPERATION+'/completion.json',
 sha256:'aa43b25541c83893d065880d8abf7da5a5aec1d33d11ee0aac63d3fb51ec60a6',
});
const ALICE_V5_R9_RETIREMENT=Object.freeze({
 path:'/home/jw/Build/smirk-p8-deb-20261121/alice-native-preready-9/runner-retirement.json',
 sha256:'e6e50d2d7efafa93f365745b6347448080e466072359d0cdf52cf2824f216668',
});
const ALICE_FINAL_OPERATION='91f5f3a490853e39020c229676396d6c';
const ALICE_FINAL=Object.freeze({"assemblyLogSha256":"c5a2f4d99bc74a600e4a04fe098dabdd74c94327bcd404d74f13fb7c4a684509","assemblyResultSha256":"9fb2224a6404aceb8892de4b7d81aee765bd4298a17b9c3b72826c1d27b10030","assemblyTerminalSha256":"8f90b5e3746af6c51db078aa73f78f0ff8e3dd7e3a15d8296de785f05397d178","candidateEvidenceSha256":"0c38cf95cf000d97d3ab4c25e119c74b01e5399a94d816fc465cf7d61c7680f0","client":"8586977e907693d98e985050c04c3dd4f5bfe382","directory":"/home/jw/Build/smirk-p8-deb-20261121/lw-ac2dc5f5/actor-candidate/staged","graph":"c172d525ef4eb6f7ede4a116b9ed6c1d177d7c8a3e41897a8f729212df9d8ed2","nativeAdmissionSha256":"d2e41d113a8314b678554217bc38db44b31e88cdde55112c3455320b5102962d","nativeSource":"26969b54c61520c1a1e5c63393c3e1a2a196ab47","process":{"path":"/home/jw/Build/smirk-p8-deb-20261121/alice-native-preready-9/browser-owner.json","sha256":"048b05c4cd85d36030f2cf21dd576cf1144ac71101e356166848eb1d7fe0eff1"},"retirement":{"path":"/home/jw/Build/smirk-p8-deb-20261121/alice-native-preready-9/browser-retirement.json","sha256":"9e55b32a089ee9da3ba199f0ca78ef19f3c25af9db4de80dbbdc81aa9e171fe4"}});
const ALICE_FINAL_PREDECESSOR=Object.freeze({
 path:BASE+'/ordinary-placement/runs/'+ALICE_V5_OPERATION+'/completion.json',
 sha256:'e3e57ed90f28d34cb82b78b30c54b67b499991d9893a1f7e4c6caa939d77a900',
});
const finalAlicePlacement=review=>review.operationId===ALICE_FINAL_OPERATION;
const v5Placement=review=>review.operationId===ALICE_V5_OPERATION;
const diagnosticPlacement=review=>review.operationId===ALICE_DIAGNOSTIC_OPERATION;
const prereadyPlacement=review=>review.operationId===ALICE_PREREADY_OPERATION;
const historyPlacement=review=>review.operationId===ALICE_HISTORY_OPERATION||diagnosticPlacement(review)||prereadyPlacement(review)||v5Placement(review)||finalAlicePlacement(review);
const historyCohort=review=>finalAlicePlacement(review)?ALICE_FINAL:v5Placement(review)?ALICE_V5:prereadyPlacement(review)?ALICE_PREREADY:diagnosticPlacement(review)?ALICE_DIAGNOSTIC:ALICE_HISTORY;
const ALICE_PREREADY_COMPLETION=Object.freeze({
 operationId:ALICE_PREREADY_OPERATION,source:'49513f1e2487a3649b4f927ac4c0025113102db3',
 graph:ALICE_PREREADY?.graph,sha256:ALICE_V5_PREDECESSOR.sha256,
});
const ALICE_V5_COMPLETION=Object.freeze({
 operationId:ALICE_V5_OPERATION,source:'335a7f774f34b4da4ea06208bedfd4864ef6e28d',
 graph:ALICE_V5?.graph,sha256:ALICE_FINAL_PREDECESSOR.sha256,
});
const ALICE_FINAL_COMPLETION=Object.freeze({
 operationId:ALICE_FINAL_OPERATION,source:'21f6d442525d6a378bca1e837f2a98c85632a72c',
 graph:ALICE_FINAL?.graph,sha256:'e958df5fbb46db9ea1a0968540782044ddb51db8edc6c2327303587bf16788bf',
});
const BOB_HISTORY=Object.freeze({
 ...BOB_FRESH,
 operationId:'9f8a64180060aa55702e723fcf9da2c7',
 candidateDirectory:'/home/jw/Build/smirk-p8-deb-20261121/bob-21f6d442-candidate/staged',
 candidateCommit:'21f6d442525d6a378bca1e837f2a98c85632a72c',
 candidateGraph:'aedd02d9abeaa0120f6fa98cafa850babefe1e24a6b55edc107c2aeddb6745c8',
 predecessorGraph:ALICE_FINAL_COMPLETION.graph,
 nativeSource:'26969b54c61520c1a1e5c63393c3e1a2a196ab47',
 nativeAdmissionSha256:'d2e41d113a8314b678554217bc38db44b31e88cdde55112c3455320b5102962d',
 candidateEvidenceSha256:'30f632cc79885218905a19fbc4a1a5c7472b0ed8112853b5daf08e7924286656',
 assemblyResultSha256:'72c5ec802b84d8838e48158b68ded482148252c28502fba480ff7d20e78563a4',
 assemblyTerminalSha256:'d8d7d06c97f83f792d058e1ae63ed97b9554b59f0f3f77b98b5c4eef400eb0e6',
 assemblyLogSha256:'84cbcf134d4aac532e0c9f052f0dc14441a9f7bc8f630c5609d7388947860a6c',
});
// A separately reviewed activation binds both current retirements after
// the final Alice capture owner and its children have retired.
const BOB_HISTORY_ADMISSION=Object.freeze({"alice":{"process":{"path":"/home/jw/Build/smirk-p8-deb-20261121/lw-ac2dc5f5/capture/owned-browser.json","sha256":"ce6b22bdb9d74a502fe35ea9dda0d236883d34f6a55384b0642a8c98ee5ae348"},"retirement":{"path":"/home/jw/Build/smirk-p8-deb-20261121/lw-ac2dc5f5/capture/browser-retirement.json","sha256":"dc86f6c1b5e01cff3eab789680a95b52fa1b936c0c3bcd6a20e75077fe9f8b90"}},"bob":{"process":{"path":"/home/jw/Build/smirk-p8-deb-20261121/bob-readonly-assessment-btc-xmr-r2/browser-owner.json","sha256":"743fc651dc4146449a0498f5a6b4772ff016bc313ff81e3c1b2b2af326b470e1"},"retirement":{"path":"/home/jw/Build/smirk-p8-deb-20261121/bob-readonly-assessment-btc-xmr-r2/browser-retirement.json","sha256":"992bec35e818500300de3a8dc4bfbdcd863757f820140abcfbdcfaebdb4066d1"}}});
const BOB_HISTORY_ALICE_CAPTURE='/home/jw/Build/smirk-p8-deb-20261121/lw-ac2dc5f5';
const BOB_HISTORY_ALICE_BROKER_CLEANUP=Object.freeze({
 path:BASE+'/ordinary-placement/reviews/'+BOB_HISTORY.operationId+'.alice-broker-cleanup.json',
 sha256:'e839ea5013ac4fe07be2c1d9dc4b62f355749d011d789a02e4fc1fd66c64821a',
});
const BOB_HISTORY_ALICE_ORIGINAL_BROKER=Object.freeze({
 path:'/home/jw/Build/smirk-p8-deb-20261121/alice-machine-runner.mjs',
 sha256:'af3a878494ff9ec809e430eea6e394ba010bb4f396c163183bff1910155beca3',
});
const BOB_FOURTH=Object.freeze({
 ...BOB_HISTORY,
 operationId:'ac8456d6041e41f1a31cfb44a4aec8fe',
 candidateDirectory:'/home/jw/Build/smirk-p8-deb-20261121/bob-9a570eff-candidate/staged',
 candidateCommit:'9a570eff5e8064d45b2d95dcbc8c963cc73b3197',
 candidateGraph:'652da1e5ab5eda80f86c9ffde9200b0c7b61f696b229ce81beef8cdcc3f7808f',
 predecessorGraph:'94a0b694cfc551d3bab013a2a080295e8240eb4531b5077733aeb0e55ec7c23a',
 assemblyResultSha256:'b976a3676887ea8054fd9e99545c0d95b90129ca5b0f0315c89d95922f5a930b',
 assemblyTerminalSha256:'49151faaede6a18d065f89ea5686f8ea9c13b966c07f66f57d3975dc994093c3',
 assemblyLogSha256:'a68c3606bdf9af59f4e9835e22c4c418be29adf6e8766b46dd37730bab33f1bc',
});
const BOB_FOURTH_ADMISSION=Object.freeze({"alice":{"process":{"path":"/home/jw/Build/smirk-p8-deb-20261121/lw-c8cfb9a6/capture/owned-browser.json","sha256":"a442f4cd3c16afffb4ea779092da5bb9a741340ad1253974887134fa9c565591"},"retirement":{"path":"/home/jw/Build/smirk-p8-deb-20261121/lw-c8cfb9a6/capture/browser-retirement.json","sha256":"dd75789e49922b8b69f2e816973c71cb22e1cde2335cc4870caf9d40f5b8d7cf"}},"bob":{"process":{"path":"/home/jw/Build/smirk-p8-deb-20261121/bx-f15b3eea-r6/capture/owned-browser.json","sha256":"57ee3803892dc2f44215d6d545a912cfe286e5d1070f50d8c55d1a64d0ddb0c1"},"retirement":{"path":"/home/jw/Build/smirk-p8-deb-20261121/bx-f15b3eea-r6/capture/browser-retirement.json","sha256":"15f70f7ece8177b180184e09ec5d8df4038a0f5e4df51c2d88e8c5a8b7d75116"}}});
const fourthBob=review=>review.operationId===BOB_FOURTH.operationId;
const rebuiltBob=review=>review.operationId===BOB_HISTORY.operationId||fourthBob(review);
const bobRetirementBindings=review=>fourthBob(review)?BOB_FOURTH_ADMISSION:BOB_HISTORY_ADMISSION;
const ALICE_AFTER_BOB_OPERATION='b1c98ee4c4b25bfe90d5d0b0655b9a1a';
const ALICE_AFTER_BOB_ARCHIVE=ORIGINAL.extension+'.pre-ordinary-'+BOB_HISTORY.operationId;
const ALICE_AFTER_BOB_CANDIDATE='/home/jw/Build/smirk-p8-deb-20261121/lw-c8cfb9a6/actor-candidate/staged';
const ALICE_AFTER_BOB_PREDECESSOR=Object.freeze({
 path:BASE+'/ordinary-placement/runs/'+BOB_HISTORY.operationId+'/completion.json',
 sha256:'8964c420a02fdad21bd6d89dfeccbed6a76bc138c145bc11b999db91c7584c9b',
});
const ALICE_AFTER_BOB_SOURCE='cfca34edba1c8d04c11818f235a70cc608c1478b';
// Bind only an exact fresh artifact cohort and the Bob capture process and retirement references.
const ALICE_AFTER_BOB_ADMISSION=Object.freeze({"bob":{"process":{"path":"/home/jw/Build/smirk-p8-deb-20261121/bx-f15b3eea-r6/capture/owned-browser.json","sha256":"57ee3803892dc2f44215d6d545a912cfe286e5d1070f50d8c55d1a64d0ddb0c1"},"retirement":{"path":"/home/jw/Build/smirk-p8-deb-20261121/bx-f15b3eea-r6/capture/browser-retirement.json","sha256":"15f70f7ece8177b180184e09ec5d8df4038a0f5e4df51c2d88e8c5a8b7d75116"}},"candidate":{"assemblyLogSha256":"de9f3e62a2384fa74a4a7e24095c82aae581f651b90eddc2dd1321578cb9c2e4","assemblyResultSha256":"80aad48a091a2a0a388a378dcb37556af359a1e816fb1d2f46f57d2e7aeb880a","assemblyTerminalSha256":"0e5b130bf7f3ee64fc3980a0cdf90f6a46a0c2e457a613c814932ce1d01d155d","candidateEvidenceSha256":"0c38cf95cf000d97d3ab4c25e119c74b01e5399a94d816fc465cf7d61c7680f0","client":"7b0c971dcc70dc3c77de3690373d464153919f00","graph":"94a0b694cfc551d3bab013a2a080295e8240eb4531b5077733aeb0e55ec7c23a","nativeAdmissionSha256":"d2e41d113a8314b678554217bc38db44b31e88cdde55112c3455320b5102962d","nativeSource":"26969b54c61520c1a1e5c63393c3e1a2a196ab47"}});
const aliceAfterBob=review=>review.operationId===ALICE_AFTER_BOB_OPERATION;
const r5Restoration=review=>review.operationId===ALICE_R5_RESTORE||historyPlacement(review);
const retiredBobCohort=review=>r5Restoration(review)?BOB_R5_RESTORE:Object.freeze({
 operationId:BOB_OPERATION,graph:BOB.candidateGraph,previousGraph:BOB.predecessorGraph,
});
const DEBIAN_SIGNERS='/home/jw/Build/such-fleet/smirk-p8-local-tooling/source-status-readback/allowed-signers';
const DEBIAN_SIGNERS_SHA='d0f45780e77acc04be3e71e155745ec12a3514eca5317ea89b7184ffb766ae76';
const originalProfile=review=>bobPlacement(review)?BOB.profile:debianPlacement(review)?RESTORED_ALICE:ORIGINAL.profile;
const FLEET='/home/jw/src/such-fleet-smirk-p8-verifier-20261120';
const FLEET_COMMIT='85b1819e7f7dd2f9230fc880347cd67ba1243721';
const SELF='packages/e2e/scripts/ordinary-artifact-placement.mjs';
const SELECTION='packages/e2e/scripts/ordinary-artifact-placement-selection.mjs';
const SOURCE_FILES=Object.freeze([SELF,
 'packages/e2e/scripts/controlled-browser-funding-inspect.mjs','packages/e2e/scripts/controlled-browser-funding-addon.mjs',
 'packages/e2e/scripts/controlled-browser-funding-browser.mjs','packages/e2e/scripts/controlled-browser-funding-runtime.mjs',
 'packages/e2e/scripts/basicswap-native-maker-session.mjs','packages/e2e/scripts/basicswap-runner-diagnostics.mjs',
 'packages/e2e/scripts/basicswap-native-firefox-focus.mjs','scripts/basicswap-funded-leader-wasm.mjs',
 'packages/e2e/fixtures/E-swaps-build.mjs','packages/e2e/scripts/rebind-release-candidate.mjs',
 'packages/e2e/fixtures/release-candidate.mjs','packages/e2e/fixtures/release-candidate.json',
 'scripts/release-artifacts.mjs','scripts/release-admission.mjs','scripts/stage-collected-candidate.mjs','scripts/native-release-product.mjs']);
const MODES=Object.freeze(['standard-vite-browser-qualification-v1','protected-private-chrome-assembly-v1',DEBIAN_ASSEMBLY,BOB_ASSEMBLY,'staged-recording-candidate-v1']);
const hash=raw=>createHash('sha256').update(raw).digest('hex');
const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
const hex=(v,n=64)=>typeof v==='string'&&new RegExp('^[0-9a-f]{'+n+'}$').test(v)&&/[1-9a-f]/.test(v);
const absolute=v=>typeof v==='string'&&resolve(v)===v&&v.startsWith('/')&&!/[\x00-\x1f\x7f]/.test(v);
const equal=(a,b)=>canonical(a)===canonical(b);
const combinedFailures=new WeakMap();let stageRefusalType;
class PlacementRefusal extends Error {constructor(cause){super('Ordinary public artifact placement refused.');this.cause=cause;}}
const need=(v,cause)=>{if(!v)throw new PlacementRefusal(cause);};
function fields(v,keys,cause){
 need(v&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype&&equal(Object.keys(v).sort(),[...keys].sort())&&keys.every(key=>Object.hasOwn(Object.getOwnPropertyDescriptor(v,key)??{},'value')),cause);
 return v;
}
function safeCause(error){
 if(combinedFailures.has(error))return combinedFailures.get(error).cause;
 if(error instanceof PlacementRefusal)return error.cause;
 const code=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'code')?.value:undefined;
 const message=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'message')?.value:undefined;
 if(typeof message==='string'){
  if(/^funding_[a-z_]{1,100}$/.test(message))return message;
  if(stageRefusalType&&error instanceof stageRefusalType){const match=/^Candidate staging refused: ([A-Za-z0-9 ()/+-]{1,120})\.$/.exec(message);if(match)return 'placement_stage_'+match[1].toLowerCase().replace(/[^a-z0-9]+/g,'_');}
  if(/^the staged release does not verify: (extension|macos|linux|windows) source provenance is missing;/.test(message))return 'placement_staged_platform_provenance_missing';
  if(message.includes('artifact digest differs for'))return 'placement_staged_artifact_digest_changed';
  if(/^the unpacked build.*differs from the zip$/.test(message))return 'placement_staged_zip_payload_changed';
  if(/^the unpacked build lacks /.test(message))return 'placement_staged_zip_payload_missing';
  if(message==='EXTENSION_ZIP is not the expected release zip (SHA-256 differs from E2E_EXPECT_ZIP_SHA256)')return 'placement_staged_zip_digest_changed';
 }
 return ['ENOENT','EEXIST','EACCES','EPERM','ELOOP','ENOTDIR','EXDEV','ENOSPC','ENOTEMPTY','EIO'].includes(code)?'placement_io_'+code.toLowerCase():'placement_observation_unknown';
}
function environment(){
 need(process.execArgv.length===0,'placement_node_arguments');
 for(const [key,value]of Object.entries(process.env))if(value&&(key.startsWith('VITE_')||['NODE_OPTIONS','NODE_PATH','DEBUG','PWDEBUG','BW_SESSION','SUCH_FLEET_OPERATOR_CONTEXT'].includes(key)))throw new PlacementRefusal('placement_environment_override');
}
async function helpers(){
 // No candidate module or profile/artifact helper is loaded before the NULL guard.
 const inventory=await import(new URL('./controlled-browser-funding-inspect.mjs',OWNER_URL));
 const browser=await import(new URL('./controlled-browser-funding-browser.mjs',OWNER_URL));
 const reader=await import(new URL('./controlled-browser-funding-addon.mjs',OWNER_URL));
 const json=await import(new URL('../../../scripts/stage-collected-candidate.mjs',OWNER_URL));stageRefusalType=json.StageRefusal;
 return {inventory:inventory.fundingArtifactInventory,acquire:inventory.acquireFundingInspectionOwner,
  profile:browser.retainedFundingProfileIdentity,read:reader.readFundingPublicInput,parse:json.strictStageJson,
  originalWalletFingerprint:inventory.ORIGINAL_FUNDING_INSPECTION.walletFingerprint};
}
async function absent(path,cause){
 try{await lstat(path);}catch(error){if(error.code==='ENOENT')return;throw error;}throw new PlacementRefusal(cause);
}
async function directory(path,{privateLeaf=false}={}){
 need(absolute(path),'placement_absolute_path');
 for(let at=path;;at=dirname(at)){
  const s=await lstat(at);need(s.isDirectory()&&!s.isSymbolicLink()&&await realpath(at)===at&&[0,process.getuid()].includes(s.uid)
   &&(!(s.mode&0o022)||['/tmp','/private/tmp'].includes(at)&&s.uid===0&&(s.mode&0o1000)),'placement_directory_custody');
  if(at===path&&privateLeaf)need(s.uid===process.getuid()&&(s.mode&0o7777)===0o700,'placement_private_directory');
  if(dirname(at)===at)break;
 }
 return lstat(path,{bigint:true});
}
const rootIdentity=s=>({device:String(s.dev),inode:String(s.ino),uid:String(s.uid)});
async function reference(value,h,limit=1024*1024){
 fields(value,['path','sha256'],'placement_reference_schema');need(absolute(value.path)&&hex(value.sha256),'placement_reference_schema');
 need(value.path.startsWith('/home/jw/Build/')&&[ORIGINAL.profile,RESTORED_ALICE,BOB.profile].every(profile=>value.path!==profile&&!value.path.startsWith(profile+'/')),'placement_public_reference_scope');
 await directory(dirname(value.path));const raw=await h.read(value.path,limit);need(hash(raw)===value.sha256,'placement_reference_changed');return raw;
}
async function jsonReference(value,h,limit){return h.parse(await reference(value,h,limit));}
async function newFile(path,raw){
 const fd=await open(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
 try{await fd.writeFile(raw);await fd.sync();}finally{await fd.close();}
}
async function syncDirectory(path){const fd=await open(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{await fd.sync();}finally{await fd.close();}}
function git(directory,args){
 return execFileSync('/usr/bin/git',['-C',directory,...args],{env:{PATH:'/usr/bin:/bin',LC_ALL:'C',GIT_OPTIONAL_LOCKS:'0',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_GRAFT_FILE:'/dev/null'},timeout:10000,maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe']});
}
async function source(review,h){
 need(!git(ROOT,['status','--porcelain','--untracked-files=all']).toString().trim(),'placement_source_not_clean');
 need(git(ROOT,['remote','get-url','such-gitea']).toString().trim()==='ssh://such-git@git.such.software:2222/such-gitea/smirk-monorepo.git','placement_source_remote');
 const head=git(ROOT,['rev-parse','HEAD']).toString().trim();need(hex(head,40)&&hex(review.codeBaseCommit,40),'placement_source_commit');
 fields(review.sourceInputs,SOURCE_FILES,'placement_source_inputs');git(ROOT,['merge-base','--is-ancestor',review.codeBaseCommit,head]);
 // The protected ancestor anchors lineage. Reviewed input hashes bind the actual
 // clean execution HEAD, including a reviewed owner correction rebased by Gitea.
 for(const name of SOURCE_FILES){const raw=git(ROOT,['show',head+':'+name]);need(hex(review.sourceInputs[name])&&hash(raw)===review.sourceInputs[name]
  &&hash(await h.read(join(ROOT,name),4*1024*1024))===hash(raw),'placement_retained_source_changed');}
 need(hash(await h.read(join(ROOT,SELECTION),65536))===hash(git(ROOT,['show',head+':'+SELECTION])),'placement_selector_changed');
 const node=await realpath(process.execPath);need(node===review.runtime.nodePath&&process.version===review.runtime.nodeVersion
  &&hash(await h.read(node,512*1024*1024))===review.runtime.nodeSha256,'placement_node_changed');
 return head;
}
function groupAbsent(group){
 need(Number.isSafeInteger(group)&&group>1,'placement_retirement_group');
 try{process.kill(-group,0);}catch(error){if(error.code==='ESRCH')return true;throw new PlacementRefusal('placement_group_observation_unknown');}
 throw new PlacementRefusal('placement_browser_group_present');
}
async function fleetSource(h){
 await directory(FLEET);
 await absent(join(FLEET,'scripts/lib/__pycache__'),'placement_fleet_python_cache_present');
 await absent(join(FLEET,'scripts/lib/fleet_source_runtime.pyc'),'placement_fleet_python_cache_present');
 need(git(FLEET,['rev-parse','HEAD']).toString().trim()===FLEET_COMMIT&&!git(FLEET,['status','--porcelain','--untracked-files=all']).toString().trim()
  &&git(FLEET,['remote','get-url','such-gitea']).toString().trim()==='ssh://such-git@git.such.software:2222/such-gitea/such-fleet.git','placement_fleet_source');
 const fixed=['scripts/verify-protected-green-ssh.sh','scripts/lib/fleet_source_runtime.py','configs/operations/reviewed-phase-a-v1.json','configs/git-server/namespace-authority-v1.json'];
 for(const name of fixed)need(hash(await h.read(join(FLEET,name),4*1024*1024))===hash(git(FLEET,['show',FLEET_COMMIT+':'+name])),'placement_fleet_gate_bytes');
 const prefix='tools/gitea-ssh-api/',tool=await h.inventory(join(FLEET,'tools/gitea-ssh-api'));
 const declared=git(FLEET,['ls-tree','-r','--name-only',FLEET_COMMIT,'--',prefix]).toString().trim().split('\n').filter(Boolean).map(name=>name.slice(prefix.length)).sort();
 need(equal(tool.files.map(row=>row.path).sort(),declared),'placement_fleet_gate_inventory');
 for(const row of tool.files)need(row.sha256===hash(git(FLEET,['show',FLEET_COMMIT+':'+prefix+row.path])),'placement_fleet_gate_bytes');
 return hash(canonical({files:tool.files,fixed:fixed.map(name=>[name,hash(git(FLEET,['show',FLEET_COMMIT+':'+name]))])}));
}
async function protectedSource(head,h){
 // Reuse the enrolled read-only protected-source gate. No Vault or full local gate.
 const before=await fleetSource(h);
 const env={PATH:process.env.PATH,HOME:homedir(),LANG:'C',LC_ALL:'C',PYTHONDONTWRITEBYTECODE:'1',...(process.env.SSH_AUTH_SOCK?{SSH_AUTH_SOCK:process.env.SSH_AUTH_SOCK}:{})};
 const child=spawn(join(FLEET,'scripts/verify-protected-green-ssh.sh'),[
  '--target','such-gitea/smirk-monorepo','--commit',head,'--source-repo',ROOT,
  '--campaign-release-adapter','smirk_private_p8_qualification',
 ],{detached:true,stdio:['ignore','inherit','inherit'],env});
 let terminal=false,code=null,spawnError=false;const done=new Promise(resolve=>{child.once('error',()=>{spawnError=true;terminal=true;resolve();});child.once('close',value=>{code=value;terminal=true;resolve();});});
 const wait=async ms=>{let timer;try{await Promise.race([done,new Promise(resolve=>{timer=setTimeout(resolve,ms);})]);}finally{clearTimeout(timer);}};
 await wait(120000);
 need(Number.isSafeInteger(child.pid)&&child.pid>1&&!spawnError,'placement_gate_launch_refused');
 let forced=false,absenceSeen=false;
 for(const signal of ['SIGTERM','SIGKILL']){
  let gone=false;try{process.kill(-child.pid,0);}catch(error){if(error.code==='ESRCH')gone=true;else throw new PlacementRefusal('placement_gate_group_unknown');}
  if(gone){absenceSeen=true;if(terminal)break;await wait(3000);continue;}
  need(!absenceSeen,'placement_gate_group_reappeared');forced=true;try{process.kill(-child.pid,signal);}catch(error){need(error.code==='ESRCH','placement_gate_group_unknown');}await wait(3000);
 }
 need(Number.isSafeInteger(child.pid)&&child.pid>1&&terminal&&!spawnError&&code===0&&!forced,'placement_protected_source_gate_refused');
 groupAbsent(child.pid);need(await fleetSource(h)===before,'placement_fleet_gate_changed');
}
function reviewShape(review,expected){
 const bob=bobPlacement(review),restore=aliceRestoration(review);
 if(historyPlacement(review))need(restore,'placement_alice_history_requires_original_profile');
 if(aliceAfterBob(review)){
  need(restore,'placement_alice_after_bob_requires_original_profile');
  need(ALICE_AFTER_BOB_ADMISSION,'placement_alice_after_bob_closed');
 }
 if(rebuiltBob(review)){
  need(bob,'placement_bob_history_requires_original_profile');
  need(bobRetirementBindings(review),'placement_bob_history_closed');
  fields(bobRetirementBindings(review),['alice','bob'],'placement_bob_history_admission_fields');
 }
 fields(review,['schema','kind','operationId','reviewedAt','validUntil','codeBaseCommit','sourceInputs','runtime','out','profileIdentity',
  'oldArtifactSha256','newArtifactSha256','candidateDirectory','candidateClientCommit','native','evidence','process','retirement','financialAuthority',...(bob?['alice']:[]),...(restore?['retiredBob']:[])],'placement_review_schema');
 need(review.schema===1&&review.kind===(bob?'original-bob-ordinary-artifact-placement':'original-alice-ordinary-artifact-placement')&&review.financialAuthority===false
  &&/^[0-9a-f]{32}$/.test(review.operationId)&&hex(expected)&&Number.isSafeInteger(review.reviewedAt)&&Number.isSafeInteger(review.validUntil)
  &&review.validUntil>review.reviewedAt&&review.validUntil<=review.reviewedAt+86400000,'placement_review_scope');
 need(review.out===BASE+'/ordinary-placement/runs/'+review.operationId&&absolute(review.candidateDirectory)&&review.candidateDirectory.startsWith('/home/jw/Build/')
  &&hex(review.candidateClientCommit,40)&&hex(review.oldArtifactSha256)&&hex(review.newArtifactSha256)&&review.oldArtifactSha256!==review.newArtifactSha256,'placement_review_paths');
 for(const fixed of [ORIGINAL.extension,ORIGINAL.profile,RESTORED_ALICE,BOB.profile,ORIGINAL.ownerDirectory,review.out])need(review.candidateDirectory!==fixed&&!review.candidateDirectory.startsWith(fixed+'/')&&!fixed.startsWith(review.candidateDirectory+'/'),'placement_candidate_overlap');
 fields(review.runtime,['nodePath','nodeVersion','nodeSha256'],'placement_runtime_schema');need(absolute(review.runtime.nodePath)&&hex(review.runtime.nodeSha256)&&/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(review.runtime.nodeVersion),'placement_runtime_schema');
 fields(review.native,['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','walletJavascriptDigest32'],'placement_native_schema');
 need(Object.values(review.native).every(v=>hex(v)),'placement_native_schema');
 need(review.evidence&&MODES.includes(review.evidence.kind),'placement_evidence_kind');
 if(bob){
  const cohort=bobCohort(review);
  if(upgradedBob(review))need(review.operationId===cohort.operationId,'placement_bob_upgrade_operation');
  fields(review.alice,['profileIdentity','process','retirement'],'placement_bob_alice_retirement_schema');
  need(review.candidateDirectory===cohort.candidateDirectory&&review.candidateClientCommit===cohort.candidateCommit
   &&review.oldArtifactSha256===cohort.predecessorGraph
   &&review.newArtifactSha256===cohort.candidateGraph
   &&profileDigest(review.profileIdentity)===BOB.profileSha256&&profileDigest(review.alice.profileIdentity)===BOB.aliceProfileSha256,
   'placement_bob_exact_predecessor_candidate_profiles');
  for(const receipt of [review.process,review.retirement,review.alice.process,review.alice.retirement])
   fields(receipt,['path','sha256'],'placement_reference_schema');
  need(review.process.sha256!==review.alice.process.sha256&&review.retirement.sha256!==review.alice.retirement.sha256,
   'placement_bob_distinct_retirement_receipts');
  if(rebuiltBob(review))need(equal({process:review.process,retirement:review.retirement},bobRetirementBindings(review).bob)
   &&equal({process:review.alice.process,retirement:review.alice.retirement},bobRetirementBindings(review).alice),
   'placement_bob_history_current_retirement');
 }
 if(aliceAfterBob(review)){
  fields(review.retiredBob,['profileIdentity','process','retirement','placement'],'placement_alice_restore_bob_schema');
  const candidate=ALICE_AFTER_BOB_ADMISSION.candidate;
  need(candidate&&review.candidateDirectory===ALICE_AFTER_BOB_CANDIDATE&&review.candidateClientCommit===candidate.client
   &&review.oldArtifactSha256===BOB_HISTORY.candidateGraph&&review.newArtifactSha256===candidate.graph
   &&candidate.graph!==ALICE_FINAL.graph&&candidate.nativeSource===ALICE_FINAL.nativeSource
   &&candidate.nativeAdmissionSha256===ALICE_FINAL.nativeAdmissionSha256
   &&candidate.candidateEvidenceSha256===ALICE_FINAL.candidateEvidenceSha256
   &&profileDigest(review.profileIdentity)===BOB.aliceProfileSha256&&profileDigest(review.retiredBob.profileIdentity)===BOB.profileSha256,
   'placement_alice_after_bob_exact_profiles_and_graphs');
  need(equal({process:review.process,retirement:review.retirement},BOB_HISTORY_ADMISSION.alice)
   &&equal({process:review.retiredBob.process,retirement:review.retiredBob.retirement},ALICE_AFTER_BOB_ADMISSION.bob)
   &&equal(review.retiredBob.placement,ALICE_AFTER_BOB_PREDECESSOR),'placement_alice_after_bob_exact_retirement');
 }else if(restore){
  const cohort=retiredBobCohort(review),r5=r5Restoration(review);
  const history=historyPlacement(review)?historyCohort(review):undefined;
  if(diagnosticPlacement(review))need(history,'placement_alice_diagnostic_source_closed');
  if(prereadyPlacement(review))need(history,'placement_alice_preready_source_closed');
  if(v5Placement(review))need(history,'placement_alice_v5_source_closed');
  if(finalAlicePlacement(review))need(history,'placement_alice_final_source_closed');
  fields(review.retiredBob,['profileIdentity','process','retirement','placement',...(r5?['lockedObservation']:[])],'placement_alice_restore_bob_schema');
  need(review.candidateDirectory===(history?.directory??ALICE_BACKUP)&&review.candidateClientCommit===(history?.client??ORIGINAL_ALICE_CLIENT)
   &&review.oldArtifactSha256===(finalAlicePlacement(review)?ALICE_V5.graph:v5Placement(review)?ALICE_PREREADY.graph:prereadyPlacement(review)?ALICE_DIAGNOSTIC.graph:diagnosticPlacement(review)?ALICE_HISTORY.graph:history?BOB.predecessorGraph:cohort.graph)
   &&review.newArtifactSha256===(history?.graph??BOB.predecessorGraph)
   &&profileDigest(review.profileIdentity)===BOB.aliceProfileSha256&&profileDigest(review.retiredBob.profileIdentity)===BOB.profileSha256,
   'placement_alice_restore_exact_profiles_and_graphs');
  for(const receipt of [review.retiredBob.process,review.retiredBob.retirement,review.retiredBob.placement])
   fields(receipt,['path','sha256'],'placement_reference_schema');
  need(review.retiredBob.placement.path===BASE+'/ordinary-placement/runs/'+cohort.operationId+'/completion.json'
   &&review.retiredBob.process.sha256!==review.process.sha256&&review.retiredBob.retirement.sha256!==review.retirement.sha256,
   'placement_alice_restore_distinct_bob_receipts');
  if(r5)need(equal(review.retiredBob.lockedObservation,BOB_R5_LOCKED)&&review.retiredBob.placement.sha256===cohort.completionSha256,
   'placement_alice_restore_r5_exact_evidence');
  if(history)need(review.process.path===history.process.path&&review.process.sha256===history.process.sha256
   &&review.retirement.path===history.retirement.path&&review.retirement.sha256===history.retirement.sha256,
   'placement_alice_history_current_retirement');
 }
}
async function profileRetirement(receipts,profilePath,h,{debian=false}={}){
 const processReceipt=await jsonReference(receipts.process,h,65536),r=await jsonReference(receipts.retirement,h,65536);
 need(processReceipt.schema===1&&processReceipt.kind==='retained-funding-browser-process'&&Number.isSafeInteger(processReceipt.pid)&&processReceipt.pid>1
  &&processReceipt.processGroup===processReceipt.pid&&processReceipt.uid===process.getuid()&&processReceipt.financialAuthority===false&&hex(processReceipt.reviewedExecutableSha256)
  &&['linux-proc-start-ticks','darwin-ps-lstart'].includes(processReceipt.startKind)&&typeof processReceipt.start==='string'&&processReceipt.start.length>0,'placement_process_receipt');
 need(r.schema===1&&r.kind==='retained-funding-browser-retirement'&&r.processGroup===processReceipt.processGroup
  &&r.directChildTerminal===true&&r.groupAbsent===true&&r.cdpDisconnected===true&&r.callbackTerminal===true&&r.originalProfileRetained===true
  &&r.normalExit===true&&r.terminal===true&&r.retirementErrors===0&&Array.isArray(r.signals)&&r.signals.length===0
  &&r.executableSha256===processReceipt.reviewedExecutableSha256,'placement_retirement_unqualified');
 if(debian)need(processReceipt.uid===1000&&processReceipt.startKind==='linux-proc-start-ticks'
  &&/^[1-9][0-9]*$/.test(processReceipt.start),'placement_debian_process_identity');
 groupAbsent(r.processGroup);
 for(const name of ['SingletonLock','SingletonCookie','SingletonSocket'])await absent(join(profilePath,name),'placement_profile_lock_present');
 const profile=await h.profile(profilePath);need(equal(profile,receipts.profileIdentity),'placement_profile_identity_changed');
 return {processReceipt,retirement:r};
}
async function retirement(review,h){
 const observed=await profileRetirement(review,originalProfile(review),h,{debian:debianPlacement(review)});
 if(bobPlacement(review)){
  const alice=await profileRetirement(review.alice,RESTORED_ALICE,h,{debian:true});
  need(observed.processReceipt.processGroup!==alice.processReceipt.processGroup||observed.processReceipt.start!==alice.processReceipt.start,
   'placement_bob_distinct_browser_observations');
  if(upgradedBob(review))await bobUpgradePredecessor(h);
  if(freshBob(review))await bobFreshPredecessor(h);
  if(fourthBob(review))await bobAfterC8(h);
  else if(rebuiltBob(review)){
   await aliceBrokerRestored(h);
   await bobAfterAliceHistory(h);
  }
 }
 if(aliceRestoration(review)){
  if(aliceAfterBob(review))await originalBobBeforeAliceReturn(review.retiredBob.placement,h);
  else await originalBobPlacement(review,h);
  const bob=await profileRetirement(review.retiredBob,BOB.profile,h,{debian:true});
  need(observed.processReceipt.processGroup!==bob.processReceipt.processGroup||observed.processReceipt.start!==bob.processReceipt.start,
   'placement_alice_restore_distinct_browser_observations');
  if(historyPlacement(review))await originalAliceBeforeHistory(h);
  if(diagnosticPlacement(review)||prereadyPlacement(review)||v5Placement(review)||finalAlicePlacement(review))await originalAliceBeforeDiagnostic(h);
  if(prereadyPlacement(review)||v5Placement(review)||finalAlicePlacement(review))await originalAliceBeforePreready(h);
  if(v5Placement(review)||finalAlicePlacement(review))await originalAliceBeforeV5(h);
  if(finalAlicePlacement(review))await originalAliceBeforeFinal(h);
 }
 return observed;
}
async function originalAliceBeforeHistory(h){
 const prior=await jsonReference(ALICE_HISTORY_PREDECESSOR,h,65536);
 need(prior.schema===1&&prior.kind==='ordinary-public-artifact-placement-complete'&&prior.operationId===ALICE_R5_RESTORE
  &&prior.sourceCommit==='1ccc0c1e74a3f25f0184be5e90d72c0cd6711d58'&&prior.walletRole==='alice'
  &&prior.backup===ORIGINAL.extension+'.pre-ordinary-'+ALICE_R5_RESTORE&&prior.oldArtifactSha256===BOB_FRESH.candidateGraph
  &&prior.newArtifactSha256===BOB.predecessorGraph&&prior.originalPathRetained===true&&prior.oldGraphRetained===true
  &&prior.bobGraphRetained===true&&prior.bothProfilesQuiescent===true&&prior.cooperativeOwnerReleased===true&&prior.financialAuthority===false,
  'placement_alice_history_predecessor_completion');
 need((await h.inventory(prior.backup)).sha256===BOB_FRESH.candidateGraph,'placement_alice_history_retained_bob_graph_changed');
}
async function originalAliceBeforeDiagnostic(h){
 const prior=await jsonReference(ALICE_DIAGNOSTIC_PREDECESSOR,h,65536);
 need(prior.schema===1&&prior.kind==='ordinary-public-artifact-placement-complete'&&prior.operationId===ALICE_HISTORY_OPERATION
  &&prior.sourceCommit==='75cff0e4e2bb294f634e3105aed03bcc9698e21b'&&prior.walletRole==='alice'
  &&prior.backup===ORIGINAL.extension+'.pre-ordinary-'+ALICE_HISTORY_OPERATION&&prior.oldArtifactSha256===BOB.predecessorGraph
  &&prior.newArtifactSha256===ALICE_HISTORY.graph&&prior.originalPathRetained===true&&prior.oldGraphRetained===true
  &&prior.priorAliceGraphRetained===true&&prior.bobGraphRetained===true&&prior.bothProfilesQuiescent===true
  &&prior.cooperativeOwnerReleased===true&&prior.financialAuthority===false,'placement_alice_diagnostic_predecessor_completion');
 need((await h.inventory(prior.backup)).sha256===BOB.predecessorGraph,'placement_alice_diagnostic_older_alice_graph_changed');
 for(const name of ['SingletonLock','SingletonCookie','SingletonSocket'])
  await absent(join(BASE+'/carol-vault-profile-r1',name),'placement_alice_diagnostic_carol_profile_lock');
 await absent('/home/jw/Build/smirk-p8-deb-20261121/carol-xmr-quote-owner/recovery-owner.lock',
  'placement_alice_diagnostic_carol_quote_owner');
}
async function originalAliceBeforePreready(h){
 const prior=await jsonReference(ALICE_PREREADY_PREDECESSOR,h,65536);
 need(prior.schema===1&&prior.kind==='ordinary-public-artifact-placement-complete'&&prior.operationId===ALICE_DIAGNOSTIC_OPERATION
  &&prior.sourceCommit==='458996eeacb19d406a96f82b735782bb3e1c6935'&&prior.walletRole==='alice'
  &&prior.backup===ORIGINAL.extension+'.pre-ordinary-'+ALICE_DIAGNOSTIC_OPERATION&&prior.oldArtifactSha256===ALICE_HISTORY.graph
  &&prior.newArtifactSha256===ALICE_DIAGNOSTIC.graph&&prior.originalPathRetained===true&&prior.oldGraphRetained===true
  &&prior.priorAliceGraphRetained===true&&prior.olderAliceGraphRetained===true&&prior.bobGraphRetained===true
  &&prior.bothProfilesQuiescent===true&&prior.cooperativeOwnerReleased===true&&prior.financialAuthority===false,
  'placement_alice_preready_predecessor_completion');
 need((await h.inventory(prior.backup)).sha256===ALICE_HISTORY.graph,'placement_alice_preready_previous_alice_graph_changed');
}
async function originalAliceBeforeV5(h){
 const prior=await jsonReference(ALICE_V5_PREDECESSOR,h,65536);
 need(prior.schema===1&&prior.kind==='ordinary-public-artifact-placement-complete'&&prior.operationId===ALICE_PREREADY_OPERATION
  &&prior.sourceCommit==='49513f1e2487a3649b4f927ac4c0025113102db3'&&prior.walletRole==='alice'
  &&prior.backup===ORIGINAL.extension+'.pre-ordinary-'+ALICE_PREREADY_OPERATION&&prior.oldArtifactSha256===ALICE_DIAGNOSTIC.graph
  &&prior.newArtifactSha256===ALICE_PREREADY.graph&&prior.originalPathRetained===true&&prior.oldGraphRetained===true
  &&prior.priorAliceGraphRetained===true&&prior.olderAliceGraphRetained===true&&prior.diagnosticAliceGraphRetained===true
  &&prior.bobGraphRetained===true&&prior.bothProfilesQuiescent===true&&prior.cooperativeOwnerReleased===true
  &&prior.recordingAuthorized===false&&prior.financialAuthority===false,'placement_alice_v5_predecessor_completion');
 need((await h.inventory(prior.backup)).sha256===ALICE_DIAGNOSTIC.graph,'placement_alice_v5_previous_alice_graph_changed');
 const runner=await jsonReference(ALICE_V5_R9_RETIREMENT,h,65536);
 need(equal(runner,{schema:1,kind:'alice-private-preready-runner-retired',
  sourceCommit:'473896615981535702196a824fdb649a288c95f4',artifactSha256:ALICE_PREREADY.graph,
  profileIdentitySha256:BOB.aliceProfileSha256,ownerReleased:true,relockQualified:true,financialAuthority:false}),
  'placement_alice_v5_r9_relock');
}
async function originalAliceBeforeFinal(h){
 const prior=await jsonReference(ALICE_FINAL_PREDECESSOR,h,65536);
 need(prior.schema===1&&prior.kind==='ordinary-public-artifact-placement-complete'&&prior.operationId===ALICE_V5_OPERATION
  &&prior.sourceCommit==='335a7f774f34b4da4ea06208bedfd4864ef6e28d'&&prior.walletRole==='alice'
  &&prior.backup===ORIGINAL.extension+'.pre-ordinary-'+ALICE_V5_OPERATION&&prior.oldArtifactSha256===ALICE_PREREADY.graph
  &&prior.newArtifactSha256===ALICE_V5.graph&&prior.originalPathRetained===true&&prior.oldGraphRetained===true
  &&prior.priorAliceGraphRetained===true&&prior.olderAliceGraphRetained===true&&prior.diagnosticAliceGraphRetained===true
  &&prior.prereadyAliceGraphRetained===true&&prior.bobGraphRetained===true&&prior.bothProfilesQuiescent===true
  &&prior.cooperativeOwnerReleased===true&&prior.recordingAuthorized===false&&prior.financialAuthority===false,
  'placement_alice_final_predecessor_completion');
 need((await h.inventory(prior.backup)).sha256===ALICE_PREREADY.graph,'placement_alice_final_previous_alice_graph_changed');
}
async function bobUpgradePredecessor(h){
 const prior=await jsonReference(REINSTALLED_BOB_COMPLETION,h,65536);
 need(prior.schema===1&&prior.kind==='ordinary-public-artifact-placement-complete'
  &&prior.operationId==='7f108e133fff47879f19db5310cbc1cf'&&prior.sourceCommit==='ddf8dc34a422f3a488b8d021754ce579bee676e3'
  &&prior.mode===BOB_ASSEMBLY&&prior.walletRole==='bob'&&prior.backup===REINSTALLED_ALICE_BACKUP
  &&prior.oldArtifactSha256===BOB.predecessorGraph&&prior.newArtifactSha256===BOB_UPGRADE.predecessorGraph
  &&prior.originalPathRetained===true&&prior.oldGraphRetained===true&&prior.aliceGraphRetained===true
  &&prior.cooperativeOwnerReleased===true&&prior.bothProfilesQuiescent===true&&prior.financialAuthority===false,
  'placement_bob_upgrade_prior_completion');
 need((await h.inventory(REINSTALLED_ALICE_BACKUP)).sha256===BOB.predecessorGraph,
  'placement_bob_upgrade_alice_archive_changed');
 for(const name of ['SingletonLock','SingletonCookie','SingletonSocket'])
  await absent(join(BASE+'/carol-vault-profile-r1',name),'placement_bob_upgrade_carol_profile_lock');
 await absent('/home/jw/Build/smirk-p8-deb-20261121/carol-xmr-quote-owner/recovery-owner.lock',
  'placement_bob_upgrade_carol_quote_owner');
}
async function bobFreshPredecessor(h){
 const prior=await jsonReference(BOB_UPGRADE_COMPLETION,h,65536);
 need(prior.schema===1&&prior.kind==='ordinary-public-artifact-placement-complete'
  &&prior.operationId===BOB_UPGRADE.operationId&&prior.sourceCommit==='8c2138d979914537d24bf99682f951cc14e89e70'
  &&prior.mode===BOB_ASSEMBLY&&prior.walletRole==='bob'&&prior.backup===BOB_UPGRADE_BACKUP
  &&prior.oldArtifactSha256===BOB_UPGRADE.predecessorGraph&&prior.newArtifactSha256===BOB_FRESH.predecessorGraph
  &&prior.originalPathRetained===true&&prior.oldGraphRetained===true&&prior.aliceGraphRetained===true
  &&prior.cooperativeOwnerReleased===true&&prior.bothProfilesQuiescent===true&&prior.financialAuthority===false,
  'placement_bob_fresh_prior_completion');
 need((await h.inventory(BOB_UPGRADE_BACKUP)).sha256===BOB_UPGRADE.predecessorGraph,
  'placement_bob_fresh_old_bob_archive_changed');
}
async function retainAlicePlacement(cohort,predecessorGraph,h){
 const prior=await jsonReference({
  path:BASE+'/ordinary-placement/runs/'+cohort.operationId+'/completion.json',sha256:cohort.sha256,
 },h,65536);
 need(prior.schema===1&&prior.kind==='ordinary-public-artifact-placement-complete'
  &&prior.operationId===cohort.operationId&&prior.sourceCommit===cohort.source
  &&prior.mode===DEBIAN_ASSEMBLY&&prior.walletRole==='alice'
  &&prior.backup===ORIGINAL.extension+'.pre-ordinary-'+cohort.operationId
  &&prior.oldArtifactSha256===predecessorGraph&&prior.newArtifactSha256===cohort.graph
  &&prior.expectedExtensionId===ORIGINAL.extensionId&&prior.originalPathRetained===true&&prior.oldGraphRetained===true
  &&prior.bobGraphRetained===true&&prior.priorAliceGraphRetained===true&&prior.olderAliceGraphRetained===true
  &&prior.diagnosticAliceGraphRetained===true&&prior.bothProfilesQuiescent===true&&prior.cooperativeOwnerReleased===true
  &&(cohort.operationId===ALICE_PREREADY_OPERATION||prior.prereadyAliceGraphRetained===true)
  &&(cohort.operationId!==ALICE_FINAL_OPERATION||prior.v5AliceGraphRetained===true&&prior.recordingAuthorized===false)
  &&prior.financialAuthority===false,'placement_bob_history_alice_completion');
 need((await h.inventory(prior.backup)).sha256===predecessorGraph,'placement_bob_history_retained_alice_graph_changed');
}
async function aliceBrokerRestored(h){
 const cleanup=await jsonReference(BOB_HISTORY_ALICE_BROKER_CLEANUP,h,4096);
 need(equal(cleanup,{kind:'alice-original-broker-restored',originalRunnerRestored:true,captureRetained:true,
  fundingIntentPresent:false,credentialValuesIncluded:false}),'placement_bob_history_alice_broker_cleanup');
 await reference(BOB_HISTORY_ALICE_ORIGINAL_BROKER,h,1024*1024);
 await absent(BOB_HISTORY_ALICE_CAPTURE+'/previous-alice-machine-runner.mjs','placement_bob_history_prior_alice_broker_present');
}
async function bobAfterAliceHistory(h){
 await retainAlicePlacement(ALICE_PREREADY_COMPLETION,ALICE_DIAGNOSTIC.graph,h);
 await retainAlicePlacement(ALICE_V5_COMPLETION,ALICE_PREREADY_COMPLETION.graph,h);
 await retainAlicePlacement(ALICE_FINAL_COMPLETION,ALICE_V5_COMPLETION.graph,h);
 await originalAliceBeforePreready(h);
 await originalAliceBeforeDiagnostic(h);
 await originalAliceBeforeHistory(h);
 const r5=await checkedBobCompletion({path:BASE+'/ordinary-placement/runs/'+BOB_R5_RESTORE.operationId+'/completion.json',
  sha256:BOB_R5_RESTORE.completionSha256},BOB_R5_RESTORE,h);
 need(r5.sourceCommit===BOB_R5_RESTORE.source&&r5.mode===BOB_ASSEMBLY,'placement_bob_history_r5_source');
 need((await h.inventory(r5.backup)).sha256===BOB_R5_RESTORE.previousGraph,'placement_bob_history_r5_backup');
 await absent(BOB_R5_OWNER,'placement_bob_history_role_owner_present');
}
async function checkedBobCompletion(reference,cohort,h){
 const proof=await jsonReference(reference,h,65536);
 need(proof.schema===1&&proof.kind==='ordinary-public-artifact-placement-complete'&&proof.operationId===cohort.operationId
  &&proof.walletRole==='bob'&&proof.backup===ORIGINAL.extension+'.pre-ordinary-'+cohort.operationId
  &&proof.oldArtifactSha256===cohort.previousGraph&&proof.newArtifactSha256===cohort.graph
  &&proof.oldGraphRetained===true&&proof.aliceGraphRetained===true
  &&proof.originalPathRetained===true&&proof.expectedExtensionId===ORIGINAL.extensionId
  &&proof.cooperativeOwnerReleased===true&&proof.bothProfilesQuiescent===true&&proof.financialAuthority===false,
  'placement_alice_restore_original_bob_placement');
 return proof;
}
async function originalBobBeforeAliceReturn(reference,h){
 const proof=await checkedBobCompletion(reference,{
  operationId:BOB_HISTORY.operationId,previousGraph:ALICE_FINAL.graph,graph:BOB_HISTORY.candidateGraph,
 },h);
 need(proof.sourceCommit===ALICE_AFTER_BOB_SOURCE&&proof.mode===BOB_ASSEMBLY&&proof.recordingAuthorized===false
  &&proof.priorAliceGraphRetained===true&&proof.olderAliceGraphRetained===true
  &&proof.diagnosticAliceGraphRetained===true&&proof.prereadyAliceGraphRetained===true
  &&proof.v5AliceGraphRetained===true&&proof.priorBobGraphRetained===true,
  'placement_alice_after_bob_prior_completion');
 need(proof.backup===ALICE_AFTER_BOB_ARCHIVE&&(await h.inventory(proof.backup)).sha256===ALICE_FINAL.graph,'placement_alice_after_bob_archive_changed');
 await aliceBrokerRestored(h);
 await bobAfterAliceHistory(h);
}
async function bobAfterC8(h){
 await retainAlicePlacement({operationId:ALICE_AFTER_BOB_OPERATION,source:'f0d1cccb2a4823b4d133e6b05e44033845b3cb17',
  graph:BOB_FOURTH.predecessorGraph,sha256:'acdcd429073914ac2e838ed77774f589905c312faf7c23ba2caaa22e6ef59674'},BOB_HISTORY.candidateGraph,h);
 await originalBobBeforeAliceReturn(ALICE_AFTER_BOB_PREDECESSOR,h);
 const retired=await jsonReference({path:'/home/jw/Build/smirk-p8-deb-20261121/carol-ltc-wow-observation-r2/browser-retirement.json',
  sha256:'86c2c55f26efbfd71d47a01edbafe197b006f993cce2d33abc627ff29876ad76'},h,65536);
 need(retired.kind==='retained-funding-browser-retirement'&&retired.terminal===true&&retired.normalExit===true
  &&retired.groupAbsent===true&&retired.originalProfileRetained===true&&retired.retirementErrors===0,'placement_fourth_bob_carol_retirement');
 groupAbsent(retired.processGroup);
}
async function originalBobPlacement(review,h){
 const cohort=retiredBobCohort(review),r5=r5Restoration(review);
 const proof=await checkedBobCompletion(review.retiredBob.placement,cohort,h);
 if(r5){
  need(proof.sourceCommit===cohort.source&&proof.mode===BOB_ASSEMBLY,'placement_alice_restore_r5_predecessor_source');
  const observed=await jsonReference(review.retiredBob.lockedObservation,h,4096);
  need(observed.sourceCommit==='54e965f06469b63a67aa2ee521d945d85feda631'&&observed.locked===true
   &&observed.retired===true&&observed.financialAuthority===false,'placement_alice_restore_r5_locked_observation');
  await absent(BOB_R5_OWNER,'placement_alice_restore_bob_role_owner_present');
 }
}
function nativeGraph(inventory,review,h){
 const raw=inventory.bytes.get('native-swap/provenance.json');need(raw,'placement_native_provenance_missing');const p=h.parse(raw),n=review.native;
 need(p.schema===1&&p.selector==='browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse'&&p.bindingsVersion==='0.2.121'
  &&p.clientSourceCommit40===review.candidateClientCommit&&hex(p.buildSourceCommit,40)&&p.financialActivation===false
  &&p.sourceManifestSha256===n.nativeInputsDigest32&&p.moduleSha256===n.productGlueDigest32&&p.wasmSha256===n.productWasmDigest32,'placement_native_provenance_changed');
 if(historyPlacement(review)||aliceAfterBob(review)){
  const selected=aliceAfterBob(review)?ALICE_AFTER_BOB_ADMISSION?.candidate:historyCohort(review);
  need(selected&&p.buildSourceCommit===selected.nativeSource&&p.candidateEvidenceSha256===selected.candidateEvidenceSha256,
   'placement_alice_history_native_admission');
 }
 if(rebuiltBob(review))need(p.buildSourceCommit===BOB_HISTORY.nativeSource
  &&p.candidateEvidenceSha256===BOB_HISTORY.candidateEvidenceSha256&&p.admissionSha256===BOB_HISTORY.nativeAdmissionSha256,
  'placement_bob_history_native_admission');
 const file=(name,digest)=>{const row=inventory.files.find(v=>v.path===name);need(row&&row.sha256===digest,'placement_native_payload_changed');};
 file('native-swap/swap_core_bg.wasm',n.productWasmDigest32);file('native-swap/swap_core.js',p.bundledModuleSha256);
 file('wasm/smirk_wasm.js',n.walletJavascriptDigest32);file('wasm/smirk_wasm_bg.wasm',n.walletWasmDigest32);
 need(Array.isArray(p.bundledJavaScript)&&p.bundledJavaScript.length>0&&p.bundledJavaScript.length<=1024,'placement_native_chunks');
 const names=new Set();for(const row of p.bundledJavaScript){need(row&&typeof row.fileName==='string'&&!names.has(row.fileName)&&hex(row.sha256),'placement_native_chunks');names.add(row.fileName);file(row.fileName,row.sha256);}
 need(inventory.bytes.has('manifest.json'),'placement_normal_manifest_missing');const manifest=h.parse(inventory.bytes.get('manifest.json'));
 need(manifest.manifest_version===3&&manifest.version==='0.3.2'&&!Object.hasOwn(manifest,'key')&&manifest.background?.service_worker==='background.js'&&manifest.background?.type==='module','placement_normal_chrome_manifest');
 for(const name of ['popup.html','popup.js','background.js','content.js','inject.js'])need(inventory.bytes.has(name),'placement_normal_entry_missing');
 return {provenanceSha256:hash(raw),manifestSha256:hash(inventory.bytes.get('manifest.json'))};
}
async function debianAssemblyProof(review,reviewPath,reviewSha256,head,h,mode){
 const e=review.evidence,bob=bobPlacement(review),cohort=bobCohort(review);
 fields(e,['kind','assessment'],'placement_debian_evidence_schema');
 const proofPath=reviewPath+'.source-proof.json';
 await directory(dirname(proofPath),{privateLeaf:true});
 const raw=await h.read(proofPath,8192),row=h.parse(raw),signature=await h.read(proofPath+'.sig',4096);
 let clock=Date.now();
 if(mode==='--resume'){
  const intent=h.parse(await h.read(join(review.out,'intent.json'),65536));
  need(intent.schema===1&&intent.kind==='ordinary-public-artifact-placement-intent'&&intent.operationId===review.operationId
   &&intent.reviewSha256===reviewSha256&&intent.sourceCommit===head&&Number.isSafeInteger(intent.admittedAt)
   &&intent.admittedAt>=review.reviewedAt&&intent.admittedAt<review.validUntil&&intent.admittedAt<=clock
   &&intent.sourceProofSha256===hash(raw),'placement_debian_resume_source_proof');
  clock=intent.admittedAt;
 }
 const signer=await reference({path:DEBIAN_SIGNERS,sha256:DEBIAN_SIGNERS_SHA},h,4096);
 fields(row,['schema','kind','operationId','reviewSha256','controllerCommit','candidateCommit','candidateTree','protectedHead',
  'controllerReadback','candidateReadback','artifactSha256','predecessorSha256','profileIdentitySha256',
  'assessmentSha256','processSha256','retirementSha256','assemblyResultSha256','assemblyTerminalSha256',
  'assemblyLogSha256','nativeAdmissionSha256','candidateEvidenceSha256','observedAt','financialAuthority',
  ...(bob?['walletRole','aliceProfileIdentitySha256','aliceProcessSha256','aliceRetirementSha256']:[])],'placement_debian_proof_schema');
 need(canonical(row)+'\n'===raw.toString('utf8')&&row.schema===1&&row.kind===e.kind&&row.operationId===review.operationId&&row.reviewSha256===reviewSha256
  &&row.controllerCommit===head&&row.candidateCommit===review.candidateClientCommit&&row.artifactSha256===review.newArtifactSha256
  &&row.predecessorSha256===review.oldArtifactSha256&&row.profileIdentitySha256===profileDigest(review.profileIdentity)
  &&row.assessmentSha256===e.assessment.sha256&&row.processSha256===review.process.sha256&&row.retirementSha256===review.retirement.sha256
  &&row.financialAuthority===false&&Number.isSafeInteger(row.observedAt)&&row.observedAt<=clock&&clock-row.observedAt<=1800000,
  'placement_debian_proof_binding');
 if(bob)need(row.walletRole==='bob'&&row.aliceProfileIdentitySha256===profileDigest(review.alice.profileIdentity)
  &&row.aliceProcessSha256===review.alice.process.sha256&&row.aliceRetirementSha256===review.alice.retirement.sha256
  &&row.assessmentSha256===cohort.assessmentSha256&&row.nativeAdmissionSha256===cohort.nativeAdmissionSha256
  &&row.candidateEvidenceSha256===cohort.candidateEvidenceSha256&&row.assemblyLogSha256===cohort.assemblyLogSha256
  &&row.assemblyResultSha256===cohort.assemblyResultSha256&&row.assemblyTerminalSha256===cohort.assemblyTerminalSha256,
  'placement_bob_proof_scope');
 if(historyPlacement(review)||aliceAfterBob(review)){
  const admitted=aliceAfterBob(review)?ALICE_AFTER_BOB_ADMISSION?.candidate:historyCohort(review);
  need(admitted&&row.assemblyResultSha256===admitted.assemblyResultSha256
   &&row.assemblyTerminalSha256===admitted.assemblyTerminalSha256&&row.assemblyLogSha256===admitted.assemblyLogSha256
   &&row.nativeAdmissionSha256===admitted.nativeAdmissionSha256&&row.candidateEvidenceSha256===admitted.candidateEvidenceSha256,
   'placement_alice_history_assembly_evidence');
 }
 need([row.candidateTree,row.protectedHead].every(value=>hex(value,40))&&[row.assemblyResultSha256,row.assemblyTerminalSha256,row.assemblyLogSha256,
  row.nativeAdmissionSha256,row.candidateEvidenceSha256].every(value=>hex(value)),'placement_debian_proof_digests');
 const prefix=commit=>'WAIVED target=such-gitea/smirk-monorepo branch=main commit='+commit+' adapter=smirk_private_p8_qualification reason=campaign_required_status_disabled anchored=refs/remotes/such-gitea/main@'+row.protectedHead;
 need(row.controllerReadback===prefix(head)&&row.candidateReadback===prefix(row.candidateCommit),'placement_debian_specific_protected_readback');
 const current=git(ROOT,['rev-parse','refs/remotes/such-gitea/main']).toString().trim();
 const firstParents=commit=>git(ROOT,['rev-list','--first-parent',commit]).toString().trim().split('\n');
 need(firstParents(current).includes(row.protectedHead),'placement_debian_protected_anchor');
 const history=firstParents(row.protectedHead);
 need(history.includes(head)&&history.includes(row.candidateCommit)&&git(ROOT,['rev-parse',row.candidateCommit+'^{tree}']).toString().trim()===row.candidateTree,
  'placement_debian_protected_history');
 const scratch=await mkdtemp(join(dirname(proofPath),'verify-placement-'));
 try {
  const allowed=join(scratch,'allowed-signers'),sig=join(scratch,'proof.sig');
  await newFile(allowed,signer);await newFile(sig,signature);
  try{execFileSync('/usr/bin/ssh-keygen',['-Y','verify','-f',allowed,'-I','smirk-release-owner','-n','smirk-debian-placement-v1','-s',sig],
   {input:raw,timeout:10000,maxBuffer:4096,stdio:['pipe','ignore','ignore'],env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});}
  catch{throw new PlacementRefusal('placement_debian_proof_bad_signature');}
 }finally{await rm(scratch,{recursive:true});}
 return {row,sha256:hash(raw)};
}

async function restoredDebianEvidence(review,candidate,h,proof){
 const e=review.evidence,bob=bobPlacement(review),assessment=await jsonReference(e.assessment,h,65536),provenance=h.parse(candidate.bytes.get('native-swap/provenance.json'));
 if(bob){
  fields(assessment,['schema','kind','fromRole','toRole','asset','principalAtoms','estimatedFeeAtoms','recipientSha256','locked','financialAuthority'],
   'placement_bob_quote_schema');
  need(assessment.schema===1&&assessment.kind==='deb-bob-minimum-btc-quote'&&assessment.fromRole==='bob'
   &&assessment.toRole==='stock'&&assessment.asset==='btc'&&assessment.principalAtoms==='100001'
   &&typeof assessment.estimatedFeeAtoms==='string'&&/^[1-9][0-9]{0,4}$/.test(assessment.estimatedFeeAtoms)
   &&Number(assessment.estimatedFeeAtoms)<=10000&&hex(assessment.recipientSha256)
   &&assessment.locked===true&&assessment.financialAuthority===false,'placement_bob_quote_binding');
 }else need(assessment.schema===1&&assessment.kind==='private-two-pair-four-asset-readonly-assessment'&&assessment.wallet==='alice'
  &&assessment.walletIdentity==='source-selected-current-unlocked-wallet'&&assessment.financialAuthority===false&&assessment.sendPermission===false
  &&assessment.settlementVerified===false&&assessment.releaseQualified===false&&assessment.publicIdentity
  &&['backendIdentity32','ltcAddressSha256','wowAddressSha256'].every(key=>hex(assessment.publicIdentity[key])),'placement_debian_assessment_binding');
 need(provenance.privateChrome===true&&provenance.candidateEnabled===true&&provenance.releaseQualified===false
  &&provenance.privateExtensionId===ORIGINAL.extensionId&&provenance.privateWalletFingerprint===(bob?BOB.walletFingerprint:h.originalWalletFingerprint)
  &&equal(provenance.selectedRoles,['ordinary-reverse-requester','historical-reverse-requester'])
  &&provenance.candidateEvidenceSha256===proof.candidateEvidenceSha256
  &&provenance.admissionSha256===proof.nativeAdmissionSha256&&hex(provenance.buildSourceCommit,40),'placement_debian_candidate_provenance');
 git(ROOT,['merge-base','--is-ancestor',provenance.buildSourceCommit,review.candidateClientCommit]);
 return {kind:e.kind,assemblyResultSha256:proof.assemblyResultSha256,nativeAdmissionSha256:proof.nativeAdmissionSha256,
  clientSourceCommit:proof.candidateCommit,nativeBuildSourceCommit:provenance.buildSourceCommit,signedCandidate:false,recordingEligible:false};
}

async function evidence(review,candidate,h){
 const mode=review.evidence.kind;
 if(mode==='protected-private-chrome-assembly-v1'){
  fields(review.evidence,['kind','assemblyResult','assemblyTerminal','assemblyLog','nativeAdmission','candidateEvidence'],'placement_private_evidence_schema');
  const e=review.evidence,r=await jsonReference(e.assemblyResult,h),t=await jsonReference(e.assemblyTerminal,h,65536),
   a=await jsonReference(e.nativeAdmission,h,65536),grant=await jsonReference(e.candidateEvidence,h,65536),
   p=h.parse(candidate.bytes.get('native-swap/provenance.json'));
  await reference(e.assemblyLog,h,4*1024*1024);
  need(r.schema===1&&r.kind==='q1-actual-protected-private-chrome-assembly-result'
   &&r.status==='protected-source-assembly-passed-runtime-admission-held'&&r.sourceCommit===review.candidateClientCommit
   &&hex(r.sourceTree,40)&&git(ROOT,['rev-parse',r.sourceCommit+'^{tree}']).toString().trim()===r.sourceTree
   &&r.sourceProtectedQualified===true&&r.sourceClean===true&&absolute(r.artifactDirectory)
   &&r.artifactSha256===candidate.sha256&&equal(r.files,candidate.files)
   &&r.provenance?.sha256===hash(candidate.bytes.get('native-swap/provenance.json'))
   &&r.terminalReceipt?.sha256===e.assemblyTerminal.sha256&&r.nativeRebuilt===false&&r.nativeArtifactsUnchanged===true
   &&r.profileOrCustodyRead===false&&r.financialActivation===false&&r.releaseQualified===false,'placement_private_assembly_binding');
  need(t.schema===1&&t.kind==='actual-protected-q1-frontend-assembly-terminal'&&t.exitCode===0
   &&t.sourceCommit===r.sourceCommit&&t.sourceTree===r.sourceTree&&t.sourceProtectedQualified===true
   &&t.nativeBuildSourceCommit===r.nativeBuildSourceCommit&&t.nativeAdmissionSha256===r.nativeAdmissionSha256
   &&t.candidateEvidenceSha256===r.candidateEvidenceSha256&&t.log?.sha256===e.assemblyLog.sha256
   &&t.financialActivation===false&&t.linuxProfileBrowserOrCustodyAction===false,'placement_private_terminal_binding');
  need(a.schema===1&&a.selector===p.selector&&a.bindingsVersion===p.bindingsVersion&&hex(a.buildSourceCommit,40)
   &&a.buildSourceCommit===p.buildSourceCommit&&a.buildSourceCommit===r.nativeBuildSourceCommit
   &&e.nativeAdmission.sha256===p.admissionSha256&&e.nativeAdmission.sha256===r.nativeAdmissionSha256
   &&a.qualification?.sha256===p.qualificationSha256&&hex(p.qualificationSha256)
   &&a.sourceManifest?.sha256===review.native.nativeInputsDigest32&&a.moduleSha256===review.native.productGlueDigest32
   &&a.wasmSha256===review.native.productWasmDigest32,'placement_private_native_binding');
  git(ROOT,['merge-base','--is-ancestor',a.buildSourceCommit,r.sourceCommit]);
  need(p.privateChrome===true&&p.candidateEnabled===true&&p.releaseQualified===false
   &&p.candidateEvidenceSha256===e.candidateEvidence.sha256&&r.candidateEvidenceSha256===e.candidateEvidence.sha256
   &&grant.schema===1&&grant.kind==='private-chrome-p8-reverse-requester'&&grant.wallet==='alice'
   &&hex(grant.walletFingerprint)&&grant.walletFingerprint===p.privateWalletFingerprint
   &&grant.walletFingerprint===r.expectedWalletFingerprint&&grant.initial?.extensionId===ORIGINAL.extensionId
   &&grant.historical?.extensionId===ORIGINAL.extensionId&&p.privateExtensionId===ORIGINAL.extensionId
   &&r.expectedExtensionId===ORIGINAL.extensionId
   &&equal(p.selectedRoles,['ordinary-reverse-requester','historical-reverse-requester'])
   &&grant.initial?.purpose==='ordinary-reverse-requester'&&grant.historical?.purpose==='historical-reverse-requester'
   &&[grant.initial,grant.historical].every(row=>row.schema===1&&row.surface==='browser'
    &&row.source?.nativeInputsDigest32===review.native.nativeInputsDigest32&&row.source?.productGlueDigest32===review.native.productGlueDigest32
    &&row.source?.productWasmDigest32===review.native.productWasmDigest32&&row.source?.walletWasmDigest32===review.native.walletWasmDigest32),
   'placement_private_cohort_binding');
  return {kind:mode,assemblyResultSha256:e.assemblyResult.sha256,nativeAdmissionSha256:e.nativeAdmission.sha256,
   clientSourceCommit:r.sourceCommit,nativeBuildSourceCommit:a.buildSourceCommit,signedCandidate:false,recordingEligible:false};
 }
 if(mode==='standard-vite-browser-qualification-v1'){
  fields(review.evidence,['kind','buildReceipt'],'placement_standard_evidence_schema');
  const r=await jsonReference(review.evidence.buildReceipt,h,1024*1024);
  fields(r,['schema','kind','sourceCommit','sourceTree','command','artifactDirectory','artifactSha256','nativeProvenanceSha256','nodeSha256','installedDependenciesSha256','workspaceOutputsSha256','packageLockSha256','cleanBefore','cleanAfter','fixtureProjection','compilerOverrides','financialAuthority'],'placement_standard_build_schema');
  need(r.schema===1&&r.kind==='standard-vite-browser-qualification-build'&&r.sourceCommit===review.candidateClientCommit&&hex(r.sourceTree,40)
   &&equal(r.command,['node','scripts/build-workspaces.mjs','chrome'])&&r.artifactDirectory===review.candidateDirectory&&r.artifactSha256===candidate.sha256
   &&r.nativeProvenanceSha256===hash(candidate.bytes.get('native-swap/provenance.json'))&&[r.nodeSha256,r.installedDependenciesSha256,r.workspaceOutputsSha256,r.packageLockSha256].every(v=>hex(v))
   &&r.cleanBefore===true&&r.cleanAfter===true&&r.fixtureProjection===false&&r.compilerOverrides===false&&r.financialAuthority===false,'placement_standard_build_binding');
  need(git(ROOT,['rev-parse',r.sourceCommit+'^{tree}']).toString().trim()===r.sourceTree,'placement_standard_source_tree');
  need(hash(git(ROOT,['show',r.sourceCommit+':package-lock.json']))===r.packageLockSha256,'placement_standard_lock_changed');
  return {kind:mode,buildReceiptSha256:review.evidence.buildReceipt.sha256,signedCandidate:false,recordingEligible:false};
 }
 fields(review.evidence,['kind','staged','run','source','wrapper','chromeZipSha256','stagingReceipt','platformTrustEvidence'],'placement_staged_evidence_schema');
 const e=review.evidence;need(absolute(e.staged)&&e.staged.startsWith('/home/jw/Build/')&&/^[1-9][0-9]{0,9}$/.test(e.run)
  &&hex(e.source,40)&&hex(e.wrapper,40)&&hex(e.chromeZipSha256)&&review.candidateClientCommit===e.wrapper,'placement_staged_evidence_scope');
 need(e.stagingReceipt.path===join(e.staged,'STAGING-RECEIPT.json'),'placement_staging_receipt_path');
 const stage=await jsonReference(e.stagingReceipt,h);need(stage.schema===1&&stage.kind==='staged-smirk-schema2-candidate'&&stage.version==='0.3.2'
  &&String(stage.run)===e.run&&stage.source===e.source&&stage.wrapper===e.wrapper&&hex(stage.sourceTree,40)&&hex(stage.ingressBaseCommit,40)
  &&stage.state==='staged-and-provenance-verified'&&stage.signaturesVerified===false&&stage.releaseQualified===false&&stage.published===false,'placement_staging_receipt_binding');
 const ext=await h.parse(await h.read(join(e.staged,'RELEASE-PROVENANCE-extension-v0.3.2.json'),1024*1024));
 need(ext.source_tree===stage.sourceTree&&ext.ingress_base_commit===stage.ingressBaseCommit
  &&git(ROOT,['rev-parse',e.source+'^{tree}']).toString().trim()===stage.sourceTree,'placement_staging_receipt_tree_changed');
 await reference(e.platformTrustEvidence,h);
 const {zipMembers}=await import(new URL('../../../scripts/stage-collected-candidate.mjs',OWNER_URL));
 const chromePath=join(e.staged,'smirk-wallet-chrome-v0.3.2.zip');
 const chrome=zipMembers(await reference({path:chromePath,sha256:e.chromeZipSha256},h,128*1024*1024),{maxBytes:128*1024*1024,maxEntries:4096});
 const zipGraph=[...chrome].map(([path,raw])=>({path,bytes:raw.length,sha256:hash(raw)})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 need(equal(zipGraph,candidate.files),'placement_staged_zip_graph_changed');
 const firefox=ext.artifacts?.find(row=>row.name==='smirk-wallet-firefox-v0.3.2.zip');
 need(firefox&&hex(firefox.sha256),'placement_staged_firefox_digest');
 zipMembers(await reference({path:join(e.staged,firefox.name),sha256:firefox.sha256},h,128*1024*1024),{maxBytes:128*1024*1024,maxEntries:4096});
 // This import reads the source-owned candidate document, so it belongs only to admitted staged mode.
 const {candidateFromStaged}=await import(new URL('./rebind-release-candidate.mjs',OWNER_URL));
 const {proveBuild}=await import(new URL('../fixtures/E-swaps-build.mjs',OWNER_URL));
 const selected=candidateFromStaged({staged:e.staged,run:e.run,source:e.source});
 need(selected.buildsWrapper===e.wrapper&&selected.chromeZip.sha256===e.chromeZipSha256,'placement_staged_identity');
 const proof=proveBuild({distDir:review.candidateDirectory,zipPath:join(e.staged,selected.chromeZip.file),expectZipSha256:e.chromeZipSha256});
 need(proof.zip?.matchesDist===true,'placement_staged_zip_changed');
 return {kind:mode,source:e.source,wrapper:e.wrapper,run:e.run,chromeZipSha256:e.chromeZipSha256,platformTrustEvidenceSha256:e.platformTrustEvidence.sha256,
  signaturesVerifiedByPlacement:false,recordingEligible:false};
}
async function optionalFile(path){try{await lstat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
async function optionalInventory(path,h){try{await lstat(path);}catch(error){if(error.code==='ENOENT')return null;throw error;}await directory(path);return h.inventory(path);}
function classify(review,current,backup,next){
 const old=v=>v?.sha256===review.oldArtifactSha256,newGraph=v=>v?.sha256===review.newArtifactSha256;
 if(old(current)&&backup===null&&next===null)return 'unprepared';
 if(old(current)&&backup===null&&newGraph(next))return 'prepared';
 if(current===null&&old(backup)&&newGraph(next))return 'old-retained';
 if(newGraph(current)&&old(backup)&&next===null)return 'installed';
 throw new PlacementRefusal('placement_interrupted_graph_unknown');
}
async function state(review,h){
 const backup=ORIGINAL.extension+'.pre-ordinary-'+review.operationId,next=ORIGINAL.extension+'.next-ordinary-'+review.operationId;
 const current=await optionalInventory(ORIGINAL.extension,h),old=await optionalInventory(backup,h),prepared=await optionalInventory(next,h);
 return {phase:classify(review,current,old,prepared),backup,next,current,old,prepared};
}
async function placementOwnerIdentity(){
 if(process.platform==='linux'){
  const file=await open('/proc/'+process.pid+'/stat',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const info=await file.stat(),bytes=Buffer.alloc(8193),row=await file.read(bytes,0,bytes.length,0);
   need(info.uid===process.getuid()&&row.bytesRead>0&&row.bytesRead<bytes.length,'placement_owner_process_metadata');
   const raw=bytes.subarray(0,row.bytesRead).toString('utf8'),end=raw.lastIndexOf(')'),parts=raw.slice(end+2).trim().split(/\s+/);
   need(raw.startsWith(String(process.pid)+' (')&&end>0&&parts.length>19&&!['Z','X'].includes(parts[0])
    &&/^[1-9][0-9]*$/.test(parts[19])&&Number.isSafeInteger(Number(parts[2]))&&Number(parts[2])>0,'placement_owner_process_metadata');
   return Object.freeze({pid:process.pid,uid:info.uid,processGroup:Number(parts[2]),startKind:'linux-proc-start-ticks',start:parts[19]});
  }finally{await file.close();}
 }
 // Same public ps projection as the existing browser owner, adapted to self rather than child.
 need(process.platform==='darwin','placement_owner_process_platform');
 const raw=execFileSync('/bin/ps',['-p',String(process.pid),'-o','uid=,pid=,pgid=,lstart='],{encoding:'utf8',timeout:1000,maxBuffer:4096,
  env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'},stdio:['ignore','pipe','pipe']});
 const match=/^\s*(\d+)\s+(\d+)\s+(\d+)\s+([A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d\d:\d\d:\d\d \d{4})\s*$/.exec(raw);
 need(match&&Number(match[1])===process.getuid()&&Number(match[2])===process.pid&&Number(match[3])>0,'placement_owner_process_metadata');
 return Object.freeze({pid:process.pid,uid:Number(match[1]),processGroup:Number(match[3]),startKind:'darwin-ps-lstart',start:match[4]});
}
async function recordAttempt(p,release,acquisition,intentReference){
 need(typeof release.markerMetadata==='function','placement_acquired_marker_metadata_missing');
 const marker=await release.markerMetadata(),owner=await placementOwnerIdentity();
 need(marker.pid===owner.pid&&marker.uid===owner.uid&&marker.nlink==='1'&&(marker.mode&0o7777)===0o600
  &&Number.isSafeInteger(marker.startedAt)&&marker.startedAt>=acquisition.from&&marker.startedAt<=acquisition.until
  &&acquisition.until>=acquisition.from&&acquisition.until-acquisition.from<=30000,'placement_marker_acquisition_binding');
 const attempts=join(p.review.out,'attempts');await directory(attempts,{privateLeaf:true});
 const id=randomUUID(),path=join(attempts,id+'.json'),value={schema:1,kind:'ordinary-public-artifact-placement-attempt',attemptId:id,
  operationId:p.review.operationId,reviewSha256:p.reviewSha256,sourceCommit:p.head,originalIntent:intentReference,invocation:p.mode,
  marker,owner,ownerNodeSha256:p.review.runtime.nodeSha256,acquisition,financialAuthority:false};
 need(hash(await p.h.read(intentReference.path,65536))===intentReference.sha256&&equal(await release.markerMetadata(),marker)
  &&equal(await placementOwnerIdentity(),owner),'placement_attempt_identity_changed');
 const raw=Buffer.from(canonical(value)+'\n');await newFile(path,raw);await syncDirectory(attempts);
 need(hash(await p.h.read(path,65536))===hash(raw)&&equal(await release.markerMetadata(),marker)
  &&equal(await placementOwnerIdentity(),owner),'placement_attempt_readback_changed');
 return {reference:{path,sha256:hash(raw)},marker,owner,originalIntent:intentReference};
}
const preparedPlacements=new WeakMap();
async function prepare(review,reviewSha256,head,h,mode,debianProof=null){
 if(debianProof===null){
  const preparation=await jsonReference({path:ORIGINAL.preparation,sha256:ORIGINAL.preparationSha256},h,4*1024*1024);
  need(preparation.extensionDirectory===ORIGINAL.extension&&preparation.expectedExtensionId===ORIGINAL.extensionId&&equal(preparation.profileIdentity,review.profileIdentity),'placement_original_origin_binding');
 }
 if(bobPlacement(review)||aliceRestoration(review))await absent(join(ORIGINAL.ownerDirectory,'recovery-owner.lock'),
  bobPlacement(review)?'placement_bob_shared_owner_present':'placement_alice_restore_shared_owner_present');
 await retirement(review,h);await directory(dirname(ORIGINAL.extension));await directory(review.candidateDirectory,{privateLeaf:true});await directory(dirname(review.out),{privateLeaf:true});
 const candidate=await h.inventory(review.candidateDirectory);need(candidate.sha256===review.newArtifactSha256,'placement_candidate_graph_changed');nativeGraph(candidate,review,h);
 const proof=debianProof===null?await evidence(review,candidate,h):await restoredDebianEvidence(review,candidate,h,debianProof.row);
 const observed=await state(review,h);
 if(mode==='--place'){need(observed.phase==='unprepared','placement_initial_state');await absent(review.out,'placement_output_exists');}
 else{await directory(review.out,{privateLeaf:true});await absent(join(review.out,'completion.json'),'placement_already_complete');}
 const parent=await lstat(dirname(ORIGINAL.extension)),outParent=await lstat(dirname(review.out));need(parent.dev===outParent.dev,'placement_same_filesystem_required');
 const token=Object.freeze({});preparedPlacements.set(token,{review,reviewSha256,head,h,candidate,proof,observed,mode,debianProof});return token;
}
async function copyCandidate(path,candidate,h){
 await absent(path,'placement_candidate_destination_exists');await mkdir(path,{mode:0o700});
 for(const row of candidate.files){const target=join(path,row.path);need(target.startsWith(path+'/'),'placement_member_path');await mkdir(dirname(target),{recursive:true,mode:0o700});await newFile(target,candidate.bytes.get(row.path));}
 await syncDirectory(path);need((await h.inventory(path)).sha256===candidate.sha256,'placement_prepared_candidate_changed');
}
function intentBody(p,admittedAt,oldRoot){
 return {schema:1,kind:'ordinary-public-artifact-placement-intent',operationId:p.review.operationId,sourceCommit:p.head,reviewSha256:p.reviewSha256,
  mode:p.review.evidence.kind,oldArtifactSha256:p.review.oldArtifactSha256,newArtifactSha256:p.review.newArtifactSha256,
  originalExtension:ORIGINAL.extension,extensionId:ORIGINAL.extensionId,profileIdentity:p.review.profileIdentity,oldRoot,admittedAt,financialAuthority:false,
  ...(p.debianProof?{sourceProofSha256:p.debianProof.sha256}:{}),
  ...(bobPlacement(p.review)?{walletRole:'bob',aliceProfileIdentity:p.review.alice.profileIdentity}:{}),
  ...(aliceRestoration(p.review)?{walletRole:'alice',originalBobPlacement:p.review.retiredBob.placement}:{})};
}
async function execute(token,assertCurrent){
 const p=preparedPlacements.get(token);need(p,'placement_preparation_capability');preparedPlacements.delete(token);
 const {review,h}=p;let release,attempt,outOwned=false,phase='before-owner',primary=null,known=false,result;
 try{
  const admittedAt=Date.now();
  if(p.mode==='--place'){
   need(admittedAt>=review.reviewedAt&&admittedAt<review.validUntil,'placement_admission_expired');
   if(p.debianProof)need(admittedAt>=p.debianProof.row.observedAt&&admittedAt-p.debianProof.row.observedAt<=1800000,
    'placement_debian_proof_expired');
  }
  const acquisitionFrom=Date.now();release=await h.acquire(ORIGINAL.ownerDirectory);phase='owner-unattributed';
  const acquisition={from:acquisitionFrom,until:Date.now()};let intent,intentRaw;
  if(p.mode==='--place'){
   await absent(review.out,'placement_output_exists');await mkdir(review.out,{mode:0o700});outOwned=true;await syncDirectory(dirname(review.out));
   await mkdir(join(review.out,'attempts'),{mode:0o700});
   intent=intentBody(p,admittedAt,rootIdentity(await lstat(ORIGINAL.extension,{bigint:true})));
   intentRaw=Buffer.from(canonical(intent)+'\n');await newFile(join(review.out,'intent.json'),intentRaw);await syncDirectory(review.out);
  }else{
   intentRaw=await h.read(join(review.out,'intent.json'),65536);intent=h.parse(intentRaw);
   need(Number.isSafeInteger(intent.admittedAt)&&intent.admittedAt>=review.reviewedAt&&intent.admittedAt<review.validUntil
    &&equal(intent,intentBody(p,intent.admittedAt,intent.oldRoot))&&intentRaw.toString('utf8')===canonical(intent)+'\n','placement_retained_intent_changed');
   need(intent.oldRoot&&['device','inode','uid'].every(k=>typeof intent.oldRoot[k]==='string'),'placement_retained_root_missing');outOwned=true;
  }
  attempt=await recordAttempt(p,release,acquisition,{path:join(review.out,'intent.json'),sha256:hash(intentRaw)});phase='attributed-before-effects';
  const current=async()=>{await assertCurrent();need(equal(await release.markerMetadata(),attempt.marker)&&equal(await placementOwnerIdentity(),attempt.owner)
   &&hash(await h.read(attempt.originalIntent.path,65536))===attempt.originalIntent.sha256&&hash(await h.read(attempt.reference.path,65536))===attempt.reference.sha256,'placement_acquired_owner_changed');};
  await current();await retirement(review,h);let observed=await state(review,h);
  if(p.mode==='--place')need(observed.phase==='unprepared','placement_initial_state_changed');
  phase=observed.phase;
  if(observed.phase==='unprepared'){
   await copyCandidate(observed.next,p.candidate,h);observed=await state(review,h);need(observed.phase==='prepared','placement_preparation_not_complete');phase='prepared';
  }
  await current();await retirement(review,h);
  need((await h.inventory(review.candidateDirectory)).sha256===review.newArtifactSha256,'placement_candidate_changed_before_transition');
  if(observed.phase==='prepared'){
   need(equal(rootIdentity(await lstat(ORIGINAL.extension,{bigint:true})),intent.oldRoot),'placement_original_root_changed');
   await absent(observed.backup,'placement_backup_destination_exists');
   // Cooperative owner and protected same-UID parent, not a kernel no-replace guarantee.
   await rename(ORIGINAL.extension,observed.backup);await syncDirectory(dirname(ORIGINAL.extension));phase='old-retained';
   observed=await state(review,h);need(observed.phase==='old-retained','placement_old_retention_unknown');
  }
  if(observed.phase==='old-retained'){
   await current();await retirement(review,h);
   await absent(ORIGINAL.extension,'placement_original_destination_exists');
   await rename(observed.next,ORIGINAL.extension);await syncDirectory(dirname(ORIGINAL.extension));phase='installed';
  }
  observed=await state(review,h);need(observed.phase==='installed'&&equal(rootIdentity(await lstat(observed.backup,{bigint:true})),intent.oldRoot),'placement_complete_graph_or_old_root_changed');
  nativeGraph(observed.current,review,h);await retirement(review,h);await current();
  result={schema:1,kind:'ordinary-public-artifact-placement-complete',sourceCommit:p.head,reviewSha256:p.reviewSha256,operationId:review.operationId,
   mode:review.evidence.kind,oldArtifactSha256:review.oldArtifactSha256,newArtifactSha256:review.newArtifactSha256,
   originalPathRetained:true,expectedExtensionId:ORIGINAL.extensionId,actualRuntimeIdentityVerified:false,profileContentsRead:false,profileWritesRequested:false,
   oldGraphRetained:true,backup:observed.backup,proof:p.proof,signaturesVerifiedByPlacement:false,recordingAuthorized:false,financialAuthority:false,
   ...(bobPlacement(review)?{walletRole:'bob',aliceGraphRetained:true,bothProfilesQuiescent:true,
    ...(rebuiltBob(review)?{priorAliceGraphRetained:true,olderAliceGraphRetained:true,diagnosticAliceGraphRetained:true,prereadyAliceGraphRetained:true,v5AliceGraphRetained:true,priorBobGraphRetained:true}:{})}:{}),
   ...(aliceRestoration(review)?{walletRole:'alice',bothProfilesQuiescent:true,bobGraphRetained:true,
    ...(historyPlacement(review)?{priorAliceGraphRetained:true}:{}),...(diagnosticPlacement(review)||prereadyPlacement(review)||v5Placement(review)||finalAlicePlacement(review)?{olderAliceGraphRetained:true}:{}),
    ...(prereadyPlacement(review)||v5Placement(review)||finalAlicePlacement(review)?{diagnosticAliceGraphRetained:true}:{}),
    ...(v5Placement(review)||finalAlicePlacement(review)?{prereadyAliceGraphRetained:true}:{}),
    ...(finalAlicePlacement(review)?{v5AliceGraphRetained:true}:{}),
    ...(aliceAfterBob(review)?{priorAliceGraphRetained:true,olderAliceGraphRetained:true,diagnosticAliceGraphRetained:true,
     prereadyAliceGraphRetained:true,v5AliceGraphRetained:true,captureAliceArchiveRetained:true,priorBobGraphRetained:true}:{})}:{})};
  const readback=Buffer.from(canonical(result)+'\n');
  if(p.mode==='--resume'&&await optionalFile(join(review.out,'placement-readback.json')))need(hash(await h.read(join(review.out,'placement-readback.json'),65536))===hash(readback),'placement_retained_readback_changed');
  else await newFile(join(review.out,'placement-readback.json'),readback);
  await syncDirectory(review.out);known=true;
 }catch(error){primary=error;}
 if(primary&&outOwned){
  try{
   await directory(review.out,{privateLeaf:true});await newFile(join(review.out,'refusal-'+Date.now()+'.json'),Buffer.from(canonical({schema:1,kind:'ordinary-public-artifact-placement-retained',phase,cause:safeCause(primary),attempt:attempt?.reference??null,attributionRecorded:!!attempt,originalProfileRetained:true,automaticRollback:false,financialAuthority:false})+'\n'));
  }catch{/* Missing/uncertain output cannot justify cleanup or owner release. */}
 }
 if(release)try{await release(known);}catch(error){if(primary){const combined=new AggregateError([primary,error],'Placement and cooperative owner retirement refused.');combinedFailures.set(combined,{cause:safeCause(primary),ownerRetirementCause:safeCause(error)});throw combined;}throw error;}
 if(primary)throw primary;
 result={...result,cooperativeOwnerReleased:true,attempt:attempt.reference};await newFile(join(review.out,'completion.json'),Buffer.from(canonical(result)+'\n'));await syncDirectory(review.out);return result;
}
export async function runOrdinaryArtifactPlacement(args){
 environment();
 need(args.length===5&&['--check','--place','--resume'].includes(args[0])&&args[1]==='--review'&&args[3]==='--expect-review'
  &&absolute(args[2])&&hex(args[4]),'placement_arguments');
 const selection=ordinaryArtifactPlacementSelection;need(selection,'placement_source_closed');
 fields(selection,['schema','reviewPath','reviewSha256','independentReview'],'placement_selection_schema');
 need(Object.isFrozen(selection)&&Object.isFrozen(selection.independentReview),'placement_selection_not_frozen');
 need(selection.schema===1&&selection.reviewPath===args[2]&&selection.reviewSha256===args[4],'placement_source_selection');
 need(process.platform==='linux'&&homedir()==='/home/jw','placement_linux_original_host');
 const h=await helpers(),raw=await reference({path:args[2],sha256:args[4]},h,256*1024),review=h.parse(raw);reviewShape(review,args[4]);
 need(canonical(review)+'\n'===raw.toString('utf8')&&args[2]===BASE+'/ordinary-placement/reviews/'+review.operationId+'.json','placement_review_canonical_path');
 const approval=await jsonReference(selection.independentReview,h,65536);
 fields(approval,['schema','kind','reviewSha256','decision','financialAuthority'],'placement_independent_review_schema');
 need(approval.schema===1&&approval.kind==='independent-original-origin-placement-execution-review'&&approval.reviewSha256===args[4]
  &&approval.decision==='approved'&&approval.financialAuthority===false,'placement_independent_review_missing');
 if(args[0]!=='--resume')need(Date.now()>=review.reviewedAt&&Date.now()<review.validUntil,'placement_admission_expired');
 const head=await source(review,h);
 let debianProof=null;
 if(debianPlacement(review)){
  need(hostname().split('.')[0]==='deb'&&process.getuid()===1000&&process.geteuid()===1000,'placement_debian_fixed_owner');
  debianProof=await debianAssemblyProof(review,args[2],args[4],head,h,args[0]);
 }else{
  await protectedSource(head,h);
  const candidateSource=review.evidence.kind==='staged-recording-candidate-v1'?review.evidence.source:review.candidateClientCommit;
  need(hex(candidateSource,40),'placement_candidate_source');git(ROOT,['merge-base','--is-ancestor',candidateSource,head]);
  if(candidateSource!==head)await protectedSource(candidateSource,h);
 }
 const token=await prepare(review,args[4],head,h,args[0]==='--resume'?'--resume':'--place',debianProof);
 if(args[0]==='--check')return {schema:1,kind:'ordinary-public-artifact-placement-plan',sourceCommit:head,reviewSha256:args[4],mode:review.evidence.kind,
  changes:['retain exact old public artifact graph','place exact full normal artifact at original public path'],profileContentsRead:false,browserLaunched:false,financialAuthority:false};
 const current=async()=>{
  need(await source(review,h)===head&&hash(await h.read(args[2],256*1024))===args[4]
   &&hash(await reference(selection.independentReview,h,65536))===selection.independentReview.sha256,'placement_source_or_review_changed');
  if(debianProof){
   need(hash(await h.read(args[2]+'.source-proof.json',8192))===debianProof.sha256,'placement_debian_proof_changed');
   await reference(review.evidence.assessment,h,65536);
  }
 };
 return execute(token,current);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{console.log(JSON.stringify(await runOrdinaryArtifactPlacement(process.argv.slice(2))));}
 catch(error){console.error(JSON.stringify({ok:false,cause:safeCause(error),...(combinedFailures.get(error)??{}),retainedForReview:true,privateDiagnosticsWithheld:true,financialAuthority:false}));process.exitCode=1;}
}
