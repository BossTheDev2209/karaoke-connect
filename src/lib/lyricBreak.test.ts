import { describe, it, expect } from 'vitest';
import { introSkip, leadIndex, lineCountdown, LINE_LEAD_SEC, lyricPhase } from './lyricBreak';
import { parseSyncedLyrics } from './lrc';

const at = (lrc: string, time: number) => {
  const lines = parseSyncedLyrics(lrc);
  const index = lines.filter((l) => time >= l.time).length - 1;
  return lyricPhase(lines, index, time);
};

// The dots are full when the next line appears, a little before it is sung.
const half = (from: number, to: number) => (from + to - LINE_LEAD_SEC) / 2;

describe('lyricPhase', () => {
  const blank = '[00:00.00]\n[00:10.00]aa\n[00:13.00]\n[00:14.00]\n[00:23.00]bb\n[00:26.00]';

  it('fills through a long intro, not a short one', () => {
    expect(at(blank, half(0, 10))).toEqual({ kind: 'break', progress: expect.closeTo(0.5) });
    expect(at('[00:02.00]aa', 1)).toEqual({ kind: 'line' });
  });
  it('breaks from the first blank line to the next line', () => {
    expect(at(blank, 12.9)).toEqual({ kind: 'line' });
    expect(at(blank, 13)).toEqual({ kind: 'break', progress: 0 });
    expect(at(blank, half(13, 23))).toEqual({ kind: 'break', progress: expect.closeTo(0.5) });
    expect(at(blank, 23)).toEqual({ kind: 'line' });
  });
  it('clears the last line after its known end only', () => {
    expect(at(blank, 25.9)).toEqual({ kind: 'line' });
    expect(at(blank, 26)).toEqual({ kind: 'over' });
    expect(at('[00:01.00]aa', 500)).toEqual({ kind: 'line' });
  });
  it('ignores a gap under the threshold', () => {
    expect(at('[00:01.00]aa\n[00:03.00]\n[00:06.90]bb', 5)).toEqual({ kind: 'line' });
  });
  it('uses the last word end', () => {
    const words = '[00:01.00]<00:01.00>ลม <00:01.50>มา<00:02.00>\n[00:12.00]bb';
    expect(at(words, 1.9)).toEqual({ kind: 'line' });
    expect(at(words, half(2, 12))).toEqual({ kind: 'break', progress: expect.closeTo(0.5) });
  });
  it('guesses an end only for clearly long gaps', () => {
    expect(at('[00:00.00]aa\n[00:11.90]bb', 11)).toEqual({ kind: 'line' });
    expect(at('[00:00.00]aa\n[00:20.00]bb', 7.9)).toEqual({ kind: 'line' });
    expect(at('[00:00.00]aa\n[00:20.00]bb', half(8, 20))).toEqual({ kind: 'break', progress: expect.closeTo(0.5) });
  });
  it('gives a long unspaced Thai line more time', () => {
    const long = `[00:00.00]${'กา'.repeat(20)}\n[00:19.00]bb`;
    expect(at(long, 15)).toEqual({ kind: 'line' });
  });
});

describe('lineCountdown', () => {
  const count = (lrc: string, time: number) => {
    const lines = parseSyncedLyrics(lrc);
    return lineCountdown(lines, lines.filter((l) => time >= l.time).length - 1, time);
  };
  const gap = (sec: string) => `[00:00.00]aa\n[00:10.00]\n[00:${sec}]bb`;

  it('says nothing for a gap of 3 s', () => expect(count(gap('13.00'), 10.5)).toBeNull());
  it('counts a gap of 3.5 s from 4 to 1', () => {
    expect(count(gap('13.50'), 10)).toBe(4);
    expect(count(gap('13.50'), 13.4)).toBe(1);
    expect(count(gap('13.50'), 9.9)).toBeNull();
  });
  it('counts only the last 5 s of a long gap', () => {
    expect(count(gap('30.00'), 24)).toBeNull();
    expect(count(gap('30.00'), 25)).toBe(5);
  });
  it('counts in the first line', () => {
    expect(count('[00:08.00]aa', 4)).toBe(4);
    expect(count('[00:02.00]aa', 1)).toBeNull();
  });
  it('says nothing after the last line', () => expect(count('[00:01.00]aa\n[00:02.00]', 3)).toBeNull());
});

describe('introSkip', () => {
  const lines = parseSyncedLyrics('[00:20.00]aa\n[00:25.00]bb');
  it('goes to 5 s before the first line', () => {
    expect(introSkip(lines, -1, 0)).toBe(15);
    expect(introSkip(lines, -1, -4)).toBe(15); // lyrics set later than the video
  });
  it('is gone when it would save under 3 s, once singing starts, and without lyrics', () => {
    expect(introSkip(lines, -1, 12)).toBe(15);
    expect(introSkip(lines, -1, 12.1)).toBeNull();
    expect(introSkip(lines, 0, 20)).toBeNull();
    expect(introSkip([], -1, 0)).toBeNull();
  });
});

describe('leadIndex', () => {
  const lines = parseSyncedLyrics('[00:10.00]aa\n[00:12.00]bb\n[00:12.40]cc');
  it('shows a line a moment before it is sung, the first one too', () => {
    expect(leadIndex(lines, -1, 10 - LINE_LEAD_SEC - 0.01)).toBe(-1);
    expect(leadIndex(lines, -1, 10 - LINE_LEAD_SEC)).toBe(0);
    expect(leadIndex(lines, 0, 11.6)).toBe(0);
    expect(leadIndex(lines, 0, 11.7)).toBe(1);
  });
  it('leaves a very short line half of its own time', () => {
    expect(leadIndex(lines, 1, 12.15)).toBe(1);
    expect(leadIndex(lines, 1, 12.25)).toBe(2);
  });
  it('goes straight to the last of the lines that start together', () => {
    expect(leadIndex(parseSyncedLyrics('[00:14.00]lead\n[00:14.00]translation\n[00:20.00]x'), -1, 13.8)).toBe(1);
  });
  it('stays on the last line, and copes with no lyrics', () => {
    expect(leadIndex(lines, 2, 500)).toBe(2);
    expect(leadIndex([], -1, 0)).toBe(-1);
  });
  it('does not turn an early line into a break', () => {
    expect(lyricPhase(parseSyncedLyrics('[00:01.00]aa\n[00:03.00]\n[00:20.00]bb'), 1, 19.8)).toEqual({ kind: 'line' });
  });
});
