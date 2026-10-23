//! Closed phase-one primitives. No share creation, proof producer or vault access.
//! Fixed loop counts are a source property, not a compiled constant-time claim.
//! Scalar/point copies and hash internals are not comprehensively erased.
use super::{hex_array, Error, Result};
use curve25519_dalek::{
    edwards::{CompressedEdwardsY, EdwardsPoint},
    scalar::Scalar as EdScalar,
    traits::IsIdentity,
};
use k256::{
    elliptic_curve::{
        bigint::U512,
        group::Group,
        ops::Reduce,
        sec1::ToEncodedPoint,
        subtle::{Choice, ConditionallySelectable, ConstantTimeEq},
        PrimeField,
    },
    ProjectivePoint, PublicKey, Scalar,
};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

const RINGS: usize = 252;
const ROUNDS: usize = 1000;
const PROOF_LEN: usize = 48893;
const G: &str = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const HG: &str = "0250929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0";
const B: &str = "5866666666666666666666666666666666666666666666666666666666666666";
const HB: &str = "13b663e5e06bf5301c77473bb2fc5beb51e4046e9b7efef2f6d1a324cb8b1094";
// Generator-format tags encode the quadratic-residue choice, not SEC1 parity.
const G_GENERATOR: &str = "0a79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const HG_GENERATOR: &str = "0b50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0";

struct Generators {
    g: ProjectivePoint,
    hg: ProjectivePoint,
    b: EdwardsPoint,
    hb: EdwardsPoint,
}
fn secp_public(bytes: &[u8; 33]) -> Result<ProjectivePoint> {
    let p = PublicKey::from_sec1_bytes(bytes).map_err(|_| Error("secp point invalid"))?;
    if p.to_encoded_point(true).as_bytes() != bytes {
        return Err(Error("secp point noncanonical"));
    }
    Ok(ProjectivePoint::from(*p.as_affine()))
}
fn ed_public(bytes: &[u8; 32]) -> Result<EdwardsPoint> {
    let p = CompressedEdwardsY(*bytes)
        .decompress()
        .ok_or(Error("Edwards point invalid"))?;
    // Public constant/verification inputs only. Never run this on a hidden lane.
    if p.compress().as_bytes() != bytes || p.is_identity() || !p.is_torsion_free() {
        return Err(Error(
            "Edwards point noncanonical or outside prime subgroup",
        ));
    }
    Ok(p)
}
fn generators() -> Result<Generators> {
    Ok(Generators {
        g: secp_public(&hex_array(G)?)?,
        hg: secp_public(&hex_array(HG)?)?,
        b: ed_public(&hex_array(B)?)?,
        hb: ed_public(&hex_array(HB)?)?,
    })
}

// Fixed-size serialization even for a hidden identity. The caller retains the
// validity mask and must never admit the substituted bytes as a valid endpoint.
fn secp_encode(p: &ProjectivePoint) -> ([u8; 33], Choice) {
    let valid = !p.is_identity();
    let safe = ProjectivePoint::conditional_select(&ProjectivePoint::GENERATOR, p, valid);
    let encoded = safe.to_affine().to_encoded_point(true);
    let mut bytes = [0; 33];
    bytes.copy_from_slice(encoded.as_bytes());
    (bytes, valid)
}
fn ed_encode(p: &EdwardsPoint) -> [u8; 32] {
    p.compress().to_bytes()
}

struct MappedQ {
    value: Zeroizing<Scalar>,
    found: Choice,
}
struct MappedE {
    value: Zeroizing<EdScalar>,
    found: Choice,
}
fn q_response(bytes: &[u8; 32]) -> MappedQ {
    let candidate = Scalar::from_repr((*bytes).into());
    let value = candidate.unwrap_or(Scalar::ZERO);
    MappedQ {
        found: candidate.is_some() & !value.is_zero(),
        value: Zeroizing::new(value),
    }
}
fn ed_candidate(bytes: &[u8; 32]) -> MappedE {
    let mut little = Zeroizing::new(*bytes);
    little.reverse();
    let candidate = EdScalar::from_canonical_bytes(*little);
    MappedE {
        found: candidate.is_some(),
        value: Zeroizing::new(candidate.unwrap_or(EdScalar::ZERO)),
    }
}
fn ed_response(bytes: &[u8; 32]) -> MappedE {
    let mut value = ed_candidate(bytes);
    value.found &= !bytes[..30].ct_eq(&[0; 30]);
    value
}
fn share_range(bytes: &[u8; 32]) -> Choice {
    (bytes[0] & 0xf0).ct_eq(&0) & !bytes[..30].ct_eq(&[0; 30])
}
fn q_wide(bytes: &[u8; 64]) -> Zeroizing<Scalar> {
    Zeroizing::new(<Scalar as Reduce<U512>>::reduce_bytes(&(*bytes).into()))
}
fn ed_wide(bytes: &[u8; 64]) -> Zeroizing<EdScalar> {
    let mut little = Zeroizing::new(*bytes);
    little.reverse();
    Zeroizing::new(EdScalar::from_bytes_mod_order_wide(&little))
}
fn q_be(value: &Scalar) -> [u8; 32] {
    value.to_bytes().into()
}
fn ed_be(value: &EdScalar) -> [u8; 32] {
    let mut bytes = value.to_bytes();
    bytes.reverse();
    bytes
}
fn ed_signature_le(value: &EdScalar) -> [u8; 32] {
    value.to_bytes()
}

// The private injected chain exists to test the schedule at every acceptance
// position. The production wrappers below always use SHA256 and exactly1000.
fn map_q_with(digest: &[u8; 32], mut hash: impl FnMut(&[u8; 32]) -> [u8; 32]) -> MappedQ {
    let mut u = Zeroizing::new(*digest);
    let mut out = MappedQ {
        value: Zeroizing::new(Scalar::ZERO),
        found: Choice::from(0),
    };
    for _ in 0..ROUNDS {
        let candidate = q_response(&u);
        *out.value =
            Scalar::conditional_select(&out.value, &candidate.value, candidate.found & !out.found);
        out.found |= candidate.found;
        *u = hash(&u);
    }
    out
}
fn map_ed_with(digest: &[u8; 32], mut hash: impl FnMut(&[u8; 32]) -> [u8; 32]) -> MappedE {
    let mut u = Zeroizing::new(*digest);
    let mut out = MappedE {
        value: Zeroizing::new(EdScalar::ZERO),
        found: Choice::from(0),
    };
    for _ in 0..ROUNDS {
        u[0] &= 0x1f;
        let candidate = ed_candidate(&u);
        *out.value = EdScalar::conditional_select(
            &out.value,
            &candidate.value,
            candidate.found & !out.found,
        );
        out.found |= candidate.found;
        *u = hash(&u);
    }
    out
}
fn hash32(bytes: &[u8; 32]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}
fn map_pair(digest: &[u8; 32]) -> (MappedQ, MappedE) {
    (map_q_with(digest, hash32), map_ed_with(digest, hash32))
}

// Public fixed wire offsets. No parser treats matching layout as proof validity.
const P: std::ops::Range<usize> = 0..33;
const Q: std::ops::Range<usize> = 33..65;
const ECDSA: std::ops::Range<usize> = 65..129;
const ED_SIGNATURE: std::ops::Range<usize> = 129..193;
const CG: std::ops::Range<usize> = 193..8509;
const CB: std::ops::Range<usize> = 8509..16573;
const J_HASH: std::ops::Range<usize> = 16573..16605;
const K_HASH: std::ops::Range<usize> = 16605..16637;
const A0: std::ops::Range<usize> = 16637..24701;
const A1: std::ops::Range<usize> = 24701..32765;
const B0: std::ops::Range<usize> = 32765..40829;
const B1: std::ops::Range<usize> = 40829..48893;
fn transcript(
    p: &[u8; 33],
    q: &[u8; 32],
    cg: &[[u8; 33]; RINGS],
    cb: &[[u8; 32]; RINGS],
) -> [u8; 32] {
    let mut hash = Sha256::new();
    hash.update(p);
    hash.update(q);
    for i in 0..RINGS {
        hash.update(cg[i]);
        hash.update(cb[i]);
    }
    hash.finalize().into()
}
fn ring_hash(t: &[u8; 32], j: &[u8], k: &[u8; 32], ring: u32, side: u32) -> Result<[u8; 32]> {
    if ![32, 33].contains(&j.len())
        || ring >= u32::try_from(RINGS).expect("fixed ring bound")
        || side > 1
    {
        return Err(Error("public transcript shape invalid"));
    }
    let mut hash = Sha256::new();
    hash.update(t);
    hash.update(j);
    hash.update(k);
    hash.update(ring.to_be_bytes());
    hash.update(side.to_be_bytes());
    Ok(hash.finalize().into())
}

#[cfg(feature = "basicswap-dleag-fixtures")]
pub(super) fn mapping_workload() -> [u8; 32] {
    // Public fixed input only; no share, proof seed, context or private result API.
    let mut output = Sha256::new();
    let mut valid = Choice::from(1);
    for i in 0..3 * RINGS {
        let mut h = Sha256::new();
        h.update(b"Smirk DLEAG phase-one public workload\0");
        h.update(
            u32::try_from(i)
                .expect("fixed workload bound")
                .to_be_bytes(),
        );
        let digest: [u8; 32] = h.finalize().into();
        let (q, e) = map_pair(&digest);
        output.update(q_be(&q.value));
        output.update(ed_be(&e.value));
        valid &= q.found & e.found;
    }
    // Workload inputs and outcomes are public. No proof or funding assertion.
    output.update([valid.unwrap_u8()]);
    output.finalize().into()
}

#[cfg(test)]
mod tests;

#[cfg(feature = "basicswap-dleag-arithmetic")]
pub(super) mod producer;
