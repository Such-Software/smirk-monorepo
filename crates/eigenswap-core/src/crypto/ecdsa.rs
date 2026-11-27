//! Plain ECDSA over secp256k1 with the conventions of XMR-46 and BTC-6.

use core::fmt;

use ecdsa_fun::{nonce::Deterministic, ECDSA};
use secp256kfun::{
    marker::{NonZero, Public},
    Scalar,
};
use sha2::Sha256;

use crate::keys::{BitcoinSecretKey, SecpPublicKey};

/// Longest DER signature this crate will look at: two 33-byte integers plus
/// six bytes of structure (BTC-6, XMR-53).
const MAX_DER_LEN: usize = 72;

/// A refusal raised while decoding a signature.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum SignatureError {
    /// XMR-46, SET-13: `r` and `s` must both be non-zero and below the group order.
    #[error("refused (XMR-46, SET-13): signature component is zero or not below the group order")]
    ComponentOutOfRange,
}

/// An ECDSA signature `(R_x, s)` (XMR-4, XMR-46).
#[derive(Clone, PartialEq)]
pub struct Signature(ecdsa_fun::Signature);

impl Signature {
    /// Decodes the 64-byte wire form `R_x || s`, both big-endian, both
    /// non-zero and below `n` (XMR-4, SET-13).
    pub fn from_bytes(bytes: [u8; 64]) -> Result<Self, SignatureError> {
        ecdsa_fun::Signature::from_bytes(bytes)
            .map(Self)
            .ok_or(SignatureError::ComponentOutOfRange)
    }

    /// The 64-byte wire form (XMR-4, SET-13).
    #[must_use]
    pub fn to_bytes(&self) -> [u8; 64] {
        self.0.to_bytes()
    }

    /// Whether `s` is above `n / 2` (XMR-46, SET-55).
    #[must_use]
    pub fn is_high_s(&self) -> bool {
        self.0.s.is_high()
    }

    /// Replaces a high `s` by `n - s`. Both forms verify; only the low form
    /// relays (SET-55, BTC-6).
    #[must_use]
    pub fn normalized(mut self) -> Self {
        let high = self.0.s.is_high();
        self.0.s.conditional_negate(high);
        self
    }

    /// Strict DER encoding without a sighash byte (BTC-6, SET-46).
    #[must_use]
    pub fn to_der(&self) -> Vec<u8> {
        let bytes = self.to_bytes();
        let r = der_integer(&bytes[..32]);
        let s = der_integer(&bytes[32..]);
        let mut out = Vec::with_capacity(6 + r.len() + s.len());
        out.push(0x30);
        out.push(u8::try_from(4 + r.len() + s.len()).expect("at most 70"));
        for part in [r, s] {
            out.push(0x02);
            out.push(u8::try_from(part.len()).expect("at most 33"));
            out.extend_from_slice(&part);
        }
        out
    }

    /// Parses a DER signature taken from a witness, without its sighash byte.
    ///
    /// The input is counterparty-controlled (BTC-78): the parser is total,
    /// bounded, and returns `None` for anything that is not a two-integer
    /// sequence with values in range. Leading zero padding on an integer is
    /// tolerated, since a wrong signature is made harmless later by XMR-52.
    #[must_use]
    pub fn from_der(der: &[u8]) -> Option<Self> {
        if der.len() > MAX_DER_LEN || der.len() < 8 {
            return None;
        }
        let (&tag, rest) = der.split_first()?;
        let (&len, rest) = rest.split_first()?;
        if tag != 0x30 || usize::from(len) != rest.len() {
            return None;
        }
        let (r, rest) = der_read_integer(rest)?;
        let (s, rest) = der_read_integer(rest)?;
        if !rest.is_empty() {
            return None;
        }
        let mut bytes = [0u8; 64];
        bytes[..32].copy_from_slice(&r);
        bytes[32..].copy_from_slice(&s);
        Self::from_bytes(bytes).ok()
    }

    pub(crate) const fn inner(&self) -> &ecdsa_fun::Signature {
        &self.0
    }

    pub(crate) const fn from_inner(inner: ecdsa_fun::Signature) -> Self {
        Self(inner)
    }

    /// `R_x` as a scalar, for comparison with an adaptor signature (XMR-52).
    pub(crate) const fn r_x(&self) -> &Scalar<Public, NonZero> {
        &self.0.R_x
    }
}

impl fmt::Debug for Signature {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Signature(")?;
        for byte in self.to_bytes() {
            write!(f, "{byte:02x}")?;
        }
        f.write_str(")")
    }
}

fn der_integer(big_endian: &[u8]) -> Vec<u8> {
    let start = big_endian
        .iter()
        .position(|byte| *byte != 0)
        .unwrap_or(big_endian.len() - 1);
    let significant = &big_endian[start..];
    let mut out = Vec::with_capacity(significant.len() + 1);
    if significant[0] & 0x80 != 0 {
        out.push(0);
    }
    out.extend_from_slice(significant);
    out
}

fn der_read_integer(input: &[u8]) -> Option<([u8; 32], &[u8])> {
    let (&tag, rest) = input.split_first()?;
    let (&len, rest) = rest.split_first()?;
    let len = usize::from(len);
    if tag != 0x02 || len == 0 || len > 33 || rest.len() < len {
        return None;
    }
    let (value, rest) = rest.split_at(len);
    let start = value
        .iter()
        .position(|byte| *byte != 0)
        .unwrap_or(value.len());
    let significant = &value[start..];
    if significant.len() > 32 {
        return None;
    }
    let mut out = [0u8; 32];
    out[32 - significant.len()..].copy_from_slice(significant);
    Some((out, rest))
}

// The tagged nonce derivation XMR-56 describes.
//
// SPEC-GAP(XMR-56): every captured plain signature of the reference instead
// equals the output of `ECDSA::default()`, whose nonce generator carries no
// tag. BTC-6 allows any secure nonce, so the clause is followed here until
// it is corrected. See QUESTIONS.md, round two, R1; the vector test
// `signature_events_reproduce_bit_for_bit` pins the observation.
fn signer() -> ECDSA<Deterministic<Sha256>> {
    ECDSA::new(Deterministic::<Sha256>::default())
}

/// Signs a 32-byte digest. The nonce is deterministic and the result is
/// always low-S (XMR-46, BTC-6, SET-57).
///
/// Crate-private on purpose: the taker's key `b` signs only templates of the
/// transaction graph (BTC-1, BTC-9), through `TransactionGraph::sign`.
#[must_use]
pub(crate) fn sign(key: &BitcoinSecretKey, digest: &[u8; 32]) -> Signature {
    Signature(signer().sign(&key.scalar(), digest))
}

/// Verifies a signature on a 32-byte digest. The digest is read as a
/// big-endian integer modulo `n`; a high `s` is accepted (XMR-46, BTC-6).
#[must_use]
pub fn verify(key: &SecpPublicKey, digest: &[u8; 32], signature: &Signature) -> bool {
    ECDSA::verify_only().verify(&key.point(), digest, &signature.0)
}

#[cfg(test)]
mod tests {
    use rand_chacha::ChaCha20Rng;
    use rand_core::{RngCore, SeedableRng};

    use super::*;

    fn key(seed: u8) -> BitcoinSecretKey {
        BitcoinSecretKey::random(&mut ChaCha20Rng::from_seed([seed; 32]))
    }

    #[test]
    fn sign_verify_and_determinism() {
        let key = key(1);
        let digest = [0x42; 32];
        let signature = sign(&key, &digest);
        assert!(verify(&key.public_key(), &digest, &signature));
        // SET-57: deterministic nonces, low s.
        assert_eq!(signature, sign(&key, &digest));
        assert!(!signature.is_high_s());
        // Wrong digest, wrong key.
        assert!(!verify(&key.public_key(), &[0x43; 32], &signature));
        assert!(!verify(&self::key(2).public_key(), &digest, &signature));
    }

    #[test]
    fn high_s_verifies_and_normalizes_back() {
        // XMR-46: verification does not require low s. SET-55: the taker normalizes.
        let key = key(3);
        let digest = [7; 32];
        let low = sign(&key, &digest);
        let mut high_inner = low.inner().clone();
        high_inner.s = -high_inner.s;
        let high = Signature::from_inner(high_inner);
        assert!(high.is_high_s());
        assert!(verify(&key.public_key(), &digest, &high));
        assert_eq!(high.normalized(), low);
        assert_eq!(low.clone().normalized(), low);
    }

    #[test]
    fn wire_form_rejects_zero_and_overflow() {
        let good = sign(&key(4), &[1; 32]).to_bytes();
        assert!(Signature::from_bytes(good).is_ok());
        let mut zero_r = good;
        zero_r[..32].fill(0);
        assert_eq!(
            Signature::from_bytes(zero_r).unwrap_err(),
            SignatureError::ComponentOutOfRange
        );
        let mut zero_s = good;
        zero_s[32..].fill(0);
        assert_eq!(
            Signature::from_bytes(zero_s).unwrap_err(),
            SignatureError::ComponentOutOfRange
        );
        let mut big_s = good;
        big_s[32..].fill(0xff);
        assert_eq!(
            Signature::from_bytes(big_s).unwrap_err(),
            SignatureError::ComponentOutOfRange
        );
        let mut big_r = good;
        big_r[..32].fill(0xff);
        assert_eq!(
            Signature::from_bytes(big_r).unwrap_err(),
            SignatureError::ComponentOutOfRange
        );
    }

    #[test]
    fn der_round_trips_and_is_strict_on_output() {
        let mut rng = ChaCha20Rng::from_seed([5; 32]);
        for _ in 0..64 {
            let mut digest = [0u8; 32];
            rng.fill_bytes(&mut digest);
            let signature = sign(&key(6), &digest);
            let der = signature.to_der();
            assert_eq!(Signature::from_der(&der), Some(signature.clone()));
            // Strict DER: sequence tag, exact length, minimal positive integers.
            assert_eq!(der[0], 0x30);
            assert_eq!(usize::from(der[1]), der.len() - 2);
            assert!(der.len() <= MAX_DER_LEN);
            let r_len = usize::from(der[3]);
            let r = &der[4..4 + r_len];
            assert!(r[0] & 0x80 == 0);
            assert!(r[0] != 0 || r[1] & 0x80 != 0);
        }
        // A small value keeps a one-byte integer and gains no padding.
        let mut bytes = [0u8; 64];
        bytes[31] = 1;
        bytes[63] = 0x80;
        let tiny = Signature::from_bytes(bytes).expect("in range");
        assert_eq!(
            tiny.to_der(),
            vec![0x30, 0x07, 0x02, 0x01, 0x01, 0x02, 0x02, 0x00, 0x80]
        );
        assert_eq!(Signature::from_der(&tiny.to_der()), Some(tiny));
    }

    #[test]
    fn der_parser_is_total_on_hostile_input() {
        // BTC-77, BTC-78: witness bytes are untrusted; nothing here may panic.
        let good = sign(&key(7), &[9; 32]).to_der();
        assert!(Signature::from_der(&[]).is_none());
        assert!(Signature::from_der(&[0x30]).is_none());
        assert!(Signature::from_der(&[0x30, 0x00]).is_none());
        for cut in 0..good.len() {
            assert!(Signature::from_der(&good[..cut]).is_none());
        }
        let mut trailing = good.clone();
        trailing.push(0);
        assert!(Signature::from_der(&trailing).is_none());
        let mut wrong_tag = good.clone();
        wrong_tag[0] = 0x31;
        assert!(Signature::from_der(&wrong_tag).is_none());
        let mut wrong_int_tag = good.clone();
        wrong_int_tag[2] = 0x03;
        assert!(Signature::from_der(&wrong_int_tag).is_none());
        let mut long_len = good.clone();
        long_len[3] = 0xff;
        assert!(Signature::from_der(&long_len).is_none());
        assert!(Signature::from_der(&[0xff; 80]).is_none());
        // Zero r is out of range.
        assert!(Signature::from_der(&[0x30, 0x06, 0x02, 0x01, 0x00, 0x02, 0x01, 0x01]).is_none());

        let mut rng = ChaCha20Rng::from_seed([8; 32]);
        for _ in 0..2000 {
            let mut noise = [0u8; 74];
            rng.fill_bytes(&mut noise);
            let len = usize::from(noise[0]) % noise.len();
            let _ = Signature::from_der(&noise[..len]);
        }
    }
}
