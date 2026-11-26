import { createHash } from 'node:crypto';

const origin = 'chrome-extension://bleihakflfjkkellikdlfjkgbcbmcmil/popup.html';
const exactDigest = value => typeof value === 'string' && /^(?!0{64}$)[0-9a-f]{64}$/.test(value);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const require = (value, cause) => { if (!value) throw Error(cause); };

/** Native arm is a separate owning receipt. This projects its byte-bound, value-free inputs only. */
export function makeAliceBtcProofFrame(admission, evidence) {
  require(admission?.schema === 1 && admission.kind === 'alice-btc-xmr-identity-native-approval' &&
    admission.financialAuthority === false && admission.walletRole === 'alice' && admission.pairId === 'btc-xmr' &&
    ['case32','previousLtcRetirementSha256','lockedCheckSha256','baselineSha256','chainWitnessSha256','currentInventorySha256','historicalXmrJoinSha256']
      .every(key => exactDigest(admission[key])) &&
    Number.isSafeInteger(admission.validUntilMs) && Date.now() < admission.validUntilMs,
    'alice-btc-native-approval');
  const projection = {};
  for (const [label, key] of [['baseline','baselineSha256'],['chainWitness','chainWitnessSha256'],['currentInventory','currentInventorySha256'],
    ['historicalXmrJoin','historicalXmrJoinSha256']]) {
    const bytes = evidence[label];
    require(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 4096 &&
      digest(bytes) === admission[key], 'alice-btc-proof-digest');
    projection[label] = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  }
  return JSON.stringify({case32:admission.case32,pairId:admission.pairId,walletRole:admission.walletRole,
    previousLtcRetirementSha256:admission.previousLtcRetirementSha256,...projection});
}

// Serialized into the already verified private popup via its original locked
// input object. This function has no password or other unlock arguments.
function admitFrame(payload) {
  if (window !== window.top || location.href !== 'chrome-extension://bleihakflfjkkellikdlfjkgbcbmcmil/popup.html' ||
      !document.hasFocus() || document.visibilityState !== 'visible' ||
      !(this instanceof HTMLInputElement) || this.type !== 'password' || !this.isConnected ||
      this.ownerDocument !== document || this.disabled ||
      document.querySelectorAll('[data-testid=lockscreen-password-input]').length !== 1 ||
      document.querySelector('[data-testid=lockscreen-password-input]') !== this ||
      document.querySelector('input[type=file]')) return false;
  const root = document.getElementById('root');
  if (!root || !root.contains(this) || root.dataset.firstUseProof !== undefined) return false;
  root.dispatchEvent(new CustomEvent('smirk-private-alice-btc-first-use-proof',{detail:payload}));
  return root.dataset.firstUseProof === 'admitted';
}

export function oneAliceBtcFrameDelivery(pipe, approval, evidence, assertCurrent) {
  const frame = makeAliceBtcProofFrame(approval,evidence);
  let used = false;
  return async function deliver(popup, field, objectGroup) {
    require(!used && popup === origin && field?.subtype === 'node' && typeof field.objectId === 'string' &&
      field.objectId.length > 0 && typeof objectGroup === 'string' && objectGroup.length > 0 &&
      Date.now() < approval.validUntilMs, 'alice-btc-owned-frame');
    used = true;
    assertCurrent();
    const result = await pipe.submit({objectId:field.objectId,arguments:[{value:frame}],
      returnByValue:true,silent:true,awaitPromise:false,objectGroup,functionDeclaration:admitFrame.toString()});
    assertCurrent();
    require(!result.exceptionDetails && result.result?.value === true,'alice-btc-owned-frame-refused');
  };
}
