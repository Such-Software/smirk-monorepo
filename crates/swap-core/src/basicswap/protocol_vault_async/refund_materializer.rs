//! A single durable Started precedes both signatures and the exact encrypted MSG3.
use super::super::{negotiation::ProofAssembly, WorkProgress};
use super::*;
use refund_admission::{FollowerRefundApproval, RefundHostContext};
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredRefundEnvelope {
    pub(super) id: [u8; 28],
    pub(super) event_id: [u8; 32],
    pub(super) bytes: Vec<u8>,
    pub(super) sent: u64,
    pub(super) expires: u64,
    pub(super) valid_until: u64,
    pub(super) payload_digest: [u8; 32],
}
pub(super) struct CommittedRefund {
    pub(super) envelope: StoredRefundEnvelope,
    pub(super) operation: [u8; 32],
    pub(super) intent: [u8; 32],
}
pub(in crate::basicswap) struct ReservedRefundEnvelope {
    session: [u8; 32],
    sent: u64,
    deadline: u64,
    message: super::super::refund_messages::RefundMessage,
}
impl ReservedRefundEnvelope {
    pub(in crate::basicswap) fn session(&self) -> [u8; 32] {
        self.session
    }
    pub(in crate::basicswap) fn sent(&self) -> u64 {
        self.sent
    }
    pub(in crate::basicswap) fn deadline(&self) -> u64 {
        self.deadline
    }
    pub(in crate::basicswap) fn encode(&self) -> super::super::Result<Zeroizing<Vec<u8>>> {
        self.message.encode()
    }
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
pub(super) async fn admit<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
    approval: FollowerRefundApproval,
    host: Rc<dyn RefundHostContext>,
    frames: Vec<Vec<u8>>,
) -> Result<PublicResult> {
    load_current(a, e).await?;
    let now = a.guard(e)?;
    if frames.len() != 5
        || frames
            .iter()
            .any(|x| x.is_empty() || x.len() > super::super::MAX_EVENT_BYTES)
    {
        return Err(Failure::Identity);
    }
    let generation = e.generation;
    let v = e.v2_mut()?;
    let expected = refund_admission::expected(v)?;
    let snap = host.observe_refund()?;
    if !snap.active
        || snap.session != v.admission.session.digest()
        || snap.outbox_scope != v.admission.route.scope
        || snap.connection != v.admission.route.connection
        || snap.generation != generation
        || snap.approval != approval.commitment()
        || snap.now < now
        || snap.now >= expected.deadline
    {
        return Err(Failure::Identity);
    }
    let parent = v
        .messaging
        .receive_refund_parent(v.admission.session.digest(), &frames[0], snap.now)
        .map_err(Failure::Protocol)?;
    let mut assembly =
        ProofAssembly::new(expected, &parent, snap.now).map_err(Failure::Protocol)?;
    for frame in &frames[1..] {
        let now = a.guard(e)?.max(snap.now);
        let v = e.v2_mut()?;
        let part = v
            .messaging
            .receive_refund_parent(v.admission.session.digest(), frame, now)
            .map_err(Failure::Protocol)?;
        assembly.push(&part, now).map_err(Failure::Protocol)?;
    }
    let now = a.guard(e)?.max(snap.now);
    let proof = super::super::verification::verify_negotiated_dleag(&mut assembly, &parent, now)
        .map_err(Failure::Protocol)?;
    let v = e.v2_mut()?;
    let bound = refund_admission::BoundRefund::new(v, &approval, parent, proof, frames, now)?;
    let previous = e.revision.ok_or(Failure::Revision)?;
    // The replacement is synchronous and cannot yield with the temporary flavor.
    // Any error poisons the operation; no legacy operation can acquire this engine.
    let StateEngine::ProtocolV2(original) =
        std::mem::replace(&mut e.flavor, StateEngine::LegacyAsyncV1)
    else {
        return Err(Failure::Identity);
    };
    e.flavor = StateEngine::FollowerRefundV4(Box::new(state_refund_bundle::upgrade(
        original, bound, previous, host,
    )?));
    persist(a, e).await?;
    Ok(PublicResult::RefundReserved)
}
pub(super) async fn materialize<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
) -> Result<PublicResult> {
    load_current(a, e).await?;
    a.guard(e)?;
    let v = e.v4_mut()?;
    if v.state.stage != state_refund_bundle::Stage::Reserved {
        return Err(Failure::Reserved);
    }
    v.state.stage = state_refund_bundle::Stage::Started;
    persist(a, e).await?;
    a.guard(e)?;
    let started = e.v4_mut()?.state.start()?;
    let (plain, adaptor) = super::super::otves_arithmetic::produce_refund_bundle(started)
        .map_err(Failure::Protocol)?;
    let now = a.guard(e)?;
    let session = e.session.digest();
    let v = e.v4_mut()?;
    let message = super::super::refund_messages::RefundMessage {
        bid: v.state.bound.bid,
        adaptor,
        plain,
    };
    let payload = ReservedRefundEnvelope {
        session,
        sent: now,
        deadline: v.state.bound.deadline,
        message,
    };
    let payload_digest = hash(&payload.encode().map_err(Failure::Protocol)?);
    let StateEngine::FollowerRefundV4(v) = &mut e.flavor else {
        return Err(Failure::Identity);
    };
    let mut draft = v
        .original
        .messaging
        .prepare_refund(&payload, now, &mut e.rng)
        .map_err(Failure::Protocol)?;
    loop {
        a.guard(e)?;
        if draft.advance_work(4096).map_err(Failure::Protocol)? == WorkProgress::Ready {
            break;
        }
        YieldOnce(false).await;
        a.guard(e)?;
    }
    let now = a.guard(e)?;
    let StateEngine::FollowerRefundV4(v) = &mut e.flavor else {
        return Err(Failure::Identity);
    };
    let prepared = v
        .original
        .messaging
        .finish(session, draft, now, &mut e.rng)
        .map_err(Failure::Protocol)?;
    v.state.plain = payload.message.plain;
    v.state.adaptor = Zeroizing::new(payload.message.adaptor.to_vec());
    v.state.envelope = Some(StoredRefundEnvelope {
        id: *prepared.id(),
        event_id: *prepared.event_id(),
        bytes: prepared.as_bytes().to_vec(),
        sent: payload.sent,
        expires: prepared.expires(),
        valid_until: prepared.valid_until(),
        payload_digest,
    });
    v.state.stage = state_refund_bundle::Stage::Committed;
    persist(a, e).await?;
    a.guard(e)?;
    let s = &e.v4_mut()?.state;
    let out = s.envelope.as_ref().ok_or(Failure::Identity)?;
    Ok(PublicResult::RefundCommitted(CommittedRefund {
        envelope: StoredRefundEnvelope {
            id: out.id,
            event_id: out.event_id,
            bytes: out.bytes.clone(),
            sent: out.sent,
            expires: out.expires,
            valid_until: out.valid_until,
            payload_digest: out.payload_digest,
        },
        operation: s.operation,
        intent: s.intent,
    }))
}
pub(super) fn validate_stored(
    e: &StoredRefundEnvelope,
    s: &state_refund_bundle::State,
    session: &ImmutableSession,
) -> Result<()> {
    let payload = super::super::refund_messages::RefundMessage {
        bid: s.bound.bid,
        adaptor: s
            .adaptor
            .as_slice()
            .try_into()
            .map_err(|_| Failure::Identity)?,
        plain: Zeroizing::new(s.plain.to_vec()),
    };
    if e.payload_digest != hash(&payload.encode().map_err(Failure::Protocol)?)
        || e.bytes.is_empty()
        || e.bytes.len() > super::super::MAX_EVENT_BYTES
        || e.sent < s.bound.checked_at
        || e.sent >= s.bound.deadline
        || e.valid_until > s.bound.deadline
        || e.valid_until <= e.sent
        || e.expires != e.sent.checked_add(3600).ok_or(Failure::Clock)?
        || e.id[..8] != e.sent.to_be_bytes()
        || e.id == s.bound.bid
        || e.id == s.bound.accept
    {
        return Err(Failure::Identity);
    }
    let event: super::super::envelope::Event =
        serde_json::from_slice(&e.bytes).map_err(|_| Failure::Encoding)?;
    if super::super::envelope::event_digest(&event).map_err(Failure::Protocol)? != e.event_id
        || super::super::hex_array::<32>(&event.id).map_err(Failure::Protocol)? != e.event_id
        || super::super::hex_array::<32>(&event.pubkey).map_err(Failure::Protocol)?
            != session.follower_route
        || event.created_at < e.sent
        || event.created_at >= e.valid_until
        || event.kind != 4859
        || !event
            .tags
            .iter()
            .any(|t| t.len() >= 2 && t[0] == "t" && t[1] == "bsx")
    {
        return Err(Failure::Identity);
    }
    let key = k256::schnorr::VerifyingKey::from_bytes((&session.follower_route).into())
        .map_err(|_| Failure::Identity)?;
    let signature = super::super::hex_array::<64>(&event.sig).map_err(Failure::Protocol)?;
    key.verify_raw(
        &e.event_id,
        &k256::schnorr::Signature::try_from(signature.as_slice()).map_err(|_| Failure::Identity)?,
    )
    .map_err(|_| Failure::Identity)?;
    let expirations: Vec<_> = event
        .tags
        .iter()
        .filter(|t| t.first().is_some_and(|v| v == "expiration"))
        .collect();
    if expirations.len() != 1
        || expirations[0].get(1).and_then(|v| v.parse::<u64>().ok()) != Some(e.expires)
    {
        return Err(Failure::Identity);
    }
    Ok(())
}

#[cfg(any(feature = "basicswap-native-lock-spend", feature = "basicswap-owned-follower"))]
struct CheckedLockSpend {
    metadata: super::super::envelope::EnvelopeMetadata,
    #[cfg(feature = "basicswap-owned-follower")]
    claim: Vec<u8>,
    #[cfg(feature = "basicswap-owned-follower")]
    compact: Zeroizing<Vec<u8>>,
    #[cfg(feature = "basicswap-owned-follower")]
    lock: Vec<u8>,
    #[cfg(feature = "basicswap-owned-follower")]
    refund_spend: Vec<u8>,
}
#[cfg(any(feature = "basicswap-native-lock-spend", feature = "basicswap-owned-follower"))]
fn check_lock_spend(v: &mut state_refund_bundle::V4Engine, frame: &[u8], now: u64) -> Result<CheckedLockSpend> {
        use super::super::negotiation::NegotiationPayload;
        if v.state.stage != state_refund_bundle::Stage::Committed
            || frame.is_empty()
            || frame.len() > super::super::MAX_EVENT_BYTES
        {
            return Err(Failure::Identity);
        }
        let session = &v.original.admission.session;
        let received = v
            .original
            .messaging
            .receive_lock_spend(session.digest(), frame, now)
            .map_err(Failure::Protocol)?;
        let b = &v.state.bound;
        let m = &received.metadata;
        if m.sender != session.leader_messaging
            || m.recipient != session.follower_messaging
            || m.route_signer != session.leader_route
            || received.payload.bid != b.bid
            || m.sent < v.state.envelope.as_ref().ok_or(Failure::Identity)?.sent
            || m.sent > now
            || now >= m.expires
            || m.sent >= b.deadline
            || now >= b.deadline
            || !incoming_lock_spend_lifetime(m.sent, m.expires)
        {
            return Err(Failure::Identity);
        }
        let accept = v
            .original
            .messaging
            .receive_refund_parent(session.digest(), &b.encrypted_accept[0], now)
            .map_err(Failure::Protocol)?;
        if *accept.id() != b.accept {
            return Err(Failure::Identity);
        }
        let NegotiationPayload::Accept(p) = accept.payload() else {
            return Err(Failure::Identity);
        };
        verify_claim(&v.state,&v.original.admission,&p.lock_tx,&p.refund_spend_tx,&received.payload.claim)?;
        plain_refund::verify_compact(&b.kal, &received.payload.compact)?;
        Ok(CheckedLockSpend { metadata: *m,
            #[cfg(feature = "basicswap-owned-follower")] claim: received.payload.claim,
            #[cfg(feature = "basicswap-owned-follower")] compact: received.payload.compact,
            #[cfg(feature = "basicswap-owned-follower")] lock: p.lock_tx.to_vec(),
            #[cfg(feature = "basicswap-owned-follower")] refund_spend: p.refund_spend_tx.to_vec(),
        })
}
#[cfg(feature = "basicswap-native-lock-spend")]
pub(super) async fn observe_lock_spend<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(a: &Authority<S,C,R>, e: &mut Engine<R>, frame: Vec<u8>) -> Result<PublicResult> {
    load_current(a,e).await?;
    let now=a.guard(e)?;
    let result=e.v4_mut().and_then(|v| check_lock_spend(v, &frame, now));
    let after=a.guard(e)?;
    Ok(PublicResult::LockSpendObserved(match result {
        Ok(checked) if after < checked.metadata.expires => Some(checked.metadata.id),
        Ok(_) => return Err(Failure::Clock),
        Err(_) => None,
    }))
}
#[cfg(any(feature = "basicswap-native-lock-spend", feature = "basicswap-owned-follower"))]
fn incoming_lock_spend_lifetime(sent: u64, expires: u64) -> bool {
    expires
        .checked_sub(sent)
        .is_some_and(|ttl| (3600..=super::super::MAX_OFFER_SECONDS).contains(&ttl))
}

#[cfg(all(test, feature = "basicswap-native-lock-spend"))]
mod tests {
    use super::incoming_lock_spend_lifetime;

    #[test]
    fn incoming_lock_spend_lifetime_rejects_underflow() {
        for (sent, expires) in [(1, 0), (172_800, 172_799), (u64::MAX, 0)] {
            assert!(!incoming_lock_spend_lifetime(sent, expires));
        }
    }

    #[test]
    fn incoming_lock_spend_lifetime_preserves_policy_under_translation() {
        for (ttl, allowed) in [
            (0, false),
            (3599, false),
            (3600, true),
            (172_800, true),
            (172_801, false),
        ] {
            for sent in [0, 200, u64::MAX - ttl] {
                let expires = sent.checked_add(ttl).unwrap();
                assert_eq!(incoming_lock_spend_lifetime(sent, expires), allowed);
            }
        }
        assert!(!incoming_lock_spend_lifetime(0, u64::MAX));
    }
}

#[cfg(feature="basicswap-owned-follower")]
pub(super) struct InspectedAccept {
    pub(super) digest:[u8;32],pub(super) graph:[u8;32],pub(super) valid_until:u64,
    pub(super) approval:FollowerRefundApproval,
}
/// Full original-peer admission without checkpoint/RNG access or an operation reservation.
#[cfg(feature="basicswap-owned-follower")]
pub(super) fn inspect_candidate(v:&mut state_v2::V2Engine,original:&super::super::ReceivedMessage,
    frames:&[Vec<u8>],approval_id:[u8;32],deadline:u64,now:u64)->Result<InspectedAccept>{
    if frames.len()!=5 || frames.iter().any(|f|f.is_empty() || f.len()>super::super::MAX_EVENT_BYTES){return Err(Failure::Identity);}
    let expected=refund_admission::expected(v)?;let session=v.admission.session.digest();
    let parent=v.messaging.receive_refund_parent(session,&frames[0],now).map_err(Failure::Protocol)?;
    let mut assembly=ProofAssembly::new(expected,&parent,now).map_err(Failure::Protocol)?;
    for wire in &frames[1..]{let part=v.messaging.receive_refund_parent(session,wire,now).map_err(Failure::Protocol)?;
        assembly.push(&part,now).map_err(Failure::Protocol)?;}
    let proof=super::super::verification::verify_negotiated_dleag(&mut assembly,&parent,now).map_err(Failure::Protocol)?;
    let approval=FollowerRefundApproval::from_authenticated_accept(v,original,&parent,approval_id,deadline,now)?;
    let bound=refund_admission::BoundRefund::new(v,&approval,parent,proof,frames.to_vec(),now)?;
    Ok(InspectedAccept{digest:candidate_digest(session,frames)?,graph:bound.graph,valid_until:bound.deadline,approval})
}

#[cfg(feature="basicswap-owned-follower")]
pub(super) fn candidate_digest(session:[u8;32],frames:&[Vec<u8>])->Result<[u8;32]>{
    if frames.len()!=5 || frames.iter().any(|f|f.is_empty() || f.len()>super::super::MAX_EVENT_BYTES){return Err(Failure::Identity);}
    let mut h=Sha256::new();h.update(b"Smirk/native-follower/accept-candidate/v1\0");h.update(session);
    for frame in frames{h.update(u64::try_from(frame.len()).map_err(|_|Failure::Encoding)?.to_be_bytes());h.update(frame);}
    Ok(h.finalize().into())
}

#[cfg(any(feature = "basicswap-native-lock-spend", feature = "basicswap-owned-follower"))]
pub(super) fn verify_claim(state:&state_refund_bundle::State,original:&admission::AdmittedPreBid,lock_bytes:&[u8],refund_spend_bytes:&[u8],claim:&[u8])->Result<()> {
    use super::super::ltc_graph::{CsvDelay,Destination,FeeRate,Graph,SuppliedLockTransaction,Terms};
    let b=&state.bound;
        let lock = SuppliedLockTransaction::decode(lock_bytes).map_err(Failure::Protocol)?;
        let refund_spend: bitcoin::Transaction =
            bitcoin::consensus::deserialize(refund_spend_bytes).map_err(|_| Failure::Identity)?;
        if refund_spend.output.len() != 1 {
            return Err(Failure::Identity);
        }
        let script = refund_spend.output[0].script_pubkey.as_bytes();
        if script.len() != 22 || script[..2] != [0, 20] {
            return Err(Failure::Identity);
        }
        let delay = CsvDelay::seconds(
            u32::try_from(original.terms.lock_value).map_err(|_| Failure::Identity)?,
        )
        .map_err(Failure::Protocol)?;
        let terms = Terms::new(
            b.kal.as_slice().try_into().map_err(|_| Failure::Identity)?,
            state
                .own
                .public
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            original.terms.amount_from,
            delay,
            delay,
            FeeRate::sat_per_kvb(b.fee_from).map_err(Failure::Protocol)?,
            Destination::p2wpkh(script[2..].try_into().map_err(|_| Failure::Identity)?),
            Destination::p2wpkh(original.destination),
        )
        .map_err(Failure::Protocol)?;
        let graph = Graph::build(&lock, &terms).map_err(Failure::Protocol)?;
        if super::super::otves_statement::graph_digest(&lock, &terms, &graph)
            .map_err(Failure::Protocol)?
            != b.graph
            || bitcoin::consensus::serialize(&graph.claim) != claim
            || bitcoin::consensus::serialize(&graph.refund_spend) != refund_spend_bytes
        {
            return Err(Failure::Identity);
        }
    Ok(())
}

/// A verified incoming continuation, never a producer or funding capability.
#[cfg(feature = "basicswap-owned-follower")]
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredLockSpend {
    pub(super) version: u8,
    pub(super) source_v4: [u8; 32],
    pub(super) parent_record: String,
    pub(super) source_revision: u64,
    pub(super) session: [u8; 32],
    pub(super) operation: [u8; 32],
    pub(super) intent: [u8; 32],
    pub(super) graph: [u8; 32],
    pub(super) bid: [u8; 28],
    pub(super) accept: [u8; 28],
    pub(super) msg3: [u8; 28],
    pub(super) msg3_event: [u8; 32],
    pub(super) id: [u8; 28],
    pub(super) event: [u8; 32],
    pub(super) frame: Vec<u8>,
    pub(super) lock: Vec<u8>,
    pub(super) refund_spend: Vec<u8>,
    pub(super) claim: Vec<u8>,
    pub(super) compact: Zeroizing<Vec<u8>>,
    pub(super) sent: u64,
    pub(super) expires: u64,
    pub(super) valid_until: u64,
    pub(super) binding: [u8; 32],
}
#[cfg(feature = "basicswap-owned-follower")]
#[derive(Clone, PartialEq, Eq)]
pub(super) struct LockSpendProjection {
    pub(super) session: [u8; 32],
    pub(super) graph: [u8; 32],
    pub(super) bid: [u8; 28],
    pub(super) accept: [u8; 28],
    pub(super) msg3: [u8; 28],
    pub(super) id: [u8; 28],
    pub(super) event: [u8; 32],
    pub(super) frame_digest: [u8; 32],
    pub(super) receipt_digest: [u8; 32],
    pub(super) valid_until: u64,
}
#[cfg(feature = "basicswap-owned-follower")]
impl StoredLockSpend {
    fn validate_event(&self,state:&state_refund_bundle::State,session:&ImmutableSession)->Result<()> {
        validate_outer_msg4(&self.frame,StoredEventReference{id:self.id,event:self.event,sent:self.sent,expires:self.expires,valid_until:self.valid_until},state,session)
    }
    fn digest(&self) -> Result<[u8; 32]> {
        let mut copy = self.clone();
        copy.binding = [0; 32];
        let bytes = Zeroizing::new(serde_json::to_vec(&copy).map_err(|_| Failure::Encoding)?);
        let mut h = Sha256::new();
        h.update(b"Smirk/native-follower/verified-msg4-receipt/v1\0");
        h.update(bytes.as_slice());
        Ok(h.finalize().into())
    }
    pub(super) fn validate(&self, state: &state_refund_bundle::State, original: &admission::AdmittedPreBid) -> Result<()> {
        let parent = state.envelope.as_ref().ok_or(Failure::Identity)?;
        if self.version != 1 || self.source_v4 == [0;32]
            || self.source_revision.checked_add(super::follower_claim::revision_offset(state)) != Some(state.revision)
            || state.stage != state_refund_bundle::Stage::Committed
            || self.session != original.session.digest() || self.operation != state.operation
            || self.intent != state.intent || self.graph != state.bound.graph
            || self.bid != state.bound.bid || self.accept != state.bound.accept
            || self.msg3 != parent.id || self.msg3_event != parent.event_id
            || self.id == [0;28] || self.event == [0;32]
            || self.frame.is_empty() || self.frame.len() > super::super::MAX_EVENT_BYTES
            || self.lock.is_empty() || self.lock.len() > 32768
            || self.refund_spend.is_empty() || self.refund_spend.len() > 32768
            || self.claim.is_empty() || self.claim.len() > 32768 || self.compact.len() != 64
            || self.sent < parent.sent || self.sent >= self.valid_until
            || self.valid_until != self.expires.min(state.bound.deadline).min(parent.valid_until).min(original.session.deadline)
            || !incoming_lock_spend_lifetime(self.sent,self.expires)
            || self.binding != self.digest()? {
            return Err(Failure::Identity);
        }
        self.validate_event(state,&original.session)?;
        verify_claim(state, original, &self.lock, &self.refund_spend, &self.claim)?;
        plain_refund::verify_compact(&state.bound.kal, &self.compact)
    }
    pub(super) fn validate_transcript(&self,original:&admission::AdmittedPreBid,messaging:&dyn materializer::ProtocolMessaging)->Result<()>{
        // A fixed historical validation instant, not observed receipt time or current authority.
        if self.sent>=self.valid_until || self.valid_until>self.expires{return Err(Failure::Identity);}
        let incoming=messaging.verify_stored_lock_spend(original,&self.frame,self.valid_until.checked_sub(1).ok_or(Failure::Clock)?).map_err(Failure::Protocol)?;
        let md=incoming.metadata;let session=&original.session;
        if md.id!=self.id || md.event_id!=self.event || md.sent!=self.sent || md.expires!=self.expires
            || md.sender!=session.leader_messaging || md.recipient!=session.follower_messaging || md.route_signer!=session.leader_route
            || incoming.payload.bid!=self.bid || incoming.payload.claim!=self.claim || incoming.payload.compact!=self.compact {return Err(Failure::Identity);}
        Ok(())
    }
    pub(super) fn validate_parent(&self,state:&state_refund_bundle::State,protector:&[u8;32],original:&admission::AdmittedPreBid)->Result<()> {
        use base64::Engine;
        if self.parent_record.is_empty() || self.parent_record.len()>checkpoint::MAX_CHECKPOINT_BYTES {return Err(Failure::Encoding);}
        let bytes=base64::engine::general_purpose::STANDARD.decode(&self.parent_record).map_err(|_|Failure::Encoding)?;
        if hash(&bytes)!=self.source_v4 || base64::engine::general_purpose::STANDARD.encode(&bytes)!=self.parent_record {return Err(Failure::Identity);}
        let parent=state_refund_bundle::decode_parent(&bounded(bytes)?,protector,original)?;
        if self.source_revision!=parent.revision {return Err(Failure::Revision);}
        state_refund_bundle::same_parent(state,&parent)
    }
    fn projection(&self) -> LockSpendProjection {
        LockSpendProjection { session:self.session,graph:self.graph,bid:self.bid,accept:self.accept,msg3:self.msg3,id:self.id,event:self.event,frame_digest:hash(&self.frame),receipt_digest:self.binding,valid_until:self.valid_until }
    }
}
#[cfg(feature = "basicswap-owned-follower")]
pub(super) fn inspect_lock_spend(v: &mut state_refund_bundle::V4Engine, frame: &[u8], now: u64) -> Result<u64> {
    if let Some(saved) = &v.state.lock_spend {
        saved.validate(&v.state,&v.original.admission)?;
        if frame != saved.frame || now >= saved.valid_until { return Err(Failure::Identity); }
        return Ok(saved.valid_until);
    }
    let checked = check_lock_spend(v,frame,now)?;
    let parent = v.state.envelope.as_ref().ok_or(Failure::Identity)?;
    let until=checked.metadata.expires.min(v.state.bound.deadline).min(parent.valid_until).min(v.original.admission.session.deadline);
    validate_outer_msg4(frame,StoredEventReference{id:checked.metadata.id,event:checked.metadata.event_id,sent:checked.metadata.sent,expires:checked.metadata.expires,valid_until:until},&v.state,&v.original.admission.session)?;
    Ok(until)
}
#[cfg(feature = "basicswap-owned-follower")]
pub(super) async fn retain_lock_spend<S: AsyncFencedStore,C: LiveContext,R: CryptoRngCore>(a:&Authority<S,C,R>,e:&mut Engine<R>,frame:Vec<u8>)->Result<PublicResult> {
    let parent_record=load_current_record(a,e).await?.ok_or(Failure::NotInitialized)?;
    let now=a.guard(e)?;
    let source_v4=e.revision.ok_or(Failure::Revision)?;
    let v=e.v4_mut()?;
    if let Some(saved)=&v.state.lock_spend {
        saved.validate(&v.state,&v.original.admission)?;
        if saved.frame != frame || now >= saved.valid_until { return Err(Failure::Identity); }
        let out=saved.projection();
        a.guard(e)?;
        return Ok(PublicResult::FollowerLockSpendRetained(out));
    }
    let checked=check_lock_spend(v,&frame,now)?;
    let parent=v.state.envelope.as_ref().ok_or(Failure::Identity)?;
    let mut receipt=StoredLockSpend {version:1,source_v4,parent_record:{use base64::Engine; base64::engine::general_purpose::STANDARD.encode(&parent_record)},source_revision:v.state.revision,session:v.original.admission.session.digest(),operation:v.state.operation,intent:v.state.intent,graph:v.state.bound.graph,bid:v.state.bound.bid,accept:v.state.bound.accept,msg3:parent.id,msg3_event:parent.event_id,id:checked.metadata.id,event:checked.metadata.event_id,frame,lock:checked.lock,refund_spend:checked.refund_spend,claim:checked.claim,compact:checked.compact,sent:checked.metadata.sent,expires:checked.metadata.expires,valid_until:checked.metadata.expires.min(v.state.bound.deadline).min(parent.valid_until).min(v.original.admission.session.deadline),binding:[0;32]};
    receipt.validate_event(&v.state,&v.original.admission.session)?;
    receipt.binding=receipt.digest()?;
    let expected=receipt.clone();
    v.state.lock_spend=Some(receipt);
    persist(a,e).await?;
    let after=a.guard(e)?;
    let v=e.v4_mut()?;
    let saved=v.state.lock_spend.as_ref().ok_or(Failure::Readback)?;
    if saved != &expected || after >= saved.valid_until {return Err(Failure::Readback);}
    saved.validate(&v.state,&v.original.admission)?;
    Ok(PublicResult::FollowerLockSpendRetained(saved.projection()))
}
/// Read-only authenticated storage observation cannot construct an original owner.
#[cfg(feature = "basicswap-owned-follower")]
pub(super) async fn observe_retained_lock_spend<S:AsyncFencedStore>(store:&S,protector:&[u8;32],original:&admission::AdmittedPreBid,messaging:&dyn materializer::ProtocolMessaging)->Result<Option<LockSpendProjection>> {
    let raw=store.open_observation(state_v2::namespace(&original.session),OperationId(1)).await.map_err(Failure::Storage)?;
    let state=state_refund_bundle::decode_with_messages(&bounded(raw)?,protector,original,messaging)?;
    Ok(state.lock_spend.as_ref().map(StoredLockSpend::projection))
}

#[cfg(all(test,feature="basicswap-owned-follower"))]
pub(super) fn test_recomputed_receipt_mutations(state:&state_refund_bundle::State,original:&admission::AdmittedPreBid) {
    let saved=state.lock_spend.as_ref().unwrap();
    for variant in 0..12 {
        let mut changed=saved.clone();
        match variant {
            0=>changed.frame[0]^=1,
            1=>changed.event[0]^=1,
            2=>changed.id=changed.bid,
            3=>changed.id=changed.accept,
            4=>changed.id=changed.msg3,
            5=>changed.claim[0]^=1,
            6=>changed.compact[0]^=1,
            _=>{
                let mut event:super::super::envelope::Event=serde_json::from_slice(&changed.frame).unwrap();
                match variant {7=>event.pubkey=hex::encode([99;32]),8=>event.kind=1,9=>event.tags.push(vec!["expiration".into(),changed.expires.to_string()]),10=>event.content.push('A'),_=>event.sig=hex::encode([0;64])}
                changed.frame=serde_json::to_vec(&event).unwrap();
                changed.event=super::super::envelope::event_digest(&event).unwrap();
            }
        }
        changed.binding=changed.digest().unwrap();
        assert!(changed.validate(state,original).is_err(),"recomputed stored receipt mutation accepted");
    }
}

#[cfg(feature="basicswap-owned-follower")]
#[derive(Clone,Copy)]
pub(super) struct StoredEventReference {pub(super) id:[u8;28],pub(super) event:[u8;32],pub(super) sent:u64,pub(super) expires:u64,pub(super) valid_until:u64}
#[cfg(feature="basicswap-owned-follower")]
pub(super) fn validate_outer_msg4(frame:&[u8],m:StoredEventReference,state:&state_refund_bundle::State,session:&ImmutableSession)->Result<()> {
    let parent=state.envelope.as_ref().ok_or(Failure::Identity)?;
        use base64::Engine;
        let event:super::super::envelope::Event=serde_json::from_slice(frame).map_err(|_|Failure::Encoding)?;
        let digest=super::super::envelope::event_digest(&event).map_err(Failure::Protocol)?;
        if digest!=m.event || event.id!=hex::encode(digest) || event.pubkey!=hex::encode(session.leader_route)
            || event.kind!=4859 || event.created_at<m.sent || event.created_at>=m.valid_until
            || !event.tags.iter().any(|tag|tag.as_slice()==["t","bsx"])
            || event.tags.iter().filter(|tag|tag.first().is_some_and(|v|v=="expiration")).count()!=1
            || !event.tags.iter().any(|tag|tag.first().is_some_and(|v|v=="expiration")&&tag.get(1).and_then(|v|v.parse::<u64>().ok())==Some(m.expires)) {
            return Err(Failure::Identity);
        }
        let signature=super::super::hex_array::<64>(&event.sig).map_err(Failure::Protocol)?;
        k256::schnorr::VerifyingKey::from_bytes((&session.leader_route).into()).map_err(|_|Failure::Identity)?
            .verify_raw(&digest,&k256::schnorr::Signature::try_from(signature.as_slice()).map_err(|_|Failure::Identity)?)
            .map_err(|_|Failure::Identity)?;
        let data=base64::engine::general_purpose::STANDARD.decode(&event.content).map_err(|_|Failure::Encoding)?;
        if data.len()<=108 || data[8..11]!=[2,1,0]
            || u64::from_le_bytes(data[11..19].try_into().map_err(|_|Failure::Identity)?)!=m.sent
            || m.sent.checked_add(u64::from(u32::from_le_bytes(data[19..23].try_into().map_err(|_|Failure::Identity)?)))!=Some(m.expires)
            || usize::try_from(u32::from_le_bytes(data[104..108].try_into().map_err(|_|Failure::Identity)?)).ok()!=Some(data.len()-108)
            || (data.len()-108)%16!=0 {
            return Err(Failure::Identity);
        }
        let mut id=[0;28];id[..8].copy_from_slice(&m.sent.to_be_bytes());id[8..].copy_from_slice(&ripemd::Ripemd160::digest(&data[8..]));
        if id!=m.id || m.id==state.bound.bid || m.id==state.bound.accept || m.id==parent.id || m.event==parent.event_id { return Err(Failure::Identity); }
        Ok(())
}

#[cfg(all(test,feature="basicswap-owned-follower"))]
pub(super) fn test_counterexample_rows(state:&state_refund_bundle::State)->Vec<(&'static str,serde_json::Value)> {
    let mut result=Vec::new();
    for variant in [0,1,2,3,5] {
        let bytes=Zeroizing::new(serde_json::to_vec(state).unwrap());let mut changed:state_refund_bundle::State=serde_json::from_slice(&bytes).unwrap();
        let receipt=changed.lock_spend.as_mut().unwrap();
        let label=match variant {
            0=>{receipt.source_v4[0]^=1;receipt.source_revision+=1;changed.revision+=1;"parent-reference"},
            5=>{use base64::Engine;let mut raw=base64::engine::general_purpose::STANDARD.decode(&receipt.parent_record).unwrap();raw[0]^=1;receipt.source_v4=hash(&raw);receipt.parent_record=base64::engine::general_purpose::STANDARD.encode(raw);"parent-authentication"},
            _=>{let mut tx:bitcoin::Transaction=bitcoin::consensus::deserialize(&receipt.refund_spend).unwrap();match variant {1=>tx.input[0].previous_output.vout^=1,2=>tx.input[0].witness.push([1]),_=>tx.output[0].value=bitcoin::Amount::from_sat(tx.output[0].value.to_sat()+1)}receipt.refund_spend=bitcoin::consensus::serialize(&tx);"refund-spend"},
        };
        receipt.binding=receipt.digest().unwrap();result.push((label,serde_json::to_value(&changed).unwrap()));
    }
    result
}

#[cfg(all(test,feature="basicswap-owned-follower"))]
pub(super) fn test_replace_frame(receipt:&mut StoredLockSpend,frame:&[u8],md:&super::super::envelope::EnvelopeMetadata){
    receipt.frame=frame.to_vec();receipt.id=md.id;receipt.event=md.event_id;receipt.sent=md.sent;receipt.expires=md.expires;receipt.binding=receipt.digest().unwrap();
}
