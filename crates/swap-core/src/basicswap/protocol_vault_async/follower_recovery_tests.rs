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
// Check the actual retained wire after the unknown outcome, before retrying it.
macro_rules! assert_retry_identity {
    ($owner:expr, $kind:ident, $wire:expr) => {{
        let kind = durable::EffectKind::$kind;
        let retry = $owner.economic_identity(&owner::EconomicMutation::Retry(kind)).unwrap().unwrap();
        let dispatch = $owner.economic_identity(&owner::EconomicMutation::Dispatch(kind)).unwrap().unwrap();
        assert_eq!(retry, dispatch);
        assert_eq!(retry.0, hex::encode(hash(&$wire)));
        if kind == durable::EffectKind::WowSweep {
            assert_ne!(retry.1, retry.0);
        } else {
            let tx: Transaction = deserialize(&$wire).unwrap();
            assert_eq!(retry.1, tx.compute_txid().to_string());
        }
    }};
}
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
struct ControlledRng {
    inner: Rng,
    fail: Rc<Cell<bool>>,
}
impl RngCore for ControlledRng {
    fn next_u32(&mut self) -> u32 {
        self.inner.next_u32()
    }
    fn next_u64(&mut self) -> u64 {
        self.inner.next_u64()
    }
    fn fill_bytes(&mut self, bytes: &mut [u8]) {
        self.inner.fill_bytes(bytes);
    }
    fn try_fill_bytes(&mut self, bytes: &mut [u8]) -> core::result::Result<(), RngError> {
        if self.fail.get() {
            Err(RngError::from(
                core::num::NonZeroU32::new(RngError::CUSTOM_START).unwrap(),
            ))
        } else {
            self.inner.try_fill_bytes(bytes)
        }
    }
}
impl CryptoRng for ControlledRng {}
#[test]
fn undurable_reservation_never_acknowledges_same_row_retry() {
    original_follower_chain(63, true);
}
#[test]
fn undurable_signed_deposit_never_acknowledges_same_row_retry() {
    original_follower_chain(64, true);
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
pub(in crate::basicswap::protocol_vault_async::fixture) fn chain(
    graph: &follower_funding::FixtureGraph,
    refund: Option<&[u8]>,
    spend: Option<&[u8]>,
    tip: u64,
    prior: Option<&Value>,
    refund_unspent: bool,
) -> Value {
    chain_times(graph, refund, spend, tip, prior, refund_unspent, None)
}
fn chain_times(
    graph: &follower_funding::FixtureGraph,
    refund: Option<&[u8]>,
    spend: Option<&[u8]>,
    tip: u64,
    prior: Option<&Value>,
    refund_unspent: bool,
    tip_time: Option<u32>,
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
            time: if height > (if refund.is_some() { 215 } else { 105 }) && tip_time.is_some() {
                tip_time.unwrap()
            } else if height < 200 {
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
    if refund.is_some() || tip_time.is_some() {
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
#[test]
fn v8_follower_recovery_claim_refund_share_sweep_and_swipe() {
    original_follower_chain_version(60, true, 8);
}
#[test]
fn original_follower_observed_refund_spend_selectors() {
    original_follower_chain(71, true);
}
#[test]
fn v8_follower_observed_refund_spend_selectors() {
    original_follower_chain_version(71, true, 8);
}

#[test]
fn funded_follower_skips_unrelated_releases_before_and_after_restore() {
    original_follower_chain(77, true);
}

pub(super) fn exercise(
    setup: &Setup,
    release: &[u8],
    refund: &[u8],
    refund_spend: &[u8],
    mode: u8,
    peer_variants: &[(Vec<u8>, Vec<u8>)],
    unrelated: &[Vec<u8>],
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
    // A new reverse routing marker must not alter any original forward archive bytes.
    #[derive(serde::Serialize)]
    struct LegacyLocator {wallet32:String,scope32:String,session32:String,capsule32:String,namespace32:String}
    let legacy_locator=LegacyLocator {wallet32:hex::encode(locator.wallet),scope32:hex::encode(locator.scope),
        session32:hex::encode(locator.session),capsule32:hex::encode(locator.capsule),namespace32:hex::encode(locator.namespace)};
    assert_eq!(serde_json::to_vec(&locator).unwrap(),serde_json::to_vec(&legacy_locator).unwrap());
    let mut namespace_hash=Sha256::new();namespace_hash.update(b"Smirk/protocol-vault/async-namespace/v2\0");namespace_hash.update(locator.session);
    assert_eq!(locator.original_namespace(),Namespace(namespace_hash.finalize().into()));
    let backend = Rc::new(RefCell::new(Backend::new()));
    let ctx = lease(locator.clone(), 4000);
    let fail_entropy = Rc::new(Cell::new(false));
    let mut original = advance(
        &backend,
        issued.create(
            FakeStore(Rc::clone(&backend)),
            Rc::clone(&ctx),
            ControlledRng {
                inner: Rng::new(Rc::new(Cell::new(0))),
                fail: Rc::clone(&fail_entropy),
            },
        ),
    )
    .unwrap();
    if mode == 71 {
        let native = original.test_capsule();
        let original_tx: Transaction = deserialize(refund_spend).unwrap();
        assert_eq!(original_tx.input[0].witness.iter().nth(3).unwrap(), &[1],
            "locally prepared refund-spend must keep its canonical selector");
        let canonical = native.refund_spend_wire(refund_spend).unwrap();
        let swipe_chain = chain(&graph, Some(refund), None, 240, Some(&initial), true);
        let prior = ltc_evidence::LtcAnchor {
            height: 240,
            hash: bitcoin::BlockHash::from_str(swipe_chain["tip"]["hash"].as_str().unwrap()).unwrap().to_byte_array(),
            source: hash(b"synthetic-selected-Fulcrum-source"),
        };
        for (selector, accepted) in [
            (vec![2], true), (vec![1, 0], true), (vec![0x80, 0], true),
            (vec![1, 0x80], true), (vec![1; 520], true),
            ([vec![0; 519], vec![1]].concat(), true),
            (vec![0x80], false), (vec![], false), (vec![0], false),
            (vec![0, 0x80], false), ([vec![0; 519], vec![0x80]].concat(), false),
            (vec![1; 521], false),
        ] {
            let mut observed = original_tx.clone();
            let mut witness = observed.input[0].witness.to_vec();
            witness[3] = selector;
            observed.input[0].witness = bitcoin::Witness::from_slice(&witness);
            assert_eq!(observed.compute_txid(), original_tx.compute_txid());
            assert_ne!(observed.compute_wtxid(), original_tx.compute_wtxid());
            let wire = serialize(&observed);
            let evidence = chain(&graph, Some(refund), Some(&wire), 250, Some(&swipe_chain), false);
            let parsed = native.chain(evidence.to_string().as_bytes(), &prior).unwrap();
            let fresh = native.refund_spend(&parsed);
            let stored = native.refund_spend_wire(&wire);
            assert_eq!(fresh.is_ok(), accepted, "fresh observed branch selection differs");
            assert_eq!(stored.is_ok(), accepted, "stored observed branch selection differs");
            if accepted {
                for proof in [fresh.unwrap(), stored.unwrap()] {
                    assert_eq!(proof.claim_txid, canonical.claim_txid);
                    assert_eq!(proof.peer_spend.as_slice(), canonical.peer_spend.as_slice());
                }
            }
        }
        for tamper in 0..5 {
            let mut observed = original_tx.clone();
            let mut witness = observed.input[0].witness.to_vec();
            witness[3] = vec![2];
            match tamper {
                0 => witness[0] = vec![1],
                1 => witness[4][0] ^= 1,
                2 => observed.output[0].value = bitcoin::Amount::from_sat(1),
                3 => *witness[2].last_mut().unwrap() = 2,
                _ => witness[1][3] ^= 1,
            }
            observed.input[0].witness = bitcoin::Witness::from_slice(&witness);
            let wire = serialize(&observed);
            let evidence = chain(&graph, Some(refund), Some(&wire), 250, Some(&swipe_chain), false);
            let parsed = native.chain(evidence.to_string().as_bytes(), &prior).unwrap();
            assert!(native.refund_spend(&parsed).is_err(), "true selector must not bypass the fresh body/dummy/script/signature/adaptor gates");
            assert!(native.refund_spend_wire(&wire).is_err(), "true selector must not bypass the stored body/dummy/script/signature/adaptor gates");
        }
        return;
    }
    if mode == 69 {
        let expected = original.metadata().unwrap();
        recovery::original_open_calls(true);
        let started = std::time::Instant::now();
        for _ in 0..32 {
            assert_eq!(original.metadata().unwrap(), expected);
        }
        let opens = recovery::original_open_calls(false);
        println!(
            "{{\"metadataCalls\":32,\"originalRestores\":{opens},\"elapsedMicros\":{}}}",
            started.elapsed().as_micros()
        );
        assert_eq!(
            opens, 0,
            "metadata repeated full original-capsule authentication"
        );
        let archive = original.archive().unwrap();
        let key = requester_owner_keys::recovery_protector(
            &setup.root,
            locator.wallet,
            locator.scope,
            locator.session,
        );
        recovery::original_open_calls(true);
        let mut saved = durable::State::decode(&archive.checkpoint, &key, &locator).unwrap();
        assert!(
            recovery::original_open_calls(false) > 0,
            "restore omitted full authentication"
        );
        let serialized = serde_json::to_vec(&saved).unwrap();
        let body: Value = serde_json::from_slice(&serialized).unwrap();
        assert!(!body
            .as_object()
            .unwrap()
            .contains_key("metadata_projection"));
        let unvalidated: durable::State = serde_json::from_slice(&serialized).unwrap();
        assert_eq!(serde_json::to_vec(&unvalidated).unwrap(), serialized);
        assert!(unvalidated
            .metadata(label("unvalidated checkpoint"))
            .is_err());
        let mut injection = body.clone();
        injection["metadata_projection"] = json!({"capsule":[],"inputs":[],"msg4":[],"target":[]});
        assert!(serde_json::from_value::<durable::State>(injection).is_err());
        let capsule = body["capsule"].clone();
        let baseline = saved.capsule.metadata_input_digest().unwrap();
        let metadata = saved.metadata(label("current checkpoint")).unwrap();
        let mut aad = b"Smirk/native-follower/recovery-checkpoint/v1\0".to_vec();
        for bytes in [
            locator.wallet,
            locator.session,
            locator.capsule,
            locator.namespace,
        ] {
            aad.extend(bytes);
        }
        let positive =
            checkpoint::encode(&saved, &key, &aad, &mut Rng::new(Rc::new(Cell::new(0)))).unwrap();
        assert!(
            durable::State::decode(&positive, &key, &locator).is_ok(),
            "mutation fixture failed its valid encrypted control"
        );
        for name in capsule
            .as_object()
            .unwrap()
            .keys()
            .filter(|name| name.as_str() != "wow_anchor")
        {
            let mut changed = capsule.clone();
            assert!(
                mutate_metadata_input(&mut changed[name]),
                "immutable capsule input has no test mutation"
            );
            let candidate = serde_json::from_value::<recovery::RecoveryCapsule>(changed);
            let Ok(candidate) = candidate else {
                continue;
            };
            assert_ne!(
                candidate.metadata_input_digest().unwrap(),
                baseline,
                "immutable capsule input omitted from cache binding: {name}"
            );
            saved.capsule = candidate;
            assert!(
                saved.metadata(label("current checkpoint")).is_err(),
                "stale metadata accepted changed capsule input: {name}"
            );
            if [
                "wallet",
                "scope",
                "parent_revision",
                "msg4",
                "v4",
                "protocol_key",
                "admission",
                "messaging",
            ]
            .contains(&name.as_str())
            {
                if name == "messaging" {
                    // The checkpoint bytes have separate archive authentication; corrupt the entry here.
                    let mut invalid = capsule.clone();
                    assert!(mutate_metadata_input(&mut invalid["messaging"]["entry"]));
                    saved.capsule = serde_json::from_value(invalid).unwrap();
                    assert!(saved.metadata(label("current checkpoint")).is_err());
                }
                assert!(
                    saved.validate().is_err(),
                    "durable validation accepted changed custody: {name}"
                );
                let cipher =
                    checkpoint::encode(&saved, &key, &aad, &mut Rng::new(Rc::new(Cell::new(0))))
                        .unwrap();
                recovery::original_open_calls(true);
                assert!(
                    durable::State::decode(&cipher, &key, &locator).is_err(),
                    "authenticated restore accepted changed custody: {name}"
                );
                if ["v4", "protocol_key"].contains(&name.as_str()) {
                    assert!(recovery::original_open_calls(false) > 0);
                }
            }
            saved.capsule = serde_json::from_value(capsule.clone()).unwrap();
        }
        assert_eq!(
            saved.metadata(label("current checkpoint")).unwrap(),
            metadata
        );
        saved.capsule.wow_anchor = Some(recovery::WowAnchor {
            height: 1,
            hash: label("mutable anchor"),
        });
        assert_eq!(saved.capsule.metadata_input_digest().unwrap(), baseline);
        assert_eq!(
            saved.metadata(label("current checkpoint")).unwrap(),
            metadata
        );
        saved
            .reserve_once(durable::Reservation {
                operation: label("new C1"),
                plan: label("new plan"),
                purpose: label("new purpose"),
            })
            .unwrap();
        let live: Value =
            serde_json::from_str(&saved.metadata(label("current checkpoint")).unwrap()).unwrap();
        assert_eq!(live["c1"]["operation32"], hex::encode(label("new C1")));
        ctx.until.set(ctx.now.get());
        assert!(
            original.metadata().is_err(),
            "metadata cache revived an expired live owner"
        );
        advance(&backend, original.close()).unwrap();
        return;
    }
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
    if mode == 70 {
        assert_eq!(original.funding_metadata(), Err(Failure::Reserved));
    }
    let proof = advance(&backend, original.recheck_funding(&fresh.to_string())).unwrap();
    assert_eq!(proof["schema"], 1);
    original.funding_current().unwrap();
    if mode == 70 {
        let before = backend.borrow().record.clone();
        let expected = original.metadata().unwrap();
        assert_eq!(original.funding_metadata().unwrap(), expected);
        assert!(backend.borrow().record == before);
        let observed = Rc::new(Cell::new(0));
        let count = Rc::clone(&observed);
        let clock = Rc::clone(&ctx);
        let until = proof["validUntil"]
            .as_str()
            .unwrap()
            .parse::<u64>()
            .unwrap();
        ctx.hook.replace(Some(Box::new(move || {
            let next = count.get() + 1;
            count.set(next);
            if next == 2 {
                clock.now.set(until);
            }
            false
        })));
        assert_eq!(original.funding_metadata(), Err(Failure::Clock));
        assert!(
            observed.get() >= 2,
            "post-projection context was not observed"
        );
        assert!(backend.borrow().record == before);
        ctx.hook.replace(None);
        assert_eq!(original.funding_metadata(), Err(Failure::Clock));
        advance(&backend, original.close()).unwrap();
        return;
    }
    if mode == 68 {
        let writes = backend.borrow().writes.len();
        let watched = Rc::clone(&backend);
        let clock = Rc::clone(&ctx);
        let seen = Rc::new(Cell::new(false));
        let committed = Rc::clone(&seen);
        ctx.hook.replace(Some(Box::new(move || {
            let b = watched.borrow();
            if b.writes.len() > writes {
                if b.trace.last() == Some(&(Kind::Commit, Phase::Delivered)) {
                    committed.set(true);
                    clock.now.set(4010);
                } else if committed.get()
                    && b.trace.last() == Some(&(Kind::Readback, Phase::Delivered))
                {
                    clock.now.set(4005);
                }
            }
            false
        })));
        let association = durable::Reservation {
            operation: label("rollback op"),
            plan: label("rollback plan"),
            purpose: label("rollback purpose"),
        };
        assert_eq!(
            advance(&backend, original.reserve_once(association.clone())),
            Err(Failure::Clock),
            "post-CAS observation floor was forgotten"
        );
        assert!(seen.get());
        assert!(advance(&backend, original.reserve_once(association)).is_err());
        advance(&backend, original.close()).unwrap();
        return;
    }
    if mode == 63 {
        let record = backend.borrow().record.clone();
        let association = durable::Reservation {
            operation: label("undurable operation"),
            plan: label("undurable plan"),
            purpose: label("undurable purpose"),
        };
        fail_entropy.set(true);
        assert_eq!(
            advance(&backend, original.reserve_once(association.clone())),
            Err(Failure::Entropy)
        );
        fail_entropy.set(false);
        assert!(
            advance(&backend, original.reserve_once(association)).is_err(),
            "undurable reservation retry returned success"
        );
        assert!(backend.borrow().record == record);
        advance(&backend, original.close()).unwrap();
        return;
    }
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
    if mode == 64 {
        let record = backend.borrow().record.clone();
        let association = durable::SignedDeposit {
            transaction: deposit,
            wire: label("undurable wire"),
        };
        fail_entropy.set(true);
        assert_eq!(
            advance(&backend, original.signed_deposit_once(association.clone())),
            Err(Failure::Entropy)
        );
        fail_entropy.set(false);
        assert!(
            advance(&backend, original.signed_deposit_once(association)).is_err(),
            "undurable Signed deposit retry returned success"
        );
        assert!(backend.borrow().record == record);
        advance(&backend, original.close()).unwrap();
        return;
    }
    advance(
        &backend,
        original.signed_deposit_once(durable::SignedDeposit {
            transaction: deposit,
            wire: label("actual synthetic Signed wire association"),
        }),
    )
    .unwrap();
    let request = original.wow_request().unwrap();
    assert_eq!(request["transaction32"], hex::encode(deposit));
    assert!(request["realGlobalIndex"].is_null() && request["priorHeight"].is_null());
    let nonring = original.test_capsule().test_wow_evidence(false);
    let expected = {
        let view =
            crate::basicswap::protocol_vault_async::wow_settlement::Capsule::FollowerRefundSpend(
                original.test_capsule(),
            )
            .view();
        let verified =
            crate::basicswap::protocol_vault_async::wow_settlement::wow_deposit_evidence::admit(
                &view, &nonring,
            )
            .unwrap();
        (verified.global_index(), verified.anchor().height)
    };
    let before = backend.borrow().writes.len();
    let observed = advance(&backend, original.observe_deposit(&nonring)).unwrap();
    assert_eq!(observed["realGlobalIndex"], expected.0.to_string());
    assert_eq!(observed["priorHeight"], expected.1.to_string());
    assert!(backend.borrow().writes.len() > before);
    let saved = backend.borrow().record.clone();
    let repeated = advance(&backend, original.observe_deposit(&nonring)).unwrap();
    assert_eq!(observed, repeated);
    assert!(backend.borrow().record == saved);
    if mode == 77 {
        let before = backend.borrow().record.clone();
        let computations = follower_claim::recovery_completions().len();
        assert_eq!(unrelated.len(), 2);
        for frame in unrelated { assert!(!original.release_for_trade(frame).unwrap()); }
        assert!(original.release_for_trade(release).unwrap());
        assert!(original.release_for_trade(b"malformed").is_err());
        assert!(backend.borrow().record == before);
        assert_eq!(computations, follower_claim::recovery_completions().len());
    }
    let archived = original.archive().unwrap();
    assert_eq!(archived.schema, 1);
    assert_eq!(original.metadata().unwrap(), archived.metadata_json);
    assert_eq!(
        original
            .authenticate_export(&locator, &archived.checkpoint)
            .unwrap(),
        archived.metadata_json
    );
    let mut corrupted = archived.checkpoint.clone();
    corrupted[30] ^= 1;
    assert!(original.authenticate_export(&locator, &corrupted).is_err());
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
    let mut recovery_draws = Rc::new(Cell::new(0));
    let mut rng = Rng::new(Rc::clone(&recovery_draws));
    rng.counter = 90000;
    // Restore after the message lease has expired but before the CSV safety
    // margin. A wall clock of 200000 would already be past that margin.
    const RESTORED_AT: u64 = 180_000;
    let mut recovery_ctx = lease(locator.clone(), RESTORED_AT);
    let mut backends = [
        Rc::clone(&setup.outbox),
        Rc::clone(&setup.protocol),
        Rc::clone(&backend),
    ];
    if mode == 66 {
        let calls = Rc::new(Cell::new(0));
        let count = Rc::clone(&calls);
        let clock = Rc::clone(&recovery_ctx);
        recovery_ctx.hook.replace(Some(Box::new(move || {
            let n = count.get() + 1;
            count.set(n);
            if n == 2 {
                clock.now.set(200100);
            }
            if n == 3 {
                clock.now.set(200050);
            }
            false
        })));
    }
    let stores = [
        FakeStore(Rc::clone(&setup.outbox)),
        FakeStore(Rc::clone(&setup.protocol)),
        FakeStore(Rc::clone(&backend)),
    ];
    let restored = drive_all(
        &backends,
        owner::Owner::restore(
            stores,
            Rc::clone(&recovery_ctx),
            setup.root.clone(),
            locator.clone(),
            rng,
        ),
    );
    if mode == 66 {
        assert!(
            matches!(
                restored,
                Err(owner::RestoreFailure {
                    primary: Failure::Clock,
                    ..
                })
            ),
            "intermediate restore clock rollback accepted"
        );
        assert!(backends.iter().all(|b| {
            let b = b.borrow();
            b.revoked && b.jobs.is_empty() && b.own_fence.is_none()
        }));
        return;
    }
    let mut recovered = restored.unwrap();
    if mode == 77 {
        let before = backend.borrow().record.clone();
        let computations = follower_claim::recovery_completions().len();
        for frame in unrelated.iter().cycle().take(4) { assert!(!recovered.release_for_trade(frame).unwrap()); }
        assert!(recovered.release_for_trade(release).unwrap());
        assert!(backend.borrow().record == before);
        assert_eq!(computations, follower_claim::recovery_completions().len());
        // Matching the encrypted release cannot bypass the deposit evidence requirement.
        assert!(advance(&backend, recovered.prepare_claim(release, fresh.to_string().as_bytes(), b"{}")).is_err());
        assert!(backend.borrow().record == before);
        assert_eq!(computations, follower_claim::recovery_completions().len());
        advance(&backend, recovered.prepare_claim(release, fresh.to_string().as_bytes(), &wow)).unwrap();
        assert!(follower_claim::recovery_completions().len() > computations);
        drive_all(&backends, recovered.close()).unwrap();
        return;
    }
    // Each final projection callback revokes a different actual held namespace.
    for index in 0..3 {
        let calls = Rc::new(Cell::new(0));
        let count = Rc::clone(&calls);
        let target = Rc::clone(&backends[index]);
        recovery_ctx.hook.replace(Some(Box::new(move || {
            let n = count.get() + 1;
            count.set(n);
            if n == 2 {
                target.borrow_mut().revoked = true;
            }
            false
        })));
        assert!(
            recovered.metadata().is_err(),
            "final callback revoked a namespace but metadata escaped"
        );
        drive_all(&backends, recovered.close()).unwrap();
        backends = backends.each_ref().map(|b| {
            Rc::new(RefCell::new(
                b.borrow_mut().restart_after_known_release().unwrap(),
            ))
        });
        recovery_ctx = lease(locator.clone(), RESTORED_AT);
        recovery_draws = Rc::new(Cell::new(0));
        let mut rng = Rng::new(Rc::clone(&recovery_draws));
        rng.counter = 91000 + index as u64 * 1000;
        recovered = drive_all(
            &backends,
            owner::Owner::restore(
                backends.each_ref().map(|b| FakeStore(Rc::clone(b))),
                Rc::clone(&recovery_ctx),
                setup.root.clone(),
                locator.clone(),
                rng,
            ),
        )
        .unwrap();
    }
    assert!(advance(
        &backends[2],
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
    {
        let native = recovered.test_capsule();
        let prior = ltc_evidence::LtcAnchor {
            height: 105,
            hash: bitcoin::BlockHash::from_str(initial["tip"]["hash"].as_str().unwrap())
                .unwrap()
                .to_byte_array(),
            source: hash(b"synthetic-selected-Fulcrum-source"),
        };
        let source = native
            .chain(claim_chain.to_string().as_bytes(), &prior)
            .unwrap();
        let lock =
            ltc_evidence::raw_transaction(source.source.lock.as_ref().unwrap(), 105, true).unwrap();
        let (_, birth) = ltc_evidence::confirmed(
            &lock,
            &ltc_evidence::LtcTip {
                height: "105".into(),
                median_time: source.mtp.to_string(),
            },
            6,
        )
        .unwrap();
        let maturity = birth + ltc_evidence::csv_seconds(graph.refund.input[0].sequence).unwrap();
        if mode == 73 {
            let before = chain_times(&graph, None, None, 116, Some(&initial), false, Some((maturity-1) as u32));
            let at = chain_times(&graph, None, None, 116, Some(&initial), false, Some(maturity as u32));
            let earlier = native.chain(before.to_string().as_bytes(), &prior).unwrap();
            assert!(native.mature_refund(&earlier).is_err());
            let mature = native.chain(at.to_string().as_bytes(), &prior).unwrap();
            assert_eq!(native.mature_refund(&mature).unwrap(), refund);
            let mut no_unspent=at.clone();no_unspent["unspent"]["lock"]["rows"]=json!([]);
            let parsed=native.chain(no_unspent.to_string().as_bytes(),&prior).unwrap();assert!(native.mature_refund(&parsed).is_err());
            let mut competing=at.clone();competing["claim"]=competing["lock"].clone();
            let parsed=native.chain(competing.to_string().as_bytes(),&prior).unwrap();assert!(native.mature_refund(&parsed).is_err());
            let mut reorg=at.clone();reorg["prior_anchor"]["hash"]=json!("22".repeat(32));assert!(native.chain(reorg.to_string().as_bytes(),&prior).is_err());
            let refund_source=chain(&graph,Some(refund),None,240,Some(&initial),true);
            let parsed=native.chain(refund_source.to_string().as_bytes(),&prior).unwrap();
            let raw=parsed.source.refund.as_ref().unwrap();let checked=ltc_evidence::raw_transaction(raw,parsed.anchor.height,true).unwrap();
            let (_,refund_birth)=ltc_evidence::confirmed(&checked,&ltc_evidence::LtcTip{height:parsed.anchor.height.to_string(),median_time:parsed.mtp.to_string()},6).unwrap();
            let (admitted,original)=native.open_original().unwrap();
            let (_,_,canonical)=follower_claim::canonical_graph(&original,&admitted).unwrap();
            let swipe_maturity=refund_birth+ltc_evidence::csv_seconds(canonical.swipe.input[0].sequence).unwrap();
            for offset in [1,0] {let source=chain_times(&graph,Some(refund),None,240,Some(&initial),true,Some((swipe_maturity-offset) as u32));let parsed=native.chain(source.to_string().as_bytes(),&prior).unwrap();assert_eq!(native.swipe_recipe(&parsed).is_ok(),offset==0);}
            assert!(advance(&backend, recovered.prepare_refund(before.to_string().as_bytes(), &wow)).is_err());
            advance(&backend, recovered.prepare_refund(at.to_string().as_bytes(), &wow)).unwrap();
            let mut again = at.clone(); again["prior_anchor"] = anchor(&at);
            let digest = advance(&backend, recovered.begin_effect(durable::EffectKind::Refund, again.to_string().as_bytes(), &wow)).unwrap();
            let first = recovered.take_effect(durable::EffectKind::Refund, digest).unwrap().into_wire();
            assert_eq!(first, refund);
            advance(&backend, recovered.finish_effect(durable::EffectKind::Refund, durable::Outcome::Unknown)).unwrap();
            assert_retry_identity!(recovered, Refund, first);
            let second_digest = advance(&backend, recovered.retry_effect(durable::EffectKind::Refund, again.to_string().as_bytes(), &wow)).unwrap();
            assert_eq!(second_digest, digest);
            let second = recovered.take_effect(durable::EffectKind::Refund, second_digest).unwrap().into_wire();
            assert_eq!(second, first);
            advance(&backend, recovered.close()).unwrap();
            return;
        }
        let cutoff = maturity - ltc_evidence::RELEASE_MARGIN_SECONDS;
        assert!(native.verify_lock_branch(&source, 200_000).is_err());
        assert!(native.verify_lock_branch(&source, RESTORED_AT).is_ok());
        for offset in [0, 1] {
            let raw = chain_times(
                &graph,
                None,
                None,
                116,
                Some(&initial),
                false,
                Some((cutoff - offset) as u32),
            );
            let actual = native.chain(raw.to_string().as_bytes(), &prior).unwrap();
            assert_eq!(native.verify_lock_branch(&actual, cutoff - 1).is_ok(), offset == 1);
            assert!(native.verify_lock_branch(&actual, cutoff).is_err());
        }
    }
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
        recovery_ctx = lease(locator.clone(), RESTORED_AT);
        let stores = backends.each_ref().map(|b| FakeStore(Rc::clone(b)));
        recovery_draws = Rc::new(Cell::new(0));
        let mut rng = Rng::new(Rc::clone(&recovery_draws));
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
    let identity = recovered
        .economic_identity(&owner::EconomicMutation::Dispatch(durable::EffectKind::Claim))
        .unwrap().unwrap();
    assert!(recovered.economic_identity(&owner::EconomicMutation::ObserveDeposit).unwrap().is_none());
    let key = requester_owner_keys::recovery_protector(
        &setup.root,
        locator.wallet,
        locator.scope,
        locator.session,
    );
    let record = backend.borrow().record.clone().unwrap();
    let actual = durable::State::decode(&record, &key, &locator).unwrap();
    let wire = actual.wire(durable::EffectKind::Claim).unwrap();
    let tx: Transaction = deserialize(wire).unwrap();
    assert_eq!(identity.0, hex::encode(hash(wire)));
    assert_eq!(identity.1, tx.compute_txid().to_string());
    // The observation is read-only and binds the actual retained signed wire and graph.
    let mut credit = claim_chain.clone();
    credit["prior_anchor"] = anchor(&claim_chain);
    let before_credit = backend.borrow().record.clone();
    let receipt = recovered.claim_credit_receipt().unwrap();
    let waiting = receipt.observe(credit.to_string().as_bytes()).unwrap();
    assert_eq!(waiting["status"], "waiting");
    assert_eq!(waiting["transaction32"], tx.compute_txid().to_string());
    assert_eq!(waiting["wireDigest32"], hex::encode(hash(wire)));
    assert_eq!(backend.borrow().record, before_credit);
    credit["claim"] = json!({"transaction":tx.compute_txid().to_string(),"raw":hex::encode(wire),"inclusion":null,"birth_previous_headers":[]});
    assert_eq!(receipt.observe(credit.to_string().as_bytes()).unwrap()["confirmations"],0);
    credit["claim"]["raw"] = json!("00");
    assert!(receipt.observe(credit.to_string().as_bytes()).is_err());
    credit["claim"]["raw"] = json!(hex::encode(wire));
    let header = bitcoin::block::Header {
        version: bitcoin::block::Version::ONE,
        prev_blockhash: bitcoin::BlockHash::all_zeros(),
        merkle_root: bitcoin::TxMerkleNode::from_byte_array(tx.compute_txid().to_byte_array()),
        time: 10000, bits: bitcoin::CompactTarget::from_consensus(0x1e0ffff0), nonce: 0,
    };
    credit["claim"]["inclusion"] = json!({"height":"100","header":hex::encode(serialize(&header)),
        "block_hash":header.block_hash().to_string(),"position":"0","merkle":[]});
    credit["claim"]["inclusion"]["height"] = json!("101");
    let immature = receipt.observe(credit.to_string().as_bytes()).unwrap();
    assert_eq!(immature["status"], "waiting");
    assert_eq!(immature["confirmations"], 5);
    credit["claim"]["inclusion"]["height"] = json!("100");
    let included_credit = credit.to_string();
    let verified = receipt.observe(included_credit.as_bytes()).unwrap();
    assert_eq!(verified["status"], "verified");
    assert_eq!(verified["confirmations"], 6);
    assert_eq!(verified["receivedAtoms"], tx.output[0].value.to_sat().to_string());
    let input = graph.lock.output[tx.input[0].previous_output.vout as usize].value.to_sat();
    assert_eq!(verified["feeAtoms"], (input - tx.output[0].value.to_sat()).to_string());
    assert_eq!(verified["chainworkVerified"], false);
    let mut reorg = credit.clone();
    reorg["prior_anchor"]["hash"] = json!("22".repeat(32));
    assert!(receipt.observe(reorg.to_string().as_bytes()).is_err());
    credit["claim"]["inclusion"]["merkle"] = json!(["11".repeat(32)]);
    assert!(receipt.observe(credit.to_string().as_bytes()).is_err());
    assert_eq!(backend.borrow().record, before_credit);
    let claim_intent = advance(
        &backend,
        recovered.begin_effect(
            durable::EffectKind::Claim,
            claim_chain.to_string().as_bytes(),
            &wow,
        ),
    )
    .unwrap();
    if mode == 65 {
        backend.borrow_mut().fault = Fault::UnknownAfterCommit;
        assert!(advance(
            &backend,
            recovered.finish_effect(durable::EffectKind::Claim, durable::Outcome::Unknown)
        )
        .is_err());
        assert!(recovered
            .take_effect(durable::EffectKind::Claim, claim_intent)
            .is_err());
        drive_all(&backends, recovered.close()).unwrap();
        return;
    }
    if mode == 72 || mode == 74 || mode == 75 {
        let before_latch=backend.borrow().record.clone();
        assert!(advance(&backend,recovered.retry_effect(durable::EffectKind::Claim,claim_chain.to_string().as_bytes(),&wow)).is_err());
        assert_eq!(backend.borrow().record,before_latch);
        let first = recovered.take_effect(durable::EffectKind::Claim, claim_intent).unwrap().into_wire();
        advance(&backend, recovered.finish_effect(durable::EffectKind::Claim, durable::Outcome::Unknown)).unwrap();
        let mut again = claim_chain.clone(); again["prior_anchor"] = anchor(&claim_chain);
        if mode == 74 {
            let key = requester_owner_keys::recovery_protector(&setup.root, locator.wallet, locator.scope, locator.session);
            let current_raw=backend.borrow().record.clone().unwrap();
            let current=durable::State::decode(&current_raw,&key,&locator).unwrap();
            // A current V1-version write can include the newer optional deadline;
            // the preserved old decoder must refuse that unknown field.
            let mut legacy_json=serde_json::to_value(&current).unwrap();
            assert!(legacy_json.as_object_mut().unwrap().remove("deadline_observation").is_some());
            assert!(crate::basicswap::protocol_vault_async::state_follower_recovery_v1_fixture::State::decode(&current_raw,&key,&locator).is_err());
            assert_eq!(legacy_json["version"],1);
            assert!(legacy_json["effects"].as_array().unwrap().iter().all(|row|row.get("attempts").is_none()));
            // Construct actual old-format ciphertext with the retained V1 encoder.
            let mut legacy:crate::basicswap::protocol_vault_async::state_follower_recovery_v1_fixture::State=serde_json::from_value(legacy_json.clone()).unwrap();
            let mut legacy_rng=Rng::new(Rc::new(Cell::new(0)));legacy_rng.counter=97000;
            let legacy_raw=legacy.encode(&key,&mut legacy_rng).unwrap();
            assert!(crate::basicswap::protocol_vault_async::state_follower_recovery_v1_fixture::State::decode(&legacy_raw,&key,&locator).is_ok());
            assert_eq!(durable::State::decode(&legacy_raw,&key,&locator).unwrap().wire(durable::EffectKind::Claim).unwrap(),first);
            // Install the old wire only in the released synthetic store, then
            // restore the real owner so its expected digest binds those bytes.
            drive_all(&backends,recovered.close()).unwrap();
            backends=backends.each_ref().map(|b|Rc::new(RefCell::new(b.borrow_mut().restart_after_known_release().unwrap())));
            backend=Rc::clone(&backends[2]);backend.borrow_mut().record=Some(legacy_raw.clone());
            recovery_ctx=lease(locator.clone(),RESTORED_AT);recovery_draws=Rc::new(Cell::new(0));
            let mut restore_rng=Rng::new(Rc::clone(&recovery_draws));restore_rng.counter=98000;
            recovered=drive_all(&backends,owner::Owner::restore(backends.each_ref().map(|b|FakeStore(Rc::clone(b))),
                Rc::clone(&recovery_ctx),setup.root.clone(),locator.clone(),restore_rng)).unwrap();
            assert_eq!(backend.borrow().record.as_ref().unwrap(),&legacy_raw);
            backend.borrow_mut().fault=Fault::UnknownAfterCommit;
            assert!(advance(&backend,recovered.retry_effect(durable::EffectKind::Claim,again.to_string().as_bytes(),&wow)).is_err());
            assert!(recovered.take_effect(durable::EffectKind::Claim,claim_intent).is_err());
            let migrated_raw=backend.borrow().record.clone().unwrap();
            let stored=durable::State::decode(&migrated_raw,&key,&locator).unwrap();
            assert!(crate::basicswap::protocol_vault_async::state_follower_recovery_v1_fixture::State::decode(&migrated_raw,&key,&locator).is_err());
            // Exercise the owning fenced-store CAS against the stale V1 digest,
            // even granting the synthetic attacker the currently held fence.
            let (namespace,fence)={let b=backend.borrow();(b.namespace.unwrap(),b.fence)};
            let mut stale=command(Kind::Commit,namespace,fence,OperationId(987654));
            stale.expected=Some(hash(&legacy_raw));stale.next=Some(NextRecord::new(legacy_raw.clone()).unwrap());
            assert!(matches!(backend.borrow_mut().apply(&mut stale),Err(StoreError::Conflict)));
            assert_eq!(backend.borrow().record.as_ref().unwrap(),&migrated_raw);
            let migrated_json=serde_json::to_value(&stored).unwrap();
            assert_eq!(migrated_json["version"],2);
            // The previous V1 effect schema denied every unknown field.  This
            // synthetic mirror checks the actual encoded V2 effect is refused.
            #[derive(serde::Deserialize)]
            #[serde(deny_unknown_fields)]
            struct V1Effect { #[allow(dead_code)] kind: Value, #[allow(dead_code)] digest: Value, #[allow(dead_code)] outcome: Value }
            let original_effect=legacy_json["effects"].as_array().unwrap()[0].clone();
            let migrated_effect=migrated_json["effects"].as_array().unwrap()[0].clone();
            assert!(serde_json::from_value::<V1Effect>(original_effect).is_ok());
            assert!(serde_json::from_value::<V1Effect>(migrated_effect).is_err());
            assert_eq!(stored.wire(durable::EffectKind::Claim).unwrap(),first);
            drive_all(&backends,recovered.close()).unwrap();
            assert!(backend.borrow_mut().restart_after_known_release().is_err(), "uncertain storage fence must not be treated as retired");
            return;
        }
        if mode == 75 {
            let writes=backend.borrow().writes.len();let watched=Rc::clone(&backend);
            recovery_ctx.hook.replace(Some(Box::new(move||{let b=watched.borrow();b.writes.len()>writes && b.trace.last()==Some(&(Kind::Readback,Phase::Delivered)) && b.jobs.is_empty()})));
            assert!(advance(&backend,recovered.retry_effect(durable::EffectKind::Claim,again.to_string().as_bytes(),&wow)).is_err());
            assert!(recovered.take_effect(durable::EffectKind::Claim,claim_intent).is_err());
            let key=requester_owner_keys::recovery_protector(&setup.root,locator.wallet,locator.scope,locator.session);
            let stored=durable::State::decode(&backend.borrow().record.clone().unwrap(),&key,&locator).unwrap();
            assert_eq!(stored.wire(durable::EffectKind::Claim).unwrap(),first);
            drive_all(&backends,recovered.close()).unwrap();return;
        }
        assert_retry_identity!(recovered, Claim, first);
        let before_computations = follower_claim::recovery_completions().len();
        for _ in 0..10 {
            let digest = advance(&backend, recovered.retry_effect(durable::EffectKind::Claim, again.to_string().as_bytes(), &wow)).unwrap();
            assert_eq!(digest, claim_intent);
            assert_eq!(recovered.take_effect(durable::EffectKind::Claim, digest).unwrap().into_wire(), first);
            advance(&backend, recovered.finish_effect(durable::EffectKind::Claim, durable::Outcome::Unknown)).unwrap();
        }
        assert_eq!(follower_claim::recovery_completions().len(), before_computations);
        let saved = backend.borrow().record.clone();
        let mut reorg = again.clone(); reorg["prior_anchor"]["hash"] = json!("22".repeat(32));
        assert!(advance(&backend, recovered.retry_effect(durable::EffectKind::Claim, reorg.to_string().as_bytes(), &wow)).is_err());
        assert!(advance(&backend, recovered.retry_effect(durable::EffectKind::Claim, again.to_string().as_bytes(), b"{}" )).is_err());
        assert_eq!(backend.borrow().record, saved);
        let key = requester_owner_keys::recovery_protector(&setup.root, locator.wallet, locator.scope, locator.session);
        let raw=backend.borrow().record.clone().unwrap();
        let actual=durable::State::decode(&raw,&key,&locator).unwrap();
        assert_eq!(serde_json::to_value(&actual).unwrap()["version"],2);
        assert_eq!(actual.wire(durable::EffectKind::Claim).unwrap(),first);
        recovery_ctx.active.set(false);
        assert!(advance(&backend, recovered.retry_effect(durable::EffectKind::Claim, again.to_string().as_bytes(), &wow)).is_err());
        assert_eq!(backend.borrow().record, saved);
        advance(&backend, recovered.close()).unwrap();
        return;
    }
    recovery_ctx.now.set(recovery_ctx.now.get() + 30);
    assert!(
        recovered
            .take_effect(durable::EffectKind::Claim, claim_intent)
            .is_err(),
        "stale native claim proof released a wire"
    );
    let swipe_chain = chain(&graph, Some(refund), None, 240, Some(&initial), true);
    advance(
        &backend,
        recovered.prepare_swipe(swipe_chain.to_string().as_bytes(), &wow),
    )
    .unwrap();
    let before = backend.borrow().record.clone();
    let mut swipe_retry = swipe_chain.clone();
    swipe_retry["prior_anchor"] = anchor(&swipe_chain);
    advance(
        &backend,
        recovered.prepare_swipe(swipe_retry.to_string().as_bytes(), &wow),
    )
    .unwrap();
    assert!(backend.borrow().record == before);
    let swipe_intent = advance(
        &backend,
        recovered.begin_effect(
            durable::EffectKind::Swipe,
            swipe_retry.to_string().as_bytes(),
            &wow,
        ),
    )
    .unwrap();
    advance(
        &backend,
        recovered.finish_effect(durable::EffectKind::Swipe, durable::Outcome::Unknown),
    )
    .unwrap();
    assert!(
        recovered
            .take_effect(durable::EffectKind::Swipe, swipe_intent)
            .is_err(),
        "Unknown outcome retained a dispatch latch"
    );
    let protector=requester_owner_keys::recovery_protector(&setup.root,locator.wallet,locator.scope,locator.session);
    let saved=backend.borrow().record.clone().unwrap();let stored=durable::State::decode(&saved,&protector,&locator).unwrap();
    let swipe_wire=stored.wire(durable::EffectKind::Swipe).unwrap().to_vec();
    assert_retry_identity!(recovered, Swipe, swipe_wire);
    let swipe_again=advance(&backend,recovered.retry_effect(durable::EffectKind::Swipe,swipe_retry.to_string().as_bytes(),&wow)).unwrap();
    assert_eq!(swipe_again,swipe_intent);
    assert_eq!(recovered.take_effect(durable::EffectKind::Swipe,swipe_again).unwrap().into_wire(),swipe_wire);
    advance(&backend,recovered.finish_effect(durable::EffectKind::Swipe,durable::Outcome::Unknown)).unwrap();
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
    let canonical = native.refund_spend_wire(refund_spend).unwrap();
    for (changed_refund, changed_spend) in peer_variants {
        let changed = chain(&graph, Some(changed_refund), Some(changed_spend), 250, Some(&swipe_chain), false);
        let parsed = native.chain(changed.to_string().as_bytes(), &prior).unwrap();
        let fresh = native.refund_spend(&parsed).expect("valid same-txid peer witnesses preserve recovery");
        let restored = native.refund_spend_wire(changed_spend).expect("stored history uses the same observed-signature rules");
        assert_eq!(fresh.claim_txid, canonical.claim_txid);
        assert_eq!(fresh.peer_spend.as_slice(), canonical.peer_spend.as_slice());
        assert_eq!(restored.peer_spend.as_slice(), canonical.peer_spend.as_slice());
        let changed = chain(&graph, Some(changed_refund), None, 250, Some(&swipe_chain), true);
        let parsed = native.chain(changed.to_string().as_bytes(), &prior).unwrap();
        native.swipe_recipe(&parsed).expect("valid re-signed refund preserves the timeout branch");
    }
    let mut contradiction = spend_chain.clone();
    contradiction["claim"] = contradiction["refund"].clone();
    let actual = native
        .chain(contradiction.to_string().as_bytes(), &prior)
        .unwrap();
    assert!(native.refund_spend(&actual).is_err());
    assert!(native.swipe_recipe(&actual).is_err());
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
        assert!(native.refund_spend_wire(&serialize(&tx)).is_err(), "stored validator must reject the same invalid witness/body");
    }
    let saved = backend.borrow().record.clone();
    let writes = backend.borrow().writes.len();
    let before = recovery_draws.get();
    let draws = Rc::clone(&recovery_draws);
    recovery_ctx
        .hook
        .replace(Some(Box::new(move || draws.get() > before)));
    assert!(advance(
        &backend,
        recovered.prepare_sweep(spend_chain.to_string().as_bytes(), &wow)
    )
    .is_err());
    assert!(backend.borrow().record == saved);
    assert_eq!(backend.borrow().writes.len(), writes);
    let draw_count = recovery_draws.get();
    assert!(advance(
        &backend,
        recovered.prepare_sweep(spend_chain.to_string().as_bytes(), &wow)
    )
    .is_err());
    assert_eq!(recovery_draws.get(), draw_count);
    drive_all(&backends, recovered.close()).unwrap();
    backends = backends.each_ref().map(|b| {
        Rc::new(RefCell::new(
            b.borrow_mut().restart_after_known_release().unwrap(),
        ))
    });
    backend = Rc::clone(&backends[2]);
    recovery_ctx = lease(locator.clone(), RESTORED_AT + 30);
    recovery_draws = Rc::new(Cell::new(0));
    let mut rng = Rng::new(Rc::clone(&recovery_draws));
    rng.counter = 99000;
    recovered = drive_all(
        &backends,
        owner::Owner::restore(
            backends.each_ref().map(|b| FakeStore(Rc::clone(b))),
            Rc::clone(&recovery_ctx),
            setup.root.clone(),
            locator.clone(),
            rng,
        ),
    )
    .unwrap();
    if mode == 67 {
        backend.borrow_mut().fault = Fault::UnknownAfterCommit;
        assert!(advance(
            &backend,
            recovered.prepare_sweep(spend_chain.to_string().as_bytes(), &wow)
        )
        .is_err());
        let key = requester_owner_keys::recovery_protector(
            &setup.root,
            locator.wallet,
            locator.scope,
            locator.session,
        );
        let raw = backend.borrow().record.clone().unwrap();
        let actual = durable::State::decode(&raw, &key, &locator).unwrap();
        assert!(
            actual.sweep_started
                && !actual.sweep_prepared.is_empty()
                && actual.sweep_signed.is_empty()
        );
        let draws = recovery_draws.get();
        assert!(advance(
            &backend,
            recovered.prepare_sweep(spend_chain.to_string().as_bytes(), &wow)
        )
        .is_err());
        assert!(advance(&backend, recovered.sign_sweep()).is_err());
        assert_eq!(recovery_draws.get(), draws);
        drive_all(&backends, recovered.close()).unwrap();
        assert!(backend.borrow_mut().restart_after_known_release().is_err());
        return;
    }
    advance(
        &backend,
        recovered.prepare_sweep(spend_chain.to_string().as_bytes(), &wow),
    )
    .unwrap();
    let result = advance(&backend, recovered.sign_sweep());
    assert!(
        result.is_ok(),
        "sweep signing {:?}; checkpoint serialized bytes {}",
        result.err(),
        recovered.test_size()
    );
    let signed = backend.borrow().record.clone();
    advance(&backend, recovered.sign_sweep()).unwrap();
    assert!(backend.borrow().record == signed);
    // Inclusion must bind the live owner and exact retained wire; it is not terminal authority.
    let protector = requester_owner_keys::recovery_protector(&setup.root, locator.wallet, locator.scope, locator.session);
    let signed_state = durable::State::decode(signed.as_ref().unwrap(), &protector, &locator).unwrap();
    let sweep_wire = signed_state.wire(durable::EffectKind::WowSweep).unwrap();
    let view = super::wow_settlement::Capsule::FollowerRefundSpend(recovered.test_capsule()).view();
    let sweep_source = super::wow_settlement::wow_deposit_evidence::synthetic_sweep_inclusion(&view, sweep_wire);
    let request = recovered.sweep_inclusion_request().unwrap();
    let supplied: Value = serde_json::from_slice(&sweep_source).unwrap();
    assert_eq!(request["transaction"], supplied["transaction"]);
    assert!(request["prior_tip_height"].as_u64().unwrap() > 0);
    let inclusion = recovered.observe_sweep_inclusion(&sweep_source).unwrap();
    recovered.check_sweep_owner_binding(&inclusion).unwrap();
    let mut wrong: Value = serde_json::from_slice(&sweep_source).unwrap();
    wrong["transaction_blob"] = json!("00");
    assert!(recovered.observe_sweep_inclusion(wrong.to_string().as_bytes()).is_err());
    wrong = serde_json::from_slice(&sweep_source).unwrap();
    wrong["tip_hash"] = json!("ff".repeat(32));
    assert!(recovered.observe_sweep_inclusion(wrong.to_string().as_bytes()).is_err());
    wrong = serde_json::from_slice(&sweep_source).unwrap();
    wrong["transaction"] = json!("11".repeat(32));
    assert!(recovered.observe_sweep_inclusion(wrong.to_string().as_bytes()).is_err());
    wrong = serde_json::from_slice(&sweep_source).unwrap();
    wrong["inclusion_height"] = wrong["tip_height"].clone();
    assert!(recovered.observe_sweep_inclusion(wrong.to_string().as_bytes()).is_err());
    wrong = serde_json::from_slice(&sweep_source).unwrap();
    wrong["blocks"] = json!([]);
    assert!(recovered.observe_sweep_inclusion(wrong.to_string().as_bytes()).is_err());
    assert_eq!(backend.borrow().record, signed);
    let mut renewed = spend_chain.clone();
    renewed["prior_anchor"] = json!({"height":spend_chain["tip"]["height"],"hash":spend_chain["tip"]["hash"],"hex":spend_chain["tip"]["headers"].as_array().unwrap().last().unwrap()["hex"]});
    if let Some((changed_refund, changed_spend)) = peer_variants.last() {
        renewed["refund"]["raw"] = hex::encode(changed_refund).into();
        renewed["refund_spend"]["raw"] = hex::encode(changed_spend).into();
    }
    let first = advance(
        &backend,
        recovered.begin_effect(
            durable::EffectKind::WowSweep,
            renewed.to_string().as_bytes(),
            &wow,
        ),
    )
    .unwrap();
    assert_ne!(first, [0; 32]);
    assert!(recovered.check_sweep_owner_binding(&inclusion).is_err());
    let protector = requester_owner_keys::recovery_protector(&setup.root, locator.wallet, locator.scope, locator.session);
    let checkpoint = backend.borrow().record.clone().unwrap();
    let retained = durable::State::decode(&checkpoint, &protector, &locator).unwrap();
    assert_eq!(retained.refund_spend, refund_spend, "fresh peer witness must not rewrite the signed sweep's original proof");
    let dispatched = recovered
        .take_effect(durable::EffectKind::WowSweep, first)
        .unwrap();
    assert_eq!(dispatched.digest, first);
    assert_eq!(dispatched.local_id, request["transaction"]);
    let first_wire=dispatched.into_wire();
    assert!(!first_wire.is_empty());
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
    assert_retry_identity!(recovered, WowSweep, first_wire);
    let retry=advance(&backend,recovered.retry_effect(durable::EffectKind::WowSweep,renewed.to_string().as_bytes(),&wow)).unwrap();
    assert_eq!(retry,first);
    assert_eq!(recovered.take_effect(durable::EffectKind::WowSweep,retry).unwrap().into_wire(),first_wire);
    advance(&backend,recovered.finish_effect(durable::EffectKind::WowSweep,durable::Outcome::Unknown)).unwrap();
    recovery_ctx.now.set(recovery_ctx.until.get() + 3601);
    assert!(recovered.archive().is_err());
    assert_eq!(receipt.observe(included_credit.as_bytes()).unwrap(), verified);
    assert!(receipt.observe(reorg.to_string().as_bytes()).is_err());
    assert!(receipt.observe(credit.to_string().as_bytes()).is_err());
    advance(&backend, recovered.close()).unwrap();
}

fn anchor(source: &Value) -> Value {
    json!({"height":source["tip"]["height"],"hash":source["tip"]["hash"],"hex":source["tip"]["headers"].as_array().unwrap().last().unwrap()["hex"]})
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
    for variant in 0..14 {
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
            10 => value["swipe_signed"] = json!([1, 2, 3]),
            11 => value["sweep_started"] = json!(true),
            12 => {
                let mut address = monero_base58::decode_check(
                    value["capsule"]["policy"]["wow_destination"]
                        .as_str()
                        .unwrap(),
                )
                .unwrap();
                address[2..34].fill(0);
                value["capsule"]["policy"]["wow_destination"] =
                    monero_base58::encode_check(address).into();
            }
            13 => {
                let mut source: Value =
                    serde_json::from_str(value["capsule"]["fresh_ltc_raw"].as_str().unwrap())
                        .unwrap();
                source.as_object_mut().unwrap().remove("refund_spend");
                source.as_object_mut().unwrap().remove("swipe");
                value["capsule"]["fresh_ltc_raw"] = source.to_string().into();
            }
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

#[test]
fn original_recovery_unknown_outcome_clears_latch_even_when_ack_lost() {
    original_follower_chain(65, true);
}
#[test]
fn original_recovery_stage_rejects_intermediate_clock_rollback() {
    original_follower_chain(66, true);
}

#[test]
fn original_recovery_unknown_prepared_ack_never_regenerates() {
    original_follower_chain(67, true);
}

#[test]
fn original_recovery_post_cas_clock_floor_survives_readback() {
    original_follower_chain(68, true);
}

#[test]
fn original_recovery_metadata_uses_authenticated_immutable_projection() {
    original_follower_chain(69, true);
}

#[test]
fn original_recovery_combined_funding_metadata_rechecks_freshness() {
    original_follower_chain(70, true);
}

fn mutate_metadata_input(value: &mut Value) -> bool {
    match value {
        Value::Number(number) => {
            let Some(n) = number.as_u64() else {
                return false;
            };
            *value = json!(if n < 255 { n + 1 } else { n - 1 });
            true
        }
        Value::String(text) => {
            let size = text.chars().next().map_or(0, char::len_utf8);
            let replacement = if text.starts_with('A') { "B" } else { "A" };
            text.replace_range(..size, replacement);
            true
        }
        Value::Bool(value) => {
            *value = !*value;
            true
        }
        Value::Array(values) => values.iter_mut().any(mutate_metadata_input),
        Value::Object(values) => values.values_mut().any(mutate_metadata_input),
        Value::Null => false,
    }
}

#[test]
fn follower_retains_exact_claim_across_retries() { original_follower_chain(72, true); }
#[test]
fn follower_refund_requires_first_csv_and_retries_exact_wire() { original_follower_chain(73, true); }

#[test]
fn follower_retry_unknown_commit_retains_wire_and_refuses_uncertain_fence() { original_follower_chain(74, true); }

#[test]
fn follower_retry_post_readback_stale_owner_releases_no_wire() { original_follower_chain(75, true); }

#[test]
fn follower_exact_swipe_and_wow_sweep_retries() { original_follower_chain(76, true); }
