//! Disposable memory store tests prove ordering/contracts, not disk durability.
use crate::basicswap::tests::random_secret;
use super::*;
use rand_core::OsRng;
use std::sync::{Arc, Mutex};
#[derive(Default)]
struct Backend {
    bytes: Option<Vec<u8>>,
    owner: u64,
    writes: usize,
    mode: u8,
    events: Vec<&'static str>,
    race: Option<Arc<std::sync::Barrier>>,
}
#[derive(Clone)]
struct Store(Arc<Mutex<Backend>>);
struct Lease(Store, u64);
impl StoreAdapter for Store {
    fn load(&mut self) -> std::result::Result<Option<Vec<u8>>, StoreFailure> {
        let mut b = self.0.lock().unwrap();
        b.events.push("load");
        if b.mode == 9 && b.writes > 0 {
            b.owner += 1;
        }
        if b.mode == 5 {
            return Err(StoreFailure::Unavailable);
        }
        Ok(b.bytes.clone())
    }
    fn compare_replace(
        &mut self,
        writer: [u8; 32],
        expected: Option<[u8; 32]>,
        next: &[u8],
    ) -> std::result::Result<(), StoreFailure> {
        let race = self.0.lock().unwrap().race.clone();
        if let Some(barrier) = race {
            barrier.wait();
        }
        let mut b = self.0.lock().unwrap();
        b.events.push("cas");
        if b.mode == 7 {
            b.owner += 1;
        }
        if writer != [u8::try_from(b.owner).unwrap(); 32]
            || b.mode == 1
            || b.bytes.as_deref().map(hash) != expected
        {
            return Err(StoreFailure::Conflict);
        }
        b.bytes = Some(next.to_vec());
        b.writes += 1;
        match b.mode {
            2 => Err(StoreFailure::Ambiguous),
            3 => {
                b.bytes.as_mut().unwrap()[25] ^= 1;
                Ok(())
            }
            4 => {
                b.owner += 1;
                Ok(())
            }
            _ => Ok(()),
        }
    }
}
impl WriterLease for Lease {
    fn token(&self) -> [u8; 32] {
        [u8::try_from(self.1).unwrap(); 32]
    }
    fn check(&mut self) -> std::result::Result<(), StoreFailure> {
        let mut b = self.0 .0.lock().unwrap();
        b.events.push("lease");
        if b.owner != self.1 {
            Err(StoreFailure::Conflict)
        } else {
            Ok(())
        }
    }
    fn release(&mut self) -> std::result::Result<(), StoreFailure> {
        self.check()?;
        let mut b = self.0 .0.lock().unwrap();
        if b.mode == 6 {
            return Err(StoreFailure::Ambiguous);
        }
        b.owner = 0;
        Ok(())
    }
}
fn store() -> Store {
    Store(Arc::new(Mutex::new(Backend {
        owner: 1,
        ..Default::default()
    })))
}
fn protector() -> Protector {
    Protector::new(Zeroizing::new([91; 32]))
}
fn session(role: SignerRole, direction: Direction) -> ImmutableSession {
    let a = SigningKey::from_bytes(&random_secret().to_bytes()).unwrap();
    let b = SigningKey::from_bytes(&random_secret().to_bytes()).unwrap();
    ImmutableSession::new(
        [1; 32],
        [2; 32],
        Network::Mainnet,
        direction,
        role,
        [3; 28],
        a.verifying_key()
            .to_sec1_point(true)
            .as_bytes()
            .try_into()
            .unwrap(),
        b.verifying_key()
            .to_sec1_point(true)
            .as_bytes()
            .try_into()
            .unwrap(),
        a.verifying_key().to_sec1_point(true).as_bytes()[1..]
            .try_into()
            .unwrap(),
        b.verifying_key().to_sec1_point(true).as_bytes()[1..]
            .try_into()
            .unwrap(),
        1000,
    )
    .unwrap()
}
fn vault(s: Store, session: ImmutableSession) -> ProtocolVault<Store, Lease> {
    ProtocolVault::create(
        s.clone(),
        Lease(s, 1),
        protector(),
        session,
        &mut OsRng,
        100,
    )
    .unwrap()
}
fn synthetic(v: &ProtocolVault<Store, Lease>) -> BoundStatement {
    // Inert DTO solely for storage fault injection. Actual statement provenance is
    // tested separately with authenticated envelopes and verified public DLEAG.
    let mut bytes = b"Smirk/BasicSwap/v7/ltc-wow-mainnet/stock196/statement/v2\0".to_vec();
    bytes.extend_from_slice(&7u32.to_be_bytes());
    bytes.resize(
        bytes.len() + 3 + 32 + 28 * 3 + 33 * 4 + 32 * 2 + 8 + 32 * 2,
        0,
    );
    BoundStatement {
        bytes,
        session: v.descriptor.session.digest(),
        key: v.descriptor.signing_public_key,
        purpose: match v.descriptor.session.role {
            SignerRole::Follower => Purpose::RefundSpendAdaptor,
            SignerRole::Leader => Purpose::LockSpendAdaptor,
        },
        deadline: 900,
        checked_at: 100,
    }
}
#[test]
fn create_reads_committed_authenticated_ciphertext_before_descriptor() {
    let s = store();
    let ctx = session(SignerRole::Follower, Direction::LtcForWow);
    let v = vault(s.clone(), ctx.clone());
    let b = s.0.lock().unwrap();
    assert_eq!(b.writes, 1);
    let commit = b.events.iter().position(|e| *e == "cas").unwrap();
    assert!(b.events[commit + 1..].contains(&"load"));
    assert!(!b
        .bytes
        .as_ref()
        .unwrap()
        .windows(32)
        .any(|w| w == v.state.secret.as_slice()));
    drop(b);
    let public = v.descriptor().unwrap();
    assert!(!public.funding_ready());
    let observed =
        ProtocolVault::<Store, Lease>::open_observation(&mut s.clone(), &protector(), &ctx)
            .unwrap();
    assert_eq!(public, observed.session);
    assert!(observed.recovery_required());
    assert!(!observed.funding_ready());
}
#[test]
fn failed_or_ambiguous_create_never_releases_descriptor() {
    for mode in [1, 2, 3, 4, 5, 9] {
        let s = store();
        s.0.lock().unwrap().mode = mode;
        assert!(ProtocolVault::create(
            s.clone(),
            Lease(s, 1),
            protector(),
            session(SignerRole::Leader, Direction::WowForLtc),
            &mut OsRng,
            100
        )
        .is_err());
    }
}
#[test]
fn missing_unreadable_tampered_wrong_scope_key_and_version_refuse() {
    let s = store();
    let ctx = session(SignerRole::Follower, Direction::LtcForWow);
    assert_eq!(
        ProtocolVault::<Store, Lease>::open_observation(&mut s.clone(), &protector(), &ctx)
            .unwrap_err()
            .0,
        "vault checkpoint missing"
    );
    let mut v = vault(s.clone(), ctx.clone());
    let raw = s.0.lock().unwrap().bytes.clone().unwrap();
    for n in 0..4 {
        let mut wrong = ctx.clone();
        match n {
            0 => wrong.wallet_scope[0] ^= 1,
            1 => wrong.scope[0] ^= 1,
            2 => wrong.role = SignerRole::Leader,
            _ => wrong.direction = Direction::WowForLtc,
        };
        assert!(ProtocolVault::<Store, Lease>::open_observation(
            &mut s.clone(),
            &protector(),
            &wrong
        )
        .is_err());
    }
    assert!(ProtocolVault::<Store, Lease>::open_observation(
        &mut s.clone(),
        &Protector::new(Zeroizing::new([90; 32])),
        &ctx
    )
    .is_err());
    s.0.lock().unwrap().mode = 5;
    assert!(
        ProtocolVault::<Store, Lease>::open_observation(&mut s.clone(), &protector(), &ctx)
            .is_err()
    );
    s.0.lock().unwrap().mode = 0;
    s.0.lock().unwrap().bytes.as_mut().unwrap()[24] ^= 1;
    assert!(
        ProtocolVault::<Store, Lease>::open_observation(&mut s.clone(), &protector(), &ctx)
            .is_err()
    );
    v.state.version = 2;
    s.0.lock().unwrap().bytes =
        Some(checkpoint::encode(&v.state, &v.protector.0, &aad(&ctx), &mut OsRng).unwrap());
    assert_eq!(
        ProtocolVault::<Store, Lease>::open_observation(&mut s.clone(), &protector(), &ctx)
            .unwrap_err()
            .0,
        "vault checkpoint version unsupported"
    );
    s.0.lock().unwrap().bytes = Some(raw);
    assert!(
        ProtocolVault::<Store, Lease>::open_observation(&mut s.clone(), &protector(), &ctx).is_ok()
    );
}
#[test]
fn second_writer_and_stale_cas_cannot_replace_first_key() {
    let s = store();
    let ctx = session(SignerRole::Leader, Direction::LtcForWow);
    let mut v = vault(s.clone(), ctx.clone());
    assert!(ProtocolVault::create(
        s.clone(),
        Lease(s.clone(), 2),
        protector(),
        ctx.clone(),
        &mut OsRng,
        100
    )
    .is_err());
    assert!(ProtocolVault::create(
        s.clone(),
        Lease(s.clone(), 1),
        protector(),
        ctx,
        &mut OsRng,
        100
    )
    .is_err());
    let st = synthetic(&v);
    s.0.lock().unwrap().mode = 1;
    assert!(v
        .reserve_operation(st.purpose(), &st, &mut OsRng, 101)
        .is_err());
    assert!(v.descriptor().is_err());
    assert_eq!(s.0.lock().unwrap().writes, 1);
}
#[test]
fn reservation_precedes_synthetic_computation_and_bytes_precede_exposure() {
    for role in [SignerRole::Leader, SignerRole::Follower] {
        for direction in [Direction::LtcForWow, Direction::WowForLtc] {
            let s = store();
            let ctx = session(role, direction);
            let mut v = vault(s.clone(), ctx.clone());
            let key = v.descriptor().unwrap().signing_public_key;
            let st = synthetic(&v);
            let r = v
                .reserve_operation(st.purpose(), &st, &mut OsRng, 101)
                .unwrap();
            assert_eq!(r.snapshot().state, OperationState::Reserved);
            let bytes = r
                .materialize(
                    || {
                        let o = ProtocolVault::<Store, Lease>::open_observation(
                            &mut s.clone(),
                            &protector(),
                            &ctx,
                        )
                        .unwrap();
                        assert_eq!(o.operations[0].state, OperationState::EffectUnknown);
                        b"synthetic public bytes, not a signature".to_vec()
                    },
                    &mut OsRng,
                )
                .unwrap();
            let o =
                ProtocolVault::<Store, Lease>::open_observation(&mut s.clone(), &protector(), &ctx)
                    .unwrap();
            assert_eq!(o.operations[0].public_bytes, bytes);
            assert_eq!(o.operations[0].state, OperationState::Materialized);
            assert_eq!(key, *o.session.signing_public_key());
            assert!(!o.funding_ready());
            assert!(v
                .reserve_operation(st.purpose(), &st, &mut OsRng, 102)
                .is_err());
        }
    }
}
#[test]
fn cancellation_and_interrupted_effect_poison_handle_and_preserve_intent() {
    let s = store();
    let ctx = session(SignerRole::Follower, Direction::LtcForWow);
    let mut v = vault(s.clone(), ctx.clone());
    let st = synthetic(&v);
    drop(
        v.reserve_operation(st.purpose(), &st, &mut OsRng, 101)
            .unwrap(),
    );
    assert!(v.descriptor().is_err());
    assert_eq!(
        ProtocolVault::<Store, Lease>::open_observation(&mut s.clone(), &protector(), &ctx)
            .unwrap()
            .operations[0]
            .state,
        OperationState::Reserved
    );
    let s = store();
    let mut v = vault(s.clone(), ctx.clone());
    let st = synthetic(&v);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let r = v
            .reserve_operation(st.purpose(), &st, &mut OsRng, 101)
            .unwrap();
        let _ = r.materialize(|| panic!("synthetic cancellation"), &mut OsRng);
    }));
    assert!(result.is_err());
    assert!(v.descriptor().is_err());
    assert_eq!(
        ProtocolVault::<Store, Lease>::open_observation(&mut s.clone(), &protector(), &ctx)
            .unwrap()
            .operations[0]
            .state,
        OperationState::EffectUnknown
    );
}
#[test]
fn ambiguous_commit_and_lost_lease_poison_without_returning_effect() {
    for mode in [2, 3, 4] {
        let s = store();
        let mut v = vault(s.clone(), session(SignerRole::Leader, Direction::LtcForWow));
        let st = synthetic(&v);
        s.0.lock().unwrap().mode = mode;
        assert!(v
            .reserve_operation(st.purpose(), &st, &mut OsRng, 101)
            .is_err());
        assert!(v.descriptor().is_err());
    }
    let s = store();
    let mut v = vault(s.clone(), session(SignerRole::Leader, Direction::LtcForWow));
    let st = synthetic(&v);
    let r = v
        .reserve_operation(st.purpose(), &st, &mut OsRng, 101)
        .unwrap();
    assert!(r
        .materialize(
            || {
                s.0.lock().unwrap().mode = 2;
                b"inert effect".to_vec()
            },
            &mut OsRng
        )
        .is_err());
    assert!(v.descriptor().is_err());
}
#[test]
fn same_slot_different_statement_refuses_and_lease_failure_is_not_success() {
    let s = store();
    let mut v = vault(
        s.clone(),
        session(SignerRole::Follower, Direction::LtcForWow),
    );
    let st = synthetic(&v);
    v.reserve_operation(st.purpose(), &st, &mut OsRng, 101)
        .unwrap()
        .materialize(|| b"public".to_vec(), &mut OsRng)
        .unwrap();
    let mut altered = st.clone();
    altered.bytes[100] ^= 1;
    assert!(v
        .reserve_operation(st.purpose(), &altered, &mut OsRng, 102)
        .is_err());
    s.0.lock().unwrap().mode = 6;
    assert!(v.cancel().is_err());
}
#[test]
fn valid_old_backup_and_cloned_store_are_observation_only_not_funding_ready() {
    let s = store();
    let ctx = session(SignerRole::Leader, Direction::WowForLtc);
    let mut v = vault(s.clone(), ctx.clone());
    let old = s.0.lock().unwrap().bytes.clone();
    let st = synthetic(&v);
    drop(
        v.reserve_operation(st.purpose(), &st, &mut OsRng, 101)
            .unwrap(),
    );
    s.0.lock().unwrap().bytes = old.clone();
    let clone = store();
    clone.0.lock().unwrap().bytes = old;
    for mut s in [s, clone] {
        let a =
            ProtocolVault::<Store, Lease>::open_observation(&mut s, &protector(), &ctx).unwrap();
        let b =
            ProtocolVault::<Store, Lease>::open_observation(&mut s, &protector(), &ctx).unwrap();
        assert_eq!(a, b);
        assert!(!a.funding_ready());
        assert!(a.recovery_required());
    }
}

#[test]
fn lease_revoked_between_guard_and_cas_cannot_commit() {
    let s = store();
    let mut v = vault(
        s.clone(),
        session(SignerRole::Follower, Direction::LtcForWow),
    );
    let st = synthetic(&v);
    s.0.lock().unwrap().mode = 7;
    assert!(v
        .reserve_operation(st.purpose(), &st, &mut OsRng, 101)
        .is_err());
    assert_eq!(s.0.lock().unwrap().writes, 1);
    assert!(v.descriptor().is_err());
}

#[test]
fn two_creates_racing_one_revision_expose_only_the_committed_key() {
    let s = store();
    s.0.lock().unwrap().race = Some(Arc::new(std::sync::Barrier::new(2)));
    let ctx = session(SignerRole::Leader, Direction::LtcForWow);
    // Deliberately duplicate a test lease to exercise CAS independently of the
    // platform lease acquisition contract. This is not a real lease adapter.
    let handles: Vec<_> = (0..2)
        .map(|_| {
            let s = s.clone();
            let ctx = ctx.clone();
            std::thread::spawn(move || {
                ProtocolVault::create(s.clone(), Lease(s, 1), protector(), ctx, &mut OsRng, 100)
                    .map(|v| v.descriptor().unwrap())
            })
        })
        .collect();
    let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(s.0.lock().unwrap().writes, 1);
    let observed =
        ProtocolVault::<Store, Lease>::open_observation(&mut s.clone(), &protector(), &ctx)
            .unwrap();
    assert_eq!(
        &observed.session,
        results.iter().find_map(|r| r.as_ref().ok()).unwrap()
    );
}
#[test]
fn entropy_exhaustion_and_foreign_checkpoint_domain_refuse_without_authority() {
    struct ZeroRng;
    impl rand_core::RngCore for ZeroRng {
        fn next_u32(&mut self) -> u32 {
            0
        }
        fn next_u64(&mut self) -> u64 {
            0
        }
        fn fill_bytes(&mut self, out: &mut [u8]) {
            out.fill(0)
        }
        fn try_fill_bytes(
            &mut self,
            out: &mut [u8],
        ) -> std::result::Result<(), rand_core::Error> {
            self.fill_bytes(out);
            Ok(())
        }
    }
    impl rand_core::CryptoRng for ZeroRng {}
    let s = store();
    let ctx = session(SignerRole::Follower, Direction::LtcForWow);
    assert!(ProtocolVault::create(
        s.clone(),
        Lease(s.clone(), 1),
        protector(),
        ctx.clone(),
        &mut ZeroRng,
        100
    )
    .is_err());
    assert!(s.0.lock().unwrap().bytes.is_none());
    let v = vault(s.clone(), ctx.clone());
    for domain in [
        b"testnet".as_slice(),
        b"smirk-basicswap-effect-journal-v1\0",
    ] {
        s.0.lock().unwrap().bytes =
            Some(checkpoint::encode(&v.state, &v.protector.0, domain, &mut OsRng).unwrap());
        assert!(ProtocolVault::<Store, Lease>::open_observation(
            &mut s.clone(),
            &protector(),
            &ctx
        )
        .is_err());
    }
}
