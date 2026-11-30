//! Regtest settlement checks. Effects must be persisted and submitted by the
//! future wallet execution owner.
use std::{fs::File, io::Read};

use eigenswap_core::{
    bitcoin::{
        graph::GraphError,
        tx::{OutPoint, Transaction},
    },
    keys::{JointMoneroKeys, KeyError, MoneroPublicShare},
    monero::{self, LockEvidence, LockTransactionBytes, MoneroLockRefusal},
    params::{BITCOIN_FINALITY_CONFIRMATIONS, MONERO_RELEASE_CONFIRMATIONS},
    wire::{
        post_setup::{decode_encrypted_signature_request, TransferProof, TransferProofRequest},
        setup::Message4,
    },
};
use eigenswap_regtest::{
    electrum::ElectrumError,
    guard::Environment,
    monerod::MonerodError,
    store,
    wallet_rpc::{WalletObserver, WalletRpcError},
};
use libp2p::PeerId;

use super::SignedSetup;
use crate::{
    checkpoint::{self, ArchiveError, MoneroEffect},
    inventory::{Inventory, InventoryError, ReservationStage, SWEEP_RESERVE_PICONERO},
};

#[derive(Debug, thiserror::Error)]
pub enum SettlementError {
    #[error(transparent)]
    Bitcoin(#[from] ElectrumError),
    #[error(transparent)]
    Monerod(#[from] MonerodError),
    #[error(transparent)]
    Keys(#[from] KeyError),
    #[error(transparent)]
    MoneroLock(#[from] MoneroLockRefusal),
    #[error(transparent)]
    Graph(#[from] GraphError),
    #[error(transparent)]
    Wallet(#[from] WalletRpcError),
    #[error(transparent)]
    Inventory(#[from] InventoryError),
    #[error(transparent)]
    Archive(#[from] ArchiveError),
    #[error("the fakechain daemon refused the persisted Monero lock; check its chain state")]
    LockSubmission,
    #[error(
        "the Bitcoin lock is not confirmed and unspent with sufficient time until cancellation"
    )]
    BitcoinLock,
    #[error("the Monero fakechain lock is not confirmed")]
    MoneroFinality,
    #[error("the encrypted redeem signature does not belong to the committed peer and order")]
    WrongOrder,
}

#[derive(Debug, PartialEq, Eq)]
pub struct MoneroLockPlan {
    pub address: String,
    pub piconero: u64,
    pub bitcoin_depth: u32,
}

/// A maker order is available for these steps only after re-authenticating a
/// durable committed checkpoint under its wallet key.
pub struct LiveMakerOrder {
    signed: SignedSetup,
    taker: Message4,
}

impl LiveMakerOrder {
    pub(super) fn new(signed: SignedSetup, taker: Message4) -> Self {
        Self { signed, taker }
    }

    pub fn lock_outpoint(&self) -> OutPoint {
        self.signed.outpoint
    }

    pub fn taker_signatures(&self) -> &Message4 {
        &self.taker
    }

    fn joint_keys(&self) -> Result<(JointMoneroKeys, MoneroPublicShare), KeyError> {
        let setup = &self.signed.setup;
        let taker = MoneroPublicShare::from_bytes(setup.intake.message0.s_b_monero)?;
        let joint = JointMoneroKeys::combine(
            &setup.keys.spend.public_ed25519(),
            &taker,
            &setup.keys.view,
            &setup.intake.message0.v_b,
        )?;
        Ok((joint, taker))
    }

    async fn bitcoin_depth(&self, env: &mut Environment) -> Result<u32, SettlementError> {
        let script = self.signed.graph.shared().script_pubkey();
        let expected = self.signed.setup.intake.reservation.btc_sat;
        let before = env.electrum.tip_height().await?;
        let transaction = env.electrum.transaction(&self.signed.outpoint.txid).await?;
        let index = self.signed.outpoint.vout as usize;
        if !transaction
            .outputs
            .get(index)
            .is_some_and(|output| output.value == expected && output.script_pubkey == script)
        {
            return Err(SettlementError::BitcoinLock);
        }
        let unspent = env.electrum.unspent(script).await?;
        let height = unspent
            .iter()
            .find(|coin| coin.outpoint == self.signed.outpoint && coin.value == expected)
            .and_then(|coin| coin.height)
            .ok_or(SettlementError::BitcoinLock)?;
        let after = env.electrum.tip_height().await?;
        let depth = before
            .checked_sub(height)
            .ok_or(SettlementError::BitcoinLock)?
            .saturating_add(1);
        if before != after
            || depth < BITCOIN_FINALITY_CONFIRMATIONS
            || depth.saturating_add(2) >= Environment::profile().cancel_timelock
        {
            return Err(SettlementError::BitcoinLock);
        }
        Ok(depth)
    }

    /// Determine the agreed destination and amount after observing the exact
    /// confirmed Bitcoin lock. The result itself performs no wallet action.
    pub async fn plan_monero_lock(
        &self,
        env: &mut Environment,
    ) -> Result<MoneroLockPlan, SettlementError> {
        let info = env.monerod.info().await?;
        if info.public_network || info.nettype != "fakechain" || info.untrusted {
            return Err(SettlementError::MoneroFinality);
        }
        let bitcoin_depth = self.bitcoin_depth(env).await?;
        let (joint, _) = self.joint_keys()?;
        Ok(MoneroLockPlan {
            address: joint.lock_address(Environment::profile().monero),
            piconero: self.signed.setup.intake.reservation.xmr_piconero,
            bitcoin_depth,
        })
    }

    /// Prepare a lock with wallet relay disabled, save and authenticate the
    /// exact signed bytes, then hand those same bytes to the private daemon.
    /// A retry checks the chain for the saved transaction before resubmission.
    pub async fn advance_monero_lock(
        &self,
        env: &mut Environment,
        inventory: &mut Inventory,
        key: &[u8; 32],
        wallet: &WalletObserver,
    ) -> Result<TransferProofRequest, SettlementError> {
        let intake = &self.signed.setup.intake;
        let id = intake.message0.swap_id;
        let reservation = inventory
            .reservation(&id)?
            .ok_or(SettlementError::WrongOrder)?;
        if reservation.stage != ReservationStage::Committed
            || reservation.peer != intake.reservation.peer
            || reservation.message0_sha256 != intake.reservation.message0_sha256
            || reservation.btc_sat != intake.reservation.btc_sat
            || reservation.xmr_piconero != intake.reservation.xmr_piconero
            || reservation.lock_txid() != Some(self.signed.outpoint.txid.to_string().as_str())
        {
            return Err(SettlementError::WrongOrder);
        }
        let plan = self.plan_monero_lock(env).await?;
        let (joint, taker) = self.joint_keys()?;
        let info = env.monerod.info().await?;
        let hardfork = env
            .monerod
            .hardfork_version(info.height.saturating_sub(1))
            .await?;
        let path = inventory.monero_effect_path(&id);

        let check = |record: &MoneroEffect| -> Result<(), SettlementError> {
            if record.fee == 0 || record.fee > SWEEP_RESERVE_PICONERO || record.tx_key == [0; 32] {
                return Err(ArchiveError::Format.into());
            }
            monero::verify_lock(
                &joint,
                &taker,
                plan.piconero,
                &LockEvidence {
                    candidate_txid: record.txid,
                    transaction: LockTransactionBytes::Full(&record.transaction),
                    source_flagged_untrusted: info.untrusted,
                    block_hardfork_version: Some(hardfork),
                    earlier_output_keys: &[],
                },
            )?;
            Ok(())
        };
        let read = || -> Result<MoneroEffect, SettlementError> {
            let mut bytes = Vec::new();
            File::open(&path)
                .map_err(InventoryError::Io)?
                .take((checkpoint::MAX_ARCHIVE + 1) as u64)
                .read_to_end(&mut bytes)
                .map_err(InventoryError::Io)?;
            let effect = checkpoint::open_monero(inventory.wallet_id(), &id, key, &bytes)?;
            check(&effect)?;
            Ok(effect)
        };
        if !path.try_exists().map_err(InventoryError::Io)? {
            let draft = wallet
                .prepare_unrelayed(
                    env,
                    inventory.wallet_id(),
                    &plan.address,
                    plan.piconero,
                    SWEEP_RESERVE_PICONERO,
                )
                .await?;
            let effect = MoneroEffect {
                txid: draft.txid,
                transaction: draft.transaction.to_vec(),
                tx_key: *draft.transaction_key,
                fee: draft.fee,
            };
            check(&effect)?;
            let archive = checkpoint::seal_monero(inventory.wallet_id(), &id, key, &effect)?;
            store::write_atomic(&path, &archive).map_err(InventoryError::Store)?;
        }
        let effect = read()?;
        match env.monerod.transaction(&effect.txid).await? {
            Some(observed) if observed.raw == effect.transaction && !observed.untrusted => {}
            Some(_) => return Err(SettlementError::LockSubmission),
            None => {
                // Re-check Bitcoin after signing and on every retry. A stale
                // transaction may have been canceled during wallet work.
                self.bitcoin_depth(env).await?;
                if env.monerod.submit(&effect.transaction).await?.is_some() {
                    let seen = env.monerod.transaction(&effect.txid).await?;
                    if !seen.is_some_and(|observed| {
                        observed.raw == effect.transaction && !observed.untrusted
                    }) {
                        return Err(SettlementError::LockSubmission);
                    }
                }
            }
        }
        Ok(TransferProofRequest {
            swap_id: id,
            tx_lock_proof: TransferProof {
                tx_hash: effect.txid,
                tx_key: effect.tx_key,
            },
        })
    }

    /// Verify a peer-bound adaptor signature and a mined Monero lock
    /// before constructing the maker redeem. The caller must durably
    /// record the effect before broadcasting the returned bytes.
    pub async fn prepare_redeem(
        &self,
        env: &mut Environment,
        peer: &PeerId,
        monero_lock_txid: &[u8; 32],
        payload: &[u8],
    ) -> Result<Transaction, SettlementError> {
        let setup = &self.signed.setup;
        let (swap_id, encsig) =
            decode_encrypted_signature_request(payload).map_err(|_| SettlementError::WrongOrder)?;
        if swap_id != setup.intake.message0.swap_id
            || setup.intake.reservation.peer != peer.to_string()
        {
            return Err(SettlementError::WrongOrder);
        }
        let monero_lock = env
            .monerod
            .transaction(monero_lock_txid)
            .await?
            .ok_or(SettlementError::MoneroFinality)?;
        let block = monero_lock
            .block_height
            .ok_or(SettlementError::MoneroFinality)?;
        let info = env.monerod.info().await?;
        let depth = info
            .height
            .checked_sub(block)
            .ok_or(SettlementError::MoneroFinality)?;
        if depth < MONERO_RELEASE_CONFIRMATIONS
            || info.public_network
            || info.nettype != "fakechain"
        {
            return Err(SettlementError::MoneroFinality);
        }
        let version = env.monerod.hardfork_version(block).await?;
        let (joint, taker) = self.joint_keys()?;
        monero::verify_lock(
            &joint,
            &taker,
            setup.intake.reservation.xmr_piconero,
            &LockEvidence {
                candidate_txid: *monero_lock_txid,
                transaction: LockTransactionBytes::Full(&monero_lock.raw),
                source_flagged_untrusted: info.untrusted || monero_lock.untrusted,
                block_hardfork_version: Some(version),
                earlier_output_keys: &[],
            },
        )?;
        self.bitcoin_depth(env).await?;
        self.signed
            .graph
            .complete_redeem_as_maker(&setup.keys.bitcoin, &setup.keys.spend, &encsig)
            .map_err(Into::into)
    }
}
