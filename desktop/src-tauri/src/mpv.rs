//! mpv control over its JSON IPC (ported from the retired Python bridge).
//! `handle()` replaces the HTTP routes: same paths, same JSON shapes, `Err(String)` where HTTP errored.
use crate::sound::{self, fit, Sound, Speakers};
use crate::video::Clips;
use serde_json::{json, Value};
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::Mutex;
use tokio::time::{sleep, timeout, Instant};

pub const VERSION: &str = "0.1.0";
pub const BRIDGE_PATHS: [&str; 15] =
    ["/health", "/vocals", "/video", "/youtube", "/play", "/pause", "/seek", "/pitch", "/volume", "/stop", "/status", "/log", "/speakertest", "/discord", "/update"];
const CMD_TIMEOUT: Duration = Duration::from_secs(3);
/// A device that refuses spdif leaves mpv with decoded sound, no output, and neither idle nor ended.
const REFUSED_AFTER: Duration = Duration::from_secs(2);
const DOLBY_REFUSED: &str = "Dolby Digital refused by the audio device"; // no full stop: the site has its own words

pub fn valid_video_id(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn youtube_url(id: &str) -> Result<String, String> {
    if valid_video_id(id) { Ok(format!("https://www.youtube.com/watch?v={id}")) } else { Err("invalid YouTube video id".into()) }
}

fn valid_key(semitones: i64) -> Result<i64, String> {
    if (-6..=6).contains(&semitones) { Ok(semitones) } else { Err("semitones must be an integer from -6 to 6".into()) }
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
    a.push(format!("--script-opts=ytdl_hook-ytdl_path={}", ytdlp.display()));
    // a stream address we looked up ourselves must never send the hook to look again (a Lua pattern)
    a.push("--script-opts-append=ytdl_hook-exclude=^[%w.-]*googlevideo%.com/".into());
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
struct Meta {
    current: Option<String>,
    ended: Option<String>,
    /// Counts /play and /stop: a /play still looking for its address gives way to a newer one.
    wanted: u64,
    /// That /play: where to start and whether paused, which /seek and /pause may still change.
    pending: Option<(f64, bool)>,
    /// mpv plays an address from `clips`, and it would not open.
    direct: bool,
    broken: Option<String>,
    /// The sound of the latest /play; `channels` is what the device answered.
    sound: Sound,
    /// The latest /play, so a speaker test can bring it back.
    song: Option<Song>,
    test: Option<Test>,
}

#[derive(Clone)]
struct Song { id: String, instrumental: bool, start: f64, paused: bool }
/// A running speaker test; `names` is empty until its signal is loaded.
#[derive(Default)]
struct Test { names: &'static [&'static str], dolby: bool }

pub struct MpvManager {
    inner: Mutex<Inner>,
    meta: StdMutex<Meta>,
    spawn: Spawn,
    connect: Connect,
    timeout: Duration,
    refused_after: Duration,
    mpv_found: bool,
    ytdlp_found: bool,
    /// A test audio output has no exclusive mode to switch.
    test_ao: bool,
    /// Asks vocals.rs for the instrumental of a video id; None unless it is live or ready.
    pub instrumentals: Option<Playable>,
    /// The shared lookup; None leaves finding the sound to mpv's yt-dlp hook.
    pub clips: Option<Arc<Clips>>,
    /// Held from deciding that a /play or /stop is still the newest until mpv has its commands.
    load: Mutex<()>,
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
        Self { inner: Default::default(), meta: Default::default(), spawn, connect, timeout: CMD_TIMEOUT, refused_after: REFUSED_AFTER,
               mpv_found: true, ytdlp_found: true, test_ao: false, instrumentals: None,
               clips: None, load: Default::default() }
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
        // not "audio output initialization failed": the address is fine then
        if ev["event"] == "end-file" && ev["file_error"] == "loading failed" {
            let mut m = self.meta.lock().unwrap();
            if m.direct { m.broken = m.current.clone(); }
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

    /// Drops the address mpv could not open, so the next /play looks it up again.
    fn forget_broken(&self) {
        let broken = self.meta.lock().unwrap().broken.take();
        if let (Some(id), Some(clips)) = (broken, &self.clips) { clips.forget(&id); }
    }

    fn superseded(&self, wanted: u64) -> bool { self.meta.lock().unwrap().wanted != wanted }

    fn sound(&self) -> Sound { self.meta.lock().unwrap().sound }

    async fn set(&self, name: &str, v: Value) -> Result<(), String> { ok(self.command(setp(name, v)).await?) }

    async fn apply_sound(&self) -> Result<(), String> {
        let s = self.sound();
        self.set("af", json!(s.af())).await?;
        self.set("volume-gain", json!(s.gain_db())).await
    }

    /// The channel count of the open audio output, None until there is one.
    async fn output_channels(&self) -> Result<Option<u64>, String> {
        Ok(self.get("audio-out-params/channel-count").await?.as_u64())
    }

    /// Asked while there is no output yet: has the sound been decoded for so long that none is coming?
    /// A slow stream has nothing decoded, so it does not count.
    async fn refused(&self, since: &mut Option<Instant>) -> Result<bool, String> {
        if self.get("audio-params").await?.is_null() { return Ok(false); }
        Ok(since.get_or_insert_with(Instant::now).elapsed() >= self.refused_after)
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
    m.set("volume", json!(volume)).await?;
    m.set("mute", json!(muted)).await
}

/// `speakers` and `dolby` of a body. Older sites send neither.
fn output(b: &Value) -> Result<(Speakers, bool), String> {
    let speakers = match b.get("speakers") {
        None => Speakers::Stereo,
        Some(v) => v.as_str().and_then(Speakers::parse).ok_or("speakers must be stereo, fill or surround")?,
    };
    let dolby = match b.get("dolby") {
        None => false,
        Some(v) => v.as_bool().ok_or("dolby must be a boolean")?,
    };
    Ok((speakers, dolby))
}

/// /play, and the return of a song after a speaker test (`after`: that test's number, so that it
/// gives way to anything newer).
async fn play(m: &MpvManager, song: Song, sound: Sound, after: Option<u64>) -> Result<Value, String> {
    let replaced = || Ok(json!({ "ok": true, "instrumental": false }));
    let id = song.id.as_str();
    let url = youtube_url(id)?; // built here, never taken from the client
    // the id is validated above, so the closure only ever gets a safe id
    let file = m.instrumentals.as_ref().filter(|_| song.instrumental).and_then(|playable| playable(id));
    if let Some(f) = &file { // "recently played" for the cache limit
        let _ = std::fs::File::options().write(true).open(f).and_then(|f| f.set_modified(std::time::SystemTime::now()));
    }
    let (wanted, ask_again) = {
        let mut meta = m.meta.lock().unwrap();
        if after.is_some_and(|w| w != meta.wanted) { return replaced(); }
        meta.wanted += 1;
        // until a restored song is loaded, /status must not read the test signal
        meta.pending = after.map(|_| (song.start, song.paused));
        meta.test = None;
        let old = meta.sound;
        let same = (old.speakers, old.dolby, old.exclusive) == (sound.speakers, sound.dolby, sound.exclusive);
        meta.sound = Sound { lift: file.as_deref().map(crate::vocals::lift_db), channels: old.channels, ..sound };
        meta.song = Some(song.clone());
        (meta.wanted, !same && after.is_none())
    };
    if let Some(c) = &m.clips { c.playing(Some(id)); }
    m.forget_broken();
    let mut turn = m.load.lock().await;
    if m.superseded(wanted) { return replaced(); }
    // cleared under the lock: a /status in between could have stored the previous song's count
    if ask_again { m.meta.lock().unwrap().sound.channels = None; }
    let mut opened = file.is_none() && m.clips.is_some();
    let mut source = match (&file, &m.clips) {
        (Some(f), _) => Some(f.display().to_string()),
        (None, Some(c)) => c.cached_audio(id),
        (None, None) => Some(url.clone()),
    };
    m.apply_sound().await?;
    if !m.test_ao { m.set("audio-exclusive", json!(sound.exclusive || sound.dolby)).await?; }
    m.set("audio-channels", json!(sound.audio_channels())).await?;
    let (mut start, mut paused, mut waited) = (song.start, song.paused, false);
    if after.is_some() {
        (start, paused) = m.meta.lock().unwrap().pending.take().unwrap_or((start, paused));
    }
    if let (None, Some(clips)) = (&source, &m.clips) {
        // silence, and /status reports this song as loading while its address is looked up
        set_volume(m, sound.volume, sound.muted).await?;
        m.command(vec![json!("stop")]).await?;
        {
            let mut meta = m.meta.lock().unwrap();
            (meta.current, meta.ended, meta.pending) = (Some(id.to_string()), None, Some((start, paused)));
        }
        drop(turn); // /pause, /seek, /stop and a newer /play must not wait for YouTube
        let found = clips.audio(id).await;
        turn = m.load.lock().await;
        if m.superseded(wanted) { return replaced(); }
        let pending = m.meta.lock().unwrap().pending.take();
        (start, paused) = pending.unwrap_or((start, paused));
        waited = true;
        source = match found {
            Ok(address) => {
                opened = address.is_some();
                Some(address.unwrap_or(url)) // else a sound only mpv's hook can open
            }
            Err(f) => {
                let mut meta = m.meta.lock().unwrap();
                (meta.current, meta.song) = (None, None);
                return Err(f.text());
            }
        };
    }
    // ask the device how many channels it takes before anything is heard
    let probe = m.sound().upmix() && m.sound().channels.is_none();
    // start via the property: loadfile's option arg moved in mpv 0.38
    m.set("start", json!(format!("+{start:?}"))).await?;
    // sent every song so a respawned mpv never plays at full volume over the user's setting
    if !waited { set_volume(m, sound.volume, sound.muted).await?; }
    let dolby = m.sound().dolby;
    let watch = probe || dolby;
    if watch {
        // else the answer could be the previous song's
        m.command(vec![json!("stop")]).await?;
        m.set("pause", json!(probe || paused)).await?;
    }
    ok(m.command(vec![json!("loadfile"), json!(source), json!("replace")]).await?)?;
    {
        let mut meta = m.meta.lock().unwrap();
        (meta.current, meta.ended, meta.direct) = (Some(id.to_string()), None, opened);
        if watch { meta.pending = Some((start, paused)); }
    }
    if watch {
        let (mut got, mut since) = (None, None);
        // shortcut: 10 s for the probe (/status puts a slower stream right); Dolby has no such second
        // chance, so it waits as long as mpv's own network timeout
        for _ in 0..if dolby { 600 } else { 100 } {
            drop(turn);
            sleep(Duration::from_millis(100)).await;
            turn = m.load.lock().await;
            if m.superseded(wanted) { return replaced(); }
            got = m.output_channels().await?.map(fit);
            if got.is_some() || m.get("idle-active").await? == true { break; }
            if dolby && m.refused(&mut since).await? {
                m.command(vec![json!("stop")]).await?;
                let mut meta = m.meta.lock().unwrap();
                (meta.current, meta.song, meta.pending) = (None, None, None);
                return Err(DOLBY_REFUSED.into());
            }
        }
        if probe { m.meta.lock().unwrap().sound.channels = got; }
        let (at, now_paused) = m.meta.lock().unwrap().pending.take().unwrap_or((start, paused));
        paused = now_paused;
        let changed = probe && got.is_some_and(|n| n != 8);
        if changed { m.apply_sound().await?; }
        // the seek also drops whatever the first graph had already queued for the device
        if changed || at != start { m.command(vec![json!("seek"), json!(at), json!("absolute+exact")]).await?; }
    }
    m.command(setp("pause", json!(paused))).await?;
    drop(turn);
    Ok(json!({ "ok": true, "instrumental": file.is_some() }))
}

/// Starts the test and returns; the song that was loaded comes back afterwards.
async fn speaker_test(m: &Arc<MpvManager>, speakers: Speakers, dolby: bool, exclusive: bool) -> Result<(), String> {
    let turn = m.load.lock().await;
    let (song, loaded, pending, testing) = {
        let meta = m.meta.lock().unwrap();
        let loaded = meta.song.as_ref().is_some_and(|s| meta.current.as_ref() == Some(&s.id));
        (meta.song.clone(), loaded, meta.pending, meta.test.is_some())
    };
    let back = match song {
        None => None,
        Some(s) if !loaded => Some(s), // still waiting for its turn
        Some(s) => match pending {
            Some((start, paused)) => Some(Song { start, paused, ..s }),
            None if testing => None,
            None => match m.get("time-pos").await?.as_f64() { // null: it ended, or never opened
                Some(start) => Some(Song { start: start.max(0.0), paused: m.get("pause").await? == true, ..s }),
                None => None,
            },
        },
    };
    let wanted = {
        let mut meta = m.meta.lock().unwrap();
        meta.wanted += 1;
        meta.pending = back.as_ref().map(|s| (s.start, s.paused));
        meta.current = back.as_ref().map(|s| s.id.clone());
        meta.song = back.clone();
        (meta.ended, meta.direct) = (None, false);
        meta.sound.channels = None;
        meta.test = Some(Test { names: &[], dolby });
        meta.wanted
    };
    drop(turn);
    // a Dolby signal is started before the answer, so that a device that refuses it can say so
    let started = if dolby { Some(start_signal(m, wanted, speakers, dolby, exclusive).await) } else { None };
    let answer = match &started { Some(Err(e)) => Err(e.clone()), _ => Ok(()) };
    let m = m.clone();
    tokio::spawn(async move {
        let channels = match started {
            Some(channels) => channels,
            None => start_signal(&m, wanted, speakers, dolby, exclusive).await,
        };
        if let Ok(Some(channels)) = channels { let _ = finish_signal(&m, wanted, channels).await; }
        // the song comes back either way
        let turn = m.load.lock().await;
        if m.superseded(wanted) { return; }
        let restore = {
            let mut meta = m.meta.lock().unwrap();
            meta.test = None;
            meta.song.clone().map(|s| {
                let (start, paused) = meta.pending.unwrap_or((s.start, s.paused));
                (Song { start, paused, ..s }, meta.sound)
            })
        };
        match restore {
            Some((song, sound)) => {
                drop(turn);
                let _ = play(&m, song, sound, Some(wanted)).await;
            }
            None => { let _ = m.command(vec![json!("stop")]).await; }
        }
    });
    answer
}

/// Loads the test signal; returns its channel count, or None if something newer took over.
async fn start_signal(m: &MpvManager, wanted: u64, speakers: Speakers, dolby: bool, exclusive: bool) -> Result<Option<u8>, String> {
    let mut channels = if dolby { 6 } else if speakers == Speakers::Stereo { 2 } else { 8 };
    let probe = channels == 8;
    let mut turn = m.load.lock().await;
    if m.superseded(wanted) { return Ok(None); }
    let sound = m.sound();
    m.command(vec![json!("stop")]).await?;
    m.set("af", json!(if dolby { sound::dolby_tail(sound.volume, sound.muted, true) } else { String::new() })).await?;
    m.set("volume-gain", json!(0.0)).await?;
    if !m.test_ao { m.set("audio-exclusive", json!(exclusive || dolby)).await?; }
    m.set("audio-channels", json!(Sound { speakers, dolby, ..sound }.audio_channels())).await?;
    m.set("start", json!("none")).await?; // the last song's start position
    set_volume(m, sound.volume, sound.muted).await?;
    m.set("pause", json!(probe)).await?;
    ok(m.command(vec![json!("loadfile"), json!(sound::test_signal(channels)), json!("replace")]).await?)?;
    if probe {
        for _ in 0..30 {
            drop(turn);
            sleep(Duration::from_millis(100)).await;
            turn = m.load.lock().await;
            if m.superseded(wanted) { return Ok(None); }
            if let Some(got) = m.output_channels().await? {
                channels = fit(got);
                m.meta.lock().unwrap().sound.channels = Some(channels);
                if channels != 8 {
                    ok(m.command(vec![json!("loadfile"), json!(sound::test_signal(channels)), json!("replace")]).await?)?;
                }
                break;
            }
        }
        m.set("pause", json!(false)).await?;
    }
    if dolby {
        let mut since = None;
        for _ in 0..30 {
            drop(turn);
            sleep(Duration::from_millis(100)).await;
            turn = m.load.lock().await;
            if m.superseded(wanted) { return Ok(None); }
            if m.output_channels().await?.is_some() || m.get("idle-active").await? == true { break; }
            if m.refused(&mut since).await? {
                m.command(vec![json!("stop")]).await?;
                return Err(DOLBY_REFUSED.into());
            }
        }
    }
    if let Some(t) = m.meta.lock().unwrap().test.as_mut() { t.names = sound::test_names(channels); }
    Ok(Some(channels))
}

/// Waits for the signal's end, or until something newer takes over.
async fn finish_signal(m: &MpvManager, wanted: u64, channels: u8) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs_f64(f64::from(channels) * sound::SLOT + 1.0);
    while tokio::time::Instant::now() < deadline {
        sleep(Duration::from_millis(100)).await;
        let _turn = m.load.lock().await;
        if m.superseded(wanted) || m.get("idle-active").await? == true { break; }
    }
    Ok(())
}

pub async fn handle(m: &Arc<MpvManager>, path: &str, body: Value) -> Result<Value, String> {
    let done = || Ok(json!({ "ok": true }));
    match path {
        "/health" => Ok(json!({ "ok": true, "version": VERSION, "mpv": m.mpv_found, "ytdlp": m.ytdlp_found, "exclusive": true,
                                 "vocals": m.instrumentals.is_some(), "exclusiveToggle": true, "video": true, "youtubeSignIn": true, "log": true,
                                 "speakers": sound::SPEAKERS, "dolby": true, "speakerTest": true })),
        "/volume" => {
            let (v, mute) = (num(&body, "volume", None, 100.0)?, flag(&body, "muted", None)?);
            let _turn = m.load.lock().await;
            let in_chain = {
                let mut meta = m.meta.lock().unwrap();
                (meta.sound.volume, meta.sound.muted) = (v, mute);
                meta.sound.dolby && meta.test.is_none()
            };
            set_volume(m, v, mute).await?;
            // only the volume filter changes, so mpv keeps the rest of the chain running
            if in_chain { m.apply_sound().await?; }
            done()
        }
        "/play" => {
            let id = body["videoId"].as_str().ok_or("videoId must be a string")?;
            youtube_url(id)?;
            let (start, paused) = (num(&body, "start", Some(0.0), f64::MAX)?, flag(&body, "paused", Some(false))?);
            let (volume, muted) = (num(&body, "volume", Some(100.0), 100.0)?, flag(&body, "muted", Some(false))?);
            let (speakers, dolby) = output(&body)?;
            let exclusive = flag(&body, "exclusive", Some(true))?; // missing = bit-perfect, as before the toggle
            let song = Song { id: id.to_string(), instrumental: body["instrumental"] == true, start, paused };
            // every song starts at the original key
            let sound = Sound { speakers, dolby, exclusive, volume, muted, ..Sound::default() };
            play(m, song, sound, None).await
        }
        "/speakertest" => {
            let (speakers, dolby) = output(&body)?;
            let exclusive = flag(&body, "exclusive", Some(true))?;
            speaker_test(m, speakers, dolby, exclusive).await?;
            done()
        }
        "/pause" => {
            let paused = flag(&body, "paused", None)?;
            {
                let mut meta = m.meta.lock().unwrap();
                let testing = meta.test.is_some();
                match meta.pending.as_mut() {
                    Some(p) => { p.1 = paused; return done(); } // applied once the song is loaded
                    None if testing => return done(),
                    None => {}
                }
            }
            ok(m.command(setp("pause", json!(paused))).await?)?;
            done()
        }
        "/seek" => {
            let t = num(&body, "time", None, f64::MAX)?;
            {
                let mut meta = m.meta.lock().unwrap();
                if let Some(p) = meta.pending.as_mut() { p.0 = t; return done(); } // nothing is loaded yet
                if meta.test.is_some() { return done(); }
            }
            let t = match m.get("duration").await?.as_f64() { Some(d) if d != 0.0 => t.min(d), _ => t };
            ok(m.command(vec![json!("seek"), json!(t), json!("absolute+exact")]).await?)?;
            done()
        }
        "/pitch" => {
            let s = body["semitones"].as_i64().ok_or("semitones must be an integer")?;
            let key = valid_key(s)?;
            let _turn = m.load.lock().await;
            let testing = {
                let mut meta = m.meta.lock().unwrap();
                meta.sound.key = key;
                meta.test.is_some()
            };
            // set_property af also works while idle/loading, where af-command fails
            if !testing { m.apply_sound().await?; }
            Ok(json!({ "ok": true, "semitones": s }))
        }
        "/stop" => {
            {
                let mut meta = m.meta.lock().unwrap();
                meta.wanted += 1;
                (meta.pending, meta.song, meta.test) = (None, None, None);
            }
            if let Some(c) = &m.clips { c.playing(None); }
            let _turn = m.load.lock().await;
            m.command(vec![json!("stop")]).await?;
            m.meta.lock().unwrap().current = None;
            done()
        }
        "/status" => {
            let truthy = |v: &Value| !matches!(v, Value::Null | Value::Bool(false)) && v.as_f64() != Some(0.0);
            m.forget_broken();
            let testing = m.meta.lock().unwrap().test.as_ref().map(|t| (t.names, t.dolby));
            if let Some((names, dolby)) = testing { // looks like a loading song, plus the speaker that sounds
                let (at, out) = (m.get("time-pos").await?.as_f64(), m.output_channels().await?);
                let speaker = at.filter(|_| !names.is_empty()).map(|t| {
                    let i = ((t / sound::SLOT) as usize).min(names.len() - 1);
                    json!({ "speaker": names[i], "index": i, "total": names.len() })
                });
                let video_id = m.meta.lock().unwrap().current.clone();
                return Ok(json!({ "videoId": video_id, "timePos": null, "duration": null, "paused": false, "idle": false, "ended": false,
                                  "outputChannels": out.map(|n| if dolby { 6 } else { n }), "speakerTest": speaker }));
            }
            let loading = { let meta = m.meta.lock().unwrap(); meta.pending.map(|p| (meta.current.clone(), p.1)) };
            if let Some((id, paused)) = loading { // not idle: the site gives a loading song longer before it calls it stalled
                return Ok(json!({ "videoId": id, "timePos": null, "duration": null, "paused": paused, "idle": false, "ended": false,
                                  "outputChannels": null, "speakerTest": null }));
            }
            let (time_pos, duration) = (m.get("time-pos").await?, m.get("duration").await?); // null while idle
            let (paused, idle) = (m.get("pause").await?, m.get("idle-active").await?);
            let out = m.output_channels().await?;
            let sound = m.sound();
            if let Some(got) = out.map(fit) {
                // the device answered late, or is not the one it was: never leave mpv folding an upmix down
                if !sound.dolby && sound.speakers != Speakers::Stereo && sound.channels != Some(got) {
                    if let Ok(_turn) = m.load.try_lock() {
                        m.meta.lock().unwrap().sound.channels = Some(got);
                        m.apply_sound().await?;
                    }
                }
            }
            let ended = m.take_ended();
            let video_id = m.meta.lock().unwrap().current.clone();
            Ok(json!({ "videoId": video_id, "timePos": time_pos, "duration": duration,
                       "paused": truthy(&paused), "idle": truthy(&idle), "ended": ended,
                       "outputChannels": out.map(|n| if sound.dolby { 6 } else { n }), "speakerTest": null }))
        }
        _ => Err(format!("unknown path: {path}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashMap, VecDeque};
    use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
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
        m: Arc<MpvManager>,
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
        H { m: Arc::new(MpvManager::with_backends(spawn, connect)), log, props, events, procs, modes }
    }

    impl H {
        fn mgr(&mut self) -> &mut MpvManager { Arc::get_mut(&mut self.m).unwrap() }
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
    fn key_bounds() {
        assert!(valid_key(-6).is_ok() && valid_key(6).is_ok());
        assert!(valid_key(-7).is_err() && valid_key(7).is_err());
    }

    #[test]
    fn args_content_and_test_ao() {
        let a = mpv_args(Path::new(r"C:\x\mpv.exe"), Path::new(r"C:\x\yt-dlp.exe"), r"\\.\pipe\kc-mpv-1", None);
        assert_eq!(a[0], r"C:\x\mpv.exe");
        assert!(!a.iter().any(|x| x.starts_with("--audio-exclusive")), "set per song by /play");
        for want in ["--no-video", "--ao=wasapi", "--ytdl-format=bestaudio", "--idle=yes",
                     r"--input-ipc-server=\\.\pipe\kc-mpv-1",
                     r"--script-opts=ytdl_hook-ytdl_path=C:\x\yt-dlp.exe",
                     "--script-opts-append=ytdl_hook-exclude=^[%w.-]*googlevideo%.com/"] {
            assert!(a.iter().any(|x| x == want), "{want}");
        }
        assert!(!a.iter().any(|x| x.starts_with("--af")), "no filter until a song asks for one");
        let n = mpv_args(Path::new("mpv"), Path::new("y"), "p", Some("null"));
        assert!(n.contains(&"--ao=null".into()) && !n.contains(&"--ao=wasapi".into()));
        assert!(mpv_args(Path::new("mpv"), Path::new("y"), "p", Some("")).contains(&"--ao=wasapi".into()));
    }

    #[tokio::test]
    async fn play_command_order() {
        let h = harness(&[]);
        assert_eq!(h.post("/play", json!({ "videoId": VID, "start": 12.5, "paused": true })).await.unwrap(), json!({ "ok": true, "instrumental": false }));
        assert_eq!(h.cmds(), vec![
            json!(["set_property", "af", ""]),
            json!(["set_property", "volume-gain", 0.0]),
            json!(["set_property", "audio-exclusive", true]),
            json!(["set_property", "audio-channels", "auto-safe"]),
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
        h.mgr().test_ao = true;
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
        h.mgr().instrumentals = Some(Box::new(move |_| shared.lock().unwrap().clone()));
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

    const OTHER: &str = "bbbbbbbbbbb";

    /// A harness whose lookups go through `Clips` with a fake yt-dlp: one permit lets one lookup answer.
    fn shared(refused: bool) -> (H, Arc<tokio::sync::Semaphore>) {
        let mut h = harness(&[]);
        let (clips, gate) = crate::video::tests::gated(refused);
        h.mgr().clips = Some(clips);
        (h, gate)
    }
    fn loads(h: &H) -> Vec<Value> { h.cmds().iter().filter(|c| c[0] == "loadfile").map(|c| c[1].clone()).collect() }
    async fn settle() { sleep(Duration::from_millis(20)).await; }

    #[tokio::test]
    async fn play_opens_the_shared_address_and_keeps_pause_and_seek_given_while_it_was_looked_up() {
        let (h, gate) = shared(false);
        let play = h.post("/play", json!({ "videoId": VID, "start": 3 }));
        let during = async {
            settle().await;
            let s = h.post("/status", Value::Null).await.unwrap();
            assert_eq!(s, json!({ "videoId": VID, "timePos": null, "duration": null, "paused": false, "idle": false, "ended": false, "outputChannels": null, "speakerTest": null }));
            h.post("/pause", json!({ "paused": true })).await.unwrap();
            h.post("/seek", json!({ "time": 40 })).await.unwrap();
            assert!(loads(&h).is_empty() && !h.cmds().iter().any(|c| c[0] == "seek"));
            gate.add_permits(1);
        };
        let (r, _) = tokio::join!(play, during);
        assert_eq!(r.unwrap(), json!({ "ok": true, "instrumental": false }));
        assert_eq!(loads(&h), [json!(crate::video::tests::SOUND)]);
        assert!(h.cmds().contains(&json!(["set_property", "start", "+40.0"])));
        assert_eq!(h.cmds().last().unwrap(), &json!(["set_property", "pause", true]));
        // the same song again: no lookup, so no permit is needed
        h.post("/play", json!({ "videoId": VID })).await.unwrap();
        assert_eq!(loads(&h).len(), 2);
    }

    #[tokio::test]
    async fn a_newer_play_or_a_stop_wins_over_one_still_looking() {
        let (h, gate) = shared(false);
        let old = h.post("/play", json!({ "videoId": VID }));
        let newer = async { settle().await; h.post("/play", json!({ "videoId": OTHER })).await };
        let let_go = async { sleep(Duration::from_millis(60)).await; gate.add_permits(2); };
        let (a, b, _) = tokio::join!(old, newer, let_go);
        assert!(a.is_ok() && b.is_ok());
        assert_eq!(loads(&h).len(), 1);
        assert_eq!(h.post("/status", Value::Null).await.unwrap()["videoId"], OTHER);

        let (h, gate) = shared(false);
        let play = h.post("/play", json!({ "videoId": VID }));
        let stop = async { settle().await; h.post("/stop", Value::Null).await.unwrap(); gate.add_permits(1); };
        let (r, _) = tokio::join!(play, stop);
        assert!(r.is_ok() && loads(&h).is_empty());
        assert!(h.post("/status", Value::Null).await.unwrap()["videoId"].is_null());
    }

    #[tokio::test]
    async fn a_refused_lookup_is_the_play_error_and_mpv_is_not_given_the_page() {
        let (h, gate) = shared(true);
        gate.add_permits(1);
        let e = h.post("/play", json!({ "videoId": VID })).await.unwrap_err();
        assert!(e.starts_with("YouTube is limiting requests from this PC."), "{e}");
        // the site's retry in shared mode gets the same answer without a second lookup
        assert_eq!(h.post("/play", json!({ "videoId": VID, "exclusive": false })).await.unwrap_err(), e);
        assert!(loads(&h).is_empty());
    }

    #[tokio::test]
    async fn an_address_mpv_cannot_open_is_forgotten() {
        let (h, gate) = shared(false);
        gate.add_permits(1);
        h.post("/play", json!({ "videoId": VID })).await.unwrap();
        let clips = h.m.clips.clone().unwrap();
        let fail = |why: &str| h.events.lock().unwrap().push(json!({ "event": "end-file", "reason": "error", "file_error": why }));
        fail("audio output initialization failed");
        h.post("/status", Value::Null).await.unwrap();
        h.post("/status", Value::Null).await.unwrap();
        assert!(clips.cached_audio(VID).is_some());
        fail("loading failed");
        h.post("/status", Value::Null).await.unwrap(); // reads the event
        h.post("/status", Value::Null).await.unwrap();
        assert!(clips.cached_audio(VID).is_none());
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
            ("/play", json!({ "videoId": VID, "speakers": "7.1" })), ("/play", json!({ "videoId": VID, "speakers": null })),
            ("/play", json!({ "videoId": VID, "dolby": null })), ("/play", json!({ "videoId": VID, "dolby": "yes" })),
            ("/speakertest", json!({ "speakers": 6 })), ("/speakertest", json!({ "dolby": 1 })), ("/speakertest", json!({ "exclusive": "no" })),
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
        assert_eq!(h.cmds()[h.cmds().len() - 2..], [
            json!(["set_property", "af", format!("@pitch:rubberband=pitch-scale={:?}:pitch=quality,lavfi=[alimiter=level_in=0.7079:limit=0.98:attack=5:release=50:level=disabled]", 2f64.powf(-0.25))]),
            json!(["set_property", "volume-gain", 0.0]),
        ]);
        h.post("/stop", json!(null)).await.unwrap();
        assert_eq!(h.cmds().last().unwrap(), &json!(["stop"]));
    }

    #[tokio::test]
    async fn status_idle_is_null_and_health() {
        let h = harness(&[]);
        let s = h.post("/status", Value::Null).await.unwrap();
        assert_eq!(s, json!({ "videoId": null, "timePos": null, "duration": null, "paused": false, "idle": false, "ended": false, "outputChannels": null, "speakerTest": null }));
        h.prop("idle-active", json!(true));
        h.prop("pause", json!(true));
        let s = h.post("/status", Value::Null).await.unwrap();
        assert!(s["idle"] == true && s["paused"] == true && s["timePos"].is_null());
        assert_eq!(h.post("/health", Value::Null).await.unwrap(), json!({ "ok": true, "version": VERSION, "mpv": true, "ytdlp": true, "exclusive": true, "vocals": false, "exclusiveToggle": true, "video": true, "youtubeSignIn": true, "log": true, "speakers": ["stereo", "fill", "surround"], "dolby": true, "speakerTest": true }));
        assert!(BRIDGE_PATHS.contains(&"/speakertest"));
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
        h.mgr().timeout = Duration::from_millis(50);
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

    /// The values mpv was given for one property since command `from`.
    fn values(h: &H, from: usize, name: &str) -> Vec<Value> {
        h.cmds()[from..].iter().filter(|c| c[0] == "set_property" && c[1] == name).map(|c| c[2].clone()).collect()
    }
    const COUNT: &str = "audio-out-params/channel-count";

    #[tokio::test]
    async fn the_upmix_follows_what_the_device_takes_and_it_is_remembered() {
        for (channels, graph) in [(8, Some("pan=7.1|")), (6, Some("pan=5.1|")), (2, None)] {
            let h = harness(&[]);
            h.prop(COUNT, json!(channels));
            let body = json!({ "videoId": VID, "speakers": "fill" });
            h.post("/play", body.clone()).await.unwrap();
            let c = h.cmds();
            let at = |want: Value| c.iter().position(|x| *x == want).unwrap();
            let load = c.iter().position(|x| x[0] == "loadfile").unwrap();
            // loaded paused, heard only once the graph fits the device
            assert!(at(json!(["set_property", "audio-channels", "7.1,5.1,stereo"])) < load);
            assert!(at(json!(["set_property", "pause", true])) < load);
            assert_eq!(c.last().unwrap(), &json!(["set_property", "pause", false]));
            let af = values(&h, 0, "af").pop().unwrap();
            match graph { Some(g) => assert!(af.as_str().unwrap().contains(g), "{channels}: {af}"), None => assert_eq!(af, "") }
            assert_eq!(values(&h, 0, "volume-gain").pop().unwrap(), if graph.is_some() { -3.0 } else { 0.0 });
            assert_eq!(h.post("/status", Value::Null).await.unwrap()["outputChannels"], channels);

            let n = h.cmds().len();
            h.post("/play", body).await.unwrap(); // remembered: no probe, straight to the right graph
            assert_eq!(values(&h, n, "af"), [af]);
            assert_eq!(values(&h, n, "pause"), [json!(false)]);
            // another speakers setting asks the device again
            let n = h.cmds().len();
            h.post("/play", json!({ "videoId": VID, "speakers": "surround" })).await.unwrap();
            assert_eq!(values(&h, n, "pause"), [json!(true), json!(false)]);
        }
    }

    #[tokio::test]
    async fn a_device_that_changed_is_caught_by_status() {
        let h = harness(&[]);
        h.prop(COUNT, json!(8));
        h.post("/play", json!({ "videoId": VID, "speakers": "surround" })).await.unwrap();
        h.prop(COUNT, json!(2));
        h.post("/status", Value::Null).await.unwrap();
        assert_eq!(values(&h, 0, "af").pop().unwrap(), "");
    }

    #[tokio::test]
    async fn dolby_takes_volume_in_the_chain_and_opens_exclusive() {
        let h = harness(&[]);
        h.prop(COUNT, json!(2));
        h.post("/play", json!({ "videoId": VID, "dolby": true, "exclusive": false, "volume": 50 })).await.unwrap();
        assert_eq!(values(&h, 0, "audio-exclusive"), [json!(true)]);
        assert_eq!(values(&h, 0, "volume-gain"), [json!(0.0)]);
        let af = |h: &H| values(h, 0, "af").pop().unwrap().as_str().unwrap().to_string();
        assert!(af(&h).contains("@vol:lavfi=[volume=volume=0.088493:") && af(&h).ends_with("lavcac3enc=bitrate=640"));
        assert_eq!(h.post("/status", Value::Null).await.unwrap()["outputChannels"], 6);
        h.post("/volume", json!({ "volume": 100, "muted": false })).await.unwrap();
        assert!(af(&h).contains("volume=volume=0.707946:"));
        h.post("/volume", json!({ "volume": 100, "muted": true })).await.unwrap();
        assert!(af(&h).contains("volume=volume=0.000000:"));
        h.post("/pitch", json!({ "semitones": 1 })).await.unwrap();
        assert!(af(&h).starts_with("@pitch:") && af(&h).contains("@vol:"));
    }

    #[tokio::test]
    async fn pitch_keeps_the_upmix() {
        let h = harness(&[]);
        h.prop(COUNT, json!(6));
        h.post("/play", json!({ "videoId": VID, "speakers": "surround" })).await.unwrap();
        h.post("/pitch", json!({ "semitones": 2 })).await.unwrap();
        let af = values(&h, 0, "af").pop().unwrap();
        assert!(af.as_str().unwrap().starts_with("@pitch:rubberband") && af.as_str().unwrap().contains("surround=chl_out=5.1"), "{af}");
        let n = h.cmds().len();
        h.post("/play", json!({ "videoId": OTHER, "speakers": "surround" })).await.unwrap(); // a song starts at key 0
        assert!(!values(&h, n, "af")[0].as_str().unwrap().contains("rubberband"));
    }

    /// Polls /status until the test is over and the song has been loaded again.
    async fn until_loads(h: &H, n: usize) {
        for _ in 0..200 {
            if loads(h).len() >= n { return settle().await; }
            settle().await;
        }
        panic!("{n} loads never came: {:?}", loads(h));
    }

    #[tokio::test]
    async fn speaker_test_sounds_each_speaker_then_brings_the_song_back() {
        let h = harness(&[]);
        h.prop(COUNT, json!(8));
        h.prop("time-pos", json!(42.0));
        h.prop("pause", json!(true));
        h.post("/play", json!({ "videoId": VID, "speakers": "fill", "volume": 30 })).await.unwrap();
        h.post("/pitch", json!({ "semitones": 2 })).await.unwrap();
        let n = h.cmds().len();
        assert_eq!(h.post("/speakertest", json!({ "speakers": "fill" })).await.unwrap(), json!({ "ok": true }));
        h.prop("time-pos", json!(3.2));
        until_loads(&h, 2).await;
        for _ in 0..10 { settle().await; } // the device answers the probe
        let s = h.post("/status", Value::Null).await.unwrap();
        assert_eq!(s, json!({ "videoId": VID, "timePos": null, "duration": null, "paused": false, "idle": false, "ended": false,
                              "outputChannels": 8, "speakerTest": { "speaker": "FC", "index": 2, "total": 8 } }));
        assert_eq!(loads(&h)[1], json!(crate::sound::test_signal(8)));
        assert_eq!(values(&h, n, "af"), [json!("")]);
        assert_eq!(values(&h, n, "start"), [json!("none")]); // not the song's start position
        h.events.lock().unwrap().push(json!({ "event": "end-file", "reason": "eof" })); // the signal's, not the song's
        let k = h.cmds().len();
        h.post("/pause", json!({ "paused": true })).await.unwrap();
        h.post("/seek", json!({ "time": 50 })).await.unwrap();
        assert!(!h.cmds()[k..].iter().any(|c| c[0] == "seek" || c[1] == "pause"), "the signal is not paused or moved");
        h.prop("idle-active", json!(true));
        until_loads(&h, 3).await;
        assert_eq!(loads(&h)[2], loads(&h)[0]);
        assert_eq!(values(&h, n, "start").pop().unwrap(), "+50.0");
        assert_eq!(h.cmds().last().unwrap(), &json!(["set_property", "pause", true]));
        assert!(values(&h, n, "af").pop().unwrap().as_str().unwrap().contains("rubberband"), "the key comes back");
        let s = h.post("/status", Value::Null).await.unwrap();
        assert!(s["speakerTest"].is_null() && s["ended"] == false);
    }

    #[tokio::test]
    async fn speaker_test_uses_the_channels_there_are() {
        for (body, got, total) in [(json!({ "speakers": "fill" }), 6, 6), (json!({ "speakers": "surround" }), 2, 2),
                                   (json!({}), 8, 2), (json!({ "dolby": true }), 2, 6)] {
            let h = harness(&[]);
            h.prop(COUNT, json!(got));
            h.prop("time-pos", json!(99.0));
            h.post("/speakertest", body.clone()).await.unwrap();
            for _ in 0..30 { settle().await; }
            let s = h.post("/status", Value::Null).await.unwrap();
            assert_eq!(s["speakerTest"]["total"], total, "{body} {got}");
            assert_eq!(loads(&h).last().unwrap(), &json!(crate::sound::test_signal(total as u8)));
            assert_eq!(values(&h, 0, "af")[0].as_str().unwrap().contains("lavcac3enc"), body["dolby"] == true);
            h.prop("idle-active", json!(true));
            settle().await; settle().await; settle().await; settle().await; settle().await; settle().await;
            assert_eq!(h.cmds().last().unwrap(), &json!(["stop"]), "nothing to bring back");
        }
    }

    #[tokio::test]
    async fn a_play_or_a_stop_ends_the_speaker_test_for_good() {
        for stop in [false, true] {
            let h = harness(&[]);
            h.prop("time-pos", json!(10.0));
            h.post("/play", json!({ "videoId": VID })).await.unwrap();
            h.post("/speakertest", json!({})).await.unwrap();
            until_loads(&h, 2).await;
            if stop { h.post("/stop", Value::Null).await.unwrap(); } else { h.post("/play", json!({ "videoId": OTHER })).await.unwrap(); }
            let n = h.cmds().len();
            h.prop("idle-active", json!(true));
            for _ in 0..20 { settle().await; }
            assert!(h.cmds().len() == n, "{:?}", &h.cmds()[n..]);
        }
    }

    #[tokio::test]
    async fn speaker_test_during_a_lookup_takes_over_and_restores_it() {
        let (h, gate) = shared(false);
        let play = h.post("/play", json!({ "videoId": VID, "start": 7 }));
        let test = async {
            settle().await;
            h.post("/speakertest", json!({})).await.unwrap();
            h.prop("idle-active", json!(true));
            settle().await;
            gate.add_permits(2);
        };
        let (r, _) = tokio::join!(play, test);
        assert!(r.is_ok());
        for _ in 0..100 { if loads(&h).contains(&json!(crate::video::tests::SOUND)) { break; } settle().await; }
        assert_eq!(loads(&h), [json!(crate::sound::test_signal(2)), json!(crate::video::tests::SOUND)]);
        assert_eq!(values(&h, 0, "start").pop().unwrap(), "+7.0");
    }

    /// A harness on a device that takes no spdif: the sound is decoded and no output ever opens.
    fn refusing() -> H {
        let mut h = harness(&[]);
        h.mgr().refused_after = Duration::from_millis(150);
        h.prop("audio-params", json!({ "format": "floatp" }));
        h
    }

    #[tokio::test]
    async fn a_refused_dolby_song_is_an_error_and_is_cleared() {
        let h = refusing();
        let e = h.post("/play", json!({ "videoId": VID, "dolby": true })).await.unwrap_err();
        assert_eq!(e, DOLBY_REFUSED);
        assert!(!e.ends_with('.'));
        assert_eq!(h.cmds().last().unwrap(), &json!(["stop"]));
        let meta = h.m.meta.lock().unwrap();
        assert!(meta.current.is_none() && meta.song.is_none() && meta.pending.is_none());
    }

    #[tokio::test]
    async fn a_slow_stream_is_not_a_refusal() {
        let mut h = harness(&[]); // nothing decoded yet
        h.mgr().refused_after = Duration::from_millis(50);
        let play = h.post("/play", json!({ "videoId": VID, "dolby": true }));
        let later = async {
            sleep(Duration::from_millis(400)).await;
            assert!(h.post("/status", Value::Null).await.unwrap()["timePos"].is_null(), "still loading");
            h.prop(COUNT, json!(2));
        };
        let (r, _) = tokio::join!(play, later);
        assert!(r.is_ok());
    }

    #[tokio::test]
    async fn a_refused_dolby_test_is_an_error_and_the_song_comes_back() {
        let h = refusing();
        h.prop("time-pos", json!(12.0));
        h.post("/play", json!({ "videoId": VID })).await.unwrap(); // in normal sound
        let t = std::time::Instant::now();
        assert_eq!(h.post("/speakertest", json!({ "dolby": true })).await.unwrap_err(), DOLBY_REFUSED);
        assert!(t.elapsed() < Duration::from_secs(2), "{:?}", t.elapsed());
        until_loads(&h, 3).await;
        assert_eq!(loads(&h)[2], loads(&h)[0]);
        assert_eq!(values(&h, 0, "start").pop().unwrap(), "+12.0");
    }

    #[cfg(windows)]
    async fn wait_for(m: &Arc<MpvManager>, pred: fn(&Value) -> bool, secs: u64) -> Value {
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
        let mut m = MpvManager::new(bin("KC_MPV", "mpv.exe"), bin("KC_YTDLP", "yt-dlp.exe"), Some("null".into()));
        // one lookup for the picture, the vocal decode and the sound
        let asked = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = asked.clone();
        let clips = Arc::new(Clips::new(bin("KC_YTDLP", "yt-dlp.exe"), Box::new(move |line| { println!("{line}"); count.fetch_add(1, SeqCst); }), None));
        m.clips = Some(clips.clone());
        let m = Arc::new(m);
        let t = std::time::Instant::now();
        clips.handle(&json!({ "videoId": VID })).await.unwrap();
        println!("lookup {:.1}s", t.elapsed().as_secs_f32());
        let pcm = std::env::temp_dir().join(format!("kc-real-{}.pcm", std::process::id()));
        let t = std::time::Instant::now();
        crate::vocals::decode(bin("KC_MPV", "mpv.exe"), bin("KC_YTDLP", "yt-dlp.exe"), clips.clone(), VID.into(), pcm.clone(), Default::default()).await.unwrap();
        println!("decode {:.1}s, {} s of sound", t.elapsed().as_secs_f32(), std::fs::metadata(&pcm).unwrap().len() / 352_800);
        std::fs::remove_file(pcm).unwrap();
        let t = std::time::Instant::now();
        handle(&m, "/play", json!({ "videoId": VID, "start": 30, "volume": 40 })).await.unwrap();
        let s = wait_for(&m, |s| s["timePos"].as_f64().is_some(), 45).await;
        println!("play to position {:.2}s", t.elapsed().as_secs_f32());
        assert_eq!(s["videoId"], VID);
        assert!(s["timePos"].as_f64().unwrap() >= 29.0, "start ignored: {s}");
        assert!(s["duration"].as_f64().unwrap() > 200.0);

        handle(&m, "/pitch", json!({ "semitones": 2 })).await.unwrap();
        handle(&m, "/volume", json!({ "volume": 20, "muted": true })).await.unwrap();
        handle(&m, "/seek", json!({ "time": 100 })).await.unwrap();
        let s = handle(&m, "/status", Value::Null).await.unwrap();
        assert!((s["timePos"].as_f64().unwrap() - 100.0).abs() < 3.0, "seek: {s}");
        sleep(Duration::from_secs(3)).await;
        let s = handle(&m, "/status", Value::Null).await.unwrap();
        assert!(s["timePos"].as_f64().unwrap() > 101.0, "not playing after the seek: {s}");
        // the end of the track is reported once
        handle(&m, "/seek", json!({ "time": s["duration"].as_f64().unwrap() - 2.0 })).await.unwrap();
        let s = wait_for(&m, |s| s["ended"] == true, 20).await;
        assert_eq!(s["videoId"], VID);
        assert_eq!(asked.load(SeqCst), 0, "a lookup failed");

        handle(&m, "/pause", json!({ "paused": true })).await.unwrap();
        assert_eq!(handle(&m, "/status", Value::Null).await.unwrap()["paused"], true);

        handle(&m, "/stop", Value::Null).await.unwrap();
        let s = wait_for(&m, |s| s["idle"] == true && s["timePos"].is_null(), 10).await;
        assert!(s["timePos"].is_null() && s["videoId"].is_null());
        m.shutdown().await;
    }
}
