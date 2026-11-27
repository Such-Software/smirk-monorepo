//! ECDSA adaptor ("encrypted") signatures (XMR-45 to XMR-55, BTC-8, SET-14).
//!
//! Built on `ecdsa_fun` 0.10.0 with its `DLEQ` transcript over SHA-256 and a
//! deterministic nonce. The same inputs therefore always yield the same 162
//! bytes, which XMR-55 and BTC-41 rely on.

use core::fmt;

use ecdsa_fun::{
    adaptor::{Adaptor, EncryptedSignature as FunEncryptedSignature, HashTranscript},
    nonce::Deterministic,
};
use rand_chacha::ChaCha20Rng;
use secp256kfun::{
    g,
    marker::{NonZero, Normal, Public, Zero},
    Point, Scalar, G,
};
use sha2::Sha256;
use zeroize::Zeroizing;

use crate::{
    crypto::ecdsa::Signature,
    keys::{BitcoinSecretKey, CrossCurveSecret, SecpPublicKey},
    params::ENCRYPTED_SIGNATURE_LEN,
};

// Byte layout of the serialized adaptor signature (XMR-49, SET-14).
const R_RANGE: core::ops::Range<usize> = 0..33;
const R_HAT_RANGE: core::ops::Range<usize> = 33..66;
const S_HAT_RANGE: core::ops::Range<usize> = 66..98;
// The 32 challenge bytes at 98..130 are an opaque string: every value is valid.
const RESPONSE_RANGE: core::ops::Range<usize> = 130..162;

type Transcript = HashTranscript<Sha256, ChaCha20Rng>;
type AdaptorScheme = Adaptor<Transcript, Deterministic<Sha256>>;

fn scheme() -> AdaptorScheme {
    // `ECDSA::new` leaves `enforce_low_s` off, which XMR-52 requires for recovery.
    AdaptorScheme::default()
}

/// A refusal raised while decoding, verifying or using an adaptor signature.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum AdaptorError {
    /// XMR-49: `R` is not a valid point or is the identity.
    #[error("refused (XMR-49): adaptor signature R is not a valid non-identity point")]
    InvalidR,
    /// XMR-49: the x-coordinate of `R` is zero modulo the group order.
    #[error("refused (XMR-49): x-coordinate of adaptor signature R is zero modulo n")]
    ZeroRx,
    /// XMR-49: `R_hat` is not a valid point or is the identity.
    #[error("refused (XMR-49): adaptor signature R_hat is not a valid non-identity point")]
    InvalidRHat,
    /// XMR-49: `s_hat` is zero or not below the group order.
    #[error("refused (XMR-49): adaptor signature s_hat is zero or not below n")]
    InvalidSHat,
    /// XMR-49: the proof response `z` is not below the group order.
    #[error("refused (XMR-49): adaptor proof response is not below n")]
    InvalidResponse,
    /// XMR-49: the pinned decoder rejected bytes that passed the checks above.
    #[error("refused (XMR-49): adaptor signature bytes were rejected by the decoder")]
    Undecodable,
    /// XMR-50: the equality proof or the signature relation does not hold.
    #[error("refused (XMR-50): adaptor signature does not verify for this key, encryption key and digest")]
    VerificationFailed,
    /// XMR-52 step 1: the completed signature has a different `R_x`.
    #[error("refused (XMR-52): signature is unrelated to the adaptor signature (R_x differs)")]
    UnrelatedSignature,
    /// XMR-52 step 3: neither `y'` nor `n - y'` is the discrete log of `Y`.
    #[error("refused (XMR-52): recovered scalar does not match the encryption key")]
    RecoveryFailed,
}

/// A serialized and validated adaptor signature: `R`, `R_hat`, `s_hat` and the
/// equality proof `(c, z)` in 162 bytes (XMR-49, SET-14).
#[derive(Clone, PartialEq)]
pub struct EncryptedSignature {
    bytes: [u8; ENCRYPTED_SIGNATURE_LEN],
    inner: FunEncryptedSignature,
}

impl EncryptedSignature {
    /// Decodes the 162-byte form. Rejects an invalid or identity `R` or
    /// `R_hat`, an `R` whose x-coordinate is zero modulo `n`, a zero or
    /// out-of-range `s_hat`, and an out-of-range `z`. A zero `z` is permitted
    /// (XMR-49).
    pub fn from_bytes(bytes: [u8; ENCRYPTED_SIGNATURE_LEN]) -> Result<Self, AdaptorError> {
        let r = point_at(&bytes, R_RANGE).ok_or(AdaptorError::InvalidR)?;
        if Scalar::<Public, Zero>::from_bytes_mod_order(r.to_xonly_bytes()).is_zero() {
            return Err(AdaptorError::ZeroRx);
        }
        point_at(&bytes, R_HAT_RANGE).ok_or(AdaptorError::InvalidRHat)?;
        Scalar::<Public, NonZero>::from_slice(&bytes[S_HAT_RANGE])
            .ok_or(AdaptorError::InvalidSHat)?;
        Scalar::<Public, Zero>::from_slice(&bytes[RESPONSE_RANGE])
            .ok_or(AdaptorError::InvalidResponse)?;
        let inner = bincode::deserialize::<FunEncryptedSignature>(&bytes)
            .map_err(|_| AdaptorError::Undecodable)?;
        Ok(Self { bytes, inner })
    }

    /// The 162-byte form (XMR-49, SET-14, FSM-58).
    #[must_use]
    pub const fn to_bytes(&self) -> [u8; ENCRYPTED_SIGNATURE_LEN] {
        self.bytes
    }

    fn from_inner(inner: FunEncryptedSignature) -> Self {
        let encoded = bincode::serialize(&inner).expect("fixed-size fields always serialize");
        let bytes: [u8; ENCRYPTED_SIGNATURE_LEN] = encoded
            .as_slice()
            .try_into()
            .expect("ecdsa_fun defines a 162-byte layout");
        Self { bytes, inner }
    }

    /// `R_x`: the x-coordinate of `R` reduced modulo `n` (XMR-47, XMR-52).
    fn r_x(&self) -> Scalar<Public, Zero> {
        let r = point_at(&self.bytes, R_RANGE).expect("validated at construction");
        Scalar::<Public, Zero>::from_bytes_mod_order(r.to_xonly_bytes())
    }
}

/// RVW-24: an adaptor signature acts as a secret. The taker's redeem
/// signature lets whoever also holds the maker's key take the Bitcoin, and
/// the maker's refund signatures complete with the taker's share. Debug
/// output never shows the bytes.
impl fmt::Debug for EncryptedSignature {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("EncryptedSignature(<redacted>)")
    }
}

fn point_at(
    bytes: &[u8; ENCRYPTED_SIGNATURE_LEN],
    range: core::ops::Range<usize>,
) -> Option<Point<Normal, Public, NonZero>> {
    Point::<Normal, Public, NonZero>::from_slice(&bytes[range])
}

/// Creates an adaptor signature by `signing_key` on `digest`, encrypted to
/// `encryption_key` (XMR-47, XMR-48, BTC-39).
///
/// The nonce is a deterministic function of the signing key, the encryption
/// key and the digest, so repeated calls return identical bytes (XMR-17,
/// XMR-55, BTC-41).
///
/// Crate-private on purpose: the only adaptor signature the taker makes is
/// the one on the redeem template (BTC-9, BTC-39), through
/// `TransactionGraph::encrypted_sign_redeem`.
#[must_use]
pub(crate) fn encrypted_sign(
    signing_key: &BitcoinSecretKey,
    encryption_key: &SecpPublicKey,
    digest: &[u8; 32],
) -> EncryptedSignature {
    let inner = scheme().encrypted_sign(&signing_key.scalar(), &encryption_key.point(), digest);
    EncryptedSignature::from_inner(inner)
}

/// Verifies an adaptor signature against the signer's key, the encryption
/// key and the digest: the equality proof and the signature relation must
/// both hold (XMR-50, BTC-8, BTC-36).
pub fn verify_encrypted(
    verification_key: &SecpPublicKey,
    encryption_key: &SecpPublicKey,
    digest: &[u8; 32],
    signature: &EncryptedSignature,
) -> Result<(), AdaptorError> {
    if scheme().verify_encrypted_signature(
        &verification_key.point(),
        &encryption_key.point(),
        digest,
        &signature.inner,
    ) {
        Ok(())
    } else {
        Err(AdaptorError::VerificationFailed)
    }
}

/// Decrypts an adaptor signature with the discrete log of its encryption
/// key. The result is normalized to low-S (XMR-51, BTC-8, BTC-81).
#[must_use]
pub fn decrypt(decryption_key: &CrossCurveSecret, signature: &EncryptedSignature) -> Signature {
    Signature::from_inner(
        scheme().decrypt_signature(&decryption_key.secp_scalar(), signature.inner.clone()),
    )
}

/// Recovers the decryption key from a completed signature and the adaptor
/// signature it was derived from (XMR-52, BTC-8, BTC-76).
///
/// A high `s` is accepted; the sign ambiguity is resolved against
/// `encryption_key`, and the result is checked to satisfy `y * G_P = Y`
/// exactly before it is returned as 32 big-endian bytes.
pub fn recover_decryption_key(
    encryption_key: &SecpPublicKey,
    completed: &Signature,
    signature: &EncryptedSignature,
) -> Result<Zeroizing<[u8; 32]>, AdaptorError> {
    if signature.r_x() != *completed.r_x() {
        return Err(AdaptorError::UnrelatedSignature);
    }
    let recovered = scheme()
        .recover_decryption_key(&encryption_key.point(), completed.inner(), &signature.inner)
        .ok_or(AdaptorError::RecoveryFailed)?;
    if g!(recovered * G).normalize() != encryption_key.point() {
        return Err(AdaptorError::RecoveryFailed);
    }
    Ok(Zeroizing::new(recovered.to_bytes()))
}

#[cfg(test)]
mod tests {
    use rand_core::{RngCore, SeedableRng};
    use secp256kfun::marker::Secret;
    use sha2::Digest;

    use super::*;
    use crate::{crypto::ecdsa, params};

    fn rng(seed: u8) -> ChaCha20Rng {
        ChaCha20Rng::from_seed([seed; 32])
    }

    struct Fixture {
        signer: BitcoinSecretKey,
        decryption: CrossCurveSecret,
        digest: [u8; 32],
        encrypted: EncryptedSignature,
    }

    fn fixture(seed: u8) -> Fixture {
        let mut rng = rng(seed);
        let signer = BitcoinSecretKey::random(&mut rng);
        let decryption = CrossCurveSecret::random(&mut rng);
        let mut digest = [0u8; 32];
        rng.fill_bytes(&mut digest);
        let encrypted = encrypted_sign(&signer, &decryption.public_secp(), &digest);
        Fixture {
            signer,
            decryption,
            digest,
            encrypted,
        }
    }

    #[test]
    fn sign_verify_decrypt_recover() {
        let f = fixture(1);
        let verification = f.signer.public_key();
        let encryption = f.decryption.public_secp();
        verify_encrypted(&verification, &encryption, &f.digest, &f.encrypted).expect("valid");

        // XMR-51: the decrypted signature is an ordinary low-S signature by the signer.
        let completed = decrypt(&f.decryption, &f.encrypted);
        assert!(!completed.is_high_s());
        assert!(ecdsa::verify(&verification, &f.digest, &completed));

        // XMR-52: publication reveals the decryption key.
        let recovered =
            recover_decryption_key(&encryption, &completed, &f.encrypted).expect("related");
        assert_eq!(*recovered, f.decryption.secp_scalar().to_bytes());
    }

    #[test]
    fn recovery_accepts_a_flipped_s() {
        // XMR-52: a high s' must be accepted and yields the same key.
        let f = fixture(2);
        let completed = decrypt(&f.decryption, &f.encrypted);
        let mut flipped = completed.inner().clone();
        flipped.s = -flipped.s;
        let flipped = Signature::from_inner(flipped);
        assert!(flipped.is_high_s());
        let recovered = recover_decryption_key(&f.decryption.public_secp(), &flipped, &f.encrypted)
            .expect("related");
        assert_eq!(*recovered, f.decryption.secp_scalar().to_bytes());
    }

    #[test]
    fn recovery_refuses_unrelated_inputs() {
        let f = fixture(3);
        let completed = decrypt(&f.decryption, &f.encrypted);

        // A different signature by the same key on the same digest has another R_x.
        let plain = ecdsa::sign(&f.signer, &f.digest);
        assert_eq!(
            recover_decryption_key(&f.decryption.public_secp(), &plain, &f.encrypted).unwrap_err(),
            AdaptorError::UnrelatedSignature
        );

        // The right signature checked against the wrong encryption key.
        let other = CrossCurveSecret::random(&mut rng(30));
        assert_eq!(
            recover_decryption_key(&other.public_secp(), &completed, &f.encrypted).unwrap_err(),
            AdaptorError::RecoveryFailed
        );

        // Same R_x, wrong s: the recovered scalar opens nothing.
        let mut wrong_s = completed.inner().clone();
        wrong_s.s = Scalar::<Secret, NonZero>::random(&mut rng(31)).public();
        assert_eq!(
            recover_decryption_key(
                &f.decryption.public_secp(),
                &Signature::from_inner(wrong_s),
                &f.encrypted
            )
            .unwrap_err(),
            AdaptorError::RecoveryFailed
        );
    }

    #[test]
    fn verification_binds_key_encryption_key_and_digest() {
        // XMR-50: each of the three inputs is bound.
        let f = fixture(4);
        let verification = f.signer.public_key();
        let encryption = f.decryption.public_secp();
        let other_key = BitcoinSecretKey::random(&mut rng(40)).public_key();
        let other_encryption = CrossCurveSecret::random(&mut rng(41)).public_secp();
        let mut other_digest = f.digest;
        other_digest[0] ^= 1;

        for result in [
            verify_encrypted(&other_key, &encryption, &f.digest, &f.encrypted),
            verify_encrypted(&verification, &other_encryption, &f.digest, &f.encrypted),
            verify_encrypted(&verification, &encryption, &other_digest, &f.encrypted),
        ] {
            assert_eq!(result.unwrap_err(), AdaptorError::VerificationFailed);
        }
    }

    #[test]
    fn every_field_of_the_encoding_is_bound() {
        // Flipping one bit anywhere either fails to decode or fails to verify.
        let f = fixture(5);
        let good = f.encrypted.to_bytes();
        let verification = f.signer.public_key();
        let encryption = f.decryption.public_secp();
        for index in [1, 20, 34, 60, 66, 97, 98, 129, 130, 161] {
            let mut bytes = good;
            bytes[index] ^= 0x01;
            if let Ok(decoded) = EncryptedSignature::from_bytes(bytes) {
                assert_eq!(
                    verify_encrypted(&verification, &encryption, &f.digest, &decoded).unwrap_err(),
                    AdaptorError::VerificationFailed
                );
            }
        }
    }

    #[test]
    fn encoding_round_trips_and_is_deterministic() {
        let f = fixture(6);
        let bytes = f.encrypted.to_bytes();
        assert_eq!(bytes.len(), 162);
        let decoded = EncryptedSignature::from_bytes(bytes).expect("round trip");
        assert_eq!(decoded, f.encrypted);
        assert_eq!(decoded.to_bytes(), bytes);
        // XMR-55, BTC-41: regenerating from the same keys and digest is bit for bit identical.
        let again = encrypted_sign(&f.signer, &f.decryption.public_secp(), &f.digest);
        assert_eq!(again.to_bytes(), bytes);
        // A different digest gives a different nonce and signature (XMR-17).
        let mut other = f.digest;
        other[31] ^= 0x80;
        let different = encrypted_sign(&f.signer, &f.decryption.public_secp(), &other);
        assert_ne!(different.to_bytes()[..33], bytes[..33]);
    }

    #[test]
    fn decoder_rejects_each_invalid_field() {
        // XMR-49, one case per rule.
        let good = fixture(7).encrypted.to_bytes();

        let mut identity_r = good;
        identity_r[R_RANGE].fill(0);
        assert_eq!(
            EncryptedSignature::from_bytes(identity_r).unwrap_err(),
            AdaptorError::InvalidR
        );

        let mut off_curve_r = good;
        off_curve_r[R_RANGE].fill(0);
        off_curve_r[0] = 0x02;
        off_curve_r[32] = 5;
        assert_eq!(
            EncryptedSignature::from_bytes(off_curve_r).unwrap_err(),
            AdaptorError::InvalidR
        );

        let mut bad_prefix = good;
        bad_prefix[33] = 0x04;
        assert_eq!(
            EncryptedSignature::from_bytes(bad_prefix).unwrap_err(),
            AdaptorError::InvalidRHat
        );

        let mut identity_r_hat = good;
        identity_r_hat[R_HAT_RANGE].fill(0);
        assert_eq!(
            EncryptedSignature::from_bytes(identity_r_hat).unwrap_err(),
            AdaptorError::InvalidRHat
        );

        let mut zero_s_hat = good;
        zero_s_hat[S_HAT_RANGE].fill(0);
        assert_eq!(
            EncryptedSignature::from_bytes(zero_s_hat).unwrap_err(),
            AdaptorError::InvalidSHat
        );

        let mut big_s_hat = good;
        big_s_hat[S_HAT_RANGE].fill(0xff);
        assert_eq!(
            EncryptedSignature::from_bytes(big_s_hat).unwrap_err(),
            AdaptorError::InvalidSHat
        );

        let mut big_z = good;
        big_z[RESPONSE_RANGE].fill(0xff);
        assert_eq!(
            EncryptedSignature::from_bytes(big_z).unwrap_err(),
            AdaptorError::InvalidResponse
        );

        // z = 0 and any challenge bytes decode (they then fail verification, not decoding).
        let mut zero_z = good;
        zero_z[RESPONSE_RANGE].fill(0);
        assert!(EncryptedSignature::from_bytes(zero_z).is_ok());
        let mut any_c = good;
        any_c[98..130].fill(0xff);
        assert!(EncryptedSignature::from_bytes(any_c).is_ok());
    }

    #[test]
    fn decoder_is_total() {
        let mut rng = rng(8);
        for _ in 0..500 {
            let mut bytes = [0u8; 162];
            rng.fill_bytes(&mut bytes);
            let _ = EncryptedSignature::from_bytes(bytes);
        }
        let _ = EncryptedSignature::from_bytes([0; 162]);
        let _ = EncryptedSignature::from_bytes([0xff; 162]);
    }

    /// Recomputes the equality proof transcript from the prose of XMR-48 and
    /// XMR-50 with raw curve operations, independently of `sigma_fun`, so a
    /// disagreement between the specification and the pinned crate shows here.
    #[test]
    fn proof_transcript_matches_the_specification() {
        let tag: [u8; 32] = Sha256::digest(params::ADAPTOR_DLEQ_NAME.as_bytes()).into();
        assert_eq!(
            tag,
            params::hex_array::<32>(params::ADAPTOR_DLEQ_TAG_HEX).expect("hex")
        );

        let f = fixture(9);
        let bytes = f.encrypted.to_bytes();
        let r = point_at(&bytes, R_RANGE).expect("valid");
        let r_hat = point_at(&bytes, R_HAT_RANGE).expect("valid");
        let s_hat = Scalar::<Public, NonZero>::from_slice(&bytes[S_HAT_RANGE]).expect("valid");
        let challenge: [u8; 32] = bytes[98..130].try_into().expect("32 bytes");
        let c = Scalar::<Public, Zero>::from_bytes_mod_order(challenge);
        let z = Scalar::<Public, Zero>::from_slice(&bytes[RESPONSE_RANGE]).expect("valid");
        let y = f.decryption.public_secp().point();
        let x = f.signer.public_key().point();

        // XMR-50 step 1.
        let k_g = g!(z * G - c * r_hat).normalize();
        let k_y = g!(z * y - c * r).normalize();
        let mut hasher = Sha256::new();
        hasher.update(tag);
        hasher.update(tag);
        for point in [
            r_hat.to_bytes(),
            y.to_bytes(),
            r.to_bytes(),
            k_g.to_bytes(),
            k_y.to_bytes(),
        ] {
            hasher.update(point);
        }
        let expected: [u8; 32] = hasher.finalize().into();
        assert_eq!(challenge, expected);

        // XMR-50 step 2 with m = int_be(digest) mod n (XMR-46).
        let m = Scalar::<Public, Zero>::from_bytes_mod_order(f.digest);
        let r_x = Scalar::<Public, Zero>::from_bytes_mod_order(r.to_xonly_bytes());
        let s_hat_inv = s_hat.invert();
        assert_eq!(
            g!((s_hat_inv * m) * G + (s_hat_inv * r_x) * x).normalize(),
            r_hat
        );

        // XMR-47: R = r * Y and R_hat = r * G share the nonce, so y * R_hat = R.
        let decryption = f.decryption.secp_scalar();
        assert_eq!(g!(decryption * r_hat).normalize(), r);
    }

    /// XMR-56 is informative, but XMR-55 leans on it: the adaptor nonce is a
    /// function of the signing key, the encryption key and the digest only.
    /// Recomputed here from the prose.
    #[test]
    fn deterministic_nonce_matches_the_specification() {
        let f = fixture(10);
        let nonce_tag: [u8; 32] = Sha256::digest(b"secp256kfun/ecdsa_fun/nonce").into();
        let x = f.signer.scalar().to_bytes();

        // Adaptor signature: the hash seeds ChaCha20, whose first 32 bytes are r.
        let mut hasher = Sha256::new();
        hasher.update(nonce_tag);
        hasher.update(nonce_tag);
        hasher.update(x);
        hasher.update(f.decryption.public_secp().to_bytes());
        hasher.update(f.digest);
        let seed: [u8; 32] = hasher.finalize().into();
        let mut stream = ChaCha20Rng::from_seed(seed);
        let mut r_bytes = [0u8; 32];
        stream.fill_bytes(&mut r_bytes);
        let r = Scalar::<Secret, Zero>::from_bytes_mod_order(r_bytes);
        let bytes = f.encrypted.to_bytes();
        assert_eq!(
            g!(r * G).normalize(),
            point_at(&bytes, R_HAT_RANGE).expect("valid")
        );

        // Plain ECDSA: the hash itself, reduced, is the nonce.
        let mut hasher = Sha256::new();
        hasher.update(nonce_tag);
        hasher.update(nonce_tag);
        hasher.update(x);
        hasher.update(f.digest);
        let nonce: [u8; 32] = hasher.finalize().into();
        let k = Scalar::<Secret, Zero>::from_bytes_mod_order(nonce);
        let expected_r = g!(k * G).normalize().non_zero().expect("non-zero nonce");
        let plain = ecdsa::sign(&f.signer, &f.digest);
        assert_eq!(
            plain.to_bytes()[..32],
            Scalar::<Public, Zero>::from_bytes_mod_order(expected_r.to_xonly_bytes()).to_bytes()
        );
    }
}
