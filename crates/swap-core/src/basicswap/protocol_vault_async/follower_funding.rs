//! A historical backend-relative prerequisite, never wallet or funding authority.
use super::ltc_evidence::*;
use super::*;
use bitcoin::{consensus::serialize, hashes::Hash};
use curve25519_dalek::{
    constants::ED25519_BASEPOINT_POINT, edwards::CompressedEdwardsY, scalar::Scalar,
    traits::IsIdentity,
};
use serde_json::{json, Value};

pub(super) const MAX_SOURCE_BYTES: usize = 256 * 1024;
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Target {
    pub(super) address: String,
    pub(super) amount: u64,
    pub(super) fee_rate_ceiling: u64,
    lock_txid: String,
    lock_index: u32,
    lock_value: u64,
    lock_script: String,
    refund_txid: String,
    refund_index: u32,
    refund_script: String,
    claim_txid: String,
    sequence: u32,
}
impl Target {
    pub(super) fn request(&self) -> Value {
        json!({"lock_txid":self.lock_txid,"lock_script_pubkey":self.lock_script,
            "refund_txid":self.refund_txid,"refund_script_pubkey":self.refund_script,
            "claim_txid":self.claim_txid})
    }
    pub(super) fn digest(&self) -> Result<[u8; 32]> {
        let bytes = serde_json::to_vec(self).map_err(|_| Failure::Encoding)?;
        let mut h = Sha256::new();
        h.update(b"Smirk/native-follower/wow-public-target/v1\0");
        h.update(bytes);
        Ok(h.finalize().into())
    }
}
fn view_scalar(bytes: &[u8]) -> Result<Zeroizing<Scalar>> {
    let mut little = Zeroizing::new(<[u8; 32]>::try_from(bytes).map_err(|_| Failure::Identity)?);
    little.reverse();
    let scalar =
        Option::<Scalar>::from(Scalar::from_canonical_bytes(*little)).ok_or(Failure::Identity)?;
    if scalar == Scalar::ZERO {
        return Err(Failure::Identity);
    }
    Ok(Zeroizing::new(scalar))
}
fn point(bytes: [u8; 32]) -> Result<curve25519_dalek::edwards::EdwardsPoint> {
    let p = CompressedEdwardsY(bytes)
        .decompress()
        .ok_or(Failure::Identity)?;
    if p.is_identity() || !p.is_torsion_free() || p.compress().to_bytes() != bytes {
        return Err(Failure::Identity);
    }
    Ok(p)
}
fn standard_address_for(asset: crate::basicswap::chain_pair::PrivacyAsset, spend: [u8; 32], view: [u8; 32]) -> Result<String> {
    point(spend)?;
    point(view)?;
    // Stock WOW mainnet varint4146, then compressed spend and view points.
    let mut address = match asset { crate::basicswap::chain_pair::PrivacyAsset::Wownero => vec![0xb2, 0x20], crate::basicswap::chain_pair::PrivacyAsset::Monero => vec![18] };
    address.extend(spend);
    address.extend(view);
    Ok(monero_base58::encode_check(address))
}
#[cfg(test)]
fn standard_address(spend: [u8; 32], view: [u8; 32]) -> Result<String> {
    standard_address_for(crate::basicswap::chain_pair::PrivacyAsset::Wownero, spend, view)
}
pub(super) fn target(
    state: &state_refund_bundle::State,
    original: &admission::AdmittedPreBid,
) -> Result<Target> {
    if state.stage != state_refund_bundle::Stage::Committed {
        return Err(Failure::Reserved);
    }
    let m = state.lock_spend.as_ref().ok_or(Failure::Reserved)?;
    m.validate(state, original)?;
    let (lock, _terms, graph) = follower_claim::canonical_graph(state, original)?;
    let local = view_scalar(&state.own.view)?;
    let peer = view_scalar(&state.bound.peer_view)?;
    let joint = Zeroizing::new(*local + *peer);
    let spend = point(state.own.refund_q())? + point(state.bound.peer_q)?;
    let view = ED25519_BASEPOINT_POINT * *joint;
    if spend.is_identity() || view.is_identity() {
        return Err(Failure::RoleAlias);
    }
    let address = standard_address_for(original.chain_pair().privacy, spend.compress().to_bytes(), view.compress().to_bytes())?;
    let body = lock.transaction();
    let claim_input = graph.claim.input.first().ok_or(Failure::Identity)?;
    let refund_input = graph.refund_spend.input.first().ok_or(Failure::Identity)?;
    let lock_index = claim_input.previous_output.vout;
    let refund_index = refund_input.previous_output.vout;
    let lock_output = body
        .output
        .get(lock_index as usize)
        .ok_or(Failure::Identity)?;
    let refund_output = graph
        .refund
        .output
        .get(refund_index as usize)
        .ok_or(Failure::Identity)?;
    Ok(Target {
        address,
        amount: original.scriptless_amount(),
        fee_rate_ceiling: state.bound.fee_to,
        lock_txid: body.compute_txid().to_string(),
        lock_index,
        lock_value: lock_output.value.to_sat(),
        lock_script: hex::encode(lock_output.script_pubkey.as_bytes()),
        refund_txid: graph.refund.compute_txid().to_string(),
        refund_index,
        refund_script: hex::encode(refund_output.script_pubkey.as_bytes()),
        claim_txid: graph.claim.compute_txid().to_string(),
        sequence: graph
            .refund
            .input
            .first()
            .ok_or(Failure::Identity)?
            .sequence
            .to_consensus_u32(),
    })
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredLtcLockEvidence {
    version: u8,
    session: [u8; 32],
    operation: [u8; 32],
    intent: [u8; 32],
    graph: [u8; 32],
    bid: [u8; 28],
    accept: [u8; 28],
    msg3: [u8; 28],
    msg4: [u8; 32],
    active_until: u64,
    snapshot_revision: u64,
    raw: String,
    raw_digest: [u8; 32],
    source: [u8; 32],
    tip_height: u64,
    tip_hash: [u8; 32],
    tip_mtp: u64,
    lock_birth_previous_mtp: u64,
    observed_at: u64,
    valid_until: u64,
    target: Target,
    request_digest: [u8; 32],
    binding: [u8; 32],
}
pub(super) struct Projection {
    pub(super) data: Value,
    pub(super) valid_until: u64,
    pub(super) first_exposure: bool,
    pair: crate::basicswap::chain_pair::ChainPair,
}
impl Projection {
    pub(super) fn check_return(&self, now: u64) -> Result<()> {
        if now >= self.valid_until
            || self.first_exposure
                && now.checked_add(completion_budget_seconds(self.pair)).ok_or(Failure::Clock)?
                    >= self.valid_until
        {
            return Err(Failure::Clock);
        }
        Ok(())
    }
}
fn window(pair: crate::basicswap::chain_pair::ChainPair, now: u64, until: u64, sequence: u32) -> Result<()> {
    check_completion_budget_for_pair(
        pair,
        now,
        until,
        until,
        bitcoin::Sequence::from_consensus(sequence),
    )?;
    Ok(())
}
impl StoredLtcLockEvidence {
    fn digest(&self) -> Result<[u8; 32]> {
        let mut copy = self.clone();
        copy.binding = [0; 32];
        let bytes = serde_json::to_vec(&copy).map_err(|_| Failure::Encoding)?;
        let mut h = Sha256::new();
        h.update(b"Smirk/native-follower/ltc-lock-snapshot/v1\0");
        h.update(bytes);
        Ok(h.finalize().into())
    }
    fn checked(
        state: &state_refund_bundle::State,
        original: &admission::AdmittedPreBid,
        raw: &str,
        now: u64,
    ) -> Result<Self> {
        Self::checked_with_prior(state,original,raw,now,None)
    }
    fn checked_with_prior(state:&state_refund_bundle::State,original:&admission::AdmittedPreBid,raw:&str,now:u64,prior:Option<&LtcAnchor>)->Result<Self>{
        if raw.is_empty() || raw.len() > MAX_SOURCE_BYTES {
            return Err(Failure::Encoding);
        }
        let m = state.lock_spend.as_ref().ok_or(Failure::Reserved)?;
        if now < state.bound.checked_at || now < m.sent {
            return Err(Failure::Clock);
        }
        let target = target(state, original)?;
        window(original.chain_pair(), now, m.valid_until, target.sequence)?;
        let (source, anchor, mtp) = inspect_ltc_source(raw.as_bytes(), prior)?;
        if source.prior_anchor.is_some()!=prior.is_some() || source.refund.is_some() || source.claim.is_some() || (prior.is_none() && (source.refund_spend.is_some() || source.swipe.is_some()))
            || source.refund_spend.as_ref().is_some_and(Option::is_some) || source.swipe.as_ref().is_some_and(Option::is_some) {
            return Err(Failure::Reserved);
        }
        let source_lock = source.lock.as_ref().ok_or(Failure::Reserved)?;
        let mut lock = raw_transaction(source_lock, anchor.height, true)?;
        if let Some(inclusion) = &source_lock.inclusion {
            if let Some(overlap) = source
                .tip
                .headers
                .iter()
                .find(|h| h.height == inclusion.height)
            {
                if overlap.hex != inclusion.header {
                    return Err(Failure::Identity);
                }
            }
        }
        let mut body = source_transaction(&lock)?;
        for input in &mut body.input {
            if !input.script_sig.is_empty() {
                return Err(Failure::Identity);
            }
            input.witness = bitcoin::Witness::new();
        }
        let (expected, _, graph) = follower_claim::canonical_graph(state, original)?;
        if serialize(&body) != serialize(expected.transaction()) {
            return Err(Failure::Identity);
        }
        lock.unspent = positive_unspent(&source.unspent.lock, &body, target.lock_index)?;
        if !lock.unspent
            || positive_unspent(&source.unspent.refund, &graph.refund, target.refund_index)?
        {
            return Err(Failure::Reserved);
        }
        let birth_height = decimal(lock.block_height.as_ref().ok_or(Failure::Reserved)?)?;
        for row in &source.unspent.lock.rows {
            if row.transaction == target.lock_txid
                && decimal(&row.index)? == u64::from(target.lock_index)
                && decimal(&row.height)? != birth_height
            {
                return Err(Failure::Identity);
            }
        }
        let tip = LtcTip {
            height: anchor.height.to_string(),
            median_time: mtp.to_string(),
        };
        let (_, birth_mtp) = confirmed(&lock, &tip, 6)?;
        let maturity = birth_mtp
            .checked_add(csv_seconds(bitcoin::Sequence::from_consensus(
                target.sequence,
            ))?)
            .ok_or(Failure::Clock)?;
        if mtp
            .checked_add(minimum_funding_csv_seconds(original.chain_pair()))
            .ok_or(Failure::Clock)?
            >= maturity
        {
            return Err(Failure::Clock);
        }
        let mut value = Self {
            version: 1,
            session: original.session.digest(),
            operation: state.operation,
            intent: state.intent,
            graph: state.bound.graph,
            bid: state.bound.bid,
            accept: state.bound.accept,
            msg3: state.envelope.as_ref().ok_or(Failure::Identity)?.id,
            msg4: m.binding,
            active_until: state.bound.continuation_until(),
            snapshot_revision: m.source_revision.checked_add(2).ok_or(Failure::Revision)?,
            raw: raw.to_owned(),
            raw_digest: hash(raw.as_bytes()),
            source: anchor.source,
            tip_height: anchor.height,
            tip_hash: anchor.hash,
            tip_mtp: mtp,
            lock_birth_previous_mtp: birth_mtp,
            observed_at: now,
            valid_until: m.valid_until,
            request_digest: hash(
                &serde_json::to_vec(&target.request()).map_err(|_| Failure::Encoding)?,
            ),
            target,
            binding: [0; 32],
        };
        value.binding = value.digest()?;
        Ok(value)
    }
    pub(super) fn validate(
        &self,
        state: &state_refund_bundle::State,
        original: &admission::AdmittedPreBid,
    ) -> Result<()> {
        let expected = Self::checked(state, original, &self.raw, self.observed_at)?;
        if self != &expected {
            return Err(Failure::Identity);
        }
        Ok(())
    }
    fn projection(&self, pair: crate::basicswap::chain_pair::ChainPair) -> Result<Projection> {
        Ok(Projection {
            pair,
            valid_until: self.valid_until,
            first_exposure: false,
            data: json!({"schema":1,"kind":"follower-ltc-lock-snapshot",
            "session32":hex::encode(self.session),"graph32":hex::encode(self.graph),"msg4Receipt32":hex::encode(self.msg4),
            "receiptDigest32":hex::encode(self.binding),"requestDigest32":hex::encode(self.request_digest),
            "targetDigest32":hex::encode(self.target.digest()?),"wowAddress":self.target.address,"amountAtoms":self.target.amount.to_string(),
            "feeRateCeiling":self.target.fee_rate_ceiling.to_string(),"sourceId32":hex::encode(self.source),
            "tipHeight":self.tip_height.to_string(),"tipHash32":bitcoin::BlockHash::from_byte_array(self.tip_hash).to_string(),"observedAt":self.observed_at.to_string(),
            "validUntil":self.valid_until.to_string(),"fundingReady":false,"requiresFreshEvidence":true}),
        })
    }
}
pub(super) fn inspect(v: &mut state_refund_bundle::V4Engine, raw: &str, now: u64) -> Result<u64> {
    if let Some(saved) = &v.state.ltc_lock_evidence {
        if saved.raw != raw {
            return Err(Failure::Identity);
        }
        saved.validate(&v.state, &v.original.admission)?;
        return Ok(saved.valid_until);
    }
    if v.state.follower_claim.is_some() {
        return Err(Failure::Reserved);
    }
    Ok(StoredLtcLockEvidence::checked(&v.state, &v.original.admission, raw, now)?.valid_until)
}
pub(super) async fn retain<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
    raw: String,
) -> Result<PublicResult> {
    load_current(a, e).await?;
    let now = a.guard(e)?;
    let v = e.v4_mut()?;
    if let Some(saved) = &v.state.ltc_lock_evidence {
        if saved.raw != raw {
            return Err(Failure::Identity);
        }
        saved.validate(&v.state, &v.original.admission)?;
        let out = saved.projection(v.original.admission.chain_pair())?;
        a.guard(e)?;
        return Ok(PublicResult::FollowerLtcLockEvidenceRetained(out));
    }
    if v.state.follower_claim.is_some() {
        return Err(Failure::Reserved);
    }
    let snapshot = StoredLtcLockEvidence::checked(&v.state, &v.original.admission, &raw, now)?;
    let expected = snapshot.clone();
    v.state.ltc_lock_evidence = Some(snapshot);
    persist(a, e).await?;
    let after = a.guard(e)?;
    let v = e.v4_mut()?;
    let saved = v
        .state
        .ltc_lock_evidence
        .as_ref()
        .ok_or(Failure::Readback)?;
    if saved != &expected {
        return Err(Failure::Readback);
    }
    saved.validate(&v.state, &v.original.admission)?;
    window(v.original.admission.chain_pair(), after, saved.valid_until, saved.target.sequence)?;
    let mut out = saved.projection(v.original.admission.chain_pair())?;
    out.first_exposure = true;
    Ok(PublicResult::FollowerLtcLockEvidenceRetained(out))
}

/// Authenticated historical data only; no original engine or authoring token is constructed.
pub(super) async fn observe<S: AsyncFencedStore>(
    store: &S,
    protector: &[u8; 32],
    original: &admission::AdmittedPreBid,
    messaging: &dyn materializer::ProtocolMessaging,
) -> Result<Option<Projection>> {
    let raw = store
        .open_observation(state_v2::namespace(&original.session), OperationId(1))
        .await
        .map_err(Failure::Storage)?;
    let state =
        state_refund_bundle::decode_with_messages(&bounded(raw)?, protector, original, messaging)?;
    state
        .ltc_lock_evidence
        .as_ref()
        .map(|saved| saved.projection(original.chain_pair()))
        .transpose()
}
#[cfg(test)]
pub(super) struct FixtureGraph {
    pub(super) lock: bitcoin::Transaction,
    pub(super) refund: bitcoin::Transaction,
    pub(super) refund_spend: bitcoin::Transaction,
    pub(super) claim: bitcoin::Transaction,
    #[cfg(feature = "basicswap-funded-leader")]
    pub(super) joint_spend: [u8; 32],
    #[cfg(feature = "basicswap-funded-leader")]
    pub(super) joint_view: [u8; 32],
}
#[cfg(test)]
pub(super) fn test_graph(
    state: &state_refund_bundle::State,
    original: &admission::AdmittedPreBid,
) -> FixtureGraph {
    let (lock, _, g) = follower_claim::canonical_graph(state, original).unwrap();
    FixtureGraph {
        lock: lock.transaction().clone(),
        refund: g.refund,
        refund_spend: g.refund_spend,
        claim: g.claim,
        #[cfg(feature = "basicswap-funded-leader")]
        joint_spend: (point(state.own.refund_q()).unwrap() + point(state.bound.peer_q).unwrap())
            .compress()
            .to_bytes(),
        #[cfg(feature = "basicswap-funded-leader")]
        joint_view: {
            let local =
                leader_admission::peer_view_scalar(state.own.view.as_slice().try_into().unwrap())
                    .unwrap();
            let peer = leader_admission::peer_view_scalar(
                state.bound.peer_view.as_slice().try_into().unwrap(),
            )
            .unwrap();
            let joint = Zeroizing::new(local + peer);
            (ED25519_BASEPOINT_POINT * *joint).compress().to_bytes()
        },
    }
}
#[cfg(test)]
pub(super) fn test_public_target(address: String, amount: u64, fee_rate_ceiling: u64) -> Target {
    Target {
        address,
        amount,
        fee_rate_ceiling,
        lock_txid: String::new(),
        lock_index: 0,
        lock_value: 0,
        lock_script: String::new(),
        refund_txid: String::new(),
        refund_index: 0,
        refund_script: String::new(),
        claim_txid: String::new(),
        sequence: 0,
    }
}
#[cfg(test)]
pub(super) fn test_stock_public_address() -> String {
    let point = ED25519_BASEPOINT_POINT.compress().to_bytes();
    standard_address(point, point).unwrap()
}
#[cfg(test)]
pub(super) fn test_cold_snapshot(
    v: &state_refund_bundle::V4Engine,
    protector: &[u8; 32],
    records: &[Vec<u8>],
    rng: &mut impl CryptoRngCore,
) {
    let original = &v.original.admission;
    let messages = v.original.messaging.as_ref();
    let mut aad = b"Smirk/BasicSwap/v7/mainnet/protocol-vault/async-checkpoint/v4\0".to_vec();
    aad.extend(original.session.digest());
    let snapshot = v.state.ltc_lock_evidence.as_ref().unwrap();
    let parent = &v.state.lock_spend.as_ref().unwrap().parent_record;
    let saved = Zeroizing::new(serde_json::to_vec(&v.state).unwrap());
    let mut absent = false;
    let mut observed = false;
    let mut signed = false;
    for raw in records {
        if let Ok(state) =
            state_refund_bundle::decode_with_messages(raw, protector, original, messages)
        {
            if let Some(s) = &state.ltc_lock_evidence {
                assert!(s == snapshot);
                observed = true;
                assert!(&state.lock_spend.as_ref().unwrap().parent_record == parent);
                if state.follower_claim.is_some() {
                    signed = true;
                }
            } else {
                absent = true;
            }
            assert!(raw.len() < checkpoint::MAX_CHECKPOINT_BYTES);
        }
    }
    assert!(absent && observed);
    if v.state.follower_claim.is_some() {
        assert!(signed);
    }
    for variant in 0..18 {
        let mut state: state_refund_bundle::State = serde_json::from_slice(&saved).unwrap();
        let s = state.ltc_lock_evidence.as_mut().unwrap();
        match variant {
            0 => s.source[0] ^= 1,
            1 => s.tip_hash[0] ^= 1,
            2 => s.tip_height += 1,
            3 => s.tip_mtp += 1,
            4 => s.target.address.push('1'),
            5 => s.target.amount += 1,
            6 => s.target.fee_rate_ceiling += 1,
            7 => s.session[0] ^= 1,
            8 => s.graph[0] ^= 1,
            9 => s.msg4[0] ^= 1,
            10 => s.active_until -= 1,
            11 => s.snapshot_revision += 1,
            12 => s.valid_until -= 1,
            13 => s.request_digest[0] ^= 1,
            14 => s.raw_digest[0] ^= 1,
            15 => {
                let mut raw: Value = serde_json::from_str(&s.raw).unwrap();
                raw["lock"]["inclusion"]["position"] = "1".into();
                s.raw = raw.to_string();
                s.raw_digest = hash(s.raw.as_bytes());
            }
            16 => state.revision += 1,
            _ => state.lock_spend.as_mut().unwrap().parent_record.push('A'),
        }
        if let Some(s) = state.ltc_lock_evidence.as_mut() {
            s.binding = s.digest().unwrap();
        }
        let raw = checkpoint::encode(&state, protector, &aad, rng).unwrap();
        assert!(
            state_refund_bundle::decode_with_messages(&raw, protector, original, messages).is_err(),
            "resealed snapshot substitution accepted: {variant}"
        );
    }
}


/// Nonserializable, current original-owner prerequisite. Historical data cannot create it.
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) struct FreshLtcProof { pub(super) target:Target,pub(super) binding:[u8;32],pub(super) anchor:LtcAnchor,pub(super) recovery_supported:bool,pub(super) raw:String,until:u64,tip_mtp:u64,maturity:u64,pub(super) checked:u64,pair:crate::basicswap::chain_pair::ChainPair }
#[cfg(feature="basicswap-owned-follower-recovery")]
impl FreshLtcProof {
    pub(super) fn check(&self, now: u64) -> Result<()> {
        if now < self.checked || now.checked_add(completion_budget_seconds(self.pair)).ok_or(Failure::Clock)? >= self.until {
            return Err(Failure::Clock);
        }
        // Only a live funding decision consumes the wall clock. Historical proof
        // validation on restore continues to check the saved chain evidence.
        remaining_window(self.tip_mtp, now, self.maturity, minimum_funding_csv_seconds(self.pair))?;
        Ok(())
    }
}
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn recheck(state:&state_refund_bundle::State,original:&admission::AdmittedPreBid,raw:&str,now:u64)->Result<FreshLtcProof>{
    let saved=state.ltc_lock_evidence.as_ref().ok_or(Failure::Reserved)?;saved.validate(state,original)?;
    let prior=LtcAnchor{height:saved.tip_height,hash:saved.tip_hash,source:saved.source};
    recheck_at_anchor(state,original,raw,now,&prior)
}
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn recheck_at_anchor(state:&state_refund_bundle::State,original:&admission::AdmittedPreBid,raw:&str,now:u64,prior:&LtcAnchor)->Result<FreshLtcProof>{
    let saved=state.ltc_lock_evidence.as_ref().ok_or(Failure::Reserved)?;saved.validate(state,original)?;
    if prior.source!=saved.source || prior.height<saved.tip_height{return Err(Failure::Identity);}
    let checked=StoredLtcLockEvidence::checked_with_prior(state,original,raw,now,Some(prior))?;
    let (source,_,_)=inspect_ltc_source(raw.as_bytes(),Some(prior))?;let recovery_supported=source.refund_spend.is_some() && source.swipe.is_some();
    let delay = csv_seconds(bitcoin::Sequence::from_consensus(checked.target.sequence))?;
    let maturity = checked.lock_birth_previous_mtp.checked_add(delay).ok_or(Failure::Clock)?;
    Ok(FreshLtcProof{tip_mtp:checked.tip_mtp,maturity,target:checked.target,binding:checked.binding,anchor:LtcAnchor{height:checked.tip_height,hash:checked.tip_hash,source:checked.source},recovery_supported,raw:raw.to_owned(),until:checked.valid_until,checked:now,pair:original.chain_pair()})
}
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) async fn fresh<S:AsyncFencedStore,C:LiveContext,R:CryptoRngCore>(a:&Authority<S,C,R>,e:&mut Engine<R>,raw:&str)->Result<PublicResult>{
    load_current(a,e).await?;let now=a.guard(e)?;let v=e.v4_mut()?;let proof=recheck(&v.state,&v.original.admission,raw,now)?;
    proof.check(a.guard(e)?)?;Ok(PublicResult::FreshFollowerLtc(Box::new(proof)))
}

#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn recovery_request(state:&state_refund_bundle::State,original:&admission::AdmittedPreBid)->Result<Value>{
    let saved=state.ltc_lock_evidence.as_ref().ok_or(Failure::Reserved)?;saved.validate(state,original)?;
    let(_,_,graph)=follower_claim::canonical_graph(state,original)?;let mut request=target(state,original)?.request();
    request["refund_spend_txid"]=graph.refund_spend.compute_txid().to_string().into();request["swipe_txid"]=graph.swipe.compute_txid().to_string().into();
    request["prior_tip_height"]=saved.tip_height.to_string().into();request["prior_tip_hash"]=bitcoin::BlockHash::from_byte_array(saved.tip_hash).to_string().into();Ok(request)
}
