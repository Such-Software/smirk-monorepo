//! Fixed synthetic scheduler only. No filesystem, browser, threads or clocks.
//! Applied effects, terminal callbacks and caller delivery are separate steps.
use super::*;
use crate::basicswap::{
    negotiation::Direction,
    protocol_vault::{Network, SignerRole},
};
use rand_core::{CryptoRng, Error as RngError, RngCore};
use std::{collections::VecDeque, task::Waker};
use store::{CommitAck, NotWritten, StoreResult, SuccessorCandidate};

struct Rng {
    counter: u64,
    calls: Rc<Cell<usize>>,
    #[cfg(all(test, feature = "basicswap-native-follower"))]
    workspace_at_first_draw: Option<usize>,
}
impl Rng {
    fn new(calls: Rc<Cell<usize>>) -> Self {
        Self {
            counter: 0,
            calls,
            #[cfg(all(test, feature = "basicswap-native-follower"))]
            workspace_at_first_draw: None,
        }
    }
}
impl RngCore for Rng {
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
        #[cfg(all(test, feature = "basicswap-native-follower"))]
        if self.workspace_at_first_draw.is_none() {
            self.workspace_at_first_draw =
                Some(crate::basicswap::dleag252_primitives::producer::workspace_attempts());
        }
        self.calls.set(self.calls.get() + 1);
        for chunk in dest.chunks_mut(32) {
            self.counter += 1;
            let bytes = hash(&self.counter.to_be_bytes());
            chunk.copy_from_slice(&bytes[..chunk.len()]);
        }
    }
    fn try_fill_bytes(&mut self, dest: &mut [u8]) -> std::result::Result<(), RngError> {
        self.fill_bytes(dest);
        Ok(())
    }
}
impl CryptoRng for Rng {}

struct Live {
    tick: Cell<u64>,
    value: Cell<LiveObservation>,
    reads: Cell<usize>,
    callback: RefCell<Option<Box<dyn FnOnce()>>>,
    callback_after: Cell<usize>,
}
impl LiveContext for Rc<Live> {
    fn observe(&self) -> Result<LiveObservation> {
        let mut observed = self.value.get();
        observed.now += self.tick.get();
        self.value.set(observed);
        self.reads.set(self.reads.get() + 1);
        let callback = if self.reads.get() >= self.callback_after.get() {
            self.callback.borrow_mut().take()
        } else {
            None
        };
        if let Some(callback) = callback {
            callback();
        }
        Ok(self.value.get())
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    BeginSuccessor,
    AcquireSuccessor,
    Acquire,
    Load,
    Commit,
    Readback,
    Observe,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Queued,
    Applied,
    Terminal,
    Delivered,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Fault {
    None,
    NotSubmitted,
    Abort,
    UnknownAfterCommit,
    WrongErrorOperation,
    OldOperationAck,
    WrongFenceAck,
    ForeignAck,
    WrongDigestAck,
    ForeignAcquire,
    OversizedReadback,
    TamperReadback,
    MissingReadback,
    StaleFence,
    StaleRevision,
    LostReply,
}
struct Command {
    kind: Kind,
    namespace: Namespace,
    fence: Option<[u8; 32]>,
    id: OperationId,
    expected: Option<[u8; 32]>,
    next: Option<NextRecord>,
    adapter: Option<[u8; 32]>,
    successor: Option<SuccessorCandidate>,
}
enum Reply {
    Successor(SuccessorCandidate),
    Grant(LeaseGrant),
    Loaded(Option<Vec<u8>>),
    Bytes(Vec<u8>),
    Ack(CommitAck),
}
struct Job {
    serial: u64,
    command: Command,
    phase: Phase,
    reply: Option<StoreResult<Reply>>,
    lost: bool,
}
struct PendingSuccessor {
    adapter: [u8; 32],
    operation: OperationId,
    predecessor: [u8; 32],
    released: bool,
    digest: [u8; 32],
}
struct Backend {
    namespace: Option<Namespace>,
    fence: Option<[u8; 32]>,
    own_fence: Option<[u8; 32]>,
    released_fence: Option<[u8; 32]>,
    pending_successor: Option<PendingSuccessor>,
    successor_attempted: bool,
    successor_confirmed: bool,
    successor_uncertain: bool,
    adapter_retired: bool,
    successor_tokens: usize,
    record: Option<Vec<u8>>,
    revoked: bool,
    serial: u64,
    jobs: VecDeque<Job>,
    fault: Fault,
    trace: Vec<(Kind, Phase)>,
    writes: Vec<Vec<u8>>,
    live_checks: usize,
}
impl Backend {
    fn new() -> Self {
        Self {
            namespace: None,
            fence: None,
            own_fence: None,
            released_fence: None,
            pending_successor: None,
            successor_attempted: false,
            successor_confirmed: false,
            successor_uncertain: false,
            adapter_retired: false,
            successor_tokens: 0,
            record: None,
            revoked: false,
            serial: 0,
            jobs: VecDeque::new(),
            fault: Fault::None,
            trace: Vec::new(),
            writes: Vec::new(),
            live_checks: 0,
        }
    }
    /// Synthetic process restart after known retirement, not a grant or a reset of the old adapter.
    fn restart_after_known_release(&mut self) -> StoreResult<Self> {
        if self.adapter_retired || !self.revoked || self.own_fence.is_some() || self.fence.is_some()
            || self.released_fence.is_none() || self.namespace.is_none() || self.record.is_none()
            || self.pending_successor.is_some() || !self.jobs.is_empty() || self.successor_uncertain
            || self.successor_attempted && !self.successor_confirmed {
            return Err(StoreError::Conflict);
        }
        let mut next = Self::new();
        next.namespace = self.namespace;
        next.released_fence = self.released_fence;
        next.record = self.record.clone();
        next.successor_tokens = self.successor_tokens;
        self.adapter_retired = true;
        Ok(next)
    }
    fn matches(&self, c: &Command) -> bool {
        self.namespace == Some(c.namespace) && self.fence == c.fence && self.fence.is_some() && self.own_fence == c.fence
    }
    fn apply(&mut self, c: &mut Command) -> StoreResult<Reply> {
        match c.kind {
            Kind::BeginSuccessor => {
                if self.adapter_retired || self.namespace != Some(c.namespace) || self.own_fence.is_some()
                    || self.successor_attempted || self.unterminal() {
                    return Err(StoreError::Conflict);
                }
                let predecessor = self.fence.or(self.released_fence).ok_or(StoreError::Conflict)?;
                let bytes = self.record.clone().ok_or(StoreError::Conflict)?;
                let adapter = c.adapter.ok_or(StoreError::Conflict)?;
                let released = self.fence.is_none();
                let candidate = SuccessorCandidate::from_adapter(adapter, c.id, c.namespace,
                    predecessor, released, bytes).ok_or(StoreError::Conflict)?;
                self.pending_successor = Some(PendingSuccessor { adapter, operation: c.id, predecessor,
                    released, digest: candidate.digest() });
                self.successor_attempted = true;
                self.revoked = false;
                Ok(Reply::Successor(candidate))
            }
            Kind::AcquireSuccessor => {
                let candidate = c.successor.take().ok_or(StoreError::Conflict)?;
                let pending = self.pending_successor.take().ok_or(StoreError::Conflict)?;
                if !candidate.belongs_to(pending.adapter) || candidate.operation() != pending.operation
                    || candidate.namespace() != c.namespace || candidate.predecessor_fence() != pending.predecessor
                    || candidate.predecessor_released() != pending.released || candidate.digest() != pending.digest
                    || self.namespace != Some(c.namespace) || self.own_fence.is_some()
                    || self.fence.or(self.released_fence) != Some(pending.predecessor)
                    || self.fence.is_none() != pending.released
                    || self.record.as_deref() != Some(candidate.ciphertext()) {
                    return Err(StoreError::Conflict);
                }
                if self.fault == Fault::Abort {
                    return Err(StoreError::ConfirmedNotWritten(c.id, NotWritten::TerminalAbort));
                }
                // Deterministic synthetic coordination token, not a production nonce source.
                let mut input = b"fixture-successor-fence/v1".to_vec();
                input.extend_from_slice(&pending.predecessor); input.extend_from_slice(&c.id.0.to_be_bytes());
                let fence = hash(&input);
                if fence == pending.predecessor { return Err(StoreError::Conflict); }
                self.successor_tokens += 1;
                self.fence = Some(fence); self.released_fence = None; self.own_fence = Some(fence);
                if self.fault == Fault::UnknownAfterCommit { return Err(StoreError::OutcomeUnknown(c.id)); }
                Ok(Reply::Grant(LeaseGrant::from_platform(c.namespace, fence).expect("actual model fence")))
            }
            Kind::Acquire => {
                if self.namespace.is_some()
                    || self.fence.is_some()
                    || self.released_fence.is_some()
                    || self.record.is_some()
                    || self.revoked
                {
                    return Err(StoreError::Conflict);
                }
                let namespace = if self.fault == Fault::ForeignAcquire {
                    Namespace([99; 32])
                } else {
                    c.namespace
                };
                let grant = LeaseGrant::issue(namespace, &mut Rng::new(Rc::new(Cell::new(0))))
                    .expect("fixture fence");
                self.namespace = Some(c.namespace);
                self.fence = Some(grant.fence());
                self.own_fence = self.fence;
                Ok(Reply::Grant(grant))
            }
            Kind::Observe => {
                if self.namespace != Some(c.namespace) {
                    return Err(StoreError::Conflict);
                }
                self.record
                    .clone()
                    .map(Reply::Bytes)
                    .ok_or(StoreError::Conflict)
            }
            Kind::Load | Kind::Readback => {
                if !self.matches(c) {
                    return Err(StoreError::LeaseLost);
                }
                if c.kind == Kind::Load {
                    return Ok(Reply::Loaded(self.record.clone()));
                }
                let mut bytes = self.record.clone().ok_or(StoreError::Conflict)?;
                match self.fault {
                    Fault::OversizedReadback => {
                        bytes.resize(checkpoint::MAX_CHECKPOINT_BYTES + 1, 0)
                    }
                    Fault::TamperReadback => bytes[0] ^= 1,
                    Fault::MissingReadback => bytes.clear(),
                    _ => {}
                }
                Ok(Reply::Bytes(bytes))
            }
            Kind::Commit => {
                if self.fault == Fault::StaleFence {
                    self.fence = Some([88; 32]);
                }
                if self.fault == Fault::StaleRevision {
                    self.record = Some(vec![77; 40]);
                }
                if !self.matches(c) {
                    return Err(StoreError::LeaseLost);
                }
                if self.record.as_deref().map(hash) != c.expected {
                    return Err(StoreError::Conflict);
                }
                if self.fault == Fault::Abort {
                    return Err(StoreError::ConfirmedNotWritten(
                        c.id,
                        NotWritten::TerminalAbort,
                    ));
                }
                let next = c.next.take().expect("one owned replacement");
                let digest = next.digest();
                self.record = Some(next.into_bytes());
                self.writes.push(self.record.clone().expect("committed"));
                if self.fault == Fault::UnknownAfterCommit {
                    return Err(StoreError::OutcomeUnknown(c.id));
                }
                if self.fault == Fault::WrongErrorOperation {
                    return Err(StoreError::ConfirmedNotWritten(
                        OperationId(c.id.0 - 1),
                        NotWritten::TerminalAbort,
                    ));
                }
                // The terminal ACK binds the actual current fence, including a successor.
                let mut grant = LeaseGrant::from_platform(c.namespace, c.fence.expect("checked current fence"))
                    .expect("actual fixture fence");
                if self.fault == Fault::WrongFenceAck {
                    let mut rng = Rng::new(Rc::new(Cell::new(0)));
                    rng.next_u32();
                    grant =
                        LeaseGrant::issue(c.namespace, &mut rng).expect("different fixture fence");
                }
                if self.fault == Fault::ForeignAck {
                    grant = LeaseGrant::issue(
                        Namespace([99; 32]),
                        &mut Rng::new(Rc::new(Cell::new(0))),
                    )
                    .expect("foreign fixture fence");
                }
                let id = if self.fault == Fault::OldOperationAck {
                    OperationId(c.id.0 - 1)
                } else {
                    c.id
                };
                let digest = if self.fault == Fault::WrongDigestAck {
                    [99; 32]
                } else {
                    digest
                };
                Ok(Reply::Ack(CommitAck::completed(&grant, id, digest)))
            }
        }
    }
    fn advance(&mut self) -> bool {
        let Some(index) = self.jobs.iter().position(|j| j.phase != Phase::Delivered) else {
            return false;
        };
        let mut job = self.jobs.remove(index).expect("queued job");
        match job.phase {
            Phase::Queued => {
                let reply = self.apply(&mut job.command);
                if matches!(&reply, Err(StoreError::OutcomeUnknown(_))) { self.successor_uncertain = true; }
                job.reply = Some(reply);
                job.phase = Phase::Applied;
            }
            Phase::Applied => job.phase = Phase::Terminal,
            Phase::Terminal => job.phase = Phase::Delivered,
            Phase::Delivered => unreachable!(),
        }
        self.trace.push((job.command.kind, job.phase));
        self.jobs.insert(index, job);
        true
    }
    fn unterminal(&self) -> bool {
        self.jobs
            .iter()
            .any(|j| matches!(j.phase, Phase::Queued | Phase::Applied))
    }
}
struct FakeStore(Rc<RefCell<Backend>>);
struct Ticket {
    backend: Rc<RefCell<Backend>>,
    serial: u64,
}
impl Future for Ticket {
    type Output = StoreResult<Reply>;
    fn poll(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Self::Output> {
        let mut b = self.backend.borrow_mut();
        let index = b
            .jobs
            .iter()
            .position(|j| j.serial == self.serial)
            .expect("supervisor retains job");
        if b.jobs[index].phase != Phase::Delivered || b.jobs[index].lost {
            return Poll::Pending;
        }
        Poll::Ready(
            b.jobs
                .remove(index)
                .expect("delivered")
                .reply
                .expect("terminal result"),
        )
    }
}
impl FakeStore {
    async fn request(&self, c: Command) -> StoreResult<Reply> {
        let serial = {
            let mut b = self.0.borrow_mut();
            if b.adapter_retired && c.kind != Kind::Observe { return Err(StoreError::LeaseLost); }
            if matches!(c.kind, Kind::Commit | Kind::AcquireSuccessor) && b.fault == Fault::NotSubmitted {
                return Err(StoreError::ConfirmedNotWritten(
                    c.id,
                    NotWritten::NotSubmitted,
                ));
            }
            if b.revoked && !matches!(c.kind, Kind::Observe | Kind::BeginSuccessor) {
                return Err(StoreError::LeaseLost);
            }
            b.serial += 1;
            let serial = b.serial;
            let lost = matches!(c.kind, Kind::Commit | Kind::AcquireSuccessor) && b.fault == Fault::LostReply;
            b.trace.push((c.kind, Phase::Queued));
            b.jobs.push_back(Job {
                serial,
                command: c,
                phase: Phase::Queued,
                reply: None,
                lost,
            });
            serial
        };
        Ticket {
            backend: Rc::clone(&self.0),
            serial,
        }
        .await
    }
}
fn command(kind: Kind, namespace: Namespace, fence: Option<[u8; 32]>, id: OperationId) -> Command {
    Command {
        kind,
        namespace,
        fence,
        id,
        expected: None,
        next: None,
        adapter: None,
        successor: None,
    }
}
impl AsyncFencedStore for FakeStore {
    async fn begin_successor(&self, n: Namespace, id: OperationId) -> StoreResult<SuccessorCandidate> {
        let mut c = command(Kind::BeginSuccessor, n, None, id);
        // Identity of this live model backend, never a persisted authority label.
        c.adapter = Some(hash(&(Rc::as_ptr(&self.0) as usize).to_ne_bytes()));
        match self.request(c).await? {
            Reply::Successor(candidate) => Ok(candidate),
            _ => unreachable!(),
        }
    }
    async fn acquire_successor(&self, candidate: SuccessorCandidate, id: OperationId) -> StoreResult<LeaseGrant> {
        if !candidate.belongs_to(hash(&(Rc::as_ptr(&self.0) as usize).to_ne_bytes())) {
            return Err(StoreError::ConfirmedNotWritten(id, NotWritten::NotSubmitted));
        }
        let expected = candidate.ciphertext().to_vec();
        let mut c = command(Kind::AcquireSuccessor, candidate.namespace(), None, id);
        c.successor = Some(candidate);
        let Reply::Grant(grant) = self.request(c).await? else { unreachable!() };
        if self.readback_under_grant(&grant, id).await? != expected {
            return Err(StoreError::OutcomeUnknown(id));
        }
        self.check_live(&grant)?;
        self.0.borrow_mut().successor_confirmed = true;
        Ok(grant)
    }
    async fn acquire_create(&self, n: Namespace, id: OperationId) -> StoreResult<LeaseGrant> {
        match self.request(command(Kind::Acquire, n, None, id)).await? {
            Reply::Grant(g) => Ok(g),
            _ => unreachable!(),
        }
    }
    async fn open_observation(&self, n: Namespace, id: OperationId) -> StoreResult<Vec<u8>> {
        match self.request(command(Kind::Observe, n, None, id)).await? {
            Reply::Bytes(b) => Ok(b),
            _ => unreachable!(),
        }
    }
    async fn load_under_grant(
        &self,
        g: &LeaseGrant,
        id: OperationId,
    ) -> StoreResult<Option<Vec<u8>>> {
        match self
            .request(command(Kind::Load, g.namespace(), Some(g.fence()), id))
            .await?
        {
            Reply::Loaded(b) => Ok(b),
            _ => unreachable!(),
        }
    }
    async fn compare_replace(
        &self,
        g: &LeaseGrant,
        id: OperationId,
        expected: Option<[u8; 32]>,
        next: NextRecord,
    ) -> StoreResult<CommitAck> {
        let mut c = command(Kind::Commit, g.namespace(), Some(g.fence()), id);
        c.expected = expected;
        c.next = Some(next);
        match self.request(c).await? {
            Reply::Ack(ack) => Ok(ack),
            _ => unreachable!(),
        }
    }
    async fn readback_under_grant(&self, g: &LeaseGrant, id: OperationId) -> StoreResult<Vec<u8>> {
        match self
            .request(command(Kind::Readback, g.namespace(), Some(g.fence()), id))
            .await?
        {
            Reply::Bytes(b) => Ok(b),
            _ => unreachable!(),
        }
    }
    fn check_live(&self, g: &LeaseGrant) -> StoreResult<()> {
        let mut b = self.0.borrow_mut();
        b.live_checks += 1;
        if b.revoked || b.namespace != Some(g.namespace()) || b.fence != Some(g.fence()) || b.own_fence != Some(g.fence()) {
            Err(StoreError::LeaseLost)
        } else {
            Ok(())
        }
    }
    fn revoke(&self) {
        self.0.borrow_mut().revoked = true;
    }
    async fn quiesce_and_release(&self) -> StoreResult<()> {
        std::future::poll_fn(|_| {
            let mut b = self.0.borrow_mut();
            if b.unterminal() {
                return Poll::Pending;
            }
            if b.fence == b.own_fence {
                b.released_fence = b.fence.or(b.released_fence);
                b.fence = None;
            }
            b.own_fence = None;
            Poll::Ready(Ok(()))
        })
        .await
    }
}

type Vault = AsyncVault<FakeStore, Rc<Live>, Rng>;
type Op = Operation<FakeStore, Rc<Live>, Rng>;
struct Harness {
    vault: Vault,
    backend: Rc<RefCell<Backend>>,
    live: Rc<Live>,
    entropy: Rc<Cell<usize>>,
    session: ImmutableSession,
}
impl Harness {
    fn new(role: SignerRole, direction: Direction) -> Self {
        let public = |n| {
            <[u8; 33]>::try_from(
                SigningKey::from_slice(&[n; 32])
                    .expect("synthetic scalar")
                    .verifying_key()
                    .to_sec1_point(true)
                    .as_bytes(),
            )
            .expect("compressed")
        };
        let leader = public(1);
        let follower = public(2);
        let session = ImmutableSession::new(
            [1; 32],
            [2; 32],
            Network::Mainnet,
            direction,
            role,
            [3; 28],
            leader,
            follower,
            leader[1..].try_into().expect("xonly"),
            follower[1..].try_into().expect("xonly"),
            1000,
        )
        .expect("synthetic session");
        let live = Rc::new(Live {
            tick: Cell::new(0),
            value: Cell::new(LiveObservation {
                session: session.digest(),
                generation: 1,
                now: 100,
            }),
            reads: Cell::new(0),
            callback: RefCell::new(None),
            callback_after: Cell::new(0),
        });
        let backend = Rc::new(RefCell::new(Backend::new()));
        let entropy = Rc::new(Cell::new(0));
        let vault = Vault::new(
            FakeStore(Rc::clone(&backend)),
            Rc::clone(&live),
            session.clone(),
            1,
            Zeroizing::new([4; 32]),
            Rng::new(Rc::clone(&entropy)),
        );
        Self {
            vault,
            backend,
            live,
            entropy,
            session,
        }
    }
    fn ordinary() -> Self {
        Self::new(SignerRole::Follower, Direction::LtcForWow)
    }
    fn descriptor(&self) -> SessionDescriptor {
        match drive(self, self.vault.create().expect("create admission")).expect("create") {
            PublicResult::Created(d) => d,
            _ => panic!("descriptor required"),
        }
    }
    fn statement(&self, descriptor: &SessionDescriptor) -> BoundStatement {
        let mut bytes = b"Smirk/BasicSwap/v7/ltc-wow-mainnet/stock196/statement/v2\0".to_vec();
        bytes.extend_from_slice(&7u32.to_be_bytes());
        bytes.resize(
            bytes.len() + 3 + 32 + 28 * 3 + 33 * 4 + 32 * 2 + 8 + 32 * 2,
            0,
        );
        BoundStatement {
            bytes,
            session: self.session.digest(),
            key: *descriptor.signing_public_key(),
            purpose: if self.session.role == SignerRole::Follower {
                Purpose::RefundSpendAdaptor
            } else {
                Purpose::LockSpendAdaptor
            },
            checked_at: 100,
            deadline: 900,
        }
    }
    fn reserved(&self) -> BoundStatement {
        let statement = self.statement(&self.descriptor());
        assert!(matches!(
            drive(
                self,
                self.vault
                    .reserve(statement.purpose, &statement)
                    .expect("reserve")
            ),
            Ok(PublicResult::Reserved(_))
        ));
        statement
    }
    fn observe(&self) -> Result<Observation> {
        drive(
            self,
            open_observation(
                &FakeStore(Rc::clone(&self.backend)),
                &Zeroizing::new([4; 32]),
                &self.session,
            ),
        )
    }
    fn poisoned(&self) {
        assert!(matches!(
            self.vault.create(),
            Err(Failure::Poisoned | Failure::Revoked)
        ));
        assert!(!Vault::funding_ready());
    }
}
fn poll<F: Future>(future: Pin<&mut F>) -> Poll<F::Output> {
    future.poll(&mut Context::from_waker(Waker::noop()))
}
fn drive<F: Future>(h: &Harness, future: F) -> F::Output {
    let mut future = Box::pin(future);
    for _ in 0..512 {
        if let Poll::Ready(value) = poll(future.as_mut()) {
            return value;
        }
        assert!(
            h.backend.borrow_mut().advance(),
            "fixture stalled before terminal delivery"
        );
    }
    panic!("bounded scheduler exhausted")
}
fn until(h: &Harness, op: &mut Pin<Box<Op>>, kind: Kind, phase: Phase) {
    for _ in 0..256 {
        assert!(poll(op.as_mut()).is_pending(), "no early result");
        if h.backend
            .borrow()
            .jobs
            .iter()
            .any(|j| j.command.kind == kind && j.phase == phase)
        {
            return;
        }
        assert!(h.backend.borrow_mut().advance());
    }
    panic!("requested scheduler boundary missing")
}

pub(super) fn success() {
    for role in [SignerRole::Leader, SignerRole::Follower] {
        for direction in [Direction::LtcForWow, Direction::WowForLtc] {
            let h = Harness::new(role, direction);
            let statement = h.reserved();
            let out = drive(
                &h,
                h.vault
                    .begin(Request::Synthetic)
                    .expect("synthetic admission"),
            )
            .expect("synthetic success");
            let PublicResult::Synthetic(bytes) = out else {
                panic!("synthetic bytes required")
            };
            let observation = h.observe().expect("authenticated observation");
            assert_eq!(observation.operations[0].public_bytes, bytes);
            assert_eq!(
                observation.operations[0].state,
                OperationState::Materialized
            );
            assert!(!observation.funding_ready());
            assert!(!observation.session.funding_ready());
            assert!(observation.recovery_required());
            let states: Vec<_> = h
                .backend
                .borrow()
                .writes
                .iter()
                .map(|raw| {
                    decode(raw, &[4; 32], &h.session)
                        .expect("authenticated commit")
                        .entries
                        .first()
                        .map(|e| e.state)
                })
                .collect();
            let intent = states
                .iter()
                .position(|x| *x == Some(OperationState::EffectUnknown))
                .expect("durable intent");
            let materialized = states
                .iter()
                .position(|x| *x == Some(OperationState::Materialized))
                .expect("committed output");
            assert!(intent < materialized);
            assert!(h.backend.borrow().live_checks > 0);
            assert!(h.live.reads.get() > 0);
            assert_eq!(
                drive(
                    &h,
                    h.vault
                        .reserve(statement.purpose, &statement)
                        .expect("reserve call")
                )
                .unwrap_err(),
                Failure::Reserved
            );
            h.poisoned();
        }
    }
}
pub(super) fn unpolled() {
    let h = Harness::ordinary();
    let op = h.vault.create().expect("reserved synchronously");
    assert!(matches!(h.vault.create(), Err(Failure::Busy)));
    drop(op);
    assert_eq!(h.entropy.get(), 0);
    assert_eq!(h.live.reads.get(), 0);
    assert!(h.backend.borrow().trace.is_empty());
    assert!(!h.backend.borrow().revoked);
    let op = h.vault.create().expect("never-polled reservation restored");
    h.vault.revoke();
    drop(op);
    h.poisoned();
    assert_eq!(h.entropy.get(), 0);
    assert_eq!(h.live.reads.get(), 0);
    assert!(h.backend.borrow().jobs.is_empty());
}
fn target(h: &Harness, kind: u8) -> Op {
    match kind {
        0 => h.vault.create().expect("create"),
        1 => {
            let s = h.statement(&h.descriptor());
            h.vault.reserve(s.purpose, &s).expect("reserve")
        }
        _ => {
            h.reserved();
            h.vault.begin(Request::Synthetic).expect("synthetic")
        }
    }
}
pub(super) fn cancellations() {
    for kind in 0..3 {
        let baseline = Harness::ordinary();
        let op = target(&baseline, kind);
        let before = baseline.backend.borrow().trace.len();
        drive(&baseline, op).expect("baseline succeeds");
        let steps = baseline.backend.borrow().trace[before..]
            .iter()
            .filter(|(_, p)| *p != Phase::Queued)
            .count();
        for steps_before_drop in 0..=steps {
            let h = Harness::ordinary();
            let mut op = Box::pin(target(&h, kind));
            assert!(poll(op.as_mut()).is_pending());
            for step in 0..steps_before_drop {
                assert!(h.backend.borrow_mut().advance());
                if step + 1 < steps_before_drop {
                    assert!(poll(op.as_mut()).is_pending());
                }
            }
            drop(op);
            h.poisoned();
            let held = h.backend.borrow().fence;
            let mut cleanup = Box::pin(h.vault.quiesce_and_release());
            if h.backend.borrow().unterminal() {
                assert!(poll(cleanup.as_mut()).is_pending());
                assert_eq!(h.backend.borrow().fence, held);
            }
            while h.backend.borrow().unterminal() {
                assert!(h.backend.borrow_mut().advance());
            }
            assert!(matches!(poll(cleanup.as_mut()), Poll::Ready(Ok(()))));
            assert!(h.backend.borrow().fence.is_none());
            h.poisoned();
        }
    }
}
pub(super) fn revoke_final() {
    let h = Harness::ordinary();
    let mut op = Box::pin(h.vault.create().expect("create"));
    until(&h, &mut op, Kind::Readback, Phase::Terminal);
    assert!(h.backend.borrow_mut().advance()); // readback is complete, reply not polled
    h.vault.revoke();
    assert!(matches!(
        poll(op.as_mut()),
        Poll::Ready(Err(Failure::Revoked))
    ));
    h.poisoned();
    assert!(h.observe().is_ok());
    let h = Harness::ordinary();
    let mut op = Box::pin(h.vault.create().expect("create"));
    until(&h, &mut op, Kind::Readback, Phase::Terminal);
    assert!(h.backend.borrow_mut().advance());
    let authority = Rc::clone(&h.vault.0);
    // Trigger on the outward admission, after the readback continuation checked
    // its clock. A successful callback cannot override the revoked state.
    h.live.callback_after.set(h.live.reads.get() + 2);
    h.live.callback.replace(Some(Box::new(move || {
        authority.status.set(Status::Revoked);
    })));
    assert!(matches!(
        poll(op.as_mut()),
        Poll::Ready(Err(
            Failure::Revoked | Failure::Storage(StoreError::LeaseLost)
        ))
    ));
    h.poisoned();
}
pub(super) fn cleanup_cancellation() {
    let h = Harness::ordinary();
    let mut op = Box::pin(h.vault.create().expect("create"));
    until(&h, &mut op, Kind::Commit, Phase::Queued);
    let held = h.backend.borrow().fence;
    drop(op);
    let mut cleanup = Box::pin(h.vault.quiesce_and_release());
    assert!(poll(cleanup.as_mut()).is_pending());
    drop(cleanup);
    assert_eq!(h.backend.borrow().fence, held);
    assert!(h.backend.borrow_mut().advance()); // queued work can still commit
    assert!(!h.backend.borrow().writes.is_empty());
    assert_eq!(h.backend.borrow().fence, held);
    let mut cleanup = Box::pin(h.vault.quiesce_and_release());
    assert!(poll(cleanup.as_mut()).is_pending());
    assert!(h.backend.borrow_mut().advance()); // actual terminal callback
    assert!(matches!(poll(cleanup.as_mut()), Poll::Ready(Ok(()))));
    assert!(h.backend.borrow().fence.is_none());
    h.poisoned();
}
pub(super) fn ack_and_readback() {
    for fault in [
        Fault::OldOperationAck,
        Fault::WrongFenceAck,
        Fault::ForeignAck,
        Fault::WrongDigestAck,
        Fault::ForeignAcquire,
        Fault::OversizedReadback,
        Fault::TamperReadback,
        Fault::MissingReadback,
    ] {
        let h = Harness::ordinary();
        h.backend.borrow_mut().fault = fault;
        let error = drive(&h, h.vault.create().expect("create")).unwrap_err();
        assert!(matches!(
            error,
            Failure::Ack | Failure::Identity | Failure::Encoding | Failure::Readback
        ));
        h.poisoned();
        if fault == Fault::ForeignAcquire {
            assert_eq!(h.entropy.get(), 0);
            assert!(h.backend.borrow().writes.is_empty());
        }
    }
}
pub(super) fn uncertain() {
    for fault in [
        Fault::NotSubmitted,
        Fault::Abort,
        Fault::UnknownAfterCommit,
        Fault::WrongErrorOperation,
    ] {
        let h = Harness::ordinary();
        h.backend.borrow_mut().fault = fault;
        let error = drive(&h, h.vault.create().expect("create")).unwrap_err();
        h.poisoned();
        match fault {
            Fault::NotSubmitted => {
                assert!(matches!(
                    error,
                    Failure::Storage(StoreError::ConfirmedNotWritten(_, NotWritten::NotSubmitted))
                ));
                assert!(h.backend.borrow().writes.is_empty());
            }
            Fault::Abort => {
                assert!(matches!(
                    error,
                    Failure::Storage(StoreError::ConfirmedNotWritten(
                        _,
                        NotWritten::TerminalAbort
                    ))
                ));
                assert!(h.backend.borrow().writes.is_empty());
            }
            _ => {
                assert!(matches!(
                    error,
                    Failure::Storage(StoreError::OutcomeUnknown(_))
                ));
                assert!(!h.backend.borrow().writes.is_empty());
            }
        }
    }
    let h = Harness::ordinary();
    h.backend.borrow_mut().fault = Fault::LostReply;
    let mut op = Box::pin(h.vault.create().expect("create"));
    until(&h, &mut op, Kind::Commit, Phase::Delivered);
    assert!(poll(op.as_mut()).is_pending());
    drop(op);
    h.poisoned();
    assert!(h.observe().is_ok());
}
pub(super) fn atomic_fences() {
    for fault in [Fault::StaleFence, Fault::StaleRevision] {
        let h = Harness::ordinary();
        h.backend.borrow_mut().fault = fault;
        let error = drive(&h, h.vault.create().expect("create")).unwrap_err();
        assert!(matches!(
            error,
            Failure::Storage(StoreError::LeaseLost | StoreError::Conflict)
        ));
        assert!(h.backend.borrow().writes.is_empty());
        h.poisoned();
        drive(&h, h.vault.quiesce_and_release()).expect("cleanup");
        if fault == Fault::StaleFence {
            assert_eq!(h.backend.borrow().fence, Some([88; 32]));
        }
    }
    let h = Harness::ordinary();
    let mut op = Box::pin(h.vault.create().expect("create"));
    until(&h, &mut op, Kind::Acquire, Phase::Applied);
    drop(op);
    drive(&h, h.vault.quiesce_and_release()).expect("drain acquisition");
    // A fresh capability after supervised shutdown sees the orphaned namespace.
    // Reset only the fake process revocation, never its retained storage state.
    h.backend.borrow_mut().revoked = false;
    let fresh = Vault::new(
        FakeStore(Rc::clone(&h.backend)),
        Rc::clone(&h.live),
        h.session.clone(),
        1,
        Zeroizing::new([4; 32]),
        Rng::new(Rc::new(Cell::new(0))),
    );
    assert!(matches!(
        drive(&h, fresh.create().expect("fresh call")),
        Err(Failure::Storage(StoreError::Conflict))
    ));
    assert_eq!(h.entropy.get(), 0);
}
pub(super) fn fresh_context() {
    for kind in 0..3 {
        let baseline = Harness::ordinary();
        let op = target(&baseline, kind);
        let before = baseline.backend.borrow().trace.len();
        drive(&baseline, op).expect("baseline");
        let steps = baseline.backend.borrow().trace[before..]
            .iter()
            .filter(|(_, p)| *p != Phase::Queued)
            .count();
        for mutation in 0..4 {
            for after in 0..=steps {
                let h = Harness::ordinary();
                let mut op = Box::pin(target(&h, kind));
                assert!(poll(op.as_mut()).is_pending());
                for step in 0..after {
                    assert!(h.backend.borrow_mut().advance());
                    if step + 1 < after {
                        assert!(poll(op.as_mut()).is_pending());
                    }
                }
                let mut value = h.live.value.get();
                match mutation {
                    0 => value.now = 99,
                    1 => value.now = 1000,
                    2 => value.generation += 1,
                    _ => value.session = [99; 32],
                };
                h.live.value.set(value);
                let error = drive(&h, op).unwrap_err();
                assert!(matches!(error, Failure::Clock | Failure::Identity));
                h.poisoned();
            }
        }
    }
    let h = Harness::ordinary();
    h.reserved();
    let mut op = Box::pin(h.vault.begin(Request::Synthetic).expect("synthetic"));
    until(&h, &mut op, Kind::Commit, Phase::Applied);
    let mut value = h.live.value.get();
    value.now = 900;
    h.live.value.set(value);
    assert_eq!(drive(&h, op).unwrap_err(), Failure::Clock);
    h.poisoned();
    let observed = h.observe().expect("expired observation remains read only");
    assert_eq!(observed.operations[0].state, OperationState::EffectUnknown);
    assert!(!observed.funding_ready());
}
pub(super) fn ciphertext_binding() {
    let h = Harness::ordinary();
    let d = h.descriptor();
    let s = h.statement(&d);
    let original = h.backend.borrow().record.clone().expect("record");
    let mut modified = original.clone();
    modified[24] ^= 1;
    h.backend.borrow_mut().record = Some(modified);
    assert!(h.observe().is_err());
    assert!(matches!(
        drive(&h, h.vault.reserve(s.purpose, &s).expect("reserve call")),
        Err(Failure::Revision)
    ));
    h.poisoned();
    h.backend.borrow_mut().record = Some(original);
    assert!(h.observe().is_ok());
    h.poisoned(); // Authentic rollback cannot restore authority.
    assert!(NextRecord::new(vec![0; 39]).is_none());
    assert!(NextRecord::new(vec![0; checkpoint::MAX_CHECKPOINT_BYTES + 1]).is_none());
}

/// Fixed scenarios only, no caller-provided identity, scalar, bytes or storage.
pub(super) fn handle_drop() {
    let h = Harness::ordinary();
    let mut op = Box::pin(h.vault.create().expect("create"));
    assert!(poll(op.as_mut()).is_pending());
    let backend = Rc::clone(&h.backend);
    let entropy = Rc::clone(&h.entropy);
    drop(h);
    assert!(backend.borrow().revoked);
    // The outstanding acquisition belongs to the supervisor, not the handle.
    while backend.borrow_mut().advance() {}
    assert!(matches!(poll(op.as_mut()), Poll::Ready(Err(_))));
    assert_eq!(entropy.get(), 0);
    assert!(backend.borrow().writes.is_empty());
}

/// Fixed scenarios only, no caller-provided identity, scalar, bytes or storage.
pub fn run_synthetic_case(case: u32) -> bool {
    match case {
        1 => success(),
        2 => unpolled(),
        3 => cancellations(),
        4 => revoke_final(),
        5 => ack_and_readback(),
        6 => uncertain(),
        7 => atomic_fences(),
        8 => fresh_context(),
        9 => ciphertext_binding(),
        10 => cleanup_cancellation(),
        11 => handle_drop(),
        _ => return false,
    };
    true
}

#[cfg(feature = "basicswap-native-follower")]
pub(in crate::basicswap) mod follower;

#[cfg(any(
    all(
        test,
        feature = "basicswap-native-leader",
        feature = "basicswap-native-follower"
    ),
    feature = "basicswap-native-leader-fixtures"
))]
pub(in crate::basicswap) mod leader;

#[cfg(any(
    feature = "basicswap-native-refund-fixtures",
    all(
        test,
        feature = "basicswap-native-refund",
        feature = "basicswap-native-leader"
    )
))]
pub(in crate::basicswap) mod refund;

#[cfg(any(
    feature = "basicswap-native-leader-recovery-fixtures",
    all(test, feature = "basicswap-native-leader-recovery")
))]
pub(crate) mod leader_recovery;

#[cfg(any(
    all(test, feature = "basicswap-native-lock-spend"),
    feature = "basicswap-native-lock-spend-fixtures"
))]
pub(crate) mod leader_lock_spend;

#[cfg(any(all(test, feature = "basicswap-owned-messaging"), feature = "browser-owned-messaging-fixtures"))]
#[path = "owned_messaging_fixture.rs"]
pub(super) mod owned_messaging;

#[cfg(any(all(test, feature = "basicswap-owned-leader-preparation"), feature = "browser-owned-leader-preparation-fixtures"))]
#[path = "owned_leader_preparation_fixture.rs"]
pub(super) mod owned_leader_preparation;

#[cfg(all(test,feature = "basicswap-owned-follower"))]
#[path = "owned_follower_fixture.rs"]
mod owned_follower;

#[cfg(test)]
mod successor_tests {
    use super::*;
    fn initial() -> (Harness, FakeStore, LeaseGrant, Vec<u8>) {
        let h = Harness::ordinary();
        let store = FakeStore(Rc::clone(&h.backend));
        let grant = drive(&h, store.acquire_create(Namespace([9; 32]), OperationId(1))).unwrap();
        let record = vec![6; 64];
        let ack = drive(&h, store.compare_replace(&grant, OperationId(2), None,
            NextRecord::new(record.clone()).unwrap())).unwrap();
        assert!(ack.matches(&grant, OperationId(2), hash(&record)));
        store.revoke(); drive(&h, store.quiesce_and_release()).unwrap();
        (h, store, grant, record)
    }
    #[test]
    fn successor_exact_pair_and_current_fence_ack() {
        let (h, store, old, record) = initial();
        let candidate = drive(&h, store.begin_successor(old.namespace(), OperationId(3))).unwrap();
        assert_eq!(candidate.ciphertext(), record); assert!(candidate.predecessor_released());
        assert_eq!(h.backend.borrow().successor_tokens, 0);
        let grant = drive(&h, store.acquire_successor(candidate, OperationId(4))).unwrap();
        assert_ne!(grant.fence(), old.fence()); assert_eq!(h.backend.borrow().record.as_ref(), Some(&record));
        assert!(matches!(store.check_live(&old), Err(StoreError::LeaseLost)));
        let next = vec![8; 64];
        let ack = drive(&h, store.compare_replace(&grant, OperationId(5), Some(hash(&record)),
            NextRecord::new(next.clone()).unwrap())).unwrap();
        assert!(ack.matches(&grant, OperationId(5), hash(&next)), "successor CAS ACK must bind the actual new fence");
        assert!(!ack.matches(&old, OperationId(5), hash(&next)));
        store.revoke(); drive(&h, store.quiesce_and_release()).unwrap();
    }
    #[test]
    fn fresh_adapter_replays_only_the_current_known_record() {
        let (mut h, store, old, record) = initial();
        let candidate = drive(&h, store.begin_successor(old.namespace(), OperationId(3))).unwrap();
        assert!(h.backend.borrow_mut().restart_after_known_release().is_err(), "candidate is not retired ownership");
        let first = drive(&h, store.acquire_successor(candidate, OperationId(4))).unwrap();
        assert!(h.backend.borrow_mut().restart_after_known_release().is_err(), "current writer still owns its fence");
        let started = vec![23; 64];
        let ack = drive(&h, store.compare_replace(&first, OperationId(5), Some(hash(&record)), NextRecord::new(started.clone()).unwrap())).unwrap();
        assert!(ack.matches(&first, OperationId(5), hash(&started)));
        store.revoke(); drive(&h, store.quiesce_and_release()).unwrap();
        let predecessor = Rc::clone(&h.backend);
        let next = predecessor.borrow_mut().restart_after_known_release().unwrap();
        assert!(predecessor.borrow_mut().restart_after_known_release().is_err(), "one old adapter cannot fork two fresh contexts");
        h.backend = Rc::new(RefCell::new(next));
        let fresh = FakeStore(Rc::clone(&h.backend));
        assert!(drive(&h, store.begin_successor(old.namespace(), OperationId(6))).is_err(), "original adapter stays spent");
        let candidate = drive(&h, fresh.begin_successor(old.namespace(), OperationId(7))).unwrap();
        assert_eq!(candidate.ciphertext(), started);
        assert_eq!(candidate.predecessor_fence(), first.fence());
        assert_eq!(h.backend.borrow().successor_tokens, 1);
        let second = drive(&h, fresh.acquire_successor(candidate, OperationId(8))).unwrap();
        assert_ne!(first.fence(), second.fence());
        assert_eq!(h.backend.borrow().record.as_ref(), Some(&started));
        assert!(store.check_live(&first).is_err());
        assert!(fresh.check_live(&first).is_err());
        let signed = vec![24; 64];
        let ack = drive(&h, fresh.compare_replace(&second, OperationId(9), Some(hash(&started)), NextRecord::new(signed.clone()).unwrap())).unwrap();
        assert!(ack.matches(&second, OperationId(9), hash(&signed)));
        fresh.revoke(); drive(&h, fresh.quiesce_and_release()).unwrap();
        let third = h.backend.borrow_mut().restart_after_known_release().unwrap();
        assert_eq!(third.record.as_ref(), Some(&signed));
        assert_eq!(third.released_fence, Some(second.fence()));
    }
    #[test]
    fn fresh_adapter_does_not_adopt_unknown_successor_or_commit() {
        for during_acquire in [true, false] {
            let (h, store, old, record) = initial();
            let candidate = drive(&h, store.begin_successor(old.namespace(), OperationId(3))).unwrap();
            if during_acquire {
                h.backend.borrow_mut().fault = Fault::UnknownAfterCommit;
                assert!(matches!(drive(&h, store.acquire_successor(candidate, OperationId(4))), Err(StoreError::OutcomeUnknown(_))));
            } else {
                let grant = drive(&h, store.acquire_successor(candidate, OperationId(4))).unwrap();
                h.backend.borrow_mut().fault = Fault::UnknownAfterCommit;
                assert!(matches!(drive(&h, store.compare_replace(&grant, OperationId(5), Some(hash(&record)), NextRecord::new(vec![25; 64]).unwrap())), Err(StoreError::OutcomeUnknown(_))));
            }
            h.backend.borrow_mut().fault = Fault::None;
            store.revoke(); drive(&h, store.quiesce_and_release()).unwrap();
            assert!(h.backend.borrow_mut().restart_after_known_release().is_err());
            assert_eq!(h.backend.borrow().successor_tokens, 1);
        }
    }
    #[test]
    fn successor_changed_pair_refuses_without_token() {
        for change_record in [false, true] {
            let (h, store, old, _) = initial();
            let candidate = drive(&h, store.begin_successor(old.namespace(), OperationId(3))).unwrap();
            if change_record { h.backend.borrow_mut().record = Some(vec![19; 64]); }
            else { h.backend.borrow_mut().released_fence = Some([11; 32]); }
            assert!(drive(&h, store.acquire_successor(candidate, OperationId(4))).is_err());
            assert_eq!(h.backend.borrow().successor_tokens, 0);
            assert!(drive(&h, store.begin_successor(old.namespace(), OperationId(5))).is_err());
            store.revoke(); drive(&h, store.quiesce_and_release()).unwrap();
        }
    }
    #[test]
    fn successor_unknown_and_bad_readback_never_rearm() {
        for fault in [Fault::UnknownAfterCommit, Fault::TamperReadback] {
            let (h, store, old, record) = initial();
            let candidate = drive(&h, store.begin_successor(old.namespace(), OperationId(3))).unwrap();
            h.backend.borrow_mut().fault = fault;
            assert!(matches!(drive(&h, store.acquire_successor(candidate, OperationId(4))), Err(StoreError::OutcomeUnknown(_))));
            assert_eq!(h.backend.borrow().successor_tokens, 1);
            assert_eq!(h.backend.borrow().record.as_ref(), Some(&record));
            h.backend.borrow_mut().fault = Fault::None;
            assert!(drive(&h, store.begin_successor(old.namespace(), OperationId(5))).is_err());
            assert_eq!(h.backend.borrow().successor_tokens, 1);
            store.revoke(); drive(&h, store.quiesce_and_release()).unwrap();
            assert!(h.backend.borrow_mut().restart_after_known_release().is_err());
        }
    }
    #[test]
    fn successor_dropped_reply_retains_terminal_obligation() {
        let (h, store, old, record) = initial();
        let candidate = drive(&h, store.begin_successor(old.namespace(), OperationId(3))).unwrap();
        h.backend.borrow_mut().fault = Fault::LostReply;
        let mut pending = Box::pin(store.acquire_successor(candidate, OperationId(4)));
        assert!(poll(pending.as_mut()).is_pending());
        h.backend.borrow_mut().advance();
        assert!(poll(pending.as_mut()).is_pending());
        assert_eq!(h.backend.borrow().successor_tokens, 1);
        let mut cleanup = Box::pin(store.quiesce_and_release());
        assert!(poll(cleanup.as_mut()).is_pending(), "an applied effect is not terminal");
        h.backend.borrow_mut().advance();
        assert!(poll(cleanup.as_mut()).is_ready());
        assert!(poll(pending.as_mut()).is_pending());drop(pending);drop(cleanup);
        assert_eq!(h.backend.borrow().record.as_ref(), Some(&record));
        assert_eq!(h.backend.borrow().successor_tokens, 1);
        assert!(h.backend.borrow().own_fence.is_none());
        assert!(h.backend.borrow_mut().restart_after_known_release().is_err());
    }
}

#[cfg(all(test, feature = "basicswap-owned-reverse"))]
mod reverse;
