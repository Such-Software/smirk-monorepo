//! Full fixed disposable exchange, retaining the original follower owner.
use super::super::refund_admission::*;
use super::leader::{run, setup_refund_exchange as setup_exchange};
use super::*;
use crate::basicswap as b;
struct Host {
    value: Cell<RefundHostSnapshot>,
    callback: RefCell<Option<Box<dyn FnOnce()>>>,
}
impl RefundHostContext for Host {
    fn observe_refund(&self) -> Result<RefundHostSnapshot> {
        let callback = self.callback.borrow_mut().take();
        if let Some(callback) = callback {
            callback();
        }
        Ok(self.value.get())
    }
}
pub(super) struct RetainedExchange {
    pub(super) leader: leader::LeaderHarness,
    pub(super) follower: leader::FollowerHarness,
    pub(super) accept: leader_materializer::CommittedLeaderAccept,
    pub(super) msg: refund_materializer::CommittedRefund,
    pub(super) original_key: Vec<u8>,
    #[cfg(feature = "basicswap-native-lock-spend")]
    lock_spend_host: Rc<Host>,
}
pub(super) fn retained_exchange() -> RetainedExchange {
    retained_exchange_from(setup_exchange())
}
#[cfg(all(test, feature = "basicswap-native-lock-spend"))]
pub(super) fn retained_exchange_v8() -> RetainedExchange {
    retained_exchange_from(super::leader::setup_refund_exchange_v8())
}
fn retained_exchange_from((leader, follower): (leader::LeaderHarness, leader::FollowerHarness)) -> RetainedExchange {
    run(
        &leader.backend,
        leader.vault.begin(Request::CreateV3).unwrap(),
    )
    .unwrap();
    let PublicResult::LeaderCommitted(accept) = run(
        &leader.backend,
        leader.vault.begin(Request::MaterializeLeader).unwrap(),
    )
    .unwrap() else {
        panic!("Accept")
    };
    let fees = CheckedOfferFeePolicy::from_received(&follower.original_offer, 100).unwrap();
    let (session, original_key, scope, connection, previous, namespace) = {
        let e = follower.vault.0.engine.borrow();
        let e = e.as_ref().unwrap();
        let StateEngine::ProtocolV2(v) = &e.flavor else {
            panic!("original follower")
        };
        let session = e.session.digest();
        let original_key = v.state.as_ref().unwrap().public.clone();
        let scope = v.admission.route.scope;
        let connection = v.admission.route.connection;
        let previous = e.revision.unwrap();
        let namespace = e.namespace();
        (
            session,
            original_key,
            scope,
            connection,
            previous,
            namespace,
        )
    };
    // Fixed local policy approves the exact graph and leader destination.
    let le = leader.vault.0.engine.borrow();
    let StateEngine::LeaderV3(lv) = &le.as_ref().unwrap().flavor else {
        panic!("leader")
    };
    let digest = lv.state.as_ref().unwrap().graph.digest;
    drop(le);
    let approval =
        FollowerRefundApproval::new(fees, session, [41; 32], [31; 20], digest, 3600).unwrap();
    let host = Rc::new(Host {
        callback: RefCell::new(None),
        value: Cell::new(RefundHostSnapshot {
            session,
            outbox_scope: scope,
            connection,
            approval: approval.commitment(),
            generation: 1,
            now: 100,
            active: true,
        }),
    });
    #[cfg(feature = "basicswap-native-lock-spend")]
    let lock_spend_host = Rc::clone(&host);
    let frames = accept.envelopes.iter().map(|v| v.bytes.clone()).collect();
    run(
        &follower.backend,
        follower
            .vault
            .begin(Request::AdmitFollowerRefund {
                approval: Box::new(approval),
                host,
                frames,
            })
            .unwrap(),
    )
    .unwrap();
    {
        let e = follower.vault.0.engine.borrow();
        let e = e.as_ref().unwrap();
        let StateEngine::FollowerRefundV4(v) = &e.flavor else {
            panic!("v4")
        };
        assert_eq!(e.namespace(), namespace);
        assert_eq!(v.state.source_v2, previous);
        assert_eq!(v.state.own.public, original_key);
    }
    let PublicResult::RefundCommitted(msg) = run(
        &follower.backend,
        follower
            .vault
            .begin(Request::MaterializeFollowerRefund)
            .unwrap(),
    )
    .unwrap() else {
        panic!("MSG3")
    };
    RetainedExchange {
        leader,
        follower,
        accept,
        msg,
        original_key,
        #[cfg(feature = "basicswap-native-lock-spend")]
        lock_spend_host,
    }
}
fn complete() -> ([u8; 32], String) {
    let RetainedExchange {
        leader,
        follower,
        accept,
        msg,
        original_key,
        ..
    } = retained_exchange();
    let _ = &accept; // Used by the separately gated exact B2 comparison.
    let mut le = leader.vault.0.engine.borrow_mut();
    let e = le.as_mut().unwrap();
    let leader_session = e.session.digest();
    let StateEngine::LeaderV3(lv) = &mut e.flavor else {
        panic!("leader custody")
    };
    let received = lv
        .messaging
        .receive_refund(leader_session, &msg.envelope.bytes)
        .unwrap();
    #[cfg(feature = "basicswap-native-refund-fixtures")]
    let original_bid = lv
        .messaging
        .original_bid_fixture(leader_session, &follower.bid.envelopes[0].bytes)
        .unwrap();
    let ls = lv.state.as_ref().unwrap();
    assert_eq!(received.bid, ls.context.bid_id);
    plain_refund::verify(&ls.context.kaf, &ls.graph.sighash, &received.plain).unwrap();
    let mut fe = follower.vault.0.engine.borrow_mut();
    let StateEngine::FollowerRefundV4(fv) = &mut fe.as_mut().unwrap().flavor else {
        panic!("follower")
    };
    #[cfg(feature = "basicswap-native-refund-fixtures")]
    {
        use b::ltc_graph::{CsvDelay, Destination, FeeRate, Graph, SuppliedLockTransaction, Terms};
        let s = &fv.original.admission.session;
        let parent = fv
            .original
            .messaging
            .receive_refund_parent(s.digest(), &accept.envelopes[0].bytes, 100)
            .unwrap();
        let expected = b::negotiation::ExpectedContext {
            scope: s.scope,
            direction: s.direction,
            offer_id: s.offer_id,
            bid_id: follower.bid.envelopes[0].id,
            expected_sender: s.leader_messaging,
            expected_recipient: s.follower_messaging,
            expected_route_signer: s.leader_route,
            deadline: s.deadline,
        };
        let mut assembly = b::negotiation::ProofAssembly::new(expected, &parent, 100).unwrap();
        for frame in &accept.envelopes[1..] {
            let part = fv
                .original
                .messaging
                .receive_refund_parent(s.digest(), &frame.bytes, 100)
                .unwrap();
            assembly.push(&part, 100).unwrap();
        }
        let proof = b::verification::verify_negotiated_dleag(&mut assembly, &parent, 100).unwrap();
        let lock = SuppliedLockTransaction::decode(&ls.graph.lock).unwrap();
        let delay = CsvDelay::seconds(7680).unwrap();
        let terms = Terms::new(
            ls.public.as_slice().try_into().unwrap(),
            original_key.as_slice().try_into().unwrap(),
            101000,
            delay,
            delay,
            FeeRate::sat_per_kvb(1000).unwrap(),
            Destination::p2wpkh([31; 20]),
            Destination::p2wpkh([24; 20]),
        )
        .unwrap();
        let graph = Graph::build(&lock, &terms).unwrap();
        let descriptor = b::protocol_vault::SessionDescriptor {
            session: s.clone(),
            signing_public_key: original_key.as_slice().try_into().unwrap(),
            created_at: fv.state.own.refund_created_at(),
        };
        let old = b::otves_statement::bind_statement(
            &descriptor,
            &original_bid,
            &original_bid,
            &parent,
            &proof,
            &lock,
            &terms,
            &graph,
            100,
        )
        .unwrap();
        assert_eq!(old.as_bytes(), fv.state.bound.b2);
    }
    let bound = &fv.state.bound;
    let kaf: [u8; 33] = original_key.as_slice().try_into().unwrap();
    let y: [u8; 33] = bound.y.as_slice().try_into().unwrap();
    assert_eq!(received.adaptor.as_slice(), fv.state.adaptor.as_slice());
    assert_eq!(received.plain.as_slice(), fv.state.plain.as_slice());
    assert_eq!(
        received.plain.len(),
        72,
        "fixed actual graph high-R boundary"
    );
    b::verification::verify_ecdsa_otves(&received.adaptor, &kaf, &y, &bound.adaptor_sighash)
        .unwrap();
    assert!(b::otves_arithmetic::fixed_refund_completion_oracle(
        &received.adaptor,
        &kaf,
        &y,
        &bound.adaptor_sighash
    )
    .unwrap());
    let packet = serde_json::json!({"schema":1,"kind":"fixed_synthetic_msg3_public","wire":hex::encode(received.encode().unwrap().as_slice()),"bid":hex::encode(received.bid),"kaf":hex::encode(kaf),"kal":hex::encode(&ls.public),"y":hex::encode(y),"refund":hex::encode(&ls.graph.refund),"refund_spend":hex::encode(&ls.graph.refund_spend),"lock_script":hex::encode(&ls.graph.lock_script),"refund_script":hex::encode(&ls.graph.refund_script),"amount":101000,"refund_amount":bitcoin::consensus::deserialize::<bitcoin::Transaction>(&ls.graph.refund).unwrap().output[0].value.to_sat(),"plain_message":hex::encode(bound.sighash),"adaptor_message":hex::encode(bound.adaptor_sighash),"adaptor":hex::encode(received.adaptor),"plain":hex::encode(received.plain.as_slice()),"completion_extraction_both_signs":true,"financial_authority":false}).to_string();
    let mut h = Sha256::new();
    h.update(&msg.envelope.bytes);
    h.update(msg.operation);
    h.update(msg.intent);
    h.update(bound.b2.as_slice());
    (h.finalize().into(), packet)
}
pub fn end_to_end() -> [u8; 32] {
    complete().0
}
pub fn stock_public() -> String {
    complete().1
}
#[cfg(test)]
mod tests {
    #[test]
    fn native_refund_actual_same_follower_exchange() {
        assert_ne!(super::complete().0, [0; 32]);
    }
}

#[cfg(test)]
mod fault_tests {
    use super::*;
    struct Setup {
        leader: leader::LeaderHarness,
        follower: leader::FollowerHarness,
        host: Rc<Host>,
        approval: Option<FollowerRefundApproval>,
        frames: Vec<Vec<u8>>,
    }
    fn setup() -> Setup {
        let (leader, follower) = setup_exchange();
        run(
            &leader.backend,
            leader.vault.begin(Request::CreateV3).unwrap(),
        )
        .unwrap();
        let PublicResult::LeaderCommitted(accept) = run(
            &leader.backend,
            leader.vault.begin(Request::MaterializeLeader).unwrap(),
        )
        .unwrap() else {
            panic!("Accept")
        };
        let fees = CheckedOfferFeePolicy::from_received(&follower.original_offer, 100).unwrap();
        let (session, scope, connection) = {
            let e = follower.vault.0.engine.borrow();
            let e = e.as_ref().unwrap();
            let StateEngine::ProtocolV2(v) = &e.flavor else {
                panic!("v2")
            };
            (
                e.session.digest(),
                v.admission.route.scope,
                v.admission.route.connection,
            )
        };
        let graph = {
            let e = leader.vault.0.engine.borrow();
            let StateEngine::LeaderV3(v) = &e.as_ref().unwrap().flavor else {
                panic!("v3")
            };
            v.state.as_ref().unwrap().graph.digest
        };
        let approval =
            FollowerRefundApproval::new(fees, session, [41; 32], [31; 20], graph, 3600).unwrap();
        let host = Rc::new(Host {
            callback: RefCell::new(None),
            value: Cell::new(RefundHostSnapshot {
                session,
                outbox_scope: scope,
                connection,
                approval: approval.commitment(),
                generation: 1,
                now: 100,
                active: true,
            }),
        });
        Setup {
            leader,
            follower,
            host,
            approval: Some(approval),
            frames: accept.envelopes.iter().map(|v| v.bytes.clone()).collect(),
        }
    }
    fn admit(h: &mut Setup) -> Result<PublicResult> {
        run(
            &h.follower.backend,
            h.follower
                .vault
                .begin(Request::AdmitFollowerRefund {
                    approval: Box::new(h.approval.take().unwrap()),
                    host: h.host.clone(),
                    frames: h.frames.clone(),
                })
                .unwrap(),
        )
    }
    #[test]
    fn native_refund_reserved_upgrade_and_observation_cannot_reauthorize() {
        let mut h = setup();
        let before = h.follower.backend.borrow().writes.len();
        let fence = h.follower.backend.borrow().fence;
        let frames = h.frames.clone();
        drop(
            h.follower
                .vault
                .begin(Request::AdmitFollowerRefund {
                    approval: Box::new(h.approval.take().unwrap()),
                    host: h.host.clone(),
                    frames,
                })
                .unwrap(),
        );
        assert_eq!(h.follower.backend.borrow().writes.len(), before);
        assert_eq!(h.follower.backend.borrow().fence, fence);
        // An unpolled operation has no effect and does not consume the live actor.
        let fees = CheckedOfferFeePolicy::from_received(&h.follower.original_offer, 100).unwrap();
        let graph = {
            let e = h.leader.vault.0.engine.borrow();
            let StateEngine::LeaderV3(v) = &e.as_ref().unwrap().flavor else {
                panic!("leader")
            };
            v.state.as_ref().unwrap().graph.digest
        };
        h.approval = Some(
            FollowerRefundApproval::new(
                fees,
                h.host.value.get().session,
                [41; 32],
                [31; 20],
                graph,
                3600,
            )
            .unwrap(),
        );
        admit(&mut h).unwrap();
        let e = h.follower.vault.0.engine.borrow();
        let e = e.as_ref().unwrap();
        let StateEngine::FollowerRefundV4(v) = &e.flavor else {
            panic!("v4")
        };
        let raw = h.follower.backend.borrow().record.clone().unwrap();
        assert!(state_v2::decode(&raw, &[25; 32], &v.original).is_err());
        let observed = run(
            &h.follower.backend,
            state_refund_bundle::open_observation_v4(
                &FakeStore(h.follower.backend.clone()),
                &[25; 32],
                &v.original.admission,
            ),
        )
        .unwrap();
        assert!(!observed.2);
        assert_eq!(h.follower.backend.borrow().fence, fence);
        state_refund_bundle::test_b2_mutations(v, &[25; 32], &mut Rng::new(Rc::new(Cell::new(0))));
    }
    #[test]
    fn native_refund_policy_and_peer_frames_rejected_without_upgrade() {
        for variant in 0..6 {
            let mut h = setup();
            let before = h.follower.backend.borrow().writes.len();
            match variant {
                0 => {
                    h.frames[0][0] ^= 1;
                }
                1 => {
                    h.frames.swap(1, 2);
                    h.frames[2] = h.frames[1].clone();
                }
                2 => {
                    h.frames.pop();
                }
                3 => {
                    let mut s = h.host.value.get();
                    s.approval[0] ^= 1;
                    h.host.value.set(s);
                }
                4 => {
                    let mut s = h.host.value.get();
                    s.connection[0] ^= 1;
                    h.host.value.set(s);
                }
                _ => {
                    let mut s = h.host.value.get();
                    s.now = 3600;
                    h.host.value.set(s);
                }
            }
            assert!(admit(&mut h).is_err());
            assert_eq!(h.follower.backend.borrow().writes.len(), before);
            assert!(h
                .follower
                .vault
                .begin(Request::MaterializeFollowerRefund)
                .is_err());
        }
    }
    #[test]
    fn native_refund_each_commit_readback_cancellation_retains_consumed_attempt() {
        for admitting in [true, false] {
            for kind in [Kind::Commit, Kind::Readback] {
                let count = if admitting { 1 } else { 2 };
                for target in 1..=count {
                    let mut h = setup();
                    if !admitting {
                        admit(&mut h).unwrap();
                    }
                    let request = if admitting {
                        Request::AdmitFollowerRefund {
                            approval: Box::new(h.approval.take().unwrap()),
                            host: h.host.clone(),
                            frames: h.frames.clone(),
                        }
                    } else {
                        Request::MaterializeFollowerRefund
                    };
                    let mut op = Box::pin(h.follower.vault.begin(request).unwrap());
                    let mut hits = 0;
                    let mut serial = 0;
                    for _ in 0..8192 {
                        assert!(poll(op.as_mut()).is_pending());
                        let hit = {
                            let b = h.follower.backend.borrow();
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
                        h.follower.backend.borrow_mut().advance();
                    }
                    assert_eq!(hits, target);
                    drop(op);
                    assert!(h
                        .follower
                        .vault
                        .begin(Request::MaterializeFollowerRefund)
                        .is_err());
                    run(&h.follower.backend, h.follower.vault.quiesce_and_release()).unwrap();
                    assert!(h.follower.backend.borrow().fence.is_none());
                }
            }
        }
    }
    #[test]
    fn native_refund_unknown_commit_or_wrong_readback_never_retries() {
        for fault in [
            Fault::UnknownAfterCommit,
            Fault::WrongFenceAck,
            Fault::OldOperationAck,
            Fault::TamperReadback,
        ] {
            let mut h = setup();
            admit(&mut h).unwrap();
            h.follower.backend.borrow_mut().fault = fault;
            assert!(run(
                &h.follower.backend,
                h.follower
                    .vault
                    .begin(Request::MaterializeFollowerRefund)
                    .unwrap()
            )
            .is_err());
            assert!(h
                .follower
                .vault
                .begin(Request::MaterializeFollowerRefund)
                .is_err());
        }
    }
    #[test]
    fn native_refund_final_readback_revocation_blocks_output_and_revival() {
        let mut h = setup();
        admit(&mut h).unwrap();
        let before = h.follower.backend.borrow().writes.len();
        let mut op = Box::pin(
            h.follower
                .vault
                .begin(Request::MaterializeFollowerRefund)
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
                let b = h.follower.backend.borrow();
                b.writes.len() == before + 2
                    && b.jobs
                        .back()
                        .is_some_and(|j| j.command.kind == Kind::Readback)
            };
            if final_read && !triggered {
                let mut s = h.host.value.get();
                s.active = false;
                h.host.value.set(s);
                triggered = true;
            }
            h.follower.backend.borrow_mut().advance();
        }
        assert!(completed);
        let mut s = h.host.value.get();
        s.active = true;
        h.host.value.set(s);
        assert!(h
            .follower
            .vault
            .begin(Request::MaterializeFollowerRefund)
            .is_err());
    }
    #[test]
    fn native_refund_context_callback_revocation_cannot_escape_final_guard() {
        for in_snapshot in [false, true] {
            let mut h = setup();
            admit(&mut h).unwrap();
            let before = h.follower.backend.borrow().writes.len();
            if in_snapshot {
                let authority = h.follower.vault.0.clone();
                *h.host.callback.borrow_mut() = Some(Box::new(move || {
                    authority.status.set(Status::Revoked);
                }));
            } else {
                let host = h.host.clone();
                *h.follower.live.callback.borrow_mut() = Some(Box::new(move || {
                    let mut s = host.value.get();
                    s.active = false;
                    host.value.set(s);
                }));
                h.follower.live.callback_after.set(0);
            }
            assert!(run(
                &h.follower.backend,
                h.follower
                    .vault
                    .begin(Request::MaterializeFollowerRefund)
                    .unwrap()
            )
            .is_err());
            assert_eq!(h.follower.backend.borrow().writes.len(), before);
            let mut s = h.host.value.get();
            s.active = true;
            h.host.value.set(s);
            assert!(h
                .follower
                .vault
                .begin(Request::MaterializeFollowerRefund)
                .is_err());
        }
    }

    #[test]
    fn native_refund_local_graph_and_destination_policy_are_not_peer_selected() {
        for wrong_destination in [false, true] {
            let mut h = setup();
            let fees =
                CheckedOfferFeePolicy::from_received(&h.follower.original_offer, 100).unwrap();
            let mut graph = {
                let e = h.leader.vault.0.engine.borrow();
                let StateEngine::LeaderV3(v) = &e.as_ref().unwrap().flavor else {
                    panic!("leader")
                };
                v.state.as_ref().unwrap().graph.digest
            };
            if !wrong_destination {
                graph[0] ^= 1;
            }
            let approval = FollowerRefundApproval::new(
                fees,
                h.host.value.get().session,
                [41; 32],
                if wrong_destination {
                    [32; 20]
                } else {
                    [31; 20]
                },
                graph,
                3600,
            )
            .unwrap();
            let mut snapshot = h.host.value.get();
            snapshot.approval = approval.commitment();
            h.host.value.set(snapshot);
            h.approval = Some(approval);
            let before = h.follower.backend.borrow().writes.len();
            assert!(admit(&mut h).is_err());
            assert_eq!(h.follower.backend.borrow().writes.len(), before);
        }
    }

    #[test]
    fn native_refund_rejected_peer_message_is_nonfatal_but_context_failure_poisoned() {
        for variant in 0..3 {
            let mut h = setup();
            admit(&mut h).unwrap();
            let PublicResult::RefundCommitted(msg) = run(
                &h.follower.backend,
                h.follower
                    .vault
                    .begin(Request::MaterializeFollowerRefund)
                    .unwrap(),
            )
            .unwrap() else {
                panic!("MSG3")
            };
            let mut engine = h.leader.vault.0.engine.borrow_mut();
            let engine = engine.as_mut().unwrap();
            let session = engine.session.digest();
            let StateEngine::LeaderV3(v) = &mut engine.flavor else {
                panic!("leader")
            };
            let old = h.leader.host.owner.get();
            if variant == 1 {
                // The first guard is live, then the final guard crosses expiry.
                h.leader.host.tick.set((3600 - old.now).div_ceil(2));
            } else if variant == 2 {
                let mut stale = old;
                stale.generation += 1;
                h.leader.host.owner.set(stale);
            }
            assert!(v
                .messaging
                .receive_refund(session, b"malformed peer frame")
                .is_err());
            h.leader.host.tick.set(0);
            h.leader.host.owner.set(old);
            let result = v.messaging.receive_refund(session, &msg.envelope.bytes);
            if variant == 0 {
                assert!(result.is_ok());
            } else {
                assert!(result.is_err());
            }
        }
    }

    #[test]
    fn native_refund_each_nonce_sign_collision_consumes_one_started_bundle() {
        for case in 1..=6 {
            let mut h = setup();
            admit(&mut h).unwrap();
            let before = h.follower.backend.borrow().writes.len();
            b::otves_arithmetic::force_refund_collision(case);
            assert!(run(
                &h.follower.backend,
                h.follower
                    .vault
                    .begin(Request::MaterializeFollowerRefund)
                    .unwrap()
            )
            .is_err());
            assert_eq!(h.follower.backend.borrow().writes.len(), before + 1);
            assert!(h
                .follower
                .vault
                .begin(Request::MaterializeFollowerRefund)
                .is_err());
        }
    }
}

#[cfg(feature = "basicswap-native-lock-spend")]
impl RetainedExchange {
    #[cfg(test)]
    pub(super) fn expire_lock_spend_recipient(&self) {
        let deadline = {
            let engine = self.follower.vault.0.engine.borrow();
            let StateEngine::FollowerRefundV4(v) = &engine.as_ref().unwrap().flavor else {
                panic!("original follower V4")
            };
            v.state.bound.deadline
        };
        let mut live = self.follower.live.value.get();
        live.now = deadline;
        self.follower.live.value.set(live);
        let mut refund = self.lock_spend_host.value.get();
        refund.now = deadline;
        self.lock_spend_host.value.set(refund);
    }

    // Same concrete owner objects, fixed elapsed clock only; no input knob.
    pub(super) fn advance_lock_spend_clock(&self) {
        let mut owner = self.leader.host.owner.get();
        owner.now = 200;
        self.leader.host.owner.set(owner);
        let mut live = self.follower.live.value.get();
        live.now = 200;
        self.follower.live.value.set(live);
        let mut refund = self.lock_spend_host.value.get();
        refund.now = 200;
        self.lock_spend_host.value.set(refund);
    }
}
