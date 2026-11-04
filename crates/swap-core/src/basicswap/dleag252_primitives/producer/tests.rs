use super::*;
#[test]
fn dleag_synthetic_first_complete_proof_verifies_without_witness_export() {
    let mut entropy = Zeroizing::new([0; 32]);
    use rand_core::RngCore;
    rand_core::OsRng.fill_bytes(entropy.as_mut());
    let w = Workspace::new().unwrap();
    let g = generators().unwrap();
    let i = fixture::input(&entropy, 0, 0).unwrap();
    let result = produce(w, i, &g);
    assert!(
        result.is_ok(),
        "complete synthetic proof must pass fixed public verifier"
    );
    let proof = result.unwrap();
    assert_eq!(proof.bytes.len(), PROOF_LEN);
    assert_eq!(proof.metrics.mapping_pairs, 756);
    assert!(proof.metrics.workspace_bytes <= HEAP_LIMIT);
}

fn attempt(scenario: u8, fault: Option<Fault>) -> Attempt {
    let w = Workspace::new().unwrap();
    let mut input = fixture::input(&[42; 32], scenario, 0).unwrap();
    input.fault = fault;
    let result = compute(w, input, &generators().unwrap());
    // Three full pairs per ring, each parent mapping executes 1000 rounds.
    assert_eq!(result.workspace.metrics.mapping_pairs, RINGS * 3);
    assert_eq!(
        result.workspace.metrics.expansions,
        2 + 2 * (RINGS - 1) + RINGS * 10
    );
    result
}
fn complete(scenario: u8, context: u8) -> ComputedProof {
    let w = Workspace::new().unwrap();
    produce(
        w,
        fixture::input(&[42; 32], scenario, context).unwrap(),
        &generators().unwrap(),
    )
    .unwrap()
}
#[test]
fn dleag_synthetic_selected_and_shared_faults_finish_full_schedule() {
    for fault in [
        Fault::QLane(1),
        Fault::ELane(2),
        Fault::QLane(3),
        Fault::ELane(4),
        Fault::QLane(9),
        Fault::ELane(10),
        Fault::SignatureR,
        Fault::SignatureS,
        Fault::RealQResponse,
        Fault::RealEResponse,
        Fault::LastBlind,
        Fault::Commitment,
        Fault::Map(RINGS),
    ] {
        for scenario in [1, 2] {
            assert!(!bool::from(attempt(scenario, Some(fault)).valid));
        }
    }
}
#[test]
fn dleag_synthetic_counterfactual_faults_mask_only_unselected_path() {
    for (fault, valid_scenario) in [
        (Fault::Map(0), 2),
        (Fault::FirstEndpoint, 2),
        (Fault::Map(RINGS + 1), 1),
        (Fault::SecondEndpoint, 1),
        (Fault::QLane(5), 1),
        (Fault::ELane(6), 1),
        (Fault::QLane(7), 2),
        (Fault::ELane(8), 2),
    ] {
        let baseline = attempt(valid_scenario, None);
        let changed = attempt(valid_scenario, Some(fault));
        assert!(bool::from(changed.valid));
        assert!(baseline.workspace.proof.as_slice() == changed.workspace.proof.as_slice());
        assert!(!bool::from(
            attempt(if valid_scenario == 1 { 2 } else { 1 }, Some(fault)).valid
        ));
    }
}
#[test]
fn dleag_synthetic_public_witness_families_and_contexts_verify() {
    for scenario in 0..5 {
        for context in 0..4 {
            let proof = complete(scenario, context);
            assert!(verify_dleag(&proof.bytes, &proof.bytes[P], &proof.bytes[Q]).is_ok());
        }
    }
}
#[test]
fn dleag_synthetic_weighted_masks_and_public_commitments_sum_to_share() {
    let g = generators().unwrap();
    for scenario in 1..5 {
        let a = attempt(scenario, None);
        let w = &a.workspace;
        let mut qweight = Scalar::ONE;
        let mut eweight = EdScalar::ONE;
        let mut qr = Zeroizing::new(Scalar::ZERO);
        let mut es = Zeroizing::new(EdScalar::ZERO);
        let mut qp = ProjectivePoint::IDENTITY;
        let mut ep = EdwardsPoint::default();
        for i in 0..RINGS {
            *qr += qweight * w.r[i];
            *es += eweight * w.s[i];
            qp += w.cg[i] * qweight;
            ep += w.cb[i] * eweight;
            qweight += qweight;
            eweight += eweight;
        }
        assert!(bool::from(qr.is_zero() & es.ct_eq(&EdScalar::ZERO)));
        assert!(bool::from(qp.ct_eq(&(g.g * *a.input.share.secp))));
        assert!(bool::from(ep.ct_eq(&(g.b * *a.input.share.ed))));
    }
}
#[test]
fn dleag_synthetic_reproducibility_and_context_separation() {
    let first = complete(0, 0);
    let second = complete(0, 0);
    assert!(first.bytes.as_slice() == second.bytes.as_slice());
    for context in 1..4 {
        assert!(first.bytes.as_slice() != complete(0, context).bytes.as_slice());
    }
    let mut metrics = Metrics::default();
    let input = fixture::input(&[42; 32], 0, 0).unwrap();
    let value = expanded(&input, 1, 0, &mut metrics);
    for label in 2..=10 {
        assert!(value.as_slice() != expanded(&input, label, 0, &mut metrics).as_slice());
    }
    assert!(value.as_slice() != expanded(&input, 1, 1, &mut metrics).as_slice());
}
#[test]
fn dleag_synthetic_public_wire_mutations_are_refused() {
    let proof = complete(0, 0);
    let check = |bytes: &[u8]| verify_dleag(bytes, &proof.bytes[P], &proof.bytes[Q]).is_err();
    assert!(check(&proof.bytes[..PROOF_LEN - 1]));
    let mut longer = proof.bytes.to_vec();
    longer.push(0);
    assert!(check(&longer));
    for range in [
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
    ] {
        let mut changed = proof.bytes.to_vec();
        changed[range.start] ^= 1;
        assert!(check(&changed));
    }
    for range in [A0, A1, B0, B1] {
        let mut changed = proof.bytes.to_vec();
        changed[range.start..range.start + 32].fill(0);
        assert!(check(&changed));
        changed[range.start..range.start + 32].fill(255);
        assert!(check(&changed));
    }
    // The C Edwards-response floor excludes 65535, not merely noncanonical scalars.
    let mut changed = proof.bytes.to_vec();
    changed[B0.start..B0.start + 32].fill(0);
    changed[B0.start + 30..B0.start + 32].fill(255);
    assert!(check(&changed));
}

#[test]
fn dleag_synthetic_each_ring_closes_on_its_real_nonce() {
    let g = generators().unwrap();
    for scenario in [3, 4] {
        let a = attempt(scenario, None);
        let w = &a.workspace;
        let mut t = Sha256::new();
        t.update(&w.proof[P]);
        t.update(&w.proof[Q]);
        for i in 0..RINGS {
            t.update(&w.proof[CG.start + 33 * i..CG.start + 33 * (i + 1)]);
            t.update(&w.proof[CB.start + 32 * i..CB.start + 32 * (i + 1)]);
        }
        let t: [u8; 32] = t.finalize().into();
        let mut jhash = Sha256::new();
        let mut khash = Sha256::new();
        let mut metrics = Metrics::default();
        for i in 0..RINGS {
            let read = |start: usize| {
                <&[u8; 32]>::try_from(&w.proof[start + i * 32..start + (i + 1) * 32]).unwrap()
            };
            let a0 = q_response(read(A0.start));
            let a1 = q_response(read(A1.start));
            let b0 = ed_response(read(B0.start));
            let b1 = ed_response(read(B1.start));
            let (e0, f0) = map_pair(
                &ring_hash(
                    &t,
                    &w.proof[J_HASH],
                    w.proof[K_HASH].try_into().unwrap(),
                    u32::try_from(i).unwrap(),
                    0,
                )
                .unwrap(),
            );
            let j0 = g.hg * *a0.value - w.cg[i] * *e0.value;
            let k0 = g.hb * *b0.value - w.cb[i] * *f0.value;
            let (e1, f1) = map_pair(
                &ring_hash(
                    &t,
                    &secp_encode(&j0).0,
                    &ed_encode(&k0),
                    u32::try_from(i).unwrap(),
                    1,
                )
                .unwrap(),
            );
            let j1 = g.hg * *a1.value - (w.cg[i] - g.g) * *e1.value;
            let k1 = g.hb * *b1.value - (w.cb[i] - g.b) * *f1.value;
            let j = q_lane(&a.input, 3, i, &mut metrics);
            let k = e_lane(&a.input, 4, i, &mut metrics);
            // Test-only known-witness comparison, never a production declassification.
            let xi = bit(&a.input, i);
            assert!(bool::from(
                ProjectivePoint::conditional_select(&j0, &j1, xi).ct_eq(&(g.hg * *j))
            ));
            assert!(bool::from(
                EdwardsPoint::conditional_select(&k0, &k1, xi).ct_eq(&(g.hb * *k))
            ));
            jhash.update(secp_encode(&j1).0);
            khash.update(ed_encode(&k1));
        }
        assert!(jhash.finalize()[..] == w.proof[J_HASH]);
        assert!(khash.finalize()[..] == w.proof[K_HASH]);
    }
}
#[test]
fn dleag_synthetic_signatures_cover_both_low_s_branches_and_custom_ed_equation() {
    let g = generators().unwrap();
    let mut seen_low = false;
    let mut seen_high = false;
    for sample in 0..32 {
        let w = Workspace::new().unwrap(); // Allocate before synthetic inputs.
        let input = fixture::input(&[sample; 32], 0, 0).unwrap();
        let p = secp_encode(&(g.g * *input.share.secp)).0;
        let q = ed_encode(&(g.b * *input.share.ed));
        let mut proof = w.proof;
        proof[P].copy_from_slice(&p);
        proof[Q].copy_from_slice(&q);
        let mut metrics = Metrics::default();
        assert!(bool::from(signature_bytes(
            &input,
            &g,
            &mut proof,
            &mut metrics
        )));
        let k = q_lane(&input, 9, 0, &mut metrics);
        let r = q_response(proof[65..97].try_into().unwrap());
        let m: [u8; 32] = Sha256::digest(b"dleag message").into();
        let scalar_m = <Scalar as Reduce<k256::FieldBytes>>::reduce(&m.into());
        let original =
            Zeroizing::new(k.invert().unwrap() * (scalar_m + *r.value * *input.share.secp));
        if bool::from(original.is_high()) {
            seen_high = true;
        } else {
            seen_low = true;
        }
        let sig = k256::ecdsa::Signature::from_slice(&proof[ECDSA]).unwrap();
        use k256::ecdsa::signature::hazmat::PrehashVerifier;
        assert!(k256::ecdsa::VerifyingKey::from_sec1_bytes(&p)
            .unwrap()
            .verify_prehash(&m, &sig)
            .is_ok());
        let er = CompressedEdwardsY(proof[129..161].try_into().unwrap())
            .decompress()
            .unwrap();
        let response = EdScalar::from_canonical_bytes(proof[161..193].try_into().unwrap()).unwrap();
        let mut h = Sha512::new();
        h.update(&proof[129..161]);
        h.update(q);
        h.update(m);
        let challenge = EdScalar::from_bytes_mod_order_wide(&h.finalize().into());
        assert!(bool::from(
            (g.b * response).ct_eq(&(er + g.b * *input.share.ed * challenge))
        ));
    }
    assert!(seen_low && seen_high);
}

#[test]
fn dleag_synthetic_prf_matches_independent_hmac_input_encoding() {
    let input = fixture::input(&[42; 32], 0, 0).unwrap();
    let mut metrics = Metrics::default();
    for (label, index) in [
        (1, 0),
        (2, 250),
        (3, 251),
        (4, 251),
        (5, 0),
        (6, 0),
        (7, 0),
        (8, 0),
        (9, 0),
        (10, 0),
    ] {
        let mut ipad = Zeroizing::new([0x36u8; 128]);
        let mut opad = Zeroizing::new([0x5cu8; 128]);
        for n in 0..32 {
            ipad[n] ^= input.seed[n];
            opad[n] ^= input.seed[n];
        }
        let mut inner = Sha512::new();
        inner.update(ipad.as_ref());
        inner.update(b"Smirk/DLEAG252/expand/v1\0");
        inner.update(input.context);
        inner.update([label]);
        inner.update(u32::try_from(index).unwrap().to_be_bytes());
        let inner_digest = Zeroizing::new(<[u8; 64]>::from(inner.finalize()));
        let mut outer = Sha512::new();
        outer.update(opad.as_ref());
        outer.update(inner_digest.as_slice());
        let expected = Zeroizing::new(<[u8; 64]>::from(outer.finalize()));
        assert!(expected.as_slice() == expanded(&input, label, index, &mut metrics).as_slice());
    }
}
