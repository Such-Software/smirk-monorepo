//! Revocable browser bindings for unfunded regtest connections.
use crate::basicswap::{
    self,
    outbox::{CheckpointStore, Outbox, SessionKeys, MAX_CHECKPOINT_BYTES},
    Advertisement, Connect, ConnectionDraft, Error, MessageContext, Result, WorkProgress,
    MAX_EVENT_BYTES,
};
use futures::future::{AbortHandle, Abortable, LocalBoxFuture};
use js_sys::{Function, Promise, Reflect, Uint8Array};
use k256::{
    elliptic_curve::{
        rand_core::{OsRng, RngCore},
        sec1::ToEncodedPoint,
    },
    PublicKey, SecretKey,
};
use serde_json::json;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};
use wasm_bindgen::{prelude::*, JsCast};
use wasm_bindgen_futures::{future_to_promise, JsFuture};
use zeroize::Zeroizing;

const PREFIX: u8 = 118; // Particl regtest SMSG namespace, without a daemon.

fn js_error(error: Error) -> JsValue {
    js_sys::Error::new(error.0).into()
}
fn rejected(error: Error) -> JsValue {
    let error = js_sys::Error::new(error.0);
    error.set_name("BasicSwapRejected");
    error.into()
}
fn key_bytes(value: &Uint8Array) -> Result<Zeroizing<[u8; 32]>> {
    if value.length() != 32 {
        return Err(Error("invalid browser key length"));
    }
    let mut bytes = Zeroizing::new([0; 32]);
    value.copy_to(bytes.as_mut());
    Ok(bytes)
}
fn secret(value: &Uint8Array) -> Result<SecretKey> {
    SecretKey::from_slice(key_bytes(value)?.as_ref())
        .map_err(|_| Error("invalid browser messaging scalar"))
}
fn random_secret() -> Result<SecretKey> {
    let mut bytes = Zeroizing::new([0; 32]);
    for _ in 0..128 {
        OsRng
            .try_fill_bytes(bytes.as_mut())
            .map_err(|_| Error("browser entropy unavailable"))?;
        if let Ok(key) = SecretKey::from_slice(bytes.as_ref()) {
            return Ok(key);
        }
    }
    Err(Error("browser entropy did not produce a scalar"))
}
fn event_bytes(value: &Uint8Array) -> Result<Vec<u8>> {
    if usize::try_from(value.length()).map_err(|_| Error("browser length overflow"))?
        > MAX_EVENT_BYTES
    {
        return Err(Error("browser event exceeds size limit"));
    }
    Ok(value.to_vec())
}
fn event_id(value: &str) -> Result<[u8; 32]> {
    basicswap::hex_array(value)
}
fn json_value(value: &serde_json::Value) -> Result<JsValue> {
    js_sys::JSON::parse(&value.to_string()).map_err(|_| Error("browser result encoding failed"))
}

#[derive(Clone)]
struct BrowserStore {
    object: JsValue,
    load: Function,
    replace: Function,
    close: Function,
}
impl BrowserStore {
    fn new(object: JsValue) -> Result<Self> {
        let method = |name: &str| {
            Reflect::get(&object, &name.into())
                .ok()
                .and_then(|v| v.dyn_into::<Function>().ok())
                .ok_or(Error("browser store method is missing"))
        };
        Ok(Self {
            load: method("load")?,
            replace: method("replace")?,
            close: method("close")?,
            object,
        })
    }
    fn close(&self) {
        let _ = self.close.call0(&self.object);
    }
}
async fn promise(value: std::result::Result<JsValue, JsValue>) -> Result<JsValue> {
    let promise = value
        .map_err(|_| Error("browser storage call failed"))?
        .dyn_into::<Promise>()
        .map_err(|_| Error("browser store must return a Promise"))?;
    JsFuture::from(promise)
        .await
        .map_err(|_| Error("browser storage operation refused"))
}
impl CheckpointStore for BrowserStore {
    async fn load(&mut self) -> Result<Option<Vec<u8>>> {
        let value = promise(self.load.call0(&self.object)).await?;
        if value.is_null() {
            return Ok(None);
        }
        let bytes = value
            .dyn_into::<Uint8Array>()
            .map_err(|_| Error("invalid browser checkpoint encoding"))?;
        if !(40..=MAX_CHECKPOINT_BYTES).contains(
            &(usize::try_from(bytes.length()).map_err(|_| Error("browser length overflow"))?),
        ) {
            return Err(Error("invalid browser checkpoint size"));
        }
        Ok(Some(bytes.to_vec()))
    }
    async fn replace(&mut self, expected: Option<[u8; 32]>, bytes: &[u8]) -> Result<()> {
        let revision = expected.map_or(JsValue::NULL, |v| Uint8Array::from(v.as_slice()).into());
        let ciphertext = Uint8Array::from(bytes);
        let result = promise(self.replace.call2(&self.object, &revision, &ciphertext)).await?;
        if !result.is_undefined() {
            return Err(Error("invalid browser commit receipt"));
        }
        Ok(())
    }
}

struct Draft {
    message: ConnectionDraft,
    route: SecretKey,
}
struct Engine {
    store: BrowserStore,
    scope: [u8; 32],
    initial_key: Option<Zeroizing<[u8; 32]>>,
    messaging: SecretKey,
    outbox: Option<Outbox<BrowserStore>>,
    draft: Option<Draft>,
}
impl Engine {
    fn outbox(&mut self) -> Result<&mut Outbox<BrowserStore>> {
        self.outbox
            .as_mut()
            .ok_or(Error("browser outbox is not initialized"))
    }
    fn usable(&self) -> bool {
        self.outbox
            .as_ref()
            .map_or(self.initial_key.is_some(), |outbox| {
                outbox.session_ids().is_ok()
            })
    }
    fn admit_draft(&mut self) -> Result<()> {
        self.outbox()?;
        if self.draft.is_some() {
            return Err(Error("a browser connection draft already exists"));
        }
        Ok(())
    }
}
struct Authority {
    closed: Cell<bool>,
    engine: RefCell<Option<Engine>>,
    abort: RefCell<Option<AbortHandle>>,
    store: BrowserStore,
}
impl Authority {
    fn close(&self) {
        if self.closed.replace(true) {
            return;
        }
        if let Some(abort) = self.abort.borrow_mut().take() {
            abort.abort();
        }
        self.engine.borrow_mut().take();
        self.store.close();
    }
    fn run(
        self: &Rc<Self>,
        operation: impl for<'a> FnOnce(&'a mut Engine) -> LocalBoxFuture<'a, Result<JsValue>> + 'static,
    ) -> Promise {
        // Reserve synchronously, before future_to_promise's first microtask.
        if self.closed.get() {
            return Promise::reject(&js_error(Error("browser outbox is closed")));
        }
        let Some(mut engine) = self.engine.borrow_mut().take() else {
            return Promise::reject(&rejected(Error(
                "browser outbox operation is already pending",
            )));
        };
        let (handle, registration) = AbortHandle::new_pair();
        self.abort.replace(Some(handle));
        let authority = Rc::clone(self);
        future_to_promise(async move {
            let result = Abortable::new(
                async move {
                    let result = operation(&mut engine).await;
                    (engine, result)
                },
                registration,
            )
            .await;
            authority.abort.borrow_mut().take();
            match result {
                Ok((engine, Ok(value))) if !authority.closed.get() => {
                    authority.engine.replace(Some(engine));
                    Ok(value)
                }
                Ok((engine, Err(error))) if !authority.closed.get() && engine.usable() => {
                    authority.engine.replace(Some(engine));
                    Err(rejected(error))
                }
                Ok((_, Err(error))) => {
                    authority.close();
                    Err(js_error(error))
                }
                _ => {
                    authority.close();
                    Err(js_error(Error("browser outbox operation was revoked")))
                }
            }
        })
    }
}

/// An explicitly enabled regtest handle. close() cancels in-flight futures and
/// drops Rust-owned keys; no secret key export or network publication is exposed.
#[wasm_bindgen]
pub struct BrowserOutbox {
    authority: Rc<Authority>,
}
impl Drop for BrowserOutbox {
    fn drop(&mut self) {
        self.authority.close();
    }
}
#[wasm_bindgen]
impl BrowserOutbox {
    #[wasm_bindgen(constructor)]
    pub fn new(
        store: JsValue,
        key: &Uint8Array,
        messaging: &Uint8Array,
        scope: &Uint8Array,
        enabled: bool,
        network: &str,
    ) -> std::result::Result<BrowserOutbox, JsValue> {
        let make = || -> Result<Self> {
            if !enabled || network != "regtest" {
                return Err(Error("browser outbox requires explicit regtest admission"));
            }
            let key = key_bytes(key)?;
            let messaging = secret(messaging)?;
            if scope.length() != 32 {
                return Err(Error("invalid browser scope length"));
            }
            let mut scope_bytes = [0; 32];
            scope.copy_to(&mut scope_bytes);
            let store = BrowserStore::new(store)?;
            let engine = Engine {
                store: store.clone(),
                scope: scope_bytes,
                initial_key: Some(key),
                messaging,
                outbox: None,
                draft: None,
            };
            Ok(Self {
                authority: Rc::new(Authority {
                    closed: Cell::new(false),
                    engine: RefCell::new(Some(engine)),
                    abort: RefCell::new(None),
                    store,
                }),
            })
        };
        make().map_err(js_error)
    }
    pub fn close(&self) {
        self.authority.close();
    }
    pub fn initialize(&self, create: bool, now: u64) -> Promise {
        self.authority.run(move |engine| {
            Box::pin(async move {
                let key = engine
                    .initial_key
                    .take()
                    .ok_or(Error("browser outbox was already initialized"))?;
                let outbox = if create {
                    Outbox::create(engine.store.clone(), key, engine.scope, now, &mut OsRng).await?
                } else {
                    Outbox::open(engine.store.clone(), key, engine.scope).await?
                };
                engine.outbox = Some(outbox);
                Ok(JsValue::UNDEFINED)
            })
        })
    }
    pub fn messaging_public_key(&self) -> Promise {
        self.authority.run(|engine| {
            Box::pin(async move {
                Ok(Uint8Array::from(
                    engine
                        .messaging
                        .public_key()
                        .to_encoded_point(true)
                        .as_bytes(),
                )
                .into())
            })
        })
    }
    pub fn begin_request(
        &self,
        event: &Uint8Array,
        discovery_key: &Uint8Array,
        now: u64,
        ttl: u32,
    ) -> Promise {
        // Snapshot borrowed input before returning control to JavaScript.
        let input = event_bytes(event).and_then(|bytes| Ok((bytes, secret(discovery_key)?)));
        self.authority.run(move |engine| {
            Box::pin(async move {
                engine.admit_draft()?;
                let (bytes, discovery) = input?;
                let received = basicswap::receive(&bytes, &discovery, now)?;
                let offer = Advertisement::from_received(&received, now)?;
                let recipient = PublicKey::from_sec1_bytes(offer.sender())
                    .map_err(|_| Error("invalid browser offer sender"))?;
                let route = random_secret()?;
                let context = MessageContext {
                    sender: &engine.messaging,
                    recipient: &recipient,
                    event_signer: &route,
                    address_prefix: PREFIX,
                    sent: now,
                    ttl_seconds: ttl,
                };
                let message = basicswap::prepare_request(&offer, &context, &mut OsRng)?;
                engine.draft = Some(Draft { message, route });
                Ok(JsValue::UNDEFINED)
            })
        })
    }
    pub fn begin_ack(&self, event: &Uint8Array, now: u64, ttl: u32) -> Promise {
        let input = event_bytes(event);
        self.authority.run(move |engine| {
            Box::pin(async move {
                engine.admit_draft()?;
                let received = basicswap::receive(&input?, &engine.messaging, now)?;
                let request = Connect::from_received(&received, PREFIX, now)?;
                let recipient = PublicKey::from_sec1_bytes(&request.sender)
                    .map_err(|_| Error("invalid browser request sender"))?;
                let route = random_secret()?;
                let context = MessageContext {
                    sender: &engine.messaging,
                    recipient: &recipient,
                    event_signer: &route,
                    address_prefix: PREFIX,
                    sent: now,
                    ttl_seconds: ttl,
                };
                let message = basicswap::prepare_ack(&request, &context, &mut OsRng)?;
                engine.draft = Some(Draft { message, route });
                Ok(JsValue::UNDEFINED)
            })
        })
    }
    pub fn advance_work(&self, attempts: u32) -> Promise {
        self.authority.run(move |engine| {
            Box::pin(async move {
                let draft = engine
                    .draft
                    .as_mut()
                    .ok_or(Error("browser connection draft is missing"))?;
                Ok((draft.message.advance_work(attempts)? == WorkProgress::Ready).into())
            })
        })
    }
    pub fn discard_draft(&self) -> Promise {
        self.authority.run(|engine| {
            Box::pin(async move {
                engine.draft = None;
                Ok(JsValue::UNDEFINED)
            })
        })
    }
    pub fn commit_draft(&self, now: u64) -> Promise {
        self.authority.run(move |engine| {
            Box::pin(async move {
                let draft = engine
                    .draft
                    .take()
                    .ok_or(Error("browser connection draft is missing"))?;
                let envelope = draft.message.finish(&draft.route, now, &mut OsRng)?;
                let keys = SessionKeys {
                    messaging: engine.messaging.clone(),
                    route: draft.route,
                };
                let id = engine
                    .outbox()?
                    .enqueue(&envelope, &keys, now, &mut OsRng)
                    .await?;
                Ok(hex::encode(id).into())
            })
        })
    }
    pub fn next_delivery(&self, now: u64) -> Promise {
        self.authority.run(move |engine| Box::pin(async move {
            match engine.outbox()?.next_delivery(now, &mut OsRng).await? {
                Some(delivery) => json_value(&json!({ "eventId": hex::encode(delivery.event_id), "bytes": delivery.bytes, "deadline": delivery.deadline.to_string() })),
                None => Ok(JsValue::NULL),
            }
        }))
    }
    pub fn relay_accepted(&self, id: String, now: u64) -> Promise {
        self.authority.run(move |engine| {
            Box::pin(async move {
                engine
                    .outbox()?
                    .relay_accepted(&event_id(&id)?, now, &mut OsRng)
                    .await?;
                Ok(JsValue::UNDEFINED)
            })
        })
    }
    pub fn accept_ack(&self, id: String, event: &Uint8Array, now: u64) -> Promise {
        let input = event_bytes(event);
        self.authority.run(move |engine| {
            Box::pin(async move {
                let outbox = engine.outbox()?;
                let id = event_id(&id)?;
                let keys = outbox.session_keys(&id)?;
                let received = basicswap::receive(&input?, &keys.messaging, now)?;
                let ack = Connect::from_received(&received, PREFIX, now)?;
                outbox.accept_ack(&id, &ack, now, &mut OsRng).await?;
                Ok(JsValue::UNDEFINED)
            })
        })
    }
    pub fn sessions(&self) -> Promise {
        self.authority.run(|engine| Box::pin(async move {
            let outbox = engine.outbox()?;
            let mut sessions = Vec::new();
            for id in outbox.session_ids()? {
                let status = outbox.status(&id)?;
                sessions.push(json!({ "eventId": hex::encode(id), "offerId": hex::encode(status.offer_id), "attempts": status.attempts,
                    "deadline": status.deadline.to_string(), "nextAttempt": status.next_attempt.to_string(),
                    "relayAccepted": status.relay_accepted, "peerKey": status.peer_key.map(hex::encode), "isAck": status.is_ack }));
            }
            json_value(&json!(sessions))
        }))
    }
    pub fn prune_expired(&self, now: u64) -> Promise {
        self.authority.run(move |engine| {
            Box::pin(async move {
                engine.outbox()?.prune_expired(now, &mut OsRng).await?;
                Ok(JsValue::UNDEFINED)
            })
        })
    }
}
