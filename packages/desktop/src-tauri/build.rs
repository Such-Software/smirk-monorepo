fn main() {
    #[cfg(feature = "local-swap-engine")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/local_swap/connected_owner.c");
        cc::Build::new()
            .file("src/local_swap/connected_owner.c")
            .warnings_into_errors(true)
            .compile("smirk_local_swap_connected_owner");
    }
    #[cfg(feature = "native-ready-backup-file")]
    backup_format();
    // This namespace does not change the application's existing command ACL.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .plugin(
                "native-ready-backup",
                tauri_build::InlinedPlugin::new().commands(&["save_readback", "cancel_readback"]),
            )
            .plugin(
                "private-transport",
                tauri_build::InlinedPlugin::new().commands(&[
                    "status",
                    "probe_local",
                    "enable_managed",
                    "adopt",
                    "disable",
                    "set_routes",
                    "fetch",
                    "ws_open",
                    "ws_send",
                    "ws_close",
                ]),
            )
            .plugin(
                "native-first-leader",
                tauri_build::InlinedPlugin::new().commands(&[
                    "begin_enrollment",
                    "check_enrollment",
                    "close_enrollment",
                ]),
            ),
    )
    .expect("desktop command permission generation failed");
}

#[cfg(feature = "native-ready-backup-file")]
fn backup_format() {
    use std::{env, fs, path::PathBuf};
    let cap = "../../core/src/swaps/basicswap/settlement-backup-format.ts";
    let codec = "../../core/src/swaps/basicswap/settlement-backup.ts";
    for source in [cap, codec] {
        println!("cargo:rerun-if-changed={source}");
    }
    let text = fs::read_to_string(cap).expect("backup size owner is unavailable");
    let expression = text
        .lines()
        .find_map(|line| line.strip_prefix("export const MAX_NATIVE_SETTLEMENT_BACKUP_BYTES = "))
        .and_then(|value| value.strip_suffix(';'))
        .expect("backup size owner is not the admitted constant form");
    let maximum = expression
        .split('*')
        .try_fold(1usize, |total, value| {
            total.checked_mul(value.trim().parse::<usize>().ok()?)
        })
        .filter(|value| *value > 0 && *value <= 64 * 1024 * 1024)
        .expect("backup size owner is out of bounds");
    let text = fs::read_to_string(codec).expect("backup encoding owner is unavailable");
    let bytes = text
        .lines()
        .find_map(|line| line.strip_prefix("const MAGIC = new Uint8Array(["))
        .and_then(|value| value.strip_suffix("]);"))
        .expect("backup encoding owner is not the admitted constant form");
    let magic: Vec<u8> = bytes
        .split(',')
        .map(|value| {
            value
                .trim()
                .parse()
                .expect("backup encoding byte is invalid")
        })
        .collect();
    assert!(
        !magic.is_empty() && magic.len() <= 32,
        "backup encoding prefix is out of bounds"
    );
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").expect("build output is unavailable"))
            .join("native_backup_format.rs"),
        format!(
            "const MAX_ARCHIVE: usize = {maximum};\nconst ARCHIVE_MAGIC: &[u8] = &{magic:?};\n"
        ),
    )
    .expect("backup format generation failed");
}
