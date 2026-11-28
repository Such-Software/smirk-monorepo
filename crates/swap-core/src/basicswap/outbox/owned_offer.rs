//! One own offer and one responder ACK in an explicit new Outbox format.
//! No migration, retry, publication or authoring reopen. Store durability is a contract.
use super::super::{
    envelope::{event_digest, Event},
    messages::CheckedConnect,
    protocol_vault_async::own_offer_admission::MakerApproval,
    MessageContext, MessageDraft, OfferPublication, WorkProgress,
};
use super::*;
#[cfg(feature = "basicswap-native-leader")]
use k256::elliptic_curve::sec1::ToSec1Point;
use k256::{schnorr, PublicKey};
use std::{
    pin::Pin,
    task::{Context, Poll},
};
/// Minted only after real retained-owner receive and the final owner guard.
#[cfg(feature = "basicswap-native-leader-recovery")]
pub(in crate::basicswap) struct AuthenticatedRecoveryMessage {
    metadata: crate::basicswap::envelope::EnvelopeMetadata,
    message: crate::basicswap::refund_messages::RefundMessage,
    checked_at: u64,
}
#[cfg(feature = "basicswap-native-leader-recovery")]
impl AuthenticatedRecoveryMessage {
    #[cfg(feature = "basicswap-owned-reverse")]
    pub(super) fn from_reverse(received:crate::basicswap::envelope::Authenticated<crate::basicswap::refund_messages::RefundMessage>,checked_at:u64)->Self {
        Self {metadata:received.metadata,message:received.payload,checked_at}
    }
    pub(in crate::basicswap) fn into_parts(
        self,
    ) -> (
        crate::basicswap::envelope::EnvelopeMetadata,
        crate::basicswap::refund_messages::RefundMessage,
        u64,
    ) {
        (self.metadata, self.message, self.checked_at)
    }
}
/// Routing metadata only. Complete proof and trade admission remain separate.
#[cfg(any(feature = "browser-funded-leader", all(test, feature = "basicswap-funded-leader")))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::basicswap) enum FollowerMessageKind { Bid, Split }
#[cfg(any(feature = "browser-funded-leader", all(test, feature = "basicswap-funded-leader")))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::basicswap) struct FollowerMessageMetadata {
    pub kind: FollowerMessageKind,
    pub message_id: [u8; 28],
    pub bid_id: [u8; 28],
    pub parent_id: [u8; 28],
    pub sequence: Option<u8>,
    pub valid_until: u64,
}
/// Private transport provenance, consumed by one encrypted leader draft.
#[cfg(feature = "basicswap-native-leader")]
pub(in crate::basicswap) struct DirectNostrLeaderAdmission {
    session: [u8; 32],
    transcript: [u8; 32],
    payload: [u8; 32],
    sender: [u8; 33],
    recipient: [u8; 33],
    signer: [u8; 32],
    sent: u64,
    deadline: u64,
}
#[cfg(feature = "basicswap-native-leader")]
impl DirectNostrLeaderAdmission {
    pub(in crate::basicswap) fn check_payload(&self, plaintext: &[u8], context: &MessageContext<'_>) -> Result<()> {
        if self.payload != digest(plaintext) || self.sender != public(context.sender)
            || self.recipient.as_slice() != context.recipient.to_sec1_point(true).as_bytes()
            || self.signer != xonly(context.event_signer) || self.sent != context.sent
            || self.sent >= self.deadline {
            return Err(Error("direct Nostr leader draft differs"));
        }
        Ok(())
    }
    pub(in crate::basicswap) fn deadline(&self) -> u64 { self.deadline }
    pub(in crate::basicswap) fn check_owner(&self, session: [u8; 32], transcript: [u8; 32], sent: u64, signer: [u8; 32], deadline: u64) -> Result<()> {
        if self.session != session || self.transcript != transcript || self.sent != sent
            || self.signer != signer || self.deadline != deadline {
            return Err(Error("direct Nostr leader owner differs"));
        }
        Ok(())
    }
}
#[cfg(feature = "basicswap-native-leader")]
fn direct_nostr_leader_payload(plaintext: &[u8], bid: [u8; 28]) -> Result<[u8; 32]> {
    use crate::basicswap::negotiation::NegotiationPayload;
    match NegotiationPayload::decode(plaintext)? {
        NegotiationPayload::Accept(v) if v.bid_id == bid => {}
        NegotiationPayload::Split(v) if v.bid_id == bid && v.subtype == 2 && (1..=4).contains(&v.sequence) => {}
        _ => return Err(Error("direct Nostr leader frame differs")),
    }
    Ok(digest(plaintext))
}
// The untagged forward variant preserves the exact existing approval encoding.
// Reverse has a mandatory distinct codec and a separate checkpoint AAD.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
enum OwnedApproval {
    Forward(MakerApproval),
    #[cfg(feature = "basicswap-owned-reverse")]
    Reverse(crate::basicswap::protocol_vault_async::reverse_admission::ReverseMakerApproval),
}
impl OwnedApproval {
    fn validate(&self) -> Result<()> { match self {
        Self::Forward(a) => a.validate(),
        #[cfg(feature = "basicswap-owned-reverse")]
        Self::Reverse(a) => a.validate(),
    }}
    fn commitment(&self) -> [u8;32] { match self {
        Self::Forward(a) => a.commitment(),
        #[cfg(feature = "basicswap-owned-reverse")]
        Self::Reverse(a) => a.commitment(),
    }}
    fn terms(&self) -> crate::basicswap::Offer { match self {
        Self::Forward(a) => a.terms(),
        #[cfg(feature = "basicswap-owned-reverse")]
        Self::Reverse(a) => a.terms(),
    }}
    fn deadline(&self) -> u64 { match self {
        Self::Forward(a) => a.deadline,
        #[cfg(feature = "basicswap-owned-reverse")]
        Self::Reverse(a) => a.deadline(),
    }}
    fn fees(&self) -> (u64,u64) { match self {
        Self::Forward(a) => (a.fee_from,a.fee_to),
        #[cfg(feature = "basicswap-owned-reverse")]
        Self::Reverse(a) => a.fees(),
    }}
    // The reverse feature adds a genuinely fallible origin branch to this shared contract.
    #[cfg_attr(not(feature="basicswap-owned-reverse"),allow(clippy::unnecessary_wraps))]
    fn forward(&self)->Result<&MakerApproval> { match self {
        Self::Forward(a)=>Ok(a),
        #[cfg(feature = "basicswap-owned-reverse")]
        Self::Reverse(_)=>Err(Error("forward maker approval required")),
    }}
    fn reverse(&self) -> bool { match self {
        Self::Forward(_) => false,
        #[cfg(feature = "basicswap-owned-reverse")]
        Self::Reverse(_) => true,
    }}
}
const HEADER: &[u8] = b"smirk-basicswap-outbox-own-offer-v2";
#[derive(Clone, Copy)]
pub(in crate::basicswap) struct OwnerObservation {
    pub scope: [u8; 32],
    pub approval: [u8; 32],
    pub generation: u64,
    pub now: u64,
    pub active: bool,
}
pub(in crate::basicswap) trait OwnerContext {
    fn observe(&self) -> Result<OwnerObservation>;
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Record {
    pub(super) id: [u8; 28],
    pub(super) event_id: [u8; 32],
    pub(super) event: Vec<u8>,
    pub(super) sent: u64,
    pub(super) expires: u64,
    pub(super) deadline: u64,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct OfferRecord {
    record: Record,
    messaging: Zeroizing<[u8; 32]>,
    route: Zeroizing<[u8; 32]>,
    discovery: Vec<u8>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct AckRecord {
    record: Record,
    route: Zeroizing<[u8; 32]>,
    request_event: [u8; 32],
    request_id: [u8; 28],
    taker: Vec<u8>,
    requested_key: [u8; 32],
    request_expires: u64,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct OwnedState {
    version: u8,
    scope: [u8; 32],
    generation: u64,
    clock: u64,
    approval: OwnedApproval,
    offer: Option<OfferRecord>,
    ack: Option<AckRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    initial_trade: Option<InitialTradeRecord>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct InitialTradeRecord {
    session: [u8; 32],
    deadline: u64,
}
pub(super) enum OwnerFormat {
    LegacyV1,
    OwnOfferV2(Box<OwnedState>),
}
// Constructors remain in this owner module. Projection fields contain public facts only.
pub(in crate::basicswap) struct CheckedOwnOffer {
    view: OfferView,
    approval: OwnedApproval,
    checked_at: u64,
    bytes: Vec<u8>,
}
pub(in crate::basicswap) struct OfferView {
    pub scope: [u8; 32],
    pub approval: [u8; 32],
    pub id: [u8; 28],
    pub event_id: [u8; 32],
    pub sender: [u8; 33],
    pub route: [u8; 32],
    pub discovery: [u8; 33],
    pub expires: u64,
    pub deadline: u64,
}
pub(in crate::basicswap) struct CommittedResponderConnection {
    view: AckView,
    bytes: Vec<u8>,
}
pub(in crate::basicswap) struct AckView {
    pub scope: [u8; 32],
    pub approval: [u8; 32],
    pub offer_id: [u8; 28],
    pub offer_event: [u8; 32],
    pub request_event: [u8; 32],
    pub request_id: [u8; 28],
    pub id: [u8; 28],
    pub event_id: [u8; 32],
    pub maker: [u8; 33],
    pub taker: [u8; 33],
    pub maker_route: [u8; 32],
    pub requested_key: [u8; 32],
    pub sent: u64,
    pub expires: u64,
    pub deadline: u64,
    pub checked_at: u64,
}
impl CheckedOwnOffer {
    pub(in crate::basicswap) fn view(&self) -> &OfferView {
        &self.view
    }
    // The reverse feature adds a genuinely fallible origin branch to this shared contract.
    #[cfg_attr(not(feature="basicswap-owned-reverse"),allow(clippy::unnecessary_wraps))]
    pub(in crate::basicswap) fn approval(&self) -> Result<&MakerApproval> {
        match &self.approval {
            OwnedApproval::Forward(a) => Ok(a),
            #[cfg(feature = "basicswap-owned-reverse")]
            OwnedApproval::Reverse(_) => Err(Error("forward maker approval required")),
        }
    }
    #[cfg(feature = "basicswap-owned-reverse")]
    pub(in crate::basicswap) fn reverse_approval(&self) -> Result<&crate::basicswap::protocol_vault_async::reverse_admission::ReverseMakerApproval> {
        match &self.approval {
            OwnedApproval::Reverse(a) => Ok(a),
            _ => Err(Error("reverse maker approval required")),
        }
    }
    pub(in crate::basicswap) fn checked_at(&self) -> u64 {
        self.checked_at
    }
    pub(in crate::basicswap) fn bytes(&self) -> &[u8] {
        &self.bytes
    }
}
impl CommittedResponderConnection {
    pub(in crate::basicswap) fn view(&self) -> &AckView {
        &self.view
    }
    pub(in crate::basicswap) fn bytes(&self) -> &[u8] {
        &self.bytes
    }
}
pub(in crate::basicswap) struct OwnedObservation {
    pub offer: Option<[u8; 32]>,
    pub ack: Option<[u8; 32]>,
    pub approval: [u8; 32],
    pub scope: [u8; 32],
}
fn aad(scope: &[u8; 32]) -> Vec<u8> {
    aad_kind(scope, false)
}
fn aad_kind(scope: &[u8;32], reverse: bool) -> Vec<u8> {
    let mut b = if reverse { b"smirk-basicswap-outbox-reverse-offer-v1".to_vec() } else { HEADER.to_vec() };
    b.extend_from_slice(scope);
    b
}
pub(in crate::basicswap) fn secret(rng: &mut impl CryptoRngCore) -> Result<SecretKey> {
    let mut raw = Zeroizing::new([0; 32]);
    for _ in 0..128 {
        rng.try_fill_bytes(raw.as_mut())
            .map_err(|_| Error("owned offer entropy unavailable"))?;
        if let Ok(k) = SecretKey::from_slice(raw.as_ref()) {
            return Ok(k);
        }
    }
    Err(Error("owned offer scalar draw exhausted"))
}
fn key(raw: &[u8; 32]) -> Result<SecretKey> {
    SecretKey::from_slice(raw).map_err(|_| Error("owned offer stored key invalid"))
}
pub(super) fn record(p: &PreparedEnvelope, sent: u64) -> Record {
    Record {
        id: *p.id(),
        event_id: *p.event_id(),
        event: p.as_bytes().to_vec(),
        sent,
        expires: p.expires(),
        deadline: p.valid_until(),
    }
}
pub(super) fn verify_record(r: &Record, route: [u8; 32], deadline: u64) -> Result<()> {
    if r.event.len() > MAX_EVENT_BYTES
        || r.event.is_empty()
        || r.sent >= r.deadline
        || r.deadline > deadline
        || r.expires < r.deadline
        || r.id[..8] != r.sent.to_be_bytes()
    {
        return Err(Error("owned offer record bounds differ"));
    }
    let e: Event =
        serde_json::from_slice(&r.event).map_err(|_| Error("owned event decoding failed"))?;
    let d = event_digest(&e)?;
    if e.kind != 4859
        || e.created_at < r.sent
        || e.created_at >= r.deadline
        || d != r.event_id
        || super::super::hex_array::<32>(&e.id)? != d
        || super::super::hex_array::<32>(&e.pubkey)? != route
    {
        return Err(Error("owned event canonical identity differs"));
    }
    use base64::Engine;
    let raw = base64::engine::general_purpose::STANDARD
        .decode(&e.content)
        .map_err(|_| Error("owned event content invalid"))?;
    if raw.len() < 108
        || raw[8..11] != [2, 1, 0]
        || u64::from_le_bytes(raw[11..19].try_into().expect("header")) != r.sent
        || r.sent.checked_add(u64::from(u32::from_le_bytes(
            raw[19..23].try_into().expect("header"),
        ))) != Some(r.expires)
        || ripemd::Ripemd160::digest(&raw[8..])[..] != r.id[8..]
    {
        return Err(Error("owned SMSG identity differs"));
    }
    let expirations = e
        .tags
        .iter()
        .filter(|t| t.first().is_some_and(|x| x == "expiration"))
        .collect::<Vec<_>>();
    if expirations.len() != 1
        || expirations[0].get(1).and_then(|x| x.parse::<u64>().ok()) != Some(r.expires)
    {
        return Err(Error("owned event expiration differs"));
    }
    let s = schnorr::Signature::try_from(super::super::hex_array::<64>(&e.sig)?.as_slice())
        .map_err(|_| Error("owned event signature invalid"))?;
    schnorr::VerifyingKey::from_bytes((&route).into())
        .map_err(|_| Error("owned route key invalid"))?
        .verify_raw(&d, &s)
        .map_err(|_| Error("owned event signature refused"))?;
    Ok(())
}
fn decode(raw: &[u8], protector: &[u8; 32], scope: &[u8; 32]) -> Result<OwnedState> {
    decode_kind(raw, protector, scope, false)
}
fn decode_kind(raw: &[u8], protector: &[u8;32], scope: &[u8;32], reverse: bool) -> Result<OwnedState> {
    let s: OwnedState =
        super::super::checkpoint::decode(raw, protector, &aad_kind(scope, reverse)).map_err(codec_error)?;
    validate_owned_state(&s,scope,reverse)?;
    Ok(s)
}
fn validate_owned_state(s:&OwnedState,scope:&[u8;32],reverse:bool)->Result<()> {
    s.approval.validate()?;
    if s.version != if reverse { 3 } else { 2 }
        || s.approval.reverse() != reverse
        || s.scope != *scope
        || s.generation == 0
        || s.clock >= s.approval.deadline()
        || s.ack.is_some() && s.offer.is_none()
        || s.initial_trade.as_ref().is_some_and(|p| p.session == [0; 32] || p.deadline != s.approval.deadline())
    {
        return Err(Error("owned state scope or lifetime differs"));
    }
    if let Some(o) = &s.offer {
        let m = key(&o.messaging)?;
        let r = key(&o.route)?;
        PublicKey::from_sec1_bytes(&o.discovery)
            .map_err(|_| Error("owned discovery key invalid"))?;
        if xonly(&m) == xonly(&r) || o.record.sent > s.clock {
            return Err(Error("owned offer key roles differ"));
        }
        verify_record(&o.record, xonly(&r), s.approval.deadline())?;
        if let Some(a) = &s.ack {
            let ar = key(&a.route)?;
            let _taker = PublicKey::from_sec1_bytes(&a.taker)
                .map_err(|_| Error("owned taker key invalid"))?;
            if public(&m).as_slice() == a.taker
                || xonly(&ar) == xonly(&m)
                || xonly(&ar) == xonly(&r)
                || xonly(&ar) == a.requested_key
                || a.request_event == [0; 32]
                || a.record.sent > s.clock
                || a.record.deadline > a.request_expires
            {
                return Err(Error("owned ACK associations differ"));
            }
            verify_record(&a.record, xonly(&ar), o.record.deadline)?;
        }
    }
    Ok(())
}
struct YieldOnce(bool);
impl Future for YieldOnce {
    type Output = ();
    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
        if self.0 {
            Poll::Ready(())
        } else {
            self.0 = true;
            cx.waker().wake_by_ref();
            Poll::Pending
        }
    }
}
impl<S: CheckpointStore> Outbox<S> {
    fn owned(&self) -> Result<&OwnedState> {
        match &self.owner_format {
            OwnerFormat::OwnOfferV2(s) => Ok(s),
            OwnerFormat::LegacyV1 => Err(Error("owned offer state required")),
        }
    }
    fn owned_mut(&mut self) -> Result<&mut OwnedState> {
        match &mut self.owner_format {
            OwnerFormat::OwnOfferV2(s) => Ok(s),
            OwnerFormat::LegacyV1 => Err(Error("owned offer state required")),
        }
    }
    fn guard_owned(&mut self, c: &impl OwnerContext) -> Result<u64> {
        self.guard_owned_policy(c, false)
    }
    fn guard_owned_policy(&mut self, c: &impl OwnerContext, trade: bool) -> Result<u64> {
        let o = c.observe()?;
        let previous = self.state.clock;
        let s = self.owned_mut()?;
        if o.now < previous
            || !o.active
            || o.scope != s.scope
            || o.approval != s.approval.commitment()
            || o.generation != s.generation
            || o.now < s.clock
            || o.now >= s.approval.deadline()
        {
            return Err(Error("owned offer live authority changed"));
        }
        if !trade && s.offer.as_ref().is_some_and(|x| o.now >= x.record.deadline) {
            return Err(Error("owned offer expired"));
        }
        if !trade && s.ack.as_ref().is_some_and(|x| o.now >= x.record.deadline) {
            return Err(Error("owned ACK expired"));
        }
        s.clock = o.now;
        self.state.clock = o.now;
        Ok(o.now)
    }
    fn begin_owned(&mut self, c: &impl OwnerContext) -> Result<u64> {
        if self.poisoned {
            return Err(Error("owned offer authoring poisoned"));
        }
        self.poisoned = true;
        self.guard_owned(c)
    }
    async fn persist_owned(
        &mut self,
        c: &impl OwnerContext,
        rng: &mut impl CryptoRngCore,
    ) -> Result<()> {
        self.guard_owned(c)?;
        let previous = self.store.load().await?;
        self.guard_owned(c)?;
        if previous.as_deref().map(digest) != self.revision {
            return Err(Error("owned offer checkpoint changed"));
        }
        let raw =
            super::super::checkpoint::encode(self.owned()?, &self.key, &aad_kind(&self.scope, self.owned()?.approval.reverse()), rng)
                .map_err(codec_error)?;
        self.store.replace(self.revision, &raw).await?;
        self.guard_owned(c)?;
        let actual = self
            .store
            .load()
            .await?
            .ok_or(Error("owned offer readback missing"))?;
        self.guard_owned(c)?;
        if actual != raw {
            return Err(Error("owned offer exact readback differs"));
        }
        let restored = decode_kind(&actual, &self.key, &self.scope, self.owned()?.approval.reverse())?;
        self.revision = Some(digest(&actual));
        self.owner_format = OwnerFormat::OwnOfferV2(Box::new(restored));
        self.guard_owned(c)?;
        Ok(())
    }
    pub(in crate::basicswap) async fn create_owned(
        store: S,
        protector: Zeroizing<[u8; 32]>,
        scope: [u8; 32],
        approval: MakerApproval,
        c: &impl OwnerContext,
        rng: &mut impl CryptoRngCore,
    ) -> Result<Self> {
        Self::create_owned_inner(store, protector, scope, OwnedApproval::Forward(approval), c, rng, None).await
    }
    #[cfg(feature = "basicswap-fenced-outbox")]
    pub(in crate::basicswap) async fn create_owned_trade(
        store: S, protector: Zeroizing<[u8; 32]>, scope: [u8; 32], approval: MakerApproval,
        c: &impl OwnerContext, rng: &mut impl CryptoRngCore,
        policy: crate::basicswap::protocol_vault_async::InitialTradePolicy,
    ) -> Result<Self> {
        let o = c.observe()?;
        if !policy.matches(scope, approval.commitment(), o.generation, approval.deadline) { return Err(Error("initial trade owner differs")); }
        Self::create_owned_inner(store, protector, scope, OwnedApproval::Forward(approval), c, rng,
            Some(InitialTradeRecord { session: policy.session(), deadline: policy.deadline() })).await
    }
    #[allow(clippy::too_many_arguments)]
    async fn create_owned_inner(
        mut store: S, protector: Zeroizing<[u8; 32]>, scope: [u8; 32], approval: OwnedApproval,
        c: &impl OwnerContext, rng: &mut impl CryptoRngCore,
        initial_trade: Option<InitialTradeRecord>,
    ) -> Result<Self> {
        approval.validate()?;
        let o = c.observe()?;

        if !o.active
            || scope == [0; 32]
            || o.scope != scope
            || o.approval != approval.commitment()
            || o.generation == 0
            || o.now >= approval.deadline()
        {
            return Err(Error("owned offer creation context differs"));
        }
        if store.load().await?.is_some() {
            return Err(Error("owned offer checkpoint already exists"));
        }
        let mut owner = Self {
            store,
            key: protector,
            scope,
            revision: None,
            state: State {
                clock: o.now,
                entries: Vec::new(),
            },
            poisoned: true,
            #[cfg(feature = "basicswap-native-follower")]
            protocol_pins: Vec::new(),
            owner_format: OwnerFormat::OwnOfferV2(Box::new(OwnedState {
                version: if approval.reverse() { 3 } else { 2 },
                scope,
                generation: o.generation,
                clock: o.now,
                approval,
                offer: None,
                ack: None,
                initial_trade,
            })),
        };
        owner.guard_owned(c)?;
        owner.persist_owned(c, rng).await?;
        owner.guard_owned(c)?;
        owner.poisoned = false;
        Ok(owner)
    }
    #[cfg(feature = "basicswap-owned-reverse")]
    pub(in crate::basicswap) async fn create_reverse_owned(
        store:S, protector:Zeroizing<[u8;32]>, scope:[u8;32],
        approval:crate::basicswap::protocol_vault_async::reverse_admission::ReverseMakerApproval,
        c:&impl OwnerContext, rng:&mut impl CryptoRngCore,
    )->Result<Self> {
        Self::create_owned_inner(store,protector,scope,OwnedApproval::Reverse(approval),c,rng,None).await
    }
    #[cfg(feature = "basicswap-owned-reverse")]
    pub(in crate::basicswap) async fn enqueue_reverse_owned_offer(&mut self,
        approval:&crate::basicswap::protocol_vault_async::reverse_admission::ReverseMakerApproval,
        discovery:&PublicKey,c:&impl OwnerContext,rng:&mut impl CryptoRngCore)->Result<CheckedOwnOffer> {
        self.enqueue_offer_inner(&OwnedApproval::Reverse(approval.clone()),discovery,c,rng).await
    }
    #[cfg(feature = "basicswap-owned-reverse")]
    pub(in crate::basicswap) async fn enqueue_reverse_owned_ack(&mut self,offer:&CheckedOwnOffer,request:&CheckedConnect,
        approval:&crate::basicswap::protocol_vault_async::reverse_admission::ReverseMakerApproval,
        c:&impl OwnerContext,rng:&mut impl CryptoRngCore)->Result<CommittedResponderConnection> {
        self.enqueue_ack_inner(offer,request,&OwnedApproval::Reverse(approval.clone()),c,rng).await
    }
    async fn finish_owned(
        &mut self,
        mut draft: MessageDraft,
        route: &SecretKey,
        c: &impl OwnerContext,
        rng: &mut impl CryptoRngCore,
    ) -> Result<PreparedEnvelope> {
        loop {
            self.guard_owned(c)?;
            if draft.advance_work(4096)? == WorkProgress::Ready {
                break;
            }
            YieldOnce(false).await;
            self.guard_owned(c)?;
        }
        draft.finish(route, self.guard_owned(c)?, rng)
    }
    pub(in crate::basicswap) async fn enqueue_owned_offer(
        &mut self,
        approval: &MakerApproval,
        discovery: &PublicKey,
        c: &impl OwnerContext,
        rng: &mut impl CryptoRngCore,
    ) -> Result<CheckedOwnOffer> {
        self.enqueue_offer_inner(&OwnedApproval::Forward(approval.clone()), discovery, c, rng).await
    }
    async fn enqueue_offer_inner(&mut self, approval: &OwnedApproval, discovery: &PublicKey,
        c: &impl OwnerContext, rng: &mut impl CryptoRngCore) -> Result<CheckedOwnOffer> {
        let sent = self.begin_owned(c)?;
        if &self.owned()?.approval != approval || self.owned()?.offer.is_some() {
            return Err(Error("owned offer approval changed or already used"));
        }
        let terms = approval.terms();
        let expires = sent
            .checked_add(terms.time_valid)
            .ok_or(Error("owned offer lifetime overflow"))?;
        if expires > approval.deadline() {
            return Err(Error("owned offer exceeds approval deadline"));
        }
        let m = secret(rng)?;
        let route = secret(rng)?;
        if xonly(&m) == xonly(&route) {
            return Err(Error("owned messaging route alias"));
        }
        let context = MessageContext {
            sender: &m,
            recipient: discovery,
            event_signer: &route,
            address_prefix: MAINNET_MESSAGING_ADDRESS_PREFIX,
            sent,
            ttl_seconds: u32::try_from(terms.time_valid.max(3600))
                .map_err(|_| Error("owned offer TTL overflow"))?,
        };
        let draft = super::super::prepare_offer(
            &OfferPublication {
                terms: &terms,
                fee_rate_from: approval.fees().0,
                fee_rate_to: approval.fees().1,
            },
            &context,
            rng,
        )?;
        let prepared = self.finish_owned(draft, &route, c, rng).await?;
        self.owned_mut()?.offer = Some(OfferRecord {
            record: record(&prepared, sent),
            messaging: Zeroizing::new(m.to_bytes().into()),
            route: Zeroizing::new(route.to_bytes().into()),
            discovery: discovery.to_sec1_bytes().to_vec(),
        });
        self.persist_owned(c, rng).await?;
        let checked_at = self.guard_owned(c)?;
        let s = self.owned()?;
        let o = s.offer.as_ref().ok_or(Error("owned offer missing"))?;
        let token = CheckedOwnOffer {
            view: OfferView {
                scope: s.scope,
                approval: s.approval.commitment(),
                id: o.record.id,
                event_id: o.record.event_id,
                sender: public(&key(&o.messaging)?),
                route: xonly(&key(&o.route)?),
                discovery: o
                    .discovery
                    .as_slice()
                    .try_into()
                    .map_err(|_| Error("owned discovery length"))?,
                expires: o.record.expires,
                deadline: o.record.deadline,
            },
            approval: s.approval.clone(),
            checked_at,
            bytes: o.record.event.clone(),
        };
        self.poisoned = false;
        Ok(token)
    }
    pub(in crate::basicswap) fn receive_owned_request(
        &mut self,
        bytes: &[u8],
        c: &impl OwnerContext,
    ) -> Result<CheckedConnect> {
        if self.poisoned {
            return Err(Error("owned offer authoring poisoned"));
        }
        let now = self.guard_owned(c).inspect_err(|_| self.poisoned = true)?;
        // Remote rejection does not revoke a live offer. Authority failures do,
        // including a revocation observed after parsing an invalid payload.
        let result = (|| {
            let s = self.owned()?;
            let o = s.offer.as_ref().ok_or(Error("owned offer missing"))?;
            let received = super::super::receive(bytes, &key(&o.messaging)?, now)?;
            let checked = checked_mainnet_connection(&received, now)?;
            let r = &checked.connection;
            if r.offer_id != o.record.id
                || r.recipient != public(&key(&o.messaging)?)
                || r.sender == r.recipient
                || r.requested_key.is_some()
                || checked.amounts
                    != Some((s.approval.terms().amount_from, s.approval.terms().amount_to))
            {
                return Err(Error("owned request does not match offer"));
            }
            Ok(checked)
        })();
        self.guard_owned(c).inspect_err(|_| self.poisoned = true)?;
        result
    }

    pub(in crate::basicswap) async fn enqueue_owned_ack(
        &mut self,
        offer: &CheckedOwnOffer,
        request: &CheckedConnect,
        approval: &MakerApproval,
        c: &impl OwnerContext,
        rng: &mut impl CryptoRngCore,
    ) -> Result<CommittedResponderConnection> {
        self.enqueue_ack_inner(offer, request, &OwnedApproval::Forward(approval.clone()), c, rng).await
    }
    async fn enqueue_ack_inner(&mut self, offer: &CheckedOwnOffer, request: &CheckedConnect,
        approval: &OwnedApproval, c: &impl OwnerContext, rng: &mut impl CryptoRngCore) -> Result<CommittedResponderConnection> {
        let sent = self.begin_owned(c)?;
        let s = self.owned()?;
        let o = s.offer.as_ref().ok_or(Error("owned offer missing"))?;
        let r = &request.connection;
        if s.ack.is_some()
            || approval != &s.approval
            || approval != &offer.approval
            || offer.view.scope != s.scope
            || offer.view.event_id != o.record.event_id
            || offer.bytes != o.record.event
            || r.offer_id != o.record.id
            || r.recipient != offer.view.sender
            || r.sender == r.recipient
            || r.requested_key.is_some()
            || request.amounts != Some((approval.terms().amount_from, approval.terms().amount_to))
            || r.sent > sent
            || sent < offer.checked_at
            || sent >= r.expires
        {
            return Err(Error("owned responder request differs"));
        }
        let m = key(&o.messaging)?;
        let offer_route = xonly(&key(&o.route)?);
        let route = secret(rng)?;
        if xonly(&route) == xonly(&m)
            || xonly(&route) == offer_route
            || xonly(&route) == r.route_key
        {
            return Err(Error("owned responder route alias"));
        }
        let recipient = PublicKey::from_sec1_bytes(&r.sender)
            .map_err(|_| Error("owned request sender invalid"))?;
        let context = MessageContext {
            sender: &m,
            recipient: &recipient,
            event_signer: &route,
            address_prefix: MAINNET_MESSAGING_ADDRESS_PREFIX,
            sent,
            ttl_seconds: 3600,
        };
        let mut draft = super::super::prepare_ack(r, &context, rng)?;
        draft.valid_until = draft
            .valid_until
            .min(o.record.deadline)
            .min(approval.deadline());
        let prepared = self.finish_owned(draft, &route, c, rng).await?;
        self.owned_mut()?.ack = Some(AckRecord {
            record: record(&prepared, sent),
            route: Zeroizing::new(route.to_bytes().into()),
            request_event: request.event_id,
            request_id: request.id,
            taker: r.sender.to_vec(),
            requested_key: r.route_key,
            request_expires: r.expires,
        });
        self.persist_owned(c, rng).await?;
        let checked_at = self.guard_owned(c)?;
        let s = self.owned()?;
        let o = s.offer.as_ref().ok_or(Error("owned offer missing"))?;
        let a = s.ack.as_ref().ok_or(Error("owned ACK missing"))?;
        let token = CommittedResponderConnection {
            view: AckView {
                scope: s.scope,
                approval: s.approval.commitment(),
                offer_id: o.record.id,
                offer_event: o.record.event_id,
                request_event: a.request_event,
                request_id: a.request_id,
                id: a.record.id,
                event_id: a.record.event_id,
                maker: public(&key(&o.messaging)?),
                taker: a
                    .taker
                    .as_slice()
                    .try_into()
                    .map_err(|_| Error("owned taker length"))?,
                maker_route: xonly(&key(&a.route)?),
                requested_key: a.requested_key,
                sent: a.record.sent,
                expires: a.record.expires,
                deadline: a.record.deadline,
                checked_at,
            },
            bytes: a.record.event.clone(),
        };
        self.poisoned = false;
        Ok(token)
    }
    pub(in crate::basicswap) async fn observe_owned(
        mut store: S,
        protector: &[u8; 32],
        scope: &[u8; 32],
    ) -> Result<OwnedObservation> {
        let raw = store
            .load()
            .await?
            .ok_or(Error("owned checkpoint missing"))?;
        let s = decode(&raw, protector, scope)?;
        Ok(OwnedObservation {
            offer: s.offer.as_ref().map(|x| x.record.event_id),
            ack: s.ack.as_ref().map(|x| x.record.event_id),
            scope: s.scope,
            approval: s.approval.commitment(),
        })
    }
}
#[cfg(any(test, feature = "basicswap-own-offer-fixtures"))]
pub(in crate::basicswap) mod tests;

#[cfg(feature = "basicswap-native-leader")]
mod leader_owner {
    use super::super::super::{
        negotiation::{self, AuthenticatedNegotiation, Direction, ExpectedContext, ProofAssembly},
        protocol_vault_async::{
            leader_admission::AdmittedLeaderBid,
            leader_materializer::{self, LeaderProtocolMessaging, ReservedLeaderEnvelope},
            own_offer_admission::FrozenResponderRoute,
        },
        verification::{self, VerifiedNegotiatedDleag},
    };
    use super::*;
    use std::rc::Rc;
    struct SharedContext<C>(Rc<C>);
    impl<C: OwnerContext> OwnerContext for SharedContext<C> {
        fn observe(&self) -> Result<OwnerObservation> {
            self.0.observe()
        }
    }
    pub(in crate::basicswap) struct OwnedResponderMessaging<S: CheckpointStore, C: OwnerContext> {
        owner: Outbox<S>,
        context: SharedContext<C>,
        route: FrozenResponderRoute,
        parent: Option<AuthenticatedNegotiation>,
        assembly: Option<ProofAssembly>,
        received: bool,
        verified: Option<VerifiedNegotiatedDleag>,
    }
    impl<S: CheckpointStore, C: OwnerContext> Drop for OwnedResponderMessaging<S, C> {
        fn drop(&mut self) {
            self.owner.poisoned = true;
        }
    }
    impl<S: CheckpointStore, C: OwnerContext> OwnedResponderMessaging<S, C> {
        pub(in crate::basicswap) fn initial_trade_cutoff(&self) -> Option<u64> {
            self.owner.owned().ok()?.initial_trade.as_ref().map(|p| p.deadline)
        }
        pub(in crate::basicswap) fn route(&self) -> &FrozenResponderRoute {
            &self.route
        }
        fn guard(&mut self) -> Result<u64> {
            if self.owner.poisoned {
                return Err(Error("responder owner poisoned"));
            }
            self.owner
                .guard_owned(&self.context)
                .inspect_err(|_| self.owner.poisoned = true)
        }
        fn context(&self, bid: [u8; 28]) -> Result<ExpectedContext> {
            let terms = self.owner.owned()?.approval.terms();
            Ok(ExpectedContext {
                scope: self.route.transcript,
                direction: Direction::from_offer_ids(terms.coin_from, terms.coin_to)?,
                offer_id: self.route.offer_id,
                bid_id: bid,
                expected_sender: self.route.taker,
                expected_recipient: self.route.maker,
                expected_route_signer: self.route.taker_route,
                deadline: self.route.deadline,
            })
        }
        fn receive(&mut self, bytes: &[u8]) -> Result<AuthenticatedNegotiation> {
            let now = self.guard()?;
            let result = (|| {
                let o = self
                    .owner
                    .owned()?
                    .offer
                    .as_ref()
                    .ok_or(Error("owned offer missing"))?;
                negotiation::receive_negotiation(bytes, &key(&o.messaging)?, now)
            })();
            self.guard()?;
            result
        }
        /// Authenticate one frame without retaining a parent, chunk, assembly or proof.
        #[cfg(any(feature = "browser-funded-leader", all(test, feature = "basicswap-funded-leader")))]
        pub(in crate::basicswap) fn inspect_follower_message(&mut self, bytes: &[u8]) -> Result<Option<FollowerMessageMetadata>> {
            self.guard()?;
            let result = (|| {
                if self.received || self.parent.is_some() || self.assembly.is_some() || self.verified.is_some()
                    || bytes.is_empty() || bytes.len() > MAX_EVENT_BYTES {
                    return Err(Error("follower message bounds or phase differ"));
                }
                let received = self.receive(bytes)?;
                let now = self.guard()?;
                let message_id = *received.id();
                let (kind, bid_id, parent_id, sequence, semantic_until) = match received.payload() {
                    negotiation::NegotiationPayload::Bid(bid) => (
                        FollowerMessageKind::Bid, message_id, message_id, None,
                        received.sent().checked_add(bid.time_valid).ok_or(Error("follower message deadline overflow"))?,
                    ),
                    negotiation::NegotiationPayload::Split(split) => {
                        if split.subtype != 1 || split.bid_id != split.parent_id || !(1..=4).contains(&split.sequence) {
                            return Err(Error("follower split routing differs"));
                        }
                        let sequence = u8::try_from(split.sequence).map_err(|_| Error("follower split sequence differs"))?;
                        if split.dleag.len() != negotiation::CHUNK_LENGTHS[usize::from(sequence) - 1] {
                            return Err(Error("follower split size differs"));
                        }
                        // The parent's semantic/proof lifetime is unknown until complete admission.
                        (FollowerMessageKind::Split, split.bid_id, split.parent_id, Some(sequence), u64::MAX)
                    }
                    _ => return Err(Error("follower Bid or Split required")),
                };
                let expected = self.context(bid_id)?;
                received.check_binding(&expected, now)?;
                let valid_until = expected.deadline.min(received.expires()).min(semantic_until);
                Ok(FollowerMessageMetadata { kind, message_id, bid_id, parent_id, sequence, valid_until })
            })();
            let now = self.guard()?;
            Ok(result.ok().filter(|metadata| now < metadata.valid_until))
        }
        /// Authenticate a complete candidate without consuming retained follower state.
        #[cfg(any(feature = "browser-funded-leader", all(test, feature = "basicswap-funded-leader")))]
        pub(in crate::basicswap) fn inspect_follower_candidate(
            &mut self,
            bid: &[u8],
            splits: &[Vec<u8>],
        ) -> Result<Option<u64>> {
            self.guard()?;
            let result = (|| {
                if self.received || self.parent.is_some() || self.assembly.is_some()
                    || self.verified.is_some() || bid.is_empty() || bid.len() > MAX_EVENT_BYTES
                    || splits.len() != 4
                    || splits.iter().any(|part| part.is_empty() || part.len() > MAX_EVENT_BYTES)
                {
                    return Err(Error("follower candidate bounds or phase differ"));
                }
                let parent = self.receive(bid)?;
                let now = self.guard()?;
                let expected = self.context(*parent.id())?;
                parent.check_binding(&expected, now)?;
                if !matches!(parent.payload(), negotiation::NegotiationPayload::Bid(_)) {
                    return Err(Error("ordinary follower Bid required"));
                }
                let mut assembly = ProofAssembly::new(expected, &parent, now)?;
                for part in splits {
                    let received = self.receive(part)?;
                    assembly.push(&received, self.guard()?)?;
                }
                let proof = verification::verify_negotiated_dleag(&mut assembly, &parent, self.guard()?)?;
                let now = self.guard()?;
                let (_, valid_until) = crate::basicswap::protocol_vault_async::leader_admission::inspect_peer_candidate_for_preview(
                    &self.route, self.owner.owned()?.approval.forward()?, &parent, &proof, now,
                )?;
                Ok(valid_until)
            })();
            let now = self.guard()?;
            Ok(result.ok().filter(|until| *until > now))
        }
        pub(in crate::basicswap) fn receive_follower_bid(&mut self, bytes: &[u8]) -> Result<()> {
            let received = self.receive(bytes)?;
            let now = self.guard()?;
            if self.received {
                return Err(Error("follower parent already retained"));
            }
            let expected = self.context(*received.id())?;
            received.check_binding(&expected, now)?;
            if !matches!(received.payload(), negotiation::NegotiationPayload::Bid(_)) {
                return Err(Error("ordinary follower Bid required"));
            }
            let assembly = ProofAssembly::new(expected, &received, now)?;
            self.guard()?;
            self.parent = Some(received);
            self.assembly = Some(assembly);
            self.received = true;
            Ok(())
        }
        pub(in crate::basicswap) fn accept_follower_split(&mut self, bytes: &[u8]) -> Result<()> {
            let received = self.receive(bytes)?;
            let now = self.guard()?;
            let result = self
                .assembly
                .as_mut()
                .ok_or(Error("follower parent missing"))?
                .push(&received, now);
            self.guard()?;
            result
        }
        pub(in crate::basicswap) fn verified_follower(
            &mut self,
        ) -> Result<(AuthenticatedNegotiation, VerifiedNegotiatedDleag)> {
            let now = self.guard()?;
            let result = verification::verify_negotiated_dleag(
                self.assembly
                    .as_mut()
                    .ok_or(Error("follower assembly missing"))?,
                self.parent
                    .as_ref()
                    .ok_or(Error("follower parent missing"))?,
                now,
            );
            self.guard()?;
            let proof = result?;
            let parent = self.parent.take().ok_or(Error("follower parent missing"))?;
            self.assembly = None;
            self.verified = Some(proof.clone());
            Ok((parent, proof))
        }
        pub(in crate::basicswap) fn bind(
            self,
            a: &AdmittedLeaderBid,
        ) -> Result<BoundOwnedResponderMessaging<S, C>> {
            self.bind_policy(a, false)
        }
        pub(in crate::basicswap) fn bind_initial_trade(self, a: &AdmittedLeaderBid) -> Result<BoundOwnedResponderMessaging<S, C>> {
            self.bind_policy(a, true)
        }
        fn bind_policy(mut self, a: &AdmittedLeaderBid, trade: bool) -> Result<BoundOwnedResponderMessaging<S, C>> {
            let now = self.guard()?;
            let p = &a.public;
            let s = &a.session;
            let proof = self
                .verified
                .as_ref()
                .ok_or(Error("verified follower receipt missing"))?;
            if proof.binding().parent_id != p.bid_id
                || proof.proof_sha256() != &p.peer_proof
                || proof.signing_public_key().as_slice() != p.kaf
                || proof.encryption_public_key().as_slice() != p.peer_p
                || proof.spend_public_key() != &p.peer_q
                || p.checked_at < proof.checked_at()
                || p.admission_valid_until.unwrap_or(p.deadline) > proof.valid_until()
            {
                return Err(Error("verified follower receipt differs"));
            }
            if !self.received
                || self.parent.is_some()
                || self.assembly.is_some()
                || p.owner_scope != self.route.scope
                || p.offer_event != self.route.offer_event
                || p.request_event != self.route.request_event
                || p.ack_event != self.route.ack_event
                || p.transcript != self.route.transcript
                || p.maker.commitment() != self.route.approval
                || s.offer_id != self.route.offer_id
                || s.leader_messaging != self.route.maker
                || s.follower_messaging != self.route.taker
                || s.leader_route != self.route.maker_route
                || s.follower_route != self.route.taker_route
                || now < p.checked_at
                || (!trade && s.deadline > self.route.deadline)
                || (trade && (self.initial_trade_cutoff() != Some(s.deadline)
                    || p.admission_valid_until.is_none_or(|until| until > self.route.deadline || now >= until)))
            {
                return Err(Error("leader owner admission differs"));
            }
            Ok(BoundOwnedResponderMessaging {
                owner: self,
                session: s.digest(),
                deadline: s.deadline,
                trade,
            })
        }
    }
    impl<S: CheckpointStore> Outbox<S> {
        pub(in crate::basicswap) async fn pin_owned_responder<C: OwnerContext>(
            mut self,
            route: FrozenResponderRoute,
            context: Rc<C>,
        ) -> Result<OwnedResponderMessaging<S, C>> {
            let context = SharedContext(context);
            if self.owned()?.approval.reverse() { return Err(Error("forward responder origin required")); }
            let now = self.begin_owned(&context)?;
            let raw = self.store.load().await?;
            self.guard_owned(&context)?;
            let raw = raw.ok_or(Error("responder checkpoint missing"))?;
            if Some(digest(&raw)) != self.revision {
                return Err(Error("responder checkpoint changed"));
            }
            let decoded = decode(&raw, &self.key, &self.scope)?;
            let o = decoded.offer.as_ref().ok_or(Error("owned offer missing"))?;
            let a = decoded.ack.as_ref().ok_or(Error("owned ACK missing"))?;
            if route.scope != self.scope
                || route.approval != decoded.approval.commitment()
                || route.offer_id != o.record.id
                || route.offer_event != o.record.event_id
                || route.request_event != a.request_event
                || route.ack_event != a.record.event_id
                || route.maker != public(&key(&o.messaging)?)
                || route.taker.as_slice() != a.taker
                || route.maker_route != xonly(&key(&a.route)?)
                || route.taker_route != a.requested_key
                || route.deadline != a.record.deadline
                || now < route.checked_at
            {
                return Err(Error("responder pin associations differ"));
            }
            self.guard_owned(&context)?;
            self.poisoned = false;
            Ok(OwnedResponderMessaging {
                owner: self,
                context,
                route,
                parent: None,
                assembly: None,
                received: false,
                verified: None,
            })
        }
    }
    pub(in crate::basicswap) struct BoundOwnedResponderMessaging<
        S: CheckpointStore,
        C: OwnerContext,
    > {
        owner: OwnedResponderMessaging<S, C>,
        session: [u8; 32],
        deadline: u64,
        trade: bool,
    }
    impl<S: CheckpointStore, C: OwnerContext> BoundOwnedResponderMessaging<S, C> {
        fn direct_nostr_admission(&self, payload: &ReservedLeaderEnvelope, context: &MessageContext<'_>) -> Result<DirectNostrLeaderAdmission> {
            let state = self.owner.owner.owned()?;
            state.approval.validate()?;
            let route = &self.owner.route;
            let offer = state.offer.as_ref().ok_or(Error("owned offer missing"))?;
            let ack = state.ack.as_ref().ok_or(Error("owned ACK missing"))?;
            if state.approval.commitment() != route.approval || state.scope != route.scope
                || offer.record.id != route.offer_id || offer.record.event_id != route.offer_event
                || ack.record.event_id != route.ack_event || ack.request_event != route.request_event
                || public(context.sender) != route.maker
                || context.recipient.to_sec1_point(true).as_bytes() != route.taker
                || xonly(context.event_signer) != route.maker_route {
                return Err(Error("direct Nostr leader route differs"));
            }
            let encoded = payload.encode()?;
            let bid = self.owner.verified.as_ref().ok_or(Error("verified follower missing"))?.binding().parent_id;
            let payload_digest = direct_nostr_leader_payload(&encoded, bid)?;
            Ok(DirectNostrLeaderAdmission {
                session: self.session, transcript: route.transcript, payload: payload_digest,
                sender: route.maker, recipient: route.taker, signer: route.maker_route,
                sent: payload.sent(), deadline: self.deadline,
            })
        }
    }
    impl<S: CheckpointStore, C: OwnerContext> leader_materializer::sealed::Sealed
        for BoundOwnedResponderMessaging<S, C>
    {
    }
    impl<S: CheckpointStore, C: OwnerContext> LeaderProtocolMessaging
        for BoundOwnedResponderMessaging<S, C>
    {
        #[cfg(feature = "basicswap-native-leader-recovery")]
        fn receive_recovery(
            &mut self,
            session: [u8; 32],
            bytes: &[u8],
        ) -> Result<AuthenticatedRecoveryMessage> {
            let now = LeaderProtocolMessaging::guard(self, session)?;
            let result = (|| {
                let state = self.owner.owner.owned()?;
                let offer = state.offer.as_ref().ok_or(Error("owned offer missing"))?;
                let recipient = key(&offer.messaging)?;
                let received = crate::basicswap::envelope::receive_with(
                    bytes,
                    &recipient,
                    now,
                    crate::basicswap::refund_messages::RefundMessage::decode,
                )?;
                let bid = self
                    .owner
                    .verified
                    .as_ref()
                    .ok_or(Error("verified follower missing"))?
                    .binding()
                    .parent_id;
                let route = &self.owner.route;
                if received.metadata.sender != route.taker
                    || received.metadata.recipient != route.maker
                    || received.metadata.route_signer != route.taker_route
                    || received.payload.bid != bid
                    || received.metadata.sent > now
                    || received.metadata.sent >= self.deadline
                {
                    return Err(Error("MSG3 retained leader route or Bid differs"));
                }
                Ok(received)
            })();
            let checked_at = LeaderProtocolMessaging::guard(self, session)?;
            let received = result?;
            Ok(AuthenticatedRecoveryMessage {
                metadata: received.metadata,
                message: received.payload,
                checked_at,
            })
        }
        #[cfg(feature = "basicswap-native-refund")]
        fn receive_refund(
            &mut self,
            session: [u8; 32],
            bytes: &[u8],
        ) -> Result<crate::basicswap::refund_messages::RefundMessage> {
            let now = LeaderProtocolMessaging::guard(self, session)?;
            let result = (|| {
                let state = self.owner.owner.owned()?;
                let offer = state.offer.as_ref().ok_or(Error("owned offer missing"))?;
                let recipient = key(&offer.messaging)?;
                let received = crate::basicswap::envelope::receive_with(
                    bytes,
                    &recipient,
                    now,
                    crate::basicswap::refund_messages::RefundMessage::decode,
                )?;
                let bid = self
                    .owner
                    .verified
                    .as_ref()
                    .ok_or(Error("verified follower missing"))?
                    .binding()
                    .parent_id;
                let route = &self.owner.route;
                if received.metadata.sender != route.taker
                    || received.metadata.recipient != route.maker
                    || received.metadata.route_signer != route.taker_route
                    || received.payload.bid != bid
                    || received.metadata.sent > now
                    || received.metadata.sent >= self.deadline
                {
                    return Err(Error("MSG3 retained leader route or Bid differs"));
                }
                Ok(received.payload)
            })();
            LeaderProtocolMessaging::guard(self, session)?;
            result
        }
        #[cfg(feature = "basicswap-native-refund-fixtures")]
        fn original_bid_fixture(
            &mut self,
            session: [u8; 32],
            bytes: &[u8],
        ) -> Result<crate::basicswap::negotiation::AuthenticatedNegotiation> {
            let now = LeaderProtocolMessaging::guard(self, session)?;
            let result = (|| {
                let state = self.owner.owner.owned()?;
                let offer = state.offer.as_ref().ok_or(Error("owned offer missing"))?;
                let recipient = key(&offer.messaging)?;
                let received =
                    crate::basicswap::negotiation::receive_negotiation(bytes, &recipient, now)?;
                let receipt = self
                    .owner
                    .verified
                    .as_ref()
                    .ok_or(Error("verified follower missing"))?;
                received.check_binding(&receipt.binding().context, now)?;
                if received.id() != &receipt.binding().parent_id
                    || !matches!(
                        received.payload(),
                        crate::basicswap::negotiation::NegotiationPayload::Bid(_)
                    )
                {
                    return Err(Error("fixed original Bid differs"));
                }
                Ok(received)
            })();
            LeaderProtocolMessaging::guard(self, session)?;
            result
        }
        #[cfg(feature = "basicswap-native-lock-spend")]
        fn prepare_lock_spend(
            &mut self,
            payload:&crate::basicswap::protocol_vault_async::leader_lock_spend::ReservedLockSpendEnvelope<'_>,
            rng: &mut dyn CryptoRngCore,
        ) -> Result<MessageDraft> {
            let now = LeaderProtocolMessaging::guard(self, payload.session())?;
            if now < payload.sent()
                || now >= payload.expires()
                || now >= payload.deadline()
                || payload.sent().checked_add(u64::from(crate::basicswap::protocol_vault_async::leader_lock_spend::ACTIVE_MESSAGE_TTL_SECONDS)) != Some(payload.expires())
            {
                return Err(Error("private MSG4 time differs"));
            }
            let s = self.owner.owner.owned()?;
            let o = s.offer.as_ref().ok_or(Error("owned offer missing"))?;
            let a = s.ack.as_ref().ok_or(Error("owned ACK missing"))?;
            let messaging = key(&o.messaging)?;
            let route = key(&a.route)?;
            let recipient = PublicKey::from_sec1_bytes(&a.taker)
                .map_err(|_| Error("owned taker key invalid"))?;
            let context = MessageContext {
                sender: &messaging,
                event_signer: &route,
                recipient: &recipient,
                address_prefix: MAINNET_MESSAGING_ADDRESS_PREFIX,
                sent: payload.sent(),
                ttl_seconds: crate::basicswap::protocol_vault_async::leader_lock_spend::ACTIVE_MESSAGE_TTL_SECONDS,
            };
            let mut draft = crate::basicswap::outbound::encrypt_lock_spend(
                payload,
                &context,
                &mut leader_materializer::BorrowedRng(rng),
            )?;
            draft.valid_until = draft
                .valid_until
                .min(payload.expires())
                .min(payload.deadline())
                .min(self.deadline);
            let now = LeaderProtocolMessaging::guard(self, payload.session())?;
            if now >= payload.expires() || now >= payload.deadline() {
                return Err(Error("private MSG4 expired"));
            }
            Ok(draft)
        }
        #[cfg(feature = "basicswap-funded-leader")]
        fn prepare_release(
            &mut self,
            payload:&crate::basicswap::protocol_vault_async::leader_settlement::ReservedReleaseEnvelope<'_>,
            rng: &mut dyn CryptoRngCore,
        ) -> Result<MessageDraft> {
            let now = LeaderProtocolMessaging::guard(self, payload.session())?;
            if now < payload.sent()
                || now >= payload.expires()
                || now >= payload.deadline()
                || payload.sent().checked_add(u64::from(crate::basicswap::protocol_vault_async::leader_lock_spend::ACTIVE_MESSAGE_TTL_SECONDS)) != Some(payload.expires())
            {
                return Err(Error("private MSG5 time differs"));
            }
            let s = self.owner.owner.owned()?;
            let o = s.offer.as_ref().ok_or(Error("owned offer missing"))?;
            let a = s.ack.as_ref().ok_or(Error("owned ACK missing"))?;
            let messaging = key(&o.messaging)?;
            let route = key(&a.route)?;
            let recipient = PublicKey::from_sec1_bytes(&a.taker)
                .map_err(|_| Error("owned taker key invalid"))?;
            let context = MessageContext {
                sender: &messaging,
                event_signer: &route,
                recipient: &recipient,
                address_prefix: MAINNET_MESSAGING_ADDRESS_PREFIX,
                sent: payload.sent(),
                ttl_seconds: crate::basicswap::protocol_vault_async::leader_lock_spend::ACTIVE_MESSAGE_TTL_SECONDS,
            };
            let mut draft = crate::basicswap::outbound::encrypt_release(
                payload,
                &context,
                &mut leader_materializer::BorrowedRng(rng),
            )?;
            draft.valid_until = draft
                .valid_until
                .min(payload.expires())
                .min(payload.deadline())
                .min(self.deadline);
            let now = LeaderProtocolMessaging::guard(self, payload.session())?;
            if now >= payload.expires() || now >= payload.deadline() {
                return Err(Error("private MSG5 expired"));
            }
            Ok(draft)
        }
        #[cfg(all(test,feature="basicswap-funded-leader"))]
        fn prepare_stock_release_fixture(&mut self,payload:&leader_materializer::ReleaseFixture,rng:&mut dyn CryptoRngCore)->Result<MessageDraft>{
            let now=LeaderProtocolMessaging::guard(self,payload.session())?;
            if now<payload.sent() || now>=payload.deadline(){return Err(Error("fixed MSG5 fixture time differs"));}
            let state=self.owner.owner.owned()?;let offer=state.offer.as_ref().ok_or(Error("owned offer missing"))?;let ack=state.ack.as_ref().ok_or(Error("owned ACK missing"))?;
            let messaging=key(&offer.messaging)?;let route=key(&ack.route)?;
            let recipient=PublicKey::from_sec1_bytes(&ack.taker).map_err(|_|Error("owned taker key invalid"))?;
            let recipient=if payload.other_recipient {messaging.public_key()} else {recipient};
            let context=MessageContext{sender:&messaging,event_signer:&route,recipient:&recipient,address_prefix:MAINNET_MESSAGING_ADDRESS_PREFIX,sent:payload.sent(),ttl_seconds:172_800};
            let mut draft=crate::basicswap::outbound::encrypt(&payload.encode()?,&context,&mut leader_materializer::BorrowedRng(rng))?;
            draft.valid_until=draft.valid_until.min(payload.deadline()).min(self.deadline);
            LeaderProtocolMessaging::guard(self,payload.session())?;Ok(draft)
        }
        // The stock peer fixture retains its existing wire lifetime in either producer profile.
        #[cfg(all(test, feature = "basicswap-native-lock-spend"))]
        fn prepare_stock_lock_spend_fixture(
            &mut self,
            payload: &crate::basicswap::protocol_vault_async::leader_lock_spend::ReservedLockSpendEnvelope<'_>,
            rng: &mut dyn CryptoRngCore,
        ) -> Result<MessageDraft> {
            let now = LeaderProtocolMessaging::guard(self, payload.session())?;
            if now < payload.sent()
                || now >= payload.deadline()
                || payload.sent().checked_add(u64::from(crate::basicswap::protocol_vault_async::leader_lock_spend::ACTIVE_MESSAGE_TTL_SECONDS)) != Some(payload.expires())
            {
                return Err(Error("fixed MSG4 fixture time differs"));
            }
            let state = self.owner.owner.owned()?;
            let offer = state.offer.as_ref().ok_or(Error("owned offer missing"))?;
            let ack = state.ack.as_ref().ok_or(Error("owned ACK missing"))?;
            let messaging = key(&offer.messaging)?;
            let route = key(&ack.route)?;
            let recipient = PublicKey::from_sec1_bytes(&ack.taker)
                .map_err(|_| Error("owned taker key invalid"))?;
            let context = MessageContext {
                sender: &messaging,
                event_signer: &route,
                recipient: &recipient,
                address_prefix: MAINNET_MESSAGING_ADDRESS_PREFIX,
                sent: payload.sent(),
                ttl_seconds: 172_800,
            };
            let mut draft = crate::basicswap::outbound::encrypt_lock_spend(
                payload,
                &context,
                &mut leader_materializer::BorrowedRng(rng),
            )?;
            draft.valid_until = draft.valid_until.min(payload.deadline()).min(self.deadline);
            if LeaderProtocolMessaging::guard(self, payload.session())? >= payload.deadline() {
                return Err(Error("fixed MSG4 fixture expired"));
            }
            Ok(draft)
        }
        fn guard(&mut self, session: [u8; 32]) -> Result<u64> {
            let now = if self.trade {
                if self.owner.owner.poisoned || self.owner.initial_trade_cutoff() != Some(self.deadline) {
                    return Err(Error("initial trade owner differs"));
                }
                self.owner.owner.guard_owned_policy(&self.owner.context, true)
                    .inspect_err(|_| self.owner.owner.poisoned = true)?
            } else { self.owner.guard()? };
            if session != self.session || now >= self.deadline {
                self.owner.owner.poisoned = true;
                return Err(Error("bound leader messaging expired or differs"));
            }
            Ok(now)
        }
        fn prepare(
            &mut self,
            payload: &ReservedLeaderEnvelope,
            now: u64,
            rng: &mut dyn CryptoRngCore,
        ) -> Result<MessageDraft> {
            let current = LeaderProtocolMessaging::guard(self, payload.session())?;
            if payload.sent() > now || payload.sent() > current || payload.sent() >= self.deadline {
                return Err(Error("leader reserved timestamp differs"));
            }
            let s = self.owner.owner.owned()?;
            let o = s.offer.as_ref().ok_or(Error("owned offer missing"))?;
            let a = s.ack.as_ref().ok_or(Error("owned ACK missing"))?;
            let messaging = key(&o.messaging)?;
            let route = key(&a.route)?;
            let recipient = PublicKey::from_sec1_bytes(&a.taker)
                .map_err(|_| Error("owned taker key invalid"))?;
            let context = MessageContext {
                sender: &messaging,
                event_signer: &route,
                recipient: &recipient,
                address_prefix: MAINNET_MESSAGING_ADDRESS_PREFIX,
                sent: payload.sent(),
                ttl_seconds: 3600,
            };
            let admission = self.direct_nostr_admission(payload, &context)?;
            let encoded = payload.encode()?;
            let mut draft = super::super::super::outbound::encrypt_direct_nostr_leader_protocol(
                &encoded,
                &context,
                admission,
                &mut leader_materializer::BorrowedRng(rng),
            )?;
            draft.valid_until = draft.valid_until.min(self.deadline);
            LeaderProtocolMessaging::guard(self, payload.session())?;
            Ok(draft)
        }
        fn finish(
            &mut self,
            session: [u8; 32],
            draft: MessageDraft,
            now: u64,
            rng: &mut dyn CryptoRngCore,
        ) -> Result<PreparedEnvelope> {
            let current = LeaderProtocolMessaging::guard(self, session)?;
            let a = self
                .owner
                .owner
                .owned()?
                .ack
                .as_ref()
                .ok_or(Error("owned ACK missing"))?;
            let route = key(&a.route)?;
            draft.check_direct_nostr_owner(self.session, self.owner.route.transcript, self.deadline)?;
            let result = draft.finish(
                &route,
                now.max(current),
                &mut leader_materializer::BorrowedRng(rng),
            );
            LeaderProtocolMessaging::guard(self, session)?;
            result
        }
    }
}

#[cfg(any(
    all(
        test,
        feature = "basicswap-native-leader",
        feature = "basicswap-native-follower"
    ),
    feature = "basicswap-native-leader-fixtures",
    feature = "basicswap-owned-messaging"
))]
pub(in crate::basicswap) use leader_owner::OwnedResponderMessaging;

#[cfg(feature = "basicswap-owned-reverse")]
pub(in crate::basicswap) mod reverse;
