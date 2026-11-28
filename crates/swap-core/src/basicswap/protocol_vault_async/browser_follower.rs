//! Capability-bound follower facade. Recovery I/O requires its separate feature.
use super::{
    browser_store::{BrowserFencedStore, BrowserLiveContext},
    fenced_outbox::FencedOutboxStore,
    owned_follower::{self as owned, Context as FollowerContext},
    requester_owner_keys::RequesterBinding,
    *,
};
use crate::basicswap::{
    outbox::owned_offer::{OwnerContext, OwnerObservation},
    outbox::owned_requester::Frame,
    Error, MAX_EVENT_BYTES,
};
use futures::future::{AbortHandle, Abortable};
use js_sys::{
    Array, ArrayBuffer, BigInt, JsString, Promise, Reflect, SharedArrayBuffer, Uint8Array,
};
use rand_core::OsRng;
use wasm_bindgen::{prelude::*, JsCast};
use wasm_bindgen_futures::{future_to_promise, JsFuture};

#[wasm_bindgen(raw_module = "@smirk/internal/protocol-owner")]
extern "C" {
    #[wasm_bindgen(catch,js_name=claimFollowerOwner)]
    fn claim_owner(capability: &JsValue) -> std::result::Result<JsValue, JsValue>;
    #[wasm_bindgen(catch,js_name=claimInitialActiveFollowerOwner)]
    fn claim_active_owner(capability: &JsValue) -> std::result::Result<JsValue, JsValue>;
    #[wasm_bindgen(catch,js_name=claimFollowerStage)]
    fn claim_stage(
        capability: &JsValue,
        action: &str,
        binding: &str,
    ) -> std::result::Result<JsValue, JsValue>;
    #[wasm_bindgen(catch,js_name=observeFollowerStage)]
    fn observe_stage(scope: &JsValue) -> std::result::Result<JsValue, JsValue>;
    #[wasm_bindgen(catch,js_name=claimFollowerSibling)]
    fn claim_sibling(
        host: &JsValue,
        session: &str,
        namespace: &str,
        intent: &str,
        deadline: &str,
        origin: &JsValue,
    ) -> std::result::Result<JsValue, JsValue>;
}
pub(super) struct ImportedFollowerClaim {
    text: String,
}
impl ImportedFollowerClaim {
    pub(super) fn into_text(self) -> String {
        self.text
    }
}
fn field(v: &JsValue, key: &str) -> std::result::Result<JsValue, JsValue> {
    Reflect::get(v, &key.into()).map_err(|_| refused("follower field refused"))
}
fn exact(v: &JsValue, names: &[&str]) -> std::result::Result<(), JsValue> {
    let keys = Reflect::own_keys(v).map_err(|_| refused("follower object refused"))?;
    if keys.length() != u32::try_from(names.len()).map_err(|_| refused("follower schema bounds"))?
        || names
            .iter()
            .any(|name| !keys.iter().any(|v| v.as_string().as_deref() == Some(name)))
    {
        return Err(refused("follower schema refused"));
    }
    Ok(())
}
fn text(v: &JsValue, maximum: u32) -> std::result::Result<String, JsValue> {
    if !v.is_string() || v.unchecked_ref::<JsString>().length() > maximum {
        return Err(refused("follower text bounds"));
    }
    v.as_string()
        .ok_or_else(|| refused("follower text refused"))
}
fn integer(v: JsValue) -> std::result::Result<u64, JsValue> {
    v.dyn_into::<BigInt>()
        .ok()
        .and_then(|n| u64::try_from(n).ok())
        .ok_or_else(|| refused("follower integer refused"))
}
fn number(s: &str) -> std::result::Result<u64, JsValue> {
    if s.is_empty()
        || s.len() > 20
        || (s.len() > 1 && s.starts_with('0'))
        || !s.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(refused("follower integer encoding refused"));
    }
    s.parse().map_err(|_| refused("follower integer overflow"))
}
fn wire(v: &JsValue) -> std::result::Result<Vec<u8>, JsValue> {
    if !ArrayBuffer::is_view(v) {
        return Err(refused("follower frame type"));
    }
    let a = v
        .clone()
        .dyn_into::<Uint8Array>()
        .map_err(|_| refused("follower frame type"))?;
    if a.length() == 0
        || a.length()
            > u32::try_from(MAX_EVENT_BYTES).map_err(|_| refused("follower frame bounds"))?
        || a.buffer().is_instance_of::<SharedArrayBuffer>()
    {
        return Err(refused("follower frame bounds"));
    }
    Ok(a.to_vec())
}
fn frames(accept: &JsValue, splits: &JsValue) -> std::result::Result<Vec<Vec<u8>>, JsValue> {
    if !Array::is_array(splits) {
        return Err(refused("follower split type"));
    }
    let parts = Array::from(splits);
    if parts.length() != 4 {
        return Err(refused("follower split count"));
    }
    let mut out = Vec::with_capacity(5);
    out.push(wire(accept)?);
    for part in parts.iter() {
        out.push(wire(&part)?);
    }
    Ok(out)
}
struct Transfer(Uint8Array);
impl Drop for Transfer {
    fn drop(&mut self) {
        self.0.fill(0, 0, self.0.length());
    }
}
fn root(v: JsValue) -> std::result::Result<Zeroizing<[u8; 32]>, JsValue> {
    let t = Transfer(
        v.dyn_into::<Uint8Array>()
            .map_err(|_| refused("follower root transfer refused"))?,
    );
    if t.0.length() != 32 || t.0.buffer().is_instance_of::<SharedArrayBuffer>() {
        return Err(refused("follower root transfer bounds"));
    }
    let mut out = Zeroizing::new([0; 32]);
    t.0.copy_to(out.as_mut());
    if *out == [0; 32] {
        return Err(refused("follower root transfer identity"));
    }
    Ok(out)
}
fn refused(cause: &str) -> JsValue {
    let v = js_sys::Object::new();
    let _ = Reflect::set(&v, &"kind".into(), &"Refused".into());
    let _ = Reflect::set(&v, &"cause".into(), &cause.into());
    v.into()
}
fn failure(error: Failure) -> JsValue {
    match error {
        Failure::Protocol(e) => refused(e.0),
        Failure::Busy => refused("follower busy"),
        Failure::Revoked => refused("follower owner revoked"),
        Failure::Clock => refused("follower deadline expired"),
        Failure::Poisoned => refused("follower operation terminal"),
        Failure::Storage(StoreError::OutcomeUnknown(_)) => {
            let v = refused("follower storage outcome unknown");
            let _ = Reflect::set(&v, &"kind".into(), &"OutcomeUnknown".into());
            v
        }
        Failure::Storage(StoreError::ConfirmedNotWritten(_, store::NotWritten::NotSubmitted)) => {
            refused("follower storage not submitted")
        }
        Failure::Storage(StoreError::ConfirmedNotWritten(_, store::NotWritten::TerminalAbort)) => {
            refused("follower storage terminal abort")
        }
        Failure::Storage(StoreError::Conflict) => refused("follower storage conflict"),
        Failure::Storage(StoreError::LeaseLost) => refused("follower storage lease lost"),
        Failure::Reserved => refused("follower phase refused"),
        Failure::Readback => refused("follower readback differs"),
        // The public cause stays in the closed catalog the wallet admits; the variant that
        // actually refused goes to the console so a live run names the failing check.
        other => {
            warn(&format!(
                "[native-follower] follower original association differs: {}",
                catch_all_detail(other)
            ));
            refused("follower original association differs")
        }
    }
}
/// Variant name only. No field of a catch-all variant carries key material, but the
/// diagnostic is kept to fixed names so it never becomes a channel for one.
fn catch_all_detail(error: Failure) -> &'static str {
    match error {
        Failure::NotInitialized => "not initialized",
        Failure::AlreadyInitialized => "already initialized",
        Failure::Identity => "identity",
        Failure::Statement => "statement",
        Failure::Revision => "revision",
        Failure::Encoding => "encoding",
        Failure::Entropy => "entropy",
        Failure::RoleAlias => "role alias",
        Failure::Ack => "ack",
        Failure::OperationFinished => "operation finished",
        Failure::Storage(_) => "storage",
        _ => "other",
    }
}
#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = console)]
    fn warn(message: &str);
}
fn json(v: &serde_json::Value) -> std::result::Result<JsValue, JsValue> {
    serde_json::to_string(v)
        .map(|s| JsValue::from_str(&s))
        .map_err(|_| refused("follower public encoding refused"))
}
fn cutoff(v: &serde_json::Value) -> std::result::Result<Option<u64>, JsValue> {
    let mut until = None;
    for name in ["validUntil", "expires"] {
        if let Some(value) = v.get(name) {
            let n = number(
                value
                    .as_str()
                    .ok_or_else(|| refused("follower projection deadline refused"))?,
            )?;
            until = Some(until.map_or(n, |old: u64| old.min(n)));
        }
    }
    if let Some(values) = v.get("frames") {
        for value in values
            .as_array()
            .ok_or_else(|| refused("follower frame projection refused"))?
        {
            if let Some(n) = cutoff(value)? {
                until = Some(until.map_or(n, |old| old.min(n)));
            }
        }
    }
    Ok(until)
}
fn project(life: &Lifetime, value: &serde_json::Value) -> std::result::Result<String, JsValue> {
    let encoded = serde_json::to_string(value)
        .map_err(|_| refused("follower projection encoding refused"))?;
    let now = life.observe().map_err(|e| refused(e.0))?.now;
    if cutoff(value)?.is_some_and(|until| now >= until) {
        return Err(refused("follower projection expired"));
    }
    Ok(encoded)
}
fn frame(f: &Frame, tag: &str) -> serde_json::Value {
    serde_json::json!({"schema":1,"tag":tag,"wire":f.wire,"id":hex::encode(f.id),"eventId":hex::encode(f.event),
    "sent":f.sent.to_string(),"expires":f.expires.to_string(),"validUntil":f.valid_until.to_string(),"fundingReady":false})
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StageReceipt {
    schema: u8,
    session32: String,
    generation: String,
    descriptor: String,
    action: String,
    input_digest32: String,
    deadline: String,
}
struct Stage {
    scope: JsValue,
    action: String,
    input: String,
    deadline: u64,
    last_now: Cell<u64>,
    last_mono: Cell<u64>,
}
// Both variants originate in distinct fixed native imports. Forward-only
// operations must unwrap Forward before consulting their authority.
enum OriginalBinding {
    Forward(Rc<RequesterBinding>),
    #[cfg(feature="browser-owned-reverse")]
    Reverse(Rc<super::reverse_import::MakerBinding>),
}
impl OriginalBinding {
    fn chain_pair(&self)->crate::basicswap::Result<crate::basicswap::chain_pair::ChainPair> {
        match self {
            Self::Forward(v)=>crate::basicswap::chain_pair::ChainPair::from_offer_ids(v.terms().coin_from,v.terms().coin_to).map(|v|v.0),
            #[cfg(feature="browser-owned-reverse")]
            Self::Reverse(v)=>Ok(v.context().descriptor().direction()?.pair()),
        }
    }
    // The reverse feature adds a genuinely fallible origin branch to this shared contract.
    #[cfg_attr(not(feature="browser-owned-reverse"),allow(clippy::unnecessary_wraps))]
    fn forward(&self)->crate::basicswap::Result<&Rc<RequesterBinding>> {
        match self {Self::Forward(v)=>Ok(v),#[cfg(feature="browser-owned-reverse")]
            Self::Reverse(_)=>Err(Error("reverse responder cannot create requester connection"))}
    }
    fn namespace(&self)->[u8;32] {match self {Self::Forward(v)=>v.namespace(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>v.context().namespace()}}
    fn session(&self)->[u8;32] {match self {Self::Forward(v)=>v.session(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>v.context().session()}}
    fn generation(&self)->u64 {match self {Self::Forward(v)=>v.generation(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>v.context().generation()}}
    fn deadline(&self)->u64 {match self {Self::Forward(v)=>v.deadline(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>v.context().deadline()}}
    fn approval(&self)->[u8;32] {match self {Self::Forward(v)=>v.descriptor().approval(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>v.context().descriptor().approval()}}
    fn descriptor_json(&self)->crate::basicswap::Result<String> {match self {Self::Forward(v)=>v.descriptor().json(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>v.context().descriptor().json()}}
    fn active_policy_commitment(&self)->Option<[u8;32]> {match self {Self::Forward(v)=>v.active_policy_commitment(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>Some(v.initial_commitment())}}
    fn original_active(&self)->bool {self.active_policy_commitment().is_some()}
}
struct Lifetime {
    binding: OriginalBinding,
    store: FencedOutboxStore<BrowserFencedStore>,
    live: BrowserLiveContext,
    host: JsValue,
    closed: Cell<bool>,
    initialized: Cell<bool>,
    stage: RefCell<Option<Rc<Stage>>>,
    protocol: RefCell<Option<BrowserFencedStore>>,
    #[cfg(feature = "browser-owned-follower-recovery")]
    protocol_host: RefCell<Option<JsValue>>,
    #[cfg(feature = "browser-owned-follower-recovery")]
    recovery_stores: RefCell<Vec<BrowserFencedStore>>,
}
impl Lifetime {
    fn completion_budget_seconds(&self)->crate::basicswap::Result<u64> {
        Ok(ltc_evidence::completion_budget_seconds(self.binding.chain_pair()?))
    }
    fn stage_current(&self) -> crate::basicswap::Result<u64> {
        let stage = self
            .stage
            .borrow()
            .clone()
            .ok_or(Error("follower active stage missing"))?;
        let result = (|| -> std::result::Result<u64, JsValue> {
            let v = match &self.binding {
                OriginalBinding::Forward(_)=>observe_stage(&stage.scope),
                #[cfg(feature="browser-owned-reverse")]
                OriginalBinding::Reverse(_)=>reverse::observe_stage(&stage.scope),
            }.map_err(|_| refused("follower stage scope refused"))?;
            exact(
                &v,
                &[
                    "schema",
                    "session32",
                    "generation",
                    "action",
                    "inputDigest32",
                    "now",
                    "monotonicMs",
                    "deadline",
                ],
            )?;
            let now = integer(field(&v, "now")?)?;
            let mono = integer(field(&v, "monotonicMs")?)?;
            if field(&v, "schema")?.as_f64() != Some(1.0)
                || text(&field(&v, "session32")?, 64)? != hex::encode(self.binding.session())
                || integer(field(&v, "generation")?)? != self.binding.generation()
                || text(&field(&v, "action")?, 32)? != stage.action
                || text(&field(&v, "inputDigest32")?, 64)? != stage.input
                || integer(field(&v, "deadline")?)? != stage.deadline
                || now >= stage.deadline
                || now < stage.last_now.get()
                || mono < stage.last_mono.get()
                || self.closed.get()
            {
                return Err(refused("follower stage differs or expired"));
            }
            stage.last_now.set(now);
            stage.last_mono.set(mono);
            Ok(now)
        })();
        result.map_err(|_| Error("follower stage differs or expired"))
    }
    fn activate(
        &self,
        cap: &JsValue,
        action: &str,
        input: [u8; 32],
    ) -> std::result::Result<(), JsValue> {
        self.observe().map_err(|e| refused(e.0))?;
        if self.stage.borrow().is_some() {
            return Err(refused("follower stage already active"));
        }
        let value = match &self.binding {
            OriginalBinding::Forward(_)=>claim_stage(cap, action, &hex::encode(input)),
            #[cfg(feature="browser-owned-reverse")]
            OriginalBinding::Reverse(_)=>reverse::claim_stage(cap, action, &hex::encode(input)),
        }.map_err(|_| refused("follower stage capability refused"))?;
        exact(&value, &["schema", "claim", "scope"])?;
        if field(&value, "schema")?.as_f64() != Some(1.0) {
            return Err(refused("follower stage schema"));
        }
        let receipt: StageReceipt = serde_json::from_str(&text(&field(&value, "claim")?, 8192)?)
            .map_err(|_| refused("follower stage receipt refused"))?;
        let deadline = number(&receipt.deadline)?;
        let now = self.live.observe().map_err(failure)?.now;
        if receipt.schema != 1
            || receipt.session32 != hex::encode(self.binding.session())
            || receipt.generation != self.binding.generation().to_string()
            || receipt.descriptor != self.binding.descriptor_json().map_err(|e| refused(e.0))?
            || receipt.action != action
            || receipt.input_digest32 != hex::encode(input)
            || deadline <= now
            || deadline > self.binding.deadline()
            || deadline
                > now
                    .checked_add(30)
                    .ok_or_else(|| refused("follower stage clock overflow"))?
        {
            return Err(refused("follower stage binding differs"));
        }
        self.stage.replace(Some(Rc::new(Stage {
            scope: field(&value, "scope")?,
            action: action.into(),
            input: receipt.input_digest32,
            deadline,
            last_now: Cell::new(0),
            last_mono: Cell::new(0),
        })));
        if let Err(error) = self.stage_current() {
            self.stage.borrow_mut().take();
            return Err(refused(error.0));
        }
        Ok(())
    }
}
impl OwnerContext for Lifetime {
    fn observe(&self) -> crate::basicswap::Result<OwnerObservation> {
        if self.closed.get() || !self.store.active() {
            return Err(Error("follower owner revoked"));
        }
        let base = self
            .live
            .observe()
            .map_err(|_| Error("follower original custody differs"))?;
        if base.session != self.binding.session()
            || base.generation != self.binding.generation()
            || base.now >= self.binding.deadline()
        {
            return Err(Error("follower original custody differs"));
        }
        if self.initialized.get() {
            self.store.check_authority()?;
        }
        let now = if self.stage.borrow().is_some() {
            self.stage_current()?
        } else {
            base.now
        };
        if now < base.now || self.closed.get() {
            return Err(Error("follower original clock differs"));
        }
        Ok(OwnerObservation {
            scope: self.binding.namespace(),
            approval: self.binding.approval(),
            generation: base.generation,
            now,
            active: true,
        })
    }
}
impl FollowerContext for Lifetime {
    fn revoke(&self) {
        self.closed.set(true);
        #[cfg(feature = "browser-owned-follower-recovery")]
        for store in self.recovery_stores.borrow().iter() { store.revoke(); }
        self.store.revoke();
        if let Some(store) = self.protocol.borrow().as_ref() {
            store.revoke();
        }
    }
}
type NativeOwner =
    owned::Owner<FencedOutboxStore<BrowserFencedStore>, BrowserFencedStore, Lifetime, OsRng>;
#[derive(Clone, Copy)]
struct Msg3Exposure { input: [u8;32], binding: [u8;32], until: u64 }
enum Exposure { Ordinary, Msg3(Msg3Exposure), Snapshot }
impl Exposure {
    fn accept(&self, completion_budget_seconds:u64, now: u64, until: Option<u64>, msg3: &RefCell<Option<Msg3Exposure>>, snapshot: &Cell<bool>) -> crate::basicswap::Result<()> {
        match self {
            Self::Msg3(first) if msg3.borrow().is_none() => {
                if now >= first.until { return Err(Error("follower projection expired")); }
                msg3.replace(Some(*first));
            }
            Self::Snapshot if !snapshot.get() => {
                let until = until.ok_or(Error("follower projection expired"))?;
                if now.checked_add(completion_budget_seconds)
                    .ok_or(Error("follower projection expired"))? >= until {
                    return Err(Error("follower projection expired"));
                }
                snapshot.set(true);
            }
            _ => {}
        }
        Ok(())
    }
}
fn parts_digest(frames: &[Vec<u8>]) -> [u8;32] {
    let mut h = Sha256::new();
    for bytes in frames { h.update((bytes.len() as u64).to_be_bytes()); h.update(bytes); }
    h.finalize().into()
}
struct Control {
    life: Rc<Lifetime>,
    owner: Rc<NativeOwner>,
    abort: RefCell<Option<AbortHandle>>,
    active: RefCell<Option<Promise>>,
    closing: RefCell<Option<Promise>>,
    activating: Cell<bool>,
    msg3_exposed: RefCell<Option<Msg3Exposure>>,
    snapshot_exposed: Cell<bool>,
}
impl Control {
    fn stop(&self) {
        self.life.revoke();
        if let Some(abort) = self.abort.borrow_mut().take() {
            abort.abort();
        }
        self.owner.close();
        self.life.stage.borrow_mut().take();
    }
    fn error(&self, error: Failure) -> JsValue {
        self.life
            .store
            .failure()
            .map_or_else(|| failure(error), |e| failure(Failure::Storage(e)))
    }
    fn run(
        self: &Rc<Self>,
        cap: &JsValue,
        action: &str,
        input: [u8; 32],
        exposure: Exposure,
        work: impl Future<Output = super::Result<serde_json::Value>> + 'static,
    ) -> Promise {
        if self.activating.get()
            || self.active.borrow().is_some()
            || self.closing.borrow().is_some()
        {
            return Promise::reject(&refused("follower busy or closed"));
        }
        self.activating.set(true);
        let activated = self.life.activate(cap, action, input);
        self.activating.set(false);
        if let Err(error) = activated {
            return Promise::reject(&error);
        }
        if self.life.closed.get() || self.closing.borrow().is_some() {
            self.life.stage.borrow_mut().take();
            return Promise::reject(&refused("follower owner revoked"));
        }
        let (handle, registration) = AbortHandle::new_pair();
        self.abort.replace(Some(handle));
        let c = Rc::clone(self);
        let promise = future_to_promise(async move {
            let result = match Abortable::new(work, registration).await {
                Ok(Ok(value)) => {
                    let until = cutoff(&value);
                    let value = json(&value);
                    match (until, value) {
                        (Ok(until), Ok(value)) => c
                            .life
                            .stage_current()
                            .and_then(|now| {
                                if until.is_some_and(|u| now >= u) {
                                    Err(Error("follower projection expired"))
                                } else {
                                    exposure.accept(c.life.completion_budget_seconds()?, now, until, &c.msg3_exposed, &c.snapshot_exposed)?;
                                    Ok(value)
                                }
                            })
                            .map_err(|e| refused(e.0)),
                        (Err(e), _) | (_, Err(e)) => Err(e),
                    }
                }
                Ok(Err(error)) => Err(c.error(error)),
                Err(_) => Err(refused("follower operation cancelled")),
            };
            c.abort.borrow_mut().take();
            c.life.stage.borrow_mut().take();
            c.active.borrow_mut().take();
            // An external close already owns this operation and waits for its terminal result.
            let external_close = c.closing.borrow().is_some();
            if result.is_err() && !external_close {
                let _ = JsFuture::from(c.close()).await;
            }
            result
        });
        self.active.replace(Some(promise.clone()));
        promise
    }
    fn close(self: &Rc<Self>) -> Promise {
        if let Some(value) = self.closing.borrow().as_ref() {
            return value.clone();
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
            let first = c.life.store.close().await;
            let protocol = c.life.protocol.borrow().clone();
            let second = if let Some(store) = protocol {
                store.quiesce_and_release().await
            } else {
                Ok(())
            };
            #[cfg(feature = "browser-owned-follower-recovery")]
            let second = {
                let stores = c.life.recovery_stores.borrow().clone();
                let mut result = second;
                for store in stores {
                    let next = store.quiesce_and_release().await;
                    result = result.and(next);
                }
                result
            };
            let result = first
                .and(second)
                .map(|()| JsValue::UNDEFINED)
                .map_err(|e| failure(Failure::Storage(e)));
            if let Some((resolve, reject)) = callbacks.borrow_mut().take() {
                match &result {
                    Ok(value) => {
                        let _ = resolve.call1(&JsValue::UNDEFINED, value);
                    }
                    Err(error) => {
                        let _ = reject.call1(&JsValue::UNDEFINED, error);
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
pub struct PlatformOwnedFollower {
    control: Rc<Control>,
}
/// One-use native proof for the actual forward requester and its committed protocol child.
/// JavaScript cannot construct this object or substitute a different native owner.
#[cfg(feature = "browser-owned-follower-recovery")]
#[wasm_bindgen]
pub struct PlatformFollowerFundingOrigin {
    control: Rc<Control>,
    child: [u8; 32],
    deadline: u64,
    consumed: bool,
}
#[cfg(feature = "browser-owned-follower-recovery")]
#[wasm_bindgen]
impl PlatformFollowerFundingOrigin {
    #[wasm_bindgen(js_name=consumeWithActor)]
    pub fn consume_with_actor(&mut self, actor: &PlatformOwnedFollower, parent: &JsValue) -> std::result::Result<String, JsValue> {
        if self.consumed || !Rc::ptr_eq(&self.control, &actor.control) || !js_sys::Object::is(&self.control.life.host, parent) { return Err(refused("follower origin refused")); }
        self.control.life.observe().map_err(|error| failure(Failure::Protocol(error)))?;
        let binding = self.control.life.binding.forward().map_err(|e| refused(e.0))?;
        let active = binding.active_policy_commitment().ok_or_else(|| refused("follower origin refused"))?;
        let terms = binding.terms();
        let (fee_from, fee_to) = binding.fees();
        self.consumed = true;
        Ok(serde_json::json!({
            "schema":1,"kind":"forward-requester","codec":"owned-request-active-v1",
            "wallet32":hex::encode(binding.descriptor().wallet()),
            "approvalId32":hex::encode(binding.descriptor().approval_id()),
            "approval32":hex::encode(binding.descriptor().approval()),
            "backend32":hex::encode(binding.backend().map_err(|error| failure(Failure::Protocol(error)))?),
            "parentNamespace32":hex::encode(binding.namespace()),
            "parentSession32":hex::encode(binding.session()),
            "childSession32":hex::encode(self.child),
            "intent32":hex::encode(binding.intent_commitment()),
            "activePolicy32":hex::encode(active),"offerDigest32":hex::encode(binding.offer_digest()),
            "generation":binding.generation().to_string(),"deadline":self.deadline.to_string(),
            "protocol_version":terms.protocol_version.to_string(),"coin_from":terms.coin_from.to_string(),
            "coin_to":terms.coin_to.to_string(),"swap_type":terms.swap_type.to_string(),
            "amount_from":terms.amount_from.to_string(),"amount_to":terms.amount_to.to_string(),
            "fee_from":fee_from.to_string(),"fee_to":fee_to.to_string()
        }).to_string())
    }
}
#[wasm_bindgen]
impl PlatformOwnedFollower {
    #[wasm_bindgen(constructor)]
    pub fn new(capability: &JsValue) -> std::result::Result<Self, JsValue> {
        Self::from_claim(&claim_owner(capability).map_err(|_| refused("follower owner capability refused"))?, false)
    }
    #[wasm_bindgen(js_name=createInitialActive)]
    pub fn create_initial_active(capability: &JsValue) -> std::result::Result<Self, JsValue> {
        Self::from_claim(&claim_active_owner(capability).map_err(|_| refused("follower owner capability refused"))?, true)
    }
}
impl PlatformOwnedFollower {
    fn from_claim(input: &JsValue, active: bool) -> std::result::Result<Self, JsValue> {
        let key = root(field(input, "root")?)?;
        exact(input, &["schema", "claim", "host", "root"])?;
        if field(input, "schema")?.as_f64() != Some(1.0) {
            return Err(refused("follower owner schema"));
        }
        let binding = Rc::new(
            {
                let claim = ImportedFollowerClaim { text: text(&field(input, "claim")?, 160 * 1024)? };
                if active { RequesterBinding::from_initial_active_import(claim) }
                else { RequesterBinding::from_import(claim) }
            }.map_err(|e| refused(e.0))?,
        );
        let host = field(input, "host")?;
        let store = BrowserFencedStore::claim_follower_outbox(host.clone(), &binding)
            .map_err(|e| failure(Failure::Storage(e)))?;
        let life = Rc::new(Lifetime {
            store: FencedOutboxStore::new_follower(store.clone(), &binding),
            live: store.context(),
            host,
            closed: Cell::new(false),
            initialized: Cell::new(false),
            stage: RefCell::new(None),
            protocol: RefCell::new(None),
            #[cfg(feature = "browser-owned-follower-recovery")]
            protocol_host: RefCell::new(None),
            #[cfg(feature = "browser-owned-follower-recovery")]
            recovery_stores: RefCell::new(Vec::new()),
            binding: OriginalBinding::Forward(Rc::clone(&binding)),
        });
        life.observe().map_err(|e| {
            life.revoke();
            refused(e.0)
        })?;
        let owner = NativeOwner::new(
            life.store.clone(),
            Rc::clone(&binding),
            Rc::clone(&life),
            binding.protector(&key),
            binding.protocol_sibling(&key),
            OsRng,
        );
        Ok(Self {
            control: Rc::new(Control {
                life,
                owner,
                abort: RefCell::new(None),
                active: RefCell::new(None),
                closing: RefCell::new(None),
                activating: Cell::new(false),
                msg3_exposed: RefCell::new(None),
                snapshot_exposed: Cell::new(false),
            }),
        })
    }
}
#[wasm_bindgen]
impl PlatformOwnedFollower {
    #[wasm_bindgen(js_name=inspectOffer)]
    pub fn inspect_offer(input: &JsValue) -> std::result::Result<String, JsValue> {
        let bytes = wire(input)?;
        owned::inspect_offer(&bytes, || {
            let now = js_sys::Date::now() / 1000.0;
            if !now.is_finite() || !(0.0..=9_007_199_254_740_991.0).contains(&now) {
                return Err(Error("follower discovery clock refused"));
            }
            integer(
                BigInt::new(&JsValue::from_f64(now.floor()))
                    .map_err(|_| Error("follower discovery clock refused"))?
                    .into(),
            )
            .map_err(|_| Error("follower discovery clock refused"))
        })
        .map_err(|e| refused(e.0))
    }

    pub fn observe(&self) -> std::result::Result<String, JsValue> {
        let mut value = self.control.owner.metadata().map_err(failure)?;
        value["prepareConnectBinding32"] =
            match &self.control.life.binding {
                OriginalBinding::Forward(binding)=>hex::encode(owned::connect_binding(binding).map_err(failure)?).into(),
                #[cfg(feature="browser-owned-reverse")]
                OriginalBinding::Reverse(_)=>serde_json::Value::Null,
            };
        value["materializeBidBinding32"] = self
            .control
            .owner
            .materialize_binding()
            .ok()
            .map(hex::encode)
            .map_or(serde_json::Value::Null, Into::into);
        project(&self.control.life, &value)
    }
    #[wasm_bindgen(js_name=prepareConnectOnce)]
    pub fn prepare_connect_once(&self, capability: &JsValue) -> Promise {
        let c = Rc::clone(&self.control);
        let input = match c.life.binding.forward().map_err(Failure::Protocol).and_then(|binding| owned::connect_binding(binding)) {
            Ok(v) => v,
            Err(e) => return Promise::reject(&failure(e)),
        };
        let work = Rc::clone(&c);
        c.run(capability, "prepare-connect", input, Exposure::Ordinary, async move {
            let f = work.owner.prepare_connect().await?;
            work.life.initialized.set(true);
            Ok(frame(&f, "connect"))
        })
    }
    #[wasm_bindgen(js_name=inspectAck)]
    pub fn inspect_ack(&self, input: &JsValue) -> std::result::Result<String, JsValue> {
        let bytes = wire(input)?;
        let (digest, until) = self.control.owner.inspect_ack(&bytes).map_err(failure)?;
        project(
            &self.control.life,
            &serde_json::json!({"schema":1,"kind":"ack","digest32":hex::encode(digest),"validUntil":until.to_string()}),
        )
    }
    #[wasm_bindgen(js_name=acceptAckOnce)]
    pub fn accept_ack_once(&self, capability: &JsValue, input: &JsValue) -> Promise {
        let bytes = match wire(input) {
            Ok(v) => v,
            Err(e) => return Promise::reject(&e),
        };
        let c = Rc::clone(&self.control);
        if let Err(error) = c.owner.inspect_ack(&bytes) {
            return Promise::reject(&failure(error));
        }
        let digest = hash(&bytes);
        let work = Rc::clone(&c);
        c.run(capability, "prepare-bid", digest, Exposure::Ordinary, async move {
            let handoff = work.owner.accept_ack(&bytes).await?;
            let binding = work.life.binding.forward().map_err(Failure::Protocol)?;
            #[cfg(feature = "browser-owned-follower-recovery")]
            let origin = if binding.active_policy_commitment().is_some() {
                JsValue::from(PlatformFollowerFundingOrigin { control: Rc::clone(&work),
                    child: handoff.session().digest(), deadline: handoff.session().deadline, consumed: false })
            } else { JsValue::UNDEFINED };
            #[cfg(not(feature = "browser-owned-follower-recovery"))]
            let origin = JsValue::UNDEFINED;
            let host = claim_sibling(
                &work.life.host,
                &hex::encode(handoff.session().digest()),
                &hex::encode(handoff.namespace()),
                &hex::encode(binding.intent_commitment()),
                &handoff.session().deadline.to_string(),
                &origin,
            )
            .map_err(|_| Failure::Identity)?;
            #[cfg(feature = "browser-owned-follower-recovery")]
            work.life.protocol_host.replace(Some(host.clone()));
            let store = BrowserFencedStore::claim_follower_protocol(
                host,
                handoff.session(),
                binding.generation(),
            )
            .map_err(Failure::Storage)?;
            work.life.protocol.replace(Some(store.clone()));
            work.life.observe().map_err(Failure::Protocol)?;
            work.owner.create_v2(handoff, store).await
        })
    }
    #[wasm_bindgen(js_name=materializeBid)]
    pub fn materialize_bid(&self, capability: &JsValue) -> Promise {
        let c = Rc::clone(&self.control);
        let input = match c.owner.materialize_binding() {
            Ok(v) => v,
            Err(e) => return Promise::reject(&failure(e)),
        };
        let work = Rc::clone(&c);
        c.run(capability,"materialize-bid",input,Exposure::Ordinary,async move{let frames=work.owner.materialize_bid().await?;
            Ok(serde_json::json!({"schema":1,"tag":"bid-bundle","frames":frames.into_iter().enumerate().map(|(i,f)|frame(&f,if i==0{"bid"}else{"split"})).collect::<Vec<_>>(),"fundingReady":false}))})
    }
    #[wasm_bindgen(js_name=inspectLeaderMessage)]
    pub fn inspect_leader_message(&self, input: &JsValue) -> std::result::Result<String, JsValue> {
        let bytes = wire(input)?;
        project(
            &self.control.life,
            &self
                .control
                .owner
                .inspect_leader_message(&bytes)
                .map_err(failure)?,
        )
    }
    #[wasm_bindgen(js_name=inspectAcceptCandidate)]
    pub fn inspect_accept_candidate(
        &self,
        accept: &JsValue,
        splits: &JsValue,
    ) -> std::result::Result<String, JsValue> {
        let frames = frames(accept, splits)?;
        project(
            &self.control.life,
            &self
                .control
                .owner
                .inspect_accept(&frames)
                .map_err(failure)?,
        )
    }
    #[wasm_bindgen(js_name=prepareRefundOnce)]
    pub fn prepare_refund_once(
        &self,
        capability: &JsValue,
        accept: &JsValue,
        splits: &JsValue,
    ) -> Promise {
        let frames = match frames(accept, splits) {
            Ok(v) => v,
            Err(e) => return Promise::reject(&e),
        };
        let c = Rc::clone(&self.control);
        let input_digest = parts_digest(&frames);
        let prior = *c.msg3_exposed.borrow();
        let exposure = match prior {
            Some(saved) if saved.input == input_digest => saved,
            Some(_) => return Promise::reject(&failure(Failure::Identity)),
            None => {
                let checked = match c.owner.inspect_accept(&frames) {
                    Ok(v) => v, Err(e) => return Promise::reject(&failure(e)),
                };
                let Some(binding) = checked["digest32"].as_str().and_then(|s| super::owner_keys::hex32(s).ok())
                    else { return Promise::reject(&failure(Failure::Identity)); };
                let Some(until) = checked["validUntil"].as_str().and_then(|s| s.parse::<u64>().ok())
                    else { return Promise::reject(&failure(Failure::Clock)); };
                Msg3Exposure { input: input_digest, binding, until }
            }
        };
        let work = Rc::clone(&c);
        c.run(capability, "prepare-msg3", exposure.binding, Exposure::Msg3(exposure), async move {
            let f = work.owner.prepare_refund(&frames).await?;
            Ok(frame(&f, "msg3"))
        })
    }
    #[wasm_bindgen(js_name=retainLockSpend)]
    pub fn retain_lock_spend(&self, capability: &JsValue, input: &JsValue) -> Promise {
        if !self.control.life.binding.original_active() {
            return Promise::reject(&failure(Failure::Reserved));
        }
        let bytes = match wire(input) { Ok(v) => v, Err(e) => return Promise::reject(&e) };
        let c = Rc::clone(&self.control); let work = Rc::clone(&c);
        c.run(capability, "retain-msg4", hash(&bytes), Exposure::Ordinary, async move {
            work.owner.retain_lock_spend(&bytes).await
        })
    }
    #[wasm_bindgen(js_name=ltcLockEvidenceRequest)]
    pub fn ltc_lock_evidence_request(&self) -> std::result::Result<String, JsValue> {
        let c = &self.control;
        if !c.life.binding.original_active() || c.activating.get()
            || c.active.borrow().is_some() || c.closing.borrow().is_some() {
            return Err(failure(Failure::Busy));
        }
        project(&c.life, &c.owner.ltc_lock_evidence_request().map_err(failure)?)
    }
    #[wasm_bindgen(js_name=retainLtcLockEvidenceOnce)]
    pub fn retain_ltc_lock_evidence_once(&self, capability: &JsValue, input: &JsValue) -> Promise {
        if !self.control.life.binding.original_active() {
            return Promise::reject(&failure(Failure::Reserved));
        }
        let Ok(maximum) = u32::try_from(follower_funding::MAX_SOURCE_BYTES) else { return Promise::reject(&failure(Failure::Encoding)); };
        let raw = match text(input, maximum) {
            Ok(v) if !v.is_empty() && v.len() <= follower_funding::MAX_SOURCE_BYTES => v,
            _ => return Promise::reject(&failure(Failure::Encoding)),
        };
        let c = Rc::clone(&self.control); let work = Rc::clone(&c);
        c.run(capability, "retain-ltc-evidence", hash(raw.as_bytes()), Exposure::Snapshot, async move {
            work.owner.retain_ltc_lock_evidence_once(&raw).await
        })
    }
    pub fn close(&self) -> Promise {
        self.control.close()
    }
}
impl Drop for PlatformOwnedFollower {
    fn drop(&mut self) {
        self.control.stop();
    }
}

#[cfg(feature = "browser-owned-follower-recovery")]
#[path = "browser_follower_recovery.rs"]
mod recovery;

#[cfg(feature="browser-owned-reverse")]
#[path="browser_reverse_maker.rs"]
pub(super) mod reverse;
