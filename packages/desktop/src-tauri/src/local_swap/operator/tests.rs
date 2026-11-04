use super::*;
use serde_json::json;
use std::os::unix::ffi::OsStringExt;

fn profile() -> Profile {
    serde_json::from_value(json!({
        "schema":1,"applicationIdentifier":crate::application::compiled_config().identifier,
        "reviewId":hex::encode([9u8;32]),"walletFingerprint":"public-wallet-fingerprint",
        "mandate":{
            "case_id":([1;32]),"backend_base_url":"https://example.invalid","backend_identity_digest":([2;32]),
            "direction":"LtcForWow","side":"Taker","ltc_atoms":1000000,"wow_atoms":200000000000u64,
            "peer_messaging_address":"PUBLICPEERADDRESSINVALID000000001","valid_until":1000,
            "offer_ttl_secs":600,"lock_secs":7200,"max_ltc_fee_rate":1000,"max_wow_fee_rate":2000
        },
        "admission":{
            "instance_id":([3;32]),"evidence_digest":([9;32]),"case_id":([1;32]),"endpoint":"127.0.0.1:1",
            "source_commit":basicswap_desktop_engine::REFERENCE_COMMIT,"version":"0.19.0","network":"mainnet",
            "protocol_version":7,"local_messaging_address":"PUBLICLOCALADDRESSINVALID0000001",
            "dedicated_wallets":true,"exclusive_case":true,"valid_until":1000
        },
        "exposure":{"ltc":"2000000","wow":"300000000000"},
        "process":{"pid":123,"uid":uid(),"startedSeconds":1,"startedMicros":2,"executable":"/public-invalid-engine","executableSha256":hex::encode([4u8;32])},
        "reviewed":{"fundedReadinessReviewed":true,"boundedDedicatedWalletFunding":true,"recoveryBackupsVerified":true,"continuousEngineSupervision":true,"exactProcessSourceAndListener":true,"peerNetworkAndProtocol":true}
    })).unwrap()
}
fn offer() -> MessageId {
    MessageId::from_hex(&hex::encode([5u8; 28])).unwrap()
}
fn bid() -> MessageId {
    MessageId::from_hex(&hex::encode([6u8; 28])).unwrap()
}
fn arguments() -> Vec<OsString> {
    [
        "--case-id".into(),
        hex::encode([1u8; 32]),
        "--expect-review".into(),
        hex::encode([9u8; 32]),
        "--backend".into(),
        "https://example.invalid".into(),
        "--wallet-fingerprint".into(),
        "public-wallet-fingerprint".into(),
        "take".into(),
        "--offer-id".into(),
        offer().to_hex(),
    ]
    .into_iter()
    .map(OsString::from)
    .collect()
}
fn options(execute: bool) -> Options {
    let mut args = arguments();
    if execute {
        args.push("--execute".into());
    }
    match parse(args).unwrap() {
        Parsed::Options(o) => o,
        Parsed::Help => panic!("not help"),
    }
}

struct FakeHost {
    profile: Profile,
    elapsed: Duration,
    persisted: bool,
    uncertain: bool,
    opened: bool,
    fail_post: bool,
    fail_refresh: bool,
    mutate_after_inspection: bool,
    wrong_result: bool,
    expire_after_post: bool,
    terminal_after: usize,
    events: Vec<&'static str>,
    posts: usize,
    refreshes: usize,
}
impl FakeHost {
    fn new() -> Self {
        Self {
            profile: profile(),
            elapsed: Duration::ZERO,
            persisted: false,
            uncertain: false,
            opened: false,
            fail_post: false,
            fail_refresh: false,
            mutate_after_inspection: false,
            wrong_result: false,
            expire_after_post: false,
            terminal_after: 2,
            events: vec![],
            posts: 0,
            refreshes: 0,
        }
    }
    fn view(&self, control: &'static str, recorded: bool, report: &'static str) -> Review {
        native::public_review(
            &self.profile,
            control,
            recorded.then(|| offer().to_hex()),
            recorded.then(|| bid().to_hex()),
            report,
        )
    }
}
impl Host for FakeHost {
    fn inspect(&mut self, options: &Options) -> Result<Review> {
        self.events.push("public_profile");
        check_profile(&self.profile, options, 100)?;
        let view = self.view("disabled", false, "unknown");
        if self.mutate_after_inspection {
            self.profile.review_id = hex::encode([8u8; 32]);
        }
        Ok(view)
    }
    fn open(&mut self, options: &Options) -> Result<Review> {
        // Models the native guard boundary, not credentials or the protocol.
        check_profile(&self.profile, options, 100)?;
        let recovering = matches!(options.operation, Operation::Observe(_));
        if recovering && !self.persisted {
            return Err("no retained case".into());
        }
        self.events.push("native_open");
        self.opened = true;
        let mode = if self.uncertain {
            "quarantined"
        } else if self.persisted {
            "recovery_only"
        } else {
            "authoring"
        };
        self.persisted = true;
        Ok(self.view(mode, false, "unknown"))
    }
    fn take(&mut self, _: &Binding, id: MessageId) -> Result<Review> {
        assert!(self.opened);
        assert_eq!(id, offer());
        self.events.push("post");
        self.posts += 1;
        if self.fail_post {
            self.uncertain = true;
            return Err("synthetic uncertain POST".into());
        }
        let mut view = self.view(
            if self.expire_after_post {
                "disabled"
            } else {
                "authoring"
            },
            true,
            "pending",
        );
        if self.wrong_result {
            view.review_id = hex::encode([8u8; 32]);
        }
        Ok(view)
    }
    fn refresh(&mut self, _: &Binding, id: MessageId) -> Result<Review> {
        assert_eq!(id, bid());
        self.events.push("get");
        self.refreshes += 1;
        if self.fail_refresh {
            return Err("synthetic observation unavailable".into());
        }
        Ok(self.view(
            "recovery_only",
            true,
            if self.refreshes >= self.terminal_after {
                "settled"
            } else {
                "pending"
            },
        ))
    }
    fn elapsed(&self) -> Duration {
        self.elapsed
    }
    fn sleep(&mut self, duration: Duration) {
        self.events.push("sleep");
        self.elapsed += duration;
    }
}

#[test]
fn default_check_inspects_only_public_profile_and_never_opens_a_case() {
    let options = options(false);
    let mut host = FakeHost::new();
    let mut reports = vec![];
    let stop = execute(&options, &mut host, |view| {
        reports.push(serde_json::to_value(view).unwrap());
        Ok(())
    })
    .unwrap();
    assert!(stop == Stop::CheckOnly);
    assert!(!host.opened && !host.persisted && host.posts == 0 && host.refreshes == 0);
    assert!(host.events.iter().all(|event| *event == "public_profile"));
    assert!(reports
        .iter()
        .all(|r| r["control"] == "disabled" && r["peerReport"] == "unknown"));
}

#[test]
fn parser_refuses_unknown_duplicate_unbounded_private_or_noncanonical_inputs() {
    for tail in [
        vec!["--check", "--execute"],
        vec!["--execute", "--execute"],
        vec!["--credential-fd", "3"],
        vec!["--endpoint", "http://127.0.0.1"],
        vec!["--profile", "/public"],
        vec!["publish"],
        vec!["--watch-seconds", "0"],
        vec!["--watch-seconds", "01"],
        vec!["--watch-seconds", "86401"],
        vec!["--watch-seconds", "+1"],
        vec!["--bid-id", "public"],
    ] {
        let mut args = arguments();
        args.extend(tail.into_iter().map(OsString::from));
        assert!(parse(args).is_err());
    }
    for value in [
        "0".repeat(64),
        "F".repeat(64),
        "1".repeat(65),
        "public\nvalue".into(),
    ] {
        let mut args = arguments();
        args[1] = value.into();
        assert!(parse(args).is_err());
    }
    let mut args = arguments();
    args[7] = OsString::from_vec(vec![0xff]);
    assert!(parse(args).is_err());
    let mut args = arguments();
    args[5] = "https://example.invalid/?credential=PUBLIC_INVALID".into();
    assert!(parse(args).is_err());
    let mut args = arguments();
    args[10] = "0".repeat(56).into();
    assert!(parse(args).is_err());
    assert!(parse(vec!["--help".into()]).is_ok());
    assert!(parse(vec![]).is_err());
}

#[test]
fn every_public_binding_and_take_role_refuses_before_native_effects() {
    for changed in 0..7 {
        let mut options = options(true);
        let mut host = FakeHost::new();
        match changed {
            0 => options.binding.case_id = hex::encode([8u8; 32]),
            1 => options.binding.review_id = hex::encode([8u8; 32]),
            2 => options.selection.backend = "https://other.invalid".into(),
            3 => options.selection.wallet_fingerprint = "other-public-wallet".into(),
            4 => host.profile.mandate.side = LocalSide::Maker,
            5 => host.profile.mandate.valid_until = 100,
            _ => host.profile.admission.valid_until = 100,
        }
        assert!(execute(&options, &mut host, |_| Ok(())).is_err());
        assert!(!host.opened && !host.persisted && host.posts == 0);
    }
}

#[test]
fn changed_profile_after_check_refuses_before_open_or_post() {
    let mut host = FakeHost::new();
    host.mutate_after_inspection = true;
    assert!(execute(&options(true), &mut host, |_| Ok(())).is_err());
    assert!(!host.opened && !host.persisted && host.posts == 0);
}

#[test]
fn take_posts_once_then_observes_in_the_same_session_with_unverified_terminal_result() {
    let mut host = FakeHost::new();
    let mut reports = vec![];
    let stop = execute(&options(true), &mut host, |r| {
        reports.push(r.peer_report);
        Ok(())
    })
    .unwrap();
    assert!(stop == Stop::UnverifiedPeerReport);
    assert!(host.opened && host.posts == 1 && host.refreshes > 0);
    assert!(
        host.events.iter().position(|e| *e == "native_open")
            < host.events.iter().position(|e| *e == "post")
    );
    assert!(
        host.events.iter().position(|e| *e == "post")
            < host.events.iter().position(|e| *e == "get")
    );
    assert!(reports.contains(&"pending") && reports.contains(&"settled"));
}

#[test]
fn expired_command_window_after_successful_take_still_allows_recovery_observation() {
    let mut host = FakeHost::new();
    host.expire_after_post = true;
    assert!(execute(&options(true), &mut host, |_| Ok(())).unwrap() == Stop::UnverifiedPeerReport);
    assert!(host.posts == 1 && host.refreshes > 0);
}

#[test]
fn uncertain_post_stops_and_reopen_cannot_issue_a_duplicate() {
    let options = options(true);
    let mut host = FakeHost::new();
    host.fail_post = true;
    assert!(execute(&options, &mut host, |_| Ok(())).is_err());
    assert!(host.uncertain && host.persisted && host.posts == 1 && host.refreshes == 0);
    host.fail_post = false;
    assert!(execute(&options, &mut host, |_| Ok(())).is_err());
    assert!(host.posts == 1 && host.refreshes == 0);
}

#[test]
fn output_or_observation_failure_does_not_retry_mutation() {
    let mut host = FakeHost::new();
    assert!(
        execute(&options(true), &mut host, |view| if view.bid_id.is_some() {
            Err("synthetic output failure".into())
        } else {
            Ok(())
        })
        .is_err()
    );
    assert!(host.posts == 1 && host.refreshes == 0);
    let mut host = FakeHost::new();
    host.fail_refresh = true;
    assert!(execute(&options(true), &mut host, |_| Ok(())).is_err());
    assert!(host.posts == 1 && host.refreshes == 1);
    let mut host = FakeHost::new();
    host.wrong_result = true;
    assert!(execute(&options(true), &mut host, |_| Ok(())).is_err());
    assert!(host.posts == 1 && host.refreshes == 0);
}

#[test]
fn bounded_watch_expiry_is_not_engine_stop_or_settlement() {
    let mut options = options(true);
    options.watch = Duration::from_secs(1);
    let mut host = FakeHost::new();
    host.terminal_after = usize::MAX;
    assert!(execute(&options, &mut host, |_| Ok(())).unwrap() == Stop::WatchDeadline);
    assert!(host.elapsed == options.watch && host.posts == 1 && host.refreshes == 1);
}

#[test]
fn observation_never_creates_authoring_and_can_read_an_expired_retained_case() {
    let mut options = options(true);
    options.operation = Operation::Observe(bid());
    let mut host = FakeHost::new();
    assert!(execute(&options, &mut host, |_| Ok(())).is_err());
    assert!(!host.persisted && !host.opened && host.posts == 0);
    host.persisted = true;
    host.profile.mandate.valid_until = 1;
    host.profile.admission.valid_until = 1;
    assert!(execute(&options, &mut host, |_| Ok(())).unwrap() == Stop::UnverifiedPeerReport);
    assert!(host.posts == 0 && host.refreshes > 0);
}

#[test]
fn public_output_retains_io_cause_without_raw_error_body() {
    struct RefusingWriter;
    impl Write for RefusingWriter {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            Err(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "PUBLIC INVALID RAW ERROR BODY",
            ))
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let error = write_public(&mut RefusingWriter, &Stop::CheckOnly).unwrap_err();
    assert!(error.contains(&format!("{:?}", std::io::ErrorKind::BrokenPipe)));
    assert!(!error.contains("PUBLIC INVALID RAW ERROR BODY"));
}

fn maker_options(executing: bool) -> Options {
    let mut args = arguments();
    args.truncate(8);
    args.push("make".into());
    if executing {
        args.push("--execute".into());
    }
    match parse(args).unwrap() {
        Parsed::Options(value) => value,
        _ => panic!("not options"),
    }
}

fn maker_decision() -> maker::Decision {
    serde_json::from_value(json!({"operation":"accept","case_id":hex::encode([1u8;32]),"review_id":hex::encode([9u8;32]),"offer_id":offer().to_hex(),"bid_id":bid().to_hex()})).unwrap()
}

struct MakerHost {
    inner: FakeHost,
    publication: usize,
    inputs: usize,
    accepts: usize,
    input: Option<Result<maker::Decision>>,
    fail_publish: bool,
    fail_accept: bool,
    bad_publication: bool,
    bad_acceptance: bool,
    expire_after_input: bool,
    deadline_after_input: bool,
    input_reader: Option<maker::StdinDecision>,
}
impl MakerHost {
    fn new() -> Self {
        let mut inner = FakeHost::new();
        inner.profile.mandate.side = LocalSide::Maker;
        Self {
            inner,
            publication: 0,
            inputs: 0,
            accepts: 0,
            input: Some(Ok(maker_decision())),
            fail_publish: false,
            fail_accept: false,
            bad_publication: false,
            bad_acceptance: false,
            expire_after_input: false,
            deadline_after_input: false,
            input_reader: None,
        }
    }
}
impl Host for MakerHost {
    fn inspect(&mut self, options: &Options) -> Result<Review> {
        self.inner.inspect(options)
    }
    fn open(&mut self, options: &Options) -> Result<Review> {
        self.inner.open(options)
    }
    fn take(&mut self, _: &Binding, _: MessageId) -> Result<Review> {
        panic!("Maker cannot take")
    }
    fn publish(&mut self, _: &Binding) -> Result<Review> {
        assert!(self.inner.opened);
        self.publication += 1;
        if self.fail_publish {
            self.inner.uncertain = true;
            return Err("synthetic uncertain publication".into());
        }
        let mut view = self.inner.view("authoring", false, "unknown");
        if !self.bad_publication {
            view.offer_id = Some(offer().to_hex());
        }
        Ok(view)
    }
    fn acceptance(&mut self) -> Result<Option<maker::Decision>> {
        self.inputs += 1;
        if let Some(input) = &self.input_reader {
            return input.poll();
        }
        if self.expire_after_input {
            self.inner.profile.mandate.valid_until = 100;
        }
        if self.deadline_after_input {
            self.inner.elapsed = Duration::from_secs(WATCH_MAX);
        }
        self.input.take().transpose()
    }
    fn accept(&mut self, _: &Binding, id: MessageId) -> Result<Review> {
        assert_eq!(id, bid());
        self.accepts += 1;
        if self.fail_accept {
            self.inner.uncertain = true;
            return Err("synthetic uncertain acceptance".into());
        }
        let mut view = self.inner.view("authoring", true, "pending");
        if self.bad_acceptance {
            view.offer_id = Some(
                MessageId::from_hex(&hex::encode([7u8; 28]))
                    .unwrap()
                    .to_hex(),
            );
        }
        Ok(view)
    }
    fn refresh(&mut self, binding: &Binding, id: MessageId) -> Result<Review> {
        self.inner.refresh(binding, id)
    }
    fn elapsed(&self) -> Duration {
        self.inner.elapsed()
    }
    fn sleep(&mut self, duration: Duration) {
        self.inner.sleep(duration);
    }
}

#[test]
fn maker_default_check_has_no_publication_input_or_native_effects() {
    let mut host = MakerHost::new();
    assert!(execute(&maker_options(false), &mut host, |_| Ok(())).unwrap() == Stop::CheckOnly);
    assert!(!host.inner.opened && host.publication == 0 && host.inputs == 0 && host.accepts == 0);
}

#[test]
fn maker_requires_fresh_role_and_cannot_adopt_retained_authoring() {
    for alter in 0..4 {
        let mut host = MakerHost::new();
        match alter {
            0 => host.inner.profile.mandate.side = LocalSide::Taker,
            1 => host.inner.persisted = true,
            2 => host.inner.uncertain = true,
            _ => host.inner.profile.admission.valid_until = 100,
        }
        assert!(execute(&maker_options(true), &mut host, |_| Ok(())).is_err());
        assert!(host.publication == 0 && host.inputs == 0 && host.accepts == 0);
    }
}

#[test]
fn maker_publishes_then_accepts_one_exact_separate_decision_and_watches_same_session() {
    let mut host = MakerHost::new();
    let mut observed = vec![];
    assert!(
        execute(&maker_options(true), &mut host, |r| {
            observed.push((r.offer_id.clone(), r.bid_id.clone()));
            Ok(())
        })
        .unwrap()
            == Stop::UnverifiedPeerReport
    );
    assert!(
        host.publication == 1 && host.inputs == 1 && host.accepts == 1 && host.inner.refreshes > 0
    );
    assert!(observed
        .iter()
        .any(|(offer, bid)| offer.is_some() && bid.is_none()));
    assert!(observed
        .iter()
        .any(|(offer, bid)| offer.is_some() && bid.is_some()));
}

#[test]
fn maker_missing_or_uncertain_publication_never_reads_acceptance_or_retries() {
    for missing in [false, true] {
        let mut host = MakerHost::new();
        host.fail_publish = !missing;
        host.bad_publication = missing;
        assert!(execute(&maker_options(true), &mut host, |_| Ok(())).is_err());
        assert!(host.publication == 1 && host.inputs == 0 && host.accepts == 0);
        host.fail_publish = false;
        host.bad_publication = false;
        assert!(execute(&maker_options(true), &mut host, |_| Ok(())).is_err());
        assert!(host.publication == 1 && host.accepts == 0);
    }
}

#[test]
fn maker_separate_decision_must_match_case_review_offer_and_canonical_bid() {
    for field in ["case_id", "review_id", "offer_id", "bid_id"] {
        let mut value=serde_json::to_value(json!({"operation":"accept","case_id":hex::encode([1u8;32]),"review_id":hex::encode([9u8;32]),"offer_id":offer().to_hex(),"bid_id":bid().to_hex()})).unwrap();
        value[field] = json!(if field == "bid_id" {
            "0".repeat(56)
        } else if field == "offer_id" {
            "7".repeat(56)
        } else {
            "7".repeat(64)
        });
        let mut host = MakerHost::new();
        host.input = Some(Ok(serde_json::from_value(value).unwrap()));
        assert!(execute(&maker_options(true), &mut host, |_| Ok(())).is_err());
        assert!(host.publication == 1 && host.accepts == 0 && host.inner.refreshes == 0);
    }
}

#[test]
fn maker_wait_is_bounded_and_input_cannot_cross_watch_or_mandate_expiry() {
    let mut host = MakerHost::new();
    host.input = None;
    let mut options = maker_options(true);
    options.watch = Duration::from_millis(250);
    assert!(execute(&options, &mut host, |_| Ok(())).unwrap() == Stop::WatchDeadline);
    assert!(host.publication == 1 && host.accepts == 0 && host.inner.elapsed == options.watch);
    let mut host = MakerHost::new();
    host.deadline_after_input = true;
    assert!(execute(&options, &mut host, |_| Ok(())).unwrap() == Stop::WatchDeadline);
    assert!(host.accepts == 0);
    let mut host = MakerHost::new();
    host.expire_after_input = true;
    assert!(execute(&maker_options(true), &mut host, |_| Ok(())).is_err());
    assert!(host.accepts == 0);
}

#[test]
fn maker_input_or_output_failure_stops_before_acceptance() {
    let mut host = MakerHost::new();
    host.input = Some(Err("synthetic closed or malformed public input".into()));
    assert!(execute(&maker_options(true), &mut host, |_| Ok(())).is_err());
    assert!(host.publication == 1 && host.accepts == 0);
    let mut host = MakerHost::new();
    assert!(execute(&maker_options(true), &mut host, |r| {
        if r.offer_id.is_some() {
            Err("synthetic output failure".into())
        } else {
            Ok(())
        }
    })
    .is_err());
    assert!(host.publication == 1 && host.inputs == 0 && host.accepts == 0);
}

#[test]
fn maker_uncertain_or_mismatched_acceptance_never_replays_or_observes_success() {
    for bad in [false, true] {
        let mut host = MakerHost::new();
        host.bad_acceptance = bad;
        host.fail_accept = !bad;
        assert!(execute(&maker_options(true), &mut host, |_| Ok(())).is_err());
        assert!(host.publication == 1 && host.accepts == 1 && host.inner.refreshes == 0);
        host.bad_acceptance = false;
        host.fail_accept = false;
        assert!(execute(&maker_options(true), &mut host, |_| Ok(())).is_err());
        assert!(host.publication == 1 && host.accepts == 1);
    }
}

#[test]
fn maker_identifiers_are_only_accepted_in_the_separate_decision() {
    for extra in [
        vec!["--offer-id", "public"],
        vec!["--bid-id", "public"],
        vec!["make"],
        vec!["take"],
        vec!["--profile", "/public"],
    ] {
        let mut args = arguments();
        args.truncate(8);
        args.push("make".into());
        args.extend(extra.into_iter().map(OsString::from));
        assert!(parse(args).is_err());
    }
}

#[test]
fn blocked_real_decision_worker_cannot_delay_the_main_watch() {
    let (release, wait) = std::sync::mpsc::sync_channel::<()>(1);
    let mut host = MakerHost::new();
    host.input_reader = Some(
        maker::StdinDecision::spawn(move || {
            let _ = wait.recv();
            Ok(maker_decision())
        })
        .unwrap(),
    );
    let mut options = maker_options(true);
    options.watch = Duration::from_millis(250);
    assert!(execute(&options, &mut host, |_| Ok(())).unwrap() == Stop::WatchDeadline);
    assert!(host.accepts == 0 && host.inner.elapsed == options.watch);
    drop(host);
    let _ = release.send(());
}

#[test]
fn output_failure_after_acceptance_never_refreshes_or_reopens_authoring() {
    let mut host = MakerHost::new();
    assert!(execute(&maker_options(true), &mut host, |view| {
        if view.bid_id.is_some() {
            Err("synthetic accepted output failure".into())
        } else {
            Ok(())
        }
    })
    .is_err());
    assert!(host.publication == 1 && host.accepts == 1 && host.inner.refreshes == 0);
    assert!(execute(&maker_options(true), &mut host, |_| Ok(())).is_err());
    assert!(host.publication == 1 && host.accepts == 1);
}
