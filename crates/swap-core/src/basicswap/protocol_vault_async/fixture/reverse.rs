//! Actual encrypted reverse owners and the existing native proof producer.
use super::*;
#[test]
fn reverse_owned_kind13_proof_binds_committed_kind12_and_role_endpoints() {
    let (admission,messaging,mut requester)=crate::basicswap::outbox::owned_offer::tests::reverse_tests::actual_reverse_for_proof();
    let session=admission.session.clone();let bid=admission.reverse_bid().unwrap();
    let backend=Rc::new(RefCell::new(Backend::new()));let entropy=Rc::new(Cell::new(0));
    let live=Rc::new(Live {tick:Cell::new(0),value:Cell::new(LiveObservation {
        session:session.digest(),generation:1,now:100}),reads:Cell::new(0),callback:RefCell::new(None),callback_after:Cell::new(0)});
    let vault=Vault::new_follower(FakeStore(Rc::clone(&backend)),Rc::clone(&live),admission,messaging,
        1,Zeroizing::new([25;32]),Rng::new(Rc::clone(&entropy)));
    let h=Harness {vault,backend,live,entropy,session:session.clone()};
    fn run<F:Future>(h:&Harness,f:F)->F::Output {
        let mut f=Box::pin(f);for _ in 0..4096 {if let Poll::Ready(value)=poll(f.as_mut()) {return value;}h.backend.borrow_mut().advance();}
        panic!("bounded reverse proof schedule")
    }
    run(&h,h.vault.begin(Request::CreateV2).unwrap()).unwrap();
    run(&h,h.vault.begin(Request::ReserveDleag).unwrap()).unwrap();
    let PublicResult::FollowerCommitted(bundle)=run(&h,h.vault.begin(Request::MaterializeFollower).unwrap()).unwrap()
        else {panic!("native reverse proof bundle required")};
    assert_eq!(bundle.sender,session.follower_messaging);assert_eq!(bundle.recipient,session.leader_messaging);
    assert!(matches!(bundle.envelopes[0].kind,materializer::EnvelopeKind::ReverseAccept {bid:actual} if actual==bid));
    let frames=bundle.envelopes.iter().map(|e|e.bytes.clone()).collect::<Vec<_>>();
    let leader=requester(&frames).unwrap();
    assert_eq!(leader.session.direction,Direction::WowForLtc);assert_eq!(leader.session.role,SignerRole::Leader);
    assert_eq!(leader.session.leader_messaging,session.leader_messaging);
    assert_eq!(leader.session.follower_messaging,session.follower_messaging);
    assert_eq!(leader.session.leader_route,session.leader_route);assert_eq!(leader.session.follower_route,session.follower_route);
    assert_eq!(leader.bid_id(),bid);assert_ne!(leader.parent.id(),&bid);
    assert_eq!(leader.proof.proof_sha256(),&bundle.proof_digest);
    assert_eq!(leader.economics().ltc_amount,101000);assert_eq!(leader.economics().wow_amount,50_000_000_000);
    assert!(requester(&frames).is_err());
    // Merely flipping direction cannot reopen the reverse engine as forward.
    let mut forward=session.clone();forward.direction=Direction::LtcForWow;
    assert_ne!(state_v2::namespace(&forward),state_v2::namespace(&session));
}

#[cfg(feature="basicswap-native-refund")]
#[test]
fn reverse_owned_requester_graph_and_original_follower_refund_use_chain_amounts() {reverse_graph(false)}
#[cfg(feature="basicswap-native-refund")]
#[test]
fn reverse_v8_owned_requester_and_follower_retain_authenticated_graph() {reverse_graph_version(false,8)}
#[cfg(all(feature="basicswap-native-refund",feature="basicswap-funded-leader"))]
#[test]
fn reverse_v8_active_owner_retains_recovery_and_bid_bound_msg4() {reverse_graph_version(true,8)}
#[cfg(feature="basicswap-native-refund")]
#[test]
fn reverse_owned_original_active_policy_keeps_transport_and_trade_bounds_distinct() {reverse_graph(true)}
#[cfg(feature="basicswap-native-refund")]
fn reverse_graph(active:bool) {
    reverse_graph_version(active,7)
}
#[cfg(feature="basicswap-native-refund")]
fn reverse_graph_version(active:bool,version:u64) {
    exercise_reverse_graph(active, version, false)
}

#[cfg(feature="basicswap-native-refund")]
#[test]
fn historical_created_reads_original_ciphertext_and_binds_archived_bid() {
    exercise_reverse_graph(true, 7, true)
}

#[cfg(feature="basicswap-native-refund")]
fn exercise_reverse_graph(active:bool,version:u64,history_only:bool) {
    use super::super::leader_admission::*;
    use super::super::refund_admission::*;
    use crate::basicswap::{self as b,outbox::owned_offer::{OwnerContext,OwnerObservation}};
    struct Host { snapshot:LeaderHostSnapshot }
    impl OwnerContext for Host {fn observe(&self)->b::Result<OwnerObservation>{Ok(self.snapshot.owner)}}
    impl LeaderHostContext for Host {fn observe_leader(&self)->b::Result<LeaderHostSnapshot>{Ok(self.snapshot)}}
    struct RefundHost(RefundHostSnapshot);
    impl RefundHostContext for RefundHost {fn observe_refund(&self)->Result<RefundHostSnapshot>{Ok(self.0)}}
    fn run<F:Future>(backend:&Rc<RefCell<Backend>>,f:F)->F::Output {
        let mut f=Box::pin(f);for _ in 0..8192 {if let Poll::Ready(v)=poll(f.as_mut()){return v;}backend.borrow_mut().advance();}
        panic!("bounded genuine reverse graph exchange")
    }
    fn graph(origin:super::super::reverse_admission::AdmittedReverseLeader)->b::Result<AdmittedLeaderBid> {
        let plan=LeaderTemplateApproval::new(&origin.approval,[30;32],[31;20],
            vec![ApprovedInput::new([32;32],1,0xfffffffd,151500)],
            vec![ApprovedOutput::Swap,ApprovedOutput::Change {value:50000,
                script:b::ltc_graph::Destination::p2wpkh([33;20]).script().into_bytes()}],500,3600).map_err(|_|b::Error("reverse template refused"))?;
        AdmittedLeaderBid::from_reverse(origin,plan,100).map_err(|_|b::Error("reverse graph refused"))
    }
    let b::outbox::owned_offer::tests::reverse_tests::GraphPeers {admission,messaging,offer,mut requester,
        #[cfg(feature="basicswap-owned-follower-recovery")] recovery:recovery_messages,
        #[cfg(feature="basicswap-owned-follower-recovery")] original_checkpoint,offer_digest,
    }=b::outbox::owned_offer::tests::reverse_tests::actual_reverse_for_graph_version(active,if active || (version == 8 && cfg!(feature = "basicswap-funded-leader")) {172900} else {5000},version);
    let follower_session=admission.session.clone();let original_bid=admission.reverse_bid().unwrap();
    let follower_backend=Rc::new(RefCell::new(Backend::new()));
    let live=Rc::new(Live {tick:Cell::new(0),value:Cell::new(LiveObservation {session:follower_session.digest(),generation:1,now:100}),
        reads:Cell::new(0),callback:RefCell::new(None),callback_after:Cell::new(0)});
    let mut follower_rng=Rng::new(Rc::new(Cell::new(0)));follower_rng.counter=100;
    let follower_key=if active {
        let approval=super::super::reverse_admission::ReverseMakerApproval::new([1;32],[2;32],&admission.terms,
            (260000000,1000),[5;20],172900).unwrap();
        super::super::reverse_owner_keys::Descriptor::maker(&approval,[20;32]).unwrap().protocol_protector(&[4;32],&follower_session).unwrap()
    }else{Zeroizing::new([25;32])};
    let follower=Vault::new_follower(FakeStore(Rc::clone(&follower_backend)),live,admission,messaging,1,follower_key.clone(),follower_rng);
    run(&follower_backend,follower.begin(Request::CreateV2).unwrap()).unwrap();
    run(&follower_backend,follower.begin(Request::ReserveDleag).unwrap()).unwrap();
    let PublicResult::FollowerCommitted(parent)=run(&follower_backend,follower.begin(Request::MaterializeFollower).unwrap()).unwrap()
        else {panic!("reverse follower proof")};
    let frames=parent.envelopes.iter().map(|e|e.bytes.clone()).collect::<Vec<_>>();
    let (leader_admission,leader_messaging)=requester(&frames,graph).unwrap();
    let public=leader_admission.public.clone();let session=leader_admission.session.clone();
    let host=Rc::new(Host {snapshot:LeaderHostSnapshot {owner:OwnerObservation {scope:public.owner_scope,
        approval:public.maker.commitment(),generation:1,now:100,active:true},
        plan:PlanObservation {commitment:public.template.commitment(),generation:1,now:100,active:true}}});
    let leader_backend=Rc::new(RefCell::new(Backend::new()));let mut rng=Rng::new(Rc::new(Cell::new(0)));rng.counter=10000;
    let super::super::leader_approval::LeaderApproval::Reverse(approval)=&public.maker else {panic!("reverse origin")};
    let owner_descriptor=super::super::reverse_owner_keys::Descriptor::requester(approval,[20;32]).unwrap();
    let protector=owner_descriptor.protocol_protector(&[40;32],&session).unwrap();
    let leader=AsyncVault::new_leader(FakeStore(Rc::clone(&leader_backend)),host,leader_admission,leader_messaging,1,protector,rng);
    run(&leader_backend,leader.begin(Request::CreateV3).unwrap()).unwrap();
    let created={let e=leader.0.engine.borrow();let e=e.as_ref().unwrap();let StateEngine::LeaderV3(v)=&e.flavor else {panic!("leader")};
        (e.revision.unwrap(),v.state.as_ref().unwrap().revision)};
    if history_only {
        use super::super::state_leader::historical_created::{inspect, Expected};
        let raw = leader_backend.borrow().record.clone().unwrap();
        let writes = leader_backend.borrow().writes.len();
        let row = {
            let engine = leader.0.engine.borrow();
            let StateEngine::LeaderV3(v) = &engine.as_ref().unwrap().flavor else { panic!("leader") };
            let state = v.state.as_ref().unwrap();
            Expected {
                session: session.digest(), owner_scope: owner_descriptor.namespace(),
                namespace: state_leader::namespace(&session).0, maker: public.maker.commitment(),
                template: public.template.commitment(), graph: state.graph.digest,
                checkpoint: Sha256::digest(&raw).into(), revision: state.revision,
                unsigned_lock_sha256: Sha256::digest(&state.graph.lock).into(),
                bid_id_sha256: Sha256::digest(original_bid).into(),
                offer_event_sha256: Sha256::digest(public.offer_event).into(),
            }
        };
        let verify = |e: &Expected| inspect(&raw, &[40; 32], [7; 32], [20; 32], e);
        verify(&row).unwrap();
        for change in [
            |e: &mut Expected| e.bid_id_sha256[0] ^= 1, |e| e.offer_event_sha256[0] ^= 1,
            |e| e.owner_scope[0] ^= 1, |e| e.session[0] ^= 1, |e| e.template[0] ^= 1,
            |e| e.maker[0] ^= 1, |e| e.graph[0] ^= 1, |e| e.checkpoint[0] ^= 1,
            |e| e.namespace[0] ^= 1, |e| e.revision += 1, |e| e.unsigned_lock_sha256[0] ^= 1,
        ] as [fn(&mut Expected); 11] {
            let mut other = row.clone();
            change(&mut other);
            assert!(verify(&other).is_err());
        }
        for (root, wallet, backend) in [(41,7,20), (40,8,20), (40,7,21)] {
            assert!(inspect(&raw, &[root;32], [wallet;32], [backend;32], &row).is_err());
        }
        // Even with a matching ciphertext hash and authentic fixture encryption,
        // a snapshot with later-stage data cannot represent a Created orphan.
        let key = owner_descriptor.protocol_protector(&[40;32], &session).unwrap();
        let mut aad = b"Smirk/BasicSwap/v7/mainnet/reverse-requester-leader/checkpoint/v1\0".to_vec();
        aad.extend_from_slice(&session.digest());
        for change in [
            |s: &mut state_leader::State| s.stage = state_leader::Stage::ProofStarted,
            |s| s.signature.push(1), |s| s.proof.push(1), |s| s.refund_intent = Some([1;32]),
        ] as [fn(&mut state_leader::State); 4] {
            let mut state: state_leader::State = checkpoint::decode(&raw, &key, &aad).unwrap();
            change(&mut state);
            let encoded = checkpoint::encode(&state, &key, &aad, &mut Rng::new(Rc::new(Cell::new(0)))).unwrap();
            let mut other = row.clone();
            other.checkpoint = Sha256::digest(&encoded).into();
            assert!(inspect(&encoded, &[40;32], [7;32], [20;32], &other).is_err());
        }
        assert_eq!(leader_backend.borrow().record.as_ref().unwrap(), &raw);
        assert_eq!(leader_backend.borrow().writes.len(), writes);
        return;
    }
    let PublicResult::LeaderCommitted(accept)=run(&leader_backend,leader.begin(Request::MaterializeLeader).unwrap()).unwrap()
        else {panic!("reverse requester MSG2")};
    assert_eq!(session.leader_messaging,follower_session.leader_messaging);assert_eq!(session.follower_messaging,follower_session.follower_messaging);
    let (graph_digest,lock_amount)={let e=leader.0.engine.borrow();let StateEngine::LeaderV3(v)=&e.as_ref().unwrap().flavor else {panic!("leader")};
        let state=v.state.as_ref().unwrap();
        assert!(state.context.maker.reverse());assert_eq!(state.context.maker.terms().amount_from,50_000_000_000);
        let tx:bitcoin::Transaction=bitcoin::consensus::deserialize(&state.graph.lock).unwrap();
        (state.graph.digest,tx.output[0].value.to_sat())};
    assert_eq!(lock_amount,101000);
    if active {assert_eq!(follower_session.deadline,172900);assert_eq!(session.deadline,172900);assert!(public.admission_valid_until.unwrap()<session.deadline);}
    else {assert!(public.admission_valid_until.is_none());}
    let fees=CheckedOfferFeePolicy::from_received(&offer,100).unwrap();
    let (scope,connection,previous,own_key)={let e=follower.0.engine.borrow();let e=e.as_ref().unwrap();
        let StateEngine::ProtocolV2(v)=&e.flavor else {panic!("follower")};
        (v.admission.route.scope,v.admission.route.connection,e.revision.unwrap(),v.state.as_ref().unwrap().public.clone())};
    let policy=FollowerRefundApproval::new(fees,follower_session.digest(),if active{[2;32]}else{[41;32]},[31;20],graph_digest,if active{172900}else{3600}).unwrap();
    let refund_host=Rc::new(RefundHost(RefundHostSnapshot {session:follower_session.digest(),outbox_scope:scope,connection,
        approval:policy.commitment(),generation:1,now:100,active:true}));
    run(&follower_backend,follower.begin(Request::AdmitFollowerRefund {approval:Box::new(policy),host:refund_host,
        frames:accept.envelopes.iter().map(|e|e.bytes.clone()).collect()}).unwrap()).unwrap();
    let PublicResult::RefundCommitted(msg)=run(&follower_backend,follower.begin(Request::MaterializeFollowerRefund).unwrap()).unwrap()
        else {panic!("reverse original follower MSG3")};
    {let e=follower.0.engine.borrow();let StateEngine::FollowerRefundV4(v)=&e.as_ref().unwrap().flavor else {panic!("refund")};
        assert_eq!(v.state.source_v2,previous);assert_eq!(v.state.own.public,own_key);assert_eq!(v.state.bound.bid,original_bid);}
    #[cfg(feature="basicswap-owned-follower-recovery")]
    if active {
        let e=follower.0.engine.borrow();let e=e.as_ref().unwrap();
        let StateEngine::FollowerRefundV4(v)=&e.flavor else {panic!("refund")};
        let original=&v.original.admission;
        let saved=admission::RecoveryAdmission::capture(original,[1;32],[20;32],[88;32]).unwrap();
        let encoded=serde_json::to_vec(&saved).unwrap();
        let restored:admission::RecoveryAdmission=serde_json::from_slice(&encoded).unwrap();
        let restored=restored.restore().unwrap();
        assert_eq!(restored.session,original.session);assert_eq!(restored.reverse_bid(),Some(original_bid));
        let messages=recovery_messages.restore(&restored).unwrap();
        let raw=follower_backend.borrow().record.clone().unwrap();let writes=follower_backend.borrow().writes.len();
        let cold=state_refund_bundle::decode_with_messages(&raw,&follower_key,&restored,&messages).unwrap();
        assert_eq!(cold.bound.graph,graph_digest);assert_eq!(cold.bound.bid,original_bid);
        assert_eq!(cold.own.public,v.state.own.public);assert_eq!(cold.revision,v.state.revision);
        assert_eq!(follower_backend.borrow().record.as_ref().unwrap(),&raw);assert_eq!(follower_backend.borrow().writes.len(),writes);
        assert!(admission::RecoveryAdmission::capture(&restored,[1;32],[20;32],[88;32]).is_err());
        assert!(state_refund_bundle::decode_with_messages(&raw,&[26;32],&restored,&messages).is_err());
        let mut changed:serde_json::Value=serde_json::from_slice(&encoded).unwrap();
        changed["reverse"]["codec"]="reverse-requester-leader-history-v1".into();
        let changed:admission::RecoveryAdmission=serde_json::from_value(changed).unwrap();assert!(changed.restore().is_err());
        for member in ["wallet","scope","transcript","intent","policy","refund"] {
            let mut changed:serde_json::Value=serde_json::from_slice(&encoded).unwrap();
            changed[member][0]=255.into();let changed:admission::RecoveryAdmission=serde_json::from_value(changed).unwrap();
            assert!(changed.restore().and_then(|a| {
                let m=recovery_messages.restore(&a)?;
                state_refund_bundle::decode_with_messages(&raw,&follower_key,&a,&m).map(|_|()).map_err(|_|b::Error("changed reverse checkpoint"))
            }).is_err(),"changed authenticated admission member");
        }
    }
    {let mut e=leader.0.engine.borrow_mut();let StateEngine::LeaderV3(v)=&mut e.as_mut().unwrap().flavor else {panic!("leader")};
        let checked=v.messaging.receive_refund(session.digest(),&msg.envelope.bytes).unwrap();assert_eq!(checked.bid,original_bid);}
    let descriptor={
        let e=leader.0.engine.borrow();let e=e.as_ref().unwrap();let StateEngine::LeaderV3(v)=&e.flavor else {panic!("leader")};
        let super::super::leader_approval::LeaderApproval::Reverse(approval)=&v.admission.public.maker else {panic!("reverse origin")};
        let owner=super::super::reverse_owner_keys::Descriptor::requester(approval,[20;32]).unwrap();
        let owner_json=owner.json().unwrap();
        assert!(super::super::owner_keys::Descriptor::parse(&owner_json,approval.wallet()).is_err());
        assert!(super::super::reverse_owner_keys::Descriptor::parse_maker(&owner_json,approval.wallet()).is_err());
        let descriptor=super::super::owned_leader_recovery::Descriptor::issue_reverse(&owner,v,e.revision.unwrap(),created.0,created.1,
            super::super::owned_leader_recovery::Reservation {operation_id:hex::encode([71;32]),plan_digest:hex::encode([72;32]),authority_history:hex::encode([73;32])},
            &msg.envelope.bytes).unwrap();
        let text=descriptor.json().unwrap();
        let restored=super::super::owned_leader_recovery::Descriptor::parse(&text,approval.wallet()).unwrap();
        assert_eq!(restored.session_digest().unwrap(),session.digest());
        assert_eq!(restored.namespace().unwrap(),state_leader::namespace(&session));
        assert_eq!(*restored.protector(&[40;32],approval.wallet()).unwrap(),*owner.protocol_protector(&[40;32],&session).unwrap());
        assert!(super::super::owned_leader_recovery::Descriptor::parse(&text,[99;32]).is_err());
        let mut altered:serde_json::Value=serde_json::from_str(&text).unwrap();altered["schema"]=1.into();
        assert!(super::super::owned_leader_recovery::Descriptor::parse(&serde_json::to_string(&altered).unwrap(),approval.wallet()).is_err());
        restored
    };
    run(&leader_backend,leader.begin(Request::AdmitLeaderRecovery {frame:msg.envelope.bytes.clone()}).unwrap()).unwrap();
    run(&leader_backend,leader.begin(Request::MaterializeLeaderRecovery).unwrap()).unwrap();
    let ack={let e=leader.0.engine.borrow();let e=e.as_ref().unwrap();
        let StateEngine::LeaderRecoveryV5(v)=&e.flavor else {panic!("prepared reverse recovery")};
        super::super::owned_leader_recovery::PreparedAcknowledgement::issue(&descriptor,&v.state,e.revision.unwrap()).unwrap()};
    let raw=leader_backend.borrow().record.clone().unwrap();let writes=leader_backend.borrow().writes.len();
    let historical=super::super::owned_leader_recovery::HistoricalPrepared::open(&descriptor,&ack,&raw,&[40;32],public.maker.wallet()).unwrap();
    let metadata:serde_json::Value=serde_json::from_str(&historical.metadata().unwrap()).unwrap();
    assert_eq!(metadata["fundingReady"],false);assert_eq!(metadata["session32"],hex::encode(session.digest()));
    assert_eq!(leader_backend.borrow().writes.len(),writes);assert_eq!(leader_backend.borrow().record.as_ref().unwrap(),&raw);
    assert!(super::super::owned_leader_recovery::HistoricalPrepared::open(&descriptor,&ack,&raw,&[41;32],public.maker.wallet()).is_err());
    #[cfg(feature="basicswap-native-lock-spend")]
    if version==8 && !(cfg!(feature="basicswap-owned-follower-recovery") && active) {
        run(&leader_backend,leader.begin(Request::AdmitLockSpend).unwrap()).unwrap();
        run(&leader_backend,leader.begin(Request::MaterializeLockSpend).unwrap()).unwrap();
        let frame={
            let e=leader.0.engine.borrow();let e=e.as_ref().unwrap();
            let StateEngine::LeaderLockSpendV6(v)=&e.flavor else {panic!("reverse v8 lock-spend owner")};
            let prepared=v.state.prepared.as_ref().unwrap();
            assert_eq!(prepared.compact.len(),97);
            assert_eq!(v.state.binding.bid,original_bid);
            let mut wrong_bid=original_bid;wrong_bid[0]^=1;
            assert!(super::super::plain_refund::verify_leader_proof(8,&v.state.previous.own.public,&wrong_bid,&prepared.compact).is_err());
            prepared.frame.clone()
        };
        let PublicResult::LockSpendObserved(Some(_))=run(&follower_backend,
            follower.begin(Request::ObserveLockSpend {frame}).unwrap()).unwrap() else {panic!("reverse v8 follower rejected MSG4")};
    }
    #[cfg(feature="basicswap-owned-follower-recovery")]
    if active { reverse_staged_cold_restore(&leader,&leader_backend,&follower,&follower_backend,recovery_messages,
        original_checkpoint,offer_digest); }
    assert!(requester(&frames,graph).is_err());
    let mut forward=session.clone();forward.direction=Direction::LtcForWow;
    assert_ne!(state_leader::namespace(&session),state_leader::namespace(&forward));
}


#[cfg(feature="basicswap-owned-follower-recovery")]
impl super::super::owned_follower::Context for Rc<crate::basicswap::outbox::owned_offer::tests::Live> {
    fn revoke(&self) {self.revoke_fixture();}
}
#[cfg(feature="basicswap-owned-follower-recovery")]
#[test]
fn genuine_reverse_responder_uses_existing_follower_owner_without_requester_authority() {
    use super::super::owned_follower;
    let (admission,responder)=crate::basicswap::outbox::owned_offer::tests::reverse_tests::actual_reverse_owner_handoff(150,100000);
    let session=admission.session.clone();
    let backend=Rc::new(RefCell::new(Backend::new()));let entropy=Rc::new(Cell::new(0));
    fn run<F:Future>(backend:&Rc<RefCell<Backend>>,f:F)->F::Output {
        let mut f=Box::pin(f);for _ in 0..8192 {if let Poll::Ready(v)=poll(f.as_mut()){return v;}backend.borrow_mut().advance();}
        panic!("bounded native reverse follower owner schedule")
    }
    let (owner,handoff): (Rc<owned_follower::Owner<_,FakeStore,_,_>>,_) = run(&backend,
        owned_follower::Owner::from_reverse_responder(responder,admission,Zeroizing::new([4;32]),[20;32],Rng::new(Rc::clone(&entropy)))).unwrap();
    assert_eq!(handoff.session(),&session);
    let result=run(&backend,owner.create_v2(handoff,FakeStore(Rc::clone(&backend)))).unwrap();
    assert_eq!(result["session32"],hex::encode(session.digest()));assert_eq!(result["fundingReady"],false);
    assert_eq!(result["origin"],"reverse-maker-follower-v1");
    assert_eq!(result["economicAmounts"]["ltcAtoms"],"101000");assert_eq!(result["economicAmounts"]["wowAtoms"],"50000000000");
    assert_eq!(result["offerAmounts"]["amountFrom"],result["economicAmounts"]["wowAtoms"]);
    assert_eq!(result["offerAmounts"]["amountTo"],result["economicAmounts"]["ltcAtoms"]);
    let before=backend.borrow().record.clone();let draws=entropy.get();let writes=backend.borrow().writes.len();
    assert!(run(&backend,owner.prepare_connect()).is_err());
    assert_eq!(backend.borrow().record,before);assert_eq!(backend.borrow().writes.len(),writes);assert_eq!(entropy.get(),draws);
    let frames=run(&backend,owner.materialize_bid()).unwrap();assert!(!frames.is_empty());
    let snapshot=backend.borrow().record.clone();let writes=backend.borrow().writes.len();let draws=entropy.get();
    let cached=run(&backend,owner.materialize_bid()).unwrap();
    assert_eq!(frames.iter().map(|f|&f.wire).collect::<Vec<_>>(),cached.iter().map(|f|&f.wire).collect::<Vec<_>>());
    assert_eq!(backend.borrow().record,snapshot);assert_eq!(backend.borrow().writes.len(),writes);assert_eq!(entropy.get(),draws);
    owner.close();assert!(owner.metadata().is_err());assert_eq!(backend.borrow().record,snapshot);
}


#[cfg(feature="basicswap-owned-follower-recovery")]
#[test]
fn reverse_owner_failed_or_canceled_handoff_revokes_without_protocol_effects() {
    use super::super::owned_follower;
    use crate::basicswap::outbox::owned_offer::OwnerContext;
    for cancel in [false,true] {
        let (admission,responder)=crate::basicswap::outbox::owned_offer::tests::reverse_tests::actual_reverse_owner_handoff(150,100000);
        let context=responder.context();let entropy=Rc::new(Cell::new(0));
        let mut pending=Box::pin(owned_follower::Owner::<_,FakeStore,_,_>::from_reverse_responder(
            responder,admission,Zeroizing::new(if cancel {[4;32]} else {[5;32]}),[20;32],Rng::new(Rc::clone(&entropy))));
        if cancel {assert!(matches!(poll(pending.as_mut()),Poll::Pending));drop(pending);}
        else {let mut result=None;for _ in 0..4096 {if let Poll::Ready(value)=poll(pending.as_mut()){result=Some(value);break;}}
            assert!(result.expect("bounded failed handoff").is_err());}
        assert!(!context.observe().unwrap().active);assert_eq!(entropy.get(),0);
    }
}

/// Actual reverse capsule and all predecessor ciphertexts; only chain/store scheduling is synthetic.
#[cfg(feature="basicswap-owned-follower-recovery")]
fn reverse_staged_cold_restore<C:LiveContext+'static>(
    leader:&AsyncVault<FakeStore,C,Rng>, leader_backend:&Rc<RefCell<Backend>>,
    follower:&Vault,follower_backend:&Rc<RefCell<Backend>>,
    messaging:crate::basicswap::outbox::RecoveryMessagingRecord,
    original_checkpoint:Vec<u8>,offer_digest:[u8;32],
) {
    use super::super::{follower_recovery as recovery,owned_follower_recovery as owner};
    fn run<F:Future>(backends:&[Rc<RefCell<Backend>>],future:F)->F::Output {
        let mut f=Box::pin(future);for _ in 0..12000 {if let Poll::Ready(v)=poll(f.as_mut()){return v;}
            for b in backends {b.borrow_mut().advance();}}
        panic!("bounded reverse staged recovery schedule")
    }
    struct Lease {locator:recovery::RecoveryLocator}
    impl owner::Context for Lease {
        fn observe(&self)->Result<owner::Observation> {Ok(owner::Observation {wallet:self.locator.wallet,
            capsule:self.locator.capsule,generation:1,now:100,until:2000,active:true})}
    }
    run(&[Rc::clone(leader_backend)],leader.begin(Request::AdmitLockSpend).unwrap()).unwrap();
    run(&[Rc::clone(leader_backend)],leader.begin(Request::MaterializeLockSpend).unwrap()).unwrap();
    let frame={let e=leader.0.engine.borrow();let StateEngine::LeaderLockSpendV6(v)=&e.as_ref().unwrap().flavor else{panic!("V6")};
        let prepared=v.state.prepared.as_ref().unwrap();
        if v.state.previous.own.context.maker.terms().protocol_version==8 {
            assert_eq!(prepared.compact.len(),97);
            let mut wrong_bid=v.state.binding.bid;wrong_bid[0]^=1;
            assert!(super::super::plain_refund::verify_leader_proof(8,&v.state.previous.own.public,&wrong_bid,&prepared.compact).is_err());
        }
        prepared.frame.clone()};
    run(&[Rc::clone(follower_backend)],follower.begin(Request::RetainFollowerLockSpend {frame}).unwrap()).unwrap();
    let graph={let e=follower.0.engine.borrow();let StateEngine::FollowerRefundV4(v)=&e.as_ref().unwrap().flavor else{panic!("V4")};
        follower_funding::test_graph(&v.state,&v.original.admission)};
    let initial=super::owned_follower::recovery_tests::chain(&graph,None,None,105,None,false);
    run(&[Rc::clone(follower_backend)],follower.begin(Request::RetainFollowerLtcLockEvidence {raw:initial.to_string()}).unwrap()).unwrap();
    let mut fresh=initial.clone();fresh["prior_anchor"]=serde_json::json!({"height":initial["tip"]["height"],"hash":initial["tip"]["hash"],
        "hex":initial["tip"]["headers"].as_array().unwrap().last().unwrap()["hex"]});
    fresh["refund_spend"]=serde_json::Value::Null;fresh["swipe"]=serde_json::Value::Null;
    let policy=recovery::RecoveryPolicy {source:[81;32],artifact:[82;32],wallet:[1;32],
        wow_destination:follower_funding::test_stock_public_address(),per_weight:1,mask:1,max_fee:1_000_000_000,restore_origin:1};
    let (watch,scope)={let e=follower.0.engine.borrow();let e=e.as_ref().unwrap();let StateEngine::FollowerRefundV4(v)=&e.flavor else{panic!("V4")};
        let target=follower_funding::target(&v.state,&v.original.admission).unwrap();
        (recovery::WatchAcknowledgement {preparation:policy.preparation(v.original.admission.session.digest(),v.state.bound.graph,e.revision.unwrap()).unwrap(),
            address:target.address,restore_origin:1,start:1,scanned:10,tip:10,tip_hash:[83;32]},v.original.admission.route.scope)};
    let PublicResult::RecoveryIssued(issued)=run(&[Rc::clone(follower_backend)],follower.begin(Request::CaptureFollowerRecovery(Box::new(recovery::CaptureRequest {
        policy,watch,messaging,raw:fresh.to_string(),wallet:[1;32],backend:[20;32],offer_digest,scope}))).unwrap()).unwrap()
        else{panic!("actual reverse recovery capsule")};
    let locator=issued.capsule.locator();let locator_json=serde_json::to_value(&locator).unwrap();
    assert_eq!(locator_json["reverseOrigin"],"reverse-maker-follower-v1");
    let recovery_backend=Rc::new(RefCell::new(Backend::new()));
    let authenticated_key=issued.key.clone();
    let mut original=run(&[Rc::clone(&recovery_backend)],owner::Owner::create(FakeStore(Rc::clone(&recovery_backend)),Lease {locator:locator.clone()},
        issued.capsule,issued.key,Rng::new(Rc::new(Cell::new(0))))).unwrap();
    let archived=original.archive().unwrap();
    assert_eq!(owner::authenticate_archive(Zeroizing::new([4;32]),&locator,&archived.checkpoint).unwrap(),archived.metadata_json);
    assert!(owner::authenticate_archive(Zeroizing::new([5;32]),&locator,&archived.checkpoint).is_err());
    let mut missing=locator_json.clone();missing.as_object_mut().unwrap().remove("reverseOrigin");
    let missing:recovery::RecoveryLocator=serde_json::from_value(missing).unwrap();
    assert_eq!(Some(locator.original_namespace()), follower_backend.borrow().namespace);
    assert_ne!(missing.original_namespace(), locator.original_namespace());
    assert!(owner::authenticate_archive(Zeroizing::new([4;32]),&missing,&archived.checkpoint).is_err());
    // Even a correct decryption key cannot let a changed marker reinterpret the authenticated capsule.
    assert!(super::super::state_follower_recovery::State::decode(&archived.checkpoint,&authenticated_key,&missing).is_err());
    drop(authenticated_key);
    let mut wrong=locator_json;wrong["reverseOrigin"]="reverse-requester-leader-v1".into();
    assert!(serde_json::from_value::<recovery::RecoveryLocator>(wrong.clone()).is_err());
    wrong["reverseOrigin"]=serde_json::Value::Null;
    assert!(serde_json::from_value::<recovery::RecoveryLocator>(wrong).is_err());
    run(&[Rc::clone(&recovery_backend)],original.close()).unwrap();
    let protocol_raw=follower_backend.borrow().record.clone().unwrap();
    run(&[Rc::clone(follower_backend)],FakeStore(Rc::clone(follower_backend)).quiesce_and_release()).unwrap();
    // Recreate adapters only, preserving exact native-produced ciphertexts and predecessor identities.
    fn released(namespace:Namespace,raw:Vec<u8>)->Rc<RefCell<Backend>> {
        let mut b=Backend::new();b.namespace=Some(namespace);b.released_fence=Some([90;32]);b.record=Some(raw);Rc::new(RefCell::new(b))
    }
    let snapshots=[original_checkpoint,protocol_raw,archived.checkpoint];
    let namespaces=[Namespace(locator.scope),locator.original_namespace(),Namespace(locator.namespace)];
    for (which,root,selected) in [(0,[5;32],locator.clone()),(1,[4;32],missing),(2,[4;32],locator.clone())] {
        let stores=std::array::from_fn::<_,3,_>(|i|released(namespaces[i],snapshots[i].clone()));
        let draws=Rc::new(Cell::new(0));let mut rng=Rng::new(Rc::clone(&draws));rng.counter=90000;
        let result=run(&stores,owner::Owner::restore(stores.each_ref().map(|b|FakeStore(Rc::clone(b))),
            Lease {locator:selected.clone()},Zeroizing::new(root),selected,rng));
        if which<2 {
            assert!(result.is_err());assert_eq!(draws.get(),0);
            assert!(stores.iter().all(|b|b.borrow().successor_tokens==0));
        }else{
            let mut recovered=result.unwrap();assert_eq!(recovered.metadata().unwrap(),archived.metadata_json);
            assert!(stores.iter().all(|b|b.borrow().successor_confirmed));
            run(&stores,recovered.close()).unwrap();
        }
        for (b,raw) in stores.iter().zip(&snapshots) {assert_eq!(b.borrow().record.as_ref().unwrap(),raw);assert!(b.borrow().writes.is_empty());}
    }
}
