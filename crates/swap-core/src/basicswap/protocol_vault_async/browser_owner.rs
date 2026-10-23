//! Fixed one-use foreground owner import. Initialized journal only, no delivery.
use super::{
    browser_store::{BrowserFencedStore, BrowserLiveContext},
    fenced_outbox::FencedOutboxStore,
    owner_keys::OwnedStoreBinding,
    store::StoreError,
    LiveContext,
};
use crate::basicswap::{
    outbox::{
        owned_offer::{OwnerContext, OwnerObservation},
        Outbox,
    },
    Error, Result,
};
use futures::future::{AbortHandle, Abortable};
use js_sys::{BigInt, Promise, Reflect, Uint8Array};
use rand_core::{OsRng, RngCore};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};
use wasm_bindgen::{prelude::*, JsCast};
use wasm_bindgen_futures::future_to_promise;
use zeroize::Zeroizing;

#[wasm_bindgen(raw_module = "@smirk/internal/protocol-owner")]
extern "C" {
    #[wasm_bindgen(catch,js_name=claimOwner)]
    fn claim_owner(capability: &JsValue) -> std::result::Result<JsValue, JsValue>;
    #[cfg(feature = "browser-owned-messaging")]
    #[wasm_bindgen(catch,js_name=claimMessagingPreparation)]
    fn claim_preparation(capability: &JsValue) -> std::result::Result<JsValue, JsValue>;
}
type Store = FencedOutboxStore<BrowserFencedStore>;
/// Nonforgeable outside this fixed import module; consumed by owner binding.
pub(super) struct ImportedOwnerClaim {
    text: String,
}
impl ImportedOwnerClaim {
    pub(super) fn into_text(self) -> String {
        self.text
    }
}
struct Transfer(Uint8Array);
impl Drop for Transfer {
    fn drop(&mut self) {
        self.0.fill(0, 0, self.0.length());
    }
}
fn scoped_root(value: JsValue) -> std::result::Result<Zeroizing<[u8; 32]>, JsValue> {
    let transfer = Transfer(
        value
            .dyn_into::<Uint8Array>()
            .map_err(|_| refused("scoped import", None))?,
    );
    if transfer.0.length() != 32 {
        return Err(refused("scoped import bounds", None));
    }
    let mut key = Zeroizing::new([0u8; 32]);
    transfer.0.copy_to(key.as_mut());
    Ok(key)
}
#[cfg(feature = "browser-protocol-owner-fixtures")]
pub(super) fn transfer_checks() -> bool {
    for size in [31, 32, 33] {
        let input = Uint8Array::new_with_length(size);
        input.fill(7, 0, size);
        let result = scoped_root(input.clone().into());
        if result.is_ok() != (size == 32) || input.to_vec().iter().any(|b| *b != 0) {
            return false;
        }
    }
    true
}
fn js(value: &serde_json::Value) -> JsValue {
    js_sys::JSON::parse(&value.to_string()).expect("bounded public result")
}
fn refused(cause: &'static str, storage: Option<StoreError>) -> JsValue {
    let (kind, operation, not_written) = match storage {
        Some(StoreError::Conflict) => ("Conflict", 0, None),
        Some(StoreError::LeaseLost) => ("LeaseLost", 0, None),
        Some(StoreError::OutcomeUnknown(id)) => ("OutcomeUnknown", id.0, None),
        Some(StoreError::ConfirmedNotWritten(id, why)) => (
            "ConfirmedNotWritten",
            id.0,
            Some(match why {
                super::store::NotWritten::NotSubmitted => "NotSubmitted",
                super::store::NotWritten::TerminalAbort => "TerminalAbort",
            }),
        ),
        None => ("Refused", 0, None),
    };
    let v = js(&serde_json::json!({"schema":1,"kind":kind,"cause":cause,"notWritten":not_written}));
    let _ = Reflect::set(&v, &"operation".into(), &BigInt::from(operation).into());
    v
}
fn field(value: &JsValue, key: &str) -> std::result::Result<JsValue, JsValue> {
    Reflect::get(value, &key.into()).map_err(|_| refused("claim", None))
}
struct Lifetime {
    binding: OwnedStoreBinding,
    store: Store,
    live: BrowserLiveContext,
    closed: Cell<bool>,
    deadline: Cell<u64>,
    #[cfg(feature = "browser-owned-messaging")]
    initialized: Cell<bool>,
}
struct Control {
    lifetime: Rc<Lifetime>,
    protector: RefCell<Option<Zeroizing<[u8; 32]>>>,
    journal: RefCell<Option<Outbox<Store>>>,
    started: Cell<bool>,
    abort: RefCell<Option<AbortHandle>>,
    #[cfg(feature = "browser-owned-messaging")]
    messaging: RefCell<Option<Rc<super::owned_messaging::Bridge<Store, Lifetime, OsRng>>>>,
}
impl std::ops::Deref for Control {
    type Target = Lifetime;
    fn deref(&self) -> &Lifetime {
        &self.lifetime
    }
}
impl OwnerContext for Lifetime {
    fn observe(&self) -> Result<OwnerObservation> {
        if self.closed.get() || !self.store.active() {
            self.closed.set(true);
            self.store.revoke();
            return Err(Error("owner revoked"));
        }
        #[cfg(feature = "browser-owned-messaging")]
        if self.initialized.get() {
            self.store.check_authority().map_err(|_| {
                self.closed.set(true);
                Error("owner live context refused")
            })?;
        }
        let v = self.live.observe().map_err(|_| {
            self.closed.set(true);
            self.store.revoke();
            Error("owner live context refused")
        })?;
        if v.session != self.binding.session()
            || v.generation != self.binding.generation()
            || v.now >= self.deadline.get()
            || self.closed.get()
            || !self.store.active()
        {
            self.closed.set(true);
            self.store.revoke();
            return Err(Error("owner live context differs"));
        }
        Ok(OwnerObservation {
            scope: self.binding.namespace(),
            approval: self.binding.descriptor().approval(),
            generation: v.generation,
            now: v.now,
            active: true,
        })
    }
}
impl OwnerContext for Control {
    fn observe(&self) -> Result<OwnerObservation> {
        self.lifetime.observe()
    }
}
#[cfg(feature = "browser-owned-messaging")]
impl super::owned_messaging::MessagingContext for Lifetime {
    fn revoke(&self) {
        self.closed.set(true);
        self.store.revoke();
    }
    fn deadline(&self) -> u64 {
        self.deadline.get()
    }
}
impl Control {
    fn stop(&self) {
        self.closed.set(true);
        self.store.revoke();
        if let Some(h) = self.abort.borrow_mut().take() {
            h.abort();
        }
        self.protector.borrow_mut().take();
        self.journal.borrow_mut().take();
        #[cfg(feature = "browser-owned-messaging")]
        if let Some(owner) = self.messaging.borrow_mut().take() {
            owner.close();
        }
    }
    fn run(self: &Rc<Self>, create: bool) -> Promise {
        if self.started.replace(true)
            || self.closed.get()
            || create != self.binding.approval().is_some()
        {
            self.stop();
            return Promise::reject(&refused("operation", self.store.failure()));
        }
        let (handle, registration) = AbortHandle::new_pair();
        self.abort.replace(Some(handle));
        let c = Rc::clone(self);
        future_to_promise(async move {
            let result=Abortable::new(async {
                c.observe()?;
                let key=c.protector.borrow_mut().take().ok_or(Error("owner import already consumed"))?;
                let result=if create {
                    // Availability is checked before acquiring a grant. The actual
                    // unchanged encoder draws a new nonce and can still fail later.
                    let mut probe=Zeroizing::new([0u8;24]);OsRng.try_fill_bytes(probe.as_mut()).map_err(|_|Error("owner entropy unavailable"))?;
                    c.observe()?;
                    let approval=c.binding.approval().ok_or(Error("owner create unavailable"))?.clone();
                    let journal=Outbox::create_owned(c.store.clone(),key,c.binding.namespace(),approval,c.as_ref(),&mut OsRng).await?;
                    c.observe()?;c.journal.replace(Some(journal));
                    #[cfg(feature = "browser-owned-messaging")]
                    c.lifetime.initialized.set(true);
                    serde_json::json!({"schema":1,"tag":"initialized","descriptor":c.binding.descriptor(),"offer":null,"ack":null,"fundingReady":false})
                }else{
                    let observation=Outbox::observe_owned(c.store.clone(),&key,&c.binding.namespace()).await?;
                    c.observe()?;
                    if observation.scope!=c.binding.namespace() || observation.approval!=c.binding.descriptor().approval(){return Err(Error("owner observation differs"));}
                    serde_json::json!({"schema":1,"tag":"observed","descriptor":c.binding.descriptor(),"offer":observation.offer.map(hex::encode),"ack":observation.ack.map(hex::encode),"fundingReady":false})
                };
                c.observe()?;Ok::<_,Error>(js(&result))
            },registration).await;
            c.abort.borrow_mut().take();
            match result {
                Ok(Ok(v)) if c.observe().is_ok() => Ok(v),
                Ok(Err(e)) => {
                    c.stop();
                    Err(refused(e.0, c.store.failure()))
                }
                _ => {
                    c.stop();
                    Err(refused("owner canceled or changed", c.store.failure()))
                }
            }
        })
    }
}
/// Only the fixed controller can mint the opaque capability consumed here.
#[wasm_bindgen]
pub struct PlatformOwnedJournal {
    control: Rc<Control>,
}
#[wasm_bindgen]
impl PlatformOwnedJournal {
    #[wasm_bindgen(constructor)]
    pub fn new(capability: &JsValue) -> std::result::Result<Self, JsValue> {
        let input = claim_owner(capability).map_err(|_| refused("approval capability", None))?;
        // The only secret crossing this import is R32. Wipe its JS transfer copy
        // immediately after the bounded Rust copy, before parsing public metadata.
        let key = scoped_root(field(&input, "root")?)?;
        let parsed = (|| {
            let keys = Reflect::own_keys(&input).map_err(|_| refused("claim", None))?;
            if keys.length() != 4
                || ["schema", "claim", "host", "root"]
                    .iter()
                    .any(|name| !keys.iter().any(|v| v.as_string().as_deref() == Some(name)))
            {
                return Err(refused("claim schema", None));
            }
            if field(&input, "schema")?.as_f64() != Some(1.0) || key.iter().all(|b| *b == 0) {
                return Err(refused("claim identity", None));
            }
            let text = field(&input, "claim")?
                .as_string()
                .ok_or_else(|| refused("claim encoding", None))?;
            let binding = OwnedStoreBinding::from_import(ImportedOwnerClaim { text })
                .map_err(|e| refused(e.0, None))?;
            let store = BrowserFencedStore::claim_outbox(field(&input, "host")?, &binding)
                .map_err(|e| refused("host binding", Some(e)))?;
            let live = store.context();
            let protector = binding.protector(&key);
            let deadline = binding.deadline();
            let lifetime = Rc::new(Lifetime {
                store: Store::new(store, &binding),
                binding,
                live,
                closed: Cell::new(false),
                deadline: Cell::new(deadline),
                #[cfg(feature = "browser-owned-messaging")]
                initialized: Cell::new(false),
            });
            let c = Rc::new(Control {
                lifetime,
                protector: RefCell::new(Some(protector)),
                journal: RefCell::new(None),
                started: Cell::new(false),
                abort: RefCell::new(None),
                #[cfg(feature = "browser-owned-messaging")]
                messaging: RefCell::new(None),
            });
            c.observe().map_err(|e| {
                c.stop();
                refused(e.0, None)
            })?;
            Ok(Self { control: c })
        })();
        parsed
    }
    pub fn initialize(&self) -> Promise {
        self.control.run(true)
    }
    pub fn observe(&self) -> Promise {
        self.control.run(false)
    }
    #[cfg(feature = "browser-owned-messaging")]
    #[wasm_bindgen(js_name = prepareOfferOnce)]
    pub fn prepare_offer_once(&self, capability: &JsValue) -> Promise {
        self.control.prepare_messaging(capability)
    }
    #[cfg(feature = "browser-owned-messaging")]
    #[wasm_bindgen(js_name = answerConnectOnce)]
    pub fn answer_connect_once(&self, input: &JsValue) -> Promise {
        let c = &self.control;
        if c.abort.borrow().is_some() {
            return Promise::reject(&refused("messaging busy", None));
        }
        if c.observe().is_err() {
            c.stop();
            return Promise::reject(&refused("owner revoked", c.store.failure()));
        }
        let Some(owner) = c.messaging.borrow().clone() else {
            return Promise::reject(&refused("messaging phase", None));
        };
        let bytes = match input.dyn_ref::<Uint8Array>() {
            Some(v) if v.length() as usize <= crate::basicswap::MAX_EVENT_BYTES => v.to_vec(),
            _ => Vec::new(),
        };
        let work = owner.answer(bytes);
        c.run_messaging(work)
    }
    pub fn close(&self) -> Promise {
        self.control.stop();
        let c = Rc::clone(&self.control);
        future_to_promise(async move {
            c.store
                .close()
                .await
                .map_err(|e| refused("terminal cleanup", Some(e)))?;
            Ok(js(
                &serde_json::json!({"schema":1,"tag":"closed","fundingReady":false}),
            ))
        })
    }
}
impl Drop for PlatformOwnedJournal {
    fn drop(&mut self) {
        self.control.stop();
    }
}

#[cfg(feature = "browser-owned-messaging")]
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Preparation {
    schema: u8,
    purpose: String,
    session: String,
    generation: String,
    descriptor: String,
    approval: String,
    recipient: String,
    deadline: String,
}
#[cfg(feature = "browser-owned-messaging")]
impl Control {
    fn prepare_messaging(self: &Rc<Self>, capability: &JsValue) -> Promise {
        if self.abort.borrow().is_some() {
            return Promise::reject(&refused("messaging busy", None));
        }
        let prepared = (|| {
            self.observe()?;
            if self.messaging.borrow().is_some() || self.journal.borrow().is_none() {
                return Err(Error("messaging phase"));
            }
            let value = claim_preparation(capability).map_err(|_| Error("messaging capability"))?;
            let text = value.as_string().ok_or(Error("messaging capability"))?;
            if text.len() > 4096 {
                return Err(Error("messaging capability"));
            }
            let p: Preparation =
                serde_json::from_str(&text).map_err(|_| Error("messaging capability"))?;
            let deadline = p
                .deadline
                .parse::<u64>()
                .map_err(|_| Error("messaging capability"))?;
            let approval = self
                .binding
                .approval()
                .ok_or(Error("messaging phase"))?
                .clone();
            if p.schema != 1
                || p.purpose != "prepare_offer_and_ack"
                || p.session != hex::encode(self.binding.session())
                || p.generation != self.binding.generation().to_string()
                || p.descriptor != self.binding.descriptor().json()?
                || p.approval != hex::encode(approval.commitment())
                || deadline.to_string() != p.deadline
                || deadline > self.deadline.get()
                || deadline <= self.observe()?.now
                || p.recipient.len() != 66
                || !p
                    .recipient
                    .bytes()
                    .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
            {
                return Err(Error("messaging capability"));
            }
            let bytes = hex::decode(&p.recipient).map_err(|_| Error("messaging recipient"))?;
            if !matches!(bytes.first(), Some(2 | 3)) {
                return Err(Error("messaging recipient"));
            }
            let recipient = k256::PublicKey::from_sec1_bytes(&bytes)
                .map_err(|_| Error("messaging recipient"))?;
            self.deadline.set(deadline);
            self.observe()?;
            let journal = self
                .journal
                .borrow_mut()
                .take()
                .ok_or(Error("messaging phase"))?;
            let bridge = super::owned_messaging::Bridge::new(
                journal,
                approval,
                Rc::clone(&self.lifetime),
                OsRng,
            );
            let work = bridge.prepare(recipient);
            self.messaging.replace(Some(bridge));
            Ok(work)
        })();
        match prepared {
            Ok(work) => self.run_messaging(work),
            Err(error) => {
                self.stop();
                Promise::reject(&refused(error.0, self.store.failure()))
            }
        }
    }
    fn run_messaging(
        self: &Rc<Self>,
        work: std::pin::Pin<
            Box<
                dyn std::future::Future<
                    Output = std::result::Result<
                        super::owned_messaging::PublicFrame,
                        super::owned_messaging::Failure,
                    >,
                >,
            >,
        >,
    ) -> Promise {
        let (handle, registration) = AbortHandle::new_pair();
        self.abort.replace(Some(handle));
        let c = Rc::clone(self);
        future_to_promise(async move {
            let result = Abortable::new(work, registration).await;
            c.abort.borrow_mut().take();
            match result {
                Ok(Ok(value)) if c.observe().is_ok() => {
                    if value.tag == "ack"
                        && !c.messaging.borrow().as_ref().is_some_and(|v| v.retained())
                    {
                        c.stop();
                        return Err(refused("messaging handoff", c.store.failure()));
                    }
                    let expires = value
                        .valid_until
                        .min(value.semantic_deadline)
                        .min(value.transport_expires_at);
                    let result = js(&serde_json::to_value(value)
                        .map_err(|_| refused("messaging frame", None))?);
                    let latest = c.observe().map_err(|_| {
                        c.stop();
                        refused("owner revoked", c.store.failure())
                    })?;
                    if latest.now >= expires {
                        c.stop();
                        return Err(refused("messaging frame expired", c.store.failure()));
                    }
                    Ok(result)
                }
                Ok(Err(super::owned_messaging::Failure::PeerRejected)) if c.observe().is_ok() => {
                    Err(refused("messaging peer rejected", None))
                }
                Ok(Err(super::owned_messaging::Failure::Busy)) => {
                    Err(refused("messaging busy", None))
                }
                Ok(Err(super::owned_messaging::Failure::Repeated)) => {
                    Err(refused("messaging phase", None))
                }
                Ok(Err(super::owned_messaging::Failure::FrameExpired)) => {
                    c.stop();
                    Err(refused("messaging frame expired", c.store.failure()))
                }
                Ok(Err(super::owned_messaging::Failure::Protocol(error))) => {
                    c.stop();
                    Err(refused(error.0, c.store.failure()))
                }
                _ => {
                    c.stop();
                    Err(refused("owner canceled or changed", c.store.failure()))
                }
            }
        })
    }
}

#[cfg(feature = "browser-owned-messaging-fixtures")]
pub(super) fn fixed_fixture_binding() -> OwnedStoreBinding {
    OwnedStoreBinding::from_import(ImportedOwnerClaim {
        text: super::fixture::owned_messaging::fixed_claim(),
    })
    .expect("fixed synthetic binding")
}
