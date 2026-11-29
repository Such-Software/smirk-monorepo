"""Restore signed-deposit fixture ciphertext from the signed v0.3.2 Chrome source.

Run with Python 3 from a Git checkout with the offline Cargo dependencies.
Uses synthetic wallet keys, a synthetic privacy-chain deposit association, and modeled
fenced stores. The comparison does not exercise browser or wallet-ledger import.
"""
import argparse
import hashlib
import json
import os
import re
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
}

def source_json(pair):
    return json.dumps(dict(SOURCE_FIELDS, algorithmId=f"BasicSwap/{pair.upper()}/follower-recovery/v1"), sort_keys=True, separators=(",", ":"))


def source_digest(pair):
    return hashlib.sha256(b"Smirk/native-follower/backup-source/v1\0" + source_json(pair).encode()).hexdigest()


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
    std::fs::write(dir.join("synthetic-utxo-evidence"), fresh.to_string()).unwrap();
    std::fs::write(dir.join("synthetic-privacy-evidence"), &wow).unwrap();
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
    let utxo = std::fs::read(dir.join("synthetic-utxo-evidence")).unwrap();
    let privacy = std::fs::read(dir.join("synthetic-privacy-evidence")).unwrap();
    let mut wrong_ring: Value = serde_json::from_slice(&privacy).unwrap();
    let members = wrong_ring["ring"].as_array_mut().unwrap();
    assert_eq!(members.len(), recovered.test_capsule().chain_pair().privacy.ring_len());
    members.pop().unwrap();
    let changed = serde_json::to_vec(&wrong_ring).unwrap();
    assert!(advance(&backend, recovered.prepare_claim(&peer, &utxo, &changed)).is_err());
    assert!(backend.borrow().record == before);
    advance(&backend, recovered.prepare_claim(&peer, &utxo, &privacy)).unwrap();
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


def select_fixture_pair(tree, pair):
    if pair == "ltc-wow":
        return
    owner = tree / FIXTURE.with_name("owned_follower_fixture.rs")
    code = replace_once(owner.read_text(), '"coin_from":"3","coin_to":"9"', '"coin_from":"2","coin_to":"6"')
    anchor = "    let approval = binding.approval().unwrap().clone();"
    admission_check = """
    let intent = |version| {
        let mut terms = approval.terms().clone();
        terms.protocol_version = version;
        crate::basicswap::protocol_vault_async::admission::LocalTradeIntent::new(
            [1; 32], [2; 32], terms, [3; 20], 172900,
            crate::basicswap::protocol_vault::SignerRole::Follower,
            crate::basicswap::negotiation::Direction::from_offer_ids(2, 6).unwrap(),
        )
    };
    assert!(intent(8).is_ok());
    assert!(intent(7).is_err());
"""
    owner.write_text(replace_once(code, anchor, anchor + admission_check))
    funding = tree / FIXTURE.with_name("follower_funding.rs")
    funding.write_text(replace_once(funding.read_text(), "    standard_address(point, point).unwrap()",
        "    standard_address_for(crate::basicswap::chain_pair::PrivacyAsset::Monero, point, point).unwrap()"))
    recovery = tree / FIXTURE
    code = replace_once(recovery.read_text(), "let preparation = setup.owner.recovery_preparation(&policy).unwrap();",
        "let preparation = setup.owner.recovery_preparation(&policy).unwrap();\n    assert_eq!(preparation[\"address\"].as_str().unwrap().len(), 95);")
    # Production pair selection must survive into native custody before any
    # deposit is signed. A relabeled archive using the LTC/WOW graph fails here.
    checkpoint = "    if mode == 71 {\n        let native = original.test_capsule();"
    code = replace_once(code, checkpoint,
        "    assert_eq!(original.test_capsule().chain_pair().offer_ids(true), (2, 6));\n" + checkpoint)
    code = code.replace("0x1e0ffff0", "0x1d00ffff")
    recovery.write_text(code)


def instrument(tree, old, pair):
    select_fixture_pair(tree, pair)
    fixture = tree / FIXTURE
    code = fixture.read_text()
    for label, digest in [("synthetic client source", source_digest(pair)), ("synthetic artifact", ARTIFACT)]:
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
      std::fs::write(dir.join("base-ready.tmp"), b"").unwrap();
      std::fs::rename(dir.join("base-ready.tmp"), dir.join("base-ready")).unwrap();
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


def produce_wallet_fixture(root, profile, tree, pair):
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
    (data / "source.json").write_text(source_json(pair))
    checkout(root, PREDECESSOR, tree)
    select_fixture_pair(tree, pair)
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
    for label, digest in [("synthetic client source", source_digest(pair)), ("synthetic artifact", ARTIFACT)]:
        code = replace_once(code, f'label("{label}")', f'owner_keys::hex32("{digest}").unwrap()')
    anchor = "    let wow = original.test_capsule().test_wow_evidence(true);"
    fixture.write_text(replace_once(code, anchor, WALLET_PROBE + anchor))
    env = dict(os.environ, SMIRK_TEST_PROFILE=str(profile), SMIRK_TEST_CIPHERTEXT=str(data))
    env.setdefault("CARGO_TARGET_DIR", str(root / "target"))
    target = "basicswap::protocol_vault_async::fixture::owned_follower::recovery_tests::v8_follower_recovery_claim_refund_share_sweep_and_swipe"
    run_case(tree, env, target, PREDECESSOR)


def isolated_features(tree, revision):
    # Cargo gives separate source checkouts of this package the same test binary
    # path in a shared target directory. Other workers can rebuild that path.
    # An empty feature on the extracted test package partitions only its artifact.
    digest = hashlib.sha256(revision.encode())
    for source in [FIXTURE, FIXTURE.with_name("owned_follower_fixture.rs"), FIXTURE.with_name("follower_funding.rs")]:
        digest.update(hashlib.sha256((tree / source).read_bytes()).digest())
    feature = "smirk-fixture-" + digest.hexdigest()[:24]
    manifest = tree / "crates/swap-core/Cargo.toml"
    code = manifest.read_text()
    signature = f'{feature} = []'
    if signature not in code:
        manifest.write_text(replace_once(code, "[features]\n", "[features]\n" + signature + "\n"))
    return FEATURES + "," + feature


def run_case(tree, env, target, revision):
    result = subprocess.run(["cargo", "test", "--offline", "--locked", "--release", "-p", "swap-core",
                             "--lib", "--features", isolated_features(tree, revision), target, "--", "--exact"],
                            cwd=tree, env=env, stdout=subprocess.PIPE, text=True)
    if result.returncode != 0 or "1 passed; 0 failed" not in result.stdout:
        panic = re.search(r"panicked at (crates/[a-zA-Z0-9_./-]+\.rs:[0-9]+:[0-9]+):", result.stdout)
        location = " at " + panic.group(1) if panic else ""
        raise RuntimeError(f"Native ciphertext case {target} did not pass{location}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--synthetic-profile", type=Path, help="produce original V8 test custody for a fresh local browser fixture")
    parser.add_argument("--pair", choices=["ltc-wow", "btc-xmr"], default="ltc-wow")
    args = parser.parse_args()
    os.umask(0o077)
    root = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
    current = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    with tempfile.TemporaryDirectory(prefix="smirk-native-follower-compat-") as temp:
        scratch = Path(temp)
        if args.synthetic_profile is not None:
            produce_wallet_fixture(root, args.synthetic_profile.absolute(), scratch / "old", args.pair)
            return
        for name, revision in [("old", PREDECESSOR), ("current", current)]:
            tree = scratch / name
            checkout(root, revision, tree)
            instrument(tree, name == "old", args.pair)
            # Independent processes and per-version directories prevent regenerated
            # ciphertext from accidentally substituting for a predecessor record.
            # Native admission only supports non-legacy chain pairs in V8.
            versions = [(8, "v8")] if args.pair == "btc-xmr" else [(7, "original"), (8, "v8")]
            for protocol, test in versions:
                data = scratch / f"v{protocol}"
                data.mkdir(exist_ok=True)
                env = dict(os.environ, SMIRK_TEST_CIPHERTEXT=str(data))
                env.setdefault("CARGO_TARGET_DIR", str(root / "target"))
                target = "basicswap::protocol_vault_async::fixture::owned_follower::recovery_tests::" + test + "_follower_recovery_claim_refund_share_sweep_and_swipe"
                run_case(tree, env, target, revision)
                print(f"{name} {revision[:12]} {args.pair} protocol V{protocol} passed", flush=True)


if __name__ == "__main__":
    main()
