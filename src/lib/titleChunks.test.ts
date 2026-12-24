import { describe, it, expect } from 'vitest';
import { namedInTitle, titleChunks } from '../../supabase/functions/fetch-lyrics/lyricMatch';

const damidami = 'DAMIDAMI Instrumental English Lyrics - Karaoke Off Vocal Lucia EP ZZZ';

describe('titleChunks', () => {
  it('cuts a title into searchable word groups without filler words', () => {
    expect(titleChunks(damidami)).toEqual(['DAMIDAMI', 'Lucia EP ZZZ']);
  });
  it('splits on brackets and slashes of any width', () => {
    expect(titleChunks('【カラオケ】夜に駆ける／YOASOBI（off vocal）')).toEqual(['夜に駆ける', 'YOASOBI']);
  });
});

describe('namedInTitle', () => {
  const c = (trackName: string, artistName: string, duration = 191) => ({ trackName, artistName, duration });

  it('accepts a track named by a whole word group when the length matches', () => {
    expect(namedInTitle(c('DAMIDAMI', 'HOYO-MiX, Sihan'), damidami, 'Yxelixi', 192)).toBe(1);
  });
  it('rejects it when the length differs and the artist is nowhere', () => {
    expect(namedInTitle(c('DAMIDAMI', 'Sān-Z', 170), damidami, 'Yxelixi', 192)).toBe(0);
    expect(namedInTitle(c('DAMIDAMI', 'Sān-Z'), damidami, 'Yxelixi', undefined)).toBe(0);
  });
  it('accepts title and artist in either order', () => {
    expect(namedInTitle(c('Yellow', 'Coldplay'), 'Coldplay - Yellow', 'x', undefined)).toBe(2);
    expect(namedInTitle(c('Yellow', 'Coldplay'), 'Yellow - Coldplay', 'x', undefined)).toBe(2);
    expect(namedInTitle(c('夜に駆ける', 'YOASOBI'), 'YOASOBI「夜に駆ける」', 'x', undefined)).toBe(2);
  });
  it('finds one of several credited artists, or the artist as the channel', () => {
    expect(namedInTitle(c('グランドエスケープ', 'RADWIMPS, Toko Miura'), 'グランドエスケープ RADWIMPS', 'x')).toBe(2);
    expect(namedInTitle(c('Yellow', 'Coldplay'), 'Yellow', 'Coldplay')).toBe(2);
  });
  it('ignores Latin accents', () => {
    expect(namedInTitle(c('BITE!', 'Sān-Z'), 'BITE! - HOYO-MiX & San-Z Studio', 'x')).toBe(2);
  });
  it('matches whole words only', () => {
    expect(namedInTitle(c('Go', 'Moby'), 'Google - Moby Dick', 'x', undefined)).toBe(0);
  });
  it('does not take an English song for a Thai one by its subtitle and length', () => {
    const wrong = { ...c('Amnesia', '5 Seconds of Summer', 237), syncedLyrics: '[00:01.00] I drove by all the places we used to hang out' };
    expect(namedInTitle(wrong, 'แค่อีกวัน [Amnesia]', "AYLA's - Topic", 239)).toBe(0);
    expect(namedInTitle({ ...wrong, syncedLyrics: '[00:01.00] かな' }, 'แค่อีกวัน [Amnesia]', "AYLA's - Topic", 239)).toBe(0);
    expect(namedInTitle({ ...wrong, syncedLyrics: '[00:01.00] แค่อีกวัน' }, 'แค่อีกวัน [Amnesia]', "AYLA's - Topic", 239)).toBe(1);
  });
  it('does not trust length alone for a short common title', () => {
    expect(namedInTitle(c('Love', 'Someone'), 'Love - Karaoke', 'x', 191)).toBe(0);
  });
});
