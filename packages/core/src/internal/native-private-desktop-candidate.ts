/** One source-reviewed desktop candidate. Null keeps all candidate builds closed. */
import type {OrdinaryReverseAdmission,OrdinaryReverseSupport} from './native-ordinary-reverse-admission';
export interface PrivateDesktopCandidatePin {
 readonly evidenceSha256:string;
 readonly initial:OrdinaryReverseAdmission;
 readonly historical:OrdinaryReverseSupport;
}
// Only this exact reviewed requester pair is eligible for a separately selected private build.
export const reviewedPrivateDesktopCandidate:Readonly<PrivateDesktopCandidatePin>|null={
  "evidenceSha256": "3ffc525d923f5027115c9f701d0b5cdfac40cf7cfb4a90eb56a525a27aa7ed39",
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
    "reviewSha256": "c9fe19e47b43abd2c14aff12da92733183e375ad64b254aec587a7ad254236d0",
    "schema": 1,
    "source": {
      "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1",
      "nativeInputsDigest32": "db33426dd5edd7fab8eb55d027b84c912a97927d442d978874c1eb99cb00998e",
      "productGlueDigest32": "79019ac5460ba421fd3e8da3328f474f80eb41b1c7c2bd045c94fde4cf5d255a",
      "productWasmDigest32": "652d9f3212d33aab9d5d406f51fb7772898201e96d4e6d02ffadc89ab17754d9",
      "walletWasmDigest32": "4ed2ceb28e6b061b6729fabac6ca01d03c32b81deb6544c0901c252652d7c468"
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
    "reviewSha256": "c9fe19e47b43abd2c14aff12da92733183e375ad64b254aec587a7ad254236d0",
    "schema": 1,
    "source": {
      "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1",
      "nativeInputsDigest32": "db33426dd5edd7fab8eb55d027b84c912a97927d442d978874c1eb99cb00998e",
      "productGlueDigest32": "79019ac5460ba421fd3e8da3328f474f80eb41b1c7c2bd045c94fde4cf5d255a",
      "productWasmDigest32": "652d9f3212d33aab9d5d406f51fb7772898201e96d4e6d02ffadc89ab17754d9",
      "walletWasmDigest32": "4ed2ceb28e6b061b6729fabac6ca01d03c32b81deb6544c0901c252652d7c468"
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
