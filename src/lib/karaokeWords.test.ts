import { describe, expect, it } from 'vitest';
import { timedWords, wordProgress } from './karaokeWords';

describe('timedWords', () => {
  it('ends each word where the next starts, and the last at its own end', () => {
    const words = timedWords({ time: 1, text: 'hi you', words: [{ time: 1, text: 'hi ' }, { time: 1.4, text: 'you', end: 1.9 }] });
    expect(words).toEqual([{ text: 'hi ', time: 1, end: 1.4 }, { text: 'you', time: 1.4, end: 1.9 }]);
  });
  it('caps a last word that has no end', () => {
    const line = { time: 1, text: 'a', words: [{ time: 1, text: 'a' }] };
    expect(timedWords(line, 30)[0].end).toBe(2.5);
    expect(timedWords(line, 1.6)[0].end).toBe(1.6);
  });
  it('splits a long Thai phrase into words that share its time and lose no text', () => {
    const text = 'เหลือเพียงกลิ่นหัวใจ';
    const words = timedWords({ time: 10, text, words: [{ time: 10, text, end: 12 }] });
    expect(words.length).toBeGreaterThan(1);
    expect(words.map((w) => w.text).join('')).toBe(text);
    expect(words[0].time).toBe(10);
    expect(words[words.length - 1].end).toBeCloseTo(12, 5);
    words.slice(1).forEach((w, i) => expect(w.time).toBeCloseTo(words[i].end, 5));
  });
  it('is empty for a line without word timing', () => {
    expect(timedWords({ time: 1, text: 'a' })).toEqual([]);
  });
});

describe('wordProgress', () => {
  it('goes from 0 to 1 across the word', () => {
    const w = { text: 'a', time: 1, end: 2 };
    expect([0.5, 1.5, 3].map((t) => wordProgress(w, t))).toEqual([0, 0.5, 1]);
  });
});
