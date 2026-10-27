//! Synthetic source evidence through the genuine original native owner chain.
use super::*;
use bitcoin::{consensus::serialize, hashes::Hash};
use serde_json::{json, Value};

fn source(graph: &follower_funding::FixtureGraph, tip: u64, tip_mtp: Option<u32>) -> Value {
    use bitcoin::{block, BlockHash, CompactTarget, TxMerkleNode};
    assert!((100..=2000).contains(&tip));
    let mut all = Vec::new();
    let mut previous = BlockHash::all_zeros();
    for height in 0..=tip {
        let time = if height >= tip - 10 {
            tip_mtp.map_or(10000 + height * 150, |m| {
                (i64::from(m) + (height as i64 - (tip - 5) as i64) * 150) as u64
            })
        } else {
            10000 + height * 150
        };
        let h = block::Header {
            version: block::Version::ONE,
            prev_blockhash: previous,
            merkle_root: TxMerkleNode::from_byte_array(if height == 100 {
                graph.lock.compute_txid().to_byte_array()
            } else {
                [0; 32]
            }),
            time: u32::try_from(time).unwrap(),
            bits: CompactTarget::from_consensus(0x1e0ffff0),
            nonce: 0,
        };
        previous = h.block_hash();
        all.push(h);
    }
    let batch = |last: u64| {
        (last - 10..=last)
            .map(|h| json!({"height":h.to_string(),"hex":hex::encode(serialize(&all[h as usize]))}))
            .collect::<Vec<_>>()
    };
    let outpoint = graph.claim.input[0].previous_output;
    let refund_outpoint = graph.refund_spend.input[0].previous_output;
    json!({"schema_version":1,"source_id":hex::encode(hash(b"synthetic-selected-Fulcrum-source")),
        "tip":{"height":tip.to_string(),"hash":previous.to_string(),"headers":batch(tip)},"prior_anchor":null,
        "lock":{"transaction":graph.lock.compute_txid().to_string(),"raw":hex::encode(serialize(&graph.lock)),
            "inclusion":{"height":"100","header":hex::encode(serialize(&all[100])),"block_hash":all[100].block_hash().to_string(),"position":"0","merkle":[]},"birth_previous_headers":batch(99)},
        "refund":null,"claim":null,"unspent":{
            "lock":{"script_pubkey":hex::encode(graph.lock.output[outpoint.vout as usize].script_pubkey.as_bytes()),
                "rows":[{"transaction":graph.lock.compute_txid().to_string(),"index":outpoint.vout.to_string(),"value":graph.lock.output[outpoint.vout as usize].value.to_sat().to_string(),"height":"100"}]},
            "refund":{"script_pubkey":hex::encode(graph.refund.output[refund_outpoint.vout as usize].script_pubkey.as_bytes()),"rows":[]}}})
}
fn with_lock(
    graph: &follower_funding::FixtureGraph,
    lock: bitcoin::Transaction,
) -> follower_funding::FixtureGraph {
    follower_funding::FixtureGraph {
        lock,
        refund: graph.refund.clone(),
        refund_spend: graph.refund_spend.clone(),
        claim: graph.claim.clone(),
        joint_spend: graph.joint_spend,
        joint_view: graph.joint_view,
    }
}
fn unchanged_refusal(setup: &Setup, raw: &str) {
    let record = setup.protocol.borrow().record.clone();
    let writes = setup.protocol.borrow().writes.len();
    let draws = setup.draws.get();
    assert!(advance(
        &setup.protocol,
        setup.owner.retain_ltc_lock_evidence_once(raw)
    )
    .is_err());
    assert!(setup.protocol.borrow().record == record);
    assert_eq!(setup.protocol.borrow().writes.len(), writes);
    assert_eq!(setup.draws.get(), draws);
}
pub(super) fn exercise(setup: &Setup, release: &[u8], mode: u8) {
    let graph = setup.owner.test_ltc_graph();
    let request = setup.owner.ltc_lock_evidence_request().unwrap();
    assert_eq!(request["lock_txid"], graph.lock.compute_txid().to_string());
    assert_eq!(
        request["refund_txid"],
        graph.refund.compute_txid().to_string()
    );
    assert_eq!(
        request["claim_txid"],
        graph.claim.compute_txid().to_string()
    );
    let mut witnessed = graph.lock.clone();
    // Synthetic inclusion bytes exercise witness stripping, not script validity.
    witnessed.input[0].witness = bitcoin::Witness::from_slice(&[&[1u8; 71][..]]);
    let valid = source(&with_lock(&graph, witnessed), 105, None);
    let raw = valid.to_string();
    if mode == 50 {
        advance(&setup.protocol, setup.owner.prepare_claim(release)).unwrap();
        unchanged_refusal(setup, &raw);
        return;
    }
    if (52..=55).contains(&mode) {terminal_counterexample(setup,&raw,mode);return;}
    if mode != 40 {
        lifecycle(setup, &raw, mode);
        return;
    }
    for variant in 0..27 {
        let mut changed = valid.clone();
        match variant {
            0 => changed["lock"] = Value::Null,
            1 => changed["source_id"] = hex::encode([0; 32]).into(),
            2 => changed = source(&graph, 104, None),
            3 => changed["lock"]["inclusion"]["position"] = "1".into(),
            4 => changed["lock"]["inclusion"]["merkle"] = json!([hex::encode([1; 32])]),
            5 => changed["tip"]["headers"][1]["height"] = "999".into(),
            6 => changed["lock"]["birth_previous_headers"][0]["hex"] = hex::encode([0; 80]).into(),
            7 => changed["unspent"]["lock"]["rows"] = json!([]),
            8 => changed["unspent"]["lock"]["rows"][0]["value"] = "1".into(),
            9 => changed["unspent"]["lock"]["script_pubkey"] = "00".into(),
            10 => changed["refund"] = valid["lock"].clone(),
            11 => changed["claim"] = valid["lock"].clone(),
            12 => {
                changed["unspent"]["refund"]["rows"] = json!([{"transaction":graph.refund.compute_txid().to_string(),"index":graph.refund_spend.input[0].previous_output.vout.to_string(),"value":graph.refund.output[graph.refund_spend.input[0].previous_output.vout as usize].value.to_sat().to_string(),"height":"100"}])
            }
            13 => {
                changed["prior_anchor"] =
                    json!({"height":"100","hash":hex::encode([1;32]),"hex":hex::encode([0;80])})
            }
            14..=18 => {
                let mut lock = graph.lock.clone();
                match variant {
                    14 => lock.output[0].value = bitcoin::Amount::from_sat(1),
                    15 => lock.input[0].previous_output.vout += 1,
                    16 => lock.output[0].script_pubkey = bitcoin::ScriptBuf::new(),
                    17 => lock.input[0].script_sig = bitcoin::ScriptBuf::from_bytes(vec![1]),
                    _ => lock.lock_time = bitcoin::absolute::LockTime::from_consensus(1),
                };
                changed = source(&with_lock(&graph, lock), 105, None);
            }
            19 => changed["unexpected"] = true.into(),
            20 => {
                let mut altered = hex::decode(changed["lock"]["raw"].as_str().unwrap()).unwrap();
                altered.push(0);
                changed["lock"]["raw"] = hex::encode(altered).into();
            }
            21 => {
                changed["unspent"]["lock"]["rows"][0]["index"] =
                    (graph.claim.input[0].previous_output.vout + 1)
                        .to_string()
                        .into()
            }
            22 => {
                changed["unspent"]["lock"]["rows"] = json!([
                    changed["unspent"]["lock"]["rows"][0].clone(),
                    changed["unspent"]["lock"]["rows"][0].clone()
                ])
            }
            23 => changed["unspent"]["lock"]["rows"][0]["height"] = "-1".into(),
            24 => changed["lock"]["birth_previous_headers"] = json!([]),
            25 => changed["unspent"]["lock"]["rows"][0]["height"] = "101".into(),
            _ => {
                changed["lock"]["inclusion"] = Value::Null;
                changed["lock"]["birth_previous_headers"] = json!([]);
            }
        }
        unchanged_refusal(setup, &changed.to_string());
    }
    unchanged_refusal(setup, &" ".repeat(follower_funding::MAX_SOURCE_BYTES + 1));
    let csv = ltc_evidence::csv_seconds(graph.refund.input[0].sequence).unwrap();
    let (parsed, _, _) = ltc_evidence::inspect_ltc_source(raw.as_bytes(), None).unwrap();
    let lock = ltc_evidence::raw_transaction(parsed.lock.as_ref().unwrap(), 105, true).unwrap();
    let birth = ltc_evidence::decimal(lock.previous_median_time.as_ref().unwrap()).unwrap();
    let boundary = u32::try_from(birth + csv - ltc_evidence::MINIMUM_FUNDING_CSV_SECONDS).unwrap();
    unchanged_refusal(setup, &source(&graph, 2000, Some(boundary)).to_string());
    let before = setup.protocol.borrow().writes.len();
    let receipt = advance(
        &setup.protocol,
        setup.owner.retain_ltc_lock_evidence_once(&raw),
    )
    .unwrap();
    let decoded = monero_base58::decode_check(receipt["wowAddress"].as_str().unwrap()).unwrap();
    assert_eq!(&decoded[..2], &[0xb2, 0x20]);
    assert_eq!(&decoded[2..34], graph.joint_spend.as_slice());
    assert_eq!(&decoded[34..], graph.joint_view.as_slice());
    assert_eq!(receipt["amountAtoms"], "50000000000");
    assert_eq!(receipt["feeRateCeiling"], "260000000");
    assert_eq!(receipt["fundingReady"], false);
    assert_eq!(receipt["requiresFreshEvidence"], true);
    assert_eq!(receipt["observedAt"], "4000");
    assert_eq!(receipt["tipHeight"], valid["tip"]["height"]);
    assert_eq!(receipt["tipHash32"], valid["tip"]["hash"]);
    assert_eq!(setup.protocol.borrow().writes.len(), before + 1);
    let json = serde_json::to_string(&receipt).unwrap();
    for private in ["raw", "view", "spend", "seed", "adaptor", "signed"] {
        assert!(!receipt.as_object().unwrap().contains_key(private));
    }
    assert!(json.len() < 4096);
    let record = setup.protocol.borrow().record.clone();
    let writes = setup.protocol.borrow().writes.len();
    let draws = setup.draws.get();
    assert_eq!(
        receipt,
        advance(
            &setup.protocol,
            setup.owner.retain_ltc_lock_evidence_once(&raw)
        )
        .unwrap()
    );
    assert!(setup.protocol.borrow().record == record);
    assert_eq!(setup.protocol.borrow().writes.len(), writes);
    assert_eq!(setup.draws.get(), draws);
    let mut other = valid;
    other["source_id"] = hex::encode([8; 32]).into();
    unchanged_refusal(setup, &other.to_string());
    let claim = advance(&setup.protocol, setup.owner.prepare_claim(release)).unwrap();
    assert_eq!(claim["fundingReady"], false);
    assert_eq!(
        receipt,
        advance(
            &setup.protocol,
            setup.owner.retain_ltc_lock_evidence_once(&raw)
        )
        .unwrap()
    );
    let records = setup.protocol.borrow().writes.clone();
    let mut rng = Rng::new(Rc::new(Cell::new(0)));
    setup.owner.test_ltc_cold(&records, &mut rng);
}
fn lifecycle(setup: &Setup, raw: &str, mode: u8) {
    let baseline = setup.protocol.borrow().writes.len();
    let mut work = Box::pin(setup.owner.retain_ltc_lock_evidence_once(raw));
    let mut injected = false;
    let mut result = None;
    for _ in 0..8192 {
        if let Poll::Ready(value) = poll(work.as_mut()) {
            result = Some(value);
            break;
        }
        let (writes, job) = {
            let b = setup.protocol.borrow();
            (
                b.writes.len() - baseline,
                b.jobs
                    .iter()
                    .find(|j| j.phase != Phase::Delivered)
                    .map(|j| (j.command.kind, j.phase)),
            )
        };
        if !injected {
            if let Some((kind, phase)) = job {
                if (mode == 41 && kind == Kind::Commit || mode == 48 && kind == Kind::Load)
                    && phase == Phase::Applied
                {
                    drop(work);
                    while setup.protocol.borrow_mut().advance() {}
                    let record = setup.protocol.borrow().record.clone();
                    let draws = setup.draws.get();
                    let writes = setup.protocol.borrow().writes.len();
                    assert!(advance(
                        &setup.protocol,
                        setup.owner.retain_ltc_lock_evidence_once(raw)
                    )
                    .is_err());
                    assert!(setup.protocol.borrow().record == record);
                    assert_eq!(setup.draws.get(), draws);
                    assert_eq!(setup.protocol.borrow().writes.len(), writes);
                    return;
                }
                if matches!(mode, 42 | 43 | 46)
                    && kind == Kind::Commit
                    && phase == Phase::Queued
                    && writes == 0
                {
                    setup.protocol.borrow_mut().fault = match mode {
                        42 => Fault::UnknownAfterCommit,
                        43 => Fault::TamperReadback,
                        _ => Fault::StaleFence,
                    };
                    injected = true;
                }
                if matches!(mode, 44 | 45) && kind == Kind::Readback && phase == Phase::Applied {
                    let mut owner = setup.context.owner.get();
                    if mode == 44 {
                        owner.active = false;
                    } else {
                        owner.now = 172900 - ltc_evidence::COMPLETION_BUDGET_SECONDS;
                    }
                    setup.context.owner.set(owner);
                    injected = true;
                }
                if mode == 49 && kind == Kind::Load && phase == Phase::Applied {
                    let mut owner = setup.context.owner.get();
                    owner.now = 3999;
                    setup.context.owner.set(owner);
                    injected = true;
                }
            }
        }
        setup.protocol.borrow_mut().advance();
    }
    let result = result.expect("bounded snapshot schedule");
    drop(work);
    assert!(injected);
    assert!(result.is_err());
    while setup.protocol.borrow_mut().advance() {}
    setup.protocol.borrow_mut().fault = Fault::None;
    let record = setup.protocol.borrow().record.clone();
    let writes = setup.protocol.borrow().writes.len();
    let draws = setup.draws.get();
    assert!(setup.owner.metadata().is_err());
    assert!(advance(
        &setup.protocol,
        setup.owner.retain_ltc_lock_evidence_once(raw)
    )
    .is_err());
    assert!(setup.protocol.borrow().record == record);
    assert_eq!(setup.protocol.borrow().writes.len(), writes);
    assert_eq!(setup.draws.get(), draws);
}
#[test]
fn original_follower_ltc_snapshot_and_claim_keep_flat_history() {
    original_follower_chain(40, true);
}
#[test]
fn original_follower_ltc_snapshot_cancellation_unknown_readback_and_fence_never_rearm() {
    for mode in [41, 42, 43, 44, 45, 46, 48, 49] {
        original_follower_chain(mode, true);
    }
}
#[test]
fn wow_public_address_encoding_matches_pinned_stock_mainnet_vector() {
    assert_eq!(follower_funding::test_stock_public_address(),"Wo3psjU5eCdJ8QgRfFWTzmJ8QgRfFWTzmJ8QgRfFWTzmJ8QZTJpRac5J8QgRfFWTzmJ8QgRfFWTzmJ8QgRfFWTzm1szXk6ZRW");
}

pub(super) fn prototype_refusal(setup: &Setup) {
    let graph = setup.owner.test_ltc_graph();
    let raw = source(&graph, 105, None).to_string();
    unchanged_refusal(setup, &raw);
    assert!(setup.owner.metadata().is_ok());
}
#[test]
fn first_ltc_snapshot_after_claim_and_prototype_completion_margin_remain_closed() {
    original_follower_chain(50, true);
    original_follower_chain(51, false);
}

#[test]
fn snapshot_completion_window_keeps_equality_overflow_and_csv_boundaries() {
    let sequence = bitcoin::Sequence::from_512_second_intervals((172800u32 / 512) as u16);
    assert!(ltc_evidence::check_completion_budget(4000, 15401, 15401, sequence).is_ok());
    assert!(ltc_evidence::check_completion_budget(4000, 15400, 15401, sequence).is_err());
    assert!(ltc_evidence::check_completion_budget(4000, 15401, 15400, sequence).is_err());
    assert!(ltc_evidence::check_completion_budget(u64::MAX, u64::MAX, u64::MAX, sequence).is_err());
    assert!(ltc_evidence::check_completion_budget(
        4000,
        172900,
        172900,
        bitcoin::Sequence::from_consensus(1 << 31)
    )
    .is_err());
}

thread_local! {static FINAL_NATIVE_OBSERVATION:Cell<usize>=const{Cell::new(0)};}
fn arm_terminal_observation(
    context: Rc<SyntheticContext>,
    owner: std::rc::Weak<Follower>,
    backend: Rc<RefCell<Backend>>,
    raw: String,
    mode: u8,
    baseline: usize,
    trace: Rc<RefCell<Vec<bool>>>,
    nested: Rc<Cell<bool>>,
) {
    let weak = Rc::downgrade(&context);
    context.callback.replace(Some(Box::new(move || {
        let context = weak.upgrade().unwrap();
        let original = owner.upgrade().unwrap();
        let after_readback = {
            let b = backend.borrow();
            b.writes.len() == baseline + 1
                && b.trace.last() == Some(&(Kind::Readback, Phase::Delivered))
        };
        let returning = original.test_ltc_snapshot_returning();
        let index = if after_readback {
            trace.borrow_mut().push(returning);
            trace.borrow().len()
        } else {
            0
        };
        let native_target = FINAL_NATIVE_OBSERVATION.with(Cell::get);
        let trigger = match mode {
            52 | 53 => returning,
            55 => index != 0 && index == native_target,
            _ => false,
        };
        if trigger {
            if mode == 53 {
                nested.set(advance(&backend, original.retain_ltc_lock_evidence_once(&raw)).is_ok());
            }
            let mut current = context.owner.get();
            current.now = 172900 - ltc_evidence::COMPLETION_BUDGET_SECONDS;
            context.owner.set(current);
        } else {
            arm_terminal_observation(context, owner, backend, raw, mode, baseline, trace, nested);
        }
    })));
}
fn terminal_counterexample(setup: &Setup, raw: &str, mode: u8) {
    let trace = Rc::new(RefCell::new(Vec::new()));
    let nested = Rc::new(Cell::new(false));
    arm_terminal_observation(
        Rc::clone(&setup.context),
        Rc::downgrade(&setup.owner),
        Rc::clone(&setup.protocol),
        raw.to_owned(),
        mode,
        setup.protocol.borrow().writes.len(),
        Rc::clone(&trace),
        Rc::clone(&nested),
    );
    let result = advance(
        &setup.protocol,
        setup.owner.retain_ltc_lock_evidence_once(raw),
    );
    setup.context.callback.borrow_mut().take();
    if mode == 54 {
        assert!(result.is_ok());
        let observed = trace.borrow();
        let outer = observed
            .iter()
            .position(|v| *v)
            .expect("actual restored Actor callback");
        let native = observed[..outer]
            .iter()
            .rposition(|v| !*v)
            .expect("actual preceding native callback");
        FINAL_NATIVE_OBSERVATION.with(|v| v.set(native + 1));
        let receipt = result.unwrap();
        let record = setup.protocol.borrow().record.clone();
        let writes = setup.protocol.borrow().writes.len();
        let draws = setup.draws.get();
        let mut current = setup.context.owner.get();
        current.now = 172900 - ltc_evidence::COMPLETION_BUDGET_SECONDS;
        setup.context.owner.set(current);
        assert_eq!(
            receipt,
            advance(
                &setup.protocol,
                setup.owner.retain_ltc_lock_evidence_once(raw)
            )
            .unwrap()
        );
        assert!(setup.protocol.borrow().record == record);
        assert_eq!(setup.protocol.borrow().writes.len(), writes);
        assert_eq!(setup.draws.get(), draws);
        assert!(setup.owner.metadata().is_ok());
        return;
    }
    assert!(
        trace.borrow().iter().any(|v| *v) || mode == 55,
        "actual final callback must be reached"
    );
    if mode == 53 {
        assert!(
            !nested.get(),
            "reentrant callback exposed the first snapshot as historical cache"
        );
    }
    assert!(
        result.is_err(),
        "first snapshot exposed after its completion margin expired at terminal callback"
    );
    let record = setup.protocol.borrow().record.clone();
    let writes = setup.protocol.borrow().writes.len();
    let draws = setup.draws.get();
    assert!(setup.owner.metadata().is_err());
    assert!(advance(
        &setup.protocol,
        setup.owner.retain_ltc_lock_evidence_once(raw)
    )
    .is_err());
    assert!(setup.protocol.borrow().record == record);
    assert_eq!(setup.protocol.borrow().writes.len(), writes);
    assert_eq!(setup.draws.get(), draws);
}
#[test]
fn first_snapshot_outer_terminal_callback_must_preserve_completion_margin() {
    original_follower_chain(52, true);
}
#[test]
fn first_snapshot_reentrant_outer_callback_cannot_use_unexposed_cache() {
    original_follower_chain(53, true);
}
#[test]
fn first_snapshot_final_native_callback_must_preserve_completion_margin() {
    original_follower_chain(54, true);
    original_follower_chain(55, true);
}
