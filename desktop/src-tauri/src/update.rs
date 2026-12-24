//! `/update`: the app's own version and its updates. A new version is downloaded in the background, but installed only
//! when the user asks: the installer shows a window and opens the app again, which looks like malware after a plain quit.
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

#[derive(Clone, Copy, Debug, PartialEq, Default)]
enum Phase {
    /// A build without an updater (development).
    #[default]
    Off,
    Idle,
    Checking,
    Downloading,
    /// Downloaded; waits for "install".
    Ready,
    /// Nothing newer.
    Current,
    Failed,
}

impl Phase {
    fn name(self) -> &'static str {
        match self {
            Self::Off => "off", Self::Idle => "idle", Self::Checking => "checking", Self::Downloading => "downloading",
            Self::Ready => "ready", Self::Current => "current", Self::Failed => "failed",
        }
    }
}

type Download = (tauri_plugin_updater::Update, Vec<u8>);

#[derive(Default)]
struct State { phase: Phase, next: Option<String>, progress: f64, file: Option<Download>, install: bool }

impl State {
    fn json(&self, version: &str) -> Value {
        json!({ "version": version, "state": self.phase.name(), "next": self.next, "progress": self.progress })
    }

    /// True when a check may start now: one at a time, and none once a version is waiting.
    fn begin(&mut self) -> bool {
        let free = matches!(self.phase, Phase::Idle | Phase::Current | Phase::Failed);
        if free { (self.phase, self.next, self.progress) = (Phase::Checking, None, 0.0); }
        free
    }
}

#[derive(Clone, Default)]
pub struct Updates(Arc<Mutex<State>>);

impl Updates {
    /// At launch, when the build has an updater.
    pub fn start(&self, app: &tauri::AppHandle) {
        self.0.lock().unwrap().phase = Phase::Idle;
        self.check(app);
    }

    pub fn handle(&self, app: &tauri::AppHandle, body: &Value) -> Result<Value, String> {
        match body["action"].as_str() {
            Some("status") => {}
            Some("check") => self.check(app),
            Some("install") => {
                let mut s = self.0.lock().unwrap();
                if s.phase != Phase::Ready { return Err("no update is ready".into()); }
                s.install = true;
                app.exit(0); // the installer starts in `RunEvent::Exit`, after mpv and the vocal engine are gone
            }
            _ => return Err("action must be status, check or install".into()),
        }
        Ok(self.0.lock().unwrap().json(&app.package_info().version.to_string()))
    }

    /// The downloaded version, when the user asked for it.
    pub fn take(&self) -> Option<Download> {
        let mut s = self.0.lock().unwrap();
        if s.install { s.file.take() } else { None }
    }

    fn check(&self, app: &tauri::AppHandle) {
        if !self.0.lock().unwrap().begin() { return; }
        let (me, app) = (self.clone(), app.clone());
        tauri::async_runtime::spawn(async move {
            if let Err(e) = me.fetch(&app).await {
                eprintln!("[updater] {e}");
                me.0.lock().unwrap().phase = Phase::Failed;
            }
        });
    }

    async fn fetch(&self, app: &tauri::AppHandle) -> Result<(), tauri_plugin_updater::Error> {
        use tauri_plugin_updater::UpdaterExt;
        let Some(update) = app.updater()?.check().await? else {
            self.0.lock().unwrap().phase = Phase::Current;
            return Ok(());
        };
        {
            let mut s = self.0.lock().unwrap();
            (s.phase, s.next) = (Phase::Downloading, Some(update.version.clone()));
        }
        let mut got = 0;
        let bytes = update.download(|n, total| {
            got += n as u64;
            if let Some(t) = total.filter(|t| *t > 0) { self.0.lock().unwrap().progress = got as f64 / t as f64; }
        }, || {}).await?;
        let mut s = self.0.lock().unwrap();
        (s.phase, s.file) = (Phase::Ready, Some((update, bytes)));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_check_at_a_time_and_none_without_an_updater() {
        for (phase, may) in [(Phase::Off, false), (Phase::Idle, true), (Phase::Checking, false), (Phase::Downloading, false),
            (Phase::Ready, false), (Phase::Current, true), (Phase::Failed, true)] {
            let mut s = State { phase, ..Default::default() };
            assert_eq!(s.begin(), may, "{phase:?}");
            assert_eq!(s.phase, if may { Phase::Checking } else { phase });
        }
    }

    #[test]
    fn says_what_is_waiting() {
        let s = State { phase: Phase::Ready, next: Some("9.9.9".into()), progress: 1.0, ..Default::default() };
        assert_eq!(s.json("0.7.0"), json!({ "version": "0.7.0", "state": "ready", "next": "9.9.9", "progress": 1.0 }));
    }

    #[test]
    fn a_plain_quit_installs_nothing() {
        let u = Updates::default();
        u.0.lock().unwrap().phase = Phase::Ready;
        assert!(u.take().is_none() && !u.0.lock().unwrap().install);
    }
}
