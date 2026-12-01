//! Main-wallet IPC for a separately reviewed local engine. No enrollment,
//! credentials, paths or admission assertions cross this interface.

#![cfg_attr(
    not(all(feature = "local-swap-engine", target_os = "macos")),
    allow(dead_code)
)]

use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
#[cfg(all(feature = "local-swap-engine", target_os = "macos"))]
use tauri::Manager;

#[cfg(all(feature = "local-swap-engine", target_os = "macos"))]
mod native;

#[cfg(all(feature = "local-swap-native", target_os = "macos"))]
mod custody;
#[cfg(all(feature = "local-swap-enrollment", target_os = "macos"))]
mod enrollment;
#[cfg(all(feature = "local-swap-operator", target_os = "macos"))]
mod operator;

/// Native tool entry point, never registered as an IPC command. Enrollment
/// remains offline; the separately enabled operator can control the local case.
#[cfg(feature = "local-swap-enrollment")]
pub fn enrollment_main() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let args: Vec<_> = std::env::args_os().skip(1).collect();
        if args.first().is_some_and(|arg| arg == "operator") {
            #[cfg(feature = "local-swap-operator")]
            {
                operator::run(args.into_iter().skip(1).collect())
            }
            #[cfg(not(feature = "local-swap-operator"))]
            {
                Err("native operator mode is disabled in this enrollment build".into())
            }
        } else {
            enrollment::run(args)
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("offline local swap enrollment is supported only on macOS".into())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Selection {
    backend: String,
    wallet_fingerprint: String,
}

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    case_id: String,
    review_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Amount {
    asset_id: &'static str,
    atoms: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CoinAmounts {
    ltc: String,
    wow: String,
}

/// A checked public report only. The timestamp records the local read, not chain finality.
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct PeerObservation {
    state: u32,
    observed_at: u64,
}

/// Public report only. Terminal labels are upstream observations, not chain,
/// refund, compensation or Smirk funding/return evidence.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    case_id: String,
    review_id: String,
    backend: String,
    wallet_fingerprint: String,
    peer_address: String,
    network: &'static str,
    side: &'static str,
    give: Amount,
    receive: Amount,
    exposure: CoinAmounts,
    fee_rate_limits: CoinAmounts,
    #[serde(skip_serializing_if = "Option::is_none")]
    selected_fee_rates: Option<CoinAmounts>,
    valid_until: u64,
    admission_valid_until: u64,
    control: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    offer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bid_id: Option<String>,
    peer_report: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    peer_observation: Option<PeerObservation>,
}

#[cfg(all(feature = "local-swap-engine", target_os = "macos"))]
type Inner = native::NativeState;
#[cfg(not(all(feature = "local-swap-engine", target_os = "macos")))]
#[derive(Default)]
struct Inner;

#[derive(Default)]
pub struct LocalSwapState(Arc<Mutex<Inner>>);

enum Action {
    Open(Selection),
    #[cfg(feature = "local-swap-operator")]
    OpenReviewed {
        selection: Selection,
        binding: Binding,
        recovery_only: bool,
        authoring_side: Option<basicswap_desktop_engine::LocalSide>,
    },
    Command {
        binding: Binding,
        operation: String,
        id: Option<String>,
    },
    Refresh {
        binding: Binding,
        bid_id: String,
    },
}

fn wallet_origin(label: &str, url: &url::Url) -> Result<(), String> {
    let bundled =
        (url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none())
            || (matches!(url.scheme(), "http" | "https")
                && url.host_str() == Some("tauri.localhost")
                && url.port().is_none());
    let development = cfg!(debug_assertions)
        && url.scheme() == "http"
        && url.host_str() == Some("localhost")
        && url.port() == Some(1420);
    if label != "main"
        || (!bundled && !development)
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("local swap commands require the bundled main wallet window".into());
    }
    Ok(())
}

async fn dispatch(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: &LocalSwapState,
    action: Action,
) -> Result<Option<Review>, String> {
    let url = window
        .url()
        .map_err(|_| "main wallet origin is unavailable")?;
    wallet_origin(window.label(), &url)?;
    #[cfg(all(feature = "local-swap-engine", target_os = "macos"))]
    {
        if app.config().identifier != crate::application::native_identity()? {
            return Err(
                "native IPC context differs from its compiled qualification identity".into(),
            );
        }
        crate::application::dynamic_store(app.config())?;
        let directory = app
            .path()
            .app_data_dir()
            .map_err(|_| "native application directory is unavailable")?;
        let inner = Arc::clone(&state.0);
        tauri::async_runtime::spawn_blocking(move || {
            let mut locked = inner
                .lock()
                .map_err(|_| "native swap worker is unavailable after interruption")?;
            native::operate(&mut locked, &directory, action)
        })
        .await
        .map_err(|_| {
            "native swap worker failed; inspect recovery before another command".to_owned()
        })?
    }
    #[cfg(not(all(feature = "local-swap-engine", target_os = "macos")))]
    {
        let _ = (app, &state.0, action);
        Err("local swap engine control is disabled or unsupported on this platform".into())
    }
}

#[tauri::command]
pub fn smirk_local_swap_available(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<bool, String> {
    let url = window
        .url()
        .map_err(|_| "main wallet origin is unavailable")?;
    wallet_origin(window.label(), &url)?;
    if crate::egress::require_direct(&app).is_err() {
        return Ok(false);
    }
    #[cfg(all(feature = "local-swap-engine", target_os = "macos"))]
    {
        Ok(
            app.config().identifier == crate::application::native_identity()?
                && crate::application::dynamic_store(app.config())?.is_some(),
        )
    }
    #[cfg(not(all(feature = "local-swap-engine", target_os = "macos")))]
    {
        let _ = app;
        Ok(false)
    }
}

#[tauri::command]
pub async fn smirk_local_swap_open(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, LocalSwapState>,
    selection: Selection,
) -> Result<Review, String> {
    crate::egress::require_direct(&app)?;
    dispatch(window, app, &state, Action::Open(selection))
        .await?
        .ok_or_else(|| "native swap view is unavailable".into())
}

#[tauri::command]
pub async fn smirk_local_swap_command(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, LocalSwapState>,
    binding: Binding,
    operation: String,
    id: Option<String>,
) -> Result<Review, String> {
    crate::egress::require_direct(&app)?;
    dispatch(
        window,
        app,
        &state,
        Action::Command {
            binding,
            operation,
            id,
        },
    )
    .await?
    .ok_or_else(|| "native swap view is unavailable".into())
}

#[tauri::command]
pub async fn smirk_local_swap_refresh(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, LocalSwapState>,
    binding: Binding,
    bid_id: String,
) -> Result<Review, String> {
    crate::egress::require_direct(&app)?;
    dispatch(window, app, &state, Action::Refresh { binding, bid_id })
        .await?
        .ok_or_else(|| "native swap view is unavailable".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wallet_commands_reject_browser_tabs_and_remote_navigation() {
        let local = url::Url::parse("tauri://localhost/index.html").unwrap();
        assert!(wallet_origin("main", &local).is_ok());
        assert!(wallet_origin("smirk-browser-1", &local).is_err());
        for address in [
            "https://example.invalid/",
            "tauri://elsewhere/",
            "https://tauri.localhost:9443/",
            "tauri://user@localhost/",
        ] {
            assert!(wallet_origin("main", &url::Url::parse(address).unwrap()).is_err());
        }
    }

    #[test]
    fn ipc_does_not_accept_native_admission_or_paths() {
        assert!(serde_json::from_str::<Selection>(
            r#"{"backend":"https://example.invalid","walletFingerprint":"public","admission":{}}"#
        )
        .is_err());
        assert!(serde_json::from_str::<Selection>(r#"{"backend":"https://example.invalid","walletFingerprint":"public","path":"/tmp/profile"}"#).is_err());
        assert!(serde_json::from_str::<Binding>(
            r#"{"caseId":"public","reviewId":"public","credential":"PUBLIC INVALID AUTH MARKER"}"#
        )
        .is_err());
    }
}
