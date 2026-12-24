import { parseArtistTitle, sanitizeYouTubeMeta, scoreCandidate } from '../../supabase/functions/fetch-lyrics/lyricMatch';
import { describe, it, expect } from 'vitest';
import {
  msToLrcTag,
  lyricsPlusToLrc,
  lookupEitherOrder,
  preferApple,
  onlyWords,
  upgradeNames,
  paxsenixToLrc,
  lrcmuxToLrc,
  scoreLrclib,
  pickLrclib,
  type LrclibItem,
  withTimeout,
  runChain,
  type Fetcher,
} from '../../supabase/functions/fetch-lyrics/providers';
import lrclibGetIdol from '../../docs/benchmarks/lyrics-probe/lrclib-get-idol.json';
import lrclibGetIdolJa from '../../docs/benchmarks/lyrics-probe/lrclib-get-idol-ja.json';
import lrclibGetYellow from '../../docs/benchmarks/lyrics-probe/lrclib-get-yellow.json';
import lrclibSearchIdol from '../../docs/benchmarks/lyrics-probe/lrclib-search-q-idol.json';
import lrclibSearchYellow from '../../docs/benchmarks/lyrics-probe/lrclib-search-yellow.json';
import lyricsplus404 from '../../docs/benchmarks/lyrics-probe/lyricsplus-404.json';
import lyricsplusShape from '../../docs/benchmarks/lyrics-probe/lyricsplus-documented-shape.json';
import paxShape from '../../docs/benchmarks/lyrics-probe/paxsenix-applemusic-documented-shape.json';
import pax401 from '../../docs/benchmarks/lyrics-probe/paxsenix-401-key-required.json';
import lrcmuxWord from '../../docs/benchmarks/lyrics-probe/lrcmux-word.json';
import { parseSyncedLyrics } from './lrc';

describe('msToLrcTag', () => {
  it('formats ms as [mm:ss.xx]', () => {
    expect(msToLrcTag(0)).toBe('[00:00.00]');
    expect(msToLrcTag(62340)).toBe('[01:02.34]');
    expect(msToLrcTag(3_723_456)).toBe('[62:03.45]'); // minutes may exceed 59, centiseconds truncate
  });
  it('supports <> for word tags and clamps negatives', () => {
    expect(msToLrcTag(1400, '<>')).toBe('<00:01.40>');
    expect(msToLrcTag(-5)).toBe('[00:00.00]');
  });
});

describe('lyricsPlusToLrc', () => {
  it('converts line-timed lyrics', () => {
    const lrc = lyricsPlusToLrc({
      type: 'Line',
      lyrics: [{ time: 1000, duration: 500, text: 'a' }, { time: 2500, duration: 500, text: 'b' }],
    });
    expect(lrc).toBe('[00:01.00]a\n[00:02.50]b\n[00:03.00]');
  });
  it('keeps pauses: an empty line between lines, an empty tag inside one', () => {
    expect(lyricsPlusToLrc({
      type: 'Line',
      lyrics: [{ time: 1000, duration: 500, text: 'a' }, { time: 9000, text: 'b' }],
    })).toBe('[00:01.00]a\n[00:01.50]\n[00:09.00]b');
    const word = lyricsPlusToLrc({
      type: 'Word',
      lyrics: [{
        time: 1000, text: 'hi you',
        syllabus: [{ time: 1000, duration: 400, text: 'hi ' }, { time: 3000, duration: 500, text: 'you' }],
      }],
    })!;
    expect(word).toBe('[00:01.00]<00:01.00>hi <00:01.40><00:03.00>you<00:03.50>');
    expect(parseSyncedLyrics(word)[0]).toMatchObject({ text: 'hi you', end: 3.5, words: [{ end: 1.4 }, { end: 3.5 }] });
  });
  it('keeps lrcmux pauses the same way', () => {
    const words = [{ text: 'a ', start: 1000, end: 1400 }, { text: 'b', start: 3000, end: 3500 }];
    expect(lrcmuxToLrc({ lines: [{ text: 'a b', start: 1000, words }] })!.synced).toBe('[00:01.00]<00:01.00>a <00:01.40><00:03.00>b<00:03.50>');
    expect(lrcmuxToLrc({ lines: [{ text: 'a', start: 1000, end: 2000 }] })!.synced).toBe('[00:01.00]a\n[00:02.00]');
  });
  it('returns null for type None, empty, or the real 404 error body', () => {
    expect(lyricsPlusToLrc({ type: 'None', lyrics: [] })).toBeNull();
    expect(lyricsPlusToLrc(null)).toBeNull();
    expect(lyricsPlusToLrc(lyricsplus404 as never)).toBeNull();
  });
  it('builds word tags from syllabus for word-timed lyrics', () => {
    const lrc = lyricsPlusToLrc({
      type: 'Word',
      lyrics: [{
        time: 1000, duration: 900, text: 'hi you',
        syllabus: [{ time: 1000, duration: 400, text: 'hi ' }, { time: 1400, duration: 500, text: 'you' }],
      }],
    });
    expect(lrc).toBe('[00:01.00]<00:01.00>hi <00:01.40>you<00:01.90>');
  });
  it('fixture (documented shape): first line carries word tags and an end tag', () => {
    const syl = lyricsplusShape.lyrics[0].syllabus;
    const last = syl[syl.length - 1];
    const end = msToLrcTag(last.time + last.duration, '<>');
    expect(lyricsPlusToLrc(lyricsplusShape as never)?.split('\n')[0]).toBe(`[00:01.00]<00:01.00>la <00:01.40>la${end}`);
  });
});

describe('paxsenixToLrc', () => {
  it('fixture (documented shape): joins syllable parts into LRC lines', () => {
    expect(paxsenixToLrc(paxShape)).toBe('[00:01.00]la la\n[00:03.00]do re');
  });
  it('does not insert a space before continuation parts', () => {
    const r = { content: [{ timestamp: 500, text: [{ text: 'Hel', part: false }, { text: 'lo', part: true }, { text: 'world' }] }] };
    expect(paxsenixToLrc(r)).toBe('[00:00.50]Hello world');
  });
  it('returns null for the real 401 body, junk and empty content', () => {
    expect(paxsenixToLrc(pax401)).toBeNull();
    expect(paxsenixToLrc(null)).toBeNull();
    expect(paxsenixToLrc({ content: [] })).toBeNull();
    expect(paxsenixToLrc({ content: [{ timestamp: 1, text: [] }] })).toBeNull();
  });
});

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

describe('scoreLrclib / pickLrclib', () => {
  const a = { id: 1, syncedLyrics: null, plainLyrics: 'x', duration: 213 };
  const b = { id: 2, syncedLyrics: '[00:01.00]x', plainLyrics: 'x', duration: 240 };
  const c = { id: 3, syncedLyrics: '[00:01.00]x', plainLyrics: 'x', duration: 214 };
  it('prefers synced, then closest duration', () => {
    expect(pickLrclib([a, b, c], 213)?.id).toBe(3);
  });
  it('rejects synced results more than 10s off when duration is known', () => {
    expect(scoreLrclib(b, 213)).toBeLessThan(scoreLrclib(a, 213));
  });
  it('returns null for an empty list', () => {
    expect(pickLrclib([], 213)).toBeNull();
  });
  it('fixture lrclib-get: real records are synced with fractional-free durations', () => {
    for (const f of [lrclibGetIdol, lrclibGetIdolJa, lrclibGetYellow]) {
      expect(f.syncedLyrics.split('\n')[0]).toMatch(/^\[\d\d:\d\d\.\d\d\]/);
      expect(scoreLrclib(f, 213)).toBeGreaterThan(-1000);
    }
    expect(lrclibGetIdol.syncedLyrics.split('\n')[0]).toBe("[00:00.58] Couldn't beat her smile; it stirred up all the media");
    expect(lrclibGetIdolJa.syncedLyrics.split('\n')[0]).toBe('[00:00.87]無敵の笑顔で荒らすメディア');
  });
  it('fixture lrclib-search (Idol, 213s): picks the 213s synced cut over 214s and 226s', () => {
    const p = pickLrclib(lrclibSearchIdol, 213);
    expect(p?.duration).toBe(213);
    expect(p?.syncedLyrics).toBeTruthy();
  });
  it('fixture lrclib-search (Yellow, 269s): picks the closest synced cut (270s)', () => {
    expect(pickLrclib(lrclibSearchYellow, 269)?.duration).toBe(270);
  });
});

describe('withTimeout', () => {
  it('rejects with a timeout error after ms', async () => {
    await expect(withTimeout((_s) => new Promise(() => {}), 20)).rejects.toThrow(/timeout/i);
  });
  it('passes an abort signal that fires on timeout and resolves fast runs', async () => {
    let sig: AbortSignal | undefined;
    await expect(withTimeout(async (s) => { sig = s; return 7; }, 50)).resolves.toBe(7);
    await expect(withTimeout((s) => { sig = s; return new Promise(() => {}); }, 10)).rejects.toThrow();
    expect(sig?.aborted).toBe(true);
  });
  it('aborts when the outer signal aborts', async () => {
    const outer = new AbortController();
    const p = withTimeout(() => new Promise(() => {}), 1000, outer.signal);
    outer.abort();
    await expect(p).rejects.toThrow();
  });
});

describe('runChain', () => {
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const lrc = (s: string) => ({ synced: s, plain: null });
  const never: Fetcher = () => new Promise(() => {});
  const miss: Fetcher = async () => null;

  it('respects priority even when a lower-priority provider resolves first', async () => {
    const out = await runChain(['lyricsplus', 'apple', 'lrclib'], {
      lyricsplus: async () => { await delay(40); return lrc('LP'); },
      apple: async () => lrc('AP'),
      lrcmux: miss, lrclib: async () => lrc('LB'),
    }, 1000);
    expect(out.result?.source).toBe('lyricsplus');
    expect(out.attempts.map((a) => a.provider)).toEqual(['lyricsplus']);
  });
  it('falls through misses, errors and skips to the first synced hit', async () => {
    const out = await runChain(['lyricsplus', 'apple', 'lrclib'], {
      lyricsplus: async () => { throw new Error('HTTP 503'); },
      apple: async () => 'skipped',
      lrcmux: miss, lrclib: async () => lrc('LB'),
    }, 1000);
    expect(out.result?.source).toBe('lrclib');
    expect(out.attempts.map((a) => a.status)).toEqual(['error', 'skipped', 'hit']);
  });
  it('uses plain only after every synced attempt fails, earliest plain wins', async () => {
    const out = await runChain(['lyricsplus', 'apple', 'lrclib'], {
      lyricsplus: miss,
      apple: async () => ({ synced: null, plain: 'plain-apple' }),
      lrcmux: miss, lrclib: async () => ({ synced: null, plain: 'plain-lb' }),
    }, 1000);
    expect(out.result).toMatchObject({ source: 'apple', plain: 'plain-apple', synced: null });
    expect(out.attempts.map((a) => a.status)).toEqual(['miss', 'miss', 'miss']);
  });
  it('does not take plain from an earlier provider over a later synced hit', async () => {
    const out = await runChain(['apple', 'lrclib'], {
      lyricsplus: miss,
      apple: async () => ({ synced: null, plain: 'plain' }),
      lrcmux: miss, lrclib: async () => lrc('LB'),
    }, 1000);
    expect(out.result?.source).toBe('lrclib');
    expect(out.result?.synced).toBe('LB');
  });
  it('reports timeout and aborts the hung fetch signal', async () => {
    let sig: AbortSignal | undefined;
    const out = await runChain(['lyricsplus', 'lrclib'], {
      lyricsplus: (s) => { sig = s; return never(s); },
      apple: miss,
      lrcmux: miss, lrclib: async () => lrc('LB'),
    }, 20);
    expect(out.attempts.map((a) => a.status)).toEqual(['timeout', 'hit']);
    expect(sig?.aborted).toBe(true);
  });
  it('aborts lower-priority providers once a synced hit wins', async () => {
    let sig: AbortSignal | undefined;
    await runChain(['lyricsplus', 'lrclib'], {
      lyricsplus: async () => lrc('LP'),
      apple: miss,
      lrcmux: miss, lrclib: (s) => { sig = s; return never(s); },
    }, 1000);
    expect(sig?.aborted).toBe(true);
  });
  it('returns null result with all attempts when nothing hits', async () => {
    const out = await runChain(['apple', 'lrclib'], { lyricsplus: miss, apple: async () => 'skipped', lrcmux: miss, lrclib: miss }, 1000);
    expect(out.result).toBeNull();
    expect(out.attempts.map((a) => a.status)).toEqual(['skipped', 'miss']);
  });
});

describe('lookupEitherOrder', () => {
  // The upload is "Song - Artist" from an unrelated channel, so the first order is reversed.
  const guesses = parseArtistTitle('Shape of You - Ed Sheeran', '7clouds');
  const orders = [{ title: 'Ed Sheeran', artist: 'Shape of You' }, { title: 'Shape of You', artist: 'Ed Sheeran' }];
  const reply = (text: string, title?: string, artist?: string) =>
    ({ type: 'Line', metadata: { title, artist }, lyrics: [{ time: 1000, text }] });
  const cover = reply('cover', 'Shape of You (Ed Sheeran x  Cover Version)', 'Jason Gordon');
  const real = reply('real', 'Shape of You', 'Ed Sheeran');
  const run = async (replies: (ReturnType<typeof reply> | null | Error | 'hang')[], budgetMs = 5000) => {
    let calls = 0;
    const found = await lookupEitherOrder(orders, async () => {
      const r = replies[calls++];
      if (r instanceof Error) throw r;
      return r === 'hang' ? new Promise<null>(() => {}) : r;
    }, guesses, new AbortController().signal, budgetMs);
    return { text: found?.synced.replace(/^\[.*?\]/, '') ?? null, calls };
  };

  it('takes a matching first reply with one request', async () => {
    expect(await run([real])).toEqual({ text: 'real', calls: 1 });
  });
  it('takes a first reply without names', async () => {
    expect(await run([reply('bare')])).toEqual({ text: 'bare', calls: 1 });
  });
  it('replaces a cover with the verified swapped reply', async () => {
    expect(await run([cover, real])).toEqual({ text: 'real', calls: 2 });
  });
  it('keeps the first reply when the swap finds nothing or another wrong song', async () => {
    expect(await run([cover, null])).toEqual({ text: 'cover', calls: 2 });
    expect(await run([cover, cover])).toEqual({ text: 'cover', calls: 2 });
  });
  it('keeps the first reply when the swapped request fails or hangs', async () => {
    expect(await run([cover, new Error('HTTP 500')])).toEqual({ text: 'cover', calls: 2 });
    expect(await run([cover, 'hang'], 520)).toEqual({ text: 'cover', calls: 2 });
  });
  it('rejects a wrong song found only by the swapped order', async () => {
    expect(await run([null, cover])).toEqual({ text: null, calls: 2 });
  });
  it('still throws when there is nothing to fall back on', async () => {
    await expect(run([new Error('HTTP 500')])).rejects.toThrow('HTTP 500');
  });
});

describe('pickLrclib name match', () => {
  const guesses = parseArtistTitle('Coldplay - Yellow', 'Coldplay');
  const match = (c: LrclibItem) => Math.max(...guesses.map((g) => scoreCandidate(c, g)));
  const swapped = { id: 1, trackName: 'Coldplay', artistName: 'Yellow(MP3_160K)', duration: 269, syncedLyrics: 'x' };
  const right = { id: 2, trackName: 'Yellow', artistName: 'Coldplay', duration: 266, syncedLyrics: 'x' };
  it('prefers the correctly labelled entry without a duration', () => {
    expect(pickLrclib([swapped, right], undefined, match)?.id).toBe(2);
  });
  it('still prefers it when the mislabelled one is a few seconds closer', () => {
    expect(pickLrclib([swapped, right], 269, match)?.id).toBe(2);
  });
  it('still prefers synced over a better-named plain entry', () => {
    const plain = { ...right, syncedLyrics: null, plainLyrics: 'x' };
    expect(pickLrclib([plain, swapped], 269, match)?.id).toBe(1);
  });
});

describe('second look for word timing', () => {
  const line = { synced: '[00:01.00]a', plain: null, trackName: '晴天', artistName: '周杰倫' };
  it('asks only after an automatic answer without word timing that carries names', () => {
    expect(upgradeNames({}, line)).toEqual({ title: '晴天', artist: '周杰倫' });
    expect(upgradeNames({ provider: 'auto' }, { ...line, synced: null, plain: 'a' })).not.toBeNull();
    expect(upgradeNames({ provider: 'lrclib' }, line)).toBeNull();
    expect(upgradeNames({ query: { title: 'x' } }, line)).toBeNull();
    expect(upgradeNames({}, null)).toBeNull();
    expect(upgradeNames({}, { ...line, synced: '[00:01.00]<00:01.00>a' })).toBeNull();
    expect(upgradeNames({}, { ...line, artistName: '' })).toBeNull();
  });
  it('takes only a word-timed reply that fits', async () => {
    const signal = new AbortController().signal;
    const word = { ...line, synced: '[00:01.00]<00:01.00>a' };
    expect(await onlyWords(async () => line, () => true)(signal)).toBeNull();
    expect(await onlyWords(async () => word, () => false)(signal)).toBeNull();
    expect(await onlyWords(async () => word, () => true)(signal)).toBe(word);
  });
});

describe('singers and backing vocals from LyricsPlus', () => {
  const word = (time: number, duration: number, text: string, isBackground?: boolean) => ({ time, duration, text, isBackground });
  const line = (time: number, singer: string, ...syllabus: ReturnType<typeof word>[]) =>
    ({ time, text: syllabus.map((s) => s.text).join(''), syllabus, element: { singer } });

  it('numbers singers as they come in, with groups as everyone', () => {
    const lrc = lyricsPlusToLrc({
      type: 'Word',
      metadata: { agents: { voice9: { type: 'group', alias: 'v9' } } },
      lyrics: [line(1000, 'v2', word(1000, 100, 'a')), line(2000, 'v2', word(2000, 100, 'b')), line(3000, 'v1', word(3000, 100, 'c')),
        line(4000, 'v2000', word(4000, 100, 'd')), line(5000, 'v9', word(5000, 100, 'e'))],
    })!;
    expect(parseSyncedLyrics(lrc).map((l) => l.voice)).toEqual([1, 1, 2, 'all', 'all']);
    // Pages opened before this release read only timed lines, so every other line must stay as it was.
    expect(lrc.split('\n').filter((l) => !/^\[\d/.test(l))).toEqual(['[v:1]', '[v:2]', '[v:all]']);
  });
  it('says nothing about a song with one singer', () => {
    expect(lyricsPlusToLrc({ type: 'Word', lyrics: [line(1000, 'v1', word(1000, 100, 'a'))] })).not.toContain('[v:');
  });
  it('puts backing vocals in brackets and keeps both timings when they overlap', () => {
    const lrc = lyricsPlusToLrc({
      type: 'Word',
      lyrics: [line(1000, 'v1', word(1000, 900, 'stay'), word(1500, 300, 'oh ', true), word(1800, 400, 'yeah', true), word(2400, 300, 'now'))],
    })!;
    const [l] = parseSyncedLyrics(lrc);
    expect(l.text).toBe('stay (oh yeah) now');
    expect(l.words?.map((w) => [w.time, w.end])).toEqual([[1, 1.9], [1.5, undefined], [1.8, 2.2], [2.4, 2.7]]);
  });
  it('does not double brackets that are there already', () => {
    const lrc = lyricsPlusToLrc({ type: 'Word', lyrics: [line(1000, 'v1', word(1000, 100, 'a '), word(1200, 100, '(b)', true))] })!;
    expect(parseSyncedLyrics(lrc)[0].text).toBe('a (b)');
  });
});

describe('the Apple version, which names the singers', () => {
  const reply = (source: string, over: { total?: string; title?: string; type?: string; end?: number; singers?: boolean } = {}) => ({
    type: over.type ?? 'Word',
    metadata: {
      source, totalDuration: over.total ?? '4:11.668',
      ...(source === 'Apple' && { title: over.title ?? 'Die With A Smile', artist: 'Lady Gaga, Bruno Mars' }),
    },
    lyrics: ['v1', 'v2'].map((singer, i) => {
      const time = i ? (over.end ?? 244000) - 1000 : 1000;
      return { time, duration: 1000, text: source, syllabus: [{ time, duration: 1000, text: source }], element: over.singers === false ? undefined : { singer } };
    }),
  });
  const guesses = parseArtistTitle('Lady Gaga - Die With A Smile', 'Lady Gaga');
  const asked = { title: 'Die With A Smile', artist: 'Lady Gaga' };
  const first = reply('QQ Music', { end: 102000, singers: false });
  const found = { synced: lyricsPlusToLrc(first)!, asked, reply: first };
  const run = async (apple: ReturnType<typeof reply> | null | Error | 'hang', duration: number | undefined = 252, from = found) => {
    let calls = 0;
    const synced = await preferApple(from, async () => {
      calls++;
      if (apple instanceof Error) throw apple;
      return apple === 'hang' ? new Promise<null>(() => {}) : apple;
    }, guesses, duration, new AbortController().signal, 20);
    return { apple: synced !== from.synced, calls };
  };

  it('takes it when the song and length fit', async () => {
    expect(await run(reply('Apple'))).toEqual({ apple: true, calls: 1 });
  });
  it('asks nothing when the first answer is from Apple', async () => {
    const own = reply('Apple');
    expect(await run(reply('Apple'), 252, { synced: lyricsPlusToLrc(own)!, asked, reply: own })).toEqual({ apple: false, calls: 0 });
  });
  it('keeps the first answer on a miss, a failure or a slow reply', async () => {
    for (const r of [null, new Error('HTTP 429'), 'hang' as const]) expect((await run(r)).apple).toBe(false);
  });
  it('refuses another source, another song and line timing for word timing', async () => {
    for (const r of [reply('Deezer'), reply('Apple', { title: 'Poker Face' }), reply('Apple', { type: 'Line' })]) {
      expect((await run(r)).apple).toBe(false);
    }
  });
  it('refuses another cut, unless its last line falls where the first one does', async () => {
    expect((await run(reply('Apple', { total: '5:40.000' }))).apple).toBe(false);
    expect((await run(reply('Apple', { end: 103000 }), 300)).apple).toBe(true);
    expect((await run(reply('Apple'), 0)).apple).toBe(false);
  });
});

describe('a title containing "with"', () => {
  it('is asked for whole', () => {
    for (const title of ['Die With A Smile', 'Stay With Me']) expect(sanitizeYouTubeMeta(title, 'Someone', '4:12').title).toBe(title);
  });
});
