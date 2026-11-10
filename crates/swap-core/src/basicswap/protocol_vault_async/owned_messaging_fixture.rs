//! Fixed synthetic peers over the original phase scheduler. No platform capability.
use super::super::{
    fenced_outbox::FencedOutboxStore,
    own_offer_admission::MakerApproval,
    owned_messaging::{Bridge, MessagingContext, PublicFrame},
    owner_keys::OwnedStoreBinding,
};
use super::*;
use crate::basicswap::{
    self as b,
    messages::{CheckedConnect, CheckedOffer},
    outbox::{
        owned_offer::{OwnerContext, OwnerObservation},
        Outbox,
    },
};
use k256::{PublicKey, SecretKey};

type Store = FencedOutboxStore<FakeStore>;
type Owner = Bridge<Store, Lifetime, Rng>;
struct Lifetime {
    binding: OwnedStoreBinding,
    store: Store,
    now: Cell<u64>,
    last: Cell<u64>,
    until: Cell<u64>,
    active: Cell<bool>,
    initialized: Cell<bool>,
}
impl OwnerContext for Lifetime {
    fn observe(&self) -> b::Result<OwnerObservation> {
        let now = self.now.get();
        if !self.active.get()
            || !self.store.active()
            || now < self.last.get()
            || now >= self.until.get()
        {
            self.active.set(false);
            self.store.revoke();
            return Err(b::Error("synthetic owner revoked"));
        }
        if self.initialized.get() && self.store.check_authority().is_err() {
            self.active.set(false);
            return Err(b::Error("synthetic grant lost"));
        }
        self.last.set(now);
        Ok(OwnerObservation {
            scope: self.binding.namespace(),
            approval: self.binding.approval().unwrap().commitment(),
            generation: self.binding.generation(),
            now,
            active: true,
        })
    }
}
impl MessagingContext for Lifetime {
    fn revoke(&self) {
        self.active.set(false);
        self.store.revoke();
    }
    fn deadline(&self) -> u64 {
        self.until.get()
    }
}
pub(in crate::basicswap) fn fixed_claim() -> String {
    serde_json::json!({"mode":"create","walletScope32":hex::encode(hash(b"owned-messaging-fixture-wallet")),
        "approvalId32":hex::encode(hash(b"owned-messaging-fixture-approval")),"backendIdentity32":hex::encode(hash(b"owned-messaging-fixture-backend")),
        "session32":hex::encode(hash(b"owned-messaging-fixture-session")),"generation":"1","deadline":"10000",
        "proposal":{"protocol_version":"8","coin_from":"3","coin_to":"9","amount_from":"101000","amount_to":"50000000000","min_bid_amount":"101000","time_valid":"3600","lock_type":"2","lock_value":"7680","swap_type":"5","message_nets":"nostr","fee_from":"1000","fee_to":"260000000","deadline":"10000"},"descriptor":null}).to_string()
}
fn binding() -> OwnedStoreBinding {
    #[cfg(test)]
    {
        OwnedStoreBinding::from_test_claim(&fixed_claim()).expect("fixed binding")
    }
    #[cfg(all(
        not(test),
        target_arch = "wasm32",
        feature = "browser-owned-messaging-fixtures"
    ))]
    {
        super::super::browser_owner::fixed_fixture_binding()
    }
}
fn run<F: Future>(backend: &Rc<RefCell<Backend>>, future: F) -> F::Output {
    let mut future = Box::pin(future);
    for _ in 0..16384 {
        if let Poll::Ready(result) = poll(future.as_mut()) {
            return result;
        }
        backend.borrow_mut().advance();
    }
    panic!("fixed messaging scheduler exceeded bound")
}
fn setup() -> (Rc<Owner>, Rc<Lifetime>, Rc<RefCell<Backend>>) {
    setup_at(100)
}
fn setup_at(now: u64) -> (Rc<Owner>, Rc<Lifetime>, Rc<RefCell<Backend>>) {
    let binding = binding();
    let backend = Rc::new(RefCell::new(Backend::new()));
    let store = Store::new(FakeStore(Rc::clone(&backend)), &binding);
    let life = Rc::new(Lifetime {
        binding,
        store: store.clone(),
        now: Cell::new(now),
        last: Cell::new(now),
        until: Cell::new(now + 800),
        active: Cell::new(true),
        initialized: Cell::new(false),
    });
    let approval: MakerApproval = life.binding.approval().unwrap().clone();
    let mut rng = Rng::new(Rc::new(Cell::new(0)));
    let mut root = Zeroizing::new([0; 32]);
    rng.fill_bytes(root.as_mut());
    let protector = life.binding.protector(&root);
    let journal = run(
        &backend,
        Outbox::create_owned(
            store,
            protector,
            life.binding.namespace(),
            approval.clone(),
            life.as_ref(),
            &mut rng,
        ),
    )
    .expect("fixed create");
    life.initialized.set(true);
    (
        Bridge::new(journal, approval, life.clone(), rng),
        life,
        backend,
    )
}
fn peer(label: &[u8]) -> SecretKey {
    SecretKey::from_slice(&hash(label)).expect("fixed peer scalar")
}
fn discovery() -> SecretKey {
    peer(b"Smirk/owned-messaging/synthetic-discovery/v1")
}
fn taker() -> SecretKey {
    peer(b"Smirk/owned-messaging/synthetic-taker/v1")
}
fn peer_route() -> SecretKey {
    peer(b"Smirk/owned-messaging/synthetic-route/v1")
}
fn finish(
    mut draft: b::MessageDraft,
    key: &SecretKey,
    rng: &mut Rng,
    now: u64,
) -> b::Result<b::PreparedEnvelope> {
    for _ in 0..4096 {
        if draft.advance_work(4096)? == b::WorkProgress::Ready {
            return draft.finish(key, now, rng);
        }
    }
    Err(b::Error("fixed peer work exhausted"))
}
fn request(offer: &[u8], now: u64) -> b::Result<Vec<u8>> {
    request_at(offer, now, now)
}
fn request_at(offer: &[u8], now: u64, sent: u64) -> b::Result<Vec<u8>> {
    let received = b::receive(offer, &discovery(), now)?;
    let checked = CheckedOffer::from_received(&received, now)?;
    let taker = taker();
    let route = peer_route();
    let recipient = PublicKey::from_sec1_bytes(&checked.advertisement.sender)
        .map_err(|_| b::Error("fixed peer sender"))?;
    let mut rng = Rng::new(Rc::new(Cell::new(0)));
    let draft = b::prepare_request(
        &checked.advertisement,
        &b::MessageContext {
            sender: &taker,
            recipient: &recipient,
            event_signer: &route,
            address_prefix: b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX,
            sent,
            ttl_seconds: 3600,
        },
        &mut rng,
    )?;
    Ok(finish(draft, &route, &mut rng, sent)?.as_bytes().to_vec())
}
fn check_ack(offer: &[u8], ack: &[u8], now: u64) -> bool {
    let result = (|| {
        let received = b::receive(offer, &discovery(), now)?;
        let checked = CheckedOffer::from_received(&received, now)?;
        let ack = b::receive(ack, &taker(), now)?;
        let ack = CheckedConnect::from_received(&ack, b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX, now)?;
        Ok::<_, b::Error>(
            ack.connection.offer_id == checked.advertisement.id
                && ack.connection.sender == checked.advertisement.sender
                && ack.connection.requested_key
                    == Some(
                        peer_route().public_key().to_sec1_bytes()[1..]
                            .try_into()
                            .unwrap(),
                    ),
        )
    })();
    result.unwrap_or(false)
}
fn digest(offer: &PublicFrame, ack: &PublicFrame) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"Smirk/owned-messaging/fixed-public/v1\0");
    for bytes in [
        offer.wire.as_slice(),
        ack.wire.as_slice(),
        ack.transcript.as_ref().unwrap().as_bytes(),
    ] {
        h.update(
            u32::try_from(bytes.len())
                .expect("bounded public frame")
                .to_be_bytes(),
        );
        h.update(bytes);
    }
    h.finalize().into()
}
fn round_trip(incoming: Option<Vec<u8>>) -> b::Result<(PublicFrame, PublicFrame, [u8; 32])> {
    let (owner, _, backend) = setup();
    let offer = run(&backend, owner.prepare(discovery().public_key()))
        .map_err(|_| b::Error("fixed offer refused"))?;
    let incoming = match incoming {
        Some(bytes) => bytes,
        None => request(&offer.wire, 100)?,
    };
    let ack = run(&backend, owner.answer(incoming)).map_err(|_| b::Error("fixed ACK refused"))?;
    if !owner.retained() || !check_ack(&offer.wire, &ack.wire, 100) {
        return Err(b::Error("fixed responder association"));
    }
    let digest = digest(&offer, &ack);
    Ok((offer, ack, digest))
}
#[cfg(all(target_arch = "wasm32", feature = "browser-owned-messaging-fixtures"))]
mod wasm {
    use super::*;
    use wasm_bindgen::prelude::*;
    #[wasm_bindgen]
    pub fn owned_messaging_discovery() -> String {
        hex::encode(discovery().public_key().to_sec1_bytes())
    }
    #[wasm_bindgen]
    pub fn owned_messaging_peer_request(
        offer: &[u8],
        now: u64,
    ) -> std::result::Result<Vec<u8>, JsValue> {
        if offer.len() > b::MAX_EVENT_BYTES {
            return Err(JsValue::from_str("fixed peer bounds"));
        }
        request(offer, now).map_err(|_| JsValue::from_str("fixed peer refused"))
    }
    #[wasm_bindgen]
    pub fn owned_messaging_peer_ack(offer: &[u8], ack: &[u8], now: u64) -> bool {
        offer.len() <= b::MAX_EVENT_BYTES
            && ack.len() <= b::MAX_EVENT_BYTES
            && check_ack(offer, ack, now)
    }
    #[wasm_bindgen]
    pub fn owned_messaging_fixed_digest(incoming: &[u8]) -> std::result::Result<String, JsValue> {
        if incoming.is_empty() || incoming.len() > b::MAX_EVENT_BYTES {
            return Err(JsValue::from_str("fixed peer bounds"));
        }
        round_trip(Some(incoming.to_vec()))
            .map(|(_, _, digest)| hex::encode(digest))
            .map_err(|_| JsValue::from_str("fixed bridge refused"))
    }
}
#[cfg(test)]
mod tests {
    use super::super::super::owned_messaging::Failure as BridgeFailure;
    use super::*;
    #[test]
    fn original_bridge_offer_peer_refusal_ack_and_single_exposure() {
        let (owner, life, backend) = setup();
        let offer = run(&backend, owner.prepare(discovery().public_key())).unwrap();
        assert_eq!(offer.valid_until, life.until.get());
        assert!(!offer.funding_ready);
        assert!(matches!(
            run(&backend, owner.answer(vec![0])),
            Err(BridgeFailure::PeerRejected)
        ));
        assert!(life.observe().is_ok());
        let incoming = request(&offer.wire, 100).unwrap();
        let ack = run(&backend, owner.answer(incoming)).unwrap();
        assert!(owner.retained());
        assert!(check_ack(&offer.wire, &ack.wire, 100));
        assert_eq!(offer.event_id, ack.offer_event);
        assert!(matches!(
            run(&backend, owner.prepare(discovery().public_key())),
            Err(BridgeFailure::Repeated)
        ));
        assert!(matches!(
            run(&backend, owner.answer(Vec::new())),
            Err(BridgeFailure::Repeated)
        ));
    }
    #[test]
    fn lost_original_grant_refuses_even_while_local_phase_is_active() {
        let (owner, life, backend) = setup();
        let offer = run(&backend, owner.prepare(discovery().public_key())).unwrap();
        assert!(life.store.active());
        backend.borrow_mut().fence = Some(hash(b"foreign synthetic fence"));
        assert!(life.store.active());
        assert!(run(&backend, owner.answer(request(&offer.wire, 100).unwrap())).is_err());
        assert!(!life.store.active());
        assert!(life.observe().is_err());
        assert!(!owner.retained());
    }
    #[test]
    fn reservation_precedes_poll_and_drop_revokes_without_second_exposure() {
        let (owner, life, backend) = setup();
        let work = owner.prepare(discovery().public_key());
        assert!(matches!(
            run(&backend, owner.prepare(discovery().public_key())),
            Err(BridgeFailure::Busy)
        ));
        drop(work);
        assert!(life.observe().is_err());
        assert!(!owner.retained());
    }
    #[test]
    fn deadline_rollback_and_storage_failures_are_terminal() {
        for kind in 0..4 {
            let (owner, life, backend) = setup();
            let offer = run(&backend, owner.prepare(discovery().public_key())).unwrap();
            match kind {
                0 => life.now.set(life.until.get()),
                1 => life.now.set(99),
                2 => backend.borrow_mut().fault = Fault::UnknownAfterCommit,
                _ => backend.borrow_mut().fault = Fault::TamperReadback,
            }
            assert!(run(&backend, owner.answer(request(&offer.wire, 100).unwrap())).is_err());
            assert!(life.observe().is_err());
            assert!(!owner.retained());
        }
    }
    #[test]
    fn final_post_pin_sample_refuses_the_original_frame_deadline() {
        let (owner, life, backend) = setup_at(4000);
        let original_until = life.until.get();
        let offer = run(&backend, owner.prepare(discovery().public_key())).unwrap();
        let incoming = request_at(&offer.wire, 4000, 405).unwrap();
        life.now.set(4004);
        let callback = life.clone();
        owner.after_pin_for_test(Box::new(move || callback.now.set(4005)));
        assert!(matches!(
            run(&backend, owner.answer(incoming)),
            Err(BridgeFailure::FrameExpired)
        ));
        assert_eq!(life.until.get(), original_until);
        assert!(life.now.get() < original_until);
        assert!(!owner.retained());
        assert!(life.observe().is_err());
    }
    #[test]
    fn polled_pow_drop_revokes_without_offer_commit_or_reuse() {
        let (owner, life, backend) = setup();
        let writes = backend.borrow().writes.len();
        let mut work = Box::pin(owner.prepare(discovery().public_key()));
        assert!(poll(work.as_mut()).is_pending());
        assert!(backend.borrow().jobs.is_empty());
        drop(work);
        assert!(life.observe().is_err());
        assert_eq!(backend.borrow().writes.len(), writes);
        assert!(matches!(
            run(&backend, owner.prepare(discovery().public_key())),
            Err(BridgeFailure::Repeated)
        ));
    }
    #[test]
    fn polled_ack_commit_drop_retains_unknown_and_original_fence_until_terminal() {
        let (owner, life, backend) = setup();
        let offer = run(&backend, owner.prepare(discovery().public_key())).unwrap();
        let mut work = Box::pin(owner.answer(request(&offer.wire, 100).unwrap()));
        let mut operation = None;
        for _ in 0..16384 {
            assert!(poll(work.as_mut()).is_pending());
            let current = backend
                .borrow()
                .jobs
                .iter()
                .find(|job| job.command.kind == Kind::Commit && job.phase == Phase::Applied)
                .map(|job| job.command.id);
            if let Some(id) = current {
                operation = Some(id);
                break;
            }
            backend.borrow_mut().advance();
        }
        let operation = operation.expect("ACK commit reached applied phase");
        let fence = backend.borrow().fence;
        drop(work);
        assert!(!owner.retained());
        assert_eq!(
            life.store.failure(),
            Some(store::StoreError::OutcomeUnknown(operation))
        );
        let mut cleanup = Box::pin(life.store.close());
        assert!(poll(cleanup.as_mut()).is_pending());
        assert_eq!(backend.borrow().fence, fence);
        while backend.borrow().unterminal() {
            assert!(backend.borrow_mut().advance());
        }
        assert!(matches!(poll(cleanup.as_mut()), Poll::Ready(Ok(()))));
        assert!(backend.borrow().fence.is_none());
        while backend.borrow_mut().advance() {}
        assert!(life.observe().is_err());
    }
    #[test]
    fn fixed_native_round_trip_has_retained_association() {
        let (_, _, digest) = round_trip(None).unwrap();
        assert_ne!(digest, [0; 32]);
    }
    #[test]
    #[ignore = "bounded stock oracle subprocess only"]
    fn interactive_stock_oracle() {
        use std::io::{Read, Write};
        let (owner, _, backend) = setup();
        let offer = run(&backend, owner.prepare(discovery().public_key())).expect("fixed offer");
        println!(
            "\nOWNED_MESSAGING_OFFER:{}",
            serde_json::to_string(&offer).unwrap()
        );
        std::io::stdout().flush().unwrap();
        let mut input = Vec::new();
        std::io::stdin()
            .take((b::MAX_EVENT_BYTES + 1) as u64)
            .read_to_end(&mut input)
            .unwrap();
        assert!(
            !input.is_empty() && input.len() <= b::MAX_EVENT_BYTES,
            "fixed oracle input bounds"
        );
        let ack = run(&backend, owner.answer(input)).expect("fixed ACK");
        assert!(owner.retained());
        let digest = digest(&offer, &ack);
        println!(
            "\nOWNED_MESSAGING_ACK:{}",
            serde_json::json!({"ack":ack,"digest":hex::encode(digest),"retained":true})
        );
    }
}
