//! One owned capability binds coordination and record operations. No adapter is
//! supplied here; the deterministic fixture proves contracts, not durability.
use super::super::checkpoint::MAX_CHECKPOINT_BYTES;
use rand_core::CryptoRngCore;
use sha2::{Digest, Sha256};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Namespace(pub(super) [u8; 32]);
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct OperationId(pub(super) u64);
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum NotWritten {
    NotSubmitted,
    TerminalAbort,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum StoreError {
    Conflict,
    LeaseLost,
    ConfirmedNotWritten(OperationId, NotWritten),
    OutcomeUnknown(OperationId),
}
pub(super) type StoreResult<T> = std::result::Result<T, StoreError>;

/// Only the adapter issues a nonclone grant. It must retain its own supervisor
/// state independently of the returned grant or an awaiting caller future.
pub(super) struct LeaseGrant {
    namespace: Namespace,
    fence: [u8; 32],
}
impl LeaseGrant {
    pub(super) fn issue(namespace: Namespace, rng: &mut impl CryptoRngCore) -> Option<Self> {
        for _ in 0..16 {
            let mut fence = [0; 32];
            rng.try_fill_bytes(&mut fence).ok()?;
            if fence != [0; 32] {
                return Some(Self { namespace, fence });
            }
        }
        None
    }
    /// Import the exact committed platform fence after the adapter validates its
    /// owned host receipt. A fresh Rust token would not identify that fence.
    #[cfg(any(feature = "browser-protocol-store", test, feature = "basicswap-protocol-vault-async-fixtures", feature = "basicswap-native-follower-fixtures", feature = "basicswap-native-leader-fixtures", feature = "browser-owned-messaging-fixtures"))]
    pub(super) fn from_platform(namespace: Namespace, fence: [u8; 32]) -> Option<Self> {
        (fence != [0; 32]).then_some(Self { namespace, fence })
    }
    pub(super) fn namespace(&self) -> Namespace {
        self.namespace
    }
    pub(super) fn fence(&self) -> [u8; 32] {
        self.fence
    }
}

/// Non-authoring snapshot retained by one adapter. The external fence is observed
/// coordination data, not authenticated by the encrypted record. Only the fixed
/// recovery factory authenticates all three records before consuming candidates.
pub(super) struct SuccessorCandidate {
    adapter: [u8; 32],
    operation: OperationId,
    namespace: Namespace,
    predecessor_fence: [u8; 32],
    predecessor_released: bool,
    ciphertext: Vec<u8>,
}
impl SuccessorCandidate {
    pub(super) fn from_adapter(adapter: [u8; 32], operation: OperationId,
        namespace: Namespace, predecessor_fence: [u8; 32],
        predecessor_released: bool, ciphertext: Vec<u8>) -> Option<Self> {
        (adapter != [0; 32] && operation.0 != 0 && predecessor_fence != [0; 32]
            && (40..=MAX_CHECKPOINT_BYTES).contains(&ciphertext.len())).then_some(Self {
                adapter, operation, namespace, predecessor_fence, predecessor_released, ciphertext,
            })
    }
    pub(super) fn namespace(&self) -> Namespace { self.namespace }
    pub(super) fn predecessor_fence(&self) -> [u8; 32] { self.predecessor_fence }
    pub(super) fn predecessor_released(&self) -> bool { self.predecessor_released }
    pub(super) fn ciphertext(&self) -> &[u8] { &self.ciphertext }
    pub(super) fn digest(&self) -> [u8; 32] { Sha256::digest(&self.ciphertext).into() }
    pub(super) fn operation(&self) -> OperationId { self.operation }
    pub(super) fn belongs_to(&self, adapter: [u8; 32]) -> bool { self.adapter == adapter }
}

/// An owned bounded ciphertext prevents a caller changing bytes after enqueue.
pub(super) struct NextRecord(Vec<u8>);
impl NextRecord {
    pub(super) fn new(bytes: Vec<u8>) -> Option<Self> {
        (40..=MAX_CHECKPOINT_BYTES)
            .contains(&bytes.len())
            .then_some(Self(bytes))
    }
    pub(super) fn bytes(&self) -> &[u8] {
        &self.0
    }
    pub(super) fn into_bytes(self) -> Vec<u8> {
        self.0
    }
    pub(super) fn digest(&self) -> [u8; 32] {
        Sha256::digest(&self.0).into()
    }
}

/// Construction asserts a terminal platform commit callback, not request success.
/// Core still requires exact authenticated readback and fresh admission.
pub(super) struct CommitAck {
    namespace: Namespace,
    fence: [u8; 32],
    operation: OperationId,
    digest: [u8; 32],
}
impl CommitAck {
    pub(super) fn completed(grant: &LeaseGrant, operation: OperationId, digest: [u8; 32]) -> Self {
        Self {
            namespace: grant.namespace,
            fence: grant.fence,
            operation,
            digest,
        }
    }
    pub(super) fn matches(
        &self,
        grant: &LeaseGrant,
        operation: OperationId,
        digest: [u8; 32],
    ) -> bool {
        self.namespace == grant.namespace
            && self.fence == grant.fence
            && self.operation == operation
            && self.digest == digest
    }
}

pub(super) trait AsyncFencedStore {
    /// Dedicated non-authoring recovery lane, never promotion of an observer.
    /// Legacy adapters refuse before I/O. The platform retains lock and candidate.
    async fn begin_successor(&self, _namespace: Namespace, operation: OperationId)
        -> StoreResult<SuccessorCandidate> {
        Err(StoreError::ConfirmedNotWritten(operation, NotWritten::NotSubmitted))
    }
    /// Only the private recovery factory calls this after authenticating every
    /// fixed candidate. Consumes the original snapshot, performs exact fence CAS
    /// and unchanged-record readback, and never retries an uncertain attempt.
    async fn acquire_successor(&self, _candidate: SuccessorCandidate, operation: OperationId)
        -> StoreResult<LeaseGrant> {
        Err(StoreError::ConfirmedNotWritten(operation, NotWritten::NotSubmitted))
    }
    /// Requires absent ciphertext AND absent fence metadata. Orphaned initial
    /// state refuses; cancellation is never permission to regenerate a key.
    async fn acquire_create(
        &self,
        namespace: Namespace,
        operation: OperationId,
    ) -> StoreResult<LeaseGrant>;
    /// Observation has no writer grant and can never become authoring.
    async fn open_observation(
        &self,
        namespace: Namespace,
        operation: OperationId,
    ) -> StoreResult<Vec<u8>>;
    async fn load_under_grant(
        &self,
        grant: &LeaseGrant,
        operation: OperationId,
    ) -> StoreResult<Option<Vec<u8>>>;
    /// Fence, expected record hash and replacement must share one atomic commit.
    /// Timeout, dropped reply and possible commit return OutcomeUnknown. Only
    /// operation-specific no-submission or terminal-abort evidence proves no write.
    async fn compare_replace(
        &self,
        grant: &LeaseGrant,
        operation: OperationId,
        expected: Option<[u8; 32]>,
        next: NextRecord,
    ) -> StoreResult<CommitAck>;
    async fn readback_under_grant(
        &self,
        grant: &LeaseGrant,
        operation: OperationId,
    ) -> StoreResult<Vec<u8>>;
    /// Synchronous supervisor liveness only; each transaction also checks its
    /// actual fence. This does not claim a cross-process atomic read fence.
    fn check_live(&self, grant: &LeaseGrant) -> StoreResult<()>;
    fn revoke(&self);
    /// The supervisor owns terminal tracking outside any canceled operation.
    /// Release is conditional on its own fence, after no queued I/O can commit.
    async fn quiesce_and_release(&self) -> StoreResult<()>;
}
