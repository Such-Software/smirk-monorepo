use super::*;
use k256::ecdsa::{signature::hazmat::PrehashSigner, SigningKey};

fn entropy() -> [u8; 32] {
    use rand_core::{OsRng, RngCore};
    let mut b = [0; 32];
    OsRng.fill_bytes(&mut b);
    b
}
#[test]
fn deterministic_public_roundtrip_and_exact_stock_layout() {
    for _ in 0..8 {
        let (i, y) = fixture::input(&entropy()).unwrap();
        let a = produce(&i).unwrap();
        assert_eq!(a, produce(&i).unwrap());
        assert_eq!(a.len(), 196);
        let v = verify(&a, &i.signer, &i.encryption, &i.message).unwrap();
        assert_eq!(&v.shat.to_bytes()[..], &a[66..98]);
        let sig = decrypt(&a, &i.signer, &i.encryption, &i.message, &y).unwrap();
        assert!(extract(&a, &i.signer, &i.encryption, &i.message, &sig)
            .unwrap()
            .matches(&i.encryption));
        let wrong = Share(Zeroizing::new(*y.0 + Scalar::ONE));
        assert!(decrypt(&a, &i.signer, &i.encryption, &i.message, &wrong).is_err());
    }
}
#[test]
fn candidate_boundaries_are_rejected_without_reduction_or_shortened_schedule() {
    let q =
        hex::decode("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141").unwrap();
    let mut qp = q.clone();
    *qp.last_mut().unwrap() += 1;
    let mut calls = 0;
    let s = sample(|b| {
        match calls {
            0 => b.fill(0),
            1 => b.copy_from_slice(&q),
            2 => b.copy_from_slice(&qp),
            _ => b.copy_from_slice(&Scalar::from(19u32).to_bytes()),
        };
        calls += 1;
    })
    .unwrap();
    assert!(bool::from(s.ct_eq(&Scalar::from(19u32))));
    assert_eq!(calls, 1024);
    calls = 0;
    assert!(sample(|b| {
        calls += 1;
        b.fill(0);
    })
    .is_err());
    assert_eq!(calls, 1024);
    calls = 0;
    assert!(sample(|b| {
        calls += 1;
        b.fill(0);
        if calls == 1024 {
            b[31] = 2;
        }
    })
    .is_ok());
    assert_eq!(calls, 1024);
    assert!(collision(&Scalar::from(7u32), &Scalar::from(7u32)).is_err());
    assert!(collision(&Scalar::from(7u32), &(-Scalar::from(7u32))).is_err());
}
#[test]
fn malformed_points_scalars_context_and_signature_never_fall_back() {
    let (i, y) = fixture::input(&entropy()).unwrap();
    let ct = produce(&i).unwrap();
    for size in [0, 195, 197] {
        assert!(verify(&vec![0; size], &i.signer, &i.encryption, &i.message).is_err());
    }
    for start in [0, 33, 98, 131] {
        for wrong in [
            [0; 33],
            encode(ProjectivePoint::GENERATOR).unwrap(),
            i.encryption,
        ] {
            let mut b = ct;
            b[start..start + 33].copy_from_slice(&wrong);
            assert!(verify(&b, &i.signer, &i.encryption, &i.message).is_err());
        }
    }
    for start in [66, 164] {
        for wrong in [[0; 32], [255; 32]] {
            let mut b = ct;
            b[start..start + 32].copy_from_slice(&wrong);
            assert!(verify(&b, &i.signer, &i.encryption, &i.message).is_err());
        }
    }
    for n in 0..196 {
        let mut b = ct;
        b[n] ^= 1;
        assert!(verify(&b, &i.signer, &i.encryption, &i.message).is_err());
    }
    let mut m = i.message;
    m[0] ^= 1;
    assert!(verify(&ct, &i.signer, &i.encryption, &m).is_err());
    let sig = decrypt(&ct, &i.signer, &i.encryption, &i.message, &y).unwrap();
    for n in [0, sig.len() - 2, sig.len() - 1] {
        let mut b = sig.clone();
        b[n] ^= 1;
        assert!(extract(&ct, &i.signer, &i.encryption, &i.message, &b).is_err());
    }
}
#[test]
fn high_and_low_s_preserve_observation_and_extract_same_share() {
    let (i, y) = fixture::input(&entropy()).unwrap();
    let ct = produce(&i).unwrap();
    let low = decrypt(&ct, &i.signer, &i.encryption, &i.message, &y).unwrap();
    let sig = Signature::from_der(&low[..low.len() - 1]).unwrap();
    let high = Signature::from_scalars(sig.r().to_bytes(), (-*sig.s()).to_bytes()).unwrap();
    let mut observed = high.to_der().as_bytes().to_vec();
    observed.push(1);
    let original = observed.clone();
    assert!(extract(&ct, &i.signer, &i.encryption, &i.message, &low)
        .unwrap()
        .matches(&i.encryption));
    assert!(
        extract(&ct, &i.signer, &i.encryption, &i.message, &observed)
            .unwrap()
            .matches(&i.encryption)
    );
    assert_eq!(observed, original);
}
#[test]
fn message_reduction_preserves_plain_equivalence_and_otves_nonce_domain() {
    let (i, _) = fixture::input(&entropy()).unwrap();
    let q: [u8; 32] =
        hex::decode("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141")
            .unwrap()
            .try_into()
            .unwrap();
    let mut qp = q;
    qp[31] += 1;
    assert!(nonzero_message(&[0; 32]).is_err());
    assert!(nonzero_message(&q).is_err());
    assert_eq!(nonzero_message(&qp).unwrap(), Scalar::ONE);
    assert!(nonzero_message(&[255; 32]).is_ok());
    let key = SigningKey::from_bytes(&i.x.to_bytes()).unwrap();
    let a: Signature = key.sign_prehash(&qp).unwrap();
    let b: Signature = key.sign_prehash(&Scalar::ONE.to_bytes()).unwrap();
    assert!(a == b);
    key.verifying_key().verify_prehash(&qp, &a).unwrap();
    key.verifying_key()
        .verify_prehash(&Scalar::ONE.to_bytes(), &a)
        .unwrap();
    let recover = |s: Signature| {
        let n = (Scalar::ONE + *s.r() * *i.x) * Option::<Scalar>::from(s.s().invert()).unwrap();
        assert_eq!(
            encode(ProjectivePoint::GENERATOR * n).unwrap()[1..],
            s.r().to_bytes()[..]
        );
        n
    };
    let na = recover(a);
    let nb = recover(b);
    assert!(bool::from(na.ct_eq(&nb)));
    assert!(collision(&na, &nb).is_err());
    let ka = nonce(&i.x, &reduce(&qp), K_TAG, &i.binding()).unwrap();
    let kb = nonce(&i.x, &Scalar::ONE, K_TAG, &i.binding()).unwrap();
    assert!(bool::from(ka.ct_eq(&kb)));
    assert!(collision(&ka, &na).is_ok());
}
#[test]
fn every_b2_field_changes_the_nonce_commitment() {
    let (i, _) = fixture::input(&entropy()).unwrap();
    let m = nonzero_message(&i.message).unwrap();
    let base = nonce(&i.x, &m, K_TAG, &i.binding()).unwrap();
    for offset in [
        61, 62, 63, 64, 96, 124, 152, 180, 213, 246, 278, 310, 318, 351, 384, 416,
    ] {
        let mut bytes = i.statement;
        bytes[offset] ^= 1;
        let binding = Sha256::digest(bytes).into();
        let changed = nonce(&i.x, &m, K_TAG, &binding).unwrap();
        assert!(!bool::from(base.ct_eq(&changed)));
    }
    let plain = nonce(&i.x, &m, W_TAG, &i.binding()).unwrap();
    assert!(collision(&base, &plain).is_ok());
}
#[test]
fn known_y_joint_choice_passes_stock_but_completion_fails() {
    let x = Scalar::from(11u32);
    let k = Scalar::from(3u32);
    let w = Scalar::from(5u32);
    let d = Scalar::from(7u32);
    let e = Scalar::from(13u32);
    let m = Scalar::from(17u32);
    let g = ProjectivePoint::GENERATOR;
    let r1 = encode(g * k).unwrap();
    let r2 = encode(g * d).unwrap();
    let k1 = encode(g * w).unwrap();
    let k2 = encode(g * e).unwrap();
    let c = challenge(&r1, &r2, &k1, &k2);
    let z = w - c * k;
    let y = (e - c * d) * Option::<Scalar>::from(z.invert()).unwrap();
    let encryption = encode(g * y).unwrap();
    let signer = encode(g * x).unwrap();
    let shat = Option::<Scalar>::from(k.invert()).unwrap() * (m + rho(&r2).unwrap() * x);
    let ct = wire(r1, r2, shat, k1, k2, z);
    assert_ne!(g * d, g * y * k);
    verify(&ct, &signer, &encryption, &m.to_bytes().into()).unwrap();
    assert!(decrypt(
        &ct,
        &signer,
        &encryption,
        &m.to_bytes().into(),
        &Share(Zeroizing::new(y))
    )
    .is_err());
}

fn first_valid_reference(mut next: impl FnMut(&mut [u8; 32])) -> Zeroizing<Scalar> {
    let mut bytes = Zeroizing::new([0; 32]);
    for _ in 0..1024 {
        next(&mut bytes);
        if let Ok(value) = canonical(bytes.as_ref()) {
            return Zeroizing::new(value);
        }
    }
    panic!("synthetic reference sampling exhausted");
}

#[test]
fn independent_hmac_drbg_reference_agrees_without_nonce_output() {
    use hmac::{Hmac, Mac};
    let (i, _) = fixture::input(&entropy()).unwrap();
    let m = nonzero_message(&i.message).unwrap();
    let reference_nonce = |tag: &[u8; 16], binding: &[u8; 32]| {
        let mut additional = Vec::from(*tag);
        additional.extend_from_slice(binding);
        let mac = |k: &[u8], data: &[u8]| -> [u8; 32] {
            let mut h = Hmac::<Sha256>::new_from_slice(k).unwrap();
            h.update(data);
            h.finalize().into_bytes().into()
        };
        let mut k = Zeroizing::new([0; 32]);
        let mut v = Zeroizing::new([1; 32]);
        for sep in [0, 1] {
            let mut data = Zeroizing::new(v.to_vec());
            data.push(sep);
            data.extend_from_slice(&i.x.to_bytes());
            data.extend_from_slice(&m.to_bytes());
            data.extend_from_slice(&additional);
            *k = mac(k.as_ref(), &data);
            *v = mac(k.as_ref(), v.as_ref());
        }
        let reference = first_valid_reference(|out| {
            *v = mac(k.as_ref(), v.as_ref());
            out.copy_from_slice(v.as_ref());
            let mut data = Zeroizing::new(v.to_vec());
            data.push(0);
            *k = mac(k.as_ref(), &data);
            *v = mac(k.as_ref(), v.as_ref());
        });
        reference
    };
    let actual_k = nonce(&i.x, &m, K_TAG, &i.binding()).unwrap();
    assert!(bool::from(
        reference_nonce(K_TAG, &i.binding()).ct_eq(&actual_k)
    ));
    let r1 = encode(ProjectivePoint::GENERATOR * *actual_k).unwrap();
    let r2 = encode(point(&i.encryption).unwrap() * *actual_k).unwrap();
    let mut hash = Sha256::new();
    hash.update(i.binding());
    hash.update(r1);
    hash.update(r2);
    let w_binding: [u8; 32] = hash.finalize().into();
    let actual_w = nonce(&i.x, &m, W_TAG, &w_binding).unwrap();
    assert!(bool::from(
        reference_nonce(W_TAG, &w_binding).ct_eq(&actual_w)
    ));
    let key = SigningKey::from_bytes(&i.x.to_bytes()).unwrap();
    let sig: Signature = key.sign_prehash(&i.message).unwrap();
    let plain =
        Zeroizing::new((m + *sig.r() * *i.x) * Option::<Scalar>::from(sig.s().invert()).unwrap());
    // Fixed synthetic vector property, not a global nonce noncollision claim.
    assert!(collision(&actual_k, &plain).is_ok());
    assert!(collision(&actual_w, &plain).is_ok());
}

#[test]
fn zero_challenge_is_allowed_but_zero_response_and_rho_are_not() {
    let g = ProjectivePoint::GENERATOR;
    let x = Scalar::from(11u32);
    let y = Scalar::from(13u32);
    let k = Scalar::from(3u32);
    let w = Scalar::from(5u32);
    let m = Scalar::from(17u32);
    let r1 = g * k;
    let r2 = g * (k * y);
    let rho_v = rho(&encode(r2).unwrap()).unwrap();
    let s = Option::<Scalar>::from(k.invert()).unwrap() * (m + rho_v * x);
    assert!(equations(
        [r1, r2, g * w, g * (w * y), g * x, g * y],
        [Scalar::ZERO, w, s, m, rho_v]
    ));
    assert!(!equations(
        [r1, r2, g * w, g * (w * y), g * x, g * y],
        [Scalar::ONE, w, s, m, rho_v]
    ));
    let mut encoded = [0; 33];
    encoded[0] = 2;
    encoded[1..].copy_from_slice(
        &hex::decode("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141").unwrap(),
    );
    assert!(rho(&encoded).is_err());
    assert!(canonical(&[0; 32]).is_err());
}
#[test]
fn encrypted_s_is_not_normalized() {
    let mut found = false;
    for _ in 0..64 {
        let (i, _) = fixture::input(&entropy()).unwrap();
        let ct = produce(&i).unwrap();
        let s = canonical(&ct[66..98]).unwrap();
        if bool::from(s.is_high()) {
            found = true;
            let mut changed = ct;
            changed[66..98].copy_from_slice(&(-s).to_bytes());
            assert!(verify(&changed, &i.signer, &i.encryption, &i.message).is_err());
            break;
        }
    }
    assert!(found, "synthetic samples must exercise high encrypted s");
}

#[test]
fn sampler_full_schedule_keeps_the_first_valid_candidate() {
    for first in [0, 1, 17, 1023] {
        let expected = Scalar::from(19u32);
        let later = Scalar::from(23u32);
        let mut calls = 0;
        let selected = sample(|bytes| {
            if calls == first {
                bytes.copy_from_slice(&expected.to_bytes());
            } else if calls > first {
                bytes.copy_from_slice(&later.to_bytes());
            } else {
                bytes.fill(if calls % 2 == 0 { 0 } else { 255 });
            }
            calls += 1;
        })
        .unwrap();
        assert!(bool::from(selected.ct_eq(&expected)));
        assert_eq!(calls, 1024);
        assert_eq!(calls - (first + 1), 1023 - first);
    }
}

#[test]
fn sampler_rejects_an_entire_noncanonical_candidate_budget() {
    let mut calls = 0;
    assert!(sample(|bytes| {
        calls += 1;
        bytes.fill(255);
    })
    .is_err());
    assert_eq!(calls, 1024);
}

#[test]
fn sampler_does_not_mask_a_candidate_source_unwind() {
    for failure_at in [0, 5] {
        let mut calls = 0;
        let failed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            sample(|bytes| {
                let index = calls;
                calls += 1;
                assert!(index != failure_at, "synthetic candidate source failure");
                bytes.copy_from_slice(&Scalar::from(19u32).to_bytes());
            })
        }));
        assert!(failed.is_err());
        assert_eq!(calls, failure_at + 1);
    }
}
