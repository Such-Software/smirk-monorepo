//! Original and fresh recovery custody. Secret transfers use fixed host imports only.
use super::*;
use crate::basicswap::protocol_vault_async::{
    follower_recovery as recovery, owned_follower_recovery as economic,
    state_follower_recovery as state,
};

#[wasm_bindgen(raw_module = "@smirk/internal/protocol-bridge-host")]
extern "C" {
    #[wasm_bindgen(catch, js_name = claimRestoredFollowerRecovery)]
    fn claim_restored_recovery(capability: &JsValue) -> std::result::Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = registerFollowerRecoveryWatch)]
    fn register_watch(
        host: &JsValue,
        request: &str,
        view: &Uint8Array,
    ) -> std::result::Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = claimFollowerRecoveryAction)]
    fn claim_economic_action(
        host: &JsValue,
        capability: &JsValue,
        action: &str,
        binding: &str,
    ) -> std::result::Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = observeFollowerRecoveryAction)]
    fn observe_economic_action(host: &JsValue, grant: &JsValue)
        -> std::result::Result<(), JsValue>;
    #[wasm_bindgen(catch, js_name = observeFollowerEconomicLtc)]
    fn observe_economic_ltc(
        host: &JsValue,
        grant: &JsValue,
        request: &str,
    ) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch, js_name = readFollowerRecoveryWowEvidence)]
    fn observe_economic_wow(
        host: &JsValue,
        grant: &JsValue,
        request: &str,
    ) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch, js_name = dispatchFollowerRecoveryEffect)]
    fn dispatch_economic_effect(
        host: &JsValue,
        grant: &JsValue,
        kind: &str,
        wire: &Uint8Array,
        digest: &str,
        local_id: &str,
    ) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch, js_name = claimOriginalFollowerRecoveryHost)]
    fn claim_recovery_host(
        sibling: &JsValue,
        host: &JsValue,
    ) -> std::result::Result<JsValue, JsValue>;

}

type NativeIssued = owned::OriginalIssued<
    FencedOutboxStore<BrowserFencedStore>,
    BrowserFencedStore,
    Lifetime,
    OsRng,
>;
type NativeRecovery = economic::Owner<BrowserFencedStore, RecoveryContext, OsRng>;

struct RecoveryContext {
    live: BrowserLiveContext,
    wallet: [u8; 32],
    capsule: [u8; 32],
    until: u64,
}
impl economic::Context for RecoveryContext {
    fn observe(&self) -> super::super::Result<economic::Observation> {
        let o = self.live.observe()?;
        Ok(economic::Observation {
            wallet: self.wallet,
            capsule: self.capsule,
            generation: o.generation,
            now: o.now,
            until: self.until,
            active: true,
        })
    }
}
fn bounded_json<T: serde::de::DeserializeOwned>(
    raw: &str,
    maximum: usize,
) -> std::result::Result<T, JsValue> {
    if raw.is_empty() || raw.len() > maximum {
        return Err(refused("follower recovery encoding bounds"));
    }
    serde_json::from_str(raw).map_err(|_| refused("follower recovery encoding refused"))
}
fn public_json<T: serde::Serialize>(value: &T) -> std::result::Result<String, JsValue> {
    serde_json::to_string(value).map_err(|_| refused("follower recovery public encoding refused"))
}
fn available(c: &Control) -> std::result::Result<(), JsValue> {
    if c.activating.get()
        || c.active.borrow().is_some()
        || c.closing.borrow().is_some()
        || c.life.binding.active_policy_commitment().is_none()
    {
        return Err(failure(Failure::Busy));
    }
    c.life.observe().map_err(|e| refused(e.0))?;
    Ok(())
}
fn digest_field(value: &serde_json::Value, key: &str) -> std::result::Result<[u8; 32], JsValue> {
    super::super::owner_keys::hex32(
        value
            .get(key)
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| refused("follower recovery digest field"))?,
    )
    .map_err(|e| refused(e.0))
}
fn ack_integer(value: &serde_json::Value, key: &str) -> std::result::Result<u64, JsValue> {
    let v = value
        .get(key)
        .ok_or_else(|| refused("follower recovery Watch field"))?;
    match v {
        serde_json::Value::String(s) => number(s),
        _ => v
            .as_u64()
            .ok_or_else(|| refused("follower recovery Watch integer")),
    }
}
fn watch_ack(raw: &str) -> std::result::Result<recovery::WatchAcknowledgement, JsValue> {
    let v: serde_json::Value = bounded_json(raw, 16384)?;
    let o = v
        .as_object()
        .ok_or_else(|| refused("follower recovery Watch schema"))?;
    let required = [
        "preparation_digest",
        "address",
        "restore_origin",
        "start_height",
        "scanned_height",
        "tip_height",
        "tip_hash",
    ];
    if required.iter().any(|key| !o.contains_key(*key))
        || o.keys()
            .any(|key| !required.contains(&key.as_str()) && key != "registration_id")
    {
        return Err(refused("follower recovery Watch schema"));
    }
    let address = v["address"]
        .as_str()
        .filter(|s| s.len() <= 256)
        .ok_or_else(|| refused("follower recovery Watch address"))?
        .to_owned();
    Ok(recovery::WatchAcknowledgement {
        preparation: digest_field(&v, "preparation_digest")?,
        address,
        restore_origin: ack_integer(&v, "restore_origin")?,
        start: ack_integer(&v, "start_height")?,
        scanned: ack_integer(&v, "scanned_height")?,
        tip: ack_integer(&v, "tip_height")?,
        tip_hash: digest_field(&v, "tip_hash")?,
    })
}
#[wasm_bindgen]
impl PlatformOwnedFollower {
    #[wasm_bindgen(js_name = recoveryPreparation)]
    pub fn recovery_preparation(&self, policy_json: &str) -> std::result::Result<String, JsValue> {
        available(&self.control)?;
        let policy: recovery::RecoveryPolicy = bounded_json(policy_json, 8192)?;
        project(
            &self.control.life,
            &self
                .control
                .owner
                .recovery_preparation(&policy)
                .map_err(failure)?,
        )
    }
    #[wasm_bindgen(js_name = recoveryLtcRequest)]
    pub fn recovery_ltc_request(&self) -> std::result::Result<String, JsValue> {
        available(&self.control)?;
        project(
            &self.control.life,
            &self.control.owner.recovery_ltc_request().map_err(failure)?,
        )
    }
    #[wasm_bindgen(js_name = recoveryWatchRequest)]
    pub fn recovery_watch_request(&self, policy_json: &str) -> Promise {
        let prepare = (|| {
            available(&self.control)?;
            let policy: recovery::RecoveryPolicy = bounded_json(policy_json, 8192)?;
            let request = self
                .control
                .owner
                .recovery_watch_request(&policy)
                .map_err(failure)?;
            let host = self
                .control
                .life
                .protocol_host
                .borrow()
                .clone()
                .ok_or_else(|| failure(Failure::Reserved))?;
            let public = public_json(
                &serde_json::json!({"schema":1,"preparationDigest32":hex::encode(request.preparation),
                "address":request.address,"restoreOrigin":request.restore_origin.to_string()}),
            )?;
            Ok((host, public, request))
        })();
        let (host, public, request) = match prepare {
            Ok(v) => v,
            Err(e) => return Promise::reject(&e),
        };
        let control = Rc::clone(&self.control);
        let (abort, registration) = AbortHandle::new_pair();
        control.abort.replace(Some(abort));
        let work_control = Rc::clone(&control);
        let work = async move {
            // Both the host and native transfer guards wipe their owned views on every terminal path.
            let transfer = Transfer(Uint8Array::from(request.joint_view.as_ref()));
            let response = register_watch(&host, &public, &transfer.0)?;
            let response = JsFuture::from(Promise::resolve(&response)).await?;
            let raw = text(&response, 16384)?;
            let checked = watch_ack(&raw)?;
            if checked.preparation != request.preparation
                || checked.address != request.address
                || checked.restore_origin != request.restore_origin
            {
                return Err(refused("follower recovery Watch association differs"));
            }
            work_control.life.observe().map_err(|e| refused(e.0))?;
            Ok(raw.into())
        };
        let promise = future_to_promise(async move {
            let result = match Abortable::new(work, registration).await {
                Ok(result) => result,
                Err(_) => Err(refused("follower recovery Watch cancelled")),
            };
            control.abort.borrow_mut().take();
            control.active.borrow_mut().take();
            let result = result.and_then(|value| {
                available(&control)?;
                Ok(value)
            });
            if result.is_err() && control.closing.borrow().is_none() {
                let _ = JsFuture::from(control.close()).await;
            }
            result
        });
        self.control.active.replace(Some(promise.clone()));
        promise
    }
    #[wasm_bindgen(js_name = issueRecovery)]
    pub fn issue_recovery(
        &self,
        capability: &JsValue,
        policy_json: &str,
        ack_json: &str,
        raw_ltc: &str,
    ) -> Promise {
        let parsed = (|| {
            available(&self.control)?;
            let policy: recovery::RecoveryPolicy = bounded_json(policy_json, 8192)?;
            let ack = watch_ack(ack_json)?;
            if raw_ltc.is_empty() || raw_ltc.len() > follower_funding::MAX_SOURCE_BYTES {
                return Err(failure(Failure::Encoding));
            }
            Ok((policy, ack, raw_ltc.to_owned()))
        })();
        let (policy, ack, raw) = match parsed {
            Ok(v) => v,
            Err(e) => return Promise::reject(&e),
        };
        let input = parts_digest(&[
            policy_json.as_bytes().to_vec(),
            ack_json.as_bytes().to_vec(),
            raw.as_bytes().to_vec(),
        ]);
        let slot = Rc::new(RefCell::new(None));
        let work_slot = Rc::clone(&slot);
        let c = Rc::clone(&self.control);
        let work = Rc::clone(&c);
        let done = c.run(
            capability,
            "prepare-recovery",
            input,
            Exposure::Ordinary,
            async move {
                let issued = work.owner.issue_recovery(policy, ack, &raw).await?;
                let locator =
                    serde_json::to_value(issued.locator()?).map_err(|_| Failure::Encoding)?;
                work_slot.replace(Some(issued));
                Ok(locator)
            },
        );
        future_to_promise(async move {
            JsFuture::from(done).await?;
            let issued = slot
                .borrow_mut()
                .take()
                .ok_or_else(|| failure(Failure::Reserved))?;
            Ok(PlatformFollowerRecoveryIssued {
                issued: RefCell::new(Some(issued)),
                control: c,
            }
            .into())
        })
    }
}
#[wasm_bindgen]
pub struct PlatformFollowerRecoveryIssued {
    issued: RefCell<Option<NativeIssued>>,
    control: Rc<Control>,
}
#[wasm_bindgen]
impl PlatformFollowerRecoveryIssued {
    pub fn locator(&self) -> std::result::Result<String, JsValue> {
        available(&self.control)?;
        let issued = self.issued.borrow();
        let locator = issued
            .as_ref()
            .ok_or_else(|| failure(Failure::Reserved))?
            .locator()
            .map_err(failure)?;
        economic::canonical_json(
            &serde_json::to_value(locator).map_err(|_| failure(Failure::Encoding))?,
        )
        .map_err(failure)
    }
    pub fn create(&self, host: &JsValue) -> Promise {
        let claimed = (|| {
            available(&self.control)?;
            let issued = self
                .issued
                .borrow_mut()
                .take()
                .ok_or_else(|| failure(Failure::Reserved))?;
            let locator = issued.locator().map_err(failure)?;
            let sibling = self
                .control
                .life
                .protocol_host
                .borrow()
                .clone()
                .ok_or_else(|| failure(Failure::Reserved))?;
            let until = integer(claim_recovery_host(&sibling, host)?)?;
            let now = self.control.life.observe().map_err(|e| refused(e.0))?.now;
            if until <= now
                || until > self.control.life.binding.deadline()
                || until
                    .checked_sub(now)
                    .is_none_or(|remaining| remaining > 3600)
            {
                return Err(failure(Failure::Clock));
            }
            let store = BrowserFencedStore::claim_follower_recovery(
                host.clone(),
                &locator,
                until,
                self.control.life.binding.generation(),
            )
            .map_err(|e| failure(Failure::Storage(e)))?;
            self.control
                .life
                .recovery_stores
                .borrow_mut()
                .push(store.clone());
            let context = RecoveryContext {
                live: store.context(),
                wallet: locator.wallet,
                capsule: locator.capsule,
                until,
            };
            Ok((issued, store, context))
        })();
        let (issued, store, context) = match claimed {
            Ok(v) => v,
            Err(e) => return Promise::reject(&e),
        };
        let parent = Rc::clone(&self.control);
        let host = host.clone();
        let promise = future_to_promise(async move {
            let created = issued
                .create(store.clone(), context, OsRng)
                .await
                .map_err(|e| {
                    let result = failure(e.primary);
                    if let Some(cleanup) = e.cleanup {
                        let _ = Reflect::set(
                            &result,
                            &"cleanupCause".into(),
                            &failure(cleanup.primary),
                        );
                    }
                    result
                });
            let owner = match created {
                Ok(owner) => owner,
                Err(error) => {
                    parent.active.borrow_mut().take();
                    return Err(error);
                }
            };
            let current = parent
                .life
                .observe()
                .map_err(|e| refused(e.0))
                .and_then(|_| {
                    if parent.closing.borrow().is_some() {
                        Err(failure(Failure::Revoked))
                    } else {
                        Ok(())
                    }
                });
            if let Err(error) = current {
                let _ = owner.close().await;
                parent.active.borrow_mut().take();
                return Err(error);
            }
            parent.active.borrow_mut().take();
            Ok(PlatformFollowerRecovery {
                claim_credit: RefCell::new(None),
                control: Rc::new(RecoveryControl {
                    owner: RefCell::new(Some(owner)),
                    store,
                    host,
                    retained_cleanup: RefCell::new(None),
                    parent: Some(parent),
                    active: RefCell::new(None),
                    closed: Cell::new(false),
                    entering: Cell::new(false),
                    closing: RefCell::new(None),
                }),
            }
            .into())
        });
        self.control.active.replace(Some(promise.clone()));
        promise
    }
}
struct RecoveryControl {
    owner: RefCell<Option<NativeRecovery>>,
    store: BrowserFencedStore,
    host: JsValue,
    retained_cleanup: RefCell<Option<Failure>>,
    parent: Option<Rc<Control>>,
    active: RefCell<Option<Promise>>,
    closed: Cell<bool>,
    entering: Cell<bool>,
    closing: RefCell<Option<Promise>>,
}
enum Mutation {
    Reserve(state::Reservation),
    Signed(state::SignedDeposit),
    Recheck(String),
}
struct Entry<'a>(&'a Cell<bool>);
impl Drop for Entry<'_> {
    fn drop(&mut self) {
        self.0.set(false);
    }
}
impl RecoveryControl {
    fn parent_current(&self) -> std::result::Result<(), JsValue> {
        if let Some(parent) = &self.parent {
            available(parent)?;
        } else {
            self.store.context().observe().map_err(failure)?;
        }
        Ok(())
    }
    fn enter(&self) -> std::result::Result<Entry<'_>, JsValue> {
        if self.entering.replace(true) {
            return Err(failure(Failure::Busy));
        }
        Ok(Entry(&self.entering))
    }
    fn check(&self) -> std::result::Result<(), JsValue> {
        if self.closed.get() || self.active.borrow().is_some() || self.closing.borrow().is_some() {
            return Err(failure(Failure::Busy));
        }
        self.parent_current()?;
        if self.closed.get() || self.active.borrow().is_some() || self.closing.borrow().is_some() {
            return Err(failure(Failure::Revoked));
        }
        Ok(())
    }
    fn stop(&self) {
        self.closed.set(true);
        self.store.revoke();
    }
    fn read<T>(
        &self,
        read: impl FnOnce(&mut NativeRecovery) -> super::super::Result<T>,
    ) -> std::result::Result<T, JsValue> {
        let _entry = self.enter()?;
        self.check()?;
        let result = {
            let mut owner = self
                .owner
                .try_borrow_mut()
                .map_err(|_| failure(Failure::Busy))?;
            read(owner.as_mut().ok_or_else(|| failure(Failure::Busy))?).map_err(failure)
        };
        let value = result?;
        self.check()?;
        Ok(value)
    }
    fn mutate(self: &Rc<Self>, op: Mutation) -> Promise {
        if self.parent.is_none() {
            return Promise::reject(&failure(Failure::Reserved));
        }
        let _entry = match self.enter() {
            Ok(entry) => entry,
            Err(e) => return Promise::reject(&e),
        };
        if let Err(e) = self.check() {
            return Promise::reject(&e);
        }
        let Some(mut owner) = self.owner.borrow_mut().take() else {
            return Promise::reject(&failure(Failure::Busy));
        };
        let c = Rc::clone(self);
        let promise = future_to_promise(async move {
            let result = async {
                let value = match op {
                    Mutation::Reserve(r) => {
                        owner.reserve_once(r).await?;
                        serde_json::Value::Null
                    }
                    Mutation::Signed(s) => {
                        owner.signed_deposit_once(s).await?;
                        serde_json::Value::Null
                    }
                    Mutation::Recheck(raw) => owner.recheck_funding(&raw).await?,
                };
                c.parent_current().map_err(|_| Failure::Revoked)?;
                if c.closed.get() {
                    return Err(Failure::Revoked);
                }
                let encoded = serde_json::to_string(&value).map_err(|_| Failure::Encoding)?;
                Ok(JsValue::from_str(&encoded))
            }
            .await;
            match result {
                Ok(value) => {
                    c.owner.replace(Some(owner));
                    c.active.borrow_mut().take();
                    Ok(value)
                }
                Err(primary) => {
                    c.stop();
                    let cleanup = owner.close().await.err();
                    c.active.borrow_mut().take();
                    let error = failure(primary);
                    if let Some(cleanup) = cleanup {
                        let _ =
                            Reflect::set(&error, &"cleanupCause".into(), &failure(cleanup.primary));
                    }
                    Err(error)
                }
            }
        });
        self.active.replace(Some(promise.clone()));
        promise
    }
    fn close(self: &Rc<Self>) -> Promise {
        if let Some(p) = self.closing.borrow().as_ref() {
            return p.clone();
        }
        let callbacks = Rc::new(RefCell::new(None));
        let capture = Rc::clone(&callbacks);
        let promise = Promise::new(&mut move |resolve, reject| {
            capture.replace(Some((resolve, reject)));
        });
        self.closing.replace(Some(promise.clone()));
        let active = self.active.borrow().clone();
        self.stop();
        let c = Rc::clone(self);
        let drain = future_to_promise(async move {
            if let Some(active) = active {
                let _ = JsFuture::from(active).await;
            }
            let owner = c.owner.borrow_mut().take();
            let retained = c.retained_cleanup.borrow_mut().take();
            let first = if let Some(owner) = owner {
                owner.close().await.err().map(|e| e.primary)
            } else {
                None
            };
            let second = c
                .store
                .quiesce_and_release()
                .await
                .err()
                .map(Failure::Storage);
            let result = if let Some(primary) = retained.or(first).or(second) {
                let error = failure(primary);
                if retained.or(first).is_some() {
                    if let Some(extra) = if retained.is_some() {
                        first.or(second)
                    } else {
                        second
                    } {
                        let _ = Reflect::set(&error, &"cleanupCause".into(), &failure(extra));
                    }
                }
                Err(error)
            } else {
                Ok(JsValue::UNDEFINED)
            };
            if let Some((resolve, reject)) = callbacks.borrow_mut().take() {
                match result {
                    Ok(value) => {
                        let _ = resolve.call1(&JsValue::UNDEFINED, &value);
                    }
                    Err(error) => {
                        let _ = reject.call1(&JsValue::UNDEFINED, &error);
                    }
                }
            }
            Ok(JsValue::UNDEFINED)
        });
        let _ = drain;
        promise
    }
}
#[wasm_bindgen]
pub struct PlatformFollowerRecovery {
    claim_credit: RefCell<Option<economic::ClaimCreditReceipt>>,
    control: Rc<RecoveryControl>,
}
#[wasm_bindgen]
impl PlatformFollowerRecovery {
    /// Fresh same-wallet custody restores the three existing stores, never protocol authoring.
    #[wasm_bindgen(js_name = restore)]
    pub fn restore(capability: &JsValue) -> Promise {
        let prepare = (|| {
            let value = claim_restored_recovery(capability)?;
            let key = root(field(&value, "root")?)?;
            exact(
                &value,
                &[
                    "schema",
                    "root",
                    "locator",
                    "outboxHost",
                    "protocolHost",
                    "recoveryHost",
                    "generation",
                    "deadline",
                ],
            )?;
            if field(&value, "schema")?.as_f64() != Some(1.0) {
                return Err(failure(Failure::Encoding));
            }
            let locator: recovery::RecoveryLocator =
                bounded_json(&text(&field(&value, "locator")?, 4096)?, 4096)?;
            let until = integer(field(&value, "deadline")?)?;
            let generation = integer(field(&value, "generation")?)?;
            let mut digest = Sha256::new();
            digest.update(b"Smirk/protocol-vault/async-namespace/v2\0");
            digest.update(locator.session);
            let protocol_namespace = Namespace(digest.finalize().into());
            let outbox = BrowserFencedStore::claim_follower_recovery_predecessor(
                field(&value, "outboxHost")?,
                Namespace(locator.scope),
                &locator,
                until,
                generation,
            )
            .map_err(|e| failure(Failure::Storage(e)))?;
            let protocol = BrowserFencedStore::claim_follower_recovery_predecessor(
                field(&value, "protocolHost")?,
                protocol_namespace,
                &locator,
                until,
                generation,
            )
            .map_err(|e| failure(Failure::Storage(e)))?;
            let host = field(&value, "recoveryHost")?;
            let store = BrowserFencedStore::claim_follower_recovery(
                host.clone(),
                &locator,
                until,
                generation,
            )
            .map_err(|e| failure(Failure::Storage(e)))?;
            let context = RecoveryContext {
                live: store.context(),
                wallet: locator.wallet,
                capsule: locator.capsule,
                until,
            };
            Ok((
                [outbox, protocol, store.clone()],
                store,
                context,
                key,
                locator,
                host,
            ))
        })();
        let (stores, store, context, key, locator, host) = match prepare {
            Ok(value) => value,
            Err(error) => return Promise::reject(&error),
        };
        future_to_promise(async move {
            let owner = NativeRecovery::restore(stores, context, key, locator, OsRng)
                .await
                .map_err(|e| {
                    let error = failure(e.primary);
                    let cleanup: Array = e.cleanup.into_iter().flatten().map(failure).collect();
                    if cleanup.length() > 0 {
                        let _ = Reflect::set(&error, &"cleanupCauses".into(), &cleanup);
                    }
                    error
                })?;
            Ok(Self {
                claim_credit: RefCell::new(None),
                control: Rc::new(RecoveryControl {
                    owner: RefCell::new(Some(owner)),
                    store,
                    parent: None,
                    host,
                    retained_cleanup: RefCell::new(None),
                    active: RefCell::new(None),
                    closed: Cell::new(false),
                    entering: Cell::new(false),
                    closing: RefCell::new(None),
                }),
            }
            .into())
        })
    }
    pub fn metadata(&self) -> std::result::Result<String, JsValue> {
        self.control.read(NativeRecovery::metadata)
    }
    #[wasm_bindgen(js_name = authenticateArchive)]
    pub fn authenticate_archive(&self, locator_json: &str, checkpoint: &JsValue) -> Promise {
        let checked = (|| {
            let locator: recovery::RecoveryLocator = bounded_json(locator_json, 2048)?;
            let bytes = checkpoint
                .clone()
                .dyn_into::<Uint8Array>()
                .map_err(|_| refused("follower recovery archive type"))?;
            if bytes.length() < 40
                || bytes.length() > 2 * 1024 * 1024
                || bytes.buffer().is_instance_of::<SharedArrayBuffer>()
            {
                return Err(refused("follower recovery archive bounds"));
            }
            let owned = Zeroizing::new(bytes.to_vec());
            self.control
                .read(|owner| owner.authenticate_export(&locator, &owned))
        })();
        match checked {
            Ok(metadata) => Promise::resolve(&JsValue::from_str(&metadata)),
            Err(error) => Promise::reject(&error),
        }
    }
    pub fn archive(&self) -> std::result::Result<JsValue, JsValue> {
        let a = self.control.read(NativeRecovery::archive)?;
        let out = js_sys::Object::new();
        Reflect::set(
            &out,
            &"schema".into(),
            &JsValue::from_f64(f64::from(a.schema)),
        )?;
        Reflect::set(&out, &"locatorJson".into(), &a.locator_json.into())?;
        Reflect::set(
            &out,
            &"checkpoint".into(),
            &Uint8Array::from(a.checkpoint.as_slice()),
        )?;
        Reflect::set(&out, &"metadataJson".into(), &a.metadata_json.into())?;
        Ok(out.into())
    }
    #[wasm_bindgen(js_name = fundingLtcRequest)]
    pub fn funding_ltc_request(&self) -> std::result::Result<String, JsValue> {
        if self.control.parent.is_none() {
            return Err(failure(Failure::Reserved));
        }
        public_json(&self.control.read(NativeRecovery::funding_ltc_request)?)
    }
    #[wasm_bindgen(js_name = fundingMetadata)]
    pub fn funding_metadata(&self) -> std::result::Result<String, JsValue> {
        if self.control.parent.is_none() {
            return Err(failure(Failure::Reserved));
        }
        self.control.read(NativeRecovery::funding_metadata)
    }
    #[wasm_bindgen(js_name = fundingCurrent)]
    pub fn funding_current(&self) -> std::result::Result<(), JsValue> {
        if self.control.parent.is_none() {
            return Err(failure(Failure::Reserved));
        }
        self.control.read(NativeRecovery::funding_current)
    }
    #[wasm_bindgen(js_name = recheckFunding)]
    pub fn recheck_funding(&self, raw: &str) -> Promise {
        if raw.is_empty() || raw.len() > follower_funding::MAX_SOURCE_BYTES {
            return Promise::reject(&failure(Failure::Encoding));
        }
        self.control.mutate(Mutation::Recheck(raw.to_owned()))
    }
    #[wasm_bindgen(js_name = reserveOnce)]
    pub fn reserve_once(&self, value: &str) -> Promise {
        let parsed = (|| {
            let v: serde_json::Value = bounded_json(value, 1024)?;
            if v.as_object().is_none_or(|o| o.len() != 3) {
                return Err(failure(Failure::Encoding));
            }
            Ok(state::Reservation {
                operation: digest_field(&v, "operation32")?,
                plan: digest_field(&v, "planDigest32")?,
                purpose: digest_field(&v, "purposeDigest32")?,
            })
        })();
        match parsed {
            Ok(r) => self.control.mutate(Mutation::Reserve(r)),
            Err(e) => Promise::reject(&e),
        }
    }
    #[wasm_bindgen(js_name = signedDepositOnce)]
    pub fn signed_deposit_once(&self, value: &str) -> Promise {
        let parsed = (|| {
            let v: serde_json::Value = bounded_json(value, 1024)?;
            if v.as_object().is_none_or(|o| o.len() != 2) {
                return Err(failure(Failure::Encoding));
            }
            Ok(state::SignedDeposit {
                transaction: digest_field(&v, "transaction32")?,
                wire: digest_field(&v, "wireDigest32")?,
            })
        })();
        match parsed {
            Ok(r) => self.control.mutate(Mutation::Signed(r)),
            Err(e) => Promise::reject(&e),
        }
    }
    pub fn close(&self) -> Promise {
        self.control.close()
    }
}
impl Drop for PlatformFollowerRecovery {
    fn drop(&mut self) {
        self.control.stop();
    }
}

// Fixed economic operations retain the actual native owner across every host await.
enum EconomicMutation {
    ObserveDeposit,
    Claim(Vec<u8>),
    Swipe,
    Refund,
    Sweep,
    SignSweep,
    Dispatch(state::EffectKind),
    Retry(state::EffectKind),
}
impl EconomicMutation {
    fn action(&self) -> &'static str {
        match self {
            Self::ObserveDeposit => "observe-deposit",
            Self::Claim(_) => "prepare-claim",
            Self::Swipe => "prepare-swipe",
            Self::Refund => "prepare-refund",
            Self::Sweep => "prepare-sweep",
            Self::SignSweep => "sign-sweep",
            Self::Dispatch(state::EffectKind::Claim) => "dispatch-claim",
            Self::Dispatch(state::EffectKind::Swipe) => "dispatch-swipe",
            Self::Dispatch(state::EffectKind::WowSweep) => "dispatch-wow-sweep",
            Self::Dispatch(state::EffectKind::Refund) => "dispatch-refund",
            Self::Retry(state::EffectKind::Claim) => "retry-claim",
            Self::Retry(state::EffectKind::Swipe) => "retry-swipe",
            Self::Retry(state::EffectKind::WowSweep) => "retry-wow-sweep",
            Self::Retry(state::EffectKind::Refund) => "retry-refund",
        }
    }
    fn frame(&self) -> &[u8] {
        match self {
            Self::Claim(frame) => frame,
            _ => &[],
        }
    }
}
fn economic_kind(kind: state::EffectKind) -> &'static str {
    match kind {
        state::EffectKind::Claim => "claim",
        state::EffectKind::Swipe => "swipe",
        state::EffectKind::WowSweep => "wow-sweep",
        state::EffectKind::Refund => "refund",
    }
}
fn economic_dispatch_kind(name: &str) -> std::result::Result<state::EffectKind, JsValue> {
    match name {
        "claim" => Ok(state::EffectKind::Claim),
        "swipe" => Ok(state::EffectKind::Swipe),
        "wow-sweep" => Ok(state::EffectKind::WowSweep),
        "refund" => Ok(state::EffectKind::Refund),
        _ => Err(failure(Failure::Reserved)),
    }
}
fn economic_operation(
    action: &str,
    frame: &JsValue,
) -> std::result::Result<EconomicMutation, JsValue> {
    if action == "prepare-claim" {
        return Ok(EconomicMutation::Claim(wire(frame)?));
    }
    if !frame.is_undefined() && !frame.is_null() {
        return Err(failure(Failure::Encoding));
    }
    match action {
        "observe-deposit" => Ok(EconomicMutation::ObserveDeposit),
        "prepare-swipe" => Ok(EconomicMutation::Swipe),
        "prepare-refund" => Ok(EconomicMutation::Refund),
        "prepare-sweep" => Ok(EconomicMutation::Sweep),
        "sign-sweep" => Ok(EconomicMutation::SignSweep),
        "dispatch-claim" => Ok(EconomicMutation::Dispatch(state::EffectKind::Claim)),
        "dispatch-swipe" => Ok(EconomicMutation::Dispatch(state::EffectKind::Swipe)),
        "dispatch-wow-sweep" => Ok(EconomicMutation::Dispatch(state::EffectKind::WowSweep)),
        "dispatch-refund" => Ok(EconomicMutation::Dispatch(state::EffectKind::Refund)),
        "retry-claim" => Ok(EconomicMutation::Retry(state::EffectKind::Claim)),
        "retry-swipe" => Ok(EconomicMutation::Retry(state::EffectKind::Swipe)),
        "retry-wow-sweep" => Ok(EconomicMutation::Retry(state::EffectKind::WowSweep)),
        "retry-refund" => Ok(EconomicMutation::Retry(state::EffectKind::Refund)),
        _ => Err(failure(Failure::Reserved)),
    }
}
fn economic_identity(
    owner: &mut NativeRecovery,
    op: &EconomicMutation,
) -> std::result::Result<Option<(String, String)>, JsValue> {
    let (EconomicMutation::Dispatch(kind) | EconomicMutation::Retry(kind)) = op else { return Ok(None) };
    let value = owner.effect_identity(*kind).map_err(failure)?;
    let digest = value["wireDigest32"]
        .as_str()
        .ok_or_else(|| failure(Failure::Encoding))?;
    let local = value["localId"]
        .as_str()
        .ok_or_else(|| failure(Failure::Encoding))?;
    Ok(Some((digest.to_owned(), local.to_owned())))
}
fn economic_binding(
    metadata: &str,
    request: &str,
    op: &EconomicMutation,
    identity: &Option<(String, String)>,
) -> [u8; 32] {
    parts_digest(&[
        b"Smirk/native-follower/economic-action/v1\0".to_vec(),
        op.action().as_bytes().to_vec(),
        metadata.as_bytes().to_vec(),
        request.as_bytes().to_vec(),
        op.frame().to_vec(),
        identity
            .as_ref()
            .map_or_else(Vec::new, |v| v.0.as_bytes().to_vec()),
        identity
            .as_ref()
            .map_or_else(Vec::new, |v| v.1.as_bytes().to_vec()),
    ])
}
async fn economic_source(
    value: std::result::Result<Promise, JsValue>,
    maximum: u32,
) -> std::result::Result<String, JsValue> {
    let value = JsFuture::from(value?).await?;
    let raw = text(&value, maximum)?;
    if raw.is_empty() || raw.len() > maximum as usize {
        return Err(failure(Failure::Encoding));
    }
    Ok(raw)
}
fn economic_outcome(
    value: &JsValue,
    kind: &str,
    digest: &str,
    local_id: &str,
) -> std::result::Result<state::Outcome, JsValue> {
    exact(
        value,
        &["schema", "kind", "wireDigest32", "localId", "outcome"],
    )?;
    if field(value, "schema")?.as_f64() != Some(1.0)
        || field(value, "kind")?.as_string().as_deref() != Some(kind)
        || field(value, "wireDigest32")?.as_string().as_deref() != Some(digest)
        || field(value, "localId")?.as_string().as_deref() != Some(local_id)
    {
        return Err(failure(Failure::Identity));
    }
    match field(value, "outcome")?.as_string().as_deref() {
        Some("submitted") => Ok(state::Outcome::Submitted),
        Some("unknown") => Ok(state::Outcome::Unknown),
        _ => Err(failure(Failure::Identity)),
    }
}
impl RecoveryControl {
    fn economic_current(
        &self,
        owner: &mut NativeRecovery,
        grant: &JsValue,
    ) -> std::result::Result<String, JsValue> {
        if self.closed.get() || self.closing.borrow().is_some() {
            return Err(failure(Failure::Revoked));
        }
        self.parent_current()?;
        let metadata = owner.metadata().map_err(failure)?;
        observe_economic_action(&self.host, grant)?;
        if self.closed.get() || self.closing.borrow().is_some() {
            return Err(failure(Failure::Revoked));
        }
        Ok(metadata)
    }
    fn economic(self: &Rc<Self>, capability: &JsValue, op: EconomicMutation) -> Promise {
        let _entry = match self.enter() {
            Ok(entry) => entry,
            Err(error) => return Promise::reject(&error),
        };
        if let Err(error) = self.check() {
            return Promise::reject(&error);
        }
        let claimed = (|| {
            let (metadata, request, identity) = {
                let mut held = self
                    .owner
                    .try_borrow_mut()
                    .map_err(|_| failure(Failure::Busy))?;
                let owner = held.as_mut().ok_or_else(|| failure(Failure::Busy))?;
                let request = owner.wow_request().map_err(failure)?;
                if matches!(op, EconomicMutation::Sweep) && request["realGlobalIndex"].is_null() {
                    return Err(failure(Failure::Reserved));
                }
                (
                    owner.metadata().map_err(failure)?,
                    public_json(&request)?,
                    economic_identity(owner, &op)?,
                )
            };
            let binding = hex::encode(economic_binding(&metadata, &request, &op, &identity));
            let grant = claim_economic_action(&self.host, capability, op.action(), &binding)?;
            self.check()?;
            Ok((grant, request, identity))
        })();
        let (grant, request, identity) = match claimed {
            Ok(grant) => grant,
            Err(error) => return Promise::reject(&error),
        };
        let Some(mut owner) = self.owner.borrow_mut().take() else {
            return Promise::reject(&failure(Failure::Busy));
        };
        let c = Rc::clone(self);
        let promise = future_to_promise(async move {
            let result=async {
                c.economic_current(&mut owner,&grant)?;
                match op {
                    EconomicMutation::ObserveDeposit=>{
                        let wow=economic_source(observe_economic_wow(&c.host,&grant,&request),8*1024*1024).await?;
                        c.economic_current(&mut owner,&grant)?;
                        owner.observe_deposit(wow.as_bytes()).await.map_err(failure)?;
                    }
                    EconomicMutation::SignSweep=>owner.sign_sweep().await.map_err(failure)?,
                    op=>{
                        let ltc_request=public_json(&owner.ltc_request().map_err(failure)?)?;
                        let ltc=economic_source(observe_economic_ltc(&c.host,&grant,&ltc_request),u32::try_from(follower_funding::MAX_SOURCE_BYTES).map_err(|_|failure(Failure::Encoding))?).await?;
                        c.economic_current(&mut owner,&grant)?;
                        let wow=economic_source(observe_economic_wow(&c.host,&grant,&request),8*1024*1024).await?;
                        c.economic_current(&mut owner,&grant)?;
                        let retry = matches!(&op, EconomicMutation::Retry(_));
                        match op {
                            EconomicMutation::Claim(frame)=>owner.prepare_claim(&frame,ltc.as_bytes(),wow.as_bytes()).await.map_err(failure)?,
                            EconomicMutation::Swipe=>owner.prepare_swipe(ltc.as_bytes(),wow.as_bytes()).await.map_err(failure)?,
                            EconomicMutation::Refund=>owner.prepare_refund(ltc.as_bytes(),wow.as_bytes()).await.map_err(failure)?,
                            EconomicMutation::Sweep=>owner.prepare_sweep(ltc.as_bytes(),wow.as_bytes()).await.map_err(failure)?,
                            EconomicMutation::Dispatch(kind) | EconomicMutation::Retry(kind)=>{
                                let digest=if retry {owner.retry_effect(kind,ltc.as_bytes(),wow.as_bytes()).await} else {owner.begin_effect(kind,ltc.as_bytes(),wow.as_bytes()).await}.map_err(failure)?;
                                c.economic_current(&mut owner,&grant)?;
                                let envelope=owner.take_effect(kind,digest).map_err(failure)?;
                                let kind=economic_kind(envelope.kind);let digest=hex::encode(envelope.digest);
                                let bytes=Zeroizing::new(envelope.into_wire());
                                let local_id=if kind=="wow-sweep" {digest.clone()} else {let tx:bitcoin::Transaction=bitcoin::consensus::deserialize(&bytes).map_err(|_|failure(Failure::Encoding))?;tx.compute_txid().to_string()};
                                if identity.as_ref()!=Some(&(digest.clone(),local_id.clone())) {return Err(failure(Failure::Identity));}
                                let transfer=Transfer(Uint8Array::from(bytes.as_slice()));
                                // Intent and the native freshness latch are consumed before the fixed transport.
                                let sent=async {let response=JsFuture::from(dispatch_economic_effect(&c.host,&grant,kind,&transfer.0,&digest,&local_id)?).await?;economic_outcome(&response,kind,&digest,&local_id)}.await;
                                let outcome=sent.as_ref().copied().unwrap_or(state::Outcome::Unknown);
                                let finished=owner.finish_effect(economic_dispatch_kind(kind)?,outcome).await;
                                if let Err(primary)=sent {
                                    if let Err(cleanup)=finished {c.retained_cleanup.replace(Some(cleanup));}
                                    return Err(primary);
                                }
                                finished.map_err(failure)?;
                                let metadata=c.economic_current(&mut owner,&grant)?;
                                return public_json(&serde_json::json!({"schema":1,"kind":kind,"wireDigest32":digest,"localId":local_id,"outcome":if outcome==state::Outcome::Submitted {"submitted"}else{"unknown"},"metadataJson":metadata})).map(JsValue::from);
                            }
                            EconomicMutation::SignSweep|EconomicMutation::ObserveDeposit=>unreachable!(),
                        }
                    }
                }
                c.economic_current(&mut owner,&grant).map(JsValue::from)
            }.await;
            match result {
                Ok(value) => {
                    c.owner.replace(Some(owner));
                    c.active.borrow_mut().take();
                    Ok(value)
                }
                Err(primary) => {
                    c.stop();
                    if let Err(cleanup) = owner.close().await {
                        if c.retained_cleanup.borrow().is_none() {
                            c.retained_cleanup.replace(Some(cleanup.primary));
                        }
                    }
                    c.active.borrow_mut().take();
                    Err(primary)
                }
            }
        });
        self.active.replace(Some(promise.clone()));
        promise
    }
}
#[wasm_bindgen]
impl PlatformFollowerRecovery {
    #[wasm_bindgen(js_name=ltcRequest)]
    pub fn ltc_request(&self) -> std::result::Result<String, JsValue> {
        public_json(&self.control.read(NativeRecovery::ltc_request)?)
    }
    #[wasm_bindgen(js_name=observeClaimCredit)]
    pub fn observe_claim_credit(&self, raw: &str) -> std::result::Result<String, JsValue> {
        if raw.len() > 2 * 1024 * 1024 { return Err(failure(Failure::Encoding)); }
        let _entry = self.control.enter()?;
        if self.control.closed.get() || self.control.closing.borrow().is_some() || self.control.active.borrow().is_some() {
            return Err(failure(Failure::Revoked));
        }
        let receipt = self.claim_credit.borrow();
        let receipt = receipt.as_ref().ok_or_else(|| failure(Failure::Reserved))?;
        public_json(&receipt.observe(raw.as_bytes()).map_err(failure)?)
    }
    #[wasm_bindgen(js_name=previewAction)]
    pub fn preview_action(
        &self,
        action: &str,
        frame: &JsValue,
    ) -> std::result::Result<String, JsValue> {
        let op = economic_operation(action, frame)?;
        if let EconomicMutation::Claim(frame) = &op {
            if !self.control.read(|owner| owner.release_for_trade(frame))? {
                return Ok("unrelated-release".into());
            }
        }
        if matches!(&op, EconomicMutation::Dispatch(state::EffectKind::Claim) | EconomicMutation::Retry(state::EffectKind::Claim)) {
            let receipt = self.control.read(NativeRecovery::claim_credit_receipt)?;
            self.claim_credit.replace(Some(receipt));
        }
        let (metadata, request, identity) = self.control.read(|owner| {
            let identity = match &op {
                EconomicMutation::Dispatch(kind) => Some(owner.effect_identity(*kind)?),
                _ => None,
            };
            Ok((owner.metadata()?, owner.wow_request()?, identity))
        })?;
        if matches!(op, EconomicMutation::Sweep) && request["realGlobalIndex"].is_null() {
            return Err(failure(Failure::Reserved));
        }
        let identity = identity
            .map(|value| {
                Ok::<_, JsValue>((
                    value["wireDigest32"]
                        .as_str()
                        .ok_or_else(|| failure(Failure::Encoding))?
                        .to_owned(),
                    value["localId"]
                        .as_str()
                        .ok_or_else(|| failure(Failure::Encoding))?
                        .to_owned(),
                ))
            })
            .transpose()?;
        let request = public_json(&request)?;
        let binding = economic_binding(&metadata, &request, &op, &identity);
        public_json(
            &serde_json::json!({"schema":1,"action":op.action(),"bindingDigest32":hex::encode(binding),"metadataDigest32":hex::encode(Sha256::digest(metadata.as_bytes())),"frameDigest32":if op.frame().is_empty(){None}else{Some(hex::encode(Sha256::digest(op.frame())))},"wowRequestJson":request,"wireDigest32":identity.as_ref().map(|v|&v.0),"localId":identity.as_ref().map(|v|&v.1)}),
        )
    }
    #[wasm_bindgen(js_name=observeDeposit)]
    pub fn observe_deposit(&self, capability: &JsValue) -> Promise {
        self.control
            .economic(capability, EconomicMutation::ObserveDeposit)
    }
    #[wasm_bindgen(js_name=prepareClaim)]
    pub fn prepare_claim(&self, capability: &JsValue, frame: &JsValue) -> Promise {
        match wire(frame) {
            Ok(frame) => self
                .control
                .economic(capability, EconomicMutation::Claim(frame)),
            Err(error) => Promise::reject(&error),
        }
    }
    #[wasm_bindgen(js_name=prepareRefund)]
    pub fn prepare_refund(&self, capability: &JsValue) -> Promise {
        self.control.economic(capability, EconomicMutation::Refund)
    }
    #[wasm_bindgen(js_name=prepareSwipe)]
    pub fn prepare_swipe(&self, capability: &JsValue) -> Promise {
        self.control.economic(capability, EconomicMutation::Swipe)
    }
    #[wasm_bindgen(js_name=prepareSweep)]
    pub fn prepare_sweep(&self, capability: &JsValue) -> Promise {
        self.control.economic(capability, EconomicMutation::Sweep)
    }
    #[wasm_bindgen(js_name=signSweep)]
    pub fn sign_sweep(&self, capability: &JsValue) -> Promise {
        self.control
            .economic(capability, EconomicMutation::SignSweep)
    }
    #[wasm_bindgen(js_name=dispatchPreparedRecovery)]
    pub fn dispatch_prepared_recovery(&self, capability: &JsValue, kind: &str) -> Promise {
        let (retry, name) = kind.strip_prefix("retry-").map_or((false, kind), |v| (true, v));
        match economic_dispatch_kind(name) {
            Ok(kind) => self.control.economic(capability, if retry { EconomicMutation::Retry(kind) } else { EconomicMutation::Dispatch(kind) }),
            Err(error) => Promise::reject(&error),
        }
    }
}
