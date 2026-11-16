//! Per-swap key material, the cross-curve integer mapping and the joint
//! Monero address (XMR sections 2 and 3).
//!
//! Secrets are held as zeroizing byte arrays and turned into curve scalars
//! only for the duration of an operation (XMR-20). Their `Debug` output is
//! redacted. Nothing here performs I/O; randomness comes from the caller.

use core::fmt;

use rand_core::{CryptoRng, RngCore};
use secp256kfun::{
    g,
    marker::{NonZero, Normal, Public, Secret, Zero},
    Point, Scalar, G,
};
use sha2::{Digest, Sha256};
use sigma_fun::ed25519::curve25519_dalek::{
    constants::ED25519_BASEPOINT_TABLE,
    edwards::{CompressedEdwardsY, EdwardsPoint},
    scalar::Scalar as EdScalar,
    traits::Identity,
};
use zeroize::{Zeroize, Zeroizing};

use crate::params::{
    MoneroNetwork, UPSTREAM_INFO_BITCOIN, UPSTREAM_INFO_MONERO, UPSTREAM_SWAP_KEYS_SALT,
    UPSTREAM_SWAP_KEYS_SCOPE,
};

/// A refusal raised while decoding, deriving or combining key material.
/// Every variant names the clause it enforces.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum KeyError {
    /// XMR-4: the bytes are not a valid compressed secp256k1 point, or encode the identity.
    #[error("refused (XMR-4): not a valid compressed secp256k1 point")]
    InvalidSecpPoint,
    /// XMR-4, XMR-9: a secp256k1 secret must be non-zero and below the group order.
    #[error("refused (XMR-4, XMR-9): secp256k1 secret is zero or not below the group order")]
    InvalidSecpSecret,
    /// XMR-10: a cross-curve secret must satisfy `0 < x < 2^252`.
    #[error("refused (XMR-10): cross-curve secret is zero or not below 2^252")]
    CrossCurveSecretOutOfRange,
    /// XMR-4, XMR-24: an ed25519 scalar must be canonical (below `l`).
    #[error("refused (XMR-4, XMR-24): ed25519 scalar is not canonical")]
    NonCanonicalScalar,
    /// XMR-24, XMR-39: the encoding does not decompress to a curve point.
    #[error("refused (XMR-24, XMR-39): ed25519 point does not decompress")]
    Ed25519PointNotOnCurve,
    /// XMR-24, XMR-39: the encoding is not the canonical one for its point.
    #[error("refused (XMR-24, XMR-39): ed25519 point encoding is not canonical")]
    NonCanonicalEd25519Point,
    /// XMR-24, XMR-39: a key share must not be the identity.
    #[error("refused (XMR-24, XMR-39): ed25519 key share is the identity")]
    Ed25519Identity,
    /// XMR-24, XMR-39: a key share must lie in the prime-order subgroup.
    #[error("refused (XMR-24, XMR-39): ed25519 key share is not torsion-free")]
    Ed25519Torsion,
    /// XMR-24: the joint private view key came out as zero.
    #[error("refused (XMR-24): joint private view key is zero")]
    JointViewKeyZero,
    /// XMR-24: the joint public spend key came out as the identity.
    #[error("refused (XMR-24): joint public spend key is the identity")]
    JointSpendKeyIdentity,
    /// XMR-54, XMR-107, FSM-77: the revealed scalar is not the maker's spend key share.
    #[error(
        "refused (XMR-54, XMR-107, FSM-77): scalar does not match the maker's Monero key share"
    )]
    MakerShareMismatch,
    /// XMR-80: the combined spend key does not open the lock address.
    #[error("refused (XMR-80): combined spend key does not match the lock address")]
    SpendKeyMismatch,
    /// RVW-16: a peer identity must be between 2 and 64 bytes.
    #[error("refused (RVW-16): a peer identity of {0} bytes is not a libp2p peer identity")]
    PeerIdentityLength(usize),
}

/// The identity a libp2p peer authenticated as: the bytes of its peer ID,
/// a multihash (NET-22, FSM-8, RVW-16).
///
/// This crate does not interpret the bytes. It stores the maker's identity
/// with the swap and compares the origin of every post-setup message with
/// it (FSM-63, RVW-16).
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct PeerIdentity(Vec<u8>);

impl PeerIdentity {
    /// Longest identity accepted. An Ed25519 peer ID is 38 bytes.
    pub const MAX_LEN: usize = 64;

    /// Wraps the bytes of a peer ID. Refuses lengths no peer ID has, so a
    /// stored value stays bounded (RVW-16).
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, KeyError> {
        if bytes.len() < 2 || bytes.len() > Self::MAX_LEN {
            return Err(KeyError::PeerIdentityLength(bytes.len()));
        }
        Ok(Self(bytes.to_vec()))
    }

    /// The peer ID bytes.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.0
    }
}

impl fmt::Display for PeerIdentity {
    /// The usual text form of a peer ID: base58 of the multihash.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&bs58::encode(&self.0).into_string())
    }
}

impl fmt::Debug for PeerIdentity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "PeerIdentity({self})")
    }
}

/// Swap identifier: 16 bytes in RFC 4122 field order (XMR-8, SET-13, SET-77).
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct SwapId([u8; 16]);

impl SwapId {
    /// Draws a version 4 identifier from 122 bits of fresh randomness (XMR-16, SET-77).
    pub fn random<R: RngCore + CryptoRng>(rng: &mut R) -> Self {
        let mut bytes = [0u8; 16];
        rng.fill_bytes(&mut bytes);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        Self(bytes)
    }

    /// Wraps stored identifier bytes (SET-13).
    #[must_use]
    pub const fn from_bytes(bytes: [u8; 16]) -> Self {
        Self(bytes)
    }

    /// The 16 wire bytes (SET-13, SET-45).
    #[must_use]
    pub const fn as_bytes(&self) -> &[u8; 16] {
        &self.0
    }
}

impl fmt::Debug for SwapId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SwapId(")?;
        for byte in self.0 {
            write!(f, "{byte:02x}")?;
        }
        f.write_str(")")
    }
}

/// A compressed, non-identity secp256k1 point: `A`, `B`, `S_a^P` or `S_b^P`
/// (XMR-4, BTC-1, SET-13).
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct SecpPublicKey(Point<Normal, Public, NonZero>);

impl SecpPublicKey {
    /// Decodes 33 SEC1 compressed bytes; rejects off-curve encodings and the
    /// identity (XMR-4, SET-13).
    pub fn from_bytes(bytes: [u8; 33]) -> Result<Self, KeyError> {
        Point::<Normal, Public, NonZero>::from_bytes(bytes)
            .map(Self)
            .ok_or(KeyError::InvalidSecpPoint)
    }

    /// The 33 compressed bytes (XMR-4).
    #[must_use]
    pub fn to_bytes(&self) -> [u8; 33] {
        self.0.to_bytes()
    }

    /// The underlying curve point, for use with `ecdsa_fun` and `sigma_fun` (XMR-7).
    #[must_use]
    pub const fn point(&self) -> Point<Normal, Public, NonZero> {
        self.0
    }
}

impl fmt::Debug for SecpPublicKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SecpPublicKey(")?;
        for byte in self.to_bytes() {
            write!(f, "{byte:02x}")?;
        }
        f.write_str(")")
    }
}

/// The taker's per-swap Bitcoin secret `b` (XMR-8, XMR-9, BTC-1).
#[derive(Clone)]
pub struct BitcoinSecretKey(Zeroizing<[u8; 32]>);

impl BitcoinSecretKey {
    /// Draws a uniformly random non-zero scalar (XMR-9).
    pub fn random<R: RngCore + CryptoRng>(rng: &mut R) -> Self {
        loop {
            let mut bytes = Zeroizing::new([0u8; 32]);
            rng.fill_bytes(bytes.as_mut());
            // Rejection keeps the distribution uniform; a retry has probability about 2^-128.
            if Scalar::<Secret, NonZero>::from_bytes(*bytes).is_some() {
                return Self(bytes);
            }
        }
    }

    /// Restores a stored secret from its 32 big-endian bytes (XMR-4, XMR-18).
    pub fn from_be_bytes(bytes: [u8; 32]) -> Result<Self, KeyError> {
        let bytes = Zeroizing::new(bytes);
        if Scalar::<Secret, NonZero>::from_bytes(*bytes).is_none() {
            return Err(KeyError::InvalidSecpSecret);
        }
        Ok(Self(bytes))
    }

    /// The 32 big-endian bytes, for the durable swap record (XMR-18, BTC-34).
    #[must_use]
    pub fn to_be_bytes(&self) -> Zeroizing<[u8; 32]> {
        self.0.clone()
    }

    /// `B = b * G_P` (XMR-8).
    #[must_use]
    pub fn public_key(&self) -> SecpPublicKey {
        let secret = self.scalar();
        SecpPublicKey(g!(secret * G).normalize())
    }

    pub(crate) fn scalar(&self) -> Scalar<Secret, NonZero> {
        Scalar::<Secret, NonZero>::from_bytes(*self.0).expect("validated at construction")
    }
}

impl fmt::Debug for BitcoinSecretKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("BitcoinSecretKey(<redacted>)")
    }
}

/// An integer `0 < x < 2^252` shared between the curves: the taker's Monero
/// spend key share `s_b` (XMR-5, XMR-8, XMR-10).
#[derive(Clone)]
pub struct CrossCurveSecret(Zeroizing<[u8; 32]>);

impl CrossCurveSecret {
    /// Draws a uniformly random value in `(0, 2^252)` (XMR-10).
    pub fn random<R: RngCore + CryptoRng>(rng: &mut R) -> Self {
        loop {
            let mut bytes = Zeroizing::new([0u8; 32]);
            rng.fill_bytes(bytes.as_mut());
            bytes[31] &= 0x0f;
            if bytes.iter().any(|byte| *byte != 0) {
                return Self(bytes);
            }
        }
    }

    /// Accepts the 32 little-endian bytes of an integer in `(0, 2^252)`;
    /// refuses everything else, including valid ed25519 scalars at or above
    /// `2^252`, which the proof cannot cover (XMR-10).
    pub fn from_le_bytes(bytes: [u8; 32]) -> Result<Self, KeyError> {
        let bytes = Zeroizing::new(bytes);
        if bytes[31] & 0xf0 != 0 || bytes.iter().all(|byte| *byte == 0) {
            return Err(KeyError::CrossCurveSecretOutOfRange);
        }
        Ok(Self(bytes))
    }

    /// The 32 little-endian bytes, for the durable swap record (XMR-18).
    #[must_use]
    pub fn to_le_bytes(&self) -> Zeroizing<[u8; 32]> {
        self.0.clone()
    }

    /// The ed25519 encoding of the integer (XMR-5).
    pub(crate) fn ed25519_scalar(&self) -> EdScalar {
        EdScalar::from_canonical_bytes(*self.0).expect("below 2^252, which is below l")
    }

    /// The secp256k1 encoding of the same integer: the byte reversal (XMR-5).
    pub(crate) fn secp_scalar(&self) -> Scalar<Secret, NonZero> {
        let mut be = Zeroizing::new(*self.0);
        be.reverse();
        Scalar::<Secret, NonZero>::from_bytes(*be)
            .expect("non-zero and below 2^252, which is below n")
    }

    /// `S^P = x * G_P` (XMR-8).
    #[must_use]
    pub fn public_secp(&self) -> SecpPublicKey {
        let secret = self.secp_scalar();
        SecpPublicKey(g!(secret * G).normalize())
    }

    /// `S^Q = x * G_Q` (XMR-8).
    #[must_use]
    pub fn public_ed25519(&self) -> MoneroPublicShare {
        let point = &self.ed25519_scalar() * &ED25519_BASEPOINT_TABLE;
        MoneroPublicShare {
            point,
            bytes: point.compress().to_bytes(),
        }
    }
}

impl fmt::Debug for CrossCurveSecret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("CrossCurveSecret(<redacted>)")
    }
}

/// A Monero private view key or view key share: `v_a`, `v_b` or the joint
/// `v` (XMR-8, XMR-11, XMR-22).
#[derive(Clone)]
pub struct MoneroViewKey(Zeroizing<[u8; 32]>);

impl MoneroViewKey {
    /// Draws a fresh share by reducing 64 random bytes modulo `l` (XMR-11).
    pub fn random<R: RngCore + CryptoRng>(rng: &mut R) -> Self {
        let mut wide = Zeroizing::new([0u8; 64]);
        rng.fill_bytes(wide.as_mut());
        Self(Zeroizing::new(
            EdScalar::from_bytes_mod_order_wide(&wide).to_bytes(),
        ))
    }

    /// Accepts a canonical little-endian scalar only (XMR-4, XMR-24, SET-13).
    pub fn from_canonical_bytes(bytes: [u8; 32]) -> Result<Self, KeyError> {
        let bytes = Zeroizing::new(bytes);
        if EdScalar::from_canonical_bytes(*bytes).is_none() {
            return Err(KeyError::NonCanonicalScalar);
        }
        Ok(Self(bytes))
    }

    /// The 32 little-endian bytes (SET-13, XMR-18).
    #[must_use]
    pub fn to_bytes(&self) -> Zeroizing<[u8; 32]> {
        self.0.clone()
    }

    fn scalar(&self) -> EdScalar {
        EdScalar::from_canonical_bytes(*self.0).expect("validated at construction")
    }
}

impl fmt::Debug for MoneroViewKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("MoneroViewKey(<redacted>)")
    }
}

/// A Monero public spend key share `S_a^Q` or `S_b^Q`: canonical,
/// torsion-free and not the identity (XMR-24, XMR-39, SET-13).
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct MoneroPublicShare {
    point: EdwardsPoint,
    bytes: [u8; 32],
}

impl MoneroPublicShare {
    /// Decodes and validates 32 compressed bytes (XMR-24, XMR-39).
    pub fn from_bytes(bytes: [u8; 32]) -> Result<Self, KeyError> {
        let point = decompress_canonical(&bytes)?;
        if point == EdwardsPoint::identity() {
            return Err(KeyError::Ed25519Identity);
        }
        if !point.is_torsion_free() {
            return Err(KeyError::Ed25519Torsion);
        }
        Ok(Self { point, bytes })
    }

    /// The 32 compressed bytes (XMR-4).
    #[must_use]
    pub const fn to_bytes(&self) -> [u8; 32] {
        self.bytes
    }

    pub(crate) const fn point(&self) -> EdwardsPoint {
        self.point
    }
}

impl fmt::Debug for MoneroPublicShare {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("MoneroPublicShare(")?;
        for byte in self.bytes {
            write!(f, "{byte:02x}")?;
        }
        f.write_str(")")
    }
}

/// Decompresses an ed25519 point and requires the canonical encoding: rejects
/// `y >= p` and the encoding of `x = 0` with the sign bit set (XMR-39, SET-13).
pub(crate) fn decompress_canonical(bytes: &[u8; 32]) -> Result<EdwardsPoint, KeyError> {
    let point = CompressedEdwardsY(*bytes)
        .decompress()
        .ok_or(KeyError::Ed25519PointNotOnCurve)?;
    if point.compress().to_bytes() != *bytes {
        return Err(KeyError::NonCanonicalEd25519Point);
    }
    Ok(point)
}

/// The keys of the lock address: public spend key `S`, private view key `v`
/// and public view key `V` (XMR-21, XMR-22).
#[derive(Clone)]
pub struct JointMoneroKeys {
    spend_public: [u8; 32],
    view_private: MoneroViewKey,
    view_public: [u8; 32],
}

impl JointMoneroKeys {
    /// Combines both parties' shares: `S = S_a^Q + S_b^Q`, `v = v_a + v_b`
    /// (XMR-21, XMR-22). Refuses a zero `v` and an identity `S` (XMR-24).
    pub fn combine(
        maker_spend: &MoneroPublicShare,
        taker_spend: &MoneroPublicShare,
        maker_view: &MoneroViewKey,
        taker_view: &MoneroViewKey,
    ) -> Result<Self, KeyError> {
        let mut view = maker_view.scalar() + taker_view.scalar();
        let joint = Self::from_view_key(
            maker_spend,
            taker_spend,
            &MoneroViewKey(Zeroizing::new(view.to_bytes())),
        );
        view.zeroize();
        joint
    }

    /// Rebuilds the keys from a stored joint view key and both public shares
    /// (XMR-18, SET-73). Applies the same refusals as [`Self::combine`].
    pub fn from_view_key(
        maker_spend: &MoneroPublicShare,
        taker_spend: &MoneroPublicShare,
        view: &MoneroViewKey,
    ) -> Result<Self, KeyError> {
        let view_scalar = view.scalar();
        if view_scalar == EdScalar::zero() {
            return Err(KeyError::JointViewKeyZero);
        }
        let spend = maker_spend.point() + taker_spend.point();
        if spend == EdwardsPoint::identity() {
            return Err(KeyError::JointSpendKeyIdentity);
        }
        let view_public = &view_scalar * &ED25519_BASEPOINT_TABLE;
        Ok(Self {
            spend_public: spend.compress().to_bytes(),
            view_private: view.clone(),
            view_public: view_public.compress().to_bytes(),
        })
    }

    /// Public spend key `S` of the lock address (XMR-21).
    #[must_use]
    pub const fn spend_public(&self) -> &[u8; 32] {
        &self.spend_public
    }

    /// Private view key `v` (XMR-22). A wallet secret (XMR-20).
    #[must_use]
    pub const fn view_private(&self) -> &MoneroViewKey {
        &self.view_private
    }

    /// Public view key `V = v * G_Q` (XMR-22).
    #[must_use]
    pub const fn view_public(&self) -> &[u8; 32] {
        &self.view_public
    }

    /// The lock address: a standard address built from `(S, V)` (XMR-23).
    #[must_use]
    pub fn lock_address(&self, network: MoneroNetwork) -> String {
        standard_address(network, &self.spend_public, &self.view_public)
    }

    /// The Hermes wallet address: spend key `S_b^Q` alone with the same view
    /// key (XMR-27, FSM-87).
    #[must_use]
    pub fn hermes_address(
        &self,
        network: MoneroNetwork,
        taker_spend: &MoneroPublicShare,
    ) -> String {
        standard_address(network, &taker_spend.to_bytes(), &self.view_public)
    }
}

impl fmt::Debug for JointMoneroKeys {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("JointMoneroKeys").finish_non_exhaustive()
    }
}

/// Encodes a Monero standard address: network byte, spend key, view key,
/// four checksum bytes, Monero base58 (XMR-23).
#[must_use]
pub fn standard_address(network: MoneroNetwork, spend: &[u8; 32], view: &[u8; 32]) -> String {
    let mut data = Vec::with_capacity(65);
    data.push(network.standard_address_byte());
    data.extend_from_slice(spend);
    data.extend_from_slice(view);
    monero_base58::encode_check(data)
}

/// The maker's Monero spend key share `s_a`, checked against `S_a^Q`
/// (XMR-54, XMR-107).
#[derive(Clone)]
pub struct MakerSpendShare(Zeroizing<[u8; 32]>);

impl MakerSpendShare {
    /// Converts the scalar recovered on secp256k1 to its ed25519 form (byte
    /// reversal, then reduction modulo `l`) and requires `s_a * G_Q = S_a^Q`
    /// (XMR-5, XMR-54, BTC-76).
    pub fn from_recovered_secp(
        recovered_be: &[u8; 32],
        expected: &MoneroPublicShare,
    ) -> Result<Self, KeyError> {
        let mut le = Zeroizing::new(*recovered_be);
        le.reverse();
        let scalar = EdScalar::from_bytes_mod_order(*le);
        Self::checked(scalar, expected)
    }

    /// Accepts the scalar revealed by a cooperative redeem: canonical
    /// little-endian bytes that satisfy `s_a * G_Q = S_a^Q` (XMR-106, XMR-107, FSM-77).
    pub fn from_revealed_ed25519(
        revealed_le: &[u8; 32],
        expected: &MoneroPublicShare,
    ) -> Result<Self, KeyError> {
        let scalar =
            EdScalar::from_canonical_bytes(*revealed_le).ok_or(KeyError::NonCanonicalScalar)?;
        Self::checked(scalar, expected)
    }

    fn checked(scalar: EdScalar, expected: &MoneroPublicShare) -> Result<Self, KeyError> {
        if &scalar * &ED25519_BASEPOINT_TABLE != expected.point() {
            return Err(KeyError::MakerShareMismatch);
        }
        Ok(Self(Zeroizing::new(scalar.to_bytes())))
    }

    /// The 32 little-endian bytes, for the durable swap record (XMR-18, FSM-56).
    #[must_use]
    pub fn to_le_bytes(&self) -> Zeroizing<[u8; 32]> {
        self.0.clone()
    }
}

impl fmt::Debug for MakerSpendShare {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("MakerSpendShare(<redacted>)")
    }
}

/// The full Monero spend key `s = s_a + s_b` of the lock address (XMR-80).
#[derive(Clone)]
pub struct MoneroSpendKey(Zeroizing<[u8; 32]>);

impl MoneroSpendKey {
    /// Adds the shares modulo `l` and requires `s * G_Q = S` (XMR-80, XMR-107).
    pub fn combine(
        maker: &MakerSpendShare,
        taker: &CrossCurveSecret,
        joint: &JointMoneroKeys,
    ) -> Result<Self, KeyError> {
        let maker_scalar =
            EdScalar::from_canonical_bytes(*maker.0).expect("validated at construction");
        let mut sum = maker_scalar + taker.ed25519_scalar();
        let public = (&sum * &ED25519_BASEPOINT_TABLE).compress().to_bytes();
        let bytes = Zeroizing::new(sum.to_bytes());
        sum.zeroize();
        if public != joint.spend_public {
            return Err(KeyError::SpendKeyMismatch);
        }
        Ok(Self(bytes))
    }

    /// The 32 little-endian bytes of `s`, for the sweep and for manual
    /// recovery (XMR-83, XMR-90). A wallet secret (XMR-20).
    #[must_use]
    pub fn to_le_bytes(&self) -> Zeroizing<[u8; 32]> {
        self.0.clone()
    }
}

impl fmt::Debug for MoneroSpendKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("MoneroSpendKey(<redacted>)")
    }
}

/// The sub-seed `SHA256(seed || "BOB_SWAP_SECRET_KEYS_V1")` (XMR-12). Informative.
#[must_use]
pub fn upstream_swap_key_seed(root_seed: &[u8; 32]) -> Zeroizing<[u8; 32]> {
    let mut hasher = Sha256::new();
    hasher.update(root_seed);
    hasher.update(UPSTREAM_SWAP_KEYS_SCOPE);
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(&hasher.finalize());
    out
}

/// Upstream derivation of `b` and `s_b` from the sub-seed `k` and the swap
/// identifier (XMR-13). Not an interoperability requirement (XMR-15).
///
/// Returns [`KeyError::CrossCurveSecretOutOfRange`] instead of aborting when
/// the reduced `s_b` is not below `2^252` (XMR-10); the caller then picks a
/// different swap identifier.
pub fn derive_upstream_swap_keys(
    sub_seed: &[u8; 32],
    swap_id: &SwapId,
) -> Result<(BitcoinSecretKey, CrossCurveSecret), KeyError> {
    let hkdf = hkdf::Hkdf::<Sha256>::new(Some(UPSTREAM_SWAP_KEYS_SALT), sub_seed);

    let mut info = Vec::with_capacity(16 + UPSTREAM_INFO_BITCOIN.len());
    info.extend_from_slice(swap_id.as_bytes());
    info.extend_from_slice(UPSTREAM_INFO_BITCOIN);
    let mut bitcoin_okm = Zeroizing::new([0u8; 32]);
    hkdf.expand(&info, bitcoin_okm.as_mut())
        .expect("32 bytes is a valid HKDF-SHA256 length");
    let reduced = Scalar::<Secret, Zero>::from_bytes_mod_order(*bitcoin_okm)
        .non_zero()
        .ok_or(KeyError::InvalidSecpSecret)?;
    let bitcoin = BitcoinSecretKey(Zeroizing::new(reduced.to_bytes()));

    info.truncate(16);
    info.extend_from_slice(UPSTREAM_INFO_MONERO);
    let mut monero_okm = Zeroizing::new([0u8; 64]);
    hkdf.expand(&info, monero_okm.as_mut())
        .expect("64 bytes is a valid HKDF-SHA256 length");
    let mut reduced = EdScalar::from_bytes_mod_order_wide(&monero_okm);
    let monero = CrossCurveSecret::from_le_bytes(reduced.to_bytes());
    reduced.zeroize();

    Ok((bitcoin, monero?))
}

#[cfg(test)]
mod tests {
    use rand_chacha::ChaCha20Rng;
    use rand_core::SeedableRng;
    use sigma_fun::ed25519::curve25519_dalek::constants::{ED25519_BASEPOINT_POINT, EIGHT_TORSION};

    use super::*;

    fn rng(seed: u8) -> ChaCha20Rng {
        ChaCha20Rng::from_seed([seed; 32])
    }

    fn hex32(text: &str) -> [u8; 32] {
        crate::params::hex_array(text).expect("test hex")
    }

    #[test]
    fn upstream_derivation_matches_the_known_answer() {
        // XMR-14: sub-seed of 32 bytes 0x07 and the nil UUID.
        let (b, s_b) =
            derive_upstream_swap_keys(&[0x07; 32], &SwapId::from_bytes([0; 16])).expect("in range");
        assert_eq!(
            *b.to_be_bytes(),
            hex32("c4191eabd5e10b9837d8bb6c2f416a37dad423de4955070959d335430500dad3")
        );
        assert_eq!(
            *s_b.to_le_bytes(),
            hex32("186ca43fa97e2bcd7ab9bdc51bd6a37bcd838fc2ee2869cfbf49e37de3788009")
        );
    }

    #[test]
    fn upstream_derivation_depends_on_seed_and_swap_id() {
        let base = derive_upstream_swap_keys(&[1; 32], &SwapId::from_bytes([2; 16])).expect("ok");
        let other_id =
            derive_upstream_swap_keys(&[1; 32], &SwapId::from_bytes([3; 16])).expect("ok");
        let other_seed =
            derive_upstream_swap_keys(&[4; 32], &SwapId::from_bytes([2; 16])).expect("ok");
        let again = derive_upstream_swap_keys(&[1; 32], &SwapId::from_bytes([2; 16])).expect("ok");
        assert_eq!(*base.0.to_be_bytes(), *again.0.to_be_bytes());
        assert_eq!(*base.1.to_le_bytes(), *again.1.to_le_bytes());
        assert_ne!(*base.0.to_be_bytes(), *other_id.0.to_be_bytes());
        assert_ne!(*base.1.to_le_bytes(), *other_id.1.to_le_bytes());
        assert_ne!(*base.0.to_be_bytes(), *other_seed.0.to_be_bytes());
        // XMR-12: the sub-seed is a hash of the root seed and the scope, not the seed itself.
        assert_ne!(*upstream_swap_key_seed(&[9; 32]), [9; 32]);
        assert_ne!(
            *upstream_swap_key_seed(&[9; 32]),
            *upstream_swap_key_seed(&[8; 32])
        );
    }

    #[test]
    fn swap_id_is_a_version_4_uuid_and_fresh() {
        let mut rng = rng(1);
        let first = SwapId::random(&mut rng);
        let second = SwapId::random(&mut rng);
        assert_ne!(first, second);
        for id in [first, second] {
            assert_eq!(id.as_bytes()[6] >> 4, 4);
            assert_eq!(id.as_bytes()[8] >> 6, 0b10);
        }
    }

    #[test]
    fn cross_curve_secret_range_is_enforced() {
        // XMR-10: zero, 2^252 and a valid ed25519 scalar above 2^252 are all refused.
        assert_eq!(
            CrossCurveSecret::from_le_bytes([0; 32]).unwrap_err(),
            KeyError::CrossCurveSecretOutOfRange
        );
        let mut two_pow_252 = [0u8; 32];
        two_pow_252[31] = 0x10;
        assert!(EdScalar::from_canonical_bytes(two_pow_252).is_some());
        assert_eq!(
            CrossCurveSecret::from_le_bytes(two_pow_252).unwrap_err(),
            KeyError::CrossCurveSecretOutOfRange
        );
        let l_minus_one = (-EdScalar::one()).to_bytes();
        assert_eq!(
            CrossCurveSecret::from_le_bytes(l_minus_one).unwrap_err(),
            KeyError::CrossCurveSecretOutOfRange
        );
        let mut largest = [0xffu8; 32];
        largest[31] = 0x0f;
        assert!(CrossCurveSecret::from_le_bytes(largest).is_ok());
        let mut one = [0u8; 32];
        one[0] = 1;
        assert!(CrossCurveSecret::from_le_bytes(one).is_ok());

        let mut rng = rng(2);
        for _ in 0..64 {
            let secret = CrossCurveSecret::random(&mut rng);
            assert!(CrossCurveSecret::from_le_bytes(*secret.to_le_bytes()).is_ok());
        }
    }

    #[test]
    fn cross_curve_encodings_are_one_integer() {
        // XMR-5: the secp256k1 encoding is the byte reversal of the ed25519 encoding.
        let mut rng = rng(3);
        let secret = CrossCurveSecret::random(&mut rng);
        let mut reversed = secret.secp_scalar().to_bytes();
        reversed.reverse();
        assert_eq!(reversed, secret.ed25519_scalar().to_bytes());
        assert_eq!(reversed, *secret.to_le_bytes());

        // x = 1 maps to the base point on both curves.
        let mut one = [0u8; 32];
        one[0] = 1;
        let one = CrossCurveSecret::from_le_bytes(one).expect("in range");
        assert_eq!(one.public_secp().point(), *G);
        assert_eq!(one.public_ed25519().point(), ED25519_BASEPOINT_POINT);
    }

    #[test]
    fn bitcoin_secret_rejects_zero_and_overflow() {
        assert_eq!(
            BitcoinSecretKey::from_be_bytes([0; 32]).unwrap_err(),
            KeyError::InvalidSecpSecret
        );
        assert_eq!(
            BitcoinSecretKey::from_be_bytes([0xff; 32]).unwrap_err(),
            KeyError::InvalidSecpSecret
        );
        let mut rng = rng(4);
        let secret = BitcoinSecretKey::random(&mut rng);
        let restored = BitcoinSecretKey::from_be_bytes(*secret.to_be_bytes()).expect("round trip");
        assert_eq!(secret.public_key(), restored.public_key());
    }

    #[test]
    fn secp_public_key_rejects_invalid_encodings() {
        assert_eq!(
            SecpPublicKey::from_bytes([0; 33]).unwrap_err(),
            KeyError::InvalidSecpPoint
        );
        let mut uncompressed_prefix = G.to_bytes();
        uncompressed_prefix[0] = 0x04;
        assert_eq!(
            SecpPublicKey::from_bytes(uncompressed_prefix).unwrap_err(),
            KeyError::InvalidSecpPoint
        );
        // x = 5 is not the x-coordinate of a curve point.
        let mut off_curve = [0u8; 33];
        off_curve[0] = 0x02;
        off_curve[32] = 5;
        assert_eq!(
            SecpPublicKey::from_bytes(off_curve).unwrap_err(),
            KeyError::InvalidSecpPoint
        );
        let key = SecpPublicKey::from_bytes(G.to_bytes()).expect("generator");
        assert_eq!(key.to_bytes(), G.to_bytes());
    }

    #[test]
    fn monero_public_share_validity_checks() {
        // Identity.
        let mut identity = [0u8; 32];
        identity[0] = 1;
        assert_eq!(
            MoneroPublicShare::from_bytes(identity).unwrap_err(),
            KeyError::Ed25519Identity
        );

        // XMR-39: the encoding of x = 0 with the sign bit set is not canonical.
        let mut signed_identity = identity;
        signed_identity[31] |= 0x80;
        assert_eq!(
            MoneroPublicShare::from_bytes(signed_identity).unwrap_err(),
            KeyError::NonCanonicalEd25519Point
        );

        // XMR-39: y >= p is not canonical. p + 1 encodes y = 1.
        let mut y_above_p = [0xffu8; 32];
        y_above_p[0] = 0xee;
        y_above_p[31] = 0x7f;
        assert_eq!(
            MoneroPublicShare::from_bytes(y_above_p).unwrap_err(),
            KeyError::NonCanonicalEd25519Point
        );

        // A small-order point and a point with a torsion component are refused.
        let small = EIGHT_TORSION[1];
        assert_eq!(
            MoneroPublicShare::from_bytes(small.compress().to_bytes()).unwrap_err(),
            KeyError::Ed25519Torsion
        );
        let torsioned = ED25519_BASEPOINT_POINT + small;
        assert_eq!(
            MoneroPublicShare::from_bytes(torsioned.compress().to_bytes()).unwrap_err(),
            KeyError::Ed25519Torsion
        );

        // y = 2 does not decompress.
        let mut not_on_curve = [0u8; 32];
        not_on_curve[0] = 2;
        assert_eq!(
            MoneroPublicShare::from_bytes(not_on_curve).unwrap_err(),
            KeyError::Ed25519PointNotOnCurve
        );

        let good = MoneroPublicShare::from_bytes(ED25519_BASEPOINT_POINT.compress().to_bytes())
            .expect("base point");
        assert_eq!(
            good.to_bytes(),
            ED25519_BASEPOINT_POINT.compress().to_bytes()
        );
    }

    #[test]
    fn view_key_must_be_canonical() {
        let l = {
            let mut bytes = (-EdScalar::one()).to_bytes();
            bytes[0] += 1;
            bytes
        };
        assert_eq!(
            MoneroViewKey::from_canonical_bytes(l).unwrap_err(),
            KeyError::NonCanonicalScalar
        );
        assert_eq!(
            MoneroViewKey::from_canonical_bytes([0xff; 32]).unwrap_err(),
            KeyError::NonCanonicalScalar
        );
        assert!(MoneroViewKey::from_canonical_bytes([0; 32]).is_ok());
        let mut rng = rng(5);
        let share = MoneroViewKey::random(&mut rng);
        assert!(MoneroViewKey::from_canonical_bytes(*share.to_bytes()).is_ok());
    }

    #[test]
    fn joint_keys_and_address() {
        let mut rng = rng(6);
        let maker_spend = CrossCurveSecret::random(&mut rng);
        let taker_spend = CrossCurveSecret::random(&mut rng);
        let maker_view = MoneroViewKey::random(&mut rng);
        let taker_view = MoneroViewKey::random(&mut rng);
        let joint = JointMoneroKeys::combine(
            &maker_spend.public_ed25519(),
            &taker_spend.public_ed25519(),
            &maker_view,
            &taker_view,
        )
        .expect("valid shares");

        // XMR-21: S is the Edwards sum of the shares.
        let expected_spend = (maker_spend.public_ed25519().point()
            + taker_spend.public_ed25519().point())
        .compress();
        assert_eq!(joint.spend_public(), expected_spend.as_bytes());
        // XMR-22: v = v_a + v_b mod l and V = v * G_Q.
        let v = maker_view.scalar() + taker_view.scalar();
        assert_eq!(*joint.view_private().to_bytes(), v.to_bytes());
        assert_eq!(
            joint.view_public(),
            (&v * &ED25519_BASEPOINT_TABLE).compress().as_bytes()
        );

        // XMR-23: network byte, S, V, checksum, base58.
        for (network, byte) in [
            (MoneroNetwork::Mainnet, 18u8),
            (MoneroNetwork::Stagenet, 24),
            (MoneroNetwork::Testnet, 53),
        ] {
            let address = joint.lock_address(network);
            let decoded = monero_base58::decode_check(&address).expect("checksum holds");
            assert_eq!(decoded.len(), 65);
            assert_eq!(decoded[0], byte);
            assert_eq!(&decoded[1..33], joint.spend_public());
            assert_eq!(&decoded[33..], joint.view_public());
            assert_eq!(address.len(), 95);
        }
        assert!(joint.lock_address(MoneroNetwork::Mainnet).starts_with('4'));
        assert!(joint.lock_address(MoneroNetwork::Stagenet).starts_with('5'));

        // XMR-27: the Hermes address swaps the spend key for S_b^Q and keeps V.
        let hermes = joint.hermes_address(MoneroNetwork::Mainnet, &taker_spend.public_ed25519());
        let decoded = monero_base58::decode_check(&hermes).expect("checksum holds");
        assert_eq!(&decoded[1..33], &taker_spend.public_ed25519().to_bytes());
        assert_eq!(&decoded[33..], joint.view_public());

        // SET-73: the stored joint view key rebuilds the same keys.
        let rebuilt = JointMoneroKeys::from_view_key(
            &maker_spend.public_ed25519(),
            &taker_spend.public_ed25519(),
            joint.view_private(),
        )
        .expect("same keys");
        assert_eq!(
            rebuilt.lock_address(MoneroNetwork::Mainnet),
            joint.lock_address(MoneroNetwork::Mainnet)
        );
    }

    #[test]
    fn degenerate_joint_keys_are_refused() {
        let mut rng = rng(7);
        let taker_spend = CrossCurveSecret::random(&mut rng);
        let taker_view = MoneroViewKey::random(&mut rng);
        let other = CrossCurveSecret::random(&mut rng);

        // XMR-24: v_a = -v_b gives a zero joint view key.
        let negated_view = MoneroViewKey::from_canonical_bytes((-taker_view.scalar()).to_bytes())
            .expect("canonical");
        assert_eq!(
            JointMoneroKeys::combine(
                &other.public_ed25519(),
                &taker_spend.public_ed25519(),
                &negated_view,
                &taker_view
            )
            .unwrap_err(),
            KeyError::JointViewKeyZero
        );

        // XMR-24: S_a^Q = -S_b^Q gives an identity joint spend key.
        let negated_spend = MoneroPublicShare::from_bytes(
            (-taker_spend.public_ed25519().point())
                .compress()
                .to_bytes(),
        )
        .expect("valid point");
        assert_eq!(
            JointMoneroKeys::combine(
                &negated_spend,
                &taker_spend.public_ed25519(),
                &MoneroViewKey::random(&mut rng),
                &taker_view
            )
            .unwrap_err(),
            KeyError::JointSpendKeyIdentity
        );
    }

    #[test]
    fn spend_key_assembly_checks_both_stages() {
        let mut rng = rng(8);
        let maker = CrossCurveSecret::random(&mut rng);
        let taker = CrossCurveSecret::random(&mut rng);
        let joint = JointMoneroKeys::combine(
            &maker.public_ed25519(),
            &taker.public_ed25519(),
            &MoneroViewKey::random(&mut rng),
            &MoneroViewKey::random(&mut rng),
        )
        .expect("valid");

        // XMR-54: the secp256k1 scalar converts by byte reversal and must match S_a^Q.
        let recovered = maker.secp_scalar().to_bytes();
        let share = MakerSpendShare::from_recovered_secp(&recovered, &maker.public_ed25519())
            .expect("matches");
        assert_eq!(*share.to_le_bytes(), *maker.to_le_bytes());
        let spend = MoneroSpendKey::combine(&share, &taker, &joint).expect("opens the address");
        let expected = maker.ed25519_scalar() + taker.ed25519_scalar();
        assert_eq!(*spend.to_le_bytes(), expected.to_bytes());

        // A scalar that is not the maker's share is refused before use.
        let wrong = CrossCurveSecret::random(&mut rng);
        assert_eq!(
            MakerSpendShare::from_recovered_secp(
                &wrong.secp_scalar().to_bytes(),
                &maker.public_ed25519()
            )
            .unwrap_err(),
            KeyError::MakerShareMismatch
        );
        // The negated scalar is also refused: XMR-52 resolves the sign before this point.
        let negated = (-maker.secp_scalar()).to_bytes();
        assert_eq!(
            MakerSpendShare::from_recovered_secp(&negated, &maker.public_ed25519()).unwrap_err(),
            KeyError::MakerShareMismatch
        );

        // XMR-106, XMR-107: the cooperative redeem form is canonical little-endian.
        assert!(MakerSpendShare::from_revealed_ed25519(
            &maker.to_le_bytes(),
            &maker.public_ed25519()
        )
        .is_ok());
        assert_eq!(
            MakerSpendShare::from_revealed_ed25519(&[0xff; 32], &maker.public_ed25519())
                .unwrap_err(),
            KeyError::NonCanonicalScalar
        );
        assert_eq!(
            MakerSpendShare::from_revealed_ed25519(&wrong.to_le_bytes(), &maker.public_ed25519())
                .unwrap_err(),
            KeyError::MakerShareMismatch
        );

        // XMR-80: a share checked against a different swap's S_a^Q does not open this address.
        let foreign_share =
            MakerSpendShare::from_revealed_ed25519(&wrong.to_le_bytes(), &wrong.public_ed25519())
                .expect("self-consistent");
        assert_eq!(
            MoneroSpendKey::combine(&foreign_share, &taker, &joint).unwrap_err(),
            KeyError::SpendKeyMismatch
        );
    }

    #[test]
    fn secrets_do_not_leak_through_debug() {
        let mut rng = rng(9);
        let b = BitcoinSecretKey::random(&mut rng);
        let s = CrossCurveSecret::random(&mut rng);
        let v = MoneroViewKey::random(&mut rng);
        for (text, bytes) in [
            (format!("{b:?}"), *b.to_be_bytes()),
            (format!("{s:?}"), *s.to_le_bytes()),
            (format!("{v:?}"), *v.to_bytes()),
        ] {
            let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
            assert!(!text.contains(&hex[..16]));
            assert!(text.contains("redacted"));
        }
    }
}
