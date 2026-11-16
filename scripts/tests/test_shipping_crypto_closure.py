"""Inert graph, source stability and bounded-process refusal properties."""
import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "check-shipping-crypto-closure.py"
spec = importlib.util.spec_from_file_location("shipping_crypto_closure", SCRIPT)
guard = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = guard
spec.loader.exec_module(guard)
WORKFLOW = SCRIPT.parents[1] / ".gitea/workflows/desktop-build.yml"


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def synthetic_root(root):
    write(root / ".gitea/workflows/desktop-build.yml", WORKFLOW.read_text())
    write(root / "Cargo.toml", '[workspace]\nmembers=[]\n')
    write(root / "Cargo.lock", 'version=4\n[[package]]\nname="crypto-bigint"\nversion="0.5.5"\n[[package]]\nname="modular-frost"\nversion="0.11.1"\n')
    for path, name, features in (
        ("crates/smirk-wasm", "smirk-wasm", ["wallet-wow-spend-preparation"]),
        ("crates/swap-core", "swap-core", ["basicswap-native-lock-spend", "browser-owned-leader-continuation", "browser-owned-leader-recovery", "basicswap-funded-leader", "browser-funded-leader", "basicswap-owned-follower", "browser-owned-follower", "basicswap-owned-follower-recovery", "browser-owned-follower-recovery", "browser-owned-reverse", "basicswap-owned-reverse"]),
        ("packages/desktop/src-tauri", "smirk-desktop", ["local-swap-operator", "native-ready-backup-file"]),
    ):
        write(root / path / "Cargo.toml", '[package]\nname="' + name + '"\nversion="0.1.0"\n[features]\n' + ''.join('"' + value + '"=[]\n' for value in features))
    lock = 'version=4\n[[package]]\nname="crypto-bigint"\nversion="0.7.7"\n'
    write(root / "packages/desktop/src-tauri/Cargo.lock", lock)
    for directory, (name, feature) in guard.FIXTURES.items():
        path = root / "crates/swap-core/tests" / directory
        write(path / "Cargo.toml", '[package]\nname="' + name + '"\nversion="0.0.0"\n[dependencies]\nswap-core={path="../..",default-features=false,features=["' + feature + '"]}\n[workspace]\n')
        write(path / "Cargo.lock", lock)


def graph(case, root):
    rows = [f"0{case.package} v{case.version} ({(root / case.manifest).parent.resolve()})|" + ','.join(case.features)]
    for package in sorted(case.required):
        version = {"k256": "0.14.0", "elliptic-curve": "0.14.1", "crypto-bigint": "0.7.7"}.get(package, "0.1.0")
        features = case.fixture_feature if package == "swap-core" and case.fixture_feature else ""
        rows.append(f"1{package} v{version}|{features}")
    return ('\n'.join(rows) + '\n').encode()


class ShippingClosureTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        synthetic_root(self.root)
        self.cases = guard.selections(self.root)
        self.wallet = next(case for case in self.cases if case.name == "wallet-wasm")

    def test_fixed_selections_cover_release_matrix_recovery_and_every_fixture(self):
        targets = guard.desktop_targets(WORKFLOW.read_text())
        for target in targets:
            self.assertTrue(any(case.target == target and case.name.endswith("-operator") for case in self.cases))
            self.assertTrue(any(case.target == target and case.name.endswith("-default") for case in self.cases))
            backup = next(case for case in self.cases if case.target == target and case.name.endswith("-backup-file"))
            self.assertIn("native-ready-backup-file", backup.features)
        wallet = next(case for case in self.cases if case.name == "wallet-wasm-wow")
        self.assertIn("wallet-wow-spend-preparation", wallet.features)
        for case in (case for case in self.cases if case.name.endswith("-follower-recovery-product")):
            self.assertIn("browser-owned-follower-recovery" if case.target == guard.WASM else "basicswap-owned-follower-recovery", case.features)
            self.assertIn("wownero-wallet", case.required)
        for case in self.cases:
            argv = case.argv()
            self.assertIn("--locked", argv)
            self.assertIn("--offline", argv)
            self.assertIn("normal,build", argv)
            self.assertNotIn("--all-features", argv)
            self.assertNotIn("--depth", argv)
            self.assertIn("depth", argv)
            if case.name.endswith("-recovery-union"):
                self.assertIn("browser-owned-leader-recovery", case.features)
                self.assertTrue(all(not feature.endswith("-fixtures") for feature in case.features))
        for directory in guard.FIXTURES:
            self.assertTrue(any(case.name == "fixture-" + directory and case.fixture_feature for case in self.cases))

    def test_follower_product_selectors_are_explicit_and_require_the_shipping_curves(self):
        targets = {case.target for case in self.cases if case.name.endswith("-funded")}
        for target in targets:
            case = next(case for case in self.cases if case.name == "swap-" + target + "-follower-product")
            follower = "browser-owned-follower" if target == guard.WASM else "basicswap-owned-follower"
            funded = "browser-funded-leader" if target == guard.WASM else "basicswap-funded-leader"
            self.assertEqual(set(case.features), {funded, follower})
            self.assertTrue((guard.CURVES | {"wownero-wallet"}).issubset(case.required))
            self.assertTrue(all(not feature.endswith("-fixtures") for feature in case.features))

    def test_reverse_release_union_covers_native_and_wasm_with_its_complete_dependencies(self):
        targets = {case.target for case in self.cases if case.name.endswith("-funded")}
        for target in targets:
            case = next(case for case in self.cases if case.name == "swap-" + target + "-reverse-product")
            prefix = "browser-" if target == guard.WASM else "basicswap-"
            self.assertEqual(set(case.features), {prefix + "funded-leader", prefix + "owned-follower-recovery", prefix + "owned-reverse"})
            self.assertTrue((guard.CURVES | {"wownero-wallet"}).issubset(case.required))
            guard.inspect_graph(graph(case, self.root), case, self.root)
            with self.assertRaises(guard.Refusal):
                guard.inspect_graph(graph(case, self.root).replace((prefix + "owned-reverse").encode(), b"unreviewed"), case, self.root)

    def test_funded_graphs_cover_native_and_wasm_without_fixture_or_frost_waivers(self):
        native = {case.target for case in self.cases if case.name.endswith("-native-union")}
        for target in native:
            case = next(case for case in self.cases if case.name == "swap-" + target + "-funded")
            selector = "browser-funded-leader" if target == guard.WASM else "basicswap-funded-leader"
            self.assertIn(selector, case.features)
            self.assertTrue(guard.CURVES | {"wownero-wallet"} <= case.required)
            raw = graph(case, self.root)
            guard.inspect_graph(raw, case, self.root)
            without_wallet = b''.join(line for line in raw.splitlines(keepends=True) if b"1wownero-wallet " not in line)
            with self.assertRaises(guard.Refusal):
                guard.inspect_graph(without_wallet, case, self.root)
            with self.assertRaises(guard.Refusal):
                guard.inspect_graph(raw + b"1modular-frost v0.11.1|\n", case, self.root)
            with self.assertRaises(guard.Refusal):
                guard.inspect_graph(raw.replace(selector.encode(), (selector + "-fixtures").encode()), case, self.root)

    def test_root_and_required_closure_are_positive_even_without_bigint(self):
        for case in self.cases:
            receipt = guard.inspect_graph(graph(case, self.root), case, self.root)
            self.assertEqual(receipt["selection"], case.name)
        # Empty crypto observations are legitimate only for selected empty/default graphs.
        default = next(case for case in self.cases if case.name.startswith("swap-") and case.name.endswith("-default"))
        self.assertEqual(guard.inspect_graph(graph(default, self.root), default, self.root)["crypto"], [])

    def test_vulnerable_original_and_prerelease_bigint_refuse(self):
        # The original measured shipping graph reached this exact 0.5.5 package.
        original = graph(self.wallet, self.root)
        for version in ("0.5.5", "0.7.5", "0.7.6-rc.1", "0.7.6+unreviewed", "garbage"):
            with self.subTest(version=version):
                with self.assertRaises(guard.Refusal):
                    guard.inspect_graph(original.replace(b"crypto-bigint v0.7.7", ("crypto-bigint v" + version).encode()), self.wallet, self.root)

    def test_reachable_dormant_packages_and_multisig_features_refuse(self):
        raw = graph(self.wallet, self.root)
        for package in ("modular-frost", "frost-secp256k1", "ciphersuite", "dalek-ff-group", "minimal-ed448"):
            with self.subTest(package=package), self.assertRaises(guard.Refusal):
                guard.inspect_graph(raw + f"1{package} v0.1.0|\n".encode(), self.wallet, self.root)
        for feature in ("multisig", "experimental-multisig", "frost"):
            with self.subTest(feature=feature), self.assertRaises(guard.Refusal):
                guard.inspect_graph(raw + f"1wallet v0.1.0|{feature}\n".encode(), self.wallet, self.root)

    def test_compact_references_require_prior_exact_identity_and_no_children(self):
        raw = graph(self.wallet, self.root)
        repeated = b"1crypto-bigint v0.7.7| (*)\n"
        self.assertTrue(guard.inspect_graph(raw + repeated, self.wallet, self.root)["crypto"])
        for invalid in (b"1unseen v0.1.0| (*)\n", b"1crypto-bigint v0.7.6| (*)\n",
                        b"1crypto-bigint v0.7.7|other (*)\n", repeated + b"2child v0.1.0|\n"):
            with self.subTest(digest=guard.digest(invalid)), self.assertRaises(guard.Refusal):
                guard.inspect_graph(raw + invalid, self.wallet, self.root)

    def test_missing_empty_malformed_or_wrong_root_observation_refuses(self):
        valid = graph(self.wallet, self.root)
        variants = (b"", b"\xff\n", valid.rstrip(), b"not a dependency graph\n",
                    valid.replace(b"0smirk-wasm", b"0wrong-root", 1),
                    valid.replace(str(self.root).encode(), b"/wrong-source", 1),
                    valid.replace(b"1crypto-bigint", b"3crypto-bigint", 1),
                    valid + valid.splitlines(keepends=True)[0],
                    b''.join(line for line in valid.splitlines(keepends=True) if b"crypto-bigint" not in line),
                    valid.replace(b"k256 v0.14.0", b"k256 v0.13.4"),
                    valid.replace(b"elliptic-curve v0.14.1", b"elliptic-curve v0.13.8"))
        for raw in variants:
            with self.subTest(raw_digest=guard.digest(raw)), self.assertRaises(guard.Refusal):
                guard.inspect_graph(raw, self.wallet, self.root)

    def test_fixture_feature_and_product_boundary_refuse(self):
        fixture = next(case for case in self.cases if case.fixture_feature)
        raw = graph(fixture, self.root)
        with self.assertRaises(guard.Refusal):
            guard.inspect_graph(raw.replace(fixture.fixture_feature.encode(), b""), fixture, self.root)
        product = next(case for case in self.cases if case.name.endswith("-recovery-union"))
        raw = graph(product, self.root)
        with self.assertRaises(guard.Refusal):
            guard.inspect_graph(raw + b"1swap-core v0.1.0|browser-owned-leader-recovery-fixtures\n", product, self.root)

    def test_matrix_mutation_and_unknown_fixture_selector_refuse(self):
        raw = WORKFLOW.read_text()
        for changed in (raw.replace("--target universal-apple-darwin -- --locked", "--target universal-apple-darwin --features multisig -- --locked"),
                        raw.replace("rust_targets: x86_64-pc-windows-msvc", "rust_targets: future-target"),
                        raw.replace("rust_targets: x86_64-pc-windows-msvc", "rust_targets: ${{ inputs.target }}"),
                        raw.replace("rust_targets: x86_64-pc-windows-msvc", "other: x86_64-pc-windows-msvc")):
            with self.subTest(digest=guard.digest(changed.encode())), self.assertRaises(guard.Refusal):
                guard.desktop_targets(changed)
        directory = next(iter(guard.FIXTURES))
        path = self.root / "crates/swap-core/tests" / directory / "Cargo.toml"
        path.write_text(path.read_text().replace('default-features=false', 'default-features=true'))
        with self.assertRaises(guard.Refusal):
            guard.selections(self.root)

    def test_missing_or_extra_fixture_and_lock_refuse(self):
        fixture = next(case for case in self.cases if case.fixture_feature)
        lock = self.root / Path(fixture.manifest).parent / "Cargo.lock"
        raw = lock.read_bytes()
        lock.unlink()
        with self.assertRaises(guard.Refusal):
            guard.selections(self.root)
        lock.write_bytes(raw)
        write(self.root / "crates/swap-core/tests/wasm-unadmitted/Cargo.toml", '[package]\nname="other"\n')
        with self.assertRaises(guard.Refusal):
            guard.selections(self.root)

    def test_empty_or_malformed_lock_refuses_before_cargo(self):
        path = self.root / "Cargo.lock"
        for text in ("", "version=4\n", "[[package]\n", '[[package]]\nname="crypto-bigint"\nversion=7\n'):
            path.write_text(text)
            with self.subTest(digest=guard.digest(text.encode())), self.assertRaises(guard.Refusal):
                guard.qualify(self.root, lambda *args: self.fail("malformed lock reached Cargo"),
                              lambda root: {"source": "stable"})

    def test_malformed_manifest_refuses_without_cargo(self):
        path = self.root / self.wallet.manifest
        for text in ('[package\n', '[package]\nname="smirk-wasm"\nversion=3\n'):
            path.write_text(text)
            with self.assertRaises(guard.Refusal):
                guard.selections(self.root)

    def test_pins_bind_every_observation_and_separate_whole_lock_findings(self):
        cases = {tuple(case.argv()): case for case in self.cases}
        observed = []
        def observe(argv, root):
            observed.append(argv)
            return graph(cases[tuple(argv)], root)
        receipt = guard.qualify(self.root, observe, lambda root: {"fixed-source": "digest"})
        self.assertFalse(receipt["whole_lock_security_green"])
        self.assertTrue(any(item["version"] == "0.5.5" for item in receipt["whole_lock_old_bigint_findings"]))
        self.assertTrue(any(item["package"] == "modular-frost" and not item["shipping_admission"] for item in receipt["whole_lock_dormant_multisig_stack"]))
        self.assertTrue(all(result["graph_sha256"] for result in receipt["selections"]))
        state = iter(({"source": "before"}, {"source": "after"}))
        with self.assertRaises(guard.Refusal):
            guard.qualify(self.root, observe, lambda root: next(state))

    def test_final_receipt_rechecks_inputs_after_lock_report(self):
        cases = {tuple(case.argv()): case for case in self.cases}
        calls = []
        def inventory(root):
            calls.append(True)
            return {"source": "before" if len(calls) <= 1 + len(cases) else "changed"}
        with self.assertRaises(guard.Refusal):
            guard.qualify(self.root, lambda argv, root: graph(cases[tuple(argv)], root), inventory)

    def test_snapshot_missing_malformed_inventory_and_actual_mutation_refuse(self):
        for raw in (b"", b"Cargo.lock", b"\xff\0", b"../outside.rs\0"):
            with self.subTest(digest=guard.digest(raw)), self.assertRaises(guard.Refusal):
                guard.snapshot(self.root, lambda argv, root: raw)
        for path in (".gitea/workflows/ci.yml", "scripts/check-shipping-crypto-closure.py", "scripts/tests/test_shipping_crypto_closure.py"):
            write(self.root / path, "synthetic source")
        write(self.root / "src.rs", "before")
        inventory = b"Cargo.toml\0Cargo.lock\0packages/desktop/src-tauri/Cargo.lock\0src.rs\0"
        before = guard.snapshot(self.root, lambda argv, root: inventory)
        write(self.root / "src.rs", "after")
        self.assertNotEqual(before, guard.snapshot(self.root, lambda argv, root: inventory))

    def test_process_timeout_bound_and_failure_never_dump_payload(self):
        marker = "synthetic-private-payload-never-echo"
        commands = (([sys.executable, "-c", "import time; time.sleep(5)"], {"timeout": 0.05}),
                    ([sys.executable, "-c", "print('x'*2048)"], {"output_limit": 64}),
                    ([sys.executable, "-c", "import sys; sys.stderr.write('" + marker + "');sys.exit(2)"], {}))
        for argv, options in commands:
            with self.subTest(argv_digest=guard.digest(str(argv).encode())):
                with self.assertRaises(guard.Refusal) as caught:
                    guard.bounded(argv, self.root, **options)
                self.assertNotIn(marker, str(caught.exception))

    def test_unknown_cli_selector_refuses_before_observation(self):
        result = subprocess.run([sys.executable, str(SCRIPT), "--features", "multisig"], capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b"")


if __name__ == "__main__":
    unittest.main()
