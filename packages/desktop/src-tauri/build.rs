fn main() {
    #[cfg(feature = "local-swap-engine")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/local_swap/connected_owner.c");
        cc::Build::new()
            .file("src/local_swap/connected_owner.c")
            .warnings_into_errors(true)
            .compile("smirk_local_swap_connected_owner");
    }
    tauri_build::build()
}
