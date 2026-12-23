# KodHard Style Implementation Plan

> **For agentic workers:** built with `/lead-team` (squad, three tracks). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** KodHard is recognisable at a glance, and singing with it needs fewer clicks: one design system, a mascot, a counted-in singer, and lyrics that are right for the whole room.

**Architecture:** Shared tokens, dictionary words and types land first (done, first commit). Three tracks then work on separate files: `lyrics` (data and lyric components), `brand` (mascot, primitives, landing), `room` (room page, player, settings). A test keeps raw colours out of components.

**Tech Stack:** Vite, React 18, TypeScript, Tailwind 3, Radix, Vitest (node, no DOM), Supabase realtime, Deno edge function.

---

## What was checked first (2026-12-23)

| Question | Finding |
|---|---|
| Lyrics picked, still "no lyrics" | A choice stays on the device that made it: picked on a phone, the stage never hears of it. Also: text-only lyrics show "Sync not available" instead of the text; a provider button that finds nothing wipes the lyrics that were there and caches that; a song without an artist drops its lyrics (`useLyrics`). LRCLIB's time format is fine (170 of 170 parse). |
| Is word sync ever returned? | Automatic search: yes, 6 of 10 test songs. Hand search: never, it only asks LRCLIB (0 of 170 results). When automatic search ends at LRCLIB, asking LyricsPlus again with the exact names LRCLIB returned gave word timing for 3 of 3 (晴天, ซ่อนกลิ่น, เพื่อนเล่น ไม่เล่นเพื่อน), one of which lrcmux also had. |
| Romanized main line on Thai songs | One choice (`kc:lyric-view`) for every language. |
| Undo message over the search box | The toast viewport is fixed at the top right, where the side panel has its search box. |
| Word sweep and break dots stutter in the app | Room only redraws when the clip picture's time changes. A stalled or missing picture leaves the 500 ms bridge poll, and the sweep stops 0.3 s after the last redraw. No growth over time was found. |
| "YouTube is limiting requests from this PC" | The desktop app's yt-dlp lookups met YouTube's bot check (vocals.log: 4 refusals from 10:25 to 10:40 UTC). By design it waits and doubles the wait. Nothing to change here; never work around the check. |

## Decisions

- **Mascot:** the thumb-and-fist hand from the owner's sketch, with a face, drawn as a sticker: ink outline, white edge, yellow fill, like the karaoke lettering. It counts: thumb = 1, then one more finger each, open hand = 5.
- **Count:** shown top right on the stage in the last 5 seconds of any silence longer than 3 seconds ("Next line in"), and in the last 5 seconds of a song when another follows and autoplay is on ("Next song in"). Song wins over line.
- **Motion signature:** press and spring. Tokens `--kh-press`, `--kh-pop`, `--kh-rise`; classes `kh-press`, `kh-pop`, `kh-rise`. Nothing else animates for decoration. Reduced motion is handled globally in `index.css`.
- **Sticker colours** only on the mascot and the count. Everything else uses surface, line, wash, action and stage tokens.
- **Autoplay** is room state (`PlaybackState.autoNext`), so every phone and the stage agree. On by default.
- **Cuts:** no vocal-removal button on phone remotes, no new desktop icon (needs an app release), no desktop code changes.

## Contracts (fixed; a change needs a yes from every user of it)

```ts
// types/karaoke.ts (landed)
Song.lyricPick?: { at: number; lrclibId?: number; provider?: string; title?: string; artist?: string }
PlaybackState.autoNext?: boolean                       // missing = on

// lib/lyricBreak.ts (lyrics)
export function lineCountdown(lyrics: LyricLine[], index: number, time: number): number | null; // 5..1
// lib/queuePlayback.ts (room)
export function songCountdown(hasNext: boolean, autoNext: boolean, time: number, duration: number): number | null; // 5..1

// components/HandCount.tsx (brand)
export const HandCount: (p: { count: number | null; kind: 'line' | 'song' }) => JSX.Element | null; // positions itself: absolute, top right of the stage
// components/Mascot.tsx (brand)
export const Mascot: (p: { fingers?: 1 | 2 | 3 | 4 | 5; className?: string; title?: string }) => JSX.Element; // default 1; no title = aria-hidden

// hooks/useLyricPrefs.ts (lyrics)
export type LyricGroup = 'thai' | 'foreign';
export const useLyricPrefs: (group: LyricGroup) => { view: LyricView; setView: (v: LyricView) => void }; // view already resolved
// lib/lyricViews.ts (lyrics)
export const lyricGroup: (lyrics: LyricLine[]) => LyricGroup;

// hooks/useLyricsPreload.ts (lyrics): `applyLyrics` and `refetch` go away. It follows `song.lyricPick` by itself.
useLyricsPreload(queue, currentIndex, onPickMissed?: (song: Song) => void)
// components/LyricsSearchPopover.tsx, LyricsDisplay.tsx (lyrics)
onPick: (pick: Omit<LyricPick, 'at'>) => void;          // replaces onResearch and onPickLyrics
// components/PlainLyrics.tsx (lyrics): readable text, scrolls inside its parent
export const PlainLyrics: (p: { lyrics: LyricLine[]; big?: boolean }) => JSX.Element;
```

Design tokens (landed, `tailwind.config.ts`): colours `surface`, `surface-raised`, `line`, `line-strong`, `wash`, `wash-strong`, `action`, `action-hover`, `success`, `warning`, `stage`, `stage-scrim`, `stage-text`, `stage-dim`, `stage-faint`, `sticker-ink/edge/fill`; radii `control` 12px, `card` 16px, `media` 10px, `full`; shadow `float`.

## Track lyrics

Files: `src/lib/{lrc,lyricBreak,lyricsCache,lyricViews,lrclib,romanChunks}*`, `src/hooks/{useLyrics,useLyricsPreload,useLyricPrefs,useRomanized}.ts`, `src/components/{LyricsDisplay,LyricsSearchPopover,SingLyrics,StageLyrics,KaraokeLine,LyricPair,BreakDots,PlainLyrics}.tsx`, `supabase/functions/fetch-lyrics/*` and their tests.

- [x] L1 `lineCountdown`: null unless the silence (from `singingEnd(line)`, or 0 before the first line, to the next line) is longer than 3 s and the singing has ended; then `ceil(remaining)` when it is 5 or less. Tests: a 3 s gap null; 3.5 s gap 4 then 1; 20 s gap null at 6 s left, 5 at 5 s left; before the first line; after the last line null.
- [x] L2 Lyric view per group. Keys `kc:lyric-view:thai`, `kc:lyric-view:foreign`; the old `kc:lyric-view` counts only as the foreign choice. Defaults: thai `original`, foreign `both`. Japanese "romanized", then a Thai song: Thai shows `original`; back to Japanese: `romanized`.
- [x] L3 `lyricPick` followed by every device: a new `at` loads that LRCLIB id, or calls the function with `provider` (default auto) and `query` when a title is given. The cache remembers which pick it holds, and a cached entry is used only when it is the same pick. A pick that finds nothing keeps the lyrics that were shown, writes no cache and calls `onPickMissed`. No request loops.
- [x] L4 `useLyrics` no longer needs an artist. `toPreloaded` falls back to plain text when synced text parses to no lines.
- [x] L5 Text-only lyrics are shown where lyrics are shown: side panel, big lyrics, under the video on phones. The "Full lyrics" dialog is gone.
- [x] L6 Hand search also looks for word timing: after LRCLIB answers, ask `fetch-lyrics` once with the first result's exact names and put a word-timed hit on top, labelled `lyricSearch.words`. LRCLIB results stay usable while it looks.
- [x] L7 Edge function: when the chain ends in line-timed or plain lyrics that carry names, ask LyricsPlus and lrcmux once more with those exact names (at most 6 s) and use the answer only if it has word tags and passes the existing name and language gates. Pure part tested; `deno check` passes. Not deployed.

## Track brand

Files: `index.html`, `public/favicon.svg`, `public/favicon.ico`, `src/index.css`, `tailwind.config.ts`, `src/components/{Mascot,HandCount,StageBackground,StageCover,StageSingers,SiteFooter,UpdatePrompt,RoomCodeDisplay,LanguageSwitch}.tsx`, `src/components/ui/*` except `toast.tsx`, `toaster.tsx`, `src/pages/{Index,RoomEntry,NotFound,Privacy}.tsx`, `docs/design/DESIGN.md`, `src/lib/designTokens.test.ts`.

- [x] B1 `Mascot`: five clearly different hands, one hand-written SVG, readable at 16 px (thumb state) and from a sofa. Idle: still. Favicon from the same paths.
- [x] B2 `HandCount`: mascot plus "Next line in 3"; `kh-pop` on every number; sized with the stage (`cqw`); announced once to screen readers, not every second.
- [x] B3 Primitives on the tokens: radii, surfaces, `kh-press` on Button, Segmented, Switch; sheets, popovers, menus and dialogs share `rounded-card`, `border-line`, `bg-surface`, `shadow-float`, so callers need no overrides.
- [x] B4 Landing, entry, not-found and stage cards use the mascot and tokens. Unused keyframes and neon leftovers in `index.css` are deleted (grep first).
- [x] B5 `docs/design/DESIGN.md`: the system on one page. `designTokens.test.ts` fails on raw values in `src/components` and `src/pages`: `border-white/`, `bg-white/`, `text-white/`, `bg-black/`, `[hsl(var(`, `shadow-(md|lg|xl|2xl)`, `rounded-(sm|md|lg|xl|2xl)`, `neon-`. A line that must keep one says why in the test's allow list.

## Track room

Files: `src/pages/Room.tsx`, `src/components/{PlayerBar,PlayerControls,RoomSettings,SongSearch,SongQueue,Playlists,PlaylistImportStatus,CopyLog}.tsx`, `src/components/ui/{toast,toaster}.tsx`, `src/components/ui/user-avatars.tsx`, `src/hooks/{use-toast,useRoom}.ts`, `src/lib/{queuePlayback,strings,privacyText}.ts`, new `src/lib/queuePopups.ts`, tests.

- [x] R1 Vocal removal button in the player bar (and its phone menu), shown when `vocalRemoval.supported`; pressed state; its tooltip mentions the first download. Settings keep status, quality and the per-song correction, without the switch.
- [x] R2 "Instrumental" replaces "Karaoke" on the search button, with an icon that is not the microphone of big lyrics.
- [x] R3 Autoplay button right after Next, in `PlayerBar` (and phone menu) and `PlayerControls`. `handleVideoEnded` stops when it is off. The state survives the clock's 5 s broadcast and the room snapshot.
- [x] R4 `HandCount` on the stage, also over big lyrics and in cinema; `songCountdown` with tests.
- [x] R5 Queue messages: a setting (default on, per device) silences only "added / removed / playing now". Errors always show. All messages move off the search box on desktop and phones.
- [x] R6 `lyricPick` wired: `updateSong(id, { lyricPick: { ...pick, at: Date.now() }, lyricOffset: undefined })` in one queue change. Two radio groups in settings (Thai, foreign).
- [x] R7 Tokens instead of raw values in all owned files. Privacy text updated in both languages.

## Added while building

- [x] R8 (room) the clock ticks every 100 ms while the app plays the sound, whatever the picture does.
- [x] L8 (lyrics) break dots glide between updates.

## Outside judge

- [x] `bunx vitest run`, `bun run build`, eslint: no new problems (14 known errors in `docs/benchmarks`, `desktop`/scripts).
- [x] `designTokens.test.ts` green.
- [x] In the running app, two browser tabs (stage and remote): lyrics picked on the remote appear on the stage; Thai after Japanese shows Thai; the count shows on a real song; adding a song never covers the search box; autoplay off stops the room.
- [x] Live lyrics probe repeated against the local function: more of the ten test songs word-timed than 6.

## Result (2026-12-23)

- Tests 479 of 479, build and lint clean.
- Ten-song probe on the local function: 9 of 10 word-timed (6 before).
- Checked in the browser with a stage and a remote tab, and with a simulated desktop app. Not checked: the real desktop app, a real phone, a screen reader.
- The hand search asks for word timing with the plainest name among the LRCLIB results (`plainestNames`), not the first one.
- Not deployed: `fetch-lyrics`. Deploy it before the site, so refreshed caches get word timing.
