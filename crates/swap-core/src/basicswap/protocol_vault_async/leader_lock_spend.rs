//! Private same-owner V6 preparation. Nothing here enqueues or publishes MSG4.
use super::super::{
    lock_spend_messages::LockSpendMessage,
    ltc_graph::{Graph, SuppliedLockTransaction, Terms},
    WorkProgress,
};
use super::*;
use bitcoin::consensus::serialize;
// Funded settlement follows stock's active-bid lifetime. Authoring deadlines stay separate.
pub(in crate::basicswap) const ACTIVE_MESSAGE_TTL_SECONDS: u32 =
    if cfg!(feature = "basicswap-funded-leader") { super::ACTIVE_BID_MESSAGE_TTL_SECONDS } else { 3600 };
pub(super) const COMPACT_PROFILE: &[u8] = b"StockKalOwnershipCompactV1\0";
pub(super) const KEY_PROOF_PROFILE: &[u8] = b"StockKalOwnershipKeyProofV2\0";
pub(super) const COMPACT_MESSAGE: &[u8] = plain_refund::COMPACT_MESSAGE;
pub(super) fn proof_binding(version: u64, key: &[u8], bid: &[u8; 28]) -> Result<([u8; 32], [u8; 32])> {
    match version {
        7 => Ok((hash(COMPACT_PROFILE), hash(COMPACT_MESSAGE))),
        8 => Ok((hash(KEY_PROOF_PROFILE), super::super::key_proof::digest(
            key.try_into().map_err(|_| Failure::Identity)?, bid,
        ))),
        _ => Err(Failure::Identity),
    }
}
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Binding {
    pub(super) source_v5: [u8; 32],
    pub(super) session: [u8; 32],
    pub(super) prior_prepared: [u8; 32],
    pub(super) bid: [u8; 28],
    pub(super) accept: [u8; 28],
    pub(super) msg3: [u8; 28],
    pub(super) msg3_event: [u8; 32],
    pub(super) b2: Vec<u8>,
    pub(super) graph: [u8; 32],
    pub(super) claim: Vec<u8>,
    pub(super) checked_at: u64,
    pub(super) sent: u64,
    pub(super) expires: u64,
    pub(super) deadline: u64,
    pub(super) compact_profile: [u8; 32],
    pub(super) compact_message: [u8; 32],
}
pub(in crate::basicswap) struct StatementBinding<'a> {
    session: &'a ImmutableSession,
    key: [u8; 33],
    bid: [u8; 28],
    accept: [u8; 28],
    y: [u8; 33],
    message: [u8; 32],
    graph: [u8; 32],
    now: u64,
}
type StatementParts<'a> = (
    &'a ImmutableSession,
    [u8; 33],
    [u8; 28],
    [u8; 28],
    [u8; 33],
    [u8; 32],
    [u8; 32],
    u64,
);
impl StatementBinding<'_> {
    pub(in crate::basicswap) fn parts(&self) -> StatementParts<'_> {
        (
            self.session,
            self.key,
            self.bid,
            self.accept,
            self.y,
            self.message,
            self.graph,
            self.now,
        )
    }
}
pub(super) fn graph(
    previous: &state_leader_recovery::State,
) -> Result<(SuppliedLockTransaction, Terms, Graph)> {
    let own = &previous.own;
    let result = own.context.lock_spend_graph(
        own.public
            .as_slice()
            .try_into()
            .map_err(|_| Failure::Identity)?,
    )?;
    let (lock, terms, g) = &result;
    if serialize(lock.transaction()) != own.graph.lock
        || serialize(&g.refund) != own.graph.refund
        || serialize(&g.refund_spend) != own.graph.refund_spend
        || terms.lock_script().as_bytes() != own.graph.lock_script
        || terms.refund_script().as_bytes() != own.graph.refund_script
        || super::super::otves_statement::graph_digest(lock, terms, g).map_err(Failure::Protocol)?
            != own.graph.digest
    {
        return Err(Failure::Identity);
    }
    Ok(result)
}
impl Binding {
    pub(super) fn new(
        previous: &state_leader_recovery::State,
        session: &ImmutableSession,
        source: [u8; 32],
        now: u64,
    ) -> Result<Self> {
        let expires = now.checked_add(u64::from(ACTIVE_MESSAGE_TTL_SECONDS)).ok_or(Failure::Clock)?;
        let deadline = previous.binding.deadline;
        if now < previous.binding.checked_at || now >= deadline {
            return Err(Failure::Clock);
        }
        if previous.stage != state_leader_recovery::Stage::Prepared {
            return Err(Failure::Reserved);
        }
        let (lock, terms, g) = graph(previous)?;
        #[cfg(feature = "basicswap-funded-leader")]
        super::ltc_evidence::check_completion_budget_for_pair(
            session.direction.pair(), now, expires, expires, g.refund.input.first().ok_or(Failure::Identity)?.sequence,
        )?;
        let graph = super::super::otves_statement::graph_digest(&lock, &terms, &g)
            .map_err(Failure::Protocol)?;
        let bound = StatementBinding {
            session,
            key: *terms.leader_key(),
            bid: previous.binding.bid,
            accept: previous.binding.accept,
            y: previous
                .own
                .context
                .peer_p
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            message: g.sighashes(&lock, &terms).map_err(Failure::Protocol)?[3],
            graph,
            now,
        };
        let statement = super::super::otves_statement::bind_retained_leader_lock_spend(&bound)
            .map_err(Failure::Protocol)?;
        let (compact_profile, compact_message) = proof_binding(
            previous.own.context.maker.terms().protocol_version, &previous.own.public, &previous.binding.bid,
        )?;
        Ok(Self {
            source_v5: source,
            session: session.digest(),
            prior_prepared: previous
                .prepared
                .as_ref()
                .ok_or(Failure::Identity)?
                .digest(),
            bid: previous.binding.bid,
            accept: previous.binding.accept,
            msg3: previous.binding.msg3,
            msg3_event: previous.binding.msg3_event,
            b2: statement.as_bytes().to_vec(),
            graph,
            claim: serialize(&g.claim),
            checked_at: now,
            sent: now,
            expires,
            deadline,
            compact_profile,
            compact_message,
        })
    }
    pub(super) fn validate(
        &self,
        previous: &state_leader_recovery::State,
        session: &ImmutableSession,
    ) -> Result<()> {
        if self.source_v5 == [0; 32]
            || *self != Self::new(previous, session, self.source_v5, self.checked_at)?
        {
            return Err(Failure::Identity);
        }
        Ok(())
    }
    pub(super) fn live(&self, now: u64) -> Result<()> {
        if now < self.checked_at || now < self.sent || now >= self.expires || now >= self.deadline {
            return Err(Failure::Clock);
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Prepared {
    pub(super) compact: Zeroizing<Vec<u8>>,
    pub(super) adaptor: Zeroizing<Vec<u8>>,
    pub(super) frame: Vec<u8>,
    pub(super) id: [u8; 28],
    pub(super) event: [u8; 32],
    pub(super) created_at: u64,
}
impl Prepared {
    pub(super) fn message(&self, b: &Binding) -> LockSpendMessage {
        LockSpendMessage {
            bid: b.bid,
            claim: b.claim.clone(),
            compact: Zeroizing::new(self.compact.to_vec()),
        }
    }
    pub(super) fn validate(
        &self,
        s: &state_leader_lock_spend::State,
        session: &ImmutableSession,
    ) -> Result<()> {
        let b = &s.binding;
        let own = &s.previous.own;
        plain_refund::verify_leader_proof(own.context.maker.terms().protocol_version, &own.public, &b.bid, &self.compact)?;
        let msg: [u8; 32] = b.b2[384..416].try_into().map_err(|_| Failure::Identity)?;
        super::super::verification::verify_ecdsa_otves(
            &self.adaptor,
            &own.public,
            &own.context.peer_p,
            &msg,
        )
        .map_err(Failure::Protocol)?;
        own.validate_lock_spend_bundle(s, &self.compact, &self.adaptor)?;
        if self.frame.is_empty()
            || self.frame.len() > super::super::MAX_EVENT_BYTES
            || self.created_at < b.sent
            || self.created_at >= b.expires
            || self.created_at >= b.deadline
        {
            return Err(Failure::Identity);
        }
        let event: super::super::envelope::Event =
            serde_json::from_slice(&self.frame).map_err(|_| Failure::Encoding)?;
        let digest = super::super::envelope::event_digest(&event).map_err(Failure::Protocol)?;
        if digest != self.event
            || event.id != hex::encode(digest)
            || event.kind != 4859
            || event.pubkey != hex::encode(session.leader_route)
            || event.created_at != self.created_at
            || !event.tags.iter().any(|t| t.as_slice() == ["t", "bsx"])
            || event
                .tags
                .iter()
                .filter(|t| t.first().is_some_and(|v| v == "expiration"))
                .count()
                != 1
            || !event.tags.iter().any(|t| {
                t.first().is_some_and(|v| v == "expiration")
                    && t.get(1).and_then(|v| v.parse::<u64>().ok()) == Some(b.expires)
            })
        {
            return Err(Failure::Identity);
        }
        use base64::Engine;
        use sha2::Digest;
        let data = base64::engine::general_purpose::STANDARD
            .decode(&event.content)
            .map_err(|_| Failure::Encoding)?;
        if data.len() <= 108
            || data[8..11] != [2, 1, 0]
            || u64::from_le_bytes(data[11..19].try_into().map_err(|_| Failure::Identity)?) != b.sent
            || u32::from_le_bytes(data[19..23].try_into().map_err(|_| Failure::Identity)?) != ACTIVE_MESSAGE_TTL_SECONDS
            || u32::from_le_bytes(data[104..108].try_into().map_err(|_| Failure::Identity)?)
                as usize
                != data.len() - 108
            || (data.len() - 108) % 16 != 0
        {
            return Err(Failure::Identity);
        }
        let mut id = [0; 28];
        id[..8].copy_from_slice(&b.sent.to_be_bytes());
        id[8..].copy_from_slice(&ripemd::Ripemd160::digest(&data[8..]));
        if id != self.id {
            return Err(Failure::Identity);
        }
        k256::schnorr::VerifyingKey::from_bytes((&session.leader_route).into())
            .map_err(|_| Failure::Identity)?
            .verify_raw(
                &digest,
                &k256::schnorr::Signature::try_from(
                    hex::decode(event.sig)
                        .map_err(|_| Failure::Identity)?
                        .as_slice(),
                )
                .map_err(|_| Failure::Identity)?,
            )
            .map_err(|_| Failure::Identity)?;
        self.message(b).encode().map_err(Failure::Protocol)?;
        Ok(())
    }
    pub(super) fn digest(&self, b: &Binding, operation: [u8; 32], intent: [u8; 32]) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"Smirk/native-leader/lock-spend-prepared/v1\0");
        for x in [
            operation,
            intent,
            hash(&self.compact),
            hash(&self.adaptor),
            hash(&b.claim),
            hash(&self.frame),
        ] {
            h.update(x);
        }
        h.finalize().into()
    }
}
pub(super) struct Metadata {
    pub(super) operation: [u8; 32],
    pub(super) graph: [u8; 32],
    pub(super) prepared: [u8; 32],
}
pub(in crate::basicswap) struct ReservedLockSpendEnvelope<'a> {
    binding: &'a Binding,
    message: LockSpendMessage,
}
#[cfg(test)]
impl Prepared {
    #[cfg(all(test,feature="basicswap-owned-follower"))]
    pub(super) fn hostile_peer_fixture<'a>(&self,binding:&'a Binding,variant:u8)->ReservedLockSpendEnvelope<'a> {
        let mut message=self.message(binding);
        match variant {
            0=>message.bid[0]^=1,
            1=>{let mut tx:bitcoin::Transaction=bitcoin::consensus::deserialize(&message.claim).unwrap();tx.output[0].value=bitcoin::Amount::from_sat(tx.output[0].value.to_sat()+1);message.claim=bitcoin::consensus::serialize(&tx);},
            2=>message.compact[0]^=1,
            3=>{},
            _=>panic!("fixed MSG4 fixture variant"),
        }
        ReservedLockSpendEnvelope{binding,message}
    }

    pub(super) fn stock_fixture_payload<'a>(
        &self,
        binding: &'a Binding,
    ) -> ReservedLockSpendEnvelope<'a> {
        ReservedLockSpendEnvelope {
            binding,
            message: self.message(binding),
        }
    }
}
impl ReservedLockSpendEnvelope<'_> {
    pub(in crate::basicswap) fn session(&self) -> [u8; 32] {
        self.binding.session
    }
    pub(in crate::basicswap) fn sent(&self) -> u64 {
        self.binding.sent
    }
    pub(in crate::basicswap) fn deadline(&self) -> u64 {
        self.binding.deadline
    }
    pub(in crate::basicswap) fn expires(&self) -> u64 {
        self.binding.expires
    }
    pub(in crate::basicswap) fn encode(&self) -> super::super::Result<Zeroizing<Vec<u8>>> {
        self.message.encode()
    }
}
struct Yield(bool);
impl Future for Yield {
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
) -> Result<PublicResult> {
    load_current(a, e).await?;
    let now = a.guard(e)?;
    let source = e.revision.ok_or(Failure::Identity)?;
    let v = e.v5_mut()?;
    let binding = Binding::new(&v.state, &v.original.admission.session, source, now)?;
    let old = std::mem::replace(&mut e.flavor, StateEngine::LegacyAsyncV1);
    let StateEngine::LeaderRecoveryV5(v) = old else {
        return Err(Failure::Identity);
    };
    e.flavor =
        StateEngine::LeaderLockSpendV6(Box::new(state_leader_lock_spend::upgrade(v, binding)?));
    persist(a, e).await?;
    a.guard(e)?;
    Ok(PublicResult::LockSpendReserved)
}
pub(super) async fn materialize<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
) -> Result<PublicResult> {
    load_current(a, e).await?;
    a.guard(e)?;
    let v = e.v6_mut()?;
    if v.state.stage != state_leader_lock_spend::Stage::Reserved {
        return Err(Failure::Reserved);
    }
    v.state.stage = state_leader_lock_spend::Stage::Started;
    persist(a, e).await?;
    a.guard(e)?;
    let v = e.v6_mut()?;
    let (compact, adaptor) =
        super::super::otves_arithmetic::produce_lock_spend_bundle(v.state.start()?)
            .map_err(Failure::Protocol)?;
    a.guard(e)?;
    let mut draft = {
        let StateEngine::LeaderLockSpendV6(v) = &mut e.flavor else {
            return Err(Failure::Identity);
        };
        let payload = ReservedLockSpendEnvelope {
            binding: &v.state.binding,
            message: LockSpendMessage {
                bid: v.state.binding.bid,
                claim: v.state.binding.claim.clone(),
                compact: Zeroizing::new(compact.to_vec()),
            },
        };
        v.original
            .messaging
            .prepare_lock_spend(&payload, &mut e.rng)
            .map_err(Failure::Protocol)?
    };
    loop {
        a.guard(e)?;
        if draft.advance_work(4096).map_err(Failure::Protocol)? == WorkProgress::Ready {
            break;
        }
        Yield(false).await;
        a.guard(e)?;
    }
    let now = a.guard(e)?;
    let session = e.session.digest();
    let StateEngine::LeaderLockSpendV6(v) = &mut e.flavor else {
        return Err(Failure::Identity);
    };
    let envelope = v
        .original
        .messaging
        .finish(session, draft, now, &mut e.rng)
        .map_err(Failure::Protocol)?;
    let event: super::super::envelope::Event =
        serde_json::from_slice(envelope.as_bytes()).map_err(|_| Failure::Encoding)?;
    v.state.prepared = Some(Prepared {
        compact,
        adaptor: Zeroizing::new(adaptor.to_vec()),
        frame: envelope.as_bytes().to_vec(),
        id: *envelope.id(),
        event: *envelope.event_id(),
        created_at: event.created_at,
    });
    v.state.stage = state_leader_lock_spend::Stage::Prepared;
    a.guard(e)?;
    persist(a, e).await?;
    a.guard(e)?;
    let v = e.v6_mut()?;
    Ok(PublicResult::LockSpendPrepared(v.state.metadata()))
}
