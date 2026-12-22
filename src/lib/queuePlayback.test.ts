import { describe, expect, it } from 'vitest';
import { queueSingerName, removeSongFromQueue, removeSongsFromQueue, singerName } from './queuePlayback';
import type { Song } from '@/types/karaoke';

const song = (id: string): Song => ({
  id,
  videoId: id,
  title: id,
  artist: 'artist',
  thumbnail: '',
  duration: '3:00',
  addedBy: 'user',
});

describe('singer names', () => {
  const own = { ...song('a'), addedByName: 'บอส' };
  const users = [{ id: 'user', nickname: 'บอส', avatarId: '', isSpeaking: false }];

  it('shows the real name on shared screens, also for your own song', () => {
    expect(singerName(own, users)).toBe('บอส');
    expect(singerName(song('b'), users)).toBe('บอส');
  });

  it('says You only in your own queue list', () => {
    expect(queueSingerName(own, users, 'user', 'You')).toBe('You');
    expect(queueSingerName(own, users, 'someone-else', 'You')).toBe('บอส');
  });
});

describe('removeSongFromQueue', () => {
  it('resets playback when removing the final song', () => {
    expect(removeSongFromQueue([song('blocked')], 0, 'blocked')).toEqual({
      queue: [],
      playback: { currentSongIndex: 0, currentTime: 0, isPlaying: false },
    });
  });

  it('starts the replacement song when removing the current song', () => {
    expect(removeSongFromQueue([song('blocked'), song('next')], 0, 'blocked')).toEqual({
      queue: [song('next')],
      playback: { currentSongIndex: 0, currentTime: 0, isPlaying: true },
    });
  });

  it('keeps the current song selected when removing an earlier song', () => {
    expect(removeSongFromQueue([song('old'), song('current')], 1, 'old')).toEqual({
      queue: [song('current')],
      playback: { currentSongIndex: 0 },
    });
  });
});

describe('removeSongsFromQueue', () => {
  it('reports no playback change when only later songs are removed', () => {
    expect(removeSongsFromQueue([song('a'), song('b'), song('c')], 0, ['c', 'b'])).toEqual({
      queue: [song('a')],
      playback: {},
    });
  });

  it('shifts the current index when earlier songs are removed', () => {
    expect(removeSongsFromQueue([song('a'), song('b'), song('c'), song('d')], 2, ['a', 'b'])).toEqual({
      queue: [song('c'), song('d')],
      playback: { currentSongIndex: 0 },
    });
  });

  it('restarts the replacement from zero when the playing song is removed', () => {
    expect(removeSongsFromQueue([song('a'), song('b')], 1, ['b'])).toEqual({
      queue: [song('a')],
      playback: { currentSongIndex: 0, currentTime: 0, isPlaying: true },
    });
  });

  it('resets to an empty queue when every song is removed', () => {
    expect(removeSongsFromQueue([song('a'), song('b')], 1, ['a', 'b'])).toEqual({
      queue: [],
      playback: { currentSongIndex: 0, currentTime: 0, isPlaying: false },
    });
  });
});
