# Singer-first room and Thai karaoke lyrics

Goal: the room answers "who sings next?", nobody can stop a singer by accident, and lyrics on the big screen look like Thai karaoke. Three leaders work in one checkout (`feat/room-ux`) at the same time, then one leader translates the interface.

## Status: all four tracks done 2026-12-22, not pushed

Checked together with one stage and two remotes, and with real YouTube, search and lyrics providers. Not checked: the desktop app, real phones and touch, screen readers, older clients in the same room.

`fetch-lyrics` (version 15) and `playlist-import` were deployed on 2026-12-22. Real imports in the app with karaoke on: Spotify 50 of 50 in 7 s, Apple Music 100 of 100 in 12 s, YouTube 100 in 1 s, first songs within 2 s. `youtube-search` (version 10) followed the same day: it recognises Thai karaoke titles when ranking.

Known and left alone:
- While the stage's video buffers, the room is told it is paused (`handleStateChange` in `Room.tsx`). Older than this work.
- Thai readings come from `thai-rtgs`: 72 of 74 held-out words right, whole songs not measured.
- YouTube's end-screen cards can show under the lyrics in a song's last seconds.

## Contracts between tracks

- `Song.addedByName?: string` (track Q). Q stamps `addedBy` and `addedByName` from the local user in `Room.tsx` whenever songs enter the queue (search, import, saved playlist). Nobody else sets it.
- `StageLyrics` (track L, new component) replaces the lyric overlay block in `Room.tsx`: props `lyrics, currentLineIndex, time, playing`. L makes that one swap in `Room.tsx`; everything else in the file belongs to Q.
- Lyric display choices live in a small localStorage-backed hook of track L, `useLyricPrefs()`, shared by every view on the device and live between components. No plumbing through `Room.tsx`. L adds its own section to `RoomSettings.tsx`.
- New user-facing text stays short, plain English. Track T translates it afterwards.
- Shared rooms contain older clients: every new field and command is optional and ignored safely when missing.

## Track L: lyrics

Owns `src/components/{KaraokeLine,SingLyrics,LyricsDisplay,BreakDots,StageLyrics,LyricsSearchPopover,RoomSettings}.tsx`, `src/lib/{romanization,karaokeWords,lyricBreak,lrc}*`, new lyric libs and hooks, the lyric rules in `src/index.css`, `package.json` if a library is needed.

1. Thai karaoke look on the stage overlay and in big lyrics (cinema and fullscreen too). Reference: unsung words are white with a thick black outline; sung words are strong blue with a white outline and black around that; the change sweeps left to right through the letters. The romanized line is smaller, below, unsung in orange with a black outline, sung like the main line. It must read over any video, so the dark gradient can go or get lighter. No outline may cut into a neighbouring letter or a Thai tone mark, no internal contour lines from the variable font. The side panel keeps its plain style.
2. Romanized lyrics on the stage and in big lyrics, not only in the side panel, sweeping in step with the main line.
3. Choice per device: Original only, Original with romanized below, Romanized as main line with original below. Available in Room settings and in the lyrics panel, replacing the current on/off button. Lines that cannot be romanized show the original.
4. Thai romanization in the usual karaoke style: syllables joined by hyphens (KA-RA-O-KE-PLENG-NEE). It must be loaded on demand. Look for a maintained library with a compatible licence first; otherwise write a compact syllable-based one. Measure it on at least 80 common lyric words, with irregular ones, against readings you can defend. Report the honest score. For Thai songs the default stays Original only.
5. Lyrics panel: lyric timing folds into a small "Lyrics off? Adjust" control showing the offset when it is not zero. The Seek switch goes: activating a line jumps there, with keyboard support, and an accidental jump can be undone. Fix the faint past lines (3.6:1).

## Track Q: queue, stage and remote

Owns `src/pages/Room.tsx`, `src/components/{SongQueue,PlayerControls,RoomCodeDisplay}.tsx`, `src/hooks/useRoom.ts`, `src/types/karaoke.ts`, `src/lib/{queuePlayback,presence,connectionStatus}*`, new queue libs and components.

1. Each queue row shows the singer (avatar and name; "You" for the local user). The name survives that person leaving or reloading.
2. The stage announces the next singer and song in the last 15 s of a song, and at the start of a song who is singing. It replaces the bare 5-4-3-2-1. It never covers lyrics.
3. Tapping a row never switches songs directly: it opens Play now, Play next, Remove. Play now offers Undo that brings back the interrupted song at its position.
4. Reorder by drag (mouse and touch) and by keyboard or menu. No new dependency unless there is a strong reason. The playing song keeps playing through any reorder. Pure tested functions for all queue changes.
5. The list is split into Now, Next and Sung (sung ones collapsed, can be queued again). The Up Next count means songs still to come. Titles use up to two lines.
6. The remote shows the real stage: what it plays, or "No stage connected" with what to do. Cinema and lyrics buttons follow the stage's real state, shared through presence, also with two remotes.
7. Remote layout: Add song is the main action within thumb reach; play is quieter; stage volume can be changed from the remote (new optional player command).
8. Phone as player: the space around the video shows current lyrics and who is next instead of nothing.
9. Structure: headings, a `main` landmark in both views, a page title with the room code.

## Track P: controls, entry and polish

Owns `src/pages/{Index,RoomEntry,NotFound}.tsx`, `src/components/{SongSearch,Playlists,PlaylistImportStatus,PlayerBar,StageBackground,StageCover}.tsx`, `src/components/ui/*`, `src/lib/playerHotkeys*`, colour tokens in `src/index.css`, `index.html`, `tailwind.config.ts`.

1. Hotkeys never steal keys from a focused control: Space activates buttons, arrows move sliders and menus. They still work when nothing interactive has focus.
2. Every slider thumb has a name and readable value text (1:23 of 4:32). Fix it once in `ui/slider.tsx`.
3. Button pink with white text reaches 4.5:1; the bright pink stays for accents. Less pink overall: one filled button per area, tabs and filters neutral.
4. Search results fill the panel instead of squeezing the queue, with a clear way back. Adding is confirmed on the row; no toast over the player controls. Undo stays possible. Toasts never cover the player bar.
5. Targets of 44 px on touch and visible focus: sheet close button, avatars, search input, home link. The YouTube iframe does not trap keyboard focus.
6. Entry pages: errors under the field, focus moved to it. Copy says what happens next.
7. Landing page shows the product: a real stage scene with a half-sung Thai line in the new lyric style, made up, never real lyrics. No fake claims, no stock look. Good at 390 and 1440 px.

## Track T: Thai interface (after L, Q, P)

Thai and English, picked from the browser language, switchable on the landing page and in Room settings, remembered. A typed dictionary, no library. `lang` on `<html>` follows it. Natural spoken Thai, not word-for-word.

## Rules for every track

Design rules of `2026-12-22-track-b-room-redesign.md` still hold (tokens, lucide icons, Thai line height, focus, reduced motion). Tests for new logic. No commit, push or deploy by leaders. No real lyrics in files or reports.
