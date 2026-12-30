import { describe, expect, it } from 'vitest';
import { matchRecording, recordingQuery } from '../../supabase/functions/fetch-lyrics/recording';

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
