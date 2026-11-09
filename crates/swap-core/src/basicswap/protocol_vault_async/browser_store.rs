//! Private same-realm binding to the fixed host registry, never caller methods.
use super::{store::*, Failure, LiveContext, LiveObservation};
use js_sys::{BigInt, Promise, Reflect, Uint8Array};
use std::{cell::Cell, rc::Rc};
use wasm_bindgen::{prelude::*, JsCast};
use wasm_bindgen_futures::JsFuture;

#[wasm_bindgen(raw_module = "@smirk/internal/protocol-bridge-host")]
extern "C" {
    #[wasm_bindgen(catch, js_name = claimHost)]
    fn host_claim(host: &JsValue) -> Result<JsValue, JsValue>;
    #[cfg(feature = "browser-owned-leader-preparation")]
    #[wasm_bindgen(catch, js_name = leaderSnapshot)]
    fn host_leader_snapshot(host: &JsValue) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = liveSnapshot)]
    fn host_snapshot(host: &JsValue) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = acquireCreate)]
    fn host_acquire(
        host: &JsValue,
        operation: &BigInt,
        namespace: &Uint8Array,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = beginSuccessor)]
    fn host_begin_successor(host: &JsValue, operation: &BigInt, namespace: &Uint8Array)
        -> Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = acquireSuccessor)]
    fn host_acquire_successor(host: &JsValue, operation: &BigInt, namespace: &Uint8Array,
        candidate_operation: &BigInt, predecessor_fence: &Uint8Array,
        predecessor_released: bool, digest: &Uint8Array) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = openObservation)]
    fn host_observe(
        host: &JsValue,
        operation: &BigInt,
        namespace: &Uint8Array,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = loadUnderGrant)]
    fn host_load(
        host: &JsValue,
        operation: &BigInt,
        namespace: &Uint8Array,
        fence: &Uint8Array,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = readbackUnderGrant)]
    fn host_readback(
        host: &JsValue,
        operation: &BigInt,
        namespace: &Uint8Array,
        fence: &Uint8Array,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = compareReplace)]
    fn host_replace(
        host: &JsValue,
        operation: &BigInt,
        namespace: &Uint8Array,
        fence: &Uint8Array,
        expected: &JsValue,
        ciphertext: &Uint8Array,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = checkLive)]
    fn host_live(
        host: &JsValue,
        namespace: &Uint8Array,
        fence: &Uint8Array,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = revoke)]
    fn host_revoke(host: &JsValue) -> Result<(), JsValue>;
    #[wasm_bindgen(catch, js_name = quiesceAndRelease)]
    fn host_release(host: &JsValue, operation: &BigInt) -> Result<JsValue, JsValue>;
}
const COMMON: &[&str] = &["schema", "tag", "epoch", "namespace", "operation", "fence"];
const MAX_BYTES: usize = super::super::checkpoint::MAX_CHECKPOINT_BYTES;
fn get(value: &JsValue, key: &str) -> Option<JsValue> {
    Reflect::get(value, &key.into()).ok()
}
fn text(value: &JsValue, key: &str) -> Option<String> {
    get(value, key)?.as_string()
}
fn integer(value: JsValue) -> Option<u64> {
    u64::try_from(value.dyn_into::<BigInt>().ok()?).ok()
}
fn exact(value: &JsValue, extra: &[&str]) -> bool {
    let Ok(keys) = Reflect::own_keys(value) else {
        return false;
    };
    if keys.length() as usize != COMMON.len() + extra.len() {
        return false;
    }
    keys.iter().all(|key| {
        key.as_string()
            .is_some_and(|s| COMMON.contains(&s.as_str()) || extra.contains(&s.as_str()))
    })
}
fn bytes(value: JsValue, min: usize, max: usize) -> Option<Vec<u8>> {
    let array = value.dyn_into::<Uint8Array>().ok()?;
    if !(min..=max).contains(&(array.length() as usize)) {
        return None;
    }
    Some(array.to_vec()) // Owned copy, never a view into WASM or caller memory.
}
fn array(value: &JsValue, key: &str) -> Option<[u8; 32]> {
    bytes(get(value, key)?, 32, 32)?.try_into().ok()
}
fn wire(bytes: &[u8]) -> Uint8Array {
    Uint8Array::from(bytes)
}
fn record(value: &JsValue) -> Option<Vec<u8>> {
    bytes(get(value, "ciphertext")?, 40, MAX_BYTES)
}

#[derive(Clone)]
struct Binding {
    epoch: [u8; 32],
    namespace: Namespace,
    session: [u8; 32],
    generation: u64,
    deadline: u64,
}
fn header(value: &JsValue, binding: &Binding, operation: OperationId, tag: &str) -> bool {
    get(value, "schema").and_then(|v| v.as_f64()) == Some(1.0)
        && text(value, "tag").as_deref() == Some(tag)
        && array(value, "epoch") == Some(binding.epoch)
        && array(value, "namespace") == Some(binding.namespace.0)
        && get(value, "operation").and_then(integer) == Some(operation.0)
}
fn fence_matches(value: &JsValue, expected: Option<[u8; 32]>) -> bool {
    match expected {
        Some(fence) => array(value, "fence") == Some(fence),
        None => get(value, "fence").is_some_and(|v| v.is_null()),
    }
}
fn success(
    value: &JsValue,
    binding: &Binding,
    id: OperationId,
    tag: &str,
    extra: &[&str],
    fence: Option<[u8; 32]>,
    acquire: bool,
) -> bool {
    exact(value, extra)
        && header(value, binding, id, tag)
        && (acquire || fence_matches(value, fence))
}
fn decode_error(
    value: &JsValue,
    binding: &Binding,
    id: OperationId,
    fence: Option<[u8; 32]>,
) -> StoreError {
    let unknown = StoreError::OutcomeUnknown(id);
    if !exact(value, &["kind", "cause", "notWritten"])
        || !header(value, binding, id, "error")
        || !fence_matches(value, fence)
    {
        return unknown;
    }
    let Some(cause) = text(value, "cause") else {
        return unknown;
    };
    if ![
        "arguments",
        "busy",
        "revoked",
        "clock",
        "session",
        "unsupported",
        "deadline",
        "database",
        "schema",
        "durability",
        "fence",
        "orphan",
        "revision",
        "quota",
        "aborted",
        "message",
        "operation",
        "worker",
    ]
    .contains(&cause.as_str())
    {
        return unknown;
    }
    let Some(not_written) = get(value, "notWritten") else {
        return unknown;
    };
    match text(value, "kind").as_deref() {
        Some("Conflict") if not_written.is_null() => StoreError::Conflict,
        Some("LeaseLost") if not_written.is_null() => StoreError::LeaseLost,
        Some("OutcomeUnknown") if not_written.is_null() => unknown,
        Some("ConfirmedNotWritten") => match not_written.as_string().as_deref() {
            Some("NotSubmitted") => StoreError::ConfirmedNotWritten(id, NotWritten::NotSubmitted),
            Some("TerminalAbort") => StoreError::ConfirmedNotWritten(id, NotWritten::TerminalAbort),
            _ => unknown,
        },
        _ => unknown,
    }
}
fn snapshot(
    value: &JsValue,
    binding: &Binding,
    fence: Option<[u8; 32]>,
    tag: &str,
    last: u64,
) -> Option<u64> {
    if !exact(value, &["session", "generation", "deadline", "now"])
        || !header(value, binding, OperationId(0), tag)
        || !fence_matches(value, fence)
        || array(value, "session") != Some(binding.session)
        || get(value, "generation").and_then(integer) != Some(binding.generation)
        || get(value, "deadline").and_then(integer) != Some(binding.deadline)
    {
        return None;
    }
    let now = integer(get(value, "now")?)?;
    (now >= last && now < binding.deadline).then_some(now)
}
struct Shared {
    host: JsValue,
    binding: Binding,
    fence: Cell<Option<[u8; 32]>>,
    operation: Cell<u64>,
    successor_started: Cell<bool>,
    successor_candidate: Cell<Option<OperationId>>,
    now: Cell<u64>,
}
#[derive(Clone)]
pub(super) struct BrowserFencedStore(Rc<Shared>);
#[derive(Clone)]
pub(super) struct BrowserLiveContext(BrowserFencedStore);
impl BrowserFencedStore {
    pub(super) fn claim(host: JsValue, session: [u8; 32], deadline: u64) -> StoreResult<Self> {
        Self::claim_bound(host, Namespace(session), session, deadline, None)
    }
    #[cfg(feature = "browser-protocol-owner")]
    pub(super) fn claim_outbox(
        host: JsValue,
        owner: &super::owner_keys::OwnedStoreBinding,
    ) -> StoreResult<Self> {
        Self::claim_bound(
            host,
            Namespace(owner.namespace()),
            owner.session(),
            owner.deadline(),
            Some(owner.generation()),
        )
    }
    #[cfg(feature = "browser-owned-leader-preparation")]
    pub(super) fn claim_leader(host: JsValue, session: &super::ImmutableSession, generation: u64) -> StoreResult<Self> {
        Self::claim_bound(host, super::state_leader::namespace(session), session.digest(), session.deadline, Some(generation))
    }
    #[cfg(feature = "browser-owned-leader-preparation")]
    pub(super) fn leader_snapshot(&self, scope: [u8; 32], approval: [u8; 32], plan: [u8; 32]) -> super::Result<super::leader_admission::LeaderHostSnapshot> {
        let value = host_leader_snapshot(&self.0.host).map_err(|_| Failure::Identity)?;
        if !exact(&value, &["session", "generation", "deadline", "now", "ownerScope", "ownerApproval", "planCommitment"])
            || !header(&value, &self.0.binding, OperationId(0), "leader") || !fence_matches(&value, self.0.fence.get())
            || array(&value, "session") != Some(self.0.binding.session) || array(&value, "ownerScope") != Some(scope)
            || array(&value, "ownerApproval") != Some(approval) || array(&value, "planCommitment") != Some(plan)
            || get(&value, "generation").and_then(integer) != Some(self.0.binding.generation)
            || get(&value, "deadline").and_then(integer) != Some(self.0.binding.deadline) { return Err(Failure::Identity); }
        let now = get(&value, "now").and_then(integer).ok_or(Failure::Clock)?;
        if now < self.0.now.get() || now >= self.0.binding.deadline { return Err(Failure::Clock); }
        self.0.now.set(now);
        Ok(super::leader_admission::LeaderHostSnapshot {
            owner: crate::basicswap::outbox::owned_offer::OwnerObservation { scope, approval, generation: self.0.binding.generation, now, active: true },
            plan: super::leader_admission::PlanObservation { commitment: plan, generation: self.0.binding.generation, now, active: true },
        })
    }
    #[cfg(feature = "browser-owned-leader-recovery")]
    pub(super) fn claim_historical(host: JsValue, namespace: Namespace, session: [u8;32], deadline: u64, generation: u64) -> StoreResult<Self> {
        Self::claim_bound(host, namespace, session, deadline, Some(generation))
    }
    #[cfg(feature = "browser-owned-follower")]
    pub(super) fn claim_follower_outbox(host:JsValue,binding:&super::requester_owner_keys::RequesterBinding)->StoreResult<Self>{
        Self::claim_bound(host,Namespace(binding.namespace()),binding.session(),binding.deadline(),Some(binding.generation()))
    }
    #[cfg(feature="browser-owned-reverse")]
    pub(super) fn claim_reverse_original(host:JsValue,binding:&super::reverse_import::ContextBinding)->StoreResult<Self> {
        Self::claim_bound(host,Namespace(binding.namespace()),binding.session(),binding.deadline(),Some(binding.generation()))
    }
    #[cfg(feature="browser-owned-reverse")]
    pub(super) fn claim_reverse_follower_protocol(host:JsValue,session:&super::ImmutableSession,generation:u64)->StoreResult<Self> {
        if session.role!=crate::basicswap::protocol_vault::SignerRole::Follower
            || session.direction!=crate::basicswap::negotiation::Direction::WowForLtc {return Err(StoreError::LeaseLost);}
        Self::claim_bound(host,super::state_v2::namespace(session),session.digest(),session.deadline,Some(generation))
    }
    #[cfg(feature = "browser-owned-follower")]
    pub(super) fn claim_follower_protocol(host:JsValue,session:&super::ImmutableSession,generation:u64)->StoreResult<Self>{
        // ImmutableSession supports only Mainnet at construction.
        if session.role!=crate::basicswap::protocol_vault::SignerRole::Follower
            || session.direction!=crate::basicswap::negotiation::Direction::LtcForWow{return Err(StoreError::LeaseLost);}
        Self::claim_bound(host,super::state_v2::namespace(session),session.digest(),session.deadline,Some(generation))
    }
    #[cfg(all(feature = "browser-owned-follower", feature = "browser-owned-follower-recovery"))]
    pub(super) fn claim_follower_recovery(host: JsValue, locator: &super::follower_recovery::RecoveryLocator,
        deadline: u64, generation: u64) -> StoreResult<Self> {
        Self::claim_bound(host, Namespace(locator.namespace), locator.session, deadline, Some(generation))
    }
    #[cfg(all(feature = "browser-owned-follower", feature = "browser-owned-follower-recovery"))]
    pub(super) fn claim_follower_recovery_predecessor(host: JsValue, namespace: Namespace,
        locator: &super::follower_recovery::RecoveryLocator, deadline: u64, generation: u64) -> StoreResult<Self> {
        Self::claim_bound(host, namespace, locator.session, deadline, Some(generation))
    }
    fn claim_bound(
        host: JsValue,
        namespace: Namespace,
        session: [u8; 32],
        deadline: u64,
        generation: Option<u64>,
    ) -> StoreResult<Self> {
        let parsed = (|| {
            let value = host_claim(&host).ok()?;
            let epoch = array(&value, "epoch")?;
            if epoch == [0; 32] {
                return None;
            }
            let binding = Binding {
                epoch,
                namespace,
                session,
                generation: integer(get(&value, "generation")?)?,
                deadline,
            };
            if generation.is_some_and(|expected| expected != binding.generation) {
                return None;
            }
            let now = snapshot(&value, &binding, None, "binding", 0)?;
            Some((binding, now))
        })();
        if let Some((binding, now)) = parsed {
            Ok(Self(Rc::new(Shared {
                host,
                binding,
                fence: Cell::new(None),
                operation: Cell::new(0),
                successor_started: Cell::new(false),
                successor_candidate: Cell::new(None),
                now: Cell::new(now),
            })))
        } else {
            let _ = host_revoke(&host);
            Err(StoreError::LeaseLost)
        }
    }
    pub(super) fn context(&self) -> BrowserLiveContext {
        BrowserLiveContext(self.clone())
    }
    pub(super) fn generation(&self) -> u64 {
        self.0.binding.generation
    }
    fn current(&self) -> StoreResult<u64> {
        let value = host_snapshot(&self.0.host).map_err(|_| StoreError::LeaseLost)?;
        let now = snapshot(
            &value,
            &self.0.binding,
            self.0.fence.get(),
            "snapshot",
            self.0.now.get(),
        )
        .ok_or(StoreError::LeaseLost)?;
        self.0.now.set(now);
        Ok(now)
    }
    fn begin(&self, namespace: Namespace, id: OperationId) -> StoreResult<()> {
        self.current()?;
        if namespace != self.0.binding.namespace || id.0 == 0 || id.0 <= self.0.operation.get() {
            return Err(StoreError::ConfirmedNotWritten(
                id,
                NotWritten::NotSubmitted,
            ));
        }
        self.0.operation.set(id.0);
        Ok(())
    }
    fn owned(&self, grant: &LeaseGrant) -> StoreResult<()> {
        if grant.namespace() != self.0.binding.namespace
            || Some(grant.fence()) != self.0.fence.get()
        {
            return Err(StoreError::LeaseLost);
        }
        self.check_live(grant)
    }
    async fn receive(
        &self,
        call: Result<JsValue, JsValue>,
        id: OperationId,
        tag: &str,
        extra: &[&str],
        acquire: bool,
    ) -> StoreResult<JsValue> {
        let unknown = StoreError::OutcomeUnknown(id);
        let promise = call
            .map_err(|_| unknown)?
            .dyn_into::<Promise>()
            .map_err(|_| unknown)?;
        let value = JsFuture::from(promise).await.map_err(|_| unknown)?;
        if text(&value, "tag").as_deref() == Some("error") {
            return Err(decode_error(
                &value,
                &self.0.binding,
                id,
                self.0.fence.get(),
            ));
        }
        if !success(
            &value,
            &self.0.binding,
            id,
            tag,
            extra,
            self.0.fence.get(),
            acquire,
        ) {
            return Err(unknown);
        }
        Ok(value)
    }
    fn continued(&self, id: OperationId) -> StoreResult<()> {
        self.current()
            .map(|_| ())
            .map_err(|_| StoreError::OutcomeUnknown(id))
    }
}
impl LiveContext for BrowserLiveContext {
    fn observe(&self) -> super::Result<LiveObservation> {
        Ok(LiveObservation {
            session: self.0 .0.binding.session,
            generation: self.0 .0.binding.generation,
            now: self.0.current().map_err(Failure::Storage)?,
        })
    }
}
impl AsyncFencedStore for BrowserFencedStore {
    async fn begin_successor(&self, namespace: Namespace, id: OperationId)
        -> StoreResult<SuccessorCandidate> {
        self.begin(namespace, id)?;
        if self.0.successor_started.replace(true) || self.0.fence.get().is_some() {
            self.revoke();
            return Err(StoreError::ConfirmedNotWritten(id, NotWritten::NotSubmitted));
        }
        let value = self.receive(host_begin_successor(&self.0.host, &BigInt::from(id.0), &wire(&namespace.0)),
            id, "successor-observed", &["predecessorFence", "predecessorReleased", "ciphertext"], false).await?;
        let candidate = SuccessorCandidate::from_adapter(self.0.binding.epoch, id, namespace,
            array(&value, "predecessorFence").ok_or(StoreError::OutcomeUnknown(id))?,
            get(&value, "predecessorReleased").and_then(|v| v.as_bool()).ok_or(StoreError::OutcomeUnknown(id))?,
            record(&value).ok_or(StoreError::OutcomeUnknown(id))?).ok_or(StoreError::OutcomeUnknown(id))?;
        self.0.successor_candidate.set(Some(id));
        self.continued(id)?;
        Ok(candidate)
    }
    async fn acquire_successor(&self, candidate: SuccessorCandidate, id: OperationId)
        -> StoreResult<LeaseGrant> {
        self.begin(candidate.namespace(), id)?;
        if !candidate.belongs_to(self.0.binding.epoch)
            || self.0.successor_candidate.take() != Some(candidate.operation()) || self.0.fence.get().is_some() {
            self.revoke();
            return Err(StoreError::ConfirmedNotWritten(id, NotWritten::NotSubmitted));
        }
        let value = self.receive(host_acquire_successor(&self.0.host, &BigInt::from(id.0),
            &wire(&candidate.namespace().0), &BigInt::from(candidate.operation().0),
            &wire(&candidate.predecessor_fence()), candidate.predecessor_released(), &wire(&candidate.digest())),
            id, "successor-acquired", &["ciphertext"], true).await?;
        let fence = array(&value, "fence").ok_or(StoreError::OutcomeUnknown(id))?;
        if fence == candidate.predecessor_fence() || record(&value).as_deref() != Some(candidate.ciphertext()) {
            self.revoke();
            return Err(StoreError::OutcomeUnknown(id));
        }
        let grant = LeaseGrant::from_platform(candidate.namespace(), fence).ok_or(StoreError::OutcomeUnknown(id))?;
        self.0.fence.set(Some(fence));
        self.continued(id)?;
        self.check_live(&grant).map_err(|_| StoreError::OutcomeUnknown(id))?;
        Ok(grant)
    }
    async fn acquire_create(
        &self,
        namespace: Namespace,
        id: OperationId,
    ) -> StoreResult<LeaseGrant> {
        self.begin(namespace, id)?;
        let value = self
            .receive(
                host_acquire(&self.0.host, &BigInt::from(id.0), &wire(&namespace.0)),
                id,
                "acquired",
                &[],
                true,
            )
            .await?;
        let fence = array(&value, "fence").ok_or(StoreError::OutcomeUnknown(id))?;
        let grant =
            LeaseGrant::from_platform(namespace, fence).ok_or(StoreError::OutcomeUnknown(id))?;
        self.0.fence.set(Some(fence));
        self.continued(id)?;
        self.check_live(&grant)
            .map_err(|_| StoreError::OutcomeUnknown(id))?;
        Ok(grant)
    }
    async fn open_observation(
        &self,
        namespace: Namespace,
        id: OperationId,
    ) -> StoreResult<Vec<u8>> {
        self.begin(namespace, id)?;
        let value = self
            .receive(
                host_observe(&self.0.host, &BigInt::from(id.0), &wire(&namespace.0)),
                id,
                "observed",
                &["ciphertext"],
                false,
            )
            .await?;
        let bytes = record(&value).ok_or(StoreError::OutcomeUnknown(id))?;
        self.continued(id)?;
        Ok(bytes)
    }
    async fn load_under_grant(
        &self,
        grant: &LeaseGrant,
        id: OperationId,
    ) -> StoreResult<Option<Vec<u8>>> {
        self.owned(grant)?;
        self.begin(grant.namespace(), id)?;
        let value = self
            .receive(
                host_load(
                    &self.0.host,
                    &BigInt::from(id.0),
                    &wire(&grant.namespace().0),
                    &wire(&grant.fence()),
                ),
                id,
                "loaded",
                &["ciphertext"],
                false,
            )
            .await?;
        let result = if get(&value, "ciphertext").is_some_and(|v| v.is_null()) {
            None
        } else {
            Some(record(&value).ok_or(StoreError::OutcomeUnknown(id))?)
        };
        self.continued(id)?;
        Ok(result)
    }
    async fn compare_replace(
        &self,
        grant: &LeaseGrant,
        id: OperationId,
        expected: Option<[u8; 32]>,
        next: NextRecord,
    ) -> StoreResult<CommitAck> {
        self.owned(grant)?;
        self.begin(grant.namespace(), id)?;
        let digest = next.digest();
        let previous = expected.map_or(JsValue::NULL, |v| wire(&v).into());
        let value = self
            .receive(
                host_replace(
                    &self.0.host,
                    &BigInt::from(id.0),
                    &wire(&grant.namespace().0),
                    &wire(&grant.fence()),
                    &previous,
                    &wire(next.bytes()),
                ),
                id,
                "committed",
                &["digest"],
                false,
            )
            .await?;
        if array(&value, "digest") != Some(digest) {
            return Err(StoreError::OutcomeUnknown(id));
        }
        self.continued(id)?;
        Ok(CommitAck::completed(grant, id, digest))
    }
    async fn readback_under_grant(
        &self,
        grant: &LeaseGrant,
        id: OperationId,
    ) -> StoreResult<Vec<u8>> {
        self.owned(grant)?;
        self.begin(grant.namespace(), id)?;
        let value = self
            .receive(
                host_readback(
                    &self.0.host,
                    &BigInt::from(id.0),
                    &wire(&grant.namespace().0),
                    &wire(&grant.fence()),
                ),
                id,
                "readback",
                &["ciphertext"],
                false,
            )
            .await?;
        let result = record(&value).ok_or(StoreError::OutcomeUnknown(id))?;
        self.continued(id)?;
        Ok(result)
    }
    fn check_live(&self, grant: &LeaseGrant) -> StoreResult<()> {
        if grant.namespace() != self.0.binding.namespace
            || Some(grant.fence()) != self.0.fence.get()
        {
            return Err(StoreError::LeaseLost);
        }
        let value = host_live(
            &self.0.host,
            &wire(&grant.namespace().0),
            &wire(&grant.fence()),
        )
        .map_err(|_| StoreError::LeaseLost)?;
        if !exact(&value, &[])
            || !header(&value, &self.0.binding, OperationId(0), "live")
            || !fence_matches(&value, Some(grant.fence()))
        {
            return Err(StoreError::LeaseLost);
        }
        Ok(())
    }
    fn revoke(&self) {
        let _ = host_revoke(&self.0.host);
    }
    async fn quiesce_and_release(&self) -> StoreResult<()> {
        let id = OperationId(self.0.operation.get());
        self.receive(
            host_release(&self.0.host, &BigInt::from(id.0)),
            id,
            "released",
            &[],
            false,
        )
        .await?;
        Ok(())
    }
}

#[cfg(feature = "browser-protocol-store-fixtures")]
pub(super) fn decoder_checks() -> bool {
    use js_sys::Object;
    let b = Binding {
        epoch: [1; 32],
        namespace: Namespace([2; 32]),
        session: [2; 32],
        generation: u64::MAX,
        deadline: 1000,
    };
    let id = OperationId((1u64 << 53) + 1);
    let value: JsValue = Object::new().into();
    let set =
        |key: &str, v: JsValue| Reflect::set(&value, &key.into(), &v).expect("synthetic object");
    set("schema", 1.into());
    set("tag", "error".into());
    set("epoch", wire(&b.epoch).into());
    set("namespace", wire(&b.namespace.0).into());
    set("operation", BigInt::from(id.0).into());
    set("fence", wire(&[3; 32]).into());
    set("kind", "ConfirmedNotWritten".into());
    set("cause", "aborted".into());
    set("notWritten", "TerminalAbort".into());
    if decode_error(&value, &b, id, Some([3; 32]))
        != StoreError::ConfirmedNotWritten(id, NotWritten::TerminalAbort)
    {
        return false;
    }
    for bad in [
        JsValue::from_f64(9_007_199_254_740_992.0),
        "9007199254740993".into(),
        BigInt::from(id.0 - 1).into(),
    ] {
        set("operation", bad);
        if decode_error(&value, &b, id, Some([3; 32])) != StoreError::OutcomeUnknown(id) {
            return false;
        }
    }
    set("operation", BigInt::from(id.0).into());
    set("cause", "PRIVATE_CANARY".into());
    if decode_error(&value, &b, id, Some([3; 32])) != StoreError::OutcomeUnknown(id) {
        return false;
    }
    set("cause", "aborted".into());
    for (key, bad) in [
        ("schema", JsValue::from_str("1")),
        ("tag", JsValue::from_str("committed")),
        ("epoch", wire(&[9; 32]).into()),
        ("namespace", wire(&[9; 32]).into()),
        ("fence", wire(&[9; 32]).into()),
        ("kind", JsValue::from_str("Conflict")),
        ("notWritten", JsValue::NULL),
    ] {
        let original = get(&value, key).expect("synthetic property");
        set(key, bad);
        if decode_error(&value, &b, id, Some([3; 32])) != StoreError::OutcomeUnknown(id) {
            return false;
        }
        set(key, original);
    }
    for n in [(1u64 << 53) - 1, 1u64 << 53, id.0, u64::MAX] {
        if integer(BigInt::from(n).into()) != Some(n) {
            return false;
        }
    }
    if integer(BigInt::from(-1i64).into()).is_some()
        || integer(
            BigInt::new(&"18446744073709551616".into())
                .expect("bigint")
                .into(),
        )
        .is_some()
    {
        return false;
    }
    let input = wire(&[7; 64]);
    let copied = bytes(input.clone().into(), 40, MAX_BYTES).expect("bounded");
    input.fill(9, 0, 64);
    if copied != [7; 64] || bytes(wire(&[0; 39]).into(), 40, MAX_BYTES).is_some() {
        return false;
    }
    if bytes(
        Uint8Array::new_with_length(u32::try_from(MAX_BYTES + 1).expect("bound")).into(),
        40,
        MAX_BYTES,
    )
    .is_some()
    {
        return false;
    }
    for key in ["kind", "cause", "notWritten"] {
        if !Reflect::delete_property(value.unchecked_ref::<Object>(), &key.into())
            .expect("synthetic object")
        {
            return false;
        }
    }
    set("tag", "committed".into());
    set("digest", wire(&[8; 32]).into());
    let valid_ack = || {
        success(
            &value,
            &b,
            id,
            "committed",
            &["digest"],
            Some([3; 32]),
            false,
        ) && array(&value, "digest") == Some([8; 32])
    };
    if !valid_ack() {
        return false;
    }
    // Each malformed reply still carries the correct digest unless digest itself is the fault.
    for (key, bad) in [
        ("schema", JsValue::from_str("1")),
        ("tag", JsValue::from_str("acquired")),
        ("epoch", wire(&[9; 32]).into()),
        ("namespace", wire(&[9; 32]).into()),
        ("fence", wire(&[9; 32]).into()),
        ("operation", BigInt::from(id.0 - 1).into()),
        ("digest", wire(&[9; 32]).into()),
    ] {
        let original = get(&value, key).expect("synthetic property");
        set(key, bad);
        if valid_ack() {
            return false;
        }
        set(key, original);
    }
    set("unknown", JsValue::from_str("PRIVATE_CANARY"));
    if valid_ack() {
        return false;
    }
    Reflect::delete_property(value.unchecked_ref::<Object>(), &"unknown".into())
        .expect("synthetic object");
    set("epoch", wire(&[1; 33]).into());
    if valid_ack() {
        return false;
    }
    set("epoch", wire(&b.epoch).into());
    if !valid_ack() {
        return false;
    }
    // The same exact decoder used after each await rejects a stale generation/clock.
    Reflect::delete_property(value.unchecked_ref::<Object>(), &"digest".into())
        .expect("synthetic object");
    set("tag", "snapshot".into());
    set("operation", BigInt::from(0u64).into());
    set("session", wire(&b.session).into());
    set("generation", BigInt::from(b.generation).into());
    set("deadline", BigInt::from(b.deadline).into());
    set("now", BigInt::from(100u64).into());
    if snapshot(&value, &b, Some([3; 32]), "snapshot", 100) != Some(100) {
        return false;
    }
    set("generation", BigInt::from(b.generation - 1).into());
    if snapshot(&value, &b, Some([3; 32]), "snapshot", 100).is_some() {
        return false;
    }
    set("generation", BigInt::from(b.generation).into());
    set("now", BigInt::from(99u64).into());
    if snapshot(&value, &b, Some([3; 32]), "snapshot", 100).is_some() {
        return false;
    }
    LeaseGrant::from_platform(b.namespace, [0; 32]).is_none()
}
