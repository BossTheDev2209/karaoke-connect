# Vocal models: handoff (2026-12-23)

**Update, same day:** continued in `2026-12-23-instant-vocals.md`: Kim_Vocal_2 is in (option 2, fetched at run time), candidates A and G are measured.

When this was written nothing below was implemented. Read with `2026-12-23-fast-vocal-model.md` (same folder, first benchmark).

## What was asked

1. Find a small model that matches Cider's "Sing" (the user sees it as about 40 MB, instant, better than our Best; none of that is confirmed).
2. The user listened to the samples and **prefers Kim_Vocal_2 for the Fast level**.
3. Then: find candidates that could beat our **High and Best**, and write them down here instead of implementing.

## What we ship today

One model for all three levels; Fast, High and Best differ only in chunk overlap (`Quality::hop` in `dsp.rs`: 7/8, 1/2, 1/4 of the 8 s chunk).

- `mel_roformer_inst_ft_fp16.onnx` from https://huggingface.co/aaatmy/roformer-instrumental-ft: an instrumental fine-tune of Kim's Mel-Band RoFormer (https://huggingface.co/KimberleyJSN/melbandroformer, MIT).
- One node patched to FP32 for DirectML (`desktop/scripts/patch-vocal-model.py`), released as `mel-inst-dml-v1.onnx` (459,796,456 bytes) on `vocal-model-v1`.
- Its author reports instrumental SDR 13.22 against 12.56 for plain Kim, mean over their own 16 songs (targets made by subtraction). **Not comparable** with any other number here.
- Licence note: the aaatmy repo is tagged `other` ("see base models"). `vocal-model-SOURCE.txt` records the base's MIT; no explicit statement from the fine-tuner for the fine-tune was found.

## Measured so far (from the first benchmark)

RTX 4070 Ti, onnxruntime 1.24.4, DirectML. SDR = median over the 50 MUSDB18-7 test excerpts (7 s), not comparable with published numbers.

| Model | Size | Inst. SDR | Vocal SDR | GPU s/min | GPU load s | GPU MB | CPU s/min |
|---|---|---|---|---|---|---|---|
| ours, best | 460 MB | 15.05 | 10.78 | about 2x high (not timed) | | | |
| ours, high | 460 MB | 14.91 | 10.62 | 10.8 | 12.1 | 4260 | 465 |
| ours, fast | 460 MB | 14.88 | 10.55 | 5.8 | 9.0 | 4170 | 301 |
| Kim_Vocal_2 | 67 MB | 14.88 | 10.66 | 3.1 | 1.8 | 1850 | 80 |
| kuielab_b | 30 MB | 14.50 | 9.76 | 2.1 | 1.7 | 580 | 26 |
| UVR Inst_HQ_4 | 59 MB | 14.45 | 10.44 | 3.3 | 1.9 | 1070 | 64 |
| SCNet base | 48 MB | 13.91 | 9.58 | 2.7 | 7.6 | 1820 | 34 |

**A small model alone will not feel instant.** The app decodes the whole song (after yt-dlp fetches it) before the child gets `open` (`c.decoded && c.run == 0` in the worker in `vocals.rs`). That wait was not measured. Starting separation during decode is a separate change (`Separator` takes the whole mix).

## Fast level: Kim_Vocal_2 licence risk

The only permission is a comment by the author: free to use "in any way you like, including for commercial use" (https://github.com/KimberleyJensen/kmdx-net_music-source-separation/issues/3). **It does not name redistribution**, and there is no licence file. Options:

1. **Ask the author** to confirm that a free app may mirror and redistribute `Kim_Vocal_2.onnx`. Cleanest if they answer.
2. **Fetch at run time** from the existing public release, with a pinned SHA-256: https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/Kim_Vocal_2.onnx (66,759,214 bytes). We redistribute nothing, but this is UVR's host, not the author's (no author-hosted copy was found), and it can disappear. It is not confirmed to be byte-identical to the file benchmarked (from `aaatmy/uvr-mdx-net-onnx`).
3. **Ship kuielab_b** (CC BY 4.0, https://zenodo.org/records/6513062): no doubt about the licence, median 0.4 dB lower, 580 MB of GPU memory.

## Candidates for High and Best

"Multisong" = vocal SDR on the MVSEP Multisong set (https://github.com/ZFTurbo/Music-Source-Separation-Training/blob/main/docs/pretrained_models.md unless another source is given). Plain Kim Mel-RoFormer, our base, is 10.98 there. No Multisong number for our fine-tune was found. GPU memory is unknown for every candidate (ours: 4.3 GB).

| Candidate | Download and size | Published SDR | Weight licence; may we ship or fetch? | ONNX / effort | DirectML, speed against ours |
|---|---|---|---|---|---|
| **A. BS-RoFormer inst ft** (aaatmy, fine-tune of viperx ep_317) | https://huggingface.co/aaatmy/roformer-instrumental-ft `bs_roformer_inst_ft_fp16.onnx`, 324 MB | inst 13.37 vs our 13.22 on the author's 16 songs; author calls it not significant | None usable: viperx published no licence, aaatmy says check upstream. **No** redistribution; run-time fetch still uses unlicensed weights | **Ready, same input, output and framing as ours** (drop-in) | **Risk:** another export of ep_317 gives a wrong mask on DirectML (-3 dB against CPU, AMD card, https://huggingface.co/clementoeee/bs-roformer-ep317-onnx). This file untested. About 1.8x slower (author: 35 s vs 19 s per 157 s song, CUDA) |
| B. BS-RoFormer viperx ep_317 (base) | https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/model_bs_roformer_ep_317_sdr_12.9755.ckpt, 639 MB | Multisong 10.87 (the 12.97 in the name is another set) | None from the trainer. https://huggingface.co/xycld/BS-RoFormer-ONNX says MIT, but it did not train them. No | ONNX in that repo, other input layout | Same DirectML report. Below our base on this table |
| C. becruily "deux" (Mel-RoFormer, vocals + instrumental) | https://huggingface.co/becruily/mel-band-roformer-deux `becruily_deux.ckpt`, 435 MB | Multisong vocals 11.37, inst 17.55 (model card) | **CC BY-NC 4.0.** Ship or fetch with credit only while the app stays free and non-commercial | No ONNX. Export needed: 60 bands, 2 stems, 573,300-sample chunk (13 s) | Untested. Speed unknown |
| D. anvuew BS-RoFormer (vocals) | https://huggingface.co/anvuew/BS-RoFormer `bs_roformer_ft1_anvuew_sdr_12.55.ckpt`, 204 MB | 12.55 in the file name; benchmark not stated, **not comparable** | **GPL-3.0** tag. Redistribution allowed under GPL terms; check what it means for a bundled or fetched weight | No ONNX. Export needed: STFT hop 512, 960,000-sample chunk | Untested; long chunk may need much memory |
| E. unwa instrumental models (Mel inst v1e+, BS Resurrection Inst) | https://huggingface.co/pcunwa/Mel-Band-Roformer-Inst (913 MB), https://huggingface.co/pcunwa/BS-Roformer-Resurrection (204 MB) | none found on the repos | No licence. No | Export needed | Untested |
| F. BS PolarFormer | https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/download/v1.0.20/model_bs_polarformer_float16.ckpt, 102 MB | Multisong 11.00 | Not stated (the repo's MIT is for code). Ask first | No ONNX; new attention type, export effort unknown | Untested. Same SDR as Kim, so little to gain |
| G. Aname Duality | https://huggingface.co/musetric/aname-mel-band-roformer-duality-onnx, 463 MB | none found | **Apache-2.0** (upstream https://huggingface.co/Aname-Tommy/Mel-Band-Roformer_Duality). Yes, with the licence text | ONNX ready, but masks out, 1100 frames, opset 23, made for WebGPU | Untested. Quality against ours unknown |
| H. Ensemble, average of ours and A (Best only) | A's file in addition to ours | No number for this pair. On the leaderboard, gains from averaging are small and not always positive (BS 12.33 alone, 12.43 with a second model) | As A | Easy with A (same I/O): run both, average the vocals | About 2.8x the time of ours; two models to load or swap |

Ruled out: SCNet large / XL / XL IHF (best Multisong vocals 9.68), MDX23C (10.17), HTDemucs ft (8.38; weights "only for scientific purposes", https://github.com/facebookresearch/demucs/issues/327). All are below our base. The top of the MVSEP leaderboard (BS 124 bands, SubRoformer, about 12.3, https://mvsep.com/quality_checker/multisong_leaderboard?sort=instrum) is private to MVSEP; no download found.

## Recommendation

- **High: keep what we ship.** No candidate with a clear licence and a ready ONNX is shown to beat it.
- **Best: listen to A first**, as a local test only (cheapest: same framing as ours). Also listen to the average of ours and A. Ship only if it is clearly better by ear **and** viperx and aaatmy permit redistribution.
- If A cannot be licensed, try **C (deux)**, accepting the non-commercial limit. It has the best published number among downloadable candidates here, but needs an export.

## Code changes to add a model

- `desktop/src-tauri/src/vocals.rs`: `MODEL_URL` / `MODEL_SHA256` / `MODEL_BYTES` / `MODEL_FILE` become per quality; download and `modelProgress` follow; restart the child when the model changes; give new output its own cache suffix (`wav()` keeps `<id>.wav` for High, and `ready_file` treats a higher level as good enough for a lower one, which is wrong across different models).
- `desktop/src-tauri/src/dsp.rs`: A needs no change. MDX models (Kim_Vocal_2, kuielab) need per-model n_fft 7680 / 6144, hop 1024, 261,120-sample chunk, [1, 4, F, T] layout, dim_f, compensate and edge trim (table in the first benchmark). C and D need their own STFT, chunk and mask handling.
- Device test: it only checks that a chunk returns. **Compare with the CPU result** for any new model, or a wrong DirectML mask passes. `ep.dml.disable_graph_fusion=1` fixed this for SCNet.
- Ensemble: two sessions (memory) or two passes (time).
- Model release asset with `--latest=false`; licence and credit in `desktop/src-tauri/licenses/`.
- Site (only if a level is added): `quality` value, strings in English and Thai; release the app first.

## Files (temporary, copy to keep)

- Samples: `C:\Users\khunb\AppData\Local\Temp\claude\s\608207692323\scratchpad\listen`. Per clip: `0_original`, `1_ours_high`, `2_ours_fast`, `3_kuielab_b`, `4_kim_vocal_2`, `5_inst_hq4`, `6_scnet` (.mp3). The `musdb7s` clips must not be shared. No samples of candidates A to H exist.
- Scripts and models: `...\scratchpad\fastmodel-scripts`, `...\scratchpad\models`.

## Next steps

1. Decide the Kim_Vocal_2 option (1, 2 or 3), then add it as the Fast level.
2. Download A (324 MB, local test only), run it on DirectML against CPU, render the same five clips plus one or two full songs, and let the user compare blind with ours.
3. If A wins: ask viperx and aaatmy for permission. If not possible, export and test C.
4. Separately: measure fetch + decode time, then separate while decoding.

## Not verified

- No candidate A to H was downloaded or run: sound, DirectML behaviour, GPU memory and speed here are all unknown.
- That A's DirectML fault applies to the aaatmy export, or to NVIDIA cards.
- Published SDR for E and G; the benchmark behind D's number.
- What GPL-3.0 (D) requires of this app; the repo has no LICENSE file at its root.
- Cider's model, size and method.
