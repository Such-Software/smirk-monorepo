//! Chain-economic view over distinct genuine forward/reverse leader origins.
//! The historical `maker` JSON field keeps its original forward bytes.
use super::own_offer_admission::MakerApproval;
use crate::basicswap::{Offer, Result};
use serde::{Deserialize, Serialize};

pub(super) trait LeaderApprovalSource {
    fn validate(&self)->Result<()>;
    fn commitment(&self)->[u8;32];
    fn terms(&self)->Offer;
    fn deadline(&self)->u64;
    fn script_amount(&self)->u64;
    fn script_fee(&self)->u64;
}
impl LeaderApprovalSource for MakerApproval {
    fn validate(&self)->Result<()> {self.validate()}
    fn commitment(&self)->[u8;32] {self.commitment()}
    fn terms(&self)->Offer {self.terms()}
    fn deadline(&self)->u64 {self.deadline}
    fn script_amount(&self)->u64 {self.terms().amount_from}
    fn script_fee(&self)->u64 {self.fee_from}
}
#[cfg(feature = "basicswap-owned-reverse")]
impl LeaderApprovalSource for super::reverse_admission::ReverseRequesterApproval {
    fn validate(&self)->Result<()> {self.validate()}
    fn commitment(&self)->[u8;32] {self.commitment()}
    fn terms(&self)->Offer {self.terms()}
    fn deadline(&self)->u64 {self.deadline()}
    fn script_amount(&self)->u64 {self.economics().ltc_amount}
    fn script_fee(&self)->u64 {self.economics().ltc_fee_rate}
}
#[derive(Clone,Serialize,Deserialize,PartialEq,Eq)]
#[serde(untagged)]
pub(in crate::basicswap) enum LeaderApproval {
    Forward(MakerApproval),
    #[cfg(feature = "basicswap-owned-reverse")]
    Reverse(super::reverse_admission::ReverseRequesterApproval),
}
impl LeaderApproval {
    fn source(&self)->&dyn LeaderApprovalSource {match self {
        Self::Forward(a)=>a,
        #[cfg(feature = "basicswap-owned-reverse")]
        Self::Reverse(a)=>a,
    }}
    pub(in crate::basicswap) fn wallet(&self)->[u8;32] {match self {
        Self::Forward(a)=>a.wallet,
        #[cfg(feature = "basicswap-owned-reverse")]
        Self::Reverse(a)=>a.wallet(),
    }}
    pub(in crate::basicswap) fn reverse(&self)->bool {match self {
        Self::Forward(_)=>false,
        #[cfg(feature = "basicswap-owned-reverse")]
        Self::Reverse(_)=>true,
    }}
    pub(in crate::basicswap) fn commitment(&self)->[u8;32] {self.source().commitment()}
    pub(in crate::basicswap) fn terms(&self)->Offer {self.source().terms()}
    pub(in crate::basicswap) fn script_amount(&self)->u64 {self.source().script_amount()}
    pub(in crate::basicswap) fn script_fee(&self)->u64 {self.source().script_fee()}
    pub(in crate::basicswap) fn scriptless_amount(&self)->u64 {match self {
        Self::Forward(a)=>a.terms().amount_to,
        #[cfg(feature = "basicswap-owned-reverse")]
        Self::Reverse(a)=>a.economics().wow_amount,
    }}
    pub(in crate::basicswap) fn scriptless_fee(&self)->u64 {match self {
        Self::Forward(a)=>a.fee_to,
        #[cfg(feature = "basicswap-owned-reverse")]
        Self::Reverse(a)=>a.economics().wow_fee_rate,
    }}
}
impl LeaderApprovalSource for LeaderApproval {
    fn validate(&self)->Result<()> {self.source().validate()}
    fn commitment(&self)->[u8;32] {self.source().commitment()}
    fn terms(&self)->Offer {self.source().terms()}
    fn deadline(&self)->u64 {self.source().deadline()}
    fn script_amount(&self)->u64 {self.source().script_amount()}
    fn script_fee(&self)->u64 {self.source().script_fee()}
}
