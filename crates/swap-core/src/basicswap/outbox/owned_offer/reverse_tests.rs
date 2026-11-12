use super::*;
use b::protocol_vault_async::reverse_admission::{
    ReverseMakerApproval,ReverseRequesterApproval,ReverseRequesterRoute,ReverseResponderRoute,
};
use b::outbox::{reverse_requester::ReverseRequester,owned_offer::reverse::ReverseResponder};

fn reverse_terms()->b::Offer {
    let mut t=terms();
    (t.coin_from,t.coin_to)=(t.coin_to,t.coin_from);
    (t.amount_from,t.amount_to)=(t.amount_to,t.amount_from);
    t.min_bid_amount=t.amount_from;t
}
fn reverse_approval()->ReverseMakerApproval {reverse_approval_until(5000)}
fn reverse_approval_until(cutoff:u64)->ReverseMakerApproval {
    reverse_approval_until_version(cutoff,7)
}
fn reverse_approval_until_version(cutoff:u64,version:u64)->ReverseMakerApproval {
    let mut terms=reverse_terms();
    terms.protocol_version=version;
    if cfg!(feature="basicswap-funded-leader") && cutoff>=172900 {terms.lock_value=172800;}
    ReverseMakerApproval::new([1;32],[2;32],&terms,(260000000,1000),[5;20],cutoff).unwrap()
}
fn context_for(store:&Store,live:&Rc<Live>,scope:[u8;32],approval:[u8;32]) {
    assert!(store.0.borrow().bytes.is_none());
    let mut o=live.value.get();o.scope=scope;o.approval=approval;live.value.set(o);
}
struct Peers {
    maker:ReverseResponder<Store,Rc<Live>>,
    requester:ReverseRequester<Store,Rc<Live>>,
    maker_store:Store,maker_live:Rc<Live>,requester_store:Store,requester_live:Rc<Live>,rng:Rng,original_offer:b::ReceivedMessage,original_offer_wire:Vec<u8>,
}
fn peers()->Peers {peers_active(false)}
fn peers_active(active:bool)->Peers {peers_until(active,5000)}
fn peers_until(active:bool,cutoff:u64)->Peers {
    peers_until_version(active,cutoff,7)
}
fn peers_until_version(active:bool,cutoff:u64,version:u64)->Peers {
    let (maker_store,maker_live,_,mut rng)=setup();
    let approval=reverse_approval_until_version(cutoff,version);
    let scope=approval.namespace([20;32]).unwrap();
    context_for(&maker_store,&maker_live,scope,approval.commitment());
    let mut maker=run(Outbox::create_reverse_owned(maker_store.clone(),approval.protector(&[4;32],[20;32]).unwrap(),
        scope,approval.clone(),&maker_live,&mut rng)).unwrap();
    let discovery=b::protocol_vault_async::owned_follower::public_discovery().unwrap();
    let offer=run(maker.enqueue_reverse_owned_offer(&approval,&discovery.public_key(),&maker_live,&mut rng)).unwrap();
    assert!(offer.approval().is_err());
    let received=b::receive(offer.bytes(),&discovery,100).unwrap();
    let checked_offer=b::messages::CheckedOffer::from_received(&received,100).unwrap();
    assert_eq!(checked_offer.advertisement.terms,approval.terms());
    assert_eq!(received.message.integer(15).unwrap(),approval.economics().wow_fee_rate);
    assert_eq!(received.message.integer(16).unwrap(),approval.economics().ltc_fee_rate);
    let (requester_store,requester_live,_,_)=setup();
    let requester_approval=ReverseRequesterApproval::new([7;32],[8;32],&approval.terms(),(260000000,1000),cutoff).unwrap();
    let requester_scope=requester_approval.namespace([20;32]).unwrap();
    context_for(&requester_store,&requester_live,requester_scope,requester_approval.commitment());
    let mut requester=run(Outbox::create(requester_store.clone(),requester_approval.protector(&[9;32],[20;32]).unwrap(),
        requester_scope,100,&mut rng)).unwrap();
    let messaging=SecretKey::from_slice(&[12;32]).unwrap();let route=SecretKey::from_slice(&[13;32]).unwrap();
    let prepared=finish(b::prepare_request(&checked_offer.advertisement,&MessageContext {
        sender:&messaging,recipient:&PublicKey::from_sec1_bytes(&checked_offer.advertisement.sender).unwrap(),
        event_signer:&route,address_prefix:b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX,sent:100,ttl_seconds:3600,
    },&mut rng).unwrap(),&route,&mut rng);
    let request=run(requester.enqueue_checked_connection(&prepared,SessionKeys {messaging:messaging.clone(),route},
        &checked_offer,100,&mut rng)).unwrap();
    let delivery=run(b::outbox::reverse_requester::reserve_initial_connection(&mut requester,&request,&prepared,&requester_live,&mut rng)).unwrap();
    assert_eq!(delivery.bytes,prepared.as_bytes());
    let checked_request=maker.receive_owned_request(prepared.as_bytes(),&maker_live).unwrap();
    let ack=run(maker.enqueue_reverse_owned_ack(&offer,&checked_request,&approval,&maker_live,&mut rng)).unwrap();
    let received_ack=b::receive(ack.bytes(),&messaging,100).unwrap();
    let checked_ack=b::outbox::checked_mainnet_connection(&received_ack,100).unwrap();
    run(requester.accept_ack(&request.event_id,&checked_ack.connection,100,&mut rng)).unwrap();
    let requester_origin=ReverseRequesterRoute::from_requester(&checked_offer,&request,&checked_ack,requester_approval,100).unwrap();
    let maker_origin=ReverseResponderRoute::from_responder(&offer,&checked_request,ack,approval,100).unwrap();
    let maker_origin=if active {maker_origin.test_original_active([20;32],[78;32],1).unwrap()}else{maker_origin};
    let requester_origin=if active {requester_origin.test_original_active([20;32],[79;32],1).unwrap()}else{requester_origin};
    let maker=run(ReverseResponder::pin(maker,maker_origin,Rc::new(Rc::clone(&maker_live)))).unwrap();
    let requester=run(ReverseRequester::pin(requester,request,requester_origin,Rc::new(Rc::clone(&requester_live)))).unwrap();
    Peers {maker,requester,maker_store,maker_live,requester_store,requester_live,rng,original_offer:received,original_offer_wire:offer.bytes().to_vec()}
}
#[test]
fn reverse_approval_keeps_offer_order_and_chain_units_and_separates_domains() {
    let a=reverse_approval();let e=a.economics();let forward=approval();
    assert_eq!(e.ltc_amount,terms().amount_from);assert_eq!(e.wow_amount,terms().amount_to);
    assert_eq!(e.ltc_fee_rate,forward.fee_from);assert_eq!(e.wow_fee_rate,forward.fee_to);
    assert_eq!(a.terms().amount_from,e.wow_amount);assert_eq!(a.terms().amount_to,e.ltc_amount);
    assert_ne!(a.commitment(),forward.commitment());
    assert!(MakerApproval::new([1;32],[2;32],&a.terms(),1000,260000000,5000,SignerRole::Leader,Direction::LtcForWow).is_err());
    assert!(ReverseMakerApproval::new([1;32],[2;32],&terms(),(260000000,1000),[5;20],5000).is_err());
    assert!(serde_json::from_slice::<ReverseMakerApproval>(&serde_json::to_vec(&forward).unwrap()).is_err());
    assert!(serde_json::from_slice::<MakerApproval>(&serde_json::to_vec(&a).unwrap()).is_err());
    let requester=ReverseRequesterApproval::new([1;32],[2;32],&a.terms(),a.fees(),5000).unwrap();
    assert_ne!(a.namespace([20;32]).unwrap(),requester.namespace([20;32]).unwrap());
    assert_ne!(*a.protector(&[4;32],[20;32]).unwrap(),*requester.protector(&[4;32],[20;32]).unwrap());
    assert_ne!(a.namespace([20;32]).unwrap(),a.namespace([21;32]).unwrap());
    assert!(a.namespace([0;32]).is_err());
    // The original forward JSON is preserved exactly, without an enum wrapper.
    let old=serde_json::to_vec(&forward).unwrap();
    assert_eq!(serde_json::to_vec(&OwnedApproval::Forward(forward)).unwrap(),old);
}
#[test]
fn reverse_actual_owner_commits_kind12_and_assigns_economic_roles_once() {
    let mut p=peers();
    let before=p.requester_store.0.borrow().bytes.clone();
    assert!(p.requester.committed_frame().is_err());
    let wire=run(p.requester.commit_intent(&mut p.rng)).unwrap();
    let cached=p.requester.committed_frame().unwrap();
    assert_eq!(cached.wire,wire);
    assert_eq!(p.requester.committed_frame().unwrap().wire,cached.wire);
    let retained=p.requester_store.0.borrow().bytes.clone();assert_ne!(before,retained);
    let maker_before=p.maker_store.0.borrow().bytes.clone();let draws=p.rng.draws.get();
    let inspected=p.maker.inspect_intent(&wire).unwrap();
    assert_eq!(inspected["digest32"],hex::encode(digest(&wire)));
    assert_eq!(p.maker.inspect_intent(&wire).unwrap(),inspected);
    let mut malformed=wire.clone();*malformed.last_mut().unwrap()^=1;assert!(p.maker.inspect_intent(&malformed).is_err());
    assert_eq!(p.maker_store.0.borrow().bytes,maker_before);assert_eq!(p.rng.draws.get(),draws);
    let (mut bound,admitted)=p.maker.admit(&wire).unwrap();
    assert_eq!(admitted.session.direction,Direction::WowForLtc);
    assert_eq!(admitted.session.role,SignerRole::Follower);
    assert_eq!(admitted.session.leader_messaging,public(&SecretKey::from_slice(&[12;32]).unwrap()));
    assert_ne!(admitted.session.leader_messaging,admitted.session.follower_messaging);
    assert_eq!(admitted.economics().ltc_amount,terms().amount_from);
    assert_eq!(admitted.economics().wow_amount,terms().amount_to);
    assert_eq!(bound.session(),&admitted.session);bound.guard().unwrap();
    assert!(run(p.requester.commit_intent(&mut p.rng)).is_err());
    assert_eq!(p.requester_store.0.borrow().bytes,retained);
    // Original forward observation never adopts the reverse ciphertext.
    assert!(run(Outbox::observe_owned(p.maker_store,&[4;32],&[3;32])).is_err());
}
#[test]
fn reverse_requester_revocation_refuses_before_entropy_or_write() {
    let mut p=peers();let before=p.requester_store.0.borrow().bytes.clone();let draws=p.rng.draws.get();
    let mut o=p.requester_live.value.get();o.active=false;p.requester_live.value.set(o);
    assert!(run(p.requester.commit_intent(&mut p.rng)).is_err());
    assert_eq!(p.rng.draws.get(),draws);assert_eq!(p.requester_store.0.borrow().bytes,before);
}
#[test]
fn reverse_unknown_intent_write_cannot_rearm_or_return_a_frame() {
    let mut p=peers();
    let next=p.requester_store.0.borrow().writes+1;
    p.requester_store.0.borrow_mut().fault=Some((true,next,1));
    assert!(run(p.requester.commit_intent(&mut p.rng)).is_err());
    let retained=p.requester_store.0.borrow().bytes.clone();let draws=p.rng.draws.get();
    p.requester_store.0.borrow_mut().fault=None;
    assert!(run(p.requester.commit_intent(&mut p.rng)).is_err());
    assert_eq!(p.rng.draws.get(),draws);assert_eq!(p.requester_store.0.borrow().bytes,retained);
}

/// The returned callback retains the actual requester owner and verifies its
/// captured encrypted kind-12 record, authenticated frames and native DLEAG.
pub(in crate::basicswap) fn actual_reverse_for_proof()->(
    b::protocol_vault_async::admission::AdmittedPreBid,
    Box<dyn b::protocol_vault_async::materializer::ProtocolMessaging>,
    Box<dyn FnMut(&[Vec<u8>])->b::Result<b::protocol_vault_async::reverse_admission::AdmittedReverseLeader>>,
) {
    let mut p=peers();let wire=run(p.requester.commit_intent(&mut p.rng)).unwrap();
    let (bound,admitted)=p.maker.admit(&wire).unwrap();
    let original=b::protocol_vault_async::admission::AdmittedPreBid::from_reverse(admitted);
    (original,Box::new(bound),Box::new(move |frames| {
        let before=p.requester_store.0.borrow().bytes.clone();let draws=p.rng.draws.get();
        let mut parent=None;
        for (index,wire) in frames.iter().enumerate() {
            let v=p.requester.inspect_accept_frame(wire)?;
            assert_eq!(v["digest32"],hex::encode(digest(wire)));assert_eq!(v["part"],index as u64);
            if index==0 {parent=Some(v["parentId28"].clone());}else{assert_eq!(&v["parentId28"],parent.as_ref().unwrap());}
            let mut changed=wire.clone();*changed.last_mut().unwrap()^=1;
            assert!(p.requester.inspect_accept_frame(&changed).is_err());
        }
        assert_eq!(p.requester_store.0.borrow().bytes,before);assert_eq!(p.rng.draws.get(),draws);
        p.requester.verify_accept_frames(frames)
    }))
}

/// The graph constructor receives only the actual verified native origin. Its
/// returned graph is independently rebound to the retained requester owner.
type BuildGraph=fn(b::protocol_vault_async::reverse_admission::AdmittedReverseLeader)
    ->b::Result<b::protocol_vault_async::leader_admission::AdmittedLeaderBid>;
pub(in crate::basicswap) struct GraphPeers {
    pub admission:b::protocol_vault_async::admission::AdmittedPreBid,
    pub messaging:Box<dyn b::protocol_vault_async::materializer::ProtocolMessaging>,
    pub offer:b::ReceivedMessage,
    pub requester:Box<dyn FnMut(&[Vec<u8>],BuildGraph)->b::Result<(b::protocol_vault_async::leader_admission::AdmittedLeaderBid,
        Box<dyn b::protocol_vault_async::leader_materializer::LeaderProtocolMessaging>)>>,
    #[cfg(feature="basicswap-owned-follower-recovery")]
    pub recovery:b::outbox::RecoveryMessagingRecord,
    #[cfg(feature="basicswap-owned-follower-recovery")]
    pub original_checkpoint:Vec<u8>,
    pub offer_digest:[u8;32],
}
pub(in crate::basicswap) fn actual_reverse_for_graph(active:bool)->GraphPeers {
    actual_reverse_for_graph_until(active,5000)
}
pub(in crate::basicswap) fn actual_reverse_for_graph_until(active:bool,cutoff:u64)->GraphPeers {
    actual_reverse_for_graph_version(active,cutoff,7)
}
pub(in crate::basicswap) fn actual_reverse_for_graph_version(active:bool,cutoff:u64,version:u64)->GraphPeers {
    let mut p=peers_until_version(active,cutoff,version);let wire=run(p.requester.commit_intent(&mut p.rng)).unwrap();
    let (mut bound,admitted)=p.maker.admit(&wire).unwrap();let mut requester=Some(p.requester);
    let admission=b::protocol_vault_async::admission::AdmittedPreBid::from_reverse(admitted);
    #[cfg(feature="basicswap-owned-follower-recovery")]
    let recovery={
        let before=p.maker_store.0.borrow().bytes.clone();let draws=p.rng.draws.get();
        let record=run(bound.capture_recovery(&admission)).unwrap();
        assert_eq!(p.maker_store.0.borrow().bytes,before);assert_eq!(p.rng.draws.get(),draws);
        let approval=reverse_approval_until_version(cutoff,version);
        record.authenticate_archived(&approval.protector(&[4;32],[20;32]).unwrap(),&admission).unwrap();
        assert!(record.authenticate_archived(&approval.protector(&[6;32],[20;32]).unwrap(),&admission).is_err());
        record
    };
    #[cfg(feature="basicswap-owned-follower-recovery")]
    let original_checkpoint=p.maker_store.0.borrow().bytes.clone().unwrap();
    GraphPeers {admission,messaging:Box::new(bound),offer:p.original_offer,offer_digest:digest(&p.original_offer_wire),
        #[cfg(feature="basicswap-owned-follower-recovery")] original_checkpoint,
        #[cfg(feature="basicswap-owned-follower-recovery")] recovery,
        requester:Box::new(move |frames,build| {
            let mut owner=requester.take().ok_or(b::Error("reverse fixture owner consumed"))?;
            let origin=owner.verify_accept_frames(frames)?;
            let graph=build(origin).map_err(|_|b::Error("reverse fixture graph refused"))?;
            let messaging=owner.bind(&graph)?;Ok((graph,Box::new(messaging)))
        })}
}

#[test]
fn forward_owned_checkpoint_serialization_retains_concrete_legacy_shape() {
    #[derive(serde::Serialize)]
    struct Legacy<'a> {
        version:u8,scope:[u8;32],generation:u64,clock:u64,approval:&'a MakerApproval,
        offer:&'a Option<OfferRecord>,ack:&'a Option<AckRecord>,
        #[serde(skip_serializing_if="Option::is_none")] initial_trade:&'a Option<InitialTradeRecord>,
    }
    let (store,live,_,mut rng)=setup();let a=approval();
    let owner=run(Outbox::create_owned(store,Zeroizing::new([4;32]),[3;32],a,&live,&mut rng)).unwrap();
    let state=owner.owned().unwrap();
    let legacy=Legacy {version:state.version,scope:state.scope,generation:state.generation,clock:state.clock,
        approval:state.approval.forward().unwrap(),offer:&state.offer,ack:&state.ack,initial_trade:&state.initial_trade};
    assert_eq!(serde_json::to_vec(state).unwrap(),serde_json::to_vec(&legacy).unwrap());
}


pub(in crate::basicswap) fn actual_reverse_owner_handoff(admitted_at:u64,cutoff:u64)->(
    b::protocol_vault_async::admission::AdmittedPreBid,
    b::outbox::owned_offer::reverse::BoundReverseResponder<Store,Rc<Live>>,
) {
    let mut p=peers_until(true,cutoff);let wire=run(p.requester.commit_intent(&mut p.rng)).unwrap();
    let mut now=p.maker_live.value.get();now.now=admitted_at;p.maker_live.value.set(now);
    let (bound,admitted)=p.maker.admit(&wire).unwrap();
    (b::protocol_vault_async::admission::AdmittedPreBid::from_reverse(admitted),bound)
}
impl Live {
    pub(in crate::basicswap) fn revoke_fixture(&self) {let mut o=self.value.get();o.active=false;self.value.set(o);}
}


pub(in crate::basicswap) fn actual_reverse_offer_for_import()->Vec<u8> {peers().original_offer_wire}


#[test]
fn reverse_connect_delivery_is_durable_before_exact_ack_and_cannot_be_rearmed() {
    // This uses the same reservation helper as the actual browser facade.
    let (maker_store,maker_live,_,mut rng)=setup();let approval=reverse_approval();
    let scope=approval.namespace([20;32]).unwrap();context_for(&maker_store,&maker_live,scope,approval.commitment());
    let mut maker=run(Outbox::create_reverse_owned(maker_store,approval.protector(&[4;32],[20;32]).unwrap(),scope,approval.clone(),&maker_live,&mut rng)).unwrap();
    let discovery=b::protocol_vault_async::owned_follower::public_discovery().unwrap();
    let offer=run(maker.enqueue_reverse_owned_offer(&approval,&discovery.public_key(),&maker_live,&mut rng)).unwrap();
    let received=b::receive(offer.bytes(),&discovery,100).unwrap();let checked_offer=b::messages::CheckedOffer::from_received(&received,100).unwrap();
    for mode in ["success","wrong-request","write-uncertain","readback-failed","revoked","expired"] {
        let (store,live,_,_)=setup();let scope=[71;32];context_for(&store,&live,scope,[72;32]);
        let mut outbox=run(Outbox::create(store.clone(),[73;32].into(),scope,100,&mut rng)).unwrap();
        let messaging=SecretKey::from_slice(&[12;32]).unwrap();let route=SecretKey::from_slice(&[13;32]).unwrap();
        let prepared=finish(b::prepare_request(&checked_offer.advertisement,&MessageContext {
            sender:&messaging,recipient:&PublicKey::from_sec1_bytes(&checked_offer.advertisement.sender).unwrap(),event_signer:&route,
            address_prefix:b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX,sent:100,ttl_seconds:3600,
        },&mut rng).unwrap(),&route,&mut rng);
        let mut request=run(outbox.enqueue_checked_connection(&prepared,SessionKeys{messaging:messaging.clone(),route},&checked_offer,100,&mut rng)).unwrap();
        // A real checked ACK must still refuse when the connect has never been reserved for delivery.
        let received_request=b::receive(prepared.as_bytes(),&key(&maker.owned().unwrap().offer.as_ref().unwrap().messaging).unwrap(),100).unwrap();
        let checked_request=b::outbox::checked_mainnet_connection(&received_request,100).unwrap();
        let maker_key=key(&maker.owned().unwrap().offer.as_ref().unwrap().messaging).unwrap();let ack_route=SecretKey::from_slice(&[14;32]).unwrap();
        let ack=finish(b::prepare_ack(&checked_request.connection,&MessageContext{sender:&maker_key,recipient:&messaging.public_key(),event_signer:&ack_route,
            address_prefix:b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX,sent:100,ttl_seconds:3600},&mut rng).unwrap(),&ack_route,&mut rng);
        let received_ack=b::receive(ack.as_bytes(),&messaging,100).unwrap();let checked_ack=b::outbox::checked_mainnet_connection(&received_ack,100).unwrap();
        let before=store.0.borrow().bytes.clone();assert!(run(outbox.accept_ack(&request.event_id,&checked_ack.connection,100,&mut rng)).is_err());assert_eq!(store.0.borrow().bytes,before);
        let writes=store.0.borrow().writes;let loads=store.0.borrow().loads;
        match mode {
            "wrong-request"=>request.event_id[0]^=1,
            "write-uncertain"=>store.0.borrow_mut().fault=Some((true,writes+1,1)),
            "readback-failed"=>store.0.borrow_mut().fault=Some((false,loads+1,0)),
            "revoked"=>store.0.borrow_mut().revoke=Some((false,loads+1,1)),
            "expired"=>store.0.borrow_mut().advance=Some(((false,loads+1,1),prepared.valid_until())),
            _=>{},
        }
        let result=run(b::outbox::reverse_requester::reserve_initial_connection(&mut outbox,&request,&prepared,&live,&mut rng));
        if mode=="success" {
            let delivery=result.unwrap();assert_eq!(delivery.event_id,*prepared.event_id());assert_eq!(delivery.bytes,prepared.as_bytes());assert_eq!(delivery.deadline,prepared.valid_until());
            let retained=store.0.borrow().bytes.clone().unwrap();let decoded=b::outbox::decode(&retained,&[73;32],&scope).unwrap();
            assert_eq!(decoded.entries[0].attempts,1);assert_eq!(decoded.entries[0].event.as_bytes(),delivery.bytes);
            assert!(run(b::outbox::reverse_requester::reserve_initial_connection(&mut outbox,&request,&prepared,&live,&mut rng)).is_err());assert_eq!(store.0.borrow().bytes.as_ref(),Some(&retained));
            run(outbox.accept_ack(&request.event_id,&checked_ack.connection,100,&mut rng)).unwrap();assert_eq!(outbox.status(&request.event_id).unwrap().attempts,1);
        }else{
            assert!(result.is_err(),"{mode}");
            let retained=store.0.borrow().bytes.clone();assert!(run(b::outbox::reverse_requester::reserve_initial_connection(&mut outbox,&request,&prepared,&live,&mut rng)).is_err());assert_eq!(store.0.borrow().bytes,retained);
        }
    }
}
