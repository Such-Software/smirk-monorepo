//! Original full-amount requester. No imported keys, publication or authoring reopen.
use super::owned_offer::{secret, OwnerContext};
use super::*;
use crate::basicswap::{
    messages::{CheckedConnect, CheckedOffer},
    protocol_vault_async::{
        admission::{AdmittedPreBid, FrozenProtocolRoute, LocalTradeIntent},
        requester_owner_keys::RequesterBinding,
    },
    MessageContext, WorkProgress,
};
use std::rc::Rc;

// Ciphertext projection fields are consumed by the separately gated WASM facade.
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
#[derive(Clone)]
pub(in crate::basicswap) struct Frame {
    pub wire: Vec<u8>,
    pub id: [u8; 28],
    pub event: [u8; 32],
    pub sent: u64,
    pub expires: u64,
    pub valid_until: u64,
}
pub(in crate::basicswap) struct Requester<S: CheckpointStore, C: OwnerContext> {
    outbox: Outbox<S>,
    binding: Rc<RequesterBinding>,
    context: Rc<C>,
    messaging: Option<SecretKey>,
    offer: Option<CheckedOffer>,
    received: Option<super::super::ReceivedMessage>,
    request: Option<CommittedConnection>,
    intent: Option<LocalTradeIntent>,
    cached: Option<Frame>,
}
impl<S: CheckpointStore, C: OwnerContext> Requester<S, C> {
    pub(in crate::basicswap) fn new(
        outbox: Outbox<S>,
        binding: Rc<RequesterBinding>,
        context: Rc<C>,
    ) -> Result<Self> {
        let intent = binding.take_intent()?;
        Ok(Self {
            outbox,
            binding,
            context,
            messaging: None,
            offer: None,
            received: None,
            request: None,
            intent: Some(intent),
            cached: None,
        })
    }
    fn guard(&self) -> Result<u64> {
        let o = self.context.observe()?;
        if !o.active
            || o.scope != self.binding.namespace()
            || o.approval != self.binding.descriptor().approval()
            || o.generation != self.binding.generation()
            || o.now >= self.binding.deadline()
        {
            return Err(Error("original follower owner differs"));
        }
        Ok(o.now)
    }
    pub(in crate::basicswap) fn inspect_offer(
        binding: &RequesterBinding,
        now: u64,
    ) -> Result<(super::super::ReceivedMessage, CheckedOffer)> {
        let received = super::super::receive(
            binding.offer(),
            &super::super::protocol_vault_async::owned_follower::public_discovery()?,
            now,
        )?;
        let offer = CheckedOffer::from_received(&received, now)?;
        if offer.advertisement.terms != *binding.terms()
            || received.message().integer(15)? != binding.fees().0
            || received.message().integer(16)? != binding.fees().1
            || now >= binding.deadline()
        {
            return Err(Error("original follower offer differs"));
        }
        Ok((received, offer))
    }
    pub(in crate::basicswap) async fn prepare(
        &mut self,
        rng: &mut impl CryptoRngCore,
    ) -> Result<Frame> {
        let now = self.guard()?;
        if self.request.is_some() {
            return Err(Error("follower connection already committed"));
        }
        let (received, offer) = Self::inspect_offer(&self.binding, now)?;
        let messaging = secret(rng)?;
        let route = secret(rng)?;
        let local = public(&messaging);
        let local_route = xonly(&route);
        if local == offer.advertisement.sender
            || local_route == offer.route
            || xonly(&messaging) == local_route
        {
            return Err(Error("follower messaging role alias"));
        }
        let recipient = k256::PublicKey::from_sec1_bytes(&offer.advertisement.sender)
            .map_err(|_| Error("follower peer key refused"))?;
        let sent = now;
        let draft = super::super::prepare_request(
            &offer.advertisement,
            &MessageContext {
                sender: &messaging,
                recipient: &recipient,
                event_signer: &route,
                address_prefix: MAINNET_MESSAGING_ADDRESS_PREFIX,
                sent: now,
                ttl_seconds: 3600,
            },
            rng,
        )?;
        let mut draft = draft;
        draft.valid_until = draft.valid_until.min(self.binding.deadline());
        let mut prepared = None;
        for _ in 0..128 {
            let current = self.guard()?;
            if draft.advance_work(4096)? == WorkProgress::Ready {
                prepared = Some(draft.finish(&route, current, rng)?);
                break;
            }
        }
        let prepared = prepared.ok_or(Error("follower connection work exhausted"))?;
        let now = self.guard()?;
        let request = self
            .outbox
            .enqueue_checked_connection(
                &prepared,
                SessionKeys { messaging, route },
                &offer,
                now,
                rng,
            )
            .await?;
        self.guard()?;
        let now = self.guard()?;
        let delivery = self
            .outbox
            .next_delivery(now, rng)
            .await?
            .ok_or(Error("follower delivery reservation missing"))?;
        if delivery.event_id != request.event_id || delivery.bytes != prepared.as_bytes() {
            return Err(Error("follower connection readback differs"));
        }
        self.outbox.verify_protocol_checkpoint().await?;
        let final_now = self.guard()?;
        if final_now >= prepared.valid_until() {
            return Err(Error("follower connection expired"));
        }
        let frame = Frame {
            wire: prepared.as_bytes().to_vec(),
            id: *prepared.id(),
            event: *prepared.event_id(),
            sent,
            expires: prepared.expires(),
            valid_until: prepared.valid_until(),
        };
        let entry = self.outbox.entry(&request.event_id)?;
        self.messaging = Some(
            SecretKey::from_slice(entry.messaging.as_ref())
                .map_err(|_| Error("follower stored messaging key refused"))?,
        );
        self.received = Some(received);
        self.offer = Some(offer);
        self.request = Some(request);
        self.cached = Some(frame.clone());
        Ok(frame)
    }
    pub(in crate::basicswap) fn cached(&self) -> Result<Frame> {
        let now = self.guard()?;
        let f = self
            .cached
            .as_ref()
            .ok_or(Error("follower connection missing"))?;
        if now >= f.valid_until || now >= f.expires {
            return Err(Error("follower connection expired"));
        }
        Ok(f.clone())
    }
    pub(in crate::basicswap) fn inspect_ack(&self, wire: &[u8]) -> Result<(CheckedConnect, u64)> {
        let now = self.guard()?;
        if wire.is_empty() || wire.len() > MAX_EVENT_BYTES {
            return Err(Error("follower ACK bounds"));
        }
        let received = super::super::receive(
            wire,
            self.messaging
                .as_ref()
                .ok_or(Error("follower connection missing"))?,
            now,
        )?;
        let ack = checked_mainnet_connection(&received, now)?;
        let route = FrozenProtocolRoute::from_requester(
            self.offer.as_ref().ok_or(Error("follower offer missing"))?,
            self.request
                .as_ref()
                .ok_or(Error("follower request missing"))?,
            &ack,
            self.intent
                .as_ref()
                .ok_or(Error("follower intent consumed"))?,
            now,
        )?;
        if self.guard()? >= route.deadline {
            return Err(Error("follower ACK expired"));
        }
        Ok((ack, route.deadline))
    }
    pub(in crate::basicswap) async fn admit(
        mut self,
        wire: &[u8],
        rng: &mut impl CryptoRngCore,
    ) -> Result<(
        AdmittedPreBid,
        ProtocolOutbox<S>,
        super::super::ReceivedMessage,
    )> {
        let (ack, _) = self.inspect_ack(wire)?;
        let now = self.guard()?;
        let request = self
            .request
            .take()
            .ok_or(Error("follower request missing"))?;
        self.outbox
            .accept_ack(&request.event_id, &ack.connection, now, rng)
            .await?;
        self.guard()?;
        self.outbox.verify_protocol_checkpoint().await?;
        let now = self.guard()?;
        let offer = self.offer.take().ok_or(Error("follower offer missing"))?;
        let intent = self
            .intent
            .take()
            .ok_or(Error("follower intent consumed"))?;
        let route = FrozenProtocolRoute::from_requester(&offer, &request, &ack, &intent, now)?;
        let admission = AdmittedPreBid::new(offer, route, intent, now)?;
        let received = self
            .received
            .take()
            .ok_or(Error("follower original offer missing"))?;
        let messaging = self
            .outbox
            .pin_protocol_connection(&request, &admission, now)
            .await?;
        let o = self.context.observe()?;
        if !o.active
            || o.scope != self.binding.namespace()
            || o.approval != self.binding.descriptor().approval()
            || o.generation != self.binding.generation()
            || o.now >= admission.session.deadline
        {
            return Err(Error("original follower owner differs"));
        }
        Ok((admission, messaging, received))
    }
}
