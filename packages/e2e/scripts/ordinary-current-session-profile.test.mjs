import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ordinarySessionProfile } from './ordinary-forward-session-profile.mjs';
import { ORDINARY_CURRENT_SESSION_PROFILE, ORDINARY_RUNNER_SESSION_PROFILE, fixedOrdinarySessionAdmission, assertFixedOrdinarySessionProfile, selectOrdinarySessionProfile } from './ordinary-current-session-profile.mjs';
const historical = ordinarySessionProfile(), current = ORDINARY_CURRENT_SESSION_PROFILE;
function admission(profile, failAt = 0) {
  let checks = 0;
  const metadata = Object.freeze({ admissionSha256: fixedOrdinarySessionAdmission(profile), buildSourceCommit: profile.source,
    selector: profile.selector, sourceManifestSha256: profile.inputs, qualificationSha256: profile.qualification,
    moduleSha256: profile.pins.productJavaScript, wasmSha256: profile.pins.productWasm });
  return { native:{metadata,check(){if(++checks===failAt)throw Error('changed');}}, checks:()=>checks };
}
test('fixed associations require exact original admission and complete artifact tuple', async () => {
  for (const profile of [historical,current,ORDINARY_RUNNER_SESSION_PROFILE]) {
    const owner=admission(profile);assert.equal(await selectOrdinarySessionProfile(owner.native,{...profile.pins}),profile);assert.equal(owner.checks(),2);
    const other=profile===historical?current:historical;await assert.rejects(selectOrdinarySessionProfile(owner.native,{...other.pins}));
    for (const field of Object.keys(profile.pins)) await assert.rejects(selectOrdinarySessionProfile(owner.native,{...profile.pins,[field]:'f'.repeat(64)}));
    for (const field of ['buildSourceCommit','selector','sourceManifestSha256','qualificationSha256','moduleSha256','wasmSha256','admissionSha256']) {
      const changed={...owner.native,metadata:Object.freeze({...owner.native.metadata,[field]:field==='admissionSha256'?'0'.repeat(64):field==='buildSourceCommit'?'f'.repeat(40):field==='selector'?'unexpected':'f'.repeat(64)})};
      await assert.rejects(selectOrdinarySessionProfile(changed,{...profile.pins}));
    }
    const late=admission(profile,2);await assert.rejects(selectOrdinarySessionProfile(late.native,{...profile.pins}));
    for(const digest of ['a'.repeat(64),admission(other).native.metadata.admissionSha256]){
      const forged={...owner.native,metadata:Object.freeze({...owner.native.metadata,admissionSha256:digest})};
      await assert.rejects(selectOrdinarySessionProfile(forged,{...profile.pins},'/nonexistent/local-admission.json'));
    }
  }
  assert.throws(()=>assertFixedOrdinarySessionProfile(structuredClone(current)));assert.throws(()=>assertFixedOrdinarySessionProfile(structuredClone(ORDINARY_RUNNER_SESSION_PROFILE)));
  let called=false;const pins={...current.pins};Object.defineProperty(pins,'walletWasm',{get(){called=true;throw Error('unread');}});
  await assert.rejects(selectOrdinarySessionProfile(admission(current).native,pins));assert.equal(called,false);
});
