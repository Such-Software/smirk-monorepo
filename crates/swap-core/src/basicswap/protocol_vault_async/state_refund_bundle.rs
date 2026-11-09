//! V4 is a one-way replacement of the same live v2 record and fence.
use super::*;
use refund_admission::{BoundRefund, RefundHostContext};
#[derive(Serialize, Deserialize, PartialEq, Eq)]
pub(super) enum Stage {
    Reserved,
    Started,
    Committed,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct State {
    version: u8,
    session: [u8; 32],
    pub(super) source_v2: [u8; 32],
    pub(super) revision: u64,
    pub(super) own: state_v2::State,
    pub(super) bound: BoundRefund,
    pub(super) operation: [u8; 32],
    pub(super) intent: [u8; 32],
    pub(super) stage: Stage,
    pub(super) plain: Zeroizing<Vec<u8>>,
    pub(super) adaptor: Zeroizing<Vec<u8>>,
    pub(super) envelope: Option<refund_materializer::StoredRefundEnvelope>,
    #[cfg(feature = "basicswap-owned-follower")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) lock_spend: Option<refund_materializer::StoredLockSpend>,
    #[cfg(feature="basicswap-owned-follower")]
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub(super) follower_claim: Option<super::follower_claim::StoredClaim>,
    #[cfg(feature="basicswap-owned-follower")]
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub(super) ltc_lock_evidence: Option<super::follower_funding::StoredLtcLockEvidence>,
}
pub(super) struct V4Engine {
    pub(super) original: Box<state_v2::V2Engine>,
    pub(super) host: Rc<dyn RefundHostContext>,
    pub(super) state: State,
    pub(super) authoring_completed: bool,
}
impl V4Engine {
    pub(super) fn live_deadline(&self) -> u64 {
        if self.authoring_completed { self.state.bound.continuation_until() } else { self.state.bound.deadline }
    }
}
/// An unforgeable continuation token minted only after BundleStarted readback.
pub(in crate::basicswap) struct StartedRefundBundle {
    key: Zeroizing<[u8; 32]>,
    plain_message: [u8; 32],
    b2: [u8; 448],
}
pub(super) struct StartedSeal {
    message: [u8; 32],
    b2: [u8; 448],
    key: [u8; 33],
}
impl StartedRefundBundle {
    #[allow(clippy::needless_pass_by_value)] // Consume the unforgeable Started seal.
    pub(super) fn from_custody(seal: StartedSeal, key: &[u8], public: &[u8]) -> Result<Self> {
        if public != seal.key {
            return Err(Failure::Identity);
        }
        Ok(Self {
            key: Zeroizing::new(key.try_into().map_err(|_| Failure::Identity)?),
            plain_message: seal.message,
            b2: seal.b2,
        })
    }
    pub(in crate::basicswap) fn statement(&self) -> &[u8; 448] {
        &self.b2
    }
    pub(super) fn plain_parts(&self) -> (&[u8; 32], &[u8; 32]) {
        (&self.key, &self.plain_message)
    }
    pub(in crate::basicswap) fn into_adaptor_key(self) -> Zeroizing<[u8; 32]> {
        self.key
    }
}
impl State {
    pub(super) fn start(&self) -> Result<StartedRefundBundle> {
        if self.stage != Stage::Started || self.intent != intent(self) {
            return Err(Failure::Reserved);
        }
        let seal = StartedSeal {
            message: self.bound.sighash,
            b2: self
                .bound
                .b2
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            key: self
                .own
                .public
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
        };
        self.own.start_refund(seal)
    }
}
fn operation(s: &State) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"Smirk/BasicSwap/v7/ltc-wow-mainnet/follower-refund/op/v1\0");
    for b in [
        s.own.operation.as_slice(),
        s.session.as_slice(),
        s.bound.bid.as_slice(),
        s.bound.accept.as_slice(),
        hash(&s.bound.b2).as_slice(),
        s.bound.approval.as_slice(),
    ] {
        h.update(b);
    }
    if let Some(binding) = s.bound.active_binding() {
        h.update(b"Smirk/native-follower/active-refund/v1\0"); h.update(binding);
    }
    h.finalize().into()
}
fn intent(s: &State) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"Smirk/BasicSwap/v7/ltc-wow-mainnet/follower-refund/bundle/v1\0");
    h.update(1u32.to_be_bytes());
    for b in [
        s.operation.as_slice(),
        s.session.as_slice(),
        s.own.outbox_scope.as_slice(),
        s.own.connection.as_slice(),
        s.own.refund_offer_event().as_slice(),
        s.bound.bid.as_slice(),
        s.bound.accept.as_slice(),
        s.own.public.as_slice(),
        s.bound.kal.as_slice(),
        s.bound.y.as_slice(),
        s.bound.graph.as_slice(),
        s.bound.sighash.as_slice(),
        hash(&s.bound.b2).as_slice(),
        hash(&s.bound.leader_signature).as_slice(),
        s.bound.own_proof.as_slice(),
        s.bound.peer_proof.as_slice(),
        s.bound.approval.as_slice(),
    ] {
        h.update(b);
    }
    h.update(s.bound.deadline.to_be_bytes());
    if let Some(binding) = s.bound.active_binding() {
        h.update(b"Smirk/native-follower/active-refund/v1\0"); h.update(binding);
    }
    h.finalize().into()
}
pub(super) fn upgrade(
    mut original: Box<state_v2::V2Engine>,
    bound: BoundRefund,
    source_v2: [u8; 32],
    host: Rc<dyn RefundHostContext>,
) -> Result<V4Engine> {
    if source_v2 == [0; 32] || original.workspace.is_some() {
        return Err(Failure::Identity);
    }
    if let Some(policy)=original.admission.active_policy() {
        policy.bind_first_refund(bound.active_binding().ok_or(Failure::Identity)?).map_err(Failure::Protocol)?;
    }
    let own = original.state.take().ok_or(Failure::NotInitialized)?;
    if own.stage != state_v2::Stage::Committed {
        return Err(Failure::Reserved);
    }
    let mut state = State {
        version: if original.admission.reverse_bid().is_some() {8} else {4},
        session: original.admission.session.digest(),
        source_v2,
        revision: own.revision,
        own,
        bound,
        operation: [0; 32],
        intent: [0; 32],
        stage: Stage::Reserved,
        plain: Zeroizing::new(Vec::new()),
        adaptor: Zeroizing::new(Vec::new()),
        envelope: None,
        #[cfg(feature = "basicswap-owned-follower")]
        lock_spend: None,
        #[cfg(feature="basicswap-owned-follower")]
        follower_claim: None,
        #[cfg(feature="basicswap-owned-follower")]
        ltc_lock_evidence: None,
    };
    state.operation = operation(&state);
    state.intent = intent(&state);
    if state.operation == [0; 32] || state.intent == [0; 32] {
        return Err(Failure::Identity);
    }
    Ok(V4Engine {
        original,
        host,
        state,
        authoring_completed: false,
    })
}
fn aad(session: &ImmutableSession) -> Vec<u8> {
    let mut v = if session.direction==super::super::negotiation::Direction::WowForLtc {
        b"Smirk/BasicSwap/v7/mainnet/reverse-maker-follower/refund-checkpoint/v1\0".to_vec()
    } else {b"Smirk/BasicSwap/v7/mainnet/protocol-vault/async-checkpoint/v4\0".to_vec()};
    v.extend_from_slice(&session.digest());
    v
}
pub(super) fn encode(
    v: &mut V4Engine,
    protector: &[u8; 32],
    rng: &mut impl CryptoRngCore,
) -> Result<(Vec<u8>, u64)> {
    v.state.revision = v.state.revision.checked_add(1).ok_or(Failure::Revision)?;
    Ok((
        checkpoint::encode(
            &v.state,
            protector,
            &aad(&v.original.admission.session),
            rng,
        )
        .map_err(|_| Failure::Encoding)?,
        v.state.revision,
    ))
}
pub(super) fn decode(
    raw: &[u8],
    protector: &[u8; 32],
    original: &admission::AdmittedPreBid,
) -> Result<State> {
    decode_inner(raw,protector,original,true,None)
}
#[cfg(feature="basicswap-owned-follower")]
pub(super) fn decode_parent(raw:&[u8],protector:&[u8;32],original:&admission::AdmittedPreBid)->Result<State> {
    decode_inner(raw,protector,original,false,None)
}
#[cfg(feature="basicswap-owned-follower")]
pub(super) fn decode_parent_with_messages(raw:&[u8],protector:&[u8;32],original:&admission::AdmittedPreBid,messages:&dyn materializer::ProtocolMessaging)->Result<State> {
    decode_inner(raw,protector,original,false,Some(messages))
}
#[cfg(feature="basicswap-owned-follower")]
pub(super) fn decode_with_messages(raw:&[u8],protector:&[u8;32],original:&admission::AdmittedPreBid,messages:&dyn materializer::ProtocolMessaging)->Result<State>{
    decode_inner(raw,protector,original,true,Some(messages))
}
fn decode_inner(raw:&[u8],protector:&[u8;32],original:&admission::AdmittedPreBid,_allow_child:bool,_messages:Option<&dyn materializer::ProtocolMessaging>)->Result<State> {
    let s: State = checkpoint::decode(raw, protector, &aad(&original.session))
        .map_err(|_| Failure::Encoding)?;
    state_v2::validate_observed(
        &s.own,
        &original.session,
        original.offer_event,
        original.checked_at,
        original.route.scope,
        original.route.connection,
    )?;
    state_v2::validate_negotiation(&s.own, original)?;
    s.bound.validate_active(original)?;
    if s.version != if original.reverse_bid().is_some() {8} else {4}
        || s.session != original.session.digest()
        || s.source_v2 == [0; 32]
        || s.revision <= s.own.revision
        || s.operation != operation(&s)
        || s.intent != intent(&s)
        || s.own.stage != state_v2::Stage::Committed
        || s.bound.bid != original.reverse_bid().unwrap_or(s.own.envelopes[0].id)
        || s.bound.bid_event != s.own.envelopes[0].event_id
        || s.bound.own_proof != hash(&s.own.proof)
        || s.bound.checked_at < original.checked_at
        || s.bound.checked_at >= s.bound.deadline
        || s.bound.deadline > original.session.deadline
        || !super::super::otves_statement::stored_shape(&s.bound.b2)
        || s.bound.b2[318..351] != s.own.public
        || s.bound.b2[351..384] != s.bound.y
        || s.bound.b2[416..448] != s.bound.graph
        || s.bound.encrypted_accept.len() != 5
    {
        return Err(Failure::Identity);
    }
    if original.active_policy().is_some() {
        #[cfg(feature="basicswap-owned-follower")]
        s.bound.validate_active_transcript(original,&s.own,_messages.ok_or(Failure::Identity)?)?;
        #[cfg(not(feature="basicswap-owned-follower"))]
        return Err(Failure::Identity);
    }
    if s.bound.deadline > s.bound.statement_deadline
        || s.bound.statement_deadline > s.own.envelopes[0].valid_until
    {
        return Err(Failure::Identity);
    }
    super::super::otves_statement::validate_follower_refund_encoding(
        &s.bound.b2,
        &original.session,
        s.own
            .public
            .as_slice()
            .try_into()
            .map_err(|_| Failure::Identity)?,
        s.bound.bid,
        s.bound.accept,
        s.bound
            .y
            .as_slice()
            .try_into()
            .map_err(|_| Failure::Identity)?,
        s.bound.adaptor_sighash,
        s.bound.graph,
        s.bound.statement_deadline,
    )
    .map_err(Failure::Protocol)?;
    s.bound.check_joint(&s.own)?;
    plain_refund::verify(&s.bound.kal, &s.bound.sighash, &s.bound.leader_signature)?;
    if s.stage == Stage::Committed {
        plain_refund::verify(&s.own.public, &s.bound.sighash, &s.plain)?;
        super::super::verification::verify_ecdsa_otves(
            &s.adaptor,
            s.own.public.as_slice(),
            s.bound.y.as_slice(),
            s.bound.b2[384..416]
                .try_into()
                .map_err(|_| Failure::Identity)?,
        )
        .map_err(Failure::Protocol)?;
        refund_materializer::validate_stored(
            s.envelope.as_ref().ok_or(Failure::Identity)?,
            &s,
            &original.session,
        )?;
    } else if !s.plain.is_empty() || !s.adaptor.is_empty() || s.envelope.is_some() {
        return Err(Failure::Identity);
    }
    #[cfg(feature = "basicswap-owned-follower")]
    if let Some(receipt) = &s.lock_spend {
        if !_allow_child {return Err(Failure::Identity);}
        receipt.validate(&s, original)?;
        receipt.validate_parent(&s,protector,original,_messages.ok_or(Failure::Identity)?)?;
        receipt.validate_transcript(original,_messages.ok_or(Failure::Identity)?)?;
    }
    #[cfg(feature="basicswap-owned-follower")]
    { if !_allow_child && s.follower_claim.is_some(){return Err(Failure::Identity);}
      if let Some(claim)=&s.follower_claim {claim.validate(&s,original)?;claim.validate_transcript(original,_messages.ok_or(Failure::Identity)?)?;} }
    #[cfg(feature="basicswap-owned-follower")]
    if let Some(observation)=&s.ltc_lock_evidence {
        if !_allow_child {return Err(Failure::Identity);}
        observation.validate(&s,original)?;
    }
    Ok(s)
}
/// Observation decodes v4 in the original v2 namespace. It cannot construct an actor.
pub(super) async fn open_observation_v4<S: AsyncFencedStore>(
    store: &S,
    protector: &[u8; 32],
    original: &admission::AdmittedPreBid,
) -> Result<([u8; 32], [u8; 32], bool)> {
    let raw = store
        .open_observation(state_v2::namespace(&original.session), OperationId(1))
        .await
        .map_err(Failure::Storage)?;
    let s = decode(&bounded(raw)?, protector, original)?;
    Ok((s.source_v2, s.operation, s.stage == Stage::Committed))
}

#[cfg(test)]
pub(super) fn test_b2_mutations(v: &V4Engine, protector: &[u8; 32], rng: &mut impl CryptoRngCore) {
    let saved = Zeroizing::new(serde_json::to_vec(&v.state).unwrap());
    // Each encoded field is independently mutated, including role, routing,
    // parents, deadline, key, recipient, message and graph. Intent is recomputed.
    for index in [
        57, 61, 62, 63, 64, 96, 124, 152, 180, 213, 246, 278, 310, 318, 351, 384, 416,
    ] {
        let mut changed: State = serde_json::from_slice(&saved).unwrap();
        changed.bound.b2[index] ^= 1;
        changed.operation = operation(&changed);
        changed.intent = intent(&changed);
        let raw = checkpoint::encode(
            &changed,
            protector,
            &aad(&v.original.admission.session),
            rng,
        )
        .unwrap();
        assert!(
            decode(&raw, protector, &v.original.admission).is_err(),
            "B2 association mutation accepted"
        );
    }
}

#[cfg(feature="basicswap-owned-follower")]
pub(super) fn same_parent(child:&State,parent:&State)->Result<()> {
    if parent.lock_spend.is_some() || parent.follower_claim.is_some() || parent.ltc_lock_evidence.is_some() || parent.revision.checked_add(super::follower_claim::revision_offset(child)? )!=Some(child.revision) {return Err(Failure::Revision);}
    // Normalize only the permitted one-step revision and child addition; compare every other field.
    let bytes=Zeroizing::new(serde_json::to_vec(child).map_err(|_|Failure::Encoding)?);
    let mut normalized:State=serde_json::from_slice(&bytes).map_err(|_|Failure::Encoding)?;
    normalized.lock_spend=None;normalized.follower_claim=None;normalized.ltc_lock_evidence=None;normalized.revision=parent.revision;
    let current=Zeroizing::new(serde_json::to_vec(&normalized).map_err(|_|Failure::Encoding)?);
    let previous=Zeroizing::new(serde_json::to_vec(parent).map_err(|_|Failure::Encoding)?);
    if current.as_slice()!=previous.as_slice(){return Err(Failure::Identity);}
    Ok(())
}

#[cfg(all(test,feature="basicswap-owned-follower"))]
pub(super) fn test_active_mutations(v:&V4Engine,protector:&[u8;32],rng:&mut impl CryptoRngCore) {
    let original=&v.original.admission;let messaging=v.original.messaging.as_ref();
    let saved=Zeroizing::new(serde_json::to_vec(&v.state).unwrap());
    let raw=checkpoint::encode(&v.state,protector,&aad(&original.session),rng).unwrap();
    assert!(decode_with_messages(&raw,protector,original,messaging).is_ok());
    assert!(decode(&raw,protector,original).is_err(),"verifier-less observation cannot adopt active provenance");
    assert!(v.authoring_completed);
    assert!(raw.len()<checkpoint::MAX_CHECKPOINT_BYTES);
    for variant in 0..8 {
        let mut changed:State=serde_json::from_slice(&saved).unwrap();
        match variant {
            0=>changed.bound.approval[0]^=1,
            1=>changed.bound.graph[0]^=1,
            2=>changed.bound.accept[0]^=1,
            3=>changed.bound.peer_proof[0]^=1,
            4=>changed.bound.encrypted_accept.swap(1,2),
            5=>changed.bound.fee_from+=1,
            6=>changed.session[0]^=1,
            _=>changed.bound.statement_deadline-=1,
        }
        changed.bound.test_rebind_active(original);
        changed.operation=operation(&changed);changed.intent=intent(&changed);
        let raw=checkpoint::encode(&changed,protector,&aad(&original.session),rng).unwrap();
        assert!(decode_with_messages(&raw,protector,original,messaging).is_err(),"resealed active transcript mutation accepted: {variant}");
    }
    for variant in 0..5 {
        let mut changed:State=serde_json::from_slice(&saved).unwrap();
        let e=changed.envelope.as_mut().unwrap();
        e.bytes=messaging.test_signed_refund_header(original,&e.bytes,variant).unwrap();
        let event:super::super::envelope::Event=serde_json::from_slice(&e.bytes).unwrap();
        e.event_id=super::super::envelope::event_digest(&event).unwrap();
        let raw=checkpoint::encode(&changed,protector,&aad(&original.session),rng).unwrap();
        assert!(decode_with_messages(&raw,protector,original,messaging).is_err(),"signed header metadata substitution accepted: {variant}");
    }
}
