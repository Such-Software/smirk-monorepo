/** Source-owned public bindings. No caller flag, environment or receipt enables this. */
export interface ControlledBrowserFundingSelection {
    readonly policySha256: string;
    readonly inputAssessmentSha256: string;
    readonly backendReceiptSha256: string;
    readonly receiveTargetsReceiptSha256: string;
    readonly retainedProfileIdentitySha256: string;
    readonly originalExtensionDirectorySha256: string;
    readonly extensionId: string;
    readonly walletWasmSha256: string;
}
export const controlledBrowserFundingSelection: Readonly<ControlledBrowserFundingSelection> | null = Object.freeze({"backendReceiptSha256":"365be85202dd7ea0c2b1030a6793002eb76d2cbe6fd188d8a02a31dd0066ce8e","extensionId":"bleihakflfjkkellikdlfjkgbcbmcmil","inputAssessmentSha256":"f0d5fc43aea70e5f9dba6ceae93d3ab36fb051f46f459061e0becbdc44cbe05d","originalExtensionDirectorySha256":"bc30c720ba5cfc2dc02d176f156a0a9d03156bc2eac5f3fcd8ff2cb8bdcf4da6","policySha256":"c493e40706e04bb1787b50a618878b09f9555136b96310fd37a58c1c9d2a9d14","receiveTargetsReceiptSha256":"97bb09ce139c479788fb6b89806159d7b95eb20a74959463c623682189a01c29","retainedProfileIdentitySha256":"f18c7aea4ddc6b2c2d4e185f63cdfe65571c5c68cf0d50c1bd1a6b7e9de6c38f","walletWasmSha256":"6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0"});
/** Finite campaign policy set. Each page may claim only one exact policy for its lifetime. */
export const controlledBrowserFundingSelectionSet: ReadonlyArray<Readonly<ControlledBrowserFundingSelection>>|null=null;
let claimed:Readonly<ControlledBrowserFundingSelection>|undefined;
function validated(value:Readonly<ControlledBrowserFundingSelection>):Readonly<ControlledBrowserFundingSelection>{
 const keys=['policySha256','inputAssessmentSha256','backendReceiptSha256','receiveTargetsReceiptSha256','retainedProfileIdentitySha256','originalExtensionDirectorySha256','extensionId','walletWasmSha256'];
 if(!value||!Object.isFrozen(value)||Object.keys(value).sort().join('|')!==keys.sort().join('|')||!/^[a-p]{32}$/.test(value.extensionId)||Object.entries(value).some(([key,item])=>key!=='extensionId'&&(typeof item!=='string'||!/^[0-9a-f]{64}$/.test(item)||!/[1-9a-f]/.test(item))))throw Error('controlled_browser_funding_selection_invalid');return value;
}
export function findControlledBrowserFundingSelection(policySha256:string):Readonly<ControlledBrowserFundingSelection>{
 const set=controlledBrowserFundingSelectionSet;
 if(set&&(!Object.isFrozen(set)||set.length===0||set.length>4))throw Error('controlled_browser_funding_selection_invalid');
 const entries=[...(controlledBrowserFundingSelection?[validated(controlledBrowserFundingSelection)]:[]),...(set?set.map(validated):[])];
 if(entries.length>4)throw Error('controlled_browser_funding_selection_invalid');
 if(new Set(entries.map(value=>value.policySha256)).size!==entries.length)throw Error('controlled_browser_funding_selection_invalid');
 const selected=entries.find(value=>value.policySha256===policySha256);if(!selected)throw Error('controlled_browser_funding_source_closed');return selected;
}
export function selectControlledBrowserFundingPolicy(policySha256:string):Readonly<ControlledBrowserFundingSelection>{
 const selected=findControlledBrowserFundingSelection(policySha256);if(claimed&&claimed!==selected)throw Error('controlled_browser_funding_policy_already_claimed');claimed=selected;return selected;
}
export function currentControlledBrowserFundingSelection():Readonly<ControlledBrowserFundingSelection>{
 if(claimed)return validated(claimed);if(controlledBrowserFundingSelection)return validated(controlledBrowserFundingSelection);throw Error('controlled_browser_funding_source_closed');
}

/** Separate, exact-policy approval for the controlled WOW ledger producer. */
export const controlledBrowserFundingWowLedgerSelection: Readonly<{policySha256:string;activationEvidenceSha256:string}> | null = Object.freeze({"policySha256":"c493e40706e04bb1787b50a618878b09f9555136b96310fd37a58c1c9d2a9d14","activationEvidenceSha256":"17ba4a344d7f9dda02144c10ecc2af6ace7f3cfc878a1a6239e72217576e8f0f"});
export function controlledBrowserFundingWowLedgerSelected(policySha256:string):boolean {
 const selected=controlledBrowserFundingWowLedgerSelection;
 if(selected===null)return false;
 if(!Object.isFrozen(selected)||Object.keys(selected).sort().join('|')!=='activationEvidenceSha256|policySha256'
  ||![selected.policySha256,selected.activationEvidenceSha256].every(value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)&&/[1-9a-f]/.test(value)))
  throw Error('controlled_browser_funding_wow_ledger_selection_invalid');
 return selected.policySha256===policySha256;
}
