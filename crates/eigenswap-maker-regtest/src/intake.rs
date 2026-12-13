//! Validation of a maker's first two inbound setup messages. This stage never
//! sends Message1 or a persistence confirmation.

use eigenswap_core::params::SwapNetwork;
use eigenswap_core::{
    bitcoin::script::ScriptPubkey,
    crypto::dleq,
    keys::MoneroPublicShare,
    wire::setup::{
        decode_message0, decode_spot_price_request, DecodedMessage0, Envelope, SpotPriceError,
    },
};
use libp2p::PeerId;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::inventory::{Inventory, InventoryError, PricePolicy, Reservation};

#[derive(Debug, thiserror::Error)]
pub enum IntakeError {
    #[error("the maker could not decode the setup request")]
    Decode,
    #[error("the taker's DLEQ proof is invalid")]
    InvalidDleqProof,
    #[error("the taker's refund address is not valid on the approved Bitcoin network")]
    RefundAddress,
    #[error("the maker refused the price request: {0:?}")]
    Spot(SpotPriceError),
    #[error(transparent)]
    Inventory(#[from] InventoryError),
}

/// Terms fixed for this setup at the spot exchange. These values are used
/// until the peer disconnects, even if the maker subsequently changes rates.
pub struct PricedRequest {
    network: SwapNetwork,
    btc: u64,
    xmr: u64,
}

/// Verified taker keys and their matching durable reservation.
pub struct PreparedIntake {
    pub(crate) network: SwapNetwork,
    pub(crate) message0: DecodedMessage0,
    pub(crate) message0_bytes: Zeroizing<Vec<u8>>,
    pub(crate) reservation: Reservation,
}

impl PreparedIntake {
    pub(crate) fn swap_id(&self) -> eigenswap_core::keys::SwapId {
        self.message0.swap_id
    }

    pub fn reservation(&self) -> &Reservation {
        &self.reservation
    }
}

impl PricedRequest {
    pub fn decode(policy: PricePolicy, payload: &[u8]) -> Result<Self, IntakeError> {
        let Envelope::Ok(request) =
            decode_spot_price_request(payload).map_err(|_| IntakeError::Decode)?
        else {
            return Err(IntakeError::Decode);
        };
        Ok(Self {
            network: policy.network,
            btc: request.btc,
            xmr: policy.price(&request).map_err(IntakeError::Spot)?,
        })
    }

    pub(crate) fn btc_sat(&self) -> u64 {
        self.btc
    }

    pub fn xmr_piconero(&self) -> u64 {
        self.xmr
    }

    /// A setup can enter the reservation state only after the taker's keys
    /// and network address have been checked. The authenticated connection
    /// supplies peer identity. Caller supplies the current unlocked balance
    /// of the inventory's bound wallet.
    pub fn reserve(
        self,
        inventory: &mut Inventory,
        peer: &PeerId,
        payload: &[u8],
        fresh_unlocked_piconero: u64,
    ) -> Result<PreparedIntake, IntakeError> {
        let Envelope::Ok(message) = decode_message0(payload).map_err(|_| IntakeError::Decode)?
        else {
            return Err(IntakeError::Decode);
        };
        let monero = MoneroPublicShare::from_bytes(message.s_b_monero)
            .map_err(|_| IntakeError::InvalidDleqProof)?;
        dleq::verify(&message.dleq_proof_s_b, &message.s_b_bitcoin, &monero)
            .map_err(|_| IntakeError::InvalidDleqProof)?;
        ScriptPubkey::from_address(&message.refund_address, &self.network.profile())
            .map_err(|_| IntakeError::RefundAddress)?;
        let order = inventory.reserve(
            &message.swap_id,
            peer,
            Sha256::digest(payload).into(),
            self.btc,
            self.xmr,
            fresh_unlocked_piconero,
        )?;
        Ok(PreparedIntake {
            network: self.network,
            message0: message,
            message0_bytes: Zeroizing::new(payload.to_vec()),
            reservation: order,
        })
    }
}
