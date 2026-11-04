//! Native control of a separately admitted, user-owned BasicSwap engine.
//!
//! This crate does not sign, launch an engine, import seeds, unlock wallets or
//! change services. Engine custody and its persistent protocol state remain
//! authoritative. The local journal prevents an automatic retry after an
//! ambiguous POST; it does not fence cloned databases or other engine clients.
//! A reported engine terminal state is not independent settlement evidence.
//! Enable `engine-control` explicitly to make mutation methods available. Native
//! admission and an exact case mandate are still required for every command.

mod http;
mod model;
mod wire;

pub use http::{Credentials, EngineTransport, LoopbackHttp, Request};
pub use model::*;
pub use swap_core::basicswap::outbox::CheckpointStore;
#[cfg(unix)]
pub use swap_core::basicswap::FileStore;

use rand_core::OsRng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use swap_core::basicswap::effect_journal::{self, EffectJournal, EffectKind, Mode};
use zeroize::Zeroizing;

pub type Result<T> = std::result::Result<T, Error>;

/// Static, payload-free reasons. HTTP response text and credentials never enter errors.
#[derive(Debug)]
pub enum Error {
    Refused(&'static str),
    Io {
        stage: &'static str,
        kind: std::io::ErrorKind,
    },
    HttpStatus(u16),
    Journal(swap_core::basicswap::Error),
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(reason) => f.write_str(reason),
            Self::Io { stage, kind } => write!(f, "{stage}: {kind}"),
            Self::HttpStatus(status) => write!(f, "local engine returned HTTP status {status}"),
            Self::Journal(error) => write!(f, "local engine checkpoint: {error}"),
        }
    }
}
impl std::error::Error for Error {}
impl From<swap_core::basicswap::Error> for Error {
    fn from(value: swap_core::basicswap::Error) -> Self {
        Self::Journal(value)
    }
}

fn refuse(reason: &'static str) -> Error {
    Error::Refused(reason)
}
fn encode<T: Serialize>(value: &T) -> Result<Vec<u8>> {
    serde_json::to_vec(value).map_err(|_| refuse("public command encoding failed"))
}
fn decode<T: for<'de> Deserialize<'de>>(value: &[u8]) -> Result<T> {
    if value.len() > 128 * 1024 {
        return Err(refuse("local engine response exceeds size bound"));
    }
    #[derive(Deserialize)]
    struct ErrorProbe {
        #[serde(default, deserialize_with = "present")]
        error: bool,
    }
    fn present<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<bool, D::Error> {
        let _ = serde::de::IgnoredAny::deserialize(d)?;
        Ok(true)
    }
    // Arrays are offer listings. Objects must not mix successful fields with an
    // error marker, including null. Ignore the error value without retaining it.
    if value.iter().find(|b| !b.is_ascii_whitespace()) == Some(&b'{') {
        let probe: ErrorProbe = serde_json::from_slice(value)
            .map_err(|_| refuse("invalid local engine JSON object"))?;
        if probe.error {
            return Err(refuse(
                "local engine reported an operation error; response text withheld",
            ));
        }
    }
    serde_json::from_slice(value)
        .map_err(|_| refuse("local engine response has missing, duplicate or invalid fields"))
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RecordedCommand {
    operation: Operation,
    path: String,
    body: Vec<u8>,
    at: u64,
}

/// Own one case and one journal namespace. Run blocking transport calls on a
/// native worker, never the UI thread. Dropping the controller does not stop the
/// external engine or cancel a funded swap.
pub struct Controller<S: CheckpointStore, T: EngineTransport> {
    journal: EffectJournal<S>,
    mandate: Mandate,
    admission: EngineAdmission,
    transport: T,
    last_now: u64,
    observed_at: std::time::Instant,
    quarantined: bool,
}

fn transcript(mandate: &Mandate, admission: &EngineAdmission) -> Result<Vec<u8>> {
    encode(&("smirk-local-basicswap-mandate-v1", mandate, admission))
}
fn slot(operation: Operation) -> [u8; 32] {
    Sha256::digest(format!("smirk-local-basicswap-command-v1/{operation:?}")).into()
}

/// Check public structure and exact case/source/network bindings before native
/// custody is opened. This does not establish process, funding or review truth,
/// and does not grant command authority or extend the command deadline.
pub fn validate_public_context(
    mandate: &Mandate,
    admission: &EngineAdmission,
    endpoint: std::net::SocketAddr,
) -> Result<()> {
    mandate.validate()?;
    admission.validate(mandate, endpoint)
}

impl<S: CheckpointStore, T: EngineTransport> Controller<S, T> {
    pub async fn create(
        store: S,
        storage_key: Zeroizing<[u8; 32]>,
        scope: [u8; 32],
        mandate: Mandate,
        admission: EngineAdmission,
        transport: T,
        now: u64,
    ) -> Result<Self> {
        let observed_at = std::time::Instant::now();
        validate_public_context(&mandate, &admission, transport.endpoint())?;
        mandate.validate_stock_amounts()?;
        if now >= mandate.valid_until
            || now >= admission.valid_until
            || mandate.valid_until - now > 86_400
            || admission.valid_until - now > 86_400
        {
            return Err(refuse(
                "native admission or case mandate expired or exceeds one day",
            ));
        }
        let public = transcript(&mandate, &admission)?;
        let journal = EffectJournal::create(
            store,
            storage_key,
            scope,
            mandate.case_id,
            &public,
            &mut OsRng,
        )
        .await?;
        Ok(Self {
            journal,
            mandate,
            admission,
            transport,
            last_now: now,
            observed_at,
            quarantined: false,
        })
    }

    /// Reopen for public observation only. No receipt or operator report can
    /// promote this handle to authoring. Recovery authority remains in the engine.
    pub async fn open_recovery(
        store: S,
        storage_key: Zeroizing<[u8; 32]>,
        scope: [u8; 32],
        mandate: Mandate,
        admission: EngineAdmission,
        transport: T,
    ) -> Result<Self> {
        validate_public_context(&mandate, &admission, transport.endpoint())?;
        let context = effect_journal::expected_context(
            scope,
            mandate.case_id,
            &transcript(&mandate, &admission)?,
        )?;
        let journal = EffectJournal::open_recovery(store, storage_key, context).await?;
        let mut value = Self {
            journal,
            mandate,
            admission,
            transport,
            last_now: 0,
            observed_at: std::time::Instant::now(),
            quarantined: false,
        };
        value.validate_records()?;
        Ok(value)
    }

    fn validate_records(&mut self) -> Result<()> {
        let snapshot = self.journal.snapshot()?;
        if snapshot.effects.len() > 2 {
            return Err(refuse("local case contains too many commands"));
        }
        for entry in snapshot.effects {
            let command: RecordedCommand = decode(&entry.bytes)?;
            if entry.slot_id != slot(command.operation) || entry.kind != EffectKind::PeerMessage {
                return Err(refuse("local case command namespace differs"));
            }
            self.last_now = self.last_now.max(command.at);
            if let Some(bytes) = entry.reported_receipt {
                let receipt: CommandReceipt = decode(&bytes)?;
                if receipt.operation != command.operation || receipt.effect_id != entry.effect_id {
                    return Err(refuse("local case command receipt differs"));
                }
            } else {
                self.quarantined = true;
            }
        }
        Ok(())
    }

    pub fn status(&self) -> Result<ControlStatus> {
        let snapshot = self.journal.snapshot()?;
        let mut receipts = Vec::new();
        let mut pending = Vec::new();
        for entry in snapshot.effects {
            let command: RecordedCommand = decode(&entry.bytes)?;
            if let Some(bytes) = entry.reported_receipt {
                receipts.push(decode(&bytes)?);
            } else {
                pending.push(command.operation);
            }
        }
        Ok(ControlStatus {
            recovery_only: snapshot.mode == Mode::RecoveryOnly,
            quarantined: self.quarantined || !pending.is_empty(),
            pending,
            receipts,
        })
    }

    fn receipt(&self, operation: Operation) -> Result<Option<CommandReceipt>> {
        Ok(self
            .status()?
            .receipts
            .into_iter()
            .find(|r| r.operation == operation))
    }

    fn observe_time(&mut self, now: u64) -> Result<()> {
        if now < self.current_time()? {
            return Err(refuse(
                "local controller clock regressed behind native elapsed time",
            ));
        }
        if now > self.last_now {
            self.last_now = now;
            self.observed_at = std::time::Instant::now();
        }
        Ok(())
    }

    fn current_time(&self) -> Result<u64> {
        self.last_now
            .checked_add(self.observed_at.elapsed().as_secs())
            .ok_or_else(|| refuse("local controller elapsed time overflow"))
    }

    fn admit_command(&mut self, now: u64) -> Result<()> {
        if !cfg!(feature = "engine-control") {
            return Err(refuse("local engine control is disabled"));
        }
        self.mandate.validate_stock_amounts()?;
        self.observe_time(now)?;
        let status = self.status()?;
        if status.recovery_only {
            return Err(refuse("recovery handle cannot send engine commands"));
        }
        if status.quarantined {
            return Err(refuse(
                "engine command outcome is uncertain; mutation is quarantined",
            ));
        }
        if now >= self.mandate.valid_until || now >= self.admission.valid_until {
            return Err(refuse("native admission or case mandate expired"));
        }
        self.probe()
    }

    fn get<R: for<'de> Deserialize<'de>>(&mut self, path: String) -> Result<R> {
        let bytes = self.transport.exchange(&Request::get(path))?;
        decode(&bytes)
    }

    fn probe(&mut self) -> Result<()> {
        let network: wire::Network = self.get("/json".into())?;
        let version: wire::Version = self.get("/json/updatestatus".into())?;
        if network.network != "mainnet" || version.current_version != REFERENCE_VERSION {
            return Err(refuse(
                "local engine network or version differs or is unknown",
            ));
        }
        Ok(())
    }

    fn offer(&mut self, id: MessageId, own: bool, now: u64, live: bool) -> Result<wire::Offer> {
        let offers: Vec<wire::Offer> =
            self.get(format!("/json/offers/{}?with_extra_info=true", id.to_hex()))?;
        if offers.len() != 1 {
            return Err(refuse("exact engine offer is missing or ambiguous"));
        }
        let offer = offers
            .into_iter()
            .next()
            .ok_or_else(|| refuse("engine offer missing"))?;
        offer.check(id, &self.mandate, &self.admission, own, now, live)?;
        Ok(offer)
    }

    fn bid(
        &mut self,
        id: MessageId,
        offer: MessageId,
        now: u64,
        live: bool,
    ) -> Result<PublicProgress> {
        let wire: wire::Bid = self.get(format!("/json/bids/{}", id.to_hex()))?;
        wire.check(id, offer, &self.mandate, &self.admission, now, live)
    }

    /// An exact, directed, one-time offer. Automation is disabled and minimum
    /// bid equals the entire offer. No renewal, price change or partial fill API.
    pub async fn create_offer(&mut self, now: u64) -> Result<CommandReceipt> {
        // Missing legacy selections close new publication before probes or an
        // intent. Existing receipts and recovery records keep their old terms.
        if self.receipt(Operation::CreateOffer)?.is_none() {
            self.mandate.publication_rates()?;
        }
        self.admit_command(now)?;
        if self.mandate.side != LocalSide::Maker {
            return Err(refuse("case does not authorize making an offer"));
        }
        if let Some(receipt) = self.receipt(Operation::CreateOffer)? {
            return Ok(receipt);
        }
        let body = wire::offer_command(&self.mandate, &self.admission, now)?;
        self.execute(
            Operation::CreateOffer,
            "/json/offers/new".into(),
            body,
            None,
            now,
            self.mandate.valid_until,
        )
        .await
    }

    /// Re-fetch the exact peer offer and compare all retained terms before the POST.
    pub async fn create_bid(&mut self, offer_id: MessageId, now: u64) -> Result<CommandReceipt> {
        self.admit_command(now)?;
        if self.mandate.side != LocalSide::Taker {
            return Err(refuse("case does not authorize taking an offer"));
        }
        if let Some(receipt) = self.receipt(Operation::CreateBid)? {
            if receipt.offer_id != offer_id {
                return Err(refuse("case already selected a different offer"));
            }
            return Ok(receipt);
        }
        let offer = self.offer(offer_id, false, now, true)?;
        let body = wire::bid_command(&self.mandate, &self.admission, offer_id, now)?;
        self.execute(
            Operation::CreateBid,
            "/json/bids/new".into(),
            body,
            Some(offer_id),
            now,
            offer.expires(),
        )
        .await
    }

    /// Accept only one exact full-amount bid from the pinned peer on this case's offer.
    pub async fn accept_bid(&mut self, bid_id: MessageId, now: u64) -> Result<CommandReceipt> {
        self.admit_command(now)?;
        if self.mandate.side != LocalSide::Maker {
            return Err(refuse("case does not authorize accepting a bid"));
        }
        if let Some(receipt) = self.receipt(Operation::AcceptBid)? {
            if receipt.bid_id != Some(bid_id) {
                return Err(refuse("case already accepted a different bid"));
            }
            return Ok(receipt);
        }
        let offer_id = self
            .receipt(Operation::CreateOffer)?
            .ok_or_else(|| refuse("case has no acknowledged offer"))?
            .offer_id;
        let offer = self.offer(offer_id, true, now, true)?;
        let bid = self.bid(bid_id, offer_id, now, true)?;
        if bid.state != 3 {
            return Err(refuse("bid is not in the pinned received state"));
        }
        self.execute(
            Operation::AcceptBid,
            format!("/json/bids/{}", bid_id.to_hex()),
            b"{\"accept\":true}".to_vec(),
            Some(offer_id),
            now,
            offer.expires().min(bid.expires_at),
        )
        .await
    }

    #[allow(clippy::too_many_arguments)] // One private exact-command boundary.
    async fn execute(
        &mut self,
        operation: Operation,
        path: String,
        body: Vec<u8>,
        offer: Option<MessageId>,
        now: u64,
        peer_deadline: u64,
    ) -> Result<CommandReceipt> {
        let deadline = peer_deadline
            .min(self.mandate.valid_until)
            .min(self.admission.valid_until);
        if self.current_time()? >= deadline {
            return Err(refuse("engine command admission expired during preflight"));
        }
        let command = RecordedCommand {
            operation,
            path: path.clone(),
            body: body.clone(),
            at: now,
        };
        // Set before the first await. Cancellation or any later error preserves
        // quarantine, including a response lost after the engine committed.
        self.quarantined = true;
        let effect_id = self
            .journal
            .record_intent(
                slot(operation),
                EffectKind::PeerMessage,
                &encode(&command)?,
                &mut OsRng,
            )
            .await?;
        if self.current_time()? >= deadline {
            return Err(refuse(
                "engine command admission expired during persistence; command quarantined",
            ));
        }
        let send_before = self
            .observed_at
            .checked_add(std::time::Duration::from_secs(
                deadline
                    .checked_sub(self.last_now)
                    .ok_or_else(|| refuse("engine command deadline precedes native clock"))?,
            ))
            .ok_or_else(|| refuse("engine command monotonic deadline overflow"))?;
        let bytes = self
            .transport
            .exchange(&Request::post(path.clone(), body, send_before))?;
        let (offer_id, bid_id) = match operation {
            Operation::CreateOffer => {
                let result: wire::OfferCreated = decode(&bytes)?;
                let id = MessageId::from_hex(&result.offer_id)?;
                self.offer(id, true, now, true)?;
                (id, None)
            }
            Operation::CreateBid => {
                let result: wire::BidCreated = decode(&bytes)?;
                let id = MessageId::from_hex(&result.bid_id)?;
                let offer_id = offer.ok_or_else(|| refuse("internal offer binding missing"))?;
                self.bid(id, offer_id, now, false)?;
                (offer_id, Some(id))
            }
            Operation::AcceptBid => {
                let id = MessageId::from_hex(
                    path.rsplit('/')
                        .next()
                        .ok_or_else(|| refuse("internal bid binding missing"))?,
                )?;
                let offer_id = offer.ok_or_else(|| refuse("internal offer binding missing"))?;
                let wire: wire::Bid = decode(&bytes)?;
                let progress =
                    wire.check(id, offer_id, &self.mandate, &self.admission, now, false)?;
                // The pinned accept route synchronously enters BID_ACCEPTED.
                // Other reports remain observable, but cannot acknowledge this
                // submission or release its retained uncertainty.
                if progress.state != 5 {
                    return Err(refuse(
                        "engine acceptance did not acknowledge the expected accepted state",
                    ));
                }
                (offer_id, Some(id))
            }
        };
        let receipt = CommandReceipt {
            operation,
            offer_id,
            bid_id,
            effect_id,
        };
        self.journal
            .acknowledge(slot(operation), effect_id, &encode(&receipt)?, &mut OsRng)
            .await?;
        self.quarantined = false;
        Ok(receipt)
    }

    /// Public upstream report only. No `show_extra`, key split, recovery-secret,
    /// wallet-unlock or generic RPC endpoint is ever requested. An expired case
    /// can still observe recovery; expiry cannot cancel the engine's swap.
    pub fn progress(&mut self, bid_id: MessageId, now: u64) -> Result<PublicProgress> {
        self.observe_time(now)?;
        self.probe()?;
        let state = self.status()?;
        let offer = state
            .receipts
            .iter()
            .find_map(|r| {
                (r.bid_id == Some(bid_id) || r.operation == Operation::CreateOffer)
                    .then_some(r.offer_id)
            })
            .ok_or_else(|| refuse("bid has no retained case offer association"))?;
        if state
            .receipts
            .iter()
            .any(|r| r.bid_id.is_some_and(|id| id != bid_id))
        {
            return Err(refuse("bid differs from the case's selected bid"));
        }
        // An uncertain accept already chose an exact bid even without a receipt.
        for entry in self.journal.snapshot()?.effects {
            let command: RecordedCommand = decode(&entry.bytes)?;
            if command.operation == Operation::AcceptBid {
                let selected = command
                    .path
                    .rsplit('/')
                    .next()
                    .ok_or_else(|| refuse("invalid retained bid path"))?;
                if MessageId::from_hex(selected)? != bid_id {
                    return Err(refuse("bid differs from the case's pending acceptance"));
                }
            }
        }
        // The authenticated retained receipt establishes this offer association.
        // The pinned active-offer API hides expired offers even by exact ID;
        // observation must survive that TTL while the engine continues recovery.
        // Command admission still revalidates the live offer before submission.
        self.bid(bid_id, offer, now, false)
    }
}

#[cfg(test)]
mod tests;
