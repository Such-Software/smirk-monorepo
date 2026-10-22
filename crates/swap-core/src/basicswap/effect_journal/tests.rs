use super::*;
use k256::elliptic_curve::rand_core::{CryptoRng, Error as RngError, OsRng, RngCore};
use std::{cell::RefCell, rc::Rc};

#[derive(Clone, Default)]
struct MemoryStore(Rc<RefCell<Memory>>);
#[derive(Default)]
struct Memory {
    bytes: Option<Vec<u8>>,
    read_error: bool,
    fail_before: bool,
    fail_after: bool,
    suspend_before: bool,
    suspend_after: bool,
    writes: usize,
}
impl CheckpointStore for MemoryStore {
    async fn load(&mut self) -> Result<Option<Vec<u8>>> {
        let memory = self.0.borrow();
        if memory.read_error {
            return Err(Error("injected checkpoint read error"));
        }
        Ok(memory.bytes.clone())
    }
    async fn replace(&mut self, expected: Option<[u8; 32]>, bytes: &[u8]) -> Result<()> {
        if self.0.borrow().suspend_before {
            std::future::pending::<()>().await;
        }
        let suspend_after = {
            let mut memory = self.0.borrow_mut();
            if memory.fail_before {
                return Err(Error("injected failure before commit"));
            }
            if memory.bytes.as_ref().map(|b| hash(&[b])) != expected {
                return Err(Error("injected stale writer"));
            }
            memory.bytes = Some(bytes.to_vec());
            memory.writes += 1;
            if memory.fail_after {
                return Err(Error("injected failure after commit"));
            }
            memory.suspend_after
        };
        if suspend_after {
            std::future::pending::<()>().await;
        }
        Ok(())
    }
}
struct Fixture {
    key: Zeroizing<[u8; 32]>,
    context: ExpectedContext,
    store: MemoryStore,
}
impl Fixture {
    fn new() -> Self {
        let mut key = Zeroizing::new([0; 32]);
        let mut scope = [0; 32];
        let mut record = [0; 32];
        OsRng.fill_bytes(key.as_mut());
        OsRng.fill_bytes(&mut scope);
        OsRng.fill_bytes(&mut record);
        Self {
            key,
            context: expected_context(scope, record, b"public dummy negotiation transcript")
                .unwrap(),
            store: MemoryStore::default(),
        }
    }
    async fn create(&self) -> EffectJournal<MemoryStore> {
        EffectJournal::create(
            self.store.clone(),
            self.key.clone(),
            self.context.scope,
            self.context.record_id,
            b"public dummy negotiation transcript",
            &mut OsRng,
        )
        .await
        .unwrap()
    }
    async fn open(&self) -> EffectJournal<MemoryStore> {
        EffectJournal::open_recovery(self.store.clone(), self.key.clone(), self.context)
            .await
            .unwrap()
    }
    fn replace_state(&self, state: &serde_json::Value) {
        self.store.0.borrow_mut().bytes = Some(
            checkpoint::encode(
                state,
                &self.key,
                &associated_data(&self.context),
                &mut OsRng,
            )
            .unwrap(),
        );
    }
    fn state(&self) -> serde_json::Value {
        checkpoint::decode(
            self.store.0.borrow().bytes.as_ref().unwrap(),
            &self.key,
            &associated_data(&self.context),
        )
        .ok()
        .unwrap()
    }
}
fn poisoned(journal: &EffectJournal<MemoryStore>) {
    assert!(journal.mode().is_err());
    assert!(journal.context().is_err());
    assert!(journal.snapshot().is_err());
}

#[test]
fn immutable_intent_and_report_survive_only_as_recovery_metadata() {
    futures::executor::block_on(async {
        let f = Fixture::new();
        let mut journal = f.create().await;
        assert!(journal.mode().unwrap() == Mode::Authoring);
        let slot = [1; 32];
        let id = journal
            .record_intent(
                slot,
                EffectKind::Transaction,
                b"public dummy prepared bytes",
                &mut OsRng,
            )
            .await
            .unwrap();
        let writes = f.store.0.borrow().writes;
        assert!(
            journal
                .record_intent(
                    slot,
                    EffectKind::Transaction,
                    b"public dummy prepared bytes",
                    &mut OsRng
                )
                .await
                .unwrap()
                == id
        );
        assert!(f.store.0.borrow().writes > writes);
        let previous = f.store.0.borrow().bytes.clone();
        assert!(journal
            .record_intent(
                slot,
                EffectKind::PeerMessage,
                b"public dummy prepared bytes",
                &mut OsRng
            )
            .await
            .is_err());
        assert!(journal
            .record_intent(
                slot,
                EffectKind::Transaction,
                b"different bytes",
                &mut OsRng
            )
            .await
            .is_err());
        assert!(f.store.0.borrow().bytes == previous);
        assert!(journal
            .acknowledge(slot, [0; 32], b"public report", &mut OsRng)
            .await
            .is_err());
        assert!(journal
            .acknowledge([9; 32], id, b"public report", &mut OsRng)
            .await
            .is_err());
        journal
            .acknowledge(slot, id, b"public report", &mut OsRng)
            .await
            .unwrap();
        let snapshot = journal.snapshot().unwrap();
        let mut recovery = f.open().await;
        assert!(recovery.mode().unwrap() == Mode::RecoveryOnly);
        assert!(recovery
            .record_intent(
                [2; 32],
                EffectKind::PeerMessage,
                b"never authored",
                &mut OsRng
            )
            .await
            .is_err());
        assert!(recovery
            .record_intent(
                slot,
                EffectKind::Transaction,
                b"public dummy prepared bytes",
                &mut OsRng
            )
            .await
            .is_err());
        let writes = f.store.0.borrow().writes;
        recovery
            .acknowledge(slot, id, b"public report", &mut OsRng)
            .await
            .unwrap();
        assert!(f.store.0.borrow().writes > writes);
        let before = f.store.0.borrow().bytes.clone();
        assert!(recovery
            .acknowledge(slot, id, b"different report", &mut OsRng)
            .await
            .is_err());
        assert!(f.store.0.borrow().bytes == before);
        assert!(recovery.mode().unwrap() == Mode::RecoveryOnly);
        let effect = recovery.snapshot().unwrap().effects.remove(0);
        assert!(effect.bytes.as_slice() == b"public dummy prepared bytes");
        assert!(effect.reported_receipt.unwrap().as_slice() == b"public report");
        assert!(snapshot.effects[0].bytes.as_slice() == b"public dummy prepared bytes");
    });
}

#[test]
fn authentic_older_checkpoints_never_restore_authoring() {
    futures::executor::block_on(async {
        let f = Fixture::new();
        let mut journal = f.create().await;
        let initial = f.store.0.borrow().bytes.clone();
        journal
            .record_intent(
                [1; 32],
                EffectKind::PeerMessage,
                b"public message",
                &mut OsRng,
            )
            .await
            .unwrap();
        f.store.0.borrow_mut().bytes = initial;
        let mut restored = f.open().await;
        assert!(restored.snapshot().unwrap().effects.is_empty());
        assert!(restored.mode().unwrap() == Mode::RecoveryOnly);
        assert!(restored
            .record_intent([2; 32], EffectKind::PeerMessage, b"new message", &mut OsRng)
            .await
            .is_err());
    });
}

#[test]
fn compare_and_replace_is_required_even_for_identical_intents_and_reports() {
    futures::executor::block_on(async {
        let f = Fixture::new();
        let mut author = f.create().await;
        let id = author
            .record_intent([1; 32], EffectKind::PeerMessage, b"message", &mut OsRng)
            .await
            .unwrap();
        let mut recovery = f.open().await;
        recovery
            .acknowledge([1; 32], id, b"report", &mut OsRng)
            .await
            .unwrap();
        assert!(author
            .record_intent([1; 32], EffectKind::PeerMessage, b"message", &mut OsRng)
            .await
            .is_err());
        poisoned(&author);
        let mut stale = f.open().await;
        recovery
            .acknowledge([1; 32], id, b"report", &mut OsRng)
            .await
            .unwrap();
        assert!(stale
            .acknowledge([1; 32], id, b"report", &mut OsRng)
            .await
            .is_err());
        poisoned(&stale);
    });
}

#[test]
fn failure_before_or_after_record_and_ack_commit_requires_recovery() {
    futures::executor::block_on(async {
        for after in [false, true] {
            for acknowledging in [false, true] {
                let f = Fixture::new();
                let mut journal = f.create().await;
                let id = if acknowledging {
                    Some(
                        journal
                            .record_intent([1; 32], EffectKind::PeerMessage, b"message", &mut OsRng)
                            .await
                            .unwrap(),
                    )
                } else {
                    None
                };
                let old_snapshot = journal.snapshot().unwrap();
                {
                    let mut memory = f.store.0.borrow_mut();
                    memory.fail_before = !after;
                    memory.fail_after = after;
                }
                if let Some(id) = id {
                    assert!(journal
                        .acknowledge([1; 32], id, b"report", &mut OsRng)
                        .await
                        .is_err());
                } else {
                    assert!(journal
                        .record_intent([1; 32], EffectKind::PeerMessage, b"message", &mut OsRng)
                        .await
                        .is_err());
                }
                poisoned(&journal);
                assert!(journal
                    .record_intent([2; 32], EffectKind::Transaction, b"new", &mut OsRng)
                    .await
                    .is_err());
                assert!(journal
                    .acknowledge([1; 32], [0; 32], b"report", &mut OsRng)
                    .await
                    .is_err());
                {
                    let mut memory = f.store.0.borrow_mut();
                    memory.fail_before = false;
                    memory.fail_after = false;
                }
                let restored = f.open().await;
                let effects = restored.snapshot().unwrap().effects;
                if acknowledging {
                    assert!(effects[0].reported_receipt.is_some() == after);
                } else {
                    assert!(effects.is_empty() != after);
                }
                assert!(old_snapshot.mode == Mode::Authoring); // An inert old copy is not revocable or fresh.
            }
        }
    });
}

#[test]
fn cancellation_before_or_after_commit_poison_checks_every_access() {
    futures::executor::block_on(async {
        for after in [false, true] {
            for acknowledging in [false, true] {
                let f = Fixture::new();
                let mut journal = f.create().await;
                let id = journal
                    .record_intent([1; 32], EffectKind::PeerMessage, b"message", &mut OsRng)
                    .await
                    .unwrap();
                {
                    let mut m = f.store.0.borrow_mut();
                    m.suspend_before = !after;
                    m.suspend_after = after;
                }
                let mut rng = OsRng;
                if acknowledging {
                    let mut future =
                        Box::pin(journal.acknowledge([1; 32], id, b"report", &mut rng));
                    assert!(futures::poll!(&mut future).is_pending());
                    drop(future);
                } else {
                    let mut future = Box::pin(journal.record_intent(
                        [2; 32],
                        EffectKind::Transaction,
                        b"second",
                        &mut rng,
                    ));
                    assert!(futures::poll!(&mut future).is_pending());
                    drop(future);
                }
                poisoned(&journal);
                {
                    let mut m = f.store.0.borrow_mut();
                    m.suspend_before = false;
                    m.suspend_after = false;
                }
                let snapshot = f.open().await.snapshot().unwrap();
                if acknowledging {
                    assert!(snapshot.effects[0].reported_receipt.is_some() == after);
                } else {
                    assert!(snapshot.effects.iter().any(|e| e.slot_id == [2; 32]) == after);
                }
            }
        }
    });
}

struct FailingEntropy;
impl CryptoRng for FailingEntropy {}
impl RngCore for FailingEntropy {
    fn next_u32(&mut self) -> u32 {
        panic!("fallible entropy required")
    }
    fn next_u64(&mut self) -> u64 {
        panic!("fallible entropy required")
    }
    fn fill_bytes(&mut self, _: &mut [u8]) {
        panic!("fallible entropy required")
    }
    fn try_fill_bytes(&mut self, _: &mut [u8]) -> std::result::Result<(), RngError> {
        Err(RngError::from(
            std::num::NonZeroU32::new(RngError::CUSTOM_START).unwrap(),
        ))
    }
}
#[test]
fn entropy_failure_leaves_committed_bytes_unchanged_but_poisons_handle() {
    futures::executor::block_on(async {
        for acknowledging in [false, true] {
            let f = Fixture::new();
            let mut journal = f.create().await;
            let id = journal
                .record_intent([1; 32], EffectKind::PeerMessage, b"message", &mut OsRng)
                .await
                .unwrap();
            let before = f.store.0.borrow().bytes.clone();
            if acknowledging {
                assert!(journal
                    .acknowledge([1; 32], id, b"report", &mut FailingEntropy)
                    .await
                    .is_err());
            } else {
                assert!(journal
                    .record_intent(
                        [2; 32],
                        EffectKind::PeerMessage,
                        b"new",
                        &mut FailingEntropy
                    )
                    .await
                    .is_err());
            }
            assert!(f.store.0.borrow().bytes == before);
            poisoned(&journal);
        }
    });
}

#[test]
fn initialization_and_recovery_refuse_missing_read_errors_or_unauthenticated_data() {
    futures::executor::block_on(async {
        let f = Fixture::new();
        assert!(
            EffectJournal::open_recovery(f.store.clone(), f.key.clone(), f.context)
                .await
                .is_err()
        );
        f.store.0.borrow_mut().read_error = true;
        assert!(EffectJournal::create(
            f.store.clone(),
            f.key.clone(),
            f.context.scope,
            f.context.record_id,
            b"transcript",
            &mut OsRng
        )
        .await
        .is_err());
        assert!(
            EffectJournal::open_recovery(f.store.clone(), f.key.clone(), f.context)
                .await
                .is_err()
        );
        f.store.0.borrow_mut().read_error = false;
        let journal = f.create().await;
        assert!(EffectJournal::create(
            f.store.clone(),
            f.key.clone(),
            f.context.scope,
            f.context.record_id,
            b"public dummy negotiation transcript",
            &mut OsRng
        )
        .await
        .is_err());
        let other = Fixture::new();
        assert!(
            EffectJournal::open_recovery(f.store.clone(), other.key, f.context)
                .await
                .is_err()
        );
        for field in 0..3 {
            let mut context = f.context;
            match field {
                0 => context.scope[0] ^= 1,
                1 => context.record_id[0] ^= 1,
                _ => context.transcript_digest[0] ^= 1,
            }
            assert!(
                EffectJournal::open_recovery(f.store.clone(), f.key.clone(), context)
                    .await
                    .is_err()
            );
        }
        let original = f.store.0.borrow().bytes.clone().unwrap();
        for index in [0, 24, original.len() - 1] {
            let mut corrupted = original.clone();
            corrupted[index] ^= 1;
            f.store.0.borrow_mut().bytes = Some(corrupted);
            assert!(
                EffectJournal::open_recovery(f.store.clone(), f.key.clone(), f.context)
                    .await
                    .is_err()
            );
        }
        for bytes in [
            Vec::new(),
            vec![0; 39],
            vec![0; checkpoint::MAX_CHECKPOINT_BYTES + 1],
        ] {
            f.store.0.borrow_mut().bytes = Some(bytes);
            assert!(
                EffectJournal::open_recovery(f.store.clone(), f.key.clone(), f.context)
                    .await
                    .is_err()
            );
            assert!(EffectJournal::create(
                f.store.clone(),
                f.key.clone(),
                f.context.scope,
                f.context.record_id,
                b"transcript",
                &mut OsRng
            )
            .await
            .is_err());
        }
        drop(journal);
    });
}

#[test]
fn authenticated_but_inconsistent_schema_and_bindings_are_refused() {
    futures::executor::block_on(async {
        let f = Fixture::new();
        let mut journal = f.create().await;
        journal
            .record_intent([1; 32], EffectKind::PeerMessage, b"message", &mut OsRng)
            .await
            .unwrap();
        let original = f.state();
        for change in 0..10 {
            let mut state = original.clone();
            match change {
                0 => state["version"] = 2.into(),
                1 => state["unexpected"] = true.into(),
                2 => {
                    state["context"]["record_id"][0] =
                        (state["context"]["record_id"][0].as_u64().unwrap() ^ 1).into()
                }
                3 => state["context"]["unknown"] = true.into(),
                4 => state["transcript"][0] = 0.into(),
                5 => {
                    state["entries"][0]["effect_id"][0] =
                        (state["entries"][0]["effect_id"][0].as_u64().unwrap() ^ 1).into()
                }
                6 => state["entries"][0]["kind"] = "UnknownKind".into(),
                7 => state["entries"][0]["unknown"] = true.into(),
                8 => state["entries"][0]["bytes"][0] = 0.into(),
                _ => {
                    let duplicate = state["entries"][0].clone();
                    state["entries"].as_array_mut().unwrap().push(duplicate);
                }
            }
            f.replace_state(&state);
            assert!(
                EffectJournal::open_recovery(f.store.clone(), f.key.clone(), f.context)
                    .await
                    .is_err()
            );
        }
        let text = serde_json::to_string(&original).unwrap();
        let duplicate = text.replacen("\"version\":1", "\"version\":1,\"version\":1", 1);
        assert!(duplicate != text);
        use chacha20poly1305::{
            aead::{Aead, KeyInit, Payload},
            XChaCha20Poly1305, XNonce,
        };
        let mut nonce = [0; 24];
        OsRng.fill_bytes(&mut nonce);
        let encrypted = XChaCha20Poly1305::new((&*f.key).into())
            .encrypt(
                &XNonce::from(nonce),
                Payload {
                    msg: duplicate.as_bytes(),
                    aad: &associated_data(&f.context),
                },
            )
            .unwrap();
        let mut bytes = nonce.to_vec();
        bytes.extend_from_slice(&encrypted);
        f.store.0.borrow_mut().bytes = Some(bytes);
        assert!(
            EffectJournal::open_recovery(f.store.clone(), f.key.clone(), f.context)
                .await
                .is_err()
        );
    });
}

#[test]
fn namespaces_and_every_effect_binding_input_are_distinct() {
    let f = Fixture::new();
    let id = effect_id(&f.context, &[1; 32], EffectKind::PeerMessage, b"message");
    assert!(id != effect_id(&f.context, &[2; 32], EffectKind::PeerMessage, b"message"));
    assert!(id != effect_id(&f.context, &[1; 32], EffectKind::Transaction, b"message"));
    assert!(id != effect_id(&f.context, &[1; 32], EffectKind::PeerMessage, b"message!"));
    for field in 0..3 {
        let mut other = f.context;
        match field {
            0 => other.scope[0] ^= 1,
            1 => other.record_id[0] ^= 1,
            _ => other.transcript_digest[0] ^= 1,
        }
        assert!(id != effect_id(&other, &[1; 32], EffectKind::PeerMessage, b"message"));
    }
    let mut other = f.context;
    other.scope[0] ^= 1;
    assert!(
        checkpoint_namespace(&f.context.scope, &f.context.record_id)
            != checkpoint_namespace(&other.scope, &other.record_id)
    );
    let mut record = f.context.record_id;
    record[0] ^= 1;
    assert!(
        checkpoint_namespace(&f.context.scope, &f.context.record_id)
            != checkpoint_namespace(&f.context.scope, &record)
    );
    futures::executor::block_on(async {
        let _journal = f.create().await;
        assert!(crate::basicswap::outbox::Outbox::open(
            f.store.clone(),
            f.key.clone(),
            f.context.scope
        )
        .await
        .is_err());
        let mut aad = b"smirk-basicswap-outbox-v1".to_vec();
        aad.extend_from_slice(&f.context.scope);
        let state = serde_json::json!({"clock": 0, "entries": []});
        f.store.0.borrow_mut().bytes =
            Some(checkpoint::encode(&state, &f.key, &aad, &mut OsRng).unwrap());
        assert!(
            EffectJournal::open_recovery(f.store.clone(), f.key.clone(), f.context)
                .await
                .is_err()
        );
    });
}

#[test]
fn each_input_bound_refuses_without_mutating_committed_state() {
    futures::executor::block_on(async {
        let f = Fixture::new();
        for transcript in [vec![], vec![0; MAX_TRANSCRIPT_BYTES + 1]] {
            assert!(EffectJournal::create(
                f.store.clone(),
                f.key.clone(),
                f.context.scope,
                f.context.record_id,
                &transcript,
                &mut OsRng
            )
            .await
            .is_err());
            assert!(f.store.0.borrow().bytes.is_none());
        }
        let mut journal = EffectJournal::create(
            f.store.clone(),
            f.key.clone(),
            f.context.scope,
            f.context.record_id,
            &vec![1; MAX_TRANSCRIPT_BYTES],
            &mut OsRng,
        )
        .await
        .unwrap();
        let before = f.store.0.borrow().bytes.clone();
        for bytes in [vec![], vec![0; MAX_EFFECT_BYTES + 1]] {
            assert!(journal
                .record_intent([1; 32], EffectKind::PeerMessage, &bytes, &mut OsRng)
                .await
                .is_err());
            assert!(f.store.0.borrow().bytes == before);
        }
        let id = journal
            .record_intent(
                [1; 32],
                EffectKind::Transaction,
                &vec![2; MAX_EFFECT_BYTES],
                &mut OsRng,
            )
            .await
            .unwrap();
        let before = f.store.0.borrow().bytes.clone();
        assert!(journal
            .record_intent(
                [2; 32],
                EffectKind::PeerMessage,
                b"one over aggregate",
                &mut OsRng
            )
            .await
            .is_err());
        for receipt in [vec![], vec![0; MAX_RECEIPT_BYTES + 1], vec![1]] {
            assert!(journal
                .acknowledge([1; 32], id, &receipt, &mut OsRng)
                .await
                .is_err());
            assert!(f.store.0.borrow().bytes == before);
        }
        assert!(journal.mode().unwrap() == Mode::Authoring);
        let g = Fixture::new();
        let mut small = g.create().await;
        for index in 0..MAX_EFFECTS {
            let mut slot = [0; 32];
            slot[..8].copy_from_slice(&u64::try_from(index).unwrap().to_be_bytes());
            small
                .record_intent(slot, EffectKind::PeerMessage, b"message", &mut OsRng)
                .await
                .unwrap();
        }
        let before = g.store.0.borrow().bytes.clone();
        assert!(small
            .record_intent([255; 32], EffectKind::PeerMessage, b"new", &mut OsRng)
            .await
            .is_err());
        assert!(g.store.0.borrow().bytes == before);
        let first = small.snapshot().unwrap().effects.remove(0);
        small
            .acknowledge(
                first.slot_id,
                first.effect_id,
                &vec![3; MAX_RECEIPT_BYTES],
                &mut OsRng,
            )
            .await
            .unwrap();
    });
}

#[test]
fn authenticated_restoration_enforces_each_bound_after_recomputing_ids() {
    futures::executor::block_on(async {
        let f = Fixture::new();
        let mut journal = f.create().await;
        journal
            .record_intent([1; 32], EffectKind::PeerMessage, b"message", &mut OsRng)
            .await
            .unwrap();
        let original = f.state();
        for case in 0..8 {
            let mut state = original.clone();
            let mut expected = f.context;
            match case {
                0 => state["entries"][0]["bytes"] = serde_json::json!([]),
                1 => {
                    state["entries"][0]["bytes"] = serde_json::json!(vec![1; MAX_EFFECT_BYTES + 1])
                }
                2 => state["entries"][0]["reported_receipt"] = serde_json::json!([]),
                3 => {
                    state["entries"][0]["reported_receipt"] =
                        serde_json::json!(vec![1; MAX_RECEIPT_BYTES + 1])
                }
                4 => {
                    let mut entries = Vec::new();
                    for n in 0..=MAX_EFFECTS {
                        let mut entry = original["entries"][0].clone();
                        let mut slot = [0; 32];
                        slot[..8].copy_from_slice(&u64::try_from(n).unwrap().to_be_bytes());
                        entry["slot_id"] = serde_json::json!(slot);
                        entry["effect_id"] = serde_json::json!(effect_id(
                            &f.context,
                            &slot,
                            EffectKind::PeerMessage,
                            b"message"
                        ));
                        entries.push(entry);
                    }
                    state["entries"] = entries.into();
                }
                5 => {
                    let mut entries = Vec::new();
                    for n in 0..4u8 {
                        let mut entry = original["entries"][0].clone();
                        let slot = [n; 32];
                        let bytes = vec![1; MAX_EFFECT_BYTES];
                        entry["slot_id"] = serde_json::json!(slot);
                        entry["bytes"] = serde_json::json!(bytes);
                        entry["effect_id"] = serde_json::json!(effect_id(
                            &f.context,
                            &slot,
                            EffectKind::PeerMessage,
                            &bytes
                        ));
                        entries.push(entry);
                    }
                    state["entries"] = entries.into();
                }
                6 => state["transcript"] = serde_json::json!(vec![1; MAX_TRANSCRIPT_BYTES + 1]),
                _ => state["transcript"] = serde_json::json!([]),
            }
            // Recompute the ID for altered payload bounds, so a digest mismatch
            // cannot substitute for enforcing the byte limit itself.
            if case < 2 {
                let bytes: Vec<u8> =
                    serde_json::from_value(state["entries"][0]["bytes"].clone()).unwrap();
                state["entries"][0]["effect_id"] = serde_json::json!(effect_id(
                    &f.context,
                    &[1; 32],
                    EffectKind::PeerMessage,
                    &bytes
                ));
            }
            if case >= 6 {
                let transcript: Vec<u8> =
                    serde_json::from_value(state["transcript"].clone()).unwrap();
                expected.transcript_digest = hash(&[
                    b"smirk-basicswap-effect-transcript-v1\0",
                    &length(&transcript),
                    &transcript,
                ]);
                state["context"] = serde_json::json!(expected);
                state["entries"][0]["effect_id"] = serde_json::json!(effect_id(
                    &expected,
                    &[1; 32],
                    EffectKind::PeerMessage,
                    b"message"
                ));
            }
            f.store.0.borrow_mut().bytes = Some(
                checkpoint::encode(&state, &f.key, &associated_data(&expected), &mut OsRng)
                    .unwrap(),
            );
            assert!(
                EffectJournal::open_recovery(f.store.clone(), f.key.clone(), expected)
                    .await
                    .is_err()
            );
        }
    });
}
