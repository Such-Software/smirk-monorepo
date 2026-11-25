//! Explicit LeaderV3, integrated with the shared fenced async engine.
use super::super::dleag252_primitives::producer::PreparedDleagWorkspace;
use super::*;
use curve25519_dalek::{
    constants::ED25519_BASEPOINT_POINT, edwards::CompressedEdwardsY, scalar::Scalar as EdScalar,
    traits::IsIdentity,
};
use k256::{
    elliptic_curve::{
        sec1::ToSec1Point,
        subtle::{Choice, ConditionallySelectable, ConstantTimeEq, ConstantTimeLess},
        PrimeField,
    },
    ProjectivePoint, Scalar,
};
use leader_admission::{AdmittedLeaderBid, LeaderPublicContext, ResolvedGraph};

// Read-only checkpoint comparison for the fixed private browser history capability.
#[cfg(any(all(test, feature = "basicswap-owned-reverse"), feature = "browser-owned-reverse"))]
#[path = "historical_created.rs"]
pub(super) mod historical_created;
#[derive(Serialize, Deserialize, PartialEq, Eq)]
pub(super) enum Stage {
    Created,
    ProofStarted,
    ProofCommitted,
    RefundStarted,
    RefundCommitted,
    Committed,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct State {
    version: u8,
    session: [u8; 32],
    pub(super) context: LeaderPublicContext,
    pub(super) revision: u64,
    created_at: u64,
    signing: Zeroizing<Vec<u8>>,
    spend: Zeroizing<Vec<u8>>,
    pub(super) view: Zeroizing<Vec<u8>>,
    peer_view: Zeroizing<Vec<u8>>,
    seed: Zeroizing<Vec<u8>>,
    pub(super) proof_operation: [u8; 32],
    pub(super) refund_operation: [u8; 32],
    pub(super) public: Vec<u8>,
    p: Vec<u8>,
    q: [u8; 32],
    proof_intent: [u8; 32],
    pub(super) refund_intent: Option<[u8; 32]>,
    pub(super) stage: Stage,
    pub(super) graph: ResolvedGraph,
    pub(super) proof: Zeroizing<Vec<u8>>,
    pub(super) signature: Zeroizing<Vec<u8>>,
    pub(super) envelopes: Vec<leader_materializer::StoredLeaderEnvelope>,
}
pub(super) struct V3Engine {
    pub(super) admission: AdmittedLeaderBid,
    pub(super) messaging: Box<dyn leader_materializer::LeaderProtocolMessaging>,
    pub(super) workspace: Option<PreparedDleagWorkspace>,
    pub(super) state: Option<State>,
}
pub(in crate::basicswap) struct StartedLeaderProof {
    spend: Zeroizing<[u8; 32]>,
    seed: Zeroizing<[u8; 32]>,
    context: [u8; 32],
}
impl StartedLeaderProof {
    pub(super) fn new(s: &State) -> Result<Self> {
        if s.stage != Stage::ProofStarted {
            return Err(Failure::Reserved);
        }
        Ok(Self {
            spend: Zeroizing::new(
                s.spend
                    .as_slice()
                    .try_into()
                    .map_err(|_| Failure::Identity)?,
            ),
            seed: Zeroizing::new(
                s.seed
                    .as_slice()
                    .try_into()
                    .map_err(|_| Failure::Identity)?,
            ),
            context: s.proof_intent,
        })
    }
    pub(in crate::basicswap) fn into_parts(
        self,
    ) -> (Zeroizing<[u8; 32]>, Zeroizing<[u8; 32]>, [u8; 32]) {
        (self.spend, self.seed, self.context)
    }
}
pub(super) struct StartedLeaderRefund {
    key: Zeroizing<[u8; 32]>,
    message: [u8; 32],
}
impl StartedLeaderRefund {
    pub(super) fn new(s: &State, session: &ImmutableSession) -> Result<Self> {
        if s.stage != Stage::RefundStarted || s.refund_intent != Some(refund_intent(s, session)?) {
            return Err(Failure::Reserved);
        }
        Ok(Self {
            key: Zeroizing::new(
                s.signing
                    .as_slice()
                    .try_into()
                    .map_err(|_| Failure::Identity)?,
            ),
            message: s.graph.sighash,
        })
    }
    pub(super) fn into_parts(self) -> (Zeroizing<[u8; 32]>, [u8; 32]) {
        (self.key, self.message)
    }
}
fn scalars(bytes: &[u8]) -> Result<(Scalar, EdScalar)> {
    let be: [u8; 32] = bytes.try_into().map_err(|_| Failure::Identity)?;
    let a = Option::<Scalar>::from(Scalar::from_repr(be.into())).ok_or(Failure::Identity)?;
    let mut le = be;
    le.reverse();
    Ok((a, EdScalar::from_bytes_mod_order(le)))
}
fn sample(rng: &mut impl CryptoRngCore, minimum: u32) -> Result<Zeroizing<[u8; 32]>> {
    let mut candidates = [Zeroizing::new([0u8; 32]), Zeroizing::new([0u8; 32])];
    for x in &mut candidates {
        rng.try_fill_bytes(x.as_mut())
            .map_err(|_| Failure::Entropy)?;
        x[0] &= 15;
    }
    let valid = |x: &[u8; 32]| {
        let upper = x[..28].iter().fold(0u8, |a, b| a | b);
        let n = u32::from_be_bytes(x[28..].try_into().expect("fixed"));
        !upper.ct_eq(&0) | !n.ct_lt(&minimum)
    };
    let a = valid(&candidates[0]);
    let b = valid(&candidates[1]);
    let mut out = Zeroizing::new([0; 32]);
    for i in 0..32 {
        out[i] = u8::conditional_select(&candidates[1][i], &candidates[0][i], a);
    }
    if !bool::from(a | b) {
        return Err(Failure::Entropy);
    }
    Ok(out)
}
fn separated(a: &[u8; 32], x: &[u8; 32], v: &[u8; 32], seed: &[u8; 32]) -> Result<()> {
    let aa = scalars(a)?;
    let xx = scalars(x)?;
    let vv = scalars(v)?;
    let values = [aa, xx, vv];
    let mut bad = Choice::from(0);
    for i in 0..3 {
        for j in 0..i {
            bad |= values[i].0.ct_eq(&values[j].0)
                | values[i].0.ct_eq(&-values[j].0)
                | values[i].1.ct_eq(&values[j].1)
                | values[i].1.ct_eq(&-values[j].1);
        }
    }
    for (q, e) in values {
        for q in [q, -q] {
            let mut b: [u8; 32] = q.to_bytes().into();
            bad |= seed.ct_eq(&b);
            b.reverse();
            bad |= seed.ct_eq(&b);
        }
        for e in [e, -e] {
            let mut b = e.to_bytes();
            bad |= seed.ct_eq(&b);
            b.reverse();
            bad |= seed.ct_eq(&b);
        }
    }
    if bool::from(bad) {
        return Err(Failure::RoleAlias);
    }
    Ok(())
}
fn proof_intent(
    session: &ImmutableSession,
    c: &LeaderPublicContext,
    op: &[u8; 32],
    public: &[u8],
    p: &[u8],
    q: &[u8; 32],
) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"Smirk/BasicSwap/v7/ltc-wow-mainnet/dleag252/intent/v1\0");
    h.update(session.digest());
    h.update(c.offer_event);
    h.update([3, 1]);
    h.update(c.bid_id);
    h.update(op);
    h.update(public);
    h.update(p);
    h.update(q);
    h.finalize().into()
}
pub(super) fn refund_intent(s: &State, session: &ImmutableSession) -> Result<[u8; 32]> {
    if s.proof.len() != 48893 {
        return Err(Failure::Identity);
    }
    let c = &s.context;
    let mut h = Sha256::new();
    h.update(b"Smirk/BasicSwap/v7/ltc-wow-mainnet/leader-refund/intent/v1\0");
    h.update(1u32.to_be_bytes());
    h.update(session.digest());
    h.update(c.template.commitment());
    h.update(c.owner_scope);
    h.update(c.ack_event);
    h.update(c.offer_event);
    h.update(c.bid_id);
    h.update(c.bid_id);
    h.update(session.leader_messaging);
    h.update(session.follower_messaging);
    h.update(session.leader_route);
    h.update(session.follower_route);
    h.update(&s.public);
    h.update(&c.kaf);
    h.update(s.graph.digest);
    h.update(s.graph.sighash);
    h.update(hash(&s.proof));
    h.update(c.peer_proof);
    h.update(session.deadline.to_be_bytes());
    Ok(h.finalize().into())
}
pub(super) fn create(v: &mut V3Engine, now: u64, rng: &mut impl CryptoRngCore) -> Result<()> {
    if v.workspace.is_some() || v.state.is_some() {
        return Err(Failure::AlreadyInitialized);
    }
    v.workspace = Some(PreparedDleagWorkspace::new().map_err(Failure::Protocol)?);
    let mut signing = Zeroizing::new([0; 32]);
    let mut public = None;
    for _ in 0..1024 {
        rng.try_fill_bytes(signing.as_mut())
            .map_err(|_| Failure::Entropy)?;
        if let Ok(k) = SigningKey::from_slice(signing.as_ref()) {
            public = Some(k.verifying_key().to_sec1_point(true).as_bytes().to_vec());
            break;
        }
    }
    let public = public.ok_or(Failure::Entropy)?;
    let spend = sample(rng, 65536)?;
    let view = sample(rng, 9)?;
    let mut seed = Zeroizing::new([0; 32]);
    rng.try_fill_bytes(seed.as_mut())
        .map_err(|_| Failure::Entropy)?;
    separated(&signing, &spend, &view, &seed)?;
    let mut proof_operation = [0; 32];
    let mut refund_operation = [0; 32];
    rng.try_fill_bytes(&mut proof_operation)
        .map_err(|_| Failure::Entropy)?;
    rng.try_fill_bytes(&mut refund_operation)
        .map_err(|_| Failure::Entropy)?;
    if proof_operation == [0; 32]
        || refund_operation == [0; 32]
        || proof_operation == refund_operation
    {
        return Err(Failure::Entropy);
    }
    let (x, xe) = scalars(spend.as_ref())?;
    let p = (ProjectivePoint::GENERATOR * x)
        .to_affine()
        .to_sec1_point(true)
        .as_bytes()
        .to_vec();
    let q = (ED25519_BASEPOINT_POINT * xe).compress().to_bytes();
    let c = &v.admission.public;
    check_joint(c, &public, &q, &view, &v.admission.peer_view)?;
    let context = proof_intent(&v.admission.session, c, &proof_operation, &public, &p, &q);
    let graph = c.template.resolve(
        &c.maker,
        public
            .as_slice()
            .try_into()
            .map_err(|_| Failure::Identity)?,
        c.kaf.as_slice().try_into().map_err(|_| Failure::Identity)?,
        c.destination,
    )?;
    v.state = Some(State {
        version: if v.admission.public.maker.reverse() {7} else {3},
        session: v.admission.session.digest(),
        context: c.clone(),
        revision: 0,
        created_at: now,
        signing: Zeroizing::new(signing.to_vec()),
        spend: Zeroizing::new(spend.to_vec()),
        view: Zeroizing::new(view.to_vec()),
        peer_view: Zeroizing::new(v.admission.peer_view.to_vec()),
        seed: Zeroizing::new(seed.to_vec()),
        proof_operation,
        refund_operation,
        public,
        p,
        q,
        proof_intent: context,
        refund_intent: None,
        stage: Stage::Created,
        graph,
        proof: Zeroizing::new(Vec::new()),
        signature: Zeroizing::new(Vec::new()),
        envelopes: Vec::new(),
    });
    Ok(())
}
pub(super) fn namespace(session: &ImmutableSession) -> Namespace {
    let mut h = Sha256::new();
    h.update(if !session.direction.utxo_first() {
        b"Smirk/reverse-requester-leader/protocol-namespace/v1\0".as_slice()
    } else {b"Smirk/protocol-vault/async-namespace/v3\0".as_slice()});
    h.update(session.digest());
    Namespace(h.finalize().into())
}
fn aad(session: &ImmutableSession) -> Vec<u8> {
    let mut b = if !session.direction.utxo_first() {
        b"Smirk/BasicSwap/v7/mainnet/reverse-requester-leader/checkpoint/v1\0".to_vec()
    } else { b"Smirk/BasicSwap/v7/mainnet/protocol-vault/async-checkpoint/v3\0".to_vec() };
    b.extend_from_slice(&session.digest());
    b
}
pub(super) fn encode(
    v: &mut V3Engine,
    protector: &[u8; 32],
    rng: &mut impl CryptoRngCore,
) -> Result<(Vec<u8>, u64)> {
    let s = v.state.as_mut().ok_or(Failure::NotInitialized)?;
    s.revision = s.revision.checked_add(1).ok_or(Failure::Revision)?;
    Ok((
        checkpoint::encode(s, protector, &aad(&v.admission.session), rng)
            .map_err(|_| Failure::Encoding)?,
        s.revision,
    ))
}
pub(super) fn decode(raw: &[u8], protector: &[u8; 32], v: &V3Engine) -> Result<State> {
    let s = decode_observed(raw, protector, &v.admission.session, &v.admission.public)?;
    if s.peer_view.as_slice() != v.admission.peer_view.as_slice() {
        return Err(Failure::Identity);
    }
    Ok(s)
}
fn decode_observed(
    raw: &[u8],
    protector: &[u8; 32],
    session: &ImmutableSession,
    c: &LeaderPublicContext,
) -> Result<State> {
    let s: State =
        checkpoint::decode(raw, protector, &aad(session)).map_err(|_| Failure::Encoding)?;
    validate_observed(&s, session, c)?;
    Ok(s)
}
pub(super) fn validate_observed(
    s: &State,
    session: &ImmutableSession,
    c: &LeaderPublicContext,
) -> Result<()> {
    if s.version != if !session.direction.utxo_first() {7} else {3}
        || c.maker.reverse() != (!session.direction.utxo_first())
        || s.session != session.digest()
        || &s.context != c
        || s.revision == 0
        || s.created_at < c.checked_at
        || s.created_at >= session.deadline
        || c.deadline != session.deadline
        || s.proof_operation == [0; 32]
        || s.refund_operation == [0; 32]
        || s.proof_operation == s.refund_operation
        || s.proof_intent != proof_intent(session, c, &s.proof_operation, &s.public, &s.p, &s.q)
        || s.peer_view.len() != 32
    {
        return Err(Failure::Identity);
    }
    let key = SigningKey::from_slice(&s.signing).map_err(|_| Failure::Identity)?;
    let (x, xe) = scalars(&s.spend)?;
    let _ = scalars(&s.view)?;
    if key.verifying_key().to_sec1_point(true).as_bytes() != s.public
        || (ProjectivePoint::GENERATOR * x)
            .to_affine()
            .to_sec1_point(true)
            .as_bytes()
            != s.p
        || (ED25519_BASEPOINT_POINT * xe).compress().to_bytes() != s.q
    {
        return Err(Failure::Identity);
    }
    let signing = s
        .signing
        .as_slice()
        .try_into()
        .map_err(|_| Failure::Identity)?;
    let spend = s
        .spend
        .as_slice()
        .try_into()
        .map_err(|_| Failure::Identity)?;
    let view = s
        .view
        .as_slice()
        .try_into()
        .map_err(|_| Failure::Identity)?;
    let seed = s
        .seed
        .as_slice()
        .try_into()
        .map_err(|_| Failure::Identity)?;
    separated(signing, spend, view, seed)?;
    if !scalar_range(spend, 65536) || !scalar_range(view, 9) {
        return Err(Failure::Identity);
    }
    check_joint(
        c,
        &s.public,
        &s.q,
        view,
        s.peer_view
            .as_slice()
            .try_into()
            .map_err(|_| Failure::Identity)?,
    )?;
    let resolved = c.template.resolve(
        &c.maker,
        s.public
            .as_slice()
            .try_into()
            .map_err(|_| Failure::Identity)?,
        c.kaf.as_slice().try_into().map_err(|_| Failure::Identity)?,
        c.destination,
    )?;
    if resolved != s.graph {
        return Err(Failure::Identity);
    }
    let proof_required = matches!(
        s.stage,
        Stage::ProofCommitted | Stage::RefundStarted | Stage::RefundCommitted | Stage::Committed
    );
    let refund_required = matches!(s.stage, Stage::RefundCommitted | Stage::Committed);
    if proof_required {
        super::super::verification::verify_dleag(&s.proof, &s.p, &s.q)
            .map_err(Failure::Protocol)?;
    } else if !s.proof.is_empty() {
        return Err(Failure::Identity);
    }
    if matches!(
        s.stage,
        Stage::RefundStarted | Stage::RefundCommitted | Stage::Committed
    ) {
        if s.refund_intent != Some(refund_intent(s, session)?) {
            return Err(Failure::Identity);
        }
    } else if s.refund_intent.is_some() {
        return Err(Failure::Identity);
    }
    if refund_required {
        plain_refund::verify(&s.public, &s.graph.sighash, &s.signature)?;
    } else if !s.signature.is_empty() {
        return Err(Failure::Identity);
    }
    if s.stage == Stage::Committed {
        leader_materializer::validate_stored(&s.envelopes, session, c, s.created_at)?;
    } else if !s.envelopes.is_empty() {
        return Err(Failure::Identity);
    }
    Ok(())
}
fn scalar_range(b: &[u8; 32], minimum: u32) -> bool {
    b[0] < 16
        && (b[..28].iter().any(|x| *x != 0)
            || u32::from_be_bytes(b[28..].try_into().expect("fixed")) >= minimum)
}
pub(super) struct ObservedV3 {
    pub(super) revision: u64,
    pub(super) stage: Stage,
    pub(super) signing_public: Vec<u8>,
}
pub(super) async fn open_observation_v3<S: AsyncFencedStore>(
    store: &S,
    protector: &[u8; 32],
    session: &ImmutableSession,
    c: &LeaderPublicContext,
) -> Result<ObservedV3> {
    let raw = bounded(
        store
            .open_observation(namespace(session), OperationId(1))
            .await
            .map_err(Failure::Storage)?,
    )?;
    let s = decode_observed(&raw, protector, session, c)?;
    Ok(ObservedV3 {
        revision: s.revision,
        stage: s.stage,
        signing_public: s.public,
    })
}

pub(super) fn check_joint(
    c: &LeaderPublicContext,
    kal: &[u8],
    q: &[u8; 32],
    view: &[u8; 32],
    peer: &[u8; 32],
) -> Result<()> {
    let local = leader_admission::peer_view_scalar(view)?;
    let remote = leader_admission::peer_view_scalar(peer)?;
    let mut sum = (local + remote).to_bytes();
    sum.reverse();
    leader_admission::peer_view_scalar(&sum)?;
    if local == remote || q == &c.peer_q || kal == c.kaf {
        return Err(Failure::RoleAlias);
    }
    // Additional local policy: a future combined WOW spend key must not be identity.
    let ql = CompressedEdwardsY(*q)
        .decompress()
        .ok_or(Failure::Identity)?;
    let qr = CompressedEdwardsY(c.peer_q)
        .decompress()
        .ok_or(Failure::Identity)?;
    if (ql + qr).is_identity() {
        return Err(Failure::RoleAlias);
    }
    Ok(())
}

#[cfg(feature = "basicswap-native-leader-recovery")]
impl State {
    pub(super) fn validate_recovery_nonce(
        &self,
        message: &[u8; 32],
        signature: &[u8],
    ) -> Result<()> {
        plain_refund::verify_recovery_nonce_pair(
            &self.signing,
            &self.graph.sighash,
            &self.signature,
            message,
            signature,
        )
    }
    pub(super) fn recovery_public(&self) -> &[u8] {
        &self.p
    }
    #[cfg(feature = "basicswap-owned-leader-recovery")]
    pub(super) fn recovery_peer_commitment(&self, session: &ImmutableSession, context: &str) -> [u8; 32] {
        super::owned_leader_recovery::peer_commitment(session, context, &self.peer_view)
    }
    pub(super) fn recovery_peer_matches(&self, peer: &[u8; 32]) -> bool {
        self.peer_view.as_slice() == peer
    }
    pub(super) fn start_recovery<'a>(
        &'a self,
        seal: state_leader_recovery::StartedSeal<'a>,
    ) -> state_leader_recovery::StartedLeaderRecovery<'a> {
        state_leader_recovery::StartedLeaderRecovery::from_custody(
            seal,
            &self.signing,
            &self.spend,
            &self.graph.sighash,
            &self.signature,
        )
    }
}

#[cfg(feature = "basicswap-native-lock-spend")]
impl State {
    pub(super) fn start_lock_spend<'a>(
        &'a self,
        seal: state_leader_lock_spend::StartedSeal<'a>,
    ) -> state_leader_lock_spend::StartedLockSpendBundle<'a> {
        state_leader_lock_spend::StartedLockSpendBundle::from_custody(seal, &self.signing)
    }
}

#[cfg(feature = "basicswap-native-lock-spend")]
impl State {
    pub(super) fn validate_lock_spend_bundle(
        &self,
        s: &state_leader_lock_spend::State,
        compact: &[u8],
        adaptor: &[u8],
    ) -> Result<()> {
        let values = plain_refund::validate_lock_spend_nonces_for(
            self.context.maker.terms().protocol_version,
            &s.binding.bid,
            &self.signing,
            &self.graph.sighash,
            &self.signature,
            &s.previous.binding.message,
            &s.previous
                .prepared
                .as_ref()
                .ok_or(Failure::Identity)?
                .leader_spend,
            compact,
        )?;
        super::super::otves_arithmetic::validate_stored_lock_nonces(
            &self.signing,
            &s.binding.b2,
            adaptor,
            &values,
        )
        .map_err(Failure::Protocol)
    }
}

#[cfg(feature = "basicswap-owned-leader-preparation")]
pub(super) fn funding_preview(v: &V3Engine, session: &ImmutableSession, checkpoint: [u8; 32]) -> Result<super::owned_leader_preparation::FundingPreview> {
    use bitcoin::{absolute::LockTime, consensus::deserialize, transaction::Version, Transaction};
    let s = v.state.as_ref().ok_or(Failure::NotInitialized)?;
    validate_observed(s, session, &v.admission.public)?;
    let tx: Transaction = deserialize(&s.graph.lock).map_err(|_| Failure::Encoding)?;
    if s.stage != Stage::Created || tx.version != Version::TWO || tx.lock_time != LockTime::ZERO || tx.output.is_empty() || tx.output.len() > 2
        || !tx.output[0].script_pubkey.is_p2wsh() || tx.output.get(1).is_some_and(|o| !o.script_pubkey.is_p2wpkh())
        || tx.input.iter().any(|i| i.sequence.0 != 0xfffffffd || !i.script_sig.is_empty() || !i.witness.is_empty()) {
        return Err(Failure::Identity);
    }
    Ok(super::owned_leader_preparation::FundingPreview {
        schema: 1, tag: "leader-prepared", unsigned_lock: s.graph.lock.clone(), lock_txid: tx.compute_txid().to_string(), lock_vout: 0,
        lock_output_script: tx.output[0].script_pubkey.as_bytes().to_vec(), lock_script: s.graph.lock_script.clone(), kal: s.public.clone(),
        graph_digest32: hex::encode(s.graph.digest), template_commitment32: hex::encode(s.context.template.commitment()),
        session32: hex::encode(session.digest()), store_namespace32: hex::encode(namespace(session).0), owner_scope32: hex::encode(s.context.owner_scope),
        maker_approval32: hex::encode(s.context.maker.commitment()), checkpoint_revision: s.revision.to_string(), checkpoint_digest32: hex::encode(checkpoint),
        valid_until: v.admission.public.admission_valid_until.unwrap_or(session.deadline).min(session.deadline), funding_ready: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand_core::{CryptoRng, RngCore};
    struct Script {
        values: std::collections::VecDeque<[u8; 32]>,
        calls: usize,
    }
    impl CryptoRng for Script {}
    impl RngCore for Script {
        fn next_u32(&mut self) -> u32 {
            panic!("scripted bytes only")
        }
        fn next_u64(&mut self) -> u64 {
            panic!("scripted bytes only")
        }
        fn fill_bytes(&mut self, b: &mut [u8]) {
            self.try_fill_bytes(b).unwrap()
        }
        fn try_fill_bytes(
            &mut self,
            b: &mut [u8],
        ) -> std::result::Result<(), rand_core::Error> {
            self.calls += 1;
            b.copy_from_slice(&self.values.pop_front().expect("no extra entropy"));
            Ok(())
        }
    }
    fn small(n: u32) -> [u8; 32] {
        let mut b = [0; 32];
        b[28..].copy_from_slice(&n.to_be_bytes());
        b
    }
    #[test]
    fn native_leader_two_candidates_select_first_and_never_repair_alias() {
        let a = small(70000);
        let x = small(80000);
        let v = small(90000);
        let seed = [0xab; 32];
        assert!(separated(&a, &x, &v, &seed).is_ok());
        let mut rng = Script {
            values: [x, small(100000)].into(),
            calls: 0,
        };
        let selected = sample(&mut rng, 65536).unwrap();
        assert_eq!(*selected, x);
        assert_eq!(rng.calls, 2);
        assert!(separated(&x, &selected, &v, &seed).is_err());
        assert_eq!(rng.calls, 2);
        let mut rng = Script {
            values: [small(1), x].into(),
            calls: 0,
        };
        assert_eq!(*sample(&mut rng, 65536).unwrap(), x);
        let mut rng = Script {
            values: [small(0), small(65535)].into(),
            calls: 0,
        };
        assert!(sample(&mut rng, 65536).is_err());
        assert_eq!(rng.calls, 2);
        let mut rng = Script {
            values: [small(8), small(9)].into(),
            calls: 0,
        };
        assert_eq!(*sample(&mut rng, 9).unwrap(), small(9));
    }
    #[test]
    fn native_leader_role_separation_checks_both_moduli_and_seed_encodings() {
        let a = small(70000);
        let x = small(80000);
        let v = small(90000);
        let seed = [0xab; 32];
        for i in 0..3 {
            for j in 0..i {
                let mut values = [a, x, v];
                values[i] = values[j];
                assert!(separated(&values[0], &values[1], &values[2], &seed).is_err());
                values[i] = (-scalars(&values[j]).unwrap().0).to_bytes().into();
                assert!(separated(&values[0], &values[1], &values[2], &seed).is_err());
                let mut neg = (-scalars(&values[j]).unwrap().1).to_bytes();
                neg.reverse();
                values[i] = neg;
                assert!(separated(&values[0], &values[1], &values[2], &seed).is_err());
            }
        }
        // a=v+ell is canonical under q, but reveals a tiny candidate set once v is shared.
        let ell = hex::decode("1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3ed")
            .unwrap();
        let mut plus: [u8; 32] = ell.try_into().unwrap();
        let mut carry = 90000u64;
        for b in plus.iter_mut().rev() {
            let n = u64::from(*b) + (carry & 255);
            *b = u8::try_from(n & 255).expect("low byte");
            carry = (carry >> 8) + (n >> 8);
        }
        assert!(separated(&plus, &x, &v, &seed).is_err());
        for role in [a, x, v] {
            let (q, e) = scalars(&role).unwrap();
            for q in [q, -q] {
                let mut b: [u8; 32] = q.to_bytes().into();
                assert!(separated(&a, &x, &v, &b).is_err());
                b.reverse();
                assert!(separated(&a, &x, &v, &b).is_err());
            }
            for e in [e, -e] {
                let mut b = e.to_bytes();
                assert!(separated(&a, &x, &v, &b).is_err());
                b.reverse();
                assert!(separated(&a, &x, &v, &b).is_err());
            }
        }
    }
}

#[cfg(feature = "basicswap-funded-leader")]
#[path = "leader_settlement.rs"]
pub(in crate::basicswap) mod leader_settlement;

#[cfg(all(test, any(feature="basicswap-owned-follower-recovery", feature="basicswap-funded-leader")))]
impl State {
    pub(super) fn test_observed_signature(&self, tx: &bitcoin::Transaction, script: &bitcoin::Script,
        prevout: &bitcoin::TxOut, flag: u8) -> Vec<u8> {
        super::observed_witness::test_signature(tx, script, prevout, &self.signing, flag)
    }
}
