//! Embedded-browser plugin for Smirk Wallet desktop.
//!
//! Bridges the TypeScript `TauriBrowserController`
//! (`packages/desktop/src/dapp/tauri-browser-controller.ts`) to
//! native `WebviewWindow` instances. Each browser tab corresponds to
//! one borderless `WebviewWindow` positioned over the wallet's
//! frame slot (the `<div class="smirk-browser-shell__frame">` inside
//! `BrowserShell`). The plugin maintains tab state, emits navigation
//! snapshots on change, and forwards `window.smirk` wire messages
//! from embedded pages into the wallet webview.
//!
//! ## Architecture
//!
//! ```text
//!   wallet webview (main) ──► invoke smirk_browser_*    ──┐
//!                            (commands defined below)     │
//!                                                         ▼
//!                                              ┌───────────────────┐
//!                                              │ BrowserPluginState│
//!                                              │  - tabs map       │
//!                                              │  - init scripts   │
//!                                              │  - frame rect     │
//!                                              └─────────┬─────────┘
//!                                                        │ owns
//!                                                        ▼
//!                                              ┌───────────────────┐
//!                                              │  WebviewWindow A  │ ← tab "tab-1"
//!                                              │  borderless,      │   positioned over
//!                                              │  follows main     │   the wallet
//!                                              ├───────────────────┤   frame slot
//!                                              │  WebviewWindow B  │ ← tab "tab-2"
//!                                              │  (hidden when     │   (hidden until
//!                                              │  not active)      │   user switches)
//!                                              └─────────┬─────────┘
//!                                                        │ invokes
//!                                                        ▼
//!   wallet webview (main) ◄── emit smirk:browser:snapshot
//!                          ◄── emit smirk:browser:page-request
//! ```
//!
//! ## Why `WebviewWindow` per tab, not multi-webview-per-window
//!
//! Tauri 2.x has an `unstable`-gated multi-webview-per-window API
//! (`Window::add_child` + `WebviewBuilder`). We tried it first; on
//! Linux/WebKitGTK wry packs `add_child`'d webviews into the
//! window's `GtkBox` container, so `pack_start` layout-manages them
//! and `set_position` is silently ignored. Switching to one
//! `WebviewWindow` per tab uses stable Tauri APIs only and gives us
//! pixel-perfect positioning by computing
//! the wallet's visible content origin plus the DOM slot. AppKit uses its
//! unobscured layout rectangle in global screen points. `install_window_follow()` keeps active tabs
//! glued to the main wallet's frame slot through Move/Resize/Focus.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{
    webview::{WebviewWindow, WebviewWindowBuilder},
    AppHandle, Emitter, Manager, Runtime, WebviewUrl, Wry,
};
use url::Url;

#[path = "browser_layout.rs"]
mod layout;
#[path = "browser_request_book.rs"]
mod request_book;
use rand_core::{OsRng, RngCore};

/// Width of a "0×0" tab: Tauri/wry on some platforms rejects truly
/// zero-sized windows, so we floor at 1px. Visually still invisible.
const MIN_SIZE: f64 = 1.0;

/// Label for the main wallet window. Has to match the `label` field
/// in `tauri.conf.json::app.windows[0]`. Centralised so every
/// embedded webview attaches to the same parent.
const MAIN_WINDOW_LABEL: &str = "main";

/// Map an internal tab id (e.g. `tab-7`) to the webview label that
/// hosts it. The prefix scopes the label namespace so we never
/// collide with the main wallet window.
fn webview_label_for(tab_id: &str) -> String {
    format!("smirk-browser-{}", tab_id)
}

/// Snapshot event name: matches `EVT_SNAPSHOT` in
/// `packages/desktop/src/dapp/tauri-browser-controller.ts`.
const EVT_SNAPSHOT: &str = "smirk:browser:snapshot";

/// Page-request event name: page-side `window.smirk.X()` calls
/// surface here and the wallet UI handler answers via the
/// `smirk_browser_respond_page_request` command. Matches
/// `EVT_PAGE_REQUEST` on the TS side.
const EVT_PAGE_REQUEST: &str = "smirk:browser:page-request";
const EVT_PAGE_CANCEL: &str = "smirk:browser:page-cancel";

// ======================================================================
// Wire types (mirror the TS shapes in tauri-browser-controller.ts and
// the BrowserNavigationState in @smirk/dapp-browser).
// ======================================================================

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserNavigationState {
    pub url: String,
    pub title: String,
    pub is_loading: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub favicon_url: Option<String>,
    pub origin: String,
    pub security_state: SecurityState,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SecurityState {
    Secure,
    Insecure,
    Mixed,
    Unknown,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTab {
    pub id: String,
    pub state: BrowserNavigationState,
    pub created_at: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSnapshot {
    pub active_tab: String,
    pub tabs: Vec<BrowserTab>,
    pub active_state: BrowserNavigationState,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserFrameRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

// ======================================================================
// Plugin state: managed by Tauri as State<BrowserPluginState>.
// ======================================================================

/// Lives for the duration of the app. Single mutex guards the entire
/// state map because operations are rare (user-initiated tab actions)
/// and lock contention is a non-issue at human time scales.
#[derive(Default)]
pub struct BrowserPluginState {
    inner: Mutex<BrowserPluginInner>,
}

#[derive(Default)]
struct BrowserPluginInner {
    opened: bool,
    closing: bool,
    generation: u64,
    // Resource ownership survives logical tab removal and failed native close.
    native_tabs: std::collections::HashSet<String>,
    pending_tabs: HashMap<String, u64>,
    init_scripts: Vec<String>,
    tabs: HashMap<String, BrowserTab>,
    active_tab: Option<String>,
    next_tab_serial: u64,
    /// Most-recently-requested frame rect. Applied to the active
    /// webview on switch_tab so a backgrounded tab returns to the
    /// previously-visible region.
    frame_rect: Option<BrowserFrameRect>,
    requests: request_book::RequestBook,
}

// ----------------------------------------------------------------------
// Pure mutation API: drives the in-memory state machine without any
// Tauri / webview side effects. Commands delegate to these methods and
// then perform the webview-side work; tests exercise them directly.
// ----------------------------------------------------------------------

impl BrowserPluginInner {
    fn open(&mut self) -> Result<(), String> {
        if self.opened {
            return Ok(());
        }
        if self.closing || !self.pending_tabs.is_empty() || !self.native_tabs.is_empty() {
            return Err("browser close reconciliation required".to_string());
        }
        self.generation += 1;
        self.opened = true;
        self.frame_rect = None;
        Ok(())
    }

    fn require_open(&self) -> Result<(), String> {
        if self.opened && !self.closing {
            Ok(())
        } else {
            Err("browser is closed".to_string())
        }
    }

    fn begin_close(&mut self) -> Vec<String> {
        // Invalidate admissions before releasing the state lock for native work.
        self.opened = false;
        self.closing = true;
        self.generation += 1;
        self.active_tab = None;
        self.frame_rect = None;
        self.requests.clear();
        self.native_tabs.extend(self.tabs.keys().cloned());
        self.native_tabs.iter().cloned().collect()
    }

    fn record_retired(&mut self, id: &str, result: &Result<(), String>) {
        if result.is_ok() && !self.pending_tabs.contains_key(id) {
            self.native_tabs.remove(id);
            self.close_tab(id);
        } else if result.is_err() {
            self.native_tabs.insert(id.to_string());
            self.opened = false;
            self.closing = true;
            self.active_tab = None;
            self.frame_rect = None;
        }
    }

    fn finish_close(&mut self) -> Result<(), String> {
        if self.opened || !self.closing {
            return Err("browser close completion superseded".to_string());
        }
        if !self.pending_tabs.is_empty() {
            return Err("browser tab construction pending close reconciliation".to_string());
        }
        if !self.native_tabs.is_empty() {
            return Err("browser native window close reconciliation required".to_string());
        }
        self.tabs.clear();
        self.closing = false;
        Ok(())
    }

    fn begin_tab(&mut self, url: Option<String>) -> Result<(String, u64), String> {
        self.require_open()?;
        let id = self.new_tab(url);
        self.native_tabs.insert(id.clone());
        self.pending_tabs.insert(id.clone(), self.generation);
        Ok((id, self.generation))
    }

    fn finish_tab_build(
        &mut self,
        id: &str,
        generation: u64,
        surface: &impl layout::Surface,
    ) -> Result<(), String> {
        let ticket = self.pending_tabs.remove(id);
        if self.opened
            && !self.closing
            && self.generation == generation
            && ticket == Some(generation)
            && self.tabs.contains_key(id)
        {
            return Ok(());
        }
        // The window was built hidden. Retire it before releasing the lock so
        // an old construction cannot survive close or a later open generation.
        let result = layout::retire(surface);
        self.record_retired(id, &result);
        result?;
        Err("browser tab construction invalidated".to_string())
    }

    fn set_init_scripts(&mut self, scripts: Vec<String>) {
        self.init_scripts = scripts;
    }

    fn new_tab(&mut self, url: Option<String>) -> String {
        self.next_tab_serial += 1;
        let id = format!("tab-{}", self.next_tab_serial);
        let target_url = url.unwrap_or_else(|| "about:blank".to_string());
        let tab = BrowserTab {
            id: id.clone(),
            state: stubbed_state(&target_url),
            created_at: now_ms(),
        };
        self.tabs.insert(id.clone(), tab);
        self.active_tab = Some(id.clone());
        id
    }

    fn close_tab(&mut self, id: &str) {
        self.requests.invalidate(id);
        self.tabs.remove(id);
        if self.active_tab.as_deref() == Some(id) {
            self.active_tab = self.tabs.keys().last().cloned();
        }
    }

    fn switch_tab(&mut self, id: &str) -> Result<(), String> {
        if !self.tabs.contains_key(id) {
            return Err(format!("Unknown tab: {}", id));
        }
        self.active_tab = Some(id.to_string());
        Ok(())
    }

    fn navigate(&mut self, url: String, tab: Option<String>) -> Result<(), String> {
        let tab_id = tab
            .or_else(|| self.active_tab.clone())
            .ok_or_else(|| "No active tab".to_string())?;
        if let Some(t) = self.tabs.get_mut(&tab_id) {
            t.state.url = url;
            t.state.is_loading = true;
        }
        Ok(())
    }

    fn set_frame_rect(&mut self, rect: BrowserFrameRect) {
        self.frame_rect = Some(rect);
    }

    fn hide_frame(&mut self) {
        self.frame_rect = Some(BrowserFrameRect {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        });
    }

    /// Snapshot the current state for emission to the wallet UI.
    /// `None` if no active tab; the wallet UI drops snapshots
    /// without an active tab.
    fn snapshot(&self) -> Option<BrowserSnapshot> {
        let active_tab = self.active_tab.as_ref()?.clone();
        let active = self.tabs.get(&active_tab)?;
        Some(BrowserSnapshot {
            active_tab,
            tabs: self.tabs.values().cloned().collect(),
            active_state: active.state.clone(),
        })
    }
}

// ----------------------------------------------------------------------
// Webview-side helpers: pure functions that interact with the live
// Tauri webview graph. Kept separate from `BrowserPluginInner` so the
// state-machine tests stay testable without a Tauri app.
// ----------------------------------------------------------------------

/// Emit the current snapshot to the main wallet webview. Best-effort
/// only: a failed emit (typically because the main window is closing
/// mid-update) logs and returns. We don't propagate the error
/// because the command path that triggered the snapshot is itself
/// already at a "we changed state, here's an update" stage;
/// callers can't meaningfully act on the emit failure.
fn push_snapshot<R: Runtime>(app: &AppHandle<R>, state: &BrowserPluginInner) {
    if let Some(snap) = state.snapshot() {
        if let Err(e) = app.emit_to(MAIN_WINDOW_LABEL, EVT_SNAPSHOT, snap) {
            eprintln!("[browser_plugin] snapshot emit failed: {}", e);
        }
    }
}

struct WalletViewport {
    origin: [i32; 2],
    size: [u32; 2],
    scale: f64,
}

#[cfg(not(target_os = "macos"))]
fn wallet_viewport<R: Runtime>(main: &WebviewWindow<R>) -> Result<WalletViewport, String> {
    let origin = main.inner_position().map_err(|e| e.to_string())?;
    let size = main.inner_size().map_err(|e| e.to_string())?;
    let scale = main.scale_factor().map_err(|e| e.to_string())?;
    Ok(WalletViewport {
        origin: [origin.x, origin.y],
        size: [size.width, size.height],
        scale,
    })
}

#[cfg(target_os = "macos")]
fn wallet_viewport<R: Runtime>(main: &WebviewWindow<R>) -> Result<WalletViewport, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    main.with_webview(move |native| {
        // Tauri supplies a live NSWindow on AppKit's main thread. Its content
        // view can extend behind the title bar; WebKit's DOM viewport starts
        // at the unobscured layout rect. Both screen rects are in Cocoa points.
        let window = unsafe { &*native.ns_window().cast::<objc2_app_kit::NSWindow>() };
        let layout = window.convertRectToScreen(window.contentLayoutRect());
        let (origin, size) = layout::appkit_viewport(
            layout.origin.x,
            layout.origin.y,
            layout.size.width,
            layout.size.height,
        );
        let _ = tx.send(WalletViewport {
            origin,
            size,
            scale: 1.0,
        });
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())
}

/// Every placement reads the current active tab and measured slot. Hidden
/// routes and approvals keep a zero slot, including during page-load callbacks.
fn apply_rect<R: Runtime>(app: &AppHandle<R>, label: &str, raise: bool) -> Result<(), String> {
    let embedded = app
        .get_webview_window(label)
        .ok_or_else(|| format!("webview window not found: {}", label))?;
    let main = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| "main window not found".to_string())?;
    let viewport = wallet_viewport(&main)?;
    let state: tauri::State<BrowserPluginState> = app.state();
    // Serialize visibility with hide_frame and set_frame_rect. Never restore a
    // previously captured slot after an approval or route change has hidden it.
    let inner = state.inner.lock().map_err(|e| e.to_string())?;
    let active = inner.opened
        && inner
            .active_tab
            .as_ref()
            .is_some_and(|id| webview_label_for(id) == label);
    let slot = inner.frame_rect.map(|r| [r.x, r.y, r.width, r.height]);
    let bounds = layout::bounds(active, slot, viewport.origin, viewport.size, viewport.scale);
    layout::place(&NativeSurface(embedded), bounds, raise)
}

fn reconcile_tabs<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let main = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| "main window not found".to_string())?;
    let viewport = wallet_viewport(&main)?;
    let state: tauri::State<BrowserPluginState> = app.state();
    let inner = state.inner.lock().map_err(|e| e.to_string())?;
    let windows: Vec<_> = inner
        .tabs
        .keys()
        .filter_map(|id| {
            app.get_webview_window(&webview_label_for(id))
                .map(|window| (id.clone(), NativeSurface(window)))
        })
        .collect();
    let bounds = layout::bounds(
        inner.opened,
        inner.frame_rect.map(|r| [r.x, r.y, r.width, r.height]),
        viewport.origin,
        viewport.size,
        viewport.scale,
    );
    layout::reconcile(&windows, inner.active_tab.as_deref(), bounds)
}

struct NativeSurface<R: Runtime>(WebviewWindow<R>);
impl<R: Runtime> layout::Surface for NativeSurface<R> {
    fn close(&self) -> Result<(), String> {
        self.0.close().map_err(|e| e.to_string())
    }
    fn hide(&self) -> Result<(), String> {
        self.0.hide().map_err(|e| e.to_string())
    }
    fn set_bounds(&self, b: layout::Bounds) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        return self
            .0
            .with_webview(move |native| {
                // The live borderless tab window is accessed on AppKit's main
                // thread. Apply size and origin together, including on display moves.
                let window = unsafe { &*native.ns_window().cast::<objc2_app_kit::NSWindow>() };
                let mut frame = window.frame();
                let [x, y, width, height] = layout::appkit_frame(&b);
                frame.origin.x = x;
                frame.origin.y = y;
                frame.size.width = width;
                frame.size.height = height;
                window.setFrame_display(frame, true);
            })
            .map_err(|e| e.to_string());
        #[cfg(not(target_os = "macos"))]
        {
            self.0
                .set_size(tauri::PhysicalSize::new(b.width, b.height))
                .map_err(|e| e.to_string())?;
            self.0
                .set_position(tauri::PhysicalPosition::new(b.x, b.y))
                .map_err(|e| e.to_string())
        }
    }
    fn show(&self) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        return self
            .0
            .with_webview(|native| {
                // Tauri show() makes the tab key on macOS, stealing keyboard
                // focus from the address field when the wallet receives focus.
                let window = unsafe { &*native.ns_window().cast::<objc2_app_kit::NSWindow>() };
                window.orderFront(None);
            })
            .map_err(|e| e.to_string());
        #[cfg(not(target_os = "macos"))]
        self.0.show().map_err(|e| e.to_string())
    }
}

/// Parse a `String` into a `Url`. Treats scheme-less inputs as
/// `https://` per the browser-URL-bar convention documented on
/// `DappBrowserController::navigate`. `about:blank` is preserved.
fn parse_url(input: &str) -> Result<Url, String> {
    if input == "about:blank" {
        return Url::parse("about:blank").map_err(|e| e.to_string());
    }
    if input.contains("://") {
        return Url::parse(input).map_err(|e| e.to_string());
    }
    Url::parse(&format!("https://{}", input)).map_err(|e| e.to_string())
}

// ======================================================================
// Commands
// ======================================================================

#[tauri::command]
pub async fn smirk_browser_open<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
) -> Result<(), String> {
    smirk_desktop::egress::require_direct(&app)?;
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    inner.open()?;
    push_snapshot(&app, &inner);
    Ok(())
}

#[tauri::command]
pub async fn smirk_browser_close<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
) -> Result<(), String> {
    let ids = {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        inner.begin_close()
    };
    let mut failure = None;
    for id in ids {
        let result = match app.get_webview_window(&webview_label_for(&id)) {
            Some(window) => layout::retire(&NativeSurface(window)),
            None => Ok(()), // A pending build keeps its resource ID below.
        };
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        inner.record_retired(&id, &result);
        if failure.is_none() {
            failure = result.err();
        }
    }
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    let completion = inner.finish_close();
    if let Some(error) = failure {
        return Err(error);
    }
    completion
}

#[tauri::command]
pub async fn smirk_browser_set_init_scripts(
    state: tauri::State<'_, BrowserPluginState>,
    scripts: Vec<String>,
) -> Result<(), String> {
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    inner.set_init_scripts(scripts);
    Ok(())
}

#[tauri::command]
pub async fn smirk_browser_new_tab<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
    url: Option<String>,
) -> Result<String, String> {
    smirk_desktop::egress::require_direct(&app)?;
    let isolated_store = smirk_desktop::application::dynamic_store(app.config())?;
    let target_url = url.clone().unwrap_or_else(|| "about:blank".to_string());
    let parsed = parse_url(&target_url)?;
    let (tab_id, generation, init_scripts) = {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        let (tab_id, generation) = inner.begin_tab(url)?;
        (tab_id, generation, inner.init_scripts.clone())
    };
    let label = webview_label_for(&tab_id);
    let mut builder = WebviewWindowBuilder::<R, _>::new(&app, &label, WebviewUrl::External(parsed))
        // Borderless + non-resizable + not on taskbar: the embedded
        // browser tab is a child window we composite over the wallet,
        // not an independently movable OS window.
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        // Don't render visible until apply_rect positions us correctly.
        .visible(false)
        // Don't steal focus from the wallet on creation.
        .focused(false)
        // Initial size: apply_rect will override on the wallet's
        // first setFrameRect call.
        .inner_size(MIN_SIZE, MIN_SIZE);

    #[cfg(target_os = "macos")]
    if let Some(store) = isolated_store {
        builder = builder.data_store_identifier(store);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = isolated_store;

    for script in &init_scripts {
        builder = builder.initialization_script(script.clone());
    }

    let app_for_navigation = app.clone();
    let tab_for_navigation = tab_id.clone();
    builder = builder.on_navigation(move |_| {
        if smirk_desktop::egress::require_direct(&app_for_navigation).is_err() {
            return false;
        }
        let state: tauri::State<BrowserPluginState> = app_for_navigation.state();
        if let Ok(mut inner) = state.inner.lock() {
            for id in inner.requests.cancel_pending(&tab_for_navigation) {
                let _ = app_for_navigation.emit_to(
                    MAIN_WINDOW_LABEL,
                    EVT_PAGE_CANCEL,
                    serde_json::json!({"requestId":id}),
                );
            }
        }
        true
    });
    let app_for_load = app.clone();
    let tab_id_for_load = tab_id.clone();
    builder = builder.on_page_load(move |webview, payload| {
        let is_finished = matches!(payload.event(), tauri::webview::PageLoadEvent::Finished);
        let url_string = payload.url().to_string();
        let actual_url_matches = webview.url().ok().is_some_and(|u|u.as_str()==url_string);
        let state: tauri::State<BrowserPluginState> = app_for_load.state();
        let mut inner = match state.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if !is_finished { for id in inner.requests.invalidate(&tab_id_for_load) { let _=app_for_load.emit_to(MAIN_WINDOW_LABEL,EVT_PAGE_CANCEL,serde_json::json!({"requestId":id})); } }
        if let Some(tab) = inner.tabs.get_mut(&tab_id_for_load) {
            tab.state.url = url_string.clone();
            tab.state.origin = parse_url(&url_string)
                .ok()
                .map(|u| u.origin().ascii_serialization())
                .unwrap_or_default();
            tab.state.security_state = classify_security_state(&url_string);
            tab.state.is_loading = !is_finished;
        }
        let mut install = None;
        if is_finished { for id in inner.requests.invalidate(&tab_id_for_load) { let _=app_for_load.emit_to(MAIN_WINDOW_LABEL,EVT_PAGE_CANCEL,serde_json::json!({"requestId":id})); } }
        if is_finished && inner.opened && inner.tabs.contains_key(&tab_id_for_load) && actual_url_matches {
            let mut bytes=[0u8;32];
            if OsRng.try_fill_bytes(&mut bytes).is_err() { return; }
            let nonce: String=bytes.iter().map(|v|format!("{v:02x}")).collect();
            if inner.requests.install(&tab_id_for_load,&url_string,nonce.clone()).is_ok() { install=Some(nonce); }
        }
        push_snapshot(&app_for_load, &inner);
        drop(inner);
        if let Some(nonce)=install {
            let script=format!(r#"(()=>{{const n="{}";const invoke=window.__TAURI_INTERNALS__.invoke;Object.defineProperty(window,"__smirkNativeRequest",{{value:(payload)=>invoke("smirk_browser_page_request",{{nonce:n,payload}}),configurable:true,writable:false}});}})();"#, nonce);
            if webview.eval(&script).is_err() { let state: tauri::State<BrowserPluginState>=app_for_load.state(); if let Ok(mut inner)=state.inner.lock() {inner.requests.invalidate(&tab_id_for_load);}; }
        }
        if is_finished {
            // URL entry focuses the wallet window, which can cover a still-visible
            // native tab. Restore the active slot without stealing keyboard focus.
            let _ = apply_rect(&app_for_load, &webview_label_for(&tab_id_for_load), true);
        }
    });

    let webview = match builder.build() {
        Ok(webview) => webview,
        Err(error) => {
            let result = match app.get_webview_window(&label) {
                Some(window) => layout::retire(&NativeSurface(window)),
                None => Ok(()),
            };
            let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
            inner.pending_tabs.remove(&tab_id);
            inner.close_tab(&tab_id);
            inner.record_retired(&tab_id, &result);
            result?;
            return Err(format!("build: {}", error));
        }
    };
    {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        inner.finish_tab_build(&tab_id, generation, &NativeSurface(webview.clone()))?;
    }

    // Building a window can overlap a later selection or another new tab.
    // Only the current selection may become visible after construction.
    reconcile_tabs(&app)?;

    {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        push_snapshot(&app, &inner);
    }

    Ok(tab_id)
}

#[tauri::command]
pub async fn smirk_browser_close_tab<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
    id: String,
) -> Result<(), String> {
    {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        for request_id in inner.requests.invalidate(&id) {
            let _ = app.emit_to(
                MAIN_WINDOW_LABEL,
                EVT_PAGE_CANCEL,
                serde_json::json!({"requestId":request_id}),
            );
        }
        inner.close_tab(&id);
    }
    let result = match app.get_webview_window(&webview_label_for(&id)) {
        Some(window) => layout::retire(&NativeSurface(window)),
        None => Ok(()),
    };
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    inner.record_retired(&id, &result);
    push_snapshot(&app, &inner);
    drop(inner);
    result?;
    reposition_active_tab(&app, true);
    Ok(())
}

#[tauri::command]
pub async fn smirk_browser_switch_tab<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
    id: String,
) -> Result<(), String> {
    {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        inner.require_open()?;
        inner.switch_tab(&id)?;
    }
    // Another switch may have selected a different tab while this command was
    // waiting. Reconcile every window against the current selection under one
    // state lock, never hide a previously captured "old" tab outside that lock.
    reconcile_tabs(&app)?;

    let inner = state.inner.lock().map_err(|e| e.to_string())?;
    push_snapshot(&app, &inner);
    Ok(())
}

#[tauri::command]
pub async fn smirk_browser_navigate<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
    url: String,
    tab: Option<String>,
) -> Result<(), String> {
    smirk_desktop::egress::require_direct(&app)?;
    let resolved = parse_url(&url)?;
    let target_tab = {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        inner.require_open()?;
        inner.navigate(url.clone(), tab.clone())?;
        tab.clone().or_else(|| inner.active_tab.clone())
    }
    .ok_or_else(|| "no active tab".to_string())?;

    let label = webview_label_for(&target_tab);
    let w = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("webview {} not found", label))?;
    w.navigate(resolved).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn smirk_browser_go_back<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
    tab: Option<String>,
) -> Result<(), String> {
    smirk_desktop::egress::require_direct(&app)?;
    let webview = resolve_webview(&app, &state, tab)?;
    // Tauri 2.x's stable surface doesn't expose history navigation
    // directly. `history.back()` evaluated inside the page is the
    // portable equivalent.
    webview.eval("history.back()").map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn smirk_browser_go_forward<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
    tab: Option<String>,
) -> Result<(), String> {
    smirk_desktop::egress::require_direct(&app)?;
    let webview = resolve_webview(&app, &state, tab)?;
    webview
        .eval("history.forward()")
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn smirk_browser_reload<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
    tab: Option<String>,
) -> Result<(), String> {
    smirk_desktop::egress::require_direct(&app)?;
    let webview = resolve_webview(&app, &state, tab)?;
    // Page-load completion restores the current measured native slot. Linux
    // uses the iframe controller and never reaches this native reload path.
    webview
        .eval("window.location.reload()")
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn smirk_browser_set_frame_rect<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
    rect: BrowserFrameRect,
) -> Result<(), String> {
    let label = {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        inner.require_open()?;
        inner.set_frame_rect(rect);
        inner.active_tab.as_ref().map(|t| webview_label_for(t))
    };
    if let Some(label) = label {
        apply_rect(&app, &label, true)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn smirk_browser_hide_frame<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
) -> Result<(), String> {
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    inner.hide_frame();
    if let Some(id) = &inner.active_tab {
        if let Some(w) = app.get_webview_window(&webview_label_for(id)) {
            w.hide().map_err(|e| e.to_string())?;
        }
    }
    drop(inner);
    // The approval lives in the wallet, never in the untrusted page window.
    if let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        main.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn smirk_browser_page_request<R: Runtime>(
    webview: WebviewWindow<R>,
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
    nonce: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let label = webview.label();
    let tab = label
        .strip_prefix("smirk-browser-")
        .ok_or("browser caller")?
        .to_string();
    let url = webview.url().map_err(|_| "browser URL")?.to_string();
    let (id, rx) = {
        let mut inner = state.inner.lock().map_err(|_| "browser state")?;
        inner.require_open()?;
        if !inner.tabs.contains_key(&tab) {
            return Err("browser tab".into());
        }
        inner
            .requests
            .enqueue(&tab, &url, &nonce, payload)
            .map_err(str::to_owned)?
    };
    if app
        .emit_to(
            MAIN_WINDOW_LABEL,
            EVT_PAGE_REQUEST,
            serde_json::json!({"requestId":id}),
        )
        .is_err()
    {
        state
            .inner
            .lock()
            .map_err(|_| "browser state")?
            .requests
            .cancel(id);
        return Err("wallet unavailable".into());
    }
    let result = tokio::time::timeout(std::time::Duration::from_secs(60), rx).await;
    if state
        .inner
        .lock()
        .map_err(|_| "browser state")?
        .requests
        .cancel(id)
    {
        let _ = app.emit_to(
            MAIN_WINDOW_LABEL,
            EVT_PAGE_CANCEL,
            serde_json::json!({"requestId":id}),
        );
    }
    match result {
        Ok(Ok(value)) => Ok(value),
        _ => Err("request expired".into()),
    }
}
fn bundled_main_origin(label: &str, url: &Url) -> bool {
    label == MAIN_WINDOW_LABEL && smirk_desktop::application::is_bundled_main_document(url)
}

fn bundled_main<R: Runtime>(webview: &WebviewWindow<R>) -> Result<(), String> {
    let url = webview.url().map_err(|_| "wallet origin")?;
    if !bundled_main_origin(webview.label(), &url) {
        return Err("wallet caller".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn smirk_browser_claim_page_request<R: Runtime>(
    webview: WebviewWindow<R>,
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
    request_id: u64,
) -> Result<request_book::Claimed, String> {
    bundled_main(&webview)?;
    let tab = {
        let mut inner = state.inner.lock().map_err(|_| "browser state")?;
        inner
            .requests
            .target(request_id)
            .ok_or("request unavailable")?
    };
    let url = app
        .get_webview_window(&webview_label_for(&tab))
        .ok_or("browser tab")?
        .url()
        .map_err(|_| "browser URL")?
        .to_string();
    let mut inner = state.inner.lock().map_err(|_| "browser state")?;
    inner
        .requests
        .claim_current(request_id, &url)
        .map_err(str::to_owned)
}
#[tauri::command]
pub async fn smirk_browser_commit_page_request<R: Runtime>(
    webview: WebviewWindow<R>,
    app: AppHandle<R>,
    request_id: u64,
) -> Result<(), String> {
    bundled_main(&webview)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let main_app = app.clone();
    app.run_on_main_thread(move || {
        let result = (|| -> Result<(), String> {
            let main = main_app
                .get_webview_window(MAIN_WINDOW_LABEL)
                .ok_or("wallet caller")?;
            bundled_main(&main)?;
            let state: tauri::State<BrowserPluginState> = main_app.state();
            let tab = {
                let mut inner = state.inner.lock().map_err(|_| "browser state")?;
                inner
                    .requests
                    .target(request_id)
                    .ok_or("request unavailable")?
            };
            // Wry performs this getter synchronously on the main event loop.
            // No navigation callback can interleave this URL read and commit.
            let url = main_app
                .get_webview_window(&webview_label_for(&tab))
                .ok_or("browser tab")?
                .url()
                .map_err(|_| "browser URL")?
                .to_string();
            let mut inner = state.inner.lock().map_err(|_| "browser state")?;
            inner
                .requests
                .commit_current(request_id, &url)
                .map_err(str::to_owned)
        })();
        let _ = tx.send(result);
    })
    .map_err(|_| "main loop unavailable")?;
    rx.await.map_err(|_| "main loop unavailable")?
}
#[tauri::command]
pub async fn smirk_browser_respond_page_request<R: Runtime>(
    webview: WebviewWindow<R>,
    app: AppHandle<R>,
    state: tauri::State<'_, BrowserPluginState>,
    request_id: u64,
    response: serde_json::Value,
) -> Result<(), String> {
    bundled_main(&webview)?;
    let tab = {
        let mut inner = state.inner.lock().map_err(|_| "browser state")?;
        inner
            .requests
            .target(request_id)
            .ok_or("request unavailable")?
    };
    let url = app
        .get_webview_window(&webview_label_for(&tab))
        .ok_or("browser tab")?
        .url()
        .map_err(|_| "browser URL")?
        .to_string();
    let mut inner = state.inner.lock().map_err(|_| "browser state")?;
    inner
        .requests
        .respond(request_id, &url, response)
        .map_err(str::to_owned)
}

// ----------------------------------------------------------------------
// Command-side helpers (Tauri-aware, separate from the pure inner
// methods on `BrowserPluginInner` so the state-machine tests stay
// runtime-free).
// ----------------------------------------------------------------------

/// Look up the webview a navigation command should drive: the
/// passed tab if any, otherwise the active tab. Returns an error
/// if neither resolves to a live webview.
fn resolve_webview<R: Runtime>(
    app: &AppHandle<R>,
    state: &tauri::State<'_, BrowserPluginState>,
    tab: Option<String>,
) -> Result<WebviewWindow<R>, String> {
    let label = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        inner.require_open()?;
        let target = tab
            .or_else(|| inner.active_tab.clone())
            .ok_or_else(|| "no active tab".to_string())?;
        webview_label_for(&target)
    };
    app.get_webview_window(&label)
        .ok_or_else(|| format!("webview {} not found", label))
}

/// Classify the URL's security state. Mirrors the TS-side logic in
/// `MockController::makeInitialState`. WHATWG opaque-origin schemes
/// (`about:`, `data:`, `chrome:`) fall through to `Unknown`.
fn classify_security_state(url: &str) -> SecurityState {
    if url.starts_with("https://") {
        SecurityState::Secure
    } else if url.starts_with("http://") {
        SecurityState::Insecure
    } else {
        SecurityState::Unknown
    }
}

// ----------------------------------------------------------------------
// Page-RPC bridge: receive the page's `window.smirk.X()` call and
// forward to the wallet UI; route the response back.
// ----------------------------------------------------------------------

// ======================================================================
// Helpers
// ======================================================================

fn stubbed_state(url: &str) -> BrowserNavigationState {
    let origin = url
        .splitn(2, "://")
        .nth(1)
        .and_then(|rest| rest.splitn(2, '/').next())
        .map(|host| format!("{}://{}", url.split("://").next().unwrap_or(""), host))
        .unwrap_or_default();
    let security_state = if url.starts_with("https://") {
        SecurityState::Secure
    } else if url.starts_with("http://") {
        SecurityState::Insecure
    } else {
        SecurityState::Unknown
    };
    BrowserNavigationState {
        url: url.to_string(),
        title: String::new(),
        is_loading: true,
        can_go_back: false,
        can_go_forward: false,
        favicon_url: None,
        origin,
        security_state,
    }
}

fn now_ms() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// ======================================================================
// Plugin entry: call from main.rs `Builder::default().setup(...)` to
// register state + commands. Marker for the unused Wry import.
// ======================================================================

/// Register the embedded-browser plugin with the Tauri app. Pass to
/// `Builder::manage(...)` for state and append the command set to
/// `Builder::invoke_handler(...)`. See `main.rs` for wiring.
pub fn manage_state<R: Runtime>(_app: &AppHandle<R>) -> BrowserPluginState {
    BrowserPluginState::default()
}

/// Wire main-window Move + Resize + visibility events to reposition
/// (or hide) all embedded browser-tab `WebviewWindow`s. Called once
/// from `main.rs::setup` after the main window is built.
///
/// Without this, the embedded webview windows stay parked at their
/// last screen position even when the user drags the main wallet
/// elsewhere, since `WebviewWindow`s are independent OS windows on
/// every platform (that's the whole reason we abandoned multi-
/// webview-per-window after the Linux/WebKitGTK issue).
pub fn install_window_follow<R: Runtime>(app: &AppHandle<R>) {
    let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        // This should never fire: Tauri creates the main window
        // before `setup` is invoked. If it ever does, embedded
        // browser tabs will still work but won't reposition when
        // the wallet moves. Caller (main.rs) is expected to call
        // exactly once at startup.
        eprintln!(
            "[browser_plugin] install_window_follow: main window '{}' missing at setup; \
             embedded browser tabs will not follow window moves",
            MAIN_WINDOW_LABEL,
        );
        return;
    };
    let app = app.clone();
    main.on_window_event(move |event| match event {
        tauri::WindowEvent::Moved(_) => {
            // Window MOVE only: `apply_rect` will set_position to
            // follow but set_size with the unchanged cached
            // dimensions, which is cheap and safe.
            reposition_active_tab(&app, false);
        }
        tauri::WindowEvent::Resized(_) => {
            // INTENTIONALLY NOT handling Resize here. WebKitGTK on
            // X11 races its GL compositor surface when `set_size` is
            // called rapidly mid-drag (one Resize event per pointer
            // motion = ~100/s), leaving the webview rendering a
            // permanently black framebuffer. The JS-side path
            // (BrowserShell's ResizeObserver → `setFrameRect`)
            // already coalesces by 120ms in `TauriBrowserController`,
            // so the wallet's React layout reflow naturally produces
            // a single trailing-edge `apply_rect` call per resize
            // gesture. Routing through that single channel keeps the
            // surface stable. Tracked upstream:
            // tauri-apps/wry#1727 (`set_bounds` skips `size_allocate`
            // on non-GtkFixed parents),
            // tauri-apps/tauri#10011 (multi-WebviewWindow resize),
            // tauri-apps/tauri#7537 (compositor surface loss).
        }
        tauri::WindowEvent::Focused(focused) => {
            // When the wallet regains focus, raise the active embedded
            // tab so a previously-stacked-behind state doesn't leave
            // it under another OS window. Position-only (apply_rect
            // re-runs with cached dimensions) so no size churn.
            if *focused {
                reposition_active_tab(&app, true);
            }
        }
        tauri::WindowEvent::CloseRequested { .. } => {
            // Each browser tab is its own `WebviewWindow`; closing
            // the wallet alone would orphan them as floating OS
            // windows (a visible glitch where the embedded page
            // hovers on screen with no wallet behind it). Destroy
            // every `smirk-browser-*` webview before the main
            // window's close propagates.
            close_all_browser_tabs(&app);
        }
        _ => {}
    });
}

/// Destroy every embedded browser tab window. Called on the main
/// window's `CloseRequested` so we don't leave orphaned floating
/// `WebviewWindow`s on screen after the user closes the wallet.
///
/// Iterates the labels stored in plugin state (rather than scanning
/// every `app.webview_windows()`) so the close is deterministic
/// against whatever tabs the state machine knows about: a tab
/// already destroyed via `close_tab` is a no-op via the get-by-label
/// guard.
fn close_all_browser_tabs<R: Runtime>(app: &AppHandle<R>) {
    let state: tauri::State<BrowserPluginState> = app.state();
    let ids = match state.inner.lock() {
        Ok(mut inner) => inner.begin_close(),
        Err(error) => {
            eprintln!("[browser_plugin] close state lock: {}", error);
            return;
        }
    };
    for id in ids {
        let result = match app.get_webview_window(&webview_label_for(&id)) {
            Some(window) => window.destroy().map_err(|error| error.to_string()),
            None => Ok(()),
        };
        if let Err(error) = &result {
            eprintln!("[browser_plugin] destroy tab: {}", error);
        }
        match state.inner.lock() {
            Ok(mut inner) => inner.record_retired(&id, &result),
            Err(error) => {
                eprintln!("[browser_plugin] close state lock: {}", error);
                return;
            }
        }
    }
    if let Ok(mut inner) = state.inner.lock() {
        if let Err(error) = inner.finish_close() {
            eprintln!("[browser_plugin] close pending: {}", error);
        }
    };
}

fn reposition_active_tab<R: Runtime>(app: &AppHandle<R>, raise: bool) {
    let label = {
        let state: tauri::State<BrowserPluginState> = app.state();
        let Ok(inner) = state.inner.lock() else {
            return;
        };
        let Some(active) = inner.active_tab.as_ref() else {
            return;
        };
        webview_label_for(active)
    };
    let _ = apply_rect(app, &label, raise);
}

#[allow(dead_code)]
fn _wry_marker(_: &AppHandle<Wry>) {}

// ======================================================================
// Tests: pure state-machine behaviour. Webview integration is
// out-of-scope here (requires a running Tauri app) and is exercised by
// the manual smoke test on packaged builds.
// ======================================================================

#[cfg(test)]
mod tests {
    #[test]
    fn privileged_request_commands_require_bundled_main() {
        let root = url::Url::parse("tauri://localhost").unwrap();
        assert!(super::bundled_main_origin("main", &root));
        assert!(!super::bundled_main_origin("smirk-browser-tab-1", &root));
        assert!(super::bundled_main_origin(
            "main",
            &url::Url::parse("tauri://localhost/index.html").unwrap()
        ));
        for (label, url) in [
            ("main", "https://attacker.example/"),
            ("smirk-browser-tab-1", "tauri://localhost/"),
            ("main", "tauri://localhost/elsewhere"),
            ("main", "tauri://localhost/?query=1"),
        ] {
            assert!(!super::bundled_main_origin(
                label,
                &url::Url::parse(url).unwrap()
            ));
        }
    }

    use super::*;

    fn fresh() -> BrowserPluginInner {
        BrowserPluginInner::default()
    }

    // -------- stubbed_state() --------

    #[test]
    fn stubbed_state_https_is_secure() {
        let s = stubbed_state("https://example.com/path");
        assert!(matches!(s.security_state, SecurityState::Secure));
        assert_eq!(s.origin, "https://example.com");
        assert_eq!(s.url, "https://example.com/path");
        assert!(s.is_loading);
        assert!(!s.can_go_back);
        assert!(!s.can_go_forward);
        assert!(s.favicon_url.is_none());
        assert_eq!(s.title, "");
    }

    #[test]
    fn stubbed_state_http_is_insecure() {
        let s = stubbed_state("http://example.com");
        assert!(matches!(s.security_state, SecurityState::Insecure));
        assert_eq!(s.origin, "http://example.com");
    }

    #[test]
    fn stubbed_state_about_blank_is_unknown_with_no_origin() {
        let s = stubbed_state("about:blank");
        assert!(matches!(s.security_state, SecurityState::Unknown));
        assert_eq!(s.origin, "");
    }

    #[test]
    fn stubbed_state_extracts_host_only_for_origin() {
        // origin must be scheme + host, NOT include the path.
        let s = stubbed_state("https://example.com/deep/path?query=1");
        assert_eq!(s.origin, "https://example.com");
    }

    // -------- now_ms --------

    #[test]
    fn now_ms_returns_non_zero() {
        let t = now_ms();
        assert!(t > 0, "now_ms should return a non-zero unix-ms value");
    }

    // -------- lifecycle --------

    #[test]
    fn open_then_close_clears_state() {
        let mut inner = fresh();
        inner.open().unwrap();
        inner.new_tab(Some("https://a.example.com".into()));
        inner.new_tab(Some("https://b.example.com".into()));
        assert!(inner.opened);
        assert_eq!(inner.tabs.len(), 2);

        let ids = inner.begin_close();
        for id in ids {
            inner.record_retired(&id, &Ok(()));
        }
        inner.finish_close().unwrap();
        assert!(!inner.opened);
        assert!(inner.tabs.is_empty());
        assert!(inner.active_tab.is_none());
    }

    #[test]
    fn open_is_idempotent() {
        let mut inner = fresh();
        inner.open().unwrap();
        inner.open().unwrap();
        assert!(inner.opened);
        assert_eq!(
            inner.tabs.len(),
            0,
            "open should not allocate tabs by itself"
        );
    }

    #[test]
    fn close_before_open_is_a_no_op() {
        let mut inner = fresh();
        let ids = inner.begin_close();
        for id in ids {
            inner.record_retired(&id, &Ok(()));
        }
        inner.finish_close().unwrap();
        assert!(!inner.opened);
        assert!(inner.tabs.is_empty());
    }

    // -------- new_tab --------

    #[test]
    fn new_tab_assigns_monotonic_ids() {
        let mut inner = fresh();
        let a = inner.new_tab(None);
        let b = inner.new_tab(None);
        let c = inner.new_tab(None);
        assert_eq!(a, "tab-1");
        assert_eq!(b, "tab-2");
        assert_eq!(c, "tab-3");
    }

    #[test]
    fn new_tab_with_no_url_defaults_to_about_blank() {
        let mut inner = fresh();
        let id = inner.new_tab(None);
        let tab = inner.tabs.get(&id).expect("tab must exist");
        assert_eq!(tab.state.url, "about:blank");
        assert!(matches!(tab.state.security_state, SecurityState::Unknown));
    }

    #[test]
    fn new_tab_sets_the_active_tab() {
        let mut inner = fresh();
        let id = inner.new_tab(Some("https://example.com".into()));
        assert_eq!(inner.active_tab.as_deref(), Some(id.as_str()));
    }

    // -------- close_tab --------

    #[test]
    fn close_tab_removes_the_tab() {
        let mut inner = fresh();
        let a = inner.new_tab(None);
        inner.close_tab(&a);
        assert!(!inner.tabs.contains_key(&a));
    }

    #[test]
    fn close_tab_on_active_promotes_a_surviving_tab() {
        let mut inner = fresh();
        let a = inner.new_tab(None);
        let b = inner.new_tab(None);
        // active is now `b`.
        inner.close_tab(&b);
        // `a` is the only surviving tab.
        assert_eq!(inner.active_tab.as_deref(), Some(a.as_str()));
    }

    #[test]
    fn close_tab_on_active_leaves_no_active_when_last_tab_closed() {
        let mut inner = fresh();
        let a = inner.new_tab(None);
        inner.close_tab(&a);
        // The plugin (intentionally) does NOT auto-reopen; that's
        // handled by the TS-side controller. Just confirm we cleared
        // the active pointer.
        assert!(inner.active_tab.is_none());
    }

    #[test]
    fn close_tab_with_unknown_id_is_a_no_op() {
        let mut inner = fresh();
        let _ = inner.new_tab(None);
        let before = inner.tabs.len();
        inner.close_tab("does-not-exist");
        assert_eq!(inner.tabs.len(), before);
    }

    // -------- switch_tab --------

    #[test]
    fn switch_tab_updates_active() {
        let mut inner = fresh();
        let a = inner.new_tab(None);
        let _b = inner.new_tab(None);
        inner.switch_tab(&a).expect("switch should succeed");
        assert_eq!(inner.active_tab.as_deref(), Some(a.as_str()));
    }

    #[test]
    fn switch_tab_rejects_unknown_ids() {
        let mut inner = fresh();
        let err = inner.switch_tab("does-not-exist").unwrap_err();
        assert!(
            err.contains("does-not-exist"),
            "error should name the id: {}",
            err
        );
    }

    // -------- navigate --------

    #[test]
    fn navigate_updates_the_active_tab_url_and_loading() {
        let mut inner = fresh();
        let id = inner.new_tab(None);
        inner
            .navigate("https://other.example.com".into(), None)
            .expect("navigate should succeed");
        let t = inner.tabs.get(&id).expect("tab should still exist");
        assert_eq!(t.state.url, "https://other.example.com");
        assert!(t.state.is_loading);
    }

    #[test]
    fn navigate_targets_a_specific_tab_when_passed() {
        let mut inner = fresh();
        let a = inner.new_tab(Some("https://a.example.com".into()));
        let b = inner.new_tab(Some("https://b.example.com".into()));
        inner
            .navigate("https://b-redirect.example.com".into(), Some(b.clone()))
            .expect("navigate should succeed");
        assert_eq!(
            inner.tabs.get(&a).unwrap().state.url,
            "https://a.example.com",
            "non-target tab should be untouched",
        );
        assert_eq!(
            inner.tabs.get(&b).unwrap().state.url,
            "https://b-redirect.example.com",
        );
    }

    #[test]
    fn navigate_with_no_active_tab_errors() {
        let mut inner = fresh();
        let err = inner
            .navigate("https://example.com".into(), None)
            .unwrap_err();
        assert!(err.contains("No active tab"), "got: {}", err);
    }

    // -------- frame rect --------

    #[test]
    fn set_frame_rect_records_the_rect() {
        let mut inner = fresh();
        inner.set_frame_rect(BrowserFrameRect {
            x: 10.0,
            y: 20.0,
            width: 800.0,
            height: 600.0,
        });
        let r = inner.frame_rect.as_ref().expect("rect should be set");
        assert_eq!(r.x, 10.0);
        assert_eq!(r.width, 800.0);
    }

    #[test]
    fn hide_frame_records_zeroes() {
        let mut inner = fresh();
        inner.set_frame_rect(BrowserFrameRect {
            x: 10.0,
            y: 20.0,
            width: 800.0,
            height: 600.0,
        });
        inner.hide_frame();
        let r = inner.frame_rect.as_ref().expect("rect should be set");
        assert_eq!(r.x, 0.0);
        assert_eq!(r.y, 0.0);
        assert_eq!(r.width, 0.0);
        assert_eq!(r.height, 0.0);
    }

    // -------- init scripts --------

    #[test]
    fn set_init_scripts_replaces_the_list() {
        let mut inner = fresh();
        inner.set_init_scripts(vec!["a".into(), "b".into()]);
        assert_eq!(inner.init_scripts, vec!["a", "b"]);
        inner.set_init_scripts(vec!["c".into()]);
        assert_eq!(inner.init_scripts, vec!["c"]);
    }

    #[test]
    fn set_init_scripts_can_be_empty() {
        let mut inner = fresh();
        inner.set_init_scripts(vec![]);
        assert!(inner.init_scripts.is_empty());
    }
    #[derive(Default)]
    struct ClosingSurface {
        visible: std::cell::Cell<bool>,
        fail_hide: std::cell::Cell<bool>,
        fail_close: std::cell::Cell<bool>,
        events: std::cell::RefCell<Vec<&'static str>>,
    }
    impl layout::Surface for ClosingSurface {
        fn hide(&self) -> Result<(), String> {
            self.events.borrow_mut().push("hide");
            if self.fail_hide.get() {
                return Err("inert hide refused".to_string());
            }
            self.visible.set(false);
            Ok(())
        }
        fn close(&self) -> Result<(), String> {
            self.events.borrow_mut().push("close");
            if self.fail_close.get() {
                return Err("inert close refused".to_string());
            }
            self.visible.set(false);
            Ok(())
        }
        fn set_bounds(&self, _: layout::Bounds) -> Result<(), String> {
            Ok(())
        }
        fn show(&self) -> Result<(), String> {
            self.events.borrow_mut().push("show");
            self.visible.set(true);
            Ok(())
        }
    }

    #[test]
    fn native_close_failure_preserves_ownership_and_blocks_reopen_until_reconciled() {
        let mut inner = fresh();
        inner.open().unwrap();
        let (id, generation) = inner.begin_tab(None).unwrap();
        let page = ClosingSurface::default();
        inner.finish_tab_build(&id, generation, &page).unwrap();
        assert!(inner.begin_close().contains(&id));
        page.fail_close.set(true);
        let result = layout::retire(&page);
        assert_eq!(result, Err("inert close refused".to_string()));
        inner.record_retired(&id, &result);
        assert!(inner.native_tabs.contains(&id));
        assert!(!inner.opened);
        assert!(inner.finish_close().is_err());
        assert!(inner.open().is_err());
        assert!(inner.begin_tab(None).is_err());
        page.fail_close.set(false);
        let result = layout::retire(&page);
        inner.record_retired(&id, &result);
        result.unwrap();
        inner.finish_close().unwrap();
        inner.open().unwrap();
        assert!(inner.native_tabs.is_empty());
    }

    #[test]
    fn close_invalidates_pending_build_before_native_work_and_retires_late_window() {
        let mut inner = fresh();
        inner.open().unwrap();
        let (id, generation) = inner.begin_tab(None).unwrap();
        assert!(inner.begin_close().contains(&id));
        assert!(!inner.opened);
        assert!(inner.active_tab.is_none() && inner.frame_rect.is_none());
        assert_ne!(inner.generation, generation);
        // CLOSE sees no registered native window while its builder is paused.
        inner.record_retired(&id, &Ok(()));
        assert!(inner.native_tabs.contains(&id));
        assert!(inner.finish_close().is_err());
        assert!(inner.open().is_err());
        let page = ClosingSurface::default();
        assert!(inner.finish_tab_build(&id, generation, &page).is_err());
        assert_eq!(*page.events.borrow(), ["hide", "close"]);
        assert!(!page.visible.get());
        assert!(inner.pending_tabs.is_empty() && inner.native_tabs.is_empty());
        inner.finish_close().unwrap();
        inner.open().unwrap();
        assert!(inner.generation > generation);
    }

    #[test]
    fn late_build_failed_retirement_remains_tracked_after_logical_tab_removal() {
        let mut inner = fresh();
        inner.open().unwrap();
        let (id, generation) = inner.begin_tab(None).unwrap();
        inner.close_tab(&id); // The user closes a tab whose window is still building.
        inner.begin_close();
        let page = ClosingSurface::default();
        page.fail_close.set(true);
        let result = inner.finish_tab_build(&id, generation, &page);
        assert_eq!(result, Err("inert close refused".to_string()));
        assert!(inner.native_tabs.contains(&id));
        assert!(inner.finish_close().is_err() && inner.open().is_err());
        assert_eq!(*page.events.borrow(), ["hide", "close"]);
    }

    #[test]
    fn failed_hide_still_attempts_native_close_and_never_reports_success() {
        let page = ClosingSurface::default();
        page.fail_hide.set(true);
        assert_eq!(layout::retire(&page), Err("inert hide refused".to_string()));
        assert_eq!(*page.events.borrow(), ["hide", "close"]);
        page.fail_close.set(true);
        assert_eq!(
            layout::retire(&page),
            Err("inert close refused".to_string())
        );
    }
    #[test]
    fn stale_close_completion_cannot_clear_a_reopened_generation() {
        let mut inner = fresh();
        inner.open().unwrap();
        inner.begin_close();
        inner.finish_close().unwrap();
        inner.open().unwrap();
        let (id, generation) = inner.begin_tab(None).unwrap();
        assert!(inner.finish_close().is_err());
        assert!(inner.opened);
        assert!(inner.tabs.contains_key(&id));
        let page = ClosingSurface::default();
        inner.finish_tab_build(&id, generation, &page).unwrap();
        assert!(inner.require_open().is_ok());
    }
}
