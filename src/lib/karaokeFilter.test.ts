import { describe, expect, it } from 'vitest';
import { readKaraokeFilter, writeKaraokeFilter } from './karaokeFilter';

const fakeStore = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe('karaoke search filter', () => {
  it('is on by default, off while vocals are removed', () => {
    expect(readKaraokeFilter(fakeStore())).toEqual({ normal: true, vocalsRemoved: false });
  });
  it('remembers each choice on its own, and reads the old saved value', () => {
    const s = fakeStore();
    s.setItem('karaoke_search_filter', 'false');
    writeKaraokeFilter('vocalsRemoved', true, s);
    expect(readKaraokeFilter(s)).toEqual({ normal: false, vocalsRemoved: true });
  });
  it('keeps the defaults when storage throws', () => {
    const blocked = () => { throw new Error('blocked'); };
    const broken = { getItem: blocked, setItem: blocked };
    expect(readKaraokeFilter(broken)).toEqual({ normal: true, vocalsRemoved: false });
    expect(() => writeKaraokeFilter('normal', false, broken)).not.toThrow();
  });
});
