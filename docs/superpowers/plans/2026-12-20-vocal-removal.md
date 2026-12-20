# Vocal Removal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Queue the original song and sing over it: the Windows app removes the vocals itself, so nobody has to hunt for an instrumental version.

**Revision 2 (2026-12-20):** Agreed with the user: stream while playing instead of processing the whole song first, and offer a quality setting so it also works on a laptop. Tasks 1-5 build the whole-song version, with tested code. **Part 2 (Tasks P1-P5) turns it into the streaming version. Release only after Part 2.** Order: 1-5, P1-P4, 6, 7, 8, P5, 9. Part 2 was built on 2026-12-20 for the High model only; Balanced, Light, the quality setting and Auto are deferred until the model licences are cleared (Task P1).

**Architecture (Tasks 1-5):** The bundled mpv + yt-dlp decode the song to 44.1 kHz float PCM. A child copy of the app (`--separate`) runs a Mel-Band RoFormer ONNX model on the GPU through DirectML and writes `mix − vocals` as a 32-bit float WAV. The player swaps to that file at the same position. The current song and the next two are prepared ahead, and the original plays until the file is ready.

**Tech Stack:** Rust/Tauri 2, `ort` 2.0.0-rc.15 (ONNX Runtime 1.24.4, DirectML 1.15.4), `realfft`, existing mpv/yt-dlp sidecars, React site.

---

## Decision

| | Option 1: scnet-web-wasm | Option 2: Hugging Face `aaatmy/roformer-instrumental-ft` (Mel, FP16) |
|---|---|---|
| Runs on the website? | No. YouTube's iframe is cross-origin, so the page never gets the audio | No, same reason. Needs the desktop app |
| Speed here (i5-13400F, RTX 4070 Ti) | 1.8x realtime, CPU | 5x realtime including model load: 43 s for a 213 s song. GPU only; CPU is 0.1x |
| Published vocal SDR, Multisong set | Not listed for this checkpoint. Same family: SCNet Small 8.27, Large 8.94 | 10.98 for the base model (KimberleyJensen) |
| Made for | 4 stems | Karaoke instrumentals: tuned on ~190 mostly Japanese songs with official off-vocal versions |
| Size | 44 MB | 460 MB, downloaded once on first use |

**Option 2, in the desktop app,** as the High level of the quality setting in Part 2. SCNet is dropped: on the CPU it is slower than the Light model. Goal beyond the goal: any song in the world is a karaoke song.

Sources: [MSST model table](https://github.com/ZFTurbo/Music-Source-Separation-Training/blob/main/docs/pretrained_models.md), [model card](https://huggingface.co/aaatmy/roformer-instrumental-ft), and measurements on this PC on 2026-12-20.

### How sound quality is kept

- The instrumental is `mix − vocals`. Whatever the model does not call vocals stays sample-exact (`silent_model_returns_the_mix_untouched`).
- Float from decode to WASAPI. No second lossy encode, no clipping. The old `worker/` wrote 192 kbps MP3.
- 50 % chunk overlap, as in the model author's reference code. The Rust output matches a Python reference to −79.6 dB.

### What the trial runs found (do not undo these)

- The published FP16 file **crashes on DirectML** (`ScatterElements` has no FP16 kernel). One node must run in FP32, so we host a patched file.
- Linking ONNX Runtime statically makes the **whole app** need `msvcp140.dll`. It is loaded only in the child process, so a PC without it loses vocal removal and nothing else.
- The model takes about 4.3 GB of GPU memory. The child process gives it back when it exits: after each song in Tasks 1-5, after 60 s without work in Part 2.
- mpv's decode step must run with stdin closed (`Stdio::null()`, as in Task 4). With an inherited stdin it once wrote the whole file and then never exited; with stdin closed it exited 4 of 4 times.
- The updater reads `releases/latest/download/latest.json`. A model release marked "latest" would **break updates for every installed app**. Use `--latest=false`.

### Verified / not verified

All code below was compiled and run in a scratch copy: 32 Rust tests, 227 site tests, lint, site build, release build, one full song through the release exe. **Not verified:** the click-through in the running app (Task 8), the model download (no URL until Task 1), AMD/Intel GPUs, and the ground-truth score (Task 6).

## File map

| File | Responsibility |
|---|---|
| `desktop/src-tauri/src/dsp.rs` (new) | STFT, inverse, overlap-add. Pure |
| `desktop/src-tauri/src/vocals.rs` (new) | Queue, model download, decode, child process, cache |
| `desktop/src-tauri/src/mpv.rs`, `main.rs` | Play the instrumental file; route `/vocals`; `--separate` |
| `desktop/scripts/fetch-binaries.mjs` | Two more pinned DLLs |
| `desktop/scripts/patch-vocal-model.py` (new) | The DirectML fix, reproducible |
| `src/lib/vocals.ts` (new) | Which songs to prepare, status text. Pure |
| `src/hooks/useVocalRemoval.ts` (new) | Setting + polling |
| `Room.tsx`, `RoomSettings.tsx`, `SongSearch.tsx`, `useRoom.ts` | Swap source, switch, search originals on phones too |

Start on a branch: `git switch -c feat/vocal-removal`

---

### Task 1: Host the patched model

**Files:** Create `desktop/scripts/patch-vocal-model.py`

- [ ] **Step 1: Add the script**

`desktop/scripts/patch-vocal-model.py`:

````python
"""Makes aaatmy/roformer-instrumental-ft's FP16 model run on DirectML.

  pip install onnx==1.24.0
  python patch-vocal-model.py mel_roformer_inst_ft_fp16.onnx mel-inst-dml-v1.onnx

Its one ScatterElements(add) node has no FP16 kernel outside CUDA, so that node alone runs in FP32.
"""
import sys

import onnx
from onnx import TensorProto, helper

model = onnx.load(sys.argv[1])
nodes, k = [], 0
for n in model.graph.node:
    if n.op_type != "ScatterElements":
        nodes.append(n)
        continue
    for i in (0, 2):  # data and updates; input 1 is the integer index
        cast = f"{n.input[i]}_f32_{k}"
        nodes.append(helper.make_node("Cast", [n.input[i]], [cast], to=TensorProto.FLOAT, name=f"kc_cast_{k}"))
        n.input[i] = cast
        k += 1
    out = n.output[0]
    n.output[0] = out + "_f32"
    nodes += [n, helper.make_node("Cast", [out + "_f32"], [out], to=TensorProto.FLOAT16, name=f"kc_cast_{k}")]
    k += 1
assert k == 3, "expected exactly one ScatterElements node"
del model.graph.node[:]
model.graph.node.extend(nodes)
onnx.save(model, sys.argv[2])
````

- [ ] **Step 2: Build the file and check its hash**

```sh
curl -L -o mel_roformer_inst_ft_fp16.onnx https://huggingface.co/aaatmy/roformer-instrumental-ft/resolve/63226459437726906cec467330ba9a94f807c60e/mel_roformer_inst_ft_fp16.onnx
pip install onnx==1.24.0
python desktop/scripts/patch-vocal-model.py mel_roformer_inst_ft_fp16.onnx mel-inst-dml-v1.onnx
sha256sum mel-inst-dml-v1.onnx
```

Expected: `80fdec17282ec1b0293642e12b4aba18aee184dd39c69ce8c3c5388390d60f08`, 459,796,456 bytes.

- [ ] **Step 3: Publish it. Needs the owner's OK: it is public.** The base model is MIT; the fine-tune's card says "see base models", so credit both.

```sh
gh release create vocal-model-v1 mel-inst-dml-v1.onnx --latest=false --title "Vocal model v1" --notes "Not an app release. DirectML-patched copy of https://huggingface.co/aaatmy/roformer-instrumental-ft (Mel, FP16), derived from https://huggingface.co/KimberleyJSN/melbandroformer (MIT)."
gh release view --json tagName
```

Expected from the second command: the newest `desktop-v*` tag, **not** `vocal-model-v1`.

- [ ] **Step 4: Commit** `git add desktop/scripts/patch-vocal-model.py && git commit -m "feat(desktop): script for the DirectML vocal model"`

---

### Task 2: Ship ONNX Runtime

- [ ] **Step 1: Apply**

`desktop/scripts/fetch-binaries.mjs`:

````diff
--- a/desktop/scripts/fetch-binaries.mjs
+++ b/desktop/scripts/fetch-binaries.mjs
@@ -1,4 +1,4 @@
-// Downloads pinned mpv + yt-dlp into src-tauri/bin as Tauri sidecars.
+// Downloads pinned mpv + yt-dlp (Tauri sidecars) and the ONNX Runtime DLLs (resources) into src-tauri/bin.
 // Every file is SHA-256 verified before it is written; reruns are no-ops.
 import { createHash } from 'node:crypto';
 import { execFileSync } from 'node:child_process';
@@ -21,6 +21,24 @@
   exeSha256: '3ea89fe7a4284b25dff3c72e1bde83e27324c90cfc4a074fe679293d19ee7c85',
 };
 
+// NuGet packages are zips. onnxruntime.dll must match the `api-24` feature of the `ort` crate.
+const DLLS = [
+  {
+    name: 'onnxruntime.dll',
+    url: 'https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.directml/1.24.4/microsoft.ml.onnxruntime.directml.1.24.4.nupkg',
+    sha256: '57e9f11b73437bef7a309496135d4c1f96b1a8e9ddba60013fa27bfc1d788681',
+    entry: 'runtimes/win-x64/native/onnxruntime.dll',
+    fileSha256: 'e7eedec6a6f26dc39dc948276a75ef6d2bee3fff944d874ceed0bbd3b97bff40',
+  },
+  {
+    name: 'DirectML.dll',
+    url: 'https://api.nuget.org/v3-flatcontainer/microsoft.ai.directml/1.15.4/microsoft.ai.directml.1.15.4.nupkg',
+    sha256: '4e7cb7ddce8cf837a7a75dc029209b520ca0101470fcdf275c1f49736a3615b9',
+    entry: 'bin/x64-win/DirectML.dll',
+    fileSha256: '9c9e6d822561c6c41b90e6994b3e8857cf1d66dbfb1e0c4c799c7c89b4e92da1',
+  },
+];
+
 const sha = (buf) => createHash('sha256').update(buf).digest('hex');
 const matches = (file, hash) => existsSync(file) && sha(readFileSync(file)) === hash;
 
@@ -42,20 +60,25 @@
   console.log('yt-dlp: downloaded and verified');
 }
 
-if (matches(mpvOut, MPV.exeSha256)) console.log('mpv: up to date');
-else {
-  const tmp = mkdtempSync(join(tmpdir(), 'kc-mpv-'));
+/** Extracts one file from a verified archive; refuses to write it if its own hash is off. */
+async function extract({ name, url, sha256, entry, fileSha256, out }) {
+  if (matches(out, fileSha256)) return console.log(`${name}: up to date`);
+  const tmp = mkdtempSync(join(tmpdir(), 'kc-bin-'));
   try {
-    const archive = join(tmp, 'mpv.7z');
-    writeFileSync(archive, await download(MPV.url, MPV.sha256));
-    // Windows' bsdtar reads 7z; only mpv.exe is needed (statically linked).
+    const archive = join(tmp, 'archive');
+    writeFileSync(archive, await download(url, sha256));
+    // Windows' bsdtar reads 7z and zip.
     // Full path: on CI, PATH finds Git's GNU tar first, which cannot read 7z and treats "C:" as a host.
-    execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', archive, '-C', tmp, 'mpv.exe'], { stdio: 'inherit' });
-    const exe = readFileSync(join(tmp, 'mpv.exe'));
-    if (sha(exe) !== MPV.exeSha256) throw new Error(`extracted mpv.exe hash mismatch (got ${sha(exe)}), refusing to write`);
-    writeFileSync(mpvOut, exe);
-    console.log('mpv: downloaded, verified and extracted');
+    execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', archive, '-C', tmp, entry], { stdio: 'inherit' });
+    const file = readFileSync(join(tmp, entry));
+    if (sha(file) !== fileSha256) throw new Error(`extracted ${name} hash mismatch (got ${sha(file)}), refusing to write`);
+    writeFileSync(out, file);
+    console.log(`${name}: downloaded, verified and extracted`);
   } finally {
     rmSync(tmp, { recursive: true, force: true });
   }
 }
+
+// only mpv.exe is needed (statically linked)
+await extract({ name: 'mpv', url: MPV.url, sha256: MPV.sha256, entry: 'mpv.exe', fileSha256: MPV.exeSha256, out: mpvOut });
+for (const dll of DLLS) await extract({ ...dll, out: join(binDir, dll.name) });
````

`desktop/src-tauri/Cargo.toml`:

````diff
--- a/desktop/src-tauri/Cargo.toml
+++ b/desktop/src-tauri/Cargo.toml
@@ -15,3 +15,10 @@
 url = "2"
 tokio = { version = "1", features = ["process", "net", "io-util", "time", "sync", "macros", "rt"] }
 tauri-plugin-updater = "2"
+ort = { version = "=2.0.0-rc.15", default-features = false, features = ["std", "load-dynamic", "directml", "api-24"] }
+realfft = "3.5"
+sha2 = "0.11"
+
+# unoptimised, the STFT takes longer than the model
+[profile.dev]
+opt-level = 2
````

`desktop/src-tauri/tauri.conf.json`:

````diff
--- a/desktop/src-tauri/tauri.conf.json
+++ b/desktop/src-tauri/tauri.conf.json
@@ -16,7 +16,7 @@
     "active": true,
     "targets": ["nsis"],
     "externalBin": ["bin/mpv", "bin/yt-dlp"],
-    "resources": { "licenses/*": "licenses/" },
+    "resources": { "licenses/*": "licenses/", "bin/onnxruntime.dll": "onnxruntime.dll", "bin/DirectML.dll": "DirectML.dll" },
     "icon": ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.icns", "icons/icon.ico"],
     "windows": {
       "webviewInstallMode": { "type": "downloadBootstrapper" },
````

- [ ] **Step 2: Add licences** to `desktop/src-tauri/licenses/` (the bundle already includes the folder): `LICENSE` and `ThirdPartyNotices.txt` from the ONNX Runtime package as `onnxruntime-LICENSE.txt` / `onnxruntime-ThirdPartyNotices.txt`, `LICENSE.txt` from the DirectML package as `DirectML-LICENSE.txt`, and `vocal-model-SOURCE.txt`:

```text
Vocal removal model (downloaded on first use, one node changed to FP32)

Model:   https://huggingface.co/aaatmy/roformer-instrumental-ft (mel_roformer_inst_ft_fp16.onnx)
Base:    https://huggingface.co/KimberleyJSN/melbandroformer (MIT, Kimberley Jensen)
Code:    https://github.com/lucidrains/BS-RoFormer (MIT)
Change:  desktop/scripts/patch-vocal-model.py
```

- [ ] **Step 3: Run** `npm run fetch-binaries` twice in `desktop/`. Expected: `downloaded, verified and extracted` for both DLLs, then `up to date` for all four files.

- [ ] **Step 4: Commit** `git add desktop && git commit -m "build(desktop): bundle ONNX Runtime with DirectML"`

---

### Task 3: Spectrogram code

- [ ] **Step 1:** Add `mod dsp;` to `main.rs`. Create the file with only its `tests` module. Run `cargo test dsp` in `desktop/src-tauri`. Expected: does not compile, `cannot find function remove_vocals`.

- [ ] **Step 2: Add the rest**

`desktop/src-tauri/src/dsp.rs`:

````rust
//! STFT, inverse STFT and overlap-add around the vocal model. The model only maps one 8 s spectrogram
//! to the vocal spectrogram; these constants are fixed by its export.
use realfft::{num_complex::Complex32, ComplexToReal, RealFftPlanner, RealToComplex};
use std::sync::Arc;

pub const SAMPLE_RATE: u32 = 44_100;
pub const N_FFT: usize = 2048;
pub const HOP: usize = 441;
pub const CHUNK: usize = 352_800;
pub const FRAMES: usize = CHUNK / HOP + 1;
pub const BINS: usize = N_FFT / 2 + 1;
/// Length of one model input/output: [1, BINS * 2 channels, FRAMES, re/im].
pub const SPEC_LEN: usize = BINS * 2 * FRAMES * 2;
const STEP: usize = CHUNK / 2;

struct Stft { fwd: Arc<dyn RealToComplex<f32>>, inv: Arc<dyn ComplexToReal<f32>>, win: Vec<f32> }

impl Stft {
    fn new() -> Self {
        let mut p = RealFftPlanner::new();
        let win = (0..N_FFT).map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / N_FFT as f32).cos()).collect();
        Self { fwd: p.plan_fft_forward(N_FFT), inv: p.plan_fft_inverse(N_FFT), win }
    }

    /// Writes channel `ch` of one chunk into the packed spectrogram (bin index = 2 * freq + channel).
    fn forward(&self, x: &[f32], ch: usize, spec: &mut [f32]) {
        let pad = N_FFT / 2;
        let at = |i: isize| { // reflect padding, as torch.stft(center=True)
            let n = x.len() as isize;
            let i = if i < 0 { -i } else if i >= n { 2 * (n - 1) - i } else { i };
            x[i as usize]
        };
        let mut buf = self.fwd.make_input_vec();
        let mut out = self.fwd.make_output_vec();
        for t in 0..FRAMES {
            let start = (t * HOP) as isize - pad as isize;
            for (i, b) in buf.iter_mut().enumerate() { *b = at(start + i as isize) * self.win[i]; }
            self.fwd.process(&mut buf, &mut out).expect("fixed FFT sizes");
            for (f, c) in out.iter().enumerate() {
                let o = ((2 * f + ch) * FRAMES + t) * 2;
                spec[o] = c.re;
                spec[o + 1] = c.im;
            }
        }
    }

    fn inverse(&self, spec: &[f32], ch: usize) -> Vec<f32> {
        let pad = N_FFT / 2;
        let mut out = vec![0f32; CHUNK + N_FFT];
        let mut norm = vec![0f32; CHUNK + N_FFT];
        let mut buf = self.inv.make_input_vec();
        let mut frame = self.inv.make_output_vec();
        for t in 0..FRAMES {
            for (f, c) in buf.iter_mut().enumerate() {
                let o = ((2 * f + ch) * FRAMES + t) * 2;
                *c = Complex32::new(spec[o], spec[o + 1]);
            }
            buf[0] = Complex32::new(0.0, 0.0); // the model's DC bin is not trained
            buf[BINS - 1].im = 0.0;
            self.inv.process(&mut buf, &mut frame).expect("fixed FFT sizes");
            for i in 0..N_FFT {
                out[t * HOP + i] += frame[i] * self.win[i] / N_FFT as f32;
                norm[t * HOP + i] += self.win[i] * self.win[i];
            }
        }
        (0..CHUNK).map(|i| out[pad + i] / norm[pad + i].max(1e-8)).collect()
    }
}

/// Interleaved stereo in, interleaved stereo out with the vocals subtracted.
/// `model` maps a mix spectrogram to the vocal spectrogram, both `SPEC_LEN` long.
pub fn remove_vocals(
    mix: &[f32],
    mut model: impl FnMut(Vec<f32>) -> Result<Vec<f32>, String>,
    mut progress: impl FnMut(f32),
) -> Result<Vec<f32>, String> {
    let n = mix.len() / 2;
    let stft = Stft::new();
    let mut vocals = vec![0f32; n * 2];
    let mut weight = vec![0f32; n];
    let chunks = n.div_ceil(STEP) + 1;
    for c in 0..chunks {
        // the first chunk starts half a chunk early, so every sample is covered twice
        let start = c as isize * STEP as isize - STEP as isize;
        let sample = |i: usize, ch: usize| {
            let p = start + i as isize;
            if p < 0 || p >= n as isize { 0.0 } else { mix[p as usize * 2 + ch] }
        };
        let mut spec = vec![0f32; SPEC_LEN];
        for ch in 0..2 {
            let x: Vec<f32> = (0..CHUNK).map(|i| sample(i, ch)).collect();
            stft.forward(&x, ch, &mut spec);
        }
        let out = model(spec)?;
        if out.len() != SPEC_LEN || !out.iter().all(|v| v.is_finite()) {
            return Err("the vocal model returned an invalid result".into());
        }
        for ch in 0..2 {
            for (i, v) in stft.inverse(&out, ch).into_iter().enumerate() {
                let p = start + i as isize;
                if p < 0 || p >= n as isize { continue; }
                let w = (i + 1).min(CHUNK - i) as f32 / STEP as f32;
                vocals[p as usize * 2 + ch] += v * w;
                if ch == 0 { weight[p as usize] += w; }
            }
        }
        progress((c + 1) as f32 / chunks as f32);
    }
    Ok((0..n * 2).map(|i| mix[i] - vocals[i] / weight[i / 2]).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two tones that fade in and out: a hard cut has energy in the DC bin, which is dropped on purpose.
    fn song(seconds: usize) -> Vec<f32> {
        let n = seconds * SAMPLE_RATE as usize;
        (0..n).flat_map(|i| {
            let t = i as f32 / SAMPLE_RATE as f32;
            let fade = (std::f32::consts::PI * i as f32 / n as f32).sin();
            [440.0, 1234.0].map(|hz| 0.4 * fade * (t * hz * std::f32::consts::TAU).sin())
        }).collect()
    }

    #[test]
    fn silent_model_returns_the_mix_untouched() {
        let mix = song(10);
        let out = remove_vocals(&mix, |s| Ok(vec![0.0; s.len()]), |_| {}).unwrap();
        assert_eq!(out, mix);
    }

    #[test]
    fn echo_model_cancels_everything() {
        // vocals == mix, so a correct STFT round trip leaves silence on both channels
        let mix = song(10);
        let mut seen = vec![];
        let out = remove_vocals(&mix, Ok, |p| seen.push(p)).unwrap();
        let peak = out.iter().fold(0f32, |a, b| a.max(b.abs()));
        assert!(peak < 1e-3, "residual {peak}");
        assert_eq!(seen.last(), Some(&1.0));
    }

    #[test]
    fn bad_model_output_is_an_error() {
        assert!(remove_vocals(&song(1), |s| Ok(vec![f32::NAN; s.len()]), |_| {}).is_err());
        assert!(remove_vocals(&song(1), |_| Ok(vec![]), |_| {}).is_err());
    }

    #[test]
    fn empty_input_is_empty_output() {
        assert!(remove_vocals(&[], Ok, |_| {}).unwrap().is_empty());
    }
}
````

- [ ] **Step 3:** `cargo test dsp`. Expected: 4 passed.

- [ ] **Step 4: Commit** `git add desktop && git commit -m "feat(desktop): STFT and overlap-add for vocal removal"`

---

### Task 4: Job queue, download and model run

- [ ] **Step 1:** Add `mod vocals;` to `main.rs`. Create the file with only its `tests` module. `cargo test vocals` must fail to compile.

- [ ] **Step 2: Add the rest**

`desktop/src-tauri/src/vocals.rs`:

````rust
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
````

- [ ] **Step 3:** `cargo test vocals`. Expected: 6 passed ("never used" warnings are fine until Task 5).

- [ ] **Step 4: Commit** `git add desktop && git commit -m "feat(desktop): vocal removal queue and runner"`

---

### Task 5: Wire it into the bridge

Contract: new path `/vocals`; `/play` accepts `instrumental` and reports it back; `/health` gains `vocals: true`. Nothing is removed, so the live site keeps working with the new app, and older apps never report `vocals`.

- [ ] **Step 1: Apply the `tests` part of the `mpv.rs` diff**, run `cargo test mpv`. Expected: fails (`no field instrumentals`).

- [ ] **Step 2: Apply the rest**

`desktop/src-tauri/src/mpv.rs`:

````diff
--- a/desktop/src-tauri/src/mpv.rs
+++ b/desktop/src-tauri/src/mpv.rs
@@ -11,8 +11,8 @@
 use tokio::time::{sleep, timeout};
 
 pub const VERSION: &str = "0.1.0";
-pub const BRIDGE_PATHS: [&str; 8] =
-    ["/health", "/play", "/pause", "/seek", "/pitch", "/volume", "/stop", "/status"];
+pub const BRIDGE_PATHS: [&str; 9] =
+    ["/health", "/vocals", "/play", "/pause", "/seek", "/pitch", "/volume", "/stop", "/status"];
 const CMD_TIMEOUT: Duration = Duration::from_secs(3);
 
 pub fn valid_video_id(id: &str) -> bool {
@@ -82,6 +82,8 @@
     timeout: Duration,
     mpv_found: bool,
     ytdlp_found: bool,
+    /// Folder of `<videoId>.wav` files with the vocals removed (see vocals.rs).
+    pub instrumentals: Option<std::path::PathBuf>,
 }
 
 impl MpvManager {
@@ -121,7 +123,7 @@
 
     pub fn with_backends(spawn: Spawn, connect: Connect) -> Self {
         Self { inner: Default::default(), meta: Default::default(), spawn, connect, timeout: CMD_TIMEOUT,
-               mpv_found: true, ytdlp_found: true }
+               mpv_found: true, ytdlp_found: true, instrumentals: None }
     }
 
     async fn spawn_into(&self, g: &mut Inner) -> Result<(), String> {
@@ -262,7 +264,8 @@
 pub async fn handle(m: &MpvManager, path: &str, body: Value) -> Result<Value, String> {
     let done = || Ok(json!({ "ok": true }));
     match path {
-        "/health" => Ok(json!({ "ok": true, "version": VERSION, "mpv": m.mpv_found, "ytdlp": m.ytdlp_found, "exclusive": true })),
+        "/health" => Ok(json!({ "ok": true, "version": VERSION, "mpv": m.mpv_found, "ytdlp": m.ytdlp_found, "exclusive": true,
+                                 "vocals": m.instrumentals.is_some() })),
         "/volume" => {
             let (v, mute) = (num(&body, "volume", None, 100.0)?, flag(&body, "muted", None)?);
             set_volume(m, v, mute).await?;
@@ -273,19 +276,26 @@
             let (start, paused) = (num(&body, "start", Some(0.0), f64::MAX)?, flag(&body, "paused", Some(false))?);
             let (vol, muted) = (num(&body, "volume", Some(100.0), 100.0)?, flag(&body, "muted", Some(false))?);
             let url = youtube_url(id)?; // built here, never taken from the client
+            // the id is validated above, so it cannot leave the folder
+            let file = m.instrumentals.as_ref().map(|d| d.join(format!("{id}.wav")))
+                .filter(|f| body["instrumental"] == true && f.is_file());
+            if let Some(f) = &file { // "recently played" for the cache limit
+                let _ = std::fs::File::options().write(true).open(f).and_then(|f| f.set_modified(std::time::SystemTime::now()));
+            }
+            let source = file.as_ref().map_or(url, |f| f.display().to_string());
             // every song starts at the original key
             ok(m.command(setp("af", json!(pitch_af(1.0)))).await?)?;
             // start via the property: loadfile's option arg moved in mpv 0.38
             ok(m.command(setp("start", json!(format!("+{start:?}")))).await?)?;
             // sent every song so a respawned mpv never plays at full volume over the user's setting
             set_volume(m, vol, muted).await?;
-            ok(m.command(vec![json!("loadfile"), json!(url), json!("replace")]).await?)?;
+            ok(m.command(vec![json!("loadfile"), json!(source), json!("replace")]).await?)?;
             {
                 let mut meta = m.meta.lock().unwrap();
                 (meta.current, meta.ended) = (Some(id.to_string()), None);
             }
             m.command(setp("pause", json!(paused))).await?;
-            done()
+            Ok(json!({ "ok": true, "instrumental": file.is_some() }))
         }
         "/pause" => {
             ok(m.command(setp("pause", json!(flag(&body, "paused", None)?))).await?)?;
@@ -442,7 +452,7 @@
     #[tokio::test]
     async fn play_command_order() {
         let h = harness(&[]);
-        assert_eq!(h.post("/play", json!({ "videoId": VID, "start": 12.5, "paused": true })).await.unwrap(), json!({ "ok": true }));
+        assert_eq!(h.post("/play", json!({ "videoId": VID, "start": 12.5, "paused": true })).await.unwrap(), json!({ "ok": true, "instrumental": false }));
         assert_eq!(h.cmds(), vec![
             json!(["set_property", "af", "@pitch:rubberband=pitch-scale=1.0"]),
             json!(["set_property", "start", "+12.5"]),
@@ -453,6 +463,27 @@
         ]);
         h.post("/play", json!({ "videoId": VID, "volume": 30, "muted": true })).await.unwrap();
         assert!(h.cmds().contains(&json!(["set_property", "volume", 30.0])));
+    }
+
+    #[tokio::test]
+    async fn plays_the_instrumental_only_when_asked_and_present() {
+        let mut h = harness(&[]);
+        let dir = std::env::temp_dir().join(format!("kc-inst-{}", std::process::id()));
+        std::fs::create_dir_all(&dir).unwrap();
+        h.m.instrumentals = Some(dir.clone());
+        let url = json!(format!("https://www.youtube.com/watch?v={VID}"));
+        let source = |h: &H| h.cmds().iter().rev().find(|c| c[0] == "loadfile").unwrap()[1].clone();
+
+        let r = h.post("/play", json!({ "videoId": VID, "instrumental": true })).await.unwrap();
+        assert!(r["instrumental"] == false && source(&h) == url); // not made yet
+
+        let file = dir.join(format!("{VID}.wav"));
+        std::fs::write(&file, b"x").unwrap();
+        let r = h.post("/play", json!({ "videoId": VID, "instrumental": true })).await.unwrap();
+        assert!(r["instrumental"] == true && source(&h) == json!(file.display().to_string()));
+        h.post("/play", json!({ "videoId": VID })).await.unwrap();
+        assert_eq!(source(&h), url);
+        assert_eq!(h.post("/status", Value::Null).await.unwrap()["videoId"], VID);
     }
 
     #[tokio::test]
@@ -501,7 +532,7 @@
         h.prop("pause", json!(true));
         let s = h.post("/status", Value::Null).await.unwrap();
         assert!(s["idle"] == true && s["paused"] == true && s["timePos"].is_null());
-        assert_eq!(h.post("/health", Value::Null).await.unwrap(), json!({ "ok": true, "version": VERSION, "mpv": true, "ytdlp": true, "exclusive": true }));
+        assert_eq!(h.post("/health", Value::Null).await.unwrap(), json!({ "ok": true, "version": VERSION, "mpv": true, "ytdlp": true, "exclusive": true, "vocals": false }));
     }
 
     #[tokio::test]
````

`desktop/src-tauri/src/main.rs`:

````diff
--- a/desktop/src-tauri/src/main.rs
+++ b/desktop/src-tauri/src/main.rs
@@ -1,7 +1,9 @@
 #![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
 
+mod dsp;
+mod mpv;
 mod navigation;
-mod mpv;
+mod vocals;
 
 use std::path::PathBuf;
 use std::sync::{Mutex, OnceLock};
@@ -72,13 +74,18 @@
 async fn bridge(
     webview: tauri::Webview,
     state: tauri::State<'_, mpv::MpvManager>,
+    vocals: tauri::State<'_, vocals::Vocals>,
     path: String,
     body: Option<serde_json::Value>,
 ) -> Result<serde_json::Value, String> {
     let origin = APP_ORIGIN.get().ok_or("forbidden origin")?;
     let page = webview.url().map_err(|e| e.to_string())?;
     authorize(&page, origin, &path)?;
-    mpv::handle(&state, &path, body.unwrap_or(serde_json::Value::Null)).await
+    let body = body.unwrap_or(serde_json::Value::Null);
+    if path == "/vocals" {
+        return vocals.handle(&body);
+    }
+    mpv::handle(&state, &path, body).await
 }
 
 /// A downloaded update waiting to be installed on exit.
@@ -114,6 +121,12 @@
 }
 
 fn main() {
+    let args: Vec<String> = std::env::args().collect();
+    if let [_, flag, model, input, output] = &args[..] {
+        if flag == "--separate" {
+            std::process::exit(vocals::separate_cli(model, input, output));
+        }
+    }
     let app = tauri::Builder::default()
         // single-instance must be registered first
         .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
@@ -134,11 +147,15 @@
             let _ = APP_ORIGIN.set(origin.clone());
             let ytdlp = find_binary("yt-dlp.exe");
             spawn_ytdlp_self_update(&ytdlp);
-            app.manage(mpv::MpvManager::new(
+            let instrumentals = app.path().app_local_data_dir()?.join("instrumentals");
+            app.manage(vocals::Vocals::new(instrumentals.clone(), find_binary("mpv.exe"), ytdlp.clone()));
+            let mut player = mpv::MpvManager::new(
                 find_binary("mpv.exe"),
                 ytdlp,
                 std::env::var("KC_BRIDGE_TEST_AO").ok(),
-            ));
+            );
+            player.instrumentals = Some(instrumentals);
+            app.manage(player);
             let nav_handle = app.handle().clone();
             let win_handle = nav_handle.clone();
             WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
@@ -179,6 +196,9 @@
             if let Some(m) = handle.try_state::<mpv::MpvManager>() {
                 tauri::async_runtime::block_on(m.shutdown());
             }
+            if let Some(v) = handle.try_state::<vocals::Vocals>() {
+                tauri::async_runtime::block_on(v.shutdown());
+            }
             if let Some((update, bytes)) = PENDING_UPDATE.lock().unwrap().take() {
                 if let Err(e) = update.install(bytes) {
                     eprintln!("[updater] install failed: {e}");
````

- [ ] **Step 3:** `cargo test`. Expected: 32 passed, 1 ignored.

- [ ] **Step 4: Run a real song through the real exe** (`<bin>` = `src-tauri/bin`, sidecars carry the target triple in their names):

```sh
cargo build --release
<bin>/mpv-x86_64-pc-windows-msvc.exe --no-config --no-video --no-terminal --ytdl-format=bestaudio --ao=pcm --ao-pcm-waveheader=no --audio-format=float --audio-channels=stereo --audio-samplerate=44100 --ao-pcm-file=song.pcm "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
target/release/karaoke-connect-desktop.exe --separate mel-inst-dml-v1.onnx song.pcm song.wav
```

Expected: 55 progress lines ending in `1`, exit code 0, about 45 s on an RTX 4070 Ti.

- [ ] **Step 5: Commit** `git add desktop && git commit -m "feat(desktop): play instrumentals through the bridge"`

---

## Part 2: streaming (High only built; quality levels deferred)

**Status: High-only streaming is built** (commits on feat/vocal-removal: `dsp.rs` Separator, `vocals.rs` child + worker, `mpv.rs`/`main.rs` wiring). Balanced, Light, the quality setting and Auto are **deferred until the licences are cleared (P1)**; their design below is unchanged and untested. Part 2 replaced these parts of the Task 4/5 code: `Engine`/`running`/`queue` and `run_child`/`separate` in `vocals.rs` (now one worker that owns one long-lived child), the `.tmp` rename (the file has its final name from the start, plus an empty `<id>.ok` when done), `dsp::remove_vocals` (now only a test reference; `dsp::Separator` runs chunk by chunk, in any order) and the `instrumentals` folder in `mpv.rs` (now a closure `Vocals::playable_fn`). The one-shot `--separate <model> <in.pcm> <out.wav>` still works through the same code, so the Task 6 benchmark script is unaffected.

### Measured

Only the High column is in use. The Balanced and Light columns are measurements for the deferred levels.

| | High | Balanced | Light |
|---|---|---|---|
| Model | Mel-RoFormer, patched FP16 (Task 1) | `UVR-MDX-NET-Inst_HQ_3.onnx` | `UVR_MDXNET_KARA_2.onnx` |
| Bytes | 459,796,456 | 66,759,214 | 52,786,726 |
| SHA-256 | `80fdec17…90d60f08` (full value in Task 1) | `317554b07fe1ea5279a77f2b1520a41ea4b93432560c4ffd08792c30fddf9adc` | `bf32e15105a09c0f7dddd2b67346146334d6f3ecb399ed7638eba2ab07cbf5f4` |
| GPU, x realtime, no overlap (RTX 4070 Ti) | ~15 (7.7 with 50 % overlap) | 57-65 | 112-150 |
| CPU, 4 threads (i5-13400F) | too slow (0.1) | 0.9-1.1 | 4.1 in one session, **1.7 with VALORANT and Discord running** |
| CPU, 2 threads | - | 0.6 | 2.5, **1.0 with the game running** |
| `n_fft` / `hop` / frames / bins | 2048 / 441 / 801 / 1025 | 6144 / 1024 / 256 / 3072 | 5120 / 1024 / 256 / 2048 |
| Model output | vocals | instrumental x 1.022 | instrumental x 1.065 |
| Highest frequency | full | full | **17,640 Hz** |

- The MDX settings come from UVR's own `model_data.json`, looked up by model hash. With them, both models remove a similar amount of sound to Mel-RoFormer on a real 30 s clip. Not compared with UVR's own output.
- CPU: 4 threads beat 6 and ONNX Runtime's default (all cores). Set the thread count explicitly.
- Light reportedly keeps backing vocals. Not confirmed by listening.
- Loading a song (yt-dlp, decode to PCM) takes 9-11 s here, nearly all of it before the first sample arrives. This, not the model, is now most of the wait for a song that was not prepared ahead.

**Laptop (exact model unknown).** A 2-core i5-7200U is clearly slower than 2 threads of this PC, where Light ran at 1.0-2.5x. Do not promise live removal there. Preparing queued songs ahead is the realistic mode. Measure on the laptop before promising anything.

### How mpv plays audio that is still being made (tested)

1. Decode the song to PCM, then write `<id>.wav` at full length **containing the original mix**.
2. mpv plays that file normally. Position, duration, pause and seek need no changes.
3. The child overwrites finished 4 s segments in place with the instrumental.

Tested with the bundled mpv: writing while mpv has the file open works, seeking into finished audio works, and so does seeking back to a part rewritten after it was played. mpv reads about **1.2 s ahead**, so a segment must be finished at least that early. If the model falls behind, the singer hears the original vocals for a moment; playback never stalls.

### Timing on this PC, High (measured, release exe, 2026-12-20)

Machine: i5-13400F, RTX 4070 Ti. The GPU already held 3.6 GB for something else, so a game or browser may have been running. These are times, not limits.

| Case | Time |
|---|---|
| Cold song through the app (real mpv + yt-dlp), request to `live` | 13.6 s |
| Same, request to `ready` (whole song, 213 s) | 51.2 s |
| Child alone: start to first progress line (model load + reading the song) | 9.1 s |
| Child alone: start to first `live` segment | 11.9 s |
| Seek to 60 % (127.8 s) 5 s after it became live: until that segment is finished and `live` | 2.9 s |
| Child alone: start to `ready` | 51.9 s |
| Finished file against the whole-song result `rel.wav` | identical (no difference, better than -60 dB) |

The cold song waits for the slower of two things that run at the same time: yt-dlp + decode (about 10 s) and the model load (about 9 s), then about 3 s for the first segments. A song prepared ahead is already finished. Unit tests: 57 pass, 3 are ignored real-hardware tests (`real_mpv_end_to_end`, `real_child_streams_and_matches_the_whole_song`, `real_cold_song_through_the_parent`; they need `KC_REAL_OUT`, `KC_VOCALS_EXE`, `KC_MPV`, `KC_YTDLP`, see the test comments).

---

### Task P1: Licences and hosting

**Open.** Needed before Balanced/Light can ship; High does not depend on it.

- [ ] **Step 1: Find out whether the UVR models may be shipped.** UVR says its MIT licence covers the code only and that each model keeps its authors' licence, yet also asks third-party apps using its "code or models" to honour the MIT licence and credit UVR. `TRvlvr/model_repo`, which hosts them, states no licence. The owner should ask the UVR authors (Anjok07, aufr33) in writing.
- [ ] **Step 2:** If allowed, add both files to the `vocal-model-v1` release with credits. If not, ship High only. For a Balanced replacement on GPUs, evaluate `musetric/mel-band-roformer-duality-kara2-student` (Apache-2.0). No licensed CPU replacement has been found.

Do not read the models from a user's UVR installation.

---

### Task P2: Describe each model in `dsp.rs`

**Deferred** until P1 is cleared. Not built: `dsp.rs` still has the High constants only.

Replace the constants with a value per model:

```rust
pub enum Output { Vocals, Instrumental { gain: f32 } }
pub struct ModelSpec {
    pub file: &'static str, pub sha256: &'static str, pub bytes: u64,
    pub n_fft: usize, pub hop: usize, pub frames: usize, pub bins: usize,
    pub output: Output, pub cpu: bool,
}
pub static HIGH: ModelSpec;      // values from the table above
pub static BALANCED: ModelSpec;  // cpu: true
pub static LIGHT: ModelSpec;     // cpu: true
```

- Tensor layout differs. High: `[1, 2 * bins, frames, 2]`, index `2 * freq + channel`. MDX: `[1, 4, bins, frames]`, planes `L re, L im, R re, R im`.
- MDX chunk = `hop * (frames - 1)` = 261,120 samples. Drop `n_fft / 2` samples at each end of a chunk's output.
- UVR sets the lowest three bins to zero in the input. For those bins, and for every bin at or above `bins`, **copy the mix into the instrumental**. Otherwise Light cuts all treble above 17.6 kHz.

- [ ] **Step 1: Tests first:** the four tests in Task 3 for each spec, plus one for Light: a 19 kHz tone in the mix survives a model that returns silence.
- [ ] **Step 2: Implement,** then compare a 30 s clip with UVR's own output for both MDX models (UVR app, same model, default settings). Target: difference at or below −40 dB. If it is worse, find out why before going on.

---

### Task P3: Streaming child process (built)

One long-lived child, `--separate-serve <model>`, JSON lines on stdin/stdout. It loads the model once. Closing its stdin makes it exit, so an app crash cannot leave it running. It reads commands on a thread and looks at them between chunks (about a second).

| Direction | Line | Meaning |
|---|---|---|
| in | `{"open":"<id>","run":n,"pcm":"…","wav":"…","at":secs}` | Work on this song now. Replaces the current one. `run` is a counter chosen by the app. |
| in | `{"at":secs}` | Playhead moved. The child answers with a progress line at once. |
| in | `{"stop":true}` | Drop the current song. |
| out | `{"run":n,"id":"…","done":d,"of":c,"end":secs,"from":secs,"to":secs}` | Progress. `from`/`to` = the finished span around the playhead, left out while that segment is unfinished. |
| out | `{"run":n,"id":"…","ready":true}` | Every segment is done and `<id>.ok` is written. |
| out | `{"run":n,"id":"…","error":"…"}` | This song failed. The child stays up. |
| out | `{"fatal":"…"}` | The child cannot start (for example no Visual C++ runtime). It exits; the app does not retry. |

- Every song line carries `run`, so a stale line is told apart even when the same id was opened again (a deviation from the first design, which tagged by id only).
- Segment `k` (4 s) needs chunks `k` and `k + 1`. `dsp::next_chunk(done, playhead_segment)` picks the first missing chunk from the playhead on, then wraps to the gaps. The result is bit-identical whatever the order.
- On open the child writes `<id>.wav` at full length, holding the original mix. An existing file of the right size is kept, not truncated, because mpv may have it open. It then overwrites finished segments in place, flushing file data before a segment is reported.
- A 10 ms fade joins the original and the instrumental wherever a neighbouring segment is unfinished. The edge is rewritten when the neighbour finishes, so the finished file equals the whole-song result.
- The app's worker: the first id in the list is the song playing now and preempts anything unfinished. The others follow in order. For a cold song the child and the mpv decode start at the same time. A preempted song is decoded again later.
- The child is killed after 60 s without work (it holds about 4.3 GB of GPU memory) and in `shutdown()`, which waits until it is gone.
- A crash or a hung child (no line for 90 s, counted per chunk, not per song) gets one restart for that song. Then the song is `failed` and the rest go on. Asking again after dropping a failed song retries it.
- Startup deletes `.wav` files without `.ok`, `.ok` files without `.wav`, and leftover `.pcm`. Eviction (oldest played first) deletes both files and never the song just made or the one at the top of the list.

Tests (no GPU, no network): `next_chunk` cases; out-of-order equals in-order bit for bit; every sample is the original, the final value or inside a fade at each step; finished file equals the whole-song result; short songs; a fake-child worker suite (order, preemption, stale lines, live rules, no flapping after a seek, failure then continue, crash restart once, retry after drop, idle kill, per-chunk timeout, startup cleanup, eviction, shutdown). The real model check is in the Timing table above.

---

### Task P4: Contract (built) and quality setting (deferred)

**Built: the contract.** `POST /vocals` takes `{videoIds, at?}`. `at` (a finite number, 0 or more, default 0) is the playhead in seconds for the FIRST id only. Older site code that sends only `videoIds` still works. At most 5 ids. Song states: `queued`, `working`, `live`, `ready`, `failed`. `live` means the finished span holds the playhead and reaches at least one whole segment (4 s) past it, or the end of the song. Once live, a song stays `live` while it is in the list, even after a seek (the file then plays the original vocals for a moment). It leaves that state when it is `ready`, `failed`, dropped from the list, or its file was evicted. `working` and `live` carry `progress` (0 to 1, chunks done). `failed` carries `error`. `modelProgress` is unchanged. A state may read `queued` for the first few milliseconds after a request, until the worker picks the song up.

`/play` with `instrumental: true` uses the file only when the song is `live` or `ready` (`Vocals::playable_fn`). Otherwise it plays the original and replies `instrumental: false`. `/health` keeps `vocals`.

**Site (Task 7/8 changes, not built):** `VocalsSong.state` gains `'live'`. `useVocalRemoval` sends the playhead as `at` with every poll and treats `live` as ready. A cold song: remember the start position, wait for `live`, `failed` or 15 s, then call `bridge.play` from that position.

**Deferred until P1:** the `level` field, the four-way quality choice in `RoomSettings`, and Auto (benchmark Balanced on the GPU, then CPU; choose High at 20x or more, Balanced on GPU at 3x or more, else CPU Balanced at 2x or more, else Light; drop one level if a song falls behind). The rules written for them in the first design stay as the starting point: a pure `choose(gpu_balanced: Option<f32>, cpu_balanced: f32) -> (Level, Device)` tested at each boundary, and `KC_VOCALS_CPU=1` (debug builds only) to test Auto without the GPU. High never falls back to the CPU.

---

### Task P5: Check on real machines

- [x] This PC, High, silent: a cold song, and a seek into unfinished audio (see Timing). Not done: a skip while a song is live, a game running during a whole song, the laptop, listening.
- [ ] This PC, High: a cold song, a skip, and a seek into unfinished audio. Compare with the timing table.
- [ ] This PC with a game running: no dropouts, and the game stays playable. The model shares the GPU and needs about 4.3 GB of its memory.
- [ ] The laptop: write down its CPU and GPU, what Auto picks, the speed, and whether a live song keeps up.
- [ ] Listen to Balanced and Light on the three songs from Task 6. Check whether Light leaves backing vocals in.

---

### Task 6: Quality gate

In Part 2, score Balanced and Light with the same script: run the exe once per level. They have no pass mark; the numbers and the listening test decide whether they are offered.

The judge is not us: MUSDB18 has the true instrumental for every song. **Stop and report if the gate fails.**

- [ ] **Step 1: Add the benchmark** (checked on synthetic stems only)

`docs/benchmarks/vocal-model-benchmark.py`:

````python
"""Scores vocal removal against real multitrack stems: the app's own separator vs SCNet (scnet-web-wasm).

  python vocal-model-benchmark.py <folder of *.stem.mp4> <app.exe> <mel model.onnx> <scnet.onnx>

Needs ffmpeg, numpy and onnxruntime. Higher SDR = closer to the true instrumental.
"""
import pathlib, subprocess, sys, tempfile
import numpy as np, onnxruntime as ort

SR = 44100
GAP = np.zeros((SR, 2), np.float32)  # silence between clips, so they do not affect each other


def stem(path, i):  # stem.mp4 streams: 0 mix, 1 drums, 2 bass, 3 other, 4 vocals
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-map", f"0:a:{i}", "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, "<f4").reshape(-1, 2)


def app(exe, model, mix):
    with tempfile.TemporaryDirectory() as d:
        pcm, wav = pathlib.Path(d, "in.pcm"), pathlib.Path(d, "out.wav")
        mix.astype("<f4").tofile(pcm)
        subprocess.run([pathlib.Path(exe).resolve(), "--separate", pathlib.Path(model).resolve(), pcm, wav], check=True, stdout=subprocess.DEVNULL)
        return np.fromfile(wav, "<f4", offset=44).reshape(-1, 2)


def scnet(model, mix):  # same chunking as scnet-web-wasm's example/index.html
    n_fft, hop, chunk = 4096, 1024, 485100
    padded = 475 * hop + n_fft
    s = ort.InferenceSession(model, providers=["CPUExecutionProvider"])
    out = np.zeros_like(mix)
    for a in range(0, len(mix), chunk):
        c = mix[a:a + chunk].T
        x = np.pad(c, ((0, 0), (0, padded - c.shape[1])))
        X = np.fft.rfft(x[:, np.arange(n_fft)[None] + hop * np.arange(476)[:, None]], axis=-1).transpose(0, 2, 1) / np.sqrt(n_fft)
        spec = np.stack([X[0].real, X[0].imag, X[1].real, X[1].imag])[None].astype(np.float32)
        y = s.run(None, {s.get_inputs()[0].name: spec})[0].reshape(4, 4, n_fft // 2 + 1, 476)
        y = y[:3].sum(0)  # drums + bass + other
        f = np.fft.irfft(np.stack([y[0] + 1j * y[1], y[2] + 1j * y[3]]).transpose(0, 2, 1), n=n_fft, axis=-1) * np.sqrt(n_fft)
        o, w = np.zeros((2, padded)), np.zeros(padded)
        for t in range(476):
            o[:, t * hop:t * hop + n_fft] += f[:, t]
            w[t * hop:t * hop + n_fft] += 1
        out[a:a + chunk] = (o / w)[:, :c.shape[1]].T
    return out


def sdr(ref, est):
    return 10 * np.log10((ref ** 2).sum() / max(((ref - est) ** 2).sum(), 1e-12))


folder, exe, mel_model, scnet_model = sys.argv[1:]
clips = []
for p in sorted(pathlib.Path(folder).rglob("*.stem.mp4")):
    parts = [stem(p, i) for i in (1, 2, 3, 4)]
    n = min(map(len, parts))
    inst = sum(x[:n] for x in parts[:3])
    if np.sqrt((parts[3][:n] ** 2).mean()) > 0.01:  # skip clips with no singing
        clips.append((p.name, inst, inst + parts[3][:n]))
if not clips:
    sys.exit("no *.stem.mp4 files with singing in them")
mix = np.concatenate([x for _, _, m in clips for x in (m, GAP)])
results = {"app": app(exe, mel_model, mix), "scnet": scnet(scnet_model, mix)}
scores, at = {k: [] for k in ("no removal", *results)}, 0
for name, inst, m in clips:
    n = len(inst)
    scores["no removal"].append(sdr(inst, m))
    for k, r in results.items():
        scores[k].append(sdr(inst, r[at:at + n]))
    at += n + len(GAP)
print(f"{len(clips)} clips with vocals, instrumental SDR in dB")
for k, v in scores.items():
    print(f"{k:>10}: median {np.median(v):6.2f}   mean {np.mean(v):6.2f}   worst {min(v):6.2f}")
wins = sum(a > b for a, b in zip(scores["app"], scores["scnet"]))
print(f"app beats scnet on {wins}/{len(clips)}")
````

- [ ] **Step 2: Run it.** Needs the owner's OK to download [MUSDB18-7-STEMS.zip](https://zenodo.org/records/3270814) (147 MB, non-commercial research use; keep it out of the repo) and `scnet_base.onnx` (44 MB) from `elicwhite/scnet-browser-onnx`.

```sh
pip install numpy onnxruntime
python docs/benchmarks/vocal-model-benchmark.py <unzipped>/test desktop/src-tauri/target/release/karaoke-connect-desktop.exe mel-inst-dml-v1.onnx scnet_base.onnx
```

Pass: the app's median is at least 1 dB above SCNet's, and it wins on at least 40 of 50 clips (80 % if clips without singing are skipped).

- [ ] **Step 3: Listen.** Three songs the owner sings: one Thai, one Japanese, one English. The model card warns of slightly thinner backing than the base model. If it sounds thin, repeat Tasks 1 and 6 with the MIT base model and keep whichever the owner prefers blind.

- [ ] **Step 4: Commit** the script with the printed scores pasted under its docstring.

---

### Task 7: Site logic

> **Built 2026-12-21, adapted to streaming. The code in the repository replaces the blocks in Tasks 7 and 8.** Differences: the site sends the playhead with every `/vocals` poll and keeps polling while a song is `live`; a cold song waits silently (up to 25 s, with a notice on the stage) until it is playable, except while the model downloads; the last reply is kept when the queue moves on, so a prepared song starts at once; the karaoke search filter is hidden while vocals are removed. Tested in a browser with a simulated desktop app. Task 8 Step 3 (the real app) is still open.

- [ ] **Step 1: Write the failing tests**

`src/lib/vocals.test.ts`:

````ts
import { describe, expect, it } from 'vitest';
import type { Song } from '@/types/karaoke';
import { isBackingTrack, vocalsLabel, wantedVideoIds, type VocalsReply } from './vocals';

const song = (videoId: string, title = 'Yellow', artist = 'Coldplay'): Song =>
  ({ id: `q-${videoId}`, videoId, title, artist, thumbnail: '', duration: '4:00', addedBy: 'u' });
const reply = (s: VocalsReply['songs'][string], modelProgress: number | null = null): VocalsReply =>
  ({ songs: { a: s }, modelProgress });

describe('isBackingTrack', () => {
  it.each(['Yellow (Karaoke Version)', 'Idol [Instrumental]', '夜に駆ける (off vocal)', '【カラオケ】アイドル', 'คาราโอเกะ รักแรกพบ'])(
    'is true for %s', (t) => expect(isBackingTrack(song('a', t))).toBe(true));
  it('is true for a known karaoke channel', () => expect(isBackingTrack(song('a', 'Yellow', 'Sing King'))).toBe(true));
  it('is false for an original', () => expect(isBackingTrack(song('a', 'Yellow (Official Video)'))).toBe(false));
});

describe('wantedVideoIds', () => {
  it('takes the current song and the next two, in order', () =>
    expect(wantedVideoIds(['a', 'b', 'c', 'd', 'e'].map((v) => song(v)), 1)).toEqual(['b', 'c', 'd']));
  it('skips backing tracks and repeats', () =>
    expect(wantedVideoIds([song('a'), song('b', 'Yellow karaoke'), song('a')], 0)).toEqual(['a']));
  it('is empty for an empty queue', () => expect(wantedVideoIds([], 0)).toEqual([]));
});

describe('vocalsLabel', () => {
  it('shows the model download before the song progress', () =>
    expect(vocalsLabel(song('a'), reply({ state: 'working', progress: 0 }, 0.429))).toBe('Downloading the vocal model 42%'));
  it('shows progress, success and the failure reason', () => {
    expect(vocalsLabel(song('a'), reply({ state: 'working', progress: 0.5 }))).toBe('Removing vocals 50%');
    expect(vocalsLabel(song('a'), reply({ state: 'ready' }, 0))).toBe('Vocals removed');
    expect(vocalsLabel(song('a'), reply({ state: 'failed', error: 'longer than 15 minutes' }))).toBe('Playing the original: longer than 15 minutes');
  });
  it('explains skipped backing tracks and stays quiet without data', () => {
    expect(vocalsLabel(song('a', 'Yellow karaoke'), null)).toBe('This video already has no vocals');
    expect(vocalsLabel(song('a'), null)).toBeNull();
    expect(vocalsLabel(undefined, null)).toBeNull();
  });
});
````

`src/lib/audioBridge.test.ts`:

````diff
--- a/src/lib/audioBridge.test.ts
+++ b/src/lib/audioBridge.test.ts
@@ -107,6 +107,17 @@
     expect(invoke).toHaveBeenCalledWith('bridge', { path: '/pitch', body: { semitones: 6 } });
   });
 
+  it('asks for songs without vocals and plays the instrumental when told to', async () => {
+    const invoke = vi.fn().mockResolvedValue({ songs: {}, modelProgress: null });
+    (globalThis as { window?: unknown }).window = { __TAURI__: { core: { invoke } } };
+    await bridge.vocals(['abc']);
+    expect(invoke).toHaveBeenCalledWith('bridge', { path: '/vocals', body: { videoIds: ['abc'] } });
+    await bridge.play('abc', 3, false, 50, false, true);
+    expect(invoke).toHaveBeenLastCalledWith('bridge', {
+      path: '/play', body: { videoId: 'abc', start: 3, paused: false, volume: 50, muted: false, instrumental: true },
+    });
+  });
+
   it('desktopApp is undefined in a normal browser', () => {
     (globalThis as { window?: unknown }).window = {};
     expect(desktopApp()).toBeUndefined();
````

Run `bun run test`. Expected: `vocals.test.ts` cannot import `./vocals`; the new bridge test fails.

- [ ] **Step 2: Implement**

`src/lib/vocals.ts`:

````ts
import { KARAOKE_PROVIDERS } from '../../supabase/functions/youtube-search/karaokeRank';
import type { Song } from '@/types/karaoke';

export const VOCALS_POLL_MS = 1000;
/** The current song plus the next two: about 40 s of work each, so the queue stays ahead of the singer. */
const PREPARE_AHEAD = 2;

export interface VocalsSong { state: 'queued' | 'working' | 'ready' | 'failed'; progress?: number; error?: string }
/** Reply of the desktop app's `/vocals` path. `modelProgress` is null once the model is downloaded. */
export interface VocalsReply { songs: Record<string, VocalsSong>; modelProgress: number | null }

const NO_VOCALS = /karaoke|instrumental|off[\s-]*vocal|backing track|minus one|カラオケ|オフボーカル|คาราโอเกะ|노래방/i;

/** True when the video already has no lead vocal, so there is nothing to remove. */
export function isBackingTrack(song: Pick<Song, 'title' | 'artist'>): boolean {
  const channel = (song.artist || '').toLowerCase();
  return NO_VOCALS.test(song.title || '') || KARAOKE_PROVIDERS.some((p) => channel.includes(p));
}

/** Video ids to prepare now, most urgent first. */
export function wantedVideoIds(queue: Song[], index: number): string[] {
  const songs = queue.slice(index, index + 1 + PREPARE_AHEAD).filter((s) => !isBackingTrack(s));
  return [...new Set(songs.map((s) => s.videoId))];
}

/** One line for the settings panel, or null when there is nothing to say. */
export function vocalsLabel(song: Song | undefined, reply: VocalsReply | null): string | null {
  if (!song) return null;
  if (isBackingTrack(song)) return 'This video already has no vocals';
  const s = reply?.songs[song.videoId];
  if (!s) return null;
  if (s.state === 'ready') return 'Vocals removed';
  if (s.state === 'failed') return `Playing the original: ${s.error ?? 'vocal removal failed'}`;
  if (reply.modelProgress !== null) return `Downloading the vocal model ${Math.floor(reply.modelProgress * 100)}%`;
  if (s.state === 'working') return s.progress ? `Removing vocals ${Math.floor(s.progress * 100)}%` : 'Loading the song…';
  return 'Waiting…';
}
````

`src/lib/audioBridge.ts`:

````diff
--- a/src/lib/audioBridge.ts
+++ b/src/lib/audioBridge.ts
@@ -1,3 +1,5 @@
+import type { VocalsReply } from '@/lib/vocals';
+
 export const BRIDGE_POLL_MS = 500;
 export const BRIDGE_DRIFT_SEC = 0.15;
 export const BRIDGE_IDLE_STALL_MS = 5000;
@@ -19,9 +21,11 @@
 }
 
 export const bridge = {
-  health: () => bridgeFetch<{ ok: boolean }>('/health'),
-  play: (videoId: string, start = 0, paused = false, volume = 100, muted = false) =>
-    bridgeFetch('/play', { videoId, start, paused, volume, muted }),
+  health: () => bridgeFetch<{ ok: boolean; vocals?: boolean }>('/health'),
+  play: (videoId: string, start = 0, paused = false, volume = 100, muted = false, instrumental = false) =>
+    bridgeFetch('/play', { videoId, start, paused, volume, muted, instrumental }),
+  /** Songs wanted without vocals, most urgent first; also returns their progress. */
+  vocals: (videoIds: string[]) => bridgeFetch<VocalsReply>('/vocals', { videoIds }),
   volume: (volume: number, muted: boolean) => bridgeFetch('/volume', { volume, muted }),
   pause: (paused: boolean) => bridgeFetch('/pause', { paused }),
   seek: (time: number) => bridgeFetch('/seek', { time }),
````

`src/hooks/useAudioBridge.ts`:

````diff
--- a/src/hooks/useAudioBridge.ts
+++ b/src/hooks/useAudioBridge.ts
@@ -10,6 +10,8 @@
   available: boolean;
   enabled: boolean;
   active: boolean;
+  /** The connected app can remove vocals (older apps cannot). */
+  vocals: boolean;
   setEnabled: (v: boolean) => void;
   status: BridgeStatus | null;
   polledAt: number;
@@ -23,6 +25,7 @@
 export function useAudioBridge(role: RoomRole, onFailure: () => void): UseAudioBridge {
   const isPlayer = role === 'player';
   const [available, setAvailable] = useState(false);
+  const [vocals, setVocals] = useState(false);
   const [enabled, setEnabledState] = useState(readEnabled);
   const [status, setStatus] = useState<BridgeStatus | null>(null);
   const [polledAt, setPolledAt] = useState(0);
@@ -41,7 +44,7 @@
     let cancelled = false;
     const check = () => {
       bridge.health().then((h) => {
-        if (!cancelled && h?.ok) { setAvailable(true); setError(null); }
+        if (!cancelled && h?.ok) { setAvailable(true); setVocals(h.vocals === true); setError(null); }
       }).catch(() => { /* not ready */ });
     };
     check();
@@ -81,5 +84,5 @@
     return () => { cancelled = true; clearInterval(id); };
   }, [active]);
 
-  return { available: isPlayer && available, enabled, active, setEnabled, status, polledAt, error };
+  return { available: isPlayer && available, enabled, active, vocals: active && vocals, setEnabled, status, polledAt, error };
 }
````

`src/hooks/useVocalRemoval.ts`:

````ts
import { useCallback, useEffect, useState } from 'react';
import type { Song } from '@/types/karaoke';
import { bridge } from '@/lib/audioBridge';
import { VOCALS_POLL_MS, vocalsLabel, wantedVideoIds, type VocalsReply } from '@/lib/vocals';

const ENABLED_KEY = 'kc:vocals:enabled';

export interface UseVocalRemoval {
  /** The desktop app is connected and new enough. */
  supported: boolean;
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  /** The current song has an instrumental ready to play. */
  ready: boolean;
  label: string | null;
}

// Off until asked for: the first use downloads a 460 MB model.
function readEnabled(): boolean {
  try { return localStorage.getItem(ENABLED_KEY) === 'true'; } catch { return false; }
}

export function useVocalRemoval(supported: boolean, queue: Song[], index: number): UseVocalRemoval {
  const [enabled, setEnabledState] = useState(readEnabled);
  const [reply, setReply] = useState<VocalsReply | null>(null);
  const setEnabled = useCallback((v: boolean) => {
    setEnabledState(v);
    try { localStorage.setItem(ENABLED_KEY, String(v)); } catch { /* private mode */ }
  }, []);

  const on = supported && enabled;
  const wanted = on ? wantedVideoIds(queue, index).join(',') : '';

  // Asking is also the status poll; it stops once every wanted song is ready or failed.
  useEffect(() => {
    setReply(null);
    if (!on) return;
    const ids = wanted ? wanted.split(',') : [];
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      let busy = true;
      try {
        const r = await bridge.vocals(ids);
        if (cancelled) return;
        setReply(r);
        busy = Object.values(r.songs).some((s) => s.state === 'queued' || s.state === 'working');
      } catch { /* the bridge poll reports a lost app */ }
      if (!cancelled && busy) timer = window.setTimeout(tick, VOCALS_POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [on, wanted]);

  // Turning it off drops whatever is still queued.
  useEffect(() => {
    if (supported && !enabled) bridge.vocals([]).catch(() => {});
  }, [supported, enabled]);

  const song = queue[index];
  return {
    supported,
    enabled,
    setEnabled,
    ready: on && !!song && reply?.songs[song.videoId]?.state === 'ready',
    label: on ? vocalsLabel(song, reply) : null,
  };
}
````

- [ ] **Step 3:** `bun run test`. Expected: 227 passed.

- [ ] **Step 4: Commit** `git add src && git commit -m "feat: ask the desktop app for songs without vocals"`

---

### Task 8: Room, settings and search

When a player removes vocals, every phone in the room searches for originals instead of karaoke versions. Presence carries the flag.

- [ ] **Step 1: Apply**

`src/types/karaoke.ts`:

````diff
--- a/src/types/karaoke.ts
+++ b/src/types/karaoke.ts
@@ -13,6 +13,8 @@
   role?: RoomRole;
   joinedAt?: number;
   hasAuthoritativeState?: boolean;
+  /** This player removes vocals itself, so searches in the room should return originals. */
+  vocalRemoval?: boolean;
   team?: 'left' | 'right';
   score?: number;
   discordId?: string;
````

`src/hooks/useRoom.ts`:

````diff
--- a/src/hooks/useRoom.ts
+++ b/src/hooks/useRoom.ts
@@ -21,6 +21,7 @@
   requestSync: () => void;
   role: RoomRole;
   setRole: (role: RoomRole) => void;
+  setVocalRemoval: (on: boolean) => void;
   isClock: boolean;
 }
 
@@ -49,6 +50,7 @@
   const roleRef = useRef(role);
   const isClockRef = useRef(false);
   const hasAuthoritativeStateRef = useRef(false);
+  const vocalRemovalRef = useRef(false);
   const clockIdRef = useRef<string | null>(null);
   const usersRef = useRef(users);
   const getClockPlaybackRef = useRef(getClockPlayback);
@@ -78,6 +80,7 @@
         ...user,
         role: roleRef.current,
         hasAuthoritativeState: true,
+        vocalRemoval: vocalRemovalRef.current,
       });
     }
   }, [user]);
@@ -147,6 +150,7 @@
             ...user,
             role: roleRef.current,
             hasAuthoritativeState: hasAuthoritativeStateRef.current,
+            vocalRemoval: vocalRemovalRef.current,
           });
           setIsConnected(true);
           const { data } = await supabase
@@ -218,6 +222,20 @@
         ...user,
         role: next,
         hasAuthoritativeState: hasAuthoritativeStateRef.current,
+        vocalRemoval: vocalRemovalRef.current,
+      });
+    }
+  }, [user]);
+
+  const setVocalRemoval = useCallback((on: boolean) => {
+    if (vocalRemovalRef.current === on) return;
+    vocalRemovalRef.current = on;
+    if (channelRef.current && user) {
+      void channelRef.current.track({
+        ...user,
+        role: roleRef.current,
+        hasAuthoritativeState: hasAuthoritativeStateRef.current,
+        vocalRemoval: on,
       });
     }
   }, [user]);
@@ -304,6 +322,7 @@
     requestSync,
     role,
     setRole,
+    setVocalRemoval,
     isClock,
   };
 };
````

`src/components/SongSearch.tsx`:

````diff
--- a/src/components/SongSearch.tsx
+++ b/src/components/SongSearch.tsx
@@ -41,6 +41,8 @@
   fill?: boolean;
   voiceSearch?: boolean;
   queueFeedback?: boolean;
+  /** The player removes vocals itself, so look for the original recording. */
+  originals?: boolean;
 }
 
 type SearchTab = 'songs' | 'artists';
@@ -52,6 +54,7 @@
   fill = false,
   voiceSearch = false,
   queueFeedback = false,
+  originals = false,
 }) => {
   const { karaokeFilterEnabled, setKaraokeFilterEnabled } = useTheme();
   const [query, setQuery] = useState('');
@@ -91,7 +94,7 @@
         // The edge function biases the query and re-ranks known karaoke
         // providers to the top when the karaoke flag is set.
         const { data, error } = await supabase.functions.invoke('youtube-search', {
-          body: { query: trimmedQuery, type: 'video', karaoke: karaokeFilterEnabled },
+          body: { query: trimmedQuery, type: 'video', karaoke: karaokeFilterEnabled && !originals },
         });
         if (error) throw error;
         setResults(data.results || []);
@@ -325,7 +328,7 @@
             <User className="w-3.5 h-3.5" />
             Artists
           </button>
-          <button
+          {!originals && <button
             onClick={() => setKaraokeFilterEnabled(!karaokeFilterEnabled)}
             title="Surface karaoke / instrumental versions first"
             className={cn(
@@ -337,7 +340,7 @@
           >
             <Mic2 className="w-3.5 h-3.5" />
             Karaoke
-          </button>
+          </button>}
         </div>
       </div>
 
````

`src/components/RoomSettings.tsx`:

````diff
--- a/src/components/RoomSettings.tsx
+++ b/src/components/RoomSettings.tsx
@@ -1,6 +1,7 @@
 import React from 'react';
 import { Minus, Plus, Search, Settings } from 'lucide-react';
 import type { UseAudioBridge } from '@/hooks/useAudioBridge';
+import type { UseVocalRemoval } from '@/hooks/useVocalRemoval';
 import { cn } from '@/lib/utils';
 import { Button } from '@/components/ui/button';
 import {
@@ -21,11 +22,12 @@
   showTrigger?: boolean;
   /** Player device only; omit on remotes. */
   audioBridge?: UseAudioBridge;
+  vocalRemoval?: UseVocalRemoval;
   pitch?: number;
   onPitchChange?: (n: number) => void;
 }
 
-export const RoomSettings: React.FC<RoomSettingsProps> = ({ open, onOpenChange, showTrigger = true, audioBridge, pitch = 0, onPitchChange }) => {
+export const RoomSettings: React.FC<RoomSettingsProps> = ({ open, onOpenChange, showTrigger = true, audioBridge, vocalRemoval, pitch = 0, onPitchChange }) => {
   const { karaokeFilterEnabled, setKaraokeFilterEnabled } = useTheme();
 
   return (
@@ -101,6 +103,21 @@
                   />
                 )}
               </div>
+              {vocalRemoval?.supported && (
+                <div className="flex items-center justify-between gap-4">
+                  <div className="space-y-1">
+                    <div className="text-sm font-medium">Remove vocals</div>
+                    <p className="text-xs leading-relaxed text-muted-foreground" role="status">
+                      {vocalRemoval.label ?? 'Sing over the original recording. Downloads 460 MB the first time.'}
+                    </p>
+                  </div>
+                  <Switch
+                    checked={vocalRemoval.enabled}
+                    onCheckedChange={vocalRemoval.setEnabled}
+                    aria-label="Toggle vocal removal"
+                  />
+                </div>
+              )}
               {audioBridge.active && onPitchChange && (
                 <div className="flex items-center justify-between gap-4">
                   <span className="text-xs text-muted-foreground">Pitch (semitones)</span>
````

`src/pages/Room.tsx`:

````diff
--- a/src/pages/Room.tsx
+++ b/src/pages/Room.tsx
@@ -7,6 +7,7 @@
 import { useLyrics } from '@/hooks/useLyrics';
 import { useLyricsPreload } from '@/hooks/useLyricsPreload';
 import { useAudioBridge } from '@/hooks/useAudioBridge';
+import { useVocalRemoval } from '@/hooks/useVocalRemoval';
 import { bridge as bridgeApi, clampSemitones, interpolateBridgeTime, isTrackFinished, isTrackLoaded, isTrackStalled, videoNeedsCorrection } from '@/lib/audioBridge';
 import { lrclibSearchText, type LrclibTrack } from '@/lib/lrclib';
 import { initRomanization, containsJapanese } from '@/lib/romanization';
@@ -109,6 +110,7 @@
     requestSync,
     role,
     setRole,
+    setVocalRemoval,
     isClock,
     sendPlayerCommand,
   } = useRoom(code || '', user, getClockPlayback, initialRole, handlePlayerCommand);
@@ -199,6 +201,11 @@
   const audioBridge = useAudioBridge(role, () => {
     toast({ title: 'Audio bridge disconnected', description: 'Using browser audio' });
   });
+  const vocalRemoval = useVocalRemoval(audioBridge.vocals, queue, playbackState.currentSongIndex);
+  const removingVocals = vocalRemoval.supported && vocalRemoval.enabled;
+  useEffect(() => { setVocalRemoval(removingVocals); }, [removingVocals, setVocalRemoval]);
+  // Phones search too, so they follow whichever player is in the room.
+  const searchOriginals = users.some((u) => u.vocalRemoval);
   // A song mpv could not play stays on browser audio; the next song tries the bridge again.
   const [failedSongId, setFailedSongId] = useState<string | null>(null);
   const bridgeOn = audioBridge.active && !(currentSong && currentSong.id === failedSongId);
@@ -213,6 +220,7 @@
   const [userMuted, setUserMuted] = useState(false);
   const toggleMute = useCallback(() => setUserMuted((m) => !m), []);
   const bridgeVideoIdRef = useRef<string | null>(null);
+  const bridgeSongIdRef = useRef<string | null>(null);
   const bridgeEndedRef = useRef<string | null>(null);
   const bridgeWasActiveRef = useRef(false);
   const [pitch, setPitch] = useState(0);
@@ -241,6 +249,7 @@
       if (bridgeWasActiveRef.current) {
         bridgeWasActiveRef.current = false;
         bridgeVideoIdRef.current = null;
+        bridgeSongIdRef.current = null;
         bridgeApi.stop().catch(() => {});
       }
       return;
@@ -248,23 +257,30 @@
     bridgeWasActiveRef.current = true;
     bridgeStalledSinceRef.current = null;
     const vid = currentSong?.videoId ?? null;
+    // Same song again: only the source changed (vocals on/off), so carry on from here in the same key.
+    const swap = !!currentSong && bridgeSongIdRef.current === currentSong.id;
+    if (swap && bridgeEndedRef.current) return;
+    bridgeSongIdRef.current = currentSong?.id ?? null;
     bridgeVideoIdRef.current = vid;
     bridgeEndedRef.current = null;
     if (!vid) {
       bridgeApi.stop().catch(() => {});
       return;
     }
-    const start = expectedPosition(playbackState, Date.now());
+    const start = swap ? currentTimeRef.current : expectedPosition(playbackState, Date.now());
     const songId = currentSong.id;
-    bridgeApi.play(vid, start, !playbackState.isPlaying, volume, userMuted).catch(() => {
+    bridgeApi.play(vid, start, !playbackState.isPlaying, volume, userMuted, vocalRemoval.ready).then(() => {
+      // /play always starts in the original key
+      if (swap && pitchRef.current !== 0) return bridgeApi.pitch(pitchRef.current);
+    }).catch(() => {
       if (bridgeVideoIdRef.current === vid) failBridgeSong(songId);
     });
-    if (pitchRef.current !== 0) {
+    if (!swap && pitchRef.current !== 0) {
       pitchRef.current = 0;
       setPitch(0);
     }
   // eslint-disable-next-line react-hooks/exhaustive-deps
-  }, [bridgeOn, isReady, currentSong?.id]);
+  }, [bridgeOn, isReady, currentSong?.id, vocalRemoval.ready]);
 
   // Route mute and volume to the audible output.
   useEffect(() => {
@@ -622,7 +638,7 @@
     <div className="flex h-full flex-col bg-[hsl(var(--surface))]">
       {/* Search is always pinned to the top of the panel */}
       <div className="border-b border-white/10 p-4">
-        <SongSearch onAddSong={handleAddSong} userId={user.id} resultsPlacement="inline" />
+        <SongSearch originals={searchOriginals} onAddSong={handleAddSong} userId={user.id} resultsPlacement="inline" />
       </div>
 
       {/* Queue / Lyrics / Playlists tabs */}
@@ -843,7 +859,7 @@
               <SheetDescription>Search and add to the shared queue.</SheetDescription>
             </SheetHeader>
             <div className="flex min-h-0 flex-1 flex-col px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2">
-              <SongSearch onAddSong={handleAddSong} userId={user.id} resultsPlacement="inline" fill voiceSearch queueFeedback />
+              <SongSearch originals={searchOriginals} onAddSong={handleAddSong} userId={user.id} resultsPlacement="inline" fill voiceSearch queueFeedback />
             </div>
           </SheetContent>
         </Sheet>
@@ -872,7 +888,7 @@
           </SheetContent>
         </Sheet>
 
-        <RoomSettings open={settingsOpen} onOpenChange={setSettingsOpen} showTrigger={false} audioBridge={role === 'player' ? audioBridge : undefined} pitch={pitch} onPitchChange={handlePitch} />
+        <RoomSettings open={settingsOpen} onOpenChange={setSettingsOpen} showTrigger={false} audioBridge={role === 'player' ? audioBridge : undefined} vocalRemoval={vocalRemoval} pitch={pitch} onPitchChange={handlePitch} />
         <FloatingReactions reactions={reactions} />
       </div>
     );
@@ -1239,7 +1255,7 @@
         </div>
       </section>
 
-      <RoomSettings open={settingsOpen} onOpenChange={setSettingsOpen} showTrigger={false} audioBridge={role === 'player' ? audioBridge : undefined} pitch={pitch} onPitchChange={handlePitch} />
+      <RoomSettings open={settingsOpen} onOpenChange={setSettingsOpen} showTrigger={false} audioBridge={role === 'player' ? audioBridge : undefined} vocalRemoval={vocalRemoval} pitch={pitch} onPitchChange={handlePitch} />
     </div>
   );
 };
````

- [ ] **Step 2:** `bun run test`, `bunx eslint src/pages/Room.tsx src/hooks src/components/SongSearch.tsx src/components/RoomSettings.tsx`, `bun run build`. Expected: all clean.

- [ ] **Step 3: Check it in the app.** `bun run dev`, then `npm run dev` in `desktop/`:
  1. Turn on **Remove vocals** and queue an original. It plays with vocals, then they drop out without a jump in position. The status goes download, loading, removing, "Vocals removed".
  2. The second song is ready before the first ends.
  3. Set pitch to +2 before the swap. It stays +2 after.
  4. Switch off and on mid-song. Each swap keeps the position, and lyrics stay in time.
  5. Queue a video with "Karaoke" in its title. Status: "This video already has no vocals".
  6. Join from a phone. Its search has no Karaoke button and returns originals.
  7. Close the app while it is removing vocals. No `karaoke-connect-desktop.exe` stays in Task Manager.
  8. Video and lyric animation stay smooth while the GPU works. If not, stop and report.

- [ ] **Step 4: Commit** `git add src && git commit -m "feat: sing over any song with vocals removed"`

---

### Task 9: Docs and release

Gate: no release with the Balanced or Light model until Task P1 has cleared its licence. High can ship alone.

- [ ] **Step 1: Add to `CLAUDE.md`**, after the "Desktop app (bit-perfect audio)" bullets:

```markdown
- Vocal removal ([vocals.rs](desktop/src-tauri/src/vocals.rs), [dsp.rs](desktop/src-tauri/src/dsp.rs)): the site posts the wanted video ids to `/vocals` and polls the same path. The app decodes with mpv, then runs the model in a child process (`--separate`) on DirectML, and caches `<videoId>.wav` (float, 4 GB LRU) in the app's local data folder. `/play` with `instrumental: true` uses that file. The model comes from the `vocal-model-v1` release; create model releases with `--latest=false`, because the updater reads the latest release. `onnxruntime.dll` is loaded at run time on purpose: linking it would make the app need the VC++ runtime to start.
```

- [ ] **Step 2: Release the app first, then the site.** Set `version` to `0.2.0` in `desktop/src-tauri/tauri.conf.json`, merge the desktop commits, push tag `desktop-v0.2.0`, publish the draft. Then merge the site commits. Tagging, publishing and merging each need the owner's OK.

- [ ] **Step 3: Install the published build over the old one** and repeat checks 1 and 7 of Task 8.

## Left out

- **Website without the app:** needs a server that downloads YouTube audio. Those users keep the karaoke search.
- **PCs too slow even for Light:** songs are prepared ahead where possible; otherwise the original plays and the reason is shown.
- **Vocal volume slider, backing-vocal control:** not asked for.
- **`worker/` and `karaoke_tracks`:** superseded by this, not deleted here.
