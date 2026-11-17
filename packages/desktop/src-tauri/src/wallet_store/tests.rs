use super::*;
#[cfg(unix)]
use std::os::unix::fs::{symlink, PermissionsExt};
use std::{fs, process::Command};
fn fixture() -> (tempfile::TempDir, PathBuf) {
    let t = tempfile::tempdir().unwrap();
    let p = t.path().canonicalize().unwrap().join("profile");
    (t, p)
}
fn set(k: &str, v: Value) -> Mutation {
    Mutation::Set {
        items: Map::from_iter([(k.into(), v)]),
    }
}
#[test]
fn fresh_is_only_missing_and_existing_invalid_bytes_survive() {
    for bytes in [
        b"".as_slice(),
        b"{",
        b"null",
        b"[]",
        b"{\"x\":1,\"x\":2}",
        b"{\"x\":{\"y\":1,\"y\":2}}",
        b"{} trailing",
    ] {
        let (_t, p) = fixture();
        fs::create_dir(&p).unwrap();
        fs::write(p.join(STORE_NAME), bytes).unwrap();
        assert!(WalletStore::open(&p, false).is_err());
        assert_eq!(fs::read(p.join(STORE_NAME)).unwrap(), bytes);
    }
    let (_t, p) = fixture();
    let owner = WalletStore::open(&p, false).unwrap();
    assert!(owner.read(None).unwrap().is_empty());
    assert!(!p.join(STORE_NAME).exists());
}
#[test]
fn batch_changes_are_committed_and_null_is_not_absent() {
    let (_t, p) = fixture();
    let owner = WalletStore::open(&p, false).unwrap();
    let changes = owner
        .mutate(Mutation::Set {
            items: Map::from_iter([("null".into(), Value::Null), ("other".into(), 7.into())]),
        })
        .unwrap();
    assert!(changes["null"].get("oldValue").is_none());
    assert_eq!(changes["null"]["newValue"], Value::Null);
    let changes = owner.mutate(set("null", 3.into())).unwrap();
    assert_eq!(changes["null"]["oldValue"], Value::Null);
    owner
        .mutate(Mutation::Remove {
            keys: vec!["null".into(), "null".into()],
        })
        .unwrap();
    assert_eq!(
        owner.read(None).unwrap(),
        Map::from_iter([("other".into(), 7.into())])
    );
    drop(owner);
    assert_eq!(
        WalletStore::open(&p, false).unwrap().read(None).unwrap()["other"],
        7
    );
}
#[test]
fn allowed_ui_commit_preserves_header_lease_but_header_touch_does_not() {
    let (_t, p) = fixture();
    let owner = WalletStore::open(&p, false).unwrap();
    let header = serde_json::json!({"version":1,"fingerprint":"synthetic","encryptedMnemonic":"synthetic ciphertext"});
    owner.mutate(set(HEADER_KEY, header.clone())).unwrap();
    let lease = owner.enrollment().unwrap();
    owner
        .mutate(set(
            "smirk:popup-state",
            serde_json::json!({"tab":"receive"}),
        ))
        .unwrap();
    assert_eq!(owner.check_enrollment(&lease).unwrap().header, header);
    owner.mutate(set(HEADER_KEY, header)).unwrap();
    assert!(owner.check_enrollment(&lease).is_err());
}
#[test]
fn external_same_inode_edit_and_file_replacement_never_become_owner_commits() {
    for replace in [false, true] {
        let (_t, p) = fixture();
        let owner = WalletStore::open(&p, false).unwrap();
        owner
            .mutate(set(HEADER_KEY, serde_json::json!({"synthetic":true})))
            .unwrap();
        let lease = owner.enrollment().unwrap();
        let bytes = fs::read(p.join(STORE_NAME)).unwrap();
        if replace {
            fs::write(p.join("external"), &bytes).unwrap();
            fs::rename(p.join("external"), p.join(STORE_NAME)).unwrap();
        } else {
            fs::write(
                p.join(STORE_NAME),
                b"{\"smirk_keystore_v1\":{\"synthetic\":false}}",
            )
            .unwrap();
        }
        assert!(owner.check_enrollment(&lease).is_err());
        assert!(owner.mutate(set("x", 1.into())).is_err());
    }
}
#[cfg(unix)]
#[test]
fn legacy_read_permissions_are_preserved_until_authorized_private_commit() {
    let (_t, p) = fixture();
    fs::create_dir(&p).unwrap();
    fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(
        p.join(STORE_NAME),
        b"{\"smirk_keystore_v1\":{\"preserved\":true},\"unrelated\":null}",
    )
    .unwrap();
    fs::set_permissions(p.join(STORE_NAME), fs::Permissions::from_mode(0o644)).unwrap();
    assert!(WalletStore::open(&p, true).is_err());
    let owner = WalletStore::open(&p, false).unwrap();
    assert_eq!(
        fs::metadata(p.join(STORE_NAME))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o644
    );
    let old = owner.read(None).unwrap();
    owner.mutate(set("ui", 1.into())).unwrap();
    let next = owner.read(None).unwrap();
    for (k, v) in old {
        assert_eq!(next[&k], v)
    }
    assert_eq!(
        fs::metadata(p.join(STORE_NAME))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    assert_eq!(
        fs::metadata(&p).unwrap().permissions().mode() & 0o777,
        0o755
    );
}
#[cfg(unix)]
#[test]
fn link_aliases_and_shared_write_are_refused() {
    let (_t, p) = fixture();
    fs::create_dir(&p).unwrap();
    fs::write(p.join("real"), b"{}").unwrap();
    symlink(p.join("real"), p.join(STORE_NAME)).unwrap();
    assert!(WalletStore::open(&p, false).is_err());
    fs::remove_file(p.join(STORE_NAME)).unwrap();
    fs::hard_link(p.join("real"), p.join(STORE_NAME)).unwrap();
    assert!(WalletStore::open(&p, false).is_err());
    fs::remove_file(p.join(STORE_NAME)).unwrap();
    fs::set_permissions(&p, fs::Permissions::from_mode(0o777)).unwrap();
    assert!(WalletStore::open(&p, false).is_err());
}
#[cfg(unix)]
#[test]
fn commit_faults_keep_complete_old_or_new_and_poison_uncertainty() {
    use std::sync::atomic::Ordering;
    for point in 1..=5 {
        let (_t, p) = fixture();
        let owner = WalletStore::open(&p, false).unwrap();
        owner.mutate(set("revision", 1.into())).unwrap();
        let old = fs::read(p.join(STORE_NAME)).unwrap();
        owner
            .locked()
            .unwrap()
            .disk
            .fault
            .store(point, Ordering::SeqCst);
        let e = owner.mutate(set("revision", 2.into())).unwrap_err();
        let actual = fs::read(p.join(STORE_NAME)).unwrap();
        if point <= 3 {
            assert!(!e.outcome_unknown);
            assert_eq!(actual, old);
            assert_eq!(owner.read(None).unwrap()["revision"], 1);
        } else {
            assert!(e.outcome_unknown);
            assert_eq!(decode(&actual).unwrap()["revision"], 2);
            assert!(owner.read(None).is_err());
            assert!(owner.mutate(set("revision", 3.into())).is_err());
        }
        drop(owner);
        let reopened = WalletStore::open(&p, false).unwrap();
        assert_eq!(
            reopened.read(None).unwrap()["revision"],
            if point <= 3 { 1 } else { 2 }
        );
    }
}
#[test]
fn concurrent_batches_do_not_lose_unrelated_values() {
    let (_t, p) = fixture();
    let owner = WalletStore::open(&p, false).unwrap();
    let joins: Vec<_> = (0..12)
        .map(|i| {
            let o = owner.clone();
            std::thread::spawn(move || o.mutate(set(&format!("key{i}"), i.into())).unwrap())
        })
        .collect();
    for j in joins {
        j.join().unwrap();
    }
    let result = owner.read(None).unwrap();
    for i in 0..12 {
        assert_eq!(result[&format!("key{i}")], i);
    }
}
#[test]
fn lock_child() {
    let Some(path) = std::env::var_os("SMIRK_SYNTHETIC_LOCK_PROFILE") else {
        return;
    };
    let expected = std::env::var_os("SMIRK_SYNTHETIC_LOCK_EXPECT_OPEN").is_some();
    let result = WalletStore::open(Path::new(&path), false);
    assert_eq!(
        result.is_ok(),
        expected,
        "finite lock refusal: {:?}",
        result.err()
    );
}
#[test]
fn a_second_process_cannot_load_until_first_retires_and_lock_is_not_unlinked() {
    let (_t, p) = fixture();
    let owner = WalletStore::open(&p, false).unwrap();
    owner.mutate(set("synthetic", true.into())).unwrap();
    let child = |open: bool| {
        let mut c = Command::new(std::env::current_exe().unwrap());
        c.args(["--exact", "wallet_store::tests::lock_child"]);
        c.env("SMIRK_SYNTHETIC_LOCK_PROFILE", &p);
        if open {
            c.env("SMIRK_SYNTHETIC_LOCK_EXPECT_OPEN", "1");
        } else {
            c.env_remove("SMIRK_SYNTHETIC_LOCK_EXPECT_OPEN");
        }
        let out = c.output().unwrap();
        assert!(
            out.status.success(),
            "synthetic lock child failed: {}",
            String::from_utf8_lossy(&out.stdout)
        );
    };
    child(false);
    assert!(p.join(".smirk-storage.lock").exists());
    drop(owner);
    child(true);
    assert!(p.join(".smirk-storage.lock").exists());
}

#[cfg(unix)]
#[test]
fn crash_child() {
    let Some(path) = std::env::var_os("SMIRK_SYNTHETIC_CRASH_PROFILE") else {
        return;
    };
    let point = std::env::var("SMIRK_SYNTHETIC_CRASH_POINT")
        .unwrap()
        .parse::<u8>()
        .unwrap();
    assert!((1..=5).contains(&point));
    let owner = WalletStore::open(Path::new(&path), false).unwrap();
    owner
        .locked()
        .unwrap()
        .disk
        .fault
        .store(point + 10, std::sync::atomic::Ordering::SeqCst);
    let _ = owner.mutate(set("revision", 2.into()));
    panic!("synthetic crash checkpoint not reached");
}
#[cfg(unix)]
#[test]
fn abrupt_process_exit_preserves_complete_snapshot_and_releases_os_lock() {
    for point in 1..=5 {
        let (_t, p) = fixture();
        let owner = WalletStore::open(&p, false).unwrap();
        owner.mutate(set("revision", 1.into())).unwrap();
        drop(owner);
        let out = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "wallet_store::tests::crash_child"])
            .env("SMIRK_SYNTHETIC_CRASH_PROFILE", &p)
            .env("SMIRK_SYNTHETIC_CRASH_POINT", point.to_string())
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(72));
        let owner = WalletStore::open(&p, false).unwrap();
        assert_eq!(
            owner.read(None).unwrap()["revision"],
            if point <= 3 { 1 } else { 2 }
        );
        owner.mutate(set("after", true.into())).unwrap();
    }
}
#[cfg(target_os = "macos")]
#[test]
fn explicit_acl_absence_and_other_principal_grants_are_distinct() {
    for grant in ["everyone allow read", "everyone allow write"] {
        let (_t, p) = fixture();
        let owner = WalletStore::open(&p, false).unwrap();
        owner.mutate(set("synthetic", true.into())).unwrap();
        drop(owner);
        let path = p.join(STORE_NAME);
        assert!(Command::new("/bin/chmod")
            .args(["+a", grant])
            .arg(&path)
            .output()
            .unwrap()
            .status
            .success());
        assert!(WalletStore::open(&p, true).is_err());
        let observed = WalletStore::open(&p, false);
        assert_eq!(
            observed.is_ok(),
            grant == "everyone allow read",
            "finite refusal: {:?}",
            observed.err()
        );
    }
}
#[cfg(unix)]
#[test]
fn changed_parent_lock_and_same_inode_rewrite_refuse_without_adopting_external_state() {
    use std::os::unix::fs::MetadataExt;
    for kind in 0..4 {
        let (_t, p) = fixture();
        let owner = WalletStore::open(&p, false).unwrap();
        owner
            .mutate(set(HEADER_KEY, serde_json::json!({"synthetic":true})))
            .unwrap();
        let lease = owner.enrollment().unwrap();
        match kind {
            0 => {
                let moved = p.with_file_name("moved");
                fs::rename(&p, &moved).unwrap();
                fs::create_dir(&p).unwrap();
            }
            1 => {
                let lock = p.join(".smirk-storage.lock");
                fs::rename(&lock, p.join("prior-lock")).unwrap();
                fs::write(&lock, b"").unwrap();
                fs::set_permissions(&lock, fs::Permissions::from_mode(0o600)).unwrap();
            }
            2 => {
                let file = p.join(STORE_NAME);
                let before = fs::metadata(&file).unwrap().ino();
                let bytes = fs::read(&file).unwrap();
                std::thread::sleep(std::time::Duration::from_millis(2));
                fs::write(&file, bytes).unwrap();
                assert_eq!(fs::metadata(&file).unwrap().ino(), before);
            }
            _ => {
                let old = owner.enrollment().unwrap().header;
                owner.mutate(set(HEADER_KEY, Value::Null)).unwrap();
                owner.mutate(set(HEADER_KEY, old)).unwrap();
            }
        }
        assert!(owner.check_enrollment(&lease).is_err());
    }
}
#[test]
fn reopening_identical_header_is_a_new_owner() {
    let (_t, p) = fixture();
    let owner = WalletStore::open(&p, false).unwrap();
    owner
        .mutate(set(HEADER_KEY, serde_json::json!({"synthetic":true})))
        .unwrap();
    let lease = owner.enrollment().unwrap();
    drop(owner);
    assert!(WalletStore::open(&p, false)
        .unwrap()
        .check_enrollment(&lease)
        .is_err());
}

#[cfg(unix)]
#[test]
fn fresh_owned_ancestors_are_private_and_caller_origins_stay_fixed() {
    let (_t, p) = fixture();
    let nested = p.join("nested").join("profile");
    let owner = WalletStore::open(&nested, false).unwrap();
    owner.mutate(set("synthetic", true.into())).unwrap();
    for path in [&p, &p.join("nested"), &nested] {
        assert_eq!(
            fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o700
        );
    }
    for value in [
        "tauri://localhost",
        "tauri://localhost/",
        "http://tauri.localhost/index.html",
        "https://tauri.localhost/",
    ] {
        assert!(origin("main", "main", &url::Url::parse(value).unwrap()).is_ok());
    }
    for value in [
        "https://example.com/",
        "tauri://localhost/?a=1",
        "tauri://localhost/#secret",
        "http://tauri.localhost:8080/",
        "tauri://localhost/other",
        "tauri://localhost?x=1",
        "tauri://localhost#x",
        "tauri://user@localhost",
        "tauri://localhost:8080",
        "tauri://other",
    ] {
        let url = url::Url::parse(value).unwrap();
        assert!(origin("main", "main", &url).is_err());
    }
    assert!(origin(
        "main",
        "other",
        &url::Url::parse("tauri://localhost").unwrap()
    )
    .is_err());
    assert!(origin(
        "browser-tab",
        "main",
        &url::Url::parse("tauri://localhost/").unwrap()
    )
    .is_err());
}

#[cfg(unix)]
#[test]
fn retired_owner_releases_lock_while_a_fork_child_still_holds_its_descriptor() {
    use std::os::fd::FromRawFd;
    let (_t, p) = fixture();
    let owner = WalletStore::open(&p, false).unwrap();
    let mut pipe = [-1; 2];
    assert_eq!(unsafe { libc::pipe(pipe.as_mut_ptr()) }, 0);
    let reader = unsafe { fs::File::from_raw_fd(pipe[0]) };
    let writer = unsafe { fs::File::from_raw_fd(pipe[1]) };
    let pid = unsafe { libc::fork() };
    assert!(pid >= 0);
    if pid == 0 {
        // No allocator, Rust destructor, store access, or other non-async-safe
        // operation after fork in this multithreaded synthetic test process.
        unsafe {
            libc::close(pipe[1]);
            let mut item = libc::pollfd {
                fd: pipe[0],
                events: libc::POLLIN,
                revents: 0,
            };
            libc::poll(&mut item, 1, 5000);
            libc::close(pipe[0]);
            libc::_exit(0);
        }
    }
    drop(reader);
    // The child's inherited descriptor remains open until the pipe is closed.
    drop(owner);
    let successor = WalletStore::open(&p, false);
    let cause = successor.as_ref().err().cloned();
    let mut status = 0;
    // Closing the writer also releases the child on parent-side test panic.
    drop(writer);
    assert_eq!(unsafe { libc::waitpid(pid, &mut status, 0) }, pid);
    assert!(libc::WIFEXITED(status) && libc::WEXITSTATUS(status) == 0);
    assert!(successor.is_ok(), "retired owner lock retained: {cause:?}");
}

#[cfg(unix)]
#[test]
fn inherited_child_cannot_use_or_unlock_its_live_parent_owner() {
    let (_t, p) = fixture();
    let owner = WalletStore::open(&p, false).unwrap();
    let state = owner.locked().unwrap();
    let pid = unsafe { libc::fork() };
    assert!(pid >= 0);
    if pid == 0 {
        // Both paths return on the process-ID guard before allocation or I/O.
        // This is the same release function invoked by Disk's destructor.
        let refused = state.disk.read().is_err();
        state.disk.release_owner_lock();
        unsafe { libc::_exit(if refused { 0 } else { 1 }) }
    }
    drop(state);
    let mut status = 0;
    assert_eq!(unsafe { libc::waitpid(pid, &mut status, 0) }, pid);
    assert!(libc::WIFEXITED(status) && libc::WEXITSTATUS(status) == 0);
    assert!(WalletStore::open(&p, false).is_err());
    owner.mutate(set("parent-still-owns", true.into())).unwrap();
    drop(owner);
    assert!(WalletStore::open(&p, false).is_ok());
}
