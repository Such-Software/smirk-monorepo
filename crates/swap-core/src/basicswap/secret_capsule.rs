//! Offline, volatile ordinary-follower refund signature policy. Disabled by default.
//!
//! No proof/adaptor secret production, wallet key import, persistence, network,
//! chain admission or funding authority. The caller supplies fresh session entropy
//! and retains the pre-bid association. Recreating entropy/context can recreate a
//! key; this is not a durable nonce ledger or restart-authoring API.
use k256::elliptic_curve::scalar::IsHigh;
use super::{
    ltc_graph::{Graph, SuppliedLockTransaction, Terms},
    negotiation::{AuthenticatedNegotiation, Direction, ExpectedContext, NegotiationPayload},
    verification::{verify_ecdsa_otves, NegotiatedProofRole, VerifiedNegotiatedDleag},
    Error, Result,
};
use bitcoin::consensus::serialize;
use hmac::{Hmac, Mac};
use k256::{
    ecdsa::{
        signature::hazmat::{PrehashSigner, PrehashVerifier},
        Signature, SigningKey, VerifyingKey,
    },
    PublicKey,
};
use sha2::Sha256;
use zeroize::Zeroizing;

/// Public, caller-retained pre-bid context. It deliberately has no bid identifier:
/// that identifier depends on the later encrypted bid containing the derived PKAF.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FollowerContext {
    pub scope: [u8; 32],
    pub offer_id: [u8; 28],
    pub leader_messaging_key: [u8; 33],
    pub follower_messaging_key: [u8; 33],
    pub route_signer: [u8; 32],
    pub deadline: u64,
}
impl FollowerContext {
    fn accepted(self, bid_id: [u8; 28]) -> ExpectedContext {
        ExpectedContext {
            scope: self.scope,
            direction: Direction::LtcForWow,
            offer_id: self.offer_id,
            bid_id,
            expected_sender: self.leader_messaging_key,
            expected_recipient: self.follower_messaging_key,
            expected_route_signer: self.route_signer,
            deadline: self.deadline,
        }
    }
    fn validate(&self, now: u64) -> Result<()> {
        if self.scope == [0; 32]
            || self.offer_id == [0; 28]
            || now >= self.deadline
            || self.leader_messaging_key == self.follower_messaging_key
        {
            return Err(Error("invalid or expired follower session context"));
        }
        for key in [self.leader_messaging_key, self.follower_messaging_key] {
            PublicKey::from_sec1_bytes(&key).map_err(|_| Error("invalid session messaging key"))?;
        }
        k256::schnorr::VerifyingKey::from_bytes((&self.route_signer).into())
            .map_err(|_| Error("invalid session route signer"))?;
        Ok(())
    }
}

/// Dedicated protocol signing key, never a wallet spending key. Entropy must be
/// independently generated for this session and not reused for another purpose.
/// Secrets implement neither Clone, Debug nor serialization.
/// ```compile_fail
/// use swap_core::basicswap::secret_capsule::PreparedFollower;
/// fn exposes<T: Clone>() {} exposes::<PreparedFollower>();
/// ```
/// ```compile_fail
/// use swap_core::basicswap::secret_capsule::PreparedFollower;
/// fn exposes<T: std::fmt::Debug>() {} exposes::<PreparedFollower>();
/// ```
/// ```compile_fail
/// use swap_core::basicswap::secret_capsule::PreparedFollower;
/// fn exposes<T: serde::Serialize>() {} exposes::<PreparedFollower>();
/// ```
/// ```compile_fail
/// use swap_core::basicswap::secret_capsule::PreparedFollower;
/// fn exposes<T: for<'de> serde::Deserialize<'de>>() {} exposes::<PreparedFollower>();
/// ```
pub struct PreparedFollower {
    context: FollowerContext,
    signing: SigningKey,
    prepared_at: u64,
}
impl PreparedFollower {
    pub fn new(entropy: Zeroizing<[u8; 32]>, context: FollowerContext, now: u64) -> Result<Self> {
        context.validate(now)?;
        if entropy.iter().all(|b| *b == 0) {
            return Err(Error("session entropy must not be zero"));
        }
        // Rejection avoids scalar reduction bias. The public context and purpose
        // are domain-separated from messaging, wallet and future proof keys.
        for counter in 0u32..1024 {
            let mut mac = Hmac::<Sha256>::new_from_slice(entropy.as_ref())
                .map_err(|_| Error("session derivation failed"))?;
            mac.update(b"Smirk/BasicSwap/v7/offline/follower/KAF/v1\0");
            mac.update(&context.scope);
            mac.update(&context.offer_id);
            mac.update(&context.leader_messaging_key);
            mac.update(&context.follower_messaging_key);
            mac.update(&context.route_signer);
            mac.update(&context.deadline.to_be_bytes());
            mac.update(&counter.to_be_bytes());
            let bytes = Zeroizing::new(<[u8; 32]>::from(mac.finalize().into_bytes()));
            if let Ok(signing) = SigningKey::from_slice(bytes.as_ref()) {
                drop(entropy);
                return Ok(Self {
                    context,
                    signing,
                    prepared_at: now,
                });
            }
        }
        Err(Error("session signing key derivation exhausted"))
    }
    pub fn signing_public_key(&self) -> [u8; 33] {
        self.signing
            .verifying_key()
            .to_sec1_point(true)
            .as_bytes()
            .try_into()
            .expect("compressed key")
    }
    /// Consume the prepared key exactly once, including on any refusal. Bind the
    /// authenticated Accept and its verified leader proof to this pre-bid key.
    /// The expected bid ID is retained by the caller, never adopted from Accept.
    /// This is signature policy only, not admission of the lock's funding inputs.
    #[allow(clippy::too_many_arguments)]
    pub fn bind_accepted_bid(
        self,
        expected_bid_id: [u8; 28],
        parent: &AuthenticatedNegotiation,
        leader: &VerifiedNegotiatedDleag,
        lock: &SuppliedLockTransaction,
        terms: &Terms,
        graph: &Graph,
        now: u64,
    ) -> Result<RefundCapsule> {
        self.context.validate(now)?;
        if now < self.prepared_at || now < leader.checked_at() {
            return Err(Error("follower session clock regressed"));
        }
        let NegotiationPayload::Accept(accept) = parent.payload() else {
            return Err(Error("follower requires a leader Accept"));
        };
        let context = self.context.accepted(expected_bid_id);
        parent.check_binding(&context, now)?;
        if expected_bid_id == [0; 28]
            || accept.bid_id != expected_bid_id
            || leader.role() != NegotiatedProofRole::Leader
            || leader.binding().context != context
            || leader.binding().parent_id != *parent.id()
            || leader.signing_public_key() != terms.leader_key()
            || self.signing_public_key() != *terms.follower_key()
        {
            return Err(Error("accepted refund role key or context differs"));
        }
        let hashes = graph.sighashes(lock, terms)?;
        if accept.lock_tx.as_slice() != serialize(lock.transaction())
            || accept.lock_script.as_slice() != terms.lock_script().as_bytes()
            || accept.refund_tx.as_slice() != serialize(&graph.refund)
            || accept.refund_script.as_slice() != terms.refund_script().as_bytes()
            || accept.refund_spend_tx.as_slice() != serialize(&graph.refund_spend)
            || accept.pkal != *terms.leader_key()
        {
            return Err(Error("Accept differs from canonical refund graph"));
        }
        check_signature(
            &accept.leader_refund_signature,
            terms.leader_key(),
            &hashes[0],
        )?;
        let deadline = context
            .deadline
            .min(parent.expires())
            .min(leader.valid_until());
        if now >= deadline {
            return Err(Error("accepted proof expired"));
        }
        Ok(RefundCapsule {
            signing: Some(self.signing),
            bid_id: context.bid_id,
            encryption_key: *leader.encryption_public_key(),
            hashes: [hashes[0], hashes[1]],
            bound_at: now,
            deadline,
        })
    }
}

fn check_signature(bytes: &[u8], public: &[u8; 33], digest: &[u8; 32]) -> Result<()> {
    let der = bytes
        .strip_suffix(&[1])
        .ok_or(Error("refund signature requires SIGHASH_ALL"))?;
    let sig = Signature::from_der(der).map_err(|_| Error("invalid refund DER signature"))?;
    if sig.to_der().as_bytes() != der || sig.s().is_high().into() {
        return Err(Error("refund signature is noncanonical or high S"));
    }
    VerifyingKey::from_sec1_bytes(public)
        .map_err(|_| Error("invalid refund signing key"))?
        .verify_prehash(digest, &sig)
        .map_err(|_| Error("refund signature verification failed"))
}

/// Volatile, single-attempt signing handle. Dropping it drops the zeroizing k256 key.
/// No serialization, cloning, recovery constructor or caller-selected nonce exists.
/// ```compile_fail
/// use swap_core::basicswap::secret_capsule::RefundCapsule;
/// fn exposes<T: Clone>() {} exposes::<RefundCapsule>();
/// ```
/// ```compile_fail
/// use swap_core::basicswap::secret_capsule::RefundCapsule;
/// fn exposes<T: std::fmt::Debug>() {} exposes::<RefundCapsule>();
/// ```
/// ```compile_fail
/// use swap_core::basicswap::secret_capsule::RefundCapsule;
/// fn exposes<T: serde::Serialize>() {} exposes::<RefundCapsule>();
/// ```
/// ```compile_fail
/// use swap_core::basicswap::secret_capsule::RefundCapsule;
/// fn exposes<T: for<'de> serde::Deserialize<'de>>() {} exposes::<RefundCapsule>();
/// ```
pub struct RefundCapsule {
    signing: Option<SigningKey>,
    bid_id: [u8; 28],
    encryption_key: [u8; 33],
    hashes: [[u8; 32]; 2],
    bound_at: u64,
    deadline: u64,
}
impl RefundCapsule {
    /// Consume the signing key before all checks. RFC6979 signing is internal to
    /// k256; the derived key belongs only to this session and this one refund.
    pub fn sign_once(&mut self, now: u64) -> Result<SignedRefund> {
        let signing = self
            .signing
            .take()
            .ok_or(Error("refund signing attempt already consumed"))?;
        if now < self.bound_at || now >= self.deadline {
            return Err(Error("refund signing clock regressed or expired"));
        }
        let signature: Signature = signing
            .sign_prehash(&self.hashes[0])
            .map_err(|_| Error("refund signing failed"))?;
        let mut plain = signature.to_der().as_bytes().to_vec();
        plain.push(1);
        Ok(SignedRefund {
            bid_id: self.bid_id,
            signing_key: signing
                .verifying_key()
                .to_sec1_point(true)
                .as_bytes()
                .try_into()
                .expect("compressed key"),
            encryption_key: self.encryption_key,
            refund_spend_hash: self.hashes[1],
            signature: plain,
            signed_at: now,
            deadline: self.deadline,
        })
    }
}

/// Public signature plus its exact offline association. No secret key is retained.
/// No unverified/deserialized constructor can bypass adaptor verification.
pub struct SignedRefund {
    bid_id: [u8; 28],
    signing_key: [u8; 33],
    encryption_key: [u8; 33],
    refund_spend_hash: [u8; 32],
    signature: Vec<u8>,
    signed_at: u64,
    deadline: u64,
}
impl SignedRefund {
    pub fn signature(&self) -> &[u8] {
        &self.signature
    }
    pub fn refund_spend_digest(&self) -> &[u8; 32] {
        &self.refund_spend_hash
    }
    /// Encode MSG3 (kind 8), only with an externally supplied valid adaptor
    /// ciphertext. Product code cannot produce that ciphertext in this slice.
    /// Encoding is not transport dispatch, funding admission or peer acceptance.
    pub fn encode_msg3(self, adaptor: &[u8], now: u64) -> Result<Vec<u8>> {
        if now < self.signed_at || now >= self.deadline {
            return Err(Error("MSG3 clock regressed or expired"));
        }
        verify_ecdsa_otves(
            adaptor,
            &self.signing_key,
            &self.encryption_key,
            &self.refund_spend_hash,
        )?;
        let mut wire = vec![8];
        for (tag, value) in [
            (10, self.bid_id.as_slice()),
            (18, adaptor),
            (26, self.signature.as_slice()),
        ] {
            wire.push(tag);
            let mut length = value.len();
            while length >= 128 {
                wire.push(u8::try_from(length & 127).expect("seven bits") | 128);
                length >>= 7;
            }
            wire.push(u8::try_from(length).expect("seven bits"));
            wire.extend_from_slice(value);
        }
        Ok(wire)
    }
}

mod sealed {
    pub trait Sealed {}
}
/// Reserved secret-production boundary. Its only implementation refuses; no C
/// secret-side entry point is exposed. New implementations require source review.
/// ```compile_fail
/// use swap_core::basicswap::{Result, secret_capsule::ProtocolSecretProducer};
/// struct OpenProducer;
/// impl ProtocolSecretProducer for OpenProducer {
///     fn prove_dleag(&mut self) -> Result<Vec<u8>> { Ok(vec![]) }
///     fn sign_refund_adaptor(&mut self) -> Result<Vec<u8>> { Ok(vec![]) }
/// }
/// ```
pub trait ProtocolSecretProducer: sealed::Sealed {
    fn prove_dleag(&mut self) -> Result<Vec<u8>>;
    fn sign_refund_adaptor(&mut self) -> Result<Vec<u8>>;
}
pub struct ClosedSecretProducer;
impl sealed::Sealed for ClosedSecretProducer {}
impl ProtocolSecretProducer for ClosedSecretProducer {
    fn prove_dleag(&mut self) -> Result<Vec<u8>> {
        Err(Error("DLEAG secret production is unavailable"))
    }
    fn sign_refund_adaptor(&mut self) -> Result<Vec<u8>> {
        Err(Error("adaptor secret production is unavailable"))
    }
}
