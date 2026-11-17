#!/usr/bin/env python3
"""Qualify only the fixed release normal/build graphs, never whole-lock security."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import time
import tomllib
from dataclasses import dataclass

WASM = "wasm32-unknown-unknown"
# A ceiling, not the execution matrix. Execution targets come from desktop-build.yml.
DESKTOP_CEILING = frozenset({"aarch64-apple-darwin", "x86_64-apple-darwin",
                             "x86_64-unknown-linux-gnu", "x86_64-pc-windows-msvc"})
FIXTURES = {
    "wasm-dleag-arithmetic": ("basicswap-dleag-arithmetic-wasm-fixture", "basicswap-dleag-proof-fixtures"),
    "wasm-dleag-primitives": ("basicswap-dleag-primitives-wasm-fixture", "basicswap-dleag-fixtures"),
    "wasm-native-follower": ("basicswap-native-follower-wasm-fixture", "basicswap-native-follower-fixtures"),
    "wasm-native-leader-recovery": ("basicswap-native-leader-recovery-wasm-fixture", "basicswap-native-leader-recovery-fixtures"),
    "wasm-native-leader": ("basicswap-native-leader-wasm-fixture", "basicswap-native-leader-fixtures"),
    "wasm-native-lock-spend": ("basicswap-native-lock-spend-wasm-fixture", "basicswap-native-lock-spend-fixtures"),
    "wasm-native-refund": ("basicswap-native-refund-wasm-fixture", "basicswap-native-refund-fixtures"),
    "wasm-otves-arithmetic": ("basicswap-otves-arithmetic-wasm-fixture", "basicswap-otves-fixtures"),
    "wasm-own-offer": ("basicswap-own-offer-wasm-fixture", "basicswap-own-offer-fixtures"),
    "wasm-proof-verification": ("basicswap-verification-wasm-smoke", "basicswap-proof-verification"),
    "wasm-protocol-vault-async": ("basicswap-protocol-vault-async-wasm-fixture", "basicswap-protocol-vault-async-fixtures"),
}
CURVES = frozenset({"k256", "elliptic-curve", "crypto-bigint"})
FORBIDDEN = frozenset({"ciphersuite", "dalek-ff-group", "minimal-ed448"})
MAX_OUTPUT = 16 * 1024 * 1024
MAX_ERROR = 128 * 1024
DEADLINE = 90
PACKAGE_VERSION = re.compile(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$")
VERSION = re.compile(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
LINE = re.compile(r"^(0|[1-9][0-9]*)([A-Za-z0-9_-]+) v([^ |]+)(?: \(([^|\r\n]+)\))?\|([A-Za-z0-9_+.,/-]*)( \(\*\))?$")


class Parser(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, "shipping crypto closure refused: unadmitted command-line option\n")


class Refusal(Exception):
    """Safe bounded diagnosis; subprocess output never enters the message."""


def digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def read_file(path: Path, maximum: int = 16 * 1024 * 1024) -> bytes:
    if path.is_symlink() or not path.is_file():
        raise Refusal("required source input is missing or a symlink: " + path.name)
    with path.open("rb") as stream:
        raw = stream.read(maximum + 1)
    if len(raw) > maximum:
        raise Refusal("source input exceeds bound: " + path.name)
    return raw


def manifest(root: Path, relative: str, package: str) -> dict:
    if not (root / relative).resolve().is_relative_to(root.resolve()):
        raise Refusal("manifest escaped source root: " + relative)
    try:
        value = tomllib.loads(read_file(root / relative).decode("utf-8"))
    except (ValueError, UnicodeError) as error:
        raise Refusal("malformed manifest: " + relative) from error
    if not isinstance(value.get("package"), dict) or value["package"].get("name") != package:
        raise Refusal("expected package identity differs: " + relative)
    if not isinstance(value["package"].get("version"), str) or not VERSION.fullmatch(value["package"]["version"]):
        raise Refusal("expected root package version is malformed: " + relative)
    if not isinstance(value.get("features", {}), dict):
        raise Refusal("root feature inventory is malformed: " + relative)
    return value


def desktop_targets(raw: str) -> tuple[str, ...]:
    # Deliberately accepts the existing literal matrix shape only. YAML aliases,
    # expressions and future matrix forms require an explicit guard review.
    lines = raw.splitlines()
    starts = [i for i, line in enumerate(lines) if line == "  build:"]
    if len(starts) != 1 or "\t" in raw:
        raise Refusal("desktop build job is missing, duplicated or nonliteral")
    start = starts[0] + 1
    end = next((i for i in range(start, len(lines)) if re.match(r"^  [^ #].*:", lines[i])), len(lines))
    job = lines[start:end]
    for key in ("    strategy:", "      matrix:", "        include:"):
        if job.count(key) != 1:
            raise Refusal("desktop release matrix shape is not the admitted literal include")
    start = job.index("        include:") + 1
    end = next((i for i in range(start, len(job)) if job[i].strip() and not job[i].lstrip().startswith("#") and len(job[i]) - len(job[i].lstrip()) <= 8), len(job))
    rows: list[dict] = []
    for line in job[start:end]:
        if re.fullmatch(r"          - runner: [A-Za-z0-9_-]+", line):
            rows.append({})
        elif re.match(r"\s*rust_targets:", line):
            match = re.fullmatch(r"            rust_targets: ([a-z0-9_,-]+)", line)
            if not rows or not match or "rust_targets" in rows[-1]:
                raise Refusal("desktop rust_targets is missing, duplicated or nonliteral")
            rows[-1]["rust_targets"] = match[1].split(",")
        elif re.match(r"\s*(args|target):", line):
            match = re.fullmatch(r"            (args|target): (.+)", line)
            if not rows or not match or match[1] in rows[-1]:
                raise Refusal("desktop build selector is missing or duplicated")
            if match[1] == "args":
                argument = re.fullmatch(r"'--features native-ready-backup-file --target ([a-z0-9_-]+) -- --locked'", match[2])
                if not argument:
                    raise Refusal("desktop build uses an unadmitted feature or argument selector")
                rows[-1]["args"] = argument[1]
            else:
                if not re.fullmatch(r"[a-z0-9_-]+", match[2]):
                    raise Refusal("desktop bundle target is nonliteral")
                rows[-1]["target"] = match[2]
        elif re.match(r"          -", line):
            raise Refusal("desktop release row shape is unknown")
    for row in rows:
        if set(row) != {"rust_targets", "args", "target"} or row["args"] != row["target"]:
            raise Refusal("desktop literal release selector is incomplete")
        expected = sorted(value for value in DESKTOP_CEILING if value.endswith("-apple-darwin")) if row["target"] == "universal-apple-darwin" else [row["target"]]
        if sorted(row["rust_targets"]) != expected:
            raise Refusal("desktop release arguments disagree with rust_targets")
    targets = [target for row in rows for target in row["rust_targets"]]
    if not rows or any(not row["rust_targets"] for row in rows) or len(set(targets)) != len(targets) or set(targets) != DESKTOP_CEILING:
        raise Refusal("desktop rust_targets differs from the admitted target ceiling")
    return tuple(targets)


@dataclass(frozen=True)
class Selection:
    name: str
    manifest: str
    package: str
    version: str
    target: str
    features: tuple[str, ...] = ()
    required: frozenset[str] = frozenset()
    fixture_feature: str | None = None

    def argv(self) -> list[str]:
        command = ["cargo", "+1.97.1", "tree", "--locked", "--offline", "--manifest-path", self.manifest,
                   "--package", self.package, "--target", self.target, "--edges", "normal,build",
                   "--prefix", "depth", "--color", "never", "--format", "{p}|{f}"]
        if self.features:
            command += ["--features", ",".join(self.features)]
        return command


def selections(root: Path) -> tuple[Selection, ...]:
    workflow = read_file(root / ".gitea/workflows/desktop-build.yml", 256 * 1024).decode("utf-8")
    targets = desktop_targets(workflow)
    result: list[Selection] = []
    def add(name: str, path: str, package: str, target: str, features=(), required=frozenset(), fixture=None):
        value = manifest(root, path, package)
        for feature in features:
            if feature not in value.get("features", {}):
                raise Refusal("admitted product selector is missing: " + feature)
        read_file(root / Path(path).parent / "Cargo.lock")
        result.append(Selection(name, path, package, value["package"]["version"], target, features, required, fixture))
    # Workspace members share the root lock rather than a per-member lock.
    def member(name: str, package: str, path: str, target: str, features=(), required=frozenset()):
        value = manifest(root, path, package)
        if any(feature not in value.get("features", {}) for feature in features):
            raise Refusal("admitted native recovery selector is missing")
        read_file(root / "Cargo.lock")
        result.append(Selection(name, path, package, value["package"]["version"], target, features, required))
    member("wallet-wasm", "smirk-wasm", "crates/smirk-wasm/Cargo.toml", WASM, required=CURVES | {"grin-ext", "wownero-ed25519"})
    member("wallet-wasm-wow", "smirk-wasm", "crates/smirk-wasm/Cargo.toml", WASM, ("wallet-wow-spend-preparation",), CURVES | {"grin-ext", "wownero-ed25519"})
    for target in targets:
        for mode, features, required in (("default", (), frozenset({"tauri"})),
                                         ("backup-file", ("native-ready-backup-file",), frozenset({"tauri"})),
                                         ("operator", ("local-swap-operator",), CURVES | {"tauri", "basicswap-desktop-engine", "swap-core"})):
            add("desktop-" + target + "-" + mode, "packages/desktop/src-tauri/Cargo.toml", "smirk-desktop", target, features, required)
    native_targets = tuple(target for target in targets if target.startswith("aarch64-") or target.endswith("-linux-gnu")) + (WASM,)
    for target in native_targets:
        member("swap-" + target + "-default", "swap-core", "crates/swap-core/Cargo.toml", target)
        for suffix, features in (("native-union", ("basicswap-native-lock-spend", "browser-owned-leader-continuation")),
                                 ("recovery-union", ("basicswap-native-lock-spend", "browser-owned-leader-continuation", "browser-owned-leader-recovery"))):
            member("swap-" + target + "-" + suffix, "swap-core", "crates/swap-core/Cargo.toml", target, features, CURVES)
        funded = "browser-funded-leader" if target == WASM else "basicswap-funded-leader"
        member("swap-" + target + "-funded", "swap-core", "crates/swap-core/Cargo.toml", target,
               (funded,), CURVES | {"wownero-wallet"})
        follower = "browser-owned-follower" if target == WASM else "basicswap-owned-follower"
        member("swap-" + target + "-follower-product", "swap-core", "crates/swap-core/Cargo.toml", target,
               (funded, follower), CURVES | {"wownero-wallet"})
        follower_recovery = "browser-owned-follower-recovery" if target == WASM else "basicswap-owned-follower-recovery"
        member("swap-" + target + "-follower-recovery-product", "swap-core", "crates/swap-core/Cargo.toml", target,
               (funded, follower_recovery), CURVES | {"wownero-wallet"})
        reverse = "browser-owned-reverse" if target == WASM else "basicswap-owned-reverse"
        member("swap-" + target + "-reverse-product", "swap-core", "crates/swap-core/Cargo.toml", target,
               (funded, follower_recovery, reverse), CURVES | {"wownero-wallet"})
    actual = {path.parent.name for path in (root / "crates/swap-core/tests").glob("wasm-*/Cargo.toml")}
    if actual != set(FIXTURES):
        raise Refusal("standalone WASM fixture inventory is missing or unadmitted")
    for directory, (package, feature) in FIXTURES.items():
        path = "crates/swap-core/tests/" + directory + "/Cargo.toml"
        value = manifest(root, path, package)
        dependencies = value.get("dependencies", {})
        if not isinstance(dependencies, dict):
            raise Refusal("fixture dependency inventory is malformed: " + directory)
        dependency = dependencies.get("swap-core", {})
        if dependency != {"path": "../..", "default-features": False, "features": [feature]} or value.get("workspace") != {}:
            raise Refusal("standalone fixture selector or workspace differs: " + directory)
        add("fixture-" + directory, path, package, WASM, required=CURVES | {"swap-core"}, fixture=feature)
    return tuple(result)


def bounded(argv: list[str], root: Path, timeout=DEADLINE, output_limit=MAX_OUTPUT) -> bytes:
    with tempfile.TemporaryFile() as output, tempfile.TemporaryFile() as errors:
        try:
            process = subprocess.Popen(argv, cwd=root, stdin=subprocess.DEVNULL, stdout=output,
                                       stderr=errors, start_new_session=(os.name == "posix"))
        except OSError as error:
            raise Refusal("locked Cargo observer could not start (OS errno " + str(error.errno) + ")") from error
        end = time.monotonic() + timeout
        failure = None
        try:
            while process.poll() is None:
                if os.fstat(output.fileno()).st_size > output_limit or os.fstat(errors.fileno()).st_size > MAX_ERROR:
                    failure = "locked Cargo observer exceeded output bound"
                    break
                if time.monotonic() >= end:
                    failure = "locked Cargo observer exceeded deadline"
                    break
                time.sleep(0.02)
        finally:
            if process.poll() is None:
                if os.name == "posix":
                    try:
                        os.killpg(process.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                else:
                    process.kill()
                process.wait(timeout=5)
        if failure:
            raise Refusal(failure)
        if os.fstat(output.fileno()).st_size > output_limit or os.fstat(errors.fileno()).st_size > MAX_ERROR:
            raise Refusal("locked Cargo observer exceeded output bound")
        if process.returncode:
            errors.seek(0)
            diagnostic = errors.read(MAX_ERROR).lower()
            cause = "unavailable diagnosis; subprocess output withheld"
            if b"lock file" in diagnostic and (b"--locked" in diagnostic or b"needs to be updated" in diagnostic):
                cause = "locked resolution requires a lock update"
            elif b"offline" in diagnostic and any(value in diagnostic for value in (b"download", b"no matching package", b"http request")):
                cause = "offline dependency cache is incomplete"
            elif b"feature" in diagnostic and (b"does not have" in diagnostic or b"does not contain" in diagnostic):
                cause = "selected Cargo feature is unavailable"
            elif b"failed to select a version" in diagnostic:
                cause = "Cargo dependency version resolution failed"
            raise Refusal("locked/source observer exited " + str(process.returncode) + ": " + cause)
        output.seek(0)
        return output.read(output_limit + 1)


def stable_version(value: str) -> tuple[int, int, int]:
    match = VERSION.fullmatch(value)
    if match is None:
        raise Refusal("reachable crypto version is noncanonical or prerelease")
    return tuple(int(part) for part in match.groups())


def inspect_graph(raw: bytes, case: Selection, root: Path) -> dict:
    if not raw or len(raw) > MAX_OUTPUT:
        raise Refusal("dependency graph is empty or exceeds bound: " + case.name)
    try:
        text = raw.decode("utf-8")
    except UnicodeError as error:
        raise Refusal("dependency graph is not UTF-8: " + case.name) from error
    if not text.endswith("\n"):
        raise Refusal("dependency graph has an incomplete final record: " + case.name)
    packages = set()
    crypto = set()
    previous_depth = 0
    previous_reference = False
    definitions = set()
    root_features = set()
    fixture_features = set()
    for number, line in enumerate(text.splitlines()):
        match = LINE.fullmatch(line)
        if match is None:
            raise Refusal("dependency graph record is malformed: " + case.name)
        depth, package, version, source, feature_text, reference = match.groups()
        depth = int(depth)
        if not PACKAGE_VERSION.fullmatch(version):
            raise Refusal("dependency package version is malformed: " + case.name)
        feature_values = feature_text.split(",") if feature_text else []
        if any(not value for value in feature_values) or len(set(feature_values)) != len(feature_values):
            raise Refusal("dependency feature inventory is malformed: " + case.name)
        features = set(feature_values)
        key = (package, version, source, tuple(feature_values))
        if reference and key not in definitions:
            raise Refusal("dependency graph reference has no complete prior definition: " + case.name)
        if previous_reference and depth > previous_depth:
            raise Refusal("dependency graph reference has unexpected children: " + case.name)
        if not reference:
            definitions.add(key)
        if (number == 0 and depth != 0) or (number > 0 and (depth == 0 or depth > previous_depth + 1)):
            raise Refusal("dependency graph hierarchy is incomplete: " + case.name)
        if number == 0:
            expected = str((root / case.manifest).parent.resolve())
            if package != case.package or version != case.version or source != expected:
                raise Refusal("dependency graph root identity differs: " + case.name)
            root_features = features
        if source and source.startswith("/") and not Path(source).resolve().is_relative_to(root.resolve()):
            raise Refusal("dependency source escaped the pinned repository: " + case.name)
        if package in FORBIDDEN or "frost" in package.lower() or any("multisig" in value.lower() or "frost" in value.lower() for value in features):
            raise Refusal("unadmitted multisig/FROST dependency is reachable: " + case.name)
        if package == "crypto-bigint" and stable_version(version) < (0, 7, 6):
            raise Refusal("vulnerable crypto-bigint is reachable: " + case.name)
        if package == "k256" and stable_version(version) != (0, 14, 0):
            raise Refusal("unadmitted k256 version is reachable: " + case.name)
        if package == "elliptic-curve" and stable_version(version) != (0, 14, 1):
            raise Refusal("unadmitted elliptic-curve version is reachable: " + case.name)
        if package in CURVES:
            crypto.add(package + "@" + version)
        if package == "swap-core":
            fixture_features |= features
        previous_depth = depth
        previous_reference = bool(reference)
        packages.add(package)
    if not case.required <= packages or not set(case.features) <= root_features:
        raise Refusal("required dependency or selected root feature is missing: " + case.name)
    if case.fixture_feature and case.fixture_feature not in fixture_features:
        raise Refusal("standalone fixture feature is missing: " + case.name)
    if not case.fixture_feature and any(value.endswith("-fixtures") for value in root_features | fixture_features):
        raise Refusal("test-only fixture feature reached a product selection: " + case.name)
    return {"selection": case.name, "target": case.target, "features": list(case.features),
            "package_names": len(packages), "crypto": sorted(crypto),
            "graph_sha256": digest(text.replace(str(root.resolve()), "$ROOT").encode())}


def snapshot(root: Path, observe=bounded) -> dict[str, str]:
    raw = observe(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], root)
    try:
        names = raw.decode("utf-8").split("\0")
    except UnicodeError as error:
        raise Refusal("source inventory is malformed") from error
    if not raw or not raw.endswith(b"\0"):
        raise Refusal("source inventory is empty or incomplete")
    paths = {name for name in names if name and (name.endswith(".rs") or Path(name).name in
             {"Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "config.toml", "config"})}
    paths |= {".gitea/workflows/desktop-build.yml", ".gitea/workflows/ci.yml",
              "scripts/check-shipping-crypto-closure.py", "scripts/tests/test_shipping_crypto_closure.py"}
    # Local Cargo config may be ignored by Git; it is still an effective input.
    for directory in [root, root / "packages/desktop/src-tauri"] + [root / "crates/swap-core/tests" / name for name in FIXTURES]:
        for name in ("config", "config.toml"):
            path = directory / ".cargo" / name
            if path.exists() or path.is_symlink():
                paths.add(path.relative_to(root).as_posix())
    if not {"Cargo.toml", "Cargo.lock", "packages/desktop/src-tauri/Cargo.lock"} <= paths:
        raise Refusal("source inventory omitted required lock or manifest")
    result = {}
    for name in sorted(paths):
        path = Path(name)
        if path.is_absolute() or ".." in path.parts:
            raise Refusal("source inventory escaped the repository")
        if not (root / path).resolve().is_relative_to(root.resolve()):
            raise Refusal("source input escaped the repository")
        result[name] = digest(read_file(root / path))
    return result


def whole_lock_findings(root: Path) -> dict[str, list[dict]]:
    # Visibility only, deliberately not a whole-lock advisory pass or waiver.
    findings = []
    dormant_stack = []
    for path in ("Cargo.lock", "packages/desktop/src-tauri/Cargo.lock") + tuple("crates/swap-core/tests/" + name + "/Cargo.lock" for name in FIXTURES):
        try:
            lock = tomllib.loads(read_file(root / path).decode())
        except (ValueError, UnicodeError) as error:
            raise Refusal("lock inventory is malformed: " + path) from error
        if not isinstance(lock.get("package"), list) or not lock["package"]:
            raise Refusal("lock package inventory is missing: " + path)
        for package in lock["package"]:
            if not isinstance(package, dict):
                raise Refusal("lock package record is malformed: " + path)
            name, version = package.get("name"), package.get("version")
            if not isinstance(name, str) or not isinstance(version, str):
                raise Refusal("lock package identity is malformed: " + path)
            if name == "crypto-bigint" and (not VERSION.fullmatch(version) or stable_version(version) < (0, 7, 6)):
                findings.append({"lock": path, "package": name, "version": version, "shipping_admission": False})
            if name in FORBIDDEN or "frost" in name.lower():
                dormant_stack.append({"lock": path, "package": name, "version": version, "shipping_admission": False})
    return {"old_bigint": findings, "multisig_stack": dormant_stack}


def qualify(root: Path, observe=bounded, inventory=snapshot) -> dict:
    before = inventory(root)
    cases = selections(root)
    whole_lock_findings(root)  # Reject malformed/empty lock input before Cargo.
    results = []
    for case in cases:
        try:
            raw = observe(case.argv(), root)
        except Refusal as error:
            raise Refusal(case.name + ": " + str(error)) from error
        if inventory(root) != before:
            raise Refusal("source or lock changed during dependency observation")
        results.append(inspect_graph(raw, case, root))
    findings = whole_lock_findings(root)
    if inventory(root) != before:
        raise Refusal("source or lock changed before closure receipt")
    return {"schema": 1, "status": "admitted_shipping_and_fixture_graphs_pass", "edges": ["normal", "build"],
            "input_sha256": digest(json.dumps(before, sort_keys=True).encode()), "inputs": before,
            "selections": results, "whole_lock_security_green": False,
            "whole_lock_old_bigint_findings": findings["old_bigint"],
            "whole_lock_dormant_multisig_stack": findings["multisig_stack"],
            "limits": "Dependency closure only. No build, runtime, funding or activation qualification; dormant dev/FROST stays unqualified."}


def main() -> int:
    parser = Parser(description=__doc__)
    parser.add_argument("--inputs-only", action="store_true", help="cheap admission only; never reports graph qualification")
    arguments = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    try:
        if arguments.inputs_only:
            selections(root)
            whole_lock_findings(root)
            receipt = {"status": "inputs_admitted_only", "shipping_graphs_qualified": False}
        else:
            receipt = qualify(root)
        encoded = json.dumps(receipt, sort_keys=True, separators=(",", ":"))
        if len(encoded.encode()) > 1024 * 1024:
            raise Refusal("metadata receipt exceeds output bound")
        print(encoded)
        return 0
    except (Refusal, OSError, UnicodeError) as error:
        # Refusal text is authored locally. OSError may contain foreign path data.
        message = str(error) if isinstance(error, Refusal) else "required source input read failed (OS errno " + str(getattr(error, "errno", None)) + ")"
        print("shipping crypto closure refused: " + message, file=__import__("sys").stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
