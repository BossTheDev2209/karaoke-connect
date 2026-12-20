//! Vocal removal while the song plays. A worker task owns one child process (`--separate-serve`) that runs the
//! model, so a GPU driver crash cannot take the app down and the GPU memory is given back when it sits idle.
//!
//! The child writes `<id>.wav` at full length holding the original mix, then overwrites finished 4 s segments with
//! the instrumental. mpv plays that file while it is being filled, so a song becomes playable ("live") after its
//! first segments. `<id>.ok` is created once every segment is done ("ready").
//!
//! Lines on the child's stdin (JSON, one per line):
//!   {"open":"<id>","run":n,"pcm":"..","wav":"..","at":secs}   work on this song now; replaces the current one
//!   {"at":secs}                                                the playhead moved
//!   {"stop":true}                                              drop the current song
//! and on its stdout (every song line carries the `run` of its open, so a stale one is told apart even when the
//! same id was opened again):
//!   {"run":n,"id":"..","done":d,"of":c,"end":secs,"from":secs,"to":secs}   progress; from/to = finished span around the playhead
//!   {"run":n,"id":"..","ready":true}    all done, `.ok` written
//!   {"run":n,"id":"..","error":".."}    this song failed; the child stays up
//!   {"fatal":".."}                      the child cannot start (no model runtime); it exits
//! Closing its stdin makes the child exit, so a crashed app cannot leave it running.
use crate::{dsp::{self, Separator}, mpv::valid_video_id};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::future::Future;
use std::io::{BufRead, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot, Notify};
use tokio::time::{timeout, Instant};

const MODEL_URL: &str =
    "https://github.com/BossTheDev2209/karaoke-connect/releases/download/vocal-model-v1/mel-inst-dml-v1.onnx";
const MODEL_SHA256: &str = "80fdec17282ec1b0293642e12b4aba18aee184dd39c69ce8c3c5388390d60f08";
const MODEL_BYTES: u64 = 459_796_456;
const MODEL_FILE: &str = "mel-inst-dml-v1.onnx";
const MAX_IDS: usize = 5;
const MAX_SECONDS: u64 = 15 * 60;
/// About 48 four-minute songs (32-bit float WAV).
const CACHE_BYTES: u64 = 4 << 30;
const HIDDEN_LOW_PRIORITY: u32 = 0x0800_0000 | 0x0000_4000; // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS
const WAV_HEADER: u64 = 44;

type Fut<T> = Pin<Box<dyn Future<Output = T> + Send>>;

// ---- child side: the song being separated and the loop that serves the parent ----

/// One song in the child: the separator and the file the finished segments are written to.
struct Run { id: String, run: u64, sep: Separator, file: fs::File, ok: PathBuf, at: f64 }

impl Run {
    fn open(id: String, run: u64, pcm: &Path, wav: &Path, at: f64) -> Result<Self, String> {
        let bytes = fs::read(pcm).map_err(|e| e.to_string())?;
        let mix: Vec<f32> = bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        drop(bytes);
        if mix.len() < 2 { return Err("the song has no audio".into()); }
        let ok = wav.with_extension("ok");
        let _ = fs::remove_file(&ok); // a stale marker must not claim this file is finished
        let sep = Separator::new(mix);
        let file = open_wav(wav, sep.mix()).map_err(|e| e.to_string())?;
        Ok(Self { id, run, sep, file, ok, at })
    }

    /// Runs the chunk the playhead needs next and writes what it finished. True once the whole song is done.
    fn step(&mut self, model: &mut impl FnMut(Vec<f32>) -> Result<Vec<f32>, String>) -> Result<bool, String> {
        let Some(c) = dsp::next_chunk(self.sep.chunks_done(), self.sep.segment_at(self.at)) else { return Ok(true) };
        self.sep.run_chunk(c, &mut *model)?;
        // the finished segments, and their neighbours, whose edge no longer needs a fade
        for k in c.saturating_sub(2)..=(c + 1).min(self.sep.segments() - 1) {
            if self.sep.segment_done(k) { self.write(k).map_err(|e| e.to_string())?; }
        }
        self.file.sync_data().map_err(|e| e.to_string())?; // before anyone is told the segment is finished
        if dsp::next_chunk(self.sep.chunks_done(), 0).is_some() { return Ok(false); }
        fs::File::create(&self.ok).map_err(|e| e.to_string())?;
        Ok(true)
    }

    fn write(&mut self, k: usize) -> std::io::Result<()> {
        let bytes: Vec<u8> = self.sep.render(k).iter().flat_map(|v| v.to_le_bytes()).collect();
        self.file.seek(SeekFrom::Start(WAV_HEADER + (k * dsp::STEP * 8) as u64))?;
        self.file.write_all(&bytes)
    }

    fn progress(&self) -> Value {
        let (s, rate) = (&self.sep, dsp::SAMPLE_RATE as f64);
        let done = s.chunks_done().iter().filter(|d| **d).count();
        let mut v = json!({ "run": self.run, "id": self.id, "done": done, "of": s.chunks_done().len(), "end": s.samples() as f64 / rate });
        let span = s.finished_span(s.segment_at(self.at));
        if !span.is_empty() {
            v["from"] = json!((span.start * dsp::STEP) as f64 / rate);
            v["to"] = json!((span.end * dsp::STEP).min(s.samples()) as f64 / rate);
        }
        v
    }
}

fn emit(out: &mut impl Write, v: Value) -> bool { writeln!(out, "{v}").and_then(|_| out.flush()).is_ok() }

/// The child's main loop. Commands are read on a thread and looked at between chunks, so a seek or a new song is
/// noticed within one chunk (about a second). Returns when stdin closes or stdout breaks.
pub fn serve(input: impl BufRead + Send + 'static, out: &mut impl Write, mut model: impl FnMut(Vec<f32>) -> Result<Vec<f32>, String>) {
    use std::sync::mpsc::TryRecvError::{Disconnected, Empty};
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in input.lines().map_while(Result::ok) { if tx.send(line).is_err() { break; } }
    });
    let mut cur: Option<Run> = None;
    loop {
        let line = match &cur {
            None => match rx.recv() { Ok(l) => Some(l), Err(_) => return },
            Some(_) => match rx.try_recv() { Ok(l) => Some(l), Err(Empty) => None, Err(Disconnected) => return },
        };
        let Some(line) = line else { // nothing new: one chunk of work
            let r = cur.as_mut().expect("working");
            let (run, id) = (r.run, r.id.clone());
            let sent = match r.step(&mut model) {
                Ok(false) => emit(out, r.progress()),
                Ok(true) => { cur = None; emit(out, json!({ "run": run, "id": id, "ready": true })) }
                Err(e) => { cur = None; emit(out, json!({ "run": run, "id": id, "error": e })) }
            };
            if !sent { return; }
            continue;
        };
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        let sent = if v["stop"] == true {
            cur = None;
            true
        } else if let Some(id) = v["open"].as_str() {
            cur = None; // closes the old file before the new one is opened
            let run = v["run"].as_u64().unwrap_or(0);
            let at = v["at"].as_f64().filter(|a| a.is_finite() && *a >= 0.0).unwrap_or(0.0);
            let opened = match (v["pcm"].as_str(), v["wav"].as_str()) {
                (Some(p), Some(w)) => Run::open(id.into(), run, p.as_ref(), w.as_ref(), at),
                _ => Err("open needs pcm and wav".into()),
            };
            match opened {
                Ok(r) => { let sent = emit(out, r.progress()); cur = Some(r); sent }
                Err(e) => emit(out, json!({ "run": run, "id": id, "error": e })),
            }
        } else if let (Some(at), Some(r)) = (v["at"].as_f64().filter(|a| a.is_finite() && *a >= 0.0), cur.as_mut()) {
            r.at = at;
            emit(out, r.progress()) // the finished span around the new playhead may be known already
        } else { true };
        if !sent { return; }
    }
}

fn load_model(model: &str) -> Result<impl FnMut(Vec<f32>) -> Result<Vec<f32>, String>, String> {
    use ort::{ep, session::Session, value::Tensor};
    let err = |e: ort::Error| e.to_string();
    // loaded here, not linked: a PC without the VC++ runtime loses vocal removal, not the whole app
    let dll = std::env::current_exe().map_err(|e| e.to_string())?.with_file_name("onnxruntime.dll");
    let env = ort::init_from(dll).map_err(|_| "needs the Microsoft Visual C++ runtime (aka.ms/vc14/vc_redist.x64.exe)")?
        .with_telemetry(false).build().map_err(err)?;
    let load = || -> ort::Result<Session> {
        Ok(Session::builder(&env)?
            .with_memory_pattern(false)? // DirectML needs both of these
            .with_parallel_execution(false)?
            // no CPU fallback: it runs at a tenth of realtime
            .with_execution_providers([ep::DirectML::default().build().error_on_failure()])?
            .commit_from_file(model)?)
    };
    let mut session = load().map_err(err)?;
    Ok(move |spec: Vec<f32>| {
        let _env = &env; // must outlive the session
        let input = Tensor::from_array(([1usize, dsp::BINS * 2, dsp::FRAMES, 2], spec)).map_err(err)?;
        let r = session.run(ort::inputs!["spec" => input]).map_err(err)?;
        Ok(r[0].try_extract_tensor::<f32>().map_err(err)?.1.to_vec())
    })
}

/// Child entry point: `--separate-serve <model>`.
pub fn serve_cli(model: &str) -> i32 {
    let mut out = std::io::stdout();
    match load_model(model) {
        Ok(m) => { serve(std::io::BufReader::new(std::io::stdin()), &mut out, m); 0 }
        Err(e) => { emit(&mut out, json!({ "fatal": e })); 1 }
    }
}

/// `--separate <model> <in.pcm> <out.wav>`: one whole song, no protocol (the quality benchmark uses it).
pub fn separate_cli(model: &str, input: &str, output: &str) -> i32 {
    let result = (|| -> Result<(), String> {
        let mut model = load_model(model)?;
        let mut run = Run::open(String::new(), 0, Path::new(input), Path::new(output), 0.0)?;
        while !run.step(&mut model)? {}
        Ok(())
    })();
    match result {
        Ok(()) => 0,
        Err(e) => { println!("{}", e.replace(['\r', '\n'], " ")); 1 }
    }
}

/// The header of a 32-bit float stereo WAV with `samples` interleaved samples.
fn wav_header(samples: usize) -> Vec<u8> {
    let (data, rate) = (samples as u32 * 4, dsp::SAMPLE_RATE);
    let mut h = Vec::with_capacity(WAV_HEADER as usize);
    h.extend(b"RIFF");
    h.extend((36 + data).to_le_bytes());
    h.extend(b"WAVEfmt ");
    h.extend(16u32.to_le_bytes());
    for v in [3u16, 2] { h.extend(v.to_le_bytes()); } // IEEE float, stereo
    for v in [rate, rate * 8] { h.extend(v.to_le_bytes()); }
    for v in [8u16, 32] { h.extend(v.to_le_bytes()); }
    h.extend(b"data");
    h.extend(data.to_le_bytes());
    h
}

/// 32-bit float stereo WAV: no second lossy encode and no clipping.
fn write_wav(path: &Path, samples: &[f32]) -> std::io::Result<()> {
    let mut f = BufWriter::new(fs::File::create(path)?);
    f.write_all(&wav_header(samples.len()))?;
    for s in samples { f.write_all(&s.to_le_bytes())?; }
    f.flush()
}

/// The file to fill. One left by an earlier run of the same song is kept, not truncated: mpv may have it open,
/// and its finished segments are final anyway.
fn open_wav(path: &Path, mix: &[f32]) -> std::io::Result<fs::File> {
    let rw = || fs::File::options().read(true).write(true).open(path);
    if let Ok(mut f) = rw() {
        let mut head = vec![0u8; WAV_HEADER as usize];
        if f.metadata()?.len() == WAV_HEADER + mix.len() as u64 * 4 && f.read_exact(&mut head).is_ok() && head == wav_header(mix.len()) {
            return Ok(f);
        }
    }
    write_wav(path, mix)?;
    rw()
}

// ---- parent side ----

enum Event { Line(Value), Exited(String) }

/// The child as the worker sees it: lines in, events out, and a way to make sure it is gone.
struct Link {
    tx: mpsc::UnboundedSender<String>,
    rx: mpsc::UnboundedReceiver<Event>,
    stop: Option<oneshot::Sender<()>>,
    task: tokio::task::JoinHandle<()>,
}

impl Link {
    fn send(&self, v: Value) { let _ = self.tx.send(v.to_string()); }

    /// Returns once the process has really exited (the updater must be able to replace the exe).
    async fn kill(mut self) {
        if let Some(s) = self.stop.take() { let _ = s.send(()); }
        let _ = self.task.await;
    }
}

/// Reads and writes the pipes of `child` on a task of its own, so a full pipe never stalls the worker.
fn link_process(mut child: tokio::process::Child) -> Link {
    let (tx, mut commands) = mpsc::unbounded_channel::<String>();
    let (events, rx) = mpsc::unbounded_channel();
    let (stop, mut stopped) = oneshot::channel();
    let mut stdin = child.stdin.take().expect("piped");
    let mut lines = BufReader::new(child.stdout.take().expect("piped")).lines();
    let task = tokio::spawn(async move {
        let mut last = String::new(); // what the child said last that was not protocol: its error if it dies
        let mut open = true;
        loop {
            tokio::select! {
                _ = &mut stopped => break, // asked to, or the Link was dropped
                c = commands.recv(), if open => match c {
                    Some(l) => { let _ = stdin.write_all(format!("{l}\n").as_bytes()).await; }
                    None => open = false,
                },
                l = lines.next_line() => match l {
                    Ok(Some(l)) => match serde_json::from_str::<Value>(&l) {
                        Ok(v) => { let _ = events.send(Event::Line(v)); }
                        Err(_) => last = l,
                    },
                    _ => {
                        let status = child.wait().await.map_or_else(|e| e.to_string(), |s| s.to_string());
                        let _ = events.send(Event::Exited(if last.is_empty() { format!("vocal removal stopped ({status})") } else { last }));
                        break;
                    }
                },
            }
        }
        let _ = child.kill().await; // waits for the exit
    });
    Link { tx, rx, stop: Some(stop), task }
}

/// What the worker needs from the outside. Replaced by a fake in tests.
trait Backend: Send + Sync {
    /// Writes the song as 44.1 kHz float PCM to `pcm`. Must stop its process and return soon after `stop` is notified.
    fn decode(&self, id: String, pcm: PathBuf, stop: Arc<Notify>) -> Fut<Result<(), String>>;
    /// Makes the model available (downloading it the first time) and starts the child.
    fn spawn(&self) -> Fut<Result<Link, String>>;
}

struct Real { dir: PathBuf, mpv: PathBuf, ytdlp: PathBuf }

impl Backend for Real {
    fn decode(&self, id: String, pcm: PathBuf, stop: Arc<Notify>) -> Fut<Result<(), String>> {
        Box::pin(decode(self.mpv.clone(), self.ytdlp.clone(), id, pcm, stop))
    }

    fn spawn(&self) -> Fut<Result<Link, String>> {
        let dir = self.dir.clone();
        Box::pin(async move {
            let model = ensure_model(&dir).await?;
            let child = Command::new(exe()?).arg("--separate-serve").arg(&model)
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
                .creation_flags(HIDDEN_LOW_PRIORITY).kill_on_drop(true)
                .spawn().map_err(|e| e.to_string())?;
            Ok(link_process(child))
        })
    }
}

/// The child is this same exe. A test binary is not, so tests point at the real one.
fn exe() -> Result<PathBuf, String> {
    #[cfg(test)]
    if let Some(p) = std::env::var_os("KC_VOCALS_EXE") { return Ok(p.into()); }
    std::env::current_exe().map_err(|e| e.to_string())
}

/// How long to wait. Short in tests.
#[derive(Clone, Copy)]
struct Timing {
    /// With no word from the child: it is stuck. Counted from its last line, so a long song is fine.
    chunk: Duration,
    /// With nothing to do, the child gives its GPU memory back.
    idle: Duration,
}

#[derive(Default)]
struct State {
    /// The songs wanted now, the one playing first.
    list: Vec<String>,
    /// Playhead in seconds, of `list[0]`.
    at: f64,
    failed: HashMap<String, String>,
    progress: HashMap<String, f32>,
    /// Songs that were playable once. Kept while they stay in the list, so a seek cannot flap them back.
    live: HashSet<String>,
    working: Option<String>,
    closing: bool,
    task: Option<tokio::task::JoinHandle<()>>,
}

struct Shared { st: Mutex<State>, wake: Notify }

pub struct Vocals { dir: PathBuf, shared: Arc<Shared>, backend: Arc<dyn Backend>, timing: Timing }

impl Vocals {
    pub fn new(dir: PathBuf, mpv: PathBuf, ytdlp: PathBuf) -> Self {
        let _ = fs::create_dir_all(&dir);
        cleanup(&dir);
        let backend = Real { dir: dir.clone(), mpv, ytdlp };
        Self::with_backend(dir, Arc::new(backend), Timing { chunk: Duration::from_secs(90), idle: Duration::from_secs(60) })
    }

    fn with_backend(dir: PathBuf, backend: Arc<dyn Backend>, timing: Timing) -> Self {
        Self { dir, shared: Arc::new(Shared { st: Default::default(), wake: Notify::new() }), backend, timing }
    }

    /// `POST /vocals {videoIds, at?}`: the songs wanted now, most urgent first (the first is the one playing, `at`
    /// seconds in). Replaces the previous list and returns the state of each, so the site calls it repeatedly as
    /// its status poll.
    pub fn handle(&self, body: &Value) -> Result<Value, String> {
        let ids = body["videoIds"].as_array().ok_or("videoIds must be an array")?.iter()
            .map(|v| v.as_str().filter(|s| valid_video_id(s)).map(String::from).ok_or("invalid YouTube video id"))
            .collect::<Result<Vec<_>, _>>()?;
        if ids.len() > MAX_IDS { return Err(format!("at most {MAX_IDS} videoIds")); }
        let at = match &body["at"] {
            Value::Null => 0.0,
            v => v.as_f64().filter(|a| a.is_finite() && *a >= 0.0).ok_or("at must be a number of seconds, 0 or more")?,
        };

        let mut s = self.shared.st.lock().unwrap();
        s.failed.retain(|id, _| ids.contains(id)); // asking again later retries
        s.progress.retain(|id, _| ids.contains(id));
        s.live.retain(|id| ids.contains(id) && self.file(id).is_file()); // an evicted file is not playable
        s.list = ids.clone();
        s.at = at;
        if s.task.is_none() && !s.closing && !ids.is_empty() {
            let w = Worker::new(self.shared.clone(), self.backend.clone(), self.dir.clone(), self.timing);
            s.task = Some(tokio::spawn(w.run()));
        }
        let songs: serde_json::Map<String, Value> = ids.iter().map(|id| {
            let p = s.progress.get(id).copied().unwrap_or(0.0);
            let v = if self.ready(id) { json!({ "state": "ready" }) }
                else if let Some(e) = s.failed.get(id) { json!({ "state": "failed", "error": e }) }
                else if s.live.contains(id) { json!({ "state": "live", "progress": p }) }
                else if s.working.as_ref() == Some(id) { json!({ "state": "working", "progress": p }) }
                else { json!({ "state": "queued" }) };
            (id.clone(), v)
        }).collect();
        drop(s);
        self.shared.wake.notify_one(); // after the state is in place, so the worker cannot miss it
        // null once the model is on disk
        let model = if self.dir.join(MODEL_FILE).is_file() { Value::Null } else {
            let got = fs::metadata(self.dir.join(MODEL_FILE).with_extension("part")).map_or(0, |m| m.len());
            json!(got as f64 / MODEL_BYTES as f64)
        };
        Ok(json!({ "songs": songs, "modelProgress": model }))
    }

    fn file(&self, id: &str) -> PathBuf { wav(&self.dir, id) }
    fn ready(&self, id: &str) -> bool { ready(&self.dir, id) }

    /// For the player: the instrumental of `id` if it can be played now, finished or live.
    pub fn playable_fn(&self) -> impl Fn(&str) -> Option<PathBuf> + Send + Sync + 'static {
        let (dir, shared) = (self.dir.clone(), self.shared.clone());
        move |id| {
            if !valid_video_id(id) { return None; }
            let f = wav(&dir, id);
            (f.is_file() && (ready(&dir, id) || shared.st.lock().unwrap().live.contains(id))).then_some(f)
        }
    }

    /// Stops the worker and its child, and returns once the child is gone, so an update can replace the exe.
    pub async fn shutdown(&self) {
        let task = { let mut s = self.shared.st.lock().unwrap(); s.closing = true; s.task.take() };
        self.shared.wake.notify_one();
        if let Some(mut t) = task {
            if timeout(Duration::from_secs(10), &mut t).await.is_err() { t.abort(); }
        }
    }
}

fn wav(dir: &Path, id: &str) -> PathBuf { dir.join(format!("{id}.wav")) }
fn ready(dir: &Path, id: &str) -> bool { wav(dir, id).is_file() && wav(dir, id).with_extension("ok").is_file() }

/// The song the worker is on. The decode and the child start at the same time for a cold song.
struct Cur {
    id: String,
    pcm: PathBuf,
    decoding: Option<Fut<Result<(), String>>>,
    stop: Arc<Notify>,
    decoded: bool,
    /// 0 until the child has been told to open it.
    run: u64,
    retried: bool,
    /// Playhead last told to the child.
    at: f64,
    /// Last word from the child.
    last: Instant,
}

enum Out { Wake, Decoded(Result<(), String>), Spawned(Result<Link, String>), Event(Option<Event>), Timer }

struct Worker {
    sh: Arc<Shared>,
    be: Arc<dyn Backend>,
    dir: PathBuf,
    t: Timing,
    child: Option<Link>,
    spawning: Option<Fut<Result<Link, String>>>,
    cur: Option<Cur>,
    count: u64,
    idle_since: Option<Instant>,
}

impl Worker {
    fn new(sh: Arc<Shared>, be: Arc<dyn Backend>, dir: PathBuf, t: Timing) -> Self {
        Self { sh, be, dir, t, child: None, spawning: None, cur: None, count: 0, idle_since: None }
    }

    async fn run(mut self) {
        loop {
            if self.sh.st.lock().unwrap().closing { return self.close().await; }
            self.reconcile().await;
            match self.wait().await {
                Out::Wake => {}
                Out::Decoded(r) => self.decoded(r).await,
                Out::Spawned(r) => self.spawned(r).await,
                Out::Event(Some(Event::Line(v))) => self.line(v).await,
                Out::Event(Some(Event::Exited(m))) => self.child_lost(m).await,
                Out::Event(None) => self.child_lost("vocal removal stopped".into()).await,
                Out::Timer => self.timer().await,
            }
        }
    }

    /// The first wanted song that is not finished or failed, and the playhead for it.
    fn target(&self) -> Option<(String, f64)> {
        let (list, at, failed) = { let s = self.sh.st.lock().unwrap(); (s.list.clone(), s.at, s.failed.clone()) };
        list.into_iter().enumerate()
            .find(|(_, id)| !failed.contains_key(id) && !ready(&self.dir, id))
            .map(|(i, id)| (id, if i == 0 { at } else { 0.0 }))
    }

    /// Makes the current song the wanted one, and tells the child what it must know.
    async fn reconcile(&mut self) {
        // finished, but the child's last line has not arrived yet: close the song the normal way
        if self.cur.as_ref().is_some_and(|c| ready(&self.dir, &c.id)) {
            if let Some(c) = self.cur.as_mut() { c.run = 0; }
            self.complete().await;
        }
        let want = self.target();
        if self.cur.as_ref().is_some_and(|c| Some(&c.id) != want.as_ref().map(|w| &w.0)) { self.abandon().await; }
        if let Some((id, at)) = want {
            if self.cur.is_none() {
                self.count += 1;
                let (pcm, stop) = (self.dir.join(format!("{id}.{}.pcm", self.count)), Arc::new(Notify::new()));
                let decoding = self.be.decode(id.clone(), pcm.clone(), stop.clone());
                self.sh.st.lock().unwrap().working = Some(id.clone());
                self.cur = Some(Cur { id, pcm, decoding: Some(decoding), stop, decoded: false, run: 0, retried: false, at, last: Instant::now() });
            }
            if self.child.is_none() && self.spawning.is_none() { self.spawning = Some(self.be.spawn()); }
            if let (Some(c), Some(l)) = (self.cur.as_mut(), self.child.as_ref()) {
                if c.decoded && c.run == 0 {
                    self.count += 1;
                    (c.run, c.at, c.last) = (self.count, at, Instant::now());
                    l.send(json!({ "open": c.id, "run": c.run, "pcm": c.pcm.display().to_string(), "wav": wav(&self.dir, &c.id).display().to_string(), "at": at }));
                } else if c.run > 0 && c.at != at {
                    c.at = at;
                    l.send(json!({ "at": at }));
                }
            }
        }
        self.idle_since = if self.cur.is_none() && self.child.is_some() { self.idle_since.or(Some(Instant::now())) } else { None };
    }

    async fn wait(&mut self) -> Out {
        let timer = match &self.cur {
            Some(c) if c.run > 0 => Some(c.last + self.t.chunk),
            Some(_) => None,
            None => self.idle_since.map(|t| t + self.t.idle),
        };
        let Self { sh, child, spawning, cur, .. } = self;
        tokio::select! {
            _ = sh.wake.notified() => Out::Wake,
            r = async { match cur.as_mut().and_then(|c| c.decoding.as_mut()) { Some(f) => f.await, None => std::future::pending().await } } => Out::Decoded(r),
            r = async { match spawning.as_mut() { Some(f) => f.await, None => std::future::pending().await } } => Out::Spawned(r),
            e = async { match child.as_mut() { Some(l) => l.rx.recv().await, None => std::future::pending().await } } => Out::Event(e),
            _ = async { match timer { Some(t) => tokio::time::sleep_until(t).await, None => std::future::pending().await } } => Out::Timer,
        }
    }

    async fn decoded(&mut self, r: Result<(), String>) {
        let Some(c) = self.cur.as_mut() else { return };
        c.decoding = None;
        match r { Ok(()) => c.decoded = true, Err(e) => self.fail(e).await }
    }

    async fn spawned(&mut self, r: Result<Link, String>) {
        self.spawning = None;
        match r {
            Ok(l) => self.child = Some(l),
            Err(e) if self.cur.is_some() => self.fail(e).await,
            Err(e) => eprintln!("[vocals] {e}"),
        }
    }

    async fn line(&mut self, v: Value) {
        if let Some(m) = v["fatal"].as_str() { // it exits by itself, and would fail the same way again
            if let Some(l) = self.child.take() { l.kill().await; }
            return self.fail(m.into()).await;
        }
        let Some(c) = self.cur.as_mut().filter(|c| v["run"] == c.run) else { return }; // not about this open: stale
        c.last = Instant::now();
        // after either, the child has dropped the song itself
        if let Some(e) = v["error"].as_str() { c.run = 0; return self.fail(e.into()).await; }
        if v["ready"] == true { c.run = 0; return self.complete().await; }
        let (done, of) = (v["done"].as_f64().unwrap_or(0.0), v["of"].as_f64().unwrap_or(1.0).max(1.0));
        let (end, at) = (v["end"].as_f64().unwrap_or(0.0), c.at);
        let at = at.min(end);
        // playable once the finished span holds the playhead and reaches a whole segment past it, or the end
        let live = match (v["from"].as_f64(), v["to"].as_f64()) {
            (Some(from), Some(to)) => from <= at && at <= to && (to >= at + dsp::STEP as f64 / dsp::SAMPLE_RATE as f64 || to >= end),
            _ => false,
        };
        let mut s = self.sh.st.lock().unwrap();
        s.progress.insert(c.id.clone(), (done / of) as f32);
        if live { s.live.insert(c.id.clone()); }
    }

    /// The child exited, hung, or never started. The song gets one more try.
    async fn child_lost(&mut self, msg: String) {
        if let Some(l) = self.child.take() { l.kill().await; }
        let Some(c) = self.cur.as_mut() else { return };
        if c.retried { return self.fail(msg).await; }
        (c.retried, c.run) = (true, 0); // the next pass starts a new child and opens the song again
    }

    async fn timer(&mut self) {
        if self.cur.as_ref().is_some_and(|c| c.run > 0) {
            self.child_lost("vocal removal stopped responding".into()).await;
        } else if self.cur.is_none() {
            if let Some(l) = self.child.take() { l.kill().await; } // gives the GPU memory back
            self.idle_since = None;
        }
    }

    /// Drops the current song, stopping its decode and telling the child.
    async fn abandon(&mut self) -> Option<Cur> {
        let mut c = self.cur.take()?;
        if let Some(f) = c.decoding.take() { c.stop.notify_one(); let _ = f.await; }
        if c.run > 0 { if let Some(l) = &self.child { l.send(json!({ "stop": true })); } }
        self.sh.st.lock().unwrap().working = None;
        remove_file(c.pcm.clone()).await;
        Some(c)
    }

    async fn fail(&mut self, msg: String) {
        let Some(c) = self.abandon().await else { return };
        eprintln!("[vocals] {}: {msg}", c.id);
        let mut s = self.sh.st.lock().unwrap();
        s.live.remove(&c.id);
        s.failed.insert(c.id, msg);
    }

    async fn complete(&mut self) {
        let Some(id) = self.cur.as_ref().map(|c| c.id.clone()) else { return };
        if !ready(&self.dir, &id) { return self.fail("the instrumental file is missing".into()).await; }
        self.abandon().await;
        let keep = {
            let mut s = self.sh.st.lock().unwrap();
            s.progress.remove(&id);
            s.live.remove(&id);
            [Some(id), s.list.first().cloned()].into_iter().flatten().collect::<Vec<_>>()
        };
        let dir = self.dir.clone();
        let _ = tokio::task::spawn_blocking(move || evict(&dir, &keep, CACHE_BYTES)).await;
    }

    async fn close(&mut self) {
        self.abandon().await;
        self.spawning = None;
        if let Some(l) = self.child.take() { l.kill().await; }
    }
}

async fn remove_file(p: PathBuf) { let _ = tokio::task::spawn_blocking(move || fs::remove_file(p)).await; }

/// Download once, resuming a partial file. Windows ships curl, so no HTTP client is added.
async fn ensure_model(dir: &Path) -> Result<PathBuf, String> {
    let model = dir.join(MODEL_FILE);
    if model.is_file() { return Ok(model); }
    let part = model.with_extension("part");
    if fs::metadata(&part).map_or(0, |m| m.len()) != MODEL_BYTES {
        let curl = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or("C:\\Windows".into())).join("System32\\curl.exe");
        let status = Command::new(curl)
            .args(["--fail", "--location", "--silent", "--continue-at", "-", "--speed-limit", "1000", "--speed-time", "60", "--output"])
            .arg(&part).arg(MODEL_URL)
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
            .creation_flags(HIDDEN_LOW_PRIORITY).kill_on_drop(true)
            .status().await.map_err(|e| format!("cannot start curl: {e}"))?;
        if !status.success() { return Err(format!("model download failed ({status})")); }
    }
    let p = part.clone();
    let hash = tokio::task::spawn_blocking(move || sha256(&p)).await.map_err(|e| e.to_string())??;
    if hash != MODEL_SHA256 {
        let _ = fs::remove_file(&part);
        return Err("model download was corrupted".into());
    }
    fs::rename(&part, &model).map_err(|e| e.to_string())?;
    Ok(model)
}

fn sha256(p: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    let mut f = fs::File::open(p).map_err(|e| e.to_string())?;
    let mut buf = vec![0; 1 << 20];
    loop {
        match f.read(&mut buf).map_err(|e| e.to_string())? { 0 => break, n => h.update(&buf[..n]) }
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// The bundled mpv resolves, decodes and resamples the same stream it would play, so both versions line up.
async fn decode(mpv: PathBuf, ytdlp: PathBuf, id: String, pcm: PathBuf, stop: Arc<Notify>) -> Result<(), String> {
    let mut child = Command::new(mpv)
        .args(["--no-config", "--no-video", "--no-terminal", "--ytdl-format=bestaudio", "--ao=pcm", "--ao-pcm-waveheader=no",
               "--audio-format=float", "--audio-channels=stereo"])
        .arg(format!("--audio-samplerate={}", dsp::SAMPLE_RATE))
        .arg(format!("--length={}", MAX_SECONDS + 1))
        .arg(format!("--ao-pcm-file={}", pcm.display()))
        .arg(format!("--script-opts=ytdl_hook-ytdl_path={}", ytdlp.display()))
        .arg(format!("https://www.youtube.com/watch?v={id}"))
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .creation_flags(HIDDEN_LOW_PRIORITY).kill_on_drop(true)
        .spawn().map_err(|e| format!("cannot start mpv: {e}"))?;
    let waited = tokio::select! {
        r = timeout(Duration::from_secs(180), child.wait()) => Some(r),
        _ = stop.notified() => None,
    };
    let status = match waited {
        Some(Ok(r)) => r.map_err(|e| format!("cannot start mpv: {e}"))?,
        other => { // gone before this returns: the updater and the cache cleanup need the files free
            let _ = child.kill().await;
            return Err(if other.is_none() { "stopped" } else { "loading the song took too long" }.into());
        }
    };
    let seconds = fs::metadata(&pcm).map_or(0, |m| m.len()) / (dsp::SAMPLE_RATE as u64 * 8);
    if !status.success() || seconds == 0 { return Err("could not load the song".into()); }
    if seconds > MAX_SECONDS { return Err("longer than 15 minutes".into()); }
    Ok(())
}

fn files(dir: &Path, exts: &[&str]) -> Vec<(PathBuf, fs::Metadata)> {
    fs::read_dir(dir).into_iter().flatten().flatten()
        .filter(|e| e.path().extension().and_then(|x| x.to_str()).is_some_and(|x| exts.contains(&x)))
        .filter_map(|e| Some((e.path(), e.metadata().ok()?)))
        .collect()
}

/// At startup: what a killed run left. An instrumental without its `.ok` is unfinished, and nothing is playing yet.
fn cleanup(dir: &Path) {
    for (p, _) in files(dir, &["pcm", "tmp"]) { let _ = fs::remove_file(p); }
    for (p, _) in files(dir, &["wav"]) { if !p.with_extension("ok").is_file() { let _ = fs::remove_file(p); } }
    for (p, _) in files(dir, &["ok"]) { if !p.with_extension("wav").is_file() { let _ = fs::remove_file(p); } }
}

/// Deletes the least recently played instrumentals (both files) above `max` bytes, never those of the songs in `keep`.
fn evict(dir: &Path, keep: &[String], max: u64) {
    let mut all = files(dir, &["wav"]);
    all.sort_by_key(|(_, m)| m.modified().ok());
    let mut total: u64 = all.iter().map(|(_, m)| m.len()).sum();
    for (p, m) in all {
        if total <= max { return; }
        if keep.iter().any(|id| p == wav(dir, id)) { continue; }
        // a file mpv is playing cannot be deleted on Windows; it goes next time
        if fs::remove_file(&p).is_ok() { total -= m.len(); let _ = fs::remove_file(p.with_extension("ok")); }
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
    use tokio::sync::Semaphore;

    const A: &str = "aaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbb";
    const C: &str = "ccccccccccc";

    fn tmp() -> PathBuf {
        static N: AtomicUsize = AtomicUsize::new(0);
        let d = std::env::temp_dir().join(format!("kc-vocals-{}-{}", std::process::id(), N.fetch_add(1, SeqCst)));
        fs::create_dir_all(&d).unwrap();
        d
    }

    // ---- child side ----

    /// A model that is not the identity, so a wrong chunk shows.
    fn half(s: Vec<f32>) -> Result<Vec<f32>, String> { Ok(s.into_iter().map(|v| v * 0.5).collect()) }

    /// Two tones that fade in and out: a hard cut has energy in the DC bin, which is dropped on purpose.
    fn song(seconds: f32) -> Vec<f32> {
        let n = (seconds * dsp::SAMPLE_RATE as f32) as usize;
        (0..n).flat_map(|i| {
            let t = i as f32 / dsp::SAMPLE_RATE as f32;
            let fade = (std::f32::consts::PI * i as f32 / n as f32).sin();
            [440.0, 1234.0].map(|hz| 0.4 * fade * (t * hz * std::f32::consts::TAU).sin())
        }).collect()
    }

    fn write_pcm(dir: &Path, name: &str, mix: &[f32]) -> PathBuf {
        let p = dir.join(name);
        fs::write(&p, mix.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
        p
    }

    fn read_wav(p: &Path) -> Vec<f32> {
        fs::read(p).unwrap()[44..].chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
    }

    #[test]
    fn a_run_fills_the_file_from_the_playhead_and_ends_equal_to_the_whole_song() {
        let (d, mix) = (tmp(), song(10.0)); // 3 segments, 4 chunks
        let whole = dsp::remove_vocals(&mix, half, |_| {}).unwrap();
        let wav = d.join("a.wav");
        let mut run = Run::open("a".into(), 1, &write_pcm(&d, "a.pcm", &mix), &wav, 9.0).unwrap(); // in the last segment
        assert!(read_wav(&wav) == mix && !wav.with_extension("ok").exists()); // starts as the original
        let mut first = None;
        loop {
            let finished = run.step(&mut half).unwrap();
            first.get_or_insert_with(|| run.sep.chunks_done().to_vec());
            let file = read_wav(&wav);
            for (i, v) in file.iter().enumerate() { // a sample is the original, the result, or inside a fade at a segment edge
                let edge = (i / 2) % dsp::STEP;
                let near = edge < dsp::FADE || dsp::STEP - edge <= dsp::FADE;
                assert!(*v == mix[i] || *v == whole[i] || near, "sample {}", i / 2);
            }
            assert_eq!(finished, wav.with_extension("ok").exists()); // the marker comes with the last segment, not before
            if finished { assert!(file == whole); break; }
        }
        assert_eq!(first.unwrap(), [false, false, true, false]); // the playhead's chunk went first
    }

    #[test]
    fn reopening_keeps_the_finished_segments_in_the_file() {
        let (d, mix) = (tmp(), song(10.0));
        let (pcm, wav) = (write_pcm(&d, "a.pcm", &mix), d.join("a.wav"));
        let mut run = Run::open("a".into(), 1, &pcm, &wav, 0.0).unwrap();
        run.step(&mut half).unwrap();
        run.step(&mut half).unwrap(); // chunks 0 and 1: segment 0 is final
        let before = read_wav(&wav);
        drop(run);
        let mut run = Run::open("a".into(), 2, &pcm, &wav, 0.0).unwrap();
        assert!(read_wav(&wav) == before); // not truncated, nothing is rewritten with the original
        while !run.step(&mut half).unwrap() {}
        assert!(read_wav(&wav) == dsp::remove_vocals(&mix, half, |_| {}).unwrap());
    }

    #[test]
    fn a_stale_marker_is_removed_when_a_song_is_opened() {
        let (d, mix) = (tmp(), song(1.0));
        let wav = d.join("a.wav");
        fs::write(wav.with_extension("ok"), b"").unwrap();
        Run::open("a".into(), 1, &write_pcm(&d, "a.pcm", &mix), &wav, 0.0).unwrap();
        assert!(!wav.with_extension("ok").exists());
    }

    #[test]
    fn a_song_shorter_than_one_segment_and_bad_input() {
        let (d, mix) = (tmp(), song(1.0));
        let wav = d.join("a.wav");
        let mut run = Run::open("a".into(), 1, &write_pcm(&d, "a.pcm", &mix), &wav, 50.0).unwrap(); // `at` past the end
        let mut steps = 1;
        while !run.step(&mut half).unwrap() { steps += 1; }
        assert_eq!(steps, 2);
        assert!(read_wav(&wav) == dsp::remove_vocals(&mix, half, |_| {}).unwrap() && wav.with_extension("ok").exists());
        assert!(Run::open("a".into(), 1, &d.join("missing.pcm"), &wav, 0.0).is_err());
        assert!(Run::open("a".into(), 1, &write_pcm(&d, "e.pcm", &[]), &wav, 0.0).is_err());
        let mut bad = Run::open("a".into(), 1, &write_pcm(&d, "a.pcm", &mix), &d.join("b.wav"), 0.0).unwrap();
        assert!(bad.step(&mut |s: Vec<f32>| Ok(vec![f32::NAN; s.len()])).is_err());
    }

    struct Pipe(std::sync::mpsc::Receiver<Vec<u8>>, Vec<u8>);
    impl Read for Pipe {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if self.1.is_empty() { match self.0.recv() { Ok(v) => self.1 = v, Err(_) => return Ok(0) } }
            let n = buf.len().min(self.1.len());
            buf[..n].copy_from_slice(&self.1[..n]);
            self.1.drain(..n);
            Ok(n)
        }
    }
    #[derive(Clone, Default)]
    struct Sink(Arc<Mutex<Vec<u8>>>);
    impl Write for Sink {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> { self.0.lock().unwrap().extend(b); Ok(b.len()) }
        fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
    }

    /// `serve` on a thread, driven through a pipe like the real child: dropping `stdin` is the end of the input.
    struct Served { stdin: Option<std::sync::mpsc::Sender<Vec<u8>>>, out: Sink, thread: std::thread::JoinHandle<()> }
    impl Served {
        fn start(delay_ms: u64) -> Self {
            let (tx, rx) = std::sync::mpsc::channel();
            let out = Sink::default();
            let mut o = out.clone();
            let thread = std::thread::spawn(move || serve(std::io::BufReader::new(Pipe(rx, vec![])), &mut o, move |s| {
                std::thread::sleep(Duration::from_millis(delay_ms));
                half(s)
            }));
            Self { stdin: Some(tx), out, thread }
        }
        fn send(&self, v: Value) { self.stdin.as_ref().unwrap().send(format!("{v}\n").into_bytes()).unwrap(); }
        fn lines(&self) -> Vec<Value> {
            String::from_utf8(self.out.0.lock().unwrap().clone()).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
        }
        fn until(&self, what: &str, pred: impl Fn(&[Value]) -> bool) -> Vec<Value> {
            for _ in 0..4000 {
                let l = self.lines();
                if pred(&l) { return l; }
                std::thread::sleep(Duration::from_millis(5));
            }
            panic!("never saw {what}: {:?}", self.lines());
        }
        fn end(mut self) {
            self.stdin = None;
            for _ in 0..1000 { if self.thread.is_finished() { return; } std::thread::sleep(Duration::from_millis(5)); }
            panic!("serve did not exit when its input closed");
        }
    }
    fn is(l: &[Value], run: u64, key: &str) -> bool { l.iter().any(|v| v["run"] == run && !v[key].is_null()) }
    fn open(id: &str, run: u64, pcm: &Path, wav: &Path, at: f64) -> Value {
        json!({ "open": id, "run": run, "pcm": pcm.display().to_string(), "wav": wav.display().to_string(), "at": at })
    }

    #[test]
    fn the_child_serves_songs_one_after_another_and_exits_when_stdin_closes() {
        let (d, mix) = (tmp(), song(10.0));
        let whole = dsp::remove_vocals(&mix, half, |_| {}).unwrap();
        let (pcm, wav) = (write_pcm(&d, "a.pcm", &mix), d.join("a.wav"));
        let c = Served::start(0);
        c.send(open(A, 1, &pcm, &wav, 0.0));
        let l = c.until("ready", |l| is(l, 1, "ready"));
        assert!(l.iter().all(|v| v["run"] == 1 && v["id"] == A));
        let done: Vec<u64> = l.iter().filter_map(|v| v["done"].as_u64()).collect();
        assert!(done.windows(2).all(|w| w[0] <= w[1]) && done.first() == Some(&0) && done.last() == Some(&3), "{done:?}"); // 4 chunks, the last one ends in `ready`
        assert!(l.iter().any(|v| v["from"] == 0.0 && v["to"].as_f64() > Some(0.0) && v["end"] == 10.0)); // the finished span grows from the playhead
        assert!(read_wav(&wav) == whole && wav.with_extension("ok").exists());
        // a song that cannot be opened is an error for that song only
        c.send(open(B, 2, &d.join("missing.pcm"), &d.join("b.wav"), 0.0));
        let l = c.until("error", |l| l.iter().any(|v| v["run"] == 2 && v["error"].is_string()));
        assert_eq!(l.last().unwrap()["id"], B);
        c.send(open(C, 3, &pcm, &d.join("c.wav"), 0.0));
        c.until("ready", |l| is(l, 3, "ready"));
        c.end();
    }

    #[test]
    fn a_new_open_replaces_the_song_and_stop_drops_it() {
        let (d, mix) = (tmp(), song(10.0));
        let pcm = write_pcm(&d, "a.pcm", &mix);
        let c = Served::start(150);
        c.send(open(A, 1, &pcm, &d.join("a.wav"), 0.0));
        c.send(open(B, 2, &pcm, &d.join("b.wav"), 0.0)); // before any chunk ran
        let l = c.until("run 2 ready", |l| is(l, 2, "ready"));
        assert!(!l.iter().any(|v| v["run"] == 1 && v["done"].as_u64() > Some(0)), "the first song ran");
        assert!(!d.join("a.ok").exists());
        c.send(open(C, 3, &pcm, &d.join("c.wav"), 0.0));
        c.until("first line", |l| l.iter().any(|v| v["run"] == 3));
        c.send(json!({ "stop": true }));
        std::thread::sleep(Duration::from_millis(1000));
        let l = c.lines();
        assert!(!l.iter().any(|v| v["run"] == 3 && v["ready"] == true) && l.iter().filter(|v| v["run"] == 3).count() <= 3, "{l:?}");
        assert!(!d.join("c.ok").exists());
        c.end();
    }

    #[test]
    fn a_seek_makes_the_child_finish_the_playhead_first() {
        let (d, mix) = (tmp(), song(30.0)); // 8 segments, 9 chunks
        let c = Served::start(100);
        c.send(open(A, 1, &write_pcm(&d, "a.pcm", &mix), &d.join("a.wav"), 0.0));
        c.until("first line", |l| !l.is_empty());
        c.send(json!({ "at": 29.0 }));
        let l = c.until("the end finished", |l| l.iter().any(|v| v["to"].is_f64() && v["to"] == v["end"]));
        let hit = l.iter().find(|v| v["to"].is_f64() && v["to"] == v["end"]).unwrap();
        assert!(hit["done"].as_u64().unwrap() < 5 && hit["from"].as_f64().unwrap() >= 24.0, "{hit}"); // long before the song was done
        c.end();
    }

    // ---- parent side, against a fake child ----

    struct Ends { cmds: mpsc::UnboundedReceiver<String>, ev: mpsc::UnboundedSender<Event>, gone: Arc<AtomicBool> }

    fn fake_link() -> (Link, Ends) {
        let (tx, cmds) = mpsc::unbounded_channel();
        let (ev, rx) = mpsc::unbounded_channel();
        let (stop, stopped) = oneshot::channel();
        let gone = Arc::new(AtomicBool::new(false));
        let g = gone.clone();
        let task = tokio::spawn(async move { let _ = stopped.await; g.store(true, SeqCst); });
        (Link { tx, rx, stop: Some(stop), task }, Ends { cmds, ev, gone })
    }

    struct FakeInner {
        decodes: Mutex<Vec<String>>,
        gate: Arc<Semaphore>,
        ends: Mutex<Vec<Ends>>,
        spawn_error: Mutex<Option<String>>,
        decode_errors: Mutex<HashSet<String>>,
    }
    impl FakeInner {
        fn new() -> Self {
            Self { decodes: Default::default(), gate: Arc::new(Semaphore::new(0)), ends: Default::default(), spawn_error: Default::default(), decode_errors: Default::default() }
        }
    }
    struct Fake(Arc<FakeInner>);
    impl Backend for Fake {
        fn decode(&self, id: String, _pcm: PathBuf, stop: Arc<Notify>) -> Fut<Result<(), String>> {
            let i = self.0.clone();
            i.decodes.lock().unwrap().push(id.clone());
            Box::pin(async move {
                tokio::select! {
                    p = i.gate.acquire() => { p.unwrap().forget(); }
                    _ = stop.notified() => return Err("stopped".into()),
                }
                if i.decode_errors.lock().unwrap().contains(&id) { Err("no such video".into()) } else { Ok(()) }
            })
        }
        fn spawn(&self) -> Fut<Result<Link, String>> {
            let i = self.0.clone();
            Box::pin(async move {
                if let Some(e) = i.spawn_error.lock().unwrap().clone() { return Err(e); }
                let (link, ends) = fake_link();
                i.ends.lock().unwrap().push(ends);
                Ok(link)
            })
        }
    }

    struct H { v: Vocals, f: Arc<FakeInner>, dir: PathBuf }

    fn harness_with(chunk_ms: u64, idle_ms: u64) -> H {
        let (dir, f) = (tmp(), Arc::new(FakeInner::new()));
        let timing = Timing { chunk: Duration::from_millis(chunk_ms), idle: Duration::from_millis(idle_ms) };
        H { v: Vocals::with_backend(dir.clone(), Arc::new(Fake(f.clone())), timing), f, dir }
    }
    fn harness() -> H { harness_with(60_000, 60_000) }

    fn prog(run: u64, id: &str, done: u32, of: u32, end: f64, span: Option<(f64, f64)>) -> Value {
        let mut v = json!({ "run": run, "id": id, "done": done, "of": of, "end": end });
        if let Some((from, to)) = span { v["from"] = json!(from); v["to"] = json!(to); }
        v
    }

    impl H {
        fn poll(&self, ids: &[&str], at: Option<f64>) -> Value {
            let mut b = json!({ "videoIds": ids });
            if let Some(at) = at { b["at"] = json!(at); }
            self.v.handle(&b).unwrap()
        }
        fn permits(&self, n: usize) { self.f.gate.add_permits(n); }
        async fn until(&self, ids: &[&str], id: &str, state: &str) -> Value {
            for _ in 0..400 {
                let r = self.poll(ids, None);
                if r["songs"][id]["state"] == state { return r; }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            panic!("{id} never became {state}: {}", self.poll(ids, None));
        }
        /// The next line the worker sent to child `n`.
        async fn cmd(&self, n: usize) -> Value {
            for _ in 0..600 {
                if let Some(e) = self.f.ends.lock().unwrap().get_mut(n) {
                    if let Ok(l) = e.cmds.try_recv() { return serde_json::from_str(&l).unwrap(); }
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            panic!("child {n} got no command");
        }
        fn say(&self, n: usize, v: Value) { let _ = self.f.ends.lock().unwrap()[n].ev.send(Event::Line(v)); }
        fn exit(&self, n: usize, msg: &str) { let _ = self.f.ends.lock().unwrap()[n].ev.send(Event::Exited(msg.into())); }
        fn gone(&self, n: usize) -> bool { self.f.ends.lock().unwrap().get(n).is_some_and(|e| e.gone.load(SeqCst)) }
        fn children(&self) -> usize { self.f.ends.lock().unwrap().len() }
        fn decodes(&self) -> Vec<String> { self.f.decodes.lock().unwrap().clone() }
        /// What the real child leaves behind for a finished song.
        fn finish(&self, id: &str, n: usize, run: u64) {
            fs::write(wav(&self.dir, id), b"x").unwrap();
            fs::write(wav(&self.dir, id).with_extension("ok"), b"").unwrap();
            self.say(n, json!({ "run": run, "id": id, "ready": true }));
        }
    }

    #[tokio::test]
    async fn rejects_bad_input() {
        let h = harness();
        for b in [json!({}), json!({ "videoIds": "x" }), json!({ "videoIds": ["../../evil"] }), json!({ "videoIds": [1] }),
                  json!({ "videoIds": [A, A, A, A, A, A] }), json!({ "videoIds": [A], "at": -1 }), json!({ "videoIds": [A], "at": "3" })] {
            assert!(h.v.handle(&b).is_err(), "{b}");
        }
        assert!(h.decodes().is_empty());
        assert!(h.v.handle(&json!({ "videoIds": [A], "at": 12.5 })).is_ok());
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn songs_are_made_in_list_order_and_a_failure_does_not_stop_the_rest() {
        let h = harness();
        h.permits(10);
        let ids = [A, B, C];
        let r = h.poll(&ids, None);
        assert_eq!(r["songs"][B]["state"], "queued");
        assert_eq!(r["modelProgress"], 0.0);
        let o = h.cmd(0).await;
        assert_eq!(h.until(&ids, A, "working").await["songs"][B]["state"], "queued");
        assert!(o["open"] == A && o["at"] == 0.0);
        h.finish(A, 0, o["run"].as_u64().unwrap());
        h.until(&ids, A, "ready").await;
        let o = h.cmd(0).await;
        assert_eq!(o["open"], B);
        h.say(0, json!({ "run": o["run"], "id": B, "error": "boom" }));
        let r = h.until(&ids, B, "failed").await;
        assert_eq!(r["songs"][B], json!({ "state": "failed", "error": "boom" }));
        let o = h.cmd(0).await;
        assert_eq!(o["open"], C);
        h.finish(C, 0, o["run"].as_u64().unwrap());
        h.until(&ids, C, "ready").await;
        assert_eq!(h.decodes(), [A, B, C]);
        assert_eq!(h.children(), 1); // one child for all of them
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn polling_again_changes_nothing() {
        let h = harness();
        h.permits(10);
        h.poll(&[A, B], None);
        let first = h.cmd(0).await;
        for _ in 0..20 { h.poll(&[A, B], None); tokio::time::sleep(Duration::from_millis(2)).await; }
        assert_eq!(h.decodes(), [A]);
        assert!(h.f.ends.lock().unwrap()[0].cmds.try_recv().is_err(), "a second command went out");
        assert_eq!(first["open"], A);
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn a_new_first_id_preempts_and_stale_lines_of_the_old_open_are_ignored() {
        let h = harness();
        h.permits(10);
        h.poll(&[A, B], None);
        let a1 = h.cmd(0).await;
        h.poll(&[C, A, B], None); // C is playing now
        assert_eq!(h.cmd(0).await, json!({ "stop": true }));
        let c = h.cmd(0).await;
        assert_eq!(c["open"], C);
        // a line of A's first open that was already on its way
        h.say(0, prog(a1["run"].as_u64().unwrap(), A, 3, 4, 10.0, Some((0.0, 10.0))));
        h.finish(C, 0, c["run"].as_u64().unwrap());
        h.until(&[C, A, B], C, "ready").await;
        let a2 = h.cmd(0).await;
        assert_eq!(a2["open"], A);
        assert_eq!(h.poll(&[C, A, B], None)["songs"][A], json!({ "state": "working", "progress": 0.0 })); // not credited with the stale progress
        assert_ne!(a2["run"], a1["run"]); // the same id opened again is a different run
        h.say(0, json!({ "run": a1["run"], "id": A, "ready": true }));
        h.say(0, prog(a1["run"].as_u64().unwrap(), A, 4, 4, 10.0, Some((0.0, 10.0))));
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert_eq!(h.poll(&[C, A, B], None)["songs"][A], json!({ "state": "working", "progress": 0.0 }));
        assert_eq!(h.decodes(), [A, C, A]); // the preempted song is decoded again later
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn the_playhead_goes_to_the_first_id_only() {
        let h = harness();
        h.permits(10);
        h.poll(&[A, B], Some(7.5));
        let a = h.cmd(0).await;
        assert_eq!((a["open"].as_str(), a["at"].as_f64()), (Some(A), Some(7.5)));
        h.poll(&[A, B], Some(20.0));
        assert_eq!(h.cmd(0).await, json!({ "at": 20.0 }));
        h.finish(A, 0, a["run"].as_u64().unwrap());
        h.until(&[A, B], A, "ready").await;
        let b = h.cmd(0).await;
        assert_eq!((b["open"].as_str(), b["at"].as_f64()), (Some(B), Some(0.0)));
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn live_means_the_finished_span_holds_the_playhead_and_a_whole_segment_more() {
        let h = harness();
        h.permits(10);
        h.poll(&[A], Some(30.0));
        let run = h.cmd(0).await["run"].as_u64().unwrap();
        fs::write(h.v.file(A), b"x").unwrap();
        let play = h.v.playable_fn();
        for (span, live) in [(None, false), (Some((28.0, 31.0)), false), (Some((0.0, 4.0)), false), (Some((28.0, 33.9)), false),
                             (Some((40.0, 50.0)), false), (Some((26.0, 34.0)), true)] {
            h.say(0, prog(run, A, 2, 9, 100.0, span));
            tokio::time::sleep(Duration::from_millis(40)).await;
            let r = h.poll(&[A], Some(30.0));
            assert_eq!(r["songs"][A]["state"], if live { "live" } else { "working" }, "{span:?}");
            assert_eq!(play(A).is_some(), live, "{span:?}"); // a partial file is not playable until it is live
        }
        // a seek into the unfinished part does not take it back
        h.poll(&[A], Some(80.0));
        assert_eq!(h.cmd(0).await, json!({ "at": 80.0 }));
        h.say(0, prog(run, A, 3, 9, 100.0, Some((26.0, 34.0))));
        tokio::time::sleep(Duration::from_millis(40)).await;
        let r = h.poll(&[A], Some(80.0));
        assert!(r["songs"][A]["state"] == "live" && r["songs"][A]["progress"].as_f64().unwrap() > 0.3, "{r}");
        assert!(play(A).is_some() && play("zzzzzzzzzzz").is_none() && play("../../x").is_none());
        // dropped from the list, it is forgotten
        h.poll(&[], None);
        assert!(play(A).is_none());
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn live_at_the_end_of_the_song_and_when_the_playhead_is_past_it() {
        let h = harness();
        h.permits(10);
        h.poll(&[B], Some(500.0));
        let run = h.cmd(0).await["run"].as_u64().unwrap();
        fs::write(h.v.file(B), b"x").unwrap(); // the child creates it when it opens the song
        h.say(0, prog(run, B, 1, 4, 10.0, Some((4.0, 8.0))));
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert_eq!(h.poll(&[B], Some(500.0))["songs"][B]["state"], "working");
        h.say(0, prog(run, B, 2, 4, 10.0, Some((4.0, 10.0))));
        for _ in 0..200 { if h.poll(&[B], Some(500.0))["songs"][B]["state"] == "live" { break; } tokio::time::sleep(Duration::from_millis(5)).await; }
        assert_eq!(h.poll(&[B], Some(500.0))["songs"][B]["state"], "live");
        h.finish(B, 0, run);
        let r = h.until(&[B], B, "ready").await;
        assert!(r["songs"][B].get("progress").is_none());
        let play = h.v.playable_fn();
        assert!(play(B).is_some());
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn a_crash_restarts_the_song_once_then_fails_it_and_goes_on() {
        let h = harness();
        h.permits(10);
        let ids = [A, B];
        h.poll(&ids, None);
        let o1 = h.cmd(0).await;
        h.exit(0, "boom");
        let o2 = h.cmd(1).await; // a new child, the same song
        assert_eq!(o2["open"], A);
        assert_ne!(o1["run"], o2["run"]);
        assert!(h.gone(0));
        h.exit(1, "boom again");
        let r = h.until(&ids, A, "failed").await;
        assert_eq!(r["songs"][A]["error"], "boom again");
        let o3 = h.cmd(2).await;
        assert_eq!(o3["open"], B);
        h.finish(B, 2, o3["run"].as_u64().unwrap());
        h.until(&ids, B, "ready").await;
        assert_eq!(h.decodes(), [A, B]); // the retry did not decode again
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn a_dropped_failure_is_retried_when_asked_for_again() {
        let h = harness();
        h.permits(10);
        h.poll(&[A], None);
        let o = h.cmd(0).await;
        h.say(0, json!({ "run": o["run"], "id": A, "error": "boom" }));
        h.until(&[A], A, "failed").await;
        assert_eq!(h.poll(&[A], None)["songs"][A]["state"], "failed"); // asking again with the same list does not retry
        h.poll(&[], None);
        h.poll(&[A], None);
        assert_eq!(h.cmd(0).await["open"], A);
        assert_eq!(h.decodes(), [A, A]);
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn a_fatal_child_fails_the_song_without_a_restart() {
        let h = harness();
        h.permits(10);
        h.poll(&[A], None);
        h.cmd(0).await;
        h.say(0, json!({ "fatal": "needs the Microsoft Visual C++ runtime" }));
        let r = h.until(&[A], A, "failed").await;
        assert_eq!(r["songs"][A]["error"], "needs the Microsoft Visual C++ runtime");
        assert!(h.gone(0));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(h.children(), 1);
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn a_decode_or_start_failure_fails_only_that_song() {
        let h = harness();
        h.permits(10);
        h.f.decode_errors.lock().unwrap().insert(A.into());
        h.poll(&[A, B], None);
        let r = h.until(&[A, B], A, "failed").await;
        assert_eq!(r["songs"][A]["error"], "no such video");
        assert_eq!(h.cmd(0).await["open"], B); // the child that started for A is used for B
        h.v.shutdown().await;

        let h = harness();
        h.permits(10);
        *h.f.spawn_error.lock().unwrap() = Some("model download failed".into());
        h.poll(&[A], None);
        let r = h.until(&[A], A, "failed").await;
        assert_eq!(r["songs"][A]["error"], "model download failed");
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn an_idle_child_is_stopped_and_started_again_when_needed() {
        let h = harness_with(60_000, 80);
        h.permits(10);
        h.poll(&[A], None);
        let o = h.cmd(0).await;
        h.finish(A, 0, o["run"].as_u64().unwrap());
        h.until(&[A], A, "ready").await;
        for _ in 0..100 { if h.gone(0) { break; } h.poll(&[A], None); tokio::time::sleep(Duration::from_millis(10)).await; } // the polling does not keep it up
        assert!(h.gone(0));
        h.poll(&[A, B], None);
        assert_eq!(h.cmd(1).await["open"], B);
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn the_stuck_timeout_counts_from_the_last_line_not_from_the_start_of_the_song() {
        let h = harness_with(250, 60_000);
        h.permits(10);
        h.poll(&[A], None);
        let run = h.cmd(0).await["run"].as_u64().unwrap();
        for i in 0..10 { // 600 ms, more than twice the limit, but never 250 ms of silence
            h.say(0, prog(run, A, i, 20, 100.0, None));
            tokio::time::sleep(Duration::from_millis(60)).await;
        }
        assert!(!h.gone(0));
        assert_eq!(h.poll(&[A], None)["songs"][A]["state"], "working");
        let o = h.cmd(1).await; // then it goes quiet: killed, and one more try
        assert_eq!(o["open"], A);
        assert!(h.gone(0));
        let r = h.until(&[A], A, "failed").await;
        assert_eq!(r["songs"][A]["error"], "vocal removal stopped responding");
        assert!(h.gone(1));
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn shutdown_waits_for_the_child_and_nothing_starts_afterwards() {
        let h = harness();
        h.permits(10);
        h.poll(&[A], None);
        h.cmd(0).await;
        timeout(Duration::from_secs(2), h.v.shutdown()).await.unwrap();
        assert!(h.gone(0));
        h.poll(&[B], None);
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert_eq!(h.children(), 1);
        assert_eq!(h.decodes(), [A]);
        h.v.shutdown().await; // twice is fine
    }

    #[tokio::test]
    async fn shutdown_stops_a_decode_in_progress() {
        let h = harness(); // no permits: the decode never finishes by itself
        h.poll(&[A], None);
        timeout(Duration::from_secs(2), h.v.shutdown()).await.unwrap();
        assert!(!h.v.file(A).exists());
    }

    #[test]
    fn startup_removes_what_a_killed_run_left() {
        let d = tmp();
        for n in ["a.wav", "a.ok", "b.wav", "c.1.pcm", "d.tmp", "e.ok", MODEL_FILE] { fs::write(d.join(n), b"x").unwrap(); }
        cleanup(&d);
        let mut left: Vec<String> = fs::read_dir(&d).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left, ["a.ok", "a.wav", MODEL_FILE]);
    }

    #[test]
    fn evicts_oldest_first_both_files_and_never_a_kept_song() {
        let d = tmp();
        for (i, n) in ["a", "b", "c", "d"].iter().enumerate() {
            let p = d.join(format!("{n}.wav"));
            fs::write(&p, [0u8; 10]).unwrap();
            fs::write(p.with_extension("ok"), b"").unwrap();
            let when = std::time::UNIX_EPOCH + Duration::from_secs(1000 + i as u64);
            fs::File::options().write(true).open(&p).unwrap().set_modified(when).unwrap();
        }
        fs::write(d.join(MODEL_FILE), [0u8; 99]).unwrap();
        evict(&d, &["a".into()], 20);
        assert!(d.join("a.wav").exists() && d.join("a.ok").exists()); // kept, though the oldest
        assert!(!d.join("b.wav").exists() && !d.join("b.ok").exists() && !d.join("c.wav").exists());
        assert!(d.join("d.wav").exists() && d.join(MODEL_FILE).exists());
    }

    #[test]
    fn wav_header_matches_the_data() {
        let p = tmp().join("t.wav");
        write_wav(&p, &[0.5, -0.5]).unwrap();
        let b = fs::read(&p).unwrap();
        assert_eq!(b.len(), 52);
        assert_eq!((&b[..4], &b[8..16], b[20], b[22], b[34]), (&b"RIFF"[..], &b"WAVEfmt "[..], 3, 2, 32));
        assert_eq!(u32::from_le_bytes(b[40..44].try_into().unwrap()), 8);
        assert_eq!(f32::from_le_bytes(b[44..48].try_into().unwrap()), 0.5);
    }

    // ---- real model, real exe, real mpv/yt-dlp. cargo test real_ -- --ignored --nocapture ----
    // KC_VOCALS_EXE: the release exe. KC_REAL_OUT: a folder with mel_patched.onnx, yt.f32 (decoded song) and rel.wav
    // (the whole-song result). KC_MPV / KC_YTDLP for the last test. Silent: nothing here plays audio.

    fn real_out() -> PathBuf { std::env::var_os("KC_REAL_OUT").expect("KC_REAL_OUT").into() }

    fn live(v: &Value, at: f64) -> bool {
        let (end, at) = (v["end"].as_f64().unwrap(), at.min(v["end"].as_f64().unwrap()));
        matches!((v["from"].as_f64(), v["to"].as_f64()), (Some(f), Some(t)) if f <= at && at <= t && (t >= at + 4.0 || t >= end))
    }

    #[test]
    #[ignore]
    fn real_child_streams_and_matches_the_whole_song() {
        use std::io::BufRead;
        let (out, exe, d) = (real_out(), std::env::var("KC_VOCALS_EXE").expect("KC_VOCALS_EXE"), tmp());
        let wav = d.join("yt.wav");
        let t0 = std::time::Instant::now();
        let mut child = std::process::Command::new(exe).arg("--separate-serve").arg(out.join("mel_patched.onnx"))
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit()).spawn().unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let stdout = child.stdout.take().unwrap();
        std::thread::spawn(move || for l in std::io::BufReader::new(stdout).lines().map_while(Result::ok) { let _ = tx.send((t0.elapsed(), l)); });
        let mut send = |v: Value| { writeln!(stdin, "{v}").unwrap(); stdin.flush().unwrap(); };
        send(open("dQw4w9WgXcQ", 1, &out.join("yt.f32"), &wav, 0.0));
        let (mut first_line, mut live0, mut seek_at, mut live_seek, mut ready) = (None, None, None, None, None);
        let mut end = 0.0;
        while let Ok((t, l)) = rx.recv_timeout(Duration::from_secs(120)) {
            let v: Value = serde_json::from_str(&l).unwrap();
            assert!(v["error"].is_null() && v["fatal"].is_null(), "{l}");
            first_line.get_or_insert(t);
            end = v["end"].as_f64().unwrap_or(end);
            if v["ready"] == true { ready = Some(t); break; }
            if live0.is_none() && live(&v, 0.0) { live0 = Some(t); }
            if let Some(a) = seek_at { if live_seek.is_none() && live(&v, 0.6 * end) { live_seek = Some(t - a); } }
            if seek_at.is_none() && live0.is_some_and(|l| t > l + Duration::from_secs(5)) { // 5 s after it became live
                seek_at = Some(t);
                send(json!({ "at": 0.6 * end }));
            }
        }
        drop(stdin);
        let status = child.wait().unwrap(); // closing stdin ends the child
        let (got, want) = (read_wav(&wav), read_wav(&out.join("rel.wav")));
        assert_eq!(got.len(), want.len());
        let (num, den) = got.iter().zip(&want).fold((0f64, 0f64), |(n, d), (a, b)| (n + ((a - b) as f64).powi(2), d + (*b as f64).powi(2)));
        println!("first line {:?}, first live {:?}, seek to 60% ({:.1}s) live after {:?}, ready {:?}, child exit {status}", first_line, live0, 0.6 * end, live_seek, ready);
        println!("finished file vs rel.wav: {:.1} dB", 10.0 * (num / den).log10());
        assert!(live0.is_some() && live_seek.is_some() && ready.is_some() && wav.with_extension("ok").exists());
        assert!(10.0 * (num / den).log10() < -60.0);
    }

    #[tokio::test]
    #[ignore]
    async fn real_cold_song_through_the_parent() {
        let (out, dir) = (real_out(), tmp());
        let _ = fs::hard_link(out.join("mel_patched.onnx"), dir.join(MODEL_FILE)).or_else(|_| fs::copy(out.join("mel_patched.onnx"), dir.join(MODEL_FILE)).map(|_| ()));
        let bin = |var: &str| PathBuf::from(std::env::var(var).unwrap_or_else(|_| panic!("{var}")));
        let v = Vocals::new(dir.clone(), bin("KC_MPV"), bin("KC_YTDLP"));
        let id = "dQw4w9WgXcQ";
        let t0 = std::time::Instant::now();
        let (mut live_at, mut ready_at) = (None, None);
        while t0.elapsed() < Duration::from_secs(300) {
            let r = v.handle(&json!({ "videoIds": [id], "at": 0 })).unwrap();
            match r["songs"][id]["state"].as_str().unwrap() {
                "live" => { live_at.get_or_insert(t0.elapsed()); }
                "ready" => { ready_at = Some(t0.elapsed()); break; }
                "failed" => panic!("{r}"),
                _ => {}
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        println!("request to live {:?}, to ready {:?}", live_at, ready_at);
        assert!(v.playable_fn()(id).is_some());
        v.shutdown().await;
        assert!(live_at.is_some() && ready_at.is_some());
    }
}
