import { describe, expect, it } from 'vitest';
import { canRomanize, isThaiSong, romanizeSong, spacedChunks, timeChunks } from './romanChunks';
import { lineViews, lyricGroup, resolveView, storedView, viewKey, type LyricGroup } from './lyricViews';

const words = [{ text: 'กขกข', time: 10, end: 12 }, { text: 'คง', time: 20, end: 21 }];
const at = (from: number, to: number) => ({ text: 'x', from, to });

describe('timeChunks', () => {
  it('follows the words of the original line, pauses included', () => {
    const out = timeChunks([at(0, 2 / 6), at(2 / 6, 4 / 6), at(4 / 6, 1)], words);
    expect(out.map((c) => [c.time, c.end])).toEqual([[10, 11], [11, 12], [20, 21]]);
  });
  it('is empty without word timing', () => expect(timeChunks([at(0, 1)], [])).toEqual([]));
});

describe('spacedChunks', () => {
  it('shares the line by length and keeps the text', () => {
    const chunks = spacedChunks('ab cdefg');
    expect(chunks.map((c) => c.text).join('')).toBe('ab cdefg');
    expect(chunks[0].to).toBeCloseTo(3 / 8);
    expect(chunks[1].to).toBe(1);
  });
});

describe('song', () => {
  const lines = (...texts: string[]) => texts.map((text) => ({ time: 0, text }));
  it('knows what can be romanized', () => {
    expect(canRomanize(lines('hello'))).toBe(false);
    expect(isThaiSong(lines('hello', 'รัก'))).toBe(true);
  });
  it('romanizes a song once for every view', async () => {
    const lyrics = lines('รัก', '한국', 'hello');
    expect(romanizeSong(lyrics)).toBe(romanizeSong(lyrics));
    const map = await romanizeSong(lyrics);
    expect(map['รัก'][0].text).toBe('RAK');
    expect(map['한국'].map((c) => c.text).join('')).toBe('hanguk');
    expect(map.hello).toBeUndefined();
  });
});

describe('lineViews', () => {
  const line = { time: 0, text: 'รัก', words: [{ time: 0, end: 2, text: 'รัก' }] };
  const chunks = [{ text: 'RAK', from: 0, to: 1 }];
  it('orders main and second line by the choice', () => {
    expect(lineViews(line, undefined, chunks, 'original').map((l) => l?.text)).toEqual(['รัก']);
    expect(lineViews(line, undefined, chunks, 'both').map((l) => l?.text)).toEqual(['รัก', 'RAK']);
    const [main, sub] = lineViews(line, undefined, chunks, 'romanized');
    expect([main.text, sub?.text]).toEqual(['RAK', 'รัก']);
    expect(main.words).toEqual([{ text: 'RAK', time: 0, end: 2 }]);
  });
  it.each([['ねこ', 'neko'], ['你好', 'nǐ hǎo'], ['한국', 'hanguk']])('shows only the timed reading for %s', (text, reading) => {
    const source = { time: 0, text, words: [{ time: 0, end: 2, text }] };
    const lines = lineViews(source, undefined, spacedChunks(reading), 'romanizedOnly');
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe(reading);
    expect(lines[0].words.at(-1)?.end).toBe(2);
  });
  it('stores the reading-only preference for foreign lyrics and keeps Latin lines', () => {
    expect(storedView('foreign', () => 'romanizedOnly')).toBe('romanizedOnly');
    expect(storedView('thai', () => 'romanizedOnly')).toBeNull();
    expect(lineViews({ time: 0, text: 'hello' }, undefined, undefined, 'romanizedOnly')[0].text).toBe('hello');
  });
  it('shows the original when a line cannot be romanized', () => {
    expect(lineViews(line, undefined, undefined, 'romanized')).toHaveLength(1);
  });
  it('keeps one choice for Thai and one for the rest', () => {
    const store: Record<string, string> = {};
    const view = (group: LyricGroup) => resolveView(storedView(group, (k) => store[k] ?? null), group);
    expect([view('thai'), view('foreign')]).toEqual(['original', 'both']);
    store[viewKey('foreign')] = 'romanized'; // chosen on a Japanese song
    expect([view('thai'), view('foreign')]).toEqual(['original', 'romanized']);
  });
  it('counts the old single choice for other scripts only', () => {
    const old = (k: string) => (k === 'kc:lyric-view' ? 'romanized' : null);
    expect(storedView('foreign', old)).toBe('romanized');
    expect(storedView('thai', old)).toBeNull();
    expect(lyricGroup([{ time: 0, text: 'รัก' }])).toBe('thai');
    expect(lyricGroup([{ time: 0, text: '한국' }])).toBe('foreign');
  });
});
