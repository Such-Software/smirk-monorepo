//! Ordinary leader admission from a committed responder and an actual verified Bid.
use super::super::{
    ltc_graph::{CsvDelay, Destination, FeeRate, Graph, SuppliedLockTransaction, Terms},
    negotiation::{AuthenticatedNegotiation, ExpectedContext, NegotiationPayload},
    protocol_vault::{Network, SignerRole},
    verification::{NegotiatedProofRole, VerifiedNegotiatedDleag},
};
use super::own_offer_admission::{FrozenResponderRoute, MakerApproval};
use super::leader_approval::{LeaderApproval,LeaderApprovalSource};
use super::*;
use bitcoin::{
    absolute::LockTime, consensus::encode::serialize, hashes::Hash, transaction::Version, Amount,
    OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Txid, Witness,
};
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct ApprovedInput {
    txid: [u8; 32],
    vout: u32,
    sequence: u32,
    asserted_value: u64,
}
impl ApprovedInput {
    pub(super) fn new(txid: [u8; 32], vout: u32, sequence: u32, asserted_value: u64) -> Self {
        Self {
            txid,
            vout,
            sequence,
            asserted_value,
        }
    }
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(super) enum ApprovedOutput {
    Swap,
    Change { value: u64, script: Vec<u8> },
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct LeaderTemplateApproval {
    maker: [u8; 32],
    approval: [u8; 32],
    destination: [u8; 20],
    inputs: Vec<ApprovedInput>,
    outputs: Vec<ApprovedOutput>,
    max_fee: u64,
    deadline: u64,
}
impl LeaderTemplateApproval {
    pub(super) fn new(
        maker: &(impl LeaderApprovalSource + ?Sized),
        approval: [u8; 32],
        destination: [u8; 20],
        inputs: Vec<ApprovedInput>,
        outputs: Vec<ApprovedOutput>,
        max_fee: u64,
        deadline: u64,
    ) -> Result<Self> {
        FeeRate::for_new_swap(maker.script_fee(), maker.script_amount()).map_err(Failure::Protocol)?;
        let value = Self {
            maker: maker.commitment(),
            approval,
            destination,
            inputs,
            outputs,
            max_fee,
            deadline,
        };
        value.validate(maker)?;
        Ok(value)
    }
    fn validate(&self, maker: &(impl LeaderApprovalSource + ?Sized)) -> Result<()> {
        maker.validate().map_err(Failure::Protocol)?;
        FeeRate::sat_per_kvb(maker.script_fee()).map_err(Failure::Protocol)?;
        CsvDelay::seconds(u32::try_from(maker.terms().lock_value).map_err(|_| Failure::Identity)?)
            .map_err(Failure::Protocol)?;
        let terms = maker.terms();
        let max_money = crate::basicswap::chain_pair::ChainPair::from_offer_ids(terms.coin_from, terms.coin_to).map_err(Failure::Protocol)?.0.utxo.max_money();
        if self.maker != maker.commitment()
            || self.approval == [0; 32]
            || self.destination == [0; 20]
            || self.deadline == 0
            || self.deadline > maker.deadline()
            || self.inputs.is_empty()
            || self.inputs.len() > 256
            || self.outputs.is_empty()
            || self.outputs.len() > 256
            || self.max_fee > max_money
        {
            return Err(Failure::Identity);
        }
        let mut seen = std::collections::HashSet::new();
        let mut total = 0u64;
        for i in &self.inputs {
            if i.txid == [0; 32] || !seen.insert((i.txid, i.vout)) || i.asserted_value == 0 {
                return Err(Failure::Identity);
            }
            total = total
                .checked_add(i.asserted_value)
                .ok_or(Failure::Identity)?;
        }
        if total > max_money {
            return Err(Failure::Identity);
        }
        let mut swaps = 0;
        let mut output = 0u64;
        let mut size = 10 + self.inputs.len() * 41;
        for o in &self.outputs {
            let (value, len) = match o {
                ApprovedOutput::Swap => {
                    swaps += 1;
                    (maker.script_amount(), 34)
                }
                ApprovedOutput::Change { value, script } => {
                    if *value == 0 || script.is_empty() || script.len() > 10_000 {
                        return Err(Failure::Identity);
                    }
                    (*value, script.len())
                }
            };
            output = output.checked_add(value).ok_or(Failure::Identity)?;
            size += len + 13;
        }
        if swaps != 1 || size > 32_768 || output > total || total - output > self.max_fee {
            return Err(Failure::Identity);
        }
        Ok(())
    }
    pub(super) fn commitment(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"Smirk/native-leader/template-approval/v1\0");
        h.update(self.maker);
        h.update(self.approval);
        h.update(self.destination);
        h.update(
            u32::try_from(self.inputs.len())
                .expect("bounded approved inputs")
                .to_be_bytes(),
        );
        for i in &self.inputs {
            h.update(i.txid);
            h.update(i.vout.to_be_bytes());
            h.update(i.sequence.to_be_bytes());
            h.update(i.asserted_value.to_be_bytes());
        }
        h.update(
            u32::try_from(self.outputs.len())
                .expect("bounded approved outputs")
                .to_be_bytes(),
        );
        for o in &self.outputs {
            match o {
                ApprovedOutput::Swap => h.update([0]),
                ApprovedOutput::Change { value, script } => {
                    h.update([1]);
                    h.update(value.to_be_bytes());
                    h.update(
                        u32::try_from(script.len())
                            .expect("bounded approved script")
                            .to_be_bytes(),
                    );
                    h.update(script);
                }
            }
        }
        h.update(self.max_fee.to_be_bytes());
        h.update(self.deadline.to_be_bytes());
        h.finalize().into()
    }
    pub(super) fn resolve(
        &self,
        maker: &(impl LeaderApprovalSource + ?Sized),
        kal: [u8; 33],
        kaf: [u8; 33],
        follower_destination: [u8; 20],
    ) -> Result<ResolvedGraph> {
        self.validate(maker)?;
        let t = maker.terms();
        let delay = CsvDelay::seconds(u32::try_from(t.lock_value).map_err(|_| Failure::Identity)?)
            .map_err(Failure::Protocol)?;
        let asset = crate::basicswap::chain_pair::ChainPair::from_offer_ids(t.coin_from,t.coin_to).map_err(Failure::Protocol)?.0.utxo;
        let terms = Terms::new_for_asset(
            asset,
            kal,
            kaf,
            maker.script_amount(),
            delay,
            delay,
            FeeRate::sat_per_kvb(maker.script_fee()).map_err(Failure::Protocol)?,
            Destination::p2wpkh(self.destination),
            Destination::p2wpkh(follower_destination),
        )
        .map_err(Failure::Protocol)?;
        let tx = Transaction {
            version: Version::TWO,
            lock_time: LockTime::ZERO,
            input: self
                .inputs
                .iter()
                .map(|i| TxIn {
                    previous_output: OutPoint {
                        txid: Txid::from_byte_array(i.txid),
                        vout: i.vout,
                    },
                    script_sig: ScriptBuf::new(),
                    sequence: Sequence(i.sequence),
                    witness: Witness::new(),
                })
                .collect(),
            output: self
                .outputs
                .iter()
                .map(|o| match o {
                    ApprovedOutput::Swap => terms.lock_output(),
                    ApprovedOutput::Change { value, script } => TxOut {
                        value: Amount::from_sat(*value),
                        script_pubkey: ScriptBuf::from_bytes(script.clone()),
                    },
                })
                .collect(),
        };
        let bytes = serialize(&tx);
        if bytes.len() > 32_768 {
            return Err(Failure::Identity);
        }
        let lock = SuppliedLockTransaction::decode_for_asset(terms.asset(), &bytes).map_err(Failure::Protocol)?;
        let graph = Graph::build(&lock, &terms).map_err(Failure::Protocol)?;
        graph.validate(&lock, &terms).map_err(Failure::Protocol)?;
        let digest = super::super::otves_statement::graph_digest(&lock, &terms, &graph)
            .map_err(Failure::Protocol)?;
        let sighash = graph.sighashes(&lock, &terms).map_err(Failure::Protocol)?[0];
        let r = ResolvedGraph {
            lock: bytes,
            refund: serialize(&graph.refund),
            refund_spend: serialize(&graph.refund_spend),
            lock_script: terms.lock_script().into_bytes(),
            refund_script: terms.refund_script().into_bytes(),
            digest,
            sighash,
        };
        if [&r.lock, &r.refund, &r.refund_spend]
            .iter()
            .any(|x| x.len() > 32_768)
            || [&r.lock_script, &r.refund_script]
                .iter()
                .any(|x| x.len() > 10_000)
        {
            return Err(Failure::Identity);
        }
        Ok(r)
    }
}
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct ResolvedGraph {
    pub(super) lock: Vec<u8>,
    pub(super) refund: Vec<u8>,
    pub(super) refund_spend: Vec<u8>,
    pub(super) lock_script: Vec<u8>,
    pub(super) refund_script: Vec<u8>,
    pub(super) digest: [u8; 32],
    pub(super) sighash: [u8; 32],
}
/// Original authenticated bounds remain live, including after initial completion.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct AdmissionBounds {
    route: u64,
    template: u64,
    proof: u64,
    bid_transport: u64,
    bid_semantic: u64,
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(in crate::basicswap) struct LeaderPublicContext {
    pub(in crate::basicswap) maker: LeaderApproval,
    pub(super) template: LeaderTemplateApproval,
    pub(in crate::basicswap) owner_scope: [u8; 32],
    pub(in crate::basicswap) offer_event: [u8; 32],
    pub(in crate::basicswap) request_event: [u8; 32],
    pub(in crate::basicswap) ack_event: [u8; 32],
    pub(in crate::basicswap) transcript: [u8; 32],
    pub(in crate::basicswap) bid_id: [u8; 28],
    pub(in crate::basicswap) peer_proof: [u8; 32],
    pub(in crate::basicswap) kaf: Vec<u8>,
    pub(in crate::basicswap) peer_p: Vec<u8>,
    pub(in crate::basicswap) peer_q: [u8; 32],
    pub(in crate::basicswap) destination: [u8; 20],
    pub(in crate::basicswap) checked_at: u64,
    pub(in crate::basicswap) deadline: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(in crate::basicswap) admission_valid_until: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) bounds: Option<AdmissionBounds>,
}
pub(in crate::basicswap) struct AdmittedLeaderBid {
    pub(in crate::basicswap) session: ImmutableSession,
    pub(in crate::basicswap) public: LeaderPublicContext,
    pub(super) peer_view: Zeroizing<[u8; 32]>,
}
#[cfg(any(feature = "browser-funded-leader", all(test, feature = "basicswap-funded-leader")))]
pub(in crate::basicswap) fn inspect_peer_candidate_for_preview(
    route: &FrozenResponderRoute,
    maker: &MakerApproval,
    parent: &AuthenticatedNegotiation,
    proof: &VerifiedNegotiatedDleag,
    now: u64,
) -> crate::basicswap::Result<([u8; 20], u64)> {
    inspect_peer_candidate(route, maker, parent, proof, now)
        .map_err(|_| crate::basicswap::Error("follower candidate differs from the approved offer"))
}

/// Shared non-producing peer checks for preview and the final consuming admission.
fn inspect_peer_candidate(
    route: &FrozenResponderRoute,
    maker: &MakerApproval,
    parent: &AuthenticatedNegotiation,
    proof: &VerifiedNegotiatedDleag,
    now: u64,
) -> Result<([u8; 20], u64)> {
    let NegotiationPayload::Bid(b) = parent.payload() else {
        return Err(Failure::Identity);
    };
    let expected = ExpectedContext {
        scope: route.transcript,
        direction: maker.direction().map_err(Failure::Protocol)?,
        offer_id: route.offer_id,
        bid_id: *parent.id(),
        expected_sender: route.taker,
        expected_recipient: route.maker,
        expected_route_signer: route.taker_route,
        deadline: route.deadline,
    };
    parent
        .check_binding(&expected, now)
        .map_err(Failure::Protocol)?;
    peer_view_scalar(b.kbvf.expose_view_share())?;
    let binding = proof.binding();
    let terms = maker.terms();
    let destination: [u8; 20] = b
        .dest_af
        .as_slice()
        .try_into()
        .map_err(|_| Failure::Identity)?;
    if route.approval != maker.commitment()
        || now < route.checked_at
        || now < proof.checked_at()
        || now < parent.sent()
        || binding.context != expected
        || binding.parent_id != *parent.id()
        || binding.subtype != 1
        || proof.role() != NegotiatedProofRole::Follower
        || proof.signing_public_key() != &b.pkaf
        || !matches!(terms.protocol_version, 7 | 8)
        || b.protocol_version != terms.protocol_version
        || b.amount != terms.amount_from
        || b.amount_to != terms.amount_to
        || b.offer_id != route.offer_id
        || b.message_nets != "nostr"
        || destination == [0; 20]
    {
        return Err(Failure::Identity);
    }
    let deadline = route
        .deadline
        .min(proof.valid_until())
        .min(parent.expires())
        .min(
            parent
                .sent()
                .checked_add(b.time_valid)
                .ok_or(Failure::Clock)?,
        );
    if now >= deadline {
        return Err(Failure::Clock);
    }
    Ok((destination, deadline))
}

impl AdmittedLeaderBid {
    #[cfg(feature = "basicswap-owned-reverse")]
    pub(super) fn from_reverse(origin:super::reverse_admission::AdmittedReverseLeader,
        template:LeaderTemplateApproval,now:u64)->Result<Self> {
        template.validate(&origin.approval)?;
        if now<origin.checked_at || origin.session.direction.utxo_first()
            || origin.session.role!=SignerRole::Leader {return Err(Failure::Identity);}
        let deadline=origin.session.deadline.min(template.deadline);
        if now>=deadline {return Err(Failure::Clock);}
        let admission_until=origin.initial_cutoff.map(|_|deadline);
        let effective_deadline=origin.initial_cutoff.unwrap_or(deadline);
        let bid_id=origin.bid_id();
        let NegotiationPayload::ReverseIntentAccept(parent)=origin.parent.payload() else {return Err(Failure::Identity);};
        let mut h=Sha256::new();h.update(b"Smirk/reverse-requester-leader/graph-session/v1\0");
        h.update(origin.session.scope);h.update(template.commitment());
        let session=ImmutableSession::new(origin.approval.wallet(),h.finalize().into(),Network::Mainnet,
            origin.session.direction,SignerRole::Leader,origin.session.offer_id,origin.session.leader_messaging,
            origin.session.follower_messaging,origin.session.leader_route,origin.session.follower_route,effective_deadline)
            .map_err(Failure::Protocol)?;
        let template_until=template.deadline;
        let public=LeaderPublicContext {maker:LeaderApproval::Reverse(origin.approval),template,
            owner_scope:origin.owner_scope,offer_event:origin.offer_event,request_event:origin.request_event,
            ack_event:origin.ack_event,transcript:origin.transcript,bid_id,peer_proof:*origin.proof.proof_sha256(),
            kaf:parent.pkaf.to_vec(),peer_p:origin.proof.encryption_public_key().to_vec(),peer_q:*origin.proof.spend_public_key(),
            destination:parent.dest_af.as_slice().try_into().map_err(|_|Failure::Identity)?,checked_at:now,deadline:effective_deadline,
            admission_valid_until:admission_until,bounds:origin.initial_cutoff.map(|_|AdmissionBounds {route:origin.session.deadline,
                template:template_until,proof:origin.proof.valid_until(),bid_transport:origin.parent.expires(),bid_semantic:origin.session.deadline})};
        Ok(Self {session,public,peer_view:Zeroizing::new(*parent.kbvf.expose_view_share())})
    }
    // Consume the authenticated parent and its verified receipt as one admission.
    #[allow(clippy::needless_pass_by_value)]
    pub(super) fn new(
        route: &FrozenResponderRoute,
        maker: MakerApproval,
        template: LeaderTemplateApproval,
        parent: AuthenticatedNegotiation,
        proof: VerifiedNegotiatedDleag,
        now: u64,
    ) -> Result<Self> {
        Self::new_policy(route, maker, template, parent, proof, now, None)
    }
    #[cfg(feature = "basicswap-owned-leader-preparation")]
    pub(super) fn new_initial_trade<S: crate::basicswap::outbox::CheckpointStore, C: crate::basicswap::outbox::owned_offer::OwnerContext>(
        owner: &crate::basicswap::outbox::owned_offer::OwnedResponderMessaging<S, C>,
        maker: MakerApproval, template: LeaderTemplateApproval, parent: AuthenticatedNegotiation,
        proof: VerifiedNegotiatedDleag, now: u64,
    ) -> Result<Self> {
        let cutoff = owner.initial_trade_cutoff().ok_or(Failure::Identity)?;
        if cutoff != maker.deadline { return Err(Failure::Identity); }
        Self::new_policy(owner.route(), maker, template, parent, proof, now, Some(cutoff))
    }
    // Ownership of the authenticated parent and proof is consumed by this admission.
    #[allow(clippy::too_many_arguments, clippy::needless_pass_by_value)]
    fn new_policy(route: &FrozenResponderRoute, maker: MakerApproval, template: LeaderTemplateApproval,
        parent: AuthenticatedNegotiation, proof: VerifiedNegotiatedDleag, now: u64, cutoff: Option<u64>) -> Result<Self> {
        template.validate(&maker)?;
        let (destination, peer_deadline) = inspect_peer_candidate(route, &maker, &parent, &proof, now)?;
        let deadline = peer_deadline.min(template.deadline);
        if now >= deadline { return Err(Failure::Clock); }
        let NegotiationPayload::Bid(b) = parent.payload() else { return Err(Failure::Identity); };
        let mut scope = Sha256::new();
        scope.update(b"Smirk/native-leader/session-scope/v1\0");
        scope.update(route.transcript);
        scope.update(template.commitment());
        scope.update(parent.id());
        scope.update(proof.proof_sha256());
        let admission_valid_until = cutoff.map(|_| deadline);
        let deadline = cutoff.unwrap_or(deadline);
        let session = ImmutableSession::new(
            maker.wallet,
            scope.finalize().into(),
            Network::Mainnet,
            maker.direction().map_err(Failure::Protocol)?,
            SignerRole::Leader,
            route.offer_id,
            route.maker,
            route.taker,
            route.maker_route,
            route.taker_route,
            deadline,
        )
        .map_err(Failure::Protocol)?;
        let bounds = if cfg!(feature = "basicswap-owned-leader-continuation") && cutoff.is_some() {
            Some(AdmissionBounds { route: route.deadline, template: template.deadline,
                proof: proof.valid_until(), bid_transport: parent.expires(),
                bid_semantic: parent.sent().checked_add(b.time_valid).ok_or(Failure::Clock)? })
        } else { None };
        let public = LeaderPublicContext {
            maker: LeaderApproval::Forward(maker),
            template,
            owner_scope: route.scope,
            offer_event: route.offer_event,
            request_event: route.request_event,
            ack_event: route.ack_event,
            transcript: route.transcript,
            bid_id: *parent.id(),
            peer_proof: *proof.proof_sha256(),
            kaf: b.pkaf.to_vec(),
            peer_p: proof.encryption_public_key().to_vec(),
            peer_q: *proof.spend_public_key(),
            destination,
            checked_at: now,
            deadline,
            admission_valid_until,
            bounds,
        };
        let admitted = Self {
            session,
            public,
            peer_view: Zeroizing::new(*b.kbvf.expose_view_share()),
        };
        // Admission consumes the actual verified inputs, not caller labels.
        drop(parent);
        Ok(admitted)
    }
}
/// Host observation is not platform approval or freshness evidence by itself.
#[derive(Clone, Copy)]
pub(in crate::basicswap) struct PlanObservation {
    pub commitment: [u8; 32],
    pub generation: u64,
    pub now: u64,
    pub active: bool,
}
/// A single coherent host-state read; callbacks must not synthesize separate epochs.
#[derive(Clone, Copy)]
pub(in crate::basicswap) struct LeaderHostSnapshot {
    pub owner: super::super::outbox::owned_offer::OwnerObservation,
    pub plan: PlanObservation,
}
pub(in crate::basicswap) trait LeaderHostContext:
    super::super::outbox::owned_offer::OwnerContext
{
    fn observe_leader(&self) -> super::super::Result<LeaderHostSnapshot>;
}
pub(super) struct LeaderLiveContext<C> {
    host: Rc<C>,
    session: [u8; 32],
    scope: [u8; 32],
    maker: [u8; 32],
    plan: [u8; 32],
    generation: u64,
    admission_valid_until: Option<u64>,
}
impl<C: LeaderHostContext> LeaderLiveContext<C> {
    pub(super) fn new(host: Rc<C>, a: &AdmittedLeaderBid, generation: u64) -> Self {
        Self {
            host,
            session: a.session.digest(),
            scope: a.public.owner_scope,
            maker: a.public.maker.commitment(),
            plan: a.public.template.commitment(),
            generation,
            admission_valid_until: a.public.admission_valid_until,
        }
    }
}
impl<C: LeaderHostContext> LiveContext for LeaderLiveContext<C> {
    fn observe(&self) -> Result<LiveObservation> {
        let snapshot = self.host.observe_leader().map_err(Failure::Protocol)?;
        let o = snapshot.owner;
        let p = snapshot.plan;
        if !o.active
            || !p.active
            || o.scope != self.scope
            || o.approval != self.maker
            || p.commitment != self.plan
            || o.generation != self.generation
            || p.generation != self.generation
            || p.now < o.now
            || self.admission_valid_until.is_some_and(|until| p.now >= until)
        {
            return Err(Failure::Identity);
        }
        Ok(LiveObservation {
            session: self.session,
            generation: self.generation,
            now: p.now,
        })
    }
}

/// Stock interprets the received view share as canonical big-endian, 8 < v < ell.
pub(super) fn peer_view_scalar(bytes: &[u8; 32]) -> Result<curve25519_dalek::scalar::Scalar> {
    let mut le = *bytes;
    le.reverse();
    let value = Option::<curve25519_dalek::scalar::Scalar>::from(
        curve25519_dalek::scalar::Scalar::from_canonical_bytes(le),
    )
    .ok_or(Failure::Identity)?;
    if bytes[..28].iter().all(|v| *v == 0)
        && u32::from_be_bytes(bytes[28..].try_into().expect("fixed")) <= 8
    {
        return Err(Failure::Identity);
    }
    Ok(value)
}

#[cfg(feature = "basicswap-native-lock-spend")]
impl LeaderPublicContext {
    pub(super) fn lock_spend_graph(
        &self,
        kal: [u8; 33],
    ) -> Result<(SuppliedLockTransaction, Terms, Graph)> {
        let r = self.template.resolve(
            &self.maker,
            kal,
            self.kaf
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            self.destination,
        )?;
        let t = self.maker.terms();
        let asset = crate::basicswap::chain_pair::ChainPair::from_offer_ids(t.coin_from,t.coin_to).map_err(Failure::Protocol)?.0.utxo;
        let lock = SuppliedLockTransaction::decode_for_asset(asset, &r.lock).map_err(Failure::Protocol)?;
        let delay = CsvDelay::seconds(u32::try_from(t.lock_value).map_err(|_| Failure::Identity)?)
            .map_err(Failure::Protocol)?;
        let terms = Terms::new_for_asset(
            asset,
            kal,
            self.kaf
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            self.maker.script_amount(),
            delay,
            delay,
            FeeRate::sat_per_kvb(self.maker.script_fee()).map_err(Failure::Protocol)?,
            Destination::p2wpkh(self.template.destination),
            Destination::p2wpkh(self.destination),
        )
        .map_err(Failure::Protocol)?;
        let graph = Graph::build(&lock, &terms).map_err(Failure::Protocol)?;
        Ok((lock, terms, graph))
    }
    #[cfg(any(test, feature = "basicswap-native-lock-spend-fixtures"))]
    pub(super) fn lock_spend_public_terms(&self) -> (u64, u64, u64, u64, [u8; 20], [u8; 20]) {
        (
            self.maker.script_amount(),
            self.maker.scriptless_amount(),
            self.maker.script_fee(),
            self.maker.scriptless_fee(),
            self.template.destination,
            self.destination,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_leader_peer_view_matches_stock_big_endian_bounds() {
        for n in 0..=8 {
            let mut b = [0; 32];
            b[31] = n;
            assert!(peer_view_scalar(&b).is_err());
        }
        let mut nine = [0; 32];
        nine[31] = 9;
        assert!(peer_view_scalar(&nine).is_ok());
        let ell = super::super::super::hex_array::<32>(
            "1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3ed",
        )
        .unwrap();
        assert!(peer_view_scalar(&ell).is_err());
        let mut plus = ell;
        plus[31] += 1;
        assert!(peer_view_scalar(&plus).is_err());
        assert!(peer_view_scalar(&[255; 32]).is_err());
        let mut minus = ell;
        minus[31] -= 1;
        assert!(peer_view_scalar(&minus).is_ok());
    }
}
