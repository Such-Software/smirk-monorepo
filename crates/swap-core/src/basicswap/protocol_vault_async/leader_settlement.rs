//! Fixed first-cell settlement custody. Reopening never restores an authoring engine.
use crate::basicswap::protocol_vault_async::*;
use crate::basicswap::{release_messages::LockReleaseMessage, Error as WireError};
use bitcoin::{
    consensus::{deserialize, serialize},
    hashes::Hash,
    sighash::{EcdsaSighashType, SighashCache},
    ScriptBuf, Transaction, Witness,
};
use curve25519_dalek::{
    constants::ED25519_BASEPOINT_POINT, edwards::CompressedEdwardsY, scalar::Scalar as EdScalar,
    traits::IsIdentity,
};
use k256::{
    elliptic_curve::{sec1::ToSec1Point, PrimeField},
    ProjectivePoint, Scalar,
};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::wow_settlement::{self, wow_deposit_evidence};

#[cfg(test)]
pub(in crate::basicswap::protocol_vault_async) use crate::basicswap::protocol_vault_async::ltc_evidence::COMPLETION_BUDGET_SECONDS;

#[cfg(test)]
pub(in crate::basicswap::protocol_vault_async) use crate::basicswap::protocol_vault_async::ltc_evidence::{MINIMUM_FUNDING_CSV_SECONDS, check_completion_budget};

const DOMAIN: &[u8] = b"Smirk/native-leader/settlement-capsule/v1\0";
pub(in crate::basicswap::protocol_vault_async) use crate::basicswap::protocol_vault_async::ltc_evidence::{
    RELEASE_MARGIN_SECONDS,
};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::basicswap::protocol_vault_async) struct FundingPolicy {
    schema: u8,
    pub(in crate::basicswap::protocol_vault_async) wow_destination: String,
    pub(in crate::basicswap::protocol_vault_async) wow_max_fee: String,
    pub(in crate::basicswap::protocol_vault_async) wow_fee_per_weight: String,
    pub(in crate::basicswap::protocol_vault_async) wow_fee_mask: String,
    pub(in crate::basicswap::protocol_vault_async) wow_restore_origin: String,
    pub(in crate::basicswap::protocol_vault_async) funding_valid_until: String,
    wow_min_confirmations: u32,
    ltc_lock_min_confirmations: u32,
    ltc_release_margin_seconds: u64,
    refund_spend_min_confirmations: u32,
}

impl FundingPolicy {
    pub(in crate::basicswap::protocol_vault_async) fn parse(text: &str) -> Result<Self> {
        if text.is_empty() || text.len() > 4096 {
            return Err(Failure::Encoding);
        }
        let value: Self = serde_json::from_str(text).map_err(|_| Failure::Encoding)?;
        if value.json()? != text {
            return Err(Failure::Encoding);
        }
        Ok(value)
    }
    pub(in crate::basicswap::protocol_vault_async) fn json(&self) -> Result<String> {
        serde_json::to_string(self).map_err(|_| Failure::Encoding)
    }
    pub(in crate::basicswap::protocol_vault_async) fn digest(&self) -> Result<[u8; 32]> {
        Ok(hash(self.json()?.as_bytes()))
    }
    pub(in crate::basicswap::protocol_vault_async) fn assert_preview(
        &self,
        now: u64,
        amount: u64,
        asset: crate::basicswap::chain_pair::PrivacyAsset,
    ) -> Result<()> {
        self.check_destination(asset)?;
        self.validate(now, now.checked_add(3600).ok_or(Failure::Clock)?, amount)
    }

    fn check_destination(&self, asset: crate::basicswap::chain_pair::PrivacyAsset) -> Result<()> {
        wow_settlement::parse_destination_for(asset, &self.wow_destination)
            .map_err(|_| Failure::Identity)?;
        Ok(())
    }

    fn validate(&self, now: u64, message_until: u64, amount: u64) -> Result<()> {
        if self.schema != 1
            || self.wow_min_confirmations != 10
            || self.ltc_lock_min_confirmations != 6
            || self.ltc_release_margin_seconds != RELEASE_MARGIN_SECONDS
            || self.refund_spend_min_confirmations != 6
            || self.wow_destination.is_empty()
            || self.wow_destination.len() > 256
            || number(&self.wow_max_fee)? == 0
            || number(&self.wow_max_fee)? >= amount
            || number(&self.wow_fee_per_weight)? == 0
            || number(&self.wow_fee_mask)? == 0
            || number(&self.wow_restore_origin)? == 0
            || number(&self.funding_valid_until)? <= now
            || number(&self.funding_valid_until)? > message_until
        {
            return Err(Failure::Identity);
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::basicswap::protocol_vault_async) struct Association {
    pub(in crate::basicswap::protocol_vault_async) wallet: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) protocol_namespace: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) session: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) graph: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) reservation: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) plan: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) history: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) source_v5: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) ready_prepared: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) ready_ack: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) recovery_descriptor: String,
    pub(in crate::basicswap::protocol_vault_async) recovery_acknowledgement: String,
}
impl Association {
    pub(in crate::basicswap::protocol_vault_async) fn namespace(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"Smirk/native-leader/settlement-namespace/v1\0");
        h.update(self.wallet);
        h.update(self.protocol_namespace);
        h.update(self.session);
        h.update(self.reservation);
        h.finalize().into()
    }
    pub(in crate::basicswap::protocol_vault_async) fn protector(
        &self,
        protocol: &[u8; 32],
    ) -> Zeroizing<[u8; 32]> {
        let mut info = b"Smirk/native-leader/settlement-protector/v1\0".to_vec();
        info.extend_from_slice(&self.namespace());
        info.extend_from_slice(&self.graph);
        owner_keys::hkdf(protocol, &self.session, &info)
    }
    pub(in crate::basicswap::protocol_vault_async) fn aad(&self) -> Vec<u8> {
        let mut aad = b"Smirk/native-leader/settlement-checkpoint/v1\0".to_vec();
        for value in [
            self.namespace(),
            self.session,
            self.graph,
            self.source_v5,
            self.reservation,
        ] {
            aad.extend_from_slice(&value);
        }
        aad
    }
    fn validate(&self) -> Result<()> {
        if [
            self.wallet,
            self.protocol_namespace,
            self.session,
            self.graph,
            self.reservation,
            self.plan,
            self.history,
            self.source_v5,
            self.ready_prepared,
            self.ready_ack,
        ]
        .contains(&[0; 32])
            || self.recovery_descriptor.len() > 128 * 1024
            || self.recovery_acknowledgement.len() > 4096
            || hash(self.recovery_acknowledgement.as_bytes()) != self.ready_ack
        {
            return Err(Failure::Identity);
        }
        let descriptor =
            owned_leader_recovery::Descriptor::parse(&self.recovery_descriptor, self.wallet)?;
        if descriptor.namespace()?.0 != self.protocol_namespace
            || descriptor.session_digest()? != self.session
        {
            return Err(Failure::Identity);
        }
        descriptor.settlement_association(self)?;
        owned_leader_recovery::PreparedAcknowledgement::parse(&self.recovery_acknowledgement)?
            .settlement_association(&descriptor, self)?;
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::basicswap::protocol_vault_async) struct WowAnchor {
    pub(in crate::basicswap::protocol_vault_async) hash: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) height: u64,
}

/// Custody stays inside the native protocol owner and its fixed borrowed WOW view.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::basicswap) struct SettlementCapsule {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pair: Option<crate::basicswap::chain_pair::ChainPair>,
    schema: u8,
    pub(in crate::basicswap::protocol_vault_async) revision: u64,
    pub(in crate::basicswap::protocol_vault_async) association: Association,
    pub(in crate::basicswap::protocol_vault_async) session: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) graph: [u8; 32],
    source_v6: [u8; 32],
    v6_prepared: [u8; 32],
    v6_operation: [u8; 32],
    v6_intent: [u8; 32],
    binding: leader_lock_spend::Binding,
    #[serde(with = "key33")]
    leader_key: [u8; 33],
    #[serde(with = "key33")]
    follower_key: [u8; 33],
    lock: Vec<u8>,
    claim: Vec<u8>,
    lock_script: Vec<u8>,
    refund_script: Vec<u8>,
    refund: Zeroizing<Vec<u8>>,
    refund_spend: Zeroizing<Vec<u8>>,
    compact: Zeroizing<Vec<u8>>,
    adaptor: Zeroizing<Vec<u8>>,
    msg4: Vec<u8>,
    msg5: Vec<u8>,
    msg4_until: u64,
    msg5_until: u64,
    funding_valid_until: u64,
    policy_json: String,
    pub(in crate::basicswap::protocol_vault_async) wow_view: Zeroizing<[u8; 32]>,
    pub(in crate::basicswap::protocol_vault_async) wow_spend: Zeroizing<[u8; 32]>,
    #[serde(with = "key33")]
    wow_leader_spend33: [u8; 33],
    wow_leader_spend32: [u8; 32],
    #[serde(with = "key33")]
    wow_peer_spend33: [u8; 33],
    pub(in crate::basicswap::protocol_vault_async) wow_peer_spend32: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) wow_joint_spend32: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) wow_joint_view32: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) wow_amount: u64,
    pub(in crate::basicswap::protocol_vault_async) wow_destination: String,
    pub(in crate::basicswap::protocol_vault_async) wow_max_fee: u64,
    pub(in crate::basicswap::protocol_vault_async) wow_fee_rate: u64,
    pub(in crate::basicswap::protocol_vault_async) wow_fee_mask: u64,
    pub(in crate::basicswap::protocol_vault_async) wow_min_confirmations: u32,
    pub(in crate::basicswap::protocol_vault_async) wow_restore_origin: u64,
    pub(in crate::basicswap::protocol_vault_async) wow_anchor: Option<WowAnchor>,
    origin_watch_receipt: Option<[u8; 32]>,
    watch_receipt: Option<Zeroizing<Vec<u8>>>,
}
impl SettlementCapsule {
    pub(in crate::basicswap::protocol_vault_async) fn chain_pair(&self) -> crate::basicswap::chain_pair::ChainPair { self.pair.unwrap_or_default() }
    /// Derive both optional Litecoin evidence roles from the original public graph.
    pub(in crate::basicswap::protocol_vault_async) fn refund_history_txids(&self) -> Result<(bitcoin::Txid, bitcoin::Txid)> {
        if !self.chain_pair().is_legacy() { return Err(Failure::Identity); }
        let descriptor = owned_leader_recovery::Descriptor::parse(
            &self.association.recovery_descriptor, self.association.wallet,
        )?;
        let (session, public) = descriptor.settlement_public(self.association.wallet)?;
        let (lock, terms, graph) = public.lock_spend_graph(self.leader_key)?;
        if session.digest() != self.session || session.direction.pair() != self.chain_pair()
            || crate::basicswap::otves_statement::graph_digest(&lock, &terms, &graph)
                .map_err(Failure::Protocol)? != self.graph {
            return Err(Failure::Identity);
        }
        let retained: Transaction = deserialize(self.refund(true)).map_err(|_| Failure::Identity)?;
        if retained.compute_txid() != graph.refund_spend.compute_txid() { return Err(Failure::Identity); }
        Ok((retained.compute_txid(), graph.swipe.compute_txid()))
    }
    pub(in crate::basicswap::protocol_vault_async) fn preparation_digest(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(DOMAIN);
        h.update(self.session);
        h.update(self.graph);
        h.update(self.association.namespace());
        h.update(self.association.source_v5);
        h.update(self.v6_prepared);
        h.update(hash(
            &serde_json::to_vec(&self.association).expect("bounded public settlement association"),
        ));
        h.update(hash(self.policy_json.as_bytes()));
        h.update(self.association.reservation);
        h.update(self.association.plan);
        h.update(self.association.history);
        h.update(hash(&self.msg4));
        h.update(hash(&self.msg5));
        h.update(hash(&self.refund));
        h.update(hash(&self.refund_spend));
        h.update(self.wow_joint_spend32);
        h.update(self.wow_joint_view32);
        h.update(self.wow_amount.to_be_bytes());
        h.update(self.wow_destination.as_bytes());
        h.update(self.wow_max_fee.to_be_bytes());
        h.update(self.wow_fee_rate.to_be_bytes());
        h.update(self.wow_fee_mask.to_be_bytes());
        h.update(self.wow_restore_origin.to_be_bytes());
        h.update(self.funding_valid_until.to_be_bytes());
        h.finalize().into()
    }
    pub(in crate::basicswap::protocol_vault_async) fn digest(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"Smirk/native-leader/funding-origin/v1\0");
        h.update(self.preparation_digest());
        h.update(self.origin_watch_receipt.unwrap_or([0; 32]));
        h.finalize().into()
    }
    pub(in crate::basicswap::protocol_vault_async) fn validate(&self) -> Result<()> {
        self.association.validate()?;
        match (&self.origin_watch_receipt, &self.watch_receipt) {
            (None, None) => {}
            (Some(origin), Some(current)) if *origin != [0; 32] => {
                self.validate_watch(current)?;
            }
            _ => return Err(Failure::Identity),
        }
        if self.schema != 1
            || self.revision == 0
            || self.session != self.association.session
            || self.graph != self.association.graph
            || self.v6_prepared == [0; 32]
            || self.source_v6 == [0; 32]
            || self.binding.source_v5 != self.association.source_v5
            || self.binding.graph != self.graph
            || self.msg4.is_empty()
            || self.msg4.len() > crate::basicswap::MAX_EVENT_BYTES
            || self.msg5.is_empty()
            || self.msg5.len() > crate::basicswap::MAX_EVENT_BYTES
            || self.funding_valid_until > self.msg4_until.min(self.msg5_until)
            || self.wow_min_confirmations != 10
            || self.wow_amount == 0
            || self.wow_max_fee == 0
            || self.wow_max_fee >= self.wow_amount
            || self.wow_destination.is_empty()
            || self.wow_destination.len() > 256
        {
            return Err(Failure::Identity);
        }
        let policy = FundingPolicy::parse(&self.policy_json)?;
        policy.validate(0, self.msg4_until.min(self.msg5_until), self.wow_amount)?;
        if policy.wow_destination != self.wow_destination
            || number(&policy.wow_max_fee)? != self.wow_max_fee
            || number(&policy.wow_fee_per_weight)? != self.wow_fee_rate
            || number(&policy.wow_fee_mask)? != self.wow_fee_mask
            || number(&policy.wow_restore_origin)? != self.wow_restore_origin
            || number(&policy.funding_valid_until)? != self.funding_valid_until
        {
            return Err(Failure::Identity);
        }
        let own = Option::<EdScalar>::from(EdScalar::from_canonical_bytes(*self.wow_spend))
            .ok_or(Failure::Identity)?;
        let view = Option::<EdScalar>::from(EdScalar::from_canonical_bytes(*self.wow_view))
            .ok_or(Failure::Identity)?;
        let mut be = *self.wow_spend;
        be.reverse();
        let scalar =
            Option::<Scalar>::from(Scalar::from_repr(be.into())).ok_or(Failure::Identity)?;
        if bool::from(scalar.is_zero())
            || view == EdScalar::ZERO
            || (ED25519_BASEPOINT_POINT * own).compress().to_bytes() != self.wow_leader_spend32
            || (ED25519_BASEPOINT_POINT * view).compress().to_bytes() != self.wow_joint_view32
            || (ProjectivePoint::GENERATOR * scalar)
                .to_affine()
                .to_sec1_point(true)
                .as_bytes()
                != self.wow_leader_spend33
        {
            return Err(Failure::Identity);
        }
        let peer = CompressedEdwardsY(self.wow_peer_spend32)
            .decompress()
            .ok_or(Failure::Identity)?;
        let joint = ED25519_BASEPOINT_POINT * own + peer;
        if !peer.is_torsion_free()
            || peer.is_identity()
            || joint.is_identity()
            || joint.compress().to_bytes() != self.wow_joint_spend32
        {
            return Err(Failure::Identity);
        }
        let descriptor = owned_leader_recovery::Descriptor::parse(
            &self.association.recovery_descriptor,
            self.association.wallet,
        )?;
        let (original_session, public) = descriptor.settlement_public(self.association.wallet)?;
        let (canonical_lock, terms, canonical_graph) = public.lock_spend_graph(self.leader_key)?;
        let (compact_profile, compact_message) = leader_lock_spend::proof_binding(
            public.maker.terms().protocol_version, &self.leader_key, &self.binding.bid,
        )?;
        if original_session.direction.pair() != self.chain_pair()
            || self.pair.is_some_and(crate::basicswap::chain_pair::ChainPair::is_legacy)
            || original_session.digest() != self.session
            || serialize(canonical_lock.transaction()) != self.lock
            || serialize(&canonical_graph.claim) != self.claim
            || terms.lock_script().as_bytes() != self.lock_script
            || terms.refund_script().as_bytes() != self.refund_script
            || crate::basicswap::otves_statement::graph_digest(
                &canonical_lock,
                &terms,
                &canonical_graph,
            )
            .map_err(Failure::Protocol)?
                != self.graph
            || self.binding.session != self.session
            || self.binding.graph != self.graph
            || self.binding.claim != self.claim
            || self.binding.prior_prepared != self.association.ready_prepared
            || self.binding.compact_profile != compact_profile
            || self.binding.compact_message != compact_message
        {
            return Err(Failure::Identity);
        }
        let mut v6 = Sha256::new();
        v6.update(b"Smirk/native-leader/lock-spend-prepared/v1\0");
        for value in [
            self.v6_operation,
            self.v6_intent,
            hash(&self.compact),
            hash(&self.adaptor),
            hash(&self.claim),
            hash(&self.msg4),
        ] {
            v6.update(value);
        }
        if <[u8; 32]>::from(v6.finalize()) != self.v6_prepared {
            return Err(Failure::Identity);
        }
        for (frame, sent, expires) in [
            (&self.msg4, self.binding.sent, self.msg4_until),
            (
                &self.msg5,
                self.msg5_until
                    .checked_sub(u64::from(leader_lock_spend::ACTIVE_MESSAGE_TTL_SECONDS))
                    .ok_or(Failure::Clock)?,
                self.msg5_until,
            ),
        ] {
            let event: crate::basicswap::envelope::Event =
                serde_json::from_slice(frame).map_err(|_| Failure::Encoding)?;
            validate_cached_event(
                frame,
                original_session.leader_route,
                sent,
                expires,
                crate::basicswap::envelope::event_digest(&event).map_err(Failure::Protocol)?,
            )?;
        }
        let lock: Transaction = deserialize(&self.lock).map_err(|_| Failure::Identity)?;
        let claim: Transaction = deserialize(&self.claim).map_err(|_| Failure::Identity)?;
        if serialize(&lock) != self.lock
            || lock
                .input
                .iter()
                .any(|i| !i.script_sig.is_empty() || !i.witness.is_empty())
            || serialize(&claim) != self.claim
            || claim.input.len() != 1
            || claim
                .input
                .iter()
                .any(|i| !i.script_sig.is_empty() || !i.witness.is_empty())
            || claim.input[0].previous_output.txid != lock.compute_txid()
        {
            return Err(Failure::Identity);
        }
        let output = lock
            .output
            .get(
                usize::try_from(claim.input[0].previous_output.vout)
                    .map_err(|_| Failure::Identity)?,
            )
            .ok_or(Failure::Identity)?;
        if ScriptBuf::from_bytes(self.lock_script.clone()).to_p2wsh() != output.script_pubkey {
            return Err(Failure::Identity);
        }
        let message = SighashCache::new(&claim)
            .p2wsh_signature_hash(
                0,
                &ScriptBuf::from_bytes(self.lock_script.clone()),
                output.value,
                EcdsaSighashType::All,
            )
            .map_err(|_| Failure::Identity)?
            .to_byte_array();
        crate::basicswap::verification::verify_ecdsa_otves(
            &self.adaptor,
            &self.leader_key,
            &self.wow_peer_spend33,
            &message,
        )
        .map_err(Failure::Protocol)?;
        plain_refund::verify_leader_proof(public.maker.terms().protocol_version, &self.leader_key, &self.binding.bid, &self.compact)?;
        let mut refund: Transaction = deserialize(&self.refund).map_err(|_| Failure::Identity)?;
        let mut spend: Transaction =
            deserialize(&self.refund_spend).map_err(|_| Failure::Identity)?;
        if refund.input.len() != 1 || spend.input.len() != 1 {
            return Err(Failure::Identity);
        }
        refund.input[0].witness = Witness::new();
        spend.input[0].witness = Witness::new();
        if serialize(&refund) != serialize(&canonical_graph.refund)
            || serialize(&spend) != serialize(&canonical_graph.refund_spend)
        {
            return Err(Failure::Identity);
        }
        self.validate_recovery()?;
        Ok(())
    }
    fn validate_recovery(&self) -> Result<()> {
        let mut h = Sha256::new();
        h.update(b"Smirk/native-leader/recovery-prepared/v1\0");
        h.update(hash(&self.refund));
        h.update(hash(&self.refund_spend));
        if <[u8; 32]>::from(h.finalize()) != self.association.ready_prepared {
            return Err(Failure::Identity);
        }
        let lock: Transaction = deserialize(&self.lock).map_err(|_| Failure::Identity)?;
        let refund: Transaction = deserialize(&self.refund).map_err(|_| Failure::Identity)?;
        let spend: Transaction = deserialize(&self.refund_spend).map_err(|_| Failure::Identity)?;
        if refund.input.len() != 1
            || spend.input.len() != 1
            || refund.input[0].witness.len() != 4
            || spend.input[0].witness.len() != 5
            || refund.input[0].previous_output.txid != lock.compute_txid()
            || spend.input[0].previous_output.txid != refund.compute_txid()
            || !refund.input[0].script_sig.is_empty()
            || !spend.input[0].script_sig.is_empty()
        {
            return Err(Failure::Identity);
        }
        for (tx, parent, script, expected_len) in [
            (&refund, &lock, &self.lock_script, 4usize),
            (&spend, &refund, &self.refund_script, 5usize),
        ] {
            let witness = tx.input[0].witness.to_vec();
            if witness.len() != expected_len
                || !witness[0].is_empty()
                || witness.last() != Some(script)
                || (expected_len == 5 && witness[3] != [1])
            {
                return Err(Failure::Identity);
            }
            let prev = parent
                .output
                .get(
                    usize::try_from(tx.input[0].previous_output.vout)
                        .map_err(|_| Failure::Identity)?,
                )
                .ok_or(Failure::Identity)?;
            let message = SighashCache::new(tx)
                .p2wsh_signature_hash(
                    0,
                    &ScriptBuf::from_bytes(script.clone()),
                    prev.value,
                    EcdsaSighashType::All,
                )
                .map_err(|_| Failure::Identity)?
                .to_byte_array();
            {
                use k256::ecdsa::{signature::hazmat::PrehashVerifier, Signature, VerifyingKey};
                let der = witness[2].strip_suffix(&[1]).ok_or(Failure::Identity)?;
                let signature = Signature::from_der(der).map_err(|_| Failure::Identity)?;
                if signature.to_der().as_bytes() != der {
                    return Err(Failure::Identity);
                }
                VerifyingKey::from_sec1_bytes(&self.follower_key)
                    .map_err(|_| Failure::Identity)?
                    .verify_prehash(&message, &signature.normalize_s())
                    .map_err(|_| Failure::Identity)?;
            }
        }
        Ok(())
    }
}

/// Created only after the exact retained claim body/witness/adaptor checks.
pub(in crate::basicswap) struct VerifiedClaim {
    pub(in crate::basicswap::protocol_vault_async) peer_spend: Zeroizing<[u8; 32]>,
    pub(in crate::basicswap::protocol_vault_async) claim_txid: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) claim_digest: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) capsule: [u8; 32],
}
/// Minted only after the complete deterministic preparation is committed/read back.
pub(in crate::basicswap::protocol_vault_async) struct PreparedSweepSeal {
    pub(in crate::basicswap::protocol_vault_async) capsule: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) prep_digest: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) revision: u64,
}

fn number(value: &str) -> Result<u64> {
    if value.is_empty()
        || value.len() > 20
        || value.starts_with('0')
        || !value.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(Failure::Encoding);
    }
    value.parse().map_err(|_| Failure::Encoding)
}
mod key33 {
    use serde::{Deserialize, Deserializer, Serializer};
    pub fn serialize<S: Serializer>(
        value: &[u8; 33],
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        serializer.collect_seq(value.iter())
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> std::result::Result<[u8; 33], D::Error> {
        let bytes = Vec::<u8>::deserialize(deserializer)?;
        bytes
            .try_into()
            .map_err(|_| serde::de::Error::custom("public key length"))
    }
}
impl SettlementCapsule {
    pub(in crate::basicswap::protocol_vault_async) fn from_retained(
        original: &state_leader_lock_spend::V6Engine,
        association: Association,
        source_v6: [u8; 32],
        policy: FundingPolicy,
        release: CachedRelease,
        now: u64,
    ) -> Result<Self> {
        association.validate()?;
        let state = &original.state;
        if state.stage != state_leader_lock_spend::Stage::Prepared
            || state.binding.source_v5 != association.source_v5
            || original.original.admission.session.digest() != association.session
            || state.binding.graph != association.graph
            || state
                .previous
                .prepared
                .as_ref()
                .ok_or(Failure::Reserved)?
                .digest()
                != association.ready_prepared
            || state.previous.stage != state_leader_recovery::Stage::Prepared
            || source_v6 == [0; 32]
        {
            return Err(Failure::Identity);
        }
        state.binding.live(now)?;
        let prepared = state.prepared.as_ref().ok_or(Failure::Reserved)?;
        prepared.validate(state, &original.original.admission.session)?;
        release.validate(&association, &state.binding)?;
        let pair = original.original.admission.session.direction.pair();
        policy.check_destination(pair.privacy)?;
        policy.validate(
            now,
            state.binding.expires.min(release.expires),
            state.previous.own.context.maker.scriptless_amount(),
        )?;
        let own = &state.previous.own;
        let (_, spend) = super::scalars(&own.spend)?;
        let local_view = leader_admission::peer_view_scalar(
            own.view
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
        )?;
        let peer_view = leader_admission::peer_view_scalar(
            own.peer_view
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
        )?;
        let joint_view = local_view + peer_view;
        let leader_point = CompressedEdwardsY(own.q)
            .decompress()
            .ok_or(Failure::Identity)?;
        let peer_point = CompressedEdwardsY(own.context.peer_q)
            .decompress()
            .ok_or(Failure::Identity)?;
        let recovery = state.previous.prepared.as_ref().ok_or(Failure::Reserved)?;
        recovery.validate(own, &state.previous.binding)?;
        let policy_json = policy.json()?;
        let capsule = Self {
            pair: (!pair.is_legacy()).then_some(pair),
            schema: 1,
            revision: 2,
            session: association.session,
            graph: association.graph,
            source_v6,
            v6_prepared: prepared.digest(&state.binding, state.operation, state.intent),
            v6_operation: state.operation,
            v6_intent: state.intent,
            binding: serde_json::from_slice(
                &serde_json::to_vec(&state.binding).map_err(|_| Failure::Encoding)?,
            )
            .map_err(|_| Failure::Encoding)?,
            association,
            leader_key: own
                .public
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            follower_key: own
                .context
                .kaf
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            lock: own.graph.lock.clone(),
            claim: state.binding.claim.clone(),
            lock_script: own.graph.lock_script.clone(),
            refund_script: own.graph.refund_script.clone(),
            refund: Zeroizing::new(recovery.refund.to_vec()),
            refund_spend: Zeroizing::new(recovery.refund_spend.to_vec()),
            compact: Zeroizing::new(prepared.compact.to_vec()),
            adaptor: Zeroizing::new(prepared.adaptor.to_vec()),
            msg4: prepared.frame.clone(),
            msg5: release.frame,
            msg4_until: state.binding.expires,
            msg5_until: release.expires,
            funding_valid_until: number(&policy.funding_valid_until)?,
            policy_json,
            wow_view: Zeroizing::new(joint_view.to_bytes()),
            wow_spend: Zeroizing::new(spend.to_bytes()),
            wow_leader_spend33: own.p.as_slice().try_into().map_err(|_| Failure::Identity)?,
            wow_leader_spend32: own.q,
            wow_peer_spend33: own
                .context
                .peer_p
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            wow_peer_spend32: own.context.peer_q,
            wow_joint_spend32: (leader_point + peer_point).compress().to_bytes(),
            wow_joint_view32: (ED25519_BASEPOINT_POINT * joint_view).compress().to_bytes(),
            wow_amount: own.context.maker.scriptless_amount(),
            wow_destination: policy.wow_destination,
            wow_max_fee: number(&policy.wow_max_fee)?,
            wow_fee_rate: number(&policy.wow_fee_per_weight)?,
            wow_fee_mask: number(&policy.wow_fee_mask)?,
            wow_min_confirmations: 10,
            wow_restore_origin: number(&policy.wow_restore_origin)?,
            wow_anchor: None,
            origin_watch_receipt: None,
            watch_receipt: None,
        };
        capsule.validate()?;
        Ok(capsule)
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::basicswap::protocol_vault_async) struct CachedRelease {
    pub(in crate::basicswap::protocol_vault_async) frame: Vec<u8>,
    pub(in crate::basicswap::protocol_vault_async) sent: u64,
    pub(in crate::basicswap::protocol_vault_async) expires: u64,
    pub(in crate::basicswap::protocol_vault_async) event: [u8; 32],
}
impl CachedRelease {
    fn validate(
        &self,
        association: &Association,
        binding: &leader_lock_spend::Binding,
    ) -> Result<()> {
        if self.frame.is_empty()
            || self.frame.len() > crate::basicswap::MAX_EVENT_BYTES
            || self.sent < binding.sent
            || self.sent >= binding.deadline
            || self
                .sent
                .checked_add(u64::from(leader_lock_spend::ACTIVE_MESSAGE_TTL_SECONDS))
                != Some(self.expires)
        {
            return Err(Failure::Clock);
        }
        let event: crate::basicswap::envelope::Event =
            serde_json::from_slice(&self.frame).map_err(|_| Failure::Encoding)?;
        if crate::basicswap::envelope::event_digest(&event).map_err(Failure::Protocol)?
            != self.event
            || event.id != hex::encode(self.event)
            || event.created_at < self.sent
            || event.created_at >= binding.deadline
            || event.kind != 4859
            || event
                .tags
                .iter()
                .filter(|t| t.first().is_some_and(|x| x == "expiration"))
                .count()
                != 1
            || !event.tags.iter().any(|t| {
                t.first().is_some_and(|x| x == "expiration")
                    && t.get(1).and_then(|x| x.parse::<u64>().ok()) == Some(self.expires)
            })
        {
            return Err(Failure::Identity);
        }
        let descriptor = owned_leader_recovery::Descriptor::parse(
            &association.recovery_descriptor,
            association.wallet,
        )?;
        let _ = descriptor;
        Ok(())
    }
}
/// Fields are private; only this module's acknowledged Started path constructs one.
pub(in crate::basicswap) struct ReservedReleaseEnvelope<'a> {
    session: [u8; 32],
    sent: u64,
    expires: u64,
    deadline: u64,
    message: LockReleaseMessage,
    seal: &'a ReleaseStarted,
}
impl ReservedReleaseEnvelope<'_> {
    pub(in crate::basicswap) fn session(&self) -> [u8; 32] {
        self.session
    }
    pub(in crate::basicswap) fn sent(&self) -> u64 {
        self.sent
    }
    pub(in crate::basicswap) fn expires(&self) -> u64 {
        self.expires
    }
    pub(in crate::basicswap) fn deadline(&self) -> u64 {
        self.deadline
    }
    pub(in crate::basicswap) fn encode(&self) -> crate::basicswap::Result<Zeroizing<Vec<u8>>> {
        if self.seal.session != self.session {
            return Err(WireError("MSG5 Started session differs"));
        }
        self.message.encode()
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::basicswap::protocol_vault_async) struct ReleaseStarted {
    session: [u8; 32],
    pending: [u8; 32],
    sent: u64,
    expires: u64,
    prepared: Option<CachedRelease>,
}
impl ReleaseStarted {
    pub(in crate::basicswap::protocol_vault_async) fn validate(
        &self,
        state: &state_leader_lock_spend::State,
        session: &ImmutableSession,
    ) -> Result<()> {
        if self.session != session.digest()
            || self.pending == [0; 32]
            || self.sent < state.binding.sent
            || self.sent >= state.binding.deadline
            || self
                .sent
                .checked_add(u64::from(leader_lock_spend::ACTIVE_MESSAGE_TTL_SECONDS))
                != Some(self.expires)
            || state.stage != state_leader_lock_spend::Stage::Prepared
        {
            return Err(Failure::Identity);
        }
        if let Some(prepared) = &self.prepared {
            if prepared.sent != self.sent || prepared.expires != self.expires {
                return Err(Failure::Identity);
            }
            validate_cached_event(
                &prepared.frame,
                session.leader_route,
                self.sent,
                self.expires,
                prepared.event,
            )?;
        }
        Ok(())
    }
}
fn validate_cached_event(
    frame: &[u8],
    route: [u8; 32],
    sent: u64,
    expires: u64,
    expected: [u8; 32],
) -> Result<()> {
    if frame.is_empty() || frame.len() > crate::basicswap::MAX_EVENT_BYTES {
        return Err(Failure::Encoding);
    }
    let event: crate::basicswap::envelope::Event =
        serde_json::from_slice(frame).map_err(|_| Failure::Encoding)?;
    let digest = crate::basicswap::envelope::event_digest(&event).map_err(Failure::Protocol)?;
    if digest != expected
        || event.id != hex::encode(digest)
        || event.pubkey != hex::encode(route)
        || event.kind != 4859
        || event.created_at < sent
        || event.created_at >= expires
        || !event.tags.iter().any(|t| t.as_slice() == ["t", "bsx"])
        || event
            .tags
            .iter()
            .filter(|t| t.first().is_some_and(|v| v == "expiration"))
            .count()
            != 1
        || !event.tags.iter().any(|t| {
            t.first().is_some_and(|v| v == "expiration")
                && t.get(1).and_then(|v| v.parse::<u64>().ok()) == Some(expires)
        })
    {
        return Err(Failure::Identity);
    }
    k256::schnorr::VerifyingKey::from_bytes((&route).into())
        .map_err(|_| Failure::Identity)?
        .verify_raw(
            &digest,
            &k256::schnorr::Signature::try_from(
                hex::decode(&event.sig)
                    .map_err(|_| Failure::Encoding)?
                    .as_slice(),
            )
            .map_err(|_| Failure::Encoding)?,
        )
        .map_err(|_| Failure::Identity)?;
    Ok(())
}
struct YieldOnce(bool);
impl std::future::Future for YieldOnce {
    type Output = ();
    fn poll(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<()> {
        if self.0 {
            std::task::Poll::Ready(())
        } else {
            self.0 = true;
            cx.waker().wake_by_ref();
            std::task::Poll::Pending
        }
    }
}
pub(in crate::basicswap::protocol_vault_async) async fn prepare_messages<
    S: AsyncFencedStore,
    C: LiveContext,
    R: CryptoRngCore,
>(
    authority: &Authority<S, C, R>,
    engine: &mut Engine<R>,
    registration: state_leader_settlement::PendingRegistration,
) -> Result<PublicResult> {
    load_current(authority, engine).await?;
    let now = authority.guard(engine)?;
    let (association, pending) = registration.into_parts();
    association.validate()?;
    let session = engine.session.digest();
    let v = engine.v6_mut()?;
    if v.state.stage != state_leader_lock_spend::Stage::Prepared
        || association.session != session
        || association.graph != v.state.binding.graph
        || association.source_v5 != v.state.binding.source_v5
        || association.ready_prepared
            != v.state
                .previous
                .prepared
                .as_ref()
                .ok_or(Failure::Reserved)?
                .digest()
        || pending == [0; 32]
    {
        return Err(Failure::Identity);
    }
    if v.state.settlement_release.is_some() {
        return Err(Failure::Reserved);
    }
    v.state.settlement_release = Some(ReleaseStarted {
        session,
        pending,
        sent: now,
        expires: now
            .checked_add(u64::from(leader_lock_spend::ACTIVE_MESSAGE_TTL_SECONDS))
            .ok_or(Failure::Clock)?,
        prepared: None,
    });
    persist(authority, engine).await?;
    authority.guard(engine)?;
    let mut draft = {
        let StateEngine::LeaderLockSpendV6(v) = &mut engine.flavor else {
            return Err(Failure::Identity);
        };
        let started = v
            .state
            .settlement_release
            .as_ref()
            .ok_or(Failure::Reserved)?;
        let prepared = v.state.prepared.as_ref().ok_or(Failure::Reserved)?;
        let payload = ReservedReleaseEnvelope {
            session,
            sent: started.sent,
            expires: started.expires,
            deadline: v.state.binding.deadline,
            message: LockReleaseMessage {
                bid: v.state.binding.bid,
                adaptor: Zeroizing::new(prepared.adaptor.to_vec()),
            },
            seal: started,
        };
        v.original
            .messaging
            .prepare_release(&payload, &mut engine.rng)
            .map_err(Failure::Protocol)?
    };
    loop {
        authority.guard(engine)?;
        if draft.advance_work(4096).map_err(Failure::Protocol)?
            == crate::basicswap::WorkProgress::Ready
        {
            break;
        }
        YieldOnce(false).await;
        authority.guard(engine)?;
    }
    let now = authority.guard(engine)?;
    let StateEngine::LeaderLockSpendV6(v) = &mut engine.flavor else {
        return Err(Failure::Identity);
    };
    let envelope = v
        .original
        .messaging
        .finish(session, draft, now, &mut engine.rng)
        .map_err(Failure::Protocol)?;
    let started = v
        .state
        .settlement_release
        .as_mut()
        .ok_or(Failure::Reserved)?;
    started.prepared = Some(CachedRelease {
        frame: envelope.as_bytes().to_vec(),
        sent: started.sent,
        expires: started.expires,
        event: *envelope.event_id(),
    });
    authority.guard(engine)?;
    persist(authority, engine).await?;
    authority.guard(engine)?;
    Ok(PublicResult::SettlementMessagesPrepared)
}

/// No public constructor: only exact retained claim verification creates this input.
pub(in crate::basicswap) struct ClaimExtraction {
    capsule: [u8; 32],
    transaction: [u8; 32],
    digest: [u8; 32],
    adaptor: Zeroizing<Vec<u8>>,
    leader: [u8; 33],
    peer: [u8; 33],
    peer_ed: [u8; 32],
    sighash: [u8; 32],
    observed: Zeroizing<Vec<u8>>,
}
type ClaimParts<'a> = (&'a [u8], &'a [u8; 33], &'a [u8; 33], &'a [u8; 32], &'a [u8]);
impl ClaimExtraction {
    pub(in crate::basicswap) fn parts(&self) -> ClaimParts<'_> {
        (
            &self.adaptor,
            &self.leader,
            &self.peer,
            &self.sighash,
            &self.observed,
        )
    }
    pub(in crate::basicswap) fn accept(
        self,
        mut scalar: Zeroizing<[u8; 32]>,
    ) -> crate::basicswap::Result<VerifiedClaim> {
        scalar.reverse();
        let ed = Zeroizing::new(
            Option::<EdScalar>::from(EdScalar::from_canonical_bytes(*scalar))
                .ok_or(WireError("claim share outside Ed25519 domain"))?,
        );
        if *ed == EdScalar::ZERO
            || (ED25519_BASEPOINT_POINT * *ed).compress().to_bytes() != self.peer_ed
        {
            return Err(WireError(
                "claim share differs from established Ed25519 key",
            ));
        }
        Ok(VerifiedClaim {
            peer_spend: scalar,
            claim_txid: self.transaction,
            claim_digest: self.digest,
            capsule: self.capsule,
        })
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WatchReceipt {
    schema: u8,
    preparation_digest32: String,
    address: String,
    restore_origin: String,
    start_height: String,
    scanned_height: String,
    tip_hash: String,
}
impl SettlementCapsule {
    fn validate_watch(&self, raw: &[u8]) -> Result<()> {
        if raw.is_empty() || raw.len() > 4096 {
            return Err(Failure::Encoding);
        }
        let r: WatchReceipt = serde_json::from_slice(raw).map_err(|_| Failure::Encoding)?;
        let origin = number(&r.restore_origin)?;
        if r.schema != 1
            || r.preparation_digest32 != hex::encode(self.preparation_digest())
            || r.address != self.watch_address_unchecked()
            || origin != self.wow_restore_origin
            || number(&r.start_height)? > origin
            || number(&r.scanned_height)? < origin
            || owner_keys::hex32(&r.tip_hash).map_err(Failure::Protocol)? == [0; 32]
        {
            return Err(Failure::Identity);
        }
        Ok(())
    }
    pub(in crate::basicswap::protocol_vault_async) fn retain_watch(
        &mut self,
        raw: Vec<u8>,
    ) -> Result<()> {
        self.validate_watch(&raw)?;
        let digest = hash(&raw);
        if self.origin_watch_receipt.is_none() {
            self.origin_watch_receipt = Some(digest);
        }
        self.watch_receipt = Some(Zeroizing::new(raw));
        Ok(())
    }
    pub(in crate::basicswap::protocol_vault_async) fn watch_request(
        &self,
    ) -> Result<(String, Zeroizing<[u8; 32]>, u64)> {
        Ok((
            wow_settlement::joint_watch_address(&self.settlement_view())?,
            Zeroizing::new(*self.wow_view),
            self.wow_restore_origin,
        ))
    }
    pub(in crate::basicswap::protocol_vault_async) fn has_watch(&self) -> bool {
        self.origin_watch_receipt.is_some() && self.watch_receipt.is_some()
    }
    pub(in crate::basicswap::protocol_vault_async) fn frame(
        &self,
        msg5: bool,
        now: u64,
    ) -> Result<&[u8]> {
        let (frame, until) = if msg5 {
            (&self.msg5, self.msg5_until)
        } else {
            (&self.msg4, self.msg4_until)
        };
        if now >= until {
            return Err(Failure::Clock);
        }
        Ok(frame)
    }
    pub(in crate::basicswap::protocol_vault_async) fn refund(&self, spend: bool) -> &[u8] {
        if spend {
            &self.refund_spend
        } else {
            &self.refund
        }
    }
    /// Digest of the exact authenticated original child checkpoint, never its contents.
    pub(in crate::basicswap::protocol_vault_async) fn original_child_digest(&self) -> [u8; 32] {
        self.source_v6
    }
    pub(in crate::basicswap::protocol_vault_async) fn unsigned_lock(&self) -> &[u8] {
        &self.lock
    }
    pub(in crate::basicswap::protocol_vault_async) fn claim_body(&self) -> &[u8] {
        &self.claim
    }
    pub(in crate::basicswap::protocol_vault_async) fn funding_deadline(&self) -> u64 {
        self.funding_valid_until
    }
    pub(in crate::basicswap::protocol_vault_async) fn acknowledgement(
        &self,
        checkpoint: [u8; 32],
        revision: u64,
        preflight: [u8; 32],
    ) -> Result<String> {
        if !self.has_watch() || revision < 3 {
            return Err(Failure::Reserved);
        }
        let lock: Transaction = deserialize(&self.lock).map_err(|_| Failure::Identity)?;
        serde_json::to_string(&serde_json::json!({"schema":1,"tag":"leader-settlement-prepared",
            "session32":hex::encode(self.session),"graphDigest32":hex::encode(self.graph),
            "reservationOperation32":hex::encode(self.association.reservation),"planDigest32":hex::encode(self.association.plan),"authorityHistory32":hex::encode(self.association.history),
            "sourceV5Digest32":hex::encode(self.association.source_v5),"readyPreparedDigest32":hex::encode(self.association.ready_prepared),"v6PreparedDigest32":hex::encode(self.v6_prepared),
            "preparationDigest32":hex::encode(self.preparation_digest()),"originWatchReceiptDigest32":hex::encode(self.origin_watch_receipt.ok_or(Failure::Reserved)?),
            "watchReceiptDigest32":hex::encode(hash(self.watch_receipt.as_ref().ok_or(Failure::Reserved)?)),
            "ltcPreflightDigest32":hex::encode(preflight),
            "capsuleDigest32":hex::encode(self.digest()),"checkpointDigest32":hex::encode(checkpoint),"checkpointRevision":revision.to_string(),"unsignedLockTxid":lock.compute_txid().to_string()
        })).map_err(|_|Failure::Encoding)
    }
    /// The parent txid commits the graph body, not the peer's signature nonce.
    pub(in crate::basicswap::protocol_vault_async) fn verify_observed_refund(&self, tx: &Transaction) -> Result<()> {
        let expected: Transaction = deserialize(&self.refund).map_err(|_| Failure::Identity)?;
        let lock: Transaction = deserialize(&self.lock).map_err(|_| Failure::Identity)?;
        if tx.input.len() != 1 || !super::observed_witness::same_body(tx, &expected) {
            return Err(Failure::Identity);
        }
        let witness = tx.input[0].witness.to_vec();
        if witness.len() != 4 || !witness[0].is_empty() || witness[3] != self.lock_script {
            return Err(Failure::Identity);
        }
        let prevout = lock.output.get(usize::try_from(tx.input[0].previous_output.vout).map_err(|_| Failure::Identity)?).ok_or(Failure::Identity)?;
        let script = ScriptBuf::from_bytes(self.lock_script.clone());
        super::observed_witness::verify_peer(tx, &script, prevout, &self.leader_key, &witness[1])?;
        super::observed_witness::verify_peer(tx, &script, prevout, &self.follower_key, &witness[2])
    }
    pub(in crate::basicswap::protocol_vault_async) fn claim(
        &self,
        raw: &[u8],
    ) -> Result<VerifiedClaim> {
        if raw.is_empty() || raw.len() > 400_000 {
            return Err(Failure::Encoding);
        }
        let claim: Transaction = deserialize(raw).map_err(|_| Failure::Encoding)?;
        if serialize(&claim) != raw
            || claim.input.len() != 1
            || !claim.input[0].script_sig.is_empty()
        {
            return Err(Failure::Identity);
        }
        let witness = claim.input[0].witness.to_vec();
        if witness.len() != 4 || !witness[0].is_empty() || witness[3] != self.lock_script {
            return Err(Failure::Identity);
        }
        let mut unsigned = claim.clone();
        unsigned.input[0].witness = Witness::new();
        if serialize(&unsigned) != self.claim {
            return Err(Failure::Identity);
        }
        let lock: Transaction = deserialize(&self.lock).map_err(|_| Failure::Identity)?;
        let output = lock
            .output
            .get(
                usize::try_from(claim.input[0].previous_output.vout)
                    .map_err(|_| Failure::Identity)?,
            )
            .ok_or(Failure::Identity)?;
        let message = SighashCache::new(&claim)
            .p2wsh_signature_hash(
                0,
                &ScriptBuf::from_bytes(self.lock_script.clone()),
                output.value,
                EcdsaSighashType::All,
            )
            .map_err(|_| Failure::Identity)?
            .to_byte_array();
        super::observed_witness::verify_peer(
            &claim, &ScriptBuf::from_bytes(self.lock_script.clone()), output,
            &self.follower_key, &witness[2],
        )?;
        let statement = ClaimExtraction {
            capsule: self.digest(),
            transaction: claim.compute_txid().to_byte_array(),
            digest: hash(raw),
            adaptor: Zeroizing::new(self.adaptor.to_vec()),
            leader: self.leader_key,
            peer: self.wow_peer_spend33,
            peer_ed: self.wow_peer_spend32,
            sighash: message,
            observed: Zeroizing::new(witness[1].clone()),
        };
        crate::basicswap::otves_arithmetic::extract_settlement_claim(statement)
            .map_err(Failure::Protocol)
    }
    pub(in crate::basicswap::protocol_vault_async) fn deposit(
        &mut self,
        raw: &[u8],
    ) -> Result<(Zeroizing<Vec<u8>>, [u8; 32], u64)> {
        let deposit = wow_deposit_evidence::admit(&self.settlement_view(), raw)?;
        let anchor = deposit.anchor();
        let transaction = deposit.transaction();
        let index = deposit.global_index();
        let bytes = deposit.stored_bytes();
        self.wow_anchor = Some(WowAnchor {
            height: anchor.height,
            hash: anchor.hash,
        });
        Ok((Zeroizing::new(bytes), transaction, index))
    }
    pub(in crate::basicswap::protocol_vault_async) fn prepare_sweep(
        &self,
        claim: &VerifiedClaim,
        raw: &[u8],
        entropy: Zeroizing<[u8; 64]>,
    ) -> Result<Zeroizing<Vec<u8>>> {
        let deposit = wow_deposit_evidence::admit(&self.settlement_view(), raw)?;
        Ok(wow_settlement::prepare(
            &self.settlement_view(),
            &claim.settlement_view(),
            &deposit,
            raw,
            entropy,
        )?
        .encode())
    }
    pub(in crate::basicswap::protocol_vault_async) fn sign_sweep(
        &self,
        claim: &VerifiedClaim,
        stored: &[u8],
        prep: &[u8],
        revision: u64,
    ) -> Result<(Vec<u8>, [u8; 32])> {
        let prep = wow_settlement::PreparedWowSweep::decode(
            &self.settlement_view(),
            &claim.settlement_view(),
            stored,
            prep,
        )?;
        let seal = PreparedSweepSeal {
            capsule: self.digest(),
            prep_digest: prep.digest(),
            revision,
        };
        let signed = wow_settlement::sign_exact(
            &self.settlement_view(),
            &claim.settlement_view(),
            &seal.settlement_view(),
            prep,
        )?;
        Ok((signed.bytes, signed.transaction))
    }
}

impl Association {
    pub(in crate::basicswap::protocol_vault_async) fn copy(&self) -> Result<Self> {
        serde_json::from_slice(&serde_json::to_vec(self).map_err(|_| Failure::Encoding)?)
            .map_err(|_| Failure::Encoding)
    }
    pub(in crate::basicswap::protocol_vault_async) fn pending_descriptor(
        &self,
        policy: &FundingPolicy,
        backend: [u8; 32],
        unsigned_lock: &[u8],
    ) -> Result<String> {
        self.validate()?;
        let descriptor =
            owned_leader_recovery::Descriptor::parse(&self.recovery_descriptor, self.wallet)?;
        let tx: Transaction = deserialize(unsigned_lock).map_err(|_| Failure::Identity)?;
        if tx
            .input
            .iter()
            .any(|i| !i.script_sig.is_empty() || !i.witness.is_empty())
        {
            return Err(Failure::Identity);
        }
        serde_json::to_string(&serde_json::json!({"schema":1,"session32":hex::encode(self.session),"graphDigest32":hex::encode(self.graph),
            "sourceV5Digest32":hex::encode(self.source_v5),"readyLocatorId":hex::encode(descriptor.locator()?),"readyPreparedDigest32":hex::encode(self.ready_prepared),
            "settlementNamespace32":hex::encode(self.namespace()),"readyAcknowledgementDigest32":hex::encode(self.ready_ack),
            "reservationOperation32":hex::encode(self.reservation),"planDigest32":hex::encode(self.plan),"authorityHistory32":hex::encode(self.history),
            "backendIdentity32":hex::encode(backend),"unsignedLockTxid":tx.compute_txid().to_string(),"policyJson":policy.json()?,"policyDigest32":hex::encode(policy.digest()?),
            "recoveryDescriptorJson":self.recovery_descriptor,"recoveryDescriptorDigest32":hex::encode(hash(self.recovery_descriptor.as_bytes()))
        })).map_err(|_|Failure::Encoding)
    }
}
pub(in crate::basicswap::protocol_vault_async) fn cached_release(
    v: &state_leader_lock_spend::V6Engine,
) -> Result<CachedRelease> {
    let started = v
        .state
        .settlement_release
        .as_ref()
        .ok_or(Failure::Reserved)?;
    started.validate(&v.state, &v.original.admission.session)?;
    let p = started.prepared.as_ref().ok_or(Failure::Reserved)?;
    Ok(CachedRelease {
        frame: p.frame.clone(),
        sent: p.sent,
        expires: p.expires,
        event: p.event,
    })
}

impl SettlementCapsule {
    fn watch_address_unchecked(&self) -> String {
        let mut bytes = match self.chain_pair().privacy {
            crate::basicswap::chain_pair::PrivacyAsset::Wownero => vec![0xb2, 0x20],
            crate::basicswap::chain_pair::PrivacyAsset::Monero => vec![18],
        };
        bytes.extend(self.wow_joint_spend32);
        bytes.extend(self.wow_joint_view32);
        monero_base58::encode_check(bytes)
    }
    pub(in crate::basicswap::protocol_vault_async) fn check_funding_window(
        &self,
        now: u64,
    ) -> Result<()> {
        if !self.has_watch() || now >= self.funding_valid_until {
            return Err(Failure::Clock);
        }
        let refund: Transaction = deserialize(self.refund(false)).map_err(|_| Failure::Identity)?;
        let sequence = refund.input.first().ok_or(Failure::Identity)?.sequence;
        super::ltc_evidence::check_completion_budget_for_pair(self.chain_pair(), now, self.msg4_until, self.msg5_until, sequence)?;
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::basicswap::protocol_vault_async) struct PendingDescriptor {
    schema: u8,
    session32: String,
    graph_digest32: String,
    source_v5_digest32: String,
    ready_locator_id: String,
    ready_prepared_digest32: String,
    settlement_namespace32: String,
    ready_acknowledgement_digest32: String,
    reservation_operation32: String,
    plan_digest32: String,
    authority_history32: String,
    backend_identity32: String,
    unsigned_lock_txid: String,
    policy_json: String,
    policy_digest32: String,
    recovery_descriptor_json: String,
    recovery_descriptor_digest32: String,
}
impl PendingDescriptor {
    pub(in crate::basicswap::protocol_vault_async) fn parse(
        text: &str,
        wallet: [u8; 32],
    ) -> Result<(Self, Association)> {
        if text.is_empty() || text.len() > 384 * 1024 {
            return Err(Failure::Encoding);
        }
        let p: Self = serde_json::from_str(text).map_err(|_| Failure::Encoding)?;
        let hex = |v: &str| owner_keys::hex32(v).map_err(Failure::Protocol);
        let descriptor =
            owned_leader_recovery::Descriptor::parse(&p.recovery_descriptor_json, wallet)?;
        let a = Association {
            wallet,
            protocol_namespace: descriptor.namespace()?.0,
            session: hex(&p.session32)?,
            graph: hex(&p.graph_digest32)?,
            reservation: hex(&p.reservation_operation32)?,
            plan: hex(&p.plan_digest32)?,
            history: hex(&p.authority_history32)?,
            source_v5: hex(&p.source_v5_digest32)?,
            ready_prepared: hex(&p.ready_prepared_digest32)?,
            ready_ack: hex(&p.ready_acknowledgement_digest32)?,
            recovery_descriptor: p.recovery_descriptor_json.clone(),
            recovery_acknowledgement: String::new(),
        };
        descriptor.settlement_association(&a)?;
        if p.schema != 1
            || p.recovery_descriptor_digest32
                != hex::encode(hash(p.recovery_descriptor_json.as_bytes()))
            || p.ready_locator_id != hex::encode(descriptor.locator()?)
            || p.settlement_namespace32 != hex::encode(a.namespace())
            || p.policy_digest32 != hex::encode(FundingPolicy::parse(&p.policy_json)?.digest()?)
            || hex(&p.backend_identity32)? == [0; 32]
        {
            return Err(Failure::Identity);
        }
        Ok((p, a))
    }
    pub(in crate::basicswap::protocol_vault_async) fn backend(&self) -> Result<[u8; 32]> {
        owner_keys::hex32(&self.backend_identity32).map_err(Failure::Protocol)
    }
    pub(in crate::basicswap::protocol_vault_async) fn verify_capsule(
        &self,
        capsule: &SettlementCapsule,
    ) -> Result<()> {
        let expected = capsule.association.pending_descriptor(
            &FundingPolicy::parse(&capsule.policy_json)?,
            self.backend()?,
            capsule.unsigned_lock(),
        )?;
        let p: serde_json::Value =
            serde_json::from_str(&expected).map_err(|_| Failure::Encoding)?;
        let actual = serde_json::to_value(self).map_err(|_| Failure::Encoding)?;
        if p != actual {
            return Err(Failure::Identity);
        }
        Ok(())
    }
}

#[cfg(any(test, feature = "browser-funded-leader-fixtures"))]
impl SettlementCapsule {
    pub(in crate::basicswap::protocol_vault_async) fn synthetic_evidence(
        &self,
        ring: bool,
    ) -> Vec<u8> {
        wow_deposit_evidence::synthetic_capsule_evidence(&self.settlement_view(), ring)
    }
    pub(in crate::basicswap::protocol_vault_async) fn synthetic_public_transaction_evidence(
        &self,
        transaction: &[u8],
        ring: bool,
    ) -> Result<Vec<u8>> {
        wow_deposit_evidence::synthetic_public_transaction_evidence(
            &self.settlement_view(), transaction, ring,
        ).map_err(|_| Failure::Statement)
    }
}

impl SettlementCapsule {
    pub(in crate::basicswap::protocol_vault_async) fn validate_cached_sweep(
        &self,
        claim: &VerifiedClaim,
        stored: &[u8],
        preparation: &[u8],
        wire: &[u8],
        local: [u8; 32],
    ) -> Result<()> {
        wow_settlement::validate_cached(
            &self.settlement_view(),
            &claim.settlement_view(),
            stored,
            preparation,
            wire,
            &local,
        )
        .map_err(Failure::from)
    }
}

impl SettlementCapsule {
    pub(in crate::basicswap::protocol_vault_async) fn wow_prior_height(&self) -> Option<u64> {
        self.wow_anchor.as_ref().map(|v| v.height)
    }
}
#[cfg(test)]
impl SettlementCapsule {
    pub(in crate::basicswap::protocol_vault_async) fn changed_prior_evidence(&self) -> Vec<u8> {
        wow_deposit_evidence::synthetic_capsule_evidence_changed_prior(
            &self.settlement_view(),
            false,
        )
    }
}

pub(in crate::basicswap::protocol_vault_async) struct FundingDetails {
    pub(in crate::basicswap::protocol_vault_async) msg4: String,
    pub(in crate::basicswap::protocol_vault_async) msg5: String,
    pub(in crate::basicswap::protocol_vault_async) funding_until: String,
    pub(in crate::basicswap::protocol_vault_async) wow_address: String,
    pub(in crate::basicswap::protocol_vault_async) wow_origin: String,
    pub(in crate::basicswap::protocol_vault_async) lock_txid: String,
}
impl SettlementCapsule {
    pub(in crate::basicswap::protocol_vault_async) fn public_funding_details(
        &self,
    ) -> Result<FundingDetails> {
        let lock: Transaction = deserialize(&self.lock).map_err(|_| Failure::Identity)?;
        Ok(FundingDetails {
            msg4: self.msg4_until.to_string(),
            msg5: self.msg5_until.to_string(),
            funding_until: self.funding_valid_until.to_string(),
            wow_address: self.watch_address_unchecked(),
            wow_origin: self.wow_restore_origin.to_string(),
            lock_txid: lock.compute_txid().to_string(),
        })
    }
}

impl SettlementCapsule {
    fn settlement_view(&self) -> wow_settlement::SettlementCapsule<'_> {
        wow_settlement::Capsule::LeaderClaim(self).view()
    }
}
impl VerifiedClaim {
    fn settlement_view(&self) -> wow_settlement::VerifiedClaim<'_> {
        wow_settlement::Share::LeaderClaim(self).view()
    }
}
impl PreparedSweepSeal {
    fn settlement_view(&self) -> wow_settlement::PreparedSweepSeal<'_> {
        wow_settlement::Seal::LeaderClaim(self).view()
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct DepositCandidates {
    schema: u8,
    preparation_digest32: String,
    candidates: Vec<String>,
    verified: bool,
}
pub(in crate::basicswap::protocol_vault_async) fn validate_deposit_candidates(
    raw: &[u8],
    preparation: [u8; 32],
) -> Result<String> {
    if raw.len() > 4096 {
        return Err(Failure::Encoding);
    }
    let value: DepositCandidates = serde_json::from_slice(raw).map_err(|_| Failure::Encoding)?;
    if value.schema != 1
        || value.verified
        || value.preparation_digest32 != hex::encode(preparation)
        || value.candidates.len() > 16
    {
        return Err(Failure::Identity);
    }
    let mut seen = std::collections::BTreeSet::new();
    for candidate in &value.candidates {
        let tx = owner_keys::hex32(candidate).map_err(Failure::Protocol)?;
        if hex::encode(tx) != *candidate || !seen.insert(tx) {
            return Err(Failure::Identity);
        }
    }
    String::from_utf8(raw.to_vec()).map_err(|_| Failure::Encoding)
}

#[cfg(test)]
mod deposit_candidate_tests {
    use super::*;
    fn response(ids: Vec<String>) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({"schema":1,"preparationDigest32":hex::encode([7u8;32]),"candidates":ids,"verified":false})).unwrap()
    }
    #[test]
    fn deposit_candidates_remain_unverified_and_bound() {
        let valid = response(vec![hex::encode([1u8; 32])]);
        assert!(validate_deposit_candidates(&valid, [7; 32]).is_ok());
        assert!(validate_deposit_candidates(&valid, [8; 32]).is_err());
        for update in [
            serde_json::json!({"verified":true}),
            serde_json::json!({"schema":2}),
            serde_json::json!({"extra":1}),
        ] {
            let mut changed: serde_json::Value = serde_json::from_slice(&valid).unwrap();
            changed
                .as_object_mut()
                .unwrap()
                .extend(update.as_object().unwrap().clone());
            assert!(
                validate_deposit_candidates(&serde_json::to_vec(&changed).unwrap(), [7; 32])
                    .is_err()
            );
        }
    }
    #[test]
    fn deposit_candidates_refuse_duplicates_invalid_ids_and_overflow() {
        for ids in [
            vec!["invalid".into()],
            vec!["AB".repeat(32)],
            vec!["11".repeat(32), "11".repeat(32)],
            (0..17).map(|n| hex::encode([n; 32])).collect(),
        ] {
            assert!(validate_deposit_candidates(&response(ids), [7; 32]).is_err());
        }
        assert!(validate_deposit_candidates(&response(vec![]), [7; 32]).is_ok());
    }
}

#[cfg(test)]
#[test]
fn leader_previews_only_a_matching_payout_address() {
    use crate::basicswap::chain_pair::PrivacyAsset;
    let mut policy = FundingPolicy {
        schema: 1,
        wow_destination: "4B33mFPMq6mKi7Eiyd5XuyKRVMGVZz1Rqb9ZTyGApXW5d1aT7UBDZ89ewmnWFkzJ5wPd2SFbn313vCT8a4E2Qf4KQH4pNey".into(),
        wow_max_fee: "100".into(),
        wow_fee_per_weight: "1".into(),
        wow_fee_mask: "1".into(),
        wow_restore_origin: "10".into(),
        funding_valid_until: "1000".into(),
        wow_min_confirmations: 10,
        ltc_lock_min_confirmations: 6,
        ltc_release_margin_seconds: RELEASE_MARGIN_SECONDS,
        refund_spend_min_confirmations: 6,
    };
    assert!(policy.assert_preview(900, 1000, PrivacyAsset::Monero).is_ok());
    assert!(policy.assert_preview(900, 1000, PrivacyAsset::Wownero).is_err());
    policy.wow_destination.pop();
    assert!(policy.assert_preview(900, 1000, PrivacyAsset::Monero).is_err());
}
