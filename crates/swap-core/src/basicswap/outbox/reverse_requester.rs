//! One durable kind-12 intent from an acknowledged original requester owner.
//! No imported authoring resume, caller-selected payload, or key projection.
// Product callers are the separately gated WASM facade; host tests exercise the same owner.
#![cfg_attr(not(target_arch="wasm32"),allow(dead_code))]
use super::*;
use super::owned_offer::{OwnerContext, Record, record, verify_record};
use crate::basicswap::{
    negotiation::{self, AuthenticatedNegotiation, NegotiationPayload},
    protocol_vault_async::reverse_admission::ReverseRequesterRoute,
    MessageContext, WorkProgress,
};
use std::{pin::Pin, rc::Rc, task::{Context, Poll}};

/// A connect frame becomes publishable only after its one initial delivery is
/// durably reserved and the exact ciphertext is read back. ACK acceptance keeps
/// its independent nonzero-attempt check.
pub(in crate::basicswap) async fn reserve_initial_connection<S:CheckpointStore,C:OwnerContext>(
    outbox:&mut Outbox<S>,request:&CommittedConnection,prepared:&PreparedEnvelope,
    context:&C,rng:&mut impl CryptoRngCore,
)->Result<Delivery> {
    let before=context.observe()?;
    let entry=outbox.entry(&request.event_id)?;
    if !before.active || before.generation==0 || before.scope!=request.scope || outbox.scope!=request.scope
        || entry.attempts!=0 || entry.peer_key.is_some() || entry.event.as_bytes()!=prepared.as_bytes()
        || request.event_id!=*prepared.event_id() || before.now>=prepared.valid_until() {
        return Err(Error("reverse connection delivery admission differs"));
    }
    let delivery=outbox.next_delivery(before.now,rng).await?
        .ok_or(Error("reverse connection delivery reservation missing"))?;
    if delivery.event_id!=request.event_id || delivery.bytes!=prepared.as_bytes()
        || delivery.deadline!=prepared.valid_until() {
        return Err(Error("reverse connection delivery readback differs"));
    }
    outbox.verify_protocol_checkpoint().await?;
    let after=context.observe()?;
    if !after.active || after.scope!=before.scope || after.approval!=before.approval
        || after.generation!=before.generation || after.now<before.now || after.now>=delivery.deadline {
        return Err(Error("reverse connection delivery owner changed"));
    }
    Ok(delivery)
}

#[derive(Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ReverseIntentRecord {
    record:Record,
    approval:[u8;32],
    transcript:[u8;32],
}
impl ReverseIntentRecord {
    pub(super) fn validate(&self,entry:&Entry,clock:u64)->Result<()> {
        if self.approval==[0;32] || self.transcript==[0;32] || self.record.sent>clock
            || entry.peer_key.is_none() || self.record.sent<entry.binding.sent {
            return Err(Error("retained reverse intent associations differ"));
        }
        verify_record(&self.record,entry.binding.route_key,entry.binding.deadline)
    }
}
/// The fields cannot be authored outside this module. Only exact committed
/// readback creates it, and admission consumes it without cloning.
pub(in crate::basicswap) struct CommittedReverseIntent {
    id:[u8;28], transcript:[u8;32], approval:[u8;32],
    wire_digest:[u8;32], deadline:u64,
}
impl CommittedReverseIntent {
    pub(in crate::basicswap) fn id(&self)->[u8;28] {self.id}
    pub(in crate::basicswap) fn check(&self,route:&ReverseRequesterRoute)->Result<()> {
        if self.transcript!=route.commitment() || self.approval!=route.approval()
            || self.wire_digest==[0;32] || self.deadline>route.deadline() {
            return Err(Error("committed reverse intent owner differs"));
        }
        Ok(())
    }
    pub(in crate::basicswap) fn deadline(&self)->u64 {self.deadline}
}

pub(in crate::basicswap) struct ReverseRequester<S:CheckpointStore,C:OwnerContext> {
    outbox:Outbox<S>, route:ReverseRequesterRoute, context:Rc<C>, generation:u64,
    consumed:bool, committed:bool, admitted:bool, accept_consumed:bool,
}
impl<S:CheckpointStore,C:OwnerContext> ReverseRequester<S,C> {
    pub(in crate::basicswap) async fn pin(mut outbox:Outbox<S>, request:CommittedConnection,
        route:ReverseRequesterRoute, context:Rc<C>)->Result<Self> {
        let o=context.observe()?;
        outbox.check(o.now)?;
        outbox.verify_protocol_checkpoint().await?;
        let entry=outbox.entry(&request.event_id)?;
        if request.event_id!=route.connection() || request.scope!=route.scope() || outbox.scope!=route.scope()
            || entry.binding.sender.as_slice()!=route.local() || entry.binding.recipient.as_slice()!=route.remote()
            || entry.binding.route_key!=route.local_route() || entry.peer_key!=Some(route.remote_route())
            || entry.reverse_intent.is_some() || o.generation==0
            || route.initial_generation().is_some_and(|g|g!=o.generation) {
            return Err(Error("reverse requester pin differs"));
        }
        outbox.protocol_pins.push(request.event_id);
        let value=Self {outbox,route,context,generation:o.generation,consumed:false,committed:false,admitted:false,accept_consumed:false};
        value.guard()?;Ok(value)
    }
    fn entry(&self)->Result<&Entry> {
        if self.outbox.poisoned {return Err(Error("reverse requester checkpoint uncertain"));}
        self.outbox.state.entries.iter().find(|e|e.event_id==self.route.connection())
            .ok_or(Error("reverse requester connection missing"))
    }
    fn guard(&self)->Result<u64> {self.guard_until(self.route.deadline())}
    fn guard_until(&self,deadline:u64)->Result<u64> {
        let o=self.context.observe()?;
        if self.outbox.poisoned || !o.active || o.scope!=self.route.scope()
            || o.approval!=self.route.approval() || o.generation!=self.generation
            || o.now<self.outbox.state.clock || o.now<self.route.checked_at() || o.now>=deadline
            || !self.outbox.protocol_pins.contains(&self.route.connection()) {
            return Err(Error("reverse requester live owner changed"));
        }
        let e=self.entry()?;
        if e.binding.sender.as_slice()!=self.route.local() || e.binding.recipient.as_slice()!=self.route.remote()
            || e.binding.route_key!=self.route.local_route() || e.peer_key!=Some(self.route.remote_route()) {
            return Err(Error("reverse requester retained route changed"));
        }
        Ok(o.now)
    }
    pub(in crate::basicswap) async fn commit_intent(&mut self,rng:&mut impl CryptoRngCore)->Result<Vec<u8>> {
        let sent=self.guard()?;
        if self.consumed {return Err(Error("reverse intent already consumed"));}
        // An uncertain write or cancellation cannot expose another authoring attempt.
        self.consumed=true;
        let payload=NegotiationPayload::ReverseIntent(self.route.intent(sent)?).encode()?;
        let e=self.entry()?;
        let messaging=SecretKey::from_slice(e.messaging.as_ref()).map_err(|_|Error("reverse messaging key invalid"))?;
        let signer=SecretKey::from_slice(e.route.as_ref()).map_err(|_|Error("reverse route key invalid"))?;
        let recipient=k256::PublicKey::from_sec1_bytes(&self.route.remote()).map_err(|_|Error("reverse peer key invalid"))?;
        let mut draft=crate::basicswap::outbound::encrypt(&payload,&MessageContext {
            sender:&messaging,recipient:&recipient,event_signer:&signer,address_prefix:MAINNET_MESSAGING_ADDRESS_PREFIX,
            sent,ttl_seconds:3600,
        },rng)?;
        draft.valid_until=draft.valid_until.min(self.route.deadline());
        loop {
            self.guard()?;
            if draft.advance_work(4096)?==WorkProgress::Ready {break;}
            YieldOnce(false).await;
        }
        let prepared=draft.finish(&signer,self.guard()?,rng)?;
        self.guard()?;
        let retained=ReverseIntentRecord {record:record(&prepared,sent),approval:self.route.approval(),transcript:self.route.commitment()};
        let index=self.outbox.state.entries.iter().position(|e|e.event_id==self.route.connection())
            .ok_or(Error("reverse connection missing"))?;
        if self.outbox.state.entries[index].reverse_intent.is_some() {return Err(Error("reverse intent already retained"));}
        self.outbox.state.entries[index].reverse_intent=Some(retained);
        self.outbox.state.clock=self.guard()?;
        self.outbox.persist(rng).await?;
        self.guard()?;
        self.outbox.verify_protocol_checkpoint().await?;
        self.guard()?;
        let actual=self.entry()?.reverse_intent.as_ref()
            .ok_or(Error("reverse intent readback missing"))?;
        if actual.record.event!=prepared.as_bytes() || actual.record.id!=*prepared.id() {
            return Err(Error("reverse intent exact readback differs"));
        }
        let wire=actual.record.event.clone();
        self.committed=true;
        Ok(wire)
    }
    /// Authenticated staging only. Proof verification and the consuming handoff
    /// remain in verify_accept_frames; this cannot create a protocol actor.
    pub(in crate::basicswap) fn inspect_accept_frame(&self,wire:&[u8])->Result<serde_json::Value> {
        let now=self.guard()?;
        if !self.committed || self.admitted || self.accept_consumed || wire.is_empty() || wire.len()>MAX_EVENT_BYTES {
            return Err(Error("reverse accept inspection phase or bounds differ"));
        }
        let entry=self.entry()?;let own=entry.reverse_intent.as_ref().ok_or(Error("reverse own intent missing"))?;
        let key=SecretKey::from_slice(entry.messaging.as_ref()).map_err(|_|Error("reverse messaging key invalid"))?;
        let message=negotiation::receive_negotiation(wire,&key,now)?;
        message.check_binding(&self.route.expected_accept(own.record.id),now)?;
        let (parent,part)=match message.payload() {
            NegotiationPayload::ReverseIntentAccept(a) if a.bid_id==own.record.id=>(*message.id(),0),
            NegotiationPayload::Split(s) if s.bid_id==own.record.id && s.subtype==1 && (1..=4).contains(&s.sequence)=>(s.parent_id,s.sequence),
            _=>return Err(Error("reverse accept inspection kind differs")),
        };
        let until=message.expires().min(self.route.deadline());self.guard()?;
        Ok(serde_json::json!({"digest32":hex::encode(digest(wire)),"parentId28":hex::encode(parent),"part":part,"validUntil":until.to_string()}))
    }
    pub(in crate::basicswap) fn committed_frame(&self)->Result<super::owned_requester::Frame> {
        self.guard()?;
        if !self.committed || self.admitted {return Err(Error("reverse intent retained frame unavailable"));}
        let record=&self.entry()?.reverse_intent.as_ref().ok_or(Error("reverse own intent missing"))?.record;
        Ok(super::owned_requester::Frame {wire:record.event.clone(),id:record.id,event:record.event_id,
            sent:record.sent,expires:record.expires,valid_until:record.deadline})
    }
    pub(in crate::basicswap) fn receive_accept(&self,wire:&[u8])->Result<AuthenticatedNegotiation> {
        let now=self.guard()?;
        if !self.committed || wire.is_empty() || wire.len()>MAX_EVENT_BYTES {return Err(Error("reverse accept phase or bounds differ"));}
        let e=self.entry()?;
        let record=e.reverse_intent.as_ref().ok_or(Error("reverse own intent missing"))?;
        let key=SecretKey::from_slice(e.messaging.as_ref()).map_err(|_|Error("reverse messaging key invalid"))?;
        let parent=negotiation::receive_negotiation(wire,&key,now)?;
        parent.check_binding(&self.route.expected_accept(record.record.id),now)?;
        if !matches!(parent.payload(),NegotiationPayload::ReverseIntentAccept(_)) {
            return Err(Error("reverse requester requires intent accept"));
        }
        self.guard()?;Ok(parent)
    }
    pub(in crate::basicswap) fn verify_accept_frames(&mut self,frames:&[Vec<u8>])
        ->Result<crate::basicswap::protocol_vault_async::reverse_admission::AdmittedReverseLeader> {
        let now=self.guard()?;
        if !self.committed || self.accept_consumed || frames.len()!=5
            || frames.iter().any(|f|f.is_empty() || f.len()>MAX_EVENT_BYTES) {
            return Err(Error("reverse follower proof frame phase or bounds differ"));
        }
        self.accept_consumed=true;
        let parent=self.receive_accept(&frames[0])?;
        let entry=self.entry()?;
        let own=entry.reverse_intent.as_ref().ok_or(Error("reverse own intent missing"))?;
        let context=self.route.expected_accept(own.record.id);
        let messaging=SecretKey::from_slice(entry.messaging.as_ref()).map_err(|_|Error("reverse messaging key invalid"))?;
        let mut assembly=negotiation::ProofAssembly::new(context,&parent,now)?;
        for bytes in &frames[1..] {
            let now=self.guard()?;
            let split=negotiation::receive_negotiation(bytes,&messaging,now)?;
            assembly.push(&split,now)?;
            self.guard()?;
        }
        let proof=crate::basicswap::verification::verify_negotiated_dleag(&mut assembly,&parent,self.guard()?)?;
        self.guard()?;self.admit_leader(parent,proof)
    }
    pub(in crate::basicswap) fn admit_leader(&mut self,parent:AuthenticatedNegotiation,
        proof:crate::basicswap::verification::VerifiedNegotiatedDleag)
        ->Result<crate::basicswap::protocol_vault_async::reverse_admission::AdmittedReverseLeader> {
        let now=self.guard()?;
        if !self.committed || self.admitted {return Err(Error("reverse leader origin already consumed or missing"));}
        // Any consuming admission failure closes this original owner. No alternate peer.
        self.admitted=true;
        let e=self.entry()?;
        let r=e.reverse_intent.as_ref().ok_or(Error("reverse own intent missing"))?;
        let token=CommittedReverseIntent {id:r.record.id,transcript:r.transcript,approval:r.approval,
            wire_digest:digest(&r.record.event),deadline:r.record.deadline};
        let admitted=crate::basicswap::protocol_vault_async::reverse_admission::AdmittedReverseLeader::new(
            &self.route,token,parent,proof,now)?;
        self.guard()?;Ok(admitted)
    }
}
struct YieldOnce(bool);
impl Future for YieldOnce {
    type Output=();
    fn poll(mut self:Pin<&mut Self>,cx:&mut Context<'_>)->Poll<()> {
        if self.0 {Poll::Ready(())} else {self.0=true;cx.waker().wake_by_ref();Poll::Pending}
    }
}

use crate::basicswap::protocol_vault_async::{leader_admission::AdmittedLeaderBid,leader_materializer::{self,LeaderProtocolMessaging,ReservedLeaderEnvelope}};
pub(in crate::basicswap) struct BoundReverseRequester<S:CheckpointStore,C:OwnerContext> {
    owner:ReverseRequester<S,C>,session:[u8;32],deadline:u64,admission_until:u64,bid:[u8;28],
}
impl<S:CheckpointStore,C:OwnerContext> ReverseRequester<S,C> {
    pub(in crate::basicswap) fn bind(self,admitted:&AdmittedLeaderBid)->Result<BoundReverseRequester<S,C>> {
        self.guard()?;
        let a=&admitted.public;let r=&self.route;
        let own=self.entry()?.reverse_intent.as_ref().ok_or(Error("reverse own intent missing"))?;
        if !self.admitted || !a.maker.reverse() || a.maker.commitment()!=r.approval() || a.transcript!=r.commitment()
            || a.owner_scope!=r.scope() || a.request_event!=r.connection() || a.bid_id!=own.record.id
            || admitted.session.direction!=negotiation::Direction::WowForLtc
            || admitted.session.role!=crate::basicswap::protocol_vault::SignerRole::Leader
            || admitted.session.leader_messaging!=r.local() || admitted.session.follower_messaging!=r.remote()
            || admitted.session.leader_route!=r.local_route() || admitted.session.follower_route!=r.remote_route()
            || admitted.session.deadline!=r.initial_cutoff().unwrap_or(admitted.public.deadline)
            || (r.initial_cutoff().is_none() && admitted.session.deadline>r.deadline())
            || r.initial_generation().is_some_and(|g|g!=self.generation) {
            return Err(Error("reverse leader graph owner differs"));
        }
        Ok(BoundReverseRequester {session:admitted.session.digest(),deadline:admitted.session.deadline,admission_until:a.admission_valid_until.unwrap_or(admitted.session.deadline),bid:a.bid_id,owner:self})
    }
}
impl<S:CheckpointStore,C:OwnerContext> BoundReverseRequester<S,C> {
    fn keys(&self)->Result<(SecretKey,SecretKey,k256::PublicKey)> {
        let e=self.owner.entry()?;
        Ok((SecretKey::from_slice(e.messaging.as_ref()).map_err(|_|Error("reverse leader messaging key invalid"))?,
            SecretKey::from_slice(e.route.as_ref()).map_err(|_|Error("reverse leader route key invalid"))?,
            k256::PublicKey::from_sec1_bytes(&self.owner.route.remote()).map_err(|_|Error("reverse follower key invalid"))?))
    }
    #[cfg(feature = "basicswap-native-refund")]
    fn refund(&mut self,session:[u8;32],bytes:&[u8])->Result<crate::basicswap::envelope::Authenticated<crate::basicswap::refund_messages::RefundMessage>> {
        let now=LeaderProtocolMessaging::guard(self,session)?;let (key,_,_)=self.keys()?;
        let received=crate::basicswap::envelope::receive_with(bytes,&key,now,crate::basicswap::refund_messages::RefundMessage::decode)?;
        let r=&self.owner.route;
        if received.metadata.sender!=r.remote() || received.metadata.recipient!=r.local()
            || received.metadata.route_signer!=r.remote_route() || received.payload.bid!=self.bid
            || received.metadata.sent>now || received.metadata.sent>=self.deadline {
            return Err(Error("reverse MSG3 linked owner differs"));
        }
        LeaderProtocolMessaging::guard(self,session)?;Ok(received)
    }
}
impl<S:CheckpointStore,C:OwnerContext> leader_materializer::sealed::Sealed for BoundReverseRequester<S,C> {}
impl<S:CheckpointStore,C:OwnerContext> LeaderProtocolMessaging for BoundReverseRequester<S,C> {
    #[cfg(feature = "basicswap-native-leader-recovery")]
    fn receive_recovery(&mut self,session:[u8;32],bytes:&[u8])->Result<super::owned_offer::AuthenticatedRecoveryMessage> {
        let received=self.refund(session,bytes)?;let now=LeaderProtocolMessaging::guard(self,session)?;
        Ok(super::owned_offer::AuthenticatedRecoveryMessage::from_reverse(received,now))
    }
    #[cfg(feature = "basicswap-native-refund")]
    fn receive_refund(&mut self,session:[u8;32],bytes:&[u8])->Result<crate::basicswap::refund_messages::RefundMessage> {
        Ok(self.refund(session,bytes)?.payload)
    }
    #[cfg(feature = "basicswap-native-refund-fixtures")]
    fn original_bid_fixture(&mut self,session:[u8;32],bytes:&[u8])->Result<AuthenticatedNegotiation> {
        LeaderProtocolMessaging::guard(self,session)?;self.owner.receive_accept(bytes)
    }
    #[cfg(feature = "basicswap-native-lock-spend")]
    fn prepare_lock_spend(&mut self,p:&crate::basicswap::protocol_vault_async::leader_lock_spend::ReservedLockSpendEnvelope<'_>,rng:&mut dyn CryptoRngCore)->Result<crate::basicswap::MessageDraft> {
        let now=LeaderProtocolMessaging::guard(self,p.session())?;
        if now<p.sent() || now>=p.expires() || now>=p.deadline()
            || p.sent().checked_add(u64::from(crate::basicswap::protocol_vault_async::leader_lock_spend::ACTIVE_MESSAGE_TTL_SECONDS))!=Some(p.expires()) {
            return Err(Error("reverse MSG4 lifetime differs"));
        }
        let (messaging,signer,recipient)=self.keys()?;
        let context=MessageContext {sender:&messaging,event_signer:&signer,recipient:&recipient,address_prefix:MAINNET_MESSAGING_ADDRESS_PREFIX,
            sent:p.sent(),ttl_seconds:crate::basicswap::protocol_vault_async::leader_lock_spend::ACTIVE_MESSAGE_TTL_SECONDS};
        let mut draft=crate::basicswap::outbound::encrypt_lock_spend(p,&context,&mut leader_materializer::BorrowedRng(rng))?;
        draft.valid_until=draft.valid_until.min(p.expires()).min(p.deadline()).min(self.deadline);
        LeaderProtocolMessaging::guard(self,p.session())?;Ok(draft)
    }
    #[cfg(all(test,feature = "basicswap-native-lock-spend"))]
    fn prepare_stock_lock_spend_fixture(&mut self,p:&crate::basicswap::protocol_vault_async::leader_lock_spend::ReservedLockSpendEnvelope<'_>,rng:&mut dyn CryptoRngCore)->Result<crate::basicswap::MessageDraft> {
        self.prepare_lock_spend(p,rng)
    }
    #[cfg(feature = "basicswap-funded-leader")]
    fn prepare_release(&mut self,p:&crate::basicswap::protocol_vault_async::leader_settlement::ReservedReleaseEnvelope<'_>,rng:&mut dyn CryptoRngCore)->Result<crate::basicswap::MessageDraft> {
        let now=LeaderProtocolMessaging::guard(self,p.session())?;
        if now<p.sent() || now>=p.expires() || now>=p.deadline()
            || p.sent().checked_add(u64::from(crate::basicswap::protocol_vault_async::leader_lock_spend::ACTIVE_MESSAGE_TTL_SECONDS))!=Some(p.expires()) {
            return Err(Error("reverse MSG5 lifetime differs"));
        }
        let (messaging,signer,recipient)=self.keys()?;
        let context=MessageContext {sender:&messaging,event_signer:&signer,recipient:&recipient,address_prefix:MAINNET_MESSAGING_ADDRESS_PREFIX,
            sent:p.sent(),ttl_seconds:crate::basicswap::protocol_vault_async::leader_lock_spend::ACTIVE_MESSAGE_TTL_SECONDS};
        let mut draft=crate::basicswap::outbound::encrypt_release(p,&context,&mut leader_materializer::BorrowedRng(rng))?;
        draft.valid_until=draft.valid_until.min(p.expires()).min(p.deadline()).min(self.deadline);
        LeaderProtocolMessaging::guard(self,p.session())?;Ok(draft)
    }
    #[cfg(all(test,feature = "basicswap-funded-leader"))]
    fn prepare_stock_release_fixture(&mut self,p:&leader_materializer::ReleaseFixture,rng:&mut dyn CryptoRngCore)->Result<crate::basicswap::MessageDraft> {
        let now=LeaderProtocolMessaging::guard(self,p.session())?;
        if now<p.sent() || now>=p.deadline() {return Err(Error("reverse release fixture lifetime differs"));}
        let (messaging,signer,recipient)=self.keys()?;
        let context=MessageContext {sender:&messaging,event_signer:&signer,recipient:&recipient,address_prefix:MAINNET_MESSAGING_ADDRESS_PREFIX,
            sent:p.sent(),ttl_seconds:172800};
        let mut draft=crate::basicswap::outbound::encrypt(&p.encode()?,&context,&mut leader_materializer::BorrowedRng(rng))?;
        draft.valid_until=draft.valid_until.min(p.deadline()).min(self.deadline);Ok(draft)
    }
    fn guard(&mut self,session:[u8;32])->Result<u64> {
        let now=self.owner.guard_until(self.deadline)?;
        if session!=self.session || now>=self.deadline {return Err(Error("reverse leader live session differs"));}
        Ok(now)
    }
    fn prepare(&mut self,p:&ReservedLeaderEnvelope,now:u64,rng:&mut dyn CryptoRngCore)->Result<crate::basicswap::MessageDraft> {
        let actual=LeaderProtocolMessaging::guard(self,p.session())?;
        if now>actual || p.sent()>now || p.sent()>=self.admission_until || actual>=self.admission_until {return Err(Error("reverse leader proof time differs"));}
        match NegotiationPayload::decode(&p.encode()?)? {
            NegotiationPayload::Accept(a) if a.bid_id==self.bid=>{},
            NegotiationPayload::Split(s) if s.bid_id==self.bid && s.subtype==2=>{},
            _=>return Err(Error("reverse leader proof payload differs")),
        }
        let (messaging,signer,recipient)=self.keys()?;
        let context=MessageContext {sender:&messaging,event_signer:&signer,recipient:&recipient,address_prefix:MAINNET_MESSAGING_ADDRESS_PREFIX,sent:p.sent(),ttl_seconds:3600};
        let mut draft=crate::basicswap::outbound::encrypt_reverse_leader_protocol(p,&context,&mut leader_materializer::BorrowedRng(rng))?;
        draft.valid_until=draft.valid_until.min(self.admission_until);Ok(draft)
    }
    fn finish(&mut self,session:[u8;32],draft:crate::basicswap::MessageDraft,now:u64,rng:&mut dyn CryptoRngCore)->Result<PreparedEnvelope> {
        let actual=LeaderProtocolMessaging::guard(self,session)?;
        if now>actual {return Err(Error("reverse leader finish clock differs"));}
        let (_,signer,_)=self.keys()?;draft.finish(&signer,actual,&mut leader_materializer::BorrowedRng(rng))
    }
}
