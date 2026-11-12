//! Private Started-only plain refund signature, reduced RFC6979 and no low-R grind.
//! Sampling consumes a fixed candidate budget. Exceptional refusals remain secret dependent. DRBG state,
//! scalar copies, compiler spills and JIT memory are not completely erased.
use k256::elliptic_curve::scalar::IsHigh;
use super::*;
use k256::{
    ecdsa::{signature::hazmat::PrehashVerifier, Signature, VerifyingKey},
    elliptic_curve::{ops::Reduce, sec1::ToSec1Point, subtle::{Choice, ConditionallySelectable}, PrimeField},
    ProjectivePoint, Scalar,
};
use rfc6979::HmacDrbg;
#[cfg(any(feature = "basicswap-native-lock-spend", feature = "basicswap-owned-follower"))]
pub(super) const COMPACT_MESSAGE: &[u8] = b"proof key owned for swap";
fn reduce(b: &[u8; 32]) -> Scalar {
    <Scalar as Reduce<k256::FieldBytes>>::reduce(&(*b).into())
}
fn sample(mut draw: impl FnMut(&mut [u8; 32])) -> Result<Zeroizing<Scalar>> {
    let mut bytes = Zeroizing::new([0; 32]);
    let mut selected = Zeroizing::new(Scalar::ZERO);
    let mut found = Choice::from(0);
    // The private per-nonce DRBG consumes every candidate, including after selection.
    for _ in 0..1024 {
        draw(&mut bytes);
        let parsed = Scalar::from_repr((*bytes).into());
        let candidate = Zeroizing::new(parsed.unwrap_or(Scalar::ZERO));
        let take = parsed.is_some() & !candidate.is_zero() & !found;
        *selected = Scalar::conditional_select(&selected, &candidate, take);
        found |= take;
    }
    // Only aggregate exhaustion is declassified after the full schedule.
    if bool::from(found) {
        Ok(selected)
    } else {
        Err(Failure::Entropy)
    }
}

fn nonce(x: &Scalar, m: &Scalar) -> Result<Zeroizing<Scalar>> {
    let xb = Zeroizing::new(x.to_bytes());
    let mb = Zeroizing::new(m.to_bytes());
    let mut drbg = HmacDrbg::<Sha256>::new(&xb, &mb, &[]);
    sample(|b| drbg.fill_bytes(b))
}
fn compute(key: &[u8; 32], message: &[u8; 32]) -> Result<Zeroizing<Vec<u8>>> {
    let x = Zeroizing::new(
        Option::<Scalar>::from(Scalar::from_repr((*key).into())).ok_or(Failure::Identity)?,
    );
    if bool::from(x.is_zero()) {
        return Err(Failure::Identity);
    }
    let m = reduce(message);
    let k = nonce(&x, &m)?;
    let point = (ProjectivePoint::GENERATOR * *k)
        .to_affine()
        .to_sec1_point(false);
    let rx: [u8; 32] = point.x().ok_or(Failure::Identity)?[..]
        .try_into()
        .map_err(|_| Failure::Identity)?;
    let r = reduce(&rx);
    let inverse = Option::<Scalar>::from(k.invert()).ok_or(Failure::Identity)?;
    let s = inverse * (m + r * *x);
    if bool::from(r.is_zero() | s.is_zero()) {
        return Err(Failure::Identity);
    }
    let raw = Signature::from_scalars(r.to_bytes(), s.to_bytes()).map_err(|_| Failure::Identity)?;
    let signature = raw.normalize_s();
    let public = SigningKey::from_slice(key).map_err(|_| Failure::Identity)?;
    public
        .verifying_key()
        .verify_prehash(message, &signature)
        .map_err(|_| Failure::Identity)?;
    let mut bytes = Zeroizing::new(signature.to_der().as_bytes().to_vec());
    bytes.push(1);
    verify(
        public.verifying_key().to_sec1_point(true).as_bytes(),
        message,
        &bytes,
    )?;
    Ok(bytes)
}
#[cfg(feature = "basicswap-native-leader")]
pub(super) fn sign(
    started: super::state_leader::StartedLeaderRefund,
) -> Result<Zeroizing<Vec<u8>>> {
    let (key, message) = started.into_parts();
    compute(&key, &message)
}
pub(super) fn verify(public: &[u8], message: &[u8; 32], bytes: &[u8]) -> Result<()> {
    if !(9..=72).contains(&bytes.len()) || bytes.last() != Some(&1) {
        return Err(Failure::Identity);
    }
    let sig = Signature::from_der(&bytes[..bytes.len() - 1]).map_err(|_| Failure::Identity)?;
    if sig.s().is_high().into() || sig.to_der().as_bytes() != &bytes[..bytes.len() - 1] {
        return Err(Failure::Identity);
    }
    VerifyingKey::from_sec1_bytes(public)
        .map_err(|_| Failure::Identity)?
        .verify_prehash(message, &sig)
        .map_err(|_| Failure::Identity)
}

/// Separate typed Started adapter. The effective nonce never leaves private arithmetic.
#[cfg(feature = "basicswap-native-refund")]
fn sign_bundle_inner(
    started: &super::state_refund_bundle::StartedRefundBundle,
) -> Result<(Zeroizing<Vec<u8>>, Zeroizing<Scalar>)> {
    let (key, message) = started.plain_parts();
    let bytes = compute(key, message)?;
    let sig = Signature::from_der(&bytes[..bytes.len() - 1]).map_err(|_| Failure::Identity)?;
    let x = Zeroizing::new(
        Option::<Scalar>::from(Scalar::from_repr((*key).into())).ok_or(Failure::Identity)?,
    );
    let r = *sig.r();
    let s = *sig.s();
    let inverse = Option::<Scalar>::from(s.invert()).ok_or(Failure::Identity)?;
    let n = Zeroizing::new((reduce(message) + r * *x) * inverse);
    if bool::from(n.is_zero()) {
        return Err(Failure::Identity);
    }
    Ok((bytes, n))
}

#[cfg(feature = "basicswap-native-refund")]
pub(in crate::basicswap) fn sign_bundle(
    started: &super::state_refund_bundle::StartedRefundBundle,
) -> super::super::Result<(Zeroizing<Vec<u8>>, Zeroizing<Scalar>)> {
    sign_bundle_inner(started).map_err(|_| super::super::Error("refund plain signature failed"))
}
#[cfg(feature = "basicswap-native-refund")]
pub(in crate::basicswap) fn verify_refund_public(
    public: &[u8],
    message: &[u8; 32],
    bytes: &[u8],
) -> super::super::Result<()> {
    verify(public, message, bytes)
        .map_err(|_| super::super::Error("refund plain signature invalid"))
}

#[cfg(any(feature="basicswap-native-leader-recovery",feature="basicswap-owned-follower-recovery"))]
fn effective_recovery_nonce(
    key: &[u8; 32],
    message: &[u8; 32],
    bytes: &[u8],
) -> Result<Zeroizing<Scalar>> {
    let public = SigningKey::from_slice(key).map_err(|_| Failure::Identity)?;
    verify(
        public.verifying_key().to_sec1_point(true).as_bytes(),
        message,
        bytes,
    )?;
    let x = Zeroizing::new(
        Option::<Scalar>::from(Scalar::from_repr((*key).into())).ok_or(Failure::Identity)?,
    );
    let sig = Signature::from_der(&bytes[..bytes.len() - 1]).map_err(|_| Failure::Identity)?;
    let inverse = Option::<Scalar>::from(sig.s().invert()).ok_or(Failure::Identity)?;
    let value = Zeroizing::new((reduce(message) + *sig.r() * *x) * inverse);
    if bool::from(value.is_zero()) {
        return Err(Failure::Identity);
    }
    Ok(value)
}
#[cfg(any(feature="basicswap-native-leader-recovery",feature="basicswap-owned-follower-recovery"))]
fn distinct_recovery_nonces(prior: &Scalar, next: &Scalar) -> Result<()> {
    use k256::elliptic_curve::subtle::ConstantTimeEq;
    if bool::from(next.ct_eq(prior) | next.ct_eq(&(-*prior))) {
        Err(Failure::Identity)
    } else {
        Ok(())
    }
}
#[cfg(any(feature="basicswap-native-leader-recovery",feature="basicswap-owned-follower-recovery"))]
pub(super) fn verify_recovery_nonce_pair(
    key: &[u8],
    prior_message: &[u8; 32],
    prior_signature: &[u8],
    message: &[u8; 32],
    signature: &[u8],
) -> Result<()> {
    let key: &[u8; 32] = key.try_into().map_err(|_| Failure::Identity)?;
    distinct_recovery_nonces(
        &*effective_recovery_nonce(key, prior_message, prior_signature)?,
        &*effective_recovery_nonce(key, message, signature)?,
    )
}
/// One private Started continuation; an error consumes the actor's attempt.
#[cfg(feature = "basicswap-native-leader-recovery")]
pub(super) fn sign_leader_recovery(
    started: &state_leader_recovery::StartedLeaderRecovery<'_>,
) -> Result<Zeroizing<Vec<u8>>> {
    let (key, message, prior_message, prior_signature) = started.signing_parts();
    let key: &[u8; 32] = key.try_into().map_err(|_| Failure::Identity)?;
    let prior = effective_recovery_nonce(key, prior_message, prior_signature)?;
    let bytes = compute(key, message)?;
    let next = effective_recovery_nonce(key, message, &bytes)?;
    #[cfg(test)]
    let next = match RECOVERY_COLLISION.with(|v| v.replace(0)) {
        1 => Zeroizing::new(*prior),
        2 => Zeroizing::new(-*prior),
        _ => next,
    };
    distinct_recovery_nonces(&prior, &next)?;
    Ok(bytes)
}
#[cfg(all(test, feature = "basicswap-native-leader-recovery"))]
std::thread_local! { static RECOVERY_COLLISION: Cell<u8> = const { Cell::new(0) }; }
#[cfg(all(test, feature = "basicswap-native-leader-recovery"))]
pub(super) fn force_recovery_collision(sign: u8) {
    RECOVERY_COLLISION.with(|v| v.set(sign));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_leader_plain_refund_independent_reduced_rfc6979_vectors() {
        let mut public_algebra_one = [0; 32];
        public_algebra_one[31] = 1;
        for (message,expected) in [
("0000000000000000000000000000000000000000000000000000000000000000","3045022100a0b37f8fba683cc68f6574cd43b39f0343a50008bf6ccea9d13231d9e7e2e1e4022011edc8d307254296264aebfc3dc76cd8b668373a072fd64665b50000e9fcce5201"),
("0000000000000000000000000000000000000000000000000000000000000001","304402206673ffad2147741f04772b6f921f0ba6af0c1e77fc439e65c36dedf4092e889802204c1a971652e0ada880120ef8025e709fff2080c4a39aae068d12eed009b68c8901"),
("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364140","304402200315f68838865553c4bd6fab5d27c7ebc72b94f1e2939a4f34d6954f998ef2d302202464db52707d432135c48d6f37d18ee645d7a893a5505350e57b04300098ebe901"),
("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141","3045022100a0b37f8fba683cc68f6574cd43b39f0343a50008bf6ccea9d13231d9e7e2e1e4022011edc8d307254296264aebfc3dc76cd8b668373a072fd64665b50000e9fcce5201"),
("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364142","304402206673ffad2147741f04772b6f921f0ba6af0c1e77fc439e65c36dedf4092e889802204c1a971652e0ada880120ef8025e709fff2080c4a39aae068d12eed009b68c8901"),
("ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff","304402207cb38cc5712e9e11a767615f6080dbc111c9cdd613eb98999fd92a86bafd454002207923ca1f4d03471d2866f776ef8a6d3cac099b427331aeb245aa9dafeddcf11501"),]{let m=super::super::super::hex_array::<32>(message).unwrap();let sig=compute(&public_algebra_one,&m).unwrap();assert_eq!(hex::encode(&*sig),expected);}
    }
    #[test]
    fn native_leader_plain_refund_sampler_bounded_first_valid() {
        for first in [0, 1, 17, 1023] {
            let mut draws = 0;
            let k = sample(|bytes| {
                if draws == first {
                    bytes.copy_from_slice(&Scalar::ONE.to_bytes());
                } else if draws > first {
                    bytes.copy_from_slice(&Scalar::from(19u32).to_bytes());
                } else {
                    bytes.fill(if draws % 2 == 0 { 0 } else { 255 });
                }
                draws += 1;
            }).unwrap();
            assert_eq!(draws, 1024);
            assert_eq!(*k, Scalar::ONE);
        }
        for invalid in [0, 255] {
            let mut draws = 0;
            assert!(sample(|bytes| { draws += 1; bytes.fill(invalid); }).is_err());
            assert_eq!(draws, 1024);
        }
    }

    #[test]
    fn native_leader_plain_refund_strict_der_and_sighash_marker() {
        let mut key = [0; 32];
        key[31] = 1;
        let m = [0; 32];
        let mut sig = compute(&key, &m).unwrap();
        assert_eq!(sig.len(), 72);
        let pk = SigningKey::from_slice(&key)
            .unwrap()
            .verifying_key()
            .to_sec1_point(true);
        sig.push(0);
        assert!(verify(pk.as_bytes(), &m, &sig).is_err());
        sig.pop();
        *sig.last_mut().unwrap() = 2;
        assert!(verify(pk.as_bytes(), &m, &sig).is_err());
    }
}

#[cfg(feature = "basicswap-native-lock-spend")]
type CompactBundle = (Zeroizing<Vec<u8>>, [Zeroizing<Scalar>; 3]);

#[cfg(any(feature = "basicswap-native-lock-spend", feature = "basicswap-owned-follower"))]
pub(super) fn verify_compact(public: &[u8], bytes: &[u8]) -> Result<()> {
    let sig = Signature::from_slice(bytes).map_err(|_| Failure::Identity)?;
    if sig.s().is_high().into() {
        return Err(Failure::Identity);
    }
    VerifyingKey::from_sec1_bytes(public)
        .map_err(|_| Failure::Identity)?
        .verify_prehash(&hash(COMPACT_MESSAGE), &sig)
        .map_err(|_| Failure::Identity)
}
#[cfg(any(feature = "basicswap-native-lock-spend", feature = "basicswap-owned-follower"))]
pub(super) fn verify_leader_proof(version: u64, public: &[u8], bid: &[u8; 28], bytes: &[u8]) -> Result<()> {
    match version {
        7 => verify_compact(public, bytes),
        8 => super::super::key_proof::verify(
            public.try_into().map_err(|_| Failure::Identity)?, bid, bytes,
        ).map_err(Failure::Protocol),
        _ => Err(Failure::Identity),
    }
}
#[cfg(all(test, feature = "basicswap-native-lock-spend"))]
pub(super) fn validate_lock_spend_nonces(
    key: &[u8],
    first_m: &[u8; 32],
    first: &[u8],
    second_m: &[u8; 32],
    second: &[u8],
    compact: &[u8],
) -> Result<[Zeroizing<Scalar>; 3]> {
    validate_lock_spend_nonces_for(7, &[0; 28], key, first_m, first, second_m, second, compact)
}
#[cfg(feature = "basicswap-native-lock-spend")]
#[allow(clippy::too_many_arguments)] // All three existing signatures and the retained bid are checked together.
pub(super) fn validate_lock_spend_nonces_for(
    version: u64,
    bid: &[u8; 28],
    key: &[u8],
    first_m: &[u8; 32],
    first: &[u8],
    second_m: &[u8; 32],
    second: &[u8],
    compact: &[u8],
) -> Result<[Zeroizing<Scalar>; 3]> {
    let key: &[u8; 32] = key.try_into().map_err(|_| Failure::Identity)?;
    let public = SigningKey::from_slice(key).map_err(|_| Failure::Identity)?;
    let public_bytes: [u8; 33] = public.verifying_key().to_sec1_point(true).as_bytes().try_into().map_err(|_| Failure::Identity)?;
    verify_leader_proof(version, &public_bytes, bid, compact)?;
    let (signature_bytes, message) = match version {
        7 => (compact, hash(leader_lock_spend::COMPACT_MESSAGE)),
        8 => (&compact[33..], super::super::key_proof::digest(&public_bytes, bid)),
        _ => return Err(Failure::Identity),
    };
    let sig = Signature::from_slice(signature_bytes).map_err(|_| Failure::Identity)?;
    let mut der = Zeroizing::new(sig.to_der().as_bytes().to_vec());
    der.push(1);
    #[allow(unused_mut)]
    let mut values = [
        effective_recovery_nonce(key, first_m, first)?,
        effective_recovery_nonce(key, second_m, second)?,
        effective_recovery_nonce(key, &message, &der)?,
    ];
    #[cfg(test)]
    {
        let fault = LOCK_PLAIN_COLLISION.with(|v| v.replace(0));
        if (1..=6).contains(&fault) {
            let pair = [(0, 1), (0, 2), (1, 2)][usize::from((fault - 1) / 2)];
            values[pair.1] = Zeroizing::new(if fault % 2 == 1 {
                *values[pair.0]
            } else {
                -*values[pair.0]
            });
        }
    }
    for i in 0..3 {
        for j in i + 1..3 {
            distinct_recovery_nonces(&values[i], &values[j])?;
        }
    }
    Ok(values)
}
#[cfg(feature = "basicswap-native-lock-spend")]
fn sign_lock_spend_compact_inner(
    started: &state_leader_lock_spend::StartedLockSpendBundle<'_>,
) -> Result<CompactBundle> {
    let (key, s) = started.plain_parts();
    let key: &[u8; 32] = key.try_into().map_err(|_| Failure::Identity)?;
    let version = s.previous.own.context.maker.terms().protocol_version;
    let public: [u8; 33] = SigningKey::from_slice(key).map_err(|_| Failure::Identity)?
        .verifying_key().to_sec1_point(true).as_bytes().try_into().map_err(|_| Failure::Identity)?;
    let message = match version {
        7 => hash(leader_lock_spend::COMPACT_MESSAGE),
        8 => super::super::key_proof::digest(&public, &s.binding.bid),
        _ => return Err(Failure::Identity),
    };
    let bytes = compute(key, &message)?;
    let sig = Signature::from_der(&bytes[..bytes.len() - 1]).map_err(|_| Failure::Identity)?;
    let mut compact = Zeroizing::new(Vec::with_capacity(if version == 8 { 97 } else { 64 }));
    if version == 8 { compact.extend_from_slice(&public); }
    compact.extend_from_slice(&sig.to_bytes());
    let values = validate_lock_spend_nonces_for(
        version, &s.binding.bid,
        key,
        &s.previous.own.graph.sighash,
        &s.previous.own.signature,
        &s.previous.binding.message,
        &s.previous
            .prepared
            .as_ref()
            .ok_or(Failure::Identity)?
            .leader_spend,
        &compact,
    )?;
    Ok((compact, values))
}
#[cfg(all(test, feature = "basicswap-native-lock-spend"))]
std::thread_local! {static LOCK_PLAIN_COLLISION:Cell<u8>=const{Cell::new(0)};}
#[cfg(all(test, feature = "basicswap-native-lock-spend"))]
pub(super) fn force_lock_plain_collision(n: u8) {
    LOCK_PLAIN_COLLISION.with(|v| v.set(n));
}

#[cfg(feature = "basicswap-native-lock-spend")]
pub(in crate::basicswap) fn sign_lock_spend_compact(
    started: &state_leader_lock_spend::StartedLockSpendBundle<'_>,
) -> super::super::Result<CompactBundle> {
    sign_lock_spend_compact_inner(started)
        .map_err(|_| super::super::Error("compact plain nonce bundle refused"))
}

#[cfg(all(test, feature = "basicswap-native-lock-spend"))]
#[test]
fn native_lock_spend_all_plain_effective_nonce_pairs() {
    let mut key = [0u8; 32];
    key[31] = 1;
    let m1 = [1u8; 32];
    let m2 = [2u8; 32];
    let first = compute(&key, &m1).unwrap();
    let second = compute(&key, &m2).unwrap();
    let third = compute(&key, &hash(leader_lock_spend::COMPACT_MESSAGE)).unwrap();
    let compact = Signature::from_der(&third[..third.len() - 1])
        .unwrap()
        .to_bytes();
    let public: [u8; 33] = SigningKey::from_slice(&key).unwrap().verifying_key()
        .to_sec1_point(true).as_bytes().try_into().unwrap();
    assert!(verify_leader_proof(7, &public, &[1; 28], &compact).is_ok());
    assert!(verify_leader_proof(8, &public, &[1; 28], &compact).is_err());
    assert!(validate_lock_spend_nonces(&key, &m1, &first, &m2, &second, &compact).is_ok());
    for case in 1..=6 {
        force_lock_plain_collision(case);
        assert!(validate_lock_spend_nonces(&key, &m1, &first, &m2, &second, &compact).is_err());
    }
}

#[cfg(all(test, feature = "basicswap-native-lock-spend"))]
#[test]
fn native_v8_lock_spend_checks_nonce_and_bid_binding() {
    let mut key = [0u8; 32];
    key[31] = 1;
    let public: [u8; 33] = SigningKey::from_slice(&key).unwrap().verifying_key()
        .to_sec1_point(true).as_bytes().try_into().unwrap();
    let bid = [0x11; 28];
    let m1 = [1u8; 32];
    let m2 = [2u8; 32];
    let first = compute(&key, &m1).unwrap();
    let second = compute(&key, &m2).unwrap();
    let third = compute(&key, &super::super::key_proof::digest(&public, &bid)).unwrap();
    let mut proof = public.to_vec();
    proof.extend_from_slice(&Signature::from_der(&third[..third.len() - 1]).unwrap().to_bytes());
    assert!(validate_lock_spend_nonces_for(8, &bid, &key, &m1, &first, &m2, &second, &proof).is_ok());
    assert!(validate_lock_spend_nonces_for(8, &[0x12; 28], &key, &m1, &first, &m2, &second, &proof).is_err());
    assert!(validate_lock_spend_nonces_for(7, &bid, &key, &m1, &first, &m2, &second, &proof).is_err());
    for case in 1..=6 {
        force_lock_plain_collision(case);
        assert!(validate_lock_spend_nonces_for(8, &bid, &key, &m1, &first, &m2, &second, &proof).is_err());
    }
}

#[cfg(test)]
#[test]
fn plain_sampling_does_not_hide_late_rng_unwind_after_selection(){
    let mut calls=0usize;
    let result=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||sample(|bytes|{
        calls+=1;if calls==1024{panic!("synthetic late draw failure");}
        *bytes=[0;32];bytes[31]=1;
    })));
    assert!(result.is_err());assert_eq!(calls,1024);
}

#[cfg(feature="basicswap-owned-follower")]
pub(in crate::basicswap) fn sign_follower_claim(started:&super::follower_claim::StartedClaim)->super::super::Result<Zeroizing<Vec<u8>>>{
    let(key,message)=started.signing_parts();compute(key,message).map_err(|_|super::super::Error("follower claim signature failed"))
}

#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn sign_follower_swipe(input:&super::follower_recovery::SwipeSigning)->Result<Zeroizing<Vec<u8>>>{
    let(k,m,prior,sig,claim)=input.parts();let out=compute(k,m)?;verify_recovery_nonce_pair(k,prior,sig,m,&out)?;
    if let Some((cm,cs))=claim{verify_recovery_nonce_pair(k,cm,cs,m,&out)?;}Ok(out)
}
