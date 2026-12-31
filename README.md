# KodHard Karaoke

Sing karaoke together in real-time rooms. One person creates a room and gets a 4-character code; everyone who joins shares the same song queue, the same YouTube playback position, and live timed lyrics (with romanization for Japanese/Korean/Chinese). Open **Sing together** to adjust timing or start a private voice duet.

### Singing with a friend

- **Discord** — Pick **Singer** on the lead device. Pick **Listener** on the other device and move the backing track later until it matches the incoming voice. The adjustment changes only that device’s music and lyrics. The timing readout estimates player position, excluding Discord and hardware latency.
- **Duet audio** — Both singers wear headphones and deafen Discord. In the same room, one selects **Start duet** and privately shares the two-minute code. The other pastes it and selects **Join duet**. Closing the panel keeps the microphone live. Use **Mute mic** or **Leave duet** to stop sharing.
- The direct WebRTC path uses 48 kHz mono PCM at about 1 Mbps each way with an Opus fallback. Network distance, jitter and hardware still add delay. Direct connections may expose your IP address to your partner. Networks blocking peer connections may need a TURN server. Operators can set `VITE_DUET_ICE_URL` to an HTTPS endpoint returning `{ "iceServers": [...] }` with temporary credentials.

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
