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
    let bound = refund_admission::BoundRefund::new(v, approval, parent, proof, frames, now)?;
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
    let key = k256::schnorr::VerifyingKey::from_bytes(&session.follower_route)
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
