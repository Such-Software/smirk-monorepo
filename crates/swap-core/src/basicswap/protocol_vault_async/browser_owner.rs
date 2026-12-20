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
    #[cfg(feature = "browser-owned-leader-preparation")]
    #[wasm_bindgen(catch,js_name=claimLeaderPreparation)]
    fn claim_leader_preparation(capability: &JsValue) -> std::result::Result<JsValue, JsValue>;
    #[cfg(feature = "browser-owned-leader-preparation")]
    #[wasm_bindgen(catch,js_name=claimLeaderSibling)]
    fn claim_leader_sibling(capability: &JsValue, session: &str, namespace: &str, template: &str, deadline: &str) -> std::result::Result<JsValue, JsValue>;
    #[cfg(feature = "browser-owned-leader-recovery")]
    #[wasm_bindgen(catch,js_name=claimHistoricalPrepared)]
    fn claim_historical_prepared(capability: &JsValue) -> std::result::Result<JsValue, JsValue>;
    #[wasm_bindgen(catch,js_name=claimTradeStage)]
    fn claim_trade_stage(session: &str, action: &str, binding: &str) -> std::result::Result<JsValue, JsValue>;
    #[cfg(feature = "browser-owned-messaging")]
    #[wasm_bindgen(catch,js_name=claimMessagingPreparation)]
    fn claim_preparation(capability: &JsValue) -> std::result::Result<JsValue, JsValue>;
}
#[cfg(feature = "browser-owned-leader-preparation")]
#[wasm_bindgen(raw_module = "@smirk/internal/protocol-bridge-host")]
extern "C" {
    #[cfg(feature = "browser-owned-reverse")]
    #[wasm_bindgen(catch, js_name = claimHistoricalCreated)]
    fn claim_historical_created(capability: &JsValue) -> std::result::Result<JsValue, JsValue>;

    #[cfg(feature = "browser-owned-leader-recovery")]
    #[wasm_bindgen(catch,js_name=registerLeaderRecovery)]
    fn register_leader_recovery(host: &JsValue, descriptor: &str) -> std::result::Result<Promise, JsValue>;
    #[cfg(feature = "browser-owned-leader-recovery")]
    #[wasm_bindgen(catch,js_name=completeLeaderRecovery)]
    fn complete_leader_recovery(host: &JsValue, acknowledgement: &str) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch,js_name=completeLeaderCreated)]
    fn complete_leader_created(host: &JsValue, preview: &JsValue) -> std::result::Result<JsValue, JsValue>;
    #[cfg(feature = "browser-owned-leader-continuation")]
    #[wasm_bindgen(catch,js_name=completeLeaderInitialAdmission)]
    fn complete_leader_initial_admission(host: &JsValue, reference: &JsValue) -> std::result::Result<JsValue, JsValue>;
}
#[cfg(feature = "browser-owned-leader-recovery")]
use super::store::AsyncFencedStore;
type Store = FencedOutboxStore<BrowserFencedStore>;
#[cfg(feature = "browser-owned-leader-preparation")]
type LeaderActor = super::AsyncVault<BrowserFencedStore, super::leader_admission::LeaderLiveContext<LeaderLifetime>, OsRng>;
#[cfg(feature = "browser-owned-leader-preparation")]
struct LeaderLifetime {
    original: Rc<Lifetime>,
    store: BrowserFencedStore,
    template: [u8; 32],
}
#[cfg(feature = "browser-owned-leader-preparation")]
impl OwnerContext for LeaderLifetime {
    fn observe(&self) -> Result<OwnerObservation> { self.original.observe() }
}
#[cfg(feature = "browser-owned-leader-preparation")]
impl super::leader_admission::LeaderHostContext for LeaderLifetime {
    fn observe_leader(&self) -> Result<super::leader_admission::LeaderHostSnapshot> {
        self.original.observe()?;
        self.store.leader_snapshot(self.original.binding.namespace(), self.original.binding.descriptor().approval(), self.template)
            .map_err(|_| Error("leader live context differs"))
    }
}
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
// Native origins remain distinct. A reverse requester cannot initialize or
// restore the forward maker journal, but can own the same leader economic tail.
enum OriginalOwnerBinding {
    Forward(Box<OwnedStoreBinding>),
    #[cfg(feature="browser-owned-reverse")]
    Reverse(Rc<super::reverse_import::RequesterBinding>),
}
#[derive(serde::Serialize)]
#[serde(untagged)]
enum OriginalDescriptor<'a> {
    Forward(&'a super::owner_keys::Descriptor),
    #[cfg(feature="browser-owned-reverse")]
    Reverse(&'a super::reverse_owner_keys::Descriptor),
}
impl OriginalDescriptor<'_> {
    fn json(&self)->Result<String> {match self {Self::Forward(v)=>v.json(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>v.json()}}
    fn approval(&self)->[u8;32] {match self {Self::Forward(v)=>v.approval(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>v.approval()}}
    #[cfg(feature="browser-funded-leader")]
    fn backend_identity(&self)->[u8;32] {match self {Self::Forward(v)=>v.backend_identity(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>v.backend_identity()}}
}
impl OriginalOwnerBinding {
    fn namespace(&self)->[u8;32] {match self {Self::Forward(v)=>v.namespace(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>v.context().namespace()}}
    fn session(&self)->[u8;32] {match self {Self::Forward(v)=>v.session(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>v.context().session()}}
    fn generation(&self)->u64 {match self {Self::Forward(v)=>v.generation(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>v.context().generation()}}
    fn descriptor(&self)->OriginalDescriptor<'_> {match self {Self::Forward(v)=>OriginalDescriptor::Forward(v.descriptor()),#[cfg(feature="browser-owned-reverse")] Self::Reverse(v)=>OriginalDescriptor::Reverse(v.context().descriptor())}}
    fn is_initial_trade(&self)->bool {match self {Self::Forward(v)=>v.is_initial_trade(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(_)=>true}}
    fn approval(&self)->Option<&super::own_offer_admission::MakerApproval> {match self {Self::Forward(v)=>v.approval(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(_)=>None}}
    fn take_initial_trade_policy(&self)->Option<super::owner_keys::InitialTradePolicy> {match self {Self::Forward(v)=>v.take_initial_trade_policy(),#[cfg(feature="browser-owned-reverse")] Self::Reverse(_)=>None}}
    #[cfg(feature="browser-owned-leader-preparation")]
    // The reverse feature adds a genuinely fallible origin branch to this shared contract.
    #[cfg_attr(not(feature="browser-owned-reverse"),allow(clippy::unnecessary_wraps))]
    fn protocol_protector(&self,sibling:Zeroizing<[u8;32]>,session:&super::ImmutableSession)->Result<Zeroizing<[u8;32]>> {
        match self {Self::Forward(v)=>Ok(v.protocol_protector(sibling,session)),#[cfg(feature="browser-owned-reverse")]
            Self::Reverse(_)=>Err(Error("reverse leader requires original requester handoff"))}
    }
    #[cfg(feature="browser-owned-leader-recovery")]
    fn issue_recovery(&self,original:&super::state_leader::V3Engine,source:[u8;32],created:[u8;32],revision:u64,
        reservation:super::owned_leader_recovery::Reservation,frame:&[u8])->super::Result<super::owned_leader_recovery::Descriptor> {
        match self {Self::Forward(v)=>super::owned_leader_recovery::Descriptor::issue(v.descriptor(),original,source,created,revision,reservation,frame),
            #[cfg(feature="browser-owned-reverse")]
            Self::Reverse(v)=>super::owned_leader_recovery::Descriptor::issue_reverse(v.context().descriptor(),original,source,created,revision,reservation,frame)}
    }
}
struct Lifetime {
    binding: OriginalOwnerBinding,
    store: Store,
    live: BrowserLiveContext,
    closed: Cell<bool>,
    deadline: Cell<u64>,
    stage_deadline: Cell<Option<u64>>,
    #[cfg(feature = "browser-owned-messaging")]
    initialized: Cell<bool>,
}
#[cfg(feature = "browser-owned-leader-continuation")]
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct InitialCompletion {
    schema: u8, owner_scope: String, maker_approval: String, session: String,
    graph: String, template: String, namespace: String, checkpoint: String,
    checkpoint_revision: String, operation_id: String, plan_digest: String,
    authority_history: String, fence: String, now: u64,
}
#[cfg(feature = "browser-owned-leader-continuation")]
impl InitialCompletion {
    fn action_binding(&self) -> String {
        let mut h = super::Sha256::new();
        use sha2::Digest;
        h.update(b"Smirk/owned-leader/continuation/v1\0");
        h.update(self.session.as_bytes()); h.update(self.graph.as_bytes()); h.update(self.operation_id.as_bytes());
        hex::encode(h.finalize())
    }
}
#[cfg(feature="browser-funded-leader")]
type SettlementAcquisition=futures::future::Shared<futures::future::LocalBoxFuture<'static,super::Result<Rc<funded::Store>>>>;
struct Control {
    lifetime: Rc<Lifetime>,
    protector: RefCell<Option<Zeroizing<[u8; 32]>>>,
    #[cfg(feature = "browser-owned-leader-preparation")]
    protocol_sibling: RefCell<Option<Zeroizing<[u8; 32]>>>,
    #[cfg(feature = "browser-owned-leader-preparation")]
    created_host: RefCell<Option<JsValue>>,
    #[cfg(feature = "browser-owned-leader-preparation")]
    leader: RefCell<Option<Rc<LeaderActor>>>,
    #[cfg(feature = "browser-owned-leader-continuation")]
    initial_host: RefCell<Option<JsValue>>,
    #[cfg(feature = "browser-owned-leader-continuation")]
    completion: RefCell<Option<InitialCompletion>>,
    #[cfg(feature = "browser-owned-leader-continuation")]
    recovery_input: Cell<Option<[u8; 32]>>,
    #[cfg(feature = "browser-owned-leader-recovery")]
    recovery_host: RefCell<Option<JsValue>>,
    #[cfg(feature = "browser-owned-leader-recovery")]
    recovery_descriptor: RefCell<Option<String>>,
    #[cfg(feature = "browser-owned-leader-recovery")]
    recovery_ready: Cell<bool>,
    #[cfg(feature = "browser-funded-leader")]
    recovery_acknowledgement: RefCell<Option<String>>,
    #[cfg(feature="browser-funded-leader")]
    settlement_acquisition:RefCell<Option<SettlementAcquisition>>,
    #[cfg(feature = "browser-owned-leader-recovery")]
    catalog_failure: RefCell<Option<JsValue>>,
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
            || self.stage_deadline.get().is_some_and(|until| v.now >= until)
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
        if self.binding.is_initial_trade() { self.stage_deadline.get().unwrap_or(self.deadline.get()) }
        else { self.deadline.get() }
    }
}
#[derive(Clone, Copy)]
enum StageBudget {
    Short,
    #[cfg(feature = "browser-owned-leader-continuation")]
    Continuation(super::leader_materializer::ContinuationDispatch),
}
impl StageBudget {
    fn permits_deadline(&self, _action: &str, now: u64, until: u64, owner: u64) -> bool {
        match self {
            Self::Short => until > now && until <= owner && now.checked_add(30).is_some_and(|maximum| until <= maximum),
            #[cfg(feature = "browser-owned-leader-continuation")]
            Self::Continuation(dispatch) => dispatch.permits_deadline(_action, now, until, owner),
        }
    }
}
impl Lifetime {
    fn consume_stage(&self, action: &str, binding: &str) -> Result<()> {
        self.consume_stage_budget(action, binding, StageBudget::Short)
    }
    fn consume_stage_budget(&self, action: &str, binding: &str, budget: StageBudget) -> Result<()> {
        if !self.binding.is_initial_trade() { return Ok(()); }
        if self.stage_deadline.get().is_some() { return Err(Error("trade stage already active")); }
        let now = self.observe()?.now;
        let value = match &self.binding {
            OriginalOwnerBinding::Forward(_)=>claim_trade_stage(&hex::encode(self.binding.session()),action,binding),
            #[cfg(feature="browser-owned-reverse")]
            OriginalOwnerBinding::Reverse(_)=>reverse::claim_trade_stage(&hex::encode(self.binding.session()),action,binding),
        }.map_err(|_| Error("trade stage refused"))?.as_string().ok_or(Error("trade stage refused"))?;
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Receipt { session: String, generation: String, action: String, deadline: String }
        if value.len() > 512 { return Err(Error("trade stage refused")); }
        let receipt: Receipt = serde_json::from_str(&value).map_err(|_| Error("trade stage refused"))?;
        let until = receipt.deadline.parse::<u64>().map_err(|_| Error("trade stage refused"))?;
        if receipt.session != hex::encode(self.binding.session()) || receipt.generation != self.binding.generation().to_string()
            || receipt.action != action || receipt.deadline != until.to_string()
            || !budget.permits_deadline(action, now, until, self.deadline.get()) {
            return Err(Error("trade stage refused"));
        }
        self.stage_deadline.set(Some(until));
        Ok(())
    }
}
impl Control {
    #[cfg(feature = "browser-funded-leader")]
    fn inspect_leader_recovery(&self, input: &JsValue) -> std::result::Result<String, JsValue> {
        let c = self;
        if c.abort.borrow().is_some() { return Err(refused("leader busy", None)); }
        if c.observe().is_err() { c.stop(); return Err(refused("owner revoked", c.store.failure())); }
        let bytes = leader_bytes(input).map_err(|_| refused("messaging peer rejected", None))?;
        let actor = c.leader.borrow().clone().ok_or_else(|| refused("leader phase", None))?;
        let inspected = actor.inspect_leader_recovery(&bytes);
        if c.observe().is_err() { c.stop(); return Err(refused("owner revoked", c.store.failure())); }
        match inspected {
            Ok(inspected) => Ok(serde_json::json!({"schema":1,"kind":"msg3","digest32":hex::encode(inspected.digest),"validUntil":inspected.valid_until.min(c.deadline.get())}).to_string()),
            Err(error @ (super::Failure::Revoked | super::Failure::Poisoned)) => { c.stop(); Err(leader_failure(error)) }
            Err(error) if actor.0.status.get() == super::Status::Revoked => { c.stop(); Err(leader_failure(error)) }
            Err(super::Failure::Busy) => Err(refused("leader busy", None)),
            Err(super::Failure::NotInitialized | super::Failure::AlreadyInitialized) => Err(refused("leader phase", None)),
            Err(_) => Err(refused("messaging peer rejected", None)),
        }
    }
    fn stop(&self) {
        self.closed.set(true);
        self.store.revoke();
        if let Some(h) = self.abort.borrow_mut().take() {
            h.abort();
        }
        self.protector.borrow_mut().take();
        #[cfg(feature = "browser-owned-leader-preparation")]
        {
            self.protocol_sibling.borrow_mut().take();
            if let Some(actor) = self.leader.borrow().as_ref() { actor.revoke(); }
        }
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
                c.lifetime.consume_stage("initialize", "")?;
                c.observe()?;
                let key=c.protector.borrow_mut().take().ok_or(Error("owner import already consumed"))?;
                let result=if create {
                    // Availability is checked before acquiring a grant. The actual
                    // unchanged encoder draws a new nonce and can still fail later.
                    let mut probe=Zeroizing::new([0u8;24]);OsRng.try_fill_bytes(probe.as_mut()).map_err(|_|Error("owner entropy unavailable"))?;
                    c.observe()?;
                    let approval=c.binding.approval().ok_or(Error("owner create unavailable"))?.clone();
                    let journal=if let Some(policy)=c.binding.take_initial_trade_policy(){
                        Outbox::create_owned_trade(c.store.clone(),key,c.binding.namespace(),approval,c.as_ref(),&mut OsRng,policy).await?
                    }else{Outbox::create_owned(c.store.clone(),key,c.binding.namespace(),approval,c.as_ref(),&mut OsRng).await?};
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
            let result = match result {
                Ok(Ok(value)) if c.observe().is_ok() => {c.stage_deadline.set(None);Ok(Ok(value))},
                other => other,
            };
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
            #[cfg(feature = "browser-owned-leader-preparation")]
            let protocol_sibling = binding.approval().map(|_| binding.protocol_sibling(&key));
            let deadline = binding.deadline();
            let lifetime = Rc::new(Lifetime {
                store: Store::new(store, &binding),
                binding:OriginalOwnerBinding::Forward(Box::new(binding)),
                live,
                closed: Cell::new(false),
                deadline: Cell::new(deadline),
                stage_deadline: Cell::new(None),
                #[cfg(feature = "browser-owned-messaging")]
                initialized: Cell::new(false),
            });
            let c = Rc::new(Control {
                lifetime,
                protector: RefCell::new(Some(protector)),
                #[cfg(feature = "browser-owned-leader-preparation")]
                protocol_sibling: RefCell::new(protocol_sibling),
                #[cfg(feature = "browser-owned-leader-preparation")]
                created_host: RefCell::new(None),
                #[cfg(feature = "browser-owned-leader-preparation")]
                leader: RefCell::new(None),
                #[cfg(feature = "browser-owned-leader-continuation")]
                initial_host: RefCell::new(None),
                #[cfg(feature = "browser-owned-leader-continuation")]
                completion: RefCell::new(None),
                #[cfg(feature = "browser-owned-leader-continuation")]
                recovery_input: Cell::new(None),
                #[cfg(feature = "browser-owned-leader-recovery")]
                recovery_host: RefCell::new(None),
                #[cfg(feature = "browser-owned-leader-recovery")]
                recovery_descriptor: RefCell::new(None),
                #[cfg(feature = "browser-owned-leader-recovery")]
                recovery_ready: Cell::new(false),
                #[cfg(feature = "browser-funded-leader")]
                recovery_acknowledgement: RefCell::new(None),
                #[cfg(feature="browser-funded-leader")]
                settlement_acquisition:RefCell::new(None),
                #[cfg(feature = "browser-owned-leader-recovery")]
                catalog_failure: RefCell::new(None),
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
        if c.lifetime.consume_stage("ack", &hex::encode(super::hash(&bytes))).is_err() {
            c.stop();return Promise::reject(&refused("trade stage refused", None));
        }
        let work = owner.answer(bytes);
        c.run_messaging(work)
    }
    #[cfg(feature = "browser-funded-leader")]
    #[wasm_bindgen(js_name = inspectConnect)]
    pub fn inspect_connect(&self, input: &JsValue) -> std::result::Result<String, JsValue> {
        let c = &self.control;
        if c.abort.borrow().is_some() { return Err(refused("messaging busy", None)); }
        if c.observe().is_err() { c.stop(); return Err(refused("owner revoked", c.store.failure())); }
        let bytes = leader_bytes(input).map_err(|_| refused("messaging peer rejected", None))?;
        let owner = c.messaging.borrow().clone().ok_or_else(|| refused("messaging phase", None))?;
        let inspected = owner.inspect_connect(&bytes);
        if c.observe().is_err() { c.stop(); return Err(refused("owner revoked", c.store.failure())); }
        match inspected {
            Ok(inspected) => Ok(serde_json::json!({"schema":1,"kind":"connect","digest32":hex::encode(inspected.digest),"validUntil":inspected.valid_until.min(c.deadline.get())}).to_string()),
            Err(super::owned_messaging::Failure::PeerRejected | super::owned_messaging::Failure::FrameExpired) => Err(refused("messaging peer rejected", None)),
            Err(error @ (super::owned_messaging::Failure::Busy | super::owned_messaging::Failure::Repeated)) => Err(messaging_failure(error)),
            Err(error) => { c.stop(); Err(messaging_failure(error)) }
        }
    }
    #[cfg(feature = "browser-funded-leader")]
    #[wasm_bindgen(js_name = inspectFollowerCandidate)]
    pub fn inspect_follower_candidate(&self, bid: &JsValue, splits: &JsValue) -> std::result::Result<String, JsValue> {
        let c = &self.control;
        if c.abort.borrow().is_some() { return Err(refused("leader busy", None)); }
        if c.observe().is_err() { c.stop(); return Err(refused("owner revoked", c.store.failure())); }
        let bid = leader_bytes(bid).map_err(|_| refused("messaging peer rejected", None))?;
        let parts = splits.dyn_ref::<js_sys::Array>().filter(|parts| parts.length() == 4)
            .ok_or_else(|| refused("messaging peer rejected", None))?;
        let parts = parts.iter().map(|part| leader_bytes(&part)).collect::<Result<Vec<_>>>()
            .map_err(|_| refused("messaging peer rejected", None))?;
        let owner = c.messaging.borrow().clone().ok_or_else(|| refused("messaging phase", None))?;
        let inspected = owner.inspect_follower_candidate(&bid, &parts);
        if c.observe().is_err() { c.stop(); return Err(refused("owner revoked", c.store.failure())); }
        match inspected {
            Ok(inspected) => Ok(serde_json::json!({"schema":1,"kind":"bid","digest32":hex::encode(inspected.digest),"validUntil":inspected.valid_until.min(c.deadline.get())}).to_string()),
            Err(super::owned_messaging::Failure::PeerRejected | super::owned_messaging::Failure::FrameExpired) => Err(refused("messaging peer rejected", None)),
            Err(error @ (super::owned_messaging::Failure::Busy | super::owned_messaging::Failure::Repeated)) => Err(messaging_failure(error)),
            Err(error) => { c.stop(); Err(messaging_failure(error)) }
        }
    }
    #[cfg(feature = "browser-funded-leader")]
    #[wasm_bindgen(js_name = inspectFollowerMessage)]
    pub fn inspect_follower_message(&self, input: &JsValue) -> std::result::Result<String, JsValue> {
        let c = &self.control;
        if c.abort.borrow().is_some() { return Err(refused("messaging busy", None)); }
        if c.observe().is_err() { c.stop(); return Err(refused("owner revoked", c.store.failure())); }
        let bytes = leader_bytes(input).map_err(|_| refused("messaging peer rejected", None))?;
        let owner = c.messaging.borrow().clone().ok_or_else(|| refused("messaging phase", None))?;
        let inspected = owner.inspect_follower_message(&bytes);
        let Ok(observed) = c.observe() else {
            c.stop(); return Err(refused("owner revoked", c.store.failure()));
        };
        match inspected {
            Ok(inspected) => {
                let metadata = inspected.metadata;
                let valid_until = metadata.valid_until.min(c.deadline.get());
                if observed.now >= valid_until { return Err(refused("messaging peer rejected", None)); }
                let kind = match metadata.kind {
                    crate::basicswap::outbox::owned_offer::FollowerMessageKind::Bid => "bid",
                    crate::basicswap::outbox::owned_offer::FollowerMessageKind::Split => "split",
                };
                Ok(serde_json::json!({"kind":kind,"frameDigest32":hex::encode(inspected.frame_digest),
                    "messageId28":hex::encode(metadata.message_id),"bidId28":hex::encode(metadata.bid_id),
                    "parentId28":hex::encode(metadata.parent_id),"sequence":metadata.sequence,"validUntil":valid_until}).to_string())
            }
            Err(super::owned_messaging::Failure::PeerRejected | super::owned_messaging::Failure::FrameExpired) => Err(refused("messaging peer rejected", None)),
            Err(error @ (super::owned_messaging::Failure::Busy | super::owned_messaging::Failure::Repeated)) => Err(messaging_failure(error)),
            Err(error) => { c.stop(); Err(messaging_failure(error)) }
        }
    }
    #[cfg(feature = "browser-funded-leader")]
    #[wasm_bindgen(js_name = inspectLeaderRecovery)]
    pub fn inspect_leader_recovery(&self, input: &JsValue) -> std::result::Result<String, JsValue> {
        self.control.inspect_leader_recovery(input)
    }
    #[cfg(feature = "browser-owned-leader-preparation")]
    #[wasm_bindgen(js_name = prepareLeaderOnce)]
    pub fn prepare_leader_once(&self, capability: &JsValue, bid: &JsValue, splits: &JsValue) -> Promise {
        self.control.prepare_leader(capability, bid, splits)
    }
    #[cfg(feature = "browser-owned-leader-preparation")]
    #[wasm_bindgen(js_name = observeLeaderPreparation)]
    pub fn observe_leader_preparation(&self) -> Promise { self.control.observe_leader_preparation() }
    #[cfg(feature = "browser-owned-leader-continuation")]
    #[wasm_bindgen(js_name = completeInitialLeader)]
    pub fn complete_initial_leader(&self, reference: &JsValue) -> std::result::Result<(), JsValue> {
        self.control.complete_initial_leader(reference).map_err(|error| {
            self.control.stop(); leader_failure(error)
        })
    }
    #[cfg(feature = "browser-owned-leader-continuation")]
    #[wasm_bindgen(js_name = materializeLeader)]
    pub fn materialize_leader(&self) -> Promise { self.control.continue_leader(None) }
    #[cfg(feature = "browser-funded-leader")]
    #[wasm_bindgen(js_name = previewFundedLeader)]
    pub fn preview_funded_leader(&self,policy_json:&str)->std::result::Result<String,JsValue>{
        self.control.funded_preview(policy_json).map_err(leader_failure)
    }
    #[cfg(feature="browser-funded-leader")]
    #[wasm_bindgen(js_name=prepareFundedLeader)]
    pub fn prepare_funded_leader(&self,capability:&JsValue)->Promise {self.control.prepare_funded(capability)}
    #[cfg(feature = "browser-owned-leader-recovery")]
    #[wasm_bindgen(js_name = recoveryCatalogSupported)]
    #[allow(clippy::unused_self)] // Preserve the optional instance ABI; this flag grants no authority.
    pub fn recovery_catalog_supported(&self) -> bool { true }
    #[cfg(feature = "browser-owned-leader-continuation")]
    #[wasm_bindgen(js_name = prepareLeaderRecovery)]
    pub fn prepare_leader_recovery(&self, frame: &JsValue) -> Promise {
        match leader_bytes(frame) {
            Ok(frame) => self.control.continue_leader(Some(frame)),
            Err(error) => Promise::reject(&refused(error.0, None)),
        }
    }
    pub fn close(&self) -> Promise {self.control.close()}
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
            if self.binding.is_initial_trade() {
                self.lifetime.consume_stage("offer", &p.recipient)?;
                if self.stage_deadline.get() != Some(deadline) { return Err(Error("trade stage differs")); }
            } else { self.deadline.set(deadline); }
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
                    c.stage_deadline.set(None);
                    Ok(result)
                }
                Ok(Err(super::owned_messaging::Failure::PeerRejected)) if c.observe().is_ok() => {
                    c.stage_deadline.set(None);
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

#[cfg(feature = "browser-owned-leader-preparation")]
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LeaderPreparation {
    schema: u8,
    session: String,
    generation: String,
    descriptor: String,
    template_commitment32: String,
    template: super::owned_leader_preparation::TemplateClaim,
}
#[cfg(feature = "browser-funded-leader")]
fn messaging_failure(error: super::owned_messaging::Failure) -> JsValue {
    use super::owned_messaging::Failure;
    match error {
        Failure::Protocol(error) => refused(error.0, None),
        Failure::Busy => refused("messaging busy", None),
        Failure::Repeated => refused("messaging phase", None),
        Failure::PeerRejected => refused("messaging peer rejected", None),
        Failure::FrameExpired => refused("messaging frame expired", None),
        Failure::Revoked => refused("owner revoked", None),
    }
}
#[cfg(feature = "browser-owned-leader-preparation")]
fn leader_failure(error: super::Failure) -> JsValue {
    use super::Failure;
    match error {
        Failure::Storage(cause) => refused("leader storage refused", Some(cause)),
        Failure::Protocol(error) => refused(error.0, None),
        Failure::Clock => refused("leader preparation expired", None),
        Failure::Busy => refused("leader busy", None),
        Failure::Entropy => refused("leader entropy unavailable", None),
        Failure::Identity => refused("leader admission differs", None),
        _ => refused("leader preparation refused", None),
    }
}
#[cfg(feature = "browser-owned-leader-preparation")]
fn leader_bytes(value: &JsValue) -> Result<Vec<u8>> {
    match value.dyn_ref::<Uint8Array>() {
        Some(bytes) if bytes.length() > 0 && bytes.length() as usize <= crate::basicswap::MAX_EVENT_BYTES => Ok(bytes.to_vec()),
        _ => Err(Error("leader peer bounds")),
    }
}
#[cfg(feature = "browser-owned-leader-preparation")]
impl Control {
    fn prepare_leader(self: &Rc<Self>, capability: &JsValue, bid: &JsValue, splits: &JsValue) -> Promise {
        if self.abort.borrow().is_some() { return Promise::reject(&refused("leader busy", None)); }
        let prepared = (|| {
            self.observe().map_err(super::Failure::Protocol)?;
            if self.leader.borrow().is_some() { return Err(super::Failure::AlreadyInitialized); }
            let text = claim_leader_preparation(capability).map_err(|_| super::Failure::Identity)?
                .as_string().ok_or(super::Failure::Identity)?;
            if text.is_empty() || text.len() > 65536 { return Err(super::Failure::Identity); }
            let claim: LeaderPreparation = serde_json::from_str(&text).map_err(|_| super::Failure::Identity)?;
            if claim.schema != 1 || claim.session != hex::encode(self.binding.session())
                || claim.generation != self.binding.generation().to_string()
                || claim.descriptor != self.binding.descriptor().json().map_err(super::Failure::Protocol)?
                || claim.template.deadline()? > self.deadline.get() { return Err(super::Failure::Identity); }
            let bid = leader_bytes(bid).map_err(super::Failure::Protocol)?;
            let parts = splits.dyn_ref::<js_sys::Array>().ok_or(super::Failure::Identity)?;
            if parts.length() != 4 { return Err(super::Failure::Identity); }
            let parts = parts.iter().map(|part| leader_bytes(&part).map_err(super::Failure::Protocol)).collect::<super::Result<Vec<_>>>()?;
            self.lifetime.consume_stage("create-v3", &claim.template_commitment32).map_err(super::Failure::Protocol)?;
            let owner = self.messaging.borrow().clone().ok_or(super::Failure::NotInitialized)?;
            let (owner, maker, rng) = owner.take_retained_for_leader().map_err(|error| match error {
                super::owned_messaging::Failure::Protocol(error) => super::Failure::Protocol(error),
                _ => super::Failure::Identity,
            })?;
            let template = claim.template.approval(&maker)?;
            let template_commitment = template.commitment();
            if claim.template_commitment32 != hex::encode(template_commitment) { return Err(super::Failure::Identity); }
            let admitted = super::owned_leader_preparation::admit(owner, maker, template, &bid, &parts, self.as_ref())?;
            self.observe().map_err(super::Failure::Protocol)?;
            let session = &admitted.admitted.session;
            let namespace = super::state_leader::namespace(session);
            let host = claim_leader_sibling(capability, &hex::encode(session.digest()), &hex::encode(namespace.0),
                &hex::encode(template_commitment), &session.deadline.to_string()).map_err(|_| super::Failure::Identity)?;
            if self.binding.is_initial_trade() {
                self.created_host.replace(Some(host.clone()));
                #[cfg(feature = "browser-owned-leader-continuation")]
                self.initial_host.replace(Some(host.clone()));
            }
            let store = BrowserFencedStore::claim_leader(host, session, self.binding.generation()).map_err(super::Failure::Storage)?;
            let sibling = self.protocol_sibling.borrow_mut().take().ok_or(super::Failure::AlreadyInitialized)?;
            let protector = self.binding.protocol_protector(sibling, session).map_err(super::Failure::Protocol)?;
            let context = Rc::new(LeaderLifetime { original: Rc::clone(&self.lifetime), store: store.clone(), template: template_commitment });
            let actor = Rc::new(super::AsyncVault::new_leader(store, context, admitted.admitted, admitted.messaging, self.binding.generation(), protector, rng));
            self.leader.replace(Some(Rc::clone(&actor)));
            Ok(actor)
        })();
        match prepared {
            Ok(actor) => {
                let work = async move {
                    match actor.begin(super::Request::CreateV3)?.await? {
                        super::PublicResult::LeaderCreated { .. } => {},
                        _ => return Err(super::Failure::Identity),
                    }
                    match actor.begin(super::Request::LeaderPreview)?.await? {
                        super::PublicResult::LeaderPreview(value) => Ok(value),
                        _ => Err(super::Failure::Identity),
                    }
                };
                self.run_leader(work)
            }
            Err(error) => { self.stop(); Promise::reject(&leader_failure(error)) }
        }
    }
    fn observe_leader_preparation(self: &Rc<Self>) -> Promise {
        if self.abort.borrow().is_some() { return Promise::reject(&refused("leader busy", None)); }
        let actor = self.leader.borrow().clone();
        match actor {
            Some(actor) => self.run_leader(async move {
                match actor.begin(super::Request::LeaderPreview)?.await? {
                    super::PublicResult::LeaderPreview(value) => Ok(value),
                    _ => Err(super::Failure::Identity),
                }
            }),
            None => Promise::reject(&refused("leader phase", None)),
        }
    }
    fn run_leader(self: &Rc<Self>, work: impl std::future::Future<Output = super::Result<super::owned_leader_preparation::FundingPreview>> + 'static) -> Promise {
        let (handle, registration) = AbortHandle::new_pair();
        self.abort.replace(Some(handle));
        let control = Rc::clone(self);
        future_to_promise(async move {
            let result = Abortable::new(work, registration).await;
            control.abort.borrow_mut().take();
            let finish = (|| {
                let preview = result.map_err(|_| super::Failure::Revoked)??;
                control.observe().map_err(super::Failure::Protocol)?;
                let actor = control.leader.borrow().clone().ok_or(super::Failure::NotInitialized)?;
                let current = actor.0.context.observe()?;
                if current.now >= preview.valid_until { return Err(super::Failure::Clock); }
                let value = js(&serde_json::to_value(&preview).map_err(|_| super::Failure::Encoding)?);
                let latest = actor.0.context.observe()?;
                if latest.now >= preview.valid_until { return Err(super::Failure::Clock); }
                if let Some(host) = control.created_host.borrow_mut().take() {
                    let binding = complete_leader_created(&host, &value).map_err(|_| super::Failure::Identity)?;
                    Reflect::set(&value, &"createdBinding".into(), &binding).map_err(|_| super::Failure::Identity)?;
                }
                Ok(value)
            })();
            match finish {
                Ok(value) => { control.stage_deadline.set(None);Ok(value) },
                Err(error) => { control.stop(); Err(leader_failure(error)) }
            }
        })
    }
}

#[cfg(feature = "browser-owned-leader-continuation")]
impl Control {
    fn complete_initial_leader(&self, reference: &JsValue) -> super::Result<()> {
        if !self.binding.is_initial_trade() || self.completion.borrow().is_some() || self.abort.borrow().is_some() {
            return Err(super::Failure::Identity);
        }
        self.observe().map_err(super::Failure::Protocol)?;
        let host = self.initial_host.borrow_mut().take().ok_or(super::Failure::Identity)?;
        let text = complete_leader_initial_admission(&host, reference).map_err(|_| super::Failure::Identity)?
            .as_string().ok_or(super::Failure::Identity)?;
        if text.len() > 4096 { return Err(super::Failure::Identity); }
        let receipt: InitialCompletion = serde_json::from_str(&text).map_err(|_| super::Failure::Identity)?;
        let actor = self.leader.borrow().clone().ok_or(super::Failure::NotInitialized)?;
        let mut engine = actor.0.engine.borrow_mut();
        let engine = engine.as_mut().ok_or(super::Failure::NotInitialized)?;
        let now = actor.0.guard(engine)?;
        let super::StateEngine::LeaderV3(v) = &engine.flavor else { return Err(super::Failure::Identity); };
        let state = v.state.as_ref().ok_or(super::Failure::NotInitialized)?;
        let association_matches = receipt.schema == 1 && receipt.now <= now
            && state.stage == super::state_leader::Stage::Created && state.context.bounds.is_some()
            && receipt.session == hex::encode(engine.session.digest())
            && receipt.owner_scope == hex::encode(state.context.owner_scope)
            && receipt.maker_approval == hex::encode(state.context.maker.commitment())
            && receipt.template == hex::encode(state.context.template.commitment())
            && receipt.graph == hex::encode(state.graph.digest)
            && receipt.namespace == hex::encode(engine.namespace().0)
            && receipt.checkpoint == hex::encode(engine.revision.ok_or(super::Failure::NotInitialized)?)
            && receipt.checkpoint_revision == state.revision.to_string()
            && receipt.fence == hex::encode(engine.grant.as_ref().ok_or(super::Failure::NotInitialized)?.fence())
            && now < state.context.admission_valid_until.ok_or(super::Failure::Identity)?;
        for value in [&receipt.operation_id, &receipt.plan_digest, &receipt.authority_history] {
            if value.len() != 64 || hex::decode(value).map_or(true, |bytes| bytes.len() != 32 || bytes.iter().all(|b| *b == 0)) {
                return Err(super::Failure::Identity);
            }
        }
        if !association_matches { return Err(super::Failure::Identity); }
        #[cfg(feature = "browser-owned-leader-recovery")]
        self.recovery_host.replace(Some(host));
        self.completion.replace(Some(receipt));
        Ok(())
    }
    fn continue_leader(self: &Rc<Self>, frame: Option<Vec<u8>>) -> Promise {
        if self.abort.borrow().is_some() { return Promise::reject(&refused("leader busy", None)); }
        let prepared = (|| {
            self.observe().map_err(super::Failure::Protocol)?;
            let base = {
                let completion = self.completion.borrow();
                completion.as_ref().ok_or(super::Failure::Identity)?.action_binding()
            };
            let (action, binding) = if let Some(frame) = &frame {
                let digest = super::hash(frame);
                if self.recovery_input.get().is_some_and(|prior| prior != digest) { return Err(super::Failure::Identity); }
                ("prepare-v5", format!("{base}{}", hex::encode(digest)))
            } else { ("materialize-leader", base.clone()) };
            let actor = self.leader.borrow().clone().ok_or(super::Failure::NotInitialized)?;
            let frozen = if frame.is_none() {
                if actor.0.status.get() != super::Status::Idle { return Err(super::Failure::Busy); }
                let borrowed = actor.0.engine.try_borrow().map_err(|_| super::Failure::Busy)?;
                let engine = borrowed.as_ref().ok_or(super::Failure::NotInitialized)?;
                Some((super::leader_materializer::continuation_dispatch(engine)?, engine.revision, engine.session.digest(), engine.generation))
            } else { None };
            let budget = frozen.map_or(StageBudget::Short, |value| StageBudget::Continuation(value.0));
            self.lifetime.consume_stage_budget(action, &binding, budget).map_err(super::Failure::Protocol)?;
            self.observe().map_err(super::Failure::Protocol)?;
            if self.leader.borrow().as_ref().is_none_or(|current| !Rc::ptr_eq(current, &actor))
                || self.completion.borrow().as_ref().is_none_or(|completion| completion.action_binding() != base) {
                return Err(super::Failure::Identity);
            }
            if let Some(expected) = frozen {
                if actor.0.status.get() != super::Status::Idle { return Err(super::Failure::Busy); }
                let borrowed = actor.0.engine.try_borrow().map_err(|_| super::Failure::Busy)?;
                let engine = borrowed.as_ref().ok_or(super::Failure::NotInitialized)?;
                if (super::leader_materializer::continuation_dispatch(engine)?, engine.revision, engine.session.digest(), engine.generation) != expected {
                    return Err(super::Failure::Identity);
                }
            }
            if let Some(frame) = &frame { self.recovery_input.set(Some(super::hash(frame))); }
            Ok((actor, frozen.map(|value| value.0)))
        })();
        let (actor, dispatch) = match prepared {
            Ok(prepared) => prepared,
            Err(error) => { self.stop(); return Promise::reject(&leader_failure(error)); }
        };
        let (abort, registration) = AbortHandle::new_pair();
        self.abort.replace(Some(abort));
        let control = Rc::clone(self);
        future_to_promise(async move {
            let work = async {
                if let Some(frame) = frame {
                    let cached = actor.0.engine.borrow().as_ref().is_some_and(|e| matches!(&e.flavor,
                        super::StateEngine::LeaderRecoveryV5(v) if v.state.stage == super::state_leader_recovery::Stage::Prepared));
                    if cached { actor.begin(super::Request::ObserveLeaderPrepared)?.await }
                    else {
                        #[cfg(feature = "browser-owned-leader-recovery")]
                        {
                            let descriptor = {
                                let mut engine = actor.0.engine.borrow_mut();
                                let engine = engine.as_mut().ok_or(super::Failure::NotInitialized)?;
                                actor.0.guard(engine)?;
                                let super::StateEngine::LeaderV3(v) = &engine.flavor else { return Err(super::Failure::Identity); };
                                let completion = control.completion.borrow();
                                let completion = completion.as_ref().ok_or(super::Failure::Identity)?;
                                control.binding.issue_recovery(v,
                                    engine.revision.ok_or(super::Failure::NotInitialized)?,
                                    super::owner_keys::hex32(&completion.checkpoint).map_err(super::Failure::Protocol)?,
                                    completion.checkpoint_revision.parse().map_err(|_| super::Failure::Revision)?,
                                    super::owned_leader_recovery::Reservation { operation_id: completion.operation_id.clone(),
                                        plan_digest: completion.plan_digest.clone(), authority_history: completion.authority_history.clone() }, &frame)?
                            };
                            let text = descriptor.json()?;
                            if control.recovery_descriptor.borrow().is_some() { return Err(super::Failure::Identity); }
                            control.recovery_descriptor.replace(Some(text.clone()));
                            let host = control.recovery_host.borrow().clone().ok_or(super::Failure::Identity)?;
                            let result = catalog_ack(&control, register_leader_recovery(&host, &text)).await?;
                            control.observe().map_err(super::Failure::Protocol)?;
                            if result.as_string() != Some(hex::encode(descriptor.locator()?)) { return Err(super::Failure::Identity); }
                        }
                        match actor.begin(super::Request::AdmitLeaderRecovery { frame })?.await? {
                            super::PublicResult::LeaderRecoveryReserved => {},
                            _ => return Err(super::Failure::Identity),
                        }
                        actor.begin(super::Request::MaterializeLeaderRecovery)?.await
                    }
                } else {
                    let request = match dispatch.ok_or(super::Failure::Identity)? {
                        super::leader_materializer::ContinuationDispatch::InitialMaterialization => super::Request::MaterializeLeader,
                        super::leader_materializer::ContinuationDispatch::Cached => super::Request::ObserveLeaderCommitted,
                    };
                    actor.begin(request)?.await
                }
            };
            let work = async {
                let result = work.await?;
                #[cfg(feature = "browser-owned-leader-recovery")]
                if matches!(&result, super::PublicResult::LeaderRecoveryPrepared(_)) && !control.recovery_ready.get() {
                    let text = {
                        let mut engine = actor.0.engine.borrow_mut();
                        let engine = engine.as_mut().ok_or(super::Failure::NotInitialized)?;
                        actor.0.guard(engine)?;
                        let super::StateEngine::LeaderRecoveryV5(v) = &engine.flavor else { return Err(super::Failure::Identity); };
                        let descriptor = control.recovery_descriptor.borrow();
                        let descriptor = super::owned_leader_recovery::Descriptor::parse(descriptor.as_ref().ok_or(super::Failure::Identity)?, v.original.admission.public.maker.wallet())?;
                        super::owned_leader_recovery::PreparedAcknowledgement::issue(&descriptor, &v.state,
                            engine.revision.ok_or(super::Failure::NotInitialized)?)?.json()?
                    };
                    let host = control.recovery_host.borrow().clone().ok_or(super::Failure::Identity)?;
                    let result = catalog_ack(&control, complete_leader_recovery(&host, &text)).await?;
                    let descriptor = control.recovery_descriptor.borrow();
                    let mut engine = actor.0.engine.borrow_mut(); let engine = engine.as_mut().ok_or(super::Failure::NotInitialized)?;
                    actor.0.guard(engine)?;
                    let super::StateEngine::LeaderRecoveryV5(v) = &engine.flavor else { return Err(super::Failure::Identity); };
                    let descriptor = super::owned_leader_recovery::Descriptor::parse(descriptor.as_ref().ok_or(super::Failure::Identity)?, v.original.admission.public.maker.wallet())?;
                    if result.as_string() != Some(hex::encode(descriptor.locator()?)) { return Err(super::Failure::Identity); }
                    #[cfg(feature = "browser-funded-leader")]
                    control.recovery_acknowledgement.replace(Some(text));
                    control.recovery_ready.set(true);
                }
                Ok(result)
            };
            let result = Abortable::new(work, registration).await;
            control.abort.borrow_mut().take();
            let finish = (|| {
                let result = result.map_err(|_| super::Failure::Revoked)??;
                control.observe().map_err(super::Failure::Protocol)?;
                let mut engine = actor.0.engine.borrow_mut();
                let engine = engine.as_mut().ok_or(super::Failure::NotInitialized)?;
                let now = actor.0.guard(engine)?;
                let (public, valid_until) = match result {
                    super::PublicResult::LeaderCommitted(value) => {
                        let deadline = value.envelopes.iter().map(|v| v.valid_until.min(v.expires)).min().ok_or(super::Failure::Identity)?;
                        let frames: Vec<_> = value.envelopes.iter().map(|v| serde_json::json!({
                            "wire":v.bytes,"id":hex::encode(v.id),"eventId":hex::encode(v.event_id),
                            "sent":v.sent,"expires":v.expires,"validUntil":v.valid_until,
                        })).collect();
                        (serde_json::json!({"tag":"leader-committed","envelopes":frames,
                            "proofDigest32":hex::encode(value.proof_digest),"graphDigest32":hex::encode(value.graph_digest)}), deadline)
                    },
                    super::PublicResult::LeaderRecoveryPrepared(value) => {
                        let super::StateEngine::LeaderRecoveryV5(v) = &engine.flavor else { return Err(super::Failure::Identity); };
                        (serde_json::json!({"tag":"leader-recovery-prepared","operation32":hex::encode(value.operation),
                            "preparedDigest32":hex::encode(value.prepared),"graphDigest32":hex::encode(value.graph)}), v.state.binding.deadline)
                    },
                    _ => return Err(super::Failure::Identity),
                };
                let initial_until = match &engine.flavor {
                    super::StateEngine::LeaderV3(v) => v.admission.public.admission_valid_until,
                    super::StateEngine::LeaderRecoveryV5(v) => v.original.admission.public.admission_valid_until,
                    _ => None,
                }.ok_or(super::Failure::Identity)?;
                let valid_until = valid_until.min(initial_until);
                let mut public = public;
                public["schema"] = 1.into(); public["fundingReady"] = false.into();
                public["session32"] = hex::encode(engine.session.digest()).into();
                public["storeNamespace32"] = hex::encode(engine.namespace().0).into();
                public["checkpointDigest32"] = hex::encode(engine.revision.ok_or(super::Failure::NotInitialized)?).into();
                public["validUntil"] = valid_until.into();
                let value = js(&public);
                let latest = actor.0.guard(engine)?;
                if latest < now || latest >= valid_until { return Err(super::Failure::Clock); }
                Ok(value)
            })();
            match finish {
                Ok(value) => { control.stage_deadline.set(None); Ok(value) },
                Err(error) => {
                    control.stop();
                    #[cfg(feature = "browser-owned-leader-recovery")]
                    if let Some(failure) = control.catalog_failure.borrow_mut().take() { return Err(failure); }
                    Err(leader_failure(error))
                },
            }
        })
    }
}

#[cfg(feature = "browser-owned-leader-recovery")]
#[wasm_bindgen]
pub struct PlatformHistoricalPrepared {
    state: RefCell<Option<super::owned_leader_recovery::HistoricalPrepared>>,
    store: BrowserFencedStore,
}
#[cfg(feature = "browser-owned-leader-recovery")]
#[wasm_bindgen]
impl PlatformHistoricalPrepared {
    /// Verify one already released, pre-Ready ciphertext. The one-use import supplies all inputs.
    #[cfg(feature = "browser-owned-reverse")]
    #[wasm_bindgen(js_name = inspectCreated)]
    pub fn inspect_created(capability: &JsValue) -> std::result::Result<bool, JsValue> {
        use super::state_leader::historical_created::{inspect, Expected};
        let input = claim_historical_created(capability)?;
        let root = scoped_root(field(&input, "root")?)?;
        let association = field(&input, "association")?;
        let invalid = || refused("historical created binding", None);
        let hex_field = |object: &JsValue, name: &str| {
            super::owner_keys::hex32(&field(object, name)?.as_string().ok_or_else(invalid)?)
                .map_err(|_| invalid())
        };
        let ciphertext = field(&input, "ciphertext")?.dyn_into::<Uint8Array>().map_err(|_| invalid())?;
        if !(40..=crate::basicswap::checkpoint::MAX_CHECKPOINT_BYTES).contains(&(ciphertext.length() as usize))
            || field(&association, "checkpointRevision")?.as_string().as_deref() != Some("1") {
            return Err(invalid());
        }
        let expected = Expected {
            session: hex_field(&association, "session")?, owner_scope: hex_field(&association, "ownerScope")?,
            namespace: hex_field(&association, "namespace")?, maker: hex_field(&association, "makerApproval")?,
            template: hex_field(&association, "template")?, graph: hex_field(&association, "graph")?,
            checkpoint: hex_field(&association, "checkpoint")?, revision: 1,
            unsigned_lock_sha256: hex_field(&association,"unsignedLockSha256")?,
            bid_id_sha256: hex_field(&input, "bidIdSha256")?,
            offer_event_sha256: hex_field(&input, "offerEventSha256")?,
        };
        inspect(&ciphertext.to_vec(), &root, hex_field(&input,"walletScope32")?,
            hex_field(&input,"backendIdentity32")?, &expected).map_err(leader_failure)?;
        Ok(true)
    }

    /// Only the fixed fresh-custody observation registry can supply this import.
    #[wasm_bindgen(js_name = open)]
    pub fn open(capability: &JsValue) -> Promise {
        let prepared = (|| {
            let input = claim_historical_prepared(capability)?;
            let root = scoped_root(field(&input, "root")?)?;
            let text = field(&input, "descriptor")?.as_string().ok_or_else(|| refused("historical descriptor", None))?;
            let wallet = field(&input, "walletScope32")?.as_string().ok_or_else(|| refused("historical wallet", None))?;
            let wallet = super::owner_keys::hex32(&wallet).map_err(|_| refused("historical wallet", None))?;
            let descriptor = super::owned_leader_recovery::Descriptor::parse(&text, wallet).map_err(leader_failure)?;
            let acknowledgement = field(&input, "acknowledgement")?.as_string().ok_or_else(|| refused("historical acknowledgement", None))?;
            let acknowledgement = super::owned_leader_recovery::PreparedAcknowledgement::parse(&acknowledgement).map_err(leader_failure)?;
            let deadline = field(&input, "deadline")?.as_string().and_then(|v| v.parse::<u64>().ok()).ok_or_else(|| refused("historical clock", None))?;
            let generation = field(&input, "generation")?.as_string().and_then(|v| v.parse::<u64>().ok()).ok_or_else(|| refused("historical generation", None))?;
            let store = BrowserFencedStore::claim_historical(field(&input, "host")?, descriptor.namespace().map_err(leader_failure)?,
                descriptor.session_digest().map_err(leader_failure)?, deadline, generation).map_err(|e| refused("historical host", Some(e)))?;
            Ok((descriptor, acknowledgement, wallet, root, store))
        })();
        let (descriptor, acknowledgement, wallet, root, store) = match prepared { Ok(v) => v, Err(error) => return Promise::reject(&error) };
        future_to_promise(async move {
            let result = async {
                let raw = super::AsyncFencedStore::open_observation(&store, descriptor.namespace()?, super::OperationId(1)).await.map_err(super::Failure::Storage)?;
                let state = super::owned_leader_recovery::HistoricalPrepared::open(&descriptor, &acknowledgement, &raw, &root, wallet)?;
                drop(root);
                store.context().observe()?;
                Ok(state)
            }.await;
            match result {
                Ok(state) => Ok(PlatformHistoricalPrepared { state: RefCell::new(Some(state)), store }.into()),
                Err(error) => { store.revoke(); let _ = store.quiesce_and_release().await; Err(leader_failure(error)) }
            }
        })
    }
    pub fn metadata(&self) -> std::result::Result<String, JsValue> {
        self.store.context().observe().map_err(leader_failure)?;
        let text = self.state.borrow().as_ref().ok_or_else(|| refused("historical closed", None))?.metadata().map_err(leader_failure)?;
        self.store.context().observe().map_err(leader_failure)?;
        Ok(text)
    }
    pub fn close(&self) -> Promise {
        self.state.borrow_mut().take(); self.store.revoke(); let store = self.store.clone();
        future_to_promise(async move { store.quiesce_and_release().await.map_err(|e| refused("terminal cleanup", Some(e)))?; Ok(JsValue::UNDEFINED) })
    }
}
#[cfg(feature = "browser-owned-leader-recovery")]
impl Drop for PlatformHistoricalPrepared {
    fn drop(&mut self) { self.state.get_mut().take(); self.store.revoke(); }
}

#[cfg(feature = "browser-owned-leader-recovery")]
async fn catalog_ack(control: &Control, call: std::result::Result<Promise, JsValue>) -> super::Result<JsValue> {
    let result = match call {
        Ok(promise) => wasm_bindgen_futures::JsFuture::from(promise).await,
        Err(error) => Err(error),
    };
    result.map_err(|error| {
        let cause = Reflect::get(&error, &"cause".into()).ok().and_then(|v| v.as_string());
        let cause = cause.as_deref().filter(|v| ["capacity", "unavailable", "schema", "authority", "association", "index", "identity", "encoding", "bounds", "revision", "phase", "duplicate", "readback", "result", "randomness", "enrollment_exists", "durability", "quota", "database", "aborted", "unsupported", "lock", "busy", "closed", "wallet_changed", "wallet_identity", "page", "page_changed", "authentication", "catalog_header"].contains(v)).unwrap_or("unknown");
        let outcome = Reflect::get(&error, &"outcome".into()).ok().and_then(|v| v.as_string());
        let kind = match outcome.as_deref() { Some("Refused") => "Refused", Some("Conflict") => "Conflict", Some("ConfirmedNotWritten") => "ConfirmedNotWritten", _ => "OutcomeUnknown" };
        let not_written = if kind == "ConfirmedNotWritten" {
            match Reflect::get(&error, &"notWritten".into()).ok().and_then(|v| v.as_string()).as_deref() {
                Some("TerminalAbort") => Some("TerminalAbort"), _ => Some("NotSubmitted"),
            }
        } else { None };
        let receipt = js(&serde_json::json!({"schema":1,"kind":kind,"cause":format!("catalog {cause}"),"notWritten":not_written}));
        let _ = Reflect::set(&receipt, &"operation".into(), &BigInt::from(0u64).into());
        control.catalog_failure.replace(Some(receipt));
        super::Failure::Readback
    })
}

#[cfg(feature = "browser-funded-leader")]
impl Control {
    fn funded_preview(&self, policy_json: &str) -> super::Result<String> {
        self.observe().map_err(super::Failure::Protocol)?;
        if self.abort.borrow().is_some() || !self.recovery_ready.get() {
            return Err(super::Failure::Reserved);
        }
        let actor = self
            .leader
            .borrow()
            .clone()
            .ok_or(super::Failure::NotInitialized)?;
        let mut engine = actor.0.engine.borrow_mut();
        let engine = engine.as_mut().ok_or(super::Failure::NotInitialized)?;
        let now = actor.0.guard(engine)?;
        let super::StateEngine::LeaderRecoveryV5(v) = &engine.flavor else {
            return Err(super::Failure::Identity);
        };
        if v.state.stage != super::state_leader_recovery::Stage::Prepared {
            return Err(super::Failure::Reserved);
        }
        let policy = super::leader_settlement::FundingPolicy::parse(policy_json)?;
        policy.assert_preview(now, v.state.own.context.maker.scriptless_amount(), engine.session.direction.pair().privacy)?;
        let ready = self.recovery_acknowledgement.borrow();
        let ready = ready.as_ref().ok_or(super::Failure::Identity)?;
        let completion = self.completion.borrow();
        let completion = completion.as_ref().ok_or(super::Failure::Identity)?;
        let mut h = super::Sha256::new();
        use sha2::Digest;
        let session = engine.session.digest();
        let ready_digest = super::hash(ready.as_bytes());
        let policy_digest = policy.digest()?;
        h.update(b"Smirk/native-leader/funded-preparation/v1\0");
        h.update(session);
        h.update(ready_digest);
        h.update(policy_digest);
        h.update(
            super::owner_keys::hex32(&completion.operation_id).map_err(super::Failure::Protocol)?,
        );
        let binding: [u8; 32] = h.finalize().into();
        let result=serde_json::to_string(&serde_json::json!({"schema":1,"session32":hex::encode(session),"readyAcknowledgementDigest32":hex::encode(ready_digest),"policyDigest32":hex::encode(policy_digest),"stageBinding32":hex::encode(binding)})).map_err(|_|super::Failure::Encoding)?;
        actor.0.guard(engine)?;
        Ok(result)
    }
}

#[cfg(feature = "browser-funded-leader")]
#[path = "browser_settlement.rs"]
mod funded;

#[cfg(feature = "browser-funded-leader")]
impl Control {
    fn prepare_funded(self: &Rc<Self>, capability: &JsValue) -> Promise {
        let prepared = (|| {
            if self.abort.borrow().is_some() {
                return Err(super::Failure::Busy);
            }
            self.observe().map_err(super::Failure::Protocol)?;
            let claim =
                funded::claim_preparation(capability).map_err(|_| super::Failure::Identity)?;
            let policy = field(&claim, "policyJson")
                .map_err(|_| super::Failure::Encoding)?
                .as_string()
                .ok_or(super::Failure::Encoding)?;
            let expected = self.funded_preview(&policy)?;
            let expected: serde_json::Value =
                serde_json::from_str(&expected).map_err(|_| super::Failure::Encoding)?;
            for name in [
                "session32",
                "readyAcknowledgementDigest32",
                "policyDigest32",
                "stageBinding32",
            ] {
                if field(&claim, name)
                    .map_err(|_| super::Failure::Identity)?
                    .as_string()
                    .as_deref()
                    != expected[name].as_str()
                {
                    return Err(super::Failure::Identity);
                }
            }
            if field(&claim, "schema")
                .map_err(|_| super::Failure::Identity)?
                .as_f64()
                != Some(1.0)
            {
                return Err(super::Failure::Identity);
            }
            self.lifetime
                .consume_stage(
                    "prepare-funded-leader",
                    expected["stageBinding32"]
                        .as_str()
                        .ok_or(super::Failure::Identity)?,
                )
                .map_err(super::Failure::Protocol)?;
            let actor = self
                .leader
                .borrow()
                .clone()
                .ok_or(super::Failure::NotInitialized)?;
            let (association, key, descriptor) = {
                let mut engine = actor.0.engine.borrow_mut();
                let e = engine.as_mut().ok_or(super::Failure::NotInitialized)?;
                actor.0.guard(e)?;
                let super::StateEngine::LeaderRecoveryV5(v) = &e.flavor else {
                    return Err(super::Failure::Identity);
                };
                let wallet = v.original.admission.public.maker.wallet();
                let text = self
                    .recovery_descriptor
                    .borrow()
                    .clone()
                    .ok_or(super::Failure::Identity)?;
                let descriptor = super::owned_leader_recovery::Descriptor::parse(&text, wallet)?;
                let ack_text = self
                    .recovery_acknowledgement
                    .borrow()
                    .clone()
                    .ok_or(super::Failure::Identity)?;
                let ack = super::owned_leader_recovery::PreparedAcknowledgement::parse(&ack_text)?;
                let (source_v5, ready_prepared) = ack.settlement_source(&descriptor, &v.state)?;
                if e.revision != Some(source_v5) {
                    return Err(super::Failure::Identity);
                }
                let completion = self.completion.borrow();
                let c = completion.as_ref().ok_or(super::Failure::Identity)?;
                let a = super::leader_settlement::Association {
                    wallet,
                    protocol_namespace: e.namespace().0,
                    session: e.session.digest(),
                    graph: v.state.own.graph.digest,
                    reservation: super::owner_keys::hex32(&c.operation_id)
                        .map_err(super::Failure::Protocol)?,
                    plan: super::owner_keys::hex32(&c.plan_digest)
                        .map_err(super::Failure::Protocol)?,
                    history: super::owner_keys::hex32(&c.authority_history)
                        .map_err(super::Failure::Protocol)?,
                    source_v5,
                    ready_prepared,
                    ready_ack: super::hash(ack_text.as_bytes()),
                    recovery_descriptor: text,
                    recovery_acknowledgement: ack_text,
                };
                let p = super::leader_settlement::FundingPolicy::parse(&policy)?;
                let public = a.pending_descriptor(
                    &p,
                    self.binding.descriptor().backend_identity(),
                    &v.state.own.graph.lock,
                )?;
                let key = a.protector(&e.protector);
                (a, key, public)
            };
            let host = self
                .recovery_host
                .borrow()
                .clone()
                .ok_or(super::Failure::Identity)?;
            Ok((actor, association, key, descriptor, policy, host))
        })();
        let (actor, association, key, descriptor, policy, host) = match prepared {
            Ok(v) => v,
            Err(e) => {
                self.stop();
                return Promise::reject(&leader_failure(e));
            }
        };
        let (abort, registration) = AbortHandle::new_pair();
        self.abort.replace(Some(abort));
        let control = Rc::clone(self);
        future_to_promise(async move {
            use futures::FutureExt;
            let opening_association = association.copy().map_err(leader_failure)?;
            let backend = control.binding.descriptor().backend_identity();
            let public_descriptor = descriptor.clone();
            // Register acquisition before awaiting; cleanup drives a late result to terminal.
            let admission = Rc::clone(&control);
            let acquisition = async move {
                admission.observe().map_err(super::Failure::Protocol)?;
                let value = funded::call(funded::open(&host, &public_descriptor)).await?;
                match funded::Store::new(value.clone(), &opening_association, backend) {
                    Ok(store) => Ok(Rc::new(store)),
                    Err(error) => {
                        funded::close_unclaimed(value).await;
                        Err(error)
                    }
                }
            }
            .boxed_local()
            .shared();
            control
                .settlement_acquisition
                .replace(Some(acquisition.clone()));
            let opening = acquisition.clone();
            let work = async {
                let store = opening.await?;
                control.observe().map_err(super::Failure::Protocol)?;
                let result = async {
                    let pending = super::state_leader_settlement::acknowledge_pending(
                        store.as_ref(),
                        association.copy()?,
                        super::hash(descriptor.as_bytes()),
                    )
                    .await?;
                    control.observe().map_err(super::Failure::Protocol)?;
                    match actor.begin(super::Request::AdmitLockSpend)?.await? {
                        super::PublicResult::LockSpendReserved => {}
                        _ => return Err(super::Failure::Identity),
                    };
                    match actor.begin(super::Request::MaterializeLockSpend)?.await? {
                        super::PublicResult::LockSpendPrepared(_) => {}
                        _ => return Err(super::Failure::Identity),
                    };
                    match actor
                        .begin(super::Request::PrepareSettlementMessages {
                            pending: Box::new(pending),
                        })?
                        .await?
                    {
                        super::PublicResult::SettlementMessagesPrepared => {}
                        _ => return Err(super::Failure::Identity),
                    };
                    let capsule = {
                        let mut engine = actor.0.engine.borrow_mut();
                        let e = engine.as_mut().ok_or(super::Failure::NotInitialized)?;
                        let now = actor.0.guard(e)?;
                        let super::StateEngine::LeaderLockSpendV6(v) = &e.flavor else {
                            return Err(super::Failure::Identity);
                        };
                        super::leader_settlement::SettlementCapsule::from_retained(
                            v,
                            association,
                            e.revision.ok_or(super::Failure::Identity)?,
                            super::leader_settlement::FundingPolicy::parse(&policy)?,
                            super::leader_settlement::cached_release(v)?,
                            now,
                        )?
                    };
                    let record = super::state_leader_settlement::Record::new(capsule)?;
                    let checkpoint = super::state_leader_settlement::persist(
                        store.as_ref(),
                        &record,
                        &key,
                        1,
                        None,
                        &mut OsRng,
                    )
                    .await?;
                    control.observe().map_err(super::Failure::Protocol)?;
                    actor.quiesce_and_release().await?;
                    control.observe().map_err(super::Failure::Protocol)?;
                    control.leader.borrow_mut().take();
                    Ok((record, checkpoint))
                }
                .await;
                match result {
                    Ok((record, checkpoint)) => {
                        Ok(funded::Actor::new(store, key, record, checkpoint, true))
                    }
                    Err(e) => {
                        use super::state_leader_settlement::SettlementStore;
                        store.revoke();
                        let _ = store.close().await;
                        Err(e)
                    }
                }
            };
            let result = Abortable::new(work, registration).await;
            control.abort.borrow_mut().take();
            let final_result = match result {
                Ok(Ok(settlement)) => {
                    let store = Rc::clone(&settlement.store);
                    let (value, retained) = funded::handle(settlement);
                    let final_check = control
                        .observe()
                        .map_err(super::Failure::Protocol)
                        .and_then(|_| {
                            use super::state_leader_settlement::SettlementStore;
                            store.check_live()
                        });
                    match final_check {
                        Ok(()) => Ok(value),
                        Err(e) => {
                            use super::state_leader_settlement::SettlementStore;
                            retained.stop();
                            let _ = store.close().await;
                            Err(e)
                        }
                    }
                }
                Ok(Err(e)) => Err(e),
                Err(_) => Err(super::Failure::Revoked),
            };
            if final_result.is_err() {
                if let Ok(store) = acquisition.await {
                    use super::state_leader_settlement::SettlementStore;
                    let _ = store.close().await;
                }
            }
            control.settlement_acquisition.borrow_mut().take();
            match final_result {
                Ok(value) => {
                    control.stage_deadline.set(None);
                    Ok(value)
                }
                Err(error) => {
                    control.stop();
                    Err(leader_failure(error))
                }
            }
        })
    }
}

impl Control {
    fn close(self:&Rc<Self>)->Promise {
        self.stop();
        let c = Rc::clone(self);
        future_to_promise(async move {
            #[cfg(feature = "browser-owned-leader-preparation")]
            let leader_result = {
                let actor = c.leader.borrow().clone();
                match actor { Some(actor) => actor.quiesce_and_release().await.map_err(leader_failure), None => Ok(()) }
            };
            #[cfg(feature="browser-funded-leader")]
            let settlement_result={
                use super::state_leader_settlement::SettlementStore;
                let pending=c.settlement_acquisition.borrow().clone();
                match pending{Some(pending)=>match pending.await{Ok(store)=>store.close().await.map_err(leader_failure),Err(_)=>Ok(())},None=>Ok(())}
            };
            let outbox_result = c.store.close().await.map_err(|e| refused("terminal cleanup", Some(e)));
            #[cfg(feature="browser-funded-leader")]
            settlement_result?;
            #[cfg(feature = "browser-owned-leader-preparation")]
            leader_result?;
            outbox_result?;
            Ok(js(
                &serde_json::json!({"schema":1,"tag":"closed","fundingReady":false}),
            ))
        })
    }
}

#[cfg(feature="browser-owned-reverse")]
#[path="browser_reverse_requester.rs"]
pub(super) mod reverse;
