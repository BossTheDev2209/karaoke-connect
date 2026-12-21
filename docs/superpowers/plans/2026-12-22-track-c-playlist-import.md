# Track C: Playlist Link Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Paste a Spotify, YouTube, YouTube Music or Apple Music playlist link and its songs appear in the room's queue, the first ones within a few seconds.

**Architecture:** A new edge function `playlist-import` does two jobs: read a playlist into a list of tracks, and match up to 10 tracks to playable YouTube videos. The browser calls it in chunks and appends each chunk to the queue in order, so singing can start while the rest loads. Finished imports are saved on the device, so next time needs no matching.

**Tech Stack:** Supabase edge function (Deno), React 18, TypeScript, Vitest, Bun.

---

## Facts measured on 2026-12-22

- Spotify: `https://open.spotify.com/embed/playlist/<id>` has a `__NEXT_DATA__` JSON with `props.pageProps.state.data.entity.{name,trackList[{title,subtitle,duration(ms)}]}`. No key. At most 100 tracks. The separator inside `subtitle` is a comma followed by a non-breaking space.
- Apple Music: the public page has `<script id="serialized-server-data">`; the root (or its `.data`) `[0].data.sections` has `containerDetailHeaderLockup` (items[0].title, .trackCount) and `trackLockup` items `{title, artistName, duration(ms)}`. No key.
- YouTube: Data API `playlistItems.list` costs 1 unit per 50 videos.
- The official `search.list` costs 100 units of a 10,000 daily quota that normal song search shares. A 50-song playlist would use half a day. So matching uses YouTube's own web endpoint (`/youtubei/v1/search`), which needs no key: 18 tracks, two searches each, took 1.8 s in total. For 18 of 18 Thai Top 50 style tracks its first YouTube Music "song" was the right recording, and almost always within 1 s of the Spotify length, which also keeps lyrics in time.
- Picking the closest length alone chose wrong songs twice, so the title must match first.
- Unknown until deployed: whether Spotify, Apple and YouTube answer Supabase's servers as they answer a home connection. Task 6 checks it.

## File ownership

Only this track edits: `supabase/functions/playlist-import/*` (new), `supabase/functions/youtube-search/{index,karaokeRank,videoSearchParams}.ts`, `src/lib/playlistImport*`, `src/lib/playlistStore*`, `src/lib/karaokeRank.test.ts`, `src/hooks/{usePlaylists,usePlaylistImport}.ts`, `src/components/{Playlists,PlaylistImportStatus}.tsx`. Shared with Track B, touch only what Task 5 names: `src/pages/Room.tsx`, `src/components/SongSearch.tsx`.

### Task 1: Recognise a playlist link

**Files:** Create `supabase/functions/playlist-import/link.ts` (pure, imported by both the function and the site, like `karaokeRank.ts`), `src/lib/playlistImport.test.ts`.

- [ ] **Step 1: Failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { parsePlaylistLink } from '../../supabase/functions/playlist-import/link';

describe('parsePlaylistLink', () => {
  it.each([
    ['https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc', { source: 'spotify', id: '37i9dQZF1DXcBWIGoYBM5M' }],
    ['open.spotify.com/intl-th/playlist/37i9dQZF1DXcBWIGoYBM5M', { source: 'spotify', id: '37i9dQZF1DXcBWIGoYBM5M' }],
    ['https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI', { source: 'youtube', id: 'PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI' }],
    ['https://music.youtube.com/playlist?list=PLabcdefghijk&si=x', { source: 'youtube', id: 'PLabcdefghijk' }],
    ['https://youtu.be/dQw4w9WgXcQ?list=PLabcdefghijk', { source: 'youtube', id: 'PLabcdefghijk' }],
    ['https://music.apple.com/th/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb', { source: 'apple', id: 'pl.f4d106fed2bd41149aaacabb233eb5eb', region: 'th' }],
    ['https://music.apple.com/us/playlist/pl.u-abc123XYZ', { source: 'apple', id: 'pl.u-abc123XYZ', region: 'us' }],
  ])('reads %s', (url, expected) => expect(parsePlaylistLink(url)).toEqual(expected));

  it.each([
    'ซ่อนกลิ่น palmy',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ', // a mix: endless and personal
    'https://open.spotify.com/track/3zOYmiNOuyDL0ClxJcEJ0T',
    'https://evil.example/open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
    'https://open.spotify.com.evil.example/playlist/37i9dQZF1DXcBWIGoYBM5M',
    '',
  ])('ignores %s', (text) => expect(parsePlaylistLink(text)).toBeNull());
});
```

- [ ] **Step 2: Implement.** The function never fetches the address the user pasted; it builds its own from the id, so nobody can point our server at another host.

```ts
export type PlaylistSource = 'spotify' | 'apple' | 'youtube';
export interface PlaylistLink { source: PlaylistSource; id: string; region?: string }

/** Reads a playlist link, or null when the text is anything else. */
export function parsePlaylistLink(text: string): PlaylistLink | null {
  let url: URL;
  try {
    const t = text.trim();
    if (/\s/.test(t)) return null;
    url = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    return null;
  }
  if (url.hostname === 'open.spotify.com') {
    const id = url.pathname.match(/^(?:\/intl-[a-z-]+)?\/playlist\/([A-Za-z0-9]{22})\/?$/)?.[1];
    return id ? { source: 'spotify', id } : null;
  }
  if (url.hostname === 'music.apple.com') {
    const m = url.pathname.match(/^\/([a-z]{2})\/playlist\/(?:[^/]+\/)?(pl\.[A-Za-z0-9-]+)\/?$/);
    return m ? { source: 'apple', id: m[2], region: m[1] } : null;
  }
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(url.hostname)) {
    const id = url.searchParams.get('list') ?? '';
    return /^(?!RD)[A-Za-z0-9_-]{10,64}$/.test(id) ? { source: 'youtube', id } : null;
  }
  return null;
}
```

- [ ] **Step 3:** `bun run test src/lib/playlistImport.test.ts`. Expected: PASS. Commit `feat(playlists): recognise playlist links`.

### Task 2: Read tracks from Spotify and Apple Music pages

**Files:** Create `supabase/functions/playlist-import/sources.ts`, `docs/benchmarks/playlist-probe/spotify-embed.json`, `docs/benchmarks/playlist-probe/apple-page.json`. Test `src/lib/playlistImport.test.ts`.

- [ ] **Step 1: Fixtures.** Fetch the two pages named above once with a browser User-Agent. Save only the parsed JSON path that is read, cut to 3 tracks, with the same nesting. Leave out preview URLs and tokens.
- [ ] **Step 2: Failing tests:** wrap each fixture in its `<script id=...>` tag and expect the playlist name and 3 tracks with non-empty `title`, `artist`, and `durationSec` between 30 and 900; expect `null` for `<html></html>` from both; expect no `\u00a0` in any artist.
- [ ] **Step 3: Implement**

```ts
export interface ImportTrack { title: string; artist: string; durationSec: number }
export interface TrackList { name: string; total: number; tracks: ImportTrack[] }

export const MAX_TRACKS = 100;

const scriptJson = (html: string, id: string): unknown => {
  const m = html.match(new RegExp(`<script[^>]*id="${id}"[^>]*>([\\s\\S]*?)</script>`));
  try {
    return m ? JSON.parse(m[1]) : null;
  } catch {
    return null;
  }
};

const track = (title: unknown, artist: unknown, ms: unknown): ImportTrack => ({
  title: String(title ?? '').trim(),
  artist: String(artist ?? '').replace(/\u00a0/g, ' ').trim(),
  durationSec: Math.round(Number(ms) / 1000) || 0,
});

const list = (name: unknown, tracks: ImportTrack[], total: number): TrackList | null => {
  const named = tracks.filter((t) => t.title);
  return named.length ? { name: String(name || 'Playlist'), total: Math.max(total, named.length), tracks: named.slice(0, MAX_TRACKS) } : null;
};

// deno-lint-ignore no-explicit-any
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export function parseSpotifyEmbed(html: string): TrackList | null {
  const entity = (scriptJson(html, '__NEXT_DATA__') as Json)?.props?.pageProps?.state?.data?.entity;
  const rows: Json[] = Array.isArray(entity?.trackList) ? entity.trackList : [];
  return list(entity?.name, rows.map((t) => track(t.title, t.subtitle, t.duration)), rows.length);
}

export function parseApplePage(html: string): TrackList | null {
  const root = scriptJson(html, 'serialized-server-data') as Json;
  const sections: Json[] = (root?.data ?? root)?.[0]?.data?.sections ?? [];
  const items = (kind: string): Json[] => sections.filter((s) => s.itemKind === kind).flatMap((s) => s.items ?? []);
  const head = items('containerDetailHeaderLockup')[0];
  return list(head?.title, items('trackLockup').map((t) => track(t.title, t.artistName, t.duration)), Number(head?.trackCount) || 0);
}
```

- [ ] **Step 4:** Tests PASS. Commit `feat(playlists): read Spotify and Apple Music playlists`.

### Task 3: Match a track to a video

**Files:** Create `supabase/functions/playlist-import/match.ts`. Modify `supabase/functions/youtube-search/karaokeRank.ts`. Tests `src/lib/playlistImport.test.ts`, `src/lib/karaokeRank.test.ts`.

- [ ] **Step 1: Karaoke title bug.** `TITLE_HINT` puts `คาราโอเกะ` between `\b`, which never matches Thai letters. Failing test: `expect(karaokeScore(r('รอ SIS (TER) - DICEBLUE คาราโอเกะ คีย์ผู้หญิง', 'Banking Yashiro Oke'))).toBeGreaterThan(0)`. Fix: `/\b(?:karaoke|instrumental|backing track|sing along|off vocal|minus one|cover version)\b|คาราโอเกะ/i`. Commit `fix(search): recognise Thai karaoke titles`.
- [ ] **Step 2: Failing tests** for matching, using real results from the measurement:

```ts
const t = (title: string, artist: string, durationSec: number) => ({ title, artist, durationSec });
const c = (videoId: string, title: string, channelTitle: string, durationSec: number) => ({ videoId, title, channelTitle, durationSec });

describe('rankSongs', () => {
  it('prefers the same title over a closer length', () => {
    const out = rankSongs(t('ถ้าเราเจอกันอีก (Until Then)', 'Tilly Birds', 264), [
      c('winter', 'ฤดูหนาว (Bangkok Winter) (feat. PAAM)', 'Tilly Birds', 263),
      c('until', 'ถ้าเราเจอกันอีก (Until Then)', 'Tilly Birds', 289),
    ]);
    expect(out.map((x) => x.videoId)).toEqual(['until']);
  });
  it('uses the artist, then the length, between equal titles', () => {
    const out = rankSongs(t('Yellow', 'Coldplay', 267), [
      c('cover', 'Yellow', 'Somebody Else', 267), c('live', 'Yellow', 'Coldplay', 330), c('song', 'Yellow', 'Coldplay', 267),
    ]);
    expect(out[0].videoId).toBe('song');
  });
  it('matches one artist out of several', () => {
    const out = rankSongs(t('ขึ้นใจ (3am call)', 'Mirrr, BLVCKHEART', 262), [c('x', 'ขึ้นใจ (3am call) (feat. BLVCKHEART)', 'Mirrr', 262)]);
    expect(out).toHaveLength(1);
  });
  it('returns nothing rather than another song', () => {
    expect(rankSongs(t('Yellow', 'Coldplay', 267), [c('x', 'Clocks', 'Coldplay', 267)])).toEqual([]);
  });
});

describe('rankKaraoke', () => {
  it('keeps karaoke versions of this song only', () => {
    const out = rankKaraoke(t('Airdrop', 'BLVCKHEART', 181), [
      c('mv', 'BLVCKHEART - Airdrop [Official MV]', 'BLVCKHEART', 189),
      c('other', 'Living Death - Karaoke', 'GMM Karaoke', 180),
      c('kara', 'Airdrop - BLVCKHEART | Karaoke', 'Any', 185),
    ]);
    expect(out.map((x) => x.videoId)).toEqual(['kara']);
  });
});
```

- [ ] **Step 3: Implement**

```ts
import { similarity } from '../fetch-lyrics/lyricMatch.ts';
import { karaokeScore, rankForKaraoke } from '../youtube-search/karaokeRank.ts';
import type { ImportTrack } from './sources.ts';

export interface VideoCandidate { videoId: string; title: string; channelTitle: string; durationSec: number; [k: string]: unknown }

const MIN_TITLE = 0.6;
const KEEP = 3; // spares, in case the best one may not be embedded

// "ขึ้นใจ (3am call) (feat. X)" and "ขึ้นใจ" are the same song: compare without the brackets.
const plain = (s: string) => {
  const flat = (x: string) => x.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  return flat(s.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')) || flat(s);
};

export function rankSongs(track: ImportTrack, found: VideoCandidate[]): VideoCandidate[] {
  const title = plain(track.title);
  const artists = track.artist.split(',').map(plain).filter(Boolean);
  return found
    .map((video) => {
      const t = similarity(title, plain(video.title));
      const a = Math.max(0, ...artists.map((x) => similarity(x, plain(video.channelTitle))));
      const off = track.durationSec && video.durationSec ? Math.min(Math.abs(track.durationSec - video.durationSec), 60) / 60 : 0.5;
      return { video, t, score: t + a - off };
    })
    .filter((x) => x.t >= MIN_TITLE)
    .sort((x, y) => y.score - x.score)
    .slice(0, KEEP)
    .map((x) => x.video);
}

export function rankKaraoke(track: ImportTrack, found: VideoCandidate[]): VideoCandidate[] {
  const title = plain(track.title);
  return rankForKaraoke(found.filter((v) => karaokeScore(v) > 0 && plain(v.title).includes(title))).slice(0, KEEP);
}
```

`plain` on a karaoke title must not drop the song name when an uploader brackets it; if a real case shows that, compare against the flat version with brackets kept. Imports that end in `.ts` already work in Vitest (`src/lib/karaokeVideo.ts` imports the same folder).
- [ ] **Step 4:** `bun run test`. Commit `feat(playlists): match tracks to videos by title, artist and length`.

### Task 4: The edge function

**Files:** Create `supabase/functions/playlist-import/index.ts`, `supabase/functions/playlist-import/innertube.ts`. Modify `supabase/functions/youtube-search/index.ts`, `videoSearchParams.ts`: move `formatDuration` into `videoSearchParams.ts` as an export and import it back, no behaviour change.

- [ ] **Step 1: `innertube.ts`** with pure parsers and fixtures-based tests (save one trimmed response of each kind, 2 items, under `docs/benchmarks/playlist-probe/`):

```ts
import type { VideoCandidate } from './match.ts';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const TIMEOUT_MS = 8000;

// deno-lint-ignore no-explicit-any
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// YouTube nests results differently per layout, so collect a renderer wherever it is.
function collect(node: Json, key: string, out: Json[] = []): Json[] {
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) k === key ? out.push(v) : collect(v, key, out);
  }
  return out;
}

const seconds = (s?: string) => (s && /^\d+(:\d\d)+$/.test(s) ? s.split(':').reduce((a, b) => a * 60 + Number(b), 0) : 0);

export function parseMusicSongs(json: Json): VideoCandidate[] {
  return collect(json, 'musicResponsiveListItemRenderer')
    .map((item) => {
      const cols: string[][] = (item.flexColumns ?? []).map((c: Json) =>
        (c.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? []).map((r: Json) => String(r.text)));
      const info = cols[1] ?? [];
      return {
        videoId: String(item.playlistItemData?.videoId ?? ''),
        title: (cols[0] ?? []).join(''),
        channelTitle: info[0] ?? '',
        durationSec: seconds(info.find((x) => /^\d+(:\d\d)+$/.test(x))),
      };
    })
    .filter((v) => v.videoId && v.title);
}

export function parseVideos(json: Json): VideoCandidate[] {
  return collect(json, 'videoRenderer')
    .map((v) => ({
      videoId: String(v.videoId ?? ''),
      title: (v.title?.runs ?? []).map((r: Json) => r.text).join(''),
      channelTitle: String(v.ownerText?.runs?.[0]?.text ?? ''),
      durationSec: seconds(v.lengthText?.simpleText),
    }))
    .filter((v) => v.videoId && v.title && v.durationSec); // no length means a live stream
}

async function search(host: string, clientName: string, clientVersion: string, query: string, params: string): Promise<Json> {
  const res = await fetch(`https://${host}/youtubei/v1/search?prettyPrint=false`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    body: JSON.stringify({ context: { client: { clientName, clientVersion, hl: 'en', gl: 'TH' } }, query, params }),
  });
  if (!res.ok) throw new Error(`YouTube HTTP ${res.status}`);
  return await res.json();
}

/** YouTube Music, songs only: the studio recording, whose length matches the lyrics. */
export const searchSongs = async (query: string) =>
  parseMusicSongs(await search('music.youtube.com', 'WEB_REMIX', '1.20261215.01.00', query, 'EgWKAQIIAWoKEAkQBRAKEAMQBA=='));

/** Normal YouTube, videos only. */
export const searchVideos = async (query: string) =>
  parseVideos(await search('www.youtube.com', 'WEB', '2.20261215.00.00', query, 'EgIQAQ=='));
```

- [ ] **Step 2: `index.ts`.** Same CORS headers and `serve` import as `youtube-search`. Contract:

```
POST { url }                      -> { source, name, total, songs }   YouTube: finished songs
                                  or { source, name, total, tracks }  Spotify, Apple: tracks to match
POST { tracks (1..10), karaoke }  -> { songs: (YouTubeSearchResult | null)[] }  same order, null = no match
Expected problems answer 200 with { error }: 'unsupported_link' | 'not_found' | 'unavailable'
A malformed body answers 400.
```

`YouTubeSearchResult` is the shape in `src/types/karaoke.ts` (`videoId, title, channelTitle, channelId, thumbnail, duration`).

Rules:
- Validate: `url` is a string under 2048 characters; `tracks` is an array of 1 to 10 with string `title` and `artist` (cut to 200 characters) and a finite `durationSec`.
- Spotify: `https://open.spotify.com/embed/playlist/${id}`. Apple: `https://music.apple.com/${region}/playlist/${id}`; if that does not resolve without a name part, use `/playlist/x/${id}`. Browser User-Agent, 10 s timeout. 404 or no tracks: `not_found`. Other failures: `unavailable`.
- YouTube: `playlists.list?part=snippet&id=` for the name (no item: `not_found`), then `playlistItems.list?part=contentDetails&maxResults=50` for at most 2 pages, then the details step. `total` is `pageInfo.totalResults`.
- Details step, `videoDetails(ids: string[]): Promise<Map<string, YouTubeSearchResult>>`: `videos.list?part=contentDetails,snippet,status`, 50 ids a call, passed through `filterEmbeddableVideoDetails`, so blocked videos are missing from the map.
- Match step: for each track in parallel, `karaoke ? rankKaraoke(track, await searchVideos(`${title} ${artist} karaoke`)) : []`; when that is empty, `rankSongs(track, await searchSongs(`${title} ${artist}`))`. Use `Promise.allSettled`. If every search failed, answer `unavailable`. Then one `videoDetails` call for all candidates, and for each track the first candidate present in the map, else null.
- Never log the pasted link or titles at more than count level.

- [ ] **Step 3:** `bun run test`, and check the file parses: `bunx esbuild supabase/functions/playlist-import/index.ts --bundle --format=esm "--external:https://*" --outfile=/dev/null` (on Windows use a scratch file for the output). Commit `feat(playlists): playlist-import edge function`.

### Task 5: Import in the room

**Files:** Create `src/lib/playlistImport.ts`, `src/hooks/usePlaylistImport.ts`, `src/components/PlaylistImportStatus.tsx`. Modify `src/components/Playlists.tsx`, `src/hooks/usePlaylists.ts`, `src/lib/playlistStore.ts` and test, `src/components/SongSearch.tsx`, `src/pages/Room.tsx`.

- [ ] **Step 1: The import loop, pure and tested.** `src/lib/playlistImport.ts`:

```ts
export { parsePlaylistLink } from '../../supabase/functions/playlist-import/link';
import type { Song, YouTubeSearchResult } from '@/types/karaoke';

export const CHUNK = 10;

interface ImportTrack { title: string; artist: string; durationSec: number }
export interface ImportReply { error?: string; name?: string; total?: number; tracks?: ImportTrack[]; songs?: (YouTubeSearchResult | null)[] }
export type ImportCall = (body: object) => Promise<ImportReply>;

export interface ImportOptions {
  url: string;
  karaoke: boolean;
  userId: string;
  call: ImportCall;
  onStart: (name: string, count: number) => void;
  /** Called once per chunk, in playlist order. */
  onSongs: (songs: Song[], done: number) => void;
  signal: AbortSignal;
}
export interface ImportResult { name: string; songs: Song[]; missed: string[]; total: number }

const newId = () => globalThis.crypto?.randomUUID?.() ?? `song-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export const toSong = (v: YouTubeSearchResult, userId: string): Song => ({
  id: newId(), videoId: v.videoId, title: v.title, artist: v.channelTitle, thumbnail: v.thumbnail, duration: v.duration, addedBy: userId,
});

export async function importPlaylist(o: ImportOptions): Promise<ImportResult> {
  const ask = async (body: object) => {
    const reply = await o.call(body);
    o.signal.throwIfAborted();
    if (reply.error) throw new Error(reply.error);
    return reply;
  };
  const head = await ask({ url: o.url });
  const name = head.name || 'Playlist';
  const result: ImportResult = { name, songs: [], missed: [], total: head.total ?? 0 };
  const add = (found: (YouTubeSearchResult | null)[], done: number) => {
    const songs = found.filter((v): v is YouTubeSearchResult => !!v).map((v) => toSong(v, o.userId));
    result.songs.push(...songs);
    o.onSongs(songs, done);
  };

  if (head.songs) {
    o.onStart(name, head.songs.length);
    add(head.songs, head.songs.length);
    return result;
  }
  const tracks = head.tracks ?? [];
  o.onStart(name, tracks.length);
  for (let i = 0; i < tracks.length; i += CHUNK) {
    const chunk = tracks.slice(i, i + CHUNK);
    const { songs = [] } = await ask({ tracks: chunk, karaoke: o.karaoke });
    chunk.forEach((t, n) => { if (!songs[n]) result.missed.push(`${t.title} - ${t.artist}`); });
    add(songs, i + chunk.length);
  }
  return result;
}
```

Match how `SongSearch.tsx` builds a `Song` from a result today (read it first) and reuse the same field mapping. Tests with a fake `call`: 23 tracks give 3 match calls and songs in playlist order; a null becomes a `missed` entry; a YouTube reply with `songs` makes one call; `{ error: 'not_found' }` rejects with `not_found`; an abort between chunks rejects and `onSongs` is not called again; when the 2nd chunk fails the first 10 songs were already delivered.

- [ ] **Step 2: `usePlaylistImport({ karaoke, userId, onSongs, onDone })`** returns `{ state, start(url), cancel(), dismiss() }`:

```ts
export type ImportState =
  | { status: 'idle' }
  | { status: 'reading' }
  | { status: 'adding'; name: string; done: number; count: number }
  | { status: 'done'; name: string; added: number; missed: string[]; total: number }
  | { status: 'error'; message: string; added: number };
```

It keeps the latest `onSongs`/`onDone`/`karaoke` in refs, runs one import at a time (`start` is ignored while one runs), aborts on unmount, and calls `supabase.functions.invoke('playlist-import', { body })`. Messages: `unsupported_link` "That link is not a Spotify, YouTube or Apple Music playlist.", `not_found` "Couldn't open that playlist. Check that it is public.", everything else "Couldn't load the playlist. Try again.". Cancel keeps the songs already added and ends in `done`. Songs added before an error stay too; the count is shown.

- [ ] **Step 3: `PlaylistImportStatus`** shows the state in one compact block (`role="status"`): reading: spinner and "Reading playlist…"; adding: name, "12 of 50", a 4 px progress bar scaled with `transform`, Cancel; done: "Added 48 songs from {name}", "Undo", a close button, and when songs were missed a native `<details>` "2 songs not found" listing them; if `total` is larger than what was read, "Only the first 100 songs are imported."; error: the message and a close button. Nothing when idle.

- [ ] **Step 4: Playlists tab.** Rebuild the top of `Playlists.tsx` around the link:
  - First: label "Add a playlist", an input with placeholder "Paste a Spotify, YouTube or Apple Music link", and an "Add songs" button. Enter submits. Pasting a valid link starts the import at once (`onPaste`: read the text, and if `parsePlaylistLink` accepts it, `preventDefault` and start). Invalid text shows the `unsupported_link` message under the field.
  - Then "Saved on this device": the existing list with Load, Rename, Delete. Finished imports are saved here by name automatically; importing the same link again replaces that entry (new optional field `sourceUrl?: string` on `SavedPlaylist`, accepted by `isSavedPlaylist`; existing saved playlists must still load, add a test).
  - "Save current queue" becomes a single row under the list. The "Search playlists" field appears only with more than 5 saved playlists.
  - Empty state: "Playlists you add show up here."
  - `usePlaylists` moves up: `Room` calls it once and passes it down, and `create` reads `loadPlaylists()` instead of its closed-over list, so an import that finishes later never overwrites a newer change.
- [ ] **Step 5: Song search.** New optional prop `onPlaylistLink?: (url: string) => void`. First lines of `handleSearch` after the empty check: `if (onPlaylistLink && parsePlaylistLink(trimmedQuery)) { onPlaylistLink(trimmedQuery); setQuery(''); return; }`. This is how phones import: they have no Playlists tab. Touch nothing else in this file.
- [ ] **Step 6: `Room.tsx`**, additive hunks only:

```tsx
  // Imports finish later and in parts, so they always extend the queue as it is now.
  const appendSongs = useCallback((songs: Song[]) => {
    if (songs.length) updateQueue([...latestQueueRef.current.queue, ...songs]);
  }, [updateQueue]);
  const undoImport = (songs: Song[]) => {
    let { queue: q, playbackState: p } = latestQueueRef.current;
    for (const song of songs) {
      const next = removeSongFromQueue(q, p.currentSongIndex, song.id);
      if (next) { q = next.queue; p = { ...p, ...next.playback }; }
    }
    updateQueue(q);
    updatePlayback(p);
  };
```

`updatePlayback` stamps a new `lastUpdate`, so for undo pass only `currentSongIndex`, plus `currentTime` and `isPlaying` when the playing song was removed; otherwise the song would jump. Place these after `latestQueueRef`. Two chunks can arrive before React re-renders: update `latestQueueRef.current` inside `appendSongs` as well. Pass `onPlaylistLink={playlistImport.start}` to both `SongSearch`, render `<PlaylistImportStatus>` under each, and pass the saved playlists and `start` to `Playlists`. `karaoke` for matching is the same value `SongSearch` sends to search today: `karaokeFilterEnabled && !searchOriginals`. (Track B renames this; the coordinator resolves it at merge.)

- [ ] **Step 7:** `bun run test && bun run lint && bun run build`. Commit `feat(playlists): paste a playlist link to fill the queue`.

### Task 6: Prove it works

- [ ] A scratch script (not committed) that imports `link.ts`, `sources.ts`, `innertube.ts` and `match.ts` and runs the real chain without the Data API step: Spotify Top 50 Thailand (`37i9dQZEVXbMnz8KIWsvf9`) first 20 tracks and one Apple playlist first 10 tracks. Report matched/total and every wrong or missing song. Pass: at least 18 of 20 right. At most 10 requests at a time, no retry loops.
- [ ] Update `CLAUDE.md`: one paragraph under Architecture on playlist import (contract, why not `search.list`, client versions in `innertube.ts` may need a bump), and correct "no database table for rooms": the `room_state` table keeps the last queue. Commit `docs: playlist import`.
- [ ] Not by an agent: deploying `playlist-import` is the user's decision. After it is deployed, one real import from the site shows whether the three services answer Supabase's servers. If Spotify or Apple refuse, the error state says so and YouTube links still work through the Data API.

## Judge

Unit tests pass, the real-chain script reaches 18 of 20, and after deployment a 50-song Spotify playlist shows its first songs within 5 s.
