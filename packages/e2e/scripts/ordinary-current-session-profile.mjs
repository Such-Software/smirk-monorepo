/** Fixed native producer associations for fundless Session qualifications only. */
import assert from 'node:assert/strict';
import { ordinarySessionProfile } from './ordinary-forward-session-profile.mjs';

export const ORDINARY_CURRENT_SESSION_PROFILE = Object.freeze({
  source: '3ea07936f4da0b650add080d5d894a93c4c5f4fb',
  inputs: '74c9909261bf6c906a3f8c919a5ca8b33a3dac52d9dc8f913fb0a697ecc6288e',
  qualification: 'bf37a1e1cc7a9e4e313e2877bd6dcab645ab58796bac35ac7268b7b03c1b5be5',
  selector: 'browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse',
  pins: Object.freeze({
    productJavaScript: '6bd80c536c075be4a2ce3b5432a8b4ad9e4108a7f8a4b59aed1a8c3aceca344b',
    productWasm: 'e1789c99556697bd84146de30b8acf8c7bae89a03b9dd6f85eabb88be86dcf9c',
    leaderFixtureJavaScript: '906891a9efdafca89aae151436b272d9d07c4569cb322b3aace2e33eacee1f9d',
    leaderFixtureWasm: 'b29079400e07de906fed350601e0655c79f83126062eb3fd26f072c1978d8d0b',
    walletJavaScript: '3d3fecd9d2fa66f1ef096fb94ea2a597d149f41af6f65175795e486d1533261c',
    walletWasm: '6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0',
  }),
});
/** Exact public CI producer association for a fundless synthetic session only. */
export const ORDINARY_RUNNER_SESSION_PROFILE = Object.freeze({
 source:'abf2dc4b9ce095136530775503922ec4c14a9774',
 inputs:'db33426dd5edd7fab8eb55d027b84c912a97927d442d978874c1eb99cb00998e',
 qualification:'037e345eebd959f2ebdba7c7077c3f694d7eac4a93ece676a81402a42f082320',
 selector:'browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse',
 pins:Object.freeze({
  productJavaScript:'79019ac5460ba421fd3e8da3328f474f80eb41b1c7c2bd045c94fde4cf5d255a',
  productWasm:'652d9f3212d33aab9d5d406f51fb7772898201e96d4e6d02ffadc89ab17754d9',
  leaderFixtureJavaScript:'19cbc639860c68e463ad0e52f0a3d90856f9a7f74d00e9118685146321861aa7',
  leaderFixtureWasm:'18498ed81d364314cc7a42fec086356f6049a9a77846024148ffdae21354b408',
  walletJavaScript:'3d3fecd9d2fa66f1ef096fb94ea2a597d149f41af6f65175795e486d1533261c',
  walletWasm:'4ed2ceb28e6b061b6729fabac6ca01d03c32b81deb6544c0901c252652d7c468',
 }),
});
const historical = ordinarySessionProfile(), profiles = Object.freeze([historical, ORDINARY_CURRENT_SESSION_PROFILE, ORDINARY_RUNNER_SESSION_PROFILE]);
const snapshots = new Map(profiles.map(profile => [profile, JSON.stringify(profile)]));
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && /[1-9a-f]/.test(value);

/** Only fixed source objects are accepted by the synthetic observational oracle. */
export function assertFixedOrdinarySessionProfile(profile) {
  assert.ok(profiles.includes(profile) && JSON.stringify(profile) === snapshots.get(profile), 'Ordinary fixture profile changed');
  return profile;
}
/** Each fixed profile retains its own original producer admission. */
export function fixedOrdinarySessionAdmission(profile){
 assertFixedOrdinarySessionProfile(profile);
 if(profile===historical)return '7d18b321ac0768e3258482147185a87f901cb14745ac899fb1e7dc379e8870f6';
 if(profile===ORDINARY_CURRENT_SESSION_PROFILE)return 'b609001c2922ef8879df570105bb842be39ad46c0faf848294c5764c6fb9525c';
 if(profile===ORDINARY_RUNNER_SESSION_PROFILE)return '76d483237aaaaa8aa01561fa88378ffad1d1124ceba99888a2153253494f4faf';
 throw Error('Ordinary fixture admission unavailable');
}
/** Called only after the owning admission reader and fixture artifact readers return. */
export async function selectOrdinarySessionProfile(native, actualPins, admissionPath) {
  assert.ok(native && typeof native.check === 'function' && native.metadata && Object.isFrozen(native.metadata));
  native.check();
  const metadata = native.metadata;
  assert.ok(hex(metadata.admissionSha256), 'Actual admission digest is unavailable');
  assert.ok(actualPins && Object.getPrototypeOf(actualPins) === Object.prototype);
  const fields = Object.getOwnPropertyDescriptors(actualPins), names = Object.keys(ORDINARY_CURRENT_SESSION_PROFILE.pins);
  assert.equal(Reflect.ownKeys(fields).length, names.length);
  for (const name of names) assert.ok(fields[name] && Object.hasOwn(fields[name], 'value') && hex(fields[name].value));
  const matches = profiles.filter(profile => {
    assertFixedOrdinarySessionProfile(profile);
    return metadata.buildSourceCommit === profile.source && metadata.selector === profile.selector
      && metadata.sourceManifestSha256 === profile.inputs && metadata.qualificationSha256 === profile.qualification
      && metadata.moduleSha256 === profile.pins.productJavaScript && metadata.wasmSha256 === profile.pins.productWasm
      && names.every(name => fields[name].value === profile.pins[name]);
  });
  assert.equal(matches.length, 1, 'Native admission and fixture artifacts have no unique fixed association');
  const selected = matches[0];
  const original = fixedOrdinarySessionAdmission(selected);
  if (metadata.admissionSha256 !== original) {
    const transport = await import('./ordinary-forward-artifact-transport.mjs');
    const verifier=selected===historical?transport.verifyHistoricalQualificationRelocation:selected===ORDINARY_CURRENT_SESSION_PROFILE?transport.verifyCurrentQualificationRelocation:transport.verifyRunnerQualificationRelocation;
    await verifier(admissionPath, metadata.admissionSha256);
  }
  native.check(); assertFixedOrdinarySessionProfile(selected); return selected;
}
