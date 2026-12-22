import { describe, it, expect } from 'vitest';
import { hasOnScreenLyrics } from './karaokeVideo';

describe('hasOnScreenLyrics', () => {
  it('detects karaoke and lyric videos by title', () => {
    expect(hasOnScreenLyrics({ title: 'Idol – YOASOBI (Romaji Karaoke with guide)', artist: 'Someone' })).toBe(true);
    expect(hasOnScreenLyrics({ title: 'YOASOBI - Idol アイドル 歌詞', artist: 'x' })).toBe(true);
    expect(hasOnScreenLyrics({ title: 'Yellow (Lyrics)', artist: 'x' })).toBe(true);
    expect(hasOnScreenLyrics({ title: 'ทางของฝุ่น คาราโอเกะ', artist: 'x' })).toBe(true);
  });

  it('detects known karaoke channels', () => {
    expect(hasOnScreenLyrics({ title: 'Yellow', artist: 'Sing King' })).toBe(true);
  });

  it('reads a song named Karaoke on an original upload as a song', () => {
    expect(hasOnScreenLyrics({ title: 'TATTOO COLOUR - คาราโอเกะ | Karaoke [Music Video]', artist: 'SMALLROOM' })).toBe(false);
    expect(hasOnScreenLyrics({ title: 'TATTOO COLOUR - คาราโอเกะ | Karaoke [Karaoke Version]', artist: 'SMALLROOM Karaoke' })).toBe(true);
    expect(hasOnScreenLyrics({ title: 'SOMKIAT - ขอวอน 2 | TOGETHER II [Karaoke]', artist: 'x' })).toBe(true);
    expect(hasOnScreenLyrics({ title: 'Yellow (Karaoke) Official Audio', artist: 'x' })).toBe(true);
    expect(hasOnScreenLyrics({ title: 'Karaoke (Official Lyric Video)', artist: 'x' })).toBe(true);
  });

  it('leaves official videos and instrumentals alone', () => {
    expect(hasOnScreenLyrics({ title: 'YOASOBI「アイドル」Official Music Video', artist: 'Ayase / YOASOBI' })).toBe(false);
    expect(hasOnScreenLyrics({ title: 'Idol (Instrumental)', artist: 'x' })).toBe(false);
    expect(hasOnScreenLyrics({ title: 'Flyrics', artist: 'x' })).toBe(false);
    expect(hasOnScreenLyrics(null)).toBe(false);
  });
});
