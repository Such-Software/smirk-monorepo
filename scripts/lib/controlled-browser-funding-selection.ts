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
export const controlledBrowserFundingSelection: Readonly<ControlledBrowserFundingSelection> | null = null;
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
export const controlledBrowserFundingWowLedgerSelection: Readonly<{policySha256:string;activationEvidenceSha256:string}> | null = null;
export function controlledBrowserFundingWowLedgerSelected(policySha256:string):boolean {
 const selected=controlledBrowserFundingWowLedgerSelection;
 if(selected===null)return false;
 if(!Object.isFrozen(selected)||Object.keys(selected).sort().join('|')!=='activationEvidenceSha256|policySha256'
  ||![selected.policySha256,selected.activationEvidenceSha256].every(value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)&&/[1-9a-f]/.test(value)))
  throw Error('controlled_browser_funding_wow_ledger_selection_invalid');
 return selected.policySha256===policySha256;
}
