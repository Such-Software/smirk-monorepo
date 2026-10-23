//! Immutable B2 public statements. No nonce derivation or secret OtVES producer.
use super::{
    ltc_graph::{Destination, Graph, SuppliedLockTransaction, Terms},
    negotiation::{AuthenticatedNegotiation, Direction, ExpectedContext, NegotiationPayload},
    protocol_vault::{SessionDescriptor, SignerRole},
    verification::{NegotiatedProofRole, VerifiedNegotiatedDleag},
    Error, Result,
};
use bitcoin::consensus::serialize;
use k256::ecdsa::{signature::hazmat::PrehashVerifier, Signature, VerifyingKey};
use sha2::{Digest, Sha256};

pub const PROFILE_VERSION: u8 = 2;
const DOMAIN: &[u8] = b"Smirk/BasicSwap/v7/ltc-wow-mainnet/stock196/statement/v2\0";
const GRAPH_DOMAIN: &[u8] = b"Smirk/BasicSwap/v7/ltc-wow-mainnet/stock196/graph/v1\0";
/// Role-fixed operation slots; a session can never switch its signing role.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum Purpose {
    RefundSpendAdaptor,
    LockSpendAdaptor,
}
impl Purpose {
    pub(crate) fn tag(self) -> u8 {
        match self {
            Self::RefundSpendAdaptor => 1,
            Self::LockSpendAdaptor => 2,
        }
    }
    pub(crate) fn role(self) -> SignerRole {
        match self {
            Self::RefundSpendAdaptor => SignerRole::Follower,
            Self::LockSpendAdaptor => SignerRole::Leader,
        }
    }
}
/// Public bytes may be copied, but no caller can construct or deserialize a
/// validated statement or replace its message, Y, parent, graph or profile.
/// ```compile_fail
/// use swap_core::basicswap::otves_statement::BoundStatement;
/// let _:BoundStatement=serde_json::from_str("{}").unwrap();
/// ```
/// ```compile_fail
/// use swap_core::basicswap::otves_statement::BoundStatement;
/// fn replace(s:&mut BoundStatement) { s.bytes=vec![0;196]; }
/// ```
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BoundStatement {
    pub(crate) bytes: Vec<u8>,
    pub(crate) session: [u8; 32],
    pub(crate) key: [u8; 33],
    pub(crate) purpose: Purpose,
    pub(crate) deadline: u64,
    // Local validation watermark, not part of the interoperable statement bytes.
    pub(crate) checked_at: u64,
}
impl BoundStatement {
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }
    pub fn digest(&self) -> [u8; 32] {
        Sha256::digest(&self.bytes).into()
    }
    pub fn purpose(&self) -> Purpose {
        self.purpose
    }
    pub fn deadline(&self) -> u64 {
        self.deadline
    }
}

/// Initial is the authenticated Bid (ordinary direction) or ReverseIntent.
/// Follower parent is that Bid or the authenticated ReverseIntentAccept. Accept
/// always comes from the leader. Only the counterparty's verified DLEAG supplies
/// Y; the signing public key comes from the committed vault descriptor.
#[allow(clippy::too_many_arguments)]
pub fn bind_statement(
    session: &SessionDescriptor,
    initial: &AuthenticatedNegotiation,
    follower_parent: &AuthenticatedNegotiation,
    accept_parent: &AuthenticatedNegotiation,
    counterparty: &VerifiedNegotiatedDleag,
    lock: &SuppliedLockTransaction,
    terms: &Terms,
    graph: &Graph,
    now: u64,
) -> Result<BoundStatement> {
    let s = &session.session;
    if now < session.created_at || now < counterparty.checked_at() || now >= s.deadline {
        return Err(Error("statement clock outside admitted session"));
    }
    let bid_id = *initial.id();
    let context = |leader: bool| ExpectedContext {
        scope: s.scope,
        direction: s.direction,
        offer_id: s.offer_id,
        bid_id,
        expected_sender: if leader {
            s.leader_messaging
        } else {
            s.follower_messaging
        },
        expected_recipient: if leader {
            s.follower_messaging
        } else {
            s.leader_messaging
        },
        expected_route_signer: if leader {
            s.leader_route
        } else {
            s.follower_route
        },
        deadline: s.deadline,
    };
    let (protocol, initial_deadline, ltc_amount) = match (s.direction, initial.payload()) {
        (Direction::LtcForWow, NegotiationPayload::Bid(b))
            if initial.id() == follower_parent.id() =>
        {
            initial.check_binding(&context(false), now)?;
            (
                b.protocol_version,
                initial.sent().checked_add(b.time_valid),
                b.amount,
            )
        }
        (Direction::WowForLtc, NegotiationPayload::ReverseIntent(b)) => {
            initial.check_binding(&context(true), now)?;
            (
                b.protocol_version,
                initial.sent().checked_add(b.time_valid),
                b.amount_to,
            )
        }
        _ => return Err(Error("statement initial negotiation direction differs")),
    };
    if protocol != 7 {
        return Err(Error("statement requires protocol seven"));
    }
    follower_parent.check_binding(&context(false), now)?;
    accept_parent.check_binding(&context(true), now)?;
    let (follower_key, destination) = match (s.direction, follower_parent.payload()) {
        (Direction::LtcForWow, NegotiationPayload::Bid(b)) => (b.pkaf, &b.dest_af),
        (Direction::WowForLtc, NegotiationPayload::ReverseIntentAccept(b)) => (b.pkaf, &b.dest_af),
        _ => return Err(Error("statement follower parent differs")),
    };
    let NegotiationPayload::Accept(a) = accept_parent.payload() else {
        return Err(Error("statement requires authenticated Accept"));
    };
    if follower_key != *terms.follower_key() || a.pkal != *terms.leader_key() {
        return Err(Error("statement authenticated graph keys differ"));
    }
    let (purpose, peer_role, peer_parent, peer_context, own_key, peer_key) = match s.role {
        SignerRole::Follower => (
            Purpose::RefundSpendAdaptor,
            NegotiatedProofRole::Leader,
            accept_parent,
            context(true),
            terms.follower_key(),
            terms.leader_key(),
        ),
        SignerRole::Leader => (
            Purpose::LockSpendAdaptor,
            NegotiatedProofRole::Follower,
            follower_parent,
            context(false),
            terms.leader_key(),
            terms.follower_key(),
        ),
    };
    if session.signing_public_key != *own_key
        || own_key == peer_key
        || counterparty.role() != peer_role
        || counterparty.binding().context != peer_context
        || counterparty.binding().parent_id != *peer_parent.id()
        || counterparty.signing_public_key() != peer_key
    {
        return Err(Error(
            "statement counterparty proof or committed signing key differs",
        ));
    }
    let sighashes = graph.sighashes(lock, terms)?;
    let destination: [u8; 20] = destination
        .as_slice()
        .try_into()
        .map_err(|_| Error("statement follower destination must be hash160"))?;
    if terms.lock_output().value.to_sat() != ltc_amount
        || graph.claim.output[0].script_pubkey != Destination::p2wpkh(destination).script()
    {
        return Err(Error(
            "statement graph amount or authenticated destination differs",
        ));
    }
    if a.lock_tx.as_slice() != serialize(lock.transaction())
        || a.refund_tx.as_slice() != serialize(&graph.refund)
        || a.refund_spend_tx.as_slice() != serialize(&graph.refund_spend)
        || a.lock_script.as_slice() != terms.lock_script().as_bytes()
        || a.refund_script.as_slice() != terms.refund_script().as_bytes()
    {
        return Err(Error("statement Accept differs from validated graph"));
    }
    let der = a
        .leader_refund_signature
        .strip_suffix(&[1])
        .ok_or(Error("statement refund signature requires SIGHASH_ALL"))?;
    let sig = Signature::from_der(der).map_err(|_| Error("statement refund signature invalid"))?;
    if sig.to_der().as_bytes() != der || sig.normalize_s().is_some() {
        return Err(Error("statement refund signature noncanonical"));
    }
    VerifyingKey::from_sec1_bytes(terms.leader_key())
        .map_err(|_| Error("statement leader key invalid"))?
        .verify_prehash(&sighashes[0], &sig)
        .map_err(|_| Error("statement refund signature verification failed"))?;
    let deadline = s
        .deadline
        .min(initial.expires())
        .min(initial_deadline.ok_or(Error("statement deadline overflow"))?)
        .min(follower_parent.expires())
        .min(accept_parent.expires())
        .min(counterparty.valid_until());
    if now >= deadline {
        return Err(Error("statement authenticated proof expired"));
    }
    let graph_digest = graph_digest(lock, terms, graph)?;
    let message = sighashes[match purpose {
        Purpose::RefundSpendAdaptor => 1,
        Purpose::LockSpendAdaptor => 3,
    }];
    let mut bytes = DOMAIN.to_vec();
    bytes.extend_from_slice(&7u32.to_be_bytes());
    bytes.extend_from_slice(&[s.direction_tag(), s.role.tag(), purpose.tag()]);
    for value in [
        &s.scope[..],
        &s.offer_id,
        &bid_id,
        accept_parent.id(),
        &s.leader_messaging,
        &s.follower_messaging,
        &s.leader_route,
        &s.follower_route,
        &deadline.to_be_bytes(),
        &session.signing_public_key,
        counterparty.encryption_public_key(),
        &message,
        &graph_digest,
    ] {
        bytes.extend_from_slice(value);
    }
    Ok(BoundStatement {
        bytes,
        session: s.digest(),
        key: session.signing_public_key,
        purpose,
        deadline,
        checked_at: now,
    })
}

pub(super) fn graph_digest(lock: &SuppliedLockTransaction, terms: &Terms, graph: &Graph) -> Result<[u8; 32]> {
    graph.validate(lock, terms)?;
    let mut h = Sha256::new();
    h.update(GRAPH_DOMAIN);
    for bytes in [
        serialize(lock.transaction()),
        serialize(&graph.refund),
        serialize(&graph.refund_spend),
        serialize(&graph.swipe),
        serialize(&graph.claim),
        terms.lock_script().into_bytes(),
        terms.refund_script().into_bytes(),
    ] {
        h.update(
            u32::try_from(bytes.len())
                .map_err(|_| Error("statement graph length overflow"))?
                .to_be_bytes(),
        );
        h.update(bytes);
    }
    Ok(h.finalize().into())
}

pub(crate) fn stored_shape(bytes: &[u8]) -> bool {
    bytes.len() == DOMAIN.len() + 4 + 3 + 32 + 28 * 3 + 33 * 4 + 32 * 2 + 8 + 32 * 2
        && bytes.starts_with(DOMAIN)
        && bytes[DOMAIN.len()..DOMAIN.len() + 4] == 7u32.to_be_bytes()
}
