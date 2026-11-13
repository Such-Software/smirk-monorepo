/** One source-reviewed desktop candidate. Null keeps all candidate builds closed. */
import type {OrdinaryReverseAdmission,OrdinaryReverseSupport} from './native-ordinary-reverse-admission';
export interface PrivateDesktopCandidatePin {
 readonly evidenceSha256:string;
 readonly initial:OrdinaryReverseAdmission;
 readonly historical:OrdinaryReverseSupport;
}
// An exact evidence digest and both exact requester rows require a later reviewed source change.
export const reviewedPrivateDesktopCandidate:Readonly<PrivateDesktopCandidatePin>|null=null;
function freezeTree(value:unknown):unknown {
 if(value&&typeof value==='object'){for(const child of Object.values(value))freezeTree(child);Object.freeze(value);}
 return value;
}
// Capture once before another module can mutate a future source-reviewed object.
const captured=reviewedPrivateDesktopCandidate===null?null:freezeTree(JSON.parse(JSON.stringify(reviewedPrivateDesktopCandidate))) as Readonly<PrivateDesktopCandidatePin>;
export function currentPrivateDesktopCandidatePin():Readonly<PrivateDesktopCandidatePin>|null{return captured;}
