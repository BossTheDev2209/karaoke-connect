#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod navigation;
#[allow(dead_code)] // wired up by the bridge command in a later phase
mod mpv;

use tauri::webview::NewWindowResponse;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use url::Url;

fn app_url() -> Url {
    let s = std::env::var("KC_APP_URL").unwrap_or_else(|_| {
        if cfg!(debug_assertions) {
            "http://localhost:8080".into()
        } else {
            "https://karaoke-connect.vercel.app".into()
        }
    });
    Url::parse(&s).expect("invalid app URL")
}

fn main() {
    tauri::Builder::default()
        // single-instance must be registered first
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let url = app_url();
            let origin = url.origin().ascii_serialization();
            let nav_handle = app.handle().clone();
            let win_handle = nav_handle.clone();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Karaoke Connect")
                .inner_size(1280.0, 800.0)
                .resizable(true)
                .additional_browser_args(
                    "--autoplay-policy=no-user-gesture-required --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection",
                )
                .on_navigation(move |u| {
                    if navigation::is_app_url(u, &origin) {
                        return true;
                    }
                    if navigation::should_open_external(u) {
                        let _ = nav_handle.opener().open_url(u.as_str(), None::<&str>);
                    }
                    false
                })
                .on_new_window(move |u, _features| {
                    // never open an in-app window
                    if navigation::should_open_external(&u) {
                        let _ = win_handle.opener().open_url(u.as_str(), None::<&str>);
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Karaoke Connect");
}
