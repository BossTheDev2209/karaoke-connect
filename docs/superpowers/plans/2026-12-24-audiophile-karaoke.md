# Audiophile karaoke: research and plan

Research only. No product code has changed.

**Goal:** the app adds no damage of its own, fills the speakers that are there, and only claims what a test can prove.

## Conclusion

The YouTube source is not the first problem. Our own playback chain is: it re-synthesises every song through a pitch filter and lets loud songs clip. Fix those first, then add home theater output. AI "enhancement" of the YouTube stream is not worth building.

## Measured on this PC (24 December 2026, bundled mpv, output to a file)

| Check | Result |
|---|---|
| Song through mpv with no filter | bit-identical to the decoded stream |
| Same 30 s with our filter at the original key (`rubberband=pitch-scale=1.0`) | error at a median of -31 dB relative to the music, worst -24 dB |
| Same with `engine=faster` | error at -130 dB |
| True peak of 4 YouTube songs | 3 of 4 above full scale, +1.4 to +1.8 dBTP |
| Peaks of 12 cached instrumentals | 12 of 12 above full scale, up to +2.8 dBFS |
| Loud 30 s converted to integer output | 5,663 of 2,880,000 samples stuck at full scale; 0 with `volume-gain=-3` |
| Loudness of the 4 songs | -8.0 to -13.0 LUFS, a 5 dB spread |
| Bandwidth of the 4 songs | content up to 20 kHz in all of them |
| Formats offered for one test video, signed out | best are Opus 129k (251) and AAC 130k (140) |

These numbers show that the signal changes. They do not show that people hear it: no listening test was done. Playback through the DAC was not measured either.

## Causes in the code

- `desktop/src-tauri/src/mpv.rs:48` and `/play` always insert rubberband, also with bit-perfect on. mpv's filter has no bypass at 1.0. Mornye adds its pitch filter only when the shift is not 0.
- Nothing in the chain measures loudness or leaves headroom. `dsp.rs` writes the instrumental as float without a peak check, which is fine for the file but clips at the DAC.
- Volume below 100 is software gain in mpv, so "bit-perfect" is only true at 100.

## Mornye

An open-source music player and downloader (LGPL-3.0, formerly SpotiFLAC). On Windows it plays through libmpv with WASAPI exclusive, the same as we do. Its direct USB driver and native DSD are mobile only.

- Embedding it: no gain in sound, plus LGPL duties.
- Its local API controls Mornye only. It gives no audio and cannot load a track.
- Its download extensions fetch from Tidal, Qobuz and Deezer. This very likely breaks those services' terms. We should not build on them.
- Decided on 24 December 2026: no local-file playback (dropped by the owner), and no downloads from Tidal, Qobuz or Deezer through free sources (copies paid music without a licence).

## Faking the quality

- Apollo, AudioSR, FlashSR and A2SB repair low-bitrate MP3 or audio with the top cut off. None reports a result on Opus at 130-160k, which already reaches 20 kHz. A2SB is non-commercial, and FlashSR's weights are reported to be.
- A 2026 preprint (Deezer, not peer reviewed) found Opus 160k equivalent to CD even for its most critical listeners. They could detect 128k on the hardest excerpts. So the source has a small gap to close, not a large one.
- Exciters, stereo wideners and upsampling: no blind-test support found. Louder sounds better in comparisons, so every comparison must be level matched.
- Never label the result Hi-Res, lossless or restored.

## Plan

| Step | Change | Passes when |
|---|---|---|
| 1. Do no harm | no filter at 0 semitones; `pitch=quality` when the key is shifted | null test bit-identical at the original key |
| 2. Headroom and level | measure loudness and peak on the PCM already decoded for vocal removal, then one fixed gain per song (attenuate only), the same for the original and the instrumental; -3 dB when unmeasured | no sample above -1 dBTP on 20 songs; songs within 1 LU where measured |
| 3. Honest signal path | show source, codec, output rate and active processing; say "bit-perfect" only when nothing alters samples | label matches mpv's reported state in every mode |
| 4. Home theater | speaker setting: Stereo, Fill all speakers, Surround; Dolby Digital output for TVs that take only stereo PCM (see below) | every speaker plays on the real system; fronts bit-identical in Fill before any gain; no clipping |
| 5. Better instrumental | keep the original 48 kHz decode and subtract a resampled vocal; test a third ensemble model (+0.15 dB measured earlier) | at least +0.1 dB SDR for the model; 15 of 20 blind preference for the 48 kHz change |
| 6. Headphone EQ | opt-in parametric EQ per headphone, with pre-gain | off by default, no clipping |

Steps 1 to 4 change the desktop app, so they need an app release. Steps 3 and 4 also need a site change that tolerates older apps.

Conflict to settle in step 2: a gain means the output is no longer bit-perfect. Proposal: level matching is on by default, and the bit-perfect switch turns it off, with a clipping warning in the signal path.

## Home theater: why only two speakers played

YouTube songs are stereo and the app never spreads them. Sent to a 5.1 output, mpv puts the song in front left and right and leaves the centre, subwoofer and rear channels silent (measured). With bit-perfect on, Windows' own speaker effects are bypassed too. The receiver then decides: in Stereo or Direct mode it uses the front pair, and possibly no subwoofer.

Photos of the room (24 December 2026) replace the earlier guess that a TV blocked surround. The laptop's yellow HDMI cable goes into an HDMI input of a black AV processor, which feeds separate power amplifiers. The processor looks like an Anthem AVM 60 (triangle logo and rear layout; model name not readable). So the laptop can probably send 7.1 PCM directly and Dolby Digital is only a fallback there. The likely causes are stereo coming in, Windows set to stereo, and no listening mode on the processor. The AVM 60 manual lists AnthemLogic-Music, Dolby Surround and All Channels for stereo sources. All Channels does the same job as our Fill mode, so use one or the other, never both.

Tried in the bundled mpv on 30 s of music (levels in dB, output to a file):

| Mode | Front | Centre | Sub | Rear | Fronts unchanged |
|---|---|---|---|---|---|
| Today | -18 | silent | silent | silent | yes |
| Fill: copy the fronts to the rears at 0.7 | -18 | silent | silent | -21 | yes |
| Matrix: only the left/right difference to the rears | -18 | silent | silent | -28 | yes |
| FFmpeg `surround` filter | -22 | -22 | -24 | -30 | no |

- All took about 2 s or less for 30 s of audio.
- Encoding 5.1 to Dolby Digital (`lavcac3enc`, 640 kbit/s) starts correctly in the bundled mpv. It is lossy, so use it only when the device refuses 5.1 PCM. Not tested on a real device.
- mpv's default forces stereo when the device states no preferred layout, so the app must request 5.1 explicitly and fall back to stereo when refused.
- Bass: Fill leaves the subwoofer to the receiver's bass management. Add our own low-passed subwoofer feed only if the real system needs it.
- Rumsey (AES, 1998-99): two-to-five-channel processing slightly improved spaciousness but generally reduced front image quality, and experts tended to prefer the original. So Stereo stays the default and the modes are a choice.
- An idea only we can do: with vocal removal on, send the quiet guide vocal to the centre and the band to all speakers. Prototype after the basic modes.

## Rejected

- Tidal, Spotify and Apple Music SDKs: their terms bar syncing with other media or modifying the sound. Qobuz access is for partners only.
- YouTube Premium 256k: small gain, needs routine use of account cookies, which the app avoids on purpose. Availability not tested.
- In-app microphone effects: large work, and exclusive mode takes over the output device. A mixer or interface with direct monitoring gives lower latency today.

## Risk that exists today

YouTube's API Developer Policies (III.I) bar separating, isolating or modifying the audio or video components. The app uses the Data API for search and removes vocals. None of the steps above changes that.

## Not verified

- Whether listeners hear the filter error or the clipping.
- Exclusive output on the BGVP T01s, including whether it accepts 44.1 kHz.
- Whether official-audio uploads sound better than music videos.
- Any surround mode on real speakers.
- The fifth song (YOASOBI) produced no measurement.

## Main sources

- mpv filter: https://github.com/mpv-player/mpv/blob/master/audio/filter/af_rubberband.c
- Deezer Opus preprint: https://arxiv.org/pdf/2610.20246
- Apollo: https://arxiv.org/html/2409.08514v2, A2SB: https://arxiv.org/html/2501.11311v2, FlashSR: https://arxiv.org/html/2501.10807v1
- Separation scores: https://mvsep.com/algorithms
- Mornye: https://github.com/mornyeapp/Mornye
- mpv channel options: https://github.com/mpv-player/mpv/blob/master/DOCS/man/options.rst
- Rumsey: https://aes2.org/publications/elibrary-page/?id=12099
- YouTube policy: https://developers.google.com/youtube/terms/developer-policies

## Build 1: clean chain, speakers, Dolby Digital, speaker test

Two tracks on `feat/home-theater-sound`. App owns `desktop/**`. Site owns `src/**`. Nobody edits the other's files.

### Contract (bridge)

- `/health` adds `"speakers": ["stereo","fill","surround"]`, `"dolby": true`, `"speakerTest": true`. Missing on older apps: the site hides the section.
- `/play` accepts optional `"speakers": "stereo"|"fill"|"surround"` (default `stereo`) and `"dolby": bool` (default false). Other values are an error. The site sends them only when `/health` offers them. Dolby always opens the device in exclusive mode, whatever `exclusive` says. If a Dolby song fails, the site's existing retry in normal sound omits `dolby`.
- `/speakertest` (new path), body `{ "speakers", "dolby", "exclusive" }`, same meaning as in `/play`: answers `{ "ok": true }` at once, then plays a short sound from one speaker after another, about 1.5 s each. A song that was loaded comes back at its position and pause state. A `/play` or `/stop` during the test ends it.
- `/status` adds `"outputChannels": number|null` (what the device really got; 6 for Dolby) and `"speakerTest": null | { "speaker": "FL"|"FR"|"FC"|"LFE"|"SL"|"SR"|"BL"|"BR", "index": 0-based, "total": n }`. During a test the song fields look like a song still loading (`idle: false`, `timePos: null`, `ended: false`).

### Sound rules (app)

- No filter at all for original recording + stereo + key 0 + no Dolby. This is the only untouched path.
- `volume-gain` is -3 dB whenever our chain changes samples: instrumental, key change, fill, surround, Dolby, or exclusive off. It is 0 on the untouched path.
- Key changed: rubberband with `pitch=quality`, before any upmix.
- Fill: fronts copied unchanged to front, 0.7 to sides and backs, centre `0.35*(L+R)`, subwoofer `0.25*(L+R)` low-passed at 100 Hz.
- Surround: FFmpeg `surround` filter.
- 7.1 is asked for first, then 5.1. If the device takes only stereo, the upmix must be removed, not folded back into two speakers.
- Dolby Digital: 5.1 at 48 kHz, 640 kbit/s. Volume and mute must still work, so they go before the encoder.

### Site

- Settings: a Speakers section on the player device in the app: mode, Dolby Digital switch, speaker test with the speaker named as it plays, and a plain line saying how many channels the device got when the user asked for more. Saved on the device. A change applies to the current song at its position.
- Landing page lists the new sound features; privacy text names the new saved settings.
