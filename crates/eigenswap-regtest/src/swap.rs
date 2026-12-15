//! Starting a swap: quote, setup handshake with the wallet's part supplied
//! through the hooks of `eigenswap-net`, then the swap record and the first
//! state, both durable before anything is broadcast (SET-72, FSM-9).

use std::{sync::Arc, time::Duration};

use eigenswap_core::{
    bitcoin::fees::{lock_fee_floor, maker_lock_fee_estimate},
    bitcoin::{fees::LocalFeeLimits, lock::OwnershipProof, tx::Transaction},
    keys::{BitcoinSecretKey, CrossCurveSecret, MoneroViewKey, SwapId},
    machine::{self, SwapRecord, WriteAcknowledged},
    monero::check_network_supported,
    setup::{
        FinalTerms, LockPlan, PriceLimit, ReservedSwapId, SetupTerms, TakerSecrets,
        VerifiedMessage1, VerifiedMessage3,
    },
    wire::setup::Decision,
};
use eigenswap_net::{
    client::MakerClient,
    identity::NetworkIdentity,
    provider::{DirectAllowance, DirectTcp, Requirement, StreamProvider},
    setup::{HookRefusal, LockFunding, SetupFailure, SetupHooks},
    target::AddressSource,
    transport::DialPlan,
};
use rand_core::OsRng;
use serde_json::{json, Value};

use crate::{
    driver::Position,
    guard::{Environment, MakerRoute},
    hex,
    log::{now_secs, Log},
    registry::FileRegistry,
    store::{write_atomic, write_json, SwapDir},
    wallet::{LockDraft, Wallet},
    HarnessError,
};

/// Fixed swap keys, for tests that replay captured data. Never set by the
/// command line.
#[doc(hidden)]
#[derive(Clone)]
pub struct TestKeys {
    pub swap_id: SwapId,
    pub bitcoin: BitcoinSecretKey,
    pub spend_share: CrossCurveSecret,
    pub view_share: MoneroViewKey,
}

/// What `swap` was asked to do.
#[derive(Clone)]
pub struct SwapRequest {
    /// Fresh IDs reserved by a wallet reviewing the three possible setup attempts.
    pub recovery_ids: Option<[SwapId; 3]>,
    /// The BTC amount in satoshi.
    pub amount_sat: u64,
    /// Where the Monero would be swept to. Recorded only: this harness
    /// does not build the sweep.
    pub xmr_address: String,
    /// The taker's own fee estimate in sat per 1000 vB from another source
    /// than the Electrum server (VEC-19), when the operator supplies one.
    pub fee_estimate_per_kvb: Option<u64>,
    /// The worst exchange the operator accepts (RVW-15). `None` takes the
    /// quoted price with the five percent of SET-22 on top, which bounds
    /// the maker's setup offer but is no opinion about the price itself: a
    /// wallet must take this limit from its user.
    pub price_limit: Option<PriceLimit>,
    /// A desktop order must match the reviewed quote and fit its BTC fee budget.
    pub reviewed: Option<(Value, u64)>,
    /// A shorter deadline for requests to the maker than the 60 s of the
    /// specification, when the operator asks for one.
    pub request_timeout: Option<Duration>,
    #[doc(hidden)]
    pub test_keys: Option<TestKeys>,
}

/// Dials the reviewed local or Tor maker using the selected route.
pub async fn dial(
    env: &Environment,
    identity: &NetworkIdentity,
) -> Result<MakerClient, HarnessError> {
    dial_saved(env, identity, None).await
}

pub(crate) async fn dial_saved(
    env: &Environment,
    identity: &NetworkIdentity,
    saved: Option<&machine::MakerEndpoint>,
) -> Result<MakerClient, HarnessError> {
    let (provider, requirements, address, source): (Arc<dyn StreamProvider>, _, _, _) = match env
        .endpoints
        .maker
    {
        MakerRoute::Local(local) => {
            let maker = local.address();
            let addr = match maker.ip() {
                std::net::IpAddr::V4(ip) => format!("/ip4/{ip}/tcp/{}", maker.port()),
                std::net::IpAddr::V6(ip) => format!("/ip6/{ip}/tcp/{}", maker.port()),
            };
            (
                Arc::new(DirectTcp::allowed(DirectAllowance::PeerLearnsUserAddress)),
                Vec::new(),
                addr,
                AddressSource::User,
            )
        }
        MakerRoute::Onion { proxy, .. } => {
            let socket = proxy.ok_or_else(|| {
                HarnessError::Refused("Enable Desktop Tor to contact the saved onion maker.".into())
            })?;
            let provider = eigenswap_net::socks5::Socks5Provider::local_tor(socket.address())
                .map_err(|_| {
                    HarnessError::Refused(
                        "The configured Desktop Tor listener is unavailable.".into(),
                    )
                })?;
            (
                Arc::new(provider),
                vec![
                    Requirement::HideAddressFromPeer,
                    Requirement::HidePeerFromOperator,
                ],
                env.endpoints.maker.address(),
                AddressSource::Untrusted,
            )
        }
    };
    let plan = DialPlan {
        provider,
        requirements,
        address: address
            .parse()
            .map_err(|_| HarnessError::Refused("the maker address is not dialable".into()))?,
        expected_peer: env.endpoints.maker_peer,
        source,
        upgrade_timeout: None,
    };
    Ok(match saved {
        Some(endpoint) => MakerClient::reconnect(&plan, identity, endpoint).await?,
        None => MakerClient::connect(&plan, identity).await?,
    })
}

/// The taker's own fee estimate (SET-34): the operator's value, else the
/// Electrum server's estimate, else its relay fee. Never the maker's.
pub async fn fee_estimate(
    env: &mut Environment,
    supplied: Option<u64>,
    log: &Log,
) -> Result<u64, HarnessError> {
    if let Some(rate) = supplied {
        log.info(format!(
            "fee estimate {rate} sat/kvB, supplied by the operator"
        ));
        return Ok(rate);
    }
    // Section 07 item 3, SET-34: the largest of a next-block estimate, an
    // estimate from the depth of the mempool and the minimum relay fee, the
    // way the maker forms its own. One source with a slower target would sit
    // below the maker in a rising mempool.
    let next_block = env.electrum.estimate_fee_per_kvb(1).await?;
    let relay = env.electrum.relay_fee_per_kvb().await?;
    let depth = match env.electrum.mempool_depth_fee_per_kvb().await {
        Ok(depth) => depth,
        Err(error) => {
            log.warn(format!(
                "no mempool depth estimate ({error}); the other sources decide"
            ));
            None
        }
    };
    let rate = [next_block, depth, relay]
        .into_iter()
        .flatten()
        .max()
        .unwrap_or(eigenswap_core::params::FEE_RATE_FLOOR);
    log.info(format!(
        "fee estimate {rate} sat/kvB (next block {next_block:?}, mempool depth {depth:?}, relay {relay:?})"
    ));
    Ok(rate)
}

/// The wallet's part of the handshake.
struct WalletHooks<'a> {
    env: &'a mut Environment,
    wallet: &'a Wallet,
    swap_id: SwapId,
    log: &'a Log,
    rate_per_kvb: u64,
    maximum_btc_fee: Option<u64>,
    draft: Option<LockDraft>,
    signed: Option<(Transaction, u64, u64)>,
}

impl SetupHooks for WalletHooks<'_> {
    async fn fund_lock(
        &mut self,
        terms: &SetupTerms,
        verified: &VerifiedMessage1,
    ) -> Result<LockFunding, HookRefusal> {
        let unspent = self
            .env
            .electrum
            .unspent(self.wallet.script())
            .await
            .map_err(|error| HookRefusal(error.to_string()))?;
        // VEC-11: the lock's locktime is the current height.
        let tip = self
            .env
            .electrum
            .tip_height()
            .await
            .map_err(|error| HookRefusal(error.to_string()))?;
        // Section 07 item 1, BTC-14, SET-50: the lock fee is set only now,
        // after Message1, to at least the maker's own floor estimate at the
        // rate it proposed, and at least the taker's own. The maker's rate
        // is its estimate times a factor of 1 to 3, so a fee from it always
        // meets the floor, and a refusal cannot come after Message2 has
        // disclosed the inputs.
        let maker_rate_per_kvb = verified.fee_proposal().0.div_ceil(1000) * 1000;
        let rate = self.rate_per_kvb.max(maker_rate_per_kvb);
        let draft = self
            .wallet
            .draft_lock(
                &unspent,
                verified.shared_script().script_pubkey(),
                terms.btc(),
                rate,
                tip,
            )
            .map_err(|refusal| HookRefusal(refusal.to_string()))?;
        if self.maximum_btc_fee.is_some_and(|cap| draft.fee > cap) {
            return Err(HookRefusal(
                "the lock fee exceeds the reviewed BTC fee cap".into(),
            ));
        }
        let output_script_lens: Vec<usize> = draft
            .unsigned
            .outputs
            .iter()
            .map(|output| output.script_pubkey.len())
            .collect();
        let floor = maker_lock_fee_estimate(
            maker_rate_per_kvb / 1000,
            draft.unsigned.inputs.len(),
            &output_script_lens,
            terms.btc(),
        )
        .map(lock_fee_floor)
        .ok_or_else(|| {
            HookRefusal("the maker's lock fee floor cannot be computed (SET-50)".into())
        })?;
        if draft.fee < floor {
            return Err(HookRefusal(format!(
                "the lock fee of {} sat is below the maker's floor of {floor} sat at its rate of {} sat/kvB (SET-50); nothing was disclosed",
                draft.fee,
                verified.fee_proposal().0
            )));
        }
        self.log.info(format!(
            "lock transaction drafted: {} inputs, {} outputs, fee {} sat, txid {}",
            draft.unsigned.inputs.len(),
            draft.unsigned.outputs.len(),
            draft.fee,
            draft.unsigned.txid()
        ));
        let funding = LockFunding {
            unsigned_lock: draft.unsigned.clone(),
            prevouts: draft.prevouts.clone(),
        };
        self.draft = Some(draft);
        Ok(funding)
    }

    async fn prove_ownership(
        &mut self,
        plan: &LockPlan,
    ) -> Result<Vec<OwnershipProof>, HookRefusal> {
        let inputs = self
            .draft
            .as_ref()
            .map_or(0, |draft| draft.unsigned.inputs.len());
        if self.wallet.uses_desktop_funding() {
            let draft = self
                .draft
                .as_ref()
                .ok_or_else(|| HookRefusal("No approved funding draft.".into()))?;
            let proof = self
                .wallet
                .request_signature("ownership", &self.swap_id, plan, draft)
                .await
                .map_err(HookRefusal)?;
            return Ok(self.wallet.proofs_from_signature(&proof, inputs));
        }
        self.wallet
            .ownership_proofs(plan.ownership_challenge(), inputs)
            .map_err(|refusal| HookRefusal(refusal.to_string()))
    }

    async fn decide(
        &mut self,
        plan: &LockPlan,
        _verified: &VerifiedMessage1,
        _signatures: &VerifiedMessage3,
        final_terms: &FinalTerms,
    ) -> Decision {
        // SET-64, RVW-15: what is being committed to, in the transcript.
        self.log.info(format!("final terms: {final_terms:?}"));
        // FSM-78, section 07 item 15: warn when a punish could not be
        // recovered from even with an honest maker.
        if final_terms.cooperative_redeem_at_risk {
            self.log.warn("the fees of this swap exceed a quarter of the amount: after a punish the maker would refuse the cooperative redeem (FSM-78)");
        }
        if self.maximum_btc_fee.is_some_and(|cap| {
            final_terms.cooperative_redeem_at_risk
                || [
                    final_terms.refund_path_fee,
                    final_terms.punish_path_fee,
                    final_terms.early_refund_path_fee,
                    final_terms.redeem_path_fee,
                ]
                .into_iter()
                .any(|fee| final_terms.lock_fee.saturating_add(fee) > cap)
        }) {
            self.log.warn(
                "the setup exceeds the reviewed BTC fee cap or cannot be cooperatively recovered",
            );
            return Decision::Abort;
        }
        // SET-64: everything that can still fail locally, before committing.
        let Some(draft) = self.draft.as_ref() else {
            return Decision::Abort;
        };
        let signature = if self.wallet.uses_desktop_funding() {
            match self
                .wallet
                .request_signature("sign-lock", &self.swap_id, plan, draft)
                .await
            {
                Ok(bytes) => {
                    Transaction::deserialize(&bytes).map_err(|_| "Invalid signed lock.".to_owned())
                }
                Err(reason) => Err(reason),
            }
        } else {
            self.wallet.sign(draft).map_err(|e| e.to_string())
        };
        let signed = match signature {
            Ok(signed) => signed,
            Err(refusal) => {
                self.log
                    .warn(format!("could not sign the lock transaction: {refusal}"));
                return Decision::Abort;
            }
        };
        if let Err(refusal) = plan.lock().check_signed(&signed, draft.fee) {
            self.log.warn(format!(
                "the signed lock transaction was refused: {refusal}"
            ));
            return Decision::Abort;
        }
        // XMR-26, FSM-22: the Monero height before anything is broadcast.
        let height = match self.env.monerod.info().await {
            Ok(info) => info.height,
            Err(error) => {
                self.log
                    .warn(format!("could not read the Monero height: {error}"));
                return Decision::Abort;
            }
        };
        self.signed = Some((signed, draft.fee, height));
        Decision::Commit
    }
}

fn fee_hint(failure: &SetupFailure) -> Option<&'static str> {
    use eigenswap_core::{bitcoin::fees::FeeRefusal, setup::SetupRefusal};
    matches!(
        failure,
        SetupFailure::Refused(SetupRefusal::Fee(FeeRefusal::FeeRateOutOfRange { .. }))
    )
    .then_some("The fee estimates disagree. This is retryable after checking both sources. The acceptance window is never widened.")
}

/// Runs quote and setup and makes the swap durable. Returns the record,
/// the network identity of the swap and the first position.
pub async fn start(
    env: &mut Environment,
    wallet: &Wallet,
    dir: &SwapDir,
    registry: &mut FileRegistry,
    log: &Log,
    request: &SwapRequest,
) -> Result<(SwapRecord, NetworkIdentity, Position), HarnessError> {
    // XMR-84: a destination the sweep could not pay is refused before
    // anything is asked of the maker.
    crate::sweep::parse_destination(&request.xmr_address)
        .map_err(|error| HarnessError::Refused(format!("--xmr-address: {error}")))?;
    // Section 07 item 5, XMR-116: a Monero network this taker cannot verify
    // or sweep on is found before the maker is dialed, and so long before
    // anything is locked.
    let info = env.monerod.info().await?;
    let tip_version = env
        .monerod
        .hardfork_version(info.height.saturating_sub(1))
        .await?;
    check_network_supported(tip_version, info.untrusted)
        .map_err(|refusal| HarnessError::Refused(refusal.to_string()))?;
    dir.create()?;
    // NET-21: one identity per swap, stored with it, never derived.
    let identity = NetworkIdentity::generate();
    write_atomic(
        &dir.path("identity.key"),
        hex::encode(&*identity.to_secret_bytes()).as_bytes(),
    )?;

    let client = dial(env, &identity).await?;
    let mut client = match request.request_timeout {
        Some(timeout) => client.with_request_timeout(timeout),
        None => client,
    };
    let received = match client.quote().await {
        Ok(received) => received,
        Err(error) => {
            client.close().await;
            return Err(silent_maker("quote", error));
        }
    };
    if request
        .reviewed
        .as_ref()
        .is_some_and(|(approved, _)| *approved != quote_json(&received))
    {
        client.close().await;
        return Err(HarnessError::Refused(
            "the maker quote changed; review a fresh quote".into(),
        ));
    }
    let quote = received.accept().map_err(|refusal| {
        HarnessError::Refused(format!("the maker's quote cannot be used: {refusal}"))
    })?;
    log.info(format!(
        "quote: price {} sat/XMR, {} to {} sat, deposit ratio {}",
        received.quote.price,
        received.quote.min_quantity,
        received.quote.max_quantity,
        received.quote.refund_policy.anti_spam_deposit_ratio
    ));
    let rate = fee_estimate(env, request.fee_estimate_per_kvb, log).await?;
    // RVW-15: the worst exchange accepted, fixed before the setup opens.
    let price_limit = request.price_limit.unwrap_or_else(|| {
        let limit = quote.price().saturating_add(quote.price() / 20);
        log.warn(format!(
            "no price limit was given; using the quoted price plus five percent ({limit} sat per XMR). Pass --max-price-sat-per-xmr or --min-xmr-piconero to state one."
        ));
        PriceLimit::MaxPriceSatPerXmr(limit)
    });

    let mut last_failure = None;
    for attempt in 1..=3u32 {
        // SET-79: fresh identifier and keys for every attempt.
        let keys = request.test_keys.clone().unwrap_or_else(|| TestKeys {
            swap_id: request
                .recovery_ids
                .map(|ids| ids[(attempt - 1) as usize])
                .unwrap_or_else(|| SwapId::random(&mut OsRng)),
            bitcoin: BitcoinSecretKey::random(&mut OsRng),
            spend_share: CrossCurveSecret::random(&mut OsRng),
            view_share: MoneroViewKey::random(&mut OsRng),
        });
        // RVW-17: the identifier is on disk before any setup message can
        // carry it, and stays there if the attempt fails.
        let reserved = ReservedSwapId::reserve(registry, keys.swap_id)
            .map_err(|refusal| HarnessError::Refused(refusal.to_string()))?;
        let terms = SetupTerms::new(
            Environment::profile(),
            reserved,
            request.amount_sat,
            wallet.address(),
            quote,
            price_limit,
            5,
            LocalFeeLimits::from_estimate_per_kvb(rate, request.amount_sat)
                .map_err(|refusal| HarnessError::Refused(refusal.to_string()))?,
        )
        .map_err(|refusal| HarnessError::Refused(refusal.to_string()))?;
        let secrets = TakerSecrets {
            bitcoin: &keys.bitcoin,
            spend_share: &keys.spend_share,
            view_share: &keys.view_share,
        };
        log.info(format!(
            "setup attempt {attempt}: swap {:?}, {} sat",
            keys.swap_id, request.amount_sat
        ));
        log.secret("swap key b (big-endian hex)", || {
            hex::encode(&*keys.bitcoin.to_be_bytes())
        });
        log.secret("spend share s_b (little-endian hex)", || {
            hex::encode(&*keys.spend_share.to_le_bytes())
        });
        let mut hooks = WalletHooks {
            env: &mut *env,
            wallet,
            swap_id: keys.swap_id,
            log,
            rate_per_kvb: rate,
            maximum_btc_fee: request.reviewed.as_ref().map(|(_, cap)| *cap),
            draft: None,
            signed: None,
        };
        match Box::pin(client.setup(&terms, &secrets, &mut hooks, &mut OsRng)).await {
            Ok(setup) => {
                let (signed_lock, lock_fee, monero_height) =
                    hooks.signed.take().ok_or_else(|| {
                        HarnessError::Refused(
                            "setup committed without a signed lock transaction".into(),
                        )
                    })?;
                // RVW-16: who the maker is and how it was reached, from the
                // connection the setup ran on.
                let endpoint = client
                    .endpoint()
                    .map_err(|refusal| HarnessError::Refused(refusal.to_string()))?;
                // SET-72 rule 3, FSM-9: the record, written and read back.
                let record = SwapRecord::new(
                    &setup,
                    &terms,
                    &secrets,
                    endpoint,
                    signed_lock,
                    lock_fee,
                    monero_height,
                )
                .map_err(|refusal| HarnessError::Refused(refusal.to_string()))?;
                dir.write_record(&record)?;
                write_json(
                    &dir.path("meta.json"),
                    &json!({
                        "swap_id": format!("{:?}", keys.swap_id),
                        "created_at_secs": now_secs(),
                        "amount_sat": request.amount_sat,
                        "xmr_amount_piconero": record.xmr_amount(),
                        "deposit_sat": record.deposit(),
                        "xmr_address": request.xmr_address,
                        "lock_fee_sat": lock_fee,
                        "lock_txid": record.signed_lock().txid().to_string(),
                        "fee_estimate_sat_per_kvb": rate,
                        "monero_restore_height": monero_height,
                        "maker_peer_id": env.endpoints.maker_peer.to_string(),
                        "taker_peer_id": identity.peer_id().to_string(),
                        "refund_address": wallet.address(),
                    }),
                )?;
                // FSM-19: the first state, durable before any effect.
                let first = machine::start();
                dir.append_state(first.next_state(), &first.next_progress())?;
                let (state, progress, _) =
                    first.commit(WriteAcknowledged::state_was_written_and_read_back());
                log.info(format!(
                    "setup committed and stored: lock {} with fee {lock_fee} sat, {} piconero expected, deposit {} sat",
                    record.signed_lock().txid(),
                    record.xmr_amount(),
                    record.deposit()
                ));
                client.close().await;
                return Ok((record, identity, Position { state, progress }));
            }
            Err(failure) => {
                log.warn(format!("setup attempt {attempt} failed: {failure}"));
                let retry = failure.is_transient()
                    && !failure.commit_was_sent()
                    && request.test_keys.is_none();
                last_failure = Some(failure);
                if !retry {
                    break;
                }
                // SET-81: transient failures only, a few seconds apart.
                // SPEC-GAP(SET-81): three attempts, five seconds apart, in
                // place of the reference's backoff over 120 s. See
                // QUESTIONS.md, round four, H5.
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
        }
    }
    let retryable = last_failure
        .as_ref()
        .is_some_and(|failure| failure.is_transient() && !failure.commit_was_sent());
    let failure = last_failure.map_or_else(
        || "no attempt was made".to_owned(),
        |failure| {
            let hint = fee_hint(&failure)
                .map(|hint| format!(" {hint}"))
                .unwrap_or_default();
            format!("setup failed: {failure}.{hint}")
        },
    );
    client.close().await;
    if retryable {
        return Err(HarnessError::Waiting(format!(
            "{failure} Nothing was committed and nothing was broadcast; run the command again."
        )));
    }
    Err(HarnessError::Refused(failure))
}

/// A request the maker did not answer usefully: an ordinary condition,
/// reported with the request's name, never a failure of the swap.
pub fn silent_maker(request: &str, error: eigenswap_net::protocol::StreamError) -> HarnessError {
    if error.is_retryable() {
        HarnessError::Waiting(format!(
            "the maker did not answer the {request} request: {error}. Nothing changed; run the command again. A maker that stays silent may need a restart."
        ))
    } else {
        error.into()
    }
}

/// A summary of a quote for output.
#[must_use]
pub fn quote_json(received: &eigenswap_net::client::ReceivedQuote) -> Value {
    let quote = &received.quote;
    json!({
        "price_sat_per_xmr": quote.price,
        "min_quantity_sat": quote.min_quantity,
        "max_quantity_sat": quote.max_quantity,
        "anti_spam_deposit_ratio": quote.refund_policy.anti_spam_deposit_ratio.to_string(),
        "refund_policy": match quote.refund_policy.kind {
            eigenswap_core::wire::quote::RefundPolicyKind::FullRefund => "Full refund",
            eigenswap_core::wire::quote::RefundPolicyKind::PartialRefund => "Partial refund",
        },
        "reserve_proof_present": quote.reserve_proof.is_some(),
        "usable": received.accept().is_ok(),
        "refusal": received.accept().err().map(|refusal| refusal.to_string()),
    })
}

#[cfg(test)]
mod fee_tests {
    use super::*;
    use eigenswap_core::{bitcoin::fees::FeeRefusal, setup::SetupRefusal};

    #[test]
    fn budget_refusal_does_not_suggest_changing_the_fee_estimate() {
        let budget = SetupFailure::Wallet(HookRefusal("lock fee exceeds budget".into()));
        assert_eq!(fee_hint(&budget), None);
        let rate = SetupFailure::Refused(SetupRefusal::Fee(FeeRefusal::FeeRateOutOfRange {
            rate: 5000,
            min: 1000,
            max: 3000,
        }));
        assert!(fee_hint(&rate).is_some());
    }
}
