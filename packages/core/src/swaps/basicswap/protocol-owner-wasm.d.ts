/** Handwritten fixed optional artifact boundary, not generated bindings. */
declare module '@smirk/internal/protocol-owner-wasm' {
  export default function initialize(): Promise<unknown>;
  export class PlatformReverseMaker {
    private constructor();
    static fromOwner(capability:object):PlatformReverseMaker;
    observe():string;transportBinding():string;
    prepareOfferOnce(capability:object,recipient:string):Promise<unknown>;
    inspectConnect(wire:Uint8Array):string;
    answerConnectOnce(capability:object,wire:Uint8Array):Promise<unknown>;
    inspectIntent(wire:Uint8Array):string;
    acceptIntentOnce(capability:object,wire:Uint8Array):Promise<PlatformOwnedFollower>;
    close():Promise<void>;free():void;
  }
  export class PlatformReverseRequester {
    private constructor();
    static fromOwner(capability:object):PlatformReverseRequester;
    static inspectOffer(wire:Uint8Array):string;
    observe():string;transportBinding():string;
    prepareConnectOnce():Promise<unknown>;inspectAck(wire:Uint8Array):string;
    acceptAckOnce(wire:Uint8Array):Promise<unknown>;prepareIntentOnce():Promise<unknown>;
    inspectReverseAcceptFrame(wire:Uint8Array):string;
    acceptReverseOnce(capability:object,parent:Uint8Array,splits:readonly Uint8Array[]):Promise<Readonly<{actor:PlatformReverseLeader;preview:unknown}>>;
    close():Promise<void>;free():void;
  }
  export class PlatformReverseLeader {
    private constructor();
    preview():Promise<unknown>;completeInitialLeader(reference:object):void;
    materializeLeader():Promise<unknown>;inspectLeaderRecovery(wire:Uint8Array):string;
    prepareLeaderRecovery(wire:Uint8Array):Promise<unknown>;
    previewFundedLeader(policy:string):string;prepareFundedLeader(capability:object):Promise<unknown>;
    recoveryCatalogSupported():boolean;close():Promise<void>;free():void;
  }
  export class PlatformReverseFollowerFundingOrigin {
    private constructor();consumeWithActor(actor:PlatformOwnedFollower,parent:unknown):string;free():void;
  }
  export class PlatformReverseLeaderFundingOrigin {
    private constructor();consumeWithActor(actor:PlatformReverseLeader,parent:unknown):string;free():void;
  }
  export function consumeReverseFollowerFundingOrigin(origin:unknown,actor:unknown,parent:unknown):string;
  export function retireReverseFollowerFundingOrigin(origin:unknown):void;
  export function consumeReverseLeaderFundingOrigin(origin:unknown,actor:unknown,parent:unknown):string;
  export function retireReverseLeaderFundingOrigin(origin:unknown):void;
  export function assertNativeReverseMaker(actor:unknown):void;
  export function assertNativeReverseRequester(actor:unknown):void;
  export function assertNativeReverseLeader(actor:unknown):void;
  export class PlatformOwnedFollower {
    constructor(capability:object);
    static inspectOffer(wire:Uint8Array):string;
    static createInitialActive(capability:object):PlatformOwnedFollower;
    observe():string;
    prepareConnectOnce(capability:object):Promise<string>;
    inspectAck(wire:Uint8Array):string;
    acceptAckOnce(capability:object,wire:Uint8Array):Promise<string>;
    materializeBid(capability:object):Promise<string>;
    inspectLeaderMessage(wire:Uint8Array):string;
    inspectAcceptCandidate(accept:Uint8Array,splits:readonly Uint8Array[]):string;
    prepareRefundOnce(capability:object,accept:Uint8Array,splits:readonly Uint8Array[]):Promise<string>;
    retainLockSpend(capability:object,wire:Uint8Array):Promise<string>;
    ltcLockEvidenceRequest():string;
    retainLtcLockEvidenceOnce(capability:object,raw:string):Promise<string>;
    recoveryPreparation(policyJson:string):string;
    recoveryLtcRequest():string;
    recoveryWatchRequest(policyJson:string):Promise<string>;
    issueRecovery(capability:object,policyJson:string,ackJson:string,rawLtc:string):Promise<PlatformFollowerRecoveryIssued>;
    close():Promise<void>;
    free():void;
  }
  export class PlatformFollowerFundingOrigin {
    consumeWithActor(actor:PlatformOwnedFollower,parent:unknown):string;
    free():void;
  }
  export function consumeFollowerFundingOrigin(origin:unknown,actor:unknown,parent:unknown):string;
  export function retireFollowerFundingOrigin(origin:unknown):void;
  export function assertNativeFollowerOriginal(actor:unknown):void;
  export function assertNativeFollowerIssued(issued:unknown):void;
  export function assertNativeFollowerRecovery(recovery:unknown):void;
  export class PlatformFollowerRecoveryIssued {
    locator():string;
    create(host:object):Promise<PlatformFollowerRecovery>;
    free():void;
  }
  export class PlatformFollowerRecovery {
    static restore(capability:unknown):Promise<PlatformFollowerRecovery>;
    previewAction(action:string,frame?:Uint8Array):string;
    ltcRequest():string;
    observeClaimCredit(raw:string):string;
    observeDeposit(capability:unknown):Promise<string>;
    prepareClaim(capability:unknown,frame:Uint8Array):Promise<string>;
    prepareRefund(capability:unknown):Promise<string>;
    prepareSwipe(capability:unknown):Promise<string>;
    prepareSweep(capability:unknown):Promise<string>;
    signSweep(capability:unknown):Promise<string>;
    dispatchPreparedRecovery(capability:unknown,kind:string):Promise<string>;
    metadata():string;
    archive():Readonly<{schema:1;locatorJson:string;checkpoint:Uint8Array;metadataJson:string}>;
    authenticateArchive(locatorJson:string,checkpoint:Uint8Array):Promise<string>;
    fundingLtcRequest():string;
    recheckFunding(raw:string):Promise<string>;
    fundingCurrent():void;
    fundingMetadata():string;
    reserveOnce(reservationJson:string):Promise<string>;
    signedDepositOnce(depositJson:string):Promise<string>;
    close():Promise<void>;
    free():void;
  }
  export class PlatformOwnedJournal {
    constructor(capability: object);
    initialize(): Promise<unknown>;
    observe(): Promise<unknown>;
    prepareOfferOnce?(capability:object):Promise<unknown>;
    answerConnectOnce?(wire:Uint8Array):Promise<unknown>;
    inspectConnect?(wire:Uint8Array):string;
    inspectFollowerCandidate?(bid:Uint8Array,splits:readonly Uint8Array[]):string;
    inspectFollowerMessage?(frame:Uint8Array):string;
    inspectLeaderRecovery?(wire:Uint8Array):string;
    prepareLeaderOnce?(capability:object,bid:Uint8Array,splits:readonly Uint8Array[]):Promise<unknown>;
    observeLeaderPreparation?():Promise<unknown>;
    completeInitialLeader?(reference:object):void;
    materializeLeader?():Promise<unknown>;
    prepareLeaderRecovery?(frame:Uint8Array):Promise<unknown>;
    recoveryCatalogSupported?():boolean;
    previewFundedLeader?(policyJson:string):string;
    prepareFundedLeader?(capability:object):Promise<PlatformLeaderSettlement>;
    close(): Promise<unknown>;
    free(): void;
  }
  export class PlatformSettledSources { inspect():string; free():void; }
  export class PlatformLeaderSettlement {
    static open(capability:object):Promise<PlatformLeaderSettlement>;
    assertFundingWindow():string;
    previewExactFundingRetry():string;
    metadata():string;
    ltcEvidenceRequest():string;
    retainedWowSweep():string;
    sweepInclusionRequest():string;
    originalChildIdentity(host:object):string;
    refundHistoryRequest?(host:object):string;
    observeRefundHistory?(host:object,ltc:string):string;
    observeSettledSources(host:object,ltc:string,wow:string):PlatformSettledSources;
    previewAction(action:string,input32?:string):string;
    takeFundingBinding():object;
    registerWowWatch(capability:object):Promise<string>;
    discoverWowDeposits(capability:object):Promise<string>;
    admitObservedWowDeposit(capability:object,transaction:string):Promise<string>;
    publishCachedMsg4(capability:object,retry?:boolean):Promise<string>;
    releaseCachedMsg5(capability:object,retry?:boolean):Promise<string>;
    observeClaimAndPrepareWowSweep(capability:object):Promise<string>;
    dispatchPreparedRecovery(capability:object,kind:string,retry?:boolean):Promise<string>;
    close():Promise<unknown>;
    free():void;
  }
  export class PlatformHistoricalPrepared {
    static open(capability:object):Promise<PlatformHistoricalPrepared>;
    static inspectCreated(capability:object):boolean;
    metadata():string;
    close():Promise<unknown>;
    free():void;
  }
}
