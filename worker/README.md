# UVR Instrumental Worker

Self-hosted Phase 1 worker for `public.karaoke_tracks`.

It polls Supabase for one `pending` YouTube `video_id`, downloads audio with `yt-dlp`, runs `audio-separator`, uploads the instrumental to Supabase Storage, and marks the row `ready`.

## Security

- `SUPABASE_SERVICE_ROLE_KEY` is secret server-side config only.
- Never put the service-role key in Vite, React, `.env`, or any browser-shipped file.
- The `instrumentals` bucket is public-read for MVP. Anyone with an object path can fetch that file. Later phases can switch to private buckets and signed URLs.

## Requirements

- Python 3.11+
- `ffmpeg` on `PATH`
- CPU works; NVIDIA CUDA GPU is optional but roughly 10-30x faster for separation.
- First `audio-separator` run downloads model weights, often hundreds of MB.

## Setup

```sh
cd worker
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
```

Edit `.env` with:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- optional `INSTRUMENTALS_BUCKET`, `SEPARATOR_MODEL`, `POLL_INTERVAL_SECONDS`, `PROCESSING_TIMEOUT_SECONDS`, `WORK_DIR`

Rows left `processing` longer than `PROCESSING_TIMEOUT_SECONDS` are treated as stale and can be reclaimed by the worker.
Leave `WORK_DIR` blank to use the OS temp directory.

Apply `supabase/migrations/20260607030000_karaoke_tracks.sql` to the Supabase project before running the worker.

## Run

```sh
cd worker
python separate_worker.py
```

## Manual end-to-end test

Insert one pending row:

```sql
insert into public.karaoke_tracks (video_id, status)
values ('dQw4w9WgXcQ', 'pending')
on conflict (video_id) do update
set status = 'pending', error = null, instrumental_path = null;
```

Run the worker. Expected result:

- `public.karaoke_tracks.status` becomes `processing`, then `ready`.
- `public.karaoke_tracks.instrumental_path` becomes something like `dQw4w9WgXcQ.mp3`.
- Supabase Storage bucket `instrumentals` contains that object.

If YouTube blocks the video, `ffmpeg` is missing, model download fails, or separation errors, the row becomes `failed` with a short `error`.

## Tests

```sh
python -m pytest worker/
```

## Deferred

- ToS/copyright review for downloading and storing derivative audio.
- Abuse controls/rate limits before any public enqueue path exists.
- Worker heartbeat / online detection.
- Cloud GPU fallback.
- Preprocess-ahead queue integration.
- Frontend Karaoke HD mode and dual-stream player.
