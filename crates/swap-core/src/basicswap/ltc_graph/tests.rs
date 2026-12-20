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

#[test]
fn legacy_litecoin_graph_bytes_and_bip143_stay_exact() {
    let terms = public_terms();
    let lock = lock(&terms);
    let graph = Graph::build(&lock, &terms).unwrap();
    assert_eq!(terms.asset(), UtxoAsset::Litecoin);
    assert_eq!(graph.asset(), UtxoAsset::Litecoin);
    assert_eq!(
        hex::encode(graph.digest(&lock, &terms).unwrap()),
        "7f984f903d34e0e4b03a31207a6f072ef8f6b55b58ec8db03b483985e65121a8"
    );
    let expected_hashes = [
        "b777aedbf376434350fe2fd9c53c26810c6d3198de5240b5615db0c5c5caa9e2",
        "c15762346c1c263a4a29fc83916d9902eef261259c5d53537fb504b7bf27648e",
        "79525f390e5ce59fc352415a1e0a320ea1a9c10117cd62c98be5fdf11cd2b611",
        "c5909ee292b4bd93942dcc48963f5e7817f434909f8075c8a1eafba4094410c7",
    ];
    for (actual, expected) in graph
        .sighashes(&lock, &terms)
        .unwrap()
        .iter()
        .zip(expected_hashes)
    {
        assert_eq!(hex::encode(actual), expected);
    }
    let expected_transactions = [
        "0200000001b1320431741aae14d9bf0528676f5a53f0a043b1fb9fa77af81a12da4d2aa68801000000000f00400001e895980000000000220020d5c270c2a52e8368756e8ae7d2326c239eb9bdeb4bdf887ce08a0a465fb8fab000000000",
        "020000000194a07da7b28f2fa79202826b516a59fc94b7a3187308f305b07a2b288c15dcfc000000000001000000015095980000000000160014030303030303030303030303030303030303030300000000",
        "020000000194a07da7b28f2fa79202826b516a59fc94b7a3187308f305b07a2b288c15dcfc00000000000f004000016395980000000000160014040404040404040404040404040404040404040400000000",
        "0200000001b1320431741aae14d9bf0528676f5a53f0a043b1fb9fa77af81a12da4d2aa68801000000000000000001dc95980000000000160014040404040404040404040404040404040404040400000000",
    ];
    for (actual, expected) in [
        &graph.refund,
        &graph.refund_spend,
        &graph.swipe,
        &graph.claim,
    ]
    .into_iter()
    .zip(expected_transactions)
    {
        assert_eq!(hex::encode(serialize(actual)), expected);
    }
}

fn asset_terms(asset: UtxoAsset, amount: u64) -> Result<Terms> {
    let terms = public_terms();
    Terms::new_for_asset(
        asset,
        terms.leader,
        terms.follower,
        amount,
        terms.lock1,
        terms.lock2,
        terms.fee_rate,
        terms.leader_destination,
        terms.follower_destination,
    )
}

#[test]
fn bitcoin_shares_segwit_graph_and_bip143_but_has_a_separate_asset_identity() {
    let ltc = public_terms();
    let btc = asset_terms(UtxoAsset::Bitcoin, ltc.amount).unwrap();
    let lock = lock(&btc);
    let bitcoin = Graph::build(&lock, &btc).unwrap();
    let litecoin = Graph::build(&lock, &ltc).unwrap();
    assert_eq!(btc.asset(), UtxoAsset::Bitcoin);
    assert_eq!(bitcoin.asset(), UtxoAsset::Bitcoin);
    for (a, b) in [
        &bitcoin.refund,
        &bitcoin.refund_spend,
        &bitcoin.swipe,
        &bitcoin.claim,
    ]
    .into_iter()
    .zip([
        &litecoin.refund,
        &litecoin.refund_spend,
        &litecoin.swipe,
        &litecoin.claim,
    ]) {
        assert_eq!(serialize(a), serialize(b));
    }
    assert_eq!(
        bitcoin.sighashes(&lock, &btc).unwrap(),
        litecoin.sighashes(&lock, &ltc).unwrap()
    );
    assert_ne!(
        bitcoin.digest(&lock, &btc).unwrap(),
        litecoin.digest(&lock, &ltc).unwrap()
    );
    assert!(bitcoin.validate(&lock, &ltc).is_err());
    assert!(litecoin.sighashes(&lock, &btc).is_err());
    assert!(litecoin.digest(&lock, &btc).is_err());
}

#[test]
fn bitcoin_money_bounds_apply_to_terms_decode_and_legacy_decoded_lock_outputs() {
    let maximum = UtxoAsset::Bitcoin.max_money();
    assert!(asset_terms(UtxoAsset::Bitcoin, maximum).is_ok());
    assert!(asset_terms(UtxoAsset::Bitcoin, maximum + 1).is_err());
    assert!(asset_terms(UtxoAsset::Litecoin, maximum + 1).is_ok());
    let btc = asset_terms(UtxoAsset::Bitcoin, 10_000_000).unwrap();
    let original = lock(&btc);
    assert!(SuppliedLockTransaction::decode_for_asset(
        UtxoAsset::Bitcoin,
        &serialize(original.transaction())
    )
    .is_ok());
    let mut changed = original.transaction().clone();
    changed.output[0].value = Amount::from_sat(maximum);
    let raw = serialize(&changed);
    assert!(SuppliedLockTransaction::decode_for_asset(UtxoAsset::Bitcoin, &raw).is_err());
    let legacy_decoded = SuppliedLockTransaction::decode(&raw).unwrap();
    assert!(Graph::build(&legacy_decoded, &btc).is_err());
    assert!(Graph::build(&legacy_decoded, &public_terms()).is_ok());
}

#[test]
fn bitcoin_preserves_fee_priority_and_refuses_dust_or_fee_exhaustion() {
    let mut terms = asset_terms(UtxoAsset::Bitcoin, P2WSH_DUST).unwrap();
    assert!(Graph::build(&lock(&terms), &terms).is_err());
    terms.amount = 100_000;
    terms.fee_rate = FeeRate::sat_per_kvb(10_000_000).unwrap();
    assert!(Graph::build(&lock(&terms), &terms).is_err());
    let btc = asset_terms(UtxoAsset::Bitcoin, 10_000_000).unwrap();
    let graph = Graph::build(&lock(&btc), &btc).unwrap();
    assert_eq!(
        graph.refund.output[0].value.to_sat() - graph.claim.output[0].value.to_sat(),
        CLAIM_FEE_BUFFER
    );
    assert!(graph.refund_spend.output[0].value.to_sat() >= P2WPKH_DUST);
    assert!(graph.swipe.output[0].value.to_sat() >= P2WPKH_DUST);
}

#[test]
fn new_swap_fees_match_signed_graph_and_preserve_historical_decoding() {
    assert!(FeeRate::sat_per_kvb(1).is_ok());
    assert!(FeeRate::for_new_swap(999, 101_000).is_err());
    assert!(FeeRate::for_new_swap(1_000, 101_000).is_ok());
    assert!(FeeRate::for_new_swap(10_000_000, 3_000_293).is_err());
    assert!(FeeRate::for_new_swap(10_000_000, 3_000_294).is_ok());
    for rate in [1_000, 1_013, 100_000, 6_000_000] {
        let mut terms = public_terms();
        terms.fee_rate = FeeRate::for_new_swap(rate, 10_000_000).unwrap();
        let graph = Graph::build(&lock(&terms), &terms).unwrap();
        let fee = (rate * 150).div_ceil(1_000);
        assert_eq!(graph.refund.output[0].value.to_sat(), 10_000_000 - fee);
        assert_eq!(graph.refund_spend.output[0].value.to_sat(), 10_000_000 - 2 * fee);
        assert_eq!(graph.claim.output[0].value.to_sat(), 10_000_000 - fee - 12);
    }
}
