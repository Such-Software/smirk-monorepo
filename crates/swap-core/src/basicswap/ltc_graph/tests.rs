use super::*;

fn public_terms() -> Terms {
    let leader = super::super::hex_array(
        "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
    )
    .unwrap();
    let follower = super::super::hex_array(
        "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
    )
    .unwrap();
    Terms::new(
        leader,
        follower,
        10_000_000,
        CsvDelay::seconds(7200).unwrap(),
        CsvDelay::seconds(7200).unwrap(),
        FeeRate::sat_per_kvb(1013).unwrap(),
        Destination::p2wpkh([3; 20]),
        Destination::p2wpkh([4; 20]),
    )
    .unwrap()
}
fn lock(terms: &Terms) -> SuppliedLockTransaction {
    let mut tx = child(
        OutPoint::new(bitcoin::Txid::from_byte_array([5; 32]), 1),
        0xffff_fffe,
        Amount::from_sat(1_000),
        Destination::p2wpkh([6; 20]).script(),
    );
    // Deliberately nonzero swap vout, so a presumed-zero linkage fails tests.
    tx.output.push(terms.lock_output());
    SuppliedLockTransaction::decode(&serialize(&tx)).unwrap()
}
#[test]
fn graph_preserves_order_linkage_timelocks_and_fee_priority() {
    let terms = public_terms();
    let lock = lock(&terms);
    let graph = Graph::build(&lock, &terms).unwrap();
    graph.validate(&lock, &terms).unwrap();
    assert_eq!(graph.refund.input[0].previous_output.vout, 1);
    assert_eq!(
        graph.claim.input[0].previous_output,
        graph.refund.input[0].previous_output
    );
    assert_eq!(
        graph.refund_spend.input[0].previous_output.txid,
        graph.refund.compute_txid()
    );
    assert_eq!(
        graph.swipe.input[0].previous_output,
        graph.refund_spend.input[0].previous_output
    );
    assert_eq!(graph.refund.input[0].sequence.0, terms.lock1.0);
    assert_eq!(graph.refund_spend.input[0].sequence.0, 1);
    assert_eq!(graph.swipe.input[0].sequence.0, terms.lock2.0);
    assert_eq!(graph.claim.input[0].sequence.0, 0);
    assert_eq!(
        graph.refund.output[0].value.to_sat() - graph.claim.output[0].value.to_sat(),
        CLAIM_FEE_BUFFER
    );
    let hashes = graph.sighashes(&lock, &terms).unwrap();
    assert_ne!(hashes[0], hashes[3]);
    assert_ne!(hashes[1], hashes[2]);
}
#[test]
fn every_child_refuses_tampered_transaction_fields() {
    let terms = public_terms();
    let lock = lock(&terms);
    let graph = Graph::build(&lock, &terms).unwrap();
    for index in 0..4 {
        for alteration in 0..12 {
            let mut changed = graph.clone();
            let tx = match index {
                0 => &mut changed.refund,
                1 => &mut changed.refund_spend,
                2 => &mut changed.swipe,
                _ => &mut changed.claim,
            };
            match alteration {
                0 => tx.version = Version::ONE,
                1 => tx.lock_time = LockTime::from_consensus(1),
                2 => tx.input[0].previous_output.vout += 1,
                3 => tx.input[0].sequence.0 ^= 1,
                4 => tx.output[0].value = Amount::from_sat(tx.output[0].value.to_sat() + 1),
                5 => tx.output[0].script_pubkey = Destination::p2wpkh([7; 20]).script(),
                6 => tx.output.push(tx.output[0].clone()),
                7 => tx.input[0].script_sig = Builder::new().push_int(1).into_script(),
                8 => tx.input[0].witness = Witness::from_slice(&[vec![1]]),
                9 => tx.input[0].previous_output.txid = bitcoin::Txid::from_byte_array([99; 32]),
                10 => tx.input.push(tx.input[0].clone()),
                _ => tx.input.clear(),
            }
            assert!(changed.validate(&lock, &terms).is_err());
            assert!(changed.sighashes(&lock, &terms).is_err());
        }
    }
}
#[test]
fn supplied_lock_is_structural_and_refuses_ambiguous_inputs_outputs_and_encoding() {
    let terms = public_terms();
    let lock = lock(&terms);
    let mut trailing = serialize(lock.transaction());
    trailing.push(0);
    assert!(SuppliedLockTransaction::decode(&trailing).is_err());
    for alteration in 0..7 {
        let mut tx = lock.transaction().clone();
        match alteration {
            0 => tx.input[0].previous_output = OutPoint::null(),
            1 => tx.input.push(tx.input[0].clone()),
            2 => tx.output.push(terms.lock_output()),
            3 => tx.output[1].value = Amount::from_sat(1),
            4 => tx.output[0].value = Amount::from_sat(MAX_MONEY),
            5 => tx.input.clear(),
            _ => tx.input[0].script_sig = Builder::new().push_int(1).into_script(),
        }
        let result = SuppliedLockTransaction::decode(&serialize(&tx))
            .and_then(|supplied| Graph::build(&supplied, &terms));
        assert!(result.is_err());
    }
    // Funding witnesses are outside the public graph's validation authority.
    let mut witnessed = lock.transaction().clone();
    witnessed.input[0].witness = Witness::from_slice(&[vec![1]]);
    let supplied = SuppliedLockTransaction::decode(&serialize(&witnessed)).unwrap();
    assert_eq!(
        Graph::build(&supplied, &terms).unwrap(),
        Graph::build(&lock, &terms).unwrap()
    );
}
#[test]
fn typed_bounds_refuse_invalid_csv_keys_fees_and_dust() {
    for sequence in [0, TIME_FLAG, 1 << 31, 1 << 16, TIME_FLAG | (1 << 23) | 1] {
        assert!(CsvDelay::from_sequence(sequence).is_err());
    }
    assert_eq!(CsvDelay::seconds(513).unwrap().sequence(), TIME_FLAG | 2);
    assert!(CsvDelay::seconds(u32::MAX).is_err());
    assert!(FeeRate::sat_per_kvb(0).is_err());
    assert!(FeeRate::sat_per_kvb(u64::MAX).is_err());
    let mut terms = public_terms();
    terms.amount = P2WSH_DUST;
    assert!(Graph::build(&lock(&terms), &terms).is_err());
    terms.amount = 10_000_000;
    terms.fee_rate = FeeRate::sat_per_kvb(10_000_000).unwrap();
    terms.amount = 100_000;
    assert!(Graph::build(&lock(&terms), &terms).is_err());
    let t = public_terms();
    assert!(Terms::new(
        t.leader,
        t.leader,
        t.amount,
        t.lock1,
        t.lock2,
        t.fee_rate,
        t.leader_destination,
        t.follower_destination
    )
    .is_err());
    assert!(Terms::new(
        [0; 33],
        t.follower,
        t.amount,
        t.lock1,
        t.lock2,
        t.fee_rate,
        t.leader_destination,
        t.follower_destination
    )
    .is_err());
    assert!(Terms::new(
        t.leader,
        t.follower,
        t.amount,
        CsvDelay::blocks(1).unwrap(),
        t.lock2,
        t.fee_rate,
        t.leader_destination,
        t.follower_destination
    )
    .is_err());
}

#[test]
fn negotiated_context_is_bound_and_csv_conversion_has_canonical_boundaries() {
    assert!(CsvDelay::seconds(0).is_err());
    assert_eq!(
        CsvDelay::seconds(65535 * 512).unwrap().sequence(),
        TIME_FLAG | 65535
    );
    assert!(CsvDelay::seconds(65535 * 512 + 1).is_err());
    let terms = public_terms();
    let lock = lock(&terms);
    let graph = Graph::build(&lock, &terms).unwrap();
    for mutation in 0..9 {
        let mut changed = terms.clone();
        match mutation {
            0 => std::mem::swap(&mut changed.leader, &mut changed.follower),
            1 => changed.amount += 1,
            2 => changed.lock2 = CsvDelay::seconds(9000).unwrap(),
            3 => changed.leader_destination = Destination::p2wpkh([22; 20]),
            4 => changed.follower_destination = Destination::p2wpkh([23; 20]),
            5 => changed.fee_rate = FeeRate::sat_per_kvb(2000).unwrap(),
            6 => changed.lock1 = CsvDelay::seconds(9000).unwrap(),
            7 => changed.leader[0] ^= 1,
            _ => changed.follower[0] ^= 1,
        }
        assert!(graph.validate(&lock, &changed).is_err());
    }
}
