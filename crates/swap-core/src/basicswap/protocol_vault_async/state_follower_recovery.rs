//! Flat authenticated recovery state. Initial-deposit associations are immutable.
use super::{follower_recovery::*, *};
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Reservation {
    pub(super) operation: [u8; 32],
    pub(super) plan: [u8; 32],
    pub(super) purpose: [u8; 32],
}
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct SignedDeposit {
    pub(super) transaction: [u8; 32],
    pub(super) wire: [u8; 32],
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct State {
    version: u8,
    pub(super) revision: u64,
    pub(super) capsule: RecoveryCapsule,
    pub(super) reservation: Option<Reservation>,
    pub(super) signed_deposit: Option<SignedDeposit>,
    pub(super) anchor: ltc_evidence::LtcAnchor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) deadline_observation: Option<super::deadline_observation::DeadlineObservation>,
    pub(super) claim: Option<follower_claim::StoredClaim>,
    pub(super) refund_spend: Vec<u8>,
    pub(super) sweep_started: bool,
    #[serde(with = "super::follower_recovery::sealed_bytes")]
    pub(super) deposit: Zeroizing<Vec<u8>>,
    #[serde(with = "super::follower_recovery::sealed_bytes")]
    pub(super) sweep_prepared: Zeroizing<Vec<u8>>,
    pub(super) sweep_signed: Vec<u8>,
    pub(super) swipe_prepared: Vec<u8>,
    pub(super) swipe_signed: Vec<u8>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) refund_signed: Vec<u8>,
    pub(super) effects: Vec<Effect>,
    #[serde(skip)]
    metadata_projection: Option<MetadataProjection>,
}
struct MetadataProjection {
    capsule: [u8; 32],
    inputs: [u8; 32],
    msg4: [u8; 32],
    target: [u8; 32],
}
impl MetadataProjection {
    // Only constructors following full capsule authentication may seed the cache.
    fn capture(capsule: &RecoveryCapsule) -> Result<Self> {
        let (original, state) = capsule.open_original()?;
        Ok(Self {
            capsule: capsule.digest(),
            inputs: capsule.metadata_input_digest()?,
            msg4: state.lock_spend.as_ref().ok_or(Failure::Identity)?.binding,
            target: follower_funding::target(&state, &original)?.digest()?,
        })
    }
}
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
pub(super) enum EffectKind {
    Claim,
    WowSweep,
    Swipe,
    Refund,
}
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
pub(super) enum Outcome {
    Intent,
    Submitted,
    Unknown,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Effect {
    kind: EffectKind,
    digest: [u8; 32],
    outcome: Outcome,
    #[serde(default, skip_serializing_if = "is_zero")]
    attempts: u64,
}
fn is_zero(value: &u64) -> bool { *value == 0 }
impl State {
    pub(super) fn new(capsule: RecoveryCapsule) -> Result<Self> {
        capsule.validate()?;
        let metadata_projection = Some(MetadataProjection::capture(&capsule)?);
        let anchor = ltc_evidence::LtcAnchor {
            height: capsule.original_anchor.height,
            hash: capsule.original_anchor.hash,
            source: capsule.original_anchor.source,
        };
        Ok(Self {
            version: 1,
            revision: 0,
            capsule,
            reservation: None,
            signed_deposit: None,
            anchor,
            deadline_observation: None,
            claim: None,
            refund_spend: Vec::new(),
            sweep_started: false,
            deposit: Zeroizing::new(Vec::new()),
            sweep_prepared: Zeroizing::new(Vec::new()),
            sweep_signed: Vec::new(),
            swipe_prepared: Vec::new(),
            swipe_signed: Vec::new(),
            refund_signed: Vec::new(),
            effects: Vec::new(),
            metadata_projection,
        })
    }
    pub(super) fn validate(&self) -> Result<()> {
        self.capsule.validate()?;
        if !matches!(self.version, 1 | 2)
            || self.revision == 0
            || self.anchor.source != self.capsule.original_anchor.source
            || self.anchor.height < self.capsule.original_anchor.height
            || (self.anchor.height == self.capsule.original_anchor.height
                && self.anchor.hash != self.capsule.original_anchor.hash)
            || self.signed_deposit.is_some() && self.reservation.is_none()
            || (!self.swipe_signed.is_empty() && self.swipe_prepared.is_empty())
            || (self.sweep_started && self.sweep_prepared.is_empty())
            || self.effects.len() > if self.version == 1 { 3 } else { 4 }
            || (self.version == 1 && !self.refund_signed.is_empty())
            || (!self.refund_signed.is_empty() && (self.signed_deposit.is_none() || self.deposit.is_empty()))
        {
            return Err(Failure::Identity);
        }
        if let Some(r) = &self.reservation {
            if [r.operation, r.plan, r.purpose].contains(&[0; 32]) {
                return Err(Failure::Identity);
            }
        }
        if let Some(d) = &self.signed_deposit {
            if d.transaction == [0; 32] || d.wire == [0; 32] {
                return Err(Failure::Identity);
            }
        }
        if !self.deposit.is_empty()
            && self.capsule.stored_deposit_transaction(&self.deposit)?
                != self
                    .signed_deposit
                    .as_ref()
                    .ok_or(Failure::Reserved)?
                    .transaction
        {
            return Err(Failure::Identity);
        }
        if (self.claim.is_some()
            || !self.swipe_prepared.is_empty()
            || !self.sweep_prepared.is_empty())
            && self.deposit.is_empty()
        {
            return Err(Failure::Identity);
        }
        if let Some(c) = &self.claim {
            self.capsule.validate_claim(c)?;
        }
        if !self.swipe_prepared.is_empty() {
            self.capsule
                .validate_swipe(&self.swipe_prepared, &self.swipe_signed)?;
        }
        if !self.sweep_prepared.is_empty() {
            if !self.sweep_started {
                return Err(Failure::Identity);
            }
            let proof = self.capsule.refund_spend_wire(&self.refund_spend)?;
            self.capsule.validate_sweep(
                &proof,
                &self.deposit,
                &self.sweep_prepared,
                &self.sweep_signed,
            )?;
        } else if !self.sweep_signed.is_empty() || !self.refund_spend.is_empty() {
            return Err(Failure::Identity);
        }
        if !self.refund_signed.is_empty() {
            self.capsule.validate_retained_refund(&self.refund_signed)?;
        }
        for (i, e) in self.effects.iter().enumerate() {
            if (self.version == 1 && e.attempts != 0) || (self.version == 2 && e.attempts == 0)
                || (self.version == 1 && e.kind == EffectKind::Refund)
                || self.effects[..i].iter().any(|p| p.kind == e.kind)
                || hash(self.wire(e.kind)?) != e.digest
            {
                return Err(Failure::Identity);
            }
        }
        Ok(())
    }
    pub(super) fn reserve_once(&mut self, r: Reservation) -> Result<()> {
        if [r.operation, r.plan, r.purpose].contains(&[0; 32]) {
            return Err(Failure::Identity);
        }
        match &self.reservation {
            None => {
                self.reservation = Some(r);
                Ok(())
            }
            Some(old) if old == &r => Ok(()),
            _ => Err(Failure::Reserved),
        }
    }
    pub(super) fn signed_deposit_once(&mut self, d: SignedDeposit) -> Result<()> {
        if self.reservation.is_none() || d.transaction == [0; 32] || d.wire == [0; 32] {
            return Err(Failure::Identity);
        }
        match &self.signed_deposit {
            None => {
                self.signed_deposit = Some(d);
                Ok(())
            }
            Some(old) if old == &d => Ok(()),
            _ => Err(Failure::Reserved),
        }
    }
    pub(super) fn wire(&self, kind: EffectKind) -> Result<&[u8]> {
        let b = match kind {
            EffectKind::Claim => {
                follower_claim::recovery_wire(self.claim.as_ref().ok_or(Failure::Reserved)?)?
            }
            EffectKind::WowSweep => &self.sweep_signed,
            EffectKind::Swipe => &self.swipe_signed,
            EffectKind::Refund => &self.refund_signed,
        };
        if b.is_empty() {
            return Err(Failure::Reserved);
        }
        Ok(b)
    }
    pub(super) fn begin_effect(&mut self, kind: EffectKind) -> Result<[u8; 32]> {
        let digest = hash(self.wire(kind)?);
        if self.effects.iter().any(|e| e.kind == kind) {
            return Err(Failure::Reserved);
        }
        self.effects.push(Effect {
            kind,
            digest,
            outcome: Outcome::Intent,
            attempts: if self.version == 1 { 0 } else { 1 },
        });
        Ok(digest)
    }
    /// Migrate authenticated V1 state only when the fixed retry/refund lane is used.
    pub(super) fn migrate_v2(&mut self) -> Result<()> {
        if self.version == 1 {
            self.version = 2;
            for effect in &mut self.effects { effect.attempts = 1; }
        }
        if self.version != 2 { return Err(Failure::Identity); }
        Ok(())
    }
    /// Reopen only the exact retained wire; no preparation or signing is performed.
    pub(super) fn retry_effect(&mut self, kind: EffectKind) -> Result<[u8; 32]> {
        let digest = hash(self.wire(kind)?);
        let index = self.effects.iter().position(|e| e.kind == kind).ok_or(Failure::Reserved)?;
        let prior = &self.effects[index];
        if prior.digest != digest { return Err(Failure::Identity); }
        let attempts = (if self.version == 1 { 1 } else { prior.attempts }).checked_add(1).ok_or(Failure::Revision)?;
        self.migrate_v2()?;
        self.effects[index].attempts = attempts;
        self.effects[index].outcome = Outcome::Intent;
        Ok(digest)
    }
    pub(super) fn dispatch_intent(&self, kind: EffectKind, digest: [u8; 32]) -> bool {
        self.effects.iter().any(|effect| {
            effect.kind == kind && effect.digest == digest && effect.outcome == Outcome::Intent
        })
    }
    pub(super) fn finish_effect(&mut self, kind: EffectKind, outcome: Outcome) -> Result<()> {
        let e = self
            .effects
            .iter_mut()
            .find(|e| e.kind == kind)
            .ok_or(Failure::Reserved)?;
        if e.outcome != Outcome::Intent || outcome == Outcome::Intent {
            return Err(Failure::Reserved);
        }
        e.outcome = outcome;
        Ok(())
    }
    pub(super) fn encode(
        &mut self,
        key: &[u8; 32],
        rng: &mut impl CryptoRngCore,
    ) -> Result<Vec<u8>> {
        self.revision = self.revision.checked_add(1).ok_or(Failure::Revision)?;
        self.validate()?;
        checkpoint::encode(self, key, &aad(&self.capsule.locator()), rng).map_err(|e| match e {
            checkpoint::CodecError::Entropy => Failure::Entropy,
            _ => Failure::Encoding,
        })
    }
    pub(super) fn decode(raw: &[u8], key: &[u8; 32], locator: &RecoveryLocator) -> Result<Self> {
        let mut s: Self =
            checkpoint::decode(raw, key, &aad(locator)).map_err(|_| Failure::Encoding)?;
        if s.capsule.locator() != *locator {
            return Err(Failure::Identity);
        }
        s.validate()?;
        s.metadata_projection = Some(MetadataProjection::capture(&s.capsule)?);
        Ok(s)
    }
    pub(super) fn metadata(&self, checkpoint: [u8; 32]) -> Result<String> {
        let projection = self.metadata_projection.as_ref().ok_or(Failure::Identity)?;
        if projection.capsule != self.capsule.digest()
            || projection.inputs != self.capsule.metadata_input_digest()?
        {
            return Err(Failure::Identity);
        }
        if let Some(value)=&self.deadline_observation { value.check(&self.anchor)?; }
        let r=self.reservation.as_ref().map(|r|serde_json::json!({"operation32":hex::encode(r.operation),"planDigest32":hex::encode(r.plan),"purposeDigest32":hex::encode(r.purpose)}));
        let d=self.signed_deposit.as_ref().map(|d|serde_json::json!({"transaction32":hex::encode(d.transaction),"wireDigest32":hex::encode(d.wire)}));
        owned_follower_recovery::canonical_json(
            &super::deadline_observation::metadata(serde_json::json!({"schema":1,"kind":"follower-recovery","wallet32":hex::encode(self.capsule.wallet),"session32":hex::encode(self.capsule.session),"graph32":hex::encode(self.capsule.graph),
            "source32":hex::encode(self.capsule.policy.source),"artifact32":hex::encode(self.capsule.policy.artifact),"v4Digest32":hex::encode(self.capsule.parent_digest),"v4Revision":self.capsule.parent_revision.to_string(),"msg4Receipt32":hex::encode(projection.msg4),
            "baseCapsuleDigest32":hex::encode(self.capsule.digest()),"checkpointDigest32":hex::encode(checkpoint),"revision":self.revision.to_string(),"policyDigest32":hex::encode(hash(&serde_json::to_vec(&self.capsule.policy).map_err(|_|Failure::Encoding)?)),"watchReceiptDigest32":hex::encode(self.capsule.watch_digest()),"targetDigest32":hex::encode(projection.target),"originalLtcProof32":hex::encode(self.capsule.original_ltc_proof),"c1":r,"signedDeposit":d}), self.deadline_observation.as_ref())?,
        )
    }
}
fn aad(l: &RecoveryLocator) -> Vec<u8> {
    let mut b = b"Smirk/native-follower/recovery-checkpoint/v1\0".to_vec();
    b.extend(l.wallet);
    b.extend(l.session);
    b.extend(l.capsule);
    b.extend(l.namespace);
    b
}
