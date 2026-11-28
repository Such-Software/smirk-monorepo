"""Restore signed-deposit fixture ciphertext from the signed v0.3.2 Chrome source.

Run with Python 3 from a Git checkout with the offline Cargo dependencies.
Uses synthetic wallet keys, a synthetic WOW deposit association, and modeled
fenced stores. The comparison does not exercise browser or wallet-ledger import.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

PREDECESSOR = "13f72c649bad450c39eaf4d6d85ca734296cf2f6"
FIXTURE = Path("crates/swap-core/src/basicswap/protocol_vault_async/follower_recovery_tests.rs")
FEATURES = "browser-funded-leader-fixtures,browser-owned-follower-fixtures,basicswap-owned-follower-recovery"
# nativeFollowerBackupSourceFacts for the signed package and LTC/WOW algorithm.
SOURCE_FIELDS = {
    "sourceCommit40": PREDECESSOR,
    "nativeInputsDigest32": "9651aa7bbe1c58aace0ded07b81e2fdc17b644aca46e52ab11fca46e8d4e8a6d",
    "productWasmDigest32": "e046b6418de8d6b8547bc3d0e81ff9eaa6e8827d594a1b5a4a32c6ee21af7d1b",
    "productGlueDigest32": "d732baa3f230bd922a4c6627e8714f5a373ab4120a566ebc9a61288a8dda2ab1",
    "walletWasmDigest32": "d986cbcc324aed244b948ef28f9b5ae78429f8baf61aab72ace26e952c8f310f",
    "algorithmId": "BasicSwap/LTC-WOW/follower-recovery/v1",
}
SOURCE_JSON = json.dumps(SOURCE_FIELDS, sort_keys=True, separators=(",", ":"))
SOURCE = hashlib.sha256(b"Smirk/native-follower/backup-source/v1\0" + SOURCE_JSON.encode()).hexdigest()
ARTIFACT = hashlib.sha256(b"Smirk/native-follower/backup-artifacts/v1\0" + b"".join(
    bytes.fromhex(SOURCE_FIELDS[k]) for k in ["nativeInputsDigest32", "productWasmDigest32", "productGlueDigest32", "walletWasmDigest32"]
)).hexdigest()
DIRECTORY = 'let dir = std::path::PathBuf::from(std::env::var_os("SMIRK_TEST_CIPHERTEXT").unwrap());'
WRITE = """
    for (name, row) in [("outbox", &setup.outbox), ("protocol", &setup.protocol), ("recovery", &backend)] {
        std::fs::write(dir.join(name), row.borrow().record.as_ref().unwrap()).unwrap();
    }
    std::fs::write(dir.join("checkpoint"), &archived.checkpoint).unwrap();
    std::fs::write(dir.join("metadata"), &archived.metadata_json).unwrap();
    std::fs::write(dir.join("release"), release).unwrap();
    std::fs::write(dir.join("synthetic-ltc-evidence"), fresh.to_string()).unwrap();
    std::fs::write(dir.join("synthetic-wow-evidence"), &wow).unwrap();
    advance(&backend, original.close()).unwrap();
    return;
"""
READ = """
    for (name, row) in [("outbox", &setup.outbox), ("protocol", &setup.protocol), ("recovery", &backend)] {
        row.borrow_mut().record = Some(std::fs::read(dir.join(name)).unwrap());
    }
    let historical_meta = std::fs::read_to_string(dir.join("metadata")).unwrap();
    let checkpoint = std::fs::read(dir.join("checkpoint")).unwrap();
    assert_eq!(owner::authenticate_archive(setup.root.clone(), &locator, &checkpoint).unwrap(), historical_meta);
"""
CHECK = """
    assert_eq!(recovered.metadata().unwrap(), historical_meta);
    let peer = std::fs::read(dir.join("release")).unwrap();
    assert!(recovered.release_for_trade(&peer).unwrap());
    let before = backend.borrow().record.clone();
    assert!(advance(&backend, recovered.prepare_claim(&peer, fresh.to_string().as_bytes(), b"{}")).is_err());
    assert!(backend.borrow().record == before);
    let ltc = std::fs::read(dir.join("synthetic-ltc-evidence")).unwrap();
    let wow = std::fs::read(dir.join("synthetic-wow-evidence")).unwrap();
    advance(&backend, recovered.prepare_claim(&peer, &ltc, &wow)).unwrap();
    drive_all(&backends, recovered.close()).unwrap();
    return;
"""


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError("The native fixture changed. Inspect its checkpoint and ownership boundaries.")
    return text.replace(old, new)


def checkout(root, revision, output):
    output.mkdir()
    with subprocess.Popen(["git", "archive", revision], cwd=root, stdout=subprocess.PIPE) as archive:
        subprocess.run(["tar", "-x", "-C", output], stdin=archive.stdout, check=True)
        if archive.wait():
            raise RuntimeError("Could not read the requested Git source.")


def instrument(tree, old):
    fixture = tree / FIXTURE
    code = fixture.read_text()
    for label, digest in [("synthetic client source", SOURCE), ("synthetic artifact", ARTIFACT)]:
        code = replace_once(code, f'label("{label}")', f'owner_keys::hex32("{digest}").unwrap()')
    if old:
        anchor = "    let archived = original.archive().unwrap();"
        code = replace_once(code, anchor, anchor + "\n    " + DIRECTORY + WRITE)
    else:
        anchor = "    let mut recovery_draws = Rc::new(Cell::new(0));"
        code = replace_once(code, anchor, "    " + DIRECTORY + READ + anchor)
        anchor = "    let mut recovered = restored.unwrap();"
        code = replace_once(code, anchor, anchor + CHECK)
    fixture.write_text(code)


WALLET_PROBE = """
    {
      let dir = std::path::PathBuf::from(std::env::var_os("SMIRK_TEST_CIPHERTEXT").unwrap());
      macro_rules! emit {
        ($stage:literal) => {{
          let archive = original.archive().unwrap();
          for (name, row) in [("outbox", &setup.outbox), ("protocol", &setup.protocol), ("recovery", &backend)] {
            let store = row.borrow();
            let prefix = format!("{}-{name}", $stage);
            std::fs::write(dir.join(&prefix), store.record.as_ref().unwrap()).unwrap();
            std::fs::write(dir.join(format!("{prefix}-fence")), hex::encode(store.fence.unwrap())).unwrap();
          }
          std::fs::write(dir.join(concat!($stage, "-checkpoint")), archive.checkpoint).unwrap();
          std::fs::write(dir.join(concat!($stage, "-metadata.json")), archive.metadata_json).unwrap();
        }};
      }
      std::fs::write(dir.join("preparation.json"), preparation.to_string()).unwrap();
      let canonical_locator = owner::canonical_json(&serde_json::to_value(&locator).unwrap()).unwrap();
      std::fs::write(dir.join("locator.json"), canonical_locator).unwrap();
      emit!("base");
      let input = dir.join("signed-association.json");
      let until = std::time::Instant::now() + std::time::Duration::from_secs(1800);
      while !input.exists() {
          assert!(std::time::Instant::now() < until, "missing synthetic adapter ledger");
          std::thread::sleep(std::time::Duration::from_millis(200));
      }
      let row: Value = serde_json::from_slice(&std::fs::read(input).unwrap()).unwrap();
      let field = |key: &str| owner_keys::hex32(row[key].as_str().unwrap()).unwrap();
      let reservation = durable::Reservation {
          operation: field("operation32"), plan: field("plan32"), purpose: field("purpose32"),
      };
      advance(&backend, original.reserve_once(reservation)).unwrap();
      let deposit = durable::SignedDeposit { transaction: field("transaction32"), wire: field("wire32") };
      advance(&backend, original.signed_deposit_once(deposit)).unwrap();
      emit!("funded");
      advance(&backend, original.close()).unwrap();
      return;
    }
"""


def produce_wallet_fixture(root, profile, tree):
    # Companion fixture driver creates fresh, local-only key material.
    # The old Rust owner remains alive while the old wallet signs the ledger entry.
    if not profile.is_dir() or profile.is_symlink() or profile.stat().st_mode & 0o077:
        raise ValueError("Synthetic profile directory must be private to its owner.")
    for name in ["root32", "wallet32"]:
        path = profile / name
        if path.is_symlink() or not path.is_file() or path.stat().st_mode & 0o077 or path.stat().st_size != 32:
            raise ValueError("Expected private 32-byte synthetic wallet inputs.")
    data = profile / "wallet-bound"
    data.mkdir(mode=0o700)
    (data / "source.json").write_text(SOURCE_JSON)
    checkout(root, PREDECESSOR, tree)
    owner = tree / FIXTURE.with_name("owned_follower_fixture.rs")
    read = 'std::fs::read(std::path::PathBuf::from(std::env::var_os("SMIRK_TEST_PROFILE").unwrap()).join("%s")).unwrap().try_into().unwrap()'
    code = replace_once(owner.read_text(), "    hash(value.as_bytes())",
                        '    if value=="synthetic follower wallet" { return ' + read % "wallet32" + '; }\n    hash(value.as_bytes())')
    before, after = code.split("fn follower_from_binding(", maxsplit=1)
    after = replace_once(after, "    let key = root(&mut rng);",
                         "    let _draw = root(&mut rng);\n    let key = Zeroizing::new(" + read % "root32" + ");")
    owner.write_text(before + "fn follower_from_binding(" + after)
    fixture = tree / FIXTURE
    code = fixture.read_text()
    for label, digest in [("synthetic client source", SOURCE), ("synthetic artifact", ARTIFACT)]:
        code = replace_once(code, f'label("{label}")', f'owner_keys::hex32("{digest}").unwrap()')
    anchor = "    let wow = original.test_capsule().test_wow_evidence(true);"
    fixture.write_text(replace_once(code, anchor, WALLET_PROBE + anchor))
    env = dict(os.environ, SMIRK_TEST_PROFILE=str(profile), SMIRK_TEST_CIPHERTEXT=str(data))
    env.setdefault("CARGO_TARGET_DIR", str(root / "target"))
    target = "basicswap::protocol_vault_async::fixture::owned_follower::recovery_tests::v8_follower_recovery_claim_refund_share_sweep_and_swipe"
    run_case(tree, env, target)


def run_case(tree, env, target):
    result = subprocess.run(["cargo", "test", "--offline", "--locked", "--release", "-p", "swap-core",
                             "--lib", "--features", FEATURES, target, "--", "--exact"],
                            cwd=tree, env=env, stdout=subprocess.PIPE, text=True)
    if result.returncode != 0 or "1 passed; 0 failed" not in result.stdout:
        raise RuntimeError(f"Native ciphertext case {target} did not pass.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--synthetic-profile", type=Path, help="produce original V8 test custody for a fresh local browser fixture")
    args = parser.parse_args()
    os.umask(0o077)
    root = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
    current = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    with tempfile.TemporaryDirectory(prefix="smirk-native-follower-compat-") as temp:
        scratch = Path(temp)
        if args.synthetic_profile is not None:
            produce_wallet_fixture(root, args.synthetic_profile.absolute(), scratch / "old")
            return
        for name, revision in [("old", PREDECESSOR), ("current", current)]:
            tree = scratch / name
            checkout(root, revision, tree)
            instrument(tree, name == "old")
            # Independent processes and per-version directories prevent regenerated
            # ciphertext from accidentally substituting for a predecessor record.
            for protocol, test in [(7, "original"), (8, "v8")]:
                data = scratch / f"v{protocol}"
                data.mkdir(exist_ok=True)
                env = dict(os.environ, SMIRK_TEST_CIPHERTEXT=str(data))
                env.setdefault("CARGO_TARGET_DIR", str(root / "target"))
                target = "basicswap::protocol_vault_async::fixture::owned_follower::recovery_tests::" + test + "_follower_recovery_claim_refund_share_sweep_and_swipe"
                run_case(tree, env, target)
                print(f"{name} {revision[:12]} protocol V{protocol} passed", flush=True)


if __name__ == "__main__":
    main()
