//! Deterministic, offline compilation of pinned source with reviewed defensive guards.
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, env, fs, path::Path};

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn checked_path(path: &str) {
    assert!(
        Path::new(path)
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_))),
        "non-relative vendor path: {path}"
    );
}

fn copy_vendor(source: &Path, output: &Path) -> Vec<String> {
    let manifest: serde_json::Value = serde_json::from_slice(
        &fs::read(source.join("SOURCE_MANIFEST.json")).expect("read vendor manifest"),
    )
    .expect("parse vendor manifest");
    let mut contents = Vec::new();
    for (name, entry) in manifest["files"].as_object().expect("vendor files") {
        checked_path(name);
        let bytes = fs::read(source.join(name)).expect("read pinned vendor file");
        assert_eq!(
            Some(bytes.len() as u64),
            entry["bytes"].as_u64(),
            "vendor size changed: {name}"
        );
        assert_eq!(
            digest(&bytes),
            entry["sha256"].as_str().expect("vendor digest"),
            "vendor hash changed: {name}"
        );
        let dest = output.join(name);
        fs::create_dir_all(dest.parent().expect("vendor parent"))
            .expect("create vendor output directory");
        fs::write(dest, &bytes).expect("copy verified vendor source");
        if name.ends_with(".c") || name.ends_with(".h") {
            contents.push(String::from_utf8(bytes).expect("UTF-8 C source"));
        }
    }
    contents
}

fn range(value: &str, marker: char) -> (usize, usize) {
    let value = value.strip_prefix(marker).expect("patch range marker");
    let (line, count) = value.split_once(',').unwrap_or((value, "1"));
    (
        line.parse().expect("patch line"),
        count.parse().expect("patch count"),
    )
}

/// Apply unified hunks at their exact positions, with no context search or fuzz.
fn patch_file(original: &str, hunks: &[&str]) -> String {
    assert!(
        original.ends_with('\n'),
        "vendor file missing final newline"
    );
    let source: Vec<&str> = original.lines().collect();
    let mut output: Vec<&str> = Vec::new();
    let mut cursor = 0;
    let mut index = 0;
    while index < hunks.len() {
        let header = hunks[index];
        let fields: Vec<&str> = header.split_whitespace().collect();
        assert!(
            fields.len() >= 4 && fields[0] == "@@" && fields[3] == "@@",
            "invalid unified hunk header"
        );
        let (old_line, old_count) = range(fields[1], '-');
        let (new_line, new_count) = range(fields[2], '+');
        let start = if old_count == 0 {
            old_line
        } else {
            old_line.checked_sub(1).expect("old hunk origin")
        };
        assert!(
            start >= cursor && start <= source.len(),
            "out-of-order or out-of-bounds patch hunk"
        );
        output.extend_from_slice(&source[cursor..start]);
        cursor = start;
        let new_start = if new_count == 0 {
            new_line
        } else {
            new_line.checked_sub(1).expect("new hunk origin")
        };
        assert_eq!(output.len(), new_start, "new patch hunk origin mismatch");
        index += 1;
        let mut removed = 0;
        let mut added = 0;
        while index < hunks.len() && !hunks[index].starts_with("@@ ") {
            let line = hunks[index];
            let text = line.get(1..).expect("empty patch line");
            match line.as_bytes()[0] {
                b' ' | b'-' => {
                    assert_eq!(
                        source.get(cursor),
                        Some(&text),
                        "patch context mismatch at source line {}",
                        cursor + 1
                    );
                    cursor += 1;
                    removed += 1;
                    if line.as_bytes()[0] == b' ' {
                        output.push(text);
                        added += 1;
                    }
                }
                b'+' => {
                    output.push(text);
                    added += 1;
                }
                _ => panic!("unsupported patch record"),
            }
            index += 1;
        }
        assert_eq!(
            (removed, added),
            (old_count, new_count),
            "patch hunk size mismatch"
        );
    }
    assert!(index > 0, "patch contains no hunks");
    output.extend_from_slice(&source[cursor..]);
    output.join("\n") + "\n"
}

fn apply_guards(output: &Path) {
    let manifest: serde_json::Value = serde_json::from_slice(
        &fs::read("verification/guards-manifest.json").expect("read reviewed guards manifest"),
    )
    .expect("parse guards manifest");
    let expected = ["src/secp256k1.c", "src/modules/dleag/main_impl.h"];
    let files = manifest["files"].as_array().expect("guard files");
    assert_eq!(
        files.len(),
        expected.len(),
        "unexpected guard manifest scope"
    );
    let patch =
        fs::read_to_string("verification/guards.patch").expect("read reviewed guards patch");
    assert!(patch.ends_with('\n'), "guard patch missing final newline");
    assert_eq!(
        digest(patch.as_bytes()),
        manifest["patch_sha256"]
            .as_str()
            .expect("guard patch digest"),
        "guard patch digest mismatch"
    );
    let lines: Vec<&str> = patch.lines().collect();
    let mut index = 0;
    let mut seen = BTreeSet::new();
    while index < lines.len() {
        let name = lines[index]
            .strip_prefix("--- a/")
            .expect("patch old file header");
        assert!(
            expected.contains(&name) && seen.insert(name),
            "unreviewed or duplicate guard patch path: {name}"
        );
        assert_eq!(
            lines.get(index + 1).copied(),
            Some(format!("+++ b/{name}").as_str()),
            "patch new file header"
        );
        index += 2;
        let start = index;
        while index < lines.len() && !lines[index].starts_with("--- a/") {
            index += 1;
        }
        let entry = files
            .iter()
            .find(|entry| entry["path"].as_str() == Some(name))
            .expect("guard manifest path");
        let original = fs::read_to_string(output.join(name)).expect("read output source copy");
        assert_eq!(
            digest(original.as_bytes()),
            entry["original_sha256"]
                .as_str()
                .expect("guard before hash"),
            "guard before hash mismatch: {name}"
        );
        let patched = patch_file(&original, &lines[start..index]);
        assert_eq!(
            digest(patched.as_bytes()),
            entry["guarded_sha256"].as_str().expect("guard after hash"),
            "guard after hash mismatch: {name}"
        );
        fs::write(output.join(name), patched).expect("write guarded output copy");
    }
    assert!(
        expected.iter().all(|name| seen.contains(name)),
        "missing reviewed guard patch"
    );
}

fn namespace(contents: &[String], output: &Path) {
    let mut identifiers = BTreeSet::new();
    for text in contents {
        for token in text.split(|c: char| !c.is_ascii_alphanumeric() && c != '_') {
            if [
                "secp256k1_",
                "ed25519_",
                "ecdsaotves_",
                "crypto_",
                "ge25519_",
                "fe25519_",
                "sc25519_",
                "sodium_",
                "ristretto255_",
            ]
            .iter()
            .any(|prefix| token.starts_with(prefix))
                || token == "reverse32"
                || token == "dleag_sig_message"
            {
                identifiers.insert(token);
            }
        }
    }
    let mut header =
        String::from("/* Generated namespace for every pinned public C identifier. */\n");
    for name in identifiers {
        header.push_str(&format!("#define {name} smirk_basicswap_{name}\n"));
    }
    fs::write(output.join("namespace.h"), header).expect("write generated namespace");
}

pub fn build() {
    println!("cargo:rerun-if-changed=vendor/basicswap-secp256k1");
    println!("cargo:rerun-if-changed=verification");
    let output = std::path::PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR"))
        .join("basicswap-verified-source");
    if output.exists() {
        fs::remove_dir_all(&output).expect("remove previous owned verifier output");
    }
    let contents = copy_vendor(Path::new("vendor/basicswap-secp256k1"), &output);
    apply_guards(&output);
    namespace(&contents, &output);
    let mut compiler = cc::Build::new();
    compiler
        .include(output.join("include"))
        .include(output.join("src"))
        .flag("-include")
        .flag(output.join("namespace.h").to_str().expect("namespace path"))
        .flag_if_supported("-std=c99")
        .flag_if_supported("-fvisibility=hidden")
        .define("USE_FORCE_WIDEMUL_INT64", "1")
        .define("ECMULT_WINDOW_SIZE", "15")
        .define("COMB_BLOCKS", "43")
        .define("COMB_TEETH", "6")
        .file(output.join("src/secp256k1.c"))
        .file(output.join("src/precomputed_ecmult.c"))
        .file(output.join("src/precomputed_ecmult_gen.c"))
        .file("verification/verify.c");
    for module in ["RECOVERY", "GENERATOR", "ED25519", "DLEAG", "ECDSAOTVES"] {
        compiler.define(&format!("ENABLE_MODULE_{module}"), "1");
    }
    if env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("wasm32") {
        // Apple's ar creates a BSD archive without a usable WASM symbol index.
        // Prefer rustup's installed LLVM tools; otherwise require llvm-ar on PATH.
        let rustc = env::var_os("RUSTC").expect("RUSTC");
        let sysroot = std::process::Command::new(rustc)
            .args(["--print", "sysroot"])
            .output()
            .expect("query installed Rust sysroot");
        assert!(sysroot.status.success(), "Rust sysroot query failed");
        let sysroot = String::from_utf8(sysroot.stdout).expect("UTF-8 Rust sysroot");
        let llvm_ar = Path::new(sysroot.trim())
            .join("lib/rustlib")
            .join(env::var("HOST").expect("HOST"))
            .join("bin/llvm-ar");
        if llvm_ar.is_file() {
            compiler.archiver(llvm_ar);
        } else {
            compiler.archiver("llvm-ar");
        }
        compiler
            .include("verification/wasm-sysroot")
            .include("../secp256k1zkp/wasm-sysroot")
            .define("USE_EXTERNAL_DEFAULT_CALLBACKS", "1")
            .define("strlen", "smirk_basicswap_strlen")
            .flag("-ffreestanding")
            .flag("-fno-builtin")
            .file("verification/wasm.c");
    }
    compiler.warnings(false).compile("smirk_basicswap_verifier");
}
