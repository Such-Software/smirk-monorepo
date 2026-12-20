//! One recovery lease and actual fenced store, separate from protocol authoring.
use super::{follower_recovery::*, state_follower_recovery as state, *};
// Preview and execution must bind the same stored effect on every retry.
pub(super) enum EconomicMutation {
    ObserveDeposit,
    Claim(Vec<u8>),
    Swipe,
    Refund,
    Sweep,
    SignSweep,
    Dispatch(state::EffectKind),
    Retry(state::EffectKind),
}
pub(super) struct Observation {
    pub(super) wallet: [u8; 32],
    pub(super) capsule: [u8; 32],
    pub(super) generation: u64,
    pub(super) now: u64,
    pub(super) until: u64,
    pub(super) active: bool,
}
pub(super) trait Context {
    fn observe(&self) -> Result<Observation>;
}
pub(super) struct Archive {
    pub(super) schema: u8,
    pub(super) locator_json: String,
    pub(super) checkpoint: Vec<u8>,
    pub(super) metadata_json: String,
}
/// Owner-bound positive WOW inclusion only. It cannot retire a cross-chain association.
/// No serialization or caller constructor is provided.
#[allow(dead_code)]
pub(super) struct SweepInclusionObservation {
    wallet: [u8; 32], scope: [u8; 32], session: [u8; 32], graph: [u8; 32], capsule: [u8; 32], namespace: [u8; 32],
    checkpoint: [u8; 32], revision: u64, fence: [u8; 32],
    original_checkpoint: [u8; 32], original_ltc_proof: [u8; 32], checked_at: u64,
    wire: [u8; 32], transaction: [u8; 32], source: [u8; 32],
    tip_height: u64, tip_hash: [u8; 32],
}
pub(super) struct Owner<S: AsyncFencedStore, C, R> {
    store: S,
    context: C,
    state: state::State,
    grant: LeaseGrant,
    key: Zeroizing<[u8; 32]>,
    rng: R,
    digest: [u8; 32],
    raw: Vec<u8>,
    sequence: u64,
    now: u64,
    until: u64,
    generation: u64,
    poisoned: bool,
    original: bool,
    ready_effect: Option<ReadyEffect>,
    preparation_attempted: bool,
    original_parent: Option<Rc<dyn OriginalParent>>,
    funding: Option<FundingFreshness>,
    predecessors: Option<[(S, LeaseGrant); 2]>,
}
impl<S: AsyncFencedStore, C: Context, R: CryptoRngCore> Owner<S, C, R> {
    pub(super) async fn create(
        store: S,
        context: C,
        capsule: RecoveryCapsule,
        key: Zeroizing<[u8; 32]>,
        rng: R,
    ) -> core::result::Result<Self, CreateFailure> {
        let checked = async {
            let mut observation = context.observe()?;
            let locator = capsule.locator();
            check(
                &observation,
                &locator,
                observation.now,
                observation.until,
                observation.generation,
            )?;
            let state = state::State::new(capsule)?;
            state.capsule.check_initial_exposure(observation.now)?;
            sample(&context, &locator, &mut observation)?;
            let grant = store
                .acquire_create(state.capsule.namespace(), OperationId(1))
                .await
                .map_err(Failure::Storage)?;
            if grant.namespace() != state.capsule.namespace() {
                return Err(Failure::Identity);
            }
            Ok((observation, state, grant))
        }
        .await;
        let (observation, state, grant) = match checked {
            Ok(value) => value,
            Err(primary) => {
                store.revoke();
                let cleanup = store.quiesce_and_release().await.err().map(|e| {
                    let f = Failure::Storage(e);
                    CleanupFailure {
                        primary: f,
                        failures: [None, None, Some(f)],
                    }
                });
                return Err(CreateFailure { primary, cleanup });
            }
        };
        let mut out = Self {
            store,
            context,
            state,
            grant,
            key,
            rng,
            digest: [0; 32],
            raw: Vec::new(),
            sequence: 1,
            now: observation.now,
            until: observation.until,
            generation: observation.generation,
            poisoned: false,
            original: true,
            ready_effect: None,
            preparation_attempted: false,
            original_parent: None,
            funding: None,
            predecessors: None,
        };
        let written = async {
            out.current()?;
            out.persist(None).await?;
            out.check_initial_exposure(out.now)
        }
        .await;
        if let Err(primary) = written {
            let cleanup = out.close().await.err();
            return Err(CreateFailure { primary, cleanup });
        }
        Ok(out)
    }
    /// Stage, authenticate and fence every original writer before recovery.
    pub(super) async fn restore(
        stores: [S; 3],
        context: C,
        root: Zeroizing<[u8; 32]>,
        locator: RecoveryLocator,
        rng: R,
    ) -> core::result::Result<Self, RestoreFailure> {
        AuthenticatedRecoveryCandidate::stage(stores, &context, root, &locator)
            .await?
            .acquire(context, rng)
            .await
    }
    fn current(&mut self) -> Result<u64> {
        let result = (|| {
            if self.poisoned {
                return Err(Failure::Revoked);
            }
            self.store
                .check_live(&self.grant)
                .map_err(Failure::Storage)?;
            if let Some(pred) = &self.predecessors {
                for (s, g) in pred {
                    s.check_live(g).map_err(Failure::Storage)?;
                }
            }
            let original = if let Some(parent) = &self.original_parent {
                let snap = parent.observe_original()?;
                self.state.capsule.match_original(&snap)?;
                Some(snap.now)
            } else {
                None
            };
            let o = self.context.observe()?;
            check(
                &o,
                &self.state.capsule.locator(),
                self.now,
                self.until,
                self.generation,
            )?;
            if original.is_some_and(|now| o.now < now)
                || self
                    .original_parent
                    .as_ref()
                    .is_some_and(|p| !p.original_active())
            {
                return Err(Failure::Revoked);
            }
            self.store
                .check_live(&self.grant)
                .map_err(Failure::Storage)?;
            if let Some(pred) = &self.predecessors {
                for (store, grant) in pred {
                    store.check_live(grant).map_err(Failure::Storage)?;
                }
            }
            self.now = o.now;
            Ok(o.now)
        })();
        if result.is_err() {
            self.poisoned = true;
            self.store.revoke();
            if let Some(pred) = &self.predecessors {
                for (s, _) in pred {
                    s.revoke();
                }
            }
        }
        result
    }
    fn next(&mut self) -> Result<OperationId> {
        self.sequence = self.sequence.checked_add(1).ok_or(Failure::Revision)?;
        Ok(OperationId(self.sequence))
    }
    async fn persist(&mut self, expected: Option<[u8; 32]>) -> Result<()> {
        self.current()?;
        self.poisoned = true;
        let raw = self.state.encode(&self.key, &mut self.rng)?;
        let digest = hash(&raw);
        let op = self.next()?;
        // Any cancellation, uncertain ACK or readback failure leaves this owner spent.
        self.poisoned = true;
        let result = self
            .store
            .compare_replace(
                &self.grant,
                op,
                expected,
                NextRecord::new(raw.clone()).ok_or(Failure::Encoding)?,
            )
            .await;
        let ack = result.map_err(Failure::Storage)?;
        if !ack.matches(&self.grant, op, digest) {
            return Err(Failure::Readback);
        }
        self.store
            .check_live(&self.grant)
            .map_err(Failure::Storage)?;
        let observed = self.context.observe()?;
        check(
            &observed,
            &self.state.capsule.locator(),
            self.now,
            self.until,
            self.generation,
        )?;
        self.now = observed.now;
        let op = self.next()?;
        let read = self
            .store
            .readback_under_grant(&self.grant, op)
            .await
            .map_err(Failure::Storage)?;
        if read != raw {
            return Err(Failure::Readback);
        }
        state::State::decode(&read, &self.key, &self.state.capsule.locator())?;
        self.raw = read;
        self.digest = digest;
        self.poisoned = false;
        self.current()?;
        Ok(())
    }
    async fn save(&mut self) -> Result<()> {
        self.persist(Some(self.digest)).await
    }
    pub(super) async fn reserve_once(&mut self, r: state::Reservation) -> Result<()> {
        self.current()?;
        self.funding_current()?;
        if self.state.reservation.as_ref() == Some(&r) {
            return Ok(());
        }
        self.state.reserve_once(r)?;
        self.save().await
    }
    pub(super) async fn signed_deposit_once(&mut self, d: state::SignedDeposit) -> Result<()> {
        self.current()?;
        self.funding_current()?;
        if self.state.signed_deposit.as_ref() == Some(&d) {
            return Ok(());
        }
        self.state.signed_deposit_once(d)?;
        self.save().await
    }
    pub(super) fn archive(&mut self) -> Result<Archive> {
        self.current()?;
        let out = Archive {
            schema: 1,
            locator_json: canonical_json(
                &serde_json::to_value(self.state.capsule.locator())
                    .map_err(|_| Failure::Encoding)?,
            )?,
            checkpoint: self.raw.clone(),
            metadata_json: self.state.metadata(self.digest)?,
        };
        self.current()?;
        Ok(out)
    }
    pub(super) fn ltc_request(&mut self) -> Result<serde_json::Value> {
        self.current()?;
        let out = self.state.capsule.ltc_request(&self.state.anchor)?;
        self.current()?;
        Ok(out)
    }
    pub(super) fn release_for_trade(&mut self, frame: &[u8]) -> Result<bool> {
        self.current()?;
        if self.state.signed_deposit.is_none() { return Err(Failure::Reserved); }
        let matches = self.state.capsule.release_for_trade(frame)?;
        self.current()?;
        Ok(matches)
    }

    pub(super) async fn prepare_claim(
        &mut self,
        frame: &[u8],
        ltc: &[u8],
        wow: &[u8],
    ) -> Result<()> {
        self.current()?;
        if self.state.signed_deposit.is_none() {
            return Err(Failure::Reserved);
        }
        let chain = self.state.capsule.chain(ltc, &self.state.anchor)?;
        let now = self.current()?;
        self.state.capsule.verify_lock_branch(&chain, now)?;
        self.check_deposit(wow)?;
        let candidate = self.state.capsule.claim_started(frame)?;
        if let Some(old) = &self.state.claim {
            self.state.capsule.validate_claim(old)?;
            if !follower_claim::same_recovery_claim(old, &candidate) {
                return Err(Failure::Identity);
            }
            if follower_claim::recovery_signed(old) {
                return Ok(());
            }
        } else {
            self.retain_initial_deposit(wow)?;
            self.state.claim = Some(candidate);
            self.state.deadline_observation = self.state.capsule.deadline_observation(&chain, self.now).ok();
            self.state.anchor = chain.anchor;
            self.save().await?;
        }
        self.current()?;
        let input = follower_claim::recovery_record_digest(
            self.state.claim.as_ref().ok_or(Failure::Reserved)?,
        )?;
        let seal = self.readback_seal(state::EffectKind::Claim, input)?;
        let signed = self.state.capsule.claim_complete(
            self.state.claim.as_ref().ok_or(Failure::Reserved)?,
            seal,
            &self.state.swipe_signed,
        )?;
        self.current()?;
        self.state.claim = Some(signed);
        self.save().await
    }
    pub(super) async fn prepare_swipe(&mut self, ltc: &[u8], wow: &[u8]) -> Result<()> {
        self.current()?;
        self.check_deposit(wow)?;
        let chain = self.state.capsule.chain(ltc, &self.state.anchor)?;
        let candidate = self.state.capsule.swipe_recipe(&chain)?;
        if !self.state.swipe_prepared.is_empty() && self.state.swipe_prepared != candidate {
            return Err(Failure::Identity);
        }
        if !self.state.swipe_signed.is_empty() {
            return Ok(());
        }
        if self.state.swipe_prepared.is_empty() {
            self.retain_initial_deposit(wow)?;
            self.state.swipe_prepared = candidate;
            self.state.deadline_observation = self.state.capsule.deadline_observation(&chain, self.now).ok();
            self.state.anchor = chain.anchor;
            self.save().await?;
        }
        self.current()?;
        let seal =
            self.readback_seal(state::EffectKind::Swipe, hash(&self.state.swipe_prepared))?;
        let wire = self.state.capsule.sign_swipe(
            &self.state.swipe_prepared,
            self.state.claim.as_ref(),
            seal,
        )?;
        self.current()?;
        self.state.swipe_signed = wire;
        self.save().await
    }
    pub(super) async fn prepare_sweep(&mut self, ltc: &[u8], wow: &[u8]) -> Result<()> {
        self.current()?;
        if self.state.sweep_started || self.preparation_attempted {
            return Err(Failure::Reserved);
        }
        let id = self
            .state
            .signed_deposit
            .as_ref()
            .ok_or(Failure::Reserved)?
            .transaction;
        let chain = self.state.capsule.chain(ltc, &self.state.anchor)?;
        let proof = self.state.capsule.refund_spend(&chain)?;
        self.state.capsule.check_deposit(wow, id)?;
        // No signature is computed before the complete preparation is durably read back.
        self.preparation_attempted = true;
        let prepared = async {
            let (deposit, tx, _) = self.state.capsule.deposit(wow)?;
            if tx != id {
                return Err(Failure::Identity);
            }
            self.current()?;
            let mut entropy = Zeroizing::new([0; 64]);
            self.rng
                .try_fill_bytes(entropy.as_mut())
                .map_err(|_| Failure::Entropy)?;
            let preparation = self.state.capsule.prepare_sweep(&proof, wow, entropy)?;
            self.current()?;
            self.state.refund_spend = self.state.capsule.refund_spend_body(&chain)?;
            self.state.deposit = deposit;
            self.state.sweep_prepared = preparation;
            self.state.sweep_started = true;
            self.state.deadline_observation = self.state.capsule.deadline_observation(&chain, self.now).ok();
            self.state.anchor = chain.anchor;
            self.save().await
        }
        .await;
        if prepared.is_err() {
            self.poisoned = true;
            self.store.revoke();
            if let Some(pred) = &self.predecessors {
                for (s, _) in pred {
                    s.revoke();
                }
            }
        }
        prepared
    }
    pub(super) async fn sign_sweep(&mut self) -> Result<()> {
        self.current()?;
        if !self.state.sweep_signed.is_empty() {
            return Ok(());
        }
        let proof = self
            .state
            .capsule
            .refund_spend_wire(&self.state.refund_spend)?;
        let seal = self.readback_seal(
            state::EffectKind::WowSweep,
            hash(&self.state.sweep_prepared),
        )?;
        let (wire, _) = self.state.capsule.sign_sweep(
            &proof,
            &self.state.deposit,
            &self.state.sweep_prepared,
            self.state.revision,
            seal,
        )?;
        self.current()?;
        self.state.sweep_signed = wire;
        self.save().await
    }
    /// Retain only the original capsule's fully signed first-CSV refund.
    pub(super) async fn prepare_refund(&mut self, ltc: &[u8], wow: &[u8]) -> Result<()> {
        self.current()?;
        self.check_deposit(wow)?;
        let chain = self.state.capsule.chain(ltc, &self.state.anchor)?;
        let wire = self.state.capsule.mature_refund(&chain)?;
        if !self.state.refund_signed.is_empty() {
            if self.state.refund_signed != wire { return Err(Failure::Identity); }
            return Ok(());
        }
        self.retain_initial_deposit(wow)?;
        self.state.migrate_v2()?;
        self.state.refund_signed = wire;
        self.state.deadline_observation = self.state.capsule.deadline_observation(&chain, self.now).ok();
        self.state.anchor = chain.anchor;
        self.save().await
    }
    pub(super) async fn begin_effect(
        &mut self,
        kind: state::EffectKind,
        ltc: &[u8],
        wow: &[u8],
    ) -> Result<[u8; 32]> {
        self.begin_effect_inner(kind, ltc, wow, false).await
    }
    /// Explicit owner-authorized retry of exactly the retained signed bytes.
    pub(super) async fn retry_effect(&mut self, kind: state::EffectKind, ltc: &[u8], wow: &[u8]) -> Result<[u8; 32]> {
        self.begin_effect_inner(kind, ltc, wow, true).await
    }
    async fn begin_effect_inner(&mut self, kind: state::EffectKind, ltc: &[u8], wow: &[u8], retry: bool) -> Result<[u8; 32]> {
        if self.ready_effect.is_some() { return Err(Failure::Reserved); }
        let checked = self.current()?;
        self.check_deposit(wow)?;
        let chain = self.state.capsule.chain(ltc, &self.state.anchor)?;
        let mut remaining = 30;
        match kind {
            state::EffectKind::Claim => {
                remaining = remaining.min(self.state.capsule.verify_lock_branch(&chain, checked)?);
            }
            state::EffectKind::Swipe => {
                let unsigned = self.state.capsule.swipe_recipe(&chain)?;
                if unsigned != self.state.swipe_prepared {
                    return Err(Failure::Identity);
                }
            }
            state::EffectKind::Refund => {
                if self.state.capsule.mature_refund(&chain)? != self.state.refund_signed {
                    return Err(Failure::Identity);
                }
            }
            state::EffectKind::WowSweep => {
                let fresh = self.state.capsule.refund_spend(&chain)?;
                let retained = self.state.capsule.refund_spend_wire(&self.state.refund_spend)?;
                if fresh.capsule != retained.capsule || fresh.claim_txid != retained.claim_txid
                    || fresh.peer_spend.as_slice() != retained.peer_spend.as_slice() {
                    return Err(Failure::Identity);
                }
                // Keep the original witness digest used by the durable sweep
                // preparation; re-observation validates without replacing it.
            }
        }
        self.current()?;
        let digest = if retry { self.state.retry_effect(kind)? } else { self.state.begin_effect(kind)? };
        self.state.deadline_observation = self.state.capsule.deadline_observation(&chain, self.now).ok();
        self.state.anchor = chain.anchor;
        self.save().await?;
        self.current()?;
        let until = checked.checked_add(remaining).ok_or(Failure::Clock)?;
        if self.current()? >= until {
            return Err(Failure::Clock);
        }
        self.ready_effect = Some(ReadyEffect {
            kind,
            digest,
            checked,
            until,
        });
        Ok(digest)
    }
    /// The fixed native host dispatch consumes this private latch before receiving any bytes.
    pub(super) fn take_effect(
        &mut self,
        kind: state::EffectKind,
        digest: [u8; 32],
    ) -> Result<DispatchEnvelope> {
        let ready = self.ready_effect.take().ok_or(Failure::Reserved)?;
        let now = self.current()?;
        if ready.kind != kind
            || ready.digest != digest
            || now < ready.checked
            || now >= ready.until
            || !self.state.dispatch_intent(kind, digest)
        {
            return Err(Failure::Reserved);
        }
        let bytes = self.state.wire(kind)?.to_vec();
        if hash(&bytes) != digest {
            return Err(Failure::Identity);
        }
        if self.current()? >= ready.until {
            return Err(Failure::Clock);
        }
        Ok(DispatchEnvelope {
            local_id: self.wire_id(kind, &bytes)?,
            kind,
            digest,
            bytes,
        })
    }
    pub(super) async fn finish_effect(
        &mut self,
        kind: state::EffectKind,
        outcome: state::Outcome,
    ) -> Result<()> {
        self.ready_effect = None;
        self.current()?;
        self.state.finish_effect(kind, outcome)?;
        self.save().await
    }
    async fn retire_all(&mut self) -> [Option<Failure>; 3] {
        self.poisoned = true;
        self.store.revoke();
        if let Some(pred) = &self.predecessors {
            for (s, _) in pred {
                s.revoke();
            }
        }
        let mut failures = [None, None, None];
        if let Some(pred) = &self.predecessors {
            for (i, (s, _)) in pred.iter().enumerate() {
                failures[i] = s.quiesce_and_release().await.err().map(Failure::Storage);
            }
        }
        failures[2] = self
            .store
            .quiesce_and_release()
            .await
            .err()
            .map(Failure::Storage);
        failures
    }
    pub(super) async fn close(mut self) -> core::result::Result<(), CleanupFailure> {
        let failures = self.retire_all().await;
        match failures.iter().copied().flatten().next() {
            Some(primary) => Err(CleanupFailure { primary, failures }),
            None => Ok(()),
        }
    }
}
fn check(
    o: &Observation,
    l: &RecoveryLocator,
    now: u64,
    until: u64,
    generation: u64,
) -> Result<()> {
    if !o.active
        || o.wallet != l.wallet
        || o.capsule != l.capsule
        || o.generation != generation
        || generation == 0
    {
        return Err(Failure::Identity);
    }
    if o.now < now
        || o.now >= until
        || o.until != until
        || until.checked_sub(o.now).is_none_or(|v| v > 3600)
    {
        return Err(Failure::Clock);
    }
    Ok(())
}

impl<S: AsyncFencedStore, C, R> Drop for Owner<S, C, R> {
    fn drop(&mut self) {
        self.store.revoke();
        if let Some(pred) = &self.predecessors {
            for (s, _) in pred {
                s.revoke();
            }
        }
    }
}

/// Original creator only. It is not deserialized from the archive.
pub(super) struct Issued {
    pub(super) capsule: RecoveryCapsule,
    pub(super) key: Zeroizing<[u8; 32]>,
}

#[cfg(test)]
impl<S: AsyncFencedStore, C: Context, R: CryptoRngCore> Owner<S, C, R> {
    pub(super) fn test_size(&self) -> usize {
        Zeroizing::new(serde_json::to_vec(&self.state).unwrap()).len()
    }
    pub(super) fn test_capsule(&self) -> &RecoveryCapsule {
        &self.state.capsule
    }
}

/// Only this owner creates a seal after exact current authenticated readback.
pub(super) struct AuthenticatedReadback {
    capsule: [u8; 32],
    kind: state::EffectKind,
    input: [u8; 32],
    revision: u64,
    record: [u8; 32],
}
impl AuthenticatedReadback {
    pub(super) fn permits(
        self,
        capsule: [u8; 32],
        kind: state::EffectKind,
        input: [u8; 32],
    ) -> bool {
        self.capsule == capsule
            && self.kind == kind
            && self.input == input
            && self.revision > 0
            && self.record != [0; 32]
    }
}
impl<S: AsyncFencedStore, C: Context, R: CryptoRngCore> Owner<S, C, R> {
    fn readback_seal(
        &mut self,
        kind: state::EffectKind,
        input: [u8; 32],
    ) -> Result<AuthenticatedReadback> {
        self.current()?;
        let saved = state::State::decode(&self.raw, &self.key, &self.state.capsule.locator())?;
        let actual =
            Zeroizing::new(serde_json::to_vec(&self.state).map_err(|_| Failure::Encoding)?);
        let expected = Zeroizing::new(serde_json::to_vec(&saved).map_err(|_| Failure::Encoding)?);
        if actual != expected || hash(&self.raw) != self.digest {
            return Err(Failure::Readback);
        }
        Ok(AuthenticatedReadback {
            capsule: self.state.capsule.digest(),
            kind,
            input,
            revision: self.state.revision,
            record: self.digest,
        })
    }
}
pub(super) fn canonical_json(value: &serde_json::Value) -> Result<String> {
    fn write(v: &serde_json::Value, out: &mut String) -> Result<()> {
        match v {
            serde_json::Value::Object(m) => {
                out.push('{');
                let mut keys = m.keys().collect::<Vec<_>>();
                keys.sort();
                for (i, k) in keys.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    out.push_str(&serde_json::to_string(k).map_err(|_| Failure::Encoding)?);
                    out.push(':');
                    write(&m[*k], out)?;
                }
                out.push('}');
            }
            serde_json::Value::Array(a) => {
                out.push('[');
                for (i, v) in a.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    write(v, out)?;
                }
                out.push(']');
            }
            _ => out.push_str(&serde_json::to_string(v).map_err(|_| Failure::Encoding)?),
        }
        Ok(())
    }
    let mut out = String::new();
    write(value, &mut out)?;
    Ok(out)
}

impl<S: AsyncFencedStore, C: Context, R: CryptoRngCore> Owner<S, C, R> {
    pub(super) fn check_initial_exposure(&self, now: u64) -> Result<()> {
        self.state.capsule.check_initial_exposure(now)
    }
}

impl<S: AsyncFencedStore, C: Context, R: CryptoRngCore> Owner<S, C, R> {
    pub(super) fn first_exposure_cutoff(&self) -> Result<u64> {
        self.state.capsule.first_exposure_cutoff()
    }
}

#[derive(Debug)]
pub(super) struct CleanupFailure {
    pub(super) primary: Failure,
    pub(super) failures: [Option<Failure>; 3],
}

#[derive(Debug)]
pub(super) struct RestoreFailure {
    pub(super) primary: Failure,
    pub(super) cleanup: [Option<Failure>; 3],
}
struct StagedSuccessors<S: AsyncFencedStore> {
    stores: Option<[S; 3]>,
    candidates: [Option<store::SuccessorCandidate>; 3],
    grants: [Option<LeaseGrant>; 3],
    bytes: [Vec<u8>; 3],
    retired: bool,
}
impl<S: AsyncFencedStore> StagedSuccessors<S> {
    fn new(stores: [S; 3]) -> Self {
        Self {
            stores: Some(stores),
            candidates: [None, None, None],
            grants: [None, None, None],
            bytes: [Vec::new(), Vec::new(), Vec::new()],
            retired: false,
        }
    }
    fn stores(&self) -> &[S; 3] {
        self.stores.as_ref().expect("owned successor stores")
    }
    async fn retire(&mut self) -> [Option<Failure>; 3] {
        for s in self.stores() {
            s.revoke();
        }
        let mut failures = [None, None, None];
        for (i, s) in self.stores().iter().enumerate() {
            failures[i] = s.quiesce_and_release().await.err().map(Failure::Storage);
        }
        self.retired = true;
        failures
    }
}
impl<S: AsyncFencedStore> Drop for StagedSuccessors<S> {
    fn drop(&mut self) {
        if !self.retired {
            if let Some(stores) = &self.stores {
                for s in stores {
                    s.revoke();
                }
            }
        }
    }
}
/// Constructed only after native authentication of the three actual staged ciphertexts.
struct AuthenticatedRecoveryCandidate<S: AsyncFencedStore> {
    staged: StagedSuccessors<S>,
    state: state::State,
    key: Zeroizing<[u8; 32]>,
    observation: Observation,
}
impl<S: AsyncFencedStore> AuthenticatedRecoveryCandidate<S> {
    async fn stage(
        stores: [S; 3],
        context: &impl Context,
        root: Zeroizing<[u8; 32]>,
        locator: &RecoveryLocator,
    ) -> core::result::Result<Self, RestoreFailure> {
        let mut staged = StagedSuccessors::new(stores);
        let checked = Self::authenticate(&mut staged, context, &root, locator).await;
        drop(root);
        match checked {
            Ok((state, key, observation)) => Ok(Self {
                staged,
                state,
                key,
                observation,
            }),
            Err(primary) => {
                let cleanup = staged.retire().await;
                Err(RestoreFailure { primary, cleanup })
            }
        }
    }
    async fn authenticate(
        staged: &mut StagedSuccessors<S>,
        context: &impl Context,
        root: &[u8; 32],
        locator: &RecoveryLocator,
    ) -> Result<(state::State, Zeroizing<[u8; 32]>, Observation)> {
        let mut o = context.observe()?;
        check(&o, locator, o.now, o.until, o.generation)?;
        // Namespace data is checked again against the authenticated capsule below.
        let namespaces = [
            Namespace(locator.scope),
            locator.original_namespace(),
            Namespace(locator.namespace),
        ];
        for (i, namespace) in namespaces.iter().enumerate() {
            let candidate = staged.stores()[i]
                .begin_successor(*namespace, OperationId(i as u64 + 1))
                .await
                .map_err(Failure::Storage)?;
            sample(context, locator, &mut o)?;
            if candidate.namespace() != *namespace
                || candidate.operation() != OperationId(i as u64 + 1)
            {
                return Err(Failure::Identity);
            }
            staged.bytes[i] = candidate.ciphertext().to_vec();
            staged.candidates[i] = Some(candidate);
        }
        let key = locator.recovery_key(root);
        let state = state::State::decode(&staged.bytes[2], &key, locator)?;
        if state.capsule.predecessor_namespaces()? != namespaces {
            return Err(Failure::Identity);
        }
        state
            .capsule
            .authenticate_predecessors(root, &staged.bytes[0], &staged.bytes[1])?;
        sample(context, locator, &mut o)?;
        Ok((state, key, o))
    }
    async fn acquire<C: Context, R: CryptoRngCore>(
        mut self,
        context: C,
        rng: R,
    ) -> core::result::Result<Owner<S, C, R>, RestoreFailure> {
        let locator = self.state.capsule.locator();
        let mut o = self.observation;
        let acquired = async {
            for i in 0..3 {
                sample(&context, &locator, &mut o)?;
                let candidate = self.staged.candidates[i].take().ok_or(Failure::Identity)?;
                let namespace = candidate.namespace();
                let old = candidate.predecessor_fence();
                let grant = self.staged.stores()[i]
                    .acquire_successor(candidate, OperationId(4 + i as u64))
                    .await
                    .map_err(Failure::Storage)?;
                if grant.namespace() != namespace || grant.fence() == old {
                    return Err(Failure::Identity);
                }
                self.staged.grants[i] = Some(grant);
                for (j, g) in self.staged.grants.iter().enumerate() {
                    if let Some(g) = g {
                        self.staged.stores()[j]
                            .check_live(g)
                            .map_err(Failure::Storage)?;
                    }
                }
                sample(&context, &locator, &mut o)?;
            }
            for i in 0..3 {
                let g = self.staged.grants[i].as_ref().ok_or(Failure::Identity)?;
                let loaded = self.staged.stores()[i]
                    .load_under_grant(g, OperationId(7 + i as u64))
                    .await
                    .map_err(Failure::Storage)?
                    .ok_or(Failure::Readback)?;
                if loaded != self.staged.bytes[i] {
                    return Err(Failure::Readback);
                }
                let read = self.staged.stores()[i]
                    .readback_under_grant(g, OperationId(10 + i as u64))
                    .await
                    .map_err(Failure::Storage)?;
                if read != loaded {
                    return Err(Failure::Readback);
                }
                for (j, g) in self.staged.grants.iter().enumerate() {
                    self.staged.stores()[j]
                        .check_live(g.as_ref().ok_or(Failure::Identity)?)
                        .map_err(Failure::Storage)?;
                }
                sample(&context, &locator, &mut o)?;
            }
            Ok(())
        }
        .await;
        if let Err(primary) = acquired {
            let cleanup = self.staged.retire().await;
            return Err(RestoreFailure { primary, cleanup });
        }
        let [requester, v4, store] = self.staged.stores.take().expect("owned successor stores");
        let g0 = self.staged.grants[0]
            .take()
            .expect("authenticated requester grant");
        let g1 = self.staged.grants[1]
            .take()
            .expect("authenticated V4 grant");
        let grant = self.staged.grants[2]
            .take()
            .expect("authenticated recovery grant");
        self.staged.retired = true;
        let raw = std::mem::take(&mut self.staged.bytes[2]);
        let mut out = Owner {
            store,
            context,
            state: self.state,
            grant,
            key: self.key,
            rng,
            digest: hash(&raw),
            raw,
            sequence: 12,
            now: o.now,
            until: o.until,
            generation: o.generation,
            poisoned: false,
            original: false,
            ready_effect: None,
            preparation_attempted: false,
            original_parent: None,
            funding: None,
            predecessors: Some([(requester, g0), (v4, g1)]),
        };
        if let Err(primary) = out.current() {
            let cleanup = out.retire_all().await;
            return Err(RestoreFailure { primary, cleanup });
        }
        Ok(out)
    }
}

impl<S: AsyncFencedStore, C: Context, R: CryptoRngCore> Owner<S, C, R> {
    fn check_deposit(&mut self, wow: &[u8]) -> Result<()> {
        self.current()?;
        let id = self
            .state
            .signed_deposit
            .as_ref()
            .ok_or(Failure::Reserved)?
            .transaction;
        self.state.capsule.check_deposit(wow, id)?;
        self.current()?;
        Ok(())
    }
    fn retain_initial_deposit(&mut self, wow: &[u8]) -> Result<()> {
        if self.state.deposit.is_empty() {
            let (stored, id, _) = self.state.capsule.deposit(wow)?;
            if id
                != self
                    .state
                    .signed_deposit
                    .as_ref()
                    .ok_or(Failure::Reserved)?
                    .transaction
            {
                return Err(Failure::Identity);
            }
            self.state.deposit = stored;
        }
        Ok(())
    }
}

/// No serialization, clone or JS getter. Only the fixed native dispatch host consumes it.
pub(super) struct DispatchEnvelope {
    pub(super) local_id: String,
    pub(super) kind: state::EffectKind,
    pub(super) digest: [u8; 32],
    bytes: Vec<u8>,
}
impl DispatchEnvelope {
    pub(super) fn into_wire(self) -> Vec<u8> {
        self.bytes
    }
}

pub(super) mod original_sealed {
    pub trait Sealed {}
}
pub(super) struct OriginalSnapshot {
    pub(super) wallet: [u8; 32],
    pub(super) session: [u8; 32],
    pub(super) graph: [u8; 32],
    pub(super) v4: [u8; 32],
    pub(super) msg4: [u8; 32],
    pub(super) now: u64,
}
/// Implemented only by the actual native original owner, never a caller verifier.
pub(super) trait OriginalParent: original_sealed::Sealed {
    fn observe_original(&self) -> Result<OriginalSnapshot>;
    fn original_active(&self) -> bool;
}
struct FundingFreshness {
    checked: u64,
    until: u64,
    digest: [u8; 32],
}
impl<S: AsyncFencedStore, C: Context, R: CryptoRngCore> Owner<S, C, R> {
    pub(super) fn attach_original(&mut self, parent: Rc<dyn OriginalParent>) -> Result<()> {
        if !self.original || self.original_parent.is_some() {
            return Err(Failure::Identity);
        }
        self.state
            .capsule
            .match_original(&parent.observe_original()?)?;
        self.original_parent = Some(parent);
        self.current()?;
        Ok(())
    }
    pub(super) fn funding_ltc_request(&mut self) -> Result<serde_json::Value> {
        self.require_original()?;
        let r = self.state.capsule.ltc_request(&self.state.anchor)?;
        self.require_original()?;
        Ok(r)
    }
    fn require_original(&mut self) -> Result<u64> {
        if !self.original || self.original_parent.is_none() {
            return Err(Failure::Reserved);
        }
        self.current()
    }
    pub(super) async fn recheck_funding(&mut self, raw: &str) -> Result<serde_json::Value> {
        let now = self.require_original()?;
        let (a, s) = self.state.capsule.open_original()?;
        let proof = follower_funding::recheck_at_anchor(&s, &a, raw, now, &self.state.anchor)?;
        if !proof.recovery_supported {
            return Err(Failure::Identity);
        }
        proof.check(self.require_original()?)?;
        let until = proof
            .checked
            .checked_add(30)
            .ok_or(Failure::Clock)?
            .min(self.state.capsule.first_exposure_cutoff()?);
        let digest = proof.binding;
        self.state.anchor = proof.anchor;
        self.funding = None;
        self.save().await?;
        let last = self.require_original()?;
        if last >= until {
            return Err(Failure::Clock);
        }
        self.funding = Some(FundingFreshness {
            checked: proof.checked,
            until,
            digest,
        });
        let out = serde_json::json!({"schema":1,"proofDigest32":hex::encode(digest),"observedAt":proof.checked.to_string(),"validUntil":until.to_string(),"checkpointDigest32":hex::encode(self.digest),"revision":self.state.revision.to_string()});
        self.funding_current()?;
        Ok(out)
    }
    /// One immutable projection between fresh original-owner funding observations.
    pub(super) fn funding_metadata(&mut self) -> Result<String> {
        self.funding_current()?;
        let out = self.state.metadata(self.digest)?;
        self.funding_current()?;
        Ok(out)
    }
    pub(super) fn funding_current(&mut self) -> Result<()> {
        let now = self.require_original()?;
        let f = self.funding.as_ref().ok_or(Failure::Reserved)?;
        if f.digest == [0; 32]
            || now < f.checked
            || now >= f.until
            || now >= self.state.capsule.first_exposure_cutoff()?
        {
            return Err(Failure::Clock);
        }
        Ok(())
    }
}

/// Cold archive authentication only. No store, fence, authoring object or freshness token.
/// The fixed browser consumer obtains root custody from the actual same-wallet import.
pub(super) fn authenticate_archive(
    root: Zeroizing<[u8; 32]>,
    locator: &RecoveryLocator,
    checkpoint: &[u8],
) -> Result<String> {
    let key = locator.recovery_key(&root);
    let state = state::State::decode(checkpoint, &key, locator)?;
    state.capsule.authenticate_archived(&root)?;
    drop(root);
    state.metadata(hash(checkpoint))
}

impl<S: AsyncFencedStore, C: Context, R: CryptoRngCore> Owner<S, C, R> {
    /// Bounded status after uncertainty. It does not clear poison or recreate a dispatch latch.
    pub(super) async fn observe_after_unknown(&mut self) -> Result<serde_json::Value> {
        if !self.poisoned {
            return Err(Failure::Reserved);
        }
        let o = self.context.observe()?;
        check(
            &o,
            &self.state.capsule.locator(),
            self.now,
            self.until,
            self.generation,
        )?;
        let id = self.next()?;
        let raw = self
            .store
            .open_observation(self.state.capsule.namespace(), id)
            .await
            .map_err(Failure::Storage)?;
        let observed = self.context.observe()?;
        check(
            &observed,
            &self.state.capsule.locator(),
            o.now,
            self.until,
            self.generation,
        )?;
        self.now = observed.now;
        let state = state::State::decode(&raw, &self.key, &self.state.capsule.locator())?;
        Ok(
            serde_json::json!({"schema":1,"kind":"follower-recovery-observation","metadataJson":state.metadata(hash(&raw))?,"claimStage":state.claim.as_ref().map(|c|if follower_claim::recovery_signed(c){"signed"}else{"started"}),"financialAuthority":false}),
        )
    }
}

#[derive(Debug)]
pub(super) struct CreateFailure {
    pub(super) primary: Failure,
    pub(super) cleanup: Option<CleanupFailure>,
}

struct ReadyEffect {
    kind: state::EffectKind,
    digest: [u8; 32],
    checked: u64,
    until: u64,
}
fn sample(context: &impl Context, locator: &RecoveryLocator, last: &mut Observation) -> Result<()> {
    let observation = context.observe()?;
    check(&observation, locator, last.now, last.until, last.generation)?;
    last.now = observation.now;
    Ok(())
}
impl<S: AsyncFencedStore, C: Context, R: CryptoRngCore> Owner<S, C, R> {
    pub(super) fn metadata(&mut self) -> Result<String> {
        self.current()?;
        let out = self.state.metadata(self.digest)?;
        self.current()?;
        Ok(out)
    }
    pub(super) fn authenticate_export(
        &mut self,
        locator: &RecoveryLocator,
        checkpoint: &[u8],
    ) -> Result<String> {
        self.current()?;
        if *locator != self.state.capsule.locator()
            || hash(checkpoint) != self.digest
            || checkpoint != self.raw
        {
            return Err(Failure::Readback);
        }
        let saved = state::State::decode(checkpoint, &self.key, locator)?;
        if saved.revision != self.state.revision {
            return Err(Failure::Revision);
        }
        let out = saved.metadata(hash(checkpoint))?;
        self.current()?;
        Ok(out)
    }
}

impl<S: AsyncFencedStore, C: Context, R: CryptoRngCore> Owner<S, C, R> {
    /// Public evidence coordinates from the actual associated and authenticated input.
    pub(super) fn wow_request(&mut self) -> Result<serde_json::Value> {
        self.current()?;
        let transaction = self
            .state
            .signed_deposit
            .as_ref()
            .ok_or(Failure::Reserved)?
            .transaction;
        let index = if self.state.deposit.is_empty() {
            None
        } else {
            let view =
                super::wow_settlement::Capsule::FollowerRefundSpend(&self.state.capsule).view();
            let input = super::wow_settlement::wow_deposit_evidence::restore_for_sweep(
                &view,
                &self.state.deposit,
            )?;
            if input.transaction() != transaction {
                return Err(Failure::Identity);
            }
            Some(input.global_index().to_string())
        };
        let prior = self
            .state
            .capsule
            .wow_anchor
            .as_ref()
            .map(|anchor| anchor.height.to_string());
        let out = serde_json::json!({"transaction32":hex::encode(transaction),"realGlobalIndex":index,"priorHeight":prior});
        self.current()?;
        Ok(out)
    }
    pub(super) async fn observe_deposit(&mut self, raw: &[u8]) -> Result<serde_json::Value> {
        self.current()?;
        self.check_deposit(raw)?;
        if self.state.deposit.is_empty() {
            self.retain_initial_deposit(raw)?;
            self.save().await?;
        }
        self.wow_request()
    }
}

impl<S: AsyncFencedStore, C: Context, R: CryptoRngCore> Owner<S, C, R> {
    /// Construct only the fixed source request for the retained sweep.
    #[allow(dead_code)]
    pub(super) fn sweep_inclusion_request(&mut self) -> Result<serde_json::Value> {
        self.current()?;
        let signed = self.state.wire(state::EffectKind::WowSweep)?;
        let view = super::wow_settlement::Capsule::FollowerRefundSpend(&self.state.capsule).view();
        let request = super::wow_settlement::wow_deposit_evidence::retained_sweep_request(&view, signed)?;
        self.current()?;
        Ok(request)
    }

    /// Verify the already retained sweep against a fresh selected-source frame.
    /// This proves neither the other chain's outcome nor consensus finality.
    #[allow(dead_code)]
    pub(super) fn observe_sweep_inclusion(&mut self, raw: &[u8]) -> Result<SweepInclusionObservation> {
        let checked_at = self.current()?;
        let signed = self.state.wire(state::EffectKind::WowSweep)?;
        let view = super::wow_settlement::Capsule::FollowerRefundSpend(&self.state.capsule).view();
        let proof = super::wow_settlement::wow_deposit_evidence::verify_retained_sweep_inclusion(&view, signed, raw)?;
        let locator = self.state.capsule.locator();
        let observation = SweepInclusionObservation {
            wallet: locator.wallet, scope: locator.scope, session: locator.session, graph: self.state.capsule.graph, capsule: locator.capsule,
            namespace: locator.namespace, checkpoint: self.digest, revision: self.state.revision,
            fence: self.grant.fence(), original_checkpoint: self.state.capsule.parent_digest,
            original_ltc_proof: self.state.capsule.original_ltc_proof, checked_at,
            wire: hash(signed), transaction: proof.transaction,
            source: proof.source_digest, tip_height: proof.tip_height, tip_hash: proof.tip_hash,
        };
        self.current()?;
        Ok(observation)
    }

    /// Reject an observation once its owner or authenticated checkpoint changes.
    /// Source freshness and the other chain still require independent checks.
    #[allow(dead_code)]
    pub(super) fn check_sweep_owner_binding(&mut self, observation: &SweepInclusionObservation) -> Result<()> {
        self.current()?;
        let locator = self.state.capsule.locator();
        if observation.wallet != locator.wallet || observation.scope != locator.scope
            || observation.session != locator.session || observation.graph != self.state.capsule.graph
            || observation.capsule != locator.capsule || observation.namespace != locator.namespace
            || observation.checkpoint != self.digest || observation.revision != self.state.revision
            || observation.fence != self.grant.fence()
            || observation.original_checkpoint != self.state.capsule.parent_digest
            || observation.original_ltc_proof != self.state.capsule.original_ltc_proof
            || observation.wire != hash(self.state.wire(state::EffectKind::WowSweep)?)
        { return Err(Failure::Identity); }
        self.current()?;
        Ok(())
    }

    /// Capture public confirmation evidence while the signed claim and its owner are current.
    pub(super) fn claim_credit_receipt(&mut self) -> Result<ClaimCreditReceipt> {
        self.current()?;
        let signed = self.state.wire(state::EffectKind::Claim)?;
        let signed_tx: bitcoin::Transaction = bitcoin::consensus::deserialize(signed).map_err(|_| Failure::Encoding)?;
        if bitcoin::consensus::serialize(&signed_tx) != signed { return Err(Failure::Identity); }
        let (original, state) = self.state.capsule.open_original()?;
        let (lock, terms, graph) = follower_claim::canonical_graph(&state, &original)?;
        if signed_tx.compute_txid() != graph.claim.compute_txid() || signed_tx.input.len() != 1
            || signed_tx.output.len() != 1 || signed_tx.output != graph.claim.output
            || signed_tx.input[0].previous_output != graph.claim.input[0].previous_output {
            return Err(Failure::Identity);
        }
        let prev = signed_tx.input[0].previous_output;
        if prev.txid != lock.transaction().compute_txid() { return Err(Failure::Identity); }
        let input = lock.transaction().output.get(prev.vout as usize).ok_or(Failure::Identity)?;
        if *input != terms.lock_output() { return Err(Failure::Identity); }
        let received = signed_tx.output[0].value.to_sat();
        let fee = input.value.to_sat().checked_sub(received).ok_or(Failure::Identity)?;
        if received == 0 || fee == 0 { return Err(Failure::Identity); }
        let receipt = ClaimCreditReceipt {
            anchor: self.state.anchor.clone(),
            transaction: signed_tx.compute_txid().to_string(),
            wire_digest: hash(signed),
            received,
            fee,
        };
        self.current()?;
        Ok(receipt)
    }

    fn wire_id(&self, kind: state::EffectKind, wire: &[u8]) -> Result<String> {
        if kind == state::EffectKind::WowSweep {
            let tx = super::wow_settlement::wow_deposit_evidence::parse_transaction_for(
                self.state.capsule.chain_pair().privacy, wire,
            )?;
            Ok(hex::encode(tx.hash()))
        } else {
            let tx: bitcoin::Transaction =
                bitcoin::consensus::deserialize(wire).map_err(|_| Failure::Encoding)?;
            Ok(tx.compute_txid().to_string())
        }
    }

    /// Exact cached effect data only; no wire or authoring capability leaves this projection.
    pub(super) fn economic_identity(&mut self, op: &EconomicMutation) -> Result<Option<(String, String)>> {
        let (EconomicMutation::Dispatch(kind) | EconomicMutation::Retry(kind)) = *op else {
            return Ok(None);
        };
        self.current()?;
        let wire = self.state.wire(kind)?;
        let digest = hex::encode(hash(wire));
        let local = self.wire_id(kind, wire)?;
        self.current()?;
        Ok(Some((digest, local)))
    }
}

/// Public facts only. This verifier has no wallet, store, signing or broadcast handle.
pub(super) struct ClaimCreditReceipt {
    anchor: ltc_evidence::LtcAnchor,
    transaction: String,
    wire_digest: [u8; 32],
    received: u64,
    fee: u64,
}
impl ClaimCreditReceipt {
    pub(super) fn observe(&self, raw: &[u8]) -> Result<serde_json::Value> {
        let (source, tip, _) = ltc_evidence::inspect_ltc_source(raw, Some(&self.anchor))?;
        let (status, confirmations) = match source.claim.as_ref() {
            None => ("waiting", 0),
            Some(row) => {
                if row.transaction != self.transaction
                    || hash(&ltc_evidence::bounded_hex(&row.raw, 100_000)?) != self.wire_digest
                {
                    return Err(Failure::Identity);
                }
                let checked = ltc_evidence::raw_transaction(row, tip.height, false)?;
                match checked.block_height {
                    None => ("waiting", 0),
                    Some(height) => {
                        let count = tip.height.checked_sub(ltc_evidence::decimal(&height)?).and_then(|n| n.checked_add(1)).ok_or(Failure::Clock)?;
                        (if count >= 6 { "verified" } else { "waiting" }, count)
                    }
                }
            }
        };
        Ok(serde_json::json!({"schema":1,"kind":"follower-ltc-claim-credit","status":status,
            "transaction32":self.transaction,"wireDigest32":hex::encode(self.wire_digest),"receivedAtoms":self.received.to_string(),
            "feeAtoms":self.fee.to_string(),"confirmations":confirmations,"minimumConfirmations":6,
            "chainTrust":"selected-backend-node","chainworkVerified":false,"financialAuthority":false}))
    }
}
