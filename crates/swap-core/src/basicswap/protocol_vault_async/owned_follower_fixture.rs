//! Synthetic scheduler/context, real original requester and V2/V4 cryptographic path.
//! No browser/custody, stock-peer, funded or canonical-chain qualification.
use super::super::{
    fenced_outbox::FencedOutboxStore,
    leader_admission::{
        AdmittedLeaderBid, ApprovedInput, ApprovedOutput, LeaderHostContext, LeaderHostSnapshot,
        LeaderTemplateApproval, PlanObservation,
    },
    own_offer_admission::FrozenResponderRoute,
    owned_follower as owned,
    owner_keys::OwnedStoreBinding,
    requester_owner_keys::RequesterBinding,
};
use super::*;
use crate::basicswap::{
    self as b,
    outbox::{
        owned_offer::{CheckedOwnOffer, OwnedResponderMessaging, OwnerContext, OwnerObservation},
        Outbox,
    },
};
use serde_json::json;

// Share the existing exact scheduler and store, not a second backend model.
impl Clone for FakeStore {
    fn clone(&self) -> Self {
        Self(Rc::clone(&self.0))
    }
}
struct SyntheticContext {
    owner: Cell<OwnerObservation>,
    plan: Cell<PlanObservation>,
    reads: Cell<usize>,
    callback: RefCell<Option<Box<dyn FnOnce()>>>,
}
impl OwnerContext for SyntheticContext {
    fn observe(&self) -> b::Result<OwnerObservation> {
        self.reads.set(self.reads.get() + 1);
        let callback=self.callback.borrow_mut().take();
        if let Some(work) = callback { work(); }
        Ok(self.owner.get())
    }
}
impl owned::Context for SyntheticContext {
    fn revoke(&self) {
        let mut o = self.owner.get();
        o.active = false;
        self.owner.set(o);
    }
}
impl LeaderHostContext for SyntheticContext {
    fn observe_leader(&self) -> b::Result<LeaderHostSnapshot> {
        let o = self.observe()?;
        let mut plan = self.plan.get();
        plan.now = o.now;
        Ok(LeaderHostSnapshot { owner: o, plan })
    }
}
fn context(scope: [u8; 32], approval: [u8; 32]) -> Rc<SyntheticContext> {
    Rc::new(SyntheticContext {
        owner: Cell::new(OwnerObservation {
            scope,
            approval,
            generation: 1,
            now: 100,
            active: true,
        }),
        plan: Cell::new(PlanObservation {
            commitment: [0; 32],
            generation: 1,
            now: 100,
            active: true,
        }),
        reads: Cell::new(0),
        callback: RefCell::new(None),
    })
}
fn advance<F: Future>(backend: &Rc<RefCell<Backend>>, future: F) -> F::Output {
    leader::run(backend, future)
}
fn proposal() -> serde_json::Value {
    json!({"protocol_version":"7","coin_from":"3","coin_to":"9","amount_from":"101000", "amount_to":"50000000000",
    "min_bid_amount":"101000","time_valid":"3600","lock_type":"2","lock_value":(if cfg!(feature="basicswap-funded-leader"){"172800"}else{"7680"}),"swap_type":"5","message_nets":"nostr",
    "fee_from":"1000","fee_to":"260000000","deadline":"3600"})
}
fn proposal_for(version: u64) -> serde_json::Value {
    let mut value=proposal();value["protocol_version"]=version.to_string().into();value
}
fn label(value: &str) -> [u8; 32] {
    hash(value.as_bytes())
}
fn root(rng: &mut Rng) -> Zeroizing<[u8; 32]> {
    let mut key = Zeroizing::new([0; 32]);
    rng.fill_bytes(key.as_mut());
    key
}
type Journal = FencedOutboxStore<FakeStore>;
type Follower = owned::Owner<Journal, FakeStore, SyntheticContext, Rng>;
struct Maker {
    journal: Outbox<Journal>,
    offer: CheckedOwnOffer,
    approval: own_offer_admission::MakerApproval,
    context: Rc<SyntheticContext>,
    backend: Rc<RefCell<Backend>>,
    rng: Rng,
    template: LeaderTemplateApproval,
}
fn maker() -> Maker { maker_policy(false) }
fn maker_policy(active: bool) -> Maker {
    maker_policy_for(active,7)
}
fn maker_policy_for(active: bool,version:u64) -> Maker {
    let mut maker_proposal = proposal_for(version);
    let cutoff = if active { "172900" } else { "5000" };
    maker_proposal["deadline"] = cutoff.into();
    let claim = json!({"mode":if active {"create-trade"} else {"create"},"walletScope32":hex::encode(label("synthetic maker wallet")),"approvalId32":hex::encode(label("synthetic maker approval")),
        "backendIdentity32":hex::encode(label("synthetic selected backend")),"session32":hex::encode(label("synthetic maker session")),
        "generation":"1","deadline":cutoff,"proposal":maker_proposal,"descriptor":null});
    let binding = OwnedStoreBinding::from_test_claim(&claim.to_string()).unwrap();
    let approval = binding.approval().unwrap().clone();
    let backend = Rc::new(RefCell::new(Backend::new()));
    let ctx = context(binding.namespace(), binding.descriptor().approval());
    let mut rng = Rng::new(Rc::new(Cell::new(0)));
    let key = root(&mut rng);
    let protector = binding.protector(&key);
    let store = Journal::new(FakeStore(Rc::clone(&backend)), &binding);
    let journal = if active {
        advance(&backend, Outbox::create_owned_trade(store, protector, binding.namespace(),
            approval.clone(), ctx.as_ref(), &mut rng, binding.take_initial_trade_policy().unwrap()))
    } else {
        advance(&backend, Outbox::create_owned(store, protector, binding.namespace(),
            approval.clone(), ctx.as_ref(), &mut rng))
    }.unwrap();
    let mut journal = journal;
    let offer = advance(
        &backend,
        journal.enqueue_owned_offer(
            &approval,
            &owned::public_discovery().unwrap().public_key(),
            ctx.as_ref(),
            &mut rng,
        ),
    )
    .unwrap();
    let destination = label("synthetic leader return")[..20].try_into().unwrap();
    let template = LeaderTemplateApproval::new(
        &approval,
        label("synthetic template"),
        destination,
        vec![ApprovedInput::new(
            label("synthetic lock input"),
            1,
            0xfffffffd,
            151500,
        )],
        vec![
            ApprovedOutput::Swap,
            ApprovedOutput::Change {
                value: 50000,
                script: b::ltc_graph::Destination::p2wpkh(
                    label("synthetic maker change")[..20].try_into().unwrap(),
                )
                .script()
                .into_bytes(),
            },
        ],
        500,
        if active { 172900 } else { 3600 },
    )
    .unwrap();
    ctx.plan.set(PlanObservation {
        commitment: template.commitment(),
        generation: 1,
        now: 100,
        active: true,
    });
    Maker {
        journal,
        offer,
        approval,
        context: ctx,
        backend,
        rng,
        template,
    }
}
struct Setup {
    owner: Rc<Follower>,
    context: Rc<SyntheticContext>,
    outbox: Rc<RefCell<Backend>>,
    protocol: Rc<RefCell<Backend>>,
    draws: Rc<Cell<usize>>,
    #[cfg(feature="basicswap-owned-follower-recovery")]
    root:Zeroizing<[u8;32]>,
}
fn follower(offer: &[u8]) -> Setup { follower_policy(offer, false) }
fn follower_policy(offer: &[u8], active: bool) -> Setup {
    follower_policy_for(offer,active,7)
}
fn follower_policy_for(offer: &[u8], active: bool,version:u64) -> Setup {
    let mut selected_proposal=proposal_for(version);
    if active {selected_proposal["deadline"]="172900".into();}
    let claim = requester_claim(offer,&selected_proposal,if active {"172900"}else{"3600"});
    let binding = Rc::new(if active { RequesterBinding::from_initial_active_test_claim(&claim.to_string()) }
        else { RequesterBinding::from_test_claim(&claim.to_string()) }.unwrap());
    follower_from_binding(binding)
}
fn requester_claim(offer:&[u8],selected_proposal:&serde_json::Value,cutoff:&str)->serde_json::Value {
    json!({"schema":1,"mode":"create-request","walletScope32":hex::encode(label("synthetic follower wallet")),
        "approvalId32":hex::encode(label("synthetic follower approval")),"backendIdentity32":hex::encode(label("synthetic selected backend")),
        "session32":hex::encode(label("synthetic follower session")),"generation":"1","deadline":cutoff,"offerDigest32":hex::encode(hash(offer)),
        "offerWireHex":hex::encode(offer),"destination20":hex::encode(&label("synthetic follower receive")[..20]),"proposal":selected_proposal})
}
#[test]
fn public_follower_creation_requires_current_protocol() {
    for active in [false, true] {
        let mut p=proposal();
        let cutoff=if active { p["deadline"]="172900".into(); "172900" } else { "3600" };
        let legacy=requester_claim(&[1],&p,cutoff);
        assert!(RequesterBinding::from_public_test_claim(&legacy.to_string(),active).is_err());
        p["protocol_version"]="8".into();
        let current=requester_claim(&[1],&p,cutoff);
        assert!(RequesterBinding::from_public_test_claim(&current.to_string(),active).is_ok());
    }
}
fn follower_from_binding(binding:Rc<RequesterBinding>)->Setup {
    let ctx = context(binding.namespace(), binding.descriptor().approval());
    let outbox = Rc::new(RefCell::new(Backend::new()));
    let protocol = Rc::new(RefCell::new(Backend::new()));
    let draws = Rc::new(Cell::new(0));
    let mut rng = Rng::new(Rc::clone(&draws));
    rng.counter = 10_000;
    let key = root(&mut rng);
    let protector = binding.protector(&key);
    let sibling = binding.protocol_sibling(&key);
    let store = Journal::new_follower(FakeStore(Rc::clone(&outbox)), &binding);
    let owner = Follower::new(store, binding, Rc::clone(&ctx), protector, sibling, rng);
    Setup {
        owner,
        context: ctx,
        outbox,
        protocol,
        draws,
        #[cfg(feature="basicswap-owned-follower-recovery")]
        root:key,
    }
}
type Responder = OwnedResponderMessaging<Journal, SyntheticContext>;
fn ack(
    maker: Maker,
    connect: &[u8],
) -> (
    Responder,
    Vec<u8>,
    own_offer_admission::MakerApproval,
    LeaderTemplateApproval,
    Rc<SyntheticContext>,
    Rc<RefCell<Backend>>,
    Rng,
) {
    let Maker {
        mut journal,
        offer,
        approval,
        context,
        backend,
        mut rng,
        template,
    } = maker;
    let request = journal
        .receive_owned_request(connect, context.as_ref())
        .unwrap();
    let ack = advance(
        &backend,
        journal.enqueue_owned_ack(&offer, &request, &approval, context.as_ref(), &mut rng),
    )
    .unwrap();
    let wire = ack.bytes().to_vec();
    let route =
        FrozenResponderRoute::from_responder(&offer, &request, ack, &approval, 100).unwrap();
    let responder = advance(
        &backend,
        journal.pin_owned_responder(route, Rc::clone(&context)),
    )
    .unwrap();
    (responder, wire, approval, template, context, backend, rng)
}
#[test]
fn owned_follower_original_requester_reaches_v4_and_repeats_only_exact_ciphertext() { original_follower_claim_chain(0); }
fn original_follower_claim_chain(_claim_mode:u8) { original_follower_chain(_claim_mode, false); }
#[cfg(feature="basicswap-funded-leader")]
#[test]
fn original_active_follower_retains_genuine_long_frames_after_negotiation_expiry() {
    original_follower_chain(0, true);
}
fn original_follower_chain(_claim_mode:u8, active:bool) {
    original_follower_chain_version(_claim_mode,active,7)
}
fn original_follower_chain_version(_claim_mode:u8, active:bool,version:u64) {
    let maker = maker_policy_for(active,version);
    let setup = if active && _claim_mode==62{let mut proposal=proposal_for(version);proposal["deadline"]="15401".into();let claim=requester_claim(maker.offer.bytes(),&proposal,"15401");
        follower_from_binding(Rc::new(RequesterBinding::from_initial_active_test_claim(&claim.to_string()).unwrap()))}else{follower_policy_for(maker.offer.bytes(),active,version)};
    let connect = advance(&setup.outbox, setup.owner.prepare_connect()).unwrap();
    let connect_record = setup.outbox.borrow().record.clone();
    let draws = setup.draws.get();
    let again = advance(&setup.outbox, setup.owner.prepare_connect()).unwrap();
    assert!(connect.wire == again.wire, "CONNECT ciphertext changed");
    assert_eq!(setup.draws.get(), draws);
    assert!(setup.outbox.borrow().record == connect_record);
    let (mut responder, ack, approval, template, host, maker_backend, mut rng) =
        ack(maker, &connect.wire);
    let before = setup.outbox.borrow().record.clone();
    let draws = setup.draws.get();
    let mut bad = ack.clone();
    let last = bad.len() - 2;
    bad[last] ^= 1;
    assert!(setup.owner.inspect_ack(&bad).is_err());
    assert!(setup.outbox.borrow().record == before);
    assert_eq!(setup.draws.get(), draws);
    setup.owner.inspect_ack(&ack).unwrap();
    let handoff = advance(&setup.outbox, setup.owner.accept_ack(&ack)).unwrap();
    let session = handoff.session().digest();
    let namespace = handoff.namespace();
    assert_ne!(session, namespace);
    advance(
        &setup.protocol,
        setup
            .owner
            .create_v2(handoff, FakeStore(Rc::clone(&setup.protocol))),
    )
    .unwrap();
    if active && (30..=32).contains(&_claim_mode) {
        let mut current=setup.context.owner.get();current.now=match _claim_mode{30=>connect.valid_until,31=>connect.valid_until-599,_=>99};setup.context.owner.set(current);
        let before=setup.protocol.borrow().record.clone();let writes=setup.protocol.borrow().writes.len();let draws=setup.draws.get();
        assert!(advance(&setup.protocol,setup.owner.materialize_bid()).is_err());
        if _claim_mode==31 {
            // Reservation is durable before the unchanged proof headroom check.
            assert_eq!(setup.protocol.borrow().writes.len(),writes+1);
            assert!(setup.protocol.borrow().record!=before);
        } else {
            assert!(setup.protocol.borrow().record==before);assert_eq!(setup.protocol.borrow().writes.len(),writes);assert_eq!(setup.draws.get(),draws);
        }
        assert!(setup.owner.metadata().is_err());
        let record=setup.protocol.borrow().record.clone();let draws=setup.draws.get();let writes=setup.protocol.borrow().writes.len();
        assert!(advance(&setup.protocol,setup.owner.materialize_bid()).is_err());
        assert!(setup.protocol.borrow().record==record);assert_eq!(setup.draws.get(),draws);assert_eq!(setup.protocol.borrow().writes.len(),writes);
        return;
    }
    let bid = advance(&setup.protocol, setup.owner.materialize_bid()).unwrap();
    let record = setup.protocol.borrow().record.clone();
    let draws = setup.draws.get();
    let again = advance(&setup.protocol, setup.owner.materialize_bid()).unwrap();
    assert!(bid.iter().zip(&again).all(|(a, b)| a.wire == b.wire));
    assert_eq!(setup.draws.get(), draws);
    assert!(setup.protocol.borrow().record == record);
    responder.receive_follower_bid(&bid[0].wire).unwrap();
    for part in &bid[1..] {
        responder.accept_follower_split(&part.wire).unwrap();
    }
    let (parent, proof) = responder.verified_follower().unwrap();
    let admitted = if active {
        #[cfg(feature="basicswap-owned-leader-preparation")]
        { AdmittedLeaderBid::new_initial_trade(&responder, approval, template, parent, proof, 100).unwrap() }
        #[cfg(not(feature="basicswap-owned-leader-preparation"))]
        { panic!("active counterpart requires the existing initial-trade owner") }
    } else { AdmittedLeaderBid::new(responder.route(), approval, template, parent, proof, 100).unwrap() };
    let messaging = if active {
        #[cfg(feature="basicswap-owned-leader-preparation")]
        { responder.bind_initial_trade(&admitted).unwrap() }
        #[cfg(not(feature="basicswap-owned-leader-preparation"))]
        { panic!("active counterpart requires the existing initial-trade owner") }
    } else { responder.bind(&admitted).unwrap() };
    let leader_protocol = Rc::new(RefCell::new(Backend::new()));
    let protector = root(&mut rng);
    let leader = AsyncVault::new_leader(
        FakeStore(Rc::clone(&leader_protocol)),
        Rc::clone(&host),
        admitted,
        Box::new(messaging),
        1,
        protector,
        rng,
    );
    advance(&leader_protocol, leader.begin(Request::CreateV3).unwrap()).unwrap();
    let PublicResult::LeaderCommitted(accept) = advance(
        &leader_protocol,
        leader.begin(Request::MaterializeLeader).unwrap(),
    )
    .unwrap() else {
        panic!("actual leader Accept missing")
    };
    let frames: Vec<_> = accept.envelopes.into_iter().map(|f| f.bytes).collect();
    let before = setup.protocol.borrow().record.clone();
    let draws = setup.draws.get();
    for frame in &frames {
        setup.owner.inspect_leader_message(frame).unwrap();
    }
    let checked = setup.owner.inspect_accept(&frames).unwrap();
    assert_eq!(checked["kind"], "accept");
    let mut corrupt = frames.clone();
    let last = corrupt[1].len() - 2;
    corrupt[1][last] ^= 1;
    assert!(setup.owner.inspect_accept(&corrupt).is_err());
    assert_eq!(setup.draws.get(), draws);
    assert!(setup.protocol.borrow().record == before);
    setup.owner.inspect_accept(&frames).unwrap();
    #[cfg(feature="basicswap-funded-leader")]
    if active && (20..=26).contains(&_claim_mode) {
        active_first_result_lifecycle(&setup,&frames,_claim_mode,checked["validUntil"].as_str().unwrap().parse().unwrap());
        return;
    }
    let msg3 = advance(&setup.protocol, setup.owner.prepare_refund(&frames)).unwrap();
    assert_eq!(msg3.expires - msg3.sent, if active { 172800 } else { 3600 });
    if active {
        assert!(msg3.valid_until > 15400);
        let mut rng=Rng::new(Rc::new(Cell::new(0)));
        setup.owner.test_active_cold(&mut rng);
    }
    let record = setup.protocol.borrow().record.clone();
    let draws = setup.draws.get();
    let same = advance(&setup.protocol, setup.owner.prepare_refund(&frames)).unwrap();
    assert!(msg3.wire == same.wire, "MSG3 ciphertext changed");
    assert_eq!(setup.draws.get(), draws);
    assert!(setup.protocol.borrow().record == record);
    #[cfg(feature="basicswap-native-lock-spend")]
    {
        advance(&leader_protocol,leader.begin(Request::AdmitLeaderRecovery{frame:msg3.wire.clone()}).unwrap()).unwrap();
        advance(&leader_protocol,leader.begin(Request::MaterializeLeaderRecovery).unwrap()).unwrap();
        let mut now=host.owner.get();now.now=200;host.owner.set(now);let mut now=setup.context.owner.get();now.now=200;setup.context.owner.set(now);
        advance(&leader_protocol,leader.begin(Request::AdmitLockSpend).unwrap()).unwrap();
        advance(&leader_protocol,leader.begin(Request::MaterializeLockSpend).unwrap()).unwrap();
        let frame={let e=leader.0.engine.borrow();let StateEngine::LeaderLockSpendV6(v)=&e.as_ref().unwrap().flavor else{panic!("V6")};v.state.prepared.as_ref().unwrap().frame.clone()};
        #[cfg(feature="basicswap-funded-leader")]
        if active {
            let make_release=|variant|{let mut borrowed=leader.0.engine.borrow_mut();let engine=borrowed.as_mut().unwrap();let StateEngine::LeaderLockSpendV6(v)=&mut engine.flavor else{panic!("V6")};
                let payload=super::owned_leader_preparation::ReleaseFixture::original(&v.state.binding,v.state.prepared.as_ref().unwrap(),variant);
                assert!(payload.encode().unwrap().len()<=2048);
                let mut draft=v.original.messaging.prepare_stock_release_fixture(&payload,&mut engine.rng).unwrap();
                let mut ready=false;for _ in 0..245{if draft.advance_work(4096).unwrap()==b::WorkProgress::Ready{ready=true;break;}}assert!(ready);
                v.original.messaging.finish(payload.session(),draft,payload.sent(),&mut engine.rng).unwrap().as_bytes().to_vec()};
            let release=make_release(0);
            let unrelated=if _claim_mode==77 {vec![make_release(1),make_release(3)]}else{Vec::new()};
            let mut now=setup.context.owner.get();now.now=4000;setup.context.owner.set(now);
            assert!(setup.owner.inspect_accept(&frames).is_err(), "expired Accept cannot be readmitted");
            let cached=advance(&setup.protocol,setup.owner.prepare_refund(&frames)).unwrap();
            assert_eq!(cached.wire,msg3.wire);
            assert_eq!(setup.draws.get(),draws);
            assert!(setup.protocol.borrow().record==record);
            let mut changed=frames.clone();changed[0][0]^=1;
            assert!(advance(&setup.protocol,setup.owner.prepare_refund(&changed)).is_err());
            let observed=advance(&setup.protocol,setup.owner.retain_lock_spend(&frame)).unwrap();
            let until=observed["validUntil"].as_str().unwrap().parse::<u64>().unwrap();
            assert!(until>4000u64.checked_add(11400).unwrap());
            assert_eq!(observed["fundingReady"],false);
            let sequence=bitcoin::Sequence::from_512_second_intervals((172800u32/512) as u16);
            assert!(super::leader_settlement::check_completion_budget(4000,until,until,sequence).is_ok());
            assert!(super::leader_settlement::check_completion_budget(4000,3600,3600,sequence).is_err());
            #[cfg(feature="basicswap-owned-follower-recovery")]
            if (60..=77).contains(&_claim_mode) {let engine=leader.0.engine.borrow();let StateEngine::LeaderLockSpendV6(v)=&engine.as_ref().unwrap().flavor else{panic!("V6")};let recovery=v.state.previous.prepared.as_ref().unwrap();
                let graph = setup.owner.test_ltc_graph();
                let variants = if _claim_mode == 60 { [1, 2, 3, 0x81, 0x82, 0x83, 0, 0x40, 0xff].into_iter().map(|flag| {
                    let resign = |raw: &[u8], parent: &bitcoin::Transaction| {
                        let mut tx: bitcoin::Transaction = bitcoin::consensus::deserialize(raw).unwrap();
                        let id = tx.compute_txid(); let witness_id = tx.compute_wtxid();
                        let mut witness = tx.input[0].witness.to_vec();
                        let script = bitcoin::ScriptBuf::from_bytes(witness.last().unwrap().clone());
                        witness[1] = v.state.previous.own.test_observed_signature(&tx, &script,
                            &parent.output[tx.input[0].previous_output.vout as usize], flag);
                        tx.input[0].witness = bitcoin::Witness::from_slice(&witness);
                        assert_eq!(tx.compute_txid(), id); assert_ne!(tx.compute_wtxid(), witness_id);
                        bitcoin::consensus::serialize(&tx)
                    };
                    (resign(&recovery.refund, &graph.lock), resign(&recovery.refund_spend, &graph.refund))
                }).collect::<Vec<_>>() } else { Vec::new() };
                recovery_tests::exercise(&setup,&release,&recovery.refund,&recovery.refund_spend,_claim_mode,&variants,&unrelated);return;}
            if _claim_mode>=40 {ltc_funding_tests::exercise(&setup,&release,_claim_mode);return;}
            let claim=advance(&setup.protocol,setup.owner.prepare_claim(&release)).unwrap();
            assert_eq!(claim["fundingReady"],false);
            let record=setup.protocol.borrow().record.clone();let writes=setup.protocol.borrow().writes.len();let draws=setup.draws.get();
            assert_eq!(claim,advance(&setup.protocol,setup.owner.prepare_claim(&release)).unwrap());
            assert!(setup.protocol.borrow().record==record);assert_eq!(setup.protocol.borrow().writes.len(),writes);assert_eq!(setup.draws.get(),draws);
            return;
        }
        let mut changed_second=None;
        #[cfg(feature="basicswap-funded-leader")]
        let mut wrong_msg4=None;
        for variant in 0..4 {
            let candidate={let mut e=leader.0.engine.borrow_mut();let e=e.as_mut().unwrap();let StateEngine::LeaderLockSpendV6(v)=&mut e.flavor else{panic!("V6")};
                let payload=v.state.prepared.as_ref().unwrap().hostile_peer_fixture(&v.state.binding,variant);
                let mut draft=v.original.messaging.prepare_stock_lock_spend_fixture(&payload,&mut e.rng).unwrap();
                let mut ready=false;for _ in 0..245{if draft.advance_work(4096).unwrap()==crate::basicswap::WorkProgress::Ready{ready=true;break;}}assert!(ready);
                v.original.messaging.finish(payload.session(),draft,payload.sent(),&mut e.rng).unwrap().as_bytes().to_vec()};
            if variant==3{changed_second=Some(candidate);continue;}
            #[cfg(feature="basicswap-funded-leader")]
            if variant==0{wrong_msg4=Some(candidate.clone());}
            let record=setup.protocol.borrow().record.clone();let draws=setup.draws.get();
            assert!(advance(&setup.protocol,setup.owner.retain_lock_spend(&candidate)).is_err(),"authenticated wrong Bid/claim/compact accepted");
            assert!(setup.protocol.borrow().record==record);assert_eq!(setup.draws.get(),draws);
        }
        let record=setup.protocol.borrow().record.clone();let draws=setup.draws.get();let mut bad=frame.clone();let last=bad.len()-2;bad[last]^=1;
        assert!(advance(&setup.protocol,setup.owner.retain_lock_spend(&bad)).is_err());assert!(setup.protocol.borrow().record==record);assert_eq!(setup.draws.get(),draws);
        let first=advance(&setup.protocol,setup.owner.retain_lock_spend(&frame)).unwrap();assert_eq!(first["fundingReady"],false);assert_eq!(first["kind"],"verified-msg4");
        #[cfg(feature="basicswap-funded-leader")]
        if _claim_mode==51 {ltc_funding_tests::prototype_refusal(&setup);return;}
        let record=setup.protocol.borrow().record.clone();let draws=setup.draws.get();let writes=setup.protocol.borrow().writes.len();
        assert_eq!(first,advance(&setup.protocol,setup.owner.retain_lock_spend(&frame)).unwrap());assert_eq!(setup.draws.get(),draws);assert_eq!(setup.protocol.borrow().writes.len(),writes);assert!(setup.protocol.borrow().record==record);
        assert!(advance(&setup.protocol,setup.owner.retain_lock_spend(&bad)).is_err());assert!(setup.protocol.borrow().record==record);assert_eq!(setup.draws.get(),draws);
        assert!(advance(&setup.protocol,setup.owner.retain_lock_spend(&changed_second.unwrap())).is_err());assert!(setup.protocol.borrow().record==record);assert_eq!(setup.draws.get(),draws);
        #[cfg(feature="basicswap-funded-leader")]
        {
            let mut releases=Vec::new();
            for variant in [1,2,0,3] {
                let candidate={let mut borrowed=leader.0.engine.borrow_mut();let engine=borrowed.as_mut().unwrap();let StateEngine::LeaderLockSpendV6(v)=&mut engine.flavor else{panic!("V6")};
                    let payload=super::owned_leader_preparation::ReleaseFixture::original(&v.state.binding,v.state.prepared.as_ref().unwrap(),variant);
                    let mut draft=v.original.messaging.prepare_stock_release_fixture(&payload,&mut engine.rng).unwrap();
                    let mut ready=false;for _ in 0..245{if draft.advance_work(4096).unwrap()==b::WorkProgress::Ready{ready=true;break;}}assert!(ready);
                    v.original.messaging.finish(payload.session(),draft,payload.sent(),&mut engine.rng).unwrap().as_bytes().to_vec()};releases.push(candidate);
            }
            if _claim_mode!=0{claim_lifecycle(&setup,&releases[2],_claim_mode);return;}
            let before=setup.protocol.borrow().record.clone();let draws=setup.draws.get();let computations=follower_claim::computations();
            for hostile in &releases[..2]{assert!(advance(&setup.protocol,setup.owner.prepare_claim(hostile)).is_err());assert!(setup.protocol.borrow().record==before);assert_eq!(setup.draws.get(),draws);assert_eq!(follower_claim::computations(),computations);}
            let writes=setup.protocol.borrow().writes.len();
            let claim=advance(&setup.protocol,setup.owner.prepare_claim(&releases[2])).unwrap();assert_eq!(claim["fundingReady"],false);assert_eq!(claim["kind"],"signed-claim");
            assert_eq!(setup.protocol.borrow().writes.len(),writes+2);assert_eq!(follower_claim::computations(),computations+1);
            let record=setup.protocol.borrow().record.clone();let draws=setup.draws.get();let writes=setup.protocol.borrow().writes.len();
            assert_eq!(claim,advance(&setup.protocol,setup.owner.prepare_claim(&releases[2])).unwrap());assert_eq!(setup.draws.get(),draws);assert_eq!(setup.protocol.borrow().writes.len(),writes);assert_eq!(follower_claim::computations(),computations+1);
            assert!(advance(&setup.protocol,setup.owner.prepare_claim(&releases[3])).is_err());assert!(setup.protocol.borrow().record==record);assert_eq!(setup.draws.get(),draws);
            let records=setup.protocol.borrow().writes.clone();let mut rng=Rng::new(Rc::new(Cell::new(0)));setup.owner.test_claim_records(&records,&mut rng);
            setup.owner.test_frame_substitutions(&wrong_msg4.unwrap(),&releases[0],&mut rng);
        }

    }
    let metadata = setup.owner.metadata().unwrap();
    assert_eq!(metadata["phase"], "msg3");
    assert_eq!(metadata["fundingReady"], false);
    let record = setup.protocol.borrow().record.clone();
    let draws = setup.draws.get();
    // A cached ciphertext is not permission to outlive the original owner.
    let context = Rc::clone(&setup.context);
    setup.context.callback.replace(Some(Box::new(move || {
        let mut current = context.owner.get();
        current.now = 3600;
        context.owner.set(current);
    })));
    assert!(advance(&setup.protocol, setup.owner.prepare_refund(&frames)).is_err());
    assert_eq!(setup.draws.get(), draws);
    assert!(setup.protocol.borrow().record == record);
    assert!(setup.owner.metadata().is_err());
    assert!(!setup.context.owner.get().active);
    assert!(maker_backend.borrow().record.is_some());
}

#[test]
fn owned_follower_ack_preflight_reentry_and_revocation_preserve_or_retire_original_owner() {
    let maker = maker();
    let setup = follower(maker.offer.bytes());
    let connect = advance(&setup.outbox, setup.owner.prepare_connect()).unwrap();
    let (_, ack, _, _, _, _, _) = ack(maker, &connect.wire);
    let before = setup.outbox.borrow().record.clone();
    let draws = setup.draws.get();
    let weak = Rc::downgrade(&setup.owner);
    let copied = ack.clone();
    setup.context.callback.replace(Some(Box::new(move || {
        assert!(
            weak.upgrade().unwrap().inspect_ack(&copied).is_err(),
            "reentry must refuse Busy"
        );
    })));
    setup.owner.inspect_ack(&ack).unwrap();
    assert_eq!(setup.draws.get(), draws);
    assert!(setup.outbox.borrow().record == before);
    let weak = Rc::downgrade(&setup.owner);
    setup
        .context
        .callback
        .replace(Some(Box::new(move || weak.upgrade().unwrap().close())));
    assert!(setup.owner.inspect_ack(&ack).is_err());
    assert!(setup.owner.metadata().is_err());
    assert!(setup.outbox.borrow().record == before);
}
#[test]
fn owned_follower_changed_generation_cannot_revive_by_restoring_old_public_values() {
    let maker = maker();
    let setup = follower(maker.offer.bytes());
    advance(&setup.outbox, setup.owner.prepare_connect()).unwrap();
    let before = setup.outbox.borrow().record.clone();
    let draws = setup.draws.get();
    let original = setup.context.owner.get();
    let mut changed = original;
    changed.generation += 1;
    setup.context.owner.set(changed);
    assert!(advance(&setup.outbox, setup.owner.prepare_connect()).is_err());
    setup.context.owner.set(original);
    assert!(advance(&setup.outbox, setup.owner.prepare_connect()).is_err());
    assert_eq!(setup.draws.get(), draws);
    assert!(setup.outbox.borrow().record == before);
}
#[test]
fn owned_follower_ack_or_created_applied_unknown_is_terminal_and_retains_ciphertext() {
    for at_created in [false, true] {
        let maker = maker();
        let setup = follower(maker.offer.bytes());
        let connect = advance(&setup.outbox, setup.owner.prepare_connect()).unwrap();
        let (_, ack, _, _, _, _, _) = ack(maker, &connect.wire);
        if !at_created {
            let before = setup.outbox.borrow().record.clone();
            setup.outbox.borrow_mut().fault = Fault::UnknownAfterCommit;
            assert!(advance(&setup.outbox, setup.owner.accept_ack(&ack)).is_err());
            assert!(setup.outbox.borrow().record.is_some());
            assert!(setup.outbox.borrow().record != before);
            setup.outbox.borrow_mut().fault = Fault::None;
        } else {
            let handoff = advance(&setup.outbox, setup.owner.accept_ack(&ack)).unwrap();
            setup.protocol.borrow_mut().fault = Fault::UnknownAfterCommit;
            assert!(matches!(
                advance(
                    &setup.protocol,
                    setup
                        .owner
                        .create_v2(handoff, FakeStore(Rc::clone(&setup.protocol)))
                ),
                Err(Failure::Storage(StoreError::OutcomeUnknown(_)))
            ));
            assert!(setup.protocol.borrow().record.is_some());
            setup.protocol.borrow_mut().fault = Fault::None;
        }
        let draws = setup.draws.get();
        let record = setup.protocol.borrow().record.clone();
        assert!(advance(&setup.protocol, setup.owner.materialize_bid()).is_err());
        assert!(setup.owner.metadata().is_err());
        assert_eq!(setup.draws.get(), draws);
        assert!(setup.protocol.borrow().record == record);
    }
}

#[test]
fn owned_follower_unconsumed_protocol_handoff_is_terminal_without_created_write() {
    let maker = maker();
    let setup = follower(maker.offer.bytes());
    let connect = advance(&setup.outbox, setup.owner.prepare_connect()).unwrap();
    let (_, ack, _, _, _, _, _) = ack(maker, &connect.wire);
    let handoff = advance(&setup.outbox, setup.owner.accept_ack(&ack)).unwrap();
    let record = setup.outbox.borrow().record.clone();
    let draws = setup.draws.get();
    drop(handoff);
    assert!(setup.owner.metadata().is_err());
    assert!(setup.protocol.borrow().record.is_none());
    assert!(setup.outbox.borrow().record == record);
    assert!(advance(&setup.outbox, setup.owner.accept_ack(&ack)).is_err());
    assert_eq!(setup.draws.get(), draws);
}

#[test]
fn owned_follower_created_readback_failure_or_canceled_bid_never_reenters_producer() {
    for canceled in [false, true] {
        let maker = maker();
        let setup = follower(maker.offer.bytes());
        let connect = advance(&setup.outbox, setup.owner.prepare_connect()).unwrap();
        let (_, ack, _, _, _, _, _) = ack(maker, &connect.wire);
        let handoff = advance(&setup.outbox, setup.owner.accept_ack(&ack)).unwrap();
        if !canceled {
            setup.protocol.borrow_mut().fault = Fault::TamperReadback;
            assert!(advance(
                &setup.protocol,
                setup
                    .owner
                    .create_v2(handoff, FakeStore(Rc::clone(&setup.protocol)))
            )
            .is_err());
            assert!(
                setup.protocol.borrow().record.is_some(),
                "Created CAS applied before bad readback"
            );
            setup.protocol.borrow_mut().fault = Fault::None;
        } else {
            advance(
                &setup.protocol,
                setup
                    .owner
                    .create_v2(handoff, FakeStore(Rc::clone(&setup.protocol))),
            )
            .unwrap();
            let before = setup.protocol.borrow().record.clone();
            let mut operation = Box::pin(setup.owner.materialize_bid());
            let mut applied = false;
            for _ in 0..256 {
                assert!(poll(operation.as_mut()).is_pending());
                setup.protocol.borrow_mut().advance();
                if setup.protocol.borrow().record != before {
                    applied = true;
                    break;
                }
            }
            assert!(
                applied,
                "durable producer reservation must precede cancellation"
            );
            drop(operation);
            while setup.protocol.borrow_mut().advance() {}
        }
        let record = setup.protocol.borrow().record.clone();
        let draws = setup.draws.get();
        assert!(setup.owner.metadata().is_err());
        assert!(advance(&setup.protocol, setup.owner.materialize_bid()).is_err());
        assert_eq!(setup.draws.get(), draws);
        assert!(setup.protocol.borrow().record == record);
    }
}

#[test]
fn owned_follower_discovery_exposes_only_a_live_authenticated_offer_after_serialization() {
    let maker = maker();
    let wire = maker.offer.bytes();
    let projection = owned::inspect_offer(wire, || Ok(100)).unwrap();
    let value: serde_json::Value = serde_json::from_str(&projection).unwrap();
    let until = value["validUntil"]
        .as_str()
        .unwrap()
        .parse::<u64>()
        .unwrap();
    for final_now in [until - 1, until, until + 1, 99] {
        let mut samples = 0;
        let result = owned::inspect_offer(wire, || {
            samples += 1;
            Ok(if samples == 1 { 100 } else { final_now })
        });
        assert_eq!(
            samples, 2,
            "real offer auth and serialization must precede final sample"
        );
        assert_eq!(result.is_ok(), final_now == until - 1);
        if let Ok(encoded) = result {
            assert_eq!(
                encoded, projection,
                "time checks must not rewrite the authenticated projection"
            );
        }
    }
}

#[cfg(feature="basicswap-funded-leader")]
fn claim_lifecycle(setup:&Setup,frame:&[u8],mode:u8){
    let baseline=setup.protocol.borrow().writes.len();let computed=follower_claim::computations();
    let mut operation=Box::pin(setup.owner.prepare_claim(frame));let mut held=0u8;let mut injected=false;let mut completed=None;
    for _ in 0..8192 {
        if let Poll::Ready(value)=poll(operation.as_mut()){completed=Some(value);break;}
        let (writes,job)={let b=setup.protocol.borrow();(b.writes.len()-baseline,b.jobs.iter().find(|j|j.phase!=Phase::Delivered).map(|j|(j.command.kind,j.phase)))};
        if let Some((kind,phase))=job {
            if mode==1 && phase==Phase::Applied && (kind==Kind::Commit || kind==Kind::Readback) {
                let bit=match(kind,writes){(Kind::Commit,1)=>1,(Kind::Readback,1)=>2,(Kind::Commit,2)=>4,(Kind::Readback,2)=>8,_=>0};
                if bit!=0 && held&bit==0 {held|=bit;assert_eq!(follower_claim::computations(),computed+usize::from(writes==2));
                    for _ in 0..3{assert!(poll(operation.as_mut()).is_pending());}
                }
            }
            if !injected {
                let target=match mode{3|6|7|9=>2,_=>1};
                if matches!(mode,2|3) && kind==Kind::Commit && phase==Phase::Applied && writes==target {
                    assert_eq!(follower_claim::computations(),computed+usize::from(target==2));
                    drop(operation);while setup.protocol.borrow_mut().advance(){}
                    let record=setup.protocol.borrow().record.clone();assert!(setup.owner.metadata().is_err());assert!(advance(&setup.protocol,setup.owner.prepare_claim(frame)).is_err());assert!(setup.protocol.borrow().record==record);return;
                }
                if matches!(mode,4|5|6|7|10) && kind==Kind::Commit && phase==Phase::Queued && writes+1==target {
                    setup.protocol.borrow_mut().fault=match mode{4|6=>Fault::UnknownAfterCommit,5|7=>Fault::TamperReadback,_=>Fault::StaleFence};injected=true;
                }
                if matches!(mode,8|9) && kind==Kind::Readback && phase==Phase::Applied && writes==target {
                    let mut owner=setup.context.owner.get();if mode==8{owner.now=3600;}else{owner.active=false;}setup.context.owner.set(owner);injected=true;
                }
            }
        }
        setup.protocol.borrow_mut().advance();
    }
    let result=completed.expect("bounded claim schedule");drop(operation);
    if mode==1 {assert!(result.is_ok());assert_eq!(held,15);assert_eq!(follower_claim::computations(),computed+1);return;}
    assert!(injected);assert!(result.is_err());while setup.protocol.borrow_mut().advance(){}
    setup.protocol.borrow_mut().fault=Fault::None;
    let record=setup.protocol.borrow().record.clone();let draws=setup.draws.get();let computations=follower_claim::computations();
    assert!(setup.owner.metadata().is_err());assert!(advance(&setup.protocol,setup.owner.prepare_claim(frame)).is_err());assert!(setup.protocol.borrow().record==record);assert_eq!(setup.draws.get(),draws);assert_eq!(follower_claim::computations(),computations);
}
#[cfg(feature="basicswap-funded-leader")]
#[test]
fn follower_claim_started_signed_cas_and_readback_precede_key_use_and_exposure(){original_follower_claim_chain(1);}
#[cfg(feature="basicswap-funded-leader")]
#[test]
fn follower_claim_cancellation_after_each_applied_commit_never_rearms(){for mode in [2,3]{original_follower_claim_chain(mode);}}
#[cfg(feature="basicswap-funded-leader")]
#[test]
fn follower_claim_unknown_and_tampered_readback_at_each_transition_never_rearm(){for mode in [4,5,6,7]{original_follower_claim_chain(mode);}}
#[cfg(feature="basicswap-funded-leader")]
#[test]
fn follower_claim_expiry_revocation_and_fence_loss_are_terminal(){for mode in [8,9,10]{original_follower_claim_chain(mode);}}

#[cfg(feature="basicswap-funded-leader")]
fn arm_first_result(context:Rc<SyntheticContext>,owner:std::rc::Weak<Follower>,frames:Vec<Vec<u8>>,late:bool,until:u64,hit:Rc<Cell<bool>>) {
    let weak_context=Rc::downgrade(&context);
    context.callback.replace(Some(Box::new(move||{
        let context=weak_context.upgrade().unwrap();let original=owner.upgrade().unwrap();
        if original.test_msg3_awaiting_first_exposure() {
            hit.set(true);
            assert!(original.metadata().is_err(),"first result reentry must remain Busy");
            let mut reentrant=Box::pin(original.prepare_refund(&frames));
            assert!(matches!(poll(reentrant.as_mut()),Poll::Ready(Err(Failure::Busy))));
            if late {let mut current=context.owner.get();current.now=until;context.owner.set(current);}
        } else {arm_first_result(context,owner,frames,late,until,hit);}
    })));
}
#[cfg(feature="basicswap-funded-leader")]
fn active_first_result_lifecycle(setup:&Setup,frames:&[Vec<u8>],mode:u8,until:u64) {
    let hit=Rc::new(Cell::new(false));
    if mode==20 || mode==21 {arm_first_result(Rc::clone(&setup.context),Rc::downgrade(&setup.owner),frames.to_vec(),mode==20,until,Rc::clone(&hit));}
    let baseline=setup.protocol.borrow().writes.len();
    let mut work=Box::pin(setup.owner.prepare_refund(frames));let mut injected=false;let mut completed=None;
    for _ in 0..8192 {
        if let Poll::Ready(result)=poll(work.as_mut()){completed=Some(result);break;}
        let (writes,job)={let b=setup.protocol.borrow();(b.writes.len()-baseline,b.jobs.iter().find(|j|j.phase!=Phase::Delivered).map(|j|(j.command.kind,j.phase)))};
        if !injected {
            if let Some((kind,phase))=job {
                if (mode==22 && kind==Kind::Commit || mode==23 && kind==Kind::Readback) && phase==Phase::Applied && writes==3 {
                    let mut o=setup.context.owner.get();o.now=until;setup.context.owner.set(o);injected=true;
                }
                if matches!(mode,24..=26) && kind==Kind::Commit && phase==Phase::Queued && writes==2 {
                    setup.protocol.borrow_mut().fault=match mode{24=>Fault::UnknownAfterCommit,25=>Fault::TamperReadback,_=>Fault::StaleFence};injected=true;
                }
            }
        }
        setup.protocol.borrow_mut().advance();
    }
    let result=completed.expect("bounded first MSG3 schedule");drop(work);
    if mode==21 {assert!(hit.get());assert!(result.is_ok());return;}
    assert!(if mode==20 {hit.get()} else {injected});assert!(result.is_err(),"first-result mode {mode} unexpectedly returned");
    while setup.protocol.borrow_mut().advance(){}
    setup.protocol.borrow_mut().fault=Fault::None;
    let record=setup.protocol.borrow().record.clone();let draws=setup.draws.get();let writes=setup.protocol.borrow().writes.len();
    assert!(setup.owner.metadata().is_err());
    assert!(advance(&setup.protocol,setup.owner.prepare_refund(frames)).is_err());
    assert!(setup.protocol.borrow().record==record);assert_eq!(setup.draws.get(),draws);assert_eq!(setup.protocol.borrow().writes.len(),writes);
}
#[cfg(feature="basicswap-funded-leader")]
#[test]
fn active_follower_first_exposure_reentry_and_late_outer_callback_keep_short_bound(){
    for mode in [20,21]{original_follower_chain(mode,true);}
}
#[cfg(feature="basicswap-funded-leader")]
#[test]
fn active_follower_late_commit_readback_and_unknown_terminal_never_promote(){
    for mode in [22,23,24,25,26]{original_follower_chain(mode,true);}
}

#[test]
fn original_active_policy_is_private_one_use_and_bound_to_original_inputs() {
    let maker=maker();let mut p=proposal();p["deadline"]="172900".into();
    let claim=requester_claim(maker.offer.bytes(),&p,"172900");
    let active=RequesterBinding::from_initial_active_test_claim(&claim.to_string()).unwrap();
    let prototype=RequesterBinding::from_test_claim(&claim.to_string()).unwrap();
    assert!(prototype.active_policy_commitment().is_none());assert!(active.active_policy_commitment().is_some());
    assert_ne!(active.namespace(),prototype.namespace());
    let commitment=active.take_intent().unwrap().commitment();assert!(active.take_intent().is_err());
    for field in ["walletScope32","approvalId32","backendIdentity32","session32","destination20","generation","deadline","offerDigest32","fee_from","fee_to"] {
        let mut changed=claim.clone();
        match field {
            "fee_from"|"fee_to"=>changed["proposal"][field]="2000".into(),
            "generation"=>changed[field]="2".into(),
            "deadline"=>{changed[field]="172800".into();changed["proposal"][field]="172800".into();},
            "destination20"=>changed[field]=hex::encode([8;20]).into(),
            _=>changed[field]=hex::encode([8;32]).into(),
        }
        match RequesterBinding::from_initial_active_test_claim(&changed.to_string()) {
            Ok(binding)=>{assert_ne!(binding.namespace(),active.namespace());assert_ne!(binding.take_intent().unwrap().commitment(),commitment);},
            Err(_)=>assert_eq!(field,"offerDigest32"),
        }
    }
    let setup=follower_from_binding(Rc::new(RequesterBinding::from_test_claim(&claim.to_string()).unwrap()));
    let connect=advance(&setup.outbox,setup.owner.prepare_connect()).unwrap();
    let (_,ack,_,_,_,_,_)=ack(maker,&connect.wire);
    let handoff=advance(&setup.outbox,setup.owner.accept_ack(&ack)).unwrap();
    assert!(handoff.session().deadline<=3700,"long source cutoff alone cannot create an active session");
    drop(handoff);
    let mut copied=claim;copied["active"]=true.into();
    assert!(RequesterBinding::from_test_claim(&copied.to_string()).is_err(),"caller data cannot select active construction");
}
#[cfg(feature="basicswap-funded-leader")]
#[test]
fn active_follower_bid_still_requires_short_headroom_and_monotonic_original_clock(){for mode in [30,31,32]{original_follower_chain(mode,true);}}

#[cfg(all(test,feature="basicswap-funded-leader"))]
#[path="follower_funding_tests.rs"]
mod ltc_funding_tests;

#[cfg(all(test,feature="basicswap-owned-follower-recovery",feature="basicswap-funded-leader"))]
#[path="follower_recovery_tests.rs"]
pub(super) mod recovery_tests;
