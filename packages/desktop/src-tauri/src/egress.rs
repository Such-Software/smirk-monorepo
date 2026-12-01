//! Wallet-owned direct egress is disabled for the lifetime of a private process.
use crate::wallet_store::WalletStore;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::{Manager, Runtime};

const CHOICE_KEY: &str = "smirkPrivateTransport";
const REFUSAL: &str = "This feature requires a direct connection. It is unavailable in Tor mode.";

#[derive(Default)]
pub struct Egress(AtomicBool);

impl Egress {
    pub fn new(private: bool) -> Self {
        Self(AtomicBool::new(private))
    }

    pub fn enter_private(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub fn private(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

pub fn private_choice_saved(store: &WalletStore) -> bool {
    store
        .read(Some(vec![CHOICE_KEY.into()]))
        .map_or(true, |values| values.contains_key(CHOICE_KEY))
}

pub fn require_wallet(webview: &tauri::Webview) -> Result<(), String> {
    if webview.label() == "main"
        && webview
            .url()
            .ok()
            .is_some_and(|url| crate::application::is_bundled_main_document(&url))
    {
        Ok(())
    } else {
        Err("Only the bundled wallet can change the connection mode.".into())
    }
}

pub fn require_direct<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    match (
        app.try_state::<Egress>(),
        app.try_state::<Arc<WalletStore>>(),
    ) {
        (Some(mode), Some(store)) if !mode.private() && !private_choice_saved(&store) => Ok(()),
        _ => Err(REFUSAL.into()),
    }
}

/// Restrict the packaged wallet document before any page script or resource runs.
/// Tauri keeps the local IPC sources it adds to the configured policy.
pub fn restrict_wallet_csp(config: &mut tauri::Config) {
    use tauri::utils::config::{Csp, CspDirectiveSources};
    let original = config.app.security.csp.take().unwrap_or_else(|| Csp::Policy(
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'".into()
    ));
    let mut directives: std::collections::HashMap<_, _> = original.into();
    for (directive, value) in [
        (
            "connect-src",
            "'self' ipc: http://ipc.localhost https://ipc.localhost",
        ),
        ("frame-src", "'none'"),
        ("form-action", "'none'"),
        ("object-src", "'none'"),
        ("media-src", "'self'"),
    ] {
        directives.insert(
            directive.into(),
            CspDirectiveSources::List(value.split_whitespace().map(str::to_owned).collect()),
        );
    }
    config.app.security.csp = Some(Csp::DirectiveMap(directives));
}

pub struct DirectPlugin<P>(pub P);

impl<R: Runtime, P: tauri::plugin::Plugin<R>> tauri::plugin::Plugin<R> for DirectPlugin<P> {
    fn name(&self) -> &'static str {
        self.0.name()
    }

    fn initialize(
        &mut self,
        app: &tauri::AppHandle<R>,
        config: serde_json::Value,
    ) -> Result<(), Box<dyn std::error::Error>> {
        self.0.initialize(app, config)
    }

    fn initialization_script(&self) -> Option<String> {
        self.0.initialization_script()
    }

    fn on_event(&mut self, app: &tauri::AppHandle<R>, event: &tauri::RunEvent) {
        self.0.on_event(app, event);
    }

    fn extend_api(&mut self, invoke: tauri::ipc::Invoke<R>) -> bool {
        if let Err(error) = require_direct(invoke.message.webview_ref().app_handle()) {
            invoke.resolver.reject(error);
            true
        } else {
            self.0.extend_api(invoke)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn any_saved_choice_keeps_a_profile_private_until_it_is_cleared() {
        use crate::wallet_store::Mutation;
        let folder = tempfile::tempdir().unwrap();
        let store = WalletStore::open(&folder.path().canonicalize().unwrap(), false).unwrap();
        assert!(!private_choice_saved(&store));
        store
            .mutate(Mutation::Set {
                items: serde_json::Map::from_iter([(
                    CHOICE_KEY.to_string(),
                    serde_json::Value::Null,
                )]),
            })
            .unwrap();
        assert!(private_choice_saved(&store));
        store
            .mutate(Mutation::Remove {
                keys: vec![CHOICE_KEY.into()],
            })
            .unwrap();
        assert!(!private_choice_saved(&store));
    }

    #[test]
    fn private_fence_is_sticky_and_removes_remote_webview_sources() {
        let mode = Egress::default();
        assert!(!mode.private());
        mode.enter_private();
        assert!(mode.private());
        let mut config = tauri::Config::default();
        config.app.security.csp = Some(tauri::utils::config::Csp::Policy(
            "script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https: wss:; frame-src https:".into()
        ));
        restrict_wallet_csp(&mut config);
        let csp = config.app.security.csp.unwrap().to_string();
        assert!(csp.contains("connect-src 'self'"));
        assert!(csp.contains("frame-src 'none'"));
        assert!(csp.contains("wasm-unsafe-eval"));
        assert!(!csp.contains(" https: ") && !csp.contains("wss:"));
    }
}
