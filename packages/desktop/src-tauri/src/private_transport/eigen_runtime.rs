//! One bounded pass on a wallet-owned swap. The encrypted journal is committed before effects.
use super::{eigen_backend::WalletNodes, fail, socks_address, Result};
use crate::wallet_store::eigen_execution::Execution;
use eigenswap_core::{
    driver::{advance, Actions, Position},
    machine::{Effect, Event, MoneroLockRef, Observation, State, SwapRecord, TakerPolicy},
    monero::LockEvidence,
    monero::LockTransactionBytes,
};
use eigenswap_net::{
    client::{peer_identity, MakerClient},
    connection::PendingTransferProof,
    identity::NetworkIdentity,
    provider::Requirement,
    socks5::Socks5Provider,
    target::AddressSource,
    transport::DialPlan,
};
use std::{
    collections::VecDeque,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[derive(Default)]
struct Pending(Vec<Effect>);
impl Actions for Pending {
    async fn perform(&mut self, effect: Effect) -> Vec<Event> {
        self.0.push(effect);
        Vec::new()
    }
}
fn bad() -> String {
    fail("eigen-execution-unavailable")
}
async fn dial(nodes: &WalletNodes<'_>, journal: &Execution) -> Result<MakerClient> {
    let maker = journal.record.maker();
    let identity =
        NetworkIdentity::from_stored_secret(journal.runtime_context().transport_secret.as_slice())
            .map_err(|_| bad())?;
    let plan = DialPlan {
        provider: Arc::new(
            Socks5Provider::local_tor(socks_address(nodes.owner).await?).map_err(|_| bad())?,
        ),
        requirements: vec![
            Requirement::HideAddressFromPeer,
            Requirement::HidePeerFromOperator,
        ],
        address: maker.address().parse().map_err(|_| bad())?,
        expected_peer: maker
            .peer()
            .as_bytes()
            .to_vec()
            .try_into()
            .map_err(|_| bad())?,
        source: AddressSource::Untrusted,
        upgrade_timeout: Some(Duration::from_secs(10)),
    };
    let client = MakerClient::connect(&plan, &identity)
        .await
        .map_err(|_| bad())?;
    if &client.endpoint().map_err(|_| bad())? != maker {
        return Err(bad());
    }
    Ok(client.with_request_timeout(Duration::from_secs(10)))
}
async fn verify_lock(
    nodes: &WalletNodes<'_>,
    record: &SwapRecord,
    hash: [u8; 32],
    position: &Position,
) -> Result<Event> {
    let tx = nodes.mined(&hash).await?.ok_or_else(bad)?;
    let previous = position
        .progress
        .verified_lock
        .filter(|v| v.txid != hash)
        .map(|v| v.output_key);
    let verdict = record.verify_monero_lock(&LockEvidence {
        candidate_txid: hash,
        transaction: LockTransactionBytes::Full(&tx.raw),
        source_flagged_untrusted: false,
        block_hardfork_version: Some(tx.hardfork),
        earlier_output_keys: previous.as_slice(),
    });
    Ok(Event::LockVerified(verdict))
}
// Files may be older than the original wallet's last signature delivery.
// Keep the original chain observations intact, and wait for the conservative
// refund depth before advancing a recovered order through a confirmed cancel.
fn wait_for_cancel_depth(profile: &eigenswap_core::params::NetworkProfile, depth: u32) -> bool {
    depth > 0 && depth < eigenswap_core::machine::refund_cancel_depth(profile, true, depth)
}

pub async fn tick(
    nodes: &WalletNodes<'_>,
    journal: &mut Execution,
    position: &mut Position,
) -> Result<()> {
    if position.state.is_terminal() {
        return Ok(());
    }
    let record = journal.record.clone();
    let graph = nodes.bitcoin_graph(&record).await?;
    if journal.restored() && !position.progress.signature_released {
        if graph.view.redeem.confirmations() > 0 {
            // A mempool claim cannot establish a release. Require a proven
            // spend of this graph, a verified XMR lock, and successful key
            // extraction before handing the evidence to the normal driver.
            let wire = graph.redeem.as_ref().ok_or_else(bad)?;
            if position.progress.verified_lock.is_none() {
                return Err(fail("eigen-newer-backup-required"));
            }
            let signature = record.redeem_encsig().map_err(|_| bad())?;
            record
                .extract_maker_share(wire, &signature)
                .map_err(|_| bad())?;
            position.progress.signature_released = true;
        } else if wait_for_cancel_depth(record.profile(), graph.view.cancel.confirmations()) {
            return Ok(());
        }
    }
    let policy = TakerPolicy::default();
    let mut events = VecDeque::from([Event::Resumed]);
    let mut pending_proof: Option<PendingTransferProof> = None;
    let needs_peer = matches!(
        position.state,
        State::BtcLocked
            | State::XmrCandidate { .. }
            | State::XmrSeen { .. }
            | State::XmrConfirmed { .. }
            | State::SigReady { .. }
            | State::SigSent { .. }
            | State::Punished
    );
    let mut client = if needs_peer {
        tokio::time::timeout(Duration::from_secs(12), dial(nodes, journal))
            .await
            .ok()
            .and_then(std::result::Result::ok)
    } else {
        None
    };
    if let Some(peer) = client.as_mut() {
        if let Some(mut proofs) = peer.take_transfer_proofs() {
            if let Ok(Some(proof)) =
                tokio::time::timeout(Duration::from_secs(2), proofs.next()).await
            {
                let origin = peer_identity(proof.peer());
                let id = proof.request().swap_id;
                if record.accepts_message_from(&origin, &id) {
                    events.push_back(Event::TransferProof {
                        proof: proof.request().tx_lock_proof.clone(),
                        swap_id: id,
                        peer: origin,
                    });
                    pending_proof = Some(proof);
                }
            }
        }
    }
    let lock_depth = match position.progress.verified_lock {
        Some(lock) => nodes.confirmations(&lock.txid).await.unwrap_or(0),
        None => 0,
    };
    let sweep_depth = match &position.state {
        State::SweepBuilt { sweep, .. } | State::SweepPublished { sweep, .. } => {
            match eigenswap_core::sweep::transaction_hash(sweep) {
                Some(id) => nodes.confirmations(&id).await.unwrap_or(0),
                None => return Err(bad()),
            }
        }
        _ => 0,
    };
    events.push_back(Event::Observed(Observation {
        now_secs: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| bad())?
            .as_secs(),
        bitcoin: graph.view,
        monero_lock_confirmations: lock_depth,
        sweep_confirmations: sweep_depth,
    }));
    let mut actions = Pending::default();
    for _ in 0..24 {
        let Some(event) = events.pop_front() else {
            break;
        };
        advance(&record, &policy, journal, &mut actions, position, event)
            .await
            .map_err(|_| bad())?;
        for effect in actions.0.drain(..) {
            match effect {
                Effect::BroadcastLock(tx) => {
                    if graph.view.lock.is_seen() || nodes.relay_bitcoin(&tx).await.is_ok() {
                        events.push_back(Event::LockBroadcastAccepted);
                    }
                }
                Effect::BroadcastCancel(tx)
                | Effect::BroadcastRefund(tx)
                | Effect::BroadcastReclaim(tx) => nodes.relay_bitcoin(&tx).await?,
                Effect::AcknowledgeTransferProof => {
                    if let Some(proof) = pending_proof.take() {
                        proof.acknowledge();
                    }
                }
                Effect::VerifyMoneroLock { tx_hash } => {
                    if let Ok(verdict) = verify_lock(nodes, &record, tx_hash, position).await {
                        events.push_back(verdict);
                    }
                }
                Effect::SendEncryptedSignature(request) => {
                    if let Some(peer) = client.as_mut() {
                        if peer
                            .send_encrypted_signature(request.as_bytes())
                            .await
                            .is_ok()
                        {
                            events.push_back(Event::EncryptedSignatureAcknowledged {
                                peer: peer_identity(peer.peer()),
                            });
                        }
                    }
                }
                Effect::FetchRedeem(id) => {
                    if let Some(wire) = graph.redeem.as_ref().filter(|wire| wire.txid() == id) {
                        events.push_back(Event::RedeemCandidate(wire.clone()));
                    }
                }
                Effect::BuildSweep { lock_tx } => {
                    if let State::BtcRedeemed { maker_share, .. } = &position.state {
                        let lock = match lock_tx.or(position
                            .progress
                            .verified_lock
                            .map(MoneroLockRef::VerifiedByTaker))
                        {
                            Some(MoneroLockRef::VerifiedByTaker(lock)) => lock,
                            Some(MoneroLockRef::ClaimedByMaker(hash)) => {
                                match verify_lock(nodes, &record, hash, position).await? {
                                    Event::LockVerified(Ok(lock)) => lock,
                                    _ => return Err(bad()),
                                }
                            }
                            None => return Err(bad()),
                        };
                        let wire = nodes
                            .build_sweep(journal, &record, maker_share, &lock)
                            .await?;
                        events.push_back(Event::SweepSigned(wire));
                    }
                }
                Effect::PublishSweep(wire) => {
                    if sweep_depth > 0 || nodes.publish_sweep(&wire).await.is_ok() {
                        events.push_back(Event::SweepSubmitted);
                    }
                }
                Effect::RequestCooperativeRedeem(request) => {
                    if let Some(peer) = client.as_mut() {
                        if let Ok(response) = peer.request_cooperative_redeem(&request).await {
                            events.push_back(Event::CooperativeRedeem {
                                peer: peer_identity(peer.peer()),
                                response,
                            });
                        }
                    }
                }
                Effect::InvalidateLock => {
                    return Err(fail("eigen-signed-lock-requires-wallet-recovery"))
                }
                Effect::Notify(_) => {}
            }
        }
    }
    if let Some(peer) = client {
        peer.close().await;
    }
    Ok(())
}

#[cfg(test)]
mod recovery_tests {
    use super::wait_for_cancel_depth;
    use eigenswap_core::params::SwapNetwork;

    #[test]
    fn restored_wallet_waits_for_the_longer_refund_depth() {
        let profile = SwapNetwork::Mainnet.profile();
        assert!(!wait_for_cancel_depth(&profile, 0));
        assert!(wait_for_cancel_depth(&profile, 1));
        assert!(wait_for_cancel_depth(&profile, 2));
        assert!(!wait_for_cancel_depth(&profile, 3));
        assert!(!wait_for_cancel_depth(&profile, profile.punish_timelock));
    }
}
