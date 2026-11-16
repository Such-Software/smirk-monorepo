//! Explicit v2 format. Existing async-v1 ciphertext/AAD and sync vault remain unchanged.
use super::super::dleag252_primitives::producer::PreparedDleagWorkspace;
use super::*;
use admission::AdmittedPreBid;
use curve25519_dalek::{constants::ED25519_BASEPOINT_POINT, scalar::Scalar as EdScalar};
use k256::{
    elliptic_curve::{
        sec1::ToSec1Point,
        subtle::{Choice, ConditionallySelectable, ConstantTimeEq, ConstantTimeLess},
        PrimeField,
    },
    ProjectivePoint, Scalar,
};
#[derive(Serialize, Deserialize, PartialEq, Eq)]
pub(super) enum Stage {
    Created,
    Reserved,
    Started,
    ProofCommitted,
    Committed,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct State {
    version: u8,
    session: [u8; 32],
    offer_event: [u8; 32],
    pub(super) outbox_scope: [u8; 32],
    pub(super) connection: [u8; 32],
    pub(super) revision: u64,
    created_at: u64,
    signing: Zeroizing<Vec<u8>>,
    spend: Zeroizing<Vec<u8>>,
    pub(super) view: Zeroizing<Vec<u8>>,
    seed: Zeroizing<Vec<u8>>,
    pub(super) operation: [u8; 32],
    pub(super) public: Vec<u8>,
    p: Vec<u8>,
    q: [u8; 32],
    context: [u8; 32],
    pub(super) stage: Stage,
    pub(super) proof: Zeroizing<Vec<u8>>,
    pub(super) envelopes: Vec<materializer::StoredEnvelope>,
}
pub(super) struct V2Engine {
    pub(super) admission: AdmittedPreBid,
    pub(super) messaging: Box<dyn materializer::ProtocolMessaging>,
    pub(super) workspace: Option<PreparedDleagWorkspace>,
    pub(super) state: Option<State>,
}
pub(in crate::basicswap) struct StartedProof {
    spend: Zeroizing<[u8; 32]>,
    seed: Zeroizing<[u8; 32]>,
    context: [u8; 32],
}
impl StartedProof {
    pub(super) fn new(state: &State) -> Result<Self> {
        if state.stage != Stage::Started {
            return Err(Failure::Reserved);
        }
        Ok(Self {
            spend: Zeroizing::new(
                state
                    .spend
                    .as_slice()
                    .try_into()
                    .map_err(|_| Failure::Identity)?,
            ),
            seed: Zeroizing::new(
                state
                    .seed
                    .as_slice()
                    .try_into()
                    .map_err(|_| Failure::Identity)?,
            ),
            context: state.context,
        })
    }
    pub(in crate::basicswap) fn into_parts(
        self,
    ) -> (Zeroizing<[u8; 32]>, Zeroizing<[u8; 32]>, [u8; 32]) {
        (self.spend, self.seed, self.context)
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
fn digest(
    session: &ImmutableSession,
    offer_event: [u8; 32],
    op: &[u8; 32],
    public: &[u8],
    p: &[u8],
    q: &[u8; 32],
) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"Smirk/BasicSwap/v7/ltc-wow-mainnet/dleag252/intent/v1\0");
    h.update(session.digest());
    h.update(offer_event);
    h.update([1, 0]);
    h.update([0; 28]);
    h.update(op);
    h.update(public);
    h.update(p);
    h.update(q);
    h.finalize().into()
}
pub(super) fn create(v: &mut V2Engine, now: u64, rng: &mut impl CryptoRngCore) -> Result<()> {
    if v.workspace.is_some() || v.state.is_some() {
        return Err(Failure::AlreadyInitialized);
    }
    // The one bounded arithmetic workspace is retained through all persistence awaits.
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
    let mut operation = [0; 32];
    rng.try_fill_bytes(&mut operation)
        .map_err(|_| Failure::Entropy)?;
    if operation == [0; 32] {
        return Err(Failure::Entropy);
    }
    let (x, xe) = scalars(spend.as_ref())?;
    let p = (ProjectivePoint::GENERATOR * x)
        .to_affine()
        .to_sec1_point(true)
        .as_bytes()
        .to_vec();
    let q = (ED25519_BASEPOINT_POINT * xe).compress().to_bytes();
    let context = digest(
        &v.admission.session,
        v.admission.offer_event,
        &operation,
        &public,
        &p,
        &q,
    );
    v.state = Some(State {
        version: if v.admission.reverse_bid().is_some() {3} else {2},
        session: v.admission.session.digest(),
        offer_event: v.admission.offer_event,
        outbox_scope: v.admission.route.scope,
        connection: v.admission.route.connection,
        revision: 0,
        created_at: now,
        signing: Zeroizing::new(signing.to_vec()),
        spend: Zeroizing::new(spend.to_vec()),
        view: Zeroizing::new(view.to_vec()),
        seed: Zeroizing::new(seed.to_vec()),
        operation,
        public,
        p,
        q,
        context,
        stage: Stage::Created,
        proof: Zeroizing::new(Vec::new()),
        envelopes: Vec::new(),
    });
    Ok(())
}
pub(super) fn namespace(session: &ImmutableSession) -> Namespace {
    let mut h = Sha256::new();
    h.update(if session.direction==super::super::negotiation::Direction::WowForLtc {
        b"Smirk/reverse-maker-follower/protocol-namespace/v1\0".as_slice()
    } else {b"Smirk/protocol-vault/async-namespace/v2\0".as_slice()});
    h.update(session.digest());
    Namespace(h.finalize().into())
}
fn aad(session: &ImmutableSession) -> Vec<u8> {
    let mut v = if session.direction==super::super::negotiation::Direction::WowForLtc {
        b"Smirk/BasicSwap/v7/mainnet/reverse-follower/checkpoint/v1\0".to_vec()
    } else {b"Smirk/BasicSwap/v7/mainnet/protocol-vault/async-checkpoint/v2\0".to_vec()};
    v.extend_from_slice(&session.digest());
    v
}
pub(super) fn encode(
    v: &mut V2Engine,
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
pub(super) fn decode(raw: &[u8], protector: &[u8; 32], v: &V2Engine) -> Result<State> {
    let state = decode_observed(
        raw,
        protector,
        &v.admission.session,
        v.admission.offer_event,
        v.admission.checked_at,
        v.admission.route.scope,
        v.admission.route.connection,
    )?;
    validate_negotiation(&state, &v.admission)?;
    Ok(state)
}
pub(super) fn decode_observed(
    raw: &[u8],
    protector: &[u8; 32],
    session: &ImmutableSession,
    offer_event: [u8; 32],
    checked_at: u64,
    outbox_scope: [u8; 32],
    connection: [u8; 32],
) -> Result<State> {
    let s: State =
        checkpoint::decode(raw, protector, &aad(session)).map_err(|_| Failure::Encoding)?;
    validate_observed(
        &s,
        session,
        offer_event,
        checked_at,
        outbox_scope,
        connection,
    )?;
    Ok(s)
}
#[allow(clippy::too_many_arguments)]
pub(super) fn validate_observed(
    s: &State,
    session: &ImmutableSession,
    offer_event: [u8; 32],
    checked_at: u64,
    outbox_scope: [u8; 32],
    connection: [u8; 32],
) -> Result<()> {
    if s.version != if session.direction==super::super::negotiation::Direction::WowForLtc {3} else {2}
        || s.session != session.digest()
        || s.offer_event != offer_event
        || s.operation == [0; 32]
        || s.outbox_scope != outbox_scope
        || s.connection != connection
        || connection == [0; 32]
        || s.revision == 0
        || s.created_at < checked_at
        || s.created_at >= session.deadline
        || s.context != digest(session, offer_event, &s.operation, &s.public, &s.p, &s.q)
    {
        return Err(Failure::Identity);
    }
    let k = SigningKey::from_slice(&s.signing).map_err(|_| Failure::Identity)?;
    let (x, xe) = scalars(&s.spend)?;
    if k.verifying_key().to_sec1_point(true).as_bytes() != s.public
        || (ProjectivePoint::GENERATOR * x)
            .to_affine()
            .to_sec1_point(true)
            .as_bytes()
            != s.p
        || (ED25519_BASEPOINT_POINT * xe).compress().to_bytes() != s.q
    {
        return Err(Failure::Identity);
    }
    let a = s
        .signing
        .as_slice()
        .try_into()
        .map_err(|_| Failure::Identity)?;
    let x = s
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
    separated(a, x, view, seed)?;
    if !scalar_range(x, 65536) || !scalar_range(view, 9) {
        return Err(Failure::Identity);
    }
    let proof_required = matches!(s.stage, Stage::ProofCommitted | Stage::Committed);
    if (proof_required
        && (s.proof.len() != 48_893 || s.proof[..33] != s.p || s.proof[33..65] != s.q))
        || (!proof_required && !s.proof.is_empty())
        || (s.stage == Stage::Committed && s.envelopes.len() != 5)
        || (s.stage != Stage::Committed && !s.envelopes.is_empty())
        || s.envelopes
            .iter()
            .any(|e| e.bytes.is_empty() || e.bytes.len() > super::super::MAX_EVENT_BYTES)
    {
        return Err(Failure::Identity);
    }
    for (i, envelope) in s.envelopes.iter().enumerate() {
        let expected = if i == 0 {
            #[cfg(feature = "basicswap-owned-reverse")]
            if session.direction==super::super::negotiation::Direction::WowForLtc {
                let materializer::EnvelopeKind::ReverseAccept {bid}=envelope.kind else {return Err(Failure::Identity);};
                if bid==[0;28] {return Err(Failure::Identity);}
                materializer::EnvelopeKind::ReverseAccept {bid}
            } else {materializer::EnvelopeKind::Bid}
            #[cfg(not(feature = "basicswap-owned-reverse"))]
            {materializer::EnvelopeKind::Bid}
        } else {
            materializer::EnvelopeKind::Split {
                sequence: u8::try_from(i).map_err(|_| Failure::Identity)?,
                parent: s.envelopes[0].id,
            }
        };
        if envelope.kind != expected
            || envelope.sent < s.created_at
            || envelope.sent >= session.deadline
            || envelope.valid_until > session.deadline
            || envelope.valid_until <= envelope.sent
            || envelope.expires < envelope.valid_until
            || envelope.expires != envelope.sent.checked_add(3600).ok_or(Failure::Clock)?
            || envelope.id[..8] != envelope.sent.to_be_bytes()
            || envelope.event_id == [0; 32]
            || envelope.public_projection == [0; 32]
        {
            return Err(Failure::Identity);
        }
    }
    Ok(())
}

/// The private active policy never extends BID authoring or its historical wire bounds.
pub(super) fn validate_negotiation(state:&State, original:&admission::AdmittedPreBid)->Result<()> {
    #[cfg(feature = "basicswap-owned-reverse")]
    if let Some(bid)=original.reverse_bid() {
        if state.stage==Stage::Committed && state.envelopes.first().map(|e|&e.kind)
            !=Some(&materializer::EnvelopeKind::ReverseAccept {bid}) {return Err(Failure::Identity);}
    }
    if original.active_policy().is_none() {return Ok(());}
    let deadline=original.negotiation_deadline();
    if state.created_at>=deadline || state.envelopes.iter().any(|e|
        e.sent>=deadline || e.valid_until!=e.expires.min(deadline)) {return Err(Failure::Identity);}
    Ok(())
}

fn scalar_range(b: &[u8; 32], minimum: u32) -> bool {
    b[0] < 16
        && (b[..28].iter().any(|x| *x != 0)
            || u32::from_be_bytes(b[28..].try_into().expect("fixed")) >= minimum)
}
// Public observation only. No engine, workspace, transport handle or authoring constructor.
pub(super) struct ObservedV2 {
    pub(super) revision: u64,
    pub(super) stage: Stage,
    pub(super) signing_public: Vec<u8>,
    pub(super) outbox_scope: [u8; 32],
    pub(super) connection: [u8; 32],
}
pub(super) async fn open_observation_v2<S: AsyncFencedStore>(
    store: &S,
    protector: &[u8; 32],
    session: &ImmutableSession,
    offer_event: [u8; 32],
    checked_at: u64,
    outbox_scope: [u8; 32],
    connection: [u8; 32],
) -> Result<ObservedV2> {
    let raw = bounded(
        store
            .open_observation(namespace(session), OperationId(1))
            .await
            .map_err(Failure::Storage)?,
    )?;
    let s = decode_observed(
        &raw,
        protector,
        session,
        offer_event,
        checked_at,
        outbox_scope,
        connection,
    )?;
    Ok(ObservedV2 {
        revision: s.revision,
        stage: s.stage,
        signing_public: s.public,
        outbox_scope: s.outbox_scope,
        connection: s.connection,
    })
}

#[cfg(feature = "basicswap-native-refund")]
impl State {
    pub(super) fn refund_offer_event(&self) -> [u8; 32] {
        self.offer_event
    }
    pub(super) fn refund_created_at(&self) -> u64 {
        self.created_at
    }
    pub(super) fn refund_q(&self) -> [u8; 32] {
        self.q
    }
    pub(super) fn start_refund(
        &self,
        seal: super::state_refund_bundle::StartedSeal,
    ) -> Result<super::state_refund_bundle::StartedRefundBundle> {
        if self.stage != Stage::Committed {
            return Err(Failure::Reserved);
        }
        super::state_refund_bundle::StartedRefundBundle::from_custody(
            seal,
            &self.signing,
            &self.public,
        )
    }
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
    fn native_follower_two_candidates_select_first_and_never_repair_alias() {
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
    fn native_follower_role_separation_checks_both_moduli_and_seed_encodings() {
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

/// Synthetic retained V4 peer only, absent from every product selector.
#[cfg(any(
    all(test, feature = "basicswap-funded-leader"),
    feature = "browser-funded-leader-fixtures"
))]
pub(in crate::basicswap) struct FixedFundedClaim {
    share: Zeroizing<[u8; 32]>,
    adaptor: Zeroizing<Vec<u8>>,
    leader: [u8; 33],
    peer: [u8; 33],
    message: [u8; 32],
}
#[cfg(any(
    all(test, feature = "basicswap-funded-leader"),
    feature = "browser-funded-leader-fixtures"
))]
impl FixedFundedClaim {
    pub(in crate::basicswap) fn parts(
        self,
    ) -> (
        Zeroizing<[u8; 32]>,
        Zeroizing<Vec<u8>>,
        [u8; 33],
        [u8; 33],
        [u8; 32],
    ) {
        (
            self.share,
            self.adaptor,
            self.leader,
            self.peer,
            self.message,
        )
    }
}
#[cfg(any(
    all(test, feature = "basicswap-funded-leader"),
    feature = "browser-funded-leader-fixtures"
))]
impl State {
    pub(super) fn fixed_funded_claim(
        &self,
        protocol_version: u64,
        bound: &refund_admission::BoundRefund,
        lock: &crate::basicswap::ltc_graph::SuppliedLockTransaction,
        terms: &crate::basicswap::ltc_graph::Terms,
        graph: &crate::basicswap::ltc_graph::Graph,
        msg4: &crate::basicswap::lock_spend_messages::LockSpendMessage,
        msg5: &crate::basicswap::release_messages::LockReleaseMessage,
    ) -> Result<Vec<u8>> {
        use k256::ecdsa::{signature::hazmat::PrehashSigner, Signature};
        if self.stage != Stage::Committed
            || msg4.bid != bound.bid
            || msg5.bid != bound.bid
            || self.public != terms.follower_key().as_slice()
            || bound.kal != terms.leader_key().as_slice()
            || crate::basicswap::otves_statement::graph_digest(lock, terms, graph)
                .map_err(Failure::Protocol)?
                != bound.graph
            || bitcoin::consensus::serialize(&graph.claim) != msg4.claim
        {
            return Err(Failure::Identity);
        }
        plain_refund::verify_leader_proof(protocol_version, &bound.kal, &bound.bid, &msg4.compact)?;
        let message = graph.sighashes(lock, terms).map_err(Failure::Protocol)?[3];
        let token = FixedFundedClaim {
            share: Zeroizing::new(
                self.spend
                    .as_slice()
                    .try_into()
                    .map_err(|_| Failure::Identity)?,
            ),
            adaptor: Zeroizing::new(msg5.adaptor.to_vec()),
            leader: bound
                .kal
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            peer: self
                .p
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            message,
        };
        let leader = crate::basicswap::otves_arithmetic::complete_funded_fixture_claim(token)
            .map_err(Failure::Protocol)?;
        let key = SigningKey::from_slice(&self.signing).map_err(|_| Failure::Identity)?;
        let signature: Signature = key.sign_prehash(&message).map_err(|_| Failure::Identity)?;
        let signature = signature.normalize_s();
        let mut follower = signature.to_der().as_bytes().to_vec();
        follower.push(1);
        plain_refund::verify(&self.public, &message, &follower)?;
        let mut tx = graph.claim.clone();
        tx.input[0].witness = bitcoin::Witness::from_slice(&[
            &[][..],
            leader.as_slice(),
            &follower,
            terms.lock_script().as_bytes(),
        ]);
        Ok(bitcoin::consensus::serialize(&tx))
    }
}

#[cfg(feature="basicswap-owned-follower")]
impl State {
    pub(super) fn claim_peer(&self)->Result<[u8;33]>{self.p.as_slice().try_into().map_err(|_|Failure::Identity)}
    pub(super) fn start_claim(&self,seal:super::follower_claim::StartedSeal)->Result<super::follower_claim::StartedClaim>{
        if self.stage!=Stage::Committed{return Err(Failure::Reserved);}
        super::follower_claim::StartedClaim::from_custody(seal,&self.signing,&self.spend,&self.public,&self.p)
    }
}

#[cfg(feature="basicswap-owned-follower-recovery")]
impl State {
    pub(super) fn recovery_joint(&self,b:&super::refund_admission::BoundRefund)->Result<super::follower_recovery::JointCustody>{
        use curve25519_dalek::{scalar::Scalar,constants::ED25519_BASEPOINT_POINT};
        let read=|bytes:&[u8]|->Result<Zeroizing<Scalar>>{let mut le=Zeroizing::new(<[u8;32]>::try_from(bytes).map_err(|_|Failure::Identity)?);le.reverse();let s=Option::<Scalar>::from(Scalar::from_canonical_bytes(*le)).ok_or(Failure::Identity)?;if s==Scalar::ZERO{return Err(Failure::Identity);}Ok(Zeroizing::new(s))};
        b.check_joint(self)?;let own=read(&self.spend)?;let local=read(&self.view)?;let remote=read(&b.peer_view)?;let joint=Zeroizing::new(*local+*remote);
        if (ED25519_BASEPOINT_POINT * *own).compress().to_bytes()!=self.q{return Err(Failure::Identity);}
        let peer=curve25519_dalek::edwards::CompressedEdwardsY(b.peer_q).decompress().ok_or(Failure::Identity)?;
        Ok(super::follower_recovery::JointCustody{view:Zeroizing::new(joint.to_bytes()),spend:Zeroizing::new(own.to_bytes()),peer:b.peer_q,
            joint_spend:(ED25519_BASEPOINT_POINT * *own+peer).compress().to_bytes(),joint_view:(ED25519_BASEPOINT_POINT * *joint).compress().to_bytes()})
    }
    pub(super) fn recovery_swipe(&self,seal:super::follower_recovery::SwipeSeal)->Result<super::follower_recovery::SwipeSigning>{
        if self.stage!=Stage::Committed{return Err(Failure::Reserved);}super::follower_recovery::SwipeSigning::from_custody(&self.signing,&self.public,seal)
    }
}

#[cfg(feature="basicswap-owned-follower-recovery")]
impl State{
    pub(super) fn recovery_nonce_pair(&self,prior_message:&[u8;32],prior:&[u8],message:&[u8;32],signature:&[u8])->Result<()>{
        plain_refund::verify_recovery_nonce_pair(&self.signing,prior_message,prior,message,signature)
    }
}

#[cfg(all(test, any(feature="basicswap-owned-follower-recovery", feature="basicswap-funded-leader")))]
impl State {
    pub(super) fn test_observed_signature(&self, tx: &bitcoin::Transaction, script: &bitcoin::Script,
        prevout: &bitcoin::TxOut, flag: u8) -> Vec<u8> {
        super::observed_witness::test_signature(tx, script, prevout, &self.signing, flag)
    }
}
