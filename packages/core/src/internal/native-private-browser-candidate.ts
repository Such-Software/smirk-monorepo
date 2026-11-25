/** Private P8 requester cohorts. Each build still requires its exact evidence and wallet identity. */
import type {OrdinaryReverseAdmission,OrdinaryReverseSupport} from './native-ordinary-reverse-admission';
export interface PrivateBrowserCandidatePin {
 readonly evidenceSha256:string;
 readonly walletFingerprint:string;
 readonly initial:OrdinaryReverseAdmission & Readonly<{surface:'browser';extensionId:string}>;
 readonly historical:OrdinaryReverseSupport & Readonly<{surface:'browser';extensionId:string}>;
}
export const reviewedPrivateBrowserCandidates:readonly Readonly<PrivateBrowserCandidatePin>[]=Object.freeze([
  {
    "evidenceSha256": "630a19c3485d24650adf669e55b17dfc13eba3021ed0d41efea42d180c5189de",
    "walletFingerprint": "58cbdc9063aecc7e617c2c78b103d0cd93d72a126e460d0d5e154242e6722de3",
    "initial": {
      "schema": 1,
      "reviewSha256": "043be368d6537eda6043a699888533eea72ebe83d83fdb1d05dc5f9a051ede23",
      "surface": "browser",
      "extensionId": "bleihakflfjkkellikdlfjkgbcbmcmil",
      "source": {
        "nativeInputsDigest32": "3d793ed603ac203ac9ffb9d76b332735862fa71f39c484a2807a19442ca6ffe8",
        "productWasmDigest32": "ecf83b817e2a6de384b657af76e77fcb2fb123cdd157fa490a4537d38ef8d4cb",
        "productGlueDigest32": "eaad63afa4c5432ff399d08c57de5daa90f694cc0911ef048e96944f4f83c878",
        "walletWasmDigest32": "6563c44979c80e947168951b6c5cd3424923c535c0b668456aeb95512ad43439",
        "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1"
      },
      "purpose": "ordinary-reverse-requester",
      "limits": {
        "ltcFundingFeeAtoms": "10000",
        "ltcPrincipalAtoms": "110000",
        "wowDepositFeeAtoms": "2000000000",
        "wowPrincipalAtoms": "11000000000",
        "wowSweepFeeAtoms": "2000000000"
      }
    },
    "historical": {
      "schema": 1,
      "reviewSha256": "043be368d6537eda6043a699888533eea72ebe83d83fdb1d05dc5f9a051ede23",
      "surface": "browser",
      "extensionId": "bleihakflfjkkellikdlfjkgbcbmcmil",
      "source": {
        "nativeInputsDigest32": "3d793ed603ac203ac9ffb9d76b332735862fa71f39c484a2807a19442ca6ffe8",
        "productWasmDigest32": "ecf83b817e2a6de384b657af76e77fcb2fb123cdd157fa490a4537d38ef8d4cb",
        "productGlueDigest32": "eaad63afa4c5432ff399d08c57de5daa90f694cc0911ef048e96944f4f83c878",
        "walletWasmDigest32": "6563c44979c80e947168951b6c5cd3424923c535c0b668456aeb95512ad43439",
        "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1"
      },
      "purpose": "historical-reverse-requester"
    }
  },
  {
    "evidenceSha256": "a37982b6a8ca86531f1f5b35a65739bf0b36ace1a9996daa16ac98e88a730590",
    "walletFingerprint": "8e742f6a07bcfff4e5503a0acf934faa0bf1b715c2b8edc7c68036a6db194eba",
    "initial": {
      "schema": 1,
      "reviewSha256": "99947975079a77d5c9e47d6a2a560e1806f8ad0cbcd4be1375eb691e233a763a",
      "surface": "browser",
      "extensionId": "bleihakflfjkkellikdlfjkgbcbmcmil",
      "source": {
        "algorithmId": "BasicSwap/BTC-XMR/reverse-settlement/v1",
        "nativeInputsDigest32": "7cd34406364685d74d631694728710935a20bfb704a2a55c3040f0d6a64a84f4",
        "productGlueDigest32": "9622420ac0524eee92df336a5fe0c23d8bb36b71bae1f1b96c331dd181638201",
        "productWasmDigest32": "ac6458eeb68bd6b6e52915c3fa94ec188759c7653639c6b035130922235e84c3",
        "walletWasmDigest32": "6563c44979c80e947168951b6c5cd3424923c535c0b668456aeb95512ad43439"
      },
      "purpose": "ordinary-reverse-requester",
      "limits": {
        "ltcFundingFeeAtoms": "10000",
        "ltcPrincipalAtoms": "100001",
        "wowDepositFeeAtoms": "100000000",
        "wowPrincipalAtoms": "1000000001",
        "wowSweepFeeAtoms": "100000000"
      }
    },
    "historical": {
      "schema": 1,
      "reviewSha256": "99947975079a77d5c9e47d6a2a560e1806f8ad0cbcd4be1375eb691e233a763a",
      "surface": "browser",
      "extensionId": "bleihakflfjkkellikdlfjkgbcbmcmil",
      "source": {
        "algorithmId": "BasicSwap/BTC-XMR/reverse-settlement/v1",
        "nativeInputsDigest32": "7cd34406364685d74d631694728710935a20bfb704a2a55c3040f0d6a64a84f4",
        "productGlueDigest32": "9622420ac0524eee92df336a5fe0c23d8bb36b71bae1f1b96c331dd181638201",
        "productWasmDigest32": "ac6458eeb68bd6b6e52915c3fa94ec188759c7653639c6b035130922235e84c3",
        "walletWasmDigest32": "6563c44979c80e947168951b6c5cd3424923c535c0b668456aeb95512ad43439"
      },
      "purpose": "historical-reverse-requester"
    }
  }
]);
function freeze(value:unknown):unknown {
 if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}
 return value;
}
const captured=(()=>{
 const rows=JSON.parse(JSON.stringify(reviewedPrivateBrowserCandidates)) as readonly Readonly<PrivateBrowserCandidatePin>[];
 const algorithms=new Set(['BasicSwap/LTC-WOW/reverse-settlement/v1','BasicSwap/BTC-XMR/reverse-settlement/v1']);
 if(!Array.isArray(rows)||rows.length>2||rows.some(pin=>!pin||!algorithms.has(pin.initial?.source?.algorithmId))
  ||new Set(rows.map(pin=>pin.initial.source.algorithmId)).size!==rows.length
  ||new Set(rows.map(pin=>pin.evidenceSha256)).size!==rows.length)throw new Error('Private Chrome source cases differ.');
 return freeze(rows) as readonly Readonly<PrivateBrowserCandidatePin>[];
})();
declare global {interface ImportMeta {readonly __SMIRK_PRIVATE_CHROME_REVERSE_REQUESTER__?:unknown}}
const injection=(()=>{try{return import.meta.__SMIRK_PRIVATE_CHROME_REVERSE_REQUESTER__?JSON.stringify(import.meta.__SMIRK_PRIVATE_CHROME_REVERSE_REQUESTER__):null;}catch{return null;}})();
export function currentPrivateBrowserCandidatePins():readonly Readonly<PrivateBrowserCandidatePin>[]{return captured;}
export function currentPrivateBrowserCandidatePin(evidenceSha256?:string):Readonly<PrivateBrowserCandidatePin>|null {
 const matches=evidenceSha256===undefined?captured:captured.filter(pin=>pin.evidenceSha256===evidenceSha256);
 return matches.length===1?matches[0]!:null;
}
export function activePrivateBrowserCandidate():Readonly<PrivateBrowserCandidatePin>|null {
 if(!captured.length||!injection)return null;
 const matches=captured.filter(pin=>injection===JSON.stringify(pin));
 if(matches.length!==1)throw new Error('Private Chrome cohort source and build differ.');
 return matches[0]!;
}
export function assertPrivateBrowserRequesterWallet(fingerprint:string):void {
 const pin=activePrivateBrowserCandidate();
 if(pin&&fingerprint!==pin.walletFingerprint)throw new Error('Private Chrome requester wallet differs.');
}
