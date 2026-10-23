//! Slate construction: building Grin transaction slates step by step.
//!
//! Two ceremonies, each three states:
//!
//! ```text
//! Standard (sender-driven):
//!   S1 (sender init)         : sender shares blind excess pubkey + nonce + offset
//!     ↓
//!   S2 (receiver round)      : receiver adds output + their pubkey/nonce + partial sig
//!     ↓
//!   S3 (sender finalize)     : sender adds partial sig, aggregates, kernel signed
//!
//! Invoice (receiver-driven, "pay this invoice" UX):
//!   I1 (receiver init)       : receiver declares amount + their output + pubkey/nonce
//!     ↓
//!   I2 (sender round)        : sender adds their pubkey/nonce + partial sig
//!     ↓
//!   I3 (receiver finalize)   : receiver adds their partial + aggregates kernel sig
//! ```
//!
//! Same multi-party Schnorr math underneath both flows: the difference is
//! who's first and what the slate looks like at each state. Each ceremony
//! lives in its own submodule:
//!
//! - [`standard`]: `sender_init_s1`, `receiver_round_s2`, `sender_finalize_s3`
//! - [`invoice`]:  `receiver_init_i1`, `sender_round_i2`, `receiver_finalize_i3`
//!
//! The shared `SenderContext` and `ReceiverContext` types live here at the
//! module root because both ceremonies use them: the sender persists a
//! `SenderContext` across rounds in either flow; ditto the receiver.
//!
//! ## What's in S1 / I1
//!
//! Per a real `grin-wallet` `init_send_tx` response, an S1 slate contains
//! only:
//! - version, id (UUID), state code "S1"
//! - kernel offset
//! - amount + fee
//! - one `ParticipantData` entry: the sender's `xs` (excess pubkey) and
//!   `nonce` (public nonce point). No partial signature yet.
//!
//! The sender's actual inputs + change output don't appear in the slate
//! at S1; they're added later, or kept private and only their summed
//! commitments are committed to via the offset and excess key. This is
//! the "compact slate" model that Grin moved to in v4.
//!
//! I1 is similar but inverted: the receiver's output (commit + bulletproof)
//! IS in the slate at I1 since the receiver knows the amount; the sender's
//! inputs/change get added in I2.

use crate::kernel::KernelFeatures;
use crate::schnorr::Signature;

mod invoice;
mod standard;

#[cfg(test)]
mod tests;

pub use invoice::{
    receiver_finalize_i3, receiver_init_i1, receiver_init_i1_with_id, sender_round_i2,
    ReceiverFinalizeI3Output, ReceiverFinalizeI3Params, ReceiverInitI1Output, ReceiverInitI1Params,
    SenderRoundI2Output, SenderRoundI2Params,
};
pub use standard::{
    receiver_round_s2, sender_finalize_s3, sender_init_s1, sender_init_s1_with_id,
    ReceiverRoundOutput, ReceiverRoundParams, SenderFinalizeOutput, SenderFinalizeParams,
    SenderInitOutput, SenderInitParams,
};

// ============================================================================
// Shared persistent state: used by both ceremonies
// ============================================================================

/// Private state the sender holds between init and finalize. Don't share.
///
/// Serializable so wallet shells can persist the context (in session
/// state, IndexedDB, etc.) across the slate-exchange round-trip: the
/// sender may close the popup between sending S1 and receiving S2.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SenderContext {
    pub slate_id: String,
    pub amount: u64,
    pub fee: u64,
    pub kernel_features: KernelFeatures,
    #[serde(with = "crate::slate::hex_serde")]
    pub sender_blind_excess: [u8; 32],
    #[serde(with = "crate::slate::hex_serde")]
    pub kernel_nonce: [u8; 32],
    #[serde(with = "crate::slate::hex_serde")]
    pub kernel_offset: [u8; 32],
    /// Exact public initiation, retained privately for compact reconstruction.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_slate: Option<crate::slate::SlateV4>,
}

/// Private state the receiver holds between rounds. Serializable for
/// the same popup-close-survives-roundtrip reason as SenderContext.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ReceiverContext {
    pub slate_id: String,
    pub amount: u64,
    #[serde(with = "crate::slate::hex_serde")]
    pub output_blind: [u8; 32],
    #[serde(with = "crate::slate::hex_serde")]
    pub kernel_nonce: [u8; 32],
    #[serde(with = "crate::slate::hex_serde_33")]
    pub commitment: [u8; 33],
    #[serde(with = "crate::slate::hex_serde")]
    pub rewind_nonce: [u8; 32],
    /// Absent only in legacy contexts whose excess did not subtract the offset.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "optional_offset"
    )]
    pub initial_offset: Option<[u8; 32]>,
    /// Exact original I1, including our unchanged output proof.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_slate: Option<crate::slate::SlateV4>,
}

// ============================================================================
// Shared private helpers: partial-signature ↔ slate-part encoding
// ============================================================================

/// Pack the participant's own public nonce X and partial scalar, matching
/// the reference aggsig sign_single wire representation. The challenge still
/// uses the aggregate nonce; these are distinct inputs to the protocol.
pub(super) fn partial_to_slate_part(public_nonce: &[u8; 33], partial_s: &[u8; 32]) -> [u8; 64] {
    let mut out = [0u8; 64];
    out[..32].copy_from_slice(&public_nonce[1..33]);
    out[32..].copy_from_slice(partial_s);
    out
}

/// Inverse of [`partial_to_slate_part`]: recover the partial scalar from
/// a slate `part` field after preparation verifies its bound nonce encoding.
pub(super) fn slate_part_to_partial(slate_part: &[u8; 64]) -> [u8; 32] {
    let mut out = [0u8; 32];
    out.copy_from_slice(&slate_part[32..]);
    out
}

/// Extract the 64-byte compact sig bytes from a Signature wrapper.
pub(super) fn extract_sig_bytes(sig: &Signature) -> [u8; 64] {
    sig.0
}
#[derive(Clone, Copy)]
struct RetainedRound<'a> {
    original: Option<&'a crate::slate::SlateV4>,
    slate_id: &'a str,
    amount: u64,
    fee: Option<u64>,
    features: KernelFeatures,
    own_excess: &'a [u8; 32],
    own_nonce: &'a [u8; 32],
    invoice: bool,
}

/// Validate an exact two-party response using the original public transcript.
fn normalize_response(
    response: &crate::slate::SlateV4,
    retained: RetainedRound<'_>,
) -> Result<crate::slate::SlateV4, String> {
    let RetainedRound {
        original,
        slate_id,
        amount,
        fee,
        features,
        own_excess,
        own_nonce,
        invoice,
    } = retained;
    use crate::slate::{ParticipantDataV4, SlateStateV4};
    let xs = crate::secp256k1::public_key_from_secret_key(own_excess)?;
    let nonce = crate::secp256k1::public_key_from_secret_key(own_nonce)?;
    let expected_state = if invoice {
        SlateStateV4::Invoice2
    } else {
        SlateStateV4::Standard2
    };
    if response.sta != expected_state
        || response.id != slate_id
        || response.num_parts != 2
        || response.ver.version != 4
        || !(1..=2).contains(&response.sigs.len())
    {
        return Err("response state, identity or participant shape differs".into());
    }
    if let Some(initial) = original {
        let initial_state = if invoice {
            SlateStateV4::Invoice1
        } else {
            SlateStateV4::Standard1
        };
        if initial.sta != initial_state
            || initial.id != slate_id
            || initial.num_parts != 2
            || initial.amt != amount
            || initial.sigs.len() != 1
            || initial.sigs[0].xs != xs
            || initial.sigs[0].nonce != nonce
            || initial.sigs[0].part.is_some()
            || response.ver != initial.ver
            || response.ttl != initial.ttl
            || response.proof != initial.proof
        {
            return Err("retained original transcript differs from private context".into());
        }
    } else if response.ver.block_header_version != 2
        || response.ttl != 0
        || response.proof.is_some()
    {
        return Err("original transcript is required for this response policy".into());
    }
    let mut normalized = response.clone();
    if normalized.amt == 0 {
        normalized.amt = amount;
    }
    if normalized.amt != amount {
        return Err("response amount differs from original context".into());
    }
    if let Some(expected) = fee {
        if normalized.fee == 0 {
            normalized.fee = expected;
        }
        if normalized.fee != expected {
            return Err("response fee differs from original context".into());
        }
    }
    let actual = KernelFeatures::from_slate_fields(
        normalized.feat,
        normalized.fee,
        normalized.feat_args.as_ref().map(|v| v.lock_hgt),
    )?;
    let expected = match features {
        KernelFeatures::Plain { .. } => KernelFeatures::Plain {
            fee: normalized.fee,
        },
        KernelFeatures::HeightLocked { lock_height, .. } => KernelFeatures::HeightLocked {
            fee: normalized.fee,
            lock_height,
        },
        KernelFeatures::Nrd {
            relative_height, ..
        } => KernelFeatures::Nrd {
            fee: normalized.fee,
            relative_height,
        },
        KernelFeatures::Coinbase => {
            return Err("interactive transaction cannot use a coinbase kernel".into())
        }
    };
    if actual != expected {
        return Err("response kernel policy differs from original context".into());
    }
    let mut peer = None;
    let mut own_seen = false;
    for participant in &response.sigs {
        if participant.xs == xs || participant.nonce == nonce {
            if own_seen
                || participant.xs != xs
                || participant.nonce != nonce
                || participant.part.is_some()
            {
                return Err("response changed or duplicated our original participant".into());
            }
            own_seen = true;
        } else if peer.replace(participant.clone()).is_some() {
            return Err("response has duplicate or extra peer participants".into());
        }
    }
    let peer = peer.ok_or("response is missing the peer participant")?;
    let own = ParticipantDataV4 {
        xs,
        nonce,
        part: None,
    };
    normalized.sigs = vec![own, peer];
    Ok(normalized)
}

pub(super) struct SignaturePreparation {
    pub slate: crate::slate::SlateV4,
    pub peer_partial: [u8; 32],
    pub r_total: [u8; 33],
    pub p_total: [u8; 33],
    pub message: [u8; 32],
}
fn prepare_signature(mut slate: crate::slate::SlateV4) -> Result<SignaturePreparation, String> {
    use secp256k1zkp::{ContextFlag, Secp256k1, Signature};
    let own = &slate.sigs[0];
    let peer = &slate.sigs[1];
    let part = peer
        .part
        .ok_or("response is missing the peer partial signature")?;
    let r_total = crate::schnorr::point_add(&own.nonce, &peer.nonce)?;
    let p_total = crate::schnorr::point_add(&own.xs, &peer.xs)?;
    let message = KernelFeatures::from_slate_fields(
        slate.feat,
        slate.fee,
        slate.feat_args.as_ref().map(|v| v.lock_hgt),
    )?
    .sig_msg()?;
    // Issued Smirk JSON hex-encoded raw bytes; stock JSON converts its container.
    let alternate = Signature::from_raw_data(&part)
        .map_err(|_| "invalid partial container")?
        .serialize_compact(&Secp256k1::with_caps(ContextFlag::None));
    let mut candidates = vec![part];
    if alternate != part {
        candidates.push(alternate);
    }
    let mut accepted = None;
    for candidate in candidates {
        // Stock uses its own nonce X; issued Smirk replies used aggregate X.
        if candidate[..32] != peer.nonce[1..] && candidate[..32] != r_total[1..] {
            continue;
        }
        let partial = slate_part_to_partial(&candidate);
        if crate::schnorr::partial_verify(
            &partial,
            &peer.nonce,
            &peer.xs,
            &r_total,
            &p_total,
            &message,
        )
        .unwrap_or(false)
        {
            let mut canonical = candidate;
            canonical[..32].copy_from_slice(&peer.nonce[1..]);
            if let Some((prior, _)) = accepted {
                if prior != canonical {
                    return Err("partial signature representation is ambiguous".into());
                }
            } else {
                accepted = Some((canonical, partial));
            }
        }
    }
    let (canonical, peer_partial) =
        accepted.ok_or("peer partial signature does not verify against its bound nonce")?;
    slate.sigs[1].part = Some(canonical);
    Ok(SignaturePreparation {
        slate,
        peer_partial,
        r_total,
        p_total,
        message,
    })
}

impl SenderContext {
    pub(super) fn prepare(
        &self,
        response: &crate::slate::SlateV4,
    ) -> Result<SignaturePreparation, String> {
        prepare_signature(normalize_response(
            response,
            RetainedRound {
                original: self.original_slate.as_ref(),
                slate_id: &self.slate_id,
                amount: self.amount,
                fee: Some(self.fee),
                features: self.kernel_features,
                own_excess: &self.sender_blind_excess,
                own_nonce: &self.kernel_nonce,
                invoice: false,
            },
        )?)
    }
}
impl ReceiverContext {
    pub(super) fn signing_excess(&self) -> Result<[u8; 32], String> {
        let offset = self.initial_offset.unwrap_or([0; 32]);
        crate::transaction::validate_offset(&offset)?;
        Ok(crate::blind::sub(&self.output_blind, &offset))
    }
    pub(super) fn prepare(
        &self,
        response: &crate::slate::SlateV4,
    ) -> Result<SignaturePreparation, String> {
        if crate::bulletproof::pedersen_commit(self.amount, &self.output_blind)? != self.commitment
        {
            return Err("receiver output differs from retained private context".into());
        }
        if let (Some(offset), Some(initial)) = (self.initial_offset, &self.original_slate) {
            if offset != initial.off {
                return Err("receiver initial offset differs from original transcript".into());
            }
        }
        let initial = self.original_slate.as_ref();
        let (fee, features) = if let Some(slate) = initial {
            (
                if slate.fee == 0 {
                    None
                } else {
                    Some(slate.fee)
                },
                KernelFeatures::from_slate_fields(
                    slate.feat,
                    slate.fee,
                    slate.feat_args.as_ref().map(|v| v.lock_hgt),
                )?,
            )
        } else {
            (None, KernelFeatures::Plain { fee: response.fee })
        };
        prepare_signature(normalize_response(
            response,
            RetainedRound {
                original: initial,
                slate_id: &self.slate_id,
                amount: self.amount,
                fee,
                features,
                own_excess: &self.signing_excess()?,
                own_nonce: &self.kernel_nonce,
                invoice: true,
            },
        )?)
    }
}

mod optional_offset {
    use serde::{Deserialize, Deserializer, Serializer};
    pub fn serialize<S: Serializer>(
        value: &Option<[u8; 32]>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        match value {
            Some(bytes) => serializer.serialize_some(&hex::encode(bytes)),
            None => serializer.serialize_none(),
        }
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<[u8; 32]>, D::Error> {
        Option::<String>::deserialize(deserializer)?
            .map(|text| {
                hex::decode(text)
                    .map_err(serde::de::Error::custom)?
                    .try_into()
                    .map_err(|_| serde::de::Error::custom("initial offset must be 32 bytes"))
            })
            .transpose()
    }
}
