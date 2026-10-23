use super::*;
use curve25519_dalek::constants::{ED25519_BASEPOINT_POINT, EIGHT_TORSION};
const ORDER_Q: &str = "fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141";
const ORDER_E: &str = "1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3ed";
fn dec(mut x: [u8; 32]) -> [u8; 32] {
    for b in x.iter_mut().rev() {
        let (v, carry) = b.overflowing_sub(1);
        *b = v;
        if !carry {
            break;
        }
    }
    x
}
fn c_array(source: &str, name: &str) -> Vec<u8> {
    let text = source
        .split(name)
        .nth(1)
        .unwrap()
        .split("};")
        .next()
        .unwrap();
    text.split("0x")
        .skip(1)
        .map(|s| u8::from_str_radix(&s[..2], 16).unwrap())
        .collect()
}
#[test]
fn dleag_generators_match_pinned_c_affine_and_edwards_constants() {
    let source =
        include_str!("../../../vendor/basicswap-secp256k1/src/modules/generator/main_impl.h");
    let ed = include_str!("../../../vendor/basicswap-secp256k1/src/modules/ed25519/main_impl.h");
    let generators = generators().unwrap();
    for (name, p, sec1, generator) in [
        (
            "secp256k1_generator_const_g =",
            generators.g,
            G,
            G_GENERATOR,
        ),
        (
            "secp256k1_generator_const_h =",
            generators.hg,
            HG,
            HG_GENERATOR,
        ),
    ] {
        let xy = c_array(source, name);
        assert_eq!(&p.to_affine().to_encoded_point(false).as_bytes()[1..], xy);
        assert_eq!(secp_encode(&p).0, hex_array::<33>(sec1).unwrap());
        let encoded = hex_array::<33>(generator).unwrap();
        assert_eq!(&encoded[1..], &xy[..32]);
        assert!([0x0a, 0x0b].contains(&encoded[0]));
        assert_ne!(encoded[0], secp_encode(&p).0[0]);
    }
    assert_eq!(
        ed_encode(&generators.b).as_slice(),
        c_array(ed, "ed25519_gen[32] =")
    );
    assert_eq!(
        ed_encode(&generators.hb).as_slice(),
        c_array(ed, "ed25519_gen2[32] =")
    );
    assert_eq!(generators.g, ProjectivePoint::GENERATOR);
    assert_eq!(generators.b, ED25519_BASEPOINT_POINT);
    assert_eq!(
        hex_array::<32>(ORDER_E).unwrap().as_slice(),
        c_array(ed, "ed25519_sc_group_order_be[32] =")
    );
}
#[test]
fn dleag_point_decoding_and_hidden_identity_serialization_are_distinct() {
    let (dummy, valid) = secp_encode(&ProjectivePoint::IDENTITY);
    assert!(!bool::from(valid));
    assert_eq!(dummy, hex_array::<33>(G).unwrap());
    assert!(!bool::from(secp_encode(&ProjectivePoint::IDENTITY).1));
    assert!(secp_public(&[0; 33]).is_err());
    for p in EIGHT_TORSION {
        assert!(ed_public(&p.compress().to_bytes()).is_err());
    }
    assert!(ed_public(&[255; 32]).is_err());
    let g = generators().unwrap();
    assert!(bool::from(secp_encode(&g.hg).1));
    assert!(ed_public(&ed_encode(&g.hb)).is_ok());
}
#[test]
fn dleag_scalar_ranges_preserve_stock_response_floor_and_unclamped_share() {
    let q = hex_array(ORDER_Q).unwrap();
    let e = hex_array(ORDER_E).unwrap();
    assert!(!bool::from(q_response(&[0; 32]).found));
    assert!(bool::from(q_response(&dec(q)).found));
    assert!(!bool::from(q_response(&q).found));
    assert!(bool::from(ed_candidate(&[0; 32]).found));
    assert!(bool::from(ed_candidate(&dec(e)).found));
    assert!(!bool::from(ed_candidate(&e).found));
    let mut floor = [0; 32];
    floor[29] = 1;
    assert!(!bool::from(ed_response(&dec(floor)).found));
    assert!(bool::from(ed_response(&floor).found));
    assert!(!bool::from(share_range(&dec(floor))));
    assert!(bool::from(share_range(&floor)));
    let mut upper = [0; 32];
    upper[0] = 0x10;
    assert!(bool::from(share_range(&dec(upper))));
    assert!(!bool::from(share_range(&upper)));
    assert!(!bool::from(share_range(&dec(e))));
    assert_eq!(ed_be(&ed_response(&floor).value), floor);
    let mut le = floor;
    le.reverse();
    assert_eq!(ed_signature_le(&ed_response(&floor).value), le);
}
#[test]
fn dleag_wide_reductions_match_independent_public_integer_vectors() {
    let cases = [
        (
            [255; 64],
            "9d671cd581c69bc5e697f5e45bcd07c6741496c20e7cf878896cf21467d7d13f",
            "0399411b7c309a3dceec73d217f5be65d00e1ba768859347a40611e3449c0f00",
        ),
        (
            std::array::from_fn(|i| u8::try_from(i).unwrap()),
            "76730d0e2c1f94d0a845c9e5f7ee405eefef04abf8e3ce754279c7d6b07c7885",
            "0b70c9bbef3e09049a6e109fa2776446f6db2cb3f1566db88c0ce540df7ae673",
        ),
    ];
    for (bytes, q, e) in cases {
        assert_eq!(q_be(&q_wide(&bytes)), hex_array::<32>(q).unwrap());
        assert_eq!(ed_be(&ed_wide(&bytes)), hex_array::<32>(e).unwrap());
    }
}
#[test]
fn dleag_fixed_mapping_agrees_with_source_equivalent_early_return_reference() {
    let q: [u8; 32] = hex_array(ORDER_Q).unwrap();
    let e = hex_array(ORDER_E).unwrap();
    let mut one = [0; 32];
    one[31] = 1;
    let mut cases = vec![[0; 32], one, dec(q), q, dec(e), e, [255; 32]];
    cases.extend((0u32..32).map(|i| <[u8; 32]>::from(Sha256::digest(i.to_be_bytes()))));
    for digest in cases {
        let (actual_q, actual_e) = map_pair(&digest);
        // Independent byte/integer-order acceptance, no production scalar helper.
        let mut u = digest;
        let expected_q = (0..1000)
            .find_map(|_| {
                if u != [0; 32] && u < q {
                    Some(u)
                } else {
                    u = hash32(&u);
                    None
                }
            })
            .unwrap();
        let mut u = digest;
        let expected_e = (0..1000)
            .find_map(|_| {
                u[0] &= 0x1f;
                if u < e {
                    Some(u)
                } else {
                    u = hash32(&u);
                    None
                }
            })
            .unwrap();
        assert!(bool::from(actual_q.found & actual_e.found));
        assert_eq!(q_be(&actual_q.value), expected_q);
        assert_eq!(ed_be(&actual_e.value), expected_e);
    }
    let mut masked = [255; 32];
    masked[0] = 0x1f;
    assert_ne!(hash32(&masked), hash32(&[255; 32]));
    let actual = map_pair(&[255; 32]).1;
    let from_masked_hash = map_pair(&hash32(&masked)).1;
    assert!(bool::from(actual.value.ct_eq(&from_masked_hash.value)));
}
#[test]
fn dleag_mapping_runs_all_rounds_at_first_last_and_no_acceptance() {
    for position in [Some(0), Some(1), Some(999), None] {
        let mut one = [0; 32];
        one[31] = 1;
        let initial = if position == Some(0) { one } else { [0; 32] };
        let mut calls = 0;
        let q = map_q_with(&initial, |_| {
            calls += 1;
            if Some(calls) == position {
                one
            } else {
                [0; 32]
            }
        });
        assert_eq!(calls, 1000);
        assert_eq!(bool::from(q.found), position.is_some());
        assert!(bool::from(q.value.ct_eq(&if position.is_some() {
            Scalar::ONE
        } else {
            Scalar::ZERO
        })));
        let initial = if position == Some(0) {
            [0; 32]
        } else {
            [255; 32]
        };
        let mut calls = 0;
        let e = map_ed_with(&initial, |u| {
            assert!(u[0] <= 0x1f);
            calls += 1;
            if Some(calls) == position {
                [0; 32]
            } else {
                [255; 32]
            }
        });
        assert_eq!(calls, 1000);
        assert_eq!(bool::from(e.found), position.is_some());
        assert!(bool::from(e.value.ct_eq(&EdScalar::ZERO)));
    }
}
#[test]
fn dleag_mapping_retains_first_candidate_even_if_later_candidates_differ() {
    let mut one = [0; 32];
    one[31] = 1;
    let mut two = one;
    two[31] = 2;
    let q = map_q_with(&one, |_| two);
    let e = map_ed_with(&one, |_| two);
    assert_eq!(q_be(&q.value), one);
    assert_eq!(ed_be(&e.value), one);
}
#[test]
fn dleag_wire_offsets_and_interleaved_transcript_are_not_interchangeable() {
    let ranges = [
        P,
        Q,
        ECDSA,
        ED_SIGNATURE,
        CG,
        CB,
        J_HASH,
        K_HASH,
        A0,
        A1,
        B0,
        B1,
    ];
    assert_eq!(ranges[0].start, 0);
    assert_eq!(ranges.last().unwrap().end, PROOF_LEN);
    for pair in ranges.windows(2) {
        assert_eq!(pair[0].end, pair[1].start);
    }
    assert_eq!(CG.len(), RINGS * 33);
    assert_eq!(CB.len(), RINGS * 32);
    for r in [A0, A1, B0, B1] {
        assert_eq!(r.len(), RINGS * 32);
    }
    let cg: [[u8; 33]; RINGS] = std::array::from_fn(|i| [u8::try_from(i).unwrap(); 33]);
    let cb: [[u8; 32]; RINGS] = std::array::from_fn(|i| [u8::try_from(i + 1).unwrap(); 32]);
    let p = [1; 33];
    let q = [2; 32];
    let mut bytes = Vec::from(p);
    bytes.extend(q);
    for i in 0..RINGS {
        bytes.extend(cg[i]);
        bytes.extend(cb[i]);
    }
    assert_eq!(
        transcript(&p, &q, &cg, &cb),
        <[u8; 32]>::from(Sha256::digest(&bytes))
    );
    let mut grouped = Vec::from(p);
    grouped.extend(q);
    grouped.extend(cg.concat());
    grouped.extend(cb.concat());
    assert_ne!(Sha256::digest(bytes), Sha256::digest(grouped));
    let t = [3; 32];
    let j = [4; 33];
    let k = [5; 32];
    let mut preimage = Vec::from(t);
    preimage.extend(j);
    preimage.extend(k);
    preimage.extend(251u32.to_be_bytes());
    preimage.extend(1u32.to_be_bytes());
    assert_eq!(
        ring_hash(&t, &j, &k, 251, 1).unwrap(),
        <[u8; 32]>::from(Sha256::digest(preimage))
    );
    assert!(ring_hash(&t, &[0; 31], &k, 0, 0).is_err());
    assert!(ring_hash(&t, &j, &k, 252, 0).is_err());
    assert!(ring_hash(&t, &j, &k, 0, 2).is_err());
}
