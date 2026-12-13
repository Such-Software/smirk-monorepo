fn main() {
    // A portable Windows wallet has no install directory for an externalBin.
    // Include the separately locked helper unchanged in the signed wallet image.
    #[cfg(feature = "private-transport")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let target = std::env::var("TARGET").unwrap();
        let path = std::path::PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap())
            .join(format!("binaries/smirk-connector-{target}.exe"));
        assert!(path.is_file(), "Build the target-specific Windows Tor connector before building private-transport.");
        println!("cargo:rerun-if-changed={}", path.display());
        println!("cargo:rustc-env=SMIRK_EMBEDDED_CONNECTOR={}", path.display());
    }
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
            .app_manifest(tauri_build::AppManifest::new().commands(&[
                "smirk_eigenswap_checkpoint",
                "smirk_eigenswap_backup_folder",
                "smirk_wallet_app_focused",
                "smirk_wallet_enter_private_egress",
                "smirk_wallet_restart_direct",
                "smirk_wallet_restart_private",
                "smirk_wallet_store_read",
                "smirk_wallet_store_mutate",
                "smirk_browser_open",
                "smirk_browser_close",
                "smirk_browser_set_init_scripts",
                "smirk_browser_new_tab",
                "smirk_browser_close_tab",
                "smirk_browser_switch_tab",
                "smirk_browser_navigate",
                "smirk_browser_go_back",
                "smirk_browser_go_forward",
                "smirk_browser_reload",
                "smirk_browser_set_frame_rect",
                "smirk_browser_hide_frame",
                "smirk_browser_page_request",
                "smirk_browser_claim_page_request",
                "smirk_browser_commit_page_request",
                "smirk_browser_respond_page_request",
                "smirk_local_swap_available",
                "smirk_local_swap_open",
                "smirk_local_swap_command",
                "smirk_local_swap_refresh",
            ]))
            .plugin(
                "native-ready-backup",
                tauri_build::InlinedPlugin::new().commands(&["save_readback", "cancel_readback"]),
            )
            .plugin(
                "desktop-signer",
                tauri_build::InlinedPlugin::new().commands(&["listen", "finish", "register_browser"]),
            )
            .plugin(
                "browser-status",
                tauri_build::InlinedPlugin::new().commands(&["enabled", "set", "read_enabled", "allow_read"]),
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
                    "eigen_quote",
                    "eigen_chain_profile",
                    "eigen_setup",
                    "eigen_setup_reply",
                    "eigen_resume",
                    "ws_open",
                    "ws_send",
                    "ws_close",
                ]),
            )
            .plugin(
                "eigen-regtest",
                tauri_build::InlinedPlugin::new().commands(&["order"]),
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
    let follower_codec = "../../core/src/swaps/basicswap/follower-backup.ts";
    for source in [cap, codec, follower_codec] {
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
    fn archive_magic(path: &str) -> Vec<u8> {
        let text = fs::read_to_string(path).expect("backup encoding owner is unavailable");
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
            magic.len() == 8 && magic[7] == 1,
            "backup encoding prefix is out of bounds"
        );
        magic
    }
    let magic = archive_magic(codec);
    let follower_magic = archive_magic(follower_codec);
    let mut portable_follower_magic = follower_magic.clone();
    portable_follower_magic[7] = 2;
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").expect("build output is unavailable"))
            .join("native_backup_format.rs"),
        format!(
            "const MAX_ARCHIVE: usize = {maximum};\nconst ARCHIVE_MAGIC: &[u8] = &{magic:?};\nconst FOLLOWER_ARCHIVE_MAGIC: &[u8] = &{follower_magic:?};\nconst PORTABLE_FOLLOWER_ARCHIVE_MAGIC: &[u8] = &{portable_follower_magic:?};\n"
        ),
    )
    .expect("backup format generation failed");
}
