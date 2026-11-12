use super::{fenced_outbox::FencedOutboxStore, owner_keys::*, store::*};
use crate::basicswap::{
    outbox::{
        owned_offer::{OwnerContext, OwnerObservation},
        CheckpointStore, Outbox,
    },
    Result,
};
use futures::{executor::block_on, task::noop_waker};
use rand_core::OsRng;
use std::{
    cell::{Cell, RefCell},
    future::Future,
    pin::Pin,
    rc::Rc,
    task::{Context, Poll},
};
use zeroize::Zeroizing;

pub(super) fn claim_json(mode: &str, descriptor: Option<&str>) -> String {
    let proposal = serde_json::json!({"protocol_version":"7","coin_from":"3","coin_to":"9","amount_from":"101000","amount_to":"50000000000","min_bid_amount":"101000","time_valid":"3600","lock_type":"2","lock_value":"7680","swap_type":"5","message_nets":"nostr","fee_from":"5000","fee_to":"10000000000","deadline":"10000"});
    serde_json::json!({"mode":mode,"walletScope32":hex::encode([1;32]),"approvalId32":hex::encode([2;32]),"backendIdentity32":hex::encode([3;32]),"session32":hex::encode([4;32]),"generation":"1","deadline":"10000","proposal":if mode=="create"{Some(proposal)}else{None},"descriptor":descriptor}).to_string()
}
fn binding() -> OwnedStoreBinding {
    OwnedStoreBinding::from_test_claim(&claim_json("create", None)).unwrap()
}
#[test]
fn public_maker_creation_requires_current_protocol() {
    for mode in ["create", "create-trade"] {
        let mut claim: serde_json::Value = serde_json::from_str(&claim_json("create", None)).unwrap();
        claim["mode"] = mode.into();
        let legacy = claim.to_string();
        assert!(OwnedStoreBinding::from_test_claim(&legacy).is_ok());
        assert!(OwnedStoreBinding::parse_public_claim(&legacy).is_err());
        claim["proposal"]["protocol_version"] = "8".into();
        assert!(OwnedStoreBinding::parse_public_claim(&claim.to_string()).is_ok());
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Fault {
    None,
    ForeignAcquire,
    OldAck,
    WrongDigest,
    Readback,
    Abort,
    Unknown,
    Pending,
    PendingLoad,
    PendingReadback,
    RevokeAfterAck,
    ReadbackNotSubmitted,
    ReadbackAbort,
    ReadbackLeaseLost,
    RevokeAfterReadback,
}
struct Backend {
    record: Option<Vec<u8>>,
    fence: Option<[u8; 32]>,
    namespace: Option<Namespace>,
    revoked: bool,
    calls: usize,
    writes: usize,
    fault: Fault,
    queued: bool,
    release: bool,
    submitted: Option<OperationId>,
}
#[derive(Clone)]
struct Store(Rc<RefCell<Backend>>);
impl Store {
    fn new() -> Self {
        Self(Rc::new(RefCell::new(Backend {
            record: None,
            fence: None,
            namespace: None,
            revoked: false,
            calls: 0,
            writes: 0,
            fault: Fault::None,
            queued: false,
            release: false,
            submitted: None,
        })))
    }
}
impl AsyncFencedStore for Store {
    async fn acquire_create(
        &self,
        namespace: Namespace,
        _id: OperationId,
    ) -> StoreResult<LeaseGrant> {
        let mut b = self.0.borrow_mut();
        b.calls += 1;
        if b.fence.is_some() || b.record.is_some() {
            return Err(StoreError::Conflict);
        }
        let ns = if b.fault == Fault::ForeignAcquire {
            Namespace([99; 32])
        } else {
            namespace
        };
        let grant = LeaseGrant::issue(ns, &mut OsRng).unwrap();
        b.namespace = Some(namespace);
        b.fence = Some(grant.fence());
        Ok(grant)
    }
    async fn open_observation(
        &self,
        namespace: Namespace,
        _id: OperationId,
    ) -> StoreResult<Vec<u8>> {
        let mut b = self.0.borrow_mut();
        b.calls += 1;
        if b.namespace != Some(namespace) {
            return Err(StoreError::Conflict);
        }
        b.record.clone().ok_or(StoreError::Conflict)
    }
    async fn load_under_grant(
        &self,
        g: &LeaseGrant,
        id: OperationId,
    ) -> StoreResult<Option<Vec<u8>>> {
        self.check_live(g)?;
        if self.0.borrow().fault == Fault::PendingLoad {
            self.0.borrow_mut().submitted = Some(id);
            futures::future::pending::<()>().await;
        }
        self.0.borrow_mut().calls += 1;
        Ok(self.0.borrow().record.clone())
    }
    async fn compare_replace(
        &self,
        g: &LeaseGrant,
        id: OperationId,
        expected: Option<[u8; 32]>,
        next: NextRecord,
    ) -> StoreResult<CommitAck> {
        self.check_live(g)?;
        {
            let mut b = self.0.borrow_mut();
            b.calls += 1;
            if b.record.as_deref().map(digest) != expected {
                return Err(StoreError::Conflict);
            }
            if b.fault == Fault::Abort {
                return Err(StoreError::ConfirmedNotWritten(
                    id,
                    NotWritten::TerminalAbort,
                ));
            }
            if b.fault == Fault::Pending {
                b.queued = true;
            }
        }
        if self.0.borrow().queued {
            futures::future::pending::<()>().await;
        }
        let mut b = self.0.borrow_mut();
        b.writes += 1;
        b.submitted = Some(id);
        b.record = Some(next.bytes().to_vec());
        if b.fault == Fault::Unknown {
            return Err(StoreError::OutcomeUnknown(id));
        }
        let op = if b.fault == Fault::OldAck {
            OperationId(id.0 - 1)
        } else {
            id
        };
        let hash = if b.fault == Fault::WrongDigest {
            [99; 32]
        } else {
            next.digest()
        };
        if b.fault == Fault::RevokeAfterAck {
            b.revoked = true;
        }
        Ok(CommitAck::completed(g, op, hash))
    }
    async fn readback_under_grant(&self, g: &LeaseGrant, id: OperationId) -> StoreResult<Vec<u8>> {
        self.check_live(g)?;
        if self.0.borrow().fault == Fault::PendingReadback {
            self.0.borrow_mut().submitted = Some(id);
            futures::future::pending::<()>().await;
        }
        let mut b = self.0.borrow_mut();
        b.calls += 1;
        b.submitted = Some(id);
        match b.fault {
            Fault::ReadbackNotSubmitted => {
                return Err(StoreError::ConfirmedNotWritten(
                    id,
                    NotWritten::NotSubmitted,
                ))
            }
            Fault::ReadbackAbort => {
                return Err(StoreError::ConfirmedNotWritten(
                    id,
                    NotWritten::TerminalAbort,
                ))
            }
            Fault::ReadbackLeaseLost => return Err(StoreError::LeaseLost),
            Fault::RevokeAfterReadback => b.revoked = true,
            _ => {}
        }
        let mut raw = b.record.clone().ok_or(StoreError::Conflict)?;
        if b.fault == Fault::Readback {
            raw[0] ^= 1;
        }
        Ok(raw)
    }
    fn check_live(&self, g: &LeaseGrant) -> StoreResult<()> {
        let b = self.0.borrow();
        if b.revoked || b.fence != Some(g.fence()) || b.namespace != Some(g.namespace()) {
            Err(StoreError::LeaseLost)
        } else {
            Ok(())
        }
    }
    fn revoke(&self) {
        self.0.borrow_mut().revoked = true;
    }
    async fn quiesce_and_release(&self) -> StoreResult<()> {
        let mut b = self.0.borrow_mut();
        if b.queued {
            return Err(StoreError::OutcomeUnknown(OperationId(0)));
        }
        b.release = true;
        Ok(())
    }
}
struct Live {
    scope: [u8; 32],
    approval: [u8; 32],
    now: Cell<u64>,
    active: Cell<bool>,
}
impl OwnerContext for Live {
    fn observe(&self) -> Result<OwnerObservation> {
        Ok(OwnerObservation {
            scope: self.scope,
            approval: self.approval,
            generation: 1,
            now: self.now.get(),
            active: self.active.get(),
        })
    }
}

#[test]
fn rfc5869_extract_expand_and_purpose_separation() {
    let key = hkdf(
        &[0x0b; 22],
        &hex::decode("000102030405060708090a0b0c").unwrap(),
        &hex::decode("f0f1f2f3f4f5f6f7f8f9").unwrap(),
    );
    assert_eq!(
        hex::encode(&key[..]),
        "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf"
    );
    assert_ne!(
        *hkdf(&[7; 32], &[1; 32], b"outbox\0"),
        *hkdf(&[7; 32], &[1; 32], b"protocol\0")
    );
}
#[test]
fn descriptor_is_recomputed_and_never_an_authoring_binding() {
    let b = binding();
    let raw = b.descriptor().json().unwrap();
    let observer =
        OwnedStoreBinding::from_test_claim(&claim_json("observe", Some(raw.as_str()))).unwrap();
    assert!(observer.approval().is_none());
    assert_eq!(observer.namespace(), b.namespace());
    for (key, value) in [
        ("network", serde_json::json!("regtest")),
        ("approvalID32", serde_json::json!(hex::encode([9; 32]))),
        ("schema", serde_json::json!(2)),
        ("destination", serde_json::json!("unbound")),
    ] {
        let mut d: serde_json::Value = serde_json::from_str(&raw).unwrap();
        d[key] = value;
        assert!(Descriptor::parse(&d.to_string(), [1; 32]).is_err());
    }
    assert!(Descriptor::parse(&raw, [9; 32]).is_err());
    let mut c: serde_json::Value = serde_json::from_str(&claim_json("create", None)).unwrap();
    c["proposal"]["destination"] = serde_json::json!("unbound");
    assert!(OwnedStoreBinding::from_test_claim(&c.to_string()).is_err());
}
#[test]
fn actual_owned_codec_create_and_observation_keep_empty_delivery_state() {
    let b = binding();
    let backend = Store::new();
    let adapter = FencedOutboxStore::new(backend.clone(), &b);
    let live = Live {
        scope: b.namespace(),
        approval: b.descriptor().approval(),
        now: Cell::new(100),
        active: Cell::new(true),
    };
    let owner = block_on(Outbox::create_owned(
        adapter.clone(),
        Zeroizing::new([7; 32]),
        b.namespace(),
        b.approval().unwrap().clone(),
        &live,
        &mut OsRng,
    ))
    .unwrap();
    let bytes = backend.0.borrow().record.clone().unwrap();
    assert!(bytes.len() > 40);
    assert_eq!(backend.0.borrow().writes, 1);
    drop(owner);
    block_on(adapter.close()).unwrap();
    let o = OwnedStoreBinding::from_test_claim(&claim_json(
        "observe",
        Some(b.descriptor().json().unwrap().as_str()),
    ))
    .unwrap();
    let observed = block_on(Outbox::observe_owned(
        FencedOutboxStore::new(backend.clone(), &o),
        &[7; 32],
        &o.namespace(),
    ))
    .unwrap();
    assert!(observed.offer.is_none() && observed.ack.is_none());
    assert_eq!(observed.scope, b.namespace());
    assert_eq!(observed.approval, b.descriptor().approval());
    assert!(block_on(Outbox::observe_owned(
        FencedOutboxStore::new(backend.clone(), &o),
        &[8; 32],
        &o.namespace()
    ))
    .is_err());
    assert_eq!(backend.0.borrow().record.as_ref(), Some(&bytes));
}
#[test]
fn unpolled_reservation_is_inert_but_cannot_revive_a_revoked_owner() {
    let b = binding();
    let store = Store::new();
    let mut adapter = FencedOutboxStore::new(store.clone(), &b);
    drop(adapter.load());
    assert_eq!(store.0.borrow().calls, 0);
    assert!(adapter.active());
    let mut other = adapter.clone();
    let future = other.load();
    adapter.revoke();
    drop(future);
    assert!(!adapter.active());
    assert_eq!(store.0.borrow().calls, 0);
}
#[test]
fn foreign_grant_and_success_receipt_corruptions_poison_without_retry() {
    for fault in [
        Fault::ForeignAcquire,
        Fault::OldAck,
        Fault::WrongDigest,
        Fault::Readback,
    ] {
        let b = binding();
        let store = Store::new();
        let mut adapter = FencedOutboxStore::new(store.clone(), &b);
        store.0.borrow_mut().fault = fault;
        let result = block_on(async {
            adapter.load().await?;
            adapter.replace(None, &[7; 40]).await
        });
        assert!(result.is_err());
        assert!(!adapter.active());
        assert!(adapter.failure().is_some());
        let calls = store.0.borrow().calls;
        assert!(block_on(adapter.load()).is_err());
        assert_eq!(store.0.borrow().calls, calls);
    }
}
#[test]
fn abort_and_unknown_commit_remain_distinct() {
    for fault in [Fault::Abort, Fault::Unknown] {
        let b = binding();
        let store = Store::new();
        let mut adapter = FencedOutboxStore::new(store.clone(), &b);
        block_on(adapter.load()).unwrap();
        store.0.borrow_mut().fault = fault;
        assert!(block_on(adapter.replace(None, &[7; 40])).is_err());
        match fault {
            Fault::Abort => {
                assert!(matches!(
                    adapter.failure(),
                    Some(StoreError::ConfirmedNotWritten(
                        _,
                        NotWritten::TerminalAbort
                    ))
                ));
                assert!(store.0.borrow().record.is_none());
            }
            _ => {
                assert!(matches!(
                    adapter.failure(),
                    Some(StoreError::OutcomeUnknown(_))
                ));
                assert!(store.0.borrow().record.is_some());
            }
        }
    }
}
#[test]
fn polled_drop_revokes_but_queued_work_controls_terminal_release() {
    let b = binding();
    let store = Store::new();
    let mut adapter = FencedOutboxStore::new(store.clone(), &b);
    block_on(adapter.load()).unwrap();
    store.0.borrow_mut().fault = Fault::Pending;
    let mut future = Box::pin(adapter.replace(None, &[7; 40]));
    let w = noop_waker();
    let mut cx = Context::from_waker(&w);
    assert!(matches!(Pin::new(&mut future).poll(&mut cx), Poll::Pending));
    drop(future);
    assert!(!adapter.active());
    assert!(store.0.borrow().queued);
    assert!(block_on(adapter.close()).is_err());
    assert!(!store.0.borrow().release);
    store.0.borrow_mut().queued = false;
    block_on(adapter.close()).unwrap();
    assert!(store.0.borrow().release);
}

#[test]
fn cancellation_identifies_the_current_second_storage_operation() {
    for fault in [Fault::PendingLoad, Fault::PendingReadback] {
        let b = binding();
        let store = Store::new();
        let mut adapter = FencedOutboxStore::new(store.clone(), &b);
        if fault == Fault::PendingReadback {
            block_on(adapter.load()).unwrap();
        }
        store.0.borrow_mut().fault = fault;
        let w = noop_waker();
        let mut cx = Context::from_waker(&w);
        if fault == Fault::PendingLoad {
            let mut f = Box::pin(adapter.load());
            assert!(f.as_mut().poll(&mut cx).is_pending());
            drop(f);
        } else {
            let mut f = Box::pin(adapter.replace(None, &[7; 40]));
            assert!(f.as_mut().poll(&mut cx).is_pending());
            drop(f);
        }
        assert_eq!(
            adapter.failure(),
            Some(StoreError::OutcomeUnknown(
                store.0.borrow().submitted.unwrap()
            ))
        );
        assert!(!adapter.active());
    }
}

#[test]
fn committed_cas_keeps_later_failures_unknown_for_the_current_operation() {
    for fault in [
        Fault::RevokeAfterAck,
        Fault::ReadbackNotSubmitted,
        Fault::ReadbackAbort,
        Fault::ReadbackLeaseLost,
        Fault::RevokeAfterReadback,
    ] {
        let b = binding();
        let store = Store::new();
        let mut adapter = FencedOutboxStore::new(store.clone(), &b);
        block_on(adapter.load()).unwrap();
        store.0.borrow_mut().fault = fault;
        let committed = [7; 40];
        assert!(block_on(adapter.replace(None, &committed)).is_err());
        let operation = store.0.borrow().submitted.unwrap();
        assert_eq!(
            adapter.failure(),
            Some(StoreError::OutcomeUnknown(operation))
        );
        assert!(!adapter.active());
        assert_eq!(
            store.0.borrow().record.as_deref(),
            Some(committed.as_slice())
        );
        let calls = store.0.borrow().calls;
        assert!(block_on(adapter.replace(Some(digest(&committed)), &[8; 40])).is_err());
        assert_eq!(store.0.borrow().calls, calls);
        assert_eq!(
            adapter.failure(),
            Some(StoreError::OutcomeUnknown(operation))
        );
        block_on(adapter.close()).unwrap();
        assert!(store.0.borrow().release);
        assert_eq!(
            store.0.borrow().record.as_deref(),
            Some(committed.as_slice())
        );
    }
}
