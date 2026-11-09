//! Reverse maker/follower owns the original offer keys through the role handoff.
use super::*;
use crate::basicswap::protocol_vault_async::reverse_admission::{ReverseResponderRoute,AdmittedReverseFollower};
use std::rc::Rc;

pub(in crate::basicswap) struct ReverseResponder<S:CheckpointStore,C:OwnerContext> {
    owner:Outbox<S>, context:Rc<C>, route:ReverseResponderRoute,
}
pub(in crate::basicswap) struct BoundReverseResponder<S:CheckpointStore,C:OwnerContext> {
    owner:Outbox<S>, context:Rc<C>, session:crate::basicswap::protocol_vault::ImmutableSession, bid:[u8;28],negotiation_until:u64,active:bool,
}
impl<S:CheckpointStore,C:OwnerContext> ReverseResponder<S,C> {
    pub(in crate::basicswap) async fn pin(mut owner:Outbox<S>,route:ReverseResponderRoute,context:Rc<C>)->Result<Self> {
        if !owner.owned()?.approval.reverse() {return Err(Error("reverse responder origin required"));}
        let now=owner.begin_owned(context.as_ref())?;
        let raw=owner.store.load().await?.ok_or(Error("reverse responder checkpoint missing"))?;
        owner.guard_owned(context.as_ref())?;
        if Some(digest(&raw))!=owner.revision {return Err(Error("reverse responder checkpoint changed"));}
        let state=decode_kind(&raw,&owner.key,&owner.scope,true)?;
        route.check_generation(state.generation)?;
        let offer=state.offer.as_ref().ok_or(Error("reverse owned offer missing"))?;
        let ack=state.ack.as_ref().ok_or(Error("reverse owned ACK missing"))?;
        route.check_owner(owner.scope,state.approval.commitment(),offer.record.id,offer.record.event_id,
            ack.request_event,ack.record.event_id,public(&key(&offer.messaging)?),&ack.taker,
            xonly(&key(&ack.route)?),ack.requested_key,ack.record.deadline,now)?;
        owner.guard_owned(context.as_ref())?;owner.poisoned=false;
        Ok(Self {owner,context,route})
    }
    pub(in crate::basicswap) fn inspect_intent(&mut self,wire:&[u8])->Result<serde_json::Value> {
        let now=self.owner.guard_owned(self.context.as_ref())?;
        if self.owner.poisoned || wire.is_empty() || wire.len()>MAX_EVENT_BYTES {return Err(Error("reverse intent inspection bounds or phase differ"));}
        let offer=self.owner.owned()?.offer.as_ref().ok_or(Error("reverse owned offer missing"))?;
        let received=crate::basicswap::negotiation::receive_negotiation(wire,&key(&offer.messaging)?,now)?;
        let until=self.route.check_intent(&received,now)?;
        self.owner.guard_owned(self.context.as_ref())?;
        Ok(serde_json::json!({"digest32":hex::encode(digest(wire)),"bidId28":hex::encode(received.id()),"validUntil":until.to_string()}))
    }
    pub(in crate::basicswap) fn admit(mut self,wire:&[u8])->Result<(BoundReverseResponder<S,C>,AdmittedReverseFollower)> {
        let now=self.owner.guard_owned(self.context.as_ref())?;
        if self.owner.poisoned || wire.is_empty() || wire.len()>MAX_EVENT_BYTES {
            return Err(Error("reverse intent phase or bounds differ"));
        }
        self.owner.poisoned=true;
        let offer=self.owner.owned()?.offer.as_ref().ok_or(Error("reverse owned offer missing"))?;
        let received=crate::basicswap::negotiation::receive_negotiation(wire,&key(&offer.messaging)?,now)?;
        self.owner.guard_owned(self.context.as_ref())?;
        let admitted=AdmittedReverseFollower::new(self.route,received,now)?;
        self.owner.guard_owned(self.context.as_ref())?;self.owner.poisoned=false;
        let bound=BoundReverseResponder {owner:self.owner,context:self.context,session:admitted.session.clone(),bid:admitted.bid_id(),negotiation_until:admitted.negotiation_deadline(),active:admitted.is_initial_active()};
        Ok((bound,admitted))
    }
}
impl<S:CheckpointStore,C:OwnerContext> BoundReverseResponder<S,C> {
    pub(in crate::basicswap) fn context(&self)->Rc<C> {Rc::clone(&self.context)}
    pub(in crate::basicswap) fn original_offer(&mut self,a:&AdmittedPreBid)->Result<(crate::basicswap::ReceivedMessage,[u8;32])> {
        self.stored_original(a)?;let now=self.guard()?;
        let bytes=&self.owner.owned()?.offer.as_ref().ok_or(Error("reverse original offer missing"))?.record.event;
        let received=crate::basicswap::receive(bytes,&crate::basicswap::protocol_vault_async::owned_follower::public_discovery()?,now)?;
        let checked=crate::basicswap::messages::CheckedOffer::from_received(&received,now)?;
        if checked.event_id!=a.offer_event || checked.advertisement.id!=a.session.offer_id || checked.advertisement.terms!=a.terms {
            return Err(Error("reverse original offer differs"));
        }
        let digest=digest(bytes);self.guard()?;Ok((received,digest))
    }
    pub(in crate::basicswap) fn session(&self)->&crate::basicswap::protocol_vault::ImmutableSession {&self.session}
    pub(in crate::basicswap) fn guard(&mut self)->Result<u64> {
        if self.owner.poisoned {return Err(Error("reverse follower messaging poisoned"));}
        let now=self.owner.guard_owned(self.context.as_ref())?;
        if now>=self.session.deadline {return Err(Error("reverse follower messaging expired"));}
        Ok(now)
    }
}

use crate::basicswap::protocol_vault_async::{admission::AdmittedPreBid,materializer::{self,ProtocolMessaging,ReservedProtocolEnvelope}};
impl<S:CheckpointStore,C:OwnerContext> BoundReverseResponder<S,C> {
    fn readonly_guard(&self,session:[u8;32],now:u64)->Result<()> {
        let o=self.context.observe()?;let s=self.owner.owned()?;
        if self.owner.poisoned || !s.approval.reverse() || session!=self.session.digest()
            || !o.active || o.scope!=s.scope || o.approval!=s.approval.commitment() || o.generation!=s.generation
            || now<self.owner.state.clock || o.now<now || o.now>=self.session.deadline {
            return Err(Error("reverse follower owner context differs"));
        }
        Ok(())
    }
    fn keys(&self)->Result<(SecretKey,SecretKey,PublicKey)> {
        let s=self.owner.owned()?;let offer=s.offer.as_ref().ok_or(Error("reverse owned offer missing"))?;
        let ack=s.ack.as_ref().ok_or(Error("reverse owned ACK missing"))?;
        let messaging=key(&offer.messaging)?;let route=key(&ack.route)?;
        if public(&messaging)!=self.session.follower_messaging || ack.taker.as_slice()!=self.session.leader_messaging
            || xonly(&route)!=self.session.follower_route || ack.requested_key!=self.session.leader_route {
            return Err(Error("reverse follower messaging roles differ"));
        }
        let recipient=PublicKey::from_sec1_bytes(&self.session.leader_messaging)
            .map_err(|_|Error("reverse leader messaging key invalid"))?;
        Ok((messaging,route,recipient))
    }
    fn stored_original(&self,original:&AdmittedPreBid)->Result<()> {
        if original.session!=self.session || original.reverse_bid()!=Some(self.bid)
            || original.route.scope!=self.owner.scope {
            return Err(Error("reverse follower original record differs"));
        }
        self.keys()?;Ok(())
    }
}
impl<S:CheckpointStore,C:OwnerContext> materializer::sealed::Sealed for BoundReverseResponder<S,C> {}
impl<S:CheckpointStore,C:OwnerContext> ProtocolMessaging for BoundReverseResponder<S,C> {
    fn verify_stored_refund_parent(&self,original:&AdmittedPreBid,bytes:&[u8],instant:u64)
        ->Result<crate::basicswap::negotiation::AuthenticatedNegotiation> {
        self.stored_original(original)?;let (key,_,_)=self.keys()?;
        crate::basicswap::negotiation::receive_negotiation(bytes,&key,instant)
    }
    fn verify_stored_lock_spend(&self,original:&AdmittedPreBid,bytes:&[u8],instant:u64)
        ->Result<crate::basicswap::envelope::Authenticated<crate::basicswap::lock_spend_messages::LockSpendMessage>> {
        self.stored_original(original)?;let (key,_,_)=self.keys()?;
        crate::basicswap::envelope::receive_with(bytes,&key,instant,crate::basicswap::lock_spend_messages::LockSpendMessage::decode)
    }
    fn verify_stored_release(&self,original:&AdmittedPreBid,bytes:&[u8],instant:u64)
        ->Result<crate::basicswap::envelope::Authenticated<crate::basicswap::release_messages::LockReleaseMessage>> {
        self.stored_original(original)?;let (key,_,_)=self.keys()?;
        crate::basicswap::envelope::receive_with(bytes,&key,instant,crate::basicswap::release_messages::LockReleaseMessage::decode)
    }
    fn receive_release(&mut self,session:[u8;32],bytes:&[u8],now:u64)
        ->Result<crate::basicswap::envelope::Authenticated<crate::basicswap::release_messages::LockReleaseMessage>> {
        self.readonly_guard(session,now)?;let (key,_,_)=self.keys()?;
        let result=crate::basicswap::envelope::receive_with(bytes,&key,now,crate::basicswap::release_messages::LockReleaseMessage::decode);
        self.readonly_guard(session,now)?;result
    }
    fn receive_lock_spend(&mut self,session:[u8;32],bytes:&[u8],now:u64)
        ->Result<crate::basicswap::envelope::Authenticated<crate::basicswap::lock_spend_messages::LockSpendMessage>> {
        self.readonly_guard(session,now)?;let (key,_,_)=self.keys()?;
        let result=crate::basicswap::envelope::receive_with(bytes,&key,now,crate::basicswap::lock_spend_messages::LockSpendMessage::decode);
        self.readonly_guard(session,now)?;result
    }
    fn receive_refund_parent(&mut self,session:[u8;32],bytes:&[u8],now:u64)
        ->Result<crate::basicswap::negotiation::AuthenticatedNegotiation> {
        self.readonly_guard(session,now)?;let (key,_,_)=self.keys()?;
        let parent=crate::basicswap::negotiation::receive_negotiation(bytes,&key,now)?;
        use crate::basicswap::negotiation::NegotiationPayload;
        match parent.payload() {
            NegotiationPayload::Accept(a) if a.bid_id==self.bid=>{},
            NegotiationPayload::Split(s) if s.subtype==2 && s.bid_id==self.bid=>{},
            _=>return Err(Error("reverse follower requires linked leader accept")),
        }
        self.readonly_guard(session,now)?;Ok(parent)
    }
    fn guard_refund(&self,session:[u8;32],now:u64)->Result<()> {self.readonly_guard(session,now)}
    fn prepare_refund(&mut self,request:&crate::basicswap::protocol_vault_async::refund_materializer::ReservedRefundEnvelope,
        now:u64,rng:&mut dyn CryptoRngCore)->Result<MessageDraft> {
        self.readonly_guard(request.session(),now)?;
        if request.sent()>now || request.sent()>=request.deadline() || request.deadline()>self.session.deadline
            || if self.active {request.valid_until()!=self.session.deadline || request.ttl()!=crate::basicswap::protocol_vault_async::ACTIVE_BID_MESSAGE_TTL_SECONDS}
                else {request.valid_until()!=request.deadline() || request.ttl()!=3600} {
            return Err(Error("reverse follower refund envelope time differs"));
        }
        let (messaging,signer,recipient)=self.keys()?;
        let context=MessageContext {sender:&messaging,event_signer:&signer,recipient:&recipient,
            address_prefix:MAINNET_MESSAGING_ADDRESS_PREFIX,sent:request.sent(),ttl_seconds:request.ttl()};
        let mut draft=crate::basicswap::outbound::encrypt_refund(request,&context,&mut materializer::BorrowedRng(rng))?;
        draft.valid_until=draft.valid_until.min(request.valid_until());Ok(draft)
    }
    fn prepare(&mut self,request:&ReservedProtocolEnvelope,now:u64,rng:&mut dyn CryptoRngCore)->Result<MessageDraft> {
        self.readonly_guard(request.session(),now)?;
        if request.sent()>now || request.sent()>=self.negotiation_until || now>=self.negotiation_until {return Err(Error("reverse proof envelope time differs"));}
        use crate::basicswap::negotiation::NegotiationPayload;
        match NegotiationPayload::decode(&request.encode()?)? {
            NegotiationPayload::ReverseIntentAccept(a) if a.bid_id==self.bid=>{},
            NegotiationPayload::Split(s) if s.subtype==1 && s.bid_id==self.bid=>{},
            _=>return Err(Error("reverse follower proof payload differs")),
        }
        let (messaging,signer,recipient)=self.keys()?;
        let context=MessageContext {sender:&messaging,event_signer:&signer,recipient:&recipient,
            address_prefix:MAINNET_MESSAGING_ADDRESS_PREFIX,sent:request.sent(),ttl_seconds:3600};
        let mut draft=crate::basicswap::outbound::encrypt_protocol(request,&context,&mut materializer::BorrowedRng(rng))?;
        draft.valid_until=draft.valid_until.min(self.negotiation_until);Ok(draft)
    }
    fn finish(&mut self,session:[u8;32],draft:MessageDraft,now:u64,rng:&mut dyn CryptoRngCore)->Result<PreparedEnvelope> {
        self.readonly_guard(session,now)?;let (_,signer,_)=self.keys()?;
        draft.finish(&signer,now,&mut materializer::BorrowedRng(rng))
    }
}


/// Historical maker keys stay in their actual owned-offer record. They are not
/// reinterpreted as a requester entry and cannot author or release a new frame.
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(in crate::basicswap::outbox) struct HistoricalReverse {state:OwnedState}
#[cfg(feature="basicswap-owned-follower-recovery")]
impl HistoricalReverse {
    pub(in crate::basicswap::outbox) fn restore(bytes:&[u8],a:&AdmittedPreBid,identity:[u8;32])->Result<Self> {
        if digest(bytes)!=identity {return Err(Error("reverse recovery owner bytes differ"));}
        let state:OwnedState=serde_json::from_slice(bytes).map_err(|_|Error("reverse recovery owner encoding"))?;
        validate_owned_state(&state,&a.route.scope,true)?;
        let canonical=Zeroizing::new(serde_json::to_vec(&state).map_err(|_|Error("reverse recovery owner encoding"))?);
        if canonical.as_slice()!=bytes {return Err(Error("reverse recovery owner canonical bytes differ"));}
        let out=Self {state};out.messaging_key(a)?;Ok(out)
    }
    pub(in crate::basicswap::outbox) fn messaging_key(&self,a:&AdmittedPreBid)->Result<SecretKey> {
        let s=&self.state;let r=&a.route;let session=&a.session;
        let offer=s.offer.as_ref().ok_or(Error("reverse recovery offer missing"))?;
        let ack=s.ack.as_ref().ok_or(Error("reverse recovery ACK missing"))?;
        let key=key(&offer.messaging)?;
        if a.reverse_bid().is_none() || session.direction!=crate::basicswap::negotiation::Direction::WowForLtc
            || session.role!=crate::basicswap::protocol_vault::SignerRole::Follower
            || s.scope!=r.scope || Some(s.approval.commitment())!=a.reverse_owner_approval()
            || offer.record.id!=session.offer_id || offer.record.event_id!=a.offer_event || ack.record.event_id!=r.connection
            || public(&key)!=r.local || ack.taker.as_slice()!=r.remote
            || xonly(&super::key(&ack.route)?)!=r.local_route || ack.requested_key!=r.remote_route
            || session.leader_messaging!=r.remote || session.follower_messaging!=r.local
            || session.leader_route!=r.remote_route || session.follower_route!=r.local_route {
            return Err(Error("reverse recovery original messaging differs"));
        }
        Ok(key)
    }
}
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(in crate::basicswap::outbox) fn authenticate_historical(raw:&[u8],key:&[u8;32],scope:&[u8;32],entry:&[u8])->Result<()> {
    let state=decode_kind(raw,key,scope,true)?;
    let bytes=Zeroizing::new(serde_json::to_vec(&state).map_err(|_|Error("reverse recovery owner encoding"))?);
    if bytes.as_slice()!=entry {return Err(Error("reverse recovery authenticated owner differs"));}Ok(())
}
#[cfg(feature="basicswap-owned-follower-recovery")]
impl<S:CheckpointStore,C:OwnerContext> BoundReverseResponder<S,C> {
    pub(in crate::basicswap) async fn capture_recovery(&mut self,a:&AdmittedPreBid)->Result<super::super::RecoveryMessagingRecord> {
        self.stored_original(a)?;self.guard()?;
        let raw=self.owner.store.load().await?.ok_or(Error("reverse recovery checkpoint missing"))?;
        self.guard()?;
        if Some(digest(&raw))!=self.owner.revision {self.owner.poisoned=true;return Err(Error("reverse recovery checkpoint changed"));}
        let state=decode_kind(&raw,&self.owner.key,&self.owner.scope,true)?;
        let bytes=Zeroizing::new(serde_json::to_vec(&state).map_err(|_|Error("reverse recovery owner encoding"))?);
        let identity=digest(&bytes);HistoricalReverse::restore(&bytes,a,identity)?;
        self.guard()?;
        Ok(super::super::RecoveryMessagingRecord {reverse_codec:Some("reverse-maker-follower-messaging-v1".into()),
            entry:bytes,checkpoint_raw:Zeroizing::new(raw),identity,checkpoint:self.owner.revision.ok_or(Error("reverse recovery checkpoint missing"))?,
            session:self.session.digest(),scope:self.owner.scope,connection:a.route.connection})
    }
}
