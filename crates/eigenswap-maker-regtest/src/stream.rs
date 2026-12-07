//! Framed maker setup through the persistence boundary. The caller supplies
//! the peer ID from the authenticated inbound Noise connection.
use std::{io, time::Duration};

use eigenswap_core::{
    keys::SwapId,
    params::{SETUP_DECISION_TIMEOUT_SECS, SETUP_NEGOTIATION_TIMEOUT_SECS},
    wire::{
        frame::{encode_frame, FrameReader},
        setup::{
            encode_setup_error_envelope, encode_spot_price_response, SetupError, SpotPriceError,
            SpotPriceResponse,
        },
        WireError,
    },
};
use eigenswap_regtest::{
    guard::Environment,
    wallet_rpc::{WalletObserver, WalletRpcError},
};
use futures::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use libp2p::PeerId;
use tokio::time::{timeout, Instant};
use zeroize::Zeroizing;

use crate::{
    intake::{IntakeError, PricedRequest},
    inventory::{Inventory, InventoryError, PricePolicy},
    setup::{MakerSetup, MakerSetupError, MakerTerms},
};

#[derive(Debug, thiserror::Error)]
pub enum ExchangeError {
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error(transparent)]
    Wire(#[from] WireError),
    #[error(transparent)]
    Wallet(#[from] WalletRpcError),
    #[error("the observed Monero wallet differs from the reservation book")]
    WalletMismatch,
    #[error(transparent)]
    Inventory(#[from] InventoryError),
    #[error(transparent)]
    Intake(#[from] IntakeError),
    #[error(transparent)]
    MakerSetup(#[from] MakerSetupError),
    #[error("the maker setup exchange timed out")]
    Timeout,
}

struct Framed<T> {
    stream: T,
    reader: FrameReader,
}

impl<T: AsyncRead + AsyncWrite + Unpin> Framed<T> {
    async fn receive(&mut self, deadline: Instant) -> Result<Zeroizing<Vec<u8>>, ExchangeError> {
        tokio::time::timeout_at(deadline, async {
            let mut read = Zeroizing::new([0u8; 8192]);
            loop {
                if let Some(frame) = self.reader.next_frame()? {
                    return Ok(Zeroizing::new(frame));
                }
                let n = self.stream.read(read.as_mut()).await?;
                if n == 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "setup stream closed",
                    )
                    .into());
                }
                self.reader.push(&read[..n])?;
            }
        })
        .await
        .map_err(|_| ExchangeError::Timeout)?
    }

    async fn send(&mut self, body: &[u8]) -> Result<(), ExchangeError> {
        let frame = Zeroizing::new(encode_frame(body)?);
        timeout(Duration::from_secs(10), async {
            self.stream.write_all(&frame).await?;
            self.stream.flush().await
        })
        .await
        .map_err(|_| ExchangeError::Timeout)??;
        Ok(())
    }
}

/// The unacknowledged result. The active stream remains with the caller so
/// that it can send a confirmation only after a chain execution owner exists
/// for the stored order. This library does not emit that confirmation.
#[derive(Debug, PartialEq, Eq)]
pub enum ExchangeOutcome {
    Refused,
    Aborted,
    Persisted(SwapId),
}

pub struct SessionTerms {
    pub price: PricePolicy,
    pub maker: MakerTerms,
}

/// Run the stock setup framing to the point where the maker can start
/// monitoring. This must be called on an authenticated, loopback setup
/// substream after both chain endpoints and the wallet have been checked.
pub(crate) async fn setup_until_persisted<T>(
    stream: &mut T,
    authenticated_peer: &PeerId,
    env: &mut Environment,
    inventory: &mut Inventory,
    wallet: &WalletObserver,
    custody_key: &[u8; 32],
    terms: SessionTerms,
) -> Result<ExchangeOutcome, ExchangeError>
where
    T: AsyncRead + AsyncWrite + Unpin,
{
    let mut framed = Framed {
        stream,
        reader: FrameReader::new(),
    };
    let negotiation = Instant::now() + Duration::from_secs(SETUP_NEGOTIATION_TIMEOUT_SECS);
    let spot = framed.receive(negotiation).await?;
    let priced = match PricedRequest::decode(terms.price, &spot) {
        Ok(priced) => priced,
        Err(IntakeError::Spot(reason)) => {
            framed
                .send(&encode_spot_price_response(&SpotPriceResponse::Error(
                    reason,
                )))
                .await?;
            return Ok(ExchangeOutcome::Refused);
        }
        Err(error) => return Err(error.into()),
    };
    let observed = wallet.observe(env).await?;
    if observed.wallet_id != inventory.wallet_id() {
        return Err(ExchangeError::WalletMismatch);
    }
    if !inventory.can_reserve(priced.xmr_piconero(), observed.piconero)? {
        let reason = SpotPriceError::BalanceTooLow {
            buy: priced.btc_sat(),
        };
        framed
            .send(&encode_spot_price_response(&SpotPriceResponse::Error(
                reason,
            )))
            .await?;
        return Ok(ExchangeOutcome::Refused);
    }
    framed
        .send(&encode_spot_price_response(&SpotPriceResponse::Xmr(
            priced.xmr_piconero(),
        )))
        .await?;
    let message0 = framed.receive(negotiation).await?;
    let observed = wallet.observe(env).await?;
    if observed.wallet_id != inventory.wallet_id() {
        return Err(ExchangeError::WalletMismatch);
    }
    let prepared = match priced.reserve(inventory, authenticated_peer, &message0, observed.piconero)
    {
        Ok(prepared) => prepared,
        Err(IntakeError::InvalidDleqProof) => {
            framed
                .send(&encode_setup_error_envelope(&SetupError::InvalidDleqProof))
                .await?;
            return Ok(ExchangeOutcome::Refused);
        }
        Err(error) => return Err(error.into()),
    };
    let id = prepared.swap_id();
    let result = async {
        let setup = MakerSetup::begin(prepared, terms.maker)?;
        let message1 = Zeroizing::new(setup.message1());
        framed.send(&message1).await?;
        let message2 = framed.receive(negotiation).await?;
        let (signed, message3) = match setup.verify_funding(env, inventory, &message2).await {
            Ok(verified) => verified,
            Err(MakerSetupError::Lock(refusal)) => {
                framed.send(&encode_setup_error_envelope(&refusal)).await?;
                return Ok(ExchangeOutcome::Refused);
            }
            Err(error) => return Err(error.into()),
        };
        framed.send(&message3).await?;
        let message4 = framed.receive(negotiation).await?;
        let deadline = Instant::now() + Duration::from_secs(SETUP_DECISION_TIMEOUT_SECS);
        let decision = framed.receive(deadline).await?;
        Ok(
            match signed.persist_commit(
                inventory,
                authenticated_peer,
                custody_key,
                &message4,
                &decision,
            )? {
                Some(id) => ExchangeOutcome::Persisted(id),
                None => ExchangeOutcome::Aborted,
            },
        )
    }
    .await;
    if !matches!(result, Ok(ExchangeOutcome::Persisted(_))) {
        // If persistence was ambiguous, the archive may already exist. The
        // inventory owner refuses to release either reservation in that case.
        match inventory.abort_setup(&id, authenticated_peer) {
            Ok(()) => {}
            Err(InventoryError::InvalidTransition) if result.is_err() => {}
            Err(error) => return Err(error.into()),
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use eigenswap_core::wire::setup::{decode_decision, encode_decision, Decision, Envelope};
    use futures::io::Cursor;

    #[tokio::test]
    async fn setup_io_keeps_read_ahead_and_writes_the_stock_frame() {
        let commit = encode_decision(Decision::Commit);
        let abort = encode_decision(Decision::Abort);
        let good = encode_frame(&commit).unwrap();
        let next = encode_frame(&abort).unwrap();
        let mut stream = Framed {
            stream: Cursor::new([&good[..], &next[..]].concat()),
            reader: FrameReader::new(),
        };
        let deadline = Instant::now() + Duration::from_secs(1);
        assert!(matches!(
            decode_decision(&stream.receive(deadline).await.unwrap()).unwrap(),
            Envelope::Ok(Decision::Commit)
        ));
        assert!(matches!(
            decode_decision(&stream.receive(deadline).await.unwrap()).unwrap(),
            Envelope::Ok(Decision::Abort)
        ));
        assert!(matches!(
            stream.receive(deadline).await,
            Err(ExchangeError::Io(_))
        ));
        let mut written = Framed {
            stream: Cursor::new(Vec::new()),
            reader: FrameReader::new(),
        };
        written.send(&commit).await.unwrap();
        assert_eq!(written.stream.into_inner(), good);
    }
}
