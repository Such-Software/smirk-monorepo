// Smirk Wallet desktop: Tauri entry point.
//
// Hides the console window on Windows release builds; debug builds
// keep the console so `eprintln!` output is visible during dev.
#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

mod browser_plugin;
use smirk_desktop::local_swap;

// No native menu bar. The wallet is a small focused tool; the items a
// menu would carry (Close Window, clipboard, Fullscreen, Minimize,
// About) duplicate either the system window controls or the in-wallet
// UI, and keyboard shortcuts for clipboard / fullscreen work via the
// webview anyway. On Linux/GTK several Tauri 2.x `PredefinedMenuItem`s
// also render without labels, so the bar showed empty submenus. A
// wallet-specific action that needs a menu should emit
// `smirk:menu:<action>` to the webview.
fn main() {
    #[cfg(target_os = "macos")]
    if let Some(result) = smirk_desktop::browser_status::native_entry() {
        if let Err(error) = result {
            eprintln!("Smirk browser status refused: {error}");
            std::process::exit(1);
        }
        return;
    }
    let context = smirk_desktop::application::context();
    #[cfg(feature = "native-first-leader")]
    let native_first_leader = match smirk_desktop::native_first_leader::prepare(&context) {
        Ok(prepared) => prepared,
        Err(cause) => {
            eprintln!("Desktop startup refused: {cause}");
            std::process::exit(1);
        }
    };
    #[cfg(not(feature = "native-first-leader"))]
    let qualification = match smirk_desktop::application::before_gui(context.config()) {
        Ok(qualification) => qualification,
        Err(cause) => {
            eprintln!("Desktop startup refused: {cause}");
            std::process::exit(1);
        }
    };
    // Linux/WebKitGTK: the DMA-BUF renderer + accelerated compositor
    // both lose their backing surface when a child WebviewWindow's
    // parent X11 window resizes, leaving the child rendering pure
    // black until the tab is destroyed. Upstream-tracked (tauri#7537,
    // #9394, #13157); the canonical fix is to disable both before
    // GTK initializes. No-op on macOS / Windows. MUST run before
    // `Builder::default()` because that call initializes GTK.
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
        if std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_none() {
            std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        }
    }
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        // Native HTTP. The swap provider (api.trocador.app) sends no CORS header
        // for a tauri:// origin, so a webview fetch is refused outright and the
        // user sees "Load failed" on Get quote. The extension never hit this: it
        // holds <all_urls> host permissions and bypasses CORS entirely. Requests
        // routed through this plugin leave the webview and are not subject to it.
        .plugin(tauri_plugin_http::init());
    #[cfg(target_os = "macos")]
    { builder = builder.plugin(smirk_desktop::browser_status::plugin()); }
    #[cfg(feature = "native-first-leader")]
    {
        builder = builder.plugin(smirk_desktop::wallet_store::plugin(Some(
            native_first_leader.store(),
        )));
    }
    #[cfg(not(feature = "native-first-leader"))]
    {
        builder = builder.plugin(smirk_desktop::wallet_store::plugin(None));
    }
    #[cfg(not(feature = "native-first-leader"))]
    if !qualification && !cfg!(feature = "eigen-regtest") {
        builder = builder.plugin(tauri_plugin_updater::Builder::default().build());
    }
    #[cfg(feature = "native-first-leader")]
    {
        builder = builder.plugin(smirk_desktop::native_first_leader::plugin(
            native_first_leader,
        ));
    }
    #[cfg(feature = "native-ready-backup-file")]
    {
        #[cfg(any(unix, windows))]
        {
            builder = builder.plugin(tauri_plugin_dialog::init());
        }
        builder = builder.plugin(smirk_desktop::native_ready_backup::plugin());
    }
    // v0.3.3 private transport: registered only in builds with the feature;
    // nothing starts until the wallet window asks.
    #[cfg(feature = "private-transport")]
    {
        builder = builder.plugin(smirk_desktop::private_transport::plugin());
    }
    #[cfg(all(unix, feature = "eigen-regtest"))]
    {
        if context.config().identifier != "cash.smirk.wallet.eigen-regtest" {
            eprintln!("EigenSwap regtest requires the isolated desktop application config.");
            std::process::exit(1);
        }
        builder = builder.plugin(smirk_desktop::eigen_regtest::plugin());
    }
    builder
        // Embedded-browser plugin state. Commands registered in the
        // invoke_handler below. See browser_plugin.rs file header for
        // architecture + implementation checklist.
        .manage(browser_plugin::BrowserPluginState::default())
        .manage(local_swap::LocalSwapState::default())
        .setup(|app| {
            // Wire main-window Move + Resize + Focus events to
            // reposition the active embedded-browser tab's child
            // window so it always tracks the wallet's frame slot.
            browser_plugin::install_window_follow(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            smirk_desktop::wallet_store::eigenswap::smirk_eigenswap_checkpoint,
            smirk_desktop::wallet_store::backup_folder::smirk_eigenswap_backup_folder,
            smirk_desktop::wallet_store::smirk_wallet_store_read,
            smirk_desktop::wallet_store::smirk_wallet_store_mutate,
            browser_plugin::smirk_browser_open,
            browser_plugin::smirk_browser_close,
            browser_plugin::smirk_browser_set_init_scripts,
            browser_plugin::smirk_browser_new_tab,
            browser_plugin::smirk_browser_close_tab,
            browser_plugin::smirk_browser_switch_tab,
            browser_plugin::smirk_browser_navigate,
            browser_plugin::smirk_browser_go_back,
            browser_plugin::smirk_browser_go_forward,
            browser_plugin::smirk_browser_reload,
            browser_plugin::smirk_browser_set_frame_rect,
            browser_plugin::smirk_browser_hide_frame,
            browser_plugin::smirk_browser_page_request,
            browser_plugin::smirk_browser_claim_page_request,
            browser_plugin::smirk_browser_commit_page_request,
            browser_plugin::smirk_browser_respond_page_request,
            local_swap::smirk_local_swap_available,
            local_swap::smirk_local_swap_open,
            local_swap::smirk_local_swap_command,
            local_swap::smirk_local_swap_refresh,
        ])
        .run(context)
        .expect("error while running smirk-desktop");
}
