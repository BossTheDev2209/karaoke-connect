//! Optional YouTube sign-in, used only after YouTube refused a lookup with its bot check.
//!
//! The browser side runs as a separate process of this exe (`--youtube-window`) with its own WebView2 profile. That
//! process never builds the Tauri app: there is no `bridge`, no command and no injected script in it. The person types
//! into Google's page; nothing here reads it. The cookies stay in that profile (WebView2 encrypts them with the
//! Windows account) and are copied into a file only for the moment of a lookup.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::future::Future;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::time::Instant;
use url::Url;

pub const WINDOW_FLAG: &str = "--youtube-window";
const START: &str = "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F";
const YOUTUBE: &str = "https://www.youtube.com/";
/// Google's sign-in and the pages it passes through. The .co.th host is the country hop of a Thai account.
/// shortcut: other countries' hops are refused and logged; add the host when vocals.log names one.
const HOSTS: [&str; 7] = ["accounts.google.com", "accounts.google.co.th", "accounts.youtube.com", "www.youtube.com", "youtube.com",
                          "myaccount.google.com", "gds.google.com"];
/// What yt-dlp needs to act as the signed-in person. Nothing else leaves the profile.
const NEEDED: [&str; 16] = ["LOGIN_INFO", "SID", "HSID", "SSID", "APISID", "SAPISID", "SIDCC", "PREF",
    "__Secure-1PSID", "__Secure-3PSID", "__Secure-1PAPISID", "__Secure-3PAPISID", "__Secure-1PSIDTS", "__Secure-3PSIDTS",
    "__Secure-1PSIDCC", "__Secure-3PSIDCC"];
/// After a refusal the cookies are used this long, then lookups go without them again: refusals pass within tens of
/// minutes (the longest wait between background tries is the same), and the account is exposed no longer than that.
const USE_FOR: Duration = Duration::from_secs(30 * 60);

const EXPIRED: &str = "The YouTube sign-in has expired. Sign in again.";
const NOT_ACCEPTED: &str = "Google does not allow signing in from this window.";
const UNREADABLE: &str = "Could not read the YouTube sign-in.";

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct Cookie { domain: String, path: String, name: String, value: String, secure: bool, expires: i64 }

/// Only https, only the sign-in's hosts, no user name or other port in the address.
pub fn allowed(url: &str) -> bool {
    Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https" && u.username().is_empty() && u.password().is_none() && u.port().is_none()
            && u.host_str().is_some_and(|h| HOSTS.contains(&h))
    })
}

fn needed(c: &Cookie) -> bool {
    matches!(c.domain.as_str(), ".youtube.com" | "youtube.com" | ".www.youtube.com" | "www.youtube.com")
        && NEEDED.contains(&c.name.as_str())
        && ![&c.domain, &c.path, &c.value].iter().any(|s| s.contains(['\t', '\r', '\n']))
}

fn is_login(cookies: &[Cookie]) -> bool {
    let has = |n: &str| cookies.iter().any(|c| needed(c) && c.name == n && !c.value.is_empty());
    has("LOGIN_INFO") && (has("SAPISID") || has("__Secure-3PAPISID"))
}

/// The Netscape cookie file yt-dlp reads.
fn netscape(cookies: &[Cookie]) -> String {
    let flag = |b: bool| if b { "TRUE" } else { "FALSE" };
    let lines = cookies.iter().filter(|c| needed(c)).map(|c| {
        format!("{}\t{}\t{}\t{}\t{}\t{}\t{}\n", c.domain, flag(c.domain.starts_with('.')), c.path, flag(c.secure), c.expires.max(0), c.name, c.value)
    });
    format!("# Netscape HTTP Cookie File\n{}", lines.collect::<String>())
}

/// A directory or a new file that only its owner (this user) can open; files made inside the directory inherit that.
#[cfg(windows)]
mod private {
    use std::fs::File;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::FromRawHandle;
    use std::path::Path;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
    use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
    use windows::Win32::Storage::FileSystem::{CreateDirectoryW, CreateFileW, CREATE_NEW, FILE_ATTRIBUTE_TEMPORARY, FILE_GENERIC_WRITE, FILE_SHARE_NONE};

    fn with_owner_only<T>(path: &Path, make: impl FnOnce(PCWSTR, &SECURITY_ATTRIBUTES) -> windows::core::Result<T>) -> std::io::Result<T> {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        let mut sd = PSECURITY_DESCRIPTOR::default();
        // protected (nothing inherited from above), full access for the owner, passed on to what is made inside
        unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(w!("D:P(A;OICI;FA;;;OW)"), SDDL_REVISION_1, &mut sd, None) }?;
        let sa = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: sd.0, bInheritHandle: false.into() };
        let made = make(PCWSTR(wide.as_ptr()), &sa);
        unsafe { LocalFree(Some(HLOCAL(sd.0))) };
        Ok(made?)
    }

    pub fn dir(path: &Path) -> std::io::Result<()> {
        if path.is_dir() { return Ok(()); }
        with_owner_only(path, |p, sa| unsafe { CreateDirectoryW(p, Some(sa)) })
    }

    pub fn file(path: &Path) -> std::io::Result<File> {
        let handle = with_owner_only(path, |p, sa| unsafe {
            CreateFileW(p, FILE_GENERIC_WRITE.0, FILE_SHARE_NONE, Some(sa), CREATE_NEW, FILE_ATTRIBUTE_TEMPORARY, None)
        })?;
        Ok(unsafe { File::from_raw_handle(handle.0) })
    }
}

/// The cookie file of one lookup. Dropping it deletes it, whatever happened to the lookup.
pub struct Jar(PathBuf);
impl Jar {
    pub fn path(&self) -> &Path { &self.0 }
}
impl Drop for Jar {
    fn drop(&mut self) {
        for _ in 0..20 {
            match std::fs::remove_file(&self.0) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => std::thread::sleep(Duration::from_millis(50)),
                _ => return,
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Outcome { SignedIn, Cancelled, Refused, Failed }

type Fut<T> = Pin<Box<dyn Future<Output = T> + Send>>;
/// The browser process. Replaced by a fake in tests.
pub trait Browser: Send + Sync {
    /// Shows the sign-in window and waits until it is over. Dropping the future closes the window.
    fn sign_in(&self, profile: PathBuf) -> Fut<Outcome>;
    fn cookies(&self, profile: PathBuf) -> Fut<Option<Vec<Cookie>>>;
}

#[derive(Default)]
struct State {
    signed_in: bool,
    signing: Option<tokio::task::AbortHandle>,
    error: Option<&'static str>,
    /// Counts sign-ins and sign-outs: what was read before one of them is not used after it.
    generation: u64,
    use_until: Option<Instant>,
    /// Signed-in lookups were refused too: none until then.
    refused_until: Option<Instant>,
    /// A sign-in succeeded since the lookups last looked.
    fresh: bool,
}

pub struct Youtube { dir: PathBuf, browser: Box<dyn Browser>, st: Mutex<State> }

impl Youtube {
    /// `dir` is this feature's own folder. Removes what a crashed run may have left.
    pub fn new(dir: PathBuf, browser: Box<dyn Browser>) -> Arc<Self> {
        let _ = std::fs::create_dir_all(&dir);
        let y = Self { dir, browser, st: Default::default() };
        y.sweep();
        if y.dir.join("wipe").exists() { wipe_profile(&y.dir); }
        y.st.lock().unwrap().signed_in = y.dir.join("signed-in").exists();
        Arc::new(y)
    }

    /// The app is exiting: the sign-in window goes (an update replaces this exe) and no cookie file stays.
    pub fn close(&self) {
        if let Some(t) = self.st.lock().unwrap().signing.take() { t.abort(); }
        self.sweep();
    }

    /// Deletes every cookie file.
    pub fn sweep(&self) { let _ = std::fs::remove_dir_all(self.dir.join("cookies")); }

    pub fn status(&self, limited_for: Option<Duration>) -> Value {
        let s = self.st.lock().unwrap();
        json!({ "signedIn": s.signed_in, "signingIn": s.signing.is_some(), "limited": limited_for.is_some(),
                "retryInSec": limited_for.map(|d| d.as_secs_f64().ceil() as u64), "error": s.error })
    }

    /// True once after a successful sign-in.
    pub fn take_fresh(&self) -> bool { std::mem::take(&mut self.st.lock().unwrap().fresh) }

    /// Returns at once; the outcome shows in `status`.
    pub fn sign_in(self: &Arc<Self>) {
        let mut s = self.st.lock().unwrap();
        if s.signing.is_some() { return; }
        s.generation += 1;
        (s.signed_in, s.error, s.use_until, s.refused_until) = (false, None, None, None);
        let _ = std::fs::remove_file(self.dir.join("signed-in"));
        let (me, generation) = (self.clone(), s.generation);
        let task = tokio::spawn(async move {
            // a fresh profile: an old session's cookies must not pass for this sign-in
            let dir = me.dir.clone();
            let _ = tokio::task::spawn_blocking(move || wipe_profile(&dir)).await;
            let outcome = me.browser.sign_in(me.dir.join("profile")).await;
            let mut s = me.st.lock().unwrap();
            if s.generation != generation { return; }
            s.signing = None;
            match outcome {
                Outcome::SignedIn => {
                    let _ = std::fs::write(me.dir.join("signed-in"), b"");
                    (s.signed_in, s.fresh) = (true, true);
                }
                Outcome::Cancelled => {}
                Outcome::Refused => s.error = Some(NOT_ACCEPTED),
                Outcome::Failed => s.error = Some("Could not open the sign-in window."),
            }
        });
        s.signing = Some(task.abort_handle());
    }

    pub fn sign_out(self: &Arc<Self>) {
        self.forget(None);
        self.sweep();
        let _ = std::fs::write(self.dir.join("wipe"), b""); // stays if the profile is still held open
        let dir = self.dir.clone();
        tokio::task::spawn_blocking(move || wipe_profile(&dir));
    }

    fn forget(&self, error: Option<&'static str>) {
        let mut s = self.st.lock().unwrap();
        s.generation += 1;
        if let Some(t) = s.signing.take() { t.abort(); }
        (s.signed_in, s.error, s.use_until, s.refused_until, s.fresh) = (false, error, None, None, false);
        let _ = std::fs::remove_file(self.dir.join("signed-in"));
    }

    /// YouTube said the cookies are no longer good.
    pub fn expired(&self) { self.forget(Some(EXPIRED)); }

    /// YouTube refused the signed-in lookup too.
    pub fn refused(&self) {
        let mut s = self.st.lock().unwrap();
        if !s.signed_in { return; } // expired on the way: that is what to say
        (s.use_until, s.refused_until) = (None, Some(Instant::now() + USE_FOR));
        s.error = Some("YouTube refused the signed-in request too.");
    }

    /// The cookie file for a lookup that follows an earlier refusal; None while lookups go without cookies.
    pub async fn jar(&self) -> Option<Jar> {
        if !self.st.lock().unwrap().use_until.is_some_and(|t| Instant::now() < t) { return None; }
        self.export().await
    }

    /// A lookup without cookies was just refused: the cookie file for asking again, if signed in.
    pub async fn jar_after_refusal(&self) -> Option<Jar> {
        {
            let mut s = self.st.lock().unwrap();
            if !s.signed_in || s.refused_until.is_some_and(|t| Instant::now() < t) { return None; }
            s.use_until = Some(Instant::now() + USE_FOR);
        }
        self.export().await
    }

    async fn export(&self) -> Option<Jar> {
        let generation = { let s = self.st.lock().unwrap(); if !s.signed_in { return None; } s.generation };
        let cookies = self.browser.cookies(self.dir.join("profile")).await;
        if self.st.lock().unwrap().generation != generation { return None; } // signed out meanwhile
        let Some(cookies) = cookies else {
            self.st.lock().unwrap().error = Some(UNREADABLE);
            return None;
        };
        if !is_login(&cookies) { self.expired(); return None; }
        match self.write(&netscape(&cookies)) {
            Ok(jar) => Some(jar),
            Err(_) => { self.st.lock().unwrap().error = Some(UNREADABLE); None }
        }
    }

    #[cfg(windows)]
    fn write(&self, text: &str) -> std::io::Result<Jar> {
        static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let dir = self.dir.join("cookies");
        private::dir(&dir)?;
        let jar = Jar(dir.join(format!("{}-{}.txt", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::SeqCst))));
        private::file(jar.path())?.write_all(text.as_bytes())?;
        Ok(jar)
    }
}

/// Deletes the browser profile. The browser's processes let go a moment after their window is closed.
fn wipe_profile(dir: &Path) {
    for _ in 0..50 {
        match std::fs::remove_dir_all(dir.join("profile")) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => std::thread::sleep(Duration::from_millis(100)),
            _ => { let _ = std::fs::remove_file(dir.join("wipe")); return; }
        }
    }
}

// ---- the parent's side of the browser process ----

/// Runs this exe as the browser process. Cookies come back through the pipe, never through arguments or files.
pub struct Window { pub log: crate::video::Log }

impl Window {
    async fn run(mode: &str, profile: PathBuf, limit: Duration) -> Option<Vec<String>> {
        let mut cmd = tokio::process::Command::new(std::env::current_exe().ok()?);
        cmd.arg(WINDOW_FLAG).arg(mode).arg(profile)
            .stdin(Stdio::piped()) // closes with this app, and the window with it
            .stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        let mut child = cmd.spawn().ok()?;
        let _stdin = child.stdin.take();
        let out = tokio::time::timeout(limit, child.wait_with_output()).await.ok()?.ok()?;
        out.status.success().then(|| String::from_utf8_lossy(&out.stdout).lines().map(String::from).collect())
    }
}

impl Browser for Arc<Window> {
    fn sign_in(&self, profile: PathBuf) -> Fut<Outcome> {
        let me = self.clone();
        Box::pin(async move {
            // ten minutes to finish signing in
            let Some(lines) = Window::run("signin", profile, Duration::from_secs(600)).await else { return Outcome::Failed };
            for host in lines.iter().filter_map(|l| l.strip_prefix("blocked ")) { (me.log)(&format!("sign-in | refused to open {host}")); }
            match lines.last().map(String::as_str) {
                Some("signed-in") => Outcome::SignedIn,
                Some("refused") => Outcome::Refused,
                Some("cancelled") => Outcome::Cancelled,
                _ => Outcome::Failed,
            }
        })
    }

    fn cookies(&self, profile: PathBuf) -> Fut<Option<Vec<Cookie>>> {
        Box::pin(async move {
            let lines = Window::run("cookies", profile, Duration::from_secs(20)).await?;
            serde_json::from_str(lines.last()?).ok()
        })
    }
}

// ---- the browser process ----

/// `--youtube-window signin|cookies <profile>`. Plain tao and wry: no Tauri, so no commands and no scripts.
#[cfg(windows)]
pub fn window_main(mode: &str, profile: &str) -> i32 {
    use tao::dpi::LogicalSize;
    use tao::event::{Event, WindowEvent};
    use tao::event_loop::{ControlFlow, EventLoopBuilder};
    use tao::window::WindowBuilder;
    use wry::{NewWindowResponse, WebContext, WebViewBuilder, WebViewBuilderExtWindows};

    enum Msg { At(String), Blocked(String) }
    let visible = match mode { "signin" => true, "cookies" => false, _ => return 2 };

    std::thread::spawn(|| { // the app is gone: so is this window
        for line in std::io::stdin().lock().lines() { if line.is_err() { break; } }
        std::process::exit(1);
    });

    let events = EventLoopBuilder::<Msg>::with_user_event().build();
    let Ok(window) = WindowBuilder::new().with_title("Sign in to YouTube").with_inner_size(LogicalSize::new(520.0, 720.0))
        .with_visible(visible).build(&events) else { return 1 };
    let mut context = WebContext::new(Some(PathBuf::from(profile)));
    // wry's default also turns SmartScreen off; keep it on
    let mut builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI");
    if visible {
        let (at, popup) = (events.create_proxy(), events.create_proxy());
        builder = builder
            .with_url(START)
            .with_navigation_handler(move |url| {
                let ok = allowed(&url);
                let _ = at.send_event(if ok { Msg::At(url) } else { Msg::Blocked(url) });
                ok
            })
            .with_new_window_req_handler(move |url, _| { let _ = popup.send_event(Msg::Blocked(url)); NewWindowResponse::Deny })
            .with_download_started_handler(|_, _| false);
    }
    let Ok(webview) = builder.build(&window) else { return 1 };

    let read = move |webview: &wry::WebView| -> Option<Vec<Cookie>> {
        Some(webview.cookies_for_url(YOUTUBE).ok()?.iter().map(|c| Cookie {
            domain: c.domain().unwrap_or("").into(), path: c.path().unwrap_or("/").into(), name: c.name().into(), value: c.value().into(),
            secure: c.secure() == Some(true), expires: c.expires_datetime().map_or(0, |t| t.unix_timestamp()),
        }).filter(needed).collect())
    };
    let say = |line: &str| { let mut out = std::io::stdout(); let _ = writeln!(out, "{line}"); let _ = out.flush(); };
    let (mut host, mut refused, mut done) = (String::new(), false, false);
    let mut check = std::time::Instant::now(); // when to look for the login cookies next
    events.run(move |event, _, flow| {
        let _keep = (&window, &context);
        if done { return; } // events still queued after the answer: say it once
        if !visible {
            done = true;
            *flow = match read(&webview).and_then(|c| serde_json::to_string(&c).ok()) {
                Some(json) => { say(&json); ControlFlow::Exit }
                None => ControlFlow::ExitWithCode(1),
            };
            return;
        }
        *flow = ControlFlow::WaitUntil(check);
        match event {
            Event::UserEvent(Msg::At(url)) => {
                if let Ok(u) = Url::parse(&url) {
                    refused |= u.path().contains("/signin/rejected"); // Google's "this browser may not be secure"
                    host = u.host_str().unwrap_or("").to_string();
                    window.set_title(&format!("Sign in to YouTube - https://{host}"));
                }
            }
            // the host only: the rest of such an address can carry account data
            Event::UserEvent(Msg::Blocked(url)) => say(&format!("blocked {}", Url::parse(&url).ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_default())),
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                say(if refused { "refused" } else { "cancelled" });
                (done, *flow) = (true, ControlFlow::Exit);
            }
            Event::NewEvents(_) if std::time::Instant::now() >= check => {
                check = std::time::Instant::now() + Duration::from_secs(1);
                *flow = ControlFlow::WaitUntil(check);
                // back on YouTube, so every hop that sets a cookie has happened
                if host == "www.youtube.com" && read(&webview).is_some_and(|c| is_login(&c)) {
                    say("signed-in");
                    (done, *flow) = (true, ControlFlow::Exit);
                }
            }
            _ => {}
        }
    })
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    use tokio::sync::Semaphore;
    use tokio::time::sleep;

    pub fn cookie(domain: &str, name: &str, value: &str) -> Cookie {
        Cookie { domain: domain.into(), path: "/".into(), name: name.into(), value: value.into(), secure: true, expires: 2_000_000_000 }
    }
    pub fn login() -> Vec<Cookie> { vec![cookie(".youtube.com", "LOGIN_INFO", "secret-login"), cookie(".youtube.com", "SAPISID", "secret-api")] }

    #[derive(Default)]
    pub struct Fake {
        pub cookies: Mutex<Vec<Cookie>>,
        pub outcome: Mutex<Option<Outcome>>,
        pub exports: AtomicUsize,
        /// When set, a sign-in waits for a permit.
        pub hold: Mutex<Option<Arc<Semaphore>>>,
    }
    impl Browser for Arc<Fake> {
        fn sign_in(&self, _: PathBuf) -> Fut<Outcome> {
            let me = self.clone();
            Box::pin(async move {
                let hold = me.hold.lock().unwrap().clone();
                if let Some(h) = hold { h.acquire().await.unwrap().forget(); }
                me.outcome.lock().unwrap().unwrap_or(Outcome::SignedIn)
            })
        }
        fn cookies(&self, _: PathBuf) -> Fut<Option<Vec<Cookie>>> {
            self.exports.fetch_add(1, SeqCst);
            let c = self.cookies.lock().unwrap().clone();
            Box::pin(async move { Some(c) })
        }
    }

    pub fn tmp() -> PathBuf {
        static N: AtomicUsize = AtomicUsize::new(0);
        let p = std::env::temp_dir().join(format!("kc-yt-{}-{}", std::process::id(), N.fetch_add(1, SeqCst)));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    pub fn fake() -> (Arc<Youtube>, Arc<Fake>, PathBuf) {
        let (dir, fake) = (tmp(), Arc::new(Fake::default()));
        *fake.cookies.lock().unwrap() = login();
        (Youtube::new(dir.clone(), Box::new(fake.clone())), fake, dir)
    }

    pub async fn signed_in() -> (Arc<Youtube>, Arc<Fake>, PathBuf) {
        let (y, f, dir) = fake();
        y.sign_in();
        for _ in 0..200 {
            if y.status(None)["signedIn"] == true { return (y, f, dir); }
            sleep(Duration::from_millis(5)).await;
        }
        panic!("never signed in");
    }

    fn files(dir: &Path) -> usize { std::fs::read_dir(dir.join("cookies")).map_or(0, |d| d.count()) }

    #[test]
    fn only_the_sign_in_hosts_over_https() {
        for ok in ["https://accounts.google.com/v3/signin/identifier?x=1", "https://accounts.google.co.th/accounts/SetSID",
                   "https://accounts.youtube.com/accounts/SetSID", "https://www.youtube.com/"] {
            assert!(allowed(ok), "{ok}");
        }
        for no in ["http://accounts.google.com/", "https://accounts.google.com.evil.com/", "https://evilaccounts.google.com/",
                   "https://accounts-google.com/", "https://google.com/", "https://drive.google.com/", "https://accounts.google.xyz/",
                   "https://user@accounts.google.com/", "https://accounts.google.com@evil.com/", "https://accounts.google.com:8443/",
                   "https://youtube.com.evil.com/", "https://xn--accunts-n4a.google.com/", "javascript:alert(1)", "data:text/html,x",
                   "file:///C:/x", "about:blank", ""] {
            assert!(!allowed(no), "{no}");
        }
        assert!(allowed(START));
    }

    #[test]
    fn the_cookie_file_holds_only_the_needed_youtube_cookies() {
        let mut all = login();
        all.push(cookie(".google.com", "SID", "other-site"));
        all.push(cookie(".youtube.com.evil.com", "SID", "lookalike"));
        all.push(cookie(".youtube.com", "VISITOR_INFO1_LIVE", "not-needed"));
        all.push(cookie(".youtube.com", "SID", "bad\nvalue"));
        let mut host_only = cookie("www.youtube.com", "PREF", "tz=1");
        (host_only.secure, host_only.expires) = (false, -5);
        all.push(host_only);
        assert_eq!(netscape(&all), "# Netscape HTTP Cookie File\n\
            .youtube.com\tTRUE\t/\tTRUE\t2000000000\tLOGIN_INFO\tsecret-login\n\
            .youtube.com\tTRUE\t/\tTRUE\t2000000000\tSAPISID\tsecret-api\n\
            www.youtube.com\tFALSE\t/\tFALSE\t0\tPREF\ttz=1\n");
        assert!(is_login(&all) && !is_login(&all[1..]) && !is_login(&all[..1]) && !is_login(&[]));
    }

    #[tokio::test]
    async fn the_file_is_the_owners_alone_and_gone_when_the_lookup_ends() {
        let (y, _, dir) = signed_in().await;
        assert!(y.jar().await.is_none(), "not before a refusal");
        let jar = y.jar_after_refusal().await.unwrap();
        assert!(std::fs::read_to_string(jar.path()).unwrap().contains("secret-login"));
        for p in [dir.join("cookies"), jar.path().to_path_buf()] {
            let out = std::process::Command::new("icacls").arg(&p).output().unwrap();
            let acl = String::from_utf8_lossy(&out.stdout);
            assert_eq!(acl.matches(":(").count(), 1, "{acl}");
            assert!(acl.contains("OWNER RIGHTS:") && acl.contains("(F)"), "{acl}");
        }
        let path = jar.path().to_path_buf();
        drop(jar);
        assert!(!path.exists());
        // the next lookups use it too, without another refusal
        assert!(y.jar().await.is_some());
        assert_eq!(files(&dir), 0);
    }

    #[tokio::test]
    async fn leftovers_are_removed_at_start() {
        let (_, _, dir) = fake();
        std::fs::create_dir_all(dir.join("cookies")).unwrap();
        std::fs::write(dir.join("cookies/old.txt"), "secret").unwrap();
        std::fs::create_dir_all(dir.join("profile")).unwrap();
        std::fs::write(dir.join("wipe"), "").unwrap();
        Youtube::new(dir.clone(), Box::new(Arc::new(Fake::default())));
        assert!(!dir.join("cookies").exists() && !dir.join("profile").exists() && !dir.join("wipe").exists());
    }

    #[tokio::test]
    async fn status_follows_sign_in_cancel_refusal_and_sign_out() {
        let (y, f, dir) = fake();
        let idle = json!({ "signedIn": false, "signingIn": false, "limited": false, "retryInSec": null, "error": null });
        assert_eq!(y.status(None), idle);
        assert_eq!(y.status(Some(Duration::from_millis(1500)))["retryInSec"], 2);
        let hold = Arc::new(Semaphore::new(0));
        *f.hold.lock().unwrap() = Some(hold.clone());
        for (outcome, error) in [(Outcome::Cancelled, Value::Null), (Outcome::Refused, json!(NOT_ACCEPTED))] {
            *f.outcome.lock().unwrap() = Some(outcome);
            y.sign_in();
            y.sign_in(); // a second click opens no second window
            assert_eq!(y.status(None)["signingIn"], true);
            hold.add_permits(1);
            while y.status(None)["signingIn"] == true { sleep(Duration::from_millis(5)).await; }
            assert_eq!(y.status(None), json!({ "signedIn": false, "signingIn": false, "limited": false, "retryInSec": null, "error": error }));
        }
        // sign out while the window is open closes it
        y.sign_in();
        y.sign_out();
        hold.add_permits(1);
        sleep(Duration::from_millis(30)).await;
        assert_eq!(y.status(None), idle);

        *f.outcome.lock().unwrap() = None;
        *f.hold.lock().unwrap() = None;
        y.sign_in();
        while y.status(None)["signingIn"] == true { sleep(Duration::from_millis(5)).await; }
        assert!(y.take_fresh() && !y.take_fresh());
        assert!(Youtube::new(dir.clone(), Box::new(f.clone())).status(None)["signedIn"] == true, "kept over a restart");
        std::fs::create_dir_all(dir.join("profile")).unwrap();
        y.sign_out();
        assert_eq!(y.status(None), idle);
        while dir.join("profile").exists() { sleep(Duration::from_millis(5)).await; }
        assert!(Youtube::new(dir, Box::new(f)).status(None)["signedIn"] == false);
    }

    #[tokio::test]
    async fn cookies_that_no_longer_sign_in_end_the_session() {
        let (y, f, dir) = signed_in().await;
        f.cookies.lock().unwrap().clear();
        assert!(y.jar_after_refusal().await.is_none());
        assert_eq!(y.status(None)["error"], EXPIRED);
        assert!(y.status(None)["signedIn"] == false && files(&dir) == 0);
        assert!(y.jar_after_refusal().await.is_none() && y.jar().await.is_none());
        assert_eq!(f.exports.load(SeqCst), 1, "no loop");
    }

    /// The app's one capability names only the main window, and the sign-in process has no Tauri in it at all.
    #[test]
    fn the_sign_in_window_cannot_reach_a_command() {
        let cap: Value = serde_json::from_str(include_str!("../capabilities/app.json")).unwrap();
        assert_eq!(cap["windows"], json!(["main"]));
        assert!(cap.get("remote").is_none() && cap.get("webviews").is_none());
        assert_eq!(std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities")).unwrap().count(), 1);
        let framework = ["ta", "uri::"].concat(); // split, or this line would find itself
        assert!(!include_str!("youtube.rs").contains(&framework));
        let main = include_str!("main.rs");
        assert!(main.find("youtube::window_main").unwrap() < main.find("::Builder::default()").unwrap());
    }
}
