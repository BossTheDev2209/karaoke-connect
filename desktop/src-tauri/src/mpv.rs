//! mpv control over its JSON IPC (ported from the retired Python bridge).
//! `handle()` replaces the HTTP routes: same paths, same JSON shapes, `Err(String)` where HTTP errored.
use serde_json::{json, Value};
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::Mutex as StdMutex;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::Mutex;
use tokio::time::{sleep, timeout};

pub const VERSION: &str = "0.1.0";
pub const BRIDGE_PATHS: [&str; 10] =
    ["/health", "/vocals", "/video", "/play", "/pause", "/seek", "/pitch", "/volume", "/stop", "/status"];
const CMD_TIMEOUT: Duration = Duration::from_secs(3);

pub fn valid_video_id(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn youtube_url(id: &str) -> Result<String, String> {
    if valid_video_id(id) { Ok(format!("https://www.youtube.com/watch?v={id}")) } else { Err("invalid YouTube video id".into()) }
}

pub fn pitch_scale(semitones: i64) -> Result<f64, String> {
    if !(-6..=6).contains(&semitones) {
        return Err("semitones must be an integer from -6 to 6".into());
    }
    Ok(2f64.powf(semitones as f64 / 12.0))
}

fn pitch_af(scale: f64) -> String {
    format!("@pitch:rubberband=pitch-scale={scale:?}") // {:?} keeps "1.0", as Python's repr does
}

pub fn mpv_args(mpv: &Path, ytdlp: &Path, pipe: &str, test_ao: Option<&str>) -> Vec<String> {
    // test_ao (dev/test only, e.g. "null"): no audio device, no exclusive mode
    let test_ao = test_ao.filter(|s| !s.is_empty());
    let mut a = vec![
        mpv.display().to_string(), "--no-video".into(),
        format!("--ao={}", test_ao.unwrap_or("wasapi")),
    ];
    // exclusive mode is set per song by /play (bit-perfect off must work on a device that refuses it)
    a.extend(["--ytdl-format=bestaudio", "--idle=yes", "--no-terminal", "--keep-open=no"].map(String::from));
    a.push(format!("--input-ipc-server={pipe}"));
    a.push(format!("--af={}", pitch_af(1.0)));
    a.push(format!("--script-opts=ytdl_hook-ytdl_path={}", ytdlp.display()));
    a
}

/// Duplex byte stream to mpv (named pipe in production, `tokio::io::duplex` in tests).
pub trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}
/// The mpv child process.
pub trait Proc: Send {
    fn exited(&mut self) -> bool;
    fn kill(&mut self);
}
impl Proc for tokio::process::Child {
    fn exited(&mut self) -> bool { !matches!(self.try_wait(), Ok(None)) }
    fn kill(&mut self) { let _ = self.start_kill(); }
}
type Conn = BufReader<Box<dyn Io>>;
type Spawn = Box<dyn Fn() -> Result<Box<dyn Proc>, String> + Send + Sync>;
type Connect = Box<dyn Fn() -> Pin<Box<dyn Future<Output = Result<Box<dyn Io>, String>> + Send>> + Send + Sync>;
pub type Playable = Box<dyn Fn(&str) -> Option<std::path::PathBuf> + Send + Sync>;

enum Rt { Timeout(String), Io(String) }

#[derive(Default)]
struct Inner { proc: Option<Box<dyn Proc>>, conn: Option<Conn>, next_id: u64 }
#[derive(Default)]
struct Meta { current: Option<String>, ended: Option<String> }

pub struct MpvManager {
    inner: Mutex<Inner>,
    meta: StdMutex<Meta>,
    spawn: Spawn,
    connect: Connect,
    timeout: Duration,
    mpv_found: bool,
    ytdlp_found: bool,
    /// A test audio output has no exclusive mode to switch.
    test_ao: bool,
    /// Asks vocals.rs for the instrumental of a video id; None unless it is live or ready.
    pub instrumentals: Option<Playable>,
}

impl MpvManager {
    /// Real mpv with a unique pipe per launch (a fixed name collides with a stale mpv: "already in use").
    #[cfg(windows)]
    pub fn new(mpv: std::path::PathBuf, ytdlp: std::path::PathBuf, test_ao: Option<String>) -> Self {
        use std::process::Stdio;
        use tokio::net::windows::named_pipe::ClientOptions;
        let pipe = format!(r"\\.\pipe\kc-mpv-{}", std::process::id());
        let args = mpv_args(&mpv, &ytdlp, &pipe, test_ao.as_deref());
        let spawn: Spawn = Box::new(move || {
            tokio::process::Command::new(&args[0]).args(&args[1..])
                .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
                .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
                .kill_on_drop(true)
                .spawn()
                .map(|c| Box::new(c) as Box<dyn Proc>)
                .map_err(|e| format!("mpv not available: cannot start {}: {e}", args[0]))
        });
        let connect: Connect = Box::new(move || {
            let pipe = pipe.clone();
            Box::pin(async move {
                let deadline = tokio::time::Instant::now() + Duration::from_secs(3); // mpv needs a moment to create it
                loop {
                    match ClientOptions::new().open(&pipe) {
                        Ok(c) => return Ok(Box::new(c) as Box<dyn Io>),
                        Err(e) if tokio::time::Instant::now() > deadline => return Err(e.to_string()),
                        Err(_) => sleep(Duration::from_millis(100)).await,
                    }
                }
            })
        });
        let mut m = Self::with_backends(spawn, connect);
        (m.mpv_found, m.ytdlp_found, m.test_ao) = (mpv.exists(), ytdlp.exists(), test_ao.as_deref().is_some_and(|s| !s.is_empty()));
        m
    }

    pub fn with_backends(spawn: Spawn, connect: Connect) -> Self {
        Self { inner: Default::default(), meta: Default::default(), spawn, connect, timeout: CMD_TIMEOUT,
               mpv_found: true, ytdlp_found: true, test_ao: false, instrumentals: None }
    }

    async fn spawn_into(&self, g: &mut Inner) -> Result<(), String> {
        let mut proc = (self.spawn)()?;
        match (self.connect)().await {
            Ok(io) => { g.proc = Some(proc); g.conn = Some(BufReader::new(io)); }
            Err(e) => { proc.kill(); return Err(format!("mpv IPC pipe unavailable: {e}")); }
        }
        self.meta.lock().unwrap().current = None;
        Ok(())
    }

    /// Drop the process and pipe. Graceful: ask mpv to quit and wait up to 2 s before killing.
    async fn teardown(g: &mut Inner, graceful: bool) {
        let (proc, conn) = (g.proc.take(), g.conn.take());
        if let (true, Some(mut c)) = (graceful, conn) {
            g.next_id += 1;
            let _ = timeout(Duration::from_millis(500), c.write_all(encode(&[json!("quit")], g.next_id).as_bytes())).await;
        }
        if let Some(mut p) = proc {
            for _ in 0..if graceful { 40 } else { 0 } {
                if p.exited() { return; }
                sleep(Duration::from_millis(50)).await;
            }
            p.kill();
        }
    }

    fn record_event(&self, ev: &Value) {
        if ev["event"] == "end-file" && ev["reason"] == "eof" {
            let mut m = self.meta.lock().unwrap();
            m.ended = m.current.clone();
        }
    }

    async fn roundtrip(&self, g: &mut Inner, cmd: &[Value]) -> Result<Value, Rt> {
        g.next_id += 1;
        let rid = g.next_id;
        let conn = g.conn.as_mut().ok_or_else(|| Rt::Io("no connection".into()))?;
        let res = timeout(self.timeout, async {
            conn.write_all(encode(cmd, rid).as_bytes()).await.map_err(|e| e.to_string())?;
            conn.flush().await.map_err(|e| e.to_string())?;
            let mut line = String::new();
            loop {
                line.clear();
                if conn.read_line(&mut line).await.map_err(|e| e.to_string())? == 0 {
                    return Err("mpv closed the pipe".to_string());
                }
                let msg: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
                if msg.get("event").is_some() { self.record_event(&msg); }
                else if msg["request_id"] == rid { return Ok(msg); }
            }
        }).await;
        match res {
            Ok(r) => r.map_err(Rt::Io),
            Err(_) => { // hung: kill it; the next command respawns
                Self::teardown(g, false).await;
                Err(Rt::Timeout(format!("mpv did not answer {} within {:?}", cmd[0], self.timeout)))
            }
        }
    }

    /// Send one command; returns mpv's whole reply (`{"error": "success", "data": ..}`).
    pub async fn command(&self, cmd: Vec<Value>) -> Result<Value, String> {
        let mut g = self.inner.lock().await;
        if g.conn.is_none() || g.proc.as_mut().map_or(true, |p| p.exited()) {
            Self::teardown(&mut g, false).await;
            self.spawn_into(&mut g).await?;
        }
        match self.roundtrip(&mut g, &cmd).await {
            Ok(v) => Ok(v),
            Err(Rt::Timeout(e)) => Err(e),
            Err(Rt::Io(_)) => { // respawn once
                Self::teardown(&mut g, false).await;
                self.spawn_into(&mut g).await?;
                match self.roundtrip(&mut g, &cmd).await {
                    Ok(v) => Ok(v),
                    Err(Rt::Timeout(e)) => Err(e),
                    Err(Rt::Io(e)) => Err(format!("mpv IPC failed after respawn: {e}")),
                }
            }
        }
    }

    async fn get(&self, prop: &str) -> Result<Value, String> {
        let r = self.command(vec![json!("get_property"), json!(prop)]).await?;
        Ok(if r["error"] == "success" { r["data"].clone() } else { Value::Null })
    }

    /// True once per finished track (and only if it is still the current one).
    pub fn take_ended(&self) -> bool {
        let mut m = self.meta.lock().unwrap();
        let ended = m.ended.take();
        ended.is_some() && ended == m.current
    }

    pub async fn shutdown(&self) {
        Self::teardown(&mut *self.inner.lock().await, true).await;
    }
}

fn encode(cmd: &[Value], rid: u64) -> String {
    format!("{}\n", json!({ "command": cmd, "request_id": rid }))
}

// ---- route handlers (HTTP-free) ----

fn ok(reply: Value) -> Result<(), String> {
    if reply["error"] == "success" { Ok(()) } else { Err(format!("mpv: {}", reply["error"].as_str().unwrap_or("unknown error"))) }
}

fn num(b: &Value, key: &str, default: Option<f64>, max: f64) -> Result<f64, String> {
    match b.get(key) {
        None | Some(Value::Null) if default.is_some() => Ok(default.unwrap()),
        Some(Value::Number(n)) => match n.as_f64() {
            Some(v) if v.is_finite() && (0.0..=max).contains(&v) => Ok(v),
            _ => Err(format!("{key} out of range")),
        },
        _ => Err(format!("{key} must be a number")),
    }
}

fn flag(b: &Value, key: &str, default: Option<bool>) -> Result<bool, String> {
    match b.get(key) {
        Some(Value::Bool(v)) => Ok(*v),
        None | Some(Value::Null) if default.is_some() => Ok(default.unwrap()),
        _ => Err(format!("{key} must be a boolean")),
    }
}

fn setp(name: &str, v: Value) -> Vec<Value> { vec![json!("set_property"), json!(name), v] }

async fn set_volume(m: &MpvManager, volume: f64, muted: bool) -> Result<(), String> {
    ok(m.command(setp("volume", json!(volume))).await?)?;
    ok(m.command(setp("mute", json!(muted))).await?)
}

pub async fn handle(m: &MpvManager, path: &str, body: Value) -> Result<Value, String> {
    let done = || Ok(json!({ "ok": true }));
    match path {
        "/health" => Ok(json!({ "ok": true, "version": VERSION, "mpv": m.mpv_found, "ytdlp": m.ytdlp_found, "exclusive": true,
                                 "vocals": m.instrumentals.is_some(), "exclusiveToggle": true, "video": true })),
        "/volume" => {
            let (v, mute) = (num(&body, "volume", None, 100.0)?, flag(&body, "muted", None)?);
            set_volume(m, v, mute).await?;
            done()
        }
        "/play" => {
            let id = body["videoId"].as_str().ok_or("videoId must be a string")?;
            let (start, paused) = (num(&body, "start", Some(0.0), f64::MAX)?, flag(&body, "paused", Some(false))?);
            let (vol, muted) = (num(&body, "volume", Some(100.0), 100.0)?, flag(&body, "muted", Some(false))?);
            let exclusive = flag(&body, "exclusive", Some(true))?; // missing = bit-perfect, as before the toggle
            let url = youtube_url(id)?; // built here, never taken from the client
            // the id is validated above, so the closure only ever gets a safe id
            let file = m.instrumentals.as_ref().filter(|_| body["instrumental"] == true).and_then(|playable| playable(id));
            if let Some(f) = &file { // "recently played" for the cache limit
                let _ = std::fs::File::options().write(true).open(f).and_then(|f| f.set_modified(std::time::SystemTime::now()));
            }
            let source = file.as_ref().map_or(url, |f| f.display().to_string());
            // every song starts at the original key
            ok(m.command(setp("af", json!(pitch_af(1.0)))).await?)?;
            if !m.test_ao { ok(m.command(setp("audio-exclusive", json!(exclusive))).await?)?; }
            // start via the property: loadfile's option arg moved in mpv 0.38
            ok(m.command(setp("start", json!(format!("+{start:?}")))).await?)?;
            // sent every song so a respawned mpv never plays at full volume over the user's setting
            set_volume(m, vol, muted).await?;
            ok(m.command(vec![json!("loadfile"), json!(source), json!("replace")]).await?)?;
            {
                let mut meta = m.meta.lock().unwrap();
                (meta.current, meta.ended) = (Some(id.to_string()), None);
            }
            m.command(setp("pause", json!(paused))).await?;
            Ok(json!({ "ok": true, "instrumental": file.is_some() }))
        }
        "/pause" => {
            ok(m.command(setp("pause", json!(flag(&body, "paused", None)?))).await?)?;
            done()
        }
        "/seek" => {
            let t = num(&body, "time", None, f64::MAX)?;
            let t = match m.get("duration").await?.as_f64() { Some(d) if d != 0.0 => t.min(d), _ => t };
            ok(m.command(vec![json!("seek"), json!(t), json!("absolute+exact")]).await?)?;
            done()
        }
        "/pitch" => {
            let s = body["semitones"].as_i64().ok_or("semitones must be an integer")?;
            let scale = pitch_scale(s)?;
            // set_property af also works while idle/loading, where af-command fails
            ok(m.command(setp("af", json!(pitch_af(scale)))).await?)?;
            Ok(json!({ "ok": true, "semitones": s }))
        }
        "/stop" => {
            m.command(vec![json!("stop")]).await?;
            m.meta.lock().unwrap().current = None;
            done()
        }
        "/status" => {
            let truthy = |v: &Value| !matches!(v, Value::Null | Value::Bool(false)) && v.as_f64() != Some(0.0);
            let (time_pos, duration) = (m.get("time-pos").await?, m.get("duration").await?); // null while idle
            let (paused, idle) = (m.get("pause").await?, m.get("idle-active").await?);
            let ended = m.take_ended();
            let video_id = m.meta.lock().unwrap().current.clone();
            Ok(json!({ "videoId": video_id, "timePos": time_pos, "duration": duration,
                       "paused": truthy(&paused), "idle": truthy(&idle), "ended": ended }))
        }
        _ => Err(format!("unknown path: {path}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashMap, VecDeque};
    use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
    use std::sync::Arc;
    use tokio::io::{duplex, split, DuplexStream};

    const VID: &str = "dQw4w9WgXcQ";
    type Flags = (Arc<AtomicBool>, Arc<AtomicBool>); // (exited, killed)

    struct FakeProc(Flags);
    impl Proc for FakeProc {
        fn exited(&mut self) -> bool { self.0 .0.load(SeqCst) }
        fn kill(&mut self) { self.0 .1.store(true, SeqCst); self.0 .0.store(true, SeqCst); }
    }

    #[derive(Clone, Copy)]
    enum Mode { Normal, Break, Hang }

    /// Fake mpv on the far end of a duplex: logs commands, answers get_property from `props`.
    struct H {
        m: MpvManager,
        log: Arc<StdMutex<Vec<Value>>>,
        props: Arc<StdMutex<HashMap<String, Value>>>,
        events: Arc<StdMutex<Vec<Value>>>,
        procs: Arc<StdMutex<Vec<Flags>>>,
        modes: Arc<StdMutex<VecDeque<Mode>>>,
    }

    async fn serve(s: DuplexStream, h: (Arc<StdMutex<Vec<Value>>>, Arc<StdMutex<HashMap<String, Value>>>, Arc<StdMutex<Vec<Value>>>), exit: Arc<AtomicBool>, hang: bool) {
        let (log, props, events) = h;
        let (r, mut w) = split(s);
        let (mut r, mut l) = (BufReader::new(r), String::new());
        loop {
            l.clear();
            if r.read_line(&mut l).await.unwrap_or(0) == 0 { break; }
            if hang { continue; }
            let req: Value = serde_json::from_str(&l).unwrap();
            let cmd = req["command"].as_array().unwrap().clone();
            log.lock().unwrap().push(Value::Array(cmd.clone()));
            let evs: Vec<Value> = events.lock().unwrap().drain(..).collect();
            for ev in evs { w.write_all(format!("{ev}\n").as_bytes()).await.unwrap(); }
            let mut reply = match cmd[0].as_str() {
                Some("get_property") => match props.lock().unwrap().get(cmd[1].as_str().unwrap()) {
                    Some(v) => json!({ "error": "success", "data": v }),
                    None => json!({ "error": "property unavailable" }),
                },
                Some("quit") => { exit.store(true, SeqCst); break; }
                _ => json!({ "error": "success" }),
            };
            reply["request_id"] = req["request_id"].clone();
            w.write_all(format!("{reply}\n").as_bytes()).await.unwrap();
        }
    }

    fn harness(modes: &[Mode]) -> H {
        let (log, props, events) = (Arc::new(StdMutex::new(vec![])), Arc::new(StdMutex::new(HashMap::new())), Arc::new(StdMutex::new(vec![])));
        let procs: Arc<StdMutex<Vec<Flags>>> = Default::default();
        let modes: Arc<StdMutex<VecDeque<Mode>>> = Arc::new(StdMutex::new(modes.iter().copied().collect()));
        let p = procs.clone();
        let spawn: Spawn = Box::new(move || {
            let f: Flags = Default::default();
            p.lock().unwrap().push(f.clone());
            Ok(Box::new(FakeProc(f)))
        });
        let (p, md, lg, pr, ev) = (procs.clone(), modes.clone(), log.clone(), props.clone(), events.clone());
        let connect: Connect = Box::new(move || {
            let mode = md.lock().unwrap().pop_front().unwrap_or(Mode::Normal);
            let exit = p.lock().unwrap().last().unwrap().0.clone();
            let (client, server) = duplex(65536);
            match mode {
                Mode::Break => drop(server),
                _ => { tokio::spawn(serve(server, (lg.clone(), pr.clone(), ev.clone()), exit, matches!(mode, Mode::Hang))); }
            }
            Box::pin(async move { Ok(Box::new(client) as Box<dyn Io>) })
        });
        H { m: MpvManager::with_backends(spawn, connect), log, props, events, procs, modes }
    }

    impl H {
        fn cmds(&self) -> Vec<Value> { self.log.lock().unwrap().clone() }
        fn prop(&self, k: &str, v: Value) { self.props.lock().unwrap().insert(k.into(), v); }
        async fn post(&self, path: &str, body: Value) -> Result<Value, String> { handle(&self.m, path, body).await }
        fn flag(&self, i: usize, killed: bool) -> bool { let p = self.procs.lock().unwrap(); if killed { p[i].1.load(SeqCst) } else { p[i].0.load(SeqCst) } }
        fn spawned(&self) -> usize { self.procs.lock().unwrap().len() }
    }

    #[test]
    fn video_id_validation() {
        assert!(valid_video_id(VID) && valid_video_id("a_-B1234567"));
        for bad in ["", "short", "dQw4w9WgXcQ&x=1", "../../etc", "aaaaaaaaaaaa", "ééééé"] {
            assert!(!valid_video_id(bad), "{bad}");
        }
    }

    #[test]
    fn pitch_bounds() {
        assert_eq!(pitch_scale(0).unwrap(), 1.0);
        assert_eq!(pitch_scale(6).unwrap(), 2f64.powf(0.5));
        assert!(pitch_scale(-7).is_err() && pitch_scale(7).is_err());
    }

    #[test]
    fn args_content_and_test_ao() {
        let a = mpv_args(Path::new(r"C:\x\mpv.exe"), Path::new(r"C:\x\yt-dlp.exe"), r"\\.\pipe\kc-mpv-1", None);
        assert_eq!(a[0], r"C:\x\mpv.exe");
        assert!(!a.iter().any(|x| x.starts_with("--audio-exclusive")), "set per song by /play");
        for want in ["--no-video", "--ao=wasapi", "--ytdl-format=bestaudio", "--idle=yes",
                     r"--input-ipc-server=\\.\pipe\kc-mpv-1", "--af=@pitch:rubberband=pitch-scale=1.0",
                     r"--script-opts=ytdl_hook-ytdl_path=C:\x\yt-dlp.exe"] {
            assert!(a.iter().any(|x| x == want), "{want}");
        }
        let n = mpv_args(Path::new("mpv"), Path::new("y"), "p", Some("null"));
        assert!(n.contains(&"--ao=null".into()) && !n.contains(&"--ao=wasapi".into()));
        assert!(mpv_args(Path::new("mpv"), Path::new("y"), "p", Some("")).contains(&"--ao=wasapi".into()));
    }

    #[tokio::test]
    async fn play_command_order() {
        let h = harness(&[]);
        assert_eq!(h.post("/play", json!({ "videoId": VID, "start": 12.5, "paused": true })).await.unwrap(), json!({ "ok": true, "instrumental": false }));
        assert_eq!(h.cmds(), vec![
            json!(["set_property", "af", "@pitch:rubberband=pitch-scale=1.0"]),
            json!(["set_property", "audio-exclusive", true]),
            json!(["set_property", "start", "+12.5"]),
            json!(["set_property", "volume", 100.0]),
            json!(["set_property", "mute", false]),
            json!(["loadfile", format!("https://www.youtube.com/watch?v={VID}"), "replace"]),
            json!(["set_property", "pause", true]),
        ]);
        h.post("/play", json!({ "videoId": VID, "volume": 30, "muted": true })).await.unwrap();
        assert!(h.cmds().contains(&json!(["set_property", "volume", 30.0])));
    }

    #[tokio::test]
    async fn exclusive_false_is_set_before_loadfile_and_skipped_for_a_test_output() {
        let mut h = harness(&[]);
        h.post("/play", json!({ "videoId": VID, "exclusive": false })).await.unwrap();
        let c = h.cmds();
        let (set, load) = (c.iter().position(|x| *x == json!(["set_property", "audio-exclusive", false])), c.iter().position(|x| x[0] == "loadfile"));
        assert!(set.unwrap() < load.unwrap());
        h.m.test_ao = true;
        let n = h.cmds().len();
        h.post("/play", json!({ "videoId": VID })).await.unwrap();
        assert!(!h.cmds()[n..].iter().any(|x| x[1] == "audio-exclusive"));
    }

    #[tokio::test]
    async fn plays_the_instrumental_only_when_asked_and_present() {
        let mut h = harness(&[]);
        let dir = std::env::temp_dir().join(format!("kc-inst-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let answer: Arc<StdMutex<Option<std::path::PathBuf>>> = Arc::new(StdMutex::new(None)); // what vocals.rs would answer
        let shared = answer.clone();
        h.m.instrumentals = Some(Box::new(move |_| shared.lock().unwrap().clone()));
        let url = json!(format!("https://www.youtube.com/watch?v={VID}"));
        let source = |h: &H| h.cmds().iter().rev().find(|c| c[0] == "loadfile").unwrap()[1].clone();

        let r = h.post("/play", json!({ "videoId": VID, "instrumental": true })).await.unwrap();
        assert!(r["instrumental"] == false && source(&h) == url); // not made yet

        let file = dir.join(format!("{VID}.wav"));
        std::fs::write(&file, b"x").unwrap();
        *answer.lock().unwrap() = Some(file.clone());
        let r = h.post("/play", json!({ "videoId": VID, "instrumental": true })).await.unwrap();
        assert!(r["instrumental"] == true && source(&h) == json!(file.display().to_string()));
        h.post("/play", json!({ "videoId": VID })).await.unwrap();
        assert_eq!(source(&h), url);
        assert_eq!(h.post("/status", Value::Null).await.unwrap()["videoId"], VID);
    }

    #[tokio::test]
    async fn invalid_bodies_are_rejected_without_commands() {
        let h = harness(&[]);
        for (path, body) in [
            ("/play", json!({})), ("/play", json!({ "videoId": "short" })), ("/play", json!({ "videoId": "../../etc" })),
            ("/play", json!({ "videoId": VID, "start": -1 })), ("/play", json!({ "videoId": VID, "paused": "yes" })),
            ("/play", json!({ "videoId": VID, "volume": 101 })), ("/play", json!({ "videoId": VID, "muted": 1 })),
            ("/play", json!({ "videoId": VID, "exclusive": "no" })), ("/play", json!({ "videoId": VID, "exclusive": 0 })),
            ("/volume", json!({ "volume": 101, "muted": false })), ("/volume", json!({ "volume": 5 })),
            ("/pause", json!({})), ("/pause", json!({ "paused": 1 })), ("/seek", json!({ "time": -1 })), ("/seek", json!({ "time": "3" })),
            ("/pitch", json!({ "semitones": 7 })), ("/pitch", json!({ "semitones": 1.5 })), ("/pitch", json!({ "semitones": true })),
        ] {
            assert!(h.post(path, body.clone()).await.is_err(), "{path} {body}");
        }
        assert!(h.cmds().is_empty());
        assert!(h.post("/nope", json!({})).await.unwrap_err().contains("unknown path"));
        assert!(BRIDGE_PATHS.iter().all(|p| *p != "/nope"));
    }

    #[tokio::test]
    async fn pause_seek_stop_volume_pitch() {
        let h = harness(&[]);
        h.post("/pause", json!({ "paused": true })).await.unwrap();
        assert_eq!(h.cmds().last().unwrap(), &json!(["set_property", "pause", true]));
        h.post("/seek", json!({ "time": 30 })).await.unwrap();
        assert_eq!(h.cmds().last().unwrap(), &json!(["seek", 30.0, "absolute+exact"]));
        h.prop("duration", json!(100.0));
        h.post("/seek", json!({ "time": 500 })).await.unwrap();
        assert_eq!(h.cmds().last().unwrap(), &json!(["seek", 100.0, "absolute+exact"]));
        h.post("/volume", json!({ "volume": 40, "muted": true })).await.unwrap();
        assert_eq!(&h.cmds()[h.cmds().len() - 2..], [json!(["set_property", "volume", 40.0]), json!(["set_property", "mute", true])]);
        let r = h.post("/pitch", json!({ "semitones": -3 })).await.unwrap();
        assert_eq!(r, json!({ "ok": true, "semitones": -3 }));
        assert_eq!(h.cmds().last().unwrap(), &json!(["set_property", "af", format!("@pitch:rubberband=pitch-scale={:?}", 2f64.powf(-0.25))]));
        h.post("/stop", json!(null)).await.unwrap();
        assert_eq!(h.cmds().last().unwrap(), &json!(["stop"]));
    }

    #[tokio::test]
    async fn status_idle_is_null_and_health() {
        let h = harness(&[]);
        let s = h.post("/status", Value::Null).await.unwrap();
        assert_eq!(s, json!({ "videoId": null, "timePos": null, "duration": null, "paused": false, "idle": false, "ended": false }));
        h.prop("idle-active", json!(true));
        h.prop("pause", json!(true));
        let s = h.post("/status", Value::Null).await.unwrap();
        assert!(s["idle"] == true && s["paused"] == true && s["timePos"].is_null());
        assert_eq!(h.post("/health", Value::Null).await.unwrap(), json!({ "ok": true, "version": VERSION, "mpv": true, "ytdlp": true, "exclusive": true, "vocals": false, "exclusiveToggle": true, "video": true }));
    }

    #[tokio::test]
    async fn ended_fires_once_and_ignores_stale() {
        let h = harness(&[]);
        h.post("/play", json!({ "videoId": VID })).await.unwrap();
        h.events.lock().unwrap().push(json!({ "event": "end-file", "reason": "stop" }));
        assert_eq!(h.post("/status", Value::Null).await.unwrap()["ended"], false);
        h.events.lock().unwrap().push(json!({ "event": "end-file", "reason": "eof" }));
        let s = h.post("/status", Value::Null).await.unwrap();
        assert!(s["ended"] == true && s["videoId"] == VID);
        assert_eq!(h.post("/status", Value::Null).await.unwrap()["ended"], false);
        // eof for a track that is no longer current is not reported
        h.events.lock().unwrap().push(json!({ "event": "end-file", "reason": "eof" }));
        h.m.command(vec![json!("get_property"), json!("pause")]).await.unwrap();
        h.post("/stop", Value::Null).await.unwrap();
        assert!(!h.m.take_ended());
    }

    #[tokio::test]
    async fn respawns_once_on_broken_pipe() {
        let h = harness(&[Mode::Break, Mode::Normal]);
        assert_eq!(h.m.command(vec![json!("stop")]).await.unwrap()["error"], "success");
        assert_eq!(h.spawned(), 2);
        assert!(h.flag(0, true));
    }

    #[tokio::test]
    async fn second_failure_is_an_error() {
        let h = harness(&[Mode::Break, Mode::Break]);
        assert!(h.m.command(vec![json!("stop")]).await.unwrap_err().contains("after respawn"));
    }

    #[tokio::test]
    async fn dead_process_respawns() {
        let h = harness(&[]);
        h.m.command(vec![json!("stop")]).await.unwrap();
        h.procs.lock().unwrap()[0].0.store(true, SeqCst);
        h.m.command(vec![json!("stop")]).await.unwrap();
        assert_eq!(h.spawned(), 2);
    }

    #[tokio::test]
    async fn hung_mpv_times_out_is_killed_and_respawns() {
        let mut h = harness(&[Mode::Hang]);
        h.m.timeout = Duration::from_millis(50);
        let e = h.m.command(vec![json!("get_property"), json!("time-pos")]).await.unwrap_err();
        assert!(e.contains("did not answer"), "{e}");
        assert!(h.flag(0, true));
        assert_eq!(h.m.command(vec![json!("stop")]).await.unwrap()["error"], "success");
        assert_eq!(h.spawned(), 2);
        assert!(h.modes.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn shutdown_is_graceful_and_idempotent() {
        let h = harness(&[]);
        h.m.command(vec![json!("stop")]).await.unwrap();
        h.m.shutdown().await;
        h.m.shutdown().await;
        assert_eq!(h.cmds().last().unwrap(), &json!(["quit"]));
        assert!(h.flag(0, false) && !h.flag(0, true)); // exited on its own, not killed
    }

    #[cfg(windows)]
    async fn wait_for(m: &MpvManager, pred: fn(&Value) -> bool, secs: u64) -> Value {
        for _ in 0..secs * 4 {
            let s = handle(m, "/status", Value::Null).await.unwrap();
            if pred(&s) { return s; }
            sleep(Duration::from_millis(250)).await;
        }
        panic!("condition not met within {secs}s: {}", handle(m, "/status", Value::Null).await.unwrap());
    }

    /// Real mpv + yt-dlp + network, silent output. Run with: cargo test real_mpv -- --ignored
    /// Binaries come from KC_MPV / KC_YTDLP, else PATH.
    #[cfg(windows)]
    #[tokio::test]
    #[ignore]
    async fn real_mpv_end_to_end() {
        let bin = |var: &str, name: &str| std::env::var(var).map(Into::into).unwrap_or_else(|_| std::path::PathBuf::from(name));
        let m = MpvManager::new(bin("KC_MPV", "mpv.exe"), bin("KC_YTDLP", "yt-dlp.exe"), Some("null".into()));
        handle(&m, "/play", json!({ "videoId": VID, "start": 30, "volume": 40 })).await.unwrap();
        let s = wait_for(&m, |s| s["timePos"].as_f64().is_some(), 45).await;
        assert_eq!(s["videoId"], VID);
        assert!(s["timePos"].as_f64().unwrap() >= 29.0, "start ignored: {s}");
        assert!(s["duration"].as_f64().unwrap() > 200.0);

        handle(&m, "/pitch", json!({ "semitones": 2 })).await.unwrap();
        handle(&m, "/volume", json!({ "volume": 20, "muted": true })).await.unwrap();
        handle(&m, "/seek", json!({ "time": 100 })).await.unwrap();
        let s = handle(&m, "/status", Value::Null).await.unwrap();
        assert!((s["timePos"].as_f64().unwrap() - 100.0).abs() < 3.0, "seek: {s}");

        handle(&m, "/pause", json!({ "paused": true })).await.unwrap();
        assert_eq!(handle(&m, "/status", Value::Null).await.unwrap()["paused"], true);

        handle(&m, "/stop", Value::Null).await.unwrap();
        let s = wait_for(&m, |s| s["idle"] == true && s["timePos"].is_null(), 10).await;
        assert!(s["timePos"].is_null() && s["videoId"].is_null());
        m.shutdown().await;
    }
}
