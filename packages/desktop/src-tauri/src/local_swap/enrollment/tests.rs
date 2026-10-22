use super::*;
use rand_core::{OsRng, RngCore};
use serde_json::{json, Value};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::Path,
};

const TIME: u64 = 1_800_000_000;
// Invalid public wallet/address markers and synthetic receipts only. No real
// review, credential, private wallet, Keychain or engine is used by this suite.
fn manifest_value() -> Value {
    let digest = hex::encode([4u8; 32]);
    let wallet = |name, balance| {
        json!({"walletId":name,"depositAddress":"PUBLIC-INVALID-DEPOSIT","returnAddress":"PUBLIC-INVALID-RETURN",
        "observedAtoms":balance,"network":"mainnet","blockHeight":1,"blockHash":digest,"observedAt":TIME,"custodyFundingReceiptSha256":digest})
    };
    json!({"schema":1,"profile":{
        "schema":1,"applicationIdentifier":crate::application::compiled_config().identifier,"reviewId":"","walletFingerprint":"public-wallet-fingerprint",
        "mandate":{"case_id":([1;32]),"backend_base_url":"https://example.invalid","backend_identity_digest":([2;32]),
            "direction":"LtcForWow","side":"Maker","ltc_atoms":100001,"wow_atoms":2000000000000u64,
            "peer_messaging_address":"PUBLICPEERADDRESSINVALID000000001","valid_until":TIME+3600,
            "offer_ttl_secs":600,"lock_secs":7200,"max_ltc_fee_rate":1000,"max_wow_fee_rate":2000},
        "admission":{"instance_id":([3;32]),"evidence_digest":([0;32]),"case_id":([1;32]),"endpoint":"127.0.0.1:1",
            "source_commit":basicswap_desktop_engine::REFERENCE_COMMIT,"version":"0.19.0","network":"mainnet","protocol_version":7,
            "local_messaging_address":"PUBLICLOCALADDRESSINVALID0000001","dedicated_wallets":true,"exclusive_case":true,"valid_until":TIME+3600},
        "exposure":{"ltc":"200000","wow":"3000000000000"},
        "process":{"pid":123,"uid":uid(),"startedSeconds":1,"startedMicros":2,"executable":"/public-invalid-engine","executableSha256":digest},
        "reviewed":{"fundedReadinessReviewed":true,"boundedDedicatedWalletFunding":true,"recoveryBackupsVerified":true,
            "continuousEngineSupervision":true,"exactProcessSourceAndListener":true,"peerNetworkAndProtocol":true}},
        "evidence":{"reviewer":"public-reviewer","reviewedAt":TIME,"reviewReceiptSha256":digest,"sourceEnvironmentReceiptSha256":digest,
            "peerNetworkProtocolReceiptSha256":digest,
            "budget":{"approvedBy":"public-budget-owner","approvedAt":TIME,"caseAllocationReceiptSha256":digest,"ltcFeeAtoms":"1000","wowFeeAtoms":"2000"},
            "ltcWallet":wallet("public-ltc-wallet","150000"),"wowWallet":wallet("public-wow-wallet","0"),
            "ltcConnection":{"mode":"Electrum","endpoint":"ssl://example.invalid:50002","sourceIdentitySha256":digest,"configurationReceiptSha256":digest},
            "wowConnection":{"mode":"RemoteDaemon","endpoint":"https://example.invalid:34568","sourceIdentitySha256":digest,"configurationReceiptSha256":digest},
            "binaries":[
                {"role":"ParticlDaemon","path":"/public-invalid-particl","sha256":digest,"version":"public-version","releaseOrBuildReceiptSha256":digest},
                {"role":"WowWalletRpc","path":"/public-invalid-wow-rpc","sha256":digest,"version":"public-version","releaseOrBuildReceiptSha256":digest}],
            "recovery":{"storageReference":"public-backup-reference","backupReceiptSha256":digest,"restoreReceiptSha256":digest,"verifiedAt":TIME},
            "supervision":{"operator":"public-supervisor","coverageUntil":TIME+20000,"untilResolved":true,"exclusiveCaseReceiptSha256":digest,"recoveryRunbookSha256":digest}}})
}
fn manifest() -> Manifest {
    serde_json::from_value(manifest_value()).unwrap()
}
fn prepared() -> Prepared {
    prepare(manifest(), TIME, true).unwrap()
}

#[derive(Default)]
struct FakePlatform {
    public_checks: usize,
    credentials: usize,
    keys: usize,
}
impl Platform for FakePlatform {
    fn check_public(&mut self, _: &Prepared) -> Result<()> {
        self.public_checks += 1;
        Ok(())
    }
    fn credential(&mut self, _: i32) -> Result<Zeroizing<Vec<u8>>> {
        self.credentials += 1;
        Ok(Zeroizing::new(b"PUBLIC INVALID AUTH MARKER".to_vec()))
    }
    fn journal_key(&mut self) -> Result<Zeroizing<[u8; 32]>> {
        self.keys += 1;
        let mut key = Zeroizing::new([0; 32]);
        OsRng.fill_bytes(&mut key[..]);
        Ok(key)
    }
}
#[derive(Default)]
struct FakeKeychain {
    account: Option<String>,
    blob: Option<Zeroizing<Vec<u8>>>,
    reads: usize,
    adds: usize,
    fail_after_commit: bool,
    hide_read: bool,
    alter_read: bool,
}
impl Keychain for FakeKeychain {
    fn get(&mut self, account: &str) -> Result<Option<Zeroizing<Vec<u8>>>> {
        self.reads += 1;
        if self.hide_read {
            return Err("synthetic Keychain read uncertainty".into());
        }
        if self.account.as_deref() == Some(account) {
            let mut blob = self.blob.clone();
            if self.alter_read {
                blob.as_mut().unwrap()[SEAL_MAGIC.len() + 96] ^= 1;
            }
            Ok(blob)
        } else {
            Ok(None)
        }
    }
    fn add(&mut self, account: &str, blob: &[u8]) -> Result<()> {
        self.adds += 1;
        if self.blob.is_some() {
            return Err("synthetic duplicate entry".into());
        }
        self.account = Some(account.to_owned());
        self.blob = Some(Zeroizing::new(blob.to_vec()));
        if self.fail_after_commit {
            Err("synthetic interrupted commit".into())
        } else {
            Ok(())
        }
    }
}
struct FailAt(Phase);
impl store::Fault for FailAt {
    fn after(&mut self, phase: Phase) -> Result<()> {
        if phase == self.0 {
            Err("synthetic filesystem interruption".into())
        } else {
            Ok(())
        }
    }
}
fn temporary() -> (tempfile::TempDir, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let app = fs::canonicalize(temp.path()).unwrap().join("app");
    (temp, app)
}
fn root(app: &Path) -> PathBuf {
    app.join("local-swap-engine")
}
fn reopen(app: &Path) -> Store {
    Store::open(app, Box::new(NoFault)).unwrap()
}
fn resume(
    p: &Prepared,
    app: &Path,
    k: &mut FakeKeychain,
    platform: &mut FakePlatform,
) -> Result<()> {
    enroll(p, &mut reopen(app), k, platform, true, None, TIME + DAY * 2)
}

#[test]
fn default_check_has_no_custody_or_mutation_side_effects() {
    let options = parse(vec!["--manifest".into(), "/public-only.json".into()]).unwrap();
    assert!(!options.apply && !options.resume && options.fd.is_none());
    let mut platform = FakePlatform::default();
    let mut keychain = FakeKeychain::default();
    execute(
        options,
        manifest(),
        &mut platform,
        &mut keychain,
        || Ok(TIME),
        || panic!("check must not resolve custody paths"),
    )
    .unwrap();
    assert!(platform.public_checks > 0 && platform.credentials == 0 && platform.keys == 0);
    assert!(keychain.reads == 0 && keychain.adds == 0);
}

#[test]
fn cli_requires_exact_apply_review_and_disjoint_resume_input() {
    for args in [
        vec!["--apply"],
        vec!["--manifest", "/public.json", "--credential-fd", "3"],
        vec![
            "--manifest",
            "/public.json",
            "--apply",
            "--expect-review",
            "invalid",
            "--credential-fd",
            "3",
        ],
        vec![
            "--manifest",
            "/public.json",
            "--apply",
            "--resume",
            "--credential-fd",
            "3",
        ],
        vec!["--manifest", "/public.json", "--password", "PUBLIC-MARKER"],
        vec!["--manifest", "/public.json", "--apply", "--check"],
    ] {
        assert!(parse(args.into_iter().map(Into::into).collect()).is_err());
    }
    let review = prepared().profile.review_id;
    let args = vec![
        "--manifest".into(),
        "/public.json".into(),
        "--apply".into(),
        "--resume".into(),
        "--expect-review".into(),
        review.into(),
    ];
    let options = parse(args).unwrap();
    assert!(options.resume && options.fd.is_none());
    let mut platform = FakePlatform::default();
    let mut k = FakeKeychain::default();
    let wrong = Options {
        manifest: Some("/public".into()),
        apply: true,
        expected: Some(hex::encode([8; 32])),
        fd: Some(3),
        ..Options::default()
    };
    assert!(execute(
        wrong,
        manifest(),
        &mut platform,
        &mut k,
        || Ok(TIME),
        || panic!("mismatch must not access custody")
    )
    .is_err());
    assert!(platform.public_checks == 0 && k.adds == 0 && k.reads == 0);
}

#[test]
fn another_application_cannot_reuse_the_review_or_reach_custody() {
    let original = prepared();
    assert!(
        serde_json::from_slice::<Value>(&original.bytes).unwrap()["applicationIdentifier"]
            == crate::application::compiled_config().identifier
    );
    let mut wrong = manifest_value();
    wrong["profile"]["applicationIdentifier"] = json!("other.public.application");
    let wrong: Manifest = serde_json::from_value(wrong).unwrap();
    assert!(review_digest(&wrong).unwrap() != review_digest(&manifest()).unwrap());
    let mut platform = FakePlatform::default();
    let mut keychain = FakeKeychain::default();
    assert!(execute(
        Options {
            apply: true,
            expected: Some(original.profile.review_id),
            fd: Some(3),
            ..Default::default()
        },
        wrong,
        &mut platform,
        &mut keychain,
        || Ok(TIME),
        || panic!("another application reached custody storage"),
    )
    .is_err());
    assert!(platform.public_checks == 0 && platform.credentials == 0 && platform.keys == 0);
    assert!(keychain.reads == 0 && keychain.adds == 0);
    let mut missing = manifest_value();
    missing["profile"]
        .as_object_mut()
        .unwrap()
        .remove("applicationIdentifier");
    assert!(serde_json::from_value::<Manifest>(missing).is_err());
}

#[test]
fn review_digest_has_no_self_reference_and_binds_terms_and_evidence() {
    let p = prepared();
    let mut value = manifest_value();
    let roundtrip: Manifest =
        serde_json::from_str(&serde_json::to_string_pretty(&value).unwrap()).unwrap();
    assert!(prepare(roundtrip, TIME, true).unwrap().hash == p.hash);
    for pointer in [
        "/profile/mandate/ltc_atoms",
        "/profile/process/startedSeconds",
        "/evidence/reviewer",
        "/evidence/recovery/restoreReceiptSha256",
    ] {
        value = manifest_value();
        let field = value.pointer_mut(pointer).unwrap();
        *field = match field {
            Value::Number(n) => json!(n.as_u64().unwrap() + 1),
            Value::String(s) => json!(if s.len() == 64 {
                hex::encode([7; 32])
            } else {
                format!("{s}-changed")
            }),
            _ => unreachable!(),
        };
        let changed = prepare(serde_json::from_value(value).unwrap(), TIME, true).unwrap();
        assert!(changed.profile.review_id != p.profile.review_id && changed.hash != p.hash);
    }
    for pointer in ["/profile/reviewId", "/profile/admission/evidence_digest"] {
        value = manifest_value();
        *value.pointer_mut(pointer).unwrap() = if pointer.ends_with("reviewId") {
            json!(p.profile.review_id)
        } else {
            json!(([9; 32]))
        };
        assert!(prepare(serde_json::from_value(value).unwrap(), TIME, true).is_err());
    }
    let mut a = Vec::new();
    let mut b = Vec::new();
    canonical(&json!({"z":1,"a":{"y":2,"b":3}}), &mut a).unwrap();
    canonical(
        &serde_json::from_str("{\"a\":{\"b\":3,\"y\":2},\"z\":1}").unwrap(),
        &mut b,
    )
    .unwrap();
    assert!(a == b);
}

#[test]
fn missing_unknown_overbudget_and_expired_facts_refuse() {
    for (pointer, bad) in [
        ("/evidence/ltcWallet/observedAtoms", json!("")),
        ("/evidence/ltcWallet/observedAtoms", json!("200001")),
        ("/evidence/wowWallet/network", json!("testnet")),
        ("/evidence/budget/ltcFeeAtoms", json!("100001")),
        ("/evidence/recovery/restoreReceiptSha256", json!("")),
        ("/evidence/supervision/untilResolved", json!(false)),
        ("/evidence/supervision/coverageUntil", json!(TIME)),
        ("/evidence/reviewedAt", json!(TIME + 1)),
        ("/profile/reviewed/fundedReadinessReviewed", json!(false)),
    ] {
        let mut value = manifest_value();
        *value.pointer_mut(pointer).unwrap() = bad;
        assert!(prepare(serde_json::from_value(value).unwrap(), TIME, true).is_err());
    }
    let mut value = manifest_value();
    value["evidence"].as_object_mut().unwrap().remove("budget");
    assert!(serde_json::from_value::<Manifest>(value).is_err());
    let mut value = manifest_value();
    value["profile"]["credential"] = json!("PUBLIC INVALID AUTH MARKER");
    assert!(serde_json::from_value::<Manifest>(value).is_err());
    assert!(prepare(manifest(), TIME + DAY * 2, true).is_err());
    assert!(prepare(manifest(), TIME + DAY * 2, false).is_ok()); // no expiry extension on resume
}

#[test]
fn happy_path_publishes_host_compatible_exact_private_profile() {
    let (_temp, app) = temporary();
    let p = prepared();
    let mut k = FakeKeychain::default();
    let mut platform = FakePlatform::default();
    enroll(
        &p,
        &mut reopen(&app),
        &mut k,
        &mut platform,
        false,
        Some(3),
        TIME,
    )
    .unwrap();
    let (profile, hash, _) = read_profile(&app).unwrap();
    assert!(hash == p.hash && profile.review_id == p.profile.review_id);
    let secrets = parse_seal(k.blob.clone().unwrap(), hash, &profile).unwrap();
    assert!(
        secrets.password.as_slice() == b"PUBLIC INVALID AUTH MARKER"
            && *secrets.journal_key != [0; 32]
    );
    assert!(fs::read(root(&app).join("active-case.json")).unwrap() == p.bytes);
    for name in [
        "enrollment-intent.json",
        "active-case.json",
        "enrollment-receipt.json",
    ] {
        assert!(
            fs::metadata(root(&app).join(name))
                .unwrap()
                .permissions()
                .mode()
                & 0o777
                == 0o600
        );
    }
    let before = k.blob.clone().unwrap();
    let original_intent = fs::read(root(&app).join("enrollment-intent.json")).unwrap();
    resume(&p, &app, &mut k, &mut platform).unwrap();
    assert!(
        k.adds == 1
            && platform.keys == 1
            && platform.credentials == 1
            && k.blob.as_ref().unwrap().as_slice() == before.as_slice()
    );
    assert!(fs::read(root(&app).join("enrollment-intent.json")).unwrap() == original_intent);
    assert!(enroll(
        &p,
        &mut reopen(&app),
        &mut k,
        &mut platform,
        false,
        Some(3),
        TIME
    )
    .is_err());
}

#[test]
fn uncertain_keychain_commit_requires_same_intent_and_reuses_original_key() {
    let (_temp, app) = temporary();
    let p = prepared();
    let mut k = FakeKeychain {
        fail_after_commit: true,
        ..FakeKeychain::default()
    };
    let mut platform = FakePlatform::default();
    assert!(enroll(
        &p,
        &mut reopen(&app),
        &mut k,
        &mut platform,
        false,
        Some(3),
        TIME
    )
    .is_err());
    assert!(!root(&app).join("active-case.json").exists());
    let committed = k.blob.clone().unwrap();
    assert!(enroll(
        &p,
        &mut reopen(&app),
        &mut k,
        &mut platform,
        false,
        Some(3),
        TIME
    )
    .is_err());
    let mut other = manifest_value();
    other["evidence"]["reviewer"] = json!("different-public-reviewer");
    let other = prepare(serde_json::from_value(other).unwrap(), TIME, true).unwrap();
    assert!(resume(&other, &app, &mut k, &mut platform).is_err());
    assert!(k.reads == 0);
    resume(&p, &app, &mut k, &mut platform).unwrap();
    assert!(
        k.adds == 1
            && platform.keys == 1
            && platform.credentials == 1
            && k.blob.as_ref().unwrap().as_slice() == committed.as_slice()
    );
}

#[test]
fn filesystem_interruptions_preserve_intent_and_never_rekey() {
    for phase in [
        Phase::IntentWritten,
        Phase::IntentDurable,
        Phase::SealAdded,
        Phase::ProfileStaged,
        Phase::ProfilePublished,
        Phase::DirectorySynced,
        Phase::ReceiptDurable,
    ] {
        let (_temp, app) = temporary();
        let p = prepared();
        let mut k = FakeKeychain::default();
        let mut platform = FakePlatform::default();
        let mut store = Store::open(&app, Box::new(FailAt(phase))).unwrap();
        assert!(enroll(&p, &mut store, &mut k, &mut platform, false, Some(3), TIME).is_err());
        drop(store);
        let had_seal = k.blob.is_some();
        let adds = k.adds;
        let keys = platform.keys;
        let credentials = platform.credentials;
        let result = resume(&p, &app, &mut k, &mut platform);
        assert!(result.is_ok() == had_seal);
        assert!(k.adds == adds && platform.keys == keys && platform.credentials == credentials);
        if !had_seal {
            assert!(!root(&app).join("active-case.json").exists());
        }
    }
}

#[test]
fn unreadable_or_mismatched_seal_never_publishes_profile() {
    let (_temp, app) = temporary();
    let p = prepared();
    let mut k = FakeKeychain {
        hide_read: true,
        ..FakeKeychain::default()
    };
    let mut platform = FakePlatform::default();
    assert!(enroll(
        &p,
        &mut reopen(&app),
        &mut k,
        &mut platform,
        false,
        Some(3),
        TIME
    )
    .is_err());
    assert!(!root(&app).join("active-case.json").exists());
    k.hide_read = false;
    k.blob.as_mut().unwrap()[SEAL_MAGIC.len()] ^= 1;
    assert!(resume(&p, &app, &mut k, &mut platform).is_err());
    assert!(!root(&app).join("active-case.json").exists() && k.adds == 1 && platform.keys == 1);
}

#[test]
fn store_refuses_symlinks_hardlinks_lock_conflicts_and_partial_records() {
    let (_temp, app) = temporary();
    let p = prepared();
    let mut k = FakeKeychain::default();
    let mut platform = FakePlatform::default();
    let store = reopen(&app);
    assert!(Store::open(&app, Box::new(NoFault)).is_err());
    drop(store);
    let mut fault = Store::open(&app, Box::new(FailAt(Phase::IntentDurable))).unwrap();
    assert!(enroll(&p, &mut fault, &mut k, &mut platform, false, Some(3), TIME).is_err());
    drop(fault);
    let intent = root(&app).join("enrollment-intent.json");
    let bytes = fs::read(&intent).unwrap();
    fs::write(&intent, b"{").unwrap();
    assert!(resume(&p, &app, &mut k, &mut platform).is_err());
    assert!(k.reads == 0 && platform.keys == 0);
    fs::write(&intent, &bytes).unwrap();
    fs::hard_link(&intent, root(&app).join("alias")).unwrap();
    assert!(resume(&p, &app, &mut k, &mut platform).is_err());
    let (_temp2, app2) = temporary();
    fs::create_dir(&app2).unwrap();
    symlink(root(&app), app2.join("local-swap-engine")).unwrap();
    assert!(Store::open(&app2, Box::new(NoFault)).is_err());
}

#[test]
fn giving_wallet_must_cover_source_amount_and_fee_in_both_directions() {
    for balance in ["0", "99999", "100000", "100999"] {
        let mut value = manifest_value();
        value["evidence"]["ltcWallet"]["observedAtoms"] = json!(balance);
        assert!(prepare(serde_json::from_value(value).unwrap(), TIME, true).is_err());
    }
    let mut value = manifest_value();
    value["evidence"]["ltcWallet"]["observedAtoms"] = json!("101001");
    assert!(prepare(serde_json::from_value(value).unwrap(), TIME, true).is_ok());
    for balance in ["0", "2000000000000", "2000000001999", "2000000002000"] {
        let mut value = manifest_value();
        value["profile"]["mandate"]["direction"] = json!("WowForLtc");
        value["evidence"]["ltcWallet"]["observedAtoms"] = json!("0");
        value["evidence"]["wowWallet"]["observedAtoms"] = json!(balance);
        assert!(
            prepare(serde_json::from_value(value).unwrap(), TIME, true).is_ok()
                == (balance == "2000000002000")
        );
    }
}

#[test]
fn connection_modes_require_actual_local_roles_and_public_endpoints() {
    assert!(prepare(manifest(), TIME, true).is_ok()); // Electrum, remote WOW, local PART and WOW RPC.
    for field in ["ltcConnection", "wowConnection"] {
        let mut value = manifest_value();
        value["evidence"][field]["mode"] = json!("LocalDaemon");
        value["evidence"][field]["endpoint"] = json!("http://127.0.0.1:12345");
        assert!(prepare(serde_json::from_value(value.clone()).unwrap(), TIME, true).is_err());
        let mut binary = value["evidence"]["binaries"][0].clone();
        binary["role"] = json!(if field == "ltcConnection" {
            "LtcDaemon"
        } else {
            "WowDaemon"
        });
        value["evidence"]["binaries"]
            .as_array_mut()
            .unwrap()
            .push(binary);
        assert!(prepare(serde_json::from_value(value).unwrap(), TIME, true).is_ok());
    }
    for endpoint in [
        "https://PUBLIC_INVALID@example.invalid",
        "https://example.invalid?auth=PUBLIC_INVALID",
        "https://example.invalid/rpc",
    ] {
        let mut value = manifest_value();
        value["evidence"]["wowConnection"]["endpoint"] = json!(endpoint);
        assert!(prepare(serde_json::from_value(value).unwrap(), TIME, true).is_err());
    }
    let mut value = manifest_value();
    value["evidence"]["binaries"]
        .as_array_mut()
        .unwrap()
        .retain(|b| b["role"] != "ParticlDaemon");
    assert!(prepare(serde_json::from_value(value).unwrap(), TIME, true).is_err());
}

#[test]
fn expiry_during_public_preflight_refuses_before_custody() {
    let p = prepared();
    let mut platform = FakePlatform::default();
    let mut k = FakeKeychain::default();
    let options = Options {
        apply: true,
        expected: Some(p.profile.review_id),
        fd: Some(3),
        ..Options::default()
    };
    let mut times = [TIME, TIME + 3600].into_iter();
    assert!(execute(
        options,
        manifest(),
        &mut platform,
        &mut k,
        || Ok(times.next().unwrap()),
        || panic!("expired preflight cannot resolve custody")
    )
    .is_err());
    assert!(platform.credentials == 0 && platform.keys == 0 && k.reads == 0 && k.adds == 0);
}

#[test]
fn changed_readback_duplicate_insert_and_replacement_refuse() {
    let (_temp, app) = temporary();
    let p = prepared();
    let mut k = FakeKeychain {
        alter_read: true,
        ..FakeKeychain::default()
    };
    let mut platform = FakePlatform::default();
    assert!(enroll(
        &p,
        &mut reopen(&app),
        &mut k,
        &mut platform,
        false,
        Some(3),
        TIME
    )
    .is_err());
    assert!(!root(&app).join("active-case.json").exists());
    k.alter_read = false;
    resume(&p, &app, &mut k, &mut platform).unwrap();
    let committed = k.blob.clone().unwrap();
    let active = fs::read(root(&app).join("active-case.json")).unwrap();
    let mut other = manifest_value();
    other["profile"]["mandate"]["case_id"] = json!(([7; 32]));
    other["profile"]["admission"]["case_id"] = json!(([7; 32]));
    let other = prepare(serde_json::from_value(other).unwrap(), TIME, true).unwrap();
    assert!(enroll(
        &other,
        &mut reopen(&app),
        &mut k,
        &mut platform,
        false,
        Some(3),
        TIME
    )
    .is_err());
    assert!(fs::read(root(&app).join("active-case.json")).unwrap() == active);
    let (_temp2, app2) = temporary();
    assert!(enroll(
        &p,
        &mut reopen(&app2),
        &mut k,
        &mut platform,
        false,
        Some(3),
        TIME
    )
    .is_err());
    assert!(
        !root(&app2).join("active-case.json").exists()
            && k.blob.as_ref().unwrap().as_slice() == committed.as_slice()
    );
}

#[test]
fn changed_stage_and_broadened_modes_refuse_without_overwrite() {
    let (_temp, app) = temporary();
    let p = prepared();
    let mut k = FakeKeychain::default();
    let mut platform = FakePlatform::default();
    let mut store = Store::open(&app, Box::new(FailAt(Phase::ProfileStaged))).unwrap();
    assert!(enroll(&p, &mut store, &mut k, &mut platform, false, Some(3), TIME).is_err());
    drop(store);
    let stage = root(&app).join("enrollment-profile.pending");
    fs::write(&stage, b"PUBLIC PARTIAL FILE").unwrap();
    assert!(resume(&p, &app, &mut k, &mut platform).is_err());
    assert!(
        fs::read(&stage).unwrap() == b"PUBLIC PARTIAL FILE"
            && !root(&app).join("active-case.json").exists()
    );
    fs::set_permissions(
        root(&app).join("enrollment-intent.json"),
        fs::Permissions::from_mode(0o644),
    )
    .unwrap();
    let reads = k.reads;
    assert!(resume(&p, &app, &mut k, &mut platform).is_err());
    assert!(k.reads == reads);
}

#[test]
fn legacy_omission_preserves_review_preimage_and_selected_rates_bind_fresh_profiles() {
    // This literal fixture predates selected rates. Compare its canonical
    // review preimage directly, independently of the new Mandate serializer.
    let mut legacy_value = manifest_value();
    legacy_value["profile"]
        .as_object_mut()
        .unwrap()
        .remove("reviewId");
    legacy_value["profile"]["admission"]
        .as_object_mut()
        .unwrap()
        .remove("evidence_digest");
    let mut legacy_bytes = Vec::new();
    canonical(&legacy_value, &mut legacy_bytes).unwrap();
    let mut expected = Sha256::new();
    expected.update(REVIEW_DOMAIN);
    expected.update(&legacy_bytes);
    assert_eq!(
        review_digest(&manifest()).unwrap(),
        <[u8; 32]>::from(expected.finalize())
    );
    let old = prepared();
    assert!(!serde_json::to_value(&old.profile).unwrap()["mandate"]
        .as_object()
        .unwrap()
        .contains_key("selected_fee_rates"));
    let roundtrip: Profile = serde_json::from_slice(&old.bytes).unwrap();
    assert_eq!(serde_json::to_vec(&roundtrip).unwrap(), old.bytes);
    assert_eq!(<[u8; 32]>::from(Sha256::digest(&old.bytes)), old.hash);

    let mut selected = manifest_value();
    selected["profile"]["mandate"]["selected_fee_rates"] = json!({"ltc":500,"wow":1000});
    let first = prepare(
        serde_json::from_value(selected.clone()).unwrap(),
        TIME,
        true,
    )
    .unwrap();
    assert_ne!(first.profile.review_id, old.profile.review_id);
    assert_ne!(first.hash, old.hash);
    assert_ne!(
        first.profile.keychain_account(),
        old.profile.keychain_account()
    );
    for asset in ["ltc", "wow"] {
        let mut changed = selected.clone();
        let rate = changed["profile"]["mandate"]["selected_fee_rates"][asset]
            .as_u64()
            .unwrap();
        changed["profile"]["mandate"]["selected_fee_rates"][asset] = json!(rate + 1);
        let next = prepare(serde_json::from_value(changed).unwrap(), TIME, true).unwrap();
        assert_ne!(next.profile.review_id, first.profile.review_id);
        assert_ne!(next.hash, first.hash);
    }
    for invalid in [
        json!({"ltc":0,"wow":1}),
        json!({"ltc":1,"wow":0}),
        json!({"ltc":1001,"wow":1}),
        json!({"ltc":1,"wow":2001}),
    ] {
        selected["profile"]["mandate"]["selected_fee_rates"] = invalid;
        assert!(prepare(
            serde_json::from_value(selected.clone()).unwrap(),
            TIME,
            true
        )
        .is_err());
    }
}

#[cfg(feature = "local-swap-engine")]
#[test]
fn public_review_discloses_only_sealed_selected_rates_and_preserves_legacy_absence() {
    let legacy = prepared();
    let view = super::super::native::public_review(
        &legacy.profile,
        "recovery_only",
        None,
        None,
        "unknown",
    );
    assert!(!serde_json::to_value(view)
        .unwrap()
        .as_object()
        .unwrap()
        .contains_key("selectedFeeRates"));
    let mut input = manifest_value();
    input["profile"]["mandate"]["selected_fee_rates"] = json!({"ltc":500,"wow":1000});
    let selected = prepare(serde_json::from_value(input).unwrap(), TIME, true).unwrap();
    let view = serde_json::to_value(super::super::native::public_review(
        &selected.profile,
        "authoring",
        None,
        None,
        "pending",
    ))
    .unwrap();
    assert_eq!(view["selectedFeeRates"], json!({"ltc":"500","wow":"1000"}));
    assert_eq!(view["feeRateLimits"], json!({"ltc":"1000","wow":"2000"}));
    assert_eq!(view["reviewId"], selected.profile.review_id);
}

#[test]
fn fresh_stock_bounds_refuse_before_platform_custody_or_storage() {
    for (asset, invalid) in [
        ("ltc_atoms", 100_000_u64),
        ("ltc_atoms", 1_000_000_000_000_000),
        ("wow_atoms", 100_000_000),
        ("wow_atoms", 1_000_000_000_000_000_000),
    ] {
        for direction in ["LtcForWow", "WowForLtc"] {
            for side in ["Maker", "Taker"] {
                for apply in [false, true] {
                    let mut value = manifest_value();
                    value["profile"]["mandate"][asset] = json!(invalid);
                    value["profile"]["mandate"]["direction"] = json!(direction);
                    value["profile"]["mandate"]["side"] = json!(side);
                    let mut platform = FakePlatform::default();
                    let mut keychain = FakeKeychain::default();
                    let result = execute(
                        Options {
                            apply,
                            fd: apply.then_some(3),
                            ..Options::default()
                        },
                        serde_json::from_value(value).unwrap(),
                        &mut platform,
                        &mut keychain,
                        || Ok(TIME),
                        || panic!("invalid amounts resolved custody paths"),
                    );
                    assert!(result.is_err());
                    assert_eq!(platform.public_checks, 0);
                    assert_eq!(platform.credentials, 0);
                    assert_eq!(platform.keys, 0);
                    assert_eq!(keychain.reads, 0);
                    assert_eq!(keychain.adds, 0);
                }
            }
        }
    }
}

#[test]
fn retained_legacy_below_stock_minimum_can_resume_without_new_secrets_or_rebinding() {
    let mut value = manifest_value();
    value["profile"]["mandate"]["ltc_atoms"] = json!(100_000);
    let input: Manifest = serde_json::from_value(value.clone()).unwrap();
    let p = prepare(input, TIME, false).unwrap();
    assert!(prepare(serde_json::from_value(value.clone()).unwrap(), TIME, true).is_err());
    assert!(p.profile.mandate.validate_stock_amounts().is_err());
    let (_temp, app) = temporary();
    let mut k = FakeKeychain::default();
    let mut platform = FakePlatform::default();
    // Model an old retained enrollment through the unchanged store/seal API.
    enroll(
        &p,
        &mut reopen(&app),
        &mut k,
        &mut platform,
        false,
        Some(3),
        TIME,
    )
    .unwrap();
    let paths = [
        "active-case.json",
        "enrollment-intent.json",
        "enrollment-receipt.json",
    ];
    let before: Vec<_> = paths
        .iter()
        .map(|name| fs::read(root(&app).join(name)).unwrap())
        .collect();
    let adds = k.adds;
    let credentials = platform.credentials;
    let keys = platform.keys;
    let resumed = execute(
        Options {
            apply: true,
            resume: true,
            expected: Some(p.profile.review_id.clone()),
            ..Options::default()
        },
        serde_json::from_value(value).unwrap(),
        &mut platform,
        &mut k,
        || Ok(TIME + DAY * 2),
        || Ok(app.clone()),
    )
    .unwrap();
    assert_eq!(resumed.hash, p.hash);
    assert_eq!(resumed.bytes, p.bytes);
    assert_eq!(k.adds, adds);
    assert_eq!(platform.credentials, credentials);
    assert_eq!(platform.keys, keys);
    for (name, bytes) in paths.iter().zip(before) {
        assert_eq!(fs::read(root(&app).join(name)).unwrap(), bytes);
    }
}
