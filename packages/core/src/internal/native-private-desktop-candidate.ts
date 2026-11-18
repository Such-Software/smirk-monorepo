/** One source-reviewed desktop candidate. Null keeps all candidate builds closed. */
import type {OrdinaryReverseAdmission,OrdinaryReverseSupport} from './native-ordinary-reverse-admission';
export interface PrivateDesktopCandidatePin {
 readonly evidenceSha256:string;
 readonly initial:OrdinaryReverseAdmission;
 readonly historical:OrdinaryReverseSupport;
}
// Only this exact reviewed requester pair is eligible for a separately selected private build.
export const reviewedPrivateDesktopCandidate:Readonly<PrivateDesktopCandidatePin>|null={
  "evidenceSha256": "073b3ea83c0ae72347fcb496a6f40d2abd4de39ea170900a1bb5d143a3e282e6",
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
    "reviewSha256": "0f1a41faff21a0ba8fadfdb9c73d259e2fef53a39c2c52f600cffb570cb33276",
    "schema": 1,
    "source": {
      "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1",
      "nativeInputsDigest32": "ccfb7bb4fe3bda33ea3274a437964e1470b6a8e466285b013c7b5cc89e419f8a",
      "productGlueDigest32": "69568b18d77b210b627ee9cf3dfae3e944aa1915978c9dc004f0b02be392b291",
      "productWasmDigest32": "633ec2d860f353cfeb32b6ba8e092d91c72315fa3dfab9e4144884ba5a20871b",
      "walletWasmDigest32": "6563c44979c80e947168951b6c5cd3424923c535c0b668456aeb95512ad43439"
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
    "reviewSha256": "0f1a41faff21a0ba8fadfdb9c73d259e2fef53a39c2c52f600cffb570cb33276",
    "schema": 1,
    "source": {
      "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1",
      "nativeInputsDigest32": "ccfb7bb4fe3bda33ea3274a437964e1470b6a8e466285b013c7b5cc89e419f8a",
      "productGlueDigest32": "69568b18d77b210b627ee9cf3dfae3e944aa1915978c9dc004f0b02be392b291",
      "productWasmDigest32": "633ec2d860f353cfeb32b6ba8e092d91c72315fa3dfab9e4144884ba5a20871b",
      "walletWasmDigest32": "6563c44979c80e947168951b6c5cd3424923c535c0b668456aeb95512ad43439"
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
