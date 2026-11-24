use super::*;
use crate::basicswap::protocol_vault_async::{self as native, state_leader_settlement as state};
use state::SettlementStore as _;
#[wasm_bindgen(raw_module = "@smirk/internal/protocol-owner")]
extern "C" {
    #[wasm_bindgen(catch,js_name=claimLeaderSettlementPreparation)]
    pub(super) fn claim_preparation(capability: &JsValue) -> std::result::Result<JsValue, JsValue>;
    #[wasm_bindgen(catch,js_name=claimHistoricalSettlement)]
    fn claim_historical(capability: &JsValue) -> std::result::Result<JsValue, JsValue>;
    #[wasm_bindgen(catch,js_name=claimSettlementAction)]
    fn claim_action(
        host: &JsValue,
        capability: &JsValue,
        action: &str,
        binding: &str,
    ) -> std::result::Result<JsValue, JsValue>;
    #[wasm_bindgen(catch,js_name=observeSettlementAction)]
    fn observe_action(grant: &JsValue) -> std::result::Result<JsValue, JsValue>;
}
#[wasm_bindgen(raw_module = "@smirk/internal/protocol-bridge-host")]
extern "C" {
    #[wasm_bindgen(catch,js_name=openLeaderSettlement)]
    pub(super) fn open(host: &JsValue, descriptor: &str) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch,js_name=observeLeaderSettlement)]
    fn observe(host: &JsValue) -> std::result::Result<JsValue, JsValue>;
    #[wasm_bindgen(catch,js_name=revokeLeaderSettlement)]
    fn revoke(host: &JsValue) -> std::result::Result<(), JsValue>;
    #[wasm_bindgen(catch,js_name=closeLeaderSettlement)]
    fn close(host: &JsValue) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch,js_name=loadLeaderSettlement)]
    fn load(host: &JsValue) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch,js_name=compareReplaceLeaderSettlement)]
    fn compare_replace(
        host: &JsValue,
        expected_revision: &str,
        expected_digest: &JsValue,
        next_revision: &str,
        bytes: &Uint8Array,
    ) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch,js_name=readbackLeaderSettlement)]
    fn readback(host: &JsValue) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch,js_name=completeLeaderSettlement)]
    fn complete(host: &JsValue, acknowledgement: &str) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch,js_name=registerSettlementWowWatch)]
    fn register_watch(
        host: &JsValue,
        grant: &JsValue,
        address: &str,
        view: &Uint8Array,
        origin: &str,
        preparation: &str,
    ) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch,js_name=discoverSettlementWowDeposits)]
    fn discover_deposits(
        host: &JsValue,
        grant: &JsValue,
        address: &str,
        view: &Uint8Array,
        origin: &str,
        preparation: &str,
    ) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch,js_name=observeSettlementLtc)]
    fn ltc_evidence(
        host: &JsValue,
        grant: &JsValue,
        request: &str,
    ) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch,js_name=readSettlementWowEvidence)]
    fn wow_evidence(
        host: &JsValue,
        grant: &JsValue,
        transaction: &str,
        real_index: &JsValue,
        prior_height: &JsValue,
    ) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(catch,js_name=dispatchSettlementEffect)]
    fn dispatch(
        host: &JsValue,
        grant: &JsValue,
        kind: &str,
        wire: &Uint8Array,
        local_id: &str,
    ) -> std::result::Result<Promise, JsValue>;
}
fn get(value: &JsValue, name: &str) -> native::Result<JsValue> {
    Reflect::get(value, &name.into()).map_err(|_| native::Failure::Encoding)
}
fn integer(value: JsValue) -> native::Result<u64> {
    u64::try_from(
        value
            .dyn_into::<BigInt>()
            .map_err(|_| native::Failure::Encoding)?,
    )
    .map_err(|_| native::Failure::Encoding)
}
fn text(value: &JsValue, name: &str) -> native::Result<String> {
    get(value, name)?
        .as_string()
        .ok_or(native::Failure::Encoding)
}
fn bytes32(value: &JsValue, name: &str) -> native::Result<[u8; 32]> {
    native::owner_keys::hex32(&text(value, name)?).map_err(native::Failure::Protocol)
}
fn exact(value: &JsValue, names: &[&str]) -> bool {
    if !value.is_object() || value.is_null() || js_sys::Array::is_array(value) {
        return false;
    }
    let keys = js_sys::Object::keys(&js_sys::Object::from(value.clone()));
    keys.length() as usize == names.len()
        && keys
            .iter()
            .all(|key| key.as_string().is_some_and(|v| names.contains(&v.as_str())))
}
pub(super) async fn call(value: std::result::Result<Promise, JsValue>) -> native::Result<JsValue> {
    match value {
        Ok(p) => wasm_bindgen_futures::JsFuture::from(p)
            .await
            .map_err(|e| storage_error(&e)),
        Err(e) => Err(storage_error(&e)),
    }
}
fn storage_error(value: &JsValue) -> native::Failure {
    let outcome = Reflect::get(value, &"outcome".into())
        .ok()
        .and_then(|v| v.as_string());
    let cause = Reflect::get(value, &"cause".into())
        .ok()
        .and_then(|v| v.as_string());
    if outcome.as_deref() == Some("Conflict") {
        return native::Failure::Storage(StoreError::Conflict);
    }
    if outcome.as_deref() == Some("ConfirmedNotWritten") {
        let terminal = Reflect::get(value, &"notWritten".into())
            .ok()
            .and_then(|v| v.as_string())
            .as_deref()
            == Some("TerminalAbort");
        return native::Failure::Storage(StoreError::ConfirmedNotWritten(
            native::OperationId(1),
            if terminal {
                native::store::NotWritten::TerminalAbort
            } else {
                native::store::NotWritten::NotSubmitted
            },
        ));
    }
    if outcome.as_deref() == Some("Refused") {
        return native::Failure::Protocol(Error(match cause.as_deref() {
            Some("capacity") => "settlement capacity",
            Some("phase") => "settlement phase",
            Some("authority") => "settlement authority",
            Some("unavailable") => "settlement unavailable",
            Some("authentication") => "settlement authentication",
            Some("durability") => "settlement durability",
            Some("readback") => "settlement readback",
            _ => "settlement refused",
        }));
    }
    native::Failure::Storage(StoreError::OutcomeUnknown(native::OperationId(1)))
}
struct Observation {
    now: u64,
    monotonic: u64,
    generation: u64,
    wallet: [u8; 32],
    session: [u8; 32],
    backend: [u8; 32],
}
fn observation(value: &JsValue) -> native::Result<Observation> {
    if !exact(
        value,
        &[
            "now",
            "monotonicMs",
            "generation",
            "wallet32",
            "session32",
            "backend32",
            "active",
        ],
    ) || get(value, "active")?.as_bool() != Some(true)
    {
        return Err(native::Failure::Revoked);
    }
    Ok(Observation {
        now: integer(get(value, "now")?)?,
        monotonic: integer(get(value, "monotonicMs")?)?,
        generation: integer(get(value, "generation")?)?,
        wallet: bytes32(value, "wallet32")?,
        session: bytes32(value, "session32")?,
        backend: bytes32(value, "backend32")?,
    })
}
pub(super) struct Store {
    pub(super) host: JsValue,
    active: Cell<bool>,
    initial: Observation,
    last_now: Cell<u64>,
    last_monotonic: Cell<u64>,
    grant: RefCell<Option<Grant>>,
}
impl Store {
    pub(super) fn new(
        host: JsValue,
        association: &native::leader_settlement::Association,
        backend: [u8; 32],
    ) -> native::Result<Self> {
        let initial = observation(&observe(&host).map_err(|e| storage_error(&e))?)?;
        if initial.wallet != association.wallet
            || initial.session != association.session
            || initial.backend != backend
        {
            return Err(native::Failure::Identity);
        }
        let now = initial.now;
        let mono = initial.monotonic;
        Ok(Self {
            host,
            active: Cell::new(true),
            initial,
            last_now: Cell::new(now),
            last_monotonic: Cell::new(mono),
            grant: RefCell::new(None),
        })
    }
    pub(super) fn now(&self) -> native::Result<u64> {
        if !self.active.get() {
            return Err(native::Failure::Revoked);
        }
        let v = observation(&observe(&self.host).map_err(|e| storage_error(&e))?)?;
        if v.wallet != self.initial.wallet
            || v.session != self.initial.session
            || v.backend != self.initial.backend
            || v.generation != self.initial.generation
            || v.now < self.last_now.get()
            || v.monotonic < self.last_monotonic.get()
        {
            self.revoke();
            return Err(native::Failure::Revoked);
        }
        if let Some(grant) = self.grant.borrow().as_ref() {
            grant.check(&v)?;
        }
        self.last_now.set(v.now);
        self.last_monotonic.set(v.monotonic);
        Ok(v.now)
    }
    fn claim(
        &self,
        capability: &JsValue,
        action: &str,
        binding: [u8; 32],
    ) -> native::Result<JsValue> {
        self.check_live()?;
        if self.grant.borrow().is_some() {
            return Err(native::Failure::Busy);
        }
        let raw = claim_action(&self.host, capability, action, &hex::encode(binding))
            .map_err(|e| storage_error(&e))?;
        let grant = Grant::new(
            raw,
            &self.initial,
            self.last_now.get(),
            self.last_monotonic.get(),
        )?;
        let value = grant.raw.clone();
        self.grant.replace(Some(grant));
        self.check_live()?;
        Ok(value)
    }
}
struct Grant {
    raw: JsValue,
    now: u64,
    monotonic: u64,
    deadline: u64,
    generation: u64,
    wallet: [u8; 32],
    session: [u8; 32],
    backend: [u8; 32],
}
impl Grant {
    fn new(raw: JsValue, initial: &Observation, now: u64, monotonic: u64) -> native::Result<Self> {
        let v = observe_action(&raw).map_err(|e| storage_error(&e))?;
        if !exact(
            &v,
            &[
                "now",
                "monotonicMs",
                "generation",
                "wallet32",
                "session32",
                "backend32",
                "deadline",
            ],
        ) {
            return Err(native::Failure::Identity);
        }
        let value = Self {
            raw,
            now: integer(get(&v, "now")?)?,
            monotonic: integer(get(&v, "monotonicMs")?)?,
            deadline: integer(get(&v, "deadline")?)?,
            generation: integer(get(&v, "generation")?)?,
            wallet: bytes32(&v, "wallet32")?,
            session: bytes32(&v, "session32")?,
            backend: bytes32(&v, "backend32")?,
        };
        if value.now < now
            || value.monotonic < monotonic
            || value.deadline <= value.now
            || value.deadline > value.now.checked_add(30).ok_or(native::Failure::Clock)?
            || value.generation != initial.generation
            || value.wallet != initial.wallet
            || value.session != initial.session
            || value.backend != initial.backend
        {
            return Err(native::Failure::Identity);
        }
        Ok(value)
    }
    fn check(&self, host: &Observation) -> native::Result<()> {
        let v = observe_action(&self.raw).map_err(|e| storage_error(&e))?;
        if !exact(
            &v,
            &[
                "now",
                "monotonicMs",
                "generation",
                "wallet32",
                "session32",
                "backend32",
                "deadline",
            ],
        ) {
            return Err(native::Failure::Identity);
        }
        let now = integer(get(&v, "now")?)?;
        let mono = integer(get(&v, "monotonicMs")?)?;
        if now < self.now
            || mono < self.monotonic
            || now >= self.deadline
            || mono - self.monotonic >= 30_000
            || now < host.now
            || mono < host.monotonic
            || integer(get(&v, "deadline")?)? != self.deadline
            || integer(get(&v, "generation")?)? != self.generation
            || bytes32(&v, "wallet32")? != self.wallet
            || bytes32(&v, "session32")? != self.session
            || bytes32(&v, "backend32")? != self.backend
        {
            return Err(native::Failure::Clock);
        }
        Ok(())
    }
}
impl state::sealed::Sealed for Store {}
impl state::SettlementStore for Store {
    fn check_live(&self) -> native::Result<()> {
        self.now().map(|_| ())
    }
    fn revoke(&self) {
        if self.active.replace(false) {
            let _ = revoke(&self.host);
        }
    }
    async fn load(&self) -> native::Result<state::Snapshot> {
        self.check_live()?;
        let v = call(load(&self.host)).await?;
        self.check_live()?;
        snapshot(&v)
    }
    async fn compare_replace(
        &self,
        expected: u64,
        digest: Option<[u8; 32]>,
        next: u64,
        bytes: &[u8],
    ) -> native::Result<()> {
        self.check_live()?;
        let buffer = Transfer(Uint8Array::from(bytes));
        let d = digest.map_or(JsValue::NULL, |v| JsValue::from(hex::encode(v)));
        call(compare_replace(
            &self.host,
            &expected.to_string(),
            &d,
            &next.to_string(),
            &buffer.0,
        ))
        .await?;
        self.check_live()
    }
    async fn readback(&self) -> native::Result<state::Snapshot> {
        self.check_live()?;
        let v = call(readback(&self.host)).await?;
        self.check_live()?;
        snapshot(&v)
    }
    async fn close(&self) -> native::Result<()> {
        self.revoke();
        call(close(&self.host)).await?;
        Ok(())
    }
}
fn snapshot(v: &JsValue) -> native::Result<state::Snapshot> {
    if !exact(v, &["phase", "revision", "ciphertext", "digest32"]) {
        return Err(native::Failure::Identity);
    }
    let revision = text(v, "revision")?
        .parse::<u64>()
        .map_err(|_| native::Failure::Revision)?;
    if revision.to_string() != text(v, "revision")? || revision == 0 {
        return Err(native::Failure::Revision);
    }
    let phase = text(v, "phase")?;
    let raw = get(v, "ciphertext")?;
    let digest = get(v, "digest32")?;
    match phase.as_str() {
        "Pending" if revision == 1 && raw.is_null() && digest.is_null() => Ok(state::Snapshot {
            phase: state::Phase::Pending,
            revision,
            digest: None,
            ciphertext: None,
        }),
        "Ready" if revision >= 2 => {
            let bytes = raw
                .dyn_into::<Uint8Array>()
                .map_err(|_| native::Failure::Encoding)?;
            if bytes.length() == 0
                || bytes.length() as usize > native::checkpoint::MAX_CHECKPOINT_BYTES
            {
                return Err(native::Failure::Encoding);
            }
            let digest =
                native::owner_keys::hex32(&digest.as_string().ok_or(native::Failure::Encoding)?)
                    .map_err(native::Failure::Protocol)?;
            let bytes = bytes.to_vec();
            if native::hash(&bytes) != digest {
                return Err(native::Failure::Readback);
            }
            Ok(state::Snapshot {
                phase: state::Phase::Ready,
                revision,
                digest: Some(digest),
                ciphertext: Some(bytes),
            })
        }
        _ => Err(native::Failure::Reserved),
    }
}
pub(super) struct Actor {
    pub(super) store: Rc<Store>,
    allow_initial_funding: bool,
    key: RefCell<Option<Zeroizing<[u8; 32]>>>,
    record: RefCell<Option<state::Record>>,
    checkpoint: Cell<[u8; 32]>,
    funding_binding: RefCell<Option<JsValue>>,
    abort: RefCell<Option<AbortHandle>>,
    closed: Cell<bool>,
    closing: RefCell<
        Option<
            futures::future::Shared<futures::future::LocalBoxFuture<'static, native::Result<()>>>,
        >,
    >,
}
impl Actor {
    pub(super) fn new(
        store: Rc<Store>,
        key: Zeroizing<[u8; 32]>,
        record: state::Record,
        checkpoint: [u8; 32],
        allow_initial_funding: bool,
    ) -> Self {
        Self {
            store,
            allow_initial_funding,
            key: RefCell::new(Some(key)),
            record: RefCell::new(Some(record)),
            checkpoint: Cell::new(checkpoint),
            funding_binding: RefCell::new(None),
            abort: RefCell::new(None),
            closed: Cell::new(false),
            closing: RefCell::new(None),
        }
    }
    pub(super) fn stop(&self) {
        self.closed.set(true);
        self.store.revoke();
        if let Some(abort) = self.abort.borrow_mut().take() {
            abort.abort();
        }
        self.record.borrow_mut().take();
        self.key.borrow_mut().take();
        self.funding_binding.borrow_mut().take();
    }
    fn ltc_evidence_request(&self) -> native::Result<String> {
        self.store.check_live()?;
        if self.closed.get() || self.abort.borrow().is_some() {
            return Err(native::Failure::Busy);
        }
        let request = self.record.borrow().as_ref()
            .ok_or(native::Failure::NotInitialized)?.ltc_request()?;
        self.store.check_live()?;
        Ok(request)
    }
    fn retained_wow_sweep(&self) -> native::Result<String> {
        self.store.check_live()?;
        if self.closed.get() || self.abort.borrow().is_some() {
            return Err(native::Failure::Busy);
        }
        let identity = self.record.borrow().as_ref()
            .ok_or(native::Failure::NotInitialized)?.retained_sweep_identity(self.checkpoint.get())?;
        self.store.check_live()?;
        Ok(identity)
    }
    fn metadata(&self) -> native::Result<String> {
        self.store.check_live()?;
        if self.closed.get() || self.abort.borrow().is_some() {
            return Err(native::Failure::Busy);
        }
        let text = self
            .record
            .borrow()
            .as_ref()
            .ok_or(native::Failure::NotInitialized)?
            .metadata(self.checkpoint.get())?;
        self.store.check_live()?;
        Ok(text)
    }
}
/// Opaque, owner-bound observation. It is not a ledger or financial permit.
#[wasm_bindgen]
pub struct PlatformSettledSources {
    actor: std::rc::Weak<Actor>,
    proof: state::SettledSources,
}
#[wasm_bindgen]
impl PlatformSettledSources {
    pub fn inspect(&self) -> std::result::Result<String, JsValue> {
        let actor = self.actor.upgrade().ok_or_else(|| leader_failure(native::Failure::Revoked))?;
        actor.store.check_live().map_err(leader_failure)?;
        if actor.closed.get() || actor.abort.borrow().is_some() {
            return Err(leader_failure(native::Failure::Busy));
        }
        let text = self.proof.inspect(actor.record.borrow().as_ref()
            .ok_or_else(|| leader_failure(native::Failure::NotInitialized))?, actor.checkpoint.get())
            .map_err(leader_failure)?;
        actor.store.check_live().map_err(leader_failure)?;
        Ok(text)
    }
}

#[wasm_bindgen]
pub struct PlatformLeaderSettlement {
    inner: Rc<Actor>,
}
impl PlatformLeaderSettlement {
    fn with_refund_history(
        &self, host: &JsValue, operation: impl FnOnce(&state::Record, [u8; 32]) -> native::Result<String>,
    ) -> std::result::Result<String, JsValue> {
        let actor = &self.inner;
        if actor.allow_initial_funding || !js_sys::Object::is(host, &actor.store.host) {
            return Err(leader_failure(native::Failure::Identity));
        }
        actor.store.check_live().map_err(leader_failure)?;
        if actor.closed.get() || actor.abort.borrow().is_some() {
            return Err(leader_failure(native::Failure::Busy));
        }
        let result = operation(
            actor.record.borrow().as_ref().ok_or_else(|| leader_failure(native::Failure::NotInitialized))?,
            actor.checkpoint.get(),
        ).map_err(leader_failure)?;
        actor.store.check_live().map_err(leader_failure)?;
        Ok(result)
    }
}

#[wasm_bindgen]
impl PlatformLeaderSettlement {
    pub fn metadata(&self) -> std::result::Result<String, JsValue> {
        self.inner.metadata().map_err(leader_failure)
    }
    /// Read-only public chain request from the currently authenticated retained capsule.
    #[wasm_bindgen(js_name=ltcEvidenceRequest)]
    pub fn ltc_evidence_request(&self) -> std::result::Result<String, JsValue> {
        self.inner.ltc_evidence_request().map_err(leader_failure)
    }
    /// Fixed request for the retained signed sweep, with its retained prior anchor.
    #[wasm_bindgen(js_name=sweepInclusionRequest)]
    pub fn sweep_inclusion_request(&self) -> std::result::Result<String, JsValue> {
        self.inner.store.check_live().map_err(leader_failure)?;
        if self.inner.closed.get() || self.inner.abort.borrow().is_some() {
            return Err(leader_failure(native::Failure::Busy));
        }
        let request = self.inner.record.borrow().as_ref()
            .ok_or_else(|| leader_failure(native::Failure::NotInitialized))?
            .sweep_inclusion_request().map_err(leader_failure)?;
        self.inner.store.check_live().map_err(leader_failure)?;
        serde_json::to_string(&request).map_err(|_| leader_failure(native::Failure::Encoding))
    }
    /// Authenticate positive source observations, without granting ledger authority.
    #[wasm_bindgen(js_name=observeSettledSources)]
    pub fn observe_settled_sources(&self, host: &JsValue, ltc: &str, wow: &str) -> std::result::Result<PlatformSettledSources, JsValue> {
        if !js_sys::Object::is(host, &self.inner.store.host) {
            return Err(leader_failure(native::Failure::Identity));
        }
        if ltc.is_empty() || ltc.len() > 2 * 1024 * 1024 || wow.is_empty() || wow.len() > 8 * 1024 * 1024 {
            return Err(leader_failure(native::Failure::Encoding));
        }
        self.inner.store.check_live().map_err(leader_failure)?;
        if self.inner.closed.get() || self.inner.abort.borrow().is_some() {
            return Err(leader_failure(native::Failure::Busy));
        }
        let proof = self.inner.record.borrow().as_ref()
            .ok_or_else(|| leader_failure(native::Failure::NotInitialized))?
            .observe_settled_sources(self.inner.checkpoint.get(), ltc.as_bytes(), wow.as_bytes())
            .map_err(leader_failure)?;
        self.inner.store.check_live().map_err(leader_failure)?;
        Ok(PlatformSettledSources { actor: Rc::downgrade(&self.inner), proof })
    }

    /// Fixed Litecoin lookup for the sealed original refund graph.
    #[wasm_bindgen(js_name=refundHistoryRequest)]
    pub fn refund_history_request(&self, host: &JsValue) -> std::result::Result<String, JsValue> {
        self.with_refund_history(host, |record, _| record.refund_history_request())
    }

    /// Check source evidence for the historical refund. The observation grants no authority.
    #[wasm_bindgen(js_name=observeRefundHistory)]
    pub fn observe_refund_history(&self, host: &JsValue, ltc: &str) -> std::result::Result<String, JsValue> {
        if ltc.is_empty() || ltc.len() > 2 * 1024 * 1024 {
            return Err(leader_failure(native::Failure::Encoding));
        }
        self.with_refund_history(host, |record, checkpoint| {
            record.observe_confirmed_refund_spend(checkpoint, ltc.as_bytes())?.inspect(record, checkpoint)
        })
    }

    /// Identity of the exact original child inside this live historical actor.
    #[wasm_bindgen(js_name=originalChildIdentity)]
    pub fn original_child_identity(&self,host:&JsValue)->std::result::Result<String,JsValue> {
        if !js_sys::Object::is(host,&self.inner.store.host){return Err(leader_failure(native::Failure::Identity));}
        self.inner.store.check_live().map_err(leader_failure)?;
        if self.inner.closed.get()||self.inner.abort.borrow().is_some(){return Err(leader_failure(native::Failure::Busy));}
        let identity=self.inner.record.borrow().as_ref().ok_or_else(||leader_failure(native::Failure::NotInitialized))?
            .original_child_identity(self.inner.checkpoint.get()).map_err(leader_failure)?;
        self.inner.store.check_live().map_err(leader_failure)?;Ok(identity)
    }

    /// Authenticated submitted transaction identity; never signed bytes or retry authority.
    #[wasm_bindgen(js_name=retainedWowSweep)]
    pub fn retained_wow_sweep(&self) -> std::result::Result<String, JsValue> {
        self.inner.retained_wow_sweep().map_err(leader_failure)
    }
    #[cfg(feature = "browser-funded-leader-fixtures")]
    #[wasm_bindgen(js_name=fixtureWowEvidence)]
    pub fn fixture_wow_evidence(&self, ring: bool) -> std::result::Result<Vec<u8>, JsValue> {
        self.inner.store.check_live().map_err(leader_failure)?;
        let bytes = {
            let record = self.inner.record.borrow();
            record
                .as_ref()
                .ok_or_else(|| refused("fixture case unavailable", None))?
                .capsule
                .synthetic_evidence(ring)
        };
        self.inner.store.check_live().map_err(leader_failure)?;
        Ok(bytes)
    }
    /// Fixture-only selected-source data for the exact retained submitted sweep.
    #[cfg(feature = "browser-funded-leader-fixtures")]
    #[wasm_bindgen(js_name=fixtureSweepInclusion)]
    pub fn fixture_sweep_inclusion(&self) -> std::result::Result<Vec<u8>, JsValue> {
        self.inner.store.check_live().map_err(leader_failure)?;
        if self.inner.closed.get() || self.inner.abort.borrow().is_some() { return Err(leader_failure(native::Failure::Busy)); }
        let bytes = self.inner.record.borrow().as_ref().ok_or_else(|| refused("fixture case unavailable", None))?
            .fixture_sweep_inclusion(self.inner.checkpoint.get()).map_err(leader_failure)?;
        self.inner.store.check_live().map_err(leader_failure)?;
        if self.inner.closed.get() || self.inner.abort.borrow().is_some() { return Err(leader_failure(native::Failure::Busy)); }
        Ok(bytes)
    }
    /// Public transaction bytes only. The normal native deposit admission remains mandatory.
    #[cfg(feature = "browser-funded-leader-fixtures")]
    #[wasm_bindgen(js_name=fixtureWowTransactionEvidence)]
    pub fn fixture_wow_transaction_evidence(
        &self,
        transaction: &[u8],
        ring: bool,
    ) -> std::result::Result<Vec<u8>, JsValue> {
        self.inner.store.check_live().map_err(leader_failure)?;
        let bytes = {
            let record = self.inner.record.borrow();
            record.as_ref().ok_or_else(|| refused("fixture case unavailable", None))?
                .capsule.synthetic_public_transaction_evidence(transaction, ring)
                .map_err(leader_failure)?
        };
        self.inner.store.check_live().map_err(leader_failure)?;
        Ok(bytes)
    }
    #[cfg(feature = "browser-funded-leader-fixtures")]
    #[wasm_bindgen(js_name=fixtureLtcEvidence)]
    pub fn fixture_ltc_evidence(
        &self,
        tip_height: u64,
        refund_wire: &[u8],
        claim_wire: &[u8],
    ) -> std::result::Result<Vec<u8>, JsValue> {
        self.inner.store.check_live().map_err(leader_failure)?;
        if !(100..=2000).contains(&tip_height)
            || refund_wire.len() > 100_000
            || claim_wire.len() > 100_000
        {
            return Err(refused("fixture source bounds", None));
        }
        let bytes = {
            let record = self.inner.record.borrow();
            let record = record
                .as_ref()
                .ok_or_else(|| refused("fixture case unavailable", None))?;
            if !refund_wire.is_empty()
                && (tip_height < record.fixture_refund_inclusion_height().map_err(leader_failure)?
                    || refund_wire != record.capsule.refund(false))
            {
                return Err(refused("fixture public refund differs", None));
            }
            if !claim_wire.is_empty() {
                if tip_height < 150 {
                    return Err(refused("fixture public claim height", None));
                }
                record.capsule.claim(claim_wire).map_err(leader_failure)?;
            }
            record.fixture_ltc_source(
                tip_height,
                !refund_wire.is_empty(),
                if claim_wire.is_empty() {
                    None
                } else {
                    Some(claim_wire)
                },
            ).map_err(leader_failure)?
        };
        self.inner.store.check_live().map_err(leader_failure)?;
        Ok(bytes)
    }
    #[wasm_bindgen(js_name=takeFundingBinding)]
    pub fn take_funding_binding(&self) -> std::result::Result<JsValue, JsValue> {
        if !self.inner.allow_initial_funding {
            return Err(refused("historical initial funding refused", None));
        }
        self.inner.funding_ack().map_err(leader_failure)?;
        let binding = self
            .inner
            .funding_binding
            .borrow_mut()
            .take()
            .ok_or_else(|| refused("settlement watch required", None))?;
        self.inner.funding_ack().map_err(leader_failure)?;
        Ok(binding)
    }
    pub fn close(&self) -> Promise {
        use futures::FutureExt;
        let existing = self.inner.closing.borrow().clone();
        let drain = if let Some(drain) = existing {
            drain
        } else {
            let store = Rc::clone(&self.inner.store);
            let drain = async move { store.close().await }.boxed_local().shared();
            self.inner.closing.replace(Some(drain.clone()));
            drain
        };
        self.inner.stop();
        future_to_promise(async move {
            drain.await.map_err(leader_failure)?;
            Ok(JsValue::UNDEFINED)
        })
    }
}
impl Drop for PlatformLeaderSettlement {
    fn drop(&mut self) {
        self.inner.stop();
    }
}

enum Action {
    Watch,
    DiscoverWow,
    ObserveWow([u8; 32]),
    Effect(state::EffectKind, bool),
    Sweep,
}
impl Action {
    fn name(&self) -> &'static str {
        match self {
            Self::Watch => "register-wow-watch",
            Self::DiscoverWow => "discover-wow",
            Self::ObserveWow(_) => "observe-wow",
            Self::Effect(k, _) => k.action(),
            Self::Sweep => "prepare-wow-sweep",
        }
    }
    fn binding(&self, record: &state::Record) -> native::Result<[u8; 32]> {
        match self {
            Self::Effect(k, _) => record.effect_binding(*k),
            Self::ObserveWow(tx) => Ok(record.action_binding(self.name(), tx)),
            _ => Ok(record.action_binding(self.name(), &[])),
        }
    }
}
async fn source_text(
    call_result: std::result::Result<Promise, JsValue>,
    maximum: usize,
) -> native::Result<Vec<u8>> {
    let value = call(call_result).await?;
    let text = value.as_string().ok_or(native::Failure::Encoding)?;
    if text.is_empty() || text.len() > maximum {
        return Err(native::Failure::Encoding);
    }
    Ok(text.into_bytes())
}
impl Actor {
    fn preview(&self, action: &str, input: Option<[u8; 32]>) -> native::Result<String> {
        self.store.check_live()?;
        if self.closed.get() || self.abort.borrow().is_some() {
            return Err(native::Failure::Busy);
        }
        let action = match action {
            "register-wow-watch" => Action::Watch,
            "discover-wow" => Action::DiscoverWow,
            "observe-wow" => Action::ObserveWow(input.ok_or(native::Failure::Identity)?),
            "publish-msg4" => Action::Effect(state::EffectKind::Msg4, false),
            "release-msg5" => Action::Effect(state::EffectKind::Msg5, false),
            "publish-refund" => Action::Effect(state::EffectKind::Refund, false),
            "publish-refund-spend" => Action::Effect(state::EffectKind::RefundSpend, false),
            "publish-wow-sweep" => Action::Effect(state::EffectKind::WowSweep, false),
            "prepare-wow-sweep" => Action::Sweep,
            _ => return Err(native::Failure::Identity),
        };
        if !matches!(action, Action::ObserveWow(_)) && input.is_some() {
            return Err(native::Failure::Identity);
        }
        let record = self.record.borrow();
        let r = record.as_ref().ok_or(native::Failure::NotInitialized)?;
        let result=serde_json::to_string(&serde_json::json!({"schema":1,"session32":hex::encode(r.capsule.association.session),"capsuleDigest32":hex::encode(r.capsule.digest()),"action":action.name(),"bindingDigest32":hex::encode(action.binding(r)?),"fundingReady":false})).map_err(|_|native::Failure::Encoding)?;
        drop(record);
        self.store.check_live()?;
        Ok(result)
    }
    fn run(self: &Rc<Self>, capability: &JsValue, action: Action) -> Promise {
        if self.closed.get() || self.abort.borrow().is_some() {
            return Promise::reject(&refused("settlement busy", None));
        }
        let prepared = (|| {
            self.store.check_live()?;
            let record = {
                self.record
                    .borrow_mut()
                    .take()
                    .ok_or(native::Failure::NotInitialized)?
            };
            let binding = action.binding(&record)?;
            let key = {
                let key = self.key.borrow();
                Zeroizing::new(**key.as_ref().ok_or(native::Failure::Revoked)?)
            };
            let grant = self.store.claim(capability, action.name(), binding)?;
            Ok((record, key, grant))
        })();
        let (mut record, key, grant) = match prepared {
            Ok(v) => v,
            Err(e) => {
                self.stop();
                return Promise::reject(&leader_failure(e));
            }
        };
        let (abort, registration) = AbortHandle::new_pair();
        self.abort.replace(Some(abort));
        let actor = Rc::clone(self);
        future_to_promise(async move {
            let work = async {
                let old = actor.checkpoint.get();
                let revision = record.revision;
                let mut discovery = None;
                match action {
                    Action::DiscoverWow => {
                        if !record.capsule.has_watch() {
                            return Err(native::Failure::Identity);
                        }
                        let (address, view, origin) = record.capsule.watch_request()?;
                        let transfer = Transfer(Uint8Array::from(&view[..]));
                        let raw = source_text(
                            discover_deposits(
                                &actor.store.host,
                                &grant,
                                &address,
                                &transfer.0,
                                &origin.to_string(),
                                &hex::encode(record.capsule.preparation_digest()),
                            ),
                            4096,
                        ).await?;
                        actor.store.check_live()?;
                        discovery = Some(native::leader_settlement::validate_deposit_candidates(
                            &raw, record.capsule.preparation_digest(),
                        )?);
                    }
                    Action::Watch => {
                        let (address, view, origin) = record.capsule.watch_request()?;
                        let transfer = Transfer(Uint8Array::from(&view[..]));
                        let receipt = source_text(
                            register_watch(
                                &actor.store.host,
                                &grant,
                                &address,
                                &transfer.0,
                                &origin.to_string(),
                                &hex::encode(record.capsule.preparation_digest()),
                            ),
                            4096,
                        )
                        .await?;
                        actor.store.check_live()?;
                        record.capsule.retain_watch(receipt)?;
                        let source = source_text(
                            ltc_evidence(&actor.store.host, &grant, &record.ltc_request()?),
                            2 * 1024 * 1024,
                        )
                        .await?;
                        let now = actor.store.now()?;
                        record.preflight_funding_source(
                            &source,
                            now,
                            actor.store.last_monotonic.get(),
                        )?;
                        record.next_revision()?;
                        let digest = state::persist(
                            actor.store.as_ref(),
                            &record,
                            &key,
                            revision,
                            Some(old),
                            &mut OsRng,
                        )
                        .await?;
                        actor.checkpoint.set(digest);
                        actor.store.check_live()?;
                        if actor.allow_initial_funding
                            && record
                                .capsule
                                .check_funding_window(actor.store.now()?)
                                .is_ok()
                        {
                            let acknowledgement = record.funding_acknowledgement(
                                digest,
                                actor.store.now()?,
                                actor.store.last_monotonic.get(),
                            )?;
                            let binding =
                                call(complete(&actor.store.host, &acknowledgement)).await?;
                            actor.store.check_live()?;
                            record.capsule.check_funding_window(actor.store.now()?)?;
                            if binding.is_null() || !binding.is_object() {
                                return Err(native::Failure::Identity);
                            }
                            actor.funding_binding.replace(Some(binding));
                        }
                    }
                    Action::ObserveWow(transaction) => {
                        let evidence = source_text(
                            wow_evidence(
                                &actor.store.host,
                                &grant,
                                &hex::encode(transaction),
                                &JsValue::NULL,
                                &prior_height(&record),
                            ),
                            8 * 1024 * 1024,
                        )
                        .await?;
                        actor.store.check_live()?;
                        record.retain_deposit(&evidence)?;
                        if record.deposit_transaction()? != transaction {
                            return Err(native::Failure::Identity);
                        }
                        record.next_revision()?;
                        let digest = state::persist(
                            actor.store.as_ref(),
                            &record,
                            &key,
                            revision,
                            Some(old),
                            &mut OsRng,
                        )
                        .await?;
                        actor.checkpoint.set(digest);
                    }
                    Action::Effect(kind, retry) => {
                        if matches!(
                            kind,
                            state::EffectKind::Msg4
                                | state::EffectKind::Msg5
                                | state::EffectKind::Refund
                                | state::EffectKind::RefundSpend
                        ) {
                            let request = record.ltc_request()?;
                            let ltc = source_text(
                                ltc_evidence(&actor.store.host, &grant, &request),
                                2 * 1024 * 1024,
                            )
                            .await?;
                            actor.store.check_live()?;
                            match kind {
                                state::EffectKind::Msg4 => {
                                    record.authorize_frame(false, &ltc, None, actor.store.now()?)?
                                }
                                state::EffectKind::Msg5 => {
                                    let tx = record.deposit_transaction()?;
                                    let wow = source_text(
                                        wow_evidence(
                                            &actor.store.host,
                                            &grant,
                                            &hex::encode(tx),
                                            &JsValue::NULL,
                                            &prior_height(&record),
                                        ),
                                        8 * 1024 * 1024,
                                    )
                                    .await?;
                                    actor.store.check_live()?;
                                    record.authorize_frame(
                                        true,
                                        &ltc,
                                        Some(&wow),
                                        actor.store.now()?,
                                    )?;
                                }
                                state::EffectKind::Refund => {
                                    record.authorize_refund(false, &ltc)?
                                }
                                state::EffectKind::RefundSpend => {
                                    record.authorize_refund(true, &ltc)?
                                }
                                _ => unreachable!(),
                            }
                            record.mark_deadline_observation_time(actor.store.now()?);
                        }
                        let (digest, local) = if retry {
                            record.retry_exact(kind)?
                        } else {
                            record.begin_exact(kind)?
                        };
                        record.next_revision()?;
                        let intent_revision = record.revision;
                        let checkpoint = state::persist(
                            actor.store.as_ref(),
                            &record,
                            &key,
                            revision,
                            Some(old),
                            &mut OsRng,
                        )
                        .await?;
                        actor.checkpoint.set(checkpoint);
                        actor.store.check_live()?;
                        if matches!(kind, state::EffectKind::Msg4 | state::EffectKind::Msg5) {
                            record
                                .capsule
                                .frame(kind == state::EffectKind::Msg5, actor.store.now()?)?;
                        }
                        let wire = Transfer(Uint8Array::from(record.exact_wire(kind, digest)?));
                        let local_id = match kind {
                            state::EffectKind::Refund | state::EffectKind::RefundSpend => {
                                use bitcoin::hashes::Hash;
                                bitcoin::Txid::from_byte_array(local).to_string()
                            }
                            _ => hex::encode(local),
                        };
                        let result = call(dispatch(
                            &actor.store.host,
                            &grant,
                            kind.name(),
                            &wire.0,
                            &local_id,
                        ))
                        .await;
                        actor.store.check_live()?;
                        match result {
                            Ok(value) => {
                                if !exact(&value, &["schema", "kind", "localId", "outcome"])
                                    || get(&value, "schema")?.as_f64() != Some(1.0)
                                    || text(&value, "kind")? != kind.name()
                                    || text(&value, "localId")? != local_id
                                {
                                    return Err(native::Failure::Identity);
                                }
                                match text(&value, "outcome")?.as_str() {
                                    "submitted" => record.mark_submitted(kind)?,
                                    "unknown" => record.mark_transport_unknown(kind)?,
                                    _ => return Err(native::Failure::Identity),
                                }
                            }
                            Err(_) => record.mark_transport_unknown(kind)?,
                        }
                        record.next_revision()?;
                        let digest = state::persist(
                            actor.store.as_ref(),
                            &record,
                            &key,
                            intent_revision,
                            Some(checkpoint),
                            &mut OsRng,
                        )
                        .await?;
                        actor.checkpoint.set(digest);
                    }
                    Action::Sweep => {
                        if record.has_sweep() {
                            return Err(native::Failure::Reserved);
                        }
                        if !record.has_sweep_preparation() {
                            let ltc = source_text(
                                ltc_evidence(&actor.store.host, &grant, &record.ltc_request()?),
                                2 * 1024 * 1024,
                            )
                            .await?;
                            actor.store.check_live()?;
                            record.retain_claim(&ltc)?;
                            record.mark_deadline_observation_time(actor.store.now()?);
                            let transaction = record.deposit_transaction()?;
                            let wow = source_text(
                                wow_evidence(
                                    &actor.store.host,
                                    &grant,
                                    &hex::encode(transaction),
                                    &JsValue::from(record.deposit_global_index()?.to_string()),
                                    &prior_height(&record),
                                ),
                                8 * 1024 * 1024,
                            )
                            .await?;
                            actor.store.check_live()?;
                            let mut entropy = Zeroizing::new([0u8; 64]);
                            OsRng
                                .try_fill_bytes(entropy.as_mut())
                                .map_err(|_| native::Failure::Entropy)?;
                            record.prepare_sweep(&wow, entropy)?;
                            record.next_revision()?;
                            let digest = state::persist(
                                actor.store.as_ref(),
                                &record,
                                &key,
                                revision,
                                Some(old),
                                &mut OsRng,
                            )
                            .await?;
                            actor.checkpoint.set(digest);
                        }
                        // No provider read, new entropy, or input selection on replay.
                        let prepared_revision = record.revision;
                        let prepared_checkpoint = actor.checkpoint.get();
                        actor.store.check_live()?;
                        record.sign_retained_sweep(prepared_revision)?;
                        actor.store.check_live()?;
                        record.next_revision()?;
                        let digest = state::persist(
                            actor.store.as_ref(),
                            &record,
                            &key,
                            prepared_revision,
                            Some(prepared_checkpoint),
                            &mut OsRng,
                        )
                        .await?;
                        actor.checkpoint.set(digest);
                    }
                }
                actor.store.check_live()?;
                let metadata = match discovery {
                    Some(value) => value,
                    None => record.metadata(actor.checkpoint.get())?,
                };
                actor.store.check_live()?;
                Ok(metadata)
            };
            let result = Abortable::new(work, registration).await;
            actor.abort.borrow_mut().take();
            match result {
                Ok(Ok(metadata)) => {
                    actor.record.replace(Some(record));
                    let value = JsValue::from(metadata);
                    if let Err(error) = actor.store.check_live() {
                        actor.stop();
                        let _ = actor.store.close().await;
                        return Err(leader_failure(error));
                    }
                    actor.store.grant.borrow_mut().take();
                    Ok(value)
                }
                Ok(Err(error)) => {
                    actor.stop();
                    let _ = actor.store.close().await;
                    Err(leader_failure(error))
                }
                Err(_) => {
                    actor.stop();
                    let _ = actor.store.close().await;
                    Err(leader_failure(native::Failure::Revoked))
                }
            }
        })
    }
}
#[wasm_bindgen]
impl PlatformLeaderSettlement {
    /// Fresh full custody opens only the sealed fixed settlement record.
    #[wasm_bindgen(js_name=open)]
    pub fn open(capability: &JsValue) -> Promise {
        let prepared = (|| {
            let input = claim_historical(capability).map_err(|e| storage_error(&e))?;
            let root = scoped_root(get(&input, "root")?).map_err(|_| native::Failure::Identity)?;
            let wallet = bytes32(&input, "walletScope32")?;
            let descriptor = text(&input, "descriptor")?;
            let (pending, association) =
                native::leader_settlement::PendingDescriptor::parse(&descriptor, wallet)?;
            let original = native::owned_leader_recovery::Descriptor::parse(
                &association.recovery_descriptor,
                wallet,
            )?;
            let protocol = original.protector(&root, wallet)?;
            drop(root);
            let key = association.protector(&protocol);
            drop(protocol);
            let store = Store::new(get(&input, "host")?, &association, pending.backend()?)?;
            Ok((pending, association, key, Rc::new(store)))
        })();
        let (pending, association, key, store) = match prepared {
            Ok(v) => v,
            Err(e) => return Promise::reject(&leader_failure(e)),
        };
        future_to_promise(async move {
            let result = async {
                let (record, checkpoint) =
                    state::open_ready(store.as_ref(), &key, &association).await?;
                pending.verify_capsule(&record.capsule)?;
                store.check_live()?;
                let actor = Actor::new(Rc::clone(&store), key, record, checkpoint, false);
                let (value, retained) = handle(actor);
                if let Err(error) = store.check_live() {
                    retained.stop();
                    return Err(error);
                }
                Ok(value)
            }
            .await;
            match result {
                Ok(value) => Ok(value),
                Err(error) => {
                    let _ = store.close().await;
                    Err(leader_failure(error))
                }
            }
        })
    }
    #[wasm_bindgen(js_name=assertFundingWindow)]
    pub fn assert_funding_window(&self) -> std::result::Result<String, JsValue> {
        if !self.inner.allow_initial_funding {
            return Err(refused("historical initial funding refused", None));
        }
        self.inner.funding_ack().map_err(leader_failure)
    }
    /// Read-only acknowledgement; Core requires an existing exact signed intent for retry.
    #[wasm_bindgen(js_name=previewExactFundingRetry)]
    pub fn preview_exact_funding_retry(&self) -> std::result::Result<String, JsValue> {
        self.inner.funding_ack().map_err(leader_failure)
    }
    #[wasm_bindgen(js_name=previewAction)]
    pub fn preview_action(
        &self,
        action: &str,
        input: Option<String>,
    ) -> std::result::Result<String, JsValue> {
        let input = input
            .map(|v| native::owner_keys::hex32(&v).map_err(native::Failure::Protocol))
            .transpose()
            .map_err(leader_failure)?;
        self.inner.preview(action, input).map_err(leader_failure)
    }
    #[wasm_bindgen(js_name=registerWowWatch)]
    pub fn register_wow_watch(&self, capability: &JsValue) -> Promise {
        self.inner.run(capability, Action::Watch)
    }
    /// Unverified backend hints only. This action never persists or admits an output.
    #[wasm_bindgen(js_name=discoverWowDeposits)]
    pub fn discover_wow_deposits(&self, capability: &JsValue) -> Promise {
        self.inner.run(capability, Action::DiscoverWow)
    }
    #[wasm_bindgen(js_name=admitObservedWowDeposit)]
    pub fn admit_observed_wow_deposit(&self, capability: &JsValue, transaction: &str) -> Promise {
        match native::owner_keys::hex32(transaction) {
            Ok(tx) => self.inner.run(capability, Action::ObserveWow(tx)),
            Err(e) => Promise::reject(&refused(e.0, None)),
        }
    }
    #[wasm_bindgen(js_name=publishCachedMsg4)]
    pub fn publish_cached_msg4(&self, capability: &JsValue, retry: bool) -> Promise {
        self.inner
            .run(capability, Action::Effect(state::EffectKind::Msg4, retry))
    }
    #[wasm_bindgen(js_name=releaseCachedMsg5)]
    pub fn release_cached_msg5(&self, capability: &JsValue, retry: bool) -> Promise {
        self.inner
            .run(capability, Action::Effect(state::EffectKind::Msg5, retry))
    }
    #[wasm_bindgen(js_name=observeClaimAndPrepareWowSweep)]
    pub fn observe_claim_and_prepare_wow_sweep(&self, capability: &JsValue) -> Promise {
        self.inner.run(capability, Action::Sweep)
    }
    #[wasm_bindgen(js_name=dispatchPreparedRecovery)]
    pub fn dispatch_prepared_recovery(
        &self,
        capability: &JsValue,
        kind: &str,
        retry: bool,
    ) -> Promise {
        let kind = match kind {
            "refund" => state::EffectKind::Refund,
            "refund-spend" => state::EffectKind::RefundSpend,
            "wow-sweep" => state::EffectKind::WowSweep,
            _ => return Promise::reject(&refused("settlement effect differs", None)),
        };
        self.inner.run(capability, Action::Effect(kind, retry))
    }
}
pub(super) async fn close_unclaimed(host: JsValue) {
    let _ = revoke(&host);
    let _ = call(close(&host)).await;
}
pub(super) fn handle(actor: Actor) -> (JsValue, Rc<Actor>) {
    let actor = Rc::new(actor);
    (
        PlatformLeaderSettlement {
            inner: Rc::clone(&actor),
        }
        .into(),
        actor,
    )
}

impl Actor {
    fn funding_ack(&self) -> native::Result<String> {
        self.store.check_live()?;
        if self.closed.get() || self.abort.borrow().is_some() {
            return Err(native::Failure::Busy);
        }
        let record = self.record.borrow();
        let record = record.as_ref().ok_or(native::Failure::Revoked)?;
        let text = record.funding_acknowledgement(
            self.checkpoint.get(),
            self.store.now()?,
            self.store.last_monotonic.get(),
        )?;
        record.funding_acknowledgement(
            self.checkpoint.get(),
            self.store.now()?,
            self.store.last_monotonic.get(),
        )?;
        Ok(text)
    }
}

fn prior_height(record: &state::Record) -> JsValue {
    record
        .wow_prior_height()
        .map_or(JsValue::NULL, |v| JsValue::from(v.to_string()))
}
