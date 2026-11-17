/** One source-reviewed desktop candidate. Null keeps all candidate builds closed. */
import type {OrdinaryReverseAdmission,OrdinaryReverseSupport} from './native-ordinary-reverse-admission';
export interface PrivateDesktopCandidatePin {
 readonly evidenceSha256:string;
 readonly initial:OrdinaryReverseAdmission;
 readonly historical:OrdinaryReverseSupport;
}
// Only this exact reviewed requester pair is eligible for a separately selected private build.
export const reviewedPrivateDesktopCandidate:Readonly<PrivateDesktopCandidatePin>|null={
  "evidenceSha256": "5842919c65174ccb643a2ee275469906021340be1c97251a5de4c1f57d3130dc",
  "initial": {
    "appIdentifier": "cash.smirk.wallet",
    "appVersion": "0.3.2",
    "bundleTypes": [
      "app"
    ],
    "limits": {
      "ltcFundingFeeAtoms": "10000",
      "ltcPrincipalAtoms": "110000",
      "wowDepositFeeAtoms": "2000000000",
      "wowPrincipalAtoms": "11000000000",
      "wowSweepFeeAtoms": "2000000000"
    },
    "purpose": "ordinary-reverse-requester",
    "reviewSha256": "ae5476cd81d2d879bb54b8bf7ee8ca3445ce6954c825e9c98b61116d98794ade",
    "schema": 1,
    "source": {
      "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1",
      "nativeInputsDigest32": "ffcadd526eb04be2a6386f730a4c58492f37f804360a4773ce3f823bcd5910ad",
      "productGlueDigest32": "70685fd5f491aaca9997be858ba7a62503a98d7b4ed4ac1c92a43fadce5191c7",
      "productWasmDigest32": "e4e9474482ca6c76c8734160bff44f21b4a21a58eccb6e9474818b393d97234f",
      "walletWasmDigest32": "b451fd48f755894d82b0762ed3a8e49c0e033283b07385dc36dffbe12ed36a72"
    },
    "surface": "desktop",
    "windowLabel": "main"
  },
  "historical": {
    "appIdentifier": "cash.smirk.wallet",
    "appVersion": "0.3.2",
    "bundleTypes": [
      "app"
    ],
    "purpose": "historical-reverse-requester",
    "reviewSha256": "ae5476cd81d2d879bb54b8bf7ee8ca3445ce6954c825e9c98b61116d98794ade",
    "schema": 1,
    "source": {
      "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1",
      "nativeInputsDigest32": "ffcadd526eb04be2a6386f730a4c58492f37f804360a4773ce3f823bcd5910ad",
      "productGlueDigest32": "70685fd5f491aaca9997be858ba7a62503a98d7b4ed4ac1c92a43fadce5191c7",
      "productWasmDigest32": "e4e9474482ca6c76c8734160bff44f21b4a21a58eccb6e9474818b393d97234f",
      "walletWasmDigest32": "b451fd48f755894d82b0762ed3a8e49c0e033283b07385dc36dffbe12ed36a72"
    },
    "surface": "desktop",
    "windowLabel": "main"
  }
};
function freezeTree(value:unknown):unknown {
 if(value&&typeof value==='object'){for(const child of Object.values(value))freezeTree(child);Object.freeze(value);}
 return value;
}
// Capture once before another module can mutate a future source-reviewed object.
const captured=reviewedPrivateDesktopCandidate===null?null:freezeTree(JSON.parse(JSON.stringify(reviewedPrivateDesktopCandidate))) as Readonly<PrivateDesktopCandidatePin>;
export function currentPrivateDesktopCandidatePin():Readonly<PrivateDesktopCandidatePin>|null{return captured;}
