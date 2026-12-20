import { describe, expect, it } from 'vitest';
import type { Song } from '@/types/karaoke';
import { isBackingTrack, isVocalsPending, isVocalsReady, vocalsLabel, wantedVideoIds, type VocalsReply } from './vocals';

const song = (videoId: string, title = 'Yellow', artist = 'Coldplay'): Song =>
  ({ id: `q-${videoId}`, videoId, title, artist, thumbnail: '', duration: '4:00', addedBy: 'u' });
const reply = (s: VocalsReply['songs'][string], modelProgress: number | null = null): VocalsReply =>
  ({ songs: { a: s }, modelProgress });

describe('isBackingTrack', () => {
  it.each(['Yellow (Karaoke Version)', 'Idol [Instrumental]', '夜に駆ける (off vocal)', '【カラオケ】アイドル', 'คาราโอเกะ รักแรกพบ'])(
    'is true for %s', (t) => expect(isBackingTrack(song('a', t))).toBe(true));
  it('is true for a known karaoke channel', () => expect(isBackingTrack(song('a', 'Yellow', 'Sing King'))).toBe(true));
  it('is false for an original', () => expect(isBackingTrack(song('a', 'Yellow (Official Video)'))).toBe(false));
});

describe('wantedVideoIds', () => {
  it('takes the current song and the next two, in order', () =>
    expect(wantedVideoIds(['a', 'b', 'c', 'd', 'e'].map((v) => song(v)), 1)).toEqual(['b', 'c', 'd']));
  it('skips backing tracks and repeats', () =>
    expect(wantedVideoIds([song('a'), song('b', 'Yellow karaoke'), song('a')], 0)).toEqual(['a']));
  it('is empty for an empty queue', () => expect(wantedVideoIds([], 0)).toEqual([]));
});

describe('isVocalsReady and isVocalsPending', () => {
  it('waits for a cold song, also before the first reply', () => {
    expect(isVocalsPending(song('a'), null)).toBe(true);
    expect(isVocalsPending(song('a'), { songs: {}, modelProgress: null })).toBe(true);
    for (const state of ['queued', 'working'] as const) expect(isVocalsPending(song('a'), reply({ state }))).toBe(true);
  });
  it('plays a live or finished song', () => {
    for (const state of ['live', 'ready'] as const) {
      expect(isVocalsReady(song('a'), reply({ state }))).toBe(true);
      expect(isVocalsPending(song('a'), reply({ state }))).toBe(false);
    }
  });
  it('does not wait for a failure, a backing track or the model download', () => {
    expect(isVocalsPending(song('a'), reply({ state: 'failed' }))).toBe(false);
    expect(isVocalsPending(song('a', 'Yellow karaoke'), null)).toBe(false);
    expect(isVocalsPending(song('a'), reply({ state: 'working' }, 0.1))).toBe(false);
    expect(isVocalsPending(undefined, null)).toBe(false);
  });
  it('is not ready without a song, a reply or an entry', () => {
    expect(isVocalsReady(undefined, null)).toBe(false);
    expect(isVocalsReady(song('a'), null)).toBe(false);
    expect(isVocalsReady(song('b'), reply({ state: 'ready' }))).toBe(false);
  });
});

describe('vocalsLabel', () => {
  it('shows the model download before the song progress', () =>
    expect(vocalsLabel(song('a'), reply({ state: 'working', progress: 0 }, 0.429))).toBe('Downloading the vocal model 42%'));
  it('shows progress, success and the failure reason', () => {
    expect(vocalsLabel(song('a'), reply({ state: 'working', progress: 0.5 }))).toBe('Removing vocals 50%');
    expect(vocalsLabel(song('a'), reply({ state: 'live', progress: 0.25 }))).toBe('Vocals removed, finishing the rest 25%');
    expect(vocalsLabel(song('a'), reply({ state: 'ready' }, 0))).toBe('Vocals removed');
    expect(vocalsLabel(song('a'), reply({ state: 'failed', error: 'longer than 15 minutes' }))).toBe('Playing the original: longer than 15 minutes');
  });
  it('explains skipped backing tracks and stays quiet without data', () => {
    expect(vocalsLabel(song('a', 'Yellow karaoke'), null)).toBe('This video already has no vocals');
    expect(vocalsLabel(song('a'), null)).toBeNull();
    expect(vocalsLabel(undefined, null)).toBeNull();
  });
});
