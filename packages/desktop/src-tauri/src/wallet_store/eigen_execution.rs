//! Encrypted execution journal for an ordinary wallet's swap order.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use eigenswap_core::driver::{Journal, Position};
use eigenswap_core::{
    checkpoint,
    keys::SwapId,
    machine::{Progress, State as Phase, SwapRecord},
    persist::encode_state,
};
#[cfg(feature = "eigen-regtest")]
use eigenswap_regtest::store::StoreError;
#[cfg(not(feature = "eigen-regtest"))]
pub(crate) type StoreError = String;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub(crate) struct Execution {
    store: Arc<WalletStore>,
    wallet: [u8; 32],
    key: Zeroizing<[u8; 32]>,
    slot: String,
    entry: Value,
    pub record: SwapRecord,
    context: checkpoint::ExecutionContext,
    state: Zeroizing<Vec<u8>>,
}
fn changed() -> StoreError {
    let message = "Saved EigenSwap execution changed. Reopen the wallet.";
    #[cfg(feature = "eigen-regtest")]
    {
        StoreError::Unexpected(message.into())
    }
    #[cfg(not(feature = "eigen-regtest"))]
    {
        message.into()
    }
}
impl Execution {
    pub fn open(
        store: Arc<WalletStore>,
        wallet: [u8; 32],
        id: SwapId,
        key: Zeroizing<[u8; 32]>,
    ) -> std::result::Result<(Self, Position), StoreError> {
        let fp = hex::encode(wallet);
        let slot = format!(
            "{}{}.{}.{}.execution",
            super::eigenswap::PREFIX,
            fp,
            hex::encode(id.as_bytes()),
            hex::encode(Sha256::digest(&*key))
        );
        let mut state = store.locked().map_err(|_| changed())?;
        state.current().map_err(|_| changed())?;
        if state
            .values
            .get(HEADER_KEY)
            .and_then(|v| v["fingerprint"].as_str())
            != Some(fp.as_str())
        {
            return Err(changed());
        }
        let entry = state.values.get(&slot).ok_or_else(changed)?.clone();
        drop(state);
        let decode = |name: &str, max: usize| {
            let data = entry[name]
                .as_str()
                .filter(|v| v.len() <= max.div_ceil(3) * 4)
                .ok_or_else(changed)?;
            STANDARD.decode(data).map_err(|_| changed())
        };
        let archive = decode("archive", checkpoint::MAX_ARCHIVE)?;
        let (record, phase, progress) =
            checkpoint::open(&wallet, &id, &key, &archive).map_err(|_| changed())?;
        let context = checkpoint::open_context(
            &key,
            &archive,
            record.profile().monero,
            &decode("context", checkpoint::MAX_CONTEXT)?,
        )
        .map_err(|_| changed())?;
        let encoded = encode_state(&phase, &progress);
        Ok((
            Self {
                store,
                wallet,
                key,
                slot,
                entry,
                record,
                context,
                state: encoded,
            },
            Position {
                state: phase,
                progress,
            },
        ))
    }
    pub fn selection_seed(&self, output: &[u8; 32]) -> Zeroizing<[u8; 32]> {
        checkpoint::sweep_selection_seed(&self.key, output)
    }
    pub fn sweep_ring(
        &self,
        output: &[u8; 32],
        candidate: Option<&[u8]>,
    ) -> std::result::Result<Option<Zeroizing<Vec<u8>>>, StoreError> {
        let name = format!("{}.ring.{}", self.slot, hex::encode(output));
        let mut state = self.store.locked().map_err(|_| changed())?;
        state.current().map_err(|_| changed())?;
        if state.values.get(&self.slot) != Some(&self.entry)
            || state
                .values
                .get(HEADER_KEY)
                .and_then(|v| v["fingerprint"].as_str())
                != Some(hex::encode(self.wallet).as_str())
        {
            return Err(changed());
        }
        if let Some(value) = state.values.get(&name) {
            let encoded = value
                .as_str()
                .filter(|v| v.len() < 24_000)
                .ok_or_else(changed)?;
            let wire = STANDARD.decode(encoded).map_err(|_| changed())?;
            let opened =
                checkpoint::open_sweep_ring(&self.key, output, &wire).map_err(|_| changed())?;
            if candidate.is_some_and(|c| c != opened.as_slice()) {
                return Err(changed());
            }
            return Ok(Some(opened));
        }
        let Some(bytes) = candidate else {
            return Ok(None);
        };
        let wire = checkpoint::seal_sweep_ring(&self.key, output, bytes, &mut OsRng)
            .map_err(|_| changed())?;
        let entry = Value::String(STANDARD.encode(wire));
        WalletStore::apply(
            &mut state,
            Mutation::Set {
                items: Map::from_iter([(name.clone(), entry.clone())]),
            },
        )
        .map_err(|_| changed())?;
        state.current().map_err(|_| changed())?;
        if state.values.get(&name) != Some(&entry) {
            return Err(changed());
        }
        Ok(Some(Zeroizing::new(bytes.to_vec())))
    }
    pub fn runtime_context(&self) -> checkpoint::ExecutionContext {
        checkpoint::ExecutionContext {
            payout: self.context.payout.clone(),
            transport_secret: self.context.transport_secret.clone(),
        }
    }
}
impl Journal for Execution {
    type Error = StoreError;
    fn persist(
        &mut self,
        next: &Phase,
        progress: &Progress,
    ) -> std::result::Result<(), StoreError> {
        let mut state = self.store.locked().map_err(|_| changed())?;
        state.current().map_err(|_| changed())?;
        if state.values.get(&self.slot) != Some(&self.entry)
            || state
                .values
                .get(HEADER_KEY)
                .and_then(|v| v["fingerprint"].as_str())
                != Some(hex::encode(self.wallet).as_str())
        {
            return Err(changed());
        }
        let encoded = encode_state(next, progress);
        if encoded == self.state {
            return Ok(());
        }
        let archive = checkpoint::seal(
            &self.wallet,
            &self.key,
            &self.record,
            next,
            progress,
            &mut OsRng,
        )
        .map_err(|_| changed())?;
        let context = checkpoint::seal_context(
            &self.key,
            &archive,
            self.record.profile().monero,
            &self.context,
            &mut OsRng,
        )
        .map_err(|_| changed())?;
        let entry = serde_json::json!({"archive":STANDARD.encode(archive),"context":STANDARD.encode(context)});
        WalletStore::apply(
            &mut state,
            Mutation::Set {
                items: Map::from_iter([(self.slot.clone(), entry.clone())]),
            },
        )
        .map_err(|_| changed())?;
        state.current().map_err(|_| changed())?;
        if state.values.get(&self.slot) != Some(&entry) {
            return Err(changed());
        }
        self.entry = entry;
        self.state = encoded;
        Ok(())
    }
}
