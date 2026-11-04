//! Fixed synthetic peers only. The fixture exposes a digest, never recovery bytes.
use super::leader::run;
use super::refund::{retained_exchange, RetainedExchange};
use super::*;
fn admit(h: &RetainedExchange) -> Result<PublicResult> {
    run(
        &h.leader.backend,
        h.leader.vault.begin(Request::AdmitLeaderRecovery {
            frame: h.msg.envelope.bytes.clone(),
        })?,
    )
}
fn prepare(h: &RetainedExchange) -> Result<PublicResult> {
    run(
        &h.leader.backend,
        h.leader.vault.begin(Request::MaterializeLeaderRecovery)?,
    )
}
fn complete() -> ([u8; 32], String) {
    let h = retained_exchange();
    let (namespace, fence, prior, public) = {
        let e = h.leader.vault.0.engine.borrow();
        let e = e.as_ref().unwrap();
        let StateEngine::LeaderV3(v) = &e.flavor else {
            panic!("leader v3")
        };
        (
            e.namespace(),
            e.grant.as_ref().unwrap().fence(),
            e.revision.unwrap(),
            v.state.as_ref().unwrap().public.clone(),
        )
    };
    assert!(matches!(
        admit(&h).unwrap(),
        PublicResult::LeaderRecoveryReserved
    ));
    let PublicResult::LeaderRecoveryPrepared(result) = prepare(&h).unwrap() else {
        panic!("recovery metadata")
    };
    let e = h.leader.vault.0.engine.borrow();
    let e = e.as_ref().unwrap();
    let StateEngine::LeaderRecoveryV5(v) = &e.flavor else {
        panic!("leader v5")
    };
    assert_eq!(e.namespace(), namespace);
    assert_eq!(e.grant.as_ref().unwrap().fence(), fence);
    assert_eq!(v.state.binding.source_v3, prior);
    assert_eq!(v.state.own.public, public);
    assert!(v.state.stage == state_leader_recovery::Stage::Prepared);
    let p = v.state.prepared.as_ref().unwrap();
    p.validate(&v.state.own, &v.state.binding).unwrap();
    assert_eq!(result.prepared, p.digest());
    let observed = run(
        &h.leader.backend,
        state_leader_recovery::open_observation_v5(
            &FakeStore(h.leader.backend.clone()),
            &e.protector,
            &v.original.admission,
        ),
    )
    .unwrap();
    assert_eq!(observed.prepared, result.prepared);
    let mut digest = Sha256::new();
    digest.update(result.operation);
    digest.update(result.graph);
    digest.update(result.prepared);
    let public_digest = digest.finalize().into();
    let binding = &v.state.binding;
    let message = crate::basicswap::refund_messages::RefundMessage {
        bid: binding.bid,
        adaptor: binding.adaptor.as_slice().try_into().unwrap(),
        plain: Zeroizing::new(binding.follower_plain.to_vec()),
    };
    // Only public pre-completion messages and hashes of encrypted recovery bytes.
    // The completed signature and full witness never enter this packet.
    let packet=serde_json::json!({
        "schema":1,"kind":"fixed_synthetic_leader_recovery_public_digests",
        "wire":hex::encode(message.encode().unwrap().as_slice()),"bid":hex::encode(binding.bid),
        "kal":hex::encode(&v.state.own.public),"kaf":hex::encode(&v.state.own.context.kaf),"y":hex::encode(&binding.y),
        "lock_unsigned":hex::encode(&v.state.own.graph.lock),"refund_unsigned":hex::encode(&v.state.own.graph.refund),"spend_unsigned":hex::encode(&v.state.own.graph.refund_spend),
        "lock_script":hex::encode(&v.state.own.graph.lock_script),"refund_script":hex::encode(&v.state.own.graph.refund_script),
        "leader_refund_signature":hex::encode(v.state.own.signature.as_slice()),
        "refund_message":hex::encode(v.state.own.graph.sighash),"spend_message":hex::encode(binding.message),
        "amount":101000,"refund_amount":bitcoin::consensus::deserialize::<bitcoin::Transaction>(&v.state.own.graph.refund).unwrap().output[0].value.to_sat(),
        "refund_sha256":hex::encode(hash(&p.refund)),"refund_spend_sha256":hex::encode(hash(&p.refund_spend)),"prepared_sha256":hex::encode(result.prepared),"funding_ready":false
    }).to_string();
    (public_digest, packet)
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
    fn native_leader_recovery_actual_same_owner_complete() {
        assert_ne!(super::complete().0, [0; 32]);
    }

    #[test]
    fn native_leader_recovery_unpolled_same_source_cas_and_observation_only() {
        let h = retained_exchange();
        let before = h.leader.backend.borrow().writes.len();
        drop(
            h.leader
                .vault
                .begin(Request::AdmitLeaderRecovery {
                    frame: h.msg.envelope.bytes.clone(),
                })
                .unwrap(),
        );
        assert_eq!(h.leader.backend.borrow().writes.len(), before);
        admit(&h).unwrap();
        let e = h.leader.vault.0.engine.borrow();
        let e = e.as_ref().unwrap();
        let StateEngine::LeaderRecoveryV5(v) = &e.flavor else {
            panic!("v5")
        };
        let raw = h.leader.backend.borrow().record.clone().unwrap();
        assert!(state_leader::decode(&raw, &e.protector, &v.original).is_err());
        let observed = run(
            &h.leader.backend,
            state_leader_recovery::open_observation_v5(
                &FakeStore(h.leader.backend.clone()),
                &e.protector,
                &v.original.admission,
            ),
        )
        .unwrap();
        assert_eq!(observed.prepared, [0; 32]);
    }
    #[test]
    fn native_leader_recovery_source_ciphertext_mismatch_never_upgrades() {
        let h = retained_exchange();
        let before = h.leader.backend.borrow().writes.len();
        h.leader.backend.borrow_mut().record.as_mut().unwrap()[0] ^= 1;
        assert!(admit(&h).is_err());
        assert_eq!(h.leader.backend.borrow().writes.len(), before);
        assert!(prepare(&h).is_err());
    }
    #[test]
    fn native_leader_recovery_malformed_peer_and_replay_do_not_release() {
        let h = retained_exchange();
        let before = h.leader.backend.borrow().writes.len();
        let mut frame = h.msg.envelope.bytes.clone();
        frame[0] ^= 1;
        assert!(run(
            &h.leader.backend,
            h.leader
                .vault
                .begin(Request::AdmitLeaderRecovery { frame })
                .unwrap()
        )
        .is_err());
        assert_eq!(h.leader.backend.borrow().writes.len(), before);
        assert!(prepare(&h).is_err());
        let h = retained_exchange();
        admit(&h).unwrap();
        prepare(&h).unwrap();
        let before = h.leader.backend.borrow().writes.len();
        assert!(admit(&h).is_err());
        assert_eq!(h.leader.backend.borrow().writes.len(), before);
        assert!(prepare(&h).is_err());
    }
    #[test]
    fn native_leader_recovery_authenticated_binding_and_witness_mutations_refused() {
        let h = retained_exchange();
        admit(&h).unwrap();
        prepare(&h).unwrap();
        let e = h.leader.vault.0.engine.borrow();
        let e = e.as_ref().unwrap();
        let StateEngine::LeaderRecoveryV5(v) = &e.flavor else {
            panic!("v5")
        };
        let pristine = serde_json::to_value(&v.state).unwrap();
        for field in [
            "session",
            "source_v3",
            "owner_scope",
            "offer_event",
            "ack_event",
            "bid",
            "accept",
            "accept_event",
            "msg3",
            "msg3_event",
            "sender",
            "recipient",
            "route",
            "payload",
            "encrypted_msg3",
            "graph",
            "message",
            "y",
            "kaf",
            "follower_plain",
            "adaptor",
        ] {
            let mut value = pristine.clone();
            let bytes = value["binding"][field].as_array_mut().unwrap();
            let n = bytes[0].as_u64().unwrap();
            bytes[0] = serde_json::json!(n ^ 1);
            if field != "source_v3" {
                // Recompute unkeyed intent hashes, then require semantic binding.
                let raw = state_leader_recovery::test_reseal_semantic(
                    value.clone(),
                    &e.session,
                    &e.protector,
                    &mut Rng::new(Rc::new(Cell::new(0))),
                );
                assert!(
                    state_leader_recovery::decode(&raw, &e.protector, &v.original.admission)
                        .is_err(),
                    "semantic binding {field}"
                );
            }
            let raw = checkpoint::encode(
                &value,
                &e.protector,
                &state_leader_recovery::test_aad(&e.session),
                &mut Rng::new(Rc::new(Cell::new(0))),
            )
            .unwrap();
            assert!(
                state_leader_recovery::decode(&raw, &e.protector, &v.original.admission).is_err(),
                "binding field {field}"
            );
        }
        for field in ["sent", "expires", "checked_at", "deadline"] {
            let mut value = pristine.clone();
            value["binding"][field] = serde_json::json!(u64::MAX);
            let raw = checkpoint::encode(
                &value,
                &e.protector,
                &state_leader_recovery::test_aad(&e.session),
                &mut Rng::new(Rc::new(Cell::new(0))),
            )
            .unwrap();
            assert!(
                state_leader_recovery::decode(&raw, &e.protector, &v.original.admission).is_err()
            );
        }
        for field in [
            "follower_completed",
            "leader_spend",
            "refund",
            "refund_spend",
        ] {
            let mut value = pristine.clone();
            let bytes = value["prepared"][field].as_array_mut().unwrap();
            let n = bytes[0].as_u64().unwrap();
            bytes[0] = serde_json::json!(n ^ 1);
            let raw = checkpoint::encode(
                &value,
                &e.protector,
                &state_leader_recovery::test_aad(&e.session),
                &mut Rng::new(Rc::new(Cell::new(0))),
            )
            .unwrap();
            assert!(
                state_leader_recovery::decode(&raw, &e.protector, &v.original.admission).is_err()
            );
        }
    }
    #[test]
    fn native_leader_recovery_each_commit_readback_cancellation_is_terminal() {
        for admitting in [true, false] {
            for kind in [Kind::Commit, Kind::Readback] {
                for target in 1..=if admitting { 1 } else { 2 } {
                    let h = retained_exchange();
                    if !admitting {
                        admit(&h).unwrap();
                    }
                    let request = if admitting {
                        Request::AdmitLeaderRecovery {
                            frame: h.msg.envelope.bytes.clone(),
                        }
                    } else {
                        Request::MaterializeLeaderRecovery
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
    fn native_leader_recovery_unknown_commit_and_wrong_ack_never_retry() {
        for fault in [
            Fault::UnknownAfterCommit,
            Fault::WrongFenceAck,
            Fault::OldOperationAck,
            Fault::TamperReadback,
        ] {
            let h = retained_exchange();
            admit(&h).unwrap();
            h.leader.backend.borrow_mut().fault = fault;
            assert!(prepare(&h).is_err());
            assert!(prepare(&h).is_err());
        }
    }
    #[test]
    fn native_leader_recovery_final_readback_revocation_blocks_metadata() {
        let h = retained_exchange();
        admit(&h).unwrap();
        let before = h.leader.backend.borrow().writes.len();
        let mut op = Box::pin(
            h.leader
                .vault
                .begin(Request::MaterializeLeaderRecovery)
                .unwrap(),
        );
        let mut triggered = false;
        let mut completed = false;
        for _ in 0..8192 {
            match poll(op.as_mut()) {
                Poll::Ready(result) => {
                    assert!(triggered && result.is_err());
                    completed = true;
                    break;
                }
                Poll::Pending => {}
            }
            let final_read = {
                let b = h.leader.backend.borrow();
                b.writes.len() == before + 2
                    && b.jobs
                        .back()
                        .is_some_and(|j| j.command.kind == Kind::Readback)
            };
            if final_read && !triggered {
                let mut o = h.leader.host.owner.get();
                o.active = false;
                h.leader.host.owner.set(o);
                triggered = true;
            }
            h.leader.backend.borrow_mut().advance();
        }
        assert!(completed);
        let mut o = h.leader.host.owner.get();
        o.active = true;
        h.leader.host.owner.set(o);
        assert!(prepare(&h).is_err());
    }
    #[test]
    fn native_leader_recovery_final_store_callback_plan_revocation_refuses() {
        let h = retained_exchange();
        admit(&h).unwrap();
        let before = h.leader.backend.borrow().writes.len();
        h.leader.store_revoke_plan.set(true);
        assert!(prepare(&h).is_err());
        assert_eq!(h.leader.backend.borrow().writes.len(), before);
        assert!(prepare(&h).is_err());
    }
    #[test]
    fn native_leader_recovery_both_nonce_sign_collisions_consume_started() {
        for sign in [1, 2] {
            let h = retained_exchange();
            admit(&h).unwrap();
            let before = h.leader.backend.borrow().writes.len();
            plain_refund::force_recovery_collision(sign);
            assert!(prepare(&h).is_err());
            assert_eq!(h.leader.backend.borrow().writes.len(), before + 1);
            assert!(prepare(&h).is_err());
        }
    }
}
