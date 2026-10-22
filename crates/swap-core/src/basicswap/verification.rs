//! Fixed public-input verification for the pinned BasicSwap v0.19.0 algorithms.
//!
//! A verified statement binds only its exact public inputs and evidence digest.
//! It conveys no session, authorization, transaction, recovery or funding claim.
//! This module has no signing, proving, decryption or extraction API.

use super::{
    negotiation::{
        AuthenticatedNegotiation, NegotiationPayload, ProofAssembly, ProofBinding, PREFIX_BYTES,
    },
    Error, Result,
};
use k256::{elliptic_curve::sec1::ToEncodedPoint, PublicKey};
use sha2::{Digest, Sha256};

pub const DLEAG_PROOF_BYTES: usize = 48_893;
pub const ECDSA_OTVES_BYTES: usize = 196;

/// An immutable statement that the fixed 252-bit, default-generator proof verified.
///
/// Only [`verify_dleag`] constructs this type. It has no deserialization implementation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedDleag {
    secp_public_key: [u8; 33],
    ed_public_key: [u8; 32],
    proof_sha256: [u8; 32],
}

impl VerifiedDleag {
    pub fn secp_public_key(&self) -> &[u8; 33] {
        &self.secp_public_key
    }
    pub fn ed_public_key(&self) -> &[u8; 32] {
        &self.ed_public_key
    }
    pub fn proof_sha256(&self) -> &[u8; 32] {
        &self.proof_sha256
    }
}

/// An immutable statement that an encrypted ECDSA signature verified for these inputs.
///
/// The signing public key and proof encryption public key have separate roles.
/// Only [`verify_ecdsa_otves`] constructs this type; it cannot be deserialized.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedEncryptedSignature {
    signing_public_key: [u8; 33],
    encryption_public_key: [u8; 33],
    message: [u8; 32],
    ciphertext_sha256: [u8; 32],
}

impl VerifiedEncryptedSignature {
    pub fn signing_public_key(&self) -> &[u8; 33] {
        &self.signing_public_key
    }
    pub fn encryption_public_key(&self) -> &[u8; 33] {
        &self.encryption_public_key
    }
    pub fn message(&self) -> &[u8; 32] {
        &self.message
    }
    pub fn ciphertext_sha256(&self) -> &[u8; 32] {
        &self.ciphertext_sha256
    }
}

unsafe extern "C" {
    fn smirk_basicswap_verify_dleag(
        proof: *const u8,
        length: usize,
        secp: *const u8,
        ed: *const u8,
    ) -> std::ffi::c_int;
    fn smirk_basicswap_verify_otves(
        ciphertext: *const u8,
        length: usize,
        signer: *const u8,
        encryption: *const u8,
        message: *const u8,
    ) -> std::ffi::c_int;
}

/// Verify a fixed-size proof whose prefix equals both expected canonical public keys.
///
/// The pinned Ed25519 predicate rejects noncanonical encodings, small-order points,
/// the identity and points outside the prime-order subgroup.
pub fn verify_dleag(
    proof: &[u8],
    expected_secp: &[u8],
    expected_ed: &[u8],
) -> Result<VerifiedDleag> {
    if proof.len() != DLEAG_PROOF_BYTES {
        return Err(Error("invalid DLEAG proof length"));
    }
    let secp_public_key: [u8; 33] = expected_secp
        .try_into()
        .map_err(|_| Error("invalid DLEAG secp public key length"))?;
    let ed_public_key: [u8; 32] = expected_ed
        .try_into()
        .map_err(|_| Error("invalid DLEAG Ed public key length"))?;
    // SAFETY: Every pointer refers to a live input of the fixed size required by
    // the private C bridge. The bridge retains no pointer and creates its own context.
    let valid = unsafe {
        smirk_basicswap_verify_dleag(
            proof.as_ptr(),
            proof.len(),
            secp_public_key.as_ptr(),
            ed_public_key.as_ptr(),
        )
    };
    if valid != 1 {
        return Err(Error("DLEAG verification failed"));
    }
    Ok(VerifiedDleag {
        secp_public_key,
        ed_public_key,
        proof_sha256: Sha256::digest(proof).into(),
    })
}

/// Verify a fixed-size OtVES ciphertext for a signer, encryption key and 32-byte message.
///
/// This verifies the encrypted signature without imposing low-S on its encrypted s.
pub fn verify_ecdsa_otves(
    ciphertext: &[u8],
    expected_signer: &[u8],
    expected_encryption: &[u8],
    message: &[u8],
) -> Result<VerifiedEncryptedSignature> {
    if ciphertext.len() != ECDSA_OTVES_BYTES {
        return Err(Error("invalid OtVES ciphertext length"));
    }
    let signing_public_key: [u8; 33] = expected_signer
        .try_into()
        .map_err(|_| Error("invalid OtVES signing public key length"))?;
    let encryption_public_key: [u8; 33] = expected_encryption
        .try_into()
        .map_err(|_| Error("invalid OtVES encryption public key length"))?;
    let message: [u8; 32] = message
        .try_into()
        .map_err(|_| Error("invalid OtVES message length"))?;
    // SAFETY: All buffers have the exact size consumed by the private C bridge,
    // remain live throughout the call and are never retained by C.
    let valid = unsafe {
        smirk_basicswap_verify_otves(
            ciphertext.as_ptr(),
            ciphertext.len(),
            signing_public_key.as_ptr(),
            encryption_public_key.as_ptr(),
            message.as_ptr(),
        )
    };
    if valid != 1 {
        return Err(Error("OtVES verification failed"));
    }
    Ok(VerifiedEncryptedSignature {
        signing_public_key,
        encryption_public_key,
        message,
        ciphertext_sha256: Sha256::digest(ciphertext).into(),
    })
}

/// Role proved by the authenticated parent kind, independent of trade direction.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NegotiatedProofRole {
    Follower,
    Leader,
}

/// Public observation linking a verified DLEAG to one authenticated negotiation parent.
///
/// The retained context is a caller-owned association. Envelope authentication
/// does not independently authenticate its scope or an absent wire offer link.
/// This value contains no private view share and has no deserialization path.
/// Its timestamp records verification admission, not continuing
/// authorization, transaction validity, recovery readiness or funding permission.
/// Later use must recheck the current retained context and lifetime.
/// ```compile_fail
/// use swap_core::basicswap::verification::VerifiedNegotiatedDleag;
/// fn restore<T: for<'de> serde::Deserialize<'de>>() {}
/// restore::<VerifiedNegotiatedDleag>();
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedNegotiatedDleag {
    binding: ProofBinding,
    role: NegotiatedProofRole,
    signing_public_key: [u8; 33],
    proof: VerifiedDleag,
    checked_at: u64,
    valid_until: u64,
}

impl VerifiedNegotiatedDleag {
    pub fn binding(&self) -> ProofBinding {
        self.binding
    }
    pub fn role(&self) -> NegotiatedProofRole {
        self.role
    }
    /// Canonical pkaf (follower) or pkal (leader) advertised by the parent.
    pub fn signing_public_key(&self) -> &[u8; 33] {
        &self.signing_public_key
    }
    /// Canonical secp256k1 pkasf or pkasl from the authenticated DLEAG prefix.
    pub fn encryption_public_key(&self) -> &[u8; 33] {
        self.proof.secp_public_key()
    }
    /// Canonical Ed25519 spend-share public key from the authenticated prefix.
    pub fn spend_public_key(&self) -> &[u8; 32] {
        self.proof.ed_public_key()
    }
    pub fn proof_sha256(&self) -> &[u8; 32] {
        self.proof.proof_sha256()
    }
    /// Earliest retained context, parent, bid or proof-split expiry.
    pub fn valid_until(&self) -> u64 {
        self.valid_until
    }
    pub fn checked_at(&self) -> u64 {
        self.checked_at
    }
}

/// Verify the completed proof against its exact authenticated parent and retained context.
///
/// Kind 5 or 13 derives the follower role and pkaf; kind 7 derives the leader
/// role and pkal. The DLEAG secp key is the separate OtVES encryption key.
/// Completion observes the assembly clock watermark and shortest split expiry
/// before any later parent, key or cryptographic refusal. Private parent shares
/// remain borrowed through the authenticated message and are never copied here.
pub fn verify_negotiated_dleag(
    assembly: &mut ProofAssembly,
    parent: &AuthenticatedNegotiation,
    now: u64,
) -> Result<VerifiedNegotiatedDleag> {
    let completed = assembly.complete(now)?;
    let binding = completed.binding();
    parent.check_binding(&binding.context, now)?;
    if parent.id() != &binding.parent_id {
        return Err(Error("negotiated proof parent differs from assembly"));
    }
    let (role, subtype, signing_public_key, prefix) = match parent.payload() {
        NegotiationPayload::Bid(bid) => {
            (NegotiatedProofRole::Follower, 1, bid.pkaf, &bid.kbsf_dleag)
        }
        NegotiationPayload::ReverseIntentAccept(accept) => (
            NegotiatedProofRole::Follower,
            1,
            accept.pkaf,
            &accept.kbsf_dleag,
        ),
        NegotiationPayload::Accept(accept) => (
            NegotiatedProofRole::Leader,
            2,
            accept.pkal,
            &accept.kbsl_dleag,
        ),
        _ => return Err(Error("negotiated message cannot be a proof parent")),
    };
    if binding.subtype != subtype
        || completed.as_bytes().get(..PREFIX_BYTES) != Some(prefix.as_slice())
    {
        return Err(Error(
            "negotiated proof role or authenticated prefix differs",
        ));
    }
    let signing = PublicKey::from_sec1_bytes(&signing_public_key)
        .map_err(|_| Error("invalid negotiated signing public key"))?;
    if signing.to_encoded_point(true).as_bytes() != signing_public_key {
        return Err(Error("noncanonical negotiated signing public key"));
    }
    let proof = verify_dleag(completed.as_bytes(), &prefix[..33], &prefix[33..65])?;
    Ok(VerifiedNegotiatedDleag {
        binding,
        role,
        signing_public_key,
        proof,
        checked_at: now,
        valid_until: completed.valid_until(),
    })
}
