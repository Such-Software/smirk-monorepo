//! V5 preserves the same live leader custody and exposes only recovery digests.
use super::*;
#[derive(Serialize, Deserialize, PartialEq, Eq)]
pub(super) enum Stage {
    Reserved,
    Started,
    Prepared,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct State {
    version: u8,
    session: [u8; 32],
    pub(super) revision: u64,
    pub(super) own: state_leader::State,
    pub(super) binding: leader_recovery::Binding,
    pub(super) operation: [u8; 32],
    pub(super) intent: [u8; 32],
    pub(super) stage: Stage,
    pub(super) prepared: Option<leader_recovery::Prepared>,
}
pub(super) struct V5Engine {
    pub(super) original: Box<state_leader::V3Engine>,
    pub(super) state: State,
}
pub(super) struct StartedSeal<'a> {
    binding: &'a leader_recovery::Binding,
}
/// Borrows only the retained original custody after authenticated Started readback.
pub(in crate::basicswap) struct StartedLeaderRecovery<'a> {
    key: &'a [u8],
    spend: &'a [u8],
    binding: &'a leader_recovery::Binding,
    prior_message: &'a [u8; 32],
    prior_signature: &'a [u8],
}
type CompletionParts<'a> = (&'a [u8], &'a [u8], &'a [u8], &'a [u8; 32], &'a [u8]);
impl<'a> StartedLeaderRecovery<'a> {
    #[allow(clippy::needless_pass_by_value)] // Consume the private one-use Started seal.
    pub(super) fn from_custody(
        seal: StartedSeal<'a>,
        key: &'a [u8],
        spend: &'a [u8],
        prior_message: &'a [u8; 32],
        prior_signature: &'a [u8],
    ) -> Self {
        Self {
            key,
            spend,
            binding: seal.binding,
            prior_message,
            prior_signature,
        }
    }
    pub(super) fn signing_parts(&self) -> (&[u8], &[u8; 32], &[u8; 32], &[u8]) {
        (
            self.key,
            &self.binding.message,
            self.prior_message,
            self.prior_signature,
        )
    }
    pub(in crate::basicswap) fn completion_parts(&self) -> CompletionParts<'_> {
        (
            &self.binding.adaptor,
            &self.binding.kaf,
            &self.binding.y,
            &self.binding.message,
            self.spend,
        )
    }
}
impl State {
    pub(super) fn start(&self) -> Result<StartedLeaderRecovery<'_>> {
        if self.stage != Stage::Started || self.intent != intent(self) {
            return Err(Failure::Reserved);
        }
        Ok(self.own.start_recovery(StartedSeal {
            binding: &self.binding,
        }))
    }
}
fn operation(s: &State) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"Smirk/BasicSwap/v7/ltc-wow-mainnet/leader-recovery/op/v1\0");
    h.update(s.session);
    h.update(s.binding.source_v3);
    h.update(s.binding.accept);
    h.update(s.binding.msg3);
    h.update(s.binding.msg3_event);
    h.update(s.binding.payload);
    h.finalize().into()
}
fn intent(s: &State) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"Smirk/BasicSwap/v7/ltc-wow-mainnet/leader-recovery/bundle/v1\0");
    h.update(s.operation);
    h.update(s.binding.graph);
    h.update(s.binding.message);
    h.update(s.binding.offer_event);
    h.update(s.binding.ack_event);
    h.update(s.binding.owner_scope);
    h.update(s.binding.bid);
    h.update(s.binding.accept_event);
    h.update(hash(&s.own.signature));
    h.update(hash(&s.binding.follower_plain));
    h.update(hash(&s.binding.adaptor));
    h.update(hash(&s.binding.encrypted_msg3));
    h.update(s.binding.checked_at.to_be_bytes());
    h.update(s.binding.deadline.to_be_bytes());
    h.finalize().into()
}
pub(super) fn upgrade(
    mut original: Box<state_leader::V3Engine>,
    binding: leader_recovery::Binding,
) -> Result<V5Engine> {
    let own = original.state.take().ok_or(Failure::NotInitialized)?;
    binding.validate(&own, &original.admission.session)?;
    let mut state = State {
        version: if original.admission.public.maker.reverse() {9} else {5},
        session: original.admission.session.digest(),
        revision: own.revision,
        own,
        binding,
        operation: [0; 32],
        intent: [0; 32],
        stage: Stage::Reserved,
        prepared: None,
    };
    state.operation = operation(&state);
    state.intent = intent(&state);
    Ok(V5Engine { original, state })
}
fn aad(session: &ImmutableSession) -> Vec<u8> {
    let mut bytes = if session.direction==super::super::negotiation::Direction::WowForLtc {
        b"Smirk/reverse-requester-leader/recovery-checkpoint/v1\0".to_vec()
    } else {b"Smirk/native-leader/recovery-checkpoint/v5\0".to_vec()};
    bytes.extend_from_slice(&session.digest());
    bytes
}
pub(super) fn encode(
    v: &mut V5Engine,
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
    original: &leader_admission::AdmittedLeaderBid,
) -> Result<State> {
    let s: State = checkpoint::decode(raw, protector, &aad(&original.session))
        .map_err(|_| Failure::Encoding)?;
    validate_observed(&s, original)?;
    Ok(s)
}
pub(super) fn validate_observed(
    s: &State,
    original: &leader_admission::AdmittedLeaderBid,
) -> Result<()> {
    if !s.own.recovery_peer_matches(&original.peer_view) { return Err(Failure::Identity); }
    validate_historical(s, &original.session, &original.public)
}
pub(super) fn validate_historical(s: &State, session: &ImmutableSession, public: &leader_admission::LeaderPublicContext) -> Result<()> {
    state_leader::validate_observed(&s.own, session, public)?;
    if s.version != if public.maker.reverse() {9} else {5}
        || s.session != session.digest()
        || s.revision <= s.own.revision
        || s.operation != operation(s)
        || s.intent != intent(s)
    {
        return Err(Failure::Identity);
    }
    s.binding.validate(&s.own, session)?;
    match (&s.stage, &s.prepared) {
        (Stage::Prepared, Some(p)) => p.validate(&s.own, &s.binding)?,
        (Stage::Reserved | Stage::Started, None) => (),
        _ => return Err(Failure::Identity),
    }
    Ok(())
}
#[cfg(feature = "basicswap-owned-leader-recovery")]
pub(super) fn decode_historical(raw: &[u8], protector: &[u8; 32], session: &ImmutableSession, public: &leader_admission::LeaderPublicContext) -> Result<State> {
    let state = checkpoint::decode(raw, protector, &aad(session)).map_err(|_| Failure::Encoding)?;
    validate_historical(&state, session, public)?;
    Ok(state)
}
pub(super) async fn open_observation_v5<S: AsyncFencedStore>(
    store: &S,
    protector: &[u8; 32],
    original: &leader_admission::AdmittedLeaderBid,
) -> Result<leader_recovery::RecoveryMetadata> {
    let raw = bounded(
        store
            .open_observation(state_leader::namespace(&original.session), OperationId(1))
            .await
            .map_err(Failure::Storage)?,
    )?;
    let s = decode(&raw, protector, original)?;
    Ok(leader_recovery::RecoveryMetadata {
        operation: s.operation,
        graph: s.binding.graph,
        prepared: s
            .prepared
            .as_ref()
            .map_or([0; 32], leader_recovery::Prepared::digest),
    })
}

#[cfg(test)]
pub(super) fn test_aad(session: &ImmutableSession) -> Vec<u8> {
    aad(session)
}

#[cfg(test)]
pub(super) fn test_reseal_semantic(
    value: serde_json::Value,
    session: &ImmutableSession,
    protector: &[u8; 32],
    rng: &mut impl CryptoRngCore,
) -> Vec<u8> {
    let mut state: State = serde_json::from_value(value).unwrap();
    state.operation = operation(&state);
    state.intent = intent(&state);
    checkpoint::encode(&state, protector, &aad(session), rng).unwrap()
}
