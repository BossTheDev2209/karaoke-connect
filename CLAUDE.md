# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

Package manager is **Bun** (`bun.lockb` present), but npm also works.

```sh
bun install          # install deps
bun run dev          # Vite dev server on http://localhost:8080 (host "::")
bun run build        # production build to dist/
bun run build:dev    # build in development mode
bun run lint         # eslint over the repo
bun run preview      # serve the built dist/
```

Tests run with **Vitest** (`bun run test`, `bun run test:watch`; files are `src/**/*.test.ts`, and they also import the pure edge-function helpers `lyricMatch.ts` / `providers.ts`). There is **no typecheck script**. `tsconfig` is intentionally loose (`strictNullChecks: false`, `noImplicitAny: false`, `noUnusedLocals: false`) — do not assume strict-mode guarantees.

Supabase edge functions live in `supabase/functions/` and run on Deno (not bundled by Vite). They are deployed via the Supabase CLI (`supabase functions deploy <name>`), not built locally.

## Environment

Frontend reads `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PROJECT_ID` from `.env`. Edge functions read secrets from the Deno env (set via Supabase, not `.env`): `YOUTUBE_API_KEY` (required for search), `PAXSENIX_API_KEY` (optional; without it the Apple Music lyrics provider is skipped) and `LYRICS_PROVIDER_TIMEOUT_MS` (optional, per-provider timeout, default 12000).

## Architecture

A real-time collaborative karaoke web app. Vite + React 18 + TypeScript, shadcn/ui (Radix) components, Tailwind, React Router. Supabase provides realtime channels, one room snapshot table and three edge functions. **There is no auth** — the Discord "sign in" on the landing page is mocked.

### Rooms live in a realtime channel, with a snapshot

This is the most important thing to understand before changing playback or queue logic:

- Live shared state (who's present, the song queue, playback position) is in a Supabase Realtime channel named `room:${code}` — see [useRoom.ts](src/hooks/useRoom.ts). The `room_state` table ([0001_room_state.sql](supabase/migrations/0001_room_state.sql)) keeps the last queue and playback per code: the elected clock saves them (1.5 s debounce) and a joining client loads them. Anyone who knows the code can read or write the row.
- **Presence** (`channel.track(user)`) tracks the user list. **Broadcast** events (`event: 'room_event'`) carry `playback_update` and `queue_update` payloads. The `RealtimePayload` union in [karaoke.ts](src/types/karaoke.ts) lists more event types (vote-kick, mode-vote, team-update) that the type system anticipates but `useRoom` does not yet handle.
- There is **no host / no server authority**. Any client can call `updatePlayback` / `updateQueue`; it's last-writer-wins. The channel uses `broadcast: { self: false }`: every change is applied locally first, because a late echo of an older change made the room flip between two songs. Send a queue change and its playback change in one `updateQueue(queue, patch)`; pure queue operations live in [queuePlayback.ts](src/lib/queuePlayback.ts), and `songAt` keeps the playing song across reorders. The player shares its screen state (`stage`: cinema, lyrics, volume) through presence for the remotes. One client is elected clock and re-broadcasts playback every 5 s. Because of the snapshot, queue and playback survive a page reload and the last participant leaving.
- The local user is stored in `sessionStorage` under `karaoke_user` (set in [Index.tsx](src/pages/Index.tsx), read in [Room.tsx](src/pages/Room.tsx)). No persistence beyond the tab.
- Room codes are 4-char, generated client-side from a confusable-free alphabet — [roomCode.ts](src/lib/roomCode.ts).

### Playback: YouTube IFrame + manual broadcast sync

[Room.tsx](src/pages/Room.tsx) is the single orchestrator page. It drives a hidden YouTube IFrame player via [useYouTubePlayer.ts](src/hooks/useYouTubePlayer.ts), which loads the IFrame API once, reuses one player instance across songs (`loadVideoById`, never recreated per song), polls `currentTime` every 100ms, and exposes caption controls. The `currentSong` is `queue[playbackState.currentSongIndex]`.

When the local user plays/pauses/seeks/skips, Room calls the player method **and** broadcasts the new `PlaybackState` so peers update. Incoming broadcasts set state but the player follows React state, so cross-client sync is best-effort, not frame-accurate. `handleVideoEnded` auto-advances the queue.

### Lyrics pipeline (two-layer: preload + active)

- [useLyricsPreload.ts](src/hooks/useLyricsPreload.ts) eagerly fetches lyrics for the current song, the next song, then up to ~5 ahead, keyed by `song.id`, with a `pending|loading|loaded|error|not_found` status map. The shared `loadLyrics` checks the localStorage cache first ([lyricsCache.ts](src/lib/lyricsCache.ts), keys `kc:lyrics:v1:<videoId>`, 30-day TTL, 1-day TTL for not-found and for line-only results got while a provider was down, 200-entry LRU). The "search again" popover ([LyricsSearchPopover.tsx](src/components/LyricsSearchPopover.tsx)) searches LRCLIB straight from the browser ([lrclib.ts](src/lib/lrclib.ts)) or takes a pasted track link and calls `applyLyrics`; its provider buttons call `refetch(song, { provider })`, which bypasses the cache. A per-song ticket drops stale responses.
- [useLyrics.ts](src/hooks/useLyrics.ts) consumes that preloaded data for the current song and never fetches itself (a missing entry counts as loading). It parses LRC synced timestamps (`[mm:ss.xx]`) vs. plain text, and finds the active line via **binary search** over `currentTime`, adjusted by a user `offset`. A line's `end` comes from its last word tag or a blank timed line (the edge function writes both where singing stops); [lyricBreak.ts](src/lib/lyricBreak.ts) turns gaps of 4 s or more into breaks (three filling dots) and guesses an end only when the source gives none. Plain (unsynced) lyrics get `time: 0` and won't highlight. The line on screen (`currentLineIndex`) changes 0.35 s before it is sung (`leadIndex`), so singers can read ahead; `sungLineIndex` is the true position. Singers ([lyricVoices.ts](src/lib/lyricVoices.ts)): `fetch-lyrics` writes `[v:2]` or `[v:all]` on a line of its own (only LyricsPlus's Apple lyrics name singers, so `preferApple` asks again with `source=apple` when another source answered), and names written in the text ("Anna: ...") are read in the browser. Backing vocals are whatever stands in brackets. Colours are the `data-voice` rules in `index.css`. Timing (`Song.lyricOffset`, shared through the queue and remembered per video in [lyricTiming.ts](src/lib/lyricTiming.ts)) is set by tapping the sung line; karaoke intros have no fixed length, so nothing guesses it.
- `loadLyrics` calls the **`fetch-lyrics`** edge function ([supabase/functions/fetch-lyrics/index.ts](supabase/functions/fetch-lyrics/index.ts)): it sanitizes the YouTube title/channel (`sanitizeYouTubeMeta` in `lyricMatch.ts`), then starts all providers in parallel, each with its own timeout, and takes the first synced hit in priority order: LyricsPlus, Paxsenix (Apple Music, needs `PAXSENIX_API_KEY`), lrcmux (no key; returns the matched title, so wrong songs are rejected), LRCLIB; plain lyrics are used only if none is synced. The response includes `source` and per-provider `attempts`. LRCLIB must not be sent `Lrclib-App-Id` (401), and it answers 429 to bursts, so lookups run in batches (`runInBatches`, `fetchRetrying429`) and stop early. Titles are also cut into word groups (`titleChunks`); those results count only when `namedInTitle` finds their names in the video. Matching is algorithmic only; there is no per-artist table and no Genius.
- Song search (YouTube Data API, one daily quota for everybody; [searchLimit.ts](src/lib/searchLimit.ts) tells people when it is used up, and signing in does not help there) hits the **`youtube-search`** edge function ([supabase/functions/youtube-search/index.ts](supabase/functions/youtube-search/index.ts)). Its MV mode asks the public web search instead ([mvRank.ts](supabase/functions/youtube-search/mvRank.ts), shared `innertube.ts`) and costs one quota unit.

### Playlist import

The **`playlist-import`** edge function ([index.ts](supabase/functions/playlist-import/index.ts)) has two calls. POST `{url}` reads a Spotify, Apple Music or YouTube playlist: YouTube replies with playable songs (first 100 entries), the other two with track names. POST `{tracks, karaoke}` matches up to 10 tracks to videos. Expected problems answer 200 with `{error}`; only a malformed body is 400. A pasted playlist becomes a block in the Playlists tab ([playlistStore.ts](src/lib/playlistStore.ts), localStorage): Spotify and Apple songs are kept as names and looked up only when somebody adds them ([playlistImport.ts](src/lib/playlistImport.ts): one request at a time, results remembered per karaoke/original, "Add all" paced). Keep lookups few: after about 100 in a few seconds YouTube stopped answering the server for minutes. Then up to 3 tracks fall back to the Data API, and `unanswered` in the reply lists songs worth asking for again. Matching uses YouTube's own web search endpoint ([innertube.ts](supabase/functions/playlist-import/innertube.ts)) because the Data API's `search.list` costs 100 quota units; its hard-coded client versions may need a bump. The function never fetches the pasted text: it parses an id out ([link.ts](supabase/functions/playlist-import/link.ts)) and builds the address itself. Keep it that way.

### Client-side CJK romanization

[romanization.ts](src/lib/romanization.ts) romanizes lyric lines in the browser. Japanese uses Kuroshiro (lazy-loaded, with a Kuromoji analyzer reading dictionaries from `/dict/` in `public/`) and falls back to Wanakana for kana when Kuroshiro init fails; Chinese uses `pinyin-pro`; Korean uses a hand-rolled Hangul-decomposition romanizer. All heavy libs are dynamically `import()`ed to keep them out of the initial bundle. `initRomanization` is a guarded singleton — don't add a second init path. Dictionary files are copied to `public/dict/` by `scripts/copy-kuromoji-dict.mjs` (`postinstall`). `patchKuromojiLoader()` overrides kuromoji's `BrowserDictionaryLoader.loadArrayBuffer` so a `.gz` that the host already inflated is not gunzipped twice; it relies on the loader being one shared module instance (`optimizeDeps.include` in `vite.config.ts`, so after changing it run `vite --force`). `path` is aliased to `path-browserify` because kuromoji calls `path.join` in the browser.

### Theming derives from the video

[ThemeContext.tsx](src/contexts/ThemeContext.tsx) wraps the app. Besides fixed presets, the `auto` preset extracts a color palette from the current YouTube thumbnail (canvas pixel sampling → RGB→HSL) and writes it into CSS custom properties that Tailwind consumes. `Room` pushes the current `videoId` into the theme via `setVideoId`. Tailwind colors like `neon-green`, `text-gradient`, `btn-neon`, `card-karaoke` are defined in [tailwind.config.ts](tailwind.config.ts) / `src/index.css`, not arbitrary.

### Desktop app (bit-perfect audio)

The Tauri app in `desktop/` wraps the site and hosts the WASAPI audio path; there is no standalone bridge any more. Rust [mpv.rs](desktop/src-tauri/src/mpv.rs) drives a bundled mpv over a named pipe (yt-dlp resolves the stream). The site reaches it through the `bridge` Tauri command (`bridgeFetch` in [audioBridge.ts](src/lib/audioBridge.ts), which rejects outside the app); `capabilities/app.json` scopes the command to the local app origin. In a browser `useAudioBridge` never polls and `RoomSettings` only shows a "Get the Windows app" link.

- Sidecars (mpv, yt-dlp) are fetched by `npm run fetch-binaries` in `desktop/`; run it before `cargo test` (in `desktop/src-tauri`). `cargo test real_mpv -- --ignored` runs the end-to-end test against real mpv/yt-dlp (`KC_BRIDGE_TEST_AO` picks the audio output).
- [sound.rs](desktop/src-tauri/src/sound.rs) builds mpv's whole `af` value from one state (key, speakers, Dolby, volume). An original recording in stereo at key 0 gets no filter and must stay bit-identical; everything else gets 3 dB of headroom. Speaker modes and the speaker test ask the device how many channels it takes, because mpv would fold 7.1 back into two. A device that refuses Dolby Digital makes mpv hang silently instead of failing, so `/play` checks for that itself.
- Vocal removal ([vocals.rs](desktop/src-tauri/src/vocals.rs), [dsp.rs](desktop/src-tauri/src/dsp.rs), [gpu.rs](desktop/src-tauri/src/gpu.rs); plans in `docs/superpowers/plans/2026-12-20-vocal-removal.md` and `2026-12-21-vocals-v2.md`) is independent of bit-perfect audio. The site posts the wanted video ids (up to `vocalsMax`), the playhead, `enabled` and `quality` to the `/vocals` bridge path and polls it. The app decodes with mpv, then a long-lived child (`--separate-serve <model> <device>`) runs the ONNX models and fills `<videoId>.wav` (`.fast.wav` / `.best.wav` for the other levels; float, 4 GB LRU, in the app's local data folder) segment by segment while mpv plays it; `/play` with `instrumental: true` uses the file once the song is `live` or `ready`. While switched on, the child starts with the app and keeps about 6 GB of GPU memory (1.9 GB on Fast). Devices are tried in order (strongest card, its safe mode, weaker cards, processor), each must answer a test chunk, and every attempt is a line in `vocals.log`. Two models share a song ([plan and numbers](docs/superpowers/plans/2026-12-23-instant-vocals.md)): the scout (Kim_Vocal_2, 67 MB, fetched from UVR's release, never mirrored by us) makes the seconds after the playhead playable at once, then the main model replaces them mixed 65/35 with the scout. Fast is the scout alone; High and Best differ in chunk overlap. Cards under 7.5 GB load one model only, and without the scout the main model does everything. DirectML graph fusion can return a wrong mask without an error: compare any new model with the processor. The model (460 MB, SHA-256 pinned in vocals.rs) is downloaded on first use from the `vocal-model-v1` release. Create model releases with `--latest=false`: the updater reads the latest release, so a model release marked latest breaks updates. `onnxruntime.dll` is loaded at run time on purpose: linking it would make the whole app need the VC++ runtime. It crashes or fails to load with an `msvcp140.dll` older than 14.40, so `fetch-binaries` copies a current one next to the exe.
- The stage in the app is a plain `<video>` ([clipPlayer.ts](src/lib/clipPlayer.ts)) fed by `/video` ([video.rs](desktop/src-tauri/src/video.rs)), which resolves a googlevideo address with yt-dlp; mpv always plays the sound, and `/play` takes `exclusive` for bit-perfect on or off. Browsers, older apps and songs mpv cannot play use the YouTube iframe, cropped so its controls fall outside the stage. YouTube's script is not loaded in clip mode, so never read `window.YT` in shared player code.
- YouTube lookups are few on purpose: one yt-dlp run per song ([video.rs](desktop/src-tauri/src/video.rs)) is shared by the picture, mpv and the vocal decode, and a bot-check refusal pauses background ones. The optional sign-in ([youtube.rs](desktop/src-tauri/src/youtube.rs), `/youtube`) is a separate process without Tauri; cookies are used only after a refusal and copied to an owner-only file for one lookup. Never work around YouTube's check, and never give that window the `bridge`.
- [discord.rs](desktop/src-tauri/src/discord.rs) shows the song on the user's Discord profile over Discord's local pipe (`/discord`, off by default). `APP_ID` is the public id of the Discord application; while it is empty `/health` does not offer the feature and the site hides the switch. Never send the room code there.
- "Copy log" in Room settings ([debugLog.ts](src/lib/debugLog.ts)) builds plain text in the browser; newer apps add `/log` ([report.rs](desktop/src-tauri/src/report.rs)). No nickname, room code, address, user name or account state may go into it.
- Installer is a per-user NSIS build. The updater is enabled only when `KC_UPDATER_PUBKEY` is set in CI. [desktop-release.yml](.github/workflows/desktop-release.yml) builds and publishes on `desktop-v*` tags.

### Shipping changes: web vs app

The app loads the live site (`frontendDist` is the Vercel URL), so most changes ship once:

- `src/` (UI, rooms, lyrics, search): merge to `main`; Vercel deploys and both web and app get it. No app release.
- Open pages notice a release by themselves: [UpdatePrompt.tsx](src/components/UpdatePrompt.tsx) compares the entry script name in `/` with the running one, on load, every 5 minutes and when the tab is shown again, and offers Update or Later.
- `supabase/functions/`: deploy the function; both use it.
- `desktop/` (mpv bridge, window, capabilities, installer, sidecar pins): bump `version` in `desktop/src-tauri/tauri.conf.json`, push tag `desktop-vX.Y.Z`, then publish the draft release (`latest.json` is served only from published releases). Installed apps download it in the background and install on exit.
- The `bridge` command is the contract between the two. If site code needs a new bridge path or reply field, release the app first and keep the site tolerant of older apps (a rejected `invoke` already falls back to browser audio). Never remove a bridge path the live site still calls.
- The updater signing key lives outside the repo (`%USERPROFILE%\.tauri\kodhard-updater.key`, GitHub secret `TAURI_SIGNING_PRIVATE_KEY`). Losing it means installed apps can never update again.

## Conventions

- Every word a user reads or hears from a screen reader comes from the typed dictionary in [strings.ts](src/lib/strings.ts), in English and Thai (glossary at the top). Use `useT()` in components and `strings()` elsewhere ([i18n.ts](src/lib/i18n.ts)). A key missing in Thai is a type error, and a test compares both. The privacy policy is apart, in [privacyText.ts](src/lib/privacyText.ts) (page `/privacy`): it states what the code does, so update both languages and the date when a change alters what is shared, stored, logged or sent to another service.
- Import alias `@/` → `src/` (configured in both `vite.config.ts` and `tsconfig`).
- shadcn/ui components live in `src/components/ui/` and are generated/managed via `components.json` (style "default", base color slate, no prefix). Prefer composing these over new primitives.
- This codebase was originally generated by Lovable (an AI app builder); the Lovable-specific tooling has been removed. Expect some generated-code rough edges, especially in older components.
- `src/integrations/supabase/client.ts` and `types.ts` are auto-generated; don't hand-edit (regenerate types from the Supabase schema instead).
