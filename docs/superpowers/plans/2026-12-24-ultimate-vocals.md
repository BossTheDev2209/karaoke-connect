# Ultimate vocal level: first measurement (2026-12-24)

Question: is a second large model worth a level above Best on a 12 GB card? Measured with the BS-RoFormer inst ft (candidate A), as a local test only, since it has no usable licence. Nothing is built.

RTX 4070 Ti, Python harness, 50 MUSDB18-7 excerpts, paired instrumental SDR against today's Best. Mix weights chosen on one half and scored on the other.

| Bar | Result |
|---|---|
| +0.3 dB over Best, 95 % interval above 0 | Missed: +0.27 [+0.08, +0.44], better on 41 of 50, worst -1.9 |
| Under 10 GB of GPU memory | Borderline: 9.7 GiB for the three models, 10.4 of 12 GiB in use with the desktop |
| Faster than real time | Passed, barely: 51 s per minute of song (Best: about 21 s) |
| DirectML matches the processor | Passed on two chunks, graph fusion on or off |

So this pair is not worth shipping. Running the models one after the other, or a lower overlap, would save memory or time, not add quality: BS at High overlap gave +0.20.

Next candidate: becruily `mel-band-roformer-deux` (435 MB, CC BY-NC 4.0, credit required, app must stay non-commercial). Published 17.55 instrumental on Multisong; no number here. Needs the owner's yes to the licence, then an ONNX export.

Not verified: sound (no listening test, no full or Thai songs), whether the model was trained on these test songs, the Rust app, memory while a video plays, any other card.

## Built: Mel deux as "Ultimate" (same day)

Recipe, measured on 50 excerpts by two scorers: +0.69 dB over Best, better on 46 of 50.

- Model: `mel-deux-vocals-dml-v1.onnx`, becruily's mel-band-roformer-deux, our export: vocals stem only, 801 frames, FP16, the same input and output as the main model (`[1,2050,801,2]`). 264,489,812 bytes, SHA-256 pinned in `vocals.rs`. Release `vocal-model-deux-v1`, created with `--latest=false`.
- It replaces the main model for this level. The scout still makes the song playable first. Mix 80 % deux, 20 % scout. Overlap like High.
- DirectML graph fusion is off for it on every card: with fusion on, the mask is wrong and no error is raised.
- Offered on a card with 8 GB or more (the same 7.5 GB limit as two models), never on the processor. Anything that goes wrong with it (download, load, memory, crash) makes the song again at Best, in Best's file, and the site says so.
- CC BY-NC 4.0: non-commercial only, credit in the option hint and in `licenses/vocal-model-SOURCE.txt`.
