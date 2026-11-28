# UVR Instrumental Engine — Spec STUB (exploratory)

**Date:** 2026-06-06
**Status:** STUB — captured idea + architecture + open decisions. NOT yet brainstormed to a full design, NOT scheduled. Needs its own brainstorm before implementation.
**Relation to backlog:** Standalone subsystem. Larger than batches 1–4 combined. Build the small batches (#4, #5/#6/#7, #3) first.

## Goal

Real karaoke **instrumentals from any YouTube song** (incl. the Thai catalog, where official karaoke tracks don't exist), by separating vocals server-side with UVR. As a bonus this un-parks **#8 EQ** (instrumental becomes a same-origin file the browser can tap with Web Audio).

## Mode toggle (decided)

Room-level selector (broadcast to all — one room, one mode, or playback desyncs):

| Mode | Source | Audio | Needs GPU worker? | Availability |
|---|---|---|---|---|
| **Standard (YouTube)** | YouTube iframe (current method) | original (with vocals) | no | always |
| **Karaoke HD (UVR)** | yt-dlp + UVR separation | **instrumental (+ EQ)** | yes | only when a worker is online; else auto-fall-back to Standard |

- Same YouTube search for both (not switching catalogs, switching delivery).
- **Spotify: dropped.** DRM means no waveform extraction → can't run UVR, can't EQ, no instrumental, Premium-only, no video. Not the instrumental path.
- Karaoke HD greys out / silently falls back to Standard when no worker is online. "PC on → instrumental; PC off → old YouTube method."

## Architecture

```
queue song (videoId), mode = Karaoke HD
   └─► JOB QUEUE ─► WORKER (Python; GPU ideal)
                      yt-dlp            → download source audio
                      audio-separator   → strip vocals → instrumental
                      upload            → object storage (Supabase Storage / S3 / R2)
                      mark { videoId, status: ready, url }
   frontend ◄── realtime/poll ── plays instrumental from signed URL
                YT video MUTED (visuals + timing clock); instrumental <audio> follows video.currentTime
```

- **Worker is NOT a Supabase edge function.** UVR / `audio-separator` = Python + PyTorch + large model weights → real host required.
- **Hybrid compute (decided direction):**
  - **Your PC** runs a worker agent that polls the queue when it's on + online (free compute).
  - **Serverless cloud GPU** (Replicate / Modal / RunPod / Vast.ai) as fallback when the PC is off — OR simply fall back to Standard mode if no cloud is wired.
  - A fully **off** PC cannot compute (no WoL-on-shutdown magic); cloud or fallback covers that.
- **Cache by videoId.** Separate each song once, reuse forever → most plays trigger zero compute. This is what makes cost viable.
- **Preprocess ahead.** Mirror the lyrics-preload pattern (~5 songs ahead): start the job at queue time so it's `ready` by play time. First-ever play of a fresh song shows "preparing karaoke…".
- **Dual-stream sync.** Muted YT video = visuals + clock; separate instrumental `<audio>` driven off `video.currentTime`. Same-source = frame-aligned. Handle buffering/seek/drift.
- **EQ.** Instrumental is same-origin → `createMediaElementSource` works → Web Audio BiquadFilter EQ (the parked #8) becomes real, in Karaoke HD mode only.
- **Fallback on failure.** Separation fails / video blocked / worker down → play original YouTube audio (current behavior). Never stall the party.

## Open decisions (resolve in the real brainstorm)

1. **Compute host & cost model** — PC-only worker vs PC + cloud fallback vs cloud-only. Per-song one-time cost (cached) vs idle GPU.
2. **ToS / copyright** — downloading YouTube audio AND storing derivative instrumentals on your server. Heavier exposure than plain yt-dlp. Risk appetite?
3. **Abuse / no-auth** — app has no auth; anyone could trigger expensive GPU jobs. Need rate-limiting / a gate / per-room quota.
4. **Storage** — where (Supabase Storage / S3 / R2), retention/eviction policy, signed-URL expiry.
5. **Job queue + status** — what backs it (Supabase table + realtime? a real queue?), status states, retries.
6. **Player rewrite** — dual-stream player (muted video + audio element): seek, buffering, drift correction, interaction with the existing clock/`useYouTubePlayer`.
7. **Separation model/quality** — which model (Demucs v4 / MDX), speed-vs-quality, acceptable artifacts.
8. **Worker-online detection** — how the room knows a worker is up to enable Karaoke HD (heartbeat in a table? presence?).

## Out of scope / dependencies

- Ship batches 1 (done), 2 (#4), 3 (#5/#6/#7), 4 (#3) first — small, no infra.
- This stub must graduate to a full brainstorm → design → plan before any code.
