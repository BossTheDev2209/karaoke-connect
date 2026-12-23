import { describe, it, expect, vi, afterEach } from 'vitest';
import { lookupLrclib, lrclibSearchText, parseLrclibInput, plainestNames, typedNames } from './lrclib';

afterEach(() => vi.unstubAllGlobals());

describe('parseLrclibInput', () => {
  it.each([
    'https://lrclib.net/tracks/123',
    'lrclib.net/tracks/123?x=1',
    'https://lrclib.net/api/get/123',
  ])('reads the track id from %s', (url) => {
    expect(parseLrclibInput(url)).toEqual({ id: 123 });
  });
  it('turns a website search link into a search', () => {
    expect(parseLrclibInput('https://lrclib.net/search/grand%20escape')).toEqual({ q: 'grand escape' });
  });
  it('treats a bare number as a song name, not an id', () => {
    expect(parseLrclibInput(' 1999 ')).toEqual({ q: '1999' });
  });
  it('rejects empty input and unrecognised LRCLIB links', () => {
    expect(parseLrclibInput('   ')).toBeNull();
    expect(parseLrclibInput('https://lrclib.net/docs')).toBeNull();
  });
});

describe('lrclibSearchText', () => {
  it('drops karaoke noise, separators and the feat. credit', () => {
    expect(lrclibSearchText('(offvocal)RADWIMPS / グランドエスケープ feat.三浦透子　リアルカラオケ(Instrumental) ※リクエスト曲'))
      .toBe('RADWIMPS グランドエスケープ');
  });
  it('adds the artist for auto-generated Topic channels only', () => {
    expect(lrclibSearchText('Yellow', 'Coldplay - Topic')).toBe('Yellow Coldplay');
    expect(lrclibSearchText('Yellow', 'Sing King')).toBe('Yellow');
  });
});

describe('lookupLrclib', () => {
  const track = (id: number, synced: string | null, plain: string | null = 'x') =>
    ({ id, trackName: 't', artistName: 'a', syncedLyrics: synced, plainLyrics: plain });
  const stub = (status: number, body: unknown) => {
    const f = vi.fn(async (_url: string) => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal('fetch', f);
    return f;
  };

  it('searches, puts synced first and drops entries without lyrics', async () => {
    const f = stub(200, [track(1, null), track(2, null, null), track(3, '[00:01.00]x')]);
    expect((await lookupLrclib({ q: 'a b' })).map((t) => t.id)).toEqual([3, 1]);
    expect(f.mock.calls[0][0]).toBe('https://lrclib.net/api/search?q=a+b');
  });
  it('fetches one track by id', async () => {
    const f = stub(200, track(7, '[00:01.00]x'));
    expect((await lookupLrclib({ id: 7 })).map((t) => t.id)).toEqual([7]);
    expect(f.mock.calls[0][0]).toBe('https://lrclib.net/api/get/7');
  });
  it('returns nothing for an unknown id and throws on server errors', async () => {
    stub(404, {});
    expect(await lookupLrclib({ id: 7 })).toEqual([]);
    stub(500, {});
    await expect(lookupLrclib({ q: 'a' })).rejects.toThrow('500');
  });
});

describe('typedNames', () => {
  it.each([
    ['YOASOBI - Idol', 'Idol', 'YOASOBI'],
    ['Taylor Swift – Love Story', 'Love Story', 'Taylor Swift'],
    ['bodyslam แสงสุดท้าย', 'แสงสุดท้าย', 'bodyslam'],
  ])('splits %s', (text, title, artist) => expect(typedNames(text)).toEqual({ title, artist }));
  it.each(['Idol', 'Taylor Swift Love Story', 'A - B - C', ' - Idol', ''])('does not guess at "%s"', (text) => expect(typedNames(text)).toBeNull());
});

describe('plainestNames', () => {
  const track = (id: number, trackName: string, artistName: string) => ({ id, trackName, artistName });
  it('skips entries named after the video', () => {
    const song = track(3, 'アイドル', 'YOASOBI');
    expect(plainestNames([track(1, 'YOASOBI「アイドル」 Official Music Video', 'YOASOBI'), track(2, 'アイドル - YOASOBI', 'YOASOBI'), song])).toBe(song);
  });
  it('takes the first when none is clean', () => {
    const first = track(1, 'A - B', 'A');
    expect(plainestNames([first, track(2, 'B by A', 'A')])).toBe(first);
  });
});
