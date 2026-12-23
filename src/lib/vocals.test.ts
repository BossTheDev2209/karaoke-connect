import { describe, expect, it } from 'vitest';
import type { Song } from '@/types/karaoke';
import { replyFor, isBackingTrack, isVocalsPending, isVocalsReady, vocalsLabel, vocalsNotice, vocalsPollDelay, wantedVideoIds, type VocalsReply } from './vocals';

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
  it('takes the current song and every later one, in order', () =>
    expect(wantedVideoIds(['a', 'b', 'c', 'd', 'e'].map((v) => song(v)), 1, 20)).toEqual(['b', 'c', 'd', 'e']));
  it('cuts to the limit: an old app takes five', () => {
    const q = Array.from({ length: 30 }, (_, i) => song(`v${i}`));
    expect(wantedVideoIds(q, 0, 20)).toHaveLength(20);
    expect(wantedVideoIds(q, 0, 5)).toEqual(['v0', 'v1', 'v2', 'v3', 'v4']);
    expect(wantedVideoIds(q, 0)).toHaveLength(5);
  });
  it('skips backing tracks and repeats', () =>
    expect(wantedVideoIds([song('a'), song('b', 'Yellow karaoke'), song('a'), song('c')], 0, 20)).toEqual(['a', 'c']));
  it('is empty for an empty queue or an index past the end', () => {
    expect(wantedVideoIds([], 0, 20)).toEqual([]);
    expect(wantedVideoIds([song('a')], 3, 20)).toEqual([]);
  });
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
  it('says the engine is starting', () =>
    expect(vocalsLabel(song('a'), { songs: {}, modelProgress: null, engine: { state: 'starting' } })).toBe('Starting the vocal engine…'));
  it('says in one plain sentence why the engine failed', () =>
    expect(vocalsLabel(song('a'), { songs: {}, modelProgress: null, engine: { state: 'failed', error: 'No graphics card could load the model' } }))
      .toBe('Vocal removal could not start: No graphics card could load the model'));
  it('says when the processor is doing the work', () => {
    const slow = { state: 'ready' as const, slow: true };
    expect(vocalsLabel(song('a'), { songs: { a: { state: 'working', progress: 0.5 } }, modelProgress: null, engine: slow }))
      .toBe('Removing vocals 50% (slow on this PC)');
    expect(vocalsLabel(song('a'), { songs: { a: { state: 'working' } }, modelProgress: null, engine: slow })).toBe('Loading the song… (slow on this PC)');
  });
});

it('ignores a reply about the quality chosen before, but not one from an app without qualities', () => {
  const r = { songs: {}, modelProgress: null, quality: 'high' as const };
  expect(replyFor('best', r)).toBeNull();
  expect(replyFor('high', r)).toBe(r);
  expect(replyFor('best', { songs: {}, modelProgress: null })).not.toBeNull();
});

describe('vocalsNotice', () => {
  const a = song('a');
  it('says why a song is heard with its vocals', () => {
    expect(vocalsNotice(a, reply({ state: 'failed', error: 'Could not reach YouTube.' }), {})).toBe('Playing with vocals: Could not reach YouTube.');
    expect(vocalsNotice(a, reply({ state: 'queued' }), {})).toBe('Playing with vocals: Waiting…'); // the hold gave up
    expect(vocalsNotice(a, null, {})).toBe('Playing with vocals: Waiting…');
    expect(vocalsNotice(a, reply({ state: 'ready' }), { browser: true })).toBe('Playing with vocals: the app could not play this song');
    expect(vocalsNotice(a, null, { lost: true })).toBe('Playing with vocals: the app’s audio player disconnected');
  });
  it('is quiet when there are no vocals to explain', () => {
    expect(vocalsNotice(a, reply({ state: 'ready' }), {})).toBeNull();
    expect(vocalsNotice(a, reply({ state: 'live' }), {})).toBeNull();
    expect(vocalsNotice(a, reply({ state: 'working' }), { silent: true })).toBeNull();
    expect(vocalsNotice(song('a', 'Yellow (Karaoke)'), null, { lost: true })).toBeNull();
    expect(vocalsNotice(undefined, null, { lost: true })).toBeNull();
  });
});

describe('vocalsPollDelay', () => {
  const reply = (songs: VocalsReply['songs'], modelProgress: number | null = null): VocalsReply => ({ songs, modelProgress });
  it('asks often only while the song on stage is about to become playable', () => {
    expect(vocalsPollDelay('a', reply({ a: { state: 'working' } }))).toBe(200);
    expect(vocalsPollDelay('a', reply({ a: { state: 'working' } }, 0.4))).toBe(1000); // a download takes minutes
    expect(vocalsPollDelay('a', reply({ a: { state: 'live' }, b: { state: 'queued' } }))).toBe(1000);
    expect(vocalsPollDelay('a', reply({ a: { state: 'ready' }, b: { state: 'queued' } }))).toBe(1000);
    expect(vocalsPollDelay('a', reply({ a: { state: 'ready' }, b: { state: 'failed' } }))).toBe(5000);
    expect(vocalsPollDelay(undefined, reply({}))).toBe(5000);
    expect(vocalsPollDelay('a', null)).toBe(1000); // the ask failed
  });
});
