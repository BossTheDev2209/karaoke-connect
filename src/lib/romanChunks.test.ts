import { describe, expect, it } from 'vitest';
import { canRomanize, isThaiSong, romanizeSong, spacedChunks, timeChunks } from './romanChunks';
import { lineViews, resolveView } from './lyricViews';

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
  it('shows the original when a line cannot be romanized', () => {
    expect(lineViews(line, undefined, undefined, 'romanized')).toHaveLength(1);
  });
  it('keeps Thai original only until someone chooses', () => {
    expect(resolveView(null, true)).toBe('original');
    expect(resolveView(null, false)).toBe('both');
    expect(resolveView('both', true)).toBe('both');
  });
});
