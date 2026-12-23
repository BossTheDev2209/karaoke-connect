#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod navigation;
mod mpv;
mod sound;
mod discord;
mod dsp;
mod gpu;
mod vocals;
mod video;
mod youtube;
mod report;

use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use tauri::webview::NewWindowResponse;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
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

/// Origin allowed to call `bridge` (set once in setup).
static APP_ORIGIN: OnceLock<String> = OnceLock::new();

/// Bundled sidecar next to the exe, else the first match on PATH, else the bare name.
fn find_binary(name: &str) -> PathBuf {
    if let Some(p) = std::env::current_exe().ok().and_then(|e| Some(e.parent()?.join(name))) {
        if p.is_file() {
            return p;
        }
    }
    std::env::var_os("PATH")
        .and_then(|paths| std::env::split_paths(&paths).map(|d| d.join(name)).find(|p| p.is_file()))
        .unwrap_or_else(|| PathBuf::from(name))
}

/// Best-effort `yt-dlp -U` in the background, only for the copy bundled next to the exe
/// (never a PATH install). Failures are ignored; the bundled version keeps working.
fn spawn_ytdlp_self_update(ytdlp: &std::path::Path) {
    let bundled = std::env::current_exe().ok().and_then(|e| Some(e.parent()?.join("yt-dlp.exe")));
    if bundled.as_deref() != Some(ytdlp) {
        return;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        let _ = Command::new(ytdlp)
            .arg("-U")
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
    }
}

/// Only pages on the app origin may use `bridge`, and only for known paths.
fn authorize(page: &Url, origin: &str, path: &str) -> Result<(), String> {
    if !navigation::is_app_url(page, origin) {
        return Err("forbidden origin".into());
    }
    if !mpv::BRIDGE_PATHS.contains(&path) {
        return Err(format!("unknown bridge path: {path}"));
    }
    Ok(())
}

#[tauri::command]
async fn bridge(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    report: tauri::State<'_, report::Report>,
    state: tauri::State<'_, std::sync::Arc<mpv::MpvManager>>,
    vocals: tauri::State<'_, vocals::Vocals>,
    clips: tauri::State<'_, std::sync::Arc<video::Clips>>,
    discord: tauri::State<'_, discord::Discord>,
    path: String,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let origin = APP_ORIGIN.get().ok_or("forbidden origin")?;
    let page = webview.url().map_err(|e| e.to_string())?;
    authorize(&page, origin, &path)?;
    let body = body.unwrap_or(serde_json::Value::Null);
    if path == "/vocals" {
        return vocals.handle(&body);
    }
    if path == "/youtube" {
        return clips.youtube(&body);
    }
    if path == "/discord" {
        return discord.handle(&body);
    }
    if path == "/video" {
        return clips.handle(&body).await;
    }
    if path == "/log" {
        return Ok(report.read(app.package_info().version.to_string()).await);
    }
    let mut reply = mpv::handle(&state, &path, body).await?;
    if let (true, Some(o), serde_json::Value::Object(f)) = (path == "/health", reply.as_object_mut(), vocals::Vocals::features()) {
        o.extend(f);
        o.insert("discord".into(), discord::offered().into());
    }
    Ok(reply)
}

/// A downloaded update waiting to be installed on exit.
static PENDING_UPDATE: Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>> = Mutex::new(None);

/// The updater plugin fails startup without its config, so only register it
/// when the bundled config carries a non-empty `plugins.updater.pubkey`.
fn updater_enabled(app: &tauri::App) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .is_some_and(|k| !k.trim().is_empty())
}

/// Background check + download; the install happens in `RunEvent::Exit`. Errors are only logged.
async fn check_for_update(handle: tauri::AppHandle) {
    use tauri_plugin_updater::UpdaterExt;
    let result: Result<(), tauri_plugin_updater::Error> = async {
        let Some(update) = handle.updater()?.check().await? else {
            return Ok(());
        };
        let bytes = update.download(|_, _| {}, || {}).await?;
        *PENDING_UPDATE.lock().unwrap() = Some((update, bytes));
        Ok(())
    }
    .await;
    if let Err(e) = result {
        eprintln!("[updater] {e}");
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if let [_, flag, model, input, output] = &args[..] {
        if flag == "--separate" {
            std::process::exit(vocals::separate_cli(model, input, output));
        }
    }
    if let [_, flag, model, rest @ ..] = &args[..] {
        if flag == "--separate-serve" && rest.len() <= 3 {
            std::process::exit(vocals::serve_cli(model, rest));
        }
    }
    // the sign-in browser: a process of its own that never reaches the app below
    if let [_, flag, mode, profile] = &args[..] {
        if flag == youtube::WINDOW_FLAG {
            std::process::exit(youtube::window_main(mode, profile));
        }
    }
    let app = tauri::Builder::default()
        // single-instance must be registered first
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![bridge])
        .setup(|app| {
            if updater_enabled(app) {
                app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            let url = app_url();
            let origin = url.origin().ascii_serialization();
            let _ = APP_ORIGIN.set(origin.clone());
            let ytdlp = find_binary("yt-dlp.exe");
            spawn_ytdlp_self_update(&ytdlp);
            let instrumentals = app.path().app_local_data_dir()?.join("instrumentals");
            let window = std::sync::Arc::new(youtube::Window { log: vocals::logger(instrumentals.clone()) });
            let sign_in = youtube::Youtube::new(app.path().app_local_data_dir()?.join("youtube"), Box::new(window));
            app.manage(sign_in.clone());
            let clips = std::sync::Arc::new(video::Clips::new(ytdlp.clone(), vocals::logger(instrumentals.clone()), Some(sign_in)));
            let vocals = vocals::Vocals::new(instrumentals.clone(), find_binary("mpv.exe"), ytdlp.clone(), clips.clone());
            let playable = vocals.playable_fn();
            tauri::async_runtime::block_on(async { vocals.start() }); // loads the model now if vocal removal is on
            app.manage(vocals);
            app.manage(tauri::async_runtime::block_on(async { discord::Discord::start() }));
            app.manage(report::Report { mpv: find_binary("mpv.exe"), ytdlp: ytdlp.clone(), log: instrumentals.join(vocals::LOG_FILE) });
            let mut player = mpv::MpvManager::new(
                find_binary("mpv.exe"),
                ytdlp,
                std::env::var("KC_BRIDGE_TEST_AO").ok(),
            );
            player.instrumentals = Some(Box::new(playable));
            player.clips = Some(clips.clone());
            app.manage(clips);
            app.manage(std::sync::Arc::new(player));
            let nav_handle = app.handle().clone();
            let win_handle = nav_handle.clone();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("KodHard")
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
            if updater_enabled(app) {
                tauri::async_runtime::spawn(check_for_update(app.handle().clone()));
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building KodHard");

    app.run(|handle, event| {
        // Exit fires exactly once, after the event loop stops.
        if let RunEvent::Exit = event {
            if let Some(m) = handle.try_state::<std::sync::Arc<mpv::MpvManager>>() {
                tauri::async_runtime::block_on(m.shutdown());
            }
            if let Some(y) = handle.try_state::<std::sync::Arc<youtube::Youtube>>() {
                y.close();
            }
            if let Some(v) = handle.try_state::<vocals::Vocals>() {
                tauri::async_runtime::block_on(v.shutdown());
            }
            if let Some((update, bytes)) = PENDING_UPDATE.lock().unwrap().take() {
                if let Err(e) = update.install(bytes) {
                    eprintln!("[updater] install failed: {e}");
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const O: &str = "https://karaoke-connect.vercel.app";
    fn auth(page: &str, path: &str) -> Result<(), String> {
        authorize(&Url::parse(page).unwrap(), O, path)
    }

    #[test]
    fn allows_app_origin_known_path() {
        let p = mpv::BRIDGE_PATHS[0];
        assert!(auth("https://karaoke-connect.vercel.app/room/ABCD", p).is_ok());
    }

    #[test]
    fn rejects_other_origin_and_unknown_path() {
        let p = mpv::BRIDGE_PATHS[0];
        assert_eq!(auth("https://evil.example/", p), Err("forbidden origin".into()));
        assert!(auth("https://karaoke-connect.vercel.app/", "/nope").is_err());
    }
}
