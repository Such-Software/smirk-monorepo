use super::*;
use rand_core::{OsRng, RngCore};
use serde_json::json;
use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::os::unix::fs::{symlink, OpenOptionsExt, PermissionsExt};

// Public shape fixtures only. No entry is enrolled and no OS Keychain function,
// engine endpoint or private wallet material is accessed by these tests.
fn public_profile() -> serde_json::Value {
    json!({
        "schema":1,"applicationIdentifier":crate::application::compiled_config().identifier,"reviewId":hex::encode([9u8;32]),"walletFingerprint":"public-wallet-fingerprint",
        "mandate": {
            "case_id":([1;32]),"backend_base_url":"https://example.invalid","backend_identity_digest":([2;32]),
            "direction":"LtcForWow","side":"Maker","ltc_atoms":1000000,"wow_atoms":200000000000u64,
            "peer_messaging_address":"PUBLICPEERADDRESSINVALID000000001","valid_until":now().unwrap()+3600,
            "offer_ttl_secs":600,"lock_secs":7200,"max_ltc_fee_rate":1000,"max_wow_fee_rate":2000
        },
        "admission": {
            "instance_id":([3;32]),"evidence_digest":([9;32]),"case_id":([1;32]),"endpoint":"127.0.0.1:1",
            "source_commit":basicswap_desktop_engine::REFERENCE_COMMIT,"version":"0.19.0","network":"mainnet",
            "protocol_version":7,"local_messaging_address":"PUBLICLOCALADDRESSINVALID0000001",
            "dedicated_wallets":true,"exclusive_case":true,"valid_until":now().unwrap()+3600
        },
        "exposure":{"ltc":"2000000","wow":"300000000000"},
        "process":{"pid":123,"uid":uid(),"startedSeconds":1,"startedMicros":2,"executable":"/public-invalid-engine","executableSha256":hex::encode([4u8;32])},
        "reviewed":{"fundedReadinessReviewed":true,"boundedDedicatedWalletFunding":true,"recoveryBackupsVerified":true,"continuousEngineSupervision":true,"exactProcessSourceAndListener":true,"peerNetworkAndProtocol":true}
    })
}

fn profile() -> Profile {
    serde_json::from_value(public_profile()).unwrap()
}
fn selection() -> Selection {
    Selection {
        backend: "https://example.invalid".into(),
        wallet_fingerprint: "public-wallet-fingerprint".into(),
    }
}

fn write_profile(root: &Path, value: &serde_json::Value) -> PathBuf {
    let path = root.join("active-case.json");
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)
        .unwrap();
    file.write_all(&serde_json::to_vec(value).unwrap()).unwrap();
    path
}

fn fixture_dir() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let app = fs::canonicalize(temp.path()).unwrap();
    let root = app.join("local-swap-engine");
    fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
    (temp, app, root)
}

#[test]
fn selected_wallet_backend_review_and_exposure_must_match() {
    assert!(profile().validate(&selection()).is_ok());
    let mut wrong = selection();
    wrong.wallet_fingerprint.push('x');
    assert!(profile().validate(&wrong).is_err());
    wrong = selection();
    wrong.backend.push_str("/other");
    assert!(profile().validate(&wrong).is_err());
    for (field, value) in [
        ("network", json!("regtest")),
        ("source_commit", json!("unknown")),
        ("version", json!("unknown")),
        ("dedicated_wallets", json!(false)),
        ("exclusive_case", json!(false)),
        ("endpoint", json!("192.0.2.1:1")),
    ] {
        let mut p = public_profile();
        p["admission"][field] = value;
        assert!(serde_json::from_value::<Profile>(p)
            .unwrap()
            .validate(&selection())
            .is_err());
    }
    for (field, value) in [
        ("applicationIdentifier", json!("other.public.build")),
        ("reviewId", json!(hex::encode([8u8; 32]))),
        ("schema", json!(2)),
        ("walletFingerprint", json!("")),
        ("exposure", json!({"ltc":"0","wow":"1"})),
        ("exposure", json!({"ltc":"1","wow":"300000000000"})),
    ] {
        let mut p = public_profile();
        p[field] = value;
        assert!(serde_json::from_value::<Profile>(p)
            .unwrap()
            .validate(&selection())
            .is_err());
    }
    for field in [
        "fundedReadinessReviewed",
        "boundedDedicatedWalletFunding",
        "recoveryBackupsVerified",
        "continuousEngineSupervision",
        "exactProcessSourceAndListener",
        "peerNetworkAndProtocol",
    ] {
        let mut p = public_profile();
        p["reviewed"][field] = json!(false);
        assert!(serde_json::from_value::<Profile>(p)
            .unwrap()
            .validate(&selection())
            .is_err());
    }
    let mut p = public_profile();
    p["credential"] = json!("PUBLIC INVALID AUTH MARKER");
    assert!(serde_json::from_value::<Profile>(p).is_err());
}

#[test]
fn profile_reader_requires_private_regular_immutable_path() {
    let (_temp, app, root) = fixture_dir();
    assert!(read_profile(&app).is_err());
    let path = write_profile(&root, &public_profile());
    let (_, original_hash, _) = read_profile(&app).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(read_profile(&app).is_err());
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    let other = root.join("other");
    fs::hard_link(&path, &other).unwrap();
    assert!(read_profile(&app).is_err());
    fs::remove_file(&other).unwrap();
    OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap()
        .write_all(b"\n")
        .unwrap();
    let (_, changed_hash, _) = read_profile(&app).unwrap();
    assert_ne!(original_hash, changed_hash);
    fs::rename(&path, &other).unwrap();
    symlink(&other, &path).unwrap();
    assert!(read_profile(&app).is_err());
    fs::remove_file(&path).unwrap();
    fs::remove_file(&other).unwrap();
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&path)
        .unwrap();
    file.write_all(&vec![b' '; PROFILE_LIMIT as usize + 1])
        .unwrap();
    assert!(read_profile(&app).is_err());
}

#[test]
fn profile_parent_symlinks_and_shared_permissions_refuse() {
    let (_temp, app, root) = fixture_dir();
    write_profile(&root, &public_profile());
    fs::set_permissions(&root, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(read_profile(&app).is_err());
    fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
    let moved = app.join("elsewhere");
    fs::rename(&root, &moved).unwrap();
    symlink(&moved, &root).unwrap();
    assert!(read_profile(&app).is_err());
}

fn public_test_seal(profile_hash: [u8; 32], p: &Profile) -> Zeroizing<Vec<u8>> {
    let mut key = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(&mut *key);
    let marker = b"PUBLIC INVALID AUTH MARKER";
    let mut blob = Zeroizing::new(Vec::with_capacity(SEAL_MAGIC.len() + 130 + marker.len()));
    blob.extend_from_slice(SEAL_MAGIC);
    blob.extend_from_slice(&profile_hash);
    blob.extend_from_slice(&p.admission.evidence_digest);
    blob.extend_from_slice(&p.mandate.case_id);
    blob.extend_from_slice(&*key);
    blob.extend_from_slice(&(marker.len() as u16).to_be_bytes());
    blob.extend_from_slice(marker);
    blob
}

#[test]
fn native_seal_binds_exact_profile_review_case_and_bounded_frame() {
    let p = profile();
    let hash = [5; 32];
    assert!(parse_seal(public_test_seal(hash, &p), hash, &p).is_ok());
    assert!(parse_seal(public_test_seal(hash, &p), [6; 32], &p).is_err());
    let mut changed = profile();
    changed.admission.evidence_digest[0] ^= 1;
    assert!(parse_seal(public_test_seal(hash, &p), hash, &changed).is_err());
    changed = profile();
    changed.mandate.case_id[0] ^= 1;
    assert!(parse_seal(public_test_seal(hash, &p), hash, &changed).is_err());
    for offset in [0, SEAL_MAGIC.len() + 128] {
        let mut blob = public_test_seal(hash, &p);
        blob[offset] ^= 1;
        assert!(parse_seal(blob, hash, &p).is_err());
    }
    let mut truncated = public_test_seal(hash, &p);
    truncated.pop();
    assert!(parse_seal(truncated, hash, &p).is_err());
    let mut zero = public_test_seal(hash, &p);
    zero[SEAL_MAGIC.len() + 96..SEAL_MAGIC.len() + 128].fill(0);
    assert!(parse_seal(zero, hash, &p).is_err());
}

#[test]
fn process_lifetime_checks_refuse_recycled_pid_changed_owner_and_stopped_engine() {
    let expected = profile().process;
    let mut record: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    record.pbi_uid = uid();
    record.pbi_ruid = uid();
    record.pbi_pid = expected.pid as u32;
    record.pbi_start_tvsec = expected.started_seconds;
    record.pbi_start_tvusec = expected.started_micros;
    record.pbi_status = libc::SSLEEP;
    assert!(check_process_record(&expected, &record).is_ok());
    record.pbi_start_tvusec += 1;
    assert!(check_process_record(&expected, &record).is_err());
    record.pbi_start_tvusec -= 1;
    record.pbi_uid ^= 1;
    assert!(check_process_record(&expected, &record).is_err());
    record.pbi_uid ^= 1;
    record.pbi_pid += 1;
    assert!(check_process_record(&expected, &record).is_err());
    record.pbi_pid -= 1;
    record.pbi_status = libc::SZOMB;
    assert!(check_process_record(&expected, &record).is_err());
}

#[test]
fn guarded_transport_refuses_changed_profile_before_connecting() {
    let (_temp, app, root) = fixture_dir();
    write_profile(&root, &public_profile());
    let (_, hash, root_id) = read_profile(&app).unwrap();
    let guard = Guard {
        app_data: app.clone(),
        root_id,
        profile_hash: hash,
        process: profile().process,
        case_directory: root.clone(),
        case_directory_id: root_id,
    };
    OpenOptions::new()
        .append(true)
        .open(root.join("active-case.json"))
        .unwrap()
        .write_all(b"\n")
        .unwrap();
    // The profile mismatch is checked before the (deliberately invalid) process.
    assert!(guard.check().is_err());
}

#[test]
fn public_view_projects_four_roles_without_private_native_fields() {
    for direction in [Direction::LtcForWow, Direction::WowForLtc] {
        for side in [LocalSide::Maker, LocalSide::Taker] {
            let (_temp, app, root) = fixture_dir();
            let mut p = profile();
            p.mandate.direction = direction;
            p.mandate.side = side;
            let root_id = directory(&root, true).unwrap();
            let guard = Guard {
                app_data: app,
                root_id,
                profile_hash: [5; 32],
                process: p.process.clone(),
                case_directory: root.clone(),
                case_directory_id: root_id,
            };
            let mut key = Zeroizing::new([0; 32]);
            OsRng.fill_bytes(&mut *key);
            let http = LoopbackHttp::new(
                p.admission.endpoint,
                Credentials::from_password(Zeroizing::new(b"PUBLIC INVALID AUTH MARKER".to_vec()))
                    .unwrap(),
                Duration::from_secs(1),
            )
            .unwrap();
            let controller = block_on(Controller::create(
                FileStore::open(&root).unwrap(),
                key,
                [6; 32],
                p.mandate.clone(),
                p.admission.clone(),
                GuardedHttp {
                    http,
                    guard: guard.clone(),
                },
                now().unwrap(),
            ))
            .unwrap();
            let mut session = Session {
                controller,
                profile: p,
                guard,
                quarantined: false,
                peer_report: "unknown",
                peer_observation: None,
            };
            assert!(serde_json::to_value(session.view().unwrap())
                .unwrap()
                .get("peerObservation")
                .is_none());
            let progress = PublicProgress {
                bid_id: MessageId::from_hex(&"03".repeat(28)).unwrap(),
                offer_id: MessageId::from_hex(&"04".repeat(28)).unwrap(),
                state: 28,
                created_at: 1,
                expires_at: 2,
                observed_at: 1000,
            };
            session.progress_checked(&progress, 1000);
            let observation = serde_json::to_value(session.view().unwrap()).unwrap();
            assert_eq!(
                observation["peerObservation"],
                serde_json::json!({"state":28,"observedAt":1000})
            );
            session.command_started();
            assert!(serde_json::to_value(session.view().unwrap())
                .unwrap()
                .get("peerObservation")
                .is_none());
            let view = serde_json::to_value(session.view().unwrap()).unwrap();
            let expected = match (direction, side) {
                (Direction::LtcForWow, LocalSide::Maker)
                | (Direction::WowForLtc, LocalSide::Taker) => "ltc",
                _ => "wow",
            };
            assert_eq!(view["give"]["assetId"], expected);
            assert_ne!(view["give"]["assetId"], view["receive"]["assetId"]);
            assert_eq!(view["walletFingerprint"], "public-wallet-fingerprint");
            assert_eq!(view["reviewId"], hex::encode([9u8; 32]));
            assert_eq!(view["control"], "authoring");
            for private in [
                "password",
                "journalKey",
                "process",
                "endpoint",
                "admission",
                "credential",
                "path",
            ] {
                assert!(view.get(private).is_none());
            }
        }
    }
}

fn this_process() -> ProcessIdentity {
    let pid = std::process::id() as i32;
    let info = process_info(pid).unwrap();
    let mut process = profile().process;
    process.pid = pid;
    process.uid = uid();
    process.started_seconds = info.pbi_start_tvsec;
    process.started_micros = info.pbi_start_tvusec;
    process
}

#[test]
fn kernel_guard_accepts_exact_owned_connection_and_refuses_recycled_lifetime() {
    use std::{net::TcpListener, sync::mpsc};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = listener.local_addr().unwrap();
    let (accepted, ready) = mpsc::channel();
    let server = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        accepted.send(()).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(4)))
            .unwrap();
        let mut bytes = [0; 1];
        socket.read(&mut bytes).unwrap()
    });
    let stream = TcpStream::connect(endpoint).unwrap();
    ready.recv_timeout(Duration::from_secs(2)).unwrap();
    let mut process = this_process();
    assert!(check_connected_owner(&process, &stream).is_ok());
    process.started_micros = (process.started_micros + 1) % 1_000_000;
    assert!(check_connected_owner(&process, &stream).is_err());
    drop(stream);
    assert_eq!(server.join().unwrap(), 0);
}

#[test]
#[ignore = "isolated socket fixture child; invoked only by the ownership regression"]
fn connected_owner_fixture_child() {
    if std::env::var("SMIRK_TEST_SOCKET_CHILD").as_deref() != Ok("1") {
        return;
    }
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    println!("SMIRK_CHILD_PORT={}", listener.local_addr().unwrap().port());
    std::io::stdout().flush().unwrap();
    let (mut socket, _) = listener.accept().unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut byte = [0; 1];
    assert_eq!(
        socket.read(&mut byte).unwrap(),
        0,
        "ownership refusal precedes all application bytes"
    );
}

#[test]
fn different_process_cannot_receive_credentials_while_reviewed_process_stays_live() {
    use std::{
        io::{BufRead, BufReader},
        process::{Command, Stdio},
    };
    let process = this_process();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "local_swap::native::tests::connected_owner_fixture_child",
            "--ignored",
            "--nocapture",
        ])
        .env_clear()
        .env("SMIRK_TEST_SOCKET_CHILD", "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    let port = loop {
        let mut line = String::new();
        assert!(
            output.read_line(&mut line).unwrap() > 0,
            "fixture child exited before publishing its public port"
        );
        if let Some(value) = line.trim().strip_prefix("SMIRK_CHILD_PORT=") {
            break value.parse::<u16>().unwrap();
        }
    };
    let stream = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).unwrap();
    assert!(check_connected_owner(&process, &stream).is_err());
    // The reviewed process is this test process and remains alive. A peer with
    // the same UID and a different PID still cannot satisfy the accepted tuple.
    assert!(check_process_record(&process, &process_info(process.pid).unwrap()).is_ok());
    drop(stream);
    assert!(child.wait().unwrap().success());
}

#[cfg(feature = "local-swap-operator")]
#[test]
fn reviewed_open_refuses_wrong_binding_and_missing_recovery_without_creating_a_case() {
    let (_temp, app, root) = fixture_dir();
    let original = public_profile();
    let profile_path = write_profile(&root, &original);
    let before = fs::read(&profile_path).unwrap();
    let expected = profile().binding();
    let mut wrong = expected.clone();
    wrong.review_id = hex::encode([8u8; 32]);
    // Both refusals precede process/Keychain access. No real process is named
    // by this public fixture and no entry is enrolled.
    assert!(open(
        &app,
        selection(),
        Some(&wrong),
        false,
        Some(LocalSide::Taker)
    )
    .is_err());
    assert!(open(&app, selection(), Some(&expected), true, None).is_err());
    assert!(!root.join(format!("case-{}", expected.case_id)).exists());
    assert_eq!(fs::read(profile_path).unwrap(), before);
}

#[test]
fn peer_observation_is_bounded_public_state_with_non_future_local_time() {
    let progress = PublicProgress {
        bid_id: MessageId::from_hex(&"03".repeat(28)).unwrap(),
        offer_id: MessageId::from_hex(&"04".repeat(28)).unwrap(),
        state: 8,
        created_at: 1,
        expires_at: 2,
        observed_at: 1000,
    };
    let valid = PeerObservation::from_progress(&progress, 1000).unwrap();
    assert_eq!(
        serde_json::to_value(valid).unwrap(),
        serde_json::json!({"state":8,"observedAt":1000})
    );
    for state in [0, 35, 40, u32::MAX] {
        assert!(PeerObservation::from_progress(
            &PublicProgress {
                state,
                ..progress.clone()
            },
            1000
        )
        .is_none());
    }
    for observed_at in [0, 1001, u64::MAX] {
        assert!(PeerObservation::from_progress(
            &PublicProgress {
                observed_at,
                ..progress.clone()
            },
            1000
        )
        .is_none());
    }
    // A view created without an in-memory observation has no timestamp to rebrand as fresh.
    let view = public_review(&profile(), "recovery_only", None, None, "unknown");
    assert!(serde_json::to_value(view)
        .unwrap()
        .get("peerObservation")
        .is_none());
}

#[test]
fn compiled_peer_namespace_rejects_other_profile_and_seal_without_custody_access() {
    let current = crate::application::compiled_config();
    for source in [
        include_str!("../../../tauri.swap-qualification.conf.json"),
        include_str!("../../../tauri.swap-qualification-peer-b.conf.json"),
    ] {
        let contract: tauri::utils::config::Config = serde_json::from_str(source).unwrap();
        let mut other = profile();
        other.application_identifier = contract.identifier.clone();
        assert_eq!(
            other.validate(&selection()).is_ok(),
            current.identifier == contract.identifier
        );
        if current.identifier != contract.identifier {
            let original = profile();
            let original_hash: [u8; 32] =
                Sha256::digest(serde_json::to_vec(&original).unwrap()).into();
            let other_hash: [u8; 32] = Sha256::digest(serde_json::to_vec(&other).unwrap()).into();
            assert_ne!(original_hash, other_hash);
            assert!(parse_seal(
                public_test_seal(original_hash, &original),
                other_hash,
                &other
            )
            .is_err());
        }
    }
}

#[cfg(feature = "local-swap-operator")]
#[test]
fn actual_native_reviewed_gate_binds_both_roles_before_custody() {
    let mut current = profile();
    let binding = current.binding();
    for side in [LocalSide::Maker, LocalSide::Taker] {
        current.mandate.side = side;
        assert!(
            reviewed_open_guard(&current, Some(&binding), false, Some(side), || Ok(100)).is_ok()
        );
        let other = if side == LocalSide::Maker {
            LocalSide::Taker
        } else {
            LocalSide::Maker
        };
        assert!(
            reviewed_open_guard(&current, Some(&binding), false, Some(other), || panic!(
                "wrong role reached clock"
            ))
            .is_err()
        );
        assert!(
            reviewed_open_guard(&current, Some(&binding), true, Some(side), || panic!(
                "mixed mode reached clock"
            ))
            .is_err()
        );
        assert!(
            reviewed_open_guard(&current, Some(&binding), false, None, || panic!(
                "missing role reached clock"
            ))
            .is_err()
        );
    }
    current.mandate.valid_until = 1;
    current.admission.valid_until = 1;
    assert!(
        reviewed_open_guard(&current, Some(&binding), true, None, || panic!(
            "recovery checked expiry"
        ))
        .is_ok()
    );
    assert!(reviewed_open_guard(
        &current,
        Some(&binding),
        false,
        Some(current.mandate.side),
        || Ok(100)
    )
    .is_err());
    assert!(reviewed_open_guard(&current, None, false, None, || panic!(
        "GUI checked operator expiry"
    ))
    .is_ok());
    assert!(
        reviewed_open_guard(&current, None, false, Some(LocalSide::Maker), || panic!(
            "unbound role reached clock"
        ))
        .is_err()
    );
    let (_temp, app, root) = fixture_dir();
    write_profile(&root, &public_profile());
    assert!(open(
        &app,
        selection(),
        Some(&binding),
        false,
        Some(LocalSide::Taker)
    )
    .is_err());
    assert!(!root.join(format!("case-{}", binding.case_id)).exists());
}
