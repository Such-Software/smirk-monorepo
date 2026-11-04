//! Bounded native operator lane in the enrollment executable.
//!
//! Build with the default-off `local-swap-operator` feature and the same reviewed
//! qualification overlay used for enrollment. One unchanged final executable
//! should enroll and control the case. This preserves its executable identity;
//! actual OS Keychain authorization is still unqualified until exercised.
//!
//! `operator [--check] --case-id HEX --expect-review HEX --backend HTTPS_URL
//! --wallet-fingerprint ASCII take --offer-id HEX [--watch-seconds N]`
//! checks the public enrolled profile only. Explicit `--execute` opens the same
//! native custody and controller as the GUI, takes one exact stock offer, and
//! observes it in that process. `observe --bid-id HEX` opens recovery-only.
//! `make` publishes once, then waits for one separately supplied public acceptance
//! command in the same session. No generic RPC, credentials, paths or price changes exist.
//!
//! Exit, interruption or watch expiry never stops the engine or cancels a swap.
//! Reopening cannot regain authoring. An uncertain POST is never retried here.
//! Reports are unverified upstream observations, not settlement, chain evidence,
//! GUI acceptance or qualification of the selected Smirk funding/return backend.

use super::{custody::*, native, Action, Binding, Review, Selection};
use basicswap_desktop_engine::{LocalSide, MessageId};
use serde::Serialize;
use std::{
    ffi::OsString,
    io::Write,
    path::PathBuf,
    time::{Duration, Instant},
};

mod maker;

const WATCH_MAX: u64 = 86_400;
const POLL: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Operation {
    Make,
    Take(MessageId),
    Observe(MessageId),
}
struct Options {
    execute: bool,
    binding: Binding,
    selection: Selection,
    operation: Operation,
    watch: Duration,
}

enum Parsed {
    Help,
    Options(Options),
}

fn text(value: Option<OsString>, bound: usize) -> Result<String> {
    let value = value
        .and_then(|s| s.into_string().ok())
        .ok_or("operator argument requires bounded public text")?;
    if value.is_empty() || value.len() > bound || !value.bytes().all(|b| (33..=126).contains(&b)) {
        return Err("operator argument is empty, non-ASCII or exceeds its public bound".into());
    }
    Ok(value)
}

fn parse(args: Vec<OsString>) -> Result<Parsed> {
    if args.len() > 20 || args.iter().any(|s| s.len() > 512) {
        return Err("operator arguments exceed their public bounds".into());
    }
    if args.len() == 1 && args[0] == "--help" {
        return Ok(Parsed::Help);
    }
    let (mut mode, mut case, mut review, mut backend, mut fingerprint) =
        (None, None, None, None, None);
    let (mut operation, mut offer, mut bid, mut watch) = (None, None, None, None);
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--check") if mode.is_none() => mode = Some(false),
            Some("--execute") if mode.is_none() => mode = Some(true),
            Some("--case-id") if case.is_none() => case = Some(text(args.next(), 64)?),
            Some("--expect-review") if review.is_none() => review = Some(text(args.next(), 64)?),
            Some("--backend") if backend.is_none() => backend = Some(text(args.next(), 512)?),
            Some("--wallet-fingerprint") if fingerprint.is_none() => fingerprint = Some(text(args.next(), 128)?),
            Some("--offer-id") if offer.is_none() => offer = Some(text(args.next(), 56)?),
            Some("--bid-id") if bid.is_none() => bid = Some(text(args.next(), 56)?),
            Some("--watch-seconds") if watch.is_none() => {
                let value = text(args.next(), 5)?;
                if value.starts_with('0') || !value.bytes().all(|b| b.is_ascii_digit()) {
                    return Err("operator watch duration must be canonical positive seconds".into());
                }
                watch = Some(value.parse::<u64>().ok().filter(|n| (1..=WATCH_MAX).contains(n))
                    .ok_or("operator watch duration is outside one second through one day")?);
            }
            Some("make") if operation.is_none() => operation = Some("make"),
            Some("take") if operation.is_none() => operation = Some("take"),
            Some("observe") if operation.is_none() => operation = Some("observe"),
            _ => return Err("unknown, conflicting or repeated operator argument; only public named operations are accepted".into()),
        }
    }
    let binding = Binding {
        case_id: case.ok_or("operator requires the exact public case identifier")?,
        review_id: review.ok_or("operator requires the exact expected public review")?,
    };
    hash_id(&binding.case_id)?;
    hash_id(&binding.review_id)?;
    let selection = Selection {
        backend: backend.ok_or("operator requires the exact selected backend")?,
        wallet_fingerprint: fingerprint.ok_or("operator requires the exact wallet fingerprint")?,
    };
    let backend = url::Url::parse(&selection.backend)
        .map_err(|_| "operator backend binding URL is invalid")?;
    if backend.scheme() != "https"
        || backend.host_str().is_none()
        || !backend.username().is_empty()
        || backend.password().is_some()
        || backend.query().is_some()
        || backend.fragment().is_some()
    {
        return Err(
            "operator backend must be a public HTTPS base URL without credentials or query".into(),
        );
    }
    let operation = match (operation, offer, bid) {
        (Some("make"), None, None) => Operation::Make,
        (Some("take"), Some(id), None) => {
            Operation::Take(MessageId::from_hex(&id).map_err(|e| e.to_string())?)
        }
        (Some("observe"), None, Some(id)) => {
            Operation::Observe(MessageId::from_hex(&id).map_err(|e| e.to_string())?)
        }
        _ => {
            return Err(
                "make accepts no identifier arguments; take requires an offer ID and observe requires a bid ID".into(),
            )
        }
    };
    Ok(Parsed::Options(Options {
        execute: mode.unwrap_or(false),
        binding,
        selection,
        operation,
        watch: Duration::from_secs(watch.unwrap_or(3600)),
    }))
}

fn check_profile(profile: &Profile, options: &Options, now: u64) -> Result<()> {
    profile.validate(&options.selection)?;
    profile.validate_binding(&options.binding)?;
    if !matches!(options.operation, Operation::Observe(_)) {
        let expected = if matches!(options.operation, Operation::Make) {
            LocalSide::Maker
        } else {
            LocalSide::Taker
        };
        if profile.mandate.side != expected {
            return Err("operator command requires its exact reviewed maker or taker role".into());
        }
        if now >= profile.mandate.valid_until || now >= profile.admission.valid_until {
            return Err("operator command mandate or native admission has expired".into());
        }
    }
    Ok(())
}

trait Host {
    fn inspect(&mut self, options: &Options) -> Result<Review>;
    fn open(&mut self, options: &Options) -> Result<Review>;
    fn take(&mut self, binding: &Binding, offer: MessageId) -> Result<Review>;
    fn publish(&mut self, _: &Binding) -> Result<Review> {
        Err("maker publication is unavailable in this host".into())
    }
    fn acceptance(&mut self) -> Result<Option<maker::Decision>> {
        Err("maker acceptance input is unavailable in this host".into())
    }
    fn accept(&mut self, _: &Binding, _: MessageId) -> Result<Review> {
        Err("maker acceptance is unavailable in this host".into())
    }
    fn refresh(&mut self, binding: &Binding, bid: MessageId) -> Result<Review>;
    fn elapsed(&self) -> Duration;
    fn sleep(&mut self, duration: Duration);
}

struct NativeHost {
    app_data: PathBuf,
    state: native::NativeState,
    started: Instant,
    acceptance: Option<maker::StdinDecision>,
}
impl NativeHost {
    fn action(&mut self, action: Action) -> Result<Review> {
        native::operate(&mut self.state, &self.app_data, action)?
            .ok_or_else(|| "native operator public review is unavailable".into())
    }
}
impl Host for NativeHost {
    fn inspect(&mut self, options: &Options) -> Result<Review> {
        let (profile, _, _) = read_profile(&self.app_data)?;
        check_profile(&profile, options, now()?)?;
        // Check does not acquire the Keychain, controller, journal or endpoint.
        Ok(native::public_review(
            &profile, "disabled", None, None, "unknown",
        ))
    }
    fn open(&mut self, options: &Options) -> Result<Review> {
        self.action(Action::OpenReviewed {
            selection: Selection {
                backend: options.selection.backend.clone(),
                wallet_fingerprint: options.selection.wallet_fingerprint.clone(),
            },
            binding: options.binding.clone(),
            recovery_only: matches!(options.operation, Operation::Observe(_)),
            authoring_side: match options.operation {
                Operation::Make => Some(LocalSide::Maker),
                Operation::Take(_) => Some(LocalSide::Taker),
                Operation::Observe(_) => None,
            },
        })
    }
    fn take(&mut self, binding: &Binding, offer: MessageId) -> Result<Review> {
        self.action(Action::Command {
            binding: binding.clone(),
            operation: "take".into(),
            id: Some(offer.to_hex()),
        })
    }
    fn publish(&mut self, binding: &Binding) -> Result<Review> {
        self.action(Action::Command {
            binding: binding.clone(),
            operation: "publish".into(),
            id: None,
        })
    }
    fn acceptance(&mut self) -> Result<Option<maker::Decision>> {
        if self.acceptance.is_none() {
            self.acceptance = Some(maker::StdinDecision::start()?);
        }
        self.acceptance
            .as_ref()
            .ok_or("maker acceptance reader is unavailable")?
            .poll()
    }
    fn accept(&mut self, binding: &Binding, bid: MessageId) -> Result<Review> {
        self.action(Action::Command {
            binding: binding.clone(),
            operation: "accept".into(),
            id: Some(bid.to_hex()),
        })
    }
    fn refresh(&mut self, binding: &Binding, bid: MessageId) -> Result<Review> {
        self.action(Action::Refresh {
            binding: binding.clone(),
            bid_id: bid.to_hex(),
        })
    }
    fn elapsed(&self) -> Duration {
        self.started.elapsed()
    }
    fn sleep(&mut self, duration: Duration) {
        std::thread::sleep(duration);
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Stop {
    CheckOnly,
    UnverifiedPeerReport,
    WatchDeadline,
}

fn check_view(view: &Review, options: &Options) -> Result<()> {
    if view.case_id != options.binding.case_id
        || view.review_id != options.binding.review_id
        || view.backend != options.selection.backend
        || view.wallet_fingerprint != options.selection.wallet_fingerprint
        || view.network != "mainnet"
        || (matches!(options.operation, Operation::Take(_)) && view.side != "taker")
        || (matches!(options.operation, Operation::Make) && view.side != "maker")
    {
        return Err("native operator result differs from the expected case, review, backend, wallet or role".into());
    }
    Ok(())
}

fn execute(
    options: &Options,
    host: &mut impl Host,
    mut report: impl FnMut(&Review) -> Result<()>,
) -> Result<Stop> {
    let public = host.inspect(options)?;
    check_view(&public, options)?;
    report(&public)?;
    if !options.execute {
        return Ok(Stop::CheckOnly);
    }
    let opened = host.open(options)?;
    check_view(&opened, options)?;
    let bid = match options.operation {
        Operation::Make => match maker::publish_and_accept(options, host, &opened, &mut report)? {
            Some(bid) => bid,
            None => return Ok(Stop::WatchDeadline),
        },
        Operation::Take(offer) => {
            if opened.control != "authoring" || opened.offer_id.is_some() || opened.bid_id.is_some()
            {
                return Err("take requires a fresh authoring session; retained or uncertain cases cannot retry".into());
            }
            // Exactly one call. Failure, lost output or interruption does not
            // retry a POST; the shared controller owns durable uncertainty.
            let taken = host.take(&options.binding, offer)?;
            check_view(&taken, options)?;
            if !matches!(taken.control, "authoring" | "disabled")
                || taken.offer_id.as_deref() != Some(offer.to_hex().as_str())
            {
                return Err("native take has no exact retained offer receipt".into());
            }
            let bid = MessageId::from_hex(
                taken
                    .bid_id
                    .as_deref()
                    .ok_or("native take has no retained bid receipt")?,
            )
            .map_err(|e| e.to_string())?;
            report(&taken)?;
            bid
        }
        Operation::Observe(bid) => {
            if !matches!(opened.control, "recovery_only" | "quarantined") {
                return Err("observe requires a recovery-only native session".into());
            }
            report(&opened)?;
            bid
        }
    };
    loop {
        if host.elapsed() >= options.watch {
            return Ok(Stop::WatchDeadline);
        }
        let view = host.refresh(&options.binding, bid)?;
        check_view(&view, options)?;
        if view.bid_id.as_deref().is_some_and(|id| id != bid.to_hex()) {
            return Err("native progress differs from the retained exact bid".into());
        }
        report(&view)?;
        if matches!(view.peer_report, "settled" | "refunded" | "compensated") {
            return Ok(Stop::UnverifiedPeerReport);
        }
        let remaining = options.watch.saturating_sub(host.elapsed());
        if !remaining.is_zero() {
            host.sleep(POLL.min(remaining));
        }
    }
}

fn write_public(output: &mut impl Write, value: &impl Serialize) -> Result<()> {
    serde_json::to_writer(&mut *output, value).map_err(|error| match error.io_error_kind() {
        Some(kind) => format!("public operator output failed ({kind:?})"),
        None => "public operator serialization failed".into(),
    })?;
    output
        .write_all(b"\n")
        .and_then(|_| output.flush())
        .map_err(|error| {
            format!(
                "public operator output failed ({:?}, OS {:?})",
                error.kind(),
                error.raw_os_error()
            )
        })
}

pub(super) fn run(args: Vec<OsString>) -> Result<()> {
    let options = match parse(args)? {
        Parsed::Help => {
            println!("smirk-local-swap-enroll operator [--check | --execute] --case-id HEX --expect-review HEX --backend HTTPS_URL --wallet-fingerprint ASCII take --offer-id HEX [--watch-seconds 1..86400]\n  Use make for one publication and a separate bounded public stdin acceptance in the same session. Use observe --bid-id HEX for recovery-only observation. Check is the default and reads public profile data only. Explicit execution uses native custody. Exit never stops the engine. All peer reports remain unverified.");
            return Ok(());
        }
        Parsed::Options(options) => options,
    };
    crate::application::native_identity()?;
    let mut host = NativeHost {
        app_data: super::enrollment::fixed_app_data()?,
        state: native::NativeState::default(),
        started: Instant::now(),
        acceptance: None,
    };
    let stdout = std::io::stdout();
    let mut output = stdout.lock();
    let stopped = execute(&options, &mut host, |view| write_public(&mut output, view))?;
    #[derive(Serialize)]
    struct Finished {
        event: &'static str,
        reason: Stop,
        engine_stopped: bool,
        settlement_verified: bool,
    }
    write_public(
        &mut output,
        &Finished {
            event: "operator_stopped",
            reason: stopped,
            engine_stopped: false,
            settlement_verified: false,
        },
    )
}

#[cfg(test)]
mod tests;
