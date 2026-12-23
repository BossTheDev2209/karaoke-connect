# A fast vocal model (research, 2026-12-23)

Question: is there a small model that matches Cider's "Sing"? Nothing in the app was changed.

## What Cider uses: unknown

Cider 4.1.0 (17 December 2026) says Sing will "turn down the vocals", that Cider "downloads what it needs and checks that your computer can run it", and lists where it is unavailable (https://cider.sh/changelogs/4.1.0). No model name, size or method is given. A few web searches found no other statement. Cider's Discord was not searched. The 40 MB figure is unconfirmed. Cider was not downloaded or inspected.

## Result

- Small models run 3 to 5 times faster than ours and need far less GPU memory.
- None beats our model. The best small ones are close: median 0.3 to 0.6 dB below on instrumental SDR.
- On the processor ours is unusable (5 to 8 minutes per minute of audio). The small ones manage a minute of audio in 26 to 80 s.

## Measurements

RTX 4070 Ti (12 GB), i5-13400F, onnxruntime 1.24.4 (same version as the app), DirectML, and CPU with 4 threads. No test app was running; other programs held about 1.3 GB of GPU memory. SDR is the median over the 50 test excerpts (7 s each) of MUSDB18-7, computed per excerpt on the whole signal. It is not comparable with published museval or Multisong numbers.

| Model | Size | Inst. SDR | Vocal SDR | GPU s per min | GPU load s | First audio, loaded (s) | GPU MB | CPU s per min |
|---|---|---|---|---|---|---|---|---|
| no removal | | 4.47 | 0.00 | | | | | |
| ours, best | 460 MB | 15.05 | 10.78 | about 2x high (not timed) | | | | |
| ours, high | 460 MB | 14.91 | 10.62 | 10.8 | 12.1 | 1.4 | 4260 | 465 |
| ours, fast | 460 MB | 14.88 | 10.55 | 5.8 | 9.0 | 0.7 | 4170 | 301 |
| Kim_Vocal_2 | 67 MB | 14.88 | 10.66 | 3.1 | 1.8 | 0.23 | 1850 | 80 |
| kuielab_b vocals | 30 MB | 14.50 | 9.76 | 2.1 | 1.7 | 0.15 | 580 | 26 |
| UVR Inst_HQ_4 | 59 MB | 14.45 | 10.44 | 3.3 | 1.9 | 0.24 | 1070 | 64 |
| SCNet (base) | 42 MB ckpt, 48 MB ONNX | 13.91 | 9.58 | 2.7 | 7.6 | 0.36 | 1820 | 34 |
| kuielab_a vocals | 30 MB | 13.02 | 8.63 | 2.2 | 1.9 | 0.33 | 1030 | 29 |

"GPU load" includes the first chunk. "First audio" is model time only, with the model already loaded. GPU MB is the rise in nvidia-smi's total while running. Against ours-high per excerpt: Kim_Vocal_2 is better on 19 of 50 (worst -5.9 dB), Inst_HQ_4 on 15 (-4.0), kuielab_b on 10 (-3.6), SCNet on 4 (-6.6).

The model is not the whole wait. The app decodes the whole song (after yt-dlp fetches it) before the first segment, so a faster model alone will not feel instant. That download and decode time was not measured.

## Candidates, sources and licences

| Model | Source | Published SDR | Licence of the weights | Ship in a free public app? |
|---|---|---|---|---|
| kuielab_a / kuielab_b | https://zenodo.org/records/6513062 (onnx_A.zip, onnx_B.zip; MD5 checked) | vocals 9.00 on MUSDB18 for the full ensemble with mixer and Demucs (https://arxiv.org/abs/2111.12203), not for this single file | CC BY 4.0 (Zenodo record) | Yes, with credit. The cleanest option. |
| Kim_Vocal_2 | https://huggingface.co/aaatmy/uvr-mdx-net-onnx (mirror of UVR's public release) | none verified | The author's comment: free to use "in any way you like, including for commercial use" (https://github.com/KimberleyJensen/kmdx-net_music-source-separation/issues/3). A permission, not a licence file. | Likely yes, with credit. Redistribution is not named. Host our own copy and keep a record of the comment. |
| SCNet | https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/download/v.1.0.6/scnet_checkpoint_musdb18.ckpt | MUSDB vocals 9.90, Multisong vocals 8.27 (same repo, docs/pretrained_models.md) | Author confirms MIT for "SCNet and SCNet-large" weights (https://github.com/starrytong/SCNet/issues/35). That this mirrored file is the same checkpoint was not checked. | Likely yes. Trained on MUSDB18, which is non-commercial data. |
| UVR Inst_HQ_4 | same mirror | none verified | No licence on the weights. UVR's current README says to check each model's licence. | No, until the authors answer. Open questions: UVR issues 2341 and 2444. |

Rejected without benchmarking:

- Demucs / HTDemucs: the author states the weights are not MIT and are "only for scientific purposes" (https://github.com/facebookresearch/demucs/issues/327).
- Open-Unmix: umx and umxhq are MIT, but quality is far lower; umxl is non-commercial.
- DTTNet (about 20 MB): code Apache-2.0, no statement for the weights, no ONNX.
- Small Mel-RoFormers (Aname, MIT; unwa, no licence): about 200 MB, over the size range.
- musetric duality students (Apache-2.0, ONNX, about 220 to 240 MB): over the range, but a licensed candidate for a smaller "High". Untested.
- TF-GridNet, Bandit, TIGER: no suitable music vocal weights found, or made for speech and film sound.

## Input framing and DirectML

Ours: n_fft 2048, hop 441, 8 s chunk, input [1, 2050, 801, 2], output vocals.

| Model | n_fft / hop | Input | Chunk | Notes |
|---|---|---|---|---|
| kuielab_b | 6144 / 1024 | [1, 4, 2048, 256] | 261,120 samples (5.9 s) | planes L re, L im, R re, R im; compensate 1.035 |
| kuielab_a | 6144 / 1024 | [1, 4, 2048, 512] | 523,264 (11.9 s) | compensate 1.035 |
| Kim_Vocal_2 | 7680 / 1024 | [1, 4, 3072, 256] | 261,120 | compensate 1.009 |
| Inst_HQ_4 | 5120 / 1024 | [1, 4, 2560, 256] | 261,120 | predicts the instrumental; compensate 1.019 |
| SCNet | 4096 / 1024, rectangular window, divided by 64 | [1, 4, 2049, 476] | 485,100 (11 s) | output [1, 4 stems, 4, 2049, 476], vocals last |

MDX models: drop n_fft/2 samples at each end of a chunk, zero the lowest 3 input bins, and treat bins above dim_f as zero vocals. All four ran on DirectML and matched the CPU (93 to 106 dB).

SCNet needed an export (torch.fft replaced by MatMul). **Its output on DirectML is wrong with graph fusion on** (-17 dB against CPU) and correct with `ep.dml.disable_graph_fusion=1` (57 dB). The app's device test only checks that a chunk returns, so it would not catch this. The ONNX plus our STFT matches the original PyTorch model at 64 dB on CPU.

## Recommendation

1. Listen to the samples first.
2. Add one "Light" level with **kuielab_b** (CC BY 4.0, 30 MB, 580 MB GPU, about 2x faster than real time on this CPU). It is the one that helps friends with weak or non-NVIDIA cards.
3. If it sounds too rough, use **Kim_Vocal_2** instead: same median SDR as ours, 67 MB, but 1.85 GB GPU and on this CPU slower than real time (80 s per minute at 25% overlap).
4. Do not take SCNet: lower quality and a DirectML trap.

Cider "turns down" vocals. If some voice is left in the mix, artifacts are masked and it can sound better than full removal. This is a guess from their wording. It is cheap to try in our app: a vocal volume setting, for any model.

### What adding the level takes

- `dsp.rs`: constants and layout are fixed to the RoFormer. Add per-model n_fft, hop, chunk, dim_f, compensate and edge trim; the [1, 4, F, T] layout; and chunk/segment arithmetic for the trim.
- `vocals.rs`: a model per quality (URL, SHA-256, size), a `light` value in `Quality` with a `.light.wav` suffix, and a child restart when the model changes.
- Release asset for the model, with `--latest=false`; licence note with credit in `desktop/src-tauri/licenses/`.
- Site: the new `quality` value and strings in English and Thai. Release the app first; the site must tolerate older apps.
- Test: compare 30 s with UVR's own output for the same model (target difference at or below -40 dB).
- Separately, for "instantly": start separating while the song is still downloading or decoding.

## Listening samples

Folder: `C:\Users\khunb\AppData\Local\Temp\claude\s\608207692323\scratchpad\listen` (temporary; copy it if you want to keep it).

In each clip folder: `0_original.mp3`, `1_ours_high.mp3`, `2_ours_fast.mp3`, `3_kuielab_b.mp3`, `4_kim_vocal_2.mp3`, `5_inst_hq4.mp3`, `6_scnet.mp3`.

- `jamendo-124697`, `jamendo-136650`, `jamendo-139353`: 30 s of Josh Woodward songs, CC BY 3.0, from archive.org under those identifiers.
- `musdb7s ...` (two): 7 s MUSDB18 excerpts, with `0_true_instrumental.mp3`. MUSDB18 is for educational, non-commercial use: do not share or publish them.

Scripts (not in the repo): `C:\Users\khunb\AppData\Local\Temp\claude\s\608207692323\scratchpad\fastmodel-scripts`. Models: `...\scratchpad\models`.

## Not verified

- Cider's model, size and method.
- How the samples sound (nobody has listened yet).
- Any weak, AMD or Intel GPU, or a slow CPU.
- Published SDR for Kim_Vocal_2 and Inst_HQ_4.
- The MDX framing against UVR's own output.
- SDR on full songs: 7 s excerpts give the models little context.
