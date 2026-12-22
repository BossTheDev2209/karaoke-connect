import { describe, expect, it } from 'vitest';
import {
  anchorPlayback,
  moveUpcoming,
  nextPlayback,
  playNextInQueue,
  playNowInQueue,
  removeSongFromQueue,
  resolvePlayback,
  restoreSong,
  singerName,
  stageAnnouncement,
  undoPlayNow,
  upcomingCount,
  type QueueRemoval,
} from './queuePlayback';
import { noteRefs, pickStage, withoutDeparted } from './presence';
import type { PlaybackState, Song, User } from '@/types/karaoke';

const song = (id: string): Song => ({ id, videoId: id, title: id, artist: 'a', thumbnail: '', duration: '3:00', addedBy: 'u' });
const q = (ids: string) => ids.split('').map(song);
const ids = (change: QueueRemoval | null) => change?.queue.map((s) => s.id).join('');
const playback = (over: Partial<PlaybackState> = {}): PlaybackState => ({
  isPlaying: true, currentTime: 40, currentSongIndex: 1, lastUpdate: 1000, ...over,
});

describe('moveUpcoming', () => {
  it('reorders only the songs still to come and leaves the index alone', () => {
    const change = moveUpcoming(q('abcde'), 1, 'e', 0);
    expect(ids(change)).toBe('abecd');
    expect(change.playback).toEqual({});
  });
  it('clamps to the ends of the upcoming part', () => {
    expect(ids(moveUpcoming(q('abcd'), 1, 'c', 99))).toBe('abdc');
    expect(ids(moveUpcoming(q('abcd'), 1, 'd', -5))).toBe('abdc');
  });
  it('refuses the playing song, sung songs and no-op moves', () => {
    expect(moveUpcoming(q('abc'), 1, 'b', 1)).toBeNull();
    expect(moveUpcoming(q('abc'), 1, 'a', 0)).toBeNull();
    expect(moveUpcoming(q('abc'), 1, 'c', 0)).toBeNull();
    expect(moveUpcoming(q('abc'), 1, 'z', 0)).toBeNull();
  });
});

describe('playNextInQueue', () => {
  it('moves a later song to right after the playing one', () => {
    const change = playNextInQueue(q('abcd'), 1, 'd');
    expect(ids(change)).toBe('abdc');
    expect(change.playback).toEqual({});
  });
  it('moves a sung song and shifts the current index down', () => {
    const change = playNextInQueue(q('abcd'), 2, 'a');
    expect(ids(change)).toBe('bcad');
    expect(change.playback).toEqual({ currentSongIndex: 1 });
  });
  it('refuses the playing song', () => {
    expect(playNextInQueue(q('ab'), 0, 'a')).toBeNull();
  });
});

describe('playNowInQueue and undo', () => {
  const interrupted = { songId: 'b', time: 73, wasPlaying: true };

  it('starts the chosen song and leaves the rest in order', () => {
    const change = playNowInQueue(q('abcde'), 1, 'd');
    expect(ids(change)).toBe('abdce');
    expect(change.playback).toEqual({ currentSongIndex: 2, currentTime: 0, isPlaying: true });
  });
  it('brings back the interrupted song at its position', () => {
    const now = playNowInQueue(q('abcde'), 1, 'd');
    const back = undoPlayNow(now.queue, 'd', 3, interrupted);
    expect(ids(back)).toBe('abcde');
    expect(back.playback).toEqual({ currentSongIndex: 1, currentTime: 73, isPlaying: true });
  });
  it('restores a sung song chosen with Play now', () => {
    const now = playNowInQueue(q('abc'), 1, 'a');
    expect(ids(now)).toBe('bac');
    expect(now.playback.currentSongIndex).toBe(1);
    const back = undoPlayNow(now.queue, 'a', 0, interrupted);
    expect(ids(back)).toBe('abc');
    expect(back.playback.currentSongIndex).toBe(1);
  });
  it('keeps songs added in between, and gives up if the interrupted one is gone', () => {
    const now = playNowInQueue(q('abcd'), 1, 'd');
    expect(ids(undoPlayNow([...now.queue, song('x')], 'd', 3, interrupted))).toBe('abcdx');
    expect(undoPlayNow(q('acd'), 'd', 2, interrupted)).toBeNull();
  });
});

describe('restoreSong', () => {
  it('puts an earlier song back and keeps the same song playing', () => {
    const removal = removeSongFromQueue(q('abc'), 1, 'a');
    const back = restoreSong(removal.queue, 0, song('a'), 0);
    expect(ids(back)).toBe('abc');
    expect(back.playback).toEqual({ currentSongIndex: 1 });
  });
  it('resumes the removed playing song where it was', () => {
    const back = restoreSong(q('ac'), 1, song('b'), 1, { time: 55, wasPlaying: false });
    expect(ids(back)).toBe('abc');
    expect(back.playback).toEqual({ currentSongIndex: 1, currentTime: 55, isPlaying: false });
  });
  it('does nothing when it is already back', () => {
    expect(restoreSong(q('abc'), 0, song('b'), 1)).toBeNull();
  });
});

describe('resolvePlayback', () => {
  const sent = anchorPlayback(q('abc'), playback());

  it('follows the playing song through a reorder', () => {
    expect(resolvePlayback(q('bca'), sent).currentSongIndex).toBe(0);
    expect(resolvePlayback(q('xabc'), sent).currentSongIndex).toBe(2);
  });
  it('returns the same object when nothing moved', () => {
    expect(resolvePlayback(q('abc'), sent)).toBe(sent);
  });
  it('lets an index changed by an older client win over the stale anchor', () => {
    expect(resolvePlayback(q('abc'), { ...sent, currentSongIndex: 2 }).currentSongIndex).toBe(2);
  });
  it('falls back to the index when the song was removed', () => {
    expect(resolvePlayback(q('ac'), sent).currentSongIndex).toBe(1);
  });
});

describe('nextPlayback', () => {
  const previous = anchorPlayback(q('abc'), playback());

  it('carries the position to now when the song stays', () => {
    const next = nextPlayback(q('bc'), previous, { currentSongIndex: 0 }, 3000);
    expect(next.currentTime).toBe(42);
    expect(next.songAt).toEqual({ id: 'b', index: 0 });
  });
  it('holds the position of a paused song', () => {
    expect(nextPlayback(q('abc'), { ...previous, isPlaying: false }, { isPlaying: true }, 9000).currentTime).toBe(40);
  });
  it('takes the given position when the song changes or one is given', () => {
    expect(nextPlayback(q('abc'), previous, { currentSongIndex: 2, currentTime: 0 }, 3000).currentTime).toBe(0);
    expect(nextPlayback(q('abc'), previous, { currentTime: 7 }, 3000).currentTime).toBe(7);
  });
});

describe('counts and announcements', () => {
  it('counts only the songs still to come', () => {
    expect(upcomingCount(q('abc'), 0)).toBe(2);
    expect(upcomingCount(q('abc'), 2)).toBe(0);
    expect(upcomingCount([], 0)).toBe(0);
  });
  it('names the singer at the start and the next one in the last 15 seconds', () => {
    const list = q('ab');
    expect(stageAnnouncement(list, 0, 3, 200, true)).toMatchObject({ kind: 'now', song: { id: 'a' } });
    expect(stageAnnouncement(list, 0, 100, 200, true)).toBeNull();
    expect(stageAnnouncement(list, 0, 186, 200, true)).toMatchObject({ kind: 'next', song: { id: 'b' } });
    expect(stageAnnouncement(list, 1, 190, 200, true)).toBeNull();
    expect(stageAnnouncement(list, 0, 3, 200, false)).toBeNull();
  });
  it('says You for the local user and keeps the stamped name of someone who left', () => {
    expect(singerName(song('a'), [], 'u')).toBe('You');
    expect(singerName({ ...song('a'), addedByName: 'Mai' }, [], 'me')).toBe('Mai');
    expect(singerName(song('a'), [], 'me')).toBeUndefined();
  });
});

describe('pickStage', () => {
  const user = (id: string, over: Partial<User> = {}): User => ({ id, nickname: id, avatarId: 'a', isSpeaking: false, ...over });
  const state = { cinema: true, lyrics: false, volume: 30, muted: false };

  it('is null with only remotes', () => {
    expect(pickStage([user('r', { role: 'remote' })], null)).toBeNull();
  });
  it('prefers the clock, else the first player', () => {
    const users = [user('a', { role: 'player' }), user('b', { role: 'player', stage: state })];
    expect(pickStage(users, 'b')).toEqual({ state });
    expect(pickStage(users, null)).toEqual({ state: undefined });
  });
});

describe('departures', () => {
  it('drops a key only once every ref seen joining has left', () => {
    const refs = new Map<string, Set<string>>();
    const state = { p: [1], q: [2] };
    noteRefs(refs, 'p', [{ presence_ref: 'a' }], true);
    // a re-track: the new ref joins, the old one leaves
    noteRefs(refs, 'p', [{ presence_ref: 'b' }], true);
    noteRefs(refs, 'p', [{ presence_ref: 'a' }], false);
    expect(Object.keys(withoutDeparted(state, refs))).toEqual(['p', 'q']);
    noteRefs(refs, 'p', [{ presence_ref: 'b' }], false);
    expect(Object.keys(withoutDeparted(state, refs))).toEqual(['q']);
    noteRefs(refs, 'p', [{ presence_ref: 'c' }], true);
    expect(Object.keys(withoutDeparted(state, refs))).toEqual(['p', 'q']);
  });
});
