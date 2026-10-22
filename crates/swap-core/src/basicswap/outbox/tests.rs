use super::*;
use crate::basicswap::{
    prepare_ack, prepare_request, receive, Advertisement, MessageContext, Offer, WorkProgress,
};
use k256::elliptic_curve::rand_core::{CryptoRng, Error as RngError, OsRng, RngCore};
use std::{cell::RefCell, rc::Rc};

#[derive(Clone, Default)]
struct MemoryStore(Rc<RefCell<Memory>>);
#[derive(Default)]
struct Memory {
    bytes: Option<Vec<u8>>,
    fail_before: bool,
    fail_after: bool,
    suspend_before: bool,
    suspend_after: bool,
}
impl CheckpointStore for MemoryStore {
    async fn load(&mut self) -> Result<Option<Vec<u8>>> {
        Ok(self.0.borrow().bytes.clone())
    }
    async fn replace(&mut self, expected: Option<[u8; 32]>, ciphertext: &[u8]) -> Result<()> {
        let suspend_before = self.0.borrow().suspend_before;
        if suspend_before {
            std::future::pending::<()>().await;
        }
        let suspend_after = {
            let mut memory = self.0.borrow_mut();
            if memory.fail_before {
                return Err(Error("injected failure before commit"));
            }
            if memory.bytes.as_ref().map(|bytes| digest(bytes)) != expected {
                return Err(Error("injected concurrent writer"));
            }
            memory.bytes = Some(ciphertext.to_vec());
            if memory.fail_after {
                return Err(Error("injected failure after commit"));
            }
            memory.suspend_after
        };
        if suspend_after {
            std::future::pending::<()>().await;
        }
        Ok(())
    }
}
struct Fixture {
    storage_key: Zeroizing<[u8; 32]>,
    scope: [u8; 32],
    maker: SessionKeys,
    taker: SessionKeys,
    offer: Advertisement,
}
impl Fixture {
    fn new() -> Self {
        let mut storage_key = Zeroizing::new([0; 32]);
        OsRng.try_fill_bytes(storage_key.as_mut()).unwrap();
        let keys = || SessionKeys {
            messaging: SecretKey::random(&mut OsRng),
            route: SecretKey::random(&mut OsRng),
        };
        let maker = keys();
        let taker = keys();
        let offer = Advertisement {
            id: [1; 28],
            sender: public(&maker.messaging),
            expires: 4600,
            terms: Offer {
                protocol_version: 7,
                coin_from: 9,
                coin_to: 3,
                amount_from: 1000,
                amount_to: 2000,
                min_bid_amount: 1000,
                time_valid: 3600,
                lock_type: 2,
                lock_value: 3600,
                swap_type: 5,
                message_nets: "nostr".into(),
            },
        };
        Self {
            storage_key,
            scope: [7; 32],
            maker,
            taker,
            offer,
        }
    }
    fn request(&self) -> PreparedEnvelope {
        let recipient = self.maker.messaging.public_key();
        let context = MessageContext {
            sender: &self.taker.messaging,
            recipient: &recipient,
            event_signer: &self.taker.route,
            address_prefix: 118,
            sent: 1000,
            ttl_seconds: 3600,
        };
        let mut draft = prepare_request(&self.offer, &context, &mut OsRng).unwrap();
        while draft.advance_work(4096).unwrap() != WorkProgress::Ready {}
        draft.finish(&self.taker.route, 1000, &mut OsRng).unwrap()
    }
    fn ack(&self, request: &PreparedEnvelope) -> PreparedEnvelope {
        let received = receive(request.as_bytes(), &self.maker.messaging, 1000).unwrap();
        let request = Connect::from_received(&received, 118, 1000).unwrap();
        let recipient = self.taker.messaging.public_key();
        let context = MessageContext {
            sender: &self.maker.messaging,
            recipient: &recipient,
            event_signer: &self.maker.route,
            address_prefix: 118,
            sent: 1001,
            ttl_seconds: 3600,
        };
        let mut draft = prepare_ack(&request, &context, &mut OsRng).unwrap();
        while draft.advance_work(4096).unwrap() != WorkProgress::Ready {}
        draft.finish(&self.maker.route, 1001, &mut OsRng).unwrap()
    }
    async fn create(&self, store: MemoryStore) -> Outbox<MemoryStore> {
        Outbox::create(
            store,
            self.storage_key.clone(),
            self.scope,
            1000,
            &mut OsRng,
        )
        .await
        .unwrap()
    }
    async fn reopen(&self, store: MemoryStore) -> Outbox<MemoryStore> {
        Outbox::open(store, self.storage_key.clone(), self.scope)
            .await
            .unwrap()
    }
}

#[test]
fn restart_preserves_keys_bytes_deadline_and_attempt_budget() {
    futures::executor::block_on(async {
        let f = Fixture::new();
        let store = MemoryStore::default();
        let prepared = f.request();
        let mut outbox = f.create(store.clone()).await;
        let id = outbox
            .enqueue(&prepared, &f.taker, 1000, &mut OsRng)
            .await
            .unwrap();
        let first = outbox
            .next_delivery(1000, &mut OsRng)
            .await
            .unwrap()
            .unwrap();
        assert!(first.bytes == prepared.as_bytes());
        drop(outbox);
        let mut restored = f.reopen(store.clone()).await;
        let keys = restored.session_keys(&id).unwrap();
        assert!(keys.messaging.public_key() == f.taker.messaging.public_key());
        assert!(keys.route.public_key() == f.taker.route.public_key());
        assert!(restored.session_ids().unwrap().contains(&id));
        assert!(restored
            .next_delivery(1000, &mut OsRng)
            .await
            .unwrap()
            .is_none());
        assert!(restored.next_delivery(999, &mut OsRng).await.is_err());
        for expected in 2..=MAX_ATTEMPTS {
            let now = restored.status(&id).unwrap().next_attempt;
            restored
                .enqueue(&prepared, &f.taker, now, &mut OsRng)
                .await
                .unwrap();
            let retry = restored
                .next_delivery(now, &mut OsRng)
                .await
                .unwrap()
                .unwrap();
            assert!(retry.bytes == first.bytes);
            assert_eq!(retry.deadline, first.deadline);
            assert_eq!(restored.status(&id).unwrap().attempts, expected);
            drop(restored);
            restored = f.reopen(store.clone()).await;
        }
        assert!(restored
            .next_delivery(4500, &mut OsRng)
            .await
            .unwrap()
            .is_none());
        assert!(restored.session_keys(&id).is_ok());
        restored.prune_expired(4600, &mut OsRng).await.unwrap();
        assert!(restored.session_keys(&id).is_err());
        assert!(restored
            .enqueue(&prepared, &f.taker, 4600, &mut OsRng)
            .await
            .is_err());
    });
}

#[test]
fn relay_receipts_and_authenticated_peer_acks_have_distinct_effects() {
    futures::executor::block_on(async {
        let f = Fixture::new();
        let store = MemoryStore::default();
        let request = f.request();
        let mut outbox = f.create(store.clone()).await;
        assert!(outbox
            .enqueue(&request, &f.maker, 1000, &mut OsRng)
            .await
            .is_err());
        let id = outbox
            .enqueue(&request, &f.taker, 1000, &mut OsRng)
            .await
            .unwrap();
        assert!(outbox.relay_accepted(&id, 1000, &mut OsRng).await.is_err());
        outbox
            .next_delivery(1000, &mut OsRng)
            .await
            .unwrap()
            .unwrap();
        outbox.relay_accepted(&id, 1000, &mut OsRng).await.unwrap();
        outbox.relay_accepted(&id, 1000, &mut OsRng).await.unwrap();
        drop(outbox);
        let mut outbox = f.reopen(store.clone()).await;
        assert!(outbox.status(&id).unwrap().peer_key.is_none());
        assert!(outbox
            .next_delivery(1005, &mut OsRng)
            .await
            .unwrap()
            .is_some());
        let ack = f.ack(&request);
        let received = receive(ack.as_bytes(), &f.taker.messaging, 1005).unwrap();
        let mut connect = Connect::from_received(&received, 118, 1005).unwrap();
        connect.offer_id[0] ^= 1;
        assert!(outbox
            .accept_ack(&id, &connect, 1005, &mut OsRng)
            .await
            .is_err());
        connect.offer_id[0] ^= 1;
        connect.requested_key = Some(xonly(&f.maker.route));
        assert!(outbox
            .accept_ack(&id, &connect, 1005, &mut OsRng)
            .await
            .is_err());
        connect.requested_key = Some(xonly(&f.taker.route));
        outbox
            .accept_ack(&id, &connect, 1005, &mut OsRng)
            .await
            .unwrap();
        outbox
            .accept_ack(&id, &connect, 1005, &mut OsRng)
            .await
            .unwrap();
        drop(outbox);
        let mut outbox = f.reopen(store).await;
        assert!(outbox.status(&id).unwrap().peer_key == Some(xonly(&f.maker.route)));
        assert!(outbox
            .next_delivery(1100, &mut OsRng)
            .await
            .unwrap()
            .is_none());

        let mut maker = f.create(MemoryStore::default()).await;
        let ack_id = maker
            .enqueue(&ack, &f.maker, 1001, &mut OsRng)
            .await
            .unwrap();
        assert!(maker
            .next_delivery(1001, &mut OsRng)
            .await
            .unwrap()
            .is_some());
        maker
            .relay_accepted(&ack_id, 1001, &mut OsRng)
            .await
            .unwrap();
        assert!(maker
            .next_delivery(1006, &mut OsRng)
            .await
            .unwrap()
            .is_none());
        assert!(maker.status(&ack_id).unwrap().peer_key.is_none());
    });
}

#[test]
fn write_failure_never_returns_a_delivery_and_requires_reload() {
    futures::executor::block_on(async {
        for after in [false, true] {
            let f = Fixture::new();
            let store = MemoryStore::default();
            let request = f.request();
            let mut outbox = f.create(store.clone()).await;
            let id = outbox
                .enqueue(&request, &f.taker, 1000, &mut OsRng)
                .await
                .unwrap();
            store.0.borrow_mut().fail_before = !after;
            store.0.borrow_mut().fail_after = after;
            assert!(outbox.next_delivery(1000, &mut OsRng).await.is_err());
            assert!(outbox.status(&id).is_err());
            assert!(outbox.session_keys(&id).is_err());
            store.0.borrow_mut().fail_before = false;
            store.0.borrow_mut().fail_after = false;
            assert!(outbox.next_delivery(1000, &mut OsRng).await.is_err());
            drop(outbox);
            let mut restored = f.reopen(store).await;
            assert_eq!(restored.status(&id).unwrap().attempts, u8::from(after));
            let delivery = restored.next_delivery(1000, &mut OsRng).await.unwrap();
            assert_eq!(delivery.is_none(), after);
        }
    });
}

#[test]
fn enqueue_failure_recovers_the_whole_session_or_none_of_it() {
    futures::executor::block_on(async {
        for after in [false, true] {
            let f = Fixture::new();
            let store = MemoryStore::default();
            let mut outbox = f.create(store.clone()).await;
            let request = f.request();
            store.0.borrow_mut().fail_before = !after;
            store.0.borrow_mut().fail_after = after;
            assert!(outbox
                .enqueue(&request, &f.taker, 1000, &mut OsRng)
                .await
                .is_err());
            drop(outbox);
            store.0.borrow_mut().fail_before = false;
            store.0.borrow_mut().fail_after = false;
            let restored = f.reopen(store).await;
            assert_eq!(restored.session_keys(request.event_id()).is_ok(), after);
        }
    });
}

#[test]
fn stale_writer_cannot_overwrite_committed_progress() {
    futures::executor::block_on(async {
        let f = Fixture::new();
        let store = MemoryStore::default();
        let mut first = f.create(store.clone()).await;
        let mut second = f.reopen(store.clone()).await;
        let request = f.request();
        let id = first
            .enqueue(&request, &f.taker, 1000, &mut OsRng)
            .await
            .unwrap();
        first
            .next_delivery(1000, &mut OsRng)
            .await
            .unwrap()
            .unwrap();
        assert!(second
            .enqueue(&request, &f.taker, 1000, &mut OsRng)
            .await
            .is_err());
        assert!(second.next_delivery(1005, &mut OsRng).await.is_err());
        assert_eq!(f.reopen(store).await.status(&id).unwrap().attempts, 1);
    });
}

#[test]
fn checkpoint_authentication_and_initialization_fail_closed() {
    futures::executor::block_on(async {
        let f = Fixture::new();
        let store = MemoryStore::default();
        assert!(Outbox::open(store.clone(), f.storage_key.clone(), f.scope)
            .await
            .is_err());
        let outbox = f.create(store.clone()).await;
        drop(outbox);
        assert!(Outbox::create(
            store.clone(),
            f.storage_key.clone(),
            f.scope,
            1000,
            &mut OsRng
        )
        .await
        .is_err());
        let other = Fixture::new();
        assert!(Outbox::open(store.clone(), other.storage_key, f.scope)
            .await
            .is_err());
        let mut scope = f.scope;
        scope[0] ^= 1;
        assert!(Outbox::open(store.clone(), f.storage_key.clone(), scope)
            .await
            .is_err());
        let original = store.0.borrow().bytes.clone().unwrap();
        for index in [0, 24, original.len() - 1] {
            let mut corrupt = original.clone();
            corrupt[index] ^= 1;
            store.0.borrow_mut().bytes = Some(corrupt);
            assert!(Outbox::open(store.clone(), f.storage_key.clone(), f.scope)
                .await
                .is_err());
        }
        store.0.borrow_mut().bytes = Some(original[..30].to_vec());
        assert!(Outbox::open(store.clone(), f.storage_key.clone(), f.scope)
            .await
            .is_err());
    });
}

struct FailingEntropy;
impl CryptoRng for FailingEntropy {}
impl RngCore for FailingEntropy {
    fn next_u32(&mut self) -> u32 {
        panic!("fallible entropy required")
    }
    fn next_u64(&mut self) -> u64 {
        panic!("fallible entropy required")
    }
    fn fill_bytes(&mut self, _: &mut [u8]) {
        panic!("fallible entropy required")
    }
    fn try_fill_bytes(&mut self, _: &mut [u8]) -> std::result::Result<(), RngError> {
        Err(RngError::from(
            std::num::NonZeroU32::new(RngError::CUSTOM_START).unwrap(),
        ))
    }
}
#[test]
fn entropy_failure_does_not_publish_or_change_checkpoint() {
    futures::executor::block_on(async {
        let f = Fixture::new();
        let store = MemoryStore::default();
        let mut outbox = f.create(store.clone()).await;
        let request = f.request();
        outbox
            .enqueue(&request, &f.taker, 1000, &mut OsRng)
            .await
            .unwrap();
        let previous = store.0.borrow().bytes.clone();
        assert!(outbox
            .next_delivery(1000, &mut FailingEntropy)
            .await
            .is_err());
        assert!(store.0.borrow().bytes == previous);
        assert!(outbox.next_delivery(1000, &mut OsRng).await.is_err());
    });
}

#[test]
fn capacity_and_expiration_never_evict_live_sessions() {
    futures::executor::block_on(async {
        let mut f = Fixture::new();
        let store = MemoryStore::default();
        let mut outbox = f.create(store).await;
        for _ in 0..MAX_SESSIONS {
            f.taker.route = SecretKey::random(&mut OsRng);
            let request = f.request();
            outbox
                .enqueue(&request, &f.taker, 1000, &mut OsRng)
                .await
                .unwrap();
        }
        let ids = outbox.session_ids().unwrap();
        outbox.prune_expired(1001, &mut OsRng).await.unwrap();
        assert!(ids.iter().all(|id| outbox.session_keys(id).is_ok()));
        f.taker.route = SecretKey::random(&mut OsRng);
        let request = f.request();
        assert!(outbox
            .enqueue(&request, &f.taker, 1001, &mut OsRng)
            .await
            .is_err());
        assert!(outbox
            .next_delivery(4600, &mut OsRng)
            .await
            .unwrap()
            .is_none());
        outbox.prune_expired(4600, &mut OsRng).await.unwrap();
        assert!(ids.iter().all(|id| outbox.session_keys(id).is_err()));
    });
}

#[cfg(unix)]
#[test]
fn unix_store_restarts_excludes_second_owner_and_ignores_uncommitted_residue() {
    futures::executor::block_on(async {
        use crate::basicswap::FileStore;
        use std::{fs, os::unix::fs::PermissionsExt};
        let f = Fixture::new();
        let directory = tempfile::tempdir().unwrap();
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
        let store = FileStore::open(directory.path()).unwrap();
        let mut outbox = Outbox::create(store, f.storage_key.clone(), f.scope, 1000, &mut OsRng)
            .await
            .unwrap();
        assert!(FileStore::open(directory.path()).is_err());
        let request = f.request();
        let id = outbox
            .enqueue(&request, &f.taker, 1000, &mut OsRng)
            .await
            .unwrap();
        let delivery = outbox
            .next_delivery(1000, &mut OsRng)
            .await
            .unwrap()
            .unwrap();
        drop(outbox);
        let checkpoint = directory.path().join("checkpoint");
        assert_eq!(
            fs::metadata(&checkpoint).unwrap().permissions().mode() & 0o777,
            0o600
        );
        // Simulate a crash after writing a candidate, before committing its rename.
        let residue = directory.path().join("pending");
        fs::copy(&checkpoint, &residue).unwrap();
        let store = FileStore::open(directory.path()).unwrap();
        let mut restored = Outbox::open(store, f.storage_key.clone(), f.scope)
            .await
            .unwrap();
        assert_eq!(restored.status(&id).unwrap().attempts, 1);
        assert!(restored
            .next_delivery(1000, &mut OsRng)
            .await
            .unwrap()
            .is_none());
        let retry = restored
            .next_delivery(1005, &mut OsRng)
            .await
            .unwrap()
            .unwrap();
        assert!(retry.bytes == delivery.bytes);
        assert!(!residue.exists());
        drop(restored);
        fs::set_permissions(&checkpoint, fs::Permissions::from_mode(0o644)).unwrap();
        let store = FileStore::open(directory.path()).unwrap();
        assert!(Outbox::open(store, f.storage_key.clone(), f.scope)
            .await
            .is_err());
        fs::remove_file(&checkpoint).unwrap();
        std::os::unix::fs::symlink(directory.path().join("lock"), &checkpoint).unwrap();
        let store = FileStore::open(directory.path()).unwrap();
        assert!(Outbox::open(store, f.storage_key.clone(), f.scope)
            .await
            .is_err());
    });
}

#[test]
fn a_new_event_cannot_reset_an_existing_route() {
    futures::executor::block_on(async {
        let f = Fixture::new();
        let mut outbox = f.create(MemoryStore::default()).await;
        let first = f.request();
        let id = outbox
            .enqueue(&first, &f.taker, 1000, &mut OsRng)
            .await
            .unwrap();
        outbox
            .next_delivery(1000, &mut OsRng)
            .await
            .unwrap()
            .unwrap();
        let another = f.request();
        assert!(another.event_id() != first.event_id());
        assert!(outbox
            .enqueue(&another, &f.taker, 1000, &mut OsRng)
            .await
            .is_err());
        assert_eq!(outbox.status(&id).unwrap().attempts, 1);
    });
}

#[test]
fn canceled_storage_futures_require_reload_before_another_delivery() {
    futures::executor::block_on(async {
        for after in [false, true] {
            let f = Fixture::new();
            let store = MemoryStore::default();
            let mut outbox = f.create(store.clone()).await;
            let request = f.request();
            let id = outbox
                .enqueue(&request, &f.taker, 1000, &mut OsRng)
                .await
                .unwrap();
            store.0.borrow_mut().suspend_before = !after;
            store.0.borrow_mut().suspend_after = after;
            let mut rng = OsRng;
            let mut delivery = Box::pin(outbox.next_delivery(1000, &mut rng));
            assert!(futures::poll!(&mut delivery).is_pending());
            drop(delivery);
            assert!(outbox.status(&id).is_err());
            assert!(outbox.next_delivery(1005, &mut OsRng).await.is_err());
            drop(outbox);
            store.0.borrow_mut().suspend_before = false;
            store.0.borrow_mut().suspend_after = false;
            let restored = f.reopen(store).await;
            assert_eq!(restored.status(&id).unwrap().attempts, u8::from(after));
        }
    });
}

#[test]
fn publications_do_not_enter_the_connection_outbox() {
    futures::executor::block_on(async {
        use crate::basicswap::{prepare_offer, OfferPublication};
        let fixture = Fixture::new();
        let store = MemoryStore::default();
        let mut outbox = fixture.create(store.clone()).await;
        let before = store.0.borrow().bytes.clone();
        let recipient = fixture.taker.messaging.public_key();
        let context = MessageContext {
            sender: &fixture.maker.messaging,
            event_signer: &fixture.maker.route,
            recipient: &recipient,
            address_prefix: 118,
            sent: 1000,
            ttl_seconds: 3600,
        };
        let mut terms = fixture.offer.terms.clone();
        terms.lock_value = 7200;
        let publication = OfferPublication {
            terms: &terms,
            fee_rate_from: 1000,
            fee_rate_to: 1000,
        };
        let mut draft = prepare_offer(&publication, &context, &mut OsRng).unwrap();
        while draft.advance_work(4096).unwrap() != WorkProgress::Ready {}
        let prepared = draft
            .finish(&fixture.maker.route, 1000, &mut OsRng)
            .unwrap();
        assert!(outbox
            .enqueue(&prepared, &fixture.maker, 1000, &mut OsRng)
            .await
            .is_err());
        assert_eq!(store.0.borrow().bytes, before);
    });
}

#[test]
fn legacy_and_shared_checkpoint_codecs_are_bidirectionally_compatible() {
    use chacha20poly1305::{
        aead::{Aead, KeyInit, Payload},
        XChaCha20Poly1305, XNonce,
    };
    use k256::elliptic_curve::rand_core::SeedableRng;
    use rand_chacha::ChaCha20Rng;
    futures::executor::block_on(async {
        let fixture = Fixture::new();
        let store = MemoryStore::default();
        let mut outbox = fixture.create(store).await;
        let prepared = fixture.request();
        outbox
            .enqueue(&prepared, &fixture.taker, 1000, &mut OsRng)
            .await
            .unwrap();
        // This deliberately retains the old codec independently of checkpoint.rs.
        let plaintext = Zeroizing::new(serde_json::to_vec(&outbox.state).unwrap());
        let mut seed = Zeroizing::new([0; 32]);
        OsRng.fill_bytes(seed.as_mut());
        let mut legacy_rng = ChaCha20Rng::from_seed(*seed);
        let mut modern_rng = ChaCha20Rng::from_seed(*seed);
        let mut nonce = [0; 24];
        legacy_rng.try_fill_bytes(&mut nonce).unwrap();
        let mut aad = b"smirk-basicswap-outbox-v1".to_vec();
        aad.extend_from_slice(&fixture.scope);
        let cipher = XChaCha20Poly1305::new((&*fixture.storage_key).into());
        let encrypted = cipher
            .encrypt(
                &XNonce::from(nonce),
                Payload {
                    msg: &plaintext,
                    aad: &aad,
                },
            )
            .unwrap();
        let mut legacy = nonce.to_vec();
        legacy.extend_from_slice(&encrypted);
        let modern = encode(
            &outbox.state,
            &fixture.storage_key,
            &fixture.scope,
            &mut modern_rng,
        )
        .unwrap();
        assert!(legacy == modern);
        let decoded = decode(&legacy, &fixture.storage_key, &fixture.scope).unwrap();
        let recovered = Zeroizing::new(serde_json::to_vec(&decoded).unwrap());
        assert!(recovered.as_slice() == plaintext.as_slice());
        let nonce: [u8; 24] = modern[..24].try_into().unwrap();
        let independently_decrypted = Zeroizing::new(
            cipher
                .decrypt(
                    &XNonce::from(nonce),
                    Payload {
                        msg: &modern[24..],
                        aad: &aad,
                    },
                )
                .unwrap(),
        );
        let old_state: State = serde_json::from_slice(&independently_decrypted).unwrap();
        let old_plaintext = Zeroizing::new(serde_json::to_vec(&old_state).unwrap());
        assert!(old_plaintext.as_slice() == plaintext.as_slice());
    });
}
