//! One own offer and one responder ACK in an explicit new Outbox format.
//! No migration, retry, publication or authoring reopen. Store durability is a contract.
use super::super::{
    envelope::{event_digest, Event},
    messages::CheckedConnect,
    protocol_vault_async::own_offer_admission::MakerApproval,
    MessageContext, MessageDraft, OfferPublication, WorkProgress,
};
use super::*;
use k256::{schnorr, PublicKey};
use std::{
    pin::Pin,
    task::{Context, Poll},
};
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
    id: [u8; 28],
    event_id: [u8; 32],
    event: Vec<u8>,
    sent: u64,
    expires: u64,
    deadline: u64,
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
    approval: MakerApproval,
    offer: Option<OfferRecord>,
    ack: Option<AckRecord>,
}
pub(super) enum OwnerFormat {
    LegacyV1,
    OwnOfferV2(Box<OwnedState>),
}
// Constructors remain in this owner module. Projection fields contain public facts only.
pub(in crate::basicswap) struct CheckedOwnOffer {
    view: OfferView,
    approval: MakerApproval,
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
    pub deadline: u64,
    pub checked_at: u64,
}
impl CheckedOwnOffer {
    pub(in crate::basicswap) fn view(&self) -> &OfferView {
        &self.view
    }
    pub(in crate::basicswap) fn approval(&self) -> &MakerApproval {
        &self.approval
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
    let mut b = HEADER.to_vec();
    b.extend_from_slice(scope);
    b
}
fn secret(rng: &mut impl CryptoRngCore) -> Result<SecretKey> {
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
fn record(p: &PreparedEnvelope, sent: u64) -> Record {
    Record {
        id: *p.id(),
        event_id: *p.event_id(),
        event: p.as_bytes().to_vec(),
        sent,
        expires: p.expires(),
        deadline: p.valid_until(),
    }
}
fn verify_record(r: &Record, route: [u8; 32], deadline: u64) -> Result<()> {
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
    schnorr::VerifyingKey::from_bytes(&route)
        .map_err(|_| Error("owned route key invalid"))?
        .verify_raw(&d, &s)
        .map_err(|_| Error("owned event signature refused"))?;
    Ok(())
}
fn decode(raw: &[u8], protector: &[u8; 32], scope: &[u8; 32]) -> Result<OwnedState> {
    let s: OwnedState =
        super::super::checkpoint::decode(raw, protector, &aad(scope)).map_err(codec_error)?;
    s.approval.validate()?;
    if s.version != 2
        || s.scope != *scope
        || s.generation == 0
        || s.clock >= s.approval.deadline
        || s.ack.is_some() && s.offer.is_none()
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
        verify_record(&o.record, xonly(&r), s.approval.deadline)?;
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
    Ok(s)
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
        let o = c.observe()?;
        let previous = self.state.clock;
        let s = self.owned_mut()?;
        if o.now < previous
            || !o.active
            || o.scope != s.scope
            || o.approval != s.approval.commitment()
            || o.generation != s.generation
            || o.now < s.clock
            || o.now >= s.approval.deadline
        {
            return Err(Error("owned offer live authority changed"));
        }
        if s.offer.as_ref().is_some_and(|x| o.now >= x.record.deadline) {
            return Err(Error("owned offer expired"));
        }
        if s.ack.as_ref().is_some_and(|x| o.now >= x.record.deadline) {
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
            super::super::checkpoint::encode(self.owned()?, &self.key, &aad(&self.scope), rng)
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
        let restored = decode(&actual, &self.key, &self.scope)?;
        self.revision = Some(digest(&actual));
        self.owner_format = OwnerFormat::OwnOfferV2(Box::new(restored));
        self.guard_owned(c)?;
        Ok(())
    }
    pub(in crate::basicswap) async fn create_owned(
        mut store: S,
        protector: Zeroizing<[u8; 32]>,
        scope: [u8; 32],
        approval: MakerApproval,
        c: &impl OwnerContext,
        rng: &mut impl CryptoRngCore,
    ) -> Result<Self> {
        approval.validate()?;
        let o = c.observe()?;
        if !o.active
            || scope == [0; 32]
            || o.scope != scope
            || o.approval != approval.commitment()
            || o.generation == 0
            || o.now >= approval.deadline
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
                version: 2,
                scope,
                generation: o.generation,
                clock: o.now,
                approval,
                offer: None,
                ack: None,
            })),
        };
        owner.guard_owned(c)?;
        owner.persist_owned(c, rng).await?;
        owner.guard_owned(c)?;
        owner.poisoned = false;
        Ok(owner)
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
        let sent = self.begin_owned(c)?;
        if &self.owned()?.approval != approval || self.owned()?.offer.is_some() {
            return Err(Error("owned offer approval changed or already used"));
        }
        let terms = approval.terms();
        let expires = sent
            .checked_add(terms.time_valid)
            .ok_or(Error("owned offer lifetime overflow"))?;
        if expires > approval.deadline {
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
            address_prefix: 118,
            sent,
            ttl_seconds: u32::try_from(terms.time_valid.max(3600))
                .map_err(|_| Error("owned offer TTL overflow"))?,
        };
        let draft = super::super::prepare_offer(
            &OfferPublication {
                terms: &terms,
                fee_rate_from: approval.fee_from,
                fee_rate_to: approval.fee_to,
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
            let checked = CheckedConnect::from_received(&received, 118, now)?;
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
        let sent = self.begin_owned(c)?;
        let s = self.owned()?;
        let o = s.offer.as_ref().ok_or(Error("owned offer missing"))?;
        let r = &request.connection;
        if s.ack.is_some()
            || approval != &s.approval
            || approval != offer.approval()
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
            address_prefix: 118,
            sent,
            ttl_seconds: 3600,
        };
        let mut draft = super::super::prepare_ack(r, &context, rng)?;
        draft.valid_until = draft
            .valid_until
            .min(o.record.deadline)
            .min(approval.deadline);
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
