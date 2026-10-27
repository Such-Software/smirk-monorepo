//! Original-session recovery bridge. Secret Watch custody reaches only the fixed host import.
use super::*;
use crate::basicswap::protocol_vault_async::{
    follower_recovery as recovery, owned_follower_recovery as economic,
    state_follower_recovery as state,
};

#[wasm_bindgen(raw_module = "@smirk/internal/protocol-bridge-host")]
extern "C" {
    #[wasm_bindgen(catch, js_name = registerFollowerRecoveryWatch)]
    fn register_watch(
        host: &JsValue,
        request: &str,
        view: &Uint8Array,
    ) -> std::result::Result<JsValue, JsValue>;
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
                control: Rc::new(RecoveryControl {
                    owner: RefCell::new(Some(owner)),
                    store,
                    parent,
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
    parent: Rc<Control>,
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
        available(&self.parent)?;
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
                c.parent.life.observe().map_err(Failure::Protocol)?;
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
            let result = if let Some(primary) = first.or(second) {
                let error = failure(primary);
                if first.is_some() {
                    if let Some(extra) = second {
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
    control: Rc<RecoveryControl>,
}
#[wasm_bindgen]
impl PlatformFollowerRecovery {
    pub fn metadata(&self) -> std::result::Result<String, JsValue> {
        self.control
            .read(|owner| Ok(owner.archive()?.metadata_json))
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
        public_json(&self.control.read(NativeRecovery::funding_ltc_request)?)
    }
    #[wasm_bindgen(js_name = fundingCurrent)]
    pub fn funding_current(&self) -> std::result::Result<(), JsValue> {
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
