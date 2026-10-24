//! Version6 private candidate, same original grant and source ciphertext CAS.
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
    pub(super) previous: state_leader_recovery::State,
    pub(super) binding: leader_lock_spend::Binding,
    pub(super) operation: [u8; 32],
    pub(super) intent: [u8; 32],
    pub(super) stage: Stage,
    pub(super) prepared: Option<leader_lock_spend::Prepared>,
    #[cfg(feature = "basicswap-funded-leader")]
    #[serde(default, skip_serializing_if="Option::is_none")]
    pub(super) settlement_release: Option<super::leader_settlement::ReleaseStarted>,
}
pub(super) struct V6Engine {
    pub(super) original: Box<state_leader::V3Engine>,
    pub(super) state: State,
}
pub(super) struct StartedSeal<'a> {
    state: &'a State,
}
pub(in crate::basicswap) struct StartedLockSpendBundle<'a> {
    key: &'a [u8],
    state: &'a State,
}
impl<'a> StartedLockSpendBundle<'a> {
    #[allow(clippy::needless_pass_by_value)]
    pub(super) fn from_custody(seal: StartedSeal<'a>, key: &'a [u8]) -> Self {
        Self {
            key,
            state: seal.state,
        }
    }
    pub(in crate::basicswap) fn statement(&self) -> super::super::Result<&[u8; 448]> {
        self.state
            .binding
            .b2
            .as_slice()
            .try_into()
            .map_err(|_| super::super::Error("lock spend B2 length"))
    }
    pub(super) fn plain_parts(&self) -> (&[u8], &State) {
        (self.key, self.state)
    }
    pub(in crate::basicswap) fn key(&self) -> &[u8] {
        self.key
    }
}
impl State {
    pub(super) fn start(&self) -> Result<StartedLockSpendBundle<'_>> {
        if self.stage != Stage::Started || self.intent != intent(self) {
            return Err(Failure::Reserved);
        }
        Ok(self
            .previous
            .own
            .start_lock_spend(StartedSeal { state: self }))
    }
    pub(super) fn metadata(&self) -> leader_lock_spend::Metadata {
        leader_lock_spend::Metadata {
            operation: self.operation,
            graph: self.binding.graph,
            prepared: self.prepared.as_ref().map_or([0; 32], |p| {
                p.digest(&self.binding, self.operation, self.intent)
            }),
        }
    }
}
fn operation(s: &State) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"Smirk/BasicSwap/v7/ltc-wow-mainnet/leader-lock-spend/op/v1\0");
    h.update(s.session);
    h.update(s.binding.source_v5);
    h.update(s.previous.operation);
    h.update(s.binding.msg3);
    h.finalize().into()
}
fn intent(s: &State) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"Smirk/BasicSwap/v7/ltc-wow-mainnet/leader-lock-spend/bundle/v1\0");
    h.update(s.operation);
    h.update(serde_json::to_vec(&s.binding).expect("bounded binding"));
    h.update(s.previous.intent);
    h.update(s.binding.prior_prepared);
    h.finalize().into()
}
pub(super) fn upgrade(
    v: Box<state_leader_recovery::V5Engine>,
    binding: leader_lock_spend::Binding,
) -> Result<V6Engine> {
    binding.validate(&v.state, &v.original.admission.session)?;
    let mut s = State {
        version: 6,
        session: v.original.admission.session.digest(),
        revision: v.state.revision,
        previous: v.state,
        binding,
        operation: [0; 32],
        intent: [0; 32],
        stage: Stage::Reserved,
        prepared: None,
        #[cfg(feature = "basicswap-funded-leader")]
        settlement_release: None,
    };
    s.operation = operation(&s);
    s.intent = intent(&s);
    Ok(V6Engine {
        original: v.original,
        state: s,
    })
}
fn aad(s: &ImmutableSession) -> Vec<u8> {
    let mut out = b"Smirk/native-leader/lock-spend-checkpoint/v6\0".to_vec();
    out.extend_from_slice(&s.digest());
    out
}
pub(super) fn encode(
    v: &mut V6Engine,
    p: &[u8; 32],
    rng: &mut impl CryptoRngCore,
) -> Result<(Vec<u8>, u64)> {
    v.state.revision = v.state.revision.checked_add(1).ok_or(Failure::Revision)?;
    Ok((
        checkpoint::encode(&v.state, p, &aad(&v.original.admission.session), rng)
            .map_err(|_| Failure::Encoding)?,
        v.state.revision,
    ))
}
pub(super) fn decode(
    raw: &[u8],
    p: &[u8; 32],
    a: &leader_admission::AdmittedLeaderBid,
) -> Result<State> {
    let s: State = checkpoint::decode(raw, p, &aad(&a.session)).map_err(|_| Failure::Encoding)?;
    state_leader_recovery::validate_observed(&s.previous, a)?;
    if s.version != 6
        || s.session != a.session.digest()
        || s.revision <= s.previous.revision
        || s.operation != operation(&s)
        || s.intent != intent(&s)
    {
        return Err(Failure::Identity);
    }
    s.binding.validate(&s.previous, &a.session)?;
    match (&s.stage, &s.prepared) {
        (Stage::Prepared, Some(p)) => p.validate(&s, &a.session)?,
        (Stage::Reserved | Stage::Started, None) => (),
        _ => return Err(Failure::Identity),
    }
    #[cfg(feature = "basicswap-funded-leader")]
    if let Some(release) = &s.settlement_release { release.validate(&s, &a.session)?; }
    Ok(s)
}
pub(super) async fn open_observation<S: AsyncFencedStore>(
    store: &S,
    p: &[u8; 32],
    a: &leader_admission::AdmittedLeaderBid,
) -> Result<leader_lock_spend::Metadata> {
    let raw = bounded(
        store
            .open_observation(state_leader::namespace(&a.session), OperationId(1))
            .await
            .map_err(Failure::Storage)?,
    )?;
    Ok(decode(&raw, p, a)?.metadata())
}
#[cfg(test)]
pub(super) fn test_reseal(
    value: serde_json::Value,
    p: &[u8; 32],
    a: &leader_admission::AdmittedLeaderBid,
    rng: &mut impl CryptoRngCore,
) -> Vec<u8> {
    let mut s: State = serde_json::from_value(value).unwrap();
    s.operation = operation(&s);
    s.intent = intent(&s);
    checkpoint::encode(&s, p, &aad(&a.session), rng).unwrap()
}
