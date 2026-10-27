//! Typed Accept/subtype2 production, no generic payload or signing API.
use super::super::{
    negotiation::{Accept, NegotiationPayload, Split, ViewShare, CHUNK_LENGTHS, PREFIX_BYTES},
    MessageDraft, PreparedEnvelope, WorkProgress,
};
use super::*;
/// Closed dispatch from the retained engine, never a caller-selected duration.
#[cfg(feature = "basicswap-owned-leader-continuation")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ContinuationDispatch {
    InitialMaterialization,
    Cached,
}
#[cfg(feature = "basicswap-owned-leader-continuation")]
impl ContinuationDispatch {
    pub(super) fn permits_deadline(self, action: &str, now: u64, until: u64, owner: u64) -> bool {
        let seconds = if self == Self::InitialMaterialization && action == "materialize-leader" { 120 } else { 30 };
        until > now && until <= owner && now.checked_add(seconds).is_some_and(|maximum| until <= maximum)
    }
}
#[cfg(feature = "basicswap-owned-leader-continuation")]
pub(super) fn continuation_dispatch<R>(engine: &Engine<R>) -> Result<ContinuationDispatch> {
    match &engine.flavor {
        StateEngine::LeaderV3(v) => {
            let state = v.state.as_ref().ok_or(Failure::NotInitialized)?;
            match &state.stage {
                state_leader::Stage::Created if v.workspace.is_some() => Ok(ContinuationDispatch::InitialMaterialization),
                state_leader::Stage::Committed if v.workspace.is_none() => Ok(ContinuationDispatch::Cached),
                _ => Err(Failure::Reserved),
            }
        }
        #[cfg(feature = "basicswap-native-leader-recovery")]
        StateEngine::LeaderRecoveryV5(v) if v.state.own.stage == state_leader::Stage::Committed => Ok(ContinuationDispatch::Cached),
        _ => Err(Failure::Identity),
    }
}
#[cfg(all(test, feature = "basicswap-owned-leader-continuation"))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct MaterializationActivity {
    pub proof: usize,
    pub refund_signature: usize,
    pub message_prepare: usize,
    pub message_finish: usize,
}
#[cfg(all(test, feature = "basicswap-owned-leader-continuation"))]
std::thread_local! {
    static ACTIVITY: std::cell::Cell<MaterializationActivity> = const { std::cell::Cell::new(MaterializationActivity { proof: 0, refund_signature: 0, message_prepare: 0, message_finish: 0 }) };
}
#[cfg(all(test, feature = "basicswap-owned-leader-continuation"))]
pub(super) fn activity() -> MaterializationActivity { ACTIVITY.with(std::cell::Cell::get) }
#[cfg(all(test, feature = "basicswap-owned-leader-continuation"))]
fn record_activity(update: impl FnOnce(&mut MaterializationActivity)) {
    ACTIVITY.with(|value| { let mut next = value.get(); update(&mut next); value.set(next); });
}
pub(in crate::basicswap) mod sealed {
    pub trait Sealed {}
}
pub(in crate::basicswap) trait LeaderProtocolMessaging:
    sealed::Sealed
{
    #[cfg(feature = "basicswap-native-leader-recovery")]
    fn receive_recovery(
        &mut self,
        session: [u8; 32],
        bytes: &[u8],
    ) -> super::super::Result<super::super::outbox::owned_offer::AuthenticatedRecoveryMessage>;
    #[cfg(feature = "basicswap-native-refund")]
    fn receive_refund(
        &mut self,
        session: [u8; 32],
        bytes: &[u8],
    ) -> super::super::Result<super::super::refund_messages::RefundMessage>;
    #[cfg(feature = "basicswap-native-refund-fixtures")]
    fn original_bid_fixture(
        &mut self,
        session: [u8; 32],
        bytes: &[u8],
    ) -> super::super::Result<super::super::negotiation::AuthenticatedNegotiation>;
    #[cfg(feature = "basicswap-native-lock-spend")]
    fn prepare_lock_spend(
        &mut self,
        payload: &super::leader_lock_spend::ReservedLockSpendEnvelope<'_>,
        rng: &mut dyn CryptoRngCore,
    ) -> super::super::Result<MessageDraft>;
    #[cfg(all(test, feature = "basicswap-native-lock-spend"))]
    fn prepare_stock_lock_spend_fixture(
        &mut self,
        payload: &super::leader_lock_spend::ReservedLockSpendEnvelope<'_>,
        rng: &mut dyn CryptoRngCore,
    ) -> super::super::Result<MessageDraft>;
    #[cfg(all(test,feature="basicswap-funded-leader"))]
    fn prepare_stock_release_fixture(&mut self,payload:&ReleaseFixture,rng:&mut dyn CryptoRngCore)->super::super::Result<MessageDraft>;
    #[cfg(feature = "basicswap-funded-leader")]
    fn prepare_release(
        &mut self,
        _payload: &super::leader_settlement::ReservedReleaseEnvelope<'_>,
        _rng: &mut dyn CryptoRngCore,
    ) -> super::super::Result<MessageDraft> {
        Err(super::super::Error("fixed release owner unavailable"))
    }
    fn guard(&mut self, session: [u8; 32]) -> super::super::Result<u64>;
    fn prepare(
        &mut self,
        payload: &ReservedLeaderEnvelope,
        now: u64,
        rng: &mut dyn CryptoRngCore,
    ) -> super::super::Result<MessageDraft>;
    fn finish(
        &mut self,
        session: [u8; 32],
        draft: MessageDraft,
        now: u64,
        rng: &mut dyn CryptoRngCore,
    ) -> super::super::Result<PreparedEnvelope>;
}
pub(in crate::basicswap) struct BorrowedRng<'a>(pub &'a mut dyn CryptoRngCore);
impl rand_core::CryptoRng for BorrowedRng<'_> {}
impl rand_core::RngCore for BorrowedRng<'_> {
    fn next_u32(&mut self) -> u32 {
        self.0.next_u32()
    }
    fn next_u64(&mut self) -> u64 {
        self.0.next_u64()
    }
    fn fill_bytes(&mut self, b: &mut [u8]) {
        self.0.fill_bytes(b)
    }
    fn try_fill_bytes(
        &mut self,
        b: &mut [u8],
    ) -> std::result::Result<(), rand_core::Error> {
        self.0.try_fill_bytes(b)
    }
}
pub(in crate::basicswap) struct ReservedLeaderEnvelope {
    session: [u8; 32],
    sent: u64,
    payload: NegotiationPayload,
}
impl ReservedLeaderEnvelope {
    pub(in crate::basicswap) fn session(&self) -> [u8; 32] {
        self.session
    }
    pub(in crate::basicswap) fn sent(&self) -> u64 {
        self.sent
    }
    pub(in crate::basicswap) fn encode(&self) -> super::super::Result<Zeroizing<Vec<u8>>> {
        self.payload.encode()
    }
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(super) enum EnvelopeKind {
    Accept,
    Split { sequence: u8, parent: [u8; 28] },
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredLeaderEnvelope {
    pub(super) id: [u8; 28],
    pub(super) event_id: [u8; 32],
    pub(super) bytes: Vec<u8>,
    pub(super) kind: EnvelopeKind,
    pub(super) sent: u64,
    pub(super) expires: u64,
    pub(super) valid_until: u64,
}
pub(super) struct CommittedLeaderAccept {
    pub(super) envelopes: Vec<StoredLeaderEnvelope>,
    pub(super) proof_digest: [u8; 32],
    pub(super) graph_digest: [u8; 32],
    pub(super) session: [u8; 32],
    pub(super) operation: [u8; 32],
    pub(super) public: Vec<u8>,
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
async fn finish<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
    payload: ReservedLeaderEnvelope,
) -> Result<StoredLeaderEnvelope> {
    let now = a.guard(e)?;
    let session = e.session.digest();
    let bid = e.v3_mut()?.admission.public.bid_id;
    let kind = match &payload.payload {
        NegotiationPayload::Accept(v) if v.bid_id == bid => EnvelopeKind::Accept,
        NegotiationPayload::Split(v)
            if v.bid_id == bid && v.subtype == 2 && (1..=4).contains(&v.sequence) =>
        {
            EnvelopeKind::Split {
                sequence: u8::try_from(v.sequence).map_err(|_| Failure::Identity)?,
                parent: v.parent_id,
            }
        }
        _ => return Err(Failure::Identity),
    };
    let StateEngine::LeaderV3(v) = &mut e.flavor else {
        return Err(Failure::Identity);
    };
    #[cfg(all(test, feature = "basicswap-owned-leader-continuation"))]
    record_activity(|value| value.message_prepare += 1);
    let mut draft = v
        .messaging
        .prepare(&payload, now, &mut e.rng)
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
    let StateEngine::LeaderV3(v) = &mut e.flavor else {
        return Err(Failure::Identity);
    };
    #[cfg(all(test, feature = "basicswap-owned-leader-continuation"))]
    record_activity(|value| value.message_finish += 1);
    let p = v
        .messaging
        .finish(session, draft, now, &mut e.rng)
        .map_err(Failure::Protocol)?;
    a.guard(e)?;
    Ok(StoredLeaderEnvelope {
        id: *p.id(),
        event_id: *p.event_id(),
        bytes: p.as_bytes().to_vec(),
        kind,
        sent: payload.sent,
        expires: p.expires(),
        valid_until: p.valid_until(),
    })
}
struct BoundLeaderAcceptPlan {
    intent: [u8; 32],
}
impl BoundLeaderAcceptPlan {
    fn bind(s: &state_leader::State, session: &ImmutableSession, now: u64) -> Result<Self> {
        if s.stage != state_leader::Stage::ProofCommitted
            || now < s.context.checked_at
            || now >= session.deadline
        {
            return Err(Failure::Clock);
        }
        let resolved = s.context.template.resolve(
            &s.context.maker,
            s.public
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            s.context
                .kaf
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            s.context.destination,
        )?;
        if resolved != s.graph {
            return Err(Failure::Identity);
        }
        Ok(Self {
            intent: state_leader::refund_intent(s, session)?,
        })
    }
    fn start(self, s: &mut state_leader::State) {
        s.refund_intent = Some(self.intent);
        s.stage = state_leader::Stage::RefundStarted;
    }
}
pub(super) async fn materialize<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
) -> Result<PublicResult> {
    load_current(a, e).await?;
    a.guard(e)?;
    let v = e.v3_mut()?;
    let s = v.state.as_mut().ok_or(Failure::NotInitialized)?;
    if s.stage != state_leader::Stage::Created {
        return Err(Failure::Reserved);
    }
    s.stage = state_leader::Stage::ProofStarted;
    persist(a, e).await?;
    a.guard(e)?;
    let v = e.v3_mut()?;
    let workspace = v.workspace.take().ok_or(Failure::Reserved)?;
    let s = v.state.as_mut().ok_or(Failure::NotInitialized)?;
    #[cfg(all(test, feature = "basicswap-owned-leader-continuation"))]
    record_activity(|value| value.proof += 1);
    s.proof = workspace
        .produce_leader(state_leader::StartedLeaderProof::new(s)?)
        .map_err(Failure::Protocol)?;
    s.stage = state_leader::Stage::ProofCommitted;
    persist(a, e).await?;
    let now = a.guard(e)?;
    let session = e.session.clone();
    let s = e.v3_mut()?.state.as_mut().ok_or(Failure::NotInitialized)?;
    BoundLeaderAcceptPlan::bind(s, &session, now)?.start(s);
    persist(a, e).await?;
    a.guard(e)?;
    let s = e.v3_mut()?.state.as_mut().ok_or(Failure::NotInitialized)?;
    #[cfg(all(test, feature = "basicswap-owned-leader-continuation"))]
    record_activity(|value| value.refund_signature += 1);
    s.signature = plain_refund::sign(state_leader::StartedLeaderRefund::new(s, &session)?)?;
    s.stage = state_leader::Stage::RefundCommitted;
    persist(a, e).await?;
    let now = a.guard(e)?;
    let s = e.v3_mut()?.state.as_ref().ok_or(Failure::NotInitialized)?;
    let payload = ReservedLeaderEnvelope {
        session: session.digest(),
        sent: now,
        payload: NegotiationPayload::Accept(Accept {
            bid_id: s.context.bid_id,
            pkal: s
                .public
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            kbvl: ViewShare::from_bytes(Zeroizing::new(
                s.view
                    .as_slice()
                    .try_into()
                    .map_err(|_| Failure::Identity)?,
            )),
            kbsl_dleag: Zeroizing::new(s.proof[..PREFIX_BYTES].to_vec()),
            lock_tx: Zeroizing::new(s.graph.lock.clone()),
            lock_script: Zeroizing::new(s.graph.lock_script.clone()),
            refund_tx: Zeroizing::new(s.graph.refund.clone()),
            refund_script: Zeroizing::new(s.graph.refund_script.clone()),
            refund_spend_tx: Zeroizing::new(s.graph.refund_spend.clone()),
            leader_refund_signature: Zeroizing::new(s.signature.to_vec()),
        }),
    };
    let parent = finish(a, e, payload).await?;
    let parent_id = parent.id;
    let mut envelopes = Vec::with_capacity(5);
    envelopes.push(parent);
    let mut offset = PREFIX_BYTES;
    for (i, len) in CHUNK_LENGTHS.into_iter().enumerate() {
        let now = a.guard(e)?;
        let s = e.v3_mut()?.state.as_ref().ok_or(Failure::NotInitialized)?;
        let p = ReservedLeaderEnvelope {
            session: session.digest(),
            sent: now,
            payload: NegotiationPayload::Split(Split {
                bid_id: s.context.bid_id,
                parent_id,
                subtype: 2,
                sequence: i as u64 + 1,
                dleag: Zeroizing::new(s.proof[offset..offset + len].to_vec()),
            }),
        };
        envelopes.push(finish(a, e, p).await?);
        offset += len;
    }
    let s = e.v3_mut()?.state.as_mut().ok_or(Failure::NotInitialized)?;
    s.envelopes = envelopes;
    s.stage = state_leader::Stage::Committed;
    persist(a, e).await?;
    a.guard(e)?;
    let now = a.guard(e)?;
    committed_result(e, now)
}
fn committed_result<R>(e: &mut Engine<R>, now: u64) -> Result<PublicResult> {
    let session = e.session.digest();
    let s = match &e.flavor {
        StateEngine::LeaderV3(v) => v.state.as_ref().ok_or(Failure::NotInitialized)?,
        #[cfg(feature = "basicswap-native-leader-recovery")]
        StateEngine::LeaderRecoveryV5(v) => &v.state.own,
        _ => return Err(Failure::Identity),
    };
    if s.stage != state_leader::Stage::Committed || s.envelopes.len() != 5
        || s.envelopes.iter().any(|frame| now < frame.sent || now >= frame.valid_until || now >= frame.expires) {
        return Err(Failure::Clock);
    }
    Ok(PublicResult::LeaderCommitted(CommittedLeaderAccept {
        envelopes: s.envelopes.clone(), proof_digest: hash(&s.proof), graph_digest: s.graph.digest,
        session, operation: s.refund_operation, public: s.public.clone(),
    }))
}
#[cfg(feature = "basicswap-owned-leader-continuation")]
pub(super) async fn committed<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>, e: &mut Engine<R>,
) -> Result<PublicResult> {
    load_current(a, e).await?;
    let now = a.guard(e)?;
    committed_result(e, now)
}
pub(super) fn validate_stored(
    envelopes: &[StoredLeaderEnvelope],
    session: &ImmutableSession,
    c: &leader_admission::LeaderPublicContext,
    created: u64,
) -> Result<()> {
    if envelopes.len() != 5 {
        return Err(Failure::Identity);
    }
    for (i, e) in envelopes.iter().enumerate() {
        let expected = if i == 0 {
            EnvelopeKind::Accept
        } else {
            EnvelopeKind::Split {
                sequence: u8::try_from(i).map_err(|_| Failure::Identity)?,
                parent: envelopes[0].id,
            }
        };
        if e.kind != expected
            || e.bytes.is_empty()
            || e.bytes.len() > super::super::MAX_EVENT_BYTES
            || e.sent < created
            || e.sent >= session.deadline
            || e.valid_until > session.deadline
            || e.valid_until <= e.sent
            || e.expires != e.sent.checked_add(3600).ok_or(Failure::Clock)?
            || e.id[..8] != e.sent.to_be_bytes()
            || e.id == c.bid_id
        {
            return Err(Failure::Identity);
        }
        let event: super::super::envelope::Event =
            serde_json::from_slice(&e.bytes).map_err(|_| Failure::Encoding)?;
        if super::super::envelope::event_digest(&event).map_err(Failure::Protocol)? != e.event_id
            || super::super::hex_array::<32>(&event.id).map_err(Failure::Protocol)? != e.event_id
            || super::super::hex_array::<32>(&event.pubkey).map_err(Failure::Protocol)?
                != session.leader_route
            || event.created_at < e.sent
            || event.created_at >= e.valid_until
        {
            return Err(Failure::Identity);
        }
        let key = k256::schnorr::VerifyingKey::from_bytes((&session.leader_route).into())
            .map_err(|_| Failure::Identity)?;
        let signature = super::super::hex_array::<64>(&event.sig).map_err(Failure::Protocol)?;
        let sig = k256::schnorr::Signature::try_from(signature.as_slice())
            .map_err(|_| Failure::Identity)?;
        key.verify_raw(&e.event_id, &sig)
            .map_err(|_| Failure::Identity)?;
        if event.kind != 4859
            || !event
                .tags
                .iter()
                .any(|t| t.len() >= 2 && t[0] == "t" && t[1] == "bsx")
        {
            return Err(Failure::Identity);
        }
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
    }
    Ok(())
}

#[cfg(all(test,feature="basicswap-funded-leader"))]
pub(in crate::basicswap) use super::fixture::owned_leader_preparation::ReleaseFixture;
