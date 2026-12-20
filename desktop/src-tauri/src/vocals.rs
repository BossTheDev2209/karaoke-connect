//! Vocal removal: a small job queue, the model download, and the child process that runs the model.
//! The model runs in a child (`--separate`) so a GPU driver crash cannot take the app down
//! and the GPU memory is released after every song.
use crate::{dsp, mpv::valid_video_id};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::future::Future;
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::time::timeout;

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

type Progress = Arc<dyn Fn(f32) + Send + Sync>;
type Job = Pin<Box<dyn Future<Output = Result<(), String>> + Send>>;
/// Produces `<dir>/<id>.wav`. Replaced by a fake in tests.
type Engine = Box<dyn Fn(String, Progress) -> Job + Send + Sync>;

#[derive(Default)]
struct State {
    queue: VecDeque<String>,
    running: Option<(String, f32)>,
    failed: HashMap<String, String>,
    task: Option<tokio::task::JoinHandle<()>>,
}

pub struct Vocals { dir: PathBuf, state: Arc<Mutex<State>>, engine: Arc<Engine> }

impl Vocals {
    pub fn new(dir: PathBuf, mpv: PathBuf, ytdlp: PathBuf) -> Self {
        let _ = fs::create_dir_all(&dir);
        for f in files(&dir, &["pcm", "tmp"]) { let _ = fs::remove_file(f.0); } // left by a killed run
        let d = dir.clone();
        Self::with_engine(dir, Box::new(move |id, progress| {
            Box::pin(make_instrumental(d.clone(), mpv.clone(), ytdlp.clone(), id, progress))
        }))
    }

    fn with_engine(dir: PathBuf, engine: Engine) -> Self {
        Self { dir, state: Default::default(), engine: Arc::new(engine) }
    }

    /// `POST /vocals {videoIds}`: the songs wanted now, most urgent first. Replaces the previous list
    /// and returns the state of each, so the site calls it repeatedly as its status poll.
    pub fn handle(&self, body: &Value) -> Result<Value, String> {
        let ids = body["videoIds"].as_array().ok_or("videoIds must be an array")?.iter()
            .map(|v| v.as_str().filter(|s| valid_video_id(s)).map(String::from).ok_or("invalid YouTube video id"))
            .collect::<Result<Vec<_>, _>>()?;
        if ids.len() > MAX_IDS { return Err(format!("at most {MAX_IDS} videoIds")); }

        let mut s = self.state.lock().unwrap();
        s.failed.retain(|id, _| ids.contains(id)); // asking again later retries
        let running = s.running.as_ref().map(|r| r.0.clone());
        s.queue = ids.iter()
            .filter(|id| !self.file(id).is_file() && !s.failed.contains_key(*id) && running.as_ref() != Some(*id))
            .cloned().collect();
        if running.is_none() && !s.queue.is_empty() {
            s.running = s.queue.pop_front().map(|id| (id, 0.0));
            s.task = Some(tokio::spawn(work(self.state.clone(), self.engine.clone())));
        }
        let songs: serde_json::Map<String, Value> = ids.iter().map(|id| {
            let v = if let Some((_, p)) = s.running.as_ref().filter(|r| r.0 == *id) { json!({ "state": "working", "progress": p }) }
                else if let Some(e) = s.failed.get(id) { json!({ "state": "failed", "error": e }) }
                else if self.file(id).is_file() { json!({ "state": "ready" }) }
                else { json!({ "state": "queued" }) };
            (id.clone(), v)
        }).collect();
        // null once the model is on disk
        let model = if self.dir.join(MODEL_FILE).is_file() { Value::Null } else {
            let got = fs::metadata(self.dir.join(MODEL_FILE).with_extension("part")).map_or(0, |m| m.len());
            json!(got as f64 / MODEL_BYTES as f64)
        };
        Ok(json!({ "songs": songs, "modelProgress": model }))
    }

    fn file(&self, id: &str) -> PathBuf { self.dir.join(format!("{id}.wav")) }

    /// Stops the running job and its child process, so an update can replace the exe.
    pub async fn shutdown(&self) {
        let task = { let mut s = self.state.lock().unwrap(); s.queue.clear(); s.task.take() };
        if let Some(t) = task { t.abort(); let _ = t.await; }
    }
}

async fn work(state: Arc<Mutex<State>>, engine: Arc<Engine>) {
    loop {
        let Some((id, _)) = state.lock().unwrap().running.clone() else { return };
        let st = state.clone();
        let progress: Progress = Arc::new(move |p| {
            if let Some(r) = st.lock().unwrap().running.as_mut() { r.1 = p; }
        });
        let result = engine(id.clone(), progress).await;
        let mut s = state.lock().unwrap();
        if let Err(e) = result {
            eprintln!("[vocals] {id}: {e}");
            s.failed.insert(id, e);
        }
        s.running = s.queue.pop_front().map(|id| (id, 0.0));
    }
}

async fn make_instrumental(dir: PathBuf, mpv: PathBuf, ytdlp: PathBuf, id: String, progress: Progress) -> Result<(), String> {
    let model = ensure_model(&dir).await?;
    let (pcm, tmp, out) = (dir.join(format!("{id}.pcm")), dir.join(format!("{id}.tmp")), dir.join(format!("{id}.wav")));
    let result = async {
        decode(&mpv, &ytdlp, &id, &pcm).await?;
        run_child(&model, &pcm, &tmp, progress).await?;
        fs::rename(&tmp, &out).map_err(|e| e.to_string())
    }.await;
    let _ = fs::remove_file(&pcm);
    let _ = fs::remove_file(&tmp);
    result?;
    evict(&dir, &out, CACHE_BYTES);
    Ok(())
}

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
async fn decode(mpv: &Path, ytdlp: &Path, id: &str, pcm: &Path) -> Result<(), String> {
    let run = Command::new(mpv)
        .args(["--no-config", "--no-video", "--no-terminal", "--ytdl-format=bestaudio", "--ao=pcm", "--ao-pcm-waveheader=no",
               "--audio-format=float", "--audio-channels=stereo"])
        .arg(format!("--audio-samplerate={}", dsp::SAMPLE_RATE))
        .arg(format!("--length={}", MAX_SECONDS + 1))
        .arg(format!("--ao-pcm-file={}", pcm.display()))
        .arg(format!("--script-opts=ytdl_hook-ytdl_path={}", ytdlp.display()))
        .arg(format!("https://www.youtube.com/watch?v={id}"))
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .creation_flags(HIDDEN_LOW_PRIORITY).kill_on_drop(true)
        .status();
    let status = timeout(Duration::from_secs(180), run).await.map_err(|_| "loading the song took too long")?
        .map_err(|e| format!("cannot start mpv: {e}"))?;
    let seconds = fs::metadata(pcm).map_or(0, |m| m.len()) / (dsp::SAMPLE_RATE as u64 * 8);
    if !status.success() || seconds == 0 { return Err("could not load the song".into()); }
    if seconds > MAX_SECONDS { return Err("longer than 15 minutes".into()); }
    Ok(())
}

async fn run_child(model: &Path, pcm: &Path, out: &Path, progress: Progress) -> Result<(), String> {
    let mut child = Command::new(std::env::current_exe().map_err(|e| e.to_string())?)
        .arg("--separate").arg(model).arg(pcm).arg(out)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null())
        .creation_flags(HIDDEN_LOW_PRIORITY).kill_on_drop(true)
        .spawn().map_err(|e| e.to_string())?;
    let mut lines = BufReader::new(child.stdout.take().expect("piped")).lines();
    let run = async {
        let mut last = String::new();
        while let Ok(Some(line)) = lines.next_line().await {
            match line.parse() { Ok(p) => progress(p), Err(_) => last = line }
        }
        match child.wait().await {
            Ok(s) if s.success() => Ok(()),
            Ok(s) if last.is_empty() => Err(format!("vocal removal stopped ({s})")),
            Ok(_) => Err(last),
            Err(e) => Err(e.to_string()),
        }
    };
    timeout(Duration::from_secs(600), run).await.map_err(|_| "this PC's graphics card is too slow".to_string())?
}

/// Child entry point: `--separate <model> <in.pcm> <out.wav>`. Prints progress lines, then the error if any.
pub fn separate_cli(model: &str, input: &str, output: &str) -> i32 {
    match separate(model, input, output) {
        Ok(()) => 0,
        Err(e) => { println!("{}", e.replace(['\r', '\n'], " ")); 1 }
    }
}

fn separate(model: &str, input: &str, output: &str) -> Result<(), String> {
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
    let mut bytes = vec![];
    fs::File::open(input).and_then(|mut f| f.read_to_end(&mut bytes)).map_err(|e| e.to_string())?;
    let mix: Vec<f32> = bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    drop(bytes);
    let out = dsp::remove_vocals(&mix, |spec| {
        let input = Tensor::from_array(([1usize, dsp::BINS * 2, dsp::FRAMES, 2], spec)).map_err(err)?;
        let r = session.run(ort::inputs!["spec" => input]).map_err(err)?;
        Ok(r[0].try_extract_tensor::<f32>().map_err(err)?.1.to_vec())
    }, |p| { println!("{p}"); let _ = std::io::stdout().flush(); })?;
    write_wav(Path::new(output), &out).map_err(|e| e.to_string())
}

/// 32-bit float stereo WAV: no second lossy encode and no clipping.
fn write_wav(path: &Path, samples: &[f32]) -> std::io::Result<()> {
    let (data, rate) = (samples.len() as u32 * 4, dsp::SAMPLE_RATE);
    let mut f = BufWriter::new(fs::File::create(path)?);
    f.write_all(b"RIFF")?;
    f.write_all(&(36 + data).to_le_bytes())?;
    f.write_all(b"WAVEfmt ")?;
    f.write_all(&16u32.to_le_bytes())?;
    for v in [3u16, 2] { f.write_all(&v.to_le_bytes())?; } // IEEE float, stereo
    for v in [rate, rate * 8] { f.write_all(&v.to_le_bytes())?; }
    for v in [8u16, 32] { f.write_all(&v.to_le_bytes())?; }
    f.write_all(b"data")?;
    f.write_all(&data.to_le_bytes())?;
    for s in samples { f.write_all(&s.to_le_bytes())?; }
    f.flush()
}

fn files(dir: &Path, exts: &[&str]) -> Vec<(PathBuf, fs::Metadata)> {
    fs::read_dir(dir).into_iter().flatten().flatten()
        .filter(|e| e.path().extension().and_then(|x| x.to_str()).is_some_and(|x| exts.contains(&x)))
        .filter_map(|e| Some((e.path(), e.metadata().ok()?)))
        .collect()
}

/// Deletes the least recently played instrumentals above `max` bytes, never `keep`.
fn evict(dir: &Path, keep: &Path, max: u64) {
    let mut all = files(dir, &["wav"]);
    all.sort_by_key(|(_, m)| m.modified().ok());
    let mut total: u64 = all.iter().map(|(_, m)| m.len()).sum();
    for (p, m) in all {
        if total <= max { return; }
        // a file mpv is playing cannot be deleted on Windows; it goes next time
        if p != keep && fs::remove_file(&p).is_ok() { total -= m.len(); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};

    const A: &str = "aaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbb";
    const C: &str = "ccccccccccc";

    fn tmp() -> PathBuf {
        static N: AtomicUsize = AtomicUsize::new(0);
        let d = std::env::temp_dir().join(format!("kc-vocals-{}-{}", std::process::id(), N.fetch_add(1, SeqCst)));
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// Engine that logs ids, fails for B, and waits for a permit before each song.
    fn harness() -> (Vocals, Arc<Mutex<Vec<String>>>, Arc<tokio::sync::Semaphore>) {
        let (dir, log, gate) = (tmp(), Arc::new(Mutex::new(vec![])), Arc::new(tokio::sync::Semaphore::new(0)));
        let (d, l, g) = (dir.clone(), log.clone(), gate.clone());
        let v = Vocals::with_engine(dir, Box::new(move |id, progress| {
            let (d, l, g) = (d.clone(), l.clone(), g.clone());
            Box::pin(async move {
                l.lock().unwrap().push(id.clone());
                progress(0.5);
                g.acquire().await.unwrap().forget();
                if id == B { return Err("boom".into()); }
                fs::write(d.join(format!("{id}.wav")), b"x").map_err(|e| e.to_string())
            })
        }));
        (v, log, gate)
    }

    async fn until(v: &Vocals, ids: &[&str], id: &str, state: &str) -> Value {
        for _ in 0..200 {
            let r = v.handle(&json!({ "videoIds": ids })).unwrap();
            if r["songs"][id]["state"] == state { return r; }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("{id} never became {state}");
    }

    #[tokio::test]
    async fn rejects_bad_input() {
        let (v, log, _) = harness();
        for b in [json!({}), json!({ "videoIds": "x" }), json!({ "videoIds": ["../../evil"] }), json!({ "videoIds": [1] }),
                  json!({ "videoIds": [A, A, A, A, A, A] })] {
            assert!(v.handle(&b).is_err(), "{b}");
        }
        assert!(log.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn runs_one_at_a_time_in_order_and_keeps_going_after_a_failure() {
        let (v, log, gate) = harness();
        let ids = [A, B, C];
        let r = v.handle(&json!({ "videoIds": ids })).unwrap();
        assert_eq!(r["songs"][A]["state"], "working");
        assert_eq!(r["songs"][C]["state"], "queued");
        assert_eq!(r["modelProgress"], 0.0);
        gate.add_permits(3);
        let r = until(&v, &ids, C, "ready").await;
        assert_eq!(r["songs"][A]["state"], "ready");
        assert_eq!(r["songs"][B], json!({ "state": "failed", "error": "boom" }));
        assert_eq!(*log.lock().unwrap(), [A, B, C]);
    }

    #[tokio::test]
    async fn a_new_list_replaces_the_queue_and_a_dropped_failure_is_retried() {
        let (v, log, gate) = harness();
        v.handle(&json!({ "videoIds": [A, B] })).unwrap();
        v.handle(&json!({ "videoIds": [C] })).unwrap(); // A is already running, B is dropped
        gate.add_permits(2);
        until(&v, &[C], C, "ready").await;
        assert_eq!(*log.lock().unwrap(), [A, C]);
        gate.add_permits(2);
        until(&v, &[B], B, "failed").await;
        v.handle(&json!({ "videoIds": [] })).unwrap();
        until(&v, &[B], B, "failed").await;
        assert_eq!(*log.lock().unwrap(), [A, C, B, B]);
    }

    #[tokio::test]
    async fn shutdown_aborts_the_running_job() {
        let (v, _, _gate) = harness();
        v.handle(&json!({ "videoIds": [A] })).unwrap();
        timeout(Duration::from_secs(1), v.shutdown()).await.unwrap();
        assert!(!v.file(A).exists());
    }

    #[test]
    fn evicts_oldest_first_and_never_the_new_file() {
        let d = tmp();
        for (i, n) in ["a", "b", "c"].iter().enumerate() {
            let p = d.join(format!("{n}.wav"));
            fs::write(&p, [0u8; 10]).unwrap();
            let when = std::time::UNIX_EPOCH + Duration::from_secs(1000 + i as u64);
            fs::File::options().write(true).open(&p).unwrap().set_modified(when).unwrap();
        }
        fs::write(d.join(MODEL_FILE), [0u8; 99]).unwrap();
        evict(&d, &d.join("a.wav"), 20);
        assert!(d.join("a.wav").exists() && !d.join("b.wav").exists() && d.join("c.wav").exists());
        assert!(d.join(MODEL_FILE).exists());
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
}
