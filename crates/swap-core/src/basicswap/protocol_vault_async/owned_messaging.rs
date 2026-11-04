//! One live owned journal, one offer exposure and one retained responder handoff.
use rand_core::CryptoRngCore;
use super::own_offer_admission::{FrozenResponderRoute, MakerApproval};
use crate::basicswap::{
    envelope::Event,
    outbox::{
        owned_offer::{CheckedOwnOffer, OwnedResponderMessaging, OwnerContext},
        CheckpointStore, Outbox,
    },
    Error, MAX_EVENT_BYTES,
};
use k256::{PublicKey};
use std::{
    cell::{Cell, RefCell},
    future::Future,
    pin::Pin,
    rc::Rc,
};

#[cfg(any(feature = "browser-funded-leader", all(test, feature = "basicswap-funded-leader")))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct FollowerMessageInspection {
    pub frame_digest: [u8; 32],
    pub metadata: crate::basicswap::outbox::owned_offer::FollowerMessageMetadata,
}
struct ReceiveProbe<'a, C: MessagingContext> {
    context: &'a C,
    authority_failed: Cell<bool>,
}
impl<C: MessagingContext> OwnerContext for ReceiveProbe<'_, C> {
    fn observe(
        &self,
    ) -> crate::basicswap::Result<crate::basicswap::outbox::owned_offer::OwnerObservation> {
        self.context.observe().inspect_err(|_| {
            self.authority_failed.set(true);
        })
    }
}
pub(super) trait MessagingContext: OwnerContext {
    fn revoke(&self);
    fn deadline(&self) -> u64;
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Failure {
    Busy,
    Repeated,
    PeerRejected,
    FrameExpired,
    Revoked,
    Protocol(Error),
}
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PublicFrame {
    pub schema: u8,
    pub tag: &'static str,
    pub wire: Vec<u8>,
    pub event_id: String,
    pub offer_event: String,
    pub request_event: Option<String>,
    pub transcript: Option<String>,
    pub semantic_deadline: u64,
    pub transport_expires_at: u64,
    pub valid_until: u64,
    pub funding_ready: bool,
    pub responder_retained: bool,
}
#[derive(Clone, Copy)]
struct FrameBinding {
    tag: &'static str,
    event: [u8; 32],
    offer: [u8; 32],
    request: Option<[u8; 32]>,
    transcript: Option<[u8; 32]>,
    deadline: u64,
    valid_until: u64,
}
fn frame(bytes: &[u8], binding: FrameBinding) -> Result<PublicFrame, Failure> {
    let FrameBinding {
        tag,
        event,
        offer,
        request,
        transcript,
        deadline,
        valid_until,
    } = binding;
    if bytes.is_empty() || bytes.len() > MAX_EVENT_BYTES {
        return Err(Failure::Protocol(Error("messaging frame bounds")));
    }
    let parsed: Event = serde_json::from_slice(bytes)
        .map_err(|_| Failure::Protocol(Error("messaging frame encoding")))?;
    let expiration = parsed
        .tags
        .iter()
        .find(|t| t.first().is_some_and(|v| v == "expiration"))
        .and_then(|t| t.get(1))
        .and_then(|v| v.parse::<u64>().ok())
        .ok_or(Failure::Protocol(Error("messaging frame expiry")))?;
    Ok(PublicFrame {
        schema: 1,
        tag,
        wire: bytes.to_vec(),
        event_id: hex::encode(event),
        offer_event: hex::encode(offer),
        request_event: request.map(hex::encode),
        transcript: transcript.map(hex::encode),
        semantic_deadline: deadline,
        transport_expires_at: expiration,
        valid_until: valid_until.min(deadline),
        funding_ready: false,
        responder_retained: tag == "ack",
    })
}
enum State<S: CheckpointStore, C: MessagingContext> {
    Ready(Box<Outbox<S>>),
    Offered(Box<Outbox<S>>, Box<CheckedOwnOffer>),
    Retained(Box<OwnedResponderMessaging<S, C>>),
    Busy,
    Closed,
}
pub(super) struct Bridge<S: CheckpointStore, C: MessagingContext, R: CryptoRngCore> {
    state: RefCell<State<S, C>>,
    context: Rc<C>,
    approval: MakerApproval,
    rng: RefCell<Option<R>>,
    #[cfg(test)]
    after_pin: RefCell<Option<Box<dyn FnOnce()>>>,
}
type Work = Pin<Box<dyn Future<Output = Result<PublicFrame, Failure>>>>;
struct Reservation<S: CheckpointStore, C: MessagingContext, R: CryptoRngCore> {
    bridge: Rc<Bridge<S, C, R>>,
    done: bool,
}
impl<S: CheckpointStore, C: MessagingContext, R: CryptoRngCore> Reservation<S, C, R> {
    fn complete(&mut self) {
        self.done = true;
    }
}
impl<S: CheckpointStore, C: MessagingContext, R: CryptoRngCore> Drop for Reservation<S, C, R> {
    fn drop(&mut self) {
        if !self.done {
            self.bridge.close();
        }
    }
}
impl<S: CheckpointStore, C: MessagingContext, R: CryptoRngCore> Bridge<S, C, R> {
    pub(super) fn new(
        journal: Outbox<S>,
        approval: MakerApproval,
        context: Rc<C>,
        rng: R,
    ) -> Rc<Self> {
        Rc::new(Self {
            state: RefCell::new(State::Ready(Box::new(journal))),
            context,
            approval,
            rng: RefCell::new(Some(rng)),
            #[cfg(test)]
            after_pin: RefCell::new(None),
        })
    }
    pub(super) fn close(&self) {
        self.context.revoke();
        self.state.replace(State::Closed);
        self.rng.borrow_mut().take();
    }
    fn current(&self) -> Result<u64, Failure> {
        let owner = self.context.observe().map_err(Failure::Protocol)?;
        if !owner.active
            || owner.approval != self.approval.commitment()
            || owner.now >= self.approval.deadline
        {
            return Err(Failure::Revoked);
        }
        Ok(owner.now)
    }
    fn guard_frame(&self, frame: &PublicFrame) -> Result<(), Failure> {
        let now = self.current()?;
        if now >= frame.valid_until
            || now >= frame.semantic_deadline
            || now >= frame.transport_expires_at
        {
            return Err(Failure::FrameExpired);
        }
        Ok(())
    }
    /// Parsing peer traffic grants no message, storage or transaction authority.
    #[cfg(any(feature = "browser-funded-leader", all(test, feature = "basicswap-funded-leader")))]
    pub(super) fn inspect_connect(&self, bytes: &[u8]) -> Result<super::CandidateInspection, Failure> {
        self.current()?;
        let mut retained = {
            let mut state = self.state.try_borrow_mut().map_err(|_| Failure::Busy)?;
            if !matches!(*state, State::Offered(_, _)) {
                return Err(if matches!(*state, State::Busy) { Failure::Busy } else { Failure::Repeated });
            }
            std::mem::replace(&mut *state, State::Busy)
        };
        let probe = ReceiveProbe {
            context: self.context.as_ref(),
            authority_failed: Cell::new(false),
        };
        let State::Offered(journal, offer) = &mut retained else { unreachable!() };
        let offer_deadline = offer.view().deadline;
        let received = if bytes.is_empty() || bytes.len() > MAX_EVENT_BYTES {
            Err(Error("messaging peer bounds"))
        } else {
            journal.receive_owned_request(bytes, &probe)
        };
        let current = self.current();
        if current.is_err() || probe.authority_failed.get() {
            self.close();
            return Err(Failure::Revoked);
        }
        // An imported observer may synchronously close this bridge. Never restore
        // locally retained authoring over that terminal state.
        if !matches!(*self.state.borrow(), State::Busy) { return Err(Failure::Revoked); }
        self.state.replace(retained);
        let received = received.map_err(|_| Failure::PeerRejected)?;
        let valid_until = received.connection.expires.min(offer_deadline).min(self.context.deadline()).min(self.approval.deadline);
        if self.current()? >= valid_until { return Err(Failure::FrameExpired); }
        Ok(super::CandidateInspection { digest: super::hash(bytes), valid_until })
    }
    #[cfg(any(feature = "browser-funded-leader", all(test, feature = "basicswap-funded-leader")))]
    pub(super) fn inspect_follower_candidate(
        &self,
        bid: &[u8],
        splits: &[Vec<u8>],
    ) -> Result<super::CandidateInspection, Failure> {
        self.current()?;
        let mut retained = {
            let mut state = self.state.try_borrow_mut().map_err(|_| Failure::Busy)?;
            if !matches!(*state, State::Retained(_)) {
                return Err(if matches!(*state, State::Busy) { Failure::Busy } else { Failure::Repeated });
            }
            std::mem::replace(&mut *state, State::Busy)
        };
        let State::Retained(owner) = &mut retained else { unreachable!() };
        let checked = owner.inspect_follower_candidate(bid, splits);
        let current = self.current();
        if current.is_err() || checked.is_err() {
            self.close();
            return Err(Failure::Revoked);
        }
        if !matches!(*self.state.borrow(), State::Busy) { return Err(Failure::Revoked); }
        self.state.replace(retained);
        let valid_until = checked.map_err(Failure::Protocol)?.ok_or(Failure::PeerRejected)?
            .min(self.context.deadline()).min(self.approval.deadline);
        if self.current()? >= valid_until { return Err(Failure::FrameExpired); }
        let mut statement = b"Smirk/native-maker/follower-candidate/v1\0".to_vec();
        statement.extend_from_slice(&super::hash(bid));
        for part in splits { statement.extend_from_slice(&super::hash(part)); }
        Ok(super::CandidateInspection { digest: super::hash(&statement), valid_until })
    }
    /// A routing observation never selects or verifies a complete follower candidate.
    #[cfg(any(feature = "browser-funded-leader", all(test, feature = "basicswap-funded-leader")))]
    pub(super) fn inspect_follower_message(&self, bytes: &[u8]) -> Result<FollowerMessageInspection, Failure> {
        if let Err(error) = self.current() { self.close(); return Err(error); }
        let mut retained = {
            let mut state = self.state.try_borrow_mut().map_err(|_| Failure::Busy)?;
            if !matches!(*state, State::Retained(_)) {
                return Err(if matches!(*state, State::Busy) { Failure::Busy } else { Failure::Repeated });
            }
            std::mem::replace(&mut *state, State::Busy)
        };
        let State::Retained(owner) = &mut retained else { unreachable!() };
        let checked = owner.inspect_follower_message(bytes);
        let deadline = self.context.deadline().min(self.approval.deadline);
        let current = self.current();
        if current.is_err() || checked.is_err() {
            self.close(); return Err(Failure::Revoked);
        }
        if !matches!(*self.state.borrow(), State::Busy) { return Err(Failure::Revoked); }
        let now = current?;
        let metadata = checked.map_err(Failure::Protocol)?.map(|mut metadata| {
            metadata.valid_until = metadata.valid_until.min(deadline);
            metadata
        });
        self.state.replace(retained);
        let metadata = metadata.ok_or(Failure::PeerRejected)?;
        if now >= metadata.valid_until { return Err(Failure::FrameExpired); }
        Ok(FollowerMessageInspection { frame_digest: super::hash(bytes), metadata })
    }
    #[cfg(feature = "basicswap-owned-leader-preparation")]
    pub(super) fn take_retained_for_leader(&self) -> Result<(OwnedResponderMessaging<S, C>, MakerApproval, R), Failure> {
        self.current()?;
        if !matches!(*self.state.borrow(), State::Retained(_)) { return Err(Failure::Repeated); }
        let State::Retained(owner) = self.state.replace(State::Closed) else { unreachable!() };
        let rng = self.rng.borrow_mut().take().ok_or(Failure::Repeated)?;
        Ok((*owner, self.approval.clone(), rng))
    }
    #[cfg(test)]
    pub(super) fn after_pin_for_test(&self, callback: Box<dyn FnOnce()>) {
        self.after_pin.replace(Some(callback));
    }
    pub(super) fn retained(&self) -> bool {
        match &*self.state.borrow() {
            State::Retained(owner) => owner.route().approval == self.approval.commitment(),
            _ => false,
        }
    }
}
impl<S: CheckpointStore + 'static, C: MessagingContext + 'static, R: CryptoRngCore + 'static>
    Bridge<S, C, R>
{
    pub(super) fn prepare(self: &Rc<Self>, discovery: PublicKey) -> Work {
        let allowed = matches!(*self.state.borrow(), State::Ready(_));
        if !allowed {
            let e = if matches!(*self.state.borrow(), State::Busy) {
                Failure::Busy
            } else {
                Failure::Repeated
            };
            return Box::pin(async move { Err(e) });
        }
        let State::Ready(mut journal) = self.state.replace(State::Busy) else {
            unreachable!()
        };
        let mut reservation = Reservation {
            bridge: Rc::clone(self),
            done: false,
        };
        let mut rng = self.rng.borrow_mut().take().expect("idle bridge RNG");
        Box::pin(async move {
            let bridge = Rc::clone(&reservation.bridge);
            bridge.current()?;
            let offer = journal
                .enqueue_owned_offer(
                    &bridge.approval,
                    &discovery,
                    bridge.context.as_ref(),
                    &mut rng,
                )
                .await
                .map_err(Failure::Protocol)?;
            bridge.current()?;
            let view = offer.view();
            let result = frame(
                offer.bytes(),
                FrameBinding {
                    tag: "offer",
                    event: view.event_id,
                    offer: view.event_id,
                    request: None,
                    transcript: None,
                    deadline: view.deadline,
                    valid_until: bridge.context.deadline(),
                },
            )?;
            bridge
                .state
                .replace(State::Offered(journal, Box::new(offer)));
            bridge.rng.replace(Some(rng));
            bridge.guard_frame(&result)?;
            reservation.complete();
            Ok(result)
        })
    }
    pub(super) fn answer(self: &Rc<Self>, bytes: Vec<u8>) -> Work {
        let allowed = matches!(*self.state.borrow(), State::Offered(_, _));
        if !allowed {
            let e = if matches!(*self.state.borrow(), State::Busy) {
                Failure::Busy
            } else {
                Failure::Repeated
            };
            return Box::pin(async move { Err(e) });
        }
        let State::Offered(mut journal, offer) = self.state.replace(State::Busy) else {
            unreachable!()
        };
        let mut reservation = Reservation {
            bridge: Rc::clone(self),
            done: false,
        };
        let mut rng = self.rng.borrow_mut().take().expect("idle bridge RNG");
        Box::pin(async move {
            let bridge = Rc::clone(&reservation.bridge);
            bridge.current()?;
            let probe = ReceiveProbe {
                context: bridge.context.as_ref(),
                authority_failed: Cell::new(false),
            };
            let received = if bytes.is_empty() || bytes.len() > MAX_EVENT_BYTES {
                Err(Error("messaging peer bounds"))
            } else {
                journal.receive_owned_request(&bytes, &probe)
            };
            let request = match received {
                Ok(request) => request,
                Err(error) => {
                    if probe.authority_failed.get() {
                        return Err(Failure::Protocol(error));
                    }
                    bridge.current()?;
                    bridge.state.replace(State::Offered(journal, offer));
                    bridge.rng.replace(Some(rng));
                    reservation.complete();
                    return Err(Failure::PeerRejected);
                }
            };
            let ack = journal
                .enqueue_owned_ack(
                    &offer,
                    &request,
                    &bridge.approval,
                    bridge.context.as_ref(),
                    &mut rng,
                )
                .await
                .map_err(Failure::Protocol)?;
            let now = bridge.current()?;
            let wire = ack.bytes().to_vec();
            let id = ack.view().event_id;
            let route =
                FrozenResponderRoute::from_responder(&offer, &request, ack, &bridge.approval, now)
                    .map_err(Failure::Protocol)?;
            let result = frame(
                &wire,
                FrameBinding {
                    tag: "ack",
                    event: id,
                    offer: route.offer_event,
                    request: Some(route.request_event),
                    transcript: Some(route.transcript),
                    deadline: route.deadline,
                    valid_until: bridge.context.deadline(),
                },
            )?;
            let retained = (*journal)
                .pin_owned_responder(route, Rc::clone(&bridge.context))
                .await
                .map_err(Failure::Protocol)?;
            #[cfg(test)]
            {
                let callback = bridge.after_pin.borrow_mut().take();
                if let Some(callback) = callback {
                    callback();
                }
            }
            bridge.current()?;
            bridge.state.replace(State::Retained(Box::new(retained)));
            bridge.rng.replace(Some(rng));
            bridge.guard_frame(&result)?;
            reservation.complete();
            Ok(result)
        })
    }
}
