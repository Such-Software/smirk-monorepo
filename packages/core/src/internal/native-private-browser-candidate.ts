/** Restrictive expected Alice P8 requester cohort. Q2 identity and custody remain separately admitted. */
import type {OrdinaryReverseAdmission,OrdinaryReverseSupport} from './native-ordinary-reverse-admission';
export interface PrivateBrowserCandidatePin {
 readonly evidenceSha256:string;
 readonly walletFingerprint:string;
 readonly initial:OrdinaryReverseAdmission & Readonly<{surface:'browser';extensionId:string}>;
 readonly historical:OrdinaryReverseSupport & Readonly<{surface:'browser';extensionId:string}>;
}
export const reviewedPrivateBrowserCandidates:readonly Readonly<PrivateBrowserCandidatePin>[]=Object.freeze([
  {
    "evidenceSha256": "59e6b004c2e67bf5037b4dbe8a6b4513f689830a891ecb5fb8308639cc6077de",
    "walletFingerprint": "58cbdc9063aecc7e617c2c78b103d0cd93d72a126e460d0d5e154242e6722de3",
    "initial": {
      "schema": 1,
      "reviewSha256": "f560687e4f93b13def3413ff49f6477d66fab2aa4df143beba1f46a27a963514",
      "surface": "browser",
      "extensionId": "bleihakflfjkkellikdlfjkgbcbmcmil",
      "source": {
        "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1",
        "nativeInputsDigest32": "c177e9c3089c8ac455f84469cfadd7878a6e5c19137ce988f7b7bb179e8faefe",
        "productGlueDigest32": "cdf90f800b780edb94244312609ef545d213940f128040e3d32a3fcbea3455e1",
        "productWasmDigest32": "cf59b237bd869a0cc92f8abce76982691390be3c3ab69b2ff098a05d16b04fb1",
        "walletWasmDigest32": "6563c44979c80e947168951b6c5cd3424923c535c0b668456aeb95512ad43439"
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
      "reviewSha256": "f560687e4f93b13def3413ff49f6477d66fab2aa4df143beba1f46a27a963514",
      "surface": "browser",
      "extensionId": "bleihakflfjkkellikdlfjkgbcbmcmil",
      "source": {
        "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1",
        "nativeInputsDigest32": "c177e9c3089c8ac455f84469cfadd7878a6e5c19137ce988f7b7bb179e8faefe",
        "productGlueDigest32": "cdf90f800b780edb94244312609ef545d213940f128040e3d32a3fcbea3455e1",
        "productWasmDigest32": "cf59b237bd869a0cc92f8abce76982691390be3c3ab69b2ff098a05d16b04fb1",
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
