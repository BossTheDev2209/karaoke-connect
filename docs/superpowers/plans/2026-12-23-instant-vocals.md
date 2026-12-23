# Instant vocal removal: scout and refine (2026-12-23)

Built on `feat/update-prompt`, not released. Follows `2026-12-23-vocal-models-handoff.md`.

## Idea

Two models per song. The **scout** (Kim_Vocal_2, 67 MB) clears the seconds around the playhead at once. The **main model** (our Mel-RoFormer) then replaces them ahead of the playhead, mixed 65/35 with the scout's result. The two make different mistakes, so the mix beats either one. Fast is the scout alone.

## Measured

RTX 4070 Ti, release build, song already decoded, 213 s song.

| | Before | Now |
|---|---|---|
| Engine ready after the app starts (known card) | 7.8 s | 2.0 s |
| High: open to playable, warm | 1.3 s | 0.5 to 0.7 s |
| Best: open to playable, warm | 2.9 s | 0.5 s |
| Site notices | up to 1 s later | up to 0.2 s later |
| Whole song finished, Fast | not timed (about 21 s from 5.8 s per min) | 6 s |
| Whole song finished, High | not timed (about 38 s from 10.8 s per min) | 38 s |
| GPU memory, High and Best | 4.3 GB | 6.0 GB |
| GPU memory, Fast | 4.2 GB | 1.9 GB |

Quality: instrumental SDR on the 50 MUSDB18-7 excerpts (7 s). The difference is the paired mean against the old Best, with a 95 % bootstrap interval.

| | Median | Against old Best | Better on |
|---|---|---|---|
| old Fast | 14.88 | -0.27 [-0.45, -0.09] | 15/50 |
| old High | 14.91 | -0.08 [-0.15, -0.03] | 24/50 |
| old Best | 15.05 | | |
| new Fast (scout) | 14.88 | -0.45 [-0.85, -0.10] | 18/50 |
| **new High** | **15.44** | **+0.24 [+0.11, +0.36]** | 41/50 |
| new Best | 15.44 | +0.27 [+0.16, +0.39] | 44/50 |

With the weight picked on one half of the excerpts and scored on the other, the gain is +0.22 dB. The Rust scout matches the Python reference at -132 dB, the finished High file at -65 dB.

## The rest of a cold start is YouTube

One cold song: lookup 5.9 s (yt-dlp spends 1.7 s of it unpacking itself), 2 s until YouTube opens the address, whole song decoded 1.2 s. The model is no longer the wait. Next candidates, not done:

- yt-dlp as an unpacked folder saves about 1.5 s per lookup, but `yt-dlp -U` may not update that variant (not checked).
- Start the scout while the song is still decoding: the first 8 s are there after 0.35 s, so about 0.8 s.

## Models looked at

| Model | Licence | Result |
|---|---|---|
| Kim_Vocal_2 | author's comment, any use; redistribution not named | chosen; fetched from UVR's release, byte-identical to the benchmarked file |
| kuielab_b, 30 MB | CC BY 4.0 | the clean replacement: 65/35 with High gives +0.15 [+0.04, +0.27]; only 0.3 GB more memory than the main model alone; alone 0.4 dB below Kim |
| BS-RoFormer inst ft (candidate A) | unclear | +0.31 dB mean over old High, 1.6x slower per chunk. Mixed with High +0.52. Not usable without permission |
| musetric duality (teacher), 456 MB | Apache-2.0 | about equal to ours (median 15.04), 8.9 GB of memory |
| musetric duality student, 213 MB | Apache-2.0 | 3x faster than ours, 0.9 dB below old High. Interesting for weak cards |
| HiDolen Mini-BS-RoFormer V2.5, 97 MB | CC BY-NC 4.0 | does not load on DirectML as published; trained on the MUSDB test set, so not measurable here |

Both musetric models need their opset 23 operators rewritten, and are **wrong on DirectML with graph fusion** (3 dB against the processor, 57 dB with fusion off; measured on the student).

Cider: its 4.1.0 notes say only "turn down the vocals" and that it downloads what it needs. No model, size or method is published; a direct comparison was not possible.

## How it behaves

- The scout finishes three segments (12 s) from the playhead, then the main model takes the chunks after the segment being played. Chunks that overlap that segment come last, so it is not swapped under the player while there is other work.
- On a card that worked last time the app says ready when the scout is loaded; the main model loads meanwhile. After a crash that shortcut is off.
- Cards below 7.5 GB: the main model alone for High and Best (as before), the scout alone for Fast.
- If the scout cannot be downloaded, everything works as before.
- `vocals.log` names the set: `Main`, `Scout`, `Both`, `Early`.

## Not verified

- AMD, Intel and small cards; only the 4070 Ti was used. The processor path was not timed.
- How it sounds: the numbers are from 7 s excerpts. A blind set was rendered for the user.
- The room itself, with real audio output, in the installed app.
