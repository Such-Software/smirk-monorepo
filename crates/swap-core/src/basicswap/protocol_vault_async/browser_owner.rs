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
struct Control {
    binding: OwnedStoreBinding,
    store: Store,
    live: BrowserLiveContext,
    protector: RefCell<Option<Zeroizing<[u8; 32]>>>,
    journal: RefCell<Option<Outbox<Store>>>,
    closed: Cell<bool>,
    started: Cell<bool>,
    abort: RefCell<Option<AbortHandle>>,
}
impl OwnerContext for Control {
    fn observe(&self) -> Result<OwnerObservation> {
        if self.closed.get() || !self.store.active() {
            return Err(Error("owner revoked"));
        }
        let v = self
            .live
            .observe()
            .map_err(|_| Error("owner live context refused"))?;
        if v.session != self.binding.session()
            || v.generation != self.binding.generation()
            || v.now >= self.binding.deadline()
            || self.closed.get()
            || !self.store.active()
        {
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
impl Control {
    fn stop(&self) {
        self.closed.set(true);
        self.store.revoke();
        if let Some(h) = self.abort.borrow_mut().take() {
            h.abort();
        }
        self.protector.borrow_mut().take();
        self.journal.borrow_mut().take();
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
            let c = Rc::new(Control {
                store: Store::new(store, &binding),
                binding,
                live,
                protector: RefCell::new(Some(protector)),
                journal: RefCell::new(None),
                closed: Cell::new(false),
                started: Cell::new(false),
                abort: RefCell::new(None),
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
