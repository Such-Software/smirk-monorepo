//! Same-follower authenticated Accept admission and explicit local refund policy.
use super::super::{
    ltc_graph::{CsvDelay, Destination, FeeRate, Graph, SuppliedLockTransaction, Terms},
    messages::CheckedOffer,
    negotiation::{AuthenticatedNegotiation, ExpectedContext, NegotiationPayload},
    verification::{NegotiatedProofRole, VerifiedNegotiatedDleag},
    ReceivedMessage,
};
use super::*;
use bitcoin::consensus::serialize;

/// Minted only from an authenticated original offer, not caller fee integers.
pub(super) struct CheckedOfferFeePolicy {
    event: [u8; 32],
    id: [u8; 28],
    terms: super::super::Offer,
    from: u64,
    to: u64,
    checked_at: u64,
}
impl CheckedOfferFeePolicy {
    pub(super) fn from_received(received: &ReceivedMessage, now: u64) -> Result<Self> {
        let offer = CheckedOffer::from_received(received, now).map_err(Failure::Protocol)?;
        let from = received.message().integer(15).map_err(Failure::Protocol)?;
        let to = received.message().integer(16).map_err(Failure::Protocol)?;
        FeeRate::sat_per_kvb(from).map_err(Failure::Protocol)?;
        if from == 0 || to == 0 || to > 2_000_000_000 {
            return Err(Failure::Identity);
        }
        Ok(Self {
            event: offer.event_id,
            id: offer.advertisement.id,
            terms: offer.advertisement.terms,
            from,
            to,
            checked_at: now,
        })
    }
}
/// Local policy is still subject to fresh coherent host approval at every boundary.
pub(super) struct FollowerRefundApproval {
    fees: CheckedOfferFeePolicy,
    session: [u8; 32],
    approval: [u8; 32],
    leader_destination: [u8; 20],
    graph: [u8; 32],
    deadline: u64,
}
impl FollowerRefundApproval {
    pub(super) fn new(
        fees: CheckedOfferFeePolicy,
        session: [u8; 32],
        approval: [u8; 32],
        leader_destination: [u8; 20],
        graph: [u8; 32],
        deadline: u64,
    ) -> Result<Self> {
        if session == [0; 32]
            || approval == [0; 32]
            || leader_destination == [0; 20]
            || graph == [0; 32]
            || deadline <= fees.checked_at
        {
            return Err(Failure::Identity);
        }
        Ok(Self {
            fees,
            session,
            approval,
            leader_destination,
            graph,
            deadline,
        })
    }
    pub(super) fn commitment(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"Smirk/native-follower/refund-approval/v1\0");
        for bytes in [
            self.session.as_slice(),
            self.approval.as_slice(),
            self.fees.event.as_slice(),
            self.fees.id.as_slice(),
            self.leader_destination.as_slice(),
            self.graph.as_slice(),
        ] {
            h.update(bytes);
        }
        for n in [self.fees.from, self.fees.to, self.deadline] {
            h.update(n.to_be_bytes());
        }
        h.finalize().into()
    }
}
#[derive(Clone, Copy)]
pub(super) struct RefundHostSnapshot {
    pub(super) session: [u8; 32],
    pub(super) outbox_scope: [u8; 32],
    pub(super) connection: [u8; 32],
    pub(super) approval: [u8; 32],
    pub(super) generation: u64,
    pub(super) now: u64,
    pub(super) active: bool,
}
pub(super) trait RefundHostContext {
    /// One coherent host read, not separate owner and policy callbacks.
    fn observe_refund(&self) -> Result<RefundHostSnapshot>;
}
/// Produced only from the actual authenticated, read-back committed v2 state.
pub(in crate::basicswap) struct CommittedFollowerParent {
    pub(in crate::basicswap) id: [u8; 28],
    pub(in crate::basicswap) event: [u8; 32],
    pub(in crate::basicswap) sent: u64,
    pub(in crate::basicswap) expires: u64,
    pub(in crate::basicswap) valid_until: u64,
    pub(in crate::basicswap) key: [u8; 33],
    pub(in crate::basicswap) destination: [u8; 20],
    pub(in crate::basicswap) amount: u64,
    pub(in crate::basicswap) proof: [u8; 32],
    pub(in crate::basicswap) created_at: u64,
}
impl CommittedFollowerParent {
    pub(super) fn from_v2(v: &state_v2::V2Engine) -> Result<Self> {
        let s = v.state.as_ref().ok_or(Failure::NotInitialized)?;
        if s.stage != state_v2::Stage::Committed || s.envelopes.len() != 5 {
            return Err(Failure::Reserved);
        }
        let e = &s.envelopes[0];
        if e.kind != materializer::EnvelopeKind::Bid || e.sent >= e.valid_until {
            return Err(Failure::Identity);
        }
        // Recover the exact nonsecret Bid projection committed by the original
        // materializer. This does not manufacture an authenticated peer token.
        let mut projection = Sha256::new();
        projection.update(b"Smirk/native-follower/public-payload/v1\0");
        projection.update([1]);
        projection.update(7u64.to_be_bytes());
        projection.update(v.admission.session.offer_id);
        projection.update((e.valid_until - e.sent).to_be_bytes());
        projection.update(v.admission.terms.amount_from.to_be_bytes());
        projection.update(v.admission.terms.amount_to.to_be_bytes());
        projection.update(&s.public);
        projection.update(v.admission.destination);
        projection.update(hash(
            s.proof
                .get(..super::super::negotiation::PREFIX_BYTES)
                .ok_or(Failure::Identity)?,
        ));
        projection.update(b"nostr");
        let expected: [u8; 32] = projection.finalize().into();
        if expected != e.public_projection {
            return Err(Failure::Identity);
        }
        Ok(Self {
            id: e.id,
            event: e.event_id,
            sent: e.sent,
            expires: e.expires,
            valid_until: e.valid_until,
            key: s
                .public
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            destination: v.admission.destination,
            amount: v.admission.terms.amount_from,
            proof: hash(&s.proof),
            created_at: s.refund_created_at(),
        })
    }
}
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct BoundRefund {
    pub(super) bid: [u8; 28],
    pub(super) bid_event: [u8; 32],
    pub(super) accept: [u8; 28],
    pub(super) kal: Vec<u8>,
    pub(super) y: Vec<u8>,
    pub(super) peer_q: [u8; 32],
    pub(super) peer_view: Zeroizing<Vec<u8>>,
    pub(super) peer_proof: [u8; 32],
    pub(super) own_proof: [u8; 32],
    pub(super) b2: Vec<u8>,
    pub(super) graph: [u8; 32],
    pub(super) sighash: [u8; 32],
    pub(super) adaptor_sighash: [u8; 32],
    pub(super) statement_deadline: u64,
    pub(super) leader_signature: Vec<u8>,
    pub(super) approval: [u8; 32],
    pub(super) fee_from: u64,
    pub(super) fee_to: u64,
    pub(super) checked_at: u64,
    pub(super) deadline: u64,
    pub(super) encrypted_accept: Vec<Vec<u8>>,
}
impl BoundRefund {
    #[allow(clippy::needless_pass_by_value)] // Consume the checked admission bundle once.
    pub(super) fn new(
        v: &state_v2::V2Engine,
        approval: &FollowerRefundApproval,
        parent: AuthenticatedNegotiation,
        proof: VerifiedNegotiatedDleag,
        frames: Vec<Vec<u8>>,
        now: u64,
    ) -> Result<Self> {
        let own = CommittedFollowerParent::from_v2(v)?;
        let session = &v.admission.session;
        let expected = expected(v)?;
        parent
            .check_binding(&expected, now)
            .map_err(Failure::Protocol)?;
        let NegotiationPayload::Accept(a) = parent.payload() else {
            return Err(Failure::Identity);
        };
        if approval.session != session.digest()
            || approval.fees.event != v.admission.offer_event
            || approval.fees.id != session.offer_id
            || approval.fees.terms != v.admission.terms
            || now < approval.fees.checked_at
            || now < proof.checked_at()
            || now < parent.sent()
            || frames.len() != 5
            || frames
                .iter()
                .any(|b| b.is_empty() || b.len() > super::super::MAX_EVENT_BYTES)
            || proof.role() != NegotiatedProofRole::Leader
            || proof.binding().context != expected
            || proof.binding().parent_id != *parent.id()
            || proof.binding().subtype != 2
            || proof.signing_public_key() != &a.pkal
        {
            return Err(Failure::Identity);
        }
        let (lock, terms, graph, digest) = graph_for_accept(v, &own, a, approval.leader_destination, approval.fees.from)?;
        if digest != approval.graph
            || serialize(&graph.refund_spend) != a.refund_spend_tx.as_slice()
        {
            return Err(Failure::Identity);
        }
        let bound = super::super::otves_statement::bind_follower_refund_bundle(
            session, &own, &parent, &proof, &lock, &terms, &graph, now,
        )
        .map_err(Failure::Protocol)?;
        let deadline = bound.deadline().min(approval.deadline);
        // B2 encodes the exact authenticated deadline. Local approval may constrain
        // execution further but never rewrites the peer transcript or B2 bytes.
        if now >= deadline {
            return Err(Failure::Clock);
        }
        let value = Self {
            bid: own.id,
            bid_event: own.event,
            accept: *parent.id(),
            kal: a.pkal.to_vec(),
            y: proof.encryption_public_key().to_vec(),
            peer_q: *proof.spend_public_key(),
            peer_view: Zeroizing::new(a.kbvl.expose_view_share().to_vec()),
            peer_proof: *proof.proof_sha256(),
            own_proof: own.proof,
            b2: bound.as_bytes().to_vec(),
            graph: digest,
            adaptor_sighash: graph.sighashes(&lock, &terms).map_err(Failure::Protocol)?[1],
            statement_deadline: bound.deadline(),
            sighash: graph.sighashes(&lock, &terms).map_err(Failure::Protocol)?[0],
            leader_signature: a.leader_refund_signature.to_vec(),
            approval: approval.commitment(),
            fee_from: approval.fees.from,
            fee_to: approval.fees.to,
            checked_at: now,
            deadline,
            encrypted_accept: frames,
        };
        value.check_joint(v.state.as_ref().ok_or(Failure::NotInitialized)?)?;
        Ok(value)
    }
    pub(super) fn check_joint(&self, own: &state_v2::State) -> Result<()> {
        use curve25519_dalek::{edwards::CompressedEdwardsY, scalar::Scalar, traits::IsIdentity};
        let scalar = |b: &[u8]| -> Result<Scalar> {
            let be: [u8; 32] = b.try_into().map_err(|_| Failure::Identity)?;
            if be[..28].iter().all(|v| *v == 0)
                && u32::from_be_bytes(be[28..].try_into().expect("fixed")) <= 8
            {
                return Err(Failure::Identity);
            }
            let mut le = be;
            le.reverse();
            Option::<Scalar>::from(Scalar::from_canonical_bytes(le)).ok_or(Failure::Identity)
        };
        let local = scalar(&own.view)?;
        let remote = scalar(&self.peer_view)?;
        let mut joint = (local + remote).to_bytes();
        joint.reverse();
        scalar(&joint)?;
        let q = own.refund_q();
        if local == remote || q == self.peer_q || own.public == self.kal {
            return Err(Failure::RoleAlias);
        }
        let a = CompressedEdwardsY(q)
            .decompress()
            .ok_or(Failure::Identity)?;
        let b = CompressedEdwardsY(self.peer_q)
            .decompress()
            .ok_or(Failure::Identity)?;
        if (a + b).is_identity() {
            return Err(Failure::RoleAlias);
        }
        Ok(())
    }
}
pub(super) fn expected(v: &state_v2::V2Engine) -> Result<ExpectedContext> {
    let own = CommittedFollowerParent::from_v2(v)?;
    let s = &v.admission.session;
    Ok(ExpectedContext {
        scope: s.scope,
        direction: s.direction,
        offer_id: s.offer_id,
        bid_id: own.id,
        expected_sender: s.leader_messaging,
        expected_recipient: s.follower_messaging,
        expected_route_signer: s.leader_route,
        deadline: s.deadline,
    })
}

fn graph_for_accept(v:&state_v2::V2Engine,own:&CommittedFollowerParent,
    a:&super::super::negotiation::Accept,leader_destination:[u8;20],fee_from:u64)
    ->Result<(SuppliedLockTransaction,Terms,Graph,[u8;32])>{
        let lock = SuppliedLockTransaction::decode(&a.lock_tx).map_err(Failure::Protocol)?;
        let delay = CsvDelay::seconds(
            u32::try_from(v.admission.terms.lock_value).map_err(|_| Failure::Identity)?,
        )
        .map_err(Failure::Protocol)?;
        if v.admission.terms.lock_type != 2 {
            return Err(Failure::Identity);
        }
        let terms = Terms::new(
            a.pkal,
            own.key,
            own.amount,
            delay,
            delay,
            FeeRate::sat_per_kvb(fee_from).map_err(Failure::Protocol)?,
            Destination::p2wpkh(leader_destination),
            Destination::p2wpkh(own.destination),
        )
        .map_err(Failure::Protocol)?;
        let graph = Graph::build(&lock, &terms).map_err(Failure::Protocol)?;
        let digest = super::super::otves_statement::graph_digest(&lock, &terms, &graph)
            .map_err(Failure::Protocol)?;
    Ok((lock,terms,graph,digest))
}
#[cfg(feature="basicswap-owned-follower")]
impl FollowerRefundApproval {
    pub(super) fn from_authenticated_accept(v:&state_v2::V2Engine,original:&ReceivedMessage,
        parent:&AuthenticatedNegotiation,approval:[u8;32],deadline:u64,now:u64)->Result<Self>{
        let fees=CheckedOfferFeePolicy::from_received(original,now)?;
        if fees.event!=v.admission.offer_event || fees.terms!=v.admission.terms {return Err(Failure::Identity);}
        let NegotiationPayload::Accept(a)=parent.payload() else{return Err(Failure::Identity);};
        let tx:bitcoin::Transaction=bitcoin::consensus::deserialize(&a.refund_spend_tx).map_err(|_|Failure::Encoding)?;
        if tx.output.len()!=1 {return Err(Failure::Identity);}
        let script=tx.output[0].script_pubkey.as_bytes();
        if script.len()!=22 || script[..2]!=[0,20] {return Err(Failure::Identity);}
        let destination:[u8;20]=script[2..].try_into().map_err(|_|Failure::Identity)?;
        let own=CommittedFollowerParent::from_v2(v)?;
        let (_,_,_,graph)=graph_for_accept(v,&own,a,destination,fees.from)?;
        Self::new(fees,v.admission.session.digest(),approval,destination,graph,deadline)
    }
}
