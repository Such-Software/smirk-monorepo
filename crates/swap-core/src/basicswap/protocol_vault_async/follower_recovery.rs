//! Fixed recovery custody. Historical messages never authorize initial funding.
use super::materializer::ProtocolMessaging;
use super::wow_settlement::{self, wow_deposit_evidence};
use super::*;
use bitcoin::{
    consensus::{deserialize, serialize},
    hashes::Hash,
    Transaction, Witness,
};
use curve25519_dalek::{constants::ED25519_BASEPOINT_POINT, scalar::Scalar as EdScalar};

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct RecoveryPolicy {
    pub(super) source: [u8; 32],
    pub(super) artifact: [u8; 32],
    pub(super) wallet: [u8; 32],
    pub(super) wow_destination: String,
    pub(super) per_weight: u64,
    pub(super) mask: u64,
    pub(super) max_fee: u64,
    pub(super) restore_origin: u64,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct WatchAcknowledgement {
    pub(super) preparation: [u8; 32],
    pub(super) address: String,
    pub(super) restore_origin: u64,
    pub(super) start: u64,
    pub(super) scanned: u64,
    pub(super) tip: u64,
    pub(super) tip_hash: [u8; 32],
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct WowAnchor {
    pub(super) height: u64,
    pub(super) hash: [u8; 32],
}
pub(super) struct JointCustody {
    pub(super) view: Zeroizing<[u8; 32]>,
    pub(super) spend: Zeroizing<[u8; 32]>,
    pub(super) peer: [u8; 32],
    pub(super) joint_spend: [u8; 32],
    pub(super) joint_view: [u8; 32],
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RecoveryCapsule {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pair: Option<crate::basicswap::chain_pair::ChainPair>,
    version: u8,
    pub(super) wallet: [u8; 32],
    scope: [u8; 32],
    pub(super) session: [u8; 32],
    pub(super) graph: [u8; 32],
    msg4: [u8; 32],
    message_until: u64,
    original_checked: u64,
    admission: admission::RecoveryAdmission,
    messaging: super::super::outbox::RecoveryMessagingRecord,
    #[serde(with = "sealed_bytes")]
    v4: Zeroizing<Vec<u8>>,
    protocol_key: Zeroizing<[u8; 32]>,
    pub(super) policy: RecoveryPolicy,
    watch: WatchAcknowledgement,
    pub(super) parent_revision: u64,
    pub(super) parent_digest: [u8; 32],
    pub(super) original_ltc_proof: [u8; 32],
    pub(super) original_anchor: ltc_evidence::LtcAnchor,
    fresh_ltc_raw: String,
    fresh_ltc_checked: u64,
    pub(super) wow_view: Zeroizing<[u8; 32]>,
    pub(super) wow_spend: Zeroizing<[u8; 32]>,
    pub(super) wow_peer_spend32: [u8; 32],
    pub(super) wow_joint_spend32: [u8; 32],
    pub(super) wow_joint_view32: [u8; 32],
    pub(super) wow_amount: u64,
    pub(super) wow_destination: String,
    pub(super) wow_fee_rate: u64,
    pub(super) wow_fee_mask: u64,
    pub(super) wow_max_fee: u64,
    pub(super) wow_min_confirmations: u32,
    pub(super) wow_restore_origin: u64,
    pub(super) wow_anchor: Option<WowAnchor>,
}
impl RecoveryPolicy {
    /// The refund destination must be a mainnet address of the pair's privacy coin: WOW
    /// (66 bytes, two-byte prefix) or XMR (65 bytes, one-byte prefix). Settlement parses the
    /// same destination with the same pair-aware parser, so admission and sweep agree.
    pub(super) fn check(
        &self,
        target: &follower_funding::Target,
        privacy: crate::basicswap::chain_pair::PrivacyAsset,
    ) -> Result<()> {
        wow_settlement::parse_destination_for(privacy, &self.wow_destination)
            .map_err(|_| Failure::Identity)?;
        if self.source == [0; 32]
            || self.artifact == [0; 32]
            || self.wallet == [0; 32]
            || self.per_weight == 0
            || self.mask == 0
            || self.max_fee == 0
            || self.max_fee >= target.amount
            || self.per_weight.checked_mul(1000).ok_or(Failure::Identity)? > target.fee_rate_ceiling
        {
            return Err(Failure::Identity);
        }
        Ok(())
    }
    pub(super) fn preparation(
        &self,
        session: [u8; 32],
        graph: [u8; 32],
        parent: [u8; 32],
    ) -> Result<[u8; 32]> {
        let mut h = Sha256::new();
        h.update(b"Smirk/native-follower/recovery-preparation/v1\0");
        h.update(session);
        h.update(graph);
        h.update(parent);
        h.update(serde_json::to_vec(self).map_err(|_| Failure::Encoding)?);
        Ok(h.finalize().into())
    }
}
#[cfg(test)]
std::thread_local! {
    static ORIGINAL_OPEN_CALLS: core::cell::Cell<u64> = const { core::cell::Cell::new(0) };
}
#[cfg(test)]
pub(super) fn original_open_calls(reset: bool) -> u64 {
    ORIGINAL_OPEN_CALLS.with(|calls| {
        let count = calls.get();
        if reset {
            calls.set(0);
        }
        count
    })
}
impl RecoveryCapsule {
    pub(super) fn chain_pair(&self) -> crate::basicswap::chain_pair::ChainPair { self.pair.unwrap_or_default() }
    fn issue(
        checkpoint: OriginalCheckpoint<'_>,
        policy: RecoveryPolicy,
        watch: WatchAcknowledgement,
        fresh: follower_funding::FreshLtcProof,
        now: u64,
    ) -> Result<Self> {
        let OriginalCheckpoint {
            admission: a,
            saved_admission: admission,
            messaging,
            state,
            v4,
            protocol_key,
            scope,
        } = checkpoint;
        fresh.check(now)?;
        if !fresh.recovery_supported {
            return Err(Failure::Protocol(super::super::Error(
                "recovery LTC roles unavailable",
            )));
        }
        let target = follower_funding::target(state, a)?;
        policy.check(&target, a.chain_pair().privacy)?;
        if target.digest()? != fresh.target.digest()? || state.follower_claim.is_some() {
            return Err(Failure::Identity);
        }
        let parent_digest = hash(&v4);
        let prep = policy.preparation(a.session.digest(), state.bound.graph, parent_digest)?;
        if watch.preparation != prep
            || watch.address != target.address
            || watch.restore_origin != policy.restore_origin
            || watch.start > watch.restore_origin
            || watch.scanned < watch.restore_origin
            || watch.scanned > watch.tip
            || watch.scanned == 0
            || watch.tip_hash == [0; 32]
        {
            return Err(Failure::Identity);
        }
        let keys = state.own.recovery_joint(&state.bound)?;
        let pair = a.chain_pair();
        let out = Self {
            pair: (!pair.is_legacy()).then_some(pair),
            version: if a.reverse_bid().is_some() {2} else {1},
            wallet: policy.wallet,
            scope,
            session: a.session.digest(),
            graph: state.bound.graph,
            msg4: state.lock_spend.as_ref().ok_or(Failure::Identity)?.binding,
            message_until: state
                .lock_spend
                .as_ref()
                .ok_or(Failure::Identity)?
                .valid_until,
            original_checked: a.checked_at,
            admission,
            messaging,
            v4: Zeroizing::new(v4),
            protocol_key,
            policy: policy.clone(),
            watch,
            parent_revision: state.revision,
            parent_digest,
            original_ltc_proof: fresh.binding,
            original_anchor: fresh.anchor,
            fresh_ltc_raw: fresh.raw,
            fresh_ltc_checked: fresh.checked,
            wow_view: keys.view,
            wow_spend: keys.spend,
            wow_peer_spend32: keys.peer,
            wow_joint_spend32: keys.joint_spend,
            wow_joint_view32: keys.joint_view,
            wow_amount: target.amount,
            wow_destination: policy.wow_destination,
            wow_fee_rate: policy.per_weight,
            wow_fee_mask: policy.mask,
            wow_max_fee: policy.max_fee,
            wow_min_confirmations: 10,
            wow_restore_origin: policy.restore_origin,
            wow_anchor: None,
        };
        out.validate()?;
        Ok(out)
    }
    pub(super) fn digest(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(if self.version==2 {b"Smirk/reverse-maker-follower/recovery-capsule/v1\0".as_slice()}
            else {b"Smirk/native-follower/recovery-capsule/v1\0".as_slice()});
        h.update(self.session);
        h.update(self.graph);
        h.update(self.parent_digest);
        h.update(self.original_ltc_proof);
        h.update(
            self.policy
                .preparation(self.session, self.graph, self.parent_digest)
                .expect("validated policy"),
        );
        h.update(serde_json::to_vec(&self.watch).expect("bounded watch acknowledgement"));
        h.finalize().into()
    }
    pub(super) fn namespace(&self) -> Namespace {
        let mut h = Sha256::new();
        h.update(b"Smirk/native-follower/recovery-namespace/v1\0");
        h.update(self.digest());
        Namespace(h.finalize().into())
    }
    pub(super) fn locator(&self) -> RecoveryLocator {
        RecoveryLocator {
            wallet: self.wallet,
            scope: self.scope,
            session: self.session,
            capsule: self.digest(),
            namespace: self.namespace().0,
            #[cfg(feature="basicswap-owned-reverse")]
            reverse_origin: (self.version==2).then_some(ReverseRecoveryOrigin::MakerFollower),
        }
    }
    /// Binds every immutable capsule input without retaining serialized custody.
    pub(super) fn metadata_input_digest(&self) -> Result<[u8; 32]> {
        // Hash the original checkpoint bytes directly instead of encoding each byte as JSON.
        let original = (
            self.v4.len(),
            <[u8; 32]>::from(Sha256::digest(self.v4.as_slice())),
        );
        let inputs = (
            (
                &self.version,
                &self.wallet,
                &self.scope,
                &self.session,
                &self.graph,
                &self.msg4,
                &self.message_until,
                &self.original_checked,
            ),
            (
                &self.admission,
                &self.messaging,
                &original,
                &self.protocol_key,
            ),
            (
                &self.policy,
                &self.watch,
                &self.parent_revision,
                &self.parent_digest,
                &self.original_ltc_proof,
                &self.original_anchor,
                &self.fresh_ltc_raw,
                &self.fresh_ltc_checked,
            ),
            (
                &self.wow_view,
                &self.wow_spend,
                &self.wow_peer_spend32,
                &self.wow_joint_spend32,
                &self.wow_joint_view32,
                &self.wow_amount,
                &self.wow_destination,
                &self.wow_fee_rate,
                &self.wow_fee_mask,
                &self.wow_max_fee,
                &self.wow_min_confirmations,
                &self.wow_restore_origin,
            ),
        );
        // wow_anchor is mutable chain evidence, validated outside this projection.
        let mut encoded = Zeroizing::new(Vec::new());
        serde_json::to_writer(&mut *encoded, &inputs).map_err(|_| Failure::Encoding)?;
        let mut digest = Sha256::new();
        digest.update(b"Smirk/native-follower/metadata-inputs/v1\0");
        digest.update(encoded.as_slice());
        Ok(digest.finalize().into())
    }
    pub(super) fn open_original(
        &self,
    ) -> Result<(admission::AdmittedPreBid, state_refund_bundle::State)> {
        #[cfg(test)]
        ORIGINAL_OPEN_CALLS.with(|calls| calls.set(calls.get() + 1));
        let a = self.admission.restore().map_err(Failure::Protocol)?;
        let messages = self.messaging.restore(&a).map_err(Failure::Protocol)?;
        let state =
            state_refund_bundle::decode_with_messages(&self.v4, &self.protocol_key, &a, &messages)?;
        Ok((a, state))
    }
    pub(super) fn validate(&self) -> Result<()> {
        let (a, state) = self.open_original()?;
        let target = follower_funding::target(&state, &a)?;
        self.policy.check(&target, a.chain_pair().privacy)?;
        let keys = state.own.recovery_joint(&state.bound)?;
        let fresh =
            follower_funding::recheck(&state, &a, &self.fresh_ltc_raw, self.fresh_ltc_checked)?;
        if fresh.binding != self.original_ltc_proof
            || !fresh.recovery_supported
            || fresh.anchor.source != self.original_anchor.source
            || fresh.anchor.height != self.original_anchor.height
            || fresh.anchor.hash != self.original_anchor.hash
        {
            return Err(Failure::Identity);
        }
        if self.chain_pair() != a.chain_pair() || self.pair.is_some_and(crate::basicswap::chain_pair::ChainPair::is_legacy)
            || self.version != if a.reverse_bid().is_some() {2} else {1}
            || self.scope != a.route.scope
            || self.session != a.session.digest()
            || self.graph != state.bound.graph
            || self.msg4 != state.lock_spend.as_ref().ok_or(Failure::Identity)?.binding
            || self.message_until
                != state
                    .lock_spend
                    .as_ref()
                    .ok_or(Failure::Identity)?
                    .valid_until
            || self.original_checked != a.checked_at
            || self.wallet != self.policy.wallet
            || self.wallet != self.admission.wallet()
            || self.parent_revision != state.revision
            || self.parent_digest != hash(&self.v4)
            || self.wow_amount != target.amount
            || self.wow_destination != self.policy.wow_destination
            || self.wow_fee_rate != self.policy.per_weight
            || self.wow_fee_mask != self.policy.mask
            || self.wow_max_fee != self.policy.max_fee
            || self.wow_view != keys.view
            || self.wow_spend != keys.spend
            || self.wow_peer_spend32 != keys.peer
            || self.wow_joint_spend32 != keys.joint_spend
            || self.wow_joint_view32 != keys.joint_view
            || self.wow_min_confirmations != 10
            || self.wow_restore_origin != self.policy.restore_origin
            || self.watch.preparation
                != self
                    .policy
                    .preparation(self.session, self.graph, self.parent_digest)?
            || self.watch.address != target.address
            || self.watch.restore_origin != self.policy.restore_origin
            || self.watch.start > self.watch.restore_origin
            || self.watch.scanned < self.watch.restore_origin
            || self.watch.scanned > self.watch.tip
            || self.watch.scanned == 0
            || self.watch.tip_hash == [0; 32]
        {
            return Err(Failure::Identity);
        }
        Ok(())
    }
    pub(super) fn messaging(
        &self,
        a: &admission::AdmittedPreBid,
    ) -> Result<super::super::outbox::RecoveryMessaging<'_>> {
        self.messaging.restore(a).map_err(Failure::Protocol)
    }
    pub(super) fn deposit(&mut self, raw: &[u8]) -> Result<(Zeroizing<Vec<u8>>, [u8; 32], u64)> {
        let d = wow_deposit_evidence::admit(&self.settlement_view(), raw)?;
        let anchor = d.anchor();
        let id = d.transaction();
        let index = d.global_index();
        let stored = Zeroizing::new(d.stored_bytes());
        self.wow_anchor = Some(WowAnchor {
            height: anchor.height,
            hash: anchor.hash,
        });
        Ok((stored, id, index))
    }
    pub(super) fn prepare_sweep(
        &self,
        proof: &VerifiedRefundSpend,
        raw: &[u8],
        entropy: Zeroizing<[u8; 64]>,
    ) -> Result<Zeroizing<Vec<u8>>> {
        let d = wow_deposit_evidence::admit(&self.settlement_view(), raw)?;
        Ok(wow_settlement::prepare(
            &self.settlement_view(),
            &proof.settlement_view(),
            &d,
            raw,
            entropy,
        )?
        .encode())
    }
    pub(super) fn sign_sweep(
        &self,
        proof: &VerifiedRefundSpend,
        stored: &[u8],
        prepared: &[u8],
        revision: u64,
        readback: owned_follower_recovery::AuthenticatedReadback,
    ) -> Result<(Vec<u8>, [u8; 32])> {
        if !readback.permits(
            self.digest(),
            state_follower_recovery::EffectKind::WowSweep,
            hash(prepared),
        ) {
            return Err(Failure::Readback);
        }
        let p = wow_settlement::PreparedWowSweep::decode(
            &self.settlement_view(),
            &proof.settlement_view(),
            stored,
            prepared,
        )?;
        let seal = PreparedSweepSeal {
            capsule: self.digest(),
            prep_digest: p.digest(),
            revision,
        };
        let signed = wow_settlement::sign_exact(
            &self.settlement_view(),
            &proof.settlement_view(),
            &seal.settlement_view(),
            p,
        )?;
        Ok((signed.bytes, signed.transaction))
    }
}
#[cfg(feature="basicswap-owned-reverse")]
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
enum ReverseRecoveryOrigin {
    #[serde(rename="reverse-maker-follower-v1")]
    MakerFollower,
}
#[cfg(feature="basicswap-owned-reverse")]
fn exact_reverse_origin<'de,D:serde::Deserializer<'de>>(deserializer:D)->core::result::Result<Option<ReverseRecoveryOrigin>,D::Error> {
    ReverseRecoveryOrigin::deserialize(deserializer).map(Some)
}
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct RecoveryLocator {
    #[serde(rename = "wallet32", with = "locator_hex32")]
    pub(super) wallet: [u8; 32],
    #[serde(rename = "scope32", with = "locator_hex32")]
    pub(super) scope: [u8; 32],
    #[serde(rename = "session32", with = "locator_hex32")]
    pub(super) session: [u8; 32],
    #[serde(rename = "capsule32", with = "locator_hex32")]
    pub(super) capsule: [u8; 32],
    #[serde(rename = "namespace32", with = "locator_hex32")]
    pub(super) namespace: [u8; 32],
    #[cfg(feature="basicswap-owned-reverse")]
    #[serde(rename="reverseOrigin",default,skip_serializing_if="Option::is_none",deserialize_with="exact_reverse_origin")]
    reverse_origin: Option<ReverseRecoveryOrigin>,
}
impl RecoveryLocator {
    /// Provisional routing only. State decode must compare the authenticated capsule locator.
    pub(super) fn original_namespace(&self)->Namespace {
        let mut h=Sha256::new();
        #[cfg(feature="basicswap-owned-reverse")]
        if self.reverse_origin.is_some(){h.update(b"Smirk/reverse-maker-follower/protocol-namespace/v1\0");h.update(self.session);return Namespace(h.finalize().into());}
        h.update(b"Smirk/protocol-vault/async-namespace/v2\0");h.update(self.session);Namespace(h.finalize().into())
    }
    pub(super) fn recovery_key(&self,root:&[u8;32])->Zeroizing<[u8;32]> {
        #[cfg(feature="basicswap-owned-reverse")]
        if self.reverse_origin.is_some(){return super::reverse_owner_keys::follower_recovery_protector(root,self.wallet,self.scope,self.session);}
        requester_owner_keys::recovery_protector(root,self.wallet,self.scope,self.session)
    }
}
pub(super) struct PreparedSweepSeal {
    pub(super) capsule: [u8; 32],
    pub(super) prep_digest: [u8; 32],
    pub(super) revision: u64,
}
pub(in crate::basicswap) struct RefundSpendExtraction {
    capsule: [u8; 32],
    transaction: [u8; 32],
    digest: [u8; 32],
    adaptor: Zeroizing<Vec<u8>>,
    signer: [u8; 33],
    peer: [u8; 33],
    peer_ed: [u8; 32],
    message: [u8; 32],
    observed: Zeroizing<Vec<u8>>,
}
pub(in crate::basicswap) struct VerifiedRefundSpend {
    pub(super) capsule: [u8; 32],
    pub(super) claim_txid: [u8; 32],
    pub(super) claim_digest: [u8; 32],
    pub(super) peer_spend: Zeroizing<[u8; 32]>,
}
type RefundSpendParts<'a> = (&'a [u8], &'a [u8; 33], &'a [u8; 33], &'a [u8; 32], &'a [u8]);
impl RefundSpendExtraction {
    pub(in crate::basicswap) fn parts(&self) -> RefundSpendParts<'_> {
        (
            &self.adaptor,
            &self.signer,
            &self.peer,
            &self.message,
            &self.observed,
        )
    }
    pub(in crate::basicswap) fn accept(
        self,
        mut scalar: Zeroizing<[u8; 32]>,
    ) -> super::super::Result<VerifiedRefundSpend> {
        scalar.reverse();
        let ed = Zeroizing::new(
            Option::<EdScalar>::from(EdScalar::from_canonical_bytes(*scalar))
                .ok_or(super::super::Error("refund share outside Ed25519 domain"))?,
        );
        if *ed == EdScalar::ZERO
            || (ED25519_BASEPOINT_POINT * *ed).compress().to_bytes() != self.peer_ed
        {
            return Err(super::super::Error(
                "refund share differs from original DLEAG point",
            ));
        }
        Ok(VerifiedRefundSpend {
            capsule: self.capsule,
            claim_txid: self.transaction,
            claim_digest: self.digest,
            peer_spend: scalar,
        })
    }
}

/// Token minted only from a durable exact Started swipe readback.
pub(super) struct SwipeSeal {
    message: [u8; 32],
    prior_message: [u8; 32],
    prior: Vec<u8>,
    claim: Option<([u8; 32], Vec<u8>)>,
}
pub(super) struct SwipeSigning {
    key: Zeroizing<[u8; 32]>,
    seal: SwipeSeal,
}
type SwipeParts<'a> = (
    &'a [u8; 32],
    &'a [u8; 32],
    &'a [u8; 32],
    &'a [u8],
    Option<(&'a [u8; 32], &'a [u8])>,
);
impl SwipeSigning {
    pub(super) fn from_custody(key: &[u8], public: &[u8], seal: SwipeSeal) -> Result<Self> {
        let key: Zeroizing<[u8; 32]> =
            Zeroizing::new(key.try_into().map_err(|_| Failure::Identity)?);
        if SigningKey::from_slice(&*key)
            .map_err(|_| Failure::Identity)?
            .verifying_key()
            .to_sec1_point(true)
            .as_bytes()
            != public
        {
            return Err(Failure::Identity);
        }
        Ok(Self { key, seal })
    }
    pub(super) fn parts(&self) -> SwipeParts<'_> {
        (
            &self.key,
            &self.seal.message,
            &self.seal.prior_message,
            &self.seal.prior,
            self.seal.claim.as_ref().map(|(m, s)| (m, s.as_slice())),
        )
    }
}
fn strip(tx: &Transaction) -> Result<Vec<u8>> {
    let mut t = tx.clone();
    for i in &mut t.input {
        if !i.script_sig.is_empty() {
            return Err(Failure::Identity);
        }
        i.witness = Witness::new();
    }
    Ok(serialize(&t))
}
fn source_shape(
    raw: &ltc_evidence::RawLtcObservation,
    tx: &Transaction,
    which: &ltc_evidence::RawTransaction,
) -> Result<()> {
    if let Some(i) = &which.inclusion {
        if raw
            .tip
            .headers
            .iter()
            .any(|h| h.height == i.height && h.hex != i.header)
        {
            return Err(Failure::Identity);
        }
    }
    if which.transaction != tx.compute_txid().to_string() {
        return Err(Failure::Identity);
    }
    Ok(())
}
pub(super) struct RecoveryChain {
    pub(super) source: ltc_evidence::RawLtcObservation,
    pub(super) anchor: ltc_evidence::LtcAnchor,
    pub(super) mtp: u64,
}
impl RecoveryCapsule {
    pub(super) fn chain(
        &self,
        raw: &[u8],
        prior: &ltc_evidence::LtcAnchor,
    ) -> Result<RecoveryChain> {
        if prior.source != self.original_anchor.source || prior.height < self.original_anchor.height
        {
            return Err(Failure::Identity);
        }
        let (source, anchor, mtp) = ltc_evidence::inspect_ltc_source(raw, Some(prior))?;
        if source.refund_spend.is_none() || source.swipe.is_none() {
            return Err(Failure::Protocol(super::super::Error(
                "recovery LTC roles unavailable",
            )));
        }
        Ok(RecoveryChain {
            source,
            anchor,
            mtp,
        })
    }
    pub(super) fn deadline_observation(&self, chain: &RecoveryChain, now: u64) -> Result<super::deadline_observation::DeadlineObservation> {
        let (original, state) = self.open_original()?;
        let (_, _, graph) = follower_claim::canonical_graph(&state, &original)?;
        let lock = chain.source.lock.as_ref().ok_or(Failure::Reserved)?;
        let lock = ltc_evidence::raw_transaction(lock, chain.anchor.height, true)?;
        let refund = chain.source.refund.as_ref().map(|v| ltc_evidence::raw_transaction(v, chain.anchor.height, true)).transpose()?;
        let tip=ltc_evidence::LtcTip { height:chain.anchor.height.to_string(),median_time:chain.mtp.to_string() };
        Ok(super::deadline_observation::DeadlineObservation::capture(&chain.anchor,&tip,&lock,refund.as_ref(),
            ltc_evidence::csv_seconds(graph.refund.input[0].sequence)?,
            super::deadline_observation::SecondDelay::Time(ltc_evidence::csv_seconds(graph.swipe.input[0].sequence)?),Some(now)))
    }
    pub(super) fn verify_lock_branch(&self, chain: &RecoveryChain) -> Result<u64> {
        let (a, state) = self.open_original()?;
        let (lock, _, graph) = follower_claim::canonical_graph(&state, &a)?;
        let raw = chain.source.lock.as_ref().ok_or(Failure::Reserved)?;
        let checked = ltc_evidence::raw_transaction(raw, chain.anchor.height, true)?;
        let tx = ltc_evidence::source_transaction(&checked)?;
        source_shape(&chain.source, &tx, raw)?;
        if strip(&tx)? != serialize(lock.transaction())
            || chain.source.refund.is_some()
            || chain.source.claim.is_some()
            || chain
                .source
                .refund_spend
                .as_ref()
                .is_some_and(Option::is_some)
            || chain.source.swipe.as_ref().is_some_and(Option::is_some)
            || !ltc_evidence::positive_unspent(
                &chain.source.unspent.lock,
                &tx,
                graph_lock_index(&state, &a)?,
            )?
        {
            return Err(Failure::Reserved);
        }
        let (_, birth) = ltc_evidence::confirmed(
            &checked,
            &ltc_evidence::LtcTip {
                height: chain.anchor.height.to_string(),
                median_time: chain.mtp.to_string(),
            },
            6,
        )?;
        birth
            .checked_add(ltc_evidence::csv_seconds(graph.refund.input[0].sequence)?)
            .and_then(|expiry| expiry.checked_sub(chain.mtp))
            .and_then(|remaining| remaining.checked_sub(ltc_evidence::RELEASE_MARGIN_SECONDS))
            .filter(|remaining| *remaining > 0)
            .ok_or(Failure::Clock)
    }
    /// Rebuild the one refund authorized by the original sealed graph; no new signature.
    fn retained_refund(&self) -> Result<Vec<u8>> {
        let (original, state) = self.open_original()?;
        let (_, terms, graph) = follower_claim::canonical_graph(&state, &original)?;
        plain_refund::verify(&state.bound.kal, &state.bound.sighash, &state.bound.leader_signature)?;
        plain_refund::verify(&state.own.public, &state.bound.sighash, &state.plain)?;
        let mut refund = graph.refund;
        refund.input.first_mut().ok_or(Failure::Identity)?.witness = Witness::from_slice(&[
            &[][..], state.bound.leader_signature.as_slice(), state.plain.as_slice(), terms.lock_script().as_bytes(),
        ]);
        Ok(serialize(&refund))
    }
    pub(super) fn validate_retained_refund(&self, wire: &[u8]) -> Result<()> {
        if wire != self.retained_refund()?.as_slice() { return Err(Failure::Identity); }
        Ok(())
    }
    /// Fixed post-first-CSV recovery branch; selected-node data is not chainwork proof.
    pub(super) fn mature_refund(&self, chain: &RecoveryChain) -> Result<Vec<u8>> {
        let (original, state) = self.open_original()?;
        let (lock, _, graph) = follower_claim::canonical_graph(&state, &original)?;
        let raw = chain.source.lock.as_ref().ok_or(Failure::Reserved)?;
        let checked = ltc_evidence::raw_transaction(raw, chain.anchor.height, true)?;
        let tx = ltc_evidence::source_transaction(&checked)?;
        source_shape(&chain.source, &tx, raw)?;
        if strip(&tx)? != serialize(lock.transaction()) || chain.source.claim.is_some() || chain.source.refund.is_some()
            || chain.source.refund_spend.as_ref().is_some_and(Option::is_some)
            || chain.source.swipe.as_ref().is_some_and(Option::is_some)
            || !ltc_evidence::positive_unspent(&chain.source.unspent.lock, &tx, graph_lock_index(&state, &original)?)? {
            return Err(Failure::Reserved);
        }
        let (_, birth) = ltc_evidence::confirmed(&checked, &ltc_evidence::LtcTip {
            height: chain.anchor.height.to_string(), median_time: chain.mtp.to_string(),
        }, 6)?;
        let maturity = birth.checked_add(ltc_evidence::csv_seconds(graph.refund.input[0].sequence)?).ok_or(Failure::Clock)?;
        if chain.mtp < maturity { return Err(Failure::Clock); }
        self.retained_refund()
    }
    fn checked_refund(
        &self,
        chain: &RecoveryChain,
    ) -> Result<(
        admission::AdmittedPreBid,
        state_refund_bundle::State,
        super::super::ltc_graph::Terms,
        super::super::ltc_graph::Graph,
        ltc_evidence::LtcTransaction,
    )> {
        if chain.source.claim.is_some() {
            return Err(Failure::Reserved);
        }
        let (a, state) = self.open_original()?;
        let (expected_lock, terms, graph) = follower_claim::canonical_graph(&state, &a)?;
        let raw = chain.source.refund.as_ref().ok_or(Failure::Reserved)?;
        let checked = ltc_evidence::raw_transaction(raw, chain.anchor.height, true)?;
        let tx = ltc_evidence::source_transaction(&checked)?;
        source_shape(&chain.source, &tx, raw)?;
        let w = tx.input.first().ok_or(Failure::Identity)?.witness.to_vec();
        if strip(&tx)? != serialize(&graph.refund)
            || w.len() != 4 || !w[0].is_empty() || w[3] != terms.lock_script().as_bytes()
        {
            return Err(Failure::Identity);
        }
        let prevout = expected_lock.transaction().output.get(usize::try_from(tx.input[0].previous_output.vout).map_err(|_| Failure::Identity)?)
            .ok_or(Failure::Identity)?;
        super::observed_witness::verify_peer(&tx, &terms.lock_script(), prevout, &state.bound.kal, &w[1])?;
        super::observed_witness::verify_peer(&tx, &terms.lock_script(), prevout, &state.own.public, &w[2])?;
        let tip = ltc_evidence::LtcTip {
            height: chain.anchor.height.to_string(),
            median_time: chain.mtp.to_string(),
        };
        let (refund_height, refund_birth) = ltc_evidence::confirmed(&checked, &tip, 6)?;
        let lock_raw = chain.source.lock.as_ref().ok_or(Failure::Reserved)?;
        let lock_checked = ltc_evidence::raw_transaction(lock_raw, chain.anchor.height, true)?;
        let lock_tx = ltc_evidence::source_transaction(&lock_checked)?;
        if strip(&lock_tx)? != serialize(expected_lock.transaction()) {
            return Err(Failure::Identity);
        }
        source_shape(&chain.source, &lock_tx, lock_raw)?;
        let (lock_height, lock_birth) = ltc_evidence::confirmed(&lock_checked, &tip, 6)?;
        if refund_height <= lock_height
            || refund_birth
                < lock_birth
                    .checked_add(ltc_evidence::csv_seconds(graph.refund.input[0].sequence)?)
                    .ok_or(Failure::Clock)?
        {
            return Err(Failure::Clock);
        }
        Ok((a, state, terms, graph, checked))
    }
    pub(super) fn refund_spend(&self, chain: &RecoveryChain) -> Result<VerifiedRefundSpend> {
        let (a, state, terms, graph, refund) = self.checked_refund(chain)?;
        let raw = chain
            .source
            .refund_spend
            .as_ref()
            .and_then(Option::as_ref)
            .ok_or(Failure::Reserved)?;
        let checked = ltc_evidence::raw_transaction(raw, chain.anchor.height, false)?;
        let tx = ltc_evidence::source_transaction(&checked)?;
        source_shape(&chain.source, &tx, raw)?;
        let w = tx.input.first().ok_or(Failure::Identity)?.witness.to_vec();
        if strip(&tx)? != serialize(&graph.refund_spend)
            || w.len() != 5
            || !w[0].is_empty()
            || !super::observed_witness::true_branch_selector(&w[3])
            || w[4] != terms.refund_script().as_bytes()
            || chain.source.swipe.as_ref().is_some_and(Option::is_some)
        {
            return Err(Failure::Identity);
        }
        let tip = ltc_evidence::LtcTip {
            height: chain.anchor.height.to_string(),
            median_time: chain.mtp.to_string(),
        };
        let (spend_height, _) = ltc_evidence::confirmed(&checked, &tip, 6)?;
        let (refund_height, _) = ltc_evidence::confirmed(&refund, &tip, 6)?;
        if spend_height <= refund_height {
            return Err(Failure::Clock);
        }
        let (lock, _, _) = follower_claim::canonical_graph(&state, &a)?;
        let m = graph.sighashes(&lock, &terms).map_err(Failure::Protocol)?[1];
        if m != state.bound.adaptor_sighash {
            return Err(Failure::Identity);
        }
        let prevout = graph.refund.output.get(usize::try_from(tx.input[0].previous_output.vout).map_err(|_| Failure::Identity)?).ok_or(Failure::Identity)?;
        super::observed_witness::verify_peer(&tx, &terms.refund_script(), prevout, &state.bound.kal, &w[1])?;
        // The following extraction verifies the adaptor-derived witness against
        // its exact ALL message, nonce commitment, signer and original share.
        let token = RefundSpendExtraction {
            capsule: self.digest(),
            transaction: tx.compute_txid().to_byte_array(),
            digest: hash(&serialize(&tx)),
            adaptor: Zeroizing::new(state.adaptor.to_vec()),
            signer: state
                .own
                .public
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            peer: state
                .bound
                .y
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            peer_ed: state.bound.peer_q,
            message: m,
            observed: Zeroizing::new(w[2].clone()),
        };
        super::super::otves_arithmetic::extract_follower_refund_spend(token)
            .map_err(Failure::Protocol)
    }
    pub(super) fn swipe_recipe(&self, chain: &RecoveryChain) -> Result<Vec<u8>> {
        let (a, state, terms, graph, refund) = self.checked_refund(chain)?;
        let refund_tx = ltc_evidence::source_transaction(&refund)?;
        if !ltc_evidence::positive_unspent(&chain.source.unspent.refund, &refund_tx, 0)?
            || chain
                .source
                .refund_spend
                .as_ref()
                .is_some_and(Option::is_some)
            || chain.source.swipe.as_ref().is_some_and(Option::is_some)
        {
            return Err(Failure::Reserved);
        }
        let birth = ltc_evidence::decimal(
            refund
                .previous_median_time
                .as_ref()
                .ok_or(Failure::Reserved)?,
        )?;
        let delay = ltc_evidence::csv_seconds(graph.swipe.input[0].sequence)?;
        if chain.mtp < birth.checked_add(delay).ok_or(Failure::Clock)? {
            return Err(Failure::Clock);
        }
        let (lock, _, _) = follower_claim::canonical_graph(&state, &a)?;
        let m = graph.sighashes(&lock, &terms).map_err(Failure::Protocol)?[2];
        if m == state.bound.sighash || m == state.bound.adaptor_sighash {
            return Err(Failure::Identity);
        }
        Ok(serialize(&graph.swipe))
    }
    pub(super) fn sign_swipe(
        &self,
        unsigned: &[u8],
        claim: Option<&follower_claim::StoredClaim>,
        readback: owned_follower_recovery::AuthenticatedReadback,
    ) -> Result<Vec<u8>> {
        if !readback.permits(
            self.digest(),
            state_follower_recovery::EffectKind::Swipe,
            hash(unsigned),
        ) {
            return Err(Failure::Readback);
        }
        let (a, state) = self.open_original()?;
        let (lock, terms, graph) = follower_claim::canonical_graph(&state, &a)?;
        if serialize(&graph.swipe) != unsigned {
            return Err(Failure::Identity);
        }
        let m = graph.sighashes(&lock, &terms).map_err(Failure::Protocol)?[2];
        let seal = SwipeSeal {
            message: m,
            prior_message: state.bound.sighash,
            prior: state.plain.to_vec(),
            claim: match claim {
                Some(c) => follower_claim::recovery_plain_signature(c)?,
                None => follower_claim::retained_plain_signature(&state)?,
            },
        };
        let token = state.own.recovery_swipe(seal)?;
        let signature = plain_refund::sign_follower_swipe(&token)?;
        plain_refund::verify(&state.own.public, &m, &signature)?;
        let mut tx = graph.swipe;
        tx.input[0].witness =
            Witness::from_slice(&[signature.as_slice(), &[], terms.refund_script().as_bytes()]);
        Ok(serialize(&tx))
    }
    pub(super) fn ltc_request(&self, prior: &ltc_evidence::LtcAnchor) -> Result<serde_json::Value> {
        let (a, s) = self.open_original()?;
        let (lock, terms, g) = follower_claim::canonical_graph(&s, &a)?;
        Ok(
            serde_json::json!({"lock_txid":lock.transaction().compute_txid().to_string(),"lock_script_pubkey":hex::encode(terms.lock_script().to_p2wsh().as_bytes()),
            "refund_txid":g.refund.compute_txid().to_string(),"refund_script_pubkey":hex::encode(terms.refund_script().to_p2wsh().as_bytes()),"claim_txid":g.claim.compute_txid().to_string(),
            "refund_spend_txid":g.refund_spend.compute_txid().to_string(),"swipe_txid":g.swipe.compute_txid().to_string(),
            "prior_tip_height":prior.height.to_string(),"prior_tip_hash":bitcoin::BlockHash::from_byte_array(prior.hash).to_string()}),
        )
    }
}
fn graph_lock_index(
    state: &state_refund_bundle::State,
    a: &admission::AdmittedPreBid,
) -> Result<u32> {
    let (_, _, g) = follower_claim::canonical_graph(state, a)?;
    Ok(g.refund.input[0].previous_output.vout)
}

impl RecoveryCapsule {
    // This check reads the authenticated original but grants no economic action. The real
    // prepare path repeats message, graph, adaptor, time and chain verification.
    pub(super) fn release_for_trade(&self, frame: &[u8]) -> Result<bool> {
        if frame.is_empty() || frame.len() > super::super::MAX_EVENT_BYTES { return Err(Failure::Encoding); }
        let (admission, state) = self.open_original()?;
        let event: super::super::envelope::Event = serde_json::from_slice(frame).map_err(|_| Failure::Encoding)?;
        let messaging = self.messaging(&admission)?;
        match messaging.verify_stored_release(&admission, frame, event.created_at) {
            Ok(release) => Ok(release.metadata.sender == admission.session.leader_messaging
                && release.metadata.recipient == admission.session.follower_messaging
                && release.metadata.route_signer == admission.session.leader_route
                && release.payload.bid == state.bound.bid),
            Err(super::super::Error("SMSG authentication failed")) => Ok(false),
            Err(error) => Err(Failure::Protocol(error)),
        }
    }
    pub(super) fn claim_started(&self, frame: &[u8]) -> Result<follower_claim::StoredClaim> {
        let (a, s) = self.open_original()?;
        follower_claim::recovery_start(&s, &a, &self.messaging(&a)?, frame)
    }
    pub(super) fn claim_complete(
        &self,
        record: &follower_claim::StoredClaim,
        readback: owned_follower_recovery::AuthenticatedReadback,
        prior_swipe: &[u8],
    ) -> Result<follower_claim::StoredClaim> {
        if !readback.permits(
            self.digest(),
            state_follower_recovery::EffectKind::Claim,
            follower_claim::recovery_record_digest(record)?,
        ) {
            return Err(Failure::Readback);
        }
        let (a, s) = self.open_original()?;
        record.validate(&s, &a)?;
        record.validate_transcript(&a, &self.messaging(&a)?)?;
        let signed = follower_claim::recovery_complete(&s, &a, record)?;
        if !prior_swipe.is_empty() {
            let (lock, terms, g) = follower_claim::canonical_graph(&s, &a)?;
            self.validate_swipe(&serialize(&g.swipe), prior_swipe)?;
            let tx: Transaction = deserialize(prior_swipe).map_err(|_| Failure::Encoding)?;
            let (m, signature) =
                follower_claim::recovery_plain_signature(&signed)?.ok_or(Failure::Identity)?;
            s.own.recovery_nonce_pair(
                &g.sighashes(&lock, &terms).map_err(Failure::Protocol)?[2],
                tx.input[0].witness.iter().next().ok_or(Failure::Identity)?,
                &m,
                &signature,
            )?;
        }
        Ok(signed)
    }
    pub(super) fn validate_claim(&self, record: &follower_claim::StoredClaim) -> Result<()> {
        let (a, s) = self.open_original()?;
        record.validate(&s, &a)?;
        record.validate_transcript(&a, &self.messaging(&a)?)?;
        Ok(())
    }
}

impl RecoveryCapsule {
    pub(super) fn watch_digest(&self) -> [u8; 32] {
        hash(&serde_json::to_vec(&self.watch).expect("bounded watch acknowledgement"))
    }
    pub(super) fn refund_spend_body(&self, chain: &RecoveryChain) -> Result<Vec<u8>> {
        self.refund_spend(chain)?;
        ltc_evidence::bounded_hex(
            &chain
                .source
                .refund_spend
                .as_ref()
                .and_then(Option::as_ref)
                .ok_or(Failure::Reserved)?
                .raw,
            100_000,
        )
    }
    /// Revalidates stored cryptographic history. Only the fresh-chain path admits new preparation.
    pub(super) fn refund_spend_wire(&self, wire: &[u8]) -> Result<VerifiedRefundSpend> {
        if wire.is_empty() || wire.len() > 100_000 {
            return Err(Failure::Encoding);
        }
        let tx: Transaction = deserialize(wire).map_err(|_| Failure::Encoding)?;
        if serialize(&tx) != wire {
            return Err(Failure::Identity);
        }
        let (a, s) = self.open_original()?;
        let (lock, terms, g) = follower_claim::canonical_graph(&s, &a)?;
        let w = tx.input.first().ok_or(Failure::Identity)?.witness.to_vec();
        if strip(&tx)? != serialize(&g.refund_spend)
            || w.len() != 5
            || !w[0].is_empty()
            || !super::observed_witness::true_branch_selector(&w[3])
            || w[4] != terms.refund_script().as_bytes()
        {
            return Err(Failure::Identity);
        }
        let m = g.sighashes(&lock, &terms).map_err(Failure::Protocol)?[1];
        if m != s.bound.adaptor_sighash {
            return Err(Failure::Identity);
        }
        let prevout = g.refund.output.get(usize::try_from(tx.input[0].previous_output.vout).map_err(|_| Failure::Identity)?).ok_or(Failure::Identity)?;
        super::observed_witness::verify_peer(&tx, &terms.refund_script(), prevout, &s.bound.kal, &w[1])?;
        // The following extraction verifies the adaptor-derived witness against
        // its exact ALL message, nonce commitment, signer and original share.
        let token = RefundSpendExtraction {
            capsule: self.digest(),
            transaction: tx.compute_txid().to_byte_array(),
            digest: hash(wire),
            adaptor: Zeroizing::new(s.adaptor.to_vec()),
            signer: s
                .own
                .public
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            peer: s
                .bound
                .y
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            peer_ed: s.bound.peer_q,
            message: m,
            observed: Zeroizing::new(w[2].clone()),
        };
        super::super::otves_arithmetic::extract_follower_refund_spend(token)
            .map_err(Failure::Protocol)
    }
    pub(super) fn validate_swipe(&self, prepared: &[u8], signed: &[u8]) -> Result<()> {
        let (a, s) = self.open_original()?;
        let (lock, terms, g) = follower_claim::canonical_graph(&s, &a)?;
        if serialize(&g.swipe) != prepared {
            return Err(Failure::Identity);
        }
        if signed.is_empty() {
            return Ok(());
        }
        let tx: Transaction = deserialize(signed).map_err(|_| Failure::Encoding)?;
        if serialize(&tx) != signed || strip(&tx)? != prepared {
            return Err(Failure::Identity);
        }
        let w = tx.input[0].witness.to_vec();
        if w.len() != 3 || !w[1].is_empty() || w[2] != terms.refund_script().as_bytes() {
            return Err(Failure::Identity);
        }
        plain_refund::verify(
            &s.own.public,
            &g.sighashes(&lock, &terms).map_err(Failure::Protocol)?[2],
            &w[0],
        )?;
        Ok(())
    }
    pub(super) fn validate_sweep(
        &self,
        proof: &VerifiedRefundSpend,
        deposit: &[u8],
        prepared: &[u8],
        signed: &[u8],
    ) -> Result<()> {
        if signed.is_empty() {
            wow_settlement::PreparedWowSweep::decode(
                &self.settlement_view(),
                &proof.settlement_view(),
                deposit,
                prepared,
            )?;
        } else {
            let tx = wow_deposit_evidence::parse_transaction_for(self.chain_pair().privacy, signed)?;
            wow_settlement::validate_cached(
                &self.settlement_view(),
                &proof.settlement_view(),
                deposit,
                prepared,
                signed,
                &tx.hash(),
            )?;
        }
        Ok(())
    }
}

impl RecoveryCapsule {
    pub(super) fn check_initial_exposure(&self, now: u64) -> Result<()> {
        if now < self.original_checked || now >= self.first_exposure_cutoff()? {
            return Err(Failure::Clock);
        }
        Ok(())
    }
}
pub(super) async fn capture<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
    request: CaptureRequest,
) -> Result<PublicResult> {
    let CaptureRequest {
        policy,
        watch,
        messaging,
        raw,
        wallet,
        backend,
        offer_digest,
        scope,
    } = request;
    load_current(a, e).await?;
    let now = a.guard(e)?;
    let v = e.v4_mut()?;
    let proof = follower_funding::recheck(&v.state, &v.original.admission, &raw, now)?;
    let id = a.id()?;
    let response = a
        .store
        .readback_under_grant(e.grant.as_ref().ok_or(Failure::Identity)?, id)
        .await;
    let bytes = a.resumed(e, id, response)?;
    if e.revision != Some(hash(&bytes)) {
        return Err(Failure::Readback);
    }
    let key = Zeroizing::new(*e.protector);
    let now = a.guard(e)?;
    proof.check(now)?;
    let v = e.v4_mut()?;
    let original = &v.original.admission;
    if policy.wallet != wallet {
        return Err(Failure::Identity);
    }
    let saved = admission::RecoveryAdmission::capture(original, wallet, backend, offer_digest)
        .map_err(Failure::Protocol)?;
    let recovery_key =
        recovery_key_from_protocol(&key, wallet, &original.session);
    let capsule = RecoveryCapsule::issue(
        OriginalCheckpoint {
            admission: original,
            saved_admission: saved,
            messaging,
            state: &v.state,
            v4: bytes,
            protocol_key: key,
            scope,
        },
        policy,
        watch,
        proof,
        now,
    )?;

    capsule.check_initial_exposure(a.guard(e)?)?;
    Ok(PublicResult::RecoveryIssued(Box::new(
        owned_follower_recovery::Issued {
            capsule,
            key: recovery_key,
        },
    )))
}

#[cfg(test)]
impl RecoveryCapsule {
    pub(super) fn test_wow_evidence(&self, ring: bool) -> Vec<u8> {
        wow_deposit_evidence::synthetic_capsule_evidence(&self.settlement_view(), ring)
    }
}

#[cfg(test)]
mod policy_destination_tests {
    use super::*;
    use crate::basicswap::chain_pair::PrivacyAsset;
    fn address(prefix: &[u8]) -> String {
        let spend = (ED25519_BASEPOINT_POINT * EdScalar::from(7u64)).compress().to_bytes();
        let view = (ED25519_BASEPOINT_POINT * EdScalar::from(11u64)).compress().to_bytes();
        let mut bytes = prefix.to_vec();
        bytes.extend(spend);
        bytes.extend(view);
        monero_base58::encode_check(bytes)
    }
    fn policy(destination: String) -> RecoveryPolicy {
        RecoveryPolicy {
            source: [1; 32],
            artifact: [2; 32],
            wallet: [3; 32],
            wow_destination: destination,
            per_weight: 20,
            mask: 10_000,
            max_fee: 500_000_000,
            restore_origin: 3_200_000,
        }
    }
    // Live BTC/XMR run 2 (release tip 4ec61464): the XMR refund destination failed the
    // WOW-only prefix check with Failure::Identity, which surfaced as the catch-all
    // "follower original association differs" before any watch request was sent.
    #[test]
    fn recovery_policy_admits_the_pair_privacy_coin_refund_destination() {
        // 0.0011 XMR in atoms; the stock BasicSwap XMR fee ceiling is far above 20 * 1000.
        let target = follower_funding::test_public_target(address(&[18]), 1_100_000_000, 1_000_000);
        for prefix in [&[18u8][..], &[42]] {
            let p = policy(address(prefix));
            assert!(p.check(&target, PrivacyAsset::Monero).is_ok(), "XMR prefix {prefix:?}");
            assert!(p.check(&target, PrivacyAsset::Wownero) == Err(Failure::Identity));
        }
        for prefix in [&[0xb2u8, 0x20][..], &[0xb0, 0x5f]] {
            let p = policy(address(prefix));
            assert!(p.check(&target, PrivacyAsset::Wownero).is_ok(), "WOW prefix {prefix:?}");
            assert!(p.check(&target, PrivacyAsset::Monero) == Err(Failure::Identity));
        }
        // Integrated, testnet or noncanonical encodings stay refused for both coins.
        for prefix in [&[19u8][..], &[53], &[0x35, 0x0a]] {
            let p = policy(address(prefix));
            assert!(p.check(&target, PrivacyAsset::Monero).is_err());
            assert!(p.check(&target, PrivacyAsset::Wownero).is_err());
        }
        // The non-address bounds are unchanged.
        let mut p = policy(address(&[18]));
        p.max_fee = target.amount;
        assert!(p.check(&target, PrivacyAsset::Monero).is_err());
        let mut p = policy(address(&[18]));
        p.per_weight = 1_001;
        assert!(p.check(&target, PrivacyAsset::Monero).is_err());
    }
}

mod locator_hex32 {
    use serde::{Deserialize, Deserializer, Serializer};
    pub fn serialize<S: Serializer>(v: &[u8; 32], s: S) -> core::result::Result<S::Ok, S::Error> {
        s.serialize_str(&hex::encode(v))
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(
        d: D,
    ) -> core::result::Result<[u8; 32], D::Error> {
        let text = String::deserialize(d)?;
        if text.len() != 64
            || !text
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(serde::de::Error::custom("recovery locator encoding"));
        }
        hex::decode(text)
            .map_err(|_| serde::de::Error::custom("recovery locator encoding"))?
            .try_into()
            .map_err(|_| serde::de::Error::custom("recovery locator length"))
    }
}

pub(in crate::basicswap) mod sealed_bytes {
    use super::Zeroizing;
    use base64::Engine;
    use serde::{Deserialize, Deserializer, Serializer};
    pub fn serialize<S: Serializer>(
        bytes: &Zeroizing<Vec<u8>>,
        s: S,
    ) -> core::result::Result<S::Ok, S::Error> {
        let encoded =
            Zeroizing::new(base64::engine::general_purpose::STANDARD.encode(bytes.as_slice()));
        s.serialize_str(&encoded)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(
        d: D,
    ) -> core::result::Result<Zeroizing<Vec<u8>>, D::Error> {
        let text = Zeroizing::new(String::deserialize(d)?);
        if text.len() > super::checkpoint::MAX_CHECKPOINT_BYTES * 2 {
            return Err(serde::de::Error::custom("recovery component bound"));
        }
        let bytes = Zeroizing::new(
            base64::engine::general_purpose::STANDARD
                .decode(text.as_bytes())
                .map_err(|_| serde::de::Error::custom("recovery component encoding"))?,
        );
        if bytes.len() > super::checkpoint::MAX_CHECKPOINT_BYTES
            || Zeroizing::new(base64::engine::general_purpose::STANDARD.encode(bytes.as_slice()))
                != text
        {
            return Err(serde::de::Error::custom("recovery component encoding"));
        }
        Ok(bytes)
    }
}

pub(super) struct CaptureRequest {
    pub(super) policy: RecoveryPolicy,
    pub(super) watch: WatchAcknowledgement,
    pub(super) messaging: super::super::outbox::RecoveryMessagingRecord,
    pub(super) raw: String,
    pub(super) wallet: [u8; 32],
    pub(super) backend: [u8; 32],
    pub(super) offer_digest: [u8; 32],
    pub(super) scope: [u8; 32],
}

impl RecoveryCapsule {
    pub(super) fn first_exposure_cutoff(&self) -> Result<u64> {
        self.message_until
            .checked_sub(ltc_evidence::completion_budget_seconds(self.chain_pair()))
            .ok_or(Failure::Clock)
    }
}

impl RecoveryCapsule {
    pub(super) fn authenticate_predecessors(
        &self,
        root: &[u8; 32],
        requester: &[u8],
        v4: &[u8],
    ) -> Result<()> {
        let original = self.admission.restore().map_err(Failure::Protocol)?;
        let key = self.original_outbox_key(root)?;
        self.messaging
            .authenticate_current(requester, &key, &original)
            .map_err(Failure::Protocol)?;
        if hash(v4) != self.parent_digest || v4 != self.v4.as_slice() {
            return Err(Failure::Readback);
        }
        state_refund_bundle::decode_with_messages(
            v4,
            &self.protocol_key,
            &original,
            &self.messaging(&original)?,
        )?;
        Ok(())
    }
    pub(super) fn predecessor_namespaces(&self) -> Result<[Namespace; 3]> {
        let original = self.admission.restore().map_err(Failure::Protocol)?;
        Ok([
            Namespace(self.scope),
            state_v2::namespace(&original.session),
            self.namespace(),
        ])
    }
}

/// Consumed only by the fixed private Watch host call, never a JS key getter.
pub(super) struct RecoveryWatchRequest {
    pub(super) preparation: [u8; 32],
    pub(super) address: String,
    pub(super) joint_view: Zeroizing<[u8; 32]>,
    pub(super) restore_origin: u64,
}

impl RecoveryCapsule {
    pub(super) fn check_deposit(&self, raw: &[u8], transaction: [u8; 32]) -> Result<()> {
        let d = wow_deposit_evidence::admit(&self.settlement_view(), raw)?;
        if d.transaction() != transaction {
            return Err(Failure::Identity);
        }
        Ok(())
    }
    pub(super) fn stored_deposit_transaction(&self, stored: &[u8]) -> Result<[u8; 32]> {
        Ok(wow_deposit_evidence::restore_for_sweep(&self.settlement_view(), stored)?.transaction())
    }
}

struct OriginalCheckpoint<'a> {
    admission: &'a admission::AdmittedPreBid,
    saved_admission: admission::RecoveryAdmission,
    messaging: super::super::outbox::RecoveryMessagingRecord,
    state: &'a state_refund_bundle::State,
    v4: Vec<u8>,
    protocol_key: Zeroizing<[u8; 32]>,
    scope: [u8; 32],
}

impl RecoveryCapsule {
    pub(super) fn match_original(
        &self,
        o: &owned_follower_recovery::OriginalSnapshot,
    ) -> Result<()> {
        if o.wallet != self.wallet
            || o.session != self.session
            || o.graph != self.graph
            || o.v4 != self.parent_digest
            || o.msg4 != self.msg4
        {
            return Err(Failure::Identity);
        }
        Ok(())
    }
}

impl RecoveryCapsule {
    pub(super) fn authenticate_archived(&self, root: &[u8; 32]) -> Result<()> {
        let original = self.admission.restore().map_err(Failure::Protocol)?;
        let key = self.original_outbox_key(root)?;
        self.messaging
            .authenticate_archived(&key, &original)
            .map_err(Failure::Protocol)?;
        let actual = recovery_key_from_protocol(&self.protocol_key,self.wallet,&original.session);
        let expected = self.recovery_key_from_root(root,&original)?;
        if actual != expected {
            return Err(Failure::Identity);
        }
        self.validate()
    }
}

impl RecoveryCapsule {
    fn settlement_view(&self) -> wow_settlement::SettlementCapsule<'_> {
        wow_settlement::Capsule::FollowerRefundSpend(self).view()
    }
}
impl VerifiedRefundSpend {
    fn settlement_view(&self) -> wow_settlement::VerifiedClaim<'_> {
        wow_settlement::Share::FollowerRefundSpend(self).view()
    }
}
impl PreparedSweepSeal {
    fn settlement_view(&self) -> wow_settlement::PreparedSweepSeal<'_> {
        wow_settlement::Seal::FollowerRefundSpend(self).view()
    }
}


/// Key routing is derived from authenticated native history, never from a caller
/// direction flag. Forward derivation and serialized records remain unchanged.
fn recovery_key_from_protocol(key:&[u8;32],wallet:[u8;32],session:&ImmutableSession)->Zeroizing<[u8;32]> {
    #[cfg(feature="basicswap-owned-reverse")]
    if !session.direction.utxo_first() {
        return super::reverse_owner_keys::follower_recovery_from_protocol(key,wallet,session.digest());
    }
    requester_owner_keys::recovery_from_protocol(key,wallet,session.digest())
}
impl RecoveryCapsule {
    // The reverse feature adds a genuinely fallible origin branch to this shared contract.
    #[cfg_attr(not(feature="basicswap-owned-reverse"),allow(clippy::unnecessary_wraps))]
    fn original_outbox_key(&self,root:&[u8;32])->Result<Zeroizing<[u8;32]>> {
        #[cfg(feature="basicswap-owned-reverse")]
        if let Some(descriptor)=self.admission.reverse_descriptor().map_err(Failure::Protocol)? {
            return Ok(descriptor.protector(root));
        }
        Ok(requester_owner_keys::recovery_outbox_key(root,self.wallet,self.scope))
    }
    // The reverse feature adds a genuinely fallible origin branch to this shared contract.
    #[cfg_attr(not(feature="basicswap-owned-reverse"),allow(clippy::unnecessary_wraps))]
    fn recovery_key_from_root(&self,root:&[u8;32],original:&admission::AdmittedPreBid)->Result<Zeroizing<[u8;32]>> {
        #[cfg(feature="basicswap-owned-reverse")]
        if let Some(descriptor)=self.admission.reverse_descriptor().map_err(Failure::Protocol)? {
            let protocol=descriptor.protocol_protector(root,&original.session).map_err(Failure::Protocol)?;
            return Ok(recovery_key_from_protocol(&protocol,self.wallet,&original.session));
        }
        let _=original;
        Ok(requester_owner_keys::recovery_protector(root,self.wallet,self.scope,self.session))
    }
}
