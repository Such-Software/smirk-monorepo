//! Closed stock196 arithmetic. No vault access, production constructors or dispatch.
//! Bounded rejection branches on secret candidates; no whole-operation constant-time
//! or complete erasure claim. DRBG internals and Copy scalar spills are not erased.
//! Pure arithmetic has no consumption ledger: a future caller MUST consume its
//! reservation on error. This slice cannot access or transition the vault.
#[cfg(any(test, feature = "basicswap-otves-fixtures"))]
use super::otves_statement::BoundStatement;
use super::{verification::verify_ecdsa_otves, Error, Result};
use k256::{
    ecdsa::{signature::hazmat::PrehashVerifier, Signature, VerifyingKey},
    elliptic_curve::{
        bigint::U256,
        ops::Reduce,
        scalar::IsHigh,
        sec1::ToEncodedPoint,
        subtle::{ConditionallySelectable, ConstantTimeEq},
        PrimeField,
    },
    AffinePoint, ProjectivePoint, PublicKey, Scalar,
};
use rfc6979::HmacDrbg;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;
const K_TAG: &[u8; 16] = b"SmirkOtVES-k-v2\0";
const W_TAG: &[u8; 16] = b"SmirkOtVES-w-v2\0";
const DOMAIN: &[u8] = b"Smirk/BasicSwap/v7/ltc-wow-mainnet/stock196/statement/v2\0";

// This private object has no secret import/export, Clone, Debug or serde API.
struct Input {
    x: Zeroizing<Scalar>,
    statement: [u8; 448],
    signer: [u8; 33],
    encryption: [u8; 33],
    message: [u8; 32],
}
impl Input {
    #[cfg(any(test, feature = "basicswap-otves-fixtures"))]
    fn synthetic(x: Scalar, statement: &BoundStatement) -> Result<Self> {
        let bytes: [u8; 448] = statement
            .as_bytes()
            .try_into()
            .map_err(|_| Error("B2 length invalid"))?;
        if !bytes.starts_with(DOMAIN) || bytes[57..61] != 7u32.to_be_bytes() {
            return Err(Error("B2 domain or protocol invalid"));
        }
        let signer: [u8; 33] = bytes[318..351].try_into().expect("fixed offset");
        let encryption: [u8; 33] = bytes[351..384].try_into().expect("fixed offset");
        let message = bytes[384..416].try_into().expect("fixed offset");
        if bool::from(x.is_zero()) || encode(ProjectivePoint::GENERATOR * x)? != signer {
            return Err(Error("B2 committed key differs"));
        }
        point(&encryption)?;
        nonzero_message(&message)?;
        Ok(Self {
            x: Zeroizing::new(x),
            statement: bytes,
            signer,
            encryption,
            message,
        })
    }
    fn binding(&self) -> [u8; 32] {
        Sha256::digest(self.statement).into()
    }
}
fn reduce(bytes: &[u8; 32]) -> Scalar {
    <Scalar as Reduce<U256>>::reduce_bytes(&(*bytes).into())
}
fn canonical(bytes: &[u8]) -> Result<Scalar> {
    let bytes: [u8; 32] = bytes
        .try_into()
        .map_err(|_| Error("scalar length invalid"))?;
    let value = Option::<Scalar>::from(Scalar::from_repr(bytes.into()))
        .ok_or(Error("scalar noncanonical"))?;
    if bool::from(value.is_zero()) {
        return Err(Error("scalar zero"));
    }
    Ok(value)
}
fn nonzero_message(bytes: &[u8; 32]) -> Result<Scalar> {
    let m = reduce(bytes);
    if bool::from(m.is_zero()) {
        return Err(Error("stock message reduces to zero"));
    }
    Ok(m)
}
fn point(bytes: &[u8]) -> Result<ProjectivePoint> {
    if bytes.len() != 33 {
        return Err(Error("point length invalid"));
    }
    let key = PublicKey::from_sec1_bytes(bytes).map_err(|_| Error("point invalid"))?;
    if key.to_encoded_point(true).as_bytes() != bytes {
        return Err(Error("point noncanonical"));
    }
    Ok(ProjectivePoint::from(*key.as_affine()))
}
fn encode(p: ProjectivePoint) -> Result<[u8; 33]> {
    let a = AffinePoint::from(p);
    let bytes = a.to_encoded_point(true);
    bytes
        .as_bytes()
        .try_into()
        .map_err(|_| Error("point identity"))
}
fn sample(mut next: impl FnMut(&mut [u8; 32])) -> Result<Zeroizing<Scalar>> {
    let mut b = Zeroizing::new([0; 32]);
    for _ in 0..1024 {
        next(&mut b);
        if let Ok(s) = canonical(b.as_ref()) {
            return Ok(Zeroizing::new(s));
        }
    }
    Err(Error("nonce sampling exhausted"))
}
fn nonce(x: &Scalar, m: &Scalar, tag: &[u8; 16], commit: &[u8; 32]) -> Result<Zeroizing<Scalar>> {
    let x = Zeroizing::new(x.to_bytes());
    let m = Zeroizing::new(m.to_bytes());
    let mut additional = [0; 48];
    additional[..16].copy_from_slice(tag);
    additional[16..].copy_from_slice(commit);
    let mut drbg = HmacDrbg::<Sha256>::new(&x, &m, &additional);
    sample(|b| drbg.fill_bytes(b))
}
fn collision(k: &Scalar, w: &Scalar) -> Result<()> {
    if bool::from(k.ct_eq(w) | k.ct_eq(&(-*w))) {
        return Err(Error("nonce sign collision"));
    }
    Ok(())
}
fn challenge(r1: &[u8; 33], r2: &[u8; 33], k1: &[u8; 33], k2: &[u8; 33]) -> Scalar {
    let mut h = Sha256::new();
    for b in [r1, r2, k1, k2] {
        h.update(b);
    }
    reduce(&h.finalize().into())
}
fn rho(r2: &[u8; 33]) -> Result<Scalar> {
    let s = reduce(&r2[1..].try_into().expect("fixed coordinate"));
    if bool::from(s.is_zero()) {
        return Err(Error("rho zero"));
    }
    Ok(s)
}
fn produce(input: &Input) -> Result<[u8; 196]> {
    let m = nonzero_message(&input.message)?;
    let y = point(&input.encryption)?;
    let b = input.binding();
    let k = nonce(&input.x, &m, K_TAG, &b)?;
    let r1 = encode(ProjectivePoint::GENERATOR * *k)?;
    let r2 = encode(y * *k)?;
    let mut h = Sha256::new();
    h.update(b);
    h.update(r1);
    h.update(r2);
    let w = nonce(&input.x, &m, W_TAG, &h.finalize().into())?;
    collision(&k, &w)?;
    let k1 = encode(ProjectivePoint::GENERATOR * *w)?;
    let k2 = encode(y * *w)?;
    let c = challenge(&r1, &r2, &k1, &k2);
    let z = Zeroizing::new(*w - c * *k);
    let inv = Option::<Scalar>::from(k.invert()).ok_or(Error("nonce inverse invalid"))?;
    let shat = Zeroizing::new(inv * (m + rho(&r2)? * *input.x));
    let out = wire(r1, r2, *shat, k1, k2, *z);
    verify(&out, &input.signer, &input.encryption, &input.message)?;
    Ok(out)
}
fn wire(r1: [u8; 33], r2: [u8; 33], s: Scalar, k1: [u8; 33], k2: [u8; 33], z: Scalar) -> [u8; 196] {
    let mut out = [0; 196];
    out[..33].copy_from_slice(&r1);
    out[33..66].copy_from_slice(&r2);
    out[66..98].copy_from_slice(&s.to_bytes());
    out[98..131].copy_from_slice(&k1);
    out[131..164].copy_from_slice(&k2);
    out[164..].copy_from_slice(&z.to_bytes());
    out
}
struct Verified {
    rho: Scalar,
    shat: Scalar,
}
fn verify(ct: &[u8], x: &[u8; 33], y: &[u8; 33], message: &[u8; 32]) -> Result<Verified> {
    if ct.len() != 196 {
        return Err(Error("stock ciphertext length invalid"));
    }
    let xpoint = point(x)?;
    let ypoint = point(y)?;
    let r1 = point(&ct[..33])?;
    let r2 = point(&ct[33..66])?;
    let k1 = point(&ct[98..131])?;
    let k2 = point(&ct[131..164])?;
    let s = canonical(&ct[66..98])?;
    let z = canonical(&ct[164..])?;
    let m = nonzero_message(message)?;
    let g = ProjectivePoint::GENERATOR;
    if r1 == g || r2 == g || k1 == g || k2 == g || k1 == ypoint || k2 == ypoint {
        return Err(Error("stock forbidden point"));
    }
    let c = challenge(
        ct[..33].try_into().expect("fixed"),
        ct[33..66].try_into().expect("fixed"),
        ct[98..131].try_into().expect("fixed"),
        ct[131..164].try_into().expect("fixed"),
    );
    let rho = rho(ct[33..66].try_into().expect("fixed"))?;
    if !equations([r1, r2, k1, k2, xpoint, ypoint], [c, z, s, m, rho]) {
        return Err(Error("stock public equation failed"));
    }
    // Public-only pinned C verifier, never a C secret producer.
    verify_ecdsa_otves(ct, x, y, message)?;
    Ok(Verified { rho, shat: s })
}
// Public arithmetic only. Challenge zero is allowed, not a scalar-key parser.
fn equations(p: [ProjectivePoint; 6], scalars: [Scalar; 5]) -> bool {
    let [r1, r2, k1, k2, x, y] = p;
    let [c, z, s, m, rho] = scalars;
    let g = ProjectivePoint::GENERATOR;
    k1 == g * z + r1 * c && k2 == y * z + r2 * c && r1 * s == g * m + x * rho
}
// Secret-share outputs never implement Debug/Clone/serde or expose scalar bytes.
struct Share(Zeroizing<Scalar>);
impl Share {
    fn matches(&self, expected: &[u8; 33]) -> bool {
        encode(ProjectivePoint::GENERATOR * *self.0).is_ok_and(|p| bool::from(p.ct_eq(expected)))
    }
}
fn signature(observed: &[u8], x: &[u8; 33], message: &[u8; 32], rho: Scalar) -> Result<Signature> {
    let der = observed
        .strip_suffix(&[1])
        .ok_or(Error("signature requires SIGHASH_ALL"))?;
    let sig = Signature::from_der(der).map_err(|_| Error("signature DER invalid"))?;
    if sig.to_der().as_bytes() != der || *sig.r() != rho {
        return Err(Error("signature rho or encoding differs"));
    }
    // Normalize only a verification copy, preserving the observed bytes.
    let normal = sig.normalize_s().unwrap_or(sig);
    VerifyingKey::from_sec1_bytes(x)
        .map_err(|_| Error("signature signer invalid"))?
        .verify_prehash(message, &normal)
        .map_err(|_| Error("completed signature verification failed"))?;
    Ok(sig)
}
fn decrypt(
    ct: &[u8],
    x: &[u8; 33],
    y: &[u8; 33],
    message: &[u8; 32],
    share: &Share,
) -> Result<Vec<u8>> {
    let verified = verify(ct, x, y, message)?;
    if !share.matches(y) {
        return Err(Error("recipient established share differs"));
    }
    let inverse =
        Option::<Scalar>::from(share.0.invert()).ok_or(Error("recipient inverse invalid"))?;
    let s = Zeroizing::new(verified.shat * inverse);
    let low = Scalar::conditional_select(&s, &(-*s), s.is_high());
    let sig = Signature::from_scalars(verified.rho.to_bytes(), low.to_bytes())
        .map_err(|_| Error("completed scalar invalid"))?;
    let mut result = sig.to_der().as_bytes().to_vec();
    result.push(1);
    signature(&result, x, message, verified.rho)?;
    Ok(result)
}
fn extract(
    ct: &[u8],
    x: &[u8; 33],
    y: &[u8; 33],
    message: &[u8; 32],
    observed: &[u8],
) -> Result<Share> {
    let verified = verify(ct, x, y, message)?;
    let sig = signature(observed, x, message, verified.rho)?;
    let inverse =
        Option::<Scalar>::from(sig.s().invert()).ok_or(Error("observed inverse invalid"))?;
    let t = Zeroizing::new(verified.shat * inverse);
    let plus = encode(ProjectivePoint::GENERATOR * *t)?.ct_eq(y);
    let minus = encode(ProjectivePoint::GENERATOR * (-*t))?.ct_eq(y);
    if !bool::from(plus ^ minus) {
        return Err(Error("extracted share does not match recipient"));
    }
    Ok(Share(Zeroizing::new(Scalar::conditional_select(
        &(-*t),
        &t,
        plus,
    ))))
}
#[cfg(any(test, feature = "basicswap-otves-fixtures"))]
pub(super) mod fixture;
#[cfg(test)]
mod tests;

#[cfg(test)]
pub(crate) fn authenticated_fixture(statement: &BoundStatement, x: Scalar) -> bool {
    let Ok(input) = Input::synthetic(x, statement) else {
        return false;
    };
    produce(&input).is_ok()
}
