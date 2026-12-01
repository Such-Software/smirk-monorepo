/// Query on the GUI thread. Native windows and modal dialogs keep the app active
/// even when the wallet webview itself loses keyboard focus.
#[tauri::command]
pub async fn smirk_wallet_app_focused(webview: tauri::Webview) -> Result<bool, String> {
    if webview.label() != "main" {
        return Err("Only the wallet window can query app focus.".into());
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    webview
        .run_on_main_thread(move || {
            let _ = send.send(app_focused());
        })
        .map_err(|error| error.to_string())?;
    receive.await.map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
fn app_focused() -> bool {
    objc2::MainThreadMarker::new()
        .is_some_and(|marker| objc2_app_kit::NSApplication::sharedApplication(marker).isActive())
}

#[cfg(target_os = "windows")]
fn app_focused() -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId,
    };
    // The HWND is obtained and queried in the same synchronous call. Windows
    // leaves the process ID untouched if the window vanished in the meantime.
    unsafe {
        let window = GetForegroundWindow();
        if window.is_null() {
            return false;
        }
        let mut process_id = 0;
        GetWindowThreadProcessId(window, &mut process_id);
        process_id == std::process::id()
    }
}

#[cfg(target_os = "linux")]
fn app_focused() -> bool {
    use gtk::prelude::{Cast, GtkWindowExt};
    gtk::Window::list_toplevels()
        .iter()
        .filter_map(|widget| widget.downcast_ref::<gtk::Window>())
        .any(GtkWindowExt::is_active)
}
