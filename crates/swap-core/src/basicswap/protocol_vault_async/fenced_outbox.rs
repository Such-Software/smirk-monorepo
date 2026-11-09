//! Fenced ownership for unchanged Outbox ciphertext. No authoring reopen.
use super::{owner_keys::OwnedStoreBinding, store::*};
use crate::basicswap::{outbox::CheckpointStore, Error, Result};
use std::{
    cell::{Cell, RefCell},
    future::Future,
    rc::Rc,
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Idle,
    Reserved,
    Revoked,
}
struct Shared<S: AsyncFencedStore> {
    store: S,
    namespace: Namespace,
    author: bool,
    grant: RefCell<Option<Rc<LeaseGrant>>>,
    sequence: Cell<u64>,
    phase: Cell<Phase>,
    last_error: Cell<Option<StoreError>>,
}
impl<S: AsyncFencedStore> Shared<S> {
    fn fail(&self, error: StoreError) -> Error {
        if self.last_error.get().is_none() {
            self.last_error.set(Some(error));
        }
        self.phase.set(Phase::Revoked);
        self.store.revoke();
        Error(match error {
            StoreError::Conflict => "owner storage conflict",
            StoreError::LeaseLost => "owner storage lease lost",
            StoreError::ConfirmedNotWritten(_, NotWritten::NotSubmitted) => {
                "owner storage not submitted"
            }
            StoreError::ConfirmedNotWritten(_, NotWritten::TerminalAbort) => {
                "owner storage terminal abort"
            }
            StoreError::OutcomeUnknown(_) => "owner storage outcome unknown",
        })
    }
    fn next(&self, committed: Option<OperationId>) -> Result<OperationId> {
        let n = self.sequence.get().checked_add(1).ok_or_else(|| {
            self.fail(committed.map_or(StoreError::LeaseLost, StoreError::OutcomeUnknown))
        })?;
        self.sequence.set(n);
        Ok(OperationId(n))
    }
    fn current(&self, committed: Option<OperationId>) -> Result<()> {
        let fail = |error| self.fail(committed.map_or(error, StoreError::OutcomeUnknown));
        if self.phase.get() != Phase::Reserved {
            return Err(fail(StoreError::LeaseLost));
        }
        if let Some(g) = self.grant.borrow().as_ref() {
            self.store.check_live(g).map_err(fail)?;
        }
        if self.phase.get() != Phase::Reserved {
            return Err(fail(StoreError::LeaseLost));
        }
        Ok(())
    }
}
impl<S: AsyncFencedStore> Drop for Shared<S> {
    fn drop(&mut self) {
        self.store.revoke();
    }
}
/// Clones share one nonclone platform grant and one monotonic sequence.
pub(super) struct FencedOutboxStore<S: AsyncFencedStore>(Rc<Shared<S>>);
impl<S: AsyncFencedStore> Clone for FencedOutboxStore<S> {
    fn clone(&self) -> Self {
        Self(Rc::clone(&self.0))
    }
}
struct Reservation<S: AsyncFencedStore> {
    shared: Rc<Shared<S>>,
    id: OperationId,
    polled: bool,
    acknowledged_write: bool,
    finished: bool,
}
impl<S: AsyncFencedStore> Reservation<S> {
    fn current(&self) -> Result<()> {
        self.shared
            .current(self.acknowledged_write.then_some(self.id))
    }
    fn start(&mut self) -> Result<()> {
        self.polled = true;
        self.current()
    }
    fn finish(&mut self) -> Result<()> {
        self.current()?;
        self.finished = true;
        self.shared.phase.set(Phase::Idle);
        Ok(())
    }
}
impl<S: AsyncFencedStore> Drop for Reservation<S> {
    fn drop(&mut self) {
        if self.finished {
            return;
        }
        if self.polled {
            self.shared.fail(StoreError::OutcomeUnknown(self.id));
        } else if self.shared.phase.get() == Phase::Reserved {
            self.shared.phase.set(Phase::Idle);
        }
    }
}
impl<S: AsyncFencedStore> FencedOutboxStore<S> {
    pub(super) fn new(store: S, binding: &OwnedStoreBinding) -> Self {
        Self(Rc::new(Shared {
            store,
            namespace: Namespace(binding.namespace()),
            author: binding.approval().is_some(),
            grant: RefCell::new(None),
            sequence: Cell::new(0),
            phase: Cell::new(Phase::Idle),
            last_error: Cell::new(None),
        }))
    }
    fn reserve(&self) -> Result<Reservation<S>> {
        if self.0.phase.get() != Phase::Idle {
            return Err(self.0.fail(StoreError::LeaseLost));
        }
        let id = self.0.next(None)?;
        self.0.phase.set(Phase::Reserved);
        Ok(Reservation {
            shared: Rc::clone(&self.0),
            id,
            polled: false,
            acknowledged_write: false,
            finished: false,
        })
    }
    #[cfg(feature = "basicswap-owned-follower")]
    pub(super) fn new_follower(store:S,binding:&super::requester_owner_keys::RequesterBinding)->Self {
        Self(Rc::new(Shared{store,namespace:Namespace(binding.namespace()),author:true,
            grant:RefCell::new(None),sequence:Cell::new(0),phase:Cell::new(Phase::Idle),last_error:Cell::new(None)}))
    }
    #[cfg(all(target_arch="wasm32",feature="browser-owned-reverse"))]
    pub(super) fn new_reverse_original(store:S,binding:&super::reverse_import::ContextBinding)->Self {
        Self(Rc::new(Shared{store,namespace:Namespace(binding.namespace()),author:true,
            grant:RefCell::new(None),sequence:Cell::new(0),phase:Cell::new(Phase::Idle),last_error:Cell::new(None)}))
    }
    #[cfg(any(feature = "basicswap-owned-messaging",feature = "basicswap-owned-follower"))]
    pub(super) fn check_authority(&self) -> Result<()> {
        if self.0.phase.get() == Phase::Revoked { return Err(self.0.fail(StoreError::LeaseLost)); }
        let grant = self.0.grant.borrow().clone().ok_or_else(|| self.0.fail(StoreError::LeaseLost))?;
        self.0.store.check_live(grant.as_ref()).map_err(|error| self.0.fail(error))?;
        if self.0.phase.get() == Phase::Revoked { return Err(self.0.fail(StoreError::LeaseLost)); }
        Ok(())
    }
    pub(super) fn revoke(&self) {
        self.0.phase.set(Phase::Revoked);
        self.0.store.revoke();
    }
    pub(super) fn failure(&self) -> Option<StoreError> {
        self.0.last_error.get()
    }
    pub(super) fn active(&self) -> bool {
        self.0.phase.get() != Phase::Revoked
    }
    pub(super) async fn close(&self) -> StoreResult<()> {
        self.revoke();
        self.0.store.quiesce_and_release().await
    }
}
impl<S: AsyncFencedStore> CheckpointStore for FencedOutboxStore<S> {
    fn load(&mut self) -> impl Future<Output = Result<Option<Vec<u8>>>> {
        // Reservation exists before the future. An unpolled drop consumes its ID,
        // but submits no storage work and cannot undo an external revocation.
        let reserved = self.reserve();
        let shared = Rc::clone(&self.0);
        async move {
            let mut r = reserved?;
            r.start()?;
            if !shared.author {
                let bytes = shared
                    .store
                    .open_observation(shared.namespace, r.id)
                    .await
                    .map_err(|e| shared.fail(e))?;
                if NextRecord::new(bytes.clone()).is_none() {
                    return Err(shared.fail(StoreError::OutcomeUnknown(r.id)));
                }
                r.finish()?;
                return Ok(Some(bytes));
            }
            let mut id = r.id;
            if shared.grant.borrow().is_none() {
                let grant = shared
                    .store
                    .acquire_create(shared.namespace, id)
                    .await
                    .map_err(|e| shared.fail(e))?;
                if grant.namespace() != shared.namespace {
                    return Err(shared.fail(StoreError::OutcomeUnknown(id)));
                }
                shared.grant.replace(Some(Rc::new(grant)));
                shared.current(None)?;
                id = shared.next(None)?;
                r.id = id;
            }
            let grant = shared
                .grant
                .borrow()
                .clone()
                .ok_or_else(|| shared.fail(StoreError::LeaseLost))?;
            let g = grant.as_ref();
            let result = shared
                .store
                .load_under_grant(g, id)
                .await
                .map_err(|e| shared.fail(e))?;
            if result.as_ref().is_some_and(|b| {
                !(40..=crate::basicswap::checkpoint::MAX_CHECKPOINT_BYTES).contains(&b.len())
            }) {
                return Err(shared.fail(StoreError::OutcomeUnknown(id)));
            }
            r.finish()?;
            Ok(result)
        }
    }
    fn replace(
        &mut self,
        expected: Option<[u8; 32]>,
        ciphertext: &[u8],
    ) -> impl Future<Output = Result<()>> {
        let reserved = self.reserve();
        let shared = Rc::clone(&self.0);
        // Own the bounded record before returning; no borrowed input crosses await.
        let next = if (40..=crate::basicswap::checkpoint::MAX_CHECKPOINT_BYTES)
            .contains(&ciphertext.len())
        {
            NextRecord::new(ciphertext.to_vec())
        } else {
            None
        };
        async move {
            let mut r = reserved?;
            r.start()?;
            if !shared.author {
                return Err(shared.fail(StoreError::ConfirmedNotWritten(
                    r.id,
                    NotWritten::NotSubmitted,
                )));
            }
            let next = next.ok_or_else(|| {
                shared.fail(StoreError::ConfirmedNotWritten(
                    r.id,
                    NotWritten::NotSubmitted,
                ))
            })?;
            let digest = next.digest();
            let expected_bytes = next.bytes().to_vec();
            let grant = shared
                .grant
                .borrow()
                .clone()
                .ok_or_else(|| shared.fail(StoreError::LeaseLost))?;
            let g = grant.as_ref();
            let ack = shared
                .store
                .compare_replace(g, r.id, expected, next)
                .await
                .map_err(|e| shared.fail(e))?;
            // A successful CAS reply may describe committed bytes. Later failures
            // cannot classify the complete journal operation as not written.
            r.acknowledged_write = true;
            r.current()?;
            if !ack.matches(g, r.id, digest) {
                return Err(shared.fail(StoreError::OutcomeUnknown(r.id)));
            }
            let id = shared.next(Some(r.id))?;
            r.id = id;
            let actual = shared
                .store
                .readback_under_grant(g, id)
                .await
                .map_err(|_| shared.fail(StoreError::OutcomeUnknown(id)))?;
            if actual != expected_bytes {
                return Err(shared.fail(StoreError::OutcomeUnknown(id)));
            }
            r.finish()?;
            Ok(())
        }
    }
}
