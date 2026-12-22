# Karaoke videos: no needless vocal removal, lyrics in time (2026-12-23)

Branch `feat/karaoke-videos`, on top of PR 7.

## Facts

- Titles tagged `[Karaoke]` and channels with "karaoke" in the name already skip vocal removal (`isBackingTrack`).
- It is wrong for `TATTOO COLOUR - คาราโอเกะ | Karaoke [Music Video]` (channel SMALLROOM): the song is *named* Karaoke and has a singer. `hasOnScreenLyrics` has the same fault.
- Video length minus studio length for 11 SMALLROOM Karaoke videos: +6, +20, -11, 0, +9, -3, -1, -2, +12 (against a live version), +15, -3 s. The lyrics cannot be shifted by a fixed amount per channel, or by the difference in length.
- The timing slider ends at 5 s, is lost when the song changes, and is local to one device: a remote cannot fix the stage.

## Contract (already in the code)

`Song.hasVocals?: boolean`, `Song.lyricOffset?: number` (types/karaoke.ts) and the new keys in strings.ts. Both travel in the queue broadcast, so older clients ignore them.

## Track `detect`: is there a singer?

Owns `src/lib/vocals.ts`, `src/lib/karaokeVideo.ts`, their tests, `src/hooks/useVocalRemoval.ts`, `src/components/RoomSettings.tsx`.

1. `Song.hasVocals` wins over every guess, wherever `isBackingTrack` is used.
2. A bare karaoke word does not count when the title says it is the original (music video, official MV/video/audio, lyric video) and the word is not in a bracketed tag. `[Karaoke Version]`, `(Karaoke)`, karaoke channels: as before.
3. Videos that say they keep a guide vocal have a singer.
4. More ways to say instrumental: `Inst.`, `(MR)`, `no vocals`, `without vocals`, `ดนตรี` as a tag, `ตัดเสียงร้อง`, `ไม่มีเสียงร้อง`. No false hits inside other words or song names.
5. RoomSettings: with vocal removal on and a song playing, one button corrects the guess for this song, through a new prop `onHasVocals?: (hasVocals: boolean) => void` and `song?: Song`.

## Track `timing`: lyrics in time

Owns `src/pages/Room.tsx`, `src/hooks/useLyrics.ts`, `src/components/LyricsDisplay.tsx`, new `src/lib/lyricTiming.ts` and its tests.

1. The offset is `song.lyricOffset`, else what this device remembers for the video (localStorage, oldest dropped, never throws), else 0. Changing it writes both and broadcasts the queue once per change, not per slider step.
2. "Sync": after pressing it, tapping a line does not seek; it sets the offset so that this line starts now. Works in the lyrics panel on player and remote.
3. The slider reaches as far as real intros (2 min each way) and still allows 0.1 s steps by keyboard.
4. A karaoke video with synced lyrics and no known timing shows the `karaokeIntro` hint next to Sync.
5. A remembered offset belongs to the lyrics it was made for: choosing other lyrics for the song clears it.
6. Passes `song` and `onHasVocals` to both RoomSettings.

## Out of scope

Automatic alignment by listening (needs the original's audio too: a second YouTube lookup per song), and a database shared between rooms.

---

# Playlist blocks (same branch)

## Facts

- "Spotify links do not work" is not about the link: the list is read every time. The next step, finding each song on YouTube, answers `unavailable`. The logs show about 100 lookups matched within 6 s at 20:45 UTC on 22 December; from 20:53 on, every lookup from the server timed out, while the same requests from a home PC take 0.4 s. Throttling after that burst is the likely cause, not proven.
- So: fewer lookups. A pasted playlist is stored as names; a song is looked up when somebody adds it.

## Server (main)

`playlist-import`: gives up on YouTube's web search after 4 s; with 3 tracks or fewer it then asks the official Data API. The body and reply shapes do not change. An `unavailable` reply for a small request means YouTube is not answering.

## Track `blocks`

Owns `src/lib/playlistStore.ts`, `src/lib/playlistImport.ts`, `src/hooks/usePlaylists.ts`, `src/hooks/usePlaylistImport.ts`, `src/components/Playlists.tsx`, `src/components/PlaylistImportStatus.tsx` and their tests. `Room.tsx` only once `timing` has freed it.

1. Pasting a link, in the Playlists tab or in song search, adds nothing to the queue. It saves a block at the top of the Playlists tab, opened, with the playlist's name; from song search the tab is shown too. The same link again refreshes its block instead of making a second one, and keeps what was already found.
2. A block holds its songs in playlist order: YouTube playlists as playable songs, Spotify and Apple Music as names (title, artist, length) until found. Playlists saved earlier still load and work.
3. Each song has an add button: finds it if needed, queues it, says so on the row. Not found and "YouTube isn't answering" are told apart on the row, and can be tried again.
4. "Add all" queues the block in order, looking up what is missing in chunks of 10, one at a time with a pause between, with the progress, cancel and undo that exist today. If YouTube stops answering, what was added stays, and the block can go on later.
5. A found song is remembered in the block, separately for karaoke and original, so it is never looked up twice.
6. Rename, delete, remove one song, search and "Save queue" keep working on every block.
