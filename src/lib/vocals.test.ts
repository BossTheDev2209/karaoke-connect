import { describe, expect, it } from 'vitest';
import type { Song } from '@/types/karaoke';
import { playingQuality, qualityToAsk, replyFor, isBackingTrack, isVocalsPending, isVocalsReady, vocalsLabel, vocalsNotice, vocalsPollDelay, wantedVideoIds, type VocalsReply } from './vocals';

const song = (videoId: string, title = 'Yellow', artist = 'Coldplay'): Song =>
  ({ id: `q-${videoId}`, videoId, title, artist, thumbnail: '', duration: '4:00', addedBy: 'u' });
const reply = (s: VocalsReply['songs'][string], modelProgress: number | null = null): VocalsReply =>
  ({ songs: { a: s }, modelProgress });

describe('isBackingTrack', () => {
  it.each(['Yellow (Karaoke Version)', 'Idol [Instrumental]', '夜に駆ける (off vocal)', '【カラオケ】アイドル', 'คาราโอเกะ รักแรกพบ'])(
    'is true for %s', (t) => expect(isBackingTrack(song('a', t))).toBe(true));
  it('is true for a known karaoke channel', () => expect(isBackingTrack(song('a', 'Yellow', 'Sing King'))).toBe(true));
  it('is false for an original', () => expect(isBackingTrack(song('a', 'Yellow (Official Video)'))).toBe(false));
  it.each([
    ['TATTOO COLOUR - คาราโอเกะ | Karaoke [Music Video]', 'SMALLROOM', false],
    ['TATTOO COLOUR - คาราโอเกะ | Karaoke [Karaoke Version]', 'SMALLROOM Karaoke', true],
    ['SOMKIAT - ขอวอน 2 | TOGETHER II [Karaoke]', 'SMALLROOM Karaoke', true],
    ['Mellow Mood - Small Room (Instrumental Dub Version with Karaoke lyrics)', 'Borka B', true],
    ['Yellow (Karaoke) [Official Video]', 'x', true],
    ['Idol – YOASOBI (Romaji Karaoke with guide)', 'x', false],
    ['アイドル カラオケ ガイドボーカル', 'Sing King', false],
    ['Yellow karaoke (guide vocal)', 'x', false],
    ['รักแรกพบ คาราโอเกะ มีเสียงร้อง', 'x', false],
    ['Yellow karaoke without guide vocals', 'x', true],
    ['Yellow karaoke with guide melody', 'x', true],
    ['Yellow Inst.', 'x', true],
    ['Yellow (MR)', 'x', true],
    ['Yellow (no vocals)', 'x', true],
    ['Yellow without vocals', 'x', true],
    ['รักแรกพบ (ดนตรี)', 'x', true],
    ['รักแรกพบ | ดนตรี', 'x', true],
    ['รักแรกพบ ตัดเสียงร้อง', 'x', true],
    ['รักแรกพบ ไม่มีเสียงร้อง', 'x', true],
    ['The Killers - Mr. Brightside', 'x', false],
    ['Instagram', 'x', false],
    ['เสียงดนตรี', 'x', false],
    ['วง | ดนตรีในหัวใจ', 'x', false],
  ])('%s | %s -> %s', (title, artist, expected) => expect(isBackingTrack(song('a', title, artist))).toBe(expected));
});

describe('a correction by someone in the room', () => {
  const sung = { ...song('a', 'Yellow (Karaoke)', 'Sing King'), hasVocals: true };
  const bare = { ...song('a'), hasVocals: false };
  it('removes the vocals of a song they say has them', () => {
    expect(wantedVideoIds([sung], 0, 20)).toEqual(['a']);
    expect(isVocalsPending(sung, null)).toBe(true);
    expect(vocalsLabel(sung, reply({ state: 'ready' }))).toBe('Vocals removed');
    expect(vocalsNotice(sung, null, { lost: true })).not.toBeNull();
  });
  it('leaves a song alone that they say has none, even with an older reply about it', () => {
    expect(wantedVideoIds([bare], 0, 20)).toEqual([]);
    expect(isVocalsPending(bare, null)).toBe(false);
    expect(isVocalsReady(bare, reply({ state: 'ready' }))).toBe(false);
    expect(vocalsLabel(bare, reply({ state: 'ready' }))).toBe('This video already has no vocals');
    expect(vocalsNotice(bare, null, { lost: true })).toBeNull();
  });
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

it('asks an app that does not list Ultimate for Best, and leaves the other choices alone', () => {
  expect(qualityToAsk('ultimate', ['fast', 'high', 'best'])).toBe('best');
  expect(qualityToAsk('ultimate', [])).toBe('best');
  expect(qualityToAsk('ultimate', ['fast', 'high', 'best', 'ultimate'])).toBe('ultimate');
  expect(qualityToAsk('fast', [])).toBe('fast');
});

it('says when Ultimate did not work and Best is used', () => {
  const engine = { state: 'ready' as const, fallback: true as const };
  const r = (state: 'ready' | 'working') => ({ songs: { a: { state } }, modelProgress: null, engine });
  expect(vocalsLabel(song('a'), r('ready'))).toBe('Vocals removed (Ultimate did not work, using Best)');
  expect(vocalsLabel(song('a'), r('working'))).toBe('Loading the song… (Ultimate did not work, using Best)');
});

it('plays Best’s file once the app says Ultimate failed, so the player asks for it again', () => {
  const failed = { songs: {}, modelProgress: null, engine: { state: 'ready' as const, fallback: true as const } };
  expect(playingQuality('ultimate', failed)).toBe('best');
  expect(playingQuality('ultimate', { songs: {}, modelProgress: null })).toBe('ultimate');
  expect(playingQuality('ultimate', null)).toBe('ultimate');
  expect(playingQuality('fast', failed)).toBe('fast');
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
