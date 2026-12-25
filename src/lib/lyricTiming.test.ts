import { describe, expect, it } from 'vitest';
import type { Song } from '@/types/karaoke';
import {
  LYRIC_OFFSETS_MAX,
  clampOffset,
  forgetLyricOffset,
  lyricsKey,
  patchSong,
  readLyricOffset,
  resolveOffset,
  syncOffset,
  writeLyricOffset,
} from './lyricTiming';

const memory = (initial?: string): Storage => {
  const data = new Map<string, string>(initial === undefined ? [] : [['kc:lyricOffset:v1', initial]]);
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) } as Storage;
};

describe('lyric offset', () => {
  it('syncs a line to the position now, rounded and clamped', () => {
    expect(syncOffset(32.46, 12)).toBe(20.5);
    expect(syncOffset(3, 12)).toBe(-9);
    expect(syncOffset(200, 1)).toBe(120);
    expect(syncOffset(0, 190)).toBe(-120);
    expect(clampOffset(NaN)).toBe(0);
    expect(clampOffset('4')).toBe(0);
  });

  it('prefers the room, then everyone, then the device; an explicit 0 wins', () => {
    expect(resolveOffset(undefined, null)).toBe(0);
    expect(resolveOffset(undefined, 7)).toBe(7);
    expect(resolveOffset(0, 7)).toBe(0);
    expect(resolveOffset(199, null)).toBe(120);
    expect(resolveOffset(undefined, null, 5)).toBe(5);
    expect(resolveOffset(undefined, 7, 5)).toBe(5);
    expect(resolveOffset(undefined, 7, null)).toBe(7);
  });

  it('tells differently timed lyrics apart, in the form the database accepts', () => {
    const key = lyricsKey([{ time: 0 }, { time: 12.34 }, { time: 201.5 }]);
    expect(key).toBe('3:0.0:201.5');
    expect(key).toMatch(/^[0-9]{1,5}:[0-9]{1,5}\.[0-9]:[0-9]{1,5}\.[0-9]$/);
    expect(lyricsKey([{ time: 0 }, { time: 12.34 }, { time: 203 }])).not.toBe(key);
    expect(lyricsKey([])).toBeNull();
  });

  it('remembers per video and forgets', () => {
    const store = memory();
    writeLyricOffset('a', 12.5, store);
    writeLyricOffset('b', 0, store);
    expect(readLyricOffset('a', store)).toBe(12.5);
    expect(readLyricOffset('b', store)).toBe(0);
    forgetLyricOffset('a', store);
    expect(readLyricOffset('a', store)).toBeNull();
  });

  it('drops the oldest over the cap', () => {
    const store = memory();
    for (let i = 0; i <= LYRIC_OFFSETS_MAX; i++) writeLyricOffset(`v${i}`, 1, store);
    expect(readLyricOffset('v0', store)).toBeNull();
    expect(readLyricOffset('v1', store)).toBe(1);
  });

  it('never throws on bad data or blocked storage', () => {
    for (const bad of ['{', '{}', '[1,null,["a","x"],["a"]]']) expect(readLyricOffset('a', memory(bad))).toBeNull();
    const blocked = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } } as unknown as Storage;
    expect(() => writeLyricOffset('a', 1, blocked)).not.toThrow();
    expect(readLyricOffset('a', blocked)).toBeNull();
  });
});

describe('patchSong', () => {
  const queue = [{ id: '1', title: 'one' }, { id: '2', title: 'two', lyricOffset: 3 }] as Song[];

  it('changes one song by id', () => {
    expect(patchSong(queue, '2', { lyricOffset: 0 })).toEqual([queue[0], { ...queue[1], lyricOffset: 0 }]);
  });

  it('returns null for a missing song or no change', () => {
    expect(patchSong(queue, '9', { lyricOffset: 1 })).toBeNull();
    expect(patchSong(queue, '2', { lyricOffset: 3 })).toBeNull();
    expect(patchSong(queue, '1', { lyricOffset: undefined })).toBeNull();
  });
});
