# Karaoke Connect Desktop App Implementation Plan (Tauri)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use `- [ ]` checkboxes.

**Goal:** One Windows installer for the host PC that plays bit-perfect audio with no separate bridge, no `kcbridge://` link, no port, no CORS, and no manual mpv/yt-dlp install.

**Architecture:** A Tauri v2 shell loads the existing hosted site (`https://karaoke-connect.vercel.app`) in a locked-down WebView2 window. The Rust core owns mpv directly over a named pipe (a Rust port of `audio-bridge/mpv_bridge.py`). One Tauri command, `bridge(path, body)`, is callable only from the app origin; `src/lib/audioBridge.ts` uses it instead of HTTP when the site runs inside the app. Phones keep using the website as remotes; the website keeps working without the app.

**Tech stack:** Tauri v2 (Rust, WebView2), tokio named pipes, serde_json, `@tauri-apps/cli` (npm devDep), plugins `single-instance`, `opener`, `updater`; NSIS installer; bundled `mpv.exe` and `yt-dlp.exe` as sidecars; Vitest for the website, `cargo test` for Rust.

---

## What this fixes, and what it doesn't

| Problem seen so far | Fixed by the app? |
|---|---|
| Bridge not running / `kcbridge://` not registered | Yes: audio starts with the app |
| Browser local-network preflight, CORS origin allowlist, port 8765 conflicts | Yes: no HTTP at all |
| Users must install mpv and yt-dlp themselves | Yes: bundled, yt-dlp self-updates |
| Rebuilding the exe after every bridge change | Mostly: the web part updates by deploy, the app by auto-update |
| SmartScreen / antivirus warnings | Only with a code-signing certificate (paid) |
| Lyrics matching misses | No: that is the `fetch-lyrics` function, same for web and app |
| Ad blockers / extensions in the console | Yes: the app has no extensions |

## Decisions

1. **Tauri, not Electron.** ~10 MB installer instead of ~90 MB, and lower RAM. Cost: the bridge is rewritten in Rust, and the app relies on WebView2 (preinstalled on Windows 10/11; the NSIS installer bootstraps it if missing). WebView2 is Chromium, so YouTube embeds behave like Edge.
2. **Load the hosted site, don't bundle it.** YouTube embeds need a real web origin, and site fixes reach app users on deploy. `build.frontendDist` is the production URL; `build.devUrl` is `http://localhost:8080`.
3. **Windows only first.** WASAPI exclusive is the point.
4. **Unsigned at first** (no code-signing certificate). The updater still needs Tauri's own free update-signing keypair (`tauri signer generate`); the user generates it and stores the private key as a GitHub secret.
5. **No `@tauri-apps/api` in the website.** `app.withGlobalTauri: true` exposes `window.__TAURI__.core.invoke`, so the site needs no new dependency.

## File map

- Create `desktop/package.json` (devDep `@tauri-apps/cli`; scripts `dev` = `tauri dev`, `build` = `tauri build`)
- Create `desktop/src-tauri/Cargo.toml`, `build.rs`, `tauri.conf.json`, `capabilities/remote.json`
- Create `desktop/src-tauri/src/main.rs` (window, navigation lock, single instance, command registration, shutdown)
- Create `desktop/src-tauri/src/navigation.rs` (pure `is_app_url`, `should_open_external` + unit tests)
- Create `desktop/src-tauri/src/mpv.rs` (port of `mpv_ipc.py` + `MpvManager` + endpoint handlers + unit tests)
- Create `desktop/scripts/fetch-binaries.mjs` (pinned mpv + yt-dlp download with SHA-256 check, writes sidecar names)
- Modify `src/lib/audioBridge.ts` (use `window.__TAURI__` when present)
- Modify `src/hooks/useAudioBridge.ts`, `src/components/RoomSettings.tsx` (desktop: no launch link; web: "Get the Windows app" link)
- Later delete `audio-bridge/` and the `kcbridge` launch code (Phase 6)

---

## Phase 1: Shell that loads the site

- [ ] `desktop/` with `@tauri-apps/cli` and a Tauri v2 crate in `desktop/src-tauri/` (`tauri`, `tauri-plugin-single-instance`, `tauri-plugin-opener`, `serde`, `serde_json`, `tokio`).
- [ ] `tauri.conf.json`:
  - `identifier: app.karaokeconnect.desktop`, `productName: Karaoke Connect`.
  - `build.frontendDist: "https://karaoke-connect.vercel.app"`, `build.devUrl: "http://localhost:8080"` (user runs `bun run dev` in the repo root first; no `beforeDevCommand`).
  - `app.withGlobalTauri: true`. No window in config; `main.rs` builds it (needed for `on_navigation`).
  - `app.security.csp: null` (the remote site sets its own headers).
- [ ] `main.rs` builds the window with `WebviewWindowBuilder`:
  - `APP_URL` = `KC_APP_URL` env override, else dev/prod URL from config; `APP_ORIGIN` = its origin.
  - Navigation lock: `on_navigation(|url| ...)` allows only `APP_ORIGIN` (top-level only; iframes are not affected); any other `https:` URL opens in the default browser via the opener plugin and is cancelled. New-window requests: same rule, never open an in-app window. Reason: the `bridge` command must never be callable from another site.
  - Autoplay: `additional_browser_args("--autoplay-policy=no-user-gesture-required --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection")` (setting browser args replaces Tauri's defaults, so keep them).
  - `tauri-plugin-single-instance`: a second launch focuses the first window.
- [ ] `navigation.rs` unit tests: same origin allowed, other origin denied, `javascript:`/`file:`/malformed denied, look-alikes (`https://karaoke-connect.vercel.app.evil.com`, `https://karaoke-connect.vercel.app@evil.com`) denied, external only for `https:`.
- [ ] Verify: `npm run dev` in `desktop/` opens the room page, a YouTube song plays, lyrics and Romaji show, a phone can join by QR.

## Phase 2: mpv control in Rust

Port, keeping every check from the Python bridge:

```rust
// desktop/src-tauri/src/mpv.rs (shape)
pub fn valid_video_id(id: &str) -> bool;            // ^[A-Za-z0-9_-]{11}$, no regex crate needed
pub fn pitch_scale(semitones: i64) -> Result<f64, String>; // integer -6..=6
pub fn mpv_args(mpv: &Path, ytdlp: &Path, pipe: &str, test_ao: Option<&str>) -> Vec<String>;
pub struct MpvManager { /* spawn + connect injectable for tests */ }
impl MpvManager {
    pub async fn command(&self, cmd: Vec<Value>) -> Result<Value, String>; // 3 s timeout, kill + respawn on hang
    pub fn take_ended(&self) -> bool;
    pub async fn shutdown(&self);
}
pub const BRIDGE_PATHS: [&str; 8] = ["/health", "/play", "/pause", "/seek", "/pitch", "/volume", "/stop", "/status"];
pub async fn handle(m: &MpvManager, path: &str, body: Value) -> Result<Value, String>;
```

- [ ] Unique pipe per launch: `\\.\pipe\kc-mpv-{pid}` (fixes "already in use"). Client via `tokio::net::windows::named_pipe::ClientOptions`.
- [ ] Same `/play` order as Python: reset pitch filter, set `start`, set volume/mute, `loadfile <url> replace`, set pause. URL built only from a validated id. Same JSON response shapes as the Python bridge (`BridgeStatus` in `src/lib/audioBridge.ts`).
- [ ] Same respawn-once, 3 s watchdog, `ended` once per track, `time-pos` idle → `null`. `KC_BRIDGE_TEST_AO` env (e.g. `null`) passes through as `test_ao`.
- [ ] Tests (`cargo test`), ported from `audio-bridge/test_mpv_bridge.py`: id validation, pitch bounds, `mpv_args`, command order for `/play`, volume, respawn on broken pipe, timeout → error, `ended` fires once, idle → `null`. Fake connection via `tokio::io::duplex`, fake spawn; no real mpv.
- [ ] Shut mpv down on app exit (`RunEvent::Exit` / `ExitRequested`).

## Phase 3: Wire the website to the app

- [ ] `build.rs` declares the command in the app manifest (`tauri_build::Attributes::new().app_manifest(AppManifest::new().commands(&["bridge"]))`) so it needs an explicit permission.
- [ ] `capabilities/remote.json`: `windows: ["main"]`, `remote: { urls: ["https://karaoke-connect.vercel.app", "http://localhost:8080"] }` (localhost only in debug builds, via a separate dev capability or `cfg`), permissions `["allow-bridge"]` and nothing else. No plugin permissions for the remote origin.
- [ ] `#[tauri::command] async fn bridge(webview: Webview, state, path: String, body: Option<Value>)`: re-check `webview.url()` origin == `APP_ORIGIN` (defense in depth), check `path` is in `BRIDGE_PATHS`, then `handle()`. Errors return `Err(String)` → the JS promise rejects, which the client treats like an HTTP failure.
- [ ] `src/lib/audioBridge.ts`, inside `bridgeFetch`, first lines:

```ts
const tauri = (window as { __TAURI__?: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } } }).__TAURI__;
if (tauri) return tauri.core.invoke('bridge', { path, body: body ?? null }) as Promise<T>;
```

- [ ] `useAudioBridge.ts`: when `window.__TAURI__` exists, skip the `kcbridge://` launch. `RoomSettings.tsx`: in the browser, replace "Run KaraokeConnect-AudioBridge.exe once…" with a "Get the Windows app" link to the latest GitHub release.
- [ ] Verify with `KC_BRIDGE_TEST_AO=null` (silent): Connected, iframe muted, seek/skip/pitch/volume reach mpv, song end advances once, killing mpv falls back to browser audio. Then once with real WASAPI. Also confirm `window.__TAURI__` is injected on the remote origin, and that a page on another origin (e.g. open devtools, `location = 'https://example.com'`) is blocked by the navigation lock.

## Phase 4: Bundle mpv and yt-dlp

- [ ] `fetch-binaries.mjs` downloads pinned versions from the official sources (mpv Windows build, yt-dlp GitHub release), checks SHA-256, writes `desktop/src-tauri/bin/mpv-x86_64-pc-windows-msvc.exe` and `yt-dlp-x86_64-pc-windows-msvc.exe` (git-ignored; Tauri sidecar naming).
- [ ] `tauri.conf.json`: `bundle.externalBin: ["bin/mpv", "bin/yt-dlp"]`. At runtime they sit next to the app exe (triple suffix stripped): resolve via `std::env::current_exe()?.parent()`. No shell plugin needed.
- [ ] On app start, run `yt-dlp -U` in the background (per-user install dir is writable). If it fails, keep the bundled one.
- [ ] Licenses: mpv is GPL/LGPL, so ship its license text and a source link via `bundle.resources` (`licenses/`). yt-dlp is Unlicense. The repo itself has no license: **the user picks one** (not decided by an agent).

## Phase 5: Installer and updates

- [ ] `bundle.targets: ["nsis"]`, `bundle.windows.nsis.installMode: "currentUser"` (no admin), Start-menu shortcut, WebView2 `downloadBootstrapper`.
- [ ] `tauri-plugin-updater` against GitHub Releases (`latest.json` endpoint); check on start, install on quit. `plugins.updater.pubkey` from the user's `tauri signer generate`; `bundle.createUpdaterArtifacts: true`.
- [ ] GitHub Action on tag `desktop-v*` using `tauri-apps/tauri-action`: `cargo test`, fetch binaries, build, publish release. Secrets: `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
- [ ] Later: code-signing certificate to remove SmartScreen warnings.

## Phase 6: Retire the old bridge

After one release where the app works for you:
- [ ] Delete `audio-bridge/`, the `kcbridge://` launch code in `useAudioBridge.ts`, and the HTTP path in `audioBridge.ts` (keep only the Tauri path).
- [ ] Update `CLAUDE.md`.
- [ ] Optional cleanup: remove `HKCU\Software\Classes\kcbridge` in the installer.

## Risks

- **Remote IPC:** safe only with the navigation lock, a capability scoped to the exact app origin with only `allow-bridge`, and the in-command origin check. Never grant plugin permissions to the remote origin.
- **`withGlobalTauri` on a remote page:** must be verified in Phase 3. Fallback: `window.__TAURI_INTERNALS__.invoke`, still without an npm dependency.
- **WebView2 and YouTube:** some videos refuse embedding (already handled by `handleUnplayable`).
- **yt-dlp breakage:** mitigated by self-update; if YouTube blocks it, the app falls back to browser audio as today.
- **Size:** ~10 MB installer plus ~30 MB for mpv and yt-dlp.
