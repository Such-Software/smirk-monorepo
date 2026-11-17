//! Closed stock196 arithmetic with a separately gated durable MSG3 input.
//! Sampling uses a fixed candidate budget and masked first-valid selection.
//! Exceptional scalar/collision outcomes still branch; no whole-operation constant-time
//! or complete erasure claim. DRBG internals and Copy scalar spills are not erased.
//! The synthetic pure path has no ledger. The custody path consumes a private
//! Started token and its caller poisons the actor on any computation failure.
#[cfg(any(test, feature = "basicswap-otves-fixtures"))]
use super::otves_statement::BoundStatement;
use super::{verification::verify_ecdsa_otves, Error, Result};
use k256::{
    ecdsa::{signature::hazmat::PrehashVerifier, Signature, VerifyingKey},
    elliptic_curve::{
        ops::Reduce,
        scalar::IsHigh,
        sec1::ToSec1Point,
        subtle::{Choice, ConditionallySelectable, ConstantTimeEq},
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
    <Scalar as Reduce<k256::FieldBytes>>::reduce(&(*bytes).into())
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
    if key.to_sec1_point(true).as_bytes() != bytes {
        return Err(Error("point noncanonical"));
    }
    Ok(ProjectivePoint::from(*key.as_affine()))
}
fn encode(p: ProjectivePoint) -> Result<[u8; 33]> {
    let a = AffinePoint::from(p);
    let bytes = a.to_sec1_point(true);
    bytes
        .as_bytes()
        .try_into()
        .map_err(|_| Error("point identity"))
}
fn sample(mut next: impl FnMut(&mut [u8; 32])) -> Result<Zeroizing<Scalar>> {
    let mut b = Zeroizing::new([0; 32]);
    let mut selected = Zeroizing::new(Scalar::ZERO);
    let mut found = Choice::from(0);
    // Consume the full budget even after selection, advancing the supplier's state.
    // The current supplier is an infallible, private per-nonce HMAC DRBG.
    for _ in 0..1024 {
        next(&mut b);
        let parsed = Scalar::from_repr((*b).into());
        let canonical = parsed.is_some();
        let candidate = Zeroizing::new(parsed.unwrap_or(Scalar::ZERO));
        let take = canonical & !candidate.is_zero() & !found;
        *selected = Scalar::conditional_select(&selected, &candidate, take);
        found |= take;
    }
    // Declassify only aggregate exhaustion after the complete candidate schedule.
    if bool::from(found) {
        Ok(selected)
    } else {
        Err(Error("nonce sampling exhausted"))
    }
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
    produce_checked(input, None)
}
fn produce_checked(input: &Input, plain_nonce: Option<&Scalar>) -> Result<[u8; 196]> {
    produce_guarded(input, plain_nonce, &[])
}
fn produce_guarded(
    input: &Input,
    plain_nonce: Option<&Scalar>,
    extra: &[Zeroizing<Scalar>],
) -> Result<[u8; 196]> {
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
    if let Some(n) = plain_nonce {
        bundle_collision(&k, &w, n)?;
    } else {
        collision(&k, &w)?;
    }
    #[cfg(feature = "basicswap-native-lock-spend")]
    lock_bundle_collisions(&k, &w, extra)?;
    #[cfg(not(feature = "basicswap-native-lock-spend"))]
    let _ = extra;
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
    let normal = sig.normalize_s();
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

/// The sole custody producer consumes the private durable Started token.
#[cfg(feature = "basicswap-native-refund")]
pub(super) fn produce_refund_bundle(
    started: super::protocol_vault_async::state_refund_bundle::StartedRefundBundle,
) -> Result<(Zeroizing<Vec<u8>>, [u8; 196])> {
    let bytes = *started.statement();
    if !bytes.starts_with(DOMAIN)
        || bytes[57..61] != 7u32.to_be_bytes()
        || !owned_statement_role(&bytes[61..64], 2, 1)
    {
        return Err(Error("refund B2 role or purpose differs"));
    }
    let (plain, n) = super::protocol_vault_async::plain_refund::sign_bundle(&started)
        .map_err(|_| Error("refund plain signature failed"))?;
    let key = started.into_adaptor_key();
    let x = canonical(key.as_slice())?;
    let signer: [u8; 33] = bytes[318..351].try_into().expect("fixed");
    if encode(ProjectivePoint::GENERATOR * x)? != signer {
        return Err(Error("refund original KAF differs"));
    }
    let input = Input {
        x: Zeroizing::new(x),
        statement: bytes,
        signer,
        encryption: bytes[351..384].try_into().expect("fixed"),
        message: bytes[384..416].try_into().expect("fixed"),
    };
    let adaptor = produce_checked(&input, Some(&n))?;
    Ok((plain, adaptor))
}

/// Fixed public-algebra oracle only. No share input or recovered-share output.
#[cfg(any(
    feature = "basicswap-native-refund-fixtures",
    all(
        test,
        feature = "basicswap-native-refund",
        feature = "basicswap-native-leader"
    )
))]
pub(super) fn fixed_refund_completion_oracle(
    ct: &[u8],
    x: &[u8; 33],
    y: &[u8; 33],
    message: &[u8; 32],
) -> Result<bool> {
    // Same documented fixed synthetic leader stream, never wallet material.
    let mut witness: [u8; 32] = Sha256::digest(10002u64.to_be_bytes()).into();
    witness[0] &= 15;
    let share = Share(Zeroizing::new(canonical(&witness)?));
    use zeroize::Zeroize;
    witness.zeroize();
    if !share.matches(y) {
        return Err(Error("fixed synthetic recipient mismatch"));
    }
    let completed = Zeroizing::new(decrypt(ct, x, y, message, &share)?);
    let sig = Signature::from_der(&completed[..completed.len() - 1])
        .map_err(|_| Error("oracle signature"))?;
    let mut high = Zeroizing::new(
        Signature::from_scalars(sig.r().to_bytes(), (-*sig.s()).to_bytes())
            .map_err(|_| Error("oracle opposite S"))?
            .to_der()
            .as_bytes()
            .to_vec(),
    );
    high.push(1);
    Ok(extract(ct, x, y, message, &completed)?.matches(y)
        && extract(ct, x, y, message, &high)?.matches(y))
}

fn bundle_collision(k: &Scalar, w: &Scalar, n: &Scalar) -> Result<()> {
    #[cfg(test)]
    let (k, w) = match REFUND_COLLISION.with(|v| v.replace(0)) {
        1 => (*w, *w),
        2 => (-*w, *w),
        3 => (*n, *w),
        4 => (-*n, *w),
        5 => (*k, *n),
        6 => (*k, -*n),
        _ => (*k, *w),
    };
    #[cfg(not(test))]
    let (k, w) = (*k, *w);
    let bad =
        k.ct_eq(&w) | k.ct_eq(&(-w)) | k.ct_eq(n) | k.ct_eq(&(-*n)) | w.ct_eq(n) | w.ct_eq(&(-*n));
    if bool::from(bad) {
        Err(Error("refund bundle nonce sign collision"))
    } else {
        Ok(())
    }
}
#[cfg(test)]
std::thread_local! { static REFUND_COLLISION: std::cell::Cell<u8> = const { std::cell::Cell::new(0) }; }
#[cfg(all(test, feature = "basicswap-native-refund"))]
pub(super) fn force_refund_collision(case: u8) {
    REFUND_COLLISION.with(|v| v.set(case));
}

/// The original KBSL is borrowed only from the authenticated Started continuation.
#[cfg(feature = "basicswap-native-leader-recovery")]
pub(super) fn complete_leader_recovery(
    started: &super::protocol_vault_async::state_leader_recovery::StartedLeaderRecovery<'_>,
) -> Result<Zeroizing<Vec<u8>>> {
    let (ct, x, y, message, secret) = started.completion_parts();
    let x: &[u8; 33] = x.try_into().map_err(|_| Error("recovery signer shape"))?;
    let y: &[u8; 33] = y
        .try_into()
        .map_err(|_| Error("recovery recipient shape"))?;
    let bytes: &[u8; 32] = secret
        .try_into()
        .map_err(|_| Error("recovery share shape"))?;
    let scalar = Option::<Scalar>::from(Scalar::from_repr((*bytes).into()))
        .ok_or(Error("recovery share canonical"))?;
    let share = Share(Zeroizing::new(scalar));
    Ok(Zeroizing::new(decrypt(ct, x, y, message, &share)?))
}
#[cfg(feature = "basicswap-native-leader-recovery")]
pub(super) fn verify_recovery_completion(
    ct: &[u8],
    x: &[u8],
    y: &[u8],
    message: &[u8; 32],
    completed: &[u8],
) -> Result<()> {
    let x: &[u8; 33] = x.try_into().map_err(|_| Error("recovery signer shape"))?;
    let y: &[u8; 33] = y
        .try_into()
        .map_err(|_| Error("recovery recipient shape"))?;
    let share = extract(ct, x, y, message, completed)?;
    if !share.matches(y) {
        return Err(Error("recovery completion recipient differs"));
    }
    Ok(())
}

#[cfg(feature = "basicswap-native-lock-spend")]
fn lock_bundle_collisions(k: &Scalar, w: &Scalar, values: &[Zeroizing<Scalar>]) -> Result<()> {
    #[allow(unused_mut)]
    let (mut k, mut w) = (*k, *w);
    #[cfg(test)]
    {
        let n = LOCK_COLLISION.with(|v| v.replace(0));
        if values.len() == 3 {
            if n == 1 {
                k = w;
            } else if n == 2 {
                k = -w;
            } else if (3..=14).contains(&n) {
                let v = &values[usize::from((n - 3) / 4)];
                let x = if (n - 3).is_multiple_of(2) { **v } else { -**v };
                if (n - 3) % 4 < 2 {
                    k = x
                } else {
                    w = x
                }
            }
        }
    }
    collision(&k, &w)?;
    for n in values {
        bundle_collision(&k, &w, n)?;
    }
    Ok(())
}
#[cfg(feature = "basicswap-native-lock-spend")]
#[allow(clippy::needless_pass_by_value)] // Consuming the private Started capability is intentional.
pub(super) fn produce_lock_spend_bundle(
    started: super::protocol_vault_async::state_leader_lock_spend::StartedLockSpendBundle<'_>,
) -> Result<(Zeroizing<Vec<u8>>, [u8; 196])> {
    let bytes = *started
        .statement()
        .map_err(|_| Error("lock spend B2 missing"))?;
    if !bytes.starts_with(DOMAIN)
        || bytes[57..61] != 7u32.to_be_bytes()
        || !owned_statement_role(&bytes[61..64], 1, 2)
    {
        return Err(Error("lock spend B2 context"));
    }
    let (compact, values) =
        super::protocol_vault_async::plain_refund::sign_lock_spend_compact(&started)
            .map_err(|_| Error("lock spend plain nonce bundle"))?;
    let x = canonical(started.key())?;
    let signer: [u8; 33] = bytes[318..351].try_into().expect("fixed");
    if encode(ProjectivePoint::GENERATOR * x)? != signer {
        return Err(Error("lock spend original KAL differs"));
    }
    let input = Input {
        x: Zeroizing::new(x),
        statement: bytes,
        signer,
        encryption: bytes[351..384].try_into().expect("fixed"),
        message: bytes[384..416].try_into().expect("fixed"),
    };
    let ct = produce_guarded(&input, None, &values)?;
    Ok((compact, ct))
}
#[cfg(feature = "basicswap-native-lock-spend")]
pub(in crate::basicswap) fn validate_stored_lock_nonces(
    key: &[u8],
    b2: &[u8],
    ct: &[u8],
    values: &[Zeroizing<Scalar>; 3],
) -> Result<()> {
    let x = Zeroizing::new(canonical(key)?);
    let b: [u8; 32] = Sha256::digest(b2).into();
    let m = nonzero_message(
        b2.get(384..416)
            .ok_or(Error("B2 missing message"))?
            .try_into()
            .map_err(|_| Error("B2 message"))?,
    )?;
    let k = nonce(&x, &m, K_TAG, &b)?;
    let r1 = encode(ProjectivePoint::GENERATOR * *k)?;
    let r2 = encode(point(b2.get(351..384).ok_or(Error("B2 missing recipient"))?)? * *k)?;
    let mut h = Sha256::new();
    h.update(b);
    h.update(r1);
    h.update(r2);
    let w = nonce(&x, &m, W_TAG, &h.finalize().into())?;
    lock_bundle_collisions(&k, &w, values)?;
    if ct.get(..33) != Some(r1.as_slice())
        || ct.get(33..66) != Some(r2.as_slice())
        || ct.get(98..131) != Some(encode(ProjectivePoint::GENERATOR * *w)?.as_slice())
        || ct.get(131..164) != Some(encode(point(&b2[351..384])? * *w)?.as_slice())
    {
        return Err(Error("stored lock spend nonce points differ"));
    }
    Ok(())
}
#[cfg(all(test, feature = "basicswap-native-lock-spend"))]
std::thread_local! {static LOCK_COLLISION:std::cell::Cell<u8>=const{std::cell::Cell::new(0)};}
#[cfg(all(test, feature = "basicswap-native-lock-spend"))]
pub(super) fn force_lock_collision(n: u8) {
    LOCK_COLLISION.with(|v| v.set(n));
}

#[cfg(all(test, feature = "basicswap-native-lock-spend"))]
#[test]
fn native_lock_spend_all_adaptor_plain_nonce_pairs() {
    let values = [
        Zeroizing::new(Scalar::from(3u64)),
        Zeroizing::new(Scalar::from(5u64)),
        Zeroizing::new(Scalar::from(7u64)),
    ];
    let k = Scalar::from(11u64);
    let w = Scalar::from(13u64);
    assert!(lock_bundle_collisions(&k, &w, &values).is_ok());
    for case in 1..=14 {
        force_lock_collision(case);
        assert!(lock_bundle_collisions(&k, &w, &values).is_err());
    }
}


/// Fixed settlement custody handoff; the input constructor remains capsule-private.
#[cfg(feature = "basicswap-funded-leader")]
pub(super) fn extract_settlement_claim(
    statement: super::protocol_vault_async::leader_settlement::ClaimExtraction,
) -> Result<super::protocol_vault_async::leader_settlement::VerifiedClaim> {
    let (ct, x, y, message, observed) = statement.parts();
    let share = extract(ct, x, y, message, observed)?;
    let scalar = Zeroizing::new(<[u8; 32]>::from(share.0.to_bytes()));
    statement.accept(scalar)
}

#[cfg(any(
    all(test, feature = "basicswap-funded-leader"),
    feature = "browser-funded-leader-fixtures"
))]
pub(super) fn complete_funded_fixture_claim(
    input: super::protocol_vault_async::state_v2::FixedFundedClaim,
) -> Result<Zeroizing<Vec<u8>>> {
    let (share, ct, x, y, message) = input.parts();
    let scalar = Zeroizing::new(canonical(&share[..])?);
    decrypt(&ct, &x, &y, &message, &Share(scalar)).map(Zeroizing::new)
}

/// Only the original custody adapter can mint this acknowledged Started input.
#[cfg(feature="basicswap-owned-follower")]
type CompletedFollowerClaim=(Zeroizing<Vec<u8>>,Zeroizing<Vec<u8>>);
#[cfg(feature="basicswap-owned-follower")]
pub(super) fn complete_follower_claim(input:super::protocol_vault_async::follower_claim::StartedClaim)->Result<CompletedFollowerClaim>{
    let follower=super::protocol_vault_async::plain_refund::sign_follower_claim(&input).map_err(|_|Error("follower claim signature failed"))?;
    let(share,ct,x,y,message)=input.completion_parts();
    let scalar=Zeroizing::new(canonical(&share[..])?);
    let leader=Zeroizing::new(decrypt(&ct,&x,&y,&message,&Share(scalar))?);
    Ok((leader,follower))
}
#[cfg(feature="basicswap-owned-follower")]
pub(super) fn verify_follower_claim(input:super::protocol_vault_async::follower_claim::ClaimVerification<'_>)->Result<()>{
    let(ct,x,y,message,observed)=input.parts();
    if !extract(ct,x,y,message,observed)?.matches(y){return Err(Error("follower claim extraction differs"));}Ok(())
}

#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn extract_follower_refund_spend(token:super::protocol_vault_async::follower_recovery::RefundSpendExtraction)->Result<super::protocol_vault_async::follower_recovery::VerifiedRefundSpend>{
    let(ct,x,y,m,completed)=token.parts();let share=extract(ct,x,y,m,completed)?;
    token.accept(Zeroizing::new(<[u8;32]>::from(share.0.to_bytes())))
}

#[cfg(any(feature="basicswap-native-refund",feature="basicswap-native-lock-spend"))]
fn owned_statement_role(bytes:&[u8],role:u8,purpose:u8)->bool {
    // These callers consume a private Started token after exact checkpoint
    // readback. Direction changes no economic signer or purpose assignment.
    bytes.len()==3 && super::negotiation::Direction::from_tag(bytes[0]).is_some_and(|direction|
        direction.utxo_first() || cfg!(feature="basicswap-owned-reverse"))
        && bytes[1]==role && bytes[2]==purpose
}
#[cfg(all(test,feature="basicswap-owned-reverse"))]
#[test]
fn recognized_pair_statements_keep_economic_signer_and_purpose_fixed() {
    for direction in [1,2,3,4,5,6,7,8] {
        assert!(owned_statement_role(&[direction,2,1],2,1));
        assert!(owned_statement_role(&[direction,1,2],1,2));
        assert!(!owned_statement_role(&[direction,1,1],2,1));
        assert!(!owned_statement_role(&[direction,2,2],1,2));
    }
    assert!(!owned_statement_role(&[0,2,1],2,1));
    assert!(!owned_statement_role(&[u8::MAX,2,1],2,1));
    assert!(!owned_statement_role(&[2,2],2,1));
}
