//! Original native crypto with synthetic source/store/lease; not platform takeover proof.
use super::*;
use crate::basicswap::protocol_vault_async::{
    follower_recovery as recovery, owned_follower_recovery as owner,
    state_follower_recovery as durable,
};
use bitcoin::{
    consensus::{deserialize, serialize},
    hashes::Hash,
    Transaction,
};
use serde_json::{json, Value};
use std::str::FromStr;
struct Lease {
    now: Cell<u64>,
    until: Cell<u64>,
    locator: recovery::RecoveryLocator,
    active: Cell<bool>,
    hook: RefCell<Option<Box<dyn Fn() -> bool>>>,
}
impl owner::Context for Rc<Lease> {
    fn observe(&self) -> Result<owner::Observation> {
        if self.hook.borrow().as_ref().is_some_and(|hook| hook()) {
            self.active.set(false);
        }
        Ok(owner::Observation {
            wallet: self.locator.wallet,
            capsule: self.locator.capsule,
            generation: 1,
            now: self.now.get(),
            until: self.until.get(),
            active: self.active.get(),
        })
    }
}
fn lease(locator: recovery::RecoveryLocator, now: u64) -> Rc<Lease> {
    Rc::new(Lease {
        now: Cell::new(now),
        until: Cell::new(now + 1800),
        locator,
        active: Cell::new(true),
        hook: RefCell::new(None),
    })
}
fn chain(
    graph: &follower_funding::FixtureGraph,
    refund: Option<&[u8]>,
    spend: Option<&[u8]>,
    tip: u64,
    prior: Option<&Value>,
    refund_unspent: bool,
) -> Value {
    use bitcoin::{block, BlockHash, CompactTarget, TxMerkleNode};
    let mut all = Vec::new();
    let mut prev = BlockHash::all_zeros();
    let refund_tx: Option<Transaction> = refund.map(|b| deserialize(b).unwrap());
    let spend_tx: Option<Transaction> = spend.map(|b| deserialize(b).unwrap());
    for height in 0..=tip {
        let root = if height == 100 {
            graph.lock.compute_txid().to_byte_array()
        } else if height == 210 {
            refund_tx
                .as_ref()
                .map(|t| t.compute_txid().to_byte_array())
                .unwrap_or([0; 32])
        } else if height == 245 {
            spend_tx
                .as_ref()
                .map(|t| t.compute_txid().to_byte_array())
                .unwrap_or([0; 32])
        } else {
            [0; 32]
        };
        let h = block::Header {
            version: block::Version::ONE,
            prev_blockhash: prev,
            merkle_root: TxMerkleNode::from_byte_array(root),
            time: if height < 200 {
                10000 + height as u32 * 150
            } else {
                200000 + (height as u32 - 199) * 10000
            },
            bits: CompactTarget::from_consensus(0x1e0ffff0),
            nonce: 0,
        };
        prev = h.block_hash();
        all.push(h);
    }
    let batch = |last: u64| {
        (last - 10..=last)
            .map(|h| json!({"height":h.to_string(),"hex":hex::encode(serialize(&all[h as usize]))}))
            .collect::<Vec<_>>()
    };
    let tx = |t: &Transaction, height: u64, parent: bool| json!({"transaction":t.compute_txid().to_string(),"raw":hex::encode(serialize(t)),"inclusion":{"height":height.to_string(),"header":hex::encode(serialize(&all[height as usize])),"block_hash":all[height as usize].block_hash().to_string(),"position":"0","merkle":[]},"birth_previous_headers":if parent{batch(height-1)}else{Vec::new()}});
    let outpoint = graph.claim.input[0].previous_output;
    let row = |t: &Transaction, index: u32, height: u64| json!({"transaction":t.compute_txid().to_string(),"index":index.to_string(),"value":t.output[index as usize].value.to_sat().to_string(),"height":height.to_string()});
    let mut result = json!({"schema_version":1,"source_id":hex::encode(hash(b"synthetic-selected-Fulcrum-source")),"tip":{"height":tip.to_string(),"hash":prev.to_string(),"headers":batch(tip)},
        "prior_anchor":prior.map(|p|json!({"height":p["tip"]["height"],"hash":p["tip"]["hash"],"hex":p["tip"]["headers"].as_array().unwrap().last().unwrap()["hex"]})),
        "lock":tx(&graph.lock,100,true),"refund":refund_tx.as_ref().map(|t|tx(t,210,true)),"claim":null,
        "unspent":{"lock":{"script_pubkey":hex::encode(graph.lock.output[outpoint.vout as usize].script_pubkey.as_bytes()),"rows":if refund.is_none(){vec![row(&graph.lock,outpoint.vout,100)]}else{vec![]}},
        "refund":{"script_pubkey":hex::encode(graph.refund.output[0].script_pubkey.as_bytes()),"rows":if refund_unspent{vec![row(&graph.refund,0,210)]}else{vec![]}}}});
    if refund.is_some() {
        result["refund_spend"] = spend_tx
            .as_ref()
            .map(|t| tx(t, 245, false))
            .unwrap_or(Value::Null);
        result["swipe"] = Value::Null;
    }
    result
}
#[test]
fn original_follower_recovery_claim_refund_share_sweep_and_swipe() {
    original_follower_chain(60, true);
}
pub(super) fn exercise(
    setup: &Setup,
    release: &[u8],
    refund: &[u8],
    refund_spend: &[u8],
    mode: u8,
) {
    let graph = setup.owner.test_ltc_graph();
    let initial = chain(&graph, None, None, 105, None, false);
    advance(
        &setup.protocol,
        setup
            .owner
            .retain_ltc_lock_evidence_once(&initial.to_string()),
    )
    .unwrap();
    let mut fresh = initial.clone();
    fresh["prior_anchor"] = json!({"height":initial["tip"]["height"],"hash":initial["tip"]["hash"],"hex":initial["tip"]["headers"].as_array().unwrap().last().unwrap()["hex"]});
    fresh["refund_spend"] = Value::Null;
    fresh["swipe"] = Value::Null;
    let policy = recovery::RecoveryPolicy {
        source: label("synthetic client source"),
        artifact: label("synthetic artifact"),
        wallet: label("synthetic follower wallet"),
        wow_destination: follower_funding::test_stock_public_address(),
        per_weight: 1,
        mask: 1,
        max_fee: 1_000_000_000,
        restore_origin: 1,
    };
    let preparation = setup.owner.recovery_preparation(&policy).unwrap();
    let watch = recovery::WatchAcknowledgement {
        preparation: owner_keys::hex32(preparation["preparationDigest32"].as_str().unwrap())
            .unwrap(),
        address: preparation["address"].as_str().unwrap().into(),
        restore_origin: 1,
        start: 1,
        scanned: 10,
        tip: 10,
        tip_hash: label("watch tip"),
    };
    let issued = advance(
        &setup.protocol,
        setup
            .owner
            .issue_recovery(policy, watch, &fresh.to_string()),
    )
    .unwrap();
    let locator = issued.locator().unwrap();
    let backend = Rc::new(RefCell::new(Backend::new()));
    let ctx = lease(locator.clone(), 4000);
    let mut original = advance(
        &backend,
        issued.create(
            FakeStore(Rc::clone(&backend)),
            Rc::clone(&ctx),
            Rng::new(Rc::new(Cell::new(0))),
        ),
    )
    .unwrap();
    if mode == 62 {
        let writes = backend.borrow().writes.len();
        let watched = Rc::clone(&backend);
        let original_context = Rc::clone(&setup.context);
        let clock = Rc::clone(&ctx);
        ctx.hook.replace(Some(Box::new(move || {
            let b = watched.borrow();
            let terminal = b.writes.len() > writes
                && b.trace.last() == Some(&(Kind::Readback, Phase::Delivered))
                && b.jobs.is_empty();
            drop(b);
            if terminal {
                let mut o = original_context.owner.get();
                o.now = 4001;
                original_context.owner.set(o);
                clock.now.set(4001);
            }
            false
        })));
        assert!(advance(&backend, original.recheck_funding(&fresh.to_string())).is_err());
        assert!(original.funding_current().is_err());
        let record = backend.borrow().record.clone();
        assert!(advance(
            &backend,
            original.reserve_once(durable::Reservation {
                operation: label("expired op"),
                plan: label("expired plan"),
                purpose: label("expired purpose")
            })
        )
        .is_err());
        assert!(backend.borrow().record == record);
        advance(&backend, original.close()).unwrap();
        return;
    }
    let proof = advance(&backend, original.recheck_funding(&fresh.to_string())).unwrap();
    assert_eq!(proof["schema"], 1);
    original.funding_current().unwrap();
    let wow = original.test_capsule().test_wow_evidence(true);
    let value: Value = serde_json::from_slice(&wow).unwrap();
    let deposit = owner_keys::hex32(value["transaction"].as_str().unwrap()).unwrap();
    advance(
        &backend,
        original.reserve_once(durable::Reservation {
            operation: label("C1 operation"),
            plan: label("C1 plan"),
            purpose: label("C1 full purpose"),
        }),
    )
    .unwrap();
    advance(
        &backend,
        original.signed_deposit_once(durable::SignedDeposit {
            transaction: deposit,
            wire: label("actual synthetic Signed wire association"),
        }),
    )
    .unwrap();
    let archived = original.archive().unwrap();
    assert_eq!(archived.schema, 1);
    assert_eq!(
        owner::authenticate_archive(setup.root.clone(), &locator, &archived.checkpoint).unwrap(),
        archived.metadata_json
    );
    let metadata: Value = serde_json::from_str(&archived.metadata_json).unwrap();
    assert_eq!(metadata["session32"], hex::encode(locator.session));
    archive_mutants(setup, &locator, &archived.checkpoint);
    advance(&backend, original.close()).unwrap();
    setup.owner.close();
    assert!(advance(&setup.outbox, setup.owner.prepare_connect()).is_err());
    // The native factory authenticates all three actual model candidates before any rotation.
    advance(
        &setup.outbox,
        FakeStore(Rc::clone(&setup.outbox)).quiesce_and_release(),
    )
    .unwrap();
    advance(
        &setup.protocol,
        FakeStore(Rc::clone(&setup.protocol)).quiesce_and_release(),
    )
    .unwrap();
    let mut rng = Rng::new(Rc::new(Cell::new(0)));
    rng.counter = 90000;
    let mut recovery_ctx = lease(locator.clone(), 200000);
    let mut backends = [
        Rc::clone(&setup.outbox),
        Rc::clone(&setup.protocol),
        Rc::clone(&backend),
    ];
    let stores = [
        FakeStore(Rc::clone(&setup.outbox)),
        FakeStore(Rc::clone(&setup.protocol)),
        FakeStore(Rc::clone(&backend)),
    ];
    let mut recovered = drive_all(
        &backends,
        owner::Owner::restore(
            stores,
            Rc::clone(&recovery_ctx),
            setup.root.clone(),
            locator.clone(),
            rng,
        ),
    )
    .unwrap();
    assert!(advance(
        &backend,
        recovered.reserve_once(durable::Reservation {
            operation: label("new operation"),
            plan: label("new plan"),
            purpose: label("new purpose")
        })
    )
    .is_err());
    let mut backend = Rc::clone(&backends[2]);
    let mut claim_chain = fresh.clone();
    claim_chain["refund_spend"] = Value::Null;
    claim_chain["swipe"] = Value::Null;
    if mode == 61 {
        let writes = backend.borrow().writes.len();
        let watched = Rc::clone(&backend);
        recovery_ctx.hook.replace(Some(Box::new(move || {
            let b = watched.borrow();
            let stop = b.writes.len() > writes
                && b.trace.last() == Some(&(Kind::Readback, Phase::Delivered))
                && b.jobs.is_empty();
            drop(b);
            if stop {
                watched.borrow_mut().fault = Fault::UnknownAfterCommit;
            }
            false
        })));
        assert!(advance(
            &backend,
            recovered.prepare_claim(release, claim_chain.to_string().as_bytes(), &wow)
        )
        .is_err());
        let computations = follower_claim::recovery_completions().len();
        let status = advance(&backend, recovered.observe_after_unknown()).unwrap();
        assert_eq!(status["claimStage"], "signed");
        assert!(advance(
            &backend,
            recovered.prepare_claim(release, claim_chain.to_string().as_bytes(), &wow)
        )
        .is_err());
        assert_eq!(follower_claim::recovery_completions().len(), computations);
        drive_all(&backends, recovered.close()).unwrap();
        assert!(backend.borrow_mut().restart_after_known_release().is_err());
        return;
    }
    for boundary in 0..2 {
        let writes = backend.borrow().writes.len();
        let before = follower_claim::recovery_completions().len();
        let watched = Rc::clone(&backend);
        recovery_ctx.hook.replace(Some(Box::new(move || {
            if boundary == 0 {
                let b = watched.borrow();
                b.writes.len() > writes
                    && b.trace.last() == Some(&(Kind::Readback, Phase::Delivered))
                    && b.jobs.is_empty()
            } else {
                follower_claim::recovery_completions().len() > before
            }
        })));
        assert!(advance(
            &backend,
            recovered.prepare_claim(release, claim_chain.to_string().as_bytes(), &wow)
        )
        .is_err());
        let key = requester_owner_keys::recovery_protector(
            &setup.root,
            locator.wallet,
            locator.scope,
            locator.session,
        );
        let record = backends[2].borrow().record.clone().unwrap();
        let stored = durable::State::decode(&record, &key, &locator).unwrap();
        assert!(!follower_claim::recovery_signed(
            stored.claim.as_ref().unwrap()
        ));
        if boundary == 0 {
            assert_eq!(follower_claim::recovery_completions().len(), before);
        }
        drive_all(&backends, recovered.close()).unwrap();
        let next = backends.each_ref().map(|b| {
            Rc::new(RefCell::new(
                b.borrow_mut().restart_after_known_release().unwrap(),
            ))
        });
        backends = next;
        backend = Rc::clone(&backends[2]);
        recovery_ctx = lease(locator.clone(), 200000);
        let stores = backends.each_ref().map(|b| FakeStore(Rc::clone(b)));
        let mut rng = Rng::new(Rc::new(Cell::new(0)));
        rng.counter = 95000 + boundary * 1000;
        recovered = drive_all(
            &backends,
            owner::Owner::restore(
                stores,
                Rc::clone(&recovery_ctx),
                setup.root.clone(),
                locator.clone(),
                rng,
            ),
        )
        .unwrap();
    }
    advance(
        &backend,
        recovered.prepare_claim(release, claim_chain.to_string().as_bytes(), &wow),
    )
    .unwrap();
    let completions = follower_claim::recovery_completions();
    assert!(completions.len() >= 2);
    assert!(completions[completions.len() - 1] == completions[completions.len() - 2]);
    let computation_count = completions.len();
    let before = backend.borrow().record.clone();
    advance(
        &backend,
        recovered.prepare_claim(release, claim_chain.to_string().as_bytes(), &wow),
    )
    .unwrap();
    assert!(backend.borrow().record == before);
    assert_eq!(
        follower_claim::recovery_completions().len(),
        computation_count
    );
    let swipe_chain = chain(&graph, Some(refund), None, 240, Some(&initial), true);
    advance(
        &backend,
        recovered.prepare_swipe(swipe_chain.to_string().as_bytes(), &wow),
    )
    .unwrap();
    let before = backend.borrow().record.clone();
    advance(
        &backend,
        recovered.prepare_swipe(swipe_chain.to_string().as_bytes(), &wow),
    )
    .unwrap();
    assert!(backend.borrow().record == before);
    let spend_chain = chain(
        &graph,
        Some(refund),
        Some(refund_spend),
        250,
        Some(&swipe_chain),
        false,
    );
    let prior = ltc_evidence::LtcAnchor {
        height: 240,
        hash: bitcoin::BlockHash::from_str(swipe_chain["tip"]["hash"].as_str().unwrap())
            .unwrap()
            .to_byte_array(),
        source: hash(b"synthetic-selected-Fulcrum-source"),
    };
    let native = recovered.test_capsule();
    for variant in 0..5 {
        let mut tx: Transaction = deserialize(refund_spend).unwrap();
        if variant == 4 {
            tx.output[0].value = bitcoin::Amount::from_sat(tx.output[0].value.to_sat() - 1);
        } else {
            let mut w = tx.input[0].witness.to_vec();
            match variant {
                0 => {
                    let last = w[2].len() - 1;
                    w[2][last] ^= 3;
                }
                1 => w[1][3] ^= 1,
                2 => w[3] = vec![0],
                _ => w[4][1] ^= 1,
            };
            tx.input[0].witness = bitcoin::Witness::from_slice(&w);
        }
        let changed = chain(
            &graph,
            Some(refund),
            Some(&serialize(&tx)),
            250,
            Some(&swipe_chain),
            false,
        );
        let parsed = native
            .chain(changed.to_string().as_bytes(), &prior)
            .unwrap();
        assert!(
            native.refund_spend(&parsed).is_err(),
            "foreign canonical refund-spend/witness accepted"
        );
    }
    advance(
        &backend,
        recovered.prepare_sweep(spend_chain.to_string().as_bytes(), &wow),
    )
    .unwrap();
    advance(&backend, recovered.sign_sweep()).unwrap();
    let signed = backend.borrow().record.clone();
    advance(&backend, recovered.sign_sweep()).unwrap();
    assert!(backend.borrow().record == signed);
    let mut renewed = spend_chain.clone();
    renewed["prior_anchor"] = json!({"height":spend_chain["tip"]["height"],"hash":spend_chain["tip"]["hash"],"hex":spend_chain["tip"]["headers"].as_array().unwrap().last().unwrap()["hex"]});
    let first = advance(
        &backend,
        recovered.begin_effect(
            durable::EffectKind::WowSweep,
            spend_chain.to_string().as_bytes(),
            &wow,
        ),
    )
    .unwrap();
    assert_ne!(first, [0; 32]);
    let dispatched = recovered
        .take_effect(durable::EffectKind::WowSweep, first)
        .unwrap();
    assert_eq!(dispatched.digest, first);
    assert!(!dispatched.into_wire().is_empty());
    assert!(recovered
        .take_effect(durable::EffectKind::WowSweep, first)
        .is_err());
    assert!(advance(
        &backend,
        recovered.begin_effect(
            durable::EffectKind::WowSweep,
            renewed.to_string().as_bytes(),
            &wow
        )
    )
    .is_err());
    advance(
        &backend,
        recovered.finish_effect(durable::EffectKind::WowSweep, durable::Outcome::Unknown),
    )
    .unwrap();
    assert!(advance(
        &backend,
        recovered.begin_effect(
            durable::EffectKind::WowSweep,
            renewed.to_string().as_bytes(),
            &wow
        )
    )
    .is_err());
    recovery_ctx.now.set(recovery_ctx.until.get());
    assert!(recovered.archive().is_err());
    advance(&backend, recovered.close()).unwrap();
}

fn drive_all<F: Future>(backends: &[Rc<RefCell<Backend>>; 3], future: F) -> F::Output {
    let mut future = Box::pin(future);
    for _ in 0..10000 {
        if let Poll::Ready(value) = poll(future.as_mut()) {
            return value;
        }
        for b in backends {
            b.borrow_mut().advance();
        }
    }
    panic!("bounded synthetic recovery scheduler stalled")
}

#[test]
fn original_follower_recovery_lost_signed_ack_never_rearms() {
    original_follower_chain(61, true);
}

#[test]
fn original_follower_funding_final_callback_keeps_completion_margin() {
    original_follower_chain(62, true);
}
fn archive_mutants(setup: &Setup, locator: &recovery::RecoveryLocator, raw: &[u8]) {
    let key = requester_owner_keys::recovery_protector(
        &setup.root,
        locator.wallet,
        locator.scope,
        locator.session,
    );
    let original = durable::State::decode(raw, &key, locator).unwrap();
    let mut aad = b"Smirk/native-follower/recovery-checkpoint/v1\0".to_vec();
    for bytes in [
        locator.wallet,
        locator.session,
        locator.capsule,
        locator.namespace,
    ] {
        aad.extend(bytes);
    }
    for variant in 0..10 {
        let mut value = serde_json::to_value(&original).unwrap();
        match variant {
            0 => {
                value["capsule"]["graph"][0] =
                    json!(1 - value["capsule"]["graph"][0].as_u64().unwrap() % 2)
            }
            1 => value["capsule"]["policy"]["per_weight"] = json!(0),
            2 => {
                value["capsule"]["watch"]["preparation"][0] = json!(
                    value["capsule"]["watch"]["preparation"][0]
                        .as_u64()
                        .unwrap()
                        ^ 1
                )
            }
            3 => value["capsule"]["admission"]["until"] = json!(172901),
            4 => {
                value["capsule"]["wow_joint_spend32"][0] =
                    json!(value["capsule"]["wow_joint_spend32"][0].as_u64().unwrap() ^ 1)
            }
            5 => value["capsule"]["fresh_ltc_checked"] = json!(172900),
            6 => value["capsule"]["v4"] = json!("AAAA"),
            7 => value["capsule"]["messaging"]["checkpoint_raw"] = json!([0, 1, 2]),
            8 => value["reservation"] = Value::Null,
            _ => {
                value["capsule"]["wallet"][0] =
                    json!(value["capsule"]["wallet"][0].as_u64().unwrap() ^ 1)
            }
        }
        let cipher =
            checkpoint::encode(&value, &key, &aad, &mut Rng::new(Rc::new(Cell::new(0)))).unwrap();
        assert!(
            owner::authenticate_archive(setup.root.clone(), locator, &cipher).is_err(),
            "authenticated native archive mutation accepted"
        );
    }
    let mut truncated = raw.to_vec();
    truncated.pop();
    assert!(owner::authenticate_archive(setup.root.clone(), locator, &truncated).is_err());
}
