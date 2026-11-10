//! Fixed elapsed-time synthetic exchange, no candidate or producer byte output.
use super::leader::run;
use super::refund::{retained_exchange, RetainedExchange};
use super::*;
fn setup() -> RetainedExchange {
    setup_with(retained_exchange())
}
fn setup_with(h: RetainedExchange) -> RetainedExchange {
    run(
        &h.leader.backend,
        h.leader
            .vault
            .begin(Request::AdmitLeaderRecovery {
                frame: h.msg.envelope.bytes.clone(),
            })
            .unwrap(),
    )
    .unwrap();
    run(
        &h.leader.backend,
        h.leader
            .vault
            .begin(Request::MaterializeLeaderRecovery)
            .unwrap(),
    )
    .unwrap();
    h.advance_lock_spend_clock();
    h
}
fn admit(h: &RetainedExchange) -> Result<PublicResult> {
    run(
        &h.leader.backend,
        h.leader.vault.begin(Request::AdmitLockSpend)?,
    )
}
fn prepare(h: &RetainedExchange) -> Result<PublicResult> {
    run(
        &h.leader.backend,
        h.leader.vault.begin(Request::MaterializeLockSpend)?,
    )
}
fn complete() -> ([u8; 32], String) {
    complete_with(&setup(), 7)
}
fn complete_with(h: &RetainedExchange, expected_version: u64) -> ([u8; 32], String) {
    let (namespace, fence, key, revision) = {
        let e = h.leader.vault.0.engine.borrow();
        let e = e.as_ref().unwrap();
        let StateEngine::LeaderRecoveryV5(v) = &e.flavor else {
            panic!("V5")
        };
        (
            e.namespace(),
            e.grant.as_ref().unwrap().fence(),
            v.state.own.public.clone(),
            e.revision.unwrap(),
        )
    };
    admit(h).unwrap();
    let PublicResult::LockSpendPrepared(result) = prepare(h).unwrap() else {
        panic!("metadata")
    };
    let e = h.leader.vault.0.engine.borrow();
    let e = e.as_ref().unwrap();
    let StateEngine::LeaderLockSpendV6(v) = &e.flavor else {
        panic!("V6")
    };
    assert_eq!(namespace, e.namespace());
    assert_eq!(fence, e.grant.as_ref().unwrap().fence());
    assert_eq!(key, v.state.previous.own.public);
    assert_eq!(revision, v.state.binding.source_v5);
    assert_eq!(v.state.binding.sent, 200);
    assert!(v.state.binding.sent > v.state.previous.binding.sent);
    assert!(v.state.binding.expires > v.state.binding.deadline);
    let p = v.state.prepared.as_ref().unwrap();
    p.validate(&v.state, &e.session).unwrap();
    assert_eq!(v.state.previous.own.context.maker.terms().protocol_version, expected_version);
    assert_eq!(p.compact.len(), if expected_version == 8 { 97 } else { 64 });
    if expected_version == 8 {
        #[cfg(test)]
        println!("public-v8-proof {} {} {}", hex::encode(v.state.binding.bid), hex::encode(&v.state.previous.own.public), hex::encode(&p.compact));
        let mut wrong_bid = v.state.binding.bid;
        wrong_bid[0] ^= 1;
        assert!(plain_refund::verify_leader_proof(8, &v.state.previous.own.public, &wrong_bid, &p.compact).is_err());
        assert!(plain_refund::verify_leader_proof(7, &v.state.previous.own.public, &v.state.binding.bid, &p.compact).is_err());
    }
    let observed = run(
        &h.leader.backend,
        state_leader_lock_spend::open_observation(
            &FakeStore(h.leader.backend.clone()),
            &e.protector,
            &v.original.admission,
        ),
    )
    .unwrap();
    assert_eq!(observed.prepared, result.prepared);
    let PublicResult::LockSpendObserved(Some(id)) = run(
        &h.follower.backend,
        h.follower
            .vault
            .begin(Request::ObserveLockSpend {
                frame: p.frame.clone(),
            })
            .unwrap(),
    )
    .unwrap() else {
        panic!("original follower rejected MSG4")
    };
    assert_eq!(id, p.id);
    #[cfg(feature="basicswap-owned-follower")]
    {
        let PublicResult::FollowerLockSpendRetained(receipt)=run(&h.follower.backend,h.follower.vault.begin(Request::RetainFollowerLockSpend{frame:p.frame.clone()}).unwrap()).unwrap()else{panic!("durable follower receipt")};
        assert_eq!(receipt.id,id);assert_eq!(receipt.graph,v.state.binding.graph);
    }

    let mut digest = Sha256::new();
    digest.update(result.operation);
    digest.update(result.graph);
    digest.update(result.prepared);
    digest.update(id);
    let (lock, terms, g) =
        crate::basicswap::protocol_vault_async::leader_lock_spend::graph(&v.state.previous)
            .unwrap();
    let (amount_from, amount_to, fee_from, fee_to, leader_dest, follower_dest) =
        v.state.previous.own.context.lock_spend_public_terms();
    let b = &v.state.binding;
    let packet=serde_json::json!({"schema":1,"kind":"fixed_v6_oracle_v1","b2_hex":hex::encode(&b.b2),"unsigned_lock_hex":hex::encode(bitcoin::consensus::serialize(lock.transaction())),"unsigned_refund_hex":hex::encode(bitcoin::consensus::serialize(&g.refund)),"unsigned_refund_spend_hex":hex::encode(bitcoin::consensus::serialize(&g.refund_spend)),"unsigned_swipe_hex":hex::encode(bitcoin::consensus::serialize(&g.swipe)),"unsigned_claim_hex":hex::encode(&b.claim),"lock_script_hex":hex::encode(terms.lock_script().as_bytes()),"refund_script_hex":hex::encode(terms.refund_script().as_bytes()),"amount_from_atoms":amount_from,"amount_to_atoms":amount_to,"fee_from_per_kvb":fee_from,"fee_to_atomic":fee_to,"leader_destination_hex":hex::encode(leader_dest),"follower_destination_hex":hex::encode(follower_dest),"compact_sha256":hex::encode(hash(&p.compact)),"adaptor_sha256":hex::encode(hash(&p.adaptor)),"msg4_plaintext_sha256":hex::encode(hash(&p.message(b).encode().unwrap())),"prepared_sha256":hex::encode(result.prepared),"candidate_ciphertext_sha256":hex::encode(hash(&p.frame)),"funding_ready":false}).to_string();
    (digest.finalize().into(), packet)
}
#[cfg(test)]
#[test]
fn native_v8_actual_owned_exchange_retains_bid_bound_proof() {
    let h = setup_with(super::refund::retained_exchange_v8());
    complete_with(&h, 8);
}
pub fn end_to_end() -> [u8; 32] {
    complete().0
}
pub fn stock_public() -> String {
    complete().1
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_lock_spend_actual_original_owners() {
        assert_ne!(complete().0, [0; 32]);
    }

    #[test]
    fn native_lock_spend_original_recipient_stock_ttl_and_semantic_expiry() {
        let h = setup();
        admit(&h).unwrap();
        prepare(&h).unwrap();
        let (frame, expires) = {
            let mut engine = h.leader.vault.0.engine.borrow_mut();
            let e = engine.as_mut().unwrap();
            let StateEngine::LeaderLockSpendV6(v) = &mut e.flavor else {
                panic!("V6")
            };
            let payload = v
                .state
                .prepared
                .as_ref()
                .unwrap()
                .stock_fixture_payload(&v.state.binding);
            let mut draft = v
                .original
                .messaging
                .prepare_stock_lock_spend_fixture(&payload, &mut e.rng)
                .unwrap();
            let mut ready = false;
            for _ in 0..245 {
                if draft.advance_work(4096).unwrap() == crate::basicswap::WorkProgress::Ready {
                    ready = true;
                    break;
                }
            }
            assert!(ready);
            let envelope = v
                .original
                .messaging
                .finish(payload.session(), draft, payload.sent(), &mut e.rng)
                .unwrap();
            assert_eq!(envelope.expires(), payload.sent() + 172_800);
            (envelope.as_bytes().to_vec(), envelope.expires())
        };
        let receive = || {
            run(
                &h.follower.backend,
                h.follower
                    .vault
                    .begin(Request::ObserveLockSpend {
                        frame: frame.clone(),
                    })
                    .unwrap(),
            )
        };
        assert!(matches!(
            receive().unwrap(),
            PublicResult::LockSpendObserved(Some(_))
        ));
        h.expire_lock_spend_recipient();
        assert!(h.follower.live.value.get().now < expires);
        let writes = h.follower.backend.borrow().writes.len();
        assert!(receive().is_err());
        assert_eq!(writes, h.follower.backend.borrow().writes.len());
        h.advance_lock_spend_clock();
        assert!(h
            .follower
            .vault
            .begin(Request::ObserveLockSpend { frame })
            .is_err());
    }

    #[test]
    fn native_lock_spend_original_guarded_receive_at_transport_expiry() {
        let h = setup();
        admit(&h).unwrap();
        prepare(&h).unwrap();
        let (frame, sent, expires, deadline) = {
            let engine = h.leader.vault.0.engine.borrow();
            let StateEngine::LeaderLockSpendV6(v) = &engine.as_ref().unwrap().flavor else {
                panic!("V6")
            };
            (
                v.state.prepared.as_ref().unwrap().frame.clone(),
                v.state.binding.sent,
                v.state.binding.expires,
                v.state.binding.deadline,
            )
        };
        assert_eq!(expires.checked_sub(sent), Some(3600));
        assert!(expires > deadline);
        // Unchanged authentic fixed3600 message, using the original recipient.
        // At transport expiry its semantic deadline already elapsed, so the
        // guarded receiver refuses on that earlier guard before envelope decode.
        {
            let mut engine = h.follower.vault.0.engine.borrow_mut();
            let StateEngine::FollowerRefundV4(v) = &mut engine.as_mut().unwrap().flavor else {
                panic!("original follower V4")
            };
            let session = v.original.admission.session.digest();
            assert!(v
                .original
                .messaging
                .receive_lock_spend(session, &frame, sent)
                .is_ok());
            assert!(v
                .original
                .messaging
                .receive_lock_spend(session, &frame, expires)
                .is_err());
        }
    }

    #[test]
    fn native_lock_spend_expired_authority_before_write_or_entropy() {
        let h = setup();
        let writes = h.leader.backend.borrow().writes.len();
        let entropy = h.leader.entropy.get();
        let mut o = h.leader.host.owner.get();
        o.now = 4000;
        h.leader.host.owner.set(o);
        assert!(admit(&h).is_err());
        assert_eq!(writes, h.leader.backend.borrow().writes.len());
        assert_eq!(entropy, h.leader.entropy.get());
        o.now = 100;
        h.leader.host.owner.set(o);
        assert!(admit(&h).is_err());
    }
    #[test]
    fn native_lock_spend_unpolled_and_source_cas() {
        let h = setup();
        let before = h.leader.backend.borrow().writes.len();
        drop(h.leader.vault.begin(Request::AdmitLockSpend).unwrap());
        assert_eq!(before, h.leader.backend.borrow().writes.len());
        h.leader.backend.borrow_mut().record.as_mut().unwrap()[0] ^= 1;
        assert!(admit(&h).is_err());
        assert_eq!(before, h.leader.backend.borrow().writes.len());
        assert!(prepare(&h).is_err());
    }
    #[test]
    fn native_lock_spend_each_commit_readback_cancel_is_terminal() {
        for admitting in [true, false] {
            for kind in [Kind::Commit, Kind::Readback] {
                for target in 1..=if admitting { 1 } else { 2 } {
                    let h = setup();
                    if !admitting {
                        admit(&h).unwrap();
                    }
                    let request = if admitting {
                        Request::AdmitLockSpend
                    } else {
                        Request::MaterializeLockSpend
                    };
                    let mut op = Box::pin(h.leader.vault.begin(request).unwrap());
                    let mut hits = 0;
                    let mut serial = 0;
                    for _ in 0..8192 {
                        assert!(poll(op.as_mut()).is_pending());
                        let hit = {
                            let b = h.leader.backend.borrow();
                            b.jobs
                                .back()
                                .filter(|j| {
                                    j.serial != serial
                                        && j.command.kind == kind
                                        && j.phase == Phase::Queued
                                })
                                .map(|j| j.serial)
                        };
                        if let Some(n) = hit {
                            serial = n;
                            hits += 1;
                            if hits == target {
                                break;
                            }
                        }
                        h.leader.backend.borrow_mut().advance();
                    }
                    assert_eq!(hits, target);
                    drop(op);
                    assert!(prepare(&h).is_err());
                    run(&h.leader.backend, h.leader.vault.quiesce_and_release()).unwrap();
                    assert!(h.leader.backend.borrow().fence.is_none());
                }
            }
        }
    }
    #[test]
    fn native_lock_spend_ambiguous_and_mismatched_ack_never_retry() {
        for fault in [
            Fault::UnknownAfterCommit,
            Fault::WrongFenceAck,
            Fault::OldOperationAck,
            Fault::TamperReadback,
        ] {
            let h = setup();
            admit(&h).unwrap();
            h.leader.backend.borrow_mut().fault = fault;
            assert!(prepare(&h).is_err());
            assert!(prepare(&h).is_err());
        }
    }
    #[test]
    fn native_lock_spend_final_semantic_expiry_and_callback_boundaries() {
        for boundary in 0..3 {
            let h = setup();
            admit(&h).unwrap();
            let before = h.leader.backend.borrow().writes.len();
            let expiry = {
                let e = h.leader.vault.0.engine.borrow();
                let StateEngine::LeaderLockSpendV6(v) = &e.as_ref().unwrap().flavor else {
                    panic!("V6")
                };
                {
                    assert!(v.state.binding.expires > v.state.binding.deadline);
                    v.state.binding.deadline
                }
            };
            let mut op = Box::pin(h.leader.vault.begin(Request::MaterializeLockSpend).unwrap());
            let mut triggered = false;
            let mut completed = false;
            for _ in 0..8192 {
                if let Poll::Ready(result) = poll(op.as_mut()) {
                    assert!(triggered && result.is_err());
                    completed = true;
                    break;
                }
                let final_io = {
                    let b = h.leader.backend.borrow();
                    let (writes, kind) = if boundary == 0 {
                        (before + 1, Kind::Commit)
                    } else {
                        (before + 2, Kind::Readback)
                    };
                    b.writes.len() == writes
                        && b.jobs
                            .back()
                            .is_some_and(|j| j.command.kind == kind && j.phase == Phase::Queued)
                };
                if final_io && !triggered {
                    if boundary == 2 {
                        h.leader.store_revoke_plan.set(true);
                    } else {
                        let mut o = h.leader.host.owner.get();
                        o.now = expiry;
                        h.leader.host.owner.set(o);
                    }
                    triggered = true;
                }
                h.leader.backend.borrow_mut().advance();
            }
            assert!(completed);
            let mut o = h.leader.host.owner.get();
            o.now = 100;
            h.leader.host.owner.set(o);
            assert!(prepare(&h).is_err());
        }
    }
    #[test]
    fn native_lock_spend_early_store_callback_revocation() {
        let h = setup();
        admit(&h).unwrap();
        let before = h.leader.backend.borrow().writes.len();
        h.leader.store_revoke_plan.set(true);
        assert!(prepare(&h).is_err());
        assert_eq!(before, h.leader.backend.borrow().writes.len());
        assert!(prepare(&h).is_err());
    }
    #[test]
    fn native_lock_spend_collision_consumes_started_without_candidate() {
        for plain in [true, false] {
            let h = setup();
            admit(&h).unwrap();
            let before = h.leader.backend.borrow().writes.len();
            if plain {
                plain_refund::force_lock_plain_collision(6);
            } else {
                crate::basicswap::otves_arithmetic::force_lock_collision(14);
            }
            assert!(prepare(&h).is_err());
            assert_eq!(before + 1, h.leader.backend.borrow().writes.len());
            assert!(prepare(&h).is_err());
        }
    }
    #[test]
    fn native_lock_spend_exact_authenticated_checkpoint_association() {
        let h = setup();
        admit(&h).unwrap();
        prepare(&h).unwrap();
        let e = h.leader.vault.0.engine.borrow();
        let e = e.as_ref().unwrap();
        let StateEngine::LeaderLockSpendV6(v) = &e.flavor else {
            panic!("V6")
        };
        let pristine = serde_json::to_value(&v.state).unwrap();
        // Pure guard property, not a fabricated authenticated checkpoint or live owner.
        let mut transport_only: crate::basicswap::protocol_vault_async::leader_lock_spend::Binding =
            serde_json::from_value(pristine["binding"].clone()).unwrap();
        transport_only.expires = 300;
        assert!(transport_only.deadline > 300);
        assert!(transport_only.live(299).is_ok());
        assert!(transport_only.live(300).is_err());

        for field in [
            "session",
            "prior_prepared",
            "bid",
            "accept",
            "msg3",
            "msg3_event",
            "b2",
            "graph",
            "claim",
            "compact_profile",
            "compact_message",
        ] {
            let mut value = pristine.clone();
            let b = value["binding"][field].as_array_mut().unwrap();
            b[0] = serde_json::json!(b[0].as_u64().unwrap() ^ 1);
            let raw = state_leader_lock_spend::test_reseal(
                value,
                &e.protector,
                &v.original.admission,
                &mut Rng::new(Rc::new(Cell::new(0))),
            );
            assert!(
                state_leader_lock_spend::decode(&raw, &e.protector, &v.original.admission).is_err(),
                "binding {field}"
            );
        }
        for offset in [
            57, 61, 62, 63, 64, 96, 124, 152, 180, 213, 246, 278, 310, 318, 351, 384, 416,
        ] {
            let mut value = pristine.clone();
            let b = value["binding"]["b2"].as_array_mut().unwrap();
            b[offset] = serde_json::json!(b[offset].as_u64().unwrap() ^ 1);
            let raw = state_leader_lock_spend::test_reseal(
                value,
                &e.protector,
                &v.original.admission,
                &mut Rng::new(Rc::new(Cell::new(0))),
            );
            assert!(
                state_leader_lock_spend::decode(&raw, &e.protector, &v.original.admission).is_err()
            );
        }
        for field in ["sent", "expires", "deadline", "checked_at"] {
            let mut value = pristine.clone();
            value["binding"][field] = serde_json::json!(u64::MAX);
            let raw = state_leader_lock_spend::test_reseal(
                value,
                &e.protector,
                &v.original.admission,
                &mut Rng::new(Rc::new(Cell::new(0))),
            );
            assert!(
                state_leader_lock_spend::decode(&raw, &e.protector, &v.original.admission).is_err()
            );
        }
        for field in ["compact", "adaptor", "frame", "id", "event"] {
            let mut value = pristine.clone();
            let b = value["prepared"][field].as_array_mut().unwrap();
            b[0] = serde_json::json!(b[0].as_u64().unwrap() ^ 1);
            let raw = state_leader_lock_spend::test_reseal(
                value,
                &e.protector,
                &v.original.admission,
                &mut Rng::new(Rc::new(Cell::new(0))),
            );
            assert!(
                state_leader_lock_spend::decode(&raw, &e.protector, &v.original.admission).is_err()
            );
        }
        let p = v.state.prepared.as_ref().unwrap();
        let message = p.message(&v.state.binding).encode().unwrap();
        for bad in [
            message[..message.len() - 1].to_vec(),
            [message.to_vec(), vec![0]].concat(),
            {
                let mut x = message.to_vec();
                x[0] = 10;
                x
            },
        ] {
            assert!(crate::basicswap::lock_spend_messages::LockSpendMessage::decode(&bad).is_err());
        }
        let mut bad = p.frame.clone();
        bad[0] ^= 1;
        assert!(matches!(
            run(
                &h.follower.backend,
                h.follower
                    .vault
                    .begin(Request::ObserveLockSpend { frame: bad })
                    .unwrap()
            )
            .unwrap(),
            PublicResult::LockSpendObserved(None)
        ));
        assert!(matches!(
            run(
                &h.follower.backend,
                h.follower
                    .vault
                    .begin(Request::ObserveLockSpend {
                        frame: p.frame.clone()
                    })
                    .unwrap()
            )
            .unwrap(),
            PublicResult::LockSpendObserved(Some(_))
        ));
    }
}

#[cfg(all(test,feature="basicswap-owned-follower"))]
mod durable_msg4_tests {
    use super::*;
    fn ready() -> (RetainedExchange,Vec<u8>) {
        let h=setup();admit(&h).unwrap();prepare(&h).unwrap();
        let frame={let engine=h.leader.vault.0.engine.borrow();let StateEngine::LeaderLockSpendV6(v)=&engine.as_ref().unwrap().flavor else{panic!("V6")};v.state.prepared.as_ref().unwrap().frame.clone()};
        (h,frame)
    }
    fn retain(h:&RetainedExchange,frame:&[u8])->Result<PublicResult>{run(&h.follower.backend,h.follower.vault.begin(Request::RetainFollowerLockSpend{frame:frame.to_vec()})?)}
    #[test]
    fn follower_msg4_durable_same_custody_cached_and_cold_observation() {
        let(h,frame)=ready();
        let(namespace,fence,key,msg3)={let e=h.follower.vault.0.engine.borrow();let e=e.as_ref().unwrap();let StateEngine::FollowerRefundV4(v)=&e.flavor else{panic!("V4")};(e.namespace(),e.grant.as_ref().unwrap().fence(),v.state.own.public.clone(),v.state.envelope.as_ref().unwrap().bytes.clone())};
        let PublicResult::FollowerLockSpendRetained(first)=retain(&h,&frame).unwrap()else{panic!("receipt")};
        let record=h.follower.backend.borrow().record.clone();let writes=h.follower.backend.borrow().writes.len();
        let PublicResult::FollowerLockSpendRetained(second)=retain(&h,&frame).unwrap()else{panic!("cache")};
        assert!(first==second);assert_eq!(h.follower.backend.borrow().writes.len(),writes);assert!(h.follower.backend.borrow().record==record);
        let e=h.follower.vault.0.engine.borrow();let e=e.as_ref().unwrap();let StateEngine::FollowerRefundV4(v)=&e.flavor else{panic!("V4")};
        assert_eq!(namespace,e.namespace());assert_eq!(fence,e.grant.as_ref().unwrap().fence());assert_eq!(key,v.state.own.public);assert_eq!(msg3,v.state.envelope.as_ref().unwrap().bytes);
        let observed=run(&h.follower.backend,refund_materializer::observe_retained_lock_spend(&FakeStore(Rc::clone(&h.follower.backend)),&e.protector,&v.original.admission,v.original.messaging.as_ref())).unwrap().unwrap();
        assert!(observed==first);assert_eq!(h.follower.backend.borrow().writes.len(),writes);
        assert!(state_refund_bundle::decode(record.as_deref().unwrap(),&e.protector,&v.original.admission).is_err(),"child receipt requires original messaging verifier");
        // No-field legacy V4 remains readable; child unknown fields and reference mutations fail.
        refund_materializer::test_recomputed_receipt_mutations(&v.state,&v.original.admission);
        let value=serde_json::to_value(&v.state).unwrap();let mut aad=b"Smirk/BasicSwap/v7/mainnet/protocol-vault/async-checkpoint/v4\0".to_vec();aad.extend_from_slice(&e.session.digest());
        // A child checkpoint cannot itself become a parent, even under the same protector.
        assert!(state_refund_bundle::decode_parent(record.as_deref().unwrap(),&e.protector,&v.original.admission).is_err());
        let mut accepted=Vec::new();
        for(label,changed)in refund_materializer::test_counterexample_rows(&v.state){let raw=checkpoint::encode(&changed,&e.protector,&aad,&mut Rng::new(Rc::new(Cell::new(0)))).unwrap();if state_refund_bundle::decode_with_messages(&raw,&e.protector,&v.original.admission,v.original.messaging.as_ref()).is_ok(){accepted.push(label);}}
        assert!(accepted.is_empty(),"authenticated recomputed receipt counterexamples accepted: {accepted:?}");
        let mut legacy=value.clone();legacy.as_object_mut().unwrap().remove("lock_spend");let mut rng=Rng::new(Rc::new(Cell::new(0)));
        let raw=checkpoint::encode(&legacy,&e.protector,&aad,&mut rng).unwrap();assert!(state_refund_bundle::decode_with_messages(&raw,&e.protector,&v.original.admission,v.original.messaging.as_ref()).unwrap().lock_spend.is_none());
        for field in ["source_v4","session","operation","intent","graph","bid","accept","msg3","msg3_event","id","event","frame","lock","refund_spend","claim","compact"] {
            let mut changed=value.clone();let item=&mut changed["lock_spend"][field][0];*item=(item.as_u64().unwrap()^1).into();
            let raw=checkpoint::encode(&changed,&e.protector,&aad,&mut rng).unwrap();assert!(state_refund_bundle::decode_with_messages(&raw,&e.protector,&v.original.admission,v.original.messaging.as_ref()).is_err(),"changed receipt field accepted: {field}");
        }
        let mut changed=value;changed["lock_spend"]["extra"]=true.into();let raw=checkpoint::encode(&changed,&e.protector,&aad,&mut rng).unwrap();assert!(state_refund_bundle::decode_with_messages(&raw,&e.protector,&v.original.admission,v.original.messaging.as_ref()).is_err());
    }
    #[test]
    fn follower_msg4_commit_and_readback_are_both_before_exposure() {
        let(h,frame)=ready();let before=h.follower.backend.borrow().record.clone();let mut operation=Box::pin(h.follower.vault.begin(Request::RetainFollowerLockSpend{frame}).unwrap());
        let mut committed=false;let mut held_readback=false;
        for _ in 0..256 {
            assert!(poll(operation.as_mut()).is_pending());
            if h.follower.backend.borrow().record!=before {committed=true;}
            if committed&&h.follower.backend.borrow().jobs.iter().any(|job|job.command.kind==Kind::Readback){held_readback=true;break;}
            h.follower.backend.borrow_mut().advance();
        }
        assert!(committed&&held_readback,"real CAS and pending readback must precede result");
        assert!(matches!(run(&h.follower.backend,operation).unwrap(),PublicResult::FollowerLockSpendRetained(_)));
    }
    #[test]
    fn follower_msg4_applied_unknown_tamper_and_lease_loss_never_rearm() {
        for fault in [Fault::UnknownAfterCommit,Fault::TamperReadback,Fault::StaleFence] {
            let(h,frame)=ready();h.follower.backend.borrow_mut().fault=fault;assert!(retain(&h,&frame).is_err());
            let record=h.follower.backend.borrow().record.clone();h.follower.backend.borrow_mut().fault=Fault::None;
            assert!(h.follower.vault.begin(Request::RetainFollowerLockSpend{frame}).is_err());assert!(h.follower.backend.borrow().record==record);
        }
    }
    #[test]
    fn follower_msg4_cancel_after_applied_cas_is_terminal() {
        let(h,frame)=ready();let before=h.follower.backend.borrow().record.clone();let mut op=Box::pin(h.follower.vault.begin(Request::RetainFollowerLockSpend{frame:frame.clone()}).unwrap());let mut applied=false;
        for _ in 0..256 {assert!(poll(op.as_mut()).is_pending());h.follower.backend.borrow_mut().advance();if h.follower.backend.borrow().record!=before{applied=true;break;}}
        assert!(applied);drop(op);while h.follower.backend.borrow_mut().advance(){};let record=h.follower.backend.borrow().record.clone();assert!(h.follower.vault.begin(Request::RetainFollowerLockSpend{frame}).is_err());assert!(h.follower.backend.borrow().record==record);
    }
}
