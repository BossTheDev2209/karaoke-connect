//! Vocal removal while the song plays. A worker task owns one child process (`--separate-serve`) that runs the
//! model, so a GPU driver crash cannot take the app down and the GPU memory is given back when it sits idle.
//!
//! The child writes `<id>.wav` at full length holding the original mix, then overwrites finished 4 s segments with
//! the instrumental. mpv plays that file while it is being filled, so a song becomes playable ("live") after its
//! first segments. With the scout model (see dsp.rs) that is a fraction of a second after the song is opened, and the main
//! model improves the file ahead of the playhead; Fast is the scout alone. `<id>.ok` is created once every segment is done ("ready"). Fast and Best songs live in
//! `<id>.fast.wav`, `<id>.best.wav` and `<id>.ultimate.wav`; High keeps `<id>.wav`. Ultimate that cannot run here is
//! made at Best instead, in Best's file.
//!
//! Lines on the child's stdin (JSON, one per line):
//!   {"open":"<id>","run":n,"pcm":"..","wav":"..","at":secs,"quality":"fast|high|best|ultimate"}   work on this song now; replaces the current one
//!   {"at":secs}                                                the playhead moved
//!   {"stop":true}                                              drop the current song
//! and on its stdout (every song line carries the `run` of its open, so a stale one is told apart even when the
//! same id was opened again):
//!   {"run":n,"id":"..","done":d,"of":c,"end":secs,"from":secs,"to":secs}   progress; from/to = finished span around the playhead
//!   {"run":n,"id":"..","ready":true}    all done, `.ok` written
//!   {"run":n,"id":"..","error":".."}    this song failed; the child stays up. `"model":true`: running a model failed
//!   {"hello":true}                      the models are loaded and have answered a test chunk: the device works. On a
//!                                       device that worked last time it comes before the main model is loaded
//!   {"fatal":"..","runtime":bool}       the child cannot start on this device (runtime: nothing could load the runtime); it exits
//! Closing its stdin makes the child exit, so a crashed app cannot leave it running.
use crate::{dsp::{self, Job, Net, Quality, Separator}, gpu::{self, Device}, mpv::valid_video_id, video::{Clips, Failure}};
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

/// A model file, downloaded on first use.
struct ModelFile { name: &'static str, url: &'static str, sha256: &'static str, bytes: u64 }

const MAIN_MODEL: ModelFile = ModelFile {
    name: MODEL_FILE,
    url: "https://github.com/BossTheDev2209/karaoke-connect/releases/download/vocal-model-v1/mel-inst-dml-v1.onnx",
    sha256: "80fdec17282ec1b0293642e12b4aba18aee184dd39c69ce8c3c5388390d60f08",
    bytes: 459_796_456,
};
const MODEL_FILE: &str = "mel-inst-dml-v1.onnx";
/// Kim_Vocal_2 from UVR's public release, not a copy of ours: its author allows any use but does not name redistribution
/// (licenses/vocal-model-SOURCE.txt). Without it everything works as before, only slower.
const SCOUT_MODEL: ModelFile = ModelFile {
    name: "kim-vocal-2.onnx",
    url: "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/Kim_Vocal_2.onnx",
    sha256: "ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b",
    bytes: 66_759_214,
};
/// Ultimate's main model (becruily's mel-band-roformer-deux, CC BY-NC 4.0), downloaded when the level is first chosen.
/// DirectML's graph fusion returns a wrong result for it, without an error.
const ULTIMATE_MODEL: ModelFile = ModelFile {
    name: "mel-deux-vocals-dml-v1.onnx",
    url: "https://github.com/BossTheDev2209/karaoke-connect/releases/download/vocal-model-deux-v1/mel-deux-vocals-dml-v1.onnx",
    sha256: "42c16fdcf5220fe98adda164e9826b8c37b7b2492e5e4c4a57be0c2e4c442ed0",
    bytes: 264_489_812,
};
/// Both models take 6.0 GB of graphics memory, the main one 4.3, the scout 1.9: a card below this gets one of them.
const BOTH_MODELS_VRAM: u64 = 7_500 << 20;
/// Ultimate is its main model and the scout, never one of them: they take no more than the usual two.
fn fits_ultimate(g: &gpu::Gpu) -> bool { g.vram >= BOTH_MODELS_VRAM }
/// Songs the site may ask for at once; an app that predates this accepted 5.
pub const MAX_IDS: usize = 20;
const MAX_SECONDS: u64 = 15 * 60;
/// About 48 four-minute songs (32-bit float WAV).
const CACHE_BYTES: u64 = 4 << 30;
const HIDDEN_LOW_PRIORITY: u32 = 0x0800_0000 | 0x0000_4000; // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS
const WAV_HEADER: u64 = 44;
const SETTINGS_FILE: &str = "settings.json";
const ENGINE_FILE: &str = "engine.json";
pub const LOG_FILE: &str = "vocals.log";
const LOG_LINES: usize = 200;

type Fut<T> = Pin<Box<dyn Future<Output = T> + Send>>;

// ---- child side: the song being separated and the loop that serves the parent ----

/// The models of the child. A plain function is the main model alone.
pub trait Models {
    fn run(&mut self, net: Net, spec: Vec<f32>) -> Result<Vec<f32>, String>;
    fn scout(&self) -> bool { false }
    /// False while the main model is still loading; an error when it cannot be loaded.
    fn main_ready(&mut self) -> Result<bool, String> { Ok(true) }
}

impl<F: FnMut(Vec<f32>) -> Result<Vec<f32>, String>> Models for F {
    fn run(&mut self, _: Net, spec: Vec<f32>) -> Result<Vec<f32>, String> { self(spec) }
}

/// One song in the child: the separator and the file the finished segments are written to.
/// `model_failed`: the last error came from running a model, not from the song or the disk.
struct Run { id: String, run: u64, sep: Separator, file: fs::File, ok: PathBuf, at: f64, model_failed: bool }

impl Run {
    fn open(id: String, run: u64, pcm: &Path, wav: &Path, at: f64) -> Result<Self, String> { Self::open_at(id, run, pcm, wav, at, Quality::High, false) }

    fn open_at(id: String, run: u64, pcm: &Path, wav: &Path, at: f64, quality: Quality, scout: bool) -> Result<Self, String> {
        let bytes = fs::read(pcm).map_err(|e| e.to_string())?;
        let mix: Vec<f32> = bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        drop(bytes);
        if mix.len() < 2 { return Err("the song has no audio".into()); }
        let ok = wav.with_extension("ok");
        let _ = fs::remove_file(&ok); // a stale marker must not claim this file is finished
        let sep = Separator::with_scout(mix, quality, scout);
        let file = open_wav(wav, sep.mix()).map_err(|e| e.to_string())?;
        Ok(Self { id, run, sep, file, ok, at, model_failed: false })
    }

    fn job(&self, main_ready: bool) -> Job { self.sep.next_job(self.sep.segment_at(self.at), main_ready) }

    /// Runs the chunk the playhead needs next and writes what it finished. True once the whole song is done.
    fn step(&mut self, models: &mut impl Models) -> Result<bool, String> {
        let main_ready = models.main_ready()?;
        let Job::Run(net, c) = self.job(main_ready) else { return Ok(self.job(main_ready) == Job::Done) };
        self.sep.run_net(net, c, |spec| models.run(net, spec)).inspect_err(|_| self.model_failed = true)?;
        // the finished segments, and their neighbours, whose edge no longer needs a fade
        let touched = self.sep.touched(net, c);
        if let (Some(first), Some(last)) = (touched.first(), touched.last()) {
            for k in first.saturating_sub(1)..=(last + 1).min(self.sep.segments() - 1) {
                if self.sep.segment_done(k) { self.write(k).map_err(|e| e.to_string())?; }
            }
        }
        self.file.sync_data().map_err(|e| e.to_string())?; // before anyone is told the segment is finished
        if self.job(main_ready) != Job::Done { return Ok(false); }
        // the marker says how much louder to play it, see `lift_db`
        fs::write(&self.ok, format!("{:.1}", self.sep.lost_db())).map_err(|e| e.to_string())?;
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
/// noticed within one chunk (about a second). Returns when stdin closes, stdout breaks or the main model cannot be loaded.
pub fn serve(input: impl BufRead + Send + 'static, out: &mut impl Write, mut models: impl Models) {
    use std::sync::mpsc::{RecvTimeoutError, TryRecvError::{Disconnected, Empty}};
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in input.lines().map_while(Result::ok) { if tx.send(line).is_err() { break; } }
    });
    let mut cur: Option<Run> = None;
    loop {
        let main_ready = match models.main_ready() {
            Ok(r) => r,
            Err(e) => { let _ = writeln!(out, "{}", e.replace(['\r', '\n'], " ")); return; } // not protocol: the reason of the exit
        };
        // nothing to compute until the main model is loaded
        let waiting = !main_ready && cur.as_ref().map_or(true, |r| r.job(false) == Job::Wait);
        let line = match &cur {
            _ if waiting => match rx.recv_timeout(Duration::from_millis(50)) { Ok(l) => Some(l), Err(RecvTimeoutError::Timeout) => continue, Err(_) => return },
            None => match rx.recv() { Ok(l) => Some(l), Err(_) => return },
            Some(_) => match rx.try_recv() { Ok(l) => Some(l), Err(Empty) => None, Err(Disconnected) => return },
        };
        let Some(line) = line else { // nothing new: one chunk of work
            let r = cur.as_mut().expect("working");
            let (run, id) = (r.run, r.id.clone());
            let sent = match r.step(&mut models) {
                Ok(false) => emit(out, r.progress()),
                Ok(true) => { cur = None; emit(out, json!({ "run": run, "id": id, "ready": true })) }
                Err(e) => { let model = r.model_failed; cur = None; emit(out, json!({ "run": run, "id": id, "error": e, "model": model })) }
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
            let quality = v["quality"].as_str().and_then(Quality::parse).unwrap_or_default();
            let opened = match (v["pcm"].as_str(), v["wav"].as_str()) {
                (Some(p), Some(w)) => Run::open_at(id.into(), run, p.as_ref(), w.as_ref(), at, quality, models.scout()),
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

/// What went wrong while loading, and whether nothing on this PC could load the runtime (every device would fail the same way).
type LoadError = (String, bool);

/// The ONNX Runtime, loaded once per process and never unloaded.
fn runtime() -> Result<&'static ort::environment::Environment, LoadError> {
    // loaded here, not linked: a PC without the VC++ runtime loses vocal removal, not the whole app
    let dll = std::env::current_exe().map_err(|e| (e.to_string(), false))?.with_file_name("onnxruntime.dll");
    let env = ort::init_from(dll).map_err(|_| ("needs the Microsoft Visual C++ runtime (aka.ms/vc14/vc_redist.x64.exe)".to_string(), true))?
        .with_telemetry(false).build().map_err(|e| (e.to_string(), false))?;
    Ok(Box::leak(Box::new(env)))
}

type Session = ort::session::Session;

/// Loads a model and proves it. `device` None is the old behaviour: DirectML picks the card.
fn load_model(env: &ort::environment::Environment, net: Net, model: &str, device: Option<&Device>) -> Result<Session, String> {
    use ort::ep;
    let ultimate = is_ultimate(model);
    let load = || -> ort::Result<Session> {
        let mut b = Session::builder(env)?
            .with_memory_pattern(false)? // DirectML needs both of these
            .with_parallel_execution(false)?;
        if let Some(Device::Cpu) = device {
            b = b.with_intra_threads(4)?; // measured best on the processor
        } else {
            let mut dml = ep::DirectML::default();
            if let Some(Device::Gpu { index, .. }) = device {
                dml = dml.with_device_id(*index as i32);
            }
            if fusion_off(model, device) { b = b.with_config_entry("ep.dml.disable_graph_fusion", "1")?; }
            // no CPU fallback: it runs at a tenth of realtime
            b = b.with_execution_providers([dml.build().error_on_failure()])?;
        }
        Ok(b.commit_from_file(model)?)
    };
    let mut session = load().map_err(|e| e.to_string())?;
    prove(net, ultimate, &mut |spec| infer(&mut session, net, spec))?;
    Ok(session)
}

fn is_ultimate(model: &str) -> bool { Path::new(model).file_name().is_some_and(|n| n == ULTIMATE_MODEL.name) }

/// Some drivers get the fused graph wrong (safe mode); every one gets Ultimate's wrong.
fn fusion_off(model: &str, device: Option<&Device>) -> bool { is_ultimate(model) || matches!(device, Some(Device::Gpu { safe: true, .. })) }

fn infer(session: &mut Session, net: Net, spec: Vec<f32>) -> Result<Vec<f32>, String> {
    let input = ort::value::Tensor::from_array((net.dims(), spec)).map_err(|e| e.to_string())?;
    let r = session.run(ort::inputs![input]).map_err(|e| e.to_string())?;
    Ok(r[0].try_extract_tensor::<f32>().map_err(|e| e.to_string())?.1.to_vec())
}

enum MainModel { Ready(Session), Loading(std::sync::mpsc::Receiver<Result<Session, String>>), Absent }

/// The models as loaded in the child.
struct Loaded { main: MainModel, scout: Option<Session> }

impl Models for Loaded {
    fn run(&mut self, net: Net, spec: Vec<f32>) -> Result<Vec<f32>, String> {
        match (net, &mut self.main, &mut self.scout) {
            (Net::Main, MainModel::Ready(s), _) | (Net::Scout, _, Some(s)) => infer(s, net, spec),
            _ => Err("this model is not loaded".into()),
        }
    }

    fn scout(&self) -> bool { self.scout.is_some() }

    fn main_ready(&mut self) -> Result<bool, String> {
        use std::sync::mpsc::TryRecvError;
        if let MainModel::Loading(rx) = &self.main {
            match rx.try_recv() {
                Ok(r) => self.main = MainModel::Ready(r?),
                Err(TryRecvError::Empty) => return Ok(false),
                Err(TryRecvError::Disconnected) => return Err("the vocal model could not be loaded".into()),
            }
        }
        Ok(true) // Absent only when nothing but Fast is asked for, which never needs it
    }
}

/// One chunk of quiet noise through the model: a driver that loads it but computes garbage or crashes is found here, not mid-song.
/// `half_silent`: the second half is digital silence, which half precision can turn into NaN.
fn prove(net: Net, half_silent: bool, model: &mut impl FnMut(Vec<f32>) -> Result<Vec<f32>, String>) -> Result<(), String> {
    let mut x = 12345u32;
    let mut noise: Vec<f32> = (0..net.spec_len()).map(|_| { x = x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); ((x >> 8) as f32 / 16_777_216.0 - 0.5) * 0.02 }).collect();
    if half_silent {
        let [_, rows, frames, _] = net.dims(); // the main model's layout
        for row in 0..rows { noise[(row * frames + frames / 2) * 2..(row + 1) * frames * 2].fill(0.0); }
    }
    let out = model(noise)?;
    if out.len() != net.spec_len() || !out.iter().all(|v| v.is_finite()) { return Err("the device returned garbage instead of a result".into()); }
    Ok(())
}

/// Child entry point: `--separate-serve <model> [gpu:<index>[:safe] | cpu [<scout> [early]]]`; `-` is a model that is left
/// out. `early`: say hello once the scout works and load the main model meanwhile.
pub fn serve_cli(model: &str, rest: &[String]) -> i32 {
    let mut out = std::io::stdout();
    let word = |i: usize| rest.get(i).map(String::as_str).filter(|w| *w != "-");
    let loaded = (|| -> Result<Loaded, LoadError> {
        let device = word(0).map(|d| Device::parse(d).ok_or((format!("unknown device {d}"), false))).transpose()?;
        let env = runtime()?;
        let load = |net, path: &str| load_model(env, net, path, device.as_ref()).map_err(|e| (e, false));
        let scout = word(1).map(|p| load(Net::Scout, p)).transpose()?;
        let main = if model == "-" { MainModel::Absent } else if word(2) == Some("early") && scout.is_some() {
            let (tx, rx) = std::sync::mpsc::channel();
            let (path, device) = (model.to_string(), device.clone());
            std::thread::spawn(move || { let _ = tx.send(load_model(env, Net::Main, &path, device.as_ref())); });
            MainModel::Loading(rx)
        } else { MainModel::Ready(load(Net::Main, model)?) };
        Ok(Loaded { main, scout })
    })();
    let models = match loaded { Ok(m) => m, Err((e, runtime)) => { emit(&mut out, json!({ "fatal": e, "runtime": runtime })); return 1; } };
    if !emit(&mut out, json!({ "hello": true })) { return 1; }
    serve(std::io::BufReader::new(std::io::stdin()), &mut out, models);
    0
}

/// `--separate <model> <in.pcm> <out.wav>`: one whole song, no protocol (the quality benchmark uses it).
pub fn separate_cli(model: &str, input: &str, output: &str) -> i32 {
    let result = (|| -> Result<(), String> {
        let main = load_model(runtime().map_err(|e| e.0)?, Net::Main, model, None)?;
        let mut models = Loaded { main: MainModel::Ready(main), scout: None };
        let mut run = Run::open(String::new(), 0, Path::new(input), Path::new(output), 0.0)?;
        while !run.step(&mut models)? {}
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

/// A device that was tried, and what it said.
#[derive(Clone, Debug, PartialEq)]
struct Attempt { device: String, error: String }

/// The model files on disk. `main` is None when only Fast was asked for and it was never downloaded.
#[derive(Clone)]
struct ModelPaths { main: Option<PathBuf>, scout: Option<PathBuf> }

/// Which models a child loads.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Set { Main, Scout, Both, /** Both, but it is ready as soon as the scout is. */ Early }

/// A child that answered `hello`, the device it runs on, and the devices tried before it. `only_for`: it
/// has one model only, chosen for Fast (true) or for the other levels (false); None when it serves every level.
struct Spawned { link: Link, device: String, slow: bool, tried: Vec<Attempt>, only_for: Option<bool> }
struct SpawnError { error: String, tried: Vec<Attempt> }

/// What the worker needs from the outside. Replaced by a fake in tests.
trait Backend: Send + Sync {
    /// Writes the song as 44.1 kHz float PCM to `pcm`. Must stop its process and return soon after `stop` is notified.
    fn decode(&self, id: String, pcm: PathBuf, stop: Arc<Notify>) -> Fut<Result<(), Failure>>;
    /// The first song now wanted, so its lookup goes before the others.
    fn wanted(&self, _first: Option<&str>) {}
    /// Changes when the person signs in to YouTube.
    fn sign_ins(&self) -> u64 { 0 }
    /// Makes the models for this level available (downloading them the first time).
    fn models(&self, q: Quality) -> Fut<Result<ModelPaths, String>>;
    fn gpus(&self) -> Vec<gpu::Gpu>;
    /// How the strongest card worked last time: its name and whether safe mode was on.
    fn last_good(&self) -> Option<(String, bool)>;
    fn remember(&self, name: &str, safe: bool);
    /// Starts a child on `device`. It has not said anything yet.
    fn launch(&self, models: &ModelPaths, set: Set, device: &Device) -> Result<Link, String>;
    /// One line in `vocals.log`.
    fn log(&self, line: &str);
}

struct Real { dir: PathBuf, mpv: PathBuf, ytdlp: PathBuf, clips: Arc<Clips> }

impl Backend for Real {
    fn decode(&self, id: String, pcm: PathBuf, stop: Arc<Notify>) -> Fut<Result<(), Failure>> {
        Box::pin(decode(self.mpv.clone(), self.ytdlp.clone(), self.clips.clone(), id, pcm, stop))
    }

    fn wanted(&self, first: Option<&str>) { self.clips.head(first); }
    fn sign_ins(&self) -> u64 { self.clips.sign_ins() }

    fn models(&self, q: Quality) -> Fut<Result<ModelPaths, String>> {
        let dir = self.dir.clone();
        Box::pin(async move { ensure_models(&dir, q).await })
    }

    fn gpus(&self) -> Vec<gpu::Gpu> { gpu::list() }

    fn last_good(&self) -> Option<(String, bool)> {
        let v: Value = serde_json::from_slice(&fs::read(self.dir.join(ENGINE_FILE)).ok()?).ok()?;
        Some((v["device"].as_str()?.into(), v["safe"] == true))
    }

    fn remember(&self, name: &str, safe: bool) { let _ = fs::write(self.dir.join(ENGINE_FILE), json!({ "device": name, "safe": safe }).to_string()); }

    fn launch(&self, models: &ModelPaths, set: Set, device: &Device) -> Result<Link, String> {
        let word = |p: &Option<PathBuf>, on: bool| p.clone().filter(|_| on).unwrap_or("-".into());
        let mut c = Command::new(exe()?);
        c.arg("--separate-serve").arg(word(&models.main, set != Set::Scout)).arg(device.arg()).arg(word(&models.scout, set != Set::Main));
        if set == Set::Early { c.arg("early"); }
        let child = c
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
            .creation_flags(HIDDEN_LOW_PRIORITY).kill_on_drop(true)
            .spawn().map_err(|e| e.to_string())?;
        Ok(link_process(child))
    }

    fn log(&self, line: &str) {
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(self.dir.join(LOG_FILE)) { let _ = writeln!(f, "{line}"); }
    }
}

/// The child is this same exe. A test binary is not, so tests point at the real one.
fn exe() -> Result<PathBuf, String> {
    #[cfg(test)]
    if let Some(p) = std::env::var_os("KC_VOCALS_EXE") { return Ok(p.into()); }
    std::env::current_exe().map_err(|e| e.to_string())
}

/// Adds a line, with the time, to `vocals.log` in `dir`; the lookups of video.rs go there too.
pub fn logger(dir: PathBuf) -> Box<dyn Fn(&str) + Send + Sync> {
    Box::new(move |line| {
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(dir.join(LOG_FILE)) { let _ = writeln!(f, "{} | {line}", stamp()); }
    })
}

/// Keeps the last 200 lines of `vocals.log`.
fn trim_log(dir: &Path) {
    let p = dir.join(LOG_FILE);
    let Ok(text) = fs::read_to_string(&p) else { return };
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() > LOG_LINES { let _ = fs::write(&p, lines[lines.len() - LOG_LINES..].join("\n") + "\n"); }
}

/// `2026-12-21 14:03:09` UTC, without a date library.
fn stamp() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let (days, rem) = ((secs / 86_400) as i64, secs % 86_400);
    let z = days + 719_468; // days from 0000-03-01
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (day, month) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year}-{month:02}-{day:02} {:02}:{:02}:{:02}", rem / 3600, rem / 60 % 60, rem % 60)
}

/// Waits for the child's first word: `hello`, or why it cannot work. The bool says the runtime itself would not load.
async fn hello(link: &mut Link, wait: Duration) -> Result<(), (String, bool)> {
    let deadline = Instant::now() + wait;
    loop {
        match tokio::time::timeout_at(deadline, link.rx.recv()).await {
            Err(_) => return Err(("did not answer in time".into(), false)),
            Ok(None) => return Err(("vocal removal stopped".into(), false)),
            Ok(Some(Event::Exited(m))) => return Err((m, false)),
            Ok(Some(Event::Line(v))) => {
                if v["hello"] == true { return Ok(()); }
                if let Some(m) = v["fatal"].as_str() { return Err((m.into(), v["runtime"] == true)); }
            }
        }
    }
}

/// Starts the child on each candidate device in turn and keeps the first that answers. Stops at once when the runtime
/// cannot load: every device would fail the same way.
/// `careful`: a child died, so nothing is taken from last time and every model is proved before the device counts as working.
async fn find_engine(be: Arc<dyn Backend>, skip: Vec<String>, q: Quality, careful: bool, t: Timing) -> Result<Spawned, SpawnError> {
    let mut tried = vec![];
    let ultimate = q == Quality::Ultimate;
    // asked before the download, which would be for nothing
    if ultimate && !be.gpus().iter().any(fits_ultimate) {
        return Err(SpawnError { error: "no graphics card with enough memory".into(), tried });
    }
    let models = be.models(q).await.map_err(|error| SpawnError { error, tried: vec![] })?;
    let gpus = be.gpus();
    let last_good = be.last_good();
    let candidates: Vec<_> = gpu::candidates(&gpus, last_good.as_ref()).into_iter().filter(|(_, label)| !skip.contains(label)).collect();
    for (device, label) in candidates {
        let (slow, wait) = (device == Device::Cpu, if device == Device::Cpu { t.hello_cpu } else { t.hello });
        let card = match &device { Device::Gpu { index, .. } => gpus.iter().find(|g| g.index == *index), Device::Cpu => None };
        let vram = card.map_or(0, |g| g.vram);
        if ultimate && !card.is_some_and(fits_ultimate) { continue; } // never the processor
        // Ultimate's model loads the same in both modes: one try per card, in the mode that card is known to need
        if ultimate && matches!((&device, card, &last_good), (Device::Gpu { safe, .. }, Some(g), last) if *safe != last.as_ref().is_some_and(|(n, s)| *n == g.name && *s)) { continue; }
        let proven = !careful && matches!((&device, card, &last_good), (Device::Gpu { safe, .. }, Some(g), Some((name, s))) if g.name == *name && s == safe);
        let sets: &[Set] = if ultimate { if proven { &[Set::Early] } else { &[Set::Both] } } // both models or none
            else if models.scout.is_none() { &[Set::Main] }
            else if q == Quality::Fast || models.main.is_none() { &[Set::Scout] }
            else if device != Device::Cpu && vram < BOTH_MODELS_VRAM { &[Set::Main] }
            else if proven { &[Set::Early, Set::Main] }
            else { &[Set::Both, Set::Main] };
        for &set in sets {
            let started = Instant::now();
            let result = match be.launch(&models, set, &device) {
                Ok(mut link) => match hello(&mut link, wait).await {
                    Ok(()) => Ok(link),
                    Err(e) => { link.kill().await; Err(e) }
                },
                Err(e) => Err((e, false)),
            };
            let outcome = match &result { Ok(_) => "works".to_string(), Err((e, _)) => e.replace(['\r', '\n'], " ") };
            be.log(&format!("{} | {label} | {} MB | {set:?} | {:.1}s | {outcome}", stamp(), vram >> 20, started.elapsed().as_secs_f32()));
            match result {
                Ok(link) => {
                    // only the strongest card: it can fail once because a game filled its memory, and a weaker stand-in must not stick
                    // Ultimate says nothing about safe mode: its model has fusion off either way
                    if let (false, Device::Gpu { index, safe }, Some(best)) = (ultimate, &device, gpus.iter().rev().max_by_key(|g| g.vram)) {
                        if *index == best.index { be.remember(&best.name, *safe); }
                    }
                    let only_for = (models.scout.is_some() && matches!(set, Set::Main | Set::Scout)).then_some(q == Quality::Fast);
                    return Ok(Spawned { link, device: label, slow, tried, only_for });
                }
                Err((error, runtime)) => {
                    tried.push(Attempt { device: label.clone(), error: error.clone() });
                    if runtime { return Err(SpawnError { error, tried }); }
                }
            }
        }
    }
    let last = tried.last().map_or("no device to try".to_string(), |a| a.error.clone());
    Err(SpawnError { error: format!("vocal removal could not start on this PC ({last})"), tried })
}

/// How long to wait. Short in tests.
#[derive(Clone, Copy)]
struct Timing {
    /// With no word from the child: it is stuck. Counted from its last line, so a long song is fine.
    chunk: Duration,
    /// The same on the processor, which is far slower.
    chunk_cpu: Duration,
    /// With nothing to do, the child gives its GPU memory back (unless vocal removal is switched on).
    idle: Duration,
    /// A new child must load the model and prove the device within this.
    hello: Duration,
    hello_cpu: Duration,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum EngineState { #[default] Off, Starting, Ready, Failed }

/// What the site is told about the child.
#[derive(Clone, Default)]
struct Engine { state: EngineState, device: Option<String>, slow: bool, error: Option<String>, tried: Vec<Attempt> }

impl Engine {
    fn json(&self) -> Value {
        let mut v = json!({ "state": match self.state { EngineState::Off => "off", EngineState::Starting => "starting", EngineState::Ready => "ready", EngineState::Failed => "failed" } });
        if let Some(d) = &self.device { v["device"] = json!(d); v["slow"] = json!(self.slow); }
        if let Some(e) = &self.error { v["error"] = json!(e); }
        if !self.tried.is_empty() { v["tried"] = self.tried.iter().map(|a| json!({ "device": a.device, "error": a.error })).collect(); }
        v
    }
}

#[derive(Default)]
struct State {
    /// The songs wanted now, the one playing first.
    list: Vec<String>,
    /// Playhead in seconds, of `list[0]`.
    at: f64,
    /// One with a retry time leaves the map then, and the song is pending again.
    failed: HashMap<String, Failure>,
    sign_ins: u64,
    progress: HashMap<String, f32>,
    /// Songs that were playable once. Kept while they stay in the list, so a seek cannot flap them back.
    live: HashSet<String>,
    working: Option<String>,
    closing: bool,
    task: Option<tokio::task::JoinHandle<()>>,
    /// Vocal removal is switched on: the child starts with the app and stays up. Saved in `settings.json`.
    enabled: bool,
    quality: Quality,
    /// Ultimate did not work: Best is made instead until the level is chosen again or removal is switched off and on.
    fallback: bool,
    /// Counts the times it was switched on, so a failed start is tried again after off and on.
    epoch: u64,
    /// Switched off just now: the child goes at once, not after the idle time.
    release: bool,
    engine: Engine,
}

impl State {
    /// The level the songs are made at.
    fn level(&self) -> Quality { if self.fallback && self.quality == Quality::Ultimate { Quality::Best } else { self.quality } }
}

struct Shared { st: Mutex<State>, wake: Notify }

pub struct Vocals { dir: PathBuf, shared: Arc<Shared>, backend: Arc<dyn Backend>, timing: Timing }

fn settings(dir: &Path) -> (bool, Quality) {
    let v: Value = fs::read(dir.join(SETTINGS_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    (v["enabled"] == true, v["quality"].as_str().and_then(Quality::parse).unwrap_or_default())
}

impl Vocals {
    pub fn new(dir: PathBuf, mpv: PathBuf, ytdlp: PathBuf, clips: Arc<Clips>) -> Self {
        let _ = fs::create_dir_all(&dir);
        cleanup(&dir);
        trim_log(&dir);
        let backend = Real { dir: dir.clone(), mpv, ytdlp, clips };
        let timing = Timing {
            chunk: Duration::from_secs(90), chunk_cpu: Duration::from_secs(600), idle: Duration::from_secs(60),
            hello: Duration::from_secs(120), hello_cpu: Duration::from_secs(300),
        };
        Self::with_backend(dir, Arc::new(backend), timing)
    }

    fn with_backend(dir: PathBuf, backend: Arc<dyn Backend>, timing: Timing) -> Self {
        let (enabled, quality) = settings(&dir);
        let st = State { enabled, quality, ..Default::default() };
        Self { dir, shared: Arc::new(Shared { st: Mutex::new(st), wake: Notify::new() }), backend, timing }
    }

    /// What `/health` adds. An app without it takes at most 5 songs and has one quality.
    pub fn features() -> Value { features_for(&gpu::list()) }

    /// At launch: when vocal removal is on, the model loads (and downloads, the first time) before anyone asks for a song.
    /// Needs a tokio runtime.
    pub fn start(&self) {
        let mut s = self.shared.st.lock().unwrap();
        self.ensure_worker(&mut s);
        drop(s);
        self.shared.wake.notify_one();
    }

    fn ensure_worker(&self, s: &mut State) {
        if s.task.is_none() && !s.closing && (s.enabled || !s.list.is_empty()) {
            let w = Worker::new(self.shared.clone(), self.backend.clone(), self.dir.clone(), self.timing);
            s.task = Some(tokio::spawn(w.run()));
        }
    }

    fn save(&self, s: &State) { let _ = fs::write(self.dir.join(SETTINGS_FILE), json!({ "enabled": s.enabled, "quality": s.quality.name() }).to_string()); }

    /// `POST /vocals {videoIds, at?, enabled?, quality?}`: the songs wanted now, most urgent first (the first is the one
    /// playing, `at` seconds in). Replaces the previous list and returns the state of each, so the site calls it
    /// repeatedly as its status poll. `enabled` and `quality` are kept by the app; left out, they stay as they were.
    pub fn handle(&self, body: &Value) -> Result<Value, String> {
        let ids = body["videoIds"].as_array().ok_or("videoIds must be an array")?.iter()
            .map(|v| v.as_str().filter(|s| valid_video_id(s)).map(String::from).ok_or("invalid YouTube video id"))
            .collect::<Result<Vec<_>, _>>()?;
        if ids.len() > MAX_IDS { return Err(format!("at most {MAX_IDS} videoIds")); }
        let at = match &body["at"] {
            Value::Null => 0.0,
            v => v.as_f64().filter(|a| a.is_finite() && *a >= 0.0).ok_or("at must be a number of seconds, 0 or more")?,
        };
        let enabled = match &body["enabled"] { Value::Null => None, Value::Bool(b) => Some(*b), _ => return Err("enabled must be true or false".into()) };
        let quality = match &body["quality"] {
            Value::Null => None,
            v => Some(v.as_str().and_then(Quality::parse).ok_or("quality must be fast, high, best or ultimate")?),
        };

        let mut s = self.shared.st.lock().unwrap();
        let before = (s.enabled, s.quality);
        if let Some(e) = enabled.filter(|e| *e != s.enabled) {
            s.enabled = e;
            if e { s.epoch += 1; s.release = false; s.fallback = false; } else { s.release = true; }
        }
        if let Some(q) = quality.filter(|q| *q != s.quality) { // another level is another file: nothing known about the old one counts
            (s.quality, s.fallback) = (q, false);
            (s.live.clear(), s.progress.clear(), s.failed.clear());
        }
        if (s.enabled, s.quality) != before { self.save(&s); }
        let ids = if enabled == Some(false) { vec![] } else { ids }; // switched off: nothing is wanted
        let q = s.level();
        if !ids.is_empty() { s.release = false; }
        s.failed.retain(|id, _| ids.contains(id)); // asking again later retries
        s.progress.retain(|id, _| ids.contains(id));
        s.live.retain(|id| ids.contains(id) && wav(&self.dir, id, q).is_file()); // an evicted file is not playable
        s.list = ids.clone();
        s.at = at;
        self.backend.wanted(ids.first().map(String::as_str));
        let sign_ins = self.backend.sign_ins();
        if sign_ins != s.sign_ins { // signed in: what was waiting for a later try goes now
            s.sign_ins = sign_ins;
            s.failed.retain(|_, f| f.retry.is_none());
        }
        self.ensure_worker(&mut s);
        let songs: serde_json::Map<String, Value> = ids.iter().map(|id| {
            let p = s.progress.get(id).copied().unwrap_or(0.0);
            let v = if ready(&self.dir, id, q) { json!({ "state": "ready" }) }
                else if let Some(e) = s.failed.get(id) { json!({ "state": "failed", "error": e.text() }) }
                else if s.live.contains(id) { json!({ "state": "live", "progress": p }) }
                else if s.working.as_ref() == Some(id) { json!({ "state": "working", "progress": p }) }
                else { json!({ "state": "queued" }) };
            (id.clone(), v)
        }).collect();
        let mut engine = s.engine.json();
        if q != s.quality { engine["fallback"] = json!(true); }
        let chosen = s.quality;
        drop(s);
        self.shared.wake.notify_one(); // after the state is in place, so the worker cannot miss it
        // null once nothing is left to download, and when the engine runs without the scout because it could not be fetched
        let need: &[&ModelFile] = match q { Quality::Fast => &[&SCOUT_MODEL], Quality::Ultimate => &[&SCOUT_MODEL, &ULTIMATE_MODEL], _ => &[&SCOUT_MODEL, &MAIN_MODEL] };
        let model = if engine["state"] == "ready" || need.iter().all(|m| self.dir.join(m.name).is_file()) { Value::Null } else {
            let got = |m: &ModelFile| if self.dir.join(m.name).is_file() { m.bytes } else { fs::metadata(self.dir.join(m.name).with_extension("part")).map_or(0, |f| f.len()) };
            json!(need.iter().map(|m| got(m)).sum::<u64>() as f64 / need.iter().map(|m| m.bytes).sum::<u64>() as f64)
        };
        Ok(json!({ "songs": songs, "modelProgress": model, "quality": chosen.name(), "engine": engine }))
    }

    /// For the player: the instrumental of `id` if it can be played now: finished (at this level or a better one) or live.
    pub fn playable_fn(&self) -> impl Fn(&str) -> Option<PathBuf> + Send + Sync + 'static {
        let (dir, shared) = (self.dir.clone(), self.shared.clone());
        move |id| {
            if !valid_video_id(id) { return None; }
            let s = shared.st.lock().unwrap();
            let f = wav(&dir, id, s.level());
            ready_file(&dir, id, s.level()).or_else(|| (f.is_file() && s.live.contains(id)).then_some(f))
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

/// High keeps `<id>.wav`, so the instrumentals of earlier versions stay valid.
fn wav(dir: &Path, id: &str, q: Quality) -> PathBuf {
    dir.join(if q == Quality::High { format!("{id}.wav") } else { format!("{id}.{}.wav", q.name()) })
}
/// What songs lost in our measurements, for one whose loss is not known.
// shortcut: a song played while it is still being made gets this for that whole play (2.5 to 6.5 dB were measured), estimate it in the child if that is heard
const USUAL_LIFT_DB: f64 = 4.0;
/// How many dB louder to play this instrumental so that it is as loud as the original.
pub fn lift_db(wav: &Path) -> f64 {
    fs::read_to_string(wav.with_extension("ok")).ok().and_then(|s| s.trim().parse().ok()).filter(|d: &f64| (0.0..=12.0).contains(d)).unwrap_or(USUAL_LIFT_DB)
}
/// This level's file is finished.
fn own_ready(dir: &Path, id: &str, q: Quality) -> bool { wav(dir, id, q).is_file() && wav(dir, id, q).with_extension("ok").is_file() }
/// A finished file at this level or a better one: Best answers a request for Fast or High, never the other way round.
fn ready_file(dir: &Path, id: &str, q: Quality) -> Option<PathBuf> {
    [Quality::Ultimate, Quality::Best, Quality::High, Quality::Fast].into_iter().filter(|b| *b >= q).find(|b| own_ready(dir, id, *b)).map(|b| wav(dir, id, b))
}
fn ready(dir: &Path, id: &str, q: Quality) -> bool { ready_file(dir, id, q).is_some() }

/// The song the worker is on. The decode and the child start at the same time for a cold song.
struct Cur {
    id: String,
    q: Quality,
    pcm: PathBuf,
    decoding: Option<Fut<Result<(), Failure>>>,
    stop: Arc<Notify>,
    decoded: bool,
    /// 0 until the child has been told to open it.
    run: u64,
    /// Times the child died on this song.
    losses: u8,
    /// Playhead last told to the child.
    at: f64,
    /// Last word from the child.
    last: Instant,
}

enum Out { Wake, Decoded(Result<(), Failure>), AheadDecoded(Result<(), Failure>), Spawned(Result<Spawned, SpawnError>), Event(Option<Event>), Timer }

struct Worker {
    sh: Arc<Shared>,
    be: Arc<dyn Backend>,
    dir: PathBuf,
    t: Timing,
    child: Option<Link>,
    spawning: Option<Fut<Result<Spawned, SpawnError>>>,
    cur: Option<Cur>,
    /// The next song, decoded while the model works on `cur`, so the card never waits for yt-dlp.
    ahead: Option<Cur>,
    count: u64,
    idle_since: Option<Instant>,
    /// The device `child` runs on, and whether it is the processor.
    device: Option<String>,
    slow: bool,
    /// See `Spawned`.
    only_for: Option<bool>,
    /// `child`, or the one being started, is for Ultimate's main model.
    ultimate: bool,
    /// A child died: the next start trusts nothing from last time.
    careful: bool,
    /// Devices that died twice on one song: not tried again.
    bad: Vec<String>,
    /// The `epoch` for which starting with nothing to do failed: not retried until it is switched off and on.
    warm_failed: Option<u64>,
}

impl Worker {
    fn new(sh: Arc<Shared>, be: Arc<dyn Backend>, dir: PathBuf, t: Timing) -> Self {
        Self { sh, be, dir, t, child: None, spawning: None, cur: None, ahead: None, count: 0, idle_since: None, device: None, slow: false, only_for: None, ultimate: false, careful: false, bad: vec![], warm_failed: None }
    }

    async fn run(mut self) {
        loop {
            if self.sh.st.lock().unwrap().closing { return self.close().await; }
            self.reconcile().await;
            match self.wait().await {
                Out::Wake => {}
                Out::Decoded(r) => self.decoded(r).await,
                Out::AheadDecoded(r) => self.ahead_decoded(r).await,
                Out::Spawned(r) => self.spawned(r).await,
                Out::Event(Some(Event::Line(v))) => self.line(v).await,
                Out::Event(Some(Event::Exited(m))) => self.child_lost(m).await,
                Out::Event(None) => self.child_lost("vocal removal stopped".into()).await,
                Out::Timer => self.timer().await,
            }
        }
    }

    /// The wanted songs that are not finished at level `q` or failed, most urgent first.
    fn pending(&self, q: Quality) -> Vec<String> {
        let (list, failed) = { let s = self.sh.st.lock().unwrap(); (s.list.clone(), s.failed.clone()) };
        list.into_iter().filter(|id| !failed.contains_key(id) && !ready(&self.dir, id, q)).collect()
    }

    /// The first of them, and the playhead for it.
    fn target(&self, q: Quality) -> Option<(String, f64)> {
        let (first, at) = { let s = self.sh.st.lock().unwrap(); (s.list.first().cloned(), s.at) };
        let id = self.pending(q).into_iter().next()?;
        Some((id.clone(), if first.as_ref() == Some(&id) { at } else { 0.0 }))
    }

    fn start_decode(&mut self, id: String, at: f64, q: Quality) -> Cur {
        self.count += 1;
        let (pcm, stop) = (self.dir.join(format!("{id}.{}.pcm", self.count)), Arc::new(Notify::new()));
        let decoding = self.be.decode(id.clone(), pcm.clone(), stop.clone());
        Cur { id, q, pcm, decoding: Some(decoding), stop, decoded: false, run: 0, losses: 0, at, last: Instant::now() }
    }

    fn set_engine(&self, f: impl FnOnce(&mut Engine)) { f(&mut self.sh.st.lock().unwrap().engine); }

    /// Makes the current song the wanted one, and tells the child what it must know.
    async fn reconcile(&mut self) {
        let (q, enabled, release, epoch) = { let s = self.sh.st.lock().unwrap(); (s.level(), s.enabled, s.release, s.epoch) };
        // a passing failure has had its wait: the song is pending again
        self.sh.st.lock().unwrap().failed.retain(|_, f| f.retry.map_or(true, |t| t > Instant::now()));
        // finished, but the child's last line has not arrived yet: close the song the normal way
        if self.cur.as_ref().is_some_and(|c| own_ready(&self.dir, &c.id, c.q)) {
            if let Some(c) = self.cur.as_mut() { c.run = 0; }
            self.complete().await;
        }
        // the level was changed: what runs is for the old one
        if self.cur.as_ref().is_some_and(|c| c.q != q) { self.abandon().await; }
        if self.ahead.as_ref().is_some_and(|a| a.q != q) { self.drop_ahead().await; }
        // a search (or download) for the other main model would be waited for in vain
        let other = self.ultimate != (q == Quality::Ultimate);
        if other && self.spawning.take().is_some() { self.set_engine(|e| *e = Engine::default()); }
        // a child with the one model the other levels do not use, or with the other main model (Fast uses neither)
        if self.child.is_some() && (self.only_for.is_some_and(|fast| fast != (q == Quality::Fast)) || (other && q != Quality::Fast)) {
            self.abandon().await;
            if let Some(l) = self.child.take() { l.kill().await; }
        }
        let want = self.target(q);
        if self.cur.as_ref().is_some_and(|c| Some(&c.id) != want.as_ref().map(|w| &w.0)) { self.abandon().await; }
        if let Some((id, at)) = &want {
            if self.cur.is_none() {
                if self.ahead.as_ref().is_some_and(|a| a.id != *id) { self.drop_ahead().await; }
                let mut c = match self.ahead.take() { Some(a) => a, None => self.start_decode(id.clone(), *at, q) };
                (c.at, c.last) = (*at, Instant::now());
                self.sh.st.lock().unwrap().working = Some(id.clone());
                self.cur = Some(c);
            }
        }
        // switched off while a device was still being looked for (or the model downloaded): dropping it stops its processes
        if want.is_none() && release && self.spawning.take().is_some() { self.set_engine(|e| *e = Engine::default()); }
        if (want.is_some() || (enabled && self.warm_failed != Some(epoch))) && self.child.is_none() && self.spawning.is_none() {
            self.set_engine(|e| *e = Engine { state: EngineState::Starting, ..Default::default() });
            self.ultimate = q == Quality::Ultimate;
            self.spawning = Some(Box::pin(find_engine(self.be.clone(), self.bad.clone(), q, self.careful, self.t)));
        }
        if let (Some((_, at)), Some(c), Some(l)) = (&want, self.cur.as_mut(), self.child.as_ref()) {
            if c.decoded && c.run == 0 {
                self.count += 1;
                (c.run, c.at, c.last) = (self.count, *at, Instant::now());
                l.send(json!({ "open": c.id, "run": c.run, "pcm": c.pcm.display().to_string(), "wav": wav(&self.dir, &c.id, c.q).display().to_string(), "at": at, "quality": c.q.name() }));
            } else if c.run > 0 && c.at != *at {
                c.at = *at;
                l.send(json!({ "at": at }));
            }
        }
        // the song after this one is decoded while the model works, one ahead at most
        if self.ahead.is_none() && self.cur.as_ref().is_some_and(|c| c.decoded) {
            if let Some(next) = self.pending(q).into_iter().nth(1) { self.ahead = Some(self.start_decode(next, 0.0, q)); }
        }
        self.idle_since = if self.cur.is_none() && self.child.is_some() { self.idle_since.or(Some(Instant::now())) } else { None };
    }

    async fn wait(&mut self) -> Out {
        let idle = { let s = self.sh.st.lock().unwrap(); if s.enabled { None } else if s.release { Some(Duration::ZERO) } else { Some(self.t.idle) } };
        let chunk = if self.slow { self.t.chunk_cpu } else { self.t.chunk };
        let timer = match &self.cur {
            Some(c) if c.run > 0 => Some(c.last + chunk),
            Some(_) => None,
            None => self.idle_since.zip(idle).map(|(t, d)| t + d),
        };
        let retry = self.sh.st.lock().unwrap().failed.values().filter_map(|f| f.retry).min();
        let Self { sh, child, spawning, cur, ahead, .. } = self;
        tokio::select! {
            _ = sh.wake.notified() => Out::Wake,
            _ = async { match retry { Some(t) => tokio::time::sleep_until(t).await, None => std::future::pending().await } } => Out::Wake,
            r = async { match cur.as_mut().and_then(|c| c.decoding.as_mut()) { Some(f) => f.await, None => std::future::pending().await } } => Out::Decoded(r),
            r = async { match ahead.as_mut().and_then(|c| c.decoding.as_mut()) { Some(f) => f.await, None => std::future::pending().await } } => Out::AheadDecoded(r),
            r = async { match spawning.as_mut() { Some(f) => f.await, None => std::future::pending().await } } => Out::Spawned(r),
            e = async { match child.as_mut() { Some(l) => l.rx.recv().await, None => std::future::pending().await } } => Out::Event(e),
            _ = async { match timer { Some(t) => tokio::time::sleep_until(t).await, None => std::future::pending().await } } => Out::Timer,
        }
    }

    async fn decoded(&mut self, r: Result<(), Failure>) {
        let Some(c) = self.cur.as_mut() else { return };
        c.decoding = None;
        match r { Ok(()) => c.decoded = true, Err(e) => self.fail(e).await }
    }

    async fn ahead_decoded(&mut self, r: Result<(), Failure>) {
        let Some(a) = self.ahead.as_mut() else { return };
        a.decoding = None;
        match r {
            Ok(()) => a.decoded = true,
            Err(e) => { // its turn will not come: say so now
                let a = self.ahead.take().expect("there");
                eprintln!("[vocals] {}: {}", a.id, e.text());
                self.sh.st.lock().unwrap().failed.insert(a.id, e);
                remove_file(a.pcm).await;
            }
        }
    }

    async fn spawned(&mut self, r: Result<Spawned, SpawnError>) {
        self.spawning = None;
        match r {
            Ok(sp) => {
                self.child = Some(sp.link);
                (self.device, self.slow, self.only_for, self.careful) = (Some(sp.device.clone()), sp.slow, sp.only_for, false);
                self.set_engine(|e| *e = Engine { state: EngineState::Ready, device: Some(sp.device), slow: sp.slow, error: None, tried: sp.tried });
            }
            Err(e) if self.on_ultimate() => self.fall_back(&e.error).await,
            Err(e) => {
                eprintln!("[vocals] {}", e.error);
                let epoch = {
                    let mut s = self.sh.st.lock().unwrap();
                    s.engine = Engine { state: EngineState::Failed, error: Some(e.error.clone()), tried: e.tried, ..Default::default() };
                    // every device failed: the songs cannot wait for a child that will not come
                    for id in s.list.clone() { s.failed.entry(id).or_insert_with(|| Failure::fixed(e.error.clone())); }
                    s.epoch
                };
                self.warm_failed = Some(epoch);
                self.fail(Failure::fixed(e.error)).await;
                self.drop_ahead().await;
            }
        }
    }

    /// The work at hand is Ultimate's: what goes wrong with it is answered by Best.
    fn on_ultimate(&self) -> bool { self.ultimate && self.sh.st.lock().unwrap().level() == Quality::Ultimate }

    /// Ultimate could not be fetched, loaded or run: the child goes, and the same songs are made again at Best.
    async fn fall_back(&mut self, why: &str) {
        self.be.log(&format!("{} | Ultimate failed, using Best: {}", stamp(), why.replace(['\r', '\n'], " ")));
        self.abandon().await;
        self.drop_ahead().await;
        if let Some(l) = self.child.take() { l.kill().await; }
        let mut s = self.sh.st.lock().unwrap();
        s.fallback = true;
        s.engine = Engine::default();
        s.live.clear();
        s.progress.clear();
    }

    async fn line(&mut self, v: Value) {
        if let Some(m) = v["fatal"].as_str() { // it exits by itself, and would fail the same way again
            if self.on_ultimate() { return self.fall_back(m).await; }
            if let Some(l) = self.child.take() { l.kill().await; }
            self.set_engine(|e| e.state = EngineState::Off);
            return self.fail(Failure::fixed(m)).await;
        }
        let Some(c) = self.cur.as_mut().filter(|c| v["run"] == c.run) else { return }; // not about this open: stale
        c.last = Instant::now();
        // after either, the child has dropped the song itself
        if let Some(e) = v["error"].as_str() {
            c.run = 0;
            if v["model"] == true && self.on_ultimate() { return self.fall_back(e).await; } // out of graphics memory ends up here
            return self.fail(Failure::fixed(e)).await;
        }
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

    /// The child exited, hung, or never started. The song gets another try, and when the same device has died twice on
    /// it, the next device gets it.
    async fn child_lost(&mut self, msg: String) {
        if let Some(l) = self.child.take() { l.kill().await; }
        self.careful = true;
        if self.on_ultimate() { return self.fall_back(&msg).await; }
        self.set_engine(|e| e.state = EngineState::Off);
        let Some(c) = self.cur.as_mut() else {
            self.warm_failed = Some(self.sh.st.lock().unwrap().epoch); // nothing to do for it: no restart loop
            return;
        };
        c.losses += 1;
        if c.losses >= 3 { return self.fail(Failure::fixed(msg)).await; }
        if c.losses == 2 { if let Some(d) = self.device.take() { self.bad.push(d); } }
        c.run = 0; // the next pass starts a new child and opens the song again
    }

    async fn timer(&mut self) {
        if self.cur.as_ref().is_some_and(|c| c.run > 0) {
            self.child_lost("vocal removal stopped responding".into()).await;
        } else if self.cur.is_none() {
            if let Some(l) = self.child.take() { l.kill().await; } // gives the GPU memory back
            self.set_engine(|e| e.state = EngineState::Off);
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

    async fn drop_ahead(&mut self) {
        let Some(mut a) = self.ahead.take() else { return };
        if let Some(f) = a.decoding.take() { a.stop.notify_one(); let _ = f.await; }
        remove_file(a.pcm).await;
    }

    async fn fail(&mut self, failure: Failure) {
        let Some(c) = self.abandon().await else { return };
        eprintln!("[vocals] {}: {}", c.id, failure.text());
        let mut s = self.sh.st.lock().unwrap();
        s.live.remove(&c.id);
        s.failed.insert(c.id, failure);
    }

    async fn complete(&mut self) {
        let Some((id, q)) = self.cur.as_ref().map(|c| (c.id.clone(), c.q)) else { return };
        if !own_ready(&self.dir, &id, q) { return self.fail(Failure::fixed("the instrumental file is missing")).await; }
        self.abandon().await;
        let keep = {
            let mut s = self.sh.st.lock().unwrap();
            s.progress.remove(&id);
            s.live.remove(&id);
            s.list.iter().cloned().chain([id]).collect::<Vec<_>>()
        };
        let keep = in_use(&self.dir, &keep, q);
        let dir = self.dir.clone();
        let _ = tokio::task::spawn_blocking(move || evict(&dir, &keep, CACHE_BYTES)).await;
    }

    async fn close(&mut self) {
        self.abandon().await;
        self.drop_ahead().await;
        self.spawning = None;
        if let Some(l) = self.child.take() { l.kill().await; }
    }
}

async fn remove_file(p: PathBuf) { let _ = tokio::task::spawn_blocking(move || fs::remove_file(p)).await; }

/// What `/health` says about vocal removal on a PC with these cards.
fn features_for(gpus: &[gpu::Gpu]) -> Value {
    let mut levels = vec!["fast", "high", "best"];
    if gpus.iter().any(fits_ultimate) { levels.push("ultimate"); }
    json!({ "vocalsMax": MAX_IDS, "vocalQualities": levels })
}

/// The scout is optional: when it cannot be fetched the main model does all the work, as it did before there was a scout.
async fn ensure_models(dir: &Path, q: Quality) -> Result<ModelPaths, String> {
    let scout = ensure_model(dir, &SCOUT_MODEL).await.map_err(|e| eprintln!("[vocals] scout: {e}")).ok();
    let main = match q {
        Quality::Fast if scout.is_some() => Some(dir.join(MAIN_MODEL.name)).filter(|p| p.is_file()),
        Quality::Ultimate if scout.is_none() => return Err("the fast model, which Ultimate needs too, could not be downloaded".into()),
        Quality::Ultimate => Some(ensure_model(dir, &ULTIMATE_MODEL).await?),
        _ => Some(ensure_model(dir, &MAIN_MODEL).await?),
    };
    Ok(ModelPaths { main, scout })
}

/// Download once, resuming a partial file. Windows ships curl, so no HTTP client is added.
async fn ensure_model(dir: &Path, m: &ModelFile) -> Result<PathBuf, String> {
    let model = dir.join(m.name);
    if model.is_file() { return Ok(model); }
    let part = model.with_extension("part");
    if fs::metadata(&part).map_or(0, |m| m.len()) != m.bytes {
        let curl = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or("C:\\Windows".into())).join("System32\\curl.exe");
        let status = Command::new(curl)
            .args(["--fail", "--location", "--silent", "--connect-timeout", "10", "--continue-at", "-", "--speed-limit", "1000", "--speed-time", "60", "--output"])
            .arg(&part).arg(m.url)
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
            .creation_flags(HIDDEN_LOW_PRIORITY).kill_on_drop(true)
            .status().await.map_err(|e| format!("cannot start curl: {e}"))?;
        if !status.success() { return Err(format!("model download failed ({status})")); }
    }
    let p = part.clone();
    let hash = tokio::task::spawn_blocking(move || sha256(&p)).await.map_err(|e| e.to_string())??;
    if hash != m.sha256 {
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

/// The bundled mpv decodes and resamples the same stream it would play, so both versions line up.
pub(crate) async fn decode(mpv: PathBuf, ytdlp: PathBuf, clips: Arc<Clips>, id: String, pcm: PathBuf, stop: Arc<Notify>) -> Result<(), Failure> {
    // a task of its own: stopping the decode must not throw away a lookup that the player may be waiting for
    let look = tokio::spawn({ let (clips, id) = (clips.clone(), id.clone()); async move { clips.audio(&id).await } });
    let address = tokio::select! {
        r = look => r.map_err(|e| Failure::fixed(e.to_string()))??,
        _ = stop.notified() => return Err(Failure::fixed("stopped")),
    };
    let mut cmd = Command::new(mpv);
    cmd.args(["--no-config", "--no-video", "--no-terminal", "--ao=pcm", "--ao-pcm-waveheader=no", "--audio-format=float", "--audio-channels=stereo"])
        .arg(format!("--audio-samplerate={}", dsp::SAMPLE_RATE))
        .arg(format!("--length={}", MAX_SECONDS + 1))
        .arg(format!("--ao-pcm-file={}", pcm.display()));
    match &address {
        Some(a) => cmd.arg("--no-ytdl").arg(a),
        None => cmd.arg("--ytdl-format=bestaudio").arg(format!("--script-opts=ytdl_hook-ytdl_path={}", ytdlp.display()))
            .arg(format!("https://www.youtube.com/watch?v={id}")),
    };
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .creation_flags(HIDDEN_LOW_PRIORITY).kill_on_drop(true)
        .spawn().map_err(|e| Failure::fixed(format!("cannot start mpv: {e}")))?;
    let waited = tokio::select! {
        r = timeout(Duration::from_secs(180), child.wait()) => Some(r),
        _ = stop.notified() => None,
    };
    let status = match waited {
        Some(Ok(r)) => r.map_err(|e| Failure::fixed(format!("cannot start mpv: {e}")))?,
        other => { // gone before this returns: the updater and the cache cleanup need the files free
            let _ = child.kill().await;
            return Err(if other.is_none() { Failure::fixed("stopped") } else { clips.broken(&id, "Loading the song took too long.") });
        }
    };
    let seconds = fs::metadata(&pcm).map_or(0, |m| m.len()) / (dsp::SAMPLE_RATE as u64 * 8);
    if !status.success() || seconds == 0 { return Err(clips.broken(&id, "Could not load the song.")); }
    if seconds > MAX_SECONDS { return Err(Failure::fixed("longer than 15 minutes")); }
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

/// The one file each wanted song plays from at level `q`. A wanted song's file is never deleted, even above the limit:
/// the worker would make it again at once, over and over. MAX_IDS and MAX_SECONDS bound that to about 6 GB.
fn in_use(dir: &Path, ids: &[String], q: Quality) -> Vec<PathBuf> {
    ids.iter().map(|id| ready_file(dir, id, q).unwrap_or_else(|| wav(dir, id, q))).collect()
}

/// Deletes the least recently played instrumentals (both files) above `max` bytes, never a file in `keep`.
fn evict(dir: &Path, keep: &[PathBuf], max: u64) {
    let mut all = files(dir, &["wav"]);
    all.sort_by_key(|(_, m)| m.modified().ok());
    let mut total: u64 = all.iter().map(|(_, m)| m.len()).sum();
    for (p, m) in all {
        if total <= max { return; }
        if keep.contains(&p) { continue; }
        // a file mpv is playing cannot be deleted on Windows; it goes next time
        if fs::remove_file(&p).is_ok() { total -= m.len(); let _ = fs::remove_file(p.with_extension("ok")); }
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::{dsp::{Quality, Separator}, video::Clips};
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
            let all = String::from_utf8(self.out.0.lock().unwrap().clone()).unwrap();
            let done = &all[..all.rfind('\n').map_or(0, |i| i + 1)]; // a line still being written is not there yet
            done.lines().map(|l| serde_json::from_str(l).unwrap()).collect()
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
        c.send(open(B, 2, &pcm, &d.join("b.wav"), 0.0));
        let l = c.until("run 2 ready", |l| is(l, 2, "ready"));
        // a chunk that had started is finished first, so a slow machine may see one of the four
        assert!(!l.iter().any(|v| v["run"] == 1 && v["done"].as_u64() > Some(1)), "the first song ran on");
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
        model_error: Mutex<Option<String>>,
        decode_errors: Mutex<HashSet<String>>,
        /// Songs whose next decode fails for a passing reason.
        flaky: Mutex<HashSet<String>>,
        gpus: Mutex<Vec<gpu::Gpu>>,
        /// What each new child says first, in order; a missing entry is `Hello`.
        script: Mutex<std::collections::VecDeque<First>>,
        /// The device argument of each child started.
        launched: Mutex<Vec<String>>,
        /// The models each was started with, and whether there is a scout.
        sets: Mutex<Vec<Set>>,
        scout: AtomicBool,
        remembered: Mutex<Option<(String, bool)>>,
        log: Mutex<Vec<String>>,
    }
    enum First { Hello, Fatal(String), Exit(String), Silent }
    impl FakeInner {
        fn new() -> Self {
            Self {
                decodes: Default::default(), gate: Arc::new(Semaphore::new(0)), ends: Default::default(), model_error: Default::default(),
                decode_errors: Default::default(), flaky: Default::default(), gpus: Mutex::new(vec![gpu::Gpu { index: 0, name: "Test Card".into(), vram: 8 << 30 }]),
                script: Default::default(), launched: Default::default(), sets: Default::default(), scout: AtomicBool::new(false), remembered: Default::default(), log: Default::default(),
            }
        }
    }
    impl FakeInner {
        fn gone_first_link(&self) -> bool { self.ends.lock().unwrap().first().is_some_and(|e| e.gone.load(SeqCst)) }
    }
    struct Fake(Arc<FakeInner>);
    impl Backend for Fake {
        fn decode(&self, id: String, _pcm: PathBuf, stop: Arc<Notify>) -> Fut<Result<(), Failure>> {
            let i = self.0.clone();
            i.decodes.lock().unwrap().push(id.clone());
            Box::pin(async move {
                tokio::select! {
                    p = i.gate.acquire() => { p.unwrap().forget(); }
                    _ = stop.notified() => return Err(Failure::fixed("stopped")),
                }
                if i.flaky.lock().unwrap().remove(&id) {
                    let mut f = Failure::fixed("No answer.");
                    f.retry = Some(Instant::now() + Duration::from_millis(150));
                    return Err(f);
                }
                if i.decode_errors.lock().unwrap().contains(&id) { Err(Failure::fixed("no such video")) } else { Ok(()) }
            })
        }
        fn models(&self, _q: Quality) -> Fut<Result<ModelPaths, String>> {
            let (e, scout) = (self.0.model_error.lock().unwrap().clone(), self.0.scout.load(SeqCst).then(|| PathBuf::from("scout.onnx")));
            Box::pin(async move { e.map_or(Ok(ModelPaths { main: Some("model.onnx".into()), scout }), Err) })
        }
        fn gpus(&self) -> Vec<gpu::Gpu> { self.0.gpus.lock().unwrap().clone() }
        fn last_good(&self) -> Option<(String, bool)> { self.0.remembered.lock().unwrap().clone() }
        fn remember(&self, name: &str, safe: bool) { *self.0.remembered.lock().unwrap() = Some((name.into(), safe)); }
        fn launch(&self, _models: &ModelPaths, set: Set, device: &Device) -> Result<Link, String> {
            self.0.sets.lock().unwrap().push(set);
            let (link, ends) = fake_link();
            match self.0.script.lock().unwrap().pop_front().unwrap_or(First::Hello) {
                First::Hello => { let _ = ends.ev.send(Event::Line(json!({ "hello": true }))); }
                First::Fatal(m) => { let _ = ends.ev.send(Event::Line(json!({ "fatal": m, "runtime": m.contains("runtime") }))); }
                First::Exit(m) => { let _ = ends.ev.send(Event::Exited(m)); }
                First::Silent => {}
            }
            self.0.launched.lock().unwrap().push(device.arg());
            self.0.ends.lock().unwrap().push(ends);
            Ok(link)
        }
        fn log(&self, line: &str) { self.0.log.lock().unwrap().push(line.into()); }
    }

    struct H { v: Vocals, f: Arc<FakeInner>, dir: PathBuf }

    fn harness_with(chunk_ms: u64, idle_ms: u64) -> H {
        let (dir, f) = (tmp(), Arc::new(FakeInner::new()));
        let timing = Timing {
            chunk: Duration::from_millis(chunk_ms), chunk_cpu: Duration::from_millis(chunk_ms * 4), idle: Duration::from_millis(idle_ms),
            hello: Duration::from_millis(300), hello_cpu: Duration::from_millis(600),
        };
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
            fs::write(wav(&self.dir, id, Quality::High), b"x").unwrap();
            fs::write(wav(&self.dir, id, Quality::High).with_extension("ok"), b"").unwrap();
            self.say(n, json!({ "run": run, "id": id, "ready": true }));
        }
    }

    #[tokio::test]
    async fn rejects_bad_input() {
        let h = harness();
        for b in [json!({}), json!({ "videoIds": "x" }), json!({ "videoIds": ["../../evil"] }), json!({ "videoIds": [1] }),
                  json!({ "videoIds": vec![A; 21] }), json!({ "videoIds": [A], "enabled": "yes" }), json!({ "videoIds": [A], "quality": "ultra" }), json!({ "videoIds": [A], "at": -1 }), json!({ "videoIds": [A], "at": "3" })] {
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
    async fn a_passing_failure_goes_failed_working_live_by_itself() {
        let h = harness();
        h.permits(10);
        h.f.flaky.lock().unwrap().insert(A.into());
        let r = h.until(&[A], A, "failed").await;
        assert_eq!(r["songs"][A]["error"], "No answer. Trying again in 1 min.");
        let o = h.cmd(0).await; // nobody asked again: the worker did
        assert_eq!(o["open"], A);
        h.until(&[A], A, "working").await;
        fs::write(wav(&h.dir, A, Quality::High), b"x").unwrap(); // what the child leaves while it works
        h.say(0, prog(o["run"].as_u64().unwrap(), A, 2, 10, 100.0, Some((0.0, 60.0))));
        h.until(&[A], A, "live").await;
        assert_eq!(h.decodes(), [A, A]);
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn polling_again_changes_nothing() {
        let h = harness();
        h.permits(10);
        h.poll(&[A, B], None);
        let first = h.cmd(0).await;
        for _ in 0..20 { h.poll(&[A, B], None); tokio::time::sleep(Duration::from_millis(2)).await; }
        assert_eq!(h.decodes(), [A, B]); // B is decoded ahead, once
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
        assert_eq!(h.decodes(), [A, B, C, A, B]); // the preempted songs are decoded again, A ahead while C ran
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
        fs::write(wav(&h.dir, A, Quality::High), b"x").unwrap();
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
        fs::write(wav(&h.dir, B, Quality::High), b"x").unwrap(); // the child creates it when it opens the song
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
    async fn a_crash_restarts_the_song_on_the_same_device_then_on_the_next_and_then_fails_it() {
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
        let o3 = h.cmd(2).await; // the same card died twice on this song: the next candidate
        assert_eq!(o3["open"], A);
        assert_eq!(*h.f.launched.lock().unwrap(), ["gpu:0", "gpu:0", "gpu:0:safe"]);
        assert_eq!(h.poll(&ids, None)["engine"]["device"], "Test Card (safe mode)");
        h.exit(2, "boom 3");
        let r = h.until(&ids, A, "failed").await;
        assert_eq!(r["songs"][A]["error"], "boom 3");
        let o4 = h.cmd(3).await;
        assert_eq!(o4["open"], B);
        h.finish(B, 3, o4["run"].as_u64().unwrap());
        h.until(&ids, B, "ready").await;
        assert_eq!(h.decodes(), [A, B]); // the retries did not decode again, and B was decoded ahead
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
        *h.f.model_error.lock().unwrap() = Some("model download failed".into());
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
        assert!(!wav(&h.dir, A, Quality::High).exists());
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
        evict(&d, &[d.join("a.wav")], 20);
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

    // ---- devices, quality and the app's own settings ----

    #[test]
    fn a_run_at_every_quality_ends_equal_to_the_whole_song() {
        let mix = song(30.0);
        for q in [Quality::Fast, Quality::High, Quality::Best] {
            let d = tmp();
            let mut want = Separator::with_quality(mix.clone(), q);
            for c in 0..want.chunks_done().len() { want.run_chunk(c, half).unwrap(); }
            let want: Vec<f32> = (0..want.segments()).flat_map(|k| want.render(k)).collect();
            let wav = d.join("a.wav");
            let mut run = Run::open_at("a".into(), 1, &write_pcm(&d, "a.pcm", &mix), &wav, 20.0, q, false).unwrap();
            loop {
                let finished = run.step(&mut half).unwrap();
                assert_eq!(finished, wav.with_extension("ok").exists(), "{q:?}"); // the marker comes with the last segment only
                if finished { break; }
            }
            // the chunks ran in another order than the reference: sums of 3 or 4 passes differ in the last bit
            let worst = read_wav(&wav).iter().zip(&want).fold(0f32, |m, (a, b)| m.max((a - b).abs()));
            assert!(worst < 1e-5, "{q:?}: {worst}");
        }
    }

    #[test]
    fn the_child_opens_a_song_at_the_quality_it_is_told() {
        let (d, mix) = (tmp(), song(20.0));
        let c = Served::start(0);
        let mut o = open(A, 1, &write_pcm(&d, "a.pcm", &mix), &d.join("a.fast.wav"), 0.0);
        o["quality"] = json!("fast");
        c.send(o);
        let l = c.until("ready", |l| is(l, 1, "ready"));
        let chunks = Separator::with_quality(mix, Quality::Fast).chunks_done().len() as u64;
        assert!(chunks < 5 && l.iter().any(|v| v["of"] == chunks), "{l:?}"); // 3 chunks, not the 6 of High
        c.end();
    }

    #[test]
    fn a_device_is_proved_with_a_chunk_of_noise() {
        assert!(prove(Net::Main, false, &mut |s: Vec<f32>| Ok(s)).is_ok());
        assert!(prove(Net::Main, false, &mut |s: Vec<f32>| Ok(vec![f32::NAN; s.len()])).is_err());
        assert!(prove(Net::Main, false, &mut |_: Vec<f32>| Ok(vec![0.0; 10])).is_err());
        assert_eq!(prove(Net::Main, false, &mut |_: Vec<f32>| Err("device lost".into())), Err("device lost".into()));
        let mut seen = 0;
        prove(Net::Main, false, &mut |s: Vec<f32>| { seen = s.len(); assert!(s.iter().any(|v| *v != 0.0)); Ok(s) }).unwrap();
        assert_eq!(seen, dsp::SPEC_LEN);
    }

    fn engine(h: &H, ids: &[&str]) -> Value { h.poll(ids, None)["engine"].clone() }

    async fn engine_is(h: &H, ids: &[&str], state: &str) -> Value {
        for _ in 0..600 {
            let e = engine(h, ids);
            if e["state"] == state { return e; }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("the engine never became {state}: {}", engine(h, ids));
    }

    #[tokio::test]
    async fn a_card_that_fails_its_test_gives_way_to_the_next_device_and_the_one_that_works_is_remembered() {
        let h = harness();
        h.permits(10);
        h.f.script.lock().unwrap().push_back(First::Fatal("the device returned garbage instead of a result".into()));
        h.poll(&[A], None);
        let e = engine_is(&h, &[A], "ready").await;
        assert_eq!(e["device"], "Test Card (safe mode)");
        assert_eq!((e["slow"].clone(), e["tried"].as_array().unwrap().len()), (json!(false), 1));
        assert_eq!(e["tried"][0], json!({ "device": "Test Card", "error": "the device returned garbage instead of a result" }));
        assert_eq!(*h.f.launched.lock().unwrap(), ["gpu:0", "gpu:0:safe"]);
        assert_eq!(*h.f.remembered.lock().unwrap(), Some(("Test Card".to_string(), true)));
        assert!(h.f.gone_first_link());
        assert_eq!(h.cmd(1).await["open"], A); // the song opens on the child that works
        assert_eq!(h.f.log.lock().unwrap().len(), 2); // one line per attempt
        assert!(h.f.log.lock().unwrap()[1].contains("Test Card (safe mode) | 8192 MB") && h.f.log.lock().unwrap()[1].ends_with("works"));
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn when_every_device_fails_the_songs_fail_with_every_attempt_listed() {
        let h = harness();
        h.permits(10);
        for m in ["one", "two"] { h.f.script.lock().unwrap().push_back(First::Fatal(m.into())); }
        h.f.script.lock().unwrap().push_back(First::Exit("vocal removal stopped (exit code: 0xc0000005)".into()));
        h.poll(&[A, B], None);
        let e = engine_is(&h, &[A, B], "failed").await;
        assert_eq!(e["tried"].as_array().unwrap().len(), 3);
        assert_eq!(e["tried"][2], json!({ "device": gpu::CPU_NAME, "error": "vocal removal stopped (exit code: 0xc0000005)" }));
        assert_eq!(*h.f.launched.lock().unwrap(), ["gpu:0", "gpu:0:safe", "cpu"]);
        assert!(e["error"].as_str().unwrap().contains("0xc0000005") && e.get("device").is_none());
        let r = h.until(&[A, B], A, "failed").await;
        assert_eq!(r["songs"][B]["state"], "failed"); // not stuck in the queue
        assert_eq!(h.children(), 3);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(h.children(), 3); // and no endless restarting
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn slow_is_reported_only_on_the_processor_and_a_silent_child_is_given_up_on() {
        let h = harness();
        h.permits(10);
        h.f.script.lock().unwrap().push_back(First::Silent);
        h.f.script.lock().unwrap().push_back(First::Fatal("boom".into()));
        h.poll(&[A], None);
        let e = engine_is(&h, &[A], "ready").await;
        assert_eq!((e["device"].clone(), e["slow"].clone()), (json!(gpu::CPU_NAME), json!(true)));
        assert_eq!(e["tried"][0]["error"], "did not answer in time");
        assert!(h.gone(0) && h.gone(1) && !h.gone(2));
        assert_eq!(*h.f.remembered.lock().unwrap(), None); // the card gets another chance next time
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn a_missing_runtime_stops_the_search_at_once() {
        let h = harness();
        h.permits(10);
        h.f.script.lock().unwrap().push_back(First::Fatal("needs the Microsoft Visual C++ runtime".into()));
        h.poll(&[A], None);
        let r = h.until(&[A], A, "failed").await;
        assert_eq!(r["songs"][A]["error"], "needs the Microsoft Visual C++ runtime");
        assert_eq!(*h.f.launched.lock().unwrap(), ["gpu:0"]); // the other devices would fail the same way
        assert_eq!(r["engine"]["tried"].as_array().unwrap().len(), 1);
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn a_pc_without_a_card_uses_the_processor() {
        let h = harness();
        h.permits(10);
        h.f.gpus.lock().unwrap().clear();
        h.poll(&[A], None);
        let e = engine_is(&h, &[A], "ready").await;
        assert_eq!((e["device"].clone(), e["slow"].clone()), (json!(gpu::CPU_NAME), json!(true)));
        assert_eq!(*h.f.launched.lock().unwrap(), ["cpu"]);
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn switched_on_it_starts_without_a_song_and_stays_up_and_off_it_goes_and_the_list_is_cleared() {
        let h = harness_with(60_000, 80);
        h.permits(10);
        assert_eq!(h.poll(&[], None)["engine"]["state"], "off"); // not enabled: nothing starts
        assert_eq!(h.children(), 0);
        let r = h.v.handle(&json!({ "videoIds": [], "enabled": true })).unwrap();
        assert_eq!(r["quality"], "high");
        engine_is(&h, &[], "ready").await;
        assert_eq!(h.children(), 1);
        tokio::time::sleep(Duration::from_millis(400)).await; // five times the idle time
        assert!(!h.gone(0), "an enabled child is not stopped for being idle");
        h.v.handle(&json!({ "videoIds": [A], "enabled": true })).unwrap();
        assert_eq!(h.cmd(0).await["open"], A);
        let r = h.v.handle(&json!({ "videoIds": [A], "enabled": false })).unwrap();
        assert_eq!(r["songs"], json!({})); // nothing is wanted any more
        for _ in 0..200 { if h.gone(0) { break; } tokio::time::sleep(Duration::from_millis(5)).await; }
        assert!(h.gone(0));
        assert_eq!(engine_is(&h, &[], "off").await["state"], "off");
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn switched_off_while_a_device_is_being_tried_it_stops_and_tries_no_other() {
        let h = harness();
        h.f.script.lock().unwrap().push_back(First::Silent);
        h.v.handle(&json!({ "videoIds": [], "enabled": true })).unwrap();
        engine_is(&h, &[], "starting").await;
        for _ in 0..200 { if h.children() == 1 { break; } tokio::time::sleep(Duration::from_millis(1)).await; }
        h.v.handle(&json!({ "videoIds": [], "enabled": false })).unwrap();
        engine_is(&h, &[], "off").await;
        tokio::time::sleep(Duration::from_millis(500)).await; // past the time a silent device is given
        assert_eq!(h.children(), 1);
        assert!(h.gone(0));
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn without_enabled_the_child_still_goes_after_the_idle_time() {
        let h = harness_with(60_000, 80);
        h.permits(10);
        h.poll(&[A], None);
        let o = h.cmd(0).await;
        h.finish(A, 0, o["run"].as_u64().unwrap());
        h.until(&[A], A, "ready").await;
        for _ in 0..100 { if h.gone(0) { break; } tokio::time::sleep(Duration::from_millis(10)).await; }
        assert!(h.gone(0));
        assert!(!h.dir.join(SETTINGS_FILE).exists()); // nothing was switched, nothing is written
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn the_settings_survive_a_new_vocals_that_then_starts_without_a_request() {
        let h = harness();
        h.v.handle(&json!({ "videoIds": [], "enabled": true, "quality": "best" })).unwrap();
        engine_is(&h, &[], "ready").await;
        h.v.shutdown().await;
        assert_eq!(fs::read_to_string(h.dir.join(SETTINGS_FILE)).unwrap(), r#"{"enabled":true,"quality":"best"}"#);
        let f = Arc::new(FakeInner::new());
        let again = Vocals::with_backend(h.dir.clone(), Arc::new(Fake(f.clone())), Timing { chunk: Duration::from_secs(60), chunk_cpu: Duration::from_secs(60), idle: Duration::from_secs(60), hello: Duration::from_secs(1), hello_cpu: Duration::from_secs(1) });
        assert_eq!(f.ends.lock().unwrap().len(), 0);
        again.start();
        for _ in 0..400 { if !f.ends.lock().unwrap().is_empty() { break; } tokio::time::sleep(Duration::from_millis(5)).await; }
        assert_eq!(f.ends.lock().unwrap().len(), 1);
        let r = again.handle(&json!({ "videoIds": [] })).unwrap(); // a body without enabled and quality leaves them
        assert_eq!(r["quality"], "best");
        again.shutdown().await;
        // a settings file that is garbage means defaults
        fs::write(h.dir.join(SETTINGS_FILE), b"{{").unwrap();
        assert_eq!(settings(&h.dir), (false, Quality::High));
    }

    #[tokio::test]
    async fn twenty_songs_are_accepted_and_twenty_one_are_not() {
        let h = harness();
        let ids: Vec<String> = (0..21).map(|i| format!("song{i:07}")).collect();
        assert!(h.v.handle(&json!({ "videoIds": &ids[..20] })).is_ok());
        assert!(h.v.handle(&json!({ "videoIds": &ids })).is_err());
        assert_eq!(features_for(&[]), json!({ "vocalsMax": 20, "vocalQualities": ["fast", "high", "best"] }));
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn changing_the_quality_mid_song_drops_the_run_and_starts_the_new_level() {
        let h = harness();
        h.permits(10);
        h.poll(&[A], None);
        let o1 = h.cmd(0).await;
        assert_eq!(o1["quality"], "high");
        assert!(o1["wav"].as_str().unwrap().ends_with("aaaaaaaaaaa.wav"));
        fs::write(wav(&h.dir, A, Quality::High), b"x").unwrap(); // the child creates it when it opens the song
        h.say(0, prog(o1["run"].as_u64().unwrap(), A, 1, 4, 10.0, Some((0.0, 8.0))));
        h.until(&[A], A, "live").await;
        let r = h.v.handle(&json!({ "videoIds": [A], "quality": "fast" })).unwrap();
        assert_eq!(r["quality"], "fast");
        assert_eq!(r["songs"][A], json!({ "state": "working", "progress": 0.0 })); // what was known about the other level (live) does not count
        assert_eq!(h.cmd(0).await, json!({ "stop": true }));
        let o2 = h.cmd(0).await;
        assert_eq!((o2["open"].as_str(), o2["quality"].as_str()), (Some(A), Some("fast")));
        assert!(o2["wav"].as_str().unwrap().ends_with("aaaaaaaaaaa.fast.wav"));
        assert_ne!(o1["run"], o2["run"]);
        assert_eq!(fs::read_to_string(h.dir.join(SETTINGS_FILE)).unwrap(), r#"{"enabled":false,"quality":"fast"}"#);
        h.say(0, json!({ "run": o1["run"], "id": A, "ready": true })); // the old run's word is stale
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert_ne!(h.poll(&[A], None)["songs"][A]["state"], "ready");
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn a_finished_best_file_answers_a_fast_or_high_request_but_not_the_other_way_round() {
        let h = harness();
        let touch = |q: Quality| { fs::write(wav(&h.dir, A, q), b"x").unwrap(); fs::write(wav(&h.dir, A, q).with_extension("ok"), b"").unwrap(); };
        let play = h.v.playable_fn();
        touch(Quality::Best);
        for q in ["fast", "high", "best"] {
            let r = h.v.handle(&json!({ "videoIds": [A], "quality": q })).unwrap();
            assert_eq!(r["songs"][A]["state"], "ready", "{q}");
            assert!(play(A).unwrap().ends_with("aaaaaaaaaaa.best.wav"));
        }
        fs::remove_file(wav(&h.dir, A, Quality::Best)).unwrap();
        touch(Quality::Fast);
        let r = h.v.handle(&json!({ "videoIds": [A], "quality": "fast" })).unwrap();
        assert_eq!((r["songs"][A]["state"].clone(), play(A).unwrap().file_name().unwrap().to_str().unwrap().to_string()), (json!("ready"), "aaaaaaaaaaa.fast.wav".to_string()));
        for q in ["high", "best"] {
            let r = h.v.handle(&json!({ "videoIds": [A], "quality": q })).unwrap();
            assert_ne!(r["songs"][A]["state"], "ready", "{q}");
            assert!(play(A).is_none(), "{q}"); // a Fast file is not played in place of a better one
        }
        assert!(ready(&h.dir, A, Quality::Fast) && !ready(&h.dir, A, Quality::High));
        h.v.shutdown().await;
    }

    #[test]
    fn the_cache_clean_up_keeps_the_file_a_wanted_song_plays_from_and_not_its_other_levels() {
        let d = tmp();
        for (i, n) in ["a.wav", "a.fast.wav", "b.best.wav", "c.wav", "d.wav"].iter().enumerate() {
            let p = d.join(n);
            fs::write(&p, [0u8; 10]).unwrap();
            fs::write(p.with_extension("ok"), b"").unwrap();
            fs::File::options().write(true).open(&p).unwrap().set_modified(std::time::UNIX_EPOCH + Duration::from_secs(1000 + i as u64)).unwrap();
        }
        evict(&d, &in_use(&d, &["a".into(), "b".into()], Quality::High), 20);
        for kept in ["a.wav", "a.ok", "b.best.wav", "b.best.ok"] { assert!(d.join(kept).exists(), "{kept}"); }
        for gone in ["a.fast.wav", "a.fast.ok", "c.wav", "c.ok", "d.wav"] { assert!(!d.join(gone).exists(), "{gone}"); }
    }

    #[test]
    fn the_log_keeps_its_last_200_lines_and_a_time_reads_like_one() {
        let d = tmp();
        fs::write(d.join(LOG_FILE), (0..500).map(|i| format!("line {i}\n")).collect::<String>()).unwrap();
        trim_log(&d);
        let text = fs::read_to_string(d.join(LOG_FILE)).unwrap();
        assert_eq!((text.lines().count(), text.lines().next()), (200, Some("line 300")));
        trim_log(&tmp()); // no file: nothing happens
        let t = stamp();
        assert!(t.starts_with("20") && t.len() == 19 && t.as_bytes()[10] == b' ', "{t}");
    }

    #[tokio::test]
    async fn the_next_song_is_decoded_while_the_model_works_on_this_one() {
        let h = harness();
        h.permits(10);
        h.poll(&[A, B, C], None);
        let a = h.cmd(0).await;
        for _ in 0..200 { if h.decodes().len() >= 2 { break; } tokio::time::sleep(Duration::from_millis(5)).await; }
        assert_eq!(h.decodes(), [A, B]); // B started before A finished, and only one ahead
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert_eq!(h.decodes(), [A, B]);
        h.finish(A, 0, a["run"].as_u64().unwrap());
        let b = h.cmd(0).await;
        assert_eq!(b["open"], B); // opens at once: its decode is done
        for _ in 0..200 { if h.decodes().len() >= 3 { break; } tokio::time::sleep(Duration::from_millis(5)).await; }
        assert_eq!(h.decodes(), [A, B, C]); // and not decoded a second time
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn a_song_that_cannot_be_decoded_ahead_fails_without_stopping_the_current_one() {
        let h = harness();
        h.permits(10);
        h.f.decode_errors.lock().unwrap().insert(B.into());
        h.poll(&[A, B], None);
        let a = h.cmd(0).await;
        let r = h.until(&[A, B], B, "failed").await;
        assert_eq!(r["songs"][B]["error"], "no such video");
        assert_eq!(r["songs"][A]["state"], "working");
        h.finish(A, 0, a["run"].as_u64().unwrap());
        h.until(&[A, B], A, "ready").await;
        h.v.shutdown().await;
    }

    // ---- the scout ----

    /// Two models that find different amounts; the main one is loaded once `main` is set, or fails.
    struct Pair { main: Arc<Mutex<Result<bool, String>>>, ran: Arc<Mutex<Vec<Net>>> }
    impl Models for Pair {
        fn run(&mut self, net: Net, spec: Vec<f32>) -> Result<Vec<f32>, String> {
            self.ran.lock().unwrap().push(net);
            std::thread::sleep(Duration::from_millis(5));
            half(spec)
        }
        fn scout(&self) -> bool { true }
        fn main_ready(&mut self) -> Result<bool, String> { self.main.lock().unwrap().clone() }
    }

    fn serve_pair(main: Result<bool, String>) -> (Served, Arc<Mutex<Result<bool, String>>>, Arc<Mutex<Vec<Net>>>) {
        let (tx, rx) = std::sync::mpsc::channel();
        let (out, main, ran) = (Sink::default(), Arc::new(Mutex::new(main)), Arc::new(Mutex::new(vec![])));
        let (mut o, pair) = (out.clone(), Pair { main: main.clone(), ran: ran.clone() });
        let thread = std::thread::spawn(move || serve(std::io::BufReader::new(Pipe(rx, vec![])), &mut o, pair));
        (Served { stdin: Some(tx), out, thread }, main, ran)
    }

    #[test]
    fn a_song_is_playable_from_the_scout_while_the_main_model_loads_and_finished_after() {
        let (d, mix) = (tmp(), song(30.0));
        let (c, main, ran) = serve_pair(Ok(false));
        let wav = d.join("a.wav");
        c.send(open(A, 1, &write_pcm(&d, "a.pcm", &mix), &wav, 0.0));
        c.until("the whole song playable", |l| l.iter().any(|v| v["from"] == 0.0 && v["to"] == v["end"]));
        std::thread::sleep(Duration::from_millis(200));
        assert!(!is(&c.lines(), 1, "ready") && !wav.with_extension("ok").exists()); // not final yet
        assert!(ran.lock().unwrap().iter().all(|n| *n == Net::Scout));
        c.send(json!({ "at": 12.0 })); // still answers while it waits
        c.until("an answer", |l| l.last().unwrap()["to"] == 30.0);
        *main.lock().unwrap() = Ok(true);
        c.until("ready", |l| is(l, 1, "ready"));
        assert!(ran.lock().unwrap().contains(&Net::Main) && wav.with_extension("ok").exists());
        c.end();
    }

    #[test]
    fn a_main_model_that_fails_to_load_ends_the_child_with_the_reason() {
        let (c, main, _) = serve_pair(Ok(false));
        *main.lock().unwrap() = Err("out of\nmemory".into());
        for _ in 0..400 { if c.thread.is_finished() { break; } std::thread::sleep(Duration::from_millis(5)); }
        assert!(c.thread.is_finished());
        assert_eq!(String::from_utf8(c.out.0.lock().unwrap().clone()).unwrap(), "out of memory\n");
    }

    fn scouted(vram_mb: u64) -> H {
        let h = harness();
        h.f.scout.store(true, SeqCst);
        h.f.gpus.lock().unwrap()[0].vram = vram_mb << 20;
        h.permits(10);
        h
    }
    fn sets(h: &H) -> Vec<Set> { h.f.sets.lock().unwrap().clone() }

    #[tokio::test]
    async fn a_card_loads_what_fits_and_starts_early_only_where_it_worked_before() {
        for (vram, known, want) in [(12_000, false, Set::Both), (12_000, true, Set::Early), (6_000, true, Set::Main)] {
            let h = scouted(vram);
            if known { *h.f.remembered.lock().unwrap() = Some(("Test Card".into(), false)); }
            h.poll(&[A], None);
            engine_is(&h, &[A], "ready").await;
            assert_eq!(sets(&h), [want], "{vram} {known}");
            h.v.shutdown().await;
        }
    }

    #[tokio::test]
    async fn both_models_that_do_not_work_give_way_to_the_main_one_on_the_same_card() {
        let h = scouted(12_000);
        h.f.script.lock().unwrap().push_back(First::Fatal("out of memory".into()));
        h.poll(&[A], None);
        engine_is(&h, &[A], "ready").await;
        assert_eq!((sets(&h), h.f.launched.lock().unwrap().clone()), (vec![Set::Both, Set::Main], vec!["gpu:0".to_string(), "gpu:0".into()]));
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn after_a_crash_the_early_start_is_not_trusted() {
        let h = scouted(12_000);
        *h.f.remembered.lock().unwrap() = Some(("Test Card".into(), false));
        h.poll(&[A], None);
        h.cmd(0).await;
        h.exit(0, "out of memory");
        assert_eq!(h.cmd(1).await["open"], A);
        assert_eq!(sets(&h), [Set::Early, Set::Both]);
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn changing_between_fast_and_the_rest_restarts_a_child_with_one_model_once() {
        let h = scouted(4_000);
        let ask = |q: &str| h.v.handle(&json!({ "videoIds": [A], "quality": q })).unwrap();
        ask("fast");
        assert_eq!(h.cmd(0).await["quality"], "fast");
        ask("high");
        assert_eq!(h.cmd(1).await["quality"], "high");
        assert!(h.gone(0));
        ask("best"); // the same models
        assert_eq!(h.cmd(1).await, json!({ "stop": true }));
        assert_eq!(h.cmd(1).await["quality"], "best");
        ask("fast");
        assert_eq!(h.cmd(2).await["quality"], "fast");
        assert_eq!(sets(&h), [Set::Scout, Set::Main, Set::Scout]);
        h.v.shutdown().await;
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
            if v["hello"] == true { continue; }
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

    /// KC_REAL_IDS (comma separated, default two songs) and KC_REAL_QUALITY: the queue through the real parent, child,
    /// mpv and yt-dlp, with vocal removal switched on and no room open.
    #[tokio::test]
    #[ignore]
    async fn real_queue_through_the_parent() {
        let (out, dir) = (real_out(), tmp());
        let _ = fs::hard_link(out.join("mel_patched.onnx"), dir.join(MODEL_FILE)).or_else(|_| fs::copy(out.join("mel_patched.onnx"), dir.join(MODEL_FILE)).map(|_| ()));
        let bin = |var: &str| PathBuf::from(std::env::var(var).unwrap_or_else(|_| panic!("{var}")));
        let ids = std::env::var("KC_REAL_IDS").unwrap_or("dQw4w9WgXcQ,9bZkp7q19f0".into());
        let ids: Vec<&str> = ids.split(',').collect();
        let quality = std::env::var("KC_REAL_QUALITY").unwrap_or("high".into());
        let v = Vocals::new(dir.clone(), bin("KC_MPV"), bin("KC_YTDLP"), Arc::new(Clips::new(bin("KC_YTDLP"), logger(dir.clone()), None)));
        let t0 = std::time::Instant::now();
        let mut at: HashMap<(String, String), Duration> = HashMap::new();
        let mut engine_ready = None;
        while t0.elapsed() < Duration::from_secs(900) {
            let r = v.handle(&json!({ "videoIds": ids, "at": 0, "enabled": true, "quality": quality })).unwrap();
            if r["engine"]["state"] == "ready" { engine_ready.get_or_insert((t0.elapsed(), r["engine"].clone())); }
            for id in &ids {
                let st = r["songs"][id]["state"].as_str().unwrap().to_string();
                assert_ne!(st, "failed", "{r}");
                at.entry((id.to_string(), st)).or_insert(t0.elapsed());
            }
            if ids.iter().all(|id| r["songs"][id]["state"] == "ready") { break; }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        println!("quality {quality}, engine ready {engine_ready:?}");
        for id in &ids {
            let t = |s: &str| at.get(&(id.to_string(), s.to_string())).map(|d| format!("{:.1}s", d.as_secs_f32()));
            println!("{id}: working {:?}, live {:?}, ready {:?}", t("working"), t("live"), t("ready"));
        }
        let play = v.playable_fn();
        assert!(ids.iter().all(|id| play(id).is_some()));
        println!("log:\n{}", fs::read_to_string(dir.join(LOG_FILE)).unwrap_or_default());
        v.shutdown().await;
    }

    #[tokio::test]
    #[ignore]
    async fn real_cold_song_through_the_parent() {
        let (out, dir) = (real_out(), tmp());
        let _ = fs::hard_link(out.join("mel_patched.onnx"), dir.join(MODEL_FILE)).or_else(|_| fs::copy(out.join("mel_patched.onnx"), dir.join(MODEL_FILE)).map(|_| ()));
        let bin = |var: &str| PathBuf::from(std::env::var(var).unwrap_or_else(|_| panic!("{var}")));
        let v = Vocals::new(dir.clone(), bin("KC_MPV"), bin("KC_YTDLP"), Arc::new(Clips::new(bin("KC_YTDLP"), logger(dir.clone()), None)));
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

    // ---- Ultimate ----

    fn card(mb: u64) -> gpu::Gpu { gpu::Gpu { index: 0, name: "Test Card".into(), vram: mb << 20 } }

    /// Switched to Ultimate on a card with `mb` of memory, with the scout there.
    fn ultimate(mb: u64) -> H {
        let h = harness();
        *h.f.gpus.lock().unwrap() = vec![card(mb)];
        h.f.scout.store(true, SeqCst);
        h.permits(20);
        h.v.handle(&json!({ "videoIds": [A], "quality": "ultimate" })).unwrap();
        h
    }

    #[test]
    fn the_lift_comes_from_the_marker_or_is_the_usual_one() {
        let wav = tmp().join("a.wav");
        assert_eq!(lift_db(&wav), USUAL_LIFT_DB); // still being made
        for (text, db) in [("", USUAL_LIFT_DB), ("6.5", 6.5), ("0.0", 0.0), ("99", USUAL_LIFT_DB), ("NaN", USUAL_LIFT_DB)] {
            fs::write(wav.with_extension("ok"), text).unwrap();
            assert_eq!(lift_db(&wav), db, "{text}");
        }
    }

    #[test]
    fn ultimate_is_offered_only_with_enough_graphics_memory() {
        let levels = |mb| features_for(&[card(512), card(mb)])["vocalQualities"].clone();
        assert_eq!(levels(6_144), json!(["fast", "high", "best"]));
        assert_eq!(levels(7_949), json!(["fast", "high", "best", "ultimate"])); // what DXGI reports for an 8 GB card is a little under 8 GB
    }

    #[tokio::test]
    async fn each_level_gets_its_own_model() {
        let d = tmp();
        for m in [&MAIN_MODEL, &SCOUT_MODEL, &ULTIMATE_MODEL] { fs::write(d.join(m.name), b"x").unwrap(); } // no download
        for (q, name) in [(Quality::High, MAIN_MODEL.name), (Quality::Best, MAIN_MODEL.name), (Quality::Ultimate, ULTIMATE_MODEL.name)] {
            let m = ensure_models(&d, q).await.unwrap();
            assert_eq!((m.main, m.scout), (Some(d.join(name)), Some(d.join(SCOUT_MODEL.name))), "{q:?}");
        }
    }

    #[test]
    fn graph_fusion_is_off_for_the_ultimate_model_on_every_card() {
        let (deux, main) = (Path::new("m").join(ULTIMATE_MODEL.name), Path::new("m").join(MAIN_MODEL.name));
        let card = |safe| Some(Device::Gpu { index: 0, safe });
        for d in [None, card(false), card(true)] { assert!(fusion_off(deux.to_str().unwrap(), d.as_ref())); }
        assert!(!fusion_off(main.to_str().unwrap(), card(false).as_ref()) && fusion_off(main.to_str().unwrap(), card(true).as_ref()));
    }

    #[test]
    fn a_model_that_turns_silence_into_nan_is_not_proven() {
        // NaN throughout once a long run of silence goes in; a lone zero in the noise is not one
        let nan_on_silence = &mut |s: Vec<f32>| Ok(if s.windows(100).any(|w| w.iter().all(|v| *v == 0.0)) { vec![f32::NAN; s.len()] } else { s });
        assert!(prove(Net::Main, false, nan_on_silence).is_ok());
        assert!(prove(Net::Main, true, nan_on_silence).is_err());
        assert!(prove(Net::Main, true, &mut |s: Vec<f32>| Ok(s)).is_ok());
    }

    #[test]
    fn a_better_levels_file_answers_a_lower_level_never_the_reverse() {
        let d = tmp();
        let all = [Quality::Fast, Quality::High, Quality::Best, Quality::Ultimate];
        assert_eq!(wav(&d, A, Quality::Ultimate), d.join(format!("{A}.ultimate.wav")));
        for have in all {
            let f = wav(&d, A, have);
            fs::write(&f, b"x").unwrap();
            fs::write(f.with_extension("ok"), b"").unwrap();
            for want in all { assert_eq!(ready_file(&d, A, want), (have >= want).then(|| f.clone()), "{have:?} for {want:?}"); }
            fs::remove_file(f.with_extension("ok")).unwrap();
        }
    }

    #[tokio::test]
    async fn ultimate_that_fails_mid_song_is_made_at_best_in_bests_file() {
        let h = ultimate(12_282);
        let first = h.cmd(0).await;
        assert_eq!(first["quality"], "ultimate");
        assert!(first["wav"].as_str().unwrap().ends_with(".ultimate.wav"));
        assert_eq!(h.poll(&[A], None)["engine"]["fallback"], Value::Null);
        h.say(0, json!({ "run": first["run"], "id": A, "error": "not enough memory", "model": true }));
        let second = h.cmd(1).await; // a new child: the old one holds the other model
        assert_eq!(second["quality"], "best");
        assert!(second["wav"].as_str().unwrap().ends_with(".best.wav"));
        assert!(h.gone(0));
        let r = h.poll(&[A], None);
        assert_eq!((&r["quality"], &r["engine"]["fallback"]), (&json!("ultimate"), &json!(true))); // still the chosen level
        assert_ne!(r["songs"][A]["state"], "failed");
        assert!(h.f.log.lock().unwrap().iter().any(|l| l.contains("Ultimate failed, using Best: not enough memory")));
        // choosing the level again tries it again
        h.v.handle(&json!({ "videoIds": [A], "quality": "best" })).unwrap();
        h.v.handle(&json!({ "videoIds": [A], "quality": "ultimate" })).unwrap();
        assert_eq!(h.cmd(2).await["quality"], "ultimate");
        h.v.shutdown().await;
    }

    #[tokio::test]
    async fn ultimate_that_cannot_load_or_crashes_falls_back_to_best() {
        for first in [First::Fatal("out of memory".into()), First::Exit("crashed".into())] {
            let h = harness();
            *h.f.gpus.lock().unwrap() = vec![card(12_282)];
            h.f.scout.store(true, SeqCst);
            h.f.script.lock().unwrap().push_back(first);
            h.permits(20);
            h.v.handle(&json!({ "videoIds": [A], "quality": "ultimate" })).unwrap();
            assert_eq!(h.cmd(1).await["quality"], "best");
            assert_eq!(*h.f.launched.lock().unwrap(), ["gpu:0", "gpu:0"]); // no safe mode, never the processor
            h.v.shutdown().await;
        }
    }

    #[tokio::test]
    async fn a_fault_of_the_song_fails_that_song_and_leaves_ultimate_on() {
        let h = ultimate(12_282);
        h.v.handle(&json!({ "videoIds": [A, B] })).unwrap();
        let first = h.cmd(0).await;
        h.say(0, json!({ "run": first["run"], "id": A, "error": "the song has no audio" }));
        let second = h.cmd(0).await; // the same child goes on
        assert_eq!((second["open"].as_str(), second["quality"].as_str()), (Some(B), Some("ultimate")));
        let r = h.poll(&[A, B], None);
        assert_eq!((&r["songs"][A]["state"], &r["engine"]["fallback"]), (&json!("failed"), &Value::Null));
        h.v.shutdown().await;
    }

    #[test]
    fn the_child_says_when_the_model_is_what_failed() {
        let (d, mix) = (tmp(), song(1.0));
        let c = {
            let (tx, rx) = std::sync::mpsc::channel();
            let out = Sink::default();
            let mut o = out.clone();
            let thread = std::thread::spawn(move || serve(std::io::BufReader::new(Pipe(rx, vec![])), &mut o, |_: Vec<f32>| Err("not enough memory".into())));
            Served { stdin: Some(tx), out, thread }
        };
        c.send(open(A, 1, &d.join("missing.pcm"), &d.join("a.wav"), 0.0));
        c.send(open(B, 2, &write_pcm(&d, "b.pcm", &mix), &d.join("b.wav"), 0.0));
        let l = c.until("both errors", |l| l.iter().filter(|v| v["error"].is_string()).count() == 2);
        let model: Vec<bool> = l.iter().filter(|v| v["error"].is_string()).map(|v| v["model"] == true).collect();
        assert_eq!(model, [false, true]);
        c.end();
    }

    #[tokio::test]
    async fn ultimate_keeps_a_cards_remembered_mode_and_never_writes_it() {
        for (remembered, launched) in [(None, "gpu:0"), (Some(("Test Card".to_string(), true)), "gpu:0:safe")] {
            let h = harness();
            *h.f.gpus.lock().unwrap() = vec![card(12_282)];
            *h.f.remembered.lock().unwrap() = remembered.clone();
            h.f.scout.store(true, SeqCst);
            h.permits(20);
            h.v.handle(&json!({ "videoIds": [A], "quality": "ultimate" })).unwrap();
            assert_eq!(h.cmd(0).await["quality"], "ultimate");
            assert_eq!(*h.f.launched.lock().unwrap(), [launched]);
            assert_eq!(*h.f.remembered.lock().unwrap(), remembered);
            h.v.shutdown().await;
        }
    }

    #[tokio::test]
    async fn a_card_with_too_little_memory_runs_best_instead() {
        let h = ultimate(6_144);
        assert_eq!(h.cmd(0).await["quality"], "best");
        assert_eq!(h.children(), 1);
        h.v.shutdown().await;
    }

    /// The parent and the real child on the real card; only the decode is replaced by a local file.
    struct Local { real: Real, song: PathBuf }
    impl Backend for Local {
        fn decode(&self, _: String, pcm: PathBuf, _: Arc<Notify>) -> Fut<Result<(), Failure>> {
            let r = fs::copy(&self.song, pcm).map(|_| ()).map_err(|e| Failure::fixed(e.to_string()));
            Box::pin(async move { r })
        }
        fn models(&self, q: Quality) -> Fut<Result<ModelPaths, String>> { self.real.models(q) }
        fn gpus(&self) -> Vec<gpu::Gpu> { self.real.gpus() }
        fn last_good(&self) -> Option<(String, bool)> { self.real.last_good() }
        fn remember(&self, name: &str, safe: bool) { self.real.remember(name, safe) }
        fn launch(&self, m: &ModelPaths, set: Set, d: &Device) -> Result<Link, String> { self.real.launch(m, set, d) }
        fn log(&self, line: &str) { println!("{line}"); }
    }

    /// `KC_VOCALS_EXE` the built app, `KC_VOCALS_DIR` a folder of its own holding the three models, `KC_VOCALS_SONG`
    /// 44.1 kHz stereo float PCM. Run with `--ignored --nocapture`.
    #[tokio::test]
    #[ignore = "needs the models and a graphics card"]
    async fn real_ultimate_switching_in_the_middle_of_a_song() {
        let var = |k: &str| PathBuf::from(std::env::var_os(k).unwrap_or_else(|| panic!("set {k}")));
        let (dir, song) = (var("KC_VOCALS_DIR"), var("KC_VOCALS_SONG"));
        for (p, _) in files(&dir, &["wav", "ok", "pcm"]) { let _ = fs::remove_file(p); }
        let real = Real { dir: dir.clone(), mpv: PathBuf::new(), ytdlp: PathBuf::new(), clips: Arc::new(Clips::new(PathBuf::new(), logger(dir.clone()), None)) };
        let s = Duration::from_secs;
        let timing = Timing { chunk: s(90), chunk_cpu: s(600), idle: s(60), hello: s(120), hello_cpu: s(300) };
        let v = Vocals::with_backend(dir.clone(), Arc::new(Local { real, song }), timing);
        let start = Instant::now();
        // asks as the site does until the song reaches one of `states`
        let until = |quality: &'static str, states: &'static [&'static str]| {
            let v = &v;
            async move {
                let asked = Instant::now();
                loop {
                    let r = v.handle(&json!({ "videoIds": [A], "at": 100.0, "enabled": true, "quality": quality })).unwrap();
                    let state = r["songs"][A]["state"].as_str().unwrap().to_string();
                    assert!(state != "failed" && r["engine"]["fallback"].is_null(), "{r}");
                    if states.contains(&state.as_str()) {
                        println!("[{:6.1}s] {quality}: {state} after {:.1}s ({})", start.elapsed().as_secs_f32(), asked.elapsed().as_secs_f32(), r["engine"]["device"]);
                        return;
                    }
                    assert!(asked.elapsed() < s(600), "{quality}: {r}");
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }
        };
        until("best", &["live", "ready"]).await;
        until("ultimate", &["live", "ready"]).await; // switched in the middle: cold, the other model
        until("best", &["live", "ready"]).await; // and back
        until("best", &["ready"]).await;
        until("ultimate", &["live", "ready"]).await; // Best's file does not answer for Ultimate
        until("ultimate", &["ready"]).await; // the whole song, engine warm
        until("best", &["ready"]).await; // Ultimate's and Best's files are both there: at once
        assert!(wav(&dir, A, Quality::Ultimate).with_extension("ok").is_file() && wav(&dir, A, Quality::Best).with_extension("ok").is_file());
        v.shutdown().await;
    }
}
