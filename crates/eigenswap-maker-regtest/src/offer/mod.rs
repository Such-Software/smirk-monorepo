//! A single reviewed BTC/XMR offer in an isolated regtest/fakechain profile.
mod wire;
use crate::{
    inventory::{Inventory, PricePolicy},
    setup::{LiveMakerOrder, MakerTerms, RecoveryStatus, SettlementError, SignedSetup},
    stream::{ExchangeOutcome, SessionTerms},
};
use eigenswap_core::{
    bitcoin::{graph::TxKind, script::ScriptPubkey},
    keys::SwapId,
    wire::{
        frame::encode_frame, post_setup::encode_transfer_proof_request,
        setup::encode_persistence_confirmation,
    },
};
use eigenswap_regtest::{
    guard::{Endpoints, Environment, Loopback},
    hex, store,
    wallet_rpc::WalletObserver,
};
use futures::AsyncWriteExt;
use libp2p::{identity::Keypair, PeerId};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::sync::mpsc;
use wire::{Incoming, Outgoing};
use zeroize::Zeroizing;
pub type Failure = Box<dyn std::error::Error + Send + Sync>;

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Offer {
    pub electrum: String,
    pub monerod: String,
    pub wallet_rpc: String,
    pub wallet_address: String,
    pub bitcoin_address: String,
    pub listen_port: u16,
    #[serde(default)]
    pub host_onion: bool,
    pub bitcoin_sat: u64,
    pub monero_piconero: u64,
}

impl Offer {
    fn price(&self) -> Result<PricePolicy, Failure> {
        if self.listen_port == 0 || self.bitcoin_sat == 0 || self.monero_piconero == 0 {
            return Err("Choose positive amounts and a loopback listen port.".into());
        }
        let numerator = u128::from(self.bitcoin_sat) * 1_000_000_000_000;
        let xmr = u128::from(self.monero_piconero);
        if numerator % xmr != 0 {
            return Err("The amounts must give an exact whole satoshi price per XMR.".into());
        }
        let rate = u64::try_from(numerator / xmr)?;
        ScriptPubkey::from_address(&self.bitcoin_address, &Environment::profile())?;
        Ok(PricePolicy {
            network: eigenswap_core::params::SwapNetwork::Regtest,
            sat_per_xmr: rate,
            minimum_sat: self.bitcoin_sat,
            maximum_sat: self.bitcoin_sat,
        })
    }
    fn terms(&self) -> Result<SessionTerms, Failure> {
        Ok(SessionTerms {
            price: self.price()?,
            maker: MakerTerms {
                redeem_address: self.bitcoin_address.clone(),
                punish_address: self.bitcoin_address.clone(),
                fee_sat_per_kvb: 1000,
                redeem_multiplier: 250,
            },
        })
    }
}
fn secret(path: &Path, creating: bool) -> Result<Zeroizing<[u8; 32]>, Failure> {
    if creating && !path.try_exists()? {
        let mut key = Zeroizing::new([0u8; 32]);
        OsRng.fill_bytes(&mut *key);
        store::write_atomic(path, &*key)?;
    }
    let bytes = Zeroizing::new(fs::read(path)?);
    Ok(Zeroizing::new(bytes.as_slice().try_into()?))
}

struct Owner {
    dir: PathBuf,
    offer: Offer,
    wallet: Box<dyn crate::wallet::MakerWallet>,
    env: Environment,
    inventory: Inventory,
    key: Zeroizing<[u8; 32]>,
    peer_id: PeerId,
    active: Option<(SwapId, PeerId, LiveMakerOrder)>,
    proof_acked: bool,
    stage: String,
}
impl Owner {
    fn report(&mut self, stage: &str) -> Result<(), Failure> {
        if self.stage == stage {
            return Ok(());
        }
        store::write_json(
            &self.dir.join("status.json"),
            &json!({"stage":stage,"peer":self.peer_id.to_string(),"listenPort":self.offer.listen_port,"orderId":self.active.as_ref().map(|a|hex::encode(a.0.as_bytes()))}),
        )?;
        self.stage = stage.to_owned();
        Ok(())
    }
    async fn quote(&self) -> Result<Value, Failure> {
        let observed = self.wallet.observe(&self.env).await?;
        let available = self.active.is_none()
            && observed.wallet_id == self.inventory.wallet_id()
            && self
                .inventory
                .can_reserve(self.offer.monero_piconero, observed.piconero)?;
        let amount = if available { self.offer.bitcoin_sat } else { 0 };
        Ok(
            json!({"price":self.offer.price()?.sat_per_xmr,"min_quantity":amount,"max_quantity":amount,"refund_policy":{"type":"FullRefund"}}),
        )
    }
    fn restore(&mut self, id: SwapId, peer: PeerId) -> Result<(), Failure> {
        let order = SignedSetup::restore_committed(&mut self.inventory, &id, &self.key)?;
        self.active = Some((id, peer, order));
        self.report("Waiting for the Bitcoin lock")
    }
    async fn handle(
        &mut self,
        event: Incoming,
        out: &mpsc::Sender<Outgoing>,
    ) -> Result<(), Failure> {
        match event {
            Incoming::Quote(channel) => {
                let quote=self.quote().await.unwrap_or_else(|_|json!({"price":0,"min_quantity":0,"max_quantity":0,"refund_policy":{"type":"FullRefund"}}));
                out.send(Outgoing::Quote(channel, quote)).await?;
            }
            Incoming::Setup(mut stream) if self.active.is_none() => {
                let terms = self.offer.terms()?;
                let result = stream
                    .setup_until_persisted(
                        &mut self.env,
                        &mut self.inventory,
                        self.wallet.as_ref(),
                        &self.key,
                        terms,
                    )
                    .await;
                let (peer, mut io) = stream.into_parts();
                if let Err(ref error) = result {
                    self.report(&format!("Setup refused: {error}"))?;
                }
                if let Ok(ExchangeOutcome::Persisted(id)) = result {
                    self.restore(id, peer)?;
                    // Losing the response leaves the order owned and recoverable.
                    let frame = encode_frame(&encode_persistence_confirmation())?;
                    let _ = tokio::time::timeout(Duration::from_secs(8), async {
                        io.write_all(&frame).await?;
                        io.close().await
                    })
                    .await;
                } else if let Some((id, peer)) = self.inventory.recover_offer()? {
                    self.restore(id, peer)?;
                }
            }
            Incoming::ProofAck(peer) if self.active.as_ref().is_some_and(|a| a.1 == peer) => {
                self.proof_acked = true;
            }
            Incoming::Signature(peer, bytes, channel) => {
                if let Some((_, expected, order)) = &self.active {
                    if peer == *expected
                        && order
                            .advance_bitcoin_redeem(
                                &mut self.env,
                                &mut self.inventory,
                                &self.key,
                                Some((&peer, &bytes)),
                            )
                            .await
                            .is_ok()
                    {
                        out.send(Outgoing::Ack(channel)).await?;
                        self.report("Waiting for Bitcoin redeem confirmations")?;
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }
    async fn tick(&mut self, out: &mpsc::Sender<Outgoing>) -> Result<(), Failure> {
        let Some((id, peer, order)) = &self.active else {
            return Ok(());
        };
        match order
            .advance_bitcoin_recovery(&mut self.env, &mut self.inventory, &self.key, false)
            .await
        {
            Ok(RecoveryStatus::Observed(TxKind::Redeem, txid)) => {
                let script = ScriptPubkey::from_address(
                    &self.offer.bitcoin_address,
                    &Environment::profile(),
                )?;
                let history = self.env.electrum.history(script.as_bytes()).await?;
                let height = history
                    .iter()
                    .find(|x| x.txid == txid)
                    .and_then(|x| x.height);
                let tip = self.env.electrum.tip_height().await?;
                let final_now = height.is_some_and(|h| tip.checked_sub(h).is_some_and(|d| d >= 2));
                self.report(if final_now {
                    "Complete"
                } else {
                    "Waiting for Bitcoin redeem confirmations"
                })?;
            }
            Ok(RecoveryStatus::Observed(TxKind::FullRefund, _)) => {
                let tx = order
                    .advance_monero_refund(
                        &mut self.env,
                        &mut self.inventory,
                        &self.key,
                        &self.offer.wallet_address,
                    )
                    .await?;
                let observed = self.env.monerod.transaction(&tx).await?;
                let height = self.env.monerod.info().await?.height;
                let final_now = observed.is_some_and(|tx| {
                    !tx.untrusted
                        && tx
                            .block_height
                            .is_some_and(|h| height.saturating_sub(h) >= 10)
                });
                self.report(if final_now {
                    "Refund confirmed"
                } else {
                    "Waiting for Monero refund confirmations"
                })?;
            }
            Ok(RecoveryStatus::Observed(_, _) | RecoveryStatus::Submitted(_, _)) => {
                self.report("Recovering the expired order")?;
            }
            Ok(RecoveryStatus::Waiting(_)) => {
                if self.inventory.bitcoin_effect_path(id).try_exists()? {
                    order
                        .advance_bitcoin_redeem(&mut self.env, &mut self.inventory, &self.key, None)
                        .await?;
                    self.report("Waiting for Bitcoin redeem confirmations")?;
                } else {
                    let proof = order
                        .advance_monero_lock(
                            &mut self.env,
                            &mut self.inventory,
                            &self.key,
                            self.wallet.as_ref(),
                        )
                        .await?;
                    if !self.proof_acked {
                        out.send(Outgoing::Proof(
                            *peer,
                            encode_transfer_proof_request(&proof),
                        ))
                        .await?;
                    }
                    self.report("Waiting for the taker redeem signature")?;
                }
            }
            Err(SettlementError::BitcoinLock) => {
                self.report("Waiting for the Bitcoin lock")?;
            }
            Err(error) => return Err(error.into()),
        }
        Ok(())
    }
}

/// Start or reopen the immutable offer selected by the operator. A failed
/// connection or expired offer never increases the authorized inventory.
pub async fn serve(dir: &Path, request: Option<Offer>) -> Result<(), Failure> {
    serve_with_wallet(dir, request, None).await
}

/// The saved offer binds its wallet identity and funding mode on every reopen.
pub async fn serve_with_wallet(
    dir: &Path,
    request: Option<Offer>,
    owner: Option<Box<dyn crate::wallet::MakerWallet>>,
) -> Result<(), Failure> {
    serve_with_listener(dir, request, owner, None).await
}

/// Notify the Desktop owner only after libp2p owns the approved loopback port.
pub async fn serve_with_listener(
    dir: &Path,
    request: Option<Offer>,
    owner: Option<Box<dyn crate::wallet::MakerWallet>>,
    listener: Option<tokio::sync::oneshot::Sender<(u16, bool)>>,
) -> Result<(), Failure> {
    store::create_private_dir(dir)?;
    let _lock = store::DataDirLock::acquire(dir)?;
    let settings = dir.join("offer.json");
    let creating = !settings.try_exists()?;
    let offer: Offer = match (creating, request) {
        (true, Some(request)) => request,
        (false, None) => serde_json::from_value(store::read_json(&settings)?)?,
        (true, None) => return Err("There is no saved maker offer.".into()),
        (false, Some(_)) => return Err("Continue the saved offer in this profile.".into()),
    };
    offer.price()?;
    let mut networking_key = secret(&dir.join("peer.key"), creating)?;
    let identity = Keypair::ed25519_from_bytes(&mut *networking_key)?;
    let peer_id = identity.public().to_peer_id();
    let endpoints = Endpoints {
        electrum: Loopback::parse("Electrum", &offer.electrum)?,
        monerod: Loopback::parse("Monero daemon", &offer.monerod)?,
        maker: eigenswap_regtest::guard::MakerRoute::Local(Loopback::parse(
            "Maker",
            &format!("127.0.0.1:{}", offer.listen_port),
        )?),
        maker_peer: peer_id,
    };
    let env = Environment::open(endpoints).await?;
    let wallet: Box<dyn crate::wallet::MakerWallet> = match owner {
        Some(owner) if offer.wallet_rpc.is_empty() => owner,
        None if !offer.wallet_rpc.is_empty() => Box::new(WalletObserver::new(
            Loopback::parse("Maker wallet", &offer.wallet_rpc)?,
            offer.wallet_address.clone(),
        )?),
        _ => return Err("Reopen the offer using its original funding wallet.".into()),
    };
    let wallet_id = wallet.identity(&env).await?;
    let expected_id = hex::encode(&sha2::Sha256::digest(offer.wallet_address.as_bytes()));
    if wallet_id != expected_id {
        return Err("The funding wallet differs from the saved offer.".into());
    }
    let inventory = Inventory::open(&dir.join("inventory"), &wallet_id)?;
    if creating
        && !inventory.can_reserve(offer.monero_piconero, wallet.observe(&env).await?.piconero)?
    {
        return Err(
            "The private maker wallet has insufficient unlocked funds including its fee reserve."
                .into(),
        );
    }
    let key = secret(&dir.join("custody.key"), creating)?;
    let swarm = wire::listen(identity, offer.listen_port).await?;
    if let Some(listener) = listener {
        listener
            .send((offer.listen_port, offer.host_onion))
            .map_err(|_| "Desktop closed the maker listener")?;
    }
    if creating {
        store::write_json(&settings, &serde_json::to_value(&offer)?)?;
    }
    let mut owner = Owner {
        dir: dir.to_owned(),
        offer,
        wallet,
        env,
        inventory,
        key,
        peer_id,
        active: None,
        proof_acked: false,
        stage: String::new(),
    };
    if let Some((id, peer)) = owner.inventory.recover_offer()? {
        owner.restore(id, peer)?;
    } else {
        owner.report("Offer open")?;
    }
    let (incoming, mut requests) = mpsc::channel(8);
    let (outgoing, responses) = mpsc::channel(8);
    let run = async {
        let mut timer = tokio::time::interval(Duration::from_secs(4));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                Some(message)=requests.recv()=>owner.handle(message,&outgoing).await?,
                _=timer.tick()=>{if let Err(error)=owner.tick(&outgoing).await{
                    owner.report(&format!("Waiting to continue: {error}"))?;
                }}
            }
        }
        #[allow(unreachable_code)]
        Ok::<(), Failure>(())
    };
    tokio::select! {result=wire::pump(swarm,incoming,responses)=>result,result=run=>result}
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn approved_offer_uses_valid_wire_fee_parameters() {
        let wallet = eigenswap_regtest::wallet::Wallet::from_secret_bytes([3; 32]).unwrap();
        let offer = Offer {
            electrum: String::new(),
            monerod: String::new(),
            wallet_rpc: String::new(),
            wallet_address: String::new(),
            bitcoin_address: wallet.address().to_owned(),
            listen_port: 9949,
            host_onion: false,
            bitcoin_sat: 1_000_000,
            monero_piconero: 1_000_000_000_000,
        };
        let terms = offer.terms().unwrap();
        assert_eq!(terms.price.sat_per_xmr, 1_000_000);
        eigenswap_core::bitcoin::fees::check_redeem_multiplier(terms.maker.redeem_multiplier)
            .unwrap();
    }
}
