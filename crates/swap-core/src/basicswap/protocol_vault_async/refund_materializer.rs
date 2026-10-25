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

#[cfg(feature = "basicswap-native-lock-spend")]
pub(super) async fn observe_lock_spend<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
    frame: Vec<u8>,
) -> Result<PublicResult> {
    load_current(a, e).await?;
    let now = a.guard(e)?;
    let result = (|| {
        use super::super::ltc_graph::{
            CsvDelay, Destination, FeeRate, Graph, SuppliedLockTransaction, Terms,
        };
        use super::super::negotiation::NegotiationPayload;
        let v = e.v4_mut()?;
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
            .receive_lock_spend(session.digest(), &frame, now)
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
        let lock = SuppliedLockTransaction::decode(&p.lock_tx).map_err(Failure::Protocol)?;
        let refund_spend: bitcoin::Transaction =
            bitcoin::consensus::deserialize(&p.refund_spend_tx).map_err(|_| Failure::Identity)?;
        if refund_spend.output.len() != 1 {
            return Err(Failure::Identity);
        }
        let script = refund_spend.output[0].script_pubkey.as_bytes();
        if script.len() != 22 || script[..2] != [0, 20] {
            return Err(Failure::Identity);
        }
        let delay = CsvDelay::seconds(
            u32::try_from(v.original.admission.terms.lock_value).map_err(|_| Failure::Identity)?,
        )
        .map_err(Failure::Protocol)?;
        let terms = Terms::new(
            b.kal.as_slice().try_into().map_err(|_| Failure::Identity)?,
            v.state
                .own
                .public
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            v.original.admission.terms.amount_from,
            delay,
            delay,
            FeeRate::sat_per_kvb(b.fee_from).map_err(Failure::Protocol)?,
            Destination::p2wpkh(script[2..].try_into().map_err(|_| Failure::Identity)?),
            Destination::p2wpkh(v.original.admission.destination),
        )
        .map_err(Failure::Protocol)?;
        let graph = Graph::build(&lock, &terms).map_err(Failure::Protocol)?;
        if super::super::otves_statement::graph_digest(&lock, &terms, &graph)
            .map_err(Failure::Protocol)?
            != b.graph
            || bitcoin::consensus::serialize(&graph.claim) != received.payload.claim
        {
            return Err(Failure::Identity);
        }
        plain_refund::verify_compact(&b.kal, &received.payload.compact)?;
        Ok((m.id, m.expires))
    })();
    let after = a.guard(e)?;
    let result = match result {
        Ok((id, expires)) if after < expires => Some(id),
        Ok(_) => return Err(Failure::Clock),
        Err(_) => None,
    };
    Ok(PublicResult::LockSpendObserved(result))
}

#[cfg(feature = "basicswap-native-lock-spend")]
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
