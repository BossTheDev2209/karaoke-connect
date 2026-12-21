# Track A: Word-Synced Lyrics Data Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every song that has word timing anywhere reaches the client with correct word starts, word ends and unbroken Thai/Japanese text.

**Architecture:** Providers convert to enhanced LRC (`[line]<word>text<word>text<end>`), the client parser turns that into `LyricLine.words`. This track changes data only; drawing the words is Track B.

**Tech Stack:** Supabase edge function (Deno), TypeScript, Vitest.

---

## Facts measured on 2026-12-22

| Source | Result over 16 Thai songs |
|---|---|
| LyricsPlus (`lyricsplus.binimum.org`), 404 for everything in November | 10 real per-syllable, 5 phrase-level, 1 miss. 8 of 8 non-Thai songs word-timed. Answers in about 0.25 s, but returned 500/525/timeouts for several minutes after a burst |
| lrcmux (`api.lrcmux.dev`), the useful source inside github.com/Wilooper/Lyrica | Mostly phrase-level Thai from KuGou, 1 miss, 3 of 19 requests refused with 503 "rate limited". No key. Returns the matched title and artist, so a wrong song can be rejected |
| Lyrica itself | A Python server we would have to host. Its other sources are ones we have or are line-only. Not used; we call lrcmux directly |
| LRCLIB | Line-level for these songs |

Bugs found on the way:
- `parseSyncedLyrics` trims each word and joins with a space, so Thai becomes `ลม อ่อน พัด`.
- `ซ่อนกลิ่น - PALMY「Official Audio」` is parsed as title `PALMY Official Audio`, artist `ซ่อนกลิ่น`. "Song - Artist「Official MV」" is the usual GMM Grammy format.
- Line-only results cached for 30 days hide word timing that is available now.

## File ownership

Only this track edits: `supabase/functions/fetch-lyrics/*`, `src/lib/lrc.ts`, `src/lib/lyricsCache.ts`, `src/hooks/useLyricsPreload.ts`, `src/components/LyricsSearchPopover.tsx`, `src/types/karaoke.ts` (the `LyricWord` interface only), and the tests of those files. Do not touch `Room.tsx`, `LyricsDisplay.tsx`, `SingLyrics.tsx`.

Track B makes the identical `LyricWord` edit. Copy it character for character so git merges it cleanly.

### Task 1: Parser keeps text intact and reads word ends

**Files:** Modify `src/types/karaoke.ts`, `src/lib/lrc.ts`. Test `src/lib/lrc.test.ts`.

- [ ] **Step 1: Failing tests.** In `lrc.test.ts` change the enhanced-LRC expectation from `["hel", "lo", "world"]` to `["hel ", "lo ", "world"]` and add:

```ts
  it("does not put spaces between Thai syllables", () => {
    const [line] = parseSyncedLyrics("[00:23.75]<00:23.75>ลม<00:24.22>อ่อน<00:25.69>มา <00:26.38>น้ำ<00:26.95>ตา");
    expect(line.text).toBe("ลมอ่อนมา น้ำตา");
  });

  it("reads a trailing tag as the end of the last word", () => {
    const [line] = parseSyncedLyrics("[00:01.00]<00:01.00>hi <00:01.40>you<00:01.90>");
    expect(line.text).toBe("hi you");
    expect(line.words).toEqual([{ time: 1, text: "hi " }, { time: 1.4, text: "you", end: 1.9 }]);
  });
```

- [ ] **Step 2:** Run `bun run test src/lib/lrc.test.ts`. Expected: 3 failures.

- [ ] **Step 3: Implement.** In `src/types/karaoke.ts`:

```ts
export interface LyricWord {
  time: number;
  /** Raw text, including the space after it when there is one. */
  text: string;
  end?: number;
}
```

In `lrc.ts` replace the loop and the join:

```ts
      for (let i = 1; i < parts.length; i += 4) {
        const wTime = toSeconds(+parts[i], +parts[i + 1], +parts[i + 2]);
        const text = parts[i + 3] ?? "";
        if (text.trim()) words.push({ time: wTime, text: words.length ? text : text.trimStart() });
        else if (words.length) words[words.length - 1].end = wTime; // a tag with no text closes the word before it
      }
      const text = words.map((w) => w.text).join("").trim();
```

- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit `fix(lyrics): keep Thai and Japanese words joined, read word ends`.

### Task 2: LyricsPlus sends the end of each line

**Files:** Modify `supabase/functions/fetch-lyrics/providers.ts`. Test `src/lib/lyricsProviders.test.ts`.

- [ ] **Step 1: Failing tests.** Update the two word expectations: `'[00:01.00]<00:01.00>hi <00:01.40>you<00:01.90>'`, and for the fixture test compute the last tag from the last syllable (`time + duration`) of line 1 in `docs/benchmarks/lyrics-probe/lyricsplus-documented-shape.json`.
- [ ] **Step 2:** Run `bun run test src/lib/lyricsProviders.test.ts`. Expected: 2 failures.
- [ ] **Step 3: Implement** in `lyricsPlusToLrc`, replacing the `words` expression:

```ts
      if (r.type !== 'Word' || !l.syllabus?.length) return `${msToLrcTag(l.time)}${l.text.trim()}`;
      const last = l.syllabus[l.syllabus.length - 1];
      const end = last.duration ? msToLrcTag(last.time + last.duration, '<>') : '';
      return `${msToLrcTag(l.time)}${l.syllabus.map((w) => `${msToLrcTag(w.time, '<>')}${w.text}`).join('')}${end}`;
```

Also replace the comment above the function that says the live API returned 404: it now says `// Shape verified live on 2026-12-22.`
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit `feat(lyrics): send word end times`.

### Task 3: "Song - Artist「Official MV」" titles

**Files:** Modify `supabase/functions/fetch-lyrics/lyricMatch.ts`, `supabase/functions/fetch-lyrics/index.ts`. Test `src/lib/lyricMatch.test.ts`.

- [ ] **Step 1: Failing test** in the `sanitizeYouTubeMeta` block:

```ts
  it('drops 「Official Audio」 but keeps a title in 「」', () => {
    expect(sanitizeYouTubeMeta('ซ่อนกลิ่น - PALMY「Official Audio」', 'Genierock', '4:12')).toMatchObject({
      artist: 'ซ่อนกลิ่น',
      title: 'PALMY',
    });
    expect(sanitizeYouTubeMeta('PALMY「Official MV」', '').title).toBe('PALMY');
    expect(sanitizeYouTubeMeta('YOASOBI「アイドル」 Official Music Video', 'Ayase / YOASOBI').title).toBe('アイドル');
  });
```

The names are still swapped after cleaning: nothing in the title says which side is the artist. Step 3 therefore asks providers in both orders.

- [ ] **Step 2:** Run `bun run test src/lib/lyricMatch.test.ts`. Expected: 1 failure.
- [ ] **Step 3: Implement.** In `lyricMatch.ts`:

```ts
// 「Official MV」 and friends: label tags in Japanese brackets, common on Thai uploads. 「Song」 itself stays.
const BRACKET_LABEL = /[『「][^』」]*\b(?:official|audio|mv|lyrics?|teaser|visualizer)\b[^』」]*[』」]/gi;
```

Add `.replace(BRACKET_LABEL, ' ')` as the first replacement in `cleanText`, and in `sanitizeYouTubeMeta` change `noTags` to `(rawTitle || '').replace(/【[^】]*】/g, ' ').replace(BRACKET_LABEL, ' ')`.

In `index.ts`, next to `Meta`:

```ts
// "Song - Artist" and "Artist - Song" look alike, so ask in both orders.
const bothOrders = (meta: Meta): Meta[] =>
  meta.artist ? [meta, { ...meta, title: meta.artist, artist: meta.title }] : [meta];
```

and make `fetchLyricsPlus` loop:

```ts
const fetchLyricsPlus = (meta: Meta): Fetcher => async (signal) => {
  for (const m of bothOrders(meta)) {
    const u = new URL(LYRICSPLUS_API);
    u.searchParams.set('title', m.title);
    if (m.artist) u.searchParams.set('artist', m.artist);
    if (m.duration) u.searchParams.set('duration', String(m.duration));
    const r = await getJson(u.toString(), { signal, headers: { 'User-Agent': 'KaraokeConnect/1.0' } });
    const synced = lyricsPlusToLrc(r as never);
    if (synced) return { synced, plain: null, trackName: m.title, artistName: m.artist };
  }
  return null;
};
```

- [ ] **Step 4:** Run `bun run test`. Expected: PASS, all files.
- [ ] **Step 5:** Commit `fix(lyrics): find songs titled "Song - Artist「Official MV」"`.

### Task 4: lrcmux provider

**Files:** Modify `providers.ts`, `index.ts` in `supabase/functions/fetch-lyrics/`, `src/components/LyricsSearchPopover.tsx`. Create `docs/benchmarks/lyrics-probe/lrcmux-word.json`. Test `src/lib/lyricsProviders.test.ts`.

- [ ] **Step 1: Fixture.** Save a real response, cut to 3 lines, as `docs/benchmarks/lyrics-probe/lrcmux-word.json`:

`curl -G "https://api.lrcmux.dev/get" --data-urlencode "title=ซ่อนกลิ่น" --data-urlencode "artist=Palmy" --data-urlencode "format=json" --data-urlencode "level=word"`

Shape: `{ track: { title, artist, duration }, meta: { level: "word"|"line"|"none", source: { id } }, lines: [{ text, start, end, words?: [{ text, start, end }] }] }`, times in ms.

- [ ] **Step 2: Failing tests**

```ts
describe('lrcmuxToLrc', () => {
  const line = { text: 'hi you', start: 1000, end: 1900, words: [{ text: 'hi ', start: 1000, end: 1400 }, { text: 'you', start: 1400, end: 1900 }] };
  it('converts word timing', () => {
    expect(lrcmuxToLrc({ meta: { level: 'word' }, lines: [line] })).toEqual({
      synced: '[00:01.00]<00:01.00>hi <00:01.40>you<00:01.90>', plain: null,
    });
  });
  it('converts line timing', () => {
    expect(lrcmuxToLrc({ meta: { level: 'line' }, lines: [{ text: 'a', start: 1000 }] })).toEqual({ synced: '[00:01.00]a', plain: null });
  });
  it('returns plain text when nothing is timed, null when empty', () => {
    expect(lrcmuxToLrc({ meta: { level: 'none' }, lines: [{ text: 'a' }, { text: 'b' }] })).toEqual({ synced: null, plain: 'a\nb' });
    expect(lrcmuxToLrc({ lines: [] })).toBeNull();
    expect(lrcmuxToLrc(null)).toBeNull();
  });
  it('fixture: Thai lines keep their text', () => {
    const lrc = lrcmuxToLrc(lrcmuxWord as never)!.synced!;
    expect(parseSyncedLyrics(lrc)[0].text).toBe(lrcmuxWord.lines[0].text.trim());
  });
});
```

Import `parseSyncedLyrics` from `./lrc` and the fixture as `lrcmuxWord`.

- [ ] **Step 3: Implement** in `providers.ts` (and add `'lrcmux'` to `ProviderId`):

```ts
interface MuxWord { text: string; start: number; end?: number }
interface MuxLine { text?: string; start?: number | null; words?: MuxWord[] | null }
export interface LrcmuxResponse {
  track?: { title?: string; artist?: string; duration?: number };
  meta?: { level?: string };
  lines?: MuxLine[];
}

// Shape verified live on 2026-12-22.
export function lrcmuxToLrc(r: LrcmuxResponse | null | undefined): { synced: string | null; plain: string | null } | null {
  const lines = (r?.lines ?? []).filter((l) => (l.text ?? '').trim());
  if (!lines.length) return null;
  if (!lines.every((l) => Number.isFinite(l.start))) return { synced: null, plain: lines.map((l) => l.text!.trim()).join('\n') };
  const synced = lines.map((l) => {
    const tag = msToLrcTag(l.start as number);
    if (!l.words?.length) return `${tag}${l.text!.trim()}`;
    const end = l.words[l.words.length - 1].end;
    return `${tag}${l.words.map((w) => `${msToLrcTag(w.start, '<>')}${w.text}`).join('')}${end ? msToLrcTag(end, '<>') : ''}`;
  });
  return { synced: synced.join('\n'), plain: null };
}
```

In `index.ts` add the fetcher and register it. The order becomes `['lyricsplus', 'apple', 'lrcmux', 'lrclib']`:

```ts
const LRCMUX_API = 'https://api.lrcmux.dev/get';

const fetchLrcmux = (meta: Meta, guesses: Query[], rawTitle: string): Fetcher => async (signal) => {
  for (const m of bothOrders(meta)) {
    const u = new URL(LRCMUX_API);
    u.searchParams.set('title', m.title);
    if (m.artist) u.searchParams.set('artist', m.artist);
    u.searchParams.set('format', 'json');
    u.searchParams.set('level', 'word');
    const r = (await getJson(u.toString(), { signal, headers: { 'User-Agent': 'KaraokeConnect/1.0' } })) as LrcmuxResponse | null;
    const lrc = lrcmuxToLrc(r);
    if (!lrc) continue;
    // It names the song it matched, so a different song or a translated version is dropped here.
    const found = { trackName: r!.track?.title, artistName: r!.track?.artist, syncedLyrics: lrc.synced };
    if (!pickBest([found], [...guesses, { title: m.title, artist: m.artist }])) continue;
    if (!langFits(rawTitle, lrc.synced || lrc.plain)) continue;
    return { ...lrc, trackName: found.trackName, artistName: found.artistName };
  }
  return null;
};
```

In `LyricsSearchPopover.tsx` add `{ value: 'lrcmux', label: 'lrcmux' }` before LRCLIB. (`LyricsDisplay.tsx` belongs to Track B, which adds the label there.) Add `lrcmux` to the fetcher records in the `runChain` tests only where TypeScript in the editor asks for it: `lrcmux: miss`.

- [ ] **Step 4:** Run `bun run test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(lyrics): lrcmux as the provider between Apple Music and LRCLIB`.

### Task 5: Cached line-only lyrics get a second chance

**Files:** Modify `src/lib/lyricsCache.ts`, `src/hooks/useLyricsPreload.ts`. Test `src/lib/lyricsCache.test.ts`.

- [ ] **Step 1: Failing tests** (use the file's `lyrics()` and `createStorage()` helpers; `writeLyricsCache` adds `v: 2`, so write old entries with `storage.setItem(entryKey(id), JSON.stringify(...))`):

```ts
describe('word timing upgrade', () => {
  const put = (s: TestStorage, value: object) => s.setItem(entryKey('a'), JSON.stringify(value));
  it('drops an old line-only entry so it is looked up again', () => {
    const s = createStorage();
    put(s, lyrics(NOW));
    expect(readLyricsCache('a', NOW, asStorage(s))).toBeNull();
  });
  it('keeps old entries that have word timing or were picked by hand', () => {
    const s = createStorage();
    put(s, lyrics(NOW, { syncedLyrics: '[00:01.00]<00:01.00>hi' }));
    expect(readLyricsCache('a', NOW, asStorage(s))).not.toBeNull();
    put(s, lyrics(NOW, { override: { provider: 'lrclib' } }));
    expect(readLyricsCache('a', NOW, asStorage(s))).not.toBeNull();
  });
  it('keeps a provisional entry for one day only', () => {
    const s = createStorage();
    writeLyricsCache('a', lyrics(NOW, { provisional: true }), asStorage(s));
    expect(readLyricsCache('a', NOW + DAY - 1, asStorage(s))).not.toBeNull();
    expect(readLyricsCache('a', NOW + DAY + 1, asStorage(s))).toBeNull();
  });
});
```

Existing tests that seed raw entries without `v` need `v: 2` in the seeded JSON. Change the seed, never the assertion.

- [ ] **Step 2:** Run `bun run test src/lib/lyricsCache.test.ts`. Expected: the new tests fail.
- [ ] **Step 3: Implement.** Add to `CachedLyrics`: `/** Written since word timing exists. */ v?: 2;` and `/** A better source was down, so look again tomorrow. */ provisional?: boolean;`. In `isExpired`:

```ts
  const lineOnly = !!value.syncedLyrics && !value.syncedLyrics.includes('<');
  if (value.v !== 2 && lineOnly && !value.override) return true;
  const notFound = value.syncedLyrics === null && value.plainLyrics === null;
  return (notFound || !!value.provisional) && age > LYRICS_NOT_FOUND_TTL_MS;
```

In `writeLyricsCache`: `const payload = JSON.stringify({ ...value, v: 2 });`.

In `loadLyrics` (`useLyricsPreload.ts`) compute `providerDown` once and use it for both rules:

```ts
  const providerDown = (data?.attempts ?? []).some((a: { status: string }) => a.status === 'error' || a.status === 'timeout');
  const transientMiss = !data?.syncedLyrics && !data?.plainLyrics && providerDown;
```

and pass `provisional: (providerDown && !data?.syncedLyrics?.includes('<')) || undefined` to `writeLyricsCache`.

- [ ] **Step 4:** Run `bun run test` and `bun run lint`. Expected: tests PASS, no new lint errors against the base commit.
- [ ] **Step 5:** Commit `fix(lyrics): look again for word timing instead of keeping line-only results`.

### Task 6: Docs

- [ ] Update `docs/benchmarks/lyrics-probe/README.md`: LyricsPlus row (works, word level, flaky under bursts), a new lrcmux row, date 2026-12-22. Update the provider order in the "Lyrics pipeline" section of `CLAUDE.md`. Commit `docs: lyric provider findings`.

## Judge

`bun run test` passes, and a script in the scratchpad (not committed) that imports `providers.ts` and `lrc.ts` and calls the live APIs for these 4 songs prints joined Thai text with word counts: ซ่อนกลิ่น/PALMY, แสงสุดท้าย/Bodyslam, ข้างกัน/Three Man Down, アイドル/YOASOBI. One request at a time; if a service is down, say so instead of retrying in a loop. Deploying the function is the user's decision: do not deploy.
