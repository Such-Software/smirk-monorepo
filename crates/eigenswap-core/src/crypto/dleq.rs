//! Cross-curve discrete log equality proof between secp256k1 and ed25519
//! (XMR-28 to XMR-44).
//!
//! The proof system is `sigma_fun` 0.7.0's `CrossCurveDLEQ` over a SHA-256
//! transcript. This module fixes the two second generators to the constants
//! of XMR-29, converts between the wire-shaped byte form and the crate's
//! types with the validity rules of XMR-39, and exposes prove and verify.

use std::sync::OnceLock;

use rand_chacha::ChaCha20Rng;
use rand_core::{CryptoRng, RngCore};
use secp256kfun::{
    marker::{EvenY, NonZero, Normal, Public, Zero},
    Point, Scalar,
};
use sha2::Sha256;
use sigma_fun::{
    ed25519::curve25519_dalek::{
        edwards::{CompressedEdwardsY, EdwardsPoint},
        scalar::Scalar as EdScalar,
    },
    ext::dl_secp256k1_ed25519_eq::{CoreProof, CrossCurveDLEQ, CrossCurveDLEQProof},
    typenum::U31,
    CompactProof, HashTranscript,
};

#[allow(deprecated)]
use sigma_fun::generic_array::GenericArray;

use crate::{
    keys::{decompress_canonical, CrossCurveSecret, KeyError, MoneroPublicShare, SecpPublicKey},
    params::{self, PROOF_BITS, PROOF_CHALLENGE_LEN},
};

type Transcript = HashTranscript<Sha256, ChaCha20Rng>;

/// XMR-39 lets the taker also reject bit commitments `C_Q[i]` that are not
/// canonically encoded or that carry a torsion component; an honest prover
/// never produces either. This crate takes the stricter option. Turning it
/// off restores the upstream rule ("only has to decompress").
///
/// SPEC-GAP(XMR-39): recorded in QUESTIONS.md; unknown 4 of the XMR section
/// asks whether a real peer can ever emit such a commitment.
pub const STRICT_ED25519_COMMITMENTS: bool = true;

/// A refusal raised while decoding or verifying a cross-curve proof. Each
/// variant names the step of XMR-38 or the rule of XMR-39 it enforces.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum DleqRefusal {
    /// XMR-38 step 2: the proof must carry exactly 252 commitments.
    #[error("refused (XMR-38 step 2): proof has {0} commitments, expected 252")]
    WrongCommitmentCount(usize),
    /// XMR-38 step 2: the proof must carry exactly 252 bit responses.
    #[error("refused (XMR-38 step 2): proof has {0} bit responses, expected 252")]
    WrongResponseCount(usize),
    /// XMR-39: a secp256k1 scalar is not below the group order.
    #[error("refused (XMR-39): secp256k1 scalar in the proof is not below n")]
    SecpScalarOutOfRange,
    /// XMR-39: an ed25519 scalar is not canonical.
    #[error("refused (XMR-39): ed25519 scalar in the proof is not canonical")]
    Ed25519ScalarNotCanonical,
    /// XMR-39: a secp256k1 commitment is not a valid non-identity point.
    #[error("refused (XMR-39): secp256k1 commitment {0} is not a valid non-identity point")]
    InvalidSecpCommitment(usize),
    /// XMR-39: an ed25519 commitment does not decompress.
    #[error("refused (XMR-39): ed25519 commitment {0} does not decompress")]
    InvalidEd25519Commitment(usize),
    /// XMR-39 (optional strictness): an ed25519 commitment is not canonical.
    #[error("refused (XMR-39): ed25519 commitment {0} is not canonically encoded")]
    NonCanonicalEd25519Commitment(usize),
    /// XMR-39 (optional strictness): an ed25519 commitment has a torsion component.
    #[error("refused (XMR-39): ed25519 commitment {0} is not torsion-free")]
    TorsionedEd25519Commitment(usize),
    /// XMR-38 steps 3 to 8: the statement is degenerate or the recomputed
    /// challenge differs from the transmitted one.
    #[error("refused (XMR-38): cross-curve proof does not verify for the claimed key pair")]
    ProofInvalid,
}

/// One per-bit response of the proof in wire-shaped bytes:
/// `((z0_P, z0_Q), e0), (z1_P, z1_Q)` (XMR-31, SET-15).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RawBitResponse {
    /// Branch 0 response on secp256k1, big-endian.
    pub z0_secp: [u8; 32],
    /// Branch 0 response on ed25519, little-endian.
    pub z0_ed25519: [u8; 32],
    /// Transmitted branch 0 challenge `e0`.
    pub e0: [u8; PROOF_CHALLENGE_LEN],
    /// Branch 1 response on secp256k1, big-endian.
    pub z1_secp: [u8; 32],
    /// Branch 1 response on ed25519, little-endian.
    pub z1_ed25519: [u8; 32],
}

/// A cross-curve proof as raw byte arrays in the shape of the wire form.
/// Lengths of the two lists are not yet checked; no element is yet validated
/// (XMR-31, XMR-40, SET-15).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RawCrossCurveProof {
    /// `rho_P`, big-endian. May be zero.
    pub sum_blinding_secp: [u8; 32],
    /// `rho_Q`, little-endian.
    pub sum_blinding_ed25519: [u8; 32],
    /// The pairs `(C_P[i], C_Q[i])`, `i` ascending.
    pub commitments: Vec<([u8; 33], [u8; 32])>,
    /// The Fiat-Shamir challenge `c`.
    pub challenge: [u8; PROOF_CHALLENGE_LEN],
    /// The per-bit responses, `i` ascending.
    pub bit_responses: Vec<RawBitResponse>,
    /// Final response on secp256k1, big-endian.
    pub z_secp: [u8; 32],
    /// Final response on ed25519, little-endian.
    pub z_ed25519: [u8; 32],
}

/// A decoded cross-curve proof whose elements all satisfy XMR-39.
#[derive(Clone, Debug, PartialEq)]
pub struct CrossCurveProof(CrossCurveDLEQProof);

/// The second secp256k1 generator `H_P` (XMR-29).
#[must_use]
pub fn h_p() -> Point<Normal, Public, NonZero> {
    let x = params::hex_array::<32>(params::H_P_X_HEX).expect("H_P is a 32-byte hex constant");
    Point::<EvenY, Public, NonZero>::from_xonly_bytes(x)
        .expect("H_P is an x-coordinate on the curve")
        .normalize()
}

/// The second ed25519 generator `H_Q` (XMR-29).
#[must_use]
pub fn h_q() -> EdwardsPoint {
    let bytes =
        params::hex_array::<32>(params::H_Q_COMPRESSED_HEX).expect("H_Q is a 32-byte hex constant");
    CompressedEdwardsY(bytes)
        .decompress()
        .expect("H_Q is a curve point")
}

/// The proof system with the generators fixed to the constants of XMR-29.
/// They are never taken from a peer or from configuration (XMR-38, XMR-42).
fn proof_system() -> &'static CrossCurveDLEQ<Transcript> {
    static SYSTEM: OnceLock<CrossCurveDLEQ<Transcript>> = OnceLock::new();
    SYSTEM.get_or_init(|| CrossCurveDLEQ::<Transcript>::new(h_p(), h_q()))
}

fn secp_scalar(bytes: &[u8; 32]) -> Result<Scalar<Public, Zero>, DleqRefusal> {
    Scalar::<Public, Zero>::from_bytes(*bytes).ok_or(DleqRefusal::SecpScalarOutOfRange)
}

fn ed25519_scalar(bytes: &[u8; 32]) -> Result<EdScalar, DleqRefusal> {
    EdScalar::from_canonical_bytes(*bytes).ok_or(DleqRefusal::Ed25519ScalarNotCanonical)
}

// sigma_fun 0.7.0 is pinned (XMR-7) and exposes generic-array 0.14, which is
// deprecated in favor of 1.x. The two helpers below are the only contact.
#[allow(deprecated)]
type Challenge = GenericArray<u8, U31>;

#[allow(deprecated)]
fn challenge(bytes: &[u8; PROOF_CHALLENGE_LEN]) -> Challenge {
    GenericArray::clone_from_slice(bytes)
}

#[allow(deprecated)]
fn challenge_bytes(value: &Challenge) -> [u8; PROOF_CHALLENGE_LEN] {
    let mut out = [0u8; PROOF_CHALLENGE_LEN];
    out.copy_from_slice(value.as_slice());
    out
}

fn ed25519_commitment(index: usize, bytes: &[u8; 32]) -> Result<EdwardsPoint, DleqRefusal> {
    if !STRICT_ED25519_COMMITMENTS {
        return CompressedEdwardsY(*bytes)
            .decompress()
            .ok_or(DleqRefusal::InvalidEd25519Commitment(index));
    }
    let point = decompress_canonical(bytes).map_err(|error| match error {
        KeyError::NonCanonicalEd25519Point => DleqRefusal::NonCanonicalEd25519Commitment(index),
        _ => DleqRefusal::InvalidEd25519Commitment(index),
    })?;
    if !point.is_torsion_free() {
        return Err(DleqRefusal::TorsionedEd25519Commitment(index));
    }
    Ok(point)
}

impl CrossCurveProof {
    /// Validates a raw proof: both lists have exactly 252 entries (XMR-38
    /// step 2) and every element decodes under XMR-39.
    pub fn from_raw(raw: &RawCrossCurveProof) -> Result<Self, DleqRefusal> {
        if raw.commitments.len() != PROOF_BITS {
            return Err(DleqRefusal::WrongCommitmentCount(raw.commitments.len()));
        }
        if raw.bit_responses.len() != PROOF_BITS {
            return Err(DleqRefusal::WrongResponseCount(raw.bit_responses.len()));
        }
        let sum_blindings = (
            secp_scalar(&raw.sum_blinding_secp)?,
            ed25519_scalar(&raw.sum_blinding_ed25519)?,
        );
        let mut commitments = Vec::with_capacity(PROOF_BITS);
        for (index, (secp, ed25519)) in raw.commitments.iter().enumerate() {
            let secp = Point::<Normal, Public, NonZero>::from_bytes(*secp)
                .ok_or(DleqRefusal::InvalidSecpCommitment(index))?;
            commitments.push((secp, ed25519_commitment(index, ed25519)?));
        }
        let mut bits = Vec::with_capacity(PROOF_BITS);
        for bit in &raw.bit_responses {
            bits.push((
                (
                    (secp_scalar(&bit.z0_secp)?, ed25519_scalar(&bit.z0_ed25519)?),
                    challenge(&bit.e0),
                ),
                (secp_scalar(&bit.z1_secp)?, ed25519_scalar(&bit.z1_ed25519)?),
            ));
        }
        let last = (secp_scalar(&raw.z_secp)?, ed25519_scalar(&raw.z_ed25519)?);
        Ok(Self(CrossCurveDLEQProof {
            sum_blindings,
            commitments,
            proof: CompactProof::<CoreProof> {
                challenge: challenge(&raw.challenge),
                response: (bits, last),
            },
        }))
    }

    /// The wire-shaped byte form (XMR-40, SET-15).
    #[must_use]
    pub fn to_raw(&self) -> RawCrossCurveProof {
        let proof = &self.0;
        let (bits, last) = &proof.proof.response;
        RawCrossCurveProof {
            sum_blinding_secp: proof.sum_blindings.0.to_bytes(),
            sum_blinding_ed25519: proof.sum_blindings.1.to_bytes(),
            commitments: proof
                .commitments
                .iter()
                .map(|(secp, ed25519)| (secp.to_bytes(), ed25519.compress().to_bytes()))
                .collect(),
            challenge: challenge_bytes(&proof.proof.challenge),
            bit_responses: bits
                .iter()
                .map(|((left, e0), right)| RawBitResponse {
                    z0_secp: left.0.to_bytes(),
                    z0_ed25519: left.1.to_bytes(),
                    e0: challenge_bytes(e0),
                    z1_secp: right.0.to_bytes(),
                    z1_ed25519: right.1.to_bytes(),
                })
                .collect(),
            z_secp: last.0.to_bytes(),
            z_ed25519: last.1.to_bytes(),
        }
    }
}

/// Proves that `S^P` and `S^Q` of `secret` share one discrete log below
/// `2^252` (XMR-28, XMR-37).
///
/// Blindings come from `rng`, which must be a cryptographic generator;
/// nonces come from the transcript generator seeded with fresh bytes from
/// `rng` (XMR-17, XMR-41). The range precondition of XMR-37 step 1 is an
/// invariant of [`CrossCurveSecret`].
pub fn prove<R: RngCore + CryptoRng>(secret: &CrossCurveSecret, rng: &mut R) -> CrossCurveProof {
    // SPEC-GAP(XMR-37): the specification asks for a resample when a simulated
    // secp256k1 announcement is the identity; sigma_fun 0.7.0 panics instead.
    // The event has probability about 2^-256 per branch. See QUESTIONS.md.
    let (proof, claim) = proof_system().prove(&secret.ed25519_scalar(), rng);
    debug_assert_eq!(claim.0, secret.public_secp().point());
    debug_assert_eq!(claim.1, secret.public_ed25519().point());
    CrossCurveProof(proof)
}

/// Verifies that `claim_secp` and `claim_ed25519` share one discrete log
/// below `2^252` (XMR-38, XMR-42, XMR-44, SET-29 check 9).
///
/// Step 1 and step 2 of XMR-38 hold by construction of [`CrossCurveProof`];
/// the point rules for `X_P` and `X_Q` hold by construction of the two key
/// types. Steps 3 to 8 run here, with the generators of XMR-29.
pub fn verify(
    proof: &CrossCurveProof,
    claim_secp: &SecpPublicKey,
    claim_ed25519: &MoneroPublicShare,
) -> Result<(), DleqRefusal> {
    if proof_system().verify(&proof.0, (claim_secp.point(), claim_ed25519.point())) {
        Ok(())
    } else {
        Err(DleqRefusal::ProofInvalid)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use rand_core::SeedableRng;
    use secp256kfun::{g, G};
    use sha2::Digest;
    use sigma_fun::ed25519::curve25519_dalek::{
        constants::{ED25519_BASEPOINT_POINT, EIGHT_TORSION},
        traits::Identity,
    };

    use super::*;

    /// One proof shared by the tests of this crate: proving is the slow part.
    pub(crate) fn shared() -> &'static (CrossCurveSecret, CrossCurveProof) {
        static SHARED: OnceLock<(CrossCurveSecret, CrossCurveProof)> = OnceLock::new();
        SHARED.get_or_init(|| {
            let mut rng = ChaCha20Rng::from_seed([0xd1; 32]);
            let secret = CrossCurveSecret::random(&mut rng);
            let proof = prove(&secret, &mut rng);
            (secret, proof)
        })
    }

    fn verify_raw(raw: &RawCrossCurveProof, secret: &CrossCurveSecret) -> Result<(), DleqRefusal> {
        let proof = CrossCurveProof::from_raw(raw)?;
        verify(&proof, &secret.public_secp(), &secret.public_ed25519())
    }

    #[test]
    fn generators_are_the_published_constants() {
        // XMR-29: H_P has even y and its x-coordinate is SHA256 of the uncompressed base point.
        let digest: [u8; 32] = Sha256::digest(G.to_bytes_uncompressed()).into();
        assert_eq!(h_p().to_xonly_bytes(), digest);
        assert!(h_p().is_y_even());
        assert_ne!(h_p(), *G);
        // XMR-29, XMR-42: H_Q is in the prime-order subgroup and is not the base point.
        assert!(h_q().is_torsion_free());
        assert_ne!(h_q(), ED25519_BASEPOINT_POINT);
        assert_ne!(h_q(), EdwardsPoint::identity());
    }

    #[test]
    fn protocol_name_and_tag_match_the_specification() {
        // XMR-33: the name is what sigma_fun derives for the composite protocol.
        let name = CoreProof::default().to_string();
        assert_eq!(name, params::CROSS_CURVE_PROOF_NAME);
        let tag: [u8; 32] = Sha256::digest(name.as_bytes()).into();
        assert_eq!(
            tag,
            params::hex_array::<32>(params::CROSS_CURVE_PROOF_TAG_HEX).expect("hex")
        );
    }

    #[test]
    fn honest_proof_verifies_and_round_trips() {
        let (secret, proof) = shared();
        verify(proof, &secret.public_secp(), &secret.public_ed25519()).expect("honest proof");
        let raw = proof.to_raw();
        assert_eq!(raw.commitments.len(), PROOF_BITS);
        assert_eq!(raw.bit_responses.len(), PROOF_BITS);
        let decoded = CrossCurveProof::from_raw(&raw).expect("round trip");
        assert_eq!(&decoded, proof);
        assert_eq!(decoded.to_raw(), raw);
    }

    #[test]
    fn proof_is_bound_to_the_claim() {
        let (secret, proof) = shared();
        let other = CrossCurveSecret::random(&mut ChaCha20Rng::from_seed([0xd2; 32]));
        // Mismatched pairs: the two keys do not share a discrete log.
        assert_eq!(
            verify(proof, &other.public_secp(), &secret.public_ed25519()).unwrap_err(),
            DleqRefusal::ProofInvalid
        );
        assert_eq!(
            verify(proof, &secret.public_secp(), &other.public_ed25519()).unwrap_err(),
            DleqRefusal::ProofInvalid
        );
        // A proof for one secret does not transfer to another consistent pair.
        assert_eq!(
            verify(proof, &other.public_secp(), &other.public_ed25519()).unwrap_err(),
            DleqRefusal::ProofInvalid
        );
    }

    #[test]
    fn a_single_flipped_bit_is_rejected_everywhere() {
        // XMR section 11 item 1: any single flipped bit must be rejected, at decode or at verify.
        let (secret, proof) = shared();
        let raw = proof.to_raw();
        let mut cases: Vec<RawCrossCurveProof> = Vec::new();
        let mut push = |edit: &dyn Fn(&mut RawCrossCurveProof)| {
            let mut copy = raw.clone();
            edit(&mut copy);
            cases.push(copy);
        };
        push(&|p| p.sum_blinding_secp[31] ^= 1);
        push(&|p| p.sum_blinding_ed25519[0] ^= 1);
        push(&|p| p.challenge[0] ^= 1);
        push(&|p| p.challenge[30] ^= 0x80);
        push(&|p| p.z_secp[31] ^= 1);
        push(&|p| p.z_ed25519[0] ^= 1);
        for index in [0, 1, 100, 251] {
            push(&|p| p.commitments[index].0[32] ^= 1);
            push(&|p| p.commitments[index].1[0] ^= 1);
            push(&|p| p.bit_responses[index].z0_secp[31] ^= 1);
            push(&|p| p.bit_responses[index].z0_ed25519[0] ^= 1);
            push(&|p| p.bit_responses[index].e0[15] ^= 1);
            push(&|p| p.bit_responses[index].z1_secp[31] ^= 1);
            push(&|p| p.bit_responses[index].z1_ed25519[0] ^= 1);
        }
        assert!(cases.len() > 30);
        for case in &cases {
            assert!(verify_raw(case, secret).is_err());
        }
    }

    #[test]
    fn commitment_and_response_counts_must_be_exactly_252() {
        // XMR-38 step 2, XMR-39: the 252-bit bound is structural.
        let (_, proof) = shared();
        let raw = proof.to_raw();
        let mut short = raw.clone();
        short.commitments.pop();
        assert_eq!(
            CrossCurveProof::from_raw(&short).unwrap_err(),
            DleqRefusal::WrongCommitmentCount(251)
        );
        let mut long = raw.clone();
        long.commitments.push(raw.commitments[0]);
        assert_eq!(
            CrossCurveProof::from_raw(&long).unwrap_err(),
            DleqRefusal::WrongCommitmentCount(253)
        );
        let mut short = raw.clone();
        short.bit_responses.pop();
        assert_eq!(
            CrossCurveProof::from_raw(&short).unwrap_err(),
            DleqRefusal::WrongResponseCount(251)
        );
        let mut long = raw.clone();
        long.bit_responses.push(raw.bit_responses[0]);
        assert_eq!(
            CrossCurveProof::from_raw(&long).unwrap_err(),
            DleqRefusal::WrongResponseCount(253)
        );
        let mut empty = raw;
        empty.commitments.clear();
        empty.bit_responses.clear();
        assert_eq!(
            CrossCurveProof::from_raw(&empty).unwrap_err(),
            DleqRefusal::WrongCommitmentCount(0)
        );
    }

    #[test]
    fn element_validity_rules_are_enforced() {
        // XMR-39, one case per rule.
        let (_, proof) = shared();
        let raw = proof.to_raw();

        let mut case = raw.clone();
        case.sum_blinding_secp = [0xff; 32];
        assert_eq!(
            CrossCurveProof::from_raw(&case).unwrap_err(),
            DleqRefusal::SecpScalarOutOfRange
        );

        let mut case = raw.clone();
        case.sum_blinding_ed25519 = [0xff; 32];
        assert_eq!(
            CrossCurveProof::from_raw(&case).unwrap_err(),
            DleqRefusal::Ed25519ScalarNotCanonical
        );

        let mut case = raw.clone();
        case.bit_responses[7].z1_secp = [0xff; 32];
        assert_eq!(
            CrossCurveProof::from_raw(&case).unwrap_err(),
            DleqRefusal::SecpScalarOutOfRange
        );

        let mut case = raw.clone();
        case.z_ed25519 = [0xff; 32];
        assert_eq!(
            CrossCurveProof::from_raw(&case).unwrap_err(),
            DleqRefusal::Ed25519ScalarNotCanonical
        );

        let mut case = raw.clone();
        case.commitments[3].0 = [0; 33];
        assert_eq!(
            CrossCurveProof::from_raw(&case).unwrap_err(),
            DleqRefusal::InvalidSecpCommitment(3)
        );

        let mut case = raw.clone();
        case.commitments[4].1 = {
            let mut y_is_two = [0u8; 32];
            y_is_two[0] = 2;
            y_is_two
        };
        assert_eq!(
            CrossCurveProof::from_raw(&case).unwrap_err(),
            DleqRefusal::InvalidEd25519Commitment(4)
        );

        let mut case = raw.clone();
        case.commitments[5].1[31] |= 0x80;
        let refusal = CrossCurveProof::from_raw(&case);
        // Flipping the sign bit yields the negated point, which is canonical; it must fail later.
        assert!(
            refusal.is_ok()
                || matches!(refusal, Err(DleqRefusal::NonCanonicalEd25519Commitment(5)))
        );

        let mut case = raw.clone();
        let torsioned = CompressedEdwardsY(raw.commitments[6].1)
            .decompress()
            .expect("valid")
            + EIGHT_TORSION[1];
        case.commitments[6].1 = torsioned.compress().to_bytes();
        assert_eq!(
            CrossCurveProof::from_raw(&case).unwrap_err(),
            DleqRefusal::TorsionedEd25519Commitment(6)
        );

        let mut case = raw.clone();
        case.commitments[8].1 = {
            // y = p + 1 is a non-canonical encoding of the identity.
            let mut bytes = [0xffu8; 32];
            bytes[0] = 0xee;
            bytes[31] = 0x7f;
            bytes
        };
        assert_eq!(
            CrossCurveProof::from_raw(&case).unwrap_err(),
            DleqRefusal::NonCanonicalEd25519Commitment(8)
        );

        // A zero rho_P and zero responses decode (XMR-31, XMR-39); they then fail verification.
        let mut case = raw;
        case.sum_blinding_secp = [0; 32];
        case.z_secp = [0; 32];
        assert!(CrossCurveProof::from_raw(&case).is_ok());
    }

    #[test]
    fn degenerate_statements_are_rejected() {
        let (secret, proof) = shared();
        let raw = proof.to_raw();

        // XMR-38 step 4: C_P[i] - H_P[i] must not be the identity. H_P[0] is H_P itself.
        let mut case = raw.clone();
        case.commitments[0].0 = h_p().to_bytes();
        assert_eq!(
            verify_raw(&case, secret).unwrap_err(),
            DleqRefusal::ProofInvalid
        );

        // XMR-38 step 5: U_P must not be the identity. One commitment equal to
        // rho_P * G_P and the rest cancelling in pairs gives a zero sum.
        let mut case = raw.clone();
        let rho = Scalar::<Public, Zero>::from_bytes(raw.sum_blinding_secp).expect("valid");
        let rho_point = g!(rho * G)
            .normalize()
            .non_zero()
            .expect("non-zero blinding sum");
        let two_g = g!(G + G)
            .normalize()
            .non_zero()
            .expect("2G is not the identity");
        case.commitments[0].0 = rho_point.to_bytes();
        for index in 1..=248 {
            // 124 pairs of G and -G cancel.
            case.commitments[index].0 = if index % 2 == 1 {
                G.to_bytes()
            } else {
                (-*G).to_bytes()
            };
        }
        case.commitments[249].0 = G.to_bytes();
        case.commitments[250].0 = G.to_bytes();
        case.commitments[251].0 = (-two_g).to_bytes();
        let sum = case.commitments.iter().fold(
            Point::<Normal, Public, Zero>::zero().non_normal(),
            |acc, (bytes, _)| {
                let point = Point::<Normal, Public, NonZero>::from_bytes(*bytes).expect("valid");
                g!(acc + point)
            },
        );
        assert_eq!(
            g!(sum - rho * G).normalize(),
            Point::<Normal, Public, Zero>::zero()
        );
        assert_eq!(
            verify_raw(&case, secret).unwrap_err(),
            DleqRefusal::ProofInvalid
        );
    }

    #[test]
    fn claim_point_rules_hold_before_verification() {
        // XMR-38 step 3, XMR-39: X_Q must be canonical, torsion-free and not the
        // identity. The key type refuses each, so `verify` cannot be reached with one.
        let (secret, _) = shared();
        let torsioned = secret.public_ed25519().point() + EIGHT_TORSION[1];
        assert_eq!(
            MoneroPublicShare::from_bytes(torsioned.compress().to_bytes()).unwrap_err(),
            KeyError::Ed25519Torsion
        );
        assert_eq!(
            MoneroPublicShare::from_bytes(EdwardsPoint::identity().compress().to_bytes())
                .unwrap_err(),
            KeyError::Ed25519Identity
        );
        assert_eq!(
            SecpPublicKey::from_bytes([0; 33]).unwrap_err(),
            KeyError::InvalidSecpPoint
        );
    }

    #[test]
    fn proofs_use_fresh_randomness() {
        // XMR-17: two proofs for the same secret share no blinding or commitment.
        let secret = CrossCurveSecret::random(&mut ChaCha20Rng::from_seed([0xd3; 32]));
        let mut rng = ChaCha20Rng::from_seed([0xd4; 32]);
        let first = prove(&secret, &mut rng).to_raw();
        let second = prove(&secret, &mut rng).to_raw();
        assert_ne!(first.sum_blinding_secp, second.sum_blinding_secp);
        assert_ne!(first.challenge, second.challenge);
        assert!(first
            .commitments
            .iter()
            .zip(&second.commitments)
            .all(|(a, b)| a != b));
        verify_raw(&first, &secret).expect("first verifies");
        verify_raw(&second, &secret).expect("second verifies");
    }

    /// The pre-4.13.0 construction, with the base points as second generators
    /// (XMR-42, XMR-43). Used only to show that such a proof is rejected.
    fn pre_fix_system() -> CrossCurveDLEQ<Transcript> {
        CrossCurveDLEQ::<Transcript>::new(G.normalize(), ED25519_BASEPOINT_POINT)
    }

    #[test]
    fn pre_fix_generators_are_rejected_both_ways() {
        // XMR section 11 item 3: a proof made with H = G must fail under the fixed rules.
        let secret = CrossCurveSecret::random(&mut ChaCha20Rng::from_seed([0xd5; 32]));
        let mut rng = ChaCha20Rng::from_seed([0xd6; 32]);
        let (old_proof, claim) = pre_fix_system().prove(&secret.ed25519_scalar(), &mut rng);
        assert!(pre_fix_system().verify(&old_proof, claim));
        let old = CrossCurveProof(old_proof);
        assert_eq!(
            verify(&old, &secret.public_secp(), &secret.public_ed25519()).unwrap_err(),
            DleqRefusal::ProofInvalid
        );
        // And the reverse: a current proof does not verify under the old generators.
        let (current_secret, current) = shared();
        assert!(!pre_fix_system().verify(
            &current.0,
            (
                current_secret.public_secp().point(),
                current_secret.public_ed25519().point()
            )
        ));
    }

    /// An independent verifier written from the prose of XMR-30 and XMR-34 to
    /// XMR-38 with raw curve operations and SHA-256. It does not call
    /// `sigma_fun`'s verifier, so it checks that the specification's
    /// transcript, generator powers and challenge mapping are what the pinned
    /// crate implements.
    fn specification_verifier(
        raw: &RawCrossCurveProof,
        x_p: Point<Normal, Public, NonZero>,
        x_q: EdwardsPoint,
    ) -> bool {
        fn e_p(e: &[u8; 31]) -> Scalar<Public, Zero> {
            // XMR-35: big-endian on secp256k1.
            let mut bytes = [0u8; 32];
            bytes[1..].copy_from_slice(e);
            Scalar::<Public, Zero>::from_bytes(bytes).expect("31 bytes are below n")
        }
        fn e_q(e: &[u8; 31]) -> EdScalar {
            // XMR-35: little-endian on ed25519.
            let mut bytes = [0u8; 32];
            bytes[..31].copy_from_slice(e);
            EdScalar::from_canonical_bytes(bytes).expect("31 bytes are below l")
        }
        fn xor(a: &[u8; 31], b: &[u8; 31]) -> [u8; 31] {
            let mut out = [0u8; 31];
            for (slot, (x, y)) in out.iter_mut().zip(a.iter().zip(b)) {
                *slot = x ^ y;
            }
            out
        }
        let secp = |bytes: &[u8; 32]| Scalar::<Public, Zero>::from_bytes(*bytes).expect("valid");
        let ed = |bytes: &[u8; 32]| EdScalar::from_canonical_bytes(*bytes).expect("valid");

        if raw.commitments.len() != 252 || raw.bit_responses.len() != 252 || !x_q.is_torsion_free()
        {
            return false;
        }
        let tag: [u8; 32] = Sha256::digest(params::CROSS_CURVE_PROOF_NAME.as_bytes()).into();
        let mut statement = Sha256::new();
        statement.update(tag);
        statement.update(tag);
        let mut announcement: Vec<u8> = Vec::new();

        let c = raw.challenge;
        let mut h_p_i = h_p();
        let mut h_q_i = h_q();
        let mut sum_p = Point::<Normal, Public, Zero>::zero().non_normal();
        let mut sum_q = EdwardsPoint::identity();
        for (index, ((c_p, c_q), bit)) in raw.commitments.iter().zip(&raw.bit_responses).enumerate()
        {
            if index > 0 {
                // XMR-29: H[i] = 2^i * H.
                h_p_i = g!(h_p_i + h_p_i)
                    .normalize()
                    .non_zero()
                    .expect("power of two");
                h_q_i += h_q_i;
            }
            let c_p = Point::<Normal, Public, NonZero>::from_bytes(*c_p).expect("valid");
            let c_q = CompressedEdwardsY(*c_q).decompress().expect("valid");
            let Some(c_p_minus) = g!(c_p - h_p_i).normalize().non_zero() else {
                return false;
            };
            let c_q_minus = c_q - h_q_i;
            statement.update(c_p.to_bytes());
            statement.update(c_q.compress().as_bytes());
            statement.update(c_p_minus.to_bytes());
            statement.update(c_q_minus.compress().as_bytes());
            sum_p = g!(sum_p + c_p);
            sum_q += c_q;

            let e0 = bit.e0;
            let e1 = xor(&e0, &c);
            let (z0_p, e0_p) = (secp(&bit.z0_secp), e_p(&e0));
            let (z1_p, e1_p) = (secp(&bit.z1_secp), e_p(&e1));
            let Some(a0_p) = g!(z0_p * G - e0_p * c_p).normalize().non_zero() else {
                return false;
            };
            let a0_q = ed(&bit.z0_ed25519) * ED25519_BASEPOINT_POINT - e_q(&e0) * c_q;
            let Some(a1_p) = g!(z1_p * G - e1_p * c_p_minus).normalize().non_zero() else {
                return false;
            };
            let a1_q = ed(&bit.z1_ed25519) * ED25519_BASEPOINT_POINT - e_q(&e1) * c_q_minus;
            announcement.extend_from_slice(&a0_p.to_bytes());
            announcement.extend_from_slice(a0_q.compress().as_bytes());
            announcement.extend_from_slice(&a1_p.to_bytes());
            announcement.extend_from_slice(a1_q.compress().as_bytes());
        }

        // XMR-30: U = sum(C) - rho * G.
        let rho_p = secp(&raw.sum_blinding_secp);
        let Some(u_p) = g!(sum_p - rho_p * G).normalize().non_zero() else {
            return false;
        };
        let u_q = sum_q - ed(&raw.sum_blinding_ed25519) * ED25519_BASEPOINT_POINT;
        statement.update(x_p.to_bytes());
        statement.update(h_p().to_bytes());
        statement.update(u_p.to_bytes());
        statement.update(x_q.compress().as_bytes());
        statement.update(h_q().compress().as_bytes());
        statement.update(u_q.compress().as_bytes());

        let (z_p, c_p) = (secp(&raw.z_secp), e_p(&c));
        let h = h_p();
        let Some(t_pg) = g!(z_p * G - c_p * x_p).normalize().non_zero() else {
            return false;
        };
        let Some(t_ph) = g!(z_p * h - c_p * u_p).normalize().non_zero() else {
            return false;
        };
        let z_q = ed(&raw.z_ed25519);
        let t_qg = z_q * ED25519_BASEPOINT_POINT - e_q(&c) * x_q;
        let t_qh = z_q * h_q() - e_q(&c) * u_q;
        announcement.extend_from_slice(&t_pg.to_bytes());
        announcement.extend_from_slice(&t_ph.to_bytes());
        announcement.extend_from_slice(t_qg.compress().as_bytes());
        announcement.extend_from_slice(t_qh.compress().as_bytes());

        statement.update(&announcement);
        let digest: [u8; 32] = statement.finalize().into();
        digest[..31] == c
    }

    #[test]
    fn specification_transcript_agrees_with_the_pinned_crate() {
        let (secret, proof) = shared();
        let raw = proof.to_raw();
        let x_p = secret.public_secp().point();
        let x_q = secret.public_ed25519().point();
        assert!(specification_verifier(&raw, x_p, x_q));

        // The same independent verifier rejects a tampered proof and a wrong claim.
        let mut tampered = raw.clone();
        tampered.bit_responses[17].z0_secp[31] ^= 1;
        assert!(!specification_verifier(&tampered, x_p, x_q));
        let other = CrossCurveSecret::random(&mut ChaCha20Rng::from_seed([0xd7; 32]));
        assert!(!specification_verifier(
            &raw,
            other.public_secp().point(),
            x_q
        ));
        assert!(!specification_verifier(
            &raw,
            x_p,
            other.public_ed25519().point()
        ));
    }

    #[test]
    fn commitments_open_to_the_bits_of_the_secret() {
        // XMR-30: U_P = x * H_P and U_Q = x * H_Q for an honest proof.
        let (secret, proof) = shared();
        let raw = proof.to_raw();
        let sum_p = raw.commitments.iter().fold(
            Point::<Normal, Public, Zero>::zero().non_normal(),
            |acc, (bytes, _)| {
                let point = Point::<Normal, Public, NonZero>::from_bytes(*bytes).expect("valid");
                g!(acc + point)
            },
        );
        let rho_p = Scalar::<Public, Zero>::from_bytes(raw.sum_blinding_secp).expect("valid");
        let x = secret.secp_scalar();
        let h = h_p();
        assert_eq!(g!(sum_p - rho_p * G).normalize(), g!(x * h).normalize());

        let sum_q: EdwardsPoint = raw
            .commitments
            .iter()
            .map(|(_, bytes)| CompressedEdwardsY(*bytes).decompress().expect("valid"))
            .fold(EdwardsPoint::identity(), |acc, point| acc + point);
        let rho_q = EdScalar::from_canonical_bytes(raw.sum_blinding_ed25519).expect("valid");
        assert_eq!(
            sum_q - rho_q * ED25519_BASEPOINT_POINT,
            secret.ed25519_scalar() * h_q()
        );
    }
}
