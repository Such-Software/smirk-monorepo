//! Fixed elapsed-time synthetic exchange, no candidate or producer byte output.
use super::leader::run;
use super::refund::{retained_exchange, RetainedExchange};
use super::*;
fn setup() -> RetainedExchange {
    let h = retained_exchange();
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
    let h = setup();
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
    admit(&h).unwrap();
    let PublicResult::LockSpendPrepared(result) = prepare(&h).unwrap() else {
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
