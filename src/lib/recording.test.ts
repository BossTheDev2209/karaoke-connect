import { describe, expect, it } from 'vitest';
import { forRecording, lookupWithCounterpart, matchRecording, recordingQuery, topicVideos } from '../../supabase/functions/fetch-lyrics/recording';

const song = { videoId: 'track', title: 'Blue Sky', channelTitle: 'Studio A', album: 'Night City - Original Soundtrack', durationSec: 200 };
const upload = { title: 'Night City EP: Blue Sky', artist: 'Night City', duration: '3:24' };

describe('recording metadata for lyric matching', () => {
  it.each(['Night City EP: Blue Sky', 'EP: "Blue Sky" | Night City', 'OST：Blue Sky'])('uses album context for %s', title => {
    const video = { ...upload, title };
    expect(recordingQuery(video)).toBe('Blue Sky Night City');
    expect(matchRecording(video, [song])).toBe(song);
  });

  it('uses the artist credit on a label upload and avoids repeating the channel', () => {
    const video = { title: 'Studio A - Blue Sky (Official Music Video)', artist: 'Label', duration: 201 };
    expect(matchRecording(video, [song])).toBe(song);
    expect(recordingQuery({ ...video, artist: 'Studio A' })).toBe('Studio A - Blue Sky');
  });

  it('requires title, timing and independent artist or album evidence', () => {
    for (const other of [{ album: 'Other' }, { durationSec: 210 }, { title: 'Blue Sky (Instrumental)' }, { title: 'Sky' }]) {
      expect(matchRecording(upload, [{ ...song, ...other }])).toBeNull();
    }
    expect(matchRecording(upload, [song, { ...song, channelTitle: 'Someone Else' }])).toBeNull();
  });

  it('leaves Topic uploads, alternate takes and unknown durations alone', () => {
    for (const change of [{ artist: 'Studio A - Topic' }, { title: 'Blue Sky (Cover)' }, { title: 'Blue Sky Remix' }, { duration: '' }]) {
      expect(recordingQuery({ ...upload, ...change })).toBeNull();
    }
  });
});

describe('background Topic lyric lookup', () => {
  const original = { title: 'Series EP: Sunrise', artist: 'Series', duration: 222 };
  const topic = { title: 'Sunrise', artist: 'Studio', duration: 218 };
  const hit = (name: string) => ({
    result: { source: 'lrclib' as const, synced: '[00:01.00]' + name, plain: null },
    attempts: [],
  });

  it('finds the EP counterpart by album even when the label differs from the channel', () => {
    const ep = { title: 'Honkai: Star Rail EP: Ex Nihilo', artist: 'Honkai: Star Rail', duration: 222 };
    const track = { videoId: 'album', title: 'Ex Nihilo', channelTitle: 'HOYO-MiX', album: 'Honkai: Star Rail - Soundtrack', durationSec: 218 };
    expect(matchRecording(ep, [track])).toEqual(track);
    expect(matchRecording(ep, [{ ...track, durationSec: 210 }])).toBeNull();
  });

  it('only treats explicit Topic video results as catalog fallback', () => {
    const list = topicVideos([song, { ...song, channelTitle: 'Studio A - Topic' }]);
    expect(list).toEqual([song]);
    expect(matchRecording({ ...upload, artist: 'Studio A' }, list)).toEqual(song);
  });

  it('sends distinct requests and prefers the timed Topic answer even if the upload finishes first', async () => {
    const seen: string[] = [];
    const result = await lookupWithCounterpart(original, topic, async (meta, exact) => {
      seen.push(meta.artist);
      if (exact) await Promise.resolve();
      return hit(meta.title);
    });
    expect(seen).toEqual(['Series', 'Studio']);
    expect(result).toEqual(hit('Sunrise'));
  });

  it('keeps matching timed upload lyrics when the Topic lookup misses', async () => {
    expect(await lookupWithCounterpart(original, topic, async (_, exact) =>
      exact ? { result: null, attempts: [] } : hit('upload'))).toEqual(hit('upload'));
  });

  it('avoids duplicate lookups and leaves manual or unmatched metadata alone', async () => {
    for (const candidate of [null, { ...original }]) {
      let calls = 0;
      await lookupWithCounterpart(original, candidate, async () => { calls++; return hit('one'); });
      expect(calls).toBe(1);
    }
  });

  it('rejects different artists and alternate versions before choosing a provider', async () => {
    const ask = (trackName: string, artistName: string) => forRecording(async () => ({
      ...hit('example').result, trackName, artistName,
    }), topic, true)(new AbortController().signal);
    expect(await ask('Sunrise', 'Studio')).toBeTruthy();
    expect(await ask('Sunrise', 'Other')).toBeNull();
    expect(await ask('Sunrise (Live)', 'Studio')).toBeNull();
    expect(await ask('', '')).toBeNull();
  });
});
