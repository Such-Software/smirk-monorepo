//! Fixed synthetic async-v1 actor. No wallet key, signer callback or protocol producer.
use super::{
    browser_store::{BrowserFencedStore, BrowserLiveContext},
    *,
};
use crate::basicswap::{
    negotiation::Direction,
    protocol_vault::{Network, SignerRole},
};
use futures::future::{AbortHandle, Abortable};
use js_sys::{BigInt, Promise, Reflect};
use k256::elliptic_curve::rand_core::{CryptoRng, Error as RngError, RngCore};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::future_to_promise;

type Vault = AsyncVault<BrowserFencedStore, BrowserLiveContext, SyntheticRng>;
type Op = Operation<BrowserFencedStore, BrowserLiveContext, SyntheticRng>;
struct SyntheticRng {
    counter: u64,
    scope: [u8; 32],
    calls: Rc<Cell<u64>>,
}
impl RngCore for SyntheticRng {
    fn next_u32(&mut self) -> u32 {
        let mut b = [0; 4];
        self.fill_bytes(&mut b);
        u32::from_be_bytes(b)
    }
    fn next_u64(&mut self) -> u64 {
        let mut b = [0; 8];
        self.fill_bytes(&mut b);
        u64::from_be_bytes(b)
    }
    fn fill_bytes(&mut self, dest: &mut [u8]) {
        self.calls.set(self.calls.get() + 1);
        for chunk in dest.chunks_mut(32) {
            self.counter += 1;
            let mut input = self.scope.to_vec();
            input.extend_from_slice(&self.counter.to_be_bytes());
            chunk.copy_from_slice(&hash(&input)[..chunk.len()]);
        }
    }
    fn try_fill_bytes(&mut self, dest: &mut [u8]) -> std::result::Result<(), RngError> {
        self.fill_bytes(dest);
        Ok(())
    }
}
impl CryptoRng for SyntheticRng {}
fn session(variant: u32) -> Result<ImmutableSession> {
    if !(1..=200).contains(&variant) {
        return Err(Failure::Identity);
    }
    let public = |n| {
        <[u8; 33]>::try_from(
            SigningKey::from_slice(&[n; 32])
                .expect("synthetic scalar")
                .verifying_key()
                .to_encoded_point(true)
                .as_bytes(),
        )
        .expect("compressed")
    };
    let leader = public(1);
    let follower = public(2);
    ImmutableSession::new(
        [1; 32],
        [u8::try_from(variant).map_err(|_| Failure::Identity)?; 32],
        Network::Mainnet,
        Direction::LtcForWow,
        SignerRole::Follower,
        [3; 28],
        leader,
        follower,
        leader[1..].try_into().expect("xonly"),
        follower[1..].try_into().expect("xonly"),
        1000,
    )
    .map_err(|_| Failure::Identity)
}
fn js(value: &serde_json::Value) -> JsValue {
    js_sys::JSON::parse(&value.to_string()).expect("public fixture JSON")
}
fn failure(error: Failure) -> JsValue {
    let (kind, cause, id, not_written) = match error {
        Failure::Storage(StoreError::ConfirmedNotWritten(id, why)) => (
            "ConfirmedNotWritten",
            "storage",
            id.0,
            Some(match why {
                store::NotWritten::NotSubmitted => "NotSubmitted",
                store::NotWritten::TerminalAbort => "TerminalAbort",
            }),
        ),
        Failure::Storage(StoreError::OutcomeUnknown(id)) => {
            ("OutcomeUnknown", "storage", id.0, None)
        }
        Failure::Storage(StoreError::Conflict) => ("Conflict", "storage", 0, None),
        Failure::Storage(StoreError::LeaseLost) => ("LeaseLost", "storage", 0, None),
        Failure::Revoked => ("LeaseLost", "revoked", 0, None),
        Failure::Clock => ("LeaseLost", "clock", 0, None),
        Failure::Readback | Failure::Ack | Failure::Encoding | Failure::Identity => {
            ("OutcomeUnknown", "validation", 0, None)
        }
        Failure::Busy => ("Refused", "busy", 0, None),
        _ => ("Refused", "poisoned_or_invalid", 0, None),
    };
    let value =
        js(&serde_json::json!({"schema":1,"kind":kind,"cause":cause,"notWritten":not_written}));
    Reflect::set(&value, &"operation".into(), &BigInt::from(id).into()).expect("public object");
    value
}
struct Control {
    vault: Vault,
    session: ImmutableSession,
    descriptor: RefCell<Option<SessionDescriptor>>,
    abort: RefCell<Option<AbortHandle>>,
    closed: Cell<bool>,
    entropy: Rc<Cell<u64>>,
}
impl Control {
    fn close(&self) {
        self.closed.set(true);
        self.vault.revoke(); // Revoke both actors synchronously before dropping the await.
        if let Some(handle) = self.abort.borrow_mut().take() {
            handle.abort();
        }
    }
    fn run(self: &Rc<Self>, operation: Result<Op>) -> Promise {
        let operation = match operation {
            Ok(v) => v,
            Err(e) => return Promise::reject(&failure(e)),
        };
        let (handle, registration) = AbortHandle::new_pair();
        self.abort.replace(Some(handle));
        let control = Rc::clone(self);
        future_to_promise(async move {
            let outcome = Abortable::new(operation, registration).await;
            control.abort.borrow_mut().take();
            if control.closed.get() {
                return Err(failure(Failure::Revoked));
            }
            let result = outcome
                .map_err(|_| failure(Failure::Revoked))?
                .map_err(failure)?;
            match result {
                PublicResult::Created(descriptor) => {
                    let digest = hex::encode(hash(descriptor.signing_public_key()));
                    control.descriptor.replace(Some(descriptor));
                    Ok(js(
                        &serde_json::json!({"schema":1,"tag":"created","digest":digest,"fundingReady":false}),
                    ))
                }
                PublicResult::Reserved(snapshot) => Ok(js(
                    &serde_json::json!({"schema":1,"tag":"reserved","digest":hex::encode(snapshot.statement_digest),"fundingReady":false}),
                )),
                PublicResult::Synthetic(bytes) => Ok(js(
                    &serde_json::json!({"schema":1,"tag":"materialized","digest":hex::encode(hash(&bytes)),"fundingReady":false}),
                )),
                #[cfg(any(
                    feature = "basicswap-native-follower",
                    feature = "basicswap-native-leader"
                ))]
                _ => Err(failure(Failure::Identity)),
            }
        })
    }
}

/// Non-release synthetic key/checkpoint actor. The host contains ciphertext only.
#[wasm_bindgen]
pub struct ProtocolVaultBridgeFixture {
    control: Rc<Control>,
}
#[wasm_bindgen]
impl ProtocolVaultBridgeFixture {
    #[wasm_bindgen(constructor)]
    pub fn new(host: JsValue, variant: u32) -> std::result::Result<Self, JsValue> {
        let session = session(variant).map_err(failure)?;
        let store = BrowserFencedStore::claim(host, session.digest(), session.deadline)
            .map_err(|e| failure(Failure::Storage(e)))?;
        let context = store.context();
        let generation = store.generation();
        let entropy = Rc::new(Cell::new(0));
        let rng = SyntheticRng {
            counter: 0,
            scope: session.digest(),
            calls: Rc::clone(&entropy),
        };
        let vault = Vault::new(
            store,
            context,
            session.clone(),
            generation,
            Zeroizing::new([4; 32]),
            rng,
        );
        // Fixed boundary cases, not an application operation-ID setter.
        if variant == 193 {
            vault.0.sequence.set(1u64 << 53);
        }
        if variant == 194 {
            vault.0.sequence.set(u64::MAX - 1);
        }
        Ok(Self {
            control: Rc::new(Control {
                vault,
                session,
                descriptor: RefCell::new(None),
                abort: RefCell::new(None),
                closed: Cell::new(false),
                entropy,
            }),
        })
    }
    pub fn create(&self) -> Promise {
        self.control.run(self.control.vault.create())
    }
    pub fn reserve(&self) -> Promise {
        let operation = (|| {
            let descriptor = self.control.descriptor.borrow();
            let d = descriptor.as_ref().ok_or(Failure::NotInitialized)?;
            let mut bytes = b"Smirk/BasicSwap/v7/ltc-wow-mainnet/stock196/statement/v2\0".to_vec();
            bytes.extend_from_slice(&7u32.to_be_bytes());
            bytes.resize(
                bytes.len() + 3 + 32 + 28 * 3 + 33 * 4 + 32 * 2 + 8 + 32 * 2,
                0,
            );
            let statement = BoundStatement {
                bytes,
                session: self.control.session.digest(),
                key: *d.signing_public_key(),
                purpose: Purpose::RefundSpendAdaptor,
                checked_at: 100,
                deadline: 900,
            };
            self.control.vault.reserve(statement.purpose, &statement)
        })();
        self.control.run(operation)
    }
    pub fn materialize(&self) -> Promise {
        self.control
            .run(self.control.vault.begin(Request::Synthetic))
    }
    pub fn cancel(&self) {
        self.control.close();
    }
    pub fn quiesce(&self) -> Promise {
        self.control.close();
        let control = Rc::clone(&self.control);
        future_to_promise(async move {
            control.vault.quiesce_and_release().await.map_err(failure)?;
            Ok(js(
                &serde_json::json!({"schema":1,"tag":"released","fundingReady":false}),
            ))
        })
    }
    pub fn drop_unpolled(&self) -> bool {
        let before = self.control.entropy.get();
        let Ok(operation) = self.control.vault.create() else {
            return false;
        };
        drop(operation);
        self.control.entropy.get() == before && self.control.vault.0.status.get() == Status::Idle
    }
    pub fn public_state(&self) -> JsValue {
        let engine = self.control.vault.0.engine.borrow();
        let fence = engine
            .as_ref()
            .and_then(|e| e.grant.as_ref())
            .map(|g| hex::encode(hash(&g.fence())));
        let status = match self.control.vault.0.status.get() {
            Status::Idle => "idle",
            Status::Reserved => "reserved",
            Status::Poisoned => "poisoned",
            Status::Revoked => "revoked",
        };
        js(
            &serde_json::json!({"schema":1,"status":status,"entropyDraws":self.control.entropy.get(),"fenceDigest":fence,"fundingReady":false}),
        )
    }
}
impl Drop for ProtocolVaultBridgeFixture {
    fn drop(&mut self) {
        self.control.close();
    }
}
#[wasm_bindgen]
pub fn protocol_bridge_fixture_namespace(variant: u32) -> std::result::Result<Vec<u8>, JsValue> {
    Ok(session(variant).map_err(failure)?.digest().to_vec())
}
#[wasm_bindgen]
pub fn protocol_bridge_decoder_checks() -> bool {
    super::browser_store::decoder_checks()
}
#[wasm_bindgen]
pub fn protocol_bridge_fixture_observe(host: JsValue, variant: u32) -> Promise {
    let prepared = (|| {
        let session = session(variant)?;
        let store = BrowserFencedStore::claim(host, session.digest(), session.deadline)
            .map_err(Failure::Storage)?;
        Ok((session, store))
    })();
    let (session, store) = match prepared {
        Ok(v) => v,
        Err(e) => return Promise::reject(&failure(e)),
    };
    future_to_promise(async move {
        let result = open_observation(&store, &Zeroizing::new([4; 32]), &session).await;
        let cleanup = store.quiesce_and_release().await;
        let observation = result.map_err(failure)?;
        cleanup.map_err(|e| failure(Failure::Storage(e)))?;
        Ok(js(
            &serde_json::json!({"schema":1,"tag":"observed","revision":observation.revision,
            "keyDigest":hex::encode(hash(observation.session.signing_public_key())),
            "operationDigests":observation.operations.iter().map(|o|hex::encode(hash(&o.public_bytes))).collect::<Vec<_>>(),"fundingReady":false}),
        ))
    })
}
