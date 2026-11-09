//! Same retained responder admission and committed public funding projection only.
use super::{
    leader_admission::{AdmittedLeaderBid, ApprovedInput, ApprovedOutput, LeaderTemplateApproval},
    leader_materializer::LeaderProtocolMessaging,
    own_offer_admission::MakerApproval,
    *,
};
use crate::basicswap::{
    outbox::{
        owned_offer::{OwnedResponderMessaging, OwnerContext},
        CheckpointStore,
    },
    MAX_EVENT_BYTES,
};
use bitcoin::{hashes::Hash, Txid};
use std::str::FromStr;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct TemplateInput {
    txid: String,
    vout: u32,
    sequence: u32,
    value: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct TemplateChange {
    value: String,
    script: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct TemplateClaim {
    approval_id32: String,
    destination20: String,
    inputs: Vec<TemplateInput>,
    change: Option<TemplateChange>,
    max_fee: String,
    deadline: String,
}
fn number(value: &str) -> Result<u64> {
    if value.is_empty()
        || value.len() > 20
        || (value.len() > 1 && value.starts_with('0'))
        || !value.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(Failure::Identity);
    }
    value.parse().map_err(|_| Failure::Identity)
}
fn lower_hex<const N: usize>(value: &str) -> Result<[u8; N]> {
    if value.len() != N * 2
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(Failure::Identity);
    }
    hex::decode(value)
        .ok()
        .and_then(|v| v.try_into().ok())
        .ok_or(Failure::Identity)
}
impl TemplateClaim {
    pub(super) fn deadline(&self) -> Result<u64> {
        number(&self.deadline)
    }
    pub(super) fn approval(self, maker: &MakerApproval) -> Result<LeaderTemplateApproval> {self.approval_source(maker)}
    #[cfg(feature="basicswap-owned-reverse")]
    pub(super) fn approval_reverse(self, requester:&super::reverse_admission::ReverseRequesterApproval)->Result<LeaderTemplateApproval> {self.approval_source(requester)}
    fn approval_source(self,maker:&impl super::leader_approval::LeaderApprovalSource)->Result<LeaderTemplateApproval> {
        if self.inputs.is_empty() || self.inputs.len() > 256 {
            return Err(Failure::Identity);
        }
        let mut inputs = Vec::with_capacity(self.inputs.len());
        for input in self.inputs {
            let canonical = lower_hex::<32>(&input.txid)?;
            let txid = Txid::from_str(&input.txid).map_err(|_| Failure::Identity)?;
            if canonical == [0; 32] || input.sequence != 0xfffffffd {
                return Err(Failure::Identity);
            }
            inputs.push(ApprovedInput::new(
                txid.to_byte_array(),
                input.vout,
                input.sequence,
                number(&input.value)?,
            ));
        }
        let mut outputs = vec![ApprovedOutput::Swap];
        if let Some(change) = self.change {
            let script = lower_hex::<22>(&change.script)?;
            if script[..2] != [0, 20] || number(&change.value)? < 546 {
                return Err(Failure::Identity);
            }
            outputs.push(ApprovedOutput::Change {
                value: number(&change.value)?,
                script: script.to_vec(),
            });
        }
        LeaderTemplateApproval::new(
            maker,
            lower_hex(&self.approval_id32)?,
            lower_hex(&self.destination20)?,
            inputs,
            outputs,
            number(&self.max_fee)?,
            number(&self.deadline)?,
        )
    }
}
pub(super) struct Admission {
    pub(super) admitted: AdmittedLeaderBid,
    pub(super) messaging: Box<dyn LeaderProtocolMessaging>,
}
pub(super) fn admit<S: CheckpointStore + 'static, C: OwnerContext + 'static>(
    mut owner: OwnedResponderMessaging<S, C>,
    maker: MakerApproval,
    template: LeaderTemplateApproval,
    bid: &[u8],
    splits: &[Vec<u8>],
    context: &impl OwnerContext,
) -> Result<Admission> {
    if bid.is_empty()
        || bid.len() > MAX_EVENT_BYTES
        || splits.len() != 4
        || splits
            .iter()
            .any(|v| v.is_empty() || v.len() > MAX_EVENT_BYTES)
    {
        return Err(Failure::Identity);
    }
    owner.receive_follower_bid(bid).map_err(Failure::Protocol)?;
    for split in splits {
        owner
            .accept_follower_split(split)
            .map_err(Failure::Protocol)?;
    }
    let (parent, proof) = owner.verified_follower().map_err(Failure::Protocol)?;
    let now = context.observe().map_err(Failure::Protocol)?.now;
    let trade = owner.initial_trade_cutoff().is_some();
    let admitted = if trade {
        AdmittedLeaderBid::new_initial_trade(&owner, maker, template, parent, proof, now)?
    } else { AdmittedLeaderBid::new(owner.route(), maker, template, parent, proof, now)? };
    let messaging = if trade { owner.bind_initial_trade(&admitted) } else { owner.bind(&admitted) }
        .map_err(Failure::Protocol)?;
    Ok(Admission {
        admitted,
        messaging: Box::new(messaging),
    })
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FundingPreview {
    pub(super) schema: u8,
    pub(super) tag: &'static str,
    pub(super) unsigned_lock: Vec<u8>,
    pub(super) lock_txid: String,
    pub(super) lock_vout: u32,
    pub(super) lock_output_script: Vec<u8>,
    pub(super) lock_script: Vec<u8>,
    pub(super) kal: Vec<u8>,
    pub(super) graph_digest32: String,
    pub(super) template_commitment32: String,
    pub(super) session32: String,
    pub(super) store_namespace32: String,
    pub(super) owner_scope32: String,
    pub(super) maker_approval32: String,
    pub(super) checkpoint_revision: String,
    pub(super) checkpoint_digest32: String,
    pub(super) valid_until: u64,
    pub(super) funding_ready: bool,
}
