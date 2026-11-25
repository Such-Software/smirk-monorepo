/** Fixed ABI of the reviewed browser-funded-leader product, never fixture selectors. */
const application = `
__wbg_browseroutbox_free browseroutbox_accept_ack browseroutbox_advance_work
browseroutbox_begin_ack browseroutbox_begin_request browseroutbox_close browseroutbox_commit_draft
browseroutbox_discard_draft browseroutbox_initialize browseroutbox_messaging_public_key browseroutbox_new
browseroutbox_next_delivery browseroutbox_prune_expired browseroutbox_relay_accepted browseroutbox_sessions
__wbg_platformleadersettlement_free platformleadersettlement_admitObservedWowDeposit
platformleadersettlement_assertFundingWindow platformleadersettlement_close platformleadersettlement_dispatchPreparedRecovery
__wbg_platformsettledsources_free platformsettledsources_inspect platformleadersettlement_sweepInclusionRequest platformleadersettlement_observeSettledSources platformleadersettlement_originalChildIdentity
platformleadersettlement_retainedWowSweep platformleadersettlement_ltcEvidenceRequest platformleadersettlement_metadata platformleadersettlement_observeClaimAndPrepareWowSweep platformleadersettlement_open
platformleadersettlement_previewAction platformleadersettlement_previewExactFundingRetry platformleadersettlement_publishCachedMsg4
platformleadersettlement_discoverWowDeposits platformleadersettlement_registerWowWatch platformleadersettlement_releaseCachedMsg5 platformleadersettlement_takeFundingBinding
__wbg_platformhistoricalprepared_free __wbg_platformownedjournal_free platformhistoricalprepared_close
platformhistoricalprepared_metadata platformhistoricalprepared_open platformownedjournal_answerConnectOnce
platformownedjournal_close platformownedjournal_completeInitialLeader platformownedjournal_initialize
platformownedjournal_materializeLeader platformownedjournal_new platformownedjournal_observe
platformownedjournal_observeLeaderPreparation platformownedjournal_prepareFundedLeader platformownedjournal_prepareLeaderOnce
platformownedjournal_prepareLeaderRecovery platformownedjournal_prepareOfferOnce platformownedjournal_previewFundedLeader
platformownedjournal_recoveryCatalogSupported
rustsecp256k1_v0_10_0_context_create rustsecp256k1_v0_10_0_default_error_callback_fn
rustsecp256k1_v0_10_0_default_illegal_callback_fn rustsecp256k1_v0_10_0_context_destroy
__wbindgen_malloc __wbindgen_realloc __wbindgen_exn_store __externref_table_alloc
__wbindgen_destroy_closure __externref_table_dealloc __wbindgen_free __wbindgen_start
`.trim().split(/\s+/);
const closures = [
  'wasm_bindgen_ade7d8587aca15c7___convert__closures_____invoke___wasm_bindgen_ade7d8587aca15c7___JsValue__core_9b3796e30d99ddb7___result__Result_____wasm_bindgen_ade7d8587aca15c7___JsError___true_',
  'wasm_bindgen_ade7d8587aca15c7___convert__closures_____invoke___js_sys_f0828eb312317ece___Function_fn_wasm_bindgen_ade7d8587aca15c7___JsValue_____wasm_bindgen_ade7d8587aca15c7___sys__Undefined___js_sys_f0828eb312317ece___Function_fn_wasm_bindgen_ade7d8587aca15c7___JsValue_____wasm_bindgen_ade7d8587aca15c7___sys__Undefined_______true_',
];
// Generated implementation names vary with the pinned host build. Each exact pair is indivisible.
const closureCohorts: readonly (readonly string[])[] = Object.freeze([
  Object.freeze(closures),
  Object.freeze([
    "wasm_bindgen_1135eb4d3db473d4___convert__closures_____invoke___wasm_bindgen_1135eb4d3db473d4___JsValue__core_9b3796e30d99ddb7___result__Result_____wasm_bindgen_1135eb4d3db473d4___JsError___true_",
    "wasm_bindgen_1135eb4d3db473d4___convert__closures_____invoke___js_sys_a401b2b753c1b7ab___Function_fn_wasm_bindgen_1135eb4d3db473d4___JsValue_____wasm_bindgen_1135eb4d3db473d4___sys__Undefined___js_sys_a401b2b753c1b7ab___Function_fn_wasm_bindgen_1135eb4d3db473d4___JsValue_____wasm_bindgen_1135eb4d3db473d4___sys__Undefined_______true_"
]),
]);
const closureNames = new Set(closureCohorts.flat());
const policyCauses = new WeakMap<object, string>();
const policyMessages = Object.freeze({
  selector: 'Native product selector is not admitted.',
  unadmitted: 'Native swap artifact has an unadmitted export.',
  missing: 'Native swap artifact is missing a required export.',
  cohort: 'Native swap artifact has an incomplete or mixed generated closure cohort.',
});
function policyRefusal(cause: keyof typeof policyMessages): never {
  const message = policyMessages[cause], error = new Error(message);
  policyCauses.set(error, message); throw error;
}
/** Only errors created by this source owner have a public fixed cause. */
export function nativeProductExportRefusalCause(error: unknown): string | undefined {
  return error !== null && (typeof error === 'object' || typeof error === 'function') ? policyCauses.get(error) : undefined;
}
export const nativeProductExports: Readonly<Record<string, WebAssembly.ImportExportKind>> = Object.freeze({
  ...Object.fromEntries([...application, ...closures].map(name => [name, 'function' as const])),
  memory: 'memory', __wbindgen_externrefs: 'table',
});
// Read-only history observation is admitted only as a complete pair on newer products.
const refundHistoryExports = ['platformleadersettlement_refundHistoryRequest', 'platformleadersettlement_observeRefundHistory'] as const;
// Only newer reverse products carry the read-only pre-Ready history observation.
const reverseHistoryExport = 'platformhistoricalprepared_inspectCreated';
// Read-only candidate inspection, explicitly admitted as optional across product revisions.
const optional = new Set(['platformownedjournal_inspectConnect',
  'platformownedjournal_inspectFollowerCandidate', 'platformownedjournal_inspectFollowerMessage',
  'platformownedjournal_inspectLeaderRecovery', ...refundHistoryExports]);
export const FOLLOWER_PRODUCT_SELECTOR = 'browser-funded-leader,browser-owned-follower' as const;
export const FOLLOWER_RECOVERY_PRODUCT_SELECTOR = 'browser-funded-leader,browser-owned-follower-recovery' as const;
export const REVERSE_PRODUCT_SELECTOR = 'browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse' as const;
export type NativeProductSelector = 'browser-funded-leader' | typeof FOLLOWER_PRODUCT_SELECTOR | typeof FOLLOWER_RECOVERY_PRODUCT_SELECTOR | typeof REVERSE_PRODUCT_SELECTOR;
export const nativeFollowerExports:Readonly<Record<string,WebAssembly.ImportExportKind>>=Object.freeze(Object.fromEntries([
  '__wbg_platformownedfollower_free','platformownedfollower_new','platformownedfollower_inspectOffer',
  'platformownedfollower_observe','platformownedfollower_prepareConnectOnce','platformownedfollower_inspectAck',
  'platformownedfollower_acceptAckOnce','platformownedfollower_materializeBid','platformownedfollower_inspectLeaderMessage',
  'platformownedfollower_inspectAcceptCandidate','platformownedfollower_prepareRefundOnce','platformownedfollower_close',
  'platformownedfollower_createInitialActive','platformownedfollower_retainLockSpend',
  'platformownedfollower_ltcLockEvidenceRequest','platformownedfollower_retainLtcLockEvidenceOnce',
].map(name=>[name,'function' as const])));
export const nativeFollowerRecoveryExports:Readonly<Record<string,WebAssembly.ImportExportKind>>=Object.freeze(Object.fromEntries([
  '__wbg_platformfollowerfundingorigin_free','platformfollowerfundingorigin_consumeWithActor',
  'platformownedfollower_recoveryPreparation','platformownedfollower_recoveryLtcRequest','platformownedfollower_recoveryWatchRequest','platformownedfollower_issueRecovery',
  '__wbg_platformfollowerrecoveryissued_free','platformfollowerrecoveryissued_locator','platformfollowerrecoveryissued_create',
  '__wbg_platformfollowerrecovery_free','platformfollowerrecovery_metadata','platformfollowerrecovery_archive','platformfollowerrecovery_authenticateArchive',
  'platformfollowerrecovery_fundingLtcRequest','platformfollowerrecovery_fundingCurrent','platformfollowerrecovery_fundingMetadata','platformfollowerrecovery_recheckFunding',
  'platformfollowerrecovery_restore','platformfollowerrecovery_ltcRequest','platformfollowerrecovery_previewAction','platformfollowerrecovery_observeClaimCredit','platformfollowerrecovery_observeDeposit',
  'platformfollowerrecovery_prepareClaim','platformfollowerrecovery_prepareRefund','platformfollowerrecovery_prepareSwipe','platformfollowerrecovery_prepareSweep',
  'platformfollowerrecovery_signSweep','platformfollowerrecovery_dispatchPreparedRecovery',
  'platformfollowerrecovery_reserveOnce','platformfollowerrecovery_signedDepositOnce','platformfollowerrecovery_close',
].map(name=>[name,'function' as const])));
export const nativeReverseExports:Readonly<Record<string,WebAssembly.ImportExportKind>>=Object.freeze(Object.fromEntries([
  '__wbg_platformreversemaker_free','platformreversemaker_fromOwner','platformreversemaker_observe',
  'platformreversemaker_transportBinding','platformreversemaker_prepareOfferOnce','platformreversemaker_inspectConnect',
  'platformreversemaker_answerConnectOnce','platformreversemaker_inspectIntent','platformreversemaker_acceptIntentOnce',
  'platformreversemaker_close','__wbg_platformreverserequester_free','platformreverserequester_fromOwner',
  'platformreverserequester_observe','platformreverserequester_transportBinding','platformreverserequester_inspectOffer',
  'platformreverserequester_prepareConnectOnce','platformreverserequester_inspectAck','platformreverserequester_acceptAckOnce',
  'platformreverserequester_prepareIntentOnce','platformreverserequester_inspectReverseAcceptFrame','platformreverserequester_acceptReverseOnce',
  'platformreverserequester_close','__wbg_platformreverseleader_free','platformreverseleader_preview',
  'platformreverseleader_completeInitialLeader','platformreverseleader_materializeLeader','platformreverseleader_inspectLeaderRecovery',
  'platformreverseleader_prepareLeaderRecovery','platformreverseleader_previewFundedLeader','platformreverseleader_prepareFundedLeader',
  'platformreverseleader_recoveryCatalogSupported','platformreverseleader_close','__wbg_platformreversefollowerfundingorigin_free',
  'platformreversefollowerfundingorigin_consumeWithActor','__wbg_platformreverseleaderfundingorigin_free','platformreverseleaderfundingorigin_consumeWithActor',
].map(name=>[name,'function' as const])));
export function nativeProductModuleNames(selector:NativeProductSelector):readonly string[]{
  if(selector!=='browser-funded-leader'&&selector!==FOLLOWER_PRODUCT_SELECTOR&&selector!==FOLLOWER_RECOVERY_PRODUCT_SELECTOR&&selector!==REVERSE_PRODUCT_SELECTOR)policyRefusal('selector');
  return ['BrowserOutbox','PlatformOwnedJournal','PlatformHistoricalPrepared','PlatformLeaderSettlement','PlatformSettledSources','initSync','default',
    ...(selector!=='browser-funded-leader'?['PlatformOwnedFollower']:[]),
    ...((selector===FOLLOWER_RECOVERY_PRODUCT_SELECTOR||selector===REVERSE_PRODUCT_SELECTOR)?['PlatformFollowerFundingOrigin','PlatformFollowerRecoveryIssued','PlatformFollowerRecovery']:[]),
    ...(selector===REVERSE_PRODUCT_SELECTOR?['PlatformReverseMaker', 'PlatformReverseRequester', 'PlatformReverseLeader', 'PlatformReverseFollowerFundingOrigin', 'PlatformReverseLeaderFundingOrigin']:[])];
}
export function assertNativeProductExports(entries: readonly WebAssembly.ModuleExportDescriptor[],selector:NativeProductSelector='browser-funded-leader'): void {
  nativeProductModuleNames(selector);
  const fixed = Object.fromEntries(Object.entries(nativeProductExports).filter(([name]) => !closureNames.has(name)));
  const required=selector===REVERSE_PRODUCT_SELECTOR?{...fixed,...nativeFollowerExports,...nativeFollowerRecoveryExports,...nativeReverseExports}:selector===FOLLOWER_RECOVERY_PRODUCT_SELECTOR?{...fixed,...nativeFollowerExports,...nativeFollowerRecoveryExports}:selector===FOLLOWER_PRODUCT_SELECTOR?{...fixed,...nativeFollowerExports}:fixed;
  const seen = new Set<string>();
  for (const entry of entries) {
    const optionalFunction = optional.has(entry.name) || closureNames.has(entry.name)
      || (selector === REVERSE_PRODUCT_SELECTOR && entry.name === reverseHistoryExport);
    if (seen.has(entry.name) || (required[entry.name] !== entry.kind && !(optionalFunction && entry.kind === 'function')))
      policyRefusal('unadmitted');
    seen.add(entry.name);
  }
  if (seen.has(refundHistoryExports[0]) !== seen.has(refundHistoryExports[1])) policyRefusal('cohort');
  const cohort = closureCohorts.find(names => names.every(name => seen.has(name)));
  if (!cohort || [...closureNames].some(name => seen.has(name) && !cohort.includes(name))) policyRefusal('cohort');
  for (const name of Object.keys(required)) {
    if (!seen.has(name)) policyRefusal('missing');
  }
}
export interface NativeProductMetadata {
  readonly schema: 1;
  readonly selector: NativeProductSelector;
  readonly bindingsVersion: '0.2.121';
  readonly buildSourceCommit: string;
  readonly admissionSha256: string;
  readonly sourceManifestSha256: string;
  readonly qualificationSha256: string;
  readonly moduleSha256: string;
  readonly wasmSha256: string;
  readonly wasmBytes: number;
}
