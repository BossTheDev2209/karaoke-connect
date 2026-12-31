# KodHard Karaoke

Sing karaoke together in real-time rooms. One person creates a room and gets a 4-character code; everyone who joins shares the same song queue, the same YouTube playback position, and live timed lyrics (with romanization for Japanese/Korean/Chinese). Voice chat happens wherever you like (e.g. Discord) — this app keeps the **music** in sync.

The room creator stays the reference for Discord timing and remote controls. The playback clock can move to a better-connected player. Players measure relay latency and jitter every three seconds, count missed acknowledgements and discard the worst sample. After five samples, a player publishes a score. Further changes require three consistent readings and at least 30 seconds since that player’s last score. Remote controls never lead playback.

When you join as a player, your music and lyrics run ahead of the room creator so your voice has time to travel through Discord. After three samples, the app estimates a lead from half the median room round trip plus an 80 ms processing allowance, capped at 350 ms. Until then it uses 150 ms. The room and Discord may use different routes. Adjust **Settings → Discord guest lead** by ear on the guest device. The adjustment is saved relative to the estimate. Choose **Auto** to clear it or zero to turn it off. This estimate helps the host hear the guest on beat. It cannot compensate in both directions at once. Guest lyrics get an extra 150 ms of visual preparation time. Adjust **Lyric head start** from 0 to 400 ms without changing the music or shared lyric timing. No call or microphone access is needed in KodHard.

## Tech stack

- **Vite** + **React 18** + **TypeScript**
- **Tailwind CSS** + **shadcn/ui** (Radix primitives)
- **React Router** for routing, **TanStack Query** for data
- **Supabase** — Realtime channels for room state + two Deno edge functions (`youtube-search`, `fetch-lyrics`)
- **YouTube IFrame API** for playback

## Getting started

Requires [Bun](https://bun.sh) (an `npm install` also works).

```sh
bun install
bun run dev      # http://localhost:8080
```

Create a `.env` in the project root:

```sh
VITE_SUPABASE_URL=...
VITE_SUPABASE_PUBLISHABLE_KEY=...
VITE_SUPABASE_PROJECT_ID=...
```

## Scripts

| Command | Description |
| --- | --- |
| `bun run dev` | Start the Vite dev server on port 8080 |
| `bun run build` | Production build to `dist/` |
| `bun run build:dev` | Build in development mode |
| `bun run lint` | Run ESLint |
| `bun run preview` | Serve the built `dist/` |

## Edge functions

Deno functions live in `supabase/functions/` and deploy via the Supabase CLI:

```sh
supabase functions deploy youtube-search
supabase functions deploy fetch-lyrics
```

They read secrets from the Supabase environment (not `.env`):

- `YOUTUBE_API_KEY` — required for song search.
- Lyrics come from [LRCLIB](https://lrclib.net) (free, no key), which provides synced (timestamped) lyrics.

## How it works

- **Rooms** are ephemeral: shared state (presence, queue, playback) lives in a Supabase Realtime channel named `room:${code}`. There is no login.
- **Lyrics** are fetched per song, parsed from LRC timestamps, and the active line is found by binary search over the current playback time. Lyrics for upcoming queue songs are preloaded.
- **Romanization** of CJK lyrics is done in the browser (Kuroshiro/Wanakana for Japanese, pinyin-pro for Chinese, a Hangul decomposer for Korean), all lazy-loaded.

See [CLAUDE.md](CLAUDE.md) for a deeper architecture tour.
